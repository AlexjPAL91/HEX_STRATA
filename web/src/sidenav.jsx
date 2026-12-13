// The side bar for Admin and Configure, whose pages don't fit along the top.
// Closed: a narrow strip with one icon per section (its name on hover and focus). The menu button, or any section icon,
// opens the full list over the page: sections, every page, and a filter box. Choosing a page goes there and closes it;
// Esc or a click outside closes it too. The pin keeps it open beside the page instead, remembered per person.
// On narrow screens the strip gives way to a "Sections" button that opens the same list.
import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { api } from './api.js';
import { Icon, iconFor } from './components/icons.jsx';

const SECTION = { 'MONITORING SETUP': ['pulse', 'Monitoring setup'], ADMIN: ['users', 'People and access'], HEX: ['cog', 'Hex'], REPORTING: ['report', 'Reporting'],
  AUTOMATE: ['zap', 'Automate'], 'DATA IN': ['upload', 'Data in'] };
const sectionOf = (g, ws) => SECTION[g] || [ws.icon, g ? g[0] + g.slice(1).toLowerCase() : ws.name];

export function SideNav({ ws, me }) {
  const { pathname } = useLocation();
  const [pinned, setPinned] = useState(!!me.prefs?.sidePinned);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [focusSection, setFocusSection] = useState(null);
  const panel = useRef(null), opener = useRef(null), filterBox = useRef(null);
  const sections = useMemo(() => ws.groups.map(([g, items], i) => ({ key: g || `s${i}`, icon: sectionOf(g, ws)[0], name: sectionOf(g, ws)[1], items })), [ws]);
  const current = sections.find((s) => s.items.some(([id, , ar]) => pathname === `/${ar}/${id}` || pathname.startsWith(`/${ar}/${id}/`)));
  const expanded = pinned || open;

  // the strip and the list sit just under the sticky header, whatever its height
  useEffect(() => {
    const h = document.querySelector('.hdr-stack');
    if (!h) return undefined;
    const set = () => document.documentElement.style.setProperty('--hdr-h', `${h.getBoundingClientRect().height}px`);
    set();
    const ro = new ResizeObserver(set); ro.observe(h);
    return () => ro.disconnect();
  }, []);

  // close on navigation (unless pinned), on Esc, and on a click outside
  useEffect(() => { setOpen(false); setFilter(''); }, [pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const key = (e) => { if (e.key === 'Escape') { setOpen(false); opener.current?.focus(); } };
    const click = (e) => { if (panel.current && !panel.current.contains(e.target) && !e.target.closest('.side-rail')) setOpen(false); };
    document.addEventListener('keydown', key); document.addEventListener('mousedown', click);
    filterBox.current?.focus();
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('mousedown', click); };
  }, [open]);
  useEffect(() => {
    if (!expanded || !focusSection) return;
    panel.current?.querySelector(`[data-section="${focusSection}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [expanded, focusSection]);

  // the command palette can pin or unpin it
  useEffect(() => { const f = (e) => { setPinned(!!e.detail); setOpen(false); }; window.addEventListener('hex:sidepin', f); return () => window.removeEventListener('hex:sidepin', f); }, []);
  const openAt = (key, el) => { opener.current = el; setFocusSection(key); setOpen(true); };
  const pin = async (v) => {
    setPinned(v); setOpen(false);
    await api.put('/api/me/preferences', { sidePinned: v }).catch(() => {});
    if (me.prefs) me.prefs.sidePinned = v;
  };
  const f = filter.trim().toLowerCase();
  const shown = sections.map((s) => ({ ...s, items: s.items.filter(([, name]) => !f || name.toLowerCase().includes(f) || s.name.toLowerCase().includes(f)) })).filter((s) => s.items.length);

  return (
    <>
      {/* narrow screens: one button in place of the strip */}
      <button type="button" className="side-sections" aria-expanded={open} aria-controls="side-panel" onClick={(e) => openAt(current?.key, e.currentTarget)}>
        <Icon name="menu" size={16} />Sections{current ? <span className="muted"> · {current.name}</span> : null}
      </button>
      {!pinned && (
        <nav className="side-rail" aria-label={`${ws.name} sections`}>
          <button type="button" className="side-rail-btn side-menu" aria-expanded={open} aria-controls="side-panel" aria-label={`Open ${ws.name}’s pages`} data-tip={`All ${ws.name} pages`}
            onClick={(e) => (open ? setOpen(false) : openAt(current?.key, e.currentTarget))}><Icon name="menu" size={18} /></button>
          {sections.map((s) => (
            <button type="button" key={s.key} className={`side-rail-btn ${current?.key === s.key ? 'on' : ''}`} aria-label={`${s.name}: ${s.items.length} pages`} data-tip={s.name}
              aria-current={current?.key === s.key ? 'true' : undefined} onClick={(e) => openAt(s.key, e.currentTarget)}>
              <Icon name={s.icon} size={18} />
            </button>
          ))}
        </nav>
      )}
      {expanded && (
        <aside id="side-panel" ref={panel} className={`side-panel ${pinned ? 'pinned' : 'floating'}`} aria-label={`${ws.name} pages`}>
          <div className="side-head">
            <strong>{ws.name}</strong>
            <span className="side-head-btns">
              <button type="button" className="side-icon-btn" aria-pressed={pinned} onClick={() => pin(!pinned)} title={pinned ? 'Unpin: shrink to icons' : 'Pin: keep this list open'}>
                <Icon name="pin" size={16} /><span className="sr">{pinned ? 'Unpin' : 'Pin open'}</span></button>
              {!pinned && <button type="button" className="side-icon-btn" onClick={() => { setOpen(false); opener.current?.focus(); }} title="Close"><Icon name="close" size={16} /><span className="sr">Close</span></button>}
            </span>
          </div>
          <label className="side-filter"><Icon name="search" size={14} /><input ref={filterBox} aria-label={`Find a ${ws.name} page`} placeholder="Find a page" value={filter} onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { const first = panel.current?.querySelector('.side-link'); if (first) first.click(); } }} /></label>
          <div className="side-scroll">
            {shown.map((s) => (
              <section key={s.key} data-section={s.key} className={`side-section ${focusSection === s.key && !f ? 'hl' : ''}`}>
                <h3><Icon name={s.icon} size={14} />{s.name}</h3>
                <ul>{s.items.map(([id, name, ar]) => (
                  <li key={`${ar}/${id}`}><NavLink className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`} to={`/${ar}/${id}`}><Icon name={iconFor(name, id)} size={15} />{name}</NavLink></li>
                ))}</ul>
              </section>
            ))}
            {!shown.length && <p className="muted side-none">No page matches “{filter}”.</p>}
          </div>
        </aside>
      )}
      {open && !pinned && <div className="side-scrim" aria-hidden="true" />}
    </>
  );
}

