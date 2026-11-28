'use strict';
// Real-time order alerts: live stream (SSE), Web Push (RFC 8291 + VAPID) and SMS gateways.
const crypto = require('node:crypto');
const { db, getMeta, setMeta, encrypt, decrypt } = require('./core');

const DEFAULTS = { adminMobile: '', sms: false, customerSms: false, push: true, sound: true, pushDetails: false };
const config = () => ({ ...DEFAULTS, ...JSON.parse(getMeta('notify') || '{}') });
const saveConfig = (c) => setMeta('notify', JSON.stringify(c));
const b64 = (b) => Buffer.from(b).toString('base64url');
const hm = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

const adminOrder = (o) => ({
  id: o.id, product_bn: o.product_bn, product_en: o.product_en, qty: o.qty, unitPrice: o.unit_price, deliveryFee: o.delivery_fee,
  total: o.total, status: o.status, created: o.created, payment: o.payment, paid: !!o.paid, note: o.note,
  customer: o.pii ? decrypt(o.pii, o.id) : null,
  messages: db.prepare('SELECT kind, status, error FROM outbox WHERE order_id=?').all(o.id),
});

/* ---------- live stream ---------- */
const clients = new Set();
function subscribe(req, res, access) {
  if (clients.size >= 30) { const oldest = clients.values().next().value; oldest.res.end(); clients.delete(oldest); }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 4000\n: connected\n\n');
  const c = { res, access };
  clients.add(c);
  req.on('close', () => clients.delete(c));
}
function broadcast(make) {
  let n = 0;
  for (const c of clients) {
    const level = c.access();
    if (!level) { c.res.end(); clients.delete(c); continue; }
    c.res.write(`data: ${JSON.stringify(make(level))}\n\n`); n++;
  }
  return n;
}
setInterval(() => { for (const c of clients) c.res.write(': ping\n\n'); }, 25000).unref();
// Customer details go only to a logged-in admin; an alert-only device receives just the order ID.
const announce = (row) => { broadcast((level) => ({ type: 'order', orderId: row.id, order: level === 'full' ? adminOrder(row) : undefined })); setImmediate(process_); };
const changed = (orderId) => broadcast(() => ({ type: 'change', orderId }));

