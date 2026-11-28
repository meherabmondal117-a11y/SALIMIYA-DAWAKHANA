'use strict';
/* Admin UI only. Every permission check happens on the server. */
let tab = 'orders', adminProducts = [], adminOrders = [], editing = null, orderFilter = 'all';
const STATUS = ['new', 'confirmed', 'packed', 'shipped', 'delivered', 'cancelled'];
const FIELDS = [['name', 0], ['uses', 0], ['description', 1], ['benefits', 1], ['usage', 1], ['ingredients', 1], ['manufacturer', 1], ['claims', 1], ['warnings', 1]];

async function adminPage() {
  const app = $('#app');
  const s = await api('/api/admin/session');
  if (!s.admin) {
    csrf = '';
    app.innerHTML = `<form class="panel locker" id="loginForm"><div class="lock">🔐</div><h2>${t('locker')}</h2>
      <label>${t('password')}<input type="password" name="password" required maxlength="128" autocomplete="current-password"></label><button class="btn wide">${t('unlock')}</button></form>`;
    return;
  }
  csrf = s.csrf;
  app.innerHTML = `<h1 class="title">🔓 ${t('locker')}</h1><div class="tabs">${[['orders', 'tabOrders'], ['products', 'tabProducts'], ['settings', 'tabSettings'], ['security', 'tabSecurity']].map(([k, l]) => `<button data-act="tab" data-v="${k}" class="${tab === k ? 'on' : ''}">${t(l)}</button>`).join('')}</div><div id="admin">…</div><p class="center"><button class="btn ghost" data-act="logout">🚪 ${t('logout')}</button></p>`;
  try { await drawTab(); } catch (e) { adminError(e); }
}
function adminError(e) { toast(errorText(e)); if (e.status === 401) { csrf = ''; adminPage(); } }

