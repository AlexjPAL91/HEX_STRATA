// Sample SLO history: 30 days of hourly check counts for the sample databases, following their scripted trouble.
import { q } from '../db.js';

const HOUR = 3600e3, DAY = 86400e3;
const TIERS = { 'orders-prod': 1, 'billing-pg': 1, 'orders-replica': 2, 'Axis app (sample)': 2, 'inventory-pg': 2 };
// a small, repeatable wobble so the bars don't look drawn with a ruler
const rnd = (seed) => { const x = Math.sin(seed * 12.9898) * 43758.5453; return x - Math.floor(x); };

export async function loadSlo(targets, now = Date.now()) {
  const last = Math.floor(now / HOUR) * HOUR; // the current hour fills in live
  for (const [t, name] of targets) {
    if (!TIERS[name]) continue;
    await q("UPDATE mon_targets SET options = options || jsonb_build_object('tier', $2::int) WHERE id = $1", [t.id, TIERS[name]]);
    const rows = [];
    for (let h = last - 30 * DAY; h < last; h += HOUR) {
      const hr = new Date(h).getUTCHours(), ago = (now - h) / HOUR, n = rnd(t.id * 1e5 + h / HOUR);
      let total = 60, up = 60, slow = n < 0.3 ? 1 : 0, excluded = 0;
      if (name === 'orders-prod') {
        if (hr % 3 === 0) slow += 7; // the lock storm at :10 every third hour
        if (ago > 18 * 24 && ago <= 18 * 24 + 1) up -= 4; // a four-minute outage 18 days ago
      }
      if (name === 'billing-pg') {
        if (hr % 4 === 0) slow += 8; // the full-table read at :35 every fourth hour
        if (ago <= 20) slow += 12; // slower since billing-service v2.3
      }
      if (name === 'inventory-pg') {
        if (ago > 12 * 24 && ago <= 12 * 24 + 1) up -= 25; // an unplanned outage, 25 minutes
        if (ago > 5 * 24 - 2 && ago <= 5 * 24) { excluded = 60; total = 0; up = 0; } // the storage migration window: left out
      }
      if (name === 'orders-replica' && ago > 9 * 24 && ago <= 9 * 24 + 1) up -= 6;
      const fast = Math.max(0, up - Math.min(slow, up));
      rows.push([h, total, up, fast, excluded]);
    }
    await q(`INSERT INTO mon_slo_hours (target_id, hour, total, good_up, good_fast, excluded)
      SELECT $1, to_timestamp(h / 1000.0), tt, u, f, e FROM unnest($2::float8[], $3::int[], $4::int[], $5::int[], $6::int[]) AS x(h, tt, u, f, e)
      ON CONFLICT (target_id, hour) DO NOTHING`, [t.id, rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map((r) => r[3]), rows.map((r) => r[4])]);
  }
}
