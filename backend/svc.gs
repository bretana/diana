/**
 * Diana — shared backend helpers (Repo + core glue) used by api.gs, capture.gs and txedit.gs.
 */
var Svc = (function () {
  var MAX_TEXT = 2000;

  function text(v) { return String(v === null || v === undefined ? '' : v).slice(0, MAX_TEXT); }

  function activeAccounts() { return Repo.all('Accounts').filter(function (a) { return a.active !== false; }); }

  function accountById(id) { return Repo.findBy('Accounts', 'id', id); }

  function categoriesById() {
    var map = {};
    Repo.all('Categories').forEach(function (c) { map[c.id] = c; });
    return map;
  }

  function catCtx(settings) {
    var cats = Repo.all('Categories').filter(function (c) { return c.active !== false; });
    return {
      settings: settings,
      keywordRules: Repo.all('KeywordRules'),
      merchantRules: Repo.all('MerchantRules'),
      expenseCategoryIds: cats.filter(function (c) { return c.kind === 'expense'; }).map(function (c) { return c.id; }),
      incomeCategoryIds: cats.filter(function (c) { return c.kind === 'income'; }).map(function (c) { return c.id; })
    };
  }

  function templates() { return DianaTemplates.effective(Repo.all('ParserTemplates')); }

  function parseCtx(settings) { return { accounts: activeAccounts(), settings: settings, templates: templates() }; }

  function fullText(input) { return [input.title, input.subtitle, input.body].join(' '); }

  /** confirmed / needs_review from confidence (8.7), pending stays pending. */
  function statusFor(confidence, opts) {
    opts = opts || {};
    if (opts.pending) return 'pending';
    if (opts.conflict) return 'needs_review';
    return confidence >= 0.7 ? 'confirmed' : 'needs_review';
  }

  function categorizeParse(result, input, settings, occurredAt) {
    var acc = accountById(result.account_id);
    return DianaCategorize.categorize({
      type: result.type_hint, direction: result.direction, amount: result.amount,
      occurred_at: occurredAt || '', liability: !!(acc && acc.is_liability),
      merchant_norm: DianaUtil.normalizeMerchant(result.merchant_raw),
      text: fullText(input) + ' ' + (result.bank_category || '')
    }, catCtx(settings));
  }

  function buildFromParse(result, input, rawId, occurredAt, now, settings) {
    var cat = categorizeParse(result, input, settings, occurredAt);
    return DianaTx.build({
      id: Repo.newId('tx'), now: now, occurred_at: occurredAt,
      account_id: result.account_id, direction: result.direction, type: cat.type || result.type_hint,
      amount: result.amount, merchant_raw: result.merchant_raw,
      category_id: cat.category_id, category_source: cat.category_source, confidence: cat.confidence,
      status: statusFor(cat.confidence, { pending: result.status === 'pending', conflict: result.direction_conflict }),
      source: 'notification', raw_ids: rawId
    }, settings);
  }

  // ---------------------------------------------------------------- periods (9.1)
  function periodFor(iso) { return DianaPeriod.resolve(Repo.all('Periods'), iso, Repo.settings()); }

  function currentPeriod(nowIso) {
    var p = periodFor(nowIso);
    p.progress = DianaPeriod.progress(p, nowIso);
    return p;
  }

  /** Re-stamp period_id on transactions from fromIso on (after a new salary/manual period start). */
  function repartition(fromIso) {
    var from = DianaUtil.ms(fromIso) - 40 * 86400000;
    Repo.all('Transactions').filter(function (t) { return DianaUtil.ms(t.occurred_at) >= from; }).forEach(function (t) {
      var id = periodFor(t.occurred_at).id;
      if (id !== t.period_id) Repo.update('Transactions', t.id, { period_id: id });
    });
  }

  /** A salary transaction may start a new period (9.1). */
  function maybeSalaryStart(tx) {
    if (!tx || tx.category_id !== 'gaji') return null;
    var row = DianaPeriod.salaryStart(tx, Repo.all('Periods'), Repo.settings());
    if (!row) return null;
    Repo.insert('Periods', row);
    Repo.audit('system', 'period', row.id, 'salary_start', null, row);
    repartition(row.start_at);
    return row;
  }

  function insertTx(tx, actor) {
    tx.period_id = periodFor(tx.occurred_at).id;
    Repo.insert('Transactions', tx);
    Repo.audit(actor || 'system', 'transaction', tx.id, 'create', null, tx);
    maybeSalaryStart(tx);
    return tx;
  }

  // ---------------------------------------------------------------- budget alerts (9.3)
  /**
   * Check the period's budgets after a change. New crossings are stored in AlertsSent (once per category,
   * threshold and period); rows below their threshold are removed so they can fire again.
   * channel 'notify' (iPhone notification from the capture reply) or 'app' (PWA banner + next digest).
   * Returns the text of the most important new alert, or null.
   */
  /** Budget rows in force in a period: a row with from_period (e.g. rent from P2027-01) starts in that period. */
  function budgetsFor(periodId) {
    return Repo.all('Budgets').filter(function (b) { return !b.from_period || !periodId || String(b.from_period) <= String(periodId); });
  }

  function budgetCheck(periodId, channel) {
    if (!periodId) return null;
    var settings = Repo.settings();
    var use = DianaBudget.usage(Repo.all('Transactions'), periodId, Repo.all('InstallmentCharges'));
    var res = DianaBudget.check(use, budgetsFor(periodId), Repo.all('AlertsSent'), periodId, settings);
    res.clear.slice().sort(function (a, b) { return b._row - a._row; }).forEach(function (r) { Repo.removeRow('AlertsSent', r); });
    if (!res.send.length) return null;
    var now = DianaUtil.nowIso();
    var cats = categoriesById();
    var cur = periodFor(now);
    var days = cur.id === periodId ? DianaPeriod.progress(cur, now).remaining : null;
    var texts = res.send.map(function (a) {
      Repo.insert('AlertsSent', { period_id: periodId, category_id: a.category_id, threshold: a.threshold, sent_at: now, channel: channel || 'app', digested_at: channel === 'notify' ? now : '' });
      return DianaBudget.alertText(a, cats[a.category_id], days);
    });
    // one alert per category: the highest threshold (send[] is sorted 100 before 80)
    var seen = {};
    var top = res.send.filter(function (a) { if (seen[a.category_id]) return false; seen[a.category_id] = true; return true; });
    return top.map(function (a) { return DianaBudget.alertText(a, cats[a.category_id], days); })[0] || texts[0];
  }

  /** Budget check for the periods of the given transactions; returns the first alert text. */
  function budgetCheckTxs(txList, channel) {
    var ids = {};
    var text = null;
    (txList || []).forEach(function (t) { if (t && t.period_id) ids[t.period_id] = true; });
    Object.keys(ids).forEach(function (pid) { var x = budgetCheck(pid, channel); if (x && !text) text = x; });
    return text;
  }

  /** Update a transaction with an audit row. Returns the new object. */
  function updateTx(id, patch, actor, action) {
    var before = Repo.findBy('Transactions', 'id', id);
    if (!before) throw Repo.userError('not_found');
    patch.updated_at = DianaUtil.nowIso();
    if (patch.occurred_at) patch.period_id = periodFor(patch.occurred_at).id;
    var after = Repo.update('Transactions', id, patch);
    Repo.audit(actor || 'system', 'transaction', id, action || 'update', before, after);
    if (after.category_id === 'gaji' && before.category_id !== 'gaji') maybeSalaryStart(after);
    // PRD 10.5: changing a transaction dated before an account's last check re-opens that check
    if (DianaRecon.affectsBalance(before, after)) {
      var earliest = DianaUtil.ms(before.occurred_at) <= DianaUtil.ms(after.occurred_at) ? before.occurred_at : after.occurred_at;
      Recon.reopenFor(before.account_id, earliest);
      if (after.account_id !== before.account_id) Recon.reopenFor(after.account_id, earliest);
    }
    return after;
  }

  function appendRaw(tx, rawId) {
    var ids = DianaUtil.splitList(tx.raw_ids);
    if (rawId && ids.indexOf(rawId) < 0) ids.push(rawId);
    return ids.join(',');
  }

  // Pay-later accounts the owner treats as a bill (owner, 22 Dec 2026: Kredivo is only used for water, electricity and
  // internet). Paying them from the bank is SPENDING in that category (counted in the budget); the debt side is not tracked.
  var BILL_PAYLATER = { kredivo: { category_id: 'tagihan', name: 'Kredivo payment' } };
  function billFor(accountId) { return BILL_PAYLATER[accountId] || null; }
  function billPaylaterIds() { var m = {}; Object.keys(BILL_PAYLATER).forEach(function (k) { m[k] = true; }); return m; }

  /** The bank out (and, if it came, the pay-later's own "payment received" notice) -> one expense on the bank. */
  function billPayment(out, inn, actor) {
    var bill = inn ? billFor(inn.account_id) : null;
    if (!bill || out.direction !== 'out' || (inn && inn.direction !== 'in')) return null;
    var ids = DianaUtil.splitList(out.raw_ids);
    if (inn) DianaUtil.splitList(inn.raw_ids).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    var after = updateTx(out.id, {
      type: 'expense', category_id: bill.category_id, category_source: 'default', confidence: 1, linked_id: '',
      merchant_raw: bill.name, merchant_norm: DianaUtil.normalizeMerchant(bill.name),
      status: out.status === 'pending' ? 'pending' : 'confirmed', raw_ids: ids.join(',')
    }, actor, 'bill_payment');
    if (inn && inn.id !== out.id) {
      updateTx(inn.id, { status: 'void', linked_id: out.id, note: 'Counted as a bill: ' + bill.name + ' (' + out.account_id + ')' }, actor, 'bill_payment');
      Repo.all('RawNotifications').filter(function (r) { return r.transaction_id === inn.id; })
        .forEach(function (r) { Repo.update('RawNotifications', r.id, { transaction_id: out.id }); });
    }
    return after;
  }

  var INTERNAL = { type: 'transfer_internal', category_id: 'transfer_internal', category_source: 'default', confidence: 1 };
  function internalPatch(extra) {
    var p = {};
    for (var k in INTERNAL) p[k] = INTERNAL[k];
    for (var j in extra) p[j] = extra[j];
    return p;
  }

  /**
   * Own money moved from one account to another without an `in` notice (8.6, top-ups):
   * the `out` becomes transfer_internal and a linked `in` is added on the target account.
   * feeTx (optional): the fee notice that revealed it, linked to the out so it isn't reused.
   */
  function makeTopup(outTx, toAccountId, opts) {
    opts = opts || {};
    var settings = Repo.settings();
    var from = accountById(outTx.account_id);
    var inTx = DianaTx.build({
      id: Repo.newId('tx'), now: DianaUtil.nowIso(), occurred_at: outTx.occurred_at,
      account_id: toAccountId, direction: 'in', type: 'transfer_internal', amount: outTx.amount,
      merchant_raw: (opts.label ? opts.label + ' from ' : 'Top-up from ') + (from ? from.name : outTx.account_id),
      category_id: 'transfer_internal', category_source: 'default', confidence: 1, status: 'confirmed',
      source: opts.source || 'notification', raw_ids: opts.rawId || '', linked_id: outTx.id,
      note: opts.note || ''
    }, settings);
    insertTx(inTx, opts.actor);
    var to = accountById(toAccountId);
    var outPatch = internalPatch({ status: 'confirmed', linked_id: inTx.id });
    if (!outTx.merchant_raw || DianaCategorize.isGenericMerchant(outTx.merchant_norm)) {
      outPatch.merchant_raw = (opts.label ? opts.label + ' to ' : 'Top-up to ') + (to ? to.name : toAccountId);
      outPatch.merchant_norm = DianaUtil.normalizeMerchant(outPatch.merchant_raw);
    }
    var out = updateTx(outTx.id, outPatch, opts.actor, 'topup_pair');
    if (opts.feeTx) updateTx(opts.feeTx.id, { linked_id: outTx.id }, opts.actor, 'topup_fee_link');
    return { out: out, in: inTx };
  }

  /** 8.6 pair: both transfer_internal and linked; the difference (if any) becomes a Bank Fees tx. */
  function pairTransfer(tx, other, fee, actor) {
    // the bank debited transfer + fee in one amount: the transfer becomes what arrived, the rest is the fee
    // (so the account still goes down by exactly what the bank took, and only the fee counts as spending)
    var pa = internalPatch({ status: tx.status === 'pending' ? 'pending' : 'confirmed', linked_id: other.id });
    var pb = internalPatch({ status: other.status === 'pending' ? 'pending' : 'confirmed', linked_id: tx.id });
    if (fee > 0) { if (tx.direction === 'out') pa.amount = tx.amount - fee; else pb.amount = other.amount - fee; }
    var a = updateTx(tx.id, pa, actor, 'transfer_pair');
    var b = updateTx(other.id, pb, actor, 'transfer_pair');
    if (fee > 0) {
      var out = tx.direction === 'out' ? a : b;
      insertTx(DianaTx.build({
        id: Repo.newId('tx'), now: DianaUtil.nowIso(), occurred_at: out.occurred_at, account_id: out.account_id,
        direction: 'out', type: 'fee', amount: fee, merchant_raw: 'Transfer fee', category_id: 'biaya_bank',
        category_source: 'default', confidence: 0.9, status: 'confirmed', source: out.source, linked_id: out.id
      }, Repo.settings()), actor);
    }
    return { a: a, b: b };
  }

  /** Remember a user's category for a merchant (MerchantRules, 6.5). Generic texts are never remembered. */
  function rememberMerchant(norm, categoryId, accountHint) {
    if (DianaCategorize.isGenericMerchant(norm)) return null;
    var now = DianaUtil.nowIso();
    var existing = Repo.findBy('MerchantRules', 'merchant_norm', norm);
    if (existing) {
      var after = Repo.update('MerchantRules', norm, { category_id: categoryId, last_used_at: now }, 'merchant_norm');
      Repo.audit('user', 'merchant_rule', norm, 'update', existing, after);
      return after;
    }
    var row = { merchant_norm: norm, category_id: categoryId, account_hint: accountHint || '', created_from: 'user', hits: 0, last_used_at: now };
    Repo.insert('MerchantRules', row);
    Repo.audit('user', 'merchant_rule', norm, 'create', null, row);
    return row;
  }

  function slimTx(t) {
    return {
      id: t.id, occurred_at: t.occurred_at, period_id: t.period_id, account_id: t.account_id,
      direction: t.direction, type: t.type, amount: t.amount, merchant_raw: t.merchant_raw,
      category_id: t.category_id, category_source: t.category_source, confidence: t.confidence,
      status: t.status, source: t.source, note: t.note, raw_ids: t.raw_ids, linked_id: t.linked_id,
      split_parent_id: t.split_parent_id, is_large_oneoff: t.is_large_oneoff, exclude_from_avg: t.exclude_from_avg,
      installment_plan_id: t.installment_plan_id || ''
    };
  }

  function slimRaw(r) {
    return {
      id: r.id, received_at: r.received_at, source_app: r.source_app, title: r.title, subtitle: r.subtitle,
      body: r.body, parse_status: r.parse_status, parse_result: r.parse_result_json,
      transaction_id: r.transaction_id, parser_version: r.parser_version
    };
  }

  return {
    budgetsFor: budgetsFor, text: text, activeAccounts: activeAccounts, accountById: accountById, categoriesById: categoriesById,
    catCtx: catCtx, templates: templates, parseCtx: parseCtx, fullText: fullText, statusFor: statusFor,
    categorizeParse: categorizeParse, buildFromParse: buildFromParse, insertTx: insertTx, updateTx: updateTx,
    appendRaw: appendRaw, billFor: billFor, billPaylaterIds: billPaylaterIds, billPayment: billPayment, internalPatch: internalPatch, makeTopup: makeTopup, pairTransfer: pairTransfer,
    rememberMerchant: rememberMerchant, slimTx: slimTx, slimRaw: slimRaw,
    periodFor: periodFor, currentPeriod: currentPeriod, repartition: repartition, maybeSalaryStart: maybeSalaryStart,
    budgetCheck: budgetCheck, budgetCheckTxs: budgetCheckTxs
  };
})();
