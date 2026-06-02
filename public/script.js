// ── 剧本详情页逻辑 ─────────────────────────────────────
const SCRIPT_ID = new URLSearchParams(location.search).get('id');
let currentScript = null;
let currentEpisodeId = null;
let editingEpisodeId = null;
let editingCharId = null;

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

if (!SCRIPT_ID) location.href = '/';

// ── Tab 切换 ──
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('tab-' + tab.dataset.tab).classList.add('active');
  });
});

// ── 加载 ──
async function loadScript() {
  try {
    currentScript = await api(`/api/scripts/${SCRIPT_ID}`);
    document.title = `${currentScript.title} - 短剧创作平台`;
    document.getElementById('script-title').textContent = currentScript.title;
    document.getElementById('script-genre').textContent = currentScript.genre || '';
    document.getElementById('script-genre').style.display = currentScript.genre ? '' : 'none';
    document.getElementById('script-synopsis').textContent = currentScript.synopsis || '';
    document.getElementById('script-synopsis').style.display = currentScript.synopsis ? '' : 'none';
    document.getElementById('dashboard-link').href = `/dashboard.html?id=${SCRIPT_ID}`;

    const stats = computeClientStats(currentScript);
    document.getElementById('script-stats').textContent = `${currentScript.episodes?.length || 0} 集 · ${stats.total} 场景 · ${stats.completed} 已完成`;

    const charCount = currentScript.characters?.length || 0;
    document.getElementById('char-count-badge').textContent = charCount ? `(${charCount})` : '';

    renderCharacterCheckboxes();
    renderEpisodes();
    renderCharacters();
  } catch (err) { toast(err.message, 'error'); }
}

function computeClientStats(script) {
  let total = 0, completed = 0, generating = 0, failed = 0, draft = 0;
  for (const ep of script.episodes || []) {
    for (const scn of ep.scenes || []) {
      total++;
      if (scn.status === 'completed') completed++;
      else if (scn.status === 'generating') generating++;
      else if (scn.status === 'failed') failed++;
      else draft++;
    }
  }
  return { total, completed, generating, failed, draft };
}

function getCharName(id) {
  const c = (currentScript.characters || []).find(ch => ch.id === id);
  return c ? c.name : id;
}
function getCharNames(ids) {
  if (!ids || !ids.length) return '-';
  return ids.map(id => getCharName(id)).join('、');
}

function renderCharacterCheckboxes() {
  const container = document.getElementById('scene-characters');
  if (!container) return;
  const chars = currentScript.characters || [];
  if (!chars.length) {
    container.innerHTML = '<span style="font-size:13px;color:var(--text-3)">暂无角色</span>';
    return;
  }
  container.innerHTML = chars.map(c =>
    `<label style="display:inline-flex;align-items:center;gap:4px;margin-right:12px;font-size:13px;cursor:pointer">
      <input type="checkbox" value="${c.id}" class="scene-char-cb"> ${escHtml(c.name)}
    </label>`
  ).join('');
}

// ── 集数渲染 ──
function renderEpisodes() {
  const container = document.getElementById('episodes-container');
  const noEp = document.getElementById('no-episodes');
  const episodes = currentScript.episodes || [];
  if (!episodes.length) { container.innerHTML = ''; noEp.style.display = 'block'; return; }
  noEp.style.display = 'none';

  container.innerHTML = episodes.map(ep => {
    const scenes = ep.scenes || [];
    const completedCount = scenes.filter(s => s.status === 'completed').length;
    const progress = scenes.length ? Math.round(completedCount / scenes.length * 100) : 0;
    return `
      <div class="card" style="margin-bottom:16px">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
          <div>
            <h4 style="font-size:16px;display:inline">${escHtml(ep.title)}</h4>
            <span style="font-size:13px;color:var(--text-3);margin-left:8px">${scenes.length} 场景 · ${completedCount} 已完成</span>
          </div>
          <div style="display:flex;gap:4px">
            <button class="btn btn-outline btn-sm" onclick="openAddSceneModal('${ep.id}')">+ 场景</button>
            <button class="btn btn-success btn-sm" onclick="batchGenerate('${ep.id}')">批量生成</button>
            ${completedCount > 0 ? `<button class="btn btn-primary btn-sm" onclick="openExportModal('${ep.id}')">导出整集</button>
            ${completedCount > 0 ? '<button class="btn btn-ai btn-sm" onclick="oneClickProduce(\'' + ep.id + '\')">⚡ 一键生产</button>' : ''}` : ''}
            <button class="btn btn-outline btn-sm" onclick="openEditEpisodeModal('${ep.id}')">编辑</button>
            <button class="btn btn-danger btn-sm" onclick="deleteEpisode('${ep.id}')">删除</button>
          </div>
        </div>
        <div class="progress-bar" style="margin-bottom:12px"><div class="fill" style="width:${progress}%"></div></div>
        ${scenes.length ? renderScenes(ep) : '<p style="color:var(--text-3);font-size:13px;padding:12px 0">暂无场景</p>'}
      </div>`;
  }).join('');
}

