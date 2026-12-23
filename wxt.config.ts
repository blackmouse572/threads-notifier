import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'Báo tin nhắn Threads',
    description: 'Báo khi có tin nhắn Threads mới. Chỉ đọc dữ liệu trang tự tải; chỉ gửi đi khi bạn kết nối bot Telegram của mình hoặc ghép điện thoại.',
    minimum_chrome_version: '111',
    permissions: ['notifications', 'storage', 'alarms'],
    // Relay: PLACEHOLDER cho tới khi deploy relay/ (xem relay/README.md). Đổi cùng lúc với RELAY trong lib/relay.js.
    host_permissions: ['https://www.threads.com/*', 'https://api.telegram.org/*', 'https://threads-notifier-relay.ngocvlqt1995.workers.dev/*'],
    // Logo: https://doop.design/c/pi4EMFDpxF?page=ItLgyBMdUQ (bản vẽ gốc: docs/logo.svg)
    icons: { 16: 'icon-16.png', 32: 'icon-32.png', 48: 'icon-48.png', 128: 'icon.png' },
  },
});
