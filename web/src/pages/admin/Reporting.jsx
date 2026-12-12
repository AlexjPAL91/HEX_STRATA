import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useSession } from '../../App.jsx';
import { Hero, Card, Stats, Pill, Field, Notice, Tabs, useLoad, Loading, DataTable, Bars } from '../../components/ui.jsx';
import { dateTime } from '../../format.js';

function RunViewer({ id, onClose }) {
  const [run] = useLoad(() => api.get(`/api/reports/runs/${id}`), [id]);
  const [i, setI] = useState(0);
  if (!run) return <Loading />;
  const s = run.output[Math.min(i, run.output.length - 1)];
  const dl = (fmt) => api.download(`/api/reports/runs/${id}/export?format=${fmt}${fmt === 'csv' ? '&key=' + encodeURIComponent(s.key) : ''}`, `${run.name}.${fmt}`);
  return (
    <Card title={run.name} sub={`${run.trigger} · ${dateTime(run.created_at)} · ${run.dest_text}`} end={<span className="tabs"><button className="btn small" onClick={() => dl('pdf')}>PDF</button><button className="btn small" onClick={() => dl('xlsx')}>Excel</button><button className="btn small" onClick={() => dl('csv')}>CSV</button><button className="btn small" onClick={onClose}>Close</button></span>}>
      {run.output.length > 1 && <Tabs label="Reports in this pack" value={i} onChange={setI} items={run.output.map((x, j) => ({ id: j, name: x.name }))} />}
      {s ? <DataTable data={{ ...s, status: null }} filterable={false} /> : <p className="empty">This run has no output.</p>}
    </Card>
  );
}

