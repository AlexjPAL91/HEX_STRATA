// Sample data for the Keyring, on the GTP payment chain: ERPs → SFTP → GTP → Kyriba → banks, and bank statements back.
//  - Each ERP drops payment files on GTP's SFTP server with its own SSH key, except EBS, which was set up with a copy of
//    ECC's key (so one leak exposes both). The JD Edwards relay still uses a 1024-bit RSA key that expires in two weeks.
//  - GTP signs payment files to Kyriba with its PGP key; Kyriba's own encryption key never expires.
//  - An agent in the treasury data centre watches the SFTP servers' keys. GTP's matches; Kyriba's changed at 02:10 today
//    (nobody has confirmed why yet, so it's critical).
//  - The Kyriba API client secret is two weeks past its 90-day rotation.
// The keys are made fresh each time the samples load (public halves only; the private halves are thrown away at once).
import crypto from 'node:crypto';
import { one, many, q } from '../db.js';
import { readSsh, syncExpiry } from './keyring.js';

const D = 86400e3;
const str = (b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
const mpint = (b) => str(b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const b64u = (s) => Buffer.from(s, 'base64url');
function sshPublic(kind, comment, bits = 2048) {
  if (kind === 'ed25519') {
    const { publicKey } = crypto.generateKeyPairSync('ed25519');
    return `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(b64u(publicKey.export({ format: 'jwk' }).x))]).toString('base64')} ${comment}`;
  }
  const j = crypto.generateKeyPairSync('rsa', { modulusLength: bits }).publicKey.export({ format: 'jwk' });
  return `ssh-rsa ${Buffer.concat([str(Buffer.from('ssh-rsa')), mpint(b64u(j.e)), mpint(b64u(j.n))]).toString('base64')} ${comment}`;
}

export async function loadKeyring(targets, nowIn, made) {
  const now = new Date(nowIn);
  const gtp = targets.find(([, name]) => name === 'gtp-prod')?.[0];
  const group = async (name) => (await one('SELECT id FROM user_groups WHERE name = $1', [name]))?.id || null;
  const ts = await group('Treasury Systems'), dbas = await group('DBAs');
  const agent = (await one('SELECT id FROM mon_agents WHERE sample ORDER BY id LIMIT 1'))?.id || null;
  // the pipelines on the payment chain
  const pipe = {};
  for (const [name, how, schedule, last, status] of [
    ['S/4HANA → GTP', 'SFTP: payment runs (pain.001)', 'Every 15 min', '3:00 AM', 'Healthy'],
    ['SAP ECC → GTP', 'SFTP: payment files', 'Every 15 min', '3:00 AM', 'Healthy'],
    ['Oracle EBS → GTP', 'SFTP: payment files', 'Hourly', '3:00 AM', 'Healthy'],
    ['JD Edwards → GTP', 'SFTP via the JDE relay', 'Twice daily', '12:50 PM', 'Healthy'],
    ['GTP → Kyriba', 'SFTP, files signed with PGP', 'Every 15 min', '3:15 AM', 'Healthy'],
    ['Kyriba → JPMorgan', 'Host-to-host SFTP, PGP encrypted', 'Every 30 min', '3:30 AM', 'Healthy'],
    ['Kyriba → Citi', 'Host-to-host SFTP, PGP encrypted', 'Every 30 min', '3:30 AM', 'Healthy'],
    ['JPMorgan → GTP', 'Prior-day statements (BAI2), SFTP + PGP', 'Daily 05:00', '5:22 AM', 'Healthy'],
  ]) {
    const have = await one('SELECT id FROM str_dbpipes WHERE pipeline = $1', [name]).catch(() => null);
    if (have) { pipe[name] = have.id; continue; }
    const r = await one("INSERT INTO str_dbpipes (pipeline, how, schedule, last_run, lag, status) VALUES ($1, $2, $3, $4, '—', $5) RETURNING id", [name, how, schedule, last, status]).catch(() => null);
    if (r) { pipe[name] = r.id; made.pipes.push(r.id); }
  }
  // the hand-entered SFTP and PGP dates now come from the Keyring
  await q("DELETE FROM mon_expiries WHERE sample AND kind IN ('sftp_key', 'pgp_key')");

  const openpgp = await import('openpgp');
  const pgp = async (name, email, expires) => (await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name, email }], keyExpirationTime: expires ? Math.round((expires - now) / 1000) : 0, format: 'armored' })).publicKey;
  const at = (days) => new Date(now.getTime() + days * D);
  const eccKey = sshPublic('rsa', 'ecc-gtp@erp', 2048);
  const kyribaOld = sshPublic('ed25519', ''), kyribaNow = sshPublic('ed25519', '');
  const keys = [
    { name: 'S/4HANA payments to GTP (s4p-gtp)', kind: 'ssh_user', text: sshPublic('ed25519', 's4p-gtp@erp'), pipe: 'S/4HANA → GTP', counterparty: 'SAP Basis', purpose: 'S/4HANA payment run files into the GTP inbound folder', keptIn: 'Azure Key Vault kv-erp-prod, secret sftp-s4p-gtp', rotate: 365, rotated: at(-153), group: ts },
    { name: 'SAP ECC payments to GTP (ecc-gtp)', kind: 'ssh_user', text: eccKey, pipe: 'SAP ECC → GTP', counterparty: 'SAP Basis', purpose: 'ECC payment files into the GTP inbound folder', keptIn: 'ecc-app01:/usr/sap/trans/.ssh/id_rsa', rotate: 365, rotated: at(-287), group: ts },
    { name: 'Oracle EBS payments to GTP (ebs-gtp)', kind: 'ssh_user', text: eccKey.replace('ecc-gtp@erp', 'ebs-gtp@erp'), pipe: 'Oracle EBS → GTP', counterparty: 'EBS team', purpose: 'EBS payment files into the GTP inbound folder', keptIn: 'ebs-cm01:/home/applmgr/.ssh/id_rsa', rotate: 365, rotated: at(-287), group: ts,
      notes: 'Set up in 2025 by copying the ECC key pair. Give EBS its own key at the next rotation.' },
    { name: 'JD Edwards relay to GTP (jde-gtp)', kind: 'ssh_user', text: sshPublic('rsa', 'jdeftp@jde-relay01', 1024), pipe: 'JD Edwards → GTP', counterparty: 'JDE team', purpose: 'JD Edwards payment files through the relay into GTP', keptIn: 'jde-relay01:/home/jdeftp/.ssh/id_rsa', expires: at(14), rotate: 730, rotated: at(-700), warn: 45, group: ts,
      runbook: 'Generate an Ed25519 key in Hex, add the .pub to the GTP SFTP user jde_in’s authorized_keys, test with sftp -i, then swap it on the relay during the Tuesday window.' },
    { name: 'GTP SFTP server', kind: 'ssh_host', text: sshPublic('ed25519', ''), host: 'sftp.gtp.corp', checkFrom: agent && `agent:${agent}`, pipe: 'S/4HANA → GTP', counterparty: 'GTP infrastructure', purpose: 'The server every ERP sends payment files to', group: dbas, observed: 'same', observedAt: at(-0.3) },
    { name: 'Kyriba SFTP server', kind: 'ssh_host', text: kyribaOld, host: 'sftp-us.kyriba.example', checkFrom: agent && `agent:${agent}`, pipe: 'GTP → Kyriba', counterparty: 'Kyriba', purpose: 'Where GTP sends signed payment files', group: ts, observed: kyribaNow, observedAt: new Date(new Date(now).setHours(2, 10, 0, 0)) },
    { name: 'GTP payment signing key', kind: 'pgp', text: await pgp('GTP Treasury Payments', 'gtp-payments@pal.example', at(115)), pipe: 'GTP → Kyriba', counterparty: 'Kyriba', purpose: 'GTP signs every payment file to Kyriba; Kyriba rejects unsigned files', keptIn: 'Azure Key Vault kv-gtp-prod, secret pgp-payments-sign', warn: 60, group: ts,
      runbook: 'Kyriba needs the new public key two weeks before the switch: raise a Kyriba support case with the .asc attached.' },
    { name: 'Kyriba encryption key (theirs)', kind: 'pgp', text: await pgp('Kyriba Corp File Exchange', 'pgp@kyriba.example', null), pipe: 'GTP → Kyriba', counterparty: 'Kyriba', purpose: 'GTP encrypts payment files to Kyriba with Kyriba’s public key', keptIn: 'Held by Kyriba', group: ts },
    { name: 'JPMorgan statements key', kind: 'pgp', text: await pgp('JPMorgan Host-to-Host', 'h2h@jpmorgan.example', at(290)), pipe: 'JPMorgan → GTP', counterparty: 'JPMorgan', purpose: 'Prior-day BAI2 statements arrive encrypted to this key', keptIn: 'Azure Key Vault kv-gtp-prod, secret pgp-jpm-statements', group: ts },
    { name: 'Kyriba API client secret', kind: 'api_secret', fingerprint: crypto.randomBytes(8).toString('hex'), pipe: 'GTP → Kyriba', counterparty: 'Kyriba', purpose: 'GTP reads payment status from the Kyriba API', keptIn: 'Azure Key Vault kv-gtp-prod, secret kyriba-api-client', rotate: 90, rotated: at(-104), group: ts },
  ];
  for (const k of keys) {
    const r = k.kind === 'api_secret' ? { algorithm: 'Random secret', bits: null, fingerprint: k.fingerprint, subject: '', publicKey: null, created: null, expires: null }
      : k.kind === 'pgp' ? await (await import('./keyring.js')).readPgp(k.text) : readSsh(k.text);
    const obs = k.observed === 'same' ? r : k.observed ? readSsh(k.observed) : null;
    const row = await one(`INSERT INTO mon_keys (name, kind, algorithm, bits, fingerprint, public_key, subject, purpose, counterparty, kept_in, runbook, notes, target_id, pipe_id, owner_group,
        key_created_at, expires_at, rotate_days, rotated_at, warn_days, host, port, check_from, observed_fp, observed_key, observed_at, observed_from, sample, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, true, $28) RETURNING id`,
    [k.name, k.kind, r.algorithm, r.bits, r.fingerprint, r.publicKey, r.subject || '', k.purpose, k.counterparty, k.keptIn || '', k.runbook || '', k.notes || '', gtp?.id || null, pipe[k.pipe] || null, k.group || null,
      r.created || k.rotated || at(-400), r.expires || k.expires || null, k.rotate || null, k.rotated || r.created || at(-200), k.warn || 30, k.host || null, k.host ? 22 : null, k.checkFrom || null,
      obs?.fingerprint || null, obs?.publicKey || null, obs ? k.observedAt : null, obs ? k.checkFrom : null, k.rotated || r.created || at(-200)]);
    await q("INSERT INTO mon_key_events (key_id, at, kind, detail) VALUES ($1, $2, 'added', $3)", [row.id, k.rotated || r.created || at(-200), `${r.algorithm}${r.bits ? ` ${r.bits}` : ''} added${r.fingerprint ? `: ${r.fingerprint}` : ''}`]);
    if (obs && obs.fingerprint === r.fingerprint) await q("INSERT INTO mon_key_events (key_id, at, kind, detail) VALUES ($1, $2, 'matched', 'The server shows the recorded key (checked from the treasury data centre agent).')", [row.id, k.observedAt]);
    if (obs && obs.fingerprint !== r.fingerprint) {
      await q("INSERT INTO mon_key_events (key_id, at, kind, detail) VALUES ($1, $2, 'matched', 'The server shows the recorded key (checked from the treasury data centre agent).')", [row.id, new Date(k.observedAt.getTime() - D)]);
      await q("INSERT INTO mon_key_events (key_id, at, kind, detail) VALUES ($1, $2, 'mismatch', $3)", [row.id, k.observedAt, `The server showed ${obs.algorithm} ${obs.fingerprint}, not the recorded ${r.fingerprint} (checked from the treasury data centre agent).`]);
    }
    await syncExpiry(row.id);
  }
  // the agent has been asked about these servers: show it in its activity
  if (agent) await q("UPDATE mon_agents SET stats = jsonb_set(stats, '{hostKeys}', to_jsonb(14)) WHERE id = $1", [agent]).catch(() => {});
}

export async function removeKeyring() {
  const ids = (await many('SELECT id FROM mon_keys WHERE sample')).map((r) => r.id);
  for (const id of ids) await q('DELETE FROM mon_expiries WHERE key = $1', [`keyring:${id}`]);
  await q('DELETE FROM mon_keys WHERE sample');
}
