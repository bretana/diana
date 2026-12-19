/**
 * Diana — periode budget.
 * Fase 0: hanya aturan fallback tanggal gajian (default 25). Deteksi gaji (mulai periode lebih awal,
 * tab Periods) ditambahkan di Fase 2 sesuai Bagian 9.1.
 */
var DianaPeriod = (function () {
  var U = function () { return DianaUtil; };
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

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

  return { fallbackFor: fallbackFor, progress: progress, previous: previous, MONTHS: MONTHS };
})();
