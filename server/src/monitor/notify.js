// Delivering alerts beyond the bell.
//  - Shared destinations: Microsoft Teams (an Adaptive Card), Slack (Block Kit), a signed JSON webhook, PagerDuty (Events API v2).
//  - Personal: email (Hex's SMTP settings), text message and phone call (Twilio).
// Each alert carries Acknowledge and Ask Dex links back to Hex. Every delivery is logged in mon_deliveries.
import crypto from 'node:crypto';
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { config } from '../config.js';
import { seal, open } from './secrets.js';

const SEV = { info: 0, warning: 1, critical: 2 };
let http = (...a) => globalThis.fetch(...a);
/** Tests replace the network. */
export const setHttp = (f) => { http = f || ((...a) => globalThis.fetch(...a)); };
const post = (url, body, headers = {}) => http(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Hex/1.1', ...headers }, body, signal: AbortSignal.timeout(8000) });
const url = (path) => `${config.publicUrl.replace(/\/$/, '')}${path}`;

/**
 * An alert, the same for every channel:
 * { event: 'opened' | 'cleared' | 'security' | 'test', severity, title, body, metric, target: { id, name }, incidentId, value, link }
 */
export function alertOf(event, inc, t, rule) {
  return { event, severity: inc.severity, title: event === 'cleared' ? `Cleared: ${inc.title}` : inc.title, body: event === 'opened' ? (rule?.note || '') : 'Back to normal; the incident closed by itself.',
    metric: inc.metric, target: { id: t.id, name: t.name }, incidentId: inc.id, value: inc.value, threshold: inc.threshold, link: `/hex/incidents/${inc.id}`, at: new Date() };
}
const links = (a) => ({
  open: url(a.link || '/hex/incidents'),
  ack: a.incidentId && a.event === 'opened' ? url(`/hex/incidents/${a.incidentId}?ack=1`) : null,
  dex: url(a.incidentId ? `/hex/incidents/${a.incidentId}?dex=1` : '/hex/monitor?dex=1'),
});
const label = (a) => (a.event === 'cleared' ? 'Cleared' : a.event === 'test' ? 'Test' : a.severity === 'critical' ? 'Critical' : a.severity === 'warning' ? 'Warning' : 'Info');

/* ---------- message formats ---------- */
export const FORMAT = {
  teams: (a) => {
    const L = links(a);
    return { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
      $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
      body: [
        { type: 'TextBlock', text: `${label(a)}${a.target ? ` · ${a.target.name}` : ''}`, weight: 'Bolder', size: 'Small', color: a.event === 'cleared' ? 'Good' : a.severity === 'critical' ? 'Attention' : 'Warning' },
        { type: 'TextBlock', text: a.title, weight: 'Bolder', size: 'Medium', wrap: true },
        ...(a.body ? [{ type: 'TextBlock', text: a.body, wrap: true, isSubtle: true }] : []),
        { type: 'FactSet', facts: [a.target && { title: 'Database', value: a.target.name }, a.metric && { title: 'Metric', value: a.metric }, a.value !== undefined && a.value !== null && { title: 'Value', value: String(a.value) }].filter(Boolean) },
      ],
      actions: [L.ack && { type: 'Action.OpenUrl', title: 'Acknowledge', url: L.ack }, { type: 'Action.OpenUrl', title: 'Ask Dex', url: L.dex }, { type: 'Action.OpenUrl', title: 'Open in Hex', url: L.open }].filter(Boolean),
    } }] };
  },
  slack: (a) => {
    const L = links(a), icon = a.event === 'cleared' ? ':large_green_circle:' : a.severity === 'critical' ? ':red_circle:' : ':large_yellow_circle:';
    return { text: `${label(a)}: ${a.title}`, blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: `${icon} *${label(a)}${a.target ? ` · ${a.target.name}` : ''}*\n${a.title}${a.body ? `\n_${a.body}_` : ''}` } },
      { type: 'actions', elements: [L.ack && { type: 'button', text: { type: 'plain_text', text: 'Acknowledge' }, url: L.ack, style: 'primary' }, { type: 'button', text: { type: 'plain_text', text: 'Ask Dex' }, url: L.dex },
        { type: 'button', text: { type: 'plain_text', text: 'Open in Hex' }, url: L.open }].filter(Boolean) },
    ] };
  },
  webhook: (a) => ({ event: a.event, severity: a.severity, title: a.title, detail: a.body, metric: a.metric || null, value: a.value ?? null, threshold: a.threshold ?? null,
    database: a.target || null, incident: a.incidentId ? { id: a.incidentId, url: links(a).open, acknowledgeUrl: links(a).ack } : null, sentAt: new Date().toISOString() }),
  pagerduty: (a, key) => ({ routing_key: key, event_action: a.event === 'cleared' ? 'resolve' : 'trigger', dedup_key: a.incidentId ? `hex-incident-${a.incidentId}` : `hex-${a.event}-${Date.now()}`,
    ...(a.event === 'cleared' ? {} : { payload: { summary: a.title.slice(0, 1000), source: a.target?.name || 'Hex', severity: a.severity === 'critical' ? 'critical' : a.severity === 'warning' ? 'warning' : 'info',
      component: a.metric || undefined, custom_details: { detail: a.body, value: a.value, threshold: a.threshold } }, links: [{ href: links(a).open, text: 'Open in Hex' }] }) }),
};
// an alert in 160 characters or so, and as words for a phone call
const smsText = (a) => `Hex ${label(a)}: ${a.title}`.slice(0, 300) + (a.incidentId ? ` ${links(a).open}` : '');
const xml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);
const callTwiml = (a) => `<Response><Say voice="alice">This is Hex. ${xml(label(a))} alert. ${xml(a.title)}. ${xml(a.body || '')} Open Hex to acknowledge it.</Say><Pause length="1"/><Say voice="alice">Again: ${xml(a.title)}.</Say></Response>`;

