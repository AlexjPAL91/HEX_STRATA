// Import: stage a file, preview what was found, map it to a destination, check it, import it, undo it.
import { z } from 'zod';
import { one, many, tx } from '../db.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { accessFor } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { parseAmount, parseDate } from '../lib/money.js';
import { allImportTargets, importTargetById } from '../modules/registry.js';
import { saveFile, readFile } from '../core/storage.js';
import { FORMATS, formatById } from './formats.js';
import { detect } from './detect.js';
import { parseFile } from './parse.js';

const norm = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, '');
const SYN = {
  amount: ['amt', 'trnamt', 'value', 'total', 'payableamount', 'sum', 'price'], booked_on: ['date', 'bookgdt', 'dtposted', 'posted', 'valuedate', 'transactiondate'],
  due_on: ['due', 'duedate', 'paymentduedate'], issued_on: ['issued', 'issuedate', 'invoicedate'], description: ['memo', 'text', 'details', 'addtlntryinf', 'narrative', 'payee'],
  reference: ['ref', 'ntryref', 'fitid', 'endtoendid', 'checknum'], number: ['invoicenumber', 'invoiceno', 'invoice', 'id'], supplier: ['vendor', 'seller', 'creditor', 'payee'],
  title: ['summary', 'subject', 'name'], starts_at: ['start', 'dtstart', 'from', 'begins'], ends_at: ['end', 'dtend', 'to', 'ends'], work_date: ['date', 'day'], hours: ['hrs', 'duration', 'total'],
  account: ['acct', 'accountnumber', 'iban', 'acctid'], po_number: ['po', 'ponumber', 'purchaseorder', 'orderreference'],
};
const score = (field, src) => {
  const a = norm(field.key), l = norm(field.label), b = norm(src);
  if (!b) return 0;
  if (b === a || b === l) return 5;
  if ((SYN[field.key] || []).includes(b)) return 4;
  if (b.includes(l) || (l.length > 3 && l.includes(b))) return 3;
  if ((SYN[field.key] || []).some((s) => b.includes(s))) return 2;
  return 0;
};
export function autoMap(target, sourceFields) {
  const used = new Set(), map = {};
  for (const f of target.fields) {
    let best = '', bs = 0;
    for (const s of sourceFields) { const sc = score(f, s); if (sc > bs && !used.has(s)) { bs = sc; best = s; } }
    if (best) { map[f.key] = best; used.add(best); }
  }
  return map;
}
/** How well a target fits a file: share of its required fields that map. */
const fit = (target, fields) => { const m = autoMap(target, fields); const req = target.fields.filter((f) => f.required); return req.length ? req.filter((f) => m[f.key]).length / req.length : 0; };

