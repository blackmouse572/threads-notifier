import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { Button, Card, Chip, Description, Input, Label, ListBox, Select, Separator, Switch, TextField } from '@heroui/react';
import { Check, Gear, TriangleExclamation, Xmark } from '@gravity-ui/icons';
import { encode } from 'uqr';
import DevTools from './DevTools';
import { RELAY, pairLink } from '../../lib/relay.js';

const INBOX = 'https://www.threads.com/messages';

type Notify = { requests: boolean; hidden: boolean; hiddenNames: boolean; desktop: boolean };
// Bot Telegram riêng của chủ shop. Token chỉ dùng để gọi Bot API, không đưa vào chẩn đoán.
type Tg = { token: string; bot: string; chatId: number | null; on: boolean };
// Điện thoại qua relay (Web Push). secret chỉ dùng cho QR và gọi relay, không đưa vào chẩn đoán.
type Push = { id: string; secret: string; on: boolean; phone: { p256dh: string; auth: string } | null; gone?: boolean; at: number };
type Stored = {
  me: string | null;
  stats: Record<string, number>;
  samples: unknown[];
  notify: Notify;
  minutes: number; // tab Threads tải lại sau mỗi bấy nhiêu phút
  requests: number | null; // chưa xem ở Tin chờ
  hidden: number | null; // chưa xem ở Đã ẩn
  countsAt: number;
  countDiag: unknown;
  box: Record<'PENDING' | 'SPAM', { ids: string[]; at: number }>; // tổng số ở Tin chờ / Đã ẩn
  today: { day: string; requests: number; hidden?: number };
  tg: Tg | null;
  tgPair: { code: string; until: number } | null; // đang chờ bấm Start trong bot
  tgErr: { text: string; at: number } | null; // lỗi gửi Telegram gần nhất
  push: Push | null;
  pushErr: { text: string; at: number } | null; // lỗi gửi lên điện thoại gần nhất
  relayApi: string; // địa chỉ relay (test trỏ vào relay giả)
};
const EVERY = [3, 5, 10, 15, 30]; // các mức chọn được; không cho dưới 3 phút để khỏi tải lại dồn dập
const DEF: Stored = {
  me: null,
  stats: {},
  samples: [],
  notify: { requests: true, hidden: true, hiddenNames: false, desktop: true },
  minutes: 5,
  requests: null,
  hidden: null,
  countsAt: 0,
  countDiag: null,
  box: { PENDING: { ids: [], at: 0 }, SPAM: { ids: [], at: 0 } },
  today: { day: '', requests: 0, hidden: 0 },
  tg: null,
  tgPair: null,
  tgErr: null,
  push: null,
  pushErr: null,
  relayApi: RELAY,
};

