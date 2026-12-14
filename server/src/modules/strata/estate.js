// Hex's estate map: every database in Hex › Databases, grouped by where it runs, with the pipelines between them,
// its backups and its table catalog. The map grows as rows are added to the Databases page.
// Catalogs: Hex's own database is read live; others come from a catalog a DBA loaded, or from the sample data.
import Papa from 'papaparse';
import { many, one, q } from '../../db.js';
import { badRequest } from '../../lib/errors.js';
import { toneOf } from '../generated/factory.js';
import { catalog } from './catalog.js';
import { SAMPLE_CATALOGS, expandSample } from './sample-catalogs.js';
import { estateStatus } from '../../monitor/routes.js';

const UNITS = { B: 0, KB: 1, MB: 2, GB: 3, TB: 4, PB: 5 };
/** "4.8 TB" → bytes; anything else (—, "8 tables", "Contractual") → null. */
export function sizeBytes(text) {
  const m = String(text || '').replace(/,/g, '').match(/([\d.]+)\s*(B|KB|MB|GB|TB|PB)\b/i);
  return m ? Math.round(Number(m[1]) * 1024 ** UNITS[m[2].toUpperCase()]) : null;
}

/** The zone a database sits in on the map, from its "Where" text. */
export function zoneOf(where) {
  const w = String(where || '').trim();
  if (!w || w === '—') return 'Not recorded';
  if (/on[- ]?prem/i.test(w)) return 'On premises';
  if (/azure/i.test(w)) return 'Azure';
  if (/\baws\b|amazon/i.test(w)) return 'AWS';
  if (/google|gcp/i.test(w)) return 'Google Cloud';
  if (/oracle cloud|\boci\b/i.test(w)) return 'Oracle Cloud';
  if (/atlas/i.test(w)) return 'MongoDB Atlas';
  if (/browser/i.test(w)) return 'This browser';
  return w.split(/[,+(]/)[0].trim();
}

/** The live database is this app's own: the estate row whose name starts with "Hex". */
export const isAxis = (name) => /^(hex|strata)\b/i.test(String(name || '').trim());

/** "MES Monterrey → PAL_DW" → { from, to, both }; null if the name has no arrow. */
export function ends(name) {
  const m = String(name || '').match(/^(.*?)\s*(→|↔|->|<->)\s*(.*)$/);
  return m ? { from: m[1].trim(), to: m[3].trim(), both: m[2] === '↔' || m[2] === '<->' } : null;
}

/** Find the database a pipeline end names: exact, or the name starts with it, or it starts with the name's first word. */
function matchDb(end, names) {
  const e = end.toLowerCase(), first = e.split(/\s+/)[0];
  return names.find((n) => n.toLowerCase() === e) || names.find((n) => e.startsWith(n.toLowerCase() + ' ')) ||
    (first.length >= 3 ? names.find((n) => n.toLowerCase().startsWith(first)) : null) || null;
}

/** A catalog for one database, in the table map's shape, or null when there is none. */
export async function catalogFor(name) {
  if (isAxis(name)) { const c = await catalog(); return { ...c, source: 'live' }; }
  const row = await one('SELECT source, tables, links, loaded_at, (SELECT name FROM users WHERE id = loaded_by) AS who FROM strata_catalogs WHERE database = $1', [name]);
  if (row) return shape({ tables: row.tables, links: row.links }, row.source, row.loaded_at, row.who);
  if (SAMPLE_CATALOGS[name]) return shape(expandSample(SAMPLE_CATALOGS[name]), 'sample', null, null);
  return null;
}

/** Stored tables and links → the table map's { areas, tables, links }: schemas become areas, names made unique across schemas. */
function shape({ tables, links }, source, at, who) {
  const count = {};
  for (const t of tables) count[t.name] = (count[t.name] || 0) + 1;
  const key = (schema, name) => (count[name] > 1 ? `${schema}.${name}` : name);
  const schemas = [...new Set(tables.map((t) => t.schema))];
  const known = new Set(tables.map((t) => key(t.schema, t.name)));
  const out = tables.map((t) => ({
    name: key(t.schema, t.name), area: t.schema, note: t.note || '', rows: Number(t.rows) || 0, size: Number(t.size) || 0, dead: 0, live: 0,
    writes: null, vacuumed: null, page: null, pk: t.columns.filter((c) => c.pk).map((c) => c.name), columns: t.columns,
  }));
  const ls = links.map((l) => ({ from: key(l.fromSchema, l.fromTable), to: key(l.toSchema, l.toTable), name: `${l.fromTable}.${l.fromCols.join('_')}`, cols: l.fromCols, refCols: l.toCols, kind: l.kind || 'fk' }))
    .filter((l) => known.has(l.from) && known.has(l.to));
  return { at: at || null, source, loadedBy: who, areas: schemas.map((s) => ({ id: s, name: s })), tables: out, links: ls };
}

/** Everything the estate map draws. */
export async function estate() {
  const dbs = await many('SELECT id, database, platform, runs, size, where_, status FROM str_dbestate ORDER BY id');
  const pipes = await many('SELECT id, pipeline, how, schedule, last_run, lag, status FROM str_dbpipes ORDER BY id').catch(() => []);
  const backups = await many('SELECT database, backup_method, last_backup, rpo_target_actual, rto_target, last_restore_test, status FROM str_dbbackups ORDER BY id').catch(() => []);
  const loaded = Object.fromEntries((await many('SELECT database, source, loaded_at, jsonb_array_length(tables) AS t, jsonb_array_length(links) AS l FROM strata_catalogs')).map((r) => [r.database, r]));
  const names = dbs.map((d) => d.database);
  const externals = new Map();
  const pipelines = pipes.map((p) => {
    const e = ends(p.pipeline); if (!e) return null;
    const side = (x) => { const db = matchDb(x, names); if (!db && !externals.has(x)) externals.set(x, { name: x }); return db ? { db } : { ext: x }; };
    return { id: p.id, name: p.pipeline, from: side(e.from), to: side(e.to), both: e.both, how: p.how, schedule: p.schedule, lastRun: p.last_run, lag: p.lag, status: p.status, tone: toneOf(p.status), link: `/hex/dbPipes/${p.id}` };
  }).filter(Boolean);
  // the keys that protect each pipeline (SFTP, PGP, certificates), from the Keyring
  const keys = await (await import('../../monitor/keyring.js')).keysByPipe().catch(() => ({}));
  for (const p of pipelines) p.keys = keys[p.id] || [];
  let live = null;
  const databases = [];
  const mon = await estateStatus().catch(() => ({}));
  // a monitored database's live state wins over its recorded status when it is worse
  const LIVE = { down: ['bad', 'Down'], critical: ['bad', 'Critical alert'], warning: ['warn', 'Alert open'], ok: ['ok', 'Up'], paused: [null, 'Paused'], unknown: [null, 'Waiting'] };
  const RANK = { bad: 0, warn: 1, ok: 2, done: 3 };
  for (const d of dbs) {
    const b = backups.find((x) => x.database === d.database);
    let cat = null;
    if (isAxis(d.database)) { live = live || (await catalog()); cat = { source: 'live', tables: live.tables.length, links: live.links.length }; }
    else if (loaded[d.database]) cat = { source: loaded[d.database].source, tables: loaded[d.database].t, links: loaded[d.database].l, at: loaded[d.database].loaded_at };
    else if (SAMPLE_CATALOGS[d.database]) { const s = expandSample(SAMPLE_CATALOGS[d.database]); cat = { source: 'sample', tables: s.tables.length, links: s.links.length }; }
    const touching = pipelines.filter((p) => p.from.db === d.database || p.to.db === d.database);
    databases.push({
      id: d.id, name: d.database, platform: d.platform, runs: d.runs, size: d.size, sizeBytes: sizeBytes(d.size), where: d.where_, zone: zoneOf(d.where_),
      ...((m) => { const recorded = toneOf(d.status); if (!m) return { status: d.status, tone: recorded, live: null };
        const [lt, ll] = LIVE[m.status]; const worse = lt && RANK[lt] < RANK[recorded];
        return { status: worse ? ll : d.status, tone: worse ? lt : recorded, live: { status: m.status, label: ll, open: m.open, link: `/hex/monDb/${m.target}` } }; })(mon[d.id]),
      link: `/hex/dbEstate/${d.id}`, catalog: cat,
      backup: b ? { method: b.backup_method, last: b.last_backup, rpo: b.rpo_target_actual, rto: b.rto_target, test: b.last_restore_test, status: String(b.status || '').trim(), tone: toneOf(b.status) } : null,
      pipes: { in: touching.filter((p) => p.to.db === d.database || (p.both && p.from.db === d.database)).length, out: touching.filter((p) => p.from.db === d.database || (p.both && p.to.db === d.database)).length, bad: touching.filter((p) => p.tone === 'bad').length },
    });
  }
  const zones = [...new Set(databases.map((d) => d.zone))].map((z) => ({ name: z, count: databases.filter((d) => d.zone === z).length }));
  return { at: new Date().toISOString(), databases, zones, externals: [...externals.values()], pipelines };
}

const COLS = ['table_schema', 'table_name', 'column_name', 'data_type'];
/**
 * Load a database's catalog from the rows of the catalog query (CSV or JSON): one row per column with
 * table_schema, table_name, column_name, data_type and, where they apply, is_pk, ref_schema, ref_table, ref_column,
 * link_kind (fk or lookup), row_count, size_bytes and table_note.
 */
export async function loadCatalog(database, text, userId) {
  const t = String(text || '').trim();
  if (!t) throw badRequest('The file is empty.');
  let rows;
  if (/^[[{]/.test(t)) {
    try { rows = JSON.parse(t); } catch { throw badRequest('That isn’t valid JSON.'); }
    if (!Array.isArray(rows)) rows = rows.rows || rows.items || [];
  } else rows = Papa.parse(t, { header: true, skipEmptyLines: true, transformHeader: (h) => h.trim().toLowerCase() }).data;
  rows = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim().toLowerCase(), v === null || v === undefined ? '' : String(v).trim()])));
  const missing = COLS.filter((c) => !rows.length || !(c in rows[0]));
  if (missing.length) throw badRequest(`The file needs these columns: ${missing.join(', ')}. Use the catalog query for your platform.`);
  if (rows.length > 200000) throw badRequest('That’s more than 200,000 columns. Load one schema at a time.');
  const yes = (v) => /^(1|t|true|y|yes|pk|p)$/i.test(v || '');
  const tables = new Map(), links = new Map();
  for (const r of rows) {
    if (!r.table_name || !r.column_name) continue;
    const schema = r.table_schema || 'default', k = `${schema}.${r.table_name}`;
    if (!tables.has(k)) tables.set(k, { schema, name: r.table_name, rows: Number(r.row_count) || 0, size: Number(r.size_bytes) || 0, note: r.table_note || '', columns: [] });
    const tb = tables.get(k);
    if (tb.columns.some((c) => c.name === r.column_name)) continue;
    const kind = r.ref_table ? (/lookup/i.test(r.link_kind) ? 'lookup' : 'fk') : null;
    tb.columns.push({ name: r.column_name, type: r.data_type, pk: yes(r.is_pk), fk: kind === 'fk', lookup: kind === 'lookup', notnull: yes(r.is_pk) || /^(no|false|0|n)$/i.test(r.is_nullable || '') });
    if (kind) {
      const to = `${r.ref_schema || schema}.${r.ref_table}`, lk = `${k}>${to}`;
      if (!links.has(lk)) links.set(lk, { fromSchema: schema, fromTable: r.table_name, fromCols: [], toSchema: r.ref_schema || schema, toTable: r.ref_table, toCols: [], kind });
      links.get(lk).fromCols.push(r.column_name); links.get(lk).toCols.push(r.ref_column || r.column_name);
    }
  }
  if (!tables.size) throw badRequest('No tables found in the file.');
  const T = [...tables.values()], L = [...links.values()];
  await q(`INSERT INTO strata_catalogs (database, source, tables, links, loaded_at, loaded_by) VALUES ($1, 'loaded', $2, $3, now(), $4)
    ON CONFLICT (database) DO UPDATE SET source = 'loaded', tables = $2, links = $3, loaded_at = now(), loaded_by = $4`, [database, JSON.stringify(T), JSON.stringify(L), userId]);
  return { tables: T.length, columns: T.reduce((n, x) => n + x.columns.length, 0), links: L.length };
}

