export default defineBackground(() => {
  const INBOX = 'https://www.threads.com/messages';
  // Không báo tin ở Hộp thư: app Threads đã tự báo. Chỉ báo Tin chờ và Đã ẩn, là chỗ dễ bị sót.
  // notify: mục nào được báo (popup › Cài đặt). today: số tin đã báo trong ngày, hiện ở popup.
  // requests / hidden: số cuộc chat CHƯA XEM ở Tin chờ / Đã ẩn (unseen_badge_count, về 0 khi bạn đã mở mục đó).
  // box: TỔNG số cuộc chat đang nằm ở Tin chờ (PENDING) / Đã ẩn (SPAM). Chỉ có khi tab Threads mở trang của mục đó,
  // vì Threads chỉ tải danh sách lúc ấy. at = lần cuối thấy danh sách đó.
  const DEF = { me: null, requests: null, hidden: null, countsAt: 0, countDiag: { meta: {}, folders: {} }, box: { PENDING: { visit: '', ids: [], at: 0 }, SPAM: { visit: '', ids: [], at: 0 } }, stats: {}, samples: [], minutes: 5, lastRefresh: 0, unreadBadge: 0,
    notify: { requests: true, hidden: true }, today: { day: '', requests: 0, hidden: 0 } };
  // Bản cũ lưu notify / today chưa có trường hidden: trộn với mặc định để Đã ẩn mặc định được báo
  const load = async () => { const s = await chrome.storage.local.get(DEF); s.notify = { ...DEF.notify, ...s.notify }; return s; };
  const save = (o) => chrome.storage.local.set(o);

  // Xử lý lần lượt để không báo trùng
  let q = Promise.resolve();
  const queue = (fn) => (q = q.then(fn).catch((e) => console.error(e)));

  chrome.runtime.onInstalled.addListener(({ reason }) => {
    // Bản cũ có báo Hộp thư và lưu tên người gửi, ID tin đã thấy: xoá đi vì không còn dùng
    if (reason === 'update') chrome.storage.local.remove(['since', 'seen', 'names']);
    chrome.alarms.create('tick', { periodInMinutes: 1 });
  });
  chrome.runtime.onStartup.addListener(() => chrome.alarms.create('tick', { periodInMinutes: 1 }));

  const notify = (id, title, message) =>
    chrome.notifications.create(id, { type: 'basic', iconUrl: 'icon.png', title, message, priority: 2 });

  async function badge(n) {
    await save({ unreadBadge: n });
    chrome.action.setBadgeBackgroundColor({ color: '#d92d20' });
    chrome.action.setBadgeText({ text: n ? String(n) : '' });
  }

  async function onData(m) {
    const s = await load();
    if (m.me) s.me = m.me;
    const day = new Date().toLocaleDateString('sv'); // YYYY-MM-DD theo giờ máy
    const today = s.today.day === day ? { requests: 0, hidden: 0, ...s.today } : { day, requests: 0, hidden: 0 };
    let fresh = 0; // số tin vừa báo, cộng vào badge trên icon
    if (m.requests !== null) {
      if (s.requests !== null && m.requests > s.requests && s.notify.requests) {
        await notify('requests', 'Threads', 'Có tin nhắn đang chờ mới từ người bạn chưa theo dõi');
        today.requests += m.requests - s.requests;
        fresh += m.requests - s.requests;
      }
      s.requests = m.requests;
    }
    // Đã ẩn: Threads chỉ cho biết số chưa xem, nên chỉ báo "có N tin mới", chưa có tên hay nội dung
    if (m.hidden !== null) {
      if (s.hidden !== null && m.hidden > s.hidden && s.notify.hidden) {
        const n = m.hidden - s.hidden;
        await notify('hidden', 'Threads', `Có ${n} tin nhắn mới bị Threads đưa vào Đã ẩn`);
        today.hidden += n;
        fresh += n;
      }
      s.hidden = m.hidden;
    }
    if (m.requests !== null || m.hidden !== null) s.countsAt = Date.now();
    // Tổng số theo folder. Mở trang của folder (lượt mới) thì đếm lại từ đầu, nên cuộc chat đã xoá sẽ tự mất.
    // Ở trang khác chỉ cộng thêm; thấy cuộc chat ở folder khác (vd. đã được chấp nhận) thì bỏ khỏi đếm.
    const PAGE = { PENDING: '/messages/requests', SPAM: '/messages/hidden' };
    for (const t of m.threads || []) for (const [f, b] of Object.entries(s.box)) {
      if (t.folder !== f) { b.ids = b.ids.filter((x) => x !== t.id); continue; }
      const own = m.page === PAGE[f];
      if (own && b.visit !== m.visit) { b.visit = m.visit; b.ids = []; }
      if (!b.ids.includes(t.id)) b.ids = [...b.ids, t.id].slice(-500);
      if (own) b.at = Date.now();
    }
    // Chẩn đoán số đếm: các trường *_metadata mới nhất, và số cuộc chat lớn nhất thấy được theo trang + folder
    const cd = s.countDiag;
    if (m.diag) {
      Object.assign(cd.meta, m.diag.meta);
      const pg = (cd.folders[m.page || '?'] ??= {});
      for (const [f, n] of Object.entries(m.diag.folders)) pg[f] = Math.max(pg[f] || 0, n);
    }
    await save({ me: s.me, requests: s.requests, hidden: s.hidden, countsAt: s.countsAt, countDiag: cd, box: s.box, today });
    if (fresh) await badge(s.unreadBadge + fresh);
  }

  chrome.runtime.onMessage.addListener((m, sender) => {
    if (sender.id !== chrome.runtime.id) return;
    if (m.kind === 'badge0') return void queue(() => badge(0));
    if (!sender.tab) return;
    if (m.kind === 'hello') return void chrome.tabs.update(sender.tab.id, { autoDiscardable: false }).catch(() => {});
    if (m.kind === 'data') return void queue(() => onData(m));
    if (m.kind === 'stat') return void queue(async () => {
      const { stats } = await load();
      stats[m.k] = (stats[m.k] || 0) + m.v;
      await save({ stats });
    });
    if (m.kind === 'sample') return void queue(async () => {
      const { samples } = await load();
      const j = JSON.stringify(m.shape);
      if (samples.length < 15 && !samples.some((x) => JSON.stringify(x) === j)) await save({ samples: [...samples, m.shape] });
    });
  });

  // Tải lại tab hộp thư đang chạy nền: số chưa xem của Tin chờ / Đã ẩn chỉ có khi trang tải hộp thư.
  chrome.alarms.onAlarm.addListener(() => queue(async () => {
    const s = await load();
    if (!s.minutes) return;
    const every = s.minutes;
    if (Date.now() - s.lastRefresh < every * 60000 - 5000) return;
    await save({ lastRefresh: Date.now() });
    for (const t of await chrome.tabs.query({ url: INBOX + '*' })) {
      const w = await chrome.windows.get(t.windowId);
      if (!(t.active && w.focused)) chrome.tabs.sendMessage(t.id, { kind: 'refresh' }).catch(() => {}); // không tải lại khi bạn đang xem
    }
  }));

  chrome.notifications.onClicked.addListener(async (id) => {
    chrome.notifications.clear(id);
    queue(() => badge(0));
    // Mở tab riêng để tab hộp thư vẫn nằm yên canh tin
    const url = id === 'requests' ? INBOX + '/requests' : id === 'hidden' ? INBOX + '/hidden' : INBOX;
    const tab = await chrome.tabs.create({ url });
    chrome.windows.update(tab.windowId, { focused: true });
  });
});
