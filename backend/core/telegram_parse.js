/**
 * Diana — parser pesan Telegram (Bagian 13). PURE.
 * "ngopi 25000", "parkir 2rb", "bensin 100k", "cash ngopi 25000", "gopay parkir 5000", "makan 1,5jt"
 */
var DianaTelegram = (function () {
  var ALIASES = { tunai: 'cash', cash: 'cash', credit: 'bca_cc', bca: 'bca', cc: 'bca_cc', kk: 'bca_cc', krom: 'krom', blu: 'blu',
    jago: 'jago', gopay: 'gopay', ovo: 'ovo', dana: 'dana', shopeepay: 'shopeepay', spay: 'shopeepay', kredivo: 'kredivo' };

  function parseMessage(text, accounts) {
    var s = String(text || '').trim().replace(/(\d)\s+(rb|ribu|k|jt|juta|m)\b/gi, '$1$2');
    if (!s) return { error: 'empty' };
    var tokens = s.split(/\s+/);
    var ids = (accounts || []).map(function (a) { return a.id; });

    var accountId = 'cash';
    var first = tokens[0].toLowerCase();
    var aliased = ALIASES[first] || (ids.indexOf(first) >= 0 ? first : null);
    if (aliased && tokens.length >= 3 && ids.indexOf(aliased) >= 0) { accountId = aliased; tokens.shift(); }

    var amountIdx = -1, amount = null;
    for (var i = tokens.length - 1; i >= 0; i--) {
      var v = DianaUtil.parseAmountText(tokens[i]);
      if (v !== null) { amountIdx = i; amount = v; break; }
    }
    if (amount === null) return { error: 'no_amount' };
    tokens.splice(amountIdx, 1);
    var desc = tokens.join(' ').trim();
    if (!desc) return { error: 'no_description' };
    return { account_id: accountId, description: desc, amount: amount };
  }

  return { parseMessage: parseMessage };
})();