// Thiết kế: https://doop.design/c/pi4EMFDpxF (Popup · Đang canh / Bị đăng xuất / Cài đặt)
export default function App() {
  const [s, setS] = useState<Stored | null>(null);
  const [tab, setTab] = useState<Browser.tabs.Tab | null | undefined>(undefined);
  const [view, setView] = useState<'home' | 'settings'>('home');

  useEffect(() => {
    browser.runtime.sendMessage({ kind: 'badge0' });
    (async () => {
      const st = (await browser.storage.local.get(DEF)) as Stored;
      setS({ ...st, notify: { ...DEF.notify, ...st.notify } }); // bản cũ chưa có notify.hidden
      setTab((await browser.tabs.query({ url: INBOX + '*' }))[0] ?? null);
    })();
    // Số đếm đổi khi tab Threads tải lại hộp thư: cập nhật luôn nếu popup đang mở
    const onChange = (c: Record<string, Browser.storage.StorageChange>) =>
      // Khoá bị xoá (vd. ngắt Telegram) thì về giá trị mặc định
      setS((p) => p && { ...p, ...Object.fromEntries(Object.entries(c).filter(([k]) => k in DEF).map(([k, v]) => [k, v.newValue ?? DEF[k as keyof Stored]])) });
    browser.storage.local.onChanged.addListener(onChange);
    return () => browser.storage.local.onChanged.removeListener(onChange);
  }, []);

  if (!s || tab === undefined) return null;

  const setNotify = (k: keyof Notify, v: boolean) => {
    const notify = { ...s.notify, [k]: v };
    browser.storage.local.set({ notify });
    setS({ ...s, notify });
  };

  const setMinutes = (minutes: number) => {
    browser.storage.local.set({ minutes }); // nền đọc lại mỗi phút nên có hiệu lực ngay, không cần khởi động lại
    setS({ ...s, minutes });
  };

  return (
    <main className="flex flex-col gap-4 p-4">
      <Header settings={view === 'settings'} toggle={() => setView(view === 'home' ? 'settings' : 'home')} />
      {/* Hai trang nằm chồng lên nhau và trượt qua lại; trang đang ẩn được đánh dấu inert để không bấm hay Tab vào được */}
      <div className="t-page-slide" data-page={view === 'home' ? '1' : '2'}>
        <section className="t-page flex flex-col gap-4" data-page-id="1" inert={view !== 'home'}>
          <Status s={s} tab={tab} />
          {tab && s.me && <Unseen s={s} />}
          {tab && s.me && <Today s={s} />}
        </section>
        <section className="t-page flex flex-col gap-4" data-page-id="2" inert={view !== 'settings'}>
          <Settings s={s} setNotify={setNotify} setMinutes={setMinutes} />
        </section>
      </div>
      <footer className="border-t border-border pt-3 text-center text-xs text-muted">
        <p>Credit by Jaden Nguyen</p>
        <p>
          <a href="https://ecbot.dev" target="_blank" rel="noreferrer" className="font-medium text-foreground underline-offset-2 hover:underline">
            ecbot.dev
          </a>{' '}
          - an AI sales assistant that answers your shop's inbox
        </p>
      </footer>
    </main>
  );
}

function Header({ settings, toggle }: { settings: boolean; toggle: () => void }) {
  return (
    <header className="flex items-center gap-2.5">
      <img src="/icon.png" alt="" className="size-7 rounded-lg" />
      <h1 className="flex-1 font-display text-base font-semibold">
        <SwapText text={settings ? 'Cài đặt' : 'Báo tin Threads'} />
      </h1>
      <Button isIconOnly size="sm" variant="ghost" aria-label={settings ? 'Đóng' : 'Cài đặt'} onPress={toggle} className="-me-1.5">
        <span className="t-icon-swap" data-state={settings ? 'b' : 'a'}>
          <span className="t-icon grid" data-icon="a"><Gear /></span>
          <span className="t-icon grid" data-icon="b"><Xmark /></span>
        </span>
      </Button>
    </header>
  );
}

