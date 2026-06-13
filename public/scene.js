// ── 场景编辑器 ─────────────────────────────────────────
const PARAMS = new URLSearchParams(location.search);
const SCRIPT_ID = PARAMS.get('id');
const EP_ID = PARAMS.get('ep');
const SCN_ID = PARAMS.get('scn');

const SEEDANCE_MODES = [
  { value: 't2v', label: '文生视频 (t2v)' },
  { value: 'i2v_first', label: '图生视频-首帧' },
  { value: 'i2v_first_last', label: '图生视频-首尾帧' },
  { value: 'reference_image', label: '参考图片' },
  { value: 'reference_video', label: '参考视频' },
  { value: 'multimodal', label: '多模态' },
  { value: 'edit_video', label: '视频编辑' },
  { value: 'extend_video', label: '视频续写' },
];

const HAPPYHORSE_MODES = [
  { value: 't2v', label: '文生视频 (t2v)' },
  { value: 'i2v', label: '图生视频 (i2v)' },
  { value: 'r2v', label: '参考生视频 (r2v)' },
  { value: 'video_edit', label: '视频编辑' },
];

let sceneData = null;
let pollTimer = null;
let allCharacters = [];
let ttsVoices = [];

if (!SCRIPT_ID || !EP_ID || !SCN_ID) {
  location.href = '/';
}

document.getElementById('back-link').href = `/script.html?id=${SCRIPT_ID}`;

// 加载 TTS 音色列表
async function loadVoices() {
  try {
    const data = await api('/api/tts/voices');
    ttsVoices = data.voices || [];
    const select = document.getElementById('field-tts-voice');
    select.innerHTML = ttsVoices.map(v =>
      `<option value="${v.id}">${v.name}</option>`
    ).join('');
  } catch {}
}

