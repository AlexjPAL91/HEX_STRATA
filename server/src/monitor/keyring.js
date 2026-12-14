// The Keyring: a register of the SSH, PGP and certificate keys and API secrets the estate depends on, such as the SFTP keys
// on the ERP → GTP drop and the PGP keys on files to Kyriba and the banks.
//  - Only public halves and fingerprints are stored. Anything that looks like a private key is refused before it is read,
//    and is never logged. API secrets are never sent at all: at most a short hash, worked out in the browser.
//  - Each key is checked: weak or old algorithms, no expiry, overdue rotation, one key used for two jobs, nowhere recorded for
//    the private half. Its expiry or rotation date (whichever is sooner) shows on Expiry dates and gets the same warnings.
//  - Server host keys (the SFTP servers) can be watched from Hex or from an agent inside the network: if the server shows a
//    different key from the one recorded, that could be someone in the middle, so the owners hear at once.
import crypto, { X509Certificate } from 'node:crypto';
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { scopeFor, inScope } from './spaces.js';

export const KEY_KIND = { ssh_user: 'SSH key', ssh_host: 'SSH server key', pgp: 'PGP key', x509: 'Certificate', api_secret: 'API secret' };
const EXPIRY_KIND_FOR = { ssh_user: 'sftp_key', ssh_host: 'sftp_key', pgp: 'pgp_key', x509: 'tls', api_secret: 'api_secret' };
const DAY = 86400e3;
const days = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;
const dateTxt = (d) => new Date(d).toISOString().slice(0, 10);

// ======================================================================= reading a public key
const PRIVATE = /PRIVATE KEY|BEGIN PGP PRIVATE KEY BLOCK|PuTTY-User-Key-File-\d[\s\S]*Private-Lines|"d"\s*:\s*"/;
export function looksPrivate(text) { return PRIVATE.test(String(text || '')); }
const refusePrivate = () => badRequest('That’s a private key. Hex never stores private keys: keep it where it belongs (a key vault or the server) and paste the public half instead. If it was pasted somewhere it shouldn’t have been, treat it as exposed and rotate it.');

const SSH_ALG = { 'ssh-ed25519': 'Ed25519', 'ssh-rsa': 'RSA', 'ssh-dss': 'DSA', 'ecdsa-sha2-nistp256': 'ECDSA P-256', 'ecdsa-sha2-nistp384': 'ECDSA P-384', 'ecdsa-sha2-nistp521': 'ECDSA P-521',
  'sk-ssh-ed25519@openssh.com': 'Ed25519 (security key)', 'sk-ecdsa-sha2-nistp256@openssh.com': 'ECDSA P-256 (security key)', 'ssh-ed448': 'Ed448' };
/** The parts of an SSH public key blob: length-prefixed strings. */
function sshParts(blob) {
  const out = [];
  for (let i = 0; i + 4 <= blob.length && out.length < 6;) { const n = blob.readUInt32BE(i); if (i + 4 + n > blob.length) break; out.push(blob.subarray(i + 4, i + 4 + n)); i += 4 + n; }
  return out;
}
const mpBits = (b) => { let i = 0; while (i < b.length && b[i] === 0) i++; return i >= b.length ? 0 : (b.length - i - 1) * 8 + (32 - Math.clz32(b[i])); };
export const sshFingerprint = (blob) => 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');

/** One SSH public key line ("ssh-ed25519 AAAA… comment"), or a known_hosts / ssh-keyscan line with the host in front. */
export function readSsh(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!lines.length) throw badRequest('Paste an SSH public key: one line starting with ssh-ed25519, ssh-rsa or ecdsa-sha2-….');
  if (lines.length > 1 && lines.some((l) => !/^(\S+\s+)?(ssh-|ecdsa-|sk-)/.test(l))) throw badRequest('Paste one SSH public key at a time.');
  let tok = lines[0].split(/\s+/);
  let host = null;
  if (!SSH_ALG[tok[0]] && !/^(ssh-|ecdsa-|sk-)/.test(tok[0]) && tok.length >= 3) { host = tok[0]; tok = tok.slice(1); }
  const [type, b64, ...rest] = tok;
  if (!type || !b64 || !/^[A-Za-z0-9+/]+=*$/.test(b64)) throw badRequest('That isn’t an SSH public key. It should look like “ssh-ed25519 AAAAC3Nza… name@host”.');
  const blob = Buffer.from(b64, 'base64');
  const parts = sshParts(blob);
  if (!parts.length || parts[0].toString() !== type) throw badRequest('That SSH key is damaged: the key type inside it doesn’t match the start of the line. Copy it again, all on one line.');
  let bits = null;
  if (type === 'ssh-rsa') bits = mpBits(parts[2] || Buffer.alloc(0));
  else if (type === 'ssh-dss') bits = mpBits(parts[1] || Buffer.alloc(0));
  else if (/nistp(\d+)/.test(type)) bits = Number(type.match(/nistp(\d+)/)[1]);
  else if (/ed25519/.test(type)) bits = 256;
  else if (/ed448/.test(type)) bits = 456;
  return { algorithm: SSH_ALG[type] || type, bits, fingerprint: sshFingerprint(blob), subject: rest.join(' ').slice(0, 200), publicKey: `${type} ${b64}${rest.length ? ` ${rest.join(' ')}` : ''}`, host, created: null, expires: null };
}

