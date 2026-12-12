// Demo mode: answers the web app's requests from a captured snapshot, so the app can be opened from a file and shared.
// Looking around works everywhere; a few changes (approvals, task status, appearance, landing page, notifications) apply until the page is reloaded.
import snapshot from './snapshot.json';

export const DEMO_NOTE = 'This is a shareable demo with sample data, so this can’t be saved here. It works in the deployed app.';
const S = JSON.parse(JSON.stringify(snapshot));
// Move every date forward by the days since the snapshot was taken, so "today" in the demo is always the viewer's today
(function shiftDates() {
  const day = 864e5, then = new Date(S.capturedAt), now = new Date();
  const off = Math.round((Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(then.getFullYear(), then.getMonth(), then.getDate())) / day);
  if (!off) return;
  const shift = (v) => {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return new Date(new Date(v).getTime() + off * day).toISOString();
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(Date.parse(v + 'T00:00:00Z') + off * day).toISOString().slice(0, 10);
    return v;
  };
  const walk = (o) => { for (const k of Object.keys(o)) { const v = o[k]; if (typeof v === 'string') o[k] = shift(v); else if (v && typeof v === 'object') walk(v); } };
  walk(S.get); walk(S.boards); walk(S.runs);
})();
const clone = (x) => JSON.parse(JSON.stringify(x));
class DemoError extends Error { constructor(m) { super(m); this.status = 400; } }

function applySpec(out, spec = {}) {
  const keys = new Set(out.columns.map((c) => c.key));
  let rows = out.rows;
  if (spec.filter?.key && keys.has(spec.filter.key) && spec.filter.value) rows = rows.filter((r) => String(r[spec.filter.key] ?? '') === String(spec.filter.value));
  if (spec.group && keys.has(spec.group)) {
    const cnt = new Map(); rows.forEach((r) => { const k = r[spec.group] ?? '—'; cnt.set(k, (cnt.get(k) || 0) + 1); });
    const g = [...cnt.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => ({ [spec.group]: k, rows: n }));
    return { ...out, columns: [out.columns.find((c) => c.key === spec.group), { key: 'rows', label: 'Rows', type: 'number' }], rows: g, grouped: true, total: g.length };
  }
  if (spec.sort?.key && keys.has(spec.sort.key)) { const d = spec.sort.dir === 'desc' ? -1 : 1, k = spec.sort.key; rows = [...rows].sort((a, b) => (typeof a[k] === 'number' && typeof b[k] === 'number' ? a[k] - b[k] : String(a[k] ?? '').localeCompare(String(b[k] ?? ''))) * d); }
  const cols = spec.columns?.length ? out.columns.filter((c) => spec.columns.includes(c.key)) : out.columns;
  return { ...out, columns: cols, rows, total: rows.length };
}

