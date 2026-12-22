// Trang ghép điện thoại. Mã ghép nằm sau dấu # (id.secret): không bao giờ gửi lên máy chủ trong URL,
// chỉ đi trong header Authorization khi gửi push subscription. Lưu ở localStorage của trang để mở lại vẫn nhận ra.
const $ = (s) => document.querySelector(s);
const show = (v) => document.querySelectorAll('[data-view]').forEach((el) => (el.hidden = el.dataset.view !== v));

const CODE = /^([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
function creds() {
  const h = CODE.exec(location.hash.slice(1));
  if (h) { localStorage.setItem('pair', h[0]); return { id: h[1], secret: h[2] }; }
  const s = CODE.exec(localStorage.getItem('pair') || '');
  return s && { id: s[1], secret: s[2] };
}
const api = (c, method, path = '', body) =>
  fetch(`/p/${c.id}${path}`, { method, headers: { authorization: `Bearer ${c.secret}`, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body), cache: 'no-store' });

const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const toB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function main() {
  const c = creds();
  if (!c) return show('nocode');
  // iPhone: Web Push chỉ có khi mở từ Màn hình chính (iOS 16.4+). Trong Safari thường thì hướng dẫn thêm vào.
  if (ios && !standalone) return show('ios-install');
  if (!supported) {
    if (ios) $('#unsupported-text').textContent = 'Cần iOS 16.4 trở lên. Cập nhật iPhone rồi mở lại Báo tin từ Màn hình chính.';
    return show('unsupported');
  }
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  if (Notification.permission === 'denied') return show('denied');

  // Đã ghép trước đó: kiểm tra relay còn giữ đúng subscription này không
  const sub = await reg.pushManager.getSubscription();
  if (sub) {
    const r = await api(c, 'GET').catch(() => null);
    if (r?.status === 404 || r?.status === 403) { await sub.unsubscribe(); localStorage.removeItem('pair'); return show('gone'); }
    const j = r?.ok ? await r.json() : null;
    if (j?.phone?.p256dh === toB64u(sub.getKey('p256dh'))) return show('done');
  }
  show('ready');
}

async function enable() {
  const c = creds(), btn = $('#enable'), err = $('#ready-err');
  btn.disabled = true; err.hidden = true;
  try {
    // Xin quyền ngay trong lần bấm (iPhone bắt buộc)
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return show(perm === 'denied' ? 'denied' : 'ready');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await (await fetch('/vapid', { cache: 'no-store' })).json();
    let sub = await reg.pushManager.getSubscription();
    // Subscription cũ với khoá VAPID khác (relay đổi khoá) thì bỏ, đăng ký lại
    if (sub && toB64u(sub.options.applicationServerKey) !== key) { await sub.unsubscribe(); sub = null; }
    sub ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(key) });
    const r = await api(c, 'PUT', '/sub', sub.toJSON());
    if (r.status === 404 || r.status === 403) { localStorage.removeItem('pair'); return show('gone'); }
    if (!r.ok) throw new Error(`Relay lỗi HTTP ${r.status}`);
    show('done');
  } catch (e) {
    err.textContent = 'Chưa bật được: ' + (e.message || e);
    err.hidden = false;
  } finally { btn.disabled = false; }
}

async function unpair() {
  const c = creds();
  if (c) await api(c, 'DELETE').catch(() => {});
  const reg = await navigator.serviceWorker.ready;
  await (await reg.pushManager.getSubscription())?.unsubscribe();
  localStorage.removeItem('pair');
  history.replaceState(null, '', '/pair');
  show('gone');
}

$('#enable').addEventListener('click', enable);
$('#unpair').addEventListener('click', unpair);
main().catch(() => show('unsupported'));
