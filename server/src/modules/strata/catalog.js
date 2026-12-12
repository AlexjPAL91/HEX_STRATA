// The Strata database described from PostgreSQL's own catalog: tables, columns, keys and links,
// each table matched to the area or module whose migration created it.
import fs from 'node:fs';
import { many, one, q } from '../../db.js';
import { listMigrations } from '../../migrate.js';
import { MODULES, moduleById, allDatasets } from '../registry.js';

let owners = null;
/** table name → { area, note } from the CREATE TABLE statements in every migration, with the comment above each. */
export function tableOwners() {
  if (owners) return owners;
  owners = {};
  for (const m of listMigrations()) {
    const area = m.id.split('/')[0];
    const lines = fs.readFileSync(m.file, 'utf8').split('\n');
    lines.forEach((ln, i) => {
      const mt = ln.match(/^\s*CREATE TABLE (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)/i);
      if (!mt) return;
      const notes = [];
      for (let j = i - 1; j >= 0 && /^\s*--/.test(lines[j]); j--) notes.unshift(lines[j].replace(/^\s*--\s?/, ''));
      owners[mt[1].toLowerCase()] = { area, note: notes.join(' ').replace(/\s+/g, ' ').trim() };
    });
  }
  return owners;
}

/** Names and links for each area, platform first, then the selector's order. */
export function areaList() {
  return [{ id: 'platform', name: 'Platform' }, ...MODULES.map((m) => ({ id: m.id, name: m.name }))];
}

/** The page that shows a table, if one does. */
function pageFor(table) {
  for (const ds of allDatasets()) {
    const t = ds.editable?.table || (ds.sql && (ds.sql.match(/\bFROM\s+([a-z_][a-z0-9_]*)/i) || [])[1]);
    if (t !== table) continue;
    const m = moduleById(ds.area), pg = Object.entries(m.pages || {}).find(([, p]) => p.dataset === ds.id)?.[0];
    if (pg) return { link: `/${ds.area}/${pg}`, dataset: ds.name, editable: !!ds.editable };
  }
  return null;
}

let cache = null, cacheAt = 0;
/** Every table with its columns, keys, links and size. Exact row counts for tables under 200,000 rows. Cached for a minute. */
export async function catalog({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cacheAt < 60e3) return cache;
  const own = tableOwners();
  const tabs = await many(`SELECT c.oid::int AS oid, c.relname AS name, c.reltuples::bigint AS est, pg_total_relation_size(c.oid)::bigint AS size,
      coalesce(s.n_live_tup, 0)::bigint AS live, coalesce(s.n_dead_tup, 0)::bigint AS dead, coalesce(s.n_tup_ins, 0)::bigint AS ins,
      coalesce(s.n_tup_upd, 0)::bigint AS upd, coalesce(s.n_tup_del, 0)::bigint AS del, greatest(s.last_vacuum, s.last_autovacuum) AS vacuumed
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY c.relname`);
  const cols = await many(`SELECT a.attrelid::int AS oid, a.attnum AS num, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attrelid, a.attnum`);
  const cons = await many(`SELECT conrelid::int AS oid, confrelid::int AS ref, contype AS kind, conkey AS keys, confkey AS refkeys, conname AS name
    FROM pg_constraint WHERE contype IN ('p', 'f') AND connamespace = 'public'::regnamespace`);
  const byOid = new Map(tabs.map((t) => [t.oid, t]));
  const colName = (oid, num) => cols.find((c) => c.oid === oid && c.num === num)?.name;
  const tables = [];
  for (const t of tabs) {
    let rows = Number(t.est < 0 ? t.live : t.est);
    if (rows < 200000) rows = (await one(`SELECT count(*)::bigint AS n FROM "${t.name}"`)).n;
    const pk = cons.find((c) => c.oid === t.oid && c.kind === 'p');
    const pkCols = pk ? pk.keys.map((k) => colName(t.oid, k)) : [];
    const fkCols = new Set(cons.filter((c) => c.oid === t.oid && c.kind === 'f').flatMap((c) => c.keys.map((k) => colName(t.oid, k))));
    const o = own[t.name] || { area: 'platform', note: '' };
    tables.push({
      name: t.name, area: o.area, note: o.note, rows: Number(rows), size: Number(t.size), dead: Number(t.dead), live: Number(t.live),
      writes: { ins: Number(t.ins), upd: Number(t.upd), del: Number(t.del) }, vacuumed: t.vacuumed, page: pageFor(t.name),
      pk: pkCols,
      columns: cols.filter((c) => c.oid === t.oid).map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, pk: pkCols.includes(c.name), fk: fkCols.has(c.name) })),
    });
  }
  const links = cons.filter((c) => c.kind === 'f' && byOid.has(c.oid) && byOid.has(c.ref)).map((c) => ({
    from: byOid.get(c.oid).name, to: byOid.get(c.ref).name, name: c.name,
    cols: c.keys.map((k) => colName(c.oid, k)), refCols: c.refkeys.map((k) => colName(c.ref, k)),
  }));
  cache = { at: new Date().toISOString(), areas: areaList().filter((a) => tables.some((t) => t.area === a.id)), tables, links };
  cacheAt = Date.now();
  return cache;
}

/** Daily snapshot of every table's size and writes, for growth figures. */
export async function snapshotStats() {
  const c = await catalog({ fresh: true });
  for (const t of c.tables) await q(`INSERT INTO strata_table_stats (day, tbl, live_rows, inserts, updates, deletes, size_bytes) VALUES (current_date, $1, $2, $3, $4, $5, $6)
    ON CONFLICT (day, tbl) DO UPDATE SET live_rows = $2, inserts = $3, updates = $4, deletes = $5, size_bytes = $6`, [t.name, t.rows, t.writes.ins, t.writes.upd, t.writes.del, t.size]);
  const size = (await one('SELECT pg_database_size(current_database())::bigint AS s')).s;
  await q(`INSERT INTO strata_db_stats (day, size_bytes, tables, rows) VALUES (current_date, $1, $2, $3) ON CONFLICT (day) DO UPDATE SET size_bytes = $1, tables = $2, rows = $3`,
    [size, c.tables.length, c.tables.reduce((n, t) => n + t.rows, 0)]);
  return `${c.tables.length} tables recorded`;
}
