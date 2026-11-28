'use strict';
/* Admin alerts in the browser: bell, live stream, sound, popup and push registration. */
const bell = { show: false, admin: false, unseen: new Set(), known: new Set(), config: { sound: true } };
let source = null, audio = null;

function bellState(s) {
  bell.admin = !!s.admin; bell.show = !!(s.admin || s.device);
  if (!bell.show) { source?.close(); source = null; bell.unseen.clear(); $('#alertbox').innerHTML = ''; }
  if (!bell.admin) $('#alertbox').querySelectorAll('dl').forEach((e) => e.remove());
}
async function syncBell() {
  if (!bell.admin) return;
  const [n, s] = await Promise.all([api('/api/admin/notifications', 'GET', null, { background: true }), api('/api/admin/notify', 'GET', null, { background: true })]);
  bell.unseen = new Set(n.unseen); n.unseen.forEach((id) => bell.known.add(id)); bell.config = s.config;
  shell();
}
async function markSeen(id) {
  bell.unseen.delete(id); shell();
  document.querySelector(`details[data-id="${id}"]`)?.classList.remove('unread');
  try { await api(`/api/admin/notifications/${id}/seen`, 'POST'); } catch (e) { adminError(e); }
}
function beep() {
  if (!bell.config.sound || !audio) return;
  [880, 1175, 880, 1175].forEach((hz, i) => {
    const o = audio.createOscillator(), g = audio.createGain(), at = audio.currentTime + i * 0.22;
    o.frequency.value = hz; g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.35, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.2);
    o.connect(g).connect(audio.destination); o.start(at); o.stop(at + 0.21);
  });
  navigator.vibrate?.([200, 100, 200]);
}
// Browsers allow sound only after the user has touched the page once.
document.addEventListener('pointerdown', () => { try { audio ||= new AudioContext(); audio.resume(); } catch {} });

function popup(orderId, o) {
  $('#alertbox').innerHTML = `<div class="alert panel"><div class="between"><h3>🔔 ${t('arrived')}</h3><button data-act="dismiss" aria-label="${t('close')}">✕</button></div>
    <p class="mono"><b>${esc(orderId)}</b></p>
    ${o ? `${orderLine(o)}${orderRows(o)}<p class="muted">${t('orderedAt')}: ${date(o.created)}</p>${decide(o)}` : `<p>${t('loginToSee')}</p>`}
    <button class="btn wide" data-act="openorder" data-v="${esc(orderId)}">${t('view')}</button></div>`;
}
async function onOrder(orderId, order) {
  if (bell.known.has(orderId)) return; // the stream and the push message can both report one order
  bell.known.add(orderId); bell.unseen.add(orderId);
  beep(); popup(orderId, order); shell();
  if (location.hash === '#/admin' && tab === 'orders') drawTab(true).catch(adminError);
}
async function connectLive(restart) {
  if (restart) { source?.close(); source = null; }
  if (!bell.show || source) return;
  source = new EventSource('/api/admin/stream');
  source.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.type === 'order') return onOrder(m.orderId, m.order);
    if (m.type === 'test') { beep(); return toast('🔔 ' + t('testBtn')); }
    if (m.type === 'change' && bell.admin) {
      try { await syncBell(); } catch { return; }
      if (location.hash === '#/admin' && tab === 'orders') drawTab(true).catch(() => {});
    }
  };
  source.onopen = () => { if (bell.admin) syncBell().catch(() => {}); }; // catch up after a dropped connection
  source.onerror = () => { if (source?.readyState === EventSource.CLOSED) { source = null; setTimeout(checkBell, 15000); } };
}
async function checkBell() {
  try {
    const s = await api('/api/admin/session', 'GET', null, { background: true });
    bellState(s);
    if (s.admin) { csrf = s.csrf; await syncBell(); }
    shell(); connectLive();
  } catch {}
}
async function setStatus(id, status) {
  await api('/api/admin/orders/' + id, 'PUT', { status });
  $('#alertbox').innerHTML = ''; toast(t('st_' + status));
  openOrders.add(id); orderView = status === 'new' ? 'new' : 'old'; orderFilter = 'all';
  await syncBell();
  if (location.hash === '#/admin' && tab === 'orders') await drawTab();
}

