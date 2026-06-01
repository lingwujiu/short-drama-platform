// ── 集成的 Seedance + Happy Horse 工作台 API ────────────
// 从 seedance-lan-web-github 提取并集成，无需单独启动工作台
import { createReadStream, createWriteStream, existsSync, readFileSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { mkdir, access, writeFile, rename, readFile, unlink } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';

const __dir = dirname(import.meta.url.replace('file://', ''));

// ── 配置（从主 server 的 process.env 读取）────────────────
function cfg() {
  return {
    ARK_BASE_URL: process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com',
    ARK_API_KEY: process.env.ARK_API_KEY || '',
    DEFAULT_MODEL: process.env.ARK_MODEL || '',
    BACKUP_DIR: process.env.BACKUP_DIR || join(__dir, 'backups'),
    TASK_PRESET_DIR: process.env.TASK_PRESET_DIR || join(__dir, 'task-presets'),
    UPLOAD_DIR: process.env.UPLOAD_DIR || join(__dir, 'uploaded-media'),
    MAX_REQUEST_BODY_BYTES: Number(process.env.MAX_REQUEST_BODY_BYTES || 220 * 1024 * 1024),
    MAX_VIDEO_UPLOAD_BYTES: Number(process.env.MAX_VIDEO_UPLOAD_BYTES || 120 * 1024 * 1024),
    MAX_AUDIO_UPLOAD_BYTES: Number(process.env.MAX_AUDIO_UPLOAD_BYTES || 40 * 1024 * 1024),
    PUBLIC_UPLOAD_ENDPOINT: String(process.env.PUBLIC_UPLOAD_ENDPOINT || '').trim(),
    PUBLIC_UPLOAD_TOKEN: String(process.env.PUBLIC_UPLOAD_TOKEN || '').trim(),
    PUBLIC_UPLOAD_PROVIDER: String(process.env.PUBLIC_UPLOAD_PROVIDER || 'tmpfiles').trim().toLowerCase(),
    ENABLE_AUTO_BACKUP: String(process.env.ENABLE_AUTO_BACKUP || 'true').toLowerCase() === 'true',
    TASK_WATCH_POLL_MS: Number(process.env.TASK_WATCH_POLL_MS || 5000),
    TASK_WATCH_TIMEOUT_MS: Number(process.env.TASK_WATCH_TIMEOUT_MS || 30 * 60 * 1000),
  };
}

function ensureDirs(c) {
  for (const dir of [c.BACKUP_DIR, c.TASK_PRESET_DIR, c.UPLOAD_DIR]) {
    mkdirSync(dir, { recursive: true });
  }
}

const backupInFlight = new Map();
const taskWatchInFlight = new Map();

// ── 从 workbench 复制的核心函数 ──────────────────────────
function json(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let tooLarge = false;
    const contentLength = Number(req.headers['content-length'] || 0);
    if (maxBytes && contentLength > maxBytes) {
      reject(new Error(`Body too large: ${contentLength} bytes`));
      return;
    }
    req.on('data', (chunk) => {
      if (tooLarge) return;
      raw += chunk;
      if (maxBytes && raw.length > maxBytes) {
        tooLarge = true;
        reject(new Error(`Body too large: > ${maxBytes} bytes`));
      }
    });
    req.on('end', () => {
      if (!raw) { resolve({}); return; }
      try { resolve(JSON.parse(raw)); }
      catch { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function resolveBaseUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.origin;
  } catch { return ''; }
}

function extractVideoUrl(taskData) {
  return (
    taskData?.playback_url ||
    taskData?.download_url ||
    taskData?.video_url ||
    taskData?.content?.video_url ||
    taskData?.output?.video_url ||
    taskData?.data?.video_url ||
    taskData?.result?.video_url ||
    ''
  );
}

function inferExtFromUrl(videoUrl) {
  try {
    const parsed = new URL(videoUrl);
    const ext = extname(parsed.pathname || '').toLowerCase();
    if (ext && ext.length <= 8) return ext;
  } catch {}
  return '';
}

function inferExtFromContentType(contentType) {
  const normalized = String(contentType || '').toLowerCase();
  if (normalized.includes('video/mp4')) return '.mp4';
  if (normalized.includes('video/quicktime')) return '.mov';
  if (normalized.includes('video/webm')) return '.webm';
  return '';
}

async function fileExists(filePath) {
  try { await access(filePath); return true; }
  catch { return false; }
}

function parseDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(String(dataUrl || ''));
  if (!match) return null;
  return { mime: match[1].toLowerCase(), b64: match[2].replace(/\s+/g, '') };
}

function extFromMime(mime) {
  const map = {
    'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm',
    'video/x-matroska': '.mkv', 'video/x-msvideo': '.avi', 'video/mpeg': '.mpeg',
    'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav',
    'audio/x-wav': '.wav', 'audio/mp4': '.m4a', 'audio/aac': '.aac',
    'audio/ogg': '.ogg', 'audio/webm': '.webm', 'audio/flac': '.flac',
  };
  return map[mime] || '';
}

function sendFile(req, res, filePath) {
  const ext = extname(filePath).toLowerCase();
  const typeMap = {
    '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
    '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
    '.mpeg': 'video/mpeg', '.mpg': 'video/mpeg', '.json': 'application/json; charset=utf-8',
  };
  const contentType = typeMap[ext] || 'application/octet-stream';
  const size = statSync(filePath).size;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Number(m[2]) : size - 1;
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < size) {
        const safeEnd = Math.min(end, size - 1);
        res.writeHead(206, {
          'Content-Type': contentType, 'Content-Length': safeEnd - start + 1,
          'Content-Range': `bytes ${start}-${safeEnd}/${size}`,
          'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store, max-age=0',
        });
        createReadStream(filePath, { start, end: safeEnd }).pipe(res);
        return;
      }
    }
    res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' });
    res.end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType, 'Content-Length': size,
    'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store, max-age=0',
  });
  createReadStream(filePath).pipe(res);
}

