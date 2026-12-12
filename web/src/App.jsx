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
  const [menu, setMenu] = useState(true);
  const loc = useLocation();
  const start = useMemo(() => {
    const s = me.landing?.start;
    const owner = s && me.areas.find((a) => a.pages[s]);
    return owner ? `/${owner.id}/${s}` : me.areas.find((a) => a.id === 'hex') ? '/hex/db' : `/${me.areas[0]?.id}/${me.areas[0]?.landing}`;
  }, [me]);
  return (
    <div className="shell">
      {DEMO && <div className="demo-banner" role="note"><strong>Hex demo</strong> · sample database estate, signed in as Alex Jackson (admin). Look around freely; Admin › Appearance and statuses can be changed and reset when you reload. Saving, importing and downloads work in the deployed app.</div>}
      <Sidebar hidden={!menu} />
      <div className="content">
        <TopBar onMenu={() => setMenu(!menu)} />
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
    </div>
  );
}

function Sidebar({ hidden }) {
  const me = useSession();
  const { pathname } = useLocation();
  const areaId = pathname.split('/')[1] || 'hex';
  const { look } = useLook();
  const area = me.areas.find((a) => a.id === areaId) || me.areas[0];
  const [open, setOpen] = useState(false);
  const builtIn = me.areas.filter((a) => a.kind === 'area'), mods = me.areas.filter((a) => a.kind === 'module');
  return (
    <aside className={`sidebar ${hidden ? 'hidden' : ''}`}>
      <Link to="/" className="brand" aria-label={`${look.brand.name} home`}>
        <BrandMark look={look} size={32} />
        <span className="brand-text"><span className="brand-name">{look.brand.name}</span>{look.brand.tagline && <span className="brand-tag">{look.brand.tagline}</span>}</span>
      </Link>
      <div className="selector">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="grid-icon" aria-hidden="true" style={{ background: areaLook(area).bg, color: areaLook(area).ink }}><Icon name={areaLook(area).icon} size={17} /></span>
          <span style={{ flex: 1 }}><small>APPLICATION SELECTOR</small><strong>{area.name}</strong></span><Icon name={open ? 'down' : 'chevron'} size={16} />
        </button>
        {open && (
          <div className="selector-menu" onClick={() => setOpen(false)}>
            {builtIn.map((a) => <Link key={a.id} to={`/${a.id}/${a.landing}`} aria-current={a.id === area.id}><Badge a={a} /><span><strong>{a.name}</strong><br /><span className="muted">{a.pages[a.landing]?.title.join(' ')}</span></span></Link>)}
            {mods.length > 0 && <div className="group">MODULES</div>}
            {mods.map((a) => <Link key={a.id} to={`/${a.id}/${a.landing}`} aria-current={a.id === area.id}><Badge a={a} /><span><strong>{a.name}</strong><br /><span className="muted">{a.pages[a.landing]?.title.join(' ')}</span></span></Link>)}
          </div>
        )}
      </div>
      <nav className="nav" aria-label="Main">
        {area.nav.map(([g, items]) => (
          <div key={g}>
            <div className="nav-group">{g}</div>
            {items.map(([id, name]) => <NavLink key={id} to={`/${area.id}/${id}`} className={({ isActive }) => (isActive ? 'active' : '')}><Icon name={id === area.landing ? 'pulse' : iconFor(name, id)} size={17} /><span className="nav-label">{name}</span>{id === 'notifications' && me.unread > 0 && <span className="count">{me.unread}</span>}</NavLink>)}
          </div>
        ))}
      </nav>
    </aside>
  );
}

const Badge = ({ a }) => { const l = areaLook(a); return <span className="code-badge" style={{ background: l.bg, color: l.ink }}><Icon name={l.icon} size={15} /></span>; };

function TopBar({ onMenu }) {
  const me = useSession();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const initials = me.user.name.split(' ').map((x) => x[0]).join('').slice(0, 2);
  const out = async () => { if (DEMO) { window.alert('Signing out isn’t part of the demo.'); return; } await api.post('/api/auth/logout'); window.location.href = '/login'; };
  return (
    <div className="topbar">
      <button type="button" className="icon-btn" aria-label="Show or hide the menu" onClick={onMenu}><Icon name="menu" size={18} /></button>
      <form className="search" role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) nav(`/hex/db?q=${encodeURIComponent(q.trim())}`); }}>
        <Icon name="search" size={17} style={{ color: 'var(--ink3)' }} /><input aria-label="Find a database" placeholder="Find a database, platform or place…" value={q} onChange={(e) => setQ(e.target.value)} />
      </form>
      <div className="who">
        <span className="name"><strong>{me.user.name}</strong><small>{me.user.is_admin ? 'Admin' : me.user.title}</small></span>
        <Link className="avatar" to="/hex/prefs" aria-label="Your preferences">{initials}</Link>
        <button type="button" className="icon-btn" aria-label="Sign out" onClick={out}><Icon name="logout" size={18} /></button>
      </div>
    </div>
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
      <div className="crumbs"><Link to="/">Home</Link><span>›</span><Link to={`/${a.id}`}>{a.name}</Link><span>›</span><span>{a.nav.flatMap(([, i]) => i).find(([id]) => id === page)?.[1] || p.title.join(' ')}</span></div>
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
