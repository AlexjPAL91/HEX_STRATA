import { useEffect, useMemo, useState, createContext, useContext } from 'react';
import { Routes, Route, Navigate, NavLink, Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, DEMO } from './api.js';
import { Hero, Loading, Notice } from './components/ui.jsx';
import { PAGES } from './pages/index.js';
import DatasetPage from './pages/DatasetPage.jsx';
import RecordPage from './pages/RecordPage.jsx';
import { Icon, iconFor, areaLook } from './components/icons.jsx';
import { FormFill } from './pages/Forms.jsx';
import { Login, SetPassword } from './pages/Auth.jsx';
import { LookProvider, useLook, withDefaults, applyTheme, BrandMark } from './look.js';
import { workspacesFor, workspaceOf, AlertsProvider, WorkspaceTabs } from './workspaces.jsx';
import { DexButton } from './dex.jsx';

export const Session = createContext(null);
export const useSession = () => useContext(Session);

export default function App() {
  const [me, setMe] = useState(undefined);
  const [look, setLookRaw] = useState(undefined);
  const reload = () => api.get('/api/me').then((m) => setMe(m)).catch(() => setMe(null));
  useEffect(() => { reload(); api.get('/api/look').then((l) => setLookRaw(withDefaults(l))).catch(() => setLookRaw(withDefaults())); const out = () => setMe(null); window.addEventListener('axis:signed-out', out); return () => window.removeEventListener('axis:signed-out', out); }, []);
  useEffect(() => { if (look) applyTheme(look, me?.prefs); }, [look, me]);
  const lookValue = useMemo(() => ({ look: look || withDefaults(), setLook: (l) => setLookRaw(withDefaults(l)) }), [look]);
  if (me === undefined || look === undefined) return <div className="page"><Loading /></div>;
  return (
    <LookProvider value={lookValue}>
    <Routes>
      <Route path="/login" element={me ? <Navigate to={(() => { const r = new URLSearchParams(window.location.search).get('return') || '/'; return r.startsWith('/') && !r.startsWith('//') ? r : '/'; })()} replace /> : <Login onDone={reload} />} />
      <Route path="/set-password" element={<SetPassword onDone={reload} />} />
      <Route path="*" element={me ? <Session.Provider value={{ ...me, reload }}><Shell /></Session.Provider> : <Navigate to="/login" replace />} />
    </Routes>
    </LookProvider>
  );
}

function Shell() {
  const me = useSession();
  const loc = useLocation();
  const start = useMemo(() => {
    const s = me.landing?.start;
    const owner = s && me.areas.find((a) => a.pages[s]);
    return owner ? `/${owner.id}/${s}` : me.areas.find((a) => a.id === 'hex') ? '/hex/db' : `/${me.areas[0]?.id}/${me.areas[0]?.landing}`;
  }, [me]);
  const list = useMemo(() => workspacesFor(me), [me]);
  const ws = workspaceOf(list, loc.pathname);
  return (
    <AlertsProvider>
    <div className="shell shell-top">
      {DEMO && <div className="demo-banner" role="note"><strong>Hex demo</strong> · sample database estate, signed in as Alex Jackson (admin). Look around freely; Admin › Appearance and statuses can be changed and reset when you reload. Saving, importing and downloads work in the deployed app.</div>}
      <header className="hdr-stack">
        <TopNav list={list} ws={ws} />
        <SubNav ws={ws} />
      </header>
      <main className="page" key={loc.pathname}>
        <Routes>
          <Route path="/" element={<Navigate to={start} replace />} />
          <Route path="/:area" element={<AreaHome />} />
          <Route path="/forms/:dataset" element={<FormFill />} />
          <Route path="/:area/:page" element={<PageView />} />
          <Route path="/:area/:page/:rowId" element={<PageView record />} />
        </Routes>
      </main>
    </div>
    </AlertsProvider>
  );
}

