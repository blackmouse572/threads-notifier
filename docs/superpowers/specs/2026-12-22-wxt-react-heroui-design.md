# Move the extension to WXT, popup in React + HeroUI

Date: 22 Dec 2026. Size: small change (short design).

## Why

The owner wants hot reload while developing, and wants the settings UI (the popup) written in React with HeroUI.
React is for the settings UI only. The message-detection code stays plain logic.

## Goals

- One `pnpm dev` opens Edge with the extension loaded:
  - popup edits show instantly (HMR);
  - background and content-script edits reload by themselves.
- The popup is rewritten in React + HeroUI v3 and does exactly what it does today:
  - status line;
  - "check every N minutes" input (0–120);
  - open inbox tab (pinned);
  - send a test notification;
  - copy diagnostics;
  - clear the badge when opened.
- `pnpm build` produces a loadable extension. `test/run.py` passes against that build.

## Non-goals

- New features. The conversation list in the popup (HANDOFF "Proposed next") stays a separate decision.
- Changing how messages are detected, filtered or notified.

## Anti-goals

- The page hook (`hook.js`) running later than it does today. It must wrap XHR, fetch and WebSocket before Threads' own scripts run.
  If WXT's dev mode breaks that, dev mode is not done.
- Any new network request from the extension.

## Approaches considered

1. **WXT for the whole extension, React + HeroUI only in the popup.** Chosen by the owner:
   one tool gives HMR for the popup and auto-reload for everything else.
2. Vite + React for the popup only, the rest left as is. Only the popup would hot-reload,
   and another tool (`web-ext`) would be needed for the rest.
3. Plasmo / CRXJS. Dropped: WXT covers the same ground more cleanly.

## Design

Layout (WXT conventions):

    wxt.config.ts            manifest fields, React module, Tailwind Vite plugin
    web-ext.config.ts        dev browser = /usr/bin/microsoft-edge, kept profile
    entrypoints/
      background.js          today's background.js inside defineBackground()
      bridge.content.js      isolated world, document_start, threads.com
      hook.content.js        MAIN world, document_start, threads.com; imports parse
      popup/
        index.html, main.tsx, App.tsx, style.css
    lib/parse.js             today's parse.js as an ES module
    public/icon.png

Details:

- **Manifest.** Same fields as today, set in `wxt.config.ts`: name, description, version 0.1.0,
  minimum_chrome_version 111, the permissions, and the threads.com host permission. WXT generates the rest.
- **Detection code.** The logic does not change. The only edit: `hook` imports `extract`, `parseBody`, `jsonIn` and `shape`
  from `lib/parse.js`, instead of `parse.js` setting `window.__tdmParse` for `hook.js` to read.
  Both are bundled into one MAIN-world script, so the global and its load-order dependency go away.
- **Main world.** Use `world: 'MAIN'` with `runAt: 'document_start'`, as today.
  Not WXT's `injectScript`: that adds a `<script src>` tag, which can run after the page's own scripts and miss the socket.
- **Popup.** React 19 + HeroUI v3 + Tailwind v4. No provider (v3 needs none). Width stays about 300px.
  Light and dark follow the system, as today. The status element keeps `id="st"`, so the test still reads it.
- **Tests.** `test/run.py` loads `.output/chrome-mv3` instead of `extension/`. It must run after `pnpm build`.
  The test steps stay the same.
- **Dev mode check.** In dev, WXT registers content scripts dynamically. Run the same scenarios against the dev build once
  to confirm the hook still sees the first XHR and the WebSocket.
- **Cleanup.** The old `extension/` folder is removed.
  `.gitignore` gains `node_modules/`, `.output/`, `.wxt/` and the dev browser profile.
- **HANDOFF.md.** Replace "no build step" with:
  - install, dev and build commands;
  - load `.output/chrome-mv3` unpacked;
  - the new file map.

## Calls I made (correct any)

- pnpm as the package manager (it is installed).
- Detection code stays JavaScript. Only the popup is TypeScript (TSX).
- The dev browser keeps its profile between runs, so you log in to Threads once.
  Without this, every `pnpm dev` starts a fresh, logged-out Edge.
- Popup only. No separate full-tab options page.

## Left to the builder

- Exact HeroUI components (e.g. `Button`, `NumberField` or `Input`, `Alert` for the status).
- Exact WXT and HeroUI versions: latest stable at build time.
