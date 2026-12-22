// Chạy trong trang: nghe dữ liệu Threads tự tải. Không tự gửi request nào.
// Phải chạy trước script của Threads nên dùng world MAIN + document_start, không dùng injectScript.
import * as P from '../lib/parse.js';

export default defineContentScript({
  matches: ['https://www.threads.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const send = (m) => window.postMessage({ __tdm: 1, ...m }, location.origin);
    const stat = (k, v = 1) => send({ kind: 'stat', k, v });

    // visit: đổi mỗi lần trang tải lại hoặc chuyển trang trong Threads. Background dùng để biết danh sách folder nào là lượt mới.
    const load = Date.now().toString(36);
    let path = location.pathname, visit = 0;
    function emit(objs, src) {
      if (location.pathname !== path) { path = location.pathname; visit++; }
      for (const o of objs) {
        const d = P.extract(o);
        const diag = Object.keys(d.diag.meta).length || Object.keys(d.diag.folders).length;
        // page: đường dẫn trang, bỏ số (ID cuộc chat) để chẩn đoán không có ID
        if (d.me || d.msgs.length || d.requests !== null || d.hidden !== null || diag)
          send({ kind: 'data', src, page: location.pathname.replace(/\d+/g, ':id'), visit: load + ':' + visit, ...d });
        if (d.msgs.length) stat(src + 'Msgs', d.msgs.length);
      }
    }
    const relevant = (t) => t.includes('message_id') || t.includes('threads_by_folder') || t.includes('_metadata');
    const onText = (t, src) => { try { if (relevant(t)) emit(P.parseBody(t), src); } catch {} };
    const isGql = (u) => { try { return new URL(u, location.href).pathname.startsWith('/api/graphql'); } catch { return false; } };

    // XHR (Threads đang dùng kiểu này cho GraphQL)
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (m, url, ...r) {
      if (isGql(url)) this.addEventListener('load', () => {
        try {
          const x = this.response;
          onText(typeof x === 'string' ? x : x instanceof ArrayBuffer ? new TextDecoder().decode(x) : JSON.stringify(x ?? ''), 'gql');
        } catch {}
      });
      return open.call(this, m, url, ...r);
    };

    // fetch, phòng khi họ đổi
    const f = window.fetch;
    window.fetch = function (...a) {
      const p = f.apply(this, a);
      if (isGql(a[0]?.url ?? a[0])) p.then((r) => r.clone().text()).then((t) => onText(t, 'gql')).catch(() => {});
      return p;
    };

    // WebSocket realtime
    let samples = 0;
    async function onFrame(data) {
      let t;
      if (typeof data === 'string') t = data;
      else if (data instanceof Blob) t = await data.text();
      else t = new TextDecoder().decode(data);
      stat('wsFrames');
      if (!t.includes('{')) return;
      const objs = P.jsonIn(t);
      if (!objs.length) return;
      stat('wsJson');
      const flat = t.replace(/\\+"/g, '"');
      if (relevant(flat)) emit(objs, 'ws');
      if (samples < 8 && /message|slide|thread_fbid|delta/i.test(flat)) {
        samples++;
        send({ kind: 'sample', shape: objs.map((o) => P.shape(o)) });
      }
    }
    const WS = window.WebSocket;
    window.WebSocket = new Proxy(WS, {
      construct(T, args, nt) {
        const s = Reflect.construct(T, args, nt);
        try { stat('ws:' + new URL(args[0]).host); } catch {}
        s.addEventListener('message', (e) => { onFrame(e.data).catch(() => {}); });
        return s;
      },
    });
    // Chỉ ghi nhận: socket nằm trong worker thì hook ở trên không thấy
    for (const n of ['Worker', 'SharedWorker']) if (window[n])
      window[n] = new Proxy(window[n], { construct(T, a, nt) { stat(n); return Reflect.construct(T, a, nt); } });

    // Khi tải lại trang, hộp thư có thể nằm sẵn trong HTML
    addEventListener('DOMContentLoaded', () => {
      for (const s of document.querySelectorAll('script[type="application/json"]')) onText(s.textContent, 'html');
    });
  },
});
