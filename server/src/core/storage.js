import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { one } from '../db.js';

const root = () => path.resolve(config.storageDir);
const useDb = () => config.storageDriver === 'database';

/**
 * Save bytes and record the file. Two drivers:
 *  - disk: a folder or mounted volume (STORAGE_DIR)
 *  - database: the bytes go in file_blobs, so nothing is lost when the host's disk is wiped (Render free plan)
 * Swap this module for S3 or Azure Blob in larger deployments.
 */
export async function saveFile({ name, mime, buffer, userId }, client) {
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const d = new Date();
  const key = useDb() ? `db:${crypto.randomUUID()}` : `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}`;
  if (!useDb()) {
    const full = path.join(root(), key);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    await fs.promises.writeFile(full, buffer);
  }
  const run = client ? client.one : one;
  const f = await run('INSERT INTO files (name, mime, size, sha256, storage_key, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *',
    [String(name).slice(0, 255), mime || 'application/octet-stream', buffer.length, sha256, key, userId || null]);
  if (useDb()) await run('INSERT INTO file_blobs (file_id, data) VALUES ($1, $2) RETURNING file_id', [f.id, buffer]);
  return f;
}

/** Read a file. Pass the transaction's client to read a file saved earlier in the same transaction. */
export async function readFile(fileId, client) {
  const run = client ? client.one : one;
  const f = await run('SELECT * FROM files WHERE id = $1', [fileId]);
  if (!f) return null;
  if (f.storage_key.startsWith('db:')) {
    const b = await run('SELECT data FROM file_blobs WHERE file_id = $1', [f.id]);
    return b ? { ...f, buffer: b.data } : null;
  }
  const full = path.join(root(), f.storage_key);
  if (!full.startsWith(root())) return null;
  try { return { ...f, buffer: await fs.promises.readFile(full) }; } catch { return null; }
}