function buildTaskDownloadUrl(req, taskId, baseUrl = '') {
  const host = req.headers.host || '127.0.0.1';
  const url = new URL(`http://${host}/api/task-download/${encodeURIComponent(taskId)}`);
  if (baseUrl) url.searchParams.set('base_url', baseUrl);
  return url.toString();
}

function decorateTaskForClient(taskData, req, baseUrl = '') {
  if (!taskData?.id) return taskData;
  const downloadUrl = buildTaskDownloadUrl(req, taskData.id, baseUrl);
  return { ...taskData, playback_url: downloadUrl, download_url: downloadUrl };
}

function parseTaskListItems(data) {
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.tasks)) return data.tasks;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data)) return data;
  return [];
}

function getTaskId(taskData) {
  return String(taskData?.id || taskData?.task_id || taskData?.taskId || '').trim();
}

function parseTaskTimeMs(value) {
  if (value == null || value === '') return 0;
  if (value instanceof Date) { const t = value.getTime(); return Number.isFinite(t) ? t : 0; }
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  const text = String(value).trim();
  if (!text) return 0;
  if (/^\d+$/.test(text)) { const n = Number(text); return n < 1e11 ? n * 1000 : n; }
  const t = new Date(text).getTime();
  return Number.isFinite(t) ? t : 0;
}

function toIsoTaskTime(value, fallbackMs = 0) {
  const t = parseTaskTimeMs(value) || fallbackMs;
  return t ? new Date(t).toISOString() : null;
}

function queryTaskIds(queryParams) {
  return queryParams.getAll('filter.task_ids').flatMap(i => i.split(',')).map(i => i.trim()).filter(Boolean);
}

function matchesTaskListFilters(task, queryParams, requestedTaskIds = []) {
  const statusFilter = String(queryParams.get('filter.status') || '').trim().toLowerCase();
  if (statusFilter && String(task?.status || '').toLowerCase() !== statusFilter) return false;
  const modelFilter = String(queryParams.get('filter.model') || '').trim();
  if (modelFilter && String(task?.model || '') !== modelFilter) return false;
  if (requestedTaskIds.length > 0) {
    const id = getTaskId(task);
    if (!requestedTaskIds.includes(id)) return false;
  }
  return true;
}

// ── 备份系统 ─────────────────────────────────────────────
async function getLocalBackupFilePath(taskId) {
  const c = cfg();
  const metadataPath = join(c.BACKUP_DIR, `${taskId}.json`);
  if (await fileExists(metadataPath)) {
    try {
      const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
      if (metadata?.backup_file) {
        const fp = join(c.BACKUP_DIR, metadata.backup_file);
        if (await fileExists(fp)) return fp;
      }
    } catch {}
  }
  for (const ext of ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.mpeg']) {
    const fp = join(c.BACKUP_DIR, `${taskId}${ext}`);
    if (await fileExists(fp)) return fp;
  }
  return '';
}

