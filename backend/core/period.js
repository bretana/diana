/**
 * Diana — budget periods (PRD 9.1). PURE.
 * A period starts when a salary is detected on/after salary_window_start_day (20) and before the payday
 * fallback (25th 00:00); otherwise on the 25th 00:00. Salary after the fallback doesn't move the period.
 * Stored starts (Periods tab): 'salary_detected' and 'manual' rows. Fallback starts are computed.
 */
var DianaPeriod = (function () {
  var U = function () { return DianaUtil; };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function fallbackFor(iso, payday) {
    payday = payday || 25;
    var p = U().jktParts(iso);
    var y = p.y, m = p.m;
    if (p.d < payday) { m -= 1; if (m < 1) { m = 12; y -= 1; } }
    var start = U().jktIso(y, m, payday);
    var next = U().jktIso(y, m + 1, payday);
    return build('P' + y + '-' + U().pad(m), start, next, 'fallback_' + payday);
  }

  function build(id, startIso, nextStartIso, reason) {
    var s = U().jktParts(startIso);
    var lastDay = U().jktParts(new Date(U().ms(nextStartIso) - 1000));
    var days = Math.round((U().ms(nextStartIso) - U().ms(startIso)) / 86400000);
    return {
      id: id,
      start_at: startIso,
      next_start_at: nextStartIso,
      start_reason: reason,
      days: days,
      label: s.d + ' ' + MONTHS[s.m - 1] + ' – ' + lastDay.d + ' ' + MONTHS[lastDay.m - 1]
    };
  }

  /** hari ke-N (1-based) dan sisa hari termasuk hari ini */
  function progress(period, nowIso) {
    var dayStart = U().ms(U().startOfDayIso(nowIso));
    var idx = Math.floor((dayStart - U().ms(period.start_at)) / 86400000) + 1;
    idx = Math.max(1, Math.min(period.days, idx));
    return { day: idx, days: period.days, remaining: period.days - idx + 1 };
  }

  function previous(period, payday) {
    return fallbackFor(new Date(U().ms(period.start_at) - 1000).toISOString(), payday);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function windowStart(y, m, settings) { return U().jktIso(y, m, U().toInt(settings.salary_window_start_day, 20)); }

  /**
   * Period start boundaries for the months around isoAt (2 before .. 1 after).
   * Per month: the earliest stored start inside [20th 00:00, 25th 00:00) wins, else the 25th 00:00.
   * Manual starts outside that window are extra boundaries.
   * stored: [{ id, start_at, start_reason, salary_tx_id }]
   */
  function boundaries(stored, isoAt, settings) {
    settings = settings || {};
    var payday = U().toInt(settings.payday_fallback_day, 25);
    var p = U().jktParts(isoAt);
    var out = [];
    var used = {};
    for (var k = -3; k <= 1; k++) {
      var y = p.y, m = p.m + k;
      while (m < 1) { m += 12; y--; }
      while (m > 12) { m -= 12; y++; }
      var ws = U().ms(windowStart(y, m, settings)), fb = U().ms(U().jktIso(y, m, payday));
      var inWin = (stored || []).filter(function (r) { var t = U().ms(r.start_at); return t >= ws && t < fb; })
        .sort(function (a, b) { return U().ms(a.start_at) - U().ms(b.start_at); })[0];
      var id = 'P' + y + '-' + pad2(m);
      if (inWin) { used[inWin.start_at] = true; out.push({ id: id, start_at: U().normalizeIso(inWin.start_at), reason: inWin.start_reason || 'manual', salary_tx_id: inWin.salary_tx_id || '' }); }
      else out.push({ id: id, start_at: U().jktIso(y, m, payday), reason: 'fallback_' + payday, salary_tx_id: '' });
    }
    (stored || []).forEach(function (r) {
      if (used[r.start_at] || r.start_reason !== 'manual') return;
      var d = U().jktParts(r.start_at);
      out.push({ id: 'P' + d.y + '-' + pad2(d.m) + '-' + pad2(d.d), start_at: U().normalizeIso(r.start_at), reason: 'manual', salary_tx_id: '' });
    });
    return out.sort(function (a, b) { return U().ms(a.start_at) - U().ms(b.start_at); });
  }

  /** The period containing isoAt, honouring stored salary/manual starts. */
  function resolve(stored, isoAt, settings) {
    var bs = boundaries(stored, isoAt, settings);
    var t = U().ms(isoAt);
    for (var i = bs.length - 2; i >= 0; i--) {
      if (U().ms(bs[i].start_at) <= t) {
        var per = build(bs[i].id, bs[i].start_at, bs[i + 1].start_at, bs[i].reason);
        per.salary_tx_id = bs[i].salary_tx_id;
        return per;
      }
    }
    return fallbackFor(isoAt, U().toInt((settings || {}).payday_fallback_day, 25));
  }

  /** The period before `period` (same rules). */
  function previousOf(stored, period, settings) {
    return resolve(stored, U().toIso(new Date(U().ms(period.start_at) - 1000)), settings);
  }

  /**
   * Does this salary transaction start a new period? Yes when it falls in [20th, 25th 00:00) of its month,
   * the running period is >= 20 days old, and no salary/manual start exists in that window yet.
   * Returns the Periods row to store, or null.
   */
  function salaryStart(tx, stored, settings) {
    if (!tx || tx.category_id !== 'gaji' || tx.direction !== 'in' || tx.status === 'void' || tx.status === 'pending') return null;
    var payday = U().toInt(settings.payday_fallback_day, 25);
    var d = U().jktParts(tx.occurred_at);
    var t = U().ms(tx.occurred_at);
    if (t < U().ms(windowStart(d.y, d.m, settings)) || t >= U().ms(U().jktIso(d.y, d.m, payday))) return null;
    var current = resolve(stored, tx.occurred_at, settings);
    if (current.start_reason !== 'fallback_' + payday && U().ms(current.start_at) >= U().ms(windowStart(d.y, d.m, settings))) return null;
    if ((t - U().ms(current.start_at)) / 86400000 < 20) return null;
    return { id: 'P' + d.y + '-' + pad2(d.m), start_at: U().normalizeIso(tx.occurred_at), end_at: '', start_reason: 'salary_detected', salary_tx_id: tx.id };
  }

  return {
    fallbackFor: fallbackFor, progress: progress, previous: previous, MONTHS: MONTHS,
    boundaries: boundaries, resolve: resolve, previousOf: previousOf, salaryStart: salaryStart
  };
})();
