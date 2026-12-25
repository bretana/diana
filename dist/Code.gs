/**
 * Diana 0.1.0 — FILE HASIL BUNDEL, jangan diedit langsung.
 * Sumber: folder backend/ di repo. Dibuat oleh tools/bundle.js.
 * Tempel seluruh isi file ini ke Code.gs di editor Apps Script.
 */

// ===== core/budget.js =====
/**
 * Diana — budget usage per category per period (PRD 9.2) and alerts (9.3). PURE.
 *   used = Σ expense + Σ fee + Σ installment charges − Σ refund/reimbursement (in, same category)
 *   Not counted: transfer_internal, adjustment, installment_parent, void, pending.
 *   needs_review counts in its guessed category AND in the "uncategorised" line.
 */
var DianaBudget = (function () {
  var U = function () { return DianaUtil; };
  var COUNTED_OUT = ['expense', 'fee'];
  var COUNTED_BACK = ['refund', 'reimbursement'];

  function contribution(t) {
    if (t.status === 'void' || t.status === 'pending') return 0;
    if (t.direction === 'out' && COUNTED_OUT.indexOf(t.type) >= 0) return t.amount;
    if (t.direction === 'in' && COUNTED_BACK.indexOf(t.type) >= 0) return -t.amount;
    return 0;
  }

  /** { by_category: {id: used}, uncategorised, total } for one period. charges: InstallmentCharges rows. */
  function usage(txs, periodId, charges) {
    var by = {}, unc = 0, total = 0;
    txs.forEach(function (t) {
      if (t.period_id !== periodId) return;
      var v = contribution(t);
      if (!v) return;
      by[t.category_id] = (by[t.category_id] || 0) + v;
      total += v;
      if ((t.status === 'needs_review' || t.status === 'possible_duplicate') && v > 0) unc += v;
    });
    (charges || []).forEach(function (c) {
      if (c.period_id !== periodId || !c.amount) return;
      by[c.category_id] = (by[c.category_id] || 0) + c.amount;
      total += c.amount;
    });
    return { by_category: by, uncategorised: unc, total: total };
  }

  function thresholds(settings) {
    var t = U().splitList(settings.alert_thresholds || '80,100').map(function (x) { return U().toInt(x, 0); })
      .filter(function (x) { return x > 0; });
    return t.sort(function (a, b) { return a - b; });
  }

  function activeBudgets(budgets) {
    var m = {};
    (budgets || []).forEach(function (b) {
      if (b.active === false || String(b.active) === 'false' || !(b.limit > 0)) return;
      m[b.category_id] = b.limit;
    });
    return m;
  }

  /**
   * Alerts to send and AlertsSent rows to clear (9.3): each threshold once per category per period;
   * a row is cleared when usage drops below its threshold so it can fire again.
   * sent: AlertsSent rows. Returns { send: [{category_id, threshold, used, limit}], clear: [row] }
   */
  function check(use, budgets, sent, periodId, settings) {
    var lim = activeBudgets(budgets);
    var ths = thresholds(settings);
    var have = {};
    var clear = [];
    (sent || []).forEach(function (r) {
      if (r.period_id !== periodId) return;
      var l = lim[r.category_id], used = use.by_category[r.category_id] || 0;
      if (!l || used * 100 < r.threshold * l) clear.push(r);
      else have[r.category_id + ':' + r.threshold] = true;
    });
    var send = [];
    Object.keys(lim).forEach(function (cat) {
      var used = use.by_category[cat] || 0;
      ths.forEach(function (th) {
        if (used * 100 >= th * lim[cat] && !have[cat + ':' + th]) send.push({ category_id: cat, threshold: th, used: used, limit: lim[cat] });
      });
    });
    send.sort(function (a, b) { return b.threshold - a.threshold || b.used / b.limit - a.used / a.limit; });
    return { send: send, clear: clear };
  }

  /**
   * Alert text (English UI). daysLeft = days until the next period starts (incl. today), null for past periods.
   *  "⛽ Fuel 80%: Rp800K of Rp1M. Rp200K left for 9 days."
   *  "🚨 Food & Drinks over budget by Rp150K (Rp2.15M / Rp2M)."
   */
  function alertText(a, cat, daysLeft) {
    var name = cat ? cat.name : a.category_id;
    var icon = cat && cat.icon ? cat.icon + ' ' : '';
    var S = U().formatRpShort;
    if (a.used > a.limit || a.threshold >= 100) {
      var over = a.used - a.limit;
      return over > 0
        ? '🚨 ' + name + ' over budget by ' + S(over) + ' (' + S(a.used) + ' / ' + S(a.limit) + ').'
        : '🚨 ' + name + ' budget used up: ' + S(a.used) + ' of ' + S(a.limit) + '.';
    }
    return icon + name + ' ' + Math.floor(a.used * 100 / a.limit) + '%: ' + S(a.used) + ' of ' + S(a.limit) + '.' +
      ' ' + S(a.limit - a.used) + ' left' + (daysLeft ? ' for ' + daysLeft + ' day' + (daysLeft === 1 ? '' : 's') : '') + '.';
  }

  /** Rows for the Budget screen: every expense category, with or without a limit. */
  function rows(use, budgets, categories) {
    var lim = activeBudgets(budgets);
    return categories.filter(function (c) { return c.kind === 'expense' && c.active !== false; }).map(function (c) {
      var used = use.by_category[c.id] || 0, l = lim[c.id] || 0;
      return { category_id: c.id, used: used, limit: l, left: l ? l - used : null, pct: l ? Math.round(used * 100 / l) : null };
    }).sort(function (a, b) {
      if (!!b.limit !== !!a.limit) return b.limit ? 1 : -1;
      return (b.pct || 0) - (a.pct || 0) || b.used - a.used;
    });
  }

  return { usage: usage, check: check, alertText: alertText, rows: rows, thresholds: thresholds, contribution: contribution };
})();

// ===== core/categorize.js =====
/**
 * Diana — kategorisasi (Bagian 8.7).
 * categorize({type, direction, amount, merchant_norm, text}, ctx) -> { category_id, category_source, confidence }
 */
var DianaCategorize = (function () {
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function keywordMatches(rule, hay) {
    var kw = String(rule.keyword || '').toUpperCase().trim();
    if (!kw) return false;
    var mode = rule.match || 'contains';
    if (mode === 'regex') {
      try { return new RegExp(rule.keyword, 'i').test(hay); } catch (e) { return false; }
    }
    if (mode === 'word') return new RegExp('(^|[^A-Z0-9])' + escapeRe(kw) + '([^A-Z0-9]|$)').test(hay);
    return hay.indexOf(kw) >= 0;
  }

  /** Aturan keyword dengan priority tertinggi yang cocok (khusus kategori dengan kind tertentu jika diberikan) */
  function matchKeyword(hay, rules, allowedIds) {
    var best = null;
    (rules || []).forEach(function (r) {
      if (allowedIds && allowedIds.indexOf(r.category_id) < 0) return;
      if (!keywordMatches(r, hay)) return;
      if (!best || (r.priority || 0) > (best.priority || 0)) best = r;
    });
    return best;
  }

  function isSalary(hay, amount, settings) {
    var words = DianaUtil.splitList(settings.salary_keywords).map(function (w) { return w.toUpperCase(); });
    var hit = words.some(function (w) { return w && hay.indexOf(w) >= 0; });
    if (!hit) return false;
    var min = DianaUtil.toInt(settings.salary_min_amount, 0);
    return !min || amount >= min;
  }

  /**
   * Owner's rule: money IN of at least salary_auto_min (23,000,000) arriving from the salary window day (20th) up to
   * and including payday (25th), Jakarta time, is the salary even without a GAJI/SALARY word (BCA only says
   * "You received IDR … from <name>"). Needs tx.occurred_at; card accounts (refunds) are excluded by the caller.
   */
  function isSalaryByAmount(tx, settings) {
    var min = DianaUtil.toInt(settings.salary_auto_min, 0);
    if (!min || !tx.occurred_at || (tx.amount || 0) < min) return false;
    var day = DianaUtil.jktParts(tx.occurred_at).d;
    var from = DianaUtil.toInt(settings.salary_window_start_day, 20);
    var to = DianaUtil.toInt(settings.payday_fallback_day, 25);
    return day >= from && day <= to;
  }

  // Merchant texts that say nothing about the shop (BCA "Financial Diary" categories etc.): never remembered.
  var GENERIC_MERCHANTS = ['PAYMENT', 'PEMBAYARAN', 'ACCOUNT TRANSFER', 'TRANSFER REKENING', 'TRANSFER', 'QRIS',
    'GOPAY', 'OVO', 'DANA', 'SHOPEEPAY', 'TOP UP', 'TOPUP',
    // BCA "Financial Diary" categories (myBCA "at Shopping", mBCA "di kategori Belanja"), not merchants
    'SHOPPING', 'BELANJA'];
  function isGenericMerchant(norm) {
    norm = String(norm || '').trim();
    return !norm || norm.length < 3 || GENERIC_MERCHANTS.indexOf(norm) >= 0;
  }

  // Money sent to a person (8.7 layer 4): always reviewed.
  var TRANSFER_PERSON_RE = /\btransfer\b[^\n]{0,40}?\b(ke|to|kepada)\b|account transfer|transfer rekening|kirim uang|send money/i;
  function isTransferToPerson(text) { return TRANSFER_PERSON_RE.test(String(text || '')); }

  /** Merchant/text mentions one of owner_names -> transfer to an own account (8.6). */
  function isOwnerName(hay, settings) {
    var names = DianaUtil.splitList(settings.owner_names).map(function (w) { return w.toUpperCase(); });
    return names.some(function (n) { return n && new RegExp('(^|[^A-Z])' + escapeRe(n) + '([^A-Z]|$)').test(hay); });
  }

  function findMerchantRule(norm, rules) {
    if (isGenericMerchant(norm)) return null;
    for (var i = 0; i < (rules || []).length; i++) if (rules[i].merchant_norm === norm) return rules[i];
    return null;
  }

  /**
   * Layers (8.7), first match wins:
   *   system types -> 1 MerchantRules 0.95 -> (2 context 0.85, applied by core/context.js)
   *   -> 3 KeywordRules 0.75 -> 4 special (transfer to a person: review) -> 5 salary -> 6 Other 0.2.
   * Food & Drinks above hangout_threshold is suggested as Entertainment with low confidence.
   * ctx: { settings, keywordRules, merchantRules, expenseCategoryIds, incomeCategoryIds }
   * Returns { category_id, category_source, confidence, type? } (type set when the category implies one).
   */
  function categorize(tx, ctx) {
    ctx = ctx || {};
    var settings = ctx.settings || {};
    var hay = ((tx.merchant_norm || '') + ' ' + (tx.text || '')).toUpperCase();
    var r = function (id, source, conf) { return { category_id: id, category_source: source, confidence: conf }; };

    switch (tx.type) {
      case 'transfer_internal': return r('transfer_internal', 'default', 1);
      case 'adjustment': return r('penyesuaian', 'default', 1);
      case 'fee': return r('biaya_bank', 'default', 0.9);
      case 'cashback': return r('cashback', 'default', 0.9);
    }

    if (tx.direction === 'in' && tx.type !== 'refund' && !tx.liability && isSalaryByAmount(tx, settings)) return r('gaji', 'salary_rule', 0.9);

    var mr = findMerchantRule(tx.merchant_norm, ctx.merchantRules);
    if (mr) {
      var allowed = tx.direction === 'in' ? ctx.incomeCategoryIds : ctx.expenseCategoryIds;
      if (!allowed || allowed.indexOf(mr.category_id) >= 0) return r(mr.category_id, 'merchant_rule', 0.95);
    }

    if (tx.direction === 'in' && tx.type !== 'refund') {
      if (isSalary(hay, tx.amount || 0, settings)) return r('gaji', 'keyword', 0.9);
      var ki = matchKeyword(hay, ctx.keywordRules, ctx.incomeCategoryIds);
      if (ki && (!ctx.incomeCategoryIds || ctx.incomeCategoryIds.indexOf(ki.category_id) >= 0)) return r(ki.category_id, 'keyword', 0.75);
      return r('hadiah', 'default', 0.2);
    }

    var k = matchKeyword(hay, ctx.keywordRules, ctx.expenseCategoryIds);
    if (k) {
      var hangout = DianaUtil.toInt(settings.hangout_threshold, 300000);
      if (k.category_id === 'makan' && hangout && (tx.amount || 0) >= hangout) return r('hiburan', 'keyword', 0.5);
      return r(k.category_id, 'keyword', 0.75);
    }
    if (tx.direction === 'out' && isTransferToPerson(tx.text)) {
      if (isOwnerName(hay, settings)) { var own = r('transfer_internal', 'keyword', 0.75); own.type = 'transfer_internal'; return own; }
      return r('transfer_orang', 'default', 0.5);
    }
    return r('lain', 'default', 0.2);
  }

  return {
    categorize: categorize, matchKeyword: matchKeyword, keywordMatches: keywordMatches,
    isGenericMerchant: isGenericMerchant, isTransferToPerson: isTransferToPerson
  };
})();

// ===== core/health.js =====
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

// ===== core/insights.js =====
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

// ===== core/match.js =====
/**
 * Diana — matching one notification/transaction against recent ones. PURE.
 *   dedupe (8.4), pending (8.5), internal-transfer pairing (8.6), top-up fee notices, context apps (8.3).
 * Inputs are plain rows (Transactions / RawNotifications with parse_result_json as an object).
 */
var DianaMatch = (function () {
  var U = function () { return DianaUtil; };
  var lower = function (s) { return String(s || '').toLowerCase(); };
  var gapMs = function (a, b) { return Math.abs(U().ms(a) - U().ms(b)); };

  function normBody(raw) {
    return lower([raw.title, raw.subtitle, raw.body].join(' ')).replace(/\s+/g, ' ').trim();
  }

  /**
   * 8.4 — cand: { source_app, account_id, direction, amount, received_at, body_norm }
   * raws: recent raws (not itself). Returns { action: 'merge'|'possible_duplicate', tx_id } or null.
   *  - different app of the same account, tx has no notice from cand's app yet -> merge
   *  - same app, identical normalized text -> merge
   *  - same app, different text -> possible_duplicate (new tx, linked to the old one)
   */
  function dedupe(cand, raws, windowMs) {
    if (!cand || !cand.account_id || !cand.amount) return null;
    var app = lower(cand.source_app);
    var appsByTx = {};
    raws.forEach(function (r) {
      if (r.transaction_id) (appsByTx[r.transaction_id] = appsByTx[r.transaction_id] || {})[lower(r.source_app)] = true;
    });
    var merge = null, mergeGap = Infinity, maybe = null, maybeGap = Infinity;
    raws.forEach(function (r) {
      var p = r.parse_result_json;
      if (!r.transaction_id || !p || typeof p !== 'object') return;
      if (r.parse_status !== 'parsed' && r.parse_status !== 'duplicate') return;
      if (p.account_id !== cand.account_id || p.direction !== cand.direction || p.amount !== cand.amount) return;
      var gap = gapMs(r.received_at, cand.received_at);
      if (gap > windowMs) return;
      var sameApp = lower(r.source_app) === app;
      if (!sameApp && !appsByTx[r.transaction_id][app]) {
        if (gap < mergeGap) { merge = r.transaction_id; mergeGap = gap; }
      } else if (sameApp && normBody(r) === cand.body_norm) {
        if (gap < mergeGap) { merge = r.transaction_id; mergeGap = gap; }
      } else if (sameApp && gap < maybeGap) {
        maybe = r.transaction_id; maybeGap = gap;
      }
    });
    if (merge) return { action: 'merge', tx_id: merge };
    if (maybe) return { action: 'possible_duplicate', tx_id: maybe };
    return null;
  }

  function sameMerchant(a, b) {
    var x = U().normalizeMerchant(a), y = U().normalizeMerchant(b);
    return !x || !y || x === y;
  }

  /** 8.5 — a pending tx this success/failed notice settles (same account, direction, amount, merchant). */
  function pendingFor(cand, txs, timeoutMs) {
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (t.status !== 'pending' || t.account_id !== cand.account_id || t.direction !== cand.direction || t.amount !== cand.amount) return;
      if (!sameMerchant(t.merchant_raw, cand.merchant_raw)) return;
      var gap = U().ms(cand.received_at) - U().ms(t.occurred_at);
      if (gap < -60000 || gap > timeoutMs) return;
      if (Math.abs(gap) < bestGap) { best = t; bestGap = Math.abs(gap); }
    });
    return best;
  }

  /** 8.5 — a "failed" notice cancels the matching pending (preferred) or confirmed tx within 24 h. */
  function failedTarget(cand, txs, timeoutMs) {
    var p = pendingFor(cand, txs, timeoutMs);
    if (p) return p;
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (t.status === 'void' || t.status === 'pending') return;
      if (t.account_id !== cand.account_id || t.direction !== cand.direction || t.amount !== cand.amount) return;
      if (!sameMerchant(t.merchant_raw, cand.merchant_raw)) return;
      var gap = gapMs(t.occurred_at, cand.received_at);
      if (gap <= 2 * 86400000 && gap < bestGap) { best = t; bestGap = gap; }
    });
    return best;
  }

  /** Pending txs older than the timeout (-> needs_review "did it go through?"). */
  function expiredPending(txs, nowIso, timeoutMs) {
    return txs.filter(function (t) { return t.status === 'pending' && U().ms(nowIso) - U().ms(t.occurred_at) > timeoutMs; });
  }

  var MAX_TRANSFER_FEE = 6500;
  var PAIRABLE = ['expense', 'income', 'transfer_internal'];

  /**
   * 8.6 — out from account A and in to account B (A != B), within windowMs, same amount or
   * in = out - fee (fee <= Rp6,500). Returns { tx, fee } (fee = out - in) or null.
   */
  function transferPair(tx, txs, windowMs) {
    if (!tx || tx.linked_id || tx.status === 'void' || tx.status === 'pending' || PAIRABLE.indexOf(tx.type) < 0) return null;
    if (!tx.account_id || tx.account_id === 'unknown') return null;
    var best = null, bestKey = Infinity;
    txs.forEach(function (o) {
      if (o.id === tx.id || o.linked_id || o.status === 'void' || o.status === 'pending' || PAIRABLE.indexOf(o.type) < 0) return;
      if (!o.account_id || o.account_id === 'unknown' || o.account_id === tx.account_id || o.direction === tx.direction) return;
      var out = tx.direction === 'out' ? tx : o, inn = tx.direction === 'out' ? o : tx;
      var fee = out.amount - inn.amount;
      if (fee < 0 || fee > MAX_TRANSFER_FEE) return;
      var gap = gapMs(o.occurred_at, tx.occurred_at);
      if (gap > windowMs) return;
      var key = fee * 1e9 + gap; // exact amount first, then closest in time
      if (key < bestKey) { best = { tx: o, fee: fee }; bestKey = key; }
    });
    return best;
  }

  /**
   * Top-up fee notice (e.g. OVO "biaya top up dari Bank BCA"): the bank `out` it belongs to.
   * fee: { occurred_at }, family: 'BCA'. accounts: to map family -> asset accounts.
   */
  function topupSource(fee, family, txs, accounts, windowMs) {
    var ids = accounts.filter(function (a) { return String(a.family).toUpperCase() === String(family).toUpperCase() && !a.is_liability; })
      .map(function (a) { return a.id; });
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (ids.indexOf(t.account_id) < 0 || t.direction !== 'out' || t.linked_id || t.status === 'void') return;
      if (t.type !== 'expense' && t.type !== 'transfer_internal') return;
      var gap = gapMs(t.occurred_at, fee.occurred_at);
      if (gap <= windowMs && gap < bestGap) { best = t; bestGap = gap; }
    });
    return best;
  }

  /** Reverse of topupSource: a new bank `out` finds an unlinked fee notice naming its family. feeRows: [{tx, topup_from}] */
  function topupFeeFor(bankTx, family, feeRows, windowMs) {
    if (bankTx.direction !== 'out' || bankTx.linked_id || (bankTx.type !== 'expense' && bankTx.type !== 'transfer_internal')) return null;
    var best = null, bestGap = Infinity;
    feeRows.forEach(function (f) {
      if (f.tx.linked_id || f.tx.status === 'void' || String(f.topup_from).toUpperCase() !== String(family).toUpperCase()) return;
      var gap = gapMs(f.tx.occurred_at, bankTx.occurred_at);
      if (gap <= windowMs && gap < bestGap) { best = f.tx; bestGap = gap; }
    });
    return best;
  }

  // ---- context apps (8.3): Gojek, Grab, Tokopedia, Shopee
  var SERVICES = [
    [/\bgo-?food\b/i, 'GoFood', 'makan'], [/\bgrab-?food\b/i, 'GrabFood', 'makan'],
    [/\bgo-?ride\b/i, 'GoRide', 'transport'], [/\bgo-?car\b/i, 'GoCar', 'transport'],
    [/\bgrab-?bike\b/i, 'GrabBike', 'transport'], [/\bgrab-?car\b/i, 'GrabCar', 'transport'],
    [/\bgo-?mart\b/i, 'GoMart', 'belanja_pribadi'], [/\bgrab-?mart\b/i, 'GrabMart', 'belanja_pribadi'],
    [/\bgo-?send\b/i, 'GoSend', 'transport'], [/\bgrab-?express\b/i, 'GrabExpress', 'transport']
  ];

  /**
   * What a context notice says: { service, merchant, category_id|null }.
   * Merchant = text after the service name up to the amount / "dibayar" (e.g. "GoFood Warung Bu Sri Rp45.000").
   */
  function contextInfo(sourceApp, text) {
    var t = String(text || '');
    for (var i = 0; i < SERVICES.length; i++) {
      var m = SERVICES[i][0].exec(t);
      if (!m) continue;
      var after = t.slice(m.index + m[0].length).replace(/^[\s:\-–]+/, '');
      var merchant = (after.split(/\s*(?:\bRp|\bIDR\b|\bdibayar\b|\bsebesar\b|[.,;!\n])/i)[0] || '').trim();
      return { service: SERVICES[i][1], merchant: merchant.slice(0, 80), category_id: SERVICES[i][2] };
    }
    return { service: String(sourceApp || ''), merchant: '', category_id: null };
  }

  /** Account tx (any account, out, same amount) a context notice belongs to, within windowMs. */
  function contextTarget(cand, txs, windowMs) {
    var best = null, bestGap = Infinity;
    txs.forEach(function (t) {
      if (t.direction !== 'out' || t.amount !== cand.amount || t.status === 'void' || t.category_source === 'context') return;
      if (t.source !== 'notification' || t.type === 'transfer_internal') return;
      var gap = gapMs(t.occurred_at, cand.received_at);
      if (gap <= windowMs && gap < bestGap) { best = t; bestGap = gap; }
    });
    return best;
  }

  /** Waiting context raw (context_only, no tx yet) for a new account tx. */
  function waitingContextFor(tx, raws, windowMs) {
    if (tx.direction !== 'out' || tx.type === 'transfer_internal' || tx.source !== 'notification') return null;
    var best = null, bestGap = Infinity;
    raws.forEach(function (r) {
      var p = r.parse_result_json;
      if (r.parse_status !== 'context_only' || r.transaction_id || !p || p.amount !== tx.amount) return;
      var gap = gapMs(r.received_at, tx.occurred_at);
      if (gap <= windowMs && gap < bestGap) { best = r; bestGap = gap; }
    });
    return best;
  }

  /** Context raws still waiting after waitMs -> become a tx with account "unknown". */
  function expiredContexts(raws, nowIso, waitMs) {
    return raws.filter(function (r) {
      return r.parse_status === 'context_only' && !r.transaction_id && r.parse_result_json &&
        r.parse_result_json.amount && U().ms(nowIso) - U().ms(r.received_at) > waitMs;
    });
  }

  return {
    normBody: normBody, dedupe: dedupe, pendingFor: pendingFor, failedTarget: failedTarget, expiredPending: expiredPending,
    transferPair: transferPair, topupSource: topupSource, topupFeeFor: topupFeeFor,
    contextInfo: contextInfo, contextTarget: contextTarget, waitingContextFor: waitingContextFor, expiredContexts: expiredContexts,
    MAX_TRANSFER_FEE: MAX_TRANSFER_FEE
  };
})();

// ===== core/parse.js =====
/**
 * Diana — parser notifikasi (Bagian 8.1 langkah 3 & 8.2).
 * PURE. Per-app templates (ctx.templates, see core/templates.js) run first; the generic parser is the
 * fallback. Templates are written from REAL notification texts in the Raw Inbox, never invented.
 *
 * parse(input, ctx)
 *   input: { source_app, title, subtitle, body }
 *   ctx:   { accounts: [Account], settings: {key: string} }
 * hasil:  { kind: 'transaction'|'ignored'|'failed'|'context', reason, amount, direction,
 *           direction_conflict, status, merchant_raw, type_hint, account_id, counterpart_hint,
 *           balance_after, confidence, parser_version }
 */
