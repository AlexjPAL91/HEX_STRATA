// Dex in Slack and Microsoft Teams. Outside Hex's sign-in: each request is checked by its platform's signature instead.
//  - Slack: a slash command (/dex <question>) pointed at /api/chat/slack, signed with SLACK_SIGNING_SECRET.
//  - Teams: an outgoing webhook (@Dex <question>) pointed at /api/chat/teams, signed with TEAMS_WEBHOOK_SECRET.
// A person links their chat account once: Configure › Dex in Teams and Slack gives a code; they send "link CODE" to Dex.
// Dex then answers as that person, from what their Hex role lets them see. Unlinked people are told how to link.
import crypto from 'node:crypto';
import { one, q } from '../db.js';
import { builtin, claude, dexMode } from './brain.js';
import { accessFor } from '../lib/access.js';

const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/** Slack: v0=HMAC-SHA256(secret, "v0:{timestamp}:{raw body}"), and the timestamp within 5 minutes. */
export function slackValid(raw, headers, secret = process.env.SLACK_SIGNING_SECRET, now = Date.now()) {
  if (!secret) return false;
  const ts = Number(headers['x-slack-request-timestamp']);
  if (!ts || Math.abs(now / 1000 - ts) > 300) return false;
  const sig = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${raw}`).digest('hex');
  return safeEqual(sig, headers['x-slack-signature'] || '');
}
/** Teams outgoing webhook: "HMAC " + base64(HMAC-SHA256(base64-decoded secret, raw body)). */
export function teamsValid(raw, headers, secret = process.env.TEAMS_WEBHOOK_SECRET) {
  if (!secret) return false;
  const sig = 'HMAC ' + crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(raw, 'utf8').digest('base64');
  return safeEqual(sig, headers.authorization || '');
}

/** "link CODE" ties the chat account to the Hex person who made the code; anything else is a question for Dex. */
async function answer(app, platform, externalId, text) {
  text = String(text || '').replace(/<at>[^<]*<\/at>/g, '').replace(/&nbsp;/g, ' ').trim();
  const m = text.match(/^link\s+([A-F0-9]{8})$/i);
  if (m) {
    const c = await one('DELETE FROM dex_link_codes WHERE code = $1 AND expires_at > now() RETURNING user_id', [m[1].toUpperCase()]);
    if (!c) return 'That code isn’t valid or has expired. Make a new one in Hex › Configure › Dex in Teams and Slack.';
    await q('INSERT INTO dex_chat_links (platform, external_id, user_id) VALUES ($1, $2, $3) ON CONFLICT (platform, external_id) DO UPDATE SET user_id = $3, linked_at = now()', [platform, externalId, c.user_id]);
    const u = await one('SELECT name FROM users WHERE id = $1', [c.user_id]);
    return `Linked to ${u.name} in Hex. Ask me anything about your databases, for example “how is everything?”.`;
  }
  const link = await one(`SELECT u.* FROM dex_chat_links l JOIN users u ON u.id = l.user_id WHERE l.platform = $1 AND l.external_id = $2 AND u.status = 'active'`, [platform, externalId]);
  if (!link) return 'I don’t know who you are in Hex yet. In Hex, open Configure › Dex in Teams and Slack, make a code, then send me “link CODE”.';
  const role = link.is_admin ? 'dba' : (await accessFor(link)).hex;
  if (!role) return 'You don’t have access to Hex.';
  if (!text) return 'Ask me about your databases, for example “what’s wrong right now?”.';
  const { asUser } = await import('../monitor/automate.js');
  const off = await (await import('../core/features.js')).toolsOffFor(link);
  const ans = await asUser(app, link.id, async (get) => {
    if (dexMode() === 'claude') { try { return await claude(get, [], text, { page: platform === 'slack' ? 'Slack' : 'Microsoft Teams', off }, { ...link, hexRole: role }); } catch { /* fall through */ } }
    return builtin(get, text, { off });
  });
  const base = (await import('../config.js')).config.publicUrl;
  return { text: ans.text, links: (ans.links || []).map((l) => ({ label: l.label, url: base + l.to })) };
}
// Slack and Teams each mark up text their own way
const toSlack = (a) => (typeof a === 'string' ? a : `${a.text.replace(/\*\*([^*]+)\*\*/g, '*$1*').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<$2|$1>')}${a.links.length ? `\n${a.links.map((l) => `<${l.url}|${l.label}>`).join(' · ')}` : ''}`);
const toTeams = (a) => (typeof a === 'string' ? a : `${a.text.replace(/\n- /g, '\n\n- ')}${a.links.length ? `\n\n${a.links.map((l) => `[${l.label}](${l.url})`).join(' · ')}` : ''}`);

export default async function chatRoutes(app) {
  await app.register(async (s) => {
    // keep the raw body: the signatures are over the exact bytes sent
    s.removeContentTypeParser(['application/json', 'application/x-www-form-urlencoded']);
    s.addContentTypeParser(['application/json', 'application/x-www-form-urlencoded'], { parseAs: 'string', bodyLimit: 65536 }, (req, body, done) => done(null, body));
    const rl = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

    s.post('/api/chat/slack', rl, async (req, reply) => {
      if (!process.env.SLACK_SIGNING_SECRET) return reply.code(404).send({ error: 'Slack isn’t set up in this Hex.' });
      if (!slackValid(req.body, req.headers)) return reply.code(401).send({ error: 'Bad signature.' });
      const f = Object.fromEntries(new URLSearchParams(req.body));
      const respond = (text) => ({ response_type: 'ephemeral', text });
      // Slack wants an answer within 3 seconds; if Claude might take longer, say so and post the answer to response_url
      if (dexMode() === 'claude' && f.response_url && /^https:\/\/hooks\.slack\.com\//.test(f.response_url)) {
        answer(app, 'slack', `${f.team_id}:${f.user_id}`, f.text).then((a) => fetch(f.response_url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(respond(toSlack(a))) })).catch((e) => req.log.warn({ err: e.message }, 'Dex Slack reply failed'));
        return respond('Looking that up…');
      }
      return respond(toSlack(await answer(app, 'slack', `${f.team_id}:${f.user_id}`, f.text)));
    });

    s.post('/api/chat/teams', rl, async (req, reply) => {
      if (!process.env.TEAMS_WEBHOOK_SECRET) return reply.code(404).send({ error: 'Teams isn’t set up in this Hex.' });
      if (!teamsValid(req.body, req.headers)) return reply.code(401).send({ error: 'Bad signature.' });
      let m; try { m = JSON.parse(req.body); } catch { return reply.code(400).send({ error: 'Not JSON.' }); }
      const who = m.from?.aadObjectId || m.from?.id;
      if (!who) return reply.code(400).send({ error: 'No sender.' });
      return { type: 'message', text: toTeams(await answer(app, 'teams', who, m.text)) };
    });
  });
}
