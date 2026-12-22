/**
 * Diana — insights (PRD 12). PURE: everything is computed from rows passed in.
 *   compute()       → the Insights screen for one period
 *   subscriptions() → repeating monthly payments (same merchant, amount ±5%, ~monthly, ≥ 2 times)
 *   periodSummary() / weeklyLines() → short texts for the digest
 * "Spent" follows the budget rules (DianaBudget.contribution + instalment charges), so Insights, Budget and
 * Home agree. The daily average leaves out exclude_from_avg rows (large one-offs, instalment interest).
 */
var DianaInsights = (function () {
  var U = function () { return DianaUtil; };
  var DAY = 86400000;
  var DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  function countable(t) { return t.status !== 'void' && t.status !== 'pending'; }
  function spend(t) { return DianaBudget.contribution(t); }
  function income(t) { return countable(t) && t.direction === 'in' && (t.type === 'income' || t.type === 'cashback') ? t.amount : 0; }
  function dayIndex(iso) { return Math.floor(U().ms(U().startOfDayIso(iso)) / DAY); }
  function monFirst(iso) { return (U().jktParts(iso).dow + 6) % 7; }
  function merchantName(t, cats) {
    var c = cats[t.category_id];
    return String(t.merchant_raw || '').trim() || (c ? c.name : t.category_id || 'Other');
  }
  function merchantKey(t) {
    return t.merchant_norm || U().normalizeMerchant(t.merchant_raw || '');
  }
  function pct(cur, prev) { return prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null; }

  /** Totals of one period: spent (budget rules), income, by category. */
  function totals(txs, charges, periodId) {
    var use = DianaBudget.usage(txs, periodId, charges);
    var inn = 0;
    txs.forEach(function (t) { if (t.period_id === periodId) inn += income(t); });
    return { out: use.total, in: inn, net: inn - use.total, ratio: inn > 0 ? Math.round((use.total / inn) * 100) : null, by_category: use.by_category };
  }

  /**
   * Repeating payments. A merchant qualifies when its latest payment and at least one earlier payment of a
   * similar amount (±5%) are 25–35 days apart, with no similar payment in between, and the latest one is
   * at most 40 days old. next_at = the same day next month.
   */
  function subscriptions(txs, nowIso, settings, cats) {
    cats = cats || {};
    var ignore = U().splitList((settings && settings.subscription_ignore) || '').map(function (s) { return s.toUpperCase(); });
    var by = {};
    txs.forEach(function (t) {
      if (!countable(t) || t.direction !== 'out' || (t.type !== 'expense' && t.type !== 'fee')) return;
      var k = merchantKey(t);
      if (!k || ignore.indexOf(k) >= 0) return;
      (by[k] = by[k] || []).push(t);
    });
    var now = U().ms(nowIso);
    var today = dayIndex(nowIso);
    var out = [];
    Object.keys(by).forEach(function (k) {
      var list = by[k].sort(function (a, b) { return U().ms(b.occurred_at) - U().ms(a.occurred_at); });
      var last = list[0];
      if (now - U().ms(last.occurred_at) > 40 * DAY) return;
      var near = list.filter(function (t) { return Math.abs(t.amount - last.amount) * 100 <= 5 * last.amount; });
      var chain = [last];
      for (var i = 1; i < near.length; i++) {
        var gap = (U().ms(chain[chain.length - 1].occurred_at) - U().ms(near[i].occurred_at)) / DAY;
        if (gap < 1) continue; // same day: a duplicate notification, not a second charge
        if (gap < 25) { chain = null; break; } // paid more often than monthly
        if (gap > 35) break;
        chain.push(near[i]);
      }
      if (!chain || chain.length < 2) return;
      var span = (U().ms(chain[0].occurred_at) - U().ms(chain[chain.length - 1].occurred_at)) / DAY;
      var avgGap = Math.round(span / (chain.length - 1));
      // monthly bills come back on the same day of the month (clamped to the month's length)
      var lp = U().jktParts(last.occurred_at);
      var dim = new Date(Date.UTC(lp.y, lp.m + 1, 0)).getUTCDate();
      var next = U().jktIso(lp.y, lp.m + 1, Math.min(lp.d, dim));
      out.push({
        merchant: merchantName(last, cats), merchant_norm: k, amount: last.amount, category_id: last.category_id,
        account_id: last.account_id, count: chain.length, last_at: last.occurred_at, next_at: next,
        days_until: dayIndex(next) - today, every_days: avgGap
      });
    });
    return out.sort(function (a, b) { return a.days_until - b.days_until; });
  }

  /**
   * The Insights screen for one period.
   * a: { txs, charges, cats: {id: cat}, period, previous, isCurrent, now, budgetLimits: {cat: limit}, accounts: [{.., balance}],
   *      installments: Recon.installmentRows(), settings }
   */
  function compute(a) {
    var txs = a.txs || [], cats = a.cats || {}, p = a.period, settings = a.settings || {};
    var small = U().toInt(settings.small_spend_threshold, 30000);
    var cur = totals(txs, a.charges, p.id);
    var prev = a.previous ? totals(txs, a.charges, a.previous.id) : null;

    // categories, this period vs last
    var ids = {};
    Object.keys(cur.by_category).forEach(function (k) { ids[k] = 1; });
    if (prev) Object.keys(prev.by_category).forEach(function (k) { ids[k] = 1; });
    var categories = Object.keys(ids).map(function (k) {
      var c = cats[k] || {}, v = cur.by_category[k] || 0, pv = prev ? prev.by_category[k] || 0 : 0;
      return { id: k, name: c.name || k, icon: c.icon || '•', out: v, prev: pv, change_pct: pct(v, pv) };
    }).filter(function (r) { return r.out > 0 || r.prev > 0; })
      .sort(function (x, y) { return y.out - x.out || y.prev - x.prev; });

    // rows of this period
    var mine = txs.filter(function (t) { return t.period_id === p.id && countable(t); });
    var startDay = dayIndex(p.start_at);
    var elapsed = a.isCurrent && p.progress ? p.progress.day : p.days;
    var remaining = a.isCurrent && p.progress ? p.progress.remaining - 1 : 0; // days after today

    var merchants = {}, smallBy = {}, byDay = [], heat = [], dowSpend = [0, 0, 0, 0, 0, 0, 0];
    var limits = a.budgetLimits || {}, budAvgBase = 0;
    var avgBase = 0, fees = { total: 0, count: 0, items: {} }, adjust = { total: 0, count: 0 }, large = [];
    for (var d = 0; d < p.days; d++) byDay.push(0);
    for (var r = 0; r < 7; r++) { var row = []; for (var h = 0; h < 24; h++) row.push(0); heat.push(row); }

    mine.forEach(function (t) {
      var v = spend(t);
      if (t.type === 'adjustment') { adjust.total += t.direction === 'out' ? t.amount : -t.amount; adjust.count++; }
      if (v <= 0) return;
      if (t.is_large_oneoff) large.push({ id: t.id, merchant: merchantName(t, cats), amount: t.amount, occurred_at: t.occurred_at, category_id: t.category_id });
      if (!t.exclude_from_avg) {
        var di = dayIndex(t.occurred_at) - startDay;
        if (di >= 0 && di < byDay.length) byDay[di] += v;
      }
      if (t.exclude_from_avg) return; // large one-offs and instalment interest stay out of the averages below
      avgBase += v;
      if (limits[t.category_id]) budAvgBase += v;
      var key = merchantKey(t) || ('cat:' + t.category_id);
      var m = merchants[key] || (merchants[key] = { name: merchantName(t, cats), amount: 0, count: 0 });
      m.amount += v; m.count++;
      if (t.amount < small) {
        var s = smallBy[t.category_id] || (smallBy[t.category_id] = { id: t.category_id, amount: 0, count: 0 });
        s.amount += v; s.count++;
      }
      var hp = U().jktParts(t.occurred_at);
      heat[monFirst(t.occurred_at)][hp.h] += v;
      dowSpend[monFirst(t.occurred_at)] += v;
      if (t.type === 'fee' || t.category_id === 'biaya_bank') {
        fees.total += v; fees.count++;
        var fk = merchantName(t, cats);
        fees.items[fk] = (fees.items[fk] || 0) + v;
      }
    });
    // bank fees that come from instalment interest (charges in Bank Fees)
    (a.charges || []).forEach(function (c) {
      if (c.period_id === p.id && c.category_id === 'biaya_bank' && c.amount) {
        fees.total += c.amount; fees.count++;
        fees.items['Instalment interest'] = (fees.items['Instalment interest'] || 0) + c.amount;
      }
    });

    // weekday vs weekend, per day (only the days of the period so far)
    var wd = { days: 0, amount: 0 }, we = { days: 0, amount: 0 };
    for (var i = 0; i < elapsed; i++) {
      var dow = monFirst(new Date(U().ms(p.start_at) + i * DAY + 12 * 3600000));
      var bucket = dow >= 5 ? we : wd;
      bucket.days++;
    }
    dowSpend.forEach(function (v, k) { (k >= 5 ? we : wd).amount += v; });

    var daily = elapsed > 0 ? Math.round(avgBase / elapsed) : 0;
    var projection = a.isCurrent ? cur.out + daily * remaining : null;
    // the budget comparison uses only categories that have a budget (like the Budget screen)
    var budgetTotal = Object.keys(limits).reduce(function (s, k) { return s + limits[k]; }, 0);
    var budgetUsed = Object.keys(limits).reduce(function (s, k) { return s + (cur.by_category[k] || 0); }, 0);
    var budDaily = elapsed > 0 ? Math.round(budAvgBase / elapsed) : 0;
    var budgetProjection = a.isCurrent && budgetTotal ? budgetUsed + budDaily * remaining : null;
    var hottest = null;
    heat.forEach(function (row, di) { row.forEach(function (v, h) { if (v > 0 && (!hottest || v > hottest.amount)) hottest = { dow: DOW[di], hour: h, amount: v }; }); });

    var liab = (a.accounts || []).filter(function (x) { return x.is_liability && x.active !== false; });
    return {
      period: { id: p.id, label: p.label, start_at: p.start_at, next_start_at: p.next_start_at, days: p.days, day: elapsed, is_current: !!a.isCurrent },
      previous: a.previous ? { id: a.previous.id, label: a.previous.label } : null,
      totals: cur, prev_totals: prev ? { out: prev.out, in: prev.in, net: prev.net, ratio: prev.ratio } : null,
      out_change_pct: prev ? pct(cur.out, prev.out) : null,
      categories: categories,
      top_merchants: Object.keys(merchants).map(function (k) { return merchants[k]; })
        .sort(function (x, y) { return y.amount - x.amount || y.count - x.count; }).slice(0, 10),
      daily: { average: daily, days: elapsed, remaining: remaining, projection: projection, by_day: byDay,
        budget_total: budgetTotal, budget_used: budgetUsed, budget_projection: budgetProjection },
      small: {
        threshold: small,
        total: Object.keys(smallBy).reduce(function (s, k) { return s + smallBy[k].amount; }, 0),
        count: Object.keys(smallBy).reduce(function (s, k) { return s + smallBy[k].count; }, 0),
        by_category: Object.keys(smallBy).map(function (k) {
          var c = cats[k] || {}; return { id: k, name: c.name || k, icon: c.icon || '•', amount: smallBy[k].amount, count: smallBy[k].count };
        }).sort(function (x, y) { return y.amount - x.amount; })
      },
      week: {
        weekday_avg: wd.days ? Math.round(wd.amount / wd.days) : 0, weekend_avg: we.days ? Math.round(we.amount / we.days) : 0,
        weekday_days: wd.days, weekend_days: we.days, by_dow: dowSpend, heat: heat, hottest: hottest
      },
      subscriptions: subscriptions(txs, a.now, settings, cats),
      debts: {
        total: liab.reduce(function (s, x) { return s + Math.max(0, x.balance || 0); }, 0),
        accounts: liab.map(function (x) { return { id: x.id, name: x.name, balance: x.balance || 0 }; }),
        installments: (a.installments || []).map(function (x) {
          return { id: x.id, account_id: x.account_id, name: x.parent ? merchantName(x.parent, cats) : 'Instalment', monthly_amount: x.monthly_amount, months_left: x.months_left, remaining: x.remaining, parent_id: x.parent ? x.parent.id : '' };
        }),
        monthly_total: (a.installments || []).reduce(function (s, x) { return s + (x.months_left > 0 ? x.monthly_amount : 0); }, 0)
      },
      fees: {
        total: fees.total, count: fees.count,
        items: Object.keys(fees.items).map(function (k) { return { name: k, amount: fees.items[k] }; }).sort(function (x, y) { return y.amount - x.amount; }).slice(0, 5)
      },
      unexplained: adjust,
      large: large.sort(function (x, y) { return y.amount - x.amount; })
    };
  }

  /** Digest text when a period has just closed (first day of the next one). x = compute() of the closed period. */
  function periodSummary(x) {
    var t = x.totals;
    var lines = ['🗓️ Period ' + x.period.label + ' closed: spent ' + U().formatRpShort(t.out) + ', income ' + U().formatRpShort(t.in) + ', ' +
      (t.net >= 0 ? 'surplus ' + U().formatRpShort(t.net) : 'deficit ' + U().formatRpShort(-t.net)) +
      (t.ratio !== null ? ' (' + t.ratio + '% of income spent)' : '') + '.'];
    var top = x.categories.filter(function (c) { return c.out > 0; }).slice(0, 3);
    if (top.length) lines.push('Top: ' + top.map(function (c) { return c.name + ' ' + U().formatRpShort(c.out) + (c.change_pct !== null ? ' (' + (c.change_pct >= 0 ? '+' : '') + c.change_pct + '%)' : ''); }).join(', ') + '.');
    if (x.fees.total) lines.push('Bank fees: ' + U().formatRpShort(x.fees.total) + '.');
    if (x.unexplained.count) lines.push('Unexplained balance differences: ' + U().formatRpShort(x.unexplained.total) + '.');
    return lines.join(' ');
  }

  /** Extra weekly lines: projection for the current period. x = compute() of the current period. */
  function projectionLine(x) {
    var d = x.daily;
    if (d.budget_projection === null || d.budget_projection === undefined) return null;
    var over = d.budget_projection - d.budget_total;
    return '📈 At this pace your budgeted categories end the period near ' + U().formatRpShort(d.budget_projection) + ' of ' + U().formatRpShort(d.budget_total) +
      (over > 0 ? ' (' + U().formatRpShort(over) + ' over).' : '.');
  }

  /** Reminder lines for subscriptions due in exactly `days` days. */
  function subscriptionReminders(subs, days) {
    return (subs || []).filter(function (s) { return s.days_until === days; }).map(function (s) {
      var p = U().jktParts(s.next_at);
      return '🔁 ' + s.merchant + ' ' + U().formatRp(s.amount) + ' is due in ' + days + ' days (' + p.d + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][p.m - 1] + ').';
    });
  }

  return {
    compute: compute, subscriptions: subscriptions, totals: totals,
    periodSummary: periodSummary, projectionLine: projectionLine, subscriptionReminders: subscriptionReminders
  };
})();
