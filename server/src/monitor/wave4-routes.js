// Routes for dashboards, config drift, security signals, tuning, runbooks, fixes, alert routing, personal settings,
// Dex's digests and write-ups, and linking Teams and Slack.
import crypto from 'node:crypto';
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, forbidden, badRequest } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { seal } from './secrets.js';
import { drift, securityView } from './governance.js';
import { indexAdvice, vacuumView, waitsPerQuery, planAdvice } from './tuning.js';
import { runbooksFor, FIXES, fixSql, runFix, buildWriteup, buildDigest, sendDigest, recipients, SEV_RANK } from './automate.js';

const TILE_TYPES = ['chart', 'number', 'load', 'capacity', 'fleet', 'incidents', 'problems', 'security', 'agents', 'text'];
const tile = z.object({ id: z.string().max(40), type: z.enum(TILE_TYPES), w: z.coerce.number().int().min(2).max(12).default(4), h: z.coerce.number().int().min(1).max(4).default(2),
  title: z.string().max(120).default(''), config: z.record(z.any()).default({}) });
const dashBody = z.object({ name: z.string().trim().min(1).max(120), shared: z.boolean().default(false), tiles: z.array(tile).max(40).default([]), teamId: z.string().uuid().nullable().optional() });
const id = (req) => Number(req.params.id) || 0;