var DianaParse = (function () {
  var VERSION = 'generic-1';

  var AMOUNT_RE = /(?:Rp|IDR)\.?\s?([0-9]{1,3}(?:[.,][0-9]{3})+|[0-9]+)(?:,[0-9]{2})?/gi;
  var CURRENCY_RE = /(?:Rp|IDR)\.?\s?\d/i;

  // Kata transaksi yang mendahului nominal (untuk memilih nominal jika ada >1)
  var TX_WORDS_RE = /(bayar|transfer|top ?up|terima|masuk|kirim|debit|kredit|belanja|pembelian|tarik|isi saldo|refund|pengembalian|cashback|sebesar|senilai|tagihan)[^.]{0,30}$/i;
  // Nominal setelah kata saldo = saldo akhir, bukan nominal transaksi
  var BALANCE_RE = /(?:sisa\s+)?saldo(?:\s+(?:akhir|anda|kamu|tersedia|sekarang|terkini|efektif))?\s*(?:adalah|:|=)?\s*$/i;
  var NOT_BALANCE_RE = /(isi|top ?up)\s+saldo\s*$/i;

  function lower(s) { return String(s || '').toLowerCase(); }

  function isIgnored(text, ignoreWords) {
    var t = lower(text);
    for (var i = 0; i < ignoreWords.length; i++) {
      var w = lower(ignoreWords[i]);
      if (!w) continue;
      if (w === 'otp') { if (/\botp\b/.test(t)) return w; continue; }
      if (t.indexOf(w) >= 0) return w;
    }
    return null;
  }

  /** Semua nominal di teks: [{value, index, isBalance, txWord}] */
  function extractAmounts(text) {
    var out = [];
    var re = new RegExp(AMOUNT_RE.source, 'gi');
    var m;
    while ((m = re.exec(text)) !== null) {
      var value = parseInt(m[1].replace(/[.,]/g, ''), 10);
      if (!isFinite(value) || value <= 0) continue;
      var before = text.slice(Math.max(0, m.index - 40), m.index);
      var isBalance = BALANCE_RE.test(before) && !NOT_BALANCE_RE.test(before);
      out.push({ value: value, index: m.index, isBalance: isBalance, txWord: TX_WORDS_RE.test(before) });
    }
    return out;
  }

  function parseAmount(text) {
    var all = extractAmounts(text);
    var tx = all.filter(function (a) { return !a.isBalance; });
    var bal = all.filter(function (a) { return a.isBalance; });
    var chosen = null;
    for (var i = 0; i < tx.length; i++) if (tx[i].txWord) { chosen = tx[i]; break; }
    if (!chosen && tx.length) chosen = tx[0];
    return {
      amount: chosen ? chosen.value : null,
      balance_after: bal.length ? bal[bal.length - 1].value : null,
      count: all.length
    };
  }

  function detectStatus(text) {
    var t = lower(text);
    if (/\b(gagal|dibatalkan|ditolak|failed)\b/.test(t)) return { status: 'failed', explicit: true };
    if (/\b(berhasil|sukses|success|successful)\b/.test(t)) return { status: 'success', explicit: true };
    if (/\b(diproses|pending|menunggu)\b/.test(t)) return { status: 'pending', explicit: true };
    return { status: 'success', explicit: false };
  }

  function cleanForDirection(text) {
    return lower(text)
      .replace(/kartu kredit|credit card|kartu debit|debit card/g, ' ')
      .replace(/terima ?kasih/g, ' ');
  }

  var IN_STRONG = /(dana masuk|saldo masuk|transfer masuk|uang masuk|diterima|menerima|refund|pengembalian|cashback|\b(di)?kredit\b)/;
  var IN_WEAK = /(masuk|terima|\bdari\b)/;
  var OUT_STRONG = /(bayar|transfer ke|kirim|\b(di|ter)?deb[ie]t\b|top ?up|isi saldo|tarik tunai|belanja|pembelian)/;
  var OUT_WEAK = /(\btransfer\b)/;

  function directionOf(text) {
    var t = cleanForDirection(text);
    var si = IN_STRONG.test(t), so = OUT_STRONG.test(t);
    if (si && !so) return 'in';
    if (so && !si) return 'out';
    if (si && so) return 'conflict';
    var wi = IN_WEAK.test(t), wo = OUT_WEAK.test(t);
    if (wi && !wo) return 'in';
    if (wo && !wi) return 'out';
    if (wi && wo) return 'conflict';
    return null;
  }

  /** Arah. Konflik -> coba putuskan dari judul saja; tetap ditandai konflik (=> needs_review). */
  function detectDirection(title, fullText) {
    var d = directionOf(fullText);
    if (d !== 'conflict') return { direction: d, conflict: false };
    var dt = directionOf(title);
    return { direction: (dt === 'in' || dt === 'out') ? dt : 'out', conflict: true };
  }

  var MERCHANT_STOP = '(?=\\s*(?:[.,;:!()\\n]|\\bsebesar\\b|\\bsenilai\\b|\\bRp|\\bIDR\\b|\\bberhasil\\b|\\bsukses\\b|\\bgagal\\b|\\bsedang\\b|\\btelah\\b|\\bpada\\b|\\bdengan\\b|\\btanggal\\b|\\btgl\\b|\\bpukul\\b|$))';

  function detectMerchant(text, direction) {
    var re = new RegExp('\\b(kepada|ke|di|pada|untuk|dari)\\s+(.+?)' + MERCHANT_STOP, 'gi');
    var m;
    while ((m = re.exec(text)) !== null) {
      var prep = m[1].toLowerCase();
      if (prep === 'dari' && direction !== 'in') continue;
      var name = m[2].replace(/\s+/g, ' ').trim();
      if (!name || /^(rp|idr)\b/i.test(name)) continue;
      return name.slice(0, 80);
    }
    return '';
  }

  function accountsForApp(sourceApp, accounts) {
    var app = lower(sourceApp).trim();
    return (accounts || []).filter(function (a) {
      if (a.active === false) return false;
      return DianaUtil.splitList(a.source_apps).some(function (x) { return lower(x) === app; });
    });
  }

  function isContextApp(sourceApp, settings) {
    var app = lower(sourceApp).trim();
    return DianaUtil.splitList(settings.context_apps).some(function (x) { return lower(x) === app; });
  }

  var CC_RE = /kartu kredit|credit card|\bcc\b/i;
  var SHOPEEPAY_RE = /shopee\s?pay|spaylater/i;

  /**
   * Tentukan peran app: { role: 'account'|'context'|'unknown', account_id }
   * myBCA: teks "kartu kredit/credit card/CC" -> akun utang (bca_cc); selain itu bca.
   * Shopee: teks menyebut ShopeePay -> akun shopeepay; selain itu app konteks belanja.
   */
  function resolveApp(sourceApp, text, accounts, settings) {
    var candidates = accountsForApp(sourceApp, accounts);
    var context = isContextApp(sourceApp, settings);
    if (candidates.length && context) {
      // app berperan ganda (Shopee)
      if (!SHOPEEPAY_RE.test(text)) return { role: 'context', account_id: null };
    }
    if (candidates.length === 1) return { role: 'account', account_id: candidates[0].id };
    if (candidates.length > 1) {
      var isCC = CC_RE.test(text);
      var pick = candidates.filter(function (a) { return isCC ? a.type === 'credit_card' : !a.is_liability; })[0];
      return { role: 'account', account_id: (pick || candidates[0]).id };
    }
    if (context) return { role: 'context', account_id: null };
    return { role: 'unknown', account_id: null };
  }

  function findCounterpart(text, accounts, selfId) {
    var t = lower(text);
    var names = { gopay: /\bgopay\b/, ovo: /\bovo\b/, dana: /\bdana\b(?! masuk)/, shopeepay: /shopee\s?pay/,
      jago: /\bjago\b/, blu: /\bblu\b/, krom: /\bkrom\b/, bca: /\bbca\b/, kredivo: /\bkredivo\b/ };
    for (var id in names) {
      if (id === selfId) continue;
      if (!accounts.some(function (a) { return a.id === id; })) continue;
      if (names[id].test(t)) return id;
    }
    return null;
  }

  /** Tipe khusus (8.2 "Tipe khusus") */
  function detectType(text, direction, accountId, accounts) {
    var t = lower(text);
    var acc = (accounts || []).filter(function (a) { return a.id === accountId; })[0];
    var isBank = acc && acc.type === 'bank';
    if (/tarik tunai/.test(t)) return { type_hint: 'transfer_internal', counterpart_hint: 'cash' };
    if (isBank && direction === 'out') {
      // mBCA "… di kategori Pembayaran Kartu Kredit/Paylater BCA." / myBCA "… at Credit Card/Paylater BCA Payment."
      if (/pembayaran kartu kredit|bayar kartu kredit|tagihan kartu kredit|credit card(?:\/paylater)?(?: bca)? payment/.test(t)) return { type_hint: 'transfer_internal', counterpart_hint: 'bca_cc' };
      if (/kredivo/.test(t)) return { type_hint: 'transfer_internal', counterpart_hint: 'kredivo' };
    }
    if (/top ?up|isi saldo/.test(t)) return { type_hint: 'transfer_internal', counterpart_hint: findCounterpart(text, accounts || [], accountId) };
    if (/biaya admin|biaya transfer|\bbunga\b|\bdenda\b|materai|meterai/.test(t)) return { type_hint: 'fee', counterpart_hint: null };
    if (/refund|pengembalian dana/.test(t)) return { type_hint: 'refund', counterpart_hint: null };
    if (/cashback/.test(t) && direction === 'in') return { type_hint: 'cashback', counterpart_hint: null };
    return { type_hint: direction === 'in' ? 'income' : 'expense', counterpart_hint: null };
  }

  function parse(input, ctx) {
    ctx = ctx || {};
    var settings = ctx.settings || {};
    var accounts = ctx.accounts || [];
    var title = String(input.title || '');
    var subtitle = String(input.subtitle || '');
    var body = String(input.body || '');
    var full = [title, subtitle, body].join(' \n ');
    var base = { parser_version: VERSION };

    var ignoreWords = DianaUtil.splitList(settings.ignore_words || DianaSchema.seed.settings.ignore_words);
    var hit = isIgnored(full, ignoreWords);
    if (hit) return assign(base, { kind: 'ignored', reason: 'keyword:' + hit });

    var app = resolveApp(input.source_app, full, accounts, settings);
    var amt = parseAmount(full);
    var hasCurrency = CURRENCY_RE.test(full);

    // 8.2 step 1: per-app templates first (only for account apps)
    if (app.role === 'account' && ctx.templates && ctx.templates.length) {
      var tm = DianaTemplates.match(ctx.templates, input.source_app, full);
      if (tm) {
        var tf = tm.fields;
        var tst = tm.template.status ? { status: String(tm.template.status) } : detectStatus(full);
        var tAccount = tm.template.account_id || app.account_id;
        var tType = tm.template.type_hint || (tf.direction === 'in' ? 'income' : 'expense');
        var tCounter = null;
        if (tType === 'expense' || tType === 'income') {
          // a plain template still knows card payments, Kredivo repayments, fees … from the words in the text
          var dt = detectType(full, tf.direction, tAccount, accounts);
          if (dt.type_hint !== tType) { tType = dt.type_hint; tCounter = dt.counterpart_hint; }
        }
        return assign(base, {
          kind: 'transaction', amount: tf.amount, direction: tf.direction, direction_conflict: false,
          status: tst.status, merchant_raw: tf.merchant_raw, bank_category: tf.bank_category,
          topup_from: tf.topup_from || null, type_hint: tType, counterpart_hint: tCounter, account_id: tAccount,
          balance_after: tf.balance_after !== null ? tf.balance_after : amt.balance_after,
          confidence: 1, template_id: tm.template.id, parser_version: 'tpl:' + tm.template.id
        });
      }
    }

    if (amt.amount === null) {
      if (app.role === 'account' && hasCurrency) return assign(base, { kind: 'failed', reason: 'no_amount', account_id: app.account_id, balance_after: amt.balance_after });
      return assign(base, { kind: 'ignored', reason: 'no_amount' });
    }

    var st = detectStatus(full);
    var dir = detectDirection(title, full);
    var merchantText = body || full;

    if (app.role === 'unknown') {
      return assign(base, { kind: 'failed', reason: 'unknown_app', amount: amt.amount, status: st.status });
    }

    if (app.role === 'context') {
      return assign(base, {
        kind: 'context', reason: 'context_app', amount: amt.amount, status: st.status,
        direction: dir.direction || 'out', merchant_raw: detectMerchant(merchantText, 'out') || '',
        text: full
      });
    }

    if (!dir.direction) {
      return assign(base, { kind: 'failed', reason: 'no_direction', amount: amt.amount, account_id: app.account_id, balance_after: amt.balance_after });
    }

    var typ = detectType(full, dir.direction, app.account_id, accounts);
    var confidence = 1;
    if (!st.explicit) confidence -= 0.1;
    if (dir.conflict) confidence -= 0.3;

    return assign(base, {
      kind: 'transaction',
      amount: amt.amount,
      direction: dir.direction,
      direction_conflict: dir.conflict,
      status: st.status,
      merchant_raw: detectMerchant(merchantText, dir.direction),
      type_hint: typ.type_hint,
      counterpart_hint: typ.counterpart_hint,
      account_id: app.account_id,
      balance_after: amt.balance_after,
      confidence: Math.round(confidence * 100) / 100
    });
  }

  function assign(a, b) {
    var o = {};
    for (var k in a) o[k] = a[k];
    for (var j in b) o[j] = b[j];
    return o;
  }

  return {
    VERSION: VERSION, parse: parse, parseAmount: parseAmount, extractAmounts: extractAmounts,
    detectStatus: detectStatus, detectDirection: detectDirection, detectMerchant: detectMerchant,
    isIgnored: isIgnored, resolveApp: resolveApp
  };
})();

// ===== core/period.js =====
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

// ===== core/plans.js =====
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

// ===== core/recon.js =====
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

// ===== core/review.js =====
/**
 * Diana — Review inbox (PRD 14.5). PURE.
 * Which card a transaction gets:
 *   duplicate        possible_duplicate              -> "2 transactions" / "Duplicate"
 *   not_on_statement recorded, but missing from an imported bank statement -> "Keep it" / "Remove"
 *   pending_timeout  needs_review, only pending notices -> "Went through" / "Didn't go through"
 *   pay_with         account unknown (context app)    -> "Paid with what?"
 *   transfer_person  Transfers to People               -> "Expense" / "Loan" / "Split bill"
 *   category         anything else                    -> category chips (+ "Top-up to my account" for bank outs)
 */
var DianaReview = (function () {
  function needsReview(t) { return t.status === 'needs_review' || t.status === 'possible_duplicate'; }

  /** rawsById: { raw_id: raw } with parse_result_json objects */
  function kind(t, rawsById) {
    if (t.status === 'possible_duplicate') return 'duplicate';
    if (t.stmt_ref === 'missing') return 'not_on_statement';
    if (!t.account_id || t.account_id === 'unknown') return 'pay_with';
    var raws = String(t.raw_ids || '').split(',').map(function (id) { return rawsById[id.trim()]; }).filter(Boolean);
    if (raws.length && raws.every(function (r) { return r.parse_result_json && r.parse_result_json.status === 'pending'; })) return 'pending_timeout';
    if (t.category_id === 'transfer_orang') return 'transfer_person';
    return 'category';
  }

  /** Categories sorted by use (most used first), for the chip row. usage: { category_id: n } */
  function chipOrder(categories, usage, kindFilter) {
    return categories.filter(function (c) { return c.kind === kindFilter; })
      .slice().sort(function (a, b) { return (usage[b.id] || 0) - (usage[a.id] || 0) || (a.order || 0) - (b.order || 0); })
      .map(function (c) { return c.id; });
  }

  return { needsReview: needsReview, kind: kind, chipOrder: chipOrder };
})();

// ===== core/safe.js =====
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

// ===== core/schema.js =====
/**
 * Diana — skema tab Google Sheets + data awal.
 * PURE: tidak menyentuh API Google. Dipakai oleh setup.gs, repo.gs, dan test Node.
 * Tipe kolom: str | int | float | bool | json | dt (datetime ISO 8601 +07:00, disimpan sebagai teks)
 */
var DianaSchema = (function () {
  var tables = {
    Accounts: [
      ['id', 'str'], ['name', 'str'], ['type', 'str'], ['is_liability', 'bool'], ['family', 'str'],
      ['source_apps', 'str'], ['opening_balance', 'int'], ['opening_date', 'dt'],
      ['last_reconciled_at', 'dt'], ['last_reconciled_balance', 'int'], ['active', 'bool']
    ],
    RawNotifications: [
      ['id', 'str'], ['received_at', 'dt'], ['source_app', 'str'], ['title', 'str'], ['subtitle', 'str'],
      ['body', 'str'], ['body_hash', 'str'], ['parse_status', 'str'], ['parse_result_json', 'json'],
      ['transaction_id', 'str'], ['parser_version', 'str']
    ],
    Transactions: [
      ['id', 'str'], ['occurred_at', 'dt'], ['created_at', 'dt'], ['updated_at', 'dt'], ['period_id', 'str'],
      ['account_id', 'str'], ['direction', 'str'], ['type', 'str'], ['amount', 'int'], ['merchant_raw', 'str'],
      ['merchant_norm', 'str'], ['category_id', 'str'], ['category_source', 'str'], ['confidence', 'float'],
      ['status', 'str'], ['source', 'str'], ['raw_ids', 'str'], ['linked_id', 'str'], ['split_parent_id', 'str'],
      ['installment_plan_id', 'str'], ['is_large_oneoff', 'bool'], ['exclude_from_avg', 'bool'], ['note', 'str'],
      ['client_ref', 'str'], ['stmt_ref', 'str']
    ],
    Categories: [
      ['id', 'str'], ['name', 'str'], ['kind', 'str'], ['icon', 'str'], ['order', 'int'], ['active', 'bool']
    ],
    MerchantRules: [
      ['merchant_norm', 'str'], ['category_id', 'str'], ['account_hint', 'str'], ['created_from', 'str'],
      ['hits', 'int'], ['last_used_at', 'dt']
    ],
    KeywordRules: [
      ['keyword', 'str'], ['category_id', 'str'], ['priority', 'int'], ['match', 'str']
    ],
    ParserTemplates: [
      ['id', 'str'], ['source_app', 'str'], ['name', 'str'], ['match_regex', 'str'], ['field_map_json', 'json'],
      ['direction', 'str'], ['type_hint', 'str'], ['account_id', 'str'], ['priority', 'int'], ['active', 'bool'],
      ['sample_text', 'str']
    ],
    Budgets: [
      ['category_id', 'str'], ['limit', 'int'], ['active', 'bool'], ['updated_at', 'dt'], ['from_period', 'str']
    ],
    Periods: [
      ['id', 'str'], ['start_at', 'dt'], ['end_at', 'dt'], ['start_reason', 'str'], ['salary_tx_id', 'str']
    ],
    AlertsSent: [
      ['period_id', 'str'], ['category_id', 'str'], ['threshold', 'int'], ['sent_at', 'dt'],
      ['channel', 'str'], ['digested_at', 'dt']
    ],
    Reconciliations: [
      ['id', 'str'], ['account_id', 'str'], ['at', 'dt'], ['expected_balance', 'int'], ['actual_balance', 'int'],
      ['diff', 'int'], ['status', 'str'], ['resolution_json', 'json']
    ],
    InstallmentPlans: [
      ['id', 'str'], ['parent_tx_id', 'str'], ['account_id', 'str'], ['months', 'int'], ['total_payable', 'int'],
      ['monthly_amount', 'int'], ['first_charge_period', 'str'], ['interest_fee_total', 'int'], ['status', 'str']
    ],
    InstallmentCharges: [
      ['plan_id', 'str'], ['period_id', 'str'], ['amount', 'int'], ['category_id', 'str'], ['tx_id', 'str']
    ],
    // Planned money (owner, 22 Dec 2026): one-off payments (tax, renovation) and savings goals (wedding, emergency fund).
    // kind: payment (amount, due_at, category_id: paid by spending in that category since start_at)
    //       goal (amount = target, monthly, due_at = target date, kept_in default, paused_period)
    //       saving (goal_id, amount, start_at = when, kept_in: '' = moved out of my tracked cash, else an account id)
    Plans: [
      ['id', 'str'], ['kind', 'str'], ['name', 'str'], ['category_id', 'str'], ['amount', 'int'], ['monthly', 'int'],
      ['due_at', 'dt'], ['start_at', 'dt'], ['goal_id', 'str'], ['kept_in', 'str'], ['paused_period', 'str'],
      ['status', 'str'], ['created_at', 'dt'], ['note', 'str']
    ],
    Settings: [
      ['key', 'str'], ['value', 'str']
    ],
    AuditLog: [
      ['at', 'dt'], ['actor', 'str'], ['entity', 'str'], ['entity_id', 'str'], ['action', 'str'],
      ['before_json', 'json'], ['after_json', 'json']
    ],
    Errors: [
      ['at', 'dt'], ['action', 'str'], ['message', 'str'], ['stack', 'str']
    ]
  };

  // Bagian 4.1. source_apps = nama app persis seperti di Shortcuts (bisa diubah di sheet / nanti di PWA).
  var accounts = [
    { id: 'bca', name: 'BCA Account', type: 'bank', is_liability: false, family: 'BCA', source_apps: 'mBCA,BCA mobile,myBCA' },
    { id: 'bca_cc', name: 'BCA Credit Card', type: 'credit_card', is_liability: true, family: 'BCA', source_apps: 'myBCA' },
    { id: 'krom', name: 'Krom Bank', type: 'bank', is_liability: false, family: 'KROM', source_apps: 'Krom' },
    { id: 'blu', name: 'blu', type: 'bank', is_liability: false, family: 'BLU', source_apps: 'blu' },
    { id: 'jago', name: 'Bank Jago', type: 'bank', is_liability: false, family: 'JAGO', source_apps: 'Jago' },
    { id: 'gopay', name: 'GoPay', type: 'ewallet', is_liability: false, family: 'GOPAY', source_apps: 'GoPay' },
    { id: 'ovo', name: 'OVO', type: 'ewallet', is_liability: false, family: 'OVO', source_apps: 'OVO' },
    { id: 'dana', name: 'DANA', type: 'ewallet', is_liability: false, family: 'DANA', source_apps: 'DANA' },
    { id: 'shopeepay', name: 'ShopeePay', type: 'ewallet', is_liability: false, family: 'SHOPEEPAY', source_apps: 'Shopee' },
    { id: 'kredivo', name: 'Kredivo', type: 'paylater', is_liability: true, family: 'KREDIVO', source_apps: 'Kredivo' },
    { id: 'cash', name: 'Cash Wallet', type: 'cash', is_liability: false, family: 'CASH', source_apps: '' }
  ];

  // Bagian 6.4 [REVISI-BISA]
  var categories = [
    ['cicilan', 'Installments & Mortgage', 'expense', '🏠'],
    ['tagihan', 'Bills & Utilities', 'expense', '💡'],
    ['transport', 'Transport', 'expense', '🚌'],
    ['bensin', 'Fuel', 'expense', '⛽'],
    ['makan', 'Food & Drinks', 'expense', '🍜'],
    ['belanja_pribadi', 'Personal Shopping & Toiletries', 'expense', '🧴'],
    ['hiburan', 'Entertainment', 'expense', '🎬'],
    ['tabungan', 'Savings & Future', 'expense', '🌱'],
    ['keluarga', 'Family & Social', 'expense', '👨‍👩‍👧'],
    ['kesehatan', 'Health', 'expense', '💊'],
    ['biaya_bank', 'Bank Fees', 'expense', '🏦'],
    ['transfer_orang', 'Transfers to People', 'expense', '↗️'],
    ['lain', 'Other', 'expense', '📦'],
    ['renovasi', 'Home Renovation', 'expense', '🔨'],
    ['pajak', 'Taxes', 'expense', '🧾'],
    ['sewa', 'Rent', 'expense', '🔑'],
    ['gaji', 'Salary', 'income', '💼'],
    ['freelance', 'Freelance', 'income', '🧑‍💻'],
    ['cashback', 'Cashback', 'income', '🎁'],
    ['hadiah', 'Gifts & Other', 'income', '✨'],
    ['transfer_internal', 'Internal Transfer', 'system', '🔁'],
    ['penyesuaian', 'Adjustment', 'system', '⚖️']
  ].map(function (c, i) {
    return { id: c[0], name: c[1], kind: c[2], icon: c[3], order: i + 1, active: true };
  });

  // Bagian 6.6 — seed awal (diputuskan bersama pemilik). Kamus lama lengkap bisa ditambah lewat tab KeywordRules.
  var keywordRules = [
    ['PARKIR', 'transport', 50, 'word'], ['KRL', 'transport', 50, 'word'], ['MRT', 'transport', 50, 'word'],
    ['KAI', 'transport', 50, 'word'], ['TRANSJAKARTA', 'transport', 50, 'contains'],
    ['GOJEK', 'transport', 30, 'word'], ['GRAB', 'transport', 30, 'word'],
    ['BENSIN', 'bensin', 60, 'word'], ['PERTAMINA', 'bensin', 60, 'contains'], ['SHELL', 'bensin', 60, 'word'],
    ['BP', 'bensin', 40, 'word'], ['VIVO', 'bensin', 40, 'word'], ['SPBU', 'bensin', 70, 'word'],
    ['NGOPI', 'makan', 50, 'word'], ['TEAZZI', 'makan', 50, 'contains'], ['CHAGEE', 'makan', 50, 'contains'],
    ['MIXUE', 'makan', 50, 'contains'],
    ['CETAPHIL', 'belanja_pribadi', 50, 'contains'], ['GILLETTE', 'belanja_pribadi', 50, 'contains'],
    ['VAPE', 'belanja_pribadi', 50, 'word'],
    // minimarket: prioritas rendah agar keyword produk yang lebih spesifik menang
    ['INDOMARET', 'belanja_pribadi', 20, 'contains'], ['ALFAMART', 'belanja_pribadi', 20, 'contains'],
    ['PLN', 'tagihan', 60, 'word'], ['TOKEN', 'tagihan', 40, 'word'],
    // English words for entries typed in Telegram / manual input
    ['PARKING', 'transport', 50, 'word'], ['FUEL', 'bensin', 60, 'word'], ['PETROL', 'bensin', 60, 'word'],
    ['COFFEE', 'makan', 50, 'word'], ['LUNCH', 'makan', 50, 'word'], ['DINNER', 'makan', 50, 'word'],
    ['BREAKFAST', 'makan', 50, 'word']
  ].map(function (k) { return { keyword: k[0], category_id: k[1], priority: k[2], match: k[3] }; });

  // Bagian 6.13 (+ beberapa key tambahan agar daftar kata bisa diubah tanpa deploy ulang)
  var settings = {
    owner_names: 'YOGA',
    salary_keywords: 'GAJI,SALARY,PAYROLL',
    salary_min_amount: '',
    salary_auto_min: '23000000',
    salary_window_start_day: '20',
    payday_fallback_day: '25',
    alert_thresholds: '80,100',
    large_oneoff_threshold: '1000000',
    small_spend_threshold: '30000',
    subscription_ignore: 'PAYMENT,SHOPPING,PEMBAYARAN,BELANJA,TRANSFER,TOP UP',
    safe_exclude: '', // account ids left out of "Safe to spend" (e.g. a locked savings plan)
    fixed_categories: 'cicilan,keluarga,tagihan,tabungan,pajak,renovasi,sewa', // set aside, not in "Left to spend"
    hangout_threshold: '300000',
    dedupe_window_sec: '180',
    transfer_pair_window_sec: '600',
    context_match_window_sec: '300',
    pending_timeout_min: '30',
    review_reminder_time: '21:00',
    reconcile_day: 'Sunday',
    silence_days: '4',
    pin_lock_after_sec: '300',
    telegram_enabled: 'true',
    telegram_alerts: 'false',
    notify_confirm: 'false',
    ignore_words: 'OTP,kode verifikasi,jangan berikan,promo,diskon,voucher,cashback hingga,s.d.,login,perangkat baru',
    context_apps: 'Gojek,Grab,Tokopedia,Shopee'
  };

  // Seed names from before the UI switched to English. setup() renames a row only while its name
  // still equals the old seed name, so names the owner edited are kept.
  var legacyNames = {
    accounts: { bca: 'Rekening BCA', bca_cc: 'Kartu Kredit BCA', cash: 'Dompet Tunai' },
    categories: {
      cicilan: 'Cicilan & KPR', tagihan: 'Tagihan & Utilitas', bensin: 'Bensin', makan: 'Makan & Minum',
      belanja_pribadi: 'Belanja Pribadi & Toiletries', hiburan: 'Hiburan', tabungan: 'Tabungan & Masa Depan',
      keluarga: 'Keluarga & Sosial', kesehatan: 'Kesehatan', biaya_bank: 'Biaya Bank',
      transfer_orang: 'Transfer ke Orang', lain: 'Lain-lain', gaji: 'Gaji', hadiah: 'Hadiah/Lainnya',
      transfer_internal: 'Transfer Internal', penyesuaian: 'Penyesuaian'
    },
    settings: { reconcile_day: 'Minggu' }
  };

  function columnNames(table) {
    return tables[table].map(function (c) { return c[0]; });
  }
  function columnType(table, name) {
    var cols = tables[table];
    for (var i = 0; i < cols.length; i++) if (cols[i][0] === name) return cols[i][1];
    return 'str';
  }

  return {
    tables: tables,
    seed: { accounts: accounts, categories: categories, keywordRules: keywordRules, settings: settings },
    legacyNames: legacyNames,
    columnNames: columnNames,
    columnType: columnType
  };
})();

// ===== core/statement.js =====
/**
 * Diana — bank statement import: read, check, match against recorded transactions. PURE.
 *
 * The PWA turns a PDF (text layer) or an image (OCR) into pages of lines, each line an array of cells
 * (text pieces ordered left → right). This module only sees those cells.
 *
 * Formats are built ONLY from real documents the owner uploaded (PRD rule 1), 2026-12-22:
 *   bca_savings  BCA e-statement "REKENING TAHAPAN" (monthly PDF, text layer): balances + totals → exact check
 *   bca_card     BCA credit card statement "REKENING KARTU KREDIT" (PDF, text layer): per-card subtotals → exact check
 *   bca_mutasi   myBCA "MUTASI REKENING" export (PDF made of images → OCR in the app): no balances
 * Amounts in the savings/mutasi formats look like 1,234,567.89; on the card statement 1.234.567.
 */
