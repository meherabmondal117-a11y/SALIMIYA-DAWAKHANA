'use strict';
/* Admin UI only. Every permission check happens on the server. */
const ADMIN_TABS = {}, ADMIN_FORMS = {};
let tab = 'orders', adminProducts = [], adminOrders = [], editing = null, orderFilter = 'all';
const STATUS = ['new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'];
const FIELDS = [['name', 0], ['uses', 0], ['description', 1], ['benefits', 1], ['usage', 1], ['ingredients', 1], ['manufacturer', 1], ['claims', 1], ['warnings', 1]];

async function adminPage() {
  const app = $('#app');
  if (location.hash === '#/admin/notify') { tab = 'notify'; history.replaceState(null, '', '#/admin'); }
  const s = await api('/api/admin/session');
  bellState(s);
  if (!s.admin) {
    csrf = '';
    app.innerHTML = `<form class="panel locker" id="loginForm"><div class="lock">🔐</div><h2>${t('locker')}</h2>
      <label>${t('password')}<input type="password" name="password" required maxlength="128" autocomplete="current-password"></label><button class="btn wide">${t('unlock')}</button></form>`;
    return;
  }
  csrf = s.csrf;
  await syncBell();
  app.innerHTML = `<h1 class="title">🔓 ${t('locker')}</h1><div class="tabs">${[['dashboard', 'dashboard'], ['orders', 'tabOrders'], ['products', 'tabProducts'], ['settings', 'tabSettings'], ['payment', 'tabPayment'], ['coupons', 'tabCoupons'], ['delivery', 'tabDelivery'], ['reviews', 'reviews'], ['notify', 'notifyMgmt'], ['security', 'tabSecurity']].map(([k, l]) => `<button data-act="tab" data-v="${k}" class="${tab === k ? 'on' : ''}">${t(l)}</button>`).join('')}</div><div id="admin">…</div><p class="center"><button class="btn ghost" data-act="logout">🚪 ${t('logout')}</button></p>`;
  try { await drawTab(); } catch (e) { adminError(e); }
}
function adminError(e) { toast(errorText(e)); if (e.status === 401) { csrf = ''; adminPage(); } }

