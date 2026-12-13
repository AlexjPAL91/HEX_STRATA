// Running a synthetic check: one read-only statement with the monitoring login, judged against what it should return.
// Hex and the agent both use this file; it is the same in both. (Hex checks the statement is read-only when it's saved.)
/** Run one check with a connection the collector opened. Returns { ok, ms, value, error }. */
export async function runCheck(engine, c, check) {
  const t0 = Date.now();
  let rows;
  if (engine === 'postgres') {
    await c.query('BEGIN TRANSACTION READ ONLY');
    try { await c.query("SET LOCAL statement_timeout = '20s'"); rows = (await c.query(check.sql)).rows; } finally { await c.query('ROLLBACK').catch(() => {}); }
  } else if (engine === 'mysql') {
    await c.query('START TRANSACTION READ ONLY');
    try { rows = await c.query(check.sql); } finally { await c.query('ROLLBACK').catch(() => {}); }
  } else if (engine === 'mongodb') {
    const j = JSON.parse(check.sql), cmd = Object.keys(j)[0];
    const r = cmd === 'ping' ? await c.admin.command({ ping: 1 }) : cmd === 'countDocuments' ? { n: await c.db.collection(j.countDocuments).countDocuments(j.filter || {}) } : await c.db.command(j);
    rows = cmd === 'find' ? r.cursor?.firstBatch || [] : [r.n !== undefined ? { n: r.n } : r];
  } else rows = await c.query(check.sql);
  const ms = Date.now() - t0;
  return judge(check, rows, ms);
}
export function judge(check, rows, ms) {
  const e = check.expect || {};
  const first = rows?.[0] ? Object.values(rows[0])[0] : null;
  const value = first === null || first === undefined ? null : first instanceof Date ? first.toISOString() : String(first).slice(0, 200);
  if (e.minRows !== undefined && e.minRows !== null && (rows?.length || 0) < e.minRows) return { ok: false, ms, value, error: `Returned ${rows?.length || 0} rows; expected at least ${e.minRows}.` };
  if (e.equals !== undefined && e.equals !== null && e.equals !== '' && String(value) !== String(e.equals)) return { ok: false, ms, value, error: `Returned ${value}; expected ${e.equals}.` };
  if (e.maxMs && ms > e.maxMs) return { ok: false, ms, value, error: `Took ${ms} ms; the limit is ${e.maxMs} ms.` };
  return { ok: true, ms, value, error: null };
}

