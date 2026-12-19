/**
 * FIXTURE FIKTIF (PRD Bagian 18.2) — hanya untuk unit test, BUKAN format notifikasi asli.
 * Format asli diambil dari Raw Inbox setelah Fase 0 berjalan.
 */
module.exports = {
  F1: { source_app: 'myBCA', title: 'Transaksi Berhasil', body: 'Pembayaran QRIS Rp25.000 ke KOPI SEJAHTERA berhasil.' },
  F2: { source_app: 'mBCA', title: 'Info Transaksi', body: 'Debit Rp25.000 QRIS KOPI SEJAHTERA' },
  F3: { source_app: 'myBCA', title: 'Transaksi Berhasil', body: 'Pembayaran QRIS Rp25.000 ke KOPI SEJAHTERA berhasil.' },
  F4: { source_app: 'myBCA', title: 'Transfer Berhasil', body: 'Top Up GoPay Rp100.000 berhasil' },
  F5: { source_app: 'GoPay', title: 'Saldo masuk', body: 'Isi saldo Rp100.000 berhasil diterima' },
  F6: { source_app: 'Gojek', title: 'Pesanan selesai', body: 'GoFood Warung Bu Sri Rp45.000 dibayar dengan GoPay' },
  F7: { source_app: 'GoPay', title: 'Pembayaran berhasil', body: 'Pembayaran Rp45.000 ke GoFood berhasil' },
  F8: { source_app: 'myBCA', title: 'Kode OTP', body: 'Kode OTP Anda 123456. Jangan berikan kepada siapa pun.' },
  F9: { source_app: 'OVO', title: 'Promo', body: 'Cashback hingga Rp50.000 untuk transaksi pertamamu!' },
  F10: { source_app: 'Jago', title: 'Transaksi diproses', body: 'Transfer Rp500.000 ke BUDI sedang diproses' },
  F11: { source_app: 'Jago', title: 'Transfer berhasil', body: 'Transfer Rp500.000 ke BUDI berhasil' },
  F12: { source_app: 'myBCA', title: 'Dana masuk', body: 'Dana masuk Rp8.500.000 dari PT CONTOH JAYA GAJI' },
  F13: { source_app: 'Kredivo', title: 'Transaksi berhasil', body: 'Pembelian Rp3.000.000 di TOKO ELEKTRONIK berhasil' },
  F14: { source_app: 'myBCA', title: 'Pembayaran berhasil', body: 'Pembayaran Kredivo Rp1.050.000 berhasil' },
  F15: { source_app: 'DANA', title: 'Refund', body: 'Pengembalian dana Rp45.000 dari TOKO ONLINE' }
};