async function readLocalBackupTask(req, taskId, baseUrl) {
  if (!taskId) return null;
  const c = cfg();
  const backupPath = await getLocalBackupFilePath(taskId);
  if (!backupPath) return null;
  const metadataPath = join(c.BACKUP_DIR, `${taskId}.json`);
  let metadata = {};
  if (await fileExists(metadataPath)) {
    try { metadata = JSON.parse(await readFile(metadataPath, 'utf8')); } catch {}
  }
  const stat = statSync(backupPath);
  const fallbackMs = stat.mtimeMs || Date.now();
  const createdAt = toIsoTaskTime(metadata.created_at || metadata.backup_started_at, fallbackMs);
  const updatedAt = toIsoTaskTime(metadata.updated_at || metadata.backup_completed_at, fallbackMs);
  const downloadUrl = buildTaskDownloadUrl(req, taskId, baseUrl);
  return {
    id: taskId, task_id: taskId, model: metadata.model || '',
    status: metadata.status || 'succeeded',
    created_at: createdAt, updated_at: updatedAt || createdAt,
    content: { video_url: downloadUrl },
    playback_url: downloadUrl, download_url: downloadUrl,
    _backup: { status: 'saved', file: metadata.backup_file || backupPath.split('/').pop(), backup_completed_at: metadata.backup_completed_at || null },
    _local_only: true,
  };
}

async function doBackup(taskId, videoUrl, taskData) {
  const c = cfg();
  await mkdir(c.BACKUP_DIR, { recursive: true });
  const startedAt = new Date().toISOString();
  const metadataBase = {
    task_id: taskId, source_video_url: videoUrl,
    status: taskData?.status || '', model: taskData?.model || '',
    created_at: taskData?.created_at || null, updated_at: taskData?.updated_at || null,
    backup_started_at: startedAt,
  };
  const videoRes = await fetch(videoUrl);
  if (!videoRes.ok || !videoRes.body) throw new Error(`下载视频失败: HTTP ${videoRes.status}`);
  const ext = inferExtFromUrl(videoUrl) || inferExtFromContentType(videoRes.headers.get('content-type')) || '.mp4';
  const videoFilename = `${taskId}${ext}`;
  const videoPath = join(c.BACKUP_DIR, videoFilename);
  const tempPath = `${videoPath}.part`;
  await pipeline(Readable.fromWeb(videoRes.body), createWriteStream(tempPath));
  await writeFile(join(c.BACKUP_DIR, `${taskId}.json`), JSON.stringify({
    ...metadataBase, backup_file: videoFilename, backup_completed_at: new Date().toISOString(),
  }, null, 2), 'utf8');
  await rename(tempPath, videoPath);
  return { status: 'saved', path: videoPath };
}

async function ensureBackup(taskId, videoUrl, taskData) {
  const c = cfg();
  const metadataPath = join(c.BACKUP_DIR, `${taskId}.json`);
  if (await fileExists(metadataPath)) return { status: 'exists', path: metadataPath };
  const ext = inferExtFromUrl(videoUrl) || '.mp4';
  const fp = join(c.BACKUP_DIR, `${taskId}${ext}`);
  if (await fileExists(fp)) return { status: 'exists', path: fp };
  if (backupInFlight.has(taskId)) return backupInFlight.get(taskId);
  const promise = doBackup(taskId, videoUrl, taskData)
    .catch((error) => ({ status: 'error', message: error.message || '备份失败' }))
    .finally(() => { backupInFlight.delete(taskId); });
  backupInFlight.set(taskId, promise);
  return promise;
}

async function attachAutoBackupInfo(taskData) {
  const c = cfg();
  if (!c.ENABLE_AUTO_BACKUP) return { ...taskData, _backup: { status: 'disabled' } };
  const taskId = taskData?.id;
  const status = taskData?.status;
  const videoUrl = extractVideoUrl(taskData);
  if (!taskId || status !== 'succeeded' || !videoUrl) return { ...taskData, _backup: { status: 'pending' } };
  const result = await ensureBackup(taskId, videoUrl, taskData);
  return { ...taskData, _backup: result };
}

