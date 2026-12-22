# Threads message notifier: handoff

Personal Chrome/Edge extension (Manifest V3, built with WXT; popup in React + HeroUI) that notifies the owner when a new person's DM lands in Requests (Tin chờ) or Hidden (Đã ẩn).
Inbox messages are not notified: the Threads app already does that.
State as of 22 Dec 2026, version 0.1.0.

## Status

| Part | State |
|---|---|
| Detect new messages when the inbox loads (XHR or embedded in HTML) | Works against a local fake of Threads. Also run with the owner's captured inbox data. |
| Background reload of the inbox tab every 5 min | Works against the fake |
| Instant notification over WebSocket | **Unproven.** The frame format is a guess; no real frame has been captured. |
| Use on the live threads.com site | **Not confirmed yet** |
| Telegram (alerts also sent to the owner's own bot) | Works against a local fake of the Bot API. **Not yet tried with a real bot.** |

## First thing to do

1. `pnpm install`, then either:
   - `pnpm dev`, then load `.output/edge-mv3-dev` unpacked in your own Edge (see Develop below), or
   - `pnpm build`, then load `.output/chrome-mv3` unpacked at `edge://extensions` (Developer mode on).
2. In the popup choose "Mở tab canh tin" (opens a pinned Threads tab) and leave that tab open.
3. Have someone send a DM, then open the popup. It should say "Đang canh tin" and count the message under "Hôm nay đã báo".
   - To see whether detection is instant (WebSocket) or only on the periodic reload, open ⚙ › "Sao chép chẩn đoán" and read the counters:

| Diagnostic | Meaning | Next step |
|---|---|---|
| no `ws:<host>` | Hook ran too late, or the socket is inside a worker | Check the `Worker` / `SharedWorker` counters |
| `wsFrames` but no `wsJson` | Frames are binary or compressed | Inspect frames in DevTools, then change `onFrame` in `entrypoints/hook.content.js` |
| `wsJson` but no `wsMsgs` | JSON has a different shape | Compare `samples` with `extract` in `lib/parse.js` |

To capture a realtime frame in DevTools: open Network, turn on Preserve log, **reload the page**, then receive a message.
The first capture missed the socket because the page was not reloaded.

## Develop

    pnpm install
    pnpm dev        # builds .output/edge-mv3-dev and watches; does not open a browser
    pnpm build      # production build in .output/chrome-mv3
    pnpm compile    # type-check

- `pnpm dev` does not open a browser (`web-ext.config.ts` sets `disabled: true`), so you test in the Edge where you are already logged in to Threads.
  Load it once: `edge://extensions` → Developer mode on → Load unpacked → `.output/edge-mv3-dev`.
  While `pnpm dev` runs, the popup hot-reloads and the extension reloads itself on save.
- The dev build asks for extra permissions (`tabs`, `scripting`, `http://localhost/*`) that WXT needs for reloading. The production build does not.
- After changing `hook.content.js`, reload the Threads tab: the hook only wraps sockets the page opens after it runs.
- Manifest fields live in `wxt.config.ts`; the version comes from `package.json`.
- Run only one `pnpm dev`. A second one takes the next port (3002) and both write `.output/edge-mv3-dev`:
  the manifest CSP then allows one port while `popup.html` loads from the other, and the popup is blank white.
  Check with `pgrep -fa "wxt.mjs -b edge"`, stop the extras, restart, then press Reload in `edge://extensions`.

## How it works

- `lib/parse.js`: walks any JSON and pulls out messages. It does not depend on `doc_id` or query names.
- `entrypoints/hook.content.js` (page world, `document_start`): wraps XHR, fetch and WebSocket, and scans embedded JSON on load. It sends no requests.
  It bundles `parse.js` in. It uses `world: 'MAIN'`, not WXT's `injectScript`, which can run after the page's own scripts.
- `entrypoints/bridge.content.js` (isolated world): passes data to the service worker; reloads the inbox tab when told to.
- Hidden sender and text: when `hidden_metadata.unseen_badge_count` rises (and `notify.hidden` is on), `background.js` opens
  `/messages/hidden` (only when `notify.hiddenNames` is on — popup "Kèm tên và nội dung", **off by default** because of the open question
  below; when off, a rise shows the count-only notice) in a background tab (`active: false`, in the pinned watcher tab's window if there is one; the watcher tab is not touched).
  The hook reads the list the page loads; 2 s after the last part arrives the tab is closed and one notification is shown per chat with a new
  message: title = sender name, text = message (or "Đã gửi một nội dung không phải chữ"), context "Đã ẩn". Clicking opens `/messages/t/<thread_fbid>`.
  - "New" rule: the chat is in folder `SPAM`, its last message is from someone else, and its `timestamp_ms` is later than both the newest
    Hidden message already seen (`hiddenTs` in storage) and the previous unseen-count reading (`countsAt`) minus 1 minute for clock skew.
    It goes by time, not by thread ID, so a known chat with a new message is reported, and old chats are not reported again. At most 5 per round.
  - No usable data within `peekWait` ms (default 30000, storage key, not in the popup; the test sets 3000) → close the tab and show the old
    count-only "Có N tin nhắn mới bị Threads đưa vào Đã ẩn". Same if the tab cannot be opened, or nothing in the list is new.
  - One helper tab at a time: if the count rises again while it is open, only N grows. Its tab id / N / times (no names or text) are in
    `chrome.storage.session` so the 1-minute alarm closes it if the service worker restarted mid-way. Closing it by hand ends the round.
  - Unseen counts reported by the helper tab are ignored (opening the folder may reset them); its list still refreshes the Hidden total (`box.SPAM`).
  - Names and text only go into the notification; nothing of them is stored. `parse.js` now also gives each message its thread's `folder`.
- `entrypoints/background.js`: notifies when the Requests / Hidden unseen counts rise, counts folder totals, sets the badge, runs the 5-minute reload timer. All state is in `chrome.storage.local`.
- Folder totals (`box` in storage, popup "Đang chờ trả lời"): unique thread IDs per folder from the lists the tab loads.
  Opening the folder's own page starts a fresh count (`visit` from the hook changes on reload or route change), so deleted chats drop out;
  elsewhere a thread is only added, and removed when it shows up in another folder (e.g. accepted). Stale until the folder page is opened again.
- `entrypoints/popup/` (React + HeroUI v3 + Tailwind v4), design at https://doop.design/c/pi4EMFDpxF: one status card (no tab / inbox not read / watching) with today's counts; ⚙ opens settings: which folders to notify (`notify.requests`, `notify.hidden` in storage), test notification, diagnostics. The reload interval (`minutes`, default 5; choices 3, 5, 10, 15, 30) is set in ⚙ › "Kiểm tra mỗi"; the background reads it every tick, so a change applies without restart.

- Desktop notifications have their own switch, `notify.desktop` (default on), popup ⚙ › "Báo những tin" › "Trên máy tính".
  It sits in that card (not under "Gửi về điện thoại") because that heading is about the phone; Telegram and desktop are independent channels.

## Telegram

Every alert (Requests rise, Hidden count-only, Hidden per chat with name + text) can also go to a Telegram bot that the owner creates.
There is no server of ours: the service worker calls `https://api.telegram.org/bot<token>/<method>` directly (`lib/telegram.js`: JSON POST, 10 s timeout,
returns `result` or throws with Telegram's `description`).

Owner setup:
1. In Telegram, open @BotFather → `/newbot` → pick a name → copy the token it gives.
2. Popup ⚙ › "Gửi về điện thoại": paste the token, press "Kết nối". A bad token shows Telegram's error and nothing is stored.
3. Press "Mở bot trên Telegram" (opens `https://t.me/<bot>?start=<code>`), then Start in Telegram. The popup switches to "Telegram @<bot>" and the bot
   replies "Đã kết nối…". Pairing must finish within 5 minutes, or press "Kết nối" again.
4. "Gửi thử" sends a test message; the "Telegram" switch pauses sending; "Ngắt kết nối" forgets the token and chat.

- Pairing: `getMe` checks the token; a random 16-hex code is stored. The extension then reads `getUpdates` (no long-poll, `timeout: 0`) looking for
  `/start <code>`; other messages / wrong codes are skipped and acknowledged by `offset`. The match's `chat.id` becomes `chatId`.
  A service worker cannot listen for Telegram on its own and may be suspended at any time, so the poll is driven from outside: the popup asks every
  3 s while it is open, and the existing 1-minute `tick` alarm continues after the popup closes. Code, offset and deadline are in storage, so a
  restarted worker carries on. After 5 minutes without Start, the token is dropped.
- Fan-out lives in `notify()` in `background.js` (the one function all alerts go through): desktop if `notify.desktop`, Telegram if `tg.on && tg.chatId`.
  Messages use HTML parse mode, user text escaped, plus an inline URL button "Mở trên Threads" to the same page the desktop notification opens
  (the chat for a per-chat Hidden alert, `/messages/hidden`, `/messages/requests`).
- Sending is on its own queue and never awaited by the alert path, so a slow or failing Telegram does not delay desktop alerts or `onData`.
  Failures (network, timeout, 401, 403 blocked, 500) are recorded as `tgErr = { text, at }` (no message content) and shown in the popup; the next
  successful send clears it. 429 gets one retry after `retry_after` (max 60 s). A send queued when the worker is suspended is lost (not retried).
- Storage (`chrome.storage.local`): `tg = { token, bot, chatId, on }`, `tgPair = { code, until, offset }` while pairing, `tgErr`, `tgApi`
  (Bot API base URL, default `https://api.telegram.org`; the test points it at a fake). Host permission `https://api.telegram.org/*`.
- Popup commands go to the background as messages `tgSetToken`, `tgPoll`, `tgTest`, `tgUnlink`, accepted only from extension pages (not content scripts).
- Privacy: the token is stored in plain `chrome.storage.local` on this computer (anyone with access to the browser profile can read it).
  "Sao chép chẩn đoán" shows only `tg: { paired, on }`. When "Kèm tên và nội dung" is on, the sender's name and message text go through Telegram's
  servers to the owner's chat; they are never stored by the extension.
- Limits: alerts only flow while this computer, the browser and the Threads tab are running. There is no "machine is down" alert (that needs the
  planned relay). No Accept / reply buttons yet, only the link button. `getUpdates` fails (shown as error) if the bot has a webhook set.

Inbox messages are still parsed (diagnostics, `me`), but never notified. Updating from an older version deletes the stored `since`, `seen` and `names`.

## What the capture showed

- Endpoint: `POST /api/graphql`, sent by XHR. Inbox query: `BarcelonaMessagesThreadListMailboxQuery`
  (`folder`: `INBOX`, `PENDING` for requests, `SPAM` for hidden). Next page: `BarcelonaMessagesThreadListPaginationQuery`.
- Root: `data.get_slide_mailbox_for_iris_subscription`. Its `id` is the owner's messaging id (the `av` form field is a different id).
- Thread: `threads_by_folder.edges[].node.as_micg_interface` has `is_unread`, `mute_until_ms`, `participants`.
- Last message: `node.messages.edges[0].node.as_micg_interface` has `message_id`, `thread_fbid`, `sender_fbid`, `sender`, `timestamp_ms`, `content.text_body`.
- Unseen counts: `requests_metadata.unseen_badge_count`, `hidden_metadata.unseen_badge_count`.
  These only count chats not seen since the folder was last opened, and drop to 0 once you open it. There is no total field
  (confirmed from the diagnostics on 2026-12-23: the metadata objects hold only `unseen_badge_count`).
- Folder pages: Requests is `/messages/requests` (threads with `folder: PENDING`), Hidden is `/messages/hidden` (`folder: SPAM`).
  Their thread lists load only when that page is opened, sometimes in more than one response.
- Chat URL: `/messages/t/<thread_fbid>`.
- Realtime hints in the page code: `DGWClient`, `DGWRequestStreamClient`, `SlideUQPPDeltasQuery`. The transport itself was not seen.
- Loading a chat's full history was not captured, so that shape is unknown.

## Known gaps

- Requests: only "N new", without sender or text, because the inbox page only carries the unseen count.
  Hidden shows sender and text by opening the Hidden page in a helper tab (see How it works); tested only against the fake, not on threads.com.
- **Open question, unverified:** opening the Hidden list in the helper tab probably clears Threads' unseen badge for that folder
  (also on the owner's phone), and it is not known whether it marks the message "seen" for the sender. The owner will check with a second account.
  If it does mark it seen, that is a reason to switch this off or go back to count-only.
- Only the first page of the Hidden list is read; a new chat further down falls back to the count-only notice.
- Folder totals only refresh when Requests / Hidden is opened in some Threads tab. Lists longer than one page count only what loaded.
  Opening those pages likely clears Threads' unseen badges (also on the phone), which matters for the planned rotating watcher.
- `hook.content.js` sends a counter message per WebSocket frame, and each one writes to storage. Batch these if the socket is busy.
- Muted "forever" is assumed to be `mute_until_ms = -1`; not seen in the data.
- The reload timer only touches tabs at exactly `/messages`, and skips the tab being viewed.

## Proposed next, not yet agreed

List current conversations in the popup (Inbox, Requests, Hidden tabs), each row opening its chat. The inbox response already has
what is needed. Requests and Hidden only fill in after the owner opens those pages, because the extension sends no requests.

## Constraints

- Passive by design: read what the page loads, do not call Threads' private API. (The only outgoing requests are to the owner's Telegram bot, if connected.) This lowers, but does not remove, the risk of Meta acting on the account.
- Personal use only. Do not ship it as an Ecbot channel: customers' accounts would carry that risk.
- The original HAR holds session tokens and private messages. It is not in this package; do not commit it.

## Tests

    pnpm build
    cd test
    python -m venv .venv          # then activate it
    pip install -r requirements.txt
    playwright install chromium
    python run.py

Or, without a venv: `uv run --no-project --with playwright --with cryptography python test/run.py` from the repo root.

Loads `.output/chrome-mv3`; set `EXT_DIR` to test another build (e.g. `.output/chrome-mv3-dev` while `pnpm dev` runs).
Uses made-up data, a local fake of threads.com on port 8443 and a fake Telegram Bot API on `http://127.0.0.1:8444` (never contacts Telegram).
Exits non-zero on failure. Takes about 2 minutes (one Telegram check waits out the 10 s timeout).
