# Diana — Money Tracker

Pencatat keuangan pribadi untuk iPhone yang menangkap transaksi otomatis dari notifikasi app bank,
e-wallet, dan paylater lewat iOS Shortcuts, disimpan di Google Sheets, dan ditampilkan sebagai PWA.
Biaya: nol.

```
Notifikasi iOS → Shortcut "Diana Capture" → Apps Script Web App → Google Sheets
                                                  ↑
                         PWA (GitHub Pages) ──────┘   Bot Telegram (cadangan)
```

## Status

| Fase | Isi | Status |
|---|---|---|
| 0 | Fondasi & penangkapan: Sheets, API + auth + lock, capture + parser generik, PWA (PIN, setup, Beranda, Transaksi, input manual, Raw Inbox), Telegram | **dibangun, menunggu uji di iPhone** |
| 1 | Parser Lab & template asli, dedupe, pending, transfer internal, app konteks, Review, split/void | belum |
| 2 | Periode gajian, budget, alert 80/100, digest, Kesehatan | belum |
| 3 | Rekonsiliasi mingguan, utang, cicilan, refund | belum |
| 4 | Insight, langganan, CSV, offline queue | belum |

## Struktur

```
backend/          Apps Script (V8). Semua file berbagi satu global scope.
  core/*.js       logika PURE (parser, kategori, periode, transaksi) — diuji di Node
  repo.gs         satu-satunya yang menyentuh SpreadsheetApp
  api.gs          implementasi action
  main.gs         doPost router, auth API key, LockService
  telegram.gs     bot cadangan
  setup.gs        fungsi manual: setup(), showApiKey(), rotateApiKey(), telegram*()
dist/Code.gs      bundel satu file untuk ditempel ke editor Apps Script (npm run bundle)
pwa/              PWA statis tanpa build (vanilla JS modules)
tests/            node --test; fixture FIKTIF (bukan format notifikasi asli)
tools/            emulator Apps Script, dev server, bundler
docs/             setup-guide.md, shortcuts-guide.md
```

## Perintah

```bash
npm test          # unit + integrasi (emulator Apps Script)
npm run bundle    # tulis ulang dist/Code.gs setelah mengubah backend/
npm run dev       # PWA + backend emulator di http://localhost:8787
```

Mulai setup: [docs/setup-guide.md](docs/setup-guide.md).

## Keamanan

- API key (≥ 32 karakter) hanya di Script Properties dan di HP; tidak pernah di URL atau repo.
- Semua request `POST` dengan body JSON. Request tanpa key valid → `unauthorized`.
- PIN = kunci tampilan di HP. Aktifkan verifikasi 2 langkah akun Google.
