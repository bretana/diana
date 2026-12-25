'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCore } = require('../tools/gas-mock');
const F = require('./fixtures/notifications');

const core = loadCore();
const { DianaParse, DianaUtil, DianaSchema, DianaPeriod, DianaCategorize, DianaTx, DianaTelegram } = core;
const plain = o => JSON.parse(JSON.stringify(o));

const accounts = DianaSchema.seed.accounts.map(a => Object.assign({ active: true }, a));
const settings = Object.assign({}, DianaSchema.seed.settings);
const ctx = { accounts, settings };
const parse = n => plain(DianaParse.parse(n, ctx));

test('nominal: format umum', () => {
  const cases = [
    ['Bayar Rp25.000', 25000], ['Bayar Rp 25.000,00', 25000], ['Bayar Rp1.250.000', 1250000],
    ['Bayar IDR 25,000', 25000], ['Bayar Rp. 7.500', 7500], ['Bayar Rp100000', 100000], ['Bayar Rp 25,00', 25]
  ];
  for (const [text, expected] of cases) assert.equal(DianaParse.parseAmount(text).amount, expected, text);
});

test('nominal: saldo dipisah dari nominal transaksi', () => {
  const r = DianaParse.parseAmount('Transfer Rp50.000 ke ANDI berhasil. Sisa saldo Rp1.200.000');
  assert.equal(r.amount, 50000);
  assert.equal(r.balance_after, 1200000);
  // "isi saldo Rp.." bukan saldo akhir
  assert.equal(DianaParse.parseAmount('Isi saldo Rp100.000 berhasil').amount, 100000);
});

test('status', () => {
  assert.equal(DianaParse.detectStatus('Transfer Rp500.000 ke BUDI sedang diproses').status, 'pending');
  assert.equal(DianaParse.detectStatus('Transfer berhasil').status, 'success');
  assert.equal(DianaParse.detectStatus('Transaksi gagal').status, 'failed');
  assert.equal(DianaParse.detectStatus('Permintaan berhasil diproses').status, 'success');
  const none = DianaParse.detectStatus('Debit Rp25.000 QRIS');
  assert.equal(none.status, 'success');
  assert.equal(none.explicit, false);
});

test('arah', () => {
  assert.equal(parse(F.F1).direction, 'out');
  assert.equal(parse(F.F2).direction, 'out');
  assert.equal(parse(F.F12).direction, 'in');
  assert.equal(parse(F.F15).direction, 'in');
  assert.equal(parse(F.F11).direction, 'out');
  // "Terima kasih" tidak dianggap uang masuk
  assert.equal(DianaParse.detectDirection('', 'Pembayaran Rp10.000 berhasil. Terima kasih').direction, 'out');
  // konflik: diputuskan dari judul, tetap ditandai
  const f5 = parse(F.F5);
  assert.equal(f5.direction, 'in');
  assert.equal(f5.direction_conflict, true);
});

test('merchant', () => {
  assert.equal(parse(F.F1).merchant_raw, 'KOPI SEJAHTERA');
  assert.equal(parse(F.F13).merchant_raw, 'TOKO ELEKTRONIK');
  assert.equal(parse(F.F11).merchant_raw, 'BUDI');
  assert.equal(parse(F.F12).merchant_raw, 'PT CONTOH JAYA GAJI');
  assert.equal(parse(F.F15).merchant_raw, 'TOKO ONLINE');
  assert.equal(DianaUtil.normalizeMerchant('QRIS PT. Kopi  Sejahtera!'), 'KOPI SEJAHTERA');
});

test('filter OTP & promo', () => {
  assert.equal(parse(F.F8).kind, 'ignored');
  assert.equal(parse(F.F9).kind, 'ignored');
  assert.equal(parse({ source_app: 'myBCA', title: 'Info', body: 'Selamat datang di myBCA' }).kind, 'ignored');
});

test('akun dari source_app; myBCA kartu kredit -> bca_cc', () => {
  assert.equal(parse(F.F1).account_id, 'bca');
  assert.equal(parse(F.F2).account_id, 'bca');
  assert.equal(parse(F.F13).account_id, 'kredivo');
  const cc = parse({ source_app: 'myBCA', title: 'Transaksi Kartu Kredit', body: 'Pembelian dengan Kartu Kredit Rp150.000 di TOKO A berhasil' });
  assert.equal(cc.account_id, 'bca_cc');
  assert.equal(cc.direction, 'out');
});

test('app konteks & Shopee berperan ganda', () => {
  assert.equal(parse(F.F6).kind, 'context');
  assert.equal(parse({ source_app: 'Shopee', title: 'Pesanan', body: 'Pembayaran Rp80.000 untuk pesanan berhasil' }).kind, 'context');
  const sp = parse({ source_app: 'Shopee', title: 'ShopeePay', body: 'Pembayaran ShopeePay Rp80.000 berhasil' });
  assert.equal(sp.kind, 'transaction');
  assert.equal(sp.account_id, 'shopeepay');
});

test('app tidak terdaftar & nominal tak terbaca -> failed', () => {
  assert.equal(parse({ source_app: 'BankX', title: 't', body: 'Bayar Rp10.000 berhasil' }).reason, 'unknown_app');
  const r = parse({ source_app: 'Jago', title: 'Info', body: 'Saldo kamu Rp200.000' });
  assert.equal(r.kind, 'failed');
  assert.equal(r.reason, 'no_amount');
});

