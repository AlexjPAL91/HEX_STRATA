// What Hex reads besides health, with the same monitoring login: scheduled jobs and their runs (every check, only
// runs since the last one), and the database's structure (tables, columns and indexes, once an hour).
// Also expiry dates (TLS and database certificates, login passwords), hourly.
// Hex and the agent both call extras(engine, connection, prev) after collect(); this file is the same in both.
import crypto from 'node:crypto';
import { soft, num } from './common.js';

const SCHEMA_EVERY_MS = 60 * 60e3;
const MAX_COLUMNS = 20000;

/** Returns { jobs?, schema?, prev } where prev holds the watermarks for next time. */
export async function extras(engine, c, prev = null, now = Date.now()) {
  const q = engine === 'postgres' ? async (s, p = []) => (await c.query(s, p)).rows : c.query;
  const out = { prev: { jobsAt: prev?.jobsAt || null, schemaAt: prev?.schemaAt || null } };
  const jobs = await soft(JOBS[engine]?.(q, c, prev?.jobsAt ? new Date(prev.jobsAt) : new Date(now - 7 * 86400e3)), null);
  if (jobs) { out.jobs = jobs; out.prev.jobsAt = jobs.through || now; }
  if (!prev?.schemaAt || now - prev.schemaAt >= SCHEMA_EVERY_MS) {
    const tables = await soft(SCHEMA[engine]?.(q, c), null);
    if (tables) {
      const hash = crypto.createHash('sha256').update(JSON.stringify(tables)).digest('hex').slice(0, 16);
      out.schema = { at: new Date(now), hash, tables, truncated: Object.values(tables).reduce((a, t) => a + Object.keys(t.cols).length, 0) >= MAX_COLUMNS };
      out.prev.schemaAt = now;
    }
    // expiry dates, on the same hourly beat: the server's TLS certificate, database certificates and login passwords
    const exp = await soft(EXPIRIES[engine]?.(q, c), null);
    const cert = tlsCert(c);
    if (exp || cert) out.expiries = [...(cert ? [cert] : []), ...(exp || [])];
  }
  return out;
}

const STATUS = { 0: 'failed', 1: 'succeeded', 2: 'running', 3: 'cancelled', 4: 'running' };

