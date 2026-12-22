/**
 * Diana — capture health (PRD 11) and the digest text. PURE.
 */
var DianaHealth = (function () {
  var U = function () { return DianaUtil; };
  var DAY = 86400000;

  /**
   * Per app: last notification, count in 7 days, failed in 7 days, usually-active flag and status.
   *   usually active = on average >= 1 notification / 3 days over the last 30 days
   *   red    = usually active and silent >= silence_days, or >= 3 failed in 7 days
   *   yellow = any failed in 7 days, or usually active and silent >= 2 days
   * apps: names to always list (from Accounts.source_apps + context apps). raws: RawNotifications.
   */
  function apps(appNames, raws, nowIso, settings) {
    var now = U().ms(nowIso);
    var silence = U().toInt(settings.silence_days, 4);
    var m = {};
    var key = function (a) { return String(a || '').toLowerCase(); };
    (appNames || []).forEach(function (a) { if (a) m[key(a)] = { app: a, last_at: null, n7: 0, n30: 0, failed7: 0 }; });
    (raws || []).forEach(function (r) {
      var k = key(r.source_app);
      if (!k) return;
      var x = m[k] || (m[k] = { app: r.source_app, last_at: null, n7: 0, n30: 0, failed7: 0 });
      var t = U().ms(r.received_at);
      if (!x.last_at || t > U().ms(x.last_at)) x.last_at = r.received_at;
      if (now - t <= 7 * DAY) { x.n7++; if (r.parse_status === 'failed') x.failed7++; }
      if (now - t <= 30 * DAY) x.n30++;
    });
    return Object.keys(m).map(function (k) {
      var x = m[k];
      x.usually_active = x.n30 >= 10;
      x.silent_days = x.last_at ? Math.floor((now - U().ms(x.last_at)) / DAY) : null;
      if ((x.usually_active && x.silent_days >= silence) || x.failed7 >= 3) x.status = 'red';
      else if (x.failed7 > 0 || (x.usually_active && x.silent_days >= 2)) x.status = 'yellow';
      else x.status = x.last_at ? 'green' : 'grey';
      return x;
    }).sort(function (a, b) { return ['red', 'yellow', 'green', 'grey'].indexOf(a.status) - ['red', 'yellow', 'green', 'grey'].indexOf(b.status) || String(a.app).localeCompare(String(b.app)); });
  }

  /**
   * Digest lines (daily 21:00; weekly on Sunday). parts: { review, failed24: [apps], health, alerts: [text],
   * weekly: { out, count, top: [{name, amount}] } | null, budgetsHot: [text] }
   */
  function digest(parts, settings) {
    var lines = [];
    var silence = U().toInt(settings.silence_days, 4);
    (parts.alerts || []).forEach(function (a) { lines.push(a); });
    if (parts.review) lines.push('📝 ' + parts.review + ' transaction' + (parts.review === 1 ? '' : 's') + ' to review in Diana.');
    if (parts.failed24 && parts.failed24.length) lines.push('⚠️ Couldn\'t read notifications from ' + parts.failed24.join(', ') + '. Check the Raw Inbox.');
    (parts.health || []).forEach(function (h) {
      if (h.failed7 >= 3) lines.push('🛠️ ' + h.app + ' notifications may have changed format (' + h.failed7 + ' failed in 7 days). Update the template in Parser Lab.');
      if (h.usually_active && h.silent_days >= silence) lines.push('🔕 No notifications from ' + h.app + ' for ' + h.silent_days + ' days. The automation may be off (iOS update?).');
    });
    if (parts.weekly) {
      var w = parts.weekly;
      lines.push('📊 This week: spent ' + U().formatRpShort(w.out) + ' in ' + w.count + ' transaction' + (w.count === 1 ? '' : 's') +
        (w.top && w.top.length ? '. Top: ' + w.top.map(function (x) { return x.name + ' ' + U().formatRpShort(x.amount); }).join(', ') : '') + '.');
      (parts.budgetsHot || []).forEach(function (b) { lines.push(b); });
    }
    (parts.extra || []).forEach(function (x) { if (x) lines.push(x); });
    if (parts.reconDue) lines.push('⚖️ Weekly balance check: ' + parts.reconDue + ' account' + (parts.reconDue === 1 ? '' : 's') + ' to check (Accounts → Check balances, about 3 minutes).');
    return lines.length ? lines.join('\n') : null;
  }

  return { apps: apps, digest: digest };
})();