export function Reports({ page, area }) {
  const me = useSession();
  const [lib, reload] = useLoad(() => api.get('/api/reports/library'));
  const [filt, setFilt] = useState('all'), [view, setView] = useState(null), [msg, setMsg] = useState(null);
  if (!lib) return <Loading />;
  const areas = me.areas.filter((a) => lib.reports.some((r) => r.area === a.id));
  const run = async (kind, target) => { try { const r = await api.post('/api/reports/run', { kind, target }); setView(r.id); setMsg(null); window.scrollTo(0, 0); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow={`${area.name} · Reports`} title={page.title} sub={page.sub}>{me.user.is_admin && <><Link className="btn primary" to="/admin/rptBuild">Build a report</Link><Link className="btn" to="/admin/rptSched">Scheduler</Link></>}</Hero>
      <Notice kind="error">{msg?.err}</Notice>
      {view && <RunViewer id={view} onClose={() => setView(null)} />}
      <Stats items={[{ k: 'REPORTS', v: lib.reports.length, s: `Across ${areas.length} areas you can see` }, { k: 'CUSTOM', v: lib.custom.length, s: 'Built by you' }]} />
      <Tabs label="Area" value={filt} onChange={setFilt} items={[{ id: 'all', name: 'All', count: lib.reports.length }, ...areas.map((a) => ({ id: a.id, name: a.name, count: lib.reports.filter((r) => r.area === a.id).length })), ...(lib.custom.length ? [{ id: 'custom', name: 'Custom', count: lib.custom.length }] : [])]} />
      {areas.filter((a) => filt === 'all' || filt === a.id).map((a) => { const L = lib.reports.filter((r) => r.area === a.id); return (
        <Card key={a.id} title={a.name} sub={`${L.length} reports`} end={<button className="btn small primary" onClick={() => run('pack', a.id)}>Run all {L.length}</button>}>
          <div className="rows">{L.map((r) => <div className="row" key={r.key}><span className="main"><span className="title">{r.name}</span><span className="sub">{r.description}</span></span><button className="btn small primary" onClick={() => run('single', r.key)}>Run</button></div>)}</div>
        </Card>); })}
      {(filt === 'all' || filt === 'custom') && lib.custom.length > 0 && <Card title="Custom"><div className="rows">{lib.custom.map((c) => (
        <div className="row" key={c.id}><span className="main"><span className="title">{c.name}</span><span className="sub">From {c.dataset}</span></span>
          {me.user.is_admin && <Link className="btn small" to={`/admin/rptBuild?edit=${c.id}`}>Edit</Link>}<button className="btn small danger" onClick={async () => { await api.del(`/api/reports/custom/${c.id}`); reload(); }}>Delete</button><button className="btn small primary" onClick={() => run('custom', c.id)}>Run</button></div>
      ))}</div></Card>}
    </>
  );
}

export function ReportBuilder({ page }) {
  const [params] = useSearchParams();
  const [lib, reloadLib] = useLoad(() => api.get('/api/reports/library'));
  const [d, setD] = useState({ id: null, name: '', dataset: '', spec: {} });
  const [pv, setPv] = useState(null), [msg, setMsg] = useState(null);
  useEffect(() => {
    if (!lib) return;
    const edit = params.get('edit') && lib.custom.find((c) => c.id === params.get('edit'));
    setD(edit ? { id: edit.id, name: edit.name, dataset: edit.dataset, spec: edit.spec } : { id: null, name: '', dataset: lib.reports[0]?.key || '', spec: {} });
  }, [lib]); // eslint-disable-line
  useEffect(() => { if (d.dataset) api.post('/api/reports/preview', { dataset: d.dataset, spec: d.spec }).then(setPv).catch((x) => setMsg({ err: x.message })); }, [d.dataset, JSON.stringify(d.spec)]);
  if (!lib) return <Loading />;
  const ds = lib.reports.find((r) => r.key === d.dataset);
  const cols = ds?.columns || [];
  const spec = d.spec, setSpec = (o) => setD({ ...d, spec: { ...spec, ...o } });
  const on = (k) => !spec.columns?.length || spec.columns.includes(k);
  const save = async () => { try { if (d.id) await api.put(`/api/reports/custom/${d.id}`, { name: d.name, spec }); else { const r = await api.post('/api/reports/custom', { name: d.name, dataset: d.dataset, spec }); setD({ ...d, id: r.id }); } setMsg({ ok: 'Saved. It’s in Reports under Custom.' }); reloadLib(); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow="Admin · Report builder" title={page.title} sub={page.sub}><Link className="btn" to="/admin/rpt">All reports</Link></Hero>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      <div className="grid2">
        <Card title="Build">
          <Field label="Report name"><input value={d.name} placeholder="For example: Invoices by supplier" onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
          <Field label="Data from"><select value={d.dataset} disabled={!!d.id} onChange={(e) => setD({ ...d, dataset: e.target.value, spec: {} })}>{lib.reports.map((r) => <option key={r.key} value={r.key}>{r.area} › {r.name}</option>)}</select></Field>
          <strong>Columns</strong>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>{cols.map((c) => <label className="check" key={c.key}><input type="checkbox" checked={on(c.key)} onChange={() => { const cur = spec.columns?.length ? spec.columns : cols.map((x) => x.key); const nx = cur.includes(c.key) ? cur.filter((x) => x !== c.key) : [...cur, c.key]; setSpec({ columns: nx.length === cols.length ? undefined : nx }); }} />{c.label}</label>)}</div>
          <div className="form-grid">
            <Field label="Only rows where"><select value={spec.filter?.key || ''} onChange={(e) => setSpec({ filter: e.target.value ? { key: e.target.value, value: '' } : undefined })}><option value="">Any row</option>{cols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
            <Field label="is"><input disabled={!spec.filter} value={spec.filter?.value || ''} onChange={(e) => setSpec({ filter: { ...spec.filter, value: e.target.value } })} /></Field>
            <Field label="Group by"><select value={spec.group || ''} onChange={(e) => setSpec({ group: e.target.value || undefined })}><option value="">No grouping</option>{cols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
            <Field label="Sort by"><select value={spec.sort?.key || ''} onChange={(e) => setSpec({ sort: e.target.value ? { key: e.target.value, dir: spec.sort?.dir || 'asc' } : undefined })}><option value="">As it comes</option>{cols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
          </div>
          {spec.sort && <Tabs label="Direction" value={spec.sort.dir} onChange={(v) => setSpec({ sort: { ...spec.sort, dir: v } })} items={[{ id: 'asc', name: 'Lowest or A first' }, { id: 'desc', name: 'Highest or Z first' }]} />}
          <div style={{ display: 'flex', gap: 8 }}><button className="btn primary" disabled={!d.name.trim()} onClick={save}>{d.id ? 'Save changes' : 'Save report'}</button><button className="btn" onClick={() => setD({ id: null, name: '', dataset: d.dataset, spec: {} })}>Start over</button></div>
        </Card>
        <Card title="Preview" sub={pv ? `${pv.total} rows` : ''}>
          {pv?.grouped && <Bars items={pv.rows.slice(0, 10).map((r) => ({ name: String(r[spec.group] ?? '—'), value: r.rows, text: r.rows }))} />}
          <DataTable data={pv && { ...pv, status: null }} filterable={false} maxHeight={420} />
        </Card>
      </div>
    </>
  );
}

const DAYS = { daily: [['', 'Weekdays'], ['every', 'Every day']], weekly: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'].map((d) => [d, d[0].toUpperCase() + d.slice(1)]), monthly: [['1', '1st'], ['15', '15th'], ['last_business', 'Last business day']] };
export function Scheduler({ page }) {
  const [list, reload] = useLoad(() => api.get('/api/reports/schedules'));
  const [lib] = useLoad(() => api.get('/api/reports/library'));
  const [users] = useLoad(() => api.get('/api/admin/users'));
  const [groups] = useLoad(() => api.get('/api/admin/groups'));
  const me = useSession();
  const blank = { kind: 'pack', target: 'treasury', freq: 'weekly', day: 'monday', time_of_day: '07:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, dest_kind: 'axis', dest_target: '', format: 'pdf', enabled: true };
  const [f, setF] = useState(blank), [edit, setEdit] = useState(null), [msg, setMsg] = useState(null), [who, setWho] = useState(null);
  useEffect(() => { if (f.dest_kind !== 'axis' && f.dest_target) api.get(`/api/reports/recipients?kind=${f.dest_kind}&target=${f.dest_target}`).then(setWho).catch(() => setWho(null)); else setWho(null); }, [f.dest_kind, f.dest_target]);
  if (!list || !lib || !users || !groups) return <Loading />;
  const targets = f.kind === 'pack' ? me.areas.filter((a) => lib.reports.some((r) => r.area === a.id)).map((a) => [a.id, `${a.name} pack`]) : f.kind === 'custom' ? lib.custom.map((c) => [c.id, c.name]) : lib.reports.map((r) => [r.key, `${r.area} › ${r.name}`]);
  const dests = f.dest_kind === 'user' ? users.filter((u) => u.status === 'active').map((u) => [u.id, u.name]) : f.dest_kind === 'group' ? groups.map((g) => [g.id, g.name]) : f.dest_kind === 'module' ? me.areas.map((a) => [a.id, `Everyone with ${a.name}`]) : [];
  const save = async () => { try { if (edit) await api.put(`/api/reports/schedules/${edit}`, f); else await api.post('/api/reports/schedules', f); setF(blank); setEdit(null); setMsg({ ok: 'Schedule saved.' }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  const act = async (fn, ok) => { try { await fn(); setMsg({ ok }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow="Admin · Scheduler" title={page.title} sub={page.sub}><Link className="btn" to="/admin/rptRuns">Report runs</Link></Hero>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      <Card title={edit ? 'Edit schedule' : 'New schedule'}>
        <Tabs label="What" value={f.kind} onChange={(k) => setF({ ...f, kind: k, target: '' })} items={[{ id: 'single', name: 'One report' }, { id: 'pack', name: 'A module’s full pack' }, { id: 'custom', name: 'A custom report' }]} />
        <div className="form-grid">
          <Field label="Report"><select value={f.target} onChange={(e) => setF({ ...f, target: e.target.value })}><option value="">Choose…</option>{targets.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
          <Field label="How often"><select value={f.freq} onChange={(e) => setF({ ...f, freq: e.target.value, day: DAYS[e.target.value][0][0] })}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></Field>
          <Field label="On"><select value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })}>{DAYS[f.freq].map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
          <Field label="At"><input type="time" value={f.time_of_day} onChange={(e) => setF({ ...f, time_of_day: e.target.value })} /></Field>
          <Field label="Time zone"><input value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></Field>
        </div>
        <Tabs label="Deliver" value={f.dest_kind} onChange={(k) => setF({ ...f, dest_kind: k, dest_target: '' })} items={[{ id: 'axis', name: 'Keep in Strata' }, { id: 'user', name: 'A person' }, { id: 'group', name: 'A user group' }, { id: 'module', name: 'All users of a module' }]} />
        {f.dest_kind !== 'axis' && <Field label="Who"><select value={f.dest_target} onChange={(e) => setF({ ...f, dest_target: e.target.value })}><option value="">Choose…</option>{dests.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>}
        <Notice>{f.dest_kind === 'axis' ? 'Each run is kept in Strata under Report runs.' : who ? `Goes to ${who.length} ${who.length === 1 ? 'person' : 'people'}: ${who.map((p) => p.name).slice(0, 10).join(', ')}${who.length > 10 ? '…' : ''}. Also kept in Strata.` : 'Pick who gets it.'}</Notice>
        <Tabs label="Format" value={f.format} onChange={(v) => setF({ ...f, format: v })} items={[{ id: 'pdf', name: 'PDF' }, { id: 'xlsx', name: 'Excel' }, { id: 'csv', name: 'CSV' }, { id: 'link', name: 'Link in Strata' }]} />
        <div style={{ display: 'flex', gap: 8 }}><button className="btn primary" disabled={!f.target} onClick={save}>{edit ? 'Save changes' : 'Create schedule'}</button>{edit && <button className="btn" onClick={() => { setEdit(null); setF(blank); }}>Cancel</button>}</div>
      </Card>
      <Card title="Schedules" sub={`${list.filter((s) => s.enabled).length} active`}><div className="rows">{list.map((s) => (
        <div className="row" key={s.id} style={{ opacity: s.enabled ? 1 : 0.6 }}>
          <span className="main"><span className="title">{s.target_name}</span><span className="sub">{s.freq} · {s.day || 'weekdays'} · {s.time_of_day} {s.timezone} · {s.format.toUpperCase()}</span><span className="sub">{s.dest_kind === 'axis' ? 'Kept in Strata' : `To ${s.recipients} ${s.recipients === 1 ? 'person' : 'people'}`}</span></span>
          <span className="muted">{s.enabled ? 'Next ' + dateTime(s.next_run_at) : 'Paused'}</span>
          <button className="btn small" onClick={() => act(() => api.put(`/api/reports/schedules/${s.id}`, { ...pick(s), enabled: !s.enabled }), s.enabled ? 'Paused.' : 'Resumed.')}>{s.enabled ? 'Pause' : 'Resume'}</button>
          <button className="btn small" onClick={() => act(() => api.post(`/api/reports/schedules/${s.id}/run-now`), 'Ran now. See Report runs.')}>Run now</button>
          <button className="btn small" onClick={() => { setEdit(s.id); setF(pick(s)); window.scrollTo(0, 0); }}>Edit</button>
          <button className="btn small danger" onClick={() => act(() => api.del(`/api/reports/schedules/${s.id}`), 'Deleted.')}>Delete</button>
        </div>
      ))}{!list.length && <p className="empty">No schedules yet.</p>}</div></Card>
    </>
  );
}
const pick = (s) => ({ kind: s.kind, target: s.target, freq: s.freq, day: s.day, time_of_day: s.time_of_day, timezone: s.timezone, dest_kind: s.dest_kind, dest_target: s.dest_target, format: s.format, enabled: s.enabled });

export function ReportRuns({ page, area }) {
  const [params] = useSearchParams();
  const [runs] = useLoad(() => api.get('/api/reports/runs'));
  const [view, setView] = useState(params.get('run'));
  return (
    <>
      <Hero eyebrow={`${area.name} · Report runs`} title={page.title} sub={page.sub} />
      {view && <RunViewer id={view} onClose={() => setView(null)} />}
      <Card title="Runs">{!runs ? <Loading /> : <div className="rows">{runs.map((r) => (
        <div className="row" key={r.id}><span className="main"><span className="title">{r.name}</span><span className="sub">{r.trigger} · {r.keys.length} {r.keys.length === 1 ? 'report' : 'reports'} · by {r.by || 'Scheduler'}</span><span className="sub">{r.error || r.dest_text}</span></span>
          <span className="muted">{dateTime(r.created_at)}</span><Pill status={r.status} />{r.status !== 'failed' && <button className="btn small" onClick={() => { setView(r.id); window.scrollTo(0, 0); }}>Open</button>}</div>
      ))}{!runs.length && <p className="empty">Nothing has run yet.</p>}</div>}</Card>
    </>
  );
}
