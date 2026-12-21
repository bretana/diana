/**
 * Emulator Apps Script minimal untuk test & dev server lokal.
 * Memuat semua file backend ke SATU global scope (seperti Apps Script) di dalam vm context,
 * dengan SpreadsheetApp/PropertiesService/... palsu yang menyimpan data di memori.
 * Bukan bagian yang dideploy.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const BACKEND = path.join(__dirname, '..', 'backend');

function backendFiles() {
  const core = fs.readdirSync(path.join(BACKEND, 'core')).filter(f => f.endsWith('.js')).sort().map(f => path.join(BACKEND, 'core', f));
  const gs = fs.readdirSync(BACKEND).filter(f => f.endsWith('.gs')).sort().map(f => path.join(BACKEND, f));
  return core.concat(gs);
}

class MockRange {
  constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nr; r++) {
      const src = this.sheet.rows[this.row - 1 + r] || [];
      const line = [];
      for (let c = 0; c < this.nc; c++) {
        const v = src[this.col - 1 + c];
        line.push(v === undefined ? '' : v);
      }
      out.push(line);
    }
    return out;
  }
  setValues(values) {
    values.forEach((line, r) => {
      const idx = this.row - 1 + r;
      while (this.sheet.rows.length <= idx) this.sheet.rows.push([]);
      line.forEach((v, c) => { this.sheet.rows[idx][this.col - 1 + c] = toCell(v); });
    });
    return this;
  }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
}

// Sheet berformat "@": semua nilai kembali sebagai string. Formula diawali ' tetap teks.
function toCell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && v.charAt(0) === "'") return v.slice(1);
  return String(v);
}

class MockSheet {
  constructor(name) { this.name = name; this.rows = []; }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.rows.length - 1; i >= 0; i--) if ((this.rows[i] || []).some(v => v !== '' && v !== undefined)) return i + 1;
    return 0;
  }
  getLastColumn() { return this.rows.reduce((m, r) => Math.max(m, (r || []).length), 0); }
  getMaxRows() { return Math.max(1000, this.rows.length); }
  getMaxColumns() { return 26; }
  getRange(row, col, nr, nc) { return new MockRange(this, row, col, nr || 1, nc || 1); }
  appendRow(arr) { const at = this.getLastRow(); this.rows[at] = arr.map(toCell); return this; }
  setFrozenRows() { return this; }
  deleteRow(i) { this.rows.splice(i - 1, 1); return this; }
}

class MockSpreadsheet {
  constructor(data) {
    this.sheets = new Map();
    if (data) for (const [name, rows] of Object.entries(data)) { const s = new MockSheet(name); s.rows = rows; this.sheets.set(name, s); }
  }
  getId() { return 'mock-spreadsheet'; }
  getSheetByName(n) { return this.sheets.get(n) || null; }
  insertSheet(n) { const s = new MockSheet(n); this.sheets.set(n, s); return s; }
  getSheets() { return [...this.sheets.values()]; }
  deleteSheet(s) { this.sheets.delete(s.name); }
  toJSON() { const o = {}; for (const [k, v] of this.sheets) o[k] = v.rows; return o; }
}

function createGas(opts = {}) {
  const ss = new MockSpreadsheet(opts.data);
  const props = Object.assign({}, opts.props || {});
  const cache = new Map();
  const fetches = [];
  const logs = [];

  const sandbox = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: () => ss },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
        getProperties: () => Object.assign({}, props),
        deleteProperty: k => { delete props[k]; }
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: k => (cache.has(k) ? cache.get(k) : null),
        getAll: ks => Object.fromEntries(ks.filter(k => cache.has(k)).map(k => [k, cache.get(k)])),
        put: (k, v) => { cache.set(k, v); },
        putAll: o => { for (const k in o) cache.set(k, o[k]); },
        remove: k => { cache.delete(k); }
      })
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => [...crypto.createHash('sha256').update(String(text), 'utf8').digest()].map(b => (b > 127 ? b - 256 : b)),
      getUuid: () => crypto.randomUUID()
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: content => ({ content, setMimeType() { return this; }, getContent() { return this.content; } })
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        fetches.push({ url, params });
        const body = opts.fetchResponder ? opts.fetchResponder(url, params) : { ok: true, result: {} };
        return { getContentText: () => JSON.stringify(body), getResponseCode: () => 200 };
      }
    },
    Logger: { log: m => logs.push(String(m)) },
    ScriptApp: { getService: () => ({ getUrl: () => 'http://localhost/exec' }) }
  };
  vm.createContext(sandbox);
  for (const f of backendFiles()) vm.runInContext(fs.readFileSync(f, 'utf8'), sandbox, { filename: f });

  function post(body, parameter) {
    const out = sandbox.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) }, parameter: parameter || {} });
    const text = out.getContent();
    try { return JSON.parse(text); } catch (e) { return text; }
  }

  return { g: sandbox, ss, props, cache, fetches, logs, post };
}

/** Hanya modul core (pure), tanpa mock Google — untuk unit test. */
function loadCore() {
  const sandbox = { console };
  vm.createContext(sandbox);
  const dir = path.join(BACKEND, 'core');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.js')).sort()) {
    vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), sandbox, { filename: f });
  }
  return sandbox;
}

module.exports = { createGas, loadCore, MockSpreadsheet };
