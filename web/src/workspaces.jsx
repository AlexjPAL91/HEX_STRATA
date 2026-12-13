// Workspaces: the major areas of Hex (Estate, Monitoring, Governance, Hex database, Admin, Configure), each with its own pages.
// The sidebar's Workspace picker and the tabs along the top both switch between them; each tab shows its alert
// level with an icon, a colour and a count, so a problem anywhere is visible from everywhere.
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from './api.js';
import { Icon } from './components/icons.jsx';

const DEF = {
  'ESTATE': { id: 'estate', name: 'Estate', icon: 'layers', blurb: 'The map, databases, pipelines and backups' },
  'MONITORING': { id: 'monitoring', name: 'Monitoring', icon: 'pulse', blurb: 'Live status, dashboards, incidents and tuning' },
  'GOVERNANCE': { id: 'governance', name: 'Governance', icon: 'shield', blurb: 'Data quality, access, config drift and security' },
  'THIS APP’S DATABASE': { id: 'appdb', name: 'Hex database', icon: 'server', blurb: 'Hex’s own database: health, tables, checks' },
};
const ORDER = ['estate', 'monitoring', 'governance', 'appdb', 'admin', 'configure'];
// pages that aren’t in a menu, and the workspace they belong to
const EXTRA = { monDb: 'monitoring' };

/**
 * [{ id, name, icon, blurb, area, groups: [[label|null, items]], home }] for what this person can open.
 * Each item is [page, name, area]. Admin holds the setup pages for DBAs and, for admins, the platform's own;
 * Configure holds each person's own settings.
 */
export function workspacesFor(me) {
  const hex = me.areas.find((a) => a.id === 'hex'), admin = me.areas.find((a) => a.id === 'admin');
  const out = [];
  const tag = (items, area) => items.map(([id, name]) => [id, name, area]);
  if (hex) for (const [g, items] of hex.nav) {
    const d = DEF[g];
    if (!d) continue;
    if (d.id === 'appdb' && hex.role === 'viewer') continue; // its pages are for analysts and DBAs
    out.push({ ...d, area: 'hex', groups: [[null, tag(items, 'hex')]], home: `/hex/${items[0][0]}` });
  }
  const setup = hex?.role === 'dba' ? hex.nav.find(([g]) => g === 'MONITORING SETUP') : null;
  if (setup || admin) {
    const groups = [...(setup ? [['MONITORING SETUP', tag(setup[1], 'hex')]] : []), ...(admin ? admin.nav.map(([g, items]) => [g, tag(items, 'admin')]) : [])];
    out.push({ id: 'admin', name: 'Admin', icon: 'cog', side: true, blurb: admin ? 'Monitoring setup, people, access, appearance, reports and import' : 'Monitoring setup: rules, databases, agents, runbooks and routing',
      area: admin ? 'admin' : 'hex', groups, home: admin ? `/admin/${admin.landing}` : `/hex/${setup[1][0][0]}` });
  }
  const conf = hex?.nav.find(([g]) => g === 'CONFIGURE');
  if (conf) out.push({ id: 'configure', name: 'Your settings', icon: 'user', side: true, hideTab: true, blurb: 'Your preferences, alerts, digest and chat apps', area: 'hex', groups: [[null, tag(conf[1], 'hex')]], home: `/hex/${conf[1][0][0]}` });
  return out.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
}

/** The workspace a path belongs to; pages outside every workspace keep the last one. */
let lastWs = 'estate';
export function workspaceOf(list, pathname) {
  const [, area, page] = pathname.split('/');
  let id = null;
  if (area === 'admin') id = 'admin';
  else if (page && EXTRA[page]) id = EXTRA[page];
  else if (page) id = list.find((w) => w.groups.some(([, items]) => items.some(([p, , a]) => p === page && a === area)))?.id || null;
  if (id) lastWs = id;
  return list.find((w) => w.id === (id || lastWs)) || list[0];
}

const AlertsCtx = createContext({ alerts: null, reload: () => {} });
export const useAlerts = () => useContext(AlertsCtx);
export function AlertsProvider({ children }) {
  const [alerts, setAlerts] = useState(null);
  const reload = useCallback(() => api.get('/api/hex/alerts').then(setAlerts).catch(() => {}), []);
  const { pathname } = useLocation();
  useEffect(() => { reload(); }, [pathname, reload]);
  useEffect(() => { const t = setInterval(reload, 30000); return () => clearInterval(t); }, [reload]);
  return <AlertsCtx.Provider value={{ alerts, reload }}>{children}</AlertsCtx.Provider>;
}

const LEVEL = { bad: ['alert', 'Needs action'], warn: ['clock', 'Needs a look'], ok: ['approve', 'All clear'], none: ['minus', 'Not set up'] };
/** Alert level as icon + colour + count; the words are always there for screen readers and on hover. */
export function StatusChip({ s, compact = false }) {
  if (!s) return null;
  const [icon, word] = LEVEL[s.level] || LEVEL.none;
  return (
    <span className={`ws-chip ${s.level}`} title={s.text} aria-label={`${word}: ${s.text}`} role="img">
      <Icon name={icon} size={compact ? 12 : 13} />{(s.level === 'bad' || s.level === 'warn') && <b>{s.count > 99 ? '99+' : s.count}</b>}
    </span>
  );
}

/** The tabs along the top: one per workspace, the current one joined to the page below. */
export function WorkspaceTabs({ list, current }) {
  const { alerts } = useAlerts();
  return (
    <nav className="ws-tabs" aria-label="Workspaces">
      {list.filter((w) => !w.hideTab).map((w) => {
        const s = alerts?.[w.id];
        return (
          <Link key={w.id} to={w.home} className={`ws-tab lv-${s?.level || 'none'}`} aria-current={w.id === current.id ? 'page' : undefined}>
            <span className="ws-tab-ico"><Icon name={w.icon} size={16} /></span>
            <span className="ws-tab-name">{w.name}</span>
            <StatusChip s={s} />
          </Link>
        );
      })}
    </nav>
  );
}
