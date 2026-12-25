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
