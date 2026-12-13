// Snowflake collector, through Snowflake's SQL API with key-pair sign-in (no driver to install).
//  - Every check uses only SHOW commands and context functions, which run in Snowflake's cloud services and don't wake a
//    warehouse: warehouses with their running and queued queries.
//  - Every 15 minutes (extra.historyEveryMin) it uses the configured warehouse for query history, credits and storage.
//    With a dedicated X-Small warehouse set to auto-suspend after 60 seconds, that's about 4 minutes of warehouse time an hour.
// Host: the account identifier (myorg-myaccount, or a locator like xy12345.east-us-2.azure). Password: the user's private key (PEM).
import crypto from 'node:crypto';
import { rate, num, clip, statements, locksFrom, soft } from './common.js';

export const engine = 'snowflake';
export const label = 'Snowflake';
export const defaultPort = 443;

export const setupSql = (dbname = 'YOUR_DATABASE') => `-- Snowflake: run as ACCOUNTADMIN (or SECURITYADMIN for the user and role).
-- 1. A key pair, on your machine:  openssl genrsa 2048 | openssl pkcs8 -topk8 -nocrypt -out hex_key.p8
--                                  openssl rsa -in hex_key.p8 -pubout -out hex_key.pub
CREATE ROLE hex_monitor;
CREATE WAREHOUSE hex_monitor_wh WAREHOUSE_SIZE = XSMALL AUTO_SUSPEND = 60 AUTO_RESUME = TRUE INITIALLY_SUSPENDED = TRUE;
GRANT USAGE ON WAREHOUSE hex_monitor_wh TO ROLE hex_monitor;
GRANT MONITOR USAGE ON ACCOUNT TO ROLE hex_monitor;             -- warehouses, query history and credits for the whole account
GRANT MONITOR ON ALL WAREHOUSES IN ACCOUNT TO ROLE hex_monitor;  -- queued and running queries
GRANT USAGE ON DATABASE ${dbname} TO ROLE hex_monitor;
CREATE USER hex_monitor DEFAULT_ROLE = hex_monitor DEFAULT_WAREHOUSE = hex_monitor_wh TYPE = SERVICE
  RSA_PUBLIC_KEY = '<the contents of hex_key.pub, without the BEGIN and END lines>';
GRANT ROLE hex_monitor TO USER hex_monitor;
-- 2. In Hex: account identifier as the host, hex_monitor as the login, the contents of hex_key.p8 as the password,
--    ${dbname} as the database, hex_monitor_wh as the warehouse and hex_monitor as the role.`;

let fetchFn = (...a) => globalThis.fetch(...a);
export const setFetch = (f) => { fetchFn = f || ((...a) => globalThis.fetch(...a)); };

/** The JWT Snowflake's key-pair sign-in expects: RS256, issued as ACCOUNT.USER.SHA256:<public key fingerprint>. */
export function keyPairJwt(account, user, pem, now = Date.now()) {
  const key = crypto.createPrivateKey(pem);
  const fp = 'SHA256:' + crypto.createHash('sha256').update(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('base64');
  const acct = String(account).split('.')[0].toUpperCase(), usr = String(user).toUpperCase();
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: `${acct}.${usr}.${fp}`, sub: `${acct}.${usr}`, iat, exp: iat + 3540 })}`;
  return `${head}.${crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url')}`;
}
export const baseUrl = (host) => (/snowflakecomputing\.com/i.test(host) ? `https://${String(host).replace(/^https?:\/\//, '').replace(/\/.*$/, '')}` : `https://${host}.snowflakecomputing.com`);

