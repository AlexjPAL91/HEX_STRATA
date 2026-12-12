// Sample people for Strata: admins, DBAs, analysts and viewers, with a few notifications. Loaded only with the sample data.
const PEOPLE = [
  ['Alex Jackson', 'Platform admin', true, 'dba'],
  ['Morgan Lee', 'Database administrator', false, 'dba'],
  ['Ravi Shah', 'Database administrator', false, 'dba'],
  ['Priya Raman', 'Data analyst', false, 'analyst'],
  ['Sofia Mendes', 'Data engineer', false, 'analyst'],
  ['Diego Alvarez', 'MES lead, Monterrey', false, 'viewer'],
  ['Lena Fischer', 'IT manager', false, 'viewer'],
  ['Kenji Watanabe', 'Finance director', false, 'viewer'],
];
export const email = (n) => n.toLowerCase().replace(/[^a-z ]/g, '').replace(' ', '.') + '@strata.example';

export default async function seedCore(c, ctx) {
  for (const [name, title, admin, role] of PEOPLE) {
    const invited = name === 'Kenji Watanabe';
    const u = await c.one(`INSERT INTO users (email, name, title, plant, is_admin, status, password_hash) VALUES ($1, $2, $3, '', $4, $5, $6) RETURNING id`,
      [email(name), name, title, admin, invited ? 'invited' : 'active', invited ? null : ctx.passwordHash]);
    ctx.users[name.split(' ')[0]] = u.id;
    await c.q('INSERT INTO user_access (user_id, area, role) VALUES ($1, $2, $3)', [u.id, 'paldb', role]);
  }
  const U = ctx.users;
  const groups = { DBAs: ['Alex', 'Morgan', 'Ravi'], 'Data team': ['Priya', 'Sofia', 'Morgan'], 'IT leadership': ['Lena', 'Alex'] };
  for (const [g, members] of Object.entries(groups)) {
    const row = await c.one('INSERT INTO user_groups (name) VALUES ($1) RETURNING id', [g]);
    for (const m of members) await c.q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2)', [row.id, U[m]]);
  }
  await c.q(`INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES
    ($1, 'Strata', 'alert', 'MES Monterrey → PAL_DW failed last night', 'The nightly SSIS load stopped at 2:14 AM.', '/paldb/dbPipes'),
    ($1, 'Strata', 'alert', 'MES Monterrey backups are failing', 'No good backup since Sunday.', '/paldb/dbBackups'),
    ($1, 'Strata', 'info', 'Morgan Lee loaded a catalog', 'TRSDB has a new table catalog.', '/paldb/dbSchema?db=TRSDB')`, [U.Alex]);
}
