'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./lib/core');
const { db, hmac, sha, token, encrypt, decrypt } = core;
const notify = require('./lib/notify');
const zlib = require('node:zlib');
const createShop = require('./lib/shop');
const seo = require('./lib/seo');

const PROD = process.env.NODE_ENV === 'production';
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const TLS = process.env.TLS_CERT && process.env.TLS_KEY;
const PUBLIC = path.join(core.ROOT, 'public');
const IDLE_MS = 15 * 60e3, MAX_MS = 8 * 3600e3, LOCK_MS = 15 * 60e3;
const STATUSES = ['new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'];

class Fail extends Error { constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra; } }

/* ---------- request helpers ---------- */
const isSecure = (req) => !!req.socket.encrypted || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https');
const clientIp = (req) => (TRUST_PROXY && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket.remoteAddress;
const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((a) => a.length === 2));
function setCookie(req, res, name, value, maxAge) {
  const c = `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isSecure(req) || PROD ? '; Secure' : ''}`;
  res.setHeader('Set-Cookie', [...[].concat(res.getHeader('Set-Cookie') || []), c]);
}
function reply(res, status, headers, body) {
  let out = Buffer.from(body);
  if (out.length > 1000 && /\bgzip\b/.test(res.req.headers['accept-encoding'] || '')) { out = zlib.gzipSync(out); headers['Content-Encoding'] = 'gzip'; headers.Vary = 'Accept-Encoding'; }
  res.writeHead(status, { ...headers, 'Content-Length': out.length });
  res.end(res.req.method === 'HEAD' ? undefined : out);
}
const send = (res, status, body) => reply(res, status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, JSON.stringify(body));
function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) return reject(new Fail(415, 'bad_request'));
    const chunks = []; let size = 0, over = false;
    req.on('data', (c) => { size += c.length; if (size > limit) over = true; else chunks.push(c); });
    req.on('end', () => {
      if (over) return reject(new Fail(413, 'too_large'));
      try {
        const o = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!o || typeof o !== 'object' || Array.isArray(o)) throw 0;
        resolve(o);
      } catch { reject(new Fail(400, 'bad_request')); }
    });
    req.on('error', reject);
  });
}

const hits = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= max) throw new Fail(429, 'rate_limited');
  list.push(now); hits.set(key, list);
}
setInterval(() => { const old = Date.now() - 3600e3; for (const [k, v] of hits) if (v[v.length - 1] < old) hits.delete(k); }, 600e3).unref();

/* ---------- validation ---------- */
const clean = (v, max, multiline) => String(typeof v === 'string' ? v : '')
  .replace(multiline ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, ' ')
  .replace(/[^\S\n]+/g, ' ').trim().slice(0, max);
const toDigits = (v) => String(v ?? '').replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d));
const mobile = (v) => toDigits(v).replace(/[\s-]/g, '').replace(/^(\+91|91(?=\d{10}$)|0(?=\d{10}$))/, '');
const intIn = (v, min, max) => { const n = Number(toDigits(v)); return Number.isInteger(n) && n >= min && n <= max ? n : null; };

function validateCustomer(b) {
  const c = {
    name: clean(b.name, 80), mobile: mobile(b.mobile), altPhone: toDigits(b.altPhone).replace(/[\s-]/g, ''),
    village: clean(b.village, 100), address: clean(b.address, 300), postOffice: clean(b.postOffice, 80),
    policeStation: clean(b.policeStation, 80), district: clean(b.district, 80), state: clean(b.state, 80), pin: toDigits(b.pin).trim(),
  };
  const bad = [];
  if (c.name.length < 2 || !/\p{L}/u.test(c.name)) bad.push('name');
  if (!/^[6-9]\d{9}$/.test(c.mobile)) bad.push('mobile');
  if (c.altPhone && !/^\+?\d{8,13}$/.test(c.altPhone)) bad.push('altPhone');
  for (const k of ['village', 'postOffice', 'policeStation', 'district', 'state']) if (c[k].length < 2) bad.push(k);
  if (c.address.length < 5) bad.push('address');
  if (!/^[1-9]\d{5}$/.test(c.pin)) bad.push('pin');
  if (bad.length) throw new Fail(422, 'invalid_fields', { fields: bad });
  return c;
}

