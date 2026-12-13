// SLOs: a tier per database with availability and response-time targets over a rolling window, error budgets,
// burn rates (fed to alert rules), and how each budget has been used day by day.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';

const HOUR = 3600e3, DAY = 86400e3;
// the user's choice: tiered defaults, each editable under Monitoring › SLOs
export const DEFAULT_TIERS = {
  1: { name: 'Tier 1: business critical', avail: 99.95, latencyMs: 250, latencyPct: 95, days: 30, examples: 'Orders, billing, ERP' },
  2: { name: 'Tier 2: important', avail: 99.9, latencyMs: 500, latencyPct: 95, days: 30, examples: 'Internal apps, reporting' },
  3: { name: 'Tier 3: everything else', avail: 99.5, latencyMs: 1000, latencyPct: 95, days: 30, examples: 'Test, sandboxes, archives' },
};
export async function sloSettings() {
  const v = (await one("SELECT value FROM app_settings WHERE key = 'slo'"))?.value || {};
  const tiers = Object.fromEntries(Object.entries(DEFAULT_TIERS).map(([k, d]) => [k, { ...d, ...(v.tiers?.[k] || {}) }]));
  return { tiers, defaultTier: v.defaultTier || 2, maintenanceCounts: !!v.maintenanceCounts };
}
export const tierOf = (t, S) => S.tiers[t.options?.tier] ? Number(t.options.tier) : S.defaultTier;

/** Count one check toward its database's SLO, then return the burn rates for the alert rules. */
export async function countCheck(t, at, metrics, error, opts = {}) {
  const S = opts.settings || await sloSettings(), tier = S.tiers[tierOf(t, S)];
  let excluded = false;
  if (!S.maintenanceCounts) {
    const { activeFor } = await import('./maintenance.js');
    excluded = (await activeFor(t, at).catch(() => [])).some((a) => !a.inGrace); // the window itself, not its grace
  }
  const up = !error && Number(metrics.up) === 1, fast = up && Number(metrics.response_ms) <= tier.latencyMs;
  const hour = new Date(Math.floor(at.getTime() / HOUR) * HOUR);
  await q(`INSERT INTO mon_slo_hours (target_id, hour, total, good_up, good_fast, excluded) VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (target_id, hour) DO UPDATE SET total = mon_slo_hours.total + $3, good_up = mon_slo_hours.good_up + $4, good_fast = mon_slo_hours.good_fast + $5, excluded = mon_slo_hours.excluded + $6`,
    [t.id, hour, excluded ? 0 : 1, excluded ? 0 : up ? 1 : 0, excluded ? 0 : fast ? 1 : 0, excluded ? 1 : 0]);
  return burnRates(t.id, at, tier);
}
/** Burn rate over the last hour and six hours: the share of bad checks, divided by the share the SLO allows. */
export async function burnRates(targetId, at, tier) {
  const sums = async (h) => one(`SELECT coalesce(sum(total), 0)::int AS total, coalesce(sum(good_up), 0)::int AS up, coalesce(sum(good_fast), 0)::int AS fast
    FROM mon_slo_hours WHERE target_id = $1 AND hour > $2 AND hour <= $3`, [targetId, new Date(at.getTime() - h * HOUR), at]);
  const burn = (s) => {
    if (s.total < 10) return null; // too few checks to say
    const a = ((s.total - s.up) / s.total) / ((100 - tier.avail) / 100);
    const l = s.up ? ((s.up - s.fast) / s.up) / ((100 - tier.latencyPct) / 100) : 0;
    return Math.max(a, l);
  };
  const [h1, h6] = await Promise.all([sums(1), sums(6)]);
  return { slo_burn_1h: burn(h1), slo_burn_6h: burn(h6) };
}

