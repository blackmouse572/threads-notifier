import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';
// @ts-expect-error script JS không có khai báo kiểu
import { vapidKeys } from './scripts/vapid.mjs';

// Khoá VAPID sinh mới mỗi lần chạy test: không có khoá thật nào trong repo.
export default defineConfig(async () => {
  const keys = await vapidKeys();
  return {
    plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' }, miniflare: { bindings: { ...keys, VAPID_SUBJECT: 'mailto:test@example.invalid' } } })],
  };
});
