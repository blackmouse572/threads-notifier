// Tạo cặp khoá VAPID (P-256) ngay trên máy này, in ra để dán vào `wrangler secret put`.
// Không ghi ra file nào. Chạy: node scripts/vapid.mjs   (hoặc pnpm vapid)
export async function vapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = Buffer.from(await crypto.subtle.exportKey('raw', kp.publicKey)).toString('base64url');
  const priv = (await crypto.subtle.exportKey('jwk', kp.privateKey)).d;
  return { VAPID_PUBLIC: pub, VAPID_PRIVATE: priv };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const k = await vapidKeys();
  console.log('VAPID_PUBLIC  =', k.VAPID_PUBLIC);
  console.log('VAPID_PRIVATE =', k.VAPID_PRIVATE, '  (bí mật: không commit, không gửi cho ai)');
}