var DianaStatement = (function () {
  var U = function () { return DianaUtil; };

  var MONTHS = {
    JAN: 1, JANUARI: 1, JANUARY: 1, FEB: 2, FEBRUARI: 2, FEBRUARY: 2, MAR: 3, MARET: 3, MARCH: 3, APR: 4, APRIL: 4,
    MEI: 5, MAY: 5, JUN: 6, JUNI: 6, JUNE: 6, JUL: 7, JULI: 7, JULY: 7, AGU: 8, AGS: 8, AUG: 8, AGUSTUS: 8, AUGUST: 8,
    SEP: 9, SEPT: 9, SEPTEMBER: 9, OKT: 10, OCT: 10, OKTOBER: 10, OCTOBER: 10, NOV: 11, NOVEMBER: 11,
    DES: 12, DEC: 12, DESEMBER: 12, DECEMBER: 12
  };

  var US_AMOUNT = /^\d{1,3}(?:,\d{3})*\.\d{2}$/;   // 1,234,567.89
  var ID_AMOUNT = /^\d{1,3}(?:\.\d{3})*(?:,\d{2})?$/; // 1.234.567 or 1.234,56

  // ---------------------------------------------------------------- small helpers

  function centsUS(s) {
    s = String(s || '').trim();
    if (!US_AMOUNT.test(s)) return null;
    var p = s.replace(/,/g, '').split('.');
    return parseInt(p[0], 10) * 100 + parseInt(p[1], 10);
  }
  function centsID(s) {
    s = String(s || '').trim();
    if (!ID_AMOUNT.test(s)) return null;
    var p = s.split(',');
    return parseInt(p[0].replace(/\./g, ''), 10) * 100 + (p[1] ? parseInt(p[1], 10) : 0);
  }
  /** Integer rupiah (PRD rule 3); half a rupiah rounds up. */
  function rupiah(cents) { return Math.round(cents / 100); }

  function ymd(y, m, d) { return y + '-' + U().pad(m, 2) + '-' + U().pad(d, 2); }
  function validDate(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
    var t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1;
  }
  function dayNo(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
  function addDays(s, k) { var t = new Date((dayNo(s) + k) * 86400000); return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
  function lastDay(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

  /** pages → [{ page, cells, text }]; cleans OCR noise like "~~" and empty cells. */
  function lines(pages) {
    var out = [];
    (pages || []).forEach(function (pg, pi) {
      (pg && pg.lines || []).forEach(function (cells) {
        var c = (cells || []).map(function (x) { return String(x || '').replace(/[~«»|]+/g, ' ').replace(/\s+/g, ' ').trim(); })
          .filter(function (x) { return x && !/^[-_.,:;'"`]+$/.test(x) || x === '-'; });
        if (c.length) out.push({ page: pi, cells: c, text: c.join(' ') });
      });
    });
    return out;
  }

  function allText(ls) { return ls.map(function (l) { return l.text; }).join('\n').toUpperCase(); }

  function detect(pages) {
    var t = allText(lines(pages));
    if (/REKENING KARTU KREDIT/.test(t) && /TAGIHAN BARU/.test(t)) return 'bca_card';
    if (/NO\. ?REKENING/.test(t) && /PERIODE\W+\d{1,2}\/\d{1,2}\/\d{4}\s*-\s*\d{1,2}\/\d{1,2}\/\d{4}/.test(t)) return 'bca_mutasi';
    if (/NO\. ?REKENING/.test(t) && /SALDO AWAL/.test(t) && /PERIODE\W+[A-Z]+ \d{4}/.test(t)) return 'bca_savings';
    return null;
  }

  // ---------------------------------------------------------------- descriptions → Diana fields

  var TYPE_WORDS = /\b(?:TRSF E-BANKING (?:DB|CR)|KARTU DEBIT(?: \d{2}\/\d{2})?|TRANSAKSI DEBIT|FLAZZ BCA|BI-FAST (?:DB|CR)|KR OTOMATIS|DB OTOMATIS|DB DEBIT DOMESTIK|TARIKAN ATM(?: \d{2}\/\d{2})?|BIAYA ADM|KARTU KREDIT\/PL|TANGGAL ?:\s?\d{2}\/\d{2})\b/gi;
  var WALLETS = { OVO: 'ovo', GOPAY: 'gopay', 'GOPAY TOPUP': 'gopay', DANA: 'dana', SHOPEEPAY: 'shopeepay', KREDIVO: 'kredivo' };

  function titleName(s) { return String(s || '').replace(/\s+/g, ' ').replace(/^[\s,.\-]+|[\s,.\-&]+$/g, '').trim(); }

  /** Trailing run of UPPERCASE words = the other party's name; what is before it = the sender's note. */
  function splitNoteName(rest) {
    var words = String(rest || '').trim().split(/\s+/).filter(Boolean);
    var k = words.length;
    while (k > 0 && /^[A-Z][A-Z.'&,-]*$/.test(words[k - 1])) k--;
    return { note: words.slice(0, k).join(' '), name: words.slice(k).join(' ') };
  }

  /**
   * One BCA savings/mutasi row → { kind, type, direction, merchant, category_id?, to_account?, note }.
   * kind: expense | fee | person | own | wallet | card_payment | cash | income
   */
  function classifyBank(desc, direction, ownerRe) {
    // tests on the UPPERCASE text; names and notes keep their case (a typed note is often lowercase)
    var o = String(desc || '').replace(/\b0V0\b/gi, 'OVO').replace(/TANGGAL ?:\s?\d{2}\/\d{2}/gi, ' ').replace(/\s+/g, ' ').trim();
    var d = o.toUpperCase();
    var rest = o.replace(TYPE_WORDS, ' ').replace(/\s+/g, ' ').trim();
    var r = function (kind, type, merchant, extra) {
      var o = { kind: kind, type: type, direction: direction, merchant: titleName(merchant).slice(0, 80), note: '' };
      for (var k in extra || {}) o[k] = extra[k];
      return o;
    };
    var m;
    if (/BIAYA ADM/.test(d)) return r('fee', 'fee', 'BCA admin fee', { category_id: 'biaya_bank' });
    if (/BIAYA TXN/.test(d)) return r('fee', 'fee', 'Transfer fee', { category_id: 'biaya_bank' });
    if (/KARTU KREDIT\/PL|BCA CARD/.test(d)) return r('card_payment', 'transfer_internal', 'BCA credit card payment', { to_account: 'bca_cc' });
    if (/TARIKAN ATM/.test(d)) return r('cash', 'transfer_internal', 'Cash withdrawal (ATM)', { to_account: 'cash' });
    if (/FLAZZ/.test(d)) return r('expense', 'expense', 'Flazz top-up');
    if ((m = /FTFVA\/[^/]*\/\s*([A-Z][A-Z0-9 .&]*?)\s*(?:-|\d{6,}|$)/.exec(d))) {
      var biller = m[1].trim();
      var wallet = WALLETS[biller] || WALLETS[biller.split(' ')[0]];
      if (wallet === 'kredivo') return r('expense', 'expense', 'Kredivo payment', { category_id: 'tagihan' }); // owner: Kredivo = bills
      if (wallet) return r('wallet', 'transfer_internal', 'Top-up to ' + (wallet === 'gopay' ? 'GoPay' : biller), { to_account: wallet });
      return r('expense', 'expense', biller);
    }
    if (/ADSCY\//.test(d)) {
      var auto = splitNoteName(rest.replace(/\S*ADSCY\/\S*/i, '').replace(/\b\d+\b/g, ' '));
      return r('expense', 'expense', auto.name || 'Autodebit');
    }
    if ((m = /\d{5}\.\d{2}(.+)$/.exec(rest)) && /QR|TGL/.test(d)) return r('expense', 'expense', m[1].replace(/^[\s,]+|[\s,]+$/g, ''));
    if (/KARTU DEBIT/.test(d)) {
      var merch = rest.replace(/\d{16}.*$/, '').trim();
      return r('expense', 'expense', merch || 'Debit card');
    }
    if ((m = /DEBIT DOM \d{3} (.+)$/i.exec(rest))) return r('expense', 'expense', m[1]);
    if (/FTSCY\/|BIF TRANSFER|BI-FAST|TRSF E-BANKING/.test(d)) {
      var tail = rest.replace(/\S*FTSCY\/\S*/i, ' ').replace(/BIF TRANSFER (?:KE|DARI)/i, ' ')
        .replace(/-ST\d+-\s*\S+/i, ' ').replace(/\bM-BCA\b|\bMYBCA\b/gi, ' ').replace(/^\s*\d{3}\b/, ' ')
        .replace(/\b\d+\.\d{2}/, ' ').replace(/\s+/g, ' ').trim();
      var nn = splitNoteName(tail);
      var name = nn.name || tail;
      if (ownerRe && ownerRe.test(name)) return r('own', 'transfer_internal', direction === 'in' ? 'From my other account' : 'To my other account', { note: nn.note });
      if (direction === 'in') return r('income', 'income', name, { note: nn.note });
      return r('person', 'expense', name, { category_id: 'transfer_orang', note: nn.note });
    }
    if (/KR OTOMATIS|LLG-/.test(d)) {
      var from = rest.replace(/LLG-\S+/i, ' ').trim();
      if (/KREDIVO/i.test(from)) return r('own', 'transfer_internal', 'Kredivo loan', { to_account: 'kredivo' });
      return r(direction === 'in' ? 'income' : 'expense', direction === 'in' ? 'income' : 'expense', from || 'Transfer');
    }
    return r(direction === 'in' ? 'income' : 'expense', direction === 'in' ? 'income' : 'expense', rest || d);
  }

  /** BCA credit card row → Diana fields. cells: description cells (merchant first, location after). */
  function classifyCard(desc, cells, direction) {
    var d = String(desc || '').toUpperCase().replace(/\s+/g, ' ').trim();
    var r = function (kind, type, merchant, extra) {
      var o = { kind: kind, type: type, direction: direction, merchant: titleName(merchant).slice(0, 80), note: '' };
      for (var k in extra || {}) o[k] = extra[k];
      return o;
    };
    var m;
    if (/^PEMBAYARAN\b/.test(d)) return r('card_payment', 'transfer_internal', 'Card payment', { category_id: 'transfer_internal' });
    if (/^TRANSFER (KE|DARI) \d{8,}/.test(d)) return r('skip', 'transfer_internal', 'Between my BCA cards');
    if ((m = /^CICILAN BCA KE (\d+) DARI (\d+),?\s*(.*)$/.exec(d))) {
      return r('instalment', 'expense', 'Instalment ' + (+m[1]) + '/' + (+m[2]) + ' · ' + m[3], { category_id: 'cicilan', plan_ref: m[3].trim() });
    }
    if ((m = /^REVERSAL CICILAN BCA (.*)$/.exec(d))) return r('reversal', 'refund', 'Moved to instalments · ' + m[1], { plan_ref: m[1].trim() });
    if (/^BIAYA BUNGA\b/.test(d)) return r('fee', 'fee', 'Card interest', { category_id: 'biaya_bank' });
    if (/^BIAYA KETERLAMBATAN\b/.test(d)) return r('fee', 'fee', 'Late payment fee', { category_id: 'biaya_bank' });
    if (/^(BIAYA|BEA METERAI|IURAN)\b/.test(d)) return r('fee', 'fee', titleName(desc), { category_id: 'biaya_bank' });
    if (direction === 'in') return r('refund', 'refund', cells[0] || d);
    return r('expense', 'expense', cells[0] || d);
  }

  // ---------------------------------------------------------------- BCA savings e-statement

  function parseSavings(pages, ownerRe) {
    var ls = lines(pages);
    var res = { format: 'bca_savings', bank: 'BCA', account_type: 'bank', account_no: '', period: null, rows: [], problems: [], totals: null };
    var skipPage = {}, header = {}, cur = null, opening = null, summary = {};
    var y = null, mo = null;
    // pass 1: page currency (foreign "Poket Valas" pages are skipped), account number, period
    ls.forEach(function (l) {
      var t = l.text.toUpperCase();
      var m;
      if ((m = /\bMATA UANG\W+([A-Z]{3})\b/.exec(t)) && m[1] !== 'IDR') skipPage[l.page] = true;
      if (!res.account_no && (m = /\bNO\. ?REKENING\W+([\d-]{6,})/.exec(t))) res.account_no = m[1].replace(/-/g, '');
      if (!res.period && (m = /\bPERIODE\W+([A-Z]+) (\d{4})/.exec(t)) && MONTHS[m[1]]) {
        mo = MONTHS[m[1]]; y = +m[2];
        res.period = { from: ymd(y, mo, 1), to: ymd(y, mo, lastDay(y, mo)) };
      }
    });
    if (!res.period) { res.problems.push('no_period'); return res; }

    function close() { if (cur) { res.rows.push(cur); cur = null; } }

    ls.forEach(function (l) {
      if (skipPage[l.page]) return;
      var c = l.cells, t = l.text.toUpperCase(), m;
      if (/^TANGGAL\b.*KETERANGAN.*MUTASI/.test(t)) { close(); header[l.page] = true; return; }
      if (!header[l.page]) return;
      if (/^BERSAMBUNG/.test(t)) { close(); header[l.page] = false; return; }
      if ((m = /^(SALDO AWAL|MUTASI CR|MUTASI DB|SALDO AKHIR)\b/.exec(t))) {
        close();
        var ai = -1;
        c.forEach(function (x, i) { if (ai < 0 && centsUS(x) !== null) ai = i; });
        var cnt = ai >= 0 && /^\d+$/.test(c[ai + 1] || '') ? +c[ai + 1] : null;
        summary[m[1]] = { cents: ai >= 0 ? centsUS(c[ai]) : null, count: cnt };
        return;
      }
      if (/^\d{2}\/\d{2}$/.test(c[0])) {
        close();
        var dd = +c[0].slice(0, 2), mm = +c[0].slice(3, 5);
        var rest = c.slice(1);
        var amounts = [], db = false, parts = [];
        rest.forEach(function (x, i) {
          var v = centsUS(x);
          if (v !== null) { amounts.push(v); return; }
          if (x === 'DB') { db = true; return; }
          if (/^\d{4}$/.test(x) && i + 1 < rest.length && centsUS(rest[i + 1]) !== null) return; // CBG (branch code)
          parts.push(x);
        });
        if (/^SALDO AWAL$/i.test(parts.join(' '))) { opening = amounts[0]; return; }
        cur = {
          posted: ymd(y, mm, dd), date: null, parts: parts, cents: amounts[0], balance: amounts.length > 1 ? amounts[1] : null,
          direction: db ? 'out' : 'in', line: l.text
        };
        if (amounts[0] === undefined) { cur.cents = null; }
        return;
      }
      if (cur) cur.parts = cur.parts.concat(c);
    });
    close();

    // dates, checks
    var bal = opening, cr = 0, dbs = 0, ncr = 0, ndb = 0;
    res.rows = res.rows.map(function (row, i) {
      var desc = row.parts.join(' ');
      var out = finishBankRow(row, desc, y, res.period, ownerRe);
      out.i = i;
      if (row.cents === null) { out.unreadable = true; res.problems.push('row_unreadable'); return out; }
      if (row.direction === 'in') { cr += row.cents; ncr++; } else { dbs += row.cents; ndb++; }
      if (bal !== null) bal += row.direction === 'in' ? row.cents : -row.cents;
      if (row.balance !== null && bal !== null && bal !== row.balance) {
        res.problems.push('balance_mismatch'); out.balance_problem = true; bal = row.balance;
      }
      return out;
    });
    var S = function (k) { return summary[k] || {}; };
    res.opening = opening !== null ? rupiah(opening) : (S('SALDO AWAL').cents != null ? rupiah(S('SALDO AWAL').cents) : null);
    res.closing = S('SALDO AKHIR').cents != null ? rupiah(S('SALDO AKHIR').cents) : null;
    res.totals = { in: rupiah(cr), out: rupiah(dbs), count_in: ncr, count_out: ndb };
    var ok = S('SALDO AKHIR').cents != null && S('MUTASI CR').cents === cr && S('MUTASI DB').cents === dbs &&
      (S('MUTASI CR').count === null || S('MUTASI CR').count === ncr) && (S('MUTASI DB').count === null || S('MUTASI DB').count === ndb) &&
      (opening === null || opening + cr - dbs === S('SALDO AKHIR').cents);
    if (!ok) res.problems.push('totals_mismatch');
    res.verified = ok && res.problems.length === 0;
    res.complete = S('SALDO AKHIR').cents != null;
    return res;
  }

  /** Original date of a savings/mutasi row from its description (the row date is the posting date). */
  function dateFromDesc(desc, year, period) {
    var d = String(desc || '').toUpperCase();
    var cand = [], m;
    if ((m = /TANGGAL ?:\s?(\d{2})\/(\d{2})/.exec(d))) cand.push([+m[1], +m[2]]);
    if ((m = /TGL\W{0,2}(\d{2})\/(\d{2})/.exec(d))) cand.push([+m[1], +m[2]]);
    else if ((m = /TGL\W?[1IL:;]?\s?(\d{2})(\d{2})\b/.exec(d))) { cand.push([+m[2], +m[1]]); cand.push([+m[1], +m[2]]); } // myBCA: TGL: MMDD
    if ((m = /KARTU DEBIT (\d{2})\/(\d{2})/.exec(d))) cand.push([+m[1], +m[2]]);
    if ((m = /\b(\d{2})(\d{2})\/(?:FT|AD)[A-Z]{3}\//.exec(d))) cand.push([+m[1], +m[2]]);
    var lo = addDays(period.from, -10), hi = addDays(period.to, 1);
    for (var i = 0; i < cand.length; i++) {
      var dd = cand[i][0], mm = cand[i][1];
      var yy = mm > +period.to.slice(5, 7) && +period.to.slice(0, 4) === year ? year - 1 : year;
      if (!validDate(yy, mm, dd)) continue;
      var s = ymd(yy, mm, dd);
      if (s >= lo && s <= hi) return s;
    }
    return null;
  }

  function finishBankRow(row, desc, year, period, ownerRe) {
    var cls = classifyBank(desc, row.direction, ownerRe);
    var date = dateFromDesc(desc, year, period) || row.posted;
    return {
      date: date, posted: row.posted || null, pending: !!row.pending, direction: row.direction,
      amount: row.cents !== null && row.cents !== undefined ? rupiah(row.cents) : null, cents: row.cents,
      desc: desc.replace(/\s+/g, ' ').trim().slice(0, 200), kind: cls.kind, type: cls.type, merchant: cls.merchant,
      category_id: cls.category_id || '', to_account: cls.to_account || '', note: cls.note || ''
    };
  }

  // ---------------------------------------------------------------- myBCA mutasi (OCR)

  function parseMutasi(pages, ownerRe) {
    var ls = lines(pages);
    var res = { format: 'bca_mutasi', bank: 'BCA', account_type: 'bank', account_no: '', period: null, rows: [], problems: [], totals: null, ocr: true };
    var m, totalPages = null;
    ls.forEach(function (l) {
      var t = l.text.toUpperCase();
      if (!res.account_no && (m = /\bNO\. ?REKENING\W+([\d-]{8,})/.exec(t))) res.account_no = m[1].replace(/-/g, '');
      if (!res.period && (m = /PERIODE\W+(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t))) {
        res.period = { from: ymd(+m[3], +m[2], +m[1]), to: ymd(+m[6], +m[5], +m[4]) };
      }
      if (totalPages === null && (m = /^HALAMAN\W+.*\/\s*(\d+)\s*$/.exec(t))) totalPages = +m[1];
    });
    if (!res.period) { res.problems.push('no_period'); return res; }
    var year = +res.period.to.slice(0, 4);
    var started = false, cur = null;
    function close() { if (cur) { res.rows.push(cur); cur = null; } }
    ls.forEach(function (l) {
      var c = l.cells, t = l.text.toUpperCase();
      if (/^(NO\. ?REKENING|NAMA|HALAMAN|JENIS TRANSAKSI|PERIODE|MATA UANG)\b/.test(t)) { close(); started = false; return; }
      if (/^(CATATAN|APABILA|SAMPAI DENGAN|DATA YANG|BCA BERHAK|MUTASI REKENING|TANGGAL\b.*KETERANGAN)/.test(t)) { close(); started = true; return; }
      if (!started) return;
      var amtIdx = -1;
      c.forEach(function (x, i) { if (amtIdx < 0 && centsUS(x) !== null) amtIdx = i; });
      var dateLike = /^(PEND\b|\d{1,2}\s?[\/\d])/.test(c[0]);
      if (amtIdx >= 0 || dateLike) {
        close();
        var dirCell = amtIdx >= 0 ? c.slice(amtIdx + 1).join(' ').toUpperCase() : '';
        var direction = /C/.test(dirCell) ? 'in' : (/B/.test(dirCell) ? 'out' : null);
        var pending = /^PEND\b/.test(c[0]);
        var dateCell = dateLike ? c[0] : '';
        var parts = c.slice(dateLike ? 1 : 0, amtIdx >= 0 ? amtIdx : c.length);
        if (dateLike && c[0].indexOf(' ') > 0) parts.unshift(c[0].replace(/^\S+\s*/, '')); // "19/12/2.. TGL:1218" merged by OCR
        cur = { dateCell: dateCell, pending: pending, parts: parts, cents: amtIdx >= 0 ? centsUS(c[amtIdx]) : null, direction: direction };
        return;
      }
      if (cur) cur.parts = cur.parts.concat(c);
    });
    close();
    var fromMo = +res.period.from.slice(5, 7), toMo = +res.period.to.slice(5, 7);
    res.rows = res.rows.map(function (row, i) {
      var desc = row.parts.join(' ');
      // posting date from the (often cut off) date cell: day = first two digits, month from the period
      var posted = null;
      var dm = /^(\d{1,2})\s?\/?\s?(\d{1,2})?/.exec(row.dateCell || '');
      if (dm) {
        var dd = +dm[1];
        [toMo, fromMo].some(function (mm) {
          var yy = mm > toMo ? year - 1 : year;
          if (!validDate(yy, mm, dd)) return false;
          var s = ymd(yy, mm, dd);
          if (s >= res.period.from && s <= res.period.to) { posted = s; return true; }
          return false;
        });
      }
      var out = finishBankRow({ direction: row.direction || 'out', cents: row.cents, posted: posted || res.period.to, pending: row.pending }, desc, year, res.period, ownerRe);
      out.i = i;
      out.ocr = true;
      if (row.pending) { out.date = dateFromDesc(desc, year, res.period) || res.period.to; }
      if (row.cents === null || !row.direction) { out.unreadable = true; res.problems.push('row_unreadable'); }
      return out;
    });
    res.total_pages = totalPages;
    res.pages_seen = (pages || []).length;
    res.complete = totalPages !== null && res.pages_seen >= totalPages;
    if (totalPages !== null && res.pages_seen < totalPages) res.problems.push('pages_missing');
    var tin = 0, tout = 0;
    res.rows.forEach(function (r) { if (r.unreadable) return; if (r.direction === 'in') tin += r.amount; else tout += r.amount; });
    res.totals = { in: tin, out: tout, count_in: null, count_out: null };
    res.verified = false; // no balances on this export: amounts are checked only by matching
    return res;
  }

  // ---------------------------------------------------------------- BCA credit card statement

  function parseCard(pages) {
    var ls = lines(pages);
    var res = { format: 'bca_card', bank: 'BCA', account_type: 'credit_card', account_no: '', period: null, rows: [], problems: [], totals: null };
    var m, sy = null, sm = null, sd = null, newBill = null;
    ls.forEach(function (l) {
      var t = l.text.toUpperCase();
      if (sy === null && (m = /TANGGAL REKENING\W+(\d{1,2}) ([A-Z]+) (\d{4})/.exec(t)) && MONTHS[m[2]]) { sd = +m[1]; sm = MONTHS[m[2]]; sy = +m[3]; }
      if (!res.account_no && (m = /NOMOR CUSTOMER\W+(\d{6,})/.exec(t))) res.account_no = m[1];
      if (newBill === null && (m = /^TAGIHAN BARU\W+RP\s?([\d.,]+)/.exec(t))) newBill = centsID(m[1]);
    });
    if (sy === null) { res.problems.push('no_period'); return res; }
    var stmtDate = ymd(sy, sm, sd);
    res.statement_date = stmtDate;
    var sections = [], sec = null, last = null, total = null;
    ls.forEach(function (l) {
      var c = l.cells, t = l.text.toUpperCase();
      if (/^SALDO SEBELUMNYA\b/.test(t)) {
        sec = { prev: centsID(c[c.length - 1]), sum: 0, subtotal: null, card: '' };
        sections.push(sec); last = null; return;
      }
      if (!sec) return;
      if ((m = /^\d{4}-\d{2}XX-XXXX-(\d{4})$/.exec(c[0]))) { sec.card = m[1]; last = null; return; }
      if (/^SUBTOTAL TRANSAKSI\b/.test(t)) { last = null; return; }
      if (/^SUBTOTAL\b/.test(t)) { sec.subtotal = centsID(c[c.length - 1]); last = null; return; }
      if (/^TOTAL\b/.test(t)) { total = centsID(c[c.length - 1]); last = null; sec = null; return; }
      if (/^\d{2}-[A-Z]{3}$/.test(c[0]) && /^\d{2}-[A-Z]{3}$/.test(c[1] || '')) {
        var cr = c[c.length - 1] === 'CR';
        var amtCell = cr ? c[c.length - 2] : c[c.length - 1];
        var cents = centsID(amtCell);
        var desc = c.slice(2, c.length - (cr ? 2 : 1));
        var date = cardDate(c[0], sy, sm), posted = cardDate(c[1], sy, sm);
        last = { date: date, posted: posted, cells: desc, cents: cents, direction: cr ? 'in' : 'out', card: sec.card, extra: '' };
        if (cents !== null) sec.sum += cr ? -cents : cents;
        res.rows.push(last);
        return;
      }
      if (last && /^\(.*\)$/.test(l.text)) { last.extra = l.text; return; } // foreign currency: "(USD 22,20 X 18.462,84)"
      last = null;
    });
    var okSections = sections.length > 0 && sections.every(function (s) { return s.prev !== null && s.subtotal !== null && s.prev + s.sum === s.subtotal; });
    var sumSub = sections.reduce(function (a, s) { return a + (s.subtotal || 0); }, 0);
    var ok = okSections && total !== null && sumSub === total && (newBill === null || newBill === total);
    if (!ok) res.problems.push('totals_mismatch');
    var prevAll = sections.reduce(function (a, s) { return a + (s.prev || 0); }, 0);
    res.opening = rupiah(prevAll);
    res.closing = total !== null ? rupiah(total) : null;
    res.period = { from: null, to: stmtDate };
    var tin = 0, tout = 0;
    res.rows = res.rows.map(function (row, i) {
      var desc = row.cells.join(' ');
      var cls = classifyCard(desc, row.cells, row.direction);
      var out = {
        i: i, date: row.date, posted: row.posted, pending: false, direction: row.direction, amount: row.cents !== null ? rupiah(row.cents) : null,
        cents: row.cents, desc: (desc + (row.extra ? ' ' + row.extra : '')).slice(0, 200), kind: cls.kind, type: cls.type,
        merchant: cls.merchant, category_id: cls.category_id || '', to_account: '', note: (row.card ? 'Card ' + row.card : '') + (row.extra ? (row.card ? ' · ' : '') + row.extra : ''),
        plan_ref: cls.plan_ref || ''
      };
      if (row.cents === null) { out.unreadable = true; res.problems.push('row_unreadable'); }
      else if (row.direction === 'in') tin += out.amount; else tout += out.amount;
      if (!res.period.from || out.date < res.period.from) res.period.from = out.date;
      return out;
    });
    res.period.from = res.period.from || addDays(stmtDate, -31);
    res.totals = { in: tin, out: tout, count_in: null, count_out: null };
    res.verified = ok && res.problems.length === 0;
    res.complete = ok;
    return res;
  }

  function cardDate(s, sy, sm) {
    var dd = +s.slice(0, 2), mm = MONTHS[s.slice(3)];
    var yy = mm > sm ? sy - 1 : sy;
    return ymd(yy, mm, dd);
  }

  /**
   * Read pages. ctx: { owner_names: 'YOGA,...' }.
   * Returns { format, bank, account_type, account_no, period:{from,to}, opening, closing, totals, rows, problems, verified, complete }
   * or { format: null } when the document is not a known statement.
   */
  /**
   * Several files picked at once (pages carry `doc`, the file number): when every file is a statement of the same
   * kind on its own, each is read separately (its own dates, totals and year) and the rows are joined. Otherwise
   * (e.g. screenshots: pages of ONE statement) the pages are read together.
   */
  function parse(pages, ctx) {
    var groups = [], byDoc = {};
    (pages || []).forEach(function (p) {
      var d = p && p.doc !== undefined ? String(p.doc) : '0';
      if (!byDoc[d]) { byDoc[d] = []; groups.push(byDoc[d]); }
      byDoc[d].push(p);
    });
    if (groups.length < 2) return parseOne(pages, ctx);
    var f = detect(groups[0]);
    if (!f || groups.some(function (g) { return detect(g) !== f; })) return parseOne(pages, ctx);
    var parts = groups.map(function (g) { return parseOne(g, ctx); });
    parts.sort(function (a, b) { return String(a.period && a.period.from).localeCompare(String(b.period && b.period.from)); });
    var first = parts[0], last = parts[parts.length - 1];
    var res = {};
    Object.keys(first).forEach(function (k) { res[k] = first[k]; });
    res.statements = parts.length;
    res.period = { from: first.period && first.period.from, to: last.period && last.period.to };
    res.opening = first.opening === undefined ? null : first.opening;
    res.closing = last.closing === undefined ? null : last.closing;
    if (last.statement_date) res.statement_date = last.statement_date;
    res.verified = parts.every(function (x) { return x.verified; });
    res.complete = parts.every(function (x) { return x.complete; });
    res.problems = [];
    res.rows = [];
    var tot = null;
    parts.forEach(function (x) {
      x.problems.forEach(function (pr) { if (res.problems.indexOf(pr) < 0) res.problems.push(pr); });
      if (x.account_no && first.account_no && x.account_no !== first.account_no && res.problems.indexOf('different_accounts') < 0) res.problems.push('different_accounts');
      if (x.totals) {
        tot = tot || {};
        Object.keys(x.totals).forEach(function (k) { var v = x.totals[k]; tot[k] = typeof v === 'number' ? (tot[k] || 0) + v : (tot[k] === undefined ? v : tot[k]); });
      }
      x.rows.forEach(function (r) {
        var key = r.key;
        r.i = res.rows.length;
        // the same date+direction+amount in two statements: keep the keys distinct
        if (key) {
          var k = key.replace(/\|\d+$/, ''), n = 1;
          while (res.rows.some(function (o) { return o.key === k + '|' + n; })) n++;
          r.key = k + '|' + n;
        }
        res.rows.push(r);
      });
    });
    if (tot) res.totals = tot;
    if (res.problems.indexOf('different_accounts') >= 0) res.verified = false;
    return res;
  }

  function parseOne(pages, ctx) {
    ctx = ctx || {};
    var owners = String(ctx.owner_names || '').split(',').map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
    var ownerRe = owners.length ? new RegExp('\\b(' + owners.map(function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')\\b') : null;
    var f = detect(pages);
    var res;
    if (f === 'bca_savings') res = parseSavings(pages, ownerRe);
    else if (f === 'bca_card') res = parseCard(pages);
    else if (f === 'bca_mutasi') res = parseMutasi(pages, ownerRe);
    else return { format: null, rows: [], problems: ['unknown_format'] };
    var seen = {};
    res.problems = res.problems.filter(function (p) { if (seen[p]) return false; seen[p] = true; return true; });
    // stable key per row: same date, direction and amount get a running number (two Rp10,000 top-ups the same day)
    var n = {};
    res.rows.forEach(function (r) {
      if (r.amount === null) { r.key = ''; return; }
      var k = (r.pending ? 'PEND' : r.date) + '|' + r.direction + '|' + r.amount;
      n[k] = (n[k] || 0) + 1;
      r.key = 'st:' + k + '|' + n[k];
    });
    return res;
  }

  // ---------------------------------------------------------------- matching

  function jktDate(iso) { var p = U().jktParts(iso); return ymd(p.y, p.m, p.d); }

  /**
   * Match statement rows with recorded transactions of the same account.
   * txs: Transactions of that account (any status). opts: { window_days (3), complete, period }
   * Returns { pairs: { rowIndex: txId }, near: { rowIndex: txId }, missing: [txId] }
   *   pairs  exact amount + direction, date within ±window (closest first; one transaction per row)
   *   near   same direction and day, amount off by ≤ 2% (max Rp5,000), only when nothing exact fits
   *   missing recorded in the statement's date range but not on the statement (only for complete statements)
   */
  function match(rows, txs, opts) {
    opts = opts || {};
    var win = opts.window_days === undefined ? 3 : opts.window_days;
    var live = (txs || []).filter(function (t) { return t.status !== 'void'; });
    var used = {}, pairs = {}, near = {};
    // 1. already imported (same key)
    rows.forEach(function (r) {
      if (!r.key || r.unreadable) return;
      var hit = live.filter(function (t) { return t.stmt_ref === r.key && !used[t.id]; })[0];
      if (hit) { pairs[r.i] = hit.id; used[hit.id] = true; }
    });
    // 2. exact amount, closest date
    var cands = [];
    rows.forEach(function (r) {
      if (pairs[r.i] !== undefined || r.unreadable || r.kind === 'skip') return;
      live.forEach(function (t) {
        if (used[t.id] || t.direction !== r.direction || t.amount !== r.amount) return;
        var gap = dayNo(jktDate(t.occurred_at)) - dayNo(r.date);
        var ok = r.pending ? (opts.period ? jktDate(t.occurred_at) >= addDays(opts.period.from, -1) : Math.abs(gap) <= win) : Math.abs(gap) <= win;
        if (ok) cands.push({ r: r.i, t: t.id, gap: r.pending ? 0 : Math.abs(gap), at: U().ms(t.occurred_at) });
      });
    });
    cands.sort(function (a, b) { return a.gap - b.gap || a.r - b.r || a.at - b.at; });
    cands.forEach(function (c) {
      if (pairs[c.r] !== undefined || used[c.t]) return;
      pairs[c.r] = c.t; used[c.t] = true;
    });
    // 3. near amount (a typed amount that is slightly off), same day only, unique candidate
    rows.forEach(function (r) {
      if (pairs[r.i] !== undefined || r.unreadable || r.kind === 'skip' || r.pending) return;
      var tol = Math.min(5000, Math.max(1, Math.round(r.amount * 0.02)));
      var hits = live.filter(function (t) {
        return !used[t.id] && !t.stmt_ref && t.direction === r.direction && t.amount !== r.amount && Math.abs(t.amount - r.amount) <= tol &&
          jktDate(t.occurred_at) === r.date;
      });
      if (hits.length === 1) { near[r.i] = hits[0].id; used[hits[0].id] = true; }
    });
    var missing = [];
    if (opts.complete && opts.period && opts.period.from && opts.period.to) {
      live.forEach(function (t) {
        if (used[t.id] || t.stmt_ref === 'kept' || t.status === 'void') return;
        var d = jktDate(t.occurred_at);
        if (d >= opts.period.from && d <= opts.period.to) missing.push(t.id);
      });
    }
    return { pairs: pairs, near: near, missing: missing };
  }

  return {
    parse: parse, detect: detect, match: match, lines: lines, classifyBank: classifyBank, classifyCard: classifyCard,
    centsUS: centsUS, centsID: centsID, dateFromDesc: dateFromDesc, jktDate: jktDate
  };
})();

// ===== core/telegram_parse.js =====
/**
 * Diana — parser pesan Telegram (Bagian 13). PURE.
 * "ngopi 25000", "parkir 2rb", "bensin 100k", "cash ngopi 25000", "gopay parkir 5000", "makan 1,5jt"
 */
var DianaTelegram = (function () {
  var ALIASES = { tunai: 'cash', cash: 'cash', credit: 'bca_cc', bca: 'bca', cc: 'bca_cc', kk: 'bca_cc', krom: 'krom', blu: 'blu',
    jago: 'jago', gopay: 'gopay', ovo: 'ovo', dana: 'dana', shopeepay: 'shopeepay', spay: 'shopeepay', kredivo: 'kredivo' };

  function parseMessage(text, accounts) {
    var s = String(text || '').trim().replace(/(\d)\s+(rb|ribu|k|jt|juta|m)\b/gi, '$1$2');
    if (!s) return { error: 'empty' };
    var tokens = s.split(/\s+/);
    var ids = (accounts || []).map(function (a) { return a.id; });

    var accountId = 'cash';
    var first = tokens[0].toLowerCase();
    var aliased = ALIASES[first] || (ids.indexOf(first) >= 0 ? first : null);
    if (aliased && tokens.length >= 3 && ids.indexOf(aliased) >= 0) { accountId = aliased; tokens.shift(); }

    var amountIdx = -1, amount = null;
    for (var i = tokens.length - 1; i >= 0; i--) {
      var v = DianaUtil.parseAmountText(tokens[i]);
      if (v !== null) { amountIdx = i; amount = v; break; }
    }
    if (amount === null) return { error: 'no_amount' };
    tokens.splice(amountIdx, 1);
    var desc = tokens.join(' ').trim();
    if (!desc) return { error: 'no_description' };
    return { account_id: accountId, description: desc, amount: amount };
  }

  return { parseMessage: parseMessage };
})();

// ===== core/templates.js =====
/**
 * Diana — per-app parser templates (PRD 6.7, 8.2 step 1). PURE.
 *
 * A template: { id, source_app (comma list), name, match_regex, field_map_json, direction, type_hint,
 *               account_id, priority, active, sample_text, status? (fixed status instead of reading words like "diproses") }
 * field_map_json maps a field to a capture group number: { amount: 1, merchant: 2, bank_category: 2,
 * topup_from: 2, balance: 3 }. The regex runs case-insensitively on "title \n subtitle \n body".
 *
 * BUILTINS are written from REAL notification texts seen in the Raw Inbox (21–22 Dec 2026), never invented.
 * A row in the ParserTemplates tab with the same id overrides a builtin (e.g. active=false switches it off).
 */
var DianaTemplates = (function () {
  var BUILTINS = [
    {
      // myBCA "Financial Diary": "You spent IDR 50,000.00 at Payment." / "You spent IDR 50.00 at Account Transfer."
      id: 'tpl_mybca_spent', source_app: 'myBCA', name: 'myBCA Financial Diary (spent)',
      match_regex: 'You spent IDR\\s?([0-9][0-9.,]*) at (.+?)\\.?\\s*$',
      field_map_json: { amount: 1, bank_category: 2 }, direction: 'out', type_hint: 'expense', account_id: 'bca',
      priority: 10, active: true, sample_text: 'You spent IDR 50,000.00 at Payment.'
    },
    {
      // mBCA "Financial Diary: Pengeluaran sebesar IDR 50,000.00 di kategori Pembayaran."
      id: 'tpl_mbca_pengeluaran', source_app: 'mBCA,BCA mobile', name: 'mBCA Financial Diary (pengeluaran)',
      match_regex: 'Pengeluaran sebesar IDR\\s?([0-9][0-9.,]*) di kategori (.+?)\\.?\\s*$',
      field_map_json: { amount: 1, bank_category: 2 }, direction: 'out', type_hint: 'expense', account_id: 'bca',
      priority: 10, active: true, sample_text: 'Financial Diary: Pengeluaran sebesar IDR 50,000.00 di kategori Pembayaran.'
    },
    {
      // myBCA (22 Dec 2026): "You received IDR 30,540,592.00 from ****IVO ****NCE *N at Account Transfer category."
      id: 'tpl_mybca_received', source_app: 'myBCA', name: 'myBCA Financial Diary (received)',
      match_regex: 'You received IDR\\s?([0-9][0-9.,]*)(?: from (.+?))?(?: at (.+?)(?: category)?)?\\.?\\s*$',
      field_map_json: { amount: 1, merchant: 2, bank_category: 3 }, direction: 'in', type_hint: '', account_id: 'bca',
      priority: 10, active: true, sample_text: 'You received IDR 30,540,592.00 from ****IVO ****NCE *N at Account Transfer category.'
    },
    {
      // mBCA (22 Dec 2026): "Financial Diary: Pemasukan sebesar IDR 30,540,592.00 dari ****IVO ****NCE *N di kategori Transfer Rekening."
      id: 'tpl_mbca_pemasukan', source_app: 'mBCA,BCA mobile', name: 'mBCA Financial Diary (pemasukan)',
      match_regex: 'Pemasukan sebesar IDR\\s?([0-9][0-9.,]*)(?: dari (.+?))? di kategori (.+?)\\.?\\s*$',
      field_map_json: { amount: 1, merchant: 2, bank_category: 3 }, direction: 'in', type_hint: '', account_id: 'bca',
      priority: 10, active: true, sample_text: 'Financial Diary: Pemasukan sebesar IDR 30,540,592.00 dari ****IVO ****NCE *N di kategori Transfer Rekening.'
    },
    {
      // Kredivo (22 Dec 2026): title "Terima kasih telah membayar", body "Pembayaranmu sejumlah Rp887.641 sudah kami terima
      // dan akan diproses dalam waktu 3 jam ke depan ya."  -> a repayment INTO the Kredivo debt (pairs with the bank out)
      id: 'tpl_kredivo_payment_in', source_app: 'Kredivo', name: 'Kredivo repayment received',
      match_regex: 'Pembayaranmu sejumlah Rp\\s?([0-9][0-9.,]*) sudah (?:kami )?terima',
      field_map_json: { amount: 1 }, direction: 'in', type_hint: 'transfer_internal', account_id: 'kredivo',
      status: 'success', // "sudah kami terima" — the money left the bank; "akan diproses" is only Kredivo's posting
      priority: 10, active: true, sample_text: 'Pembayaranmu sejumlah Rp887.641 sudah kami terima dan akan diproses dalam waktu 3 jam ke depan ya.'
    },
    {
      // OVO: "Rp1.000 telah dipotong dari OVO Cash untuk biaya top up dari Bank BCA"
      id: 'tpl_ovo_topup_fee', source_app: 'OVO', name: 'OVO top-up fee',
      match_regex: 'Rp\\s?([0-9][0-9.,]*) telah dipotong dari OVO Cash untuk biaya top up dari Bank (\\w+)',
      field_map_json: { amount: 1, topup_from: 2 }, direction: 'out', type_hint: 'fee', account_id: 'ovo',
      priority: 10, active: true, sample_text: 'Rp1.000 telah dipotong dari OVO Cash untuk biaya top up dari Bank BCA'
    },
    {
      // GoPay (22 Dec 2026): "Top up Rp10.000 via BCA Mobile banking udah masuk."  -> money INTO GoPay
      id: 'tpl_gopay_topup_in', source_app: 'GoPay', name: 'GoPay top-up received',
      match_regex: 'Top up Rp\\s?([0-9][0-9.,]*) via (.+?) (?:udah|sudah|telah) masuk',
      field_map_json: { amount: 1, merchant: 2 }, direction: 'in', type_hint: 'transfer_internal', account_id: 'gopay',
      priority: 10, active: true, sample_text: 'Top up Rp10.000 via BCA Mobile banking udah masuk.'
    }
  ];

  /**
   * Amount as written in a template group: "50,000.00" (English), "50.00" (= Rp50, BCA writes decimals
   * with "."), "25.000" / "1.250.000" (Indonesian thousands), "25.000,00". Two digits after the last
   * separator = cents (dropped); otherwise separators are thousands.
   */
  function amountOf(s) {
    var t = String(s || '').replace(/\s/g, '').replace(/[.,]$/, '');
    if (!/^[0-9][0-9.,]*$/.test(t)) return null;
    t = t.replace(/[.,][0-9]{2}$/, '');
    var n = parseInt(t.replace(/[.,]/g, ''), 10);
    return isFinite(n) && n > 0 ? n : null;
  }

  function appsOf(t) {
    return DianaUtil.splitList(t.source_app).map(function (a) { return a.toLowerCase(); });
  }

  /** Sheet rows override builtins with the same id. Active only, sorted by priority (high first). */
  function effective(sheetRows) {
    var byId = {};
    BUILTINS.forEach(function (b) { byId[b.id] = b; });
    (sheetRows || []).forEach(function (r) { if (r && r.id) byId[r.id] = r; });
    return Object.keys(byId).map(function (k) { return byId[k]; })
      .filter(function (t) { return t.active !== false && String(t.active) !== 'false' && t.match_regex; })
      .sort(function (a, b) { return (Number(b.priority) || 0) - (Number(a.priority) || 0); });
  }

  function fieldMap(t) {
    var m = t.field_map_json;
    if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { m = null; } }
    return m && typeof m === 'object' ? m : {};
  }

  /** Throws on an invalid regex (for template.upsert validation). */
  function compile(t) { return new RegExp(t.match_regex, 'im'); }

  /**
   * Apply one template to a text. Returns null when it doesn't match or yields no amount.
   * Result fields: amount, direction, merchant_raw, bank_category, topup_from, balance_after.
   */
  function apply(t, text) {
    var re;
    try { re = compile(t); } catch (e) { return null; }
    var m = re.exec(text);
    if (!m) return null;
    var map = fieldMap(t);
    var g = function (k) { var i = Number(map[k]); return i && m[i] !== undefined ? String(m[i]).trim() : ''; };
    var amount = amountOf(g('amount'));
    if (!amount) return null;
    return {
      amount: amount,
      direction: t.direction === 'in' ? 'in' : 'out',
      merchant_raw: g('merchant').slice(0, 80),
      bank_category: g('bank_category'),
      topup_from: g('topup_from').toUpperCase(),
      balance_after: g('balance') ? amountOf(g('balance')) : null
    };
  }

  /** First matching template for this app. Returns { template, fields } or null. */
  function match(templates, sourceApp, text) {
    var app = String(sourceApp || '').toLowerCase().trim();
    for (var i = 0; i < templates.length; i++) {
      var t = templates[i];
      if (appsOf(t).indexOf(app) < 0) continue;
      var f = apply(t, text);
      if (f) return { template: t, fields: f };
    }
    return null;
  }

  return { BUILTINS: BUILTINS, effective: effective, apply: apply, match: match, amountOf: amountOf, compile: compile, fieldMap: fieldMap };
})();

// ===== core/tx.js =====
/**
 * Diana — pembentukan transaksi, ringkasan periode, saldo seharusnya.
 * PURE.
 */
var DianaTx = (function () {
  var U = function () { return DianaUtil; };

  /**
   * Bentuk objek Transaction lengkap.
   * f: { id, now, occurred_at, account_id, direction, type, amount, merchant_raw, category_id,
   *      category_source, confidence, status?, source, raw_ids?, note? }
   */
  function build(f, settings) {
    settings = settings || {};
    var payday = U().toInt(settings.payday_fallback_day, 25);
    var threshold = U().toInt(settings.large_oneoff_threshold, 1000000);
    var occurred = U().normalizeIso(f.occurred_at) || f.now;
    var amount = f.amount;
    if (typeof amount !== 'number' || !isFinite(amount) || Math.round(amount) !== amount || amount <= 0) {
      throw new Error('amount_must_be_positive_integer');
    }
    var confidence = typeof f.confidence === 'number' ? f.confidence : 0.2;
    var status = f.status || (confidence >= 0.7 ? 'confirmed' : 'needs_review');
    var large = f.type === 'expense' && amount >= threshold;
    return {
      id: f.id,
      occurred_at: occurred,
      created_at: f.now,
      updated_at: f.now,
      period_id: DianaPeriod.fallbackFor(occurred, payday).id,
      account_id: f.account_id || 'unknown',
      direction: f.direction,
      type: f.type,
      amount: amount,
      merchant_raw: f.merchant_raw || '',
      merchant_norm: U().normalizeMerchant(f.merchant_raw || ''),
      category_id: f.category_id || 'lain',
      category_source: f.category_source || 'default',
      confidence: confidence,
      status: status,
      source: f.source,
      raw_ids: f.raw_ids || '',
      linked_id: f.linked_id || '',
      split_parent_id: f.split_parent_id || '',
      installment_plan_id: '',
      is_large_oneoff: large,
      exclude_from_avg: large,
      note: f.note || ''
    };
  }

  function countable(t) { return t.status !== 'pending' && t.status !== 'void'; }

  /** Kontribusi ke "keluar" (positif) — refund/penggantian mengurangi keluar. */
  function outValue(t) {
    if (!countable(t)) return 0;
    if (t.direction === 'out' && (t.type === 'expense' || t.type === 'fee')) return t.amount;
    if (t.direction === 'in' && (t.type === 'refund' || t.type === 'reimbursement')) return -t.amount;
    return 0;
  }
  function inValue(t) {
    if (!countable(t)) return 0;
    if (t.direction === 'in' && (t.type === 'income' || t.type === 'cashback')) return t.amount;
    return 0;
  }

  /** Ringkasan Beranda */
  function summary(txs, period, nowIso) {
    var dayStart = U().ms(U().startOfDayIso(nowIso));
    var weekStart = U().ms(U().startOfWeekIso(nowIso));
    var s = { out: 0, in: 0, net: 0, today_out: 0, week_out: 0, needs_review: 0, pending: 0, by_category: {} };
    txs.forEach(function (t) {
      if (t.status === 'needs_review' || t.status === 'possible_duplicate') s.needs_review++;
      if (t.status === 'pending') s.pending++;
      var o = outValue(t);
      var at = U().ms(t.occurred_at);
      if (at >= dayStart) s.today_out += o;
      if (at >= weekStart) s.week_out += o;
      if (t.period_id !== period.id) return;
      s.out += o;
      s.in += inValue(t);
      if (o) s.by_category[t.category_id] = (s.by_category[t.category_id] || 0) + o;
    });
    s.net = s.in - s.out;
    var prog = DianaPeriod.progress(period, nowIso);
    var dailyAvg = prog.day > 0 ? s.out / prog.day : 0;
    s.projection = Math.round(s.out + dailyAvg * (prog.remaining - 1));
    s.top_categories = Object.keys(s.by_category)
      .map(function (k) { return { category_id: k, amount: s.by_category[k] }; })
      .filter(function (x) { return x.amount > 0; })
      .sort(function (a, b) { return b.amount - a.amount; });
    s.spent_by_category = s.top_categories.slice(); // every category with spending (Home → tap "Spent")
    s.top_categories = s.top_categories.slice(0, 5);
    delete s.by_category;
    return s;
  }

  /**
   * Saldo seharusnya (Bagian 10.2) sejak rekonsiliasi terakhir atau saldo awal.
   * Aset: saldo + in − out. Utang: tagihan + belanja(out) − pembayaran/refund(in).
   */
  function expectedBalance(account, txs) {
    var base = account.last_reconciled_at ? account.last_reconciled_balance : account.opening_balance;
    var since = account.last_reconciled_at || account.opening_date || null;
    var sinceMs = since ? U().ms(since) : -Infinity;
    var bal = U().toInt(base, 0);
    txs.forEach(function (t) {
      if (t.account_id !== account.id || !countable(t)) return;
      if (U().ms(t.occurred_at) < sinceMs) return;
      var sign = t.direction === 'in' ? 1 : -1;
      if (account.is_liability) sign = -sign;
      bal += sign * t.amount;
    });
    return bal;
  }

  /**
   * One event announced by two apps of the same account (e.g. myBCA + mBCA both send BCA's
   * "Financial Diary"). Returns the transaction_id the candidate belongs to, or null.
   * Match: same account, direction and amount, from a DIFFERENT app, within windowMs, and the
   * transaction has no notification from the candidate's app yet (so two real same-amount
   * payments from one app stay two transactions).
   * cand: { source_app, account_id, direction, amount, received_at }
   * raws: recent RawNotifications rows (parse_result_json as object).
   */
  function findCrossAppMatch(cand, raws, windowMs) {
    if (!cand || !cand.account_id || !cand.amount) return null;
    var lower = function (s) { return String(s || '').toLowerCase(); };
    var app = lower(cand.source_app);
    var at = U().ms(cand.received_at);
    var appsByTx = {};
    raws.forEach(function (r) {
      if (!r.transaction_id) return;
      (appsByTx[r.transaction_id] = appsByTx[r.transaction_id] || {})[lower(r.source_app)] = true;
    });
    var best = null, bestGap = Infinity;
    raws.forEach(function (r) {
      var p = r.parse_result_json;
      if (r.parse_status !== 'parsed' || !r.transaction_id || !p || typeof p !== 'object') return;
      if (lower(r.source_app) === app || appsByTx[r.transaction_id][app]) return;
      if (p.account_id !== cand.account_id || p.direction !== cand.direction || p.amount !== cand.amount) return;
      var gap = Math.abs(U().ms(r.received_at) - at);
      if (gap <= windowMs && gap < bestGap) { best = r.transaction_id; bestGap = gap; }
    });
    return best;
  }

  return {
    build: build, summary: summary, expectedBalance: expectedBalance, countable: countable,
    outValue: outValue, inValue: inValue, findCrossAppMatch: findCrossAppMatch
  };
})();

// ===== core/util.js =====
/**
 * Diana — utilitas murni: waktu Asia/Jakarta, nominal, normalisasi teks.
 * Semua nominal = integer rupiah.
 */
var DianaUtil = (function () {
  var TZ_OFFSET_MS = 7 * 3600 * 1000;

  function pad(n, w) {
    var s = String(n);
    while (s.length < (w || 2)) s = '0' + s;
    return s;
  }

  /** Date -> "YYYY-MM-DDTHH:mm:ss+07:00" */
  function toIso(date) {
    var t = new Date(date.getTime() + TZ_OFFSET_MS);
    return t.toISOString().slice(0, 19) + '+07:00';
  }

  function nowIso() {
    return toIso(new Date());
  }

  /** Terima string ISO apa pun (dengan/tanpa offset). Tanpa offset dianggap WIB. Hasil ISO +07:00 atau null. */
  function normalizeIso(value) {
    if (value === null || value === undefined || value === '') return null;
    if (Object.prototype.toString.call(value) === '[object Date]') {
      return isNaN(value.getTime()) ? null : toIso(value);
    }
    var s = String(value).trim();
    if (!s) return null;
    // "2026-12-20 09:15" -> "2026-12-20T09:15"
    s = s.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})/, '$1T$2');
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T00:00:00';
    if (/^\d{4}-\d{2}-\d{2}T\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s += '+07:00';
    var d = new Date(s);
    if (isNaN(d.getTime())) return null;
    return toIso(d);
  }

  function ms(iso) {
    return new Date(iso).getTime();
  }

  /** Komponen tanggal di WIB. dow: 0=Minggu */
  function jktParts(isoOrDate) {
    var d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
    var t = new Date(d.getTime() + TZ_OFFSET_MS);
    return {
      y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(),
      h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds(), dow: t.getUTCDay()
    };
  }

  /** ISO WIB dari komponen (bulan 1-12, boleh overflow; ditangani Date.UTC) */
  function jktIso(y, m, d, h, mi, s) {
    var utc = Date.UTC(y, m - 1, d, h || 0, mi || 0, s || 0) - TZ_OFFSET_MS;
    return toIso(new Date(utc));
  }

  function startOfDayIso(iso) {
    var p = jktParts(iso);
    return jktIso(p.y, p.m, p.d);
  }

  /** Senin 00:00 WIB dari minggu berjalan */
  function startOfWeekIso(iso) {
    var p = jktParts(iso);
    var back = (p.dow + 6) % 7;
    return jktIso(p.y, p.m, p.d - back);
  }

  /**
   * Nominal dari teks ketikan: "25000", "25.000", "2rb", "100k", "1,5jt", "1.5 jt", "Rp 25.000,00".
   * Hasil integer > 0 atau null.
   */
  function parseAmountText(text) {
    if (text === null || text === undefined) return null;
    var s = String(text).toLowerCase().replace(/\s+/g, '').replace(/^rp\.?/, '').replace(/^idr/, '');
    var m = s.match(/^(\d+(?:[.,]\d+)*)(rb|ribu|k|jt|juta|m|mio)?$/);
    if (!m) return null;
    var num = m[1];
    var suffix = m[2];
    var value;
    if (suffix) {
      var mult = (suffix === 'jt' || suffix === 'juta' || suffix === 'm' || suffix === 'mio') ? 1000000 : 1000;
      // "1.500rb" (ribuan) vs "1,5jt" (desimal)
      if (/^\d{1,3}([.,]\d{3})+$/.test(num)) value = parseInt(num.replace(/[.,]/g, ''), 10) * mult;
      else value = Math.round(parseFloat(num.replace(',', '.')) * mult);
    } else {
      // ",00" di akhir = sen (dibuang). "1.250" = ribuan (tetap).
      if (/^\d{1,3}(\.\d{3})+,\d{2}$/.test(num) || /^\d+,\d{2}$/.test(num)) num = num.replace(/,\d{2}$/, '');
      value = parseInt(num.replace(/[.,]/g, ''), 10);
    }
    if (!isFinite(value) || value <= 0) return null;
    return value;
  }

  var MERCHANT_PREFIXES = ['QRIS', 'PT', 'CV', 'TOKO'];

  /** Huruf besar, tanpa tanda baca & spasi ganda, tanpa awalan umum (QRIS, PT, CV, TOKO). */
  function normalizeMerchant(text) {
    if (!text) return '';
    var s = String(text).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    var changed = true;
    while (changed && s) {
      changed = false;
      for (var i = 0; i < MERCHANT_PREFIXES.length; i++) {
        var p = MERCHANT_PREFIXES[i] + ' ';
        if (s.indexOf(p) === 0) { s = s.slice(p.length).trim(); changed = true; }
      }
    }
    return s;
  }

  function splitList(text) {
    if (!text) return [];
    return String(text).split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x; });
  }

  function toInt(v, def) {
    var n = parseInt(v, 10);
    return isFinite(n) ? n : (def === undefined ? 0 : def);
  }

  function formatRp(n) {
    var neg = n < 0;
    var s = String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + 'Rp' + s;
  }

  /** Rp1.2M / Rp800K / Rp25,000 (English UI) */
  function formatRpShort(n) {
    var a = Math.abs(n);
    var neg = n < 0 ? '-' : '';
    if (a >= 1000000) return neg + 'Rp' + trimDec(a / 1000000) + 'M';
    if (a >= 100000) return neg + 'Rp' + Math.round(a / 1000) + 'K';
    return formatRp(n);
  }
  function trimDec(x) {
    var r = Math.round(x * 100) / 100;
    var s = String(r);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }

  return {
    pad: pad, toIso: toIso, nowIso: nowIso, normalizeIso: normalizeIso, ms: ms,
    jktParts: jktParts, jktIso: jktIso, startOfDayIso: startOfDayIso, startOfWeekIso: startOfWeekIso,
    parseAmountText: parseAmountText, normalizeMerchant: normalizeMerchant, splitList: splitList,
    toInt: toInt, formatRp: formatRp, formatRpShort: formatRpShort
  };
})();

// ===== api.gs =====
/**
 * Diana — read actions, manual input, raw inbox, parser lab, accounts & settings.
 * Capture is in capture.gs, transaction edits in txedit.gs. Business logic lives in core/*.js (pure).
 */
var Api = (function () {
  // call-time wrappers: Apps Script loads files in any order, so no module-level references to other files
  function text(v) { return Svc.text(v); }
  function categoriesById() { return Svc.categoriesById(); }
  function catCtx(s) { return Svc.catCtx(s); }
  function slimTx(t) { return Svc.slimTx(t); }

  function ping() {
    return { data: { version: DIANA_VERSION, parser: DianaParse.VERSION, setup: !!PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') } };
  }

  // ---------------------------------------------------------------- bootstrap
  function bootstrap(d) {
    if (!d || !d.fresh) {
      var cached = Repo.readCacheGet();
      if (cached) return { data: cached };
    }
    var settings = Repo.settings();
    var now = DianaUtil.nowIso();
    var period = Svc.currentPeriod(now);

    var txs = Repo.all('Transactions').filter(function (t) { return t.status !== 'void'; });
    var accounts = Repo.all('Accounts').map(function (a) {
      return {
        id: a.id, name: a.name, type: a.type, is_liability: a.is_liability, family: a.family,
        source_apps: a.source_apps, opening_balance: a.opening_balance, opening_date: a.opening_date,
        last_reconciled_at: a.last_reconciled_at, active: a.active !== false, recon_status: DianaRecon.status(a, now),
        balance: DianaTx.expectedBalance(a, txs)
      };
    });
    var categories = Repo.all('Categories').filter(function (c) { return c.active !== false; })
      .sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
      .map(function (c) { return { id: c.id, name: c.name, kind: c.kind, icon: c.icon, order: c.order }; });

    var usage = {};
    txs.forEach(function (t) { usage[t.category_id] = (usage[t.category_id] || 0) + 1; });

    var sevenDaysAgo = Date.now() - 7 * 86400000;
    var raws = Repo.all('RawNotifications');
    var rawFailed = raws.filter(function (r) { return r.parse_status === 'failed' && DianaUtil.ms(r.received_at) >= sevenDaysAgo; }).length;

    var sorted = txs.slice().sort(function (a, b) { return DianaUtil.ms(b.occurred_at) - DianaUtil.ms(a.occurred_at); });

    // fixed categories (instalments, family, bills …) are set aside, not part of "Left to spend";
    // the part of their budget not used yet is money already promised (savings and planned payments are counted as plans)
    var budgets = Plan.homeBudgets(period.id);
    var fixedCats = DianaUtil.splitList(settings.fixed_categories || '');
    var plans = Plans.view(now, txs);
    var planCats = {};
    plans.payments.forEach(function (p) { planCats[p.category_id] = true; });
    var fixedLeft = budgets.filter(function (r) { return fixedCats.indexOf(r.category_id) >= 0 && r.category_id !== 'tabungan' && !planCats[r.category_id]; });

    var data = {
      now: now,
      version: DIANA_VERSION,
      period: period,
      summary: DianaTx.summary(txs, period, now),
      accounts: accounts,
      categories: categories,
      category_usage: usage,
      recent: sorted.slice(0, 30).map(slimTx),
      quick: quickTemplates(sorted, now),
      counts: { raw_failed_7d: rawFailed, raw_total: raws.length },
      budgets: budgets,
      fixed_categories: fixedCats,
      plans: plans,
      // cash view next to the budget: what is really left after card debt, bills, plans and savings before payday
      safe: DianaSafe.compute({
        accounts: accounts, period: period, now: now, settings: settings, billPaylater: Svc.billPaylaterIds(), txs: txs,
        subscriptions: DianaInsights.subscriptions(txs, now, settings, categoriesById()),
        payments: plans.payments, goals: plans.goals, fixed: fixedLeft
      }),
      previous_period_id: DianaPeriod.previousOf(Repo.all('Periods'), period, settings).id,
      settings: settings,
      setup_completed: !!settings.setup_completed_at
    };
    Repo.readCachePut(data);
    return { data: data };
  }

  /** 07:00 "Diana Pagi" automation: Home's numbers as an iPhone notification (read only). */
  function morning() {
    return { data: {}, notify: DianaSafe.morning(bootstrap({}).data) };
  }

  /** 5 kombinasi input manual/Telegram terbanyak (90 hari) untuk template cepat */
  function quickTemplates(sortedTxs, now) {
    var since = DianaUtil.ms(now) - 90 * 86400000;
    var counts = {};
    sortedTxs.forEach(function (t) {
      if (t.source !== 'manual' && t.source !== 'telegram') return;
      if (DianaUtil.ms(t.occurred_at) < since) return;
      var k = [t.direction, t.category_id, t.amount, t.merchant_raw, t.account_id].join('|');
      if (!counts[k]) counts[k] = { n: 0, direction: t.direction, category_id: t.category_id, amount: t.amount, merchant_raw: t.merchant_raw, account_id: t.account_id };
      counts[k].n++;
    });
    return Object.keys(counts).map(function (k) { return counts[k]; })
      .filter(function (c) { return c.n >= 2; })
      .sort(function (a, b) { return b.n - a.n; }).slice(0, 5);
  }

  // ---------------------------------------------------------------- transaksi
  function txList(d) {
    var q = String(d.q || '').toUpperCase().trim();
    var fromMs = d.from ? DianaUtil.ms(DianaUtil.normalizeIso(d.from)) : null;
    var toMs = d.to ? DianaUtil.ms(DianaUtil.normalizeIso(d.to)) : null;
    var items = Repo.all('Transactions').filter(function (t) {
      if (d.status) { if (t.status !== d.status) return false; } else if (t.status === 'void') return false;
      if (d.period_id && t.period_id !== d.period_id) return false;
      if (d.account_id && t.account_id !== d.account_id) return false;
      if (d.category_id && t.category_id !== d.category_id) return false;
      if (d.type && t.type !== d.type) return false;
      var at = DianaUtil.ms(t.occurred_at);
      if (fromMs !== null && at < fromMs) return false;
      if (toMs !== null && at > toMs) return false;
      if (q && ((t.merchant_raw || '') + ' ' + (t.note || '') + ' ' + (t.merchant_norm || '')).toUpperCase().indexOf(q) < 0) return false;
      return true;
    }).sort(function (a, b) { return DianaUtil.ms(b.occurred_at) - DianaUtil.ms(a.occurred_at); });
    var limit = Math.min(500, DianaUtil.toInt(d.limit, 100));
    var offset = Math.max(0, DianaUtil.toInt(d.offset, 0));
    return { data: { total: items.length, items: items.slice(offset, offset + limit).map(slimTx) } };
  }

  /** Input manual (PWA) atau Telegram */
  function txCreate(d, source) {
    // an entry saved offline is re-sent until the app sees the answer: the same client_ref is saved once
    var ref = text(d.client_ref).trim().slice(0, 64);
    if (ref) {
      var seen = Repo.findBy('Transactions', 'client_ref', ref);
      if (seen) return { data: slimTx(seen), notify: null };
    }
    var settings = Repo.settings();
    var amount = typeof d.amount === 'number' ? d.amount : DianaUtil.parseAmountText(d.amount);
    if (!amount || Math.round(amount) !== amount || amount <= 0) throw Repo.userError('invalid_amount');
    var direction = d.direction === 'in' ? 'in' : 'out';
    var accountId = d.account_id || 'cash';
    if (!Repo.findBy('Accounts', 'id', accountId)) throw Repo.userError('invalid_account');

    var cats = categoriesById();
    var cat;
    if (d.category_id) {
      if (!cats[d.category_id]) throw Repo.userError('invalid_category');
      cat = { category_id: d.category_id, category_source: 'user', confidence: 1 };
    } else {
      cat = DianaCategorize.categorize({
        type: direction === 'in' ? 'income' : 'expense', direction: direction, amount: amount,
        occurred_at: d.occurred_at || DianaUtil.nowIso(), liability: !!Repo.findBy('Accounts', 'id', accountId).is_liability,
        merchant_norm: DianaUtil.normalizeMerchant(d.merchant || ''), text: d.merchant || ''
      }, catCtx(settings));
    }
    var c = cats[cat.category_id];
    var type = direction === 'in' ? (cat.category_id === 'cashback' ? 'cashback' : 'income') : 'expense';
    if (c && c.kind === 'system') type = cat.category_id === 'penyesuaian' ? 'adjustment' : 'transfer_internal';

    var now = DianaUtil.nowIso();
    var tx = DianaTx.build({
      id: Repo.newId('tx'), now: now, occurred_at: d.occurred_at || now,
      account_id: accountId, direction: direction, type: type, amount: amount,
      merchant_raw: text(d.merchant).trim().slice(0, 80), category_id: cat.category_id,
      category_source: cat.category_source, confidence: cat.confidence,
      source: source, note: text(d.note).trim().slice(0, 300)
    }, settings);
    if (ref) tx.client_ref = ref;
    Svc.insertTx(tx, source === 'telegram' ? 'telegram' : 'user');
    return { data: slimTx(tx), notify: Svc.budgetCheckTxs([tx], source === 'telegram' ? 'notify' : 'app') };
  }

  // ---------------------------------------------------------------- raw inbox
  function rawList(d) {
    var items = Repo.all('RawNotifications').filter(function (r) {
      if (d.status && r.parse_status !== d.status) return false;
      if (d.source_app && r.source_app !== d.source_app) return false;
      return true;
    }).sort(function (a, b) { return DianaUtil.ms(b.received_at) - DianaUtil.ms(a.received_at); });
    var limit = Math.min(500, DianaUtil.toInt(d.limit, 100));
    var offset = Math.max(0, DianaUtil.toInt(d.offset, 0));
    var statusCounts = {};
    Repo.all('RawNotifications').forEach(function (r) { statusCounts[r.parse_status] = (statusCounts[r.parse_status] || 0) + 1; });
    return {
      data: {
        total: items.length, counts: statusCounts,
        items: items.slice(offset, offset + limit).map(function (r) { return Svc.slimRaw(r); })
      }
    };
  }

  function parserTest(d) {
    var settings = Repo.settings();
    var input = { source_app: text(d.source_app), title: text(d.title), subtitle: text(d.subtitle), body: text(d.body) };
    var result = DianaParse.parse(input, Svc.parseCtx(settings));
    var category = null;
    if (result.kind === 'transaction') {
      category = Svc.categorizeParse(result, input, settings);
    }
    return { data: { result: result, category: category } };
  }

  // ---------------------------------------------------------------- akun & settings
  var ACCOUNT_TYPES = ['bank', 'ewallet', 'credit_card', 'paylater', 'cash'];

  function accountUpsert(d) {
    var list = Array.isArray(d.accounts) ? d.accounts : [d];
    var out = [];
    list.forEach(function (a) {
      if (!a || !a.id) throw Repo.userError('account_id_required');
      var patch = {};
      if (a.opening_balance !== undefined) {
        var b = typeof a.opening_balance === 'number' ? a.opening_balance : DianaUtil.toInt(String(a.opening_balance).replace(/[^\d-]/g, ''), NaN);
        if (!isFinite(b) || Math.round(b) !== b) throw Repo.userError('invalid_balance');
        patch.opening_balance = b;
        patch.opening_date = DianaUtil.normalizeIso(a.opening_date) || DianaUtil.nowIso();
      }
      ['name', 'source_apps', 'family'].forEach(function (k) { if (a[k] !== undefined) patch[k] = text(a[k]).trim(); });
      if (a.active !== undefined) patch.active = !!a.active;
      var existing = Repo.findBy('Accounts', 'id', a.id);
      var after;
      if (existing) {
        after = Repo.update('Accounts', a.id, patch);
        Repo.audit('user', 'account', a.id, 'update', existing, after);
      } else {
        if (!a.name || ACCOUNT_TYPES.indexOf(a.type) < 0) throw Repo.userError('invalid_account');
        after = {
          id: String(a.id).toLowerCase().replace(/[^a-z0-9_]/g, ''), name: text(a.name), type: a.type,
          is_liability: a.type === 'credit_card' || a.type === 'paylater', family: text(a.family || a.id).toUpperCase(),
          source_apps: text(a.source_apps || ''), opening_balance: patch.opening_balance || 0,
          opening_date: patch.opening_date || DianaUtil.nowIso(), last_reconciled_at: '', last_reconciled_balance: null, active: true
        };
        Repo.insert('Accounts', after);
        Repo.audit('user', 'account', after.id, 'create', null, after);
      }
      out.push(Repo.strip(after));
    });
    return { data: out };
  }

  var EXTRA_SETTING_KEYS = ['setup_completed_at'];

  function settingsUpdate(d) {
    var values = d.values || {};
    var allowed = Object.keys(DianaSchema.seed.settings).concat(EXTRA_SETTING_KEYS);
    var before = Repo.settings();
    Object.keys(values).forEach(function (k) {
      if (allowed.indexOf(k) < 0) throw Repo.userError('unknown_setting:' + k);
      Repo.setSetting(k, text(values[k]).trim());
    });
    var after = Repo.settings();
    Repo.audit('user', 'settings', 'settings', 'update', pick(before, Object.keys(values)), pick(after, Object.keys(values)));
    return { data: after };
  }

  function pick(o, keys) { var r = {}; keys.forEach(function (k) { r[k] = o[k]; }); return r; }

  return {
    ping: ping, capture: function (d) { return Capture.capture(d); }, captureQueued: function (d) { return Capture.captureQueued(d); }, bootstrap: bootstrap, morning: morning, txList: txList, txCreate: txCreate,
    rawList: rawList, parserTest: parserTest, accountUpsert: accountUpsert, settingsUpdate: settingsUpdate,
    slimTx: slimTx, categoriesById: categoriesById
  };
})();

// ===== capture.gs =====
/**
 * Diana — capture pipeline (PRD 8). Runs under the script lock.
 *   8.1 hash duplicate -> parse (templates, then generic) -> ignored / failed
 *   8.3 context apps enrich an account tx (or wait 10 min, then become an "unknown account" tx)
 *   8.5 pending -> confirmed / void
 *   8.4 dedupe (merge or possible_duplicate)
 *   8.6 internal transfer pairing, top-up fee notices
 * Decisions are pure functions in core/match.js; this file only applies them with Repo.
 */
var Capture = (function () {
  var HASH_WINDOW_MS = 10 * 60 * 1000;
  var CONTEXT_WAIT_MS = 10 * 60 * 1000;
  var RECENT = 300;

  function env() {
    var s = Repo.settings();
    var n = function (k, d) { return DianaUtil.toInt(s[k], d); };
    return {
      settings: s, now: DianaUtil.nowIso(),
      dedupeMs: n('dedupe_window_sec', 180) * 1000,
      pairMs: n('transfer_pair_window_sec', 600) * 1000,
      contextMs: n('context_match_window_sec', 300) * 1000,
      pendingMs: n('pending_timeout_min', 30) * 60000
    };
  }

  function recentRaws(exceptId) {
    return Repo.tail('RawNotifications', RECENT).filter(function (r) { return r.id !== exceptId && r.parse_status !== 'queued'; });
  }
  function recentTxs() { return Repo.tail('Transactions', RECENT); }

  function newRaw(d) {
    var input = { source_app: Svc.text(d.source_app).trim(), title: Svc.text(d.title), subtitle: Svc.text(d.subtitle), body: Svc.text(d.body) };
    if (!input.source_app) throw Repo.userError('source_app_required');
    return {
      id: Repo.newId('raw'), received_at: DianaUtil.normalizeIso(d.received_at) || DianaUtil.nowIso(),
      source_app: input.source_app, title: input.title, subtitle: input.subtitle, body: input.body,
      body_hash: Repo.sha256Hex(input.source_app + '\n' + input.title + '\n' + input.body),
      parse_status: '', parse_result_json: '', transaction_id: '', parser_version: DianaParse.VERSION
    };
  }

  function capture(d) {
    var raw = newRaw(d);
    var E = env();
    processQueued(E);
    sweep(E);
    var notify = processRaw(raw, E);
    Repo.insert('RawNotifications', raw);
    // 8.8 / 9.3: a budget alert outranks everything else in the single notify text
    var tx = raw.transaction_id ? Repo.findBy('Transactions', 'id', raw.transaction_id) : null;
    // an uncertain tx (needs review) may still become a top-up/transfer seconds later (e.g. myBCA "You spent"
    // before GoPay's "Top up … udah masuk"), so its alert waits for the app banner / digest instead of the iPhone
    var sure = tx && tx.status !== 'needs_review' && tx.status !== 'possible_duplicate';
    var alert = Svc.budgetCheckTxs([tx, { period_id: Svc.periodFor(E.now).id }], sure ? 'notify' : 'app');
    if (alert && sure) notify = alert;
    return { data: { raw_id: raw.id, parse_status: raw.parse_status, transaction_id: raw.transaction_id || null }, notify: notify };
  }

  /** Lock busy: never lose a notification. Store it as 'queued'; the next capture processes it. */
  function captureQueued(d) {
    var raw = newRaw(d);
    raw.parse_status = 'queued';
    Repo.insert('RawNotifications', raw);
    return { data: { raw_id: raw.id, parse_status: 'queued', transaction_id: null }, notify: null };
  }

  function rowToRaw(r) {
    return {
      id: r.id, received_at: DianaUtil.normalizeIso(r.received_at) || DianaUtil.nowIso(), source_app: r.source_app,
      title: r.title, subtitle: r.subtitle, body: r.body, body_hash: r.body_hash,
      parse_status: '', parse_result_json: '', transaction_id: '', parser_version: DianaParse.VERSION
    };
  }

  function saveProcessed(raw) {
    Repo.update('RawNotifications', raw.id, {
      parse_status: raw.parse_status, parse_result_json: raw.parse_result_json,
      transaction_id: raw.transaction_id, parser_version: raw.parser_version
    });
  }

  function processQueued(E) {
    Repo.tail('RawNotifications', RECENT).filter(function (r) { return r.parse_status === 'queued'; }).forEach(function (r) {
      var raw = rowToRaw(r);
      processRaw(raw, E);
      saveProcessed(raw);
    });
  }

  /** Re-run a stored raw that has no transaction (after a template change). Returns the new status. */
  function reparse(rawRow, E) {
    if (rawRow.transaction_id) return rawRow.parse_status;
    var raw = rowToRaw(rawRow);
    processRaw(raw, E || env(), { skipHash: true });
    saveProcessed(raw);
    return raw.parse_status;
  }

  /** Time-based steps (run on capture and on review.list): pending timeout, contexts that never matched. */
  function sweep(E) {
    E = E || env();
    DianaMatch.expiredPending(recentTxs(), E.now, E.pendingMs).forEach(function (t) {
      Svc.updateTx(t.id, { status: 'needs_review' }, 'system', 'pending_timeout');
    });
    DianaMatch.expiredContexts(recentRaws(null), E.now, CONTEXT_WAIT_MS).forEach(function (r) {
      var p = r.parse_result_json;
      if (p.status === 'failed') return;
      var info = p.context || DianaMatch.contextInfo(r.source_app, '');
      var cat = contextCategory(info, [r.title, r.subtitle, r.body].join(' '), E);
      var tx = DianaTx.build({
        id: Repo.newId('tx'), now: E.now, occurred_at: r.received_at, account_id: 'unknown', direction: 'out',
        type: 'expense', amount: p.amount, merchant_raw: info.merchant || info.service,
        category_id: cat.category_id, category_source: cat.category_source, confidence: cat.confidence,
        status: 'needs_review', source: 'notification', raw_ids: r.id, note: info.service
      }, E.settings);
      Svc.insertTx(tx, 'system');
      Repo.update('RawNotifications', r.id, { transaction_id: tx.id });
    });
  }

  /** Parse a raw, create/link the transaction, fill raw.parse_status etc. Returns the notify text or null. */
  function processRaw(raw, E, opts) {
    opts = opts || {};
    var input = { source_app: raw.source_app, title: raw.title, subtitle: raw.subtitle, body: raw.body };
    var raws = recentRaws(raw.id);

    // 8.1.1 the Shortcut fired twice
    var recvMs = DianaUtil.ms(raw.received_at);
    if (!opts.skipHash && raws.some(function (r) {
      return r.body_hash === raw.body_hash && r.parse_status !== 'duplicate' && Math.abs(DianaUtil.ms(r.received_at) - recvMs) <= HASH_WINDOW_MS;
    })) {
      raw.parse_status = 'duplicate';
      return null;
    }

    var result = DianaParse.parse(input, Svc.parseCtx(E.settings));
    raw.parse_result_json = result;
    raw.parser_version = result.parser_version;

    if (result.kind === 'ignored') { raw.parse_status = 'ignored'; return null; }
    if (result.kind === 'failed') {
      raw.parse_status = 'failed';
      return result.reason === 'unknown_app'
        ? '⚠️ App "' + input.source_app + '" is not linked to any Diana account. Check the Raw Inbox.'
        : '⚠️ Couldn\'t read a notification from ' + input.source_app + '. Check the Raw Inbox.';
    }
    if (result.kind === 'context') return handleContext(raw, result, input, E);

    var txs = recentTxs();
    var cand = {
      source_app: input.source_app, account_id: result.account_id, direction: result.direction, amount: result.amount,
      merchant_raw: result.merchant_raw, received_at: raw.received_at, body_norm: DianaMatch.normBody(raw)
    };

    // 8.5 failed: cancel the matching pending/confirmed tx
    if (result.status === 'failed') {
      raw.parse_status = 'parsed';
      var target = DianaMatch.failedTarget(cand, txs, E.pendingMs);
      if (target) { cancel(target, raw.id, E); raw.transaction_id = target.id; result.cancelled = target.id; }
      return null;
    }
    // 8.5 success settles a pending tx
    if (result.status === 'success') {
      var pend = DianaMatch.pendingFor(cand, txs, E.pendingMs);
      if (pend) {
        var cat = Svc.categorizeParse(result, input, E.settings, pend.occurred_at);
        Svc.updateTx(pend.id, {
          status: Svc.statusFor(cat.confidence), category_id: cat.category_id, category_source: cat.category_source,
          confidence: cat.confidence, raw_ids: Svc.appendRaw(pend, raw.id)
        }, 'system', 'confirm_pending');
        raw.parse_status = 'parsed';
        raw.transaction_id = pend.id;
        result.confirmed_pending = pend.id;
        return null;
      }
    }

    // 8.4 dedupe
    var dd = DianaMatch.dedupe(cand, raws, E.dedupeMs);
    if (dd && dd.action === 'merge') {
      var existing = Repo.findBy('Transactions', 'id', dd.tx_id);
      if (existing) Svc.updateTx(dd.tx_id, { raw_ids: Svc.appendRaw(existing, raw.id) }, 'system', 'link_raw');
      raw.parse_status = 'duplicate';
      raw.transaction_id = dd.tx_id;
      result.duplicate_of = dd.tx_id;
      return null;
    }

    var tx = Svc.buildFromParse(result, input, raw.id, raw.received_at, E.now, E.settings);
    if (dd && dd.action === 'possible_duplicate') { tx.status = 'possible_duplicate'; tx.linked_id = dd.tx_id; }
    Svc.insertTx(tx, 'system');
    raw.parse_status = 'parsed';
    raw.transaction_id = tx.id;
    if (tx.category_source === 'merchant_rule') bumpRule(tx.merchant_norm, E.now);
    afterInsert(tx, raw, result, raws, E);

    if (String(E.settings.notify_confirm) === 'true') {
      var t = Repo.findBy('Transactions', 'id', tx.id) || tx;
      var c = Svc.categoriesById()[t.category_id];
      return '✓ ' + DianaUtil.formatRp(t.amount) + (t.merchant_raw ? ' · ' + t.merchant_raw : '') + ' · ' + (c ? c.name : t.category_id);
    }
    return null;
  }

  function bumpRule(norm, now) {
    var r = Repo.findBy('MerchantRules', 'merchant_norm', norm);
    if (r) Repo.update('MerchantRules', norm, { hits: (r.hits || 0) + 1, last_used_at: now }, 'merchant_norm');
  }

  /** 8.5: void (or a reversal when confirmed more than 24 h ago). */
  function cancel(target, rawId, E) {
    var age = DianaUtil.ms(E.now) - DianaUtil.ms(target.occurred_at);
    if (target.status === 'pending' || age <= 86400000) {
      Svc.updateTx(target.id, { status: 'void', raw_ids: Svc.appendRaw(target, rawId) }, 'system', 'void_failed');
      return;
    }
    Svc.insertTx(DianaTx.build({
      id: Repo.newId('tx'), now: E.now, occurred_at: E.now, account_id: target.account_id,
      direction: target.direction === 'out' ? 'in' : 'out', type: target.type === 'expense' ? 'refund' : 'adjustment',
      amount: target.amount, merchant_raw: target.merchant_raw, category_id: target.type === 'expense' ? target.category_id : 'penyesuaian',
      category_source: 'default', confidence: 1, status: 'confirmed', source: 'notification', raw_ids: rawId,
      linked_id: target.id, note: 'Reversal: transaction failed'
    }, E.settings), 'system');
  }

  /** After a new account tx: top-up fee notices, transfer pairing, waiting context notices. */
  function afterInsert(tx, raw, result, raws, E) {
    var accounts = Svc.activeAccounts();
    var txs = recentTxs();
    var acc = accounts.filter(function (a) { return a.id === tx.account_id; })[0];

    if (tx.type === 'fee' && result.topup_from) {
      var src = DianaMatch.topupSource(tx, result.topup_from, txs, accounts, E.pairMs);
      if (src) { Svc.makeTopup(src, tx.account_id, { feeTx: tx, rawId: raw.id }); return; }
    } else if (acc && acc.type === 'bank' && tx.direction === 'out') {
      var feeRows = [];
      raws.forEach(function (r) {
        var p = r.parse_result_json;
        if (!p || typeof p !== 'object' || !p.topup_from || !r.transaction_id) return;
        var f = Repo.findBy('Transactions', 'id', r.transaction_id);
        if (f && f.type === 'fee') feeRows.push({ tx: f, topup_from: p.topup_from, raw_id: r.id });
      });
      var fee = DianaMatch.topupFeeFor(tx, acc.family, feeRows, E.pairMs);
      if (fee) {
        var feeRaw = feeRows.filter(function (x) { return x.tx.id === fee.id; })[0];
        Svc.makeTopup(tx, fee.account_id, { feeTx: fee, rawId: feeRaw ? feeRaw.raw_id : '' });
        return;
      }
    }

    var pair = DianaMatch.transferPair(tx, txs, E.pairMs);
    if (pair) {
      var bill = Svc.billPayment(tx.direction === 'out' ? tx : pair.tx, tx.direction === 'out' ? pair.tx : tx, 'system');
      if (bill) { raw.transaction_id = bill.id; return; }
      Svc.pairTransfer(tx, pair.tx, pair.fee, 'system');
      return;
    }
    // the bank text itself names the pay-later (e.g. "… Kredivo"): a bill even before / without Kredivo's notice
    if (tx.direction === 'out' && tx.type === 'transfer_internal' && !tx.linked_id && Svc.billFor(result.counterpart_hint)) {
      Svc.billPayment(tx, { id: tx.id, account_id: result.counterpart_hint, direction: 'in', raw_ids: '' }, 'system');
      return;
    }

    // paying the credit card from the bank: the card sends no notice of its own, so record the card side now
    var to = result.counterpart_hint && accounts.filter(function (a) { return a.id === result.counterpart_hint; })[0];
    if (to && to.type === 'credit_card' && tx.type === 'transfer_internal' && tx.direction === 'out' && !tx.linked_id) {
      Svc.makeTopup(tx, to.id, { rawId: raw.id, label: 'Card payment' });
      return;
    }

    var waiting = DianaMatch.waitingContextFor(tx, raws, E.contextMs);
    if (waiting) {
      applyContext(tx, waiting.parse_result_json.context || DianaMatch.contextInfo(waiting.source_app, ''), waiting.id,
        [waiting.title, waiting.subtitle, waiting.body].join(' '), E);
      Repo.update('RawNotifications', waiting.id, { transaction_id: tx.id });
    }
  }

  /** 8.3 */
  function handleContext(raw, result, input, E) {
    var full = Svc.fullText(input);
    var info = DianaMatch.contextInfo(input.source_app, full);
    result.context = info;
    raw.parse_status = 'context_only';
    if (result.status === 'failed') return null;
    var target = DianaMatch.contextTarget({ amount: result.amount, received_at: raw.received_at }, recentTxs(), E.contextMs);
    if (target) {
      applyContext(target, info, raw.id, full, E);
      raw.transaction_id = target.id;
    }
    return null;
  }

  /** Category from the context: service (GoFood -> Food & Drinks ...), else keywords on the context text. */
  function contextCategory(info, contextText, E) {
    if (info.category_id) return { category_id: info.category_id, category_source: 'context', confidence: 0.85 };
    var ctx = Svc.catCtx(E.settings);
    var k = DianaCategorize.matchKeyword((info.merchant + ' ' + contextText).toUpperCase(), ctx.keywordRules, ctx.expenseCategoryIds);
    if (k) return { category_id: k.category_id, category_source: 'context', confidence: 0.75 };
    return { category_id: 'lain', category_source: 'default', confidence: 0.2 };
  }

  function applyContext(tx, info, rawId, contextText, E) {
    var current = Repo.findBy('Transactions', 'id', tx.id) || tx;
    var patch = { raw_ids: Svc.appendRaw(current, rawId) };
    if (info.merchant) { patch.merchant_raw = info.merchant; patch.merchant_norm = DianaUtil.normalizeMerchant(info.merchant); }
    if (!current.note && info.service) patch.note = info.service;
    // MerchantRules and the user's own choice outrank the context layer (8.7)
    if (current.category_source !== 'user' && current.category_source !== 'merchant_rule') {
      var cat = contextCategory(info, contextText, E);
      if (cat.confidence > (current.confidence || 0) || current.category_id === 'lain') {
        patch.category_id = cat.category_id; patch.category_source = cat.category_source; patch.confidence = cat.confidence;
        if (current.status === 'needs_review' || current.status === 'confirmed') patch.status = Svc.statusFor(cat.confidence);
      }
    }
    return Svc.updateTx(current.id, patch, 'system', 'context');
  }

  return { capture: capture, captureQueued: captureQueued, processQueued: processQueued, reparse: reparse, sweep: sweep, env: env };
})();

// ===== insights.gs =====
/**
 * Diana — Phase 4: Insights screen (PRD 12) and CSV export. Pure logic in core/insights.js.
 */
var Insights = (function () {
  /** The period with id periodId, walking back from the current one (≤ 24 periods); else the current one. */
  function findPeriod(periodId, now) {
    var cur = Svc.currentPeriod(now);
    if (!periodId || periodId === cur.id) return { period: cur, isCurrent: true };
    var stored = Repo.all('Periods'), settings = Repo.settings(), p = cur;
    for (var i = 0; i < 24 && p.id !== periodId; i++) p = DianaPeriod.previousOf(stored, p, settings);
    return p.id === periodId ? { period: p, isCurrent: false } : { period: cur, isCurrent: true };
  }

  function budgetLimits(periodId) {
    var m = {};
    Svc.budgetsFor(periodId).forEach(function (b) { if (b.active !== false && String(b.active) !== 'false' && b.limit > 0) m[b.category_id] = b.limit; });
    return m;
  }

  function accountsWithBalance(txs) {
    return Repo.all('Accounts').map(function (a) {
      return { id: a.id, name: a.name, is_liability: a.is_liability, active: a.active !== false, balance: DianaTx.expectedBalance(a, txs) };
    });
  }

  /** Everything the Insights screen shows for one period. Also used by the digest. */
  function build(periodId, now) {
    now = now || DianaUtil.nowIso();
    var f = findPeriod(periodId, now);
    var txs = Repo.all('Transactions');
    var live = txs.filter(function (t) { return t.status !== 'void'; });
    var prev = DianaPeriod.previousOf(Repo.all('Periods'), f.period, Repo.settings());
    return DianaInsights.compute({
      txs: txs, charges: Repo.all('InstallmentCharges'), cats: Svc.categoriesById(), period: f.period, previous: prev,
      isCurrent: f.isCurrent, now: now, budgetLimits: budgetLimits(f.period.id), accounts: accountsWithBalance(live),
      installments: Recon.installmentRows(now), settings: Repo.settings()
    });
  }

  /** insights.get { period_id? } */
  function get(d) {
    var x = build(d && d.period_id);
    x.current_id = Svc.currentPeriod(DianaUtil.nowIso()).id;
    return { data: x };
  }

  // ---------------------------------------------------------------- CSV export
  var HEAD = ['Date', 'Time', 'Account', 'Direction', 'Type', 'Amount', 'Signed amount', 'Merchant', 'Category', 'Status', 'Note', 'Period', 'ID'];

  /** Quote a cell; text that a spreadsheet would run as a formula gets a leading apostrophe. */
  function cell(v, isText) {
    var s = v === null || v === undefined ? '' : String(v);
    if (isText && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** export.csv { from?: date, to?: date (inclusive), include_void? } — default: the current period. */
  function exportCsv(d) {
    d = d || {};
    var now = DianaUtil.nowIso();
    var cur = Svc.currentPeriod(now);
    var from = DianaUtil.normalizeIso(d.from) || cur.start_at;
    var toIso = DianaUtil.normalizeIso(d.to);
    var fromMs = DianaUtil.ms(DianaUtil.startOfDayIso(from));
    var toMs = toIso ? DianaUtil.ms(DianaUtil.startOfDayIso(toIso)) + 86400000 : DianaUtil.ms(now) + 1;
    if (!(toMs > fromMs)) throw Repo.userError('invalid_date');
    var cats = Svc.categoriesById();
    var accs = {};
    Repo.all('Accounts').forEach(function (a) { accs[a.id] = a.name; });
    var rows = Repo.all('Transactions').filter(function (t) {
      var at = DianaUtil.ms(t.occurred_at);
      return at >= fromMs && at < toMs && (d.include_void || t.status !== 'void');
    }).sort(function (a, b) { return DianaUtil.ms(a.occurred_at) - DianaUtil.ms(b.occurred_at); });
    var lines = [HEAD.join(',')];
    rows.forEach(function (t) {
      var p = DianaUtil.jktParts(t.occurred_at);
      var date = p.y + '-' + DianaUtil.pad(p.m) + '-' + DianaUtil.pad(p.d);
      var time = DianaUtil.pad(p.h) + ':' + DianaUtil.pad(p.mi);
      var c = cats[t.category_id];
      lines.push([
        cell(date), cell(time), cell(accs[t.account_id] || t.account_id, true), cell(t.direction), cell(t.type),
        cell(t.amount), cell(t.direction === 'in' ? t.amount : -t.amount), cell(t.merchant_raw, true),
        cell(c ? c.name : t.category_id, true), cell(t.status), cell(t.note, true), cell(t.period_id), cell(t.id)
      ].join(','));
    });
    var a = DianaUtil.jktParts(new Date(fromMs + 3600000)), b = DianaUtil.jktParts(new Date(toMs - 3600000));
    var name = 'diana-' + a.y + DianaUtil.pad(a.m) + DianaUtil.pad(a.d) + '-' + b.y + DianaUtil.pad(b.m) + DianaUtil.pad(b.d) + '.csv';
    return { data: { filename: name, rows: rows.length, csv: lines.join('\r\n') + '\r\n' } };
  }

  return { get: get, build: build, exportCsv: exportCsv };
})();

// ===== main.gs =====
/**
 * Diana — router Web App.
 * Semua request: POST, body JSON {key, action, data}. Content-Type text/plain (tanpa CORS preflight).
 * Response selalu {ok, data?, error?, notify?}.
 */
var DIANA_VERSION = '0.1.0';

function doGet() {
  // Tidak membocorkan apa pun.
  return json_({ ok: true, data: { name: 'Diana' } });
}

function doPost(e) {
  Repo.resetRequestCache();
  var body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'bad_request' });
  }
  if (!body || typeof body !== 'object') return json_({ ok: false, error: 'bad_request' });

  // Webhook Telegram (tanpa key; divalidasi di Telegram.handleUpdate)
  if (body.update_id !== undefined) return Telegram.handleUpdate(body, e);

  var apiKey = PropertiesService.getScriptProperties().getProperty('API_KEY');
  if (!apiKey || typeof body.key !== 'string' || !safeEqual_(body.key, apiKey)) {
    return json_({ ok: false, error: 'unauthorized' });
  }

  var action = String(body.action || '');
  var route = ROUTES_[action];
  if (!route) return json_({ ok: false, error: 'unknown_action' });

  try {
    var data = body.data;
    // iOS Shortcuts may send a Dictionary variable placed in a Text field as a JSON string.
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch (e2) { data = null; }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
    // the 21:00 "Diana Review Harian" automation reuses the Diana Capture shortcut (which holds the URL + key):
    // it sends {kind: "digest"} as the capture input
    if (action === 'capture' && data.kind === 'digest') { action = 'digest'; route = ROUTES_.digest; }
    if (action === 'capture' && data.kind === 'morning') { action = 'morning'; route = ROUTES_.morning; }
    // every request uses the table cache (writes verify each row before changing it); Refresh (fresh:true) bypasses it
    Repo.setTableCache(!data.fresh);
    var result = route.write ? withLock_(function () { return route.fn(data); }, route.onBusy && function () {
      Repo.logError(action, new Error('lock_busy: saved as queued'));
      return route.onBusy(data);
    }) : route.fn(data);
    if (route.write) Repo.readCacheBust();
    result = result || {};
    return json_({ ok: true, data: result.data === undefined ? null : result.data, notify: result.notify || null });
  } catch (err) {
    if (!err.userMessage) Repo.logError(action, err);
    return json_({ ok: false, error: err.userMessage || 'server_error' });
  }
}

var ROUTES_ = {
  'ping': { fn: function () { return Api.ping(); } },
  'capture': { write: true, fn: function (d) { return Api.capture(d); }, onBusy: function (d) { return Api.captureQueued(d); } },
  'bootstrap': { fn: function (d) { return Api.bootstrap(d); } },
  'tx.list': { fn: function (d) { return Api.txList(d); } },
  'tx.create': { write: true, fn: function (d) { return Api.txCreate(d, 'manual'); } },
  'tx.get': { fn: function (d) { return TxEdit.get(d); } },
  'tx.update': { write: true, fn: function (d) { return TxEdit.update(d); } },
  'tx.void': { write: true, fn: function (d) { return TxEdit.voidTx(d); } },
  'tx.split': { write: true, fn: function (d) { return TxEdit.split(d); } },
  'tx.merge': { write: true, fn: function (d) { return TxEdit.merge(d); } },
  'tx.unmerge': { write: true, fn: function (d) { return TxEdit.unmerge(d); } },
  'tx.link': { write: true, fn: function (d) { return TxEdit.link(d); } },
  'review.list': { fn: function () { return TxEdit.reviewList(); } },
  'review.sweep': { write: true, fn: function () { return TxEdit.reviewSweep(); } },
  'rule.list': { fn: function () { return TxEdit.ruleList(); } },
  'rule.upsert': { write: true, fn: function (d) { return TxEdit.ruleUpsert(d); } },
  'rule.delete': { write: true, fn: function (d) { return TxEdit.ruleDelete(d); } },
  'template.list': { fn: function () { return TxEdit.templateList(); } },
  'template.upsert': { write: true, fn: function (d) { return TxEdit.templateUpsert(d); } },
  'template.test': { fn: function (d) { return TxEdit.templateTest(d); } },
  'raw.reparse': { write: true, fn: function (d) { return TxEdit.rawReparse(d); } },
  'raw.ignore': { write: true, fn: function (d) { return TxEdit.rawIgnore(d); } },
  'raw.list': { fn: function (d) { return Api.rawList(d); } },
  'parser.test': { fn: function (d) { return Api.parserTest(d); } },
  'account.upsert': { write: true, fn: function (d) { return Api.accountUpsert(d); } },
  'budget.list': { fn: function (d) { return Plan.budgetList(d); } },
  'budget.set': { write: true, fn: function (d) { return Plan.budgetSet(d); } },
  'plan.list': { fn: function (d) { return Plans.list(d); } },
  'plan.save': { write: true, fn: function (d) { return Plans.save(d); } },
  'plan.remove': { write: true, fn: function (d) { return Plans.remove(d); } },
  'plan.saving': { write: true, fn: function (d) { return Plans.saving(d); } },
  'plan.pause': { write: true, fn: function (d) { return Plans.pause(d); } },
  'period.start': { write: true, fn: function (d) { return Plan.periodStart(d); } },
  'period.reset': { write: true, fn: function (d) { return Plan.periodReset(d); } },
  'health': { fn: function () { return Plan.health(); } },
  'digest': { write: true, fn: function () { return Plan.digest(); } },
  'morning': { fn: function () { return Api.morning(); } },
  'recon.list': { fn: function () { return Recon.list(); } },
  'recon.submit': { write: true, fn: function (d) { return Recon.submit(d); } },
  'installment.create': { write: true, fn: function (d) { return Recon.installmentCreate(d); } },
  'installment.cancel': { write: true, fn: function (d) { return Recon.installmentCancel(d); } },
  'insights.get': { fn: function (d) { return Insights.get(d); } },
  'export.csv': { fn: function (d) { return Insights.exportCsv(d); } },
  'statement.preview': { fn: function (d) { return Statement.preview(d); } },
  'statement.apply': { write: true, fn: function (d) { return Statement.apply(d); } },
  'settings.get': { fn: function () { return { data: Repo.settings() }; } },
  'settings.update': { write: true, fn: function (d) { return Api.settingsUpdate(d); } }
};

var LOCK_WAIT_MS_ = 10000; // PRD: 10 s (owner, 2026-12-22); capture falls back to `queued`

/** Run fn under the script lock. If the lock stays busy, run onBusy (if given) instead of failing. */
function withLock_(fn, onBusy) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS_)) {
    if (onBusy) return onBusy();
    throw Repo.userError('busy');
  }
  try { return fn(); } finally { lock.releaseLock(); }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ===== plan.gs =====
/**
 * Diana — Phase 2: budgets (9.2), period starts (9.1), alerts (9.3), capture health (11) and the digest.
 * Pure logic in core/period.js, core/budget.js, core/health.js.
 */
var Plan = (function () {
  function useFor(periodId) {
    return DianaBudget.usage(Repo.all('Transactions'), periodId, Repo.all('InstallmentCharges'));
  }

  /** Budget screen: current (or given) period, rows for every expense category, last period's usage. */
  function budgetList(d) {
    var now = DianaUtil.nowIso();
    var cur = Svc.currentPeriod(now);
    var stored = Repo.all('Periods');
    var settings = Repo.settings();
    var period = cur;
    if (d && d.period_id && d.period_id !== cur.id) {
      var p = cur;
      for (var i = 0; i < 24 && p.id !== d.period_id; i++) p = DianaPeriod.previousOf(stored, p, settings);
      if (p.id === d.period_id) period = p;
    }
    var use = useFor(period.id);
    var prev = DianaPeriod.previousOf(stored, period, settings);
    var prevUse = useFor(prev.id);
    var rows = DianaBudget.rows(use, Svc.budgetsFor(period.id), Repo.all('Categories')).map(function (r) {
      r.prev_used = prevUse.by_category[r.category_id] || 0;
      return r;
    });
    var limits = rows.reduce(function (s, r) { return s + (r.limit || 0); }, 0);
    var budgetedUsed = rows.reduce(function (s, r) { return s + (r.limit ? r.used : 0); }, 0);
    return { data: {
      period: period, previous: { id: prev.id, label: prev.label },
      current_id: cur.id, rows: rows, total_used: use.total, budgeted_used: budgetedUsed, total_limit: limits, uncategorised: use.uncategorised
    } };
  }

  /** Set (limit > 0) or clear (limit 0) a category budget, then re-check alerts for the current period. */
  function budgetSet(d) {
    var cat = d && d.category_id;
    var cats = Svc.categoriesById();
    if (!cat || !cats[cat] || cats[cat].kind !== 'expense') throw Repo.userError('bad_category');
    var limit = DianaUtil.toInt(d.limit, -1);
    if (limit < 0) throw Repo.userError('bad_amount');
    var before = Repo.findBy('Budgets', 'category_id', cat);
    var row = { category_id: cat, limit: limit, active: limit > 0, updated_at: DianaUtil.nowIso() };
    var after = before ? Repo.update('Budgets', cat, row, 'category_id') : Repo.insert('Budgets', row);
    Repo.audit('user', 'budget', cat, before ? 'update' : 'create', before, after);
    var cur = Svc.periodFor(DianaUtil.nowIso());
    return { data: row, notify: Svc.budgetCheck(cur.id, 'app') };
  }

  /** Manually start a new period at d.start_at (e.g. salary came outside the 20th–24th window). */
  function periodStart(d) {
    var iso = DianaUtil.normalizeIso(d && d.start_at);
    if (!iso) throw Repo.userError('bad_date');
    var p = DianaUtil.jktParts(iso);
    var row = { id: 'M' + p.y + '-' + (p.m < 10 ? '0' : '') + p.m + '-' + (p.d < 10 ? '0' : '') + p.d, start_at: iso, end_at: '', start_reason: 'manual', salary_tx_id: '' };
    Repo.insert('Periods', row);
    Repo.audit('user', 'period', row.id, 'manual_start', null, row);
    Svc.repartition(iso);
    return { data: Svc.currentPeriod(DianaUtil.nowIso()) };
  }

  /** Remove a stored (salary/manual) period start; the 25th fallback applies again. */
  function periodReset(d) {
    var rows = Repo.all('Periods').filter(function (r) { return r.start_at === DianaUtil.normalizeIso(d && d.start_at); });
    if (!rows.length) throw Repo.userError('not_found');
    rows.sort(function (a, b) { return b._row - a._row; }).forEach(function (r) {
      Repo.removeRow('Periods', r);
      Repo.audit('user', 'period', r.id, 'reset', r, null);
    });
    Svc.repartition(rows[0].start_at);
    return { data: Svc.currentPeriod(DianaUtil.nowIso()) };
  }

  function appNames() {
    var names = [];
    Repo.all('Accounts').forEach(function (a) {
      if (a.active === false) return;
      DianaUtil.splitList(a.source_apps).forEach(function (n) { if (names.indexOf(n) < 0) names.push(n); });
    });
    return names;
  }

  function healthApps(now) {
    var since = DianaUtil.ms(now) - 31 * 86400000;
    var raws = Repo.all('RawNotifications').filter(function (r) { return DianaUtil.ms(r.received_at) >= since; });
    return DianaHealth.apps(appNames(), raws, now, Repo.settings());
  }

  /** Health screen (11): per-app status, last capture, queued/failed counts, recent errors. */
  function health() {
    var now = DianaUtil.nowIso();
    var raws = Repo.all('RawNotifications');
    var last = raws.reduce(function (m, r) { return !m || DianaUtil.ms(r.received_at) > DianaUtil.ms(m) ? r.received_at : m; }, null);
    var errors = Repo.all('Errors').slice(-10).reverse().map(function (e) { return { at: e.at, action: e.action, message: String(e.message || '').slice(0, 160) }; });
    return { data: {
      now: now, apps: healthApps(now), last_capture_at: last,
      queued: raws.filter(function (r) { return r.parse_status === 'queued'; }).length,
      failed_7d: raws.filter(function (r) { return r.parse_status === 'failed' && DianaUtil.ms(now) - DianaUtil.ms(r.received_at) <= 7 * 86400000; }).length,
      errors: errors
    } };
  }

  /**
   * Digest (Shortcut "Diana Review Harian", daily 21:00): budget alerts not yet delivered by iPhone notification,
   * review count, failed reads in 24 h, health warnings, and on reconcile_day a weekly summary.
   * Returns { notify: text|null }. Calling it twice the same day repeats only the non-alert lines.
   */
  function digest() {
    var now = DianaUtil.nowIso();
    var settings = Repo.settings();
    Capture.sweep(now);
    var cats = Svc.categoriesById();
    var cur = Svc.currentPeriod(now);
    var txs = Repo.all('Transactions');
    var use = useFor(cur.id);
    var budgets = Svc.budgetsFor(cur.id);
    var limits = {};
    budgets.forEach(function (b) { if (b.active !== false && b.limit > 0) limits[b.category_id] = b.limit; });

    var alerts = [];
    Repo.all('AlertsSent').forEach(function (r) {
      if (r.digested_at || r.period_id !== cur.id) return;
      var used = use.by_category[r.category_id] || 0;
      if (limits[r.category_id]) alerts.push({ row: r, a: { category_id: r.category_id, threshold: r.threshold, used: used, limit: limits[r.category_id] } });
      Repo.updateRow('AlertsSent', r, { digested_at: now });
    });
    var seen = {};
    var alertTexts = alerts.sort(function (x, y) { return y.a.threshold - x.a.threshold; })
      .filter(function (x) { if (seen[x.a.category_id]) return false; seen[x.a.category_id] = true; return true; })
      .map(function (x) { return DianaBudget.alertText(x.a, cats[x.a.category_id], cur.progress.remaining); });

    var review = txs.filter(function (t) { return t.status === 'needs_review' || t.status === 'possible_duplicate'; }).length;
    var dayAgo = DianaUtil.ms(now) - 86400000;
    var failed24 = [];
    Repo.all('RawNotifications').forEach(function (r) {
      if (r.parse_status === 'failed' && DianaUtil.ms(r.received_at) >= dayAgo && failed24.indexOf(r.source_app) < 0) failed24.push(r.source_app);
    });

    var weekly = null, hot = [];
    var dayName = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][DianaUtil.jktParts(now).dow];
    if (String(settings.reconcile_day || 'Sunday').toLowerCase() === dayName.toLowerCase()) {
      var weekAgo = DianaUtil.ms(now) - 7 * 86400000;
      var by = {}, out = 0, n = 0;
      txs.forEach(function (t) {
        if (DianaUtil.ms(t.occurred_at) < weekAgo) return;
        var v = DianaBudget.contribution(t);
        if (v <= 0) return;
        out += v; n++;
        by[t.category_id] = (by[t.category_id] || 0) + v;
      });
      weekly = { out: out, count: n, top: Object.keys(by).sort(function (a, b) { return by[b] - by[a]; }).slice(0, 3)
        .map(function (k) { return { name: cats[k] ? cats[k].name : k, amount: by[k] }; }) };
      Object.keys(limits).forEach(function (k) {
        var u = use.by_category[k] || 0;
        if (u * 100 >= 80 * limits[k] && !seen[k]) hot.push((cats[k] ? cats[k].icon + ' ' + cats[k].name : k) + ': ' + DianaUtil.formatRpShort(u) + ' of ' + DianaUtil.formatRpShort(limits[k]) + ' used.');
      });
    }

    var reconDue = weekly ? Recon.dueCount(now) : 0;

    // Phase 4: period summary on the first day of a new period, projection on the weekly day, subscription reminders daily
    var extra = [];
    var curInsights = Insights.build(cur.id, now);
    if (weekly) {
      var proj = DianaInsights.projectionLine(curInsights);
      if (proj) extra.push(proj);
    }
    if (cur.progress && cur.progress.day === 1) {
      var closed = DianaPeriod.previousOf(Repo.all('Periods'), cur, settings);
      extra.push(DianaInsights.periodSummary(Insights.build(closed.id, now)));
    }
    DianaInsights.subscriptionReminders(curInsights.subscriptions, 3).forEach(function (l) { extra.push(l); });

    var text = DianaHealth.digest({ alerts: alertTexts, review: review, failed24: failed24, health: healthApps(now), weekly: weekly, budgetsHot: hot, reconDue: reconDue, extra: extra }, settings);
    return { data: { lines: text ? text.split('\n').length : 0 }, notify: text };
  }

  /** Bootstrap extras: every category with a budget, most used first (Home shows the top 4 and the total). */
  function homeBudgets(periodId) {
    var use = useFor(periodId);
    return DianaBudget.rows(use, Svc.budgetsFor(periodId), Repo.all('Categories'))
      .filter(function (r) { return r.limit; });
  }

  return {
    budgetList: budgetList, budgetSet: budgetSet, periodStart: periodStart, periodReset: periodReset,
    health: health, digest: digest, homeBudgets: homeBudgets
  };
})();

// ===== plans.gs =====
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

// ===== recon.gs =====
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

// ===== repo.gs =====
/**
 * Diana — lapisan data. SATU-SATUNYA file yang menyentuh SpreadsheetApp.
 * Semua sel disimpan sebagai teks (format "@") lalu dikonversi sesuai DianaSchema.
 * Supaya bisa dipindah ke Supabase/D1 nanti: ganti isi file ini saja.
 */
var Repo = (function () {
  var ss_ = null;
  var cache_ = {};        // cache per-eksekusi
  var headers_ = {};

  // ---- table cache (CacheService): read-only requests are served without opening the spreadsheet.
  // Each sheet read costs 0.2–0.7 s in Apps Script regardless of size; a cache hit costs ~20 ms.
  // Writes always read the sheet (exact _row), refresh the copy, and drop it on every change.
  var TC_PREFIX = 't2:';
  var TC_TTL = 1800;      // 30 min: manual edits in the spreadsheet show up at the latest after this (or on Refresh)
  var TC_CHUNK = 40000;   // chars per cache value (limit is 100 KB)
  var useTableCache_ = false;
  var tcLoaded_ = false;
  var tcData_ = {};
  var tcVer_ = null;      // version seen at warm-up; a read request only stores what it read if no write happened since

  function tc() { return CacheService.getScriptCache(); }

  /** true only for read-only requests (set by doPost). */
  function setTableCache(on) { useTableCache_ = !!on; }

  /** Load every cached table in two cache calls. */
  function tcWarm() {
    if (tcLoaded_) return;
    tcLoaded_ = true;
    try {
      var names = Object.keys(DianaSchema.tables);
      var metas = tc().getAll(names.map(function (n) { return TC_PREFIX + n + ':n'; }).concat([TC_PREFIX + 'ver'])) || {};
      tcVer_ = metas[TC_PREFIX + 'ver'] || '';
      var keys = [];
      names.forEach(function (n) {
        var c = parseInt(metas[TC_PREFIX + n + ':n'], 10);
        for (var i = 0; i < c; i++) keys.push(TC_PREFIX + n + ':' + i);
      });
      var parts = keys.length ? tc().getAll(keys) || {} : {};
      names.forEach(function (n) {
        var c = parseInt(metas[TC_PREFIX + n + ':n'], 10);
        if (!(c > 0)) return;
        var s = '';
        for (var i = 0; i < c; i++) {
          var p = parts[TC_PREFIX + n + ':' + i];
          if (p === null || p === undefined) return;
          s += p;
        }
        try { tcData_[n] = JSON.parse(s); } catch (e) { /* ignore a broken entry */ }
      });
    } catch (e) { /* cache is optional */ }
  }

  function tcPut(table, values) {
    try {
      if (useTableCache_ && (tc().get(TC_PREFIX + 'ver') || '') !== tcVer_) return; // a write raced this read
      var s = JSON.stringify(values);
      var n = Math.max(1, Math.ceil(s.length / TC_CHUNK));
      var obj = {};
      for (var i = 0; i < n; i++) obj[TC_PREFIX + table + ':' + i] = s.substr(i * TC_CHUNK, TC_CHUNK);
      tc().putAll(obj, TC_TTL);
      tc().put(TC_PREFIX + table + ':n', String(n), TC_TTL); // written last: a reader never sees a half-written table
    } catch (e) { /* too big or quota: just read the sheet next time */ }
  }

  function tcDrop(table, keepLocal) {
    delete tcData_[table];
    if (!keepLocal) delete cache_[table];
    try {
      tc().remove(TC_PREFIX + table + ':n');
      tc().put(TC_PREFIX + 'ver', String(Date.now()) + Math.random(), TC_TTL);
    } catch (e) { /* ignore */ }
  }

  function props() { return PropertiesService.getScriptProperties(); }

  function ss() {
    if (ss_) return ss_;
    var id = props().getProperty('SPREADSHEET_ID');
    ss_ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss_) throw userError('not_setup');
    return ss_;
  }

  function sheet(table) {
    var sh = ss().getSheetByName(table);
    if (sh) return sh;
    // a table added in a later version gets its tab on first use (setup() already ran: Settings exists)
    if (!DianaSchema.tables[table] || !ss().getSheetByName('Settings')) throw userError('not_setup');
    var cols = DianaSchema.columnNames(table);
    sh = ss().insertSheet(table);
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(cols.length, sh.getMaxColumns())).setNumberFormat('@');
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    return sh;
  }

  function userError(code) {
    var e = new Error(code);
    e.userMessage = code;
    return e;
  }

  function decode(type, v) {
    if (v === null || v === undefined) v = '';
    if (typeof v === 'string' && v.charAt(0) === "'") v = v.slice(1);
    switch (type) {
      case 'int': if (v === '') return null; var n = parseInt(v, 10); return isFinite(n) ? n : null;
      case 'float': if (v === '') return null; var f = parseFloat(v); return isFinite(f) ? f : null;
      case 'bool': return v === true || String(v).toLowerCase() === 'true';
      case 'json': if (v === '') return null; try { return JSON.parse(v); } catch (e) { return null; }
      case 'dt':
        if (Object.prototype.toString.call(v) === '[object Date]') return DianaUtil.toIso(v);
        return v === '' ? '' : String(v);
      default: return String(v);
    }
  }

  function encode(type, v) {
    if (v === null || v === undefined) return '';
    var s;
    switch (type) {
      case 'bool': s = v ? 'true' : 'false'; break;
      case 'json': s = typeof v === 'string' ? v : JSON.stringify(v); break;
      default: s = String(v);
    }
    // cegah teks diperlakukan sebagai formula
    if (s.charAt(0) === '=') s = "'" + s;
    return s;
  }

  function header(table) {
    if (headers_[table]) return headers_[table];
    var sh = sheet(table);
    var h = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String);
    // light migration: append schema columns the sheet doesn't have yet (same as setup(), but automatic)
    if (h.join('') && DianaSchema.tables[table]) {
      var missing = DianaSchema.columnNames(table).filter(function (c) { return h.indexOf(c) < 0; });
      if (missing.length) {
        var at = h.length + 1;
        sh.getRange(1, at, sh.getMaxRows(), missing.length).setNumberFormat('@');
        sh.getRange(1, at, 1, missing.length).setValues([missing]).setFontWeight('bold');
        h = h.concat(missing);
        tcDrop(table);
      }
    }
    headers_[table] = h;
    return h;
  }

  function rowToObj(table, h, row, rowIndex) {
    var o = { _row: rowIndex };
    for (var i = 0; i < h.length; i++) {
      if (!h[i]) continue;
      o[h[i]] = decode(DianaSchema.columnType(table, h[i]), row[i]);
    }
    return o;
  }

  function objToRow(table, h, obj) {
    return h.map(function (name) { return encode(DianaSchema.columnType(table, name), obj[name]); });
  }

  /** Semua baris (objek bertipe). Di-cache selama satu request (+ table cache for read-only requests). */
  function all(table) {
    if (cache_[table]) return cache_[table];
    var h, values = null, fromCache = true;
    if (useTableCache_) {
      tcWarm();
      var hit = tcData_[table];
      if (hit && hit.length) {
        h = hit[0]; values = hit.slice(1);
        var complete = !DianaSchema.tables[table] || DianaSchema.columnNames(table).every(function (c) { return h.indexOf(c) >= 0; });
        if (complete) headers_[table] = h; // otherwise header() reads (and migrates) the sheet before any write
      }
    }
    if (!values) {
      var sh = sheet(table);
      var last = sh.getLastRow();
      h = header(table);
      values = last >= 2 ? sh.getRange(2, 1, last - 1, h.length).getValues() : [];
      values = values.map(function (r) { return r.map(function (v) { return Object.prototype.toString.call(v) === '[object Date]' ? DianaUtil.toIso(v) : v; }); });
      tcPut(table, [h].concat(values));
      fromCache = false;
    }
    var out = [];
    for (var i = 0; i < values.length; i++) {
      if (values[i].join('') === '') continue;
      var o = rowToObj(table, h, values[i], i + 2);
      // hidden (not serialised): the raw cells this object was built from, to verify the row before writing
      Object.defineProperty(o, '_raw', { value: values[i] });
      Object.defineProperty(o, '_cached', { value: fromCache });
      out.push(o);
    }
    cache_[table] = out;
    return out;
  }

  /** N baris terakhir (untuk cek duplikat cepat tanpa membaca seluruh sheet) */
  function tail(table, n) {
    if (cache_[table]) return cache_[table].slice(-n);
    var sh = sheet(table);
    var last = sh.getLastRow();
    if (last < 2) return [];
    var h = header(table);
    var start = Math.max(2, last - n + 1);
    var values = sh.getRange(start, 1, last - start + 1, h.length).getValues();
    return values.map(function (r, i) { return rowToObj(table, h, r, start + i); });
  }

  function insert(table, obj) {
    var sh = sheet(table);
    var h = header(table);
    sh.appendRow(objToRow(table, h, obj));
    tcDrop(table);
    return obj;
  }

  /** Append many rows in one write (statement import: ~100 rows would take 30 s one by one). */
  function insertMany(table, objs) {
    if (!objs || !objs.length) return objs || [];
    var sh = sheet(table);
    var h = header(table);
    var rows = objs.map(function (o) { return objToRow(table, h, o); });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, h.length).setValues(rows);
    tcDrop(table);
    return objs;
  }

  /**
   * Patch many rows: re-reads the table from the sheet once (exact rows, no stale cache), then writes
   * each run of consecutive changed rows in one call. items: [{ key, patch }]. Returns the new objects.
   */
  function updateMany(table, items, keyField) {
    if (!items || !items.length) return [];
    keyField = keyField || 'id';
    var saved = useTableCache_;
    useTableCache_ = false;
    tcDrop(table);
    delete headers_[table];
    var rows;
    try { rows = all(table); } finally { useTableCache_ = saved; }
    var byKey = {};
    rows.forEach(function (r) { byKey[r[keyField]] = r; });
    var changed = {};
    var out = items.map(function (it) {
      var cur = byKey[it.key];
      if (!cur) throw userError('not_found');
      var next = {};
      for (var k in cur) next[k] = cur[k];
      for (var p in it.patch) next[p] = it.patch[p];
      byKey[it.key] = next;
      changed[next._row] = next;
      return next;
    });
    var h = header(table);
    var nums = Object.keys(changed).map(Number).sort(function (a, b) { return a - b; });
    var sh = sheet(table);
    for (var i = 0; i < nums.length;) {
      var j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      var block = [];
      for (var x = i; x <= j; x++) block.push(objToRow(table, h, changed[nums[x]]));
      sh.getRange(nums[i], 1, block.length, h.length).setValues(block);
      i = j + 1;
    }
    tcDrop(table);
    return out;
  }

  function findBy(table, field, value) {
    var rows = all(table);
    for (var i = 0; i < rows.length; i++) if (rows[i][field] === value) return rows[i];
    return null;
  }

  function cell(v) {
    if (v === null || v === undefined) return '';
    return Object.prototype.toString.call(v) === '[object Date]' ? DianaUtil.toIso(v) : String(v);
  }
  function sameRow(a, b) {
    var n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) if (cell(a[i]) !== cell(b[i])) return false;
    return true;
  }

  /**
   * Writes may use cached rows (fast), so before touching a row we re-read just that row (~0.2 s).
   * If it differs (manual edit in the spreadsheet, rows moved), reload the table from the sheet and
   * find the same record again by its key, so a write never lands on the wrong row or undoes an edit.
   */
  function verified(table, current, keyField) {
    if (!current || !current._cached || !current._raw) return current;
    var raw = current._raw;
    var live = sheet(table).getRange(current._row, 1, 1, Math.max(1, raw.length)).getValues()[0];
    if (sameRow(live, raw)) return current;
    var saved = useTableCache_;
    useTableCache_ = false;
    tcDrop(table);
    delete headers_[table];
    var rows;
    try { rows = all(table); } finally { useTableCache_ = saved; }
    var key = keyField || (current.id !== undefined ? 'id' : null);
    var hit = null;
    if (key && current[key] !== undefined && current[key] !== '') hit = rows.filter(function (r) { return r[key] === current[key]; })[0] || null;
    if (!hit) hit = rows.filter(function (r) { return sameRow(r._raw, raw); })[0] || null;
    if (!hit) throw userError('not_found');
    return hit;
  }

  /** Perbarui baris dengan field kunci (default 'id'). Kembalikan objek baru. */
  function update(table, keyValue, patch, keyField) {
    keyField = keyField || 'id';
    var current = findBy(table, keyField, keyValue);
    if (!current) throw userError('not_found');
    return updateRow(table, current, patch, keyField);
  }

  /** Patch a row object previously read with all() (uses its _row; for tables without an id). */
  function updateRow(table, current, patch, keyField) {
    current = verified(table, current, keyField);
    var next = {};
    for (var k in current) next[k] = current[k];
    for (var p in patch) next[p] = patch[p];
    var h = header(table);
    var cells = objToRow(table, h, next);
    sheet(table).getRange(current._row, 1, 1, h.length).setValues([cells]);
    // keep this request's copy in step (no re-read of the whole table); other requests re-read it
    var local = cache_[table];
    tcDrop(table, true);
    if (local) {
      Object.defineProperty(next, '_raw', { value: cells });
      Object.defineProperty(next, '_cached', { value: false });
      for (var i = 0; i < local.length; i++) if (local[i]._row === current._row) { local[i] = next; break; }
    }
    return next;
  }

  /** Delete the row with this key (default field 'id'). Returns the removed object or null. */
  function remove(table, keyValue, keyField) {
    var current = findBy(table, keyField || 'id', keyValue);
    if (!current) return null;
    sheet(table).deleteRow(current._row);
    tcDrop(table);
    return current;
  }

  /** Delete a row object previously read with all()/tail() (uses its _row). */
  function removeRow(table, row) {
    if (!row || !row._row) return;
    sheet(table).deleteRow(row._row);
    tcDrop(table);
  }

  function newId(prefix) {
    var rnd = Math.floor(Math.random() * 1679616).toString(36);
    while (rnd.length < 4) rnd = '0' + rnd;
    return prefix + '_' + Date.now().toString(36) + rnd;
  }

  function settings() {
    var out = {};
    var defaults = DianaSchema.seed.settings;
    for (var k in defaults) out[k] = defaults[k];
    all('Settings').forEach(function (r) { if (r.key) out[r.key] = r.value; });
    return out;
  }

  function setSetting(key, value) {
    var existing = findBy('Settings', 'key', key);
    if (existing) update('Settings', key, { value: String(value) }, 'key');
    else insert('Settings', { key: key, value: String(value) });
  }

  function audit(actor, entity, entityId, action, before, after) {
    insert('AuditLog', {
      at: DianaUtil.nowIso(), actor: actor, entity: entity, entity_id: entityId, action: action,
      before_json: before ? strip(before) : '', after_json: after ? strip(after) : ''
    });
  }

  function strip(o) {
    var c = {};
    for (var k in o) if (k !== '_row') c[k] = o[k];
    return c;
  }

  function logError(action, err) {
    try {
      insert('Errors', {
        at: DianaUtil.nowIso(), action: action || '',
        message: String(err && err.message || err).slice(0, 500),
        stack: String(err && err.stack || '').slice(0, 2000)
      });
    } catch (e) { /* jangan sampai logging error memicu error baru */ }
  }

  function sha256Hex(text) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
    return bytes.map(function (b) { var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
  }

  // ---- cache baca berat (bootstrap) di CacheService 60 dtk; dibuang setiap ada penulisan
  var READ_CACHE_KEY = 'bootstrap_v1';
  function readCacheGet() {
    var v = CacheService.getScriptCache().get(READ_CACHE_KEY);
    return v ? JSON.parse(v) : null;
  }
  function readCachePut(obj) {
    try { CacheService.getScriptCache().put(READ_CACHE_KEY, JSON.stringify(obj), 60); } catch (e) { /* >100KB: lewati */ }
  }
  function readCacheBust() {
    CacheService.getScriptCache().remove(READ_CACHE_KEY);
  }

  function resetRequestCache() { cache_ = {}; headers_ = {}; tcData_ = {}; tcLoaded_ = false; tcVer_ = null; useTableCache_ = false; }

  return {
    all: all, tail: tail, insert: insert, insertMany: insertMany, updateMany: updateMany, update: update, updateRow: updateRow, remove: remove, removeRow: removeRow, findBy: findBy, newId: newId,
    settings: settings, setSetting: setSetting, audit: audit, logError: logError, sha256Hex: sha256Hex,
    readCacheGet: readCacheGet, readCachePut: readCachePut, readCacheBust: readCacheBust,
    resetRequestCache: resetRequestCache, setTableCache: setTableCache, userError: userError, strip: strip,
    _ss: ss
  };
})();

