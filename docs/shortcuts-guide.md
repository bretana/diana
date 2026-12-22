# Panduan iOS Shortcuts untuk Diana

Ada 2 bagian:
1. **Satu** shortcut inti, **Diana Capture**, yang mengirim notifikasi ke server.
2. **Satu automation per app** (14 buah) yang memanggil Diana Capture setiap ada notifikasi dari app itu.

Kalau suatu saat URL atau API key berubah, cukup ubah **Diana Capture** saja.

> ⚠️ **Jujur soal label menu.** Panduan ini ditulis tanpa iPhone iOS 27.2.1 di tangan, jadi nama
> tombol/aksi bisa sedikit berbeda. Jika ada yang tidak ketemu (terutama cara mengambil judul & isi
> notifikasi dari trigger), catat nama yang muncul di layar dan kabari saya; panduannya saya perbaiki.

---

## 1. Shortcut inti: "Diana Capture"

App **Shortcuts** → tab **Shortcuts** → **+** (kanan atas) → ketuk judul, ganti jadi **Diana Capture**.

Shortcut ini menerima input berupa **Dictionary** berisi `source_app`, `title`, `subtitle`, `body`
(dikirim oleh automation di langkah 2).

Tambahkan aksi berikut, berurutan:

| # | Aksi | Pengaturan |
|---|---|---|
| 1 | **Get Dictionary from Input** | Input: *Shortcut Input* |
| 2 | **Date** (Current Date) | — |
| 3 | **Format Date** | Date: hasil langkah 2 · Date Format: **ISO 8601** · Include ISO 8601 Time: **On** |
| 4 | **Set Dictionary Value** | Key: `received_at` · Value: *Formatted Date* · Dictionary: hasil langkah 1 |
| 5 | **Get Contents of URL** | lihat di bawah |
| 6 | **Get Dictionary Value** | Get **Value** for Key `notify` in *Contents of URL* |
| 7 | **If** | *Dictionary Value* **has any value** |
| 8 | ↳ **Show Notification** | Title: `Diana` · Body: *Dictionary Value* |
| 9 | **End If** | — |

**Langkah 5, Get Contents of URL:**
- URL: **URL Web App** (`https://script.google.com/macros/s/…/exec`)
- Ketuk **Show More**:
  - Method: **POST**
  - Request Body: **JSON**, tambah 3 field:
    - `key` · Text · *API key kamu*
    - `action` · Text · `capture`
    - `data` · **Text** · ketuk nilainya → pilih variabel *Dictionary* (hasil langkah 4) dari bar variabel.
      Jangan pakai tipe Dictionary: itu membuat variabel jadi *key* dengan nilai kosong. Backend menerima
      `data` berupa objek maupun string JSON.

> PRD menulis header `text/plain`. Di sini dipakai Request Body **JSON** karena Shortcuts yang
> mengurus escaping tanda kutip/baris baru di isi notifikasi. Backend menerima keduanya. Shortcuts
> bukan browser, jadi tidak ada masalah CORS.

Pengaturan shortcut (ikon ⓘ): matikan **Show in Share Sheet**.

### Uji Diana Capture secara manual
Buat shortcut sementara **Tes Diana** berisi:
1. **Dictionary**: `source_app` = `myBCA`, `title` = `Tes`, `subtitle` = (kosong),
   `body` = `Pembayaran QRIS Rp1.000 ke TES berhasil`
2. **Run Shortcut**: Diana Capture, Input: *Dictionary*

Jalankan. Lalu buka PWA → **Lainnya → Raw Inbox**: harus ada entri myBCA "Tes".
(Hapus transaksi uji ini nanti di Fase 1, atau abaikan saja.)

---

## 2. Automation per app (14 buah)

Daftar app (nama **persis** seperti di layar pemilih app Shortcuts; isi juga ke kolom `source_apps`
di tab **Accounts** jika berbeda):

| App | Peran | Akun Diana |
|---|---|---|
| BCA mobile (mBCA) | akun | `bca` |
| myBCA | akun | `bca` / `bca_cc` (kartu kredit dibedakan dari teks) |
| Krom | akun | `krom` |
| blu | akun | `blu` |
| Jago | akun | `jago` |
| GoPay | akun | `gopay` |
| OVO | akun | `ovo` |
| DANA | akun | `dana` |
| Shopee | akun ShopeePay + konteks belanja | `shopeepay` |
| Kredivo | akun utang | `kredivo` |
| Gojek | konteks | — |
| Grab | konteks | — |
| Tokopedia | konteks | — |
| (app kartu kredit BCA, jika terpisah dari myBCA) | akun utang | `bca_cc` |

