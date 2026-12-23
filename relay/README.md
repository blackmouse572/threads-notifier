# Relay Web Push (Cloudflare Worker + Durable Object)

Relays the extension's encrypted alerts to the owner's phone, serves the phone pairing page (a small PWA), and alerts the phone when the
computer stops sending its 5-minute heartbeat. Deployed at `https://threads-notifier-relay.ngocvlqt1995.workers.dev` (owner's personal account). See "How it works" in `../HANDOFF.md` (section "Relay & điện thoại").

- `src/index.ts`: Worker routes and the `Pairing` Durable Object (one per computer–phone pair).
- `src/vapid.ts`: VAPID JWT (RFC 8292, ES256).
- `../lib/webpush.js`: aes128gcm encryption (RFC 8291), shared with the extension. The relay only uses it for the fixed "Máy canh tin đã ngừng" notice.
- `public/`: pairing page (`/pair`), its service worker (`sw.js`), manifest, icons, fonts.
- `scripts/vapid.mjs`: generates a VAPID key pair locally.

## Develop and test (local only)

    cd relay
    pnpm install
    pnpm test          # vitest in the Workers runtime (miniflare); VAPID test keys are generated per run
    pnpm check         # type-check
    pnpm types         # after changing wrangler.jsonc: regenerate worker-configuration.d.ts

To run it locally (`pnpm dev`, i.e. `wrangler dev`), first create `relay/.dev.vars` (git-ignored) with a throwaway key pair:

    node scripts/vapid.mjs     # prints VAPID_PUBLIC and VAPID_PRIVATE
    # put them in .dev.vars as:
    # VAPID_PUBLIC=...
    # VAPID_PRIVATE=...

The compatibility date is pinned to the newest date the installed `workerd` supports (`2026-12-17`).

## Deploy (owner, once)

Needs a Cloudflare account (the owner's personal one) and Node 20+. Nothing here has been run against a real account.

1. Log in: `cd relay && pnpm install && npx wrangler login`. The login sees several accounts: set
   `CLOUDFLARE_ACCOUNT_ID` to the personal one before every command.
2. Contact address for push services: edit `VAPID_SUBJECT` in `wrangler.jsonc` (`mailto:you@example.com` or an `https://` URL).
   It is sent to Google / Apple / Mozilla in every push. Not secret.
3. Generate the VAPID keys **on your own computer**: `node scripts/vapid.mjs`. Keep the private key out of git and chat.
4. Store them as secrets (each command asks for the value; paste it at the prompt, not on the command line):

       npx wrangler secret put VAPID_PUBLIC
       npx wrangler secret put VAPID_PRIVATE

   The first `secret put` creates the Worker if it does not exist yet. Changing the keys later disconnects every paired phone
   (they must scan a new QR code).
5. Deploy: `npx wrangler deploy`. Wrangler prints the URL, e.g. `https://threads-notifier-relay.<your-subdomain>.workers.dev`.
6. Check: open `<URL>/vapid` (shows the public key) and `<URL>/pair` (shows "Chưa có mã ghép").
7. Point the extension at it, then rebuild (`pnpm build` in the repo root) and reload the extension:
   - `lib/relay.js`: set `RELAY` to the URL from step 5 (no trailing slash).
   - `wxt.config.ts`: replace the placeholder host in `host_permissions` (was a placeholder; now `https://threads-notifier-relay.ngocvlqt1995.workers.dev/*`) with `<URL>/*`.
8. Pair: extension popup › Cài đặt › Gửi về điện thoại › "Ghép điện thoại", scan the QR code with the phone.
   On iPhone: open in Safari, Share › Thêm vào MH chính, open "Báo tin" from the Home Screen, press "Bật thông báo" (iOS 16.4+).

Observability (Workers Logs, invocation logs, traces, Logpush) is turned off in `wrangler.jsonc` so Cloudflare keeps no per-request
logs (URLs, headers, push endpoints). Leave it off. To debug, use `npx wrangler tail` temporarily: it shows live invocations only and is
not stored, but it does show request metadata, so close it when done.

## What the relay stores

Per pair, in its Durable Object, and nothing else: SHA-256 of the pairing secret, the phone's push subscription (endpoint, `p256dh`, `auth`),
the time of the last heartbeat, and a flag "outage already reported". Message bodies are passed through and never stored or logged.
"Ngắt kết nối" (from the extension or the phone) deletes all of it.
