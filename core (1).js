'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const DATA = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const UPLOADS = path.join(DATA, 'uploads');
const BACKUPS = path.join(DATA, 'backups');
for (const d of [DATA, UPLOADS, BACKUPS]) fs.mkdirSync(d, { recursive: true, mode: 0o700 });

/* Encryption key: from DATA_KEY (64 hex chars) or generated once into data/secret.key */
function loadKey() {
  let hex = process.env.DATA_KEY;
  const file = path.join(DATA, 'secret.key');
  if (!hex) {
    if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    hex = fs.readFileSync(file, 'utf8').trim();
  }
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('DATA_KEY must be 64 hex characters');
  return Buffer.from(hex, 'hex');
}
const KEY = loadKey();
const HMAC_KEY = crypto.createHmac('sha256', KEY).update('lookup-v1').digest();

const hmac = (v) => crypto.createHmac('sha256', HMAC_KEY).update(String(v)).digest('hex');
const sha = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
const token = (n = 32) => crypto.randomBytes(n).toString('hex');

function encrypt(obj, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function decrypt(str, aad) {
  const b = Buffer.from(str, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

const db = new DatabaseSync(path.join(DATA, 'shop.db'));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA secure_delete=ON;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, price INTEGER NOT NULL CHECK(price>0),
  image TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS orders(
  id TEXT PRIMARY KEY, customer_hash TEXT, phone_hash TEXT, fingerprint TEXT, idem TEXT UNIQUE,
  pii TEXT, product_id INTEGER, product_bn TEXT, product_en TEXT, qty INTEGER NOT NULL,
  unit_price INTEGER NOT NULL, delivery_fee INTEGER NOT NULL, total INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS login_fails(ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS deletion_requests(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0);
`);

const columns = db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name);
if (!columns.includes('payment')) db.exec("ALTER TABLE orders ADD COLUMN payment TEXT NOT NULL DEFAULT 'cod'");
if (!columns.includes('paid')) db.exec('ALTER TABLE orders ADD COLUMN paid INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS notifications(order_id TEXT PRIMARY KEY, created INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS outbox(id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, kind TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '', UNIQUE(order_id, kind));
CREATE TABLE IF NOT EXISTS devices(token_hash TEXT PRIMARY KEY, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, device_hash TEXT NOT NULL, created INTEGER NOT NULL);
`);

const addColumn = (table, name, def) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`); };
addColumn('products', 'stock', 'INTEGER'); // NULL = stock not tracked
addColumn('products', 'deleted', 'INTEGER NOT NULL DEFAULT 0');
addColumn('orders', 'discount', 'INTEGER NOT NULL DEFAULT 0');
addColumn('orders', 'coupon', "TEXT NOT NULL DEFAULT ''");
addColumn('orders', 'account_id', 'INTEGER');
addColumn('orders', 'stock_taken', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS customers(id INTEGER PRIMARY KEY AUTOINCREMENT, phone_hash TEXT NOT NULL UNIQUE, pii TEXT NOT NULL, pw TEXT NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS csessions(token_hash TEXT PRIMARY KEY, customer_id INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cust_fails(k TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS deleted_accounts(phone_hash TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS coupons(code TEXT PRIMARY KEY, type TEXT NOT NULL, value INTEGER NOT NULL, min_order INTEGER NOT NULL DEFAULT 0, max_discount INTEGER NOT NULL DEFAULT 0,
  expires TEXT NOT NULL DEFAULT '', usage_limit INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, once INTEGER NOT NULL DEFAULT 1, show INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, title_bn TEXT NOT NULL DEFAULT '', title_en TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS zones(prefix TEXT PRIMARY KEY, label TEXT NOT NULL, fee INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY AUTOINCREMENT, product_id INTEGER NOT NULL, order_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created INTEGER NOT NULL);
`);

const getMeta = (k) => db.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v;
const setMeta = (k, v) => db.prepare('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, v);

/* Password hashing: scrypt with a random salt */
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 64, SCRYPT).toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  const got = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64, SCRYPT);
  return crypto.timingSafeEqual(got, Buffer.from(hash, 'hex'));
}
function setAdminPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 6 || pw.length > 128) throw new Error('Password must be 6-128 characters');
  setMeta('admin_hash', hashPassword(pw));
  db.exec('DELETE FROM sessions; DELETE FROM login_fails; DELETE FROM devices; DELETE FROM push_subs;');
}

