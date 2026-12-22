import { defineWebExtConfig } from 'wxt';

// `pnpm dev` không tự mở trình duyệt. Bản dev (.output/edge-mv3-dev) được nạp một lần vào Edge bạn đang dùng
// (edge://extensions → Tải tiện ích đã giải nén), để dùng luôn tài khoản Threads đã đăng nhập.
export default defineWebExtConfig({
  disabled: true,
});
