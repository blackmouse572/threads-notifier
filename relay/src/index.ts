// Relay Web Push cho "Báo tin Threads": một Durable Object cho mỗi cặp máy tính – điện thoại.
//
// Relay chỉ lưu 4 thứ, không gì khác: hash của secret ghép cặp, push subscription của điện thoại,
// lần cuối nhận tín hiệu (beat) từ máy tính, và cờ "đã báo máy ngừng" (down).
// Nội dung tin do extension mã hoá sẵn (RFC 8291) bằng khoá của điện thoại: relay chỉ ký VAPID rồi chuyển tiếp bản mã,
// không đọc được, không lưu, không ghi log. Không có console.* trong relay.
//
// API (mọi đường /p/<id> cần header "Authorization: Bearer <secret>"; secret không bao giờ nằm trong URL):
//   GET    /vapid          khoá công khai VAPID cho trang ghép điện thoại
//   POST   /p/<id>         máy tính đăng ký cặp mới (lưu hash của secret)
//   GET    /p/<id>         máy tính hỏi điện thoại đã ghép chưa: { phone: { p256dh, auth } | null }
//   PUT    /p/<id>/sub     điện thoại gửi push subscription { endpoint, keys: { p256dh, auth } }
//   POST   /p/<id>/push    máy tính gửi bản mã aes128gcm (tối đa 4096 byte), relay chuyển tới dịch vụ push
//   POST   /p/<id>/beat    tín hiệu "máy còn chạy" mỗi 5 phút: { watch } -> { phone, down }
//   DELETE /p/<id>         ngắt kết nối (từ máy tính hoặc điện thoại): xoá sạch dữ liệu của cặp
import { DurableObject } from 'cloudflare:workers';
import { b64u, unb64u, encrypt } from '../../lib/webpush.js';
import { vapidAuth } from './vapid';

export const WATCH_MS = 10 * 60_000; // quá 10 phút không có beat thì báo máy ngừng
const MAX_PUSH = 4096; // giới hạn thân tin của dịch vụ push (RFC 8030 / 8291)
const TTL = 24 * 3600; // dịch vụ push giữ tin tối đa 1 ngày nếu điện thoại đang tắt
// Tin cố định relay tự mã hoá khi máy tính im lặng quá 10 phút. Không có dữ liệu nào của quán.
export const DOWN_NOTICE = { t: 'Máy canh tin đã ngừng', b: 'Hơn 10 phút không nhận được tín hiệu từ máy tính. Kiểm tra máy, trình duyệt và tab Threads.', l: '', u: '', tag: 'watchdog' };

type Sub = { endpoint: string; p256dh: string; auth: string };
type Res = { status: number; body?: unknown };

const ok = (body?: unknown, status = 200): Res => ({ status, body });
const err = (status: number, error: string): Res => ({ status, body: { error } });

