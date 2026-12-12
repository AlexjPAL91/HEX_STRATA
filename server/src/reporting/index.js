// Reporting suite: every dataset is a report; run one, a module's pack, or a custom report; schedule and deliver them.
import { z } from 'zod';
import { DateTime } from 'luxon';
import ExcelJS from 'exceljs';
import { q, one, many, tx } from '../db.js';
import { config } from '../config.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { accessFor, requireAdmin } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { formatValue } from '../lib/format.js';
import { tablePdf } from '../lib/pdf.js';
import { allDatasets, datasetById, moduleById } from '../modules/registry.js';
import { runDataset } from '../core/datasets.js';
import { sendMail } from '../core/mail.js';

const MAX_ROWS = 10000;

/** Apply a custom report spec { columns, filter: { key, value }, group, sort: { key, dir } } to dataset output. */
export function applySpec(out, spec = {}) {
  const keys = new Set(out.columns.map((c) => c.key));
  let rows = out.rows;
  if (spec.filter?.key && keys.has(spec.filter.key) && spec.filter.value !== undefined && spec.filter.value !== '') rows = rows.filter((r) => String(r[spec.filter.key] ?? '') === String(spec.filter.value));
  if (spec.group && keys.has(spec.group)) {
    const col = out.columns.find((c) => c.key === spec.group), cnt = new Map();
    for (const r of rows) { const k = r[spec.group] ?? '—'; cnt.set(k, (cnt.get(k) || 0) + 1); }
    const g = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ [spec.group]: k, rows: n }));
    return { ...out, columns: [col, { key: 'rows', label: 'Rows', type: 'number' }], rows: g, grouped: true };
  }
  if (spec.sort?.key && keys.has(spec.sort.key)) {
    const d = spec.sort.dir === 'desc' ? -1 : 1, k = spec.sort.key;
    rows = [...rows].sort((a, b) => { const x = a[k], y = b[k]; if (x === y) return 0; if (x === null || x === undefined) return 1; if (y === null || y === undefined) return -1; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * d; });
  }
  const cols = spec.columns?.length ? out.columns.filter((c) => spec.columns.includes(c.key)) : out.columns;
  return { ...out, columns: cols, rows };
}

/** Run reports as a person, returning snapshots { key, name, area, columns, statusLabels, rows }. */
async function produce(user, keys) {
  const access = await accessFor(user);
  const out = [];
  for (const key of keys) {
    let ds, spec = null, name;
    if (key.startsWith('custom:')) {
      const cr = await one('SELECT * FROM report_custom WHERE id = $1', [key.slice(7)]);
      if (!cr) continue;
      ds = datasetById(cr.dataset); spec = cr.spec; name = cr.name;
    } else { ds = datasetById(key); name = ds?.name; }
    if (!ds || !access[ds.area]) continue;
    let r = await runDataset(ds, user, { limit: MAX_ROWS });
    if (spec) r = applySpec(r, spec);
    out.push({ key, name, area: ds.area, columns: r.columns, statusLabels: r.statusLabels, rows: r.rows });
  }
  return out;
}

/** Who gets a scheduled report. */
export async function recipients(kind, target) {
  if (kind === 'user') return many("SELECT id, name, email FROM users WHERE id = $1 AND status = 'active'", [target]);
  if (kind === 'group') return many("SELECT u.id, u.name, u.email FROM user_group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = $1 AND u.status = 'active'", [target]);
  if (kind === 'module') {
    const m = moduleById(target);
    if (!m) return [];
    if (m.id === 'core' || m.everyone) return many("SELECT id, name, email FROM users WHERE status = 'active'");
    if (m.id === 'admin') return many("SELECT id, name, email FROM users WHERE status = 'active' AND is_admin");
    return many("SELECT u.id, u.name, u.email FROM user_access a JOIN users u ON u.id = a.user_id WHERE a.area = $1 AND a.role <> 'none' AND u.status = 'active'", [target]);
  }
  return [];
}

