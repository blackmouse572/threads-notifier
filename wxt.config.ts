import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'Báo tin nhắn Threads',
    description: 'Báo khi có tin nhắn Threads mới. Chỉ đọc dữ liệu trang tự tải, không gửi đi đâu.',
    minimum_chrome_version: '111',
    permissions: ['notifications', 'storage', 'alarms'],
    host_permissions: ['https://www.threads.com/*'],
    icons: { 128: 'icon.png' },
  },
});
