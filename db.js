const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'snabby.db');

let db;
try {
  const { DatabaseSync } = require('node:sqlite');
  db = new DatabaseSync(DB_PATH);
} catch {
  const BetterSqlite3 = require('better-sqlite3');
  db = new BetterSqlite3(DB_PATH);
}

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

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

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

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
  listTransfers: db.prepare(`SELECT * FROM transfers ORDER BY created_at DESC LIMIT ?`),
  deleteTransfer: db.prepare(`DELETE FROM transfers WHERE id = ?`),
  clearTransfers: db.prepare(`DELETE FROM transfers`),
  getAllStoredNames: db.prepare(`SELECT stored_name FROM transfers WHERE stored_name IS NOT NULL`),
  getSetting: db.prepare(`SELECT value FROM settings WHERE key = ?`),
  setSetting: db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`),
  deleteSetting: db.prepare(`DELETE FROM settings WHERE key = ?`),
};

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

function listTransfers(limit = 200) {
  return stmts.listTransfers.all(limit);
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

module.exports = {
  createTransfer,
  updateTransferStatus,
  getTransferById,
  listTransfers,
  deleteTransfer,
  clearAllTransfers,
  getSetting,
  setSetting,
  isPinEnabled,
  setRoomPin,
  verifyRoomPin,
};
