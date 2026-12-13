// Where incident news goes. Today: Hex's own notifications (the bell), for the people the alert routes name.
// Email, Microsoft Teams and Slack plug in here later: add a channel with the same send(event, incident, target, rule) shape.
import { many, q } from '../db.js';

const inApp = {
  id: 'in-app',
  name: 'Hex notifications',
  async send(event, inc, t, rule) {
    // openings of critical and warning incidents, and the all-clear for critical ones
    if (event === 'opened' && inc.severity === 'info') return;
    if (event === 'cleared' && inc.severity !== 'critical') return;
    // who hears: the alert routes (owner groups, DBAs), then each person's own settings; see automate.js
    const { recipients } = await import('./automate.js');
    const people = (await recipients(t, inc.severity, inc.metric)).users.map((id) => ({ id }));
    const title = event === 'opened' ? `${inc.severity === 'critical' ? 'Critical' : 'Warning'}: ${inc.title}` : `Cleared: ${inc.title}`;
    const body = event === 'opened' ? (rule?.note || '') : 'Back to normal; the incident closed by itself.';
    for (const p of people) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'alert', $2, $3, $4)", [p.id, title.slice(0, 200), body.slice(0, 300), `/hex/incidents/${inc.id}`]);
  },
};

// the bell, then email, text, call, Teams, Slack, webhooks and PagerDuty (notify.js)
import { outbound } from './notify.js';
export const CHANNELS = [inApp, outbound];

export async function announce(event, inc, t, rule) {
  for (const ch of CHANNELS) await ch.send(event, inc, t, rule);
}
