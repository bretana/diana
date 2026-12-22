'use strict';
/** Bank statement import: reading (core) and preview/apply through doPost (emulator). Fixtures are FICTITIOUS. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCore, createGas } = require('../tools/gas-mock');
const S = require('./fixtures/statements');

const core = loadCore();
const { DianaStatement } = core;
const plain = (o) => JSON.parse(JSON.stringify(o));
const parse = (pages) => plain(DianaStatement.parse(pages, { owner_names: 'BUDI' }));

test('statement: BCA savings e-statement is read, balances and totals check out, foreign pages skipped', () => {
  const r = parse(S.savings);
  assert.equal(r.format, 'bca_savings');
  assert.equal(r.account_no, '1234567890');
  assert.deepEqual(r.period, { from: '2026-10-01', to: '2026-10-31' });
  assert.equal(r.opening, 1000000);
  assert.equal(r.closing, 1180000);
  assert.deepEqual(r.problems, []);
  assert.equal(r.verified, true);
  assert.equal(r.rows.length, 7);
  const by = (i) => r.rows[i];
  assert.deepEqual([by(0).kind, by(0).type, by(0).amount], ['fee', 'fee', 10000]);
  assert.deepEqual([by(1).kind, by(1).merchant], ['expense', 'TOKO CONTOH SATU']);
  assert.deepEqual([by(2).merchant, by(2).date], ['KOPI FIKTIF', '2026-10-02']);
  assert.deepEqual([by(3).kind, by(3).to_account], ['wallet', 'ovo']);
  assert.deepEqual([by(4).kind, by(4).merchant, by(4).note], ['person', 'SITI CONTOH', 'arisan']);
  assert.deepEqual([by(5).kind, by(5).direction, by(5).type], ['own', 'in', 'transfer_internal']);
  // GoPay top-up posted 06/10 but made on 05/10 ("TANGGAL :05/10")
  assert.deepEqual([by(6).kind, by(6).to_account, by(6).date, by(6).posted], ['wallet', 'gopay', '2026-10-05', '2026-10-06']);
});

test('statement: a wrong amount breaks the balance check', () => {
  const bad = JSON.parse(JSON.stringify(S.savings));
  bad[0].lines[7][3] = '26,000.00';
  const r = parse(bad);
  assert.equal(r.verified, false);
  assert.ok(r.problems.includes('balance_mismatch'));
});

test('statement: BCA credit card statement, two cards, subtotals and total check out', () => {
  const r = parse(S.card);
  assert.equal(r.format, 'bca_card');
  assert.equal(r.verified, true, JSON.stringify(r.problems));
  assert.equal(r.closing, 620000);
  assert.equal(r.statement_date, '2026-11-03');
  const kinds = r.rows.map((x) => x.kind);
  assert.deepEqual(kinds, ['expense', 'expense', 'expense', 'instalment', 'reversal', 'fee', 'card_payment', 'skip', 'expense', 'skip']);
  assert.equal(r.rows[1].note, 'Card 0001 · (USD 9,99 X 15.015,02)');
  assert.equal(r.rows[3].merchant, 'Instalment 1/3 · TOKO BESAR SE');
  assert.equal(r.rows[5].merchant, 'Card interest');
  assert.equal(r.rows[0].date, '2026-10-10');
});

test('statement: myBCA mutasi (image reader): cut-off dates, pending rows, unreadable row flagged', () => {
  const r = parse(S.mutasi);
  assert.equal(r.format, 'bca_mutasi');
  assert.equal(r.account_no, '1234567890');
  assert.equal(r.complete, true);
  assert.equal(r.rows.length, 4);
  assert.deepEqual([r.rows[0].pending, r.rows[0].date, r.rows[0].kind, r.rows[0].amount], [true, '2026-10-22', 'wallet', 11000]);
  assert.deepEqual([r.rows[1].date, r.rows[1].merchant, r.rows[1].amount], ['2026-10-21', 'TOKO CONTOH DUA', 32000]);
  assert.equal(r.rows[2].unreadable, true);
  assert.deepEqual([r.rows[3].date, r.rows[3].merchant, r.rows[3].amount], ['2026-10-18', 'KOPI FIKTIF', 46500]); // TGL MMDD
});

test('statement: unknown document', () => {
  assert.equal(parse([{ lines: [['hello'], ['world']] }]).format, null);
});

// ---------------------------------------------------------------- through doPost

function fresh() {
  const gas = createGas({});
  gas.g.setup();
  const key = gas.props.API_KEY;
  const call = (action, data) => gas.post({ key, action, data });
  call('settings.update', { values: { owner_names: 'BUDI' } });
  return Object.assign(gas, { call });
}
const jkt = (d, t = '10:00:00') => `${d}T${t}+07:00`;

test('statement import: preview → apply: match, merchant fix, near amount, new rows, not-on-statement → Review', () => {
  const gas = fresh();
  const add = (d) => gas.call('tx.create', Object.assign({ account_id: 'bca', direction: 'out' }, d)).data;
  const shop = add({ amount: 40000, merchant: 'Shopping', occurred_at: jkt('2026-10-02', '12:30:00') }); // generic → KOPI FIKTIF
  const typed = add({ amount: 24500, merchant: 'toko', occurred_at: jkt('2026-10-02') });               // near 25,000
  const extra = add({ amount: 99000, merchant: 'Mystery', occurred_at: jkt('2026-10-04') });            // not on statement
  const other = add({ amount: 99000, merchant: 'Elsewhere', occurred_at: jkt('2026-11-04') });          // outside the dates

  const pv = gas.call('statement.preview', { pages: S.savings });
  assert.equal(pv.ok, true, JSON.stringify(pv));
  const p = pv.data;
  assert.equal(p.account_id, 'bca');
  assert.equal(p.verified, true);
  assert.equal(p.complete, true);
  assert.deepEqual(plain(p.counts), { verified: 0, update: 1, fix_amount: 1, new: 5, skip: 0, unreadable: 0, missing: 1 });
  const qr = p.rows.find((r) => r.amount === 40000);
  assert.equal(qr.action, 'update');
  assert.equal(qr.tx.id, shop.id);
  assert.ok(qr.changes.some((c) => /KOPI FIKTIF/.test(c)));
  assert.equal(p.rows.find((r) => r.amount === 25000).action, 'fix_amount');
  assert.equal(p.missing[0].id, extra.id);

  const ap = gas.call('statement.apply', { pages: S.savings, exclude: [p.rows.find((r) => r.amount === 75000).i] });
  assert.equal(ap.ok, true, JSON.stringify(ap));
  assert.deepEqual(plain(ap.data), Object.assign({}, plain(ap.data), { added: 4, updated: 2, flagged: 1, skipped: 1 }));

  const items = gas.call('tx.list', { limit: 100 }).data.items;
  const get = (id) => items.find((t) => t.id === id);
  assert.equal(get(shop.id).merchant_raw, 'KOPI FIKTIF');
  assert.equal(get(typed.id).amount, 25000);
  assert.equal(get(extra.id).status, 'needs_review');
  assert.equal(get(other.id).status, other.status);
  const fromStmt = items.filter((t) => t.source === 'statement');
  assert.equal(fromStmt.length, 4);
  const fee = fromStmt.find((t) => t.amount === 10000);
  assert.deepEqual([fee.type, fee.category_id, fee.status, fee.occurred_at.slice(0, 10)], ['fee', 'biaya_bank', 'confirmed', '2026-10-01']);
  const ovo = fromStmt.find((t) => t.amount === 50000);
  assert.deepEqual([ovo.type, ovo.category_id], ['transfer_internal', 'transfer_internal']);
  assert.ok(!items.some((t) => t.amount === 75000)); // excluded by the owner

  const rv = gas.call('review.list').data.items.find((x) => x.tx.id === extra.id);
  assert.equal(rv.kind, 'not_on_statement');

  // same file again: nothing new, nothing flagged twice
  const again = gas.call('statement.preview', { pages: S.savings }).data;
  assert.equal(again.counts.new, 1); // only the row excluded last time
  assert.equal(again.counts.missing, 1);
  // "Keep it" in Review → not asked again
  assert.equal(gas.call('tx.update', { id: extra.id, status: 'confirmed' }).ok, true);
  const third = gas.call('statement.preview', { pages: S.savings }).data;
  assert.equal(third.counts.missing, 0);
  assert.equal(third.counts.verified, 6);
});

test('statement import: credit card statement → BCA card account, reversal cancels the purchase, card-to-card skipped', () => {
  const gas = fresh();
  const p = gas.call('statement.preview', { pages: S.card }).data;
  assert.equal(p.account_id, 'bca_cc');
  assert.equal(p.counts.skip, 2);
  const ap = gas.call('statement.apply', { pages: S.card }).data;
  assert.equal(ap.added, 8);
  const items = gas.call('tx.list', { account_id: 'bca_cc', limit: 100 }).data.items;
  const buy = items.find((t) => t.amount === 900000 && t.direction === 'out');
  const rev = items.find((t) => t.amount === 900000 && t.direction === 'in');
  assert.equal(rev.type, 'refund');
  assert.equal(rev.category_id, buy.category_id);
  assert.equal(rev.linked_id, buy.id);
  assert.equal(items.find((t) => t.amount === 300000 && t.direction === 'out').category_id, 'cicilan');
  assert.equal(items.find((t) => t.amount === 300000 && t.direction === 'in').type, 'transfer_internal');
  assert.ok(!items.some((t) => t.amount === 40000));
});

test('statement import: mutasi with an unreadable row; the owner types its amount; pending row confirms a pending tx', () => {
  const gas = fresh();
  const p = gas.call('statement.preview', { pages: S.mutasi }).data;
  assert.equal(p.ocr, true);
  assert.equal(p.complete, false); // an unreadable row: nothing is called "not on the statement"
  assert.equal(p.counts.unreadable, 1);
  const bad = p.rows.find((r) => r.action === 'unreadable');
  const fixed = gas.call('statement.preview', { pages: S.mutasi, fixes: { [bad.i]: '139000' } }).data;
  assert.equal(fixed.counts.unreadable, 0);
  assert.equal(fixed.complete, true);
  assert.equal(fixed.rows.find((r) => r.i === bad.i).action, 'new');
  const ap = gas.call('statement.apply', { pages: S.mutasi, fixes: { [bad.i]: '139000' } }).data;
  assert.equal(ap.added, 4);
});

test('statement import: unknown file → clear error', () => {
  const gas = fresh();
  assert.equal(gas.call('statement.preview', { pages: [{ lines: [['hello']] }] }).error, 'statement_unknown');
  assert.equal(gas.call('statement.preview', { pages: [] }).error, 'statement_empty');
});

test('statement: several card statements picked at once are read one by one (each with its own year)', () => {
  const later = JSON.parse(JSON.stringify(S.card).replace(/03 NOVEMBER 2026/g, '03 JANUARI 2027').replace(/-OKT/g, '-DES').replace(/03-NOV/g, '03-JAN'));
  const pages = S.card.map((p) => Object.assign({}, p, { doc: 0 })).concat(later.map((p) => Object.assign({}, p, { doc: 1 })));
  const r = parse(pages);
  assert.equal(r.format, 'bca_card');
  assert.equal(r.statements, 2);
  assert.equal(r.verified, true, JSON.stringify(r.problems));
  assert.equal(r.rows.length, S.card.length ? parse(S.card).rows.length * 2 : 0);
  assert.equal(r.rows[0].date, '2026-10-10');
  const dec = r.rows.filter((x) => x.date && x.date.startsWith('2026-12'));
  assert.ok(dec.length >= 5, 'December rows keep the year 2026, not 2025');
  assert.ok(!r.rows.some((x) => x.date && x.date.startsWith('2025')));
  assert.equal(r.rows.find((x) => x.merchant === 'Card interest' && x.date.startsWith('2027')).date, '2027-01-03');
  assert.deepEqual(r.rows.map((x) => x.i), r.rows.map((_, i) => i));
  assert.equal(new Set(r.rows.map((x) => x.key)).size, r.rows.length);
  // screenshots (pages of one statement, only the first has the header) are still read together
  const shots = S.mutasi.map((p, i) => Object.assign({}, p, { doc: i }));
  assert.equal(parse(shots).format, 'bca_mutasi');
});