/* ---------- automatic professional formatting of product text ---------- */
const capital = (s) => s.replace(/^[a-z]/, (c) => c.toUpperCase());
const tidy = (s) => capital(s.replace(/\s+([,.;:!?।])/g, '$1').replace(/([,;!?।])(?=[^\s\d)"'])/g, '$1 ').replace(/\s{2,}/g, ' ').trim());
const paragraph = (s) => s.split(/\n+/).map(tidy).filter(Boolean).map((l) => (/[.!?।:]$/.test(l) ? l : l + (/[ঀ-৿]/.test(l) ? '।' : '.'))).join('\n');
const bullets = (s) => s.split(/\n+|[;•●▪]+|।|(?<=[A-Za-z)]{2}[.!?])\s+/).map((l) => tidy(l.replace(/^\s*([-*–]|\(?[0-9০-৯]{1,2}[.)])\s+/, '').replace(/[.,]+$/, ''))).filter(Boolean).join('\n');

const LIST_FIELDS = ['benefits', 'usage', 'warnings', 'claims'];
function validateProduct(b) {
  const d = {};
  for (const lang of ['bn', 'en']) {
    d[`name_${lang}`] = tidy(clean(b[`name_${lang}`], 120));
    d[`uses_${lang}`] = tidy(clean(b[`uses_${lang}`], 200));
    d[`manufacturer_${lang}`] = tidy(clean(b[`manufacturer_${lang}`], 300));
    for (const k of ['description', 'ingredients']) d[`${k}_${lang}`] = paragraph(clean(b[`${k}_${lang}`], 2000, true));
    for (const k of LIST_FIELDS) d[`${k}_${lang}`] = bullets(clean(b[`${k}_${lang}`], 2000, true));
  }
  d.batch = clean(b.batch, 40); d.licenceNo = clean(b.licenceNo, 60); d.expiry = clean(b.expiry, 7);
  const price = intIn(b.price, 1, 1000000);
  const bad = [];
  if (d.expiry && !/^20\d\d-(0[1-9]|1[0-2])$/.test(d.expiry)) bad.push('expiry');
  const stock = b.stock === undefined ? undefined : b.stock === null || b.stock === '' ? null : intIn(b.stock, 0, 100000);
  if (stock === null && !(b.stock === null || b.stock === '')) bad.push('stock');
  const claim = shop.findClaim(d);
  if (claim) throw new Fail(422, 'claim', { fields: [claim.field], word: claim.word });
  if (!d.name_bn && !d.name_en) bad.push('name_bn');
  if (price === null) bad.push('price');
  const image = String(b.image || '');
  if (image && !/^\/(uploads\/[a-f0-9]{32}\.(jpg|png|webp)|img\/[a-z]+\.svg)$/.test(image)) bad.push('image');
  if (bad.length) throw new Fail(422, 'invalid_fields', { fields: bad });
  return { data: d, price, image, stock, active: b.active === false ? 0 : 1 };
}

function removeUpload(image) {
  if (!image.startsWith('/uploads/')) return;
  if (db.prepare('SELECT 1 FROM products WHERE image=?').get(image)) return;
  fs.rmSync(path.join(core.UPLOADS, path.basename(image)), { force: true });
}
function saveImage(dataUrl) {
  const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) throw new Fail(422, 'bad_image');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 3 * 1024 * 1024) throw new Fail(413, 'too_large');
  // Trust the file's own bytes, not the declared type.
  const ext = buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpg'
    : buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png'
    : buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : null;
  if (!ext) throw new Fail(422, 'bad_image');
  const name = `${token(16)}.${ext}`;
  fs.writeFileSync(path.join(core.UPLOADS, name), buf, { mode: 0o600 });
  return `/uploads/${name}`;
}

