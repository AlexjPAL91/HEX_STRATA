// Govern and share: schema history, compliance reports (SOX, PCI), cloud cost with rightsizing hints, and mobile push.
// (Status pages and team spaces live in estate.js and spaces.js.)
import crypto from 'node:crypto';
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest, forbidden, unauthorized } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { config } from '../config.js';
import { seal, open } from './secrets.js';
import { azureCosts } from './cloud.js';
import { scopeFor, assertTarget, inScope } from './spaces.js';

// ======================================================================= schema history
/** Compare two structure snapshots and keep what changed. Returns the changes. */
export async function schemaDiff(t, at, before, after) {
  if (!after?.tables || !before?.tables || before.hash === after.hash) return [];
  const A = before.tables, B = after.tables, out = [];
  const add = (kind, object, detail = '') => out.push({ kind, object, detail });
  for (const name of Object.keys(B)) if (!A[name]) add('table_added', name, `${Object.keys(B[name].cols).length} columns`);
  for (const name of Object.keys(A)) if (!B[name]) add('table_dropped', name, `had ${Object.keys(A[name].cols).length} columns`);
  for (const name of Object.keys(B)) {
    if (!A[name]) continue;
    const a = A[name], b = B[name];
    for (const c of Object.keys(b.cols)) if (!(c in a.cols)) add('column_added', `${name}.${c}`, b.cols[c]);
    for (const c of Object.keys(a.cols)) if (!(c in b.cols)) add('column_dropped', `${name}.${c}`, `was ${a.cols[c]}`);
    for (const c of Object.keys(b.cols)) if (c in a.cols && a.cols[c] !== b.cols[c]) add('column_changed', `${name}.${c}`, `${a.cols[c]} → ${b.cols[c]}`);
    for (const i of Object.keys(b.idx || {})) if (!(i in (a.idx || {}))) add('index_added', `${name} · ${i}`, b.idx[i]);
    for (const i of Object.keys(a.idx || {})) if (!(i in (b.idx || {}))) add('index_dropped', `${name} · ${i}`, `was ${a.idx[i]}`);
    for (const i of Object.keys(b.idx || {})) if (i in (a.idx || {}) && a.idx[i] !== b.idx[i]) add('index_changed', `${name} · ${i}`, `${a.idx[i]} → ${b.idx[i]}`);
  }
  if (!out.length) return [];
  const keep = out.slice(0, 500);
  await q(`INSERT INTO mon_schema_changes (target_id, at, kind, object, detail) SELECT $1, $2, * FROM unnest($3::text[], $4::text[], $5::text[])`,
    [t.id, at, keep.map((c) => c.kind), keep.map((c) => c.object.slice(0, 300)), keep.map((c) => c.detail.slice(0, 500))]);
  const by = keep.reduce((m, c) => { m[c.kind] = (m[c.kind] || 0) + 1; return m; }, {});
  const words = { table_added: ['table added', 'tables added'], table_dropped: ['table dropped', 'tables dropped'], column_added: ['column added', 'columns added'], column_dropped: ['column dropped', 'columns dropped'],
    column_changed: ['column changed', 'columns changed'], index_added: ['index added', 'indexes added'], index_dropped: ['index dropped', 'indexes dropped'], index_changed: ['index changed', 'indexes changed'] };
  const title = `Structure changed: ${Object.entries(by).map(([k, n]) => `${n} ${words[k][n === 1 ? 0 : 1]}`).join(', ')}`;
  await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'schema', $3, $4, $5)",
    [t.id, at, title.slice(0, 200), keep.slice(0, 8).map((c) => `${c.object}${c.detail ? `: ${c.detail}` : ''}`).join('\n'), t.mode === 'sample' ? 'sample' : 'hex']);
  return keep;
}

export async function schemaView(targetId, days = 90) {
  const snap = await one("SELECT at, data FROM mon_snapshots WHERE target_id = $1 AND kind = 'schema'", [targetId]);
  const changes = await many('SELECT id, at, kind, object, detail FROM mon_schema_changes WHERE target_id = $1 AND at > now() - make_interval(days => $2) ORDER BY at DESC, id LIMIT 1000', [targetId, days]);
  const tables = snap?.data?.tables || {};
  return { at: snap?.at || null, hash: snap?.data?.hash || null, truncated: !!snap?.data?.truncated,
    tables: Object.entries(tables).map(([name, t]) => ({ name, columns: Object.entries(t.cols).map(([c, ty]) => ({ name: c, type: ty })), indexes: Object.entries(t.idx || {}).map(([n, d]) => ({ name: n, def: d })) })).sort((a, b) => a.name.localeCompare(b.name)),
    changes: changes.map((c) => ({ id: c.id, at: c.at, kind: c.kind, object: c.object, detail: c.detail })) };
}

