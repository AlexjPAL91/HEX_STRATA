// Features on and off. An admin can switch off a whole top tab (Estate, Monitoring, Governance, Hex database, Admin,
// Your settings), a section inside one, or a single page, for everyone, for a role (viewer, analyst, DBA, admin), or for
// one person. The most specific setting wins: the person's own, then admin, then their Hex role, then everyone; with no
// setting at all, everything is on.
//  - Off means hidden and closed: gone from the tabs, menus, the command palette and Dex, and the page's own API answers
//    403. Monitoring itself keeps running (checks, alerts, escalation), so switching a page off never silences an alert.
//  - Admins can't lock themselves out: the Admin tab, its first section and this page stay on for anyone who is an admin.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, badRequest, notFound } from '../lib/errors.js';
import { requireAdmin, accessFor } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { MODULES } from '../modules/registry.js';

// which top tab each menu section belongs to
const TAB_OF_GROUP = { 'ESTATE': 'estate', 'MONITORING': 'monitoring', 'GOVERNANCE': 'governance', 'THIS APP’S DATABASE': 'appdb', 'MONITORING SETUP': 'admin', 'CONFIGURE': 'configure' };
export const TABS = [['estate', 'Estate'], ['monitoring', 'Monitoring'], ['governance', 'Governance'], ['appdb', 'Hex database'], ['admin', 'Admin'], ['configure', 'Your settings']];
// pages that aren't in a menu, and the tab they follow
const EXTRA = { 'hex:monDb': 'monitoring' };
const ALWAYS_FOR_ADMINS = new Set(['tab:admin', 'group:admin:ADMIN', 'page:admin:features']);
export const ROLES = [['viewer', 'Viewers'], ['analyst', 'Analysts'], ['dba', 'DBAs'], ['admin', 'Admins']];

/** Every tab, section and page that can be switched, from the menus as built (before anything is hidden). */
export function featureTree() {
  const tabs = Object.fromEntries(TABS.map(([id, name]) => [id, { key: `tab:${id}`, id, name, groups: [] }]));
  for (const m of MODULES.filter((x) => x.id === 'hex' || x.id === 'admin')) {
    for (const [label, items] of m.nav) {
      const tab = m.id === 'admin' ? 'admin' : TAB_OF_GROUP[label];
      if (!tab) continue;
      tabs[tab].groups.push({ key: `group:${m.id}:${label}`, label: label[0] + label.slice(1).toLowerCase().replace('app’s', 'app’s'), area: m.id,
        pages: items.map(([id, name]) => ({ key: `page:${m.id}:${id}`, id, name, area: m.id, locked: ALWAYS_FOR_ADMINS.has(`page:${m.id}:${id}`) ? 'admins' : null })),
        locked: ALWAYS_FOR_ADMINS.has(`group:${m.id}:${label}`) ? 'admins' : null });
    }
  }
  tabs.admin.locked = 'admins';
  return TABS.map(([id]) => tabs[id]).filter((t) => t.groups.length);
}

// ----------------------------------------------------------------------- rules, cached briefly
let cache = null, cacheAt = 0;
async function rules() {
  if (cache && Date.now() - cacheAt < 15000) return cache;
  const rows = await many('SELECT scope, scope_id, key, on_off FROM feature_rules').catch(() => []);
  cache = { all: {}, role: {}, user: {} };
  for (const r of rows) {
    if (r.scope === 'all') cache.all[r.key] = r.on_off;
    else ((cache[r.scope][r.scope_id] ||= {}))[r.key] = r.on_off;
  }
  cacheAt = Date.now();
  return cache;
}
export function forgetRules() { cache = null; }

/** Whether one key is on for a person, and which level decided it. */
function decide(R, key, who) {
  if (who.isAdmin && ALWAYS_FOR_ADMINS.has(key)) return { on: true, from: 'locked' };
  const u = R.user[who.id]?.[key];
  if (u !== undefined) return { on: u, from: 'user' };
  if (who.isAdmin && R.role.admin?.[key] !== undefined) return { on: R.role.admin[key], from: 'role:admin' };
  if (who.role && R.role[who.role]?.[key] !== undefined) return { on: R.role[who.role][key], from: `role:${who.role}` };
  if (R.all[key] !== undefined) return { on: R.all[key], from: 'all' };
  return { on: true, from: 'default' };
}
const whoOf = (user, access) => ({ id: user.id, isAdmin: !!user.is_admin, role: access?.hex || null });

