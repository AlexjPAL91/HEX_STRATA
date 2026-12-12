import pg from 'pg';
import { config } from './config.js';

// numeric and bigint come back as JS numbers; amounts are stored as numeric(18,2)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  max: 20,
});

// an idle connection dropped by the server (a restart, a fail-over, Neon scaling to zero) must not take Hex down;
// the pool opens a fresh one on the next query
pool.on('error', (err) => { console.error('database connection lost:', err.message); });

export const q = (text, params) => pool.query(text, params);
export const one = async (text, params) => (await pool.query(text, params)).rows[0] || null;
export const many = async (text, params) => (await pool.query(text, params)).rows;

/** Run fn inside a transaction; fn receives a client with the same q/one/many helpers. */
export async function tx(fn) {
  const client = await pool.connect();
  const c = {
    q: (t, p) => client.query(t, p),
    one: async (t, p) => (await client.query(t, p)).rows[0] || null,
    many: async (t, p) => (await client.query(t, p)).rows,
  };
  try {
    await client.query('BEGIN');
    const out = await fn(c);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
