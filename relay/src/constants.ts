// Hằng số dùng chung cho Worker và test. Không export từ src/index.ts: module chính của Worker chỉ được export handler / class.
export const WATCH_MS = 10 * 60_000; // quá 10 phút không có beat thì báo máy ngừng
// Tin cố định relay tự mã hoá khi máy tính im lặng quá 10 phút. Không có dữ liệu nào của quán.
export const DOWN_NOTICE = { t: 'Máy canh tin đã ngừng', b: 'Hơn 10 phút không nhận được tín hiệu từ máy tính. Kiểm tra máy, trình duyệt và tab Threads.', l: '', u: '', tag: 'watchdog' };
