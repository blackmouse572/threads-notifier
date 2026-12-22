import { env, exports } from 'cloudflare:workers';
import { runInDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { b64u, unb64u, encrypt, rawToJwk } from '../../lib/webpush.js';
import { WATCH_MS, DOWN_NOTICE } from '../src/constants';

const rand = (n: number) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const BASE = 'https://relay.test';
const ENDPOINT = 'https://push.example.net/push/abc123';

function call(method: string, path: string, secret?: string, body?: BodyInit, headers: Record<string, string> = {}) {
  return exports.default.fetch(BASE + path, { method, body, headers: { ...(secret && { authorization: `Bearer ${secret}` }), ...headers } });
}

// Điện thoại giả: cặp khoá ECDH và auth secret, giải mã được tin đẩy tới
async function fakePhone() {
  const kp = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const p256dh = b64u((await crypto.subtle.exportKey('raw', kp.publicKey)) as ArrayBuffer);
  const auth = rand(16);
  const te = new TextEncoder();
  const hk = async (salt: Uint8Array, k: Uint8Array, info: Uint8Array, n: number) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', k, 'HKDF', false, ['deriveBits']), n * 8));
  async function decrypt(body: Uint8Array): Promise<string> {
    const salt = body.slice(0, 16), idlen = body[20]!, as = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
    const pub = await crypto.subtle.importKey('raw', as, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const alg = { name: 'ECDH', public: pub }; // workers-types names the field $public; the runtime takes the standard name
    const ecdh = new Uint8Array(await crypto.subtle.deriveBits(alg, kp.privateKey, 256));
    const ua = unb64u(p256dh);
    const ikm = await hk(unb64u(auth), ecdh, new Uint8Array([...te.encode('WebPush: info\0'), ...ua, ...as]), 32);
    const cek = await hk(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hk(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
    const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
    return new TextDecoder().decode(pt.slice(0, -1));
  }
  return { p256dh, auth, decrypt, sub: { endpoint: ENDPOINT, keys: { p256dh, auth } } };
}

// Dịch vụ push giả: chặn fetch ra ngoài của Worker (cùng isolate với test), ghi lại, trả mã đặt sẵn
type Sent = { url: string; headers: Headers; body: Uint8Array };
let sent: Sent[] = [];
let pushStatus = 201;
let logs: unknown[] = [];
beforeEach(() => {
  sent = [];
  pushStatus = 201;
  logs = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input as RequestInfo, init as RequestInit);
    sent.push({ url: req.url, headers: req.headers, body: new Uint8Array(await req.arrayBuffer()) });
    return new Response(null, { status: pushStatus });
  });
  // Relay không được ghi log gì
  for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a) => void logs.push(a));
});
afterEach(() => {
  vi.restoreAllMocks();
  expect(logs).toEqual([]);
});

async function paired() {
  const id = rand(16), secret = rand(32), phone = await fakePhone();
  expect((await call('POST', `/p/${id}`, secret)).status).toBe(201);
  expect((await call('PUT', `/p/${id}/sub`, secret, JSON.stringify(phone.sub))).status).toBe(200);
  return { id, secret, phone, stub: env.PAIRING.getByName(id) };
}
const ageBeat = (id: string, ms: number) => runInDurableObject(env.PAIRING.getByName(id), (_, st) => st.storage.put('beat', Date.now() - ms));
const stored = (id: string) => runInDurableObject(env.PAIRING.getByName(id), async (_, st) => Object.fromEntries(await st.storage.list()));

