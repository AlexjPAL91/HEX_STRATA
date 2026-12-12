import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { Hero, Card, Field, Notice, useLoad, Loading } from '../components/ui.jsx';

/** Every form you can fill in, across Strata. */
export function Forms({ page }) {
  const [list] = useLoad(() => api.get('/api/forms'));
  if (!list) return <Loading />;
  return (
    <>
      <Hero eyebrow="Core · Forms" title={page.title} sub={page.sub} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))', gap: 12 }}>
        {list.map((f) => <Link key={f.dataset} className="card" to={`/forms/${f.dataset}`} style={{ textDecoration: 'none', color: 'inherit' }}><span className="eyebrow">{f.areaName}</span><strong>{f.title}</strong><span className="muted">{f.intro}</span></Link>)}
      </div>
      {!list.length && <p className="empty">No forms yet. Admins add them in Admin › Workflows.</p>}
    </>
  );
}
export function FormFill() {
  const { dataset } = useParams();
  const [f, , err] = useLoad(() => api.get(`/api/forms/${dataset}`), [dataset]);
  const [v, setV] = useState({}), [done, setDone] = useState(null), [msg, setMsg] = useState('');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!f) return <Loading />;
  if (done) return <><Hero eyebrow={f.areaName} title={['Thanks,', 'it’s in']} sub={`${done.title} is now “${done.status}”.`}><button className="btn" onClick={() => { setDone(null); setV({}); }}>Fill in another</button><Link className="btn" to="/core/forms">All forms</Link></Hero></>;
  const send = async (e) => { e.preventDefault(); try { setDone(await api.post(`/api/forms/${dataset}`, { values: v })); } catch (x) { setMsg(x.message); } };
  return (
    <>
      <Hero eyebrow={`${f.areaName} · Form`} title={[f.title, '']} sub={f.intro} />
      <Card><form onSubmit={send} style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 620 }}>
        <Notice kind="error">{msg}</Notice>
        {f.fields.map((x) => <Field key={x.key} label={x.label + (x.required ? ' *' : '')} hint={x.help}><input required={x.required} value={v[x.key] || ''} onChange={(e) => setV({ ...v, [x.key]: e.target.value })} /></Field>)}
        <div><button className="btn primary">Send</button></div>
      </form></Card>
    </>
  );
}
