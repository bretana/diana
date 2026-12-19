# Panduan setup Diana (Fase 0)

Urutannya: **Google (backend) → GitHub Pages (PWA) → iPhone (PWA + Shortcuts) → Telegram**.
Semua gratis. Total sekitar 45–60 menit, paling lama di bagian Shortcuts.

> Prasyarat: verifikasi 2 langkah akun Google **sudah aktif** (myaccount.google.com → Keamanan).
> Data keuanganmu ada di akun itu.

---

## A. Backend: Google Sheets + Apps Script

### A1. Buat spreadsheet & tempel kode
1. Buka **sheets.google.com** → **Blank** (spreadsheet kosong). Beri nama **Diana**.
2. Menu **Extensions → Apps Script**. Tab baru terbuka dengan file `Code.gs`.
3. Di kiri, klik ikon ⚙️ **Project Settings**:
   - **Time zone**: `(GMT+07:00) Jakarta`.
   - Centang **Show "appsscript.json" manifest file in editor** (opsional; untuk cek V8 runtime).
4. Kembali ke ikon **< > Editor**, buka `Code.gs`, **hapus semua isinya**.
5. Buka file [`dist/Code.gs`](../dist/Code.gs) di repo (tombol **Raw** di GitHub), salin **semuanya**, tempel ke `Code.gs`. Klik 💾 **Save**.

> Alternatif untuk developer: `clasp` (lihat bagian F). Hasilnya sama.

### A2. Jalankan `setup()`
1. Di toolbar editor, pilih fungsi **`setup`** di dropdown → klik **Run**.
2. Muncul **Authorization required** → **Review permissions** → pilih akun Google-mu →
   "Google hasn't verified this app" → **Advanced** → **Go to Diana (unsafe)** → **Allow**.
   (Ini aplikasi buatanmu sendiri, jadi wajar belum diverifikasi Google.)
3. Execution log harus menampilkan `✅ Setup selesai`. Spreadsheet sekarang punya tab
   Accounts, RawNotifications, Transactions, Categories, dst.
4. Pilih fungsi **`showApiKey`** → **Run**. Salin API key dari Execution log (64 karakter).
   Simpan sementara di tempat aman (mis. password manager). **Jangan** kirim lewat chat.

### A3. Deploy sebagai Web App
1. Kanan atas: **Deploy → New deployment**.
2. ⚙️ di sebelah "Select type" → **Web app**.
3. Isi:
   - Description: `Diana`
   - **Execute as: Me**
   - **Who has access: Anyone**
4. **Deploy** → salin **Web app URL** (berakhiran `/exec`).
5. Kembali ke ⚙️ **Project Settings → Script Properties → Add script property**:
   `WEBAPP_URL` = URL tadi. (Dipakai untuk webhook Telegram.)

> **Setiap kali kode backend diperbarui:** tempel `dist/Code.gs` baru → Save →
> **Deploy → Manage deployments** → ✏️ edit deployment yang ada → Version: **New version** → **Deploy**.
> Jangan buat "New deployment" baru, karena URL-nya akan berubah dan Shortcut harus diubah semua.

**"Anyone" aman?** URL tidak bisa dipakai tanpa API key; request tanpa key yang valid hanya dijawab
`unauthorized`. Data tetap di Google Drive-mu.

### A4. Cek cepat
Buka URL Web App di browser. Harus tampil `{"ok":true,"data":{"name":"Diana"}}`.

---

## B. PWA di GitHub Pages

1. Buat repo **publik** di GitHub (mis. `diana`) dan push isi folder ini.
   Repo publik aman karena tidak ada secret di dalamnya. Data tetap privat di Google Sheets.
2. Repo → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Tab **Actions** → workflow **Deploy PWA ke GitHub Pages** jalan otomatis (atau klik **Run workflow**).
4. URL PWA: `https://<username>.github.io/diana/`.

---

## C. Pasang PWA di iPhone

1. Buka URL PWA di **Safari** (harus Safari).
2. Tombol **Share** → **Add to Home Screen** → **Add**.
3. Buka **Diana** dari Home Screen, lalu ikuti wizard:
   1. Tempel **URL Web App** + **API key** → Tes koneksi.
   2. Buat **PIN** (4–6 angka).
   3. Isi **saldo awal** semua akun (kartu kredit & Kredivo: total tagihan berjalan).
   4. Isi **nama di rekening**, **kata kunci gaji + nama pemberi kerja**, **gaji minimal**.
   5. Checklist iPhone + **Kirim notifikasi uji**.

---

## D. iOS Shortcuts

Lihat [`shortcuts-guide.md`](shortcuts-guide.md).

---

## E. Telegram (input cadangan)

Token bot lama pernah terekspos, jadi **wajib diganti**.

1. Di Telegram, buka **@BotFather** → kirim `/revoke` → pilih bot lama. Token lama mati dan
   BotFather membalas dengan **token baru** (jika tidak, kirim `/token` → pilih bot yang sama). Salin token baru itu.
2. Apps Script → ⚙️ **Project Settings → Script Properties**, tambahkan:
   - `TELEGRAM_BOT_TOKEN` = token baru
   - `TELEGRAM_WEBHOOK_SECRET` = teks acak panjang (≥ 32 karakter, huruf & angka saja).
3. Jika webhook bot lama masih aktif ke backend lama, jalankan **`telegramDeleteWebhook`** dulu.
4. Kirim pesan apa saja (mis. `halo`) ke bot dari akun Telegram-mu.
5. Editor → jalankan **`telegramDetectChatId`** → log: `✅ TELEGRAM_CHAT_ID disimpan`.
6. Jalankan **`telegramSetWebhook`** → log berisi `"ok":true`.
7. Kirim `ngopi 25000` ke bot → balasan `✓ Rp25.000 · ngopi · 🍜 Makan & Minum (Dompet Tunai)`.

Perintah: `/saldo`, `/review`, `/batal`. Pesan dari chat lain diabaikan tanpa balasan.

> **Catatan teknis:** Apps Script tidak bisa membaca header HTTP, jadi header
> `secret_token` dari Telegram tidak bisa diperiksa. Penggantinya: secret dikirim di URL webhook
> (`?s=…`, hanya diketahui Telegram & Google) + whitelist `chat_id`.
> `telegramWebhookInfo` mungkin menampilkan `Wrong response from the webhook: 302`. Itu perilaku
> normal Apps Script; update ganda sudah dicegah lewat `update_id`.

---

## F. (Opsional) Deploy dengan `clasp`

Untuk yang lebih suka terminal di komputer sendiri:

```bash
npm install -g @google/clasp
```

```bash
clasp login
```

Aktifkan Apps Script API: script.google.com/home/usersettings → **Google Apps Script API: On**.
Lalu salin `.clasp.json.example` jadi `.clasp.json`, isi `scriptId` (Project Settings → IDs → Script ID).
`.clasp.json` di-`.gitignore`.

```bash
clasp push
```

---

## G. Ganti API key (jika bocor)

1. Editor → jalankan **`rotateApiKey`** → salin key baru dari log. Key lama langsung mati.
2. PWA: **Lainnya → URL Web App & API key** → tempel key baru.
3. Shortcut **Diana Capture** → ganti teks key.

## H. Uji lokal (developer)

```bash
npm test
```

```bash
npm run dev
```

`npm run dev` menjalankan PWA + emulator backend di `http://localhost:8787` (API key dicetak di terminal).
