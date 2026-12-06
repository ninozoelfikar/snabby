# Arsitektur Sistem Snabby v2

**Status**: Aktif, Standar Industri Full-Stack A.L.I.  
**Cakupan**: Server Node.js 24 (`server.js`, `db.js`), Web UI (`public/`), Layanan Daemon (`systemd --user`), dan Aplikasi Android Native Flutter (`android-app/`).

---

## 1. Masalah yang Diselesaikan
1. **Akses Harian Tanpa QR Ulang**: IP LAN DHCP PC (`192.168.8.x`) berubah setiap hari. Solusi: **Zero-QR Auto-Discovery** (UDP Broadcast port `4889` + mDNS `Jarvis.local:4888` + Fallback Tailscale IP + Last-Known IP) digabung dengan **Trusted Device Pairing** permanen di SQLite.
2. **Always-On Daemon**: Server berjalan otomatis via `systemd --user` sejak PC menyala, tidak perlu membuka jendela browser dulu agar HP bisa mengirim file.
3. **Keamanan & Isolasi Standar Industri**:
   - Token perangkat terpercaya (*Trusted Device Token*) disimpan sebagai **hash SHA-256** di SQLite (tidak pernah plaintext di DB), dikirim via header `Authorization: Bearer <token>` (APK) atau cookie `HttpOnly; SameSite=Lax` (Web).
   - Validasi ketat kepemilikan `sender_id`, penutupan celah upload pada status `cancelled`, sanitasi nama file & header, *rate limiting* pairing/PIN, permission direktori `data/` (`700`) dan `snabby.db` (`600`).
4. **Full-Stack UX & Reliabilitas**:
   - Dukungan `HTTP Range` untuk resume download file besar.
   - Auto-cleanup file lama berbasis retensi (`retention_days`, default 14 hari) + pemulihan status `uploading` menggantung saat server restart.
   - Pembatalan transfer berjalan (`POST /api/transfers/:id/cancel` + `xhr.abort()`).
   - `Ctrl+V` paste gambar/screenshot langsung, kartu *Teks Masuk Cepat* di layar Radar, dan thumbnail preview gambar di Riwayat.
   - **Android Native APK (Flutter)**: Auto-discover 0-klik, Share Sheet target (`ACTION_SEND` / `ACTION_SEND_MULTIPLE`), auto-download native ke `Download/Snabby`, dan Auto-Update OTA.

---

## 2. Cek Anti-Tabrakan Infrastruktur
- **TCP `4888`**: Snabby HTTP + WebSocket Server (bind `0.0.0.0` khusus jaringan LAN lokal, tidak diekspos ke internet publik/VPS).
- **UDP `4889`**: Snabby LAN Discovery Responder (`SNABBY_DISCOVER_V2`).
- **Database**: `/home/nino/ALI/project/snabby/data/snabby.db` (SQLite WAL mode, `chmod 600`, dir `chmod 700`).
- **Layanan**: `systemd --user` unit `snabby.service` (auto-restart, memory limit).
- **Tidak menyentuh VPS produksi** (`202.155.16.207`) maupun domain `ninozulfikar.com`.

---

## 3. Arsitektur 3 Lapis

```
┌──────────────────────────────────────────────────────────────────────┐
│                      PRESENTATION LAYER                              │
│  [Web UI: public/index.html + app.js]   [Android APK: Flutter MVVM]  │
│   - Radar, Staging, Ctrl+V, Cancel       - Auto-Discover (UDP+mDNS)  │
│   - Quick Incoming Text Card             - Share Sheet Target        │
│   - History + Thumbnails + Pagination    - Native Auto-Download      │
│   - Trusted Devices & Retention UI       - QR Pair 1x + OTA Update   │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ HTTP REST + WebSocket (/ws) + UDP 4889
┌───────────────────────────────▼──────────────────────────────────────┐
│                   BUSINESS LOGIC & SECURITY LAYER                    │
│                       server.js (Node.js 24)                         │
│  - Auth Middleware (PIN Session / Trusted Device Bearer / Localhost) │
│  - Pairing Ticket Generator (One-Time QR Token, TTL 5 menit)         │
│  - Transfer State Machine (pending -> accepted -> uploading -> done) │
│  - Streaming Upload + HTTP Range Download + Thumbnail Serve          │
│  - UDP Discovery Responder (4889) + Auto-Cleanup Scheduler           │
│  - OTA APK Distribution (/api/apk/latest, /api/apk/download)         │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ Parameterized Prepared Statements
┌───────────────────────────────▼──────────────────────────────────────┐
│                      DATA ACCESS LAYER (db.js)                       │
│                  SQLite WAL (data/snabby.db, 0600)                   │
│  Tables: transfers | trusted_devices | pairing_tokens | settings     │
└──────────────────────────────────────────────────────────────────────┘
```

