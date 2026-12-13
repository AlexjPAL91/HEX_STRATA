// Routes for search and logs (one search box, saved searches, log-count rules, new-error patterns, top talkers, the
// archive), plus what runs after each check: log patterns, jobs, structure snapshots and the metrics they feed.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { search, searchSeries, savedSearches, parseQuery, patternList, topTalkers, learnPatterns, newErrorCount, KINDS } from './search.js';
import { searchArchive, archivedSeries, archiveSummary, archiveDay } from './archive.js';
import { storeJobs } from './estate.js';
import { schemaDiff } from './govern.js';
import { scopeFor, assertTarget, inScope } from './spaces.js';

const RANGES = { '1h': 3600, '6h': 6 * 3600, '24h': 86400, '7d': 7 * 86400, '14d': 14 * 86400, '30d': 30 * 86400 };

/** After a check is stored: learn its log patterns, store its jobs, compare its structure. Returns metrics for the rules. */
export async function afterRecordOps(t, at, res, before = {}) {
  const extra = {};
  if (res?.logs?.length) await learnPatterns(t.id, res.logs);
  extra.new_errors = await newErrorCount(t.id, at);
  if (res?.jobs) Object.assign(extra, await storeJobs(t, res.jobs, at));
  else { const { jobMetrics } = await import('./estate.js'); Object.assign(extra, await jobMetrics(t.id, at)); }
  if (res?.snapshots?.schema && before.schema) await schemaDiff(t, at, before.schema, res.snapshots.schema);
  const rel = await import('./reliability.js');
  if (Array.isArray(res?.snapshots?.expiries)) await rel.storeExpiries(t, res.snapshots.expiries, at);
  extra.expiring_soon = await rel.expiringCount(t.id, at);
  return extra;
}