/**
 * The row of page tabs under the workspace tabs, on one line. Pages that don't fit go into "More", and the page
 * you're on always stays in view.
 */
export function TabRow({ ws, area, label }) {
  const { pathname } = useLocation();
  const items = useMemo(() => ws.groups.flatMap(([, list]) => list), [ws]);
  const row = useRef(null), measure = useRef(null);
  const [fit, setFit] = useState(items.length);
  const [more, setMore] = useState(false);
  const activeIdx = items.findIndex(([id, , ar]) => pathname === `/${ar}/${id}` || pathname.startsWith(`/${ar}/${id}/`));

  useEffect(() => {
    const calc = () => {
      if (!row.current || !measure.current) return;
      const avail = row.current.clientWidth - 110; // room for "More"
      const widths = [...measure.current.children].map((c) => c.getBoundingClientRect().width + 2);
      const total = widths.reduce((a, b) => a + b, 0);
      if (total <= row.current.clientWidth - 8) { setFit(items.length); return; }
      let used = 0, n = 0;
      for (const w of widths) { if (used + w > avail) break; used += w; n++; }
      setFit(Math.max(1, n));
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(row.current);
    return () => ro.disconnect();
  }, [items]);
  useEffect(() => { setMore(false); }, [pathname]);
  useEffect(() => {
    if (!more) return undefined;
    const close = (e) => { if (!e.target.closest('.tabrow-more')) setMore(false); };
    const key = (e) => { if (e.key === 'Escape') setMore(false); };
    document.addEventListener('mousedown', close); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [more]);

  // the visible ones: the first that fit, with the current page swapped in for the last if it would be hidden
  let visible = items.slice(0, fit), hidden = items.slice(fit);
  if (activeIdx >= fit && fit > 0) { visible = [...items.slice(0, fit - 1), items[activeIdx]]; hidden = items.filter((x, i) => i >= fit - 1 && i !== activeIdx); }
  const link = ([id, name, ar], extra = '') => <NavLink key={`${ar}/${id}`} to={`/${ar}/${id}`} className={({ isActive }) => `${extra} ${isActive ? 'active' : ''}`.trim()}>
    <Icon name={ar === 'hex' && id === area?.landing ? 'home' : iconFor(name, id)} size={16} />{name}</NavLink>;
  return (
    <nav className="subnav tabrow" aria-label={label} ref={row}>
      <span className="tabrow-measure" aria-hidden="true" ref={measure}>{items.map(([id, name]) => <span key={id}><Icon name="list" size={16} />{name}</span>)}</span>
      {visible.map((x) => link(x))}
      {hidden.length > 0 && (
        <span className="tabrow-more">
          <button type="button" aria-haspopup="true" aria-expanded={more} onClick={() => setMore(!more)}>More<Icon name="down" size={14} /></button>
          {more && <span className="tabrow-menu" role="menu">{hidden.map((x) => link(x, 'tabrow-item'))}</span>}
        </span>
      )}
    </nav>
  );
}
