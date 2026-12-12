// First start on a host without a shell (Render): create the first admin and, if asked, load the sample data.
import { one, tx } from './db.js';
import { config } from './config.js';
import { MODULES } from './modules/registry.js';
import { hashPassword, checkPassword } from './core/auth.js';

export async function bootstrap(log = console) {
  const empty = !(await one('SELECT 1 FROM users LIMIT 1'));
  if (config.loadDemoData && empty) {
    const password = config.adminPassword || process.env.SEED_PASSWORD || 'Hex-demo-2026!';
    
    await tx(async (c) => { const ctx = { passwordHash: await hashPassword(password), users: {} }; for (const m of MODULES) if (m.seed) await m.seed(c, ctx); });
    log.info?.('sample data loaded: sign in as alex.jackson@strata.example with ADMIN_PASSWORD (or the default demo password)');
    // sample monitoring too, in the background so start-up isn't held up
    import('./monitor/sample.js').then((m) => m.loadSamples((x) => log.info?.(x))).then(() => log.info?.('sample monitoring loaded')).catch((e) => log.error?.(`sample monitoring failed: ${e.message}`));
  }
  if (config.adminEmail && config.adminPassword) {
    const problem = checkPassword(config.adminPassword);
    if (problem) { log.error?.(`ADMIN_PASSWORD isn’t used: ${problem}`); return; }
    const existing = await one('SELECT id, is_admin FROM users WHERE lower(email) = lower($1)', [config.adminEmail]);
    if (!existing) {
      await one(`INSERT INTO users (email, name, is_admin, status, password_hash) VALUES ($1, $2, true, 'active', $3) RETURNING id`, [config.adminEmail, config.adminName, await hashPassword(config.adminPassword)]);
      await one("INSERT INTO activity (app, action, record) VALUES ('Platform', 'First admin created on start-up', $1) RETURNING id", [config.adminEmail]);
      log.info?.(`admin account created for ${config.adminEmail}`);
    } else if (!existing.is_admin) {
      await one('UPDATE users SET is_admin = true WHERE id = $1 RETURNING id', [existing.id]);
    }
  }
}