/** The set of tab, section and page keys switched off for this person, with a page counted off when its tab or section is. */
export async function offFor(user, access) {
  if (!user) return new Set();
  access ||= await accessFor(user);
  const R = await rules();
  const who = whoOf(user, access), off = new Set();
  for (const t of featureTree()) {
    const tOff = !decide(R, t.key, who).on;
    if (tOff) off.add(t.key);
    for (const g of t.groups) {
      const gOff = tOff || !decide(R, g.key, who).on;
      if (gOff) off.add(g.key);
      for (const p of g.pages) if (gOff || !decide(R, p.key, who).on) off.add(p.key);
    }
    for (const [page, tab] of Object.entries(EXTRA)) if (tab === t.id && tOff) off.add(`page:${page}`);
  }
  return off;
}
export const pageOff = (off, area, id) => off.has(`page:${area}:${id}`);

/** The menus with what's off taken out, and the page entries marked, for /api/me. */
export function trimNav(area, nav, pages, off) {
  const outNav = nav.map(([label, items]) => {
    if (off.has(`group:${area}:${label}`)) return null;
    const tab = area === 'admin' ? 'admin' : TAB_OF_GROUP[label];
    if (tab && off.has(`tab:${tab}`)) return null;
    const left = items.filter(([id]) => !off.has(`page:${area}:${id}`));
    return left.length ? [label, left] : null;
  }).filter(Boolean);
  const outPages = Object.fromEntries(Object.entries(pages).map(([id, p]) => [id, off.has(`page:${area}:${id}`) ? { ...p, off: true } : p]));
  return { nav: outNav, pages: outPages };
}

// ----------------------------------------------------------------------- closing the pages' own API
// Each address belongs to the pages listed; it closes only when every one of them is off for the person.
// Shared lookups (databases, incidents, teams) stay open, because many pages and alerts need them.
const API = [
  ['/api/keyring', ['hex:keyring']], ['/api/expiries', ['hex:expiries']], ['/api/oncall', ['hex:oncall']], ['/api/escalation', ['hex:oncall']],
  ['/api/slo', ['hex:slo']], ['/api/maintenance', ['hex:maint']], ['/api/maintenance-freezes', ['hex:maint']], ['/api/dashboards', ['hex:dashboards']],
  ['/api/search', ['hex:search']], ['/api/searches', ['hex:search']], ['/api/logs', ['hex:search']], ['/api/archive', ['hex:search']],
  ['/api/costs', ['hex:costs']], ['/api/compliance', ['hex:compliance']], ['/api/schema', ['hex:schema']], ['/api/monitor/drift', ['hex:drift']],
  ['/api/monitor/security', ['hex:security']], ['/api/monitor/topology', ['hex:topology']], ['/api/monitor/problems', ['hex:problems']], ['/api/monitor/weekly', ['hex:weekly']],
  ['/api/monitor/rules', ['hex:alertRules']], ['/api/monitor/runbooks', ['hex:runbooks']], ['/api/monitor/routing', ['hex:routing']], ['/api/notify/channels', ['hex:channels']],
  ['/api/discovery', ['hex:discovery']], ['/api/services', ['hex:services']], ['/api/status', ['hex:statusPage']], ['/api/jobs', ['hex:jobs']],
  ['/api/synthetics', ['hex:synthetics', 'hex:freshness']], ['/api/versions', ['hex:versions']], ['/api/monitor/dependencies', ['hex:dependencies']], ['/api/hex/health', ['hex:hexHealth']],
  ['/api/admin/users', ['admin:users']], ['/api/admin/microsoft', ['admin:microsoft']], ['/api/admin/activity', ['admin:activity']], ['/api/admin/look', ['admin:look']],
  ['/api/reports', ['admin:rpt', 'admin:rptBuild', 'admin:rptSched', 'admin:rptRuns']], ['/api/workflows', ['admin:wf']], ['/api/automations', ['admin:auto']],
  ['/api/import', ['admin:imp', 'admin:impFormats', 'admin:impTpl', 'admin:impHist']],
];
/** For a request: the page it belongs to, if every page it serves is off for this person. */
export async function closedFor(req) {
  const url = req.url.split('?')[0];
  const hit = API.find(([p]) => url === p || url.startsWith(`${p}/`));
  if (!hit || !req.user) return null;
  const off = await offFor(req.user);
  return hit[1].every((k) => off.has(`page:${k}`)) ? hit[1][0] : null;
}

// Dex's lookups and the page each one reads
const TOOL_PAGE = { open_problems: 'hex:problems', recent_logs: 'hex:search', security_signals: 'hex:security', config_drift: 'hex:drift', maintenance: 'hex:maint',
  tuning_advice: 'hex:tuning', on_call: 'hex:oncall', expiry_dates: 'hex:expiries', keyring: 'hex:keyring', agents_status: 'hex:monAgents',
  database_summary: 'hex:monitor', top_queries: 'hex:monitor', what_changed: 'hex:monitor', capacity: 'hex:monitor', items_to_check: 'hex:monitor' };
