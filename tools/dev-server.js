#!/usr/bin/env node
/**
 * Dev server lokal: menyajikan pwa/ dan menjalankan backend Apps Script di emulator (tools/gas-mock.js).
 *   node tools/dev-server.js [port]
 * URL Web App untuk PWA: http://localhost:<port>/exec . API key dicetak di terminal.
 * Data tersimpan di .devdata/sheets.json (di-.gitignore). Bukan untuk produksi.
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createGas } = require('./gas-mock');

const PORT = parseInt(process.argv[2] || process.env.PORT || '8787', 10);
const ROOT = path.join(__dirname, '..', 'pwa');
const DATA_DIR = path.join(__dirname, '..', '.devdata');
const DATA_FILE = path.join(DATA_DIR, 'sheets.json');
const PROPS_FILE = path.join(DATA_DIR, 'props.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
const load = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : undefined);
const gas = createGas({ data: load(DATA_FILE), props: load(PROPS_FILE) || {} });
if (!gas.props.SPREADSHEET_ID) gas.g.setup();
const save = () => {
  fs.writeFileSync(DATA_FILE, JSON.stringify(gas.ss.toJSON()));
  fs.writeFileSync(PROPS_FILE, JSON.stringify(gas.props));
};
save();

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/exec') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'POST') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true,"data":{"name":"Diana"}}'); }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let out;
      try {
        const r = gas.g.doPost({ postData: { contents: body }, parameter: Object.fromEntries(url.searchParams) });
        out = r.getContent();
        save();
      } catch (e) {
        console.error(e);
        out = JSON.stringify({ ok: false, error: 'server_error' });
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(out);
    });
    return;
  }
  let p = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, () => {
  console.log(`Diana dev: http://localhost:${PORT}/`);
  console.log(`URL Web App: http://localhost:${PORT}/exec`);
  console.log(`API key   : ${gas.props.API_KEY}`);
});