async function drawTab() {
  const box = $('#admin');
  if (tab === 'orders') {
    const [orders, reqs] = await Promise.all([api('/api/admin/orders'), api('/api/admin/deletion-requests')]);
    adminOrders = orders;
    const pending = reqs.filter((r) => !r.done);
    const shown = orders.filter((o) => orderFilter === 'all' || o.status === orderFilter);
    box.innerHTML = `${pending.length ? `<div class="panel warnbox"><b>${t('delReq')}:</b> ${pending.map((r) => `<span class="mono">${esc(r.orderId)}</span>`).join(', ')}</div>` : ''}
      <div class="filters">${['all', ...STATUS].map((k) => `<button data-act="filter" data-v="${k}" class="${orderFilter === k ? 'on' : ''}">${k === 'all' ? t('all') : t('st_' + k)} (${num(k === 'all' ? orders.length : orders.filter((o) => o.status === k).length)})</button>`).join('')}<button data-act="refresh">⟳ ${t('refresh')}</button></div>
      ${shown.length ? shown.map(adminOrder).join('') : `<p class="empty">${t('noOrders')}</p>`}`;
  } else if (tab === 'products') {
    adminProducts = await api('/api/admin/products');
    box.innerHTML = editing !== null ? productForm(editing) : `<button class="btn wide" data-act="newprod">➕ ${t('addProduct')}</button>
      ${adminProducts.map((p) => `<div class="panel row-prod"><img src="${esc(p.image || '/img/logo.svg')}" alt=""><div><b>${esc(pick(p, 'name'))}</b><br>${money(p.price)} ${p.active ? '' : `<em class="muted">(${t('hidden')})</em>`}</div><div class="rbtns"><button class="btn ghost sm" data-act="editprod" data-v="${p.id}">${t('edit')}</button><button class="btn danger sm" data-act="delprod" data-v="${p.id}">${t('del')}</button></div></div>`).join('')}`;
  } else if (tab === 'settings') {
    const s = await api('/api/settings');
    const inp = (k, type = 'text') => `<label>${t(k)}<input name="${k}" type="${type}" value="${esc(s[k])}"></label>`;
    const area = (k) => `<label class="full">${t(k)}<textarea name="${k}" rows="3" maxlength="800">${esc(s[k])}</textarea></label>`;
    box.innerHTML = `<form class="panel form" id="settingsForm">${inp('deliveryPhone', 'tel')}${inp('doctorPhone', 'tel')}${inp('doctorName')}${inp('supportPhone', 'tel')}${inp('email', 'email')}${inp('shopAddress')}${inp('deliveryFee', 'number')}${inp('freeAbove', 'number')}${area('deliveryInfo_bn')}${area('deliveryInfo_en')}<button class="btn full">${t('save')}</button></form>`;
  } else {
    box.innerHTML = `<form class="panel form" id="pwForm"><label>${t('curPw')}<input type="password" name="current" required autocomplete="current-password"></label><label>${t('newPw')}<input type="password" name="next" required minlength="8" autocomplete="new-password"></label><button class="btn full">${t('changePw')}</button></form>
      <div class="panel"><button class="btn gold" data-act="backup">💾 ${t('backupNow')}</button></div>`;
  }
}
function adminOrder(o) {
  const c = o.customer;
  const rows = c ? [['name', c.name], ['mobile', c.mobile], ['altPhone', c.altPhone], ['village', c.village], ['address', c.address], ['postOffice', c.postOffice], ['policeStation', c.policeStation], ['district', c.district], ['state', c.state], ['pin', c.pin]] : [];
  return `<details class="panel order" data-id="${esc(o.id)}"><summary><div class="between"><b class="mono">${esc(o.id)}</b>${badge(o.status)}</div><div>${esc(c ? c.name : t('erased'))} · ${money(o.total)}</div><small class="muted">${date(o.created)} — ${t('viewDetails')} ▾</small></summary>
    <p><b>${esc(lang === 'bn' ? o.product_bn : o.product_en)} × ${num(o.qty)}</b> @ ${money(o.unitPrice)} + ${t('fee')} ${money(o.deliveryFee)} = <b>${money(o.total)}</b></p>
    <dl>${rows.filter((r) => r[1]).map(([k, v]) => `<dt>${t(k)}</dt><dd>${k === 'mobile' || k === 'altPhone' ? `<a href="tel:${esc(v)}">${esc(v)}</a>` : esc(v)}</dd>`).join('')}</dl>
    <form class="form statusForm"><label>${t('status')}<select name="status">${STATUS.map((s) => `<option value="${s}" ${s === o.status ? 'selected' : ''}>${t('st_' + s)}</option>`).join('')}</select></label><label>${t('note')}<input name="note" maxlength="300" value="${esc(o.note)}"></label><button class="btn full">${t('save')}</button></form>
    ${c ? `<button class="btn danger sm" data-act="erase" data-v="${esc(o.id)}">${t('erase')}</button>` : ''}</details>`;
}
function productForm(id) {
  const p = adminProducts.find((x) => x.id === id) || { active: true, image: '' };
  const group = (l) => `<fieldset class="full form"><legend>${t(l === 'bn' ? 'bnPart' : 'enPart')}</legend>${FIELDS.map(([k, multi]) => {
    const label = k === 'name' ? t('pName') : t(k), val = esc(p[`${k}_${l}`]);
    return `<label class="full">${label}${multi ? `<textarea name="${k}_${l}" rows="3" maxlength="2000">${val}</textarea>` : `<input name="${k}_${l}" maxlength="${k === 'name' ? 120 : 200}" value="${val}">`}</label>`;
  }).join('')}</fieldset>`;
  return `<form class="panel form" id="productForm"><h3 class="full">${t(id ? 'editProduct' : 'addProduct')}</h3><p class="full note">${t('lineHint')}</p>
    <label class="full">${t('image')}<input type="file" id="file" accept="image/jpeg,image/png,image/webp"></label><img id="preview" class="preview" src="${esc(p.image || '/img/logo.svg')}" alt=""><input type="hidden" name="image" value="${esc(p.image)}">
    <label class="full">${t('price')} (₹)<input name="price" type="number" min="1" required value="${esc(p.price)}"></label>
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
document.addEventListener('change', async (e) => {
  if (e.target.id !== 'file' || !e.target.files[0]) return;
  const btn = $('#saveprod'); btn.disabled = true;
  try {
    let dataUrl;
    try { dataUrl = await shrink(e.target.files[0]); } catch { throw new Error('bad_image'); }
    const r = await api('/api/admin/upload', 'POST', { dataUrl });
    $('#productForm').image.value = r.image; $('#preview').src = r.image;
  } catch (err) { adminError(err); }
  btn.disabled = false;
});

async function adminSubmit(f, body) {
  try {
    if (f.id === 'loginForm') { const r = await api('/api/admin/login', 'POST', body); csrf = r.csrf; f.reset(); return adminPage(); }
    if (f.id === 'productForm') {
      body.active = f.active.checked;
      await api('/api/admin/products' + (editing ? '/' + editing : ''), editing ? 'PUT' : 'POST', body);
      editing = null; await load(); toast(t('saved')); return drawTab();
    }
    if (f.id === 'settingsForm') { settings = await api('/api/admin/settings', 'PUT', body); shell(); toast(t('saved')); return drawTab(); }
    if (f.id === 'pwForm') { await api('/api/admin/password', 'POST', body); csrf = ''; toast(t('saved')); return adminPage(); }
    if (f.classList.contains('statusForm')) { await api('/api/admin/orders/' + f.closest('[data-id]').dataset.id, 'PUT', body); toast(t('saved')); return drawTab(); }
  } catch (err) {
    if (f.id !== 'loginForm' && err.status === 401) return adminError(err);
    throw err;
  }
}
const guard = (fn) => async (el) => { try { await fn(el); } catch (e) { adminError(e); } };
function twoTap(el) {
  if (el.dataset.armed) return true;
  el.dataset.armed = '1'; const old = el.textContent; el.textContent = t('confirmDel');
  setTimeout(() => { delete el.dataset.armed; el.textContent = old; }, 4000);
  return false;
}
Object.assign(ACTIONS, {
  tab: guard((el) => { tab = el.dataset.v; editing = null; return adminPage(); }),
  filter: guard((el) => { orderFilter = el.dataset.v; return drawTab(); }),
  refresh: guard(() => drawTab()),
  newprod: guard(() => { editing = 0; return drawTab(); }),
  editprod: guard((el) => { editing = Number(el.dataset.v); window.scrollTo(0, 0); return drawTab(); }),
  canceledit: guard(() => { editing = null; return drawTab(); }),
  delprod: guard(async (el) => { if (!twoTap(el)) return; await api('/api/admin/products/' + el.dataset.v, 'DELETE'); await load(); await drawTab(); }),
  erase: guard(async (el) => { if (!twoTap(el)) return; await api(`/api/admin/orders/${el.dataset.v}/erase`, 'POST'); await drawTab(); }),
  backup: guard(async () => { await api('/api/admin/backup', 'POST'); toast(t('backupDone')); }),
});
