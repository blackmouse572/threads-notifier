import { useState } from 'react';
import { Button, Card } from '@heroui/react';

const INBOX = 'https://www.threads.com/messages';

// Nút cho bản dev (`pnpm dev`), không có trong bản build thật.
// "Giả lập" hạ số chưa xem đã lưu xuống 1 rồi tải lại tab Threads thật: lần tải đó thấy số cao hơn
// nên đi đúng đường báo thật (tải trang → đọc dữ liệu → so số → thông báo). Chỉ tin mới là giả.
export default function DevTools() {
  const [msg, setMsg] = useState('');

  const watcher = async () => (await browser.tabs.query({ url: INBOX + '*' }))[0];

  const reload = async () => {
    const t = await watcher();
    if (!t?.id) return setMsg('Không có tab Threads');
    await browser.storage.local.set({ lastRefresh: Date.now() });
    await browser.tabs.reload(t.id);
    return true;
  };

  const simulate = (key: 'hidden' | 'requests', label: string) => async () => {
    const { [key]: n } = await browser.storage.local.get(key);
    await browser.storage.local.set({ [key]: (typeof n === 'number' ? n : 0) - 1 });
    if (await reload()) setMsg(`Đã giả lập 1 tin ${label}, chờ thông báo vài giây`);
  };

  const resetCounts = async () => {
    await browser.storage.local.remove(['requests', 'hidden', 'countsAt', 'box', 'today', 'unreadBadge', 'countDiag']);
    await browser.action.setBadgeText({ text: '' });
    setMsg('Đã xoá số đếm. Mở lại popup để thấy');
  };

  const actions: [string, () => unknown][] = [
    ['Giả lập Đã ẩn +1', simulate('hidden', 'Đã ẩn')],
    ['Giả lập Tin chờ +1', simulate('requests', 'Tin chờ')],
    ['Tải lại tab Threads', async () => (await reload()) && setMsg('Đã tải lại tab Threads')],
    ['Xoá số đếm', resetCounts],
  ];

  return (
    <section className="flex flex-col gap-1.5">
      <h2 className="px-1 text-xs font-medium text-muted">Dev (chỉ bản pnpm dev)</h2>
      <Card className="grid grid-cols-2 gap-2 p-3">
        {actions.map(([label, run]) => (
          <Button key={label} size="sm" variant="tertiary" onPress={() => void run()}>
            {label}
          </Button>
        ))}
        {msg && <p className="col-span-2 px-1 text-xs text-muted">{msg}</p>}
      </Card>
    </section>
  );
}