// ======================================================================= compliance
export const FRAMEWORKS = {
  SOX: { name: 'SOX (Sarbanes-Oxley) IT general controls', about: 'Access to financial data, changes to it, and who approved them.' },
  PCI: { name: 'PCI DSS', about: 'Access to cardholder data: privileged accounts, sign-in failures and changes (requirements 7, 8 and 10).' },
};
const PRIV = ['superuser', 'privilege', 'role_added', 'role_removed'];

/** Everything an auditor asks for, for some databases over a period. */
export async function complianceReport({ framework, from, to, targetIds }) {
  const ts = await many('SELECT id, name, engine, tags FROM mon_targets WHERE id = ANY($1) ORDER BY name', [targetIds]);
  const ids = ts.map((t) => t.id);
  const names = Object.fromEntries(ts.map((t) => [t.id, t.name]));
  const end = new Date(new Date(to).getTime() + 86400e3);
  const sec = await many(`SELECT s.*, u.name AS reviewer FROM mon_security s LEFT JOIN users u ON u.id = s.reviewed_by WHERE s.target_id = ANY($1) AND s.at >= $2 AND s.at < $3 ORDER BY s.at`, [ids, from, end]);
  const roles = await many("SELECT target_id, data, at FROM mon_snapshots WHERE target_id = ANY($1) AND kind = 'roles'", [ids]);
  const privileged = roles.flatMap((r) => (Array.isArray(r.data) ? r.data : r.data?.items || []).filter((x) => x.super || x.createrole).map((x) => ({ db: names[r.target_id], name: x.name, super: !!x.super, createrole: !!x.createrole, canSignIn: x.login !== false, asOf: r.at })));
  const fixes = await many(`SELECT f.id, f.target_id, f.kind, f.sql, f.status, f.requested_at, f.decided_at, f.ran_at, f.reason, a.name AS asked, d.name AS decided FROM mon_fixes f
    LEFT JOIN users a ON a.id = f.requested_by LEFT JOIN users d ON d.id = f.decided_by WHERE f.target_id = ANY($1) AND f.requested_at >= $2 AND f.requested_at < $3 ORDER BY f.requested_at`, [ids, from, end]);
  const schema = await many('SELECT target_id, at, kind, object, detail FROM mon_schema_changes WHERE target_id = ANY($1) AND at >= $2 AND at < $3 ORDER BY at', [ids, from, end]);
  const events = await many("SELECT target_id, at, kind, title, source FROM mon_events WHERE target_id = ANY($1) AND at >= $2 AND at < $3 AND kind IN ('config', 'deploy', 'schema') ORDER BY at", [ids, from, end]);
  const reviews = await many(`SELECT r.*, u.name AS signer FROM mon_compliance_reviews r LEFT JOIN users u ON u.id = r.signed_by WHERE r.framework = $1 AND r.period_to >= $2 AND r.period_from <= $3 ORDER BY r.signed_at DESC`, [framework, from, to]);
  const privChanges = sec.filter((s) => PRIV.includes(s.kind));
  const findings = [];
  const unreviewed = privChanges.filter((s) => !s.reviewed_at);
  if (unreviewed.length) findings.push({ severity: 'high', text: `${unreviewed.length} privilege ${unreviewed.length === 1 ? 'change was' : 'changes were'} not reviewed by anyone.` });
  const selfApproved = fixes.filter((f) => f.asked && f.asked === f.decided);
  if (selfApproved.length) findings.push({ severity: 'high', text: `${selfApproved.length} ${selfApproved.length === 1 ? 'change was' : 'changes were'} approved by the person who asked.` });
  const byHand = fixes.filter((f) => f.status === 'by_hand');
  if (byHand.length) findings.push({ severity: 'medium', text: `${byHand.length} approved ${byHand.length === 1 ? 'change was' : 'changes were'} run by hand outside Hex; keep the evidence.` });
  const loginSupers = privileged.filter((p) => p.super && p.canSignIn);
  const perDb = loginSupers.reduce((m, p) => { m[p.db] = (m[p.db] || 0) + 1; return m; }, {});
  for (const [db, n] of Object.entries(perDb)) if (n > 2) findings.push({ severity: 'medium', text: `${db} has ${n} superuser accounts that can sign in.` });
  const failed = sec.filter((s) => s.kind === 'failed_logins');
  if (framework === 'PCI' && failed.length) findings.push({ severity: 'medium', text: `${failed.length} bursts of failed sign-ins (requirement 8: check for guessing).` });
  // a structure change with no release recorded on that database in the day before it
  const releases = await many("SELECT target_id, at FROM mon_events WHERE target_id = ANY($1) AND kind = 'deploy' AND at >= $2::date - 1 AND at < $3", [ids, from, end]);
  const unexplained = schema.filter((c) => !releases.some((e) => e.target_id === c.target_id && new Date(e.at) <= new Date(c.at) && new Date(c.at) - new Date(e.at) < 86400e3));
  if (unexplained.length) findings.push({ severity: 'medium', text: `${unexplained.length} structure ${unexplained.length === 1 ? 'change' : 'changes'} with no release recorded the day before (${[...new Set(unexplained.map((c) => `${names[c.target_id]}: ${c.object}`))].slice(0, 3).join('; ')}): check each had an approved change request.` });
  return {
    framework, frameworkName: FRAMEWORKS[framework]?.name || framework, about: FRAMEWORKS[framework]?.about || '', from, to, generatedAt: new Date(),
    databases: ts.map((t) => ({ id: t.id, name: t.name, engine: t.engine, tags: t.tags })),
    summary: { privilegeChanges: privChanges.length, unreviewed: unreviewed.length, privileged: privileged.length, failedSignInBursts: failed.length, newClients: sec.filter((s) => s.kind === 'new_client').length,
      changesApproved: fixes.filter((f) => ['done', 'approved', 'by_hand', 'running', 'failed'].includes(f.status)).length, schemaChanges: schema.length, releases: events.filter((e) => e.kind === 'deploy').length },
    findings,
    privilegeChanges: privChanges.map((s) => ({ at: s.at, db: names[s.target_id], kind: s.kind, title: s.title, detail: s.detail, severity: s.severity, reviewedBy: s.reviewer || null, reviewedAt: s.reviewed_at })),
    privileged,
    signIns: failed.map((s) => ({ at: s.at, db: names[s.target_id], title: s.title, detail: s.detail, reviewedBy: s.reviewer || null })),
    changes: fixes.map((f) => ({ id: f.id, db: names[f.target_id], kind: f.kind, sql: f.sql, reason: f.reason, status: f.status, askedBy: f.asked, askedAt: f.requested_at, approvedBy: f.decided, approvedAt: f.decided_at, ranAt: f.ran_at })),
    schema: schema.map((c) => ({ at: c.at, db: names[c.target_id], kind: c.kind, object: c.object, detail: c.detail })),
    events: events.map((e) => ({ at: e.at, db: names[e.target_id], kind: e.kind, title: e.title, source: e.source })),
    reviews: reviews.map((r) => ({ id: r.id, from: r.period_from, to: r.period_to, signer: r.signer, at: r.signed_at, note: r.note, summary: r.summary })),
  };
}
const csvCell = (v) => { const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` : s; };
export const toCsv = (rows, cols) => [cols.map(([, h]) => h).join(','), ...rows.map((r) => cols.map(([k]) => csvCell(r[k])).join(','))].join('\n');

// ======================================================================= cost and rightsizing
export async function costSettings() {
  const v = (await one("SELECT value FROM app_settings WHERE key = 'cost'"))?.value || {};
  return { creditPrice: Number(v.creditPrice || 3), currency: v.currency || 'USD' };
}
const monthStart = (m) => new Date(`${m}-01T00:00:00Z`);
const nextMonth = (m) => { const d = monthStart(m); d.setUTCMonth(d.getUTCMonth() + 1); return d; };

/** Snowflake spend from its credits-per-hour readings, priced at the contract's price per credit. */
async function snowflakeCost(targetId, month, price) {
  const r = await one(`SELECT coalesce(sum(avg), 0) AS credits FROM mon_points_hourly WHERE target_id = $1 AND metric = 'credits_per_hour' AND hour >= $2 AND hour < $3`, [targetId, monthStart(month), nextMonth(month)]);
  return Number(r.credits) * price;
}

/** Pull Azure spend for every cloud account and put it against the databases discovery matched. */
export async function syncAzureCosts(month) {
  let n = 0;
  for (const a of await many("SELECT * FROM mon_cloud_accounts WHERE provider = 'azure' AND NOT sample")) {
    const rows = await azureCosts({ tenant: a.tenant, clientId: a.client_id, secret: await open(a.secret), subscription: a.scope, from: monthStart(month), to: new Date(Math.min(nextMonth(month) - 1, Date.now())) });
    const found = await many("SELECT target_id, lower(detail->>'resourceId') AS rid FROM mon_discovered WHERE target_id IS NOT NULL AND detail ? 'resourceId'");
    for (const f of found) {
      const amount = rows.filter((r) => r.resourceId === f.rid || r.resourceId.startsWith(f.rid + '/')).reduce((s, r) => s + r.amount, 0);
      if (!amount) continue;
      await q(`INSERT INTO mon_costs (target_id, month, source, amount, currency, detail) VALUES ($1, $2::date, 'azure', $3, $4, 'Azure Cost Management') ON CONFLICT (target_id, month, source) DO UPDATE SET amount = $3, currency = $4, updated_at = now()`,
        [f.target_id, `${month}-01`, amount, rows[0]?.currency || 'USD']);
      n++;
    }
  }
  return n;
}

/** Usage over the last 30 days from the hourly roll-ups: average and 95th percentile. */
async function usage(targetId) {
  const r = await many(`SELECT metric, avg(avg) AS avg, percentile_cont(0.95) WITHIN GROUP (ORDER BY max) AS p95, count(*)::int AS hours FROM mon_points_hourly
    WHERE target_id = $1 AND hour > now() - interval '30 days' AND metric IN ('cpu_pct', 'host_cpu_pct', 'connections_pct', 'db_size_bytes', 'tps', 'queries_per_sec', 'warehouses_running', 'queued_queries', 'host_mem_pct') GROUP BY 1`, [targetId]);
  return Object.fromEntries(r.map((x) => [x.metric, { avg: Number(x.avg), p95: Number(x.p95), hours: x.hours }]));
}
export function hintsFor(t, U, cost) {
  const out = [];
  const cpu = U.cpu_pct || U.host_cpu_pct;
  if (cpu && cpu.hours >= 24 * 7) {
    if (cpu.p95 < 20 && (!U.connections_pct || U.connections_pct.p95 < 40)) out.push({ kind: 'smaller', saving: cost ? Math.round(cost * 0.4) : null, text: `CPU peaks at ${Math.round(cpu.p95)}% (95th percentile, 30 days)${U.connections_pct ? ` and connections at ${Math.round(U.connections_pct.p95)}%` : ''}. A smaller size would likely do.` });
    if (cpu.p95 > 85) out.push({ kind: 'bigger', text: `CPU peaks at ${Math.round(cpu.p95)}%. It’s running hot: a bigger size before it slows down, or tune the heaviest queries first.` });
  }
  if (t.options?.storageLimitGb && U.db_size_bytes) {
    const used = U.db_size_bytes.avg / 1024 ** 3, pct = (100 * used) / t.options.storageLimitGb;
    if (pct < 35 && t.options.storageLimitGb >= 100) out.push({ kind: 'storage', text: `Uses ${Math.round(used)} GB of ${t.options.storageLimitGb} GB allocated (${Math.round(pct)}%). Storage could be reduced where the platform allows.` });
  }
  if (t.engine === 'snowflake' && U.warehouses_running && U.queued_queries) {
    if (U.warehouses_running.avg > 0.5 && U.queued_queries.p95 < 0.5) out.push({ kind: 'suspend', text: 'Warehouses run most of the time with nothing queuing. A shorter auto-suspend, or a smaller warehouse, would cut credits.' });
  }
  const tp = U.tps || U.queries_per_sec;
  if (t.role === 'replica' && tp && tp.p95 < 1) out.push({ kind: 'idle', text: 'This replica answers almost no queries. Check something still needs it.' });
  return out;
}

export async function costView({ month, scope = null }) {
  const S = await costSettings();
  const ts = (await many(`SELECT t.*, (SELECT data->>'role' FROM mon_snapshots s WHERE s.target_id = t.id AND s.kind = 'info') AS role FROM mon_targets t ORDER BY name`)).filter((t) => inScope(scope, t.id));
  const costs = await many('SELECT * FROM mon_costs WHERE month = $1::date', [`${month}-01`]);
  const pm = new Date(monthStart(month)); pm.setUTCMonth(pm.getUTCMonth() - 1);
  const prev = await many('SELECT target_id, sum(amount) AS amount FROM mon_costs WHERE month = $1::date GROUP BY 1', [pm.toISOString().slice(0, 10)]);
  const items = [];
  for (const t of ts) {
    const mine = costs.filter((c) => c.target_id === t.id).map((c) => ({ source: c.source, amount: Number(c.amount), currency: c.currency, detail: c.detail }));
    if (t.engine === 'snowflake' && !mine.some((c) => c.source === 'snowflake')) { const a = await snowflakeCost(t.id, month, S.creditPrice); if (a) mine.push({ source: 'snowflake', amount: a, currency: S.currency, detail: `credits × ${S.creditPrice} ${S.currency}` }); }
    const total = mine.reduce((s, c) => s + c.amount, 0);
    const U = await usage(t.id);
    const before = prev.find((p) => p.target_id === t.id);
    items.push({ id: t.id, name: t.name, engine: t.engine, sample: t.mode === 'sample', role: t.role, costs: mine, total, previous: before ? Number(before.amount) : null,
      usage: Object.fromEntries(Object.entries(U).map(([k, v]) => [k, { avg: v.avg, p95: v.p95 }])), hints: hintsFor(t, U, total) });
  }
  const total = items.reduce((s, i) => s + i.total, 0);
  return { month, currency: S.currency, creditPrice: S.creditPrice, total, savings: items.reduce((s, i) => s + i.hints.reduce((a, h) => a + (h.saving || 0), 0), 0), items };
}

// ======================================================================= mobile push
let pushOverride = null;
export const setPushSender = (fn) => { pushOverride = fn; };

/** The VAPID keys that identify this Hex to browsers' push services. Made once; the private key is sealed. */
export async function vapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  const v = (await one("SELECT value FROM app_settings WHERE key = 'vapid'"))?.value;
  if (v?.publicKey && v?.sealed) return { publicKey: v.publicKey, privateKey: await open(v.sealed) };
  const wp = (await import('web-push')).default;
  const k = wp.generateVAPIDKeys();
  await q("INSERT INTO app_settings (key, value) VALUES ('vapid', $1) ON CONFLICT (key) DO NOTHING", [JSON.stringify({ publicKey: k.publicKey, sealed: await seal(k.privateKey) })]);
  return vapidKeys();
}

/** A token that lets one person acknowledge one incident from a notification, for 12 hours. */
const ackSecret = async () => crypto.createHash('sha256').update('hex-push-ack|' + (await vapidKeys()).privateKey).digest();
export async function ackToken(incidentId, userId, ttlSec = 12 * 3600) {
  const body = Buffer.from(JSON.stringify({ i: incidentId, u: userId, e: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  return `${body}.${crypto.createHmac('sha256', await ackSecret()).update(body).digest('base64url')}`;
}
async function readAck(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', await ackSecret()).update(body).digest('base64url');
  if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const v = JSON.parse(Buffer.from(body, 'base64url').toString());
  return v.e > Date.now() / 1000 ? v : null;
}

const SEV = { info: 0, warning: 1, critical: 2 };
/** Push an alert to each of these people's phones and browsers, if they get pushes at this severity. */
export async function deliverPush(userIds, a) {
  if (!userIds.length || a.event === 'cleared' && a.severity !== 'critical') return 0;
  const subs = await many(`SELECT s.*, coalesce(p.push_min, 'critical') AS push_min FROM mon_push_subs s LEFT JOIN mon_user_prefs p ON p.user_id = s.user_id WHERE s.user_id = ANY($1)`, [userIds]);
  if (!subs.length) return 0;
  const K = await vapidKeys();
  const wp = pushOverride ? null : (await import('web-push')).default;
  let sent = 0;
  for (const s of subs) {
    if ((SEV[a.severity] ?? 1) < SEV[s.push_min] && a.event !== 'test') continue;
    const canAck = a.incidentId && a.event === 'opened' && await one(`SELECT 1 FROM users u LEFT JOIN user_access x ON x.user_id = u.id AND x.area = 'hex' WHERE u.id = $1 AND (u.is_admin OR x.role IN ('analyst', 'dba'))`, [s.user_id]);
    const payload = JSON.stringify({ title: `${a.event === 'cleared' ? 'Cleared' : a.severity === 'critical' ? 'Critical' : a.severity === 'warning' ? 'Warning' : 'Hex'}: ${a.title}`.slice(0, 120),
      body: String(a.body || (a.target ? a.target.name : '')).slice(0, 240), url: a.incidentId ? `/hex/incidents/${a.incidentId}` : '/hex/notifications', tag: a.incidentId ? `hex-${a.incidentId}` : 'hex',
      ack: canAck ? await ackToken(a.incidentId, s.user_id) : null, severity: a.severity });
    try {
      if (pushOverride) await pushOverride(s, payload);
      else await wp.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600, urgency: a.severity === 'critical' ? 'high' : 'normal',
        vapidDetails: { subject: process.env.VAPID_SUBJECT || `mailto:${process.env.MAIL_FROM || 'hex@localhost'}`, publicKey: K.publicKey, privateKey: K.privateKey } });
      await q('UPDATE mon_push_subs SET last_ok = now(), failures = 0 WHERE id = $1', [s.id]);
      await q("INSERT INTO mon_deliveries (channel, event, title, status, user_id, incident_id) VALUES ('push', $1, $2, 'sent', $3, $4)", [a.event, a.title.slice(0, 200), s.user_id, a.incidentId || null]).catch(() => {});
      sent++;
    } catch (e) {
      // 404 and 410: the browser unsubscribed or the phone was reset; forget it
      if ([404, 410].includes(e.statusCode)) await q('DELETE FROM mon_push_subs WHERE id = $1', [s.id]);
      else await q('UPDATE mon_push_subs SET failures = failures + 1 WHERE id = $1', [s.id]);
      await q("INSERT INTO mon_deliveries (channel, event, title, status, user_id, incident_id, error) VALUES ('push', $1, $2, 'failed', $3, $4, $5)", [a.event, a.title.slice(0, 200), s.user_id, a.incidentId || null, String(e.message || e).slice(0, 300)]).catch(() => {});
    }
  }
  return sent;
}

// ======================================================================= routes
export default async function governRoutes(app, { member, analyst, dba }) {
  // ---- schema history
  app.get('/api/schema', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const rows = (await many(`SELECT t.id, t.name, t.engine, (SELECT at FROM mon_snapshots s WHERE s.target_id = t.id AND s.kind = 'schema') AS at,
        (SELECT count(*)::int FROM mon_schema_changes c WHERE c.target_id = t.id AND c.at > now() - interval '30 days') AS changes30,
        (SELECT max(at) FROM mon_schema_changes c WHERE c.target_id = t.id) AS last_change
      FROM mon_targets t ORDER BY t.name`)).filter((t) => inScope(scope, t.id));
    const recent = await many(`SELECT c.target_id, t.name AS db, c.at, c.kind, c.object, c.detail FROM mon_schema_changes c JOIN mon_targets t ON t.id = c.target_id
      WHERE c.at > now() - interval '30 days' ORDER BY c.at DESC LIMIT 400`);
    const daily = await many(`SELECT g.d, coalesce(c.n, 0)::int AS n FROM generate_series(date_trunc('day', now() - interval '89 days'), date_trunc('day', now()), interval '1 day') AS g(d)
      LEFT JOIN (SELECT date_trunc('day', at) AS d, count(*) AS n FROM mon_schema_changes WHERE at > now() - interval '90 days' AND ($1::int[] IS NULL OR target_id = ANY($1)) GROUP BY 1) c ON c.d = g.d ORDER BY 1`, [scope]);
    return { databases: rows.map((r) => ({ id: r.id, name: r.name, engine: r.engine, snapshotAt: r.at, changes30: r.changes30, lastChange: r.last_change })),
      recent: recent.filter((r) => inScope(scope, r.target_id)).map((r) => ({ targetId: r.target_id, db: r.db, at: r.at, kind: r.kind, object: r.object, detail: r.detail })), daily };
  });
  app.get('/api/schema/:id', { preHandler: member }, async (req) => {
    const id = Number(req.params.id) || 0;
    await assertTarget(req, id);
    const t = await one('SELECT id, name, engine FROM mon_targets WHERE id = $1', [id]);
    if (!t) throw notFound();
    return { target: t, ...(await schemaView(id, 365)) };
  });

  // ---- compliance
  const reportArgs = async (req) => {
    const b = parse(z.object({ framework: z.enum(['SOX', 'PCI']).default('SOX'), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), targets: z.string().optional() }), req.query);
    if (b.to < b.from) throw badRequest('The period ends before it starts.');
    const scope = await scopeFor(req);
    let ids = b.targets ? b.targets.split(',').map(Number).filter(Boolean) : (await many('SELECT id FROM mon_targets WHERE $1 = ANY(tags)', [b.framework])).map((r) => r.id);
    ids = ids.filter((id) => inScope(scope, id));
    return { ...b, ids };
  };
  app.get('/api/compliance', { preHandler: analyst }, async (req) => {
    const b = await reportArgs(req);
    const tagged = await many("SELECT id, name, tags FROM mon_targets WHERE tags && ARRAY['SOX', 'PCI'] ORDER BY name");
    return { frameworks: FRAMEWORKS, tagged: tagged.map((t) => ({ id: t.id, name: t.name, tags: t.tags })), report: b.ids.length ? await complianceReport({ framework: b.framework, from: b.from, to: b.to, targetIds: b.ids }) : null };
  });
  app.get('/api/compliance/csv', { preHandler: analyst }, async (req, reply) => {
    const b = await reportArgs(req);
    const r = await complianceReport({ framework: b.framework, from: b.from, to: b.to, targetIds: b.ids });
    const kind = String(req.query.part || 'privileges');
    const parts = {
      privileges: [r.privilegeChanges, [['at', 'When'], ['db', 'Database'], ['kind', 'Kind'], ['title', 'What'], ['detail', 'Detail'], ['reviewedBy', 'Reviewed by'], ['reviewedAt', 'Reviewed at']]],
      accounts: [r.privileged, [['db', 'Database'], ['name', 'Account'], ['super', 'Superuser'], ['createrole', 'Can create roles'], ['canSignIn', 'Can sign in'], ['asOf', 'As of']]],
      changes: [r.changes, [['askedAt', 'Asked'], ['db', 'Database'], ['kind', 'Change'], ['sql', 'Statement'], ['askedBy', 'Asked by'], ['approvedBy', 'Approved by'], ['approvedAt', 'Approved'], ['ranAt', 'Ran'], ['status', 'Status']]],
      schema: [r.schema, [['at', 'When'], ['db', 'Database'], ['kind', 'Change'], ['object', 'Object'], ['detail', 'Detail']]],
    };
    if (!parts[kind]) throw notFound();
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="hex-${b.framework}-${kind}-${b.from}-to-${b.to}.csv"`);
    await logActivity(req, 'Hex', 'Downloaded a compliance report', `${b.framework} ${kind}, ${b.from} to ${b.to}`);
    return toCsv(...parts[kind]);
  });
  app.post('/api/compliance/sign', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ framework: z.enum(['SOX', 'PCI']), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), targetIds: z.array(z.coerce.number().int()).min(1), note: z.string().max(2000).default('') }), req.body);
    const r = await complianceReport({ framework: b.framework, from: b.from, to: b.to, targetIds: b.targetIds });
    const x = await one('INSERT INTO mon_compliance_reviews (framework, period_from, period_to, target_ids, summary, note, signed_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [b.framework, b.from, b.to, b.targetIds, JSON.stringify({ ...r.summary, findings: r.findings.length }), b.note, req.user.id]);
    await logActivity(req, 'Hex', 'Signed off a compliance review', `${b.framework} ${b.from} to ${b.to}`, r.summary);
    return { id: x.id };
  });
  app.put('/api/monitor/targets/:id/tags', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ tags: z.array(z.string().trim().min(1).max(30)).max(12) }), req.body);
    const t = await one('UPDATE mon_targets SET tags = $2 WHERE id = $1 RETURNING name', [Number(req.params.id) || 0, [...new Set(b.tags.map((x) => (/^(sox|pci)$/i.test(x) ? x.toUpperCase() : x)))]]);
    if (!t) throw notFound();
    await logActivity(req, 'Hex', 'Changed a database’s tags', `${t.name}: ${b.tags.join(', ')}`);
    return { ok: true };
  });

  // ---- cost
  app.get('/api/costs', { preHandler: member }, async (req) => {
    const b = parse(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }), req.query);
    const month = b.month || new Date().toISOString().slice(0, 7);
    const v = await costView({ month, scope: await scopeFor(req) });
    const trend = await many(`SELECT to_char(month, 'YYYY-MM') AS m, sum(amount) AS amount FROM mon_costs WHERE month > (now() - interval '12 months') GROUP BY 1 ORDER BY 1`);
    return { ...v, trend: trend.map((t) => ({ month: t.m, amount: Number(t.amount) })), azure: (await one("SELECT count(*)::int AS n FROM mon_cloud_accounts WHERE provider = 'azure' AND NOT sample")).n };
  });
  app.put('/api/costs/:targetId', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), amount: z.coerce.number().min(0).max(1e9), currency: z.string().length(3).default('USD'), detail: z.string().max(200).default('') }), req.body);
    const t = await one('SELECT name FROM mon_targets WHERE id = $1', [Number(req.params.targetId) || 0]);
    if (!t) throw notFound();
    await q(`INSERT INTO mon_costs (target_id, month, source, amount, currency, detail) VALUES ($1, $2, 'manual', $3, $4, $5) ON CONFLICT (target_id, month, source) DO UPDATE SET amount = $3, currency = $4, detail = $5, updated_at = now()`,
      [Number(req.params.targetId), `${b.month}-01`, b.amount, b.currency.toUpperCase(), b.detail]);
    await logActivity(req, 'Hex', 'Entered a database’s monthly cost', `${t.name}: ${b.amount} ${b.currency} for ${b.month}`);
    return { ok: true };
  });
  app.post('/api/costs/sync', { preHandler: dba }, async (req) => {
    const month = new Date().toISOString().slice(0, 7);
    try { return { updated: await syncAzureCosts(month) }; } catch (e) { throw badRequest(e.message); }
  });
  app.put('/api/costs/settings', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins change cost settings.');
    const b = parse(z.object({ creditPrice: z.coerce.number().min(0).max(100), currency: z.string().length(3) }), req.body);
    await q(`INSERT INTO app_settings (key, value, updated_by) VALUES ('cost', $1, $2) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now(), updated_by = $2`, [JSON.stringify({ ...b, currency: b.currency.toUpperCase() }), req.user.id]);
    return costSettings();
  });

  // ---- mobile push
  app.get('/api/push/key', { preHandler: member }, async (req) => ({ publicKey: (await vapidKeys()).publicKey,
    devices: (await many('SELECT id, label, created_at, last_ok, failures FROM mon_push_subs WHERE user_id = $1 ORDER BY created_at', [req.user.id])).map((d) => ({ id: d.id, label: d.label, createdAt: d.created_at, lastOk: d.last_ok, failures: d.failures })),
    min: (await one('SELECT push_min FROM mon_user_prefs WHERE user_id = $1', [req.user.id]))?.push_min || 'critical' }));
  app.post('/api/push/subscribe', { preHandler: member }, async (req) => {
    const b = parse(z.object({ endpoint: z.string().url().max(2000), keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }), label: z.string().max(100).default('') }), req.body);
    if (!/^https:\/\//.test(b.endpoint)) throw badRequest('That isn’t a push service address.');
    await q(`INSERT INTO mon_push_subs (user_id, endpoint, p256dh, auth, label) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4, label = $5, failures = 0`,
      [req.user.id, b.endpoint, b.keys.p256dh, b.keys.auth, b.label || String(req.headers['user-agent'] || '').slice(0, 100)]);
    return { ok: true };
  });
  app.delete('/api/push/devices/:id', { preHandler: member }, async (req) => {
    await q('DELETE FROM mon_push_subs WHERE id = $1 AND user_id = $2', [Number(req.params.id) || 0, req.user.id]);
    return { ok: true };
  });
  app.put('/api/push/settings', { preHandler: member }, async (req) => {
    const b = parse(z.object({ min: z.enum(['critical', 'warning']) }), req.body);
    await q('INSERT INTO mon_user_prefs (user_id, push_min) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET push_min = $2, updated_at = now()', [req.user.id, b.min]);
    return { ok: true };
  });
  app.post('/api/push/test', { preHandler: member }, async (req) => {
    const n = await deliverPush([req.user.id], { event: 'test', severity: 'critical', title: 'Test from Hex', body: 'Push notifications reach this device.' });
    if (!n) throw badRequest('No device got it. Allow notifications on this device first.');
    return { sent: n };
  });
}

