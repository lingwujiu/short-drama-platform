// ── 通用工具函数（所有页面共享） ─────────────────────────
const API = '';

async function api(path, opts = {}) {
  const resp = await fetch(API + path, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const text = await resp.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }

  if (!resp.ok) {
    const errMsg = data.error || data.message || resp.statusText || '请求失败';
    log('error', 'API', `${opts.method || 'GET'} ${path} → ${resp.status}: ${errMsg}`);
    throw new Error(errMsg);
  }

  return data;
}

function escHtml(str) {
  const el = document.createElement('span');
  el.textContent = str;
  return el.innerHTML;
}

function statusBadge(status) {
  const map = {
    draft: ['草稿', 'badge-draft'],
    generating: ['生成中', 'badge-generating'],
    completed: ['已完成', 'badge-completed'],
    failed: ['失败', 'badge-failed'],
  };
  const [text, cls] = map[status] || [status, 'badge-draft'];
  return `<span class="badge ${cls}">${text}</span>`;
}

function engineBadge(engine) {
  const label = engine === 'happyhorse' ? '欢乐马' : 'Seedance';
  return `<span class="badge badge-engine">${label}</span>`;
}

// ── Toast ──
function toast(msg, type = 'success') {
  const container = document.getElementById('toasts');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3000);
  log(type === 'error' ? 'error' : type === 'success' ? 'success' : 'info', 'UI', msg);
}

// ── 日志系统 ──
const _logs = [];
let _logPanelOpen = false;
let _logUnread = false;

function log(level, tag, message) {
  const entry = {
    time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
    level,
    tag,
    message,
  };
  _logs.push(entry);
  if (_logs.length > 200) _logs.shift();
  renderLogEntry(entry);

  if (!_logPanelOpen) {
    _logUnread = true;
    updateLogDot();
  }
}

function renderLogEntry(entry) {
  const list = document.getElementById('log-list');
  if (!list) return;
  // 移除空状态提示
  const empty = list.querySelector('.log-empty');
  if (empty) empty.remove();

  const div = document.createElement('div');
  div.className = `log-entry ${entry.level}`;
  div.innerHTML = `<span class="log-time">${entry.time}</span><span class="log-tag">${entry.tag}</span>${escHtml(entry.message)}`;
  list.appendChild(div);
  list.scrollTop = list.scrollHeight;
}

function renderAllLogs() {
  const list = document.getElementById('log-list');
  if (!list) return;
  if (!_logs.length) {
    list.innerHTML = '<div class="log-empty">暂无日志</div>';
    return;
  }
  list.innerHTML = '';
  _logs.forEach(entry => renderLogEntry(entry));
}

function toggleLogPanel() {
  _logPanelOpen = !_logPanelOpen;
  const panel = document.getElementById('log-panel');
  if (panel) panel.classList.toggle('open', _logPanelOpen);
  if (_logPanelOpen) {
    _logUnread = false;
    updateLogDot();
    const list = document.getElementById('log-list');
    if (list) list.scrollTop = list.scrollHeight;
  }
}

function clearLogs() {
  _logs.length = 0;
  const list = document.getElementById('log-list');
  if (list) list.innerHTML = '<div class="log-empty">暂无日志</div>';
}

function updateLogDot() {
  const dot = document.getElementById('log-dot');
  if (dot) dot.classList.toggle('show', _logUnread);
}

// ── 初始化日志面板 ──
function initLogPanel() {
  const header = document.querySelector('.header nav');
  if (!header) return;
  const btn = document.createElement('button');
  btn.className = 'log-btn';
  btn.title = '查看日志';
  btn.onclick = toggleLogPanel;
  btn.innerHTML = ' <span class="dot" id="log-dot"></span>';
  header.appendChild(btn);

  const panel = document.createElement('div');
  panel.id = 'log-panel';
  panel.className = 'log-panel';
  panel.innerHTML = `
    <div class="log-panel-header">
      <span>运行日志</span>
      <div style="display:flex;gap:6px">
        <button onclick="clearLogs()">清空</button>
        <button onclick="toggleLogPanel()">关闭</button>
      </div>
    </div>
    <div class="log-list" id="log-list">
      <div class="log-empty">暂无日志</div>
    </div>
  `;
  document.body.appendChild(panel);

  // 点击面板外关闭
  document.addEventListener('click', (e) => {
    if (!_logPanelOpen) return;
    const panel = document.getElementById('log-panel');
    if (panel.contains(e.target)) return;
    if (e.target.closest('.log-btn')) return;
    toggleLogPanel();
  });
}

// 页面加载后初始化
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initLogPanel);
} else {
  initLogPanel();
}
