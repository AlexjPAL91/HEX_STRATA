// Dex routes: ask, and each person's own conversations.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, forbidden } from '../lib/errors.js';
import { accessFor } from '../lib/access.js';
import { apiFor, findDatabase } from './tools.js';
import { builtin, claude, dexMode, dexConfig } from './brain.js';

const hexRole = async (req) => (req.user.is_admin ? 'dba' : (await accessFor(req.user)).hex || null);
const member = async (req) => { const r = await hexRole(req); if (!r) throw forbidden('Hex is off, or you haven’t been given access to it.'); req.user.hexRole = r; };

export default async function dexRoutes(app) {
  app.get('/api/dex/status', { preHandler: member }, async () => ({ mode: dexMode(), model: dexMode() === 'claude' ? dexConfig().model : null }));

  app.get('/api/dex/conversations', { preHandler: member }, async (req) => (await many(
    `SELECT c.id, c.title, c.updated_at AS "updatedAt", (SELECT count(*)::int FROM dex_messages m WHERE m.conversation_id = c.id) AS messages
     FROM dex_conversations c WHERE c.user_id = $1 ORDER BY c.updated_at DESC LIMIT 30`, [req.user.id])));

  app.get('/api/dex/conversations/:id', { preHandler: member }, async (req) => {
    const c = await one('SELECT id, title FROM dex_conversations WHERE id = $1 AND user_id = $2', [Number(req.params.id) || 0, req.user.id]);
    if (!c) throw notFound('There’s no conversation with that number.');
    const msgs = await many('SELECT id, at, role, text, data FROM dex_messages WHERE conversation_id = $1 ORDER BY id', [c.id]);
    return { ...c, messages: msgs.map((m) => ({ id: m.id, at: m.at, role: m.role, text: m.text, links: m.data.links || [], tools: m.data.tools || [], mode: m.data.mode })) };
  });

  app.delete('/api/dex/conversations/:id', { preHandler: member }, async (req) => {
    const c = await one('DELETE FROM dex_conversations WHERE id = $1 AND user_id = $2 RETURNING id', [Number(req.params.id) || 0, req.user.id]);
    if (!c) throw notFound();
    return { ok: true };
  });

  app.post('/api/dex/ask', { preHandler: member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const b = parse(z.object({ conversationId: z.coerce.number().int().nullable().optional(), message: z.string().trim().min(1).max(2000),
      context: z.object({ page: z.string().max(80).optional(), targetId: z.coerce.number().int().optional() }).default({}) }), req.body);
    let conv = b.conversationId ? await one('SELECT * FROM dex_conversations WHERE id = $1 AND user_id = $2', [b.conversationId, req.user.id]) : null;
    if (b.conversationId && !conv) throw notFound('There’s no conversation with that number.');
    if (!conv) conv = await one('INSERT INTO dex_conversations (user_id, title) VALUES ($1, $2) RETURNING *', [req.user.id, b.message.slice(0, 80)]);
    const history = await many('SELECT role, text FROM dex_messages WHERE conversation_id = $1 ORDER BY id', [conv.id]);
    await q("INSERT INTO dex_messages (conversation_id, role, text, data) VALUES ($1, 'user', $2, $3)", [conv.id, b.message, JSON.stringify({ context: b.context })]);
    const get = apiFor(app, req);
    const context = { ...b.context, off: await (await import('../core/features.js')).toolsOffFor(req.user) };
    if (context.targetId) { const f = await findDatabase(get, null); context.targetName = f.list?.find((t) => t.id === context.targetId)?.name; }
    let ans, mode = dexMode(), note = null;
    if (mode === 'claude') {
      try { ans = await claude(get, history, b.message, context, req.user); }
      catch (e) { req.log.warn({ err: e.message }, 'Dex: Claude unavailable, answering built-in'); mode = 'builtin'; note = `_Claude couldn’t be reached (${e.message}), so this is Dex’s built-in answer._`; }
    }
    if (!ans) ans = await builtin(get, b.message, context);
    const text = note ? `${ans.text}\n\n${note}` : ans.text;
    const m = await one("INSERT INTO dex_messages (conversation_id, role, text, data) VALUES ($1, 'dex', $2, $3) RETURNING id, at", [conv.id, text, JSON.stringify({ links: ans.links, tools: ans.tools, mode })]);
    await q('UPDATE dex_conversations SET updated_at = now() WHERE id = $1', [conv.id]);
    return { conversationId: conv.id, message: { id: m.id, at: m.at, role: 'dex', text, links: ans.links, tools: ans.tools, mode } };
  });
}
