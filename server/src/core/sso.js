// Sign in with Microsoft (Entra ID) using OpenID Connect: authorization code flow with PKCE,
// ID token checked against Microsoft's published keys, people matched by Entra object id or email,
// and (optionally) Entra groups mapped to Strata areas and roles.
import crypto from 'node:crypto';
import { z } from 'zod';
import { q, one, many, tx } from '../db.js';
import { requireAdmin } from '../lib/access.js';
import { config } from '../config.js';
import { badRequest, unauthorized, forbidden, parse } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { createSession } from './auth.js';
import { moduleById } from '../modules/registry.js';

const ms = () => config.microsoft;
export const ssoEnabled = () => !!(ms().clientId && ms().clientSecret && (ms().tenantId || ms().authority));
const authority = () => ms().authority || `https://login.microsoftonline.com/${ms().tenantId}/v2.0`;
const redirectUri = () => `${config.publicUrl}/api/auth/microsoft/callback`;
const b64url = (buf) => Buffer.from(buf).toString('base64url');

let discovery = null, discoveryAt = 0, jwks = null, jwksAt = 0;
async function getDiscovery() {
  if (discovery && Date.now() - discoveryAt < 3600e3) return discovery;
  const r = await fetch(`${authority()}/.well-known/openid-configuration`);
  if (!r.ok) throw new Error(`Microsoft sign-in isn’t reachable (${r.status}).`);
  discovery = await r.json(); discoveryAt = Date.now();
  return discovery;
}
async function getKey(kid) {
  const d = await getDiscovery();
  if (!jwks || Date.now() - jwksAt > 3600e3 || !jwks.keys.some((k) => k.kid === kid)) {
    const r = await fetch(d.jwks_uri);
    if (!r.ok) throw new Error('Couldn’t load Microsoft’s signing keys.');
    jwks = await r.json(); jwksAt = Date.now();
  }
  const jwk = jwks.keys.find((k) => k.kid === kid);
  if (!jwk) throw new Error('The sign-in token was signed with an unknown key.');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

/** Check an ID token's signature and claims; returns its claims. */
export async function verifyIdToken(idToken, nonce) {
  const [h, p, s] = String(idToken).split('.');
  if (!s) throw new Error('Malformed sign-in token.');
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  if (header.alg !== 'RS256') throw new Error('Unexpected token algorithm.');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), await getKey(header.kid), Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('The sign-in token’s signature is wrong.');
  const c = JSON.parse(Buffer.from(p, 'base64url').toString());
  const d = await getDiscovery(), now = Math.floor(Date.now() / 1000);
  const issuer = d.issuer.replace('{tenantid}', c.tid || '');
  if (c.iss !== issuer) throw new Error('The sign-in token came from another issuer.');
  if (c.aud !== ms().clientId) throw new Error('The sign-in token is for another app.');
  if (ms().tenantId && c.tid && c.tid !== ms().tenantId) throw new Error('That account belongs to another organization.');
  if (c.exp && c.exp < now - 60) throw new Error('The sign-in token has expired.');
  if (c.nbf && c.nbf > now + 60) throw new Error('The sign-in token isn’t valid yet.');
  if (c.nonce !== nonce) throw new Error('The sign-in didn’t match this browser. Try again.');
  return c;
}

/** Apply MS_GROUP_MAP: groups in the token decide admin rights and, for mapped areas, roles. */
async function applyGroups(c, userId, groups) {
  const map = ms().groupMap;
  if (!Object.keys(map).length || !Array.isArray(groups)) return;
  const want = {}, mappedAreas = new Set();
  let admin = false;
  for (const [gid, target] of Object.entries(map)) {
    const [area, role = 'member'] = String(target).split(':');
    if (area === 'admin') { if (groups.includes(gid)) admin = true; continue; }
    if (!moduleById(area)) continue;
    mappedAreas.add(area);
    if (groups.includes(gid)) {
      const roles = (moduleById(area).roles || [{ id: 'member' }]).map((r) => r.id);
      const rank = (r) => roles.indexOf(r);
      if (!want[area] || rank(role) > rank(want[area])) want[area] = role;
    }
  }
  if (Object.values(map).includes('admin')) await c.q('UPDATE users SET is_admin = $2 WHERE id = $1', [userId, admin]);
  for (const area of mappedAreas) {
    if (want[area]) await c.q(`INSERT INTO user_access (user_id, area, role) VALUES ($1, $2, $3) ON CONFLICT (user_id, area) DO UPDATE SET role = $3, granted_at = now()`, [userId, area, want[area]]);
    else await c.q('DELETE FROM user_access WHERE user_id = $1 AND area = $2', [userId, area]);
  }
}

/**
 * Strata groups linked to an Entra security group (user_groups.entra_group_id) follow it: each Microsoft sign-in adds the
 * person to, or removes them from, every linked group to match the token's groups claim. With no groups claim at all
 * (the app registration isn't sending groups), linked groups are left as they are.
 */
export async function syncEntraGroups(c, userId, groups) {
  if (!Array.isArray(groups)) return { added: 0, removed: 0 };
  const have = new Set(groups.map((g) => String(g).toLowerCase()));
  const linked = await c.many('SELECT id, lower(entra_group_id) AS gid FROM user_groups WHERE entra_group_id IS NOT NULL');
  let added = 0, removed = 0;
  for (const g of linked) {
    if (have.has(g.gid)) added += (await c.q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [g.id, userId])).rowCount;
    else removed += (await c.q('DELETE FROM user_group_members WHERE group_id = $1 AND user_id = $2', [g.id, userId])).rowCount;
  }
  return { added, removed };
}

