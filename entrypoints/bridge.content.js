export default defineContentScript({
  matches: ['https://www.threads.com/*'],
  runAt: 'document_start',
  main() {
    const push = (m) => { try { chrome.runtime.sendMessage(m)?.catch?.(() => {}); } catch {} };
    addEventListener('message', (e) => {
      if (e.source !== window || e.origin !== location.origin || e.data?.__tdm !== 1) return;
      push({ ...e.data, viewing: document.hasFocus() ? location.pathname : null });
    });
    push({ kind: 'hello' });
    chrome.runtime.onMessage.addListener((m) => {
      if (m.kind !== 'refresh') return;
      const draft = [...document.querySelectorAll('[contenteditable="true"],textarea')].some((x) => (x.value ?? x.textContent).trim());
      if (!draft && /^\/messages\/?$/.test(location.pathname)) location.reload();
    });
  },
});
