'use strict';
/**
 * FICTITIOUS statements in the layout of the real BCA documents the owner uploaded (2026-12-22).
 * Names, numbers and amounts are invented; only the structure (cells per line, as the PWA sends them) is real.
 * Pages are arrays of lines; a line is the text pieces left → right.
 */

const savings = [
  { lines: [
    ['REKENING TAHAPAN'],
    ['BUDI CONTOH', 'NO. REKENING', ':', '1234567890'],
    ['RT 001/002', 'PERIODE', ':', 'OKTOBER 2026'],
    ['JAKARTA 10000', 'MATA UANG', ':', 'IDR'],
    ['TANGGAL', 'KETERANGAN', 'CBG', 'MUTASI', 'SALDO'],
    ['01/10', 'SALDO AWAL', '1,000,000.00'],
    ['01/10', 'BIAYA ADM', '0998', '10,000.00', 'DB', '990,000.00'],
    ['02/10', 'KARTU DEBIT', 'TOKO CONTOH SATU', '25,000.00', 'DB'],
    ['5260000000000000'],
    ['02/10', 'TRANSAKSI DEBIT', 'TGL: 02/10', '40,000.00', 'DB', '925,000.00'],
    ['QR 014'],
    ['00000.00KOPI FIKTIF'],
    ['03/10', 'TRSF E-BANKING DB', '0310/FTFVA/WS95031', '50,000.00', 'DB'],
    ['12345/OVO'], ['-'], ['-'], ['080000000000'],
    ['03/10', 'TRSF E-BANKING DB', '0310/FTSCY/WS95031', '75,000.00', 'DB', '800,000.00'],
    ['75000.00'], ['arisan'], ['SITI CONTOH'],
    ['Bersambung ke halaman berikut']
  ] },
  { lines: [
    ['REKENING TAHAPAN'],
    ['BUDI CONTOH', 'NO. REKENING', ':', '1234567890'],
    ['PERIODE', ':', 'OKTOBER 2026'],
    ['MATA UANG', ':', 'IDR'],
    ['TANGGAL', 'KETERANGAN', 'CBG', 'MUTASI', 'SALDO'],
    ['05/10', 'TRSF E-BANKING CR', '0510/FTSCY/WS95051', '500,000.00'],
    ['500000.00'], ['-ST0000-'], ['abc123def456'], ['BUDI CONTOH'],
    ['06/10', 'TRSF E-BANKING DB', '0510/FTFVA/WS95031', '120,000.00', 'DB', '1,180,000.00'],
    ['TANGGAL :05/10', '70001/GOPAY TOPUP'], ['-'], ['-'], ['080000000000'],
    ['SALDO AWAL', ':', '1,000,000.00'],
    ['MUTASI CR', ':', '500,000.00', '1'],
    ['MUTASI DB', ':', '320,000.00', '6'],
    ['SALDO AKHIR', ':', '1,180,000.00']
  ] },
  { lines: [ // foreign-currency pocket page: skipped
    ['REKENING TAHAPAN'],
    ['MATA UANG', ':', 'SGD'],
    ['TANGGAL', 'KETERANGAN', 'CBG', 'MUTASI', 'SALDO'],
    ['01/10', 'SALDO AWAL', '0.58'],
    ['SALDO AWAL', ':', '0.58'],
    ['SALDO AKHIR', ':', '0.58']
  ] }
];

const card = [
  { lines: [
    ['REKENING KARTU KREDIT'],
    ['BUDI CONTOH', 'NOMOR CUSTOMER', ':', '99999999'],
    ['TANGGAL REKENING', ':', '03 NOVEMBER 2026'],
    ['TAGIHAN BARU', ':', 'RP 620.000'],
    ['TANGGAL', 'KETERANGAN', 'JUMLAH (RP)'],
    ['SALDO SEBELUMNYA', '300.000'],
    ['1234-56XX-XXXX-0001', 'BUDI CONTOH'],
    ['10-OKT', '10-OKT', 'KOPI FIKTIF', 'JAKARTA ID', '50.000'],
    ['12-OKT', '13-OKT', 'STREAMING FIKTIF', 'SINGAPORE SG', '150.000'],
    ['(USD 9,99 X 15.015,02)'],
    ['15-OKT', '15-OKT', 'TOKO BESAR SEKALI', 'JAKARTA ID', '900.000'],
    ['16-OKT', '16-OKT', 'CICILAN BCA KE 01 DARI 03, TOKO BESAR SE', '300.000'],
    ['16-OKT', '16-OKT', 'REVERSAL CICILAN BCA TOKO BESAR SEKALI', '900.000', 'CR'],
    ['SUBTOTAL TRANSAKSI', '500.000'],
    ['03-NOV', '03-NOV', 'BIAYA BUNGA', '10.000'],
    ['25-OKT', '25-OKT', 'PEMBAYARAN - MYBCA', '300.000', 'CR'],
    ['26-OKT', '26-OKT', 'TRANSFER KE 9999000099999999', '40.000'],
    ['SUBTOTAL', '550.000'],
    ['SALDO SEBELUMNYA', '100.000'],
    ['9999-80XX-XXXX-0002', 'BUDI CONTOH'],
    ['20-OKT', '20-OKT', 'SPBU 34.00000 CONTOH', 'BEKASI ID', '10.000'],
    ['26-OKT', '26-OKT', 'TRANSFER DARI 1234560099999999', '40.000', 'CR'],
    ['SUBTOTAL', '70.000'],
    ['TOTAL', '620.000'],
    ['TAGIHAN SEBELUMNYA', 'PEMBAYARAN/CR', 'PEMBELANJAAN', 'BIAYA ADM &', 'TAGIHAN BARU'],
    ['400.000', '1.240.000', '1.450.000', '10.000', '620.000']
  ] }
];

// myBCA "Mutasi Rekening" export as the image reader returns it (cut-off dates, "DB" read as "pB", noise)
const mutasi = [
  { ocr: true, lines: [
    ['NO. REKENING', ': 123-4567-890'],
    ['NAMA', ': BUDI CONTOH'],
    ['HALAMAN', '11/2'],
    ['PERIODE', ': 16/10/2026 - 22/10/2026'],
    ['MATA UANG', ': IDR'],
    ['CATATAN:'],
    ['PEND', '2210/FTFVA/WS9503170001/GOPAY TOPUP -', '-', '080000000000', '11,000.00', 'pB'],
    ['TRSF E-BANKING DB'],
    ['2101012...', 'TOKO CONTOH DUA 5260000000000000', '32,000.00', 'DB'],
    ['KARTU DEBIT 21/10'],
    ['211072...', '2110/ADSCY/0000100 123', 'ASURANSIFIKTIFBEH 00.00', 'bB'],
    ['TRSF E-BANKING DB']
  ] },
  { ocr: true, lines: [
    ['NO. REKENING', ': 123-4567-890'],
    ['HALAMAN', '12/2'],
    ['PERIODE', ': 16/10/2026 - 22/10/2026'],
    ['CATATAN:'],
    ['19/1072. ~~ TGL1018', 'QR 014', '00000.00KOPI FIKTIF', '46,500.00', 'DB'],
    ['TRANSAKSI DEBIT']
  ] }
];

module.exports = { savings, card, mutasi };
