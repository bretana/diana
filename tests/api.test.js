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

// relative to the real clock: pending/context timeouts are measured against "now"
const T0 = Math.floor(Date.now() / 60000) * 60000 - 2 * 60000;
const at = (min) => new Date(T0 + min * 60000).toISOString().replace('Z', '+00:00');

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

// ---------------------------------------------------------------- Phase 1 (PRD 8.3–8.7, 18.2)
const txs = gas => gas.call('tx.list', {}).data.items;
const cap = (gas, min, n, extra) => gas.call('capture', Object.assign({ received_at: at(min) }, n, extra || {}));

test('F4 + F5: top-up BCA -> GoPay is an internal transfer pair, not spending', () => {
  const gas = fresh();
  cap(gas, 0, F.F4);
  cap(gas, 1, F.F5);
  const items = txs(gas);
  assert.equal(items.length, 2);
  assert.ok(items.every(t => t.type === 'transfer_internal' && t.status === 'confirmed'));
  const out = items.find(t => t.direction === 'out'), inn = items.find(t => t.direction === 'in');
  assert.equal(out.linked_id, inn.id);
  assert.equal(inn.linked_id, out.id);
  assert.equal(gas.call('bootstrap', { fresh: true }).data.summary.out, 0);
});

test('8.6: in = out - fee -> pair + Bank Fees transaction', () => {
  const gas = fresh();
  cap(gas, 0, { source_app: 'Jago', title: 'Transfer berhasil', body: 'Transfer Rp100.000 ke GoPay berhasil' });
  cap(gas, 1, { source_app: 'GoPay', title: 'Saldo masuk', body: 'Dana masuk Rp97.500 dari Jago' });
  const items = txs(gas);
  const fee = items.find(t => t.type === 'fee');
  assert.equal(fee.amount, 2500);
  assert.equal(items.find(t => t.type === 'transfer_internal' && t.direction === 'out').amount, 97500);
  assert.equal(fee.category_id, 'biaya_bank');
  assert.equal(items.filter(t => t.type === 'transfer_internal').length, 2);
});

test('F6 + F7: context first, account tx later -> one tx, Food & Drinks, merchant Warung Bu Sri', () => {
  const gas = fresh();
  assert.equal(cap(gas, 0, F.F6).data.parse_status, 'context_only');
  cap(gas, 1, F.F7);
  const items = txs(gas);
  assert.equal(items.length, 1);
  assert.equal(items[0].category_id, 'makan');
  assert.equal(items[0].merchant_raw, 'Warung Bu Sri');
  assert.equal(items[0].status, 'confirmed');
  assert.equal(items[0].raw_ids.split(',').length, 2);
});

test('8.3: account tx first, context later -> enriched', () => {
  const gas = fresh();
  cap(gas, 0, F.F7);
  const r = cap(gas, 1, F.F6);
  assert.equal(r.data.parse_status, 'context_only');
  const t = txs(gas)[0];
  assert.equal(r.data.transaction_id, t.id);
  assert.equal(t.category_id, 'makan');
  assert.equal(t.category_source, 'context');
});

test('8.3: context without a partner after 10 min -> account unknown, "paid with what?" card', () => {
  const gas = fresh();
  gas.call('capture', Object.assign({ received_at: new Date(Date.now() - 15 * 60000).toISOString() }, F.F6));
  assert.equal(gas.call('review.list', {}).data.items.length, 0); // read-only: nothing swept yet
  const rv = gas.call('review.sweep', {}).data;
  assert.equal(rv.items.length, 1);
  assert.equal(rv.items[0].kind, 'pay_with');
  assert.equal(rv.items[0].tx.account_id, 'unknown');
  const done = gas.call('tx.update', { id: rv.items[0].tx.id, account_id: 'gopay' }).data;
  assert.equal(done.status, 'confirmed');
});

test('F10 + F11: pending -> confirmed, Transfers to People, needs review', () => {
  const gas = fresh();
  cap(gas, 0, F.F10);
  assert.equal(txs(gas)[0].status, 'pending');
  cap(gas, 5, F.F11);
  const items = txs(gas);
  assert.equal(items.length, 1);
  assert.equal(items[0].category_id, 'transfer_orang');
  assert.equal(items[0].status, 'needs_review');
  assert.equal(gas.call('review.list', {}).data.items[0].kind, 'transfer_person');
});

test('8.5: pending -> failed voids it; pending timeout -> "did it go through?"', () => {
  const gas = fresh();
  cap(gas, 0, F.F10);
  cap(gas, 3, { source_app: 'Jago', title: 'Transfer gagal', body: 'Transfer Rp500.000 ke BUDI gagal' });
  assert.equal(txs(gas).length, 0);
  assert.equal(gas.call('tx.list', { status: 'void' }).data.total, 1);
  const gas2 = fresh();
  gas2.call('capture', Object.assign({ received_at: new Date(Date.now() - 45 * 60000).toISOString() }, F.F10));
  const rv = gas2.call('review.sweep', {}).data.items;
  assert.equal(rv[0].kind, 'pending_timeout');
  assert.equal(gas2.call('tx.update', { id: rv[0].tx.id, status: 'confirmed' }).data.status, 'confirmed');
});