test('tipe khusus', () => {
  assert.equal(parse(F.F4).type_hint, 'transfer_internal');
  assert.equal(parse(F.F4).counterpart_hint, 'gopay');
  assert.equal(parse(F.F14).type_hint, 'transfer_internal');
  assert.equal(parse(F.F14).counterpart_hint, 'kredivo');
  assert.equal(parse(F.F15).type_hint, 'refund');
  assert.equal(parse({ source_app: 'Jago', title: 'Biaya', body: 'Biaya admin Rp2.500 telah didebit' }).type_hint, 'fee');
  assert.equal(parse({ source_app: 'myBCA', title: 'Tarik', body: 'Tarik tunai Rp500.000 berhasil' }).counterpart_hint, 'cash');
  assert.equal(parse(F.F10).status, 'pending');
});

test('nominal ketikan (manual/Telegram)', () => {
  const cases = [['25000', 25000], ['25.000', 25000], ['2rb', 2000], ['100k', 100000], ['1,5jt', 1500000],
    ['1.5jt', 1500000], ['1.500rb', 1500000], ['Rp 25.000,00', 25000], ['abc', null], ['0', null],
    ['25,000', 25000], ['2k', 2000], ['1.5m', 1500000], ['2M', 2000000]];
  for (const [t, e] of cases) assert.equal(DianaUtil.parseAmountText(t), e, t);
});

test('Telegram: format pesan lama', () => {
  assert.deepEqual(plain(DianaTelegram.parseMessage('ngopi 25000', accounts)), { account_id: 'cash', description: 'ngopi', amount: 25000 });
  assert.deepEqual(plain(DianaTelegram.parseMessage('parkir 2rb', accounts)), { account_id: 'cash', description: 'parkir', amount: 2000 });
  assert.deepEqual(plain(DianaTelegram.parseMessage('gopay parkir 5000', accounts)), { account_id: 'gopay', description: 'parkir', amount: 5000 });
  assert.deepEqual(plain(DianaTelegram.parseMessage('bensin 100 k', accounts)), { account_id: 'cash', description: 'bensin', amount: 100000 });
  assert.equal(DianaTelegram.parseMessage('ngopi', accounts).error, 'no_amount');
});

test('kategorisasi: keyword, gaji, default, tipe sistem', () => {
  const kctx = { settings, keywordRules: DianaSchema.seed.keywordRules };
  assert.equal(DianaCategorize.categorize({ type: 'expense', direction: 'out', merchant_norm: 'SPBU PERTAMINA 34', text: '' }, kctx).category_id, 'bensin');
  assert.equal(DianaCategorize.categorize({ type: 'expense', direction: 'out', merchant_norm: 'NGOPI', text: '' }, kctx).confidence, 0.75);
  const d = DianaCategorize.categorize({ type: 'expense', direction: 'out', merchant_norm: 'KOPI SEJAHTERA', text: '' }, kctx);
  assert.equal(d.category_id, 'lain');
  assert.equal(d.confidence, 0.2);
  assert.equal(DianaCategorize.categorize({ type: 'income', direction: 'in', amount: 8500000, merchant_norm: 'CONTOH JAYA GAJI', text: '' }, kctx).category_id, 'gaji');
  assert.equal(DianaCategorize.categorize({ type: 'transfer_internal', direction: 'out' }, kctx).category_id, 'transfer_internal');
  // "BP" sebagai kata utuh, bukan bagian kata lain
  assert.equal(DianaCategorize.categorize({ type: 'expense', direction: 'out', merchant_norm: 'BPJS KESEHATAN', text: '' }, kctx).category_id, 'lain');
});

test('periode fallback tanggal 25', () => {
  const a = DianaPeriod.fallbackFor('2026-12-20T09:00:00+07:00', 25);
  assert.equal(a.id, 'P2026-11');
  assert.equal(a.label, '25 Nov – 24 Dec');
  const b = DianaPeriod.fallbackFor('2026-12-25T00:00:00+07:00', 25);
  assert.equal(b.id, 'P2026-12');
  assert.equal(b.label, '25 Dec – 24 Jan');
  assert.equal(b.days, 31);
  // 24 Des 23:59 WIB = 16:59 UTC -> masih periode November
  assert.equal(DianaPeriod.fallbackFor('2026-12-24T16:59:00Z', 25).id, 'P2026-11');
  assert.equal(DianaPeriod.fallbackFor('2027-01-10T10:00:00+07:00', 25).id, 'P2026-12');
  assert.deepEqual(plain(DianaPeriod.progress(b, '2026-12-30T10:00:00+07:00')), { day: 6, days: 31, remaining: 26 });
});

test('build transaksi: integer rupiah & flag pengeluaran besar', () => {
  const base = { id: 'tx_1', now: '2026-12-20T10:00:00+07:00', direction: 'out', type: 'expense', source: 'manual', confidence: 1 };
  assert.throws(() => DianaTx.build(Object.assign({}, base, { amount: 2500.5 }), settings));
  assert.throws(() => DianaTx.build(Object.assign({}, base, { amount: -1 }), settings));
  const big = DianaTx.build(Object.assign({}, base, { amount: 1000000 }), settings);
  assert.equal(big.is_large_oneoff, true);
  assert.equal(big.exclude_from_avg, true);
  assert.equal(big.period_id, 'P2026-11');
  assert.equal(big.status, 'confirmed');
});

