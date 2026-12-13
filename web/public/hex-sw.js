// Hex's service worker: only for push notifications. It caches nothing, so Hex is never served stale.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Hex', body: e.data ? e.data.text() : '' }; }
  const actions = d.ack ? [{ action: 'ack', title: 'Acknowledge' }, { action: 'open', title: 'Open' }] : [{ action: 'open', title: 'Open' }];
  e.waitUntil(self.registration.showNotification(d.title || 'Hex', {
    body: d.body || '', tag: d.tag || 'hex', renotify: true, requireInteraction: d.severity === 'critical', icon: '/hex-192.png', badge: '/hex-192.png',
    data: { url: d.url || '/hex/notifications', ack: d.ack || null }, actions,
  }));
});

const open = async (url) => {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const c of all) if (new URL(c.url).origin === self.location.origin) { await c.focus(); return c.navigate(url); }
  return self.clients.openWindow(url);
};

// Acknowledge is a button press, never a page load: the signed token goes by POST, and the result is shown.
self.addEventListener('notificationclick', (e) => {
  const { url, ack } = e.notification.data || {};
  e.notification.close();
  if (e.action === 'ack' && ack) {
    e.waitUntil(fetch('/api/push/ack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ack }) })
      .then((r) => r.json().then((j) => self.registration.showNotification(r.ok ? (j.already ? `Already ${j.already}` : 'Acknowledged') : 'Couldn’t acknowledge', { body: r.ok ? 'Open Hex for the details.' : (j.error || 'Open the incident in Hex.'), tag: 'hex-ack', data: { url } })))
      .catch(() => open(url)));
    return;
  }
  e.waitUntil(open(url || '/hex/notifications'));
});