// ===== setup.gs =====
/**
 * Diana — fungsi yang dijalankan MANUAL dari editor Apps Script (menu Run).
 * Tidak bisa dipanggil lewat Web App.
 *
 *  1. setup()                 buat semua tab + header + data awal, buat API key
 *  2. showApiKey()            tampilkan API key di Execution log
 *  3. rotateApiKey()          ganti API key (Shortcut & PWA perlu diperbarui)
 *  Telegram:
 *  4. telegramDetectChatId()  kirim pesan apa saja ke bot dulu, lalu jalankan ini
 *  5. telegramSetWebhook()    arahkan bot ke Web App (isi WEBAPP_URL dulu)
 *     telegramWebhookInfo() / telegramDeleteWebhook()
 */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Run this from the Apps Script bound to the Diana spreadsheet (Extensions → Apps Script).');
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SPREADSHEET_ID', ss.getId());

  Object.keys(DianaSchema.tables).forEach(function (name) {
    var cols = DianaSchema.columnNames(name);
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    // Semua kolom teks polos: tanggal/angka tidak diubah otomatis oleh Sheets
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(cols.length, sh.getMaxColumns())).setNumberFormat('@');
    var current = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : [];
    if (!current.join('')) {
      sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
      sh.setFrozenRows(1);
    } else {
      // tambahkan kolom baru (migrasi ringan) tanpa mengubah urutan yang ada
      var missing = cols.filter(function (c) { return current.indexOf(c) < 0; });
      if (missing.length) sh.getRange(1, current.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    }
  });

  var sheet1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('Sheet 1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sheet1);

  Repo.resetRequestCache();
  var now = DianaUtil.nowIso();
  if (!Repo.all('Accounts').length) {
    DianaSchema.seed.accounts.forEach(function (a) {
      Repo.insert('Accounts', {
        id: a.id, name: a.name, type: a.type, is_liability: a.is_liability, family: a.family,
        source_apps: a.source_apps, opening_balance: 0, opening_date: now,
        last_reconciled_at: '', last_reconciled_balance: null, active: true
      });
    });
  }
  // seed categories; a category added in a later version (e.g. Home Renovation, Taxes) is added once, by id
  var haveCats = {};
  Repo.all('Categories').forEach(function (c) { haveCats[c.id] = true; });
  DianaSchema.seed.categories.forEach(function (c) { if (!haveCats[c.id]) Repo.insert('Categories', c); });
  if (!Repo.all('KeywordRules').length) DianaSchema.seed.keywordRules.forEach(function (k) { Repo.insert('KeywordRules', k); });
  else {
    // add seed keywords that are missing (e.g. English words added later); existing rules are untouched
    var haveKw = {};
    Repo.all('KeywordRules').forEach(function (k) { haveKw[String(k.keyword).toUpperCase()] = true; });
    DianaSchema.seed.keywordRules.forEach(function (k) { if (!haveKw[k.keyword]) Repo.insert('KeywordRules', k); });
  }
  migrateSeedNames_();
  var existing = Repo.settings();
  var stored = {};
  Repo.all('Settings').forEach(function (r) { stored[r.key] = true; });
  Object.keys(DianaSchema.seed.settings).forEach(function (k) {
    if (!stored[k]) Repo.insert('Settings', { key: k, value: existing[k] });
  });

  if (!props.getProperty('API_KEY')) props.setProperty('API_KEY', generateKey_());
  Logger.log('✅ Setup complete. Run showApiKey() to see the API key.');
}

