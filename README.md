# Drive Story Viewer

Chrome Extension cho phép chọn file `.zip` trên **Google Drive** (Articulate Storyline 360, Rise 360, SCORM / HTML5) → bấm **1 click** → mở thẳng `story.html` / `index.html` sang một tab mới mà không cần tải về giải nén thủ công.

- **100% xử lý cục bộ trên trình duyệt (OPFS + Service Worker):** Không upload bất kỳ byte nào của file ZIP ra máy chủ bên ngoài.
- **Tự động vượt cảnh báo file >100 MB của Google Drive** và hỗ trợ nhiều tài khoản Google (`/u/0/`, `/u/1/`...) dùng sẵn phiên đăng nhập Chrome (không cần cấu hình Google OAuth).
- **Hỗ trợ file 100–500 MB mượt mà:** Đọc bảng mục lục ZIP theo yêu cầu (< 50 ms), phát và tua video/audio (`206 Partial Content`), tự cache tạm mở lại tức thì.
- **Tương thích Storyline 360, Rise 360, SCORM:** Hỗ trợ đầy đủ `story.html`, `scormcontent/index.html`, `index.html`, `index_lms.html` (kèm SCORM 1.2/2004 API giả lập tránh popup lỗi thiếu LMS) và cả trường hợp ZIP có thư mục bọc ngoài.

---

## Cấu trúc thư mục

- `extension/` — Chrome Extension (Manifest V3) cài lên Chrome.
- `viewer/` — Trang Viewer tĩnh (~25 KB, không backend, không dependencies) chạy hoàn toàn trên trình duyệt.
- `start-viewer.bat` — Chạy nhanh trang Viewer ở máy cục bộ (`http://127.0.0.1:4173/`) để dùng thử ngay.
- `tests/` — Bộ test tự động (`node --test tests`).

---

## Cách cài đặt cho cả team (chỉ 1 link tải gọn — không có code thừa)

Trang Viewer tĩnh đã triển khai sẵn tại **`https://vietnmf8.github.io/zip/`** và cấu hình mặc định trong Extension.

1. Tải gói cài đặt siêu gọn cho team (~15 KB):
   **https://vietnmf8.github.io/zip/DriveStoryViewer-Team.zip**
2. Giải nén ra 1 thư mục cố định trên máy (ví dụ `D:\DriveStoryViewer`).
3. Mở Chrome và truy cập `chrome://extensions/` → bật **Chế độ dành cho nhà phát triển (Developer mode)** ở góc trên phải.
4. Bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục **`extension/`**.
5. Vào Google Drive, **chọn** hoặc **mở preview** bất kỳ file `.zip` / tệp nén nào → bấm nút **`▶ Mở xem Story / HTML`** ở góc dưới bên phải (hoặc **chuột phải** → **`▶ Mở xem Story / HTML từ ZIP`**) là mở thẳng `story.html` / `index.html` sang tab mới!

### Cách cập nhật bản mới cho đồng nghiệp (chỉ 2 click)
Khi biểu tượng **Drive Story Viewer** trên Chrome hiện nhãn đỏ **`NEW`**:
1. Nháy đúp vào file **`Cap-nhat.bat`** trong thư mục `DriveStoryViewer` (chờ ~3 giây báo `HOAN TAT`).
2. Bấm biểu tượng **Drive Story Viewer** trên thanh Chrome → bấm nút **`↻ Tải lại Extension`** trong khung vàng là xong!

> **Lưu ý bảo mật:** Trang `https://vietnmf8.github.io/zip/` chỉ chứa 7 file vỏ giao diện tĩnh. Toàn bộ file ZIP được truyền nội bộ trong Chrome từ Extension sang bộ nhớ OPFS cục bộ trên máy người dùng — **0 byte dữ liệu khóa học rời khỏi máy của bạn**.

---

## Phát triển / test cục bộ (tùy chọn)

Nếu muốn chỉnh sửa và test Viewer ở máy cục bộ:
1. Chạy `start-viewer.bat` (mở tại `http://127.0.0.1:4173/`).
2. Bấm icon Extension trên Chrome → nhập `http://127.0.0.1:4173/` → bấm **Lưu**.

---

## Chạy kiểm thử tự động

```powershell
node --test tests
```
