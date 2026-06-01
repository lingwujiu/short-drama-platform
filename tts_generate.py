#!/usr/bin/env python3
"""TTS 生成脚本 - 使用 edge-tts 生成语音和字幕"""
import asyncio
import json
import sys
import os

def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "用法: python3 tts_generate.py <params_json_file>"}))
        sys.exit(1)

    params_file = sys.argv[1]
    with open(params_file, 'r', encoding='utf-8') as f:
        params = json.load(f)

    asyncio.run(generate(params))

async def generate(params):
    try:
        import edge_tts

        text = params.get('text', '')
        voice = params.get('voice', 'zh-CN-YunxiNeural')
        rate = params.get('rate', '+0%')
        volume = params.get('volume', '+0%')
        output_audio = params.get('output_audio', 'output.mp3')
        output_srt = params.get('output_srt', '')

        if not text.strip():
            print(json.dumps({"error": "文本为空"}))
            sys.exit(1)

        # 生成语音
        communicate = edge_tts.Communicate(text, voice, rate=rate, volume=volume)
        subs = []
        with open(output_audio, 'wb') as f:
            async for chunk in communicate.stream():
                if chunk["type"] == "audio":
                    f.write(chunk["data"])
                elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                    subs.append({
                        "offset": chunk["offset"],        # 微秒
                        "duration": chunk["duration"],    # 微秒
                        "text": chunk["text"],
                    })

        # 生成 SRT 字幕
        if output_srt and subs:
            srt_content = generate_srt(subs, text)
            with open(output_srt, 'w', encoding='utf-8') as f:
                f.write(srt_content)

        # 获取音频时长（edge-tts offset 是 100 纳秒单位，除以 10000 得毫秒）
        duration_ms = 0
        if subs:
            last = subs[-1]
            duration_ms = (last["offset"] + last["duration"]) / 10000

        result = {
            "ok": True,
            "audio_file": output_audio,
            "srt_file": output_srt if output_srt and subs else "",
            "duration_ms": int(duration_ms),
            "word_count": len(subs),
        }
        print(json.dumps(result, ensure_ascii=False))

    except Exception as e:
        print(json.dumps({"error": str(e)}))
        sys.exit(1)

def generate_srt(words, full_text):
    """从 word boundary 事件生成 SRT 字幕，按句子分组"""
    # 按标点符号分句
    sentences = split_sentences(full_text)
    if not sentences:
        sentences = [full_text]

    srt_entries = []
    word_idx = 0

    for sent_idx, sentence in enumerate(sentences):
        sentence = sentence.strip()
        if not sentence:
            continue

        # 找到这个句子对应的 word boundaries
        sent_words = []
        remaining = sentence
        while word_idx < len(words) and remaining:
            w = words[word_idx]
            w_text = w["text"]
            # 检查当前 word 是否是句子的一部分
            pos = remaining.find(w_text)
            if pos == -1:
                # 尝试去掉标点匹配
                clean_remaining = remaining.lstrip('，。！？、；：""''（）【】《》…—,.!?;:\'"()[]<>')
                pos = clean_remaining.find(w_text)
                if pos == -1:
                    break
            sent_words.append(w)
            remaining = remaining[pos + len(w_text):]
            word_idx += 1

        if sent_words:
            start_us = sent_words[0]["offset"]
            end_us = sent_words[-1]["offset"] + sent_words[-1]["duration"]
            srt_entries.append({
                "index": len(srt_entries) + 1,
                "start": start_us,
                "end": end_us,
                "text": sentence,
            })

    # 格式化为 SRT
    lines = []
    for entry in srt_entries:
        lines.append(str(entry["index"]))
        lines.append(f"{format_time(entry['start'])} --> {format_time(entry['end'])}")
        lines.append(entry["text"])
        lines.append("")

    return "\n".join(lines)

def split_sentences(text):
    """按标点符号分句"""
    import re
    # 中英文标点分句
    parts = re.split(r'([。！？；\n.!?;])', text)
    sentences = []
    current = ""
    for part in parts:
        current += part
        if re.match(r'[。！？；\n.!?;]', part):
            sentences.append(current)
            current = ""
    if current.strip():
        sentences.append(current)
    return sentences

def format_time(ticks):
    """100纳秒 ticks 转 SRT 时间格式 HH:MM:SS,mmm"""
    ms = int(ticks / 10000)
    s, ms = divmod(ms, 1000)
    m, s = divmod(s, 60)
    h, m = divmod(m, 60)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"

if __name__ == '__main__':
    main()
