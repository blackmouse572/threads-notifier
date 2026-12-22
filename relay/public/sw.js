// Service worker trên điện thoại: hiện thông báo khi có tin đẩy, bấm vào thì mở Threads.
// Tin đã được trình duyệt giải mã trước khi tới đây: { t: tiêu đề, b: nội dung, l: nhãn (Tin chờ / Đã ẩn), u: link Threads, tag }.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Chỉ mở trang Threads; link khác (lỗi hay giả mạo) thì mở trang hộp thư
const THREADS = 'https://www.threads.com/messages';
const safeUrl = (u) => {
  try { const x = new URL(u); return x.origin === 'https://www.threads.com' ? x.href : THREADS; } catch { return THREADS; }
};

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { b: e.data?.text() || '' }; }
  const title = m.l ? (m.t && m.t !== 'Threads' ? `${m.l} · ${m.t}` : m.l) : m.t || 'Báo tin Threads';
  e.waitUntil(self.registration.showNotification(title, {
    body: m.b || '',
    tag: m.tag || undefined,
    renotify: !!m.tag,
    icon: '/icon-192.png',
    badge: '/icon-128.png',
    lang: 'vi',
    data: { url: m.u ? safeUrl(m.u) : m.tag === 'watchdog' ? null : THREADS },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url;
  if (url) e.waitUntil(self.clients.openWindow(url));
});