/* ---------- orders ---------- */
function newOrderId() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const rnd = [...require('node:crypto').randomBytes(8)].map((b) => A[b % 32]).join('');
  return `SD-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${rnd}`;
}
const orderSummary = (o) => ({ id: o.id, product_bn: o.product_bn, product_en: o.product_en, qty: o.qty, unitPrice: o.unit_price, deliveryFee: o.delivery_fee, total: o.total, status: o.status, created: o.created, payment: o.payment, paid: !!o.paid, discount: o.discount, coupon: o.coupon });
const customerOf = (o) => (o.pii ? decrypt(o.pii, o.id) : null);

function customerHash(req, res, create) {
  let c = cookies(req).sd_c;
  if (!/^[a-f0-9]{64}$/.test(c || '')) {
    if (!create) return null;
    c = token();
  }
  if (create) setCookie(req, res, 'sd_c', c, 180 * 86400);
  return hmac('cust:' + c);
}
function findByIdAndPhone(b) {
  const id = clean(b.orderId, 30).toUpperCase();
  const o = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
  if (!o || !o.phone_hash || o.phone_hash !== hmac('phone:' + mobile(b.mobile))) throw new Fail(404, 'not_found');
  return o;
}

/* ---------- admin sessions ---------- */
const DEVICE_DAYS = 30;
// peek: check a session without extending it (used by background refreshes and the live stream).
function session(req, peek = req.headers['x-sd-background'] === '1') {
  const t = cookies(req).sd_a;
  if (!t) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(sha(t));
  if (!s) return null;
  const now = Date.now();
  if (now - s.seen > IDLE_MS || now - s.created > MAX_MS) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(s.token_hash); return null; }
  if (!peek) db.prepare('UPDATE sessions SET seen=? WHERE token_hash=?').run(now, s.token_hash);
  return s;
}
/* An "alert device" may learn only that an order arrived (its ID), never customer details. */
function device(req) {
  const t = cookies(req).sd_d;
  return t ? db.prepare('SELECT * FROM devices WHERE token_hash=? AND created>?').get(sha(t), Date.now() - DEVICE_DAYS * 864e5) : null;
}
function forgetDevice(req, res) {
  const d = device(req);
  if (d) { db.prepare('DELETE FROM push_subs WHERE device_hash=?').run(d.token_hash); db.prepare('DELETE FROM devices WHERE token_hash=?').run(d.token_hash); }
  setCookie(req, res, 'sd_d', '', 0);
}
function login(req, res, b) {
  const ip = hmac('ip:' + clientIp(req)), now = Date.now();
  db.prepare('DELETE FROM login_fails WHERE at<?').run(now - 24 * 3600e3);
  const mine = db.prepare('SELECT COUNT(*) n FROM login_fails WHERE ip=? AND at>?').get(ip, now - LOCK_MS).n;
  // Global cap as well, so a short password cannot be guessed from many addresses.
  const all = db.prepare('SELECT COUNT(*) n FROM login_fails').get().n;
  if (mine >= 5 || all >= 30) throw new Fail(429, 'locked');
  const stored = core.getMeta('admin_hash');
  if (!stored) throw new Fail(503, 'no_password');
  const pw = typeof b.password === 'string' ? b.password.slice(0, 128) : '';
  if (!core.verifyPassword(toDigits(pw), stored)) {
    db.prepare('INSERT INTO login_fails(ip,at) VALUES(?,?)').run(ip, now);
    throw new Fail(401, 'wrong_password', { left: Math.max(0, 4 - mine) });
  }
  db.prepare('DELETE FROM login_fails WHERE ip=?').run(ip);
  const t = token(), csrf = token(24);
  db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(sha(t), csrf, now, now);
  setCookie(req, res, 'sd_a', t, MAX_MS / 1000);
  if (!device(req)) {
    const d = token();
    db.prepare('INSERT INTO devices VALUES(?,?)').run(sha(d), now);
    setCookie(req, res, 'sd_d', d, DEVICE_DAYS * 86400);
  }
  send(res, 200, { csrf });
}

