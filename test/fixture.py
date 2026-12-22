"""Synthetic mailbox with the same shape as BarcelonaMessagesThreadListMailboxQuery. No real data."""
ME = "10000000000000001"

def user(i):
    return {"__typename": "THMessagingUser", "id": i, "username": f"user_{i[-2:]}", "name": f"User {i[-2:]}", "is_verified": False}

def thread(n):
    other, tid = f"200000000000000{n:02d}", f"300000000000000{n:02d}"
    ts = str(1700000000000 + n)
    return {"node": {
        "__typename": "SlideThread", "id": tid,
        "as_micg_interface": {"__typename": "THViewer1To1Thread", "id": tid, "participant_fbids": [ME, other],
                              "folder": "INBOX", "thread_type": "ONE_TO_ONE", "is_unread": False,
                              "timestamp_ms": ts, "mute_until_ms": "0"},
        "messages": {"edges": [{"node": {"__typename": "SlideMessage", "id": f"mid.old{n}", "content_type": "TEXT",
            "as_micg_interface": {"__typename": "TH1To1Message", "message_id": f"mid.old{n}", "thread_fbid": tid,
                                  "sender_fbid": other, "sender": user(other), "timestamp_ms": ts,
                                  "content": {"__typename": "THMessageTextContent", "text_body": f"old {n}"}}}}]}}}

def mailbox():
    return {"data": {"get_slide_mailbox_for_iris_subscription": {
        "id": ME, "threads_by_folder": {"edges": [thread(n) for n in range(10)]},
        "requests_metadata": {"unseen_badge_count": 0}, "hidden_metadata": {"unseen_badge_count": 0}}}}

def spam(n, name, text, ts):
    """Cuộc chat ở Đã ẩn (folder SPAM). text rỗng = tin không phải chữ (ảnh, sticker)."""
    t = thread(n); node = t["node"]; ti = node["as_micg_interface"]
    ti.update(folder="SPAM", is_unread=True, timestamp_ms=str(ts))
    m = node["messages"]["edges"][0]["node"]["as_micg_interface"]
    m.update(message_id=f"mid.spam{n}.{ts}", timestamp_ms=str(ts))
    m["sender"]["name"] = name
    m["content"] = {"__typename": "THMessageTextContent", "text_body": text} if text else {"__typename": "THMessageImageContent"}
    return t

def hidden(items):
    """Danh sách trang /messages/hidden: items = [(n, name, text, ts)]."""
    return {"data": {"get_slide_mailbox_for_iris_subscription": {
        "id": ME, "threads_by_folder": {"edges": [spam(*i) for i in items]},
        "requests_metadata": {"unseen_badge_count": 0}, "hidden_metadata": {"unseen_badge_count": 0}}}}