export async function toolsOffFor(user) {
  const off = await offFor(user);
  return new Set(Object.entries(TOOL_PAGE).filter(([, p]) => off.has(`page:${p}`)).map(([t]) => t));
}

// ----------------------------------------------------------------------- the admin page's API
export default async function featureRoutes(app) {
  app.get('/api/admin/features', { preHandler: requireAdmin }, async () => {
    const R = await rules();
    const people = await many(`SELECT u.id, u.name, u.email, u.is_admin, coalesce(x.role, CASE WHEN u.is_admin THEN 'dba' END) AS hex_role
      FROM users u LEFT JOIN user_access x ON x.user_id = u.id AND x.area = 'hex' WHERE u.status = 'active' ORDER BY u.name`);
    return { tree: featureTree(), roles: ROLES, rules: R,
      people: people.map((p) => ({ id: p.id, name: p.name, email: p.email, isAdmin: p.is_admin, role: p.hex_role && p.hex_role !== 'none' ? p.hex_role : null, overrides: Object.keys(R.user[p.id] || {}).length })) };
  });
  // what one person ends up with: every key on or off, and which level decided it
  app.get('/api/admin/features/for/:id', { preHandler: requireAdmin }, async (req) => {
    const u = await one('SELECT * FROM users WHERE id = $1', [req.params.id]).catch(() => null);
    if (!u) throw notFound('There’s no one with that id.');
    const access = await accessFor(u), R = await rules(), who = whoOf(u, access);
    const keys = featureTree().flatMap((t) => [t.key, ...t.groups.flatMap((g) => [g.key, ...g.pages.map((p) => p.key)])]);
    const off = await offFor(u, access);
    return { role: who.role, isAdmin: who.isAdmin, canOpen: { hex: !!access.hex, admin: !!access.admin }, decided: Object.fromEntries(keys.map((k) => [k, { ...decide(R, k, who), shown: !off.has(k) }])) };
  });
  app.put('/api/admin/features', { preHandler: requireAdmin }, async (req) => {
    const b = parse(z.object({ scope: z.enum(['all', 'role', 'user']), id: z.string().max(60).default(''),
      changes: z.array(z.object({ key: z.string().max(120), on: z.boolean().nullable() })).min(1).max(400) }), req.body);
    if (b.scope === 'all') b.id = '';
    if (b.scope === 'role' && !ROLES.some(([r]) => r === b.id)) throw badRequest('Choose viewers, analysts, DBAs or admins.');
    let who = 'everyone';
    if (b.scope === 'user') { const u = await one('SELECT name FROM users WHERE id = $1', [b.id]).catch(() => null); if (!u) throw badRequest('There’s no one with that id.'); who = u.name; }
    if (b.scope === 'role') who = ROLES.find(([r]) => r === b.id)[1].toLowerCase();
    const known = new Set(featureTree().flatMap((t) => [t.key, ...t.groups.flatMap((g) => [g.key, ...g.pages.map((p) => p.key)])]));
    for (const c of b.changes) if (!known.has(c.key)) throw badRequest(`“${c.key}” isn’t something that can be switched.`);
    for (const c of b.changes) {
      if (c.on === null) await q('DELETE FROM feature_rules WHERE scope = $1 AND scope_id = $2 AND key = $3', [b.scope, b.id, c.key]);
      else await q(`INSERT INTO feature_rules (scope, scope_id, key, on_off, updated_by) VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (scope, scope_id, key) DO UPDATE SET on_off = $4, updated_by = $5, updated_at = now()`, [b.scope, b.id, c.key, c.on, req.user.id]);
    }
    forgetRules();
    const say = (c) => `${c.key.replace(/^(tab|group|page):/, '').replace(/^(hex|admin):/, '')} ${c.on === null ? 'back to the level above' : c.on ? 'on' : 'off'}`;
    await logActivity(req, 'Admin', 'Switched features', `For ${who}: ${b.changes.slice(0, 6).map(say).join(', ')}${b.changes.length > 6 ? ` and ${b.changes.length - 6} more` : ''}`);
    return { ok: true };
  });
}

/** A switched-off page's own API answers 403 for that person (added to every signed-in route in app.js). */
export async function featureGate(req) {
  if (!req.user || !req.url.startsWith('/api/') || req.url.startsWith('/api/admin/features')) return;
  const page = await closedFor(req);
  if (page) { const e = new Error('An admin has switched this part of Hex off for you.'); e.statusCode = 403; throw e; }
}
