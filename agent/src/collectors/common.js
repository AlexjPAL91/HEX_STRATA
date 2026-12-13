// Helpers every collector shares: rates from counters, load sampling, and the shapes the pages expect.
export const WAIT_CLASSES = ['CPU', 'IO', 'Lock', 'LWLock', 'IPC', 'Client', 'Other'];
// Hex marks its own statements so collectors can leave them out of top queries and sessions
export const TAG = '/* hex-monitor */';

/** Rate per second of a counter since the last check; null on the first check or after a reset. */
export function rate(cur, prev, secs) {
  if (cur === null || cur === undefined || prev === null || prev === undefined || !secs) return null;
  const d = Number(cur) - Number(prev);
  return d < 0 ? null : d / secs;
}
export const delta = (cur, prev) => (cur === null || cur === undefined || prev === null || prev === undefined ? null : Math.max(0, Number(cur) - Number(prev)));
export const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
export const clip = (s, n = 2000) => (s && String(s).length > n ? String(s).slice(0, n) + '…' : s ?? null);

/**
 * Database load: sample the busy sessions a few times. `once()` returns [{ qid, query, user, app, wait (a wait class), event }].
 * Returns { samples, load, waits, top, sampleMs } in the shape the load chart and history keep.
 */
export async function sampleLoad(once, samples = Number(process.env.HEX_ASH_SAMPLES || 5), spacing = Number(process.env.HEX_ASH_SPACING_MS || 1000)) {
  const t0 = Date.now();
  const waits = Object.fromEntries(WAIT_CLASSES.map((w) => [w, 0]));
  const items = new Map();
  for (let i = 0; i < samples; i++) {
    if (i) await new Promise((r) => setTimeout(r, spacing));
    for (const r of await once()) {
      const w = WAIT_CLASSES.includes(r.wait) ? r.wait : 'Other';
      waits[w]++;
      const k = `${r.qid || r.query}|${r.user}|${w}`;
      const it = items.get(k) || { qid: r.qid || null, query: clip(r.query, 400), user: r.user, app: r.app, wait: w, event: r.event || w, n: 0 };
      it.n++;
      items.set(k, it);
    }
  }
  for (const w of WAIT_CLASSES) waits[w] /= samples;
  const load = WAIT_CLASSES.reduce((n, w) => n + waits[w], 0);
  const top = [...items.values()].map((it) => ({ ...it, aas: it.n / samples, n: undefined })).sort((a, b) => b.aas - a.aas).slice(0, 25);
  return { ash: { samples, load, waits, top }, sampleMs: Date.now() - t0 };
}

/**
 * Top statements from cumulative per-statement counters: [{ id, query, calls, totalMs, rows }] now and the previous map.
 * Returns the queries snapshot, the deltas for query history, and the map to keep for next time.
 */
export function statements(rows, prev, now) {
  const before = prev?.statements || {};
  const since = prev?.at ? (now - prev.at) / 1000 : null;
  const map = Object.fromEntries(rows.map((s) => [s.id, [Number(s.calls), Number(s.totalMs), Number(s.rows || 0)]]));
  const deltas = rows.map((x) => { const b = before[x.id]; return b && Number(x.calls) > b[0] ? { id: x.id, query: x.query, calls: Number(x.calls) - b[0], ms: Math.max(0, Number(x.totalMs) - b[1]), rows: Math.max(0, Number(x.rows || 0) - b[2]) } : null; })
    .filter(Boolean).sort((a, b) => b.ms - a.ms).slice(0, 200);
  const items = rows.map((s) => {
    const b = before[s.id], calls = Number(s.calls), ms = Number(s.totalMs);
    const d = b && calls >= b[0] ? { calls: calls - b[0], ms: ms - b[1], rows: Number(s.rows || 0) - b[2] } : null;
    return { id: s.id, query: clip(s.query, 4000), calls, totalMs: ms, meanMs: calls ? ms / calls : 0, rows: Number(s.rows || 0), hitPct: s.hitPct ?? null, recent: d && d.calls ? { calls: d.calls, ms: d.ms, meanMs: d.ms / d.calls, rows: d.rows } : null };
  }).sort((a, b) => (b.recent?.ms || 0) - (a.recent?.ms || 0) || b.totalMs - a.totalMs).slice(0, 50);
  return { queries: { available: true, reason: null, window: since, items }, deltas, map };
}

/** Blocking chains from sessions that name who blocks them: the shape of the Sessions and locks tab. */
export function locksFrom(sessions) {
  const blocked = sessions.filter((s) => s.blockedBy?.length);
  const ids = new Set(blocked.flatMap((s) => s.blockedBy));
  return {
    blocked: blocked.map((s) => ({ pid: s.pid, serial: s.serial, user: s.user, app: s.app, waitingSec: s.querySec ?? s.stateSec, wait: s.wait, blockedBy: s.blockedBy, query: clip(s.query, 600) })),
    blockers: sessions.filter((s) => ids.has(s.pid)).map((s) => ({ pid: s.pid, serial: s.serial, user: s.user, app: s.app, state: s.state, xactSec: s.xactSec, query: clip(s.query, 600),
      blocking: blocked.filter((b) => b.blockedBy.includes(s.pid)).length, root: !(s.blockedBy && s.blockedBy.length) })),
  };
}

/** A synthetic index definition in the form the index advisor reads columns from. */
export const indexDef = (name, schema, table, cols, unique = false) => `CREATE ${unique ? 'UNIQUE ' : ''}INDEX ${name} ON ${schema}.${table} USING btree (${cols.join(', ')})`;

/** Wrap a query so a missing view or permission yields a fallback instead of failing the whole check. */
export const soft = async (p, fallback) => { try { return await p; } catch (e) { if (process.env.HEX_DEBUG_SOFT) console.error("soft:", e); return fallback; } };
