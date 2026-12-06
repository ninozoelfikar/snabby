# Kontrak API & Operasional Snabby v2

Base URL lokal: `http://<LAN_IP>:4888` atau `http://Jarvis.local:4888`  
Autentikasi:
- **Localhost (`127.0.0.1` / `::1`)**: Diizinkan sebagai Host Admin (selama sesi sah atau tanpa PIN).
- **Perangkat Terpercaya (APK / Browser Paired)**: Header `Authorization: Bearer <device_token>` atau cookie `snabby_device=<device_token>`.
- **Sesi PIN**: Cookie `snabby_session=<session_token>` (`HttpOnly; SameSite=Lax`).

---

## 1. Kesehatan & Discovery
- `GET /health`
  - **200**: `{ ok: true, status: "healthy", version: "2.0.0", serverId, hostname, uptimeSec, db: "ok", uploadsBytes }`
- `GET /api/discover` (Publik di LAN, tanpa data sensitif)
  - **200**: `{ service: "snabby", version: "2.0.0", serverId, hostname, port: 4888, primaryUrl, tailscaleUrl, pinEnabled, requireTrusted }`
- **UDP Port `4889`**:
  - Client kirim datagram UTF-8: `SNABBY_DISCOVER_V2`
  - Server balas JSON: `{ service: "snabby", version: "2.0.0", serverId, hostname, port: 4888, addresses: [...], tailscaleUrl }`

## 2. Autentikasi & Pairing Perangkat Terpercaya
- `GET /api/auth/status`
  - **200**: `{ pinEnabled, requireTrusted, authorized, authMode: "localhost"|"trusted"|"pin"|"open"|"none", device: { id, name } | null }`
- `POST /api/auth/verify` (`{ pin }`)
  - Rate limit: 5 percobaan salah / 15 menit per IP.
  - **200**: Set cookie `snabby_session` (persisten 30 hari di DB/cookie).
- `POST /api/pairing/create` (Hanya perangkat terotorisasi / localhost)
  - Membuat token pairing sekali pakai (TTL 5 menit) + QR payload JSON (`snabby://pair?...` / URL pairing).
  - **201**: `{ code, expiresAt, pairUrl, qrSvg }`
- `POST /api/pairing/claim` (`{ code, deviceId, deviceName, deviceType }`)
  - Menukar `code` sekali pakai menjadi `deviceToken` permanen yang di-hash SHA-256 di tabel `trusted_devices`.
  - **201**: `{ ok: true, deviceId, deviceToken, serverId, hostname, primaryUrl, tailscaleUrl }` + Set-Cookie `snabby_device`
- `GET /api/devices` (Terotorisasi)
  - Daftar seluruh perangkat terpercaya (tanpa `token_hash`).
- `DELETE /api/devices/:id` (Terotorisasi)
  - Mencabut akses perangkat terpercaya secara instan (`revoked = 1`).

## 3. Jaringan, Setelan & Storage
- `GET /api/network`
  - Mengembalikan `primaryUrl`, `hostnameUrl` (`http://Jarvis.local:4888`), `tailscaleUrl`, `addresses`, `qrSvg`, `pinEnabled`, `requireTrusted`, `retentionDays`, `storageBytes`, `apkAvailable`.
- `POST /api/settings/pin` (`{ action: "enable"|"disable", pin? }`)
- `POST /api/settings/security` (`{ requireTrusted?: boolean, retentionDays?: number }`)
- `POST /api/storage/cleanup`: Menjalankan pembersihan file lama sesuai `retentionDays`.

## 4. Transfer File & Teks
- `GET /api/transfers?limit=50&offset=0&kind=all|file|text`
  - Paginasi & filter terstruktur, mengembalikan `{ transfers, total, hasMore }`.
- `POST /api/transfers/init`
  - Validasi ukuran, tipe, dan kepemilikan `senderId` (jika terautentikasi sebagai trusted device, `senderId` dikunci ke perangkat tersebut).
- `POST /api/transfers/:id/upload`
  - Hanya menerima status `accepted` atau `failed` (status `cancelled` & `rejected` ditolak `409`).
- `POST /api/transfers/:id/cancel`
  - Membatalkan transfer aktif (`pending`/`accepted`/`uploading`), menghapus file parsial, dan menyiarkan `transfer:cancelled`.
- `GET /api/transfers/:id/download`
  - Mendukung header `Range: bytes=...` (`206 Partial Content`) untuk resume download.
- `GET /api/transfers/:id/preview`
  - Melayani preview inline aman (`Content-Type: image/*` saja, CSP ketat) untuk thumbnail gambar di Riwayat.
- `DELETE /api/transfers/:id` & `DELETE /api/transfers`

## 5. Distribusi APK Android & OTA Update
- `GET /api/apk/latest`
  - **200**: `{ available: true|false, version: "2.0.0", versionCode: 2, sizeBytes, sha256, downloadUrl: "/api/apk/download" }`
- `GET /api/apk/download`
  - Mengunduh file `snabby-android-latest.apk` dengan `Content-Disposition: attachment`.

## 6. WebSocket (`/ws`)
- Autentikasi via cookie `snabby_session` / `snabby_device` atau query/header `token=<deviceToken>`.
- Event tambahan v2: `transfer:cancelled`, `devices:updated`.
