// Config drift and security signals, worked out from each check's settings, roles, sessions and log lines.
//  - Settings: a change becomes a "Config change" event on the charts; Config drift compares every database's settings.
//  - Roles: a new superuser, a new role and a change of privileges become security signals.
//  - Sessions: a client address a database has never seen becomes a signal (after its first day of monitoring).
//  - Logs: bursts of failed sign-ins become a signal; deadlock reports are kept with who waited for whom.
//  - Posture: weak settings (no TLS, MD5 passwords, no connection logging) are checked on every database.
import { one, many, q } from '../db.js';

const SEV_RANK = { info: 0, warning: 1, critical: 2 };
const ROLE_FLAGS = [['super', 'superuser'], ['createrole', 'can create roles'], ['createdb', 'can create databases'], ['replication', 'replication'], ['bypassrls', 'bypasses row security'], ['login', 'can sign in']];

/** Posture: the checks every database should pass, from its settings. */
// how to fix the shared checks on each engine (PostgreSQL's are written inline below)
const FIX = {
  mysql: { ssl: 'Set ssl_cert and ssl_key in my.cnf and restart (MySQL 8 makes its own certificate); then REQUIRE SSL for accounts', supers: 'REVOKE ALL PRIVILEGES or SUPER from accounts that don’t need them, and DROP USER unused root@host accounts' },
  sqlserver: { ssl: 'Turn on Force Encryption with a certificate in SQL Server Configuration Manager, then restart', supers: 'ALTER SERVER ROLE sysadmin DROP MEMBER … for logins that don’t need it' },
  oracle: { ssl: 'Configure TCPS in listener.ora and sqlnet.ora with a wallet', supers: 'REVOKE DBA FROM … for users that don’t need it' },
  mongodb: { ssl: 'Set net.tls.mode: requireTLS in mongod.conf with a certificate', supers: 'Revoke root and userAdminAnyDatabase from users that don’t need them' },
  snowflake: { supers: 'REVOKE ROLE ACCOUNTADMIN FROM USER … for users that don’t need it' },
};
export function postureOf(settings = {}, roles = [], engine = 'postgres') {
  const s = settings, F = FIX[engine] || {};
  const supers = roles.filter((r) => r.super && r.login);
  const ms = (v) => { const m = String(v ?? '').match(/^(-?\d+)\s*(ms|s|min|h)?$/); return m ? Number(m[1]) * ({ ms: 1, s: 1000, min: 60000, h: 3600000 }[m[2] || 'ms']) : null; };
  return [
    { id: 'ssl', name: 'Encrypted connections (TLS) available', ok: s.ssl === undefined ? null : s.ssl === 'on', severity: 'warning', fix: F.ssl || "ALTER SYSTEM SET ssl = on (and install a certificate)" },
    { id: 'scram', name: 'Passwords stored with SCRAM, not MD5', ok: s.password_encryption === undefined ? null : s.password_encryption === 'scram-sha-256', severity: 'warning', fix: "ALTER SYSTEM SET password_encryption = 'scram-sha-256', then reset passwords" },
    { id: 'log_connections', name: 'Sign-ins are logged', ok: s.log_connections === undefined ? null : s.log_connections === 'on', severity: 'info', fix: 'ALTER SYSTEM SET log_connections = on' },
    { id: 'idle_tx', name: 'Idle transactions time out', ok: s.idle_in_transaction_session_timeout === undefined ? null : (ms(s.idle_in_transaction_session_timeout) || 0) > 0, severity: 'info', fix: "ALTER SYSTEM SET idle_in_transaction_session_timeout = '10min'" },
    { id: 'supers', name: 'Few superusers that can sign in', ok: roles.length ? supers.length <= 2 : null, severity: 'warning', detail: roles.length ? `${supers.length}: ${supers.map((r) => r.name).join(', ')}` : '', fix: F.supers || 'ALTER ROLE … NOSUPERUSER for roles that don’t need it' },
    { id: 'expiry', name: 'Sign-in roles have no password expiry overdue', ok: roles.length ? !roles.some((r) => r.login && r.valid_until && new Date(r.valid_until) < new Date()) : null, severity: 'info' },
  ];
}

