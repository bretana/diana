/**
 * Diana — "Safe to spend" (owner, 22 Dec 2026). PURE.
 * The budget follows the purchase date (a card purchase counts in the month it was made); this is the CASH view:
 *   safe = money in my own accounts
 *        − card debt still owed
 *        − repeating bills due before payday (detected subscriptions paid from my accounts)
 *        − planned payments due before payday (what is left of them: tax, renovation …)
 *        − savings goals: still to set aside this period + money already set aside but kept in a counted account
 *        − fixed budgets not used yet this period (family, bills … : money already promised)
 * A card purchase lowers it at once (the debt grows), although the bill is paid next month.
 * Not counted:
 *   - accounts listed in settings.safe_exclude (e.g. a locked savings plan like BCA Tapres)
 *   - pay-later accounts paid as a bill (Kredivo: its payment is already spending, its debt isn't tracked)
 *   - a bill whose account is a liability (it is charged to the card: it adds to card debt, paid next period)
 * Card guard: card spending this period and card interest/fees of the last 60 days.
 */
var DianaSafe = (function () {
  var U = function () { return DianaUtil; };
  var DAY = 86400000;

  /**
   * a: { accounts: [{ id, name, is_liability, active, balance }], subscriptions: DianaInsights.subscriptions(),
   *      period: { id, start_at, days }, now, settings, billPaylater: { accountId: true }, txs,
   *      payments: DianaPlans.payments(), goals: DianaPlans.goals(), fixed: [{ category_id, limit, used }] }
   */
  function compute(a) {
    var exclude = U().splitList((a.settings && a.settings.safe_exclude) || '');
    var bill = a.billPaylater || {};
    var accounts = (a.accounts || []).filter(function (x) { return x.active !== false && exclude.indexOf(x.id) < 0 && !bill[x.id]; });
    var liab = {}, counted = {};
    (a.accounts || []).forEach(function (x) { if (x.is_liability) liab[x.id] = true; });
    accounts.forEach(function (x) { if (!x.is_liability) counted[x.id] = true; });

    var cash = [], debts = [];
    accounts.forEach(function (x) {
      var b = U().toInt(x.balance, 0);
      if (x.is_liability) { if (b > 0) debts.push({ id: x.id, name: x.name, amount: b }); }
      else if (b !== 0) cash.push({ id: x.id, name: x.name, amount: b });
    });

    var startMs = U().ms(a.period.start_at);
    var endMs = startMs + a.period.days * DAY;
    var nowMs = U().ms(a.now);
    var today = U().ms(U().startOfDayIso(a.now));
    var bills = (a.subscriptions || []).filter(function (s) {
      var at = U().ms(s.next_at);
      return at >= today && at < endMs && !liab[s.account_id] && exclude.indexOf(s.account_id) < 0;
    }).map(function (s) { return { merchant: s.merchant, amount: s.amount, next_at: s.next_at, account_id: s.account_id }; });

    // planned payments still to pay before payday (overdue ones too: the money is still owed)
    var planned = (a.payments || []).filter(function (p) { return !p.done && U().ms(p.due_at) < endMs; })
      .map(function (p) { return { id: p.id, name: p.name, amount: p.remaining, due_at: p.due_at, category_id: p.category_id }; });
    // savings: this period's amount still to set aside, plus what was set aside but still sits in a counted account
    var goals = (a.goals || []).map(function (g) {
      var held = 0;
      Object.keys(g.held || {}).forEach(function (k) { if (counted[k]) held += g.held[k]; });
      return { id: g.id, name: g.name, due: g.due, held: held, amount: g.due + held };
    }).filter(function (g) { return g.amount > 0; });
    var fixed = (a.fixed || []).map(function (f) { return { category_id: f.category_id, amount: Math.max(0, f.limit - f.used) }; })
      .filter(function (f) { return f.amount > 0; });

    var sum = function (list) { return list.reduce(function (t, x) { return t + x.amount; }, 0); };
    var cashT = sum(cash), debtT = sum(debts), billT = sum(bills), planT = sum(planned), goalT = sum(goals), fixedT = sum(fixed);
    var safe = cashT - debtT - billT - planT - goalT - fixedT;

    // money moved this period from my accounts to a debt (card bill): it paid spending of EARLIER periods,
    // so "Saved" (income − this period's spending) overstates the cash kept by that much
    var debtPaid = 0, cardSpend = 0, cardFees = 0;
    (a.txs || []).forEach(function (t) {
      if (t.status === 'void' || !liab[t.account_id] || bill[t.account_id]) return;
      if (a.period.id && t.period_id === a.period.id) {
        if (t.type === 'transfer_internal' && t.direction === 'in') debtPaid += t.amount;
        cardSpend += DianaBudget.contribution(t);
      }
      if (t.type === 'fee' && t.direction === 'out' && nowMs - U().ms(t.occurred_at) <= 60 * DAY) cardFees += t.amount;
    });
    var daysLeft = Math.max(1, Math.ceil((endMs - nowMs) / DAY));
    return {
      safe: safe, cash: cashT, debt: debtT, bills: billT, planned: planT, goals: goalT, fixed: fixedT,
      debt_paid: debtPaid, card_spend: Math.max(0, cardSpend), card_fees_60d: cardFees,
      per_day: safe > 0 ? Math.floor(safe / daysLeft) : 0, days_left: daysLeft,
      cash_rows: cash.sort(function (x, y) { return y.amount - x.amount; }),
      debt_rows: debts.sort(function (x, y) { return y.amount - x.amount; }),
      bill_rows: bills, plan_rows: planned, goal_rows: goals, fixed_rows: fixed
    };
  }

  /**
   * Morning notification (07:00 automation): the same numbers as the black card on Home.
   * b = bootstrap data {period, budgets, fixed_categories, safe}. Day-to-day = budgets outside the fixed categories;
   * the per-day amount is capped by Safe to spend, exactly like Home.
   */
  function morning(b) {
    var fixed = b.fixed_categories || [];
    var rows = (b.budgets || []).filter(function (r) { return r.limit && fixed.indexOf(r.category_id) < 0; });
    var days = Math.max(1, (b.period && b.period.progress && b.period.progress.remaining) || 1);
    var sf = b.safe || { safe: 0 };
    var R = U().formatRpShort;
    var dayWord = days + ' day' + (days === 1 ? '' : 's') + ' to payday';
    var safeLine = 'Safe to spend ' + (sf.safe < 0 ? '−' + R(-sf.safe) : R(sf.safe)) + ' · ' + dayWord;
    if (!rows.length) {
      return '☀️ Safe to spend ' + (sf.safe < 0 ? '−' + R(-sf.safe) : R(sf.safe)) +
        (sf.safe > 0 ? ' (about ' + R(Math.floor(sf.safe / days)) + ' a day)' : '') + ' · ' + dayWord;
    }
    var limit = 0, used = 0;
    rows.forEach(function (r) { limit += r.limit; used += r.used || 0; });
    var left = limit - used;
    if (left <= 0) return '☀️ Day-to-day budget is used up' + (left < 0 ? ' (' + R(-left) + ' over)' : '') + '. Slow down until payday.\n' + safeLine;
    if (sf.safe <= 0) return '☀️ Your cash is fully promised: hold off on extras until payday.\n' + safeLine;
    var perDay = Math.floor(Math.min(left, sf.safe) / days);
    return '☀️ Today: about ' + R(perDay) + ' to spend.\n' + safeLine;
  }

  return { compute: compute, morning: morning };
})();