/** The top bar: brand, a tab per workspace (with its alert level), search, notifications and the person’s menu. */
function TopNav({ list, ws }) {
  const me = useSession();
  const { look } = useLook();
  const nav = useNavigate();
  const [q, setQ] = useState(''), [menu, setMenu] = useState(false);
  const initials = me.user.name.split(' ').map((x) => x[0]).join('').slice(0, 2);
  const out = async () => { if (DEMO) { window.alert('Signing out isn’t part of the demo.'); return; } await api.post('/api/auth/logout'); window.location.href = '/login'; };
  useEffect(() => { if (!menu) return; const close = (e) => { if (!e.target.closest('.hdr-me')) setMenu(false); }; document.addEventListener('click', close); return () => document.removeEventListener('click', close); }, [menu]);
  return (
    <div className="hdr">
      <Link to="/" className="hdr-brand" aria-label={`${look.brand.name} home`}>
        <BrandMark look={look} size={30} />
        <span className="brand-text"><span className="brand-name">{look.brand.name}</span>{look.brand.tagline && <span className="brand-tag">{look.brand.tagline}</span>}</span>
      </Link>
      <WorkspaceTabs list={list} current={ws} />
      <div className="hdr-dex"><DexButton /></div>
      <div className="hdr-tools">
        <form className="hdr-search" role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) nav(`/hex/db?q=${encodeURIComponent(q.trim())}`); }}>
          <Icon name="search" size={16} /><input aria-label="Find a database" placeholder="Find a database…" value={q} onChange={(e) => setQ(e.target.value)} />
        </form>
        <Link className="hdr-icon" to="/hex/notifications" aria-label={`Notifications${me.unread ? `, ${me.unread} unread` : ''}`}><Icon name="bell" size={19} />{me.unread > 0 && <span className="hdr-dot">{me.unread > 9 ? '9+' : me.unread}</span>}</Link>
        <div className="hdr-me">
          <button type="button" className="avatar" aria-haspopup="true" aria-expanded={menu} aria-label={`${me.user.name}: your menu`} onClick={() => setMenu(!menu)}>{initials}</button>
          {menu && <div className="hdr-menu" role="menu">
            <div className="hdr-menu-who"><strong>{me.user.name}</strong><span className="muted">{me.user.is_admin ? 'Admin' : me.user.title}</span></div>
            <Link role="menuitem" to="/hex/prefs" onClick={() => setMenu(false)}><Icon name="user" size={16} />Preferences</Link>
            <Link role="menuitem" to="/hex/notifications" onClick={() => setMenu(false)}><Icon name="bell" size={16} />Notifications{me.unread > 0 && <span className="count">{me.unread}</span>}</Link>
            <button type="button" role="menuitem" onClick={out}><Icon name="logout" size={16} />Sign out</button>
          </div>}
        </div>
      </div>
    </div>
  );
}

/** The current workspace’s pages, as a row of tabs under the top bar. */
function SubNav({ ws }) {
  const me = useSession();
  const area = me.areas.find((a) => a.id === ws.area);
  return (
    <nav className="subnav" aria-label={`${ws.name} pages`}>
      {ws.groups.map(([g, items], gi) => (
        <span className="subnav-group" key={g || ws.id}>
          {g && g.toLowerCase() !== ws.name.toLowerCase() && <span className="subnav-label">{g}</span>}
          {items.map(([id, name, ar = ws.area]) => <NavLink key={`${ar}/${id}`} to={`/${ar}/${id}`} className={({ isActive }) => (isActive ? 'active' : '')}>
            <Icon name={ar === 'hex' && id === area?.landing ? 'home' : iconFor(name, id)} size={16} />{name}</NavLink>)}
          {gi < ws.groups.length - 1 && <span className="subnav-sep" aria-hidden="true" />}
        </span>
      ))}
    </nav>
  );
}

function AreaHome() {
  const me = useSession();
  const { area } = useParams();
  const a = me.areas.find((x) => x.id === area);
  return a ? <Navigate to={`/${a.id}/${a.landing}`} replace /> : <NoAccess />;
}

function PageView({ record = false }) {
  const me = useSession();
  const { area, page } = useParams();
  const a = me.areas.find((x) => x.id === area);
  const p = a?.pages[page];
  if (!a || !p) return <NoAccess />;
  const Comp = record && p.dataset ? RecordPage : p.component ? PAGES[p.component] : DatasetPage;
  return (
    <>
      <div className="crumbs"><Link to="/">Home</Link><span>›</span>{((w) => <Link to={w?.home || `/${a.id}`}>{w?.name || a.name}</Link>)(workspaceOf(workspacesFor(me), `/${area}/${page}`))}<span>›</span><span>{a.nav.flatMap(([, i]) => i).find(([id]) => id === page)?.[1] || p.title.join(' ')}</span></div>
      {Comp ? <Comp area={a} page={p} pageId={page} /> : <Notice kind="error">This page isn’t built yet.</Notice>}
    </>
  );
}

const NoAccess = () => (
  <>
    <Hero eyebrow="Not available" title={['You can’t', 'open this']} sub="It may not exist, the module may be off, or you haven’t been given access. An admin can change that in Provisioning." />
    <div><Link className="btn" to="/">Go home</Link></div>
  </>
);
