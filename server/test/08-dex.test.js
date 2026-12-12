// Dex: built-in answers over the sample data, roles respected, conversations kept per person, and the Claude path
// (tool use with a mocked API, and falling back to built-in answers when Claude can't be reached).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';

let app, alex, priya, diego, db, ids = {};
before(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  ({ app } = await setup());
  db = await import('../src/db.js');
  alex = await signIn(app, 'alex.jackson@strata.example');
  priya = await signIn(app, 'priya.raman@strata.example');
  diego = await signIn(app, 'diego.alvarez@strata.example');
  await alex.call('POST', '/api/monitor/sample');
  for (let i = 0; i < 120 && (await alex.call('GET', '/api/monitor/meta')).json.sample.state !== 'ready'; i++) await new Promise((x) => setTimeout(x, 500));
  for (const t of (await alex.call('GET', '/api/monitor/targets')).json) ids[t.name] = t.id;
});
after(async () => { delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_URL; await app.close(); await db.pool.end(); });

const ask = async (who, message, extra = {}) => { const r = await who.call('POST', '/api/dex/ask', { message, ...extra }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json; };

test('built-in answers: the overview, problems, storage, agents and logs, from live Hex data', async () => {
  assert.equal((await diego.call('GET', '/api/dex/status')).json.mode, 'builtin');
  const o = await ask(diego, 'How is everything doing?');
  assert.match(o.message.text, /5 databases monitored/);
  assert.deepEqual(o.message.tools, ['estate_overview']);
  assert.ok(o.message.links.some((l) => l.to === '/hex/monitor'));
  const s = await ask(diego, 'When will we run out of storage?');
  assert.deepEqual(s.message.tools, ['capacity']);
  assert.match(s.message.text, /inventory-pg|orders-prod|billing-pg/);
  const a = await ask(diego, 'What does each agent do?');
  assert.match(a.message.text, /3 of 4 agents online/);
  assert.match(a.message.text, /plant-historian\*\* \(not reporting for/);
  assert.match(a.message.text, /plant-mes, which Hex doesn’t monitor/, 'says what it can’t match');
  const l = await ask(priya, 'Any errors in the inventory-pg log?');
  assert.ok(l.message.tools.includes('recent_logs'));
  assert.match(l.message.text, /password authentication failed/);
  const p = await ask(diego, 'Is anything wrong?');
  assert.ok(p.message.tools.includes('open_problems'));
  const h = await ask(diego, 'hello');
  assert.match(h.message.text, /I’m Dex/);
});

test('it follows the page: “this database” is the one being looked at, and named databases win', async () => {
  const r = await ask(diego, 'How is this database doing?', { context: { page: 'Database monitor', targetId: ids['billing-pg'] } });
  assert.deepEqual(r.message.tools, ['database_summary']);
  assert.match(r.message.text, /^\*\*billing-pg\*\* is /);
  const n = await ask(diego, 'and inventory-pg?', { context: { page: 'Database monitor', targetId: ids['billing-pg'] } });
  assert.match(n.message.text, /\*\*inventory-pg\*\* is .*Server disk 9\d%/s, 'with its server readings from the agent');
  const c = await ask(diego, 'What changed on billing-pg in the last 2 days?');
  assert.ok(c.message.tools.includes('what_changed'));
  assert.match(c.message.text, /billing-service v2\.3/, 'the deploy before its queries slowed');
});

test('Dex shows only what the person may see: query details are for analysts and DBAs', async () => {
  const v = await ask(diego, 'Which queries got slower?');
  assert.match(v.message.text, /analysts and DBAs/);
  const q = await ask(priya, 'Which queries got slower?');
  assert.match(q.message.text, /got markedly slower/);
  assert.match(q.message.text, /FROM payments p JOIN invoices/);
  assert.ok(q.message.links.some((l) => l.to === `/hex/monDb/${ids['billing-pg']}?tab=queries`));
});

test('conversations are kept per person and can be deleted', async () => {
  const first = await ask(diego, 'How is orders-prod?');
  const next = await ask(diego, 'And its storage?', { conversationId: first.conversationId });
  assert.equal(next.conversationId, first.conversationId);
  const c = (await diego.call('GET', `/api/dex/conversations/${first.conversationId}`)).json;
  assert.deepEqual(c.messages.map((m) => m.role), ['user', 'dex', 'user', 'dex']);
  assert.equal(c.title, 'How is orders-prod?');
  assert.ok((await diego.call('GET', '/api/dex/conversations')).json.some((x) => x.id === first.conversationId));
  assert.equal((await priya.call('GET', `/api/dex/conversations/${first.conversationId}`)).status, 404, 'not someone else’s');
  assert.equal((await priya.call('POST', '/api/dex/ask', { message: 'x', conversationId: first.conversationId })).status, 404);
  assert.equal((await diego.call('DELETE', `/api/dex/conversations/${first.conversationId}`)).status, 200);
  assert.equal((await diego.call('GET', `/api/dex/conversations/${first.conversationId}`)).status, 404);
});

test('with Claude: it calls Dex’s tools as the person and answers from what they return', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  const { claude } = await import('../src/dex/brain.js');
  const { apiFor } = await import('../src/dex/tools.js');
  const calls = [];
  const fetchFn = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, headers: opts.headers, body });
    if (calls.length === 1) return { ok: true, json: async () => ({ stop_reason: 'tool_use', content: [{ type: 'text', text: 'Checking.' }, { type: 'tool_use', id: 'tu_1', name: 'database_summary', input: { database: 'orders-prod' } }, { type: 'tool_use', id: 'tu_2', name: 'top_queries', input: { database: 'orders-prod' } }] }) };
    return { ok: true, json: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'orders-prod is up.' }] }) };
  };
  const get = apiFor(app, { headers: { cookie: diego.cookie } });
  const r = await claude(get, [{ role: 'dex', text: 'earlier answer' }, { role: 'user', text: 'earlier question' }, { role: 'dex', text: 'earlier reply' }], 'How is orders-prod?', { page: 'Live monitoring' }, { name: 'Diego Alvarez', hexRole: 'viewer' }, fetchFn);
  assert.equal(r.text, 'orders-prod is up.');
  assert.deepEqual(r.tools, ['database_summary', 'top_queries']);
  assert.ok(r.links.some((l) => l.to === `/hex/monDb/${ids['orders-prod']}`));
  const [c1, c2] = calls;
  assert.equal(c1.headers['x-api-key'], 'sk-test'); assert.equal(c1.headers['anthropic-version'], '2023-06-01');
  assert.equal(c1.body.model, 'claude-sonnet-5-5');
  assert.ok(c1.body.tools.some((t) => t.name === 'capacity' && t.input_schema));
  assert.equal(c1.body.messages[0].role, 'user', 'history starts with the person');
  assert.match(c1.body.system, /viewer/);
  const results = c2.body.messages.at(-1).content;
  assert.equal(results[0].type, 'tool_result'); assert.equal(results[0].tool_use_id, 'tu_1');
  assert.match(results[0].content, /orders-prod/);
  assert.equal(results[1].is_error, true, 'a viewer can’t see queries, and Claude is told so');
  assert.match(results[1].content, /analysts and DBAs/);
});

test('if Claude can’t be reached, Dex answers built-in and says so', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  process.env.ANTHROPIC_URL = 'http://127.0.0.1:9/v1/messages';
  assert.equal((await diego.call('GET', '/api/dex/status')).json.mode, 'claude');
  const r = await ask(diego, 'How is everything doing?');
  assert.equal(r.message.mode, 'builtin');
  assert.match(r.message.text, /5 databases monitored/);
  assert.match(r.message.text, /Claude couldn’t be reached/);
  delete process.env.ANTHROPIC_API_KEY; delete process.env.ANTHROPIC_URL;
});
