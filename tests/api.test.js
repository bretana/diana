'use strict';
/** Test integrasi doPost lewat emulator Apps Script (tools/gas-mock.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGas } = require('../tools/gas-mock');
const F = require('./fixtures/notifications');

function fresh(props) {
  const gas = createGas({ props });
  gas.g.setup();
  const key = gas.props.API_KEY;
  const call = (action, data) => gas.post({ key, action, data });
  return Object.assign(gas, { key, call });
}

const at = (min) => new Date(Date.UTC(2026, 11, 20, 2, 0, 0) + min * 60000).toISOString().replace('Z', '+00:00');

test('setup membuat semua tab & API key >= 32 karakter', () => {
  const gas = fresh();
  assert.ok(gas.key.length >= 32);
  for (const t of ['Accounts', 'RawNotifications', 'Transactions', 'Categories', 'Settings', 'AuditLog', 'Errors']) {
    assert.ok(gas.ss.getSheetByName(t), t);
  }
  assert.equal(gas.ss.getSheetByName('Accounts').getLastRow(), 12);
  // setup dua kali tidak menggandakan data
  gas.g.setup();
  assert.equal(gas.ss.getSheetByName('Accounts').getLastRow(), 12);
});

test('auth: tanpa key / key salah ditolak generik', () => {
  const gas = fresh();
  assert.deepEqual(gas.post({ action: 'bootstrap' }), { ok: false, error: 'unauthorized' });
  assert.deepEqual(gas.post({ key: 'x'.repeat(64), action: 'bootstrap' }), { ok: false, error: 'unauthorized' });
  assert.deepEqual(gas.post('bukan json'), { ok: false, error: 'bad_request' });
  assert.equal(gas.call('nope').error, 'unknown_action');
  assert.equal(gas.call('ping').ok, true);
});

test('capture: transaksi tersimpan + Raw tertaut', () => {
  const gas = fresh();
  const r = gas.call('capture', Object.assign({ received_at: at(0) }, F.F1));
  assert.equal(r.ok, true);
  assert.equal(r.data.parse_status, 'parsed');
  assert.equal(r.notify, null);
  const list = gas.call('tx.list', {}).data;
  assert.equal(list.total, 1);
  const tx = list.items[0];
  assert.equal(tx.amount, 25000);
  assert.equal(tx.account_id, 'bca');
  assert.equal(tx.merchant_raw, 'KOPI SEJAHTERA');
  assert.equal(tx.status, 'needs_review'); // belum ada aturan kategori -> Lain-lain, perlu review
  assert.equal(tx.raw_ids, r.data.raw_id);
  const raw = gas.call('raw.list', {}).data.items[0];
  assert.equal(raw.transaction_id, tx.id);
  assert.equal(typeof raw.parse_result.amount, 'number');
});

test('capture: kiriman ganda Shortcut (hash sama ≤10 mnt) -> duplicate', () => {
  const gas = fresh();
  gas.call('capture', Object.assign({ received_at: at(0) }, F.F1));
  const d = gas.call('capture', Object.assign({ received_at: at(1) }, F.F1));
  assert.equal(d.data.parse_status, 'duplicate');
  assert.equal(gas.call('tx.list', {}).data.total, 1);
  // F3: teks sama 2 jam kemudian = transaksi baru
  const f3 = gas.call('capture', Object.assign({ received_at: at(120) }, F.F3));
  assert.equal(f3.data.parse_status, 'parsed');
  assert.equal(gas.call('tx.list', {}).data.total, 2);
});

test('capture: OTP/promo ignored, konteks disimpan, gagal baca diberi notify', () => {
  const gas = fresh();
  assert.equal(gas.call('capture', Object.assign({ received_at: at(0) }, F.F8)).data.parse_status, 'ignored');
  assert.equal(gas.call('capture', Object.assign({ received_at: at(1) }, F.F9)).data.parse_status, 'ignored');
  assert.equal(gas.call('capture', Object.assign({ received_at: at(2) }, F.F6)).data.parse_status, 'context_only');
  const fail = gas.call('capture', { source_app: 'Jago', title: 'Info', body: 'Saldo kamu Rp200.000', received_at: at(3) });
  assert.equal(fail.data.parse_status, 'failed');
  assert.match(fail.notify, /read a notification from Jago/);
  const unk = gas.call('capture', { source_app: 'BCA Mobile X', title: 'x', body: 'Bayar Rp10.000', received_at: at(4) });
  assert.match(unk.notify, /not linked to any Diana account/);
  assert.equal(gas.call('tx.list', {}).data.total, 0);
  assert.equal(gas.call('raw.list', {}).data.total, 5);
});

test('capture: pending, gaji, transfer internal', () => {
  const gas = fresh();
  gas.call('settings.update', { values: { salary_min_amount: '5000000' } });
  gas.call('capture', Object.assign({ received_at: at(0) }, F.F10));
  gas.call('capture', Object.assign({ received_at: at(1) }, F.F12));
  gas.call('capture', Object.assign({ received_at: at(2) }, F.F4));
  const items = gas.call('tx.list', {}).data.items;
  const byAmount = Object.fromEntries(items.map(t => [t.amount, t]));
  assert.equal(byAmount[500000].status, 'pending');
  assert.equal(byAmount[8500000].category_id, 'gaji');
  assert.equal(byAmount[8500000].status, 'confirmed');
  assert.equal(byAmount[100000].type, 'transfer_internal');
  const boot = gas.call('bootstrap', { fresh: true }).data;
  assert.equal(boot.summary.out, 0); // transfer internal & pending tidak dihitung keluar
});

test('notify_confirm aktif -> konfirmasi ringan', () => {
  const gas = fresh();
  gas.call('settings.update', { values: { notify_confirm: 'true' } });
  const r = gas.call('capture', Object.assign({ received_at: at(0) }, F.F1));
  assert.equal(r.notify, '✓ Rp25,000 · KOPI SEJAHTERA · Other');
});

test('input manual + saldo awal + bootstrap', () => {
  const gas = fresh();
  const up = gas.call('account.upsert', { accounts: [{ id: 'cash', opening_balance: 300000 }, { id: 'bca', opening_balance: '5.000.000' }] });
  assert.equal(up.ok, true);
  const tx = gas.call('tx.create', { amount: 25000, category_id: 'makan', merchant: 'Kopi', account_id: 'cash' });
  assert.equal(tx.ok, true);
  assert.equal(tx.data.status, 'confirmed');
  assert.equal(tx.data.source, 'manual');
  assert.equal(gas.call('tx.create', { amount: 0, category_id: 'makan' }).error, 'invalid_amount');
  assert.equal(gas.call('tx.create', { amount: 1000.5, category_id: 'makan' }).error, 'invalid_amount');
  assert.equal(gas.call('tx.create', { amount: 1000, category_id: 'zzz' }).error, 'invalid_category');
  const boot = gas.call('bootstrap', {}).data;
  const cash = boot.accounts.find(a => a.id === 'cash');
  assert.equal(cash.balance, 275000);
  assert.equal(boot.accounts.find(a => a.id === 'bca').balance, 5000000);
  assert.equal(boot.recent.length, 1);
  assert.ok(boot.period.label);
  assert.equal(JSON.stringify(boot).includes(gas.key), false, 'API key tidak boleh bocor');
  // AuditLog mencatat
  assert.ok(gas.ss.getSheetByName('AuditLog').getLastRow() >= 4);
});

test('bootstrap di-cache dan dibuang setelah penulisan', () => {
  const gas = fresh();
  gas.call('bootstrap', {});
  assert.ok(gas.cache.has('bootstrap_v1'));
  gas.call('tx.create', { amount: 5000, category_id: 'transport' });
  assert.equal(gas.cache.has('bootstrap_v1'), false);
  assert.equal(gas.call('bootstrap', {}).data.recent.length, 1);
});

test('settings.update menolak key asing', () => {
  const gas = fresh();
  assert.equal(gas.call('settings.update', { values: { API_KEY: 'x' } }).error, 'unknown_setting:API_KEY');
});

test('teks berawalan "=" tidak jadi formula dan terbaca utuh', () => {
  const gas = fresh();
  gas.call('capture', { source_app: 'Jago', title: '=HYPERLINK("x")', body: 'Transfer Rp10.000 ke ANI berhasil', received_at: at(0) });
  assert.equal(gas.call('raw.list', {}).data.items[0].title, '=HYPERLINK("x")');
});

test('Telegram: whitelist chat, secret, dedupe update_id, catat & /batal', () => {
  const gas = fresh({ TELEGRAM_BOT_TOKEN: 'test', TELEGRAM_CHAT_ID: '111', TELEGRAM_WEBHOOK_SECRET: 'sss' });
  const upd = (id, chat, text) => ({ update_id: id, message: { chat: { id: chat, type: 'private' }, text } });
  gas.post(upd(1, 999, 'ngopi 25000'), { s: 'sss' });          // chat asing
  gas.post(upd(2, 111, 'ngopi 25000'), { s: 'salah' });        // secret salah
  assert.equal(gas.call('tx.list', {}).data.total, 0);
  assert.equal(gas.fetches.length, 0);
  gas.post(upd(3, 111, 'ngopi 25000'), { s: 'sss' });
  gas.post(upd(3, 111, 'ngopi 25000'), { s: 'sss' });          // kiriman ulang Telegram
  const list = gas.call('tx.list', {}).data;
  assert.equal(list.total, 1);
  assert.equal(list.items[0].category_id, 'makan');
  assert.equal(list.items[0].source, 'telegram');
  assert.equal(gas.fetches.length, 1);
  assert.match(JSON.parse(gas.fetches[0].params.payload).text, /Rp25,000 · ngopi · 🍜 Food & Drinks \(Cash Wallet\)/);
  gas.post(upd(4, 111, '/batal'), { s: 'sss' });
  assert.equal(gas.call('tx.list', {}).data.total, 0);
  gas.post(upd(5, 111, '/saldo'), { s: 'sss' });
  assert.match(JSON.parse(gas.fetches[2].params.payload).text, /Spent: Rp0/);
  // English command aliases
  gas.post(upd(6, 111, 'coffee 18000'), { s: 'sss' });
  assert.equal(gas.call('tx.list', {}).data.items[0].category_id, 'makan');
  gas.post(upd(7, 111, '/undo'), { s: 'sss' });
  assert.equal(gas.call('tx.list', {}).data.total, 0);
  assert.match(JSON.parse(gas.fetches[4].params.payload).text, /Undone: Rp18,000/);
  gas.post(upd(8, 111, '/balance'), { s: 'sss' });
  assert.match(JSON.parse(gas.fetches[5].params.payload).text, /Spent: Rp0/);
});

test('setup renames old Indonesian seed names to English, keeps edited names', () => {
  const gas = fresh();
  gas.g.Repo.update('Categories', 'makan', { name: 'Makan & Minum' });
  gas.g.Repo.update('Categories', 'bensin', { name: 'BBM Motor' });   // edited by the owner
  gas.g.Repo.update('Accounts', 'cash', { name: 'Dompet Tunai' });
  gas.g.Repo.setSetting('reconcile_day', 'Minggu');
  gas.g.Repo.resetRequestCache();
  gas.g.setup();
  gas.g.Repo.resetRequestCache();
  assert.equal(gas.g.Repo.findBy('Categories', 'id', 'makan').name, 'Food & Drinks');
  assert.equal(gas.g.Repo.findBy('Categories', 'id', 'bensin').name, 'BBM Motor');
  assert.equal(gas.g.Repo.findBy('Accounts', 'id', 'cash').name, 'Cash Wallet');
  assert.equal(gas.g.Repo.settings().reconcile_day, 'Sunday');
});

test('bundel dist/Code.gs berjalan sebagai satu file (seperti di Apps Script)', () => {
  const vm = require('vm');
  const { build } = require('../tools/bundle');
  const g = createGas();
  const sandbox = Object.assign({}, g.g);
  delete sandbox.doPost; delete sandbox.Repo; delete sandbox.Api; delete sandbox.DianaParse;
  vm.createContext(sandbox);
  vm.runInContext(build(), sandbox);
  sandbox.setup();
  const key = g.props.API_KEY;
  const res = JSON.parse(sandbox.doPost({ postData: { contents: JSON.stringify({ key, action: 'capture', data: F.F1 }) } }).getContent());
  assert.equal(res.data.parse_status, 'parsed');
});

test('capture: data sent as a JSON string (Shortcuts Text field) is accepted', () => {
  const gas = fresh();
  const data = JSON.stringify(Object.assign({ received_at: at(0) }, F.F1));
  const r = gas.post({ key: gas.key, action: 'capture', data });
  assert.equal(r.ok, true);
  assert.equal(gas.call('raw.list', {}).data.items.length, 1);
  assert.equal(gas.post({ key: gas.key, action: 'capture', data: 'not json' }).ok, false);
});

test('capture: same event from two apps of one account (myBCA + mBCA) -> one transaction', () => {
  const gas = fresh();
  const a = gas.call('capture', Object.assign({ received_at: at(0) }, F.F1)); // myBCA Rp25.000
  const b = gas.call('capture', Object.assign({ received_at: at(1) }, F.F2)); // mBCA Rp25.000
  assert.equal(a.data.parse_status, 'parsed');
  assert.equal(b.data.parse_status, 'duplicate');
  assert.equal(b.data.transaction_id, a.data.transaction_id);
  const list = gas.call('tx.list', {}).data;
  assert.equal(list.total, 1);
  assert.equal(list.items[0].raw_ids, a.data.raw_id + ',' + b.data.raw_id);
  const dupRaw = gas.call('raw.list', {}).data.items.find(r => r.id === b.data.raw_id);
  assert.equal(dupRaw.transaction_id, a.data.transaction_id);
  assert.equal(dupRaw.parse_result.duplicate_of, a.data.transaction_id);
});

test('capture: cross-app merge keeps real repeats and late notices separate', () => {
  const gas = fresh();
  // two real Rp25.000 payments from the same app -> two transactions
  gas.call('capture', Object.assign({ received_at: at(0) }, F.F1));
  gas.call('capture', Object.assign({ received_at: at(1) }, F.F1, { title: 'Transaksi Berhasil #2' }));
  assert.equal(gas.call('tx.list', {}).data.total, 2);
  // mBCA notices for each payment: each links to a different transaction, no third one
  assert.equal(gas.call('capture', Object.assign({ received_at: at(1) }, F.F2)).data.parse_status, 'duplicate');
  assert.equal(gas.call('capture', Object.assign({ received_at: at(2) }, F.F2, { title: 'Info Transaksi #2' })).data.parse_status, 'duplicate');
  const items = gas.call('tx.list', {}).data.items;
  assert.equal(items.length, 2);
  assert.ok(items.every(t => t.raw_ids.split(',').length === 2));
  // more than 3 minutes apart -> a new transaction
  assert.equal(gas.call('capture', Object.assign({ received_at: at(10) }, F.F2, { title: 'Info Transaksi #3' })).data.parse_status, 'parsed');
  assert.equal(gas.call('tx.list', {}).data.total, 3);
});

test('capture: lock busy -> notification saved as queued, processed by the next capture', () => {
  const gas = fresh();
  const realLock = gas.g.LockService;
  gas.g.LockService = { getScriptLock: () => ({ tryLock: () => false, releaseLock: () => {} }) };
  const q = gas.call('capture', Object.assign({ received_at: at(0) }, F.F1));
  assert.equal(q.ok, true);
  assert.equal(q.data.parse_status, 'queued');
  assert.equal(gas.call('tx.list', {}).data.total, 0);
  assert.equal(gas.call('raw.list', {}).data.items[0].parse_status, 'queued');
  assert.match(gas.ss.getSheetByName('Errors').rows.flat().join(' '), /lock_busy/);
  // other app of the same account while still busy -> queued too
  assert.equal(gas.call('capture', Object.assign({ received_at: at(0) }, F.F2)).data.parse_status, 'queued');
  gas.g.LockService = realLock;
  // next capture processes the queue first (oldest first), then itself
  gas.call('capture', Object.assign({ received_at: at(5) }, F.F13));
  const raws = gas.call('raw.list', {}).data.items;
  const byId = Object.fromEntries(raws.map(r => [r.source_app, r.parse_status]));
  assert.deepEqual(byId, { myBCA: 'parsed', mBCA: 'duplicate', Kredivo: 'parsed' });
  assert.equal(gas.call('tx.list', {}).data.total, 2); // Rp25.000 once + Kredivo
});
