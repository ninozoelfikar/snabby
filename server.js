const http = require('http');
const dgram = require('dgram');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const db = require('./db');

const APP_VERSION = '2.0.0';
const PORT = Number(process.env.PORT || 4888);
const DISCOVERY_PORT = Number(process.env.DISCOVERY_PORT || 4889);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 2 * 1024 * 1024 * 1024); // 2 GB default
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days persistent
const PIN_MAX_ATTEMPTS = 5;
const PIN_WINDOW_MS = 15 * 60 * 1000;
const PAIR_MAX_ATTEMPTS = 10;

const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const RELEASES_DIR = path.join(__dirname, 'releases');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(RELEASES_DIR, { recursive: true });

const SERVER_ID = db.getOrCreateServerId();
const HOSTNAME = os.hostname();
const STARTED_AT = Date.now();

const recoveredCount = db.recoverInterruptedTransfers();
if (recoveredCount > 0) {
  logInfo('startup.recovered_uploads', { count: recoveredCount });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const SAFE_PREVIEW_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const pinFailures = new Map(); // ip -> [timestamps]
const pairFailures = new Map(); // ip -> [timestamps]
const peers = new Map(); // deviceId -> { id, name, type, ip, connectedAt, ws }
const activeUploads = new Map(); // transferId -> { req, writeStream, storedName, cancel }

function logInfo(event, meta = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level: 'info', event, ...meta }));
}

function logError(event, err, meta = {}) {
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'error', event, message: err?.message || String(err), ...meta }));
}

function runStorageCleanup() {
  const days = db.getRetentionDays();
  if (days <= 0) return 0;
  const storedNames = db.cleanupExpiredTransfers(days);
  storedNames.forEach(removeUploadedFile);
  if (storedNames.length > 0) {
    logInfo('storage.cleanup', { removedCount: storedNames.length, retentionDays: days });
    broadcastWs({ type: 'transfer:cleared' });
  }
  return storedNames.length;
}

setInterval(() => {
  const now = Date.now();
  db.pruneExpiredAuth();
  for (const map of [pinFailures, pairFailures]) {
    for (const [ip, list] of map.entries()) {
      const fresh = list.filter((ts) => now - ts < PIN_WINDOW_MS);
      if (fresh.length === 0) map.delete(ip);
      else map.set(ip, fresh);
    }
  }
}, 5 * 60 * 1000).unref();

setInterval(runStorageCleanup, 6 * 60 * 60 * 1000).unref();
setTimeout(runStorageCleanup, 10 * 1000).unref();

function parseCookies(cookieHeader = '') {
  const out = {};
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  });
  return out;
}

function getClientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim().replace(/^::ffff:/, '');
  }
  const raw = req.socket?.remoteAddress || '';
  return raw.replace(/^::ffff:/, '');
}

function isLocalhostRequest(req) {
  const ip = getClientIp(req);
  return ip === '127.0.0.1' || ip === '::1';
}

function extractBearerToken(req, parsedUrl = null) {
  const auth = String(req.headers.authorization || '');
  if (/^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  if (parsedUrl && parsedUrl.searchParams.has('token')) {
    return String(parsedUrl.searchParams.get('token') || '').trim();
  }
  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies.snabby_device) return cookies.snabby_device;
  return '';
}

function resolveAuth(req, parsedUrl = null) {
  const ip = getClientIp(req);
  const deviceToken = extractBearerToken(req, parsedUrl);
  if (deviceToken) {
    const device = db.verifyDeviceToken(deviceToken, ip);
    if (device) {
      return { authorized: true, authMode: 'trusted', device };
    }
  }
  if (isLocalhostRequest(req)) {
    return { authorized: true, authMode: 'localhost', device: null };
  }
  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies.snabby_session && db.verifyPinSession(cookies.snabby_session)) {
    return { authorized: true, authMode: 'pin', device: null };
  }
  if (!db.isPinEnabled() && !db.isRequireTrustedEnabled()) {
    return { authorized: true, authMode: 'open', device: null };
  }
  return { authorized: false, authMode: 'none', device: null };
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = (TRUST_PROXY && req.headers['x-forwarded-host']) || req.headers.host;
  if (!host) return false;
  try {
    const originUrl = new URL(origin);
    return originUrl.host === host;
  } catch {
    return false;
  }
}

function isSecureRequest(req) {
  if (req.socket?.encrypted) return true;
  if (TRUST_PROXY) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    return proto === 'https';
  }
  return false;
}

