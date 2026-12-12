// Builds an area or module from a spec: one table per page, a dataset (table page and report) for each,
// add-a-row and change-status support, an import target per table, a "needs attention" board, and seed data.
// Specs live in specs/<id>.json and are generated from the Strata design prototype (see tools/generate-modules.py).
import { many } from '../../db.js';

const WARN = new Set(['At risk', 'Watch', 'Pending', 'Overdue', 'Due soon', 'Late', 'Needs review', 'Waiting', 'Review', 'Expiring', 'Expires soon', 'In review', 'Open', 'Behind', 'Lagging', 'Partial']);
const BAD = new Set(['Critical', 'Failed', 'Failing', 'Blocked', 'Breached', 'Rejected', 'Overdue', 'Missing', 'Flagged', 'High', 'Unsupported', 'Backups failing', 'Over', 'Escalated', 'Exception', 'Not met', 'Expired']);

// Status words grouped by what they mean for a dashboard: needs action now, needs a look, finished, or simply in play.
const T_BAD = ['critical', 'failed', 'failing', 'blocked', 'breached', 'rejected', 'overdue', 'missing', 'missing items', 'flagged', 'unsupported',
  'backups failing', 'escalated', 'exception', 'not met', 'expired', 'stock-out', 'denied', 'declined', 'disputed', 'above appetite', 'over capacity',
  'gaps found', 'gap', 'stale', 'degraded', 'lost', 'late', 'at risk', 'investigating', 'over'];
const T_WARN = ['watch', 'on watch', 'due soon', 'due today', 'needs review', 'needs approval', 'waiting', 'review', 'in review', 'under review', 'expiring',
  'expires soon', 'open', 'behind', 'lagging', 'partial', 'low stock', 'near limit', 'slow', 'your turn', 'unapproved', 'patch due', 'warning',
  'possible duplicate', 'rework', 'ready for decision', 'awaiting capital planning', 'draft ready', 'not sent', 'submitted', 'requested', 'screening'];
const T_DONE = ['complete', 'completed', 'closed', 'done', 'approved', 'passed', 'resolved', 'paid', 'signed', 'granted', 'filled', 'shipped', 'received',
  'matched', 'certified', 'succeeded', 'converted', 'offer accepted', 'accepted', 'provisioned', 'removed', 'confirmed', 'booked', 'sent', 'proven'];
export function toneOf(status) {
  const v = String(status || '').trim().toLowerCase();
  if (!v) return 'ok';
  if (T_BAD.includes(v)) return 'bad';
  if (T_WARN.includes(v) || v.startsWith('pending')) return 'warn';
  if (T_DONE.includes(v)) return 'done';
  return 'ok';
}
const PLACE = ['plant', 'site', 'location', 'region', 'country', 'opco', 'where_', 'area'];
const OWNER = ['owner', 'assigned_to', 'who', 'person', 'lead', 'requested_by', 'manager'];
const WHEN = ['due', 'date', 'when_', 'ends', 'last_run', 'submitted'];
const AMOUNT = ['amount', 'value', 'investment'];

/** The data behind a module's landing page: headline counts, status mix per page, open work by place, what needs attention, latest rows. */
async function dashboard(spec) {
  const tally = { bad: 0, warn: 0, ok: 0, done: 0, rows: 0 }, byPage = [], places = new Map(), attention = [], recent = [];
  let placeLabel = null;
  for (const p of spec.pages) {
    const keys = p.columns.map((c) => c.key), pick = (list) => list.find((k) => keys.includes(k)) || null;
    const place = pick(PLACE), owner = pick(OWNER), when = pick(WHEN), amount = pick(AMOUNT);
    const sel = [`id`, `${keys[0]} AS title`, `created_at`, p.status ? `${p.status} AS status` : `'' AS status`,
      place ? `${place} AS place` : `'' AS place`, owner ? `${owner} AS owner` : `'' AS owner`, when ? `${when} AS due` : `'' AS due`,
      amount ? `${amount} AS amount` : `'' AS amount`];
    const rows = await many(`SELECT ${sel.join(', ')} FROM ${p.table} ORDER BY id`);
    const mix = { bad: 0, warn: 0, ok: 0, done: 0 };
    for (const r of rows) {
      const t = p.status ? toneOf(r.status) : 'ok';
      mix[t]++; tally.rows++;
      if (p.status) tally[t]++;
      const link = `/${spec.id}/${p.id}/${r.id}`;
      if (p.status && (t === 'bad' || t === 'warn')) attention.push({ title: r.title, page: p.name, status: String(r.status).trim(), tone: t, owner: r.owner, due: r.due, place: r.place, link });
      if (place && r.place && t !== 'done') {
        placeLabel = placeLabel || p.columns.find((c) => c.key === place).label;
        const k = String(r.place).trim(), e = places.get(k) || { name: k, open: 0, bad: 0 };
        e.open++; if (t === 'bad') e.bad++; places.set(k, e);
      }
      recent.push({ title: r.title, page: p.name, status: p.status ? String(r.status).trim() : '', tone: t, at: r.created_at, id: r.id, link });
    }
    byPage.push({ id: p.id, name: p.name, rows: rows.length, hasStatus: !!p.status, ...mix });
  }
  attention.sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'bad' ? -1 : 1));
  recent.sort((a, b) => new Date(b.at) - new Date(a.at) || b.id - a.id);
  const placeList = [...places.values()].filter((x) => x.name && x.name !== '—').sort((a, b) => b.open - a.open).slice(0, 7);
  return { tally, byPage, attention: attention.slice(0, 10), attentionTotal: attention.length, recent: recent.slice(0, 6),
    places: placeList.length > 1 ? { label: placeLabel, items: placeList } : null };
}

