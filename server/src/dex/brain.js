// How Dex answers.
//  - With ANTHROPIC_API_KEY set: Claude reads the question, calls Dex's tools (Hex's own API, as the person) and writes the answer.
//  - Without it, or if Claude can't be reached: built-in answers. Dex spots what's being asked (status, problems, slow queries,
//    changes, storage, agents, logs, one database), runs the matching tools and puts their plain-language summaries together.
import { TOOLS, TOOL, findDatabase, databasesIn } from './tools.js';

export const dexConfig = () => ({ key: process.env.ANTHROPIC_API_KEY || '', model: process.env.DEX_MODEL || 'claude-sonnet-5-5', url: process.env.ANTHROPIC_URL || 'https://api.anthropic.com/v1/messages' });
export const dexMode = () => (dexConfig().key ? 'claude' : 'builtin');

const INTENTS = [
  ['items_to_check', /to check|check on|needs? (attention|looking at)|inteli|critical items|what should i (look|check)/i],
  ['on_call', /on[- ]call|who('s| is) (on|covering)|rota|rotation|escalat|pag(e|ed|ing) (me|who)/i],
  ['keyring', /keyring|\bkeys?\b.*(sftp|pgp|ssh|server|rotat|pipeline)|(sftp|pgp|ssh|host) keys?|fingerprint|rotat(e|ion) (the )?keys?/i],
  ['expiry_dates', /expir|certificate|\bcerts?\b|password (age|expir)|sftp key|pgp|renew/i],
  ['maintenance', /maintenance|planned|scheduled (work|change)|change window|patch(ing)?\b|freeze|upgrade|this weekend|outage window/i],
  ['security_signals', /security|superuser|privilege|failed (sign|log)|sign-?ins? fail|suspicious|intrus/i],
  ['config_drift', /drift|settings? (differ|compare)|configuration|config(?! change)/i],
  ['tuning_advice', /\bindex(es)?\b|tun(e|ing)|vacuum|bloat|deadlock|plan (change|changed)|explain the plan|optimi[sz]/i],
  ['agents_status', /\bagents?\b/i],
  ['recent_logs', /\blogs?\b|error messages?|errors? in the log|fatal|password auth/i],
  ['top_queries', /slow(er|est)? quer|quer(y|ies)|regress|got slower|statements?/i],
  ['what_changed', /chang|deploy|happen|last night|yesterday|since|release|restart|timeline|events?/i],
  ['capacity', /disk|space|storage|capacity|fill|full|grow|size/i],
  ['open_problems', /problem|wrong|issue|broken|root cause|why\b|incident|alert|fire|trouble/i],
  ['estate_overview', /status|health|how('s| is| are)|overview|summary|everything|estate|fleet|all (the )?databases|anything/i],
];
const HELP = 'I can tell you **how everything is doing**, **what’s wrong and why**, **which queries got slower**, **what changed** (deploys, restarts, incidents), **when storage runs out**, **what each Hex agent does**, **what’s in a database’s log**, **how to tune a database** (indexes, vacuum, plan changes, deadlocks), **security signals**, **config drift** and **planned maintenance and freezes**, **who’s on call**, **what’s expiring**, **the keys your pipelines depend on** and **everything to check on a database**. Name a database to focus on it.';

/** Built-in answer: pick tools from the words, run them, join their summaries. */
export async function builtin(get, message, context = {}) {
  const f = await findDatabase(get, null);
  if (f.error) return { text: f.error, links: [], tools: [] };
  const named = databasesIn(message, f.list);
  const here = !named.length && context.targetId ? f.list.find((t) => t.id === Number(context.targetId)) : null;
  const db = named[0] || here || null;
  const hours = (() => { const m = message.match(/(\d+)\s*(hours?|hrs?|h\b|days?|d\b)/i); if (m) return Number(m[1]) * (/^d/i.test(m[2]) ? 24 : 1); if (/last night|overnight/i.test(message)) return 14; if (/week/i.test(message)) return 168; if (/today/i.test(message)) return Math.max(1, new Date().getHours()); return 24; })();
  let picks = INTENTS.filter(([, re]) => re.test(message)).map(([n]) => n);
  if (/^\s*(hi|hello|hey|help|what can you do)\b/i.test(message) && !picks.length) return { text: `Hi, I’m Dex. ${HELP}`, links: [], tools: [] };
  if (!picks.length) picks = db ? ['database_summary'] : ['estate_overview'];
  // a question about one database leads with that database
  if (db && (picks.includes('estate_overview') || /\b(how|is|status)\b/i.test(message)) && !picks.includes('database_summary')) picks = ['database_summary', ...picks.filter((p) => p !== 'estate_overview')];
  if (picks.includes('recent_logs') && !db) picks = picks.filter((p) => p !== 'recent_logs').concat(picks.length === 1 ? ['agents_status'] : []);
  if (picks.includes('items_to_check') && !db) picks = picks.filter((p) => p !== 'items_to_check').concat(picks.length === 1 ? ['open_problems'] : []);
  if (picks.includes('tuning_advice') && !db) return { text: 'Which database should I look at? For example “tune billing-pg” or “unused indexes on orders-prod”.', links: [{ label: 'Tuning', to: '/hex/tuning' }], tools: [] };
  // lookups whose page an admin has switched off for this person are left out
  if (context.off?.size) {
    const before = picks.length;
    picks = picks.filter((p) => !context.off.has(p));
    if (before && !picks.length) return { text: 'That part of Hex is switched off for you, so I can’t look it up. An admin can switch it back on under Admin › Features on and off.', links: [], tools: [] };
  }
  picks = [...new Set(picks)].slice(0, 3);
  const parts = [], links = [], used = [];
  for (const name of picks) {
    const args = { database: db?.name, hours };
    if (name === 'top_queries' && !db) delete args.database;
    const r = await TOOL[name].run(get, args).catch((e) => ({ error: e.message }));
    used.push(name);
    if (r.error) { parts.push(r.error); continue; }
    parts.push(r.text);
    for (const l of r.links || []) if (!links.some((x) => x.to === l.to)) links.push(l);
  }
  if (picks.length === 1 && picks[0] === 'estate_overview' && !INTENTS.some(([, re]) => re.test(message))) parts.push(`_I wasn’t sure what you meant, so here’s the overview. ${HELP}_`);
  return { text: parts.join('\n\n'), links: links.slice(0, 5), tools: used };
}

const SYSTEM = (who, role, context) => `You are Dex, the assistant built into Hex by Strata, a database monitoring tool. You help ${who} (Hex role: ${role}) understand their databases: health, problems and their causes, slow queries, changes, storage, Hex agents and database logs.

How to answer:
- Use the tools to look things up. Hex's numbers are live; never guess or invent readings, names, dates or causes. If a tool returns an error (for example a role restriction), say so plainly.
- Be brief and concrete: lead with the answer, then the few facts behind it. Use the database names, numbers and times the tools return. Plain words; no filler.
- You can't change anything in Hex or in the databases: you only read. If the person wants a change, say where in Hex to make it.
- Format: short paragraphs, "- " bullets, **bold** for names, and \`code\` for query text. Link to Hex pages as [label](/hex/...) using only paths the tools gave you (monDb/<id>, problems/<id>, incidents, monAgents, monitor, monTargets).
- Today is ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC.${context?.page ? `\n- The person is looking at the Hex page "${context.page}"${context.targetName ? ` for the database ${context.targetName}` : ''}; "this database" means that one.` : ''}`;

/** Claude with Dex's tools: loop until it stops asking for tools (at most 6 rounds). */
export async function claude(get, history, message, context, user, fetchFn = globalThis.fetch) {
  const cfg = dexConfig();
  const messages = [...history.slice(-16).map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text })), { role: 'user', content: message }];
  // the API wants turns to alternate, starting with the person
  while (messages.length && messages[0].role !== 'user') messages.shift();
  const merged = [];
  for (const m of messages) { const last = merged[merged.length - 1]; if (last && last.role === m.role) last.content += `\n\n${m.content}`; else merged.push({ ...m }); }
  const tools = TOOLS.filter((t) => !context?.off?.has(t.name)).map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const used = [], links = [];
  for (let round = 0; round < 6; round++) {
    const res = await fetchFn(cfg.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': cfg.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: cfg.model, max_tokens: 1500, system: SYSTEM(user.name, user.hexRole, context), tools, messages: merged }) });
    const out = await res.json().catch(() => null);
    if (!res.ok) throw new Error(out?.error?.message || `The Claude API answered ${res.status}`);
    merged.push({ role: 'assistant', content: out.content });
    const calls = out.content.filter((c) => c.type === 'tool_use');
    if (out.stop_reason !== 'tool_use' || !calls.length) {
      const text = out.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n').trim();
      return { text: text || 'I couldn’t put an answer together.', links: links.slice(0, 5), tools: used };
    }
    const results = [];
    for (const c of calls) {
      used.push(c.name);
      const tool = context?.off?.has(c.name) ? null : TOOL[c.name];
      const r = tool ? await tool.run(get, c.input || {}).catch((e) => ({ error: e.message })) : { error: `No tool called ${c.name}.` };
      for (const l of r.links || []) if (!links.some((x) => x.to === l.to)) links.push(l);
      results.push({ type: 'tool_result', tool_use_id: c.id, content: JSON.stringify(r.error ? { error: r.error } : { result: r.data ?? r.text, links: r.links }).slice(0, 12000), ...(r.error ? { is_error: true } : {}) });
    }
    merged.push({ role: 'user', content: results });
  }
  return { text: 'That took more looking up than I allow for one question. Try asking about one database or one thing at a time.', links, tools: used };
}