/** Turn snapshots into a file to send or download. */
export async function exportRun(sections, format, title) {
  const fmt = (s) => s.rows.map((r) => s.columns.map((c) => formatValue(c, r, s.statusLabels)));
  if (format === 'csv') {
    const s = sections[0] || { columns: [], rows: [] };
    const cell = (v) => (/[",\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);
    const body = [s.columns.map((c) => cell(c.label)).join(','), ...fmt(s).map((r) => r.map(cell).join(','))].join('\r\n');
    return { buffer: Buffer.from('\uFEFF' + body, 'utf8'), mime: 'text/csv', ext: 'csv' };
  }
  if (format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Strata';
    for (const s of sections) {
      const ws = wb.addWorksheet(s.name.replace(/[\\/*?:[\]]/g, ' ').slice(0, 31) || 'Report');
      ws.addRow(s.columns.map((c) => c.label)).font = { bold: true };
      for (const r of s.rows) ws.addRow(s.columns.map((c) => (['money', 'number', 'percent'].includes(c.type) && r[c.key] !== null ? Number(r[c.key]) : formatValue(c, r, s.statusLabels))));
      ws.columns.forEach((col) => { col.width = 18; });
      ws.views = [{ state: 'frozen', ySplit: 1 }];
    }
    return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  }
  const when = DateTime.now().setZone(config.timezone).toFormat('LLL d, yyyy h:mm a');
  return { buffer: tablePdf(sections.map((s) => ({ title: s.name, subtitle: `${title} · ${s.rows.length} rows · produced ${when}`, columns: s.columns.map((c) => c.label), rows: fmt(s) }))), mime: 'application/pdf', ext: 'pdf' };
}

/** Produce a run, store it, and deliver it if it has recipients. Used by people and by the scheduler. */
export async function executeRun({ user, keys, name, area, kind, trigger, scheduleId = null, dest = { kind: 'axis' }, format = 'link' }) {
  const sections = await produce(user, keys);
  if (!sections.length) throw badRequest('None of these reports are available to you.');
  const people = dest.kind === 'axis' ? [] : await recipients(dest.kind, dest.target);
  const destText = dest.kind === 'axis' ? 'Kept in Strata' : `Sent to ${people.length} ${people.length === 1 ? 'person' : 'people'} and kept in Strata`;
  const run = await one(`INSERT INTO report_runs (kind, keys, name, area, trigger, schedule_id, dest_text, format, output, status, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id, created_at`,
    [kind, sections.map((s) => s.key), name, area, trigger, scheduleId, destText, format, JSON.stringify(sections), people.length ? 'delivered' : 'ready', user.id]);
  if (people.length) {
    const file = format !== 'link' ? await exportRun(sections, format, name) : null;
    const link = `${config.publicUrl}/core/reportRuns?run=${run.id}`;
    for (const p of people) {
      await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Reports', 'report', $2, $3, $4)", [p.id, `Report ready: ${name}`, `${sections.length} ${sections.length === 1 ? 'report' : 'reports'}`, `/core/reportRuns?run=${run.id}`]);
      const r = await sendMail({ to: p.email, subject: `Strata report: ${name}`, text: `Hi ${p.name},\n\nYour report “${name}” is ready (${sections.map((s) => `${s.name}: ${s.rows.length} rows`).join('; ')}).\n\nOpen it in Strata: ${link}\n`,
        attachments: file ? [{ filename: `${name.replace(/[^\w -]/g, '')}.${file.ext}`, content: file.buffer, contentType: file.mime }] : [] });
      await q('INSERT INTO report_deliveries (run_id, user_id, channel, status, sent_at) VALUES ($1, $2, $3, $4, now()) ON CONFLICT DO NOTHING', [run.id, p.id, 'email', r.status]);
    }
  }
  return { id: run.id, sections: sections.length, recipients: people.length };
}

/** When a schedule should next run, in its own time zone. */
export function nextRun(s, from = DateTime.now()) {
  const [hh, mm] = (s.time_of_day || '07:00').split(':').map(Number);
  let d = from.setZone(s.timezone || config.timezone).set({ hour: hh, minute: mm, second: 0, millisecond: 0 });
  const DAYS = { monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6, sunday: 7 };
  const ok = (x) => {
    if (x <= from) return false;
    if (s.freq === 'daily') return x.weekday <= 5 || s.day === 'every';
    if (s.freq === 'weekly') return x.weekday === (DAYS[s.day] || 1);
    if (s.day === 'last_business') { let e = x.endOf('month').startOf('day'); while (e.weekday > 5) e = e.minus({ days: 1 }); return x.hasSame(e, 'day'); }
    return x.day === Number(s.day || 1);
  };
  for (let i = 0; i < 400; i++) { if (ok(d)) return d.toUTC().toJSDate(); d = d.plus({ days: 1 }); }
  return null;
}

/** Scheduler: run whatever is due. Safe with several servers: rows are claimed with SKIP LOCKED. */
export async function tick(log = console) {
  const due = await tx(async (c) => {
    const rows = await c.many('SELECT * FROM report_schedules WHERE enabled AND next_run_at <= now() ORDER BY next_run_at LIMIT 20 FOR UPDATE SKIP LOCKED');
    for (const s of rows) await c.q('UPDATE report_schedules SET next_run_at = $2, last_run_at = now() WHERE id = $1', [s.id, nextRun(s)]);
    return rows;
  });
  for (const s of due) {
    try {
      const owner = await one('SELECT * FROM users WHERE id = $1', [s.owner_id]);
      const { keys, name, area } = await scheduleTarget(s);
      await executeRun({ user: owner, keys, name, area, kind: s.kind === 'pack' ? 'pack' : 'single', trigger: `Scheduled · ${s.freq} ${s.time_of_day}`, scheduleId: s.id, dest: { kind: s.dest_kind, target: s.dest_target }, format: s.format });
    } catch (e) {
      log.error?.(`scheduled report ${s.id} failed: ${e.message}`);
      await q("INSERT INTO report_runs (kind, keys, name, area, trigger, schedule_id, status, error, created_by) VALUES ('single', '{}', 'Scheduled report', 'admin', 'Scheduled', $1, 'failed', $2, $3)", [s.id, e.message, s.owner_id]);
    }
  }
  return due.length;
}
async function scheduleTarget(s) {
  if (s.kind === 'pack') { const m = moduleById(s.target); return { keys: allDatasets().filter((d) => d.area === s.target).map((d) => d.id), name: `${m?.name || s.target} pack`, area: s.target }; }
  if (s.kind === 'custom') { const cr = await one('SELECT * FROM report_custom WHERE id = $1', [s.target]); return { keys: ['custom:' + s.target], name: cr?.name || 'Custom report', area: datasetById(cr?.dataset)?.area || 'admin' }; }
  const ds = datasetById(s.target); return { keys: [s.target], name: ds?.name || s.target, area: ds?.area || 'admin' };
}

export default async function reportingRoutes(app) {
  app.get('/api/reports/library', async (req) => {
    const access = await accessFor(req.user);
    const reports = allDatasets().filter((d) => access[d.area]).map((d) => ({ key: d.id, name: d.name, area: d.area, description: d.description || '', columns: d.columns }));
    const custom = await many('SELECT id, name, dataset, spec, created_at FROM report_custom WHERE owner_id = $1 ORDER BY name', [req.user.id]);
    return { reports, custom: custom.filter((c) => access[datasetById(c.dataset)?.area]) };
  });

  app.post('/api/reports/run', async (req) => {
    const b = parse(z.object({ kind: z.enum(['single', 'pack', 'custom']), target: z.string().max(80) }), req.body);
    const access = await accessFor(req.user);
    let keys, name, area;
    if (b.kind === 'pack') { if (!access[b.target]) throw forbidden(); keys = allDatasets().filter((d) => d.area === b.target).map((d) => d.id); name = `${moduleById(b.target)?.name} pack`; area = b.target; }
    else if (b.kind === 'custom') { const cr = await one('SELECT * FROM report_custom WHERE id = $1 AND owner_id = $2', [b.target, req.user.id]); if (!cr) throw notFound(); keys = ['custom:' + cr.id]; name = cr.name; area = datasetById(cr.dataset)?.area || 'admin'; }
    else { const ds = datasetById(b.target); if (!ds) throw notFound(); keys = [ds.id]; name = ds.name; area = ds.area; }
    const r = await executeRun({ user: req.user, keys, name, area, kind: b.kind === 'pack' ? 'pack' : 'single', trigger: 'Run by ' + req.user.name });
    await logActivity(req, 'Reports', 'Ran a report', name);
    return r;
  });

  // Preview a custom report while building it, without saving
  app.post('/api/reports/preview', async (req) => {
    const b = parse(z.object({ dataset: z.string(), spec: z.record(z.any()).default({}) }), req.body);
    const ds = datasetById(b.dataset);
    if (!ds) throw notFound();
    if (!(await accessFor(req.user))[ds.area]) throw forbidden();
    const r = applySpec(await runDataset(ds, req.user, { limit: MAX_ROWS }), b.spec);
    return { ...r, total: r.rows.length, rows: r.rows.slice(0, 100) };
  });

  const specSchema = z.object({ columns: z.array(z.string()).max(50).optional(), filter: z.object({ key: z.string(), value: z.string() }).optional(), group: z.string().optional(), sort: z.object({ key: z.string(), dir: z.enum(['asc', 'desc']) }).optional() });
  app.post('/api/reports/custom', async (req) => {
    const b = parse(z.object({ name: z.string().min(1).max(120), dataset: z.string(), spec: specSchema }), req.body);
    const ds = datasetById(b.dataset);
    if (!ds || !(await accessFor(req.user))[ds.area]) throw forbidden();
    const r = await one('INSERT INTO report_custom (owner_id, name, dataset, spec) VALUES ($1, $2, $3, $4) RETURNING *', [req.user.id, b.name, b.dataset, b.spec]);
    await logActivity(req, 'Reports', 'Saved a custom report', b.name);
    return r;
  });
  app.put('/api/reports/custom/:id', async (req) => {
    const b = parse(z.object({ name: z.string().min(1).max(120), spec: specSchema }), req.body);
    const r = await one('UPDATE report_custom SET name = $3, spec = $4, updated_at = now() WHERE id = $1 AND owner_id = $2 RETURNING *', [req.params.id, req.user.id, b.name, b.spec]);
    if (!r) throw notFound();
    return r;
  });
  app.delete('/api/reports/custom/:id', async (req) => {
    const r = await one('DELETE FROM report_custom WHERE id = $1 AND owner_id = $2 RETURNING name', [req.params.id, req.user.id]);
    if (!r) throw notFound();
    await logActivity(req, 'Reports', 'Deleted a custom report', r.name);
    return { ok: true };
  });

  const canSeeRun = async (req, run) => run.created_by === req.user.id || req.user.is_admin || !!(await one('SELECT 1 FROM report_deliveries WHERE run_id = $1 AND user_id = $2', [run.id, req.user.id]));
  app.get('/api/reports/runs', async (req) => many(`SELECT r.id, r.kind, r.keys, r.name, r.area, r.trigger, r.dest_text, r.format, r.status, r.error, r.created_at, u.name AS by
    FROM report_runs r LEFT JOIN users u ON u.id = r.created_by WHERE $2 OR r.created_by = $1 OR EXISTS (SELECT 1 FROM report_deliveries d WHERE d.run_id = r.id AND d.user_id = $1) ORDER BY r.created_at DESC LIMIT 300`, [req.user.id, !!req.user.is_admin]));
  app.get('/api/reports/runs/:id', async (req) => {
    const r = await one('SELECT * FROM report_runs WHERE id = $1', [req.params.id]);
    if (!r || !(await canSeeRun(req, r))) throw notFound();
    return r;
  });
  app.get('/api/reports/runs/:id/export', async (req, reply) => {
    const f = parse(z.object({ format: z.enum(['pdf', 'xlsx', 'csv']), key: z.string().optional() }), req.query);
    const r = await one('SELECT * FROM report_runs WHERE id = $1', [req.params.id]);
    if (!r || !(await canSeeRun(req, r))) throw notFound();
    const secs = f.key ? r.output.filter((s) => s.key === f.key) : r.output;
    const file = await exportRun(secs, f.format, r.name);
    reply.header('Content-Type', file.mime).header('Content-Disposition', `attachment; filename="${encodeURIComponent(r.name)}.${file.ext}"`);
    return file.buffer;
  });

  // ---------- Schedules (admins) ----------
  const admin = { preHandler: requireAdmin };
  const schedBody = z.object({ kind: z.enum(['single', 'pack', 'custom']), target: z.string().max(80), freq: z.enum(['daily', 'weekly', 'monthly']), day: z.string().max(20).default(''),
    time_of_day: z.string().regex(/^\d{2}:\d{2}$/), timezone: z.string().max(60).default(config.timezone), dest_kind: z.enum(['axis', 'user', 'group', 'module']), dest_target: z.string().max(80).default(''),
    format: z.enum(['pdf', 'xlsx', 'csv', 'link']).default('pdf'), enabled: z.boolean().default(true) });
  const validTz = (tz) => DateTime.now().setZone(tz).isValid;
  app.get('/api/reports/schedules', admin, async () => {
    const rows = await many('SELECT s.*, u.name AS owner FROM report_schedules s LEFT JOIN users u ON u.id = s.owner_id ORDER BY s.created_at');
    for (const s of rows) { const t = await scheduleTarget(s); s.target_name = t.name; s.recipients = s.dest_kind === 'axis' ? 0 : (await recipients(s.dest_kind, s.dest_target)).length; }
    return rows;
  });
  app.get('/api/reports/recipients', admin, async (req) => {
    const f = parse(z.object({ kind: z.enum(['user', 'group', 'module']), target: z.string() }), req.query);
    return recipients(f.kind, f.target);
  });
  app.post('/api/reports/schedules', admin, async (req) => {
    const b = parse(schedBody, req.body);
    if (!validTz(b.timezone)) throw badRequest('Unknown time zone.');
    if (b.dest_kind !== 'axis' && !b.dest_target) throw badRequest('Pick who gets it.');
    const s = await one(`INSERT INTO report_schedules (owner_id, kind, target, freq, day, time_of_day, timezone, dest_kind, dest_target, format, enabled, next_run_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`, [req.user.id, b.kind, b.target, b.freq, b.day, b.time_of_day, b.timezone, b.dest_kind, b.dest_target, b.format, b.enabled, nextRun(b)]);
    await logActivity(req, 'Reports', 'Created a schedule', (await scheduleTarget(s)).name);
    return s;
  });
  app.put('/api/reports/schedules/:id', admin, async (req) => {
    const b = parse(schedBody, req.body);
    if (!validTz(b.timezone)) throw badRequest('Unknown time zone.');
    const s = await one(`UPDATE report_schedules SET kind = $2, target = $3, freq = $4, day = $5, time_of_day = $6, timezone = $7, dest_kind = $8, dest_target = $9, format = $10, enabled = $11, next_run_at = $12 WHERE id = $1 RETURNING *`,
      [req.params.id, b.kind, b.target, b.freq, b.day, b.time_of_day, b.timezone, b.dest_kind, b.dest_target, b.format, b.enabled, b.enabled ? nextRun(b) : null]);
    if (!s) throw notFound();
    await logActivity(req, 'Reports', 'Changed a schedule', s.id);
    return s;
  });
  app.delete('/api/reports/schedules/:id', admin, async (req) => {
    const s = await one('DELETE FROM report_schedules WHERE id = $1 RETURNING id', [req.params.id]);
    if (!s) throw notFound();
    await logActivity(req, 'Reports', 'Deleted a schedule', s.id);
    return { ok: true };
  });
  app.post('/api/reports/schedules/:id/run-now', admin, async (req) => {
    const s = await one('SELECT * FROM report_schedules WHERE id = $1', [req.params.id]);
    if (!s) throw notFound();
    const t = await scheduleTarget(s);
    const owner = await one('SELECT * FROM users WHERE id = $1', [s.owner_id]);
    const r = await executeRun({ user: owner, keys: t.keys, name: t.name, area: t.area, kind: s.kind === 'pack' ? 'pack' : 'single', trigger: 'Scheduled · run now', scheduleId: s.id, dest: { kind: s.dest_kind, target: s.dest_target }, format: s.format });
    await logActivity(req, 'Reports', 'Ran a schedule now', t.name);
    return r;
  });
}
