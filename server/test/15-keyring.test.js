// The Keyring: reading SSH, PGP and certificate public keys, refusing private ones, the checks on each key, rotation,
// expiry dates, pipelines, and watching an SFTP server's key from Hex (a real SSH server on 127.0.0.1) and from an agent.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup, signIn } from './helpers.js';

let app, db, morgan, priya, diego;
const str = (b) => { const l = Buffer.alloc(4); l.writeUInt32BE(b.length); return Buffer.concat([l, b]); };
const mpint = (b) => str(b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
const b64u = (s) => Buffer.from(s, 'base64url');
function sshEd25519(comment = 'sftp@erp') {
  const { publicKey } = crypto.generateKeyPairSync('ed25519');
  const blob = Buffer.concat([str(Buffer.from('ssh-ed25519')), str(b64u(publicKey.export({ format: 'jwk' }).x))]);
  return { line: `ssh-ed25519 ${blob.toString('base64')} ${comment}`, fp: 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '') };
}
function sshRsa(bits) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: bits });
  const j = publicKey.export({ format: 'jwk' });
  const blob = Buffer.concat([str(Buffer.from('ssh-rsa')), mpint(b64u(j.e)), mpint(b64u(j.n))]);
  return { line: `ssh-rsa ${blob.toString('base64')}`, fp: 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, ''), pem: privateKey.export({ type: 'pkcs1', format: 'pem' }) };
}

before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  [morgan, priya, diego] = await Promise.all(['morgan.lee', 'priya.raman', 'diego.alvarez'].map((u) => signIn(app, `${u}@strata.example`)));
});
after(async () => { await app.close(); await db.pool.end(); });

test('SSH public keys are read and fingerprinted like ssh-keygen; known_hosts lines work; private keys are refused', async () => {
  const { readSsh, readPublic } = await import('../src/monitor/keyring.js');
  const e = sshEd25519();
  const r = readSsh(e.line);
  assert.equal(r.algorithm, 'Ed25519'); assert.equal(r.bits, 256); assert.equal(r.fingerprint, e.fp); assert.equal(r.subject, 'sftp@erp');
  const k = sshRsa(2048);
  const h = readSsh(`sftp.gtp.corp ${k.line}`);
  assert.equal(h.algorithm, 'RSA'); assert.equal(h.bits, 2048); assert.equal(h.host, 'sftp.gtp.corp'); assert.equal(h.fingerprint, k.fp);
  await assert.rejects(readPublic('ssh_user', k.pem), /private key/);
  await assert.rejects(readPublic('ssh_user', '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----'), /never stores private keys/);
  await assert.rejects(readPublic('ssh_user', 'ssh-rsa ' + Buffer.concat([str(Buffer.from('ssh-ed25519')), str(Buffer.alloc(32))]).toString('base64')), /damaged/);
  // and through the API: nothing is stored, and the refusal names no part of the key
  const res = await priya.call('POST', '/api/keyring', { kind: 'ssh_user', name: 'Oops', text: k.pem });
  assert.equal(res.status, 400);
  assert.ok(!res.raw.includes('MII'), 'the key is not echoed back');
  assert.equal((await db.one('SELECT count(*)::int AS n FROM mon_keys')).n, 0);
});

test('PGP keys: fingerprint, algorithm, user ID and expiry; a key that never expires is flagged; private blocks refused', async () => {
  const openpgp = await import('openpgp');
  const { publicKey, privateKey } = await openpgp.generateKey({ type: 'ecc', curve: 'curve25519Legacy', userIDs: [{ name: 'GTP Treasury', email: 'gtp@pal.example' }], keyExpirationTime: 0, format: 'armored' });
  const v = (await priya.call('POST', '/api/keyring/read', { kind: 'pgp', text: publicKey })).json;
  assert.equal(v.algorithm, 'Ed25519'); assert.match(v.fingerprint, /^[0-9A-F]{40}$/); assert.match(v.subject, /GTP Treasury/); assert.equal(v.expires, null);
  assert.equal((await priya.call('POST', '/api/keyring/read', { kind: 'pgp', text: privateKey })).status, 400);
  const add = await priya.call('POST', '/api/keyring', { kind: 'pgp', name: 'GTP → Kyriba file signing', text: publicKey, purpose: 'Signing payment files to Kyriba', keptIn: 'Azure Key Vault kv-gtp-prod / pgp-sign' });
  assert.equal(add.status, 200, add.raw);
  const k = (await priya.call('GET', '/api/keyring')).json.items.find((x) => x.id === add.json.id);
  assert.ok(k.checks.some((c) => /never expires/.test(c.text)));
  assert.equal(k.state, 'warning');
  assert.equal(k.publicKey.includes('PGP PUBLIC KEY BLOCK'), true);
});

