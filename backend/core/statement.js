/**
 * Diana — bank statement import: read, check, match against recorded transactions. PURE.
 *
 * The PWA turns a PDF (text layer) or an image (OCR) into pages of lines, each line an array of cells
 * (text pieces ordered left → right). This module only sees those cells.
 *
 * Formats are built ONLY from real documents the owner uploaded (PRD rule 1), 2026-12-22:
 *   bca_savings  BCA e-statement "REKENING TAHAPAN" (monthly PDF, text layer): balances + totals → exact check
 *   bca_card     BCA credit card statement "REKENING KARTU KREDIT" (PDF, text layer): per-card subtotals → exact check
 *   bca_mutasi   myBCA "MUTASI REKENING" export (PDF made of images → OCR in the app): no balances
 * Amounts in the savings/mutasi formats look like 1,234,567.89; on the card statement 1.234.567.
 */
var DianaStatement = (function () {
  var U = function () { return DianaUtil; };

  var MONTHS = {
    JAN: 1, JANUARI: 1, JANUARY: 1, FEB: 2, FEBRUARI: 2, FEBRUARY: 2, MAR: 3, MARET: 3, MARCH: 3, APR: 4, APRIL: 4,
    MEI: 5, MAY: 5, JUN: 6, JUNI: 6, JUNE: 6, JUL: 7, JULI: 7, JULY: 7, AGU: 8, AGS: 8, AUG: 8, AGUSTUS: 8, AUGUST: 8,
    SEP: 9, SEPT: 9, SEPTEMBER: 9, OKT: 10, OCT: 10, OKTOBER: 10, OCTOBER: 10, NOV: 11, NOVEMBER: 11,
    DES: 12, DEC: 12, DESEMBER: 12, DECEMBER: 12
  };

  var US_AMOUNT = /^\d{1,3}(?:,\d{3})*\.\d{2}$/;   // 1,234,567.89
  var ID_AMOUNT = /^\d{1,3}(?:\.\d{3})*(?:,\d{2})?$/; // 1.234.567 or 1.234,56

  // ---------------------------------------------------------------- small helpers

  function centsUS(s) {
    s = String(s || '').trim();
    if (!US_AMOUNT.test(s)) return null;
    var p = s.replace(/,/g, '').split('.');
    return parseInt(p[0], 10) * 100 + parseInt(p[1], 10);
  }
  function centsID(s) {
    s = String(s || '').trim();
    if (!ID_AMOUNT.test(s)) return null;
    var p = s.split(',');
    return parseInt(p[0].replace(/\./g, ''), 10) * 100 + (p[1] ? parseInt(p[1], 10) : 0);
  }
  /** Integer rupiah (PRD rule 3); half a rupiah rounds up. */
  function rupiah(cents) { return Math.round(cents / 100); }

  function ymd(y, m, d) { return y + '-' + U().pad(m, 2) + '-' + U().pad(d, 2); }
  function validDate(y, m, d) {
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
    var t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1;
  }
  function dayNo(s) { var p = s.split('-'); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); }
  function addDays(s, k) { var t = new Date((dayNo(s) + k) * 86400000); return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
  function lastDay(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }

  /** pages → [{ page, cells, text }]; cleans OCR noise like "~~" and empty cells. */
  function lines(pages) {
    var out = [];
    (pages || []).forEach(function (pg, pi) {
      (pg && pg.lines || []).forEach(function (cells) {
        var c = (cells || []).map(function (x) { return String(x || '').replace(/[~«»|]+/g, ' ').replace(/\s+/g, ' ').trim(); })
          .filter(function (x) { return x && !/^[-_.,:;'"`]+$/.test(x) || x === '-'; });
        if (c.length) out.push({ page: pi, cells: c, text: c.join(' ') });
      });
    });
    return out;
  }

  function allText(ls) { return ls.map(function (l) { return l.text; }).join('\n').toUpperCase(); }

  function detect(pages) {
    var t = allText(lines(pages));
    if (/REKENING KARTU KREDIT/.test(t) && /TAGIHAN BARU/.test(t)) return 'bca_card';
    if (/NO\. ?REKENING/.test(t) && /PERIODE\W+\d{1,2}\/\d{1,2}\/\d{4}\s*-\s*\d{1,2}\/\d{1,2}\/\d{4}/.test(t)) return 'bca_mutasi';
    if (/NO\. ?REKENING/.test(t) && /SALDO AWAL/.test(t) && /PERIODE\W+[A-Z]+ \d{4}/.test(t)) return 'bca_savings';
    return null;
  }

  // ---------------------------------------------------------------- descriptions → Diana fields

  var TYPE_WORDS = /\b(?:TRSF E-BANKING (?:DB|CR)|KARTU DEBIT(?: \d{2}\/\d{2})?|TRANSAKSI DEBIT|FLAZZ BCA|BI-FAST (?:DB|CR)|KR OTOMATIS|DB OTOMATIS|DB DEBIT DOMESTIK|TARIKAN ATM(?: \d{2}\/\d{2})?|BIAYA ADM|KARTU KREDIT\/PL|TANGGAL ?:\s?\d{2}\/\d{2})\b/gi;
  var WALLETS = { OVO: 'ovo', GOPAY: 'gopay', 'GOPAY TOPUP': 'gopay', DANA: 'dana', SHOPEEPAY: 'shopeepay', KREDIVO: 'kredivo' };

  function titleName(s) { return String(s || '').replace(/\s+/g, ' ').replace(/^[\s,.\-]+|[\s,.\-&]+$/g, '').trim(); }

  /** Trailing run of UPPERCASE words = the other party's name; what is before it = the sender's note. */
  function splitNoteName(rest) {
    var words = String(rest || '').trim().split(/\s+/).filter(Boolean);
    var k = words.length;
    while (k > 0 && /^[A-Z][A-Z.'&,-]*$/.test(words[k - 1])) k--;
    return { note: words.slice(0, k).join(' '), name: words.slice(k).join(' ') };
  }

  /**
   * One BCA savings/mutasi row → { kind, type, direction, merchant, category_id?, to_account?, note }.
   * kind: expense | fee | person | own | wallet | card_payment | cash | income
   */
  function classifyBank(desc, direction, ownerRe) {
    // tests on the UPPERCASE text; names and notes keep their case (a typed note is often lowercase)
    var o = String(desc || '').replace(/\b0V0\b/gi, 'OVO').replace(/TANGGAL ?:\s?\d{2}\/\d{2}/gi, ' ').replace(/\s+/g, ' ').trim();
    var d = o.toUpperCase();
    var rest = o.replace(TYPE_WORDS, ' ').replace(/\s+/g, ' ').trim();
    var r = function (kind, type, merchant, extra) {
      var o = { kind: kind, type: type, direction: direction, merchant: titleName(merchant).slice(0, 80), note: '' };
      for (var k in extra || {}) o[k] = extra[k];
      return o;
    };
    var m;
    if (/BIAYA ADM/.test(d)) return r('fee', 'fee', 'BCA admin fee', { category_id: 'biaya_bank' });
    if (/BIAYA TXN/.test(d)) return r('fee', 'fee', 'Transfer fee', { category_id: 'biaya_bank' });
    if (/KARTU KREDIT\/PL|BCA CARD/.test(d)) return r('card_payment', 'transfer_internal', 'BCA credit card payment', { to_account: 'bca_cc' });
    if (/TARIKAN ATM/.test(d)) return r('cash', 'transfer_internal', 'Cash withdrawal (ATM)', { to_account: 'cash' });
    if (/FLAZZ/.test(d)) return r('expense', 'expense', 'Flazz top-up');
    if ((m = /FTFVA\/[^/]*\/\s*([A-Z][A-Z0-9 .&]*?)\s*(?:-|\d{6,}|$)/.exec(d))) {
      var biller = m[1].trim();
      var wallet = WALLETS[biller] || WALLETS[biller.split(' ')[0]];
      if (wallet === 'kredivo') return r('expense', 'expense', 'Kredivo payment', { category_id: 'tagihan' }); // owner: Kredivo = bills
      if (wallet) return r('wallet', 'transfer_internal', 'Top-up to ' + (wallet === 'gopay' ? 'GoPay' : biller), { to_account: wallet });
      return r('expense', 'expense', biller);
    }
    if (/ADSCY\//.test(d)) {
      var auto = splitNoteName(rest.replace(/\S*ADSCY\/\S*/i, '').replace(/\b\d+\b/g, ' '));
      return r('expense', 'expense', auto.name || 'Autodebit');
    }
    if ((m = /\d{5}\.\d{2}(.+)$/.exec(rest)) && /QR|TGL/.test(d)) return r('expense', 'expense', m[1].replace(/^[\s,]+|[\s,]+$/g, ''));
    if (/KARTU DEBIT/.test(d)) {
      var merch = rest.replace(/\d{16}.*$/, '').trim();
      return r('expense', 'expense', merch || 'Debit card');
    }
    if ((m = /DEBIT DOM \d{3} (.+)$/i.exec(rest))) return r('expense', 'expense', m[1]);
    if (/FTSCY\/|BIF TRANSFER|BI-FAST|TRSF E-BANKING/.test(d)) {
      var tail = rest.replace(/\S*FTSCY\/\S*/i, ' ').replace(/BIF TRANSFER (?:KE|DARI)/i, ' ')
        .replace(/-ST\d+-\s*\S+/i, ' ').replace(/\bM-BCA\b|\bMYBCA\b/gi, ' ').replace(/^\s*\d{3}\b/, ' ')
        .replace(/\b\d+\.\d{2}/, ' ').replace(/\s+/g, ' ').trim();
      var nn = splitNoteName(tail);
      var name = nn.name || tail;
      if (ownerRe && ownerRe.test(name)) return r('own', 'transfer_internal', direction === 'in' ? 'From my other account' : 'To my other account', { note: nn.note });
      if (direction === 'in') return r('income', 'income', name, { note: nn.note });
      return r('person', 'expense', name, { category_id: 'transfer_orang', note: nn.note });
    }
    if (/KR OTOMATIS|LLG-/.test(d)) {
      var from = rest.replace(/LLG-\S+/i, ' ').trim();
      if (/KREDIVO/i.test(from)) return r('own', 'transfer_internal', 'Kredivo loan', { to_account: 'kredivo' });
      return r(direction === 'in' ? 'income' : 'expense', direction === 'in' ? 'income' : 'expense', from || 'Transfer');
    }
    return r(direction === 'in' ? 'income' : 'expense', direction === 'in' ? 'income' : 'expense', rest || d);
  }

  /** BCA credit card row → Diana fields. cells: description cells (merchant first, location after). */
  function classifyCard(desc, cells, direction) {
    var d = String(desc || '').toUpperCase().replace(/\s+/g, ' ').trim();
    var r = function (kind, type, merchant, extra) {
      var o = { kind: kind, type: type, direction: direction, merchant: titleName(merchant).slice(0, 80), note: '' };
      for (var k in extra || {}) o[k] = extra[k];
      return o;
    };
    var m;
    if (/^PEMBAYARAN\b/.test(d)) return r('card_payment', 'transfer_internal', 'Card payment', { category_id: 'transfer_internal' });
    if (/^TRANSFER (KE|DARI) \d{8,}/.test(d)) return r('skip', 'transfer_internal', 'Between my BCA cards');
    if ((m = /^CICILAN BCA KE (\d+) DARI (\d+),?\s*(.*)$/.exec(d))) {
      return r('instalment', 'expense', 'Instalment ' + (+m[1]) + '/' + (+m[2]) + ' · ' + m[3], { category_id: 'cicilan', plan_ref: m[3].trim() });
    }
    if ((m = /^REVERSAL CICILAN BCA (.*)$/.exec(d))) return r('reversal', 'refund', 'Moved to instalments · ' + m[1], { plan_ref: m[1].trim() });
    if (/^BIAYA BUNGA\b/.test(d)) return r('fee', 'fee', 'Card interest', { category_id: 'biaya_bank' });
    if (/^BIAYA KETERLAMBATAN\b/.test(d)) return r('fee', 'fee', 'Late payment fee', { category_id: 'biaya_bank' });
    if (/^(BIAYA|BEA METERAI|IURAN)\b/.test(d)) return r('fee', 'fee', titleName(desc), { category_id: 'biaya_bank' });
    if (direction === 'in') return r('refund', 'refund', cells[0] || d);
    return r('expense', 'expense', cells[0] || d);
  }

  // ---------------------------------------------------------------- BCA savings e-statement

  function parseSavings(pages, ownerRe) {
    var ls = lines(pages);
    var res = { format: 'bca_savings', bank: 'BCA', account_type: 'bank', account_no: '', period: null, rows: [], problems: [], totals: null };
    var skipPage = {}, header = {}, cur = null, opening = null, summary = {};
    var y = null, mo = null;
    // pass 1: page currency (foreign "Poket Valas" pages are skipped), account number, period
    ls.forEach(function (l) {
      var t = l.text.toUpperCase();
      var m;
      if ((m = /\bMATA UANG\W+([A-Z]{3})\b/.exec(t)) && m[1] !== 'IDR') skipPage[l.page] = true;
      if (!res.account_no && (m = /\bNO\. ?REKENING\W+([\d-]{6,})/.exec(t))) res.account_no = m[1].replace(/-/g, '');
      if (!res.period && (m = /\bPERIODE\W+([A-Z]+) (\d{4})/.exec(t)) && MONTHS[m[1]]) {
        mo = MONTHS[m[1]]; y = +m[2];
        res.period = { from: ymd(y, mo, 1), to: ymd(y, mo, lastDay(y, mo)) };
      }
    });
    if (!res.period) { res.problems.push('no_period'); return res; }

    function close() { if (cur) { res.rows.push(cur); cur = null; } }

    ls.forEach(function (l) {
      if (skipPage[l.page]) return;
      var c = l.cells, t = l.text.toUpperCase(), m;
      if (/^TANGGAL\b.*KETERANGAN.*MUTASI/.test(t)) { close(); header[l.page] = true; return; }
      if (!header[l.page]) return;
      if (/^BERSAMBUNG/.test(t)) { close(); header[l.page] = false; return; }
      if ((m = /^(SALDO AWAL|MUTASI CR|MUTASI DB|SALDO AKHIR)\b/.exec(t))) {
        close();
        var ai = -1;
        c.forEach(function (x, i) { if (ai < 0 && centsUS(x) !== null) ai = i; });
        var cnt = ai >= 0 && /^\d+$/.test(c[ai + 1] || '') ? +c[ai + 1] : null;
        summary[m[1]] = { cents: ai >= 0 ? centsUS(c[ai]) : null, count: cnt };
        return;
      }
      if (/^\d{2}\/\d{2}$/.test(c[0])) {
        close();
        var dd = +c[0].slice(0, 2), mm = +c[0].slice(3, 5);
        var rest = c.slice(1);
        var amounts = [], db = false, parts = [];
        rest.forEach(function (x, i) {
          var v = centsUS(x);
          if (v !== null) { amounts.push(v); return; }
          if (x === 'DB') { db = true; return; }
          if (/^\d{4}$/.test(x) && i + 1 < rest.length && centsUS(rest[i + 1]) !== null) return; // CBG (branch code)
          parts.push(x);
        });
        if (/^SALDO AWAL$/i.test(parts.join(' '))) { opening = amounts[0]; return; }
        cur = {
          posted: ymd(y, mm, dd), date: null, parts: parts, cents: amounts[0], balance: amounts.length > 1 ? amounts[1] : null,
          direction: db ? 'out' : 'in', line: l.text
        };
        if (amounts[0] === undefined) { cur.cents = null; }
        return;
      }
      if (cur) cur.parts = cur.parts.concat(c);
    });
    close();

    // dates, checks
    var bal = opening, cr = 0, dbs = 0, ncr = 0, ndb = 0;
    res.rows = res.rows.map(function (row, i) {
      var desc = row.parts.join(' ');
      var out = finishBankRow(row, desc, y, res.period, ownerRe);
      out.i = i;
      if (row.cents === null) { out.unreadable = true; res.problems.push('row_unreadable'); return out; }
      if (row.direction === 'in') { cr += row.cents; ncr++; } else { dbs += row.cents; ndb++; }
      if (bal !== null) bal += row.direction === 'in' ? row.cents : -row.cents;
      if (row.balance !== null && bal !== null && bal !== row.balance) {
        res.problems.push('balance_mismatch'); out.balance_problem = true; bal = row.balance;
      }
      return out;
    });
    var S = function (k) { return summary[k] || {}; };
    res.opening = opening !== null ? rupiah(opening) : (S('SALDO AWAL').cents != null ? rupiah(S('SALDO AWAL').cents) : null);
    res.closing = S('SALDO AKHIR').cents != null ? rupiah(S('SALDO AKHIR').cents) : null;
    res.totals = { in: rupiah(cr), out: rupiah(dbs), count_in: ncr, count_out: ndb };
    var ok = S('SALDO AKHIR').cents != null && S('MUTASI CR').cents === cr && S('MUTASI DB').cents === dbs &&
      (S('MUTASI CR').count === null || S('MUTASI CR').count === ncr) && (S('MUTASI DB').count === null || S('MUTASI DB').count === ndb) &&
      (opening === null || opening + cr - dbs === S('SALDO AKHIR').cents);
    if (!ok) res.problems.push('totals_mismatch');
    res.verified = ok && res.problems.length === 0;
    res.complete = S('SALDO AKHIR').cents != null;
    return res;
  }

  /** Original date of a savings/mutasi row from its description (the row date is the posting date). */
  function dateFromDesc(desc, year, period) {
    var d = String(desc || '').toUpperCase();
    var cand = [], m;
    if ((m = /TANGGAL ?:\s?(\d{2})\/(\d{2})/.exec(d))) cand.push([+m[1], +m[2]]);
    if ((m = /TGL\W{0,2}(\d{2})\/(\d{2})/.exec(d))) cand.push([+m[1], +m[2]]);
    else if ((m = /TGL\W?[1IL:;]?\s?(\d{2})(\d{2})\b/.exec(d))) { cand.push([+m[2], +m[1]]); cand.push([+m[1], +m[2]]); } // myBCA: TGL: MMDD
    if ((m = /KARTU DEBIT (\d{2})\/(\d{2})/.exec(d))) cand.push([+m[1], +m[2]]);
    if ((m = /\b(\d{2})(\d{2})\/(?:FT|AD)[A-Z]{3}\//.exec(d))) cand.push([+m[1], +m[2]]);
    var lo = addDays(period.from, -10), hi = addDays(period.to, 1);
    for (var i = 0; i < cand.length; i++) {
      var dd = cand[i][0], mm = cand[i][1];
      var yy = mm > +period.to.slice(5, 7) && +period.to.slice(0, 4) === year ? year - 1 : year;
      if (!validDate(yy, mm, dd)) continue;
      var s = ymd(yy, mm, dd);
      if (s >= lo && s <= hi) return s;
    }
    return null;
  }

  function finishBankRow(row, desc, year, period, ownerRe) {
    var cls = classifyBank(desc, row.direction, ownerRe);
    var date = dateFromDesc(desc, year, period) || row.posted;
    return {
      date: date, posted: row.posted || null, pending: !!row.pending, direction: row.direction,
      amount: row.cents !== null && row.cents !== undefined ? rupiah(row.cents) : null, cents: row.cents,
      desc: desc.replace(/\s+/g, ' ').trim().slice(0, 200), kind: cls.kind, type: cls.type, merchant: cls.merchant,
      category_id: cls.category_id || '', to_account: cls.to_account || '', note: cls.note || ''
    };
  }

  // ---------------------------------------------------------------- myBCA mutasi (OCR)

  function parseMutasi(pages, ownerRe) {
    var ls = lines(pages);
    var res = { format: 'bca_mutasi', bank: 'BCA', account_type: 'bank', account_no: '', period: null, rows: [], problems: [], totals: null, ocr: true };
    var m, totalPages = null;
    ls.forEach(function (l) {
      var t = l.text.toUpperCase();
      if (!res.account_no && (m = /\bNO\. ?REKENING\W+([\d-]{8,})/.exec(t))) res.account_no = m[1].replace(/-/g, '');
      if (!res.period && (m = /PERIODE\W+(\d{1,2})\/(\d{1,2})\/(\d{4})\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(t))) {
        res.period = { from: ymd(+m[3], +m[2], +m[1]), to: ymd(+m[6], +m[5], +m[4]) };
      }
      if (totalPages === null && (m = /^HALAMAN\W+.*\/\s*(\d+)\s*$/.exec(t))) totalPages = +m[1];
    });
    if (!res.period) { res.problems.push('no_period'); return res; }
    var year = +res.period.to.slice(0, 4);
    var started = false, cur = null;
    function close() { if (cur) { res.rows.push(cur); cur = null; } }
    ls.forEach(function (l) {
      var c = l.cells, t = l.text.toUpperCase();
      if (/^(NO\. ?REKENING|NAMA|HALAMAN|JENIS TRANSAKSI|PERIODE|MATA UANG)\b/.test(t)) { close(); started = false; return; }
      if (/^(CATATAN|APABILA|SAMPAI DENGAN|DATA YANG|BCA BERHAK|MUTASI REKENING|TANGGAL\b.*KETERANGAN)/.test(t)) { close(); started = true; return; }
      if (!started) return;
      var amtIdx = -1;
      c.forEach(function (x, i) { if (amtIdx < 0 && centsUS(x) !== null) amtIdx = i; });
      var dateLike = /^(PEND\b|\d{1,2}\s?[\/\d])/.test(c[0]);
      if (amtIdx >= 0 || dateLike) {
        close();
        var dirCell = amtIdx >= 0 ? c.slice(amtIdx + 1).join(' ').toUpperCase() : '';
        var direction = /C/.test(dirCell) ? 'in' : (/B/.test(dirCell) ? 'out' : null);
        var pending = /^PEND\b/.test(c[0]);
        var dateCell = dateLike ? c[0] : '';
        var parts = c.slice(dateLike ? 1 : 0, amtIdx >= 0 ? amtIdx : c.length);
        if (dateLike && c[0].indexOf(' ') > 0) parts.unshift(c[0].replace(/^\S+\s*/, '')); // "19/12/2.. TGL:1218" merged by OCR
        cur = { dateCell: dateCell, pending: pending, parts: parts, cents: amtIdx >= 0 ? centsUS(c[amtIdx]) : null, direction: direction };
        return;
      }
      if (cur) cur.parts = cur.parts.concat(c);
    });
    close();
    var fromMo = +res.period.from.slice(5, 7), toMo = +res.period.to.slice(5, 7);
    res.rows = res.rows.map(function (row, i) {
      var desc = row.parts.join(' ');
      // posting date from the (often cut off) date cell: day = first two digits, month from the period
      var posted = null;
      var dm = /^(\d{1,2})\s?\/?\s?(\d{1,2})?/.exec(row.dateCell || '');
      if (dm) {
        var dd = +dm[1];
        [toMo, fromMo].some(function (mm) {
          var yy = mm > toMo ? year - 1 : year;
          if (!validDate(yy, mm, dd)) return false;
          var s = ymd(yy, mm, dd);
          if (s >= res.period.from && s <= res.period.to) { posted = s; return true; }
          return false;
        });
      }
      var out = finishBankRow({ direction: row.direction || 'out', cents: row.cents, posted: posted || res.period.to, pending: row.pending }, desc, year, res.period, ownerRe);
      out.i = i;
      out.ocr = true;
      if (row.pending) { out.date = dateFromDesc(desc, year, res.period) || res.period.to; }
      if (row.cents === null || !row.direction) { out.unreadable = true; res.problems.push('row_unreadable'); }
      return out;
    });
    res.total_pages = totalPages;
    res.pages_seen = (pages || []).length;
    res.complete = totalPages !== null && res.pages_seen >= totalPages;
    if (totalPages !== null && res.pages_seen < totalPages) res.problems.push('pages_missing');
    var tin = 0, tout = 0;
    res.rows.forEach(function (r) { if (r.unreadable) return; if (r.direction === 'in') tin += r.amount; else tout += r.amount; });
    res.totals = { in: tin, out: tout, count_in: null, count_out: null };
    res.verified = false; // no balances on this export: amounts are checked only by matching
    return res;
  }

  // ---------------------------------------------------------------- BCA credit card statement

  function parseCard(pages) {
    var ls = lines(pages);
    var res = { format: 'bca_card', bank: 'BCA', account_type: 'credit_card', account_no: '', period: null, rows: [], problems: [], totals: null };
    var m, sy = null, sm = null, sd = null, newBill = null;
    ls.forEach(function (l) {
      var t = l.text.toUpperCase();
      if (sy === null && (m = /TANGGAL REKENING\W+(\d{1,2}) ([A-Z]+) (\d{4})/.exec(t)) && MONTHS[m[2]]) { sd = +m[1]; sm = MONTHS[m[2]]; sy = +m[3]; }
      if (!res.account_no && (m = /NOMOR CUSTOMER\W+(\d{6,})/.exec(t))) res.account_no = m[1];
      if (newBill === null && (m = /^TAGIHAN BARU\W+RP\s?([\d.,]+)/.exec(t))) newBill = centsID(m[1]);
    });
    if (sy === null) { res.problems.push('no_period'); return res; }
    var stmtDate = ymd(sy, sm, sd);
    res.statement_date = stmtDate;
    var sections = [], sec = null, last = null, total = null;
    ls.forEach(function (l) {
      var c = l.cells, t = l.text.toUpperCase();
      if (/^SALDO SEBELUMNYA\b/.test(t)) {
        sec = { prev: centsID(c[c.length - 1]), sum: 0, subtotal: null, card: '' };
        sections.push(sec); last = null; return;
      }
      if (!sec) return;
      if ((m = /^\d{4}-\d{2}XX-XXXX-(\d{4})$/.exec(c[0]))) { sec.card = m[1]; last = null; return; }
      if (/^SUBTOTAL TRANSAKSI\b/.test(t)) { last = null; return; }
      if (/^SUBTOTAL\b/.test(t)) { sec.subtotal = centsID(c[c.length - 1]); last = null; return; }
      if (/^TOTAL\b/.test(t)) { total = centsID(c[c.length - 1]); last = null; sec = null; return; }
      if (/^\d{2}-[A-Z]{3}$/.test(c[0]) && /^\d{2}-[A-Z]{3}$/.test(c[1] || '')) {
        var cr = c[c.length - 1] === 'CR';
        var amtCell = cr ? c[c.length - 2] : c[c.length - 1];
        var cents = centsID(amtCell);
        var desc = c.slice(2, c.length - (cr ? 2 : 1));
        var date = cardDate(c[0], sy, sm), posted = cardDate(c[1], sy, sm);
        last = { date: date, posted: posted, cells: desc, cents: cents, direction: cr ? 'in' : 'out', card: sec.card, extra: '' };
        if (cents !== null) sec.sum += cr ? -cents : cents;
        res.rows.push(last);
        return;
      }
      if (last && /^\(.*\)$/.test(l.text)) { last.extra = l.text; return; } // foreign currency: "(USD 22,20 X 18.462,84)"
      last = null;
    });
    var okSections = sections.length > 0 && sections.every(function (s) { return s.prev !== null && s.subtotal !== null && s.prev + s.sum === s.subtotal; });
    var sumSub = sections.reduce(function (a, s) { return a + (s.subtotal || 0); }, 0);
    var ok = okSections && total !== null && sumSub === total && (newBill === null || newBill === total);
    if (!ok) res.problems.push('totals_mismatch');
    var prevAll = sections.reduce(function (a, s) { return a + (s.prev || 0); }, 0);
    res.opening = rupiah(prevAll);
    res.closing = total !== null ? rupiah(total) : null;
    res.period = { from: null, to: stmtDate };
    var tin = 0, tout = 0;
    res.rows = res.rows.map(function (row, i) {
      var desc = row.cells.join(' ');
      var cls = classifyCard(desc, row.cells, row.direction);
      var out = {
        i: i, date: row.date, posted: row.posted, pending: false, direction: row.direction, amount: row.cents !== null ? rupiah(row.cents) : null,
        cents: row.cents, desc: (desc + (row.extra ? ' ' + row.extra : '')).slice(0, 200), kind: cls.kind, type: cls.type,
        merchant: cls.merchant, category_id: cls.category_id || '', to_account: '', note: (row.card ? 'Card ' + row.card : '') + (row.extra ? (row.card ? ' · ' : '') + row.extra : ''),
        plan_ref: cls.plan_ref || ''
      };
      if (row.cents === null) { out.unreadable = true; res.problems.push('row_unreadable'); }
      else if (row.direction === 'in') tin += out.amount; else tout += out.amount;
      if (!res.period.from || out.date < res.period.from) res.period.from = out.date;
      return out;
    });
    res.period.from = res.period.from || addDays(stmtDate, -31);
    res.totals = { in: tin, out: tout, count_in: null, count_out: null };
    res.verified = ok && res.problems.length === 0;
    res.complete = ok;
    return res;
  }

  function cardDate(s, sy, sm) {
    var dd = +s.slice(0, 2), mm = MONTHS[s.slice(3)];
    var yy = mm > sm ? sy - 1 : sy;
    return ymd(yy, mm, dd);
  }

  /**
   * Read pages. ctx: { owner_names: 'YOGA,...' }.
   * Returns { format, bank, account_type, account_no, period:{from,to}, opening, closing, totals, rows, problems, verified, complete }
   * or { format: null } when the document is not a known statement.
   */
  /**
   * Several files picked at once (pages carry `doc`, the file number): when every file is a statement of the same
   * kind on its own, each is read separately (its own dates, totals and year) and the rows are joined. Otherwise
   * (e.g. screenshots: pages of ONE statement) the pages are read together.
   */
  function parse(pages, ctx) {
    var groups = [], byDoc = {};
    (pages || []).forEach(function (p) {
      var d = p && p.doc !== undefined ? String(p.doc) : '0';
      if (!byDoc[d]) { byDoc[d] = []; groups.push(byDoc[d]); }
      byDoc[d].push(p);
    });
    if (groups.length < 2) return parseOne(pages, ctx);
    var f = detect(groups[0]);
    if (!f || groups.some(function (g) { return detect(g) !== f; })) return parseOne(pages, ctx);
    var parts = groups.map(function (g) { return parseOne(g, ctx); });
    parts.sort(function (a, b) { return String(a.period && a.period.from).localeCompare(String(b.period && b.period.from)); });
    var first = parts[0], last = parts[parts.length - 1];
    var res = {};
    Object.keys(first).forEach(function (k) { res[k] = first[k]; });
    res.statements = parts.length;
    res.period = { from: first.period && first.period.from, to: last.period && last.period.to };
    res.opening = first.opening === undefined ? null : first.opening;
    res.closing = last.closing === undefined ? null : last.closing;
    if (last.statement_date) res.statement_date = last.statement_date;
    res.verified = parts.every(function (x) { return x.verified; });
    res.complete = parts.every(function (x) { return x.complete; });
    res.problems = [];
    res.rows = [];
    var tot = null;
    parts.forEach(function (x) {
      x.problems.forEach(function (pr) { if (res.problems.indexOf(pr) < 0) res.problems.push(pr); });
      if (x.account_no && first.account_no && x.account_no !== first.account_no && res.problems.indexOf('different_accounts') < 0) res.problems.push('different_accounts');
      if (x.totals) {
        tot = tot || {};
        Object.keys(x.totals).forEach(function (k) { var v = x.totals[k]; tot[k] = typeof v === 'number' ? (tot[k] || 0) + v : (tot[k] === undefined ? v : tot[k]); });
      }
      x.rows.forEach(function (r) {
        var key = r.key;
        r.i = res.rows.length;
        // the same date+direction+amount in two statements: keep the keys distinct
        if (key) {
          var k = key.replace(/\|\d+$/, ''), n = 1;
          while (res.rows.some(function (o) { return o.key === k + '|' + n; })) n++;
          r.key = k + '|' + n;
        }
        res.rows.push(r);
      });
    });
    if (tot) res.totals = tot;
    if (res.problems.indexOf('different_accounts') >= 0) res.verified = false;
    return res;
  }

  function parseOne(pages, ctx) {
    ctx = ctx || {};
    var owners = String(ctx.owner_names || '').split(',').map(function (s) { return s.trim().toUpperCase(); }).filter(Boolean);
    var ownerRe = owners.length ? new RegExp('\\b(' + owners.map(function (s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')\\b') : null;
    var f = detect(pages);
    var res;
    if (f === 'bca_savings') res = parseSavings(pages, ownerRe);
    else if (f === 'bca_card') res = parseCard(pages);
    else if (f === 'bca_mutasi') res = parseMutasi(pages, ownerRe);
    else return { format: null, rows: [], problems: ['unknown_format'] };
    var seen = {};
    res.problems = res.problems.filter(function (p) { if (seen[p]) return false; seen[p] = true; return true; });
    // stable key per row: same date, direction and amount get a running number (two Rp10,000 top-ups the same day)
    var n = {};
    res.rows.forEach(function (r) {
      if (r.amount === null) { r.key = ''; return; }
      var k = (r.pending ? 'PEND' : r.date) + '|' + r.direction + '|' + r.amount;
      n[k] = (n[k] || 0) + 1;
      r.key = 'st:' + k + '|' + n[k];
    });
    return res;
  }

  // ---------------------------------------------------------------- matching

  function jktDate(iso) { var p = U().jktParts(iso); return ymd(p.y, p.m, p.d); }

  /**
   * Match statement rows with recorded transactions of the same account.
   * txs: Transactions of that account (any status). opts: { window_days (3), complete, period }
   * Returns { pairs: { rowIndex: txId }, near: { rowIndex: txId }, missing: [txId] }
   *   pairs  exact amount + direction, date within ±window (closest first; one transaction per row)
   *   near   same direction and day, amount off by ≤ 2% (max Rp5,000), only when nothing exact fits
   *   missing recorded in the statement's date range but not on the statement (only for complete statements)
   */
  function match(rows, txs, opts) {
    opts = opts || {};
    var win = opts.window_days === undefined ? 3 : opts.window_days;
    var live = (txs || []).filter(function (t) { return t.status !== 'void'; });
    var used = {}, pairs = {}, near = {};
    // 1. already imported (same key)
    rows.forEach(function (r) {
      if (!r.key || r.unreadable) return;
      var hit = live.filter(function (t) { return t.stmt_ref === r.key && !used[t.id]; })[0];
      if (hit) { pairs[r.i] = hit.id; used[hit.id] = true; }
    });
    // 2. exact amount, closest date
    var cands = [];
    rows.forEach(function (r) {
      if (pairs[r.i] !== undefined || r.unreadable || r.kind === 'skip') return;
      live.forEach(function (t) {
        if (used[t.id] || t.direction !== r.direction || t.amount !== r.amount) return;
        var gap = dayNo(jktDate(t.occurred_at)) - dayNo(r.date);
        var ok = r.pending ? (opts.period ? jktDate(t.occurred_at) >= addDays(opts.period.from, -1) : Math.abs(gap) <= win) : Math.abs(gap) <= win;
        if (ok) cands.push({ r: r.i, t: t.id, gap: r.pending ? 0 : Math.abs(gap), at: U().ms(t.occurred_at) });
      });
    });
    cands.sort(function (a, b) { return a.gap - b.gap || a.r - b.r || a.at - b.at; });
    cands.forEach(function (c) {
      if (pairs[c.r] !== undefined || used[c.t]) return;
      pairs[c.r] = c.t; used[c.t] = true;
    });
    // 3. near amount (a typed amount that is slightly off), same day only, unique candidate
    rows.forEach(function (r) {
      if (pairs[r.i] !== undefined || r.unreadable || r.kind === 'skip' || r.pending) return;
      var tol = Math.min(5000, Math.max(1, Math.round(r.amount * 0.02)));
      var hits = live.filter(function (t) {
        return !used[t.id] && !t.stmt_ref && t.direction === r.direction && t.amount !== r.amount && Math.abs(t.amount - r.amount) <= tol &&
          jktDate(t.occurred_at) === r.date;
      });
      if (hits.length === 1) { near[r.i] = hits[0].id; used[hits[0].id] = true; }
    });
    var missing = [];
    if (opts.complete && opts.period && opts.period.from && opts.period.to) {
      live.forEach(function (t) {
        if (used[t.id] || t.stmt_ref === 'kept' || t.status === 'void') return;
        var d = jktDate(t.occurred_at);
        if (d >= opts.period.from && d <= opts.period.to) missing.push(t.id);
      });
    }
    return { pairs: pairs, near: near, missing: missing };
  }

  return {
    parse: parse, detect: detect, match: match, lines: lines, classifyBank: classifyBank, classifyCard: classifyCard,
    centsUS: centsUS, centsID: centsID, dateFromDesc: dateFromDesc, jktDate: jktDate
  };
})();
