// The Hex agent: checks the databases in its config file with logins kept on this machine, measures the host,
// reads the database logs, and sends it all to Hex with its token. It needs only outbound HTTPS to Hex.
import pg from 'pg';
import os from 'node:os';
import * as postgres from './collectors/postgres.js';
import * as sqlserver from './collectors/sqlserver.js';
import * as oracle from './collectors/oracle.js';
import * as mysql from './collectors/mysql.js';
import * as mongodb from './collectors/mongodb.js';
import * as snowflake from './collectors/snowflake.js';
import { hostReadings } from './host.js';
import { LogTail } from './logs.js';
import { extras } from './collectors/extras.js';
import { runCheck } from './collectors/synthetic.js';
import { scan } from './collectors/discover.js';

/** Ask an SSH server for its host key without signing in (needs the optional ssh2 package). */
async function hostKeyOf(host, port = 22, timeoutMs = 10000) {
  let ssh2;
  try { ssh2 = (await import('ssh2')).default; } catch { return { error: 'This agent can’t check server keys: install the optional ssh2 package (npm install ssh2).' }; }
  return new Promise((resolve) => {
    const c = new ssh2.Client();
    let done = false, seen = null;
    const finish = (r) => { if (done) return; done = true; try { c.end(); } catch { /* closed */ } resolve(r); };
    c.on('error', (e) => finish(seen ? { key: seen } : { error: e.message }));
    c.connect({ host, port, username: 'hex-host-key-check', readyTimeout: timeoutMs, tryKeyboard: false,
      hostVerifier: (key) => { const n = key.readUInt32BE(0); seen = `${key.subarray(4, 4 + n).toString()} ${key.toString('base64')}`; setImmediate(() => finish({ key: seen })); return false; } });
    setTimeout(() => finish({ error: `No answer from ${host}:${port} within ${timeoutMs / 1000} s.` }), timeoutMs + 500);
  });
}

export const VERSION = '1.1.0';
// the same collectors Hex uses; each engine's driver loads only when a database of that engine is checked
const COLLECTORS = { postgres, sqlserver, oracle, mysql, mongodb, snowflake };