function buildCookie(req, name, value, maxAgeSec) {
  const securePart = isSecureRequest(req) ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}${securePart}`;
}

function hasJsonContentType(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  return ct.includes('application/json');
}

function checkRateLimit(map, ip, maxAttempts) {
  const now = Date.now();
  const list = (map.get(ip) || []).filter((ts) => now - ts < PIN_WINDOW_MS);
  map.set(ip, list);
  if (list.length >= maxAttempts) {
    const retryAfterSec = Math.ceil((PIN_WINDOW_MS - (now - list[0])) / 1000);
    return { blocked: true, retryAfterSec };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordFailure(map, ip) {
  const now = Date.now();
  const list = (map.get(ip) || []).filter((ts) => now - ts < PIN_WINDOW_MS);
  list.push(now);
  map.set(ip, list);
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'"
  );
}

function sendJson(res, status, payload, extraHeaders = {}) {
  setSecurityHeaders(res);
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'file')).replace(/[\r\n\0<>:"/\\|?*]+/g, '_').trim();
  if (!base || base === '.' || base === '..') return 'file_snabby';
  return base.slice(0, 180);
}

function getNetworkAddresses() {
  if (PUBLIC_URL) {
    return [{ iface: 'public', address: new URL(PUBLIC_URL).host, url: `${PUBLIC_URL}/`, priority: 0 }];
  }
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const [iface, list] of Object.entries(interfaces)) {
    if (!list) continue;
    for (const item of list) {
      if (item.family !== 'IPv4' || item.internal) continue;
      let priority = 3;
      if (/^(wl|wifi|en|eth)/i.test(iface)) priority = 1;
      else if (/^tailscale/i.test(iface)) priority = 4;
      else if (/^(docker|br-|virbr|veth|tun|zt)/i.test(iface)) priority = 5;
      candidates.push({
        iface,
        address: item.address,
        url: `http://${item.address}:${PORT}`,
        priority,
      });
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.address.localeCompare(b.address));
  if (candidates.length === 0) {
    candidates.push({
      iface: 'localhost',
      address: '127.0.0.1',
      url: `http://127.0.0.1:${PORT}`,
      priority: 10,
    });
  }
  return candidates;
}

function getTailscaleUrl(addresses) {
  const ts = addresses.find((a) => /^tailscale/i.test(a.iface) || /^100\./.test(a.address));
  return ts ? ts.url : null;
}

function getHostnameUrl() {
  if (!HOSTNAME || HOSTNAME === 'localhost') return null;
  return `http://${HOSTNAME}.local:${PORT}`;
}

function getUploadsTotalBytes() {
  let total = 0;
  try {
    const entries = fs.readdirSync(UPLOADS_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      try {
        total += fs.statSync(path.join(UPLOADS_DIR, entry.name)).size;
      } catch {}
    }
  } catch {}
  return total;
}

function getApkMeta() {
  const apkPath = path.join(RELEASES_DIR, 'snabby-android-latest.apk');
  const metaPath = path.join(RELEASES_DIR, 'latest.json');
  if (!fs.existsSync(apkPath)) {
    return { available: false };
  }
  try {
    const stat = fs.statSync(apkPath);
    let meta = { version: APP_VERSION, versionCode: 2 };
    if (fs.existsSync(metaPath)) {
      meta = { ...meta, ...JSON.parse(fs.readFileSync(metaPath, 'utf8')) };
    }
    return {
      available: true,
      version: meta.version || APP_VERSION,
      versionCode: Number(meta.versionCode) || 2,
      sizeBytes: stat.size,
      sha256: meta.sha256 || null,
      updatedAt: stat.mtimeMs,
      downloadUrl: '/api/apk/download',
    };
  } catch {
    return { available: false };
  }
}

function getPublicPeers() {
  return Array.from(peers.values()).map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    ip: p.ip,
    connectedAt: p.connectedAt,
  }));
}

function sendWs(ws, payload) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastWs(payload, excludeDeviceId = null) {
  const raw = JSON.stringify(payload);
  for (const peer of peers.values()) {
    if (excludeDeviceId && peer.id === excludeDeviceId) continue;
    if (peer.ws && peer.ws.readyState === 1) {
      peer.ws.send(raw);
    }
  }
}

function broadcastPeers() {
  broadcastWs({ type: 'peers:update', peers: getPublicPeers() });
}

function removeUploadedFile(storedName) {
  if (!storedName) return;
  const safePath = path.join(UPLOADS_DIR, path.basename(storedName));
  fs.unlink(safePath, () => {});
}