let orderView = 'new', openOrders = new Set();
async function drawTab(background) {
  const box = $('#admin');
  if (!box) return;
  const opts = background ? { background: true } : undefined;
  if (ADMIN_TABS[tab]) {
    await ADMIN_TABS[tab](box);
  } else if (tab === 'orders') {
    const [orders, reqs] = await Promise.all([api('/api/admin/orders', 'GET', null, opts), api('/api/admin/deletion-requests', 'GET', null, opts)]);
    // Keep whatever the admin has open or half typed when a live update redraws the list.
    const typed = {};
    box.querySelectorAll('details[open]').forEach((d) => { const f = d.querySelector('form'); typed[d.dataset.id] = f && f.dataset.dirty ? { status: f.status.value, note: f.note.value, paid: f.paid.checked } : null; });
    openOrders.forEach((id) => (typed[id] ??= null));
    openOrders.clear();
    adminOrders = orders;
    const pending = reqs.filter((r) => !r.done);
    const fresh = orders.filter((o) => o.status === 'new'), old = orders.filter((o) => o.status !== 'new');
    const shown = orderView === 'new' ? fresh : old.filter((o) => orderFilter === 'all' || o.status === orderFilter);
    box.innerHTML = `${pending.length ? `<div class="panel warnbox"><b>${t('delReq')}:</b> ${pending.map((r) => `<span class="mono">${esc(r.orderId)}</span>`).join(', ')}</div>` : ''}
      <div class="seg wide-seg"><button data-act="view" data-v="new" class="${orderView === 'new' ? 'on' : ''}">🆕 ${t('newOrders')} (${num(fresh.length)})</button><button data-act="view" data-v="old" class="${orderView === 'old' ? 'on' : ''}">🗂️ ${t('oldOrders')} (${num(old.length)})</button></div>
      ${orderView === 'old' ? `<div class="filters">${['all', ...STATUS.slice(1)].map((k) => `<button data-act="filter" data-v="${k}" class="${orderFilter === k ? 'on' : ''}">${k === 'all' ? t('all') : t('st_' + k)}</button>`).join('')}</div>` : ''}
      <p class="center-s"><button class="btn ghost sm" data-act="refresh">⟳ ${t('refresh')}</button></p>
      ${shown.length ? shown.map(adminOrder).join('') : `<p class="empty">${t('noOrders')}</p>`}`;
    for (const [id, v] of Object.entries(typed)) {
      const d = box.querySelector(`details[data-id="${id}"]`);
      if (!d) continue;
      d.open = true;
      if (v) { const f = d.querySelector('form'); f.status.value = v.status; f.note.value = v.note; f.paid.checked = v.paid; f.dataset.dirty = '1'; }
    }
  } else if (tab === 'products') {
    adminProducts = await api('/api/admin/products');
    box.innerHTML = editing !== null ? productForm(editing) : `<button class="btn wide" data-act="newprod">➕ ${t('addProduct')}</button>
      ${adminProducts.filter((p) => !p.deleted).map(productRow).join('')}${trashList(adminProducts.filter((p) => p.deleted))}`;
  } else if (tab === 'settings') {
    const s = await api('/api/settings');
    const inp = (k, type = 'text', extra = '') => `<label ${extra}>${t(k)}<input name="${k}" type="${type}" value="${esc(s[k])}"></label>`;
    const area = (k) => `<label class="full">${t(k)}<textarea name="${k}" rows="3" maxlength="800">${esc(s[k])}</textarea></label>`;
    box.innerHTML = `<div class="boxes">
      <form class="panel contactbox settingsForm"><div class="bigicon">🩺</div><h3>${t('doctorContact')}</h3>${inp('doctorName')}${inp('doctorPhone', 'tel')}<button class="btn wide">${t('save')}</button></form>
      <form class="panel contactbox settingsForm"><div class="bigicon">🏍️</div><h3>${t('deliveryBoy')}</h3>${inp('deliveryBoyName')}${inp('deliveryPhone', 'tel')}<button class="btn wide">${t('save')}</button></form></div>
      <form class="panel form settingsForm">${inp('supportPhone', 'tel')}${inp('email', 'email')}${inp('shopAddress', 'text', 'class="full"')}${inp('deliveryFee', 'number')}${inp('freeAbove', 'number')}${area('deliveryInfo_bn')}${area('deliveryInfo_en')}<button class="btn full">${t('save')}</button></form>${businessForm(s)}`;
  } else if (tab === 'payment') {
    const s = await api('/api/settings');
    const sw = (k, label) => `<label class="full check"><input type="checkbox" name="${k}" ${s[k] ? 'checked' : ''}> <span>${label}</span></label>`;
    box.innerHTML = `<form class="panel form" id="payForm"><h3 class="full">${t('payTitle')}</h3>${sw('payCod', t('pm_cod'))}${sw('payUpiDelivery', t('pm_upi_delivery'))}${sw('payUpiOnline', t('pm_upi_online'))}
      <label>${t('upiId')}<input name="upiId" value="${esc(s.upiId)}" placeholder="name@bank" autocapitalize="off"></label><label>${t('upiName')}<input name="upiName" value="${esc(s.upiName)}"></label>
      <p class="full note">⚠️ ${t('upiWarn')}</p><button class="btn full">${t('save')}</button></form>`;
  } else if (tab === 'notify') {
    await drawNotify(box);
  } else {
    box.innerHTML = `<form class="panel form" id="pwForm"><label>${t('curPw')}<input type="password" name="current" required autocomplete="current-password"></label><label>${t('newPw')}<input type="password" name="next" required minlength="8" autocomplete="new-password"></label><button class="btn full">${t('changePw')}</button></form>
      <div class="panel"><button class="btn gold" data-act="backup">💾 ${t('backupNow')}</button></div><div id="backups"></div>`;
    await drawBackups();
  }
}
const SENT = { admin_sms: 'o_admin_sms', customer_sms: 'o_customer_sms', push: 'o_push' };
function orderRows(o) {
  const c = o.customer;
  if (!c) return '';
  const rows = ['name', 'mobile', 'altPhone', 'address', 'village', 'postOffice', 'policeStation', 'district', 'state', 'pin'];
  return `<dl>${rows.filter((k) => c[k]).map((k) => `<dt>${t(k)}</dt><dd>${k === 'mobile' || k === 'altPhone' ? `<a href="tel:${esc(c[k])}">${esc(c[k])}</a>` : esc(c[k])}</dd>`).join('')}</dl>`;
}
const orderLine = (o) => `${o.discount ? `<p>🏷️ ${esc(o.coupon)}: −${money(o.discount)}</p>` : ''}<p><b>${esc(lang === 'bn' ? o.product_bn : o.product_en)} × ${num(o.qty)}</b> @ ${money(o.unitPrice)} + ${t('fee')} ${money(o.deliveryFee)} = <b>${money(o.total)}</b></p><p>💳 ${t('pm_' + o.payment)}${o.paid ? ` · ✅ ${t('paid')}` : ''}</p>`;
const decide = (o) => `<div class="actions"><button class="btn sm" data-act="accept" data-v="${esc(o.id)}">✔ ${t('accept')}</button><button class="btn danger sm" data-act="reject" data-v="${esc(o.id)}">✖ ${t('reject')}</button></div>`;
function adminOrder(o) {
  const unread = bell.unseen.has(o.id);
  return `<details class="panel order ${unread ? 'unread' : ''}" data-id="${esc(o.id)}"><summary><div class="between"><b class="mono">${unread ? '🔔 ' : ''}${esc(o.id)}</b>${badge(o.status)}</div><div>${esc(o.customer ? o.customer.name : t('erased'))} · ${money(o.total)}</div><small class="muted">${date(o.created)} — ${t('viewDetails')} ▾</small></summary>
    ${orderLine(o)}<p class="muted">${t('orderedAt')}: ${date(o.created)}</p>${orderRows(o)}
    ${o.status === 'new' ? decide(o) : timeline(o.status)}
    <form class="form statusForm"><label>${t('status')}<select name="status">${STATUS.map((s) => `<option value="${s}" ${s === o.status ? 'selected' : ''}>${t('st_' + s)}</option>`).join('')}</select></label><label>${t('note')}<input name="note" maxlength="300" value="${esc(o.note)}"></label><label class="full check"><input type="checkbox" name="paid" ${o.paid ? 'checked' : ''}> <span>${t('markPaid')}</span></label><button class="btn full">${t('save')}</button></form>
    ${o.messages.length ? `<p class="muted">${o.messages.map((m) => `${t(SENT[m.kind])}: ${t('m_' + m.status)}${m.error ? ` (${esc(m.error)})` : ''}`).join(' · ')}</p>` : ''}
    ${o.customer ? `<button class="btn danger sm" data-act="erase" data-v="${esc(o.id)}">${t('erase')}</button>` : ''}</details>`;
}
function productForm(id) {
  const p = adminProducts.find((x) => x.id === id) || { active: true, image: '' };
  const group = (l) => `<fieldset class="full form"><legend>${t(l === 'bn' ? 'bnPart' : 'enPart')}</legend>${FIELDS.map(([k, multi]) => {
    const label = k === 'name' ? t('pName') : t(k), val = esc(p[`${k}_${l}`]);
    return `<label class="full">${label}${multi ? `<textarea name="${k}_${l}" rows="3" maxlength="2000">${val}</textarea>` : `<input name="${k}_${l}" maxlength="${k === 'name' ? 120 : 200}" value="${val}">`}</label>`;
  }).join('')}</fieldset>`;
  return `<form class="panel form" id="productForm"><h3 class="full">${t(id ? 'editProduct' : 'addProduct')}</h3><p class="full note">${t('lineHint')}</p>
    <label class="full dropbox" id="drop"><img id="preview" class="preview" src="${esc(p.image || '/img/logo.svg')}" alt=""><b>📷 ${t('image')}</b><span class="muted">${t('dropHint')}</span><input type="file" id="file" class="vh" accept="image/jpeg,image/png,image/webp"></label><input type="hidden" name="image" value="${esc(p.image)}">
    <label>${t('price')} (₹)<input name="price" type="number" min="1" required value="${esc(p.price)}"></label>
    <label>${t('stock')}<input name="stock" type="number" min="0" value="${esc(p.stock ?? '')}" data-was="${esc(p.stock ?? '')}" placeholder="${t('untracked')}"></label>
    <label>${t('expiry')}<input name="expiry" type="month" value="${esc(p.expiry)}" placeholder="2027-12"></label><label>${t('batch')}<input name="batch" maxlength="40" value="${esc(p.batch)}"></label>
    <label class="full">${t('licenceNo')}<input name="licenceNo" maxlength="60" value="${esc(p.licenceNo)}"></label><p class="full note">⚕️ ${t('claimRule')}</p>
    ${group('bn')}${group('en')}
    <label class="full check"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> <span>${t('visible')}</span></label>
    <button type="button" class="btn ghost" data-act="canceledit">${t('cancel')}</button><button class="btn" id="saveprod">${t('save')}</button></form>`;
}
/* Re-draw the photo on a canvas: shrinks it and strips location metadata before upload. */
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85);
}
async function upload(file) {
  const btn = $('#saveprod'); btn.disabled = true;
  try {
    let dataUrl;
    try { dataUrl = await shrink(file); } catch { throw new Error('bad_image'); }
    const r = await api('/api/admin/upload', 'POST', { dataUrl });
    $('#productForm').image.value = r.image; $('#preview').src = r.image; toast(t('uploaded'));
  } catch (err) { adminError(err); }
  btn.disabled = false;
}
document.addEventListener('change', (e) => { if (e.target.id === 'file' && e.target.files[0]) upload(e.target.files[0]); });
document.addEventListener('dragover', (e) => { if (e.target.closest?.('#drop')) e.preventDefault(); });
document.addEventListener('drop', (e) => { if (e.target.closest?.('#drop')) { e.preventDefault(); if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]); } });
document.addEventListener('input', (e) => { const f = e.target.closest?.('.statusForm'); if (f) f.dataset.dirty = '1'; });
document.addEventListener('toggle', (e) => { const d = e.target; if (d.matches?.('details.order[open]') && bell.unseen.has(d.dataset.id)) markSeen(d.dataset.id); }, true);