function toISO(v) {
  if (!v) return null;
  const s = String(v).trim();
  const m = s.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?/);
  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4] || '00'}:${m[5] || '00'}:${m[6] || '00'}${m[7] ? 'Z' : ''}`).toISOString();
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
/** Turn parsed rows into destination records, with errors and warnings per row. */
export async function buildRecords(target, parsed, mapping, c) {
  const idx = Object.fromEntries(target.fields.map((f) => [f.key, mapping[f.key] ? parsed.fields.indexOf(mapping[f.key]) : -1]));
  const records = [], issues = [];
  parsed.rows.forEach((r, i) => {
    const rec = {}, errs = [];
    for (const f of target.fields) {
      const raw = idx[f.key] >= 0 ? r[idx[f.key]] : '';
      let v = raw === undefined ? '' : String(raw).trim();
      if (v && f.type === 'amount') { const n = parseAmount(v); if (n === null) errs.push(`${f.label} isn’t a number: ${v}`); v = n; }
      else if (v && f.type === 'number') { const n = parseAmount(v); if (n === null) errs.push(`${f.label} isn’t a number: ${v}`); v = n; }
      else if (v && f.type === 'date') { const d = parseDate(v); if (!d) errs.push(`${f.label} isn’t a date: ${v}`); v = d; }
      else if (v && f.type === 'datetime') { const d = toISO(v); if (!d) errs.push(`${f.label} isn’t a date and time: ${v}`); v = d; }
      if ((v === '' || (v === null && !raw)) && f.required) errs.push(`${f.label} is empty`);
      rec[f.key] = v === '' ? null : v;
    }
    records.push(rec);
    errs.forEach((e) => issues.push({ row: i + 1, kind: 'error', text: e }));
  });
  if (target.duplicates && c) {
    const dup = await target.duplicates(c, records.filter((x, i) => !issues.some((s) => s.row === i + 1 && s.kind === 'error')));
    records.forEach((r, i) => { if (dup.has(target.keyOf(r))) issues.push({ row: i + 1, kind: 'warning', text: 'Already in Strata; it will be skipped' }); });
  }
  return { records, issues };
}

async function canUseTarget(user, target) {
  if (user.is_admin) return true;
  const acc = await accessFor(user);
  return !!acc[target.area] && acc[target.area] !== 'viewer';
}
async function loadJob(req) {
  const job = await one('SELECT * FROM import_jobs WHERE id = $1', [req.params.id]);
  if (!job) throw notFound();
  if (job.created_by !== req.user.id && !req.user.is_admin) throw forbidden();
  return job;
}
async function parsedFor(job, format, options) {
  const f = await readFile(job.file_id);
  if (!f) throw notFound('The file for this import is gone.');
  try { return { file: f, parsed: await parseFile(format, f.name, f.buffer, options) }; }
  catch (e) { return { file: f, parsed: { fields: [], rows: [], error: e.message } }; }
}
function preview(job, format, parsed, targets) {
  const fmt = formatById(format) || { id: format, name: format === 'unknown' ? 'Unrecognised file' : format.toUpperCase(), family: '', read: 'store' };
  const ranked = targets.map((t) => ({ id: t.id, name: t.name, storesFile: !!t.storesFile, score: t.storesFile ? (parsed.document ? 0.9 : 0.05) : (t.formats || []).includes(format) ? 1 + fit(t, parsed.fields) : fit(t, parsed.fields) }))
    .filter((t) => t.storesFile || parsed.fields.length).sort((a, b) => b.score - a.score);
  return { id: job.id, fileName: job.file_name, format: fmt.id, formatName: fmt.name, family: fmt.family, read: fmt.read, detail: parsed.detail || '', error: parsed.error || '',
    fields: parsed.fields, total: parsed.rows.length, rows: parsed.rows.slice(0, 50), sheets: parsed.sheets || null, options: parsed.options || [],
    archive: parsed.archive ? parsed.archive.map((e) => e.name) : null, text: parsed.text ? parsed.text.slice(0, 3000) : '',
    destinations: ranked.map(({ id, name, storesFile }) => ({ id, name, storesFile })), suggested: ranked[0]?.id || null };
}

export default async function importRoutes(app) {
  const usable = async (user) => { const out = []; for (const t of allImportTargets()) if (await canUseTarget(user, t)) out.push(t); return out; };

  app.get('/api/import/formats', async () => FORMATS);
  app.get('/api/import/targets', async (req) => (await usable(req.user)).map((t) => ({ id: t.id, name: t.name, area: t.area, fields: t.fields, storesFile: !!t.storesFile })));

  app.post('/api/import/stage', async (req) => {
    const part = await req.file();
    if (!part) throw badRequest('No file.');
    const buffer = await part.toBuffer();
    if (!buffer.length) throw badRequest('The file is empty.');
    const format = detect(part.filename, buffer);
    const f = await saveFile({ name: part.filename, mime: part.mimetype, buffer, userId: req.user.id });
    const job = await one('INSERT INTO import_jobs (file_id, file_name, format, destination, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *', [f.id, f.name, format, '', req.user.id]);
    const { parsed } = await parsedFor(job, format, {});
    await logActivity(req, 'Platform', 'Staged an import', f.name, { format });
    const out = preview(job, format, parsed, await usable(req.user));
    if (out.suggested) { const t = importTargetById(out.suggested); out.mapping = (await one('SELECT mapping FROM import_templates WHERE format = $1 AND destination = $2', [format, t.id]))?.mapping || autoMap(t, parsed.fields); }
    return out;
  });

  // Read the file again with different options: format, delimiter, headings, sheet
  app.post('/api/import/:id/reparse', async (req) => {
    const job = await loadJob(req);
    const b = parse(z.object({ format: z.string().max(20).optional(), options: z.object({ delimiter: z.enum(['', 'comma', 'semicolon', 'tab', 'pipe']).optional(), header: z.boolean().optional(), sheet: z.string().max(100).optional() }).default({}) }), req.body);
    const format = b.format || job.format;
    if (b.format && !formatById(b.format)) throw badRequest('Unknown format.');
    await one('UPDATE import_jobs SET format = $2, options = $3 WHERE id = $1 RETURNING id', [job.id, format, b.options]);
    const { parsed } = await parsedFor(job, format, b.options);
    return preview(job, format, parsed, await usable(req.user));
  });

  app.post('/api/import/:id/mapping', async (req) => {
    const job = await loadJob(req);
    const { destination } = parse(z.object({ destination: z.string() }), req.body);
    const t = importTargetById(destination);
    if (!t || !(await canUseTarget(req.user, t))) throw forbidden();
    const { parsed } = await parsedFor(job, job.format, job.options);
    const tpl = await one('SELECT mapping FROM import_templates WHERE format = $1 AND destination = $2', [job.format, t.id]);
    return { mapping: tpl?.mapping || autoMap(t, parsed.fields), fromTemplate: !!tpl, fields: t.fields };
  });

  const commitBody = z.object({ destination: z.string(), mapping: z.record(z.string()).default({}), skipErrors: z.boolean().default(true), saveTemplate: z.boolean().default(false), meta: z.object({ bank: z.string().max(80).optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional() }).default({}) });

  app.post('/api/import/:id/check', async (req) => {
    const job = await loadJob(req);
    const b = parse(commitBody, req.body);
    const t = importTargetById(b.destination);
    if (!t || !(await canUseTarget(req.user, t))) throw forbidden();
    const { parsed } = await parsedFor(job, job.format, job.options);
    if (parsed.error) throw badRequest(parsed.error);
    if (t.storesFile) return { ready: parsed.archive ? parsed.archive.length : 1, errors: 0, warnings: 0, issues: [], sample: [] };
    const { records, issues } = await tx((c) => buildRecords(t, parsed, b.mapping, c));
    const errRows = new Set(issues.filter((x) => x.kind === 'error').map((x) => x.row));
    return { ready: records.length - (b.skipErrors ? errRows.size : 0), errors: errRows.size, warnings: issues.filter((x) => x.kind === 'warning').length, issues: issues.slice(0, 200), sample: records.slice(0, 10) };
  });

  app.post('/api/import/:id/commit', async (req) => {
    const job = await loadJob(req);
    if (job.status !== 'staged') throw badRequest('This file was already imported. Stage it again to import it somewhere else.');
    const b = parse(commitBody, req.body);
    const t = importTargetById(b.destination);
    if (!t || !(await canUseTarget(req.user, t))) throw forbidden();
    const { file, parsed } = await parsedFor(job, job.format, job.options);
    if (parsed.error) throw badRequest(parsed.error);
    const ctx = { user: req.user, jobId: job.id, fileId: file.id, format: job.format, meta: { fileName: file.name, ...(parsed.meta || {}), ...b.meta, bank: b.meta.bank || (file.name.split(/[_\-. ]/)[0] || '').replace(/^\w/, (x) => x.toUpperCase()) } };
    const result = await tx(async (c) => {
      let records, issues = [];
      if (t.storesFile) {
        if (parsed.archive) {
          records = [];
          for (const e of parsed.archive) { const sf = await saveFile({ name: e.name.split('/').pop(), mime: 'application/octet-stream', buffer: e.buffer, userId: req.user.id }, c); records.push({ name: sf.name, file_id: sf.id, doc_type: 'From ' + file.name, text: '' }); }
        } else records = [{ name: file.name, file_id: file.id, doc_type: (formatById(job.format)?.name || 'Document'), text: parsed.text || '' }];
      } else ({ records, issues } = await buildRecords(t, parsed, b.mapping, c));
      const errRows = new Set(issues.filter((x) => x.kind === 'error').map((x) => x.row));
      if (errRows.size && !b.skipErrors) throw badRequest(`${errRows.size} rows have errors. Fix them, or choose to skip them.`);
      const good = records.filter((_, i) => !errRows.has(i + 1));
      if (!good.length) throw badRequest('There’s nothing to import.');
      const out = await t.insert(c, good, ctx);
      const status = errRows.size || issues.some((x) => x.kind === 'warning') ? 'imported_with_warnings' : 'imported';
      await c.q(`UPDATE import_jobs SET destination = $2, mapping = $3, status = $4, rows_total = $5, rows_imported = $6, rows_skipped = $7, issues = $8, undo = $9, note = $10, finished_at = now() WHERE id = $1`,
        [job.id, t.id, b.mapping, status, records.length, good.length, records.length - good.length, JSON.stringify(issues.slice(0, 500)), { table: out.table || null }, out.summary || `${good.length} rows into ${t.name}`]);
      if (b.saveTemplate && !t.storesFile) await c.q(`INSERT INTO import_templates (name, format, destination, mapping, created_by) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (format, destination) DO UPDATE SET mapping = $4, name = $1`, [`${formatById(job.format)?.name || job.format} → ${t.name.split(' › ').pop()}`, job.format, t.id, b.mapping, req.user.id]);
      else await c.q('UPDATE import_templates SET uses = uses + 1 WHERE format = $1 AND destination = $2', [job.format, t.id]);
      return { status, imported: good.length, skipped: records.length - good.length, summary: out.summary || `${good.length} rows into ${t.name}` };
    });
    await logActivity(req, 'Platform', 'Imported a file', file.name, { destination: t.id, ...result });
    return result;
  });

  app.post('/api/import/:id/undo', async (req) => {
    const job = await loadJob(req);
    if (!['imported', 'imported_with_warnings'].includes(job.status)) throw badRequest('Only finished imports can be undone.');
    const table = job.undo?.table;
    if (!table || !/^[a-z_]+$/.test(table)) throw badRequest('This import can’t be undone automatically.');
    const n = await tx(async (c) => {
      const r = await c.q(`DELETE FROM ${table} WHERE import_job = $1`, [job.id]);
      await c.q("UPDATE import_jobs SET status = 'undone', undone_at = now() WHERE id = $1", [job.id]);
      return r.rowCount;
    });
    await logActivity(req, 'Platform', 'Undid an import', job.file_name, { removed: n });
    return { removed: n };
  });

  app.get('/api/import/jobs', async (req) => many(`SELECT j.id, j.file_name, j.format, j.destination, j.status, j.rows_total, j.rows_imported, j.rows_skipped, j.note, j.created_at, j.finished_at, u.name AS by
    FROM import_jobs j LEFT JOIN users u ON u.id = j.created_by WHERE j.status <> 'staged' AND (j.created_by = $1 OR $2) ORDER BY j.created_at DESC LIMIT 300`, [req.user.id, !!req.user.is_admin]));
  app.get('/api/import/templates', async () => many('SELECT id, name, format, destination, mapping, uses, created_at FROM import_templates ORDER BY name'));
  app.delete('/api/import/templates/:id', async (req) => {
    if (!req.user.is_admin) throw forbidden();
    await one('DELETE FROM import_templates WHERE id = $1 RETURNING id', [req.params.id]);
    return { ok: true };
  });
}
