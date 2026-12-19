/**
 * Diana — fungsi yang dijalankan MANUAL dari editor Apps Script (menu Run).
 * Tidak bisa dipanggil lewat Web App.
 *
 *  1. setup()                 buat semua tab + header + data awal, buat API key
 *  2. showApiKey()            tampilkan API key di Execution log
 *  3. rotateApiKey()          ganti API key (Shortcut & PWA perlu diperbarui)
 *  Telegram:
 *  4. telegramDetectChatId()  kirim pesan apa saja ke bot dulu, lalu jalankan ini
 *  5. telegramSetWebhook()    arahkan bot ke Web App (isi WEBAPP_URL dulu)
 *     telegramWebhookInfo() / telegramDeleteWebhook()
 */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('Jalankan dari Apps Script yang terikat ke spreadsheet Diana (Extensions → Apps Script).');
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SPREADSHEET_ID', ss.getId());

  Object.keys(DianaSchema.tables).forEach(function (name) {
    var cols = DianaSchema.columnNames(name);
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    // Semua kolom teks polos: tanggal/angka tidak diubah otomatis oleh Sheets
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(cols.length, sh.getMaxColumns())).setNumberFormat('@');
    var current = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : [];
    if (!current.join('')) {
      sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
      sh.setFrozenRows(1);
    } else {
      // tambahkan kolom baru (migrasi ringan) tanpa mengubah urutan yang ada
      var missing = cols.filter(function (c) { return current.indexOf(c) < 0; });
      if (missing.length) sh.getRange(1, current.length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
    }
  });

  var sheet1 = ss.getSheetByName('Sheet1') || ss.getSheetByName('Sheet 1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(sheet1);

  Repo.resetRequestCache();
  var now = DianaUtil.nowIso();
  if (!Repo.all('Accounts').length) {
    DianaSchema.seed.accounts.forEach(function (a) {
      Repo.insert('Accounts', {
        id: a.id, name: a.name, type: a.type, is_liability: a.is_liability, family: a.family,
        source_apps: a.source_apps, opening_balance: 0, opening_date: now,
        last_reconciled_at: '', last_reconciled_balance: null, active: true
      });
    });
  }
  if (!Repo.all('Categories').length) DianaSchema.seed.categories.forEach(function (c) { Repo.insert('Categories', c); });
  if (!Repo.all('KeywordRules').length) DianaSchema.seed.keywordRules.forEach(function (k) { Repo.insert('KeywordRules', k); });
  var existing = Repo.settings();
  var stored = {};
  Repo.all('Settings').forEach(function (r) { stored[r.key] = true; });
  Object.keys(DianaSchema.seed.settings).forEach(function (k) {
    if (!stored[k]) Repo.insert('Settings', { key: k, value: existing[k] });
  });

  if (!props.getProperty('API_KEY')) props.setProperty('API_KEY', generateKey_());
  Logger.log('✅ Setup selesai. Jalankan showApiKey() untuk melihat API key.');
}

function showApiKey() {
  Logger.log('API key Diana: ' + PropertiesService.getScriptProperties().getProperty('API_KEY'));
  Logger.log('Jangan bagikan atau commit key ini.');
}

function rotateApiKey() {
  PropertiesService.getScriptProperties().setProperty('API_KEY', generateKey_());
  Logger.log('🔁 API key baru: ' + PropertiesService.getScriptProperties().getProperty('API_KEY'));
  Logger.log('Key lama langsung tidak berlaku. Perbarui shortcut "Diana Capture" dan PWA (Lainnya → Keamanan).');
}

function generateKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

// ------------------------------------------------------------------ Telegram

function telegramDetectChatId() {
  var res = Telegram.api('getUpdates', {});
  if (!res.ok) { Logger.log('Gagal: ' + JSON.stringify(res) + '\nJika webhook sudah aktif, jalankan telegramDeleteWebhook() dulu.'); return; }
  var chats = {};
  (res.result || []).forEach(function (u) {
    var m = u.message || u.edited_message;
    if (m && m.chat) chats[m.chat.id] = (m.chat.username || m.chat.first_name || '') + ' (' + m.chat.type + ')';
  });
  var ids = Object.keys(chats);
  if (!ids.length) { Logger.log('Belum ada pesan. Kirim "halo" ke bot dulu, lalu jalankan lagi.'); return; }
  if (ids.length === 1) {
    PropertiesService.getScriptProperties().setProperty('TELEGRAM_CHAT_ID', ids[0]);
    Logger.log('✅ TELEGRAM_CHAT_ID disimpan: ' + ids[0] + ' ' + chats[ids[0]]);
  } else {
    Logger.log('Lebih dari satu chat ditemukan, isi TELEGRAM_CHAT_ID manual di Script Properties:\n' +
      ids.map(function (i) { return i + ' ' + chats[i]; }).join('\n'));
  }
}

function telegramSetWebhook() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('WEBAPP_URL');
  if (!url) throw new Error('Isi Script Property WEBAPP_URL dengan URL Web App (.../exec) dulu.');
  if (!props.getProperty('TELEGRAM_CHAT_ID')) throw new Error('Jalankan telegramDetectChatId() dulu.');
  var secret = props.getProperty('TELEGRAM_WEBHOOK_SECRET');
  var hook = url + (secret ? '?s=' + encodeURIComponent(secret) : '');
  var res = Telegram.api('setWebhook', { url: hook, allowed_updates: ['message', 'edited_message'], drop_pending_updates: true });
  Logger.log(JSON.stringify(res));
}

function telegramWebhookInfo() {
  var res = Telegram.api('getWebhookInfo', {});
  if (res.result && res.result.url) res.result.url = res.result.url.replace(/\?s=.*/, '?s=***');
  Logger.log(JSON.stringify(res, null, 2));
}

function telegramDeleteWebhook() {
  Logger.log(JSON.stringify(Telegram.api('deleteWebhook', {})));
}