function renderScenes(ep) {
  return `<div class="table-wrap"><table>
    <thead><tr><th style="width:40px">#</th><th>标题</th><th>配音</th><th>角色</th><th>引擎</th><th>状态</th><th style="width:200px">操作</th></tr></thead>
    <tbody>${ep.scenes.map(scn => `<tr>
      <td>${scn.scene_number}</td>
      <td>${escHtml(scn.title)}</td>
      <td>${scn.tts_id ? '<span class="badge badge-completed" style="font-size:11px">有配音</span>' : (scn.dialogue ? '<span class="badge badge-draft" style="font-size:11px">待生成</span>' : '<span style="font-size:11px;color:var(--text-3)">-</span>')}</td>
      <td><span style="font-size:12px;color:var(--text-2)">${getCharNames(scn.characters_in_scene)}</span></td>
      <td>${engineBadge(scn.engine)}</td>
      <td>${statusBadge(scn.status)}</td>
      <td>
        <div style="display:flex;gap:4px;flex-wrap:wrap">
          <a href="/scene.html?id=${SCRIPT_ID}&ep=${ep.id}&scn=${scn.id}" class="btn btn-outline btn-sm">编辑</a>
          ${scn.status === 'draft' || scn.status === 'failed' ? `<button class="btn btn-primary btn-sm" onclick="generateScene('${ep.id}','${scn.id}')">生成</button>` : ''}
          ${scn.status === 'generating' ? `<button class="btn btn-outline btn-sm" onclick="checkStatus('${ep.id}','${scn.id}')">刷新</button>` : ''}
          ${scn.status === 'completed' && scn.video_url ? `<a href="${scn.video_url}" target="_blank" class="btn btn-success btn-sm">播放</a>` : ''}
          ${scn.status === 'failed' ? `<button class="btn btn-outline btn-sm" onclick="retryScene('${ep.id}','${scn.id}')">重试</button>` : ''}
          <button class="btn btn-danger btn-sm" onclick="deleteScene('${ep.id}','${scn.id}')">删除</button>
        </div>
      </td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

// ── 角色渲染 ──
function renderCharacters() {
  const container = document.getElementById('char-list');
  const noChars = document.getElementById('no-chars');
  const chars = currentScript.characters || [];
  if (!chars.length) { container.innerHTML = ''; noChars.style.display = 'block'; return; }
  noChars.style.display = 'none';

  container.innerHTML = chars.map(c => {
    const imgs = c.reference_images || [];
    const avatar = imgs.length ? imgs[0].url : '';
    return `
      <div class="char-card-mini">
        ${avatar
          ? `<img class="char-avatar-mini" src="${avatar}" onerror="this.style.display='none'" loading="lazy" onclick="openLightbox('${avatar}')">`
          : '<div class="char-avatar-mini" style="display:flex;align-items:center;justify-content:center;font-size:24px"> </div>'}
        <div style="flex:1;min-width:0">
          <div style="display:flex;justify-content:space-between;align-items:start">
            <div>
              <strong>${escHtml(c.name)}</strong>
              <p style="font-size:12px;color:var(--text-2);margin-top:2px">${escHtml(c.description || '无描述')}</p>
            </div>
            <div style="display:flex;gap:4px">
              <button class="btn btn-outline btn-sm" onclick="openEditChar('${c.id}')">编辑</button>
              <button class="btn btn-danger btn-sm" onclick="deleteChar('${c.id}')">删除</button>
            </div>
          </div>
          ${imgs.length > 1 ? `<div style="display:flex;gap:4px;margin-top:6px">${imgs.slice(1, 5).map(img => `<img src="${img.url}" style="width:32px;height:32px;object-fit:cover;border-radius:4px;cursor:pointer" onclick="openLightbox('${img.url}')" onerror="this.style.display='none'" loading="lazy">`).join('')}</div>` : ''}
        </div>
      </div>`;
  }).join('');
}

// ── 集数操作 ──
function openEpisodeModal() {
  editingEpisodeId = null;
  document.getElementById('episode-modal-title').textContent = '添加集数';
  document.getElementById('episode-title').value = '';
  document.getElementById('episode-modal').classList.add('active');
}
function openEditEpisodeModal(epId) {
  const ep = currentScript.episodes.find(e => e.id === epId);
  if (!ep) return;
  editingEpisodeId = epId;
  document.getElementById('episode-modal-title').textContent = '编辑集数';
  document.getElementById('episode-title').value = ep.title;
  document.getElementById('episode-modal').classList.add('active');
}
function closeEpisodeModal() { document.getElementById('episode-modal').classList.remove('active'); }
async function saveEpisode() {
  const title = document.getElementById('episode-title').value.trim();
  if (!title) { toast('请输入集数标题', 'error'); return; }
  try {
    if (editingEpisodeId) {
      await api(`/api/scripts/${SCRIPT_ID}/episodes/${editingEpisodeId}`, { method: 'PUT', body: JSON.stringify({ title }) });
      toast('已更新');
    } else {
      await api(`/api/scripts/${SCRIPT_ID}/episodes`, { method: 'POST', body: JSON.stringify({ title }) });
      toast('已添加');
    }
    closeEpisodeModal(); loadScript();
  } catch (err) { toast(err.message, 'error'); }
}
async function deleteEpisode(epId) {
  if (!confirm('确定删除此集数及所有场景？')) return;
  try { await api(`/api/scripts/${SCRIPT_ID}/episodes/${epId}`, { method: 'DELETE' }); toast('已删除'); loadScript(); }
  catch (err) { toast(err.message, 'error'); }
}

// ── AI 生成集数 ──
function openAIEpisodeModal() {
  document.getElementById('ai-ep-scn-count').value = '3';
  document.getElementById('ai-ep-status').style.display = 'none';
  document.getElementById('ai-ep-btn').disabled = false;
  document.getElementById('ai-episode-modal').classList.add('active');
}
function closeAIEpisodeModal() { document.getElementById('ai-episode-modal').classList.remove('active'); }
async function aiGenerateEpisode() {
  const btn = document.getElementById('ai-ep-btn');
  const statusDiv = document.getElementById('ai-ep-status');
  btn.disabled = true;
  statusDiv.style.display = 'block';
  log('info', 'AI', '开始生成新集数...');
  try {
    const result = await api(`/api/scripts/${SCRIPT_ID}/ai-generate-episode`, {
      method: 'POST',
      body: JSON.stringify({ scenes_per_episode: Number(document.getElementById('ai-ep-scn-count').value) }),
    });
    log('success', 'AI', `集数「${result.title}」生成成功: ${result.scenes?.length || 0} 个场景`);
    toast(`AI 已生成「${result.title}」`);
    closeAIEpisodeModal(); loadScript();
  } catch (err) {
    log('error', 'AI', `集数生成失败: ${err.message}`);
    toast(err.message, 'error');
  }
  finally { btn.disabled = false; statusDiv.style.display = 'none'; }
}

// ── 场景操作 ──
function openAddSceneModal(epId) {
  currentEpisodeId = epId;
  document.getElementById('scene-title').value = '';
  document.getElementById('scene-engine').value = 'happyhorse';
  document.getElementById('scene-resolution').value = '720p';
  document.getElementById('scene-ratio').value = '9:16';
  document.getElementById('scene-duration').value = '5';
  document.getElementById('scene-description').value = '';
  document.getElementById('scene-prompt').value = '';
  document.getElementById('scene-dialogue').value = '';
  document.getElementById('scene-images').value = '';
  onEngineChange();
  renderCharacterCheckboxes();
  document.getElementById('scene-modal').classList.add('active');
}
function closeSceneModal() { document.getElementById('scene-modal').classList.remove('active'); }
function onEngineChange() {
  const engine = document.getElementById('scene-engine').value;
  const modeSelect = document.getElementById('scene-mode');
  const modes = engine === 'happyhorse' ? HAPPYHORSE_MODES : SEEDANCE_MODES;
  modeSelect.innerHTML = modes.map(m => `<option value="${m.value}">${m.label}</option>`).join('');
}
async function saveScene() {
  const title = document.getElementById('scene-title').value.trim();
  const prompt = document.getElementById('scene-prompt').value.trim();
  if (!title) { toast('请输入场景标题', 'error'); return; }
  if (!prompt) { toast('请输入提示词', 'error'); return; }
  const imagesText = document.getElementById('scene-images').value.trim();
  const reference_images = imagesText ? imagesText.split('\n').map(s => s.trim()).filter(Boolean) : [];
  const characters_in_scene = [...document.querySelectorAll('.scene-char-cb:checked')].map(cb => cb.value);
  const data = {
    title, engine: document.getElementById('scene-engine').value,
    mode: document.getElementById('scene-mode').value,
    resolution: document.getElementById('scene-resolution').value,
    ratio: document.getElementById('scene-ratio').value,
    duration: Number(document.getElementById('scene-duration').value),
    description: document.getElementById('scene-description').value.trim(),
    prompt, reference_images, characters_in_scene,
    dialogue: document.getElementById('scene-dialogue').value.trim(),
  };
  try {
    await api(`/api/scripts/${SCRIPT_ID}/episodes/${currentEpisodeId}/scenes`, { method: 'POST', body: JSON.stringify(data) });
    toast('场景已添加'); closeSceneModal(); loadScript();
  } catch (err) { toast(err.message, 'error'); }
}

async function generateScene(epId, scnId) {
  log('info', '生成', `提交场景生成任务...`);
  try {
    await api(`/api/scripts/${SCRIPT_ID}/episodes/${epId}/scenes/${scnId}/generate`, { method: 'POST' });
    log('success', '生成', '场景生成任务已提交');
    toast('已提交生成'); loadScript();
  }
  catch (err) { log('error', '生成', `提交失败: ${err.message}`); toast(err.message, 'error'); }
}
async function checkStatus(epId, scnId) {
  try {
    const r = await api(`/api/scripts/${SCRIPT_ID}/episodes/${epId}/scenes/${scnId}/status`);
    if (r.status === 'completed') toast('生成完成!');
    else if (r.status === 'failed') toast('生成失败: ' + (r.error || ''), 'error');
    else toast('仍在生成中...');
    loadScript();
  } catch (err) { toast(err.message, 'error'); }
}
async function retryScene(epId, scnId) {
  try { await api(`/api/scripts/${SCRIPT_ID}/episodes/${epId}/scenes/${scnId}/retry`, { method: 'POST' }); toast('已重置'); loadScript(); }
  catch (err) { toast(err.message, 'error'); }
}
async function deleteScene(epId, scnId) {
  if (!confirm('确定删除此场景？')) return;
  try { await api(`/api/scripts/${SCRIPT_ID}/episodes/${epId}/scenes/${scnId}`, { method: 'DELETE' }); toast('已删除'); loadScript(); }
  catch (err) { toast(err.message, 'error'); }
}
async function batchGenerate(epId) {
  if (!confirm('将为所有草稿/失败场景提交生成任务，确定？')) return;
  log('info', '批量', '开始批量生成...');
  try {
    const r = await api(`/api/scripts/${SCRIPT_ID}/episodes/${epId}/batch-generate`, { method: 'POST' });
    log('success', '批量', `已提交 ${r.count} 个生成任务`);
    toast(`已提交 ${r.count} 个生成任务`); loadScript();
  } catch (err) { log('error', '批量', `批量生成失败: ${err.message}`); toast(err.message, 'error'); }
}

// ── 导出整集 ──
async function exportEpisode(epId) {
  const ep = currentScript.episodes.find(e => e.id === epId);
  if (!ep) return;
  const completed = ep.scenes.filter(s => s.status === 'completed').length;
  if (!completed) { toast('没有已完成的场景', 'error'); return; }
  if (!confirm(`将拼接 ${completed} 个场景视频为一集，确定？`)) return;

  log('info', '导出', `开始拼接「${ep.title}」...`);
  try {
    const r = await api(`/api/export/episode/${SCRIPT_ID}/${epId}`, { method: 'POST' });
    if (r.status === 'processing') {
      toast('视频拼接中...');
      // 轮询检查结果
      const checkInterval = setInterval(async () => {
        try {
          const status = await api(r.check_url);
          if (status.status === 'completed') {
            clearInterval(checkInterval);
            log('success', '导出', `「${ep.title}」拼接完成`);
            toast('导出完成，开始下载');
            window.open(status.download_url, '_blank');
          }
        } catch {}
      }, 3000);
      // 60秒超时
      setTimeout(() => clearInterval(checkInterval), 60000);
    }
  } catch (err) { log('error', '导出', `导出失败: ${err.message}`); toast(err.message, 'error'); }
}

// ── 角色操作 ──
function openCharModal() {
  editingCharId = null;
  document.getElementById('char-modal-title').textContent = '添加角色';
  document.getElementById('char-name').value = '';
  document.getElementById('char-desc').value = '';
  document.getElementById('char-images').value = '';
  document.getElementById('char-modal').classList.add('active');
}
function openEditChar(id) {
  const c = (currentScript.characters || []).find(ch => ch.id === id);
  if (!c) return;
  editingCharId = id;
  document.getElementById('char-modal-title').textContent = '编辑角色';
  document.getElementById('char-name').value = c.name;
  document.getElementById('char-desc').value = c.description || '';
  document.getElementById('char-images').value = (c.reference_images || []).map(i => i.url).join('\n');
  document.getElementById('char-modal').classList.add('active');
}
function closeCharModal() { document.getElementById('char-modal').classList.remove('active'); }
async function saveChar() {
  const name = document.getElementById('char-name').value.trim();
  if (!name) { toast('请输入角色名称', 'error'); return; }
  const imagesText = document.getElementById('char-images').value.trim();
  const reference_images = imagesText ? imagesText.split('\n').map(s => s.trim()).filter(Boolean).map(url => ({ id: 'img_' + Math.random().toString(36).slice(2, 8), url })) : [];
  const data = { name, description: document.getElementById('char-desc').value.trim(), reference_images };
  try {
    if (editingCharId) {
      await api(`/api/scripts/${SCRIPT_ID}/characters/${editingCharId}`, { method: 'PUT', body: JSON.stringify(data) });
      toast('已更新');
    } else {
      await api(`/api/scripts/${SCRIPT_ID}/characters`, { method: 'POST', body: JSON.stringify(data) });
      toast('已创建');
    }
    closeCharModal(); loadScript();
  } catch (err) { toast(err.message, 'error'); }
}
async function deleteChar(id) {
  if (!confirm('确定删除此角色？删除后场景中的角色关联也会移除。')) return;
  try { await api(`/api/scripts/${SCRIPT_ID}/characters/${id}`, { method: 'DELETE' }); toast('已删除'); loadScript(); }
  catch (err) { toast(err.message, 'error'); }
}

// ── 编辑剧本 ──
function openEditScriptModal() {
  document.getElementById('edit-script-title').value = currentScript.title;
  document.getElementById('edit-script-genre').value = currentScript.genre || '';
  document.getElementById('edit-script-synopsis').value = currentScript.synopsis || '';
  document.getElementById('edit-script-modal').classList.add('active');
}
function closeEditScriptModal() { document.getElementById('edit-script-modal').classList.remove('active'); }
async function updateScript() {
  const title = document.getElementById('edit-script-title').value.trim();
  if (!title) { toast('请输入剧本名称', 'error'); return; }
  try {
    await api(`/api/scripts/${SCRIPT_ID}`, {
      method: 'PUT',
      body: JSON.stringify({ title, genre: document.getElementById('edit-script-genre').value, synopsis: document.getElementById('edit-script-synopsis').value.trim() }),
    });
    toast('已更新'); closeEditScriptModal(); loadScript();
  } catch (err) { toast(err.message, 'error'); }
}

// ── 灯箱 ──
function openLightbox(url) {
  document.getElementById('lightbox-img').src = url;
  document.getElementById('lightbox').classList.add('active');
}
function closeLightbox(e) {
  if (e && e.target !== e.currentTarget) return;
  document.getElementById('lightbox').classList.remove('active');
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.getElementById('lightbox').classList.contains('active')) closeLightbox();
});

