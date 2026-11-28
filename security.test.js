'use strict';
// Run: npm test   (uses a throw-away data folder, never your real shop data)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-test-'));
process.env.DATA_DIR = dir;
const PASSWORD = crypto.randomBytes(9).toString('hex');
process.env.ADMIN_PASSWORD = PASSWORD;
const { start } = require('../server');
const core = require('../lib/core');
let server, base;
test.before(async () => { server = start(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  const jar = {};
  return async (url, { method = 'GET', body, headers = {}, raw } = {}) => {
    const h = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(method !== 'GET' ? { 'x-sd-request': '1', 'content-type': 'application/json' } : {}), ...headers };
    const r = await fetch(base + url, { method, headers: h, body: raw ?? (body && JSON.stringify(body)) });
    for (const c of r.headers.getSetCookie()) { const [kv] = c.split(';'); const [k, v] = kv.split('='); jar[k] = v; }
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  };
}
const customer = () => ({ name: 'রহিম শেখ', mobile: '9876543210', altPhone: '', village: 'Rampur', address: 'House 12, near school', postOffice: 'Rampur', policeStation: 'Sadar', district: 'Murshidabad', state: 'West Bengal', pin: '742101', productId: 1, qty: 2, consent: true, requestId: crypto.randomBytes(16).toString('hex') });
const alice = client(), bob = client(), admin = client();
let orderId, csrf;
const A = (url, o = {}) => admin(url, { ...o, headers: { 'x-csrf-token': csrf, ...o.headers } });

test('password is stored only as a salted scrypt hash', () => {
  const h = core.getMeta('admin_hash');
  assert.match(h, /^[0-9a-f]{32}:[0-9a-f]{128}$/);
  assert.ok(!h.includes(PASSWORD));
});
test('admin data is closed to the public', async () => {
  for (const u of ['orders', 'products', 'deletion-requests']) assert.equal((await alice('/api/admin/' + u)).status, 401);
  assert.equal((await alice('/api/admin/settings', { method: 'PUT', body: {} })).status, 401);
});
test('private files and path traversal are blocked', async () => {
  for (const u of ['/data/shop.db', '/server.js', '/lib/core.js', '/..%2fserver.js', '/uploads/..%2fshop.db', '/.env']) assert.equal((await alice(u)).status, 404, u);
});
test('security headers are present', async () => {
  const r = await alice('/');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});
test('CSRF: writes need the custom header and same origin', async () => {
  assert.equal((await alice('/api/orders', { method: 'POST', body: customer(), headers: { 'x-sd-request': '0' } })).status, 403);
  assert.equal((await alice('/api/orders', { method: 'POST', body: customer(), headers: { origin: 'https://evil.example' } })).status, 403);
});
test('server validates order fields', async () => {
  const r = await alice('/api/orders', { method: 'POST', body: { ...customer(), mobile: '123', pin: '1', name: '' } });
  assert.equal(r.status, 422);
  assert.deepEqual(r.data.fields.sort(), ['mobile', 'name', 'pin']);
});
test('order gets an ID, server-side price, encrypted storage, no duplicates', async () => {
  const body = { ...customer(), total: 1, price: 1 };
  const r = await alice('/api/orders', { method: 'POST', body });
  assert.equal(r.status, 201);
  orderId = r.data.id;
  assert.match(orderId, /^SD-\d{6}-[A-Z2-9]{8}$/);
  assert.equal(r.data.total, r.data.unitPrice * 2);
  assert.equal((await alice('/api/orders', { method: 'POST', body })).data.id, orderId, 'retry returns the same order');
  assert.equal((await alice('/api/orders', { method: 'POST', body: { ...customer() } })).status, 409);
  const row = core.db.prepare('SELECT * FROM orders').all();
  assert.equal(row.length, 1);
  for (const secret of ['রহিম', '9876543210', 'Rampur', '742101']) assert.ok(!JSON.stringify(row).includes(secret), secret);
});
test('customers only see their own orders', async () => {
  assert.equal((await alice('/api/my-orders')).data.length, 1);
  assert.equal((await bob('/api/my-orders')).data.length, 0);
  assert.equal((await bob('/api/track', { method: 'POST', body: { orderId, mobile: '9000000000' } })).status, 404);
  const ok = await bob('/api/track', { method: 'POST', body: { orderId, mobile: '9876543210' } });
  assert.equal(ok.status, 200);
  assert.ok(!('name' in ok.data) && !('address' in ok.data));
});
test('admin can log in, needs CSRF token, and sees decrypted orders', async () => {
  const r = await admin('/api/admin/login', { method: 'POST', body: { password: PASSWORD } });
  assert.equal(r.status, 200);
  csrf = r.data.csrf;
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await admin('/api/admin/orders')).data[0].customer.name, 'রহিম শেখ');
  assert.equal((await admin('/api/admin/backup', { method: 'POST' })).status, 403);
  assert.equal((await A(`/api/admin/orders/${orderId}`, { method: 'PUT', body: { status: 'confirmed' } })).status, 200);
  assert.equal((await alice('/api/my-orders')).data[0].status, 'confirmed');
});
test('products: SQL injection is inert, text is formatted, edit and delete work', async () => {
  const name = "x'); DROP TABLE orders;--";
  const r = await A('/api/admin/products', { method: 'POST', body: { name_en: name, price: 99, benefits_en: '- first point;  second point.\n3. third' } });
  assert.equal(r.status, 201);
  const p = (await alice('/api/products')).data.find((x) => x.id === r.data.id);
  assert.equal(p.benefits_en, 'First point\nSecond point\nThird');
  assert.ok(core.db.prepare('SELECT COUNT(*) n FROM orders').get().n === 1);
  assert.equal((await A('/api/admin/products/' + r.data.id, { method: 'PUT', body: { name_en: 'Edited', price: 120 } })).status, 200);
  assert.equal((await A('/api/admin/products/' + r.data.id, { method: 'DELETE' })).status, 200);
});
test('uploads accept real images only', async () => {
  const fake = 'data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64');
  assert.equal((await A('/api/admin/upload', { method: 'POST', body: { dataUrl: fake } })).status, 422);
  assert.equal((await A('/api/admin/upload', { method: 'POST', body: { dataUrl: 'data:image/svg+xml;base64,PHN2Zz4=' } })).status, 422);
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const r = await A('/api/admin/upload', { method: 'POST', body: { dataUrl: png } });
  assert.equal(r.status, 201);
  assert.equal((await alice(r.data.image)).status, 200);
});
test('settings save (Bengali digits accepted) and delivery fee is applied', async () => {
  const r = await A('/api/admin/settings', { method: 'PUT', body: { deliveryPhone: '৯৮০০০০০০০০', doctorPhone: '9800000001', deliveryFee: 40, freeAbove: 0 } });
  assert.equal(r.data.deliveryPhone, '9800000000');
  const o = await bob('/api/orders', { method: 'POST', body: { ...customer(), mobile: '9123456780', qty: 1 } });
  assert.equal(o.data.total, o.data.unitPrice + 40);
});
test('data deletion request, then erase', async () => {
  assert.equal((await alice('/api/delete-request', { method: 'POST', body: { orderId, mobile: '9876543210' } })).status, 200);
  assert.equal((await A('/api/admin/deletion-requests')).data[0].orderId, orderId);
  assert.equal((await A(`/api/admin/orders/${orderId}/erase`, { method: 'POST' })).status, 200);
  assert.equal(core.db.prepare('SELECT pii FROM orders WHERE id=?').get(orderId).pii, null);
});
test('backup is created', async () => {
  const r = await A('/api/admin/backup', { method: 'POST' });
  assert.ok(fs.existsSync(path.join(dir, 'backups', r.data.name, 'shop.db')));
});
test('sessions expire when idle, and logout ends them', async () => {
  core.db.prepare('UPDATE sessions SET seen=?').run(Date.now() - 16 * 60e3);
  assert.equal((await A('/api/admin/orders')).status, 401);
  csrf = (await admin('/api/admin/login', { method: 'POST', body: { password: PASSWORD } })).data.csrf;
  assert.equal((await A('/api/admin/logout', { method: 'POST' })).status, 200);
  assert.equal((await admin('/api/admin/orders')).status, 401);
});
test('five wrong passwords lock the login, even for the right one', async () => {
  const c = client();
  for (let i = 0; i < 5; i++) assert.equal((await c('/api/admin/login', { method: 'POST', body: { password: 'nope' + i } })).status, 401);
  assert.equal((await c('/api/admin/login', { method: 'POST', body: { password: PASSWORD } })).status, 429);
});