async function adminSubmit(f, body) {
  try {
    if (ADMIN_FORMS[f.id]) { await ADMIN_FORMS[f.id](f, body); return; }
    if (f.id === 'loginForm') { const r = await api('/api/admin/login', 'POST', body); csrf = r.csrf; f.reset(); await adminPage(); return connectLive(true); }
    if (f.id === 'productForm') {
      body.active = f.active.checked;
      // Send stock only if the admin changed it, so orders arriving meanwhile are not overwritten.
      if (editing && f.stock.value === f.stock.dataset.was) delete body.stock;
      await api('/api/admin/products' + (editing ? '/' + editing : ''), editing ? 'PUT' : 'POST', body);
      editing = null; await load(); toast(t('saved')); return drawTab();
    }
    if (f.classList.contains('settingsForm')) { settings = await api('/api/admin/settings', 'PUT', body); shell(); toast(t('saved')); return; }
    if (f.id === 'payForm') {
      for (const k of ['payCod', 'payUpiDelivery', 'payUpiOnline']) body[k] = f[k].checked;
      settings = await api('/api/admin/settings', 'PUT', body); toast(t('saved')); return;
    }
    if (f.id === 'notifyForm') {
      for (const k of ['sms', 'customerSms', 'push', 'sound', 'pushDetails']) body[k] = f[k].checked;
      bell.config = (await api('/api/admin/notify', 'PUT', body)).config; toast(t('saved')); return drawTab();
    }
    if (f.id === 'pwForm') { await api('/api/admin/password', 'POST', body); csrf = ''; bellState({}); toast(t('saved')); return adminPage(); }
    if (f.classList.contains('statusForm')) { body.paid = f.paid.checked; delete f.dataset.dirty; const id = f.closest('[data-id]').dataset.id; await api('/api/admin/orders/' + id, 'PUT', body); toast(t('saved')); await syncBell(); orderView = body.status === 'new' ? 'new' : 'old'; orderFilter = 'all'; openOrders.add(id); return drawTab(); }
  } catch (err) {
    if (f.id !== 'loginForm' && err.status === 401) return adminError(err);
    throw err;
  }
}
const guard = (fn) => async (el) => { try { await fn(el); } catch (e) { adminError(e); } };
function twoTap(el, label = 'confirmDel') {
  if (el.dataset.armed) return true;
  el.dataset.armed = '1'; const old = el.textContent; el.textContent = t(label);
  setTimeout(() => { delete el.dataset.armed; el.textContent = old; }, 4000);
  return false;
}
Object.assign(ACTIONS, {
  tab: guard((el) => { tab = el.dataset.v; editing = null; return adminPage(); }),
  view: guard((el) => { orderView = el.dataset.v; orderFilter = 'all'; return drawTab(); }),
  accept: guard((el) => setStatus(el.dataset.v, 'confirmed')),
  reject: guard((el) => (twoTap(el, 'confirmCancel') ? setStatus(el.dataset.v, 'cancelled') : null)),
  filter: guard((el) => { orderFilter = el.dataset.v; return drawTab(); }),
  refresh: guard(() => drawTab()),
  newprod: guard(() => { editing = 0; return drawTab(); }),
  editprod: guard((el) => { editing = Number(el.dataset.v); window.scrollTo(0, 0); return drawTab(); }),
  canceledit: guard(() => { editing = null; return drawTab(); }),
  delprod: guard(async (el) => { if (!twoTap(el)) return; await api('/api/admin/products/' + el.dataset.v, 'DELETE'); toast(t('movedTrash')); await load(); await drawTab(); }),
  erase: guard(async (el) => { if (!twoTap(el)) return; await api(`/api/admin/orders/${el.dataset.v}/erase`, 'POST'); await drawTab(); }),
  backup: guard(async () => { await api('/api/admin/backup', 'POST'); toast(t('backupDone')); await drawBackups(); }),
});