// ── 初始化 ──
loadScript();
setInterval(() => {
  if (!currentScript) return;
  const hasGenerating = currentScript.episodes?.some(ep => ep.scenes?.some(s => s.status === 'generating'));
  if (hasGenerating) loadScript();
}, 10000);

// ── 导出设置 ──
let exportConfig = { bgm_type: 'auto', transition: 'fade', bgm_volume: 0.12 };
let configLoaded = false;

async function loadExportConfig() {
  if (configLoaded) return;
  try {
    const cfg = await api('/api/config');
    const sel = document.getElementById('export-transition');
    if (sel && cfg.transitions) {
      sel.innerHTML = cfg.transitions.map(t =>
        `<option value="${t.value}" ${t.value === 'fade' ? 'selected' : ''}>${t.label}</option>`
      ).join('');
    }
    configLoaded = true;
  } catch {}
}

function openExportModal(epId) {
  loadExportConfig();
  document.getElementById('export-modal').classList.add('active');
  document.getElementById('export-modal').dataset.epId = epId;
}

function closeExportModal() {
  document.getElementById('export-modal').classList.remove('active');
}

async function confirmExport() {
  const epId = document.getElementById('export-modal').dataset.epId;
  closeExportModal();
  const ep = currentScript.episodes.find(e => e.id === epId);
  if (!ep) return;
  const completed = ep.scenes.filter(s => s.status === 'completed').length;
  if (!completed) { toast('没有已完成的场景', 'error'); return; }

  const body = {
    bgm_type: document.getElementById('export-bgm-type').value,
    bgm_volume: parseFloat(document.getElementById('export-bgm-volume').value) || 0.12,
    transition: document.getElementById('export-transition').value,
    transition_duration: parseFloat(document.getElementById('export-transition-duration').value) || 0.8,
  };

  log('info', '导出', `开始拼接「${ep.title}」(BGM:${body.bgm_type}, 转场:${body.transition})...`);
  try {
    const r = await api(`/api/export/episode/${SCRIPT_ID}/${epId}`, { method: 'POST', body: JSON.stringify(body) });
    if (r.status === 'processing') {
      toast('视频合成中（含BGM+转场）...');
      const checkInterval = setInterval(async () => {
        try {
          const status = await api(r.check_url);
          if (status.status === 'completed') {
            clearInterval(checkInterval);
            log('success', '导出', `「${ep.title}」合成完成`);
            toast('导出完成，开始下载');
            window.open(status.download_url, '_blank');
          }
        } catch {}
      }, 3000);
      setTimeout(() => clearInterval(checkInterval), 120000);
    }
  } catch (err) { log('error', '导出', `导出失败: ${err.message}`); toast(err.message, 'error'); }
}

