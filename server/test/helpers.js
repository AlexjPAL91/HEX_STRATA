// Tests run against a real PostgreSQL database named by TEST_DATABASE_URL (it is emptied first).
import pg from 'pg';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres@localhost/strata_test?host=/tmp';
process.env.SCHEDULER_ENABLED = 'false';
// sample database load quickly in tests (the real default is 5 samples a second apart)
process.env.HEX_ASH_SAMPLES ||= '3';
process.env.HEX_ASH_SPACING_MS ||= '30';
process.env.STORAGE_DIR = '/tmp/strata-test-storage';
process.env.SMTP_HOST = '';

export async function freshDb() {
  const url = new URL(process.env.DATABASE_URL);
  const name = url.pathname.slice(1);
  url.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
}

export async function setup() {
  await freshDb();
  const { migrate } = await import('../src/migrate.js');
  await migrate(() => {});
  const { tx } = await import('../src/db.js');
  const { MODULES } = await import('../src/modules/registry.js');
  const { hashPassword } = await import('../src/core/auth.js');
  const ctx = { passwordHash: await hashPassword('Hex-demo-2026!'), users: {} };
  await tx(async (c) => { for (const m of MODULES) if (m.seed) await m.seed(c, ctx); });
  const { buildApp } = await import('../src/app.js');
  const app = await buildApp({ logger: false });
  return { app, users: ctx.users };
}

/** A signed-in client: call(method, url, body) → { status, json, headers, raw } */
export async function signIn(app, email, password = 'Hex-demo-2026!') {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  if (r.statusCode !== 200) throw new Error('login failed for ' + email + ': ' + r.body);
  const cookie = r.headers['set-cookie'].split(';')[0];
  const call = async (method, url, body, extra = {}) => {
    const res = await app.inject({ method, url, payload: body, headers: { cookie, 'x-hex-csrf': '1', ...(extra.headers || {}) }, ...(extra.payloadRaw ? { payload: extra.payloadRaw } : {}) });
    let json = null; try { json = res.json(); } catch { /* not json */ }
    return { status: res.statusCode, json, headers: res.headers, raw: res.rawPayload };
  };
  return { call, cookie };
}

/** Build a multipart body for one file. */
export function multipart(filename, content, mime = 'application/octet-stream', fields = {}) {
  const boundary = '----axis' + Math.random().toString(16).slice(2);
  const pre = Object.entries(fields).map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`).join('');
  const head = Buffer.from(`${pre}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return { body: Buffer.concat([head, Buffer.isBuffer(content) ? content : Buffer.from(content), tail]), type: `multipart/form-data; boundary=${boundary}` };
}
