/**
 * Diana — weekly balance reconciliation (PRD 10) and instalments (6.12, 9.2). PURE.
 *
 * Reconciliation: expected balance = last reconciled (or opening) balance + transactions since then.
 * The owner types the real balance; a difference is resolved by a transaction (missed payment, bank fee,
 * cash spending, unexplained adjustment) or, before the first check, by correcting the opening balance.
 *
 * Instalments: a purchase becomes an `installment_parent` (not counted in budgets); each period gets
 * principal/months in the item's category and interest/months in Bank Fees (owner, 2026-12-22: spread monthly).
 */
var DianaRecon = (function () {
  var U = function () { return DianaUtil; };
  var RESOLUTIONS = ['missing', 'fee', 'cash', 'adjustment', 'opening'];

  /** Direction of the transaction that explains diff = actual − expected. */
  function diffDirection(account, diff) {
    var more = diff > 0; // asset: more money than recorded → money came in; debt: more debt → spending
    if (account.is_liability) return more ? 'out' : 'in';
    return more ? 'in' : 'out';
  }

  /** Resolutions that make sense for this account and difference. */
  function options(account, diff, neverReconciled) {
    if (!diff) return [];
    var dir = diffDirection(account, diff);
    // less debt than recorded is a bill payment or refund: record it from the paying account (a transfer), not here
    var out = account.is_liability && dir === 'in' ? [] : ['missing'];
    if (dir === 'out') out.push('fee');
    if (account.type === 'cash' && dir === 'out') out.push('cash');
    out.push('adjustment');
    if (neverReconciled) out.push('opening');
    return out;
  }

  /**
   * Transaction fields that resolve the difference (null for 'opening', which changes the opening balance).
   * r: { kind, category_id?, note? }
   */
  function resolutionTx(account, diff, r) {
    if (!diff || !r || RESOLUTIONS.indexOf(r.kind) < 0) throw new Error('invalid_resolution');
    if (r.kind === 'opening') return null;
    var dir = diffDirection(account, diff);
    var amount = Math.abs(diff);
    var base = { account_id: account.id, direction: dir, amount: amount, note: r.note || '' };
    if (r.kind === 'fee') {
      if (dir !== 'out') throw new Error('invalid_resolution');
      return assign(base, { type: 'fee', category_id: 'biaya_bank', merchant_raw: 'Bank fee / interest' });
    }
    if (r.kind === 'cash') {
      if (account.type !== 'cash' || dir !== 'out') throw new Error('invalid_resolution');
      return assign(base, { type: 'expense', category_id: r.category_id || 'lain', merchant_raw: 'Cash spending' });
    }
    if (r.kind === 'adjustment') {
      return assign(base, { type: 'adjustment', category_id: 'penyesuaian', merchant_raw: 'Unexplained difference' });
    }
    // missed transaction: an expense (out) or income (in) in the chosen category
    var type = dir === 'out' ? 'expense' : 'income';
    return assign(base, { type: type, category_id: r.category_id || (dir === 'out' ? 'lain' : 'hadiah'), merchant_raw: r.note || 'Missed transaction' });
  }

  function assign(a, b) { var o = {}; var k; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }

  /** True when the transaction lies before the account's last check (it is "locked"). */
  function isLocked(tx, account) {
    return !!(account && account.last_reconciled_at && tx && U().ms(tx.occurred_at) < U().ms(account.last_reconciled_at));
  }

  /** Does this edit change any account balance? */
  function affectsBalance(before, after) {
    if (!before || !after) return false;
    var counted = function (t) { return t.status !== 'void' && t.status !== 'pending'; };
    return counted(before) !== counted(after) || before.amount !== after.amount || before.account_id !== after.account_id ||
      before.direction !== after.direction || U().ms(before.occurred_at) !== U().ms(after.occurred_at);
  }

  /**
   * An edit touched a transaction dated before some checks of this account: those checks re-open and the
   * account falls back to the newest check still before the transaction (or to its opening balance).
   * recons: Reconciliations rows of any account. Returns { reopen: [rows], base: row|null }.
   */
  function reopen(accountId, recons, txIso) {
    var t = U().ms(txIso);
    var mine = (recons || []).filter(function (r) { return r.account_id === accountId && (r.status === 'matched' || r.status === 'resolved'); });
    var later = mine.filter(function (r) { return U().ms(r.at) > t; });
    var keep = mine.filter(function (r) { return U().ms(r.at) <= t; })
      .sort(function (a, b) { return U().ms(b.at) - U().ms(a.at); });
    return { reopen: later, base: keep[0] || null };
  }

  /** 'matched' (checked within 7 days), 'due' or 'never'. */
  function status(account, nowIso) {
    if (!account.last_reconciled_at) return 'never';
    return U().ms(nowIso) - U().ms(account.last_reconciled_at) <= 7 * 86400000 ? 'matched' : 'due';
  }

  // ---------------------------------------------------------------- instalments

  /** 'P2026-12' (or 'P2026-12-03') + k months → 'P2027-02'. */
  function addMonths(periodId, k) {
    var m = /^P(\d{4})-(\d{2})/.exec(periodId || '');
    if (!m) throw new Error('invalid_period');
    var y = +m[1], mo = +m[2] + k;
    while (mo > 12) { mo -= 12; y++; }
    while (mo < 1) { mo += 12; y--; }
    return 'P' + y + '-' + U().pad(mo, 2);
  }

  /** Split an integer amount into n integer parts; the remainder goes to the first part. */
  function split(amount, n) {
    var base = Math.floor(amount / n);
    var parts = [];
    for (var i = 0; i < n; i++) parts.push(base);
    parts[0] += amount - base * n;
    return parts;
  }

  /**
   * Plan for an instalment purchase.
   * f: { id, parent (tx), months, total_payable, first_period_id }
   * Returns { plan, charges: [{plan_id, period_id, amount, category_id, tx_id}], interest }
   */
  function installmentPlan(f) {
    var months = U().toInt(f.months, 0);
    var principal = f.parent.amount;
    var total = f.total_payable === undefined || f.total_payable === null || f.total_payable === '' ? principal : U().toInt(f.total_payable, NaN);
    if (months < 2 || months > 60 || !isFinite(total) || total < principal) throw new Error('invalid_installment');
    var interest = total - principal;
    var plan = {
      id: f.id, parent_tx_id: f.parent.id, account_id: f.parent.account_id, months: months, total_payable: total,
      monthly_amount: Math.round(total / months), first_charge_period: f.first_period_id, interest_fee_total: interest, status: 'active'
    };
    var charges = [];
    var p = split(principal, months), q = interest ? split(interest, months) : null;
    for (var k = 0; k < months; k++) {
      var pid = addMonths(f.first_period_id, k);
      charges.push({ plan_id: f.id, period_id: pid, amount: p[k], category_id: f.parent.category_id, tx_id: f.parent.id });
      if (q && q[k]) charges.push({ plan_id: f.id, period_id: pid, amount: q[k], category_id: 'biaya_bank', tx_id: f.parent.id });
    }
    return { plan: plan, charges: charges, interest: interest };
  }

  return {
    RESOLUTIONS: RESOLUTIONS, diffDirection: diffDirection, options: options, resolutionTx: resolutionTx,
    isLocked: isLocked, affectsBalance: affectsBalance, reopen: reopen, status: status,
    addMonths: addMonths, split: split, installmentPlan: installmentPlan
  };
})();
