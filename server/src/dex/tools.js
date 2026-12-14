// Dex's tools: each reads Hex through Hex's own API, as the person asking, so Dex sees exactly what they may see.
// Every tool returns { data } for Claude (compact JSON), { text } in plain language for the built-in answers,
// and { links } to the pages that show more.
import { fmt } from '../monitor/index.js';

const pct = (v) => (v == null ? '—' : `${Math.round(v)}%`);
const gb = (b) => (b == null ? '—' : Math.abs(b) < 1024 ** 3 ? `${Math.round(b / 1024 ** 2)} MB` : `${(b / 1024 ** 3).toFixed(b >= 100 * 1024 ** 3 ? 0 : 1)} GB`);
const lastN = (n, unit) => (n === 1 ? `last ${unit}` : `last ${n} ${unit}s`);
const ago = (v) => { const s = (Date.now() - new Date(v).getTime()) / 1000; return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} minutes ago` : s < 129600 ? `${Math.round(s / 3600)} hours ago` : `${Math.round(s / 86400)} days ago`; };
const STATUS = { ok: 'up', warning: 'up with a warning open', critical: 'up with a critical alert open', down: 'DOWN', paused: 'paused', unknown: 'waiting for its first check' };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Ask Hex's own API as the person: a GET with their sign-in. Returns { ok, status, json }. */
export function apiFor(app, req) {
  return async (url) => {
    const r = await app.inject({ method: 'GET', url, headers: { cookie: req.headers.cookie || '', authorization: req.headers.authorization || '' } });
    let json = null; try { json = r.json(); } catch { /* not JSON */ }
    return { ok: r.statusCode < 400, status: r.statusCode, json };
  };
}

/** Find a monitored database from a name the person typed, loosely. */
export async function findDatabase(get, name) {
  const r = await get('/api/monitor/targets');
  if (!r.ok) return { error: r.json?.error || 'Monitoring isn’t open to you.' };
  const list = r.json;
  if (!name) return { list };
  const n = String(name).toLowerCase().replace(/\(sample\)/, '').trim();
  const t = list.find((x) => x.name.toLowerCase() === n) || list.find((x) => x.name.toLowerCase().replace(/\s*\(sample\)/, '') === n)
    || list.find((x) => x.name.toLowerCase().includes(n)) || list.find((x) => n.includes(x.name.toLowerCase().replace(/\s*\(sample\)/, '')));
  return t ? { t, list } : { error: `Hex doesn’t monitor a database called “${name}”. It monitors ${list.map((x) => x.name).join(', ') || 'nothing yet'}.`, list };
}
/** The databases named in a sentence, longest name first. */
export function databasesIn(text, list) {
  const s = String(text).toLowerCase();
  return list.filter((t) => s.includes(t.name.toLowerCase().replace(/\s*\(sample\)/, ''))).sort((a, b) => b.name.length - a.name.length);
}
const TABN = { queries: 'queries', logs: 'log' };
const dbLink = (t, tab) => ({ label: tab ? `${t.name} ${TABN[tab] || tab}` : t.name, to: `/hex/monDb/${t.id}${tab ? `?tab=${tab}` : ''}` });

export const TOOLS = [
  {
    name: 'estate_overview',
    description: 'Every monitored database with its status (up, down, alerts open), its latest key numbers, and the open incidents. Start here for “how is everything?”',
    input_schema: { type: 'object', properties: {} },
    async run(get) {
      const r = await get('/api/monitor/overview');
      if (!r.ok) return { error: r.json?.error };
      const o = r.json, t = o.tally;
      const data = { tally: t, databases: o.targets.map((d) => ({ name: d.name, status: d.status, via: d.agentId ? 'agent' : d.sample ? 'sample' : d.mode, openAlerts: d.open, responseMs: d.latest.response_ms, connectionsPct: d.latest.connections_pct, tps: d.latest.tps, load: d.latest.db_load, lastCheck: d.lastPoll })),
        openIncidents: o.incidents.map((i) => ({ id: i.id, title: i.title, severity: i.severity, database: i.target.name, value: i.valueText, since: i.openedAt })) };
      if (!t.monitored) return { data, text: 'Hex isn’t monitoring any databases yet. Add one under **Monitored databases**, or load the sample data there to try things out.', links: [{ label: 'Monitored databases', to: '/hex/monTargets' }] };
      const bad = o.targets.filter((d) => d.status !== 'ok');
      const lines = [`**${t.monitored} databases monitored:** ${[t.ok && `${t.ok} healthy`, t.warning && `${t.warning} with a warning`, t.critical && `${t.critical} with a critical alert`, t.down && `${t.down} down`, t.paused && `${t.paused} paused`, t.unknown && `${t.unknown} not checked yet`].filter(Boolean).join(', ')}.`];
      for (const d of bad.slice(0, 6)) {
        const incs = o.incidents.filter((i) => i.target.id === d.id);
        lines.push(`- **${d.name}** is ${STATUS[d.status]}${incs.length ? `: ${incs.slice(0, 3).map((i) => `${i.title.replace(` on ${d.name}`, '')} (${i.valueText})`).join('; ')}` : ''}`);
      }
      if (!bad.length) lines.push('Nothing needs attention right now.');
      return { data, text: lines.join('\n'), links: [{ label: 'Live monitoring', to: '/hex/monitor' }, ...bad.slice(0, 3).map((d) => dbLink(d))] };
    },
  },
  {
    name: 'open_problems',
    description: 'Open problems: incidents on one database that happened together, grouped, with the likely root cause Hex worked out. Use for “what’s wrong?” or “why is X slow?”.',
    input_schema: { type: 'object', properties: { database: { type: 'string', description: 'Only this database (optional)' }, include_resolved: { type: 'boolean', description: 'Also problems resolved in the last day' } } },
    async run(get, { database, include_resolved: all } = {}) {
      let filter = '';
      if (database) { const f = await findDatabase(get, database); if (f.error) return { error: f.error }; filter = `&target=${f.t.id}`; }
      const r = await get(`/api/monitor/problems?status=${all ? 'all' : 'open'}${filter}`);
      if (!r.ok) return { error: r.json?.error };
      const items = r.json.items.filter((p) => p.status === 'open' || Date.now() - new Date(p.resolvedAt) < 86400e3).slice(0, 15);
      const data = items.map((p) => ({ id: p.id, title: p.title, database: p.target.name, severity: p.severity, status: p.status, likelyCause: p.cause, incidents: p.incidents, opened: p.openedAt, resolved: p.resolvedAt }));
      if (!items.length) return { data, text: `No open problems${database ? ` on ${database}` : ''}. Everything Hex watches is within its rules.`, links: [{ label: 'Problems', to: '/hex/problems' }] };
      const lines = [`**${plural(items.filter((p) => p.status === 'open').length, 'open problem', 'open problems')}${database ? ` on ${database}` : ''}:**`];
      for (const p of items.slice(0, 6)) lines.push(`- **${p.target.name}**: ${p.title} (${p.severity}, ${plural(p.incidents || 1, 'incident', 'incidents')}, since ${ago(p.openedAt)}).${p.cause ? ` Likely cause: ${p.cause}` : ''}`);
      return { data, text: lines.join('\n'), links: items.slice(0, 3).map((p) => ({ label: `Problem: ${p.title}`, to: `/hex/problems/${p.id}` })) };
    },
  },
  {
    name: 'database_summary',
    description: 'One database in detail: status, latest numbers (response time, connections, load, cache hits, size, replication lag, server CPU/memory/disk if an agent measures it), open incidents, version and role.',
    input_schema: { type: 'object', properties: { database: { type: 'string', description: 'The database’s name in Hex' } }, required: ['database'] },
    async run(get, { database }) {
      const f = await findDatabase(get, database); if (f.error) return { error: f.error };
      const r = await get(`/api/monitor/targets/${f.t.id}`);
      if (!r.ok) return { error: r.json?.error };
      const d = r.json, T = d.target, L = d.latest, I = d.info;
      const live = d.incidents.filter((i) => i.status !== 'resolved');
      const data = { name: T.name, status: T.status, lastCheck: T.lastPoll, lastError: T.lastError, via: T.agentName ? `Hex agent ${T.agentName}` : T.mode, version: I?.version, role: I?.role, latest: Object.fromEntries(Object.entries(L).map(([k, v]) => [k, fmt(k, v)])), openIncidents: live.map((i) => ({ title: i.title, severity: i.severity, value: i.valueText, since: i.openedAt })) };
      const lines = [`**${T.name}** is ${STATUS[T.status]}${T.lastPoll ? `, checked ${ago(T.lastPoll)}` : ''}${I ? ` · ${I.role === 'replica' ? 'replica' : 'primary'}, ${I.version}` : ''}.`];
      if (T.status === 'down') lines.push(`Last error: ${T.lastError}`);
      const nums = [['Response', 'response_ms'], ['Database load', 'db_load'], ['Connections used', 'connections_pct'], ['Transactions', 'tps'], ['Cache hits', 'cache_hit_pct'], ['Size', 'db_size_bytes'], ['Replication lag', 'replication_lag_sec'], ['Blocked sessions', 'blocked_sessions'], ['Server CPU', 'host_cpu_pct'], ['Server memory', 'host_mem_pct'], ['Server disk', 'host_disk_pct']]
        .filter(([, k]) => L[k] !== undefined && L[k] !== null).map(([n, k]) => `${n} ${fmt(k, L[k])}`);
      if (nums.length) lines.push(nums.join(' · '));
      lines.push(live.length ? `Open: ${live.map((i) => `${i.title.replace(` on ${T.name}`, '')} (${i.valueText}, ${i.severity})`).join('; ')}.` : 'No alerts open.');
      return { data, text: lines.join('\n'), links: [dbLink(T)] };
    },
  },
  {
    name: 'top_queries',
    description: 'The queries using the most time on a database in the last 24 hours, and any that got markedly slower than in the week before (regressions). Needs the analyst or DBA role.',
    input_schema: { type: 'object', properties: { database: { type: 'string', description: 'The database’s name; leave out to check every database for regressions' } } },
    async run(get, { database } = {}) {
      const f = await findDatabase(get, database); if (f.error) return { error: f.error };
      const targets = f.t ? [f.t] : f.list;
      const out = [], lines = [], links = [];
      for (const t of targets) {
        const r = await get(`/api/monitor/targets/${t.id}/queries`);
        if (r.status === 403) return { error: r.json?.error || 'Query details are for Hex analysts and DBAs.' };
        if (!r.ok) continue;
        const items = r.json.items, slow = items.filter((x) => x.slower);
        out.push({ database: t.name, top: items.slice(0, 5).map((x) => ({ query: x.query.slice(0, 300), shareOfTime: Math.round(x.share * 100), meanMs: Math.round(x.meanMs * 10) / 10, calls: x.calls, slowerThanUsual: x.slower ? Math.round(x.slower * 10) / 10 : null })), regressions: slow.map((x) => ({ query: x.query.slice(0, 300), meanMs: x.meanMs, beforeMs: x.before, times: x.slower })) });
        for (const x of slow) { lines.push(`- **${t.name}**: \`${x.query.slice(0, 110)}${x.query.length > 110 ? '…' : ''}\` now takes ${fmt('response_ms', x.meanMs)} a call, ${x.slower.toFixed(1)}× its usual ${fmt('response_ms', x.before)}.`); links.push(dbLink(t, 'queries')); }
        if (f.t && items.length) { lines.push(`Most time on **${t.name}** in the last 24 hours:`); for (const x of items.slice(0, 3)) lines.push(`- ${Math.round(x.share * 100)}% · \`${x.query.slice(0, 100)}${x.query.length > 100 ? '…' : ''}\` (${fmt('response_ms', x.meanMs)} a call, ${x.calls.toLocaleString('en-US')} calls)`); if (!links.length) links.push(dbLink(t, 'queries')); }
      }
      const reg = out.reduce((n, o) => n + o.regressions.length, 0);
      const head = reg ? `**${plural(reg, 'query has', 'queries have')} got markedly slower** than in the week before:` : `No query has got markedly slower${f.t ? ` on ${f.t.name}` : ' on any database'}.`;
      return { data: out, text: [head, ...lines].join('\n'), links: links.slice(0, 4) };
    },
  },
  {
    name: 'what_changed',
    description: 'What happened in a time window: deploys, config changes, restarts, maintenance and notes on the timeline, plus incidents that opened. Use for “what changed?”, “what happened last night?”.',
    input_schema: { type: 'object', properties: { database: { type: 'string' }, hours: { type: 'number', description: 'How far back, in hours (default 24)' } } },
    async run(get, { database, hours = 24 } = {}) {
      hours = Math.min(24 * 30, Math.max(1, Number(hours) || 24));
      let t = null;
      if (database) { const f = await findDatabase(get, database); if (f.error) return { error: f.error }; t = f.t; }
      const from = new Date(Date.now() - hours * 3600e3).toISOString();
      const ev = await get(`/api/monitor/events?from=${from}${t ? `&target=${t.id}` : ''}`);
      const inc = await get(`/api/monitor/incidents?status=all${t ? `&target=${t.id}` : ''}`);
      if (!ev.ok) return { error: ev.json?.error };
      const events = ev.json.filter((e) => new Date(e.at) <= new Date());
      const incs = (inc.json?.items || inc.json || []).filter((i) => new Date(i.openedAt) >= new Date(from));
      const data = { hours, events: events.map((e) => ({ at: e.at, kind: e.kind, title: e.title, detail: e.detail, database: e.target || 'all databases', by: e.who || e.source })), incidentsOpened: incs.map((i) => ({ at: i.openedAt, title: i.title, severity: i.severity, status: i.status })) };
      const span = hours % 24 === 0 ? lastN(hours / 24, 'day') : lastN(hours, 'hour');
      const lines = [`**In the ${span}${t ? ` on ${t.name}` : ''}:** ${plural(events.length, 'change or event', 'changes and events')}, ${plural(incs.length, 'incident opened', 'incidents opened')}.`];
      for (const e of events.slice(0, 8)) lines.push(`- ${ago(e.at)} · **${e.kind}** · ${e.title}${e.target ? ` (${e.target})` : ' (all databases)'}${e.detail ? ` — ${e.detail}` : ''}`);
      if (incs.length) {
        const by = {};
        for (const i of incs) { const k = i.title; by[k] = (by[k] || 0) + 1; }
        lines.push(`Incidents: ${Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k}${n > 1 ? ` ×${n}` : ''}`).join('; ')}.`);
      }
      return { data, text: lines.join('\n'), links: [t ? dbLink(t) : { label: 'Incident calendar', to: '/hex/incidents' }] };
    },
  },
  {
    name: 'capacity',
    description: 'Storage: each database’s size, how fast it grows a day, its storage limit, and the date it fills at that rate. Also server disk use where an agent measures it.',
    input_schema: { type: 'object', properties: { database: { type: 'string', description: 'Leave out for every database' } } },
    async run(get, { database } = {}) {
      const f = await findDatabase(get, database); if (f.error) return { error: f.error };
      const targets = f.t ? [f.t] : f.list, out = [];
      for (const t of targets) {
        const r = await get(`/api/monitor/targets/${t.id}/capacity`);
        if (!r.ok || r.json.now == null) continue;
        out.push({ t, ...r.json });
      }
      const data = out.map((c) => ({ database: c.t.name, size: gb(c.now), growthPerDay: gb(c.perDay), limit: c.limitGb ? `${c.limitGb} GB` : null, usedPct: c.usedPct, daysToFull: c.daysToFull, fullOn: c.fullOn }));
      if (!out.length) return { data, text: 'Hex doesn’t have size readings yet.' };
      const soon = out.filter((c) => c.daysToFull != null).sort((a, b) => a.daysToFull - b.daysToFull);
      const lines = [soon.length && soon[0].daysToFull < 90 ? `**${soon[0].t.name} fills first:** in about ${Math.round(soon[0].daysToFull)} days at its current growth.` : '**No database is due to fill in the next 90 days** at current growth.'];
      for (const c of out.sort((a, b) => (a.daysToFull ?? 1e9) - (b.daysToFull ?? 1e9)).slice(0, 8))
        lines.push(`- **${c.t.name}**: ${gb(c.now)}${c.limitGb ? ` of ${c.limitGb} GB (${pct(c.usedPct)})` : ''}, growing ${gb(c.perDay)} a day${c.daysToFull != null ? `; full ${c.daysToFull < 1 ? 'now' : `in ~${Math.round(c.daysToFull)} days`}` : c.limitGb ? '' : '; no limit set'}`);
      return { data, text: lines.join('\n'), links: soon.slice(0, 2).map((c) => dbLink(c.t)) };
    },
  },
  {
    name: 'agents_status',
    description: 'Hex agents: which are online, what each does (the databases it checks, the server it measures, the logs it reads), their version, and any problems they reported.',
    input_schema: { type: 'object', properties: {} },
    async run(get) {
      const r = await get('/api/monitor/agents');
      if (!r.ok) return { error: r.json?.error };
      const A = r.json.items;
      const data = A.map((a) => ({ name: a.name, status: a.status, version: a.version, outdated: a.outdated, host: a.hostname, lastSeen: a.lastSeen, databases: a.targets.map((t) => t.name), configuredDatabases: (a.reported?.databases || []).map((d) => d.target), logs: (a.reported?.logs || []).map((l) => l.path), server: a.host && { cpuPct: a.host.cpuPct, memPct: a.host.memPct, diskPct: a.host.diskPct } }));
      if (!A.length) return { data, text: 'No Hex agents yet. Agents check databases Hex can’t reach directly; add one under **Hex agents**.', links: [{ label: 'Hex agents', to: '/hex/monAgents' }] };
      const lines = [`**${A.filter((a) => a.status === 'online').length} of ${A.length} agents online.**`];
      for (const a of A) {
        const unknown = (a.reported?.databases || []).filter((d) => !d.synthetic && !a.targets.some((t) => t.name === d.target)).map((d) => d.target);
        const syn = (a.reported?.databases || []).filter((d) => d.synthetic).map((d) => d.target);
        lines.push(`- **${a.name}** (${a.status === 'online' ? 'online' : a.status === 'offline' ? `not reporting for ${ago(a.lastSeen).replace(' ago', '')}` : a.status}) checks ${a.targets.map((t) => t.name).join(', ') || (syn.length ? 'no databases itself' : 'nothing in Hex yet')}${syn.length ? `, runs synthetic checks against ${syn.join(', ')} from its site` : ''}${a.reported?.logs?.length ? `, reads ${plural(a.reported.logs.length, 'log', 'logs')}` : ''}${a.host?.diskPct > 90 ? `; its server’s disk is ${pct(a.host.diskPct)} full` : ''}${unknown.length ? `; its config names ${unknown.join(', ')}, which Hex doesn’t monitor` : ''}${a.outdated ? `; running ${a.version}, update to ${r.json.version}` : ''}.`);
      }
      return { data, text: lines.join('\n'), links: [{ label: 'Hex agents', to: '/hex/monAgents' }, ...A.filter((a) => a.status === 'offline').slice(0, 2).map((a) => ({ label: a.name, to: `/hex/monAgents?id=${a.id}` }))] };
    },
  },
  {
    name: 'recent_logs',
    description: 'A database’s log (read by its Hex agent): counts of errors, warnings and slow statements, and the most frequent messages. Needs the analyst or DBA role.',
    input_schema: { type: 'object', properties: { database: { type: 'string' }, hours: { type: 'number', description: '1, 6, 24 or 168 (default 24)' } }, required: ['database'] },
    async run(get, { database, hours = 24 }) {
      const f = await findDatabase(get, database); if (f.error) return { error: f.error };
      const range = hours <= 1 ? '1h' : hours <= 6 ? '6h' : hours <= 24 ? '24h' : '7d';
      const r = await get(`/api/monitor/targets/${f.t.id}/logs?range=${range}`);
      if (!r.ok) return { error: r.json?.error };
      const L = r.json;
      if (!L.hasAgent) return { data: { hasLogs: false }, text: `Hex doesn’t read ${f.t.name}’s logs: that needs a Hex agent on its server.`, links: [{ label: 'Hex agents', to: '/hex/monAgents' }] };
      const n = L.series.reduce((a, s) => ({ errors: a.errors + s.errors, warnings: a.warnings + s.warnings, slow: a.slow + s.slow }), { errors: 0, warnings: 0, slow: 0 });
      const data = { range, ...n, top: L.top.slice(0, 8).map((g) => ({ level: g.level, message: g.pattern, lines: g.n, example: g.example.slice(0, 300) })) };
      const lines = [`**${f.t.name}’s log, last ${range}:** ${n.errors.toLocaleString('en-US')} errors, ${n.warnings} warnings, ${n.slow} slow statements.`];
      for (const g of L.top.slice(0, 4)) lines.push(`- ${g.n.toLocaleString('en-US')} × ${g.level === 'SLOW' ? 'slow' : g.level}: \`${g.pattern.slice(0, 120)}\``);
      return { data, text: lines.join('\n'), links: [dbLink(f.t, 'logs')] };
    },
  },
  {
    name: 'security_signals',
    description: 'Security signals: new superusers, privilege changes, bursts of failed sign-ins, first connections from new addresses, and weak settings; plus each database’s posture checks.',
    input_schema: { type: 'object', properties: { database: { type: 'string' }, days: { type: 'number', description: 'How far back (default 7)' } } },
    async run(get, { database, days = 7 } = {}) {
      let t = null;
      if (database) { const f = await findDatabase(get, database); if (f.error) return { error: f.error }; t = f.t; }
      const r = await get(`/api/monitor/security?days=${Math.min(400, Math.max(1, Number(days) || 7))}${t ? `&target=${t.id}` : ''}`);
      if (!r.ok) return { error: r.json?.error };
      const S = r.json, open = S.items.filter((x) => !x.reviewed);
      const failing = S.posture.flatMap((p) => p.checks.filter((c) => c.ok === false).map((c) => ({ database: p.name, check: c.name, severity: c.severity })));
      const data = { items: S.items.slice(0, 20).map((x) => ({ at: x.at, database: x.target.name, severity: x.severity, title: x.title, detail: x.detail, reviewed: !!x.reviewed })), failing };
      const lines = [open.length ? `**${plural(open.length, 'security signal', 'security signals')} to review** in the ${lastN(days, 'day')}${t ? ` on ${t.name}` : ''}${S.counts.critical ? `, ${S.counts.critical} critical` : ''}:` : `No unreviewed security signals in the ${lastN(days, 'day')}${t ? ` on ${t.name}` : ''}.`];
      for (const x of open.slice(0, 5)) lines.push(`- ${x.severity === 'critical' ? '**Critical:** ' : ''}${x.title} (${ago(x.at)})${x.detail ? `. ${x.detail}` : ''}`);
      if (failing.length) lines.push(`Posture: ${failing.slice(0, 4).map((f) => `${f.database} fails “${f.check}”`).join('; ')}${failing.length > 4 ? `; ${failing.length - 4} more` : ''}.`);
      return { data, text: lines.join('\n'), links: [{ label: 'Security signals', to: '/hex/security' }] };
    },
  },
  {
    name: 'config_drift',
    description: 'Config drift: settings that differ between databases of the same engine and role (primaries, replicas), with each database’s value.',
    input_schema: { type: 'object', properties: {} },
    async run(get) {
      const r = await get('/api/monitor/drift');
      if (!r.ok) return { error: r.json?.error };
      const D = r.json, names = Object.fromEntries(D.databases.map((d) => [d.id, d.name]));
      const odd = D.settings.filter((x) => x.odd.length);
      const data = odd.map((x) => ({ setting: x.name, values: Object.fromEntries(Object.entries(x.values).map(([id, v]) => [names[id], v])), oddOnesOut: x.odd.map((id) => names[id]) }));
      if (!D.databases.length) return { data, text: 'Hex hasn’t read any database’s settings yet (it reads them every 10 minutes).' };
      const lines = [odd.length ? `**${plural(odd.length, 'setting differs', 'settings differ')}** between databases of the same engine and role:` : `All ${D.databases.length} databases agree on the ${D.settings.length} settings Hex compares.`];
      const roleOf = Object.fromEntries(D.databases.map((d) => [d.id, d.role])), groupOf = Object.fromEntries(D.databases.map((d) => [d.id, d.group || d.role]));
      for (const x of odd.slice(0, 6)) {
        const usual = x.usual?.[groupOf[x.odd[0]]];
        lines.push(`- **${x.name}**: ${x.odd.map((id) => `${names[id]} has ${x.values[id]}`).join(', ')}${usual !== undefined ? `; most ${roleOf[x.odd[0]] === 'replica' ? 'replicas' : 'primaries'} have ${usual}` : '; no two agree'}`);
      }
      return { data, text: lines.join('\n'), links: [{ label: 'Config drift', to: '/hex/drift' }] };
    },
  },
  {
    name: 'maintenance',
    description: 'Planned maintenance and change freezes: what is running now, what is coming up (with its impact and whether it is approved), what waits for approval, and freezes ahead.',
    input_schema: { type: 'object', properties: { days: { type: 'number', description: 'How far ahead (default 14)' } } },
    async run(get, { days = 14 } = {}) {
      const r = await get('/api/maintenance');
      if (!r.ok) return { error: r.json?.error };
      const M = r.json, now = Date.now(), until = now + Math.min(90, Math.max(1, Number(days) || 14)) * 86400e3;
      const when = (d) => new Date(d).toLocaleString('en-US', { timeZone: M.tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const where = (w) => [...w.targets.map((t) => t.name), ...w.estate.map((e) => e.name)].join(', ');
      const IMPACT = { none: 'no impact', slower: 'may be slower', read_only: 'read-only', downtime: 'downtime' };
      const now_ = M.items.filter((w) => w.phase === 'in_progress'), next = M.items.filter((w) => w.status !== 'cancelled' && w.status !== 'rejected' && w.next && new Date(w.next.start) <= until && w.phase !== 'in_progress')
        .sort((a, b) => new Date(a.next.start) - new Date(b.next.start));
      const freezes = M.freezes.filter((f) => new Date(f.ends) > now && new Date(f.starts) <= until);
      const lines = [];
      for (const w of now_) lines.push(`**Running now:** ${w.title} on ${where(w)}, until ${when(w.current.end)} (${IMPACT[w.impact]}).`);
      lines.push(next.length ? `**Coming up in the next ${lastN(days, 'day').replace('last ', '')}:**` : `Nothing planned in the next ${lastN(days, 'day').replace('last ', '')}.`);
      for (const w of next.slice(0, 6)) lines.push(`- ${when(w.next.start)}: **${w.title}** on ${where(w)} (${IMPACT[w.impact]})${w.status === 'requested' ? ', **waiting for approval**' : ''}${w.clashes.some((c) => c.freeze.mode === 'block') && !w.emergency ? `, falls in the freeze “${w.clashes.find((c) => c.freeze.mode === 'block').freeze.name}”` : ''}.`);
      if (freezes.length) lines.push(`Freezes: ${freezes.slice(0, 4).map((f) => `${f.name} (${when(f.starts)} to ${when(f.ends)}, ${f.mode === 'block' ? 'no changes' : 'warning only'})`).join('; ')}.`);
      const data = { running: now_.map((w) => ({ title: w.title, until: w.current.end })), upcoming: next.map((w) => ({ title: w.title, start: w.next.start, impact: w.impact, status: w.status, databases: where(w) })),
        freezes: freezes.map((f) => ({ name: f.name, starts: f.starts, ends: f.ends, mode: f.mode })) };
      return { data, text: lines.join('\n'), links: [{ label: 'Maintenance', to: '/hex/maint' }] };
    },
  },
  {
    name: 'tuning_advice',
    description: 'Tuning for one database: indexes to add (from query plans), unused and duplicate indexes, tables needing vacuum, recent plan changes, and deadlocks. Needs the analyst or DBA role.',
    input_schema: { type: 'object', properties: { database: { type: 'string' } }, required: ['database'] },
    async run(get, { database }) {
      const f = await findDatabase(get, database); if (f.error) return { error: f.error };
      const [ix, vac, pl, dl] = await Promise.all(['indexes', 'vacuum', 'plans', 'deadlocks'].map((k) => get(`/api/monitor/targets/${f.t.id}/tuning/${k}`)));
      if (ix.status === 403) return { error: ix.json?.error || 'Tuning details are for Hex analysts and DBAs.' };
      const I = ix.json || {}, V = vac.json || {}, P = pl.json || {}, D = dl.json || {};
      const data = { missing: (I.missing || []).map((m) => ({ sql: m.sql, why: m.why })), unused: (I.unused || []).map((u) => ({ index: u.name, size: u.size, sql: u.sql })), duplicate: (I.duplicate || []).map((d) => ({ index: d.name, coveredBy: d.coveredBy })),
        vacuum: (V.items || []).filter((t) => t.flags.length).slice(0, 8).map((t) => ({ table: t.name, flags: t.flags.map((x) => x.text) })), planChanges: (P.items || []).slice(0, 5).map((c) => ({ at: c.at, query: (c.query || '').slice(0, 200), slower: c.slower, advice: c.advice?.advice })),
        deadlocks24h: (D.items || []).filter((x) => Date.now() - new Date(x.at) < 86400e3).length };
      const lines = [`**Tuning ${f.t.name}:**`];
      for (const m of (I.missing || []).slice(0, 2)) lines.push(`- Add an index: \`${m.sql}\` — ${m.why}`);
      for (const c of (P.items || []).filter((c) => c.slower > 1.5).slice(0, 2)) lines.push(`- A plan changed ${ago(c.at)} and the query is ${c.slower.toFixed(1)}× slower: \`${(c.query || '').slice(0, 90)}…\`${c.advice?.advice?.[0] ? ` ${c.advice.advice[0]}` : ''}`);
      if ((I.unused || []).length) lines.push(`- ${plural(I.unused.length, 'index isn’t', 'indexes aren’t')} used (${gb(I.totals.unusedBytes)} in all): ${I.unused.slice(0, 3).map((u) => u.name).join(', ')}.`);
      for (const t of (V.items || []).filter((t) => t.flags.length).slice(0, 2)) lines.push(`- **${t.name}**: ${t.flags.map((x) => x.text).join(', ')}.`);
      if (data.deadlocks24h) lines.push(`- ${plural(data.deadlocks24h, 'deadlock', 'deadlocks')} in the last 24 hours.`);
      if (lines.length === 1) lines.push('Nothing stands out: no missing or unused indexes, tables are vacuumed, and no plans changed.');
      return { data, text: lines.join('\n'), links: [{ label: `${f.t.name} tuning`, to: `/hex/tuning?db=${f.t.id}` }] };
    },
  },
  {
    name: 'on_call',
    description: 'Who is on call now and next for each on-call schedule, until when, any cover, and the escalation steps for alerts nobody acknowledges.',
    input_schema: { type: 'object', properties: {} },
    async run(get) {
      const r = await get('/api/oncall');
      if (!r.ok) return { error: r.json?.error };
      const O = r.json;
      const when = (d) => new Date(d).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const lines = O.schedules.length ? O.schedules.map((s) => `- **${s.name}:** ${s.now.name || 'nobody'}${s.now.override ? ' (covering)' : ''} until ${when(s.now.until)}, then ${s.now.nextName || '—'}.`) : ['No on-call schedules are set up.'];
      for (const p of O.policies.filter((x) => x.enabled)) lines.push(`Escalation (${p.group || 'default'}, ${p.minSeverity === 'critical' ? 'critical' : 'warning and critical'}): ${p.steps.map((st) => `${st.afterMin ? `after ${st.afterMin} min` : 'at once'} ${st.label}`).join(', then ')}.`);
      return { data: { schedules: O.schedules.map((s) => ({ name: s.name, now: s.now.name, until: s.now.until, next: s.now.nextName, cover: s.now.override })), policies: O.policies.map((p) => ({ for: p.group || 'default', steps: p.steps.map((x) => ({ afterMin: x.afterMin, to: x.label })) })) },
        text: [`**On call:**`, ...lines].join('\n'), links: [{ label: 'On call', to: '/hex/oncall' }] };
    },
  },
  {
    name: 'expiry_dates',
    description: 'Certificates, keys and passwords that expire soon or have expired: TLS and database certificates and login passwords Hex reads, and SFTP/PGP keys, secrets and licences entered by hand.',
    input_schema: { type: 'object', properties: { days: { type: 'number', description: 'How far ahead (default 60)' } } },
    async run(get, { days = 60 } = {}) {
      const r = await get('/api/expiries');
      if (!r.ok) return { error: r.json?.error };
      const D = Math.min(400, Math.max(1, Number(days) || 60));
      const soon = r.json.items.filter((x) => x.daysLeft <= D);
      const lines = soon.length ? soon.slice(0, 10).map((x) => `- **${x.name}**${x.db ? ` (${x.db})` : ''}: ${x.daysLeft < 0 ? `expired ${-x.daysLeft} days ago` : x.daysLeft === 0 ? 'expires today' : `expires in ${x.daysLeft} days`}.`) : [`Nothing expires in the next ${D} days.`];
      return { data: soon.map((x) => ({ name: x.name, kind: x.kind, database: x.db, daysLeft: x.daysLeft, expiresAt: x.expiresAt, team: x.team })), text: [`**Expiring in the next ${D} days:**`, ...lines].join('\n'), links: [{ label: 'Expiry dates', to: '/hex/expiries' }] };
    },
  },
  {
    name: 'keyring',
    description: 'The Keyring: SSH, PGP and certificate keys and API secrets that pipelines depend on (SFTP, PGP to Kyriba and banks). Which need attention: server keys that changed, weak or old algorithms, expiry or rotation due, keys used for two jobs. Never private keys.',
    input_schema: { type: 'object', properties: { pipeline: { type: 'string', description: 'Only keys on pipelines whose name contains this (optional)' } } },
    async run(get, { pipeline } = {}) {
      const r = await get('/api/keyring');
      if (!r.ok) return { error: r.json?.error };
      let live = r.json.items.filter((k) => !k.retiredAt);
      if (pipeline) live = live.filter((k) => (k.pipe || '').toLowerCase().includes(String(pipeline).toLowerCase()) || (k.purpose || '').toLowerCase().includes(String(pipeline).toLowerCase()));
      const bad = live.filter((k) => k.state === 'critical' || k.state === 'warning');
      const lines = [`**Keyring:** ${live.length} key${live.length === 1 ? '' : 's'}${pipeline ? ` on “${pipeline}”` : ''}, ${bad.length} needing attention.`];
      for (const k of bad.slice(0, 8)) lines.push(`- ${k.state === 'critical' ? '**Critical**' : 'Warning'} · **${k.name}**${k.pipe ? ` (${k.pipe})` : ''}: ${k.checks[0].text}`);
      if (!bad.length) lines.push('Nothing needs attention.');
      return { data: live.map((k) => ({ name: k.name, kind: k.kind, algorithm: k.algorithm, bits: k.bits, fingerprint: k.fingerprint, pipeline: k.pipe, state: k.state, due: k.due, checks: k.checks.map((c) => c.text) })), text: lines.join('\n'), links: [{ label: 'Keyring', to: '/hex/keyring' }] };
    },
  },
  {
    name: 'items_to_check',
    description: 'Everything to check on one database, most serious first, from its Inteli-Board: open alerts, storage, SLO budget, expiry dates, late or unusual data, failing checks and jobs, security, support dates, tuning, changes and planned maintenance. Also its team and who is on call.',
    input_schema: { type: 'object', properties: { database: { type: 'string' } }, required: ['database'] },
    async run(get, { database }) {
      const f = await findDatabase(get, database); if (f.error) return { error: f.error };
      const r = await get(`/api/monitor/targets/${f.t.id}/intel`);
      if (!r.ok) return { error: r.json?.error };
      const I = r.json, C = I.counts;
      const lines = [`**${f.t.name}:** ${C.critical} critical, ${C.warning} warning, ${C.info} for information.${I.onCall ? ` On call: ${I.onCall.name}.` : ''}`];
      for (const x of I.items.slice(0, 8)) lines.push(`- ${x.sev === 'critical' ? '**Critical**' : x.sev === 'warning' ? 'Warning' : 'Info'} · ${x.area}: ${x.title}`);
      if (!I.items.length) lines.push('Nothing needs attention.');
      return { data: { counts: C, items: I.items.map((x) => ({ severity: x.sev, area: x.area, title: x.title, detail: x.detail })), team: I.team, onCall: I.onCall?.name || null }, text: lines.join('\n'), links: [{ label: `${f.t.name} Inteli-Board`, to: `/hex/monDb/${f.t.id}` }] };
    },
  },
];
export const TOOL = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