// Kiểm tra JWT VAPID: chữ ký ES256 bằng khoá công khai của relay, aud = origin của endpoint, exp trong vòng 24 giờ
async function checkVapid(h: Headers, endpoint: string) {
  const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(h.get('authorization') || '');
  expect(m).not.toBeNull();
  const [, head, body, sig, k] = m!;
  expect(k).toBe(env.VAPID_PUBLIC);
  const key = await crypto.subtle.importKey('jwk', rawToJwk(unb64u(env.VAPID_PUBLIC)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, unb64u(sig!), new TextEncoder().encode(`${head}.${body}`))).toBe(true);
  expect(JSON.parse(new TextDecoder().decode(unb64u(head!)))).toEqual({ typ: 'JWT', alg: 'ES256' });
  const c = JSON.parse(new TextDecoder().decode(unb64u(body!)));
  expect(c.aud).toBe(new URL(endpoint).origin);
  expect(c.sub).toBe('mailto:test@example.invalid');
  expect(c.exp * 1000 - Date.now()).toBeGreaterThan(0);
  expect(c.exp * 1000 - Date.now()).toBeLessThanOrEqual(24 * 3600_000);
}

describe('pairing', () => {
  it('serves the VAPID public key', async () => {
    expect(await (await call('GET', '/vapid')).json()).toEqual({ key: env.VAPID_PUBLIC });
  });

  it('register, phone subscribes, computer reads p256dh/auth', async () => {
    const id = rand(16), secret = rand(32), phone = await fakePhone();
    expect((await call('POST', `/p/${id}`, secret)).status).toBe(201);
    expect((await call('POST', `/p/${id}`, secret)).status).toBe(200); // lặp lại với cùng secret: không sao
    expect(await (await call('GET', `/p/${id}`, secret)).json()).toEqual({ phone: null });
    expect((await call('PUT', `/p/${id}/sub`, secret, JSON.stringify(phone.sub))).status).toBe(200);
    expect(await (await call('GET', `/p/${id}`, secret)).json()).toEqual({ phone: { p256dh: phone.p256dh, auth: phone.auth } });
    // Chỉ lưu hash của secret, không lưu secret
    const s = await stored(id);
    expect(JSON.stringify(s)).not.toContain(secret);
    expect(s.hash).toBe(b64u(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))));
  });

  it('rejects bad subscriptions', async () => {
    const id = rand(16), secret = rand(32), phone = await fakePhone();
    await call('POST', `/p/${id}`, secret);
    for (const bad of ['nope', '{}', JSON.stringify({ ...phone.sub, endpoint: 'http://push.example.net/x' }), JSON.stringify({ ...phone.sub, keys: { p256dh: rand(10), auth: phone.auth } })])
      expect((await call('PUT', `/p/${id}/sub`, secret, bad)).status).toBe(400);
    expect(await (await call('GET', `/p/${id}`, secret)).json()).toEqual({ phone: null });
  });
});

describe('auth failures', () => {
  it('missing, malformed or wrong secret; unknown id; bad id', async () => {
    const { id, secret } = await paired();
    const other = rand(32);
    expect((await call('POST', `/p/${id}`, other)).status).toBe(409); // id đã có chủ
    for (const [m, p] of [['GET', ''], ['PUT', '/sub'], ['POST', '/push'], ['POST', '/beat'], ['DELETE', '']] as const) {
      expect((await call(m, `/p/${id}${p}`)).status, `${m} ${p} no auth`).toBe(401);
      expect((await call(m, `/p/${id}${p}`, 'short')).status, `${m} ${p} malformed`).toBe(401);
      const body = p === '/push' ? new Uint8Array(200) : p === '/sub' ? JSON.stringify((await fakePhone()).sub) : undefined;
      expect((await call(m, `/p/${id}${p}`, other, body)).status, `${m} ${p} wrong`).toBe(403);
    }
    expect((await call('GET', `/p/${rand(16)}`, secret)).status).toBe(404);
    expect((await call('GET', '/p/abc', secret)).status).toBe(400);
    expect((await call('PATCH', `/p/${id}`, secret)).status).toBe(405);
    // Secret trong query string không được chấp nhận
    expect((await exports.default.fetch(`${BASE}/p/${id}?secret=${secret}`)).status).toBe(401);
    expect(sent).toEqual([]);
    // Không có gì bị đổi
    expect(await (await call('GET', `/p/${id}`, secret)).json()).toMatchObject({ phone: { auth: expect.any(String) } });
  });
});

