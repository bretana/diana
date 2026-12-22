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
  if (!ss) throw new Error('Run this from the Apps Script bound to the Diana spreadsheet (Extensions → Apps Script).');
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
  // seed categories; a category added in a later version (e.g. Home Renovation, Taxes) is added once, by id
  var haveCats = {};
  Repo.all('Categories').forEach(function (c) { haveCats[c.id] = true; });
  DianaSchema.seed.categories.forEach(function (c) { if (!haveCats[c.id]) Repo.insert('Categories', c); });
  if (!Repo.all('KeywordRules').length) DianaSchema.seed.keywordRules.forEach(function (k) { Repo.insert('KeywordRules', k); });
  else {
    // add seed keywords that are missing (e.g. English words added later); existing rules are untouched
    var haveKw = {};
    Repo.all('KeywordRules').forEach(function (k) { haveKw[String(k.keyword).toUpperCase()] = true; });
    DianaSchema.seed.keywordRules.forEach(function (k) { if (!haveKw[k.keyword]) Repo.insert('KeywordRules', k); });
  }
  migrateSeedNames_();
  var existing = Repo.settings();
  var stored = {};
  Repo.all('Settings').forEach(function (r) { stored[r.key] = true; });
  Object.keys(DianaSchema.seed.settings).forEach(function (k) {
    if (!stored[k]) Repo.insert('Settings', { key: k, value: existing[k] });
  });

  if (!props.getProperty('API_KEY')) props.setProperty('API_KEY', generateKey_());
  Logger.log('✅ Setup complete. Run showApiKey() to see the API key.');
}

function showApiKey() {
  Logger.log('Diana API key: ' + PropertiesService.getScriptProperties().getProperty('API_KEY'));
  Logger.log('Do not share or commit this key.');
}

function rotateApiKey() {
  PropertiesService.getScriptProperties().setProperty('API_KEY', generateKey_());
  Logger.log('🔁 New API key: ' + PropertiesService.getScriptProperties().getProperty('API_KEY'));
  Logger.log('The old key stops working immediately. Update the "Diana Capture" shortcut and the PWA (More → Security).');
}

/** Renames rows that still carry an old (Indonesian) seed name to the current English seed name. */
function migrateSeedNames_() {
  var legacy = DianaSchema.legacyNames;
  var renamed = 0;
  [['Accounts', 'accounts', DianaSchema.seed.accounts], ['Categories', 'categories', DianaSchema.seed.categories]].forEach(function (t) {
    var current = {};
    t[2].forEach(function (r) { current[r.id] = r.name; });
    Repo.all(t[0]).forEach(function (row) {
      var old = legacy[t[1]][row.id];
      if (old && row.name === old && current[row.id] && current[row.id] !== old) {
        Repo.update(t[0], row.id, { name: current[row.id] });
        renamed++;
      }
    });
  });
  var settings = Repo.settings();
  Object.keys(legacy.settings).forEach(function (k) {
    if (settings[k] === legacy.settings[k]) { Repo.setSetting(k, DianaSchema.seed.settings[k]); renamed++; }
  });
  if (renamed) Logger.log('Renamed ' + renamed + ' item(s) to English.');
}

function generateKey_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

// ------------------------------------------------------------------ Telegram

function telegramDetectChatId() {
  var res = Telegram.api('getUpdates', {});
  if (!res.ok) { Logger.log('Failed: ' + JSON.stringify(res) + '\nIf a webhook is already active, run telegramDeleteWebhook() first.'); return; }
  var chats = {};
  (res.result || []).forEach(function (u) {
    var m = u.message || u.edited_message;
    if (m && m.chat) chats[m.chat.id] = (m.chat.username || m.chat.first_name || '') + ' (' + m.chat.type + ')';
  });
  var ids = Object.keys(chats);
  if (!ids.length) { Logger.log('No messages yet. Send "hello" to the bot first, then run this again.'); return; }
  if (ids.length === 1) {
    PropertiesService.getScriptProperties().setProperty('TELEGRAM_CHAT_ID', ids[0]);
    Logger.log('✅ TELEGRAM_CHAT_ID saved: ' + ids[0] + ' ' + chats[ids[0]]);
  } else {
    Logger.log('More than one chat found; set TELEGRAM_CHAT_ID manually in Script Properties:\n' +
      ids.map(function (i) { return i + ' ' + chats[i]; }).join('\n'));
  }
}

function telegramSetWebhook() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('WEBAPP_URL');
  if (!url) throw new Error('Set the WEBAPP_URL Script Property to the Web App URL (.../exec) first.');
  if (!props.getProperty('TELEGRAM_CHAT_ID')) throw new Error('Run telegramDetectChatId() first.');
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
