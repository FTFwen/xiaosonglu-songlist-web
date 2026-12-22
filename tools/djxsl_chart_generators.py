#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl v0.3 多策略谱面生成引擎（NumPy STFT-HPSS / 歌词旋律引导 / 手型语法编排）

兼容 Python 3.8 + NumPy 1.24+，产出严格无重叠的 Schema v2 JSON 谱面。
"""

from __future__ import annotations

import json
import math
import wave
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

ENGINE_CHOICES = ("stft-hpss", "lyrics-melody", "pattern-grammar")

VALID_NOTE_TYPES = ("tap", "hold", "side", "side_hold", "catch", "critical")

# 难度分段目标 NPS 范围（总物量 / 时长）
DIFFICULTY_PROFILES: Dict[str, dict] = {
    "NORMAL": {
        "short": "normal",
        "level_range": (3, 6),
        "nps_range": (1.6, 3.4),
        "allow_catch": False,
        "allow_side_hold": False,
        "allow_critical": False,
        "allow_16th": False,
        "allow_chords": False,
    },
    "HARD": {
        "short": "hard",
        "level_range": (7, 10),
        "nps_range": (3.5, 5.4),
        "allow_catch": True,
        "allow_side_hold": True,
        "allow_critical": True,
        "allow_16th": True,
        "allow_chords": True,
    },
    "MAXIMUM": {
        "short": "maximum",
        "level_range": (11, 12),
        "nps_range": (5.5, 7.8),
        "allow_catch": True,
        "allow_side_hold": True,
        "allow_critical": True,
        "allow_16th": True,
        "allow_chords": True,
    },
}


def _normalize_1d(arr: np.ndarray) -> np.ndarray:
    arr = np.asarray(arr, dtype=np.float32)
    peak = float(np.max(arr)) if arr.size else 1.0
    if peak <= 1e-8:
        return np.zeros_like(arr, dtype=np.float32)
    return arr / peak


def _positive_flux(mat: np.ndarray) -> np.ndarray:
    diff = np.diff(mat, axis=1, prepend=mat[:, :1])
    np.maximum(diff, 0.0, out=diff)
    return _normalize_1d(np.mean(diff, axis=0))


def _adaptive_novelty(raw: np.ndarray, hop_ms: float, window_sec: float = 0.35) -> np.ndarray:
    half = max(3, int(round((window_sec * 1000.0) / max(1.0, hop_ms))))
    csum = np.concatenate(([0.0], np.cumsum(raw, dtype=np.float64)))
    idx = np.arange(raw.size)
    lo = np.maximum(0, idx - half)
    hi = np.minimum(raw.size, idx + half + 1)
    local_mean = (csum[hi] - csum[lo]) / np.maximum(1, hi - lo)
    out = np.maximum(0.0, raw - local_mean * 0.90)
    return _normalize_1d(out)


def _sliding_median_axis(arr: np.ndarray, k: int, axis: int) -> np.ndarray:
    if k <= 1:
        return arr
    pad = k // 2
    if axis == 0:
        padded = np.pad(arr, ((pad, pad), (0, 0)), mode="edge")
        view = np.lib.stride_tricks.sliding_window_view(padded, k, axis=0)
    else:
        padded = np.pad(arr, ((0, 0), (pad, pad)), mode="edge")
        view = np.lib.stride_tricks.sliding_window_view(padded, k, axis=1)
    return np.median(view, axis=-1).astype(np.float32)


def analyze_wav_stft(wav_path: Path, n_fft: int = 1024, hop: int = 512) -> Tuple[dict, float, int]:
    """使用 NumPy Hann 窗 STFT + 压缩频带 HPSS 提取谐波/打击乐分频包络。"""
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        n_frames_wav = wf.getnframes()
        raw = wf.readframes(n_frames_wav)

    duration_ms = int(round(n_frames_wav * 1000.0 / sr))
    samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if samples.size < n_fft:
        samples = np.pad(samples, (0, n_fft - samples.size))

    n_frames = max(1, (samples.size - n_fft) // hop + 1)
    stride = samples.strides[0]
    frames = np.lib.stride_tricks.as_strided(
        samples,
        shape=(n_frames, n_fft),
        strides=(stride * hop, stride),
    )
    window = np.hanning(n_fft).astype(np.float32)
    spec = np.abs(np.fft.rfft(frames * window, axis=1)).T  # (n_fft//2+1, n_frames)

    # 压成 48 个对数间隔频带，兼顾分辨率与 HPSS 计算速度
    n_bins = spec.shape[0]
    n_bands = 48
    edges = np.unique(np.round(np.geomspace(1, n_bins - 1, n_bands + 1)).astype(np.int32))
    band_list = []
    band_centers = []
    for i in range(len(edges) - 1):
        b0, b1 = int(edges[i]), max(int(edges[i]) + 1, int(edges[i + 1]))
        band_list.append(np.mean(spec[b0:b1, :], axis=0))
        band_centers.append(0.5 * (b0 + b1) / n_bins)
    mag = np.vstack(band_list).astype(np.float32)  # (B, T)
    band_centers_arr = np.asarray(band_centers, dtype=np.float32)[:, None]

    # 简易谐波 / 打击乐分离（水平中值 = 谐波，垂直中值 = 打击乐）
    harm_med = _sliding_median_axis(mag, k=11, axis=1)
    perc_med = _sliding_median_axis(mag, k=7, axis=0)
    h2 = harm_med * harm_med
    p2 = perc_med * perc_med
    denom = h2 + p2 + 1e-12
    harm_spec = mag * (h2 / denom)
    perc_spec = mag * (p2 / denom)

    # 频带划分：低 / 中 / 高
    b_total = mag.shape[0]
    lo_end = max(1, b_total // 4)
    mid_end = max(lo_end + 1, (b_total * 2) // 3)

    rms = _normalize_1d(np.sqrt(np.mean(frames * frames, axis=1)))
    harm_energy = _normalize_1d(np.mean(harm_spec, axis=0))
    perc_energy = _normalize_1d(np.mean(perc_spec, axis=0))
    perc_low = _positive_flux(perc_spec[:lo_end, :])
    perc_mid = _positive_flux(perc_spec[lo_end:mid_end, :])
    perc_high = _positive_flux(perc_spec[mid_end:, :])
    harm_flux = _positive_flux(harm_spec)

    # 谐波质心（用于旋律轨道起伏映射）
    h_sum = np.sum(harm_spec, axis=0) + 1e-8
    centroid = np.sum(harm_spec * band_centers_arr, axis=0) / h_sum
    c_lo = float(np.percentile(centroid, 10))
    c_hi = max(c_lo + 1e-4, float(np.percentile(centroid, 90)))
    pitch = np.clip((centroid - c_lo) / (c_hi - c_lo), 0.0, 1.0).astype(np.float32)

    raw_perc = 0.45 * perc_low + 0.35 * perc_mid + 0.20 * perc_high
    hop_ms = hop * 1000.0 / sr
    perc_flux = _adaptive_novelty(raw_perc, hop_ms)
    novelty = _adaptive_novelty(0.68 * raw_perc + 0.32 * harm_flux, hop_ms)

    # 与 classic 接口兼容的 dict（list 形式便于 JSON/窗口取值，亦提供 numpy 数组）
    features = {
        "rms": rms.tolist(),
        "low": _normalize_1d(np.mean(mag[:lo_end, :], axis=0)).tolist(),
        "mid": _normalize_1d(np.mean(mag[lo_end:mid_end, :], axis=0)).tolist(),
        "high": _normalize_1d(np.mean(mag[mid_end:, :], axis=0)).tolist(),
        "zcr": pitch.tolist(),
        "onsetLow": perc_low.tolist(),
        "onsetMid": perc_mid.tolist(),
        "novelty": novelty.tolist(),
        "np_rms": rms,
        "np_harm": harm_energy,
        "np_perc": perc_energy,
        "np_perc_low": perc_low,
        "np_perc_mid": perc_mid,
        "np_perc_high": perc_high,
        "np_perc_flux": perc_flux,
        "np_harm_flux": harm_flux,
        "np_novelty": novelty,
        "np_pitch": pitch,
    }
    return features, hop_ms, duration_ms


def detect_bpm_and_offset_fast(
    features: dict,
    hop_ms: float,
    duration_ms: int,
    bpm_hint: Optional[float] = None,
) -> Tuple[float, float]:
    """向量化 NumPy 自相关 + 相位搜索锁定 BPM 与首拍偏移。"""
    nov = np.asarray(features.get("np_novelty", features["novelty"]), dtype=np.float32)
    rms = np.asarray(features.get("np_rms", features["rms"]), dtype=np.float32)
    active = np.where(rms > 0.12)[0]
    if active.size < 100:
        start_idx, end_idx = 0, nov.size
    else:
        start_idx, end_idx = int(active[0]), int(active[-1]) + 1
    sub = nov[start_idx:end_idx]

    if bpm_hint and bpm_hint > 0:
        min_bpm = max(70.0, bpm_hint - 10.0)
        max_bpm = min(210.0, bpm_hint + 10.0)
    else:
        min_bpm, max_bpm = 85.0, 175.0

    best_bpm = float(bpm_hint) if bpm_hint else 128.0
    best_score = -1.0
    bpms = np.arange(min_bpm, max_bpm + 1e-6, 0.1)
    for bpm in bpms:
        lag_frames = (60000.0 / float(bpm)) / hop_ms
        score = 0.0
        count = 0
        for mult, weight in ((1, 0.50), (2, 0.72), (4, 1.0), (8, 0.90)):
            lag_f = lag_frames * mult
            lag_i = int(lag_f)
            frac = lag_f - lag_i
            if lag_i <= 0 or lag_i + 1 >= sub.size - 8:
                continue
            shifted = sub[lag_i:-1] * (1.0 - frac) + sub[lag_i + 1 :] * frac
            base = sub[: shifted.size]
            score += weight * float(np.mean(base * shifted))
            count += 1
        if count and bpm_hint:
            diff = (float(bpm) - bpm_hint) / 2.5
            score *= 0.92 + 0.12 * math.exp(-0.5 * diff * diff)
        if score > best_score:
            best_score = score
            best_bpm = float(bpm)

    beat_ms = 60000.0 / best_bpm
    sample_start_ms = max(1500.0, start_idx * hop_ms)
    sample_end_ms = min(duration_ms - 1500.0, end_idx * hop_ms)
    total_beats = max(1, int((sample_end_ms - sample_start_ms) / beat_ms))
    beat_grid = sample_start_ms + np.arange(total_beats, dtype=np.float64) * beat_ms

    best_offset = 0.0
    best_phase_score = -1.0
    xs = np.arange(nov.size, dtype=np.float64)
    for off in np.arange(0.0, beat_ms, 2.0):
        idx_f = (beat_grid + off) / hop_ms
        valid = idx_f < (nov.size - 1)
        idx_v = idx_f[valid]
        s = float(np.sum(np.interp(idx_v, xs, nov)))
        half_f = (beat_grid[valid] + off + beat_ms * 0.5) / hop_ms
        half_v = half_f[half_f < (nov.size - 1)]
        if half_v.size:
            s += 0.45 * float(np.sum(np.interp(half_v, xs, nov)))
        if s > best_phase_score:
            best_phase_score = s
            best_offset = float(off)

    normalized_offset = (sample_start_ms + best_offset) % beat_ms
    return round(best_bpm, 2), round(normalized_offset, 1)


def load_lyric_phrases(root: Path, song_id: int) -> List[dict]:
    """只读读取 data/lyrics/tracks/song-<id>.json 中的实测人声乐句时间窗。"""
    p = root / "data" / "lyrics" / "tracks" / f"song-{song_id}.json"
    if not p.is_file():
        return []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return []

    raw_lines = []
    alignment = data.get("alignment")
    if isinstance(alignment, dict):
        lsa = alignment.get("liveSectionAlignment")
        if isinstance(lsa, dict) and isinstance(lsa.get("lines"), list):
            raw_lines = lsa["lines"]
    if not raw_lines:
        lyrics = data.get("lyrics")
        if isinstance(lyrics, dict) and isinstance(lyrics.get("lines"), list):
            raw_lines = lyrics["lines"]

    phrases: List[dict] = []
    for item in raw_lines:
        if not isinstance(item, dict):
            continue
        st = item.get("audioStart")
        en = item.get("audioEnd")
        if st is None or en is None:
            continue
        try:
            st_ms = float(st) * 1000.0
            en_ms = float(en) * 1000.0
        except (TypeError, ValueError):
            continue
        if en_ms <= st_ms + 80.0:
            continue
        phrases.append({
            "startMs": int(round(st_ms)),
            "endMs": int(round(en_ms)),
            "text": str(item.get("sourceText") or item.get("text") or ""),
            "similarity": float(item.get("similarity") or 1.0),
        })
    phrases.sort(key=lambda x: x["startMs"])
    return phrases


def _np_window_avg(arr: np.ndarray, hop_ms: float, start_ms: float, end_ms: float) -> float:
    i0 = max(0, int(start_ms / hop_ms))
    i1 = min(arr.size, int(math.ceil(end_ms / hop_ms)))
    if i1 <= i0:
        return 0.0
    return float(np.mean(arr[i0:i1]))


def _np_window_max(arr: np.ndarray, hop_ms: float, start_ms: float, end_ms: float) -> float:
    i0 = max(0, int(start_ms / hop_ms))
    i1 = min(arr.size, int(math.ceil(end_ms / hop_ms)))
    if i1 <= i0:
        return 0.0
    return float(np.max(arr[i0:i1]))


def _lerp(lo: float, hi: float, t: float) -> float:
    t = max(0.0, min(1.0, t))
    return lo + (hi - lo) * t


def _target_nps_for(difficulty: str, level: int) -> Tuple[float, float, float]:
    prof = DIFFICULTY_PROFILES[difficulty]
    lv_lo, lv_hi = prof["level_range"]
    nps_lo, nps_hi = prof["nps_range"]
    t = (level - lv_lo) / max(1, lv_hi - lv_lo)
    # 留出小幅余量，确保实测稳定落在难度区间内
    target = _lerp(nps_lo + 0.12, nps_hi - 0.12, t)
    return nps_lo, target, nps_hi


def _compute_constant(difficulty: str, level: int, actual_nps: float) -> float:
    nps_lo, _, nps_hi = _target_nps_for(difficulty, level)
    span = max(0.4, nps_hi - nps_lo)
    ratio = max(0.0, min(1.0, (actual_nps - nps_lo) / span))
    raw = level + 0.05 + ratio * 0.75
    return round(max(float(level), min(float(level) + 0.9, raw)), 1)


class NoteTimeline:
    """严格防重叠的 Schema v2 音符时间线管理器。"""

    def __init__(self, mode: str, duration_ms: int) -> None:
        self.mode = mode
        self.lane_count = 4 if mode == "4B" else 6
        self.duration_ms = duration_ms
        self.lanes: Dict[object, List[Tuple[int, int, str, dict]]] = {
            ln: [] for ln in list(range(self.lane_count)) + ["L", "R"]
        }
        self._seq = 1

    def _next_id(self) -> str:
        nid = f"n{self._seq}"
        self._seq += 1
        return nid

    def can_place(self, lane: object, start_ms: int, end_ms: int, min_gap: int = 42) -> bool:
        if lane not in self.lanes:
            return False
        if start_ms < 0 or end_ms > self.duration_ms or end_ms < start_ms:
            return False
        for s0, e0, _, _ in self.lanes[lane]:
            if not (end_ms + min_gap <= s0 or start_ms >= e0 + min_gap):
                return False
        return True

    def add(self, lane: object, time_ms: int, ntype: str, end_ms: Optional[int] = None) -> bool:
        t = int(round(time_ms))
        if ntype in ("hold", "side_hold"):
            if end_ms is None:
                return False
            e = int(round(end_ms))
            if e - t < 160:
                return False
            if not self.can_place(lane, t, e):
                return False
            note = {"id": self._next_id(), "timeMs": t, "lane": lane, "type": ntype, "endMs": e}
            self.lanes[lane].append((t, e, ntype, note))
            return True
        if not self.can_place(lane, t, t):
            return False
        note = {"id": self._next_id(), "timeMs": t, "lane": lane, "type": ntype}
        self.lanes[lane].append((t, t, ntype, note))
        return True

    def max_hold_end(self, lane: object, start_ms: int, desired_end_ms: int, min_gap: int = 48) -> int:
        cap = min(self.duration_ms - 100, int(round(desired_end_ms)))
        for s0, _, _, _ in self.lanes[lane]:
            if s0 > start_ms:
                cap = min(cap, s0 - min_gap)
        return cap

    def count_notes(self) -> int:
        return sum(len(items) for items in self.lanes.values())

    def export_notes(self) -> List[dict]:
        out: List[dict] = []
        for items in self.lanes.values():
            for _, _, _, note in items:
                out.append(note)
        out.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
        # 重排连续 id 保持整洁
        for idx, note in enumerate(out, 1):
            note["id"] = f"n{idx}"
        return out


def _build_grid_candidates(
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    sections: List[dict],
    phrases: List[dict],
    engine: str,
    allow_16th: bool,
) -> Tuple[List[dict], float, float]:
    rms = np.asarray(features.get("np_rms", features["rms"]), dtype=np.float32)
    perc_flux = np.asarray(features.get("np_perc_flux", features["novelty"]), dtype=np.float32)
    harm_flux = np.asarray(features.get("np_harm_flux", features["novelty"]), dtype=np.float32)
    harm_e = np.asarray(features.get("np_harm", features["mid"]), dtype=np.float32)
    perc_low = np.asarray(features.get("np_perc_low", features["onsetLow"]), dtype=np.float32)
    pitch = np.asarray(features.get("np_pitch", features["zcr"]), dtype=np.float32)

    active = np.where(rms > 0.075)[0]
    first_active = float(active[0] * hop_ms) if active.size else 800.0
    last_active = float(active[-1] * hop_ms) if active.size else duration_ms - 1000.0
    play_start_ms = max(1200.0, first_active + 120.0)
    play_end_ms = min(duration_ms - 950.0, last_active - 200.0)

    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0  # 16分音符网格

    def sec_at(t_ms: float) -> str:
        for sec in sections:
            if sec["startMs"] <= t_ms < sec["endMs"]:
                return sec["label"]
        return sections[-1]["label"] if sections else "verse"

    # 预建乐句索引便于快速查询
    p_idx = 0
    total_steps = int((play_end_ms - offset_ms) / step_ms)
    grid: List[dict] = []
    prev_sec = ""
    for s in range(max(0, total_steps + 1)):
        t_ms = offset_ms + s * step_ms
        if t_ms < play_start_ms or t_ms > play_end_ms:
            continue
        sub = s % 4
        if not allow_16th and sub in (1, 3):
            continue
        local_rms = _np_window_avg(rms, hop_ms, t_ms - 40, t_ms + 75)
        if local_rms < 0.055:
            continue

        sec_label = sec_at(t_ms)
        is_sec_head = sec_label != prev_sec
        prev_sec = sec_label

        while p_idx < len(phrases) and phrases[p_idx]["endMs"] < t_ms - 60:
            p_idx += 1
        in_phrase = False
        is_phrase_head = False
        if p_idx < len(phrases):
            ph = phrases[p_idx]
            if ph["startMs"] - 60 <= t_ms <= ph["endMs"] + 60:
                in_phrase = True
                if abs(t_ms - ph["startMs"]) <= step_ms * 1.1:
                    is_phrase_head = True

        pf = _np_window_max(perc_flux, hop_ms, t_ms - 32, t_ms + 32)
        hf = _np_window_max(harm_flux, hop_ms, t_ms - 32, t_ms + 32)
        he = _np_window_avg(harm_e, hop_ms, t_ms, t_ms + beat_ms * 0.45)
        pl = _np_window_max(perc_low, hop_ms, t_ms - 32, t_ms + 32)
        br = _np_window_avg(pitch, hop_ms, t_ms, t_ms + 90)

        beat_in_bar = (s // 4) % 4
        is_downbeat = (sub == 0 and beat_in_bar == 0)

        # 不同引擎使用不同权重驱动候选优先级
        if engine == "stft-hpss":
            base = 0.62 * pf + 0.25 * hf + 0.13 * pl
        elif engine == "lyrics-melody":
            base = 0.42 * hf + 0.36 * pf + 0.22 * he
            if in_phrase:
                base += 0.18
            if is_phrase_head:
                base += 0.32
        else:  # pattern-grammar
            base = 0.50 * pf + 0.30 * hf + 0.20 * local_rms

        # 段落与节拍锚点加成
        sec_boost = {
            "intro": -0.10,
            "verse": 0.0,
            "pre-chorus": 0.09,
            "chorus": 0.24,
            "bridge": -0.04,
            "outro": -0.12,
        }.get(sec_label, 0.0)
        beat_boost = 0.26 if is_downbeat else (0.14 if sub == 0 else (0.04 if sub == 2 else -0.16))
        if sec_label == "chorus" and sub in (1, 3):
            beat_boost += 0.07

        score = base + sec_boost + beat_boost
        tail_1 = _np_window_avg(rms, hop_ms, t_ms + beat_ms * 0.35, t_ms + beat_ms * 1.15)
        tail_2 = _np_window_avg(rms, hop_ms, t_ms + beat_ms * 1.15, t_ms + beat_ms * 1.95)
        grid.append({
            "s": s,
            "t": t_ms,
            "sub": sub,
            "is_downbeat": is_downbeat,
            "sec": sec_label,
            "is_sec_head": is_sec_head,
            "in_phrase": in_phrase,
            "is_phrase_head": is_phrase_head,
            "score": score,
            "pf": pf,
            "hf": hf,
            "he": he,
            "pl": pl,
            "rms": local_rms,
            "br": br,
            "tail_1": tail_1,
            "tail_2": tail_2,
        })
    return grid, play_start_ms, play_end_ms


def _render_chart_pass(
    grid: List[dict],
    threshold: float,
    mode: str,
    difficulty: str,
    engine: str,
    bpm: float,
    duration_ms: int,
    features: dict,
    hop_ms: float,
    phrases: List[dict],
    play_start_ms: float,
    play_end_ms: float,
) -> NoteTimeline:
    prof = DIFFICULTY_PROFILES[difficulty]
    tl = NoteTimeline(mode, duration_ms)
    lc = tl.lane_count
    half = lc // 2
    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0

    last_lane = 0
    last_t = -99999.0
    last_side_t = -99999.0
    last_chord_t = -99999.0
    last_crit_t = -99999.0
    last_catch_t = -99999.0
    side_toggle = 0
    stair_dir = 1
    hand_bal = 0  # 左手加 1，右手减 1

    # 舒适手型模板
    if lc == 4:
        chord_pairs = [(0, 3), (1, 2), (0, 2), (1, 3)]
        motifs = [[0, 1, 2, 3], [3, 2, 1, 0], [0, 2, 1, 3], [1, 3, 2, 0]]
    else:
        chord_pairs = [(0, 5), (1, 4), (2, 3), (0, 3), (2, 5), (1, 3)]
        motifs = [
            [0, 1, 2, 3, 4, 5],
            [5, 4, 3, 2, 1, 0],
            [0, 2, 1, 3, 5, 4],
            [2, 4, 3, 1, 0, 5],
        ]
    motif_idx = 0
    motif_pos = 0
    chord_idx = 0
    active_catch_chain_left = 0
    catch_dir = 1
    side_busy_until = {"L": -99999.0, "R": -99999.0}

    min_note_gap = beat_ms * (0.46 if difficulty == "NORMAL" else (0.24 if difficulty == "HARD" else 0.22))

    def pick_main_lane(cand: dict, force_free_near: Optional[int] = None) -> Optional[int]:
        nonlocal stair_dir, motif_idx, motif_pos, hand_bal
        t_ms = int(round(cand["t"]))
        raw = int(round(cand["br"] * (lc - 1)))
        if force_free_near is not None:
            raw = force_free_near

        if engine == "pattern-grammar":
            motif = motifs[motif_idx % len(motifs)]
            lane = motif[motif_pos % len(motif)]
            motif_pos += 1
            if motif_pos >= len(motif):
                motif_pos = 0
                motif_idx += 1
            # 平衡双手负担
            if abs(hand_bal) >= 3:
                target_side = range(half, lc) if hand_bal > 0 else range(0, half)
                lane = min(target_side, key=lambda ln: abs(ln - raw))
        elif engine == "stft-hpss":
            if cand["sec"] == "chorus" and (cand["t"] - last_t) <= beat_ms * 0.56:
                lane = (last_lane + stair_dir) % lc
                if lane == 0:
                    stair_dir = 1
                elif lane == lc - 1:
                    stair_dir = -1
            else:
                lane = raw
        else:  # lyrics-melody
            if cand["in_phrase"]:
                delta = 1 if cand["br"] >= 0.5 else -1
                lane = (last_lane + delta) % lc
            else:
                lane = raw

        # 防纵连 (jack)
        if lane == last_lane and (cand["t"] - last_t) < max(360.0, beat_ms * 0.85):
            lane = (lane + (1 if lane < half else -1)) % lc

        if not tl.can_place(lane, t_ms, t_ms):
            free = [i for i in range(lc) if tl.can_place(i, t_ms, t_ms)]
            if not free:
                return None
            lane = min(free, key=lambda i: abs(i - raw))

        hand_bal += 1 if lane < half else -1
        hand_bal = max(-5, min(5, hand_bal))
        return lane

    for cand in grid:
        t_ms = int(round(cand["t"]))
        if cand["score"] < threshold and not (cand["is_downbeat"] and cand["sec"] in ("chorus", "pre-chorus") and difficulty != "NORMAL"):
            continue
        if cand["t"] - last_t < min_note_gap:
            continue

        sec = cand["sec"]

        # 侧轨 / side_hold 安排（段落切换、乐句起音或副歌强重拍）
        side_cooldown = 2800.0 if difficulty == "NORMAL" else (2400.0 if difficulty == "HARD" else 2000.0)
        want_side = (
            (cand["is_sec_head"] and sec in ("chorus", "pre-chorus", "bridge"))
            or (cand["is_phrase_head"] and engine == "lyrics-melody" and sec in ("chorus", "pre-chorus"))
            or (sec == "chorus" and cand["is_downbeat"] and cand["pl"] > 0.36)
        )
        if want_side and cand["t"] - last_side_t >= side_cooldown:
            sl = "L" if side_toggle % 2 == 0 else "R"
            side_toggle += 1
            if t_ms > side_busy_until[sl] + 100:
                if prof["allow_side_hold"] and cand["tail_1"] >= max(0.16, cand["rms"] * 0.65) and (
                    cand["is_sec_head"] or cand["is_phrase_head"] or sec == "chorus"
                ):
                    beats_len = 2 if (cand["he"] > 0.35 or sec in ("chorus", "bridge")) else 1
                    end_cand = min(play_end_ms, t_ms + beats_len * beat_ms - step_ms * 0.4)
                    if tl.add(sl, t_ms, "side_hold", end_cand):
                        side_busy_until[sl] = end_cand
                        last_side_t = cand["t"]
                elif prof["allow_critical"] and sec == "chorus" and cand["is_downbeat"] and cand["t"] - last_crit_t >= 2600:
                    if tl.add(sl, t_ms, "critical"):
                        side_busy_until[sl] = t_ms + 60
                        last_side_t = cand["t"]
                        last_crit_t = cand["t"]
                else:
                    if tl.add(sl, t_ms, "side"):
                        side_busy_until[sl] = t_ms + 60
                        last_side_t = cand["t"]

        # 处理进行中的 catch 滑键链（HARD/MAXIMUM）
        if active_catch_chain_left > 0 and prof["allow_catch"]:
            next_lane = last_lane + catch_dir
            if next_lane < 0 or next_lane >= lc:
                catch_dir = -catch_dir
                next_lane = last_lane + catch_dir
            if tl.can_place(next_lane, t_ms, t_ms) and (cand["t"] - last_t) <= 215.0:
                if tl.add(next_lane, t_ms, "catch"):
                    last_lane = next_lane
                    last_t = cand["t"]
                    active_catch_chain_left -= 1
                    continue
            active_catch_chain_left = 0

        lane = pick_main_lane(cand)
        if lane is None:
            continue

        # 触发 catch 滑奏起点（用独立冷却避免 16 分密集段失活或泛滥）
        catch_cd = 2800.0 if difficulty == "HARD" else 2200.0
        want_catch = (
            prof["allow_catch"]
            and sec in ("chorus", "pre-chorus", "bridge")
            and cand["t"] - last_catch_t >= catch_cd
            and (
                (engine == "stft-hpss" and cand["hf"] > 0.22 and cand["he"] > 0.22)
                or (engine == "lyrics-melody" and (cand["in_phrase"] or sec == "chorus") and cand["sub"] in (0, 2))
                or (engine == "pattern-grammar" and cand["sub"] in (0, 2))
            )
        )
        if want_catch:
            if tl.add(lane, t_ms, "catch"):
                last_lane = lane
                last_t = cand["t"]
                last_catch_t = cand["t"]
                active_catch_chain_left = 2 if difficulty == "HARD" else 3
                catch_dir = 1 if lane < half else -1
                continue

        # Hold 长按音符
        want_hold = (
            (cand["sub"] == 0 and sec in ("intro", "verse", "bridge", "outro"))
            or (cand["is_downbeat"] and sec == "pre-chorus")
            or (engine == "lyrics-melody" and cand["in_phrase"] and cand["he"] > 0.38 and cand["sub"] == 0)
        )
        if want_hold and cand["tail_1"] >= max(0.16, cand["rms"] * 0.68):
            beats_len = 2 if (cand["tail_2"] >= cand["rms"] * 0.64 and sec in ("intro", "bridge", "outro")) else 1
            desired_end = min(play_end_ms, t_ms + beats_len * beat_ms - step_ms * 0.5)
            end_ms = tl.max_hold_end(lane, t_ms, desired_end)
            if end_ms - t_ms >= max(200, beat_ms * 0.6) and tl.add(lane, t_ms, "hold", end_ms):
                last_lane = lane
                last_t = cand["t"]
                continue

        # 副歌 / 乐句强重音触发 critical 或对称双押
        chord_cd = beat_ms * (1.8 if difficulty == "HARD" else 1.2)
        if prof["allow_chords"] and cand["sub"] in (0, 2) and sec in ("chorus", "pre-chorus") and cand["t"] - last_chord_t >= chord_cd:
            if cand["is_downbeat"] or (cand["pf"] > 0.32 and cand["pl"] > 0.30) or (difficulty == "MAXIMUM" and cand["sub"] == 0):
                pair = chord_pairs[chord_idx % len(chord_pairs)]
                chord_idx += 1
                if all(tl.can_place(ln, t_ms, t_ms) for ln in pair):
                    make_crit = (
                        prof["allow_critical"]
                        and (cand["is_downbeat"] or cand["is_phrase_head"] or cand["pf"] > 0.48)
                        and cand["t"] - last_crit_t >= 2000
                    )
                    placed_any = False
                    for k, ln in enumerate(pair):
                        nt = "critical" if (make_crit and k == 0) else "tap"
                        if tl.add(ln, t_ms, nt):
                            placed_any = True
                    if placed_any:
                        last_lane = pair[-1]
                        last_chord_t = cand["t"]
                        last_t = cand["t"]
                        if make_crit:
                            last_crit_t = cand["t"]
                        continue

        # 单键 critical（重音爆发）或常规 tap
        if prof["allow_critical"] and (cand["is_downbeat"] or cand["is_sec_head"] or cand["pf"] > 0.56) and cand["t"] - last_crit_t >= 2200:
            if tl.add(lane, t_ms, "critical"):
                last_lane = lane
                last_t = cand["t"]
                last_crit_t = cand["t"]
                continue

        if tl.add(lane, t_ms, "tap"):
            last_lane = lane
            last_t = cand["t"]

    return tl


def _make_comment(engine: str, difficulty: str, mode: str, song_name: str, phrases_count: int) -> str:
    eng_label = {
        "stft-hpss": "STFT 谐波/打击乐分离",
        "lyrics-melody": f"实测人声乐句引导（{phrases_count} 句）" if phrases_count else "谐波乐句轮廓引导",
        "pattern-grammar": "舒适手型语法编排",
    }.get(engine, engine)
    if difficulty == "NORMAL":
        feat = "以 Tap / Hold / Side 为主，节拍平稳适合入门与熟悉旋律"
    elif difficulty == "HARD":
        feat = "融入顺滑 Catch 滑键阶梯、Side Hold 飞翼长按与副歌 Critical 重音"
    else:
        feat = "包含 16 分复合交互、双押切分、Side Hold 锁手、Catch 刮奏与 Critical 爆发"
    return f"《{song_name}》{mode} {difficulty}（{eng_label}）：{feat}。"


def generate_chart_v2(
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    mode: str,
    difficulty: str,
    level: int,
    sections: List[dict],
    phrases: List[dict],
    engine: str,
    song_name: str,
) -> Tuple[List[dict], float, str]:
    """根据引擎、模式与难度自适应校准密度并生成 Schema v2 音符列表。"""
    diff = difficulty.upper()
    if diff not in DIFFICULTY_PROFILES:
        raise ValueError(f"不支持的难度: {difficulty}")
    prof = DIFFICULTY_PROFILES[diff]
    nps_lo, target_nps, nps_hi = _target_nps_for(diff, level)
    dur_sec = max(10.0, duration_ms / 1000.0)

    grid, play_start_ms, play_end_ms = _build_grid_candidates(
        features, hop_ms, bpm, offset_ms, duration_ms, sections, phrases, engine, prof["allow_16th"]
    )
    if not grid:
        return [], float(level), _make_comment(engine, diff, mode, song_name, len(phrases))

    scores = np.array([g["score"] for g in grid], dtype=np.float32)
    # 最多 6 次二分调整百分位阈值，精准命中难度 NPS 区间
    q_lo, q_hi = 0.0, 96.0
    best_tl: Optional[NoteTimeline] = None
    best_err = 9999.0
    for _ in range(6):
        q_mid = 0.5 * (q_lo + q_hi)
        thresh = float(np.percentile(scores, q_mid))
        tl = _render_chart_pass(
            grid, thresh, mode, diff, engine, bpm, duration_ms,
            features, hop_ms, phrases, play_start_ms, play_end_ms,
        )
        nps = tl.count_notes() / dur_sec
        err = abs(nps - target_nps)
        if err < best_err:
            best_err = err
            best_tl = tl
        if nps_lo + 0.08 <= nps <= nps_hi - 0.08:
            best_tl = tl
            break
        if nps > target_nps:
            # 音符太多 -> 提高阈值
            q_lo = q_mid
        else:
            # 音符太少 -> 降低阈值
            q_hi = q_mid

    assert best_tl is not None
    notes = best_tl.export_notes()
    actual_nps = len(notes) / dur_sec
    constant = _compute_constant(diff, level, actual_nps)
    comment = _make_comment(engine, diff, mode, song_name, len(phrases))
    return notes, constant, comment
