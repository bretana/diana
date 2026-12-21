/**
 * Diana — budget usage per category per period (PRD 9.2) and alerts (9.3). PURE.
 *   used = Σ expense + Σ fee + Σ installment charges − Σ refund/reimbursement (in, same category)
 *   Not counted: transfer_internal, adjustment, installment_parent, void, pending.
 *   needs_review counts in its guessed category AND in the "uncategorised" line.
 */
var DianaBudget = (function () {
  var U = function () { return DianaUtil; };
  var COUNTED_OUT = ['expense', 'fee'];
  var COUNTED_BACK = ['refund', 'reimbursement'];

  function contribution(t) {
    if (t.status === 'void' || t.status === 'pending') return 0;
    if (t.direction === 'out' && COUNTED_OUT.indexOf(t.type) >= 0) return t.amount;
    if (t.direction === 'in' && COUNTED_BACK.indexOf(t.type) >= 0) return -t.amount;
    return 0;
  }

  /** { by_category: {id: used}, uncategorised, total } for one period. charges: InstallmentCharges rows. */
  function usage(txs, periodId, charges) {
    var by = {}, unc = 0, total = 0;
    txs.forEach(function (t) {
      if (t.period_id !== periodId) return;
      var v = contribution(t);
      if (!v) return;
      by[t.category_id] = (by[t.category_id] || 0) + v;
      total += v;
      if ((t.status === 'needs_review' || t.status === 'possible_duplicate') && v > 0) unc += v;
    });
    (charges || []).forEach(function (c) {
      if (c.period_id !== periodId || !c.amount) return;
      by[c.category_id] = (by[c.category_id] || 0) + c.amount;
      total += c.amount;
    });
    return { by_category: by, uncategorised: unc, total: total };
  }

  function thresholds(settings) {
    var t = U().splitList(settings.alert_thresholds || '80,100').map(function (x) { return U().toInt(x, 0); })
      .filter(function (x) { return x > 0; });
    return t.sort(function (a, b) { return a - b; });
  }

  function activeBudgets(budgets) {
    var m = {};
    (budgets || []).forEach(function (b) {
      if (b.active === false || String(b.active) === 'false' || !(b.limit > 0)) return;
      m[b.category_id] = b.limit;
    });
    return m;
  }

  /**
   * Alerts to send and AlertsSent rows to clear (9.3): each threshold once per category per period;
   * a row is cleared when usage drops below its threshold so it can fire again.
   * sent: AlertsSent rows. Returns { send: [{category_id, threshold, used, limit}], clear: [row] }
   */
  function check(use, budgets, sent, periodId, settings) {
    var lim = activeBudgets(budgets);
    var ths = thresholds(settings);
    var have = {};
    var clear = [];
    (sent || []).forEach(function (r) {
      if (r.period_id !== periodId) return;
      var l = lim[r.category_id], used = use.by_category[r.category_id] || 0;
      if (!l || used * 100 < r.threshold * l) clear.push(r);
      else have[r.category_id + ':' + r.threshold] = true;
    });
    var send = [];
    Object.keys(lim).forEach(function (cat) {
      var used = use.by_category[cat] || 0;
      ths.forEach(function (th) {
        if (used * 100 >= th * lim[cat] && !have[cat + ':' + th]) send.push({ category_id: cat, threshold: th, used: used, limit: lim[cat] });
      });
    });
    send.sort(function (a, b) { return b.threshold - a.threshold || b.used / b.limit - a.used / a.limit; });
    return { send: send, clear: clear };
  }

  /**
   * Alert text (English UI). daysLeft = days until the next period starts (incl. today), null for past periods.
   *  "⛽ Fuel 80%: Rp800K of Rp1M. Rp200K left for 9 days."
   *  "🚨 Food & Drinks over budget by Rp150K (Rp2.15M / Rp2M)."
   */
  function alertText(a, cat, daysLeft) {
    var name = cat ? cat.name : a.category_id;
    var icon = cat && cat.icon ? cat.icon + ' ' : '';
    var S = U().formatRpShort;
    if (a.used > a.limit || a.threshold >= 100) {
      var over = a.used - a.limit;
      return over > 0
        ? '🚨 ' + name + ' over budget by ' + S(over) + ' (' + S(a.used) + ' / ' + S(a.limit) + ').'
        : '🚨 ' + name + ' budget used up: ' + S(a.used) + ' of ' + S(a.limit) + '.';
    }
    return icon + name + ' ' + Math.floor(a.used * 100 / a.limit) + '%: ' + S(a.used) + ' of ' + S(a.limit) + '.' +
      ' ' + S(a.limit - a.used) + ' left' + (daysLeft ? ' for ' + daysLeft + ' day' + (daysLeft === 1 ? '' : 's') : '') + '.';
  }

  /** Rows for the Budget screen: every expense category, with or without a limit. */
  function rows(use, budgets, categories) {
    var lim = activeBudgets(budgets);
    return categories.filter(function (c) { return c.kind === 'expense' && c.active !== false; }).map(function (c) {
      var used = use.by_category[c.id] || 0, l = lim[c.id] || 0;
      return { category_id: c.id, used: used, limit: l, left: l ? l - used : null, pct: l ? Math.round(used * 100 / l) : null };
    }).sort(function (a, b) {
      if (!!b.limit !== !!a.limit) return b.limit ? 1 : -1;
      return (b.pct || 0) - (a.pct || 0) || b.used - a.used;
    });
  }

  return { usage: usage, check: check, alertText: alertText, rows: rows, thresholds: thresholds, contribution: contribution };
})();