const JOBS = {
  // SQL Agent: msdb's jobs and their history (step 0 is the job's outcome), read with db_datareader in msdb.
  // msdb keeps local server time as numbers (20261213, 140500); Hex converts them to UTC.
  async sqlserver(q, c, since) {
    const off = (await q('SELECT DATEDIFF(minute, GETUTCDATE(), GETDATE()) AS m'))[0]?.m || 0;
    const local = (d) => new Date(new Date(d).getTime() - off * 60e3);
    const sinceLocal = new Date(since.getTime() + off * 60e3).toISOString().slice(0, 19);
    const jobs = await q(`SELECT j.name, j.enabled, SUSER_SNAME(j.owner_sid) AS owner,
        (SELECT TOP 1 DATETIMEFROMPARTS(js.next_run_date / 10000, js.next_run_date / 100 % 100, js.next_run_date % 100, js.next_run_time / 10000, js.next_run_time / 100 % 100, js.next_run_time % 100, 0) FROM msdb.dbo.sysjobschedules js WHERE js.job_id = j.job_id AND js.next_run_date > 0 ORDER BY js.next_run_date, js.next_run_time) AS next_run,
        (SELECT TOP 1 s.name FROM msdb.dbo.sysjobschedules js JOIN msdb.dbo.sysschedules s ON s.schedule_id = js.schedule_id WHERE js.job_id = j.job_id) AS schedule
      FROM msdb.dbo.sysjobs j`);
    const runs = await q(`SELECT j.name, DATETIMEFROMPARTS(h.run_date / 10000, h.run_date / 100 % 100, h.run_date % 100, h.run_time / 10000, h.run_time / 100 % 100, h.run_time % 100, 0) AS started, h.run_status AS status,
        (h.run_duration / 10000) * 3600 + ((h.run_duration / 100) % 100) * 60 + (h.run_duration % 100) AS secs, LEFT(h.message, 1000) AS message
      FROM msdb.dbo.sysjobhistory h JOIN msdb.dbo.sysjobs j ON j.job_id = h.job_id
      WHERE h.step_id = 0 AND DATETIMEFROMPARTS(h.run_date / 10000, h.run_date / 100 % 100, h.run_date % 100, h.run_time / 10000, h.run_time / 100 % 100, h.run_time % 100, 0) > '${sinceLocal}' ORDER BY h.instance_id`);
    const running = await q(`SELECT j.name, a.start_execution_date AS started FROM msdb.dbo.sysjobactivity a JOIN msdb.dbo.sysjobs j ON j.job_id = a.job_id
      WHERE a.session_id = (SELECT MAX(session_id) FROM msdb.dbo.syssessions) AND a.start_execution_date IS NOT NULL AND a.stop_execution_date IS NULL`);
    return {
      jobs: jobs.map((j) => ({ source: 'sqlagent', name: j.name, enabled: !!j.enabled, owner: j.owner || '', schedule: j.schedule || '', nextRun: j.next_run ? local(j.next_run) : null })),
      runs: [...runs.map((r) => { const s = local(r.started); return { source: 'sqlagent', name: r.name, started: s, ended: new Date(s.getTime() + num(r.secs) * 1000), status: STATUS[r.status] || 'failed', durationSec: num(r.secs), message: r.message || '' }; }),
        ...running.map((r) => ({ source: 'sqlagent', name: r.name, started: local(r.started), ended: null, status: 'running', durationSec: null, message: '' }))],
    };
  },
  // pg_cron, when it's installed and the monitoring login may read it
  async postgres(q, c, since) {
    const has = (await q("SELECT to_regclass('cron.job_run_details') IS NOT NULL AS ok"))[0]?.ok;
    if (!has) return null;
    const jobs = await q('SELECT jobid, coalesce(jobname, command) AS name, schedule, active, username FROM cron.job');
    const runs = await q(`SELECT coalesce(j.jobname, j.command) AS name, d.start_time, d.end_time, d.status, left(d.return_message, 1000) AS message
      FROM cron.job_run_details d JOIN cron.job j ON j.jobid = d.jobid WHERE d.start_time > $1 OR d.status IN ('running', 'starting') ORDER BY d.start_time LIMIT 2000`, [since]);
    return {
      jobs: jobs.map((j) => ({ source: 'pg_cron', name: String(j.name).slice(0, 200), enabled: j.active, owner: j.username || '', schedule: j.schedule || '', nextRun: null })),
      runs: runs.map((r) => ({ source: 'pg_cron', name: String(r.name).slice(0, 200), started: r.start_time, ended: r.end_time, status: r.status === 'succeeded' ? 'succeeded' : r.status === 'failed' ? 'failed' : 'running',
        durationSec: r.end_time ? (new Date(r.end_time) - new Date(r.start_time)) / 1000 : null, message: r.message || '' })),
    };
  },
  // Oracle Scheduler
  async oracle(q, c, since) {
    const jobs = await q(`SELECT owner || '.' || job_name AS name, enabled, repeat_interval AS schedule, owner, next_run_date AS next_run FROM dba_scheduler_jobs
      WHERE owner NOT IN (SELECT username FROM all_users WHERE oracle_maintained = 'Y') FETCH FIRST 500 ROWS ONLY`);
    const runs = await q(`SELECT owner || '.' || job_name AS name, actual_start_date AS started, run_duration AS dur, status, SUBSTR(additional_info, 1, 1000) AS message
      FROM dba_scheduler_job_run_details WHERE actual_start_date > :1 AND owner NOT IN (SELECT username FROM all_users WHERE oracle_maintained = 'Y') ORDER BY actual_start_date FETCH FIRST 2000 ROWS ONLY`, [since]);
    const running = await q("SELECT owner || '.' || job_name AS name, SYSTIMESTAMP - elapsed_time AS started FROM dba_scheduler_running_jobs");
    const secs = (d) => { const m = /(\d+) (\d+):(\d+):(\d+)/.exec(String(d || '')); return m ? +m[1] * 86400 + +m[2] * 3600 + +m[3] * 60 + +m[4] : null; };
    return {
      jobs: jobs.map((j) => ({ source: 'oracle', name: j.name, enabled: String(j.enabled).toUpperCase() === 'TRUE', owner: j.owner, schedule: j.schedule || '', nextRun: j.next_run || null })),
      runs: [...runs.map((r) => ({ source: 'oracle', name: r.name, started: r.started, ended: secs(r.dur) !== null ? new Date(new Date(r.started).getTime() + secs(r.dur) * 1000) : null,
        status: r.status === 'SUCCEEDED' ? 'succeeded' : r.status === 'STOPPED' ? 'cancelled' : 'failed', durationSec: secs(r.dur), message: r.message || '' })),
      ...running.map((r) => ({ source: 'oracle', name: r.name, started: r.started, ended: null, status: 'running', durationSec: null, message: '' }))],
    };
  },
};

const add = (out, table, col, type) => { (out[table] ||= { cols: {}, idx: {} }).cols[col] = type; };
const addIdx = (out, table, name, def) => { (out[table] ||= { cols: {}, idx: {} }).idx[name] = def; };

