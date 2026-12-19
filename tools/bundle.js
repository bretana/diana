#!/usr/bin/env node
/**
 * Gabungkan semua file backend jadi SATU file dist/Code.gs.
 * Untuk deploy tanpa clasp: buka Apps Script editor → file Code.gs → hapus isinya → tempel file ini → Save.
 *   node tools/bundle.js          (tulis dist/Code.gs)
 *   node tools/bundle.js --check  (gagal jika dist/Code.gs tidak sama dengan sumber)
 */
'use strict';
const fs = require('fs');
const path = require('path');

const BACKEND = path.join(__dirname, '..', 'backend');
const OUT = path.join(__dirname, '..', 'dist', 'Code.gs');

function build() {
  const core = fs.readdirSync(path.join(BACKEND, 'core')).filter((f) => f.endsWith('.js')).sort().map((f) => 'core/' + f);
  const gs = fs.readdirSync(BACKEND).filter((f) => f.endsWith('.gs')).sort();
  const version = (fs.readFileSync(path.join(BACKEND, 'main.gs'), 'utf8').match(/DIANA_VERSION = '([^']+)'/) || [])[1];
  const parts = [
    '/**',
    ' * Diana ' + version + ' — FILE HASIL BUNDEL, jangan diedit langsung.',
    ' * Sumber: folder backend/ di repo. Dibuat oleh tools/bundle.js.',
    ' * Tempel seluruh isi file ini ke Code.gs di editor Apps Script.',
    ' */',
    ''
  ];
  for (const f of core.concat(gs)) {
    parts.push('// ===== ' + f + ' =====');
    parts.push(fs.readFileSync(path.join(BACKEND, f), 'utf8').trim());
    parts.push('');
  }
  return parts.join('\n');
}

const content = build();
if (process.argv.includes('--check')) {
  const current = fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8') : '';
  if (current !== content) { console.error('dist/Code.gs belum diperbarui. Jalankan: npm run bundle'); process.exit(1); }
  console.log('dist/Code.gs up to date');
} else {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, content);
  console.log('Ditulis: ' + path.relative(process.cwd(), OUT) + ' (' + content.length + ' byte)');
}

module.exports = { build };
