"""Smoke test of the phone pairing page (relay/public) against a local `wrangler dev`. Never contacts a real push service:
pushManager.subscribe is replaced by a fake subscription with a locally generated key.

    cd relay && node scripts/vapid.mjs   # once: put the two values in relay/.dev.vars (git-ignored)
    pnpm dev --port 8787                 # in another terminal
    uv run --no-project --with playwright --with cryptography python test/pwa_smoke.py [screenshot-dir]
"""
import sys, os, json, base64, urllib.request, urllib.error
from playwright.sync_api import sync_playwright
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

BASE = os.environ.get('RELAY', 'http://localhost:8787')
SHOTS = sys.argv[1] if len(sys.argv) > 1 else None
b64u = lambda b: base64.urlsafe_b64encode(b).rstrip(b'=').decode()
ID, SECRET = b64u(os.urandom(16)), b64u(os.urandom(32))
P256DH = b64u(ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint))
AUTH = b64u(os.urandom(16))
FAILED = []
ok = lambda n, g, w: (g == w or FAILED.append(n), print('PASS' if g == w else 'FAIL', n, g if g != w else ''))

def relay(method, path=''):
    r = urllib.request.Request(f'{BASE}/p/{ID}{path}', method=method, headers={'authorization': 'Bearer ' + SECRET})
    try:
        with urllib.request.urlopen(r) as x: return x.status, json.loads(x.read() or b'null')
    except urllib.error.HTTPError as e: return e.code, None

# Giả lập dịch vụ push của trình duyệt: subscription giả, khoá thật
FAKE = """(() => {
  if (!location.protocol.startsWith('http')) return; // about:blank không có localStorage
  const k = %s;
  const dec = (s) => Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0)).buffer;
  let sub = JSON.parse(localStorage.getItem('fakeSub') || 'null');
  const wrap = (o) => o && { endpoint: o.endpoint, options: { applicationServerKey: dec(o.key) }, getKey: (n) => dec(n === 'p256dh' ? k.p256dh : k.auth),
    toJSON: () => ({ endpoint: o.endpoint, expirationTime: null, keys: { p256dh: k.p256dh, auth: k.auth } }),
    unsubscribe: async () => { localStorage.removeItem('fakeSub'); sub = null; return true; } };
  PushManager.prototype.subscribe = async function (opt) {
    const key = btoa(String.fromCharCode(...new Uint8Array(opt.applicationServerKey))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
    sub = { endpoint: 'https://push.example.invalid/sub/1', key }; localStorage.setItem('fakeSub', JSON.stringify(sub)); return wrap(sub);
  };
  PushManager.prototype.getSubscription = async function () { return wrap(sub); };
})();""" % json.dumps({'p256dh': P256DH, 'auth': AUTH})

with sync_playwright() as p:
    b = p.chromium.launch(headless=True, channel='chromium')  # new headless: the old headless shell always reports notifications as denied
    try:
        ok('register pair', relay('POST')[0], 201)
        c = b.new_context(viewport={'width': 390, 'height': 760}); c.grant_permissions(['notifications'], origin=BASE)
        c.add_init_script(FAKE)
        pg = c.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        view = lambda: pg.evaluate("()=>[...document.querySelectorAll('[data-view]')].filter(e=>!e.hidden).map(e=>e.dataset.view)")
        snap = lambda n: SHOTS and pg.screenshot(path=f'{SHOTS}/pwa-{n}.png', full_page=True)
        pg.goto(BASE + '/pair'); pg.wait_for_timeout(800); ok('no code', view(), ['nocode']); snap('nocode')
        pg.goto('about:blank'); pg.goto(f'{BASE}/pair#{ID}.{SECRET}'); pg.wait_for_timeout(1500); ok('ready', view(), ['ready']); snap('ready')  # quét QR = tải trang mới
        ok('service worker registered', pg.evaluate("async()=>!!(await navigator.serviceWorker.getRegistration('/'))"), True)
        pg.click('#enable'); pg.wait_for_timeout(1500); ok('done', view(), ['done']); snap('done')
        ok('relay has phone keys', relay('GET'), (200, {'phone': {'p256dh': P256DH, 'auth': AUTH}}))
        # Service worker: tin đẩy (đã giải mã) -> thông báo có nhãn; link lạ bị thay bằng hộp thư Threads
        sw = c.service_workers[0] if c.service_workers else c.wait_for_event('serviceworker')
        notes = sw.evaluate("""async () => {
          const fire = async (m) => { self.dispatchEvent(new PushEvent('push', { data: JSON.stringify(m) })); await new Promise((r) => setTimeout(r, 300)); };
          await fire({ t: 'Lan Anh', b: 'Còn áo size M không?', l: 'Đã ẩn', u: 'https://www.threads.com/messages/t/123', tag: 'hidden:123' });
          await fire({ t: 'Threads', b: 'Có tin nhắn đang chờ mới', l: 'Tin chờ', u: 'https://evil.example/x', tag: 'requests' });
          await fire({ t: 'Máy canh tin đã ngừng', b: 'x', l: '', u: '', tag: 'watchdog' });
          return (await self.registration.getNotifications()).map((n) => [n.title, n.body, n.data.url]);
        }""")
        ok('service worker shows labelled notifications', sorted(notes), sorted([['Đã ẩn · Lan Anh', 'Còn áo size M không?', 'https://www.threads.com/messages/t/123'], ['Tin chờ', 'Có tin nhắn đang chờ mới', 'https://www.threads.com/messages'], ['Máy canh tin đã ngừng', 'x', None]]))
        pg.goto(BASE + '/pair'); pg.wait_for_timeout(1500); ok('reopen without hash: still paired', view(), ['done'])
        pg.click('#unpair'); pg.wait_for_timeout(1000); ok('unpair from phone', view(), ['gone']); snap('gone')
        ok('relay pairing deleted', relay('GET')[0], 404)
        ok('page errors', errs, [])
        # iPhone trong Safari (chưa thêm vào Màn hình chính): hướng dẫn
        ios = b.new_context(viewport={'width': 390, 'height': 844}, user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1')
        ip = ios.new_page(); ip.goto(f'{BASE}/pair#{ID}.{SECRET}'); ip.wait_for_timeout(800)
        ok('iOS not standalone: add to home screen guide', ip.evaluate("()=>[...document.querySelectorAll('[data-view]')].filter(e=>!e.hidden).map(e=>e.dataset.view)"), ['ios-install'])
        SHOTS and ip.screenshot(path=f'{SHOTS}/pwa-ios-install.png', full_page=True)
        # Bảo mật: mã ghép không bao giờ nằm trong URL gửi lên máy chủ; header của trang
        r = urllib.request.urlopen(BASE + '/pair'); h = r.headers
        ok('headers: no-referrer + CSP', [h.get('referrer-policy'), "default-src 'self'" in (h.get('content-security-policy') or '')], ['no-referrer', True])
        ok('manifest has no start_url (iOS keeps the #code)', 'start_url' in json.loads(urllib.request.urlopen(BASE + '/manifest.webmanifest').read()), False)
    finally:
        b.close()
sys.exit(1 if FAILED else 0)
