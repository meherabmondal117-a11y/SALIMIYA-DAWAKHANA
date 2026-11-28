'use strict';
const $ = (s, r = document) => r.querySelector(s);
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
let lang = store.get('sd_lang') === 'en' ? 'en' : 'bn';
let theme = store.get('sd_theme') || 'light';
let products = [], settings = {}, csrf = '', query = '', searchOpen = false;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const t = (k) => (T[k] ? T[k][lang === 'bn' ? 0 : 1] : k);
const pick = (o, k) => o[`${k}_${lang}`] || o[`${k}_${lang === 'bn' ? 'en' : 'bn'}`] || '';
const num = (n) => Number(n).toLocaleString(lang === 'bn' ? 'bn-IN' : 'en-IN');
const money = (n) => '₹' + num(n);
const date = (ms) => new Date(ms).toLocaleString(lang === 'bn' ? 'bn-IN' : 'en-IN', { dateStyle: 'medium', timeStyle: 'short' });
const list = (text) => `<ul class="ticks">${text.split('\n').filter(Boolean).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;

async function api(url, method = 'GET', body) {
  const headers = {};
  if (method !== 'GET') { headers['X-SD-Request'] = '1'; headers['Content-Type'] = 'application/json'; if (csrf) headers['X-CSRF-Token'] = csrf; }
  const r = await fetch(url, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}), credentials: 'same-origin' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'generic'), data, { status: r.status });
  return data;
}
function toast(msg) { const el = $('#toast'); el.textContent = msg; el.classList.add('show'); clearTimeout(el._t); el._t = setTimeout(() => el.classList.remove('show'), 3200); }
const errorText = (e) => (T['e_' + e.message] ? t('e_' + e.message) : t('e_generic'));

const phone = (p) => (p ? `<a class="tel" href="tel:${esc(p)}">📞 ${esc(p)}</a>` : `<span class="muted">${t('notSet')}</span>`);

/* ---------- shell ---------- */
function shell() {
  document.documentElement.lang = lang;
  document.documentElement.dataset.theme = theme;
  $('#header').innerHTML = `<div class="bar">
    <a class="logo" href="#/"><img src="/img/logo.svg" alt="" width="42" height="42"><span><b>${t('brand')}</b><small>${lang === 'bn' ? 'SALIMIYA DAWAKHANA' : 'সেলিমিয়া দাওয়াখানা'}</small></span></a>
    <div class="icons">
      <button data-act="search" aria-label="${t('search')}">🔍</button>
      <button data-act="lang" aria-label="${t('language')}" class="langbtn">${lang === 'bn' ? 'EN' : 'বাং'}</button>
      <button data-act="drawer" aria-label="${t('settings')}">⚙️</button>
    </div></div>
    <div class="searchbar" ${searchOpen ? '' : 'hidden'}><input id="q" type="search" placeholder="${t('searchHint')}" aria-label="${t('search')}" value="${esc(query)}"></div>`;
  $('#fab').setAttribute('aria-label', t('settings'));
  const route = location.hash.split('/')[1] || '';
  const ordersOn = route === 'orders' || route === 'order';
  const homeOn = route === '' || route === 'product';
  $('#bottom').innerHTML = `<a href="#/" class="${homeOn ? 'on' : ''}"><span>🏠</span>${t('home')}</a><a href="#/orders" class="${ordersOn ? 'on' : ''}"><span>🛒</span>${t('orders')}</a>`;
  $('#drawer').innerHTML = `<div class="dhead"><b>${t('settings')}</b><button data-act="close" aria-label="${t('close')}">✕</button></div>
    <p class="muted">${t('language')}</p><div class="seg"><button data-act="bn" class="${lang === 'bn' ? 'on' : ''}">বাংলা</button><button data-act="en" class="${lang === 'en' ? 'on' : ''}">English</button></div>
    <button class="row" data-act="theme">${theme === 'light' ? '🌙 ' + t('dark') : '☀️ ' + t('light')}</button>
    <a class="row" href="#/admin">🔑 ${t('adminLogin')}</a><a class="row" href="#/admin">🔐 ${t('locker')}</a>
    <div class="row static">🏍️ ${t('deliveryContact')}<br>${phone(settings.deliveryPhone)}</div>
    <div class="row static">🩺 ${t('doctorContact')} ${esc(settings.doctorName)}<br>${phone(settings.doctorPhone)}</div>
    <div class="row static">🎧 ${t('support')}<br>${phone(settings.supportPhone)}</div>
    <a class="row" href="#/privacy">🛡️ ${t('privacy')}</a><a class="row" href="#/terms">📜 ${t('terms')}</a>
    <button class="row" data-act="logout">🚪 ${t('logout')}</button>`;
  $('#footer').innerHTML = `<div class="foot">
    <section><img src="/img/logo.svg" alt="" width="54" height="54"><h3>${t('brand')}</h3><p>${t('tagline')}</p></section>
    <section><h4>${t('contactUs')}</h4><p>${t('support')}: ${phone(settings.supportPhone)}</p><p>${t('doctorContact')}: ${phone(settings.doctorPhone)}</p>${settings.email ? `<p><a href="mailto:${esc(settings.email)}">✉️ ${esc(settings.email)}</a></p>` : ''}${settings.shopAddress ? `<p>📍 ${esc(settings.shopAddress)}</p>` : ''}</section>
    <section><h4>${t('deliveryInfo')}</h4><p class="pre">${esc(pick(settings, 'deliveryInfo'))}</p><p>${t('deliveryContact')}: ${phone(settings.deliveryPhone)}</p></section>
    <section><p><a href="#/privacy">${t('privacy')}</a></p><p><a href="#/terms">${t('terms')}</a></p><p class="muted">${t('disclaimer')}</p></section>
    </div><p class="copy">© ${new Date().getFullYear()} ${t('brand')}</p>`;
}

/* Original illustration of a delivery rider; animated with CSS. */
const RIDER = `<svg class="rider" viewBox="0 0 320 220" role="img" aria-label="delivery rider">
<g class="speed" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".7"><path d="M8 80h42"/><path d="M20 108h30"/><path d="M4 136h36"/></g>
<g class="bob">
 <rect x="58" y="62" width="66" height="58" rx="10" fill="#d4af37"/><rect x="58" y="76" width="66" height="7" fill="#a8861f"/><path d="M91 90c12 0 18 8 18 16-12 2-20-4-18-16Zm0 0c-12 0-18 8-18 16 12 2 20-4 18-16Z" fill="#14532d"/>
 <path d="M140 134l52-6 6 40" fill="none" stroke="#23415c" stroke-width="19" stroke-linecap="round" stroke-linejoin="round"/>
 <path d="M144 132l16-55q18-8 30 6l-14 52Z" fill="#2f9e5b"/>
 <path d="M172 88l24 28 36-6" fill="none" stroke="#258049" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>
 <circle cx="183" cy="55" r="19" fill="#e0a878"/><path d="M162 56a22 22 0 0 1 44-6l-20 2-6 14q-15 0-18-10Z" fill="#fff"/><path d="M188 50h20l-2 9h-16Z" fill="#14532d"/><circle cx="196" cy="58" r="2.2" fill="#3b2415"/><path d="M190 67q6 3 11-1" fill="none" stroke="#8a4b2d" stroke-width="2"/>
 <path d="M70 150q6-30 44-28h62l18 38h20l18-52 20 4-4 24q22 8 28 30h-30l-14 12H118q-8-26-48-28Z" fill="#f7f7f2"/>
 <path d="M112 134h58l12 26h-62Z" fill="#14532d"/><path d="M232 108l-6-18h18" fill="none" stroke="#333" stroke-width="7" stroke-linecap="round"/><circle cx="252" cy="116" r="7" fill="#ffe27a"/><path d="M236 112l30 66" stroke="#555" stroke-width="7"/>
