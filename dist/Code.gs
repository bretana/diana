/**
 * Diana 0.1.0 — FILE HASIL BUNDEL, jangan diedit langsung.
 * Sumber: folder backend/ di repo. Dibuat oleh tools/bundle.js.
 * Tempel seluruh isi file ini ke Code.gs di editor Apps Script.
 */

// ===== core/categorize.js =====
/**
 * Diana — kategorisasi (Bagian 8.7).
 * Fase 0: lapisan tipe sistem, gaji, KeywordRules, default.
 * Fase 1 menambah MerchantRules (lapisan 1), konteks ojol/belanja (lapisan 2), aturan transfer ke orang.
 *
 * categorize({type, direction, amount, merchant_norm, text}, {keywordRules, settings})
 *   -> { category_id, category_source, confidence }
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

    if (tx.direction === 'in' && tx.type !== 'refund') {
      if (isSalary(hay, tx.amount || 0, settings)) return r('gaji', 'keyword', 0.9);
      var ki = matchKeyword(hay, ctx.keywordRules, ctx.incomeCategoryIds);
      if (ki && (!ctx.incomeCategoryIds || ctx.incomeCategoryIds.indexOf(ki.category_id) >= 0)) return r(ki.category_id, 'keyword', 0.75);
      return r('hadiah', 'default', 0.2);
    }

    var k = matchKeyword(hay, ctx.keywordRules, ctx.expenseCategoryIds);
    if (k) return r(k.category_id, 'keyword', 0.75);
    return r('lain', 'default', 0.2);
  }

  return { categorize: categorize, matchKeyword: matchKeyword, keywordMatches: keywordMatches };
})();

// ===== core/parse.js =====
/**
 * Diana — parser notifikasi (Bagian 8.1 langkah 3 & 8.2).
 * PURE. Fase 0: hanya parser generik. Template per app (ParserTemplates) masuk di Fase 1
 * dan diisi dari teks notifikasi ASLI di Raw Inbox, bukan dikarang.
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
      if (/pembayaran kartu kredit|bayar kartu kredit|tagihan kartu kredit/.test(t)) return { type_hint: 'transfer_internal', counterpart_hint: 'bca_cc' };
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
 * Diana — periode budget.
 * Fase 0: hanya aturan fallback tanggal gajian (default 25). Deteksi gaji (mulai periode lebih awal,
 * tab Periods) ditambahkan di Fase 2 sesuai Bagian 9.1.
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

  return { fallbackFor: fallbackFor, progress: progress, previous: previous, MONTHS: MONTHS };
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
      ['installment_plan_id', 'str'], ['is_large_oneoff', 'bool'], ['exclude_from_avg', 'bool'], ['note', 'str']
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
      ['category_id', 'str'], ['limit', 'int'], ['active', 'bool'], ['updated_at', 'dt']
    ],
    Periods: [
      ['id', 'str'], ['start_at', 'dt'], ['end_at', 'dt'], ['start_reason', 'str'], ['salary_tx_id', 'str']
    ],
    AlertsSent: [
      ['period_id', 'str'], ['category_id', 'str'], ['threshold', 'int'], ['sent_at', 'dt']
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
    salary_window_start_day: '20',
    payday_fallback_day: '25',
    alert_thresholds: '80,100',
    large_oneoff_threshold: '1000000',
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
      split_parent_id: '',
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
      .sort(function (a, b) { return b.amount - a.amount; })
      .slice(0, 5);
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
  'raw.list': { fn: function (d) { return Api.rawList(d); } },
  'parser.test': { fn: function (d) { return Api.parserTest(d); } },
  'account.upsert': { write: true, fn: function (d) { return Api.accountUpsert(d); } },
  'settings.get': { fn: function () { return { data: Repo.settings() }; } },
  'settings.update': { write: true, fn: function (d) { return Api.settingsUpdate(d); } }
};

var LOCK_WAIT_MS_ = 25000;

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
    if (!sh) throw userError('not_setup');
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

  /** Semua baris (objek bertipe). Di-cache selama satu request. */
  function all(table) {
    if (cache_[table]) return cache_[table];
    var sh = sheet(table);
    var last = sh.getLastRow();
    var h = header(table);
    var out = [];
    if (last >= 2) {
      var values = sh.getRange(2, 1, last - 1, h.length).getValues();
      for (var i = 0; i < values.length; i++) {
        if (values[i].join('') === '') continue;
        out.push(rowToObj(table, h, values[i], i + 2));
      }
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
    delete cache_[table];
    return obj;
  }

  function findBy(table, field, value) {
    var rows = all(table);
    for (var i = 0; i < rows.length; i++) if (rows[i][field] === value) return rows[i];
    return null;
  }

  /** Perbarui baris dengan field kunci (default 'id'). Kembalikan objek baru. */
  function update(table, keyValue, patch, keyField) {
    keyField = keyField || 'id';
    var current = findBy(table, keyField, keyValue);
    if (!current) throw userError('not_found');
    var next = {};
    for (var k in current) next[k] = current[k];
    for (var p in patch) next[p] = patch[p];
    var h = header(table);
    sheet(table).getRange(current._row, 1, 1, h.length).setValues([objToRow(table, h, next)]);
    delete cache_[table];
    return next;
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

  function resetRequestCache() { cache_ = {}; headers_ = {}; }

  return {
    all: all, tail: tail, insert: insert, update: update, findBy: findBy, newId: newId,
    settings: settings, setSetting: setSetting, audit: audit, logError: logError, sha256Hex: sha256Hex,
    readCacheGet: readCacheGet, readCachePut: readCachePut, readCacheBust: readCacheBust,
    resetRequestCache: resetRequestCache, userError: userError, strip: strip,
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
  if (!Repo.all('Categories').length) DianaSchema.seed.categories.forEach(function (c) { Repo.insert('Categories', c); });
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
