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

## Cách dùng thử ngay (30 giây)

### Bước 1: Bật Viewer cục bộ để test nhanh
Double-click file `start-viewer.bat` (giữ cửa sổ terminal mở trong lúc dùng thử ở chế độ local).

### Bước 2: Cài Extension lên Chrome
1. Mở Chrome và truy cập `chrome://extensions/`.
2. Bật công tắc **Chế độ dành cho nhà phát triển (Developer mode)** ở góc trên bên phải.
3. Bấm **Tải tiện ích đã giải nén (Load unpacked)** → chọn thư mục **`extension/`**.

### Bước 3: Mở file ZIP trên Google Drive
1. Vào Google Drive, **chọn** hoặc **mở preview** bất kỳ file `.zip` nào (Storyline / Rise / SCORM).
2. Bấm nút **`▶ Mở xem Story / HTML`** hiện ở góc dưới bên phải (hoặc **chuột phải** vào file `.zip` → chọn **`▶ Mở xem Story / HTML từ ZIP`**).
3. Extension tự mở tab mới và phát thẳng `story.html` / `index.html` toàn màn hình!
   - Góc trên bên phải có nút `⋮` mờ (di chuột vào mới rõ) để đổi file HTML khác (ví dụ chuyển sang `index_lms.html`), tải lại bản mới từ Drive hoặc mở file `.zip` từ máy tính.

---

## Triển khai 1 lần cho cả team (không cần bật `start-viewer.bat`)

Để bạn và đồng nghiệp **chỉ cần cài duy nhất thư mục `extension/`** mà không bao giờ phải chạy `start-viewer.bat`:

1. Đưa thư mục **`viewer/`** (chỉ 7 file tĩnh nhỏ) lên một host HTTPS miễn phí bất kỳ:
   - **Cloudflare Pages (nhanh nhất ~10 giây):** Vào [dash.cloudflare.com](https://dash.cloudflare.com) → *Workers & Pages* → *Create* → *Pages* → *Direct Upload* → kéo thả thư mục `viewer/` → lấy URL dạng `https://drive-story-viewer.pages.dev/`.
   - **Netlify Drop:** Kéo thả thư mục `viewer/` vào [app.netlify.com/drop](https://app.netlify.com/drop) → lấy URL dạng `https://....netlify.app/`.
   - **GitHub Pages:** Đẩy thư mục `viewer/` lên repo GitHub Pages → lấy URL dạng `https://<org>.github.io/<repo>/`.
2. Mở file `extension/config.js` và thay dòng `DEFAULT_VIEWER_URL` bằng URL HTTPS vừa tạo (hoặc bấm icon Extension trên Chrome → dán URL vào ô **URL trang Viewer** → bấm **Lưu**).
3. Gửi thư mục `extension/` cho đồng nghiệp → họ chỉ cần **Load unpacked** 1 lần trên Chrome là dùng ngay!

> **Lưu ý bảo mật:** Host HTTPS chỉ chứa 7 file vỏ giao diện tĩnh. Khi xem khóa học, toàn bộ file ZIP được truyền nội bộ trong Chrome từ Extension sang bộ nhớ OPFS trên máy người dùng — **không có dữ liệu khóa học nào được gửi lên host HTTPS**.

---

## Chạy kiểm thử tự động

```powershell
node --test tests
```
