"""End-to-end test: loads the extension in Chromium against a local fake of www.threads.com (never contacts Threads)."""
import sys,ssl,json,copy,time,threading,base64,hashlib,struct,http.server,tempfile
from playwright.sync_api import sync_playwright
from pathlib import Path
from fixture import mailbox,hidden
sys.stdout.reconfigure(encoding="utf-8")  # Windows consoles
BOX=mailbox()
FAILED=[];cur={'b':BOX,'h':None};mode={'html':False};socks=[];hits={'h':0}  # h: danh sách trang Đã ẩn, None = trang không có dữ liệu
class H(http.server.BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(s,*a):pass
    def out(s,b,t):
        b=b.encode();s.send_response(200);s.send_header('content-type',t);s.send_header('content-length',str(len(b)));s.end_headers();s.wfile.write(b)
    def do_POST(s):
        s.rfile.read(int(s.headers.get('content-length',0)));s.out(json.dumps((cur['h'] or {}) if 'f=hidden' in s.path else cur['b']),'text/javascript')
    def do_GET(s):
        if s.headers.get('upgrade'):
            k=base64.b64encode(hashlib.sha1((s.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
            s.send_response(101)
            for a,b in(('upgrade','websocket'),('connection','Upgrade'),('sec-websocket-accept',k)):s.send_header(a,b)
            s.end_headers();s.wfile.flush();socks.append(s.connection);time.sleep(60);return
        if s.path.startswith('/messages/hidden'):  # trang Đã ẩn: tự tải danh sách SPAM bằng XHR
            hits['h']+=1;return s.out("<meta charset=utf-8><body>h<script>var x=new XMLHttpRequest();x.open('POST','/api/graphql?f=hidden');x.send('a')</script>",'text/html')
        emb='<script type="application/json">'+json.dumps({'require':[['x',{'__bbox':cur['b']}]]}).replace('<','\\u003c')+'</script>' if mode['html'] else ''
        js='' if mode['html'] else "var x=new XMLHttpRequest();x.open('POST','/api/graphql');x.send('a');"
        s.out(f"<meta charset=utf-8>{emb}<body>m<script>{js}var w=new WebSocket('wss://www.threads.com/ws');w.binaryType='arraybuffer'</script>",'text/html')
def cert():
    import datetime
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes,serialization as S
    from cryptography.hazmat.primitives.asymmetric import rsa
    k=rsa.generate_private_key(65537,2048);n=x509.Name([x509.NameAttribute(x509.NameOID.COMMON_NAME,'www.threads.com')]);t=datetime.datetime.now(datetime.timezone.utc);d=datetime.timedelta(days=2)
    c=x509.CertificateBuilder().subject_name(n).issuer_name(n).public_key(k.public_key()).serial_number(1).not_valid_before(t-d).not_valid_after(t+d).sign(k,hashes.SHA256())
    f=Path(tempfile.mkdtemp())/'test.pem';f.write_bytes(k.private_bytes(S.Encoding.PEM,S.PrivateFormat.PKCS8,S.NoEncryption())+c.public_bytes(S.Encoding.PEM));return f
srv=http.server.ThreadingHTTPServer(('127.0.0.1',8443),H);c=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);c.load_cert_chain(cert());srv.socket=c.wrap_socket(srv.socket,server_side=True)
threading.Thread(target=srv.serve_forever,daemon=True).start()
# Telegram Bot API giả (http://127.0.0.1:8444/bot<token>/<method>), extension trỏ vào qua storage tgApi.
# Ghi lại mọi lệnh gọi. TG['fail']: None, '500', 'slow' (quá 10 giây), '429' (một lần, retry_after 1).
GOOD='123456:GOOD-token';TG={'calls':[],'ups':[],'fail':None}
class T(http.server.BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(s,*a):pass
    def send(s,code,o):
        b=json.dumps(o).encode() if o is not None else b'<html>Bad Gateway</html>'
        try:s.send_response(code);s.send_header('access-control-allow-origin','*');s.send_header('access-control-allow-headers','content-type');s.send_header('content-type','application/json');s.send_header('content-length',str(len(b)));s.end_headers();s.wfile.write(b)
        except OSError:pass  # extension đã bỏ (hết giờ chờ)
    def do_OPTIONS(s):s.send(204,{})
    def do_POST(s):
        b=json.loads(s.rfile.read(int(s.headers.get('content-length',0))) or b'{}');_,bot,m=s.path.split('/');tok=bot[3:]
        TG['calls'].append({'m':m,'tok':tok,'b':b})
        if tok!=GOOD:return s.send(401,{'ok':False,'error_code':401,'description':'Unauthorized'})
        if m=='sendMessage' and TG['fail']=='500':return s.send(500,None)
        if m=='sendMessage' and TG['fail']=='slow':time.sleep(12);return s.send(200,{'ok':True,'result':{}})
        if m=='sendMessage' and TG['fail']=='429':TG['fail']=None;return s.send(429,{'ok':False,'error_code':429,'description':'Too Many Requests: retry after 1','parameters':{'retry_after':1}})
        if m=='getMe':return s.send(200,{'ok':True,'result':{'id':42,'is_bot':True,'username':'shop_bot'}})
        if m=='getUpdates':return s.send(200,{'ok':True,'result':[u for u in TG['ups'] if u['update_id']>=b.get('offset',0)]})
        if m=='sendMessage':return s.send(200,{'ok':True,'result':{'message_id':len(TG['calls'])}})
        s.send(404,{'ok':False,'error_code':404,'description':'Not Found'})
tsrv=http.server.ThreadingHTTPServer(('127.0.0.1',8444),T);threading.Thread(target=tsrv.serve_forever,daemon=True).start()
# Relay giả (http://127.0.0.1:8445), cùng API với relay/src/index.ts; extension trỏ vào qua storage relayApi.
# Điện thoại giả có cặp khoá thật: mọi tin đẩy được giải mã ở đây (RFC 8291) để kiểm tra nội dung, relay giả chỉ thấy bản mã.
# RL['fail']: None, 'down' (ngắt kết nối), 'slow' (quá 10 giây), '410' (điện thoại đã gỡ). RL['down']: lần beat cuối trước khi ngừng, trả một lần.
import os
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from cryptography.hazmat.primitives.hashes import SHA256
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import Encoding,PublicFormat
b64u=lambda b:base64.urlsafe_b64encode(b).rstrip(b'=').decode();unb64u=lambda t:base64.urlsafe_b64decode(t+'='*(-len(t)%4))
PHONE=ec.generate_private_key(ec.SECP256R1());UA=PHONE.public_key().public_bytes(Encoding.X962,PublicFormat.UncompressedPoint);AUTH=os.urandom(16)
def decrypt(body):
    salt,idlen=body[:16],body[20];asp,ct=body[21:21+idlen],body[21+idlen:]
    shared=PHONE.exchange(ec.ECDH(),ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(),asp))
    ikm=HKDF(SHA256(),32,AUTH,b'WebPush: info\0'+UA+asp).derive(shared)
    cek=HKDF(SHA256(),16,salt,b'Content-Encoding: aes128gcm\0').derive(ikm);nonce=HKDF(SHA256(),12,salt,b'Content-Encoding: nonce\0').derive(ikm)
    pt=AESGCM(cek).decrypt(nonce,ct,None);assert pt[-1]==2;return json.loads(pt[:-1])
RL={'pairs':{},'calls':[],'pushes':[],'raw':[],'beats':[],'fail':None,'down':None}
class R(http.server.BaseHTTPRequestHandler):
    protocol_version='HTTP/1.1'
    def log_message(s,*a):pass
    def send(s,code,o=None):
        b=json.dumps(o).encode() if o is not None else b''
        try:
            s.send_response(code)
            for k,v in(('access-control-allow-origin','*'),('access-control-allow-headers','authorization, content-type'),('access-control-allow-methods','GET, POST, PUT, DELETE'),('content-type','application/json'),('content-length',str(len(b)))):s.send_header(k,v)
            s.end_headers();s.wfile.write(b)
        except OSError:pass
    def do_OPTIONS(s):s.send(204)
    def handle_one(s):
        n=int(s.headers.get('content-length',0));body=s.rfile.read(n) if n else b''
        parts=s.path.split('/');pid=parts[2] if len(parts)>2 else '';sub=parts[3] if len(parts)>3 else ''
        RL['calls'].append({'m':s.command,'path':s.path,'auth':s.headers.get('authorization','')})
        if RL['fail']=='down':  # relay không với tới được: đóng kết nối, không trả lời
            s.close_connection=True
            try:s.connection.shutdown(2)
            except OSError:pass
            return
        if RL['fail']=='slow':time.sleep(12);return s.send(201,{'ok':True})
        sec=s.headers.get('authorization','')[7:];pr=RL['pairs'].get(pid)
        if s.command=='POST' and not sub:
            if pr and pr['secret']!=sec:return s.send(409,{'error':'taken'})
            RL['pairs'][pid]={'secret':sec,'phone':None};return s.send(201,{'ok':True})
        if not pr:return s.send(404,{'error':'not paired'})
        if pr['secret']!=sec:return s.send(403,{'error':'forbidden'})
        if s.command=='GET':return s.send(200,{'phone':pr['phone']})
        if s.command=='DELETE':del RL['pairs'][pid];return s.send(200,{'ok':True})
        if sub=='sub':pr['phone']=json.loads(body)['keys'];return s.send(200,{'ok':True})
        if sub=='beat':
            RL['beats'].append(json.loads(body or b'{}'));d,RL['down']=RL['down'],None
            return s.send(200,{'phone':pr['phone'] is not None,'down':d})
        if sub=='push':
            if not pr['phone']:return s.send(409,{'error':'no phone'})
            if RL['fail']=='410':pr['phone']=None;return s.send(410,{'gone':True})
            RL['raw'].append(body);RL['pushes'].append(decrypt(body));return s.send(201,{'ok':True})
        s.send(405,{'error':'method'})
    do_GET=do_POST=do_PUT=do_DELETE=handle_one
rsrv=http.server.ThreadingHTTPServer(('127.0.0.1',8445),R);threading.Thread(target=rsrv.serve_forever,daemon=True).start()
def wsend(b):
    h=b'\x82'+(bytes([len(b)]) if len(b)<126 else b'\x7e'+struct.pack('>H',len(b)));socks[-1].sendall(h+b)
def variant(i,text,mine=False,unread=True,dt=5000):
    b=copy.deepcopy(cur['b']);mb=b['data']['get_slide_mailbox_for_iris_subscription'];n=mb['threads_by_folder']['edges'][i]['node']
    n['as_micg_interface']['is_unread']=unread;m=n['messages']['edges'][0]['node']['as_micg_interface']
    m.update(message_id='mid.'+text,timestamp_ms=str(int(time.time()*1000)+dt))
    other=[p for p in n['as_micg_interface']['participant_fbids'] if p!=mb['id']][0]
    m['sender_fbid']=mb['id'] if mine else other;m['content']={'__typename':'THMessageTextContent','text_body':text};return b,m
with sync_playwright() as p:
    import os;e=os.environ.get('EXT_DIR') or str(Path(__file__).resolve().parent.parent/'.output'/'chrome-mv3')  # chạy 'pnpm build' trước
    x=p.chromium.launch_persistent_context(tempfile.mkdtemp(),headless=True,channel='chromium',ignore_https_errors=True,args=[f'--disable-extensions-except={e}',f'--load-extension={e}','--host-resolver-rules=MAP www.threads.com 127.0.0.1:8443','--ignore-certificate-errors','--no-proxy-server','--disable-features=NativeNotifications'])
    sw=x.service_workers[0] if x.service_workers else x.wait_for_event('serviceworker')
    time.sleep(1)
    sw.evaluate("()=>{globalThis.L=[];const o=chrome.notifications.create.bind(chrome.notifications);chrome.notifications.create=(i,d)=>{L.push([i.slice(0,2),d.message,d.title,d.contextMessage||'']);return o(i,d)}}")
    sw.evaluate("async()=>chrome.storage.local.set({peekWait:3000})")  # chờ trang Đã ẩn 3 giây thay vì 30
    L=lambda:(time.sleep(1.2),sw.evaluate('()=>{const r=L.map(x=>x[1]);L.length=0;return r}'))[1]
    def W(t=15):  # chờ tab đọc Đã ẩn: tới khi có thông báo, rồi thêm 3 giây cho các thông báo sau. Trả về [title,message,context]
        r=[];end=time.time()+t;get=lambda:sw.evaluate('()=>{const r=L.map(x=>[x[2],x[1],x[3]]);L.length=0;return r}')
        while not r and time.time()<end:time.sleep(.5);r+=get()
        time.sleep(3);return r+get()
    HT=lambda:sw.evaluate("async()=>(await chrome.tabs.query({url:'https://www.threads.com/messages/hidden*'})).length")
    CNT=lambda n:[['Threads',f'Có {n} tin nhắn mới bị Threads đưa vào Đã ẩn','']]
    def up(k=1):  # số chưa xem ở Đã ẩn tăng k, rồi tải lại hộp thư
        b=copy.deepcopy(cur['b']);b['data']['get_slide_mailbox_for_iris_subscription']['hidden_metadata']['unseen_badge_count']+=k;cur['b']=b;go()
    ok=lambda n,g,w:(g==w or FAILED.append(n),print('PASS' if g==w else 'FAIL',n,g if g!=w else ''))
    pg=x.new_page();er=[];pg.on('pageerror',lambda e:er.append(str(e)));go=lambda:pg.goto('https://www.threads.com/messages')
    go();ok('first load silent',L(),[])
    ok('viewer known',sw.evaluate("async()=>!!(await chrome.storage.local.get('me')).me"),True)
    # Hộp thư không còn được báo: app Threads đã tự báo
    cur['b'],_=variant(0,'xhr-new');go();ok('inbox message silent',L(),[])
    mode['html']=True;cur['b'],_=variant(2,'html-new');go();ok('inbox via embedded html silent',L(),[])
    _,m=variant(3,'ws tiếng Việt {"');wsend(b'\x0d\x01\x00\xff{'+json.dumps({'d':json.dumps({'data':{'as_micg_interface':m}})}).encode()+b'\x00');ok('inbox via websocket silent',L(),[])
    b=copy.deepcopy(cur['b']);b['data']['get_slide_mailbox_for_iris_subscription']['requests_metadata']['unseen_badge_count']+=1;cur['b']=b;go();ok('request badge',len(L()),1)
    # Mặc định chưa bật hiện tên: chỉ báo số, không mở tab Đã ẩn
    cur['h']=hidden([(53,'Khách','tin',int(time.time()*1000))]);h0=hits['h'];up()
    ok('names off by default: count only',W(),CNT(1));ok('names off opens no tab',hits['h'],h0)
    sw.evaluate("async()=>chrome.storage.local.set({notify:{requests:true,hidden:true,hiddenNames:true}})")
    now=int(time.time()*1000)
    cur['h']=hidden([(50,'Lan Anh','Shop ơi còn áo size M không?',now-20000),(51,'Minh Tú','',now-10000),(52,'Người cũ','tin cũ',1700000000052)])
    up(2)
    ok('hidden shows sender and text',W(),[['Minh Tú','Đã gửi một nội dung không phải chữ','Đã ẩn'],['Lan Anh','Shop ơi còn áo size M không?','Đã ẩn']])
    ok('hidden count (helper tab count ignored)',sw.evaluate("async()=>(await chrome.storage.local.get('hidden')).hidden"),3)
    ok('helper tab opened once, closed',[hits['h']-h0,HT()],[1,0])
    ok('no names or text stored',any(k in json.dumps(sw.evaluate("async()=>[await chrome.storage.local.get(null),await chrome.storage.session.get(null)]"),ensure_ascii=False) for k in('Lan Anh','Shop ơi')),False)
    t=sw.evaluate("async()=>(await chrome.storage.local.get('today')).today");ok('today counts',[t['requests'],t['hidden']],[1,3])
    sw.evaluate("async()=>chrome.storage.local.set({notify:{requests:false,hidden:false,hiddenNames:true}})")
    b=copy.deepcopy(cur['b']);mb=b['data']['get_slide_mailbox_for_iris_subscription'];mb['requests_metadata']['unseen_badge_count']+=2;mb['hidden_metadata']['unseen_badge_count']+=1;cur['b']=b;h0=hits['h'];go();ok('switched off silent',L(),[]);ok('switched off opens no tab',hits['h'],h0)
    sw.evaluate("async()=>chrome.storage.local.set({notify:{requests:true,hidden:true,hiddenNames:true}})");go();ok('back on, no backlog',L(),[])
    ok('icon badge counts alerts',sw.evaluate("async()=>(await chrome.storage.local.get('unreadBadge')).unreadBadge"),4)
    d=sw.evaluate("async()=>{const s=await chrome.storage.local.get(null);return [s.stats,JSON.stringify(s.samples),s.unreadBadge]}");print(d[0],'badge',d[2],'samples',len(d[1]));ok('sample has no values','Vi' in d[1] or 'mid.' in d[1],False)
    eid=sw.url.split('/')[2];pp=x.new_page();pp.goto(f'chrome-extension://{eid}/popup.html');pp.set_viewport_size({'width':332,'height':300});time.sleep(.5);print(pp.inner_text('#st'));ok('page errors',er,[])
    pp.bring_to_front();time.sleep(.5)
    n=len(socks);b=copy.deepcopy(cur['b']);b['data']['get_slide_mailbox_for_iris_subscription']['hidden_metadata']['unseen_badge_count']+=1;cur['b']=b
    sw.evaluate("async()=>{await chrome.storage.local.set({lastRefresh:0});chrome.alarms.create('now',{when:Date.now()+500})}");
    # Trang Đã ẩn không có tin nào mới hơn lần báo trước: không báo lại tên, chỉ báo số
    ok('background refresh, known chats: count only',W(),CNT(1));print('reloaded',len(socks)>n)
    cur['h']=hidden([(50,'Lan Anh','Mình chuyển khoản rồi nhé',int(time.time()*1000)),(51,'Minh Tú','',now-10000)])
    up();ok('new message in known chat',W(),[['Lan Anh','Mình chuyển khoản rồi nhé','Đã ẩn']])
    cur['h']=None;t0=time.time();up();g=W();ok('hidden page empty: count-only fallback',g,CNT(1));ok('fallback within timeout',time.time()-t0<12,True)
    ok('helper tab closed after fallback',HT(),0)
    h0=hits['h'];up();up();ok('rise while in flight: one tab, summed count',[W(),hits['h']-h0,HT()],[CNT(2),1,0])
    ok('today counts all hidden',sw.evaluate("async()=>(await chrome.storage.local.get('today')).today.hidden"),1+2+1+1+1+2)
    # Chu kỳ tải lại: 30 phút mà lần cuối cách 10 phút thì không tải; đổi về 5 phút thì tải (đọc lại mỗi nhịp, không cần khởi động lại)
    for mins,want in((30,False),(5,True)):
        n=len(socks);sw.evaluate(f"async()=>{{await chrome.storage.local.set({{minutes:{mins},lastRefresh:Date.now()-600000}});chrome.alarms.create('now',{{when:Date.now()+500}})}}");time.sleep(4)
        ok(f'minutes={mins} reload',len(socks)>n,want)
    # ---- Telegram ----
    sw.evaluate("async()=>chrome.storage.local.set({tgApi:'http://127.0.0.1:8444',lastRefresh:Date.now(),minutes:30})")  # không tải lại giữa chừng
    tp=x.new_page();te=[];tp.on('pageerror',lambda e:te.append(str(e)));tp.set_viewport_size({'width':332,'height':700});tp.goto(f'chrome-extension://{eid}/popup.html');time.sleep(.5)
    tp.get_by_role('button',name='Cài đặt').click();time.sleep(.5)
    ST=lambda k:sw.evaluate(f"async()=>(await chrome.storage.local.get('{k}'))['{k}']??null")
    ask=lambda m:tp.evaluate("m=>chrome.runtime.sendMessage(m)",m)
    sends=lambda:[c for c in TG['calls'] if c['m']=='sendMessage']
    def until(f,t=10):
        end=time.time()+t
        while time.time()<end:
            v=f()
            if v:return v
            time.sleep(.3)
        return f()
    tp.fill('#tg-token','999:bad');tp.get_by_role('button',name='Kết nối').click()
    ok('tg bad token: error shown',until(lambda:tp.locator('#tg-err').count() and tp.inner_text('#tg-err')),'Unauthorized')
    ok('tg bad token: nothing stored',[ST('tg'),ST('tgPair')],[None,None])
    r=ask({'kind':'tgSetToken','token':' '+GOOD+' '});code=(ST('tgPair') or {}).get('code','')
    ok('tg good token: link has bot and code',[r.get('link'),len(code)>=12],[f'https://t.me/shop_bot?start={code}',True])
    ok('tg pairing view shown',until(lambda:tp.get_by_role('button',name='Mở bot trên Telegram').count()),1)
    TG['ups'].append({'update_id':501,'message':{'message_id':1,'text':'/start sai-ma','chat':{'id':555,'type':'private'}}})
    time.sleep(4);ok('tg wrong code ignored',[ST('tg')['chatId'],ST('tgPair')['offset']],[None,502])
    TG['ups'].append({'update_id':502,'message':{'message_id':2,'text':'/start '+code,'chat':{'id':777,'type':'private'}}})
    ok('tg /start code: chatId stored',until(lambda:(ST('tg') or {}).get('chatId')),777)
    time.sleep(1);ok('tg confirmation sent',[(c['b']['chat_id'],c['b']['text']) for c in sends()],[(777,'Đã kết nối. Tin mới ở Tin chờ / Đã ẩn sẽ được gửi về đây.')])
    ok('tg update offset acknowledged',any(c['m']=='getUpdates' and c['b'].get('offset')==503 for c in TG['calls']),True)
    ok('tg paired view shows bot',until(lambda:tp.get_by_text('@shop_bot').count()),1)
    del TG['calls'][:];tp.get_by_role('button',name='Gửi thử',exact=True).click()
    ok('tg test message',until(lambda:[c['b']['text'] for c in sends()]),['Gửi thử từ Báo tin Threads'])
    def last(n=1,t=8):  # đợi n tin Telegram mới, trả về [text, url nút]
        until(lambda:len(sends())>=n,t);r=[[c['b']['text'],c['b'].get('reply_markup',{}).get('inline_keyboard',[[{}]])[0][0].get('url'),c['b'].get('parse_mode')] for c in sends()];del TG['calls'][:];return r
    def req(k=1):
        b=copy.deepcopy(cur['b']);b['data']['get_slide_mailbox_for_iris_subscription']['requests_metadata']['unseen_badge_count']+=k;cur['b']=b;go()
    I='https://www.threads.com/messages'
    del TG['calls'][:];sw.evaluate("async()=>chrome.storage.local.set({notify:{requests:true,hidden:true,hiddenNames:false}})")
    up();ok('tg hidden count: desktop',W(),CNT(1));ok('tg hidden count: telegram + button',last(),[['🔒 <b>Đã ẩn</b>: có 1 tin nhắn mới',I+'/hidden','HTML']])
    sw.evaluate("async()=>chrome.storage.local.set({notify:{requests:true,hidden:true,hiddenNames:true}})")
    cur['h']=hidden([(54,'Bé <Na> & Co','Giá <b>1tr</b> & ship?',int(time.time()*1000))]);up()
    ok('tg hidden per chat: desktop',W(),[['Bé <Na> & Co','Giá <b>1tr</b> & ship?','Đã ẩn']])
    ok('tg hidden per chat: escaped name + text, chat button',last(),[['🔒 <b>Đã ẩn</b> · <b>Bé &lt;Na&gt; &amp; Co</b>\nGiá &lt;b&gt;1tr&lt;/b&gt; &amp; ship?',I+'/t/30000000000000054','HTML']])
    ok('tg no names stored',any(k in json.dumps(sw.evaluate("async()=>[await chrome.storage.local.get(null),await chrome.storage.session.get(null)]"),ensure_ascii=False) for k in('Bé','1tr')),False)
    req();ok('tg requests: desktop',len(L()),1);ok('tg requests: telegram',last(),[['📨 <b>Tin chờ</b>: có tin nhắn mới từ người bạn chưa theo dõi',I+'/requests','HTML']])
    sw.evaluate("async()=>{const{tg}=await chrome.storage.local.get('tg');await chrome.storage.local.set({tg:{...tg,on:false}})}")
    req();ok('tg off: desktop still',len(L()),1);time.sleep(1.5);ok('tg off: no telegram',len(sends()),0)
    sw.evaluate("async()=>{const{tg}=await chrome.storage.local.get('tg');await chrome.storage.local.set({tg:{...tg,on:true},notify:{requests:true,hidden:true,hiddenNames:true,desktop:false}})}")
    req();ok('desktop off: no notification',L(),[]);ok('desktop off: telegram still',len(last()),1)
    sw.evaluate("async()=>chrome.storage.local.set({notify:{requests:true,hidden:true,hiddenNames:true,desktop:true}})")
    TG['fail']='500';req();ok('tg 500: desktop still fires',len(L()),1)
    ok('tg 500: error recorded',until(lambda:(ST('tgErr') or {}).get('text')),'Telegram lỗi HTTP 500')
    ok('tg error shown in popup',until(lambda:tp.locator('#tg-err').count() and 'HTTP 500' in tp.inner_text('#tg-err')),True)
    ERR=lambda t:until(lambda:(ST('tgErr') or {}).get('text')==t,15) and t
    sw.evaluate("async()=>chrome.storage.local.set({tgErr:null})");TG['fail']='slow';t0=time.time();req();ok('tg timeout: desktop not delayed',[len(L()),time.time()-t0<8],[1,True])
    ok('tg timeout: error recorded',ERR('Telegram không trả lời (quá 10 giây)'),'Telegram không trả lời (quá 10 giây)')
    sw.evaluate("async()=>chrome.storage.local.set({tgErr:{text:'cũ',at:1}})")  # lỗi cũ: gửi được thì phải mất
    TG['fail']='429';del TG['calls'][:];req();L();ok('tg 429: one retry after retry_after, error cleared',[len(until(lambda:len(sends())>=2 and sends(),6) or []),until(lambda:ST('tgErr') is None,4)],[2,True])
    tp.evaluate("()=>{window.__c=null;Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.__c=t}}})}")
    tp.get_by_role('button',name='Sao chép chẩn đoán').click();d=until(lambda:tp.evaluate('()=>window.__c'))
    ok('diagnostics: no token, only paired/on',[GOOD in (d or ''),'shop_bot' in (d or ''),'777' in (d or ''),json.loads(d or '{}').get('tg')],[False,False,False,{'paired':True,'on':True}])
    tp.get_by_role('button',name='Ngắt kết nối').click()
    ok('tg unlink clears',until(lambda:ST('tg') is None and tp.locator('#tg-token').count()),1)
    del TG['calls'][:];req();L();time.sleep(1);ok('tg unlinked: no telegram',len(sends()),0)
    ok('popup page errors',te,[])
    # ---- Điện thoại (Web Push qua relay giả) ----
    sw.evaluate("async()=>chrome.storage.local.set({relayApi:'http://127.0.0.1:8445',notify:{requests:true,hidden:true,hiddenNames:true,desktop:true}})")
    pe=[];tp.on('pageerror',lambda e:pe.append(str(e)))
    PUSHES=lambda:RL['pushes']
    SHOTS=os.environ.get('SHOTS')  # thư mục: chụp popup ở từng trạng thái điện thoại để xem bằng mắt
    shot=lambda n:SHOTS and (time.sleep(.6),tp.locator('section:has(> h2:text-is("Gửi về điện thoại"))').screenshot(path=f'{SHOTS}/{n}.png'))
    def pushed(n=1,t=8):  # đợi n tin đẩy mới (đã giải mã), trả về rồi xoá
        until(lambda:len(RL['pushes'])>=n,t);r=list(RL['pushes']);del RL['pushes'][:];return r
    shot('1-not-paired');tp.get_by_role('button',name='Ghép điện thoại').click()
    ok('push pair: QR shown',until(lambda:tp.locator('#push-qr').count()),1)
    P=ST('push') or {};pid,sec=P.get('id',''),P.get('secret','')
    ok('push pair: registered with relay, secret only in header',[pid in RL['pairs'],len(sec)==43,any(sec in c['path'] for c in RL['calls']),all(c['auth']=='Bearer '+sec for c in RL['calls'])],[True,True,False,True])
    ok('push pair: waiting view, not paired',[tp.locator('#push-hint').count(),ST('push')['phone']],[1,None]);shot('2-waiting-qr')
    if SHOTS:Path(SHOTS,'qr.json').write_text(json.dumps({'link':f'http://127.0.0.1:8445/pair#{pid}.{sec}','d':tp.get_attribute('#push-qr path','d')}))  # để so với uqr ngoài test
    # Điện thoại quét QR: trang ghép gửi subscription lên relay (ở đây gọi thẳng relay giả bằng secret trong QR)
    import urllib.request
    rq=urllib.request.Request(f'http://127.0.0.1:8445/p/{pid}/sub',method='PUT',data=json.dumps({'endpoint':'https://push.example.invalid/x','keys':{'p256dh':b64u(UA),'auth':b64u(AUTH)}}).encode(),headers={'authorization':'Bearer '+sec,'content-type':'application/json'})
    urllib.request.urlopen(rq).read()
    ok('push pair: phone keys stored',until(lambda:(ST('push') or {}).get('phone')),{'p256dh':b64u(UA),'auth':b64u(AUTH)})
    ok('push pair: confirmation pushed (encrypted)',[m['t'] for m in pushed()],['Đã ghép với máy tính'])
    ok('push pair: first beat sent',until(lambda:RL['beats'][-1:]),[{'watch':True}])
    ok('push paired view',until(lambda:tp.get_by_text('Thông báo đẩy',exact=True).count()),1);shot('3-paired')
    del TG['calls'][:];req();ok('push requests: desktop',len(L()),1)
    ok('push requests: phone gets label + link',pushed(),[{'t':'Threads','b':'Có tin nhắn đang chờ mới từ người bạn chưa theo dõi','l':'Tin chờ','u':I+'/requests','tag':'requests'}])
    ok('push body is ciphertext',any(b'Threads' in r or 'chờ'.encode() in r for r in RL['raw']),False)
    cur['h']=hidden([(55,'Chị Hoa','Còn hàng không shop?',int(time.time()*1000))]);up()
    ok('push hidden per chat: desktop',W(),[['Chị Hoa','Còn hàng không shop?','Đã ẩn']])
    ok('push hidden per chat: phone gets name + text',pushed(),[{'t':'Chị Hoa','b':'Còn hàng không shop?','l':'Đã ẩn','u':I+'/t/30000000000000055','tag':'hidden:30000000000000055'}])
    ok('push no names stored',any(k in json.dumps(sw.evaluate("async()=>[await chrome.storage.local.get(null),await chrome.storage.session.get(null)]"),ensure_ascii=False) for k in('Chị Hoa','Còn hàng')),False)
    del TG['calls'][:];tp.get_by_role('button',name='Gửi thử',exact=True).first.click()
    ok('push test message',[m['t'] for m in pushed()],['Gửi thử từ Báo tin Threads'])
    # Công tắc tắt: không gửi gì lên điện thoại, relay thôi canh máy ngừng
    tp.get_by_text('Thông báo đẩy',exact=True).click()
    ok('push switch off: stored, relay told not to watch',[until(lambda:ST('push')['on'] is False),until(lambda:RL['beats'][-1:]==[{'watch':False}])],[True,True])
    req();ok('push off: desktop still',len(L()),1);time.sleep(1.5);ok('push off: nothing sent',PUSHES(),[])
    tp.get_by_text('Thông báo đẩy',exact=True).click();until(lambda:ST('push')['on'] is True)
    # Relay hỏng: thông báo trên máy không bị trễ, lỗi hiện ở popup, gửi được lại thì lỗi mất
    RL['fail']='down';t0=time.time();req();ok('relay down: desktop not delayed',[len(L()),time.time()-t0<8],[1,True])
    ok('relay down: error recorded',until(lambda:(ST('pushErr') or {}).get('text')),'Không kết nối được relay')
    ok('relay down: error shown in popup',until(lambda:tp.locator('#push-err').count() and 'Không kết nối được relay' in tp.inner_text('#push-err')),True);shot('4-error')
    RL['fail']='slow';t0=time.time();req();ok('relay slow: desktop not delayed',[len(L()),time.time()-t0<8],[1,True])
    ok('relay slow: timeout recorded',until(lambda:(ST('pushErr') or {}).get('text')=='Relay không trả lời (quá 10 giây)',15),True)
    RL['fail']=None;del RL['pushes'][:];req();L();ok('relay back: sent, error cleared',[len(pushed()),until(lambda:ST('pushErr') is None)],[1,True])
    # Máy chạy lại sau khi relay đã báo "máy ngừng": báo "chạy lại" lên điện thoại và Telegram (cả tin "đã ngừng")
    sw.evaluate("async()=>chrome.storage.local.set({tg:{token:'"+GOOD+"',bot:'shop_bot',chatId:777,on:true}})");del TG['calls'][:]
    since=int(time.time()*1000)-40*60000;RL['down']=since;nb=len(RL['beats'])
    sw.evaluate("async()=>{await chrome.storage.local.set({beatAt:0});chrome.alarms.create('now',{when:Date.now()+300})}")
    ok('beat on tick',until(lambda:len(RL['beats'])>nb),True)
    hm=lambda t:time.strftime('%H:%M',time.localtime(t/1000))
    g=pushed();ok('resume: phone told with outage window',[(m['t'],m['b']) for m in g][:1],[('Máy canh tin chạy lại',f'Đã ngừng từ {hm(since)} đến {hm(time.time()*1000)}')])
    ok('resume: telegram gets stopped + resumed',[c['b']['text'] for c in (until(lambda:len(sends())>=2 and sends()) or [])],[f'⚠️ Máy canh tin đã ngừng (không có tín hiệu từ {hm(since)})',f'✅ Máy canh tin chạy lại (ngừng từ {hm(since)} đến {hm(time.time()*1000)})'])
    nb=len(RL['beats']);sw.evaluate("async()=>chrome.alarms.create('now',{when:Date.now()+300})");time.sleep(2);ok('beat only every 5 minutes',len(RL['beats']),nb)
    sw.evaluate("async()=>chrome.storage.local.remove('tg')")
    tp.evaluate('()=>{window.__c=null}');tp.get_by_role('button',name='Đã sao chép').click();d=until(lambda:tp.evaluate('()=>window.__c'))  # nút đã đổi chữ sau lần sao chép ở phần Telegram
    ok('diagnostics: push only paired/on, no id/secret/keys',[any(k in (d or '') for k in (pid,sec,b64u(UA),b64u(AUTH))),json.loads(d or '{}').get('push')],[False,{'paired':True,'on':True}])
    # Điện thoại gỡ quyền (dịch vụ push trả 410): relay báo lại, popup nói điện thoại đã ngắt
    RL['fail']='410';req();L()
    ok('push 410: phone marked gone',until(lambda:(ST('push') or {}).get('gone')),True)
    ok('push 410: popup offers re-pair',until(lambda:tp.get_by_role('button',name='Ghép lại').count()),1);shot('5-phone-gone')
    RL['fail']=None;req();L();time.sleep(1.5);ok('push gone: nothing sent',PUSHES(),[])
    tp.get_by_role('button',name='Bỏ').click()
    ok('push unlink: relay pairing deleted, storage cleared',[until(lambda:ST('push') is None),pid in RL['pairs'],any(c['m']=='DELETE' and pid in c['path'] for c in RL['calls'])],[True,False,True])
    ok('push unlink: back to start',until(lambda:tp.get_by_role('button',name='Ghép điện thoại').count()),1)
    ok('push popup page errors',pe,[])
    x.close()
sys.exit(1 if FAILED else 0)
