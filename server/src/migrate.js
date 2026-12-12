import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { MODULES } from './modules/registry.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/** Every migration: core first, then each module in build order. Names are unique per source. */
export function listMigrations() {
  const out = [];
  const add = (source, dir) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) out.push({ id: `${source}/${f}`, file: path.join(dir, f) });
  };
  add('platform', path.join(here, '..', 'migrations'));
  for (const m of MODULES) add(m.id, m.migrationsDir ? fileURLToPath(m.migrationsDir) : path.join(here, 'modules', m.id, 'migrations'));
  return out;
}

export async function migrate(log = console.log) {
  const client = await pool.connect();
  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    await client.query('SELECT pg_advisory_lock(424242)');
    const done = new Set((await client.query('SELECT id FROM schema_migrations')).rows.map((r) => r.id));
    let n = 0;
    for (const m of listMigrations()) {
      if (done.has(m.id)) continue;
      const sql = fs.readFileSync(m.file, 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [m.id]);
        await client.query('COMMIT');
        log(`migrated ${m.id}`);
        n++;
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${m.id} failed: ${e.message}`);
      }
    }
    if (!n) log('database is up to date');
    return n;
  } finally {
    await client.query('SELECT pg_advisory_unlock(424242)').catch(() => {});
    client.release();
  }
}