test('8.4: same app, different text, same amount within 3 min -> possible_duplicate; merge / keep both', () => {
  const gas = fresh();
  cap(gas, 0, F.F1);
  cap(gas, 1, { source_app: 'myBCA', title: 'Transaksi Berhasil', body: 'Pembayaran QRIS Rp25.000 ke KOPI LAIN berhasil.' });
  const dup = txs(gas).find(t => t.status === 'possible_duplicate');
  assert.ok(dup && dup.linked_id);
  const card = gas.call('review.list', {}).data.items.find(i => i.kind === 'duplicate');
  assert.equal(card.linked.id, dup.linked_id);
  gas.call('tx.merge', { id: dup.id });
  assert.equal(txs(gas).length, 1);
  assert.equal(txs(gas)[0].raw_ids.split(',').length, 2);
  gas.call('tx.unmerge', { id: dup.id });
  assert.equal(txs(gas).length, 2);
  assert.equal(txs(gas).find(t => t.id === dup.linked_id).raw_ids.split(',').length, 1);
});

test('F8, F9 ignored; F12 salary; F13 Kredivo expense; F14 Kredivo payment = bill; F15 refund', () => {
  const gas = fresh();
  gas.call('settings.update', { values: { salary_min_amount: '5000000' } });
  assert.equal(cap(gas, 0, F.F8).data.parse_status, 'ignored');
  assert.equal(cap(gas, 1, F.F9).data.parse_status, 'ignored');
  cap(gas, 2, F.F12); cap(gas, 20, F.F13); cap(gas, 40, F.F14); cap(gas, 60, F.F15);
  const by = Object.fromEntries(txs(gas).map(t => [t.amount + ':' + t.account_id, t]));
  assert.equal(by['8500000:bca'].category_id, 'gaji');
  assert.equal(by['3000000:kredivo'].type, 'expense');
  assert.deepEqual([by['1050000:bca'].type, by['1050000:bca'].category_id], ['expense', 'tagihan']); // owner: Kredivo = bills
  assert.equal(by['45000:dana'].type, 'refund');
});

