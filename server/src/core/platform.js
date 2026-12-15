// Signed-in person, preferences, notifications, datasets (table pages), files, and Admin: users, access, modules, groups, activity.
import { z } from 'zod';
import { q, one, many, tx } from '../db.js';
import { parse, notFound, badRequest, forbidden, conflict } from '../lib/errors.js';
import { accessFor, requireAdmin } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { MODULES, moduleById, datasetById } from '../modules/registry.js';
import { hashPassword, issuePasswordLink, checkPassword } from './auth.js';
import { sendMail } from './mail.js';
import { saveFile, readFile } from './storage.js';
import { runDataset } from './datasets.js';
import { emit } from './events.js';
import { offFor, trimNav } from './features.js';

/** The selector and menus for this person: only areas and modules they can open. */
export function navFor(access, off = new Set()) {
  return MODULES.filter((m) => access[m.id] && !m.hidden).map((m) => {
    const pages = Object.fromEntries(Object.entries(m.pages || {}).map(([id, p]) => [id, { ...p, area: m.id }]));
    const t = (m.id === 'hex' || m.id === 'admin') ? trimNav(m.id, m.nav, pages, off) : { nav: m.nav, pages };
    const landing = t.nav.length && !t.nav.some(([, items]) => items.some(([id]) => id === m.landing)) ? t.nav[0][1][0][0] : m.landing;
    return { id: m.id, name: m.name, code: m.code, kind: m.kind, landing, role: access[m.id], nav: t.nav, pages: t.pages };
  });
}