async function loadScene() {
  try {
    const script = await api(`/api/scripts/${SCRIPT_ID}`);
    allCharacters = script.characters || [];

    let scene = null;
    for (const ep of script.episodes || []) {
      for (const scn of ep.scenes || []) {
        if (scn.id === SCN_ID) { scene = scn; break; }
      }
    }
    if (!scene) { toast('场景不存在', 'error'); return; }
    sceneData = scene;
    renderCharacterCheckboxes(scene.characters_in_scene || []);
    fillForm(scene);
    updatePreview(scene);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderCharacterCheckboxes(selectedIds) {
  const container = document.getElementById('field-characters');
  if (!allCharacters.length) {
    container.innerHTML = '<span style="font-size:13px;color:var(--text-3)">暂无角色</span>';
    return;
  }
  container.innerHTML = allCharacters.map(c =>
    `<label style="display:inline-flex;align-items:center;gap:4px;margin-right:12px;font-size:13px;cursor:pointer">
      <input type="checkbox" value="${c.id}" class="field-char-cb" ${selectedIds.includes(c.id) ? 'checked' : ''}> ${escHtml(c.name)}
    </label>`
  ).join('');
}

function fillForm(scn) {
  document.getElementById('field-title').value = scn.title || '';
  document.getElementById('field-engine').value = scn.engine || 'happyhorse';
  onEngineChange();
  document.getElementById('field-mode').value = scn.mode || 't2v';
  document.getElementById('field-model').value = scn.model || '';
  document.getElementById('field-resolution').value = scn.resolution || '720p';
  document.getElementById('field-ratio').value = scn.ratio || '9:16';
  document.getElementById('field-duration').value = String(scn.duration || 5);
  document.getElementById('field-description').value = scn.description || '';
  document.getElementById('field-prompt').value = scn.prompt || '';
  document.getElementById('field-images').value = (scn.reference_images || []).join('\n');
  document.getElementById('field-dialogue').value = scn.dialogue || '';
  if (scn.tts_voice) document.getElementById('field-tts-voice').value = scn.tts_voice;
  if (scn.tts_rate) document.getElementById('field-tts-rate').value = scn.tts_rate;

  // TTS 预览
  if (scn.tts_audio) {
    showTTSPreview(scn);
  }
}

function showTTSPreview(scn) {
  const preview = document.getElementById('tts-preview');
  const audio = document.getElementById('tts-audio');
  preview.style.display = '';
  audio.src = scn.tts_audio;
  document.getElementById('tts-duration').textContent = scn.tts_duration_ms ? `${(scn.tts_duration_ms / 1000).toFixed(1)}秒` : '';
  document.getElementById('tts-status').textContent = '配音已生成';
  document.getElementById('tts-status').style.color = 'var(--green)';
}

function onEngineChange() {
  const engine = document.getElementById('field-engine').value;
  const modeSelect = document.getElementById('field-mode');
  const modes = engine === 'happyhorse' ? HAPPYHORSE_MODES : SEEDANCE_MODES;
  const current = modeSelect.value;
  modeSelect.innerHTML = modes.map(m => `<option value="${m.value}">${m.label}</option>`).join('');
  if (modes.some(m => m.value === current)) modeSelect.value = current;
}

function updatePreview(scn) {
  const placeholder = document.getElementById('video-placeholder');
  const player = document.getElementById('video-player');
  const statusBadge = document.getElementById('status-badge');
  const taskLine = document.getElementById('task-line');
  const errorLine = document.getElementById('error-line');
  const actionButtons = document.getElementById('action-buttons');

  statusBadge.innerHTML = statusBadgeHtml(scn.status);

  if (scn.task_id) {
    taskLine.style.display = '';
    document.getElementById('task-id').textContent = scn.task_id;
  } else {
    taskLine.style.display = 'none';
  }

  if (scn.error) {
    errorLine.style.display = '';
    document.getElementById('error-msg').textContent = scn.error;
  } else {
    errorLine.style.display = 'none';
  }

  if (scn.video_url) {
    placeholder.style.display = 'none';
    player.style.display = '';
    player.src = scn.video_url;
  } else {
    placeholder.style.display = '';
    player.style.display = 'none';
  }

  // 更新按钮
  const btnGen = document.getElementById('btn-generate');
  if (scn.status === 'generating') {
    btnGen.disabled = true;
    btnGen.textContent = '生成中...';
  } else {
    btnGen.disabled = false;
    btnGen.textContent = '生成视频';
  }

  let actions = '';
  if (scn.status === 'generating') {
    actions += `<button class="btn btn-outline btn-sm" onclick="refreshStatus()">刷新状态</button>`;
  }
  if (scn.status === 'failed') {
    actions += `<button class="btn btn-outline btn-sm" onclick="doRetry()">重试</button>`;
  }
  if (scn.status === 'completed' && scn.video_url) {
    actions += `<a href="${scn.video_url}" target="_blank" class="btn btn-success btn-sm">下载视频</a>`;
  }
  actionButtons.innerHTML = actions;

  // 轮询
  if (scn.status === 'generating' && scn.task_id) {
    startPolling();
  } else {
    stopPolling();
  }
}

function statusBadgeHtml(status) {
  const map = { draft: ['草稿', 'badge-draft'], generating: ['生成中', 'badge-generating'], completed: ['已完成', 'badge-completed'], failed: ['失败', 'badge-failed'] };
  const [text, cls] = map[status] || ['未知', 'badge-draft'];
  return `<span class="badge ${cls}">${text}</span>`;
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(refreshStatus, 5000);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

async function refreshStatus() {
  try {
    const result = await api(`/api/scripts/${SCRIPT_ID}/episodes/${EP_ID}/scenes/${SCN_ID}/status`);
    if (result.status !== sceneData.status) {
      sceneData.status = result.status;
      sceneData.video_url = result.video_url;
      sceneData.error = result.error;
      updatePreview(sceneData);
      if (result.status === 'completed') toast('生成完成!');
      if (result.status === 'failed') toast('生成失败', 'error');
    }
  } catch {}
}

async function saveScene() {
  const title = document.getElementById('field-title').value.trim();
  const prompt = document.getElementById('field-prompt').value.trim();
  if (!title) { toast('请输入标题', 'error'); return; }

  const imagesText = document.getElementById('field-images').value.trim();
  const reference_images = imagesText ? imagesText.split('\n').map(s => s.trim()).filter(Boolean) : [];

  const characters_in_scene = [...document.querySelectorAll('.field-char-cb:checked')].map(cb => cb.value);

  const data = {
    title,
    engine: document.getElementById('field-engine').value,
    mode: document.getElementById('field-mode').value,
    model: document.getElementById('field-model').value.trim(),
    resolution: document.getElementById('field-resolution').value,
    ratio: document.getElementById('field-ratio').value,
    duration: Number(document.getElementById('field-duration').value),
    description: document.getElementById('field-description').value.trim(),
    prompt,
    reference_images,
    characters_in_scene,
    dialogue: document.getElementById('field-dialogue').value.trim(),
    tts_voice: document.getElementById('field-tts-voice').value,
    tts_rate: document.getElementById('field-tts-rate').value,
  };

  try {
    await api(`/api/scripts/${SCRIPT_ID}/episodes/${EP_ID}/scenes/${SCN_ID}`, {
      method: 'PUT', body: JSON.stringify(data),
    });
    toast('已保存');
    loadScene();
  } catch (err) { toast(err.message, 'error'); }
}

// ── TTS 配音生成 ──
async function doTTS() {
  const dialogue = document.getElementById('field-dialogue').value.trim();
  if (!dialogue) { toast('请先填写对白/旁白文本', 'error'); return; }

  const btn = document.getElementById('btn-tts');
  const statusEl = document.getElementById('tts-status');
  btn.disabled = true;
  btn.textContent = '生成中...';
  statusEl.textContent = '正在生成配音...';
  statusEl.style.color = 'var(--text-3)';

  try {
    // 先保存场景
    await saveScene();

    const result = await api(`/api/scripts/${SCRIPT_ID}/episodes/${EP_ID}/scenes/${SCN_ID}/tts`, {
      method: 'POST',
      body: JSON.stringify({
        dialogue,
        voice: document.getElementById('field-tts-voice').value,
        rate: document.getElementById('field-tts-rate').value,
        engine: (document.getElementById('tts-engine') || {}).value || 'edgetts',
      }),
    });

    toast('配音生成完成!');
    statusEl.textContent = '配音已生成';
    statusEl.style.color = 'var(--green)';

    // 显示音频预览
    const preview = document.getElementById('tts-preview');
    const audio = document.getElementById('tts-audio');
    preview.style.display = '';
    audio.src = result.audio_file;
    document.getElementById('tts-duration').textContent = result.duration_ms ? `${(result.duration_ms / 1000).toFixed(1)}秒` : '';
    document.getElementById('tts-words').textContent = result.word_count || '';

    // 更新场景数据
    sceneData.tts_id = result.id;
    sceneData.tts_audio = result.audio_file;
    sceneData.tts_srt = result.srt_file;
    sceneData.tts_duration_ms = result.duration_ms;
  } catch (err) {
    toast(err.message, 'error');
    statusEl.textContent = '生成失败';
    statusEl.style.color = 'var(--red)';
  } finally {
    btn.disabled = false;
    btn.textContent = '生成配音';
  }
}

async function doGenerate() {
  const prompt = document.getElementById('field-prompt').value.trim();
  if (!prompt) { toast('请先填写提示词', 'error'); return; }

  // 先保存
  await saveScene();

  try {
    await api(`/api/scripts/${SCRIPT_ID}/episodes/${EP_ID}/scenes/${SCN_ID}/generate`, { method: 'POST' });
    toast('已提交生成任务');
    sceneData.status = 'generating';
    updatePreview(sceneData);
    // 重新加载获取 task_id
    setTimeout(loadScene, 1000);
  } catch (err) { toast(err.message, 'error'); }
}

async function doRetry() {
  try {
    await api(`/api/scripts/${SCRIPT_ID}/episodes/${EP_ID}/scenes/${SCN_ID}/retry`, { method: 'POST' });
    toast('已重置');
    loadScene();
  } catch (err) { toast(err.message, 'error'); }
}

// 初始化
loadVoices();
loadScene();

// prompt 字数统计
const promptEl = document.getElementById('field-prompt');
const promptCount = document.getElementById('prompt-count');
if (promptEl && promptCount) {
  promptEl.addEventListener('input', () => { promptCount.textContent = promptEl.value.length; });
  promptCount.textContent = promptEl.value.length;
}