async function drawNotify(box) {
  const s = await api('/api/admin/notify'), c = s.config;
  bell.config = c;
  const sw = (name, key, label) => `<label class="full switch"><span>${t(label)}</span><input type="checkbox" role="switch" name="${name}" ${c[key] ? 'checked' : ''}></label>`;
  box.innerHTML = `<form class="panel form" id="notifyForm"><h3 class="full">🔔 ${t('notifyMgmt')}</h3>
    <label class="full">${t('adminMobile')}<input name="adminMobile" inputmode="tel" maxlength="14" value="${esc(c.adminMobile)}"></label>
    ${sw('sms', 'sms', 'swSms')}${sw('customerSms', 'customerSms', 'swCustomerSms')}${sw('push', 'push', 'swPush')}${sw('sound', 'sound', 'swSound')}${sw('pushDetails', 'pushDetails', 'swDetails')}
    <p class="full note">📨 ${t('gateway')}: <b>${s.gateway ? esc(s.gateway) : t('gatewayNone')}</b></p><button class="btn full">${t('save')}</button></form>
    <div class="panel"><p>${t('devices')}: <b>${num(s.devices)}</b></p>
      <button class="btn wide" data-act="enablepush" data-v="${esc(s.publicKey)}">📲 ${t('enablePush')}</button>
      <button class="btn gold wide" data-act="testnotify">🧪 ${t('testBtn')}</button><div id="testout"></div>
      <button class="btn ghost sm" data-act="removepush">${t('removeDevices')}</button><p class="muted">${t('installHint')}</p></div>`;
}

Object.assign(ACTIONS, {
  bell: () => { $('#alertbox').innerHTML = ''; tab = 'orders'; orderView = 'new'; if (location.hash === '#/admin') return adminPage(); location.hash = '#/admin'; },
  dismiss: () => { $('#alertbox').innerHTML = ''; },
  openorder: async (el) => {
    const id = el.dataset.v; $('#alertbox').innerHTML = ''; tab = 'orders';
    openOrders.add(id);
    if (bell.admin) {
      const o = (await api('/api/admin/orders')).find((x) => x.id === id);
      orderView = !o || o.status === 'new' ? 'new' : 'old'; orderFilter = 'all';
      await markSeen(id);
    }
    if (location.hash === '#/admin') await adminPage(); else location.hash = '#/admin';
  },
  enablepush: guard(async (el) => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return toast(t('pushUnsupported'));
    if ((await Notification.requestPermission()) !== 'granted') return toast(t('pushDenied'));
    let sub;
    try {
      await navigator.serviceWorker.register('/sw.js');
      const reg = await navigator.serviceWorker.ready;
      const raw = atob(el.dataset.v.replace(/-/g, '+').replace(/_/g, '/'));
      await (await reg.pushManager.getSubscription())?.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
    } catch { return toast(t('pushFailed')); }
    await api('/api/admin/push/subscribe', 'POST', sub.toJSON());
    toast(t('pushOn')); await drawTab();
  }),
  testnotify: guard(async () => {
    beep();
    const r = await api('/api/admin/notify/test', 'POST');
    $('#testout').innerHTML = `<p class="note"><b>${t('testResult')}</b><br>${t('liveScreens')}: ${num(r.live)}<br>Push: ${r.push ? `${num(r.push.sent)}/${num(r.push.devices)}` : 'OFF'}<br>SMS: ${esc(r.sms)}</p>`;
  }),
  removepush: guard(async () => { await api('/api/admin/push/remove-all', 'POST'); await drawTab(); }),
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', async (e) => {
    const m = e.data || {};
    if (m.type === 'open') { tab = 'orders'; if (m.orderId) openOrders.add(m.orderId); if (location.hash === '#/admin') adminPage(); else location.hash = '#/admin'; }
    if (m.type === 'push' && m.orderId && bell.show) onOrder(m.orderId);
  });
}
window.addEventListener('DOMContentLoaded', checkBell);