export function createAgent(cfg, { log = console.log, fetchFn = globalThis.fetch } = {}) {
  const base = String(cfg.hexUrl || '').replace(/\/+$/, '');
  if (!base || !cfg.token) throw new Error('The config needs hexUrl and token.');
  const state = { targets: new Map(), prev: new Map(), extra: new Map(), tails: new Map(), helloAt: 0, timers: [], scanning: false };

  async function call(path, body) {
    const res = await fetchFn(base + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` }, body: JSON.stringify(body) });
    let json = null; try { json = await res.json(); } catch { /* empty */ }
    if (!res.ok) { const e = new Error(json?.error || `Hex answered ${res.status}`); e.status = res.status; throw e; }
    return json;
  }

  async function hello() {
    const r = await call('/api/agent/hello', { version: VERSION, hostname: os.hostname(), os: `${os.type()} ${os.release()} (${os.arch()})`, startedAt: new Date(Date.now() - process.uptime() * 1000),
      interval: cfg.interval || 60, host: cfg.host !== false, databases: (cfg.databases || []).map((d) => ({ target: d.target, engine: d.engine || 'postgres', synthetic: !!d.syntheticOnly })),
      logs: (cfg.logs || []).map((l) => ({ target: l.target, path: l.path, format: l.format || 'stderr' })) });
    state.targets = new Map(r.targets.map((t) => [t.name, t]));
    state.helloAt = Date.now();
    log(`hex-agent ${VERSION}: connected to Hex as “${r.name}”; ${r.targets.length} databases assigned${r.unknown.length ? `; not in Hex: ${r.unknown.join(', ')}` : ''}`);
    for (const l of cfg.logs || []) if (!state.tails.has(l.target + l.path)) state.tails.set(l.target + l.path, { target: l.target, tail: new LogTail(l.path, l.format || 'stderr') });
    return r;
  }

  async function checkOne(d) {
    const t = state.targets.get(d.target);
    if (!t || !t.enabled) return null;
    const col = COLLECTORS[d.engine || 'postgres'];
    if (!col) return call('/api/agent/report', { targetId: t.id, error: `This agent can’t check ${d.engine} yet.` });
    const t0 = Date.now();
    if ((d.engine || 'postgres') !== 'postgres') return checkOther(t, d, col, t0);
    const client = new pg.Client({ connectionString: d.url, connectionTimeoutMillis: 10000, statement_timeout: 15000, application_name: 'Hex monitor', ssl: d.ssl === false ? false : d.ssl ? { rejectUnauthorized: d.ssl === 'verify' } : undefined });
    try {
      await client.connect();
      const res = await col.collect(client, state.prev.get(t.id) || null);
      state.prev.set(t.id, res.prev);
      await addExtras('postgres', client, t.id, res);
      const { prev, ...result } = res; // counters stay here; Hex doesn't need them
      return await call('/api/agent/report', { targetId: t.id, at: new Date(), took: Date.now() - t0, result });
    } catch (e) {
      if (e.status) throw e; // Hex refused the report: let the caller see it
      return call('/api/agent/report', { targetId: t.id, at: new Date(), took: Date.now() - t0, error: String(e.message || e).slice(0, 900) });
    } finally { await client.end().catch(() => {}); }
  }

  /** Other engines: connection details from the config file (the password never leaves this machine). */
  async function checkOther(t, d, col, t0) {
    const target = { host: d.host, port: d.port || col.defaultPort, dbname: d.database || '', username: d.user || '', ssl: d.ssl === false ? 'disable' : d.ssl || 'prefer', options: { extra: d.extra || {} } };
    let c;
    try {
      c = await col.connect(target, d.password ?? (d.privateKeyFile ? (await import('node:fs')).readFileSync(d.privateKeyFile, 'utf8') : ''));
      const res = await col.collect(c, state.prev.get(t.id) || null, target);
      state.prev.set(t.id, res.prev);
      await addExtras(d.engine, c, t.id, res);
      const { prev, ...result } = res;
      return await call('/api/agent/report', { targetId: t.id, at: new Date(), took: Date.now() - t0, result });
    } catch (e) {
      if (e.status) throw e;
      const missing = /Cannot find (package|module) '(mssql|oracledb|mysql2|mongodb)/.exec(String(e.message));
      return call('/api/agent/report', { targetId: t.id, at: new Date(), took: Date.now() - t0,
        error: missing ? `This agent doesn’t have the ${missing[2]} driver. Run npm install in the agent’s folder (it installs the optional drivers).` : String(e.message || e).slice(0, 900) });
    } finally { if (c) await c.end().catch(() => {}); }
  }

  /** Jobs and structure, with the same connection; the watermarks stay on this machine. */
  async function addExtras(engine, c, targetId, res) {
    const ex = await extras(engine, c, state.extra.get(targetId) || null).catch(() => null);
    if (!ex) return;
    state.extra.set(targetId, ex.prev);
    if (ex.jobs) res.jobs = ex.jobs;
    if (ex.schema) res.snapshots.schema = ex.schema;
    if (ex.expiries) res.snapshots.expiries = ex.expiries;
  }

  /** Open a connection to one database in the config, with the monitoring login. */
  async function connectTo(d) {
    const engine = d.engine || 'postgres';
    if (engine === 'postgres') {
      const client = new pg.Client({ connectionString: d.url, connectionTimeoutMillis: 10000, statement_timeout: 20000, application_name: 'Hex synthetic check', ssl: d.ssl === false ? false : d.ssl ? { rejectUnauthorized: d.ssl === 'verify' } : undefined });
      await client.connect();
      return client;
    }
    const col = COLLECTORS[engine];
    return col.connect({ host: d.host, port: d.port || col.defaultPort, dbname: d.database || '', username: d.user || '', ssl: d.ssl === false ? 'disable' : d.ssl || 'prefer', options: { extra: d.extra || {} } },
      d.password ?? (d.privateKeyFile ? (await import('node:fs')).readFileSync(d.privateKeyFile, 'utf8') : ''));
  }

  /** Synthetic checks Hex wants run from this agent's site, for databases in this config. */
  async function runSynthetics() {
    const r = await call('/api/agent/synthetics', {});
    let n = 0;
    for (const ck of r.checks || []) {
      const d = (cfg.databases || []).find((x) => x.target === ck.target);
      if (!d) { await call(`/api/agent/synthetics/${ck.id}`, { ok: false, error: `This agent has no login for ${ck.target} in its config.` }); continue; }
      let c, res;
      try { c = await connectTo(d); res = await runCheck(d.engine || 'postgres', c, ck); }
      catch (e) { res = { ok: false, ms: null, value: null, error: String(e.message || e).slice(0, 900) }; }
      finally { if (c) await c.end().catch(() => {}); }
      await call(`/api/agent/synthetics/${ck.id}`, res);
      n++;
    }
    return n;
  }

  /** SFTP servers whose SSH key Hex wants checked from here. Only the server's public key is sent back; nothing signs in. */
  async function runHostKeys() {
    const r = await call('/api/agent/hostkeys', {});
    let n = 0;
    for (const k of r.keys || []) {
      let out;
      try { out = await hostKeyOf(k.host, k.port); } catch (e) { out = { error: String(e.message || e).slice(0, 300) }; }
      await call(`/api/agent/hostkeys/${k.id}`, out);
      n++;
    }
    return n;
  }

  /** Discovery scans Hex queued for this agent: run inside this network, one at a time. */
  async function runDiscovery() {
    if (state.scanning) return 0;
    const r = await call('/api/agent/discovery', {});
    for (const s of r.scans || []) {
      state.scanning = true;
      try {
        const out = await scan({ cidrs: s.cidrs, ports: s.ports?.length ? s.ports : undefined });
        await call(`/api/agent/discovery/${s.id}`, { found: out.found });
        log(`discovery “${s.name}”: ${out.hosts} addresses, ${out.found.length} databases found`);
      } catch (e) { await call(`/api/agent/discovery/${s.id}`, { error: String(e.message || e).slice(0, 900) }).catch(() => {}); }
      finally { state.scanning = false; }
    }
    return (r.scans || []).length;
  }

  async function checkDatabases() {
    if (Date.now() - state.helloAt > 10 * 60e3) await hello(); // pick up changes made in Hex every 10 minutes
    for (const d of cfg.databases || []) {
      if (d.syntheticOnly) continue; // only for synthetic checks from this site
      try { await checkOne(d); } catch (e) { log(`couldn’t send ${d.target}: ${e.message}`); if (e.status === 403) state.helloAt = 0; }
    }
  }

  async function sendHost() {
    if (cfg.host === false) return null;
    return call('/api/agent/host', await hostReadings(cfg.diskPath || (os.platform() === 'win32' ? 'C:\\' : '/')));
  }

  async function sendLogs() {
    let n = 0;
    for (const { target, tail } of state.tails.values()) {
      const t = state.targets.get(target);
      const lines = tail.read();
      if (!t || !lines.length) continue;
      for (let i = 0; i < lines.length; i += 1000) await call('/api/agent/logs', { targetId: t.id, lines: lines.slice(i, i + 1000) });
      n += lines.length;
    }
    return n;
  }

  /** Approved fixes for this agent's databases, run with the database's separate fix login (fixUrl), never the monitoring one. */
  async function runFixes() {
    const r = await call('/api/agent/fixes', {});
    let n = 0;
    for (const f of r.fixes || []) {
      const d = (cfg.databases || []).find((x) => x.target === f.target);
      const engine = d?.engine || 'postgres';
      if (d && engine !== 'postgres') {
        // SQL Server, Oracle and MySQL: the fix login is fixUser and fixPassword in hex-agent.json
        if (!d.fixUser || ['mongodb', 'snowflake'].includes(engine)) { await call(`/api/agent/fixes/${f.id}`, { ok: false, result: ['mongodb', 'snowflake'].includes(engine) ? 'Hex can’t run fixes on this engine; run it by hand.' : `This agent has no fix login for ${f.target}. Add "fixUser" and "fixPassword" to that database in hex-agent.json, or run it by hand.` }); continue; }
        let c;
        try {
          c = await COLLECTORS[engine].connect({ host: d.host, port: d.port || COLLECTORS[engine].defaultPort, dbname: d.database || '', username: d.fixUser, ssl: d.ssl === false ? 'disable' : d.ssl || 'prefer', options: { extra: d.extra || {} } }, d.fixPassword || '');
          await c.query(f.sql);
          await call(`/api/agent/fixes/${f.id}`, { ok: true, result: 'Done.' });
          n++;
        } catch (e) { await call(`/api/agent/fixes/${f.id}`, { ok: false, result: String(e.message || e).slice(0, 900) }); }
        finally { if (c) await c.end().catch(() => {}); }
        continue;
      }
      if (!d?.fixUrl) { await call(`/api/agent/fixes/${f.id}`, { ok: false, result: `This agent has no fix login for ${f.target}. Add "fixUrl" to that database in hex-agent.json, or run it by hand.` }); continue; }
      const client = new pg.Client({ connectionString: d.fixUrl, connectionTimeoutMillis: 10000, application_name: 'Hex fix' });
      try {
        await client.connect();
        await client.query("SET statement_timeout = '30min'");
        const res = await client.query(f.sql);
        await call(`/api/agent/fixes/${f.id}`, { ok: true, result: `Done${res.command ? ` (${res.command})` : ''}.` });
        n++;
      } catch (e) { await call(`/api/agent/fixes/${f.id}`, { ok: false, result: String(e.message || e).slice(0, 900) }); }
      finally { await client.end().catch(() => {}); }
    }
    return n;
  }

  /** One full round: databases, host, logs, approved fixes. */
  async function cycle() {
    if (!state.helloAt) await hello();
    await checkDatabases();
    try { await runFixes(); } catch (e) { log(`couldn’t check for fixes: ${e.message}`); }
    try { await runSynthetics(); } catch (e) { log(`couldn’t run synthetic checks: ${e.message}`); }
    try { await runHostKeys(); } catch (e) { log(`couldn’t check server keys: ${e.message}`); }
    runDiscovery().catch((e) => log(`couldn’t run discovery: ${e.message}`)); // can take minutes; the round doesn't wait
    try { await sendHost(); } catch (e) { log(`couldn’t send host readings: ${e.message}`); }
    try { await sendLogs(); } catch (e) { log(`couldn’t send log lines: ${e.message}`); }
  }

  function start() {
    let wait = 5000;
    const loop = async () => {
      try { await cycle(); wait = 5000; } catch (e) { log(`Hex isn’t answering (${e.message}); trying again in ${Math.round(wait / 1000)} s`); state.helloAt = 0; state.timers.push(setTimeout(loop, wait)); wait = Math.min(wait * 2, 300000); return; }
      state.timers.push(setTimeout(loop, (cfg.interval || 60) * 1000));
    };
    loop();
    // logs more often than checks, so errors show up quickly
    state.timers.push(setInterval(() => sendLogs().catch((e) => log(`couldn’t send log lines: ${e.message}`)), 15000));
  }
  const stop = () => { for (const t of state.timers) { clearTimeout(t); clearInterval(t); } state.timers = []; };

  return { hello, checkDatabases, sendHost, sendLogs, runFixes, runSynthetics, runDiscovery, cycle, start, stop, state };
}