/* ---------- sending ---------- */
async function log(channel, a, status, { channelId = null, userId = null, error = null } = {}) {
  await q('INSERT INTO mon_deliveries (channel, channel_id, user_id, incident_id, event, title, status, error) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [channel, channelId, userId, a.incidentId || null, a.event, String(a.title).slice(0, 300), status, error ? String(error).slice(0, 500) : null]);
}
/** Post to one shared destination. Throws with a readable message on failure. */
export async function sendShared(ch, a) {
  const s = JSON.parse(await open(ch.secret));
  let res;
  if (ch.kind === 'pagerduty') res = await post('https://events.pagerduty.com/v2/enqueue', JSON.stringify(FORMAT.pagerduty(a, s.routingKey)));
  else if (ch.kind === 'webhook') {
    const body = JSON.stringify(FORMAT.webhook(a)), ts = String(Math.floor(Date.now() / 1000));
    const sig = s.signingSecret ? crypto.createHmac('sha256', s.signingSecret).update(`${ts}.${body}`).digest('hex') : null;
    res = await post(s.url, body, { 'x-hex-event': a.event, 'x-hex-timestamp': ts, ...(sig ? { 'x-hex-signature': `sha256=${sig}` } : {}) });
  } else res = await post(s.url, JSON.stringify(FORMAT[ch.kind](a)));
  if (!res.ok) throw new Error(`${ch.kind === 'pagerduty' ? 'PagerDuty' : 'The destination'} answered ${res.status}${await res.text().then((x) => (x ? `: ${x.slice(0, 200)}` : '')).catch(() => '')}`);
}
async function smsConfig() {
  const v = (await one("SELECT value FROM app_settings WHERE key = 'sms'"))?.value;
  if (v?.secret) { const s = JSON.parse(await open(v.secret)); return { ...s, source: 'settings' }; }
  if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM) return { sid: process.env.TWILIO_ACCOUNT_SID, token: process.env.TWILIO_AUTH_TOKEN, from: process.env.TWILIO_FROM, source: 'env' };
  return null;
}
async function twilio(kind, to, a) {
  const c = await smsConfig();
  if (!c) return 'logged';
  const form = new URLSearchParams(kind === 'sms' ? { To: to, From: c.from, Body: smsText(a) } : { To: to, From: c.from, Twiml: callTwiml(a) });
  const res = await http(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(c.sid)}/${kind === 'sms' ? 'Messages' : 'Calls'}.json`, { method: 'POST', body: form.toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${c.sid}:${c.token}`).toString('base64')}` }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Twilio answered ${res.status}${await res.json().then((j) => (j?.message ? `: ${j.message}` : '')).catch(() => '')}`);
  return 'sent';
}
const TEXTS_PER_HOUR = 20;
/** Email, text and call to the people named, by each person's own choices. */
export async function deliverPersonal(userIds, a) {
  if (!userIds.length) return;
  // phones and browsers that asked for push notifications
  await (await import('./govern.js')).deliverPush(userIds, a).catch((e) => console.error('push', e.message));
  const people = await many(`SELECT u.id, u.email, u.name, p.email_on, p.email_min, p.phone, p.sms_on, p.sms_min, p.call_on, p.min_severity
    FROM users u LEFT JOIN mon_user_prefs p ON p.user_id = u.id WHERE u.id = ANY($1) AND u.status = 'active'`, [userIds]);
  const sev = SEV[a.severity] ?? 1;
  for (const p of people) {
    if (p.email_on && sev >= SEV[p.email_min || 'critical'] && (a.event !== 'cleared' || a.severity === 'critical')) {
      const { sendMail } = await import('../core/mail.js');
      const L = links(a);
      const r = await sendMail({ to: p.email, subject: `[Hex ${label(a)}] ${a.title}`.slice(0, 200),
        text: `${a.title}\n\n${a.body || ''}\n\n${a.target ? `Database: ${a.target.name}\n` : ''}${L.ack ? `Acknowledge: ${L.ack}\n` : ''}Ask Dex: ${L.dex}\nOpen in Hex: ${L.open}\n\nChange what reaches you under Configure › Alerts and digest.` }).catch((e) => ({ status: 'failed', error: e.message }));
      await log('email', a, r.status, { userId: p.id, error: r.error });
    }
    const phoneOk = /^\+[1-9]\d{6,14}$/.test(p.phone || '');
    if (phoneOk && a.event !== 'cleared') {
      const recent = (await one("SELECT count(*)::int AS n FROM mon_deliveries WHERE user_id = $1 AND channel IN ('sms', 'call') AND status = 'sent' AND at > now() - interval '1 hour'", [p.id])).n;
      if (recent >= TEXTS_PER_HOUR) { await log('sms', a, 'skipped', { userId: p.id, error: `More than ${TEXTS_PER_HOUR} texts and calls in an hour` }); continue; }
      if (p.sms_on && sev >= SEV[p.sms_min || 'critical']) await twilio('sms', p.phone, a).then((st) => log('sms', a, st, { userId: p.id }), (e) => log('sms', a, 'failed', { userId: p.id, error: e.message }));
      if (p.call_on && a.severity === 'critical' && (a.event === 'opened' || a.event === 'test')) await twilio('call', p.phone, a).then((st) => log('call', a, st, { userId: p.id }), (e) => log('call', a, 'failed', { userId: p.id, error: e.message }));
    }
  }
}
/** Every shared destination this alert matches. */
export async function deliverShared(a, t) {
  const chs = await many('SELECT * FROM mon_channels WHERE enabled ORDER BY id');
  for (const ch of chs) {
    if ((SEV[a.severity] ?? 1) < SEV[ch.min_severity] && a.event !== 'test') continue;
    if (a.event === 'cleared' && !ch.on_clear) continue;
    if (a.event === 'security' && !ch.security) continue;
    if (t && ch.target_ids.length && !ch.target_ids.includes(t.id)) continue;
    if (t && ch.group_id && t.owner_group !== ch.group_id) continue;
    try { await sendShared(ch, a); await q('UPDATE mon_channels SET last_ok_at = now(), last_error = NULL WHERE id = $1', [ch.id]); await log(ch.kind, a, 'sent', { channelId: ch.id }); }
    catch (e) { await q('UPDATE mon_channels SET last_error = $2 WHERE id = $1', [ch.id, e.message.slice(0, 500)]); await log(ch.kind, a, 'failed', { channelId: ch.id, error: e.message }); }
  }
}