// 音量滑块实时更新
document.addEventListener('DOMContentLoaded', () => {
  const volSlider = document.getElementById('export-bgm-volume');
  const volLabel = document.getElementById('bgm-volume-label');
  if (volSlider && volLabel) {
    volSlider.addEventListener('input', () => {
      volLabel.textContent = Math.round(volSlider.value * 100) + '%';
    });
  }
});


// ── 一键生产 ──
async function oneClickProduce(epId) {
  const ep = currentScript.episodes.find(e => e.id === epId);
  if (!ep) return;
  const completed = ep.scenes.filter(s => s.status === 'completed').length;
  const withDialogue = ep.scenes.filter(s => s.status === 'completed' && s.dialogue).length;
  if (!completed) { toast('没有已完成的场景', 'error'); return; }
  if (!confirm(`将为 ${withDialogue} 个场景自动配音 + 合成视频（含BGM+转场），确定？`)) return;

  log('info', '一键生产', `启动「${ep.title}」全自动流水线...`);
  try {
    const r = await api(`/api/scripts/${SCRIPT_ID}/episodes/${epId}/one-click`, { method: 'POST' });
    log('success', '一键生产', `已启动：${r.scenes_total} 个场景，${r.scenes_need_tts} 个需配音`);
    toast('一键生产已启动，请等待完成后在导出列表查看');
  } catch (err) { log('error', '一键生产', `失败: ${err.message}`); toast(err.message, 'error'); }
}
