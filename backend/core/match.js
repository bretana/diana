/**
 * Diana — matching one notification/transaction against recent ones. PURE.
 *   dedupe (8.4), pending (8.5), internal-transfer pairing (8.6), top-up fee notices, context apps (8.3).
 * Inputs are plain rows (Transactions / RawNotifications with parse_result_json as an object).
 */
var DianaMatch = (function () {
  var U = function () { return DianaUtil; };
  var lower = function (s) { return String(s || '').toLowerCase(); };
  var gapMs = function (a, b) { return Math.abs(U().ms(a) - U().ms(b)); };

  function normBody(raw) {
    return lower([raw.title, raw.subtitle, raw.body].join(' ')).replace(/\s+/g, ' ').trim();
  }

  /**
   * 8.4 — cand: { source_app, account_id, direction, amount, received_at, body_norm }
   * raws: recent raws (not itself). Returns { action: 'merge'|'possible_duplicate', tx_id } or null.
   *  - different app of the same account, tx has no notice from cand's app yet -> merge
   *  - same app, identical normalized text -> merge
   *  - same app, different text -> possible_duplicate (new tx, linked to the old one)
   */
  function dedupe(cand, raws, windowMs) {
    if (!cand || !cand.account_id || !cand.amount) return null;
    var app = lower(cand.source_app);
    var appsByTx = {};
    raws.forEach(function (r) {
      if (r.transaction_id) (appsByTx[r.transaction_id] = appsByTx[r.transaction_id] || {})[lower(r.source_app)] = true;
    });
    var merge = null, mergeGap = Infinity, maybe = null, maybeGap = Infinity;
    raws.forEach(function (r) {
      var p = r.parse_result_json;
      if (!r.transaction_id || !p || typeof p !== 'object') return;
      if (r.parse_status !== 'parsed' && r.parse_status !== 'duplicate') return;
      if (p.account_id !== cand.account_id || p.direction !== cand.direction || p.amount !== cand.amount) return;
      var gap = gapMs(r.received_at, cand.received_at);
      if (gap > windowMs) return;
      var sameApp = lower(r.source_app) === app;
      if (!sameApp && !appsByTx[r.transaction_id][app]) {
        if (gap < mergeGap) { merge = r.transaction_id; mergeGap = gap; }
      } else if (sameApp && normBody(r) === cand.body_norm) {
        if (gap < mergeGap) { merge = r.transaction_id; mergeGap = gap; }
      } else if (sameApp && gap < maybeGap) {
        maybe = r.transaction_id; maybeGap = gap;
      }
    });
    if (merge) return { action: 'merge', tx_id: merge };
    if (maybe) return { action: 'possible_duplicate', tx_id: maybe };
    return null;
  }

  function sameMerchant(a, b) {
    var x = U().normalizeMerchant(a), y = U().normalizeMerchant(b);
    return !x || !y || x === y;
  }

  /** 8.5 — a pending tx this success/failed notice settles (same account, direction, amount, merchant). */
  function pendingFor(cand, txs, timeoutMs) {
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (t.status !== 'pending' || t.account_id !== cand.account_id || t.direction !== cand.direction || t.amount !== cand.amount) return;
      if (!sameMerchant(t.merchant_raw, cand.merchant_raw)) return;
      var gap = U().ms(cand.received_at) - U().ms(t.occurred_at);
      if (gap < -60000 || gap > timeoutMs) return;
      if (Math.abs(gap) < bestGap) { best = t; bestGap = Math.abs(gap); }
    });
    return best;
  }

  /** 8.5 — a "failed" notice cancels the matching pending (preferred) or confirmed tx within 24 h. */
  function failedTarget(cand, txs, timeoutMs) {
    var p = pendingFor(cand, txs, timeoutMs);
    if (p) return p;
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (t.status === 'void' || t.status === 'pending') return;
      if (t.account_id !== cand.account_id || t.direction !== cand.direction || t.amount !== cand.amount) return;
      if (!sameMerchant(t.merchant_raw, cand.merchant_raw)) return;
      var gap = gapMs(t.occurred_at, cand.received_at);
      if (gap <= 2 * 86400000 && gap < bestGap) { best = t; bestGap = gap; }
    });
    return best;
  }

  /** Pending txs older than the timeout (-> needs_review "did it go through?"). */
  function expiredPending(txs, nowIso, timeoutMs) {
    return txs.filter(function (t) { return t.status === 'pending' && U().ms(nowIso) - U().ms(t.occurred_at) > timeoutMs; });
  }

  var MAX_TRANSFER_FEE = 6500;
  var PAIRABLE = ['expense', 'income', 'transfer_internal'];

  /**
   * 8.6 — out from account A and in to account B (A != B), within windowMs, same amount or
   * in = out - fee (fee <= Rp6,500). Returns { tx, fee } (fee = out - in) or null.
   */
  function transferPair(tx, txs, windowMs) {
    if (!tx || tx.linked_id || tx.status === 'void' || tx.status === 'pending' || PAIRABLE.indexOf(tx.type) < 0) return null;
    if (!tx.account_id || tx.account_id === 'unknown') return null;
    var best = null, bestKey = Infinity;
    txs.forEach(function (o) {
      if (o.id === tx.id || o.linked_id || o.status === 'void' || o.status === 'pending' || PAIRABLE.indexOf(o.type) < 0) return;
      if (!o.account_id || o.account_id === 'unknown' || o.account_id === tx.account_id || o.direction === tx.direction) return;
      var out = tx.direction === 'out' ? tx : o, inn = tx.direction === 'out' ? o : tx;
      var fee = out.amount - inn.amount;
      if (fee < 0 || fee > MAX_TRANSFER_FEE) return;
      var gap = gapMs(o.occurred_at, tx.occurred_at);
      if (gap > windowMs) return;
      var key = fee * 1e9 + gap; // exact amount first, then closest in time
      if (key < bestKey) { best = { tx: o, fee: fee }; bestKey = key; }
    });
    return best;
  }

  /**
   * Top-up fee notice (e.g. OVO "biaya top up dari Bank BCA"): the bank `out` it belongs to.
   * fee: { occurred_at }, family: 'BCA'. accounts: to map family -> asset accounts.
   */
  function topupSource(fee, family, txs, accounts, windowMs) {
    var ids = accounts.filter(function (a) { return String(a.family).toUpperCase() === String(family).toUpperCase() && !a.is_liability; })
      .map(function (a) { return a.id; });
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (ids.indexOf(t.account_id) < 0 || t.direction !== 'out' || t.linked_id || t.status === 'void') return;
      if (t.type !== 'expense' && t.type !== 'transfer_internal') return;
      var gap = gapMs(t.occurred_at, fee.occurred_at);
      if (gap <= windowMs && gap < bestGap) { best = t; bestGap = gap; }
    });
    return best;
  }

  /** Reverse of topupSource: a new bank `out` finds an unlinked fee notice naming its family. feeRows: [{tx, topup_from}] */
  function topupFeeFor(bankTx, family, feeRows, windowMs) {
    if (bankTx.direction !== 'out' || bankTx.linked_id || (bankTx.type !== 'expense' && bankTx.type !== 'transfer_internal')) return null;
    var best = null, bestGap = Infinity;
    feeRows.forEach(function (f) {
      if (f.tx.linked_id || f.tx.status === 'void' || String(f.topup_from).toUpperCase() !== String(family).toUpperCase()) return;
      var gap = gapMs(f.tx.occurred_at, bankTx.occurred_at);
      if (gap <= windowMs && gap < bestGap) { best = f.tx; bestGap = gap; }
    });
    return best;
  }

  // ---- context apps (8.3): Gojek, Grab, Tokopedia, Shopee
  var SERVICES = [
    [/\bgo-?food\b/i, 'GoFood', 'makan'], [/\bgrab-?food\b/i, 'GrabFood', 'makan'],
    [/\bgo-?ride\b/i, 'GoRide', 'transport'], [/\bgo-?car\b/i, 'GoCar', 'transport'],
    [/\bgrab-?bike\b/i, 'GrabBike', 'transport'], [/\bgrab-?car\b/i, 'GrabCar', 'transport'],
    [/\bgo-?mart\b/i, 'GoMart', 'belanja_pribadi'], [/\bgrab-?mart\b/i, 'GrabMart', 'belanja_pribadi'],
    [/\bgo-?send\b/i, 'GoSend', 'transport'], [/\bgrab-?express\b/i, 'GrabExpress', 'transport']
  ];

  /**
   * What a context notice says: { service, merchant, category_id|null }.
   * Merchant = text after the service name up to the amount / "dibayar" (e.g. "GoFood Warung Bu Sri Rp45.000").
   */
  function contextInfo(sourceApp, text) {
    var t = String(text || '');
    for (var i = 0; i < SERVICES.length; i++) {
      var m = SERVICES[i][0].exec(t);
      if (!m) continue;
      var after = t.slice(m.index + m[0].length).replace(/^[\s:\-–]+/, '');
      var merchant = (after.split(/\s*(?:\bRp|\bIDR\b|\bdibayar\b|\bsebesar\b|[.,;!\n])/i)[0] || '').trim();
      return { service: SERVICES[i][1], merchant: merchant.slice(0, 80), category_id: SERVICES[i][2] };
    }
    return { service: String(sourceApp || ''), merchant: '', category_id: null };
  }

  /** Account tx (any account, out, same amount) a context notice belongs to, within windowMs. */
  function contextTarget(cand, txs, windowMs) {
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (t.direction !== 'out' || t.amount !== cand.amount || t.status === 'void' || t.category_source === 'context') return;
      if (t.source !== 'notification' || t.type === 'transfer_internal') return;
      var gap = gapMs(t.occurred_at, cand.received_at);
      if (gap <= windowMs && gap < bestGap) { best = t; bestGap = gap; }
    });
    return best;
  }

  /** Waiting context raw (context_only, no tx yet) for a new account tx. */
  function waitingContextFor(tx, raws, windowMs) {
    if (tx.direction !== 'out' || tx.type === 'transfer_internal' || tx.source !== 'notification') return null;
    var best = null, bestGap = Infinity;
    raws.forEach(function (r) {
      var p = r.parse_result_json;
      if (r.parse_status !== 'context_only' || r.transaction_id || !p || p.amount !== tx.amount) return;
      var gap = gapMs(r.received_at, tx.occurred_at);
      if (gap <= windowMs && gap < bestGap) { best = r; bestGap = gap; }
    });
    return best;
  }

  /** Context raws still waiting after waitMs -> become a tx with account "unknown". */
  function expiredContexts(raws, nowIso, waitMs) {
    return raws.filter(function (r) {
      return r.parse_status === 'context_only' && !r.transaction_id && r.parse_result_json &&
        r.parse_result_json.amount && U().ms(nowIso) - U().ms(r.received_at) > waitMs;
    });
  }

  return {
    normBody: normBody, dedupe: dedupe, pendingFor: pendingFor, failedTarget: failedTarget, expiredPending: expiredPending,
    transferPair: transferPair, topupSource: topupSource, topupFeeFor: topupFeeFor,
    contextInfo: contextInfo, contextTarget: contextTarget, waitingContextFor: waitingContextFor, expiredContexts: expiredContexts,
    MAX_TRANSFER_FEE: MAX_TRANSFER_FEE
  };
})();