const SCHEMA = {
  // the catalog, not information_schema: information_schema only lists columns the login may read, and the monitoring login reads none
  async postgres(q) {
    const out = {};
    for (const r of await q(`SELECT n.nspname || '.' || c.relname AS t, a.attname AS c, format_type(a.atttypid, a.atttypmod) || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END AS ty
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'
      ORDER BY 1, a.attnum LIMIT ${MAX_COLUMNS}`)) add(out, r.t, r.c, r.ty);
    for (const r of await q(`SELECT schemaname || '.' || tablename AS t, indexname AS n, indexdef AS d FROM pg_indexes WHERE schemaname NOT IN ('pg_catalog', 'information_schema') LIMIT 5000`)) if (out[r.t]) addIdx(out, r.t, r.n, r.d);
    return out;
  },
  async sqlserver(q) {
    const out = {};
    for (const r of await q(`SELECT TOP ${MAX_COLUMNS} TABLE_SCHEMA + '.' + TABLE_NAME AS t, COLUMN_NAME AS c,
        DATA_TYPE + COALESCE('(' + CASE WHEN CHARACTER_MAXIMUM_LENGTH = -1 THEN 'max' ELSE CAST(CHARACTER_MAXIMUM_LENGTH AS varchar(10)) END + ')', '') + CASE WHEN IS_NULLABLE = 'NO' THEN ' not null' ELSE '' END AS ty
      FROM INFORMATION_SCHEMA.COLUMNS ORDER BY 1, ORDINAL_POSITION`)) add(out, r.t, r.c, r.ty);
    for (const r of await q(`SELECT TOP 5000 s.name + '.' + t.name AS t, i.name AS n, CONCAT(CASE WHEN i.is_unique = 1 THEN 'UNIQUE ' ELSE '' END, i.type_desc, ' (',
        (SELECT STRING_AGG(c.name, ', ') WITHIN GROUP (ORDER BY ic.key_ordinal) FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0), ')') AS d
      FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id JOIN sys.schemas s ON s.schema_id = t.schema_id WHERE i.type > 0 AND i.is_hypothetical = 0`)) if (out[r.t]) addIdx(out, r.t, r.n, r.d);
    return out;
  },
  async mysql(q) {
    const out = {};
    for (const r of await q(`SELECT CONCAT(table_schema, '.', table_name) AS t, column_name AS c, CONCAT(column_type, IF(is_nullable = 'NO', ' not null', '')) AS ty
      FROM information_schema.columns WHERE table_schema NOT IN ('mysql', 'sys', 'performance_schema', 'information_schema') ORDER BY 1, ordinal_position LIMIT ${MAX_COLUMNS}`)) add(out, r.t, r.c, r.ty);
    for (const r of await q(`SELECT CONCAT(table_schema, '.', table_name) AS t, index_name AS n, CONCAT(IF(non_unique = 0, 'UNIQUE ', ''), '(', GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', '), ')') AS d
      FROM information_schema.statistics WHERE table_schema NOT IN ('mysql', 'sys', 'performance_schema', 'information_schema') GROUP BY table_schema, table_name, index_name, non_unique LIMIT 5000`)) if (out[r.t]) addIdx(out, r.t, r.n, r.d);
    return out;
  },
  async oracle(q) {
    const out = {};
    for (const r of await q(`SELECT owner || '.' || table_name AS t, column_name AS c, data_type || CASE WHEN data_type LIKE '%CHAR%' THEN '(' || char_length || ')' END || CASE WHEN nullable = 'N' THEN ' not null' END AS ty
      FROM all_tab_columns WHERE owner IN (SELECT username FROM all_users WHERE oracle_maintained = 'N') ORDER BY 1, column_id FETCH FIRST ${MAX_COLUMNS} ROWS ONLY`)) add(out, r.t, r.c, r.ty);
    for (const r of await q(`SELECT i.table_owner || '.' || i.table_name AS t, i.owner || '.' || i.index_name AS n, i.uniqueness || ' (' || LISTAGG(c.column_name, ', ') WITHIN GROUP (ORDER BY c.column_position) || ')' AS d
      FROM all_indexes i JOIN all_ind_columns c ON c.index_owner = i.owner AND c.index_name = i.index_name
      WHERE i.table_owner IN (SELECT username FROM all_users WHERE oracle_maintained = 'N') GROUP BY i.table_owner, i.table_name, i.owner, i.index_name, i.uniqueness FETCH FIRST 5000 ROWS ONLY`)) if (out[r.t]) addIdx(out, r.t, r.n, r.d);
    return out;
  },
  // MongoDB: collections and their indexes (documents have no fixed columns)
  async mongodb(q, c) {
    const out = {};
    const cols = await c.db.listCollections({}, { nameOnly: true }).toArray();
    for (const col of cols.slice(0, 300)) {
      if (col.type === 'view' || col.name.startsWith('system.')) continue;
      out[col.name] = { cols: {}, idx: {} };
      for (const i of await soft(c.db.collection(col.name).indexes(), [])) out[col.name].idx[i.name] = `${i.unique ? 'UNIQUE ' : ''}${JSON.stringify(i.key)}`;
    }
    return out;
  },
  // Snowflake: SHOW runs in the cloud services layer, so it doesn't start a warehouse
  async snowflake(q) {
    const out = {};
    for (const r of (await q('SHOW COLUMNS IN DATABASE')).slice(0, MAX_COLUMNS)) {
      if (r.schema_name === 'INFORMATION_SCHEMA') continue;
      let ty = r.data_type; try { const j = JSON.parse(r.data_type); ty = j.type + (j.length ? `(${j.length})` : '') + (j.nullable === false ? ' not null' : ''); } catch { /* keep as is */ }
      add(out, `${r.schema_name}.${r.table_name}`, r.column_name, ty);
    }
    return out;
  },
};

