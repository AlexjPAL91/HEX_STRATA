import { many } from '../db.js';

/**
 * A dataset is a named, read-only query that backs a table page and doubles as a report.
 * Definition: { name, description, columns: [{ key, label, type, currency }], status, statusLabels, sql, scope }
 * scope 'user' passes the signed-in person's id as $1.
 */
export async function runDataset(ds, user, { limit = 1000 } = {}) {
  const params = ds.scope === 'user' ? [user.id] : [];
  const rows = await many(`SELECT * FROM (${ds.sql}) AS ds LIMIT ${Math.max(1, Math.min(limit, 50000)) | 0}`, params);
  return { id: ds.id, name: ds.name, area: ds.area, description: ds.description || '', columns: ds.columns, status: ds.status || null, statusLabels: ds.statusLabels || {}, rows };
}