---

## 4. Skema Database SQLite

1. **`transfers`** (eksisting + indeks tambahan):
   - `id TEXT PRIMARY KEY`
   - `batch_id TEXT NOT NULL`
   - `kind TEXT NOT NULL CHECK(kind IN ('file', 'text'))`
   - `filename TEXT NOT NULL`, `stored_name TEXT`, `mime_type TEXT`, `size_bytes INTEGER`, `text_content TEXT`
   - `sender_id TEXT NOT NULL`, `sender_name TEXT NOT NULL`
   - `receiver_id TEXT NOT NULL`, `receiver_name TEXT NOT NULL`
   - `status TEXT NOT NULL DEFAULT 'pending'` (`pending|accepted|uploading|completed|rejected|cancelled|failed`)
   - `created_at INTEGER NOT NULL`, `completed_at INTEGER`
2. **`trusted_devices`** (BARU: kunci Zero-QR permanen):
   - `id TEXT PRIMARY KEY` (deviceId UUID)
   - `name TEXT NOT NULL`
   - `device_type TEXT NOT NULL DEFAULT 'phone'`
   - `token_hash TEXT NOT NULL UNIQUE` (SHA-256 hex dari Bearer token)
   - `last_ip TEXT`
   - `created_at INTEGER NOT NULL`
   - `last_seen_at INTEGER NOT NULL`
   - `revoked INTEGER NOT NULL DEFAULT 0`
3. **`pairing_tokens`** (BARU: one-time QR pairing):
   - `code TEXT PRIMARY KEY` (random hex 24 byte, TTL 5 menit)
   - `created_at INTEGER NOT NULL`
   - `expires_at INTEGER NOT NULL`
   - `used_at INTEGER`
4. **`settings`** (eksisting):
   - `room_pin_hash`: scrypt salt:hash
   - `retention_days`: default `'14'` (`'0'` = nonaktif)
   - `require_trusted_device`: `'0'` (terbuka di LAN pribadi) atau `'1'` (ketat: hanya localhost & perangkat terpercaya)
   - `server_id`: UUID unik server PC untuk verifikasi discovery

---

## 5. Arsitektur Aplikasi Android Flutter
Mengikuti `flutter-apply-architecture-best-practices`:
- `lib/domain/models/`: `ServerEndpoint`, `PeerDevice`, `TransferItem`, `AppSettings`
- `lib/data/services/`:
  - `DiscoveryService` (UDP broadcast `4889` + parallel probe `Jarvis.local:4888`, last IP, Tailscale IP)
  - `SnabbyApiService` (HTTP REST + streaming upload/download + Bearer token auth)
  - `SnabbyWsService` (WebSocket real-time + auto-reconnect + heartbeat)
  - `StorageService` (SharedPreferences/Secure token + simpan file ke `Download/Snabby`)
  - `ShareIntentService` (terima file/teks dari Android Share Sheet)
- `lib/data/repositories/`: `ConnectionRepository`, `TransferRepository`
- `lib/ui/core/`: `SnabbyTheme` (warna & tipografi identik Web Snabby: Plus Jakarta Sans, Light `#FFF4DC` / Dark `#151226`, aksen `#7A4DFF`, 0% monospace)
- `lib/ui/features/`: `radar/`, `history/`, `connect/`, `pair/` (QR scanner 1x pairing)
