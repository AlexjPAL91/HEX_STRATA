// Estate › Maintenance: planned work as cards and on a calendar, change freezes from regional holidays, scheduling with a
// second DBA's approval, and each window's alert workflow.
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { askDex } from '../../dex.jsx';

const DAY = 86400e3;
const KINDS = { patch: ['Patching', 'wrench'], upgrade: ['Upgrade', 'layers'], config: ['Configuration', 'cog'], index: ['Index work', 'list'], backup: ['Backup', 'database'],
  restore_test: ['Restore test', 'refresh'], hardware: ['Hardware', 'server'], release: ['Release or push', 'upload'], other: ['Other', 'flag'] };
// what the colours mean: red when the database goes down, yellow for lighter maintenance, blue for releases and pushes
export const catOf = (w) => (w.kind === 'release' ? 'release' : w.impact === 'downtime' ? 'hard' : 'minor');
const CAT = { hard: 'Hard maintenance: the database is down', minor: 'Minor maintenance: slower, read-only or no impact', release: 'Releases and pushes' };
const IMPACT = { none: ['No impact', 'good'], slower: ['May be slower', 'neutral'], read_only: ['Read-only', 'warn'], downtime: ['Downtime', 'bad'] };
const PHASE = { in_progress: ['In progress', 'info'], upcoming: ['Approved', 'good'], waiting: ['Waiting for approval', 'warn'], not_approved_now: ['Due now, not approved', 'bad'],
  finished: ['Finished', 'neutral'], rejected: ['Turned down', 'neutral'], cancelled: ['Cancelled', 'neutral'] };
const MODE_ICON = { silence: 'minus', expected: 'shield', custom: 'flow' };
const where = (w) => [...w.targets.map((t) => t.name), ...w.estate.map((e) => e.name)];

