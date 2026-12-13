// How Hex looks for everyone: brand, the estate map, the table map and the Bedrock dashboard.
// Admins set it in Admin › Appearance; each person can still choose light or dark for themselves.
import { z } from 'zod';
import { one, q } from '../../db.js';
import { parse, forbidden } from '../../lib/errors.js';
import { logActivity } from '../../lib/activity.js';

export const SECTIONS = ['estate', 'tiles', 'attention', 'status', 'places', 'recent', 'pages'];
export const DEFAULT_LOOK = {
  brand: { name: 'Hex', tagline: 'by Strata', logo: null, scheme: 'hex', accent: null, mode: 'system', density: 'comfortable', logoColor: 'auto' },
  estate: { style: 'iso', colourBy: 'status', pipelines: true, canvas: 'dark', labels: 'full' },
  tables: { style: 'cards', columns: 6, links: 'straight' },
  dashboard: { sections: SECTIONS.map((id) => ({ id, on: true })), tiles: 'cards', chart: 'bars', columns: 2 },
};

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const schema = z.object({
  brand: z.object({
    name: z.string().trim().min(1).max(40), tagline: z.string().trim().max(60),
    logo: z.string().max(400_000).regex(/^data:image\/(png|jpeg|svg\+xml|webp|gif);base64,[A-Za-z0-9+/=]+$/).nullable(),
    scheme: z.enum(['hex', 'cyber', 'ultraviolet', 'synthwave', 'terminal', 'plasma', 'ion', 'acid', 'quantum', 'stealth', 'gold', 'harbour', 'graphite', 'plum', 'copper', 'blueprint', 'custom']), accent: hex.nullable(),
    mode: z.enum(['system', 'light', 'dark']), density: z.enum(['comfortable', 'compact']),
    // auto: keep the logo's own colours where they're readable on the top bar, shifted lighter or darker where they aren't; theme: always the scheme's colours; original: always green
    logoColor: z.enum(['auto', 'theme', 'original']).default('auto'),
  }).strict(),
  estate: z.object({
    style: z.enum(['iso', 'tiles', 'network', 'list']), colourBy: z.enum(['status', 'platform', 'zone']),
    pipelines: z.boolean(), canvas: z.enum(['dark', 'light']), labels: z.enum(['full', 'name', 'none']),
  }).strict(),
  tables: z.object({ style: z.enum(['cards', 'compact', 'diagram']), columns: z.number().int().min(0).max(20), links: z.enum(['straight', 'curved']) }).strict(),
  dashboard: z.object({
    sections: z.array(z.object({ id: z.enum(SECTIONS), on: z.boolean() }).strict()).length(SECTIONS.length)
      .refine((a) => new Set(a.map((x) => x.id)).size === SECTIONS.length, 'Each section once.'),
    tiles: z.enum(['cards', 'strip']), chart: z.enum(['bars', 'rings']), columns: z.union([z.literal(1), z.literal(2)]),
  }).strict(),
}).strict();

/** The saved look, with defaults filled in for anything never set. */
export async function getLook() {
  const row = await one("SELECT value FROM app_settings WHERE key = 'look'").catch(() => null);
  const v = row?.value || {};
  const out = {};
  for (const k of Object.keys(DEFAULT_LOOK)) out[k] = { ...DEFAULT_LOOK[k], ...(v[k] || {}) };
  // a section added in a later version shows up at the end
  const have = new Set(out.dashboard.sections.map((s) => s.id));
  out.dashboard.sections = [...out.dashboard.sections.filter((s) => SECTIONS.includes(s.id)), ...SECTIONS.filter((id) => !have.has(id)).map((id) => ({ id, on: true }))];
  return out;
}

/** GET /api/look is open before sign-in, so the sign-in page carries the brand. */
export async function lookPublic(app) {
  app.get('/api/look', async () => getLook());
}

export async function lookRoutes(app) {
  app.put('/api/admin/look', async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins can change how Hex looks.');
    const v = parse(schema, req.body);
    await q(`INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ('look', $1, now(), $2)
      ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now(), updated_by = $2`, [JSON.stringify(v), req.user.id]);
    await logActivity(req, 'Hex', 'Changed the appearance', v.brand.name, { estate: v.estate.style, tables: v.tables.style });
    return getLook();
  });
  app.delete('/api/admin/look', async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins can change how Hex looks.');
    await q("DELETE FROM app_settings WHERE key = 'look'");
    await logActivity(req, 'Hex', 'Reset the appearance to the defaults', 'Hex');
    return getLook();
  });
}
