/**
 * Diana — bot Telegram sebagai input cadangan (Bagian 13).
 *
 * Validasi: whitelist chat_id pemilik (Script Property TELEGRAM_CHAT_ID), wajib.
 * Catatan teknis: Apps Script TIDAK bisa membaca header HTTP, jadi header
 * X-Telegram-Bot-Api-Secret-Token tidak bisa diperiksa. Sebagai gantinya, jika Script Property
 * TELEGRAM_WEBHOOK_SECRET diisi, webhook didaftarkan dengan ?s=<secret> dan dicek di sini.
 * Telegram mengirim ulang update jika balasan bukan 200 (Apps Script membalas 302), jadi update_id di-dedupe.
 */
var Telegram = (function () {
  function props() { return PropertiesService.getScriptProperties(); }

  function ok() { return ContentService.createTextOutput('ok'); }

  function handleUpdate(update, e) {
    var p = props();
    var secret = p.getProperty('TELEGRAM_WEBHOOK_SECRET');
    if (secret && !(e && e.parameter && e.parameter.s === secret)) return ok();

    var msg = update.message || update.edited_message;
    if (!msg || !msg.chat || typeof msg.text !== 'string') return ok();
    var allowed = p.getProperty('TELEGRAM_CHAT_ID');
    if (!allowed || String(msg.chat.id) !== String(allowed)) return ok();

    var cache = CacheService.getScriptCache();
    var key = 'tg_upd_' + update.update_id;
    if (cache.get(key)) return ok();
    cache.put(key, '1', 21600);

    var reply;
    try {
      var settings = Repo.settings();
      if (String(settings.telegram_enabled) === 'false') return ok();
      reply = withLock_(function () { return handleText(msg.text.trim()); });
      Repo.readCacheBust();
    } catch (err) {
      Repo.logError('telegram', err);
      reply = 'Sorry, something went wrong. Please try again.';
    }
    if (reply) send(String(msg.chat.id), reply);
    return ok();
  }

  function handleText(t) {
    var cmd = t.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    if (cmd === '/start' || cmd === '/help') return help();
    if (cmd === '/balance' || cmd === '/saldo') return saldo();
    if (cmd === '/review') return review();
    if (cmd === '/undo' || cmd === '/batal') return batal();
    if (cmd.charAt(0) === '/') return 'Unknown command.\n\n' + help();

    var accounts = Repo.all('Accounts').filter(function (a) { return a.active !== false; });
    var parsed = DianaTelegram.parseMessage(t, accounts);
    if (parsed.error) return 'I couldn\'t read that. Examples: "coffee 25000", "parking 2k", "gopay fuel 100k".';

    var res = Api.txCreate({ amount: parsed.amount, direction: 'out', account_id: parsed.account_id, merchant: parsed.description }, 'telegram');
    var tx = res.data;
    var cat = Api.categoriesById()[tx.category_id];
    var acc = accounts.filter(function (a) { return a.id === tx.account_id; })[0];
    var line = '✓ ' + DianaUtil.formatRp(tx.amount) + ' · ' + parsed.description + ' · ' + (cat ? cat.icon + ' ' + cat.name : tx.category_id) + ' (' + (acc ? acc.name : tx.account_id) + ')';
    if (tx.status === 'needs_review') line += '\nNot sure about the category, check the Review tab in Diana.';
    if (res.notify) line += '\n\n' + res.notify;
    return line;
  }

  function help() {
    return 'Diana is ready to record.\n' +
      'Format: <description> <amount>, e.g. "coffee 25000", "parking 2k", "fuel 100k".\n' +
      'Another account: "gopay parking 5000" (no prefix = cash).\n' +
      '/balance period summary · /review items to check · /undo cancel the last Telegram entry';
  }

  function saldo() {
    var res = Api.bootstrap({ fresh: true }).data;
    var s = res.summary;
    return '📅 ' + res.period.label + ' (day ' + res.period.progress.day + ' of ' + res.period.days + ')\n' +
      'Spent: ' + DianaUtil.formatRp(s.out) + '\nIncome: ' + DianaUtil.formatRp(s.in) + '\n' +
      (s.net >= 0 ? 'Surplus: ' : 'Deficit: ') + DianaUtil.formatRp(Math.abs(s.net)) + '\n' +
      'Today: ' + DianaUtil.formatRp(s.today_out) + ' · This week: ' + DianaUtil.formatRp(s.week_out);
  }

  function review() {
    var n = Repo.all('Transactions').filter(function (t) { return t.status === 'needs_review' || t.status === 'possible_duplicate'; }).length;
    return n ? n + (n === 1 ? ' transaction needs' : ' transactions need') + ' checking in the Review tab.' : 'Nothing to check. 👍';
  }

  function batal() {
    var mine = Repo.all('Transactions').filter(function (t) { return t.source === 'telegram' && t.status !== 'void'; })
      .sort(function (a, b) { return DianaUtil.ms(b.created_at) - DianaUtil.ms(a.created_at); });
    if (!mine.length) return 'There are no Telegram entries to undo.';
    var t = mine[0];
    var after = Repo.update('Transactions', t.id, { status: 'void', updated_at: DianaUtil.nowIso() });
    Repo.audit('telegram', 'transaction', t.id, 'void', t, after);
    return '↩️ Undone: ' + DianaUtil.formatRp(t.amount) + ' · ' + (t.merchant_raw || '-');
  }

  function token() {
    var tk = props().getProperty('TELEGRAM_BOT_TOKEN');
    if (!tk) throw new Error('TELEGRAM_BOT_TOKEN is not set in Script Properties');
    return tk;
  }

  function api(method, payload) {
    var res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token() + '/' + method, {
      method: 'post', contentType: 'application/json', payload: JSON.stringify(payload || {}), muteHttpExceptions: true
    });
    return JSON.parse(res.getContentText());
  }

  function send(chatId, textMsg) {
    try { api('sendMessage', { chat_id: chatId, text: textMsg }); } catch (e) { Repo.logError('telegram.send', e); }
  }

  return { handleUpdate: handleUpdate, api: api, send: send, handleText: handleText };
})();
