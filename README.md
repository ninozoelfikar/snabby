<p align="center">
  <img src="public/snabby-logo.png" alt="Snabby" height="84" />
</p>

<h1 align="center">Snabby</h1>

<p align="center">
  Aplikasi kirim file dan teks cepat di jaringan lokal (LAN / Wi-Fi) langsung lewat browser + Kode QR, tanpa perlu install aplikasi di HP.
</p>

---

## Fitur Utama

- **Tanpa Install di HP / Laptop Lain**: Cukup pindai Kode QR dari kamera HP di Wi-Fi yang sama untuk langsung terhubung.
- **Radar Perangkat Real-Time**: Deteksi otomatis perangkat aktif (Android, iPhone, Tablet, PC) lewat WebSocket, plus mode **Semua Perangkat (Ruang Bersama)**.
- **Streaming File Besar & Multi-File**: File dialirkan langsung ke disk (`fs.createWriteStream`) dengan progress bar kecepatan real-time (MB/dtk), hemat RAM untuk video maupun arsip berukuran besar.
- **Auto-Download di Perangkat Tujuan**: Begitu file selesai terkirim, perangkat tujuan otomatis mengunduh secara berantre (bisa diatur di Setelan).
- **Kirim Teks & Tautan Cepat**: Pindahkan link atau catatan antar HP dan PC dalam satu klik.
- **Riwayat Persisten SQLite**: Memanfaatkan modul bawaan `node:sqlite` (Node.js 24+), tanpa kompilasi native tambahan.
- **100% Offline-Ready**: Font lokal (`Plus Jakarta Sans`) dan QR Code SVG dibangkitkan langsung dari server lokal tanpa koneksi internet.
- **Tema Terang & Gelap**: Desain *sticker playful* mobile-first dengan tombol Dark Mode.
- **Multi-Bahasa (ID / EN)**: Ganti bahasa antarmuka Bahasa Indonesia dan English secara instan langsung dari sidebar atau header HP.

## Keamanan

- **PIN Keamanan 4 Angka (Opsional)**: Disimpan sebagai hash `scrypt` dengan salt acak per PIN + `timingSafeEqual`, cookie sesi `HttpOnly; SameSite=Lax`, serta rate-limiter anti brute-force (maks 5 gagal / 15 menit per IP).
- **Proteksi CSRF & CSWSH**: Validasi same-origin (`Origin` vs `Host`) pada seluruh endpoint mutasi dan handshake WebSocket, plus kewajiban `Content-Type: application/json`.
- **Strict Content-Security-Policy (CSP)**: Nol skrip inline, `object-src 'none'`, dan `X-Content-Type-Options: nosniff`.
- **Proteksi Path Traversal & Overwrite**: Sanitasi nama file ketat, batas ukuran upload (`MAX_UPLOAD_BYTES`), validasi state transfer, serta paksa `Content-Type: application/octet-stream` saat unduh.

## Persyaratan

- **Node.js v22.5+ / v24+** (menggunakan `node:sqlite` bawaan).

## Cara Menjalankan

```bash
git clone https://github.com/ninozoelfikar/snabby.git
cd snabby
npm install
npm start
```

Server akan berjalan secara default di port `4888` dan menampilkan alamat LAN lokal Anda di terminal:

```text
Snabby aktif di http://<IP-LAN-ANDA>:4888 (lokal: http://127.0.0.1:4888)
```

### Variabel Lingkungan (Opsional)

| Variabel | Default | Keterangan |
| :--- | :--- | :--- |
| `PORT` | `4888` | Port server HTTP & WebSocket |
| `HOST` | `0.0.0.0` | Alamat bind jaringan |
| `MAX_UPLOAD_BYTES` | `2147483648` (2 GB) | Batas ukuran maksimum per file |

## Lisensi

[MIT](LICENSE)
