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
import concurrent.futures
import datetime
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import numpy as np

try:
    from djxsl_chart_generators import (
        DIFFICULTY_PROFILES,
        ENGINE_CHOICES,
        VALID_NOTE_TYPES,
        analyze_wav_stft,
        check_m8_max_hands,
        detect_bpm_and_offset_fast,
        generate_chart_v2,
        generate_m8_chart,
        load_lyric_phrases,
        pack_notes_compact,
        unpack_notes_compact,
    )
    from audio_stem_separator import (
        load_features_npz,
        npz_to_engine_features,
    )
    from pc_chart_engine import generate_pc_chart
    from mobile_m8_engine import generate_mobile_m8_chart
    from handcrafted_sc_charts import (
        HANDCRAFTED_SC_BLUEPRINTS,
        build_handcrafted_djmax_sc,
        build_soflan_scroll_changes,
    )
except ImportError:  # 支持从仓库根目录以 module 方式调用
    from tools.djxsl_chart_generators import (
        DIFFICULTY_PROFILES,
        ENGINE_CHOICES,
        VALID_NOTE_TYPES,
        analyze_wav_stft,
        check_m8_max_hands,
        detect_bpm_and_offset_fast,
        generate_chart_v2,
        generate_m8_chart,
        load_lyric_phrases,
        pack_notes_compact,
        unpack_notes_compact,
    )
    from tools.audio_stem_separator import (
        load_features_npz,
        npz_to_engine_features,
    )
    from tools.pc_chart_engine import generate_pc_chart
    from tools.mobile_m8_engine import generate_mobile_m8_chart
    from tools.handcrafted_sc_charts import (
        HANDCRAFTED_SC_BLUEPRINTS,
        build_handcrafted_djmax_sc,
        build_soflan_scroll_changes,
    )

EXCLUDED_KEYWORDS_RE = re.compile(r"半场|清唱|半首|绿四句|片段|ED|重唱|以进错|进错|合唱", re.I)
MIN_AUDIO_BYTES = 3_000_000
MAX_AUDIO_BYTES = 8_500_000
V03_FEATURED_IDS = {437, 460, 459, 463, 358, 216, 467, 458, 468, 471, 317, 208}
KNOWN_BPM_HINTS = {437: 130.0, 460: 123.0, 463: 107.1, 358: 95.7, 216: 115.0}
PACK_COUNT = 16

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


def compute_song_music_end_ms(features: dict, hop_ms: float, duration_ms: int) -> tuple[float, int | None]:
    """统一用 500ms 滑动均值 RMS > 0.06 计算有效音乐结尾；若尾部真实静音 > 6s 返回 effectiveEndMs。"""
    raw_rms = features.get("np_rms")
    if raw_rms is None:
        raw_rms = features.get("rms") or [0.0]
    arr = np.asarray(raw_rms, dtype=np.float32)
    win = max(1, int(round(500.0 / max(1.0, float(hop_ms)))))
    if arr.size >= win:
        kernel = np.ones(win, dtype=np.float32) / float(win)
        smooth = np.convolve(arr, kernel, mode="same")
    else:
        smooth = arr
    idx60 = np.where(smooth > 0.06)[0]
    if idx60.size:
        last_music_ms = float(idx60[-1] * float(hop_ms))
    else:
        nz = np.where(arr > 0.04)[0]
        last_music_ms = float(nz[-1] * float(hop_ms)) if nz.size else float(max(800, duration_ms - 600))
    last_music_ms = min(float(duration_ms), max(1000.0, last_music_ms))
    effective_end_ms = None
    if float(duration_ms) - last_music_ms > 6000.0:
        effective_end_ms = int(round(min(float(duration_ms), last_music_ms + 2000.0)))
    return last_music_ms, effective_end_ms


