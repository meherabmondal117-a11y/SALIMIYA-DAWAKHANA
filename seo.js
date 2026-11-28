'use strict';
// Server-rendered titles, descriptions, structured data and plain content so search engines can read the shop.
const fs = require('node:fs');
const path = require('node:path');
const { ROOT, db, getSettings } = require('./core');

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const json = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
const NAME = 'সেলিমিয়া দাওয়াখানা | SALIMIYA DAWAKHANA';
const products = () => db.prepare('SELECT * FROM products WHERE active=1 AND deleted=0 ORDER BY created DESC').all()
  .map((r) => ({ id: r.id, price: r.price, image: r.image, stock: r.stock, ...JSON.parse(r.data) }));
const label = (p) => [p.name_bn, p.name_en].filter(Boolean).join(' | ');
const para = (t) => String(t || '').split('\n').filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('');
const PAGES = { '/privacy': 'প্রাইভেসি পলিসি | Privacy Policy', '/terms': 'শর্তাবলি | Terms', '/returns': 'রিটার্ন ও রিফান্ড নীতি | Returns and Refunds', '/about': 'ব্যবসা ও লাইসেন্স তথ্য | Business and licence', '/track': 'অর্ডার ট্র্যাকিং | Track your order' };

function html({ origin, url, title, description, image, ld, content, status = 200, noindex }) {
  const head = `<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(origin + url)}">
<meta property="og:type" content="website"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(origin + url)}"><meta property="og:image" content="${esc(origin + (image || '/img/icon-512.png'))}"><meta property="og:locale" content="bn_IN">
${noindex ? '<meta name="robots" content="noindex">' : ''}${ld ? json(ld) : ''}`;
  const body = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace(/<meta name="description"[^>]*>\n?/, '')
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>\n${head}`)
    .replace('<main id="app" tabindex="-1"></main>', () => `<main id="app" tabindex="-1">${content}</main>`);
  return { status, type: 'text/html; charset=utf-8', body };
}

function render(url, origin) {
  if (url === '/robots.txt') return { status: 200, type: 'text/plain; charset=utf-8', body: `User-agent: *\nAllow: /\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n` };
  if (url === '/sitemap.xml') {
    const urls = ['/', ...products().map((p) => `/product/${p.id}`), ...Object.keys(PAGES).filter((u) => u !== '/track')];
    return { status: 200, type: 'application/xml; charset=utf-8', body: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${esc(origin + u)}</loc></url>`).join('')}</urlset>` };
  }
  const s = getSettings();
  if (url === '/' || url === '/index.html') {
    const list = products();
    return html({
      origin, url: '/', title: `${NAME} — আয়ুর্বেদিক পণ্য অনলাইনে`, description: 'সেলিমিয়া দাওয়াখানা থেকে আয়ুর্বেদিক পণ্য অর্ডার করুন, বাড়িতে ডেলিভারি নিন। Order Ayurvedic products online from SALIMIYA DAWAKHANA.',
      ld: { '@context': 'https://schema.org', '@type': 'Store', name: 'SALIMIYA DAWAKHANA', alternateName: 'সেলিমিয়া দাওয়াখানা', url: origin + '/', image: origin + '/img/icon-512.png', ...(s.supportPhone ? { telephone: s.supportPhone } : {}), ...(s.shopAddress ? { address: s.shopAddress } : {}) },
      content: `<h1>${NAME}</h1><ul>${list.map((p) => `<li><a href="/product/${p.id}">${esc(label(p))}</a> — ₹${p.price}</li>`).join('')}</ul>`,
    });
  }
  const m = /^\/product\/(\d{1,9})$/.exec(url);
  if (m) {
    const p = products().find((x) => x.id === Number(m[1]));
    if (!p) return html({ origin, url, title: NAME, description: NAME, content: '<h1>পণ্যটি পাওয়া যায়নি</h1>', status: 404, noindex: true });
    const r = db.prepare("SELECT AVG(rating) avg, COUNT(*) n FROM reviews WHERE product_id=? AND status='approved'").get(p.id);
    const description = (p.uses_bn || p.uses_en || p.description_bn || p.description_en || label(p)).slice(0, 160);
    return html({
      origin, url, title: `${label(p)} — ₹${p.price} | সেলিমিয়া দাওয়াখানা`, description, image: p.image,
      ld: { '@context': 'https://schema.org', '@type': 'Product', name: p.name_en || p.name_bn, alternateName: p.name_bn, description, image: origin + (p.image || '/img/icon-512.png'),
        offers: { '@type': 'Offer', price: p.price, priceCurrency: 'INR', url: origin + url, availability: `https://schema.org/${p.stock === 0 ? 'OutOfStock' : 'InStock'}` },
        ...(r.n ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: Number(r.avg.toFixed(1)), reviewCount: r.n } } : {}) },
      content: `<h1>${esc(label(p))}</h1><p>₹${p.price}</p>${para(p.uses_bn)}${para(p.description_bn)}${para(p.description_en)}${para(p.ingredients_bn)}${para(p.warnings_bn)}`,
    });
  }
  if (PAGES[url]) {
    const content = url === '/returns' ? para(s.returnPolicy_bn) + para(s.returnPolicy_en) : '';
    return html({ origin, url, title: `${PAGES[url]} — সেলিমিয়া দাওয়াখানা`, description: PAGES[url], content: `<h1>${esc(PAGES[url])}</h1>${content}`, noindex: url === '/track' });
  }
  return null;
}
module.exports = { render };
