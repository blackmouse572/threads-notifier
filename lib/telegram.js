// Gọi Telegram Bot API thẳng từ service worker: POST JSON tới <api>/bot<token>/<method>.
// Không có máy chủ trung gian. api đổi được (storage tgApi) để test trỏ vào máy chủ giả.
export const TG_API = 'https://api.telegram.org';

// Trả về result; lỗi thì ném Error có message = description của Telegram (vd. "Unauthorized"),
// code = error_code (401, 403, 429...), retry = số giây phải chờ khi bị giới hạn (429).
export async function tgCall(token, method, body = {}, { api = TG_API, timeout = 10000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  let r, j;
  try {
    r = await fetch(`${api}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal });
    j = await r.json().catch(() => null);
  } catch (e) {
    throw Object.assign(new Error(e.name === 'AbortError' ? 'Telegram không trả lời (quá 10 giây)' : 'Không kết nối được Telegram'), { code: 0 });
  } finally { clearTimeout(t); }
  if (j?.ok) return j.result;
  throw Object.assign(new Error(j?.description || `Telegram lỗi HTTP ${r.status}`), { code: j?.error_code || r.status, retry: j?.parameters?.retry_after });
}

// Chữ của người dùng đưa vào tin HTML: phải thoát & < > để Telegram không hiểu nhầm là thẻ
export const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