test('certificates are read with their dates; weak RSA, DSA, reuse and missing details are called out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hexcert-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-subj', '/CN=sftp.gtp.corp', '-days', '10', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  const pem = fs.readFileSync(path.join(dir, 'c.pem'), 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  const c = await priya.call('POST', '/api/keyring', { kind: 'x509', name: 'SFTP TLS', text: pem });
  assert.equal(c.status, 200, c.raw);
  const weak = sshRsa(1024), e = sshEd25519('shared');
  const w = (await priya.call('POST', '/api/keyring', { kind: 'ssh_user', name: 'Old JDE relay key', text: weak.line, keptIn: 'jde-relay:/home/sftp/.ssh' })).json;
  const a = (await priya.call('POST', '/api/keyring', { kind: 'ssh_user', name: 'S/4 payments', text: e.line, keptIn: 'kv' })).json;
  const b = (await priya.call('POST', '/api/keyring', { kind: 'ssh_user', name: 'ECC payments', text: e.line, keptIn: 'kv' })).json;
  const items = (await priya.call('GET', '/api/keyring')).json.items;
  const ck = (id) => items.find((x) => x.id === id);
  const cert = ck(c.json.id);
  assert.equal(cert.algorithm, 'ECDSA P-256'); assert.match(cert.subject, /sftp\.gtp\.corp/);
  assert.equal(cert.state, 'critical', 'expires within 14 days');
  assert.ok(cert.checks.some((x) => /Self-signed/.test(x.text)));
  assert.equal(ck(w.id).state, 'critical'); assert.match(ck(w.id).checks[0].text, /RSA 1024 is too short/);
  assert.ok(ck(a.id).checks.some((x) => /also used for “ECC payments”/.test(x.text)));
  assert.ok(ck(b.id).checks.some((x) => /No team owns/.test(x.text)));
  // a certificate's expiry shows on Expiry dates, from the Keyring, where only the warnings can be changed
  const ex = (await priya.call('GET', '/api/expiries')).json.items.find((x) => x.name === 'SFTP TLS');
  assert.equal(ex.source, 'keyring'); assert.equal(ex.kind, 'tls');
  assert.equal((await priya.call('DELETE', `/api/expiries/${ex.id}`)).status, 400);
  // viewers can look but not add
  assert.equal((await diego.call('GET', '/api/keyring')).status, 200);
  assert.equal((await diego.call('POST', '/api/keyring', { kind: 'ssh_user', name: 'x', text: e.line })).status, 403);
});