test('category layers: merchant rule (remembered from Review) beats keywords; generic merchants never remembered', () => {
  const gas = fresh();
  cap(gas, 0, F.F1);
  const t = txs(gas)[0];
  const up = gas.call('tx.update', { id: t.id, category_id: 'makan' }).data;
  assert.equal(up.status, 'confirmed');
  assert.equal(gas.call('rule.list', {}).data.merchant[0].merchant_norm, 'KOPI SEJAHTERA');
  cap(gas, 120, F.F3);
  const again = txs(gas).find(x => x.id !== t.id);
  assert.equal(again.category_id, 'makan');
  assert.equal(again.category_source, 'merchant_rule');
  assert.equal(again.confidence, 0.95);
  const pay = cap(gas, 200, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 50,000.00 at Payment.' });
  gas.call('tx.update', { id: pay.data.transaction_id, category_id: 'lain' });
  assert.equal(gas.call('rule.list', {}).data.merchant.length, 1);
});

test('real BCA/OVO texts: templates, cross-app merge, top-up via the OVO fee notice', () => {
  const gas = fresh();
  gas.call('account.upsert', { accounts: [{ id: 'ovo', opening_balance: 0, opening_date: at(-60) }] });
  const my = cap(gas, 0, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 10,000.00 at Payment.' });
  assert.equal(my.data.parse_status, 'parsed');
  const m = cap(gas, 0, { source_app: 'mBCA', title: 'Financial Diary', body: 'Financial Diary: Pengeluaran sebesar IDR 10,000.00 di kategori Pembayaran.' });
  assert.equal(m.data.parse_status, 'duplicate');
  cap(gas, 0, { source_app: 'OVO', title: 'OVO', body: 'Rp1.000 telah dipotong dari OVO Cash untuk biaya top up dari Bank BCA' });
  const items = txs(gas);
  const bca = items.find(t => t.account_id === 'bca'), ovoIn = items.find(t => t.account_id === 'ovo' && t.direction === 'in');
  const fee = items.find(t => t.type === 'fee');
  assert.equal(bca.type, 'transfer_internal');
  assert.equal(ovoIn.amount, 10000);
  assert.equal(bca.linked_id, ovoIn.id);
  assert.equal(fee.amount, 1000);
  assert.equal(fee.category_id, 'biaya_bank');
  const boot = gas.call('bootstrap', { fresh: true }).data;
  assert.equal(boot.summary.out, 1000); // only the fee is spending
  assert.equal(boot.accounts.find(a => a.id === 'ovo').balance, 9000);
  // Rp50 "Account Transfer" -> Transfers to People
  const p = cap(gas, 30, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 50.00 at Account Transfer.' });
  const small = txs(gas).find(t => t.id === p.data.transaction_id);
  assert.equal(small.amount, 50);
  assert.equal(small.category_id, 'transfer_orang');
});

test('fee notice before the bank notice; Review "top-up to my account" without any notice', () => {
  const gas = fresh();
  cap(gas, 0, { source_app: 'OVO', title: 'OVO', body: 'Rp1.000 telah dipotong dari OVO Cash untuk biaya top up dari Bank BCA' });
  cap(gas, 0, { source_app: 'mBCA', title: 'Financial Diary', body: 'Financial Diary: Pengeluaran sebesar IDR 20,000.00 di kategori Pembayaran.' });
  assert.equal(txs(gas).find(t => t.account_id === 'bca').type, 'transfer_internal');
  const lone = cap(gas, 60, { source_app: 'mBCA', title: 'Financial Diary', body: 'Financial Diary: Pengeluaran sebesar IDR 50,000.00 di kategori Pembayaran.' });
  gas.call('tx.update', { id: lone.data.transaction_id, to_account_id: 'ovo' });
  const t = txs(gas).find(x => x.id === lone.data.transaction_id);
  assert.equal(t.type, 'transfer_internal');
  assert.equal(txs(gas).filter(x => x.account_id === 'ovo' && x.direction === 'in').length, 2);
});

test('split, void, link refund, tx.get history', () => {
  const gas = fresh();
  const t = gas.call('tx.create', { amount: 100000, category_id: 'makan', account_id: 'cash' }).data;
  assert.equal(gas.call('tx.split', { id: t.id, parts: [{ amount: 60000, category_id: 'makan' }, { amount: 30000, category_id: 'transport' }] }).error, 'split_sum_mismatch');
  const parts = gas.call('tx.split', { id: t.id, parts: [{ amount: 70000, category_id: 'makan' }, { amount: '30rb', category_id: 'transport' }] }).data;
  assert.equal(parts.length, 2);
  assert.equal(txs(gas).length, 2);
  const detail = gas.call('tx.get', { id: t.id }).data;
  assert.equal(detail.parts.length, 2);
  assert.ok(detail.history.some(h => h.action === 'split'));
  gas.call('tx.void', { id: t.id });
  assert.equal(txs(gas).length, 0);
  const buy = gas.call('tx.create', { amount: 45000, category_id: 'belanja_pribadi', account_id: 'cash' }).data;
  const back = gas.call('tx.create', { amount: 45000, direction: 'in', category_id: 'hadiah', account_id: 'cash' }).data;
  gas.call('tx.link', { id: back.id, linked_id: buy.id, as: 'refund' });
  assert.equal(gas.call('bootstrap', { fresh: true }).data.summary.out, 0);
});

test('Parser Lab: template upsert/test, rules, reparse failed raws', () => {
  const gas = fresh();
  const raw = cap(gas, 0, { source_app: 'Krom', title: 'Krom', body: 'Kamu bayar IDR 12.000 ke WARUNG' }); // generic parses this
  assert.equal(raw.data.parse_status, 'parsed');
  const failed = cap(gas, 1, { source_app: 'Jago', title: 'Jago', body: 'Saldo kamu berkurang Rp15.000 untuk NETFLIX' });
  assert.equal(failed.data.parse_status, 'failed');
  const tpl = { source_app: 'Jago', name: 'Jago berkurang', match_regex: 'berkurang Rp([0-9.]+) untuk (.+)$', field_map_json: { amount: 1, merchant: 2 }, direction: 'out' };
  assert.equal(gas.call('template.upsert', Object.assign({}, tpl, { match_regex: '(' })).error, 'invalid_regex');
  const test1 = gas.call('template.test', tpl).data;
  assert.equal(test1.matched, 1);
  gas.call('template.upsert', tpl);
  assert.ok(gas.call('template.list', {}).data.some(t => t.builtin));
  const rp = gas.call('raw.reparse', {}).data;
  assert.equal(rp.items[0].after, 'parsed');
  assert.equal(txs(gas).find(t => t.account_id === 'jago').merchant_raw, 'NETFLIX');
  gas.call('rule.upsert', { kind: 'keyword', keyword: 'netflix', category_id: 'hiburan', match: 'word' });
  assert.ok(gas.call('rule.list', {}).data.keyword.some(k => k.keyword === 'NETFLIX'));
  assert.equal(gas.call('rule.delete', { kind: 'keyword', key: 'NETFLIX' }).ok, true);
  assert.equal(gas.call('rule.delete', { kind: 'keyword', key: 'NETFLIX' }).error, 'not_found');
});

test('real BCA -> GoPay top-up (22 Dec): BCA Rp11,000 out + GoPay Rp10,000 in -> transfer pair + Rp1,000 fee', () => {
  const gas = fresh();
  cap(gas, 0, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 11,000.00 at Shopping.' });
  cap(gas, 0, { source_app: 'mBCA', title: 'BCA mobile', body: 'Financial Diary: Pengeluaran sebesar IDR 11,000.00 di kategori Belanja.' });
  cap(gas, 0, { source_app: 'GoPay', title: 'GoPay', body: 'Top up Rp10.000 via BCA Mobile banking udah masuk.' });
  const items = txs(gas);
  const gp = items.find(t => t.account_id === 'gopay');
  assert.equal(gp.direction, 'in');
  assert.equal(gp.amount, 10000);
  assert.equal(gp.type, 'transfer_internal');
  const bca = items.find(t => t.account_id === 'bca' && t.type !== 'fee');
  assert.equal(bca.type, 'transfer_internal');
  assert.equal(bca.linked_id, gp.id);
  const fee = items.find(t => t.type === 'fee');
  assert.equal(fee.amount, 1000);
  assert.equal(fee.account_id, 'bca');
  assert.equal(bca.amount, 10000, 'transfer = what arrived; with the fee BCA goes down by exactly 11,000');
  assert.equal(gas.call('bootstrap', { fresh: true }).data.summary.out, 1000);
});

test('Phase 2: budget alert at 80% in the capture reply (iPhone notification), once; 100% later; digest skips delivered alerts', () => {
  const gas = fresh();
  gas.call('rule.upsert', { kind: 'keyword', keyword: 'SPBU', category_id: 'bensin' });
  assert.equal(gas.call('budget.set', { category_id: 'bensin', limit: 100000 }).ok, true);
  const mk = (amt) => gas.call('tx.create', { amount: amt, direction: 'out', account_id: 'cash', category_id: 'bensin', merchant: 'SPBU' });
  assert.equal(mk(50000).notify, null);
  const a80 = mk(30000).notify;
  assert.match(a80, /80%: Rp80,000 of Rp100K\. Rp20,000 left for \d+ days?\./);
  assert.equal(mk(5000).notify, null);                 // 85%: already alerted
  assert.match(mk(20000).notify, /over budget by Rp5,000/); // 105%
  const list = gas.call('budget.list', {}).data;
  const row = list.rows.find(r => r.category_id === 'bensin');
  assert.equal(row.used, 105000);
  assert.equal(row.pct, 105);
  assert.equal(list.budgeted_used, 105000);
  assert.equal(list.rows[0].category_id, 'bensin');
  // app-channel alerts are repeated once in the digest, then not again
  const d1 = gas.call('digest', {}).notify;
  assert.match(d1, /over budget/);
  const d2 = gas.call('digest', {}).notify;
  assert.ok(!d2 || !/over budget/.test(d2));
  // bootstrap carries the home budgets
  assert.equal(gas.call('bootstrap', { fresh: true }).data.budgets[0].category_id, 'bensin');
});

test('Phase 2: voiding brings usage under the threshold, so the alert can fire again', () => {
  const gas = fresh();
  gas.call('budget.set', { category_id: 'makan', limit: 100000 });
  const t = gas.call('tx.create', { amount: 90000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'Warung' });
  assert.match(t.notify, /90%/);
  assert.equal(gas.call('tx.void', { id: t.data.id }).ok, true);
  assert.equal(gas.ss.getSheetByName('AlertsSent').getLastRow(), 1);
  assert.match(gas.call('tx.create', { amount: 85000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'Warung' }).notify, /85%/);
});

test('Phase 2: health lists the account apps; manual period start moves period_id', () => {
  const gas = fresh();
  cap(gas, 0, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 11,000.00 at Shopping.' });
  const h = gas.call('health', {}).data;
  const bca = h.apps.find(a => a.app === 'myBCA');
  assert.equal(bca.n7, 1);
  assert.equal(bca.status, 'green');
  assert.ok(h.apps.find(a => a.app === 'Kredivo'));
  const before = gas.call('bootstrap', { fresh: true }).data.period.id;
  const start = new Date(T0 - 60 * 60000).toISOString();
  const p = gas.call('period.start', { start_at: start }).data;
  assert.notEqual(p.id, before);
  assert.equal(txs(gas)[0].period_id, p.id);
  gas.call('period.reset', { start_at: p.start_at });
  assert.equal(gas.call('bootstrap', { fresh: true }).data.period.id, before);
});

test('Phase 2: an AlertsSent tab with the old header gets the new columns automatically', () => {
  const gas = fresh();
  const sh = gas.ss.getSheetByName('AlertsSent');
  // simulate the old 4-column header
  sh.getRange(1, 1, 1, 6).setValues([['period_id', 'category_id', 'threshold', 'sent_at', '', '']]);
  gas.call('budget.set', { category_id: 'makan', limit: 100000 });
  gas.call('tx.create', { amount: 90000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'Warung' });
  assert.match(gas.call('digest', {}).notify, /90%/);
  const d2 = gas.call('digest', {}).notify;
  assert.ok(!d2 || !/90%/.test(d2));
});

test('Phase 2: an uncertain capture (needs review) does not send an iPhone budget alert; a sure one does', () => {
  const gas = fresh();
  gas.call('budget.set', { category_id: 'lain', limit: 10000 });
  const r = cap(gas, 0, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 11,000.00 at Shopping.' });
  assert.equal(r.notify, null);
  gas.call('budget.set', { category_id: 'makan', limit: 30000 });
  gas.call('rule.upsert', { kind: 'merchant', merchant_norm: 'KOPI SEJAHTERA', category_id: 'makan' });
  const s = cap(gas, 1, F.F1); // fictitious fixture, Rp25,000 at KOPI SEJAHTERA
  assert.match(s.notify || '', /83%/);
});

test('speed: read requests use the table cache; writes invalidate it; fresh bypasses it', () => {
  const gas = fresh();
  gas.call('tx.create', { amount: 10000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'A' });
  assert.equal(gas.call('tx.list', {}).data.total, 1);           // fills the cache
  // an edit made directly in the spreadsheet is not seen by cached reads ...
  const sh = gas.ss.getSheetByName('Transactions');
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.getRange(2, h.indexOf('status') + 1, 1, 1).setValues([['void']]);
  assert.equal(gas.call('tx.list', {}).data.total, 1);
  // ... until a Refresh (fresh) ... (the list hides void rows)
  assert.equal(gas.call('tx.list', { fresh: true }).data.total, 0);
  // ... and any write through Diana is visible right away
  gas.call('tx.create', { amount: 20000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'B' });
  const items = gas.call('tx.list', {}).data.items;
  assert.deepEqual(items.map(t => t.merchant_raw), ['B']);
});

test('speed: a write against a stale cached row re-reads the sheet and never overwrites a manual edit', () => {
  const gas = fresh();
  const a = gas.call('tx.create', { amount: 10000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'A' }).data;
  gas.call('tx.list', {}); // cache filled
  // manual edit in the spreadsheet: note changed
  const sh = gas.ss.getSheetByName('Transactions');
  const h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.getRange(2, h.indexOf('note') + 1, 1, 1).setValues([['typed in the sheet']]);
  // Diana edits the category through the app: must keep the manual note and hit the right row
  gas.call('tx.update', { id: a.id, category_id: 'transport', remember_merchant: false });
  const t = gas.call('tx.get', { id: a.id, fresh: true }).data.tx;
  assert.equal(t.category_id, 'transport');
  assert.equal(t.note, 'typed in the sheet');
});

test('speed: rows shifted by a manual delete -> the write still lands on the right transaction', () => {
  const gas = fresh();
  const mk = (m) => gas.call('tx.create', { amount: 10000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: m }).data;
  mk('FIRST'); const b = mk('SECOND');
  gas.call('tx.list', {}); // cache filled: SECOND is on row 3
  gas.ss.getSheetByName('Transactions').deleteRow(2); // owner deletes FIRST by hand: SECOND moves to row 2
  gas.call('tx.update', { id: b.id, note: 'hello' });
  const items = gas.call('tx.list', { fresh: true }).data.items;
  assert.deepEqual(items.map(t => [t.merchant_raw, t.note]), [['SECOND', 'hello']]);
});

test('digest via the Diana Capture shortcut: capture with {kind: "digest"} runs the digest, stores no raw', () => {
  const gas = fresh();
  const before = gas.call('raw.list', {}).data;
  const r = gas.post({ key: gas.key, action: 'capture', data: JSON.stringify({ kind: 'digest', received_at: new Date().toISOString() }) });
  assert.equal(r.ok, true);
  assert.ok(r.data && typeof r.data.lines === 'number');
  assert.deepEqual(gas.call('raw.list', {}).data, before);
});

// ---------------------------------------------------------------- Phase 3
const acct = (gas, id) => gas.call('recon.list', {}).data.accounts.find(a => a.id === id);
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

test('Phase 3 acceptance: after the check every account matches with Rp0 difference', () => {
  const gas = fresh();
  gas.call('account.upsert', { id: 'bca', opening_balance: 0, opening_date: minsAgo(1440) });
  gas.call('tx.create', { amount: 25000, direction: 'out', account_id: 'bca', category_id: 'makan', merchant: 'Lunch', occurred_at: minsAgo(30) });
  // first check: BCA shows Rp975,000 in the app; expected -25,000 → set the starting balance
  let r = gas.call('recon.submit', { account_id: 'bca', actual_balance: 975000 }).data;
  assert.equal(r.needs_resolution, true);
  assert.equal(r.diff, 1000000);
  assert.ok(r.options.includes('opening'));
  r = gas.call('recon.submit', { account_id: 'bca', actual_balance: 975000, resolution: { kind: 'opening' } }).data;
  assert.equal(r.status, 'resolved');
  assert.equal(acct(gas, 'bca').expected, 975000);
  // a week later a Rp6,500 admin fee was missed → fee in Bank Fees, then matched
  r = gas.call('recon.submit', { account_id: 'bca', actual_balance: 968500, resolution: { kind: 'fee' } }).data;
  assert.equal(r.tx.type, 'fee');
  assert.equal(r.tx.category_id, 'biaya_bank');
  assert.equal(acct(gas, 'bca').expected, 968500);
  // every other account: 0 = 0 → matched
  for (const a of gas.call('recon.list', {}).data.accounts.filter(x => x.id !== 'bca')) {
    assert.equal(gas.call('recon.submit', { account_id: a.id, actual_balance: a.expected }).data.status, 'matched', a.id);
  }
  const all = gas.call('recon.list', {}).data.accounts;
  assert.ok(all.every(a => a.status === 'matched'));
  assert.ok(all.every(a => a.expected === (a.last_reconciled_balance || 0)));
  // cash: unexplained → adjustment (not in budgets)
  r = gas.call('recon.submit', { account_id: 'cash', actual_balance: -1000, resolution: { kind: 'adjustment' } }).data;
  assert.equal(r.tx.type, 'adjustment');
});

test('Phase 3: editing a transaction before a check re-opens it; adding one later does not', () => {
  const gas = fresh();
  gas.call('account.upsert', { id: 'ovo', opening_balance: 0, opening_date: minsAgo(1440) });
  const t = gas.call('tx.create', { amount: 10000, direction: 'out', account_id: 'ovo', category_id: 'makan', merchant: 'A', occurred_at: minsAgo(60) }).data;
  gas.call('recon.submit', { account_id: 'ovo', actual_balance: 0, resolution: { kind: 'opening' } });
  assert.equal(acct(gas, 'ovo').status, 'matched');
  assert.ok(gas.call('tx.get', { id: t.id }).data.locked_at);
  // a late notification of an older payment: already in the real balance → the check stays
  gas.call('tx.create', { amount: 5000, direction: 'out', account_id: 'ovo', category_id: 'makan', merchant: 'B', occurred_at: minsAgo(50) });
  assert.equal(acct(gas, 'ovo').status, 'matched');
  // a category change doesn't touch balances
  gas.call('tx.update', { id: t.id, category_id: 'transport', remember_merchant: false });
  assert.equal(acct(gas, 'ovo').status, 'matched');
  // the amount does
  gas.call('tx.void', { id: t.id });
  const o = acct(gas, 'ovo');
  assert.equal(o.status, 'never');
  assert.equal(o.expected, 10000 - 5000); // opening (+10,000 from the check) − B; A is void
});

test('Phase 3 acceptance: Kredivo Rp3M in 3 months adds Rp3M + interest to the debt at once, Rp1M per period to the budget', () => {
  const gas = fresh();
  gas.call('budget.set', { category_id: 'belanja_pribadi', limit: 2000000 });
  const t = gas.call('tx.create', { amount: 3000000, direction: 'out', account_id: 'kredivo', category_id: 'belanja_pribadi', merchant: 'Phone' }).data;
  const period = t.period_id;
  const debtBefore = acct(gas, 'kredivo').expected;
  const r = gas.call('installment.create', { tx_id: t.id, months: 3, total_payable: 3240000 });
  assert.equal(r.ok, true);
  assert.equal(r.data.parent.type, 'installment_parent');
  assert.equal(acct(gas, 'kredivo').expected, debtBefore + 240000); // the debt now includes the interest
  const used = gas.call('budget.list', { period_id: period }).data.rows.find(x => x.category_id === 'belanja_pribadi').used;
  assert.equal(used, 1000000);
  const plans = gas.call('recon.list', {}).data.installments;
  assert.equal(plans.length, 1);
  assert.equal(plans[0].months_left, 2);
  assert.equal(plans[0].charged_so_far, 1080000);
  // cancel → a normal purchase again, interest voided
  gas.call('installment.cancel', { plan_id: plans[0].id });
  assert.equal(acct(gas, 'kredivo').expected, debtBefore);
  assert.equal(gas.call('budget.list', { period_id: period }).data.rows.find(x => x.category_id === 'belanja_pribadi').used, 3000000);
});

// ---------------------------------------------------------------- Phase 4
test('Phase 4: insights.get answers for the current period with totals, merchants and debts', () => {
  const gas = fresh();
  gas.call('budget.set', { category_id: 'makan', limit: 1000000 });
  gas.call('tx.create', { amount: 25000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'Kopi' });
  gas.call('tx.create', { amount: 40000, direction: 'out', account_id: 'kredivo', category_id: 'makan', merchant: 'Lunch' });
  const r = gas.call('insights.get', {});
  assert.equal(r.ok, true);
  const x = r.data;
  assert.equal(x.period.is_current, true);
  assert.equal(x.totals.out, 65000);
  assert.equal(x.top_merchants[0].name, 'Lunch');
  assert.equal(x.daily.budget_total, 1000000);
  assert.equal(x.debts.total, 40000);
  assert.equal(x.small.count, 1);
  // the previous period answers too
  assert.equal(gas.call('insights.get', { period_id: x.previous.id }).data.period.id, x.previous.id);
});

test('Phase 4: export.csv returns the period as CSV, formulas neutralised, void rows left out', () => {
  const gas = fresh();
  gas.call('tx.create', { amount: 25000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: '=HYPERLINK("x")', note: 'a, "b"' });
  const v = gas.call('tx.create', { amount: 1000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'gone' }).data;
  gas.call('tx.void', { id: v.id });
  const r = gas.call('export.csv', {}).data;
  assert.equal(r.rows, 1);
  const lines = r.csv.trim().split('\r\n');
  assert.equal(lines[0], 'Date,Time,Account,Direction,Type,Amount,Signed amount,Merchant,Category,Status,Note,Period,ID');
  assert.ok(lines[1].includes(',25000,-25000,"\'=HYPERLINK(""x"")",'));
  assert.ok(lines[1].includes(',"a, ""b""",'));
  assert.ok(/^diana-\d{8}-\d{8}\.csv$/.test(r.filename));
  assert.equal(gas.call('export.csv', { include_void: true }).data.rows, 2);
});

test('Phase 4: an entry saved offline and sent twice (same client_ref) is recorded once', () => {
  const gas = fresh();
  const d = { amount: 15000, direction: 'out', account_id: 'cash', category_id: 'makan', merchant: 'Parkir', client_ref: 'c-123' };
  const a = gas.call('tx.create', d).data;
  const b = gas.call('tx.create', d).data;
  assert.equal(a.id, b.id);
  assert.equal(gas.call('tx.list', {}).data.total, 1);
});

test('Phase 4: the digest reminds a subscription 3 days before it is due', () => {
  const gas = fresh();
  const day = 86400000, now = Date.now();
  const iso = (ms) => new Date(ms).toISOString();
  // same day-of-month as 3 days from now, one and two months back
  const due = new Date(now + 3 * day);
  const back = (k) => { const d = new Date(due); d.setUTCMonth(d.getUTCMonth() - k); return iso(d.getTime()); };
  for (const k of [2, 1]) gas.call('tx.create', { amount: 186000, direction: 'out', account_id: 'bca', category_id: 'hiburan', merchant: 'Netflix', occurred_at: back(k) });
  const subs = gas.call('insights.get', {}).data.subscriptions;
  assert.equal(subs.length, 1);
  const text = gas.call('digest', {}).notify || '';
  if (subs[0].days_until === 3) assert.ok(text.includes('Netflix Rp186,000 is due in 3 days'), text);
});

test('real BCA incoming transfer (22 Dec): recorded once as money in; an old wrong row is fixed by re-reading it', () => {
  const gas = fresh();
  const MY = { source_app: 'myBCA', title: 'Financial Diary', body: 'You received IDR 30,540,592.00 from ****IVO ****NCE *N at Account Transfer category.' };
  const MB = { source_app: 'BCA mobile', title: 'BCA mobile', body: 'Financial Diary: Pemasukan sebesar IDR 30,540,592.00 dari ****IVO ****NCE *N di kategori Transfer Rekening.' };
  // what happened before the templates existed: switch them off and capture
  for (const id of ['tpl_mybca_received', 'tpl_mbca_pemasukan']) {
    const r = gas.call('template.upsert', { id, source_app: 'x', name: id, match_regex: 'x([0-9]+)', field_map_json: { amount: 1 }, direction: 'in', active: false });
    assert.equal(r.ok, true, JSON.stringify(r));
  }
  const first = cap(gas, 0, MB);
  assert.equal(first.ok, true);
  cap(gas, 0, MY);
  let live = txs(gas).filter(t => t.status !== 'void');
  assert.equal(live.length, 1);
  assert.equal(live[0].direction, 'out');                     // the bug
  // templates on again and re-read the notice
  for (const b of gas.g.DianaTemplates.BUILTINS.filter(t => /received|pemasukan/.test(t.id))) {
    assert.equal(gas.call('template.upsert', Object.assign({}, b, { active: true })).ok, true);
  }
  const rr = gas.call('raw.reparse', { id: first.data.raw_id, force: true });
  assert.equal(rr.ok, true, JSON.stringify(rr));
  assert.deepEqual(rr.data.items.map(i => i.after), ['parsed', 'duplicate']);
  assert.equal(gas.call('raw.reparse', { id: first.data.raw_id, force: true }).ok, true); // twice is harmless
  live = txs(gas).filter(t => t.status !== 'void');
  assert.equal(live.length, 1);
  assert.equal(live[0].direction, 'in');
  assert.equal(live[0].amount, 30540592);
  assert.equal(live[0].type, 'income');
});

test('real BCA credit card payment (22 Dec): myBCA + mBCA = one transfer from BCA to the card, not spending', () => {
  const gas = fresh();
  cap(gas, 0, { source_app: 'mBCA', title: 'BCA mobile', body: 'Financial Diary: Pengeluaran sebesar IDR 4,882,396.00 di kategori Pembayaran Kartu Kredit/Paylater BCA.' });
  cap(gas, 0, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 4,882,396.00 at Credit Card/Paylater BCA Payment.' });
  const live = txs(gas).filter(t => t.status !== 'void');
  assert.equal(live.length, 2, JSON.stringify(live.map(t => [t.account_id, t.direction, t.type])));
  const out = live.find(t => t.account_id === 'bca'), inn = live.find(t => t.account_id === 'bca_cc');
  assert.deepEqual([out.direction, out.type, out.amount], ['out', 'transfer_internal', 4882396]);
  assert.deepEqual([inn.direction, inn.type, inn.amount], ['in', 'transfer_internal', 4882396]);
  assert.equal(out.linked_id, inn.id);
  assert.equal(out.merchant_raw, 'Card payment to BCA Credit Card');
});

test('real Kredivo repayment from BCA (22 Dec): bank out + Kredivo notice = ONE bill (Bills & Utilities, in the budget)', () => {
  const gas = fresh();
  cap(gas, 0, { source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 887,641.00 at Payment.' });
  cap(gas, 0, { source_app: 'mBCA', title: 'BCA mobile', body: 'Financial Diary: Pengeluaran sebesar IDR 887,641.00 di kategori Pembayaran.' });
  cap(gas, 0, { source_app: 'Kredivo', title: 'Terima kasih telah membayar', body: 'Pembayaranmu sejumlah Rp887.641 sudah kami terima dan akan diproses dalam waktu 3 jam ke depan ya.' });
  const live = txs(gas).filter(t => t.status !== 'void');
  assert.equal(live.length, 1, JSON.stringify(live.map(t => [t.account_id, t.direction, t.type])));
  const out = live[0];
  assert.deepEqual([out.account_id, out.type, out.category_id, out.amount, out.status], ['bca', 'expense', 'tagihan', 887641, 'confirmed']);
  assert.equal(out.merchant_raw, 'Kredivo payment');
  assert.equal(gas.call('bootstrap', { fresh: true }).data.summary.out, 887641);
});

test('Kredivo notice first, bank second -> still one bill', () => {
  const gas = fresh();
  cap(gas, 0, { source_app: 'Kredivo', title: 'Terima kasih telah membayar', body: 'Pembayaranmu sejumlah Rp887.641 sudah kami terima dan akan diproses dalam waktu 3 jam ke depan ya.' });
  cap(gas, 0, { source_app: 'mBCA', title: 'BCA mobile', body: 'Financial Diary: Pengeluaran sebesar IDR 887,641.00 di kategori Pembayaran.' });
  const live = txs(gas).filter(t => t.status !== 'void');
  assert.equal(live.length, 1);
  assert.deepEqual([live[0].account_id, live[0].type, live[0].category_id], ['bca', 'expense', 'tagihan']);
});

test('bootstrap has the Safe to spend numbers', () => {
  const gas = fresh();
  const s = gas.call('bootstrap', { fresh: true }).data.safe;
  assert.ok(s && typeof s.safe === 'number' && Array.isArray(s.cash_rows));
});

test('plan.* routes: payment, goal, saving, pause; Safe to spend follows', () => {
  const gas = fresh();
  const due = gas.call('bootstrap', { fresh: true }).data.period.start_at.slice(0, 10); // inside this period: before payday
  let v = gas.call('plan.save', { kind: 'payment', name: 'Tax', amount: '3.300.000', category_id: 'pajak', due }).data;
  assert.equal(v.payments.length, 1);
  assert.equal(v.payments[0].remaining, 3300000);
  v = gas.call('plan.save', { kind: 'goal', name: 'Emergency fund', amount: 45000000, monthly: 1000000, kept_in: 'bca' }).data;
  const g = v.goals[0];
  assert.equal(g.due, 1000000);
  v = gas.call('plan.saving', { goal_id: g.id, amount: 1000000, kept_in: 'bca' }).data;
  assert.equal(v.goals[0].due, 0);
  v = gas.call('plan.pause', { goal_id: g.id, paused: true }).data;
  assert.equal(v.goals[0].paused, true);
  const safe = gas.call('bootstrap', { fresh: true }).data.safe;
  assert.equal(safe.planned, 3300000);
  assert.equal(safe.goals, 1000000, 'money set aside but kept in BCA is not spendable');
  assert.ok(gas.call('plan.save', { kind: 'payment', name: 'x', amount: 1, category_id: 'gaji', due }).error, 'income category refused');
  v = gas.call('plan.remove', { id: g.id }).data;
  assert.equal(v.goals.length, 0);
});

test('a budget with from_period starts in that period', () => {
  const gas = fresh();
  gas.call('budget.set', { category_id: 'sewa', limit: 1000000 });
  const pid = gas.call('bootstrap', { fresh: true }).data.period.id;
  let rows = gas.call('bootstrap', { fresh: true }).data.budgets;
  assert.ok(rows.some((r) => r.category_id === 'sewa'));
  const n = pid.replace(/\d{4}-\d{2}$/, (ym) => { const [y, m] = ym.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; });
  gas.g.Repo.update('Budgets', 'sewa', { from_period: n }, 'category_id');
  gas.g.Repo.readCacheBust();
  rows = gas.call('bootstrap', { fresh: true }).data.budgets;
  assert.ok(!rows.some((r) => r.category_id === 'sewa'), 'rent not budgeted before its start period');
  assert.ok(!gas.call('bootstrap', { fresh: true }).data.safe.fixed_rows.some((r) => r.category_id === 'sewa'));
});

test('Morning automation: capture {kind: morning} answers with a notification, writes nothing', () => {
  const gas = fresh();
  gas.call('budget.set', { category_id: 'makan', limit: 3000000 });
  const before = gas.call('tx.list', {}).data.total;
  const r = gas.post({ key: gas.key, action: 'capture', data: JSON.stringify({ kind: 'morning' }) });
  assert.equal(r.ok, true);
  assert.match(r.notify, /^☀️ /);
  assert.match(r.notify, /Safe to spend/);
  assert.equal(gas.call('tx.list', {}).data.total, before);
});

test('raw.ignore: an ad with an amount leaves Failed (and the Home warning); optional word ignores the next one', () => {
  const gas = fresh();
  const ad = { source_app: 'OVO', title: 'Bonus Rp5.000 buat kamu! 🎉', body: 'Pake OVO min. Rp5.000 sesering mungkin, dapetin hadiah!' };
  gas.post({ key: gas.key, action: 'capture', data: JSON.stringify(Object.assign({ received_at: new Date().toISOString() }, ad)) });
  const failed = gas.call('raw.list', { status: 'failed' }).data.items;
  assert.equal(failed.length, 1);
  assert.equal(gas.call('raw.ignore', { id: failed[0].id, word: 'ab' }).error, 'word_too_short');
  const r = gas.call('raw.ignore', { id: failed[0].id, word: 'sesering mungkin' });
  assert.equal(r.ok, true);
  assert.equal(r.data.word_added, 'sesering mungkin');
  assert.equal(gas.call('raw.list', { status: 'failed' }).data.items.length, 0);
  assert.equal(gas.call('bootstrap', { fresh: true }).data.counts.raw_failed_7d, 0);
  // the next copy of the ad is ignored on arrival
  gas.post({ key: gas.key, action: 'capture', data: JSON.stringify(Object.assign({ received_at: new Date().toISOString() }, ad, { title: 'Bonus lagi Rp5.000' })) });
  assert.equal(gas.call('raw.list', { status: 'failed' }).data.items.length, 0);
  // a notification that made a transaction can't be removed here
  gas.post({ key: gas.key, action: 'capture', data: JSON.stringify({ source_app: 'myBCA', title: 'Financial Diary', body: 'You spent IDR 25,000.00 at Food & Beverage.', received_at: new Date().toISOString() }) });
  const parsed = gas.call('raw.list', { status: 'parsed' }).data.items[0];
  assert.equal(gas.call('raw.ignore', { id: parsed.id }).error, 'raw_has_tx');
});

test('Salary rule end to end: BCA "You received" >= 23M on the 22nd → Salary and a new period starts that day', () => {
  const gas = fresh();
  const at = '2026-11-22T16:00:00+07:00';
  const r = gas.post({ key: gas.key, action: 'capture', data: JSON.stringify({ source_app: 'myBCA', title: 'Financial Diary',
    body: 'You received IDR 30,540,592.00 from PT EMPLOYER at Account Transfer category.', received_at: at }) });
  assert.equal(r.ok, true);
  const t = gas.call('tx.list', {}).data.items.find(x => x.amount === 30540592);
  assert.equal(t.category_id, 'gaji');
  assert.equal(t.direction, 'in');
  assert.equal(t.period_id, 'P2026-11');
});
