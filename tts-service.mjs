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

// ── TTS 引擎类型 ─────────────────────────────────────────
export const TTS_ENGINES = {
  edgetts: { id: 'edgetts', name: 'Edge TTS（默认）', description: '微软免费TTS，音色丰富' },
  azure_ssml: { id: 'azure_ssml', name: 'Azure SSML情感', description: 'SSML标记控制语调/停顿/情感' },
  siliconflow: { id: 'siliconflow', name: '硅基流动CosyVoice', description: '高自然度中文语音' },
};

// ── 角色→声线分配 ───────────────────────────────────────
const FEMALE_VOICES = ['zh-CN-XiaoxiaoNeural','zh-CN-XiaoyiNeural','zh-CN-XiaochenNeural','zh-CN-XiaomengNeural','zh-CN-XiaomoNeural','zh-CN-XiaoxuanNeural'];
const MALE_VOICES = ['zh-CN-YunxiNeural','zh-CN-YunjianNeural','zh-CN-YunyangNeural','zh-CN-YunxiaNeural','zh-CN-YunzeNeural'];

export function assignVoiceByGender(charGender) {
  const g = (charGender || '').toLowerCase();
  if (g.includes('女') || g.includes('female')) return FEMALE_VOICES[Math.floor(Math.random() * FEMALE_VOICES.length)];
  return MALE_VOICES[Math.floor(Math.random() * MALE_VOICES.length)];
}

export function wrapSSML(text, voice, rate, style) {
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN"><voice name="${voice}"><prosody rate="${rate || '+0%'}"><mstts:express-as style="${style || 'neutral'}">${text}</mstts:express-as></prosody></voice></speak>`;
}

// ── 硅基流动 TTS ─────────────────────────────────────────
const SF_API_URL = 'https://api.siliconflow.cn/v1/audio/speech';

export async function siliconflowTTS({ text, voice = 'FunAudioLLM/CosyVoice2-0.5B:anna', apiKey }) {
  const sfKey = apiKey || process.env.SILICONFLOW_API_KEY || '';
  if (!sfKey) throw new Error('请配置 SILICONFLOW_API_KEY 环境变量');

  const body = {
    model: 'FunAudioLLM/CosyVoice2-0.5B',
    input: text,
    voice: voice.replace(/^siliconflow:/, ''),
    response_format: 'mp3',
    speed: 1.0,
  };

  const resp = await fetch(SF_API_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sfKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const err = await resp.text();
    throw new Error(`硅基流动TTS失败: ${resp.status} ${err}`);
  }

  return Buffer.from(await resp.arrayBuffer());
}

// ── 统一的 TTS 生成（支持多引擎）─────────────────────────
export async function generateTTSMulti({ text, voice, rate, volume, engine = 'edgetts', apiKey }) {
  if (!text || !text.trim()) throw new Error('文本不能为空');

  const id = randomUUID().slice(0, 8);
  const audioFile = join(TTS_DIR, `${id}.mp3`);
  const srtFile = join(TTS_DIR, `${id}.srt`);
  const voiceName = voice || (engine === 'siliconflow' ? 'FunAudioLLM/CosyVoice2-0.5B:anna' : 'zh-CN-YunxiNeural');

  // Edge TTS / Azure SSML: 走 Python 脚本
  if (engine === 'edgetts' || engine === 'azure_ssml') {
    let finalText = text.trim();
    if (engine === 'azure_ssml') {
      finalText = wrapSSML(finalText, voiceName, rate, 'neutral');
    }
    const paramsFile = join(TTS_DIR, `${id}.json`);
    const params = { text: finalText, voice: voiceName, rate: rate || '+0%', volume: volume || '+0%', output_audio: audioFile, output_srt: srtFile };
    await writeFile(paramsFile, JSON.stringify(params, null, 2), 'utf-8');
    try {
      const { stdout } = await execFileAsync('python3', [join(__dir, 'tts_generate.py'), paramsFile], { timeout: 60000, maxBuffer: 1024 * 1024 });
      const result = JSON.parse(stdout.trim());
      if (result.error) throw new Error(result.error);
      return { ok: true, id, audio_file: `/api/tts/audio/${id}`, srt_file: result.srt_file ? `/api/tts/srt/${id}` : '', duration_ms: result.duration_ms, engine };
    } finally {
      await unlink(paramsFile).catch(() => {});
    }
  }

  // 硅基流动: HTTP API
  if (engine === 'siliconflow') {
    const mp3Buf = await siliconflowTTS({ text: text.trim(), voice: voiceName, apiKey });
    await writeFile(audioFile, mp3Buf);
    // 硅基流动不返回word boundary，简单按字数估算时长
    const charCount = text.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '').length;
    const durationMs = Math.max(1000, charCount * 250);
    return { ok: true, id, audio_file: `/api/tts/audio/${id}`, srt_file: '', duration_ms: durationMs, engine };
  }

  throw new Error(`不支持的TTS引擎: ${engine}`);
}