test('API secrets: never pasted, only where kept and a short fingerprint; rotation policy feeds Expiry dates; rotate and retire', async () => {
  assert.equal((await priya.call('POST', '/api/keyring', { kind: 'api_secret', name: 'Kyriba API', text: 'sk_live_abc' })).status, 400);
  const fp = crypto.createHash('sha256').update('the-secret').digest('hex').slice(0, 16);
  const s = (await priya.call('POST', '/api/keyring', { kind: 'api_secret', name: 'Kyriba API client secret', fingerprint: fp, keptIn: 'Key Vault kv-gtp-prod / kyriba-api', rotateDays: 90, rotatedAt: new Date(Date.now() - 100 * 86400e3) })).json;
  let k = (await priya.call('GET', '/api/keyring')).json.items.find((x) => x.id === s.id);
  assert.equal(k.fingerprint, fp);
  assert.ok(k.checks.some((c) => /Rotation overdue by 10 days/.test(c.text)));
  assert.equal(k.due.why, 'rotation due');
  const ex = (await priya.call('GET', '/api/expiries')).json.items.find((x) => /Kyriba API client secret/.test(x.name));
  assert.ok(ex && ex.daysLeft < 0 && ex.source === 'keyring');
  assert.equal((await priya.call('POST', `/api/keyring/${s.id}/rotate`, { fingerprint: fp })).status, 400, 'same secret is not a rotation');
  const fp2 = crypto.createHash('sha256').update('new').digest('hex').slice(0, 16);
  const n = (await priya.call('POST', `/api/keyring/${s.id}/rotate`, { fingerprint: fp2, note: 'Quarterly' })).json;
  const all = (await priya.call('GET', '/api/keyring')).json.items;
  const old = all.find((x) => x.id === s.id), now = all.find((x) => x.id === n.id);
  assert.ok(old.retiredAt); assert.equal(old.replacedBy, n.id); assert.equal(old.state, 'retired');
  assert.equal(now.keptIn, 'Key Vault kv-gtp-prod / kyriba-api'); assert.equal(now.rotateDays, 90); assert.ok(!now.checks.some((c) => /overdue/.test(c.text)));
  assert.equal((await priya.call('GET', '/api/expiries')).json.items.filter((x) => /Kyriba API client secret/.test(x.name)).length, 1, 'only the new one');
  const ev = (await priya.call('GET', `/api/keyring/${s.id}/events`)).json;
  assert.deepEqual(ev.map((e) => e.kind), ['rotated', 'added']);
  assert.equal((await priya.call('POST', `/api/keyring/${n.id}/retire`, { why: '' })).status, 400);
  assert.equal((await priya.call('POST', `/api/keyring/${n.id}/retire`, { why: 'Kyriba integration moved to certificates' })).status, 200);
});

test('pipelines: keys sit on the pipeline they protect, on the map and on the estate map', async () => {
  const p = await db.one("INSERT INTO str_dbpipes (pipeline, how, schedule, last_run, lag, status) VALUES ('GTP → Kyriba', 'SFTP with PGP', 'Every 15 min', '3:15 AM', '—', 'Healthy') RETURNING id");
  const e = sshEd25519('gtp');
  const k = (await priya.call('POST', '/api/keyring', { kind: 'ssh_user', name: 'GTP to Kyriba SFTP', text: e.line, pipeId: p.id, keptIn: 'kv' })).json;
  assert.equal((await priya.call('POST', '/api/keyring', { kind: 'ssh_user', name: 'x', text: sshEd25519().line, pipeId: 99999 })).status, 400);
  const map = (await diego.call('GET', '/api/keyring/map')).json;
  const link = map.links.find((l) => l.id === p.id);
  assert.equal(link.from, 'GTP'); assert.equal(link.to, 'Kyriba');
  assert.deepEqual(link.keys.map((x) => x.id), [k.id]);
  assert.ok(map.unlinked.length >= 1);
  const { estate } = await import('../src/modules/strata/estate.js');
  assert.deepEqual((await estate()).pipelines.find((x) => x.id === p.id).keys.map((x) => x.name), ['GTP to Kyriba SFTP']);
});