function showApiKey() {
  Logger.log('Diana API key: ' + PropertiesService.getScriptProperties().getProperty('API_KEY'));
  Logger.log('Do not share or commit this key.');
}

function rotateApiKey() {
  PropertiesService.getScriptProperties().setProperty('API_KEY', generateKey_());
  Logger.log('🔁 New API key: ' + PropertiesService.getScriptProperties().getProperty('API_KEY'));
  Logger.log('The old key stops working immediately. Update the "Diana Capture" shortcut and the PWA (More → Security).');
}

/** Renames rows that still carry an old (Indonesian) seed name to the current English seed name. */
function migrateSeedNames_() {
  var legacy = DianaSchema.legacyNames;
  var renamed = 0;
  [['Accounts', 'accounts', DianaSchema.seed.accounts], ['Categories', 'categories', DianaSchema.seed.categories]].forEach(function (t) {
    var current = {};
    t[2].forEach(function (r) { current[r.id] = r.name; });
    Repo.all(t[0]).forEach(function (row) {
      var old = legacy[t[1]][row.id];
      if (old && row.name === old && current[row.id] && current[row.id] !== old) {
        Repo.update(t[0], row.id, { name: current[row.id] });
        renamed++;
      }
    });
  });
  var settings = Repo.settings();
  Object.keys(legacy.settings).forEach(function (k) {
    if (settings[k] === legacy.settings[k]) { Repo.setSetting(k, DianaSchema.seed.settings[k]); renamed++; }
  });
  if (renamed) Logger.log('Renamed ' + renamed + ' item(s) to English.');
}

function generateKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

// ------------------------------------------------------------------ Telegram

function telegramDetectChatId() {
  var res = Telegram.api('getUpdates', {});
  if (!res.ok) { Logger.log('Failed: ' + JSON.stringify(res) + '\nIf a webhook is already active, run telegramDeleteWebhook() first.'); return; }
  var chats = {};
  (res.result || []).forEach(function (u) {
    var m = u.message || u.edited_message;
    if (m && m.chat) chats[m.chat.id] = (m.chat.username || m.chat.first_name || '') + ' (' + m.chat.type + ')';
  });
  var ids = Object.keys(chats);
  if (!ids.length) { Logger.log('No messages yet. Send "hello" to the bot first, then run this again.'); return; }
  if (ids.length === 1) {
    PropertiesService.getScriptProperties().setProperty('TELEGRAM_CHAT_ID', ids[0]);
    Logger.log('✅ TELEGRAM_CHAT_ID saved: ' + ids[0] + ' ' + chats[ids[0]]);
  } else {
    Logger.log('More than one chat found; set TELEGRAM_CHAT_ID manually in Script Properties:\n' +
      ids.map(function (i) { return i + ' ' + chats[i]; }).join('\n'));
  }
}

function telegramSetWebhook() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('WEBAPP_URL');
  if (!url) throw new Error('Set the WEBAPP_URL Script Property to the Web App URL (.../exec) first.');
  if (!props.getProperty('TELEGRAM_CHAT_ID')) throw new Error('Run telegramDetectChatId() first.');
  var secret = props.getProperty('TELEGRAM_WEBHOOK_SECRET');
  var hook = url + (secret ? '?s=' + encodeURIComponent(secret) : '');
  var res = Telegram.api('setWebhook', { url: hook, allowed_updates: ['message', 'edited_message'], drop_pending_updates: true });
  Logger.log(JSON.stringify(res));
}