/** The query a DBA runs on each platform to produce the catalog file. */
export const CATALOG_QUERIES = {
  postgres: `-- PostgreSQL: run in psql or any client, save the result as CSV
SELECT n.nspname AS table_schema, c.relname AS table_name, a.attname AS column_name, format_type(a.atttypid, a.atttypmod) AS data_type,
  CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS is_nullable,
  EXISTS (SELECT 1 FROM pg_constraint p WHERE p.conrelid = c.oid AND p.contype = 'p' AND a.attnum = ANY (p.conkey)) AS is_pk,
  rn.nspname AS ref_schema, rc.relname AS ref_table, ra.attname AS ref_column,
  greatest(c.reltuples, 0)::bigint AS row_count, pg_total_relation_size(c.oid) AS size_bytes, obj_description(c.oid, 'pg_class') AS table_note
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
LEFT JOIN LATERAL (SELECT f.confrelid, f.confkey[array_position(f.conkey, a.attnum)] AS refnum FROM pg_constraint f
  WHERE f.conrelid = c.oid AND f.contype = 'f' AND a.attnum = ANY (f.conkey) LIMIT 1) fk ON true
LEFT JOIN pg_class rc ON rc.oid = fk.confrelid LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
LEFT JOIN pg_attribute ra ON ra.attrelid = fk.confrelid AND ra.attnum = fk.refnum
WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
ORDER BY 1, 2, a.attnum;`,
  sqlserver: `-- SQL Server: run in SSMS, then Results › Save Results As… CSV (with column headers)
SELECT s.name AS table_schema, t.name AS table_name, c.name AS column_name, ty.name AS data_type,
  CASE WHEN c.is_nullable = 1 THEN 'YES' ELSE 'NO' END AS is_nullable,
  CASE WHEN ic.column_id IS NOT NULL THEN 1 ELSE 0 END AS is_pk,
  rs.name AS ref_schema, rt.name AS ref_table, rc.name AS ref_column,
  (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = t.object_id AND p.index_id IN (0, 1)) AS row_count,
  (SELECT SUM(a.total_pages) * 8192 FROM sys.partitions p JOIN sys.allocation_units a ON a.container_id = p.partition_id WHERE p.object_id = t.object_id) AS size_bytes
FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id
JOIN sys.columns c ON c.object_id = t.object_id JOIN sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN sys.indexes i ON i.object_id = t.object_id AND i.is_primary_key = 1
LEFT JOIN sys.index_columns ic ON ic.object_id = t.object_id AND ic.index_id = i.index_id AND ic.column_id = c.column_id
LEFT JOIN sys.foreign_key_columns f ON f.parent_object_id = t.object_id AND f.parent_column_id = c.column_id
LEFT JOIN sys.tables rt ON rt.object_id = f.referenced_object_id LEFT JOIN sys.schemas rs ON rs.schema_id = rt.schema_id
LEFT JOIN sys.columns rc ON rc.object_id = f.referenced_object_id AND rc.column_id = f.referenced_column_id
ORDER BY s.name, t.name, c.column_id;`,
  oracle: `-- Oracle: run in SQL Developer as a user that can read ALL_ views; change the owner list, then Export › CSV
SELECT c.owner AS table_schema, c.table_name, c.column_name, c.data_type, c.nullable AS is_nullable,
  CASE WHEN pk.column_name IS NOT NULL THEN 1 ELSE 0 END AS is_pk,
  fk.r_owner AS ref_schema, fk.r_table AS ref_table, fk.r_column AS ref_column, t.num_rows AS row_count, NULL AS size_bytes
FROM all_tab_columns c JOIN all_tables t ON t.owner = c.owner AND t.table_name = c.table_name
LEFT JOIN (SELECT cc.owner, cc.table_name, cc.column_name FROM all_constraints k JOIN all_cons_columns cc ON cc.owner = k.owner AND cc.constraint_name = k.constraint_name WHERE k.constraint_type = 'P') pk
  ON pk.owner = c.owner AND pk.table_name = c.table_name AND pk.column_name = c.column_name
LEFT JOIN (SELECT cc.owner, cc.table_name, cc.column_name, rc.owner AS r_owner, rc.table_name AS r_table, rc.column_name AS r_column
  FROM all_constraints k JOIN all_cons_columns cc ON cc.owner = k.owner AND cc.constraint_name = k.constraint_name
  JOIN all_cons_columns rc ON rc.owner = k.r_owner AND rc.constraint_name = k.r_constraint_name AND rc.position = cc.position WHERE k.constraint_type = 'R') fk
  ON fk.owner = c.owner AND fk.table_name = c.table_name AND fk.column_name = c.column_name
WHERE c.owner IN ('GL', 'AP', 'AR', 'INV', 'PO')
ORDER BY c.owner, c.table_name, c.column_id;`,
  snowflake: `-- Snowflake: run in a worksheet on the database, then Download results as CSV
SELECT c.table_schema, c.table_name, c.column_name, c.data_type, c.is_nullable, FALSE AS is_pk,
  NULL AS ref_schema, NULL AS ref_table, NULL AS ref_column, t.row_count, t.bytes AS size_bytes, t.comment AS table_note
FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
WHERE c.table_schema <> 'INFORMATION_SCHEMA'
ORDER BY 1, 2, c.ordinal_position;
-- Snowflake doesn't enforce keys. Run SHOW PRIMARY KEYS and SHOW IMPORTED KEYS and add is_pk and ref_* to the file, or set link_kind to lookup for known joins.`,
  hana: `-- SAP HANA: run in HANA Studio or the SQL console on the SAP schema, then export as CSV
SELECT c.schema_name AS table_schema, c.table_name, c.column_name, c.data_type_name AS data_type, c.is_nullable,
  CASE WHEN k.is_primary_key = 'TRUE' THEN 1 ELSE 0 END AS is_pk,
  r.referenced_schema_name AS ref_schema, r.referenced_table_name AS ref_table, r.referenced_column_name AS ref_column,
  t.record_count AS row_count, t.table_size AS size_bytes
FROM table_columns c LEFT JOIN constraints k ON k.schema_name = c.schema_name AND k.table_name = c.table_name AND k.column_name = c.column_name AND k.is_primary_key = 'TRUE'
LEFT JOIN referential_constraints r ON r.schema_name = c.schema_name AND r.table_name = c.table_name AND r.column_name = c.column_name
LEFT JOIN m_tables t ON t.schema_name = c.schema_name AND t.table_name = c.table_name
WHERE c.schema_name = 'SAPHANADB'
ORDER BY 1, 2, c.position;
-- SAP tables rarely carry foreign keys in the database; their links live in the ABAP dictionary (DD05S). Add them as link_kind lookup.`,
  mongodb: `// MongoDB: run in mongosh, then save the printed JSON to a file
const out = [];
for (const name of db.getCollectionNames()) {
  const doc = db[name].findOne() || {}, st = db[name].stats();
  for (const [k, v] of Object.entries(doc)) out.push({ table_schema: db.getName(), table_name: name, column_name: k, data_type: v === null ? 'null' : v.constructor.name, is_pk: k === '_id', row_count: st.count, size_bytes: st.size });
}
print(JSON.stringify(out));`,
};
