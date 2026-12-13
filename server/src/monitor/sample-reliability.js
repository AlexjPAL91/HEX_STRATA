// Sample data for data freshness and volume, on-call and escalation, and expiry dates. The story, on GTP:
//  - Prior-day bank statements must be loaded by 6:00 AM New York on weekdays. Three working days ago they came in at 07:35
//    (the bank's SWIFT feed was late), so the check flagged it from 06:00 until they arrived.
//  - Payments imported per hour follow the ERP payment runs; orders per hour on orders-prod dropped this afternoon (a volume alert).
//  - DBA on call is a weekly rotation (Morgan, Ravi, Alex) handing over Mondays 09:00; Treasury Systems has its own.
//  - The Always On endpoint certificate on gtp-prod expires in 9 days, the JD Edwards relay's SQL password has already expired
//    (the failed sign-ins), and the ERP SFTP keys and the Kyriba PGP key are tracked by hand.
import { one, many, q } from '../db.js';
import { partsIn, zoned } from './holidays.js';

const H = 3600e3, D = 86400e3, TZ = 'America/New_York';
const hash = (n) => { n = (n ^ 61) ^ (n >>> 16); n = Math.imul(n, 9); n ^= n >>> 4; n = Math.imul(n, 0x27d4eb2d); n ^= n >>> 15; return (n >>> 0) / 4294967296; };
const dayKey = (p) => `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;

/** When a weekday's prior-day statements arrived (New York), or null on weekends. The late day comes from the check's options. */
function arrivalOn(y, m, d, weekday, late) {
  if (weekday === 0 || weekday === 6) return null;
  const k = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (k === late) return zoned(y, m, d, 7, 35, TZ);
  const mins = 5 * 60 + 8 + Math.floor(hash(y * 400 + m * 31 + d) * 38); // 05:08 to 05:45
  return zoned(y, m, d, Math.floor(mins / 60), mins % 60, TZ);
}
/** The newest statement load at a moment: today's if it has arrived, otherwise the last weekday's. */
export function freshnessValue(s, at) {
  for (let back = 0; back < 6; back++) {
    const p = partsIn(new Date(at.getTime() - back * D), TZ);
    const a = arrivalOn(p.y, p.m, p.d, p.weekday, s.options?.sampleLate);
    if (a && a <= at) return a.toISOString();
  }
  return null;
}
/** A count for the hour before `at`: the usual shape for the weekday and hour, a little noise, and the sample's dip. */
export function volumeValue(s, at) {
  const p = partsIn(at, TZ), t = at.getTime();
  const n = hash(Math.floor(t / H) * 13 + s.id * 7);
  let base;
  if (/payment/i.test(s.name)) {
    // the ERP payment runs: S/4 9:40, 12:20, 14:05; ECC 10:58, 13:40; EBS 11:15; JDE 12:05, 12:50. Weekdays only.
    const runs = { 9: 1800, 10: 2600, 11: 1400, 12: 3900, 13: 2200, 14: 2400 };
    base = p.weekday === 0 || p.weekday === 6 ? 6 : runs[p.h] ?? (p.h >= 7 && p.h <= 17 ? 120 : 8);
  } else {
    const curve = [30, 20, 14, 10, 10, 16, 40, 90, 150, 200, 230, 250, 260, 250, 240, 230, 220, 240, 260, 250, 200, 140, 90, 50];
    base = curve[p.h] * (p.weekday === 0 || p.weekday === 6 ? 1.3 : 1);
  }
  let v = base * (0.88 + 0.24 * n);
  const dip = s.options?.sampleDip;
  if (dip && t >= new Date(dip.from).getTime() && t < new Date(dip.to).getTime()) v *= 0.28;
  return String(Math.round(v));
}

export async function loadReliability(targets, now, made) {
  const tid = (n) => targets.find(([, name]) => name === n)?.[0];
  const users = Object.fromEntries((await many("SELECT id, split_part(name, ' ', 1) AS first FROM users")).map((u) => [u.first, u.id]));
  const group = async (name) => (await one('SELECT id FROM user_groups WHERE name = $1', [name]))?.id || null;
  const gp = tid('gtp-prod'), op = tid('orders-prod');
  const dc = await one("SELECT id FROM mon_agents WHERE name = 'gtp-dc1'");
  const { recordRun } = await import('./estate.js');

  // ---------- data freshness and volume
  // the late day: three working days back
  let late = null;
  for (let back = 1, wd = 0; back < 10 && !late; back++) { const p = partsIn(new Date(now - back * D), TZ); if (p.weekday > 0 && p.weekday < 6 && ++wd === 3) late = dayKey(p); }
  const add = (t, name, kind, sql, options, every, sites) => one(`INSERT INTO mon_synthetics (name, target_id, sql, expect, every_sec, sites, kind, options, created_by) VALUES ($1, $2, $3, '{"minRows":1}', $4, $5, $6, $7, $8) RETURNING *`,
    [name, t.id, sql, every, sites, kind, JSON.stringify(options), users.Ravi || users.Alex || null]);
  const checks = [];
  if (gp && dc) {
    checks.push(await add(gp, 'Prior-day statements loaded', 'freshness', "SELECT MAX(loaded_at) FROM stmt.statement_file WHERE statement_type = 'PRIOR_DAY'",
      { due: '06:00', days: [1, 2, 3, 4, 5], tz: TZ, sampleLate: late }, 900, [`agent:${dc.id}`]));
    checks.push(await add(gp, 'Payments imported per hour', 'volume', 'SELECT COUNT(*) FROM paymap.cleansed_payment WHERE imported_at >= DATEADD(hour, -1, SYSUTCDATETIME())',
      { lowPct: 40, minUsual: 50, tz: TZ }, 3600, [`agent:${dc.id}`]));
  }
  if (op) checks.push(await add(op, 'Orders per hour', 'volume', "SELECT count(*) FROM orders WHERE created_at >= now() - interval '1 hour'",
    { lowPct: 50, highPct: 300, tz: TZ, sampleDip: { from: new Date(now - 2.5 * H), to: new Date(now + 3 * H) } }, 3600, ['hex']));
  const R = [];
  for (const c of checks) {
    const site = c.sites[0], step = c.every_sec * 1000, span = c.kind === 'freshness' ? 15 * D : 29 * D;
    const start = Math.ceil((now - span) / step) * step;
    for (let x = start; x < now - step / 2; x += step) {
      const at = new Date(x), ms = Math.round(30 + 40 * hash(x / 1000 + c.id));
      if (c.kind === 'freshness') {
        const v = freshnessValue(c, at), p = partsIn(at, TZ);
        const due = p.weekday > 0 && p.weekday < 6 && p.h >= 6 && (!v || new Date(v) < zoned(p.y, p.m, p.d, 0, 0, TZ));
        R.push([c.id, site, at, !due, ms, v, due ? `Nothing from today yet; it was due by 06:00. The newest is from ${String(v).slice(0, 16).replace('T', ' ')} UTC.` : null, due ? 'late' : 'ok']);
      } else {
        const v = volumeValue(c, at), d = c.options.sampleDip;
        const off = d && x >= new Date(d.from).getTime() && x < new Date(d.to).getTime();
        R.push([c.id, site, at, !off, ms, v, off ? `${v}: far below what this hour usually has.` : null, off ? 'off' : 'ok']);
      }
    }
  }
  for (let i = 0; i < R.length; i += 2000) { const c = R.slice(i, i + 2000);
    await q('INSERT INTO mon_synthetic_runs (check_id, site, at, ok, ms, value, error, state) SELECT * FROM unnest($1::int[], $2::text[], $3::timestamptz[], $4::boolean[], $5::float8[], $6::text[], $7::text[], $8::text[])',
      [c.map((x) => x[0]), c.map((x) => x[1]), c.map((x) => x[2]), c.map((x) => x[3]), c.map((x) => x[4]), c.map((x) => x[5]), c.map((x) => x[6]), c.map((x) => x[7])]); }
  // the latest run of each goes through the real judging, which opens (quietly) the volume alert on orders-prod
  for (const c of checks) {
    const t = c.target_id === gp?.id ? gp : op;
    const value = c.kind === 'freshness' ? freshnessValue(c, new Date(now)) : volumeValue(c, new Date(now));
    await recordRun({ ...c, engine: t.engine, mode: t.mode }, c.sites[0], { ok: true, ms: 42, value, error: null }, new Date(now), { quiet: true });
  }
  // the late morning's incident, resolved when the statements came in
  if (gp && late) {
    const lr = await one("SELECT * FROM mon_rules WHERE metric = 'data_late' ORDER BY id LIMIT 1");
    const [y, m, d] = late.split('-').map(Number);
    const s = zoned(y, m, d, 6, 0, TZ), e = zoned(y, m, d, 7, 35, TZ);
    const inc = await one(`INSERT INTO mon_incidents (rule_id, target_id, title, metric, severity, status, value, peak, threshold, op, opened_at, last_seen, resolved_at, ack_at, ack_by, evidence)
      VALUES ($1, $2, 'Data is late on gtp-prod', 'data_late', 'warning', 'resolved', 0, 1, 0, '>', $3, $4, $5, $6, $7, $8) RETURNING id`,
    [lr.id, gp.id, s, e, new Date(e.getTime() + 60e3), new Date(s.getTime() + 22 * 60e3), users.Ravi || null,
      JSON.stringify({ text: '“Prior-day statements loaded” was flagged from an agent: Nothing from today yet; it was due by 06:00.', items: [] })]);
    const ev = (at, kind, text, by = null) => q('INSERT INTO mon_incident_events (incident_id, at, kind, text, user_id) VALUES ($1, $2, $3, $4, $5)', [inc.id, at, kind, text, by]);
    await ev(s, 'opened', 'Data checks late is 1 (rule: > 0).');
    await ev(new Date(s.getTime() + 22 * 60e3), 'acknowledged', 'JPMorgan’s MT940 feed is delayed on their side; Kyriba is waiting too. Treasury ops told.', users.Ravi || null);
    await ev(e, 'cleared', 'Back to normal: 0. The statements arrived at 07:35.');
    made.reliability = { lateIncident: inc.id };
  }

  // ---------- on-call
  const dbas = await group('DBAs'), ts = await group('Treasury Systems');
  // a Monday a few weeks back, so the rotation is under way
  let monday = new Date(now - 21 * D);
  while (partsIn(monday, TZ).weekday !== 1) monday = new Date(monday.getTime() - D);
  const mp = partsIn(monday, TZ), startsOn = dayKey(mp);
  const sched = async (name, g, members) => one(`INSERT INTO mon_oncall (name, group_id, tz, rotation, handoff_dow, handoff_time, starts_on, members, sample) VALUES ($1, $2, $3, 'weekly', 1, '09:00', $4, $5, true) RETURNING *`,
    [name, g, TZ, startsOn, members.map((m) => users[m]).filter(Boolean)]);
  const dbaOn = await sched('DBA on call', dbas, ['Morgan', 'Ravi', 'Alex']);
  const tsOn = await sched('Treasury Systems on call', ts, ['Ravi', 'Alex']);
  // next Wednesday Morgan covers Ravi's treasury shift (year-end cut-over at the bank)
  const { shiftAt } = await import('./oncall.js');
  let wed = new Date(now + D);
  while (partsIn(wed, TZ).weekday !== 3) wed = new Date(wed.getTime() + D);
  const wp = partsIn(wed, TZ);
  if (users.Morgan) await q("INSERT INTO mon_oncall_overrides (schedule_id, user_id, starts_at, ends_at, note, created_by) VALUES ($1, $2, $3, $4, 'Covering for Ravi: he’s at the bank’s year-end cut-over all day.', $2)",
    [dbaOn.id, users.Morgan, zoned(wp.y, wp.m, wp.d, 8, 0, TZ), zoned(wp.y, wp.m, wp.d, 20, 0, TZ)]);
  const policy = (name, g, s, sev, steps) => q('INSERT INTO mon_escalation (name, group_id, schedule_id, min_severity, steps, sample) VALUES ($1, $2, $3, $4, $5, true)', [name, g, s, sev, JSON.stringify(steps)]);
  await policy('Default', null, dbaOn.id, 'critical', [{ afterMin: 0, to: 'oncall' }, { afterMin: 10, to: 'next' }, ...(users.Alex ? [{ afterMin: 20, to: `user:${users.Alex}` }] : [])]);
  if (ts) await policy('Treasury Systems', ts, tsOn.id, 'warning', [{ afterMin: 0, to: 'oncall' }, { afterMin: 15, to: 'next' }, ...(dbas ? [{ afterMin: 30, to: `group:${dbas}` }] : [])]);
  // GTP's outage nine days ago went to whoever was on call for Treasury Systems, who acknowledged in 3 minutes
  const down = gp && await one("SELECT id, opened_at FROM mon_incidents WHERE target_id = $1 AND metric = 'up' ORDER BY opened_at DESC LIMIT 1", [gp.id]);
  if (down) {
    const who = shiftAt(tsOn, new Date(down.opened_at)).userId;
    if (who) {
      await q('INSERT INTO mon_escalation_log (incident_id, step, at, notified) VALUES ($1, 0, $2, $3) ON CONFLICT DO NOTHING', [down.id, down.opened_at, [who]]);
      const nm = (await one('SELECT name FROM users WHERE id = $1', [who])).name;
      await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'escalated', $3)", [down.id, new Date(new Date(down.opened_at).getTime() + 1000), `Escalated to ${nm} (whoever is on call): on call.`]);
    }
  }

  // ---------- expiry dates
  const exp = (kind, name, at, detail, opts = {}) => q(`INSERT INTO mon_expiries (key, kind, name, target_id, expires_at, source, detail, warn_days, owner_group, sample, created_by, seen_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true, $10, $11)`, [opts.key || null, kind, name, opts.target?.id || null, at, opts.key ? 'found' : 'manual', detail, opts.warn || 30, opts.group ?? ts, opts.key ? null : users.Ravi || null, new Date(now)]);
  const ny = (y, m, d) => zoned(y, m, d, 0, 0, TZ);
  if (gp) {
    await exp('db_cert', 'Certificate AG_Endpoint_Cert', new Date(now + 9 * D + 5 * H), 'In master; subject GTP Always On endpoint. Used by endpoints, TDE or backup encryption: renew it before it lapses.', { key: `${gp.id}:db_cert:AG_Endpoint_Cert`, target: gp });
    await exp('db_cert', 'Certificate GTP_Backup_Cert', new Date(now + 412 * D), 'In master; subject GTP backup encryption. Used by endpoints, TDE or backup encryption: renew it before it lapses.', { key: `${gp.id}:db_cert:GTP_Backup_Cert`, target: gp });
    await exp('password', 'Password for login jde_relay', new Date(now - 4 * D - 3 * H), 'The login has CHECK_EXPIRATION on; Windows password policy sets when it lapses. This is why the JD Edwards relay’s sign-ins fail.', { key: `${gp.id}:password:jde_relay`, target: gp });
    await exp('password', 'Password for login kyriba_export', new Date(now + 47 * D), 'The login has CHECK_EXPIRATION on; Windows password policy sets when it lapses.', { key: `${gp.id}:password:kyriba_export`, target: gp });
    await exp('tls', 'TLS certificate (gtp-sql01.gtp.corp)', new Date(now + 131 * D), 'Presented by the database server; issued by Contoso Internal CA.', { key: `${gp.id}:tls:sample-gtp`, target: gp });
  }
  if (op) await exp('tls', 'TLS certificate (orders-db.internal)', new Date(now + 52 * D), 'Presented by the database server; issued by Let’s Encrypt.', { key: `${op.id}:tls:sample-orders`, target: op, group: await group('Orders team') });
  await exp('sftp_key', 'JD Edwards SFTP key (jde-gtp)', ny(2026, 12, 28), 'Key pair the JD Edwards relay uses to drop payment files on GTP’s SFTP. Rotate with the JDE team; the public key goes in the GTP SFTP user’s authorized_keys.', { warn: 45 });
  await exp('sftp_key', 'SAP S/4 SFTP key (s4p-gtp)', ny(2027, 7, 14), 'S/4HANA payment run files to GTP. Basis team holds the private key.');
  await exp('sftp_key', 'SAP ECC SFTP key (ecc-gtp)', ny(2027, 3, 2), 'ECC payment files to GTP. Retire with ECC if that comes first.');
  await exp('sftp_key', 'Oracle EBS SFTP key (ebs-gtp)', ny(2027, 5, 19), 'EBS payment files to GTP.');
  await exp('pgp_key', 'Kyriba PGP key (outbound payments)', ny(2027, 4, 8), 'GTP encrypts payment files to Kyriba with it. Kyriba needs the new public key two weeks before the switch.', { warn: 60 });
  await exp('tls', 'GTP SFTP host certificate', ny(2027, 9, 30), 'Host certificate of sftp.gtp.corp, which the ERPs pin.', { warn: 60 });
  // the metric, so gtp-prod's expiry alert is open straight away (quietly)
  if (gp) { const { evaluate } = await import('./index.js'); const { expiringCount } = await import('./reliability.js'); await evaluate(gp, { expiring_soon: await expiringCount(gp.id, new Date(now)) }, new Date(now), null, null, { quiet: true }); }
}

export async function removeReliability() {
  await q('DELETE FROM mon_escalation WHERE sample');
  await q('DELETE FROM mon_oncall WHERE sample');
  await q('DELETE FROM mon_expiries WHERE sample');
}
