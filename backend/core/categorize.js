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
