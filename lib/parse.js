// Tách tin nhắn từ JSON của Threads. Không phụ thuộc doc_id hay tên query.
const str = (v) => (v == null ? '' : String(v));
const isObj = (v) => v && typeof v === 'object';

export function extract(root) {
  // diag: chỉ tên trường và số nhỏ trong *_metadata, và số cuộc chat theo folder. Không có tên, ID hay nội dung.
  const out = { me: null, requests: null, hidden: null, names: {}, msgs: [], threads: [], diag: { meta: {}, folders: {}, unread: {} } };
  const walk = (o, thread, depth) => {
    if (depth > 60) return;
    if (typeof o === 'string') {
      // Gói realtime hay nhét JSON trong chuỗi
      if (o.length > 20 && (o[0] === '{' || o[0] === '[')) {
        try { walk(JSON.parse(o), thread, depth + 1); } catch {}
      }
      return;
    }
    if (!isObj(o)) return;
    if (Array.isArray(o)) { for (const x of o) walk(x, thread, depth + 1); return; }

    if (o.threads_by_folder && o.id) out.me = str(o.id); // id của mailbox = id của chính mình
    if (isObj(o.requests_metadata) && Number.isInteger(o.requests_metadata.unseen_badge_count))
      out.requests = o.requests_metadata.unseen_badge_count;
    // Đã ẩn: cùng response hộp thư có hidden_metadata, cùng kiểu với requests_metadata
    if (isObj(o.hidden_metadata) && Number.isInteger(o.hidden_metadata.unseen_badge_count))
      out.hidden = o.hidden_metadata.unseen_badge_count;
    for (const k in o) if (/_metadata$/.test(k) && isObj(o[k])) out.diag.meta[k] = small(o[k]);
    if (isObj(o.as_micg_interface) && 'is_unread' in o.as_micg_interface) {
      thread = o.as_micg_interface;
      const f = /^[A-Z_]{1,30}$/.test(thread.folder) ? thread.folder : '?';
      out.diag.folders[f] = (out.diag.folders[f] || 0) + 1;
      // Số cuộc chat còn chưa đọc theo folder: xem việc chỉ mở danh sách có làm chúng thành "đã đọc" không
      if (thread.is_unread === true) out.diag.unread[f] = (out.diag.unread[f] || 0) + 1;
      // Cuộc chat và folder của nó, để đếm tổng số ở Tin chờ (PENDING) và Đã ẩn (SPAM)
      const tid = str(thread.id || o.id);
      if (tid && f !== '?') out.threads.push({ id: tid, folder: f });
    }
    if (o.id && o.username) out.names[str(o.id)] = str(o.name || o.username);

    if (o.message_id && o.sender_fbid) {
      const c = isObj(o.content) ? o.content : {};
      out.msgs.push({
        id: str(o.message_id),
        thread: str(o.thread_fbid),
        sender: str(o.sender_fbid),
        name: str(o.sender?.name || o.sender?.username),
        text: str(c.text_body).slice(0, 300),
        ts: Number(o.timestamp_ms) || 0,
        unread: thread ? !!thread.is_unread : null, // null = không rõ (realtime)
        // folder của cuộc chat chứa tin này (INBOX / PENDING / SPAM), null = không rõ
        folder: thread && /^[A-Z_]{1,30}$/.test(thread.folder) ? thread.folder : null,
        mutedUntil: thread ? Number(thread.mute_until_ms) || 0 : 0,
      });
    }
    for (const k in o) walk(o[k], thread, depth + 1);
  };
  walk(root, null, 0);
  return out;
}

// Giữ số nguyên nhỏ (số đếm) và true/false; còn lại chỉ ghi kiểu, để không lộ ID
function small(o) {
  const r = {};
  for (const k of Object.keys(o).slice(0, 30)) {
    const v = o[k];
    r[k] = Number.isInteger(v) && Math.abs(v) < 100000 ? v : typeof v === 'boolean' ? v : v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
  }
  return r;
}

// Response có thể có tiền tố for(;;); và nhiều dòng JSON
export function parseBody(text) {
  const t = text.replace(/^\s*for\s*\(;;\);/, '');
  try { return [JSON.parse(t)]; } catch {}
  const r = [];
  for (const l of t.split('\n')) if (l.trim()) try { r.push(JSON.parse(l)); } catch {}
  return r;
}

// Lấy các khối {...} hợp lệ nằm giữa header nhị phân của một frame
export function jsonIn(text) {
  const r = [];
  let i = 0, tries = 0;
  while (tries++ < 50 && (i = text.indexOf('{', i)) !== -1) {
    let d = 0, inS = false, esc = false, j = i;
    for (; j < text.length; j++) {
      const ch = text[j];
      if (esc) esc = false;
      else if (inS) { if (ch === '\\') esc = true; else if (ch === '"') inS = false; }
      else if (ch === '"') inS = true;
      else if (ch === '{') d++;
      else if (ch === '}' && --d === 0) break;
    }
    if (j < text.length) {
      try { r.push(JSON.parse(text.slice(i, j + 1))); i = j + 1; continue; } catch {}
    }
    i++;
  }
  return r;
}

// Chỉ giữ tên trường và kiểu, bỏ mọi giá trị. Dùng cho phần chẩn đoán.
export function shape(v, depth = 0) {
  if (typeof v === 'string' && (v[0] === '{' || v[0] === '[')) {
    try { return { '<json>': shape(JSON.parse(v), depth + 1) }; } catch {}
  }
  if (!isObj(v)) return v === null ? 'null' : typeof v;
  if (depth > 14) return '...';
  if (Array.isArray(v)) return v.length ? [shape(v[0], depth + 1)] : [];
  const o = {};
  for (const k of Object.keys(v).slice(0, 60))
    o[/^[A-Za-z_]\w{0,60}$/.test(k) && !/\d{5}/.test(k) ? k : '<key>'] =
      k === '__typename' && /^\w{1,60}$/.test(v[k]) ? v[k] : shape(v[k], depth + 1);
  return o;
}
