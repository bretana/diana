/**
 * Diana — implementasi action Fase 0.
 * Logika bisnis ada di core/*.js (pure); file ini hanya merangkai core + Repo.
 */
var Api = (function () {
  var DUP_HASH_WINDOW_MS = 10 * 60 * 1000;
  var CROSS_APP_WINDOW_MS = 3 * 60 * 1000;
  var MAX_TEXT = 2000;

  function text(v) { return String(v === null || v === undefined ? '' : v).slice(0, MAX_TEXT); }

  function activeAccounts() { return Repo.all('Accounts').filter(function (a) { return a.active !== false; }); }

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
      expenseCategoryIds: cats.filter(function (c) { return c.kind === 'expense'; }).map(function (c) { return c.id; }),
      incomeCategoryIds: cats.filter(function (c) { return c.kind === 'income'; }).map(function (c) { return c.id; })
    };
  }

  function ping() {
    return { data: { version: DIANA_VERSION, parser: DianaParse.VERSION, setup: !!PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') } };
  }

  // ---------------------------------------------------------------- capture (Bagian 8, Fase 0)
  function newRaw(d) {
    var input = {
      source_app: text(d.source_app).trim(),
      title: text(d.title), subtitle: text(d.subtitle), body: text(d.body)
    };
    if (!input.source_app) throw Repo.userError('source_app_required');
    return {
      id: Repo.newId('raw'), received_at: DianaUtil.normalizeIso(d.received_at) || DianaUtil.nowIso(),
      source_app: input.source_app, title: input.title, subtitle: input.subtitle, body: input.body,
      body_hash: Repo.sha256Hex(input.source_app + '\n' + input.title + '\n' + input.body),
      parse_status: '', parse_result_json: '', transaction_id: '', parser_version: DianaParse.VERSION
    };
  }

  /** Runs under the script lock: first any queued raws, then this one. */
  function capture(d) {
    var raw = newRaw(d);
    processQueued();
    var notify = processRaw(raw);
    Repo.insert('RawNotifications', raw);
    return { data: { raw_id: raw.id, parse_status: raw.parse_status, transaction_id: raw.transaction_id || null }, notify: notify };
  }

  /** Lock busy: never lose a notification. Store it as 'queued'; the next capture processes it. */
  function captureQueued(d) {
    var raw = newRaw(d);
    raw.parse_status = 'queued';
    Repo.insert('RawNotifications', raw);
    return { data: { raw_id: raw.id, parse_status: 'queued', transaction_id: null }, notify: null };
  }

  function processQueued() {
    Repo.tail('RawNotifications', 300).filter(function (r) { return r.parse_status === 'queued'; }).forEach(function (r) {
      var raw = {
        id: r.id, received_at: DianaUtil.normalizeIso(r.received_at) || DianaUtil.nowIso(), source_app: r.source_app,
        title: r.title, subtitle: r.subtitle, body: r.body, body_hash: r.body_hash,
        parse_status: '', parse_result_json: '', transaction_id: '', parser_version: DianaParse.VERSION
      };
      processRaw(raw);
      Repo.update('RawNotifications', r.id, {
        parse_status: raw.parse_status, parse_result_json: raw.parse_result_json,
        transaction_id: raw.transaction_id, parser_version: raw.parser_version
      });
    });
  }

  /** Parse a raw, create/link the transaction, fill raw.parse_status etc. Returns the notify text or null. */
  function processRaw(raw) {
    var settings = Repo.settings();
    var now = DianaUtil.nowIso();
    var input = { source_app: raw.source_app, title: raw.title, subtitle: raw.subtitle, body: raw.body };
    var receivedAt = raw.received_at;
    var recent = Repo.tail('RawNotifications', 300).filter(function (r) { return r.id !== raw.id && r.parse_status !== 'queued'; });

    // 8.1.1 kiriman ganda dari Shortcut
    var recvMs = DianaUtil.ms(receivedAt);
    var dup = recent.some(function (r) {
      return r.body_hash === raw.body_hash && r.parse_status !== 'duplicate' && Math.abs(DianaUtil.ms(r.received_at) - recvMs) <= DUP_HASH_WINDOW_MS;
    });
    if (dup) {
      raw.parse_status = 'duplicate';
      return null;
    }

    var result = DianaParse.parse(input, { accounts: activeAccounts(), settings: settings });
    raw.parse_result_json = result;
    var notify = null;
    var tx = null;
    var matchId = null;

    if (result.kind === 'ignored') {
      raw.parse_status = 'ignored';
    } else if (result.kind === 'failed') {
      raw.parse_status = 'failed';
      notify = result.reason === 'unknown_app'
        ? '⚠️ App "' + input.source_app + '" is not linked to any Diana account. Check the Raw Inbox.'
        : '⚠️ Couldn\'t read a notification from ' + input.source_app + '. Check the Raw Inbox.';
    } else if (result.kind === 'context') {
      // Fase 1: dicocokkan ke transaksi akun (8.3). Raw tetap tersimpan untuk parse ulang.
      raw.parse_status = 'context_only';
    } else if (result.status === 'failed') {
      // Transaksi gagal: tidak dicatat. Fase 1: membatalkan transaksi pending yang cocok (8.5).
      raw.parse_status = 'parsed';
    } else if ((matchId = DianaTx.findCrossAppMatch({
      source_app: input.source_app, account_id: result.account_id, direction: result.direction,
      amount: result.amount, received_at: receivedAt
    }, recent, CROSS_APP_WINDOW_MS))) {
      // Same event already recorded from another app of this account (e.g. myBCA + mBCA): link, don't double.
      var existing = Repo.findBy('Transactions', 'id', matchId);
      if (existing) {
        var ids = DianaUtil.splitList(existing.raw_ids).concat([raw.id]).join(',');
        var after = Repo.update('Transactions', matchId, { raw_ids: ids, updated_at: now });
        Repo.audit('system', 'transaction', matchId, 'link_raw', existing, after);
      }
      raw.parse_status = 'duplicate';
      raw.transaction_id = matchId;
      result.duplicate_of = matchId;
    } else {
      tx = buildFromParse(result, input, raw.id, receivedAt, now, settings);
      Repo.insert('Transactions', tx);
      Repo.audit('system', 'transaction', tx.id, 'create', null, tx);
      raw.parse_status = 'parsed';
      raw.transaction_id = tx.id;
      if (String(settings.notify_confirm) === 'true') {
        var cat = categoriesById()[tx.category_id];
        notify = '✓ ' + DianaUtil.formatRp(tx.amount) + (tx.merchant_raw ? ' · ' + tx.merchant_raw : '') + ' · ' + (cat ? cat.name : tx.category_id);
      }
    }
    return notify;
  }

  function buildFromParse(result, input, rawId, occurredAt, now, settings) {
    var merchantNorm = DianaUtil.normalizeMerchant(result.merchant_raw);
    var fullText = [input.title, input.subtitle, input.body].join(' ');
    var cat = DianaCategorize.categorize({
      type: result.type_hint, direction: result.direction, amount: result.amount,
      merchant_norm: merchantNorm, text: fullText
    }, catCtx(settings));
    var status;
    if (result.status === 'pending') status = 'pending';
    else if (result.direction_conflict) status = 'needs_review';
    else status = cat.confidence >= 0.7 ? 'confirmed' : 'needs_review';
    return DianaTx.build({
      id: Repo.newId('tx'), now: now, occurred_at: occurredAt,
      account_id: result.account_id, direction: result.direction, type: result.type_hint,
      amount: result.amount, merchant_raw: result.merchant_raw,
      category_id: cat.category_id, category_source: cat.category_source, confidence: cat.confidence,
      status: status, source: 'notification', raw_ids: rawId
    }, settings);
  }

  // ---------------------------------------------------------------- bootstrap
  function bootstrap(d) {
    if (!d || !d.fresh) {
      var cached = Repo.readCacheGet();
      if (cached) return { data: cached };
    }
    var settings = Repo.settings();
    var now = DianaUtil.nowIso();
    var payday = DianaUtil.toInt(settings.payday_fallback_day, 25);
    var period = DianaPeriod.fallbackFor(now, payday);
    period.progress = DianaPeriod.progress(period, now);

    var txs = Repo.all('Transactions').filter(function (t) { return t.status !== 'void'; });
    var accounts = Repo.all('Accounts').map(function (a) {
      return {
        id: a.id, name: a.name, type: a.type, is_liability: a.is_liability, family: a.family,
        source_apps: a.source_apps, opening_balance: a.opening_balance, opening_date: a.opening_date,
        last_reconciled_at: a.last_reconciled_at, active: a.active !== false,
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
      settings: settings,
      setup_completed: !!settings.setup_completed_at
    };
    Repo.readCachePut(data);
    return { data: data };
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

  function slimTx(t) {
    return {
      id: t.id, occurred_at: t.occurred_at, period_id: t.period_id, account_id: t.account_id,
      direction: t.direction, type: t.type, amount: t.amount, merchant_raw: t.merchant_raw,
      category_id: t.category_id, status: t.status, source: t.source, note: t.note, raw_ids: t.raw_ids,
      is_large_oneoff: t.is_large_oneoff
    };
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
    Repo.insert('Transactions', tx);
    Repo.audit(source === 'telegram' ? 'telegram' : 'user', 'transaction', tx.id, 'create', null, tx);
    return { data: slimTx(tx) };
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
        items: items.slice(offset, offset + limit).map(function (r) {
          return {
            id: r.id, received_at: r.received_at, source_app: r.source_app, title: r.title, subtitle: r.subtitle,
            body: r.body, parse_status: r.parse_status, parse_result: r.parse_result_json,
            transaction_id: r.transaction_id, parser_version: r.parser_version
          };
        })
      }
    };
  }

  function parserTest(d) {
    var settings = Repo.settings();
    var input = { source_app: text(d.source_app), title: text(d.title), subtitle: text(d.subtitle), body: text(d.body) };
    var result = DianaParse.parse(input, { accounts: activeAccounts(), settings: settings });
    var category = null;
    if (result.kind === 'transaction') {
      category = DianaCategorize.categorize({
        type: result.type_hint, direction: result.direction, amount: result.amount,
        merchant_norm: DianaUtil.normalizeMerchant(result.merchant_raw),
        text: [input.title, input.subtitle, input.body].join(' ')
      }, catCtx(settings));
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
    ping: ping, capture: capture, captureQueued: captureQueued, processQueued: processQueued, bootstrap: bootstrap, txList: txList, txCreate: txCreate,
    rawList: rawList, parserTest: parserTest, accountUpsert: accountUpsert, settingsUpdate: settingsUpdate,
    slimTx: slimTx, categoriesById: categoriesById
  };
})();
