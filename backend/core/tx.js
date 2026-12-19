/**
 * Diana — pembentukan transaksi, ringkasan periode, saldo seharusnya.
 * PURE.
 */
var DianaTx = (function () {
  var U = function () { return DianaUtil; };

  /**
   * Bentuk objek Transaction lengkap.
   * f: { id, now, occurred_at, account_id, direction, type, amount, merchant_raw, category_id,
   *      category_source, confidence, status?, source, raw_ids?, note? }
   */
  function build(f, settings) {
    settings = settings || {};
    var payday = U().toInt(settings.payday_fallback_day, 25);
    var threshold = U().toInt(settings.large_oneoff_threshold, 1000000);
    var occurred = U().normalizeIso(f.occurred_at) || f.now;
    var amount = f.amount;
    if (typeof amount !== 'number' || !isFinite(amount) || Math.round(amount) !== amount || amount <= 0) {
      throw new Error('amount_must_be_positive_integer');
    }
    var confidence = typeof f.confidence === 'number' ? f.confidence : 0.2;
    var status = f.status || (confidence >= 0.7 ? 'confirmed' : 'needs_review');
    var large = f.type === 'expense' && amount >= threshold;
    return {
      id: f.id,
      occurred_at: occurred,
      created_at: f.now,
      updated_at: f.now,
      period_id: DianaPeriod.fallbackFor(occurred, payday).id,
      account_id: f.account_id || 'unknown',
      direction: f.direction,
      type: f.type,
      amount: amount,
      merchant_raw: f.merchant_raw || '',
      merchant_norm: U().normalizeMerchant(f.merchant_raw || ''),
      category_id: f.category_id || 'lain',
      category_source: f.category_source || 'default',
      confidence: confidence,
      status: status,
      source: f.source,
      raw_ids: f.raw_ids || '',
      linked_id: f.linked_id || '',
      split_parent_id: '',
      installment_plan_id: '',
      is_large_oneoff: large,
      exclude_from_avg: large,
      note: f.note || ''
    };
  }

  function countable(t) { return t.status !== 'pending' && t.status !== 'void'; }

  /** Kontribusi ke "keluar" (positif) — refund/penggantian mengurangi keluar. */
  function outValue(t) {
    if (!countable(t)) return 0;
    if (t.direction === 'out' && (t.type === 'expense' || t.type === 'fee')) return t.amount;
    if (t.direction === 'in' && (t.type === 'refund' || t.type === 'reimbursement')) return -t.amount;
    return 0;
  }
  function inValue(t) {
    if (!countable(t)) return 0;
    if (t.direction === 'in' && (t.type === 'income' || t.type === 'cashback')) return t.amount;
    return 0;
  }

  /** Ringkasan Beranda */
  function summary(txs, period, nowIso) {
    var dayStart = U().ms(U().startOfDayIso(nowIso));
    var weekStart = U().ms(U().startOfWeekIso(nowIso));
    var s = { out: 0, in: 0, net: 0, today_out: 0, week_out: 0, needs_review: 0, pending: 0, by_category: {} };
    txs.forEach(function (t) {
      if (t.status === 'needs_review' || t.status === 'possible_duplicate') s.needs_review++;
      if (t.status === 'pending') s.pending++;
      var o = outValue(t);
      var at = U().ms(t.occurred_at);
      if (at >= dayStart) s.today_out += o;
      if (at >= weekStart) s.week_out += o;
      if (t.period_id !== period.id) return;
      s.out += o;
      s.in += inValue(t);
      if (o) s.by_category[t.category_id] = (s.by_category[t.category_id] || 0) + o;
    });
    s.net = s.in - s.out;
    var prog = DianaPeriod.progress(period, nowIso);
    var dailyAvg = prog.day > 0 ? s.out / prog.day : 0;
    s.projection = Math.round(s.out + dailyAvg * (prog.remaining - 1));
    s.top_categories = Object.keys(s.by_category)
      .map(function (k) { return { category_id: k, amount: s.by_category[k] }; })
      .filter(function (x) { return x.amount > 0; })
      .sort(function (a, b) { return b.amount - a.amount; })
      .slice(0, 5);
    delete s.by_category;
    return s;
  }

  /**
   * Saldo seharusnya (Bagian 10.2) sejak rekonsiliasi terakhir atau saldo awal.
   * Aset: saldo + in − out. Utang: tagihan + belanja(out) − pembayaran/refund(in).
   */
  function expectedBalance(account, txs) {
    var base = account.last_reconciled_at ? account.last_reconciled_balance : account.opening_balance;
    var since = account.last_reconciled_at || account.opening_date || null;
    var sinceMs = since ? U().ms(since) : -Infinity;
    var bal = U().toInt(base, 0);
    txs.forEach(function (t) {
      if (t.account_id !== account.id || !countable(t)) return;
      if (U().ms(t.occurred_at) < sinceMs) return;
      var sign = t.direction === 'in' ? 1 : -1;
      if (account.is_liability) sign = -sign;
      bal += sign * t.amount;
    });
    return bal;
  }

  return { build: build, summary: summary, expectedBalance: expectedBalance, countable: countable, outValue: outValue, inValue: inValue };
})();
