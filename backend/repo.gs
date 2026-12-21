/**
 * Diana — lapisan data. SATU-SATUNYA file yang menyentuh SpreadsheetApp.
 * Semua sel disimpan sebagai teks (format "@") lalu dikonversi sesuai DianaSchema.
 * Supaya bisa dipindah ke Supabase/D1 nanti: ganti isi file ini saja.
 */
var Repo = (function () {
  var ss_ = null;
  var cache_ = {};        // cache per-eksekusi
  var headers_ = {};

  function props() { return PropertiesService.getScriptProperties(); }

  function ss() {
    if (ss_) return ss_;
    var id = props().getProperty('SPREADSHEET_ID');
    ss_ = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
    if (!ss_) throw userError('not_setup');
    return ss_;
  }

  function sheet(table) {
    var sh = ss().getSheetByName(table);
    if (!sh) throw userError('not_setup');
    return sh;
  }

  function userError(code) {
    var e = new Error(code);
    e.userMessage = code;
    return e;
  }

  function decode(type, v) {
    if (v === null || v === undefined) v = '';
    if (typeof v === 'string' && v.charAt(0) === "'") v = v.slice(1);
    switch (type) {
      case 'int': if (v === '') return null; var n = parseInt(v, 10); return isFinite(n) ? n : null;
      case 'float': if (v === '') return null; var f = parseFloat(v); return isFinite(f) ? f : null;
      case 'bool': return v === true || String(v).toLowerCase() === 'true';
      case 'json': if (v === '') return null; try { return JSON.parse(v); } catch (e) { return null; }
      case 'dt':
        if (Object.prototype.toString.call(v) === '[object Date]') return DianaUtil.toIso(v);
        return v === '' ? '' : String(v);
      default: return String(v);
    }
  }

  function encode(type, v) {
    if (v === null || v === undefined) return '';
    var s;
    switch (type) {
      case 'bool': s = v ? 'true' : 'false'; break;
      case 'json': s = typeof v === 'string' ? v : JSON.stringify(v); break;
      default: s = String(v);
    }
    // cegah teks diperlakukan sebagai formula
    if (s.charAt(0) === '=') s = "'" + s;
    return s;
  }

  function header(table) {
    if (headers_[table]) return headers_[table];
    var sh = sheet(table);
    var h = sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String);
    // light migration: append schema columns the sheet doesn't have yet (same as setup(), but automatic)
    if (h.join('') && DianaSchema.tables[table]) {
      var missing = DianaSchema.columnNames(table).filter(function (c) { return h.indexOf(c) < 0; });
      if (missing.length) {
        var at = h.length + 1;
        sh.getRange(1, at, sh.getMaxRows(), missing.length).setNumberFormat('@');
        sh.getRange(1, at, 1, missing.length).setValues([missing]).setFontWeight('bold');
        h = h.concat(missing);
      }
    }
    headers_[table] = h;
    return h;
  }

  function rowToObj(table, h, row, rowIndex) {
    var o = { _row: rowIndex };
    for (var i = 0; i < h.length; i++) {
      if (!h[i]) continue;
      o[h[i]] = decode(DianaSchema.columnType(table, h[i]), row[i]);
    }
    return o;
  }

  function objToRow(table, h, obj) {
    return h.map(function (name) { return encode(DianaSchema.columnType(table, name), obj[name]); });
  }

  /** Semua baris (objek bertipe). Di-cache selama satu request. */
  function all(table) {
    if (cache_[table]) return cache_[table];
    var sh = sheet(table);
    var last = sh.getLastRow();
    var h = header(table);
    var out = [];
    if (last >= 2) {
      var values = sh.getRange(2, 1, last - 1, h.length).getValues();
      for (var i = 0; i < values.length; i++) {
        if (values[i].join('') === '') continue;
        out.push(rowToObj(table, h, values[i], i + 2));
      }
    }
    cache_[table] = out;
    return out;
  }

  /** N baris terakhir (untuk cek duplikat cepat tanpa membaca seluruh sheet) */
  function tail(table, n) {
    if (cache_[table]) return cache_[table].slice(-n);
    var sh = sheet(table);
    var last = sh.getLastRow();
    if (last < 2) return [];
    var h = header(table);
    var start = Math.max(2, last - n + 1);
    var values = sh.getRange(start, 1, last - start + 1, h.length).getValues();
    return values.map(function (r, i) { return rowToObj(table, h, r, start + i); });
  }

  function insert(table, obj) {
    var sh = sheet(table);
    var h = header(table);
    sh.appendRow(objToRow(table, h, obj));
    delete cache_[table];
    return obj;
  }

  function findBy(table, field, value) {
    var rows = all(table);
    for (var i = 0; i < rows.length; i++) if (rows[i][field] === value) return rows[i];
    return null;
  }

  /** Perbarui baris dengan field kunci (default 'id'). Kembalikan objek baru. */
  function update(table, keyValue, patch, keyField) {
    keyField = keyField || 'id';
    var current = findBy(table, keyField, keyValue);
    if (!current) throw userError('not_found');
    return updateRow(table, current, patch);
  }

  /** Patch a row object previously read with all() (uses its _row; for tables without an id). */
  function updateRow(table, current, patch) {
    var next = {};
    for (var k in current) next[k] = current[k];
    for (var p in patch) next[p] = patch[p];
    var h = header(table);
    sheet(table).getRange(current._row, 1, 1, h.length).setValues([objToRow(table, h, next)]);
    delete cache_[table];
    return next;
  }

  /** Delete the row with this key (default field 'id'). Returns the removed object or null. */
  function remove(table, keyValue, keyField) {
    var current = findBy(table, keyField || 'id', keyValue);
    if (!current) return null;
    sheet(table).deleteRow(current._row);
    delete cache_[table];
    return current;
  }

  /** Delete a row object previously read with all()/tail() (uses its _row). */
  function removeRow(table, row) {
    if (!row || !row._row) return;
    sheet(table).deleteRow(row._row);
    delete cache_[table];
  }

  function newId(prefix) {
    var rnd = Math.floor(Math.random() * 1679616).toString(36);
    while (rnd.length < 4) rnd = '0' + rnd;
    return prefix + '_' + Date.now().toString(36) + rnd;
  }

  function settings() {
    var out = {};
    var defaults = DianaSchema.seed.settings;
    for (var k in defaults) out[k] = defaults[k];
    all('Settings').forEach(function (r) { if (r.key) out[r.key] = r.value; });
    return out;
  }

  function setSetting(key, value) {
    var existing = findBy('Settings', 'key', key);
    if (existing) update('Settings', key, { value: String(value) }, 'key');
    else insert('Settings', { key: key, value: String(value) });
  }

  function audit(actor, entity, entityId, action, before, after) {
    insert('AuditLog', {
      at: DianaUtil.nowIso(), actor: actor, entity: entity, entity_id: entityId, action: action,
      before_json: before ? strip(before) : '', after_json: after ? strip(after) : ''
    });
  }

  function strip(o) {
    var c = {};
    for (var k in o) if (k !== '_row') c[k] = o[k];
    return c;
  }

  function logError(action, err) {
    try {
      insert('Errors', {
        at: DianaUtil.nowIso(), action: action || '',
        message: String(err && err.message || err).slice(0, 500),
        stack: String(err && err.stack || '').slice(0, 2000)
      });
    } catch (e) { /* jangan sampai logging error memicu error baru */ }
  }

  function sha256Hex(text) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
    return bytes.map(function (b) { var v = (b + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
  }

  // ---- cache baca berat (bootstrap) di CacheService 60 dtk; dibuang setiap ada penulisan
  var READ_CACHE_KEY = 'bootstrap_v1';
  function readCacheGet() {
    var v = CacheService.getScriptCache().get(READ_CACHE_KEY);
    return v ? JSON.parse(v) : null;
  }
  function readCachePut(obj) {
    try { CacheService.getScriptCache().put(READ_CACHE_KEY, JSON.stringify(obj), 60); } catch (e) { /* >100KB: lewati */ }
  }
  function readCacheBust() {
    CacheService.getScriptCache().remove(READ_CACHE_KEY);
  }

  function resetRequestCache() { cache_ = {}; headers_ = {}; }

  return {
    all: all, tail: tail, insert: insert, update: update, updateRow: updateRow, remove: remove, removeRow: removeRow, findBy: findBy, newId: newId,
    settings: settings, setSetting: setSetting, audit: audit, logError: logError, sha256Hex: sha256Hex,
    readCacheGet: readCacheGet, readCachePut: readCachePut, readCacheBust: readCacheBust,
    resetRequestCache: resetRequestCache, userError: userError, strip: strip,
    _ss: ss
  };
})();
