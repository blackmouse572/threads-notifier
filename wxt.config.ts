import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'Báo tin nhắn Threads',
    description: 'Báo khi có tin nhắn Threads mới. Chỉ đọc dữ liệu trang tự tải; chỉ gửi đi khi bạn kết nối bot Telegram của mình.',
    minimum_chrome_version: '111',
    permissions: ['notifications', 'storage', 'alarms'],
    host_permissions: ['https://www.threads.com/*', 'https://api.telegram.org/*'],
    icons: { 128: 'icon.png' },
  },
});