test('ringkasan & saldo seharusnya (aset dan utang)', () => {
  const period = DianaPeriod.fallbackFor('2026-12-26T10:00:00+07:00', 25);
  const mk = (o) => Object.assign({ period_id: period.id, status: 'confirmed', occurred_at: '2026-12-26T09:00:00+07:00' }, o);
  const txs = [
    mk({ account_id: 'cash', direction: 'out', type: 'expense', amount: 25000, category_id: 'makan' }),
    mk({ account_id: 'bca', direction: 'in', type: 'income', amount: 8500000, category_id: 'gaji' }),
    mk({ account_id: 'bca', direction: 'out', type: 'transfer_internal', amount: 100000, category_id: 'transfer_internal' }),
    mk({ account_id: 'kredivo', direction: 'out', type: 'expense', amount: 300000, category_id: 'lain' }),
    mk({ account_id: 'cash', direction: 'out', type: 'expense', amount: 99000, category_id: 'makan', status: 'pending' }),
    mk({ account_id: 'dana', direction: 'in', type: 'refund', amount: 5000, category_id: 'makan' })
  ];
  const s = plain(DianaTx.summary(txs, period, '2026-12-26T12:00:00+07:00'));
  assert.equal(s.out, 25000 + 300000 - 5000);
  assert.equal(s.in, 8500000);
  assert.equal(s.pending, 1);
  assert.equal(s.top_categories[0].category_id, 'lain');
  const cash = { id: 'cash', opening_balance: 200000, opening_date: '2026-12-01T00:00:00+07:00', is_liability: false };
  assert.equal(DianaTx.expectedBalance(cash, txs), 175000);
  const kred = { id: 'kredivo', opening_balance: 1000000, opening_date: '2026-12-01T00:00:00+07:00', is_liability: true };
  assert.equal(DianaTx.expectedBalance(kred, txs), 1300000);
});

test('seed keyword: minimarket kalah dari keyword produk', () => {
  const kctx = { settings, keywordRules: DianaSchema.seed.keywordRules };
  assert.equal(DianaCategorize.categorize({ type: 'expense', direction: 'out', merchant_norm: 'INDOMARET 123', text: '' }, kctx).category_id, 'belanja_pribadi');
  assert.equal(DianaCategorize.categorize({ type: 'expense', direction: 'out', merchant_norm: 'MIXUE INDOMARET', text: '' }, kctx).category_id, 'makan');
});

test('findCrossAppMatch: same account/direction/amount from another app within the window', () => {
  const m = (min) => new Date(Date.UTC(2026, 11, 20, 2, min)).toISOString();
  const pr = (amount, account_id = 'bca', direction = 'out') => ({ amount, account_id, direction });
  const raws = [
    { source_app: 'myBCA', parse_status: 'parsed', transaction_id: 't1', received_at: m(0), parse_result_json: pr(50) },
    { source_app: 'myBCA', parse_status: 'parsed', transaction_id: 't2', received_at: m(0), parse_result_json: pr(50, 'bca_cc') }
  ];
  const cand = (o) => Object.assign({ source_app: 'mBCA', account_id: 'bca', direction: 'out', amount: 50, received_at: m(1) }, o);
  const find = DianaTx.findCrossAppMatch;
  assert.equal(find(cand(), raws, 180000), 't1');
  assert.equal(find(cand({ source_app: 'myBCA' }), raws, 180000), null);   // same app = real repeat
  assert.equal(find(cand({ amount: 51 }), raws, 180000), null);
  assert.equal(find(cand({ direction: 'in' }), raws, 180000), null);
  assert.equal(find(cand({ received_at: m(5) }), raws, 180000), null);    // outside window
  assert.equal(find(cand({ account_id: 'bca_cc' }), raws, 180000), 't2'); // credit card stays separate from bca
  // t1 already has an mBCA notice -> not matched again
  const linked = raws.concat([{ source_app: 'mBCA', parse_status: 'duplicate', transaction_id: 't1', received_at: m(1), parse_result_json: pr(50) }]);
  assert.equal(find(cand(), linked, 180000), null);
});