describe('push', () => {
  it('forwards the exact ciphertext with VAPID headers', async () => {
    const { id, secret, phone } = await paired();
    const msg = JSON.stringify({ t: 'Lan Anh', b: 'Shop ơi còn áo size M không?', l: 'Đã ẩn', u: 'https://www.threads.com/messages/t/1' });
    const body = await encrypt(msg, phone.p256dh, phone.auth);
    const r = await call('POST', `/p/${id}/push`, secret, body);
    expect(r.status).toBe(201);
    expect(sent).toHaveLength(1);
    const s = sent[0]!;
    expect(s.url).toBe(ENDPOINT);
    expect(b64u(s.body)).toBe(b64u(body));
    expect(s.headers.get('content-encoding')).toBe('aes128gcm');
    expect(Number(s.headers.get('ttl'))).toBeGreaterThan(0);
    expect(s.headers.get('urgency')).toBe('high');
    await checkVapid(s.headers, ENDPOINT);
    expect(await phone.decrypt(s.body)).toBe(msg); // chỉ điện thoại giải mã được
  });

  it('rejects oversize and too-short bodies, and pushes with no phone', async () => {
    const { id, secret } = await paired();
    expect((await call('POST', `/p/${id}/push`, secret, new Uint8Array(4097))).status).toBe(413);
    expect((await call('POST', `/p/${id}/push`, secret, new Uint8Array(50))).status).toBe(400);
    const id2 = rand(16), s2 = rand(32);
    await call('POST', `/p/${id2}`, s2);
    expect((await call('POST', `/p/${id2}/push`, s2, new Uint8Array(200))).status).toBe(409);
    expect(sent).toEqual([]);
  });

  it.each([410, 404])('push service %i drops the subscription and reports gone', async (code) => {
    const { id, secret, phone } = await paired();
    pushStatus = code;
    const r = await call('POST', `/p/${id}/push`, secret, await encrypt('x', phone.p256dh, phone.auth));
    expect(r.status).toBe(410);
    expect(await r.json()).toEqual({ gone: true });
    expect(await (await call('GET', `/p/${id}`, secret)).json()).toEqual({ phone: null });
    expect((await stored(id)).sub).toBeUndefined();
  });

  it('other push service errors are reported, subscription kept', async () => {
    const { id, secret, phone } = await paired();
    pushStatus = 500;
    const r = await call('POST', `/p/${id}/push`, secret, await encrypt('x', phone.p256dh, phone.auth));
    expect(r.status).toBe(502);
    expect((await stored(id)).sub).toBeDefined();
  });
});

