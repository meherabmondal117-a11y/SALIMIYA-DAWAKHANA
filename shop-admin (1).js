'use strict';
/* Admin screens: dashboard, stock and trash, coupons, PIN charges, reviews, business details, recovery. */
const adm = (url, method, body) => api('/api/admin/' + url, method, body);
const pname = (p) => (p ? esc(pick(p, 'name')) : '—');

ADMIN_TABS.dashboard = async (box) => {
  const d = await adm('dashboard');
  const tile = (k, v) => `<div class="tile"><span>${t(k)}</span><b>${v}</b></div>`;
  const max = Math.max(1, ...d.week.map((x) => x.n));
  const list = (k, items) => (items.length ? `<section class="panel"><h3>${t(k)}</h3>${items.map((p) => `<div class="between"><span>${pname(p)}</span><b>${num(p.stock)}</b></div>`).join('')}</section>` : '');
  box.innerHTML = `<div class="tiles">${tile('dTotal', num(d.orders))}${tile('dToday', num(d.today))}${tile('dSales', money(d.sales))}${tile('dMonth', money(d.monthSales))}${tile('dOpen', money(d.openValue))}${tile('dNewCust', num(d.newCustomers))}${tile('dAccounts', num(d.accounts))}${tile('dUnits', num(d.units))}${tile('dOut', num(d.out.length))}${tile('dLow', num(d.low.length))}${tile('dUntracked', num(d.untracked))}</div>
    <section class="panel"><h3>${t('dWeek')}</h3><div class="bars">${d.week.map((x) => `<div><small>${num(x.n)}</small><progress max="${max}" value="${x.n}"></progress><small>${new Date(x.day).toLocaleDateString(lang === 'bn' ? 'bn-IN' : 'en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}</small></div>`).join('')}</div></section>
    <section class="panel">${d.byStatus.map((x) => `<div class="between">${badge(x.status)}<b>${num(x.n)}</b></div>`).join('') || t('noOrders')}</section>${list('dOut', d.out)}${list('dLow', d.low)}`;
};

const productRow = (p) => `<div class="panel row-prod"><img src="${esc(p.image || '/img/logo.svg')}" alt=""><div><b>${pname(p)}</b><br>${money(p.price)} ${p.active ? '' : `<em class="muted">(${t('hidden')})</em>`}</div>
  <div class="rbtns"><button class="btn ghost sm" data-act="editprod" data-v="${p.id}">${t('edit')}</button><button class="btn danger sm" data-act="delprod" data-v="${p.id}">${t('del')}</button></div>
  <form class="stockform" id="stock-${p.id}" data-id="${p.id}"><label>${t('stock')}<input name="stock" type="number" min="0" value="${esc(p.stock ?? '')}" placeholder="${t('untracked')}"></label><button class="btn sm">${t('setStock')}</button></form></div>`;
const trashList = (items) => (items.length ? `<section class="panel"><h3>🗑️ ${t('trash')}</h3>${items.map((p) => `<div class="between trashrow"><span>${pname(p)}</span><span><button class="btn sm" data-act="restoreprod" data-v="${p.id}">${t('restore')}</button> <button class="btn danger sm" data-act="purgeprod" data-v="${p.id}">${t('purge')}</button></span></div>`).join('')}</section>` : '');
document.addEventListener('submit', async (e) => {
  const f = e.target;
  if (!f.classList.contains('stockform')) return;
  e.stopImmediatePropagation(); e.preventDefault();
  try { await adm(`products/${f.dataset.id}/stock`, 'POST', { stock: f.stock.value }); await load(); toast(t('saved')); } catch (err) { adminError(err); }
}, true);

let editCoupon = null;
ADMIN_TABS.coupons = async (box) => {
  const list = await adm('coupons');
  const c = list.find((x) => x.code === editCoupon) || { type: 'percent', once: 1, show: 1, active: 1 };
  const field = (k, label, v, type = 'text', extra = '') => `<label>${t(label)}<input name="${k}" type="${type}" value="${esc(v ?? '')}" ${extra}></label>`;
  const check = (k, label, on) => `<label class="full check"><input type="checkbox" name="${k}" ${on ? 'checked' : ''}> <span>${t(label)}</span></label>`;
  box.innerHTML = `<form class="panel form" id="couponForm">${field('code', 'code', c.code, 'text', 'required maxlength="20" autocapitalize="characters"')}
    <label>${t('ctype')}<select name="type"><option value="percent">${t('percent')}</option><option value="flat" ${c.type === 'flat' ? 'selected' : ''}>${t('flat')}</option></select></label>
    ${field('value', 'value', c.value, 'number', 'required min="1"')}${field('minOrder', 'minOrder', c.min_order, 'number', 'min="0"')}${field('maxDiscount', 'maxDiscount', c.max_discount, 'number', 'min="0"')}${field('usageLimit', 'usageLimit', c.usage_limit, 'number', 'min="0"')}${field('expires', 'expires', c.expires, 'date')}
    ${field('title_bn', 'title_bn', c.title_bn)}${field('title_en', 'title_en', c.title_en)}${check('once', 'once', c.once)}${check('show', 'showHome', c.show)}${check('active', 'activeLbl', c.active)}<button class="btn full">${t('addCoupon')}</button></form>
    ${list.map((x) => `<div class="panel between"><span><b class="mono">${esc(x.code)}</b> ${x.type === 'percent' ? num(x.value) + '%' : money(x.value)} · ${t('used')} ${num(x.used)}${x.active ? '' : ' · OFF'}</span><span><button class="btn ghost sm" data-act="editcoupon" data-v="${esc(x.code)}">${t('edit')}</button> <button class="btn danger sm" data-act="delcoupon" data-v="${esc(x.code)}">${t('del')}</button></span></div>`).join('')}`;
};
ADMIN_FORMS.couponForm = async (f, body) => {
  for (const k of ['once', 'show', 'active']) body[k] = f[k].checked;
  await adm('coupons', 'POST', body); editCoupon = null; await load(); toast(t('saved')); await drawTab();
};

ADMIN_TABS.delivery = async (box) => {
  const [zones, s] = await Promise.all([adm('zones'), api('/api/settings')]);
  box.innerHTML = `<form class="panel form" id="zoneForm"><p class="full note">${t('zoneHelp')}</p><label>${t('prefix')}<input name="prefix" required inputmode="numeric" maxlength="6"></label><label>${t('area')}<input name="label" required maxlength="60"></label><label class="full">${t('zoneFee')}<input name="fee" type="number" min="0" required></label><button class="btn full">${t('addZone')}</button></form>
    ${zones.map((z) => `<div class="panel between"><span><b class="mono">${esc(z.prefix)}</b> ${esc(z.label)} — ${money(z.fee)}</span><button class="btn danger sm" data-act="delzone" data-v="${esc(z.prefix)}">${t('del')}</button></div>`).join('')}
    <form class="panel form" id="zoneSettings"><label>${t('deliveryFee')}<input name="deliveryFee" type="number" min="0" value="${esc(s.deliveryFee)}"></label><label>${t('freeAbove')}<input name="freeAbove" type="number" min="0" value="${esc(s.freeAbove)}"></label><label>${t('lowStock')}<input name="lowStock" type="number" min="0" value="${esc(s.lowStock)}"></label><label class="full check"><input type="checkbox" name="zonesOnly" ${s.zonesOnly ? 'checked' : ''}> <span>${t('zonesOnly')}</span></label><button class="btn full">${t('save')}</button></form>`;
};
ADMIN_FORMS.zoneForm = async (f, body) => { await adm('zones', 'POST', body); toast(t('saved')); await drawTab(); };
ADMIN_FORMS.zoneSettings = async (f, body) => { body.zonesOnly = f.zonesOnly.checked; settings = await adm('settings', 'PUT', body); toast(t('saved')); };

ADMIN_TABS.reviews = async (box) => {
  const list = await adm('reviews');
  box.innerHTML = `<p class="note">${t('reviewGuide')}</p>${list.map((r) => `<div class="panel"><div class="between"><b>${pname(r.product)}</b><span class="badge">${t('rv_' + r.status)}</span></div><div class="stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</div><p><b>${esc(r.name)}:</b> ${esc(r.body)}</p><p class="mono muted">${esc(r.order_id)}</p>${r.flagged ? `<p class="warn">⚠️ ${t('flagged')}</p>` : ''}<div class="actions"><button class="btn sm" data-act="rvok" data-v="${r.id}">${t('approve')}</button><button class="btn ghost sm" data-act="rvhide" data-v="${r.id}">${t('hide')}</button></div></div>`).join('') || `<p class="empty">${t('noReviews')}</p>`}`;
};

function businessForm(s) {
  const f = (k) => `<label>${t(k)}<input name="${k}" value="${esc(s[k])}" maxlength="120"></label>`;
  const a = (k) => `<label class="full">${t(k)}<textarea name="${k}" rows="6" maxlength="3000">${esc(s[k])}</textarea></label>`;
  return `<form class="panel form settingsForm"><h3 class="full">🏪 ${t('businessTitle')}</h3>${f('whatsapp')}${f('businessName')}${f('ownerName')}${f('drugLicence')}${f('gstin')}${f('grievanceName')}${f('grievanceContact')}${a('returnPolicy_bn')}${a('returnPolicy_en')}<button class="btn full">${t('save')}</button></form>`;
}

async function drawBackups() {
  const box = $('#backups'); if (!box) return;
  const list = await adm('backups');
  box.innerHTML = `<form class="panel form" id="recoverForm"><h3 class="full">♻️ ${t('backups')}</h3><p class="full note">${t('recoverHelp')}</p><label class="full">${t('backups')}<select name="name">${list.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label><label class="full">${t('password')}<input type="password" name="password" required></label><button class="btn full">${t('recover')}</button></form>
    <form class="panel form" id="resetForm"><h3 class="full">${t('resetCust')}</h3><p class="full note">${t('resetNote')}</p><label class="full">${t('mobile')}<input name="mobile" required inputmode="tel" maxlength="14"></label><button class="btn ghost full">${t('resetBtn')}</button><p class="full mono center" id="temp"></p></form>`;
}
ADMIN_FORMS.recoverForm = async (f, body) => {
  const r = await adm('recover', 'POST', body); f.password.value = '';
  await load(); toast(`${t('recovered')}: ${num(Object.values(r).reduce((a, b) => a + b, 0))}`); await drawBackups();
};
ADMIN_FORMS.resetForm = async (f, body) => { $('#temp').textContent = (await adm('customer-reset', 'POST', body)).temporary; };

const after = (fn) => guard(async (el) => { await fn(el); await load(); await drawTab(); });
const SHOP_ADMIN_ACTIONS = {
  restoreprod: after((el) => adm(`products/${el.dataset.v}/restore`, 'POST')),
  purgeprod: guard(async (el) => { if (!twoTap(el)) return; await adm(`products/${el.dataset.v}/purge`, 'POST'); await drawTab(); }),
  editcoupon: guard((el) => { editCoupon = el.dataset.v; window.scrollTo(0, 0); return drawTab(); }),
  delcoupon: guard(async (el) => { if (!twoTap(el)) return; await adm('coupons/' + el.dataset.v, 'DELETE'); await load(); await drawTab(); }),
  delzone: guard(async (el) => { if (!twoTap(el)) return; await adm('zones/' + el.dataset.v, 'DELETE'); await drawTab(); }),
  rvok: after((el) => adm('reviews/' + el.dataset.v, 'PUT', { status: 'approved' })),
  rvhide: after((el) => adm('reviews/' + el.dataset.v, 'PUT', { status: 'rejected' })),
};
Object.assign(ACTIONS, SHOP_ACTIONS, SHOP_ADMIN_ACTIONS);
