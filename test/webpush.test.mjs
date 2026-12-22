// Kiểm tra lib/webpush.js với test vector của RFC 8291 (mục 5 và phụ lục A). Chạy: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, b64u, unb64u, rawToJwk } from '../lib/webpush.js';

const V = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml' +
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

test('RFC 8291 test vector', async () => {
  const out = await encrypt(V.plaintext, V.uaPublic, V.auth, { salt: unb64u(V.salt), local: { publicKey: unb64u(V.asPublic), privateKey: V.asPrivate } });
  assert.equal(out.length, 144); // phần thân trong RFC dài 144 byte (dòng Content-Length: 145 của ví dụ ghi lệch 1)
  assert.equal(b64u(out), V.body);
});

// Giải mã phía điện thoại (chỉ để test): khoá riêng của điện thoại + auth
async function decrypt(body, uaPublicB64, uaPrivateB64, authB64) {
  const te = new TextEncoder(), uaPublic = unb64u(uaPublicB64);
  const salt = body.slice(0, 16), idlen = body[20], asPublic = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
  const priv = await crypto.subtle.importKey('jwk', rawToJwk(uaPublic, uaPrivateB64), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const pub = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256));
  const hk = async (s, k, info, n) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', k, 'HKDF', false, ['deriveBits']), n * 8));
  const ikm = await hk(unb64u(authB64), ecdh, new Uint8Array([...te.encode('WebPush: info\0'), ...uaPublic, ...asPublic]), 32);
  const cek = await hk(salt, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hk(salt, ikm, te.encode('Content-Encoding: nonce\0'), 12);
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
  assert.equal(pt.at(-1), 2);
  return new TextDecoder().decode(pt.slice(0, -1));
}

test('random keys round-trip, fresh salt and key each time', async () => {
  const msg = JSON.stringify({ t: 'Lan Anh', b: 'Shop ơi còn áo size M không?', l: 'Đã ẩn' });
  const a = await encrypt(msg, V.uaPublic, V.auth), b = await encrypt(msg, V.uaPublic, V.auth);
  assert.notEqual(b64u(a), b64u(b));
  assert.equal(await decrypt(a, V.uaPublic, V.uaPrivate, V.auth), msg);
});

test('rejects bad keys and oversize payloads', async () => {
  await assert.rejects(encrypt('x', b64u(new Uint8Array(65)), V.auth)); // không phải điểm trên đường cong
  await assert.rejects(encrypt('x', V.uaPublic, b64u(new Uint8Array(8))));
  await assert.rejects(encrypt('x'.repeat(4000), V.uaPublic, V.auth));
});