function telegramWebhookInfo() {
  var res = Telegram.api('getWebhookInfo', {});
  if (res.result && res.result.url) res.result.url = res.result.url.replace(/\?s=.*/, '?s=***');
  Logger.log(JSON.stringify(res, null, 2));
}

function telegramDeleteWebhook() {
  Logger.log(JSON.stringify(Telegram.api('deleteWebhook', {})));
}

// ===== statement.gs =====
/**
 * Diana — bank statement import (owner request 2026-12-22). Reading/matching logic: core/statement.js.
 *
 * statement.preview { pages, account_id?, fixes? }  read-only: what an import would do
 * statement.apply   { pages, account_id?, fixes?, exclude?: [row i], flag_missing?: true }
 *
 * On a match the statement confirms the recorded transaction (stmt_ref), a pending one is confirmed, and a
 * generic merchant ("Payment", "Shopping") is replaced by the statement's merchant. Rows not recorded are
 * added (source 'statement'). Recorded transactions inside a complete statement's dates that are not on it
 * go to Review ("Keep it" / "Remove"); nothing is deleted automatically.
 */
var Statement = (function () {
  var MAX_PAGES = 40, MAX_LINES = 400, MAX_CELLS = 30;

  function cleanPages(pages) {
    if (!Array.isArray(pages) || !pages.length) throw Repo.userError('statement_empty');
    return pages.slice(0, MAX_PAGES).map(function (p) {
      var lines = Array.isArray(p && p.lines) ? p.lines.slice(0, MAX_LINES) : [];
      return {
        ocr: !!(p && p.ocr),
        doc: Math.max(0, Math.min(50, parseInt(p && p.doc, 10) || 0)),
        lines: lines.map(function (l) { return (Array.isArray(l) ? l : []).slice(0, MAX_CELLS).map(function (c) { return String(c === null || c === undefined ? '' : c).slice(0, 200); }); })
      };
    });
  }

  function guessAccount(parsed, accounts) {
    var live = accounts.filter(function (a) { return a.active !== false; });
    var fam = String(parsed.bank || '').toUpperCase();
    var hit = live.filter(function (a) { return a.type === parsed.account_type && String(a.family || '').toUpperCase() === fam; })[0];
    return hit || live.filter(function (a) { return a.type === parsed.account_type; })[0] || null;
  }

  function slim(t) {
    return { id: t.id, occurred_at: t.occurred_at, amount: t.amount, direction: t.direction, merchant_raw: t.merchant_raw, category_id: t.category_id, status: t.status, type: t.type, source: t.source };
  }

  /** Read + match. Shared by preview and apply so both see exactly the same plan. */
  function plan(d) {
    var settings = Repo.settings();
    var parsed = DianaStatement.parse(cleanPages(d.pages), { owner_names: settings.owner_names });
    if (!parsed.format) throw Repo.userError('statement_unknown');
    // amounts typed by the owner for rows the image reader could not read
    var fixes = d.fixes && typeof d.fixes === 'object' ? d.fixes : {};
    parsed.rows.forEach(function (r) {
      var v = DianaUtil.toInt(String(fixes[r.i] === undefined ? '' : fixes[r.i]).replace(/[^\d]/g, ''), 0);
      if (r.unreadable && v > 0) { r.amount = v; r.unreadable = false; r.fixed = true; r.key = 'st:' + r.date + '|' + r.direction + '|' + v + '|f' + r.i; }
    });
    var accounts = Repo.all('Accounts');
    var account = d.account_id ? accounts.filter(function (a) { return a.id === d.account_id; })[0] : guessAccount(parsed, accounts);
    if (!account) throw Repo.userError('invalid_account');

    var all = Repo.all('Transactions');
    var mine = all.filter(function (t) { return t.account_id === account.id && t.status !== 'void'; });
    var unread = parsed.rows.filter(function (r) { return r.unreadable; }).length;
    // "not on the statement" only when the statement is complete and every row was read
    var complete = !!parsed.complete && !unread && (parsed.verified || parsed.format === 'bca_mutasi') &&
      parsed.problems.every(function (p) { return p === 'row_unreadable'; });
    // a transfer paired with its "Transfer fee" is ONE debit on the statement (e.g. GoPay top-up 10,000 + fee 1,000 = 11,000)
    var feeOf = {};
    mine.forEach(function (t) { if (t.type === 'fee' && t.linked_id && t.merchant_raw === 'Transfer fee') feeOf[t.linked_id] = t; });
    var forMatch = mine.filter(function (t) { return !(t.type === 'fee' && feeOf[t.linked_id] === t); }).map(function (t) {
      var f = feeOf[t.id];
      if (!f || t.direction !== 'out') return t;
      var c = {}; Object.keys(t).forEach(function (k) { c[k] = t[k]; }); c.amount = t.amount + f.amount; return c;
    });
    var m = DianaStatement.match(parsed.rows, forMatch, { complete: complete, period: parsed.period });
    var byId = {};
    mine.forEach(function (t) { byId[t.id] = t; });

    var cats = Svc.categoriesById();
    var cctx = Svc.catCtx(settings);
    var items = parsed.rows.map(function (r) {
      var it = {
        i: r.i, date: r.date, pending: r.pending, direction: r.direction, amount: r.amount, merchant: r.merchant, desc: r.desc,
        kind: r.kind, note: r.note, ocr: !!r.ocr, fixed: !!r.fixed, key: r.key, action: '', changes: [], tx: null, patch: null, build: null
      };
      if (r.unreadable) { it.action = 'unreadable'; return it; }
      if (r.kind === 'skip') { it.action = 'skip'; return it; }
      var pairId = m.pairs[r.i], nearId = m.near[r.i];
      var t = byId[pairId || nearId];
      if (t) {
        var patch = {};
        if (t.stmt_ref !== r.key) patch.stmt_ref = r.key;
        if (nearId) { patch.amount = r.amount; it.changes.push('Amount ' + DianaUtil.formatRp(t.amount) + ' → ' + DianaUtil.formatRp(r.amount)); }
        if (t.status === 'pending') { patch.status = 'confirmed'; it.changes.push('Went through'); }
        if (t.stmt_ref === 'missing' && t.status === 'needs_review') { patch.status = 'confirmed'; }
        var specific = r.merchant && !DianaCategorize.isGenericMerchant(DianaUtil.normalizeMerchant(r.merchant)) && (r.kind === 'expense' || r.kind === 'person');
        if (specific && DianaCategorize.isGenericMerchant(t.merchant_norm) && t.type !== 'transfer_internal') {
          patch.merchant_raw = r.merchant;
          patch.merchant_norm = DianaUtil.normalizeMerchant(r.merchant);
          it.changes.push('Merchant "' + (t.merchant_raw || '—') + '" → "' + r.merchant + '"');
          if (t.category_source !== 'user' && t.category_source !== 'merchant_rule') {
            var c = DianaCategorize.categorize({ type: t.type, direction: t.direction, amount: t.amount, merchant_norm: patch.merchant_norm, text: r.merchant }, cctx);
            if (c.category_id !== t.category_id && c.confidence >= 0.7 && cats[c.category_id]) {
              patch.category_id = c.category_id; patch.category_source = c.category_source; patch.confidence = c.confidence;
              it.changes.push('Category → ' + cats[c.category_id].name);
              if (t.status === 'needs_review' && DianaReview.kind(t, {}) === 'category') patch.status = 'confirmed';
            }
          }
        }
        it.tx = slim(t);
        it.patch = patch;
        it.action = nearId ? 'fix_amount' : (it.changes.length ? 'update' : 'verified');
        return it;
      }
      it.action = 'new';
      it.build = newTxFields(r, account, cctx, cats);
      it.category_id = it.build.category_id;
      return it;
    });

    // a REVERSAL CICILAN (purchase moved to instalments) takes the category of that purchase, so they cancel out
    items.forEach(function (it) {
      if (it.kind !== 'reversal' || !it.build) return;
      var ref = String(parsed.rows[it.i].plan_ref || '').toUpperCase().slice(0, 12);
      var buy = items.filter(function (x) {
        return x.direction === 'out' && x.amount === it.amount && x.kind === 'expense' && String(x.merchant || '').toUpperCase().slice(0, 12) === ref;
      })[0];
      if (buy) {
        var cat = buy.tx ? buy.tx.category_id : (buy.build && buy.build.category_id);
        if (cat) { it.build.category_id = cat; it.category_id = cat; it.build.category_source = 'default'; }
        it.link_to = buy.i;
      }
    });

    var missing = m.missing.map(function (id) { return slim(byId[id]); });
    var counts = { verified: 0, update: 0, fix_amount: 0, new: 0, skip: 0, unreadable: 0, missing: missing.length };
    items.forEach(function (it) { counts[it.action]++; });
    return { parsed: parsed, account: account, items: items, missing: missing, counts: counts, complete: complete };
  }

  /** Fields of a new transaction for a statement row. */
  function newTxFields(r, account, cctx, cats) {
    var type = r.type, cat = r.category_id, source = 'default', conf = 0.9, status = 'confirmed';
    if (type === 'transfer_internal') cat = 'transfer_internal';
    else if (type === 'fee') cat = cat || 'biaya_bank';
    else if (r.kind === 'instalment') cat = 'cicilan';
    else if (r.kind === 'person') { cat = 'transfer_orang'; conf = 0.5; status = 'needs_review'; }
    else {
      var c = DianaCategorize.categorize({ type: type, direction: r.direction, amount: r.amount, merchant_norm: DianaUtil.normalizeMerchant(r.merchant), text: r.merchant }, cctx);
      if (c.type === 'transfer_internal') { type = 'transfer_internal'; }
      cat = c.category_id; source = c.category_source; conf = c.confidence;
      status = conf >= 0.7 || type === 'refund' ? 'confirmed' : 'needs_review';
      if (type === 'income' && conf < 0.7) status = 'needs_review';
    }
    if (!cats[cat]) cat = r.direction === 'in' ? 'hadiah' : 'lain';
    // history from before Diana tracked this account: saved with the best guess instead of filling Review
    if (status === 'needs_review' && account.opening_date && r.date < DianaStatement.jktDate(account.opening_date)) status = 'confirmed';
    var note = [r.note, 'Statement: ' + r.desc].filter(Boolean).join(' · ').slice(0, 300);
    return { type: type, category_id: cat, category_source: source, confidence: conf, status: status, merchant_raw: r.merchant, note: note };
  }

  function view(p) {
    var pr = p.parsed;
    return {
      format: pr.format, bank: pr.bank, account_no_last4: String(pr.account_no || '').slice(-4), account_id: p.account.id, account_name: p.account.name,
      period: pr.period, opening: pr.opening === undefined ? null : pr.opening, closing: pr.closing === undefined ? null : pr.closing,
      totals: pr.totals, statements: pr.statements || 1, verified: !!pr.verified, complete: p.complete, ocr: !!pr.ocr, problems: pr.problems, counts: p.counts,
      rows: p.items.map(function (it) {
        return {
          i: it.i, date: it.date, pending: it.pending, direction: it.direction, amount: it.amount, merchant: it.merchant, desc: it.desc,
          kind: it.kind, action: it.action, changes: it.changes, tx: it.tx, category_id: it.category_id || (it.tx && it.tx.category_id) || '',
          ocr: it.ocr, fixed: it.fixed
        };
      }),
      missing: p.missing
    };
  }

  function preview(d) {
    return { data: view(plan(d || {})) };
  }

  function apply(d) {
    d = d || {};
    var p = plan(d);
    var skip = {};
    (Array.isArray(d.exclude) ? d.exclude : []).forEach(function (i) { skip[+i] = true; });
    var flagMissing = d.flag_missing !== false;
    var now = DianaUtil.nowIso();
    var settings = Repo.settings();
    var today = DianaStatement.jktDate(now);
    var created = [], updates = [], audits = [], idByRow = {};

    p.items.forEach(function (it, n) {
      if (skip[it.i]) return;
      if (it.tx) idByRow[it.i] = it.tx.id;
      if (it.patch && Object.keys(it.patch).length) {
        it.patch.updated_at = now;
        updates.push({ key: it.tx.id, patch: it.patch, before: it.tx });
      }
      if (it.action !== 'new') return;
      var b = it.build;
      var parts = it.date.split('-');
      // statements have no time: noon, a second apart so the order of the statement is kept
      var at = it.date === today ? now : DianaUtil.jktIso(+parts[0], +parts[1], +parts[2], 12, 0, Math.min(59, n % 60));
      var tx = DianaTx.build({
        id: Repo.newId('tx'), now: now, occurred_at: at, account_id: p.account.id, direction: it.direction, type: b.type,
        amount: it.amount, merchant_raw: b.merchant_raw, category_id: b.category_id, category_source: b.category_source,
        confidence: b.confidence, status: b.status, source: 'statement', note: b.note
      }, settings);
      tx.period_id = Svc.periodFor(tx.occurred_at).id;
      tx.stmt_ref = it.key;
      if (tx.type === 'refund') { tx.is_large_oneoff = false; }
      created.push(tx);
      idByRow[it.i] = tx.id;
      it.created = tx;
    });
    // reversal ↔ purchase link
    p.items.forEach(function (it) {
      if (it.created && it.link_to !== undefined && idByRow[it.link_to]) it.created.linked_id = idByRow[it.link_to];
    });
    if (flagMissing) {
      p.missing.forEach(function (t) {
        if (t.status === 'void') return;
        updates.push({ key: t.id, patch: { status: 'needs_review', stmt_ref: 'missing', updated_at: now }, before: t });
      });
    }

    Repo.insertMany('Transactions', created);
    var after = Repo.updateMany('Transactions', updates.map(function (u) { return { key: u.key, patch: u.patch }; }));
    created.forEach(function (t) { audits.push(auditRow(now, 'transaction', t.id, 'statement_add', null, t)); });
    after.forEach(function (t, k) { audits.push(auditRow(now, 'transaction', t.id, 'statement_match', updates[k].before, Repo.strip(t))); });
    var summary = {
      format: p.parsed.format, account_id: p.account.id, period: p.parsed.period, added: created.length,
      updated: updates.length - (flagMissing ? p.missing.length : 0), flagged: flagMissing ? p.missing.length : 0,
      verified: p.counts.verified, skipped: Object.keys(skip).length
    };
    audits.push(auditRow(now, 'statement', p.account.id, 'import', null, summary));
    Repo.insertMany('AuditLog', audits);

    // a changed amount before the account's last weekly check re-opens that check (PRD 10.5)
    updates.forEach(function (u) { if (u.patch.amount !== undefined) Recon.reopenFor(p.account.id, u.before.occurred_at); });
    var res = { data: summary };
    var cur = Svc.periodFor(now).id;
    if (created.concat(after).some(function (t) { return t.period_id === cur; })) res.notify = Svc.budgetCheck(cur, 'app');
    return res;
  }

  function auditRow(at, entity, id, action, before, after) {
    return { at: at, actor: 'user', entity: entity, entity_id: id, action: action, before_json: before ? Repo.strip(before) : '', after_json: after ? Repo.strip(after) : '' };
  }

  return { preview: preview, apply: apply, plan: plan };
})();

// ===== svc.gs =====
/**
 * Diana — shared backend helpers (Repo + core glue) used by api.gs, capture.gs and txedit.gs.
 */
var Svc = (function () {
  var MAX_TEXT = 2000;

  function text(v) { return String(v === null || v === undefined ? '' : v).slice(0, MAX_TEXT); }

  function activeAccounts() { return Repo.all('Accounts').filter(function (a) { return a.active !== false; }); }

  function accountById(id) { return Repo.findBy('Accounts', 'id', id); }

  function categoriesById() {
    var map = {};
    Repo.all('Categories').forEach(function (c) { map[c.id] = c; });
    return map;
  }

  function catCtx(settings) {
    var cats = Repo.all('Categories').filter(function (c) { return c.active !== false; });
    return {
      settings: settings,
      keywordRules: Repo.all('KeywordRules'),
      merchantRules: Repo.all('MerchantRules'),
      expenseCategoryIds: cats.filter(function (c) { return c.kind === 'expense'; }).map(function (c) { return c.id; }),
      incomeCategoryIds: cats.filter(function (c) { return c.kind === 'income'; }).map(function (c) { return c.id; })
    };
  }

  function templates() { return DianaTemplates.effective(Repo.all('ParserTemplates')); }

  function parseCtx(settings) { return { accounts: activeAccounts(), settings: settings, templates: templates() }; }

  function fullText(input) { return [input.title, input.subtitle, input.body].join(' '); }

  /** confirmed / needs_review from confidence (8.7), pending stays pending. */
  function statusFor(confidence, opts) {
    opts = opts || {};
    if (opts.pending) return 'pending';
    if (opts.conflict) return 'needs_review';
    return confidence >= 0.7 ? 'confirmed' : 'needs_review';
  }

  function categorizeParse(result, input, settings, occurredAt) {
    var acc = accountById(result.account_id);
    return DianaCategorize.categorize({
      type: result.type_hint, direction: result.direction, amount: result.amount,
      occurred_at: occurredAt || '', liability: !!(acc && acc.is_liability),
      merchant_norm: DianaUtil.normalizeMerchant(result.merchant_raw),
      text: fullText(input) + ' ' + (result.bank_category || '')
    }, catCtx(settings));
  }

  function buildFromParse(result, input, rawId, occurredAt, now, settings) {
    var cat = categorizeParse(result, input, settings, occurredAt);
    return DianaTx.build({
      id: Repo.newId('tx'), now: now, occurred_at: occurredAt,
      account_id: result.account_id, direction: result.direction, type: cat.type || result.type_hint,
      amount: result.amount, merchant_raw: result.merchant_raw,
      category_id: cat.category_id, category_source: cat.category_source, confidence: cat.confidence,
      status: statusFor(cat.confidence, { pending: result.status === 'pending', conflict: result.direction_conflict }),
      source: 'notification', raw_ids: rawId
    }, settings);
  }

  // ---------------------------------------------------------------- periods (9.1)
  function periodFor(iso) { return DianaPeriod.resolve(Repo.all('Periods'), iso, Repo.settings()); }

  function currentPeriod(nowIso) {
    var p = periodFor(nowIso);
    p.progress = DianaPeriod.progress(p, nowIso);
    return p;
  }

  /** Re-stamp period_id on transactions from fromIso on (after a new salary/manual period start). */
  function repartition(fromIso) {
    var from = DianaUtil.ms(fromIso) - 40 * 86400000;
    Repo.all('Transactions').filter(function (t) { return DianaUtil.ms(t.occurred_at) >= from; }).forEach(function (t) {
      var id = periodFor(t.occurred_at).id;
      if (id !== t.period_id) Repo.update('Transactions', t.id, { period_id: id });
    });
  }

  /** A salary transaction may start a new period (9.1). */
  function maybeSalaryStart(tx) {
    if (!tx || tx.category_id !== 'gaji') return null;
    var row = DianaPeriod.salaryStart(tx, Repo.all('Periods'), Repo.settings());
    if (!row) return null;
    Repo.insert('Periods', row);
    Repo.audit('system', 'period', row.id, 'salary_start', null, row);
    repartition(row.start_at);
    return row;
  }

  function insertTx(tx, actor) {
    tx.period_id = periodFor(tx.occurred_at).id;
    Repo.insert('Transactions', tx);
    Repo.audit(actor || 'system', 'transaction', tx.id, 'create', null, tx);
    maybeSalaryStart(tx);
    return tx;
  }

  // ---------------------------------------------------------------- budget alerts (9.3)
  /**
   * Check the period's budgets after a change. New crossings are stored in AlertsSent (once per category,
   * threshold and period); rows below their threshold are removed so they can fire again.
   * channel 'notify' (iPhone notification from the capture reply) or 'app' (PWA banner + next digest).
   * Returns the text of the most important new alert, or null.
   */
  /** Budget rows in force in a period: a row with from_period (e.g. rent from P2027-01) starts in that period. */
  function budgetsFor(periodId) {
    return Repo.all('Budgets').filter(function (b) { return !b.from_period || !periodId || String(b.from_period) <= String(periodId); });
  }

  function budgetCheck(periodId, channel) {
    if (!periodId) return null;
    var settings = Repo.settings();
    var use = DianaBudget.usage(Repo.all('Transactions'), periodId, Repo.all('InstallmentCharges'));
    var res = DianaBudget.check(use, budgetsFor(periodId), Repo.all('AlertsSent'), periodId, settings);
    res.clear.slice().sort(function (a, b) { return b._row - a._row; }).forEach(function (r) { Repo.removeRow('AlertsSent', r); });
    if (!res.send.length) return null;
    var now = DianaUtil.nowIso();
    var cats = categoriesById();
    var cur = periodFor(now);
    var days = cur.id === periodId ? DianaPeriod.progress(cur, now).remaining : null;
    var texts = res.send.map(function (a) {
      Repo.insert('AlertsSent', { period_id: periodId, category_id: a.category_id, threshold: a.threshold, sent_at: now, channel: channel || 'app', digested_at: channel === 'notify' ? now : '' });
      return DianaBudget.alertText(a, cats[a.category_id], days);
    });
    // one alert per category: the highest threshold (send[] is sorted 100 before 80)
    var seen = {};
    var top = res.send.filter(function (a) { if (seen[a.category_id]) return false; seen[a.category_id] = true; return true; });
    return top.map(function (a) { return DianaBudget.alertText(a, cats[a.category_id], days); })[0] || texts[0];
  }

  /** Budget check for the periods of the given transactions; returns the first alert text. */
  function budgetCheckTxs(txList, channel) {
    var ids = {};
    var text = null;
    (txList || []).forEach(function (t) { if (t && t.period_id) ids[t.period_id] = true; });
    Object.keys(ids).forEach(function (pid) { var x = budgetCheck(pid, channel); if (x && !text) text = x; });
    return text;
  }

  /** Update a transaction with an audit row. Returns the new object. */
  function updateTx(id, patch, actor, action) {
    var before = Repo.findBy('Transactions', 'id', id);
    if (!before) throw Repo.userError('not_found');
    patch.updated_at = DianaUtil.nowIso();
    if (patch.occurred_at) patch.period_id = periodFor(patch.occurred_at).id;
    var after = Repo.update('Transactions', id, patch);
    Repo.audit(actor || 'system', 'transaction', id, action || 'update', before, after);
    if (after.category_id === 'gaji' && before.category_id !== 'gaji') maybeSalaryStart(after);
    // PRD 10.5: changing a transaction dated before an account's last check re-opens that check
    if (DianaRecon.affectsBalance(before, after)) {
      var earliest = DianaUtil.ms(before.occurred_at) <= DianaUtil.ms(after.occurred_at) ? before.occurred_at : after.occurred_at;
      Recon.reopenFor(before.account_id, earliest);
      if (after.account_id !== before.account_id) Recon.reopenFor(after.account_id, earliest);
    }
    return after;
  }

  function appendRaw(tx, rawId) {
    var ids = DianaUtil.splitList(tx.raw_ids);
    if (rawId && ids.indexOf(rawId) < 0) ids.push(rawId);
    return ids.join(',');
  }

  // Pay-later accounts the owner treats as a bill (owner, 22 Dec 2026: Kredivo is only used for water, electricity and
  // internet). Paying them from the bank is SPENDING in that category (counted in the budget); the debt side is not tracked.
  var BILL_PAYLATER = { kredivo: { category_id: 'tagihan', name: 'Kredivo payment' } };
  function billFor(accountId) { return BILL_PAYLATER[accountId] || null; }
  function billPaylaterIds() { var m = {}; Object.keys(BILL_PAYLATER).forEach(function (k) { m[k] = true; }); return m; }

  /** The bank out (and, if it came, the pay-later's own "payment received" notice) -> one expense on the bank. */
  function billPayment(out, inn, actor) {
    var bill = inn ? billFor(inn.account_id) : null;
    if (!bill || out.direction !== 'out' || (inn && inn.direction !== 'in')) return null;
    var ids = DianaUtil.splitList(out.raw_ids);
    if (inn) DianaUtil.splitList(inn.raw_ids).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    var after = updateTx(out.id, {
      type: 'expense', category_id: bill.category_id, category_source: 'default', confidence: 1, linked_id: '',
      merchant_raw: bill.name, merchant_norm: DianaUtil.normalizeMerchant(bill.name),
      status: out.status === 'pending' ? 'pending' : 'confirmed', raw_ids: ids.join(',')
    }, actor, 'bill_payment');
    if (inn && inn.id !== out.id) {
      updateTx(inn.id, { status: 'void', linked_id: out.id, note: 'Counted as a bill: ' + bill.name + ' (' + out.account_id + ')' }, actor, 'bill_payment');
      Repo.all('RawNotifications').filter(function (r) { return r.transaction_id === inn.id; })
        .forEach(function (r) { Repo.update('RawNotifications', r.id, { transaction_id: out.id }); });
    }
    return after;
  }

  var INTERNAL = { type: 'transfer_internal', category_id: 'transfer_internal', category_source: 'default', confidence: 1 };
  function internalPatch(extra) {
    var p = {};
    for (var k in INTERNAL) p[k] = INTERNAL[k];
    for (var j in extra) p[j] = extra[j];
    return p;
  }

  /**
   * Own money moved from one account to another without an `in` notice (8.6, top-ups):
   * the `out` becomes transfer_internal and a linked `in` is added on the target account.
   * feeTx (optional): the fee notice that revealed it, linked to the out so it isn't reused.
   */
  function makeTopup(outTx, toAccountId, opts) {
    opts = opts || {};
    var settings = Repo.settings();
    var from = accountById(outTx.account_id);
    var inTx = DianaTx.build({
      id: Repo.newId('tx'), now: DianaUtil.nowIso(), occurred_at: outTx.occurred_at,
      account_id: toAccountId, direction: 'in', type: 'transfer_internal', amount: outTx.amount,
      merchant_raw: (opts.label ? opts.label + ' from ' : 'Top-up from ') + (from ? from.name : outTx.account_id),
      category_id: 'transfer_internal', category_source: 'default', confidence: 1, status: 'confirmed',
      source: opts.source || 'notification', raw_ids: opts.rawId || '', linked_id: outTx.id,
      note: opts.note || ''
    }, settings);
    insertTx(inTx, opts.actor);
    var to = accountById(toAccountId);
    var outPatch = internalPatch({ status: 'confirmed', linked_id: inTx.id });
    if (!outTx.merchant_raw || DianaCategorize.isGenericMerchant(outTx.merchant_norm)) {
      outPatch.merchant_raw = (opts.label ? opts.label + ' to ' : 'Top-up to ') + (to ? to.name : toAccountId);
      outPatch.merchant_norm = DianaUtil.normalizeMerchant(outPatch.merchant_raw);
    }
    var out = updateTx(outTx.id, outPatch, opts.actor, 'topup_pair');
    if (opts.feeTx) updateTx(opts.feeTx.id, { linked_id: outTx.id }, opts.actor, 'topup_fee_link');
    return { out: out, in: inTx };
  }

  /** 8.6 pair: both transfer_internal and linked; the difference (if any) becomes a Bank Fees tx. */
  function pairTransfer(tx, other, fee, actor) {
    // the bank debited transfer + fee in one amount: the transfer becomes what arrived, the rest is the fee
    // (so the account still goes down by exactly what the bank took, and only the fee counts as spending)
    var pa = internalPatch({ status: tx.status === 'pending' ? 'pending' : 'confirmed', linked_id: other.id });
    var pb = internalPatch({ status: other.status === 'pending' ? 'pending' : 'confirmed', linked_id: tx.id });
    if (fee > 0) { if (tx.direction === 'out') pa.amount = tx.amount - fee; else pb.amount = other.amount - fee; }
    var a = updateTx(tx.id, pa, actor, 'transfer_pair');
    var b = updateTx(other.id, pb, actor, 'transfer_pair');
    if (fee > 0) {
      var out = tx.direction === 'out' ? a : b;
      insertTx(DianaTx.build({
        id: Repo.newId('tx'), now: DianaUtil.nowIso(), occurred_at: out.occurred_at, account_id: out.account_id,
        direction: 'out', type: 'fee', amount: fee, merchant_raw: 'Transfer fee', category_id: 'biaya_bank',
        category_source: 'default', confidence: 0.9, status: 'confirmed', source: out.source, linked_id: out.id
      }, Repo.settings()), actor);
    }
    return { a: a, b: b };
  }

  /** Remember a user's category for a merchant (MerchantRules, 6.5). Generic texts are never remembered. */
  function rememberMerchant(norm, categoryId, accountHint) {
    if (DianaCategorize.isGenericMerchant(norm)) return null;
    var now = DianaUtil.nowIso();
    var existing = Repo.findBy('MerchantRules', 'merchant_norm', norm);
    if (existing) {
      var after = Repo.update('MerchantRules', norm, { category_id: categoryId, last_used_at: now }, 'merchant_norm');
      Repo.audit('user', 'merchant_rule', norm, 'update', existing, after);
      return after;
    }
    var row = { merchant_norm: norm, category_id: categoryId, account_hint: accountHint || '', created_from: 'user', hits: 0, last_used_at: now };
    Repo.insert('MerchantRules', row);
    Repo.audit('user', 'merchant_rule', norm, 'create', null, row);
    return row;
  }

  function slimTx(t) {
    return {
      id: t.id, occurred_at: t.occurred_at, period_id: t.period_id, account_id: t.account_id,
      direction: t.direction, type: t.type, amount: t.amount, merchant_raw: t.merchant_raw,
      category_id: t.category_id, category_source: t.category_source, confidence: t.confidence,
      status: t.status, source: t.source, note: t.note, raw_ids: t.raw_ids, linked_id: t.linked_id,
      split_parent_id: t.split_parent_id, is_large_oneoff: t.is_large_oneoff, exclude_from_avg: t.exclude_from_avg,
      installment_plan_id: t.installment_plan_id || ''
    };
  }

  function slimRaw(r) {
    return {
      id: r.id, received_at: r.received_at, source_app: r.source_app, title: r.title, subtitle: r.subtitle,
      body: r.body, parse_status: r.parse_status, parse_result: r.parse_result_json,
      transaction_id: r.transaction_id, parser_version: r.parser_version
    };
  }

  return {
    budgetsFor: budgetsFor, text: text, activeAccounts: activeAccounts, accountById: accountById, categoriesById: categoriesById,
    catCtx: catCtx, templates: templates, parseCtx: parseCtx, fullText: fullText, statusFor: statusFor,
    categorizeParse: categorizeParse, buildFromParse: buildFromParse, insertTx: insertTx, updateTx: updateTx,
    appendRaw: appendRaw, billFor: billFor, billPaylaterIds: billPaylaterIds, billPayment: billPayment, internalPatch: internalPatch, makeTopup: makeTopup, pairTransfer: pairTransfer,
    rememberMerchant: rememberMerchant, slimTx: slimTx, slimRaw: slimRaw,
    periodFor: periodFor, currentPeriod: currentPeriod, repartition: repartition, maybeSalaryStart: maybeSalaryStart,
    budgetCheck: budgetCheck, budgetCheckTxs: budgetCheckTxs
  };
})();

