// Relay Web Push (thư mục relay/, Cloudflare Worker). Extension chỉ gửi tới đây bản mã đã mã hoá bằng khoá của điện thoại,
// cộng tín hiệu "máy còn chạy" mỗi 5 phút. Xác thực bằng secret ghép cặp trong header Authorization, không bao giờ trong URL.
//
// !!! PLACEHOLDER: relay chưa được deploy nên chưa có địa chỉ thật. Sau khi deploy (relay/README.md), đổi RELAY thành địa chỉ
// workers.dev thật VÀ đổi host_permissions trong wxt.config.ts cho khớp. Storage relayApi ghi đè địa chỉ này (test trỏ vào relay giả).
export const RELAY = 'https://threads-notifier-relay.ngocvlqt1995.workers.dev';

// Gọi relay cho một cặp: <base>/p/<id><path>. Trả { status, ok, json }. Lỗi mạng / quá 10 giây thì ném Error có lời tiếng Việt.
export async function relayCall(base, pair, method, path = '', body, { timeout = 10000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  const bytes = body instanceof Uint8Array;
  try {
    const r = await fetch(`${base}/p/${pair.id}${path}`, {
      method,
      headers: { authorization: `Bearer ${pair.secret}`, ...(body !== undefined && { 'content-type': bytes ? 'application/octet-stream' : 'application/json' }) },
      body: body === undefined ? undefined : bytes ? body : JSON.stringify(body),
      signal: ctl.signal,
      cache: 'no-store',
    });
    const json = await r.json().catch(() => null);
    return { status: r.status, ok: r.ok, json };
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'Relay không trả lời (quá 10 giây)' : 'Không kết nối được relay');
  } finally { clearTimeout(t); }
}

// Mã ghép mới: id 16 byte, secret 32 byte, ngẫu nhiên, base64url
const rand = (n) => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(n)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const newPair = () => ({ id: rand(16), secret: rand(32) });

// Link trong mã QR: trang ghép trên relay, mã ghép sau dấu # (trình duyệt không gửi phần này lên máy chủ)
export const pairLink = (base, pair) => `${base}/pair#${pair.id}.${pair.secret}`;
