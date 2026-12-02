<p align="center">
  <img src="public/snabby-logo.png" alt="Snabby" height="84" />
</p>

<h1 align="center">Snabby</h1>

<p align="center">
  Fast local network (LAN / Wi-Fi) file and text transfer right from your browser with QR code pairing — no mobile app installation required.
</p>

---

## Key Features

- **Zero Install on Phones & Other Laptops**: Scan the QR code with your phone camera on the same Wi-Fi network to connect instantly.
- **Real-Time Device Radar**: Automatically discovers active devices (Android, iPhone, Tablet, PC) over WebSocket, plus an **All Devices (Shared Room)** mode.
- **Large & Multi-File Streaming**: Streams files directly to disk (`fs.createWriteStream`) with a live speed progress bar (MB/s), keeping RAM usage low for large videos and archives.
- **Auto-Download on Receiving Devices**: Automatically queues and downloads incoming files as soon as transfer completes (configurable in Settings).
- **Quick Text & Link Sharing**: Send links, snippets, or notes between your phone and PC in one click.
- **Persistent SQLite History**: Uses Node.js built-in `node:sqlite` (Node.js 22.5+ / 24+) with zero native compilation, plus an automatic fallback on Node.js 20.
- **100% Offline-Ready**: Self-hosted font (`Plus Jakarta Sans`) and locally generated SVG QR codes — works completely without internet access.
- **Light & Dark Themes**: Playful sticker-style mobile-first UI with a Dark Mode toggle.
- **Multi-Language (EN / ID)**: Switch instantly between English and Indonesian right from the sidebar or mobile header.

## Security

- **Optional 4-Digit Security PIN**: Stored as a `scrypt` hash with a random per-PIN salt + `timingSafeEqual`, `HttpOnly; SameSite=Lax` session cookies, and brute-force rate limiting (max 5 failed attempts / 15 minutes per IP).
- **CSRF & CSWSH Protection**: Same-origin (`Origin` vs `Host`) validation on all mutating endpoints and WebSocket handshakes, plus strict `Content-Type: application/json` enforcement.
- **Strict Content-Security-Policy (CSP)**: Zero inline scripts, `object-src 'none'`, and `X-Content-Type-Options: nosniff`.
- **Path Traversal & Overwrite Protection**: Strict filename sanitization, configurable upload size cap (`MAX_UPLOAD_BYTES`), transfer state validation, and forced `Content-Type: application/octet-stream` on downloads.

## Requirements

- **Node.js v22.5+ / v24+** recommended (uses built-in `node:sqlite`; Node.js v20 is also supported via fallback).

## Quick Start

```bash
git clone https://github.com/ninozoelfikar/snabby.git
cd snabby
npm install
npm start
```

By default, the server listens on port `4888` and prints your local LAN address in the terminal:

```text
Snabby aktif di http://<YOUR-LAN-IP>:4888 (lokal: http://127.0.0.1:4888)
```

### Environment Variables (Optional)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `4888` | HTTP & WebSocket server port |
| `HOST` | `0.0.0.0` | Network bind address |
| `MAX_UPLOAD_BYTES` | `2147483648` (2 GB) | Maximum upload size per file |
| `PUBLIC_URL` | *(empty)* | Public base URL when served behind a reverse proxy or subpath |
| `TRUST_PROXY` | `false` | Set to `1` or `true` when running behind a trusted reverse proxy |

## License

[MIT](LICENSE)
