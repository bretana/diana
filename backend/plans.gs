/**
 * Diana — planned payments and savings goals (Plans tab). Pure logic in core/plans.js, used by "Safe to spend".
 */
var Plans = (function () {
  function rows() { return Repo.all('Plans'); }

  function amountOf(v) {
    var n = typeof v === 'number' ? v : DianaUtil.toInt(String(v === undefined ? '' : v).replace(/[^\d-]/g, ''), NaN);
    if (!isFinite(n) || n < 0 || Math.round(n) !== n) throw Repo.userError('bad_amount');
    return n;
  }
  function dateOf(v) {
    var s = String(v || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { var p = s.split('-'); return DianaUtil.jktIso(+p[0], +p[1], +p[2]); }
    if (s && isFinite(DianaUtil.ms(s))) return DianaUtil.normalizeIso(s);
    throw Repo.userError('bad_date');
  }

  /** Everything the Plan screen shows (also what bootstrap passes to Safe to spend). */
  function view(now, txs) {
    now = now || DianaUtil.nowIso();
    var period = Svc.currentPeriod(now);
    var all = rows();
    txs = txs || Repo.all('Transactions').filter(function (t) { return t.status !== 'void'; });
    return {
      period: period,
      payments: DianaPlans.payments(all, txs),
      goals: DianaPlans.goals(all, period)
    };
  }

  /** plan.list */
  function list() { return { data: view() }; }

  /**
   * plan.save { id?, kind: 'payment'|'goal', name, amount, due (yyyy-mm-dd), category_id (payment), monthly, kept_in (goal) }
   */
  function save(d) {
    d = d || {};
    var kind = d.kind === 'goal' ? 'goal' : d.kind === 'payment' ? 'payment' : null;
    if (!kind) throw Repo.userError('bad_kind');
    var name = Svc.text(d.name || '').trim().slice(0, 60);
    if (!name) throw Repo.userError('name_required');
    var patch = { kind: kind, name: name, amount: amountOf(d.amount), note: Svc.text(d.note || '').slice(0, 200) };
    if (kind === 'payment') {
      var cats = Svc.categoriesById();
      if (!cats[d.category_id] || cats[d.category_id].kind !== 'expense') throw Repo.userError('bad_category');
      if (!patch.amount) throw Repo.userError('bad_amount');
      patch.category_id = d.category_id;
      patch.due_at = dateOf(d.due);
    } else {
      patch.monthly = amountOf(d.monthly || 0);
      patch.due_at = d.due ? dateOf(d.due) : '';
      patch.kept_in = d.kept_in && Svc.accountById(String(d.kept_in)) ? String(d.kept_in) : '';
    }
    var now = DianaUtil.nowIso();
    var before = d.id ? Repo.findBy('Plans', 'id', String(d.id)) : null;
    var after;
    if (before) {
      after = Repo.update('Plans', before.id, patch);
    } else {
      patch.id = Repo.newId('pl');
      patch.status = 'active';
      patch.created_at = now;
      patch.start_at = d.start ? dateOf(d.start) : now; // a payment counts spending in its category from now on
      after = Repo.insert('Plans', patch);
    }
    Repo.audit('user', 'plan', after.id, before ? 'update' : 'create', before, after);
    return { data: view() };
  }

  /** plan.remove { id } — a goal also drops its savings rows */
  function remove(d) {
    var p = Repo.findBy('Plans', 'id', String(d && d.id || ''));
    if (!p) throw Repo.userError('not_found');
    Repo.update('Plans', p.id, { status: 'cancelled' });
    if (p.kind === 'goal') rows().filter(function (s) { return s.kind === 'saving' && s.goal_id === p.id && s.status !== 'cancelled'; })
      .forEach(function (s) { Repo.update('Plans', s.id, { status: 'cancelled' }); });
    Repo.audit('user', 'plan', p.id, 'remove', p, null);
    return { data: view() };
  }

  /** plan.saving { goal_id, amount (negative = take back), kept_in ('' = moved out of my tracked cash) } */
  function saving(d) {
    d = d || {};
    var g = Repo.findBy('Plans', 'id', String(d.goal_id || ''));
    if (!g || g.kind !== 'goal' || g.status === 'cancelled') throw Repo.userError('not_found');
    var raw = String(d.amount === undefined ? '' : d.amount).replace(/[^\d-]/g, '');
    var amount = DianaUtil.toInt(raw, NaN);
    if (!isFinite(amount) || !amount) throw Repo.userError('bad_amount');
    var keptIn = d.kept_in && Svc.accountById(String(d.kept_in)) ? String(d.kept_in) : '';
    var row = { id: Repo.newId('pl'), kind: 'saving', goal_id: g.id, name: g.name, amount: amount, kept_in: keptIn,
      start_at: DianaUtil.nowIso(), created_at: DianaUtil.nowIso(), status: 'active', note: Svc.text(d.note || '').slice(0, 200) };
    Repo.insert('Plans', row);
    Repo.audit('user', 'plan', row.id, 'saving', null, row);
    return { data: view() };
  }

  /** plan.pause { goal_id, paused: bool } — skip this period's amount of a goal */
  function pause(d) {
    var g = Repo.findBy('Plans', 'id', String(d && d.goal_id || ''));
    if (!g || g.kind !== 'goal') throw Repo.userError('not_found');
    var period = Svc.currentPeriod(DianaUtil.nowIso());
    Repo.update('Plans', g.id, { paused_period: d.paused ? period.id : '' });
    return { data: view() };
  }

  return { view: view, list: list, save: save, remove: remove, saving: saving, pause: pause };
})();
