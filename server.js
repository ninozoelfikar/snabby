const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const db = require('./db');

const PORT = Number(process.env.PORT || 4888);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES || 2 * 1024 * 1024 * 1024); // 2 GB default
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const PIN_MAX_ATTEMPTS = 5;
const PIN_WINDOW_MS = 15 * 60 * 1000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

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

const activeSessions = new Map(); // token -> expiresAt
const pinFailures = new Map(); // ip -> [timestamps]
const peers = new Map(); // deviceId -> { id, name, type, ip, connectedAt, ws }

setInterval(() => {
  const now = Date.now();
  for (const [token, exp] of activeSessions.entries()) {
    if (exp <= now) activeSessions.delete(token);
  }
  for (const [ip, list] of pinFailures.entries()) {
    const fresh = list.filter((ts) => now - ts < PIN_WINDOW_MS);
    if (fresh.length === 0) pinFailures.delete(ip);
    else pinFailures.set(ip, fresh);
  }
}, 5 * 60 * 1000).unref();

function parseCookies(cookieHeader = '') {
  const out = {};
  cookieHeader.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function isAuthorized(req) {
  if (!db.isPinEnabled()) return true;
  const cookies = parseCookies(req.headers.cookie || '');
  const token = cookies.snabby_session;
  if (!token) return false;
  const exp = activeSessions.get(token);
  if (!exp || exp <= Date.now()) {
    activeSessions.delete(token);
    return false;
  }
  return true;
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

function buildSessionCookie(req, token) {
  const securePart = isSecureRequest(req) ? '; Secure' : '';
  return `snabby_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400${securePart}`;
}

function hasJsonContentType(req) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  return ct.includes('application/json');
}

function checkPinRateLimit(ip) {
  const now = Date.now();
  const list = (pinFailures.get(ip) || []).filter((ts) => now - ts < PIN_WINDOW_MS);
  pinFailures.set(ip, list);
  if (list.length >= PIN_MAX_ATTEMPTS) {
    const retryAfterSec = Math.ceil((PIN_WINDOW_MS - (now - list[0])) / 1000);
    return { blocked: true, retryAfterSec };
  }
  return { blocked: false, retryAfterSec: 0 };
}

function recordPinFailure(ip) {
  const now = Date.now();
  const list = (pinFailures.get(ip) || []).filter((ts) => now - ts < PIN_WINDOW_MS);
  list.push(now);
  pinFailures.set(ip, list);
}

function clearPinFailures(ip) {
  pinFailures.delete(ip);
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'"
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

function getClientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) {
    return String(req.headers['x-forwarded-for']).split(',')[0].trim().replace(/^::ffff:/, '');
  }
  const raw = req.socket?.remoteAddress || '';
  return raw.replace(/^::ffff:/, '');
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
      else if (/^(docker|br-|virbr|veth|tailscale|tun|zt)/i.test(iface)) priority = 5;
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

  if ((req.method === 'POST' || req.method === 'DELETE') && !isSameOrigin(req)) {
    return sendJson(res, 403, { error: 'Permintaan lintas origin ditolak.' });
  }

  if (req.method === 'GET' && pathname === '/api/auth/status') {
    return sendJson(res, 200, {
      pinEnabled: db.isPinEnabled(),
      authorized: isAuthorized(req),
    });
  }

  if (req.method === 'POST' && pathname === '/api/auth/verify') {
    if (!hasJsonContentType(req)) {
      return sendJson(res, 415, { error: 'Format permintaan harus JSON.' });
    }
    const ip = getClientIp(req);
    const rl = checkPinRateLimit(ip);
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
        recordPinFailure(ip);
        return sendJson(res, 401, { error: 'PIN salah. Periksa kembali 4 digit PIN ruangan.' });
      }
      clearPinFailures(ip);
      const token = crypto.randomBytes(24).toString('hex');
      activeSessions.set(token, Date.now() + SESSION_TTL_MS);
      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', buildSessionCookie(req, token));
      return sendJson(res, 200, { ok: true });
    } catch {
      return sendJson(res, 400, { error: 'Permintaan tidak valid.' });
    }
  }

  if (!isAuthorized(req)) {
    return sendJson(res, 401, { error: 'Akses terkunci. Masukkan PIN ruangan terlebih dahulu.' });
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
      port: PORT,
      primaryUrl: primary.url,
      primaryIp: primary.address,
      addresses,
      qrSvg,
      pinEnabled: db.isPinEnabled(),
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
        activeSessions.clear();
        broadcastWs({ type: 'security:pin-changed', pinEnabled: false });
        return sendJson(res, 200, { ok: true, pinEnabled: false });
      }
      const pin = String(body.pin || '').trim();
      if (!/^\d{4}$/.test(pin)) {
        return sendJson(res, 400, { error: 'PIN harus terdiri dari tepat 4 angka.' });
      }
      db.setRoomPin(pin);
      const token = crypto.randomBytes(24).toString('hex');
      activeSessions.clear();
      activeSessions.set(token, Date.now() + SESSION_TTL_MS);
      setSecurityHeaders(res);
      res.setHeader('Set-Cookie', buildSessionCookie(req, token));
      broadcastWs({ type: 'security:pin-changed', pinEnabled: true });
      return sendJson(res, 200, { ok: true, pinEnabled: true });
    } catch {
      return sendJson(res, 400, { error: 'Gagal menyimpan PIN.' });
    }
  }

  if (req.method === 'GET' && pathname === '/api/transfers') {
    const items = db.listTransfers(200);
    return sendJson(res, 200, { transfers: items });
  }

  if (req.method === 'POST' && pathname === '/api/transfers/init') {
    if (!hasJsonContentType(req)) {
      return sendJson(res, 415, { error: 'Format permintaan harus JSON.' });
    }
    try {
      const body = await readJsonBody(req);
      const batchId = crypto.randomUUID();
      const senderId = String(body.senderId || 'unknown').slice(0, 64);
      const senderName = String(body.senderName || 'Perangkat').slice(0, 60);
      const receiverId = String(body.receiverId || 'broadcast').slice(0, 64);
      const receiverName = String(body.receiverName || 'Semua Perangkat').slice(0, 60);

      if (body.kind === 'text') {
        const textContent = String(body.text || '').trim();
        if (!textContent) {
          return sendJson(res, 400, { error: 'Isi teks tidak boleh kosong.' });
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

  const uploadMatch = pathname.match(/^\/api\/transfers\/([a-f0-9-]+)\/upload$/i);
  if (req.method === 'POST' && uploadMatch) {
    const id = uploadMatch[1];
    const transfer = db.getTransferById(id);
    if (!transfer || transfer.kind !== 'file') {
      return sendJson(res, 404, { error: 'Data transfer tidak ditemukan.' });
    }
    if (transfer.status !== 'accepted') {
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
    let abortedForLimit = false;
    const startedAt = Date.now();
    let lastEmit = 0;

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
        abortedForLimit = true;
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
      writeStream.destroy();
      removeUploadedFile(transfer.stored_name);
      if (!abortedForLimit) db.updateTransferStatus(id, 'cancelled');
    });

    writeStream.on('error', () => {
      removeUploadedFile(transfer.stored_name);
      db.updateTransferStatus(id, 'failed');
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Gagal menyimpan file di server lokal.' });
      }
    });

    writeStream.on('finish', () => {
      if (abortedForLimit) return;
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

  const downloadMatch = pathname.match(/^\/api\/transfers\/([a-f0-9-]+)\/download$/i);
  if (req.method === 'GET' && downloadMatch) {
    const id = downloadMatch[1];
    const transfer = db.getTransferById(id);
    if (!transfer || transfer.kind !== 'file' || !transfer.stored_name) {
      return sendJson(res, 404, { error: 'File tidak ditemukan.' });
    }
    const filePath = path.join(UPLOADS_DIR, path.basename(transfer.stored_name));
    if (!fs.existsSync(filePath)) {
      return sendJson(res, 404, { error: 'File sudah dihapus dari penyimpanan.' });
    }
    const stat = fs.statSync(filePath);
    const encodedName = encodeURIComponent(transfer.filename);
    const fallbackName = transfer.filename.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': stat.size,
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
  if (parsedUrl.pathname.startsWith('/api/')) {
    handleApi(req, res, parsedUrl).catch(() => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Terjadi gangguan pada server lokal.' });
      }
    });
    return;
  }
  serveStatic(req, res, parsedUrl);
});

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
  if (!isAuthorized(req)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit('connection', ws, req);
  });
});

wss.on('connection', (ws, req) => {
  const ip = getClientIp(req);
  let currentDeviceId = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString('utf8'));
    } catch {
      return;
    }

    if (msg.type === 'register') {
      let id = String(msg.id || crypto.randomUUID()).slice(0, 64);
      const existing = peers.get(id);
      if (existing && existing.ws !== ws && existing.ws.readyState === 1 && existing.ip !== ip) {
        id = crypto.randomUUID();
      }
      const name = String(msg.name || 'Perangkat').trim().slice(0, 48) || 'Perangkat';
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

server.listen(PORT, HOST, () => {
  const addrs = getNetworkAddresses();
  console.log(`Snabby aktif di http://${addrs[0].address}:${PORT} (lokal: http://127.0.0.1:${PORT})`);
});