/* ---------- Web Push ---------- */
function vapid() {
  let stored = getMeta('vapid');
  if (!stored) {
    const ec = crypto.createECDH('prime256v1'); ec.generateKeys();
    stored = JSON.stringify({ pub: b64(ec.getPublicKey()), priv: encrypt(b64(ec.getPrivateKey()), 'vapid') });
    setMeta('vapid', stored);
  }
  const v = JSON.parse(stored);
  return { pub: v.pub, priv: decrypt(v.priv, 'vapid') };
}
function vapidHeader(endpoint) {
  const { pub, priv } = vapid(), p = Buffer.from(pub, 'base64url');
  const key = crypto.createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', d: priv, x: b64(p.subarray(1, 33)), y: b64(p.subarray(33)) } });
  const part = (o) => b64(JSON.stringify(o));
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: process.env.VAPID_SUBJECT || 'mailto:admin@example.com' })}`;
  return `vapid t=${data}.${b64(crypto.sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }))}, k=${pub}`;
}
/* RFC 8291 payload encryption (aes128gcm). salt/senderKey are parameters only so tests can use the RFC vector. */
function encryptPush(payload, p256dh, auth, salt = crypto.randomBytes(16), senderKey) {
  const ec = crypto.createECDH('prime256v1');
  if (senderKey) ec.setPrivateKey(Buffer.from(senderKey, 'base64url')); else ec.generateKeys();
  const ua = Buffer.from(p256dh, 'base64url'), as = ec.getPublicKey();
  const ikm = hm(hm(Buffer.from(auth, 'base64url'), ec.computeSecret(ua)), Buffer.concat([Buffer.from('WebPush: info\0'), ua, as, Buffer.from([1])]));
  const prk = hm(salt, ikm);
  const cek = hm(prk, 'Content-Encoding: aes128gcm\0\x01').subarray(0, 16);
  const nonce = hm(prk, 'Content-Encoding: nonce\0\x01').subarray(0, 12);
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([as.length]), as, body]);
}
// Only real browser push services, so a subscription cannot make the server call arbitrary addresses.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|web\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
function validSubscription(s) {
  try {
    const u = new URL(s.endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.test(u.hostname) && s.endpoint.length < 600
      && Buffer.from(s.keys.p256dh, 'base64url').length === 65 && Buffer.from(s.keys.auth, 'base64url').length === 16;
  } catch { return false; }
}
function pushText(o) {
  const head = { title: '🔔 নতুন অর্ডার এসেছে', tag: o.id, orderId: o.id };
  const line = `${o.id}\n${o.product_bn} × ${o.qty} · ₹${o.total}`;
  const c = config().pushDetails && o.pii ? decrypt(o.pii, o.id) : null;
  if (!c) return { ...head, body: line };
  return { ...head, body: `${line}\n${c.name} · ${c.mobile}${c.altPhone ? ' / ' + c.altPhone : ''}\n${c.address}, গ্রাম: ${c.village}, পোস্ট: ${c.postOffice}, থানা: ${c.policeStation}, ${c.district}, ${c.state} - ${c.pin}\n${new Date(o.created).toLocaleString('bn-IN', { timeZone: 'Asia/Kolkata' })}`.slice(0, 1200) };
}
async function sendPush(message) {
  const subs = db.prepare('SELECT s.* FROM push_subs s JOIN devices d ON d.token_hash=s.device_hash WHERE d.created>?').all(Date.now() - 30 * 864e5);
  const result = { devices: subs.length, sent: 0, failed: 0 };
  await Promise.all(subs.map(async (s) => {
    try {
      const r = await fetch(s.endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body: encryptPush(JSON.stringify(message), s.p256dh, s.auth),
        headers: { Authorization: vapidHeader(s.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' } });
      if (r.ok) result.sent++;
      else { result.failed++; if (r.status === 404 || r.status === 410) db.prepare('DELETE FROM push_subs WHERE endpoint=?').run(s.endpoint); }
    } catch { result.failed++; }
  }));
  return result;
}

/* ---------- SMS gateway (keys come only from server environment variables) ---------- */
function gateway() {
  const e = process.env;
  if (e.SMS_PROVIDER === 'msg91' && e.MSG91_AUTHKEY && e.MSG91_SENDER) return 'msg91';
  if (e.SMS_PROVIDER === 'twilio' && e.TWILIO_SID && e.TWILIO_TOKEN && e.TWILIO_FROM) return 'twilio';
  if (e.SMS_PROVIDER === 'webhook' && /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])/.test(e.SMS_WEBHOOK_URL || '')) return 'webhook';
  return null;
}
class SmsError extends Error { constructor(msg, outcome) { super(msg); this.outcome = outcome; } } // retry | failed | unknown
async function sendSms({ to, text, kind, vars }) {
  const e = process.env, provider = gateway(), number = '91' + to;
  if (!provider) throw new SmsError('gateway not configured', 'failed');
  let url, init;
  if (provider === 'msg91') {
    const flow = kind === 'customer_sms' ? e.MSG91_FLOW_CUSTOMER : e.MSG91_FLOW_ADMIN;
    if (!flow) throw new SmsError('template id missing', 'failed');
    url = 'https://control.msg91.com/api/v5/flow/';
    init = { headers: { authkey: e.MSG91_AUTHKEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ flow_id: flow, sender: e.MSG91_SENDER, recipients: [{ mobiles: number, ...Object.fromEntries(vars.map((v, i) => [`VAR${i + 1}`, String(v)])) }] }) };
  } else if (provider === 'twilio') {
    url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(e.TWILIO_SID)}/Messages.json`;
    init = { headers: { Authorization: 'Basic ' + Buffer.from(`${e.TWILIO_SID}:${e.TWILIO_TOKEN}`).toString('base64') }, body: new URLSearchParams({ To: '+' + number, From: e.TWILIO_FROM, Body: text }) };
  } else {
    url = e.SMS_WEBHOOK_URL;
    init = { headers: { 'Content-Type': 'application/json', ...(e.SMS_WEBHOOK_KEY ? { Authorization: 'Bearer ' + e.SMS_WEBHOOK_KEY } : {}) }, body: JSON.stringify({ to: number, message: text, type: kind }) };
  }
  let r, body;
  try {
    r = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), ...init });
    body = await r.text();
  } catch (err) {
    // If the request may have reached the gateway, do not resend: that could deliver the SMS twice.
    const neverSent = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(err.cause?.code);
    throw new SmsError(neverSent ? 'cannot reach gateway' : 'no reply from gateway', neverSent ? 'retry' : 'unknown');
  }
  if (r.status === 429) throw new SmsError('gateway busy', 'retry');
  if (!r.ok) throw new SmsError(`gateway HTTP ${r.status}`, r.status >= 500 ? 'unknown' : 'failed');
  if (provider === 'msg91' && !/"type"\s*:\s*"success"/.test(body)) throw new SmsError('gateway rejected the message', 'failed');
}
function smsFor(kind, o) {
  const cfg = config(), c = o.pii && decrypt(o.pii, o.id);
  if (!c) return null;
  if (kind === 'customer_sms') return { kind, to: c.mobile, vars: [o.id, o.total], text: `SALIMIYA DAWAKHANA: আপনার অর্ডার ${o.id} পাওয়া গেছে। মোট ₹${o.total}।` };
  if (!cfg.adminMobile) return null;
  const item = `${o.product_en} x ${o.qty}`;
  return { kind, to: cfg.adminMobile, vars: [o.id, c.name, c.mobile, item, o.total], text: `New order ${o.id}: ${c.name}, ${c.mobile}, ${item}, Rs ${o.total}. Open the Admin Locker for the address.` };
}