async function fetchTaskFromArk(taskId, targetBaseUrl, apiKey) {
  return fetch(`${targetBaseUrl}/api/v3/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  });
}

async function watchTaskUntilBackedUp(taskId, targetBaseUrl, apiKey) {
  const c = cfg();
  if (!taskId || !apiKey || !c.ENABLE_AUTO_BACKUP) return { status: 'disabled' };
  const watchKey = `${targetBaseUrl}::${taskId}`;
  if (taskWatchInFlight.has(watchKey)) return taskWatchInFlight.get(watchKey);
  const promise = (async () => {
    const startedAt = Date.now();
    while (Date.now() - startedAt < c.TASK_WATCH_TIMEOUT_MS) {
      try {
        const upstream = await fetchTaskFromArk(taskId, targetBaseUrl, apiKey);
        const text = await upstream.text();
        let data;
        try { data = JSON.parse(text); } catch { data = { raw: text }; }
        if (!upstream.ok) return { status: 'stopped', reason: `upstream-${upstream.status}` };
        const status = String(data?.status || '').toLowerCase();
        const videoUrl = extractVideoUrl(data);
        if (status === 'succeeded' && videoUrl) {
          const result = await ensureBackup(taskId, videoUrl, data);
          if (result?.status === 'saved' || result?.status === 'exists') return result;
        } else if (['failed', 'cancelled', 'expired', 'deleted'].includes(status)) {
          return { status: 'stopped', reason: status };
        }
      } catch (error) {
        console.error(`Task watcher failed for ${taskId}:`, error);
      }
      await new Promise(r => setTimeout(r, c.TASK_WATCH_POLL_MS));
    }
    return { status: 'timeout' };
  })().finally(() => { taskWatchInFlight.delete(watchKey); });
  taskWatchInFlight.set(watchKey, promise);
  return promise;
}

// ── Seedance 任务 API ─────────────────────────────────────
export async function handleCreateTask(req, res) {
  const c = cfg();
  const apiKey = c.ARK_API_KEY;
  if (!apiKey) { json(res, 500, { error: '服务器未配置 ARK_API_KEY' }); return; }
  const body = await readJsonBody(req, c.MAX_REQUEST_BODY_BYTES);
  if (!body.model && !c.DEFAULT_MODEL) { json(res, 400, { error: '请填写 model，或在服务端配置 ARK_MODEL' }); return; }
  const targetBaseUrl = resolveBaseUrl(body.api_base_url) || c.ARK_BASE_URL;
  const clientState = body && typeof body._client_state === 'object' ? body._client_state : null;
  const payload = { ...body, model: body.model || c.DEFAULT_MODEL };
  delete payload.api_base_url; delete payload.api_key; delete payload._client_state;
  const upstream = await fetch(`${targetBaseUrl}/api/v3/contents/generations/tasks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (upstream.ok && data?.id) {
    try {
      const presetPath = join(c.TASK_PRESET_DIR, `${data.id}.json`);
      await writeFile(presetPath, JSON.stringify({ task_id: data.id, saved_at: new Date().toISOString(), client_state: clientState, payload }, null, 2), 'utf8');
      data._restore = { available: true };
    } catch (error) { console.error(`Failed to save task preset for ${data.id}:`, error); }
    watchTaskUntilBackedUp(data.id, targetBaseUrl, apiKey).catch((error) => {
      console.error(`Failed to watch task ${data.id} for backup:`, error);
    });
  }
  json(res, upstream.status, data);
}

export async function handleQueryTask(req, res, taskId, baseUrl) {
  const c = cfg();
  const apiKey = c.ARK_API_KEY;
  if (!apiKey) {
    const localTask = await readLocalBackupTask(req, taskId, baseUrl);
    if (localTask) { json(res, 200, localTask); return; }
    json(res, 500, { error: '服务器未配置 ARK_API_KEY' }); return;
  }
  const targetBaseUrl = resolveBaseUrl(baseUrl) || c.ARK_BASE_URL;
  const upstream = await fetchTaskFromArk(taskId, targetBaseUrl, apiKey);
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (upstream.ok) {
    data = await attachAutoBackupInfo(data);
    data = decorateTaskForClient(data, req, baseUrl);
  } else {
    const localTask = await readLocalBackupTask(req, taskId, baseUrl);
    if (localTask) { json(res, 200, localTask); return; }
  }
  json(res, upstream.status, data);
}

export async function handleListTasks(req, res, queryParams, baseUrl) {
  const c = cfg();
  const apiKey = c.ARK_API_KEY;
  const requestedTaskIds = queryTaskIds(queryParams);
  const localItems = await listLocalBackupTasks(req, queryParams, baseUrl);
  let remoteItems = [];
  let upstreamWarning = '';
  if (apiKey) {
    try {
      const targetBaseUrl = resolveBaseUrl(baseUrl) || c.ARK_BASE_URL;
      const upstreamUrl = new URL(`${targetBaseUrl}/api/v3/contents/generations/tasks`);
      const allowed = ['page_num', 'page_size', 'filter.status', 'filter.model', 'filter.service_tier'];
      for (const key of allowed) {
        const value = queryParams.get(key);
        if (value) upstreamUrl.searchParams.set(key, value);
      }
      for (const taskId of requestedTaskIds) upstreamUrl.searchParams.append('filter.task_ids', taskId);
      const upstream = await fetch(upstreamUrl.toString(), {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      });
      const text = await upstream.text();
      let data;
      try { data = JSON.parse(text); } catch { data = { raw: text }; }
      if (upstream.ok) {
        remoteItems = await Promise.all(
          parseTaskListItems(data)
            .filter((item) => matchesTaskListFilters(item, queryParams, requestedTaskIds))
            .map((item) => attachAutoBackupInfo(item).then((task) => decorateTaskForClient(task, req, baseUrl)))
        );
      } else {
        upstreamWarning = data?.error?.message || data?.message || data?.error || `upstream-${upstream.status}`;
      }
    } catch (error) { upstreamWarning = error?.message || 'upstream fetch failed'; }
  } else if (localItems.length === 0) {
    json(res, 500, { error: 'Server ARK_API_KEY is not configured' }); return;
  } else {
    upstreamWarning = 'server ARK_API_KEY is not configured; showing local backups only';
  }
  const mergedById = new Map();
  for (const item of localItems) { const id = getTaskId(item); if (id) mergedById.set(id, item); }
  for (const item of remoteItems) { const id = getTaskId(item); if (id) mergedById.set(id, { ...mergedById.get(id), ...item }); }
  const mergedItems = Array.from(mergedById.values()).sort((a, b) => {
    return (parseTaskTimeMs(b.updated_at || b.created_at)) - (parseTaskTimeMs(a.updated_at || a.created_at));
  });
  const pageNum = Math.max(1, Number(queryParams.get('page_num') || 1) || 1);
  const pageSize = Math.max(1, Math.min(200, Number(queryParams.get('page_size') || 20) || 20));
  const start = (pageNum - 1) * pageSize;
  json(res, 200, {
    items: mergedItems.slice(start, start + pageSize),
    total: mergedItems.length, page_num: pageNum, page_size: pageSize,
    source: { local: localItems.length, remote: remoteItems.length },
    warning: upstreamWarning || undefined,
  });
}

async function listLocalBackupTasks(req, queryParams, baseUrl) {
  const c = cfg();
  if (!existsSync(c.BACKUP_DIR)) return [];
  const requestedTaskIds = queryTaskIds(queryParams);
  const tasks = [];
  for (const entry of readdirSync(c.BACKUP_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const metadataPath = join(c.BACKUP_DIR, entry.name);
    let metadata = null;
    try { metadata = JSON.parse(readFileSync(metadataPath, 'utf8')); } catch { continue; }
    const taskId = getTaskId(metadata) || entry.name.replace(/\.json$/i, '');
    if (!taskId) continue;
    const backupPath = await getLocalBackupFilePath(taskId);
    if (!backupPath) continue;
    const stat = statSync(metadataPath);
    const fallbackMs = stat.mtimeMs || Date.now();
    const createdAt = toIsoTaskTime(metadata.created_at || metadata.backup_started_at, fallbackMs);
    const updatedAt = toIsoTaskTime(metadata.updated_at || metadata.backup_completed_at, fallbackMs);
    const downloadUrl = buildTaskDownloadUrl(req, taskId, baseUrl);
    const task = {
      id: taskId, task_id: taskId, model: metadata.model || '',
      status: metadata.status || 'succeeded',
      created_at: createdAt, updated_at: updatedAt || createdAt,
      content: { video_url: metadata.source_video_url || downloadUrl },
      playback_url: downloadUrl, download_url: downloadUrl,
      _backup: { status: 'saved', file: metadata.backup_file || backupPath.split('/').pop(), backup_completed_at: metadata.backup_completed_at || null },
      _local_only: true,
    };
    if (matchesTaskListFilters(task, queryParams, requestedTaskIds)) tasks.push(task);
  }
  tasks.sort((a, b) => parseTaskTimeMs(b.updated_at || b.created_at) - parseTaskTimeMs(a.updated_at || a.created_at));
  return tasks;
}

export async function handleDeleteTask(req, res, taskId, baseUrl) {
  const c = cfg();
  const apiKey = c.ARK_API_KEY;
  if (!apiKey) { json(res, 500, { error: '服务器未配置 ARK_API_KEY' }); return; }
  const targetBaseUrl = resolveBaseUrl(baseUrl) || c.ARK_BASE_URL;
  const upstream = await fetch(`${targetBaseUrl}/api/v3/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
  });
  if (upstream.status === 204) { json(res, 200, { ok: true, id: taskId, message: '任务已取消或删除' }); return; }
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  json(res, upstream.status, data);
}

export async function handleDownloadTaskVideo(req, res, taskId, baseUrl) {
  const c = cfg();
  const localBackupPath = await getLocalBackupFilePath(taskId);
  if (localBackupPath) { sendFile(req, res, localBackupPath); return; }
  const apiKey = c.ARK_API_KEY;
  if (!apiKey) { json(res, 500, { error: '服务器未配置 ARK_API_KEY' }); return; }
  const targetBaseUrl = resolveBaseUrl(baseUrl) || c.ARK_BASE_URL;
  const upstream = await fetchTaskFromArk(taskId, targetBaseUrl, apiKey);
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!upstream.ok) { json(res, upstream.status, data); return; }
  const status = data.status || '';
  const videoUrl = extractVideoUrl(data);
  if (status !== 'succeeded' || !videoUrl) { json(res, 409, { error: '任务未完成，暂无可下载成片', status }); return; }
  ensureBackup(taskId, videoUrl, data).catch(() => ({ status: 'error' }));
  res.writeHead(302, { Location: videoUrl });
  res.end();
}

export async function handleGetTaskResult(req, res, taskId, baseUrl) {
  const c = cfg();
  const apiKey = c.ARK_API_KEY;
  if (!apiKey) {
    const localTask = await readLocalBackupTask(req, taskId, baseUrl);
    if (localTask) {
      json(res, 200, { task_id: taskId, status: localTask.status || 'succeeded', video_url: localTask.download_url, has_video: true, _backup: localTask._backup });
      return;
    }
    json(res, 500, { error: '服务器未配置 ARK_API_KEY' }); return;
  }
  const targetBaseUrl = resolveBaseUrl(baseUrl) || c.ARK_BASE_URL;
  const upstream = await fetchTaskFromArk(taskId, targetBaseUrl, apiKey);
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!upstream.ok) {
    const localTask = await readLocalBackupTask(req, taskId, baseUrl);
    if (localTask) {
      json(res, 200, { task_id: taskId, status: localTask.status || 'succeeded', video_url: localTask.download_url, has_video: true, _backup: localTask._backup });
      return;
    }
    json(res, upstream.status, data); return;
  }
  const videoUrl = extractVideoUrl(data);
  json(res, 200, { task_id: taskId, status: data.status || 'unknown', video_url: buildTaskDownloadUrl(req, taskId, baseUrl) || videoUrl || '', has_video: Boolean(videoUrl) });
}

export async function handleGetTaskRestore(req, res, taskId) {
  const c = cfg();
  const presetPath = join(c.TASK_PRESET_DIR, `${taskId}.json`);
  if (!await fileExists(presetPath)) { json(res, 404, { error: '未找到该任务的恢复配置', task_id: taskId }); return; }
  json(res, 200, JSON.parse(await readFile(presetPath, 'utf8')));
}

// ── 上传 API ─────────────────────────────────────────────
export async function handleUploadVideo(req, res) {
  const c = cfg();
  const body = await readJsonBody(req, c.MAX_REQUEST_BODY_BYTES);
  const parsed = parseDataUrl(body.data_url);
  if (!parsed) { json(res, 400, { error: 'data_url 无效，必须是 data:video/...;base64,... 格式' }); return; }
  if (!parsed.mime.startsWith('video/')) { json(res, 400, { error: `仅支持视频上传，当前 mime=${parsed.mime}` }); return; }
  const buffer = Buffer.from(parsed.b64, 'base64');
  if (buffer.length > c.MAX_VIDEO_UPLOAD_BYTES) { json(res, 413, { error: `视频过大，当前 ${buffer.length} bytes，限制 ${c.MAX_VIDEO_UPLOAD_BYTES} bytes` }); return; }
  await mkdir(c.UPLOAD_DIR, { recursive: true });
  const ext = extFromMime(parsed.mime) || '.mp4';
  const rawName = String(body.filename || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const safeName = rawName ? rawName.replace(/\.[^.]+$/, '').replace(/\.+/g, '_') : '';
  const filename = `${Date.now()}-${randomUUID()}${safeName ? `-${safeName}` : ''}${ext}`;
  const filePath = join(c.UPLOAD_DIR, filename);
  await writeFile(filePath, buffer);
  const host = req.headers.host || '127.0.0.1';
  const publicUrl = `http://${host}/uploaded-media/${encodeURIComponent(filename)}`;
  let relayUrl = '', relayError = '';
  if (c.PUBLIC_UPLOAD_ENDPOINT || c.PUBLIC_UPLOAD_PROVIDER === 'tmpfiles') {
    try { relayUrl = await relayToPublic(filePath, filename, parsed.mime); }
    catch (error) { relayError = error.message || '公网中转失败'; }
  }
  json(res, 200, {
    ok: true, filename, size: buffer.length, mime: parsed.mime,
    url: relayUrl || publicUrl, local_url: publicUrl, public_url: relayUrl || '',
    relay: { enabled: Boolean(c.PUBLIC_UPLOAD_ENDPOINT || c.PUBLIC_UPLOAD_PROVIDER === 'tmpfiles'), success: Boolean(relayUrl), endpoint: c.PUBLIC_UPLOAD_ENDPOINT || '', provider: c.PUBLIC_UPLOAD_PROVIDER || '', error: relayError || '' },
  });
}

export async function handleUploadAudio(req, res) {
  const c = cfg();
  const body = await readJsonBody(req, c.MAX_REQUEST_BODY_BYTES);
  const parsed = parseDataUrl(body.data_url);
  if (!parsed) { json(res, 400, { error: 'data_url invalid, expected data:audio/...;base64,...' }); return; }
  if (!parsed.mime.startsWith('audio/')) { json(res, 400, { error: `audio uploads only, current mime=${parsed.mime}` }); return; }
  const buffer = Buffer.from(parsed.b64, 'base64');
  if (buffer.length > c.MAX_AUDIO_UPLOAD_BYTES) { json(res, 413, { error: `audio too large: ${buffer.length} bytes, limit ${c.MAX_AUDIO_UPLOAD_BYTES}` }); return; }
  await mkdir(c.UPLOAD_DIR, { recursive: true });
  const ext = extFromMime(parsed.mime) || '.mp3';
  const rawName = String(body.filename || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const safeName = rawName ? rawName.replace(/\.[^.]+$/, '').replace(/\.+/g, '_') : '';
  const filename = `${Date.now()}-${randomUUID()}${safeName ? `-${safeName}` : ''}${ext}`;
  const filePath = join(c.UPLOAD_DIR, filename);
  await writeFile(filePath, buffer);
  const host = req.headers.host || '127.0.0.1';
  const publicUrl = `http://${host}/uploaded-media/${encodeURIComponent(filename)}`;
  let relayUrl = '', relayError = '';
  if (c.PUBLIC_UPLOAD_ENDPOINT || c.PUBLIC_UPLOAD_PROVIDER === 'tmpfiles') {
    try { relayUrl = await relayToPublic(filePath, filename, parsed.mime); }
    catch (error) { relayError = error.message || 'public relay failed'; }
  }
  json(res, 200, {
    ok: true, filename, size: buffer.length, mime: parsed.mime,
    url: relayUrl || publicUrl, local_url: publicUrl, public_url: relayUrl || '',
    relay: { enabled: Boolean(c.PUBLIC_UPLOAD_ENDPOINT || c.PUBLIC_UPLOAD_PROVIDER === 'tmpfiles'), success: Boolean(relayUrl), endpoint: c.PUBLIC_UPLOAD_ENDPOINT || '', provider: c.PUBLIC_UPLOAD_PROVIDER || '', error: relayError || '' },
  });
}

async function relayToPublic(filePath, filename, mime) {
  const c = cfg();
  if (c.PUBLIC_UPLOAD_ENDPOINT) {
    const buffer = await readFile(filePath);
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime || 'application/octet-stream' }), filename);
    form.append('filename', filename);
    const headers = {};
    if (c.PUBLIC_UPLOAD_TOKEN) headers.Authorization = `Bearer ${c.PUBLIC_UPLOAD_TOKEN}`;
    const upstream = await fetch(c.PUBLIC_UPLOAD_ENDPOINT, { method: 'POST', headers, body: form });
    const text = await upstream.text();
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(`公网上传服务返回非 JSON，HTTP ${upstream.status}`); }
    if (!upstream.ok) throw new Error(data.error || data.message || `公网上传失败，HTTP ${upstream.status}`);
    const url = data.url || data.public_url || data.data?.url || data.result?.url || '';
    const normalized = String(url || '').trim();
    if (!normalized || (!normalized.startsWith('https://') && !normalized.startsWith('http://')))
      throw new Error('公网上传服务未返回可用 URL');
    return normalized;
  }
  if (c.PUBLIC_UPLOAD_PROVIDER === 'tmpfiles') {
    const buffer = await readFile(filePath);
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime || 'application/octet-stream' }), filename);
    const upstream = await fetch('https://tmpfiles.org/api/v1/upload', { method: 'POST', body: form });
    const text = await upstream.text();
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(`tmpfiles 返回非 JSON，HTTP ${upstream.status}`); }
    if (!upstream.ok || data?.status !== 'success') throw new Error(data?.error || data?.message || `tmpfiles 上传失败，HTTP ${upstream.status}`);
    let pageUrl = String(data?.data?.url || '').trim();
    if (!pageUrl) throw new Error('tmpfiles 未返回 URL');
    pageUrl = pageUrl.replace('http://', 'https://');
    return pageUrl.replace('https://tmpfiles.org/', 'https://tmpfiles.org/dl/');
  }
  return '';
}

