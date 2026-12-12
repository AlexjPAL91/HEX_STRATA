import { q } from '../db.js';

/** Write one entry to the audit log. Never throws: logging must not break the action it records. */
export async function logActivity(req, app, action, record = '', details = {}, client) {
  try {
    const run = client ? client.q : q;
    await run('INSERT INTO activity (user_id, app, action, record, details, ip) VALUES ($1, $2, $3, $4, $5, $6)',
      [req?.user?.id || null, app, action, String(record || ''), details, req?.ip || null]);
  } catch (e) {
    req?.log?.error?.({ err: e }, 'activity log write failed');
  }
}
