/**
 * Diana — capture pipeline (PRD 8). Runs under the script lock.
 *   8.1 hash duplicate -> parse (templates, then generic) -> ignored / failed
 *   8.3 context apps enrich an account tx (or wait 10 min, then become an "unknown account" tx)
 *   8.5 pending -> confirmed / void
 *   8.4 dedupe (merge or possible_duplicate)
 *   8.6 internal transfer pairing, top-up fee notices
 * Decisions are pure functions in core/match.js; this file only applies them with Repo.
 */
var Capture = (function () {
  var HASH_WINDOW_MS = 10 * 60 * 1000;
  var CONTEXT_WAIT_MS = 10 * 60 * 1000;
  var RECENT = 300;

  function env() {
    var s = Repo.settings();
    var n = function (k, d) { return DianaUtil.toInt(s[k], d); };
    return {
      settings: s, now: DianaUtil.nowIso(),
      dedupeMs: n('dedupe_window_sec', 180) * 1000,
      pairMs: n('transfer_pair_window_sec', 600) * 1000,
      contextMs: n('context_match_window_sec', 300) * 1000,
      pendingMs: n('pending_timeout_min', 30) * 60000
    };
  }

  function recentRaws(exceptId) {
    return Repo.tail('RawNotifications', RECENT).filter(function (r) { return r.id !== exceptId && r.parse_status !== 'queued'; });
  }
  function recentTxs() { return Repo.tail('Transactions', RECENT); }

  function newRaw(d) {
    var input = { source_app: Svc.text(d.source_app).trim(), title: Svc.text(d.title), subtitle: Svc.text(d.subtitle), body: Svc.text(d.body) };
    if (!input.source_app) throw Repo.userError('source_app_required');
    return {
      id: Repo.newId('raw'), received_at: DianaUtil.normalizeIso(d.received_at) || DianaUtil.nowIso(),
      source_app: input.source_app, title: input.title, subtitle: input.subtitle, body: input.body,
      body_hash: Repo.sha256Hex(input.source_app + '\n' + input.title + '\n' + input.body),
      parse_status: '', parse_result_json: '', transaction_id: '', parser_version: DianaParse.VERSION
    };
  }

  function capture(d) {
    var raw = newRaw(d);
    var E = env();
    processQueued(E);
    sweep(E);
    var notify = processRaw(raw, E);
    Repo.insert('RawNotifications', raw);
    // 8.8 / 9.3: a budget alert outranks everything else in the single notify text
    var tx = raw.transaction_id ? Repo.findBy('Transactions', 'id', raw.transaction_id) : null;
    // an uncertain tx (needs review) may still become a top-up/transfer seconds later (e.g. myBCA "You spent"
    // before GoPay's "Top up … udah masuk"), so its alert waits for the app banner / digest instead of the iPhone
    var sure = tx && tx.status !== 'needs_review' && tx.status !== 'possible_duplicate';
    var alert = Svc.budgetCheckTxs([tx, { period_id: Svc.periodFor(E.now).id }], sure ? 'notify' : 'app');
    if (alert && sure) notify = alert;
    return { data: { raw_id: raw.id, parse_status: raw.parse_status, transaction_id: raw.transaction_id || null }, notify: notify };
  }

  /** Lock busy: never lose a notification. Store it as 'queued'; the next capture processes it. */
  function captureQueued(d) {
    var raw = newRaw(d);
    raw.parse_status = 'queued';
    Repo.insert('RawNotifications', raw);
    return { data: { raw_id: raw.id, parse_status: 'queued', transaction_id: null }, notify: null };
  }

  function rowToRaw(r) {
    return {
      id: r.id, received_at: DianaUtil.normalizeIso(r.received_at) || DianaUtil.nowIso(), source_app: r.source_app,
      title: r.title, subtitle: r.subtitle, body: r.body, body_hash: r.body_hash,
      parse_status: '', parse_result_json: '', transaction_id: '', parser_version: DianaParse.VERSION
    };
  }

  function saveProcessed(raw) {
    Repo.update('RawNotifications', raw.id, {
      parse_status: raw.parse_status, parse_result_json: raw.parse_result_json,
      transaction_id: raw.transaction_id, parser_version: raw.parser_version
    });
  }

  function processQueued(E) {
    Repo.tail('RawNotifications', RECENT).filter(function (r) { return r.parse_status === 'queued'; }).forEach(function (r) {
      var raw = rowToRaw(r);
      processRaw(raw, E);
      saveProcessed(raw);
    });
  }

  /** Re-run a stored raw that has no transaction (after a template change). Returns the new status. */
  function reparse(rawRow, E) {
    if (rawRow.transaction_id) return rawRow.parse_status;
    var raw = rowToRaw(rawRow);
    processRaw(raw, E || env(), { skipHash: true });
    saveProcessed(raw);
    return raw.parse_status;
  }

  /** Time-based steps (run on capture and on review.list): pending timeout, contexts that never matched. */
  function sweep(E) {
    E = E || env();
    DianaMatch.expiredPending(recentTxs(), E.now, E.pendingMs).forEach(function (t) {
      Svc.updateTx(t.id, { status: 'needs_review' }, 'system', 'pending_timeout');
    });
    DianaMatch.expiredContexts(recentRaws(null), E.now, CONTEXT_WAIT_MS).forEach(function (r) {
      var p = r.parse_result_json;
      if (p.status === 'failed') return;
      var info = p.context || DianaMatch.contextInfo(r.source_app, '');
      var cat = contextCategory(info, [r.title, r.subtitle, r.body].join(' '), E);
      var tx = DianaTx.build({
        id: Repo.newId('tx'), now: E.now, occurred_at: r.received_at, account_id: 'unknown', direction: 'out',
        type: 'expense', amount: p.amount, merchant_raw: info.merchant || info.service,
        category_id: cat.category_id, category_source: cat.category_source, confidence: cat.confidence,
        status: 'needs_review', source: 'notification', raw_ids: r.id, note: info.service
      }, E.settings);
      Svc.insertTx(tx, 'system');
      Repo.update('RawNotifications', r.id, { transaction_id: tx.id });
    });
  }

  /** Parse a raw, create/link the transaction, fill raw.parse_status etc. Returns the notify text or null. */
  function processRaw(raw, E, opts) {
    opts = opts || {};
    var input = { source_app: raw.source_app, title: raw.title, subtitle: raw.subtitle, body: raw.body };
    var raws = recentRaws(raw.id);

    // 8.1.1 the Shortcut fired twice
    var recvMs = DianaUtil.ms(raw.received_at);
    if (!opts.skipHash && raws.some(function (r) {
      return r.body_hash === raw.body_hash && r.parse_status !== 'duplicate' && Math.abs(DianaUtil.ms(r.received_at) - recvMs) <= HASH_WINDOW_MS;
    })) {
      raw.parse_status = 'duplicate';
      return null;
    }

    var result = DianaParse.parse(input, Svc.parseCtx(E.settings));
    raw.parse_result_json = result;
    raw.parser_version = result.parser_version;

    if (result.kind === 'ignored') { raw.parse_status = 'ignored'; return null; }
    if (result.kind === 'failed') {
      raw.parse_status = 'failed';
      return result.reason === 'unknown_app'
        ? '⚠️ App "' + input.source_app + '" is not linked to any Diana account. Check the Raw Inbox.'
        : '⚠️ Couldn\'t read a notification from ' + input.source_app + '. Check the Raw Inbox.';
    }
    if (result.kind === 'context') return handleContext(raw, result, input, E);

    var txs = recentTxs();
    var cand = {
      source_app: input.source_app, account_id: result.account_id, direction: result.direction, amount: result.amount,
      merchant_raw: result.merchant_raw, received_at: raw.received_at, body_norm: DianaMatch.normBody(raw)
    };

    // 8.5 failed: cancel the matching pending/confirmed tx
    if (result.status === 'failed') {
      raw.parse_status = 'parsed';
      var target = DianaMatch.failedTarget(cand, txs, E.pendingMs);
      if (target) { cancel(target, raw.id, E); raw.transaction_id = target.id; result.cancelled = target.id; }
      return null;
    }
    // 8.5 success settles a pending tx
    if (result.status === 'success') {
      var pend = DianaMatch.pendingFor(cand, txs, E.pendingMs);
      if (pend) {
        var cat = Svc.categorizeParse(result, input, E.settings, pend.occurred_at);
        Svc.updateTx(pend.id, {
          status: Svc.statusFor(cat.confidence), category_id: cat.category_id, category_source: cat.category_source,
          confidence: cat.confidence, raw_ids: Svc.appendRaw(pend, raw.id)
        }, 'system', 'confirm_pending');
        raw.parse_status = 'parsed';
        raw.transaction_id = pend.id;
        result.confirmed_pending = pend.id;
        return null;
      }
    }

    // 8.4 dedupe
    var dd = DianaMatch.dedupe(cand, raws, E.dedupeMs);
    if (dd && dd.action === 'merge') {
      var existing = Repo.findBy('Transactions', 'id', dd.tx_id);
      if (existing) Svc.updateTx(dd.tx_id, { raw_ids: Svc.appendRaw(existing, raw.id) }, 'system', 'link_raw');
      raw.parse_status = 'duplicate';
      raw.transaction_id = dd.tx_id;
      result.duplicate_of = dd.tx_id;
      return null;
    }

    var tx = Svc.buildFromParse(result, input, raw.id, raw.received_at, E.now, E.settings);
    if (dd && dd.action === 'possible_duplicate') { tx.status = 'possible_duplicate'; tx.linked_id = dd.tx_id; }
    Svc.insertTx(tx, 'system');
    raw.parse_status = 'parsed';
    raw.transaction_id = tx.id;
    if (tx.category_source === 'merchant_rule') bumpRule(tx.merchant_norm, E.now);
    afterInsert(tx, raw, result, raws, E);

    if (String(E.settings.notify_confirm) === 'true') {
      var t = Repo.findBy('Transactions', 'id', tx.id) || tx;
      var c = Svc.categoriesById()[t.category_id];
      return '✓ ' + DianaUtil.formatRp(t.amount) + (t.merchant_raw ? ' · ' + t.merchant_raw : '') + ' · ' + (c ? c.name : t.category_id);
    }
    return null;
  }

  function bumpRule(norm, now) {
    var r = Repo.findBy('MerchantRules', 'merchant_norm', norm);
    if (r) Repo.update('MerchantRules', norm, { hits: (r.hits || 0) + 1, last_used_at: now }, 'merchant_norm');
  }

  /** 8.5: void (or a reversal when confirmed more than 24 h ago). */
  function cancel(target, rawId, E) {
    var age = DianaUtil.ms(E.now) - DianaUtil.ms(target.occurred_at);
    if (target.status === 'pending' || age <= 86400000) {
      Svc.updateTx(target.id, { status: 'void', raw_ids: Svc.appendRaw(target, rawId) }, 'system', 'void_failed');
      return;
    }
    Svc.insertTx(DianaTx.build({
      id: Repo.newId('tx'), now: E.now, occurred_at: E.now, account_id: target.account_id,
      direction: target.direction === 'out' ? 'in' : 'out', type: target.type === 'expense' ? 'refund' : 'adjustment',
      amount: target.amount, merchant_raw: target.merchant_raw, category_id: target.type === 'expense' ? target.category_id : 'penyesuaian',
      category_source: 'default', confidence: 1, status: 'confirmed', source: 'notification', raw_ids: rawId,
      linked_id: target.id, note: 'Reversal: transaction failed'
    }, E.settings), 'system');
  }

  /** After a new account tx: top-up fee notices, transfer pairing, waiting context notices. */
  function afterInsert(tx, raw, result, raws, E) {
    var accounts = Svc.activeAccounts();
    var txs = recentTxs();
    var acc = accounts.filter(function (a) { return a.id === tx.account_id; })[0];

    if (tx.type === 'fee' && result.topup_from) {
      var src = DianaMatch.topupSource(tx, result.topup_from, txs, accounts, E.pairMs);
      if (src) { Svc.makeTopup(src, tx.account_id, { feeTx: tx, rawId: raw.id }); return; }
    } else if (acc && acc.type === 'bank' && tx.direction === 'out') {
      var feeRows = [];
      raws.forEach(function (r) {
        var p = r.parse_result_json;
        if (!p || typeof p !== 'object' || !p.topup_from || !r.transaction_id) return;
        var f = Repo.findBy('Transactions', 'id', r.transaction_id);
        if (f && f.type === 'fee') feeRows.push({ tx: f, topup_from: p.topup_from, raw_id: r.id });
      });
      var fee = DianaMatch.topupFeeFor(tx, acc.family, feeRows, E.pairMs);
      if (fee) {
        var feeRaw = feeRows.filter(function (x) { return x.tx.id === fee.id; })[0];
        Svc.makeTopup(tx, fee.account_id, { feeTx: fee, rawId: feeRaw ? feeRaw.raw_id : '' });
        return;
      }
    }

    var pair = DianaMatch.transferPair(tx, txs, E.pairMs);
    if (pair) {
      var bill = Svc.billPayment(tx.direction === 'out' ? tx : pair.tx, tx.direction === 'out' ? pair.tx : tx, 'system');
      if (bill) { raw.transaction_id = bill.id; return; }
      Svc.pairTransfer(tx, pair.tx, pair.fee, 'system');
      return;
    }
    // the bank text itself names the pay-later (e.g. "… Kredivo"): a bill even before / without Kredivo's notice
    if (tx.direction === 'out' && tx.type === 'transfer_internal' && !tx.linked_id && Svc.billFor(result.counterpart_hint)) {
      Svc.billPayment(tx, { id: tx.id, account_id: result.counterpart_hint, direction: 'in', raw_ids: '' }, 'system');
      return;
    }

    // paying the credit card from the bank: the card sends no notice of its own, so record the card side now
    var to = result.counterpart_hint && accounts.filter(function (a) { return a.id === result.counterpart_hint; })[0];
    if (to && to.type === 'credit_card' && tx.type === 'transfer_internal' && tx.direction === 'out' && !tx.linked_id) {
      Svc.makeTopup(tx, to.id, { rawId: raw.id, label: 'Card payment' });
      return;
    }

    var waiting = DianaMatch.waitingContextFor(tx, raws, E.contextMs);
    if (waiting) {
      applyContext(tx, waiting.parse_result_json.context || DianaMatch.contextInfo(waiting.source_app, ''), waiting.id,
        [waiting.title, waiting.subtitle, waiting.body].join(' '), E);
      Repo.update('RawNotifications', waiting.id, { transaction_id: tx.id });
    }
  }

  /** 8.3 */
  function handleContext(raw, result, input, E) {
    var full = Svc.fullText(input);
    var info = DianaMatch.contextInfo(input.source_app, full);
    result.context = info;
    raw.parse_status = 'context_only';
    if (result.status === 'failed') return null;
    var target = DianaMatch.contextTarget({ amount: result.amount, received_at: raw.received_at }, recentTxs(), E.contextMs);
    if (target) {
      applyContext(target, info, raw.id, full, E);
      raw.transaction_id = target.id;
    }
    return null;
  }

  /** Category from the context: service (GoFood -> Food & Drinks ...), else keywords on the context text. */
  function contextCategory(info, contextText, E) {
    if (info.category_id) return { category_id: info.category_id, category_source: 'context', confidence: 0.85 };
    var ctx = Svc.catCtx(E.settings);
    var k = DianaCategorize.matchKeyword((info.merchant + ' ' + contextText).toUpperCase(), ctx.keywordRules, ctx.expenseCategoryIds);
    if (k) return { category_id: k.category_id, category_source: 'context', confidence: 0.75 };
    return { category_id: 'lain', category_source: 'default', confidence: 0.2 };
  }

  function applyContext(tx, info, rawId, contextText, E) {
    var current = Repo.findBy('Transactions', 'id', tx.id) || tx;
    var patch = { raw_ids: Svc.appendRaw(current, rawId) };
    if (info.merchant) { patch.merchant_raw = info.merchant; patch.merchant_norm = DianaUtil.normalizeMerchant(info.merchant); }
    if (!current.note && info.service) patch.note = info.service;
    // MerchantRules and the user's own choice outrank the context layer (8.7)
    if (current.category_source !== 'user' && current.category_source !== 'merchant_rule') {
      var cat = contextCategory(info, contextText, E);
      if (cat.confidence > (current.confidence || 0) || current.category_id === 'lain') {
        patch.category_id = cat.category_id; patch.category_source = cat.category_source; patch.confidence = cat.confidence;
        if (current.status === 'needs_review' || current.status === 'confirmed') patch.status = Svc.statusFor(cat.confidence);
      }
    }
    return Svc.updateTx(current.id, patch, 'system', 'context');
  }

  return { capture: capture, captureQueued: captureQueued, processQueued: processQueued, reparse: reparse, sweep: sweep, env: env };
})();