// Chữ cũ bay lên mờ đi, chữ mới đi lên từ dưới (transitions.dev · Text states swap)
function SwapText({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(text);
  useEffect(() => {
    const el = ref.current;
    if (!el || text === shown) return;
    const dur = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--text-swap-dur')) || 150;
    el.classList.add('is-exit');
    const t = setTimeout(() => {
      flushSync(() => setShown(text));
      el.classList.remove('is-exit');
      el.classList.add('is-enter-start');
      void el.offsetHeight; // reflow để chữ mới có chuyển động
      el.classList.remove('is-enter-start');
    }, dur);
    return () => clearTimeout(t);
  }, [text]);
  return <span ref={ref} className="t-text-swap">{shown}</span>;
}

function Status({ s, tab }: { s: Stored; tab: Browser.tabs.Tab | null }) {
  // Ba trạng thái, mỗi trạng thái một việc cần làm (hoặc không cần làm gì)
  const st = !tab
    ? {
        tone: 'warning' as const,
        icon: <TriangleExclamation />,
        title: 'Chưa canh tin',
        text: 'Cần một tab Threads mở sẵn trên máy này. Tab sẽ được ghim để khỏi đóng nhầm.',
        action: { label: 'Mở tab canh tin', run: () => browser.tabs.create({ url: INBOX, pinned: true }) },
      }
    : !s.me
      ? {
          tone: 'danger' as const,
          icon: <TriangleExclamation />,
          title: 'Chưa đọc được hộp thư',
          text: 'Có thể Threads đã đăng xuất. Mở tab Threads để đăng nhập lại.',
          action: {
            label: 'Mở tab Threads',
            run: async () => {
              await browser.tabs.update(tab.id!, { active: true });
              await browser.windows.update(tab.windowId!, { focused: true });
            },
          },
        }
      : {
          tone: 'success' as const,
          icon: <Check />,
          title: 'Đang canh tin',
          text: 'Khách mới rơi vào Tin chờ hoặc Đã ẩn sẽ hiện thông báo trên máy này.',
          action: null,
        };

  // Mở popup: icon, tiêu đề, mô tả, nút lần lượt hiện lên (transitions.dev · Texts reveal)
  const reveal = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = reveal.current!;
    void el.offsetHeight;
    el.classList.add('is-shown');
  }, []);

  const soft = { success: 'bg-success-soft text-success-soft-foreground', warning: 'bg-warning-soft text-warning-soft-foreground', danger: 'bg-danger-soft text-danger-soft-foreground' }[st.tone];

  return (
    <Card ref={reveal} className="t-stagger items-center gap-1 px-4 py-5 text-center">
      <span className={`t-stagger-line mb-2 grid size-11 place-items-center rounded-full [&_svg]:size-5 ${soft}`}>{st.icon}</span>
      <Card.Header className="items-center">
        <Card.Title className="t-stagger-line t-stagger-line--2 font-display text-base font-semibold">
          {/* Đang canh: tiêu đề có dải sáng chạy qua, cho thấy extension vẫn đang làm việc */}
          {st.tone === 'success' ? <span className="t-shimmer" data-text={st.title}>{st.title}</span> : st.title}
        </Card.Title>
        <Card.Description id="st" className="t-stagger-line t-stagger-line--3 text-balance">{st.text}</Card.Description>
      </Card.Header>
      {st.action && (
        <Card.Footer className="t-stagger-line t-stagger-line--4 mt-3 w-full">
          <Button fullWidth onPress={st.action.run}>{st.action.label}</Button>
        </Card.Footer>
      )}
    </Card>
  );
}

function Unseen({ s }: { s: Stored }) {
  // Tổng số chỉ có sau khi tab Threads đã mở trang của mục đó; trước đó hiện "–"
  const ats = [s.box.PENDING.at, s.box.SPAM.at].filter(Boolean);
  const at = ats.length ? new Date(Math.min(...ats)).toLocaleTimeString('vi', { hour: '2-digit', minute: '2-digit' }) : '';
  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="flex justify-between px-1 text-xs font-medium text-muted">
        <span>Đang chờ trả lời</span>
        {at && <span>cập nhật {at}</span>}
      </h2>
      <Card className="flex-row gap-0 overflow-hidden p-0">
        <Count box={s.box.PENDING} unseen={s.requests} label="Tin chờ" path="/requests" />
        <Separator orientation="vertical" className="my-3" />
        <Count box={s.box.SPAM} unseen={s.hidden} label="Đã ẩn" path="/hidden" />
      </Card>
    </section>
  );
}

function Count({ box, unseen, label, path }: { box: { ids: string[]; at: number }; unseen: number | null; label: string; path: string }) {
  const n = box.at ? box.ids.length : null;
  // Mở tab riêng để tab canh tin vẫn ở hộp thư. Trang mở ra cũng làm số này được cập nhật.
  const open = async () => {
    const t = await browser.tabs.create({ url: INBOX + path });
    await browser.windows.update(t.windowId!, { focused: true });
  };
  return (
    <button
      type="button"
      onClick={open}
      aria-label={`Mở ${label} trên Threads`}
      className="flex flex-1 cursor-pointer flex-col items-center gap-0.5 py-3 transition-colors duration-150 hover:bg-default/40 active:bg-default/60"
    >
      <span className={`font-display text-2xl font-semibold tabular-nums ${n ? '' : 'text-muted'}`}>{n === null ? '–' : <SubtleNumber n={n} />}</span>
      <span className="text-xs text-muted">{label}</span>
      {n === null ? (
        <span className="text-xs text-muted">chưa mở</span>
      ) : unseen ? (
        <span className="text-xs font-medium text-warning-soft-foreground">{unseen} mới</span>
      ) : null}
    </button>
  );
}