test('an SFTP server’s key, watched from Hex: a match, then a different key alerts once; a DBA accepts it with a reason', async () => {
  const { Server } = (await import('ssh2')).default;
  let host = sshRsa(2048);
  const start = (pem) => new Promise((res) => { const s = new Server({ hostKeys: [pem] }, (c) => c.on('error', () => {})); s.on('error', () => {}); s.listen(0, '127.0.0.1', () => res(s)); });
  let srv = await start(host.pem);
  const port = srv.address().port;
  const add = await morgan.call('POST', '/api/keyring', { kind: 'ssh_host', name: 'GTP SFTP drop', text: `127.0.0.1 ${host.line}`, port, checkFrom: 'hex' });
  assert.equal(add.status, 200, add.raw);
  const id = add.json.id;
  assert.equal((await priya.call('POST', `/api/keyring/${id}/check`)).status, 403, 'checks are for DBAs');
  const r1 = (await morgan.call('POST', `/api/keyring/${id}/check`)).json;
  assert.equal(r1.state, 'match');
  // the server is rebuilt with a new key
  await new Promise((res) => srv.close(res));
  const host2 = sshRsa(2048);
  srv = await start(host2.pem); // a new port: move the record to it
  await db.q('UPDATE mon_keys SET port = $2 WHERE id = $1', [id, srv.address().port]);
  const before = (await db.one("SELECT count(*)::int AS n FROM notifications WHERE title LIKE 'Server key changed%'")).n;
  const r2 = (await morgan.call('POST', `/api/keyring/${id}/check`)).json;
  assert.equal(r2.state, 'mismatch'); assert.equal(r2.fingerprint, host2.fp);
  const { hostKeyTick } = await import('../src/monitor/keyring.js');
  await db.q('UPDATE mon_keys SET check_asked = true WHERE id = $1', [id]);
  assert.equal(await hostKeyTick(), 1);
  const after = (await db.one("SELECT count(*)::int AS n FROM notifications WHERE title LIKE 'Server key changed%'")).n;
  assert.ok(after > before, 'people told');
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_key_events WHERE key_id = $1 AND kind = 'mismatch'", [id])).n, 1, 'once per new key, not every check');
  let k = (await morgan.call('GET', '/api/keyring')).json.items.find((x) => x.id === id);
  assert.equal(k.state, 'critical'); assert.match(k.checks[0].text, /different key/);
  assert.equal((await morgan.call('POST', `/api/keyring/${id}/accept`, { why: 'ok' })).status, 400, 'a real reason');
  const acc = await morgan.call('POST', `/api/keyring/${id}/accept`, { why: 'Server rebuilt in CHG0042, fingerprint read out by the SFTP team on a call' });
  assert.equal(acc.status, 200, acc.raw);
  k = (await morgan.call('GET', '/api/keyring')).json.items.find((x) => x.id === acc.json.id);
  assert.equal(k.fingerprint, host2.fp); assert.equal(k.observed.matches, true); assert.notEqual(k.state, 'critical');
  await new Promise((res) => srv.close(res));
  // nothing listening: a failed check, said plainly
  await db.q("UPDATE mon_keys SET port = 1 WHERE id = $1", [acc.json.id]);
  const r3 = (await morgan.call('POST', `/api/keyring/${acc.json.id}/check`)).json;
  assert.equal(r3.state, 'failed');
});

test('an agent checks server keys inside its network and reports only the public key', async () => {
  const ag = (await morgan.call('POST', '/api/monitor/agents', { name: 'treasury-dc' })).json;
  const call = (url, body) => app.inject({ method: 'POST', url, payload: body, headers: { authorization: `Bearer ${ag.token}` } });
  const host = sshEd25519('host');
  const k = (await morgan.call('POST', '/api/keyring', { kind: 'ssh_host', name: 'Bank host-to-host', text: host.line, host: 'h2h.bank.example', checkFrom: `agent:${ag.agent.id}` })).json;
  const due = JSON.parse((await call('/api/agent/hostkeys', {})).body).keys;
  assert.deepEqual(due, [{ id: k.id, host: 'h2h.bank.example', port: 22 }]);
  assert.equal((await call(`/api/agent/hostkeys/${k.id}`, { key: host.line.split(' ').slice(0, 2).join(' ') })).statusCode, 200);
  assert.deepEqual(JSON.parse((await call('/api/agent/hostkeys', {})).body).keys, [], 'not again until tomorrow');
  assert.equal((await call(`/api/agent/hostkeys/${k.id}`, { key: '-----BEGIN OPENSSH PRIVATE KEY-----' })).statusCode, 400);
  const other = (await morgan.call('POST', '/api/keyring', { kind: 'ssh_host', name: 'Not this agent’s', text: sshEd25519().line, host: 'x', checkFrom: 'hex' })).json;
  assert.equal((await call(`/api/agent/hostkeys/${other.id}`, { key: host.line })).statusCode, 403);
  const v = (await morgan.call('GET', '/api/keyring')).json.items.find((x) => x.id === k.id);
  assert.equal(v.observed.matches, true); assert.equal(v.observed.site, 'the agent treasury-dc');
});

test('Dex answers about the Keyring', async () => {
  const r = await morgan.call('POST', '/api/dex/ask', { message: 'which SFTP keys need attention?' });
  assert.equal(r.status, 200, r.raw);
  assert.match(JSON.stringify(r.json), /Keyring/);
});