async function handleApi(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;

  if (req.method === 'GET' && pathname === '/health') {
    const dbOk = db.healthCheck();
    return sendJson(res, dbOk ? 200 : 503, {
      ok: dbOk,
      status: dbOk ? 'healthy' : 'degraded',
      version: APP_VERSION,
      serverId: SERVER_ID,
      hostname: HOSTNAME,
      uptimeSec: Math.floor((Date.now() - STARTED_AT) / 1000),
      db: dbOk ? 'ok' : 'error',
      uploadsBytes: getUploadsTotalBytes(),
    });
  }

  if (req.method === 'GET' && pathname === '/api/discover') {
    const addresses = getNetworkAddresses();
    return sendJson(res, 200, {
      service: 'snabby',
      version: APP_VERSION,
      serverId: SERVER_ID,
      hostname: HOSTNAME,
      port: PORT,
      primaryUrl: addresses[0].url,
      hostnameUrl: getHostnameUrl(),
      tailscaleUrl: getTailscaleUrl(addresses),
      pinEnabled: db.isPinEnabled(),
      requireTrusted: db.isRequireTrustedEnabled(),
    });
  }

  if (req.method === 'GET' && pathname === '/api/apk/latest') {
    return sendJson(res, 200, getApkMeta());
  }

  if (req.method === 'GET' && pathname === '/api/apk/download') {
    const apkPath = path.join(RELEASES_DIR, 'snabby-android-latest.apk');
    if (!fs.existsSync(apkPath)) {
      return sendJson(res, 404, { error: 'Paket APK Android belum tersedia.' });
    }
    const stat = await fs.promises.stat(apkPath);
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': stat.size,
      'Content-Disposition': 'attachment; filename="snabby-android-latest.apk"',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(apkPath).pipe(res);
    return;
  }

  if ((req.method === 'POST' || req.method === 'DELETE') && !isSameOrigin(req)) {
    return sendJson(res, 403, { error: 'Permintaan lintas origin ditolak.' });
  }

  const auth = resolveAuth(req, parsedUrl);

  if (req.method === 'GET' && pathname === '/api/auth/status') {
    return sendJson(res, 200, {
      pinEnabled: db.isPinEnabled(),
      requireTrusted: db.isRequireTrustedEnabled(),
      authorized: auth.authorized,
      authMode: auth.authMode,
      device: auth.device ? { id: auth.device.id, name: auth.device.name } : null,
    });
  }

  if (req.method === 'POST' && pathname === '/api/auth/verify') {
    if (!hasJsonContentType(req)) {
      return sendJson(res, 415, { error: 'Format permintaan harus JSON.' });
    }
    const ip = getClientIp(req);
    const rl = checkRateLimit(pinFailures, ip, PIN_MAX_ATTEMPTS);
    if (rl.blocked) {
      return sendJson(
        res,
        429,
        { error: `Terlalu banyak percobaan PIN salah. Coba lagi dalam ${Math.ceil(rl.retryAfterSec / 60)} menit.` },
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }
    try {
      const body = await readJsonBody(req);
      const pin = String(body.pin || '').trim();
      if (!db.verifyRoomPin(pin)) {
        recordFailure(pinFailures, ip);
        return sendJson(res, 401, { error: 'PIN salah. Periksa kembali 4 digit PIN ruangan.' });
      }
      pinFailures.delete(ip);
      const token = db.createPinSession(SESSION_TTL_MS);
      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', buildCookie(req, 'snabby_session', token, Math.floor(SESSION_TTL_MS / 1000)));
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 400, { error: 'Permintaan tidak valid.' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/pairing/claim') {
    if (!hasJsonContentType(req)) {
      return sendJson(res, 415, { error: 'Format permintaan harus JSON.' });
    }
    const ip = getClientIp(req);
    const rl = checkRateLimit(pairFailures, ip, PAIR_MAX_ATTEMPTS);
    if (rl.blocked) {
      return sendJson(res, 429, { error: 'Terlalu banyak percobaan pairing gagal. Coba lagi nanti.' });
    }
    try {
      const body = await readJsonBody(req);
      const claimed = db.claimPairingToken(body.code, {
        deviceId: body.deviceId,
        name: body.deviceName,
        deviceType: body.deviceType,
        ip,
      });
      if (!claimed) {
        recordFailure(pairFailures, ip);
        return sendJson(res, 401, { error: 'Kode pairing tidak valid atau sudah kedaluwarsa.' });
      }
      pairFailures.delete(ip);
      const addresses = getNetworkAddresses();
      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', buildCookie(req, 'snabby_device', claimed.deviceToken, 365 * 24 * 60 * 60));
      broadcastWs({ type: 'devices:updated' });
      logInfo('pairing.claimed', { deviceId: claimed.deviceId, name: claimed.name, ip });
      return sendJson(res, 201, {
        ok: true,
        deviceId: claimed.deviceId,
        deviceName: claimed.name,
        deviceToken: claimed.deviceToken,
        serverId: SERVER_ID,
        hostname: HOSTNAME,
        primaryUrl: addresses[0].url,
        hostnameUrl: getHostnameUrl(),
        tailscaleUrl: getTailscaleUrl(addresses),
      });
    } catch {
      return sendJson(res, 400, { error: 'Gagal memproses pairing perangkat.' });
    }
  }

  if (!auth.authorized) {
    return sendJson(res, 401, {
      error: db.isRequireTrustedEnabled()
        ? 'Perangkat ini belum dipasangkan. Pindai kode QR Pairing dari komputer utama.'
        : 'Akses terkunci. Masukkan PIN ruangan terlebih dahulu.',
    });
  }

  if (req.method === 'POST' && pathname === '/api/pairing/create') {
    const ticket = db.createPairingToken(5 * 60 * 1000);
    const addresses = getNetworkAddresses();
    const primary = addresses[0];
    const tailscaleUrl = getTailscaleUrl(addresses);
    const hostnameUrl = getHostnameUrl();
    const pairPayload = JSON.stringify({
      t: 'snabby_pair_v2',
      code: ticket.code,
      url: primary.url,
      host: hostnameUrl,
      ts: tailscaleUrl,
      sid: SERVER_ID,
      name: HOSTNAME,
    });
    const pairUrl = `${primary.url}/?pair=${encodeURIComponent(ticket.code)}`;
    const qrSvg = await QRCode.toString(pairPayload, {
      type: 'svg',
      margin: 1,
      width: 240,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    });
    return sendJson(res, 201, {
      code: ticket.code,
      expiresAt: ticket.expiresAt,
      pairUrl,
      pairPayload,
      qrSvg,
    });
  }

  if (req.method === 'GET' && pathname === '/api/devices') {
    return sendJson(res, 200, { devices: db.listTrustedDevices() });
  }

  const revokeDeviceMatch = pathname.match(/^\/api\/devices\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'DELETE' && revokeDeviceMatch) {
    const targetId = revokeDeviceMatch[1];
    const ok = db.revokeTrustedDevice(targetId);
    if (!ok) return sendJson(res, 404, { error: 'Perangkat tidak ditemukan.' });
    const activePeer = peers.get(targetId);
    if (activePeer?.ws) {
      try {
        activePeer.ws.close(4001, 'Device revoked');
      } catch {}
    }
    broadcastWs({ type: 'devices:updated' });
    return sendJson(res, 200, { ok: true, id: targetId });
  }

  if (req.method === 'GET' && pathname === '/api/network') {
    const addresses = getNetworkAddresses();
    const primary = addresses[0];
    const qrSvg = await QRCode.toString(primary.url, {
      type: 'svg',
      margin: 1,
      width: 220,
      color: { dark: '#0F172A', light: '#FFFFFF' },
    });
    return sendJson(res, 200, {
      version: APP_VERSION,
      serverId: SERVER_ID,
      hostname: HOSTNAME,
      port: PORT,
      primaryUrl: primary.url,
      primaryIp: primary.address,
      hostnameUrl: getHostnameUrl(),
      tailscaleUrl: getTailscaleUrl(addresses),
      addresses,
      qrSvg,
      pinEnabled: db.isPinEnabled(),
      requireTrusted: db.isRequireTrustedEnabled(),
      retentionDays: db.getRetentionDays(),
      storageBytes: getUploadsTotalBytes(),
      apk: getApkMeta(),
    });
  }

  if (req.method === 'POST' && pathname === '/api/settings/pin') {
    if (!hasJsonContentType(req)) {
      return sendJson(res, 415, { error: 'Format permintaan harus JSON.' });
    }
    try {
      const body = await readJsonBody(req);
      const action = body.action;
      if (action === 'disable') {
        db.setRoomPin(null);
        db.clearAllPinSessions();
        broadcastWs({ type: 'security:pin-changed', pinEnabled: false });
        return sendJson(res, 200, { ok: true, pinEnabled: false });
      }
      const pin = String(body.pin || '').trim();
      if (!/^\d{4}$/.test(pin)) {
        return sendJson(res, 400, { error: 'PIN harus terdiri dari tepat 4 angka.' });
      }
      db.setRoomPin(pin);
      db.clearAllPinSessions();
      const token = db.createPinSession(SESSION_TTL_MS);
      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', buildCookie(req, 'snabby_session', token, Math.floor(SESSION_TTL_MS / 1000)));
      broadcastWs({ type: 'security:pin-changed', pinEnabled: true });
      return sendJson(res, 200, { ok: true, pinEnabled: true });
    } catch {
      return sendJson(res, 400, { error: 'Gagal menyimpan PIN.' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/settings/security') {
    if (!hasJsonContentType(req)) {
      return sendJson(res, 415, { error: 'Format permintaan harus JSON.' });
    }
    try {
      const body = await readJsonBody(req);
      if (typeof body.requireTrusted === 'boolean') {
        db.setRequireTrusted(body.requireTrusted);
      }
      if (body.retentionDays !== undefined) {
        db.setRetentionDays(body.retentionDays);
      }
      return sendJson(res, 200, {
        ok: true,
        requireTrusted: db.isRequireTrustedEnabled(),
        retentionDays: db.getRetentionDays(),
      });
    } catch {
      return sendJson(res, 400, { error: 'Gagal menyimpan pengaturan keamanan.' });
    }
  }

  if (req.method === 'POST' && pathname === '/api/storage/cleanup') {
    const removedCount = runStorageCleanup();
    return sendJson(res, 200, { ok: true, removedCount, storageBytes: getUploadsTotalBytes() });
  }

  if (req.method === 'GET' && pathname === '/api/transfers') {
    const limit = parsedUrl.searchParams.get('limit') || 200;
    const offset = parsedUrl.searchParams.get('offset') || 0;
    const kind = parsedUrl.searchParams.get('kind') || 'all';
    const result = db.listTransfers(limit, offset, kind);
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && pathname === '/api/transfers/init') {
    if (!hasJsonContentType(req)) {
      return sendJson(res, 415, { error: 'Format permintaan harus JSON.' });
    }
    try {
      const body = await readJsonBody(req);
      const batchId = crypto.randomUUID();
      const senderId = auth.device ? auth.device.id : String(body.senderId || 'unknown').slice(0, 64);
      const senderName = String(body.senderName || auth.device?.name || 'Perangkat').slice(0, 60);
      const receiverId = String(body.receiverId || 'broadcast').slice(0, 64);
      const receiverName = String(body.receiverName || 'Semua Perangkat').slice(0, 60);

      if (body.kind === 'text') {
        const textContent = String(body.text || '').trim();
        if (!textContent) {
          return sendJson(res, 400, { error: 'Isi teks tidak boleh kosong.' });
        }
        if (Buffer.byteLength(textContent, 'utf8') > 512 * 1024) {
          return sendJson(res, 413, { error: 'Teks terlalu panjang (maksimal 512 KB).' });
        }
        const id = crypto.randomUUID();
        const now = Date.now();
        const record = db.createTransfer({
          id,
          batch_id: batchId,
          kind: 'text',
          filename: textContent.slice(0, 60),
          stored_name: null,
          mime_type: 'text/plain',
          size_bytes: Buffer.byteLength(textContent, 'utf8'),
          text_content: textContent,
          sender_id: senderId,
          sender_name: senderName,
          receiver_id: receiverId,
          receiver_name: receiverName,
          status: 'completed',
          created_at: now,
          completed_at: now,
        });

        const event = { type: 'transfer:text', transfer: record };
        if (receiverId === 'broadcast') {
          broadcastWs(event);
        } else {
          const targetPeer = peers.get(receiverId);
          const senderPeer = peers.get(senderId);
          if (targetPeer) sendWs(targetPeer.ws, event);
          if (senderPeer && senderPeer.id !== receiverId) sendWs(senderPeer.ws, event);
        }
        return sendJson(res, 201, { batchId, transfer: record });
      }

      const files = Array.isArray(body.files) ? body.files : [];
      if (files.length === 0) {
        return sendJson(res, 400, { error: 'Pilih minimal satu file untuk dikirim.' });
      }
      if (files.length > 200) {
        return sendJson(res, 400, { error: 'Maksimal 200 file per pengiriman.' });
      }

      const created = [];
      const isBroadcast = receiverId === 'broadcast';
      for (const f of files) {
        const size = Math.max(0, Number(f.size) || 0);
        if (size > MAX_UPLOAD_BYTES) {
          return sendJson(res, 413, { error: `Ukuran file melebihi batas maksimum (${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB).` });
        }
        const id = crypto.randomUUID();
        const safeName = sanitizeFilename(f.name);
        const storedName = `${id}_${safeName}`;
        const rec = db.createTransfer({
          id,
          batch_id: batchId,
          kind: 'file',
          filename: safeName,
          stored_name: storedName,
          mime_type: String(f.type || 'application/octet-stream').slice(0, 120),
          size_bytes: size,
          sender_id: senderId,
          sender_name: senderName,
          receiver_id: receiverId,
          receiver_name: receiverName,
          status: isBroadcast ? 'accepted' : 'pending',
          created_at: Date.now(),
        });
        created.push(rec);
      }

      if (!isBroadcast) {
        const targetPeer = peers.get(receiverId);
        if (!targetPeer) {
          for (const rec of created) {
            db.updateTransferStatus(rec.id, 'failed');
          }
          return sendJson(res, 404, { error: 'Perangkat tujuan sedang tidak terhubung.' });
        }
        sendWs(targetPeer.ws, {
          type: 'transfer:offer',
          batchId,
          senderId,
          senderName,
          receiverId,
          receiverName,
          files: created,
        });
      }

      return sendJson(res, 201, {
        batchId,
        autoAccepted: isBroadcast,
        transfers: created,
      });
    } catch (err) {
      return sendJson(res, 400, { error: err.message === 'PAYLOAD_TOO_LARGE' ? 'Data terlalu besar.' : 'Gagal memulai transfer.' });
    }
  }

  const cancelMatch = pathname.match(/^\/api\/transfers\/([a-f0-9-]+)\/cancel$/i);
  if (req.method === 'POST' && cancelMatch) {
    const id = cancelMatch[1];
    const transfer = db.getTransferById(id);
    if (!transfer) {
      return sendJson(res, 404, { error: 'Data transfer tidak ditemukan.' });
    }
    if (auth.device && transfer.sender_id !== auth.device.id && transfer.receiver_id !== auth.device.id) {
      return sendJson(res, 403, { error: 'Anda tidak memiliki izin membatalkan transfer ini.' });
    }
    const active = activeUploads.get(id);
    if (active) {
      active.cancel();
      activeUploads.delete(id);
    }
    if (['pending', 'accepted', 'uploading'].includes(transfer.status)) {
      db.updateTransferStatus(id, 'cancelled');
      removeUploadedFile(transfer.stored_name);
      broadcastWs({ type: 'transfer:cancelled', id });
    }
    return sendJson(res, 200, { ok: true, id, status: 'cancelled' });
  }

  const uploadMatch = pathname.match(/^\/api\/transfers\/([a-f0-9-]+)\/upload$/i);
  if (req.method === 'POST' && uploadMatch) {
    const id = uploadMatch[1];
    const transfer = db.getTransferById(id);
    if (!transfer || transfer.kind !== 'file') {
      return sendJson(res, 404, { error: 'Data transfer tidak ditemukan.' });
    }
    if (auth.device && transfer.sender_id !== auth.device.id) {
      return sendJson(res, 403, { error: 'Anda tidak memiliki izin mengunggah untuk transfer ini.' });
    }
    if (!['accepted', 'failed'].includes(transfer.status)) {
      return sendJson(res, 409, { error: 'Status transfer tidak mengizinkan unggahan.' });
    }

    const declaredLength = Number(req.headers['content-length']) || 0;
    if (declaredLength > MAX_UPLOAD_BYTES) {
      db.updateTransferStatus(id, 'failed');
      return sendJson(res, 413, { error: 'Ukuran file melebihi batas maksimum server.' });
    }

    db.updateTransferStatus(id, 'uploading');
    const filePath = path.join(UPLOADS_DIR, path.basename(transfer.stored_name));
    const writeStream = fs.createWriteStream(filePath);
    const totalBytes = declaredLength || transfer.size_bytes || 0;
    let receivedBytes = 0;
    let aborted = false;
    const startedAt = Date.now();
    let lastEmit = 0;

    const cancelUpload = () => {
      if (aborted) return;
      aborted = true;
      req.unpipe(writeStream);
      writeStream.destroy();
      removeUploadedFile(transfer.stored_name);
      req.destroy();
    };
    activeUploads.set(id, { req, writeStream, storedName: transfer.stored_name, cancel: cancelUpload });

    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 120) return;
      lastEmit = now;
      const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
      const speedBps = Math.round(receivedBytes / elapsedSec);
      const percent = totalBytes > 0 ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : 0;
      const payload = {
        type: 'transfer:progress',
        id,
        batchId: transfer.batch_id,
        filename: transfer.filename,
        receivedBytes,
        totalBytes,
        speedBps,
        percent,
      };
      if (transfer.receiver_id === 'broadcast') {
        broadcastWs(payload);
      } else {
        const senderPeer = peers.get(transfer.sender_id);
        const receiverPeer = peers.get(transfer.receiver_id);
        if (senderPeer) sendWs(senderPeer.ws, payload);
        if (receiverPeer && receiverPeer.id !== transfer.sender_id) sendWs(receiverPeer.ws, payload);
      }
    };

    req.on('data', (chunk) => {
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_UPLOAD_BYTES) {
        aborted = true;
        activeUploads.delete(id);
        req.unpipe(writeStream);
        writeStream.destroy();
        removeUploadedFile(transfer.stored_name);
        db.updateTransferStatus(id, 'failed');
        if (!res.headersSent) {
          sendJson(res, 413, { error: 'Ukuran file melebihi batas maksimum server.' });
        }
        req.destroy();
        return;
      }
      emitProgress(false);
    });

    req.on('aborted', () => {
      activeUploads.delete(id);
      writeStream.destroy();
      removeUploadedFile(transfer.stored_name);
      if (!aborted) {
        db.updateTransferStatus(id, 'cancelled');
        broadcastWs({ type: 'transfer:cancelled', id });
      }
    });

    writeStream.on('error', () => {
      activeUploads.delete(id);
      if (aborted) return;
      removeUploadedFile(transfer.stored_name);
      db.updateTransferStatus(id, 'failed');
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Gagal menyimpan file di server lokal.' });
      }
    });

    writeStream.on('finish', () => {
      activeUploads.delete(id);
      if (aborted) return;
      const updated = db.updateTransferStatus(id, 'completed', Date.now(), receivedBytes);
      emitProgress(true);
      const doneEvent = { type: 'transfer:completed', transfer: updated };
      if (transfer.receiver_id === 'broadcast') {
        broadcastWs(doneEvent);
      } else {
        const senderPeer = peers.get(transfer.sender_id);
        const receiverPeer = peers.get(transfer.receiver_id);
        if (senderPeer) sendWs(senderPeer.ws, doneEvent);
        if (receiverPeer && receiverPeer.id !== transfer.sender_id) sendWs(receiverPeer.ws, doneEvent);
      }
      if (!res.headersSent) {
        sendJson(res, 200, { ok: true, transfer: updated });
      }
    });

    req.pipe(writeStream);
    return;
  }

  const previewMatch = pathname.match(/^\/api\/transfers\/([a-f0-9-]+)\/preview$/i);
  if (req.method === 'GET' && previewMatch) {
    const id = previewMatch[1];
    const transfer = db.getTransferById(id);
    if (!transfer || transfer.kind !== 'file' || !transfer.stored_name || !SAFE_PREVIEW_MIMES.has(transfer.mime_type)) {
      return sendJson(res, 404, { error: 'Pratinjau tidak tersedia.' });
    }
    const filePath = path.join(UPLOADS_DIR, path.basename(transfer.stored_name));
    try {
      const stat = await fs.promises.stat(filePath);
      setSecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': transfer.mime_type,
        'Content-Length': stat.size,
        'Cache-Control': 'private, max-age=3600',
      });
      fs.createReadStream(filePath).pipe(res);
    } catch {
      return sendJson(res, 404, { error: 'File tidak ditemukan.' });
    }
    return;
  }

  const downloadMatch = pathname.match(/^\/api\/transfers\/([a-f0-9-]+)\/download$/i);
  if (req.method === 'GET' && downloadMatch) {
    const id = downloadMatch[1];
    const transfer = db.getTransferById(id);
    if (!transfer || transfer.kind !== 'file' || !transfer.stored_name) {
      return sendJson(res, 404, { error: 'File tidak ditemukan.' });
    }
    const filePath = path.join(UPLOADS_DIR, path.basename(transfer.stored_name));
    let stat;
    try {
      stat = await fs.promises.stat(filePath);
    } catch {
      return sendJson(res, 404, { error: 'File sudah dihapus dari penyimpanan.' });
    }
    const encodedName = encodeURIComponent(transfer.filename);
    const fallbackName = transfer.filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
    setSecurityHeaders(res);

    const rangeHeader = req.headers.range;
    if (rangeHeader && stat.size > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
      if (match) {
        const start = match[1] ? Number(match[1]) : 0;
        const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
        if (start <= end && start < stat.size) {
          res.writeHead(206, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': end - start + 1,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Disposition': `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
            'Cache-Control': 'no-store',
          });
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodedName}`,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  const deleteMatch = pathname.match(/^\/api\/transfers\/([a-f0-9-]+)$/i);
  if (req.method === 'DELETE' && deleteMatch) {
    const id = deleteMatch[1];
    const removed = db.deleteTransfer(id);
    if (!removed) {
      return sendJson(res, 404, { error: 'Riwayat tidak ditemukan.' });
    }
    removeUploadedFile(removed.stored_name);
    broadcastWs({ type: 'transfer:deleted', id });
    return sendJson(res, 200, { ok: true, id });
  }

  if (req.method === 'DELETE' && pathname === '/api/transfers') {
    const storedNames = db.clearAllTransfers();
    storedNames.forEach(removeUploadedFile);
    broadcastWs({ type: 'transfer:cleared' });
    return sendJson(res, 200, { ok: true, removedCount: storedNames.length });
  }

  return sendJson(res, 404, { error: 'Layanan tidak ditemukan.' });
}

function serveStatic(req, res, parsedUrl) {
  let relPath = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad Request');
  }
  const safePath = path.resolve(PUBLIC_DIR, `.${relPath}`);
  if (safePath !== PUBLIC_DIR && !safePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.stat(safePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404);
      return res.end('Not Found');
    }
    const ext = path.extname(safePath).toLowerCase();
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    fs.createReadStream(safePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (parsedUrl.pathname === '/health' || parsedUrl.pathname.startsWith('/api/')) {
    handleApi(req, res, parsedUrl).catch((err) => {
      logError('http.api_error', err, { path: parsedUrl.pathname });
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Terjadi gangguan pada server lokal.' });
      }
    });
    return;
  }
  serveStatic(req, res, parsedUrl);
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0;

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (parsedUrl.pathname !== '/ws') {
    socket.destroy();
    return;
  }
  if (!isSameOrigin(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  const auth = resolveAuth(req, parsedUrl);
  if (!auth.authorized) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  req.snabbyAuth = auth;
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws, req) => {
  const ip = getClientIp(req);
  const auth = req.snabbyAuth || { device: null };
  let currentDeviceId = null;
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    ws.isAlive = true;
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      sendWs(ws, { type: 'pong' });
      return;
    }

    if (msg.type === 'register') {
      let id = auth.device ? auth.device.id : String(msg.id || crypto.randomUUID()).slice(0, 64);
      const existing = peers.get(id);
      if (existing && existing.ws !== ws && existing.ws.readyState === 1 && existing.ip !== ip && !auth.device) {
        id = crypto.randomUUID();
      }
      const name = String(msg.name || auth.device?.name || 'Perangkat').trim().slice(0, 48) || 'Perangkat';
      const type = ['phone', 'tablet', 'desktop'].includes(msg.deviceType) ? msg.deviceType : 'desktop';
      currentDeviceId = id;
      peers.set(id, { id, name, type, ip, connectedAt: Date.now(), ws });
      sendWs(ws, { type: 'registered', self: { id, name, type, ip }, peers: getPublicPeers() });
      broadcastPeers();
      return;
    }

    if (msg.type === 'rename' && currentDeviceId && peers.has(currentDeviceId)) {
      const peer = peers.get(currentDeviceId);
      const newName = String(msg.name || '').trim().slice(0, 48);
      if (newName) {
        peer.name = newName;
        broadcastPeers();
      }
      return;
    }

    if (msg.type === 'transfer:respond' && currentDeviceId) {
      const { batchId, senderId, accepted, transferIds } = msg;
      const ids = Array.isArray(transferIds) ? transferIds : [];
      const nextStatus = accepted ? 'accepted' : 'rejected';
      const authorizedIds = [];
      for (const tid of ids) {
        const rec = db.getTransferById(tid);
        if (rec && rec.status === 'pending' && rec.receiver_id === currentDeviceId) {
          db.updateTransferStatus(tid, nextStatus);
          authorizedIds.push(tid);
        }
      }
      if (authorizedIds.length > 0) {
        const senderPeer = peers.get(senderId);
        if (senderPeer) {
          sendWs(senderPeer.ws, {
            type: 'transfer:response',
            batchId,
            accepted: Boolean(accepted),
            receiverId: currentDeviceId,
            transferIds: authorizedIds,
          });
        }
      }
      return;
    }
  });

  ws.on('close', () => {
    if (currentDeviceId && peers.get(currentDeviceId)?.ws === ws) {
      peers.delete(currentDeviceId);
      broadcastPeers();
    }
  });
});

setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) {
      client.terminate();
      continue;
    }
    client.isAlive = false;
    try {
      client.ping();
    } catch {}
  }
}, 25000).unref();