// ── 本地媒体列表 ─────────────────────────────────────────
export function handleListLocalVideos(req, res) {
  const c = cfg();
  const videoExts = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.mpeg', '.mpg']);
  if (!existsSync(c.UPLOAD_DIR)) { json(res, 200, { items: [] }); return; }
  const host = req.headers.host || '127.0.0.1';
  const root = c.UPLOAD_DIR;
  const items = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const ext = extname(entry.name).toLowerCase();
    if (!videoExts.has(ext)) continue;
    const filePath = join(root, entry.name);
    const stat = statSync(filePath);
    const localUrl = `http://${host}/uploaded-media/${encodeURIComponent(entry.name)}`;
    items.push({
      url: localUrl, local_url: localUrl, public_url: '',
      filename: entry.name, name: entry.name, size: stat.size,
      mime: ext === '.mov' ? 'video/quicktime' : ext === '.webm' ? 'video/webm' : 'video/mp4',
      saved_at: stat.mtime.toISOString(),
    });
  }
  items.sort((a, b) => String(b.saved_at).localeCompare(String(a.saved_at)));
  json(res, 200, { items: items.slice(0, 120) });
}

export async function handleDeleteLocalVideo(req, res, filename) {
  const c = cfg();
  const decoded = decodeURIComponent(String(filename || '').trim());
  if (!decoded || decoded.includes('/') || decoded.includes('\\')) { json(res, 400, { error: 'Invalid filename' }); return; }
  const filePath = join(c.UPLOAD_DIR, decoded);
  if (!await fileExists(filePath)) { json(res, 404, { error: 'File not found', filename: decoded }); return; }
  await unlink(filePath);
  json(res, 200, { ok: true, filename: decoded });
}

