// npm run migrate | npm run seed | npm run create-admin -- you@company.com "Your Name"
import readline from 'node:readline/promises';
import { migrate } from './migrate.js';
import { pool, one, q } from './db.js';
import { MODULES } from './modules/registry.js';
import { hashPassword, checkPassword } from './core/auth.js';
import { tx } from './db.js';

const [cmd, ...args] = process.argv.slice(2);
try {
  if (cmd === 'migrate') await migrate();
  else if (cmd === 'seed') {
    await migrate();
    if (await one("SELECT 1 FROM users WHERE email = 'alex.jackson@strata.example'")) console.log('demo data is already loaded');
    else {
      const password = process.env.SEED_PASSWORD || 'Strata-demo-2026!';
      
      await tx(async (c) => { const ctx = { passwordHash: await hashPassword(password), users: {} }; for (const m of MODULES) if (m.seed) await m.seed(c, ctx); });
      console.log(`demo data loaded. Sign in as alex.jackson@strata.example with password ${password}`);
    }
  } else if (cmd === 'create-admin') {
    const [email, name] = args;
    if (!email || !name) throw new Error('Usage: npm run create-admin -- you@company.com "Your Name"');
    await migrate();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const password = process.env.ADMIN_PASSWORD || (await rl.question('Password (12+ characters): '));
    rl.close();
    const problem = checkPassword(password);
    if (problem) throw new Error(problem);
    const u = await one(`INSERT INTO users (email, name, is_admin, status, password_hash) VALUES ($1, $2, true, 'active', $3)
      ON CONFLICT (email) DO UPDATE SET is_admin = true, status = 'active', password_hash = $3 RETURNING id, email`, [email, name, await hashPassword(password)]);
    await q("INSERT INTO activity (user_id, app, action, record) VALUES ($1, 'Platform', 'Admin created from the command line', $2)", [u.id, u.email]);
    console.log(`admin ready: ${u.email}`);
  } else console.log('Commands: migrate, seed, create-admin <email> "<name>"');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
