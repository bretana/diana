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