export async function demoRequest(method, url, body) {
  await new Promise((r) => setTimeout(r, 120));
  const u = new URL(url, 'http://demo');
  const p = u.pathname, q = Object.fromEntries(u.searchParams);
  const me = S.get['/api/me'];
  if (method === 'GET') {
    if (p === '/api/auth/config') return { microsoft: false, passwordSignIn: true };
    if (p === '/api/spark/config') return { connected: false };
    if (p === '/api/spark/history') return [];
    if (p === '/api/comments') return [];
    if (p === '/api/rover/packs') return Object.keys(S.get).filter((k) => k.startsWith('/api/datasets/') && S.get[k].editable).map((k) => { const d = S.get[k]; return { dataset: k.split('/').pop(), name: d.name, area: d.area, areaName: (me.areas.find((a) => a.id === d.area) || {}).name, rows: d.rows.length, canEdit: true }; });
    if (p.startsWith('/api/rover/pack/')) { const id = p.split('/').pop(), d = S.get[`/api/datasets/${id}`]; if (d) return { dataset: id, name: d.name, area: d.area, areaName: (me.areas.find((a) => a.id === d.area) || {}).name, columns: d.columns, status: d.status, titleKey: d.columns[0].key, canEdit: true, workflow: false,
      statusOptions: d.statusOptions || [], numberFields: d.columns.filter((c) => c.key !== d.status && d.rows.length && d.rows.filter((r) => /^-?\d+(\.\d+)?$/.test(String(r[c.key] ?? '').trim())).length >= Math.ceil(d.rows.length * 0.6)).map((c) => c.key), moves: {}, at: S.capturedAt, rows: d.rows }; }
    if (p === '/api/rover/lookup') { const t = (q.code || '').toLowerCase(); for (const k of Object.keys(S.get).filter((x) => x.startsWith('/api/datasets/'))) { const d = S.get[k]; const r = d.editable && d.rows.find((x) => String(x[d.columns[0].key]).toLowerCase() === t); if (r) return { dataset: k.split('/').pop(), id: r.id }; } throw new DemoError(`Nothing found for “${q.code}”.`); }
    if (p.endsWith('/moves') && p.startsWith('/api/records/')) return { workflow: false };
    if (p === '/api/people') { const t = (q.q || '').toLowerCase(); return S.get['/api/admin/users'].filter((u) => u.status === 'active' && u.name.toLowerCase().includes(t)).slice(0, 6).map((u) => ({ id: u.id, name: u.name, title: u.title })); }
    if (p.startsWith('/api/records/')) { const [, , , dsId, rowId] = p.split('/'); const ds = S.get[`/api/datasets/${dsId}`]; const row = ds && ds.rows.find((r) => String(r.id) === rowId);
      if (row) return { ref: `ds:${dsId}#${rowId}`, area: ds.area, areaName: (me.areas.find((a) => a.id === ds.area) || {}).name, dataset: { id: dsId, name: ds.name, columns: ds.columns, status: ds.status }, row, canEdit: false, statusOptions: ds.statusOptions || [], history: [], files: [], createdBy: 'Sample data' }; }
    if (p === '/api/core/calendar') return S.get.calendar.filter((e) => e.starts_at.slice(0, 10) >= q.from && e.starts_at.slice(0, 10) <= q.to);
    if (p === '/api/core/time') { const end = new Date(q.week); end.setDate(end.getDate() + 7); return S.get.time.filter((t) => t.work_date.slice(0, 10) >= q.week && new Date(t.work_date) < end); }
    if (p === '/api/core/approvals') { const all = S.get['/api/core/approvals?status=all']; return q.status === 'all' ? all : all.filter((a) => a.status === (q.status || 'pending')); }
    if (p === '/api/vault/documents') { const t = (q.q || '').toLowerCase(); return S.get['/api/vault/documents'].filter((d) => (!t || (d.name + ' ' + d.code + ' ' + d.doc_type).toLowerCase().includes(t)) && (!q.category || d.category_id === q.category) && (!q.status || d.status === q.status) && (!q.mine || d.owner_id === me.user.id)); }
    if (/^\/api\/vault\/(documents|workflows)\/[^/]+\/file$/.test(p)) throw new DemoError('Opening files works in the deployed app.');
    if (p === '/api/admin/activity') { const all = S.get['/api/admin/activity']; return all.filter((a) => (!q.person || (a.person || '').toLowerCase().includes(q.person.toLowerCase())) && (!q.action || a.action.toLowerCase().includes(q.action.toLowerCase())) && (!q.record || a.record.toLowerCase().includes(q.record.toLowerCase()))); }
    if (p.startsWith('/api/reports/runs/') && !p.endsWith('/export')) { const r = S.runs[p.split('/')[4]]; if (r) return clone(r); }
    if (p.startsWith('/api/reports/recipients')) { const users = S.get['/api/admin/users']; const g = S.get['/api/admin/groups'].find((x) => x.id === q.target);
      return q.kind === 'group' && g ? g.members.filter((m) => users.find((x) => x.id === m.id)?.status === 'active') : q.kind === 'user' ? users.filter((x) => x.id === q.target) : users.filter((x) => x.status === 'active' && (x.access[q.target] || q.target === 'core')); }
    const key = p + u.search;
    if (S.get[key] !== undefined) return clone(S.get[key]);
    if (S.get[p] !== undefined) return clone(S.get[p]);
    throw new DemoError('Not in this demo.');
  }
  // changes that make sense to try in a demo
  if (p === '/api/auth/logout') throw new DemoError('Signing out isn’t part of the demo.');
  if (p === '/api/me/preferences') { me.prefs = { ...me.prefs, ...body }; return { ok: true }; }
  // Admin › Appearance works in the demo until the page is reloaded
  if (p === '/api/admin/look') { if (!S.lookDefault) S.lookDefault = clone(S.get['/api/look']); S.get['/api/look'] = method === 'DELETE' ? clone(S.lookDefault) : clone(body); return clone(S.get['/api/look']); }
  if (p === '/api/me/landing') { me.landing = body; return { ok: true }; }
  if (p.startsWith('/api/core/boards/')) return clone(S.boards[p.split('/')[4]] || { title: 'Board', rows: [] });
  if (p === '/api/notifications/read') { S.get['/api/notifications'].forEach((n) => { n.read_at = n.read_at || new Date().toISOString(); }); me.unread = 0; return { ok: true }; }
  if (/^\/api\/core\/tasks\/[^/]+$/.test(p) && method === 'PATCH') { for (const k of ['/api/core/tasks?scope=mine', '/api/core/tasks?scope=all']) S.get[k].forEach((t) => { if (t.code === p.split('/')[4]) Object.assign(t, body); }); return { ok: true }; }
  if (/^\/api\/core\/approvals\/[^/]+\/decide$/.test(p)) {
    const a = S.get['/api/core/approvals?status=all'].find((x) => x.id === p.split('/')[4]);
    if (!a) throw new DemoError('Not found.');
    if (body.decision === 'rejected' && !String(body.reason || '').trim()) throw new DemoError('Say why you’re rejecting it.');
    Object.assign(a, { status: body.decision, reason: body.reason || '', decided_by_name: me.user.name });
    S.get['/api/core/pulse'].approvals = S.get['/api/core/pulse'].approvals.filter((x) => x.id !== a.id);
    if (S.boards.approvals) S.boards.approvals.rows = S.boards.approvals.rows.filter((r) => !r.title.includes(a.ref));
    const run = S.get['/api/treasury/runs'].find((r) => r.code === a.ref);
    if (run) { run.status = body.decision; const det = S.get[`/api/treasury/runs/${a.ref}`]; if (det) det.status = body.decision; S.get['/api/treasury/flow'].runs.forEach((r) => { if (r.code === a.ref) r.status = body.decision; }); }
    return a;
  }
  if (p === '/api/rover/sync') return { results: body.actions.map((a) => ({ client_id: a.client_id, ok: true, result: 'Saved in this demo only' })) };
  if (p === '/api/spark/ask') {
    const t = String(body.message || '').toLowerCase(), pulse = S.get['/api/core/pulse'];
    const reply = /approv/.test(t) ? (pulse.approvals.length ? `You have ${pulse.approvals.length} approval waiting: ${pulse.approvals.map((a) => a.title).join('; ')}.` : 'Nothing is waiting for your approval.')
      : /task|due|today/.test(t) ? `Your top open tasks: ${pulse.tasks.slice(0, 3).map((x) => x.code + ' ' + x.title).join('; ')}.`
      : 'In this demo Spark answers questions about your approvals and tasks. In the deployed app it connects to your company’s Spark.';
    return { reply, source: 'axis' };
  }
  if (p === '/api/reports/run') { const id = S.runIndex[`${body.kind}:${body.target}`]; if (id) return { id }; throw new DemoError('Custom reports run in the deployed app.'); }
  if (p === '/api/reports/preview') { const ds = S.get[`/api/datasets/${body.dataset}`]; if (!ds) throw new DemoError('Not in this demo.'); const r = applySpec(clone(ds), body.spec); return { ...r, rows: r.rows.slice(0, 100) }; }
  throw new DemoError(DEMO_NOTE);
}
export const demoCapturedAt = S.capturedAt;
