/**
 * Diana — bank statement import (owner request 2026-12-22). Reading/matching logic: core/statement.js.
 *
 * statement.preview { pages, account_id?, fixes? }  read-only: what an import would do
 * statement.apply   { pages, account_id?, fixes?, exclude?: [row i], flag_missing?: true }
 *
 * On a match the statement confirms the recorded transaction (stmt_ref), a pending one is confirmed, and a
 * generic merchant ("Payment", "Shopping") is replaced by the statement's merchant. Rows not recorded are
 * added (source 'statement'). Recorded transactions inside a complete statement's dates that are not on it
 * go to Review ("Keep it" / "Remove"); nothing is deleted automatically.
 */
var Statement = (function () {
  var MAX_PAGES = 40, MAX_LINES = 400, MAX_CELLS = 30;

  function cleanPages(pages) {
    if (!Array.isArray(pages) || !pages.length) throw Repo.userError('statement_empty');
    return pages.slice(0, MAX_PAGES).map(function (p) {
      var lines = Array.isArray(p && p.lines) ? p.lines.slice(0, MAX_LINES) : [];
      return {
        ocr: !!(p && p.ocr),
        doc: Math.max(0, Math.min(50, parseInt(p && p.doc, 10) || 0)),
        lines: lines.map(function (l) { return (Array.isArray(l) ? l : []).slice(0, MAX_CELLS).map(function (c) { return String(c === null || c === undefined ? '' : c).slice(0, 200); }); })
      };
    });
  }

  function guessAccount(parsed, accounts) {
    var live = accounts.filter(function (a) { return a.active !== false; });
    var fam = String(parsed.bank || '').toUpperCase();
    var hit = live.filter(function (a) { return a.type === parsed.account_type && String(a.family || '').toUpperCase() === fam; })[0];
    return hit || live.filter(function (a) { return a.type === parsed.account_type; })[0] || null;
  }

  function slim(t) {
    return { id: t.id, occurred_at: t.occurred_at, amount: t.amount, direction: t.direction, merchant_raw: t.merchant_raw, category_id: t.category_id, status: t.status, type: t.type, source: t.source };
  }

  /** Read + match. Shared by preview and apply so both see exactly the same plan. */
  function plan(d) {
    var settings = Repo.settings();
    var parsed = DianaStatement.parse(cleanPages(d.pages), { owner_names: settings.owner_names });
    if (!parsed.format) throw Repo.userError('statement_unknown');
    // amounts typed by the owner for rows the image reader could not read
    var fixes = d.fixes && typeof d.fixes === 'object' ? d.fixes : {};
    parsed.rows.forEach(function (r) {
      var v = DianaUtil.toInt(String(fixes[r.i] === undefined ? '' : fixes[r.i]).replace(/[^\d]/g, ''), 0);
      if (r.unreadable && v > 0) { r.amount = v; r.unreadable = false; r.fixed = true; r.key = 'st:' + r.date + '|' + r.direction + '|' + v + '|f' + r.i; }
    });
    var accounts = Repo.all('Accounts');
    var account = d.account_id ? accounts.filter(function (a) { return a.id === d.account_id; })[0] : guessAccount(parsed, accounts);
    if (!account) throw Repo.userError('invalid_account');

    var all = Repo.all('Transactions');
    var mine = all.filter(function (t) { return t.account_id === account.id && t.status !== 'void'; });
    var unread = parsed.rows.filter(function (r) { return r.unreadable; }).length;
    // "not on the statement" only when the statement is complete and every row was read
    var complete = !!parsed.complete && !unread && (parsed.verified || parsed.format === 'bca_mutasi') &&
      parsed.problems.every(function (p) { return p === 'row_unreadable'; });
    // a transfer paired with its "Transfer fee" is ONE debit on the statement (e.g. GoPay top-up 10,000 + fee 1,000 = 11,000)
    var feeOf = {};
    mine.forEach(function (t) { if (t.type === 'fee' && t.linked_id && t.merchant_raw === 'Transfer fee') feeOf[t.linked_id] = t; });
    var forMatch = mine.filter(function (t) { return !(t.type === 'fee' && feeOf[t.linked_id] === t); }).map(function (t) {
      var f = feeOf[t.id];
      if (!f || t.direction !== 'out') return t;
      var c = {}; Object.keys(t).forEach(function (k) { c[k] = t[k]; }); c.amount = t.amount + f.amount; return c;
    });
    var m = DianaStatement.match(parsed.rows, forMatch, { complete: complete, period: parsed.period });
    var byId = {};
    mine.forEach(function (t) { byId[t.id] = t; });

    var cats = Svc.categoriesById();
    var cctx = Svc.catCtx(settings);
    var items = parsed.rows.map(function (r) {
      var it = {
        i: r.i, date: r.date, pending: r.pending, direction: r.direction, amount: r.amount, merchant: r.merchant, desc: r.desc,
        kind: r.kind, note: r.note, ocr: !!r.ocr, fixed: !!r.fixed, key: r.key, action: '', changes: [], tx: null, patch: null, build: null
      };
      if (r.unreadable) { it.action = 'unreadable'; return it; }
      if (r.kind === 'skip') { it.action = 'skip'; return it; }
      var pairId = m.pairs[r.i], nearId = m.near[r.i];
      var t = byId[pairId || nearId];
      if (t) {
        var patch = {};
        if (t.stmt_ref !== r.key) patch.stmt_ref = r.key;
        if (nearId) { patch.amount = r.amount; it.changes.push('Amount ' + DianaUtil.formatRp(t.amount) + ' → ' + DianaUtil.formatRp(r.amount)); }
        if (t.status === 'pending') { patch.status = 'confirmed'; it.changes.push('Went through'); }
        if (t.stmt_ref === 'missing' && t.status === 'needs_review') { patch.status = 'confirmed'; }
        var specific = r.merchant && !DianaCategorize.isGenericMerchant(DianaUtil.normalizeMerchant(r.merchant)) && (r.kind === 'expense' || r.kind === 'person');
        if (specific && DianaCategorize.isGenericMerchant(t.merchant_norm) && t.type !== 'transfer_internal') {
          patch.merchant_raw = r.merchant;
          patch.merchant_norm = DianaUtil.normalizeMerchant(r.merchant);
          it.changes.push('Merchant "' + (t.merchant_raw || '—') + '" → "' + r.merchant + '"');
          if (t.category_source !== 'user' && t.category_source !== 'merchant_rule') {
            var c = DianaCategorize.categorize({ type: t.type, direction: t.direction, amount: t.amount, merchant_norm: patch.merchant_norm, text: r.merchant }, cctx);
            if (c.category_id !== t.category_id && c.confidence >= 0.7 && cats[c.category_id]) {
              patch.category_id = c.category_id; patch.category_source = c.category_source; patch.confidence = c.confidence;
              it.changes.push('Category → ' + cats[c.category_id].name);
              if (t.status === 'needs_review' && DianaReview.kind(t, {}) === 'category') patch.status = 'confirmed';
            }
          }
        }
        it.tx = slim(t);
        it.patch = patch;
        it.action = nearId ? 'fix_amount' : (it.changes.length ? 'update' : 'verified');
        return it;
      }
      it.action = 'new';
      it.build = newTxFields(r, account, cctx, cats);
      it.category_id = it.build.category_id;
      return it;
    });

    // a REVERSAL CICILAN (purchase moved to instalments) takes the category of that purchase, so they cancel out
    items.forEach(function (it) {
      if (it.kind !== 'reversal' || !it.build) return;
      var ref = String(parsed.rows[it.i].plan_ref || '').toUpperCase().slice(0, 12);
      var buy = items.filter(function (x) {
        return x.direction === 'out' && x.amount === it.amount && x.kind === 'expense' && String(x.merchant || '').toUpperCase().slice(0, 12) === ref;
      })[0];
      if (buy) {
        var cat = buy.tx ? buy.tx.category_id : (buy.build && buy.build.category_id);
        if (cat) { it.build.category_id = cat; it.category_id = cat; it.build.category_source = 'default'; }
        it.link_to = buy.i;
      }
    });

    var missing = m.missing.map(function (id) { return slim(byId[id]); });
    var counts = { verified: 0, update: 0, fix_amount: 0, new: 0, skip: 0, unreadable: 0, missing: missing.length };
    items.forEach(function (it) { counts[it.action]++; });
    return { parsed: parsed, account: account, items: items, missing: missing, counts: counts, complete: complete };
  }

  /** Fields of a new transaction for a statement row. */
  function newTxFields(r, account, cctx, cats) {
    var type = r.type, cat = r.category_id, source = 'default', conf = 0.9, status = 'confirmed';
    if (type === 'transfer_internal') cat = 'transfer_internal';
    else if (type === 'fee') cat = cat || 'biaya_bank';
    else if (r.kind === 'instalment') cat = 'cicilan';
    else if (r.kind === 'person') { cat = 'transfer_orang'; conf = 0.5; status = 'needs_review'; }
    else {
      var c = DianaCategorize.categorize({ type: type, direction: r.direction, amount: r.amount, merchant_norm: DianaUtil.normalizeMerchant(r.merchant), text: r.merchant }, cctx);
      if (c.type === 'transfer_internal') { type = 'transfer_internal'; }
      cat = c.category_id; source = c.category_source; conf = c.confidence;
      status = conf >= 0.7 || type === 'refund' ? 'confirmed' : 'needs_review';
      if (type === 'income' && conf < 0.7) status = 'needs_review';
    }
    if (!cats[cat]) cat = r.direction === 'in' ? 'hadiah' : 'lain';
    // history from before Diana tracked this account: saved with the best guess instead of filling Review
    if (status === 'needs_review' && account.opening_date && r.date < DianaStatement.jktDate(account.opening_date)) status = 'confirmed';
    var note = [r.note, 'Statement: ' + r.desc].filter(Boolean).join(' · ').slice(0, 300);
    return { type: type, category_id: cat, category_source: source, confidence: conf, status: status, merchant_raw: r.merchant, note: note };
  }

  function view(p) {
    var pr = p.parsed;
    return {
      format: pr.format, bank: pr.bank, account_no_last4: String(pr.account_no || '').slice(-4), account_id: p.account.id, account_name: p.account.name,
      period: pr.period, opening: pr.opening === undefined ? null : pr.opening, closing: pr.closing === undefined ? null : pr.closing,
      totals: pr.totals, statements: pr.statements || 1, verified: !!pr.verified, complete: p.complete, ocr: !!pr.ocr, problems: pr.problems, counts: p.counts,
      rows: p.items.map(function (it) {
        return {
          i: it.i, date: it.date, pending: it.pending, direction: it.direction, amount: it.amount, merchant: it.merchant, desc: it.desc,
          kind: it.kind, action: it.action, changes: it.changes, tx: it.tx, category_id: it.category_id || (it.tx && it.tx.category_id) || '',
          ocr: it.ocr, fixed: it.fixed
        };
      }),
      missing: p.missing
    };
  }

  function preview(d) {
    return { data: view(plan(d || {})) };
  }

  function apply(d) {
    d = d || {};
    var p = plan(d);
    var skip = {};
    (Array.isArray(d.exclude) ? d.exclude : []).forEach(function (i) { skip[+i] = true; });
    var flagMissing = d.flag_missing !== false;
    var now = DianaUtil.nowIso();
    var settings = Repo.settings();
    var today = DianaStatement.jktDate(now);
    var created = [], updates = [], audits = [], idByRow = {};

    p.items.forEach(function (it, n) {
      if (skip[it.i]) return;
      if (it.tx) idByRow[it.i] = it.tx.id;
      if (it.patch && Object.keys(it.patch).length) {
        it.patch.updated_at = now;
        updates.push({ key: it.tx.id, patch: it.patch, before: it.tx });
      }
      if (it.action !== 'new') return;
      var b = it.build;
      var parts = it.date.split('-');
      // statements have no time: noon, a second apart so the order of the statement is kept
      var at = it.date === today ? now : DianaUtil.jktIso(+parts[0], +parts[1], +parts[2], 12, 0, Math.min(59, n % 60));
      var tx = DianaTx.build({
        id: Repo.newId('tx'), now: now, occurred_at: at, account_id: p.account.id, direction: it.direction, type: b.type,
        amount: it.amount, merchant_raw: b.merchant_raw, category_id: b.category_id, category_source: b.category_source,
        confidence: b.confidence, status: b.status, source: 'statement', note: b.note
      }, settings);
      tx.period_id = Svc.periodFor(tx.occurred_at).id;
      tx.stmt_ref = it.key;
      if (tx.type === 'refund') { tx.is_large_oneoff = false; }
      created.push(tx);
      idByRow[it.i] = tx.id;
      it.created = tx;
    });
    // reversal ↔ purchase link
    p.items.forEach(function (it) {
      if (it.created && it.link_to !== undefined && idByRow[it.link_to]) it.created.linked_id = idByRow[it.link_to];
    });
    if (flagMissing) {
      p.missing.forEach(function (t) {
        if (t.status === 'void') return;
        updates.push({ key: t.id, patch: { status: 'needs_review', stmt_ref: 'missing', updated_at: now }, before: t });
      });
    }

    Repo.insertMany('Transactions', created);
    var after = Repo.updateMany('Transactions', updates.map(function (u) { return { key: u.key, patch: u.patch }; }));
    created.forEach(function (t) { audits.push(auditRow(now, 'transaction', t.id, 'statement_add', null, t)); });
    after.forEach(function (t, k) { audits.push(auditRow(now, 'transaction', t.id, 'statement_match', updates[k].before, Repo.strip(t))); });
    var summary = {
      format: p.parsed.format, account_id: p.account.id, period: p.parsed.period, added: created.length,
      updated: updates.length - (flagMissing ? p.missing.length : 0), flagged: flagMissing ? p.missing.length : 0,
      verified: p.counts.verified, skipped: Object.keys(skip).length
    };
    audits.push(auditRow(now, 'statement', p.account.id, 'import', null, summary));
    Repo.insertMany('AuditLog', audits);

    // a changed amount before the account's last weekly check re-opens that check (PRD 10.5)
    updates.forEach(function (u) { if (u.patch.amount !== undefined) Recon.reopenFor(p.account.id, u.before.occurred_at); });
    var res = { data: summary };
    var cur = Svc.periodFor(now).id;
    if (created.concat(after).some(function (t) { return t.period_id === cur; })) res.notify = Svc.budgetCheck(cur, 'app');
    return res;
  }

  function auditRow(at, entity, id, action, before, after) {
    return { at: at, actor: 'user', entity: entity, entity_id: id, action: action, before_json: before ? Repo.strip(before) : '', after_json: after ? Repo.strip(after) : '' };
  }

  return { preview: preview, apply: apply, plan: plan };
})();