export function makeModule(spec, order, migrationsDir) {
  const datasets = {}, importTargets = {}, pages = {};
  for (const p of spec.pages) {
    const cols = p.columns.map((c) => ({ key: c.key, label: c.label, type: c.key === p.status ? 'status' : 'text' }));
    datasets[p.dataset] = {
      name: p.name, description: p.sub || p.title.join(' '), status: p.status || null, columns: cols,
      sql: `SELECT id, ${p.columns.map((c) => c.key).join(', ')} FROM ${p.table} ORDER BY id`,
      editable: { table: p.table, columns: p.columns.map((c) => c.key), status: p.status || null },
    };
    importTargets[`${spec.id}_${p.id}`] = {
      name: `${spec.name} › ${p.name}`, fields: p.columns.map((c, i) => ({ key: c.key, label: c.label, required: i === 0 })),
      async insert(c, rows, ctx) {
        for (const r of rows) await c.q(`INSERT INTO ${p.table} (${p.columns.map((x) => x.key).join(', ')}, import_job, created_by) VALUES (${p.columns.map((_, i) => '$' + (i + 1)).join(', ')}, $${p.columns.length + 1}, $${p.columns.length + 2})`,
          [...p.columns.map((x) => (r[x.key] === null || r[x.key] === undefined ? '' : String(r[x.key]))), ctx.jobId, ctx.user.id]);
        return { table: p.table };
      },
    };
    pages[p.id] = { title: p.title, sub: p.sub, dataset: p.dataset };
  }
  pages[spec.landing] = { title: spec.hero[0], sub: spec.hero[1], component: 'ModuleHome' };
  const nav = spec.nav.map(([g, items]) => [g, items.filter(([id]) => pages[id])]).filter(([, items]) => items.length);
  return {
    id: spec.id, name: spec.name, code: spec.code, kind: spec.kind, order, landing: spec.landing, description: spec.description,
    migrationsDir, roles: spec.roles, everyone: spec.everyone || undefined, version: '1.0.0', nav, pages, datasets, importTargets,
    writeRoles: spec.writeRoles,
    dashboard: () => dashboard(spec),
    boards: [{
      id: `${spec.id}_attention`, name: `${spec.name}: needs attention`, description: `Items in ${spec.name} that are at risk, overdue or waiting.`, width: 'half',
      async load() {
        const out = [];
        for (const p of spec.pages.filter((x) => x.status)) {
          const rows = await many(`SELECT ${p.columns[0].key} AS title, ${p.status} AS status FROM ${p.table} ORDER BY id`);
          for (const r of rows) if (BAD.has(r.status) || WARN.has(r.status)) out.push({ title: r.title, sub: p.name, status: BAD.has(r.status) ? 'critical' : 'watch', link: `/${spec.id}/${p.id}` });
          if (out.length >= 8) break;
        }
        return { title: `${spec.name}: needs attention`, link: `/${spec.id}/${spec.landing}`, rows: out.slice(0, 8) };
      },
    }],
    async seed(c) {
      for (const p of spec.pages) for (const r of p.rows) await c.q(`INSERT INTO ${p.table} (${p.columns.map((x) => x.key).join(', ')}) VALUES (${p.columns.map((_, i) => '$' + (i + 1)).join(', ')})`, r);
    },
  };
}