export default async function platformRoutes(app) {
  app.get('/api/me', async (req) => {
    const access = await accessFor(req.user);
    const p = await one('SELECT prefs, landing FROM preferences WHERE user_id = $1', [req.user.id]);
    const unread = (await one('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [req.user.id])).n;
    const off = await offFor(req.user, access);
    return { user: req.user, access, areas: navFor(access, off), prefs: p?.prefs || {}, landing: p?.landing || {}, unread };
  });

  app.put('/api/me/preferences', async (req) => {
    const prefs = parse(z.object({
      mode: z.enum(['light', 'dark', 'contrast', 'system']).optional(), scheme: z.string().max(30).optional(), texture: z.string().max(30).optional(),
      density: z.enum(['comfortable', 'compact']).optional(), width: z.enum(['full', 'centered']).optional(), menu: z.enum(['full', 'simple']).optional(),
      logoColor: z.enum(['auto', 'theme', 'original', 'same']).optional(), push: z.record(z.boolean()).optional(), sparkAutoListen: z.boolean().optional(), sparkSpeak: z.boolean().optional(), sidePinned: z.boolean().optional(),
    }).strict(), req.body);
    await q(`INSERT INTO preferences (user_id, prefs) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET prefs = preferences.prefs || $2, updated_at = now()`, [req.user.id, prefs]);
    return { ok: true };
  });

  // Landing page: where Hex opens, and which boards show on Pulse
  app.put('/api/me/landing', async (req) => {
    const body = parse(z.object({
      start: z.string().max(40).optional(),
      boards: z.array(z.object({ id: z.string().max(40), on: z.boolean(), width: z.enum(['full', 'half']), options: z.record(z.any()).optional() })).max(60).optional(),
    }).strict(), req.body);
    await q(`INSERT INTO preferences (user_id, landing) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET landing = $2, updated_at = now()`, [req.user.id, body]);
    return { ok: true };
  });

  app.get('/api/notifications', async (req) => many('SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200', [req.user.id]));
  app.post('/api/notifications/read', async (req) => {
    const body = parse(z.object({ ids: z.array(z.number().int()).max(500).optional(), all: z.boolean().optional() }), req.body);
    if (body.all) await q('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    else if (body.ids?.length) await q('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND id = ANY($2)', [req.user.id, body.ids]);
    return { ok: true };
  });

  // Table pages and reports share these
  app.get('/api/datasets/:id', async (req) => {
    const ds = datasetById(req.params.id);
    if (!ds) throw notFound();
    const access = await accessFor(req.user);
    if (!access[ds.area]) throw forbidden();
    const out = await runDataset(ds, req.user, { limit: Math.min(Number(req.query.limit) || 1000, 10000) });
    if (ds.editable) {
      const m = moduleById(ds.area);
      out.editable = true;
      out.canEdit = !!req.user.is_admin || (m.writeRoles || []).includes(access[ds.area]);
      out.statusOptions = ds.editable.status ? [...new Set(out.rows.map((r) => r[ds.editable.status]).filter(Boolean))] : [];
      const { getWorkflow } = await import('./workflows.js');
      const wf = ds.editable.status ? await getWorkflow(ds.id) : null;
      out.workflow = !!wf;
      if (wf) out.statusOptions = wf.states.map((x) => x.name);
      out.form = !!(wf && wf.form?.enabled);
    }
    return out;
  });

  // Add a row to, or change a row in, a table page that allows it (generated areas and modules)
  const editableDs = async (req) => {
    const ds = datasetById(req.params.id);
    if (!ds || !ds.editable) throw notFound();
    const access = await accessFor(req.user), m = moduleById(ds.area);
    if (!access[ds.area]) throw forbidden();
    if (!req.user.is_admin && !(m.writeRoles || []).includes(access[ds.area])) throw forbidden(`Your role in ${m.name} can read this but not change it.`);
    return ds;
  };
  app.post('/api/datasets/:id/rows', async (req) => {
    const ds = await editableDs(req);
    const { values } = parse(z.object({ values: z.record(z.string().max(2000)) }), req.body);
    const { getWorkflow } = await import('./workflows.js');
    const wf = ds.editable.status ? await getWorkflow(ds.id) : null;
    if (wf) values[ds.editable.status] = wf.states.find((x) => x.start).name;
    const cols = ds.editable.columns.filter((k) => values[k] !== undefined);
    if (!cols.length || !String(values[ds.editable.columns[0]] || '').trim()) throw badRequest(`${ds.columns[0].label} can’t be empty.`);
    const row = await one(`INSERT INTO ${ds.editable.table} (${cols.join(', ')}, created_by) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')}, $${cols.length + 1}) RETURNING *`, [...cols.map((k) => values[k].trim()), req.user.id]);
    await logActivity(req, moduleById(ds.area).name, 'Added a row', `${ds.name}: ${values[ds.editable.columns[0]]}`, { ref: `ds:${ds.id}#${row.id}` });
    emit({ type: 'row_added', dataset: ds.id, area: ds.area, row, user: req.user });
    return { id: row.id };
  });
  app.patch('/api/datasets/:id/rows/:rowId', async (req) => {
    const ds = await editableDs(req);
    const { values } = parse(z.object({ values: z.record(z.string().max(2000)) }), req.body);
    const cols = ds.editable.columns.filter((k) => values[k] !== undefined);
    if (!cols.length) throw badRequest('Nothing to change.');
    if (ds.editable.status && values[ds.editable.status] !== undefined) { const { getWorkflow } = await import('./workflows.js'); if (await getWorkflow(ds.id)) throw badRequest('This table has a workflow: change the status with its actions.'); }
    const before = await one(`SELECT * FROM ${ds.editable.table} WHERE id = $1`, [Number(req.params.rowId) || 0]);
    if (!before) throw notFound();
    const row = await one(`UPDATE ${ds.editable.table} SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [before.id, ...cols.map((k) => values[k])]);
    const changed = Object.fromEntries(cols.filter((k) => String(before[k]) !== String(values[k])).map((k) => [k, { from: before[k], to: values[k] }]));
    await logActivity(req, moduleById(ds.area).name, 'Changed a row', `${ds.name}: ${row[ds.editable.columns[0]]}`, { ref: `ds:${ds.id}#${row.id}`, changed });
    if (ds.editable.status && changed[ds.editable.status]) emit({ type: 'status_changed', dataset: ds.id, area: ds.area, row, from: before[ds.editable.status], user: req.user });
    return { ok: true };
  });

  // What a generated area's home page shows: each page with its row count, and what needs attention
  app.get('/api/modules/:id/summary', async (req) => {
    const m = moduleById(req.params.id);
    if (!m) throw notFound();
    const access = await accessFor(req.user);
    if (!access[m.id]) throw forbidden();
    const pages = [];
    for (const [, items] of m.nav) for (const [pid, name] of items) {
      const pg = m.pages[pid];
      if (!pg?.dataset) continue;
      const ds = m.datasets[pg.dataset];
      const n = (await one(`SELECT count(*)::int AS n FROM (${ds.sql}) x`)).n;
      pages.push({ id: pid, name, sub: pg.sub, rows: n });
    }
    const board = m.boards?.[0] ? await m.boards[0].load(req.user, {}) : { rows: [] };
    return { pages, attention: board.rows, dash: m.dashboard ? await m.dashboard() : null };
  });

  // Files
  app.post('/api/files', async (req) => {
    const part = await req.file();
    if (!part) throw badRequest('No file.');
    const buffer = await part.toBuffer();
    const f = await saveFile({ name: part.filename, mime: part.mimetype, buffer, userId: req.user.id });
    await logActivity(req, 'Core', 'Uploaded a file', f.name, { size: f.size });
    return { id: f.id, name: f.name, size: f.size, mime: f.mime };
  });
  app.get('/api/files/:id', async (req, reply) => {
    const f = await readFile(req.params.id);
    if (!f) throw notFound();
    // anyone signed in who can see a record linking to it may download; admins and the uploader always can
    // Vault files follow the document's category permissions; report outputs are open to anyone signed in;
    // anything else only to whoever uploaded it, and admins
    const doc = null; // no Document Vault in Hex
    const linked = doc || await one('SELECT 1 FROM report_runs WHERE file_id = $1', [f.id]);
    const rec = await one('SELECT ref FROM record_files WHERE file_id = $1 LIMIT 1', [f.id]);
    if (rec) { const { resolveRef } = await import('./collab.js'); const r = await resolveRef(rec.ref); const acc = await accessFor(req.user); if (r && acc[r.area]) { reply.header('Content-Type', f.mime).header('Content-Disposition', `attachment; filename="${encodeURIComponent(f.name)}"`); return f.buffer; } }
    if (!linked && f.uploaded_by !== req.user.id && !req.user.is_admin) throw forbidden();
    reply.header('Content-Type', f.mime).header('Content-Disposition', `attachment; filename="${encodeURIComponent(f.name)}"`);
    return f.buffer;
  });

  // ---------- Admin ----------
  const admin = { preHandler: requireAdmin };

  app.get('/api/admin/users', admin, async () => many(`SELECT u.id, u.email, u.name, u.title, u.plant, u.is_admin, u.status, u.last_login_at, u.created_at,
      coalesce(json_object_agg(a.area, a.role) FILTER (WHERE a.area IS NOT NULL), '{}') AS access
    FROM users u LEFT JOIN user_access a ON a.user_id = u.id GROUP BY u.id ORDER BY u.name`));

  const userBody = z.object({ email: z.string().email().max(200), name: z.string().min(1).max(120), title: z.string().max(120).default(''), plant: z.string().max(120).default(''), is_admin: z.boolean().default(false) });
  app.post('/api/admin/users', admin, async (req) => {
    const b = parse(userBody, req.body);
    if (await one('SELECT 1 FROM users WHERE lower(email) = lower($1)', [b.email])) throw conflict('Someone already has that email.');
    const { user, link } = await tx(async (c) => {
      const u = await c.one("INSERT INTO users (email, name, title, plant, is_admin, status) VALUES ($1, $2, $3, $4, $5, 'invited') RETURNING id, email, name", [b.email, b.name, b.title, b.plant, b.is_admin]);
      return { user: u, link: await issuePasswordLink(u.id, 'invite', c) };
    });
    await sendMail({ to: user.email, subject: 'You’ve been invited to Hex', text: `Hi ${user.name},\n\nYou’ve been given an Hex account. Set your password here (the link works for 7 days):\n${link}\n` });
    await logActivity(req, 'Platform', 'Invited a user', user.email);
    return { ...user, inviteLink: link };
  });

  app.patch('/api/admin/users/:id', admin, async (req) => {
    const b = parse(userBody.partial().extend({ status: z.enum(['active', 'suspended']).optional() }), req.body);
    if (req.params.id === req.user.id && (b.is_admin === false || b.status === 'suspended')) throw badRequest('You can’t remove your own admin rights or suspend yourself.');
    const fields = Object.keys(b);
    if (!fields.length) return { ok: true };
    const u = await one(`UPDATE users SET ${fields.map((f, i) => `${f} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING id, email, name, status, is_admin`, [req.params.id, ...fields.map((f) => b[f])]);
    if (!u) throw notFound();
    if (b.status === 'suspended') await q('DELETE FROM sessions WHERE user_id = $1', [u.id]);
    await logActivity(req, 'Platform', 'Changed a user', u.email, b);
    return u;
  });

  app.post('/api/admin/users/:id/reset', admin, async (req) => {
    const u = await one('SELECT id, email, name FROM users WHERE id = $1', [req.params.id]);
    if (!u) throw notFound();
    const link = await issuePasswordLink(u.id, 'reset', null);
    await q("UPDATE users SET status = CASE WHEN status = 'invited' THEN status ELSE 'needs_reset' END WHERE id = $1", [u.id]);
    await sendMail({ to: u.email, subject: 'Reset your Hex password', text: `Hi ${u.name},\n\nUse this link to set a new password (it works for 24 hours):\n${link}\n` });
    await logActivity(req, 'Platform', 'Sent a password reset', u.email);
    return { ok: true, link };
  });

  // Provisioning: one call sets a person's access to one area or module
  app.put('/api/admin/access/:userId/:area', admin, async (req) => {
    const m = moduleById(req.params.area);
    if (!m || m.id === 'core' || m.id === 'admin') throw badRequest('That area can’t be provisioned here.');
    const { role } = parse(z.object({ role: z.string().max(30) }), req.body);
    const roles = (m.roles || [{ id: 'member' }]).map((r) => r.id);
    if (role !== 'none' && roles.indexOf(role) < 0) throw badRequest(`${m.name} roles are: ${roles.join(', ')}.`);
    if (role === 'none') await q('DELETE FROM user_access WHERE user_id = $1 AND area = $2', [req.params.userId, m.id]);
    else await q(`INSERT INTO user_access (user_id, area, role, granted_by) VALUES ($1, $2, $3, $4)
      ON CONFLICT (user_id, area) DO UPDATE SET role = $3, granted_by = $4, granted_at = now()`, [req.params.userId, m.id, role, req.user.id]);
    const u = await one('SELECT email FROM users WHERE id = $1', [req.params.userId]);
    await logActivity(req, 'Platform', role === 'none' ? 'Removed access' : 'Gave access', u?.email || req.params.userId, { area: m.id, role });
    return { ok: true };
  });

  app.get('/api/admin/modules', admin, async () => {
    const st = Object.fromEntries((await many('SELECT id, enabled, updated_at FROM modules')).map((r) => [r.id, r]));
    const seats = Object.fromEntries((await many('SELECT area, count(*)::int AS n FROM user_access GROUP BY area')).map((r) => [r.area, r.n]));
    return MODULES.map((m) => ({ id: m.id, name: m.name, code: m.code, kind: m.kind, description: m.description || '', roles: m.roles || [], version: m.version || '1.0.0',
      enabled: m.kind === 'module' ? st[m.id]?.enabled !== false : true, seats: seats[m.id] || 0, everyone: !!m.everyone }));
  });
  app.put('/api/admin/modules/:id', admin, async (req) => {
    const m = moduleById(req.params.id);
    if (!m || m.kind !== 'module') throw badRequest('Only add-on modules can be switched off.');
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    await q(`INSERT INTO modules (id, enabled, updated_by) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET enabled = $2, updated_by = $3, updated_at = now()`, [m.id, enabled, req.user.id]);
    await logActivity(req, 'Platform', enabled ? 'Turned a module on' : 'Turned a module off', m.name);
    return { ok: true };
  });

  app.get('/api/admin/groups', admin, async () => many(`SELECT g.id, g.name, coalesce(json_agg(json_build_object('id', u.id, 'name', u.name)) FILTER (WHERE u.id IS NOT NULL), '[]') AS members
    FROM user_groups g LEFT JOIN user_group_members m ON m.group_id = g.id LEFT JOIN users u ON u.id = m.user_id GROUP BY g.id ORDER BY g.name`));
  app.post('/api/admin/groups', admin, async (req) => {
    const b = parse(z.object({ name: z.string().min(1).max(80), members: z.array(z.string().uuid()).max(5000).default([]) }), req.body);
    const g = await tx(async (c) => {
      const g2 = await c.one('INSERT INTO user_groups (name) VALUES ($1) RETURNING *', [b.name]);
      for (const id of b.members) await c.q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2)', [g2.id, id]);
      return g2;
    });
    await logActivity(req, 'Platform', 'Created a user group', b.name);
    return g;
  });
  app.put('/api/admin/groups/:id', admin, async (req) => {
    const b = parse(z.object({ name: z.string().min(1).max(80), members: z.array(z.string().uuid()).max(5000) }), req.body);
    await tx(async (c) => {
      const g = await c.one('UPDATE user_groups SET name = $2 WHERE id = $1 RETURNING id', [req.params.id, b.name]);
      if (!g) throw notFound();
      await c.q('DELETE FROM user_group_members WHERE group_id = $1', [g.id]);
      for (const id of b.members) await c.q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2)', [g.id, id]);
    });
    await logActivity(req, 'Platform', 'Changed a user group', b.name);
    return { ok: true };
  });
  app.delete('/api/admin/groups/:id', admin, async (req) => {
    const g = await one('DELETE FROM user_groups WHERE id = $1 RETURNING name', [req.params.id]);
    if (!g) throw notFound();
    await logActivity(req, 'Platform', 'Deleted a user group', g.name);
    return { ok: true };
  });

  app.get('/api/admin/activity', admin, async (req) => {
    const f = parse(z.object({ person: z.string().optional(), app: z.string().optional(), action: z.string().optional(), record: z.string().optional(), before: z.coerce.number().optional() }), req.query);
    const where = [], p = [];
    if (f.person) { p.push('%' + f.person + '%'); where.push(`(u.name ILIKE $${p.length} OR u.email ILIKE $${p.length})`); }
    if (f.app) { p.push(f.app); where.push(`a.app = $${p.length}`); }
    if (f.action) { p.push('%' + f.action + '%'); where.push(`a.action ILIKE $${p.length}`); }
    if (f.record) { p.push('%' + f.record + '%'); where.push(`a.record ILIKE $${p.length}`); }
    if (f.before) { p.push(f.before); where.push(`a.id < $${p.length}`); }
    return many(`SELECT a.id, a.at, a.app, a.action, a.record, a.details, a.ip, u.name AS person, u.email
      FROM activity a LEFT JOIN users u ON u.id = a.user_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT 200`, p);
  });
}

export { checkPassword, hashPassword };