/* ---------- times in the organisation's time zone ---------- */
const useFmt = (tz) => useMemo(() => {
  const f = (o) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...o });
  const day = f({ weekday: 'short', month: 'short', day: 'numeric' }), time = f({ hour: 'numeric', minute: '2-digit' }), zone = f({ timeZoneName: 'short' });
  const z = (d) => zone.formatToParts(new Date(d)).find((p) => p.type === 'timeZoneName')?.value || '';
  const key = f({ year: 'numeric', month: '2-digit', day: '2-digit' });
  return {
    day: (d) => day.format(new Date(d)), time: (d) => time.format(new Date(d)), zone: z,
    span: (s, e) => { const a = new Date(s), b = new Date(e); const same = key.format(a) === key.format(b);
      return `${day.format(a)}, ${time.format(a)}–${same ? '' : `${day.format(b)}, `}${time.format(b)} ${z(a)}`; },
    key: (d) => { const p = Object.fromEntries(key.formatToParts(new Date(d)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; },
    input: (d) => { const p = Object.fromEntries(f({ year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(d)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`; },
  };
}, [tz]);
/** "2027-01-10T02:00" on the clock in tz → the instant */
function fromInput(v, tz) {
  const [d, t] = v.split('T'), [y, m, dd] = d.split('-').map(Number), [h, mi] = (t || '0:0').split(':').map(Number);
  const off = (at) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).filter((x) => x.type !== 'literal').map((x) => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second) - at.getTime(); };
  const guess = Date.UTC(y, m - 1, dd, h, mi); let x = guess - off(new Date(guess)); x = guess - off(new Date(x));
  return new Date(x);
}
/** "6:00 PM Fri – 8:00 AM Tue in Berlin" for a region's freeze */
const localSpan = (s, e, tz) => { if (!tz) return ''; const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return ` (${f.format(new Date(s))} to ${f.format(new Date(e))} ${tz.split('/').pop().replace(/_/g, ' ')} time)`; };
const dur = (min) => (min >= 1440 && min % 1440 === 0 ? `${min / 1440} d` : min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}` : `${min} min`);
const Pill = ({ m, k, icon }) => <span className={`pill ${m[k]?.[1] || 'neutral'}`}>{icon && <Icon name={icon} size={12} />}{m[k]?.[0] || k}</span>;

export function MonitorMaintenance({ page }) {
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState(() => { try { return localStorage.getItem('hex.maint.view') || 'cards'; } catch { return 'cards'; } });
  const pick = (v) => { setView(v); try { localStorage.setItem('hex.maint.view', v); } catch { /* this visit only */ } };
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const range = useMemo(() => view === 'calendar' ? { from: new Date(month.getTime() - 7 * DAY), to: new Date(new Date(month.getFullYear(), month.getMonth() + 1, 1).getTime() + 14 * DAY) }
    : { from: new Date(Date.now() - 30 * DAY), to: new Date(Date.now() + 120 * DAY) }, [view, month]);
  const [M, reload, err] = useLoad(() => api.get(`/api/maintenance?from=${range.from.toISOString()}&to=${range.to.toISOString()}`), [range.from.getTime(), range.to.getTime()]);
  const [editing, setEditing] = useState(() => (params.get('new') ? {} : null));
  const openId = Number(params.get('id')) || null;
  const open = (id) => { const p = new URLSearchParams(params); if (id) p.set('id', id); else p.delete('id'); setParams(p, { replace: true }); };
  const fmt = useFmt(M?.tz || 'America/New_York');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!M) return <Loading />;
  const dba = M.role === 'dba', now = Date.now();
  const live = M.items.filter((w) => !['cancelled', 'rejected'].includes(w.status));
  const soon = live.filter((w) => w.next && new Date(w.next.start) < now + 30 * DAY);
  const frozen = M.freezes.filter((f) => new Date(f.ends) > now);
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub}>
        <Tabs label="Show as" value={view} onChange={pick} items={[{ id: 'cards', name: 'Cards' }, { id: 'calendar', name: 'Calendar' }, { id: 'freezes', name: 'Freezes', count: frozen.length || undefined }]} />
        <button className="btn" onClick={() => askDex('What maintenance is planned in the next two weeks?')}><Icon name="spark" size={16} />Ask Dex</button>
        {dba && <button className="btn primary" onClick={() => setEditing({})}><Icon name="plus" size={16} />Schedule maintenance</button>}
      </Hero>
      <Stats items={[
        { k: 'IN PROGRESS', v: live.filter((w) => w.phase === 'in_progress').length, s: 'running now' },
        { k: 'NEXT 30 DAYS', v: soon.length, s: `${soon.filter((w) => w.impact === 'downtime').length} with downtime` },
        { k: 'WAITING', v: live.filter((w) => w.status === 'requested').length, s: 'for a second DBA to approve' },
        { k: 'FREEZES AHEAD', v: frozen.length, s: frozen[0] ? `next: ${frozen[0].name}` : 'none set' },
      ]} />
      {view === 'cards' && <CardsView M={M} fmt={fmt} open={open} />}
      {view === 'calendar' && <CalendarView M={M} fmt={fmt} month={month} setMonth={setMonth} open={open} />}
      {view === 'freezes' && <FreezesView M={M} fmt={fmt} dba={dba} reload={reload} />}
      {openId && <WindowDetail id={openId} M={M} fmt={fmt} onClose={() => open(null)} onEdit={(w) => { open(null); setEditing(w); }} onChanged={reload} />}
      {editing && <WindowEditor start={editing} M={M} fmt={fmt} onClose={(saved) => { setEditing(null); if (saved) { reload(); open(saved.id); } }} />}
    </>
  );
}

/* ---------- cards ---------- */
function CardsView({ M, fmt, open }) {
  const groups = [
    ['Running now', M.items.filter((w) => w.phase === 'in_progress' || w.phase === 'not_approved_now')],
    ['Waiting for approval', M.items.filter((w) => w.phase === 'waiting')],
    ['Coming up', M.items.filter((w) => w.phase === 'upcoming').sort((a, b) => new Date(a.next.start) - new Date(b.next.start))],
    ['Recently finished', M.items.filter((w) => w.phase === 'finished' || (w.last && Date.now() - new Date(w.last.end) < 14 * DAY && w.phase !== 'in_progress'))
      .filter((w, i, a) => a.indexOf(w) === i && w.last).sort((a, b) => new Date(b.last.end) - new Date(a.last.end)).slice(0, 8)],
  ];
  const pushes = (M.releases || []).filter((r) => new Date(r.at) <= Date.now() && Date.now() - new Date(r.at) < 21 * DAY);
  return (
    <>
      <div className="gv-legend mt-legend"><span><i className="gv-sw cat-hard" />Hard maintenance (database down)</span><span><i className="gv-sw cat-minor" />Minor maintenance</span><span><i className="gv-sw cat-release" />Releases and pushes</span></div>
      {groups.map(([name, items]) => items.length > 0 && (
        <section key={name} className="mt-section"><h3 className="mt-h">{name}<span className="n">{items.length}</span></h3>
          <div className="mt-cards">{items.map((w) => <WindowCard key={w.id + name} w={w} fmt={fmt} open={open} finished={name === 'Recently finished'} />)}</div></section>))}
      <section className="mt-section"><h3 className="mt-h">Pushed in the last three weeks<span className="n">{pushes.length}</span></h3>
        <Card sub={`Deployments and upgrades as they happened: from build pipelines (POST /api/hooks/deploy), finished release windows, events added by hand, and version changes Hex noticed. They’re blue on the calendar.`}>
          <ol className="rl-list">{pushes.map((r) => <Push key={r.id} r={r} fmt={fmt} />)}
            {!pushes.length && <li className="muted">Nothing pushed in the last three weeks.</li>}</ol>
        </Card></section>
    </>
  );
}
const SRC = { pipeline: 'from the build pipeline', hex: 'noticed by Hex', person: 'added by hand', agent: 'from the agent', sample: 'sample data' };
function Push({ r, fmt }) {
  return (
    <li className="rl-item">
      <span className="rl-ic" aria-hidden="true"><Icon name={r.kind === 'restart' ? 'layers' : 'upload'} size={14} /></span>
      <span className="rl-body"><strong>{r.title}</strong>{r.detail && <span className="muted">{r.detail}</span>}
        <span className="rl-meta">{fmt.day(r.at)}, {fmt.time(r.at)} · {r.target ? <Link className="link" to={`/hex/monDb/${r.target.id}`}>{r.target.name}</Link> : 'every database'} · {r.who ? `by ${r.who}` : SRC[r.source] || r.source}</span></span>
    </li>
  );
}
function WindowCard({ w, fmt, open, finished }) {
  const run = finished ? w.last : w.current || w.next || w.last;
  const block = w.clashes.find((c) => c.freeze.mode === 'block'), warn = w.clashes.find((c) => c.freeze.mode === 'warn');
  const pct = w.phase === 'in_progress' && w.current ? Math.min(100, Math.max(0, (100 * (Date.now() - new Date(w.current.start))) / (new Date(w.current.end) - new Date(w.current.start)))) : null;
  return (
    <button type="button" className={`mt-card ph-${finished ? 'finished' : w.phase} cat-${catOf(w)}`} onClick={() => open(w.id)}>
      <div className="mt-card-head"><span className="mt-kind"><Icon name={KINDS[w.kind]?.[1] || 'flag'} size={16} /></span>
        <span className="mt-card-title"><strong>{w.title}</strong><span className="muted">{KINDS[w.kind]?.[0]}{w.ticket ? ` · ${w.ticket}` : ''}</span></span>
        <Pill m={PHASE} k={finished ? 'finished' : w.phase} /></div>
      <div className="mt-when"><Icon name="calendar" size={14} /><span>{run ? fmt.span(run.start, run.end) : 'No more runs'}{w.repeat?.freq !== 'none' && <span className="muted mt-rep">{w.repeatText}</span>}</span></div>
      {pct !== null && <div className="mt-progress" aria-label={`${Math.round(pct)}% through`}><i style={{ width: `${pct}%` }} /></div>}
      <div className="mt-dbs">{where(w).map((n) => <span key={n} className="mt-db"><Icon name="database" size={12} />{n}</span>)}</div>
      <div className="mt-facts">
        <Pill m={IMPACT} k={w.impact} />
        <span className="mt-alerts" title={w.rules.map((r) => r.text).join('\n')}><Icon name={MODE_ICON[w.alerts.mode]} size={13} />{w.alerts.mode === 'silence' ? 'Alerts off' : w.alerts.mode === 'custom' ? `Own workflow (${w.rules.length} rules)` : 'Recommended alerts'}</span>
        {w.owner && <span className="muted"><Icon name="user" size={13} /> {w.owner.name}</span>}
      </div>
      {finished && w.last?.outcome && <div className={`mt-outcome ${w.last.ok === false ? 'bad' : 'good'}`}><Icon name={w.last.ok === false ? 'alert' : 'check'} size={14} />{w.last.outcome}</div>}
      {!finished && w.phase === 'in_progress' && Object.keys(w.held).length > 0 && <div className="mt-held">So far: {Object.entries(w.held).map(([a, n]) => `${n} ${{ notify: 'sent', owner: 'to the owner', expected: 'expected', hold: 'held' }[a]}`).join(' · ')}</div>}
      {!finished && block && !w.emergency && w.status !== 'approved' && (w.repeat?.freq === 'none' || !w.repeat) && <div className="mt-clash bad"><Icon name="alert" size={14} />In the freeze “{block.freeze.name}”: can’t be approved as it is</div>}
      {!finished && block && !w.emergency && (w.status === 'approved' || (w.repeat && w.repeat.freq !== 'none')) && <div className="mt-clash warn"><Icon name="calendar" size={14} />Skips {w.skippedRuns > 1 ? `${w.skippedRuns} runs` : 'a run'} during “{block.freeze.name}”</div>}
      {!finished && block && w.emergency && <div className="mt-clash warn"><Icon name="zap" size={14} />Emergency during “{block.freeze.name}”</div>}
      {!finished && !block && warn && <div className="mt-clash warn"><Icon name="alert" size={14} />During “{warn.freeze.name}” (warning)</div>}
    </button>
  );
}

/* ---------- calendar ---------- */
function CalendarView({ M, fmt, month, setMonth, open }) {
  const [sel, setSel] = useState(null);
  const first = new Date(month.getFullYear(), month.getMonth(), 1), start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7)); // weeks start Monday
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const runs = M.items.filter((w) => !['cancelled', 'rejected'].includes(w.status)).flatMap((w) => w.runs.map((r) => ({ ...r, w })));
  const byDay = {};
  for (const r of runs) { for (let t = new Date(r.start).getTime(); t < new Date(r.end).getTime(); t += DAY) (byDay[fmt.key(t)] ||= []).push(r); const k = fmt.key(new Date(r.end).getTime() - 1); if (!(byDay[k] || []).includes(r)) (byDay[k] ||= []).push(r); }
  const pushDay = {};
  for (const r of M.releases || []) (pushDay[fmt.key(r.at)] ||= []).push(r);
  const frz = (k) => M.freezes.filter((f) => fmt.key(f.starts) <= k && k <= fmt.key(new Date(f.ends).getTime() - 1));
  const hol = (k) => M.holidays.filter((h) => h.date === k);
  const today = keyOf(new Date()), cur = month.getMonth();
  const shift = (n) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const selK = sel || today;
  return (
    <Card title={month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })} sub={`Times in ${fmt.zone(new Date())}. Hatched days are change freezes; holidays are listed for the regions you chose.`}
      end={<span className="tabs"><button className="btn small" onClick={() => shift(-1)} aria-label="Previous month">‹</button><button className="btn small" onClick={() => { setMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1)); setSel(null); }}>Today</button><button className="btn small" onClick={() => shift(1)} aria-label="Next month">›</button></span>}>
      <div className="mc-grid" role="grid" aria-label="Maintenance calendar">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="mc-dow" role="columnheader">{d}</div>)}
        {days.map((d) => { const k = keyOf(d), fz = frz(k), items = byDay[k] || [], hs = hol(k), pushed = pushDay[k] || [], room = Math.max(1, 3 - Math.min(pushed.length, 1));
          return (
            <div key={k} role="gridcell" tabIndex={0} aria-selected={selK === k} onClick={() => setSel(k)} onKeyDown={(e) => { if (e.key === 'Enter') setSel(k); }}
              className={`mc-day ${d.getMonth() !== cur ? 'other' : ''} ${k === today ? 'today' : ''} ${fz.some((f) => f.mode === 'block') ? 'frz-block' : fz.length ? 'frz-warn' : ''} ${selK === k ? 'sel' : ''}`}>
              <span className="mc-num">{d.getDate()}</span>
              {fz.slice(0, 1).map((f) => <span key={f.id} className={`mc-frz ${f.mode}`} title={f.name}>{f.mode === 'block' ? '⛔' : '▲'} {f.name}</span>)}
              {hs.length > 0 && <span className="mc-hol" title={hs.map((h) => `${h.name} (${h.region})`).join('\n')}>{[...new Set(hs.map((h) => h.region))].join(', ')} · {hs[0].name}{hs.length > 1 ? ` +${hs.length - 1}` : ''}</span>}
              {items.slice(0, room).map((r) => <button key={r.w.id + String(r.start)} type="button" className={`mc-ev cat-${catOf(r.w)} st-${r.w.status} ${r.blocked ? 'blocked' : ''}`} onClick={(e) => { e.stopPropagation(); open(r.w.id); }}
                title={`${r.w.title}\n${fmt.span(r.start, r.end)}`}>{fmt.key(r.start) === k ? fmt.time(r.start) : '…'} {r.w.title}</button>)}
              {pushed.length > 0 && <span className="mc-push" title={pushed.map((r) => `${fmt.time(r.at)} ${r.title}${r.target ? ` (${r.target.name})` : ''}`).join('\n')}>
                <Icon name="upload" size={11} />{pushed.length === 1 ? pushed[0].title : `${pushed.length} pushes`}</span>}
              {items.length > room && <span className="mc-more">+{items.length - room} more</span>}
            </div>); })}
      </div>
      <div className="gv-legend">
        <span><i className="gv-sw cat-hard" />Hard maintenance (down)</span><span><i className="gv-sw cat-minor" />Minor maintenance</span><span><i className="gv-sw cat-release" />Planned release</span><span><i className="gv-sw mc-sw-push" />Pushed</span>
        <span><i className="gv-sw mc-sw-req" />Dashed: waiting for approval</span><span><s>Struck through</s>: skipped, falls in a freeze</span><span><i className="gv-sw mc-sw-block" />⛔ Freeze: no changes</span><span><i className="gv-sw mc-sw-warn" />▲ Freeze: warning</span></div>
      <DayAgenda k={selK} runs={byDay[selK] || []} pushes={pushDay[selK] || []} freezes={frz(selK)} holidays={hol(selK)} fmt={fmt} open={open} />
    </Card>
  );
}
function DayAgenda({ k, runs, pushes = [], freezes, holidays, fmt, open }) {
  const d = new Date(`${k}T12:00:00`);
  return (
    <div className="mc-agenda">
      <h4>{d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</h4>
      {freezes.map((f) => <p key={f.id} className={`mc-ag-frz ${f.mode}`}><Icon name={f.mode === 'block' ? 'lock' : 'alert'} size={14} /><strong>{f.name}</strong> · {fmt.span(f.starts, f.ends)} · {f.mode === 'block' ? 'no changes' : 'changes get a warning'}</p>)}
      {holidays.map((h) => <p key={h.region + h.name} className="muted"><Icon name="flag" size={14} /> {h.name} ({h.region})</p>)}
      {runs.map((r) => <button key={r.w.id + String(r.start)} type="button" className={`mc-ag-item cat-${catOf(r.w)}`} onClick={() => open(r.w.id)}>
        <span className="mc-ag-time">{fmt.time(r.start)}–{fmt.time(r.end)}</span><strong>{r.w.title}</strong><span className="muted">{where(r.w).join(', ')}</span><Pill m={IMPACT} k={r.w.impact} />{r.w.status === 'requested' && <Pill m={PHASE} k="waiting" />}</button>)}
      {pushes.length > 0 && <ol className="rl-list">{pushes.map((r) => <Push key={r.id} r={r} fmt={fmt} />)}</ol>}
      {!runs.length && !pushes.length && !freezes.length && !holidays.length && <p className="muted">Nothing planned or pushed.</p>}
    </div>
  );
}

/* ---------- freezes ---------- */
function FreezesView({ M, fmt, dba, reload }) {
  const [rec, reloadRec] = useLoad(() => api.get('/api/maintenance-freezes/recommended'), []);
  const [msg, setMsg] = useState(null), [adding, setAdding] = useState(false);
  const regions = rec?.regions || M.regions;
  const toggle = async (r) => { const next = regions.includes(r) ? regions.filter((x) => x !== r) : [...regions, r]; await api.put('/api/maintenance-freezes/regions', { regions: next }); reloadRec(); reload(); };
  const accept = async (f) => { try { await api.post('/api/maintenance-freezes', { name: f.name, startsAt: f.starts, endsAt: f.ends, scope: f.scope, region: f.region, mode: f.mode, why: f.why, key: f.key, source: f.source }); reloadRec(); reload(); } catch (e) { setMsg(e.message); } };
  const acceptAll = async () => { for (const f of rec.items) await api.post('/api/maintenance-freezes', { name: f.name, startsAt: f.starts, endsAt: f.ends, scope: f.scope, region: f.region, mode: f.mode, why: f.why, key: f.key, source: f.source }).catch(() => {}); reloadRec(); reload(); };
  const dismiss = async (f) => { await api.post('/api/maintenance-freezes/dismiss', { key: f.key }); reloadRec(); };
  const setMode = async (f, mode) => { await api.put(`/api/maintenance-freezes/${f.id}`, { name: f.name, startsAt: f.starts, endsAt: f.ends, scope: f.scope, region: f.region, mode, why: f.why }); reload(); };
  const remove = async (f) => { if (!window.confirm(`Remove the freeze “${f.name}”?`)) return; await api.del(`/api/maintenance-freezes/${f.id}`); reload(); };
  const upcoming = M.freezes.filter((f) => new Date(f.ends) > Date.now());
  return (
    <>
      <Notice kind="error">{msg}</Notice>
      <Card title="Freezes in place" sub="⛔ Block: a window that falls in it can’t be approved unless it’s marked an emergency, with a reason. ▲ Warn: it can, with a warning. A region’s freeze covers that region’s databases and any without a region."
        end={dba && <button className="btn small" onClick={() => setAdding(!adding)}><Icon name="plus" size={14} />{adding ? 'Close' : 'Add a freeze'}</button>}>
        {adding && <FreezeForm M={M} fmt={fmt} onDone={() => { setAdding(false); reload(); }} />}
        <ul className="fz-list">{upcoming.map((f) => (
          <li key={f.id} className={`fz-${f.mode}`}>
            <span className="fz-icon" aria-hidden="true">{f.mode === 'block' ? '⛔' : '▲'}</span>
            <div><strong>{f.name}</strong><div className="muted">{fmt.span(f.starts, f.ends)}{f.region ? localSpan(f.starts, f.ends, M.allRegions.find((r) => r.id === f.region)?.tz) : ''} · {f.scope === 'all' ? 'every database' : `${f.region} databases`} · {f.source === 'holiday' ? 'regional holiday' : f.source === 'business' ? 'business calendar' : 'added by hand'}</div>
              {f.why && <div className="muted fz-why">{f.why}</div>}</div>
            {dba ? <span className="tabs"><Tabs label="Mode" value={f.mode} onChange={(m) => setMode(f, m)} items={[{ id: 'block', name: 'Block' }, { id: 'warn', name: 'Warn' }]} /><button className="btn small" onClick={() => remove(f)} aria-label={`Remove ${f.name}`}><Icon name="close" size={14} /></button></span>
              : <span className={`pill ${f.mode === 'block' ? 'bad' : 'warn'}`}>{f.mode === 'block' ? 'Block' : 'Warn'}</span>}
          </li>))}
          {!upcoming.length && <li className="muted">No freezes yet. Accept the recommended ones below.</li>}</ul>
      </Card>
      <Card title="Recommended freezes" sub="From public holidays in the regions you work in (fewer people around if a change goes wrong), year-end, and quarter-end close. Hex suggests 6 PM the working day before to 8 AM the working day after."
        end={dba && rec?.items.length > 0 && <button className="btn small primary" onClick={acceptAll}>Accept all {rec.items.length}</button>}>
        <div className="fz-regions" role="group" aria-label="Regions">{M.allRegions.map((r) => <button key={r.id} type="button" className="db-kind" aria-pressed={regions.includes(r.id)} disabled={!dba} onClick={() => toggle(r.id)} title={r.name}><strong>{r.id}</strong><span>{r.name}</span></button>)}</div>
        {!rec ? <Loading /> : <ul className="fz-list fz-rec">{rec.items.slice(0, 40).map((f) => (
          <li key={f.key} className={`fz-${f.mode}`}>
            <span className="fz-icon" aria-hidden="true">{f.mode === 'block' ? '⛔' : '▲'}</span>
            <div><strong>{f.name}</strong><div className="muted">{fmt.span(f.starts, f.ends)}{f.region ? localSpan(f.starts, f.ends, M.allRegions.find((r) => r.id === f.region)?.tz) : ''} · {f.mode === 'block' ? 'block' : 'warn'}</div><div className="muted fz-why">{f.why}</div></div>
            {dba && <span className="tabs"><button className="btn small primary" onClick={() => accept(f)}>Accept</button><button className="btn small" onClick={() => dismiss(f)}>Dismiss</button></span>}
          </li>))}
          {!rec.items.length && <li className="muted">Every recommendation for the next year is accepted or dismissed.</li>}</ul>}
        <p className="muted" style={{ fontSize: 12, margin: '10px 0 0' }}>Holidays that follow the lunar calendar (Diwali, Eid, Lunar New Year) aren’t worked out here; add those freezes by hand.</p>
      </Card>
    </>
  );
}
function FreezeForm({ M, fmt, onDone }) {
  const [f, setF] = useState({ name: '', starts: fmt.input(Date.now() + 7 * DAY).slice(0, 11) + '18:00', ends: fmt.input(Date.now() + 9 * DAY).slice(0, 11) + '08:00', scope: 'all', region: M.regions[0] || 'US', mode: 'block', why: '' });
  const [msg, setMsg] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => { try { await api.post('/api/maintenance-freezes', { name: f.name, startsAt: fromInput(f.starts, M.tz), endsAt: fromInput(f.ends, M.tz), scope: f.scope, region: f.region, mode: f.mode, why: f.why }); onDone(); } catch (e) { setMsg(e.message); } };
  return (
    <div className="hx-form fz-form">
      <Field label="Name"><input value={f.name} onChange={set('name')} placeholder="Diwali, plant shutdown, audit week…" /></Field>
      <Field label={`Starts (${fmt.zone(new Date())})`}><input type="datetime-local" value={f.starts} onChange={set('starts')} /></Field>
      <Field label="Ends"><input type="datetime-local" value={f.ends} onChange={set('ends')} /></Field>
      <Field label="Applies to"><select value={f.scope} onChange={set('scope')}><option value="all">Every database</option><option value="region">One region’s databases</option></select></Field>
      {f.scope === 'region' && <Field label="Region"><select value={f.region} onChange={set('region')}>{M.allRegions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>}
      <Field label="Mode"><select value={f.mode} onChange={set('mode')}><option value="block">Block: no changes without an emergency reason</option><option value="warn">Warn only</option></select></Field>
      <Field label="Why"><input value={f.why} onChange={set('why')} /></Field>
      {msg && <Notice kind="error">{msg}</Notice>}
      <div className="tabs"><button className="btn primary" onClick={save} disabled={!f.name.trim()}>Add the freeze</button></div>
    </div>
  );
}

/* ---------- one window ---------- */
function WindowDetail({ id, M, fmt, onClose, onEdit, onChanged }) {
  const [w, reload, err] = useLoad(() => api.get(`/api/maintenance/${id}`), [id]);
  const [note, setNote] = useState(''), [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onClose]);
  const act = async (path, body) => { setBusy(true); setMsg(null); try { await api.post(`/api/maintenance/${id}/${path}`, body); reload(); onChanged(); } catch (e) { setMsg(e.message); } setBusy(false); };
  const dba = M.role === 'dba';
  const mine = w && w.requestedBy?.id === M.me;
  return (
    <div className="fx-scrim" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="fx-dialog mt-dialog" role="dialog" aria-modal="true" aria-label="Maintenance window">
        {err ? <Notice kind="error">{err.message}</Notice> : !w ? <Loading /> : <>
          <div className="mt-d-head"><span className="mt-kind big"><Icon name={KINDS[w.kind]?.[1]} size={20} /></span><div><h2>{w.title}</h2><div className="muted">{KINDS[w.kind]?.[0]}{w.ticket ? ` · ${w.ticket}` : ''}</div></div>
            <button className="btn small" onClick={onClose} aria-label="Close" style={{ marginLeft: 'auto' }}><Icon name="close" size={16} /></button></div>
          <div className="tabs"><Pill m={PHASE} k={w.phase} /><Pill m={IMPACT} k={w.impact} />{w.emergency && <span className="pill bad"><Icon name="zap" size={12} />Emergency</span>}</div>
          {w.details && <p style={{ margin: 0 }}>{w.details}</p>}
          <div className="est-kv">
            <span>When</span><span>{(w.current || w.next) ? fmt.span((w.current || w.next).start, (w.current || w.next).end) : 'No more runs'}<br /><span className="muted">{w.repeatText} · {dur(w.minutes)} · grace {w.graceMin} min</span></span>
            <span>Databases</span><span>{w.targets.map((t) => <Link key={t.id} className="link" to={`/hex/monDb/${t.id}`} style={{ marginRight: 10 }}>{t.name}{t.region ? ` (${t.region})` : ''}</Link>)}{w.estate.map((e) => <Link key={e.id} className="link" to={`/hex/dbEstate/${e.id}`} style={{ marginRight: 10 }}>{e.name}</Link>)}</span>
            <span>Owner</span><span>{w.owner?.name || '—'}</span>
            <span>Scheduled by</span><span>{w.requestedBy?.name || '—'}</span>
            <span>{w.status === 'rejected' ? 'Turned down by' : 'Approved by'}</span><span>{w.decidedBy ? `${w.decidedBy.name}${w.decisionNote ? `: “${w.decisionNote}”` : ''}` : <span className="muted">Not yet: a DBA other than {w.requestedBy?.name || 'the requester'} approves it</span>}</span>
            {w.emergency && <><span>Emergency reason</span><span>{w.emergencyReason}</span></>}
          </div>
          {w.clashes.length > 0 && <div className="mt-clashes">{[...new Map(w.clashes.map((c) => [c.freeze.name, c])).values()].map((c) => <div key={c.freeze.name} className={`mt-clash ${c.freeze.mode === 'block' ? 'bad' : 'warn'}`}>
            <Icon name="alert" size={14} />{fmt.span(c.start, c.end)} falls in “{c.freeze.name}” ({c.freeze.mode === 'block' ? (w.emergency ? 'allowed as an emergency' : 'blocked') : 'warning'})</div>)}</div>}
          <h3 className="mt-sub">Alerts while it runs</h3>
          <p className="muted" style={{ margin: 0 }}>{M.modes[w.alerts.mode]}. Rules are checked top to bottom; the first that matches decides. Alerts on other databases aren’t affected. Anything still open {w.graceMin} minutes after the window ends is sent as usual.</p>
          <ol className="wf-rules">{w.rules.map((r, i) => <li key={i}><span className="wf-when">{r.severity === 'any' ? 'Any severity' : r.severity[0].toUpperCase() + r.severity.slice(1)}, {r.area === 'any' ? 'any area' : M.areas[r.area].toLowerCase()}</span><Icon name="chevron" size={14} /><span className={`wf-act a-${r.action}`}>{M.actions[r.action]}</span></li>)}
            <li className="wf-fallback"><span className="wf-when">Anything else</span><Icon name="chevron" size={14} /><span className="wf-act a-notify">Send to everyone as usual</span></li></ol>
          {w.log?.length > 0 && <><h3 className="mt-sub">What the workflow decided</h3>
            <ul className="wf-log">{w.log.slice(0, 12).map((l) => <li key={l.id}><span className={`wf-act a-${l.action}`}>{{ notify: 'Sent', owner: 'Owner only', expected: 'Expected', hold: 'Held' }[l.action]}</span><span>{l.title}</span><span className="muted">{fmt.time(l.at)} · {l.rule}</span></li>)}</ul></>}
          {w.history?.length > 0 && <><h3 className="mt-sub">Past runs</h3>
            <ul className="wf-log">{w.history.slice(0, 6).map((h) => <li key={h.starts_at}><Icon name={h.outcome_ok === false ? 'alert' : 'check'} size={14} /><span>{fmt.span(h.starts_at, h.ends_at)}</span><span className="muted">{h.outcome}</span></li>)}</ul></>}
          {msg && <Notice kind="error">{msg}</Notice>}
          {dba && !['cancelled', 'rejected'].includes(w.status) && <div className="mt-actions">
            {w.status === 'requested' && !mine && <><input className="mt-note" placeholder="Note for the requester (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              <button className="btn primary" disabled={busy} onClick={() => act('approve', { note })}><Icon name="approve" size={16} />Approve</button><button className="btn" disabled={busy} onClick={() => act('reject', { note })}>Turn down</button></>}
            {w.status === 'requested' && mine && <span className="muted">Waiting for another DBA to approve.</span>}
            <button className="btn" onClick={() => onEdit(w)}><Icon name="pen" size={16} />Change</button>
            <button className="btn danger" onClick={() => { if (window.confirm(`Cancel “${w.title}”${w.repeat.freq !== 'none' ? ' and every future run' : ''}?`)) act('cancel'); }}>Cancel the window</button></div>}
        </>}
      </div>
    </div>
  );
}

/* ---------- scheduling ---------- */
function WindowEditor({ start, M, fmt, onClose }) {
  const [targets] = useLoad(() => api.get('/api/monitor/targets'), []);
  const [meta] = useLoad(() => api.get('/api/monitor/meta'), []);
  const [people] = useLoad(() => api.get('/api/people'), []);
  const editing = !!start.id;
  const tomorrow = fmt.input(Date.now() + DAY).slice(0, 11) + '22:00';
  const [f, setF] = useState(() => ({ title: start.title || '', kind: start.kind || 'patch', details: start.details || '', targetIds: start.targetIds || [], estateIds: start.estateIds || [],
    when: start.startsAt ? fmt.input(start.startsAt) : tomorrow, minutes: start.minutes || 120, repeat: start.repeat || { freq: 'none' }, impact: start.impact || 'none', ticket: start.ticket || '',
    ownerId: start.owner?.id || '', alerts: start.alerts?.mode === 'custom' ? start.alerts : { mode: start.alerts?.mode || 'expected', rules: [] }, graceMin: start.graceMin ?? 30,
    emergency: !!start.emergency, emergencyReason: start.emergencyReason || '' }));
  const [check, setCheck] = useState(null), [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const body = () => ({ title: f.title, kind: f.kind, details: f.details, targetIds: f.targetIds, estateIds: f.estateIds, startsAt: fromInput(f.when, M.tz), minutes: Number(f.minutes), tz: M.tz,
    repeat: { ...f.repeat, until: f.repeat.until || null }, impact: f.impact, ticket: f.ticket, ownerId: f.ownerId || null, alerts: f.alerts.mode === 'custom' ? f.alerts : { mode: f.alerts.mode, rules: [] },
    graceMin: Number(f.graceMin), emergency: f.emergency, emergencyReason: f.emergencyReason });
  // check the schedule against freezes as it's typed
  useEffect(() => { if (!f.when || (!f.targetIds.length && !f.estateIds.length)) { setCheck(null); return undefined; }
    const h = setTimeout(() => { api.post('/api/maintenance/check', { ...body(), title: f.title || 'Draft' }).then(setCheck).catch(() => setCheck(null)); }, 400); return () => clearTimeout(h);
  }, [f.when, f.minutes, JSON.stringify(f.repeat), f.targetIds.join(), f.estateIds.join(), f.emergency]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => { setBusy(true); setMsg(null); try { const r = editing ? await api.put(`/api/maintenance/${start.id}`, body()) : await api.post('/api/maintenance', body()); onClose(r); } catch (e) { setMsg(e.message); } setBusy(false); };
  const toggleIn = (k, v) => setF({ ...f, [k]: f[k].includes(v) ? f[k].filter((x) => x !== v) : [...f[k], v] });
  const rules = f.alerts.rules?.length ? f.alerts.rules : M.recommended.map(({ severity, area, action }) => ({ severity, area, action }));
  const setRules = (rs) => setF({ ...f, alerts: { mode: 'custom', rules: rs } });
  const blocks = check?.clashes.filter((c) => c.freeze.mode === 'block') || [];
  const linked = new Set((targets || []).map((t) => t.estateId).filter(Boolean));
  return (
    <div className="fx-scrim" role="presentation">
      <div className="fx-dialog mt-dialog mt-editor" role="dialog" aria-modal="true" aria-label={editing ? 'Change maintenance' : 'Schedule maintenance'}>
        <div className="mt-d-head"><h2>{editing ? 'Change maintenance' : 'Schedule maintenance'}</h2><button className="btn small" onClick={() => onClose(null)} aria-label="Close" style={{ marginLeft: 'auto' }}><Icon name="close" size={16} /></button></div>
        <p className="muted" style={{ margin: 0 }}>A DBA other than you approves it{editing && start.status === 'approved' ? '. Changing when or where it runs, or how it alerts, needs approving again' : ''}.</p>
        <div className="hx-form">
          <Field label="What’s being done"><input value={f.title} onChange={set('title')} placeholder="Apply 19.22 to EBSPRD" /></Field>
          <Field label="Kind"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value, impact: e.target.value === 'release' && f.impact === 'downtime' ? 'none' : f.impact })}>{Object.entries(KINDS).map(([k, [n]]) => <option key={k} value={k}>{n}</option>)}</select></Field>
          <Field label={`Starts (${fmt.zone(new Date())})`}><input type="datetime-local" value={f.when} onChange={set('when')} /></Field>
          <Field label="Lasts"><select value={f.minutes} onChange={set('minutes')}>{[30, 60, 90, 120, 180, 240, 360, 480, 720, 1440].map((m) => <option key={m} value={m}>{dur(m)}</option>)}</select></Field>
          <Field label="Repeats"><select value={f.repeat.freq} onChange={(e) => setF({ ...f, repeat: { ...f.repeat, freq: e.target.value } })}>
            <option value="none">Once</option><option value="daily">Daily</option><option value="weekly">Weekly, same day</option><option value="monthly_nth">Monthly, same weekday (e.g. second Sunday)</option><option value="monthly_day">Monthly, same date</option></select></Field>
          {f.repeat.freq !== 'none' && <Field label="Until (optional)"><input type="date" value={f.repeat.until || ''} onChange={(e) => setF({ ...f, repeat: { ...f.repeat, until: e.target.value } })} /></Field>}
          <Field label="Impact"><select value={f.impact} onChange={set('impact')}>{Object.entries(IMPACT).map(([k, [n]]) => <option key={k} value={k}>{n}</option>)}</select></Field>
          <Field label="Change ticket"><input value={f.ticket} onChange={set('ticket')} placeholder="CHG-…" /></Field>
          <Field label="Owner"><select value={f.ownerId} onChange={set('ownerId')}><option value="">You</option>{(people || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Grace after it ends" hint="Alerts follow the workflow until then"><select value={f.graceMin} onChange={set('graceMin')}>{[0, 15, 30, 45, 60, 120].map((m) => <option key={m} value={m}>{m ? dur(m) : 'None'}</option>)}</select></Field>
        </div>
        <Field label="Details"><textarea rows={2} value={f.details} onChange={set('details')} placeholder="What will happen, in what order, and how to roll back" /></Field>
        <div><div className="ag-label">Monitored databases</div><div className="mt-pick">{(targets || []).map((t) => <button key={t.id} type="button" className="db-kind" aria-pressed={f.targetIds.includes(t.id)} onClick={() => toggleIn('targetIds', t.id)}><Icon name="database" size={13} />{t.name}{t.region ? <span className="muted">{t.region}</span> : null}</button>)}</div></div>
        <div><div className="ag-label">Other estate databases <span className="muted" style={{ textTransform: 'none', letterSpacing: 0 }}>(not monitored by Hex)</span></div>
          <div className="mt-pick">{(meta?.estate || []).filter((e) => !linked.has(e.id)).map((e) => <button key={e.id} type="button" className="db-kind" aria-pressed={f.estateIds.includes(e.id)} onClick={() => toggleIn('estateIds', e.id)}>{e.database}</button>)}</div></div>

        <h3 className="mt-sub">Alerts while it runs</h3>
        <div className="wf-modes" role="radiogroup" aria-label="Alert handling">{Object.entries(M.modes).map(([k, label]) => (
          <label key={k} className={`wf-mode ${f.alerts.mode === k ? 'on' : ''}`}><input type="radio" name="mode" checked={f.alerts.mode === k} onChange={() => setF({ ...f, alerts: { mode: k, rules: k === 'custom' ? rules : [] } })} />
            <Icon name={MODE_ICON[k]} size={16} /><span><strong>{{ silence: 'Turn alerts off', expected: 'Recommended', custom: 'My own workflow' }[k]}</strong><span className="muted">{label.split(': ').slice(1).join(': ') || label}</span></span></label>))}</div>
        {f.alerts.mode === 'silence' && <Notice>Every alert on these databases is held back while the window runs: no incident and no notification. If something is still wrong {f.graceMin} minutes after it ends, Hex raises it as usual.</Notice>}
        {f.alerts.mode !== 'silence' && <div className="wf-editor">
          <p className="muted" style={{ margin: '0 0 6px' }}>Checked top to bottom: the first rule that matches decides. {f.alerts.mode === 'expected' ? 'Switch to “My own workflow” to change them.' : ''}</p>
          <ol className="wf-rules edit">{(f.alerts.mode === 'custom' ? rules : M.recommended).map((r, i, all) => (
            <li key={i}>
              <select aria-label="Severity" value={r.severity} disabled={f.alerts.mode !== 'custom'} onChange={(e) => setRules(all.map((x, j) => (j === i ? { ...x, severity: e.target.value } : x)))}>
                <option value="any">Any severity</option><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option></select>
              <select aria-label="Area" value={r.area} disabled={f.alerts.mode !== 'custom'} onChange={(e) => setRules(all.map((x, j) => (j === i ? { ...x, area: e.target.value } : x)))}>
                <option value="any">Any area</option>{Object.entries(M.areas).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
              <Icon name="chevron" size={14} />
              <select aria-label="Then" value={r.action} disabled={f.alerts.mode !== 'custom'} className={`a-${r.action}`} onChange={(e) => setRules(all.map((x, j) => (j === i ? { ...x, action: e.target.value } : x)))}>
                {Object.entries(M.actions).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
              {f.alerts.mode === 'custom' && <span className="wf-ctl">
                <button type="button" className="btn small" disabled={i === 0} onClick={() => { const a = [...all]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; setRules(a); }} aria-label="Move up">↑</button>
                <button type="button" className="btn small" disabled={i === all.length - 1} onClick={() => { const a = [...all]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; setRules(a); }} aria-label="Move down">↓</button>
                <button type="button" className="btn small" onClick={() => setRules(all.filter((_, j) => j !== i))} aria-label="Remove rule"><Icon name="close" size={13} /></button></span>}
            </li>))}
            <li className="wf-fallback"><span className="wf-when">Anything else</span><Icon name="chevron" size={14} /><span className="wf-act a-notify">Send to everyone as usual</span></li></ol>
          {f.alerts.mode === 'custom' && <div className="tabs"><button type="button" className="btn small" onClick={() => setRules([...rules, { severity: 'any', area: 'any', action: 'expected' }])}><Icon name="plus" size={14} />Add a rule</button>
            <button type="button" className="btn small" onClick={() => setRules(M.recommended.map(({ severity, area, action }) => ({ severity, area, action })))}>Start from the recommended rules</button></div>}
        </div>}

        {check && <div className="mt-check">
          <div className="ag-label">Next runs</div>
          <div className="muted">{check.repeatText}: {check.runs.slice(0, 4).map((r) => fmt.span(r.start, r.end)).join(' · ') || 'none in the next year'}</div>
          {check.clashes.length > 0 && [...new Map(check.clashes.map((c) => [c.freeze.name, c])).values()].map((c) => <div key={c.freeze.name} className={`mt-clash ${c.freeze.mode === 'block' ? 'bad' : 'warn'}`}><Icon name="alert" size={14} />{fmt.span(c.start, c.end)} falls in “{c.freeze.name}” ({c.freeze.mode === 'block' ? 'blocks changes' : 'warning only'})</div>)}
          {!check.clashes.length && <div className="mt-clash good"><Icon name="check" size={14} />Clear of every freeze</div>}
        </div>}
        {(blocks.length > 0 || f.emergency) && <div className="mt-emerg">
          <label className="hx-check"><input type="checkbox" checked={f.emergency} onChange={set('emergency')} /> This is an emergency: it can’t wait until the freeze ends</label>
          {f.emergency && <Field label="Why it can’t wait" hint="The approver and the activity log see this"><textarea rows={2} value={f.emergencyReason} onChange={set('emergencyReason')} /></Field>}</div>}
        {msg && <Notice kind="error">{msg}</Notice>}
        <div className="tabs"><button className="btn primary" onClick={save} disabled={busy || f.title.trim().length < 3 || (!f.targetIds.length && !f.estateIds.length)}>{busy ? 'Saving…' : editing ? 'Save changes' : 'Ask for approval'}</button><button className="btn" onClick={() => onClose(null)}>Cancel</button></div>
      </div>
    </div>
  );
}

/** For a database's monitoring page: the window running now, or the next one. */
export function MaintenanceBanner({ targetId }) {
  const [m] = useLoad(() => api.get(`/api/monitor/targets/${targetId}/maintenance`), [targetId]);
  if (!m || (!m.active.length && !m.next)) return null;
  const a = m.active[0], t = (d) => new Date(d).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return a ? <div className="mt-banner on"><Icon name="wrench" size={16} /><span><strong>In maintenance{a.inGrace ? ' (grace period)' : ''}:</strong> {a.title}, until {t(a.end)}. Alerts: {a.mode === 'silence' ? 'held back' : a.mode === 'custom' ? 'the window’s own workflow' : 'only real damage is sent'}.</span><Link className="link" to={`/hex/maint?id=${a.id}`}>Open →</Link></div>
    : <div className="mt-banner"><Icon name="calendar" size={16} /><span>Next maintenance: <strong>{m.next.title}</strong>, {t(m.next.start)}{m.next.status === 'requested' ? ' (waiting for approval)' : ''}.</span><Link className="link" to={`/hex/maint?id=${m.next.id}`}>Open →</Link></div>;
}
