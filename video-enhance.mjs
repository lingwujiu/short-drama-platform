/**
 * 视频增强模块 - BGM、转场、字幕美化
 * 从 MoneyPrinterTurbo 借鉴思路，用 ffmpeg 实现
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// ── BGM 配置 ─────────────────────────────────────────────
const BGM_DIR = join(import.meta.dirname, 'resource', 'songs');

// 剧本类型 → BGM 风格映射
const GENRE_BGM_MAP = {
  '都市': ['urban', 'modern', 'pop', 'romance'],
  '古装': ['chinese', 'traditional', 'guqin', 'folk'],
  '悬疑': ['suspense', 'mystery', 'dark', 'thriller'],
  '喜剧': ['fun', 'happy', 'comedy', 'upbeat'],
  '爱情': ['romance', 'love', 'gentle', 'piano'],
  '动作': ['action', 'epic', 'intense', 'drums'],
  '科幻': ['sci-fi', 'electronic', 'futuristic', 'space'],
  '恐怖': ['horror', 'creepy', 'dark', 'tension'],
};

/**
 * 根据剧本类型选择 BGM 文件
 * 优先匹配风格关键词，找不到就随机选一首
 */
export function pickBgmFile(genre = '') {
  if (!existsSync(BGM_DIR)) return '';
  const files = readdirSync(BGM_DIR).filter(f => f.endsWith('.mp3') || f.endsWith('.wav'));
  if (!files.length) return '';

  const keywords = GENRE_BGM_MAP[genre] || [];
  if (keywords.length) {
    const matched = files.find(f => {
      const lower = f.toLowerCase();
      return keywords.some(kw => lower.includes(kw));
    });
    if (matched) return join(BGM_DIR, matched);
  }

  // 随机选一首
  return join(BGM_DIR, files[Math.floor(Math.random() * files.length)]);
}

/**
 * 获取所有可用 BGM 列表（供前端选择）
 */
export function listBgmFiles() {
  if (!existsSync(BGM_DIR)) return [];
  return readdirSync(BGM_DIR)
    .filter(f => f.endsWith('.mp3') || f.endsWith('.wav'))
    .map(f => ({ name: f, path: join(BGM_DIR, f) }));
}

// ── 转场效果 ─────────────────────────────────────────────

// 可用的 xfade 转场类型
export const TRANSITIONS = [
  { value: 'fade', label: '淡入淡出' },
  { value: 'fadeblack', label: '黑场过渡' },
  { value: 'dissolve', label: '溶解' },
  { value: 'wipeleft', label: '左擦除' },
  { value: 'wiperight', label: '右擦除' },
  { value: 'slideup', label: '上滑' },
  { value: 'circlecrop', label: '圆形裁切' },
  { value: 'none', label: '硬切（无转场）' },
];

/**
 * 为两个视频片段添加 xfade 转场
 * @param {string} inputA - 第一个视频路径
 * @param {string} inputB - 第二个视频路径
 * @param {string} output - 输出路径
 * @param {string} transition - 转场类型
 * @param {number} duration - 转场时长（秒）
 * @returns {string} 输出文件路径
 */
export async function xfade(inputA, inputB, output, transition = 'fade', duration = 0.8) {
  if (transition === 'none' || !transition) {
    // 硬切：直接用 concat demuxer
    const { writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const tmpList = join(tmpdir(), `xfade-${Date.now()}.txt`);
    await writeFile(tmpList, `file '${inputA}'\nfile '${inputB}'`);
    try {
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'concat', '-safe', '0', '-i', tmpList,
        '-c', 'copy', output,
      ], { timeout: 120000 });
    } finally {
      await rm(tmpList).catch(() => {});
    }
    return output;
  }

  // 获取第一个视频的时长来计算转场偏移
  const probe = await execFileAsync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', inputA,
  ], { timeout: 10000 });
  const durationA = parseFloat(probe.stdout.trim()) || 5;
  const offset = Math.max(0, durationA - duration);

  await execFileAsync('ffmpeg', [
    '-y',
    '-i', inputA,
    '-i', inputB,
    '-filter_complex',
    `[0:v][1:v]xfade=transition=${transition}:duration=${duration}:offset=${offset}[v];` +
    `[0:a][1:a]acrossfade=d=${duration}[a]`,
    '-map', '[v]', '-map', '[a]',
    '-c:v', 'libx264', '-c:a', 'aac',
    '-pix_fmt', 'yuv420p',
    output,
  ], { timeout: 120000 });

  return output;
}

// ── 字幕样式 ─────────────────────────────────────────────

// 系统可用中文字体
const DEFAULT_FONT = '/System/Library/Fonts/STHeiti Medium.ttc';

