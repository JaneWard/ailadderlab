// Settings come from .env, overridden by what you save on the /setup page (data/settings.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const dir = process.env.DATA_DIR || './data';
fs.mkdirSync(dir, { recursive: true });
const FILE = path.join(dir, 'settings.json');
const CODE_FILE = path.join(dir, 'setup-code.json');

let saved = {};
try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {}

const DEFAULTS = {
  APP_NAME: 'AI Ladder Lab',
  DAILY_LIMIT: '20',
  REFUND_DAYS: '14',
  POLICIES_UPDATED: '16 December 2026',
  AI_PROVIDER: 'anthropic',
  PRICE_CURRENCY: 'aud',
};

export function cfg(key) {
  const v = saved[key] ?? process.env[key] ?? DEFAULTS[key];
  return v === undefined || v === null ? '' : String(v);
}

export function saveSettings(patch) {
  saved = { ...saved, ...patch };
  for (const k of Object.keys(saved)) if (saved[k] === null) delete saved[k];
  fs.writeFileSync(FILE, JSON.stringify(saved, null, 2), { mode: 0o600 });
}

export const baseUrl = () => (cfg('BASE_URL') || `http://localhost:${cfg('PORT') || 3000}`).replace(/\/$/, '');

// ----- one-time setup code (made from the server console) -----
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function newSetupCode() {
  const b = crypto.randomBytes(8);
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHA[b[i] % ALPHA.length];
  fs.writeFileSync(CODE_FILE, JSON.stringify({ code, expires: Date.now() + 3 * 60 * 60 * 1000, fails: 0 }), { mode: 0o600 });
  return code;
}

export function checkSetupCode(input) {
  let c;
  try { c = JSON.parse(fs.readFileSync(CODE_FILE, 'utf8')); } catch { return 'No setup code yet. Make one in the server console.'; }
  if (Date.now() > c.expires) return 'This setup code has expired. Make a new one in the server console.';
  if (c.fails >= 10) return 'Too many wrong tries. Make a new code in the server console.';
  const a = Buffer.from(String(input || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const b = Buffer.from(c.code);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    c.fails++;
    fs.writeFileSync(CODE_FILE, JSON.stringify(c), { mode: 0o600 });
    return 'That setup code is not right.';
  }
  return null;
}
