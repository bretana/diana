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
