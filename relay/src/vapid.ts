// VAPID (RFC 8292): JWT ES256 ký bằng khoá riêng của relay, gửi kèm mỗi lần đẩy tin tới dịch vụ push.
// VAPID_PUBLIC = khoá công khai P-256 không nén (65 byte, base64url). VAPID_PRIVATE = số d của khoá riêng (32 byte, base64url).
import { b64u, unb64u, rawToJwk } from '../../lib/webpush.js';

const te = new TextEncoder();
let cached: { pub: string; key: CryptoKey } | null = null;

async function signingKey(pub: string, priv: string): Promise<CryptoKey> {
  if (cached?.pub === pub) return cached.key;
  const key = await crypto.subtle.importKey('jwk', rawToJwk(unb64u(pub), priv), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  cached = { pub, key };
  return key;
}

// Header Authorization cho một endpoint: "vapid t=<jwt>, k=<khoá công khai>". aud = origin của endpoint, hết hạn sau 12 giờ.
export async function vapidAuth(endpoint: string, env: Pick<Env, 'VAPID_PUBLIC' | 'VAPID_PRIVATE' | 'VAPID_SUBJECT'>, now = Date.now()): Promise<string> {
  const enc = (o: object) => b64u(te.encode(JSON.stringify(o)));
  const head = enc({ typ: 'JWT', alg: 'ES256' });
  const body = enc({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT });
  // WebCrypto trả chữ ký ECDSA dạng r||s (64 byte), đúng dạng JWS cần
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await signingKey(env.VAPID_PUBLIC, env.VAPID_PRIVATE), te.encode(`${head}.${body}`));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`;
}