/** Acknowledge from a notification's button. Outside the session (the phone may be locked), so the signed token is the proof; POST only. */
export async function pushAckRoute(app) {
  app.post('/api/push/ack', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const t = await readAck(req.body?.token);
    if (!t) throw unauthorized('That button has expired. Open the incident in Hex to acknowledge it.');
    const u = await one(`SELECT u.id, u.name FROM users u LEFT JOIN user_access x ON x.user_id = u.id AND x.area = 'hex' WHERE u.id = $1 AND u.status = 'active' AND (u.is_admin OR x.role IN ('analyst', 'dba'))`, [t.u]);
    if (!u) throw forbidden('You can’t acknowledge incidents in Hex any more.');
    const i = await one('SELECT * FROM mon_incidents WHERE id = $1', [t.i]);
    if (!i) throw notFound();
    if (i.status !== 'open') return { ok: true, already: i.status };
    await q("UPDATE mon_incidents SET status = 'acknowledged', ack_at = now(), ack_by = $2, assigned_to = coalesce(assigned_to, $2) WHERE id = $1 AND status = 'open'", [i.id, u.id]);
    await q("INSERT INTO mon_incident_events (incident_id, user_id, kind, text) VALUES ($1, $2, 'acknowledged', 'From a push notification')", [i.id, u.id]);
    await logActivity({ user: u, ip: req.ip, headers: req.headers }, 'Hex', 'Acknowledged an incident', i.title, { via: 'push' }).catch(() => {});
    return { ok: true };
  });
}
