import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { q, one, tx } from '../db.js';
import { config } from '../config.js';
import { parse, unauthorized, badRequest } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';

const COOKIE = 'axis_session';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const hashPassword = (p) => bcrypt.hash(p, 12);
export const newToken = () => crypto.randomBytes(32).toString('base64url');

/** Password rules: at least 12 characters, not all one kind of character. */
export function checkPassword(p) {
  if (typeof p !== 'string' || p.length < 12) return 'Use at least 12 characters.';
  if (/^[a-z]+$/i.test(p) || /^\d+$/.test(p)) return 'Mix letters with numbers or symbols.';
  return null;
}

export async function createSession(reply, user, req, method = 'password') {
  const token = newToken();
  const expires = new Date(Date.now() + config.sessionHours * 3600e3);
  await q('INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent, method) VALUES ($1, $2, $3, $4, $5, $6)',
    [sha(token), user.id, expires, req.ip, String(req.headers['user-agent'] || '').slice(0, 300), method]);
  await q('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires });
}

/** onRequest hook: attach req.user from the session cookie; slide the session forward when half used. */
export async function loadSession(req, reply) {
  const token = req.cookies?.[COOKIE];
  req.user = null;
  if (!token) return;
  const row = await one(`SELECT u.id, u.email, u.name, u.title, u.plant, u.is_admin, u.status, s.method AS signed_in_with, s.expires_at
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`, [sha(token)]);
  if (!row || row.status === 'suspended') return;
  req.user = row;
  const left = new Date(row.expires_at).getTime() - Date.now();
  if (left < (config.sessionHours * 3600e3) / 2) {
    const expires = new Date(Date.now() + config.sessionHours * 3600e3);
    await q('UPDATE sessions SET expires_at = $2 WHERE token_hash = $1', [sha(token), expires]);
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, expires });
  }
}

/** preHandler for every /api route except sign-in: must be signed in. */
export async function requireUser(req) {
  if (!req.user) throw unauthorized();
}

/** Blocks cross-site form posts: changes must come from Strata's own pages, which send this header. */
export async function csrfGuard(req) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  if (req.headers['x-axis-csrf'] !== '1') throw badRequest('Missing request header. Reload the page and try again.');
}

/** Create a one-time link to set a password; returns the URL to send. */
export async function issuePasswordLink(userId, purpose, client) {
  const token = newToken();
  await (client ? client.q : q)('INSERT INTO password_tokens (token_hash, user_id, purpose, expires_at) VALUES ($1, $2, $3, $4)',
    [sha(token), userId, purpose, new Date(Date.now() + (purpose === 'invite' ? 7 : 1) * 86400e3)]);
  return `${config.publicUrl}/set-password?token=${token}`;
}

export default async function authRoutes(app) {
  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(500) }), req.body);
    const user = await one('SELECT * FROM users WHERE lower(email) = lower($1)', [body.email]);
    const ok = user && user.password_hash && user.status !== 'suspended' && (await bcrypt.compare(body.password, user.password_hash));
    if (ok && !config.microsoft.passwordSignIn && !user.is_admin) throw unauthorized('Use “Sign in with Microsoft”. Passwords are only kept for emergency admin access.');
    if (!ok) {
      await logActivity({ ...req, user: user ? { id: user.id } : null }, 'Platform', 'Sign-in failed', body.email);
      throw unauthorized('That email and password don’t match.');
    }
    await createSession(reply, user, req);
    await logActivity({ ...req, user }, 'Platform', 'Signed in');
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[COOKIE];
    if (token) await q('DELETE FROM sessions WHERE token_hash = $1', [sha(token)]);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  // Set a password from an invite or reset link
  app.post('/api/auth/set-password', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = parse(z.object({ token: z.string().min(20), password: z.string() }), req.body);
    const problem = checkPassword(body.password);
    if (problem) throw badRequest(problem);
    const user = await tx(async (c) => {
      const t = await c.one('SELECT * FROM password_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() FOR UPDATE', [sha(body.token)]);
      if (!t) throw badRequest('This link has expired or was already used. Ask an admin for a new one.');
      await c.q('UPDATE password_tokens SET used_at = now() WHERE token_hash = $1', [t.token_hash]);
      await c.q("UPDATE users SET password_hash = $2, status = 'active' WHERE id = $1", [t.user_id, await hashPassword(body.password)]);
      await c.q('DELETE FROM sessions WHERE user_id = $1', [t.user_id]);
      return c.one('SELECT * FROM users WHERE id = $1', [t.user_id]);
    });
    await createSession(reply, user, req);
    await logActivity({ ...req, user }, 'Platform', 'Password set');
    return { ok: true };
  });

  app.post('/api/auth/change-password', { preHandler: requireUser }, async (req) => {
    const body = parse(z.object({ current: z.string(), password: z.string() }), req.body);
    const u = await one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!u.password_hash || !(await bcrypt.compare(body.current, u.password_hash))) throw badRequest('Your current password isn’t right.');
    const problem = checkPassword(body.password);
    if (problem) throw badRequest(problem);
    await q('UPDATE users SET password_hash = $2 WHERE id = $1', [req.user.id, await hashPassword(body.password)]);
    await logActivity(req, 'Platform', 'Password changed');
    return { ok: true };
  });
}