/* ---------- the channel that plugs into channels.js ---------- */
export const outbound = {
  id: 'outbound',
  name: 'Email, text, call, Teams, Slack, webhooks',
  async send(event, inc, t, rule) {
    if (event === 'opened' && inc.severity === 'info') return;
    const a = alertOf(event, inc, t, rule);
    const { recipients } = await import('./automate.js');
    if (event === 'opened' || (event === 'cleared' && inc.severity === 'critical')) await deliverPersonal((await recipients(t, inc.severity, inc.metric)).users, a);
    await deliverShared(a, t);
  },
};

/* ---------- routes: Admin › Notification channels, and each person's own ---------- */
const KINDS = ['teams', 'slack', 'webhook', 'pagerduty'];
const httpsUrl = z.string().trim().url().max(2000).refine((u) => /^https:\/\//i.test(u), 'Use an https:// address.');
const chBody = z.object({ kind: z.enum(KINDS), name: z.string().trim().min(2).max(80), url: httpsUrl.optional(), signingSecret: z.string().max(200).optional(), routingKey: z.string().trim().max(64).optional(),
  minSeverity: z.enum(['info', 'warning', 'critical']).default('warning'), targetIds: z.array(z.coerce.number().int()).max(200).default([]), groupId: z.string().uuid().nullable().optional(),
  onClear: z.boolean().default(true), security: z.boolean().default(true), enabled: z.boolean().default(true) });
const hintOf = (kind, s) => (kind === 'pagerduty' ? `routing key …${s.routingKey.slice(-4)}` : (() => { try { const u = new URL(s.url); return `${u.host}${u.pathname.length > 1 ? '/…' : ''}`; } catch { return ''; } })());
const shapeCh = (c) => ({ id: c.id, kind: c.kind, name: c.name, hint: c.hint, minSeverity: c.min_severity, targetIds: c.target_ids, groupId: c.group_id, onClear: c.on_clear, security: c.security,
  enabled: c.enabled, lastOkAt: c.last_ok_at, lastError: c.last_error });

export default async function notifyRoutes(app, { member, dba }) {
  const admin = async (req) => { if (!req.user.is_admin) throw (await import('../lib/errors.js')).forbidden('Only admins set up notification channels.'); };
  app.get('/api/notify/channels', { preHandler: dba }, async () => {
    const sms = await smsConfig();
    return { items: (await many('SELECT * FROM mon_channels ORDER BY kind, name')).map(shapeCh), email: { ready: !!config.smtp.host, from: config.smtp.from },
      sms: sms ? { ready: true, from: sms.from, source: sms.source, sid: `…${String(sms.sid).slice(-4)}` } : { ready: false }, publicUrl: config.publicUrl,
      deliveries: await many(`SELECT d.*, u.name AS person, c.name AS channel_name FROM mon_deliveries d LEFT JOIN users u ON u.id = d.user_id LEFT JOIN mon_channels c ON c.id = d.channel_id ORDER BY d.at DESC LIMIT 60`) };
  });
  const secretOf = (b, old) => {
    if (b.kind === 'pagerduty') { const k = b.routingKey || old?.routingKey; if (!k || !/^[A-Za-z0-9]{20,64}$/.test(k)) throw badRequest('Paste the integration’s routing key (32 letters and numbers, from the PagerDuty service’s Events API v2 integration).'); return { routingKey: k }; }
    const u = b.url || old?.url;
    if (!u) throw badRequest('Paste the destination’s https address.');
    if (b.kind === 'teams' && !/(webhook\.office\.com|logic\.azure\.com|environment\.api\.powerplatform\.com)/i.test(new URL(u).host)) throw badRequest('That doesn’t look like a Teams address. Use a channel’s Workflows webhook (“Post to a channel when a webhook request is received”).');
    if (b.kind === 'slack' && !/^hooks\.slack\.com$/i.test(new URL(u).host)) throw badRequest('That doesn’t look like a Slack incoming webhook (https://hooks.slack.com/services/…).');
    return { url: u, signingSecret: b.signingSecret ?? old?.signingSecret ?? '' };
  };
  app.post('/api/notify/channels', { preHandler: dba }, async (req) => {
    await admin(req);
    const b = parse(chBody, req.body), s = secretOf(b);
    const c = await one(`INSERT INTO mon_channels (kind, name, secret, hint, min_severity, target_ids, group_id, on_clear, security, enabled, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [b.kind, b.name, await seal(JSON.stringify(s)), hintOf(b.kind, s), b.minSeverity, b.targetIds, b.groupId || null, b.onClear, b.security, b.enabled, req.user.id]);
    await logActivity(req, 'Hex', 'Added a notification channel', `${b.kind}: ${b.name}`);
    return shapeCh(c);
  });
  app.put('/api/notify/channels/:id', { preHandler: dba }, async (req) => {
    await admin(req);
    const old = await one('SELECT * FROM mon_channels WHERE id = $1', [Number(req.params.id) || 0]);
    if (!old) throw notFound();
    const b = parse(chBody, { ...req.body, kind: old.kind }), s = secretOf(b, JSON.parse(await open(old.secret)));
    const c = await one(`UPDATE mon_channels SET name = $2, secret = $3, hint = $4, min_severity = $5, target_ids = $6, group_id = $7, on_clear = $8, security = $9, enabled = $10 WHERE id = $1 RETURNING *`,
      [old.id, b.name, await seal(JSON.stringify(s)), hintOf(old.kind, s), b.minSeverity, b.targetIds, b.groupId || null, b.onClear, b.security, b.enabled]);
    await logActivity(req, 'Hex', 'Changed a notification channel', `${old.kind}: ${b.name}`);
    return shapeCh(c);
  });
  app.delete('/api/notify/channels/:id', { preHandler: dba }, async (req) => {
    await admin(req);
    const c = await one('DELETE FROM mon_channels WHERE id = $1 RETURNING kind, name', [Number(req.params.id) || 0]);
    if (!c) throw notFound();
    await logActivity(req, 'Hex', 'Removed a notification channel', `${c.kind}: ${c.name}`);
    return { ok: true };
  });
  const testAlert = (req) => ({ event: 'test', severity: 'warning', title: `Test from Hex, sent by ${req.user.name}`, body: 'If you can read this, the channel works. Nothing is wrong.', link: '/hex/channels', at: new Date() });
  app.post('/api/notify/channels/:id/test', { preHandler: dba }, async (req) => {
    const c = await one('SELECT * FROM mon_channels WHERE id = $1', [Number(req.params.id) || 0]);
    if (!c) throw notFound();
    const a = testAlert(req);
    try { await sendShared(c, a); await q('UPDATE mon_channels SET last_ok_at = now(), last_error = NULL WHERE id = $1', [c.id]); await log(c.kind, a, 'sent', { channelId: c.id }); return { ok: true }; }
    catch (e) { await q('UPDATE mon_channels SET last_error = $2 WHERE id = $1', [c.id, e.message.slice(0, 500)]); await log(c.kind, a, 'failed', { channelId: c.id, error: e.message }); return { ok: false, error: e.message }; }
  });
  app.put('/api/notify/sms', { preHandler: dba }, async (req) => {
    await admin(req);
    const b = parse(z.object({ sid: z.string().trim().regex(/^AC[0-9a-fA-F]{32}$/, 'A Twilio Account SID starts with AC and has 32 more characters.'), token: z.string().trim().min(16).max(64),
      from: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Give the Twilio number in international form, such as +15551234567.') }).nullable(), req.body?.clear ? null : req.body);
    if (!b) await q("DELETE FROM app_settings WHERE key = 'sms'");
    else await q(`INSERT INTO app_settings (key, value, updated_by) VALUES ('sms', $1, $2) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now(), updated_by = $2`, [JSON.stringify({ secret: await seal(JSON.stringify(b)) }), req.user.id]);
    await logActivity(req, 'Hex', b ? 'Set up text messages and calls' : 'Removed the text message setup');
    return { ok: true };
  });

  /* each person: how alerts reach them */
  app.get('/api/me/channels', { preHandler: member }, async (req) => {
    const p = await one('SELECT * FROM mon_user_prefs WHERE user_id = $1', [req.user.id]);
    const sms = await smsConfig();
    return { email: req.user.email, emailOn: !!p?.email_on, emailMin: p?.email_min || 'critical', phone: p?.phone || '', smsOn: !!p?.sms_on, smsMin: p?.sms_min || 'critical', callOn: !!p?.call_on,
      emailReady: !!config.smtp.host, smsReady: !!sms,
      recent: await many("SELECT at, channel, event, title, status, error FROM mon_deliveries WHERE user_id = $1 ORDER BY at DESC LIMIT 12", [req.user.id]) };
  });
  app.put('/api/me/channels', { preHandler: member }, async (req) => {
    const b = parse(z.object({ emailOn: z.boolean(), emailMin: z.enum(['warning', 'critical']), phone: z.string().trim().max(20).refine((v) => v === '' || /^\+[1-9]\d{6,14}$/.test(v), 'Give your number in international form, such as +15551234567.'),
      smsOn: z.boolean(), smsMin: z.enum(['warning', 'critical']), callOn: z.boolean() }), req.body);
    if ((b.smsOn || b.callOn) && !b.phone) throw badRequest('Add your mobile number first.');
    await q(`INSERT INTO mon_user_prefs (user_id, email_on, email_min, phone, sms_on, sms_min, call_on) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (user_id) DO UPDATE SET email_on = $2, email_min = $3, phone = $4, sms_on = $5, sms_min = $6, call_on = $7, updated_at = now()`,
      [req.user.id, b.emailOn, b.emailMin, b.phone, b.smsOn, b.smsMin, b.callOn]);
    return { ok: true };
  });
  app.post('/api/me/channels/test', { preHandler: member }, async (req) => {
    const a = { ...testAlert(req), title: 'Test alert from Hex', severity: 'critical' };
    const before = (await one('SELECT coalesce(max(id), 0) AS n FROM mon_deliveries')).n;
    await deliverPersonal([req.user.id], a);
    return { sent: await many('SELECT channel, status, error FROM mon_deliveries WHERE id > $1 AND user_id = $2 ORDER BY id', [before, req.user.id]) };
  });
}
