// Where incident news goes. Today: HEX's own notifications (the bell), for DBAs and admins.
// Email, Microsoft Teams and Slack plug in here later: add a channel with the same send(event, incident, target, rule) shape.
import { many, q } from '../db.js';

const inApp = {
  id: 'in-app',
  name: 'HEX notifications',
  async send(event, inc, t, rule) {
    // openings of critical and warning incidents, and the all-clear for critical ones
    if (event === 'opened' && inc.severity === 'info') return;
    if (event === 'cleared' && inc.severity !== 'critical') return;
    const people = await many(`SELECT DISTINCT u.id FROM users u LEFT JOIN user_access a ON a.user_id = u.id AND a.area = 'hex'
      WHERE u.status = 'active' AND (u.is_admin OR a.role = 'dba')`);
    const title = event === 'opened' ? `${inc.severity === 'critical' ? 'Critical' : 'Warning'}: ${inc.title}` : `Cleared: ${inc.title}`;
    const body = event === 'opened' ? (rule?.note || '') : 'Back to normal; the incident closed by itself.';
    for (const p of people) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'HEX', 'alert', $2, $3, $4)", [p.id, title.slice(0, 200), body.slice(0, 300), `/hex/incidents/${inc.id}`]);
  },
};

export const CHANNELS = [inApp];

export async function announce(event, inc, t, rule) {
  for (const ch of CHANNELS) await ch.send(event, inc, t, rule);
}