const PGP_ALG = { rsaEncryptSign: 'RSA', rsaSign: 'RSA', rsaEncrypt: 'RSA', dsa: 'DSA', elgamal: 'ElGamal', eddsaLegacy: 'Ed25519', ed25519Legacy: 'Ed25519', ed25519: 'Ed25519', ed448: 'Ed448', ecdsa: 'ECDSA', ecdh: 'ECDH' };
/** An armored OpenPGP public key. */
export async function readPgp(text) {
  const openpgp = await import('openpgp');
  let key;
  try { key = await openpgp.readKey({ armoredKey: String(text).trim() }); } catch (e) { throw badRequest(`That isn’t a PGP public key Hex can read. Paste the whole block from “-----BEGIN PGP PUBLIC KEY BLOCK-----” to the END line. (${String(e.message).slice(0, 120)})`); }
  if (key.isPrivate()) throw refusePrivate();
  const info = key.getAlgorithmInfo();
  let algorithm = PGP_ALG[info.algorithm] || info.algorithm;
  if (algorithm === 'ECDSA' && info.curve) algorithm = `ECDSA ${info.curve}`;
  const bits = info.bits || (/25519/.test(info.curve || '') || /Ed25519/.test(algorithm) ? 256 : null);
  let expires = null;
  try { const e = await key.getExpirationTime(); expires = e instanceof Date ? e : null; } catch { /* no valid self-signature: reported as a finding below */ }
  const subkeys = key.getSubkeys().map((s) => { const i = s.getAlgorithmInfo(); return `${PGP_ALG[i.algorithm] || i.algorithm}${i.bits ? ` ${i.bits}` : i.curve ? ` ${i.curve}` : ''}`; });
  return { algorithm, bits, fingerprint: key.getFingerprint().toUpperCase(), subject: key.getUserIDs().join('; ').slice(0, 200), publicKey: key.armor(), created: key.getCreationTime(), expires,
    extra: { keyId: key.getKeyID().toHex().toUpperCase(), subkeys, revoked: await key.isRevoked().catch(() => false) } };
}

/** A PEM certificate (the public certificate, not its key). */
export function readCert(text) {
  const m = String(text).match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!m) throw badRequest('Paste a certificate in PEM form, from “-----BEGIN CERTIFICATE-----” to the END line.');
  let c;
  try { c = new X509Certificate(m[0]); } catch (e) { throw badRequest(`That certificate can’t be read: ${String(e.message).slice(0, 120)}`); }
  const pk = c.publicKey, d = pk.asymmetricKeyDetails || {};
  const algorithm = pk.asymmetricKeyType === 'rsa' ? 'RSA' : pk.asymmetricKeyType === 'ec' ? `ECDSA ${({ prime256v1: 'P-256', secp384r1: 'P-384', secp521r1: 'P-521' })[d.namedCurve] || d.namedCurve}` : pk.asymmetricKeyType === 'ed25519' ? 'Ed25519' : String(pk.asymmetricKeyType || '').toUpperCase();
  const bits = d.modulusLength || ({ prime256v1: 256, secp384r1: 384, secp521r1: 521 })[d.namedCurve] || (pk.asymmetricKeyType === 'ed25519' ? 256 : null);
  let selfSigned = false;
  try { selfSigned = c.checkIssued(c) && c.verify(pk); } catch { /* ignore */ }
  return { algorithm, bits, fingerprint: c.fingerprint256, subject: c.subject.replace(/\n/g, ', ').slice(0, 200), issuer: c.issuer.replace(/\n/g, ', ').slice(0, 200), publicKey: m[0],
    created: new Date(c.validFrom), expires: new Date(c.validTo), extra: { selfSigned, serial: c.serialNumber } };
}

/** Read what was pasted for a kind of key; refuses private keys first. */
export async function readPublic(kind, text) {
  if (looksPrivate(text)) throw refusePrivate();
  if (kind === 'ssh_user' || kind === 'ssh_host') return readSsh(text);
  if (kind === 'pgp') return readPgp(text);
  if (kind === 'x509') return readCert(text);
  throw badRequest('API secrets are never pasted into Hex. Record where the secret is kept and when it was made; the generator can work out a short fingerprint in your browser if you want one.');
}

