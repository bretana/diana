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
      reply = 'Maaf, ada error. Coba lagi ya.';
    }
    if (reply) send(String(msg.chat.id), reply);
    return ok();
  }

  function handleText(t) {
    var cmd = t.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
    if (cmd === '/start' || cmd === '/help') return help();
    if (cmd === '/saldo') return saldo();
    if (cmd === '/review') return review();
    if (cmd === '/batal') return batal();
    if (cmd.charAt(0) === '/') return 'Perintah tidak dikenal.\n\n' + help();

    var accounts = Repo.all('Accounts').filter(function (a) { return a.active !== false; });
    var parsed = DianaTelegram.parseMessage(t, accounts);
    if (parsed.error) return 'Formatnya belum kebaca. Contoh: "ngopi 25000", "parkir 2rb", "gopay bensin 100k".';

    var res = Api.txCreate({ amount: parsed.amount, direction: 'out', account_id: parsed.account_id, merchant: parsed.description }, 'telegram');
    var tx = res.data;
    var cat = Api.categoriesById()[tx.category_id];
    var acc = accounts.filter(function (a) { return a.id === tx.account_id; })[0];
    var line = '✓ ' + DianaUtil.formatRp(tx.amount) + ' · ' + parsed.description + ' · ' + (cat ? cat.icon + ' ' + cat.name : tx.category_id) + ' (' + (acc ? acc.name : tx.account_id) + ')';
    if (tx.status === 'needs_review') line += '\nBelum yakin kategorinya, cek tab Review di Diana.';
    return line;
  }

  function help() {
    return 'Diana siap mencatat.\n' +
      'Format: <keterangan> <nominal>, mis. "ngopi 25000", "parkir 2rb", "bensin 100k".\n' +
      'Pakai akun lain: "gopay parkir 5000" (tanpa awalan = tunai).\n' +
      '/saldo ringkasan periode · /review jumlah yang perlu dicek · /batal batalkan catatan Telegram terakhir';
  }

  function saldo() {
    var res = Api.bootstrap({ fresh: true }).data;
    var s = res.summary;
    return '📅 ' + res.period.label + ' (hari ke-' + res.period.progress.day + ' dari ' + res.period.days + ')\n' +
      'Keluar: ' + DianaUtil.formatRp(s.out) + '\nMasuk: ' + DianaUtil.formatRp(s.in) + '\n' +
      (s.net >= 0 ? 'Surplus: ' : 'Defisit: ') + DianaUtil.formatRp(Math.abs(s.net)) + '\n' +
      'Hari ini: ' + DianaUtil.formatRp(s.today_out) + ' · Minggu ini: ' + DianaUtil.formatRp(s.week_out);
  }

  function review() {
    var n = Repo.all('Transactions').filter(function (t) { return t.status === 'needs_review' || t.status === 'possible_duplicate'; }).length;
    return n ? n + ' transaksi perlu dicek di tab Review.' : 'Tidak ada yang perlu dicek. 👍';
  }

  function batal() {
    var mine = Repo.all('Transactions').filter(function (t) { return t.source === 'telegram' && t.status !== 'void'; })
      .sort(function (a, b) { return DianaUtil.ms(b.created_at) - DianaUtil.ms(a.created_at); });
    if (!mine.length) return 'Belum ada catatan dari Telegram yang bisa dibatalkan.';
    var t = mine[0];
    var after = Repo.update('Transactions', t.id, { status: 'void', updated_at: DianaUtil.nowIso() });
    Repo.audit('telegram', 'transaction', t.id, 'void', t, after);
    return '↩️ Dibatalkan: ' + DianaUtil.formatRp(t.amount) + ' · ' + (t.merchant_raw || '-');
  }

  function token() {
    var tk = props().getProperty('TELEGRAM_BOT_TOKEN');
    if (!tk) throw new Error('TELEGRAM_BOT_TOKEN belum diisi di Script Properties');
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