async function signal(t, at, kind, severity, title, detail = '', data = {}, opts = {}) {
  const r = await one('INSERT INTO mon_security (target_id, at, kind, severity, title, detail, data) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [t.id, at, kind, severity, title.slice(0, 300), String(detail).slice(0, 2000), JSON.stringify(data)]);
  // during planned maintenance, the window's alert workflow decides who hears (the signal itself is always kept)
  const { decide, logDecision, notifyWindowPeople } = await import('./maintenance.js');
  const md = await decide(t, severity, 'security', at).catch(() => null);
  if (md) await logDecision(md, t, severity, 'security', title, null, at);
  if (!opts.quiet && SEV_RANK[severity] >= 1 && (!md || md.action === 'notify')) {
    const { notifyRouted } = await import('./automate.js');
    await notifyRouted(t, severity, 'security', `Security: ${title}`, detail, `/hex/security?id=${r.id}`).catch(() => {});
  } else if (!opts.quiet && SEV_RANK[severity] >= 1 && md.action === 'owner') await notifyWindowPeople(md.w, `Security during maintenance: ${title}`, detail, `/hex/security?id=${r.id}`, severity).catch(() => {});
  return r.id;
}

/** After each recorded check: settings changes, role changes, new client addresses. `before` holds the previous settings and roles. */
export async function afterRecord(t, at, res, before = {}, opts = {}) {
  const S = res.snapshots || {};
  if (S.settings && before.settings) {
    const changed = Object.keys(S.settings).filter((k) => before.settings[k] !== undefined && before.settings[k] !== S.settings[k]);
    for (const k of changed.slice(0, 10))
      await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'config', $3, $4, 'hex')", [t.id, at, `${k} ${before.settings[k]} → ${S.settings[k]}`, 'Hex noticed this setting change.']);
    for (const p of postureOf(S.settings, S.roles || before.roles || [], t.engine)) {
      const was = postureOf(before.settings, before.roles || []).find((x) => x.id === p.id);
      if (p.ok === false && was?.ok === true && p.id !== 'supers') await signal(t, at, 'setting', p.severity, `${p.name}: no longer on ${t.name}`, p.fix || '', { check: p.id }, opts);
    }
  }
  if (S.roles && before.roles) {
    const old = new Map(before.roles.map((r) => [r.name, r])), now = new Map(S.roles.map((r) => [r.name, r]));
    for (const r of S.roles) {
      const o = old.get(r.name);
      if (!o) { await signal(t, at, r.super ? 'superuser' : 'role_added', r.super ? 'critical' : 'warning', `${r.super ? 'New superuser' : 'New role'} “${r.name}” on ${t.name}`, `${ROLE_FLAGS.filter(([f]) => r[f]).map(([, n]) => n).join(', ') || 'no special privileges'}${r.member_of?.length ? `; member of ${r.member_of.join(', ')}` : ''}`, { role: r.name }, opts); continue; }
      const gained = ROLE_FLAGS.filter(([f]) => r[f] && !o[f]).map(([, n]) => n), lost = ROLE_FLAGS.filter(([f]) => !r[f] && o[f]).map(([, n]) => n);
      const joined = (r.member_of || []).filter((g) => !(o.member_of || []).includes(g)), left = (o.member_of || []).filter((g) => !(r.member_of || []).includes(g));
      if (r.super && !o.super) await signal(t, at, 'superuser', 'critical', `“${r.name}” became a superuser on ${t.name}`, '', { role: r.name }, opts);
      else if (gained.length || joined.length) await signal(t, at, 'privilege', 'warning', `“${r.name}” gained privileges on ${t.name}`, [gained.length && `Now ${gained.join(', ')}`, joined.length && `joined ${joined.join(', ')}`].filter(Boolean).join('; '), { role: r.name, gained, joined }, opts);
      else if (lost.length || left.length) await signal(t, at, 'privilege', 'info', `“${r.name}” lost privileges on ${t.name}`, [lost.length && `No longer ${lost.join(', ')}`, left.length && `left ${left.join(', ')}`].filter(Boolean).join('; '), { role: r.name, lost, left }, opts);
    }
    for (const r of before.roles) if (!now.has(r.name)) await signal(t, at, 'role_removed', 'info', `Role “${r.name}” removed from ${t.name}`, '', { role: r.name }, opts);
  }
  // client addresses: the first day of monitoring learns them; after that a new one is a signal
  const addrs = res.clientAddrs || [];
  if (addrs.length) {
    const learned = await one("SELECT min(first_seen) AS since FROM mon_known_clients WHERE target_id = $1", [t.id]);
    const known = new Set((await many('SELECT addr FROM mon_known_clients WHERE target_id = $1 AND addr = ANY($2)', [t.id, addrs])).map((r) => r.addr));
    const fresh = addrs.filter((a) => !known.has(a));
    await q(`INSERT INTO mon_known_clients (target_id, addr, first_seen, last_seen) SELECT $1, a, $2, $2 FROM unnest($3::text[]) a
      ON CONFLICT (target_id, addr) DO UPDATE SET last_seen = $2`, [t.id, at, addrs]);
    if (fresh.length && learned?.since && at - new Date(learned.since) > 86400e3)
      for (const a of fresh.slice(0, 5)) await signal(t, at, 'new_client', 'info', `First connection from ${a} to ${t.name}`, 'Hex hasn’t seen this client address connect before.', { addr: a }, opts);
  }
}

