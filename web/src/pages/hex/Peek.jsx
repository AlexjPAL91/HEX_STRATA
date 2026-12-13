// The hover panel on Live monitoring: rest on a database (card, hexagon or heatmap row) and a larger window opens beside it,
// with how healthy it is over the last three hours and what there is to check, by severity. Clicking the database, or the
// panel's button, opens its Inteli-Board.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Icon } from '../../components/icons.jsx';
import { LineChart, fmtUnit } from './charts.jsx';

const OPEN_MS = 320, CLOSE_MS = 220, FRESH_MS = 60e3;
// what to chart, in order of preference; the first four this database reports are shown
const SIGNALS = ['response_ms', 'db_load', 'cpu_pct', 'connections_pct', 'tps', 'queries_per_sec', 'cache_hit_pct', 'log_used_pct', 'replication_lag_sec', 'active_sessions'];
const cache = new Map();

async function load(id) {
  const c = cache.get(id);
  if (c && Date.now() - c.at < FRESH_MS) return c;
  const from = new Date(Date.now() - 3 * 3600e3).toISOString();
  const [intel, series, events] = await Promise.all([
    api.get(`/api/monitor/targets/${id}/intel`),
    api.get(`/api/monitor/targets/${id}/series?range=3h&metrics=${SIGNALS.join(',')}`),
    api.get(`/api/monitor/events?target=${id}&from=${from}`).catch(() => []),
  ]);
  const v = { intel, series, events, at: Date.now() };
  cache.set(id, v);
  return v;
}

/** Hover state for a page: bind(target) gives the handlers for each database's element; <PeekPanel {...peek} /> draws it. */
export function usePeek() {
  const [state, setState] = useState(null); // { t, rect }
  const timer = useRef(null);
  const inside = useRef(false);
  const clear = () => { clearTimeout(timer.current); timer.current = null; };
  const show = useCallback((t, el) => { clear(); timer.current = setTimeout(() => setState({ t, rect: el.getBoundingClientRect() }), OPEN_MS); load(t.id).catch(() => {}); }, []);
  const hide = useCallback(() => { clear(); timer.current = setTimeout(() => { if (!inside.current) setState(null); }, CLOSE_MS); }, []);
  useEffect(() => {
    if (!state) return undefined;
    const key = (e) => { if (e.key === 'Escape') setState(null); };
    const scroll = () => setState(null);
    window.addEventListener('keydown', key); window.addEventListener('scroll', scroll, { passive: true });
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('scroll', scroll); };
  }, [state]);
  useEffect(() => clear, []);
  const bind = (t) => ({
    onMouseEnter: (e) => show(t, e.currentTarget), onMouseLeave: hide,
    onFocus: (e) => show(t, e.currentTarget), onBlur: hide,
  });
  const panel = { enter: () => { inside.current = true; clear(); }, leave: () => { inside.current = false; hide(); }, close: () => setState(null) };
  return { state, bind, panel };
}

const W = 640, H = 500, GAP = 12;
function place(rect) {
  const vw = window.innerWidth, vh = window.innerHeight;
  let left = rect.right + GAP;
  if (left + W > vw - 8) left = rect.left - W - GAP;
  if (left < 8) left = Math.max(8, Math.min(vw - W - 8, rect.left + rect.width / 2 - W / 2));
  let top = rect.top + rect.height / 2 - H / 2;
  top = Math.max(8, Math.min(vh - H - 8, top));
  return { left, top };
}