Untuk **setiap** app:

1. Shortcuts → tab **Automation** → **+** → **Notification** (di bagian Personal Automation).
2. **App**: pilih app-nya. **Jangan** isi filter teks (penyaringan dilakukan server).
3. Pilih **Run Immediately** (bukan "Run After Confirmation"). Matikan **Notify When Run**.
4. **Next** → **New Blank Automation** → tambahkan:
   1. **Dictionary** dengan 4 item:
      - `source_app` · Text · nama app **diketik manual** persis sama dengan tabel di atas (mis. `myBCA`)
      - `title` · Text · ketuk field → pilih variabel dari trigger (**Notification** / *Shortcut Input*) → properti **Title**
      - `subtitle` · Text · variabel yang sama → properti **Subtitle**
      - `body` · Text · variabel yang sama → properti **Body** (kadang disebut *Message* / *Content*)
   2. **Run Shortcut** → **Diana Capture** · Input: *Dictionary*
5. **Done**.

> Kenapa `source_app` diketik manual? Supaya cocok dengan kolom `source_apps` di tab Accounts,
> apa pun nama yang diberikan iOS.

Jika server membalas `App "…" belum terdaftar`, berarti nama `source_app` tidak cocok dengan kolom
`source_apps` di tab **Accounts**. Samakan salah satunya.

---

## 3. Automation terjadwal (dipakai mulai Fase 2)

Boleh dibuat sekarang; action `digest` baru aktif di Fase 2 (sebelum itu server membalas `unknown_action`
dan tidak ada notifikasi yang muncul).

| Nama | Trigger | Aksi |
|---|---|---|
| Diana Review Harian | **Time of Day** 21:00, Daily, Run Immediately | **Dictionary** {`kind` · Text · `digest`} → **Run Shortcut** Diana Capture, Input: *Dictionary* |
| Diana Pagi | **Time of Day** 07:00, Daily, Run Immediately | **Dictionary** {`kind` · Text · `morning`} → **Run Shortcut** Diana Capture, Input: *Dictionary* |

Diana Pagi mengirim notifikasi berisi angka harian dari Home (sisa per hari + Safe to spend); tidak menulis apa pun ke Sheet.

Diana Capture sudah memegang URL + API key dan menampilkan balasan `notify` sebagai notifikasi, jadi
automation ini tidak perlu key sendiri. Ringkasan mingguan ikut otomatis di digest pada `reconcile_day`
(default Minggu); automation "Diana Mingguan" terpisah tidak diperlukan.

---

## 4. Checklist iPhone

- [ ] Notifikasi **aktif** untuk ke-14 app (Settings → Notifications → [app] → Allow Notifications).
- [ ] Notifikasi transaksi diaktifkan **di dalam** app bank:
      myBCA: ikon Setting kanan atas → Notification. BCA mobile: m-Admin → Atur Notifikasi Transaksi.
- [ ] Settings → Notifications → **Show Previews: Always**.
- [ ] Uji saat HP **terkunci**: minta seseorang transfer Rp1 / bayar QRIS kecil, cek Raw Inbox.
- [ ] Uji dengan **Focus Mode** aktif dan **Low Power Mode** aktif. Catat hasilnya.
- [ ] Setelah setiap update iOS: cek Raw Inbox / layar Kesehatan (Fase 2) bahwa notifikasi masih masuk.

## 5. Acceptance Fase 0

- [ ] Notifikasi asli dari **≥ 3 app** muncul di **Raw Inbox** dalam **≤ 10 detik**.
- [ ] Input manual (+) tersimpan dan terlihat di Beranda & Transaksi.
- [ ] PIN: diminta saat app dibuka; salah 5× → jeda 30 dtk; terkunci lagi setelah > 5 menit di latar.
- [ ] Bot Telegram: `ngopi 25000` tercatat.
- [ ] Tidak ada secret di repo (API key, token, Spreadsheet ID).

Kirim ke saya teks dari Raw Inbox (boleh disamarkan nominal/nama) agar template parser per app bisa
dibuat di Fase 1 dari format **asli**.