/** Admin › Microsoft sign-in: status, and linking Strata groups to Entra groups. */
export async function ssoAdminRoutes(app) {
  app.get('/api/admin/microsoft', { preHandler: requireAdmin }, async () => ({
    enabled: ssoEnabled(), redirectUri: redirectUri(), tenantId: ms().tenantId || '', autoCreate: !!ms().autoCreate, passwordSignIn: ms().passwordSignIn,
    groupMap: Object.keys(ms().groupMap || {}).length, linkedUsers: (await one('SELECT count(*)::int AS n FROM users WHERE entra_oid IS NOT NULL')).n,
    groups: await many(`SELECT g.id, g.name, g.entra_group_id, (SELECT count(*)::int FROM user_group_members m WHERE m.group_id = g.id) AS members FROM user_groups g ORDER BY g.name`),
  }));
  app.put('/api/admin/groups/:id/entra', { preHandler: requireAdmin }, async (req) => {
    const b = parse(z.object({ entra_group_id: z.string().trim().regex(/^[0-9a-fA-F-]{36}$/, 'Paste the group’s Object ID from Entra (a GUID).').nullable() }), req.body);
    const g = await one('UPDATE user_groups SET entra_group_id = $2 WHERE id = $1 RETURNING id, name, entra_group_id', [req.params.id, b.entra_group_id ? b.entra_group_id.toLowerCase() : null]).catch((e) => {
      if (e.code === '23505') throw badRequest('That Entra group is already linked to another Strata group.'); throw e; });
    if (!g) throw badRequest('That group doesn’t exist.');
    await logActivity(req, 'Admin', g.entra_group_id ? 'Linked group to Entra' : 'Unlinked group from Entra', g.name, { entra_group_id: g.entra_group_id });
    return g;
  });
}

export default async function ssoRoutes(app) {
  app.get('/api/auth/config', async () => ({ microsoft: ssoEnabled(), passwordSignIn: ms().passwordSignIn }));

  app.get('/api/auth/microsoft/start', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (!ssoEnabled()) throw badRequest('Microsoft sign-in isn’t set up.');
    const d = await getDiscovery();
    const state = b64url(crypto.randomBytes(24)), nonce = b64url(crypto.randomBytes(24)), verifier = b64url(crypto.randomBytes(48));
    const ret = String(req.query.return || '/');
    await q('DELETE FROM sso_states WHERE expires_at < now()');
    await q('INSERT INTO sso_states (state, code_verifier, nonce, return_to, expires_at) VALUES ($1, $2, $3, $4, now() + interval \'10 minutes\')', [state, verifier, nonce, ret.startsWith('/') && !ret.startsWith('//') ? ret : '/']);
    const u = new URL(d.authorization_endpoint);
    Object.entries({ client_id: ms().clientId, response_type: 'code', redirect_uri: redirectUri(), response_mode: 'query', scope: 'openid profile email', state, nonce,
      code_challenge: b64url(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256', prompt: 'select_account' }).forEach(([k, v]) => u.searchParams.set(k, v));
    return reply.redirect(u.toString());
  });

  app.get('/api/auth/microsoft/callback', async (req, reply) => {
    const fail = (m) => reply.redirect('/login?error=' + encodeURIComponent(m));
    try {
      if (req.query.error) return fail(req.query.error_description || 'Microsoft sign-in was cancelled.');
      const st = await one('DELETE FROM sso_states WHERE state = $1 AND expires_at > now() RETURNING *', [String(req.query.state || '')]);
      if (!st) return fail('That sign-in link expired. Try again.');
      const d = await getDiscovery();
      const tr = await fetch(d.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: ms().clientId, client_secret: ms().clientSecret, grant_type: 'authorization_code', code: String(req.query.code || ''), redirect_uri: redirectUri(), code_verifier: st.code_verifier }) });
      const tok = await tr.json();
      if (!tr.ok || !tok.id_token) return fail(tok.error_description || 'Microsoft didn’t confirm the sign-in.');
      const c = await verifyIdToken(tok.id_token, st.nonce);
      const email = String(c.email || c.preferred_username || '').toLowerCase();
      if (!email || !c.oid) return fail('Microsoft didn’t share an email address for this account.');
      if (ms().allowedDomains.length && !ms().allowedDomains.includes(email.split('@')[1])) return fail('Accounts from that domain can’t sign in to Strata.');
      const user = await tx(async (cl) => {
        let u = await cl.one('SELECT * FROM users WHERE entra_oid = $1', [c.oid]) || await cl.one('SELECT * FROM users WHERE lower(email) = $1', [email]);
        if (!u) {
          if (!ms().autoCreate) throw forbidden('You don’t have an Strata account yet. Ask an admin to invite you.');
          u = await cl.one(`INSERT INTO users (email, name, status, entra_oid, auth_source) VALUES ($1, $2, 'active', $3, 'microsoft') RETURNING *`, [email, c.name || email, c.oid]);
        } else {
          if (u.status === 'suspended') throw forbidden('Your Strata account is suspended.');
          u = await cl.one(`UPDATE users SET entra_oid = $2, auth_source = 'microsoft', status = CASE WHEN status IN ('invited', 'needs_reset') THEN 'active' ELSE status END, name = CASE WHEN name = email THEN $3 ELSE name END WHERE id = $1 RETURNING *`, [u.id, c.oid, c.name || u.name]);
        }
        await applyGroups(cl, u.id, c.groups);
        await syncEntraGroups(cl, u.id, c.groups);
        return u;
      });
      await createSession(reply, user, req, 'microsoft');
      await logActivity({ ...req, user }, 'Platform', 'Signed in with Microsoft');
      return reply.redirect(st.return_to || '/');
    } catch (e) {
      req.log.warn({ err: e }, 'microsoft sign-in failed');
      return fail(e.status === 403 ? e.message : 'Microsoft sign-in didn’t work: ' + e.message);
    }
  });
}
export { unauthorized };