// UDP LAN Auto-Discovery Responder (Zero-QR Daily Connect for Android APK)
const udpSocket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
udpSocket.on('error', (err) => {
  logError('discovery.udp_error', err);
});
udpSocket.on('message', (msg, rinfo) => {
  const text = msg.toString('utf8').trim();
  if (text !== 'SNABBY_DISCOVER_V2' && text !== 'SNABBY_DISCOVER') return;
  const addresses = getNetworkAddresses();
  const reply = Buffer.from(
    JSON.stringify({
      service: 'snabby',
      version: APP_VERSION,
      serverId: SERVER_ID,
      hostname: HOSTNAME,
      port: PORT,
      primaryUrl: addresses[0].url,
      hostnameUrl: getHostnameUrl(),
      tailscaleUrl: getTailscaleUrl(addresses),
      addresses: addresses.map((a) => a.url),
    })
  );
  udpSocket.send(reply, rinfo.port, rinfo.address, () => {});
});
udpSocket.bind(DISCOVERY_PORT, '0.0.0.0', () => {
  try {
    udpSocket.setBroadcast(true);
  } catch {}
  logInfo('discovery.udp_listening', { port: DISCOVERY_PORT });
});

server.listen(PORT, HOST, () => {
  const addresses = getNetworkAddresses();
  logInfo('server.started', { version: APP_VERSION, host: HOST, port: PORT, primaryUrl: addresses[0].url });
});
