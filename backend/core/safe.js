/**
 * Diana — "Safe to spend" (owner, 22 Dec 2026). PURE.
 * The budget follows the purchase date (a card purchase counts in the month it was made); this is the CASH view:
 *   safe = money in my own accounts − card debt still owed − repeating bills still due before payday.
 * A card purchase lowers it at once (the debt grows), although the bill is paid next month.
 * Not counted:
 *   - accounts listed in settings.safe_exclude (e.g. a locked savings plan like BCA Tapres)
 *   - pay-later accounts paid as a bill (Kredivo: its payment is already spending, its debt isn't tracked)
 *   - a bill whose account is a liability (it is charged to the card: it adds to card debt, paid next period)
 */
var DianaSafe = (function () {
  var U = function () { return DianaUtil; };
  var DAY = 86400000;

  /**
   * a: { accounts: [{ id, name, is_liability, active, balance }], subscriptions: DianaInsights.subscriptions(),
   *      period: { id, start_at, days }, now, settings, billPaylater: { accountId: true }, txs (for debt_paid) }
   */
  function compute(a) {
    var exclude = U().splitList((a.settings && a.settings.safe_exclude) || '');
    var bill = a.billPaylater || {};
    var accounts = (a.accounts || []).filter(function (x) { return x.active !== false && exclude.indexOf(x.id) < 0 && !bill[x.id]; });
    var liab = {};
    (a.accounts || []).forEach(function (x) { if (x.is_liability) liab[x.id] = true; });

    var cash = [], debts = [];
    accounts.forEach(function (x) {
      var b = U().toInt(x.balance, 0);
      if (x.is_liability) { if (b > 0) debts.push({ id: x.id, name: x.name, amount: b }); }
      else if (b !== 0) cash.push({ id: x.id, name: x.name, amount: b });
    });

    var endMs = U().ms(a.period.start_at) + a.period.days * DAY;
    var nowMs = U().ms(a.now);
    var bills = (a.subscriptions || []).filter(function (s) {
      var at = U().ms(s.next_at);
      return at >= U().ms(U().startOfDayIso(a.now)) && at < endMs && !liab[s.account_id] && exclude.indexOf(s.account_id) < 0;
    }).map(function (s) { return { merchant: s.merchant, amount: s.amount, next_at: s.next_at, account_id: s.account_id }; });

    var sum = function (list) { return list.reduce(function (t, x) { return t + x.amount; }, 0); };
    var cashT = sum(cash), debtT = sum(debts), billT = sum(bills);
    var safe = cashT - debtT - billT;
    // money moved this period from my accounts to a debt (card bill): it paid spending of EARLIER periods,
    // so "Saved" (income − this period's spending) overstates the cash kept by that much
    var debtPaid = 0;
    (a.txs || []).forEach(function (t) {
      if (a.period.id && t.period_id === a.period.id && t.status !== 'void' && t.type === 'transfer_internal' && t.direction === 'in' &&
        liab[t.account_id] && !bill[t.account_id]) debtPaid += t.amount;
    });
    var daysLeft = Math.max(1, Math.ceil((endMs - nowMs) / DAY));
    return {
      safe: safe, cash: cashT, debt: debtT, bills: billT, debt_paid: debtPaid,
      per_day: safe > 0 ? Math.floor(safe / daysLeft) : 0, days_left: daysLeft,
      cash_rows: cash.sort(function (x, y) { return y.amount - x.amount; }),
      debt_rows: debts.sort(function (x, y) { return y.amount - x.amount; }),
      bill_rows: bills
    };
  }

  return { compute: compute };
})();