describe('watchdog', () => {
  const beat = async (id: string, secret: string, watch = true) => (await call('POST', `/p/${id}/beat`, secret, JSON.stringify({ watch }))).json();

  it('fires once after 10 minutes of silence, not again; resume clears it', async () => {
    const { id, secret, phone, stub } = await paired();
    expect(await beat(id, secret)).toEqual({ phone: true, down: null });
    const at = await runInDurableObject(stub, (_, st) => st.storage.getAlarm());
    expect(Math.abs(at! - (Date.now() + WATCH_MS))).toBeLessThan(5000); // hẹn 10 phút sau beat
    // Alarm chạy sớm (beat còn mới): không báo, hẹn lại
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(sent).toEqual([]);
    const last = Date.now() - WATCH_MS - 60_000;
    await runInDurableObject(stub, (_, st) => st.storage.put('beat', last));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(await phone.decrypt(sent[0]!.body))).toEqual(DOWN_NOTICE);
    await checkVapid(sent[0]!.headers, ENDPOINT);
    expect((await stored(id)).down).toBe(true);
    // Không hẹn lại: lần ngừng này chỉ báo một lần
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect(sent).toHaveLength(1);
    // Máy chạy lại: beat trả về lúc bắt đầu ngừng, xoá cờ, hẹn lại
    expect(await beat(id, secret)).toEqual({ phone: true, down: last });
    expect((await stored(id)).down).toBeUndefined();
    expect(await beat(id, secret)).toEqual({ phone: true, down: null });
    // Ngừng lần nữa thì báo lại
    await ageBeat(id, WATCH_MS + 1000);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(sent).toHaveLength(2);
  });

  it('switch off (watch false) cancels the watchdog', async () => {
    const { id, secret, stub } = await paired();
    await beat(id, secret);
    await beat(id, secret, false);
    await ageBeat(id, WATCH_MS * 2);
    expect(await runDurableObjectAlarm(stub)).toBe(false);
    expect(sent).toEqual([]);
  });

  it('no phone, no watchdog; dead subscription is dropped by the alarm', async () => {
    const id = rand(16), secret = rand(32);
    await call('POST', `/p/${id}`, secret);
    expect(await beat(id, secret)).toEqual({ phone: false, down: null });
    expect(await runDurableObjectAlarm(env.PAIRING.getByName(id))).toBe(false);

    const p = await paired();
    await beat(p.id, p.secret);
    await ageBeat(p.id, WATCH_MS + 1000);
    pushStatus = 410;
    await runDurableObjectAlarm(p.stub);
    expect((await stored(p.id)).sub).toBeUndefined();
    expect(await beat(p.id, p.secret)).toMatchObject({ phone: false });
  });
});

describe('unpair and storage', () => {
  it('unpair wipes storage and alarm (from computer or phone: same secret)', async () => {
    const { id, secret, stub } = await paired();
    await call('POST', `/p/${id}/beat`, secret, '{}');
    expect((await call('DELETE', `/p/${id}`, secret)).status).toBe(200);
    expect(await stored(id)).toEqual({});
    expect(await runInDurableObject(stub, (_, st) => st.storage.getAlarm())).toBeNull();
    expect((await call('GET', `/p/${id}`, secret)).status).toBe(404);
    // id trống lại: đăng ký mới được
    expect((await call('POST', `/p/${id}`, rand(32))).status).toBe(201);
  });

  it('persists only hash, subscription, last beat and outage flag; nothing payload-like', async () => {
    const { id, secret, phone, stub } = await paired();
    const text = 'Bí mật: khách Lan Anh hỏi giá 1tr';
    const bodies: Uint8Array[] = [];
    for (let i = 0; i < 3; i++) {
      const b = await encrypt(JSON.stringify({ t: 'Lan Anh', b: text }), phone.p256dh, phone.auth);
      bodies.push(b);
      expect((await call('POST', `/p/${id}/push`, secret, b)).status).toBe(201);
    }
    await call('POST', `/p/${id}/beat`, secret, '{}');
    await ageBeat(id, WATCH_MS + 1000);
    await runDurableObjectAlarm(stub);
    const s = await stored(id);
    expect(Object.keys(s).sort()).toEqual(['beat', 'down', 'hash', 'sub']);
    expect(Object.keys(s.sub as object).sort()).toEqual(['auth', 'endpoint', 'p256dh']);
    expect(typeof s.beat).toBe('number');
    const all = JSON.stringify(s);
    for (const b of bodies) {
      expect(all).not.toContain(b64u(b));
      expect(all).not.toContain(b64u(b.slice(86))); // phần bản mã
      expect(all).not.toContain(b64u(b.slice(0, 16))); // salt
    }
    for (const w of ['Lan Anh', 'Bí mật', 'Máy canh tin', secret]) expect(all).not.toContain(w);
    // Không có bảng SQL nào khác ngoài bảng nội bộ của KV
    const tables = await runInDurableObject(stub, (_, st) => st.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'").toArray());
    expect(tables).toEqual([]);
  });
});