/* ---------- routes ---------- */
async function api(req, res, url) {
  const p = url.pathname, m = req.method, ip = clientIp(req);
  rateLimit('all:' + ip, 300, 60e3);

  if (m !== 'GET') {
    // CSRF defence: custom header (needs CORS preflight cross-site) + same-origin check + SameSite cookies.
    if (req.headers['x-sd-request'] !== '1') throw new Fail(403, 'forbidden');
    const origin = req.headers.origin;
    if (origin) { let host = ''; try { host = new URL(origin).host; } catch {} if (host !== req.headers.host) throw new Fail(403, 'forbidden'); }
  }

  if (m === 'GET' && p === '/api/products') return send(res, 200, shop.publicProducts());
  if (await shop.publicRoute(req, res, url) !== false) return;
  if (m === 'GET' && p === '/api/settings') return send(res, 200, core.getSettings());

  if (m === 'POST' && p === '/api/orders') {
    rateLimit('order:' + ip, 8, 3600e3);
    const b = await readJson(req, 20000);
    const idem = String(b.requestId || '');
    if (!/^[a-f0-9-]{20,64}$/i.test(idem)) throw new Fail(400, 'bad_request');
    if (b.consent !== true) throw new Fail(422, 'invalid_fields', { fields: ['consent'] });
    const c = validateCustomer(b);
    const qty = intIn(b.qty, 1, 20);
    const prod = db.prepare('SELECT * FROM products WHERE id=? AND active=1 AND deleted=0').get(intIn(b.productId, 1, 1e9) ?? 0);
    if (!prod || qty === null) throw new Fail(422, 'invalid_fields', { fields: [prod ? 'qty' : 'productId'] });
    const ch = customerHash(req, res, true);
    const s = core.getSettings();
    const payment = String(b.payment || 'cod');
    if (!{ cod: s.payCod, upi_delivery: s.payUpiDelivery, upi_online: s.payUpiOnline && s.upiId }[payment]) throw new Fail(422, 'invalid_fields', { fields: ['payment'] });
    const prior = db.prepare('SELECT * FROM orders WHERE idem=?').get(hmac('idem:' + idem));
    if (prior) { if (prior.customer_hash !== ch) throw new Fail(409, 'duplicate'); return send(res, 200, orderSummary(prior)); }
    const fp = hmac(`fp:${c.mobile}:${prod.id}:${qty}:${c.pin}`);
    const dup = db.prepare("SELECT * FROM orders WHERE fingerprint=? AND created>? AND status!='cancelled'").get(fp, Date.now() - 10 * 60e3);
    if (dup) throw new Fail(409, 'duplicate', dup.customer_hash === ch ? { orderId: dup.id } : {});
    // Prices, discount, delivery charge and stock are all decided on the server.
    const data = JSON.parse(prod.data);
    const phoneHash = hmac('phone:' + c.mobile);
    const id = newOrderId(), now = Date.now();
    const account = shop.customer(req);
    // Order, stock, coupon, notification and outgoing messages are written together or not at all.
    db.exec('BEGIN IMMEDIATE');
    try {
      const q = shop.quote(prod, qty, c.pin, b.coupon, phoneHash);
      if (q.couponError) throw new Fail(422, 'coupon_' + q.couponError, { fields: ['coupon'] });
      if (!q.deliverable) throw new Fail(422, 'not_deliverable', { fields: ['pin'] });
      const taken = shop.takeStock(prod.id, qty);
      if (q.coupon) db.prepare('UPDATE coupons SET used=used+1 WHERE code=?').run(q.coupon);
      db.prepare('INSERT INTO orders(id,customer_hash,phone_hash,fingerprint,idem,pii,product_id,product_bn,product_en,qty,unit_price,delivery_fee,total,created,payment,discount,coupon,account_id,stock_taken) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id, ch, phoneHash, fp, hmac('idem:' + idem), encrypt(c, id), prod.id, data.name_bn || data.name_en, data.name_en || data.name_bn, qty, prod.price, q.fee, q.total, now, payment, q.discount, q.coupon, account?.id ?? null, taken);
      notify.enqueue(id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    const row = db.prepare('SELECT * FROM orders WHERE id=?').get(id);
    notify.announce(row);
    return send(res, 201, orderSummary(row));
  }
  if (m === 'GET' && p === '/api/my-orders') {
    const ch = customerHash(req, res, false), acct = shop.customer(req);
    const rows = ch || acct ? db.prepare('SELECT * FROM orders WHERE customer_hash=? OR account_id=? ORDER BY created DESC LIMIT 100').all(ch, acct?.id ?? -1) : [];
    return send(res, 200, rows.map((o) => { const c = customerOf(o); return { ...orderSummary(o), productId: o.product_id, name: c?.name, mobile: c && '••••••' + c.mobile.slice(-4), pin: c?.pin }; }));
  }
  if (m === 'POST' && (p === '/api/track' || p === '/api/delete-request')) {
    rateLimit('track:' + ip, 10, 15 * 60e3);
    const o = findByIdAndPhone(await readJson(req, 2000));
    if (p === '/api/track') return send(res, 200, orderSummary(o));
    db.prepare('INSERT OR IGNORE INTO deletion_requests(order_id,created) VALUES(?,?)').run(o.id, Date.now());
    return send(res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/admin/login') { rateLimit('login:' + ip, 20, LOCK_MS); return login(req, res, await readJson(req, 2000)); }
  if (m === 'GET' && p === '/api/admin/session') { const s = session(req); return send(res, 200, s ? { admin: true, device: true, csrf: s.csrf } : { admin: false, device: !!device(req) }); }
  if (m === 'POST' && p === '/api/device/forget') { forgetDevice(req, res); return send(res, 200, { ok: true }); }
  if (m === 'GET' && p === '/api/admin/stream') {
    // Access is re-checked on every event, so expiry, logout and password change take effect at once.
    const access = () => (session(req, true) ? 'full' : device(req) ? 'alert' : null);
    if (!access()) throw new Fail(401, 'login_required');
    return notify.subscribe(req, res, access);
  }

  /* Everything below requires an authenticated admin. */
  if (!p.startsWith('/api/admin/')) throw new Fail(404, 'not_found');
  const s = session(req);
  if (!s) throw new Fail(401, 'login_required');
  if (m !== 'GET' && req.headers['x-csrf-token'] !== s.csrf) throw new Fail(403, 'forbidden');
  const route = p.slice('/api/admin/'.length);
  let mt;

  if (route === 'logout' && m === 'POST') { forgetDevice(req, res); db.prepare('DELETE FROM sessions WHERE token_hash=?').run(s.token_hash); setCookie(req, res, 'sd_a', '', 0); return send(res, 200, { ok: true }); }
  if (await shop.adminRoute(req, res, route) !== false) return;
  if (route === 'products' && m === 'GET') return send(res, 200, shop.adminProducts());
  if (route === 'products' && m === 'POST') {
    const v = validateProduct(await readJson(req, 60000));
    const r = db.prepare('INSERT INTO products(data,price,image,active,created,stock) VALUES(?,?,?,?,?,?)').run(JSON.stringify(v.data), v.price, v.image, v.active, Date.now(), v.stock ?? null);
    return send(res, 201, { id: Number(r.lastInsertRowid) });
  }
  if ((mt = /^products\/(\d+)$/.exec(route))) {
    const old = db.prepare('SELECT * FROM products WHERE id=?').get(Number(mt[1]));
    if (!old) throw new Fail(404, 'not_found');
    if (m === 'PUT') {
      const v = validateProduct(await readJson(req, 60000));
      db.prepare('UPDATE products SET data=?,price=?,image=?,active=?,stock=? WHERE id=?').run(JSON.stringify(v.data), v.price, v.image, v.active, v.stock === undefined ? old.stock : v.stock, old.id);
      if (old.image !== v.image) removeUpload(old.image);
      return send(res, 200, { ok: true });
    }
    // Delete moves to the trash; it can be restored from there.
    if (m === 'DELETE') { db.prepare('UPDATE products SET deleted=? WHERE id=?').run(Date.now(), old.id); return send(res, 200, { ok: true }); }
  }
  if (route === 'upload' && m === 'POST') { const b = await readJson(req, 4.5 * 1024 * 1024); return send(res, 201, { image: saveImage(b.dataUrl) }); }
  if (route === 'orders' && m === 'GET') return send(res, 200, db.prepare('SELECT * FROM orders ORDER BY created DESC LIMIT 500').all().map(notify.adminOrder));
  if ((mt = /^orders\/(SD-[0-9A-Z-]+)$/.exec(route)) && m === 'PUT') {
    const b = await readJson(req, 4000);
    const old = db.prepare('SELECT * FROM orders WHERE id=?').get(mt[1]);
    if (!old) throw new Fail(404, 'not_found');
    if (!STATUSES.includes(b.status)) throw new Fail(422, 'invalid_fields', { fields: ['status'] });
    db.exec('BEGIN IMMEDIATE');
    try {
      shop.onStatusChange(old, b.status); // returns or re-takes stock and coupon use
      db.prepare('UPDATE orders SET status=?, note=?, paid=? WHERE id=?').run(b.status, b.note === undefined ? old.note : clean(b.note, 300), b.paid === undefined ? old.paid : b.paid ? 1 : 0, old.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    db.prepare('UPDATE notifications SET seen=1 WHERE order_id=?').run(old.id);
    notify.changed(old.id);
    return send(res, 200, { ok: true });
  }
  if (route === 'notifications' && m === 'GET') return send(res, 200, { unseen: db.prepare('SELECT order_id FROM notifications WHERE seen=0').all().map((r) => r.order_id) });
  if ((mt = /^notifications\/(SD-[0-9A-Z-]+)\/seen$/.exec(route)) && m === 'POST') { db.prepare('UPDATE notifications SET seen=1 WHERE order_id=?').run(mt[1]); notify.changed(mt[1]); return send(res, 200, { ok: true }); }
  if (route === 'notify' && m === 'GET') return send(res, 200, notify.status());
  if (route === 'notify' && m === 'PUT') {
    const b = await readJson(req, 4000);
    const adminMobile = mobile(b.adminMobile);
    if (adminMobile && !/^[6-9]\d{9}$/.test(adminMobile)) throw new Fail(422, 'invalid_fields', { fields: ['adminMobile'] });
    notify.saveConfig({ adminMobile, sms: b.sms === true, customerSms: b.customerSms === true, push: b.push === true, sound: b.sound === true, pushDetails: b.pushDetails === true });
    return send(res, 200, notify.status());
  }
  if (route === 'notify/test' && m === 'POST') { rateLimit('test:' + ip, 5, 10 * 60e3); return send(res, 200, await notify.test()); }
  if (route === 'push/subscribe' && m === 'POST') {
    const b = await readJson(req, 4000), d = device(req);
    if (!d || !notify.validSubscription(b)) throw new Fail(422, 'invalid_fields', { fields: ['subscription'] });
    db.prepare('INSERT OR REPLACE INTO push_subs VALUES(?,?,?,?,?)').run(b.endpoint, b.keys.p256dh, b.keys.auth, d.token_hash, Date.now());
    return send(res, 200, { ok: true });
  }
  if (route === 'push/remove-all' && m === 'POST') { db.exec('DELETE FROM push_subs'); return send(res, 200, { ok: true }); }
  if ((mt = /^orders\/(SD-[0-9A-Z-]+)\/erase$/.exec(route)) && m === 'POST') {
    const r = db.prepare("UPDATE orders SET pii=NULL, phone_hash=NULL, customer_hash=NULL, account_id=NULL, fingerprint=NULL, note='' WHERE id=?").run(mt[1]);
    if (!r.changes) throw new Fail(404, 'not_found');
    db.prepare('UPDATE deletion_requests SET done=1 WHERE order_id=?').run(mt[1]);
    db.prepare("UPDATE outbox SET status='skipped' WHERE order_id=? AND status='pending'").run(mt[1]);
    return send(res, 200, { ok: true });
  }
  if (route === 'deletion-requests' && m === 'GET') return send(res, 200, db.prepare('SELECT order_id orderId, created, done FROM deletion_requests ORDER BY done, created DESC').all());
  if (route === 'settings' && m === 'PUT') {
    const b = await readJson(req, 10000), out = core.getSettings(), bad = [];
    const has = (k) => b[k] !== undefined;
    for (const k of ['deliveryPhone', 'doctorPhone', 'supportPhone']) if (has(k)) { out[k] = toDigits(clean(b[k], 20)).replace(/[\s-]/g, ''); if (out[k] && !/^\+?\d{8,13}$/.test(out[k])) bad.push(k); }
    if (has('email')) { out.email = clean(b.email, 100); if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) bad.push('email'); }
    for (const [k, max] of [['doctorName', 80], ['deliveryBoyName', 80], ['shopAddress', 300], ['upiName', 80], ['businessName', 120], ['ownerName', 80], ['drugLicence', 80], ['gstin', 20], ['grievanceName', 80], ['grievanceContact', 120]]) if (has(k)) out[k] = clean(b[k], max);
    if (has('whatsapp')) { out.whatsapp = mobile(b.whatsapp); if (out.whatsapp && !/^[6-9]\d{9}$/.test(out.whatsapp)) bad.push('whatsapp'); }
    if (has('zonesOnly')) out.zonesOnly = b.zonesOnly === true;
    if (has('lowStock')) { out.lowStock = intIn(b.lowStock, 0, 1000); if (out.lowStock === null) bad.push('lowStock'); }
    for (const k of ['returnPolicy_bn', 'returnPolicy_en']) if (has(k)) out[k] = paragraph(clean(b[k], 3000, true));
    for (const k of ['deliveryInfo_bn', 'deliveryInfo_en']) if (has(k)) out[k] = paragraph(clean(b[k], 800, true));
    for (const k of ['deliveryFee', 'freeAbove']) if (has(k)) { out[k] = intIn(b[k] || 0, 0, 100000); if (out[k] === null) bad.push(k); }
    for (const k of ['payCod', 'payUpiDelivery', 'payUpiOnline']) if (has(k)) out[k] = b[k] === true;
    if (has('upiId')) { out.upiId = clean(b.upiId, 80); if (out.upiId && !/^[\w.-]{2,}@[a-zA-Z][a-zA-Z0-9]+$/.test(out.upiId)) bad.push('upiId'); }
    if (out.payUpiOnline && !out.upiId) bad.push('upiId');
    if (!out.payCod && !out.payUpiDelivery && !out.payUpiOnline) bad.push('payCod');
    if (bad.length) throw new Fail(422, 'invalid_fields', { fields: bad });
    core.setMeta('settings', JSON.stringify(out));
    return send(res, 200, out);
  }
  if (route === 'password' && m === 'POST') {
    rateLimit('pw:' + ip, 5, LOCK_MS);
    const b = await readJson(req, 2000);
    if (!core.verifyPassword(toDigits(String(b.current || '')), core.getMeta('admin_hash'))) throw new Fail(403, 'wrong_password');
    const next = toDigits(String(b.next || ''));
    if (next.length < 8 || next.length > 128) throw new Fail(422, 'weak_password');
    core.setAdminPassword(next); // also ends every session
    return send(res, 200, { ok: true });
  }
  if (route === 'backup' && m === 'POST') return send(res, 200, { name: core.backup() });
  throw new Fail(404, 'not_found');
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.webmanifest': 'application/manifest+json' };
function serveFile(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new Fail(405, 'bad_request');
  // Search-engine friendly pages, sitemap and robots.txt are rendered from the database.
  const page = seo.render(url.pathname, siteOrigin(req));
  if (page) return reply(res, page.status, { 'Content-Type': page.type, 'Cache-Control': 'no-cache' }, page.body);
  const rel = url.pathname;
  // Only flat, known-safe paths; this rules out traversal into data/ or source files.
  const up = /^\/uploads\/([a-f0-9]{32}\.(jpg|png|webp))$/.exec(rel);
  if (!up && !/^\/(img\/)?[a-z0-9_-]+\.(css|js|svg|png|webmanifest)$/.test(rel)) throw new Fail(404, 'not_found');
  const file = up ? path.join(core.UPLOADS, up[1]) : path.join(PUBLIC, rel);
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'not_found' });
    reply(res, 200, { 'Content-Type': TYPES[path.extname(file)], 'Cache-Control': up ? 'public, max-age=31536000, immutable' : 'no-cache' }, buf);
  });
}
function siteOrigin(req) {
  if (process.env.PUBLIC_HOST) return 'https://' + process.env.PUBLIC_HOST;
  const host = /^[a-z0-9.-]+(:\d+)?$/i.test(req.headers.host || '') ? req.headers.host : 'localhost';
  return (isSecure(req) ? 'https://' : 'http://') + host;
}

async function handler(req, res) {
  try {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    if (isSecure(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // In production, refuse to carry customer data over plain HTTP.
    if (PROD && !isSecure(req)) {
      if (req.method !== 'GET' || !process.env.PUBLIC_HOST) throw new Fail(403, 'https_required');
      res.writeHead(308, { Location: `https://${process.env.PUBLIC_HOST}${req.url.startsWith('/') ? req.url : '/'}` });
      return res.end();
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await api(req, res, url);
    else serveFile(req, res, url);
  } catch (e) {
    if (e instanceof Fail) return send(res, e.status, { error: e.code, ...e.extra });
    console.error(new Date().toISOString(), e.message); // never log request bodies (customer data)
    if (!res.headersSent) send(res, 500, { error: 'server_error' });
  }
}

const shop = createShop({ Fail, send, readJson, rateLimit, clientIp, cookies, setCookie, clean, mobile, intIn, toDigits, customerHash, removeUpload, orderSummary });

function start(port = Number(process.env.PORT) || 3000) {
  if (!core.getMeta('admin_hash') && process.env.ADMIN_PASSWORD) core.setAdminPassword(process.env.ADMIN_PASSWORD);
  if (!core.getMeta('admin_hash')) console.warn('Admin password not set. Run: node set-password.js');
  core.seedSamples();
  notify.startWorker();
  const daily = () => { try { if (Date.now() - Number(core.getMeta('last_backup') || 0) > 23 * 3600e3) core.backup(); } catch (e) { console.error('backup failed:', e.message); } };
  daily(); setInterval(daily, 3600e3).unref();
  const server = TLS ? https.createServer({ cert: fs.readFileSync(process.env.TLS_CERT), key: fs.readFileSync(process.env.TLS_KEY) }, handler) : http.createServer(handler);
  server.headersTimeout = 15000; server.requestTimeout = 30000;
  return server.listen(port, () => console.log(`SALIMIYA DAWAKHANA running on ${TLS ? 'https' : 'http'}://localhost:${server.address().port}`));
}
if (require.main === module) start();
module.exports = { start, bullets, paragraph };
