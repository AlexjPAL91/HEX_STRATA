// Record pages, comments with @mentions, and files on any record.
import { z } from 'zod';
import { one, many } from '../db.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { accessFor } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { moduleById, datasetById } from '../modules/registry.js';
import { saveFile } from './storage.js';
import { sendMail } from './mail.js';
import { config } from '../config.js';

/** Which area a record belongs to, and whether it exists. ref is "ds:<dataset>#<row>" or "<area>:<anything>". */
export async function resolveRef(ref) {
  const m = String(ref).match(/^ds:([a-z0-9_]+)#(\d+)$/);
  if (m) {
    const ds = datasetById(m[1]);
    if (!ds?.editable) return null;
    const row = await one(`SELECT * FROM ${ds.editable.table} WHERE id = $1`, [Number(m[2])]);
    return row ? { area: ds.area, ds, row } : null;
  }
  const a = String(ref).split(':')[0];
  return moduleById(a) && /^[a-z]+:[\w:#.-]{1,200}$/.test(ref) ? { area: a } : null;
}
async function mustSee(req, ref) {
  const r = await resolveRef(ref);
  if (!r) throw notFound('No such record.');
  const acc = await accessFor(req.user);
  if (!acc[r.area]) throw forbidden();
  return { ...r, access: acc };
}
const safeLink = (l) => (typeof l === 'string' && l.startsWith('/') && !l.startsWith('//') ? l.slice(0, 300) : '');

/** People named in a comment: "@[Name](uuid)" from the picker, or "@First Last" typed by hand. */
export async function findMentions(body) {
  const ids = new Set([...body.matchAll(/@\[[^\]]{1,80}\]\(([0-9a-f-]{36})\)/g)].map((m) => m[1]));
  const plain = [...body.replace(/@\[[^\]]*\]\([^)]*\)/g, '').matchAll(/@([A-Z][\w'-]+(?: [A-Z][\w'-]+)?)/g)].map((m) => m[1].toLowerCase());
  if (plain.length) for (const u of await many("SELECT id, lower(name) AS n, lower(split_part(name, ' ', 1)) AS f FROM users WHERE status = 'active'")) if (plain.includes(u.n) || plain.includes(u.f)) ids.add(u.id);
  return [...ids];
}