export function handleServeUploadedMedia(req, res, pathname) {
  const c = cfg();
  const filename = decodeURIComponent(pathname.replace('/uploaded-media/', '').trim());
  if (!filename || filename.includes('/') || filename.includes('\\')) { json(res, 400, { error: '非法文件名' }); return; }
  const filePath = join(c.UPLOAD_DIR, filename);
  if (!existsSync(filePath)) { json(res, 404, { error: '文件不存在' }); return; }
  sendFile(req, res, filePath);
}

// ── 直接调用函数（供 server.mjs 内部使用）────────────────
export async function createTaskDirect(payload) {
  const c = cfg();
  if (!c.ARK_API_KEY) throw new Error('服务器未配置 ARK_API_KEY');
  const upstream = await fetch(`${c.ARK_BASE_URL}/api/v3/contents/generations/tasks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.ARK_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (upstream.ok && data?.id) {
    // 保存预设 + 后台备份
    try {
      const presetPath = join(c.TASK_PRESET_DIR, `${data.id}.json`);
      await mkdir(c.TASK_PRESET_DIR, { recursive: true });
      await writeFile(presetPath, JSON.stringify({ task_id: data.id, saved_at: new Date().toISOString(), payload }, null, 2), 'utf8');
    } catch {}
    watchTaskUntilBackedUp(data.id, c.ARK_BASE_URL, c.ARK_API_KEY).catch(() => {});
  }
  return data;
}

export async function queryTaskDirect(taskId) {
  const c = cfg();
  // 先查本地备份
  const localPath = await getLocalBackupFilePath(taskId);
  if (localPath) {
    const metadataPath = join(c.BACKUP_DIR, `${taskId}.json`);
    let metadata = {};
    if (await fileExists(metadataPath)) {
      try { metadata = JSON.parse(await readFile(metadataPath, 'utf8')); } catch {}
    }
    return {
      status: 'succeeded',
      video_url: `/api/task-download/${taskId}`,
      output: { video_url: `/api/task-download/${taskId}` },
      _backup: { status: 'saved' },
      ...metadata,
    };
  }
  if (!c.ARK_API_KEY) throw new Error('服务器未配置 ARK_API_KEY');
  const upstream = await fetchTaskFromArk(taskId, c.ARK_BASE_URL, c.ARK_API_KEY);
  const text = await upstream.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text }; }
  if (!upstream.ok) throw new Error(`查询任务失败: ${upstream.status}`);
  // 触发备份
  const videoUrl = extractVideoUrl(data);
  if (data.status === 'succeeded' && videoUrl) {
    ensureBackup(taskId, videoUrl, data).catch(() => {});
  }
  return data;
}

export function getVideoUrlFromTask(taskData) {
  return extractVideoUrl(taskData);
}

export async function downloadVideoToPath(taskId, outputPath) {
  const c = cfg();
  const localPath = await getLocalBackupFilePath(taskId);
  if (localPath) {
    const { copyFileSync } = await import('node:fs');
    copyFileSync(localPath, outputPath);
    return true;
  }
  // 从 Ark 获取视频 URL 并下载
  const taskData = await queryTaskDirect(taskId);
  const videoUrl = extractVideoUrl(taskData);
  if (!videoUrl) throw new Error('任务未完成或无视频 URL');
  const resp = await fetch(videoUrl);
  if (!resp.ok) throw new Error(`下载视频失败: HTTP ${resp.status}`);
  const buffer = Buffer.from(await resp.arrayBuffer());
  await writeFile(outputPath, buffer);
  return true;
}

// ── Happy Horse 后端集成 ─────────────────────────────────
export { maybeHandleHappyHouseRequest } from '/Users/lingwujiu/seedance-lan-web-github/happy-house-backend.mjs';

// ── 初始化 ───────────────────────────────────────────────
export function initWorkbench() {
  ensureDirs(cfg());
  console.log(`工作台已集成: 备份目录=${cfg().BACKUP_DIR}, 上传目录=${cfg().UPLOAD_DIR}`);
}
