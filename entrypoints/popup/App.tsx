import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { flushSync } from 'react-dom';
import { Button, Card, Chip, Description, Label, ListBox, Select, Separator, Switch } from '@heroui/react';
import { Check, Gear, TriangleExclamation, Xmark } from '@gravity-ui/icons';
import DevTools from './DevTools';

const INBOX = 'https://www.threads.com/messages';

type Notify = { requests: boolean; hidden: boolean; hiddenNames: boolean };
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
};
const EVERY = [3, 5, 10, 15, 30]; // các mức chọn được; không cho dưới 3 phút để khỏi tải lại dồn dập
const DEF: Stored = {
  me: null,
  stats: {},
  samples: [],
  notify: { requests: true, hidden: true, hiddenNames: false },
  minutes: 5,
  requests: null,
  hidden: null,
  countsAt: 0,
  countDiag: null,
  box: { PENDING: { ids: [], at: 0 }, SPAM: { ids: [], at: 0 } },
  today: { day: '', requests: 0, hidden: 0 },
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
      setS((p) => p && { ...p, ...Object.fromEntries(Object.entries(c).filter(([k]) => k in DEF).map(([k, v]) => [k, v.newValue])) });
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
    // Chỉ có số đếm và tên trường, không có ID, tên người hay nội dung
    await navigator.clipboard.writeText(
      JSON.stringify({ v: browser.runtime.getManifest().version, meKnown: !!s.me, notify: s.notify, counts: { requests: s.requests, hidden: s.hidden, pending: s.box.PENDING.ids.length, spam: s.box.SPAM.ids.length }, countDiag: s.countDiag, stats: s.stats, samples: s.samples }, null, 1),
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
        </Card>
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