export const SUBTITLE_STYLES = {
  font_name: DEFAULT_FONT,
  font_size: 14,
  primary_color: '&H00FFFFFF',   // 白色
  outline_color: '&H00000000',   // 黑色描边
  outline_width: 2,
  margin_v: 30,                   // 距底部距离
  position: 'bottom',             // bottom / center / top
};

/**
 * 构建 ffmpeg subtitles force_style 字符串
 */
export function buildSubtitleStyle(overrides = {}) {
  const s = { ...SUBTITLE_STYLES, ...overrides };
  const posMap = { bottom: s.margin_v, center: 200, top: 30 };
  const marginV = posMap[s.position] || s.margin_v;
  return [
    `FontName=${s.font_name}`,
    `FontSize=${s.font_size}`,
    `PrimaryColour=${s.primary_color}`,
    `OutlineColour=${s.outline_color}`,
    `Outline=${s.outline_width}`,
    `MarginV=${marginV}`,
    'Alignment=2',
  ].join(',');
}

// ── 综合合成：BGM + 转场 ────────────────────────────────

/**
 * 带 BGM 和转场的视频合成
 * @param {string[]} clipFiles - 已处理的片段文件路径列表
 * @param {string} outputPath - 最终输出路径
 * @param {object} options
 * @param {string} options.bgmFile - BGM 文件路径
 * @param {number} options.bgmVolume - BGM 音量 0.0-1.0，默认 0.12
 * @param {string} options.transition - 转场类型
 * @param {number} options.transitionDuration - 转场时长（秒）
 */
export async function composeWithBgmAndTransition(clipFiles, outputPath, options = {}) {
  const {
    bgmFile = '',
    bgmVolume = 0.12,
    transition = 'fade',
    transitionDuration = 0.8,
  } = options;

  if (!clipFiles.length) throw new Error('没有视频片段');

  let mergedVideo = outputPath;

  // Step 1: 用转场拼接视频片段
  if (clipFiles.length === 1) {
    mergedVideo = clipFiles[0];
  } else {
    // 逐对应用 xfade 转场
    const { writeFile, rm } = await import('node:fs/promises');
    const { mkdtemp } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const tmpDir = await mkdtemp(join(tmpdir(), 'compose-'));

    try {
      let current = clipFiles[0];
      for (let i = 1; i < clipFiles.length; i++) {
        const out = join(tmpDir, `merged_${String(i).padStart(3, '0')}.mp4`);
        await xfade(current, clipFiles[i], out, transition, transitionDuration);
        current = out;
      }
      mergedVideo = current;
    } catch (err) {
      // 转场失败时 fallback 到 concat demuxer
      console.warn('[Compose] 转场失败，回退到硬切拼接:', err.message);
      const listFile = join(tmpDir, 'list.txt');
      await writeFile(listFile, clipFiles.map(f => `file '${f}'`).join('\n'));
      const fallback = join(tmpDir, 'concat_fallback.mp4');
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
        '-c', 'copy', fallback,
      ], { timeout: 180000 });
      mergedVideo = fallback;
    }
  }

  // Step 2: 混入 BGM
  if (bgmFile && existsSync(bgmFile)) {
    const tmpBgmOutput = outputPath.replace('.mp4', '_nobgm.mp4');
    const { rename } = await import('node:fs/promises');

    try {
      // 获取视频时长
      const probe = await execFileAsync('ffprobe', [
        '-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', mergedVideo,
      ], { timeout: 10000 });
      const videoDuration = parseFloat(probe.stdout.trim()) || 60;

      // BGM: 循环到视频长度 + fade out 最后 3 秒
      const fadeStart = Math.max(0, videoDuration - 3);
      await execFileAsync('ffmpeg', [
        '-y',
        '-i', mergedVideo,
        '-stream_loop', '-1', '-i', bgmFile,
        '-filter_complex',
        `[1:a]volume=${bgmVolume},afade=t=out:st=${fadeStart}:d=3[bgm];` +
        `[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=3[aout]`,
        '-map', '0:v', '-map', '[aout]',
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
        '-shortest',
        outputPath,
      ], { timeout: 180000 });
    } catch (err) {
      console.warn('[Compose] BGM 混合失败，使用无 BGM 版本:', err.message);
      const { copyFileSync } = await import('node:fs');
      copyFileSync(mergedVideo, outputPath);
    }
  } else {
    // 无 BGM，直接复制
    if (mergedVideo !== outputPath) {
      const { copyFileSync } = await import('node:fs');
      copyFileSync(mergedVideo, outputPath);
    }
  }

  return outputPath;
}