/** Deadlock report → processes. PostgreSQL logs "Process A waits for X on Y; blocked by process B." then "Process A: <query>". */
export function parseDeadlock(detail) {
  const procs = new Map();
  const get = (pid) => { if (!procs.has(pid)) procs.set(pid, { pid, waitsFor: null, lock: null, blockedBy: null, query: null }); return procs.get(pid); };
  for (const m of String(detail).matchAll(/Process (\d+) waits for (\w+) on ([^;]+); blocked by process (\d+)\./g)) Object.assign(get(Number(m[1])), { lock: m[2], waitsFor: m[3].trim(), blockedBy: Number(m[4]) });
  for (const m of String(detail).matchAll(/^Process (\d+): (.+)$/gm)) get(Number(m[1])).query = m[2].trim();
  const stmt = String(detail).match(/STATEMENT: (.+)$/m)?.[1];
  const list = [...procs.values()];
  if (stmt && list[0] && !list[0].query) list[0].query = stmt.trim();
  return list;
}

/** Log lines of one database: deadlocks kept in full, failed sign-ins counted into a signal when they burst. */
export async function fromLogs(t, lines, opts = {}) {
  for (const l of lines) {
    if (/^deadlock detected/i.test(l.message || '')) {
      const processes = parseDeadlock(l.detail || '');
      if (processes.length) await q('INSERT INTO mon_deadlocks (target_id, at, processes, victim, raw) VALUES ($1, $2, $3, $4, $5)', [t.id, l.at || new Date(), JSON.stringify(processes), processes[0].pid, String(l.detail || '').slice(0, 4000)]);
    }
  }
  const fails = lines.filter((l) => /password authentication failed|no pg_hba\.conf entry|role ".*" does not exist/i.test(l.message || ''));
  if (!fails.length) return;
  // a burst: 10 or more in one clock hour; then at most one signal per database every 6 hours while it goes on
  const hour = new Date(Math.floor(new Date(fails[fails.length - 1].at || Date.now()).getTime() / 3600e3) * 3600e3);
  const n = (await one(`SELECT count(*)::int AS n FROM mon_logs WHERE target_id = $1 AND at >= $2::timestamptz AND at < $2::timestamptz + interval '1 hour'
    AND message ~* 'password authentication failed|no pg_hba.conf entry'`, [t.id, hour])).n;
  if (n < 10) return;
  if (await one("SELECT 1 FROM mon_security WHERE target_id = $1 AND kind = 'failed_logins' AND at > $2::timestamptz - interval '6 hours'", [t.id, hour])) return;
  const users = [...new Set(fails.map((l) => (l.message.match(/user "([^"]+)"/) || [])[1]).filter(Boolean))];
  await signal(t, fails[fails.length - 1].at || new Date(), 'failed_logins', 'warning', `${n} failed sign-ins in an hour on ${t.name}`, users.length ? `For ${users.slice(0, 5).join(', ')}. A wrong or expired password in an application, or someone guessing.` : '', { count: n, users }, opts);
}

/** Config drift: every tracked setting across the databases, with the odd ones out marked. Peers are databases with the same role. */
export async function drift(targetIds = null) {
  // peers are databases of the same engine and role: a MySQL primary is never compared with a PostgreSQL one
  const rows = (await many(`SELECT t.id, t.name, t.engine, s.data AS settings, s.at, (SELECT data->>'role' FROM mon_snapshots i WHERE i.target_id = t.id AND i.kind = 'info') AS role
    FROM mon_targets t JOIN mon_snapshots s ON s.target_id = t.id AND s.kind = 'settings' WHERE ($1::int[] IS NULL OR t.id = ANY($1)) ORDER BY t.name`, [targetIds]))
    .map((r) => ({ ...r, role: r.role || 'primary', group: `${r.engine}:${r.role || 'primary'}` }));
  // the settings that matter most come first
  const ORDER = ['autovacuum', 'ssl', 'password_encryption', 'work_mem', 'shared_buffers', 'max_connections', 'random_page_cost', 'statement_timeout', 'idle_in_transaction_session_timeout', 'log_min_duration_statement'];
  const rank = (n) => (ORDER.includes(n) ? ORDER.indexOf(n) : ORDER.length);
  const names = [...new Set(rows.flatMap((r) => Object.keys(r.settings)))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const out = [];
  for (const n of names) {
    const vals = rows.map((r) => ({ id: r.id, value: r.settings[n] ?? null, role: r.group }));
    const odd = new Set(), usual = {};
    for (const role of [...new Set(vals.map((v) => v.role))]) {
      const peers = vals.filter((v) => v.role === role && v.value !== null);
      if (peers.length < 2) continue;
      const counts = {};
      for (const v of peers) counts[v.value] = (counts[v.value] || 0) + 1;
      const top = Object.entries(counts).sort((a, b) => b[1] - a[1]);
      if (top.length === 1 || top[0][1] > top[1][1]) usual[role] = top[0][0];
      if (top.length > 1) {
        if (top[0][1] > top[1][1]) { for (const v of peers) if (v.value !== top[0][0]) odd.add(v.id); }
        else for (const v of peers) odd.add(v.id); // no majority: they all differ
      }
    }
    out.push({ name: n, values: Object.fromEntries(vals.map((v) => [v.id, v.value])), odd: [...odd], usual, same: new Set(vals.filter((v) => v.value !== null).map((v) => v.value)).size === 1 });
  }
  return { databases: rows.map((r) => ({ id: r.id, name: r.name, engine: r.engine, role: r.role, group: r.group, at: r.at })), settings: out, differing: out.filter((x) => x.odd.length).length };
}

/** Security: the signals, and each database's posture. */
export async function securityView({ days = 30, targetId = null, kind = null } = {}) {
  const items = await many(`SELECT s.*, t.name AS target, u.name AS reviewer FROM mon_security s JOIN mon_targets t ON t.id = s.target_id LEFT JOIN users u ON u.id = s.reviewed_by
    WHERE s.at > now() - make_interval(days => $1) AND ($2::int IS NULL OR s.target_id = $2) AND ($3::text IS NULL OR s.kind = $3) ORDER BY s.at DESC LIMIT 500`, [days, targetId, kind]);
  const snaps = await many(`SELECT t.id, t.name, t.engine, (SELECT data FROM mon_snapshots x WHERE x.target_id = t.id AND x.kind = 'settings') AS settings,
    (SELECT data FROM mon_snapshots x WHERE x.target_id = t.id AND x.kind = 'roles') AS roles FROM mon_targets t ORDER BY t.name`);
  const posture = snaps.filter((s) => s.settings || s.roles).map((s) => ({ id: s.id, name: s.name, checks: postureOf(s.settings || {}, s.roles || [], s.engine),
    superusers: (s.roles || []).filter((r) => r.super && r.login).map((r) => r.name), roles: (s.roles || []).length }));
  const daily = await many(`SELECT date_trunc('day', at) AS d, severity, count(*)::int AS n FROM mon_security WHERE at > now() - make_interval(days => $1) AND ($2::int IS NULL OR target_id = $2) GROUP BY 1, 2 ORDER BY 1`, [days, targetId]);
  return {
    items: items.map((s) => ({ id: s.id, target: { id: s.target_id, name: s.target }, at: s.at, kind: s.kind, severity: s.severity, title: s.title, detail: s.detail, data: s.data, reviewed: s.reviewed_at ? { at: s.reviewed_at, by: s.reviewer } : null })),
    counts: { unreviewed: items.filter((s) => !s.reviewed_at).length, critical: items.filter((s) => s.severity === 'critical' && !s.reviewed_at).length, failing: posture.reduce((n, p) => n + p.checks.filter((c) => c.ok === false).length, 0) },
    posture, daily,
  };
}
