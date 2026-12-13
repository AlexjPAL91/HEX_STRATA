// The command palette: Ctrl+K (⌘K on a Mac) anywhere. Type to jump to a page, a database, an open incident, a saved
// search, a service or a team space, or to do something: search the logs for the text, acknowledge an incident,
// plan maintenance, switch space, switch light and dark, pin the sidebar. Arrow keys move, Enter runs, Esc closes.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from './api.js';
import { Icon } from './components/icons.jsx';
import { workspacesFor } from './workspaces.jsx';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const PALETTE_KEY = MAC ? '⌘K' : 'Ctrl K';
const open = () => window.dispatchEvent(new Event('hex:palette'));

export function PaletteButton() {
  return <button type="button" className="hdr-kbd" onClick={open} aria-label={`Go to anything (${PALETTE_KEY})`} title="Go to a page, database or incident, or do something"><Icon name="zap" size={15} /><kbd>{PALETTE_KEY}</kbd></button>;
}

const match = (q, ...txt) => { const hay = txt.join(' ').toLowerCase(); return q.split(/\s+/).filter(Boolean).every((w) => hay.includes(w)); };

export function CommandPalette({ me }) {
  const [shown, setShown] = useState(false);
  const [q, setQ] = useState('');
  const [data, setData] = useState(null);
  const [sel, setSel] = useState(0);
  const [msg, setMsg] = useState(null);
  const nav = useNavigate();
  const box = useRef(null), list = useRef(null), back = useRef(null);

  useEffect(() => {
    const key = (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setShown((v) => !v); } };
    const ev = () => setShown(true);
    window.addEventListener('keydown', key); window.addEventListener('hex:palette', ev);
    return () => { window.removeEventListener('keydown', key); window.removeEventListener('hex:palette', ev); };
  }, []);
  useEffect(() => {
    if (!shown) return;
    back.current = document.activeElement;
    setQ(''); setSel(0); setMsg(null);
    if (me.areas.some((a) => a.id === 'hex')) api.get('/api/palette').then(setData).catch(() => setData({ targets: [], incidents: [], searches: [], services: [], teams: [] }));
    else setData({ targets: [], incidents: [], searches: [], services: [], teams: [] });
    setTimeout(() => box.current?.focus(), 0);
  }, [shown, me]);
  const close = () => { setShown(false); setTimeout(() => back.current?.focus?.(), 0); };

  const go = (to) => () => { nav(to); close(); };
  const groups = useMemo(() => {
    if (!shown) return [];
    const t = q.trim().toLowerCase(), D = data || { targets: [], incidents: [], searches: [], services: [], teams: [] };
    const role = D.role;
    const pages = workspacesFor(me).flatMap((w) => w.groups.flatMap(([g, items]) => items.map(([id, name, area]) => ({ key: `p:${area}/${id}`, icon: w.icon, label: name, sub: w.name + (g && g !== 'MONITORING SETUP' ? ` · ${g[0] + g.slice(1).toLowerCase()}` : ''), run: go(`/${area}/${id}`) }))));
    const actions = [];
    if (t && !/^ack\b/.test(t)) actions.push({ key: 'a:search', icon: 'search', label: `Search logs and events for “${q.trim()}”`, sub: 'Search and logs', run: go(`/hex/search?q=${encodeURIComponent(q.trim())}`) });
    if (role === 'dba') actions.push({ key: 'a:maint', icon: 'calendar', label: 'Plan maintenance', sub: 'Schedule a window', run: go('/hex/maint?new=1') });
    // acknowledging only shows when asked for ("ack …"), so Enter on a database name never acknowledges anything
    const acks = [];
    if (role && role !== 'viewer' && /\back/.test(t)) for (const i of D.incidents.filter((x) => x.status === 'open')) acks.push({ key: `a:ack${i.id}`, icon: 'approve', label: `Acknowledge: ${i.title}`, sub: `${i.severity} · ${i.db}`, run: async () => {
      try { await api.post(`/api/monitor/incidents/${i.id}/ack`); setMsg(`Acknowledged “${i.title}”.`); setData({ ...D, incidents: D.incidents.map((x) => (x.id === i.id ? { ...x, status: 'acknowledged' } : x)) }); } catch (e) { setMsg(e.message); } } });
    const dark = document.documentElement.dataset.mode === 'dark';
    actions.push({ key: 'a:mode', icon: 'spark', label: dark ? 'Switch to light mode' : 'Switch to dark mode', sub: 'Just for you', run: async () => { await api.put('/api/me/preferences', { mode: dark ? 'light' : 'dark' }).catch(() => {}); await me.reload(); close(); } });
    actions.push({ key: 'a:pin', icon: 'pin', label: me.prefs?.sidePinned ? 'Unpin the sidebar' : 'Pin the sidebar open', sub: 'Admin and Your settings', run: async () => { const v = !me.prefs?.sidePinned; await api.put('/api/me/preferences', { sidePinned: v }).catch(() => {}); if (me.prefs) me.prefs.sidePinned = v; window.dispatchEvent(new CustomEvent('hex:sidepin', { detail: v })); close(); } });
    const spaces = D.teams.map((g) => ({ key: `s:${g.id}`, icon: 'users', label: `Switch to ${g.name}’s space`, sub: 'Team space', run: async () => { await api.put('/api/me/space', { space: g.id }); window.location.reload(); } }));
    if (D.teams.length) spaces.push({ key: 's:all', icon: 'globe', label: 'See every team’s databases', sub: 'Leave the team space', run: async () => { await api.put('/api/me/space', { space: null }); window.location.reload(); } });
    const out = [
      ['Databases', D.targets.map((x) => ({ key: `t:${x.id}`, icon: 'database', label: x.name, sub: `${x.engine} · ${x.state}`, run: go(`/hex/monDb/${x.id}`) })).filter((x) => !t || match(t, x.label, x.sub))],
      ['Open incidents', D.incidents.map((x) => ({ key: `i:${x.id}`, icon: 'alert', label: x.title, sub: `${x.severity} · ${x.status}`, run: go(`/hex/incidents/${x.id}`) })).filter((x) => !t || match(t, x.label, x.sub))],
      ['Pages', pages.filter((x) => !t || match(t, x.label, x.sub))],
      ['Saved searches', D.searches.map((x) => ({ key: `q:${x.id}`, icon: 'search', label: x.name, sub: x.q, run: go(`/hex/search?q=${encodeURIComponent(x.q)}`) })).filter((x) => !t || match(t, x.label, x.sub))],
      ['Services', D.services.map((x) => ({ key: `v:${x.id}`, icon: 'layers', label: x.name, sub: 'Service', run: go(`/hex/services?id=${x.id}`) })).filter((x) => !t || match(t, x.label))],
      ['Team spaces', spaces.filter((x) => !t || match(t, x.label))],
      ['Acknowledge', acks.filter((a) => match(t.replace(/\back\w*/g, ''), a.label, a.sub))],
      ['Do', actions.filter((a) => !t || a.key === 'a:search' || match(t, a.label, a.sub)).sort((a, b) => (a.key === 'a:search') - (b.key === 'a:search'))],
    ];
    // nothing typed: actions first; typed: the closest matches first and "search the logs" last, so Enter opens what was named
    if (!t) out.unshift(out.pop());
    // with nothing typed: a few actions, the open incidents and the pages; typed: the best of everything
    return out.map(([g, items]) => [g, t ? items.slice(0, 8) : g === 'Do' ? items.slice(0, 4) : g === 'Pages' ? items.slice(0, 12) : g === 'Open incidents' ? items.slice(0, 5) : []]).filter(([, items]) => items.length);
  }, [shown, q, data, me]); // eslint-disable-line react-hooks/exhaustive-deps
  const flat = groups.flatMap(([, items]) => items);
  useEffect(() => { setSel(0); }, [q]);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  if (!shown) return null;
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(flat.length - 1, s + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); flat[sel]?.run(); }
    else if (e.key === 'Tab') e.preventDefault(); // keep focus in the box
  };
  let n = -1;
  return (
    <div className="pal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="pal" role="dialog" aria-modal="true" aria-label="Go to anything">
        <div className="pal-in"><Icon name="search" size={18} />
          <input ref={box} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Go to a page, database or incident, or type to search…" role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant={flat[sel] ? `pal-${sel}` : undefined} aria-autocomplete="list" />
          <kbd>Esc</kbd></div>
        {msg && <div className="pal-msg" role="status">{msg}</div>}
        <div className="pal-list" id="pal-list" role="listbox" ref={list}>
          {!data && <div className="pal-empty">Loading…</div>}
          {data && !flat.length && <div className="pal-empty">Nothing matches “{q}”.</div>}
          {groups.map(([g, items]) => <div key={g} role="group" aria-label={g}><div className="pal-g">{g}</div>
            {items.map((it) => { n++; const i = n; return (
              <div key={it.key} id={`pal-${i}`} role="option" aria-selected={i === sel} className="pal-item" onMouseMove={() => sel !== i && setSel(i)} onClick={() => it.run()}>
                <Icon name={it.icon} size={16} /><span className="pal-label">{it.label}</span><span className="pal-sub">{it.sub}</span>{i === sel && <kbd>↵</kbd>}
              </div>); })}</div>)}
        </div>
        <div className="pal-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>Esc</kbd> close</span><span><kbd>{PALETTE_KEY}</kbd> anywhere</span></div>
      </div>
    </div>
  );
}
