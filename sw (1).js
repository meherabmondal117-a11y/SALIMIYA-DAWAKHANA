'use strict';
// Shows push alerts. It deliberately caches nothing, so no customer data is stored on the device.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch {}
  e.waitUntil((async () => {
    await self.registration.showNotification(m.title || '🔔 নতুন অর্ডার এসেছে', {
      body: m.body || '', tag: m.tag, icon: '/img/icon-192.png', badge: '/img/icon-192.png',
      requireInteraction: true, vibrate: [200, 100, 200], data: { orderId: m.orderId },
    });
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'push', orderId: m.orderId });
  })());
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!open) return self.clients.openWindow('/#/admin');
    await open.focus();
    open.postMessage({ type: 'open', orderId: e.notification.data?.orderId });
  })());
});
