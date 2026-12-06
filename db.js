const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
try {
  fs.chmodSync(DATA_DIR, 0o700);
} catch {}

const DB_PATH = path.join(DATA_DIR, 'snabby.db');

let db;
try {
  const { DatabaseSync } = require('node:sqlite');
  db = new DatabaseSync(DB_PATH);
} catch {
  const BetterSqlite3 = require('better-sqlite3');
  db = new BetterSqlite3(DB_PATH);
}

try {
  if (fs.existsSync(DB_PATH)) fs.chmodSync(DB_PATH, 0o600);
} catch {}

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS transfers (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('file', 'text')),
    filename TEXT NOT NULL,
    stored_name TEXT,
    mime_type TEXT DEFAULT 'application/octet-stream',
    size_bytes INTEGER DEFAULT 0,
    text_content TEXT,
    sender_id TEXT NOT NULL,
    sender_name TEXT NOT NULL,
    receiver_id TEXT NOT NULL,
    receiver_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    completed_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_transfers_created_at ON transfers(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_transfers_batch_id ON transfers(batch_id);
  CREATE INDEX IF NOT EXISTS idx_transfers_kind_created ON transfers(kind, created_at DESC);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS trusted_devices (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    device_type TEXT NOT NULL DEFAULT 'phone',
    token_hash TEXT NOT NULL UNIQUE,
    last_ip TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_trusted_token_hash ON trusted_devices(token_hash);

  CREATE TABLE IF NOT EXISTS pairing_tokens (
    code TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
`);

try {
  fs.chmodSync(DB_PATH, 0o600);
} catch {}

const stmts = {
  insertTransfer: db.prepare(`
    INSERT INTO transfers (
      id, batch_id, kind, filename, stored_name, mime_type, size_bytes,
      text_content, sender_id, sender_name, receiver_id, receiver_name,
      status, created_at, completed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  updateTransferStatus: db.prepare(`
    UPDATE transfers
    SET status = ?, completed_at = COALESCE(?, completed_at), size_bytes = COALESCE(?, size_bytes)
    WHERE id = ?
  `),
  getTransferById: db.prepare(`SELECT * FROM transfers WHERE id = ?`),
  listTransfers: db.prepare(`SELECT * FROM transfers ORDER BY created_at DESC LIMIT ? OFFSET ?`),
  listTransfersByKind: db.prepare(`SELECT * FROM transfers WHERE kind = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`),
  countTransfers: db.prepare(`SELECT COUNT(*) AS total FROM transfers`),
  countTransfersByKind: db.prepare(`SELECT COUNT(*) AS total FROM transfers WHERE kind = ?`),
  deleteTransfer: db.prepare(`DELETE FROM transfers WHERE id = ?`),
  clearTransfers: db.prepare(`DELETE FROM transfers`),
  getAllStoredNames: db.prepare(`SELECT stored_name FROM transfers WHERE stored_name IS NOT NULL`),
  recoverUploading: db.prepare(`UPDATE transfers SET status = 'failed' WHERE status = 'uploading'`),
  findExpiredTransfers: db.prepare(`
    SELECT id, stored_name FROM transfers
    WHERE created_at < ? AND status IN ('completed', 'failed', 'cancelled', 'rejected')
  `),
  deleteExpiredTransfers: db.prepare(`
    DELETE FROM transfers
    WHERE created_at < ? AND status IN ('completed', 'failed', 'cancelled', 'rejected')
  `),
  getSetting: db.prepare(`SELECT value FROM settings WHERE key = ?`),
  setSetting: db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`),
  deleteSetting: db.prepare(`DELETE FROM settings WHERE key = ?`),

  // Pairing & Trusted Devices
  insertPairingToken: db.prepare(`INSERT INTO pairing_tokens (code, created_at, expires_at, used_at) VALUES (?, ?, ?, NULL)`),
  getPairingToken: db.prepare(`SELECT * FROM pairing_tokens WHERE code = ?`),
  markPairingUsed: db.prepare(`UPDATE pairing_tokens SET used_at = ? WHERE code = ?`),
  prunePairingTokens: db.prepare(`DELETE FROM pairing_tokens WHERE expires_at < ? OR used_at IS NOT NULL`),
  upsertTrustedDevice: db.prepare(`
    INSERT INTO trusted_devices (id, name, device_type, token_hash, last_ip, created_at, last_seen_at, revoked)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      device_type = excluded.device_type,
      token_hash = excluded.token_hash,
      last_ip = excluded.last_ip,
      last_seen_at = excluded.last_seen_at,
      revoked = 0
  `),
  getTrustedByHash: db.prepare(`SELECT id, name, device_type, last_ip, created_at, last_seen_at FROM trusted_devices WHERE token_hash = ? AND revoked = 0`),
  touchTrustedDevice: db.prepare(`UPDATE trusted_devices SET last_seen_at = ?, last_ip = COALESCE(?, last_ip) WHERE id = ?`),
  listTrustedDevices: db.prepare(`SELECT id, name, device_type, last_ip, created_at, last_seen_at FROM trusted_devices WHERE revoked = 0 ORDER BY last_seen_at DESC`),
  revokeTrustedDevice: db.prepare(`UPDATE trusted_devices SET revoked = 1 WHERE id = ? AND revoked = 0`),

  // Persistent PIN Sessions
  insertSession: db.prepare(`INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)`),
  getSession: db.prepare(`SELECT token_hash, expires_at FROM sessions WHERE token_hash = ?`),
  deleteSession: db.prepare(`DELETE FROM sessions WHERE token_hash = ?`),
  clearSessions: db.prepare(`DELETE FROM sessions`),
  pruneSessions: db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`),
  pingDb: db.prepare(`SELECT 1 AS ok`),
};

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

function createTransfer(record) {
  stmts.insertTransfer.run(
    record.id,
    record.batch_id,
    record.kind,
    record.filename,
    record.stored_name || null,
    record.mime_type || 'application/octet-stream',
    record.size_bytes || 0,
    record.text_content || null,
    record.sender_id,
    record.sender_name,
    record.receiver_id,
    record.receiver_name,
    record.status || 'pending',
    record.created_at || Date.now(),
    record.completed_at || null
  );
  return getTransferById(record.id);
}

function updateTransferStatus(id, status, completedAt = null, sizeBytes = null) {
  stmts.updateTransferStatus.run(status, completedAt, sizeBytes, id);
  return getTransferById(id);
}

function getTransferById(id) {
  return stmts.getTransferById.get(id) || null;
}

function listTransfers(limit = 200, offset = 0, kind = 'all') {
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  const safeOffset = Math.max(0, Number(offset) || 0);
  if (kind === 'file' || kind === 'text') {
    const rows = stmts.listTransfersByKind.all(kind, safeLimit, safeOffset);
    const total = Number(stmts.countTransfersByKind.get(kind)?.total || 0);
    return { transfers: rows, total, hasMore: safeOffset + rows.length < total };
  }
  const rows = stmts.listTransfers.all(safeLimit, safeOffset);
  const total = Number(stmts.countTransfers.get()?.total || 0);
  return { transfers: rows, total, hasMore: safeOffset + rows.length < total };
}

function deleteTransfer(id) {
  const existing = getTransferById(id);
  if (!existing) return null;
  stmts.deleteTransfer.run(id);
  return existing;
}

function clearAllTransfers() {
  const rows = stmts.getAllStoredNames.all();
  stmts.clearTransfers.run();
  return rows.map((r) => r.stored_name).filter(Boolean);
}

function recoverInterruptedTransfers() {
  const res = stmts.recoverUploading.run();
  return Number(res?.changes || 0);
}

function cleanupExpiredTransfers(retentionDays) {
  const days = Number(retentionDays);
  if (!Number.isFinite(days) || days <= 0) return [];
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  const rows = stmts.findExpiredTransfers.all(cutoff);
  if (rows.length === 0) return [];
  stmts.deleteExpiredTransfers.run(cutoff);
  return rows.map((r) => r.stored_name).filter(Boolean);
}

function getSetting(key, fallback = null) {
  const row = stmts.getSetting.get(key);
  return row ? row.value : fallback;
}

function setSetting(key, value) {
  stmts.setSetting.run(key, String(value));
}

function deleteSetting(key) {
  stmts.deleteSetting.run(key);
}

function getOrCreateServerId() {
  let id = getSetting('server_id');
  if (!id) {
    id = crypto.randomUUID();
    setSetting('server_id', id);
  }
  return id;
}

function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPinHash(pin, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(String(pin), salt, 32);
  const keyBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

function isPinEnabled() {
  return Boolean(getSetting('room_pin_hash'));
}

function setRoomPin(pin) {
  if (!pin) {
    deleteSetting('room_pin_hash');
    return;
  }
  setSetting('room_pin_hash', hashPin(pin));
}

function verifyRoomPin(pin) {
  const stored = getSetting('room_pin_hash');
  if (!stored) return true;
  return verifyPinHash(pin, stored);
}

function isRequireTrustedEnabled() {
  return getSetting('require_trusted_device', '0') === '1';
}

function setRequireTrusted(enabled) {
  setSetting('require_trusted_device', enabled ? '1' : '0');
}

function getRetentionDays() {
  const raw = Number(getSetting('retention_days', '14'));
  return Number.isFinite(raw) && raw >= 0 ? Math.min(365, Math.floor(raw)) : 14;
}

function setRetentionDays(days) {
  const safe = Math.min(365, Math.max(0, Math.floor(Number(days) || 0)));
  setSetting('retention_days', String(safe));
  return safe;
}

function createPairingToken(ttlMs = 5 * 60 * 1000) {
  const now = Date.now();
  stmts.prunePairingTokens.run(now);
  const code = crypto.randomBytes(24).toString('hex');
  const expiresAt = now + ttlMs;
  stmts.insertPairingToken.run(code, now, expiresAt);
  return { code, createdAt: now, expiresAt };
}

function claimPairingToken(code, { deviceId, name, deviceType, ip }) {
  const now = Date.now();
  const row = stmts.getPairingToken.get(String(code || '').trim());
  if (!row || row.used_at || row.expires_at <= now) {
    return null;
  }
  const cleanId = String(deviceId || crypto.randomUUID()).trim().slice(0, 64) || crypto.randomUUID();
  const cleanName = String(name || 'Perangkat').trim().slice(0, 48) || 'Perangkat';
  const cleanType = ['phone', 'tablet', 'desktop'].includes(deviceType) ? deviceType : 'phone';
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = sha256Hex(rawToken);

  db.exec('BEGIN');
  try {
    const fresh = stmts.getPairingToken.get(row.code);
    if (!fresh || fresh.used_at || fresh.expires_at <= now) {
      db.exec('ROLLBACK');
      return null;
    }
    stmts.markPairingUsed.run(now, row.code);
    stmts.upsertTrustedDevice.run(cleanId, cleanName, cleanType, tokenHash, ip || null, now, now);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }

  return {
    deviceId: cleanId,
    name: cleanName,
    deviceType: cleanType,
    deviceToken: rawToken,
  };
}

function verifyDeviceToken(rawToken, ip = null) {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.length < 32) return null;
  const device = stmts.getTrustedByHash.get(sha256Hex(rawToken));
  if (!device) return null;
  stmts.touchTrustedDevice.run(Date.now(), ip || null, device.id);
  return device;
}

function listTrustedDevices() {
  return stmts.listTrustedDevices.all();
}

function revokeTrustedDevice(id) {
  const res = stmts.revokeTrustedDevice.run(String(id || ''));
  return Number(res?.changes || 0) > 0;
}

function createPinSession(ttlMs = 30 * 24 * 60 * 60 * 1000) {
  const now = Date.now();
  stmts.pruneSessions.run(now);
  const rawToken = crypto.randomBytes(24).toString('hex');
  stmts.insertSession.run(sha256Hex(rawToken), now, now + ttlMs);
  return rawToken;
}

function verifyPinSession(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return false;
  const hash = sha256Hex(rawToken);
  const row = stmts.getSession.get(hash);
  if (!row) return false;
  if (row.expires_at <= Date.now()) {
    stmts.deleteSession.run(hash);
    return false;
  }
  return true;
}

function clearAllPinSessions() {
  stmts.clearSessions.run();
}

function pruneExpiredAuth() {
  const now = Date.now();
  stmts.pruneSessions.run(now);
  stmts.prunePairingTokens.run(now);
}

function healthCheck() {
  const r = stmts.pingDb.get();
  return Boolean(r && r.ok === 1);
}

module.exports = {
  createTransfer,
  updateTransferStatus,
  getTransferById,
  listTransfers,
  deleteTransfer,
  clearAllTransfers,
  recoverInterruptedTransfers,
  cleanupExpiredTransfers,
  getSetting,
  setSetting,
  getOrCreateServerId,
  isPinEnabled,
  setRoomPin,
  verifyRoomPin,
  isRequireTrustedEnabled,
  setRequireTrusted,
  getRetentionDays,
  setRetentionDays,
  createPairingToken,
  claimPairingToken,
  verifyDeviceToken,
  listTrustedDevices,
  revokeTrustedDevice,
  createPinSession,
  verifyPinSession,
  clearAllPinSessions,
  pruneExpiredAuth,
  healthCheck,
};
