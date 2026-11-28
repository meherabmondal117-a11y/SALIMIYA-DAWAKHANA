'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-notify-'));
process.env.DATA_DIR = dir;
const PASSWORD = crypto.randomBytes(9).toString('hex');
process.env.ADMIN_PASSWORD = PASSWORD;

// Stand-ins for the SMS gateway and the browser push service (no real messages are sent by tests).
const sms = [], pushes = [];
let smsStatus = 200;
const gatewayServer = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { sms.push(JSON.parse(b)); res.statusCode = smsStatus; res.end('{}'); }); });
const realFetch = global.fetch;
global.fetch = (url, init) => {
  if (String(url).startsWith('https://fcm.googleapis.com/')) { pushes.push({ url, ...init }); return Promise.resolve(new Response('', { status: 201 })); }
  return realFetch(url, init);
};

const { start } = require('../server');
const core = require('../lib/core');
const notify = require('../lib/notify');
let server, base;
test.before(async () => {
  await new Promise((r) => gatewayServer.listen(0, r));
  process.env.SMS_PROVIDER = 'webhook';
  process.env.SMS_WEBHOOK_URL = `http://127.0.0.1:${gatewayServer.address().port}/send`;
  server = start(0); await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); gatewayServer.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  const jar = {};
  const cookie = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (url, { method = 'GET', body, headers = {} } = {}) => {
    const r = await realFetch(base + url, { method, headers: { cookie: cookie(), ...(method !== 'GET' ? { 'x-sd-request': '1', 'content-type': 'application/json', 'x-csrf-token': call.csrf || '' } : {}), ...headers }, body: body && JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); jar[k] = v; }
    return { status: r.status, data: await r.json() };
  };
  call.listen = async () => {
    const ac = new AbortController();
    const r = await realFetch(base + '/api/admin/stream', { headers: { cookie: cookie() }, signal: ac.signal });
    const events = [];
    if (r.ok) (async () => { try { for await (const chunk of r.body) for (const l of Buffer.from(chunk).toString().split('\n')) if (l.startsWith('data: ')) events.push(JSON.parse(l.slice(6))); } catch {} })();
    return { status: r.status, events, close: () => ac.abort() };
  };
  return call;
}
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));
const order = (extra) => ({ name: 'Karim Ali', mobile: '9876543210', altPhone: '03482222222', village: 'Rampur', address: 'Near school', postOffice: 'Rampur', policeStation: 'Sadar', district: 'Murshidabad', state: 'West Bengal', pin: '742101', productId: 1, qty: 1, consent: true, requestId: crypto.randomBytes(16).toString('hex'), ...extra });
const admin = client(), customer = client(), stranger = client();
const ua = crypto.createECDH('prime256v1'); ua.generateKeys();
const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/test-device', keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };

test('push encryption matches the published RFC 8291 example byte for byte', () => {
  const out = notify.encryptPush('When I grow up, I want to be a watermelon',
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg',
    Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url'), 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
  assert.equal(out.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});
test('VAPID token carries a valid ES256 signature for the push origin', () => {
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(notify.vapidHeader(subscription.endpoint));
  const [h, c, sig] = jwt.split('.'), p = Buffer.from(k, 'base64url');
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: p.subarray(1, 33).toString('base64url'), y: p.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, 'https://fcm.googleapis.com');
});
test('notification settings and the live stream are closed to strangers', async () => {
  assert.equal((await stranger('/api/admin/notify')).status, 401);
  assert.equal((await stranger('/api/admin/notifications')).status, 401);
  assert.equal((await stranger.listen()).status, 401);
});
test('admin turns on SMS and push; the admin mobile is never public', async () => {
  admin.csrf = (await admin('/api/admin/login', { method: 'POST', body: { password: PASSWORD } })).data.csrf;
  const r = await admin('/api/admin/notify', { method: 'PUT', body: { adminMobile: '9000000009', sms: true, customerSms: true, push: true, sound: true, pushDetails: false } });
  assert.equal(r.data.gateway, 'webhook');
  assert.ok(!JSON.stringify((await stranger('/api/settings')).data).includes('9000000009'));
  assert.equal((await admin('/api/admin/push/subscribe', { method: 'POST', body: { ...subscription, endpoint: 'https://127.0.0.1/x' } })).status, 422);
  assert.equal((await admin('/api/admin/push/subscribe', { method: 'POST', body: subscription })).status, 200);
});
let orderId, live;
test('a new order reaches the live panel, push and SMS exactly once', async () => {
  live = await admin.listen();
  const body = order();
  const r = await customer('/api/orders', { method: 'POST', body });
  assert.equal(r.status, 201); orderId = r.data.id;
  await customer('/api/orders', { method: 'POST', body }); // retried submit
  await notify.process(); await wait();
  const ev = live.events.filter((e) => e.type === 'order');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].order.customer.address, 'Near school');
  assert.equal(ev[0].order.customer.altPhone, '03482222222');
  assert.equal(sms.length, 2);
  assert.deepEqual(sms.map((m) => m.type).sort(), ['admin_sms', 'customer_sms']);
  assert.equal(sms.find((m) => m.type === 'admin_sms').to, '919000000009');
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].headers['Content-Encoding'], 'aes128gcm');
  assert.ok(!Buffer.from(pushes[0].body).toString('latin1').includes(orderId), 'push body is encrypted');
  assert.deepEqual((await admin('/api/admin/notifications')).data.unseen, [orderId]);
  notify.enqueue(orderId); await notify.process(); await wait();
  assert.equal(sms.length, 2, 'the outbox never repeats a message');
  assert.equal(pushes.length, 1);
});
test('accept and delivery stages are visible to that customer only', async () => {
  for (const status of ['confirmed', 'packed', 'shipped', 'delivered']) {
    assert.equal((await admin(`/api/admin/orders/${orderId}`, { method: 'PUT', body: { status } })).status, 200);
    assert.equal((await customer('/api/my-orders')).data[0].status, status);
  }
  assert.equal((await stranger('/api/my-orders')).data.length, 0);
  assert.deepEqual((await admin('/api/admin/notifications')).data.unseen, []);
  assert.equal((await customer(`/api/admin/orders/${orderId}`, { method: 'PUT', body: { status: 'cancelled' } })).status, 401);
});
test('after the session expires, an alert device learns only the order ID', async () => {
  core.db.exec('DELETE FROM sessions');
  live.events.length = 0;
  const r = await client()('/api/orders', { method: 'POST', body: order({ mobile: '9111111111' }) });
  await wait();
  const ev = live.events.find((e) => e.type === 'order');
  assert.equal(ev.orderId, r.data.id);
  assert.equal(ev.order, undefined);
  assert.ok(!JSON.stringify(live.events).includes('Karim'));
});
test('gateway errors are recorded and uncertain sends are not repeated', async () => {
  await notify.process(); await wait();
  smsStatus = 500; const before = sms.length;
  const r = await client()('/api/orders', { method: 'POST', body: order({ mobile: '9222222222' }) });
  await wait(); await notify.process(); await notify.process();
  assert.equal(sms.length, before + 2);
  const rows = core.db.prepare("SELECT status FROM outbox WHERE order_id=? AND kind!='push'").all(r.data.id);
  assert.deepEqual(rows.map((x) => x.status), ['unknown', 'unknown']);
  smsStatus = 200;
});
test('switches off mean nothing is sent', async () => {
  admin.csrf = (await admin('/api/admin/login', { method: 'POST', body: { password: PASSWORD } })).data.csrf;
  await admin('/api/admin/notify', { method: 'PUT', body: { adminMobile: '9000000009', sms: false, customerSms: false, push: false, sound: false, pushDetails: false } });
  const n = [sms.length, pushes.length];
  await client()('/api/orders', { method: 'POST', body: order({ mobile: '9333333333' }) });
  await notify.process(); await wait();
  assert.deepEqual([sms.length, pushes.length], n);
});
test('test button reports honestly per channel', async () => {
  await admin('/api/admin/notify', { method: 'PUT', body: { adminMobile: '9000000009', sms: true, customerSms: false, push: true, sound: true, pushDetails: false } });
  assert.deepEqual((await admin('/api/admin/notify/test', { method: 'POST' })).data.push, { devices: 1, sent: 1, failed: 0 });
  const url = process.env.SMS_PROVIDER; delete process.env.SMS_PROVIDER;
  assert.equal((await admin('/api/admin/notify/test', { method: 'POST' })).data.sms, 'gateway not configured');
  process.env.SMS_PROVIDER = url;
});
test('payment methods: only enabled ones are accepted; UPI needs an ID', async () => {
  const c = client();
  assert.equal((await c('/api/orders', { method: 'POST', body: order({ mobile: '9444444444', payment: 'upi_online' }) })).status, 422);
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { payUpiOnline: true } })).status, 422);
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { payCod: false } })).status, 422);
  assert.equal((await admin('/api/admin/settings', { method: 'PUT', body: { payUpiOnline: true, upiId: 'shop@okbank', doctorPhone: '9800000001' } })).status, 200);
  const s = (await admin('/api/admin/settings', { method: 'PUT', body: { deliveryPhone: '9800000002', deliveryBoyName: 'Raju' } })).data;
  assert.equal(s.doctorPhone, '9800000001', 'saving one box keeps the other');
  const r = await c('/api/orders', { method: 'POST', body: order({ mobile: '9444444444', payment: 'upi_online' }) });
  assert.equal(r.data.payment, 'upi_online'); assert.equal(r.data.paid, false);
});
test('logout removes this device and its push subscription', async () => {
  await admin('/api/admin/logout', { method: 'POST' });
  assert.equal(core.db.prepare('SELECT COUNT(*) n FROM push_subs').get().n, 0);
  assert.equal((await admin.listen()).status, 401);
  live.close();
});
