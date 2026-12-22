/**
 * Diana — lapisan data. SATU-SATUNYA file yang menyentuh SpreadsheetApp.
 * Semua sel disimpan sebagai teks (format "@") lalu dikonversi sesuai DianaSchema.
 * Supaya bisa dipindah ke Supabase/D1 nanti: ganti isi file ini saja.
 */
var Repo = (function () {
  var ss_ = null;
  var cache_ = {};        // cache per-eksekusi
  var headers_ = {};

  // ---- table cache (CacheService): read-only requests are served without opening the spreadsheet.
  // Each sheet read costs 0.2–0.7 s in Apps Script regardless of size; a cache hit costs ~20 ms.
  // Writes always read the sheet (exact _row), refresh the copy, and drop it on every change.
  var TC_PREFIX = 't2:';
  var TC_TTL = 1800;      // 30 min: manual edits in the spreadsheet show up at the latest after this (or on Refresh)
  var TC_CHUNK = 40000;   // chars per cache value (limit is 100 KB)
  var useTableCache_ = false;
  var tcLoaded_ = false;
  var tcData_ = {};
  var tcVer_ = null;      // version seen at warm-up; a read request only stores what it read if no write happened since

  function tc() { return CacheService.getScriptCache(); }

  /** true only for read-only requests (set by doPost). */
  function setTableCache(on) { useTableCache_ = !!on; }

  /** Load every cached table in two cache calls. */
  function tcWarm() {
    if (tcLoaded_) return;
    tcLoaded_ = true;
    try {
      var names = Object.keys(DianaSchema.tables);
      var metas = tc().getAll(names.map(function (n) { return TC_PREFIX + n + ':n'; }).concat([TC_PREFIX + 'ver'])) || {};
      tcVer_ = metas[TC_PREFIX + 'ver'] || '';
      var keys = [];
      names.forEach(function (n) {
        var c = parseInt(metas[TC_PREFIX + n + ':n'], 10);
        for (var i = 0; i < c; i++) keys.push(TC_PREFIX + n + ':' + i);
      });
      var parts = keys.length ? tc().getAll(keys) || {} : {};
      names.forEach(function (n) {
        var c = parseInt(metas[TC_PREFIX + n + ':n'], 10);
        if (!(c > 0)) return;
        var s = '';
        for (var i = 0; i < c; i++) {
          var p = parts[TC_PREFIX + n + ':' + i];
          if (p === null || p === undefined) return;
          s += p;
        }
        try { tcData_[n] = JSON.parse(s); } catch (e) { /* ignore a broken entry */ }
      });
    } catch (e) { /* cache is optional */ }
  }

  function tcPut(table, values) {
    try {
      if (useTableCache_ && (tc().get(TC_PREFIX + 'ver') || '') !== tcVer_) return; // a write raced this read
      var s = JSON.stringify(values);
      var n = Math.max(1, Math.ceil(s.length / TC_CHUNK));
      var obj = {};
      for (var i = 0; i < n; i++) obj[TC_PREFIX + table + ':' + i] = s.substr(i * TC_CHUNK, TC_CHUNK);
      tc().putAll(obj, TC_TTL);
      tc().put(TC_PREFIX + table + ':n', String(n), TC_TTL); // written last: a reader never sees a half-written table
    } catch (e) { /* too big or quota: just read the sheet next time */ }
  }

  function tcDrop(table, keepLocal) {
    delete tcData_[table];
    if (!keepLocal) delete cache_[table];
    try {
      tc().remove(TC_PREFIX + table + ':n');
      tc().put(TC_PREFIX + 'ver', String(Date.now()) + Math.random(), TC_TTL);
    } catch (e) { /* ignore */ }
  }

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
    if (sh) return sh;
    // a table added in a later version gets its tab on first use (setup() already ran: Settings exists)
    if (!DianaSchema.tables[table] || !ss().getSheetByName('Settings')) throw userError('not_setup');
    var cols = DianaSchema.columnNames(table);
    sh = ss().insertSheet(table);
    sh.getRange(1, 1, sh.getMaxRows(), Math.max(cols.length, sh.getMaxColumns())).setNumberFormat('@');
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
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
        tcDrop(table);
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

  /** Semua baris (objek bertipe). Di-cache selama satu request (+ table cache for read-only requests). */
  function all(table) {
    if (cache_[table]) return cache_[table];
    var h, values = null, fromCache = true;
    if (useTableCache_) {
      tcWarm();
      var hit = tcData_[table];
      if (hit && hit.length) {
        h = hit[0]; values = hit.slice(1);
        var complete = !DianaSchema.tables[table] || DianaSchema.columnNames(table).every(function (c) { return h.indexOf(c) >= 0; });
        if (complete) headers_[table] = h; // otherwise header() reads (and migrates) the sheet before any write
      }
    }
    if (!values) {
      var sh = sheet(table);
      var last = sh.getLastRow();
      h = header(table);
      values = last >= 2 ? sh.getRange(2, 1, last - 1, h.length).getValues() : [];
      values = values.map(function (r) { return r.map(function (v) { return Object.prototype.toString.call(v) === '[object Date]' ? DianaUtil.toIso(v) : v; }); });
      tcPut(table, [h].concat(values));
      fromCache = false;
    }
    var out = [];
    for (var i = 0; i < values.length; i++) {
      if (values[i].join('') === '') continue;
      var o = rowToObj(table, h, values[i], i + 2);
      // hidden (not serialised): the raw cells this object was built from, to verify the row before writing
      Object.defineProperty(o, '_raw', { value: values[i] });
      Object.defineProperty(o, '_cached', { value: fromCache });
      out.push(o);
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
    tcDrop(table);
    return obj;
  }

  /** Append many rows in one write (statement import: ~100 rows would take 30 s one by one). */
  function insertMany(table, objs) {
    if (!objs || !objs.length) return objs || [];
    var sh = sheet(table);
    var h = header(table);
    var rows = objs.map(function (o) { return objToRow(table, h, o); });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, h.length).setValues(rows);
    tcDrop(table);
    return objs;
  }

  /**
   * Patch many rows: re-reads the table from the sheet once (exact rows, no stale cache), then writes
   * each run of consecutive changed rows in one call. items: [{ key, patch }]. Returns the new objects.
   */
  function updateMany(table, items, keyField) {
    if (!items || !items.length) return [];
    keyField = keyField || 'id';
    var saved = useTableCache_;
    useTableCache_ = false;
    tcDrop(table);
    delete headers_[table];
    var rows;
    try { rows = all(table); } finally { useTableCache_ = saved; }
    var byKey = {};
    rows.forEach(function (r) { byKey[r[keyField]] = r; });
    var changed = {};
    var out = items.map(function (it) {
      var cur = byKey[it.key];
      if (!cur) throw userError('not_found');
      var next = {};
      for (var k in cur) next[k] = cur[k];
      for (var p in it.patch) next[p] = it.patch[p];
      byKey[it.key] = next;
      changed[next._row] = next;
      return next;
    });
    var h = header(table);
    var nums = Object.keys(changed).map(Number).sort(function (a, b) { return a - b; });
    var sh = sheet(table);
    for (var i = 0; i < nums.length;) {
      var j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
      var block = [];
      for (var x = i; x <= j; x++) block.push(objToRow(table, h, changed[nums[x]]));
      sh.getRange(nums[i], 1, block.length, h.length).setValues(block);
      i = j + 1;
    }
    tcDrop(table);
    return out;
  }

  function findBy(table, field, value) {
    var rows = all(table);
    for (var i = 0; i < rows.length; i++) if (rows[i][field] === value) return rows[i];
    return null;
  }

  function cell(v) {
    if (v === null || v === undefined) return '';
    return Object.prototype.toString.call(v) === '[object Date]' ? DianaUtil.toIso(v) : String(v);
  }
  function sameRow(a, b) {
    var n = Math.max(a.length, b.length);
    for (var i = 0; i < n; i++) if (cell(a[i]) !== cell(b[i])) return false;
    return true;
  }

  /**
   * Writes may use cached rows (fast), so before touching a row we re-read just that row (~0.2 s).
   * If it differs (manual edit in the spreadsheet, rows moved), reload the table from the sheet and
   * find the same record again by its key, so a write never lands on the wrong row or undoes an edit.
   */
  function verified(table, current, keyField) {
    if (!current || !current._cached || !current._raw) return current;
    var raw = current._raw;
    var live = sheet(table).getRange(current._row, 1, 1, Math.max(1, raw.length)).getValues()[0];
    if (sameRow(live, raw)) return current;
    var saved = useTableCache_;
    useTableCache_ = false;
    tcDrop(table);
    delete headers_[table];
    var rows;
    try { rows = all(table); } finally { useTableCache_ = saved; }
    var key = keyField || (current.id !== undefined ? 'id' : null);
    var hit = null;
    if (key && current[key] !== undefined && current[key] !== '') hit = rows.filter(function (r) { return r[key] === current[key]; })[0] || null;
    if (!hit) hit = rows.filter(function (r) { return sameRow(r._raw, raw); })[0] || null;
    if (!hit) throw userError('not_found');
    return hit;
  }

  /** Perbarui baris dengan field kunci (default 'id'). Kembalikan objek baru. */
  function update(table, keyValue, patch, keyField) {
    keyField = keyField || 'id';
    var current = findBy(table, keyField, keyValue);
    if (!current) throw userError('not_found');
    return updateRow(table, current, patch, keyField);
  }

  /** Patch a row object previously read with all() (uses its _row; for tables without an id). */
  function updateRow(table, current, patch, keyField) {
    current = verified(table, current, keyField);
    var next = {};
    for (var k in current) next[k] = current[k];
    for (var p in patch) next[p] = patch[p];
    var h = header(table);
    var cells = objToRow(table, h, next);
    sheet(table).getRange(current._row, 1, 1, h.length).setValues([cells]);
    // keep this request's copy in step (no re-read of the whole table); other requests re-read it
    var local = cache_[table];
    tcDrop(table, true);
    if (local) {
      Object.defineProperty(next, '_raw', { value: cells });
      Object.defineProperty(next, '_cached', { value: false });
      for (var i = 0; i < local.length; i++) if (local[i]._row === current._row) { local[i] = next; break; }
    }
    return next;
  }

  /** Delete the row with this key (default field 'id'). Returns the removed object or null. */
  function remove(table, keyValue, keyField) {
    var current = findBy(table, keyField || 'id', keyValue);
    if (!current) return null;
    sheet(table).deleteRow(current._row);
    tcDrop(table);
    return current;
  }

  /** Delete a row object previously read with all()/tail() (uses its _row). */
  function removeRow(table, row) {
    if (!row || !row._row) return;
    sheet(table).deleteRow(row._row);
    tcDrop(table);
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

  function resetRequestCache() { cache_ = {}; headers_ = {}; tcData_ = {}; tcLoaded_ = false; tcVer_ = null; useTableCache_ = false; }

  return {
    all: all, tail: tail, insert: insert, insertMany: insertMany, updateMany: updateMany, update: update, updateRow: updateRow, remove: remove, removeRow: removeRow, findBy: findBy, newId: newId,
    settings: settings, setSetting: setSetting, audit: audit, logError: logError, sha256Hex: sha256Hex,
    readCacheGet: readCacheGet, readCachePut: readCachePut, readCacheBust: readCacheBust,
    resetRequestCache: resetRequestCache, setTableCache: setTableCache, userError: userError, strip: strip,
    _ss: ss
  };
})();
