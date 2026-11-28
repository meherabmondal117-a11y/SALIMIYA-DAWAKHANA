'use strict';
// Stock, coupons, delivery zones, customer accounts, reviews, dashboard and recovery.
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');
const { db, hmac, sha, token, encrypt, decrypt } = core;

/* Wording that must not appear in product text: cure/guarantee promises and diseases listed in the
   Drugs and Magic Remedies Act schedule. This is a safety net, not a legal review. */
const CLAIM = /guarantee[d]?|miracle|\bcures?\b|\bcuring\b|100\s*%\s*(cure|safe|effective|result)|no side[- ]effects?|cancer|tumou?r|diabet|blood pressure|heart disease|paralysis|epilep|kidney stone|gall ?stone|tubercul|leprosy|cataract|glaucoma|deafness|blindness|obesity|rheumati|impoten|sexual|infertil|sterility|menstrua|miscarriage|abortion|contracept|typhoid|pneumonia|\bfever\b|ulcer|hernia|piles cure|গ্যারান্টি|অলৌকিক|সম্পূর্ণ নিরাময়|রোগ সার|রোগ নিরাময়|১০০\s*%\s*(নিরাময়|নিরাপদ|কার্যকর)|পার্শ্বপ্রতিক্রিয়া নেই|পার্শ্বপ্রতিক্রিয়াহীন|ক্যান্সার|ক্যানসার|টিউমার|ডায়াবেটিস|মধুমেহ|রক্তচাপ|হৃদরোগ|প্যারালাইসিস|পক্ষাঘাত|মৃগী|কিডনি(র)? ?পাথর|পিত্ত ?পাথর|যক্ষ্মা|কুষ্ঠ|ছানি|বধিরতা|অন্ধত্ব|স্থূলতা|বাতরোগ|যৌন|পুরুষত্বহীন|বন্ধ্যাত্ব|ঋতুস্রাব|মাসিক|গর্ভপাত|জন্মনিরোধ|টাইফয়েড|নিউমোনিয়া|জ্বর|আলসার|হার্নিয়া/i;
const CLAIM_FIELDS = ['name', 'uses', 'description', 'benefits', 'usage', 'claims'];
function findClaim(data) {
  for (const f of CLAIM_FIELDS) for (const lang of ['bn', 'en']) {
    const m = CLAIM.exec(String(data[`${f}_${lang}`] || '').normalize('NFC'));
    if (m) return { field: `${f}_${lang}`, word: m[0] };
  }
  return null;
}

const IST = 5.5 * 3600e3;
const today = () => new Date(Date.now() + IST).toISOString().slice(0, 10);
const isExpired = (expiry) => !!expiry && expiry < today().slice(0, 7);

