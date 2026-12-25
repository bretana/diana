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