const DEFAULT_SETTINGS = {
  deliveryPhone: '', doctorPhone: '', doctorName: '', supportPhone: '', email: '', shopAddress: '',
  deliveryBoyName: '', deliveryFee: 0, freeAbove: 0,
  whatsapp: '', businessName: '', ownerName: '', drugLicence: '', gstin: '', grievanceName: '', grievanceContact: '', zonesOnly: false, lowStock: 5,
  returnPolicy_bn: 'ভুল, ভাঙা, মেয়াদোত্তীর্ণ বা সিল খোলা পণ্য পেলে ডেলিভারির ৪৮ ঘণ্টার মধ্যে অর্ডার আইডিসহ জানান।\nযাচাইয়ের পর পণ্য বদল বা টাকা ফেরত দেওয়া হবে।\nঅনুমোদিত রিফান্ড ৭ কার্যদিবসের মধ্যে UPI বা ব্যাংকে পাঠানো হবে।\nঠিক অবস্থায় পাওয়া ওষুধ খোলার বা ব্যবহারের পর ফেরত নেওয়া হয় না।\nপাঠানোর আগে অর্ডার বাতিল করতে গ্রাহক সহায়তায় ফোন করুন।',
  returnPolicy_en: 'If you receive a wrong, damaged, expired or unsealed item, tell us with your Order ID within 48 hours of delivery.\nAfter verification we replace the item or refund you.\nApproved refunds are sent by UPI or bank within 7 working days.\nMedicines delivered in good condition cannot be returned once opened or used.\nTo cancel before dispatch, call customer support.',
  payCod: true, payUpiDelivery: false, payUpiOnline: false, upiId: '', upiName: '',
  deliveryInfo_bn: 'অর্ডার পাওয়ার পর আমরা ফোনে যোগাযোগ করব।',
  deliveryInfo_en: 'We will call you after receiving your order.',
};
const getSettings = () => ({ ...DEFAULT_SETTINGS, ...JSON.parse(getMeta('settings') || '{}') });

function seedSamples() {
  if (getMeta('seeded')) return;
  const warn = { warnings_bn: 'ব্যবহারের আগে চিকিৎসকের পরামর্শ নিন\nগর্ভাবস্থা ও স্তন্যদানকালে চিকিৎসকের অনুমতি ছাড়া ব্যবহার করবেন না\nশিশুদের নাগালের বাইরে রাখুন', warnings_en: 'Consult a doctor before use\nDo not use during pregnancy or breastfeeding without medical advice\nKeep out of reach of children' };
  const common = { ingredients_bn: 'নমুনা তথ্য — পণ্যের লেবেল অনুযায়ী লিখুন', ingredients_en: 'Sample text — enter as printed on the label', manufacturer_bn: 'নমুনা তথ্য — প্রস্তুতকারক ও লাইসেন্স নম্বর লিখুন', manufacturer_en: 'Sample text — enter manufacturer and licence number', claims_bn: '', claims_en: '', usage_bn: 'লেবেল বা চিকিৎসকের নির্দেশ অনুযায়ী ব্যবহার করুন', usage_en: 'Use as directed on the label or by your doctor', sample: true, ...warn };
  const items = [
    ['ত্রিফলা চূর্ণ', 'Triphala Churna', 180, 'churna', 'ঐতিহ্যগতভাবে হজমের সহায়তায় ব্যবহৃত', 'Traditionally used to support digestion'],
    ['অশ্বগন্ধা ক্যাপসুল', 'Ashwagandha Capsules', 320, 'capsule', 'ঐতিহ্যগতভাবে সাধারণ সুস্থতার জন্য ব্যবহৃত', 'Traditionally used for general wellness'],
    ['তুলসী সিরাপ', 'Tulsi Syrup', 140, 'syrup', 'ঐতিহ্যগতভাবে গলার আরামের জন্য ব্যবহৃত', 'Traditionally used to soothe the throat'],
    ['ভেষজ মালিশ তেল', 'Herbal Massage Oil', 220, 'oil', 'বাহ্যিক মালিশের জন্য ব্যবহৃত', 'Used for external massage'],
  ];
  const ins = db.prepare('INSERT INTO products(data,price,image,active,created) VALUES(?,?,?,1,?)');
  items.forEach(([bn, en, price, img, ubn, uen], i) => ins.run(JSON.stringify({ ...common, name_bn: bn, name_en: en, uses_bn: ubn, uses_en: uen, benefits_bn: ubn, benefits_en: uen, description_bn: 'এটি একটি নমুনা পণ্য। অ্যাডমিন লকার থেকে আসল তথ্য দিয়ে বদলে দিন।', description_en: 'This is a sample product. Replace it with real details from the Admin Locker.' }), price, `/img/${img}.svg`, Date.now() - i));
  setMeta('seeded', '1');
}

/* Consistent snapshot of the database plus uploaded images. Keeps the last 14 days. */
function backup() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let dir = path.join(BACKUPS, stamp);
  for (let n = 2; fs.existsSync(dir); n++) dir = path.join(BACKUPS, `${stamp}-${n}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  db.prepare('VACUUM INTO ?').run(path.join(dir, 'shop.db'));
  fs.cpSync(UPLOADS, path.join(dir, 'uploads'), { recursive: true });
  const cutoff = Date.now() - 14 * 864e5;
  for (const name of fs.readdirSync(BACKUPS)) {
    const p = path.join(BACKUPS, name);
    if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { recursive: true, force: true });
  }
  setMeta('last_backup', String(Date.now()));
  return path.basename(dir);
}

module.exports = { ROOT, DATA, UPLOADS, db, getMeta, setMeta, hmac, sha, token, encrypt, decrypt, verifyPassword, hashPassword, setAdminPassword, UPLOADS_DIR: UPLOADS, getSettings, seedSamples, backup };
