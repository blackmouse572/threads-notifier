// Mã hoá nội dung Web Push theo RFC 8291 (aes128gcm, RFC 8188), chỉ dùng WebCrypto.
// Extension mã hoá bằng khoá p256dh / auth của điện thoại rồi đưa bản mã cho relay; relay chỉ ký VAPID và chuyển tiếp,
// không đọc được nội dung. Relay cũng dùng file này cho đúng một tin cố định ("Máy canh tin đã ngừng").
// Không phụ thuộc chrome.* hay Node: chạy được trong service worker, Cloudflare Worker và Node 20+.

const te = new TextEncoder();

export const b64u = (bytes) => {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const unb64u = (str) => {
  const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, ''));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
};

// HKDF-SHA256 với một khối đầu ra (đủ cho mọi độ dài dùng ở đây, tối đa 32 byte)
async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8));
}

// Khoá công khai P-256 dạng không nén (65 byte, bắt đầu 0x04) -> JWK, để nhập kèm khoá riêng d
export const rawToJwk = (raw, d) => ({
  kty: 'EC', crv: 'P-256', x: b64u(raw.slice(1, 33)), y: b64u(raw.slice(33, 65)), ...(d && { d: typeof d === 'string' ? d : b64u(d) }), ext: true,
});

/**
 * Mã hoá payload cho một push subscription.
 * @param {Uint8Array|string} plaintext  nội dung (chuỗi sẽ được mã UTF-8)
 * @param {string} p256dh  khoá công khai của điện thoại (base64url, 65 byte)
 * @param {string} auth    auth secret của điện thoại (base64url, 16 byte)
 * @param {{ salt?: Uint8Array, local?: { publicKey: Uint8Array, privateKey: string } }} [opt]
 *   salt / khoá tạm của bên gửi: chỉ để chạy lại test vector của RFC; bình thường để trống (sinh ngẫu nhiên).
 * @returns {Promise<Uint8Array>} thân yêu cầu aes128gcm (header 86 byte + một bản ghi)
 */
export async function encrypt(plaintext, p256dh, auth, opt = {}) {
  const data = typeof plaintext === 'string' ? te.encode(plaintext) : plaintext;
  if (data.length > 3993) throw new Error('Nội dung quá dài cho Web Push'); // 4096 - 86 header - 16 tag - 1 dấu
  const uaPublic = unb64u(p256dh), authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('Khoá p256dh không hợp lệ');
  if (authSecret.length !== 16) throw new Error('Khoá auth không hợp lệ');

  // Khoá tạm của bên gửi (mỗi tin một cặp khoá mới), hoặc khoá cố định của test vector
  let asPrivate, asPublic;
  if (opt.local) {
    asPublic = opt.local.publicKey;
    asPrivate = await crypto.subtle.importKey('jwk', rawToJwk(asPublic, opt.local.privateKey), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  } else {
    const kp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    asPrivate = kp.privateKey;
    asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  }
  // Nhập khoá điện thoại: WebCrypto tự kiểm tra điểm nằm trên đường cong P-256 (RFC 8291 mục 7)
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivate, 256));

  // RFC 8291 mục 3.4: IKM = HKDF(auth, ecdh, "WebPush: info" 0 ua_public as_public)
  const ikm = await hkdf(authSecret, ecdh, cat(te.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = opt.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);

  // Một bản ghi duy nhất: nội dung + 0x02 (dấu bản ghi cuối), không đệm
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(data, Uint8Array.of(2))));

  // Header RFC 8188: salt (16) | rs (4, = 4096) | idlen (1) | keyid (= as_public, 65)
  const header = cat(salt, Uint8Array.of(0, 0, 0x10, 0), Uint8Array.of(65), asPublic);
  return cat(header, ct);
}