// ===== telegram.gs =====
/**
 * Diana — bot Telegram sebagai input cadangan (Bagian 13).
 *
 * Validasi: whitelist chat_id pemilik (Script Property TELEGRAM_CHAT_ID), wajib.
 * Catatan teknis: Apps Script TIDAK bisa membaca header HTTP, jadi header
 * X-Telegram-Bot-Api-Secret-Token tidak bisa diperiksa. Sebagai gantinya, jika Script Property
 * TELEGRAM_WEBHOOK_SECRET diisi, webhook didaftarkan dengan ?s=<secret> dan dicek di sini.
 * Telegram mengirim ulang update jika balasan bukan 200 (Apps Script membalas 302), jadi update_id di-dedupe.
 */
var Telegram = (function () {
  function props() { return PropertiesService.getScriptProperties(); }

  function ok() { return ContentService.createTextOutput('ok'); }

  function handleUpdate(update, e) {
    var p = props();
    var secret = p.getProperty('TELEGRAM_WEBHOOK_SECRET');
    if (secret && !(e && e.parameter && e.parameter.s === secret)) return ok();

    var msg = update.message || update.edited_message;
    if (!msg || !msg.chat || typeof msg.text !== 'string') return ok();
    var allowed = p.getProperty('TELEGRAM_CHAT_ID');
    if (!allowed || String(msg.chat.id) !== String(allowed)) return ok();

    var cache = CacheService.getScriptCache();
    var key = 'tg_upd_' + update.update_id;
    if (cache.get(key)) return ok();
    cache.put(key, '1', 21600);

    var reply;
    try {
      var settings = Repo.settings();
      if (String(settings.telegram_enabled) === 'false') return ok();
      reply = withLock_(function () { return handleText(msg.text.trim()); });
      Repo.readCacheBust();
    } catch (err) {
      Repo.logError('telegram', err);
      reply = 'Sorry, something went wrong. Please try again.';
    }
    if (reply) send(String(msg.chat.id), reply);
    return ok();
  }

  function handleText(t) {
    var cmd = t.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    if (cmd === '/start' || cmd === '/help') return help();
    if (cmd === '/balance' || cmd === '/saldo') return saldo();
    if (cmd === '/review') return review();
    if (cmd === '/undo' || cmd === '/batal') return batal();
    if (cmd.charAt(0) === '/') return 'Unknown command.\n\n' + help();

    var accounts = Repo.all('Accounts').filter(function (a) { return a.active !== false; });
    var parsed = DianaTelegram.parseMessage(t, accounts);
    if (parsed.error) return 'I couldn\'t read that. Examples: "coffee 25000", "parking 2k", "gopay fuel 100k".';

    var res = Api.txCreate({ amount: parsed.amount, direction: 'out', account_id: parsed.account_id, merchant: parsed.description }, 'telegram');
    var tx = res.data;
    var cat = Api.categoriesById()[tx.category_id];
    var acc = accounts.filter(function (a) { return a.id === tx.account_id; })[0];
    var line = '✓ ' + DianaUtil.formatRp(tx.amount) + ' · ' + parsed.description + ' · ' + (cat ? cat.icon + ' ' + cat.name : tx.category_id) + ' (' + (acc ? acc.name : tx.account_id) + ')';
    if (tx.status === 'needs_review') line += '\nNot sure about the category, check the Review tab in Diana.';
    if (res.notify) line += '\n\n' + res.notify;
    return line;
  }

  function help() {
    return 'Diana is ready to record.\n' +
      'Format: <description> <amount>, e.g. "coffee 25000", "parking 2k", "fuel 100k".\n' +
      'Another account: "gopay parking 5000" (no prefix = cash).\n' +
      '/balance period summary · /review items to check · /undo cancel the last Telegram entry';
  }

  function saldo() {
    var res = Api.bootstrap({ fresh: true }).data;
    var s = res.summary;
    return '📅 ' + res.period.label + ' (day ' + res.period.progress.day + ' of ' + res.period.days + ')\n' +
      'Spent: ' + DianaUtil.formatRp(s.out) + '\nIncome: ' + DianaUtil.formatRp(s.in) + '\n' +
      (s.net >= 0 ? 'Surplus: ' : 'Deficit: ') + DianaUtil.formatRp(Math.abs(s.net)) + '\n' +
      'Today: ' + DianaUtil.formatRp(s.today_out) + ' · This week: ' + DianaUtil.formatRp(s.week_out);
  }

  function review() {
    var n = Repo.all('Transactions').filter(function (t) { return t.status === 'needs_review' || t.status === 'possible_duplicate'; }).length;
    return n ? n + (n === 1 ? ' transaction needs' : ' transactions need') + ' checking in the Review tab.' : 'Nothing to check. 👍';
  }

  function batal() {
    var mine = Repo.all('Transactions').filter(function (t) { return t.source === 'telegram' && t.status !== 'void'; })
      .sort(function (a, b) { return DianaUtil.ms(b.created_at) - DianaUtil.ms(a.created_at); });
    if (!mine.length) return 'There are no Telegram entries to undo.';
    var t = mine[0];
    var after = Repo.update('Transactions', t.id, { status: 'void', updated_at: DianaUtil.nowIso() });
    Repo.audit('telegram', 'transaction', t.id, 'void', t, after);
    return '↩️ Undone: ' + DianaUtil.formatRp(t.amount) + ' · ' + (t.merchant_raw || '-');
  }

  function token() {
    var tk = props().getProperty('TELEGRAM_BOT_TOKEN');
    if (!tk) throw new Error('TELEGRAM_BOT_TOKEN is not set in Script Properties');
    return tk;
  }

  function api(method, payload) {
    var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token() + '/' + method, {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(payload || {}), muteHttpExceptions: true
    });
    return JSON.parse(res.getContentText());
  }

  function send(chatId, textMsg) {
    try { api('sendMessage', { chat_id: chatId, text: textMsg }); } catch (e) { Repo.logError('telegram.send', e); }
  }

  return { handleUpdate: handleUpdate, api: api, send: send, handleText: handleText };
})();

// ===== txedit.gs =====
/**
 * Diana — transaction edits from the PWA (PRD 7, 14.4, 14.5): get, update, void, split, merge/unmerge,
 * link, review list; rules & parser templates. Every change is written to AuditLog.
 */
var TxEdit = (function () {
  var TYPES = ['expense', 'income', 'transfer_internal', 'refund', 'cashback', 'reimbursement', 'fee', 'adjustment'];

  /** Attach a budget alert (PWA banner, queued for the digest) for the periods these transactions touch. */
  function withAlert(res, txs) {
    res.notify = Svc.budgetCheckTxs(txs, 'app');
    return res;
  }

  function must(id) {
    var t = Repo.findBy('Transactions', 'id', String(id || ''));
    if (!t) throw Repo.userError('not_found');
    return t;
  }

  /** Detail: tx + its raw notifications + linked tx + split parts + change history. */
  function get(d) {
    var t = must(d.id);
    var rawIds = DianaUtil.splitList(t.raw_ids);
    var raws = Repo.all('RawNotifications').filter(function (r) { return rawIds.indexOf(r.id) >= 0; }).map(Svc.slimRaw);
    var linked = t.linked_id ? Repo.findBy('Transactions', 'id', t.linked_id) : null;
    var parts = Repo.all('Transactions').filter(function (x) { return x.split_parent_id === t.id && x.status !== 'void'; }).map(Svc.slimTx);
    var history = Repo.all('AuditLog').filter(function (a) { return a.entity === 'transaction' && a.entity_id === t.id; })
      .map(function (a) { return { at: a.at, actor: a.actor, action: a.action, before: a.before_json, after: a.after_json }; });
    var acc = Svc.accountById(t.account_id);
    var plan = t.installment_plan_id ? Recon.installmentRows().filter(function (p) { return p.id === t.installment_plan_id; })[0] || null : null;
    return { data: { tx: Svc.slimTx(t), raws: raws, linked: linked ? Svc.slimTx(linked) : null, parts: parts, history: history,
      locked_at: DianaRecon.isLocked(t, acc) ? acc.last_reconciled_at : '', account_name: acc ? acc.name : '', installment: plan } };
  }

  /** Type implied by a category (system categories, income vs expense). */
  function typeForCategory(cat, t) {
    if (cat.kind === 'system') return cat.id === 'penyesuaian' ? 'adjustment' : 'transfer_internal';
    if (cat.kind === 'income') return cat.id === 'cashback' ? 'cashback' : (t.type === 'refund' || t.type === 'reimbursement' ? t.type : 'income');
    if (t.type === 'fee' || t.type === 'refund' || t.type === 'reimbursement') return t.type;
    return 'expense';
  }

  /**
   * d: { id, category_id?, type?, account_id?, occurred_at?, note?, exclude_from_avg?, status?: 'confirmed',
   *      to_account_id? (with type transfer_internal: money moved to an own account), remember_merchant? (default true) }
   */
  function update(d) {
    var t = must(d.id);
    if (t.status === 'void') throw Repo.userError('tx_void');
    var cats = Svc.categoriesById();
    var patch = {};
    var decided = false;

    if (d.to_account_id) {
      if (!Svc.accountById(d.to_account_id) || d.to_account_id === t.account_id) throw Repo.userError('invalid_account');
      if (t.direction !== 'out' || t.linked_id) throw Repo.userError('cannot_link');
      var res = Svc.makeTopup(t, d.to_account_id, { source: 'manual', actor: 'user', note: 'Marked as top-up in Review' });
      return withAlert({ data: Svc.slimTx(res.out) }, [t, res.out]);
    }
    if (d.category_id !== undefined) {
      var cat = cats[d.category_id];
      if (!cat) throw Repo.userError('invalid_category');
      patch.category_id = cat.id;
      patch.category_source = 'user';
      patch.confidence = 1;
      patch.type = typeForCategory(cat, t);
      decided = true;
    }
    if (d.type !== undefined) {
      if (TYPES.indexOf(d.type) < 0) throw Repo.userError('invalid_type');
      patch.type = d.type;
      if (d.type === 'transfer_internal') { patch.category_id = 'transfer_internal'; patch.category_source = 'user'; patch.confidence = 1; }
      if (d.type === 'adjustment') { patch.category_id = 'penyesuaian'; patch.category_source = 'user'; patch.confidence = 1; }
      if (d.type === 'fee' && d.category_id === undefined) { patch.category_id = 'biaya_bank'; patch.category_source = 'user'; patch.confidence = 1; }
      decided = true;
    }
    if (d.account_id !== undefined) {
      if (!Svc.accountById(d.account_id)) throw Repo.userError('invalid_account');
      patch.account_id = d.account_id;
      decided = true;
    }
    if (d.occurred_at !== undefined) {
      var iso = DianaUtil.normalizeIso(d.occurred_at);
      if (!iso) throw Repo.userError('invalid_date');
      patch.occurred_at = iso;
    }
    if (d.note !== undefined) patch.note = Svc.text(d.note).trim().slice(0, 300);
    if (d.exclude_from_avg !== undefined) patch.exclude_from_avg = !!d.exclude_from_avg;
    if (d.status === 'confirmed') decided = true;
    else if (d.status !== undefined) throw Repo.userError('invalid_status');

    if (decided && (t.status === 'needs_review' || t.status === 'possible_duplicate' || (d.status === 'confirmed' && t.status === 'pending'))) {
      patch.status = 'confirmed';
      if (t.status === 'possible_duplicate') patch.linked_id = '';
    }
    if (patch.status === 'confirmed' && t.stmt_ref === 'missing') patch.stmt_ref = 'kept'; // "Keep it" after a statement import
    if (t.installment_plan_id) {
      // an instalment purchase stays an instalment; its monthly charges follow a category change
      if (patch.type !== undefined && patch.type !== t.type) delete patch.type;
      if (patch.category_id && patch.category_id !== t.category_id && t.type === 'installment_parent' && !t.linked_id) {
        Repo.all('InstallmentCharges').filter(function (c) { return c.plan_id === t.installment_plan_id && c.category_id === t.category_id; })
          .forEach(function (c) { Repo.updateRow('InstallmentCharges', c, { category_id: patch.category_id }); });
      }
    }
    var after = Svc.updateTx(t.id, patch, 'user', 'update');

    var remember = d.remember_merchant === undefined ? true : !!d.remember_merchant;
    if (d.category_id !== undefined && remember && cats[d.category_id].kind !== 'system') {
      Svc.rememberMerchant(after.merchant_norm, d.category_id, after.account_id);
    }
    return withAlert({ data: Svc.slimTx(after) }, [t, after]);
  }

  /** Soft delete (stays in the sheet and AuditLog). Split parts go with their parent. */
  function voidTx(d) {
    var t = must(d.id);
    if (t.installment_plan_id && t.status !== 'void') {
      var plan = Repo.findBy('InstallmentPlans', 'id', t.installment_plan_id);
      if (plan && plan.status === 'active') Recon.installmentCancel({ plan_id: plan.id });
      t = must(d.id);
    }
    var after = t.status === 'void' ? t : Svc.updateTx(t.id, { status: 'void' }, 'user', 'void');
    Repo.all('Transactions').filter(function (x) { return x.split_parent_id === t.id && x.status !== 'void'; })
      .forEach(function (x) { Svc.updateTx(x.id, { status: 'void' }, 'user', 'void'); });
    return withAlert({ data: Svc.slimTx(after) }, [t]);
  }

  /** d: { id, parts: [{ amount, category_id, note? }] } — sum must equal the total. Parent becomes void. */
  function split(d) {
    var t = must(d.id);
    if (t.status === 'void') throw Repo.userError('tx_void');
    if (t.installment_plan_id) throw Repo.userError('invalid_installment');
    var parts = Array.isArray(d.parts) ? d.parts : [];
    if (parts.length < 2) throw Repo.userError('split_needs_2_parts');
    var cats = Svc.categoriesById();
    var sum = 0;
    parts.forEach(function (p) {
      var a = typeof p.amount === 'number' ? p.amount : DianaUtil.parseAmountText(p.amount);
      if (!a || Math.round(a) !== a || a <= 0) throw Repo.userError('invalid_amount');
      if (!cats[p.category_id]) throw Repo.userError('invalid_category');
      p.amount = a;
      sum += a;
    });
    if (sum !== t.amount) throw Repo.userError('split_sum_mismatch');
    var settings = Repo.settings();
    var now = DianaUtil.nowIso();
    var created = parts.map(function (p) {
      var cat = cats[p.category_id];
      return Svc.insertTx(DianaTx.build({
        id: Repo.newId('tx'), now: now, occurred_at: t.occurred_at, account_id: t.account_id, direction: t.direction,
        type: typeForCategory(cat, t), amount: p.amount, merchant_raw: t.merchant_raw, category_id: cat.id,
        category_source: 'user', confidence: 1, status: t.status === 'pending' ? 'pending' : 'confirmed', source: t.source,
        raw_ids: t.raw_ids, split_parent_id: t.id, note: Svc.text(p.note || '').trim().slice(0, 300)
      }, settings), 'user');
    });
    Svc.updateTx(t.id, { status: 'void', note: (t.note ? t.note + ' · ' : '') + 'split into ' + parts.length }, 'user', 'split');
    return withAlert({ data: created.map(Svc.slimTx) }, [t].concat(created));
  }

  /** "It's a duplicate": void this tx and move its notifications to the other one. d: { id, into_id? } */
  function merge(d) {
    var t = must(d.id);
    var into = must(d.into_id || t.linked_id);
    if (into.id === t.id || into.status === 'void') throw Repo.userError('invalid_merge');
    var ids = DianaUtil.splitList(into.raw_ids);
    DianaUtil.splitList(t.raw_ids).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    Svc.updateTx(into.id, { raw_ids: ids.join(',') }, 'user', 'merge_in');
    var after = Svc.updateTx(t.id, { status: 'void', linked_id: into.id }, 'user', 'merge');
    return withAlert({ data: Svc.slimTx(after) }, [t, into]);
  }

  /**
   * "These are 2 transactions": a possible_duplicate is kept as its own tx; a tx voided by merge is restored.
   */
  function unmerge(d) {
    var t = must(d.id);
    if (t.status === 'possible_duplicate') {
      var after = Svc.updateTx(t.id, { status: Svc.statusFor(t.confidence || 0), linked_id: '' }, 'user', 'keep_both');
      return withAlert({ data: Svc.slimTx(after) }, [t]);
    }
    var merged = Repo.all('AuditLog').some(function (a) { return a.entity_id === t.id && a.action === 'merge'; });
    if (t.status !== 'void' || !merged || !t.linked_id) throw Repo.userError('not_merged');
    var into = Repo.findBy('Transactions', 'id', t.linked_id);
    if (into) {
      var mine = DianaUtil.splitList(t.raw_ids);
      var keep = DianaUtil.splitList(into.raw_ids).filter(function (id) { return mine.indexOf(id) < 0; });
      Svc.updateTx(into.id, { raw_ids: keep.join(',') }, 'user', 'unmerge_out');
    }
    var restored = Svc.updateTx(t.id, { status: 'needs_review', linked_id: '' }, 'user', 'unmerge');
    return withAlert({ data: Svc.slimTx(restored) }, [t]);
  }

  /**
   * Link two transactions. d: { id, linked_id, as: 'transfer'|'refund'|'reimbursement' }
   *  transfer: both become transfer_internal (out + in of different accounts)
   *  refund / reimbursement: the `in` one gets that type and points to the original expense
   */
  function link(d) {
    var a = must(d.id), b = must(d.linked_id);
    if (a.id === b.id || a.status === 'void' || b.status === 'void') throw Repo.userError('invalid_link');
    var as = d.as || 'transfer';
    if (as === 'transfer') {
      if (a.direction === b.direction || a.account_id === b.account_id) throw Repo.userError('invalid_link');
      var out = a.direction === 'out' ? a : b, inn = a.direction === 'out' ? b : a;
      var fee = out.amount - inn.amount;
      if (fee < 0) throw Repo.userError('invalid_link');
      var r = Svc.pairTransfer(a, b, fee, 'user');
      return withAlert({ data: [Svc.slimTx(r.a), Svc.slimTx(r.b)] }, [r.a, r.b]);
    }
    if (as !== 'refund' && as !== 'reimbursement') throw Repo.userError('invalid_link');
    var inTx = a.direction === 'in' ? a : b, orig = a.direction === 'in' ? b : a;
    if (inTx.direction !== 'in' || orig.direction !== 'out') throw Repo.userError('invalid_link');
    var after = Svc.updateTx(inTx.id, {
      type: as, linked_id: orig.id, category_id: orig.category_id, category_source: 'user', confidence: 1,
      status: inTx.status === 'pending' ? 'pending' : 'confirmed'
    }, 'user', 'link_' + as);
    return withAlert({ data: [Svc.slimTx(after), Svc.slimTx(orig)] }, [after, orig]);
  }

  /** Review inbox (14.5). Runs the time-based sweep first (pending timeout, unmatched contexts). */
  /** Pending timeouts / context waits are swept by every capture and the digest; this is the on-demand one. */
  function reviewSweep() {
    Capture.sweep();
    return reviewList();
  }

  /** Read-only (no lock), so it never queues behind captures. */
  function reviewList() {
    var all = Repo.all('Transactions');
    var rawsById = {};
    Repo.all('RawNotifications').forEach(function (r) { rawsById[r.id] = r; });
    var byId = {};
    all.forEach(function (t) { byId[t.id] = t; });
    var usage = {};
    all.forEach(function (t) { if (t.status !== 'void') usage[t.category_id] = (usage[t.category_id] || 0) + 1; });
    var items = all.filter(DianaReview.needsReview)
      .sort(function (a, b) { return DianaUtil.ms(b.occurred_at) - DianaUtil.ms(a.occurred_at); })
      .map(function (t) {
        var firstRaw = rawsById[DianaUtil.splitList(t.raw_ids)[0]];
        var acc = Svc.accountById(t.account_id);
        return {
          kind: DianaReview.kind(t, rawsById), tx: Svc.slimTx(t),
          snippet: firstRaw ? [firstRaw.source_app, firstRaw.title, firstRaw.body].filter(Boolean).join(' · ').slice(0, 240) : '',
          linked: t.linked_id && byId[t.linked_id] ? Svc.slimTx(byId[t.linked_id]) : null,
          account_type: acc ? acc.type : ''
        };
      });
    var cats = Repo.all('Categories').filter(function (c) { return c.active !== false; });
    return {
      data: {
        items: items,
        chips: { expense: DianaReview.chipOrder(cats, usage, 'expense'), income: DianaReview.chipOrder(cats, usage, 'income') }
      }
    };
  }

  // ---------------------------------------------------------------- rules (6.5, 6.6)
  function ruleList() {
    return { data: { merchant: Repo.all('MerchantRules').map(Repo.strip), keyword: Repo.all('KeywordRules').map(Repo.strip) } };
  }

  /** d: { kind: 'merchant', merchant_norm, category_id } | { kind: 'keyword', keyword, category_id, priority?, match? } */
  function ruleUpsert(d) {
    var cats = Svc.categoriesById();
    if (!cats[d.category_id]) throw Repo.userError('invalid_category');
    if (d.kind === 'merchant') {
      var norm = DianaUtil.normalizeMerchant(d.merchant_norm || d.merchant || '');
      if (!norm) throw Repo.userError('merchant_required');
      var before = Repo.findBy('MerchantRules', 'merchant_norm', norm);
      var row = before
        ? Repo.update('MerchantRules', norm, { category_id: d.category_id }, 'merchant_norm')
        : Repo.insert('MerchantRules', { merchant_norm: norm, category_id: d.category_id, account_hint: '', created_from: 'user', hits: 0, last_used_at: DianaUtil.nowIso() });
      Repo.audit('user', 'merchant_rule', norm, before ? 'update' : 'create', before, row);
      return { data: Repo.strip(row) };
    }
    if (d.kind === 'keyword') {
      var kw = Svc.text(d.keyword).trim().toUpperCase();
      if (!kw) throw Repo.userError('keyword_required');
      var match = ['contains', 'word', 'regex'].indexOf(d.match) >= 0 ? d.match : 'contains';
      if (match === 'regex') { try { new RegExp(d.keyword, 'i'); } catch (e) { throw Repo.userError('invalid_regex'); } kw = Svc.text(d.keyword).trim(); }
      var prio = DianaUtil.toInt(d.priority, 50);
      var old = Repo.findBy('KeywordRules', 'keyword', kw);
      var next = old
        ? Repo.update('KeywordRules', kw, { category_id: d.category_id, priority: prio, match: match }, 'keyword')
        : Repo.insert('KeywordRules', { keyword: kw, category_id: d.category_id, priority: prio, match: match });
      Repo.audit('user', 'keyword_rule', kw, old ? 'update' : 'create', old, next);
      return { data: Repo.strip(next) };
    }
    throw Repo.userError('invalid_kind');
  }

  function ruleDelete(d) {
    var table = d.kind === 'merchant' ? 'MerchantRules' : d.kind === 'keyword' ? 'KeywordRules' : null;
    if (!table) throw Repo.userError('invalid_kind');
    var field = d.kind === 'merchant' ? 'merchant_norm' : 'keyword';
    var gone = Repo.remove(table, String(d.key || ''), field);
    if (!gone) throw Repo.userError('not_found');
    Repo.audit('user', d.kind + '_rule', d.key, 'delete', gone, null);
    return { data: { deleted: d.key } };
  }

  // ---------------------------------------------------------------- parser templates (6.7, Parser Lab)
  function templateList() {
    var sheet = {};
    Repo.all('ParserTemplates').forEach(function (r) { sheet[r.id] = true; });
    var builtin = {};
    DianaTemplates.BUILTINS.forEach(function (b) { builtin[b.id] = true; });
    var byId = {};
    DianaTemplates.BUILTINS.forEach(function (b) { byId[b.id] = b; });
    Repo.all('ParserTemplates').forEach(function (r) { byId[r.id] = Repo.strip(r); });
    return {
      data: Object.keys(byId).map(function (id) {
        var t = byId[id];
        return {
          id: t.id, source_app: t.source_app, name: t.name, match_regex: t.match_regex, field_map_json: DianaTemplates.fieldMap(t),
          direction: t.direction, type_hint: t.type_hint, account_id: t.account_id, priority: t.priority,
          active: t.active !== false && String(t.active) !== 'false', sample_text: t.sample_text,
          builtin: !!builtin[id], edited: !!(builtin[id] && sheet[id])
        };
      })
    };
  }

  function cleanTemplate(d) {
    var t = {
      id: d.id ? String(d.id).replace(/[^a-z0-9_]/gi, '') : Repo.newId('tpl'),
      source_app: Svc.text(d.source_app).trim(), name: Svc.text(d.name).trim().slice(0, 80) || 'Template',
      match_regex: Svc.text(d.match_regex), field_map_json: d.field_map_json,
      direction: d.direction === 'in' ? 'in' : 'out', type_hint: Svc.text(d.type_hint || '').trim(),
      account_id: Svc.text(d.account_id || '').trim(), priority: DianaUtil.toInt(d.priority, 50),
      active: d.active === undefined ? true : !!d.active, sample_text: Svc.text(d.sample_text).slice(0, 500)
    };
    if (!t.source_app) throw Repo.userError('source_app_required');
    try { DianaTemplates.compile(t); } catch (e) { throw Repo.userError('invalid_regex'); }
    var map = DianaTemplates.fieldMap(t);
    if (!map.amount) throw Repo.userError('amount_group_required');
    t.field_map_json = map;
    if (t.type_hint && TYPES.indexOf(t.type_hint) < 0) throw Repo.userError('invalid_type');
    if (t.account_id && !Svc.accountById(t.account_id)) throw Repo.userError('invalid_account');
    return t;
  }

  function templateUpsert(d) {
    var t = cleanTemplate(d);
    var before = Repo.findBy('ParserTemplates', 'id', t.id);
    if (before) Repo.update('ParserTemplates', t.id, t); else Repo.insert('ParserTemplates', t);
    Repo.audit('user', 'parser_template', t.id, before ? 'update' : 'create', before, t);
    return { data: t };
  }

  /** Try a (draft) template against every stored notification of its app(s). */
  function templateTest(d) {
    var t = cleanTemplate(d);
    var apps = DianaUtil.splitList(t.source_app).map(function (a) { return a.toLowerCase(); });
    var raws = Repo.all('RawNotifications').filter(function (r) { return apps.indexOf(String(r.source_app).toLowerCase()) >= 0; });
    var matched = [], missed = [];
    raws.forEach(function (r) {
      var f = DianaTemplates.apply(t, [r.title, r.subtitle, r.body].join(' \n '));
      (f ? matched : missed).push({ id: r.id, received_at: r.received_at, body: r.body, fields: f, parse_status: r.parse_status });
    });
    return { data: { total: raws.length, matched: matched.length, samples: matched.slice(-10), missed: missed.slice(-10) } };
  }

  /** Re-run raws that have no transaction (one by id, or all with a status, default 'failed'). */
  function rawReparse(d) {
    if (d.id && d.force) return rawReread(String(d.id));
    var E = Capture.env();
    var rows = d.id ? [Repo.findBy('RawNotifications', 'id', String(d.id))].filter(Boolean)
      : Repo.all('RawNotifications').filter(function (r) { return r.parse_status === (d.status || 'failed') && !r.transaction_id; });
    rows.sort(function (a, b) { return DianaUtil.ms(a.received_at) - DianaUtil.ms(b.received_at); });
    var out = rows.map(function (r) { return { id: r.id, before: r.parse_status, after: Capture.reparse(r, E) }; });
    return { data: { count: out.length, items: out } };
  }

  /**
   * Read a notification again from scratch (e.g. a template was added after it arrived): the transaction it
   * created is voided and every notice linked to it is parsed again, oldest first (so cross-app copies merge).
   * Refused when the owner already edited that transaction by hand or it is part of a pair/statement.
   */
  function rawReread(id) {
    var raw = Repo.findBy('RawNotifications', 'id', id);
    if (!raw) throw Repo.userError('not_found');
    var linked = [raw];
    if (raw.transaction_id) {
      var t = Repo.findBy('Transactions', 'id', String(raw.transaction_id));
      if (t && t.status !== 'void') {
        if (t.source !== 'notification' || t.linked_id || t.stmt_ref || t.category_source === 'user') throw Repo.userError('reread_edited');
        Svc.updateTx(t.id, { status: 'void', note: [t.note, 'Re-read from the notification'].filter(Boolean).join(' · ') }, 'user', 'raw_reread');
      }
      linked = Repo.all('RawNotifications').filter(function (r) { return String(r.transaction_id) === String(raw.transaction_id); });
    }
    linked.sort(function (a, b) { return DianaUtil.ms(a.received_at) - DianaUtil.ms(b.received_at); });
    linked.forEach(function (r) { Repo.update('RawNotifications', r.id, { transaction_id: '', parse_status: 'failed' }); r.transaction_id = ''; });
    var E = Capture.env();
    var out = linked.map(function (r) { return { id: r.id, before: 'reread', after: Capture.reparse(r, E) }; });
    return { data: { count: out.length, items: out } };
  }

  /**
   * Remove a notification that is not a transaction (an ad with an amount in it): it becomes `ignored`, leaves the
   * Failed list and the Home warning. The row stays in the sheet (Raw Inbox → Ignored) as the record of what arrived.
   * Optional d.word: also ignore future notifications containing it (added to settings.ignore_words).
   */
  function rawIgnore(d) {
    var raw = Repo.findBy('RawNotifications', 'id', String(d.id || ''));
    if (!raw) throw Repo.userError('not_found');
    if (raw.transaction_id) throw Repo.userError('raw_has_tx');
    var pr = {};
    try { pr = JSON.parse(raw.parse_result_json || '{}') || {}; } catch (e) { pr = {}; }
    pr.reason = 'removed by you';
    Repo.update('RawNotifications', raw.id, { parse_status: 'ignored', parse_result_json: JSON.stringify(pr) });
    Repo.audit('user', 'raw', raw.id, 'ignore', { parse_status: raw.parse_status }, { parse_status: 'ignored' });
    var word = String(d.word || '').replace(/,/g, ' ').trim();
    var added = false;
    if (word) {
      if (word.length < 4) throw Repo.userError('word_too_short');
      var words = DianaUtil.splitList(Repo.settings().ignore_words || DianaSchema.seed.settings.ignore_words);
      if (!words.some(function (w) { return w.toLowerCase() === word.toLowerCase(); })) {
        words.push(word);
        Repo.setSetting('ignore_words', words.join(','));
        added = true;
      }
    }
    return { data: { id: raw.id, parse_status: 'ignored', word_added: added ? word : '' } };
  }

  return {
    rawIgnore: rawIgnore,
    get: get, update: update, voidTx: voidTx, split: split, merge: merge, unmerge: unmerge, link: link,
    reviewList: reviewList, reviewSweep: reviewSweep, ruleList: ruleList, ruleUpsert: ruleUpsert, ruleDelete: ruleDelete,
    templateList: templateList, templateUpsert: templateUpsert, templateTest: templateTest, rawReparse: rawReparse
  };
})();