export async function connect(t, password) {
  const ex = t.options?.extra || {};
  if (!/BEGIN (RSA |ENCRYPTED )?PRIVATE KEY/.test(password || '')) throw new Error('For Snowflake, paste the user’s private key (the .p8 file) as the password; Hex signs in with key-pair authentication.');
  const jwt = keyPairJwt(t.host, t.username, password);
  const url = `${baseUrl(t.host)}/api/v2/statements`;
  const headers = { authorization: `Bearer ${jwt}`, 'x-snowflake-authorization-token-type': 'KEYPAIR_JWT', 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'HexMonitor/1.0' };
  const query = async (statement, { warehouse = false } = {}) => {
    const body = { statement, timeout: 60, ...(t.dbname ? { database: t.dbname } : {}), ...(ex.role ? { role: ex.role } : {}), ...(warehouse && ex.warehouse ? { warehouse: ex.warehouse } : {}),
      parameters: { QUERY_TAG: 'hex-monitor' } };
    let res = await fetchFn(`${url}?requestId=${crypto.randomUUID()}`, { method: 'POST', headers, body: JSON.stringify(body) });
    let j = await res.json().catch(() => ({}));
    for (let i = 0; res.status === 202 && i < 30; i++) { // still running: poll its status
      await new Promise((r) => setTimeout(r, 1000));
      res = await fetchFn(`${baseUrl(t.host)}${j.statementStatusUrl}`, { headers });
      j = await res.json().catch(() => ({}));
    }
    if (!res.ok) throw new Error(j.message || `Snowflake answered ${res.status}`);
    const cols = (j.resultSetMetaData?.rowType || []).map((c) => c.name.toLowerCase());
    return (j.data || []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
  };
  return { query, end: async () => {} };
}

const HISTORY_EVERY_MIN = 15;
export async function collect(c, prev = null, t = null) {
  const now = Date.now(), q = c.query;
  const info = (await q('SELECT CURRENT_VERSION() AS version, CURRENT_ACCOUNT() AS account, CURRENT_REGION() AS region, CURRENT_ROLE() AS role, CURRENT_DATABASE() AS db'))[0] || {};
  const whs = await q('SHOW WAREHOUSES');
  const running = whs.reduce((n, w) => n + (num(w.running) || 0), 0), queued = whs.reduce((n, w) => n + (num(w.queued) || 0), 0);
  const started = whs.filter((w) => /STARTED|RESUMING/.test(w.state || '')).length;

  // every 15 minutes, with the warehouse: query history, credits and storage
  const every = (num(t?.options?.extra?.historyEveryMin) || HISTORY_EVERY_MIN) * 60e3;
  const histDue = !prev?.histAt || now - prev.histAt >= every;
  let hist = null;
  if (histDue) hist = await soft(history(q, prev, now), null);
  const S = hist?.S || { queries: prev?.queries || { available: false, reason: 'Query history is read every 15 minutes; it hasn’t been read yet, or the role lacks MONITOR USAGE.', items: [] }, deltas: [], map: prev?.statements || null };
  const sessions = hist?.sessions || prev?.sessions || [];
  const panels = [{ title: 'Warehouses', sub: 'Running and queued queries now; credits in the last full hour', columns: ['Warehouse', 'State', 'Size', 'Clusters', 'Running', 'Queued', 'Auto-suspend', 'Credits last hour'], units: [null, null, null, null, 'n', 'n', 's', 'n'],
    rows: whs.map((w) => [w.name, w.state, w.size, `${w.started_clusters ?? '—'} of ${w.max_cluster_count ?? 1}`, num(w.running), num(w.queued), num(w.auto_suspend), hist?.credits?.[w.name] ?? prev?.credits?.[w.name] ?? null]) }];
  const metrics = {
    up: 1,
    active_sessions: running,
    queued_queries: queued,
    blocked_sessions: hist ? hist.blocked : null,
    warehouses_running: started,
    longest_query_sec: hist ? hist.longest : null,
    queries_per_sec: hist?.completed !== undefined && prev?.histAt ? hist.completed / ((now - prev.histAt) / 1000) : null,
    failed_queries: hist ? hist.failed : null,
    credits_per_hour: hist ? hist.creditsTotal : null,
    db_size_bytes: hist ? hist.size : null,
    db_load: running + queued,
  };
  const share = running + queued || 1;
  return {
    metrics,
    clientAddrs: [],
    snapshots: {
      ...(hist?.slow || {}),
      info: { engine, version: `Snowflake ${info.version}`, versionFull: `Snowflake ${info.version} · account ${info.account} · ${info.region}`, started: null, role: 'primary', database: info.db,
        maxConnections: null, pgStatStatements: S.queries.available, waits: {}, serverConnections: null, warehouses: whs.length },
      sessions: { items: sessions, total: sessions.length },
      locks: locksFrom(sessions),
      queries: S.queries,
      replication: { role: 'primary', standbys: [], slots: [], replica: null },
      backups: { engine, title: 'Time Travel and Fail-safe', columns: [], items: [], facts: hist?.backupFacts || prev?.backupFacts || [{ label: 'Time Travel', value: 'Read every 15 minutes' }] },
      engine: { panels },
    },
    prev: { at: now, histAt: hist ? now : prev?.histAt || null, statements: S.map, queries: hist ? S.queries : prev?.queries, sessions, credits: hist?.credits || prev?.credits, backupFacts: hist?.backupFacts || prev?.backupFacts },
    // no sampling pauses: one look at the warehouses' queues
    ash: { samples: 1, load: running + queued, waits: { CPU: running, IO: 0, Lock: 0, LWLock: 0, IPC: 0, Client: 0, Other: queued }, top: (hist?.top || []).map((x) => ({ ...x, aas: x.aas * (running + queued) / share })) },
    statementDeltas: S.deltas, sampleMs: 0,
  };
}

async function history(q, prev, now) {
  const w = { warehouse: true };
  const since = prev?.histAt ? new Date(prev.histAt) : new Date(now - 60 * 60e3);
  const rows = await q(`SELECT query_id, query_text, user_name, warehouse_name, execution_status, start_time, end_time, total_elapsed_time, rows_produced, query_type, error_message
    FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY(END_TIME_RANGE_START => DATEADD('hour', -24, CURRENT_TIMESTAMP()), RESULT_LIMIT => 10000)) WHERE COALESCE(query_tag, '') <> 'hex-monitor'`, w);
  const live = rows.filter((r) => /RUNNING|QUEUED|BLOCKED|RESUMING_WAREHOUSE/.test(r.execution_status));
  const done = rows.filter((r) => r.end_time && new Date(Number(r.end_time) * 1000 || r.end_time) > since);
  const sessions = live.map((r) => { const start = new Date(Number(r.start_time) * 1000 || r.start_time);
    return { pid: r.query_id, user: r.user_name, app: r.warehouse_name, client: null, state: r.execution_status === 'RUNNING' ? 'active' : r.execution_status.toLowerCase(), wait: r.execution_status === 'RUNNING' ? null : r.execution_status,
      blockedBy: [], querySec: (now - start) / 1000, xactSec: null, stateSec: (now - start) / 1000, query: clip(r.query_text, 2000) }; });
  // group the last day's queries by their text with literals taken out, and keep running totals between reads
  const norm = (s) => String(s || '').replace(/'(?:[^']|'')*'/g, "'?'").replace(/\b\d+(\.\d+)?\b/g, '?').replace(/\s+/g, ' ').trim().slice(0, 4000);
  const groups = new Map();
  for (const r of rows.filter((x) => x.total_elapsed_time !== null && x.end_time)) {
    const k = crypto.createHash('sha1').update(norm(r.query_text)).digest('hex').slice(0, 16);
    const g = groups.get(k) || { id: k, query: norm(r.query_text), calls: 0, totalMs: 0, rows: 0 };
    g.calls++; g.totalMs += Number(r.total_elapsed_time) || 0; g.rows += Number(r.rows_produced) || 0; groups.set(k, g);
  }
  const S = statements([...groups.values()].sort((a, b) => b.totalMs - a.totalMs).slice(0, 300), prev, now);
  const credits = Object.fromEntries((await soft(q(`SELECT warehouse_name, SUM(credits_used) AS credits FROM TABLE(INFORMATION_SCHEMA.WAREHOUSE_METERING_HISTORY(DATEADD('hour', -2, CURRENT_TIMESTAMP())))
    WHERE start_time >= DATEADD('hour', -1, DATE_TRUNC('hour', CURRENT_TIMESTAMP())) AND end_time <= DATE_TRUNC('hour', CURRENT_TIMESTAMP()) GROUP BY 1`, w), [])).map((r) => [r.warehouse_name, num(r.credits)]));
  const size = (await soft(q(`SELECT average_database_bytes + average_failsafe_bytes AS b FROM TABLE(INFORMATION_SCHEMA.DATABASE_STORAGE_USAGE_HISTORY(DATEADD('day', -3, CURRENT_DATE()), CURRENT_DATE(), CURRENT_DATABASE())) ORDER BY usage_date DESC LIMIT 1`, w), [{}]))[0]?.b;
  const params = Object.fromEntries((await soft(q('SHOW PARAMETERS IN ACCOUNT'), [])).filter((r) => ['STATEMENT_TIMEOUT_IN_SECONDS', 'STATEMENT_QUEUED_TIMEOUT_IN_SECONDS', 'NETWORK_POLICY', 'DATA_RETENTION_TIME_IN_DAYS',
    'MIN_DATA_RETENTION_TIME_IN_DAYS', 'PERIODIC_DATA_REKEYING', 'REQUIRE_STORAGE_INTEGRATION_FOR_STAGE_CREATION', 'PREVENT_UNLOAD_TO_INLINE_URL', 'TIMEZONE', 'ENABLE_IDENTIFIER_FIRST_LOGIN'].includes(r.key)).map((r) => [r.key.toLowerCase(), String(r.value)]));
  const users = await soft(q('SHOW USERS'), []);
  const admins = new Set((await soft(q('SHOW GRANTS OF ROLE ACCOUNTADMIN'), [])).filter((g) => g.granted_to === 'USER').map((g) => g.grantee_name));
  const roles = users.map((u) => ({ name: u.name, super: admins.has(u.name), createrole: false, createdb: false, login: u.disabled !== 'true' && u.disabled !== true, replication: false, bypassrls: false,
    valid_until: u.expires_at_time || null, member_of: [u.default_role, u.has_password === 'true' && u.has_rsa_public_key !== 'true' ? 'password only' : null].filter(Boolean) }));
  const top = [...live.reduce((m, r) => { const k = norm(r.query_text); const e = m.get(k) || { qid: null, query: clip(k, 400), user: r.user_name, app: r.warehouse_name, wait: r.execution_status === 'RUNNING' ? 'CPU' : 'Other', event: r.execution_status, aas: 0 }; e.aas++; m.set(k, e); return m; }, new Map()).values()];
  const days = params.data_retention_time_in_days;
  return {
    S, sessions, top, credits, creditsTotal: Object.values(credits).reduce((a, b) => a + (b || 0), 0), size: num(size), completed: done.length,
    failed: done.filter((r) => /FAIL/.test(r.execution_status)).length, blocked: live.filter((r) => r.execution_status === 'BLOCKED').length,
    longest: sessions.length ? Math.max(...sessions.map((s) => s.querySec)) : 0,
    backupFacts: [{ label: 'Time Travel', value: days !== undefined ? `${days} ${Number(days) === 1 ? 'day' : 'days'} (account default)` : 'Unknown: the role can’t read account parameters', status: Number(days) >= 1 ? 'good' : 'warn' },
      { label: 'Fail-safe', value: '7 days after Time Travel for permanent tables; Snowflake support restores from it' }],
    slow: { settings: params, roles },
  };
}
