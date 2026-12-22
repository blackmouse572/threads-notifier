import { tgCall, esc, TG_API } from '../lib/telegram.js';
import { encrypt } from '../lib/webpush.js';
import { RELAY, relayCall, newPair } from '../lib/relay.js';

export default defineBackground(() => {
  const INBOX = 'https://www.threads.com/messages';
  // Không báo tin ở Hộp thư: app Threads đã tự báo. Chỉ báo Tin chờ và Đã ẩn, là chỗ dễ bị sót.
  // notify: mục nào được báo (popup › Cài đặt). today: số tin đã báo trong ngày, hiện ở popup.
  // requests / hidden: số cuộc chat CHƯA XEM ở Tin chờ / Đã ẩn (unseen_badge_count, về 0 khi bạn đã mở mục đó).
  // box: TỔNG số cuộc chat đang nằm ở Tin chờ (PENDING) / Đã ẩn (SPAM). Chỉ có khi tab Threads mở trang của mục đó,
  // vì Threads chỉ tải danh sách lúc ấy. at = lần cuối thấy danh sách đó.
  const DEF = { me: null, requests: null, hidden: null, countsAt: 0, countDiag: { meta: {}, folders: {} }, box: { PENDING: { visit: '', ids: [], at: 0 }, SPAM: { visit: '', ids: [], at: 0 } }, stats: {}, samples: [], minutes: 5, lastRefresh: 0, unreadBadge: 0,
    // hiddenNames: mở Đã ẩn trong tab nền để lấy tên + nội dung. Mặc định tắt: việc mở trang có thể xoá dấu chưa xem
    // (cả trên điện thoại) và chưa rõ có làm người gửi thấy "đã xem" không.
    // desktop: thông báo góc màn hình. Telegram là kênh riêng (tg.on), hai kênh bật / tắt độc lập.
    notify: { requests: true, hidden: true, hiddenNames: false, desktop: true }, today: { day: '', requests: 0, hidden: 0 },
    // hiddenTs: thời điểm (timestamp_ms) của tin mới nhất đã thấy ở trang Đã ẩn, để không báo lại. Không lưu tên hay nội dung.
    // peekWait: chờ trang Đã ẩn tối đa bao lâu (ms) rồi mới báo kiểu chỉ có số. Không có trong popup, test đặt ngắn lại.
    hiddenTs: 0, peekWait: 30000,
    // Telegram (bot riêng của chủ shop): tg = { token, bot, chatId, on }. Token chỉ nằm ở storage.local, không vào chẩn đoán.
    // tgPair = { code, until, offset }: đang chờ /start <code> trong bot. tgErr = { text, at }: lỗi gửi gần nhất, không có nội dung tin.
    // tgApi: địa chỉ Bot API, test trỏ vào máy chủ giả.
    tg: null, tgPair: null, tgErr: null, tgApi: TG_API,
    // Điện thoại qua relay (Web Push): push = { id, secret, on, phone: { p256dh, auth } | null, gone, at }.
    // id + secret: mã ghép (secret chỉ ở đây và trong QR, relay chỉ giữ hash). phone: khoá công khai của điện thoại để mã hoá.
    // gone: điện thoại đã ngắt (dịch vụ push trả 404/410, hoặc ngắt từ điện thoại). at: lúc tạo mã ghép.
    // pushErr = { text, at }: lỗi gửi gần nhất, không có nội dung tin. beatAt: lần cuối báo "máy còn chạy" thành công.
    // relayApi: địa chỉ relay, test trỏ vào relay giả.
    push: null, pushErr: null, beatAt: 0, relayApi: RELAY };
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

  // Icon trên thanh công cụ: chấm đỏ khi Tin chờ + Đã ẩn (tổng số đang chờ, như popup) > 0, chấm tím khi không còn ai chờ.
  // Mục chưa từng mở (at = 0) chưa có số, tính là 0.
  let iconRed = null;
  async function updateIcon(box) {
    const n = Object.values(box).reduce((t, b) => t + (b.at ? b.ids.length : 0), 0);
    if ((n > 0) === iconRed) return;
    iconRed = n > 0;
    const set = iconRed ? 'icon-red-' : 'icon-';
    await chrome.action.setIcon({ path: { 16: set + '16.png', 32: set + '32.png', 48: set + '48.png' } }).catch(() => {});
  }
  // Service worker vừa chạy (mở máy, cài, tải lại): vẽ lại icon theo số đã lưu
  load().then((s) => updateIcon(s.box));


  // Trang mở khi bấm thông báo (và nút "Mở trên Threads" trong Telegram). hidden:<thread_fbid> mở thẳng cuộc chat đó
  const urlFor = (id) => id.startsWith('hidden:') ? INBOX + '/t/' + id.slice(7) : id === 'requests' ? INBOX + '/requests' : id === 'hidden' ? INBOX + '/hidden' : INBOX;

  // Nhãn trên thông báo điện thoại
  const labelFor = (id) => id === 'requests' ? 'Tin chờ' : id.startsWith('hidden') ? 'Đã ẩn' : '';

  // Mọi lần báo đi qua đây: hiện góc màn hình (nếu notify.desktop), gửi Telegram (nếu tg.on và đã kết nối)
  // và đẩy lên điện thoại (nếu push.on và đã ghép). html = nội dung tin Telegram (đã thoát chữ người dùng).
  // Telegram và điện thoại chạy ở hàng đợi riêng, không await: mạng chậm hay lỗi không làm trễ thông báo trên máy
  // hay phần còn lại của onData.
  async function notify(id, title, message, contextMessage, html) {
    const { notify: n, tg, push } = await load();
    if (html && tg?.on && tg.chatId) tgSend(tg, html, urlFor(id));
    if (push?.on && push.phone) pushSend({ t: title, b: message, l: labelFor(id), u: urlFor(id), tag: id });
    if (n.desktop) await chrome.notifications.create(id, { type: 'basic', iconUrl: 'icon.png', title, message, priority: 2, ...(contextMessage && { contextMessage }) });
  }
  const hiddenCount = (n) => notify('hidden', 'Threads', `Có ${n} tin nhắn mới bị Threads đưa vào Đã ẩn`, '', `🔒 <b>Đã ẩn</b>: có ${n} tin nhắn mới`);

  // ---- Telegram ----
  // Hai hàng đợi: sendQ cho tin báo, pairQ cho kết nối / gửi thử / ngắt. Không dùng chung với queue ở trên.
  let sendQ = Promise.resolve(), pairQ = Promise.resolve();
  const onPair = (fn) => { const r = pairQ.then(() => fn()); pairQ = r.catch((e) => console.error(e)); return r; };
  const api = async () => (await load()).tgApi || TG_API;
  const fail = (e) => save({ tgErr: { text: String(e.message || e).slice(0, 200), at: Date.now() } });
  // Gửi một tin; bị giới hạn (429) thì chờ retry_after (tối đa 60 giây) rồi thử lại đúng một lần. Lỗi khác chỉ ghi lại.
  function tgSend(tg, html, url) {
    const body = { chat_id: tg.chatId, text: html.slice(0, 4000), parse_mode: 'HTML', ...(url && { reply_markup: { inline_keyboard: [[{ text: 'Mở trên Threads', url }]] } }) };
    sendQ = sendQ.then(async () => {
      const base = await api();
      try {
        try { await tgCall(tg.token, 'sendMessage', body, { api: base }); }
        catch (e) {
          if (e.code !== 429) throw e;
          await new Promise((r) => setTimeout(r, Math.min(e.retry || 1, 60) * 1000));
          await tgCall(tg.token, 'sendMessage', body, { api: base });
        }
        if ((await load()).tgErr) await save({ tgErr: null }); // gửi được rồi thì bỏ lỗi cũ
      } catch (e) { await fail(e); }
    }).catch((e) => console.error(e));
    return sendQ;
  }

  // Kết nối, bước 1: kiểm tra token bằng getMe, lưu token + tên bot, tạo mã ghép và trả link t.me có mã đó.
  // Token sai thì không lưu gì, trả lời lỗi của Telegram.
  const PAIR_MS = 5 * 60000;
  async function tgSetToken(token) {
    token = String(token || '').trim();
    if (!token) return { error: 'Chưa dán mã bot' };
    let me;
    try { me = await tgCall(token, 'getMe', {}, { api: await api() }); } catch (e) { return { error: e.message }; }
    const code = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await save({ tg: { token, bot: me.username, chatId: null, on: true }, tgPair: { code, until: Date.now() + PAIR_MS, offset: 0 }, tgErr: null });
    return { link: `https://t.me/${me.username}?start=${code}` };
  }

  // Kết nối, bước 2: đọc getUpdates (không chờ, timeout 0) tìm "/start <code>". Thấy thì lưu chat.id, báo nhận các update
  // đã đọc (offset), gửi tin xác nhận. Không có Webhook nên service worker không tự nghe được: popup gọi bước này
  // mỗi 3 giây khi đang mở, và nhịp 1 phút (alarm tick) gọi tiếp sau khi popup đóng, tới khi hết 5 phút.
  // Mã ghép, offset nằm trong storage nên service worker bị tắt giữa chừng vẫn làm tiếp được.
  async function tgPoll() {
    const { tg, tgPair: p } = await load();
    if (!tg?.token || tg.chatId || !p) return;
    if (Date.now() > p.until) return save({ tg: null, tgPair: null }); // hết giờ, chưa ghép: bỏ token, phải kết nối lại
    const base = await api();
    let ups;
    try { ups = await tgCall(tg.token, 'getUpdates', { offset: p.offset, timeout: 0, allowed_updates: ['message'] }, { api: base }); }
    catch (e) { return fail(e); }
    if (!ups.length) return;
    const offset = Math.max(...ups.map((u) => u.update_id)) + 1;
    const hit = ups.find((u) => u.message?.text?.trim() === '/start ' + p.code && u.message.chat?.id != null);
    if (!hit) return save({ tgPair: { ...p, offset } }); // tin khác / mã sai: bỏ qua, lần sau không đọc lại
    const chatId = hit.message.chat.id;
    await save({ tg: { ...tg, chatId }, tgPair: null, tgErr: null });
    await tgCall(tg.token, 'getUpdates', { offset, timeout: 0 }, { api: base }).catch(() => {}); // báo Telegram đã nhận
    await tgCall(tg.token, 'sendMessage', { chat_id: chatId, text: 'Đã kết nối. Tin mới ở Tin chờ / Đã ẩn sẽ được gửi về đây.' }, { api: base }).catch(fail);
  }
  async function tgTest() {
    const { tg } = await load();
    if (!tg?.chatId) return { error: 'Chưa kết nối Telegram' };
    try { await tgCall(tg.token, 'sendMessage', { chat_id: tg.chatId, text: 'Gửi thử từ Báo tin Threads' }, { api: await api() }); }
    catch (e) { await fail(e); return { error: e.message }; }
    await save({ tgErr: null });
    return { ok: true };
  }
  const tgUnlink = async () => { await chrome.storage.local.remove(['tg', 'tgPair', 'tgErr']); return { ok: true }; };

  // ---- Điện thoại (Web Push qua relay) ----
  // Nội dung được mã hoá ở đây bằng p256dh / auth của điện thoại (lib/webpush.js), relay chỉ chuyển tiếp bản mã.
  // Hàng đợi riêng (pushQ), không await từ notify(). Lỗi ghi vào pushErr (không có nội dung), lần gửi được sau thì xoá.
  let pushQ = Promise.resolve(), pushCmdQ = Promise.resolve();
  const onPush = (fn) => { const r = pushCmdQ.then(() => fn()); pushCmdQ = r.catch((e) => console.error(e)); return r; };
  const relay = async () => (await load()).relayApi || RELAY;
  const pushFail = (text) => save({ pushErr: { text: String(text).slice(0, 200), at: Date.now() } });
  const GONE = 'Điện thoại đã ngắt kết nối. Ghép lại để nhận thông báo.';
  // Điện thoại không còn nhận được (gỡ quyền, xoá trang, bấm Ngắt trên điện thoại): giữ id để còn xoá trên relay, bỏ khoá điện thoại
  async function phoneGone() {
    const { push } = await load();
    if (push) await save({ push: { ...push, phone: null, gone: true } });
    await pushFail(GONE);
  }
  // Mã hoá rồi gửi một tin. Trả null nếu gửi được, hoặc lời báo lỗi.
  async function pushOne(msg) {
    const { push } = await load();
    if (!push?.phone) return 'Chưa ghép điện thoại';
    const m = { ...msg, b: String(msg.b || '').slice(0, 1000), t: String(msg.t || '').slice(0, 200) };
    let r;
    try { r = await relayCall(await relay(), push, 'POST', '/push', await encrypt(JSON.stringify(m), push.phone.p256dh, push.phone.auth)); }
    catch (e) { return e.message; }
    if (r.ok) return null;
    if (r.status === 410 || r.status === 404 || r.status === 403 || r.status === 409) { await phoneGone(); return GONE; }
    return `Relay lỗi HTTP ${r.status}`;
  }
  function pushSend(msg) {
    pushQ = pushQ.then(async () => {
      const e = await pushOne(msg);
      if (e) { if (e !== GONE) await pushFail(e); }
      else if ((await load()).pushErr) await save({ pushErr: null });
    }).catch((e) => console.error(e));
    return pushQ;
  }

  // Ghép, bước 1: tạo id + secret, đăng ký với relay. Popup vẽ QR tới <relay>/pair#id.secret. Mã cũ (nếu có) bị xoá trên relay.
  async function pushPair() {
    const base = await relay(), { push: old } = await load();
    if (old?.id) await relayCall(base, old, 'DELETE').catch(() => {});
    const p = newPair();
    let r;
    try { r = await relayCall(base, p, 'POST'); } catch (e) { return { error: e.message }; }
    if (!r.ok) return { error: `Relay lỗi HTTP ${r.status}` };
    await save({ push: { ...p, on: true, phone: null, gone: false, at: Date.now() }, pushErr: null, beatAt: 0 });
    return { ok: true };
  }
  // Ghép, bước 2: hỏi relay điện thoại đã bật thông báo chưa. Popup hỏi mỗi 3 giây khi đang mở, nhịp 1 phút hỏi tiếp trong 30 phút.
  // Có khoá điện thoại thì gửi tin xác nhận và bắt đầu báo "máy còn chạy".
  async function pushPoll() {
    const { push } = await load();
    if (!push?.id || push.phone || push.gone) return;
    let r;
    try { r = await relayCall(await relay(), push, 'GET'); } catch (e) { return pushFail(e.message); }
    if (r.status === 404 || r.status === 403) return save({ push: null, pushErr: { text: 'Mã ghép đã hết hiệu lực. Bấm Ghép điện thoại lại.', at: Date.now() } });
    if (!r.ok || !r.json?.phone) return;
    const { p256dh, auth } = r.json.phone;
    await save({ push: { ...push, phone: { p256dh, auth } }, pushErr: null });
    const e = await pushOne({ t: 'Đã ghép với máy tính', b: 'Tin mới ở Tin chờ / Đã ẩn sẽ hiện ở đây.', l: '', u: '', tag: 'paired' });
    if (e && e !== GONE) await pushFail(e);
    await beat();
  }
  async function pushTest() {
    const e = await pushOne({ t: 'Gửi thử từ Báo tin Threads', b: 'Thông báo trên điện thoại hoạt động bình thường', l: '', u: '', tag: 'test' });
    if (e) { if (e !== GONE) await pushFail(e); return { error: e }; }
    await save({ pushErr: null });
    return { ok: true };
  }
  async function pushUnlink() {
    const { push } = await load();
    if (push?.id) await relayCall(await relay(), push, 'DELETE').catch(() => {}); // relay xoá sạch; lỗi mạng thì vẫn quên ở máy này
    await chrome.storage.local.remove(['push', 'pushErr', 'beatAt']);
    return { ok: true };
  }
  // Công tắc điện thoại: tắt thì relay cũng thôi canh "máy ngừng" (không báo máy ngừng khi chủ quán đã tắt)
  async function pushSetOn(on) {
    const { push } = await load();
    if (!push) return { error: 'Chưa ghép điện thoại' };
    await save({ push: { ...push, on: !!on } });
    await beat();
    return { ok: true };
  }

  // Giờ:phút (kèm ngày/tháng nếu khác hôm nay), theo giờ máy
  const hm = (t) => {
    const d = new Date(t), s = d.toLocaleTimeString('vi', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? s : `${s} ${d.toLocaleDateString('vi', { day: '2-digit', month: '2-digit' })}`;
  };
  // Báo relay "máy còn chạy" (mỗi 5 phút, theo nhịp tick). Relay quá 10 phút không thấy thì tự báo điện thoại "Máy canh tin đã ngừng".
  // Relay trả down = lần beat cuối trước lần ngừng đó: máy chạy lại thì báo "chạy lại" lên điện thoại và Telegram.
  async function beat() {
    const { push } = await load();
    if (!push?.phone) return;
    let r;
    try { r = await relayCall(await relay(), push, 'POST', '/beat', { watch: !!push.on }); } catch { return; } // lỗi mạng: phút sau thử lại
    if (r.status === 404 || r.status === 403 || (r.ok && !r.json?.phone)) return phoneGone();
    if (!r.ok) return;
    await save({ beatAt: Date.now() });
    if (r.json.down) await resumed(r.json.down, Date.now());
  }
  async function resumed(from, to) {
    const { tg, push } = await load();
    const text = `Máy canh tin chạy lại (ngừng từ ${hm(from)} đến ${hm(to)})`;
    if (push?.on && push.phone) pushSend({ t: 'Máy canh tin chạy lại', b: `Đã ngừng từ ${hm(from)} đến ${hm(to)}`, l: '', u: '', tag: 'watchdog' });
    // Relay không có token Telegram nên không báo được "đã ngừng" qua Telegram lúc đó: gửi bù cả hai tin bây giờ
    if (tg?.on && tg.chatId) {
      tgSend(tg, `⚠️ Máy canh tin đã ngừng (không có tín hiệu từ ${hm(from)})`);
      tgSend(tg, `✅ ${esc(text)}`);
    }
  }

  // Đã ẩn: hộp thư chỉ cho biết số chưa xem. Khi số này tăng, mở trang Đã ẩn trong một tab nền (không đụng tab canh tin),
  // để hook đọc danh sách trang tự tải, rồi đóng tab và báo từng cuộc chat có tin mới: tên người gửi + nội dung.
  // Không có dữ liệu sau peekWait (chưa đăng nhập, trang khác kiểu, tab bị chặn) thì đóng tab và báo kiểu cũ "có N tin".
  // Mỗi lần chỉ một tab: số tăng tiếp khi tab đang mở thì chỉ cộng vào n.
  // peek trong bộ nhớ: { tab, n, since, until, got: thread -> tin cuối của người khác }. Bản sao không có tên / nội dung
  // nằm ở storage.session, để service worker bị tắt giữa chừng vẫn đóng được tab.
  let peek = null;
  const keep = (p) => chrome.storage.session.set({ peek: { tab: p.tab, n: p.n, since: p.since, until: p.until } });
  async function getPeek() {
    if (peek) return peek;
    const { peek: p } = await chrome.storage.session.get('peek');
    if (!p) return null;
    const me = (peek = { ...p, got: new Map() });
    me.timer = setTimeout(() => queue(() => peekEnd(me)), Math.max(0, p.until - Date.now()));
    return me;
  }
  async function peekStart(n, since) {
    const p = await getPeek();
    if (p) { p.n += n; return keep(p); }
    const { peekWait } = await load();
    // Mở cạnh tab canh tin (tab ghim) nếu có, ở chế độ nền để không giật màn hình
    const [w] = await chrome.tabs.query({ url: INBOX + '*', pinned: true });
    let tab;
    try { tab = await chrome.tabs.create({ url: INBOX + '/hidden', active: false, ...(w && { windowId: w.windowId }) }); }
    catch { return hiddenCount(n); }
    const me = (peek = { tab: tab.id, n, since, until: Date.now() + peekWait, got: new Map() });
    me.timer = setTimeout(() => queue(() => peekEnd(me)), peekWait);
    await keep(me);
  }
  async function peekEnd(which) {
    const p = await getPeek();
    if (!p || (which && which !== p)) return; // hẹn giờ của lượt cũ
    peek = null;
    clearTimeout(p.timer); clearTimeout(p.settle);
    await chrome.storage.session.remove('peek');
    chrome.tabs.remove(p.tab).catch(() => {});
    // Cuộc chat có tin mới = tin cuối của người khác, mới hơn since (lần báo trước, hoặc lần trước đọc được số chưa xem)
    const all = [...p.got.values()];
    const news = all.filter((x) => x.ts > p.since).sort((a, b) => b.ts - a.ts).slice(0, 5);
    if (all.length) { const { hiddenTs } = await load(); await save({ hiddenTs: Math.max(hiddenTs, ...all.map((x) => x.ts)) }); }
    if (!news.length) return hiddenCount(p.n);
    for (const x of news) {
      const name = x.name || 'Threads', text = x.text || 'Đã gửi một nội dung không phải chữ';
      await notify('hidden:' + x.thread, name, text, 'Đã ẩn', `🔒 <b>Đã ẩn</b> · <b>${esc(name)}</b>\n${esc(text)}`);
    }
  }
  // Bạn tự đóng tab đọc Đã ẩn thì báo luôn với những gì đã có
  chrome.tabs.onRemoved.addListener((id) => queue(async () => { const p = await getPeek(); if (p?.tab === id) await peekEnd(p); }));

  async function badge(n) {
    await save({ unreadBadge: n });
    chrome.action.setBadgeBackgroundColor({ color: '#d92d20' });
    chrome.action.setBadgeText({ text: n ? String(n) : '' });
  }

  async function onData(m, tabId) {
    const s = await load();
    if (m.me) s.me = m.me;
    // Dữ liệu từ tab đọc Đã ẩn: giữ tin cuối của từng cuộc chat SPAM. Danh sách có thể tới thành nhiều phần,
    // nên chờ thêm 2 giây sau phần cuối rồi mới báo.
    const p = await getPeek();
    const mine = p?.tab === tabId;
    if (mine) {
      for (const x of m.msgs || []) if (x.folder === 'SPAM' && x.thread && x.sender !== s.me) {
        const o = p.got.get(x.thread);
        if (!o || x.ts > o.ts) p.got.set(x.thread, x);
      }
      if (p.got.size) { clearTimeout(p.settle); p.settle = setTimeout(() => queue(() => peekEnd(p)), 2000); }
    }
    const day = new Date().toLocaleDateString('sv'); // YYYY-MM-DD theo giờ máy
    const today = s.today.day === day ? { requests: 0, hidden: 0, ...s.today } : { day, requests: 0, hidden: 0 };
    let fresh = 0; // số tin vừa báo, cộng vào badge trên icon
    // Số chưa xem chỉ lấy từ tab khác: mở trang Đã ẩn có thể làm số này về 0, hoặc không, nên không tin số từ tab đọc
    if (!mine && m.requests !== null) {
      if (s.requests !== null && m.requests > s.requests && s.notify.requests) {
        await notify('requests', 'Threads', 'Có tin nhắn đang chờ mới từ người bạn chưa theo dõi', '', '📨 <b>Tin chờ</b>: có tin nhắn mới từ người bạn chưa theo dõi');
        today.requests += m.requests - s.requests;
        fresh += m.requests - s.requests;
      }
      s.requests = m.requests;
    }
    // Đã ẩn: số tăng thì mở trang Đã ẩn để lấy tên và nội dung (peekStart). Tin mới phải sau lần trước đọc được số
    // (countsAt, trừ 1 phút cho lệch giờ) và sau tin đã báo gần nhất (hiddenTs).
    if (!mine && m.hidden !== null) {
      if (s.hidden !== null && m.hidden > s.hidden && s.notify.hidden) {
        const n = m.hidden - s.hidden;
        if (s.notify.hiddenNames) await peekStart(n, Math.max(s.hiddenTs, s.countsAt - 60000));
        else await hiddenCount(n);
        today.hidden += n;
        fresh += n;
      }
      s.hidden = m.hidden;
    }
    if (!mine && (m.requests !== null || m.hidden !== null)) s.countsAt = Date.now();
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
      // Chưa đọc ở Đã ẩn / Tin chờ, mỗi lần danh sách tải: giữ 10 lần gần nhất kèm giờ (chỉ số, không tên hay ID)
      for (const f of ['SPAM', 'PENDING']) if (m.diag.folders[f])
        cd.unread = [...(cd.unread || []), { at: new Date().toLocaleTimeString('sv'), page: m.page, f, total: m.diag.folders[f], unread: m.diag.unread?.[f] || 0 }].slice(-10);
    }
    await save({ me: s.me, requests: s.requests, hidden: s.hidden, countsAt: s.countsAt, countDiag: cd, box: s.box, today });
    await updateIcon(s.box);
    if (fresh) await badge(s.unreadBadge + fresh);
  }

  // Lệnh Telegram chỉ nhận từ trang của extension (popup), không từ content script trong tab Threads.
  // Xét theo địa chỉ trang gửi, vì popup mở thành tab (vd. trong test) cũng có sender.tab.
  const TG = { tgSetToken: (m) => tgSetToken(m.token), tgPoll: () => tgPoll().then(() => ({ ok: true })), tgTest, tgUnlink };
  const PUSH = { pushPair, pushPoll: () => pushPoll().then(() => ({ ok: true })), pushTest, pushUnlink, pushSetOn: (m) => pushSetOn(m.on) };
  const ours = (sender) => sender.url?.startsWith(chrome.runtime.getURL(''));
  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return;
    if (m.kind === 'badge0') return void queue(() => badge(0));
    if (TG[m.kind] && ours(sender)) {
      onPair(() => TG[m.kind](m)).then(reply, (e) => reply({ error: String(e.message || e) }));
      return true; // trả lời sau (bất đồng bộ)
    }
    if (PUSH[m.kind] && ours(sender)) {
      onPush(() => PUSH[m.kind](m)).then(reply, (e) => reply({ error: String(e.message || e) }));
      return true;
    }
    if (!sender.tab) return;
    if (m.kind === 'hello') return void chrome.tabs.update(sender.tab.id, { autoDiscardable: false }).catch(() => {});
    if (m.kind === 'data') return void queue(() => onData(m, sender.tab.id));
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
    await getPeek(); // service worker vừa khởi động lại: hẹn lại giờ đóng tab đọc Đã ẩn còn sót
    const s = await load();
    if (s.tgPair) onPair(tgPoll); // đang chờ /start trong Telegram: đọc tiếp kể cả khi popup đã đóng (không chờ ở đây)
    // Điện thoại: đang chờ quét QR (trong 30 phút) thì hỏi relay; đã ghép thì báo "máy còn chạy" mỗi 5 phút. Không chờ ở đây.
    const p = s.push;
    if (p?.id && !p.phone && !p.gone && Date.now() - p.at < 30 * 60000) onPush(pushPoll);
    if (p?.phone && Date.now() - s.beatAt >= 5 * 60000 - 5000) onPush(beat);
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
    const tab = await chrome.tabs.create({ url: urlFor(id) });
    chrome.windows.update(tab.windowId, { focused: true });
  });
});
