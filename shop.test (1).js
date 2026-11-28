'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-shop-'));
process.env.DATA_DIR = dir;
const PASSWORD = crypto.randomBytes(9).toString('hex');
process.env.ADMIN_PASSWORD = PASSWORD;
process.env.TRUST_PROXY = '1'; // lets each simulated visitor have its own address (rate limits are per address)
const { start } = require('../server');
const core = require('../lib/core');
let server, base;
test.before(async () => { server = start(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let ipn = 0;

function client() {
  const jar = {}, address = '10.' + crypto.randomBytes(3).join('.');
  const call = async (url, { method = 'GET', body } = {}) => {
    const r = await fetch(base + url, { method, headers: { 'x-forwarded-for': address, cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), ...(method !== 'GET' ? { 'x-sd-request': '1', 'content-type': 'application/json', 'x-csrf-token': call.csrf || '' } : {}) }, body: body && JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); if (v) jar[k] = v; else delete jar[k]; }
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: r.status, data, headers: r.headers };
  };
  return call;
}
const order = (extra) => ({ name: 'Test Buyer', mobile: '98' + String(10000000 + ipn++), village: 'Rampur', address: 'Near school', postOffice: 'Rampur', policeStation: 'Sadar', district: 'Murshidabad', state: 'West Bengal', pin: '742101', productId: 1, qty: 1, consent: true, requestId: crypto.randomBytes(16).toString('hex'), ...extra });
const admin = client();
const A = (url, method = 'GET', body) => admin('/api/admin/' + url, { method, body });
const stock = () => core.db.prepare('SELECT stock FROM products WHERE id=1').get().stock;
const place = (c, extra) => c('/api/orders', { method: 'POST', body: order(extra) });

test('admin logs in; new admin routes are closed to everyone else', async () => {
  for (const u of ['dashboard', 'coupons', 'zones', 'reviews', 'backups']) assert.equal((await client()('/api/admin/' + u)).status, 401, u);
  admin.csrf = (await admin('/api/admin/login', { method: 'POST', body: { password: PASSWORD } })).data.csrf;
});
test('stock goes down on order, returns on cancel, and cannot be oversold', async () => {
  assert.equal((await A('products/1/stock', 'POST', { stock: 3 })).status, 200);
  const o = await place(client(), { qty: 2 });
  assert.equal(o.status, 201); assert.equal(stock(), 1);
  const over = await place(client(), { qty: 2 });
  assert.equal(over.status, 422); assert.equal(over.data.error, 'out_of_stock');
  await A('orders/' + o.data.id, 'PUT', { status: 'cancelled' }); assert.equal(stock(), 3);
  await A('orders/' + o.data.id, 'PUT', { status: 'cancelled' }); assert.equal(stock(), 3, 'cancel twice returns stock once');
  await A('orders/' + o.data.id, 'PUT', { status: 'confirmed' }); assert.equal(stock(), 1);
  await A('products/1/stock', 'POST', { stock: 50 });
});
test('PIN charges: the longest match wins and delivery can be limited to listed areas', async () => {
  await A('zones', 'POST', { prefix: '74', label: 'South region', fee: 60 });
  await A('zones', 'POST', { prefix: '742101', label: 'Town', fee: 20 });
  const q = async (pin) => (await client()('/api/quote', { method: 'POST', body: { productId: 1, qty: 1, pin } })).data;
  assert.equal((await q('742101')).fee, 20); assert.equal((await q('743000')).fee, 60); assert.equal((await q('110001')).fee, 0);
  await A('settings', 'PUT', { zonesOnly: true });
  assert.equal((await q('110001')).deliverable, false);
  assert.equal((await place(client(), { pin: '110001' })).data.error, 'not_deliverable');
  await A('settings', 'PUT', { zonesOnly: false });
});
test('coupons are computed on the server, limited, and once per phone', async () => {
  assert.equal((await A('coupons', 'POST', { code: 'save10', type: 'percent', value: 10, minOrder: 300, maxDiscount: 30, usageLimit: 2, once: true, show: true, active: true })).status, 200);
  assert.equal((await client()('/api/offers')).data[0].code, 'SAVE10');
  assert.equal((await place(client(), { qty: 1, coupon: 'SAVE10' })).data.error, 'coupon_min');
  assert.equal((await place(client(), { coupon: 'NOPE' })).data.error, 'coupon_invalid');
  const first = order({ qty: 2, coupon: 'SAVE10', discount: 999, total: 1 });
  const r = await client()('/api/orders', { method: 'POST', body: first });
  assert.equal(r.data.discount, 30); assert.equal(r.data.total, 180 * 2 - 30 + 20);
  assert.equal((await client()('/api/orders', { method: 'POST', body: order({ mobile: first.mobile, qty: 3, coupon: 'SAVE10' }) })).data.error, 'coupon_used');
  assert.equal((await place(client(), { qty: 2, coupon: 'SAVE10' })).status, 201);
  assert.equal((await place(client(), { qty: 2, coupon: 'SAVE10' })).data.error, 'coupon_used', 'total limit reached');
});
const buyer = client(), other = client();
const account = { name: 'Rahima', mobile: '9700000001', password: 'longpassword1', consent: true };
let reviewOrder;
test('accounts: encrypted, hashed, own history only, device orders adopted', async () => {
  reviewOrder = (await place(buyer, { mobile: account.mobile })).data.id;
  assert.equal((await buyer('/api/account/register', { method: 'POST', body: { ...account, password: 'short' } })).status, 422);
  assert.equal((await buyer('/api/account/register', { method: 'POST', body: account })).status, 201);
  const row = core.db.prepare('SELECT * FROM customers').get();
  assert.ok(!JSON.stringify(row).includes('Rahima') && !JSON.stringify(row).includes(account.mobile) && !row.pw.includes(account.password));
  const phone2 = client();
  assert.equal((await phone2('/api/account/login', { method: 'POST', body: { mobile: account.mobile, password: 'wrongpassword' } })).status, 401);
  assert.equal((await phone2('/api/account/login', { method: 'POST', body: account })).status, 200);
  assert.deepEqual((await phone2('/api/my-orders')).data.map((o) => o.id), [reviewOrder]);
  assert.equal((await other('/api/account/register', { method: 'POST', body: { ...account, mobile: '9700000002' } })).status, 201);
  assert.equal((await other('/api/my-orders')).data.length, 0);
  await phone2('/api/account/logout', { method: 'POST' });
  assert.equal((await phone2('/api/my-orders')).data.length, 0, 'logout clears the shared phone');
});
test('registering someone else\'s number does not reveal their orders', async () => {
  await place(client(), { mobile: '9700000003' });
  const intruder = client();
  await intruder('/api/account/register', { method: 'POST', body: { ...account, mobile: '9700000003' } });
  assert.equal((await intruder('/api/my-orders')).data.length, 0);
});
test('admin can reset a forgotten customer password', async () => {
  const t = (await A('customer-reset', 'POST', { mobile: '9700000002' })).data.temporary;
  assert.equal((await client()('/api/account/login', { method: 'POST', body: { mobile: '9700000002', password: t } })).status, 200);
  assert.equal((await other('/api/account')).data.loggedIn, false);
});
test('only a buyer with a delivered order can review, once, after approval', async () => {
  const review = { productId: 1, rating: 4, name: 'Rahima', body: 'Packed well <script>x</script>' };
  assert.equal((await buyer('/api/reviews', { method: 'POST', body: review })).status, 403, 'not delivered yet');
  await A('orders/' + reviewOrder, 'PUT', { status: 'delivered' });
  assert.equal((await client()('/api/reviews', { method: 'POST', body: review })).status, 403);
  assert.equal((await buyer('/api/reviews', { method: 'POST', body: review })).status, 201);
  assert.equal((await buyer('/api/reviews', { method: 'POST', body: review })).status, 403, 'one per order');
  assert.equal((await client()('/api/reviews?productId=1')).data.list.length, 0);
  const id = (await A('reviews')).data[0].id;
  await A('reviews/' + id, 'PUT', { status: 'approved' });
  assert.equal((await client()('/api/reviews?productId=1')).data.list.length, 1);
  assert.equal((await client()('/api/products')).data.find((p) => p.id === 1).rating, 4);
});
test('unverified medical claims are refused in both languages; warnings are allowed', async () => {
  for (const bad of [{ benefits_en: 'Cures diabetes' }, { uses_bn: 'ডায়াবেটিস সারায়' }, { description_en: '100% safe, guaranteed result' }, { benefits_bn: 'জ্বর কমায়' }]) {
    const r = await A('products', 'POST', { name_en: 'X', price: 10, ...bad });
    assert.equal(r.data.error, 'claim', JSON.stringify(bad));
  }
  assert.equal((await A('products', 'POST', { name_en: 'Safe text', price: 10, warnings_en: 'People with diabetes should consult a doctor', expiry: '2027-12', batch: 'B1', stock: 5 })).status, 201);
  for (const p of core.db.prepare('SELECT data FROM products WHERE id<=4').all()) assert.equal(require('../lib/shop').CLAIM.test(Object.entries(JSON.parse(p.data)).filter(([k]) => /^(name|uses|benefits|usage|description)_/.test(k)).map((x) => x[1]).join(' ')), false);
});
test('expired products cannot be ordered', async () => {
  const id = (await A('products', 'POST', { name_en: 'Old', price: 10, expiry: '2020-01' })).data.id;
  assert.equal((await client()('/api/products')).data.find((p) => p.id === id).available, false);
  assert.equal((await place(client(), { productId: id })).data.error, 'out_of_stock');
});
test('dashboard adds up', async () => {
  const d = (await A('dashboard')).data;
  assert.equal(d.orders, core.db.prepare('SELECT COUNT(*) n FROM orders').get().n);
  assert.equal(d.sales, core.db.prepare("SELECT SUM(total) n FROM orders WHERE status='delivered'").get().n);
  assert.equal(d.week[6].n, d.today); assert.equal(d.accounts, 3); assert.ok(d.newCustomers > 0);
});
test('trash, restore, and recovery of permanently deleted data from a backup', async () => {
  const id = (await A('products', 'POST', { name_en: 'Precious', price: 77 })).data.id;
  const listed = async () => (await client()('/api/products')).data.some((p) => p.id === id);
  await A('products/' + id, 'DELETE'); assert.equal(await listed(), false);
  await A(`products/${id}/restore`, 'POST', {}); assert.equal(await listed(), true);
  const backup = (await A('backup', 'POST', {})).data.name;
  await A('products/' + id, 'DELETE'); await A(`products/${id}/purge`, 'POST', {}); await A('coupons/SAVE10', 'DELETE');
  await A('products/1', 'PUT', { name_en: 'Renamed after backup', price: 999 });
  assert.equal((await A('recover', 'POST', { name: backup, password: 'wrong' })).status, 403);
  assert.equal((await A('recover', 'POST', { name: '../..', password: PASSWORD })).status, 404);
  const r = (await A('recover', 'POST', { name: backup, password: PASSWORD })).data;
  assert.equal(r.products, 1); assert.equal(r.coupons, 1);
  assert.equal(await listed(), true);
  assert.equal(core.db.prepare("SELECT active FROM coupons WHERE code='SAVE10'").get().active, 0);
  assert.equal(core.db.prepare('SELECT price FROM products WHERE id=1').get().price, 999, 'current data is not overwritten');
});
test('a deleted account is not brought back by recovery', async () => {
  const backup = (await A('backup', 'POST', {})).data.name;
  assert.equal((await buyer('/api/account/delete', { method: 'POST', body: { current: account.password } })).status, 200);
  await A('recover', 'POST', { name: backup, password: PASSWORD });
  assert.equal(core.db.prepare('SELECT COUNT(*) n FROM customers').get().n, 2);
});
test('WhatsApp number, licence and policy settings are validated and saved', async () => {
  assert.equal((await A('settings', 'PUT', { whatsapp: '123' })).status, 422);
  const s = (await A('settings', 'PUT', { whatsapp: '+91 98000 00005', drugLicence: 'TEST-123', grievanceName: 'Officer', returnPolicy_en: 'line one\nline two' })).data;
  assert.equal(s.whatsapp, '9800000005'); assert.equal(s.drugLicence, 'TEST-123');
});
test('SEO: real pages, sitemap, robots, structured data, safe escaping, compression', async () => {
  await A('products/1', 'PUT', { name_en: 'Evil </script><b>', price: 100 });
  const page = await client()('/product/1');
  assert.equal(page.status, 200);
  assert.match(page.data, /<link rel="canonical" href="http:\/\/127\.0\.0\.1:\d+\/product\/1">/);
  assert.match(page.data, /"@type":"Product"/);
  assert.ok(!page.data.includes('</script><b>'));
  assert.equal(page.headers.get('content-encoding'), 'gzip');
  assert.equal((await client()('/product/999999')).status, 404);
  assert.match((await client()('/sitemap.xml')).data, /\/product\/1<\/loc>/);
  assert.match((await client()('/robots.txt')).data, /Disallow: \/api\//);
  assert.equal((await client()('/returns')).status, 200);
});
