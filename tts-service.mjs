// ── TTS 语音合成服务 ─────────────────────────────────────
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { writeFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

const execFileAsync = promisify(execFile);
const __dir = dirname(import.meta.url.replace('file://', ''));
const TTS_DIR = join(__dir, 'data', 'tts');

// 确保 TTS 输出目录存在
mkdirSync(TTS_DIR, { recursive: true });

// ── 可用音色列表 ─────────────────────────────────────────
export const VOICES = [
  // 中文 - 女声
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓（女，温柔）', lang: 'zh-CN', gender: 'female' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓艺（女，活泼）', lang: 'zh-CN', gender: 'female' },
  { id: 'zh-CN-XiaochenNeural', name: '晓辰（女，成熟）', lang: 'zh-CN', gender: 'female' },
  { id: 'zh-CN-XiaomengNeural', name: '晓梦（女，甜美）', lang: 'zh-CN', gender: 'female' },
  { id: 'zh-CN-XiaomoNeural', name: '晓墨（女，知性）', lang: 'zh-CN', gender: 'female' },
  { id: 'zh-CN-XiaoxuanNeural', name: '晓萱（女，活力）', lang: 'zh-CN', gender: 'female' },
  { id: 'zh-CN-XiaoruiNeural', name: '晓蕊（女，温和）', lang: 'zh-CN', gender: 'female' },
  // 中文 - 男声
  { id: 'zh-CN-YunxiNeural', name: '云希（男，阳光）', lang: 'zh-CN', gender: 'male' },
  { id: 'zh-CN-YunjianNeural', name: '云健（男，沉稳）', lang: 'zh-CN', gender: 'male' },
  { id: 'zh-CN-YunyangNeural', name: '云扬（男，专业）', lang: 'zh-CN', gender: 'male' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏（男，少年）', lang: 'zh-CN', gender: 'male' },
  { id: 'zh-CN-YunzeNeural', name: '云泽（男，磁性）', lang: 'zh-CN', gender: 'male' },
  // 英文
  { id: 'en-US-JennyNeural', name: 'Jenny（女）', lang: 'en-US', gender: 'female' },
  { id: 'en-US-GuyNeural', name: 'Guy（男）', lang: 'en-US', gender: 'male' },
  { id: 'en-US-AriaNeural', name: 'Aria（女）', lang: 'en-US', gender: 'female' },
  { id: 'en-US-DavisNeural', name: 'Davis（男）', lang: 'en-US', gender: 'male' },
];

// ── 语速预设 ─────────────────────────────────────────────
export const RATE_PRESETS = [
  { value: '-30%', label: '很慢' },
  { value: '-15%', label: '较慢' },
  { value: '+0%', label: '正常' },
  { value: '+15%', label: '较快' },
  { value: '+30%', label: '很快' },
];

// ── 生成 TTS ─────────────────────────────────────────────
export async function generateTTS({ text, voice, rate, volume }) {
  if (!text || !text.trim()) {
    throw new Error('文本不能为空');
  }

  const id = randomUUID().slice(0, 8);
  const audioFile = join(TTS_DIR, `${id}.mp3`);
  const srtFile = join(TTS_DIR, `${id}.srt`);
  const paramsFile = join(TTS_DIR, `${id}.json`);

  // 写入参数文件
  const params = {
    text: text.trim(),
    voice: voice || 'zh-CN-YunxiNeural',
    rate: rate || '+0%',
    volume: volume || '+0%',
    output_audio: audioFile,
    output_srt: srtFile,
  };
  await writeFile(paramsFile, JSON.stringify(params, null, 2), 'utf-8');

  try {
    // 调用 Python 脚本
    const { stdout, stderr } = await execFileAsync('python3', [
      join(__dir, 'tts_generate.py'),
      paramsFile,
    ], {
      timeout: 60000,
      maxBuffer: 1024 * 1024,
    });

    const result = JSON.parse(stdout.trim());
    if (result.error) {
      throw new Error(result.error);
    }

    return {
      ok: true,
      id,
      audio_file: `/api/tts/audio/${id}`,
      srt_file: result.srt_file ? `/api/tts/srt/${id}` : '',
      duration_ms: result.duration_ms,
      word_count: result.word_count,
    };
  } finally {
    // 清理参数文件
    await unlink(paramsFile).catch(() => {});
  }
}

// ── 获取 TTS 音频路径 ────────────────────────────────────
export function getTTSAudioPath(id) {
  const p = join(TTS_DIR, `${id}.mp3`);
  return existsSync(p) ? p : null;
}

// ── 获取 TTS 字幕路径 ────────────────────────────────────
export function getTTSSrtPath(id) {
  const p = join(TTS_DIR, `${id}.srt`);
  return existsSync(p) ? p : null;
}

// ── 读取字幕内容 ─────────────────────────────────────────
export function readSrtContent(id) {
  const p = join(TTS_DIR, `${id}.srt`);
  if (!existsSync(p)) return null;
  return readFileSync(p, 'utf-8');
}
