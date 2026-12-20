# Diana — catatan untuk Claude Code

Pencatat keuangan pribadi (satu pengguna) untuk iPhone: notifikasi iOS → Shortcut → Apps Script Web App →
Google Sheets; tampilan berupa PWA di GitHub Pages (https://bretana.github.io/diana/). Bahasa UI: Indonesia, kasual.
PRD lengkap ada pada pemilik (tidak di repo publik); minta pemilik menempelkannya bila perlu detail.

## Status
- **Fase 0 (fondasi & penangkapan): kode selesai & ter-deploy ke GitHub Pages.**
- **Bagian A (Apps Script) & E (Telegram) dari `docs/setup-guide.md` SUDAH selesai**: spreadsheet "Diana" dibuat,
  `dist/Code.gs` ter-deploy, `setup()`/`showApiKey()` jalan, Web App dideploy (Execute as Me / Anyone) dan
  Script Properties (`API_KEY`, `SPREADSHEET_ID`, `WEBAPP_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`)
  terisi; webhook Telegram ter-set dan sudah dites manual (`ngopi 25000` berhasil dibalas bot).
- Belum: pasang PWA + Shortcuts di iPhone asli (bagian C & D), dan uji acceptance di iPhone asli.
- Jangan mulai Fase 1 sebelum acceptance Fase 0 lulus dan pemilik konfirmasi.

## Langkah berikutnya
Ikuti `docs/setup-guide.md` bagian C (pasang PWA di iPhone via Safari → Add to Home Screen, isi URL Web App +
API key dari PWA wizard) lalu D (`docs/shortcuts-guide.md`, iOS Shortcuts). Ini butuh iPhone fisik pemilik,
bukan Chrome.
- Jangan menyalin API key / token ke chat, commit, atau URL. Biarkan pemilik yang menyalinnya ke PWA & Shortcut.
- Layar izin Google ("Allow") dan BotFather dikerjakan pemilik sendiri.

## Aturan wajib (dari PRD)
1. Jangan mengarang format notifikasi bank/e-wallet. Fixture di `tests/fixtures` FIKTIF. Template parser per app
   dibuat dari teks asli di Raw Inbox (Fase 1).
2. Biaya nol: tidak ada layanan/AI/server berbayar.
3. Semua nominal integer rupiah.
4. Logika inti = pure function di `backend/core/`, diuji di Node.
5. Tidak ada data sensitif di URL; semua request POST body JSON. (Pengecualian yang disetujui pemilik:
   secret webhook Telegram di query `?s=`, karena Apps Script tidak bisa membaca header.)
6. Jangan commit API key, token Telegram, Spreadsheet ID, Script ID (`.clasp.json` di-gitignore).
7. Kerjakan per fase; tanyakan yang ambigu, jangan menebak.

## Keputusan kecil (pemilik: "bebas")
- Secret webhook Telegram di URL: dipakai.
- Keyword: vape, Indomaret, Alfamart → Belanja Pribadi & Toiletries (minimarket prioritas rendah);
  Gojek/Grab → Transport. Kamus tracker lama tidak tersedia; tambah keyword baru di tab KeywordRules / layar Aturan (Fase 1).

## Kode
- Backend Apps Script: semua file berbagi satu global scope. `repo.gs` satu-satunya yang menyentuh SpreadsheetApp.
  Modul core berbentuk `var DianaX = (function(){...})();` tanpa dependensi saat load.
- Setelah mengubah `backend/`, jalankan `npm run bundle` (CI memeriksa `dist/Code.gs` sinkron).
- `npm test` (emulator Apps Script di `tools/gas-mock.js`), `npm run dev` (PWA + backend emulator di :8787).
- PWA: vanilla ES modules tanpa build; daftar file shell ada di `pwa/sw.js` (naikkan VERSION saat mengubah shell).
- Commit/push ke `main` langsung (repo pribadi pemilik, tanpa PR).
