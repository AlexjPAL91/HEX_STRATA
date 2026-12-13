// The archive tier: before Hex removes logs and readings older than its retention period, it writes each whole day
// to cheap storage as one gzip file of JSON lines per kind. Archived logs can still be searched, a range of days at a
// time, and archived readings can be charted again.
//
// Storage: a folder (HEX_ARCHIVE_DIR, default hex-archive in STORAGE_DIR), or any S3-compatible bucket (HEX_ARCHIVE_S3_BUCKET with
// HEX_ARCHIVE_S3_ENDPOINT, HEX_ARCHIVE_S3_REGION, HEX_ARCHIVE_S3_KEY and HEX_ARCHIVE_S3_SECRET).
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { one, many, q } from '../db.js';
import { s3Store } from './cloud.js';
import { badRequest } from '../lib/errors.js';
import { parseQuery, matchLine } from './search.js';

const gzip = promisify(zlib.gzip), gunzip = promisify(zlib.gunzip);
const DAY = 86400e3;

export async function archiveSettings() {
  const v = (await one("SELECT value FROM app_settings WHERE key = 'archive'"))?.value || {};
  return { enabled: v.enabled !== false, keepDays: Number(v.keepDays || 2555) };
}

let override = null;
export const setArchiveStore = (s) => { override = s; };
export function store() {
  if (override) return override;
  if (process.env.HEX_ARCHIVE_S3_BUCKET) return s3Store({ endpoint: process.env.HEX_ARCHIVE_S3_ENDPOINT, bucket: process.env.HEX_ARCHIVE_S3_BUCKET, region: process.env.HEX_ARCHIVE_S3_REGION || 'us-east-1',
    accessKey: process.env.HEX_ARCHIVE_S3_KEY, secretKey: process.env.HEX_ARCHIVE_S3_SECRET });
  if ((process.env.STORAGE_DRIVER || (process.env.RENDER ? 'database' : 'disk')) === 'database') return {
    kind: 'database',
    async put(key, buf) { await q('INSERT INTO mon_archive_blobs (key, data) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET data = $2', [key, buf]); return `database:${key}`; },
    async get(key) { const r = await one('SELECT data FROM mon_archive_blobs WHERE key = $1', [key]); if (!r) throw new Error('That archive file is missing.'); return r.data; },
  };
  const dir = path.resolve(process.env.HEX_ARCHIVE_DIR || path.join(process.env.STORAGE_DIR || './storage', 'hex-archive'));
  return {
    kind: 'folder',
    async put(key, buf) { const f = path.join(dir, key); await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, buf); return f; },
    async get(key) { return fs.readFile(path.join(dir, key)); },
  };
}
const keyFor = (kind, day) => `${kind}/${day.slice(0, 4)}/${day.slice(5, 7)}/${day}.jsonl.gz`;
const dayStr = (d) => new Date(d).toISOString().slice(0, 10);

/** Write one UTC day of one kind to the archive. Returns its row count (0 and nothing written when the day is empty). */
export async function archiveDay(kind, day) {
  const from = new Date(`${day}T00:00:00Z`), to = new Date(from.getTime() + DAY);
  const rows = kind === 'logs'
    ? await many(`SELECT l.at, t.name AS db, l.target_id, l.level, l.message, l.detail, l.user_name, l.app, l.duration_ms FROM mon_logs l JOIN mon_targets t ON t.id = l.target_id WHERE l.at >= $1 AND l.at < $2 ORDER BY l.at`, [from, to])
    : await many(`SELECT p.target_id, t.name AS db, p.metric, p.at, p.value FROM mon_points p JOIN mon_targets t ON t.id = p.target_id WHERE p.at >= $1 AND p.at < $2 ORDER BY p.target_id, p.metric, p.at`, [from, to]);
  if (!rows.length) return 0;
  const buf = await gzip(Buffer.from(rows.map((r) => JSON.stringify(r)).join('\n') + '\n'));
  const where = await store().put(keyFor(kind, day), buf);
  await q(`INSERT INTO mon_archives (kind, day, path, rows, bytes) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (kind, day) DO UPDATE SET path = $3, rows = $4, bytes = $5, created_at = now()`, [kind, day, where, rows.length, buf.length]);
  return rows.length;
}