// transitions.dev · Number subtle change. Mở popup: các chữ số đi lên vào chỗ.
// Khi số đổi lúc popup đang mở: chỉ chữ số thay đổi chuyển động, đi lên khi tăng, đi xuống khi giảm.
function SubtleNumber({ n }: { n: number }) {
  const r = useRef<{ n: number; prev: number | null; k: number }>({ n, prev: null, k: 0 });
  if (r.current.n !== n) r.current = { n, prev: r.current.n, k: r.current.k + 1 };
  const { prev, k } = r.current;
  const str = String(n);
  const old = prev === null ? '' : String(prev);
  const same = old.length === str.length;
  return (
    // key đổi mỗi lần số đổi: React dựng lại phần tử nên animation chạy lại
    <span key={k} className="t-subtle-number is-animating" style={{ '--subtle-dir': prev === null || n >= prev ? 1 : -1 } as CSSProperties} aria-label={str}>
      {[...str].map((ch, i) =>
        same && old[i] === ch ? (
          ch
        ) : (
          <span key={i} className="t-subtle-slot">
            {same && <span className="t-subtle-old" aria-hidden="true">{old[i]}</span>}
            <span className="t-subtle-new">{ch}</span>
          </span>
        ),
      )}
    </span>
  );
}

function Today({ s }: { s: Stored }) {
  const t = s.today.day === new Date().toLocaleDateString('sv') ? { hidden: 0, ...s.today } : { requests: 0, hidden: 0 };
  return (
    <section className="flex items-center justify-between px-1 text-sm">
      <span className="text-muted">Hôm nay đã báo</span>
      {t.requests + t.hidden === 0 ? (
        <span className="text-muted">chưa có tin</span>
      ) : (
        <span className="flex gap-1.5">
          {t.requests > 0 && <Chip color="warning" variant="soft">{t.requests} Tin chờ</Chip>}
          {t.hidden > 0 && <Chip color="warning" variant="soft">{t.hidden} Đã ẩn</Chip>}
        </span>
      )}
    </section>
  );
}