export default async function collabRoutes(app) {
  app.get('/api/people', async (req) => {
    const f = parse(z.object({ q: z.string().max(80).default('') }), req.query);
    return many(`SELECT id, name, title FROM users WHERE status = 'active' AND ($1 = '' OR name ILIKE '%' || $1 || '%') ORDER BY name LIMIT 20`, [f.q]);
  });

  // A record page: the row, its fields, what changed, files
  app.get('/api/records/:dataset/:rowId', async (req) => {
    const ref = `ds:${req.params.dataset}#${Number(req.params.rowId) || 0}`;
    const r = await mustSee(req, ref);
    const m = moduleById(r.ds.area);
    const statusOptions = r.ds.editable.status ? (await many(`SELECT DISTINCT ${r.ds.editable.status} AS s FROM ${r.ds.editable.table} WHERE ${r.ds.editable.status} <> '' ORDER BY 1`)).map((x) => x.s) : [];
    const history = await many(`SELECT a.at, a.action, a.details, coalesce(u.name, 'Automation') AS person FROM activity a LEFT JOIN users u ON u.id = a.user_id WHERE a.details->>'ref' = $1 ORDER BY a.id DESC LIMIT 100`, [ref]);
    const files = await many('SELECT f.id, f.name, f.size, f.mime, rf.added_at, u.name AS added_by FROM record_files rf JOIN files f ON f.id = rf.file_id LEFT JOIN users u ON u.id = rf.added_by WHERE rf.ref = $1 ORDER BY rf.added_at DESC', [ref]);
    const creator = r.row.created_by ? await one('SELECT name FROM users WHERE id = $1', [r.row.created_by]) : null;
    return { ref, area: r.ds.area, areaName: m.name, dataset: { id: req.params.dataset, name: r.ds.name, columns: r.ds.columns, status: r.ds.status },
      row: r.row, canEdit: !!req.user.is_admin || (m.writeRoles || []).includes(r.access[r.ds.area]), statusOptions, history, files, createdBy: creator?.name || 'Sample data', createdAt: r.row.created_at };
  });

  app.post('/api/records/files', async (req) => {
    const part = await req.file();
    if (!part) throw badRequest('No file.');
    const ref = String(part.fields?.ref?.value || '');
    await mustSee(req, ref);
    const f = await saveFile({ name: part.filename, mime: part.mimetype, buffer: await part.toBuffer(), userId: req.user.id });
    await one('INSERT INTO record_files (ref, file_id, added_by) VALUES ($1, $2, $3) RETURNING file_id', [ref, f.id, req.user.id]);
    await logActivity(req, 'Platform', 'Attached a file', f.name, { ref });
    return { id: f.id, name: f.name, size: f.size };
  });

  // Comments
  app.get('/api/comments', async (req) => {
    const { ref } = parse(z.object({ ref: z.string().max(240) }), req.query);
    await mustSee(req, ref);
    return many(`SELECT c.id, c.body, c.created_at, c.edited_at, c.user_id, u.name AS author, c.deleted_at IS NOT NULL AS deleted FROM comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.ref = $1 ORDER BY c.created_at`, [ref]);
  });
  app.post('/api/comments', async (req) => {
    const b = parse(z.object({ ref: z.string().max(240), link: z.string().max(300).default(''), body: z.string().trim().min(1).max(5000) }), req.body);
    const r = await mustSee(req, b.ref);
    const mentioned = (await findMentions(b.body)).filter((id) => id !== req.user.id);
    const c = await one('INSERT INTO comments (ref, area, link, user_id, body, mentions) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *', [b.ref, r.area, safeLink(b.link), req.user.id, b.body, mentioned]);
    const plain = b.body.replace(/@\[([^\]]+)\]\([^)]*\)/g, '@$1');
    const cantSee = [];
    for (const id of mentioned) {
      const u = await one('SELECT id, name, email, is_admin, status FROM users WHERE id = $1', [id]);
      if (!u || u.status !== 'active') continue;
      if (!(await accessFor(u))[r.area]) { cantSee.push(u.name); continue; }
      await one("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, $2, 'mention', $3, $4, $5) RETURNING id", [u.id, moduleById(r.area).name, `${req.user.name} mentioned you`, plain.slice(0, 300), safeLink(b.link)]);
      await sendMail({ to: u.email, subject: `${req.user.name} mentioned you in Strata`, text: `${plain}\n\nOpen it: ${config.publicUrl}${safeLink(b.link)}` });
    }
    // everyone already in the conversation hears about new comments too
    const others = await many('SELECT DISTINCT user_id FROM comments WHERE ref = $1 AND user_id IS NOT NULL AND user_id <> $2 AND NOT (user_id = ANY($3))', [b.ref, req.user.id, mentioned]);
    for (const o of others) await one("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, $2, 'comment', $3, $4, $5) RETURNING id", [o.user_id, moduleById(r.area).name, `${req.user.name} replied`, plain.slice(0, 300), safeLink(b.link)]);
    await logActivity(req, moduleById(r.area).name, 'Commented', b.ref, { ref: b.ref, mentions: mentioned.length });
    return { ...c, author: req.user.name, cantSee };
  });
  app.patch('/api/comments/:id', async (req) => {
    const b = parse(z.object({ body: z.string().trim().min(1).max(5000) }), req.body);
    const c = await one('UPDATE comments SET body = $3, edited_at = now() WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL RETURNING id', [Number(req.params.id) || 0, req.user.id, b.body]);
    if (!c) throw forbidden('You can only edit your own comments.');
    return { ok: true };
  });
  app.delete('/api/comments/:id', async (req) => {
    const c = await one('UPDATE comments SET deleted_at = now(), body = \'\' WHERE id = $1 AND (user_id = $2 OR $3) RETURNING id', [Number(req.params.id) || 0, req.user.id, !!req.user.is_admin]);
    if (!c) throw forbidden('You can only delete your own comments.');
    return { ok: true };
  });
}