/* ---------- outbox: one row per order and channel, so nothing is sent twice ---------- */
function enqueue(orderId) { // call inside the order's transaction
  const cfg = config(), now = Date.now();
  db.prepare('INSERT OR IGNORE INTO notifications(order_id,created) VALUES(?,?)').run(orderId, now);
  const add = db.prepare('INSERT OR IGNORE INTO outbox(order_id,kind,status,next_at,error) VALUES(?,?,?,?,?)');
  const smsRow = (kind, on) => { if (on) add.run(orderId, kind, gateway() ? 'pending' : 'skipped', now, gateway() ? '' : 'gateway not configured'); };
  smsRow('admin_sms', cfg.sms && cfg.adminMobile);
  smsRow('customer_sms', cfg.customerSms);
  if (cfg.push) add.run(orderId, 'push', 'pending', now, '');
}
let busy = false;
async function process_() {
  if (busy) return;
  busy = true;
  try {
    let job;
    while ((job = db.prepare("SELECT * FROM outbox WHERE status='pending' AND next_at<=? ORDER BY id LIMIT 1").get(Date.now()))) {
      const set = (status, error = '', next = job.next_at) => db.prepare('UPDATE outbox SET status=?, error=?, next_at=?, attempts=? WHERE id=?').run(status, error, next, job.attempts + 1, job.id);
      const retry = (error) => (job.attempts >= 2 ? set('failed', error) : set('pending', error, Date.now() + 60e3 * (job.attempts + 1)));
      set('sending');
      const o = db.prepare('SELECT * FROM orders WHERE id=?').get(job.order_id);
      try {
        if (!o) set('skipped');
        else if (job.kind === 'push') {
          const r = await sendPush(pushText(o));
          if (!r.devices) set('skipped', 'no device registered');
          else if (r.sent) set('sent'); else retry('push service unreachable or rejected');
        } else {
          const msg = smsFor(job.kind, o);
          if (!msg) set('skipped');
          else { await sendSms(msg); set('sent'); }
        }
      } catch (e) {
        if (e.outcome === 'retry') retry(e.message); else set(e.outcome || 'failed', e.outcome ? e.message : 'internal error');
      }
    }
  } finally { busy = false; }
}
function startWorker() {
  // A message interrupted by a restart may already have gone out, so it is not repeated.
  db.exec("UPDATE outbox SET status='unknown', error='server restarted' WHERE status='sending'");
  setInterval(() => process_().catch((e) => console.error('notify:', e.message)), 15000).unref();
  setImmediate(process_);
}

const status = () => ({ config: config(), gateway: gateway(), publicKey: vapid().pub, devices: db.prepare('SELECT COUNT(*) n FROM push_subs').get().n });
async function test() {
  const cfg = config();
  const live = broadcast(() => ({ type: 'test' }));
  const push = cfg.push ? await sendPush({ title: '🔔 টেস্ট নোটিফিকেশন', body: 'SALIMIYA DAWAKHANA', tag: 'sd-test' }) : null;
  let sms = 'off';
  if (cfg.sms) {
    if (!cfg.adminMobile) sms = 'no admin mobile number';
    else {
      try { await sendSms({ to: cfg.adminMobile, kind: 'admin_sms', vars: ['TEST', 'Test', '0000000000', 'Test x 1', 0], text: 'SALIMIYA DAWAKHANA test notification' }); sms = 'accepted by gateway'; } catch (e) { sms = e.message; }
    }
  }
  return { live, push, sms };
}

module.exports = { saveConfig, status, test, enqueue, announce, changed, subscribe, adminOrder, validSubscription, encryptPush, vapidHeader, vapid, startWorker, process: process_ };