// ======================================================================= checks on a key
const LEVEL = { critical: 3, warning: 2, info: 1, ok: 0 };
/** What's wrong with a key, most serious first. `others` are the other live keys (for reuse). */
export function checksFor(k, others = [], now = new Date()) {
  const out = [];
  const add = (level, text) => out.push({ level, text });
  if (k.retired_at) return [];
  if (k.kind === 'ssh_host' && k.observed_fp && k.observed_fp !== k.fingerprint)
    add('critical', `The server showed a different key (${k.observed_fp}) on ${dateTxt(k.observed_at)}, checked from ${siteName(k.observed_from)}. If nobody changed it on purpose, someone could be between you and the server: don’t send files until it’s explained.`);
  if (k.kind === 'ssh_host' && k.observed_error) add('warning', `Hex couldn’t check this server’s key: ${k.observed_error}`);
  const exp = k.expires_at ? new Date(k.expires_at) : null;
  if (exp) {
    const d = Math.ceil((exp - now) / DAY);
    if (d < 0) add('critical', `Expired ${days(-d)} ago (${dateTxt(exp)}). Anything still using it has stopped working or soon will.`);
    else if (d <= k.warn_days) add(d <= 14 ? 'critical' : 'warning', `Expires in ${days(d)} (${dateTxt(exp)}).`);
  }
  if (k.rotate_days) {
    const due = new Date(new Date(k.rotated_at).getTime() + k.rotate_days * DAY), d = Math.ceil((due - now) / DAY);
    if (d < 0) add('warning', `Rotation overdue by ${days(-d)}: the policy is every ${days(k.rotate_days)}, last done ${dateTxt(k.rotated_at)}.`);
    else if (d <= 30) add('info', `Due for rotation in ${days(d)} (${dateTxt(due)}).`);
  }
  const alg = String(k.algorithm || '');
  if (/^DSA|ElGamal/.test(alg)) add('critical', 'DSA keys are no longer accepted by current SSH and OpenPGP software. Replace it with Ed25519 (or RSA 3072+ where a partner requires RSA).');
  else if (/^RSA/.test(alg) && k.bits && k.bits < 2048) add('critical', `RSA ${k.bits} is too short to be safe. Replace it with Ed25519, or RSA 3072 or longer.`);
  else if (/^RSA/.test(alg) && k.bits && k.bits < 3072) add('info', `RSA ${k.bits} is accepted until 2030 (NIST). At the next rotation, move to Ed25519, or RSA 3072+ if the other side needs RSA.`);
  if (k.kind === 'pgp' && !exp) add('warning', 'This PGP key never expires. Give it an expiry (it can be extended later), so a lost or forgotten key stops working on its own.');
  if (k.kind === 'pgp' && k.extra?.revoked) add('critical', 'This PGP key has been revoked by its owner. Stop using it.');
  if (k.kind === 'x509' && k.extra?.selfSigned) add('info', 'Self-signed: fine between two systems that pin it, but partners and browsers won’t trust it on its own.');
  if (k.fingerprint) {
    const same = others.filter((o) => o.id !== k.id && !o.retired_at && o.fingerprint === k.fingerprint);
    if (same.length) add('warning', `The same key is also used for ${same.map((o) => `“${o.name}”`).join(', ')}. If one leaks, both are exposed; give each job its own key.`);
  }
  if (k.kind !== 'ssh_host' && !k.kept_in) add('info', 'Say where the private half is kept, so whoever rotates it can find it.');
  if (!k.owner_group) add('info', 'No team owns this key yet, so warnings go to DBAs only.');
  if (k.kind === 'ssh_host' && !k.check_from) add('info', 'Hex isn’t watching this server’s key. Choose where to check it from, and Hex will warn if it ever changes.');
  return out.sort((a, b) => LEVEL[b.level] - LEVEL[a.level]);
}
const worst = (checks) => checks.reduce((w, c) => (LEVEL[c.level] > LEVEL[w] ? c.level : w), 'ok');
const agentNames = {};
export const siteName = (s) => (!s ? 'nowhere' : s === 'hex' ? 'Hex' : s.startsWith('agent:') ? `the agent ${agentNames[s.slice(6)] || s.slice(6)}` : s);
async function loadAgentNames() { for (const a of await many('SELECT id, name FROM mon_agents')) agentNames[a.id] = a.name; }

/** When a key next needs doing something: the sooner of its expiry and its rotation due date. */
export function dueOf(k) {
  const exp = k.expires_at ? new Date(k.expires_at) : null;
  const rot = k.rotate_days ? new Date(new Date(k.rotated_at).getTime() + k.rotate_days * DAY) : null;
  if (!exp && !rot) return null;
  if (exp && (!rot || exp <= rot)) return { at: exp, why: 'expires' };
  return { at: rot, why: 'rotation due' };
}

/** Keep the key's line on Expiry dates in step with it. */
export async function syncExpiry(id) {
  const k = await one('SELECT * FROM mon_keys WHERE id = $1', [id]);
  const ref = `keyring:${id}`;
  const due = k && !k.retired_at ? dueOf(k) : null;
  if (!due) { await q('DELETE FROM mon_expiries WHERE key = $1', [ref]); return; }
  const detail = `${KEY_KIND[k.kind]}${k.purpose ? ` for ${k.purpose}` : ''}. ${due.why === 'expires' ? 'The key itself expires.' : `Rotation due (every ${days(k.rotate_days)}).`} Kept in the Keyring.`;
  await q(`INSERT INTO mon_expiries (key, kind, name, target_id, expires_at, source, detail, warn_days, owner_group, seen_at, sample) VALUES ($1, $2, $3, $4, $5, 'keyring', $6, $7, $8, now(), $9)
    ON CONFLICT (key) DO UPDATE SET kind = $2, name = $3, target_id = $4, expires_at = $5, detail = $6, warn_days = $7, owner_group = $8, seen_at = now(), sample = $9`,
  [ref, EXPIRY_KIND_FOR[k.kind], `${k.name}${due.why === 'rotation due' ? ' (rotation)' : ''}`.slice(0, 200), k.target_id, due.at, detail.slice(0, 400), k.warn_days, k.owner_group, k.sample]);
}

