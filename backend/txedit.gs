/**
 * Diana — transaction edits from the PWA (PRD 7, 14.4, 14.5): get, update, void, split, merge/unmerge,
 * link, review list; rules & parser templates. Every change is written to AuditLog.
 */
var TxEdit = (function () {
  var TYPES = ['expense', 'income', 'transfer_internal', 'refund', 'cashback', 'reimbursement', 'fee', 'adjustment'];

  /** Attach a budget alert (PWA banner, queued for the digest) for the periods these transactions touch. */
  function withAlert(res, txs) {
    res.notify = Svc.budgetCheckTxs(txs, 'app');
    return res;
  }

  function must(id) {
    var t = Repo.findBy('Transactions', 'id', String(id || ''));
    if (!t) throw Repo.userError('not_found');
    return t;
  }

  /** Detail: tx + its raw notifications + linked tx + split parts + change history. */
  function get(d) {
    var t = must(d.id);
    var rawIds = DianaUtil.splitList(t.raw_ids);
    var raws = Repo.all('RawNotifications').filter(function (r) { return rawIds.indexOf(r.id) >= 0; }).map(Svc.slimRaw);
    var linked = t.linked_id ? Repo.findBy('Transactions', 'id', t.linked_id) : null;
    var parts = Repo.all('Transactions').filter(function (x) { return x.split_parent_id === t.id && x.status !== 'void'; }).map(Svc.slimTx);
    var history = Repo.all('AuditLog').filter(function (a) { return a.entity === 'transaction' && a.entity_id === t.id; })
      .map(function (a) { return { at: a.at, actor: a.actor, action: a.action, before: a.before_json, after: a.after_json }; });
    var acc = Svc.accountById(t.account_id);
    var plan = t.installment_plan_id ? Recon.installmentRows().filter(function (p) { return p.id === t.installment_plan_id; })[0] || null : null;
    return { data: { tx: Svc.slimTx(t), raws: raws, linked: linked ? Svc.slimTx(linked) : null, parts: parts, history: history,
      locked_at: DianaRecon.isLocked(t, acc) ? acc.last_reconciled_at : '', account_name: acc ? acc.name : '', installment: plan } };
  }

  /** Type implied by a category (system categories, income vs expense). */
  function typeForCategory(cat, t) {
    if (cat.kind === 'system') return cat.id === 'penyesuaian' ? 'adjustment' : 'transfer_internal';
    if (cat.kind === 'income') return cat.id === 'cashback' ? 'cashback' : (t.type === 'refund' || t.type === 'reimbursement' ? t.type : 'income');
    if (t.type === 'fee' || t.type === 'refund' || t.type === 'reimbursement') return t.type;
    return 'expense';
  }

  /**
   * d: { id, category_id?, type?, account_id?, occurred_at?, note?, exclude_from_avg?, status?: 'confirmed',
   *      to_account_id? (with type transfer_internal: money moved to an own account), remember_merchant? (default true) }
   */
  function update(d) {
    var t = must(d.id);
    if (t.status === 'void') throw Repo.userError('tx_void');
    var cats = Svc.categoriesById();
    var patch = {};
    var decided = false;

    if (d.to_account_id) {
      if (!Svc.accountById(d.to_account_id) || d.to_account_id === t.account_id) throw Repo.userError('invalid_account');
      if (t.direction !== 'out' || t.linked_id) throw Repo.userError('cannot_link');
      var res = Svc.makeTopup(t, d.to_account_id, { source: 'manual', actor: 'user', note: 'Marked as top-up in Review' });
      return withAlert({ data: Svc.slimTx(res.out) }, [t, res.out]);
    }
    if (d.category_id !== undefined) {
      var cat = cats[d.category_id];
      if (!cat) throw Repo.userError('invalid_category');
      patch.category_id = cat.id;
      patch.category_source = 'user';
      patch.confidence = 1;
      patch.type = typeForCategory(cat, t);
      decided = true;
    }
    if (d.type !== undefined) {
      if (TYPES.indexOf(d.type) < 0) throw Repo.userError('invalid_type');
      patch.type = d.type;
      if (d.type === 'transfer_internal') { patch.category_id = 'transfer_internal'; patch.category_source = 'user'; patch.confidence = 1; }
      if (d.type === 'adjustment') { patch.category_id = 'penyesuaian'; patch.category_source = 'user'; patch.confidence = 1; }
      if (d.type === 'fee' && d.category_id === undefined) { patch.category_id = 'biaya_bank'; patch.category_source = 'user'; patch.confidence = 1; }
      decided = true;
    }
    if (d.account_id !== undefined) {
      if (!Svc.accountById(d.account_id)) throw Repo.userError('invalid_account');
      patch.account_id = d.account_id;
      decided = true;
    }
    if (d.occurred_at !== undefined) {
      var iso = DianaUtil.normalizeIso(d.occurred_at);
      if (!iso) throw Repo.userError('invalid_date');
      patch.occurred_at = iso;
    }
    if (d.note !== undefined) patch.note = Svc.text(d.note).trim().slice(0, 300);
    if (d.exclude_from_avg !== undefined) patch.exclude_from_avg = !!d.exclude_from_avg;
    if (d.status === 'confirmed') decided = true;
    else if (d.status !== undefined) throw Repo.userError('invalid_status');

    if (decided && (t.status === 'needs_review' || t.status === 'possible_duplicate' || (d.status === 'confirmed' && t.status === 'pending'))) {
      patch.status = 'confirmed';
      if (t.status === 'possible_duplicate') patch.linked_id = '';
    }
    if (patch.status === 'confirmed' && t.stmt_ref === 'missing') patch.stmt_ref = 'kept'; // "Keep it" after a statement import
    if (t.installment_plan_id) {
      // an instalment purchase stays an instalment; its monthly charges follow a category change
      if (patch.type !== undefined && patch.type !== t.type) delete patch.type;
      if (patch.category_id && patch.category_id !== t.category_id && t.type === 'installment_parent' && !t.linked_id) {
        Repo.all('InstallmentCharges').filter(function (c) { return c.plan_id === t.installment_plan_id && c.category_id === t.category_id; })
          .forEach(function (c) { Repo.updateRow('InstallmentCharges', c, { category_id: patch.category_id }); });
      }
    }
    var after = Svc.updateTx(t.id, patch, 'user', 'update');

    var remember = d.remember_merchant === undefined ? true : !!d.remember_merchant;
    if (d.category_id !== undefined && remember && cats[d.category_id].kind !== 'system') {
      Svc.rememberMerchant(after.merchant_norm, d.category_id, after.account_id);
    }
    return withAlert({ data: Svc.slimTx(after) }, [t, after]);
  }

  /** Soft delete (stays in the sheet and AuditLog). Split parts go with their parent. */
  function voidTx(d) {
    var t = must(d.id);
    if (t.installment_plan_id && t.status !== 'void') {
      var plan = Repo.findBy('InstallmentPlans', 'id', t.installment_plan_id);
      if (plan && plan.status === 'active') Recon.installmentCancel({ plan_id: plan.id });
      t = must(d.id);
    }
    var after = t.status === 'void' ? t : Svc.updateTx(t.id, { status: 'void' }, 'user', 'void');
    Repo.all('Transactions').filter(function (x) { return x.split_parent_id === t.id && x.status !== 'void'; })
      .forEach(function (x) { Svc.updateTx(x.id, { status: 'void' }, 'user', 'void'); });
    return withAlert({ data: Svc.slimTx(after) }, [t]);
  }

  /** d: { id, parts: [{ amount, category_id, note? }] } — sum must equal the total. Parent becomes void. */
  function split(d) {
    var t = must(d.id);
    if (t.status === 'void') throw Repo.userError('tx_void');
    if (t.installment_plan_id) throw Repo.userError('invalid_installment');
    var parts = Array.isArray(d.parts) ? d.parts : [];
    if (parts.length < 2) throw Repo.userError('split_needs_2_parts');
    var cats = Svc.categoriesById();
    var sum = 0;
    parts.forEach(function (p) {
      var a = typeof p.amount === 'number' ? p.amount : DianaUtil.parseAmountText(p.amount);
      if (!a || Math.round(a) !== a || a <= 0) throw Repo.userError('invalid_amount');
      if (!cats[p.category_id]) throw Repo.userError('invalid_category');
      p.amount = a;
      sum += a;
    });
    if (sum !== t.amount) throw Repo.userError('split_sum_mismatch');
    var settings = Repo.settings();
    var now = DianaUtil.nowIso();
    var created = parts.map(function (p) {
      var cat = cats[p.category_id];
      return Svc.insertTx(DianaTx.build({
        id: Repo.newId('tx'), now: now, occurred_at: t.occurred_at, account_id: t.account_id, direction: t.direction,
        type: typeForCategory(cat, t), amount: p.amount, merchant_raw: t.merchant_raw, category_id: cat.id,
        category_source: 'user', confidence: 1, status: t.status === 'pending' ? 'pending' : 'confirmed', source: t.source,
        raw_ids: t.raw_ids, split_parent_id: t.id, note: Svc.text(p.note || '').trim().slice(0, 300)
      }, settings), 'user');
    });
    Svc.updateTx(t.id, { status: 'void', note: (t.note ? t.note + ' · ' : '') + 'split into ' + parts.length }, 'user', 'split');
    return withAlert({ data: created.map(Svc.slimTx) }, [t].concat(created));
  }

  /** "It's a duplicate": void this tx and move its notifications to the other one. d: { id, into_id? } */
  function merge(d) {
    var t = must(d.id);
    var into = must(d.into_id || t.linked_id);
    if (into.id === t.id || into.status === 'void') throw Repo.userError('invalid_merge');
    var ids = DianaUtil.splitList(into.raw_ids);
    DianaUtil.splitList(t.raw_ids).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    Svc.updateTx(into.id, { raw_ids: ids.join(',') }, 'user', 'merge_in');
    var after = Svc.updateTx(t.id, { status: 'void', linked_id: into.id }, 'user', 'merge');
    return withAlert({ data: Svc.slimTx(after) }, [t, into]);
  }

  /**
   * "These are 2 transactions": a possible_duplicate is kept as its own tx; a tx voided by merge is restored.
   */
  function unmerge(d) {
    var t = must(d.id);
    if (t.status === 'possible_duplicate') {
      var after = Svc.updateTx(t.id, { status: Svc.statusFor(t.confidence || 0), linked_id: '' }, 'user', 'keep_both');
      return withAlert({ data: Svc.slimTx(after) }, [t]);
    }
    var merged = Repo.all('AuditLog').some(function (a) { return a.entity_id === t.id && a.action === 'merge'; });
    if (t.status !== 'void' || !merged || !t.linked_id) throw Repo.userError('not_merged');
    var into = Repo.findBy('Transactions', 'id', t.linked_id);
    if (into) {
      var mine = DianaUtil.splitList(t.raw_ids);
      var keep = DianaUtil.splitList(into.raw_ids).filter(function (id) { return mine.indexOf(id) < 0; });
      Svc.updateTx(into.id, { raw_ids: keep.join(',') }, 'user', 'unmerge_out');
    }
    var restored = Svc.updateTx(t.id, { status: 'needs_review', linked_id: '' }, 'user', 'unmerge');
    return withAlert({ data: Svc.slimTx(restored) }, [t]);
  }

  /**
   * Link two transactions. d: { id, linked_id, as: 'transfer'|'refund'|'reimbursement' }
   *  transfer: both become transfer_internal (out + in of different accounts)
   *  refund / reimbursement: the `in` one gets that type and points to the original expense
   */
  function link(d) {
    var a = must(d.id), b = must(d.linked_id);
    if (a.id === b.id || a.status === 'void' || b.status === 'void') throw Repo.userError('invalid_link');
    var as = d.as || 'transfer';
    if (as === 'transfer') {
      if (a.direction === b.direction || a.account_id === b.account_id) throw Repo.userError('invalid_link');
      var out = a.direction === 'out' ? a : b, inn = a.direction === 'out' ? b : a;
      var fee = out.amount - inn.amount;
      if (fee < 0) throw Repo.userError('invalid_link');
      var r = Svc.pairTransfer(a, b, fee, 'user');
      return withAlert({ data: [Svc.slimTx(r.a), Svc.slimTx(r.b)] }, [r.a, r.b]);
    }
    if (as !== 'refund' && as !== 'reimbursement') throw Repo.userError('invalid_link');
    var inTx = a.direction === 'in' ? a : b, orig = a.direction === 'in' ? b : a;
    if (inTx.direction !== 'in' || orig.direction !== 'out') throw Repo.userError('invalid_link');
    var after = Svc.updateTx(inTx.id, {
      type: as, linked_id: orig.id, category_id: orig.category_id, category_source: 'user', confidence: 1,
      status: inTx.status === 'pending' ? 'pending' : 'confirmed'
    }, 'user', 'link_' + as);
    return withAlert({ data: [Svc.slimTx(after), Svc.slimTx(orig)] }, [after, orig]);
  }

  /** Review inbox (14.5). Runs the time-based sweep first (pending timeout, unmatched contexts). */
  /** Pending timeouts / context waits are swept by every capture and the digest; this is the on-demand one. */
  function reviewSweep() {
    Capture.sweep();
    return reviewList();
  }

  /** Read-only (no lock), so it never queues behind captures. */
  function reviewList() {
    var all = Repo.all('Transactions');
    var rawsById = {};
    Repo.all('RawNotifications').forEach(function (r) { rawsById[r.id] = r; });
    var byId = {};
    all.forEach(function (t) { byId[t.id] = t; });
    var usage = {};
    all.forEach(function (t) { if (t.status !== 'void') usage[t.category_id] = (usage[t.category_id] || 0) + 1; });
    var items = all.filter(DianaReview.needsReview)
      .sort(function (a, b) { return DianaUtil.ms(b.occurred_at) - DianaUtil.ms(a.occurred_at); })
      .map(function (t) {
        var firstRaw = rawsById[DianaUtil.splitList(t.raw_ids)[0]];
        var acc = Svc.accountById(t.account_id);
        return {
          kind: DianaReview.kind(t, rawsById), tx: Svc.slimTx(t),
          snippet: firstRaw ? [firstRaw.source_app, firstRaw.title, firstRaw.body].filter(Boolean).join(' · ').slice(0, 240) : '',
          linked: t.linked_id && byId[t.linked_id] ? Svc.slimTx(byId[t.linked_id]) : null,
          account_type: acc ? acc.type : ''
        };
      });
    var cats = Repo.all('Categories').filter(function (c) { return c.active !== false; });
    return {
      data: {
        items: items,
        chips: { expense: DianaReview.chipOrder(cats, usage, 'expense'), income: DianaReview.chipOrder(cats, usage, 'income') }
      }
    };
  }

  // ---------------------------------------------------------------- rules (6.5, 6.6)
  function ruleList() {
    return { data: { merchant: Repo.all('MerchantRules').map(Repo.strip), keyword: Repo.all('KeywordRules').map(Repo.strip) } };
  }

  /** d: { kind: 'merchant', merchant_norm, category_id } | { kind: 'keyword', keyword, category_id, priority?, match? } */
  function ruleUpsert(d) {
    var cats = Svc.categoriesById();
    if (!cats[d.category_id]) throw Repo.userError('invalid_category');
    if (d.kind === 'merchant') {
      var norm = DianaUtil.normalizeMerchant(d.merchant_norm || d.merchant || '');
      if (!norm) throw Repo.userError('merchant_required');
      var before = Repo.findBy('MerchantRules', 'merchant_norm', norm);
      var row = before
        ? Repo.update('MerchantRules', norm, { category_id: d.category_id }, 'merchant_norm')
        : Repo.insert('MerchantRules', { merchant_norm: norm, category_id: d.category_id, account_hint: '', created_from: 'user', hits: 0, last_used_at: DianaUtil.nowIso() });
      Repo.audit('user', 'merchant_rule', norm, before ? 'update' : 'create', before, row);
      return { data: Repo.strip(row) };
    }
    if (d.kind === 'keyword') {
      var kw = Svc.text(d.keyword).trim().toUpperCase();
      if (!kw) throw Repo.userError('keyword_required');
      var match = ['contains', 'word', 'regex'].indexOf(d.match) >= 0 ? d.match : 'contains';
      if (match === 'regex') { try { new RegExp(d.keyword, 'i'); } catch (e) { throw Repo.userError('invalid_regex'); } kw = Svc.text(d.keyword).trim(); }
      var prio = DianaUtil.toInt(d.priority, 50);
      var old = Repo.findBy('KeywordRules', 'keyword', kw);
      var next = old
        ? Repo.update('KeywordRules', kw, { category_id: d.category_id, priority: prio, match: match }, 'keyword')
        : Repo.insert('KeywordRules', { keyword: kw, category_id: d.category_id, priority: prio, match: match });
      Repo.audit('user', 'keyword_rule', kw, old ? 'update' : 'create', old, next);
      return { data: Repo.strip(next) };
    }
    throw Repo.userError('invalid_kind');
  }

  function ruleDelete(d) {
    var table = d.kind === 'merchant' ? 'MerchantRules' : d.kind === 'keyword' ? 'KeywordRules' : null;
    if (!table) throw Repo.userError('invalid_kind');
    var field = d.kind === 'merchant' ? 'merchant_norm' : 'keyword';
    var gone = Repo.remove(table, String(d.key || ''), field);
    if (!gone) throw Repo.userError('not_found');
    Repo.audit('user', d.kind + '_rule', d.key, 'delete', gone, null);
    return { data: { deleted: d.key } };
  }

  // ---------------------------------------------------------------- parser templates (6.7, Parser Lab)
  function templateList() {
    var sheet = {};
    Repo.all('ParserTemplates').forEach(function (r) { sheet[r.id] = true; });
    var builtin = {};
    DianaTemplates.BUILTINS.forEach(function (b) { builtin[b.id] = true; });
    var byId = {};
    DianaTemplates.BUILTINS.forEach(function (b) { byId[b.id] = b; });
    Repo.all('ParserTemplates').forEach(function (r) { byId[r.id] = Repo.strip(r); });
    return {
      data: Object.keys(byId).map(function (id) {
        var t = byId[id];
        return {
          id: t.id, source_app: t.source_app, name: t.name, match_regex: t.match_regex, field_map_json: DianaTemplates.fieldMap(t),
          direction: t.direction, type_hint: t.type_hint, account_id: t.account_id, priority: t.priority,
          active: t.active !== false && String(t.active) !== 'false', sample_text: t.sample_text,
          builtin: !!builtin[id], edited: !!(builtin[id] && sheet[id])
        };
      })
    };
  }

  function cleanTemplate(d) {
    var t = {
      id: d.id ? String(d.id).replace(/[^a-z0-9_]/gi, '') : Repo.newId('tpl'),
      source_app: Svc.text(d.source_app).trim(), name: Svc.text(d.name).trim().slice(0, 80) || 'Template',
      match_regex: Svc.text(d.match_regex), field_map_json: d.field_map_json,
      direction: d.direction === 'in' ? 'in' : 'out', type_hint: Svc.text(d.type_hint || '').trim(),
      account_id: Svc.text(d.account_id || '').trim(), priority: DianaUtil.toInt(d.priority, 50),
      active: d.active === undefined ? true : !!d.active, sample_text: Svc.text(d.sample_text).slice(0, 500)
    };
    if (!t.source_app) throw Repo.userError('source_app_required');
    try { DianaTemplates.compile(t); } catch (e) { throw Repo.userError('invalid_regex'); }
    var map = DianaTemplates.fieldMap(t);
    if (!map.amount) throw Repo.userError('amount_group_required');
    t.field_map_json = map;
    if (t.type_hint && TYPES.indexOf(t.type_hint) < 0) throw Repo.userError('invalid_type');
    if (t.account_id && !Svc.accountById(t.account_id)) throw Repo.userError('invalid_account');
    return t;
  }

  function templateUpsert(d) {
    var t = cleanTemplate(d);
    var before = Repo.findBy('ParserTemplates', 'id', t.id);
    if (before) Repo.update('ParserTemplates', t.id, t); else Repo.insert('ParserTemplates', t);
    Repo.audit('user', 'parser_template', t.id, before ? 'update' : 'create', before, t);
    return { data: t };
  }

  /** Try a (draft) template against every stored notification of its app(s). */
  function templateTest(d) {
    var t = cleanTemplate(d);
    var apps = DianaUtil.splitList(t.source_app).map(function (a) { return a.toLowerCase(); });
    var raws = Repo.all('RawNotifications').filter(function (r) { return apps.indexOf(String(r.source_app).toLowerCase()) >= 0; });
    var matched = [], missed = [];
    raws.forEach(function (r) {
      var f = DianaTemplates.apply(t, [r.title, r.subtitle, r.body].join(' \n '));
      (f ? matched : missed).push({ id: r.id, received_at: r.received_at, body: r.body, fields: f, parse_status: r.parse_status });
    });
    return { data: { total: raws.length, matched: matched.length, samples: matched.slice(-10), missed: missed.slice(-10) } };
  }

  /** Re-run raws that have no transaction (one by id, or all with a status, default 'failed'). */
  function rawReparse(d) {
    if (d.id && d.force) return rawReread(String(d.id));
    var E = Capture.env();
    var rows = d.id ? [Repo.findBy('RawNotifications', 'id', String(d.id))].filter(Boolean)
      : Repo.all('RawNotifications').filter(function (r) { return r.parse_status === (d.status || 'failed') && !r.transaction_id; });
    rows.sort(function (a, b) { return DianaUtil.ms(a.received_at) - DianaUtil.ms(b.received_at); });
    var out = rows.map(function (r) { return { id: r.id, before: r.parse_status, after: Capture.reparse(r, E) }; });
    return { data: { count: out.length, items: out } };
  }

  /**
   * Read a notification again from scratch (e.g. a template was added after it arrived): the transaction it
   * created is voided and every notice linked to it is parsed again, oldest first (so cross-app copies merge).
   * Refused when the owner already edited that transaction by hand or it is part of a pair/statement.
   */
  function rawReread(id) {
    var raw = Repo.findBy('RawNotifications', 'id', id);
    if (!raw) throw Repo.userError('not_found');
    var linked = [raw];
    if (raw.transaction_id) {
      var t = Repo.findBy('Transactions', 'id', String(raw.transaction_id));
      if (t && t.status !== 'void') {
        if (t.source !== 'notification' || t.linked_id || t.stmt_ref || t.category_source === 'user') throw Repo.userError('reread_edited');
        Svc.updateTx(t.id, { status: 'void', note: [t.note, 'Re-read from the notification'].filter(Boolean).join(' · ') }, 'user', 'raw_reread');
      }
      linked = Repo.all('RawNotifications').filter(function (r) { return String(r.transaction_id) === String(raw.transaction_id); });
    }
    linked.sort(function (a, b) { return DianaUtil.ms(a.received_at) - DianaUtil.ms(b.received_at); });
    linked.forEach(function (r) { Repo.update('RawNotifications', r.id, { transaction_id: '', parse_status: 'failed' }); r.transaction_id = ''; });
    var E = Capture.env();
    var out = linked.map(function (r) { return { id: r.id, before: 'reread', after: Capture.reparse(r, E) }; });
    return { data: { count: out.length, items: out } };
  }

  /**
   * Remove a notification that is not a transaction (an ad with an amount in it): it becomes `ignored`, leaves the
   * Failed list and the Home warning. The row stays in the sheet (Raw Inbox → Ignored) as the record of what arrived.
   * Optional d.word: also ignore future notifications containing it (added to settings.ignore_words).
   */
  function rawIgnore(d) {
    var raw = Repo.findBy('RawNotifications', 'id', String(d.id || ''));
    if (!raw) throw Repo.userError('not_found');
    if (raw.transaction_id) throw Repo.userError('raw_has_tx');
    var pr = {};
    try { pr = JSON.parse(raw.parse_result_json || '{}') || {}; } catch (e) { pr = {}; }
    pr.reason = 'removed by you';
    Repo.update('RawNotifications', raw.id, { parse_status: 'ignored', parse_result_json: JSON.stringify(pr) });
    Repo.audit('user', 'raw', raw.id, 'ignore', { parse_status: raw.parse_status }, { parse_status: 'ignored' });
    var word = String(d.word || '').replace(/,/g, ' ').trim();
    var added = false;
    if (word) {
      if (word.length < 4) throw Repo.userError('word_too_short');
      var words = DianaUtil.splitList(Repo.settings().ignore_words || DianaSchema.seed.settings.ignore_words);
      if (!words.some(function (w) { return w.toLowerCase() === word.toLowerCase(); })) {
        words.push(word);
        Repo.setSetting('ignore_words', words.join(','));
        added = true;
      }
    }
    return { data: { id: raw.id, parse_status: 'ignored', word_added: added ? word : '' } };
  }

  return {
    rawIgnore: rawIgnore,
    get: get, update: update, voidTx: voidTx, split: split, merge: merge, unmerge: unmerge, link: link,
    reviewList: reviewList, reviewSweep: reviewSweep, ruleList: ruleList, ruleUpsert: ruleUpsert, ruleDelete: ruleDelete,
    templateList: templateList, templateUpsert: templateUpsert, templateTest: templateTest, rawReparse: rawReparse
  };
})();