module.exports = function createShop(h) {
  const { Fail, send, readJson, rateLimit, clientIp, cookies, setCookie, clean, mobile, intIn, toDigits, customerHash, removeUpload } = h;

  /* ---------- products & stock ---------- */
  const ratings = () => new Map(db.prepare("SELECT product_id id, ROUND(AVG(rating),1) avg, COUNT(*) n FROM reviews WHERE status='approved' GROUP BY product_id").all().map((r) => [r.id, r]));
  const base = (r) => ({ id: r.id, price: r.price, image: r.image, active: !!r.active, ...JSON.parse(r.data) });
  function publicProducts() {
    const rate = ratings(), low = core.getSettings().lowStock;
    return db.prepare('SELECT * FROM products WHERE active=1 AND deleted=0 ORDER BY created DESC').all().map((r) => {
      const p = base(r), expired = isExpired(p.expiry);
      return { ...p, expired, available: !expired && (r.stock === null || r.stock > 0), left: r.stock !== null && r.stock <= low ? r.stock : null, rating: rate.get(r.id)?.avg || 0, reviews: rate.get(r.id)?.n || 0 };
    });
  }
  const adminProducts = () => db.prepare('SELECT * FROM products ORDER BY created DESC').all().map((r) => ({ ...base(r), stock: r.stock, deleted: r.deleted }));
  function takeStock(productId, qty) {
    const p = db.prepare('SELECT stock, data FROM products WHERE id=?').get(productId);
    if (isExpired(JSON.parse(p.data).expiry)) throw new Fail(422, 'out_of_stock', { fields: ['productId'] });
    if (p.stock === null) return 0;
    if (!db.prepare('UPDATE products SET stock=stock-? WHERE id=? AND stock>=?').run(qty, productId, qty).changes) throw new Fail(422, 'out_of_stock', { fields: ['qty'] });
    return qty;
  }
  function onStatusChange(order, next) {
    if (next === 'cancelled' && order.status !== 'cancelled') {
      if (order.stock_taken) db.prepare('UPDATE products SET stock=stock+? WHERE id=? AND stock IS NOT NULL').run(order.stock_taken, order.product_id);
      db.prepare('UPDATE orders SET stock_taken=0 WHERE id=?').run(order.id);
      if (order.coupon) db.prepare('UPDATE coupons SET used=MAX(0,used-1) WHERE code=?').run(order.coupon);
    } else if (order.status === 'cancelled' && next !== 'cancelled') {
      const p = db.prepare('SELECT stock FROM products WHERE id=?').get(order.product_id);
      if (p && p.stock !== null) db.prepare('UPDATE orders SET stock_taken=? WHERE id=?').run(takeStock(order.product_id, order.qty), order.id);
      if (order.coupon) db.prepare('UPDATE coupons SET used=used+1 WHERE code=?').run(order.coupon);
    }
  }

  /* ---------- price: delivery zone + coupon ---------- */
  function zoneFor(pin) {
    if (!/^\d{6}$/.test(pin)) return null;
    return db.prepare('SELECT * FROM zones WHERE ?1 LIKE prefix || \'%\' ORDER BY length(prefix) DESC LIMIT 1').get(pin) || null;
  }
  function quote(prod, qty, pin, code, phoneHash) {
    const s = core.getSettings(), sub = prod.price * qty;
    const zone = zoneFor(String(pin || ''));
    const out = { sub, discount: 0, coupon: '', couponError: '', area: zone?.label || '', deliverable: !(s.zonesOnly && /^\d{6}$/.test(pin || '') && !zone) };
    out.fee = s.freeAbove > 0 && sub >= s.freeAbove ? 0 : zone ? zone.fee : s.deliveryFee;
    out.stockShort = prod.stock !== null && prod.stock < qty;
    const wanted = clean(code, 20).toUpperCase();
    if (wanted) {
      const c = db.prepare('SELECT * FROM coupons WHERE code=? AND active=1').get(wanted);
      if (!c) out.couponError = 'invalid';
      else if (c.expires && c.expires < today()) out.couponError = 'expired';
      else if (sub < c.min_order) out.couponError = 'min';
      else if ((c.usage_limit && c.used >= c.usage_limit) || (c.once && phoneHash && db.prepare("SELECT 1 FROM orders WHERE phone_hash=? AND coupon=? AND status!='cancelled'").get(phoneHash, c.code))) out.couponError = 'used';
      else {
        let d = c.type === 'percent' ? Math.floor((sub * c.value) / 100) : c.value;
        if (c.max_discount) d = Math.min(d, c.max_discount);
        out.discount = Math.min(d, sub); out.coupon = c.code;
      }
    }
    out.total = sub - out.discount + out.fee;
    return out;
  }
  const offers = () => db.prepare("SELECT code,type,value,min_order minOrder,title_bn,title_en FROM coupons WHERE active=1 AND show=1 AND (expires='' OR expires>=?) AND (usage_limit=0 OR used<usage_limit)").all(today());

  /* ---------- customer accounts ---------- */
  const SESSION_MS = 30 * 864e5;
  function customer(req) {
    const t = cookies(req).sd_u;
    if (!t) return null;
    return db.prepare('SELECT c.* FROM csessions s JOIN customers c ON c.id=s.customer_id WHERE s.token_hash=? AND s.created>?').get(sha(t), Date.now() - SESSION_MS) || null;
  }
  const profile = (c) => (c ? { loggedIn: true, ...decrypt(c.pii, 'cust:' + c.phone_hash) } : { loggedIn: false });
  function startSession(req, res, id) {
    const t = token();
    db.prepare('INSERT INTO csessions VALUES(?,?,?)').run(sha(t), id, Date.now());
    setCookie(req, res, 'sd_u', t, SESSION_MS / 1000);
    const ch = customerHash(req, res, false); // adopt orders already placed from this device
    if (ch) db.prepare('UPDATE orders SET account_id=? WHERE customer_hash=? AND account_id IS NULL').run(id, ch);
  }
  function endSession(req, res) {
    const t = cookies(req).sd_u;
    if (t) db.prepare('DELETE FROM csessions WHERE token_hash=?').run(sha(t));
    setCookie(req, res, 'sd_u', '', 0);
    setCookie(req, res, 'sd_c', '', 0); // so the next person on this phone does not see these orders
  }
  const validPassword = (pw) => typeof pw === 'string' && pw.length >= 8 && pw.length <= 128;

  /* ---------- reviews ---------- */
  function reviewableOrder(req, res, productId) {
    const ch = customerHash(req, res, false), acct = customer(req);
    if (!ch && !acct) return null;
    return db.prepare("SELECT id FROM orders WHERE product_id=? AND status='delivered' AND (customer_hash=? OR account_id=?) AND id NOT IN (SELECT order_id FROM reviews) LIMIT 1").get(productId, ch, acct?.id ?? -1) || null;
  }

  async function publicRoute(req, res, url) {
    const p = url.pathname, m = req.method, ip = clientIp(req);
    if (m === 'GET' && p === '/api/offers') return send(res, 200, offers());
    if (m === 'POST' && p === '/api/quote') {
      rateLimit('quote:' + ip, 60, 60e3);
      const b = await readJson(req, 2000);
      if (b.coupon) rateLimit('coupon:' + ip, 40, 10 * 60e3); // slows code guessing
      const prod = db.prepare('SELECT * FROM products WHERE id=? AND active=1 AND deleted=0').get(intIn(b.productId, 1, 1e9) ?? 0);
      const qty = intIn(b.qty, 1, 20);
      if (!prod || qty === null) throw new Fail(422, 'invalid_fields', { fields: ['productId'] });
      return send(res, 200, quote(prod, qty, toDigits(String(b.pin || '')), b.coupon));
    }
    if (m === 'GET' && p === '/api/reviews') {
      const id = intIn(url.searchParams.get('productId'), 1, 1e9) ?? 0;
      const list = db.prepare("SELECT name,rating,body,created FROM reviews WHERE product_id=? AND status='approved' ORDER BY created DESC LIMIT 50").all(id);
      return send(res, 200, { list, canReview: !!reviewableOrder(req, res, id) });
    }
    if (m === 'POST' && p === '/api/reviews') {
      rateLimit('review:' + ip, 5, 3600e3);
      const b = await readJson(req, 4000);
      const productId = intIn(b.productId, 1, 1e9) ?? 0, rating = intIn(b.rating, 1, 5);
      const name = clean(b.name, 40), body = clean(b.body, 600);
      const bad = [...(rating === null ? ['rating'] : []), ...(name.length < 2 ? ['name'] : []), ...(body.length < 3 ? ['body'] : [])];
      if (bad.length) throw new Fail(422, 'invalid_fields', { fields: bad });
      const order = reviewableOrder(req, res, productId);
      if (!order) throw new Fail(403, 'not_eligible');
      db.prepare('INSERT INTO reviews(product_id,order_id,name,rating,body,created) VALUES(?,?,?,?,?,?)').run(productId, order.id, name, rating, body, Date.now());
      return send(res, 201, { ok: true });
    }
    if (p === '/api/account' && m === 'GET') return send(res, 200, profile(customer(req)));
    if (p.startsWith('/api/account/') && m === 'POST') {
      const action = p.slice('/api/account/'.length), b = await readJson(req, 2000);
      if (action === 'register') {
        rateLimit('register:' + ip, 5, 3600e3);
        const num = mobile(b.mobile), name = clean(b.name, 80);
        const bad = [...(name.length < 2 ? ['name'] : []), ...(!/^[6-9]\d{9}$/.test(num) ? ['mobile'] : []), ...(!validPassword(b.password) ? ['password'] : []), ...(b.consent !== true ? ['consent'] : [])];
        if (bad.length) throw new Fail(422, 'invalid_fields', { fields: bad });
        const ph = hmac('phone:' + num);
        if (db.prepare('SELECT 1 FROM customers WHERE phone_hash=?').get(ph)) throw new Fail(409, 'exists');
        const r = db.prepare('INSERT INTO customers(phone_hash,pii,pw,created) VALUES(?,?,?,?)').run(ph, encrypt({ name, mobile: num }, 'cust:' + ph), core.hashPassword(b.password), Date.now());
        db.prepare('DELETE FROM deleted_accounts WHERE phone_hash=?').run(ph);
        startSession(req, res, Number(r.lastInsertRowid));
        return send(res, 201, { loggedIn: true, name, mobile: num });
      }
      if (action === 'login') {
        rateLimit('clogin:' + ip, 20, 15 * 60e3);
        const ph = hmac('phone:' + mobile(b.mobile)), now = Date.now();
        db.prepare('DELETE FROM cust_fails WHERE at<?').run(now - 15 * 60e3);
        if (db.prepare('SELECT COUNT(*) n FROM cust_fails WHERE k=?').get(ph).n >= 5) throw new Fail(429, 'rate_limited');
        const c = db.prepare('SELECT * FROM customers WHERE phone_hash=?').get(ph);
        if (!c || typeof b.password !== 'string' || !core.verifyPassword(b.password.slice(0, 128), c.pw)) { db.prepare('INSERT INTO cust_fails VALUES(?,?)').run(ph, now); throw new Fail(401, 'bad_login'); }
        db.prepare('DELETE FROM cust_fails WHERE k=?').run(ph);
        startSession(req, res, c.id);
        return send(res, 200, profile(c));
      }
      if (action === 'logout') { endSession(req, res); return send(res, 200, { loggedIn: false }); }
      const c = customer(req);
      if (!c) throw new Fail(401, 'login_customer');
      rateLimit('acct:' + ip, 10, 15 * 60e3);
      if (typeof b.current !== 'string' || !core.verifyPassword(b.current.slice(0, 128), c.pw)) throw new Fail(403, 'wrong_password');
      if (action === 'password') {
        if (!validPassword(b.next)) throw new Fail(422, 'weak_password');
        db.prepare('UPDATE customers SET pw=? WHERE id=?').run(core.hashPassword(b.next), c.id);
        db.prepare('DELETE FROM csessions WHERE customer_id=? AND token_hash!=?').run(c.id, sha(cookies(req).sd_u));
        return send(res, 200, { ok: true });
      }
      if (action === 'delete') {
        db.prepare('INSERT OR IGNORE INTO deleted_accounts VALUES(?)').run(c.phone_hash);
        db.prepare('UPDATE orders SET account_id=NULL WHERE account_id=?').run(c.id);
        db.prepare('DELETE FROM csessions WHERE customer_id=?').run(c.id);
        db.prepare('DELETE FROM customers WHERE id=?').run(c.id);
        endSession(req, res);
        return send(res, 200, { loggedIn: false });
      }
      throw new Fail(404, 'not_found');
    }
    return false;
  }

  /* ---------- dashboard ---------- */
  function dashboard() {
    const one = (sql, ...a) => db.prepare(sql).get(...a).n || 0;
    const startOfDay = Date.parse(today() + 'T00:00:00Z') - IST;
    const startOfMonth = Date.parse(today().slice(0, 7) + '-01T00:00:00Z') - IST;
    const since30 = Date.now() - 30 * 864e5, low = core.getSettings().lowStock;
    const stock = adminProducts().filter((p) => !p.deleted);
    const name = (p) => ({ name_bn: p.name_bn, name_en: p.name_en, stock: p.stock });
    return {
      orders: one('SELECT COUNT(*) n FROM orders'), today: one('SELECT COUNT(*) n FROM orders WHERE created>=?', startOfDay),
      byStatus: db.prepare('SELECT status, COUNT(*) n FROM orders GROUP BY status').all(),
      sales: one("SELECT SUM(total) n FROM orders WHERE status='delivered'"), monthSales: one("SELECT SUM(total) n FROM orders WHERE status='delivered' AND created>=?", startOfMonth),
      openValue: one("SELECT SUM(total) n FROM orders WHERE status NOT IN ('delivered','cancelled')"),
      newCustomers: one('SELECT COUNT(*) n FROM (SELECT phone_hash, MIN(created) first FROM orders WHERE phone_hash IS NOT NULL GROUP BY phone_hash) WHERE first>=?', since30),
      accounts: one('SELECT COUNT(*) n FROM customers'),
      units: stock.reduce((a, p) => a + (p.stock || 0), 0), untracked: stock.filter((p) => p.stock === null).length,
      out: stock.filter((p) => p.stock === 0).map(name), low: stock.filter((p) => p.stock > 0 && p.stock <= low).map(name),
      week: [6, 5, 4, 3, 2, 1, 0].map((i) => ({ day: startOfDay - i * 864e5, n: one('SELECT COUNT(*) n FROM orders WHERE created>=? AND created<?', startOfDay - i * 864e5, startOfDay - (i - 1) * 864e5) })),
    };
  }

  /* ---------- recovery: bring back only what is missing; never overwrite current data ---------- */
  const BACKUPS = path.join(core.DATA, 'backups');
  const listBackups = () => fs.readdirSync(BACKUPS).filter((n) => fs.existsSync(path.join(BACKUPS, n, 'shop.db'))).sort().reverse();
  function recover(name) {
    if (!listBackups().includes(name)) throw new Fail(404, 'not_found');
    core.backup(); // safety copy of the present state first (this may prune very old folders)
    const dir = path.join(BACKUPS, name);
    if (!fs.existsSync(path.join(dir, 'shop.db'))) throw new Fail(404, 'not_found');
    const result = {};
    db.prepare('ATTACH DATABASE ? AS old').run(path.join(dir, 'shop.db'));
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const table of ['products', 'orders', 'customers', 'coupons', 'zones', 'reviews']) {
          const have = db.prepare(`PRAGMA old.table_info(${table})`).all().map((c) => c.name);
          const cols = db.prepare(`PRAGMA main.table_info(${table})`).all().map((c) => c.name).filter((c) => have.includes(c));
          if (!cols.length) continue;
          const from = table === 'coupons' ? cols.map((c) => (c === 'active' ? '0' : c)) : cols; // recovered coupons start switched off
          const skip = table === 'customers' ? ' WHERE phone_hash NOT IN (SELECT phone_hash FROM main.deleted_accounts)' : '';
          result[table] = Number(db.prepare(`INSERT OR IGNORE INTO main.${table}(${cols}) SELECT ${from} FROM old.${table}${skip}`).run().changes);
        }
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    } finally { db.exec('DETACH DATABASE old'); }
    const images = path.join(dir, 'uploads');
    if (fs.existsSync(images)) fs.cpSync(images, core.UPLOADS_DIR, { recursive: true, force: false, errorOnExist: false });
    return result;
  }

  async function adminRoute(req, res, route) {
    const m = req.method;
    let mt;
    if (route === 'dashboard' && m === 'GET') return send(res, 200, dashboard());
    if ((mt = /^products\/(\d+)\/(stock|restore|purge)$/.exec(route)) && m === 'POST') {
      const id = Number(mt[1]), old = db.prepare('SELECT * FROM products WHERE id=?').get(id);
      if (!old) throw new Fail(404, 'not_found');
      const b = await readJson(req, 1000);
      if (mt[2] === 'stock') {
        const stock = b.stock === '' || b.stock === null ? null : intIn(b.stock, 0, 100000);
        if (stock === null && b.stock !== '' && b.stock !== null) throw new Fail(422, 'invalid_fields', { fields: ['stock'] });
        db.prepare('UPDATE products SET stock=? WHERE id=?').run(stock, id);
      } else if (mt[2] === 'restore') db.prepare('UPDATE products SET deleted=0 WHERE id=?').run(id);
      else {
        if (!old.deleted) throw new Fail(409, 'bad_request');
        core.backup(); // so that even "delete forever" can be recovered for a while
        db.prepare('DELETE FROM products WHERE id=?').run(id); removeUpload(old.image);
      }
      return send(res, 200, { ok: true });
    }
    if (route === 'coupons' && m === 'GET') return send(res, 200, db.prepare('SELECT * FROM coupons ORDER BY active DESC, code').all());
    if (route === 'coupons' && m === 'POST') {
      const b = await readJson(req, 3000);
      const code = clean(b.code, 20).toUpperCase(), type = b.type === 'flat' ? 'flat' : 'percent';
      const value = intIn(b.value, 1, type === 'percent' ? 90 : 100000);
      const nums = ['minOrder', 'maxDiscount', 'usageLimit'].map((k) => intIn(b[k] || 0, 0, 1000000));
      const expires = clean(b.expires, 10);
      const bad = [...(!/^[A-Z0-9]{3,20}$/.test(code) ? ['code'] : []), ...(value === null ? ['value'] : []), ...(nums.includes(null) ? ['minOrder'] : []), ...(expires && !/^\d{4}-\d\d-\d\d$/.test(expires) ? ['expires'] : [])];
      if (bad.length) throw new Fail(422, 'invalid_fields', { fields: bad });
      db.prepare(`INSERT INTO coupons(code,type,value,min_order,max_discount,expires,usage_limit,once,show,active,title_bn,title_en) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(code) DO UPDATE SET type=excluded.type,value=excluded.value,min_order=excluded.min_order,max_discount=excluded.max_discount,expires=excluded.expires,usage_limit=excluded.usage_limit,once=excluded.once,show=excluded.show,active=excluded.active,title_bn=excluded.title_bn,title_en=excluded.title_en`)
        .run(code, type, value, nums[0], nums[1], expires, nums[2], b.once ? 1 : 0, b.show ? 1 : 0, b.active ? 1 : 0, clean(b.title_bn, 120), clean(b.title_en, 120));
      return send(res, 200, { ok: true });
    }
    if ((mt = /^coupons\/([A-Z0-9]+)$/.exec(route)) && m === 'DELETE') { core.backup(); db.prepare('DELETE FROM coupons WHERE code=?').run(mt[1]); return send(res, 200, { ok: true }); }
    if (route === 'zones' && m === 'GET') return send(res, 200, db.prepare('SELECT * FROM zones ORDER BY prefix').all());
    if (route === 'zones' && m === 'POST') {
      const b = await readJson(req, 1000);
      const prefix = toDigits(clean(b.prefix, 6)), label = clean(b.label, 60), fee = intIn(b.fee, 0, 100000);
      const bad = [...(!/^[1-9]\d{0,5}$/.test(prefix) ? ['prefix'] : []), ...(label.length < 2 ? ['label'] : []), ...(fee === null || b.fee === '' ? ['fee'] : [])];
      if (bad.length) throw new Fail(422, 'invalid_fields', { fields: bad });
      db.prepare('INSERT INTO zones VALUES(?,?,?) ON CONFLICT(prefix) DO UPDATE SET label=excluded.label, fee=excluded.fee').run(prefix, label, fee);
      return send(res, 200, { ok: true });
    }
    if ((mt = /^zones\/(\d+)$/.exec(route)) && m === 'DELETE') { db.prepare('DELETE FROM zones WHERE prefix=?').run(mt[1]); return send(res, 200, { ok: true }); }
    if (route === 'reviews' && m === 'GET') {
      return send(res, 200, db.prepare("SELECT r.*, p.data FROM reviews r LEFT JOIN products p ON p.id=r.product_id ORDER BY r.status='pending' DESC, r.created DESC LIMIT 200").all()
        .map(({ data, ...r }) => ({ ...r, product: data ? JSON.parse(data) : null, flagged: CLAIM.test(r.body.normalize('NFC')) })));
    }
    if ((mt = /^reviews\/(\d+)$/.exec(route)) && m === 'PUT') {
      const b = await readJson(req, 500);
      if (!['approved', 'rejected'].includes(b.status)) throw new Fail(422, 'invalid_fields', { fields: ['status'] });
      db.prepare('UPDATE reviews SET status=? WHERE id=?').run(b.status, Number(mt[1]));
      return send(res, 200, { ok: true });
    }
    if (route === 'customer-reset' && m === 'POST') {
      rateLimit('creset:' + clientIp(req), 10, 3600e3);
      const b = await readJson(req, 500);
      const c = db.prepare('SELECT id FROM customers WHERE phone_hash=?').get(hmac('phone:' + mobile(b.mobile)));
      if (!c) throw new Fail(404, 'not_found');
      const temporary = token(5);
      db.prepare('UPDATE customers SET pw=? WHERE id=?').run(core.hashPassword(temporary), c.id);
      db.prepare('DELETE FROM csessions WHERE customer_id=?').run(c.id);
      db.exec('DELETE FROM cust_fails');
      return send(res, 200, { temporary });
    }
    if (route === 'backups' && m === 'GET') return send(res, 200, listBackups());
    if (route === 'recover' && m === 'POST') {
      rateLimit('recover:' + clientIp(req), 5, 15 * 60e3);
      const b = await readJson(req, 1000);
      if (!core.verifyPassword(toDigits(String(b.password || '')), core.getMeta('admin_hash'))) throw new Fail(403, 'wrong_password');
      return send(res, 200, recover(String(b.name || '')));
    }
    return false;
  }

  return { findClaim, publicProducts, adminProducts, takeStock, onStatusChange, quote, customer, publicRoute, adminRoute };
};
module.exports.CLAIM = CLAIM;