/** Each database's SLOs over its window: attainment, budget left, a daily burn-down, and when the budget runs out at the recent pace. */
export async function sloView({ targetId = null, now = new Date() } = {}) {
  const S = await sloSettings();
  const ts = await many(`SELECT * FROM mon_targets WHERE ($1::int IS NULL OR id = $1) ORDER BY name`, [targetId]);
  const out = [];
  for (const t of ts) {
    const tn = tierOf(t, S), tier = S.tiers[tn], from = new Date(now.getTime() - tier.days * DAY);
    const rows = await many(`SELECT date_trunc('day', hour) AS day, sum(total)::int AS total, sum(good_up)::int AS up, sum(good_fast)::int AS fast, sum(excluded)::int AS excluded
      FROM mon_slo_hours WHERE target_id = $1 AND hour >= $2 GROUP BY 1 ORDER BY 1`, [t.id, from]);
    const tot = rows.reduce((a, r) => ({ total: a.total + r.total, up: a.up + r.up, fast: a.fast + r.fast, excluded: a.excluded + r.excluded }), { total: 0, up: 0, fast: 0, excluded: 0 });
    // the budget is the bad checks the target allows over a whole window; Hex assumes the same pace of checks for the days it hasn't seen yet
    const span = rows.length ? Math.max(1, (now - new Date(rows[0].day)) / DAY) : 0;
    const perDay = span ? tot.total / Math.min(span, tier.days) : 0;
    const expected = perDay * tier.days;
    const budget = (kind) => {
      const target = kind === 'avail' ? tier.avail : tier.latencyPct;
      const good = kind === 'avail' ? tot.up : tot.fast, base = kind === 'avail' ? tot.total : tot.up;
      const allowed = (kind === 'avail' ? expected : expected * (base / Math.max(1, tot.total))) * (100 - target) / 100;
      const bad = base - good;
      let left = allowed;
      const days = rows.map((r) => { const b = kind === 'avail' ? r.total - r.up : r.up - r.fast; left -= b;
        return { day: r.day, sli: (kind === 'avail' ? r.total : r.up) ? (100 * (kind === 'avail' ? r.up : r.fast)) / (kind === 'avail' ? r.total : r.up) : null, bad: b, leftPct: allowed ? (100 * left) / allowed : null }; });
      const recent = rows.filter((r) => new Date(r.day) > new Date(now.getTime() - 7 * DAY)).reduce((a, r) => a + (kind === 'avail' ? r.total - r.up : r.up - r.fast), 0) / Math.min(7, Math.max(1, span));
      const remaining = allowed - bad;
      return { target, sli: base ? (100 * good) / base : null, bad, allowed: Math.round(allowed * 10) / 10, leftPct: allowed ? (100 * remaining) / allowed : null,
        runsOutInDays: remaining > 0 && recent > 0 ? remaining / recent : remaining <= 0 ? 0 : null, days };
    };
    const avail = budget('avail'), latency = budget('latency');
    const worst = Math.min(avail.leftPct ?? 100, latency.leftPct ?? 100);
    const soon = [avail.runsOutInDays, latency.runsOutInDays].filter((x) => x !== null && x > 0).sort((a, b) => a - b)[0];
    const status = !tot.total ? 'no_data' : worst <= 0 ? 'exhausted' : worst < 25 || (soon !== undefined && soon < 7) ? 'at_risk' : 'healthy';
    out.push({ id: t.id, name: t.name, engine: t.engine, sample: t.mode === 'sample', tier: tn, tierName: tier.name, days: tier.days, latencyMs: tier.latencyMs,
      checks: tot.total, excluded: tot.excluded, coveredDays: Math.min(tier.days, Math.round(span * 10) / 10), status, avail, latency });
  }
  return { settings: S, items: out };
}

const tierBody = z.object({ name: z.string().trim().min(2).max(80), avail: z.coerce.number().min(90).max(99.999), latencyMs: z.coerce.number().int().min(5).max(60000),
  latencyPct: z.coerce.number().min(50).max(99.99), days: z.coerce.number().int().min(7).max(90), examples: z.string().max(120).default('') });

export default async function sloRoutes(app, { member, dba }) {
  app.get('/api/slo', { preHandler: member }, async () => sloView());
  app.get('/api/slo/:id', { preHandler: member }, async (req) => {
    const v = await sloView({ targetId: Number(req.params.id) || 0 });
    if (!v.items.length) throw notFound();
    return { settings: v.settings, item: v.items[0] };
  });
  app.put('/api/slo/settings', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ tiers: z.object({ 1: tierBody, 2: tierBody, 3: tierBody }), defaultTier: z.coerce.number().int().min(1).max(3), maintenanceCounts: z.boolean() }), req.body);
    await q(`INSERT INTO app_settings (key, value, updated_by) VALUES ('slo', $1, $2) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now(), updated_by = $2`, [JSON.stringify(b), req.user.id]);
    await logActivity(req, 'Hex', 'Changed the SLO targets', `${b.tiers[1].avail}% / ${b.tiers[2].avail}% / ${b.tiers[3].avail}%`);
    return sloSettings();
  });
  app.put('/api/monitor/targets/:id/tier', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ tier: z.coerce.number().int().min(1).max(3) }), req.body);
    const t = await one("UPDATE mon_targets SET options = options || jsonb_build_object('tier', $2::int) WHERE id = $1 RETURNING name", [Number(req.params.id) || 0, b.tier]);
    if (!t) throw notFound();
    await logActivity(req, 'Hex', 'Changed a database’s SLO tier', `${t.name}: tier ${b.tier}`);
    return { ok: true };
  });
}
