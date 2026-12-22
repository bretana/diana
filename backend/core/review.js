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
