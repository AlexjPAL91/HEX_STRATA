// Team spaces. A team is a user group; its databases are the ones it owns (owner group), and it can have its own alert
// rules and dashboards. Anyone can switch to a team's space to see only that team's things. An admin can make a team
// restricted: its members (other than admins) then only ever see their team's databases, rules and dashboards.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, forbidden } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';

/** The teams a person is in, and whether any of them restricts what they see. */
export async function teamsOf(user) {
  const rows = await many(`SELECT g.id, g.name, coalesce(t.restricted, false) AS restricted FROM user_group_members m JOIN user_groups g ON g.id = m.group_id
    LEFT JOIN mon_teams t ON t.group_id = g.id WHERE m.user_id = $1`, [user.id]);
  return { teams: rows, restricted: !user.is_admin && rows.some((r) => r.restricted) };
}

/** What a person may see at all: null for everything, or the ids of their restricted teams' databases. */
export async function allowedTargets(user) {
  const { teams, restricted } = await teamsOf(user);
  if (!restricted) return null;
  const ids = teams.filter((t) => t.restricted).map((t) => t.id);
  return (await many('SELECT id FROM mon_targets WHERE owner_group = ANY($1)', [ids])).map((r) => r.id);
}

/** What to show on a page: what they may see, narrowed to the space they've switched to (if any). Cached per request. */
export async function scopeFor(req) {
  if (req._hexScope !== undefined) return req._hexScope;
  const allowed = await allowedTargets(req.user);
  const space = (await one('SELECT space FROM mon_user_prefs WHERE user_id = $1', [req.user.id]))?.space || null;
  let scope = allowed;
  if (space) {
    const mine = (await many('SELECT id FROM mon_targets WHERE owner_group = $1', [space])).map((r) => r.id);
    scope = allowed ? mine.filter((id) => allowed.includes(id)) : mine;
  }
  req._hexScope = scope;
  req._hexSpace = space;
  return scope;
}
/** Refuse a database the person may not see (restriction only; switching space never hides a page you open directly). */
export async function assertTarget(req, targetId) {
  const allowed = await allowedTargets(req.user);
  if (allowed && !allowed.includes(Number(targetId))) throw notFound('There’s no monitored database with that number.');
}
export const inScope = (scope, id) => !scope || scope.includes(Number(id));

/** Rules and dashboards a team space shows: its own, plus everyone's (team_id empty) unless the person is restricted. */
export async function teamFilter(req) {
  const { teams, restricted } = await teamsOf(req.user);
  await scopeFor(req);
  const space = req._hexSpace;
  const mine = restricted ? teams.filter((t) => t.restricted).map((t) => t.id) : null;
  return { space, restrictedTeams: mine };
}

export default async function spaceRoutes(app, { member, dba }) {
  app.get('/api/spaces', { preHandler: member }, async (req) => {
    const { teams, restricted } = await teamsOf(req.user);
    const scope = await scopeFor(req);
    const groups = await many(`SELECT g.id, g.name, coalesce(t.restricted, false) AS restricted, coalesce(t.colour, '') AS colour, coalesce(t.about, '') AS about,
        (SELECT count(*)::int FROM mon_targets x WHERE x.owner_group = g.id) AS dbs,
        (SELECT count(*)::int FROM mon_rules r WHERE r.team_id = g.id) AS rules,
        (SELECT count(*)::int FROM dash_dashboards d WHERE d.team_id = g.id) AS dashboards,
        (SELECT count(*)::int FROM mon_incidents i JOIN mon_targets x ON x.id = i.target_id WHERE x.owner_group = g.id AND i.status <> 'resolved') AS open,
        (SELECT count(*)::int FROM user_group_members m WHERE m.group_id = g.id) AS members
      FROM user_groups g LEFT JOIN mon_teams t ON t.group_id = g.id ORDER BY g.name`);
    const visible = restricted ? groups.filter((g) => teams.some((t) => t.restricted && t.id === g.id)) : groups;
    return { space: req._hexSpace, restricted, myTeams: teams.map((t) => t.id), scopeCount: scope ? scope.length : null, teams: visible.filter((g) => g.dbs || g.rules || g.dashboards || teams.some((t) => t.id === g.id) || req.user.is_admin) };
  });

  app.put('/api/me/space', { preHandler: member }, async (req) => {
    const b = parse(z.object({ space: z.string().uuid().nullable() }), req.body);
    const { teams, restricted } = await teamsOf(req.user);
    if (b.space && restricted && !teams.some((t) => t.restricted && t.id === b.space)) throw forbidden('You can only switch to your own team’s space.');
    if (b.space && !(await one('SELECT 1 FROM user_groups WHERE id = $1', [b.space]))) throw notFound('No such team.');
    await q(`INSERT INTO mon_user_prefs (user_id, space) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET space = $2, updated_at = now()`, [req.user.id, b.space]);
    return { space: b.space };
  });

  app.put('/api/spaces/:id', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins can change who a team space restricts.');
    const b = parse(z.object({ restricted: z.boolean(), colour: z.string().max(20).default(''), about: z.string().max(300).default('') }), req.body);
    const g = await one('SELECT id, name FROM user_groups WHERE id = $1', [req.params.id]);
    if (!g) throw notFound('No such team.');
    await q(`INSERT INTO mon_teams (group_id, restricted, colour, about) VALUES ($1, $2, $3, $4) ON CONFLICT (group_id) DO UPDATE SET restricted = $2, colour = $3, about = $4`, [g.id, b.restricted, b.colour, b.about]);
    await logActivity(req, 'Hex', b.restricted ? 'Restricted a team space' : 'Changed a team space', g.name);
    return { ok: true };
  });
}
