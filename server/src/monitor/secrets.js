// Passwords for monitored databases, encrypted at rest with AES-256-GCM.
// The key comes from MONITOR_KEY (32 bytes as 64 hex characters or base64). Without it, HEX makes a key
// and keeps it in app_settings so monitoring still works; Admin is told to set MONITOR_KEY, because a key
// kept in the same database protects much less.
import crypto from 'node:crypto';
import { one, q } from '../db.js';

let cached = null;

function parseKey(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  const b = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (b.length !== 32) throw new Error('MONITOR_KEY must be 32 bytes: 64 hex characters or 44 base64 characters.');
  return b;
}

/** { key, source: 'env' | 'database' } */
export async function monitorKey() {
  if (cached) return cached;
  const env = parseKey(process.env.MONITOR_KEY);
  if (env) return (cached = { key: env, source: 'env' });
  let row = await one("SELECT value FROM app_settings WHERE key = 'monitor_key'");
  if (!row) {
    const k = crypto.randomBytes(32).toString('base64');
    await q("INSERT INTO app_settings (key, value) VALUES ('monitor_key', $1) ON CONFLICT (key) DO NOTHING", [JSON.stringify({ k })]);
    row = await one("SELECT value FROM app_settings WHERE key = 'monitor_key'");
  }
  return (cached = { key: Buffer.from(row.value.k, 'base64'), source: 'database' });
}

export async function seal(text) {
  if (text === null || text === undefined || text === '') return null;
  const { key } = await monitorKey();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}

export async function open(sealed) {
  if (!sealed) return '';
  const { key } = await monitorKey();
  const [iv, tag, body] = sealed.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

/** For tests. */
export const forgetKey = () => { cached = null; };