</g>
<g class="wheel w1"><circle cx="92" cy="178" r="30" fill="#222"/><circle cx="92" cy="178" r="17" fill="#cfd5d1"/><path d="M92 161v34M75 178h34M80 166l24 24M104 166l-24 24" stroke="#555" stroke-width="3"/></g>
<g class="wheel w2"><circle cx="264" cy="178" r="30" fill="#222"/><circle cx="264" cy="178" r="17" fill="#cfd5d1"/><path d="M264 161v34M247 178h34M252 166l24 24M276 166l-24 24" stroke="#555" stroke-width="3"/></g>
</svg>`;

/* ---------- pages ---------- */
const sampleTag = (p) => (p.sample ? `<em class="tag">${t('sample')}</em>` : '');
function card(p, i) {
  return `<article class="card" data-i="${i % 6}">
    <a class="pic" href="#/product/${p.id}"><img src="${esc(p.image || '/img/logo.svg')}" alt="${esc(pick(p, 'name'))}" loading="lazy">${sampleTag(p)}</a>
    <div class="body"><h3><a href="#/product/${p.id}">${esc(pick(p, 'name'))}</a></h3><div class="price">${money(p.price)}</div>
    ${pick(p, 'description') ? `<p class="desc">${esc(pick(p, 'description'))}</p>` : ''}
    ${pick(p, 'uses') ? `<p><b>${t('uses')}:</b> ${esc(pick(p, 'uses'))}</p>` : ''}
    ${pick(p, 'benefits') ? `<p class="clamp"><b>${t('benefits')}:</b> ${esc(pick(p, 'benefits').split('\n').join(' • '))}</p>` : ''}
    ${pick(p, 'usage') ? `<p class="clamp"><b>${t('usage')}:</b> ${esc(pick(p, 'usage').split('\n').join(' • '))}</p>` : ''}
    ${pick(p, 'warnings') ? `<p class="warn clamp">⚠️ ${esc(pick(p, 'warnings').split('\n').join(' • '))}</p>` : ''}
    <div class="actions"><a class="btn ghost" href="#/product/${p.id}">${t('details')}</a><a class="btn" href="#/order/${p.id}">${t('orderNow')}</a></div></div></article>`;
}
function grid() {
  const q = query.trim().toLowerCase();
  const found = products.filter((p) => !q || [p.name_bn, p.name_en, p.uses_bn, p.uses_en].join(' ').toLowerCase().includes(q));
  return found.length ? found.map(card).join('') : `<p class="empty">${t('noProducts')}</p>`;
}
function home() {
  return `<section class="hero">
    <div class="htext"><h1>${t('heroTitle')}</h1><p class="pre">${esc(pick(settings, 'deliveryInfo'))}</p><button class="btn gold" data-act="toproducts">${t('shopNow')}</button></div>
    <div class="scene">${RIDER}<div class="road"></div></div>
    <div class="contact glass"><span>🏍️ ${t('deliveryContact')}:</span> ${phone(settings.deliveryPhone)}</div></section>
    <ul class="chips"><li>💵 ${t('b1')}</li><li>🔒 ${t('b2')}</li><li>🏠 ${t('b3')}</li></ul>
    <h2 class="title" id="products">${t('ourProducts')}</h2><div class="grid" id="grid">${grid()}</div>`;
}
function productPage(id) {
  const p = products.find((x) => x.id === Number(id));
  if (!p) return `<p class="empty">${t('noProducts')}</p>`;
  const block = (k, asList) => (pick(p, k) ? `<section class="panel"><h3>${t(k)}</h3>${asList ? list(pick(p, k)) : `<p class="pre">${esc(pick(p, k))}</p>`}</section>` : '');
  return `<a class="back" href="#/">← ${t('back')}</a><div class="detail">
    <div class="big"><img src="${esc(p.image || '/img/logo.svg')}" alt="${esc(pick(p, 'name'))}">${sampleTag(p)}</div>
    <div><h1>${esc(pick(p, 'name'))}</h1><div class="price xl">${money(p.price)}</div><p>${esc(pick(p, 'uses'))}</p>
    <a class="btn wide" href="#/order/${p.id}">🛒 ${t('orderNow')}</a>
    ${block('description')}${block('benefits', 1)}${block('ingredients')}${block('manufacturer')}${block('usage', 1)}${block('claims', 1)}${block('warnings', 1)}
    <p class="muted">${t('disclaimer')}</p></div></div>`;
}

const badge = (s) => `<span class="badge s-${esc(s)}">${t('st_' + s)}</span>`;
const orderCard = (o) => `<div class="panel order"><div class="between"><b class="mono">${esc(o.id)}</b>${badge(o.status)}</div>
  <p>${esc(lang === 'bn' ? o.product_bn : o.product_en)} × ${num(o.qty)} — <b>${money(o.total)}</b></p>
  <p class="muted">${date(o.created)}${o.name ? ` · ${esc(o.name)} · ${esc(o.mobile)} · ${esc(o.pin)}` : ''}</p></div>`;
const field = (k, attrs = '', wide) => `<label class="${wide ? 'full' : ''}">${t(k)}<input name="${k}" ${attrs}></label>`;

function ordersPage() {
  setTimeout(async () => {
    const box = $('#mine'); if (!box) return;
    try { const rows = await api('/api/my-orders'); box.innerHTML = rows.length ? rows.map(orderCard).join('') : `<p class="empty">${t('noOrders')}</p>`; } catch (e) { box.textContent = errorText(e); }
  });
  return `<a class="btn big-cta" href="#/order">➕ ${t('newOrder')}</a>
    <h2 class="title">${t('myOrders')}</h2><div id="mine">…</div>
    <form class="panel form" id="trackForm"><h3 class="full">${t('track')}</h3>${field('orderId', 'required maxlength="30" autocapitalize="characters"')}${field('mobile', 'required inputmode="tel" maxlength="14"')}<button class="btn full">${t('trackBtn')}</button><div class="full" id="trackOut"></div></form>`;
}

const STATES = ['West Bengal', 'Assam', 'Tripura', 'Bihar', 'Jharkhand', 'Odisha', 'Andhra Pradesh', 'Arunachal Pradesh', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Karnataka', 'Kerala', 'Ladakh', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Uttar Pradesh', 'Uttarakhand', 'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Lakshadweep', 'Puducherry'];
const STATE_BN = { 'West Bengal': 'পশ্চিমবঙ্গ', Assam: 'আসাম', Tripura: 'ত্রিপুরা', Bihar: 'বিহার', Jharkhand: 'ঝাড়খণ্ড', Odisha: 'ওড়িশা' };
let draft = {}, requestId = '';
const newRequestId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

function orderPage(pid) {
  if (pid) draft.productId = pid;
  requestId ||= newRequestId();
  setTimeout(() => { restoreDraft(); totals(); });
  const steps = [1, 2, 3].map((n) => `<li data-step="${n}" class="${n === 1 ? 'on' : ''}"><b>${num(n)}</b>${t('step' + n)}</li>`).join('');
  return `<a class="back" href="#/orders">← ${t('back')}</a><ol class="steps">${steps}</ol>
  <form id="orderForm" novalidate>
    <fieldset class="panel form" data-pane="1">
      ${field('name', 'required maxlength="80" autocomplete="name"', 1)}
      ${field('mobile', 'required inputmode="tel" maxlength="14" autocomplete="tel"')}${field('altPhone', 'inputmode="tel" maxlength="14"')}
      ${field('village', 'required maxlength="100"')}
      <label class="full">${t('address')}<textarea name="address" required maxlength="300" rows="3" autocomplete="street-address"></textarea></label>
      ${field('postOffice', 'required maxlength="80"')}${field('policeStation', 'required maxlength="80"')}${field('district', 'required maxlength="80"')}
      <label>${t('state')}<select name="state">${STATES.map((s) => `<option value="${s}">${lang === 'bn' ? STATE_BN[s] || s : s}</option>`).join('')}</select></label>
      ${field('pin', 'required inputmode="numeric" maxlength="6" autocomplete="postal-code"')}
      <button type="button" class="btn full" data-act="step2">${t('next')} →</button>
    </fieldset>
    <fieldset class="panel form" data-pane="2" hidden>
      <label class="full">${t('productId')}<select name="productId" required><option value="">— ${t('choose')} —</option>${products.map((p) => `<option value="${p.id}">${esc(pick(p, 'name'))} — ${money(p.price)}</option>`).join('')}</select></label>
      <label class="full">${t('qty')}<span class="qty"><button type="button" data-act="minus" aria-label="−">−</button><input name="qty" type="number" min="1" max="20" value="1"><button type="button" data-act="plus" aria-label="+">+</button></span></label>
      <button type="button" class="btn ghost" data-act="step1">← ${t('back')}</button><button type="button" class="btn" data-act="step3">${t('next')} →</button>
    </fieldset>
    <fieldset class="panel form" data-pane="3" hidden>
      <div class="full" id="review"></div><p class="full note">💵 ${t('payment')}</p>
      <label class="full check"><input type="checkbox" name="consent"> <span>${t('consent')} — <a href="#/privacy">${t('privacy')}</a></span></label>
      <button type="button" class="btn ghost" data-act="step2">← ${t('back')}</button><button class="btn gold" id="confirm">✔ ${t('confirm')}</button>
    </fieldset>
    <div class="summary glass" id="totals"></div>
  </form>`;
}
function saveDraft() { const f = $('#orderForm'); if (f) { draft = Object.fromEntries(new FormData(f)); draft.consent = f.consent.checked; } }
function restoreDraft() {
  const f = $('#orderForm'); if (!f) return;
  for (const [k, v] of Object.entries(draft)) if (f.elements[k]) { if (k === 'consent') f.elements[k].checked = v; else f.elements[k].value = v; }
  if (!f.state.value) f.state.value = STATES[0];
}
function amounts() {
  const f = $('#orderForm'); const p = products.find((x) => x.id === Number(f.productId.value));
  const qty = Math.min(20, Math.max(1, parseInt(f.qty.value, 10) || 1));
  const sub = p ? p.price * qty : 0;
  const fee = !p || (settings.freeAbove > 0 && sub >= settings.freeAbove) ? 0 : settings.deliveryFee;
  return { p, qty, sub, fee, total: sub + fee };
}
function totals() {
  if (!$('#orderForm')) return;
  const a = amounts();
  $('#totals').innerHTML = `<div class="between"><span>${t('subtotal')}</span><span>${money(a.sub)}</span></div><div class="between"><span>${t('fee')}</span><span>${a.fee ? money(a.fee) : t('free')}</span></div><div class="between grand"><b>${t('total')}</b><b>${money(a.total)}</b></div>`;
}
function mark(fields) {
  const f = $('#orderForm') || $('#app');
  f.querySelectorAll('.bad').forEach((e) => e.classList.remove('bad'));
  fields.forEach((n) => f.querySelector(`[name="${n}"]`)?.classList.add('bad'));
}
const bnDigits = (v) => v.replace(/[০-৯]/g, (d) => '০১২৩৪৫৬৭৮৯'.indexOf(d));
function checkAddress() {
  const f = $('#orderForm'), v = (n) => f.elements[n].value.trim(), bad = [];
  for (const n of ['name', 'village', 'postOffice', 'policeStation', 'district']) if (v(n).length < 2) bad.push(n);
  if (v('address').length < 5) bad.push('address');
  if (!/^[6-9]\d{9}$/.test(bnDigits(v('mobile')).replace(/[\s-]/g, '').replace(/^(\+91|91(?=\d{10}$)|0(?=\d{10}$))/, ''))) bad.push('mobile');
  if (v('altPhone') && !/^\+?\d{8,13}$/.test(bnDigits(v('altPhone')).replace(/[\s-]/g, ''))) bad.push('altPhone');
  if (!/^[1-9]\d{5}$/.test(bnDigits(v('pin')))) bad.push('pin');
  return bad;
}
function showStep(n) {
  if (n > 1) { const bad = checkAddress(); if (bad.length) { mark(bad); toast(t('e_invalid_fields')); return showStep(1); } }
  if (n > 2 && !amounts().p) { mark(['productId']); toast(t('e_invalid_fields')); return showStep(2); }
  const f = $('#orderForm');
  f.querySelectorAll('[data-pane]').forEach((el) => (el.hidden = Number(el.dataset.pane) !== n));
  document.querySelectorAll('.steps li').forEach((li) => li.classList.toggle('on', Number(li.dataset.step) <= n));
  if (n === 3) {
    mark([]);
    const a = amounts(), v = (k) => esc(f.elements[k].value);
    $('#review').innerHTML = `<h3>${v('name')}</h3><p>${v('mobile')} ${v('altPhone')}</p><p>${v('address')}, ${v('village')}<br>${t('postOffice')}: ${v('postOffice')} · ${t('policeStation')}: ${v('policeStation')}<br>${v('district')}, ${esc(f.state.selectedOptions[0].textContent)} — ${v('pin')}</p><p><b>${esc(pick(a.p, 'name'))} × ${num(a.qty)}</b></p>`;
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
async function submitOrder() {
  saveDraft();
  const btn = $('#confirm');
  if (!draft.consent) { mark(['consent']); return toast(t('e_invalid_fields')); }
  btn.disabled = true; btn.textContent = t('sending');
  try {
    const o = await api('/api/orders', 'POST', { ...draft, requestId });
    draft = {}; requestId = '';
    $('#app').innerHTML = `<div class="panel success"><div class="tick">✔</div><h2>${t('success')}</h2><p>${t('orderId')}</p><p class="mono idbox" id="oid">${esc(o.id)}</p><p class="muted">${t('saveId')}</p><p><b>${money(o.total)}</b></p><button class="btn ghost" data-act="copy">📋 ${t('copy')}</button> <a class="btn" href="#/orders">${t('seeOrders')}</a></div>`;
    window.scrollTo(0, 0);
  } catch (e) {
    btn.disabled = false; btn.textContent = '✔ ' + t('confirm');
    if (e.fields) { mark(e.fields); showStep(e.fields.some((x) => ['productId', 'qty'].includes(x)) ? 2 : 1); mark(e.fields); }
    toast(errorText(e) + (e.orderId ? ' ' + e.orderId : ''));
  }
}

function infoPage(key) {
  const body = PAGES[key][lang === 'bn' ? 0 : 1].map(([h, p]) => `<section class="panel"><h3>${esc(h)}</h3><p>${esc(p)}</p></section>`).join('');
  const del = key === 'privacy' ? `<form class="panel form" id="delForm"><h3 class="full">${t('delTitle')}</h3>${field('orderId', 'required maxlength="30"')}${field('mobile', 'required inputmode="tel" maxlength="14"')}<button class="btn full">${t('delSend')}</button></form>` : '';
  return `<h1 class="title">${t(key)}</h1>${body}${del}<section class="panel"><h3>${t('support')}</h3><p>${phone(settings.supportPhone)}</p></section>`;
}

/* ---------- router & events ---------- */
function render() {
  const [, route = '', id] = location.hash.split('/');
  shell(); drawer(false);
  const app = $('#app');
  if (route === 'admin') return adminPage();
  app.innerHTML = route === 'product' ? productPage(id) : route === 'orders' ? ordersPage() : route === 'order' ? orderPage(id) : route === 'privacy' || route === 'terms' ? infoPage(route) : home();
  app.className = ''; void app.offsetWidth; app.className = 'enter';
}
async function load() { [products, settings] = await Promise.all([api('/api/products'), api('/api/settings')]); }
function drawer(open) { $('#drawer').classList.toggle('open', open); $('#shade').classList.toggle('open', open); $('#drawer').inert = !open; }
function setLang(l) { saveDraft(); lang = l; store.set('sd_lang', l); const open = $('#drawer').classList.contains('open'); render(); drawer(open); }

const ACTIONS = {
  drawer: () => drawer(true), close: () => drawer(false),
  lang: () => setLang(lang === 'bn' ? 'en' : 'bn'), bn: () => setLang('bn'), en: () => setLang('en'),
  theme: () => { theme = theme === 'light' ? 'dark' : 'light'; store.set('sd_theme', theme); shell(); },
  search: () => { searchOpen = !searchOpen; if (!searchOpen) query = ''; if (location.hash.length > 2) location.hash = '#/'; shell(); if ($('#grid')) $('#grid').innerHTML = grid(); if (searchOpen) $('#q').focus(); },
  toproducts: () => $('#products').scrollIntoView({ behavior: 'smooth' }),
  step1: () => showStep(1), step2: () => showStep(2), step3: () => showStep(3),
  plus: () => stepQty(1), minus: () => stepQty(-1),
  copy: async () => { try { await navigator.clipboard.writeText($('#oid').textContent); toast(t('copied')); } catch { getSelection().selectAllChildren($('#oid')); } },
  logout: async () => {
    const s = await api('/api/admin/session');
    if (!s.admin) return toast(t('notLogged'));
    csrf = s.csrf; await api('/api/admin/logout', 'POST'); csrf = ''; toast(t('loggedOut')); drawer(false);
    if (location.hash === '#/admin') render();
  },
};
function stepQty(d) { const i = $('#orderForm').qty; i.value = Math.min(20, Math.max(1, (parseInt(i.value, 10) || 1) + d)); totals(); }

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el && ACTIONS[el.dataset.act]) { e.preventDefault(); Promise.resolve(ACTIONS[el.dataset.act](el)).catch((err) => toast(errorText(err))); }
  else if (e.target.closest('#drawer a')) drawer(false);
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'q') { query = e.target.value; if ($('#grid')) $('#grid').innerHTML = grid(); }
  if (e.target.closest('#orderForm')) { e.target.classList.remove('bad'); saveDraft(); totals(); }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') drawer(false); });
document.addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, body = Object.fromEntries(new FormData(f));
  try {
    if (f.id === 'orderForm') {
      const pane = f.querySelector('[data-pane]:not([hidden])').dataset.pane; // Enter key advances one step
      if (pane !== '3') showStep(Number(pane) + 1); else await submitOrder();
    } else if (f.id === 'trackForm') { $('#trackOut').innerHTML = ''; $('#trackOut').innerHTML = orderCard(await api('/api/track', 'POST', body)); }
    else if (f.id === 'delForm') { await api('/api/delete-request', 'POST', body); f.reset(); toast(t('delDone')); }
    else if (typeof adminSubmit === 'function') await adminSubmit(f, body);
  } catch (err) { if (err.fields) mark(err.fields); toast(errorText(err)); }
});
window.addEventListener('hashchange', async () => { saveDraft(); try { await load(); } catch {} render(); window.scrollTo(0, 0); });
window.addEventListener('DOMContentLoaded', async () => { try { await load(); } catch { toast(t('e_generic')); } render(); });
