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
