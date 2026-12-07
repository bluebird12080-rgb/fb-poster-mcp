# FB Poster MCP (Real Chrome)

MCP server (TypeScript / Node.js) + Chrome Extension chạy trực tiếp trên **tab Chrome thật** đã đăng nhập sẵn Facebook để tránh checkpoint/ban, hỗ trợ:
- Đăng bài **tường cá nhân** (`fb_post_profile`)
- Đăng bài **1 Group** hoặc **nhiều Group theo link** có delay chống ban (`fb_post_group`, `fb_post_groups_batch`)
- Đăng bán **Facebook Marketplace** kèm nhiều ảnh (`fb_post_marketplace`)
- **Secret Guard (DLP)** tích hợp sẵn: tự động chặn tuyệt đối mọi bài đăng chứa API key, token, cookie, mật khẩu, tài khoản (`tk`/`mk`/`tài khoản`/`mật khẩu`) và chặn upload file giả mạo ảnh (kiểm tra magic bytes).

---

## 1. Cài đặt & Build

```bash
cd fb-poster-mcp
npm install
npm run build
```

## 2. Load Chrome Extension lên Chrome thật

1. Mở `chrome://extensions/` trên Chrome đang đăng nhập sẵn nick Facebook của bạn.
2. Bật **Developer mode** (góc trên bên phải).
3. Chọn **Load unpacked** → trỏ vào thư mục `fb-poster-mcp/extension`.
4. Pin extension **FB Poster MCP (Real Chrome)** lên thanh công cụ. Khi MCP server chạy, badge sẽ hiện chữ **`ON`** màu xanh lá (`ws://localhost:7225`).

## 3. Cấu hình đấu vào `mausbot` (hoặc MCP client bất kỳ)

```json
{
  "mcpServers": {
    "fb-poster": {
      "command": "node",
      "args": ["c:/Users/HTTGROUPS/Downloads/mausbot/fb-poster-mcp/mcp-server/dist/index.js"],
      "env": {
        "WS_PORT": "7225"
      }
    }
  }
}
```

> Tuỳ chọn: thêm `"ENABLE_RAW_BROWSER_TOOLS": "true"` nếu muốn bật thêm 24 tool điều khiển trình duyệt cấp thấp của `real-browser-mcp`. Mặc định tắt để giữ context gọn cho `mausbot`.

---

## 4. Danh sách 5 Tool MCP

| Tool | Khi nào dùng | Đầu vào chính | Đầu ra chính |
| :--- | :--- | :--- | :--- |
| `fb_check_session` | Gọi đầu tiên để check extension + trạng thái đăng nhập FB / checkpoint | `open_if_missing?` | `status` (`logged_in` / `logged_out` / `checkpoint` / `extension_disconnected`), `account_name`, `current_url` |
| `fb_post_profile` | Đăng bài text + ảnh lên tường cá nhân (`facebook.com/me`) | `content`, `image_paths?` (≤10 ảnh), `auto_submit?` (mặc định `false`) | `status` (`published` / `draft_ready` / `blocked_sensitive_data` / `checkpoint` / `error`), `images_attached` |
| `fb_post_group` | Đăng bài text + ảnh vào 1 Group theo link | `group_url`, `content`, `image_paths?`, `first_comment?`, `auto_submit?` | `status` (`published` / `pending_approval` / `draft_ready` / `blocked_sensitive_data` / `checkpoint` / `error`), `images_attached` |
| `fb_post_groups_batch` | Đăng lần lượt 1–20 Group theo link có delay ngẫu nhiên chống ban; tự dừng ngay nếu dính cảnh báo FB | `group_urls[]`, `content`, `image_paths?`, `delay_min_sec?` (45), `delay_max_sec?` (90), `auto_submit?` | `status`, `total`, `succeeded`, `failed`, `halted_early`, `results[]` |
| `fb_post_marketplace` | Đăng bán sản phẩm lên `facebook.com/marketplace/create/item` | `title`, `price`, `description`, `image_paths` (1–20 ảnh), `category?`, `condition?`, `location?`, `auto_submit?` | `status`, `fields_filled`, `images_attached` |

---

## 5. Lớp bảo mật Secret Guard (tự động chặn)

Trước khi gửi bất kỳ dữ liệu nào sang Chrome, `mcp-server/src/security/secret-guard.ts` và `mcp-server/src/utils/image-loader.ts` sẽ quét và **chặn ngay** (`status: "blocked_sensitive_data"`) nếu phát hiện:
- API keys / tokens: OpenAI (`sk-...`), Anthropic (`sk-ant-...`), Google/Gemini (`AIza...`), GitHub (`ghp_...`), AWS (`AKIA...`), Slack, Stripe, Telegram, JWT, Bearer token, Private Key PEM, Database URL có user:pass.
- Cookie phiên Facebook (`c_user=...`, `xs=...`).
- Tài khoản / mật khẩu tiếng Anh & tiếng Việt (`password=...`, `api_key=...`, `tk: ...`, `mk: ...`, `tài khoản: ...`, `mật khẩu: ...`).
- File nhạy cảm hoặc file giả đuôi ảnh (`.env`, `.json`, `.pem`, `.txt`, hoặc file đổi đuôi thành `.jpg` nhưng sai magic bytes).