test('templates: amounts as banks write them', () => {
  const { DianaTemplates } = core;
  for (const [s, v] of [['50,000.00', 50000], ['50.00', 50], ['25.000', 25000], ['1.250.000', 1250000], ['25.000,00', 25000], ['1.000', 1000]]) {
    assert.equal(DianaTemplates.amountOf(s), v, s);
  }
  const tpls = DianaTemplates.effective([{ id: 'tpl_ovo_topup_fee', active: 'false', match_regex: 'x', source_app: 'OVO' }]);
  assert.ok(!tpls.some(t => t.id === 'tpl_ovo_topup_fee'), 'sheet row overrides (switches off) a builtin');
  const r = plain(DianaParse.parse({ source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 50,000.00 at Payment.' },
    Object.assign({ templates: DianaTemplates.effective([]) }, ctx)));
  assert.equal(r.amount, 50000);
  assert.equal(r.direction, 'out');
  assert.equal(r.bank_category, 'Payment');
  assert.equal(r.template_id, 'tpl_mybca_spent');
});

test('templates: BCA incoming money (real texts, 22 Dec 2026) is "in", not spending', () => {
  const { DianaTemplates } = core;
  const opts = Object.assign({ templates: DianaTemplates.effective([]) }, ctx);
  const my = plain(DianaParse.parse({ source_app: 'myBCA', title: 'Financial Diary', body: 'You received IDR 30,540,592.00 from ****IVO ****NCE *N at Account Transfer category.' }, opts));
  assert.equal(my.template_id, 'tpl_mybca_received');
  assert.equal(my.direction, 'in');
  assert.equal(my.amount, 30540592);
  assert.equal(my.type_hint, 'income');
  assert.equal(my.merchant_raw, '****IVO ****NCE *N');
  assert.equal(my.bank_category, 'Account Transfer');
  const mb = plain(DianaParse.parse({ source_app: 'BCA mobile', title: 'BCA mobile', body: 'Financial Diary: Pemasukan sebesar IDR 30,540,592.00 dari ****IVO ****NCE *N di kategori Transfer Rekening.' }, opts));
  assert.equal(mb.template_id, 'tpl_mbca_pemasukan');
  assert.equal(mb.direction, 'in');
  assert.equal(mb.amount, 30540592);
  assert.equal(mb.bank_category, 'Transfer Rekening');
});

test('context: service, merchant and category from the text', () => {
  const { DianaMatch } = core;
  assert.deepEqual(plain(DianaMatch.contextInfo('Gojek', F.F6.body)), { service: 'GoFood', merchant: 'Warung Bu Sri', category_id: 'makan' });
  assert.equal(DianaMatch.contextInfo('Grab', 'GrabBike Rp15.000').category_id, 'transport');
  assert.equal(DianaMatch.contextInfo('Tokopedia', 'Pembayaran Rp99.000').category_id, null);
});

// ---------------------------------------------------------------- Phase 2: periods, budgets, health
{
  const { loadCore } = require('../tools/gas-mock');
  const c = loadCore();
  const S = { salary_window_start_day: '20', payday_fallback_day: '25', alert_thresholds: '80,100', silence_days: '4' };

  test('period: fallback 25th; salary on the 23rd starts the period early; salary after the 25th does not', () => {
    const P = c.DianaPeriod;
    assert.equal(P.resolve([], '2026-12-22T10:00:00+07:00', S).label, '25 Nov – 24 Dec');
    const sal = { id: 't1', category_id: 'gaji', direction: 'in', status: 'confirmed', occurred_at: '2026-12-23T09:00:00+07:00' };
    const row = P.salaryStart(sal, [], S);
    assert.equal(row.start_reason, 'salary_detected');
    assert.equal(P.resolve([row], '2026-12-23T10:00:00+07:00', S).label, '23 Dec – 24 Jan');
    assert.equal(P.resolve([row], '2026-12-22T10:00:00+07:00', S).label, '25 Nov – 23 Dec'); // ends 23 Dec 08:59
    // a second salary in the same window does not start another period
    assert.equal(P.salaryStart(Object.assign({}, sal, { id: 't2', occurred_at: '2026-12-24T09:00:00+07:00' }), [row], S), null);
    // salary on the 26th: period already started on the 25th
    assert.equal(P.salaryStart(Object.assign({}, sal, { occurred_at: '2026-12-26T09:00:00+07:00' }), [], S), null);
    // salary on the 19th: outside the window
    assert.equal(P.salaryStart(Object.assign({}, sal, { occurred_at: '2026-12-19T09:00:00+07:00' }), [], S), null);
    // a manual start mid-month is an extra boundary
    const man = { start_at: '2026-12-10T00:00:00+07:00', start_reason: 'manual' };
    assert.equal(P.resolve([man], '2026-12-12T10:00:00+07:00', S).label, '10 Dec – 24 Dec');
    assert.equal(P.previousOf([man], P.resolve([man], '2026-12-12T10:00:00+07:00', S), S).label, '25 Nov – 9 Dec');
  });

  test('budget: usage counts expense + fee − refund; transfers, void and pending excluded', () => {
    const B = c.DianaBudget;
    const t = (o) => Object.assign({ period_id: 'P', status: 'confirmed', direction: 'out', type: 'expense', category_id: 'makan' }, o);
    const use = B.usage([
      t({ amount: 100000 }), t({ amount: 5000, type: 'fee', category_id: 'biaya_bank' }),
      t({ amount: 20000, direction: 'in', type: 'refund' }), t({ amount: 50000, type: 'transfer_internal', category_id: 'transfer_internal' }),
      t({ amount: 70000, status: 'void' }), t({ amount: 9000, status: 'pending' }), t({ amount: 30000, status: 'needs_review' }),
      t({ amount: 999, period_id: 'Q' })
    ], 'P', [{ period_id: 'P', category_id: 'cicilan', amount: 250000 }]);
    assert.equal(use.by_category.makan, 110000);
    assert.equal(use.by_category.biaya_bank, 5000);
    assert.equal(use.by_category.cicilan, 250000);
    assert.equal(use.uncategorised, 30000);
    assert.equal(use.total, 365000);
  });

  test('budget alerts: 80% and 100% once per period; cleared when usage drops; texts', () => {
    const B = c.DianaBudget;
    const budgets = [{ category_id: 'bensin', limit: 1000000, active: true }];
    let r = B.check({ by_category: { bensin: 800000 } }, budgets, [], 'P', S);
    assert.deepEqual([...r.send.map(a => a.threshold)], [80]);
    const sent = [{ period_id: 'P', category_id: 'bensin', threshold: 80, _row: 2 }];
    assert.equal(B.check({ by_category: { bensin: 850000 } }, budgets, sent, 'P', S).send.length, 0);
    r = B.check({ by_category: { bensin: 1150000 } }, budgets, sent, 'P', S);
    assert.deepEqual([...r.send.map(a => a.threshold)], [100]);
    r = B.check({ by_category: { bensin: 500000 } }, budgets, sent, 'P', S);
    assert.equal(r.clear.length, 1);
    assert.equal(B.alertText({ category_id: 'bensin', threshold: 80, used: 800000, limit: 1000000 }, { name: 'Fuel', icon: '⛽' }, 9),
      '⛽ Fuel 80%: Rp800K of Rp1M. Rp200K left for 9 days.');
    assert.equal(B.alertText({ category_id: 'makan', threshold: 100, used: 2150000, limit: 2000000 }, { name: 'Food', icon: '🍜' }, 3),
      '🚨 Food over budget by Rp150K (Rp2.15M / Rp2M).');
  });

  test('health: usually-active app silent for 4+ days is red; failures make yellow/red', () => {
    const H = c.DianaHealth;
    const now = '2026-12-22T12:00:00+07:00';
    const day = (d) => new Date(Date.parse(now) - d * 86400000).toISOString();
    const raws = [];
    for (let i = 5; i < 20; i++) raws.push({ source_app: 'myBCA', received_at: day(i), parse_status: 'parsed' });
    raws.push({ source_app: 'OVO', received_at: day(1), parse_status: 'failed' });
    const apps = H.apps(['myBCA', 'OVO', 'Kredivo'], raws, now, S);
    const by = Object.fromEntries(apps.map(a => [a.app, a]));
    assert.equal(by.myBCA.status, 'red');
    assert.equal(by.OVO.status, 'yellow');
    assert.equal(by.Kredivo.status, 'grey');
    const text = H.digest({ review: 2, failed24: ['OVO'], health: apps, alerts: [] }, S);
    assert.match(text, /2 transactions to review/);
    assert.match(text, /No notifications from myBCA for 5 days/);
    assert.equal(H.digest({ review: 0, failed24: [], health: [], alerts: [] }, S), null);
  });
}

// ---------------------------------------------------------------- Phase 3: reconciliation & instalments
test('Phase 3: difference direction and resolutions for assets and debts', () => {
  const { DianaRecon } = core;
  const bca = { id: 'bca', type: 'bank', is_liability: false };
  const kred = { id: 'kredivo', type: 'paylater', is_liability: true };
  const cash = { id: 'cash', type: 'cash', is_liability: false };
  assert.equal(DianaRecon.diffDirection(bca, -5000), 'out');   // less money than recorded
  assert.equal(DianaRecon.diffDirection(bca, 5000), 'in');
  assert.equal(DianaRecon.diffDirection(kred, 5000), 'out');   // more debt than recorded = spending
  assert.equal(DianaRecon.diffDirection(kred, -5000), 'in');   // less debt = payment/refund
  assert.deepEqual([...DianaRecon.options(cash, -2000, true)], ['missing', 'fee', 'cash', 'adjustment', 'opening']);
  assert.deepEqual([...DianaRecon.options(bca, 2000, false)], ['missing', 'adjustment']);
  const fee = plain(DianaRecon.resolutionTx(bca, -6500, { kind: 'fee' }));
  assert.deepEqual([fee.type, fee.direction, fee.amount, fee.category_id], ['fee', 'out', 6500, 'biaya_bank']);
  const adj = plain(DianaRecon.resolutionTx(kred, -1000, { kind: 'adjustment' }));
  assert.deepEqual([adj.type, adj.direction, adj.category_id], ['adjustment', 'in', 'penyesuaian']);
  assert.throws(() => DianaRecon.resolutionTx(bca, 3000, { kind: 'fee' }));
  assert.equal(DianaRecon.resolutionTx(bca, 3000, { kind: 'opening' }), null);
});

test('Phase 3: an edit before a check re-opens it and falls back to the previous check', () => {
  const { DianaRecon } = core;
  const recons = [
    { account_id: 'bca', at: '2026-12-06T10:00:00+07:00', status: 'matched', actual_balance: 100 },
    { account_id: 'bca', at: '2026-12-13T10:00:00+07:00', status: 'resolved', actual_balance: 200 },
    { account_id: 'ovo', at: '2026-12-13T10:00:00+07:00', status: 'matched', actual_balance: 5 }
  ];
  const r = DianaRecon.reopen('bca', recons, '2026-12-10T08:00:00+07:00');
  assert.equal(r.reopen.length, 1);
  assert.equal(r.base.actual_balance, 100);
  assert.equal(DianaRecon.reopen('bca', recons, '2026-12-01T08:00:00+07:00').base, null);
  const t = { amount: 10, account_id: 'bca', direction: 'out', status: 'confirmed', occurred_at: '2026-12-10T08:00:00+07:00' };
  assert.equal(DianaRecon.affectsBalance(t, Object.assign({}, t, { category_id: 'x' })), false);
  assert.equal(DianaRecon.affectsBalance(t, Object.assign({}, t, { amount: 11 })), true);
  assert.equal(DianaRecon.affectsBalance(t, Object.assign({}, t, { status: 'void' })), true);
});

test('Phase 3 acceptance: Rp3M in 3 months = Rp1M per period for 3 periods; interest spread in Bank Fees', () => {
  const { DianaRecon, DianaBudget } = core;
  const parent = { id: 'tx_1', amount: 3000000, account_id: 'kredivo', category_id: 'belanja_pribadi' };
  const r = plain(DianaRecon.installmentPlan({ id: 'ip_1', parent, months: 3, total_payable: 3150001, first_period_id: 'P2026-12' }));
  assert.equal(r.plan.interest_fee_total, 150001);
  const per = (pid, cat) => r.charges.filter(c => c.period_id === pid && c.category_id === cat).reduce((s, c) => s + c.amount, 0);
  assert.deepEqual(['P2026-12', 'P2027-01', 'P2027-02'].map(p => per(p, 'belanja_pribadi')), [1000000, 1000000, 1000000]);
  assert.deepEqual(['P2026-12', 'P2027-01', 'P2027-02'].map(p => per(p, 'biaya_bank')), [50001, 50000, 50000]);
  assert.equal(per('P2027-03', 'belanja_pribadi'), 0);
  // budget usage counts the charge, not the parent
  const txs = [{ period_id: 'P2027-01', status: 'confirmed', direction: 'out', type: 'installment_parent', amount: 3000000, category_id: 'belanja_pribadi' }];
  assert.equal(DianaBudget.usage(txs, 'P2027-01', r.charges).by_category.belanja_pribadi, 1000000);
  assert.throws(() => DianaRecon.installmentPlan({ id: 'x', parent, months: 1, first_period_id: 'P2026-12' }));
  assert.throws(() => DianaRecon.installmentPlan({ id: 'x', parent, months: 3, total_payable: 100, first_period_id: 'P2026-12' }));
  assert.equal(DianaRecon.addMonths('P2026-12-03', 2), 'P2027-02');
});

// ---------------------------------------------------------------- Phase 4
const { DianaInsights } = core;
const tx4 = (o) => Object.assign({ status: 'confirmed', direction: 'out', type: 'expense', account_id: 'bca', category_id: 'makan', merchant_raw: '', merchant_norm: '' }, o, o.merchant_raw ? { merchant_norm: DianaUtil.normalizeMerchant(o.merchant_raw) } : {});

test('Phase 4: projection = spent + daily average × days left; one-offs stay out of the average', () => {
  const now = '2026-12-04T20:00:00+07:00';
  const p = DianaPeriod.fallbackFor(now, 25); // 25 Nov – 24 Dec, 30 days, today is day 10
  p.progress = DianaPeriod.progress(p, now);
  assert.equal(p.progress.day, 10);
  const txs = [];
  for (let d = 0; d < 10; d++) txs.push(tx4({ id: 'a' + d, amount: 50000, occurred_at: new Date(Date.parse('2026-11-25T12:00:00+07:00') + d * 86400000).toISOString(), period_id: p.id }));
  txs.push(tx4({ id: 'big', amount: 2000000, is_large_oneoff: true, exclude_from_avg: true, occurred_at: '2026-11-30T10:00:00+07:00', period_id: p.id, merchant_raw: 'Laptop' }));
  txs.push(tx4({ id: 'small', amount: 12000, occurred_at: '2026-12-01T09:00:00+07:00', period_id: p.id, merchant_raw: 'Kopi' }));
  txs.push(tx4({ id: 'sal', direction: 'in', type: 'income', category_id: 'gaji', amount: 10000000, occurred_at: '2026-11-25T08:00:00+07:00', period_id: p.id }));
  txs.push(tx4({ id: 'void', amount: 999999, status: 'void', occurred_at: '2026-11-26T08:00:00+07:00', period_id: p.id }));
  const x = plain(DianaInsights.compute({ txs, charges: [], cats: {}, period: p, previous: DianaPeriod.previous(p, 25), isCurrent: true, now, budgetLimits: { makan: 3000000 }, settings }));
  assert.equal(x.totals.out, 500000 + 2000000 + 12000);
  assert.equal(x.totals.in, 10000000);
  assert.equal(x.totals.ratio, 25);
  assert.equal(x.daily.average, Math.round(512000 / 10));
  assert.equal(x.daily.remaining, 20);
  assert.equal(x.daily.projection, 2512000 + Math.round(512000 / 10) * 20);
  assert.deepEqual(x.large.map(l => l.id), ['big']);
  assert.equal(x.small.count, 1); // only the Rp12,000 coffee is under Rp30,000
  assert.equal(x.top_merchants.length, 2); // 'Food' (category name for empty merchants) and Kopi; the laptop is a one-off
  assert.equal(x.week.weekday_days + x.week.weekend_days, 10);
  assert.equal(x.daily.budget_total, 3000000);
  assert.equal(x.daily.budget_projection, 2512000 + Math.round(512000 / 10) * 20); // every row here is Food
  assert.ok(/end the period near/.test(DianaInsights.projectionLine(x)));
});

test('Phase 4: subscriptions = same merchant, amount ±5%, about monthly, at least twice', () => {
  const now = '2026-12-22T21:00:00+07:00';
  const txs = [
    tx4({ id: 'n1', amount: 186000, merchant_raw: 'NETFLIX', occurred_at: '2026-10-25T03:00:00+07:00' }),
    tx4({ id: 'n2', amount: 186000, merchant_raw: 'NETFLIX', occurred_at: '2026-11-25T03:00:00+07:00' }),
    tx4({ id: 's1', amount: 54990, merchant_raw: 'SPOTIFY', occurred_at: '2026-11-20T03:00:00+07:00' }),
    tx4({ id: 'c1', amount: 25000, merchant_raw: 'KOPI', occurred_at: '2026-11-10T09:00:00+07:00' }),
    tx4({ id: 'c2', amount: 25000, merchant_raw: 'KOPI', occurred_at: '2026-11-24T09:00:00+07:00' }),
    tx4({ id: 'c3', amount: 25000, merchant_raw: 'KOPI', occurred_at: '2026-12-10T09:00:00+07:00' }),
    tx4({ id: 'p1', amount: 50000, merchant_raw: 'Payment', occurred_at: '2026-11-01T09:00:00+07:00' }),
    tx4({ id: 'p2', amount: 50000, merchant_raw: 'Payment', occurred_at: '2026-12-01T09:00:00+07:00' })
  ];
  const subs = plain(DianaInsights.subscriptions(txs, now, settings, {}));
  assert.deepEqual(subs.map(s => s.merchant), ['NETFLIX']); // Spotify once, coffee twice a month, generic BCA "Payment" ignored
  assert.equal(subs[0].every_days, 31);
  assert.equal(subs[0].days_until, 3); // 25 Dec
  assert.equal(DianaInsights.subscriptionReminders(subs, 3)[0], '🔁 NETFLIX Rp186,000 is due in 3 days (25 Dec).');
});

test('Safe to spend: cash − card debt − bills due before payday (card bills and excluded accounts left out)', () => {
  const { DianaSafe } = core;
  const period = { start_at: '2026-12-22T00:00:00+07:00', days: 34 };
  const now = '2026-12-22T16:00:00+07:00';
  const accounts = [
    { id: 'bca', name: 'BCA', is_liability: false, active: true, balance: 10000000 },
    { id: 'gopay', name: 'GoPay', is_liability: false, active: true, balance: 50000 },
    { id: 'bca_tapres', name: 'BCA Tapres', is_liability: false, active: true, balance: 886804 },
    { id: 'bca_cc', name: 'BCA Credit Card', is_liability: true, active: true, balance: 2489138 },
    { id: 'kredivo', name: 'Kredivo', is_liability: true, active: true, balance: 500000 },
    { id: 'old', name: 'Old', is_liability: false, active: false, balance: 999 }
  ];
  const subscriptions = [
    { merchant: 'Netflix', amount: 186000, next_at: '2026-12-28T10:00:00+07:00', account_id: 'bca' },
    { merchant: 'Claude', amount: 409875, next_at: '2027-01-05T10:00:00+07:00', account_id: 'bca_cc' }, // on the card
    { merchant: 'Gym', amount: 300000, next_at: '2027-02-01T10:00:00+07:00', account_id: 'bca' } // after payday
  ];
  const x = plain(DianaSafe.compute({ accounts, subscriptions, period, now, settings: { safe_exclude: 'bca_tapres' }, billPaylater: { kredivo: true } }));
  assert.equal(x.cash, 10050000);
  assert.equal(x.debt, 2489138);
  assert.equal(x.bills, 186000);
  assert.equal(x.safe, 10050000 - 2489138 - 186000);
  assert.ok(x.per_day > 0 && x.days_left >= 33);
  assert.deepEqual(x.bill_rows.map(r => r.merchant), ['Netflix']);
  const txs = [
    { period_id: 'P2026-12', status: 'confirmed', type: 'transfer_internal', direction: 'in', account_id: 'bca_cc', amount: 4882396 },
    { period_id: 'P2026-12', status: 'confirmed', type: 'transfer_internal', direction: 'in', account_id: 'gopay', amount: 10000 },
    { period_id: 'P2026-11', status: 'confirmed', type: 'transfer_internal', direction: 'in', account_id: 'bca_cc', amount: 2000000 }
  ];
  const y = plain(DianaSafe.compute({ accounts, subscriptions: [], period: Object.assign({ id: 'P2026-12' }, period), now, settings: {}, billPaylater: { kredivo: true }, txs }));
  assert.equal(y.debt_paid, 4882396, 'only card payments of this period');
});

test('Plans: payments are paid by spending in their category (oldest due first); goals track savings and pauses', () => {
  const { DianaPlans, DianaSafe } = core;
  const period = { id: 'P2026-12', start_at: '2026-12-22T00:00:00+07:00', days: 34 };
  const plans = [
    { id: 'p1', kind: 'payment', name: 'Renovation 1', category_id: 'renovasi', amount: 6400000, due_at: '2027-01-12T00:00:00+07:00', start_at: '2026-12-22T00:00:00+07:00', status: 'active' },
    { id: 'p2', kind: 'payment', name: 'Renovation 2', category_id: 'renovasi', amount: 3600000, due_at: '2027-01-25T00:00:00+07:00', start_at: '2026-12-22T00:00:00+07:00', status: 'active' },
    { id: 'p3', kind: 'payment', name: 'Tax', category_id: 'pajak', amount: 3300000, due_at: '2027-01-12T00:00:00+07:00', start_at: '2026-12-22T00:00:00+07:00', status: 'active' },
    { id: 'g1', kind: 'goal', name: 'Wedding', amount: 120000000, monthly: 5000000, kept_in: 'bca', paused_period: 'P2026-12', status: 'active' },
    { id: 'g2', kind: 'goal', name: 'Emergency fund', amount: 45000000, monthly: 1000000, kept_in: 'bca', status: 'active' },
    { id: 's1', kind: 'saving', goal_id: 'g2', amount: 400000, kept_in: 'bca', start_at: '2026-12-23T10:00:00+07:00', status: 'active' }
  ];
  const tx = (cat, amount, at) => ({ category_id: cat, amount, occurred_at: at, status: 'confirmed', direction: 'out', type: 'expense' });
  const txs = [tx('renovasi', 7000000, '2026-12-28T10:00:00+07:00'), tx('renovasi', 999, '2026-12-01T10:00:00+07:00'), tx('makan', 50000, '2026-12-28T10:00:00+07:00')];
  const pay = plain(DianaPlans.payments(plans, txs));
  const by = Object.fromEntries(pay.map(p => [p.id, p]));
  assert.deepEqual([by.p1.paid, by.p1.done, by.p2.paid, by.p2.remaining, by.p3.remaining], [6400000, true, 600000, 3000000, 3300000]);
  const goals = plain(DianaPlans.goals(plans, period));
  const w = goals.find(g => g.id === 'g1'), e = goals.find(g => g.id === 'g2');
  assert.deepEqual([w.due, w.paused], [0, true]);
  assert.deepEqual([e.saved, e.due, e.held.bca], [400000, 600000, 400000]);

  const accounts = [{ id: 'bca', name: 'BCA', is_liability: false, active: true, balance: 20000000 }];
  const x = plain(DianaSafe.compute({ accounts, period, now: '2026-12-29T10:00:00+07:00', settings: {}, payments: pay, goals,
    fixed: [{ category_id: 'keluarga', limit: 2000000, used: 1500000 }, { category_id: 'cicilan', limit: 7050000, used: 7050000 }] }));
  // tax 3.3M due before payday; renovation part 2 (25 Jan) is after payday; emergency: 600K still to set aside + 400K kept in BCA
  assert.equal(x.planned, 3300000);
  assert.equal(x.goals, 1000000);
  assert.equal(x.fixed, 500000);
  assert.equal(x.safe, 20000000 - 3300000 - 1000000 - 500000);
});

test('Morning notification: Home numbers, per day capped by Safe to spend', () => {
  const M = core.DianaSafe.morning;
  const base = { period: { progress: { remaining: 10 } }, fixed_categories: ['cicilan'],
    budgets: [{ category_id: 'makan', limit: 3000000, used: 1000000 }, { category_id: 'cicilan', limit: 7000000, used: 0 }] };
  assert.equal(M(Object.assign({}, base, { safe: { safe: 5000000 } })), '☀️ Today: about Rp200K to spend.\nSafe to spend Rp5M · 10 days to payday');
  // cash below what the budgets leave: the smaller number wins
  assert.match(M(Object.assign({}, base, { safe: { safe: 1000000 } })), /about Rp100K to spend/);
  assert.match(M(Object.assign({}, base, { safe: { safe: -50000 } })), /fully promised[\s\S]*Safe to spend −Rp50,000/);
  assert.match(M(Object.assign({}, base, { budgets: [{ category_id: 'makan', limit: 100, used: 300 }], safe: { safe: 9 } })), /used up \(Rp200 over\)/);
  assert.match(M({ period: { progress: { remaining: 1 } }, budgets: [], safe: { safe: 500000 } }), /Safe to spend Rp500K \(about Rp500K a day\) · 1 day to payday/);
});

test('Salary rule: money in >= 23M from the 20th to the 25th (Jakarta) is Salary without a keyword', () => {
  const settings = Object.assign({}, DianaSchema.seed.settings);
  const c = (amount, at, extra) => DianaCategorize.categorize(Object.assign({ type: 'income', direction: 'in', amount, occurred_at: at, merchant_norm: 'PT SOMEBODY', text: 'You received IDR' }, extra || {}), { settings }).category_id;
  assert.equal(c(30540592, '2026-12-22T16:00:00+07:00'), 'gaji');
  assert.equal(c(23000000, '2027-01-20T00:05:00+07:00'), 'gaji');
  assert.equal(c(23000000, '2027-01-25T23:00:00+07:00'), 'gaji');      // 25th included
  assert.notEqual(c(22999999, '2027-01-22T10:00:00+07:00'), 'gaji');   // below 23M
  assert.notEqual(c(30000000, '2027-01-19T23:59:00+07:00'), 'gaji');   // before the 20th
  assert.notEqual(c(30000000, '2027-01-26T00:01:00+07:00'), 'gaji');   // after the 25th
  assert.notEqual(c(30000000, '2027-01-22T10:00:00+07:00', { liability: true }), 'gaji'); // card refund
  assert.notEqual(c(30000000, '2027-01-22T10:00:00+07:00', { type: 'transfer_internal' }), 'gaji');
});