const event = (keyId, kind, detail, by = null) => q('INSERT INTO mon_key_events (key_id, kind, detail, by_user) VALUES ($1, $2, $3, $4)', [keyId, kind, String(detail).slice(0, 500), by]);

/** People to tell about a key: admins, DBAs and the owning team. */
async function peopleFor(k) {
  return (await many(`SELECT DISTINCT u.id FROM users u LEFT JOIN user_access x ON x.user_id = u.id AND x.area = 'hex' LEFT JOIN user_group_members m ON m.user_id = u.id AND m.group_id = $1
    WHERE u.status = 'active' AND (u.is_admin OR x.role = 'dba' OR m.group_id IS NOT NULL)`, [k.owner_group])).map((r) => r.id);
}

// ======================================================================= server host keys
/** Ask an SSH server for its host key, without signing in: the key exchange is stopped as soon as the key is seen. */
export async function fetchHostKey(host, port = 22, timeoutMs = 10000) {
  const { Client } = (await import('ssh2')).default;
  return new Promise((resolve) => {
    const c = new Client();
    let done = false;
    const finish = (r) => { if (done) return; done = true; try { c.end(); } catch { /* closed */ } resolve(r); };
    c.on('error', (e) => finish({ error: /verification failed/i.test(e.message) && seen ? null : e.message, key: seen }));
    let seen = null;
    c.connect({ host, port, username: 'hex-host-key-check', readyTimeout: timeoutMs, tryKeyboard: false,
      hostVerifier: (key) => { const parts = sshParts(key); seen = `${parts[0]?.toString() || 'ssh'} ${key.toString('base64')}`; setImmediate(() => finish({ key: seen })); return false; } });
    setTimeout(() => finish({ error: `No answer from ${host}:${port} within ${timeoutMs / 1000} s.` }), timeoutMs + 500);
  });
}

/** Record what a server showed (or why it couldn't be checked), and tell people the first time a different key appears. */
export async function recordObservation(k, { key, error }, site, now = new Date()) {
  if (error || !key) {
    await q('UPDATE mon_keys SET observed_error = $2, observed_at = $3, observed_from = $4, check_asked = false WHERE id = $1', [k.id, String(error || 'No key seen').slice(0, 300), now, site]);
    if (k.observed_error !== error) await event(k.id, 'check_failed', `Checked from ${siteName(site)}: ${error}`);
    return { state: 'failed' };
  }
  const r = readSsh(key);
  await q('UPDATE mon_keys SET observed_fp = $2, observed_key = $3, observed_at = $4, observed_from = $5, observed_error = NULL, check_asked = false WHERE id = $1', [k.id, r.fingerprint, r.publicKey, now, site]);
  if (r.fingerprint === k.fingerprint) {
    if (k.observed_fp && k.observed_fp !== k.fingerprint) await event(k.id, 'matched', `The server shows the recorded key again (checked from ${siteName(site)}).`);
    else if (!k.observed_fp) await event(k.id, 'matched', `First check from ${siteName(site)}: the server shows the recorded key.`);
    return { state: 'match' };
  }
  if (r.fingerprint !== k.observed_fp) {
    await event(k.id, 'mismatch', `The server showed ${r.algorithm} ${r.fingerprint}, not the recorded ${k.fingerprint} (checked from ${siteName(site)}).`);
    for (const u of await peopleFor(k)) {
      await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'alert', $2, $3, $4)",
        [u, `Server key changed: ${k.name}`.slice(0, 200), `${k.host || 'The server'} showed a different SSH key from the one in the Keyring. If nobody changed it on purpose, don’t send files until it’s explained.`.slice(0, 300), `/hex/keyring?key=${k.id}`]);
    }
  }
  return { state: 'mismatch', fingerprint: r.fingerprint };
}

/** Hourly: check server keys watched from Hex once a day, or now when someone asked. Agents check their own. */
export async function hostKeyTick(now = new Date(), fetcher = fetchHostKey) {
  const due = await many(`SELECT * FROM mon_keys WHERE kind = 'ssh_host' AND retired_at IS NULL AND NOT sample AND check_from = 'hex' AND host IS NOT NULL
    AND (check_asked OR observed_at IS NULL OR observed_at < $1::timestamptz - interval '23 hours')`, [now]);
  let n = 0;
  for (const k of due) { await recordObservation(k, await fetcher(k.host, k.port || 22), 'hex', now); n++; }
  return n;
}

