/**
 * Diana — planned money (owner, 22 Dec 2026). PURE.
 * payments: one-off payments with a due date (tax, renovation). A payment is paid by SPENDING in its category from
 *   its start date on (no manual "mark as paid"): several payments of one category are filled oldest due first.
 * goals: savings goals with a target and a monthly amount. Money set aside is a `saving` row: kept in a tracked
 *   account (kept_in = account id: still in that balance, so not spendable) or moved out (kept_in '': already gone).
 *   A goal can be paused for one period.
 */
var DianaPlans = (function () {
  var U = function () { return DianaUtil; };
  var DAY = 86400000;
  function ms(iso) { return iso ? U().ms(iso) : 0; }
  function live(p) { return p.status !== 'cancelled' && p.status !== 'deleted'; }

  /** [{ id, name, category_id, amount, due_at, start_at, paid, remaining, done }] sorted by due date */
  function payments(plans, txs) {
    var list = (plans || []).filter(function (p) { return p.kind === 'payment' && live(p); });
    var byCat = {};
    list.forEach(function (p) { (byCat[p.category_id] = byCat[p.category_id] || []).push(p); });
    var out = [];
    Object.keys(byCat).forEach(function (cat) {
      var ps = byCat[cat].sort(function (a, b) { return ms(a.due_at) - ms(b.due_at); });
      var since = Math.min.apply(null, ps.map(function (p) { return ms(p.start_at || p.created_at); }));
      var pool = (txs || []).reduce(function (s, t) {
        return t.category_id === cat && ms(t.occurred_at) >= since ? s + DianaBudget.contribution(t) : s;
      }, 0);
      ps.forEach(function (p) {
        var amount = U().toInt(p.amount, 0);
        var paid = Math.max(0, Math.min(amount, pool));
        pool -= paid;
        out.push({ id: p.id, name: p.name, category_id: cat, amount: amount, due_at: p.due_at, start_at: p.start_at,
          paid: paid, remaining: amount - paid, done: paid >= amount, note: p.note || '' });
      });
    });
    return out.sort(function (a, b) { return ms(a.due_at) - ms(b.due_at); });
  }

  /**
   * [{ id, name, target, monthly, target_at, kept_in, saved, saved_period, held: { accountId: amount }, due, paused }]
   * period: { id, start_at, days }
   */
  function goals(plans, period) {
    var start = ms(period.start_at), end = start + period.days * DAY;
    var savings = (plans || []).filter(function (p) { return p.kind === 'saving' && live(p); });
    return (plans || []).filter(function (p) { return p.kind === 'goal' && live(p); }).map(function (g) {
      var mine = savings.filter(function (s) { return s.goal_id === g.id; });
      var saved = 0, inPeriod = 0, held = {};
      mine.forEach(function (s) {
        var a = U().toInt(s.amount, 0);
        saved += a;
        var at = ms(s.start_at || s.created_at);
        if (at >= start && at < end) inPeriod += a;
        if (s.kept_in) held[s.kept_in] = (held[s.kept_in] || 0) + a;
      });
      var monthly = U().toInt(g.monthly, 0), target = U().toInt(g.amount, 0);
      var paused = g.paused_period === period.id;
      var due = paused ? 0 : Math.max(0, Math.min(monthly - inPeriod, target ? target - saved : Infinity));
      return { id: g.id, name: g.name, target: target, monthly: monthly, target_at: g.due_at, kept_in: g.kept_in || '',
        saved: saved, saved_period: inPeriod, held: held, due: Math.max(0, due), paused: paused, note: g.note || '' };
    });
  }

  return { payments: payments, goals: goals };
})();