export function PeekPanel({ state, panel, meta }) {
  const [d, setD] = useState(null);
  const [err, setErr] = useState(null);
  const t = state?.t;
  const box = useRef(null);
  const [nudge, setNudge] = useState(0);
  // once drawn, keep the whole panel on screen
  useLayoutEffect(() => { if (!box.current) return; const r = box.current.getBoundingClientRect(); const over = r.bottom - (window.innerHeight - 8); setNudge((n) => (over > 0 ? n - over : r.top < 8 ? n + (8 - r.top) : n)); });
  useEffect(() => setNudge(0), [t?.id]);
  useEffect(() => { setD(null); setErr(null); if (t) load(t.id).then(setD).catch((e) => setErr(e.message)); }, [t?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!state || window.innerWidth < 760) return null;
  const pos = place(state.rect);
  const engine = meta?.engines.find((e) => e.id === t.engine)?.name || t.engine;
  const shown = d ? SIGNALS.filter((m) => meta?.metrics[m] && (d.series.series[m] || []).some((p) => p[1] !== null)).slice(0, 4) : [];
  const C = d?.intel.counts;
  return (
    <div className="pk" role="dialog" aria-label={`${t.name}: health and items to check`} ref={box} style={{ left: pos.left, top: Math.max(8, pos.top + nudge), width: W }}
      onMouseEnter={panel.enter} onMouseLeave={panel.leave}>
      <header className="pk-head">
        <span className={`hx-led ${t.status}`} aria-hidden="true" /><strong>{t.name}</strong>
        <span className="muted">{engine}{d?.intel.version ? ` · ${d.intel.version.split(' (')[0]}` : ''}{d?.intel.role ? ` · ${d.intel.role}` : ''}</span>
        <button type="button" className="pk-x" aria-label="Close" onClick={panel.close}><Icon name="close" size={14} /></button>
      </header>
      {err && <p className="pk-err">{err}</p>}
      {!d && !err && <div className="pk-wait"><div className="skeleton" /></div>}
      {d && <>
        <section className="pk-health">
          <div className="pk-side">
            <h3>How healthy is it?</h3>
            <p>The golden signals for the last three hours. Dotted lines are changes: deploys, restarts, config and maintenance.</p>
            <dl>
              <dt>Status</dt><dd>{{ ok: 'Up', warning: 'Alert open', critical: 'Critical alert', down: 'Down', paused: 'Paused', unknown: 'Waiting' }[t.status]}</dd>
              {d.intel.slo && <><dt>SLO</dt><dd>{{ healthy: 'Healthy', at_risk: 'At risk', exhausted: 'Missed', no_data: 'No data yet' }[d.intel.slo.status]}</dd></>}
              {d.intel.team && <><dt>Team</dt><dd>{d.intel.team}</dd></>}
              {d.intel.onCall && <><dt>On call</dt><dd>{d.intel.onCall.name}</dd></>}
            </dl>
          </div>
          <div className="pk-charts">
            {shown.map((m) => {
              const pts = d.series.series[m], last = [...pts].reverse().find((p) => p[1] !== null)?.[1];
              return (<div key={m} className="pk-chart">
                <div className="pk-chart-h"><span>{meta.metrics[m].name}</span><b>{fmtUnit(meta.metrics[m].unit, last)}</b></div>
                <LineChart points={pts} from={d.series.from} to={d.series.to} step={d.series.step} unit={meta.metrics[m].unit} band={d.series.bands?.[m] || null} events={d.events} height={64} label={meta.metrics[m].name}
                  max={m.endsWith('_pct') ? 100 : null} />
              </div>);
            })}
            {!shown.length && <p className="muted">No readings in the last three hours.</p>}
          </div>
        </section>
        <section className="pk-items">
          <div className="pk-side"><h3>Items to check</h3><p>Alerts, storage, SLOs, security, expiry dates, data, jobs, support and tuning.</p></div>
          <div className="pk-counts">
            {[['critical', 'Critical'], ['warning', 'Warning'], ['info', 'Information']].map(([k, n]) => <span key={k} className={`pk-count ${k}`}><span>{n}</span><b>{C[k]}</b></span>)}
            <Link className="btn primary pk-open" to={`/hex/monDb/${t.id}`}>Inteli-Board<Icon name="chevron" size={14} /></Link>
          </div>
        </section>
        {d.intel.items.length > 0 && <ul className="pk-top">{d.intel.items.slice(0, 3).map((x, i) => <li key={i} className={x.sev}><i />{x.area}: {x.title}</li>)}</ul>}
      </>}
    </div>
  );
}
