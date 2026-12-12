import { many } from '../db.js';
import { MODULES, moduleById } from '../modules/registry.js';
import { forbidden, notFound } from './errors.js';

/** What this person can open: { core: 'member', treasury: 'member', tidemark: 'admin', ... } */
export async function accessFor(user) {
  if (!user) return {};
  const rows = await many('SELECT area, role FROM user_access WHERE user_id = $1', [user.id]);
  const enabled = Object.fromEntries((await many('SELECT id, enabled FROM modules')).map((r) => [r.id, r.enabled]));
  const out = {};
  for (const m of MODULES) {
    if (m.kind === 'module' && enabled[m.id] === false) continue;
    if (m.id === 'core') { out.core = 'member'; continue; }
    if (m.id === 'admin') { if (user.is_admin) out.admin = 'admin'; continue; }
    const r = rows.find((x) => x.area === m.id);
    if (r && r.role !== 'none') out[m.id] = r.role;
    else if (user.is_admin && m.id === 'paldb' && !r) out[m.id] = 'dba'; // admins can always run Strata
    else if (m.everyone) out[m.id] = m.everyone;
  }
  return out;
}

/** Fastify preHandler: the person must be able to open this area or module (and, optionally, hold one of these roles). */
export const requireArea = (area, roles) => async (req) => {
  const m = moduleById(area);
  if (!m) throw notFound();
  const acc = req.access || (req.access = await accessFor(req.user));
  if (!acc[area]) throw forbidden(m.kind === 'module' ? `${m.name} is off, or you haven’t been given access to it.` : `You don’t have access to ${m.name}.`);
  if (roles && roles.indexOf(acc[area]) < 0) throw forbidden(`This needs the ${roles.join(' or ')} role in ${m.name}.`);
};

export const requireAdmin = async (req) => {
  if (!req.user?.is_admin) throw forbidden('Only admins can do this.');
};