export default async function wave4Routes(app, { member, analyst, dba }) {
  /* ---------- dashboards ---------- */
  const shapeDash = (d, req) => ({ id: d.id, name: d.name, shared: d.shared, sample: d.sample, tiles: d.tiles, owner: d.owner_id ? { id: d.owner_id, name: d.owner } : null,
    mine: d.owner_id === req.user.id, canEdit: d.owner_id === req.user.id || (d.shared && req.hexRole === 'dba'), updatedAt: d.updated_at, teamId: d.team_id || null, team: d.team_name || null });
  const visible = 'SELECT d.*, u.name AS owner, g.name AS team_name FROM dash_dashboards d LEFT JOIN users u ON u.id = d.owner_id LEFT JOIN user_groups g ON g.id = d.team_id WHERE (d.shared OR d.owner_id = $1)';
  // team spaces: in a team's space, its boards and boards without a team; a restricted team never sees another team's shared boards
  const teamOk = async (req) => {
    const { teamFilter } = await import('./spaces.js');
    const { space, restrictedTeams } = await teamFilter(req);
    return (d) => (d.team_id ? (space ? d.team_id === space : restrictedTeams ? restrictedTeams.includes(d.team_id) : true) : restrictedTeams ? d.owner_id === req.user.id : true);
  };
  app.get('/api/dashboards', { preHandler: member }, async (req) => { const ok = await teamOk(req); return (await many(`${visible} ORDER BY d.shared DESC, d.name`, [req.user.id])).filter(ok).map((d) => shapeDash(d, req)); });
  app.get('/api/dashboards/:id', { preHandler: member }, async (req) => {
    const d = await one(`${visible} AND d.id = $2`, [req.user.id, id(req)]);
    if (!d) throw notFound('There’s no dashboard with that number, or it isn’t shared with you.');
    return shapeDash(d, req);
  });
  app.post('/api/dashboards', { preHandler: member }, async (req) => {
    const b = parse(dashBody, req.body);
    const d = await one('INSERT INTO dash_dashboards (name, owner_id, shared, tiles, team_id) VALUES ($1, $2, $3, $4, $5) RETURNING *', [b.name, req.user.id, b.shared, JSON.stringify(b.tiles), await teamFor(req, b.teamId)]);
    return shapeDash({ ...d, owner: req.user.name }, req);
  });
  // a board can belong to one of your own teams (admins and DBAs: any team)
  const teamFor = async (req, teamId) => {
    if (!teamId) return null;
    if (req.user.is_admin || req.hexRole === 'dba') return teamId;
    if (!(await one('SELECT 1 FROM user_group_members WHERE group_id = $1 AND user_id = $2', [teamId, req.user.id]))) throw forbidden('You can only give a board to a team you’re in.');
    return teamId;
  };
  const editable = async (req) => {
    const d = await one('SELECT * FROM dash_dashboards WHERE id = $1', [id(req)]);
    if (!d || (!d.shared && d.owner_id !== req.user.id)) throw notFound();
    if (d.owner_id !== req.user.id && req.hexRole !== 'dba') throw forbidden('Only its owner or a DBA can change a shared dashboard. Make a copy to change your own.');
    return d;
  };
  app.put('/api/dashboards/:id', { preHandler: member }, async (req) => {
    await editable(req);
    const b = parse(dashBody, req.body);
    const d = await one('UPDATE dash_dashboards SET name = $2, shared = $3, tiles = $4, team_id = $5, updated_at = now() WHERE id = $1 RETURNING *', [id(req), b.name, b.shared, JSON.stringify(b.tiles), await teamFor(req, b.teamId)]);
    return shapeDash({ ...d, owner: (await one('SELECT name FROM users WHERE id = $1', [d.owner_id]))?.name }, req);
  });
  app.delete('/api/dashboards/:id', { preHandler: member }, async (req) => { await editable(req); await q('DELETE FROM dash_dashboards WHERE id = $1', [id(req)]); return { ok: true }; });
  app.post('/api/dashboards/:id/copy', { preHandler: member }, async (req) => {
    const s = await one(`${visible} AND d.id = $2`, [req.user.id, id(req)]);
    if (!s) throw notFound();
    const d = await one('INSERT INTO dash_dashboards (name, owner_id, shared, tiles) VALUES ($1, $2, false, $3) RETURNING *', [`${s.name} (copy)`.slice(0, 120), req.user.id, JSON.stringify(s.tiles)]);
    return shapeDash({ ...d, owner: req.user.name }, req);
  });

  /* ---------- config drift and security ---------- */
  app.get('/api/monitor/drift', { preHandler: member }, async () => drift());
  app.get('/api/monitor/security', { preHandler: member }, async (req) => {
    const b = parse(z.object({ days: z.coerce.number().int().min(1).max(400).default(30), target: z.coerce.number().int().optional(), kind: z.string().max(40).optional() }), req.query);
    return securityView({ days: b.days, targetId: b.target ?? null, kind: b.kind ?? null });
  });
  app.post('/api/monitor/security/:id/review', { preHandler: analyst }, async (req) => {
    const r = await one('UPDATE mon_security SET reviewed_at = CASE WHEN reviewed_at IS NULL THEN now() END, reviewed_by = CASE WHEN reviewed_at IS NULL THEN $2::uuid END WHERE id = $1 RETURNING reviewed_at', [id(req), req.user.id]);
    if (!r) throw notFound();
    return { reviewed: !!r.reviewed_at };
  });

  /* ---------- tuning ---------- */
  app.get('/api/monitor/targets/:id/tuning/indexes', { preHandler: analyst }, async (req) => indexAdvice(id(req)));
  app.get('/api/monitor/targets/:id/tuning/vacuum', { preHandler: analyst }, async (req) => vacuumView(id(req)));
  app.get('/api/monitor/targets/:id/tuning/waits', { preHandler: analyst }, async (req) => waitsPerQuery(id(req), Math.min(168, Math.max(1, Number(req.query.hours) || 24))));
  app.get('/api/monitor/targets/:id/tuning/plans', { preHandler: analyst }, async (req) => {
    const rows = await many(`SELECT c.*, q.query FROM mon_plan_changes c LEFT JOIN mon_queries q ON q.target_id = c.target_id AND q.queryid = c.queryid WHERE c.target_id = $1 ORDER BY c.at DESC LIMIT 50`, [id(req)]);
    const tables = (await one("SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'tables'", [id(req)]))?.data?.items || [];
    return { items: rows.map((r) => ({ id: r.id, queryId: r.queryid, query: r.query, at: r.at, beforeMs: r.before_ms, afterMs: r.after_ms, slower: r.before_ms && r.after_ms ? r.after_ms / r.before_ms : null,
      oldPlan: r.old_plan, newPlan: r.new_plan, advice: planAdvice(r.new_plan, tables) })) };
  });
  app.get('/api/monitor/targets/:id/tuning/deadlocks', { preHandler: analyst }, async (req) => {
    const rows = await many('SELECT id, at, processes, victim, raw FROM mon_deadlocks WHERE target_id = $1 ORDER BY at DESC LIMIT 100', [id(req)]);
    const daily = await many(`SELECT date_trunc('day', at) AS d, count(*)::int AS n FROM mon_deadlocks WHERE target_id = $1 AND at > now() - interval '30 days' GROUP BY 1 ORDER BY 1`, [id(req)]);
    const hasLogs = !!(await one("SELECT 1 AS x FROM mon_targets WHERE id = $1 AND (agent_id IS NOT NULL OR mode = 'sample')", [id(req)]));
    return { items: rows, daily, hasLogs };
  });
  app.get('/api/monitor/targets/:id/queries/:qid/advice', { preHandler: analyst }, async (req) => {
    const qr = await one('SELECT query, plan, plan_at FROM mon_queries WHERE target_id = $1 AND queryid = $2', [id(req), req.params.qid]);
    if (!qr) throw notFound();
    const tables = (await one("SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'tables'", [id(req)]))?.data?.items || [];
    return { query: qr.query, hasPlan: !!qr.plan, planAt: qr.plan_at, ...planAdvice(qr.plan, tables) };
  });

  /* ---------- runbooks ---------- */
  const rbBody = z.object({ name: z.string().trim().min(1).max(120), metrics: z.array(z.string().max(60)).max(20).default([]), summary: z.string().max(1000).default(''),
    steps: z.array(z.object({ text: z.string().trim().min(1).max(600), fix: z.enum(Object.keys(FIXES)).optional().nullable() })).max(30) });
  app.get('/api/monitor/runbooks', { preHandler: member }, async () => many('SELECT r.id, r.name, r.metrics, r.summary, r.steps, r.updated_at AS "updatedAt", u.name AS "updatedBy" FROM mon_runbooks r LEFT JOIN users u ON u.id = r.updated_by ORDER BY r.name'));
  app.post('/api/monitor/runbooks', { preHandler: dba }, async (req) => { const b = parse(rbBody, req.body); return one('INSERT INTO mon_runbooks (name, metrics, summary, steps, updated_by) VALUES ($1, $2, $3, $4, $5) RETURNING id', [b.name, b.metrics, b.summary, JSON.stringify(b.steps), req.user.id]); });
  app.put('/api/monitor/runbooks/:id', { preHandler: dba }, async (req) => {
    const b = parse(rbBody, req.body);
    const r = await one('UPDATE mon_runbooks SET name = $2, metrics = $3, summary = $4, steps = $5, updated_by = $6, updated_at = now() WHERE id = $1 RETURNING id', [id(req), b.name, b.metrics, b.summary, JSON.stringify(b.steps), req.user.id]);
    if (!r) throw notFound(); return r;
  });
  app.delete('/api/monitor/runbooks/:id', { preHandler: dba }, async (req) => { await q('DELETE FROM mon_runbooks WHERE id = $1', [id(req)]); return { ok: true }; });
  app.get('/api/monitor/incidents/:id/runbooks', { preHandler: member }, async (req) => {
    const inc = await one('SELECT * FROM mon_incidents WHERE id = $1', [id(req)]);
    if (!inc) throw notFound();
    return runbooksFor(inc);
  });
  app.post('/api/monitor/incidents/:id/steps', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ runbookId: z.coerce.number().int(), step: z.coerce.number().int().min(0), done: z.boolean() }), req.body);
    if (b.done) {
      await q('INSERT INTO mon_incident_steps (incident_id, runbook_id, step, done_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [id(req), b.runbookId, b.step, req.user.id]);
      const rb = await one('SELECT steps FROM mon_runbooks WHERE id = $1', [b.runbookId]);
      await q("INSERT INTO mon_incident_events (incident_id, user_id, kind, text) VALUES ($1, $2, 'note', $3)", [id(req), req.user.id, `Runbook step done: ${rb?.steps?.[b.step]?.text || ''}`.slice(0, 600)]);
    } else await q('DELETE FROM mon_incident_steps WHERE incident_id = $1 AND runbook_id = $2 AND step = $3', [id(req), b.runbookId, b.step]);
    return { ok: true };
  });

  /* ---------- fixes with approval ---------- */
  const shapeFix = (f) => ({ id: f.id, target: { id: f.target_id, name: f.target, mode: f.mode }, kind: f.kind, kindName: FIXES[f.kind]?.name || f.kind, about: FIXES[f.kind]?.about, params: f.params, sql: f.sql,
    reason: f.reason, incidentId: f.incident_id, status: f.status, requestedBy: f.asker, requestedById: f.requested_by, requestedAt: f.requested_at, decidedBy: f.decider, decidedAt: f.decided_at,
    note: f.decision_note, ranAt: f.ran_at, result: f.result });
  const fixRows = (where, p) => many(`SELECT f.*, t.name AS target, t.mode, a.name AS asker, d.name AS decider FROM mon_fixes f JOIN mon_targets t ON t.id = f.target_id
    LEFT JOIN users a ON a.id = f.requested_by LEFT JOIN users d ON d.id = f.decided_by ${where} ORDER BY f.requested_at DESC LIMIT 200`, p);
  app.get('/api/monitor/fixes', { preHandler: member }, async (req) => {
    const st = String(req.query.status || 'all');
    const rows = await fixRows(st === 'waiting' ? "WHERE f.status = 'requested'" : st === 'open' ? "WHERE f.status IN ('requested', 'approved', 'running')" : '', []);
    return { kinds: Object.fromEntries(Object.entries(FIXES).map(([k, v]) => [k, { name: v.name, about: v.about }])), items: rows.map(shapeFix),
      counts: { waiting: rows.filter((f) => f.status === 'requested').length } };
  });
  app.post('/api/monitor/fixes', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ targetId: z.coerce.number().int(), kind: z.enum(Object.keys(FIXES)), params: z.record(z.any()).default({}), reason: z.string().max(1000).default(''), incidentId: z.coerce.number().int().nullable().optional() }), req.body);
    const t = await one('SELECT id, name, engine FROM mon_targets WHERE id = $1', [b.targetId]);
    if (!t) throw notFound('There’s no monitored database with that number.');
    if (b.params.pid !== undefined) b.params.pid = Number(b.params.pid);
    if (b.params.serial !== undefined) b.params.serial = Number(b.params.serial);
    let sql; try { sql = fixSql(b.kind, b.params, t.engine); } catch (e) { throw badRequest(e.message); }
    const f = await one('INSERT INTO mon_fixes (target_id, kind, params, sql, reason, incident_id, requested_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [t.id, b.kind, JSON.stringify(b.params), sql, b.reason, b.incidentId || null, req.user.id]);
    if (b.incidentId) await q("INSERT INTO mon_incident_events (incident_id, user_id, kind, text) VALUES ($1, $2, 'note', $3)", [b.incidentId, req.user.id, `Asked for a fix: ${FIXES[b.kind].name} (${sql})`]);
    const dbas = await many(`SELECT DISTINCT u.id FROM users u LEFT JOIN user_access a ON a.user_id = u.id AND a.area = 'hex' WHERE u.status = 'active' AND (u.is_admin OR a.role = 'dba') AND u.id <> $1`, [req.user.id]);
    for (const d of dbas) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'approval', $2, $3, '/hex/fixes')", [d.id, `Fix to approve on ${t.name}: ${FIXES[b.kind].name}`, `${req.user.name}: ${b.reason || sql}`.slice(0, 300)]);
    await logActivity(req, 'Hex', 'Asked for a database fix', `${t.name}: ${sql}`);
    return { id: f.id, sql };
  });
  const decide = async (req, approve) => {
    const b = parse(z.object({ note: z.string().max(1000).default('') }), req.body || {});
    const f = await one('SELECT * FROM mon_fixes WHERE id = $1', [id(req)]);
    if (!f) throw notFound();
    if (f.status !== 'requested') throw badRequest('That fix has already been decided.');
    if (approve && f.requested_by === req.user.id) throw forbidden('Someone other than the person who asked for a fix has to approve it.');
    await q('UPDATE mon_fixes SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1', [f.id, approve ? 'approved' : 'rejected', req.user.id, b.note]);
    const t = await one('SELECT name FROM mon_targets WHERE id = $1', [f.target_id]);
    await logActivity(req, 'Hex', approve ? 'Approved a database fix' : 'Turned down a database fix', `${t.name}: ${f.sql}`);
    let after = await one('SELECT * FROM mon_fixes WHERE id = $1', [f.id]);
    if (approve) after = await runFix(after);
    if (f.requested_by) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'info', $2, $3, '/hex/fixes')", [f.requested_by, `${approve ? 'Approved' : 'Turned down'}: ${FIXES[f.kind].name} on ${t.name}`, (b.note || after.result || '').slice(0, 300)]);
    if (f.incident_id) await q("INSERT INTO mon_incident_events (incident_id, user_id, kind, text) VALUES ($1, $2, 'note', $3)", [f.incident_id, req.user.id, `${approve ? 'Approved' : 'Turned down'} the fix (${FIXES[f.kind].name})${after.result ? `: ${after.result}` : ''}`]);
    return shapeFix({ ...after, target: t.name });
  };
  app.post('/api/monitor/fixes/:id/approve', { preHandler: dba }, async (req) => decide(req, true));
  app.post('/api/monitor/fixes/:id/reject', { preHandler: dba }, async (req) => decide(req, false));
  app.post('/api/monitor/fixes/:id/done', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ note: z.string().max(1000).default('') }), req.body || {});
    const f = await one("UPDATE mon_fixes SET status = 'by_hand', ran_at = now(), result = $2 WHERE id = $1 AND status = 'approved' RETURNING id", [id(req), b.note || `Run by hand by ${req.user.name}.`]);
    if (!f) throw badRequest('Only an approved fix waiting to be run can be marked done.');
    return { ok: true };
  });

  /* ---------- alert routing (DBAs) and owners ---------- */
  app.get('/api/monitor/routing', { preHandler: member }, async () => ({
    routes: (await many('SELECT * FROM mon_routes ORDER BY position, id')).map((r) => ({ id: r.id, name: r.name, targetIds: r.target_ids, minSeverity: r.min_severity, metrics: r.metrics, groupId: r.group_id, alsoDbas: r.also_dbas, enabled: r.enabled })),
    groups: await many(`SELECT g.id, g.name, coalesce(array_agg(u.name ORDER BY u.name) FILTER (WHERE u.id IS NOT NULL), '{}') AS members FROM user_groups g LEFT JOIN user_group_members m ON m.group_id = g.id LEFT JOIN users u ON u.id = m.user_id GROUP BY g.id ORDER BY g.name`),
    targets: await many('SELECT id, name, owner_group AS "ownerGroup" FROM mon_targets ORDER BY name'),
  }));
  app.put('/api/monitor/routing', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ routes: z.array(z.object({ name: z.string().trim().min(1).max(120), targetIds: z.array(z.coerce.number().int()).default([]), minSeverity: z.enum(['info', 'warning', 'critical']),
      metrics: z.array(z.string().max(60)).default([]), groupId: z.string().uuid().nullable().optional(), alsoDbas: z.boolean().default(false), enabled: z.boolean().default(true) })).max(50),
      owners: z.array(z.object({ targetId: z.coerce.number().int(), groupId: z.string().uuid().nullable() })).default([]) }), req.body);
    await q('DELETE FROM mon_routes');
    for (const [i, r] of b.routes.entries()) await q('INSERT INTO mon_routes (position, name, target_ids, min_severity, metrics, group_id, also_dbas, enabled) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [i + 1, r.name, r.targetIds, r.minSeverity, r.metrics, r.groupId || null, r.alsoDbas, r.enabled]);
    for (const o of b.owners) await q('UPDATE mon_targets SET owner_group = $2 WHERE id = $1', [o.targetId, o.groupId]);
    await logActivity(req, 'Hex', 'Changed alert routing', `${b.routes.length} routes`);
    return { ok: true };
  });
  app.get('/api/monitor/routing/preview', { preHandler: member }, async (req) => {
    const b = parse(z.object({ target: z.coerce.number().int(), severity: z.enum(['info', 'warning', 'critical']).default('warning'), metric: z.string().max(60).default('') }), req.query);
    const t = await one('SELECT * FROM mon_targets WHERE id = $1', [b.target]);
    if (!t) throw notFound();
    const r = await recipients(t, b.severity, b.metric);
    return { routes: r.routes, people: await many('SELECT id, name FROM users WHERE id = ANY($1) ORDER BY name', [r.users]) };
  });
  app.put('/api/monitor/targets/:id/fix-login', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ username: z.string().trim().max(200), password: z.string().max(1000).optional() }), req.body);
    if (!b.username) await q("UPDATE mon_targets SET fix_username = '', fix_secret = NULL WHERE id = $1", [id(req)]);
    else await q('UPDATE mon_targets SET fix_username = $2, fix_secret = coalesce($3, fix_secret) WHERE id = $1', [id(req), b.username, b.password ? await seal(b.password) : null]);
    await logActivity(req, 'Hex', b.username ? 'Set a fix login for a monitored database' : 'Removed a fix login', String(id(req)));
    return { ok: true };
  });

  /* ---------- each person's settings ---------- */
  const prefsOf = async (uid) => { const p = await one('SELECT * FROM mon_user_prefs WHERE user_id = $1', [uid]);
    return { minSeverity: p?.min_severity || 'warning', mutedTargets: p?.muted_targets || [], digest: !!p?.digest, digestHour: p?.digest_hour ?? 7, digestScope: p?.digest_scope || [] }; };
  app.get('/api/me/monitor-prefs', { preHandler: member }, async (req) => prefsOf(req.user.id));
  app.put('/api/me/monitor-prefs', { preHandler: member }, async (req) => {
    const b = parse(z.object({ minSeverity: z.enum(['info', 'warning', 'critical']), mutedTargets: z.array(z.coerce.number().int()).max(500).default([]), digest: z.boolean(),
      digestHour: z.coerce.number().int().min(0).max(23), digestScope: z.array(z.coerce.number().int()).max(500).default([]) }), req.body);
    await q(`INSERT INTO mon_user_prefs (user_id, min_severity, muted_targets, digest, digest_hour, digest_scope, updated_at) VALUES ($1, $2, $3, $4, $5, $6, now())
      ON CONFLICT (user_id) DO UPDATE SET min_severity = $2, muted_targets = $3, digest = $4, digest_hour = $5, digest_scope = $6, updated_at = now()`, [req.user.id, b.minSeverity, b.mutedTargets, b.digest, b.digestHour, b.digestScope]);
    return prefsOf(req.user.id);
  });

  /* ---------- Dex digests and write-ups ---------- */
  app.get('/api/dex/digests', { preHandler: member }, async (req) => many("SELECT id, to_char(day, 'YYYY-MM-DD') AS day, at FROM dex_digests WHERE user_id = $1 ORDER BY day DESC LIMIT 60", [req.user.id]));
  app.get('/api/dex/digests/:id', { preHandler: member }, async (req) => {
    const d = await one("SELECT *, to_char(day, 'YYYY-MM-DD') AS day FROM dex_digests WHERE id = $1 AND user_id = $2", [id(req), req.user.id]);
    if (!d) throw notFound();
    return { id: d.id, day: d.day, at: d.at, text: d.text, links: d.data.links || [], tools: d.data.tools || [] };
  });
  app.post('/api/dex/digest/now', { preHandler: member, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => ({ id: await sendDigest(app, req.user.id) }));
  app.get('/api/monitor/problems/:id/writeup', { preHandler: member }, async (req) => {
    let w = await one('SELECT w.*, u.name AS editor FROM dex_writeups w LEFT JOIN users u ON u.id = w.edited_by WHERE w.problem_id = $1', [id(req)]);
    if (!w) {
      const p = await one('SELECT status FROM mon_problems WHERE id = $1', [id(req)]);
      if (!p) throw notFound();
      const draft = await buildWriteup(id(req));
      if (!draft) return { text: null };
      if (p.status !== 'resolved') return { text: draft.text, draft: true }; // still open: a live draft, not kept
      await q('INSERT INTO dex_writeups (problem_id, text, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id(req), draft.text, JSON.stringify(draft.data)]);
      w = await one('SELECT * FROM dex_writeups WHERE problem_id = $1', [id(req)]);
    }
    return { text: w.text, data: w.data, createdAt: w.created_at, editedAt: w.edited_at, editedBy: w.editor || null };
  });
  app.put('/api/monitor/problems/:id/writeup', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ text: z.string().trim().min(1).max(20000) }), req.body);
    await q('INSERT INTO dex_writeups (problem_id, text, edited_at, edited_by) VALUES ($1, $2, now(), $3) ON CONFLICT (problem_id) DO UPDATE SET text = $2, edited_at = now(), edited_by = $3', [id(req), b.text, req.user.id]);
    return { ok: true };
  });
  app.post('/api/monitor/problems/:id/writeup/redo', { preHandler: analyst }, async (req) => {
    const w = await buildWriteup(id(req));
    if (!w) throw notFound();
    await q('INSERT INTO dex_writeups (problem_id, text, data) VALUES ($1, $2, $3) ON CONFLICT (problem_id) DO UPDATE SET text = $2, data = $3, created_at = now(), edited_at = NULL, edited_by = NULL', [id(req), w.text, JSON.stringify(w.data)]);
    return { text: w.text };
  });

  /* ---------- Dex in Teams and Slack: linking ---------- */
  app.post('/api/dex/chat/code', { preHandler: member }, async (req) => {
    const code = crypto.randomBytes(4).toString('hex').toUpperCase();
    await q('DELETE FROM dex_link_codes WHERE user_id = $1 OR expires_at < now()', [req.user.id]);
    await q("INSERT INTO dex_link_codes (code, user_id, expires_at) VALUES ($1, $2, now() + interval '15 minutes')", [code, req.user.id]);
    return { code, expiresIn: 900 };
  });
  app.get('/api/dex/chat/links', { preHandler: member }, async (req) => many('SELECT platform, external_id AS "externalId", linked_at AS "linkedAt" FROM dex_chat_links WHERE user_id = $1 ORDER BY linked_at', [req.user.id]));
  app.delete('/api/dex/chat/links/:platform', { preHandler: member }, async (req) => { await q('DELETE FROM dex_chat_links WHERE user_id = $1 AND platform = $2', [req.user.id, req.params.platform]); return { ok: true }; });
  app.get('/api/dex/chat/status', { preHandler: member }, async (req) => {
    const base = (await import('../config.js')).config.publicUrl;
    return { slack: { ready: !!process.env.SLACK_SIGNING_SECRET, url: `${base}/api/chat/slack` }, teams: { ready: !!process.env.TEAMS_WEBHOOK_SECRET, url: `${base}/api/chat/teams` },
      linked: (await one('SELECT count(*)::int AS n FROM dex_chat_links')).n };
  });
}
