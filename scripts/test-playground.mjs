import http from 'http';
import { ExtensionBridge } from '../mcp-server/dist/bridge.js';
import { facebookTools } from '../mcp-server/dist/tools/facebook/index.js';

const WS_PORT = parseInt(process.env.WS_PORT || '7225', 10);
const UI_PORT = parseInt(process.env.UI_PORT || '7226', 10);

const bridge = new ExtensionBridge({ port: WS_PORT });
const toolMap = new Map(facebookTools.map(t => [t.name, t]));

const HTML = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>FB Poster MCP — Live Test Playground</title>
  <style>
    * { box-sizing: border-box; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; background: #0f172a; color: #e2e8f0; padding: 20px; }
    .wrap { max-width: 960px; margin: 0 auto; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    .status-bar { display: flex; align-items: center; gap: 12px; padding: 12px 16px; background: #1e293b; border-radius: 10px; margin-bottom: 18px; }
    .dot { width: 12px; height: 12px; border-radius: 50%; background: #ef4444; }
    .dot.on { background: #22c55e; box-shadow: 0 0 8px #22c55e; }
    .tabs { display: flex; gap: 8px; margin-bottom: 14px; flex-wrap: wrap; }
    .tab { padding: 8px 14px; border-radius: 8px; border: 1px solid #334155; background: #1e293b; color: #cbd5e1; cursor: pointer; font-weight: 600; }
    .tab.active { background: #2563eb; border-color: #3b82f6; color: #fff; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 18px; margin-bottom: 16px; }
    label { display: block; font-size: 13px; color: #94a3b8; margin: 10px 0 4px; }
    input[type="text"], input[type="number"], textarea, select {
      width: 100%; padding: 9px 11px; border-radius: 8px; border: 1px solid #475569;
      background: #0f172a; color: #f8fafc; font-size: 14px;
    }
    textarea { min-height: 90px; resize: vertical; }
    .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .chk { display: flex; align-items: center; gap: 8px; margin-top: 12px; color: #fbbf24; font-size: 13px; }
    button.run { margin-top: 14px; padding: 10px 18px; border: none; border-radius: 8px; background: #22c55e; color: #052e16; font-weight: 700; cursor: pointer; font-size: 14px; }
    button.run:disabled { opacity: 0.5; cursor: wait; }
    pre { background: #020617; border: 1px solid #334155; border-radius: 10px; padding: 14px; overflow-x: auto; font-size: 13px; color: #38bdf8; min-height: 110px; }
    .hint { font-size: 12px; color: #94a3b8; margin-top: 4px; }
  </style>
</head>
<body>
<div class="wrap">
  <h1>FB Poster MCP — Live Test Playground</h1>
  <div class="status-bar">
    <div id="dot" class="dot"></div>
    <div id="statusText">Đang kiểm tra kết nối Chrome Extension (ws://localhost:${WS_PORT})...</div>
  </div>

  <div class="tabs">
    <button class="tab active" data-tool="fb_check_session">1. Check Session</button>
    <button class="tab" data-tool="fb_post_profile">2. Đăng Cá Nhân</button>
    <button class="tab" data-tool="fb_post_group">3. Đăng 1 Group</button>
    <button class="tab" data-tool="fb_post_groups_batch">4. Đăng Nhiều Group</button>
    <button class="tab" data-tool="fb_post_marketplace">5. Đăng Marketplace</button>
  </div>

  <div class="card" id="formArea"></div>

  <div class="card">
    <div style="font-size:13px;color:#94a3b8;margin-bottom:8px;">Output JSON (đúng schema trả về cho mausbot):</div>
    <pre id="output">{ "ready": true }</pre>
  </div>
</div>

<script>
  let currentTool = 'fb_check_session';

  async function pollStatus() {
    try {
      const r = await fetch('/api/status');
      const d = await r.json();
      const dot = document.getElementById('dot');
      const txt = document.getElementById('statusText');
      if (d.connected) {
        dot.classList.add('on');
        txt.textContent = 'Chrome Extension ĐÃ KẾT NỐI (ws://localhost:' + d.wsPort + ') — Sẵn sàng test!';
      } else {
        dot.classList.remove('on');
        txt.textContent = 'CHƯA KẾT NỐI Chrome Extension — Vào chrome://extensions -> Load unpacked thư mục fb-poster-mcp/extension';
      }
    } catch {}
  }
  setInterval(pollStatus, 2000);
  pollStatus();

  const forms = {
    fb_check_session: \`
      <label class="chk"><input type="checkbox" id="open_if_missing" checked /> Tự mở tab facebook.com nếu chưa mở</label>
      <button class="run" onclick="runTool()">Chạy fb_check_session</button>
    \`,
    fb_post_profile: \`
      <label>Nội dung bài đăng (content)</label>
      <textarea id="content" placeholder="Test đăng bài cá nhân từ FB Poster MCP..."></textarea>
      <label>Đường dẫn ảnh local (mỗi dòng 1 đường dẫn, tuỳ chọn)</label>
      <textarea id="image_paths" style="min-height:55px" placeholder="C:\\\\Users\\\\...\\\\anh1.jpg"></textarea>
      <label class="chk"><input type="checkbox" id="auto_submit" /> Tự bấm nút Đăng (bỏ tích = chỉ điền sẵn để bạn xem trước)</label>
      <button class="run" onclick="runTool()">Chạy fb_post_profile</button>
    \`,
    fb_post_group: \`
      <label>Link Facebook Group (group_url)</label>
      <input type="text" id="group_url" placeholder="https://www.facebook.com/groups/..." />
      <label>Nội dung bài đăng (content)</label>
      <textarea id="content" placeholder="Test đăng bài vào group..."></textarea>
      <label>Đường dẫn ảnh local (mỗi dòng 1 đường dẫn, tuỳ chọn)</label>
      <textarea id="image_paths" style="min-height:55px" placeholder="C:\\\\Users\\\\...\\\\anh1.jpg"></textarea>
      <label class="chk"><input type="checkbox" id="auto_submit" /> Tự bấm nút Đăng (bỏ tích = chỉ điền sẵn để xem trước)</label>
      <button class="run" onclick="runTool()">Chạy fb_post_group</button>
    \`,
    fb_post_groups_batch: \`
      <label>Danh sách Link Group (mỗi dòng 1 link)</label>
      <textarea id="group_urls" style="min-height:70px" placeholder="https://www.facebook.com/groups/111\\nhttps://www.facebook.com/groups/222"></textarea>
      <label>Nội dung bài đăng (content)</label>
      <textarea id="content" placeholder="Nội dung đăng đa group..."></textarea>
      <label>Đường dẫn ảnh local (mỗi dòng 1 đường dẫn, tuỳ chọn)</label>
      <textarea id="image_paths" style="min-height:50px"></textarea>
      <div class="row">
        <div><label>Delay tối thiểu (giây)</label><input type="number" id="delay_min_sec" value="45" min="15" /></div>
        <div><label>Delay tối đa (giây)</label><input type="number" id="delay_max_sec" value="90" min="20" /></div>
      </div>
      <label class="chk"><input type="checkbox" id="auto_submit" /> Tự bấm nút Đăng</label>
      <button class="run" onclick="runTool()">Chạy fb_post_groups_batch</button>
    \`,
    fb_post_marketplace: \`
      <div class="row">
        <div><label>Tiêu đề sản phẩm (title)</label><input type="text" id="title" placeholder="iPhone 15 Pro Max 256GB" /></div>
        <div><label>Giá (price - số)</label><input type="number" id="price" value="25000000" /></div>
      </div>
      <div class="row">
        <div><label>Hạng mục (category - tuỳ chọn)</label><input type="text" id="category" placeholder="Electronics hoặc Đồ điện tử" /></div>
        <div><label>Tình trạng (condition)</label>
          <select id="condition">
            <option value="new">new (Mới)</option>
            <option value="used_like_new" selected>used_like_new (Như mới)</option>
            <option value="used_good">used_good (Tốt)</option>
            <option value="used_fair">used_fair (Khá)</option>
          </select>
        </div>
      </div>
      <label>Mô tả (description)</label>
      <textarea id="description" placeholder="Mô tả chi tiết sản phẩm..."></textarea>
      <label>Đường dẫn ảnh sản phẩm (bắt buộc ít nhất 1 ảnh, mỗi dòng 1 đường dẫn)</label>
      <textarea id="image_paths" style="min-height:55px" placeholder="C:\\\\Users\\\\...\\\\sp1.jpg"></textarea>
      <label class="chk"><input type="checkbox" id="auto_submit" /> Tự bấm Tiếp -> Đăng (khuyên bỏ tích khi test lần đầu)</label>
      <button class="run" onclick="runTool()">Chạy fb_post_marketplace</button>
    \`,
  };

  function renderForm() {
    document.getElementById('formArea').innerHTML = forms[currentTool];
  }

  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentTool = btn.dataset.tool;
      renderForm();
    });
  });
  renderForm();

  function parseLines(id) {
    const el = document.getElementById(id);
    if (!el) return undefined;
    const arr = el.value.split(/\\r?\\n/).map(s => s.trim()).filter(Boolean);
    return arr.length ? arr : undefined;
  }

  async function runTool() {
    const out = document.getElementById('output');
    const btn = document.querySelector('button.run');
    btn.disabled = true;
    out.textContent = 'Đang chạy ' + currentTool + '... (xem tab Chrome thật của bạn)';

    let params = {};
    if (currentTool === 'fb_check_session') {
      params = { open_if_missing: document.getElementById('open_if_missing').checked };
    } else if (currentTool === 'fb_post_profile') {
      params = {
        content: document.getElementById('content').value,
        image_paths: parseLines('image_paths'),
        auto_submit: document.getElementById('auto_submit').checked,
      };
    } else if (currentTool === 'fb_post_group') {
      params = {
        group_url: document.getElementById('group_url').value,
        content: document.getElementById('content').value,
        image_paths: parseLines('image_paths'),
        auto_submit: document.getElementById('auto_submit').checked,
      };
    } else if (currentTool === 'fb_post_groups_batch') {
      params = {
        group_urls: parseLines('group_urls') || [],
        content: document.getElementById('content').value,
        image_paths: parseLines('image_paths'),
        delay_min_sec: Number(document.getElementById('delay_min_sec').value || 45),
        delay_max_sec: Number(document.getElementById('delay_max_sec').value || 90),
        auto_submit: document.getElementById('auto_submit').checked,
      };
    } else if (currentTool === 'fb_post_marketplace') {
      params = {
        title: document.getElementById('title').value,
        price: Number(document.getElementById('price').value || 0),
        category: document.getElementById('category').value.trim() || undefined,
        condition: document.getElementById('condition').value,
        description: document.getElementById('description').value,
        image_paths: parseLines('image_paths') || [],
        auto_submit: document.getElementById('auto_submit').checked,
      };
    }

    try {
      const r = await fetch('/api/call', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: currentTool, params }),
      });
      const data = await r.json();
      out.textContent = JSON.stringify(data, null, 2);
    } catch (e) {
      out.textContent = 'Fetch error: ' + e.message;
    } finally {
      btn.disabled = false;
    }
  }
</script>
</body>
</html>`;

await bridge.start();
console.log(`[Playground] WebSocket bridge listening on ws://localhost:${WS_PORT}`);

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(HTML);
    return;
  }

  if (req.method === 'GET' && req.url === '/api/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ connected: bridge.isConnected(), wsPort: WS_PORT }));
    return;
  }

  if (req.method === 'POST' && req.url === '/api/call') {
    let body = '';
    for await (const chunk of req) body += chunk;
    try {
      const { tool, params } = JSON.parse(body);
      const def = toolMap.get(tool);
      if (!def) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unknown tool: ${tool}` }));
        return;
      }
      const result = await def.handler(bridge, params || {});
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result.structuredContent ?? result));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'error', error: err instanceof Error ? err.message : String(err) }));
    }
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(UI_PORT, '127.0.0.1', () => {
  console.log(`[Playground] Test UI running at http://localhost:${UI_PORT}`);
});
