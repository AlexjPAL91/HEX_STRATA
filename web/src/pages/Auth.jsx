import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLook, BrandMark } from '../look.js';
import { api } from '../api.js';
import { Field, Notice } from '../components/ui.jsx';

const Brand = () => { const { look } = useLook(); return <div className="brand" style={{ padding: 0 }}><BrandMark look={look} size={34} /><span className="brand-text"><span className="brand-name">{look.brand.name}</span>{look.brand.tagline && <span className="brand-tag">{look.brand.tagline}</span>}</span></div>; };

export function Login({ onDone }) {
  const [email, setEmail] = useState(''), [password, setPassword] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [cfg, setCfg] = useState({ microsoft: false, passwordSignIn: true });
  useEffect(() => { api.get('/api/auth/config').then(setCfg).catch(() => {}); if (params.get('error')) setErr(params.get('error')); }, []); // eslint-disable-line
  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr('');
    try { await api.post('/api/auth/login', { email, password }); await onDone(); nav('/'); } catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <div className="login"><form className="card" onSubmit={submit}>
      <Brand />
      <h1 style={{ fontFamily: 'var(--font-head)', fontSize: 28 }}>Sign in</h1>
      <Notice kind="error">{err}</Notice>
      {cfg.microsoft && <a className="btn primary" href="/api/auth/microsoft/start" style={{ justifyContent: 'center' }}><svg width="16" height="16" viewBox="0 0 21 21" aria-hidden="true"><rect width="10" height="10" fill="#F25022" /><rect x="11" width="10" height="10" fill="#7FBA00" /><rect y="11" width="10" height="10" fill="#00A4EF" /><rect x="11" y="11" width="10" height="10" fill="#FFB900" /></svg>Sign in with Microsoft</a>}
      {cfg.microsoft && <p className="muted" style={{ margin: 0, textAlign: 'center' }}>{cfg.passwordSignIn ? 'or use your password' : 'Passwords are for emergency admin access only'}</p>}
      <Field label="Email"><input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
      <Field label="Password"><input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      <p className="muted" style={{ margin: 0 }}>Forgot your password? Ask an admin to send a reset link.</p>
    </form></div>
  );
}

export function SetPassword({ onDone }) {
  const [params] = useSearchParams();
  const [p1, setP1] = useState(''), [p2, setP2] = useState(''), [err, setErr] = useState('');
  const nav = useNavigate();
  const submit = async (e) => {
    e.preventDefault();
    if (p1 !== p2) return setErr('The two passwords don’t match.');
    try { await api.post('/api/auth/set-password', { token: params.get('token') || '', password: p1 }); await onDone(); nav('/'); } catch (x) { setErr(x.message); }
  };
  return (
    <div className="login"><form className="card" onSubmit={submit}>
      <Brand />
      <h1 style={{ fontFamily: 'var(--font-head)', fontSize: 28 }}>Set your password</h1>
      <p className="muted" style={{ margin: 0 }}>At least 12 characters, mixing letters with numbers or symbols.</p>
      <Notice kind="error">{err}</Notice>
      <Field label="New password"><input type="password" autoComplete="new-password" required value={p1} onChange={(e) => setP1(e.target.value)} /></Field>
      <Field label="Type it again"><input type="password" autoComplete="new-password" required value={p2} onChange={(e) => setP2(e.target.value)} /></Field>
      <button className="btn primary">Set password and sign in</button>
    </form></div>
  );
}