export default async function opsRoutes(app, { member, analyst, dba }) {
  const range = (b) => {
    const to = b.to ? new Date(b.to) : new Date();
    const from = b.from ? new Date(b.from) : new Date(to.getTime() - (RANGES[b.range] || RANGES['24h']) * 1000);
    if (!(from < to)) throw badRequest('The range ends before it starts.');
    return { from, to };
  };

  // ---- one search box
  app.get('/api/search', { preHandler: member }, async (req) => {
    const b = parse(z.object({ q: z.string().max(500).default(''), range: z.enum(Object.keys(RANGES)).default('24h'), from: z.string().optional(), to: z.string().optional(),
      kind: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }), req.query);
    const { from, to } = range(b);
    const scope = await scopeFor(req);
    // query text and session detail are for analysts and DBAs; viewers search everything else
    let kinds = b.kind ? b.kind.split(',').filter((k) => KINDS.includes(k)) : null;
    if (req.hexRole === 'viewer') kinds = (kinds || KINDS).filter((k) => k !== 'queries');
    const r = await search(b.q, { from, to, scope, limit: b.limit, kinds });
    return { ...r, role: req.hexRole, archive: (await one("SELECT min(day) AS first FROM mon_archives WHERE kind = 'logs'")).first };
  });
  app.get('/api/search/archive', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ q: z.string().max(500).default(''), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
    const scope = await scopeFor(req);
    const names = scope ? (await many('SELECT name FROM mon_targets WHERE id = ANY($1)', [scope])).map((r) => r.name) : null;
    const r = await searchArchive(b.q, new Date(`${b.from}T00:00:00Z`), new Date(new Date(`${b.to}T00:00:00Z`).getTime() + 86400e3), { scopeNames: names });
    await logActivity(req, 'Hex', 'Searched the archive', `${b.from} to ${b.to}: ${b.q}`.slice(0, 200));
    return r;
  });

  // ---- saved searches
  app.get('/api/searches', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const list = await savedSearches(req.user.id);
    for (const s of list) s.week = await searchSeries(s.q, scope);
    return list;
  });
  app.post('/api/searches', { preHandler: member }, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(120), q: z.string().trim().min(1).max(500), shared: z.boolean().default(false) }), req.body);
    const s = await one('INSERT INTO mon_searches (name, q, owner, shared) VALUES ($1, $2, $3, $4) RETURNING id', [b.name, b.q, req.user.id, b.shared]);
    return { id: s.id };
  });
  const mine = async (req) => {
    const s = await one('SELECT * FROM mon_searches WHERE id = $1', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    if (s.owner !== req.user.id && req.hexRole !== 'dba') throw forbidden('Only the person who saved this search, or a DBA, can change it.');
    return s;
  };
  app.put('/api/searches/:id', { preHandler: member }, async (req) => {
    const s = await mine(req);
    const b = parse(z.object({ name: z.string().trim().min(1).max(120), q: z.string().trim().min(1).max(500), shared: z.boolean() }), req.body);
    await q('UPDATE mon_searches SET name = $2, q = $3, shared = $4 WHERE id = $1', [s.id, b.name, b.q, b.shared]);
    if (s.rule_id) await q("UPDATE mon_rules SET options = options || jsonb_build_object('q', $2::text), name = $3 WHERE id = $1", [s.rule_id, b.q, `Search: ${b.name}`.slice(0, 120)]);
    return { ok: true };
  });
  app.delete('/api/searches/:id', { preHandler: member }, async (req) => {
    const s = await mine(req);
    await q('DELETE FROM mon_searches WHERE id = $1', [s.id]);
    if (s.rule_id) await q('DELETE FROM mon_rules WHERE id = $1', [s.rule_id]);
    return { ok: true };
  });
  // "Alert when it matches": a log-count rule kept in step with the search. DBAs only, like every other rule.
  app.put('/api/searches/:id/alert', { preHandler: dba }, async (req) => {
    const s = await one('SELECT * FROM mon_searches WHERE id = $1', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    const b = parse(z.object({ on: z.boolean(), threshold: z.coerce.number().int().min(0).max(1e6).default(0), windowSec: z.coerce.number().int().min(60).max(86400).default(300),
      severity: z.enum(['critical', 'warning', 'info']).default('warning') }), req.body);
    const P = parseQuery(s.q);
    if (P.kind.length && !P.kind.includes('logs')) throw badRequest('Only searches of the logs can alert.');
    if (!b.on) { if (s.rule_id) await q('DELETE FROM mon_rules WHERE id = $1', [s.rule_id]); await q('UPDATE mon_searches SET rule_id = NULL WHERE id = $1', [s.id]); return { ok: true }; }
    const opts = JSON.stringify({ q: s.q, windowSec: b.windowSec, searchId: s.id });
    if (s.rule_id) await q("UPDATE mon_rules SET threshold = $2, severity = $3, options = $4, enabled = true WHERE id = $1", [s.rule_id, b.threshold, b.severity, opts]);
    else {
      const r = await one(`INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, kind, options, note, created_by) VALUES ($1, 'log_matches', '>', $2, 0, $3, 'logs', $4, $5, $6) RETURNING id`,
        [`Search: ${s.name}`.slice(0, 120), b.threshold, b.severity, opts, `From the saved search “${s.name}”: more than ${b.threshold} matching log lines in ${Math.round(b.windowSec / 60)} minutes.`, req.user.id]);
      await q('UPDATE mon_searches SET rule_id = $2 WHERE id = $1', [s.id, r.id]);
    }
    await logActivity(req, 'Hex', 'Set a saved search to alert', s.name, b);
    return { ok: true };
  });

  // ---- new-error patterns
  app.get('/api/logs/patterns', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ target: z.coerce.number().int().optional(), days: z.coerce.number().int().min(1).max(90).default(7) }), req.query);
    if (b.target) await assertTarget(req, b.target);
    return patternList({ targetId: b.target || null, scope: await scopeFor(req), days: b.days });
  });
  app.post('/api/logs/patterns/known', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ targetId: z.coerce.number().int(), fp: z.string().min(1).max(400), known: z.boolean().default(true) }), req.body);
    await assertTarget(req, b.targetId);
    const r = await one('UPDATE mon_log_patterns SET known_by = $3, known_at = $4 WHERE target_id = $1 AND fp = $2 RETURNING sample', [b.targetId, b.fp, b.known ? req.user.id : null, b.known ? new Date() : null]);
    if (!r) throw notFound();
    await logActivity(req, 'Hex', b.known ? 'Marked an error message as known' : 'Unmarked an error message', r.sample.slice(0, 200));
    return { ok: true };
  });

  // ---- top talkers
  app.get('/api/logs/talkers', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ target: z.coerce.number().int().optional(), hours: z.coerce.number().int().min(1).max(720).default(24) }), req.query);
    if (b.target) await assertTarget(req, b.target);
    return topTalkers({ targetId: b.target || null, scope: await scopeFor(req), hours: b.hours });
  });

  // ---- the archive
  app.get('/api/archive', { preHandler: member }, async () => archiveSummary());
  app.get('/api/archive/series', { preHandler: member }, async (req) => {
    const b = parse(z.object({ target: z.coerce.number().int(), metric: z.string().max(60), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
    await assertTarget(req, b.target);
    return { points: await archivedSeries(b.target, b.metric, new Date(`${b.from}T00:00:00Z`), new Date(new Date(`${b.to}T00:00:00Z`).getTime() + 86400e3)) };
  });
  app.put('/api/archive/settings', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins change the archive.');
    const b = parse(z.object({ enabled: z.boolean(), keepDays: z.coerce.number().int().min(30).max(3650) }), req.body);
    await q(`INSERT INTO app_settings (key, value, updated_by) VALUES ('archive', $1, $2) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now(), updated_by = $2`, [JSON.stringify(b), req.user.id]);
    await logActivity(req, 'Hex', b.enabled ? 'Changed the archive' : 'Turned the archive off', `${b.keepDays} days`);
    return archiveSummary();
  });
  app.post('/api/archive/day', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins change the archive.');
    const b = parse(z.object({ kind: z.enum(['logs', 'points']), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.body);
    return { rows: await archiveDay(b.kind, b.day) };
  });
}

/** ETL tools report their runs: POST /api/hooks/job with the jobs secret as a bearer token. */
export async function jobHook(app) {
  app.post('/api/hooks/job', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
    const secret = process.env.JOBS_WEBHOOK_SECRET || process.env.DEPLOY_WEBHOOK_SECRET || '';
    const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const { timingSafeEqual } = await import('node:crypto');
    if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) { reply.status(401); return { error: 'Set JOBS_WEBHOOK_SECRET on the server and send it as a bearer token.' }; }
    const b = parse(z.object({ database: z.string().trim().min(1).max(200), job: z.string().trim().min(1).max(200), status: z.enum(['started', 'succeeded', 'failed', 'cancelled']),
      startedAt: z.coerce.date(), endedAt: z.coerce.date().optional(), message: z.string().max(1000).default(''), schedule: z.string().max(200).default('') }), req.body);
    const t = await one('SELECT * FROM mon_targets WHERE lower(name) = lower($1)', [b.database]);
    if (!t) throw notFound(`Hex doesn’t monitor a database called “${b.database}”.`);
    const status = b.status === 'started' ? 'running' : b.status;
    const metrics = await storeJobs(t, { jobs: [{ source: 'push', name: b.job, schedule: b.schedule, enabled: true }],
      runs: [{ source: 'push', name: b.job, started: b.startedAt, ended: b.endedAt || null, status, durationSec: b.endedAt ? (b.endedAt - b.startedAt) / 1000 : null, message: b.message }] });
    const { evaluate } = await import('./index.js');
    await evaluate(t, metrics, new Date());
    return { ok: true };
  });
}
export { inScope };