// ---- expiry dates
/** The certificate the database presented when this connection was made over TLS, if it was. */
function tlsCert(c) {
  const sock = c?.connection?.stream || c?.peerSocket?.() || null;
  const pc = sock?.getPeerCertificate?.();
  if (!pc?.valid_to) return null;
  const cn = pc.subject?.CN || '';
  return { key: `tls:${pc.fingerprint256 || pc.serialNumber}`, kind: 'tls', name: `TLS certificate${cn ? ` (${cn})` : ''}`, expiresAt: new Date(pc.valid_to),
    detail: `Presented by the database server; issued by ${pc.issuer?.O || pc.issuer?.CN || 'unknown'}.` };
}
const iso = (d) => (d ? new Date(d) : null);
const EXPIRIES = {
  // logins with VALID UNTIL; pg_roles shows it to any login
  async postgres(q) {
    return (await q(`SELECT rolname AS n, rolvaliduntil AS v FROM pg_roles WHERE rolcanlogin AND rolvaliduntil IS NOT NULL AND rolvaliduntil < 'infinity' LIMIT 200`))
      .map((r) => ({ key: `password:${r.n}`, kind: 'password', name: `Password for login ${r.n}`, expiresAt: iso(r.v), detail: 'VALID UNTIL on the login. After it, the login can’t sign in with its password.' }));
  },
  // SQL Server: certificates in master (endpoints, TDE, backups) and SQL logins with CHECK_EXPIRATION (VIEW SERVER STATE + VIEW ANY DEFINITION)
  async sqlserver(q) {
    const out = [];
    for (const r of await q(`SELECT name AS n, expiry_date AS v, subject AS s, pvt_key_encryption_type_desc AS p FROM master.sys.certificates WHERE name NOT LIKE '##%'`))
      out.push({ key: `db_cert:${r.n}`, kind: 'db_cert', name: `Certificate ${r.n}`, expiresAt: iso(r.v), detail: `In master${r.s ? `; subject ${r.s}` : ''}. Used by endpoints, TDE or backup encryption: renew it before it lapses.` });
    for (const r of await q(`SELECT name AS n, CAST(LOGINPROPERTY(name, 'DaysUntilExpiration') AS int) AS d FROM sys.sql_logins WHERE is_expiration_checked = 1 AND is_disabled = 0`))
      if (r.d !== null && r.d !== undefined) out.push({ key: `password:${r.n}`, kind: 'password', name: `Password for login ${r.n}`, expiresAt: new Date(Date.now() + Number(r.d) * 86400e3), detail: 'The login has CHECK_EXPIRATION on; Windows password policy sets when it lapses.' });
    return out;
  },
  async oracle(q) {
    return (await q(`SELECT username AS n, expiry_date AS v FROM dba_users WHERE expiry_date IS NOT NULL AND account_status = 'OPEN' AND oracle_maintained = 'N'`))
      .map((r) => ({ key: `password:${r.n}`, kind: 'password', name: `Password for ${r.n}`, expiresAt: iso(r.v), detail: 'The profile’s PASSWORD_LIFE_TIME sets this.' }));
  },
  async mysql(q) {
    return (await q(`SELECT user AS u, host AS h, password_last_changed AS c, password_lifetime AS l FROM mysql.user WHERE password_lifetime IS NOT NULL AND password_lifetime > 0 AND account_locked = 'N'`))
      .map((r) => ({ key: `password:${r.u}@${r.h}`, kind: 'password', name: `Password for ${r.u}@${r.h}`, expiresAt: new Date(new Date(r.c).getTime() + Number(r.l) * 86400e3), detail: 'PASSWORD EXPIRE INTERVAL on the account.' }));
  },
};
