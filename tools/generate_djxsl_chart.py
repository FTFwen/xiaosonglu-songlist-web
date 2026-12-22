#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl 音频分析自动写谱工具（纯 Python 标准库 + ffmpeg）

用途：
  从主站歌单曲库（data/xiaosonglu/song_catalog.json + audio_index.json）
  自动定位完整单次演唱曲目的本地音频，解码 PCM 后分析真实能量包络、
  分频段起始点、BPM、首拍相位偏移、段落密度与亮度轮廓，生成与
  djxsl/ 网页游戏及内置谱面编辑器完全兼容的统一 JSON 谱面。

示例：
  python tools/generate_djxsl_chart.py --song "夜に駆ける" --mode 4B --bpm-hint 130 \
    --out djxsl/charts/song-437-yoru-ni-kakeru.json
"""

from __future__ import annotations

import argparse
import array
import datetime
import json
import math
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

try:
    from djxsl_chart_generators import (
        DIFFICULTY_PROFILES,
        ENGINE_CHOICES,
        VALID_NOTE_TYPES,
        analyze_wav_stft,
        detect_bpm_and_offset_fast,
        generate_chart_v2,
        load_lyric_phrases,
    )
except ImportError:  # 支持从仓库根目录以 module 方式调用
    from tools.djxsl_chart_generators import (
        DIFFICULTY_PROFILES,
        ENGINE_CHOICES,
        VALID_NOTE_TYPES,
        analyze_wav_stft,
        detect_bpm_and_offset_fast,
        generate_chart_v2,
        load_lyric_phrases,
    )

REPO_ROOT = Path(__file__).resolve().parent.parent
LOCAL_FFMPEG = REPO_ROOT / "tools" / "ffmpeg" / "ffmpeg.exe"
DEFAULT_FFMPEG = Path(r"E:\tool\UVR5\Ultimate Vocal Remover\ffmpeg.exe")


def find_ffmpeg(explicit: str | None) -> Path:
    if explicit:
        p = Path(explicit)
        if p.is_file():
            return p
        raise FileNotFoundError(f"指定的 ffmpeg 不存在: {p}")
    if LOCAL_FFMPEG.is_file():
        return LOCAL_FFMPEG
    if DEFAULT_FFMPEG.is_file():
        return DEFAULT_FFMPEG
    return Path("ffmpeg")


def load_song_metadata(root: Path, song_name: str) -> dict:
    catalog = json.loads((root / "data/xiaosonglu/song_catalog.json").read_text(encoding="utf-8"))
    audio_index = json.loads((root / "data/xiaosonglu/audio_index.json").read_text(encoding="utf-8"))
    target = None
    for item in catalog["songs"]:
        if item.get("song_name") == song_name or item.get("display_song_name") == song_name:
            target = item
            break
    if not target:
        raise ValueError(f"未在 song_catalog.json 中找到曲目: {song_name}")
    mapped = audio_index["audios"].get(target["song_name"]) or audio_index["audios"].get(target.get("row_key", ""))
    if not mapped:
        raise ValueError(f"曲目缺少本地音频映射: {song_name}")
    rel_path = mapped.split("?", 1)[0]
    audio_file = root / rel_path
    if not audio_file.is_file():
        raise FileNotFoundError(f"本地音频文件不存在: {audio_file}")
    return {
        "songId": int(target["song_id"]),
        "songName": str(target["song_name"]),
        "displaySongName": str(target.get("display_song_name") or target["song_name"]),
        "rowKey": str(target.get("row_key") or ""),
        "artist": str(target.get("artist") or ""),
        "language": str(target.get("language") or ""),
        "type": str(target.get("type") or ""),
        "singCount": int(target.get("sing_count") or 0),
        "lastSingAt": str(target.get("last_sing_at") or ""),
        "audioRelUrl": mapped.replace("\\", "/"),
        "audioFile": audio_file,
    }


def decode_to_mono_wav(ffmpeg: Path, audio_file: Path, wav_path: Path, sample_rate: int = 22050) -> None:
    cmd = [
        str(ffmpeg),
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(audio_file),
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(sample_rate),
        "-sample_fmt",
        "s16",
        str(wav_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0 or not wav_path.is_file():
        raise RuntimeError(f"ffmpeg 解码失败: {proc.stderr}")


def extract_features(wav_path: Path, hop: int = 256) -> tuple[dict, float, int]:
    """提取全曲短时能量、低频/中频/高频分频段包络与起始点强度（纯标准库实现）。"""
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    duration_ms = int(round(n_frames * 1000.0 / sr))
    samples = array.array("h")
    samples.frombytes(raw)
    if sys.byteorder != "little":
        samples.byteswap()

    n_hops = max(1, (len(samples) - hop) // hop)
    rms = [0.0] * n_hops
    low_e = [0.0] * n_hops
    high_e = [0.0] * n_hops
    zcr = [0.0] * n_hops

    # 一阶低通滤波器系数（约 180Hz 截止，近似底鼓/贝斯能量）
    rc = 1.0 / (2.0 * math.pi * 180.0)
    dt = 1.0 / sr
    alpha = dt / (rc + dt)
    lp = 0.0
    prev = 0.0
    inv_scale = 1.0 / 32768.0

    for h in range(n_hops):
        start = h * hop
        sum_sq = 0.0
        sum_low = 0.0
        sum_high = 0.0
        crossings = 0
        for i in range(start, start + hop):
            x = samples[i] * inv_scale
            sum_sq += x * x
            lp += alpha * (x - lp)
            sum_low += lp * lp
            dx = x - prev
            sum_high += dx * dx
            if (x >= 0.0) != (prev >= 0.0):
                crossings += 1
            prev = x
        rms[h] = math.sqrt(sum_sq / hop)
        low_e[h] = math.sqrt(sum_low / hop)
        high_e[h] = math.sqrt(sum_high / hop)
        zcr[h] = crossings / hop

    def normalize(arr: list[float]) -> list[float]:
        peak = max(arr) if arr else 1.0
        if peak <= 1e-9:
            return [0.0] * len(arr)
        return [v / peak for v in arr]

    rms_n = normalize(rms)
    low_n = normalize(low_e)
    high_n = normalize(high_e)
    mid_n = normalize([max(0.0, rms_n[i] - 0.55 * low_n[i]) for i in range(n_hops)])

    def positive_diff(arr: list[float]) -> list[float]:
        out = [0.0] * len(arr)
        for i in range(1, len(arr)):
            d = arr[i] - arr[i - 1]
            out[i] = d if d > 0.0 else 0.0
        return normalize(out)

    onset_low = positive_diff(low_n)
    onset_mid = positive_diff(mid_n)
    onset_high = positive_diff(high_n)
    raw_onset = [
        0.46 * onset_low[i] + 0.39 * onset_mid[i] + 0.15 * onset_high[i]
        for i in range(n_hops)
    ]

    # 自适应局部均值扣减，让主歌与副歌都能显现清晰节奏起音
    half_win = max(4, int(0.35 * sr / hop))
    prefix = [0.0] * (n_hops + 1)
    for i, v in enumerate(raw_onset):
        prefix[i + 1] = prefix[i] + v
    novelty = [0.0] * n_hops
    for i in range(n_hops):
        lo = max(0, i - half_win)
        hi = min(n_hops, i + half_win + 1)
        local_mean = (prefix[hi] - prefix[lo]) / (hi - lo)
        novelty[i] = max(0.0, raw_onset[i] - local_mean * 0.92)
    novelty = normalize(novelty)

    hop_ms = hop * 1000.0 / sr
    features = {
        "rms": rms_n,
        "low": low_n,
        "mid": mid_n,
        "high": high_n,
        "zcr": zcr,
        "onsetLow": onset_low,
        "onsetMid": onset_mid,
        "novelty": novelty,
    }
    return features, hop_ms, duration_ms


def interpolate(arr: list[float], idx_f: float) -> float:
    if idx_f <= 0:
        return arr[0]
    if idx_f >= len(arr) - 1:
        return arr[-1]
    i = int(idx_f)
    frac = idx_f - i
    return arr[i] * (1.0 - frac) + arr[i + 1] * frac


def detect_bpm_and_offset(
    features: dict,
    hop_ms: float,
    duration_ms: int,
    bpm_hint: float | None = None,
) -> tuple[float, float]:
    """基于起始点自相关与相位搜索锁定精确 BPM 与首拍偏移。"""
    nov = features["novelty"]
    rms = features["rms"]
    # 选取有效演奏主体（剔除头尾极安静部分）
    active_indices = [i for i, v in enumerate(rms) if v > 0.12]
    if len(active_indices) < 200:
        start_idx, end_idx = 0, len(nov)
    else:
        start_idx = active_indices[0]
        end_idx = active_indices[-1]
    sub = nov[start_idx:end_idx]
    step = 2  # 降采样加速自相关，保持 ~23ms 分辨率
    ds = [sub[i] for i in range(0, len(sub), step)]
    ds_hop_ms = hop_ms * step

    if bpm_hint and bpm_hint > 0:
        min_bpm = max(70.0, bpm_hint - 10.0)
        max_bpm = min(210.0, bpm_hint + 10.0)
    else:
        min_bpm, max_bpm = 85.0, 180.0

    best_bpm = bpm_hint or 128.0
    best_score = -1.0
    bpm = min_bpm
    while bpm <= max_bpm + 1e-6:
        lag_frames = (60000.0 / bpm) / ds_hop_ms
        score = 0.0
        count = 0
        # 使用线性插值 lag 消除整数帧取整误差，防止 4 分钟曲目后半段漂拍
        # 联合评估 4拍 / 8拍 长周期一致性，对真实 BPM 极敏感
        for mult, weight in ((1, 0.50), (2, 0.70), (4, 1.0), (8, 0.90)):
            lag_f = lag_frames * mult
            lag_i = int(lag_f)
            frac = lag_f - lag_i
            if lag_i <= 0 or lag_i + 1 >= len(ds) - 10:
                continue
            s = 0.0
            n = len(ds) - lag_i - 1
            for i in range(0, n, 2):
                val = ds[i + lag_i] * (1.0 - frac) + ds[i + lag_i + 1] * frac
                s += ds[i] * val
            score += weight * (s / max(1, n // 2))
            count += 1
        if count and bpm_hint:
            diff = (bpm - bpm_hint) / 2.5
            score *= 0.92 + 0.12 * math.exp(-0.5 * diff * diff)
        if score > best_score:
            best_score = score
            best_bpm = bpm
        bpm += 0.1

    beat_ms = 60000.0 / best_bpm
    # 在 [0, beat_ms) 内以 2ms 精度搜索最佳首拍相位偏移
    # 聚焦歌曲中能量最高的区间，避免前奏清唱或静音干扰
    best_offset = 0.0
    best_phase_score = -1.0
    sample_start_ms = max(1500.0, start_idx * hop_ms)
    sample_end_ms = min(duration_ms - 1500.0, end_idx * hop_ms)
    total_beats = int((sample_end_ms - sample_start_ms) / beat_ms)

    off = 0.0
    while off < beat_ms:
        s = 0.0
        for b in range(total_beats):
            t_ms = sample_start_ms + off + b * beat_ms
            if t_ms >= sample_end_ms:
                break
            idx_f = t_ms / hop_ms
            # 强拍权重大于半拍
            s += interpolate(nov, idx_f) * 1.0
            s += interpolate(nov, idx_f + (beat_ms * 0.5) / hop_ms) * 0.45
        if s > best_phase_score:
            best_phase_score = s
            best_offset = off
        off += 2.0

    # 折算到 [0, beat_ms) 的基准首拍偏移
    normalized_offset = (sample_start_ms + best_offset) % beat_ms
    return round(best_bpm, 2), round(normalized_offset, 1)


def percentile(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = max(0, min(len(s) - 1, int(round((len(s) - 1) * p))))
    return s[idx]


def window_avg(arr: list[float], hop_ms: float, start_ms: float, end_ms: float) -> float:
    i0 = max(0, int(start_ms / hop_ms))
    i1 = min(len(arr), int(math.ceil(end_ms / hop_ms)))
    if i1 <= i0:
        return 0.0
    return sum(arr[i0:i1]) / (i1 - i0)


def window_max(arr: list[float], hop_ms: float, start_ms: float, end_ms: float) -> float:
    i0 = max(0, int(start_ms / hop_ms))
    i1 = min(len(arr), int(math.ceil(end_ms / hop_ms)))
    if i1 <= i0:
        return 0.0
    return max(arr[i0:i1])


def build_sections(rms: list[float], hop_ms: float, bpm: float, offset_ms: float, duration_ms: int) -> list[dict]:
    beat_ms = 60000.0 / bpm
    bar_ms = beat_ms * 4.0
    n_bars = max(1, int((duration_ms - offset_ms) / bar_ms))
    bar_energies = [
        window_avg(rms, hop_ms, offset_ms + b * bar_ms, offset_ms + (b + 1) * bar_ms)
        for b in range(n_bars)
    ]
    # 3 小节滑动均值平滑能量包络，减少相邻小节瞬态尖峰引发的段落抖动
    smoothed_energies = [
        sum(bar_energies[max(0, b - 1) : min(n_bars, b + 2)])
        / (min(n_bars, b + 2) - max(0, b - 1))
        for b in range(n_bars)
    ]
    p30 = percentile(smoothed_energies, 0.30)
    p62 = percentile(smoothed_energies, 0.62)
    p78 = percentile(smoothed_energies, 0.78)

    def label_bar(bar_idx: int, e: float) -> str:
        frac = bar_idx / max(1, n_bars)
        if frac < 0.06 and e < p62:
            return "intro"
        if frac > 0.92 and e < p62:
            return "outro"
        if e >= p78:
            return "chorus"
        if e >= p62:
            return "pre-chorus"
        if e <= p30 and 0.45 < frac < 0.85:
            return "bridge"
        return "verse"

    labels = [label_bar(b, smoothed_energies[b]) for b in range(n_bars)]
    # 合并孤立单小节抖动
    smoothed = list(labels)
    for b in range(1, n_bars - 1):
        if smoothed[b - 1] == smoothed[b + 1] and smoothed[b] != smoothed[b - 1]:
            smoothed[b] = smoothed[b - 1]

    # 构建连续段落区间 [label, start_bar_idx, end_bar_idx_exclusive]
    runs: list[list] = []
    cur_label = smoothed[0]
    cur_start = 0
    for b in range(1, n_bars):
        if smoothed[b] != cur_label:
            runs.append([cur_label, cur_start, b])
            cur_label = smoothed[b]
            cur_start = b
    runs.append([cur_label, cur_start, n_bars])

    # 最短段落跨度合并（至少 4 小节），消除零碎 chorus / pre-chorus 切换
    min_bars = 4

    def run_avg_energy(r: list) -> float:
        seg = smoothed_energies[r[1] : r[2]]
        return sum(seg) / len(seg) if seg else 0.0

    def coalesce_runs(items: list[list]) -> list[list]:
        merged: list[list] = []
        for r in items:
            if merged and merged[-1][0] == r[0]:
                merged[-1][2] = r[2]
            else:
                merged.append(r)
        return merged

    while len(runs) > 1:
        short_idx = min(
            (i for i, r in enumerate(runs) if (r[2] - r[1]) < min_bars),
            key=lambda i: (runs[i][2] - runs[i][1], i),
            default=-1,
        )
        if short_idx < 0:
            break
        cur = runs[short_idx]
        if short_idx == 0:
            merge_to = 1
        elif short_idx == len(runs) - 1:
            merge_to = short_idx - 1
        else:
            e_cur = run_avg_energy(cur)
            e_prev = run_avg_energy(runs[short_idx - 1])
            e_next = run_avg_energy(runs[short_idx + 1])
            merge_to = short_idx - 1 if abs(e_cur - e_prev) <= abs(e_cur - e_next) else short_idx + 1
        if merge_to < short_idx:
            runs[merge_to][2] = cur[2]
        else:
            runs[merge_to][1] = cur[1]
        runs.pop(short_idx)
        runs = coalesce_runs(runs)

    sections = []
    for idx, (label, start_b, end_b) in enumerate(runs):
        sections.append({
            "label": label,
            "startMs": int(round(offset_ms + start_b * bar_ms)),
            "endMs": duration_ms if idx == len(runs) - 1 else int(round(offset_ms + end_b * bar_ms)),
            "startBar": start_b + 1,
            "endBar": end_b,
        })
    return sections


def generate_notes(
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    mode: str,
    sections: list[dict],
) -> list[dict]:
    lane_count = 4 if mode == "4B" else 6
    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0  # 1/4 拍（十六分音符）网格
    rms = features["rms"]
    nov = features["novelty"]
    o_low = features["onsetLow"]
    o_mid = features["onsetMid"]
    zcr = features["zcr"]

    # 有效音频起止边界（避开首尾静音）
    first_active = next((i * hop_ms for i, v in enumerate(rms) if v > 0.08), 500.0)
    last_active = next((i * hop_ms for i in range(len(rms) - 1, -1, -1) if v_ok(rms[i])), duration_ms - 800.0)
    play_start_ms = max(1200.0, first_active + 150.0)
    play_end_ms = min(duration_ms - 900.0, last_active - 250.0)

    active_zcr = [zcr[i] for i, v in enumerate(rms) if v > 0.14]
    z_lo = percentile(active_zcr, 0.12)
    z_hi = max(z_lo + 0.02, percentile(active_zcr, 0.88))

    def section_at(t_ms: float) -> dict:
        for sec in sections:
            if sec["startMs"] <= t_ms < sec["endMs"]:
                return sec
        return sections[-1]

    # 计算十六分网格候选的起始点得分
    total_steps = int((play_end_ms - offset_ms) / step_ms)
    active_nov = [
        window_max(nov, hop_ms, offset_ms + s * step_ms - 28, offset_ms + s * step_ms + 28)
        for s in range(max(0, total_steps))
        if offset_ms + s * step_ms >= play_start_ms
    ]
    p_intro = percentile(active_nov, 0.72)
    p_verse = percentile(active_nov, 0.56)
    p_pre = percentile(active_nov, 0.48)
    p_chorus = percentile(active_nov, 0.34)
    p_bridge = percentile(active_nov, 0.64)
    p_outro = percentile(active_nov, 0.70)

    notes: list[dict] = []
    lane_busy_until = [-9999.0] * lane_count
    last_lane = 0
    last_side_ms = -9999.0
    side_toggle = 0
    last_chord_ms = -9999.0
    last_note_ms = -9999.0
    prev_section_label = ""
    stair_dir = 1
    next_id = 1

    # 对称双押组合（符合 4B/6B 舒适手型）
    chord_pairs = [(0, 3), (1, 2), (0, 2), (1, 3)] if lane_count == 4 else [(0, 5), (1, 4), (2, 3), (0, 3), (2, 5)]
    chord_idx = 0

    for s in range(total_steps + 1):
        t_ms = offset_ms + s * step_ms
        if t_ms < play_start_ms or t_ms > play_end_ms:
            continue
        sec = section_at(t_ms)
        label = sec["label"]
        is_section_head = label != prev_section_label
        prev_section_label = label

        sub = s % 4  # 0=正拍, 2=八分反拍, 1/3=十六分切分
        beat_in_bar = (s // 4) % 4
        is_downbeat = (sub == 0 and beat_in_bar == 0)

        local_rms = window_avg(rms, hop_ms, t_ms - 40, t_ms + 80)
        if local_rms < 0.065:
            continue

        score = window_max(nov, hop_ms, t_ms - 32, t_ms + 32)
        low_hit = window_max(o_low, hop_ms, t_ms - 32, t_ms + 32)
        mid_hit = window_max(o_mid, hop_ms, t_ms - 32, t_ms + 32)
        bright = (window_avg(zcr, hop_ms, t_ms, t_ms + 90) - z_lo) / (z_hi - z_lo)
        bright = max(0.0, min(1.0, bright))

        # 段落驱动的节奏阈值与网格开放度
        if label == "chorus":
            allow_16th = True
            threshold = p_chorus
            min_gap_ms = step_ms * 0.92
        elif label == "pre-chorus":
            allow_16th = False
            threshold = p_pre
            min_gap_ms = beat_ms * 0.45
        elif label == "verse":
            allow_16th = False
            threshold = p_verse
            min_gap_ms = beat_ms * 0.48
        elif label == "bridge":
            allow_16th = False
            threshold = p_bridge
            min_gap_ms = beat_ms * 0.85
        else:
            allow_16th = False
            threshold = p_intro if label == "intro" else p_outro
            min_gap_ms = beat_ms * 0.90

        if sub in (1, 3) and not allow_16th:
            continue

        # 正拍、重拍放宽阈值，保持稳定的节拍锚点
        effective_thresh = threshold
        if is_downbeat:
            effective_thresh *= 0.62
        elif sub == 0:
            effective_thresh *= 0.78
        elif sub == 2:
            effective_thresh *= 0.96
        else:
            effective_thresh *= 1.38

        # DJMax 经典左右侧轨：段落切换或副歌强重拍放置
        if (is_section_head and label in ("chorus", "pre-chorus", "bridge") and t_ms - last_side_ms >= 2200.0) or (
            label == "chorus" and is_downbeat and (low_hit > 0.42 or mid_hit > 0.48) and t_ms - last_side_ms >= 3200.0
        ):
            side_lane = "L" if side_toggle % 2 == 0 else "R"
            side_toggle += 1
            notes.append({
                "id": f"n{next_id}",
                "timeMs": int(round(t_ms)),
                "lane": side_lane,
                "type": "side",
            })
            next_id += 1
            last_side_ms = t_ms

        if score < effective_thresh and not (is_downbeat and label in ("chorus", "pre-chorus", "verse")):
            continue
        if t_ms - last_note_ms < min_gap_ms:
            continue

        # 按亮度 + 楼梯动势选轨，避免长时间连续单键连打（jack）
        raw_lane = int(round(bright * (lane_count - 1)))
        if label == "chorus" and (t_ms - last_note_ms) <= beat_ms * 0.58:
            # 高密度区间优先使用交替楼梯 / 交互，还原 DJMax 手感
            lane = (last_lane + stair_dir) % lane_count
            if lane == 0:
                stair_dir = 1
            elif lane == lane_count - 1:
                stair_dir = -1
        else:
            lane = raw_lane
            if lane == last_lane and t_ms - last_note_ms < beat_ms * 0.95:
                lane = (lane + (1 if lane < lane_count // 2 else -1)) % lane_count

        # 避免落到正在长按占用的轨道上
        if t_ms <= lane_busy_until[lane] + 65.0:
            free = [i for i in range(lane_count) if t_ms > lane_busy_until[i] + 65.0]
            if not free:
                continue
            lane = min(free, key=lambda i: abs(i - raw_lane))

        # 长按音符判定：在主歌/前奏/桥段/尾奏或强正拍检测后续能量是否持续饱满
        is_hold = False
        hold_end_ms = t_ms
        if sub == 0 and label in ("intro", "verse", "bridge", "outro") or (is_downbeat and label == "pre-chorus"):
            tail_1 = window_avg(rms, hop_ms, t_ms + beat_ms * 0.35, t_ms + beat_ms * 1.1)
            tail_2 = window_avg(rms, hop_ms, t_ms + beat_ms * 1.1, t_ms + beat_ms * 1.9)
            if tail_1 >= max(0.18, local_rms * 0.72):
                beats_len = 2 if (tail_2 >= local_rms * 0.68 and label in ("intro", "bridge", "outro")) else 1
                cand_end = t_ms + beats_len * beat_ms - step_ms * 0.5
                if cand_end <= play_end_ms and (t_ms - lane_busy_until[lane]) > 140.0:
                    is_hold = True
                    hold_end_ms = cand_end

        if is_hold:
            notes.append({
                "id": f"n{next_id}",
                "timeMs": int(round(t_ms)),
                "lane": lane,
                "type": "hold",
                "endMs": int(round(hold_end_ms)),
            })
            next_id += 1
            lane_busy_until[lane] = hold_end_ms
            last_lane = lane
            last_note_ms = t_ms
            continue

        # 副歌强 accent 触发对称双押
        make_chord = (
            label == "chorus"
            and sub == 0
            and (is_downbeat or (low_hit > 0.45 and mid_hit > 0.45))
            and (t_ms - last_chord_ms >= beat_ms * 1.9)
        )
        if make_chord:
            pair = chord_pairs[chord_idx % len(chord_pairs)]
            chord_idx += 1
            if all(t_ms > lane_busy_until[ln] + 65.0 for ln in pair):
                for ln in pair:
                    notes.append({
                        "id": f"n{next_id}",
                        "timeMs": int(round(t_ms)),
                        "lane": ln,
                        "type": "tap",
                    })
                    next_id += 1
                    lane_busy_until[ln] = t_ms + 75.0
                last_lane = pair[-1]
                last_chord_ms = t_ms
                last_note_ms = t_ms
                continue

        notes.append({
            "id": f"n{next_id}",
            "timeMs": int(round(t_ms)),
            "lane": lane,
            "type": "tap",
        })
        next_id += 1
        lane_busy_until[lane] = t_ms + 75.0
        last_lane = lane
        last_note_ms = t_ms

    # 排序并执行防冲突去重校验
    notes.sort(key=lambda n: (n["timeMs"], str(n["lane"])))
    return notes


def v_ok(val: float) -> bool:
    return val > 0.08


def validate_chart(chart: dict) -> dict:
    mode = chart["mode"]
    main_lanes = set(range(4 if mode == "4B" else 6))
    side_lanes = {"L", "R"}
    valid_lanes = main_lanes | side_lanes
    duration = int(chart["durationMs"])
    taps = holds = sides = side_holds = catches = criticals = 0
    overlaps = 0

    by_lane: dict = {ln: [] for ln in valid_lanes}
    for n in chart["notes"]:
        ntype = n.get("type", "tap")
        if ntype not in VALID_NOTE_TYPES:
            raise ValueError(f"非法音符类型: {ntype}")
        lane = n["lane"]
        if lane not in valid_lanes:
            raise ValueError(f"非法轨道 {lane} (mode={mode})")
        if ntype in ("side", "side_hold") and lane not in side_lanes:
            raise ValueError(f"{ntype} 只能位于侧轨 L/R: {n}")
        if ntype in ("tap", "hold", "catch") and lane not in main_lanes:
            raise ValueError(f"{ntype} 只能位于主轨: {n}")
        t = int(n["timeMs"])
        if t < 0 or t > duration:
            raise ValueError(f"音符时间戳越界: {t}ms (duration={duration}ms)")
        end_t = t
        if ntype in ("hold", "side_hold"):
            end_t = int(n.get("endMs", 0))
            if end_t <= t + 60 or end_t > duration:
                raise ValueError(f"长按音符 endMs 非法: {n}")
            if ntype == "hold":
                holds += 1
            else:
                side_holds += 1
        elif ntype == "side":
            sides += 1
        elif ntype == "catch":
            catches += 1
        elif ntype == "critical":
            criticals += 1
        else:
            taps += 1
        by_lane[lane].append((t, end_t, ntype))

    for lane, items in by_lane.items():
        items.sort(key=lambda x: (x[0], x[1]))
        prev_end = -99999
        for t, end_t, _ in items:
            if t < prev_end + 35:
                overlaps += 1
            prev_end = max(prev_end, end_t)

    if overlaps > 0:
        raise ValueError(f"检测到 {overlaps} 处同轨重叠或间距不足(<35ms)冲突")

    total = len(chart["notes"])
    return {
        "totalNotes": total,
        "taps": taps,
        "holds": holds,
        "sides": sides,
        "sideHolds": side_holds,
        "catches": catches,
        "criticals": criticals,
        "overlaps": overlaps,
    }


def _load_song_by_id(root: Path, song_id: int) -> dict:
    catalog = json.loads((root / "data/xiaosonglu/song_catalog.json").read_text(encoding="utf-8"))
    for item in catalog["songs"]:
        if int(item["song_id"]) == int(song_id):
            return load_song_metadata(root, str(item["song_name"]))
    raise ValueError(f"未在 song_catalog.json 中找到 song_id={song_id}")


BATCH_V03_SPECS = [
    # (song_id, bpm_hint, [(mode, difficulty, level, engine), ...])
    (437, 130.0, [
        ("4B", "NORMAL", 6, "stft-hpss"),
        ("4B", "HARD", 9, "lyrics-melody"),
        ("4B", "MAXIMUM", 12, "pattern-grammar"),
        ("6B", "NORMAL", 6, "pattern-grammar"),
        ("6B", "HARD", 10, "stft-hpss"),
        ("6B", "MAXIMUM", 12, "lyrics-melody"),
    ]),
    (460, 123.0, [
        ("4B", "NORMAL", 5, "lyrics-melody"),
        ("4B", "HARD", 8, "stft-hpss"),
        ("4B", "MAXIMUM", 11, "pattern-grammar"),
        ("6B", "HARD", 9, "lyrics-melody"),
        ("6B", "MAXIMUM", 12, "stft-hpss"),
    ]),
    (459, None, [
        ("4B", "HARD", 9, "stft-hpss"),
        ("4B", "MAXIMUM", 12, "pattern-grammar"),
        ("6B", "MAXIMUM", 12, "stft-hpss"),
    ]),
    (463, 107.1, [
        ("4B", "NORMAL", 5, "lyrics-melody"),
        ("4B", "HARD", 8, "pattern-grammar"),
        ("6B", "NORMAL", 5, "stft-hpss"),
    ]),
    (358, 95.7, [
        ("4B", "NORMAL", 5, "lyrics-melody"),
        ("4B", "HARD", 7, "stft-hpss"),
        ("6B", "NORMAL", 6, "pattern-grammar"),
    ]),
    (216, None, [
        ("4B", "NORMAL", 6, "lyrics-melody"),
        ("4B", "HARD", 9, "stft-hpss"),
        ("6B", "HARD", 10, "pattern-grammar"),
    ]),
    (467, None, [
        ("4B", "NORMAL", 4, "lyrics-melody"),
        ("4B", "HARD", 7, "stft-hpss"),
    ]),
    (458, None, [
        ("4B", "NORMAL", 6, "pattern-grammar"),
        ("4B", "HARD", 9, "lyrics-melody"),
        ("6B", "HARD", 9, "stft-hpss"),
    ]),
    (468, None, [
        ("4B", "NORMAL", 4, "lyrics-melody"),
        ("4B", "NORMAL", 5, "pattern-grammar"),
    ]),
    (471, None, [
        ("4B", "NORMAL", 4, "lyrics-melody"),
        ("4B", "HARD", 7, "pattern-grammar"),
    ]),
    (317, None, [
        ("4B", "NORMAL", 3, "lyrics-melody"),
    ]),
    (208, None, [
        ("4B", "HARD", 8, "stft-hpss"),
        ("6B", "MAXIMUM", 11, "pattern-grammar"),
    ]),
]


def _write_json_lf(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")


def rebuild_index(root: Path) -> dict:
    charts_dir = root / "djxsl" / "charts"
    catalog = json.loads((root / "data/xiaosonglu/song_catalog.json").read_text(encoding="utf-8"))["songs"]
    by_id = {int(s["song_id"]): s for s in catalog}

    entries = []
    for p in sorted(charts_dir.glob("*.json")):
        if p.name == "index.json":
            continue
        chart = json.loads(p.read_text(encoding="utf-8"))
        stats = validate_chart(chart)
        sid = int(chart.get("songId") or 0)
        cat = by_id.get(sid, {})
        row_key = str(chart.get("rowKey") or cat.get("row_key") or "").strip()
        dur_sec = max(1.0, float(chart["durationMs"]) / 1000.0)
        level = int(chart.get("level") or 6)
        constant = float(chart.get("constant") if chart.get("constant") is not None else level)
        entries.append({
            "id": str(chart["id"]),
            "songId": sid,
            "songName": str(chart.get("songName") or ""),
            "displaySongName": str(chart.get("displaySongName") or chart.get("songName") or ""),
            "rowKey": row_key,
            "artist": str(chart.get("artist") or ""),
            "language": str(chart.get("language") or ""),
            "type": str(chart.get("type") or ""),
            "mode": str(chart.get("mode") or "4B"),
            "difficulty": str(chart.get("difficulty") or "NORMAL").upper(),
            "level": level,
            "constant": round(constant, 1),
            "bpm": float(chart["bpm"]),
            "offsetMs": float(chart.get("offsetMs") or 0.0),
            "durationMs": int(chart["durationMs"]),
            "generator": str(chart.get("generator") or chart.get("author") or "unknown"),
            "handcrafted": bool(chart.get("handcrafted", False)),
            "chartComment": str(chart.get("chartComment") or ""),
            "noteCount": stats["totalNotes"],
            "avgNps": round(stats["totalNotes"] / dur_sec, 2),
            "counts": {
                "taps": stats["taps"],
                "holds": stats["holds"],
                "sides": stats["sides"],
                "sideHolds": stats["sideHolds"],
                "catches": stats["catches"],
                "criticals": stats["criticals"],
            },
            "path": f"charts/{p.name}",
        })

    diff_order = {"NORMAL": 0, "HARD": 1, "MAXIMUM": 2, "SC": 3}
    entries.sort(
        key=lambda e: (
            e["songId"],
            e["mode"],
            diff_order.get(e["difficulty"], 9),
            e["level"],
            e["id"],
        )
    )
    manifest = {
        "schemaVersion": 2,
        "generatedAt": datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z",
        "charts": entries,
    }
    out_path = charts_dir / "index.json"
    _write_json_lf(out_path, manifest)
    return {
        "ok": True,
        "out": str(out_path),
        "count": len(entries),
    }


def run_batch_v03(root: Path, ffmpeg: Path) -> dict:
    charts_dir = root / "djxsl" / "charts"
    charts_dir.mkdir(parents=True, exist_ok=True)
    results = []
    for song_id, bpm_hint, specs in BATCH_V03_SPECS:
        meta = _load_song_by_id(root, song_id)
        if meta["singCount"] != 1:
            raise ValueError(f"曲目 {song_id} {meta['songName']} sing_count={meta['singCount']} != 1")
        with tempfile.TemporaryDirectory(prefix=f"djxsl_{song_id}_") as tmp_dir:
            wav_path = Path(tmp_dir) / "audio.wav"
            decode_to_mono_wav(ffmpeg, meta["audioFile"], wav_path)
            features, hop_ms, duration_ms = analyze_wav_stft(wav_path)
        bpm, offset_ms = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
        sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
        phrases = load_lyric_phrases(root, song_id)
        min_span = min((s["endBar"] - s["startBar"] + 1 for s in sections), default=0)

        # 若同一曲目同一 mode+difficulty 出现多个等级（如 468 4B NM Lv.4 & Lv.5），追加 -lvN 防止覆盖
        combo_counts: dict = {}
        for mode, difficulty, _, _ in specs:
            key = (mode, difficulty)
            combo_counts[key] = combo_counts.get(key, 0) + 1

        for mode, difficulty, level, engine in specs:
            diff_short = DIFFICULTY_PROFILES[difficulty]["short"]
            suffix = f"-lv{level}" if combo_counts[(mode, difficulty)] > 1 else ""
            cid = f"gen-{song_id}-{mode.lower()}-{diff_short}{suffix}"
            out_path = charts_dir / f"{cid}.json"
            notes, constant, comment = generate_chart_v2(
                features, hop_ms, bpm, offset_ms, duration_ms,
                mode, difficulty, level, sections, phrases, engine, meta["displaySongName"],
            )
            chart = {
                "schemaVersion": 2,
                "id": cid,
                "songId": meta["songId"],
                "songName": meta["songName"],
                "displaySongName": meta["displaySongName"],
                "rowKey": meta["rowKey"],
                "artist": meta["artist"],
                "language": meta["language"],
                "type": meta["type"],
                "audioUrl": meta["audioRelUrl"],
                "mode": mode,
                "difficulty": difficulty,
                "level": level,
                "constant": constant,
                "bpm": bpm,
                "offsetMs": offset_ms,
                "durationMs": duration_ms,
                "generator": engine,
                "handcrafted": False,
                "author": f"DJ.xsl Chart Generator ({engine})",
                "chartComment": comment,
                "sections": sections,
                "notes": notes,
            }
            stats = validate_chart(chart)
            _write_json_lf(out_path, chart)
            nps = round(stats["totalNotes"] / max(1.0, duration_ms / 1000.0), 2)
            row = {
                "id": cid,
                "song": meta["displaySongName"],
                "mode": mode,
                "diff": difficulty,
                "lv": level,
                "const": constant,
                "engine": engine,
                "bpm": bpm,
                "secMinSpan": min_span,
                "nps": nps,
                **stats,
            }
            results.append(row)
            print(
                f"[OK] {cid:26s} Lv.{level:<2d}({constant}) {engine:15s} "
                f"BPM={bpm:<6.2f} NPS={nps:<4.2f} N={stats['totalNotes']:<4d} "
                f"T={stats['taps']} H={stats['holds']} S={stats['sides']} SH={stats['sideHolds']} "
                f"C={stats['catches']} CR={stats['criticals']}",
                flush=True,
            )

    # 清理被新命名替代的旧单谱 djxsl/charts/song-*.json（绝不碰 sc-*.json！）
    removed_old = []
    for old in sorted(charts_dir.glob("song-*.json")):
        old.unlink()
        removed_old.append(old.name)

    idx_info = rebuild_index(root)
    return {
        "ok": True,
        "generated": len(results),
        "removedOld": removed_old,
        "index": idx_info,
        "charts": results,
    }


def export_audio_metrics(root: Path, out_path: Path) -> dict:
    """只读读取本地 audio_asset_baseline.json，导出仅包含字节数的公开清单。"""
    baseline_path = root / "data/xiaosonglu/audio_asset_baseline.json"
    baseline = json.loads(baseline_path.read_text(encoding="utf-8"))
    raw_files = baseline.get("files") or {}
    files = {
        rel_path.replace("\\", "/"): {"bytes": int(info["bytes"])}
        for rel_path, info in sorted(raw_files.items())
        if isinstance(info, dict) and "bytes" in info
    }
    payload = {
        "generatedAt": str(baseline.get("capturedAt") or ""),
        "count": len(files),
        "files": files,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8", newline="\n") as fh:
        fh.write(json.dumps(payload, ensure_ascii=False, indent=2) + "\n")
    return {"ok": True, "out": str(out_path), "count": len(files)}


def main() -> None:
    parser = argparse.ArgumentParser(description="DJ.xsl 音频分析自动写谱脚本")
    parser.add_argument("--root", default=str(REPO_ROOT), help="仓库根目录")
    parser.add_argument("--export-metrics", nargs="?", const="djxsl/data/audio-metrics.json", default=None, help="仅导出公开音频大小清单 JSON")
    parser.add_argument("--batch-v03", action="store_true", help="批量生成 v0.3 12 曲 35 张多策略谱面并重建 index.json")
    parser.add_argument("--rebuild-index", action="store_true", help="扫描并校验 djxsl/charts/*.json 重建 index.json")
    parser.add_argument("--song", default=None, help="主站 song_catalog.json 中的精确曲名")
    parser.add_argument("--mode", choices=["4B", "6B"], default="4B", help="键位模式")
    parser.add_argument("--engine", choices=list(ENGINE_CHOICES) + ["classic"], default="stft-hpss", help="写谱引擎策略")
    parser.add_argument("--bpm-hint", type=float, default=None, help="先验 BPM（可选，加速并防倍速漂移）")
    parser.add_argument("--difficulty", default="NORMAL", help="谱面难度标签")
    parser.add_argument("--level", type=int, default=6, help="难度星级 1-15")
    parser.add_argument("--out", default=None, help="输出谱面 JSON 路径")
    parser.add_argument("--ffmpeg", default=None, help="ffmpeg 可执行文件路径")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    if args.export_metrics is not None:
        out_metrics = (root / args.export_metrics).resolve() if not Path(args.export_metrics).is_absolute() else Path(args.export_metrics)
        print(json.dumps(export_audio_metrics(root, out_metrics), ensure_ascii=False, indent=2))
        return

    if args.rebuild_index:
        print(json.dumps(rebuild_index(root), ensure_ascii=False, indent=2))
        return

    if args.batch_v03:
        ffmpeg = find_ffmpeg(args.ffmpeg)
        summary = run_batch_v03(root, ffmpeg)
        print(json.dumps({
            "ok": summary["ok"],
            "generated": summary["generated"],
            "removedOld": summary["removedOld"],
            "index": summary["index"],
        }, ensure_ascii=False, indent=2))
        return

    if not args.song or not args.out:
        parser.error("写谱模式必须同时提供 --song 和 --out（或使用 --batch-v03 / --rebuild-index / --export-metrics）")
    ffmpeg = find_ffmpeg(args.ffmpeg)
    meta = load_song_metadata(root, args.song)

    if meta["singCount"] != 1:
        print(f"[警告] 曲目 {meta['songName']} 的 sing_count={meta['singCount']}，不符合“未重复唱过”要求！", file=sys.stderr)

    with tempfile.TemporaryDirectory(prefix="djxsl_") as tmp_dir:
        wav_path = Path(tmp_dir) / "audio.wav"
        decode_to_mono_wav(ffmpeg, meta["audioFile"], wav_path)
        if args.engine == "classic":
            features, hop_ms, duration_ms = extract_features(wav_path)
            bpm, offset_ms = detect_bpm_and_offset(features, hop_ms, duration_ms, bpm_hint=args.bpm_hint)
        else:
            features, hop_ms, duration_ms = analyze_wav_stft(wav_path)
            bpm, offset_ms = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=args.bpm_hint)

    sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
    diff = args.difficulty.upper()
    if args.engine == "classic":
        notes = generate_notes(features, hop_ms, bpm, offset_ms, duration_ms, args.mode, sections)
        chart = {
            "schemaVersion": 1,
            "id": f"song-{meta['songId']}-{args.mode.lower()}-prototype",
            "songId": meta["songId"],
            "songName": meta["songName"],
            "displaySongName": meta["displaySongName"],
            "rowKey": meta["rowKey"],
            "artist": meta["artist"],
            "language": meta["language"],
            "type": meta["type"],
            "audioUrl": meta["audioRelUrl"],
            "mode": args.mode,
            "difficulty": diff,
            "level": args.level,
            "bpm": bpm,
            "offsetMs": offset_ms,
            "durationMs": duration_ms,
            "author": "DJ.xsl Audio Analyzer (classic)",
            "sections": sections,
            "notes": notes,
        }
    else:
        phrases = load_lyric_phrases(root, meta["songId"])
        notes, constant, comment = generate_chart_v2(
            features, hop_ms, bpm, offset_ms, duration_ms,
            args.mode, diff, args.level, sections, phrases, args.engine, meta["displaySongName"],
        )
        diff_short = DIFFICULTY_PROFILES.get(diff, {}).get("short", diff.lower())
        chart = {
            "schemaVersion": 2,
            "id": f"gen-{meta['songId']}-{args.mode.lower()}-{diff_short}",
            "songId": meta["songId"],
            "songName": meta["songName"],
            "displaySongName": meta["displaySongName"],
            "rowKey": meta["rowKey"],
            "artist": meta["artist"],
            "language": meta["language"],
            "type": meta["type"],
            "audioUrl": meta["audioRelUrl"],
            "mode": args.mode,
            "difficulty": diff,
            "level": args.level,
            "constant": constant,
            "bpm": bpm,
            "offsetMs": offset_ms,
            "durationMs": duration_ms,
            "generator": args.engine,
            "handcrafted": False,
            "author": f"DJ.xsl Chart Generator ({args.engine})",
            "chartComment": comment,
            "sections": sections,
            "notes": notes,
        }
    stats = validate_chart(chart)

    out_path = (root / args.out).resolve() if not Path(args.out).is_absolute() else Path(args.out)
    _write_json_lf(out_path, chart)

    print(json.dumps({
        "ok": True,
        "out": str(out_path),
        "song": meta["songName"],
        "artist": meta["artist"],
        "audioUrl": meta["audioRelUrl"],
        "bpm": bpm,
        "offsetMs": offset_ms,
        "durationMs": duration_ms,
        "sectionCount": len(sections),
        "sections": sections[:12],
        **stats,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
