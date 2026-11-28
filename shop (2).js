'use strict';
/* Customer features: smart search, offers, reviews, account, tracking, policy pages, WhatsApp. */
let offerList = [], me = { loggedIn: false };
const FORMS = {};

/* ---------- smart search: both languages, spelling variants and small typos ---------- */
const fold = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/ী/g, 'ি').replace(/ূ/g, 'ু').replace(/ণ/g, 'ন').replace(/[ষস]/g, 'শ').replace(/য(?!়)/g, 'জ').replace(/ৎ/g, 'ত').replace(/[ঁ়্]/g, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
function distance(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
function score(p, words) {
  const name = fold(`${p.name_bn} ${p.name_en}`), rest = fold(`${p.uses_bn} ${p.uses_en} ${p.ingredients_bn} ${p.ingredients_en}`);
  let total = 0;
  for (const w of words) {
    const parts = name.split(' ');
    if (parts.some((x) => x.startsWith(w))) total += 10;
    else if (name.includes(w)) total += 7;
    else if (rest.includes(w)) total += 3;
    else if (w.length > 3 && parts.some((x) => distance(w, x.slice(0, w.length + 1)) <= (w.length > 6 ? 2 : 1))) total += 2;
    else return 0;
  }
  return total;
}
function searchProducts(q) {
  const words = fold(q).split(' ').filter(Boolean);
  if (!words.length) return products;
  return products.map((p) => [score(p, words), p]).filter((x) => x[0]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);
}
function suggest(q) {
  const box = $('#suggest'), found = q.trim() && searchOpen ? searchProducts(q).slice(0, 5) : [];
  box.hidden = !found.length;
  box.style.top = $('#header').offsetHeight + 'px';
  box.innerHTML = found.map((p) => `<a href="/product/${p.id}" data-pick><img src="${esc(p.image || '/img/logo.svg')}" alt=""><span>${esc(pick(p, 'name'))}</span><b>${money(p.price)}</b></a>`).join('');
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-pick]')) { searchOpen = false; query = ''; setTimeout(() => { shell(); suggest(''); }); } }, true);

/* ---------- product extras ---------- */
const stars = (p) => (p.reviews ? `<div class="stars" aria-label="${p.rating}/5">${'★'.repeat(Math.round(p.rating))}${'☆'.repeat(5 - Math.round(p.rating))} <small>${num(p.rating)} (${num(p.reviews)})</small></div>` : '');
const stockNote = (p) => (p.expired ? `<div class="warn">${t('expired')}</div>` : !p.available ? `<div class="warn">${t('outOfStock')}</div>` : p.left ? `<div class="warn">${t('onlyLeft')}: ${num(p.left)}</div>` : '');
const orderButton = (p, cls) => (p.available ? `<a class="${cls}" href="#/order/${p.id}">🛒 ${t('orderNow')}</a>` : `<span class="${cls} off" aria-disabled="true">${t(p.expired ? 'expired' : 'outOfStock')}</span>`);
const waLink = (text) => (settings.whatsapp ? `https://wa.me/91${settings.whatsapp}?text=${encodeURIComponent(text || t('waHello'))}` : '');
const askButton = (p) => (settings.whatsapp ? `<a class="btn wa wide" target="_blank" rel="noopener" href="${waLink(`${t('waHello')}: ${pick(p, 'name')}`)}">💬 ${t('askWa')}</a>` : '');
function healthInfo(p) {
  const rows = [['licenceNo', p.licenceNo], ['batch', p.batch], ['expiry', p.expiry && new Date(p.expiry + '-01').toLocaleDateString(lang === 'bn' ? 'bn-IN' : 'en-IN', { month: 'long', year: 'numeric' })]];
  return `<section class="panel"><h3>${t('healthTitle')}</h3><dl>${rows.map(([k, v]) => `<dt>${t(k)}</dt><dd>${v ? esc(v) : `<span class="muted">${t('notGiven')}</span>`}</dd>`).join('')}</dl><p class="warn">⚕️ ${t('consult')}</p></section>`;
}
async function loadReviews() {
  const box = $('#reviews'); if (!box) return;
  const id = Number(box.dataset.id);
  const r = await api('/api/reviews?productId=' + id);
  box.innerHTML = `<section class="panel"><h3>${t('reviews')}</h3>${r.list.length ? r.list.map((x) => `<div class="review"><div class="stars">${'★'.repeat(x.rating)}${'☆'.repeat(5 - x.rating)}</div><b>${esc(x.name)}</b> <small class="muted">✔ ${t('verified')}</small><p>${esc(x.body)}</p></div>`).join('') : `<p class="muted">${t('noReviews')}</p>`}
    ${r.canReview ? `<form class="form" id="reviewForm"><h4 class="full">${t('writeReview')}</h4><input type="hidden" name="productId" value="${id}">
      <label>${t('rating')}<select name="rating">${[5, 4, 3, 2, 1].map((n) => `<option value="${n}">${'★'.repeat(n)}</option>`).join('')}</select></label>
      <label>${t('yourName')}<input name="name" required maxlength="40"></label><label class="full">${t('reviewText')}<textarea name="body" required maxlength="600" rows="3"></textarea></label><button class="btn full">${t('sendReview')}</button></form>` : `<p class="muted">${t('reviewRule')}</p>`}</section>`;
}
FORMS.reviewForm = async (f, body) => { await api('/api/reviews', 'POST', body); f.innerHTML = `<p class="note full">${t('reviewPending')}</p>`; };

/* ---------- home extras ---------- */
const quickLinks = () => `<div class="quick"><a href="#/track">📦 ${t('quickTrack')}</a><a href="#/account">👤 ${t('account')}</a></div>`;
function offers() {
  if (!offerList.length) return '';
  return `<h2 class="title">${t('offersTitle')}</h2><div class="offers">${offerList.map((o) => `<div class="offer"><b>${o.type === 'percent' ? num(o.value) + '%' : money(o.value)} ${t('off')}</b><p>${esc(pick(o, 'title'))}</p><button class="btn gold sm" data-act="usecode" data-v="${esc(o.code)}">${t('useCode')}: ${esc(o.code)}</button>${o.minOrder ? `<small>${t('minOrder')} ${money(o.minOrder)}</small>` : ''}</div>`).join('')}</div>`;
}

/* ---------- pages ---------- */
const input = (k, attrs = '', label = k) => `<label class="full">${t(label)}<input name="${k}" ${attrs}></label>`;
function trackPage() {
  return `<h1 class="title">📦 ${t('track')}</h1><form class="panel form narrow" id="trackForm">${input('orderId', 'required maxlength="30" autocapitalize="characters" placeholder="SD-000000-XXXXXXXX"')}${input('mobile', 'required inputmode="tel" maxlength="14"')}<p class="full muted">🔒 ${t('trackHelp')}</p><button class="btn full">${t('trackBtn')}</button><div class="full" id="trackOut"></div></form>`;
}
function accountPage() {
  if (!me.loggedIn) {
    return `<h1 class="title">👤 ${t('account')}</h1><form class="panel form narrow" id="custLogin"><h3 class="full">${t('login')}</h3>${input('mobile', 'required inputmode="tel" maxlength="14" autocomplete="tel"')}${input('password', 'type="password" required maxlength="128" autocomplete="current-password"', 'customerPw')}<button class="btn full">${t('login')}</button></form>
    <form class="panel form narrow" id="custRegister"><h3 class="full">${t('register')}</h3>${input('name', 'required maxlength="80" autocomplete="name"')}${input('mobile', 'required inputmode="tel" maxlength="14"')}${input('password', 'type="password" required minlength="8" maxlength="128" autocomplete="new-password"', 'customerPw')}
    <label class="full check"><input type="checkbox" name="consent"> <span>${t('consent')}</span></label><p class="full muted">${t('acctNote')}</p><button class="btn gold full">${t('register')}</button></form>`;
  }
  return `<h1 class="title">👤 ${t('welcome')}, ${esc(me.name)}</h1><p class="center">${esc(me.mobile)} · <button class="btn ghost sm" data-act="custlogout">${t('logout')}</button></p>
    <h2 class="title">${t('history')}</h2><div id="mine">…</div>
    <details class="panel narrow"><summary>⚙️ ${t('changeMyPw')} / ${t('deleteAccount')} ▾</summary>
    <form class="form" id="custPassword">${input('current', 'type="password" required', 'curPw')}${input('next', 'type="password" required minlength="8"', 'newPw')}<button class="btn full">${t('changeMyPw')}</button></form><hr>
    <form class="form" id="custDelete">${input('current', 'type="password" required', 'curPw')}<button class="btn danger full">${t('deleteAccount')}</button></form></details>`;
}
async function signedIn(profile) { me = profile; render(); }
FORMS.custLogin = async (f, body) => signedIn(await api('/api/account/login', 'POST', body));
FORMS.custRegister = async (f, body) => signedIn(await api('/api/account/register', 'POST', { ...body, consent: f.consent.checked }));
FORMS.custPassword = async (f, body) => { await api('/api/account/password', 'POST', body); f.reset(); toast(t('saved')); };
FORMS.custDelete = async (f, body) => signedIn(await api('/api/account/delete', 'POST', body));
const policy = (text) => `<section class="panel narrow">${text.split('\n').filter(Boolean).map((l) => `<p>• ${esc(l)}</p>`).join('')}</section>`;
function grievance() {
  return `<section class="panel narrow"><h3>${t('grievanceTitle')}</h3><p>${esc(settings.grievanceName) || t('notGiven')}<br>${esc(settings.grievanceContact)}</p><p class="muted">${t('grievanceTime')}</p></section>`;
}
const returnsPage = () => `<h1 class="title">${t('returns')}</h1>${policy(pick(settings, 'returnPolicy'))}${grievance()}<section class="panel narrow"><h3>${t('support')}</h3><p>${phone(settings.supportPhone)}</p></section>`;
function aboutPage() {
  const rows = ['businessName', 'ownerName', 'shopAddress', 'drugLicence', 'gstin', 'email'];
  return `<h1 class="title">${t('about')}</h1><section class="panel narrow"><dl>${rows.map((k) => `<dt>${t(k)}</dt><dd>${settings[k] ? esc(settings[k]) : `<span class="muted">${t('notGiven')}</span>`}</dd>`).join('')}</dl><p>${t('support')}: ${phone(settings.supportPhone)}</p></section>${grievance()}<p class="muted center">${t('disclaimer')}</p>`;
}
function prefill() {
  if (me.loggedIn) { draft.name ||= me.name; draft.mobile ||= me.mobile; }
  if (draft.coupon === undefined) draft.coupon = pickedCode;
}
let pickedCode = '';
function afterRender(route) {
  const wa = $('#wa'); wa.hidden = !settings.whatsapp; if (settings.whatsapp) wa.href = waLink();
  document.title = route === 'product' ? `${$('.detail h1')?.textContent || ''} | ${t('brand')}` : `${t('brand')} | SALIMIYA DAWAKHANA`;
  if (route === 'product') loadReviews().catch(() => {});
  if (route === 'account' && me.loggedIn) { clearInterval(poll); poll = setInterval(refreshMine, 10000); refreshMine(); }
}
const SHOP_ACTIONS = {
  usecode: (el) => { pickedCode = el.dataset.v; draft.coupon = pickedCode; toast(`${t('coupon')}: ${pickedCode}`); $('#products').scrollIntoView({ behavior: 'smooth' }); },
  applycoupon: () => { saveDraft(); totals(true); },
  custlogout: async () => { await api('/api/account/logout', 'POST'); pickedCode = ''; draft = {}; await signedIn({ loggedIn: false }); toast(t('loggedOut')); },
};