/** Before clean-up: archive every whole day older than the retention period that isn't archived yet. */
export async function archiveBeforeCleanup(retentionDays) {
  const S = await archiveSettings();
  if (!S.enabled) return { archived: 0 };
  const cutoff = new Date(Date.now() - retentionDays * DAY);
  let n = 0;
  for (const kind of ['logs', 'points']) {
    const table = kind === 'logs' ? 'mon_logs' : 'mon_points';
    const days = await many(`SELECT DISTINCT to_char(date_trunc('day', at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS d FROM ${table} WHERE at < $1
      AND NOT EXISTS (SELECT 1 FROM mon_archives a WHERE a.kind = $2 AND a.day = date_trunc('day', ${table}.at AT TIME ZONE 'UTC')::date) ORDER BY 1 LIMIT 60`, [cutoff, kind]);
    // a day is archived only once it is wholly past the cutoff, so nothing in it is still being added to
    for (const { d } of days) if (new Date(`${d}T00:00:00Z`).getTime() + DAY <= cutoff.getTime()) n += await archiveDay(kind, d);
  }
  const old = await many("SELECT id FROM mon_archives WHERE day < (now() - make_interval(days => $1))::date", [S.keepDays]);
  if (old.length) {
    const gone = await many('DELETE FROM mon_archives WHERE id = ANY($1) RETURNING kind, to_char(day, \'YYYY-MM-DD\') AS d', [old.map((r) => r.id)]);
    // in the database Hex removes them itself; a folder or bucket follows its own lifecycle rules
    if (store().kind === 'database') await q('DELETE FROM mon_archive_blobs WHERE key = ANY($1)', [gone.map((g) => keyFor(g.kind, g.d))]);
  }
  return { archived: n };
}

async function readDay(kind, day) {
  const a = await one('SELECT * FROM mon_archives WHERE kind = $1 AND day = $2', [kind, day]);
  if (!a) return null;
  const text = (await gunzip(await store().get(keyFor(kind, day)))).toString('utf8');
  return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** Search archived logs over a range of days (at most 31). */
export async function searchArchive(text, from, to, { scopeNames = null, limit = 500 } = {}) {
  if (to - from > 31 * DAY) throw badRequest('Search the archive a month at a time at most.');
  const P = parseQuery(text);
  const out = [];
  let scanned = 0, days = 0;
  for (let d = new Date(`${dayStr(from)}T00:00:00Z`); d < to; d = new Date(d.getTime() + DAY)) {
    const rows = await readDay('logs', dayStr(d));
    if (!rows) continue;
    days++;
    for (const r of rows) {
      scanned++;
      const at = new Date(r.at);
      if (at < from || at >= to) continue;
      if (scopeNames && !scopeNames.includes(r.db)) continue;
      if (matchLine(P, r, r.db)) out.push({ kind: 'logs', at: r.at, db: r.db, targetId: r.target_id, level: r.level, title: r.message, text: r.detail, user: r.user_name, app: r.app, durationMs: r.duration_ms, archived: true });
    }
  }
  out.sort((a, b) => new Date(b.at) - new Date(a.at));
  return { days, scanned, total: out.length, items: out.slice(0, limit) };
}

/** Archived readings of one database and metric, back on a chart. */
export async function archivedSeries(targetId, metric, from, to) {
  if (to - from > 93 * DAY) throw badRequest('Chart the archive three months at a time at most.');
  const pts = [];
  for (let d = new Date(`${dayStr(from)}T00:00:00Z`); d < to; d = new Date(d.getTime() + DAY)) {
    const rows = await readDay('points', dayStr(d));
    for (const r of rows || []) if (r.target_id === targetId && r.metric === metric) pts.push([r.at, r.value]);
  }
  return pts;
}

export async function archiveSummary() {
  const rows = await many("SELECT kind, count(*)::int AS days, coalesce(sum(rows), 0)::bigint AS rows, coalesce(sum(bytes), 0)::bigint AS bytes, min(day) AS first, max(day) AS last FROM mon_archives GROUP BY kind");
  return { storage: store().kind, settings: await archiveSettings(), kinds: Object.fromEntries(rows.map((r) => [r.kind, { days: r.days, rows: Number(r.rows), bytes: Number(r.bytes), first: r.first, last: r.last }])) };
}
