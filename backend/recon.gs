/**
 * Diana — weekly balance check (PRD 10) and instalments (6.12). Logic in core/recon.js.
 */
var Recon = (function () {
  function liveTxs() { return Repo.all('Transactions').filter(function (t) { return t.status !== 'void'; }); }

  /** Latest balance seen in a notification of this account (a hint for the check screen). */
  function hints() {
    var out = {};
    Repo.all('RawNotifications').forEach(function (r) {
      var p = r.parse_result_json;
      if (!p || typeof p !== 'object' || !p.account_id || p.balance_after === null || p.balance_after === undefined) return;
      var cur = out[p.account_id];
      if (!cur || DianaUtil.ms(r.received_at) > DianaUtil.ms(cur.at)) out[p.account_id] = { amount: p.balance_after, at: r.received_at, app: r.source_app };
    });
    return out;
  }

  function accountView(a, txs, now, hint) {
    var never = !a.last_reconciled_at;
    return {
      id: a.id, name: a.name, type: a.type, is_liability: a.is_liability,
      expected: DianaTx.expectedBalance(a, txs),
      status: DianaRecon.status(a, now),
      last_reconciled_at: a.last_reconciled_at || '', last_reconciled_balance: never ? null : a.last_reconciled_balance,
      opening_balance: a.opening_balance, never: never, hint: hint || null
    };
  }

  /** recon.list: every active account with its expected balance and check status, plus instalment plans. */
  function list() {
    var now = DianaUtil.nowIso();
    var txs = liveTxs();
    var h = hints();
    var accounts = Repo.all('Accounts').filter(function (a) { return a.active !== false; })
      .map(function (a) { return accountView(a, txs, now, h[a.id]); });
    return { data: { now: now, accounts: accounts, installments: installmentRows(now) } };
  }

  /**
   * recon.submit { account_id, actual_balance, resolution?: { kind, category_id?, note? } | { kind: 'later' } }
   * diff 0 → matched. diff ≠ 0 without a resolution → { needs_resolution, diff, options } and nothing is saved.
   */
  function submit(d) {
    var a = Svc.accountById(String(d.account_id || ''));
    if (!a) throw Repo.userError('invalid_account');
    var actual = typeof d.actual_balance === 'number' ? d.actual_balance : DianaUtil.toInt(String(d.actual_balance).replace(/[^\d-]/g, ''), NaN);
    if (!isFinite(actual) || Math.round(actual) !== actual) throw Repo.userError('invalid_balance');
    var now = DianaUtil.nowIso();
    var expected = DianaTx.expectedBalance(a, liveTxs());
    var diff = actual - expected;
    var never = !a.last_reconciled_at;
    var r = d.resolution || null;
    if (diff && !r) {
      return { data: { needs_resolution: true, diff: diff, expected: expected, direction: DianaRecon.diffDirection(a, diff), options: DianaRecon.options(a, diff, never) } };
    }

    var row = { id: Repo.newId('rc'), account_id: a.id, at: now, expected_balance: expected, actual_balance: actual, diff: diff, status: 'matched', resolution_json: '' };
    var created = null;
    if (diff && r.kind === 'later') {
      row.status = 'open';
      row.resolution_json = { kind: 'later' };
      Repo.insert('Reconciliations', row);
      Repo.audit('user', 'reconciliation', row.id, 'open', null, row);
      return { data: { status: 'open', diff: diff, account: accountView(a, liveTxs(), now) } };
    }
    if (diff) {
      if (DianaRecon.options(a, diff, never).indexOf(r.kind) < 0) throw Repo.userError('invalid_resolution');
      if (r.kind === 'opening') {
        Repo.update('Accounts', a.id, { opening_balance: DianaUtil.toInt(a.opening_balance, 0) + diff });
      } else {
        var f = DianaRecon.resolutionTx(a, diff, { kind: r.kind, category_id: r.category_id, note: Svc.text(r.note || '') });
        if (f.category_id && !Svc.categoriesById()[f.category_id]) throw Repo.userError('invalid_category');
        // one second before the check, so it belongs to the closed week and is not counted twice
        var at = DianaUtil.toIso(new Date(DianaUtil.ms(now) - 1000));
        created = DianaTx.build({
          id: Repo.newId('tx'), now: now, occurred_at: at, account_id: a.id, direction: f.direction, type: f.type,
          amount: f.amount, merchant_raw: f.merchant_raw, category_id: f.category_id, category_source: 'user', confidence: 1,
          status: 'confirmed', source: 'reconciliation', note: f.note
        }, Repo.settings());
        Svc.insertTx(created, 'user');
      }
      row.status = 'resolved';
      row.resolution_json = { kind: r.kind, tx_id: created ? created.id : '', category_id: created ? created.category_id : '' };
    }
    Repo.insert('Reconciliations', row);
    var after = Repo.update('Accounts', a.id, { last_reconciled_at: now, last_reconciled_balance: actual });
    Repo.audit('user', 'reconciliation', row.id, row.status, null, row);
    var res = { data: { status: row.status, diff: diff, tx: created ? Svc.slimTx(created) : null, account: accountView(after, liveTxs(), now) } };
    if (created) res.notify = Svc.budgetCheckTxs([created], 'app');
    return res;
  }

  /**
   * Called after a balance-changing edit of a transaction dated before the account's last check:
   * later checks re-open and the account falls back to the previous check (or its opening balance).
   */
  function reopenFor(accountId, iso) {
    var a = Svc.accountById(accountId);
    if (!a || !a.last_reconciled_at || DianaUtil.ms(iso) >= DianaUtil.ms(a.last_reconciled_at)) return false;
    var res = DianaRecon.reopen(a.id, Repo.all('Reconciliations'), iso);
    res.reopen.slice().sort(function (x, y) { return y._row - x._row; }).forEach(function (row) {
      Repo.updateRow('Reconciliations', row, { status: 'reopened' });
    });
    var patch = res.base ? { last_reconciled_at: res.base.at, last_reconciled_balance: res.base.actual_balance }
      : { last_reconciled_at: '', last_reconciled_balance: '' };
    Repo.update('Accounts', a.id, patch);
    Repo.audit('system', 'account', a.id, 'reconciliation_reopened', null, patch);
    return true;
  }

  // ---------------------------------------------------------------- instalments

  function installmentRows(now) {
    var cur = Svc.periodFor(now || DianaUtil.nowIso()).id;
    var charges = Repo.all('InstallmentCharges');
    var txById = {};
    Repo.all('Transactions').forEach(function (t) { txById[t.id] = t; });
    return Repo.all('InstallmentPlans').filter(function (p) { return p.status === 'active'; }).map(function (p) {
      var mine = charges.filter(function (c) { return c.plan_id === p.id; });
      var due = mine.filter(function (c) { return c.period_id <= cur; }).reduce(function (s, c) { return s + c.amount; }, 0);
      var parent = txById[p.parent_tx_id];
      var periods = {};
      mine.forEach(function (c) { periods[c.period_id] = true; });
      var left = Object.keys(periods).filter(function (k) { return k > cur; }).length;
      return {
        id: p.id, account_id: p.account_id, months: p.months, total_payable: p.total_payable, monthly_amount: p.monthly_amount,
        interest_fee_total: p.interest_fee_total, first_charge_period: p.first_charge_period,
        charged_so_far: due, remaining: p.total_payable - due, months_left: left,
        parent: parent ? Svc.slimTx(parent) : null
      };
    });
  }

  /** installment.create { tx_id, months, total_payable? } */
  function installmentCreate(d) {
    var t = Repo.findBy('Transactions', 'id', String(d.tx_id || ''));
    if (!t) throw Repo.userError('not_found');
    if (t.status === 'void' || t.direction !== 'out' || t.type !== 'expense' || t.installment_plan_id) throw Repo.userError('invalid_installment');
    var built;
    try {
      built = DianaRecon.installmentPlan({ id: Repo.newId('ip'), parent: t, months: d.months, total_payable: d.total_payable, first_period_id: t.period_id });
    } catch (e) { throw Repo.userError('invalid_installment'); }
    var now = DianaUtil.nowIso();
    Repo.insert('InstallmentPlans', built.plan);
    built.charges.forEach(function (c) { Repo.insert('InstallmentCharges', c); });
    var parent = Svc.updateTx(t.id, { type: 'installment_parent', installment_plan_id: built.plan.id, exclude_from_avg: true }, 'user', 'installment_create');
    var interest = null;
    if (built.interest > 0) {
      interest = DianaTx.build({
        id: Repo.newId('tx'), now: now, occurred_at: t.occurred_at, account_id: t.account_id, direction: 'out', type: 'installment_parent',
        amount: built.interest, merchant_raw: 'Instalment interest: ' + (t.merchant_raw || ''), category_id: 'biaya_bank',
        category_source: 'user', confidence: 1, status: 'confirmed', source: 'manual', linked_id: t.id,
        note: 'Interest and fees of a ' + built.plan.months + '-month plan, budgeted monthly'
      }, Repo.settings());
      interest.installment_plan_id = built.plan.id;
      interest.exclude_from_avg = true;
      Svc.insertTx(interest, 'user');
    }
    Repo.audit('user', 'installment', built.plan.id, 'create', null, built.plan);
    var res = { data: { plan: built.plan, parent: Svc.slimTx(parent), interest: interest ? Svc.slimTx(interest) : null } };
    var periods = {};
    built.charges.forEach(function (c) { periods[c.period_id] = true; });
    res.notify = Svc.budgetCheckTxs(Object.keys(periods).map(function (p) { return { period_id: p }; }), 'app');
    return res;
  }

  /** installment.cancel { plan_id }: back to a normal purchase. */
  function installmentCancel(d) {
    var p = Repo.findBy('InstallmentPlans', 'id', String(d.plan_id || ''));
    if (!p || p.status !== 'active') throw Repo.userError('not_found');
    Repo.all('InstallmentCharges').filter(function (c) { return c.plan_id === p.id; })
      .sort(function (a, b) { return b._row - a._row; }).forEach(function (c) { Repo.removeRow('InstallmentCharges', c); });
    Repo.update('InstallmentPlans', p.id, { status: 'cancelled' });
    var parent = null;
    Repo.all('Transactions').filter(function (t) { return t.installment_plan_id === p.id; }).forEach(function (t) {
      if (t.id === p.parent_tx_id) parent = Svc.updateTx(t.id, { type: 'expense', installment_plan_id: '', exclude_from_avg: false }, 'user', 'installment_cancel');
      else if (t.status !== 'void') Svc.updateTx(t.id, { status: 'void' }, 'user', 'installment_cancel');
    });
    Repo.audit('user', 'installment', p.id, 'cancel', p, null);
    return { data: { parent: parent ? Svc.slimTx(parent) : null }, notify: parent ? Svc.budgetCheckTxs([parent], 'app') : null };
  }

  /** For the Sunday digest: accounts not checked in the last 7 days. */
  function dueCount(now) {
    return Repo.all('Accounts').filter(function (a) { return a.active !== false && DianaRecon.status(a, now) !== 'matched'; }).length;
  }

  return {
    list: list, submit: submit, reopenFor: reopenFor, installmentCreate: installmentCreate,
    installmentCancel: installmentCancel, installmentRows: installmentRows, dueCount: dueCount
  };
})();
