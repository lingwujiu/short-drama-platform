import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, unlinkSync, statSync, copyFileSync } from 'node:fs';
import { readFile, writeFile, mkdtemp, rm, readdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import {
  initWorkbench, createTaskDirect, queryTaskDirect, getVideoUrlFromTask, downloadVideoToPath,
  maybeHandleHappyHouseRequest,
  handleCreateTask, handleQueryTask, handleListTasks, handleDeleteTask,
  handleDownloadTaskVideo, handleGetTaskResult, handleGetTaskRestore,
  handleUploadVideo, handleUploadAudio,
  handleListLocalVideos, handleDeleteLocalVideo, handleServeUploadedMedia,
} from './workbench-api.mjs';
import { createHappyHorseTaskDirect, queryHappyHorseTaskDirect } from '/Users/lingwujiu/seedance-lan-web-github/happy-house-backend.mjs';
import { generateTTS, generateTTSMulti, getTTSAudioPath, getTTSSrtPath, readSrtContent, assignVoiceByGender, TTS_ENGINES, VOICES, RATE_PRESETS } from './tts-service.mjs';
import { pickBgmFile, listBgmFiles, TRANSITIONS, composeWithBgmAndTransition, buildSubtitleStyle } from './video-enhance.mjs';

const execFileAsync = promisify(execFile);

// ── 环境变量 ─────────────────────────────────────────────
function loadDotEnv(filePath) {
  if (!existsSync(filePath)) return;
  const content = readFileSync(filePath, 'utf-8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (!key || Object.prototype.hasOwnProperty.call(process.env, key)) continue;
    let value = trimmed.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
loadDotEnv(join(import.meta.dirname, '.env'));

const PORT = Number(process.env.PORT) || 3312;
const ARK_API_KEY = process.env.ARK_API_KEY || '';
const ARK_BASE_URL = process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com';
const ARK_MODEL = process.env.ARK_MODEL || 'doubao-1-5-thinking-pro-250415';

// 初始化集成的工作台
initWorkbench();

// ── 带超时的 fetch ────────────────────────────────────────
function fetchWithTimeout(url, opts = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...opts, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

// ── generating 状态超时保护（超过 10 分钟自动标记 failed）──
function cleanupStaleGeneratings() {
  const MAX_GENERATING_MS = 10 * 60 * 1000;
  const files = readdirSync(scriptsDir).filter(f => f.endsWith('.json'));
  let cleaned = 0;
  for (const f of files) {
    const script = readJsonFile(join(scriptsDir, f));
    if (!script) continue;
    let dirty = false;
    for (const ep of script.episodes || []) {
      for (const scn of ep.scenes || []) {
        if (scn.status === 'generating' && scn.updated_at) {
          const elapsed = Date.now() - new Date(scn.updated_at).getTime();
          if (elapsed > MAX_GENERATING_MS) {
            scn.status = 'failed';
            scn.error = '生成超时（超过10分钟）';
            dirty = true;
            cleaned++;
          }
        }
      }
    }
    if (dirty) { script.updated_at = now(); saveScript(script); }
  }
  if (cleaned) console.log(`[Cleanup] 已清理 ${cleaned} 个超时的 generating 场景`);
}


const __dirname = import.meta.dirname;
const publicDir = join(__dirname, 'public');
const scriptsDir = join(__dirname, 'data', 'scripts');
const exportsDir = join(__dirname, 'data', 'exports');

for (const dir of [scriptsDir, exportsDir]) {
  mkdirSync(dir, { recursive: true });
}

// 每 2 分钟检查一次超时的 generating 场景
setInterval(cleanupStaleGeneratings, 2 * 60 * 1000);
cleanupStaleGeneratings();

// ── 工具函数 ─────────────────────────────────────────────
function json(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalSize = 0;
    req.on('data', (c) => { totalSize += c.length; if (totalSize > maxBytes) { reject(new Error('请求体过大')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8'))); }
      catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function readJsonFile(filePath) {
  if (!existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, 'utf-8'));
}

function writeJsonFile(filePath, data) {
  writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

function genId(prefix) {
  return `${prefix}_${randomUUID().slice(0, 8)}`;
}

function now() { return new Date().toISOString(); }

// ── 静态文件服务 ─────────────────────────────────────────
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.webp': 'image/webp' };

function serveStatic(req, res) {
  let pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
  if (pathname === '/') pathname = '/index.html';
  const filePath = join(publicDir, pathname);
  if (!filePath.startsWith(publicDir) || !existsSync(filePath)) {
    return json(res, 404, { error: 'Not found' });
  }
  const ext = extname(filePath);
  const contentType = MIME[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType + (contentType.startsWith('text/') ? '; charset=utf-8' : ''),
    'Cache-Control': 'no-store, max-age=0, must-revalidate',
  });
  createReadStream(filePath).pipe(res);
}

// ── 路径匹配 ─────────────────────────────────────────────
function matchRoute(method, reqMethod, pattern, pathname) {
  if (reqMethod !== method) return null;
  const patternParts = pattern.split('/');
  const pathParts = pathname.split('/');
  if (patternParts.length !== pathParts.length) return null;
  const params = {};
  for (let i = 0; i < patternParts.length; i++) {
    if (patternParts[i].startsWith(':')) {
      params[patternParts[i].slice(1)] = pathParts[i];
    } else if (patternParts[i] !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

// ── 剧本存储 ─────────────────────────────────────────────
function listScripts() {
  const files = readdirSync(scriptsDir).filter(f => f.endsWith('.json'));
  return files.map(f => readJsonFile(join(scriptsDir, f))).filter(Boolean).sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

function getScript(id) { return readJsonFile(join(scriptsDir, `${id}.json`)); }
function saveScript(script) { writeJsonFile(join(scriptsDir, `${script.id}.json`), script); }
function deleteScriptFile(id) { const p = join(scriptsDir, `${id}.json`); if (existsSync(p)) unlinkSync(p); }

// ── 角色操作（按剧本存储） ────────────────────────────────
function ensureScriptCharacters(script) {
  if (!Array.isArray(script.characters)) script.characters = [];
}

function findCharacter(script, charId) {
  ensureScriptCharacters(script);
  return script.characters.find(c => c.id === charId) || null;
}

// ── 辅助: 查找场景 ───────────────────────────────────────
function findScene(script, sceneId) {
  for (const ep of script.episodes || []) {
    for (const scn of ep.scenes || []) {
      if (scn.id === sceneId) return { episode: ep, scene: scn };
    }
  }
  return null;
}

// ── AI 生成剧本 ──────────────────────────────────────────
async function callLLM(systemPrompt, userPrompt) {
  if (!ARK_API_KEY) throw new Error('服务器未配置 ARK_API_KEY，无法使用 AI 功能');

  const chatEndpoint = ARK_BASE_URL.includes('/v1') ? `${ARK_BASE_URL}/chat/completions` : `${ARK_BASE_URL}/api/v3/chat/completions`;
  const resp = await fetch(chatEndpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ARK_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: ARK_MODEL,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.8,
      max_tokens: 4000,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`AI 调用失败: ${resp.status} ${errText}`);
  }

  const data = await resp.json();
  return data.choices?.[0]?.message?.content || '';
}

function parseAIResponse(text) {
  // 尝试从回复中提取 JSON
  const jsonMatch = text.match(/```json\s*([\s\S]*?)```/) || text.match(/```\s*([\s\S]*?)```/) || text.match(/(\{[\s\S]*\})/);
  if (jsonMatch) {
    try { return JSON.parse(jsonMatch[1]); } catch {}
  }
  try { return JSON.parse(text); } catch {}
  throw new Error('AI 返回格式无法解析，请重试');
}

// ── 构建转发到 3311 的 payload ───────────────────────────
function buildUpstreamPayload(scene) {
  if (scene.engine === 'happyhorse') {
    const input = { prompt: scene.prompt };
    if (scene.mode === 'i2v' && scene.reference_images?.length) {
      input.media = [{ type: 'first_frame', url: scene.reference_images[0] }];
    } else if (scene.mode === 'r2v' && scene.reference_images?.length) {
      input.media = scene.reference_images.map(url => ({ type: 'reference_image', url }));
    } else if (scene.mode === 'video_edit' && scene.reference_images?.length) {
      input.media = scene.reference_images.map(url => ({ type: 'reference_image', url }));
    }
    const parameters = { resolution: scene.resolution || '720p', watermark: false };
    if (scene.mode === 't2v' || scene.mode === 'r2v') {
      parameters.ratio = scene.ratio || '9:16';
      parameters.duration = scene.duration || 5;
    } else if (scene.mode === 'i2v') {
      parameters.duration = scene.duration || 5;
    }
    return { mode: scene.mode, model: scene.model || 'happyhorse-1.0-t2v', input, parameters };
  } else {
    const content = [{ type: 'text', text: scene.prompt }];
    if (scene.mode === 'i2v_first' && scene.reference_images?.length) {
      content.push({ type: 'image_url', role: 'first_frame', image_url: { url: scene.reference_images[0] } });
    } else if (scene.mode === 'i2v_first_last' && scene.reference_images?.length >= 2) {
      content.push({ type: 'image_url', role: 'first_frame', image_url: { url: scene.reference_images[0] } });
      content.push({ type: 'image_url', role: 'last_frame', image_url: { url: scene.reference_images[1] } });
    } else if (scene.mode === 'reference_image' && scene.reference_images?.length) {
      scene.reference_images.forEach(url => content.push({ type: 'image_url', role: 'reference_image', image_url: { url } }));
    }
    const payload = { content, resolution: scene.resolution || '720p', ratio: scene.ratio || '9:16', duration: scene.duration || 5, generate_audio: false, watermark: false };
    if (scene.model) payload.model = scene.model;
    return payload;
  }
}

// ── 视频拼接 ─────────────────────────────────────────────
async function concatVideos(scenes, outputPath) {
  const tmpDir = await mkdtemp(join(tmpdir(), 'concat-'));
  try {
    // 下载所有视频到临时目录
    const downloaded = [];
    for (let i = 0; i < scenes.length; i++) {
      const url = scenes[i].video_url;
      const tmpFile = join(tmpDir, `scene_${String(i).padStart(3, '0')}.mp4`);
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`下载失败: ${url} (${resp.status})`);
      const buffer = Buffer.from(await resp.arrayBuffer());
      await writeFile(tmpFile, buffer);
      downloaded.push(tmpFile);
    }

    // 写入 ffmpeg concat 列表
    const listFile = join(tmpDir, 'list.txt');
    const listContent = downloaded.map(f => `file '${f}'`).join('\n');
    await writeFile(listFile, listContent);

    // ffmpeg 拼接
    await execFileAsync('ffmpeg', [
      '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-c', 'copy', outputPath,
    ], { timeout: 120000 });
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── 带配音字幕的视频合成（增强版：支持 BGM + 转场 + 字幕样式）──
async function concatVideosWithTTS(scenes, outputPath, options = {}) {
  const {
    bgmFile = '',
    bgmVolume = 0.12,
    transition = 'fade',
    transitionDuration = 0.8,
    subtitleStyle = {},
  } = options;

  const tmpDir = await mkdtemp(join(tmpdir(), 'concat-tts-'));
  try {
    const processed = [];
    const styleStr = buildSubtitleStyle(subtitleStyle);

    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const videoUrl = scene.video_url;
      const tmpVideo = join(tmpDir, `scene_${String(i).padStart(3, '0')}_src.mp4`);

      // 下载视频
      const resp = await fetch(videoUrl);
      if (!resp.ok) throw new Error(`下载失败: ${videoUrl} (${resp.status})`);
      await writeFile(tmpVideo, Buffer.from(await resp.arrayBuffer()));

      // 如果有 TTS 配音，合成音频+字幕
      if (scene.tts_id) {
        const audioPath = getTTSAudioPath(scene.tts_id);
        const srtPath = getTTSSrtPath(scene.tts_id);
        const outputClip = join(tmpDir, `scene_${String(i).padStart(3, '0')}_tts.mp4`);

        if (audioPath) {
          const ffmpegArgs = ['-y', '-i', tmpVideo, '-i', audioPath];
          const filters = [];
          let videoLabel = '[0:v]';

          // 字幕烧录（可配样式）
          if (srtPath) {
            const escapedSrt = srtPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
            filters.push(`${videoLabel}subtitles='${escapedSrt}':force_style='${styleStr}'[vout]`);
            videoLabel = '[vout]';
          }

          if (filters.length) {
            ffmpegArgs.push('-filter_complex', filters.join(';'));
            ffmpegArgs.push('-map', videoLabel, '-map', '[1:a]');
          } else {
            ffmpegArgs.push('-map', '0:v', '-map', '[1:a]');
          }

          ffmpegArgs.push('-c:v', 'libx264', '-c:a', 'aac', '-b:a', '192k', '-shortest', outputClip);
          await execFileAsync('ffmpeg', ffmpegArgs, { timeout: 120000 });
          processed.push(outputClip);
        } else {
          processed.push(tmpVideo);
        }
      } else {
        processed.push(tmpVideo);
      }
    }

    // 用增强模块合成：BGM + 转场
    await composeWithBgmAndTransition(processed, outputPath, {
      bgmFile,
      bgmVolume,
      transition,
      transitionDuration,
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

// ── 直接调用 Ark API（已集成工作台）──────────────────────
async function createTaskOnWorkbench(scene) {
  if (scene.engine === 'happyhorse') {
    // Happy Horse 直接调用上游 API，避免 fetch self 死锁
    const payload = buildUpstreamPayload(scene);
    return await createHappyHorseTaskDirect(payload, 25000);
  }
  const payload = buildUpstreamPayload(scene);
  return createTaskDirect(payload);
}

async function queryTaskOnWorkbench(taskId, engine) {
  if (engine === 'happyhorse') {
    return await queryHappyHorseTaskDirect(taskId);
  }
  return queryTaskDirect(taskId);
}

// ── 统计 ─────────────────────────────────────────────────
function computeStats(script) {
  let total = 0, draft = 0, generating = 0, completed = 0, failed = 0;
  for (const ep of script.episodes || []) {
    for (const scn of ep.scenes || []) {
      total++;
      if (scn.status === 'draft') draft++;
      else if (scn.status === 'generating') generating++;
      else if (scn.status === 'completed') completed++;
      else if (scn.status === 'failed') failed++;
    }
  }
  return { total, draft, generating, completed, failed, progress: total ? Math.round(completed / total * 100) : 0 };
}

// ── HTTP 服务器 ──────────────────────────────────────────
const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
    });
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;
  const method = req.method;

  try {
    let params;

    // ── 配置 ──
    if (method === 'GET' && pathname === '/api/config') {
      return json(res, 200, {
        workbench: 'integrated',
        engines: { seedance: true, happyhorse: true },
        hasApiKey: !!ARK_API_KEY,
        baseUrl: ARK_BASE_URL,
        bgmList: listBgmFiles().map(f => f.name),
        transitions: TRANSITIONS,
        subtitleStyles: buildSubtitleStyle(),
      });
    }

    // ── 剧本 CRUD ──
    if (method === 'GET' && pathname === '/api/scripts') {
      return json(res, 200, listScripts());
    }

    if (method === 'POST' && pathname === '/api/scripts') {
      const body = await readJsonBody(req);
      const script = {
        id: genId('scr'),
        title: body.title || '未命名剧本',
        synopsis: body.synopsis || '',
        genre: body.genre || '',
        created_at: now(),
        updated_at: now(),
        characters: [],
        episodes: [],
      };
      saveScript(script);
      return json(res, 201, script);
    }

    // ── AI 生成剧本 ──
    if (method === 'POST' && pathname === '/api/scripts/ai-generate') {
      const body = await readJsonBody(req);
      const { title, genre, synopsis, episode_count, scenes_per_episode } = body;
      if (!title) return json(res, 400, { error: '请提供剧本标题' });

      const epCount = episode_count || 3;
      const scnCount = scenes_per_episode || 3;

      const systemPrompt = `你是一个专业的短剧编剧。用户会给你剧本标题、类型和简介，你需要生成剧本的详细结构。

要求：
- 生成 ${epCount} 集，每集 ${scnCount} 个场景
- 每个场景需要一个适合视频生成的英文 prompt（用于 AI 视频生成）
- 同时生成 2-5 个主要角色
- 回复必须是严格的 JSON 格式

返回 JSON 结构：
{
  "synopsis": "完善后的剧情简介",
  "characters": [
    { "name": "角色名", "description": "角色描述（外貌、性格）" }
  ],
  "episodes": [
    {
      "title": "集数标题",
      "scenes": [
        {
          "title": "场景标题",
          "description": "场景剧情描述（中文）",
          "prompt": "English video generation prompt, detailed visual description, cinematic style",
          "dialogue": "角色对白或旁白（中文，用于 TTS 语音合成）",
          "engine": "happyhorse",
          "mode": "t2v"
        }
      ]
    }
  ]
}

注意：
- prompt 必须是英文，要详细描述画面内容、镜头语言、光影氛围
- dialogue 是角色的对白或旁白，用中文，用于语音合成。可以是多人对白，用"角色名：对白内容"格式
- engine 默认使用 "happyhorse"
- mode 根据场景需要选择：seedance 用 t2v/i2v_first/reference_image，happyhorse 用 t2v/i2v/r2v
- 场景描述用中文，视频 prompt 用英文`;

      const userPrompt = `请为以下短剧生成剧本结构：
标题：${title}
类型：${genre || '都市'}
简介：${synopsis || '请根据标题自行构思'}

要求：${epCount}集，每集${scnCount}个场景`;

      try {
        const aiText = await callLLM(systemPrompt, userPrompt);
        const parsed = parseAIResponse(aiText);

        // 构建剧本
        const script = {
          id: genId('scr'),
          title,
          synopsis: parsed.synopsis || synopsis || '',
          genre: genre || '',
          created_at: now(),
          updated_at: now(),
          characters: (parsed.characters || []).map(c => ({
            id: genId('char'),
            name: c.name || '未命名',
            description: c.description || '',
            reference_images: [],
          })),
          episodes: (parsed.episodes || []).map((ep, epIdx) => ({
            id: genId('ep'),
            title: ep.title || `第${epIdx + 1}集`,
            episode_number: epIdx + 1,
            scenes: (ep.scenes || []).map((scn, scnIdx) => ({
              id: genId('scn'),
              scene_number: scnIdx + 1,
              title: scn.title || `场景${scnIdx + 1}`,
              description: scn.description || '',
              prompt: scn.prompt || '',
              dialogue: scn.dialogue || '',
              engine: scn.engine || 'happyhorse',
              mode: scn.mode || 't2v',
              model: '',
              resolution: '720p',
              ratio: '9:16',
              duration: 5,
              reference_images: [],
              characters_in_scene: [],
              tts_voice: 'zh-CN-YunxiNeural',
              tts_rate: '+0%',
              tts_id: null,
              tts_audio: null,
              tts_srt: null,
              tts_duration_ms: 0,
              task_id: null,
              status: 'draft',
              video_url: null,
              error: null,
            })),
          })),
        };

        saveScript(script);
        return json(res, 201, script);
      } catch (err) {
        return json(res, 500, { error: err.message });
      }
    }

    // ── AI 生成单集 ──
    if ((params = matchRoute('POST', method, '/api/scripts/:id/ai-generate-episode', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const body = await readJsonBody(req).catch(() => ({}));
      const scnCount = body.scenes_per_episode || 3;

      const existingEps = script.episodes?.map(e => e.title).join('、') || '无';
      const charList = (script.characters || []).map(c => `${c.name}: ${c.description}`).join('\n') || '暂无角色';

      const systemPrompt = `你是一个专业的短剧编剧。根据已有剧本信息，为下一集生成场景。

当前剧本：${script.title}
类型：${script.genre || '未知'}
简介：${script.synopsis || '无'}
已有集数：${existingEps}
角色列表：
${charList}

要求：
- 生成 1 集，包含 ${scnCount} 个场景
- 延续已有剧情，保持角色一致
- 每个场景的 prompt 必须是英文，详细描述画面
- 每个场景必须有 dialogue（角色对白/旁白，中文，用于配音）
- 给出场景中出现的角色名列表

返回 JSON：
{
  "title": "集数标题",
  "scenes": [
    {
      "title": "场景标题",
      "description": "场景剧情描述（中文）",
      "prompt": "English video generation prompt, detailed visual description",
      "dialogue": "角色对白或旁白（中文，用于 TTS 语音合成）",
      "engine": "happyhorse",
      "mode": "t2v",
      "characters": ["角色名1", "角色名2"]
    }
  ]
}`;

      try {
        const aiText = await callLLM(systemPrompt, '请生成下一集');
        const parsed = parseAIResponse(aiText);

        const charNameToId = {};
        for (const c of script.characters || []) charNameToId[c.name] = c.id;

        const epNumber = (script.episodes?.length || 0) + 1;
        const episode = {
          id: genId('ep'),
          title: parsed.title || `第${epNumber}集`,
          episode_number: epNumber,
          scenes: (parsed.scenes || []).map((scn, scnIdx) => ({
            id: genId('scn'),
            scene_number: scnIdx + 1,
            title: scn.title || `场景${scnIdx + 1}`,
            description: scn.description || '',
            prompt: scn.prompt || '',
            dialogue: scn.dialogue || '',
            engine: scn.engine || 'happyhorse',
            mode: scn.mode || 't2v',
            model: '',
            resolution: '720p',
            ratio: '9:16',
            duration: 5,
            reference_images: [],
            characters_in_scene: (scn.characters || []).map(name => charNameToId[name]).filter(Boolean),
            tts_voice: 'zh-CN-YunxiNeural',
            tts_rate: '+0%',
            tts_id: null,
            tts_audio: null,
            tts_srt: null,
            tts_duration_ms: 0,
            task_id: null,
            status: 'draft',
            video_url: null,
            error: null,
          })),
        };

        script.episodes = script.episodes || [];
        script.episodes.push(episode);
        script.updated_at = now();
        saveScript(script);
        return json(res, 201, episode);
      } catch (err) {
        return json(res, 500, { error: err.message });
      }
    }

    // ── 单个剧本 ──
    if ((params = matchRoute('GET', method, '/api/scripts/:id', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      ensureScriptCharacters(script);
      return json(res, 200, script);
    }
    if ((params = matchRoute('PUT', method, '/api/scripts/:id', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const body = await readJsonBody(req);
      // 保护 characters 和 episodes 不被意外覆盖
      const { characters, episodes, ...rest } = body;
      Object.assign(script, rest, { id: script.id, updated_at: now() });
      saveScript(script);
      return json(res, 200, script);
    }
    if ((params = matchRoute('DELETE', method, '/api/scripts/:id', pathname))) {
      deleteScriptFile(params.id);
      return json(res, 200, { ok: true });
    }

    // ── 角色 CRUD（按剧本） ──
    if ((params = matchRoute('GET', method, '/api/scripts/:id/characters', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      ensureScriptCharacters(script);
      return json(res, 200, script.characters);
    }
    if ((params = matchRoute('POST', method, '/api/scripts/:id/characters', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      ensureScriptCharacters(script);
      const body = await readJsonBody(req);
      const char = {
        id: genId('char'),
        name: body.name || '未命名角色',
        description: body.description || '',
        reference_images: body.reference_images || [],
      };
      script.characters.push(char);
      script.updated_at = now();
      saveScript(script);
      return json(res, 201, char);
    }
    if ((params = matchRoute('GET', method, '/api/scripts/:id/characters/:charId', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const char = findCharacter(script, params.charId);
      if (!char) return json(res, 404, { error: '角色不存在' });
      return json(res, 200, char);
    }
    if ((params = matchRoute('PUT', method, '/api/scripts/:id/characters/:charId', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const char = findCharacter(script, params.charId);
      if (!char) return json(res, 404, { error: '角色不存在' });
      const body = await readJsonBody(req);
      Object.assign(char, body, { id: char.id });
      script.updated_at = now();
      saveScript(script);
      return json(res, 200, char);
    }
    if ((params = matchRoute('DELETE', method, '/api/scripts/:id/characters/:charId', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      ensureScriptCharacters(script);
      script.characters = script.characters.filter(c => c.id !== params.charId);
      // 同时从所有场景的 characters_in_scene 中移除
      for (const ep of script.episodes || []) {
        for (const scn of ep.scenes || []) {
          scn.characters_in_scene = (scn.characters_in_scene || []).filter(id => id !== params.charId);
        }
      }
      script.updated_at = now();
      saveScript(script);
      return json(res, 200, { ok: true });
    }

    // ── 集数 CRUD ──
    if ((params = matchRoute('POST', method, '/api/scripts/:id/episodes', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const body = await readJsonBody(req);
      const epNumber = (script.episodes?.length || 0) + 1;
      const episode = { id: genId('ep'), title: body.title || `第${epNumber}集`, episode_number: epNumber, scenes: [] };
      script.episodes = script.episodes || [];
      script.episodes.push(episode);
      script.updated_at = now();
      saveScript(script);
      return json(res, 201, episode);
    }
    if ((params = matchRoute('PUT', method, '/api/scripts/:id/episodes/:epId', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const ep = script.episodes?.find(e => e.id === params.epId);
      if (!ep) return json(res, 404, { error: '集数不存在' });
      const body = await readJsonBody(req);
      Object.assign(ep, body, { id: ep.id, scenes: ep.scenes });
      script.updated_at = now();
      saveScript(script);
      return json(res, 200, ep);
    }
    if ((params = matchRoute('DELETE', method, '/api/scripts/:id/episodes/:epId', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      script.episodes = (script.episodes || []).filter(e => e.id !== params.epId);
      script.updated_at = now();
      saveScript(script);
      return json(res, 200, { ok: true });
    }

    // ── 场景 CRUD ──
    if ((params = matchRoute('POST', method, '/api/scripts/:id/episodes/:epId/scenes', pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const ep = script.episodes?.find(e => e.id === params.epId);
      if (!ep) return json(res, 404, { error: '集数不存在' });
      const body = await readJsonBody(req);
      const scnNumber = (ep.scenes?.length || 0) + 1;
      const scene = {
        id: genId('scn'), scene_number: scnNumber,
        title: body.title || `场景${scnNumber}`,
        description: body.description || '', prompt: body.prompt || '',
        engine: body.engine || 'happyhorse', mode: body.mode || 't2v',
        model: body.model || '', resolution: body.resolution || '720p',
        ratio: body.ratio || '9:16', duration: body.duration || 5,
        reference_images: body.reference_images || [],
        characters_in_scene: body.characters_in_scene || [],
        dialogue: body.dialogue || '',
        tts_voice: body.tts_voice || 'zh-CN-YunxiNeural',
        tts_rate: body.tts_rate || '+0%',
        tts_id: null, tts_audio: null, tts_srt: null, tts_duration_ms: 0,
        task_id: null, status: 'draft', video_url: null, error: null,
      };
      ep.scenes = ep.scenes || [];
      ep.scenes.push(scene);
      script.updated_at = now();
      saveScript(script);
      return json(res, 201, scene);
    }

    const sceneRoutePattern = '/api/scripts/:id/episodes/:epId/scenes/:scnId';
    if ((params = matchRoute('PUT', method, sceneRoutePattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const found = findScene(script, params.scnId);
      if (!found) return json(res, 404, { error: '场景不存在' });
      const body = await readJsonBody(req);
      delete body.id; delete body.task_id; delete body.status; delete body.video_url; delete body.error;
      Object.assign(found.scene, body);
      // 切换引擎时自动更新模型名
      if (body.engine || body.mode) {
        found.scene.model = found.scene.engine === 'happyhorse'
          ? `happyhorse-1.0-${found.scene.mode || 't2v'}`
          : 'doubao-seedance-2-0-fast-260128';
      }
      script.updated_at = now();
      saveScript(script);
      return json(res, 200, found.scene);
    }
    if ((params = matchRoute('DELETE', method, sceneRoutePattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const ep = script.episodes?.find(e => e.id === params.epId);
      if (!ep) return json(res, 404, { error: '集数不存在' });
      ep.scenes = (ep.scenes || []).filter(s => s.id !== params.scnId);
      script.updated_at = now();
      saveScript(script);
      return json(res, 200, { ok: true });
    }

    // ── 生成 ──
    const generatePattern = '/api/scripts/:id/episodes/:epId/scenes/:scnId/generate';
    if ((params = matchRoute('POST', method, generatePattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const found = findScene(script, params.scnId);
      if (!found) return json(res, 404, { error: '场景不存在' });
      const scene = found.scene;
      if (scene.status === 'generating') return json(res, 409, { error: '正在生成中' });
      if (!scene.prompt) return json(res, 400, { error: '请先填写提示词' });

      // 确保模型名与引擎匹配
      const expectedModel = scene.engine === 'happyhorse'
        ? `happyhorse-1.0-${scene.mode || 't2v'}` : 'doubao-seedance-2-0-fast-260128';
      if (!scene.model || (scene.engine === 'happyhorse' && scene.model.includes('seedance')) || (scene.engine === 'seedance' && scene.model.includes('happyhorse'))) {
        scene.model = expectedModel;
      }
      scene.status = 'generating'; scene.error = null;
      script.updated_at = now(); saveScript(script);

      createTaskOnWorkbench(scene).then(result => {
        const fresh = getScript(params.id); if (!fresh) return;
        const f = findScene(fresh, params.scnId); if (!f) return;
        if (result.id || result.task_id) {
          f.scene.task_id = result.id || result.task_id;
        } else {
          // API 调用失败，回滚状态
          f.scene.status = 'failed';
          f.scene.error = result.error || JSON.stringify(result);
        }
        fresh.updated_at = now(); saveScript(fresh);
      }).catch(err => {
        const fresh = getScript(params.id); if (!fresh) return;
        const f = findScene(fresh, params.scnId); if (!f) return;
        // 异常时回滚状态
        f.scene.status = 'failed';
        f.scene.error = err.message;
        fresh.updated_at = now(); saveScript(fresh);
      });
      return json(res, 200, { ok: true, message: '已提交生成任务' });
    }

    // ── 状态查询 ──
    const statusPattern = '/api/scripts/:id/episodes/:epId/scenes/:scnId/status';
    if ((params = matchRoute('GET', method, statusPattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const found = findScene(script, params.scnId);
      if (!found) return json(res, 404, { error: '场景不存在' });
      const scene = found.scene;
      if (scene.task_id && scene.status === 'generating') {
        try {
          const taskResult = await queryTaskOnWorkbench(scene.task_id, scene.engine);
          if (taskResult.status === 'succeeded' || taskResult.status === 'completed') {
            scene.status = 'completed';
            scene.video_url = getVideoUrlFromTask(taskResult) || `/api/task-download/${scene.task_id}`;
            script.updated_at = now(); saveScript(script);
          } else if (taskResult.status === 'failed' || taskResult.status === 'cancelled') {
            scene.status = 'failed'; scene.error = taskResult.error || taskResult.message || '生成失败';
            script.updated_at = now(); saveScript(script);
          }
        } catch {}
      }
      return json(res, 200, { status: scene.status, task_id: scene.task_id, video_url: scene.video_url, error: scene.error });
    }

    // ── 重试 ──
    const retryPattern = '/api/scripts/:id/episodes/:epId/scenes/:scnId/retry';
    if ((params = matchRoute('POST', method, retryPattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const found = findScene(script, params.scnId);
      if (!found) return json(res, 404, { error: '场景不存在' });
      found.scene.status = 'draft'; found.scene.task_id = null; found.scene.error = null; found.scene.video_url = null;
      script.updated_at = now(); saveScript(script);
      return json(res, 200, { ok: true });
    }

    // ── 批量生成 ──
    const batchPattern = '/api/scripts/:id/episodes/:epId/batch-generate';
    if ((params = matchRoute('POST', method, batchPattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const ep = script.episodes?.find(e => e.id === params.epId);
      if (!ep) return json(res, 404, { error: '集数不存在' });
      const body = await readJsonBody(req).catch(() => ({}));
      const sceneIds = body.scene_ids || ep.scenes.filter(s => s.status === 'draft' || s.status === 'failed').map(s => s.id);
      const results = [];
      for (const scnId of sceneIds) {
        const scene = ep.scenes.find(s => s.id === scnId);
        if (!scene || !scene.prompt) continue;
        if (!scene.model) scene.model = scene.engine === 'happyhorse' ? `happyhorse-1.0-${scene.mode}` : 'doubao-seedance-2-0-fast-260128';
        scene.status = 'generating'; scene.error = null; results.push(scene.id);
      }
      script.updated_at = now(); saveScript(script);
      for (const scnId of results) {
        const scene = ep.scenes.find(s => s.id === scnId); if (!scene) continue;
        createTaskOnWorkbench(scene).then(result => {
          const fresh = getScript(params.id); if (!fresh) return;
          const f = findScene(fresh, scnId); if (!f) return;
          if (result.id || result.task_id) f.scene.task_id = result.id || result.task_id;
          else { f.scene.status = 'failed'; f.scene.error = result.error || JSON.stringify(result); }
          fresh.updated_at = now(); saveScript(fresh);
        }).catch(err => {
          const fresh = getScript(params.id); if (!fresh) return;
          const f = findScene(fresh, scnId); if (!f) return;
          f.scene.status = 'failed'; f.scene.error = err.message;
          fresh.updated_at = now(); saveScript(fresh);
        });
      }
      return json(res, 200, { ok: true, count: results.length });
    }

    // ── 看板 ──
    if (method === 'GET' && pathname === '/api/dashboard') {
      const scripts = listScripts();
      const dashboard = scripts.map(s => ({
        id: s.id, title: s.title, genre: s.genre,
        episode_count: s.episodes?.length || 0,
        character_count: s.characters?.length || 0,
        stats: computeStats(s),
      }));
      const globalStats = { total: 0, draft: 0, generating: 0, completed: 0, failed: 0, total_scenes: 0 };
      for (const d of dashboard) {
        globalStats.total++; globalStats.total_scenes += d.stats.total;
        globalStats.draft += d.stats.draft; globalStats.generating += d.stats.generating;
        globalStats.completed += d.stats.completed; globalStats.failed += d.stats.failed;
      }
      return json(res, 200, { scripts: dashboard, global: globalStats });
    }
    if ((params = matchRoute('GET', method, '/api/dashboard/:scriptId', pathname))) {
      const script = getScript(params.scriptId);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      return json(res, 200, { id: script.id, title: script.title, stats: computeStats(script) });
    }

    // ── 导出 ──
    const exportPattern = '/api/export/episode/:sid/:epid';
    if ((params = matchRoute('POST', method, exportPattern, pathname))) {
      const script = getScript(params.sid);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const ep = script.episodes?.find(e => e.id === params.epid);
      if (!ep) return json(res, 404, { error: '集数不存在' });
      const scenes = ep.scenes.filter(s => s.status === 'completed' && s.video_url).sort((a, b) => a.scene_number - b.scene_number);
      if (!scenes.length) return json(res, 400, { error: '没有已完成的视频' });

      const body = await readJsonBody(req).catch(() => ({}));
      let bgmFile = body.bgm_file || '';
      if (!bgmFile && body.bgm_type !== 'none') {
        bgmFile = pickBgmFile(script.genre || '');
      }

      // 异步拼接（带 BGM + 转场）
      const exportId = `exp_${randomUUID().slice(0, 8)}`;
      const exportPath = join(exportsDir, `${exportId}.mp4`);

      concatVideosWithTTS(scenes, exportPath, {
        bgmFile,
        bgmVolume: body.bgm_volume ?? 0.12,
        transition: body.transition || 'fade',
        transitionDuration: body.transition_duration ?? 0.8,
      }).then(() => {
        console.log(`[Export] 完成: ${exportPath}`);
      }).catch(err => {
        console.error(`[Export] 失败:`, err.message);
      });

      return json(res, 200, {
        export_id: exportId,
        episode_title: ep.title,
        scene_count: ep.scenes.length,
        completed_count: scenes.length,
        status: 'processing',
        message: '视频拼接中，请稍后查询结果',
        check_url: `/api/export/status/${exportId}`,
      });
    }

    // ── 导出状态查询 ──
    const exportStatusPattern = '/api/export/status/:eid';
    if ((params = matchRoute('GET', method, exportStatusPattern, pathname))) {
      const filePath = join(exportsDir, `${params.eid}.mp4`);
      if (existsSync(filePath)) {
        return json(res, 200, { status: 'completed', download_url: `/api/export/download/${params.eid}` });
      }
      return json(res, 200, { status: 'processing' });
    }

    // ── 导出下载 ──
    const exportDownloadPattern = '/api/export/download/:eid';
    if ((params = matchRoute('GET', method, exportDownloadPattern, pathname))) {
      const filePath = join(exportsDir, `${params.eid}.mp4`);
      if (!existsSync(filePath)) return json(res, 404, { error: '文件不存在' });
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Disposition': `attachment; filename="${params.eid}.mp4"`,
        'Content-Length': statSync(filePath).size,
      });
      createReadStream(filePath).pipe(res);
      return;
    }

    // ── Happy Horse 路由 ──
    const urlObj = new URL(req.url, `http://${req.headers.host}`);
    if (await maybeHandleHappyHouseRequest(req, res, urlObj)) return;

    // ── Seedance 任务 API（集成的工作台）──
    if (method === 'POST' && pathname === '/api/tasks') {
      await handleCreateTask(req, res); return;
    }
    if (method === 'GET' && pathname === '/api/tasks') {
      const baseUrl = urlObj.searchParams.get('base_url') || '';
      await handleListTasks(req, res, urlObj.searchParams, baseUrl); return;
    }
    if (method === 'GET' && pathname.startsWith('/api/task-restore/')) {
      const taskId = pathname.replace('/api/task-restore/', '').trim();
      if (taskId) { await handleGetTaskRestore(req, res, taskId); return; }
    }
    if (method === 'GET' && pathname.startsWith('/api/task-result/')) {
      const taskId = pathname.replace('/api/task-result/', '').trim();
      const baseUrl = urlObj.searchParams.get('base_url') || '';
      if (taskId) { await handleGetTaskResult(req, res, taskId, baseUrl); return; }
    }
    if (method === 'GET' && pathname.startsWith('/api/task-download/')) {
      const taskId = pathname.replace('/api/task-download/', '').trim();
      const baseUrl = urlObj.searchParams.get('base_url') || '';
      if (taskId) { await handleDownloadTaskVideo(req, res, taskId, baseUrl); return; }
    }
    if (method === 'GET' && pathname.startsWith('/api/tasks/')) {
      const taskId = pathname.replace('/api/tasks/', '').trim();
      const baseUrl = urlObj.searchParams.get('base_url') || '';
      if (taskId) { await handleQueryTask(req, res, taskId, baseUrl); return; }
    }
    if (method === 'DELETE' && pathname.startsWith('/api/tasks/')) {
      const taskId = pathname.replace('/api/tasks/', '').trim();
      const baseUrl = urlObj.searchParams.get('base_url') || '';
      if (taskId) { await handleDeleteTask(req, res, taskId, baseUrl); return; }
    }

    // ── 上传 API ──
    if (method === 'POST' && pathname === '/api/uploads/video') {
      await handleUploadVideo(req, res); return;
    }
    if (method === 'POST' && pathname === '/api/uploads/audio') {
      await handleUploadAudio(req, res); return;
    }

    // ── 本地媒体 ──
    if (method === 'GET' && pathname === '/api/local-media/videos') {
      handleListLocalVideos(req, res); return;
    }
    if (method === 'DELETE' && pathname.startsWith('/api/local-media/videos/')) {
      const filename = pathname.replace('/api/local-media/videos/', '').trim();
      await handleDeleteLocalVideo(req, res, filename); return;
    }
    if (method === 'GET' && pathname.startsWith('/uploaded-media/')) {
      handleServeUploadedMedia(req, res, pathname); return;
    }

    // ── TTS 语音合成 API ──
    if (method === 'GET' && pathname === '/api/tts/voices') {
      return json(res, 200, { voices: VOICES, rates: RATE_PRESETS });
    }
    if (method === 'POST' && pathname === '/api/tts/generate') {
      const body = await readJsonBody(req);
      if (!body.text) return json(res, 400, { error: '请提供文本' });
      try {
        const result = await generateTTS({
          text: body.text,
          voice: body.voice || 'zh-CN-YunxiNeural',
          rate: body.rate || '+0%',
          volume: body.volume || '+0%',
        });
        return json(res, 200, result);
      } catch (err) {
        return json(res, 500, { error: err.message });
      }
    }
    if (method === 'GET' && pathname.startsWith('/api/tts/audio/')) {
      const id = pathname.replace('/api/tts/audio/', '').trim();
      const audioPath = getTTSAudioPath(id);
      if (!audioPath) return json(res, 404, { error: '音频不存在' });
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': statSync(audioPath).size,
        'Cache-Control': 'no-store',
      });
      createReadStream(audioPath).pipe(res);
      return;
    }
    if (method === 'GET' && pathname.startsWith('/api/tts/srt/')) {
      const id = pathname.replace('/api/tts/srt/', '').trim();
      const srtContent = readSrtContent(id);
      if (!srtContent) return json(res, 404, { error: '字幕不存在' });
      return json(res, 200, { srt: srtContent });
    }

    // ── 场景配音生成（TTS + 字幕烧录）──
    const ttsScenePattern = '/api/scripts/:id/episodes/:epId/scenes/:scnId/tts';
    if ((params = matchRoute('POST', method, ttsScenePattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const found = findScene(script, params.scnId);
      if (!found) return json(res, 404, { error: '场景不存在' });
      const scene = found.scene;
      const body = await readJsonBody(req).catch(() => ({}));
      const dialogue = body.dialogue || scene.dialogue;
      if (!dialogue) return json(res, 400, { error: '请先填写对白/旁白文本' });

      try {
        const ttsResult = await generateTTSMulti({
          text: dialogue,
          voice: body.voice || scene.tts_voice || 'zh-CN-YunxiNeural',
          rate: body.rate || scene.tts_rate || '+0%',
          volume: body.volume || '+0%',
          engine: body.engine || 'edgetts',
        });
        scene.tts_id = ttsResult.id;
        scene.tts_audio = ttsResult.audio_file;
        scene.tts_srt = ttsResult.srt_file;
        scene.tts_duration_ms = ttsResult.duration_ms;
        scene.dialogue = dialogue;
        if (body.voice) scene.tts_voice = body.voice;
        if (body.rate) scene.tts_rate = body.rate;
        script.updated_at = now();
        saveScript(script);
        return json(res, 200, ttsResult);
      } catch (err) {
        return json(res, 500, { error: err.message });
      }
    }

    // ── 带配音的视频导出 ──
    const exportTtsPattern = '/api/export/episode-tts/:sid/:epid';
    if ((params = matchRoute('POST', method, exportTtsPattern, pathname))) {
      const script = getScript(params.sid);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const ep = script.episodes?.find(e => e.id === params.epid);
      if (!ep) return json(res, 404, { error: '集数不存在' });
      const scenes = ep.scenes.filter(s => s.status === 'completed' && s.video_url).sort((a, b) => a.scene_number - b.scene_number);
      if (!scenes.length) return json(res, 400, { error: '没有已完成的视频' });

      const exportId = `exp_${randomUUID().slice(0, 8)}`;
      const exportPath = join(exportsDir, `${exportId}.mp4`);

      const body = await readJsonBody(req).catch(() => ({}));

      // BGM: 如果没指定就根据剧本类型自动选择
      let bgmFile = body.bgm_file || '';
      if (!bgmFile && body.bgm_type !== 'none') {
        bgmFile = pickBgmFile(script.genre || '');
      }

      // 异步合成（视频 + 配音 + 字幕 + BGM + 转场）
      concatVideosWithTTS(scenes, exportPath, {
        bgmFile,
        bgmVolume: body.bgm_volume ?? 0.12,
        transition: body.transition || 'fade',
        transitionDuration: body.transition_duration ?? 0.8,
        subtitleStyle: body.subtitle_style || {},
      }).then(() => {
        console.log(`[Export-TTS] 完成: ${exportPath}`);
      }).catch(err => {
        console.error(`[Export-TTS] 失败:`, err.message);
      });

      return json(res, 200, {
        export_id: exportId,
        episode_title: ep.title,
        scene_count: scenes.length,
        completed_count: scenes.length,
        with_tts: scenes.some(s => s.tts_id),
        status: 'processing',
        message: '视频合成中（含配音字幕），请稍后查询结果',
        check_url: `/api/export/status/${exportId}`,
      });
    }


    // ── 一键生产（全自动流水线：TTS配音 → 带BGM转场导出）──
    const oneClickPattern = '/api/scripts/:id/episodes/:epId/one-click';
    if ((params = matchRoute('POST', method, oneClickPattern, pathname))) {
      const script = getScript(params.id);
      if (!script) return json(res, 404, { error: '剧本不存在' });
      const ep = script.episodes?.find(e => e.id === params.epId);
      if (!ep) return json(res, 404, { error: '集数不存在' });
      const body = await readJsonBody(req).catch(() => ({}));
      const ttsEngine = body.tts_engine || 'edgetts';

      // 收集需要处理的场景
      const scenesWithVideo = ep.scenes.filter(s => s.status === 'completed' && s.video_url);
      const scenesWithDialogue = scenesWithVideo.filter(s => s.dialogue);
      if (!scenesWithVideo.length) return json(res, 400, { error: '没有已完成的视频场景' });

      const jobId = `job_${randomUUID().slice(0, 8)}`;

      // 异步执行流水线
      (async () => {
        try {
          console.log(`[OneClick] 开始: ${jobId}, ${scenesWithDialogue.length} 个场景需要配音`);

          // 为每个有对白的场景生成 TTS
          for (const scn of scenesWithDialogue) {
            if (scn.tts_id) continue; // 已有配音则跳过
            const charIds = scn.characters_in_scene || [];
            const charInfo = charIds.map(id => (script.characters || []).find(c => c.id === id)).filter(Boolean);
            const voice = charInfo.length ? assignVoiceByGender(charInfo[0].description || '') : 'zh-CN-YunxiNeural';

            try {
              const ttsResult = await generateTTSMulti({
                text: scn.dialogue,
                voice,
                rate: scn.tts_rate || '+0%',
                engine: ttsEngine,
              });
              scn.tts_id = ttsResult.id;
              scn.tts_audio = ttsResult.audio_file;
              scn.tts_srt = ttsResult.srt_file;
              scn.tts_duration_ms = ttsResult.duration_ms;
              console.log(`[OneClick] 配音完成: ${scn.title}`);
            } catch (err) {
              console.warn(`[OneClick] 配音失败(${scn.title}): ${err.message}`);
            }
          }

          script.updated_at = now();
          saveScript(script);

          // 导出带 BGM + 转场的视频
          let bgmFile = body.bgm_file || '';
          if (!bgmFile && body.bgm_type !== 'none') bgmFile = pickBgmFile(script.genre || '');

          const exportId = `exp_${randomUUID().slice(0, 8)}`;
          const exportPath = join(exportsDir, `${exportId}.mp4`);

          await concatVideosWithTTS(scenesWithVideo, exportPath, {
            bgmFile,
            bgmVolume: body.bgm_volume ?? 0.12,
            transition: body.transition || 'fade',
            transitionDuration: body.transition_duration ?? 0.8,
          });

          console.log(`[OneClick] 完成: ${jobId} -> ${exportId}`);
        } catch (err) {
          console.error(`[OneClick] 失败: ${jobId}: ${err.message}`);
        }
      })();

      return json(res, 200, {
        job_id: jobId,
        message: '一键生产已启动，正在进行配音+合成，完成后请在导出列表查看',
        scenes_total: scenesWithVideo.length,
        scenes_need_tts: scenesWithDialogue.length,
      });
    }

    // ── 静态文件 fallback ──
    return serveStatic(req, res);

  } catch (err) {
    console.error('Server error:', err);
    return json(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`短剧创作平台已启动: http://localhost:${PORT}`);
  console.log(`Seedance 工作台: 已集成（无需单独启动）`);
  console.log(`AI 功能: ${ARK_API_KEY ? '已启用' : '未配置 ARK_API_KEY'}`);
});
