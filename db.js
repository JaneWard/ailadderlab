import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.DATA_DIR || './data';
fs.mkdirSync(dir, { recursive: true });
export const db = new Database(path.join(dir, 'ladderlab.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS licences (
  key TEXT PRIMARY KEY,
  email TEXT,
  stripe_customer TEXT,
  stripe_subscription TEXT,
  checkout_session TEXT UNIQUE,
  active INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS usage (
  key TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, day)
);
`);

// Keys look like LL-7F3K-9QXM-2HDA (no easily confused letters)
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newKey() {
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (let i = 0; i < 12; i++) s += ALPHA[bytes[i] % ALPHA.length];
  return `LL-${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`;
}

export function createLicence({ email = null, customer = null, subscription = null, session = null, note = null } = {}) {
  if (session) {
    const existing = db.prepare('SELECT * FROM licences WHERE checkout_session = ?').get(session);
    if (existing) return existing;
  }
  const key = newKey();
  db.prepare(`INSERT INTO licences (key, email, stripe_customer, stripe_subscription, checkout_session, note)
              VALUES (?, ?, ?, ?, ?, ?)`).run(key, email, customer, subscription, session, note);
  return db.prepare('SELECT * FROM licences WHERE key = ?').get(key);
}

export const getLicence = (key) => db.prepare('SELECT * FROM licences WHERE key = ?').get(String(key || '').trim().toUpperCase());
export const setActiveBySubscription = (sub, active) =>
  db.prepare('UPDATE licences SET active = ? WHERE stripe_subscription = ?').run(active ? 1 : 0, sub);
export const setActiveByKey = (key, active) =>
  db.prepare('UPDATE licences SET active = ? WHERE key = ?').run(active ? 1 : 0, key);

const today = () => new Date().toISOString().slice(0, 10);
export function usedToday(key) {
  const r = db.prepare('SELECT count FROM usage WHERE key = ? AND day = ?').get(key, today());
  return r ? r.count : 0;
}
export function addUse(key) {
  db.prepare(`INSERT INTO usage (key, day, count) VALUES (?, ?, 1)
              ON CONFLICT(key, day) DO UPDATE SET count = count + 1`).run(key, today());
}
