import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { one, q } from '../db.js';

let transport = null;
const getTransport = () => {
  if (!config.smtp.host) return null;
  if (!transport) transport = nodemailer.createTransport({ host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure, auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined });
  return transport;
};

/** Send an email. Every message is kept in the outbox; without SMTP it's logged there instead of sent. */
export async function sendMail({ to, subject, text, attachments = [] }) {
  const row = await one('INSERT INTO outbox (to_email, subject, body, attachments) VALUES ($1, $2, $3, $4) RETURNING id',
    [to, subject, text, JSON.stringify(attachments.map((a) => ({ filename: a.filename, size: a.content?.length || 0 })))]);
  const t = getTransport();
  if (!t) { await q("UPDATE outbox SET status = 'logged' WHERE id = $1", [row.id]); return { status: 'logged' }; }
  try {
    await t.sendMail({ from: config.smtp.from, to, subject, text, attachments });
    await q("UPDATE outbox SET status = 'sent', sent_at = now() WHERE id = $1", [row.id]);
    return { status: 'sent' };
  } catch (e) {
    await q("UPDATE outbox SET status = 'failed', error = $2 WHERE id = $1", [row.id, String(e.message).slice(0, 500)]);
    return { status: 'failed', error: e.message };
  }
}
