# concert-app-express

Backend REST API berbasis Express, TypeScript, dan MySQL (`mysql2/promise`) untuk aplikasi konser.

## Modul Utama

- **Auth (`/api/v1/auth`)**: `POST /register` (role `customer`), `POST /login`, `GET /me`.
- **Master Data (`/api/v1`)**: daftar/detail artis & konser publik, serta CRUD admin untuk artis, konser, kategori tiket, status penjualan (`sales-status`), dan ketersediaan kuota (`availability`).
- **Orders (`/api/v1`)**: pemesanan tiket pelanggan dengan penguncian kuota (`FOR UPDATE`), riwayat pesanan pelanggan, serta daftar/detail pesanan admin.
- **Payments (`/api/v1`)**: metode pembayaran (`bank_transfer` dan `qris`), upload bukti bayar, serta verifikasi admin (approve menerbitkan tiket dalam transaksi `REPEATABLE READ`, reject mencatat alasan).
- **Tickets (`/api/v1/tickets`)**: daftar tiket, detail tiket, dan QR PNG 256×256 on-demand.
- **Dashboard (`/api/v1/admin/dashboard`)**: ringkasan tiket terjual, total pesanan, pembayaran terverifikasi, pendapatan, dan rekap per konser.
- **Health (`/api/v1/health`)**: status API dan koneksi database MySQL.

## Menjalankan Secara Lokal

Node.js `>=24.0.0` diperlukan.

```bash
npm install
npm run typecheck
npm test
npm run build
npm run dev
```

## Konfigurasi Environment

Salin `.env.example` menjadi `.env`, lalu isi `DATABASE_URL` ke database `concert_express_dev`, `JWT_SECRET` (minimal 32 karakter acak), dan detail rekening `BANK_*` jika ingin mengaktifkan metode transfer bank.
Skema tabel SQL tersedia pada [`sql/concert_express_dev_schema.sql`](sql/concert_express_dev_schema.sql).