// ======================================================================= what people see
function view(k, others, now) {
  const checks = checksFor(k, others, now);
  const due = dueOf(k);
  return { id: k.id, name: k.name, kind: k.kind, algorithm: k.algorithm, bits: k.bits, fingerprint: k.fingerprint, publicKey: k.public_key, subject: k.subject, issuer: k.issuer,
    purpose: k.purpose, counterparty: k.counterparty, keptIn: k.kept_in, runbook: k.runbook, targetId: k.target_id, db: k.db, pipeId: k.pipe_id, pipe: k.pipe, ownerGroup: k.owner_group, team: k.team,
    keyCreatedAt: k.key_created_at, expiresAt: k.expires_at, rotateDays: k.rotate_days, rotatedAt: k.rotated_at, warnDays: k.warn_days, due: due && { at: due.at, why: due.why, days: Math.ceil((due.at - now) / DAY) },
    host: k.host, port: k.port, checkFrom: k.check_from, checkAsked: k.check_asked, observed: k.observed_at ? { fingerprint: k.observed_fp, at: k.observed_at, from: k.observed_from, site: siteName(k.observed_from), error: k.observed_error, matches: !!k.observed_fp && k.observed_fp === k.fingerprint } : null,
    retiredAt: k.retired_at, retiredWhy: k.retired_why, replacedBy: k.replaced_by, notes: k.notes, extra: k.extra || null, createdAt: k.created_at, sample: k.sample, checks, state: k.retired_at ? 'retired' : worst(checks) };
}
const SELECT = `SELECT k.*, t.name AS db, g.name AS team, p.pipeline AS pipe FROM mon_keys k LEFT JOIN mon_targets t ON t.id = k.target_id LEFT JOIN user_groups g ON g.id = k.owner_group LEFT JOIN str_dbpipes p ON p.id = k.pipe_id`;
/** Extra facts kept only on the parsed key (not columns): read again from the public key when shown. */
async function withExtra(rows) {
  for (const k of rows) {
    if (!k.public_key) continue;
    try { if (k.kind === 'pgp') k.extra = (await readPgp(k.public_key)).extra; else if (k.kind === 'x509') k.extra = readCert(k.public_key).extra; } catch { /* shown without */ }
  }
  return rows;
}
export async function keysFor(req, now = new Date()) {
  await loadAgentNames();
  const scope = req ? await scopeFor(req) : null;
  const rows = await withExtra((await many(`${SELECT} ORDER BY k.retired_at NULLS FIRST, k.name`)).filter((k) => !k.target_id || inScope(scope, k.target_id)));
  return rows.map((k) => view(k, rows, now));
}

/** Live keys by the pipeline they protect, for the estate map and the Keyring's map. */
export async function keysByPipe(now = new Date()) {
  const all = await keysFor(null, now);
  const out = {};
  for (const k of all) if (k.pipeId && !k.retiredAt) (out[k.pipeId] ||= []).push({ id: k.id, name: k.name, kind: k.kind, algorithm: k.algorithm, state: k.state, due: k.due, counterparty: k.counterparty, top: k.checks[0]?.text || null });
  return out;
}

/** The pipelines as a map: each one's two ends, how it runs, its status, and the keys on it. */
export async function keyMap(now = new Date()) {
  const { ends } = await import('../modules/strata/estate.js');
  const { toneOf } = await import('../modules/generated/factory.js');
  const pipes = await many('SELECT id, pipeline, how, schedule, last_run, lag, status FROM str_dbpipes ORDER BY id').catch(() => []);
  const byPipe = await keysByPipe(now);
  const links = pipes.map((p) => { const e = ends(p.pipeline); return e && { id: p.id, name: p.pipeline, from: e.from, to: e.to, both: e.both, how: p.how, schedule: p.schedule, lastRun: p.last_run, status: p.status, tone: toneOf(p.status), keys: byPipe[p.id] || [] }; }).filter(Boolean);
  return { links, unlinked: (await keysFor(null, now)).filter((k) => !k.retiredAt && !k.pipeId).map((k) => ({ id: k.id, name: k.name, kind: k.kind, state: k.state })) };
}

// ======================================================================= routes
const meta = {
  name: z.string().trim().min(1).max(200), purpose: z.string().trim().max(300).default(''), counterparty: z.string().trim().max(120).default(''), keptIn: z.string().trim().max(300).default(''),
  runbook: z.string().trim().max(1000).default(''), notes: z.string().trim().max(1000).default(''), targetId: z.coerce.number().int().nullable().optional(), pipeId: z.coerce.number().int().nullable().optional(), ownerGroup: z.string().uuid().nullable().optional(),
  expiresAt: z.coerce.date().nullable().optional(), keyCreatedAt: z.coerce.date().nullable().optional(), rotateDays: z.coerce.number().int().min(30).max(3650).nullable().optional(),
  rotatedAt: z.coerce.date().nullable().optional(), warnDays: z.coerce.number().int().min(1).max(365).default(30),
  host: z.string().trim().max(200).nullable().optional(), port: z.coerce.number().int().min(1).max(65535).nullable().optional(), checkFrom: z.string().max(40).nullable().optional(),
};
const addBody = z.object({ kind: z.enum(Object.keys(KEY_KIND)), text: z.string().max(20000).optional(), fingerprint: z.string().trim().regex(/^[0-9a-f]{16}$/i, 'A secret’s fingerprint is 16 hex characters from the generator.').nullable().optional(), algorithm: z.string().max(60).optional(), ...meta });