// So sánh hai hash cùng độ dài trong thời gian không đổi
const same = (a: string, b: string) => {
  const x = unb64u(a), y = unb64u(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
};

// Kết quả từ dịch vụ push: 404 / 410 = subscription đã chết (điện thoại gỡ quyền, xoá trang...)
type Sent = 'ok' | 'gone' | number;
async function send(sub: Sub, body: Uint8Array<ArrayBuffer>, env: Env): Promise<Sent> {
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { authorization: await vapidAuth(sub.endpoint, env), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: String(TTL), urgency: 'high' },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  await r.body?.cancel();
  if (r.status === 404 || r.status === 410) return 'gone';
  return r.ok ? 'ok' : r.status;
}

export class Pairing extends DurableObject<Env> {
  private get s() { return this.ctx.storage; }

  private async auth(hash: string): Promise<Res | null> {
    const h = await this.s.get<string>('hash');
    if (!h) return err(404, 'not paired');
    return same(h, hash) ? null : err(403, 'forbidden');
  }

  async register(hash: string): Promise<Res> {
    const h = await this.s.get<string>('hash');
    if (h) return same(h, hash) ? ok({ ok: true }) : err(409, 'taken');
    await this.s.put('hash', hash);
    return ok({ ok: true }, 201);
  }

  async status(hash: string): Promise<Res> {
    const no = await this.auth(hash);
    if (no) return no;
    const sub = await this.s.get<Sub>('sub');
    return ok({ phone: sub ? { p256dh: sub.p256dh, auth: sub.auth } : null });
  }

  async subscribe(hash: string, sub: Sub): Promise<Res> {
    const no = await this.auth(hash);
    if (no) return no;
    await this.s.put('sub', sub);
    return ok({ ok: true });
  }

  async push(hash: string, body: Uint8Array<ArrayBuffer>): Promise<Res> {
    const no = await this.auth(hash);
    if (no) return no;
    const sub = await this.s.get<Sub>('sub');
    if (!sub) return err(409, 'no phone');
    let r: Sent;
    try { r = await send(sub, body, this.env); } catch { return err(502, 'push service unreachable'); }
    if (r === 'gone') { await this.s.delete('sub'); return { status: 410, body: { gone: true } }; }
    if (r !== 'ok') return err(502, `push service HTTP ${r}`);
    return ok({ ok: true }, 201);
  }

  // Máy tính còn chạy. watch = false (chủ quán tắt công tắc điện thoại) thì không canh, không báo máy ngừng.
  // down = lần beat cuối trước khi ngừng, chỉ khi relay đã báo "máy ngừng" cho lần ngừng này; máy tính dùng nó để báo "chạy lại".
  async beat(hash: string, watch: boolean): Promise<Res> {
    const no = await this.auth(hash);
    if (no) return no;
    const now = Date.now();
    const [prev, down, sub] = await Promise.all([this.s.get<number>('beat'), this.s.get<boolean>('down'), this.s.get<Sub>('sub')]);
    await this.s.put('beat', now);
    if (down) await this.s.delete('down');
    if (watch && sub) await this.s.setAlarm(now + WATCH_MS);
    else await this.s.deleteAlarm();
    return ok({ phone: !!sub, down: down && prev ? prev : null });
  }

  async unpair(hash: string): Promise<Res> {
    const no = await this.auth(hash);
    if (no) return no;
    await this.s.deleteAlarm();
    await this.s.deleteAll();
    return ok({ ok: true });
  }

  // Hẹn giờ 10 phút sau mỗi beat. Hết giờ mà chưa có beat mới: báo "máy ngừng" đúng một lần (không hẹn lại).
  // Beat kế tiếp xoá cờ down và hẹn lại.
  async alarm(): Promise<void> {
    const [beat, down, sub] = await Promise.all([this.s.get<number>('beat'), this.s.get<boolean>('down'), this.s.get<Sub>('sub')]);
    if (!beat || down || !sub) return;
    if (Date.now() - beat < WATCH_MS) { await this.s.setAlarm(beat + WATCH_MS); return; }
    await this.s.put('down', true); // ghi trước khi gửi: lỗi giữa chừng cũng không gửi lại
    try {
      const body = await encrypt(JSON.stringify(DOWN_NOTICE), sub.p256dh, sub.auth);
      if ((await send(sub, body, this.env)) === 'gone') await this.s.delete('sub');
    } catch { /* không thử lại: chỉ báo một lần mỗi lần ngừng */ }
  }
}

// ---- Worker: định tuyến, kiểm tra đầu vào, rồi gọi Durable Object qua RPC ----

const ID = /^[A-Za-z0-9_-]{22}$/; // 16 byte ngẫu nhiên, base64url
const SECRET = /^[A-Za-z0-9_-]{43}$/; // 32 byte ngẫu nhiên, base64url
const json = (body: unknown, status = 200) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function secretHash(req: Request): Promise<string | null> {
  const m = /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.headers.get('authorization') || '');
  if (!m || !SECRET.test(m[1]!)) return null;
  return b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(m[1])));
}

// Đọc thân yêu cầu tối đa max byte; dài hơn thì trả null (không đọc hết vào bộ nhớ)
async function readMax(req: Request, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(req.headers.get('content-length') || 0) > max) return null;
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel(); return null; }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

const b64uOk = (s: unknown, bytes: number) => typeof s === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(s) && unb64u(s).length === bytes;
function parseSub(o: unknown): Sub | null {
  const x = o as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!x || typeof x.endpoint !== 'string' || x.endpoint.length > 2048) return null;
  let u: URL;
  try { u = new URL(x.endpoint); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  if (!b64uOk(x.keys?.p256dh, 65) || !b64uOk(x.keys?.auth, 16)) return null;
  return { endpoint: x.endpoint, p256dh: x.keys!.p256dh as string, auth: x.keys!.auth as string };
}
const readJson = async (req: Request, max: number): Promise<unknown> => {
  const raw = await readMax(req, max);
  try { return raw && JSON.parse(new TextDecoder().decode(raw)); } catch { return null; }
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/vapid' && req.method === 'GET') return json({ key: env.VAPID_PUBLIC });
    const m = /^\/p\/([^/]+)(\/sub|\/push|\/beat)?$/.exec(url.pathname);
    if (!m) return json({ error: 'not found' }, 404);
    const id = m[1]!, sub = m[2] || '';
    if (!ID.test(id)) return json({ error: 'bad id' }, 400);
    const hash = await secretHash(req);
    if (!hash) return json({ error: 'unauthorized' }, 401);
    const stub = env.PAIRING.getByName(id);
    let r: Res;
    switch (`${req.method} ${sub}`) {
      case 'POST ': r = await stub.register(hash); break;
      case 'GET ': r = await stub.status(hash); break;
      case 'DELETE ': r = await stub.unpair(hash); break;
      case 'PUT /sub': {
        const s = parseSub(await readJson(req, 4096));
        if (!s) return json({ error: 'bad subscription' }, 400);
        r = await stub.subscribe(hash, s);
        break;
      }
      case 'POST /push': {
        const body = await readMax(req, MAX_PUSH);
        if (!body) return json({ error: 'too large' }, 413);
        if (body.length < 103) return json({ error: 'not aes128gcm' }, 400); // header 86 + tag 16 + 1 byte
        r = await stub.push(hash, body);
        break;
      }
      case 'POST /beat': {
        const o = (await readJson(req, 256)) as { watch?: unknown } | null;
        r = await stub.beat(hash, o?.watch !== false);
        break;
      }
      default: return json({ error: 'method not allowed' }, 405);
    }
    return json(r.body, r.status);
  },
} satisfies ExportedHandler<Env>;