def validate_chart(
    chart: dict,
    *,
    music_end_ms: float | None = None,
    rms: object = None,
    hop_ms: float = 0.0,
) -> dict:
    mode = chart["mode"]
    is_m8 = mode == "M8"
    main_lanes = set(range(8 if is_m8 else (4 if mode == "4B" else 6)))
    side_lanes = set() if is_m8 else {"L", "R"}
    valid_lanes = main_lanes | side_lanes
    duration = int(chart["durationMs"])
    taps = holds = sides = side_holds = catches = criticals = 0
    overlaps = 0

    raw_notes = chart.get("notes")
    if raw_notes is None and chart.get("notesCompact") is not None:
        raw_notes = unpack_notes_compact(chart["notesCompact"])
    notes = list(raw_notes or [])

    by_lane: dict = {ln: [] for ln in valid_lanes}
    for n in notes:
        ntype = n.get("type", "tap")
        if ntype not in VALID_NOTE_TYPES:
            raise ValueError(f"非法音符类型: {ntype}")
        lane = n["lane"]
        if lane not in valid_lanes:
            raise ValueError(f"非法轨道 {lane} (mode={mode})")
        if ntype in ("side", "side_hold") and lane not in side_lanes:
            raise ValueError(f"{ntype} 只能位于侧轨 L/R (mode={mode}): {n}")
        if ntype in ("tap", "hold", "catch") and lane not in main_lanes:
            raise ValueError(f"{ntype} 只能位于主轨: {n}")
        span = int(n.get("span") or 1)
        if is_m8:
            if span < 1 or span > 3 or int(lane) + span > 8:
                raise ValueError(f"M8 span 越界: lane={lane} span={span}")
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
        if is_m8:
            for sub_ln in range(int(lane), int(lane) + span):
                by_lane[sub_ln].append((t, end_t, ntype))
        else:
            by_lane[lane].append((t, end_t, ntype))

    for lane, items in by_lane.items():
        items.sort(key=lambda x: (x[0], x[1]))
        prev_end = -99999
        for t, end_t, _ in items:
            if t < prev_end + 30:
                overlaps += 1
            prev_end = max(prev_end, end_t)

    if overlaps > 0:
        raise ValueError(f"检测到 {overlaps} 处同轨重叠或间距不足(<30ms)冲突 (id={chart.get('id')})")

    max_hands = 0
    if is_m8:
        max_hands = check_m8_max_hands(notes)
        diff_u = str(chart.get("difficulty") or "").upper()
        max_allowed = {"NORMAL": 2, "MIDDLE": 2, "HARD": 3, "MAXIMUM": 4, "SC": 6}.get(diff_u, 4)
        if max_hands > max_allowed:
            raise ValueError(f"M8 {diff_u} 谱面超过 {max_allowed} 指同时在线上限: maxHands={max_hands} (id={chart.get('id')})")

    total = len(notes)
    last_note_end_ms = 0
    max_internal_gap_ms = 0
    if notes:
        spans = sorted(
            (int(n["timeMs"]), max(int(n["timeMs"]), int(n.get("endMs", n["timeMs"]) or n["timeMs"])))
            for n in notes
        )
        prev_end = spans[0][1]
        last_note_end_ms = spans[0][1]
        worst_gap: tuple[int, int, int] = (0, 0, 0)
        for t0, t1 in spans[1:]:
            if t1 > last_note_end_ms:
                last_note_end_ms = t1
            gap = t0 - prev_end
            if gap > worst_gap[0]:
                worst_gap = (gap, prev_end, t0)
            if t1 > prev_end:
                prev_end = t1
        max_internal_gap_ms = worst_gap[0]

        if music_end_ms is not None:
            tail_gap_music = float(music_end_ms) - float(last_note_end_ms)
            if tail_gap_music > 8000.0:
                raise ValueError(
                    f"检测到尾段提前断谱: lastNote={last_note_end_ms}ms, musicEnd={int(round(music_end_ms))}ms, "
                    f"gap={tail_gap_music/1000:.1f}s (id={chart.get('id')})"
                )
        if max_internal_gap_ms > 20000:
            is_real_music_gap = True
            if rms is not None and hop_ms > 0:
                arr = np.asarray(rms, dtype=np.float32)
                i0 = max(0, int((worst_gap[1] + 500) / hop_ms))
                i1 = min(arr.size, int((worst_gap[2] - 500) / hop_ms))
                if i1 > i0 and float(np.max(arr[i0:i1])) < 0.055:
                    is_real_music_gap = False
            if is_real_music_gap:
                raise ValueError(
                    f"检测到中段异常空白断档: {worst_gap[1]}ms -> {worst_gap[2]}ms ({max_internal_gap_ms/1000:.1f}s) "
                    f"(id={chart.get('id')})"
                )

    ref_end_ms = float(music_end_ms) if music_end_ms is not None else float(duration)
    return {
        "totalNotes": total,
        "taps": taps,
        "holds": holds,
        "sides": sides,
        "sideHolds": side_holds,
        "catches": catches,
        "criticals": criticals,
        "overlaps": overlaps,
        "maxHands": max_hands,
        "lastNoteEndMs": last_note_end_ms,
        "tailGapMs": int(round(max(0.0, ref_end_ms - last_note_end_ms))),
        "maxInternalGapMs": max_internal_gap_ms,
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


def _write_json_lf(path: Path, payload: dict, compact: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    text = (
        json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
        if compact
        else json.dumps(payload, ensure_ascii=False, indent=2) + "\n"
    )
    with path.open("w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _link_or_copy(src: Path, dst: Path) -> str:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if dst.is_file() and dst.stat().st_size == src.stat().st_size:
        return "exists"
    if dst.is_file():
        dst.unlink()
    try:
        os.link(str(src), str(dst))
        return "hardlink"
    except OSError:
        shutil.copy2(str(src), str(dst))
        return "copy"


def _build_snapshot_entry(root: Path, item: dict, audios: dict, baseline_files: dict) -> dict | None:
    mapped = audios.get(item["song_name"]) or audios.get(item.get("row_key", ""))
    if not mapped:
        return None
    meta_text = f"{item.get('status_labels') or ''} {item.get('remark') or ''}"
    if EXCLUDED_KEYWORDS_RE.search(meta_text):
        return None
    rel = str(mapped).split("?", 1)[0].replace("\\", "/")
    info = baseline_files.get(rel) or {}
    audio_file = root / rel
    if not audio_file.is_file():
        return None
    bsize = int(info.get("bytes") or audio_file.stat().st_size)
    if bsize < MIN_AUDIO_BYTES or bsize > MAX_AUDIO_BYTES:
        return None
    sha = str(info.get("sha256") or _sha256_file(audio_file))
    return {
        "song_id": int(item["song_id"]),
        "row_key": str(item.get("row_key") or item["song_name"]),
        "song_name": str(item["song_name"]),
        "display_song_name": str(item.get("display_song_name") or item["song_name"]),
        "artist": str(item.get("artist") or ""),
        "language": str(item.get("language") or ""),
        "type": str(item.get("type") or ""),
        "sing_count": int(item.get("sing_count") or 0),
        "last_sing_at": str(item.get("last_sing_at") or ""),
        "audioUrl": str(mapped).replace("\\", "/"),
        "audioBytes": bsize,
        "audioSha256": sha,
        "pinnedAudioUrl": None,
        "_audioFile": audio_file,
    }


def freeze_snapshot(root: Path) -> dict:
    """冻结全部完整合规曲目（放开 sing_count === 1）至 song-snapshot.json + audio-vault 硬链接。"""
    catalog = json.loads((root / "data/xiaosonglu/song_catalog.json").read_text(encoding="utf-8"))
    audio_index = json.loads((root / "data/xiaosonglu/audio_index.json").read_text(encoding="utf-8"))
    baseline = json.loads((root / "data/xiaosonglu/audio_asset_baseline.json").read_text(encoding="utf-8"))
    audios = audio_index.get("audios") or {}
    bfiles = baseline.get("files") or {}

    vault_dir = root / "djxsl" / "audio-vault"
    vault_dir.mkdir(parents=True, exist_ok=True)

    songs = []
    link_stats = {"hardlink": 0, "copy": 0, "exists": 0}
    for item in catalog["songs"]:
        entry = _build_snapshot_entry(root, item, audios, bfiles)
        if not entry:
            continue
        src_file = entry.pop("_audioFile")
        sha12 = entry["audioSha256"][:12]
        vault_file = vault_dir / f"song_{entry['song_id']}_{sha12}.m4a"
        mode_used = _link_or_copy(src_file, vault_file)
        link_stats[mode_used] += 1
        songs.append(entry)

    songs.sort(key=lambda s: (str(s.get("last_sing_at") or ""), int(s["song_id"])), reverse=True)
    snap_path = root / "djxsl" / "data" / "song-snapshot.json"
    payload = {
        "snapshotVersion": 1,
        "frozenAt": datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z",
        "count": len(songs),
        "singleCount": sum(1 for s in songs if s["sing_count"] == 1),
        "multiCount": sum(1 for s in songs if s["sing_count"] >= 2),
        "songs": songs,
    }
    _write_json_lf(snap_path, payload, compact=False)
    return {
        "ok": True,
        "out": str(snap_path),
        "count": len(songs),
        "singleCount": payload["singleCount"],
        "multiCount": payload["multiCount"],
        "vaultLinks": link_stats,
    }


def sync_pinned_audio(root: Path) -> dict:
    """比对主站当前音频 SHA-256 与快照，仅在发生覆盖时从 vault 复制原版至 pinned/。"""
    snap_path = root / "djxsl" / "data" / "song-snapshot.json"
    snap = json.loads(snap_path.read_text(encoding="utf-8"))
    vault_dir = root / "djxsl" / "audio-vault"
    pinned_dir = root / "djxsl" / "audio" / "pinned"
    pinned_now = []
    missing_vault = []
    for song in snap["songs"]:
        rel = str(song["audioUrl"]).split("?", 1)[0].replace("\\", "/")
        cur_file = root / rel
        expected_sha = str(song["audioSha256"])
        cur_sha = _sha256_file(cur_file) if cur_file.is_file() else ""
        if cur_sha == expected_sha:
            continue
        sha12 = expected_sha[:12]
        vault_file = vault_dir / f"song_{song['song_id']}_{sha12}.m4a"
        if not vault_file.is_file():
            missing_vault.append(song["song_id"])
            continue
        pinned_dir.mkdir(parents=True, exist_ok=True)
        dst = pinned_dir / vault_file.name
        if not dst.is_file():
            shutil.copy2(str(vault_file), str(dst))
        song["pinnedAudioUrl"] = f"audio/pinned/{vault_file.name}"
        pinned_now.append(song["song_id"])
    if pinned_now:
        _write_json_lf(snap_path, snap, compact=False)
    return {"ok": True, "pinnedCount": len(pinned_now), "pinnedSongs": pinned_now, "missingVault": missing_vault}


def _chart_to_meta(chart: dict, *, pack: str | None = None, path: str | None = None) -> dict:
    stats = validate_chart(chart)
    dur_sec = max(1.0, float(chart["durationMs"]) / 1000.0)
    level = int(chart.get("level") or 6)
    constant = float(chart.get("constant") if chart.get("constant") is not None else level)
    mode = str(chart.get("mode") or "4B")
    platform = "mobile" if mode == "M8" or chart.get("platform") == "mobile" else "pc"
    meta: dict = {
        "id": str(chart["id"]),
        "platform": platform,
        "songId": int(chart.get("songId") or 0),
        "songName": str(chart.get("songName") or ""),
        "displaySongName": str(chart.get("displaySongName") or chart.get("songName") or ""),
        "rowKey": str(chart.get("rowKey") or ""),
        "artist": str(chart.get("artist") or ""),
        "language": str(chart.get("language") or ""),
        "type": str(chart.get("type") or ""),
        "singCount": int(chart.get("singCount") or 1),
        "mode": mode,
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
    }
    if pack:
        meta["pack"] = pack
    if path:
        meta["path"] = path
    if isinstance(chart.get("scrollChanges"), list) and len(chart["scrollChanges"]) > 0:
        meta["svCount"] = len(chart["scrollChanges"])
    return meta


def _v04_specs_for_song(song: dict) -> tuple[list[tuple], list[tuple]]:
    sid = int(song["song_id"])
    sing_count = int(song.get("sing_count") or 1)
    include_max = sing_count >= 2 or sid in V03_FEATURED_IDS
    pc_eng_rot = ("stft-hpss", "lyrics-melody", "pattern-grammar")
    e_nm = pc_eng_rot[sid % 3]
    e_hd = pc_eng_rot[(sid + 1) % 3]
    e_mx = pc_eng_rot[(sid + 2) % 3]

    # 等级按 singCount / songId 微调分布在合理区间
    nm_lv = 4 + (sid % 3)       # 4..6
    hd_lv = 7 + (sid % 4)       # 7..10
    mx_lv = 11 + (sid % 2)      # 11..12
    # 手机端使用独立哈希等级避免按 songId % 16 分包撞值，pc_specs 保持不变
    h = sid * 7 + sing_count * 3
    m_nm_lv = 5 + (h % 4)          # Lv.5..8
    m_hd_lv = 9 + ((h >> 2) % 3)   # Lv.9..11
    m_mx_lv = 12 + ((h >> 3) % 3)  # Lv.12..14

    pc_specs = [
        (f"gen-{sid}-4b-normal", "4B", "NORMAL", nm_lv, e_nm),
        (f"gen-{sid}-4b-hard", "4B", "HARD", hd_lv, e_hd),
    ]
    mob_specs = [
        (f"mob-gen-{sid}-m8-normal", "M8", "NORMAL", m_nm_lv, "deemo-cytus-m8"),
        (f"mob-gen-{sid}-m8-hard", "M8", "HARD", m_hd_lv, "deemo-cytus-m8"),
    ]
    if include_max:
        pc_specs.append((f"gen-{sid}-6b-maximum", "6B", "MAXIMUM", mx_lv, e_mx))
        mob_specs.append((f"mob-gen-{sid}-m8-maximum", "M8", "MAXIMUM", m_mx_lv, "deemo-cytus-m8"))
    return pc_specs, mob_specs


def _process_one_song_v04(args_tuple: tuple) -> dict:
    if len(args_tuple) == 4:
        root_str, ffmpeg_str, song, mobile_only = args_tuple
    else:
        root_str, ffmpeg_str, song = args_tuple
        mobile_only = False
    root = Path(root_str)
    ffmpeg = Path(ffmpeg_str)
    sid = int(song["song_id"])
    rel = str(song.get("pinnedAudioUrl") or song["audioUrl"]).split("?", 1)[0].replace("\\", "/")
    audio_file = (root / "djxsl" / rel) if rel.startswith("audio/pinned/") else (root / rel)
    if not audio_file.is_file():
        audio_file = root / str(song["audioUrl"]).split("?", 1)[0].replace("\\", "/")

    with tempfile.TemporaryDirectory(prefix=f"djxsl_v4_{sid}_") as tmp_dir:
        wav_path = Path(tmp_dir) / "audio.wav"
        decode_to_mono_wav(ffmpeg, audio_file, wav_path)
        features, hop_ms, duration_ms = analyze_wav_stft(wav_path)

    bpm_hint = KNOWN_BPM_HINTS.get(sid)
    bpm, offset_ms = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
    sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
    phrases = load_lyric_phrases(root, sid)

    pc_specs, mob_specs = _v04_specs_for_song(song)
    pc_charts: dict = {}
    mob_charts: dict = {}

    if not mobile_only:
        for cid, mode, diff, level, engine in pc_specs:
            notes, constant, comment = generate_chart_v2(
                features, hop_ms, bpm, offset_ms, duration_ms,
                mode, diff, level, sections, phrases, engine, song["display_song_name"],
            )
            chart_full = {
                "schemaVersion": 3,
                "id": cid,
                "platform": "pc",
                "songId": sid,
                "songName": song["song_name"],
                "displaySongName": song["display_song_name"],
                "rowKey": song["row_key"],
                "artist": song["artist"],
                "language": song["language"],
                "type": song["type"],
                "singCount": int(song["sing_count"]),
                "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
                "audioSha256": song["audioSha256"],
                "mode": mode,
                "difficulty": diff,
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
            validate_chart(chart_full)
            compact = dict(chart_full)
            compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
            pc_charts[cid] = compact

    for cid, mode, diff, level, engine in mob_specs:
        notes, constant, comment = generate_m8_chart(
            features, hop_ms, bpm, offset_ms, duration_ms,
            diff, level, sections, phrases, song["display_song_name"],
        )
        chart_full = {
            "schemaVersion": 3,
            "id": cid,
            "platform": "mobile",
            "songId": sid,
            "songName": song["song_name"],
            "displaySongName": song["display_song_name"],
            "rowKey": song["row_key"],
            "artist": song["artist"],
            "language": song["language"],
            "type": song["type"],
            "singCount": int(song["sing_count"]),
            "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
            "audioSha256": song["audioSha256"],
            "mode": mode,
            "difficulty": diff,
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
        validate_chart(chart_full)
        compact = dict(chart_full)
        compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
        mob_charts[cid] = compact

    return {"songId": sid, "pc": pc_charts, "mobile": mob_charts}


def rebuild_index(root: Path) -> dict:
    """v3 索引构建：合并分片包与所有独立 sc-*.json / mob-sc-*.json。"""
    charts_dir = root / "djxsl" / "charts"
    packs_dir = charts_dir / "packs"
    snap_path = root / "djxsl" / "data" / "song-snapshot.json"
    snap_frozen_at = ""
    snap_by_id: dict = {}
    if snap_path.is_file():
        snap = json.loads(snap_path.read_text(encoding="utf-8"))
        snap_frozen_at = str(snap.get("frozenAt") or "")
        for s in snap.get("songs") or []:
            snap_by_id[int(s["song_id"])] = s

    catalog_by_id: dict = {}
    cat_path = root / "data/xiaosonglu/song_catalog.json"
    if cat_path.is_file():
        for s in json.loads(cat_path.read_text(encoding="utf-8")).get("songs") or []:
            catalog_by_id[int(s["song_id"])] = s

    pc_entries: list[dict] = []
    mob_entries: list[dict] = []
    seen_ids: set[str] = set()

    def register(meta: dict) -> None:
        if meta["id"] in seen_ids:
            return
        seen_ids.add(meta["id"])
        if meta["platform"] == "mobile":
            mob_entries.append(meta)
        else:
            pc_entries.append(meta)

    # 1) 分片包
    if packs_dir.is_dir():
        for pf in sorted(packs_dir.glob("*.json")):
            pack = json.loads(pf.read_text(encoding="utf-8"))
            pack_rel = f"charts/packs/{pf.name}"
            for _, ch in sorted((pack.get("charts") or {}).items()):
                meta = _chart_to_meta(ch, pack=pack_rel)
                register(meta)

    # 2) 独立手写 SC（PC: sc-*.json / Mobile: mob-sc-*.json）
    for sf in sorted(charts_dir.glob("*.json")):
        if sf.name in ("index.json", "index-pc.json", "index-mobile.json"):
            continue
        if sf.name.startswith("gen-"):
            continue
        ch = json.loads(sf.read_text(encoding="utf-8"))
        sid = int(ch.get("songId") or 0)
        if not ch.get("rowKey"):
            ref = snap_by_id.get(sid) or catalog_by_id.get(sid) or {}
            ch["rowKey"] = str(ref.get("row_key") or "")
        if not ch.get("singCount"):
            ref = snap_by_id.get(sid) or catalog_by_id.get(sid) or {}
            ch["singCount"] = int(ref.get("sing_count") or 1)
        meta = _chart_to_meta(ch, path=f"charts/{sf.name}")
        register(meta)

    diff_order = {"NORMAL": 0, "MIDDLE": 1, "HARD": 2, "MAXIMUM": 3, "SC": 4}
    sort_key = lambda e: (e["songId"], e["mode"], diff_order.get(e["difficulty"], 9), e["level"], e["id"])
    pc_entries.sort(key=sort_key)
    mob_entries.sort(key=sort_key)

    now_iso = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None, microsecond=0).isoformat() + "Z"
    _write_json_lf(
        charts_dir / "index-pc.json",
        {"schemaVersion": 3, "platform": "pc", "generatedAt": now_iso, "snapshotFrozenAt": snap_frozen_at, "charts": pc_entries},
        compact=True,
    )
    _write_json_lf(
        charts_dir / "index-mobile.json",
        {"schemaVersion": 3, "platform": "mobile", "generatedAt": now_iso, "snapshotFrozenAt": snap_frozen_at, "charts": mob_entries},
        compact=True,
    )

    songs_map: dict = {}
    for meta in pc_entries + mob_entries:
        sid = str(meta["songId"])
        rec = songs_map.get(sid)
        if not rec:
            ref = snap_by_id.get(meta["songId"]) or catalog_by_id.get(meta["songId"]) or {}
            rec = {
                "songId": meta["songId"],
                "rowKey": meta["rowKey"] or str(ref.get("row_key") or ""),
                "singCount": int(ref.get("sing_count") or meta.get("singCount") or 1),
                "pcModes": [],
                "pcCount": 0,
                "mobileModes": [],
                "mobileCount": 0,
            }
            songs_map[sid] = rec
        if meta["platform"] == "mobile":
            rec["mobileCount"] += 1
            if meta["mode"] not in rec["mobileModes"]:
                rec["mobileModes"].append(meta["mode"])
        else:
            rec["pcCount"] += 1
            if meta["mode"] not in rec["pcModes"]:
                rec["pcModes"].append(meta["mode"])
    for rec in songs_map.values():
        rec["pcModes"].sort()
        rec["mobileModes"].sort()

    overview = {
        "schemaVersion": 3,
        "generatedAt": now_iso,
        "snapshotFrozenAt": snap_frozen_at,
        "totalSongs": len(songs_map),
        "pcChartCount": len(pc_entries),
        "mobileChartCount": len(mob_entries),
        "songs": songs_map,
    }
    _write_json_lf(charts_dir / "index.json", overview, compact=True)
    return {
        "ok": True,
        "totalSongs": len(songs_map),
        "pcChartCount": len(pc_entries),
        "mobileChartCount": len(mob_entries),
    }


# v0.5 精选 SC 谱面清单（14 张 PC SC Lv.14-18 + 8 张 Mobile M8 SC Lv.15-18 = 22 张）
# (filename, chart_id, song_id, mode, target_level, sc_tier, bpm_override, offset_override)
SC_V05_SPECS = [
    # --- PC 4B SC (Lv.14-18) ---
    ("sc-67-hudie-4b.json", "sc-67-hudie-4b", 67, "4B", 14, "mid", 167.98, 273.0),
    ("sc-460-seiza-ni-naretara-4b.json", "sc-460-seiza-ni-naretara-4b", 460, "4B", 14, "mid", 123.0, 32.8),
    ("sc-258-chouma-4b.json", "sc-258-chouma-4b", 258, "4B", 15, "mid", 199.73, 3.0),
    ("sc-6-propose-4b.json", "sc-6-propose-4b", 6, "4B", 15, "mid", 126.0, 219.0),
    ("sc-1-shoujo-rei-4b.json", "sc-1-shoujo-rei-4b", 1, "4B", 16, "high", 149.96, 343.0),
    ("sc-76-first-rabbit-4b.json", "sc-76-first-rabbit-4b", 76, "4B", 16, "high", None, None),
    ("sc-437-yoru-ni-kakeru-4b.json", "sc-437-yoru-ni-kakeru-4b", 437, "4B", 17, "high", 130.0, 311.3),
    ("sc-458-sekaiichi-kawaii-4b.json", "sc-458-sekaiichi-kawaii-4b", 458, "4B", 18, "boss", 175.0, None),
    # --- PC 6B SC (Lv.15-18) ---
    ("sc-216-aishite-6b.json", "sc-216-aishite-6b", 216, "6B", 15, "mid", 115.0, 93.0),
    ("sc-3-renjian-ying-you-xue-6b.json", "sc-3-renjian-ying-you-xue-6b", 3, "6B", 16, "high", 162.0, 227.0),
    ("sc-17-virtual-to-live-6b.json", "sc-17-virtual-to-live-6b", 17, "6B", 17, "high", None, None),
    ("sc-228-tsukiakari-6b.json", "sc-228-tsukiakari-6b", 228, "6B", 17, "high", None, None),
    ("sc-437-yoru-ni-kakeru-6b.json", "sc-437-yoru-ni-kakeru-6b", 437, "6B", 18, "boss", 130.0, 311.3),
    ("sc-63-shimo-gezhe-6b.json", "sc-63-shimo-gezhe-6b", 63, "6B", 18, "boss", 188.0, 238.0),
    # --- Mobile M8 SC (Lv.15-18, maxHands<=2, vibro==0) ---
    ("mob-sc-67-hudie-m8.json", "mob-sc-67-hudie-m8", 67, "M8", 15, "mid", 167.98, 273.0),
    ("mob-sc-258-chouma-m8.json", "mob-sc-258-chouma-m8", 258, "M8", 15, "mid", 199.73, 3.0),
    ("mob-sc-6-propose-m8.json", "mob-sc-6-propose-m8", 6, "M8", 16, "high", 126.0, 219.0),
    ("mob-sc-1-shoujo-rei-m8.json", "mob-sc-1-shoujo-rei-m8", 1, "M8", 16, "high", 149.96, 343.0),
    ("mob-sc-3-renjian-ying-you-xue-m8.json", "mob-sc-3-renjian-ying-you-xue-m8", 3, "M8", 17, "high", 162.0, 227.0),
    ("mob-sc-458-sekaiichi-kawaii-m8.json", "mob-sc-458-sekaiichi-kawaii-m8", 458, "M8", 17, "high", 175.0, None),
    ("mob-sc-63-shimo-gezhe-m8.json", "mob-sc-63-shimo-gezhe-m8", 63, "M8", 18, "boss", 188.0, 238.0),
    ("mob-sc-17-virtual-to-live-m8.json", "mob-sc-17-virtual-to-live-m8", 17, "M8", 18, "boss", None, None),
    # --- 新增 10 首高 BPM 快歌：10 张手写 4B SC + 2 张手写 6B SC + 8 张 M8 SC（零重复）---
    ("sc-83-idol-4b.json", "sc-83-idol-4b", 83, "4B", 18, "boss", None, None),
    ("sc-401-wanshenji-4b.json", "sc-401-wanshenji-4b", 401, "4B", 18, "boss", None, None),
    ("sc-355-emotion-4b.json", "sc-355-emotion-4b", 355, "4B", 18, "boss", None, None),
    ("sc-82-starlight-prologue-4b.json", "sc-82-starlight-prologue-4b", 82, "4B", 17, "high", None, None),
    ("sc-278-mystic-light-quest-4b.json", "sc-278-mystic-light-quest-4b", 278, "4B", 17, "high", None, None),
    ("sc-144-juetijueming-4b.json", "sc-144-juetijueming-4b", 144, "4B", 17, "high", None, None),
    ("sc-413-jiujiubashiyi-4b.json", "sc-413-jiujiubashiyi-4b", 413, "4B", 17, "high", None, None),
    ("sc-439-ballerina-4b.json", "sc-439-ballerina-4b", 439, "4B", 16, "mid", None, None),
    ("sc-367-clear-4b.json", "sc-367-clear-4b", 367, "4B", 16, "mid", None, None),
    ("sc-417-lime-letter-4b.json", "sc-417-lime-letter-4b", 417, "4B", 16, "mid", None, None),
    ("sc-83-idol-6b.json", "sc-83-idol-6b", 83, "6B", 18, "boss", None, None),
    ("sc-401-wanshenji-6b.json", "sc-401-wanshenji-6b", 401, "6B", 18, "boss", None, None),
    ("mob-sc-83-idol-m8.json", "mob-sc-83-idol-m8", 83, "M8", 18, "boss", None, None),
    ("mob-sc-401-wanshenji-m8.json", "mob-sc-401-wanshenji-m8", 401, "M8", 18, "boss", None, None),
    ("mob-sc-355-emotion-m8.json", "mob-sc-355-emotion-m8", 355, "M8", 18, "boss", None, None),
    ("mob-sc-82-starlight-prologue-m8.json", "mob-sc-82-starlight-prologue-m8", 82, "M8", 17, "high", None, None),
    ("mob-sc-278-mystic-light-quest-m8.json", "mob-sc-278-mystic-light-quest-m8", 278, "M8", 17, "high", None, None),
    ("mob-sc-144-juetijueming-m8.json", "mob-sc-144-juetijueming-m8", 144, "M8", 17, "high", None, None),
    ("mob-sc-413-jiujiubashiyi-m8.json", "mob-sc-413-jiujiubashiyi-m8", 413, "M8", 16, "mid", None, None),
    ("mob-sc-439-ballerina-m8.json", "mob-sc-439-ballerina-m8", 439, "M8", 16, "mid", None, None),
]


def _load_song_features_cached(root: Path, song: dict) -> tuple[dict, float, int]:
    """优先从 djxsl/cache/stems-features/song-<id>.npz 读取 4 轨特征（htdemucs 优先于 stereo-ms-hpss）。"""
    sid = int(song["song_id"])
    npz_path = root / "djxsl" / "cache" / "stems-features" / f"song-{sid}.npz"
    if not npz_path.is_file():
        raise FileNotFoundError(f"缺少 4 轨特征缓存: {npz_path}（请先运行 tools/audio_stem_separator.py）")
    return npz_to_engine_features(load_features_npz(npz_path))


def _process_one_song_v05(args_tuple: tuple) -> dict:
    root_str, song = args_tuple
    root = Path(root_str)
    sid = int(song["song_id"])
    sing_count = int(song.get("sing_count") or 1)
    include_max = sing_count >= 2 or sid in V03_FEATURED_IDS

    features, hop_ms, duration_ms = _load_song_features_cached(root, song)
    bpm_hint = KNOWN_BPM_HINTS.get(sid)
    bpm, offset_ms = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
    sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
    phrases = load_lyric_phrases(root, sid)
    backend = str(features.get("backend") or "stereo-ms-hpss")

    pc_jobs = [
        (f"gen-{sid}-4b-normal", "4B", "NORMAL"),
        (f"gen-{sid}-4b-hard", "4B", "HARD"),
    ]
    mob_jobs = [
        (f"mob-gen-{sid}-m8-normal", "M8", "NORMAL"),
        (f"mob-gen-{sid}-m8-hard", "M8", "HARD"),
    ]
    if include_max:
        pc_jobs.append((f"gen-{sid}-4b-maximum", "4B", "MAXIMUM"))
        pc_jobs.append((f"gen-{sid}-6b-maximum", "6B", "MAXIMUM"))
        mob_jobs.append((f"mob-gen-{sid}-m8-maximum", "M8", "MAXIMUM"))

    def pack_chart(cid: str, plat: str, mode: str, diff: str, level: int, constant: float, comment: str, notes: list, gen_name: str) -> dict:
        full = {
            "schemaVersion": 3,
            "id": cid,
            "platform": plat,
            "songId": sid,
            "songName": song["song_name"],
            "displaySongName": song["display_song_name"],
            "rowKey": song["row_key"],
            "artist": song["artist"],
            "language": song["language"],
            "type": song["type"],
            "singCount": sing_count,
            "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
            "audioSha256": song["audioSha256"],
            "mode": mode,
            "difficulty": diff,
            "level": int(level),
            "constant": float(constant),
            "bpm": bpm,
            "offsetMs": offset_ms,
            "durationMs": duration_ms,
            "generator": gen_name,
            "handcrafted": False,
            "author": f"DJ.xsl v0.5 ({gen_name})",
            "chartComment": comment,
            "sections": sections,
            "notes": notes,
        }
        validate_chart(full)
        compact = dict(full)
        compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
        return compact

    pc_charts: dict = {}
    for cid, mode, diff in pc_jobs:
        notes, lv, const, comment, _ = generate_pc_chart(
            features, hop_ms, bpm, offset_ms, duration_ms,
            mode, diff, sections, phrases, song["display_song_name"],
            song_id=sid,
        )
        pc_charts[cid] = pack_chart(cid, "pc", mode, diff, lv, const, comment, notes, f"pc-v05+{backend}")

    mob_charts: dict = {}
    for cid, mode, diff in mob_jobs:
        notes, lv, const, comment, _ = generate_mobile_m8_chart(
            features, hop_ms, bpm, offset_ms, duration_ms,
            diff, sections, phrases, song["display_song_name"],
            song_id=sid,
        )
        mob_charts[cid] = pack_chart(cid, "mobile", mode, diff, lv, const, comment, notes, f"m8-v05+{backend}")

    return {"songId": sid, "pc": pc_charts, "mobile": mob_charts}


def run_sc_v05(root: Path) -> dict:
    """使用 4 轨特征缓存（htdemucs 优先）彻底重制并扩容 22 张精选 SC 谱面（PC Lv.14-18 & M8 Lv.15-18）。"""
    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    by_id = {int(s["song_id"]): s for s in snap["songs"]}
    charts_dir = root / "djxsl" / "charts"
    charts_dir.mkdir(parents=True, exist_ok=True)
    summary_rows = []

    for fname, cid, sid, mode, target_lv, sc_tier, bpm_ovr, off_ovr in SC_V05_SPECS:
        song = by_id[sid]
        features, hop_ms, duration_ms = _load_song_features_cached(root, song)
        det_bpm, det_off = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_ovr or KNOWN_BPM_HINTS.get(sid))
        bpm = float(bpm_ovr) if bpm_ovr is not None else det_bpm
        offset_ms = float(off_ovr) if off_ovr is not None else det_off
        sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
        phrases = load_lyric_phrases(root, sid)
        backend = str(features.get("backend") or "stereo-ms-hpss")
        is_m8 = mode == "M8"

        if is_m8:
            notes, lv, const, comment, stats = generate_mobile_m8_chart(
                features, hop_ms, bpm, offset_ms, duration_ms,
                "SC", sections, phrases, song["display_song_name"],
                song_id=sid, target_level=target_lv, sc_tier=sc_tier,
                seed=sid * 97 + target_lv * 13,
            )
            gen_name = f"sc-m8-v05+{backend}"
            author_name = f"DJ.xsl v0.5 SC Remaster ({backend})"
            plat = "mobile"
        elif cid in HANDCRAFTED_SC_BLUEPRINTS:
            notes, lv, const, comment, stats = build_handcrafted_djmax_sc(
                cid, features, hop_ms, bpm, offset_ms, duration_ms,
                sections, phrases, song["display_song_name"],
                seed=sid * 131 + target_lv * 19 + (7 if mode == "6B" else 0),
            )
            gen_name = f"handcrafted-djmax-sc+{backend}"
            author_name = f"DJ.xsl 手写 DJMAX SC 特制谱 ({backend})"
            plat = "pc"
        else:
            notes, lv, const, comment, stats = generate_pc_chart(
                features, hop_ms, bpm, offset_ms, duration_ms,
                mode, "SC", sections, phrases, song["display_song_name"],
                song_id=sid, target_level=target_lv, sc_tier=sc_tier,
                seed=sid * 131 + target_lv * 17 + (7 if mode == "6B" else 0),
            )
            gen_name = f"sc-pc-v05+{backend}"
            author_name = f"DJ.xsl v0.5 SC Remaster ({backend})"
            plat = "pc"

        scroll_changes = build_soflan_scroll_changes(sid, sections, bpm, offset_ms, duration_ms)
        if scroll_changes:
            sv_desc = " / ".join(f"{e['timeMs']//1000}s:{e['speedMult']:.2f}x" for e in scroll_changes)
            comment = f"{comment} · 含 DJMAX 变速(SOFLAN): {sv_desc}"

        chart = {
            "schemaVersion": 3,
            "id": cid,
            "platform": plat,
            "songId": sid,
            "songName": song["song_name"],
            "displaySongName": song["display_song_name"],
            "rowKey": song["row_key"],
            "artist": song["artist"],
            "language": song["language"],
            "type": song["type"],
            "singCount": int(song.get("sing_count") or 1),
            "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
            "audioSha256": song.get("audioSha256") or "",
            "mode": mode,
            "difficulty": "SC",
            "level": int(lv),
            "constant": float(const),
            "bpm": bpm,
            "offsetMs": offset_ms,
            "durationMs": duration_ms,
            "handcrafted": True,
            "generator": gen_name,
            "author": author_name,
            "chartComment": comment,
            "sections": sections,
            "notes": notes,
        }
        if scroll_changes:
            chart["scrollChanges"] = scroll_changes
        validate_chart(chart)
        _write_json_lf(charts_dir / fname, chart, compact=False)
        summary_rows.append({
            "id": cid,
            "mode": mode,
            "level": lv,
            "const": const,
            "backend": backend,
            "bpm": bpm,
            "avgNps": stats["avgNps"],
            "peak1s": stats["peak1s"],
            "total": stats["total"],
            "extra": {k: v for k, v in stats.items() if k not in ("avgNps", "peak1s", "total")},
        })
        print(
            f"[SC-v05] {cid:38s} {mode:2s} Lv.{lv}({const:.1f}) [{backend:14s}] "
            f"avg={stats['avgNps']:5.2f} pk1s={stats['peak1s']:2d} N={stats['total']:4d}",
            flush=True,
        )
    return {"ok": True, "scCount": len(summary_rows), "charts": summary_rows}


def _fill_one_song_v06(args_tuple: tuple) -> dict:
    root_str, song, need_pc_jobs, need_mob_jobs = args_tuple
    root = Path(root_str)
    sid = int(song["song_id"])
    sing_count = int(song.get("sing_count") or 1)
    features, hop_ms, duration_ms = _load_song_features_cached(root, song)
    bpm_hint = KNOWN_BPM_HINTS.get(sid)
    bpm, offset_ms = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
    sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
    phrases = load_lyric_phrases(root, sid)
    backend = str(features.get("backend") or "stereo-ms-hpss")

    def pack_chart(cid: str, plat: str, mode: str, diff: str, level: int, constant: float, comment: str, notes: list, gen_name: str, scroll_changes: list) -> dict:
        full = {
            "schemaVersion": 3,
            "id": cid,
            "platform": plat,
            "songId": sid,
            "songName": song["song_name"],
            "displaySongName": song["display_song_name"],
            "rowKey": song["row_key"],
            "artist": song["artist"],
            "language": song["language"],
            "type": song["type"],
            "singCount": sing_count,
            "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
            "audioSha256": song["audioSha256"],
            "mode": mode,
            "difficulty": diff,
            "level": int(level),
            "constant": float(constant),
            "bpm": bpm,
            "offsetMs": offset_ms,
            "durationMs": duration_ms,
            "generator": gen_name,
            "handcrafted": False,
            "author": f"DJ.xsl v0.6 ({gen_name})",
            "chartComment": comment,
            "sections": sections,
            "notes": notes,
        }
        if scroll_changes:
            full["scrollChanges"] = scroll_changes
        validate_chart(full)
        compact = dict(full)
        compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
        return compact

    pc_charts: dict = {}
    for cid, mode, diff in need_pc_jobs:
        notes, lv, const, comment, st = generate_pc_chart(
            features, hop_ms, bpm, offset_ms, duration_ms,
            mode, diff, sections, phrases, song["display_song_name"],
            song_id=sid,
            target_level=(15 if diff == "SC" and mode == "4B" else (16 if diff == "SC" else None)),
            sc_tier=("mid" if diff == "SC" else None),
        )
        sv = list(st.get("scrollChanges") or [])
        pc_charts[cid] = pack_chart(cid, "pc", mode, diff, lv, const, comment, notes, f"pc-v06+{backend}", sv)

    mob_charts: dict = {}
    for cid, mode, diff in need_mob_jobs:
        notes, lv, const, comment, st = generate_mobile_m8_chart(
            features, hop_ms, bpm, offset_ms, duration_ms,
            diff, sections, phrases, song["display_song_name"],
            song_id=sid,
            target_level=(15 if diff == "SC" else None),
            sc_tier=("mid" if diff == "SC" else None),
        )
        sv = list(st.get("scrollChanges") or [])
        mob_charts[cid] = pack_chart(cid, "mobile", mode, diff, lv, const, comment, notes, f"m8-v06+{backend}", sv)

    return {"songId": sid, "pc": pc_charts, "mobile": mob_charts}


def _upgrade_mob_song_v07(args_tuple: tuple) -> dict:
    root_str, song, jobs = args_tuple
    root = Path(root_str)
    sid = int(song["song_id"])
    sing_count = int(song.get("sing_count") or 1)
    features, hop_ms, duration_ms = _load_song_features_cached(root, song)
    bpm_hint = KNOWN_BPM_HINTS.get(sid)
    bpm, offset_ms = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
    sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
    phrases = load_lyric_phrases(root, sid)
    backend = str(features.get("backend") or "stereo-ms-hpss")

    out_pack: dict = {}
    out_sc: list = []
    for kind, cid, diff, target_lv, sc_tier, fname, bpm_ovr, off_ovr in jobs:
        u_bpm = float(bpm_ovr) if bpm_ovr is not None else bpm
        u_off = float(off_ovr) if off_ovr is not None else offset_ms
        u_sec = build_sections(features["rms"], hop_ms, u_bpm, u_off, duration_ms) if bpm_ovr is not None else sections
        notes, lv, const, comment, st = generate_mobile_m8_chart(
            features, hop_ms, u_bpm, u_off, duration_ms,
            diff, u_sec, phrases, song["display_song_name"],
            song_id=sid, target_level=target_lv, sc_tier=sc_tier,
            seed=(sid * 97 + (target_lv or 14) * 13) if diff == "SC" else None,
        )
        sv = list(st.get("scrollChanges") or [])
        if kind == "standalone":
            sv = build_soflan_scroll_changes(sid, u_sec, u_bpm, u_off, duration_ms) or sv
        full = {
            "schemaVersion": 3,
            "id": cid,
            "platform": "mobile",
            "songId": sid,
            "songName": song["song_name"],
            "displaySongName": song["display_song_name"],
            "rowKey": song["row_key"],
            "artist": song["artist"],
            "language": song["language"],
            "type": song["type"],
            "singCount": sing_count,
            "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
            "audioSha256": song.get("audioSha256") or "",
            "mode": "M8",
            "difficulty": diff,
            "level": int(lv),
            "constant": float(const),
            "bpm": u_bpm,
            "offsetMs": u_off,
            "durationMs": duration_ms,
            "generator": f"m8-v07+{backend}",
            "handcrafted": kind == "standalone",
            "author": f"DJ.xsl v0.7 M8 Multi-Finger ({backend})",
            "chartComment": comment,
            "sections": u_sec,
            "notes": notes,
        }
        if sv:
            full["scrollChanges"] = sv
        validate_chart(full)
        if kind == "standalone":
            out_sc.append((fname, full, st["avgNps"], st["peak1s"], st["maxHands"]))
        else:
            compact = dict(full)
            compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
            out_pack[cid] = (compact, diff, st["avgNps"], st["peak1s"], st["maxHands"])
    return {"songId": sid, "pack": out_pack, "sc": out_sc}


def run_upgrade_mobile_boss_v07(root: Path, workers: int | None = None) -> dict:
    """v0.7 仅升级手机端 M8 HARD(3指)/MAXIMUM(4指)/SC(全面放开)，严格不动 PC 谱面与手机 NORMAL。"""
    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    by_id = {int(s["song_id"]): s for s in snap["songs"]}
    packs_dir = root / "djxsl" / "charts" / "packs"
    charts_dir = root / "djxsl" / "charts"

    mob_packs = {i: json.loads((packs_dir / f"mob-{i:02d}.json").read_text(encoding="utf-8")) for i in range(PACK_COUNT)}
    jobs_by_song: dict[int, list] = {}

    for i in range(PACK_COUNT):
        for cid, ch in (mob_packs[i].get("charts") or {}).items():
            diff = str(ch.get("difficulty") or "").upper()
            if diff not in ("HARD", "MAXIMUM", "SC"):
                continue
            sid = int(ch.get("songId") or 0)
            if sid not in by_id:
                continue
            tlv = int(ch.get("level") or 16) if diff == "SC" else None
            sc_tier = "boss" if (tlv or 0) >= 18 else ("high" if (tlv or 0) >= 16 else "mid")
            jobs_by_song.setdefault(sid, []).append(("pack", cid, diff, tlv, sc_tier if diff == "SC" else None, None, None, None))

    for fname, cid, sid, mode, target_lv, sc_tier, bpm_ovr, off_ovr in SC_V05_SPECS:
        if mode != "M8" or sid not in by_id:
            continue
        jobs_by_song.setdefault(sid, []).append(("standalone", cid, "SC", target_lv, sc_tier, fname, bpm_ovr, off_ovr))

    tasks = [(str(root), by_id[sid], jobs) for sid, jobs in sorted(jobs_by_song.items())]
    max_workers = max(1, workers or min(8, (os.cpu_count() or 4)))
    stat_by_diff: dict[str, dict] = {
        d: {"count": 0, "nps": [], "pk": [], "maxHands": {}} for d in ("HARD", "MAXIMUM", "SC")
    }

    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
        for idx_done, res in enumerate(pool.map(_upgrade_mob_song_v07, tasks), 1):
            shard = int(res["songId"]) % PACK_COUNT
            for cid, (compact, diff, avg_n, pk, mh) in res["pack"].items():
                mob_packs[shard]["charts"][cid] = compact
                s = stat_by_diff[diff]
                s["count"] += 1
                s["nps"].append(avg_n)
                s["pk"].append(pk)
                s["maxHands"][str(mh)] = s["maxHands"].get(str(mh), 0) + 1
            for fname, full, avg_n, pk, mh in res["sc"]:
                _write_json_lf(charts_dir / fname, full, compact=False)
                s = stat_by_diff["SC"]
                s["count"] += 1
                s["nps"].append(avg_n)
                s["pk"].append(pk)
                s["maxHands"][str(mh)] = s["maxHands"].get(str(mh), 0) + 1
            if idx_done % 50 == 0 or idx_done == len(tasks):
                print(f"[upgrade-mobile-v07] {idx_done}/{len(tasks)} songs done", flush=True)

    max_pack_bytes = 0
    for i in range(PACK_COUNT):
        mp = packs_dir / f"mob-{i:02d}.json"
        _write_json_lf(mp, mob_packs[i], compact=True)
        max_pack_bytes = max(max_pack_bytes, mp.stat().st_size)

    idx_info = rebuild_index(root)
    summary = {}
    for d, s in stat_by_diff.items():
        avg_nps = sum(s["nps"]) / max(1, len(s["nps"]))
        summary[d] = {
            "count": s["count"],
            "avgNps": round(avg_nps, 2),
            "maxNps": round(max(s["nps"]) if s["nps"] else 0.0, 2),
            "avgPeak1s": round(sum(s["pk"]) / max(1, len(s["pk"])), 1),
            "maxPeak1s": max(s["pk"]) if s["pk"] else 0,
            "maxHandsDist": dict(sorted(s["maxHands"].items())),
        }
    return {"ok": True, "songs": len(tasks), "maxPackBytes": max_pack_bytes, "stats": summary, "index": idx_info}


def _rebalance_pc_song_v08(args_tuple: tuple) -> dict:
    """v0.8 纯 PC 侧键极致克制重算单曲 Worker（仅处理 MAXIMUM / SC，绝不触碰 NM/HD 与 M8）。"""
    root_str, song, jobs = args_tuple
    root = Path(root_str)
    sid = int(song["song_id"])
    sing_count = int(song.get("sing_count") or 1)
    features, hop_ms, duration_ms = _load_song_features_cached(root, song)
    bpm_hint = KNOWN_BPM_HINTS.get(sid)
    det_bpm, det_off = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
    det_sec = build_sections(features["rms"], hop_ms, det_bpm, det_off, duration_ms)
    phrases = load_lyric_phrases(root, sid)
    backend = str(features.get("backend") or "stereo-ms-hpss")

    out_pack: dict = {}
    out_sc: list = []
    for kind, cid, mode, diff, target_lv, sc_tier, fname, bpm_ovr, off_ovr, preserved_sv in jobs:
        u_bpm = float(bpm_ovr) if bpm_ovr is not None else det_bpm
        u_off = float(off_ovr) if off_ovr is not None else det_off
        u_sec = (
            build_sections(features["rms"], hop_ms, u_bpm, u_off, duration_ms)
            if (bpm_ovr is not None or off_ovr is not None)
            else det_sec
        )

        if kind == "standalone":
            if cid in HANDCRAFTED_SC_BLUEPRINTS:
                notes, lv, const, comment, st = build_handcrafted_djmax_sc(
                    cid, features, hop_ms, u_bpm, u_off, duration_ms,
                    u_sec, phrases, song["display_song_name"],
                    seed=sid * 131 + int(target_lv) * 19 + (7 if mode == "6B" else 0),
                )
                gen_name = f"handcrafted-djmax-sc-v08+{backend}"
                author_name = f"DJ.xsl 手写 DJMAX SC 特制谱 ({backend})"
            else:
                notes, lv, const, comment, st = generate_pc_chart(
                    features, hop_ms, u_bpm, u_off, duration_ms,
                    mode, "SC", u_sec, phrases, song["display_song_name"],
                    song_id=sid, target_level=target_lv, sc_tier=sc_tier,
                    seed=sid * 131 + int(target_lv) * 17 + (7 if mode == "6B" else 0),
                )
                gen_name = f"sc-pc-v08+{backend}"
                author_name = f"DJ.xsl v0.8 SC Remaster ({backend})"
            sv = preserved_sv if preserved_sv else build_soflan_scroll_changes(sid, u_sec, u_bpm, u_off, duration_ms)
            if sv:
                sv_desc = " / ".join(f"{int(e['timeMs'])//1000}s:{float(e['speedMult']):.2f}x" for e in sv)
                comment = f"{comment} · 含 DJMAX 变速(SOFLAN): {sv_desc}"
            full = {
                "schemaVersion": 3,
                "id": cid,
                "platform": "pc",
                "songId": sid,
                "songName": song["song_name"],
                "displaySongName": song["display_song_name"],
                "rowKey": song["row_key"],
                "artist": song["artist"],
                "language": song["language"],
                "type": song["type"],
                "singCount": sing_count,
                "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
                "audioSha256": song.get("audioSha256") or "",
                "mode": mode,
                "difficulty": "SC",
                "level": int(lv),
                "constant": float(const),
                "bpm": u_bpm,
                "offsetMs": u_off,
                "durationMs": duration_ms,
                "handcrafted": True,
                "generator": gen_name,
                "author": author_name,
                "chartComment": comment,
                "sections": u_sec,
                "notes": notes,
            }
            if sv:
                full["scrollChanges"] = sv
            validate_chart(full)
            sides_cnt = sum(1 for n in notes if n.get("type") in ("side", "side_hold"))
            out_sc.append((fname, full, mode, st["avgNps"], st["peak1s"], sides_cnt))
        else:
            notes, lv, const, comment, st = generate_pc_chart(
                features, hop_ms, u_bpm, u_off, duration_ms,
                mode, diff, u_sec, phrases, song["display_song_name"],
                song_id=sid, target_level=target_lv, sc_tier=sc_tier,
            )
            full = {
                "schemaVersion": 3,
                "id": cid,
                "platform": "pc",
                "songId": sid,
                "songName": song["song_name"],
                "displaySongName": song["display_song_name"],
                "rowKey": song["row_key"],
                "artist": song["artist"],
                "language": song["language"],
                "type": song["type"],
                "singCount": sing_count,
                "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
                "audioSha256": song.get("audioSha256") or "",
                "mode": mode,
                "difficulty": diff,
                "level": int(lv),
                "constant": float(const),
                "bpm": u_bpm,
                "offsetMs": u_off,
                "durationMs": duration_ms,
                "generator": f"pc-v08+{backend}",
                "handcrafted": False,
                "author": f"DJ.xsl v0.8 Restrained Side ({backend})",
                "chartComment": comment,
                "sections": u_sec,
                "notes": notes,
            }
            if preserved_sv:
                full["scrollChanges"] = preserved_sv
            validate_chart(full)
            sides_cnt = sum(1 for n in notes if n.get("type") in ("side", "side_hold"))
            compact = dict(full)
            compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
            out_pack[cid] = (compact, mode, diff, st["avgNps"], st["peak1s"], sides_cnt)

    return {"songId": sid, "pack": out_pack, "sc": out_sc}


def run_rebalance_pc_side_v08(root: Path, workers: int | None = None) -> dict:
    """v0.8 纯 PC 侧键极致克制全量重跑：
    - 仅重生成 pc-00..15.json 中 difficulty in ("MAXIMUM", "SC") 的谱面（完整保留 level/sc_tier/scrollChanges 及全部 NORMAL/HARD）；
    - 仅重生成 SC_V05_SPECS 中 mode != "M8" 的 26 张 PC 独立 SC 谱面（保留 scrollChanges）；
    - 严禁读取修改或写入任何 mob-*.json / mob-sc-*.json；
    - 完成后调用 rebuild_index(root) 重建索引。
    """
    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    by_id = {int(s["song_id"]): s for s in snap["songs"]}
    packs_dir = root / "djxsl" / "charts" / "packs"
    charts_dir = root / "djxsl" / "charts"

    pc_packs = {i: json.loads((packs_dir / f"pc-{i:02d}.json").read_text(encoding="utf-8")) for i in range(PACK_COUNT)}
    jobs_by_song: dict[int, list] = {}

    for i in range(PACK_COUNT):
        for cid, ch in (pc_packs[i].get("charts") or {}).items():
            diff = str(ch.get("difficulty") or "").upper()
            if diff not in ("MAXIMUM", "SC"):
                continue
            sid = int(ch.get("songId") or 0)
            if sid not in by_id:
                continue
            mode = str(ch.get("mode") or "4B").upper()
            tlv = int(ch.get("level") or (15 if diff == "SC" else 12))
            sc_tier = ("boss" if tlv >= 18 else ("high" if tlv >= 16 else "mid")) if diff == "SC" else None
            orig_sv = list(ch["scrollChanges"]) if isinstance(ch.get("scrollChanges"), list) and ch["scrollChanges"] else None
            orig_bpm = ch.get("bpm")
            orig_off = ch.get("offsetMs")
            jobs_by_song.setdefault(sid, []).append((
                "pack", cid, mode, diff, tlv, sc_tier, None, orig_bpm, orig_off, orig_sv
            ))

    for fname, cid, sid, mode, target_lv, sc_tier, bpm_ovr, off_ovr in SC_V05_SPECS:
        if mode == "M8" or sid not in by_id:
            continue
        sc_path = charts_dir / fname
        orig_sv = None
        if sc_path.is_file():
            old_sc = json.loads(sc_path.read_text(encoding="utf-8"))
            if isinstance(old_sc.get("scrollChanges"), list) and old_sc["scrollChanges"]:
                orig_sv = list(old_sc["scrollChanges"])
        jobs_by_song.setdefault(sid, []).append((
            "standalone", cid, mode, "SC", target_lv, sc_tier, fname, bpm_ovr, off_ovr, orig_sv
        ))

    tasks = [(str(root), by_id[sid], jobs) for sid, jobs in sorted(jobs_by_song.items())]
    max_workers = max(1, workers or min(8, (os.cpu_count() or 4)))
    stat_buckets: dict[str, dict] = {}

    def rec_stat(key: str, avg_n: float, pk: int, scnt: int) -> None:
        b = stat_buckets.setdefault(key, {"count": 0, "nps": [], "pk": [], "sides": []})
        b["count"] += 1
        b["nps"].append(avg_n)
        b["pk"].append(pk)
        b["sides"].append(scnt)

    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
        for idx_done, res in enumerate(pool.map(_rebalance_pc_song_v08, tasks), 1):
            shard = int(res["songId"]) % PACK_COUNT
            for cid, (compact, mode, diff, avg_n, pk, scnt) in res["pack"].items():
                pc_packs[shard]["charts"][cid] = compact
                rec_stat(f"{mode}_{diff}", avg_n, pk, scnt)
            for fname, full, mode, avg_n, pk, scnt in res["sc"]:
                _write_json_lf(charts_dir / fname, full, compact=False)
                rec_stat(f"{mode}_SC_standalone", avg_n, pk, scnt)
            if idx_done % 50 == 0 or idx_done == len(tasks):
                print(f"[rebalance-pc-side-v08] {idx_done}/{len(tasks)} songs done", flush=True)

    max_pack_bytes = 0
    for i in range(PACK_COUNT):
        pp = packs_dir / f"pc-{i:02d}.json"
        _write_json_lf(pp, pc_packs[i], compact=True)
        max_pack_bytes = max(max_pack_bytes, pp.stat().st_size)

    idx_info = rebuild_index(root)
    summary = {}
    for k, b in sorted(stat_buckets.items()):
        s_sorted = sorted(b["sides"])
        mid = s_sorted[len(s_sorted) // 2] if s_sorted else 0
        summary[k] = {
            "count": b["count"],
            "sideMin": min(s_sorted) if s_sorted else 0,
            "sideMedian": mid,
            "sideMax": max(s_sorted) if s_sorted else 0,
            "minNps": round(min(b["nps"]), 2) if b["nps"] else 0.0,
            "minPeak1s": min(b["pk"]) if b["pk"] else 0,
        }
    return {"ok": True, "songs": len(tasks), "maxPackBytes": max_pack_bytes, "stats": summary, "index": idx_info}


def _fix_coverage_song_v017(args_tuple: tuple) -> dict:
    """v0.17 单曲全难度原位防截断重生成（保留全部 chartId 与元信息，绝不修改 SC 谱面）。"""
    root_str, song, pc_items, mob_items = args_tuple
    root = Path(root_str)
    sid = int(song["song_id"])
    features, hop_ms, duration_ms = _load_song_features_cached(root, song)
    bpm_hint = KNOWN_BPM_HINTS.get(sid)
    bpm_calc, offset_calc = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
    sections_calc = build_sections(features["rms"], hop_ms, bpm_calc, offset_calc, duration_ms)
    phrases = load_lyric_phrases(root, sid)
    last_music_ms, effective_end_ms = compute_song_music_end_ms(features, hop_ms, duration_ms)
    diff_seed = {"NORMAL": 11, "MIDDLE": 41, "HARD": 23, "MAXIMUM": 37}
    rms_arr = features.get("np_rms") if features.get("np_rms") is not None else features.get("rms")

    pc_out: dict = {}
    mob_out: dict = {}
    tail_fixed_count = 0

    for cid, existing in pc_items:
        mode = str(existing["mode"])
        diff = str(existing["difficulty"]).upper()
        c_bpm = float(existing.get("bpm") or bpm_calc)
        c_off = float(existing.get("offsetMs") if existing.get("offsetMs") is not None else offset_calc)
        c_dur = int(existing.get("durationMs") or duration_ms)
        c_secs = existing.get("sections") or sections_calc
        seed = (sid * 193 + 41) if diff == "MIDDLE" else (sid * 197 + (4 if mode == "4B" else 6) * 31 + diff_seed.get(diff, 17))
        notes, lv, const, comment, st = generate_pc_chart(
            features, hop_ms, c_bpm, c_off, c_dur,
            mode, diff, c_secs, phrases, str(existing.get("displaySongName") or song["display_song_name"]),
            song_id=sid, seed=seed,
        )
        full = dict(existing)
        full.pop("notesCompact", None)
        full["notes"] = notes
        full["level"] = int(lv)
        full["constant"] = float(const)
        full["chartComment"] = comment
        sv = st.get("scrollChanges") or []
        if sv:
            full["scrollChanges"] = sv
        else:
            full.pop("scrollChanges", None)
        if effective_end_ms is not None and effective_end_ms < c_dur - 2000:
            full["effectiveEndMs"] = int(effective_end_ms)
        else:
            full.pop("effectiveEndMs", None)
        validate_chart(full, music_end_ms=last_music_ms, rms=rms_arr, hop_ms=hop_ms)
        compact = dict(full)
        compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
        pc_out[cid] = compact
        tail_fixed_count += 1

    for cid, existing in mob_items:
        diff = str(existing["difficulty"]).upper()
        c_bpm = float(existing.get("bpm") or bpm_calc)
        c_off = float(existing.get("offsetMs") if existing.get("offsetMs") is not None else offset_calc)
        c_dur = int(existing.get("durationMs") or duration_ms)
        c_secs = existing.get("sections") or sections_calc
        seed = (sid * 193 + 83) if diff == "MIDDLE" else (sid * 197 + 8 * 31 + diff_seed.get(diff, 17))
        notes, lv, const, comment, st = generate_mobile_m8_chart(
            features, hop_ms, c_bpm, c_off, c_dur,
            diff, c_secs, phrases, str(existing.get("displaySongName") or song["display_song_name"]),
            song_id=sid, seed=seed,
        )
        full = dict(existing)
        full.pop("notesCompact", None)
        full["notes"] = notes
        full["level"] = int(lv)
        full["constant"] = float(const)
        full["chartComment"] = comment
        sv = st.get("scrollChanges") or []
        if sv:
            full["scrollChanges"] = sv
        else:
            full.pop("scrollChanges", None)
        if effective_end_ms is not None and effective_end_ms < c_dur - 2000:
            full["effectiveEndMs"] = int(effective_end_ms)
        else:
            full.pop("effectiveEndMs", None)
        validate_chart(full, music_end_ms=last_music_ms, rms=rms_arr, hop_ms=hop_ms)
        compact = dict(full)
        compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
        mob_out[cid] = compact
        tail_fixed_count += 1

    return {
        "songId": sid,
        "songName": song["display_song_name"],
        "effectiveEndMs": effective_end_ms,
        "lastMusicMs": int(round(last_music_ms)),
        "durationMs": duration_ms,
        "pc": pc_out,
        "mobile": mob_out,
        "updated": tail_fixed_count,
    }


def run_fix_coverage_v017(root: Path, workers: int | None = None) -> dict:
    """v0.17 全盘原位重生成 355 首非 SC 谱面（绝不修改任何 SC 谱面与 chartId），并写入静音尾声 effectiveEndMs。"""
    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    songs = snap["songs"]
    packs_dir = root / "djxsl" / "charts" / "packs"
    pc_packs = {i: json.loads((packs_dir / f"pc-{i:02d}.json").read_text(encoding="utf-8")) for i in range(PACK_COUNT)}
    mob_packs = {i: json.loads((packs_dir / f"mob-{i:02d}.json").read_text(encoding="utf-8")) for i in range(PACK_COUNT)}

    tasks = []
    for song in songs:
        sid = int(song["song_id"])
        shard = sid % PACK_COUNT
        pc_items = [
            (cid, ch)
            for cid, ch in sorted((pc_packs[shard].get("charts") or {}).items())
            if int(ch.get("songId") or 0) == sid and str(ch.get("difficulty") or "").upper() in ("NORMAL", "MIDDLE", "HARD", "MAXIMUM")
        ]
        mob_items = [
            (cid, ch)
            for cid, ch in sorted((mob_packs[shard].get("charts") or {}).items())
            if int(ch.get("songId") or 0) == sid and str(ch.get("difficulty") or "").upper() in ("NORMAL", "MIDDLE", "HARD", "MAXIMUM")
        ]
        if pc_items or mob_items:
            tasks.append((str(root), song, pc_items, mob_items))

    max_workers = max(1, workers or min(12, max(4, (os.cpu_count() or 6) - 2)))
    updated_pc = 0
    updated_mob = 0
    silent_outro_songs = []
    errors = []

    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
        for done_idx, fut in enumerate(concurrent.futures.as_completed([pool.submit(_fix_coverage_song_v017, t) for t in tasks]), 1):
            try:
                res = fut.result()
                shard = int(res["songId"]) % PACK_COUNT
                for cid, compact in res["pc"].items():
                    pc_packs[shard]["charts"][cid] = compact
                    updated_pc += 1
                for cid, compact in res["mobile"].items():
                    mob_packs[shard]["charts"][cid] = compact
                    updated_mob += 1
                if res["effectiveEndMs"] is not None:
                    silent_outro_songs.append({
                        "songId": res["songId"],
                        "songName": res["songName"],
                        "durationMs": res["durationMs"],
                        "lastMusicMs": res["lastMusicMs"],
                        "effectiveEndMs": res["effectiveEndMs"],
                    })
                if done_idx % 50 == 0 or done_idx == len(tasks):
                    print(f"[fix-coverage-v017] {done_idx}/{len(tasks)} songs (pc={updated_pc}, mob={updated_mob})", flush=True)
            except Exception as exc:
                errors.append(str(exc))

    if errors:
        raise RuntimeError(f"fix-coverage-v017 失败 {len(errors)} 首: {errors[:8]}")

    max_pc_bytes = 0
    max_mob_bytes = 0
    for i in range(PACK_COUNT):
        pp = packs_dir / f"pc-{i:02d}.json"
        mp = packs_dir / f"mob-{i:02d}.json"
        pc_packs[i]["charts"] = dict(sorted(pc_packs[i]["charts"].items()))
        mob_packs[i]["charts"] = dict(sorted(mob_packs[i]["charts"].items()))
        _write_json_lf(pp, pc_packs[i], compact=True)
        _write_json_lf(mp, mob_packs[i], compact=True)
        max_pc_bytes = max(max_pc_bytes, pp.stat().st_size)
        max_mob_bytes = max(max_mob_bytes, mp.stat().st_size)

    idx_info = rebuild_index(root)
    silent_outro_songs.sort(key=lambda x: x["durationMs"] - x["lastMusicMs"], reverse=True)
    return {
        "ok": True,
        "songsProcessed": len(tasks),
        "updatedPcCharts": updated_pc,
        "updatedMobCharts": updated_mob,
        "silentOutroSongs": silent_outro_songs,
        "maxPcPackBytes": max_pc_bytes,
        "maxMobPackBytes": max_mob_bytes,
        "index": idx_info,
    }


def _add_middle_song_v013(args_tuple: tuple) -> dict:
    """v0.13 增量生成单曲双端 MIDDLE (Lv.5-8) 谱面，仅读取缓存 .npz，绝不触碰既有谱面。"""
    root_str, song, need_pc, need_mob = args_tuple
    root = Path(root_str)
    sid = int(song["song_id"])
    sing_count = int(song.get("sing_count") or 1)
    features, hop_ms, duration_ms = _load_song_features_cached(root, song)
    bpm_hint = KNOWN_BPM_HINTS.get(sid)
    bpm, offset_ms = detect_bpm_and_offset_fast(features, hop_ms, duration_ms, bpm_hint=bpm_hint)
    sections = build_sections(features["rms"], hop_ms, bpm, offset_ms, duration_ms)
    phrases = load_lyric_phrases(root, sid)
    backend = str(features.get("backend") or "stereo-ms-hpss")

    def build_compact(cid: str, plat: str, mode: str, lv: int, const: float, comment: str, notes: list, gen_name: str, author: str) -> dict:
        full = {
            "schemaVersion": 3,
            "id": cid,
            "platform": plat,
            "songId": sid,
            "songName": song["song_name"],
            "displaySongName": song["display_song_name"],
            "rowKey": song["row_key"],
            "artist": song["artist"],
            "language": song["language"],
            "type": song["type"],
            "singCount": sing_count,
            "audioUrl": song.get("pinnedAudioUrl") or song["audioUrl"],
            "audioSha256": song.get("audioSha256") or "",
            "mode": mode,
            "difficulty": "MIDDLE",
            "level": int(lv),
            "constant": float(const),
            "bpm": bpm,
            "offsetMs": offset_ms,
            "durationMs": duration_ms,
            "generator": gen_name,
            "handcrafted": False,
            "author": author,
            "chartComment": comment,
            "sections": sections,
            "notes": notes,
        }
        validate_chart(full)
        compact = dict(full)
        compact["notesCompact"] = pack_notes_compact(compact.pop("notes"))
        return compact

    pc_out: dict = {}
    mob_out: dict = {}
    stats_out: dict = {}

    if need_pc:
        cid = f"gen-{sid}-4b-middle"
        notes, lv, const, comment, st = generate_pc_chart(
            features, hop_ms, bpm, offset_ms, duration_ms,
            "4B", "MIDDLE", sections, phrases, song["display_song_name"],
            song_id=sid, seed=sid * 193 + 41,
        )
        pc_out[cid] = build_compact(
            cid, "pc", "4B", lv, const, comment, notes,
            f"pc-v013+{backend}", f"DJ.xsl v0.13 MIDDLE ({backend})",
        )
        stats_out["pc"] = {"level": int(lv), "avgNps": st["avgNps"], "peak1s": st["peak1s"], "total": st["total"]}

    if need_mob:
        cid = f"mob-gen-{sid}-m8-middle"
        notes, lv, const, comment, st = generate_mobile_m8_chart(
            features, hop_ms, bpm, offset_ms, duration_ms,
            "MIDDLE", sections, phrases, song["display_song_name"],
            song_id=sid, seed=sid * 193 + 83,
        )
        mob_out[cid] = build_compact(
            cid, "mobile", "M8", lv, const, comment, notes,
            f"m8-v013+{backend}", f"DJ.xsl v0.13 M8 MIDDLE ({backend})",
        )
        stats_out["mob"] = {"level": int(lv), "avgNps": st["avgNps"], "peak1s": st["peak1s"], "total": st["total"]}

    return {"songId": sid, "pc": pc_out, "mobile": mob_out, "stats": stats_out}


def run_add_middle_v013(root: Path, workers: int | None = None, overwrite: bool = False) -> dict:
    """v0.13 增量追加双端 MIDDLE (Lv.5-8) 档位：
    - 严禁修改/覆盖既有 NORMAL / HARD / MAXIMUM / SC 谱面与任何独立 SC 文件；
    - 仅为 355 首合规曲目增量写入 gen-{sid}-4b-middle 与 mob-gen-{sid}-m8-middle；
    - 完成后调用 rebuild_index(root) 重建索引并输出完整双端直方图。
    """
    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    songs = snap["songs"]
    packs_dir = root / "djxsl" / "charts" / "packs"
    pc_packs = {i: json.loads((packs_dir / f"pc-{i:02d}.json").read_text(encoding="utf-8")) for i in range(PACK_COUNT)}
    mob_packs = {i: json.loads((packs_dir / f"mob-{i:02d}.json").read_text(encoding="utf-8")) for i in range(PACK_COUNT)}

    tasks = []
    for song in songs:
        sid = int(song["song_id"])
        shard = sid % PACK_COUNT
        need_pc = overwrite or f"gen-{sid}-4b-middle" not in (pc_packs[shard].get("charts") or {})
        need_mob = overwrite or f"mob-gen-{sid}-m8-middle" not in (mob_packs[shard].get("charts") or {})
        if need_pc or need_mob:
            tasks.append((str(root), song, need_pc, need_mob))

    max_workers = max(1, workers or min(8, (os.cpu_count() or 4)))
    added_pc = 0
    added_mob = 0
    pc_hist: dict[int, int] = {}
    mob_hist: dict[int, int] = {}
    pc_nps: list[float] = []
    mob_nps: list[float] = []

    if tasks:
        with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
            for done_idx, res in enumerate(pool.map(_add_middle_song_v013, tasks), 1):
                shard = int(res["songId"]) % PACK_COUNT
                for cid, compact in res["pc"].items():
                    pc_packs[shard]["charts"][cid] = compact
                    added_pc += 1
                    st = res["stats"]["pc"]
                    pc_hist[st["level"]] = pc_hist.get(st["level"], 0) + 1
                    pc_nps.append(float(st["avgNps"]))
                for cid, compact in res["mobile"].items():
                    mob_packs[shard]["charts"][cid] = compact
                    added_mob += 1
                    st = res["stats"]["mob"]
                    mob_hist[st["level"]] = mob_hist.get(st["level"], 0) + 1
                    mob_nps.append(float(st["avgNps"]))
                if done_idx % 50 == 0 or done_idx == len(tasks):
                    print(f"[add-middle-v013] {done_idx}/{len(tasks)} songs (pc+={added_pc}, mob+={added_mob})", flush=True)

    max_pc_bytes = 0
    max_mob_bytes = 0
    for i in range(PACK_COUNT):
        pp = packs_dir / f"pc-{i:02d}.json"
        mp = packs_dir / f"mob-{i:02d}.json"
        pc_packs[i]["charts"] = dict(sorted(pc_packs[i]["charts"].items()))
        mob_packs[i]["charts"] = dict(sorted(mob_packs[i]["charts"].items()))
        _write_json_lf(pp, pc_packs[i], compact=True)
        _write_json_lf(mp, mob_packs[i], compact=True)
        max_pc_bytes = max(max_pc_bytes, pp.stat().st_size)
        max_mob_bytes = max(max_mob_bytes, mp.stat().st_size)

    idx_info = rebuild_index(root)
    return {
        "ok": True,
        "songsProcessed": len(tasks),
        "addedPcMiddle": added_pc,
        "addedMobMiddle": added_mob,
        "pcMiddleLevels": dict(sorted(pc_hist.items())),
        "mobMiddleLevels": dict(sorted(mob_hist.items())),
        "pcMiddleNpsAvg": round(sum(pc_nps) / max(1, len(pc_nps)), 2) if pc_nps else 0.0,
        "mobMiddleNpsAvg": round(sum(mob_nps) / max(1, len(mob_nps)), 2) if mob_nps else 0.0,
        "maxPcPackBytes": max_pc_bytes,
        "maxMobPackBytes": max_mob_bytes,
        "index": idx_info,
    }


def run_fill_sparse_v06(root: Path, workers: int | None = None) -> dict:
    """
    v0.6 增量补齐少谱曲目：
    - 严禁覆盖已有 NM / HD 谱面与任何独立手写 SC 谱面
    - 为缺少 4B MX / 6B MX 的 PC 曲目补齐 4B MAXIMUM + 6B MAXIMUM（含段落动态变速）
    - 为缺少 M8 MX 的手机曲目补齐 M8 MAXIMUM
    - 额外精选最多 12 首高动态/高能量且暂无 SC 的曲目补充 4B SC + 6B SC + M8 SC
    """
    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    songs = snap["songs"]
    packs_dir = root / "djxsl" / "charts" / "packs"

    pc_packs: dict[int, dict] = {}
    mob_packs: dict[int, dict] = {}
    existing_pc_ids: set[str] = set()
    existing_mob_ids: set[str] = set()
    existing_sc_songs: set[int] = set()

    for i in range(PACK_COUNT):
        pp = packs_dir / f"pc-{i:02d}.json"
        mp = packs_dir / f"mob-{i:02d}.json"
        pc_packs[i] = json.loads(pp.read_text(encoding="utf-8"))
        mob_packs[i] = json.loads(mp.read_text(encoding="utf-8"))
        for cid, ch in (pc_packs[i].get("charts") or {}).items():
            existing_pc_ids.add(cid)
            if ch.get("difficulty") == "SC":
                existing_sc_songs.add(int(ch.get("songId") or 0))
        for cid, ch in (mob_packs[i].get("charts") or {}).items():
            existing_mob_ids.add(cid)
            if ch.get("difficulty") == "SC":
                existing_sc_songs.add(int(ch.get("songId") or 0))

    # 扫独立 SC 文件，避免重复生成
    for sf in (root / "djxsl" / "charts").glob("*.json"):
        if sf.name in ("index.json", "index-pc.json", "index-mobile.json") or sf.name.startswith("gen-"):
            continue
        ch = json.loads(sf.read_text(encoding="utf-8"))
        existing_sc_songs.add(int(ch.get("songId") or 0))

    # 精选最多 12 首尚无 SC 的高动态/高唱次曲目额外补充 SC
    sc_candidates = sorted(
        [s for s in songs if int(s["song_id"]) not in existing_sc_songs],
        key=lambda s: (int(s.get("sing_count") or 1), int(s["song_id"])),
        reverse=True,
    )[:12]
    bonus_sc_ids = {int(s["song_id"]) for s in sc_candidates}

    tasks = []
    for song in songs:
        sid = int(song["song_id"])
        need_pc = []
        need_mob = []
        if f"gen-{sid}-4b-maximum" not in existing_pc_ids:
            need_pc.append((f"gen-{sid}-4b-maximum", "4B", "MAXIMUM"))
        if f"gen-{sid}-6b-maximum" not in existing_pc_ids:
            need_pc.append((f"gen-{sid}-6b-maximum", "6B", "MAXIMUM"))
        if f"mob-gen-{sid}-m8-maximum" not in existing_mob_ids:
            need_mob.append((f"mob-gen-{sid}-m8-maximum", "M8", "MAXIMUM"))
        if sid in bonus_sc_ids:
            if f"gen-{sid}-4b-sc" not in existing_pc_ids:
                need_pc.append((f"gen-{sid}-4b-sc", "4B", "SC"))
            if f"gen-{sid}-6b-sc" not in existing_pc_ids:
                need_pc.append((f"gen-{sid}-6b-sc", "6B", "SC"))
            if f"mob-gen-{sid}-m8-sc" not in existing_mob_ids:
                need_mob.append((f"mob-gen-{sid}-m8-sc", "M8", "SC"))
        if need_pc or need_mob:
            tasks.append((str(root), song, need_pc, need_mob))

    max_workers = max(1, workers or min(8, (os.cpu_count() or 4)))
    added_pc = 0
    added_mob = 0
    sv_charts = 0

    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
        for done_idx, res in enumerate(pool.map(_fill_one_song_v06, tasks), 1):
            sid = int(res["songId"])
            shard = sid % PACK_COUNT
            for cid, ch in res["pc"].items():
                pc_packs[shard]["charts"][cid] = ch
                added_pc += 1
                if ch.get("scrollChanges"):
                    sv_charts += 1
            for cid, ch in res["mobile"].items():
                mob_packs[shard]["charts"][cid] = ch
                added_mob += 1
                if ch.get("scrollChanges"):
                    sv_charts += 1
            if done_idx % 50 == 0 or done_idx == len(tasks):
                print(f"[fill-sparse-v06] {done_idx}/{len(tasks)} songs (pc+={added_pc}, mob+={added_mob}, sv={sv_charts})", flush=True)

    for i in range(PACK_COUNT):
        _write_json_lf(packs_dir / f"pc-{i:02d}.json", pc_packs[i], compact=True)
        _write_json_lf(packs_dir / f"mob-{i:02d}.json", mob_packs[i], compact=True)

    idx_res = rebuild_index(root)
    return {
        "ok": True,
        "songsProcessed": len(tasks),
        "addedPcCharts": added_pc,
        "addedMobileCharts": added_mob,
        "bonusScSongs": sorted(bonus_sc_ids),
        "newChartsWithScrollChanges": sv_charts,
        "index": idx_res,
    }


def run_batch_v05(root: Path, workers: int | None = None, sc_only: bool = False) -> dict:
    if sc_only:
        sc_res = run_sc_v05(root)
        idx_info = rebuild_index(root)
        return {"ok": True, "sc": sc_res, "index": idx_info}

    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    songs = snap["songs"]
    packs_dir = root / "djxsl" / "charts" / "packs"
    packs_dir.mkdir(parents=True, exist_ok=True)

    pc_buckets: list[dict] = [{} for _ in range(PACK_COUNT)]
    mob_buckets: list[dict] = [{} for _ in range(PACK_COUNT)]
    max_workers = workers or min(14, max(4, (os.cpu_count() or 8) - 2))
    tasks = [(str(root), s) for s in songs]

    done = 0
    errors = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
        for fut in concurrent.futures.as_completed([pool.submit(_process_one_song_v05, t) for t in tasks]):
            try:
                res = fut.result()
                bidx = int(res["songId"]) % PACK_COUNT
                pc_buckets[bidx].update(res["pc"])
                mob_buckets[bidx].update(res["mobile"])
                done += 1
                if done % 50 == 0 or done == len(songs):
                    print(f"[batch-v05] {done}/{len(songs)} songs done", flush=True)
            except Exception as exc:
                errors.append(str(exc))

    if errors:
        raise RuntimeError(f"batch-v05 失败 {len(errors)} 首: {errors[:5]}")

    max_pack_bytes = 0
    pc_total = 0
    mob_total = 0
    for i in range(PACK_COUNT):
        pc_path = packs_dir / f"pc-{i:02d}.json"
        mob_path = packs_dir / f"mob-{i:02d}.json"
        _write_json_lf(
            pc_path,
            {"schemaVersion": 3, "platform": "pc", "packId": f"pc-{i:02d}", "charts": dict(sorted(pc_buckets[i].items()))},
            compact=True,
        )
        _write_json_lf(
            mob_path,
            {"schemaVersion": 3, "platform": "mobile", "packId": f"mob-{i:02d}", "charts": dict(sorted(mob_buckets[i].items()))},
            compact=True,
        )
        pc_total += len(pc_buckets[i])
        mob_total += len(mob_buckets[i])
        max_pack_bytes = max(max_pack_bytes, pc_path.stat().st_size, mob_path.stat().st_size)

    sc_res = run_sc_v05(root)
    idx_info = rebuild_index(root)
    return {
        "ok": True,
        "songs": done,
        "pcPackCharts": pc_total,
        "mobilePackCharts": mob_total,
        "maxPackBytes": max_pack_bytes,
        "sc": {"scCount": sc_res["scCount"]},
        "index": idx_info,
    }


def run_batch_v04(root: Path, ffmpeg: Path, workers: int | None = None, mobile_only: bool = False) -> dict:
    snap_path = root / "djxsl" / "data" / "song-snapshot.json"
    if not snap_path.is_file():
        freeze_snapshot(root)
    snap = json.loads(snap_path.read_text(encoding="utf-8"))
    songs = snap["songs"]
    packs_dir = root / "djxsl" / "charts" / "packs"
    packs_dir.mkdir(parents=True, exist_ok=True)

    pc_buckets: list[dict] = [{} for _ in range(PACK_COUNT)]
    mob_buckets: list[dict] = [{} for _ in range(PACK_COUNT)]
    max_workers = workers or min(16, max(4, (os.cpu_count() or 4) - 2))
    tasks = [(str(root), str(ffmpeg), s, mobile_only) for s in songs]

    done = 0
    errors = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
        for fut in concurrent.futures.as_completed([pool.submit(_process_one_song_v04, t) for t in tasks]):
            try:
                res = fut.result()
                bidx = int(res["songId"]) % PACK_COUNT
                if not mobile_only:
                    pc_buckets[bidx].update(res["pc"])
                mob_buckets[bidx].update(res["mobile"])
                done += 1
                if done % 50 == 0 or done == len(songs):
                    print(f"[batch-v04] {done}/{len(songs)} songs done", flush=True)
            except Exception as exc:
                errors.append(str(exc))

    if errors:
        raise RuntimeError(f"batch-v04 失败 {len(errors)} 首: {errors[:5]}")

    max_pack_bytes = 0
    pc_total = 0
    mob_total = 0
    for i in range(PACK_COUNT):
        pc_path = packs_dir / f"pc-{i:02d}.json"
        mob_path = packs_dir / f"mob-{i:02d}.json"
        if not mobile_only:
            _write_json_lf(
                pc_path,
                {"schemaVersion": 3, "platform": "pc", "packId": f"pc-{i:02d}", "charts": dict(sorted(pc_buckets[i].items()))},
                compact=True,
            )
            pc_total += len(pc_buckets[i])
            max_pack_bytes = max(max_pack_bytes, pc_path.stat().st_size)
        _write_json_lf(
            mob_path,
            {"schemaVersion": 3, "platform": "mobile", "packId": f"mob-{i:02d}", "charts": dict(sorted(mob_buckets[i].items()))},
            compact=True,
        )
        mob_total += len(mob_buckets[i])
        max_pack_bytes = max(max_pack_bytes, mob_path.stat().st_size)

    # 清理旧散装 gen-*.json（保留全部 sc-*.json / mob-sc-*.json）
    removed_gen = []
    if not mobile_only:
        for old in sorted((root / "djxsl" / "charts").glob("gen-*.json")):
            old.unlink()
            removed_gen.append(old.name)

    idx_info = rebuild_index(root)
    return {
        "ok": True,
        "mobileOnly": mobile_only,
        "songs": done,
        "pcPackCharts": pc_total,
        "mobilePackCharts": mob_total,
        "maxPackBytes": max_pack_bytes,
        "removedGenCount": len(removed_gen),
        "index": idx_info,
    }


def update_single_song(root: Path, ffmpeg: Path, query: str) -> dict:
    """显式更新单首歌曲快照并重制其所在分片中的双端谱面（不触碰其他 354 首）。"""
    catalog = json.loads((root / "data/xiaosonglu/song_catalog.json").read_text(encoding="utf-8"))
    audio_index = json.loads((root / "data/xiaosonglu/audio_index.json").read_text(encoding="utf-8"))
    baseline = json.loads((root / "data/xiaosonglu/audio_asset_baseline.json").read_text(encoding="utf-8"))
    target_item = None
    for item in catalog["songs"]:
        if str(item["song_id"]) == query or item.get("song_name") == query or item.get("display_song_name") == query or item.get("row_key") == query:
            target_item = item
            break
    if not target_item:
        raise ValueError(f"未找到曲目: {query}")
    entry = _build_snapshot_entry(root, target_item, audio_index.get("audios") or {}, baseline.get("files") or {})
    if not entry:
        raise ValueError(f"曲目不符合完整谱面快照条件: {query}")
    src_file = entry.pop("_audioFile")
    vault_file = root / "djxsl" / "audio-vault" / f"song_{entry['song_id']}_{entry['audioSha256'][:12]}.m4a"
    _link_or_copy(src_file, vault_file)

    snap_path = root / "djxsl" / "data" / "song-snapshot.json"
    snap = json.loads(snap_path.read_text(encoding="utf-8"))
    replaced = False
    for idx, s in enumerate(snap["songs"]):
        if int(s["song_id"]) == int(entry["song_id"]):
            snap["songs"][idx] = entry
            replaced = True
            break
    if not replaced:
        snap["songs"].append(entry)
    snap["count"] = len(snap["songs"])
    snap["singleCount"] = sum(1 for s in snap["songs"] if s["sing_count"] == 1)
    snap["multiCount"] = sum(1 for s in snap["songs"] if s["sing_count"] >= 2)
    _write_json_lf(snap_path, snap, compact=False)

    res = _process_one_song_v04((str(root), str(ffmpeg), entry))
    bidx = int(entry["song_id"]) % PACK_COUNT
    packs_dir = root / "djxsl" / "charts" / "packs"
    for plat, fname, new_charts in (("pc", f"pc-{bidx:02d}.json", res["pc"]), ("mobile", f"mob-{bidx:02d}.json", res["mobile"])):
        pf = packs_dir / fname
        pack = json.loads(pf.read_text(encoding="utf-8")) if pf.is_file() else {"schemaVersion": 3, "platform": plat, "packId": pf.stem, "charts": {}}
        charts_map = {k: v for k, v in pack["charts"].items() if int(v.get("songId") or 0) != int(entry["song_id"])}
        charts_map.update(new_charts)
        pack["charts"] = dict(sorted(charts_map.items()))
        _write_json_lf(pf, pack, compact=True)
    idx_info = rebuild_index(root)
    return {"ok": True, "songId": entry["song_id"], "pcUpdated": list(res["pc"].keys()), "mobileUpdated": list(res["mobile"].keys()), "index": idx_info}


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
    parser.add_argument("--freeze-snapshot", action="store_true", help="冻结 355 首完整合规曲目至 song-snapshot.json 并建立 audio-vault 硬链接")
    parser.add_argument("--sync-pinned-audio", action="store_true", help="比对主站音频 SHA-256，仅对被覆盖曲目复制原版至 audio/pinned/")
    parser.add_argument("--update-song", default=None, help="显式更新单首曲目快照并重制双端谱面")
    parser.add_argument("--batch-v04", action="store_true", help="多核并行生成 355 首全库双端分片包并重建 v3 索引")
    parser.add_argument("--batch-v05", action="store_true", help="v0.5 三步管线：消费 4 轨特征缓存 + PC/M8 分端引擎 + 全库与 22 张 SC 重制（Lv.1-18）")
    parser.add_argument("--fill-sparse-v06", action="store_true", help="v0.6 增量补齐：保留全部既有谱面与手写 SC，补齐少谱曲目的 4B/6B/M8 MAXIMUM 与精选 SC（含段落动态变速）")
    parser.add_argument("--upgrade-mobile-boss-v07", action="store_true", help="v0.7 仅升级手机端 M8 HARD(3指)/MAXIMUM(4指)/SC(全面放开) 多指魔王谱面")
    parser.add_argument("--rebalance-pc-side", action="store_true", help="v0.8 纯 PC 侧键极致克制全量重跑（仅更新 PC MAXIMUM/SC 与 26 张独立 PC SC，不动 NM/HD 与 M8）")
    parser.add_argument("--fix-coverage-v017", action="store_true", help="v0.17 全盘原位重生成双端非 SC 谱面，消除提前断谱与中段断档并标记静音尾声 effectiveEndMs")
    parser.add_argument("--add-middle-v013", action="store_true", help="v0.13 增量追加双端 MIDDLE (Lv.5-8) 谱面，不改动任何既有 NM/HD/MX/SC")
    parser.add_argument("--overwrite-middle", action="store_true", help="搭配 --add-middle-v013 仅重算覆盖 MIDDLE 档位")
    parser.add_argument("--sc-only", action="store_true", help="搭配 --batch-v05 仅重制 22 张精选 SC 谱面并重建索引")
    parser.add_argument("--mobile-only", action="store_true", help="搭配 --batch-v04 仅重生成手机端 M8 分片包，保持 PC 谱面不动")
    parser.add_argument("--workers", type=int, default=None, help="batch-v04/v05 并行进程数")
    parser.add_argument("--batch-v03", action="store_true", help="批量生成 v0.3 12 曲 35 张多策略谱面并重建 index.json")
    parser.add_argument("--rebuild-index", action="store_true", help="扫描并校验 packs 与独立 sc 谱面重建 v3 索引")
    parser.add_argument("--song", default=None, help="主站 song_catalog.json 中的精确曲名")
    parser.add_argument("--mode", choices=["4B", "6B", "M8"], default="4B", help="键位模式")
    parser.add_argument("--engine", choices=list(ENGINE_CHOICES) + ["classic"], default="stft-hpss", help="写谱引擎策略")
    parser.add_argument("--bpm-hint", type=float, default=None, help="先验 BPM（可选，加速并防倍速漂移）")
    parser.add_argument("--difficulty", default="NORMAL", help="谱面难度标签")
    parser.add_argument("--level", type=int, default=6, help="难度星级 1-18")
    parser.add_argument("--out", default=None, help="输出谱面 JSON 路径")
    parser.add_argument("--ffmpeg", default=None, help="ffmpeg 可执行文件路径")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    if args.export_metrics is not None:
        out_metrics = (root / args.export_metrics).resolve() if not Path(args.export_metrics).is_absolute() else Path(args.export_metrics)
        print(json.dumps(export_audio_metrics(root, out_metrics), ensure_ascii=False, indent=2))
        return

    if args.freeze_snapshot:
        print(json.dumps(freeze_snapshot(root), ensure_ascii=False, indent=2))
        return

    if args.sync_pinned_audio:
        print(json.dumps(sync_pinned_audio(root), ensure_ascii=False, indent=2))
        return

    if args.update_song:
        ffmpeg = find_ffmpeg(args.ffmpeg)
        print(json.dumps(update_single_song(root, ffmpeg, args.update_song), ensure_ascii=False, indent=2))
        return

    if args.upgrade_mobile_boss_v07:
        print(json.dumps(run_upgrade_mobile_boss_v07(root, workers=args.workers), ensure_ascii=False, indent=2))
        return

    if args.rebalance_pc_side:
        print(json.dumps(run_rebalance_pc_side_v08(root, workers=args.workers), ensure_ascii=False, indent=2))
        return

    if args.fix_coverage_v017:
        print(json.dumps(run_fix_coverage_v017(root, workers=args.workers), ensure_ascii=False, indent=2))
        return

    if args.add_middle_v013:
        print(json.dumps(run_add_middle_v013(root, workers=args.workers, overwrite=args.overwrite_middle), ensure_ascii=False, indent=2))
        return

    if args.fill_sparse_v06:
        print(json.dumps(run_fill_sparse_v06(root, workers=args.workers), ensure_ascii=False, indent=2))
        return

    if args.batch_v05:
        print(json.dumps(run_batch_v05(root, workers=args.workers, sc_only=args.sc_only), ensure_ascii=False, indent=2))
        return

    if args.batch_v04:
        ffmpeg = find_ffmpeg(args.ffmpeg)
        print(json.dumps(run_batch_v04(root, ffmpeg, workers=args.workers, mobile_only=args.mobile_only), ensure_ascii=False, indent=2))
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