function Settings({ s, setNotify, setMinutes }: { s: Stored; setNotify: (k: keyof Notify, v: boolean) => void; setMinutes: (m: number) => void }) {
  const [sent, setSent] = useState(false);
  const [copied, setCopied] = useState(false);

  const test = async () => {
    await browser.notifications.create({ type: 'basic', iconUrl: 'icon.png', title: 'Báo tin Threads', message: 'Thông báo hoạt động bình thường' });
    setSent(true);
  };
  const copyDiag = async () => {
    // Chỉ có số đếm và tên trường, không có ID, tên người hay nội dung.
    // Điện thoại: chỉ đã ghép / đang bật, không có id, secret hay khoá của điện thoại
    await navigator.clipboard.writeText(
      // Telegram: chỉ cho biết đã kết nối / đang bật, không có token, tên bot hay chat id
      JSON.stringify({ v: browser.runtime.getManifest().version, meKnown: !!s.me, notify: s.notify, tg: { paired: !!s.tg?.chatId, on: !!s.tg?.on }, push: { paired: !!s.push?.phone, on: !!s.push?.on }, counts: { requests: s.requests, hidden: s.hidden, pending: s.box.PENDING.ids.length, spam: s.box.SPAM.ids.length }, countDiag: s.countDiag, stats: s.stats, samples: s.samples }, null, 1),
    );
    setCopied(true);
  };

  // Giá trị lưu không nằm trong danh sách (sửa tay, bản cũ, 0 = tắt) thì hiển thị mức gần nhất;
  // chỉ khi người dùng chọn lại mới ghi đè, nên không tự đổi cài đặt cũ.
  const shown = EVERY.reduce((a, b) => (Math.abs(b - s.minutes) < Math.abs(a - s.minutes) ? b : a));

  return (
    <>
      <section className="flex flex-col gap-1.5">
        <h2 className="px-1 text-xs font-medium text-muted">Báo những tin</h2>
        <Card className="gap-0 overflow-hidden p-0">
          <Row label="Tin chờ" detail="Người lạ nhắn lần đầu" on={s.notify.requests} set={(v) => setNotify('requests', v)} />
          <Separator className="mx-4 w-auto" />
          <Row label="Đã ẩn" detail="Threads tự ẩn, dễ bị sót" on={s.notify.hidden} set={(v) => setNotify('hidden', v)} />
          <Separator className="mx-4 w-auto" />
          {/* Tắt sẵn: mở Đã ẩn có thể xoá dấu "chưa xem" (cả trên điện thoại), chưa rõ người gửi có thấy "đã xem" không */}
          <Row
            label="Kèm tên và nội dung"
            detail="Mở Đã ẩn ngầm để đọc. Dấu chưa xem của Đã ẩn sẽ mất"
            on={s.notify.hiddenNames}
            set={(v) => setNotify('hiddenNames', v)}
            disabled={!s.notify.hidden}
          />
          <Separator className="mx-4 w-auto" />
          {/* Kênh báo trên máy này; Telegram có công tắc riêng ở dưới, hai kênh độc lập */}
          <Row label="Trên máy tính" detail="Thông báo góc màn hình" on={s.notify.desktop} set={(v) => setNotify('desktop', v)} />
        </Card>
      </section>
      <section className="flex flex-col gap-1.5">
        <h2 className="px-1 text-xs font-medium text-muted">Gửi về điện thoại</h2>
        <Phone s={s} />
        <Telegram s={s} />
      </section>
      <section className="flex flex-col gap-1.5">
        <h2 className="px-1 text-xs font-medium text-muted">Tải lại tab Threads</h2>
        <Card className="gap-0 overflow-hidden p-0">
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <span className="flex flex-col">
              <span className="text-sm font-medium">Kiểm tra mỗi</span>
              <Description>Tải lại tab Threads để xem có khách mới</Description>
            </span>
            <Select aria-label="Kiểm tra mỗi" variant="secondary" className="w-24 shrink-0" value={shown} onChange={(v) => setMinutes(Number(v))}>
              <Select.Trigger>
                <Select.Value />
                <Select.Indicator />
              </Select.Trigger>
              <Select.Popover>
                <ListBox>
                  {EVERY.map((m) => (
                    <ListBox.Item key={m} id={m} textValue={`${m} phút`}>
                      {m} phút
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
                </ListBox>
              </Select.Popover>
            </Select>
          </div>
        </Card>
      </section>
      <div className="flex flex-col items-center gap-2">
        <Button fullWidth variant="tertiary" onPress={test}><SwapText text={sent ? 'Đã gửi, xem góc màn hình' : 'Gửi thử thông báo'} /></Button>
        <Button size="sm" variant="ghost" onPress={copyDiag}><SwapText text={copied ? 'Đã sao chép' : 'Sao chép chẩn đoán'} /></Button>
      </div>
      {/* Bản build thật: import.meta.env.DEV là false nên Vite bỏ hẳn phần này */}
      {import.meta.env.DEV && <DevTools />}
    </>
  );
}

// Gửi về điện thoại qua bot Telegram của chủ shop. Ba trạng thái: chưa kết nối (dán token) → chờ bấm Start → đã kết nối.
// Mọi lệnh gọi qua nền (background.js), popup chỉ đọc storage; chatId tới thì storage.onChanged cập nhật giao diện.
function Telegram({ s }: { s: Stored }) {
  const [token, setToken] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const ask = (m: Record<string, unknown>) => browser.runtime.sendMessage(m) as Promise<{ error?: string; link?: string } | undefined>;
  const paired = !!s.tg?.chatId;
  const pairing = !paired && !!s.tg?.token && !!s.tgPair && s.tgPair.until > Date.now();
  const link = pairing ? `https://t.me/${s.tg!.bot}?start=${s.tgPair!.code}` : '';

  // Đang chờ Start: hỏi nền mỗi 3 giây (nền không tự nghe được Telegram). Popup đóng thì nhịp 1 phút ở nền làm tiếp.
  useEffect(() => {
    if (!pairing) return;
    void ask({ kind: 'tgPoll' });
    const t = setInterval(() => void ask({ kind: 'tgPoll' }), 3000);
    return () => clearInterval(t);
  }, [pairing]);

  const connect = async () => {
    setBusy(true);
    setErr('');
    const r = await ask({ kind: 'tgSetToken', token });
    setBusy(false);
    if (r?.error) return setErr(r.error);
    setToken('');
  };
  const test = async () => setSent(!(await ask({ kind: 'tgTest' }))?.error);
  const unlink = () => void ask({ kind: 'tgUnlink' });
  const setOn = (on: boolean) => void browser.storage.local.set({ tg: { ...s.tg!, on } });

  return (
    <Card className="gap-0 overflow-hidden p-0">
      {paired ? (
        <>
          <Row label="Telegram" detail={'@' + s.tg!.bot} on={s.tg!.on} set={setOn} />
          <Separator className="mx-4 w-auto" />
          <div className="flex flex-col gap-2 px-4 py-3">
            <div className="flex gap-2">
              <Button size="sm" variant="tertiary" className="flex-1" onPress={test}><SwapText text={sent ? 'Đã gửi, xem Telegram' : 'Gửi thử'} /></Button>
              <Button size="sm" variant="ghost" onPress={unlink}>Ngắt kết nối</Button>
            </div>
            {s.tgErr && (
              <p id="tg-err" className="text-xs text-danger">
                Lỗi gửi lúc {new Date(s.tgErr.at).toLocaleTimeString('vi', { hour: '2-digit', minute: '2-digit' })}: {s.tgErr.text}
              </p>
            )}
          </div>
        </>
      ) : pairing ? (
        <div className="flex flex-col gap-2 px-4 py-3">
          <Button fullWidth onPress={() => void browser.tabs.create({ url: link })}>Mở bot trên Telegram</Button>
          <Description id="tg-hint">Bấm Start trong Telegram. Trang này sẽ tự cập nhật.</Description>
          {s.tgErr && <p className="text-xs text-danger">{s.tgErr.text}</p>}
          <Button size="sm" variant="ghost" className="self-center" onPress={unlink}>Huỷ</Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2 px-4 py-3">
          <span className="flex flex-col">
            <span className="text-sm font-medium">Telegram</span>
            <Description>Tạo bot với @BotFather trên Telegram, dán mã bot vào đây</Description>
          </span>
          <div className="flex gap-2">
            <TextField aria-label="Mã bot Telegram" value={token} onChange={setToken} isInvalid={!!err} className="min-w-0 flex-1">
              <Input id="tg-token" variant="secondary" placeholder="123456:ABC..." autoComplete="off" spellCheck={false} />
            </TextField>
            <Button onPress={connect} isPending={busy} isDisabled={!token.trim()}>Kết nối</Button>
          </div>
          {err && <p id="tg-err" className="text-xs text-danger">{err}</p>}
        </div>
      )}
    </Card>
  );
}

const hhmm = (t: number) => new Date(t).toLocaleTimeString('vi', { hour: '2-digit', minute: '2-digit' });

// Thông báo đẩy lên điện thoại qua relay. Bốn trạng thái: chưa ghép → chờ quét QR → đã ghép (công tắc, gửi thử, ngắt) → điện thoại đã ngắt.
// Mọi lệnh gọi qua nền; khoá điện thoại tới thì storage.onChanged cập nhật giao diện.
function Phone({ s }: { s: Stored }) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const ask = (m: Record<string, unknown>) => browser.runtime.sendMessage(m) as Promise<{ error?: string } | undefined>;
  const p = s.push;
  const paired = !!p?.phone;
  const waiting = !!p?.id && !p.phone && !p.gone;

  // Đang chờ điện thoại quét QR: hỏi nền mỗi 3 giây. Popup đóng thì nhịp 1 phút ở nền hỏi tiếp (trong 30 phút).
  useEffect(() => {
    if (!waiting) return;
    void ask({ kind: 'pushPoll' });
    const t = setInterval(() => void ask({ kind: 'pushPoll' }), 3000);
    return () => clearInterval(t);
  }, [waiting]);

  const pair = async () => {
    setBusy(true);
    setErr('');
    const r = await ask({ kind: 'pushPair' });
    setBusy(false);
    if (r?.error) setErr(r.error);
  };
  const test = async () => setSent(!(await ask({ kind: 'pushTest' }))?.error);
  const unlink = () => void ask({ kind: 'pushUnlink' });
  const lastErr = s.pushErr && (
    <p id="push-err" className="text-xs text-danger">
      Lỗi gửi lúc {hhmm(s.pushErr.at)}: {s.pushErr.text}
    </p>
  );

  return (
    <Card className="gap-0 overflow-hidden p-0">
      {paired ? (
        <>
          <Row label="Điện thoại" detail="Thông báo đẩy" on={p!.on} set={(on) => void ask({ kind: 'pushSetOn', on })} />
          <Separator className="mx-4 w-auto" />
          <div className="flex flex-col gap-2 px-4 py-3">
            <div className="flex gap-2">
              <Button size="sm" variant="tertiary" className="flex-1" onPress={test}><SwapText text={sent ? 'Đã gửi' : 'Gửi thử'} /></Button>
              <Button size="sm" variant="ghost" onPress={unlink}>Ngắt kết nối</Button>
            </div>
            {lastErr}
          </div>
        </>
      ) : waiting ? (
        <div className="flex flex-col items-center gap-2 px-4 py-3 text-center">
          <span className="self-start text-sm font-medium">Điện thoại (thông báo đẩy)</span>
          <Qr text={pairLink(s.relayApi || RELAY, p!)} />
          <Description id="push-hint" className="text-balance">
            Quét mã bằng camera điện thoại, mở trang và bấm Bật thông báo. iPhone: mở bằng Safari, Chia sẻ › Thêm vào MH chính.
          </Description>
          {s.pushErr && <p id="push-err" className="text-xs text-danger">{s.pushErr.text}</p>}
          <Button size="sm" variant="ghost" onPress={unlink}>Huỷ</Button>
        </div>
      ) : (
        <div className="flex flex-col gap-2 px-4 py-3">
          <span className="flex flex-col">
            <span className="text-sm font-medium">Điện thoại (thông báo đẩy)</span>
            <Description>
              {p?.gone ? 'Điện thoại đã ngắt kết nối. Ghép lại để nhận thông báo.' : 'Báo thẳng lên màn hình khoá, kể cả khi máy tính ngừng canh. Nội dung được mã hoá.'}
            </Description>
          </span>
          <Button fullWidth onPress={pair} isPending={busy}>{p?.gone ? 'Ghép lại' : 'Ghép điện thoại'}</Button>
          {err ? <p id="push-err" className="text-xs text-danger">{err}</p> : !p?.gone && s.pushErr && <p id="push-err" className="text-xs text-danger">{s.pushErr.text}</p>}
          {p?.gone && <Button size="sm" variant="ghost" className="self-center" onPress={unlink}>Bỏ</Button>}
        </div>
      )}
    </Card>
  );
}

// Mã QR vẽ ngay trong popup (thư viện uqr), không gọi dịch vụ QR bên ngoài: link có secret ghép cặp.
function Qr({ text }: { text: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 2 });
  let d = '';
  data.forEach((row, y) => row.forEach((on, x) => { if (on) d += `M${x} ${y}h1v1h-1z`; }));
  return (
    <svg id="push-qr" role="img" aria-label="Mã QR ghép điện thoại" viewBox={`0 0 ${size} ${size}`} className="size-48 rounded-lg bg-white p-1" shapeRendering="crispEdges">
      <path d={d} fill="#18181b" />
    </svg>
  );
}

function Row({ label, detail, on, set, disabled }: { label: string; detail: string; on: boolean; set: (v: boolean) => void; disabled?: boolean }) {
  // Cả hàng (kể cả phần lề) là vùng bấm: lề nằm trên Switch.Content (thẻ label), không nằm trên Card
  return (
    <Switch isSelected={on} onChange={set} isDisabled={disabled} className="w-full">
      <Switch.Content className="w-full justify-between px-4 py-3 transition-colors duration-150 hover:bg-default/40 data-[pressed=true]:bg-default/60">
        <span className="flex flex-col">
          <Label>{label}</Label>
          <Description>{detail}</Description>
        </span>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  );
}
