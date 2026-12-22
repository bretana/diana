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
