/**
 * Diana — utilitas murni: waktu Asia/Jakarta, nominal, normalisasi teks.
 * Semua nominal = integer rupiah.
 */
var DianaUtil = (function () {
  var TZ_OFFSET_MS = 7 * 3600 * 1000;

  function pad(n, w) {
    var s = String(n);
    while (s.length < (w || 2)) s = '0' + s;
    return s;
  }

  /** Date -> "YYYY-MM-DDTHH:mm:ss+07:00" */
  function toIso(date) {
    var t = new Date(date.getTime() + TZ_OFFSET_MS);
    return t.toISOString().slice(0, 19) + '+07:00';
  }

  function nowIso() {
    return toIso(new Date());
  }

  /** Terima string ISO apa pun (dengan/tanpa offset). Tanpa offset dianggap WIB. Hasil ISO +07:00 atau null. */
  function normalizeIso(value) {
    if (value === null || value === undefined || value === '') return null;
    if (Object.prototype.toString.call(value) === '[object Date]') {
      return isNaN(value.getTime()) ? null : toIso(value);
    }
    var s = String(value).trim();
    if (!s) return null;
    // "2026-12-20 09:15" -> "2026-12-20T09:15"
    s = s.replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2})/, '$1T$2');
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T00:00:00';
    if (/^\d{4}-\d{2}-\d{2}T\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) s += '+07:00';
    var d = new Date(s);
    if (isNaN(d.getTime())) return null;
    return toIso(d);
  }

  function ms(iso) {
    return new Date(iso).getTime();
  }

  /** Komponen tanggal di WIB. dow: 0=Minggu */
  function jktParts(isoOrDate) {
    var d = typeof isoOrDate === 'string' ? new Date(isoOrDate) : isoOrDate;
    var t = new Date(d.getTime() + TZ_OFFSET_MS);
    return {
      y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(),
      h: t.getUTCHours(), mi: t.getUTCMinutes(), s: t.getUTCSeconds(), dow: t.getUTCDay()
    };
  }

  /** ISO WIB dari komponen (bulan 1-12, boleh overflow; ditangani Date.UTC) */
  function jktIso(y, m, d, h, mi, s) {
    var utc = Date.UTC(y, m - 1, d, h || 0, mi || 0, s || 0) - TZ_OFFSET_MS;
    return toIso(new Date(utc));
  }

  function startOfDayIso(iso) {
    var p = jktParts(iso);
    return jktIso(p.y, p.m, p.d);
  }

  /** Senin 00:00 WIB dari minggu berjalan */
  function startOfWeekIso(iso) {
    var p = jktParts(iso);
    var back = (p.dow + 6) % 7;
    return jktIso(p.y, p.m, p.d - back);
  }

  /**
   * Nominal dari teks ketikan: "25000", "25.000", "2rb", "100k", "1,5jt", "1.5 jt", "Rp 25.000,00".
   * Hasil integer > 0 atau null.
   */
  function parseAmountText(text) {
    if (text === null || text === undefined) return null;
    var s = String(text).toLowerCase().replace(/\s+/g, '').replace(/^rp\.?/, '').replace(/^idr/, '');
    var m = s.match(/^(\d+(?:[.,]\d+)*)(rb|ribu|k|jt|juta|m|mio)?$/);
    if (!m) return null;
    var num = m[1];
    var suffix = m[2];
    var value;
    if (suffix) {
      var mult = (suffix === 'jt' || suffix === 'juta' || suffix === 'm' || suffix === 'mio') ? 1000000 : 1000;
      // "1.500rb" (ribuan) vs "1,5jt" (desimal)
      if (/^\d{1,3}([.,]\d{3})+$/.test(num)) value = parseInt(num.replace(/[.,]/g, ''), 10) * mult;
      else value = Math.round(parseFloat(num.replace(',', '.')) * mult);
    } else {
      // ",00" di akhir = sen (dibuang). "1.250" = ribuan (tetap).
      if (/^\d{1,3}(\.\d{3})+,\d{2}$/.test(num) || /^\d+,\d{2}$/.test(num)) num = num.replace(/,\d{2}$/, '');
      value = parseInt(num.replace(/[.,]/g, ''), 10);
    }
    if (!isFinite(value) || value <= 0) return null;
    return value;
  }

  var MERCHANT_PREFIXES = ['QRIS', 'PT', 'CV', 'TOKO'];

  /** Huruf besar, tanpa tanda baca & spasi ganda, tanpa awalan umum (QRIS, PT, CV, TOKO). */
  function normalizeMerchant(text) {
    if (!text) return '';
    var s = String(text).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
    var changed = true;
    while (changed && s) {
      changed = false;
      for (var i = 0; i < MERCHANT_PREFIXES.length; i++) {
        var p = MERCHANT_PREFIXES[i] + ' ';
        if (s.indexOf(p) === 0) { s = s.slice(p.length).trim(); changed = true; }
      }
    }
    return s;
  }

  function splitList(text) {
    if (!text) return [];
    return String(text).split(',').map(function (x) { return x.trim(); }).filter(function (x) { return x; });
  }

  function toInt(v, def) {
    var n = parseInt(v, 10);
    return isFinite(n) ? n : (def === undefined ? 0 : def);
  }

  function formatRp(n) {
    var neg = n < 0;
    var s = String(Math.abs(Math.round(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + 'Rp' + s;
  }

  /** Rp1.2M / Rp800K / Rp25,000 (English UI) */
  function formatRpShort(n) {
    var a = Math.abs(n);
    var neg = n < 0 ? '-' : '';
    if (a >= 1000000) return neg + 'Rp' + trimDec(a / 1000000) + 'M';
    if (a >= 100000) return neg + 'Rp' + Math.round(a / 1000) + 'K';
    return formatRp(n);
  }
  function trimDec(x) {
    var r = Math.round(x * 100) / 100;
    var s = String(r);
    if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
    return s;
  }

  return {
    pad: pad, toIso: toIso, nowIso: nowIso, normalizeIso: normalizeIso, ms: ms,
    jktParts: jktParts, jktIso: jktIso, startOfDayIso: startOfDayIso, startOfWeekIso: startOfWeekIso,
    parseAmountText: parseAmountText, normalizeMerchant: normalizeMerchant, splitList: splitList,
    toInt: toInt, formatRp: formatRp, formatRpShort: formatRpShort
  };
})();