async function checkSite(checkFrom) {
  if (!checkFrom || checkFrom === 'hex') return checkFrom || null;
  const m = /^agent:(\d+)$/.exec(checkFrom);
  if (!m || !(await one('SELECT 1 FROM mon_agents WHERE id = $1', [Number(m[1])]))) throw badRequest('Check server keys from Hex or from one of your agents.');
  return checkFrom;
}
async function pipeOk(id) {
  if (!id) return null;
  if (!(await one('SELECT 1 FROM str_dbpipes WHERE id = $1', [id]))) throw badRequest('There’s no pipeline with that number.');
  return id;
}
async function material(b) {
  if (b.kind === 'api_secret') {
    if (b.text && b.text.trim()) throw badRequest('Don’t paste the secret itself: Hex records where it’s kept and when it was made, never the value.');
    return { algorithm: b.algorithm || 'Random secret', bits: null, fingerprint: b.fingerprint ? b.fingerprint.toLowerCase() : null, subject: '', issuer: '', publicKey: null, created: null, expires: null };
  }
  if (!b.text || !b.text.trim()) throw badRequest(`Paste the ${KEY_KIND[b.kind].toLowerCase()}’s public half.`);
  return readPublic(b.kind, b.text);
}

export default async function keyringRoutes(app, { member, analyst, dba }) {
  const getKey = async (req) => {
    const k = await one('SELECT * FROM mon_keys WHERE id = $1', [Number(req.params.id) || 0]);
    if (!k) throw notFound('There’s no key with that number in the Keyring.');
    if (k.target_id && !inScope(await scopeFor(req), k.target_id)) throw notFound('There’s no key with that number in the Keyring.');
    return k;
  };

  app.get('/api/keyring', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const items = await keysFor(req);
    const live = items.filter((k) => !k.retiredAt);
    return { kinds: KEY_KIND, role: req.hexRole, items,
      pipes: await many('SELECT id, pipeline AS name FROM str_dbpipes ORDER BY pipeline').catch(() => []),
      groups: await many('SELECT id, name FROM user_groups ORDER BY name'),
      targets: (await many('SELECT id, name FROM mon_targets ORDER BY name')).filter((t) => inScope(scope, t.id)),
      sites: [{ id: 'hex', name: 'Hex' }, ...(await many('SELECT id, name FROM mon_agents WHERE enabled ORDER BY name')).map((a) => ({ id: `agent:${a.id}`, name: `Agent: ${a.name}` }))],
      summary: { live: live.length, attention: live.filter((k) => k.state === 'critical' || k.state === 'warning').length, critical: live.filter((k) => k.state === 'critical').length,
        due30: live.filter((k) => k.due && k.due.days <= 30).length, watched: live.filter((k) => k.kind === 'ssh_host' && k.checkFrom).length,
        changed: live.filter((k) => k.observed && k.observed.fingerprint && !k.observed.matches).length, retired: items.length - live.length } };
  });
  app.get('/api/keyring/map', { preHandler: member }, async () => keyMap());
  app.get('/api/keyring/:id/events', { preHandler: member }, async (req) => {
    const k = await getKey(req);
    return many('SELECT e.at, e.kind, e.detail, u.name AS by FROM mon_key_events e LEFT JOIN users u ON u.id = e.by_user WHERE e.key_id = $1 ORDER BY e.at DESC, e.id DESC LIMIT 100', [k.id]);
  });

  // read a pasted public key without storing it, so the form can show what it is
  app.post('/api/keyring/read', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ kind: z.enum(Object.keys(KEY_KIND)), text: z.string().max(20000) }), req.body);
    const r = await readPublic(b.kind, b.text);
    const others = (await many("SELECT id, name, fingerprint, retired_at FROM mon_keys WHERE retired_at IS NULL AND fingerprint = $1", [r.fingerprint]));
    return { ...r, publicKey: undefined, alreadyIn: others.map((o) => ({ id: o.id, name: o.name })) };
  });

  app.post('/api/keyring', { preHandler: analyst }, async (req) => {
    const b = parse(addBody, req.body);
    if (b.targetId && !inScope(await scopeFor(req), b.targetId)) throw notFound('There’s no monitored database with that number.');
    const r = await material(b);
    const checkFrom = b.kind === 'ssh_host' ? await checkSite(b.checkFrom) : null;
    const host = b.kind === 'ssh_host' ? (b.host || r.host || null) : null;
    if (checkFrom && !host) throw badRequest('Give the server’s address so Hex knows where to check its key.');
    const k = await one(`INSERT INTO mon_keys (name, kind, algorithm, bits, fingerprint, public_key, subject, issuer, purpose, counterparty, kept_in, runbook, notes, target_id, owner_group,
        key_created_at, expires_at, rotate_days, rotated_at, warn_days, host, port, check_from, check_asked, created_by, pipe_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, coalesce($19, now()), $20, $21, $22, $23, $24, $25, $26) RETURNING id`,
    [b.name, b.kind, r.algorithm, r.bits, r.fingerprint, r.publicKey, r.subject || '', r.issuer || '', b.purpose, b.counterparty, b.keptIn, b.runbook, b.notes, b.targetId || null, b.ownerGroup || null,
      b.keyCreatedAt || r.created || null, r.expires || b.expiresAt || null, b.rotateDays || null, b.rotatedAt || b.keyCreatedAt || r.created || null, b.warnDays, host, host ? (b.port || 22) : null, checkFrom, !!checkFrom, req.user.id, await pipeOk(b.pipeId)]);
    await event(k.id, 'added', `${KEY_KIND[b.kind]} added: ${r.algorithm}${r.bits ? ` ${r.bits}` : ''}${r.fingerprint ? `, ${r.fingerprint}` : ''}`, req.user.id);
    await syncExpiry(k.id);
    await logActivity(req, 'Hex', 'Added a key to the Keyring', `${b.name}${r.fingerprint ? ` (${r.fingerprint})` : ''}`);
    return { id: k.id };
  });

  // the details around a key; the key itself changes only by rotating it
  app.put('/api/keyring/:id', { preHandler: analyst }, async (req) => {
    const k = await getKey(req);
    if (k.retired_at) throw badRequest('This key is retired. Change its replacement instead.');
    const b = parse(z.object(meta), req.body);
    if (b.targetId && !inScope(await scopeFor(req), b.targetId)) throw notFound('There’s no monitored database with that number.');
    const checkFrom = k.kind === 'ssh_host' ? await checkSite(b.checkFrom) : null;
    const host = k.kind === 'ssh_host' ? (b.host || null) : null;
    if (checkFrom && !host) throw badRequest('Give the server’s address so Hex knows where to check its key.');
    // PGP keys and certificates carry their own dates; only the others take one by hand
    const expires = k.kind === 'pgp' || k.kind === 'x509' ? k.expires_at : (b.expiresAt ?? null);
    await q(`UPDATE mon_keys SET name = $2, purpose = $3, counterparty = $4, kept_in = $5, runbook = $6, notes = $7, target_id = $8, owner_group = $9, expires_at = $10, rotate_days = $11,
      rotated_at = coalesce($12, rotated_at), warn_days = $13, host = $14, port = $15, check_from = $16, check_asked = check_asked OR ($16 IS NOT NULL AND $16 IS DISTINCT FROM $17), pipe_id = $18 WHERE id = $1`,
    [k.id, b.name, b.purpose, b.counterparty, b.keptIn, b.runbook, b.notes, b.targetId || null, b.ownerGroup || null, expires, b.rotateDays || null, b.rotatedAt || null, b.warnDays,
      host, host ? (b.port || 22) : null, checkFrom, k.check_from, await pipeOk(b.pipeId)]);
    await event(k.id, 'changed', 'Details changed', req.user.id);
    await syncExpiry(k.id);
    return { ok: true };
  });

  // a new key takes over: the details carry across, the old one is retired and points to the new
  app.post('/api/keyring/:id/rotate', { preHandler: analyst }, async (req) => {
    const k = await getKey(req);
    if (k.retired_at) throw badRequest('This key is already retired.');
    const b = parse(z.object({ text: z.string().max(20000).optional(), fingerprint: addBody.shape.fingerprint, note: z.string().trim().max(300).default(''), expiresAt: z.coerce.date().nullable().optional() }), req.body);
    const r = await material({ kind: k.kind, text: b.text, fingerprint: b.fingerprint, algorithm: k.kind === 'api_secret' ? k.algorithm : undefined });
    if (r.fingerprint && r.fingerprint === k.fingerprint) throw badRequest('That’s the same key. Rotating means a new key pair (or a new secret).');
    const n = await one(`INSERT INTO mon_keys (name, kind, algorithm, bits, fingerprint, public_key, subject, issuer, purpose, counterparty, kept_in, runbook, notes, target_id, owner_group,
        key_created_at, expires_at, rotate_days, rotated_at, warn_days, host, port, check_from, check_asked, created_by, pipe_id)
      SELECT name, kind, $2, $3, $4, $5, $6, $7, purpose, counterparty, kept_in, runbook, notes, target_id, owner_group, coalesce($8, now()), $9, rotate_days, now(), warn_days, host, port, check_from, check_from IS NOT NULL, $10, pipe_id
      FROM mon_keys WHERE id = $1 RETURNING id`,
    [k.id, r.algorithm, r.bits, r.fingerprint, r.publicKey, r.subject || '', r.issuer || '', r.created || null, r.expires || b.expiresAt || null, req.user.id]);
    await q("UPDATE mon_keys SET retired_at = now(), retired_why = $2, replaced_by = $3 WHERE id = $1", [k.id, `Rotated${b.note ? `: ${b.note}` : ''}`, n.id]);
    await event(k.id, 'rotated', `Replaced by a new key${r.fingerprint ? ` (${r.fingerprint})` : ''}${b.note ? `. ${b.note}` : ''}`, req.user.id);
    await event(n.id, 'added', `Took over from the previous key${k.fingerprint ? ` (${k.fingerprint})` : ''}${b.note ? `. ${b.note}` : ''}`, req.user.id);
    await syncExpiry(k.id); await syncExpiry(n.id);
    await logActivity(req, 'Hex', 'Rotated a key', `${k.name}${r.fingerprint ? `: now ${r.fingerprint}` : ''}`);
    return { id: n.id };
  });

  app.post('/api/keyring/:id/retire', { preHandler: analyst }, async (req) => {
    const k = await getKey(req);
    if (k.retired_at) throw badRequest('This key is already retired.');
    const b = parse(z.object({ why: z.string().trim().min(3, 'Say why it’s being retired.').max(300) }), req.body);
    await q('UPDATE mon_keys SET retired_at = now(), retired_why = $2 WHERE id = $1', [k.id, b.why]);
    await event(k.id, 'retired', b.why, req.user.id);
    await syncExpiry(k.id);
    await logActivity(req, 'Hex', 'Retired a key', `${k.name}: ${b.why}`);
    return { ok: true };
  });

  // check a server's key now: from Hex straight away, or on the agent's next round
  app.post('/api/keyring/:id/check', { preHandler: dba }, async (req) => {
    const k = await getKey(req);
    if (k.kind !== 'ssh_host' || !k.check_from || !k.host) throw badRequest('Only server keys with an address and a place to check from can be checked.');
    if (k.check_from === 'hex') return recordObservation(k, await fetchHostKey(k.host, k.port || 22), 'hex');
    await q('UPDATE mon_keys SET check_asked = true WHERE id = $1', [k.id]);
    return { state: 'asked' };
  });

  // the server's key really did change (a planned rebuild): the key it now shows becomes the recorded one, by rotation
  app.post('/api/keyring/:id/accept', { preHandler: dba }, async (req) => {
    const k = await getKey(req);
    if (k.kind !== 'ssh_host' || !k.observed_key || k.observed_fp === k.fingerprint) throw badRequest('There’s no different server key to accept.');
    const b = parse(z.object({ why: z.string().trim().min(10, 'Say who changed the server’s key and how you confirmed it (10 characters or more).').max(300) }), req.body);
    const r = readSsh(k.observed_key);
    const n = await one(`INSERT INTO mon_keys (name, kind, algorithm, bits, fingerprint, public_key, subject, purpose, counterparty, kept_in, runbook, notes, target_id, owner_group, key_created_at, rotate_days, rotated_at, warn_days,
        host, port, check_from, observed_fp, observed_key, observed_at, observed_from, created_by, pipe_id)
      SELECT name, kind, $2, $3, $4, $5, subject, purpose, counterparty, kept_in, runbook, notes, target_id, owner_group, now(), rotate_days, now(), warn_days, host, port, check_from, observed_fp, observed_key, observed_at, observed_from, $6, pipe_id
      FROM mon_keys WHERE id = $1 RETURNING id`, [k.id, r.algorithm, r.bits, r.fingerprint, r.publicKey, req.user.id]);
    await q("UPDATE mon_keys SET retired_at = now(), retired_why = $2, replaced_by = $3 WHERE id = $1", [k.id, `The server’s key changed: ${b.why}`, n.id]);
    await event(k.id, 'accepted', `${req.user.name} accepted the server’s new key ${r.fingerprint}: ${b.why}`, req.user.id);
    await event(n.id, 'added', `Accepted as the server’s key: ${b.why}`, req.user.id);
    await syncExpiry(k.id); await syncExpiry(n.id);
    await logActivity(req, 'Hex', 'Accepted a changed server key', `${k.name}: ${k.fingerprint} → ${r.fingerprint}`);
    return { id: n.id };
  });
}

// ======================================================================= agents
/** For an agent: the server keys it should look at now. */
export async function hostKeysForAgent(agentId, now = new Date()) {
  return (await many(`SELECT id, host, port FROM mon_keys WHERE kind = 'ssh_host' AND retired_at IS NULL AND check_from = $1 AND host IS NOT NULL
    AND (check_asked OR observed_at IS NULL OR observed_at < $2::timestamptz - interval '23 hours')`, [`agent:${agentId}`, now])).map((k) => ({ id: k.id, host: k.host, port: k.port || 22 }));
}
export async function agentObserved(agentId, id, body) {
  const k = await one("SELECT * FROM mon_keys WHERE id = $1 AND check_from = $2 AND retired_at IS NULL", [id, `agent:${agentId}`]);
  await loadAgentNames();
  if (!k) throw forbidden('That server key isn’t assigned to this agent.');
  if (body.key && looksPrivate(body.key)) throw badRequest('Send the server’s public key only.');
  return recordObservation(k, body, `agent:${agentId}`);
}
