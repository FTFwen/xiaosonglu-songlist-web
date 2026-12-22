#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl v0.3 多策略谱面生成引擎（NumPy STFT-HPSS / 歌词旋律引导 / 手型语法编排）

兼容 Python 3.8 + NumPy 1.24+，产出严格无重叠的 Schema v2 JSON 谱面。
"""

from __future__ import annotations

import json
import math
import random
import wave
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np

ENGINE_CHOICES = ("stft-hpss", "lyrics-melody", "pattern-grammar", "deemo-cytus-m8")

VALID_NOTE_TYPES = ("tap", "hold", "side", "side_hold", "catch", "critical")
TYPE_TO_CODE: Dict[str, int] = {
    "tap": 0,
    "hold": 1,
    "side": 2,
    "side_hold": 3,
    "catch": 4,
    "critical": 5,
}
CODE_TO_TYPE: Dict[int, str] = {v: k for k, v in TYPE_TO_CODE.items()}


def pack_notes_compact(notes: List[dict]) -> List[list]:
    """将标准音符数组压缩为元组数组 [timeMs, lane, typeCode, endMsOr0, spanOr1]。"""
    out: List[list] = []
    for n in notes:
        ntype = n.get("type", "tap")
        code = TYPE_TO_CODE[ntype]
        end_ms = int(n["endMs"]) if ntype in ("hold", "side_hold") else 0
        span = int(n.get("span") or 1)
        out.append([int(n["timeMs"]), n["lane"], code, end_ms, span])
    return out


def unpack_notes_compact(compact: List[list]) -> List[dict]:
    """还原 notesCompact 元组数组为标准音符字典数组。"""
    out: List[dict] = []
    for idx, item in enumerate(compact, 1):
        t_ms, lane, code = int(item[0]), item[1], int(item[2])
        end_ms = int(item[3]) if len(item) > 3 else 0
        span = int(item[4]) if len(item) > 4 else 1
        ntype = CODE_TO_TYPE[code]
        note: dict = {"id": f"n{idx}", "timeMs": t_ms, "lane": lane, "type": ntype}
        if ntype in ("hold", "side_hold"):
            note["endMs"] = end_ms
        if span > 1:
            note["span"] = span
        out.append(note)
    return out


def check_m8_max_hands(notes: List[dict]) -> int:
    """计算 M8 任意时刻同时在线手指数峰值（与 JS validateChart 口径完全一致）。

    规则：
    - hold 在 [timeMs, endMs] 期间占 1 指；
    - 点状音符在 [timeMs, timeMs] 占 1 指；
    - 连续相邻 catch（0 <= dt <= 240ms 且轨距 <= 2）并入同一滑链只计 1 指；
    - 同毫秒同时触发音符数 + 活跃长条数即为该时刻占手数。
    """
    if not notes:
        return 0
    sorted_notes = sorted(notes, key=lambda x: (int(x["timeMs"]), int(x["lane"])))
    holds: List[Tuple[int, int]] = []
    # 先把 catch 合并为滑链区间
    last_catch: Optional[Tuple[int, int, int]] = None  # (chain_idx, t_ms, center_lane)
    catch_chains: List[Tuple[int, int]] = []
    point_events: Dict[int, int] = {}

    for n in sorted_notes:
        t = int(n["timeMs"])
        ln = int(n["lane"])
        span = int(n.get("span") or 1)
        nt = n.get("type", "tap")
        if nt == "hold":
            holds.append((t, int(n["endMs"])))
            point_events[t] = point_events.get(t, 0) + 1
        elif nt == "catch":
            center = ln + (span - 1) * 0.5
            if last_catch is not None:
                cidx, pt, pln = last_catch
                if 0 <= (t - pt) <= 240 and abs(center - pln) <= 2.0 + 1e-6:
                    cs, _ = catch_chains[cidx]
                    catch_chains[cidx] = (cs, t)
                    last_catch = (cidx, t, center)
                    continue
            cidx = len(catch_chains)
            catch_chains.append((t, t))
            last_catch = (cidx, t, center)
        else:
            point_events[t] = point_events.get(t, 0) + 1

    max_h = 0
    # 扫描所有关键时刻（音符起始与滑链起止）
    check_times = set(point_events.keys())
    for cs, ce in catch_chains:
        check_times.add(cs)
        check_times.add(ce)

    for t in check_times:
        # 活跃 hold（若自身 start==t 已计入 point_events，避免重复计入）
        active_holds = sum(1 for hs, he in holds if hs < t <= he)
        active_chains = sum(1 for cs, ce in catch_chains if cs <= t <= ce)
        pts = point_events.get(t, 0)
        total = active_holds + active_chains + pts
        if total > max_h:
            max_h = total
    return max_h

# 难度分段目标 NPS 范围与 Hold 预算（参考 DJMax / Project SEKAI / Phigros / Deemo）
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
        "max_hold_ratio": 0.11,
        "hold_cooldown_beats": 3.0,
    },
    "HARD": {
        "short": "hard",
        "level_range": (7, 10),
        "nps_range": (3.5, 5.4),
        "allow_catch": False,
        "allow_side_hold": True,
        "allow_critical": True,
        "allow_16th": True,
        "allow_chords": True,
        "max_hold_ratio": 0.14,
        "hold_cooldown_beats": 2.0,
    },
    "MAXIMUM": {
        "short": "maximum",
        "level_range": (11, 12),
        "nps_range": (5.5, 7.8),
        "allow_catch": False,
        "allow_side_hold": True,
        "allow_critical": True,
        "allow_16th": True,
        "allow_chords": True,
        "max_hold_ratio": 0.17,
        "hold_cooldown_beats": 1.5,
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
    # STFT Hann 窗（n_fft=1024, hop=512）帧中心位于 i*hop + hop，需扣除半窗中心偏移避免谱面系统偏早
    half_win_ms = hop_ms
    xs = np.arange(nov.size, dtype=np.float64)
    for off in np.arange(0.0, beat_ms, 2.0):
        idx_f = np.maximum(0.0, (beat_grid + off - half_win_ms) / hop_ms)
        valid = idx_f < (nov.size - 1)
        idx_v = idx_f[valid]
        s = float(np.sum(np.interp(idx_v, xs, nov)))
        half_f = np.maximum(0.0, (beat_grid[valid] + off + beat_ms * 0.5 - half_win_ms) / hop_ms)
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


SECTION_DENSITY_WEIGHT: Dict[str, float] = {
    "intro": 0.55,
    "verse": 0.72,
    "pre-chorus": 0.88,
    "chorus": 1.18,
    "bridge": 0.60,
    "outro": 0.50,
}

PHRASE_ARCHETYPES: Tuple[str, ...] = (
    "hand_alt_anchor",
    "jumpstream",
    "broken_chord",
    "ln_counter",
    "short_trill",
    "accent_chord_syncopation",
)


def _detect_rest_windows(
    rms: np.ndarray,
    perc_flux: np.ndarray,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    sections: List[dict],
) -> List[Tuple[float, float, str]]:
    """识别真实休息段、副歌前 Anticipation 气口与 8 小节乐句尾呼吸窗口。"""
    beat_ms = 60000.0 / bpm
    n_beats = max(1, int((duration_ms - offset_ms) / beat_ms))
    beat_rms = np.array(
        [_np_window_avg(rms, hop_ms, offset_ms + b * beat_ms, offset_ms + (b + 1) * beat_ms) for b in range(n_beats)],
        dtype=np.float32,
    )
    beat_flux = np.array(
        [_np_window_avg(perc_flux, hop_ms, offset_ms + b * beat_ms, offset_ms + (b + 1) * beat_ms) for b in range(n_beats)],
        dtype=np.float32,
    )
    active_rms = beat_rms[beat_rms > 0.03]
    active_flux = beat_flux[beat_flux > 0.02]
    med_rms = float(np.median(active_rms)) if active_rms.size else 0.25
    med_flux = float(np.median(active_flux)) if active_flux.size else 0.15

    windows: List[Tuple[float, float, str]] = []

    # 1) 连续 >= 2 拍低能量或低起音 flux -> 清空杂音 tap（保留可选单颗 LN 头）
    low_mask = (beat_rms < 0.42 * med_rms) | (beat_flux < 0.35 * med_flux)
    run_start = -1
    for b in range(n_beats):
        if low_mask[b]:
            if run_start < 0:
                run_start = b
        else:
            if run_start >= 0 and (b - run_start) >= 2:
                windows.append((offset_ms + run_start * beat_ms, offset_ms + b * beat_ms, "low_energy"))
            run_start = -1
    if run_start >= 0 and (n_beats - run_start) >= 2:
        windows.append((offset_ms + run_start * beat_ms, offset_ms + n_beats * beat_ms, "low_energy"))

    # 2) 副歌前 Anticipation 呼吸空拍（1.0 ~ 1.5 拍，制造副歌爆发对比）
    for sec in sections:
        if sec["label"] == "chorus" and sec["startMs"] > 2500:
            w_end = float(sec["startMs"]) - beat_ms * 0.10
            w_start = max(1200.0, float(sec["startMs"]) - beat_ms * 1.25)
            windows.append((w_start, w_end, "anticipation"))

    # 3) 每 8 小节（32 拍）乐句尾留 0.8 ~ 1.2 拍呼吸气口
    for b in range(31, n_beats - 2, 32):
        t_center = offset_ms + b * beat_ms
        # 确保不要砍在副歌正中，而是在段落或乐句自然换气处留白
        in_chorus = any(s["label"] == "chorus" and s["startMs"] + beat_ms * 2 < t_center < s["endMs"] - beat_ms * 2 for s in sections)
        if not in_chorus:
            windows.append((t_center - beat_ms * 0.35, t_center + beat_ms * 0.75, "breath"))
    return windows


def _rest_kind_at(windows: List[Tuple[float, float, str]], t_ms: float) -> str:
    for ws, we, kind in windows:
        if ws <= t_ms <= we:
            return kind
    return ""


def _plan_phrase_patterns(
    sections: List[dict],
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    mode: str,
    seed: int,
    allow_ln_counter: bool = True,
) -> List[Tuple[float, float, str]]:
    """按 2~4 小节规划不相邻重复的多样化 osu!mania Ranked 手型原型。"""
    rng = random.Random(seed)
    beat_ms = 60000.0 / bpm
    phrase_ms = beat_ms * 8.0  # 2 小节一个原型窗口
    plan: List[Tuple[float, float, str]] = []
    prev_arch = ""
    t = max(0.0, offset_ms)
    while t < duration_ms:
        t_end = t + phrase_ms
        sec_label = "verse"
        for sec in sections:
            if sec["startMs"] <= t + phrase_ms * 0.5 < sec["endMs"]:
                sec_label = sec["label"]
                break
        if sec_label == "chorus":
            pool = ["jumpstream", "hand_alt_anchor", "accent_chord_syncopation", "broken_chord", "short_trill"]
        elif sec_label == "pre-chorus":
            pool = ["broken_chord", "hand_alt_anchor", "accent_chord_syncopation"] + (["ln_counter"] if allow_ln_counter else [])
        elif sec_label == "bridge":
            pool = (["ln_counter"] if allow_ln_counter else []) + ["broken_chord", "hand_alt_anchor"]
        elif sec_label in ("intro", "outro"):
            pool = (["ln_counter"] if allow_ln_counter else []) + ["broken_chord", "accent_chord_syncopation"]
        else:
            pool = ["hand_alt_anchor", "broken_chord", "short_trill", "jumpstream"] + (["ln_counter"] if allow_ln_counter else [])
        choices = [a for a in pool if a != prev_arch] or pool
        arch = rng.choice(choices)
        plan.append((t, t_end, arch))
        prev_arch = arch
        t = t_end
    return plan


def _archetype_at(plan: List[Tuple[float, float, str]], t_ms: float) -> str:
    for ps, pe, arch in plan:
        if ps <= t_ms < pe:
            return arch
    return "hand_alt_anchor"


class _AntiDnaState:
    """硬性反 DNA 螺旋与 4-gram 反重复守卫，同时维护左右手均衡。"""

    def __init__(self, lane_count: int, seed: int) -> None:
        self.lc = lane_count
        self.half = lane_count // 2
        self.rng = random.Random(seed)
        self.prev_lane: Optional[int] = None
        self.prev_t: float = -99999.0
        self.dna_run: int = 0
        self.last_dir: int = 0
        self.same_dir_run: int = 0
        self.hist: List[int] = []
        self.recent_4grams: List[Tuple[int, int, int, int]] = []
        self.left_cnt: int = 0
        self.right_cnt: int = 0

    def record(self, lane: int, t_ms: float) -> None:
        if self.prev_lane is not None:
            dt = t_ms - self.prev_t
            dl = lane - self.prev_lane
            if 0 < dt <= 450.0 and abs(dl) == 1:
                self.dna_run += 1
                d = 1 if dl > 0 else -1
                if d == self.last_dir:
                    self.same_dir_run += 1
                else:
                    self.last_dir = d
                    self.same_dir_run = 1
            elif dt == 0:
                pass
            else:
                self.dna_run = 1
                self.last_dir = 0
                self.same_dir_run = 0
        else:
            self.dna_run = 1
            self.last_dir = 0
            self.same_dir_run = 0
        self.prev_lane = lane
        self.prev_t = t_ms
        if len(self.hist) >= 3:
            g4 = (self.hist[-3], self.hist[-2], self.hist[-1], lane)
            self.recent_4grams.append(g4)
            if len(self.recent_4grams) > 40:
                self.recent_4grams.pop(0)
        self.hist.append(lane)
        if len(self.hist) > 16:
            self.hist.pop(0)
        if lane < self.half:
            self.left_cnt += 1
        else:
            self.right_cnt += 1

    def pick_lane(
        self,
        candidates: List[int],
        t_ms: float,
        preferred: Optional[int],
        beat_ms: float,
        forbid_adjacent: bool = False,
    ) -> Optional[int]:
        if not candidates:
            return None
        must_avoid_adj = forbid_adjacent
        if self.prev_lane is not None and 0 < (t_ms - self.prev_t) <= 450.0:
            if self.dna_run >= 3 or self.same_dir_run >= 2:
                must_avoid_adj = True

        pool = candidates
        if must_avoid_adj and self.prev_lane is not None:
            non_adj = [ln for ln in candidates if abs(ln - self.prev_lane) != 1]
            if non_adj:
                pool = non_adj

        # 防 jack：避免同轨短时连打
        if self.prev_lane is not None and (t_ms - self.prev_t) < max(340.0, beat_ms * 0.78):
            non_same = [ln for ln in pool if ln != self.prev_lane]
            if non_same:
                pool = non_same

        best_lane = pool[0]
        best_score = -1e9
        bal = self.left_cnt - self.right_cnt  # >0 说明左手偏多
        h = self.hist
        tail4 = tuple(h[-4:]) if len(h) >= 4 else None
        prev4 = tuple(h[-8:-4]) if len(h) >= 8 else None

        for ln in pool:
            score = self.rng.uniform(-0.35, 0.35)
            if preferred is not None:
                if ln == preferred:
                    score += 1.4
                else:
                    score -= 0.12 * abs(ln - preferred)
            if self.prev_lane is not None:
                dl = abs(ln - self.prev_lane)
                if dl == 0:
                    score -= 3.5
                elif dl == 1:
                    score -= 1.25  # 温和偏置跨轨跳指
                elif dl >= 2:
                    score += 0.75
            # 4-gram 反重复惩罚
            if len(h) >= 3:
                g4 = (h[-3], h[-2], h[-1], ln)
                if tail4 is not None and g4 == tail4:
                    score -= 7.5
                if prev4 is not None and g4 == prev4:
                    score -= 5.5
                occ = self.recent_4grams.count(g4)
                if occ > 0:
                    score -= 2.2 * min(4, occ)
            # 3-gram 反重复惩罚
            if len(h) >= 2:
                g3 = (h[-2], h[-1], ln)
                for i in range(max(0, len(h) - 9), max(0, len(h) - 2)):
                    if (h[i], h[i + 1], h[i + 2]) == g3:
                        score -= 1.4
            # 左右手均衡拉回（目标 42%~58%）
            is_left = ln < self.half
            if bal >= 3 and is_left:
                score -= min(3.2, 0.45 * bal)
            elif bal <= -3 and not is_left:
                score -= min(3.2, 0.45 * (-bal))
            elif (bal >= 1 and not is_left) or (bal <= -1 and is_left):
                score += 0.4

            if score > best_score:
                best_score = score
                best_lane = ln
        return best_lane


def _enforce_anti_dna_pc(notes: List[dict], mode: str) -> List[dict]:
    """最终硬性安全网：确保主轨连续相邻(|Δlane|==1, dt<=450ms)永远 <= 4（dna_ge6 == 0）。"""
    lc = 6 if mode == "6B" else 4
    notes.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
    for _pass in range(2):
        main_idx = [i for i, n in enumerate(notes) if isinstance(n.get("lane"), int)]
        if len(main_idx) < 4:
            return notes
        busy: Dict[int, List[Tuple[int, int]]] = {ln: [] for ln in range(lc)}
        for i in main_idx:
            n = notes[i]
            t = int(n["timeMs"])
            e = int(n["endMs"]) if n.get("type") == "hold" else t
            busy[int(n["lane"])].append((t, e))

        def free_excluding(ln: int, t: int, e: int, min_gap: int = 38) -> bool:
            for s0, e0 in busy[ln]:
                if not (e + min_gap <= s0 or t >= e0 + min_gap):
                    return False
            return True

        changed = False
        cur_run = 1
        prev_lane = int(notes[main_idx[0]]["lane"])
        prev_t = int(notes[main_idx[0]]["timeMs"])
        for k in range(1, len(main_idx)):
            idx = main_idx[k]
            n = notes[idx]
            t = int(n["timeMs"])
            ln = int(n["lane"])
            dt = t - prev_t
            if dt == 0:
                prev_lane = ln
                prev_t = t
                continue
            if 0 < dt <= 450 and abs(ln - prev_lane) == 1:
                cur_run += 1
                if cur_run >= 3:
                    e = int(n["endMs"]) if n.get("type") == "hold" else t
                    alts = [c for c in range(lc) if abs(c - prev_lane) != 1 and c != ln and free_excluding(c, t, e)]
                    if alts:
                        new_ln = max(alts, key=lambda c: abs(c - prev_lane))
                        busy[ln] = [(s0, e0) for (s0, e0) in busy[ln] if not (s0 == t and e0 == e)]
                        n["lane"] = new_ln
                        busy[new_ln].append((t, e))
                        ln = new_ln
                        cur_run = 1
                        changed = True
            else:
                cur_run = 1
            prev_lane = ln
            prev_t = t
        if not changed:
            break
    notes.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
    for idx, n in enumerate(notes, 1):
        n["id"] = f"n{idx}"
    return notes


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

    active = np.where(rms > 0.08)[0]
    first_active = float(active[0] * hop_ms) if active.size else 800.0
    last_active = float(active[-1] * hop_ms) if active.size else duration_ms - 1000.0
    play_start_ms = max(1200.0, first_active + 120.0)
    play_end_ms = min(duration_ms - 950.0, last_active - 200.0)

    rest_windows = _detect_rest_windows(rms, perc_flux, hop_ms, bpm, offset_ms, duration_ms, sections)
    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0  # 16分音符网格

    def sec_at(t_ms: float) -> str:
        for sec in sections:
            if sec["startMs"] <= t_ms < sec["endMs"]:
                return sec["label"]
        return sections[-1]["label"] if sections else "verse"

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
        if local_rms < 0.08:
            continue

        sec_label = sec_at(t_ms)
        is_sec_head = sec_label != prev_sec
        prev_sec = sec_label

        rest_kind = _rest_kind_at(rest_windows, t_ms)
        beat_in_bar = (s // 4) % 4
        is_downbeat = (sub == 0 and beat_in_bar == 0)

        # 休息段 / 副歌前 Anticipation 气口 / 乐句尾呼吸：清空杂音 tap（仅留强拍 LN 锚点）
        if rest_kind in ("anticipation", "breath"):
            continue
        if rest_kind == "low_energy" and not is_downbeat:
            continue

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

        if engine == "stft-hpss":
            base = 0.62 * pf + 0.25 * hf + 0.13 * pl
        elif engine == "lyrics-melody":
            base = 0.42 * hf + 0.36 * pf + 0.22 * he
            if in_phrase:
                base += 0.15
            if is_phrase_head:
                base += 0.28
        else:  # pattern-grammar
            base = 0.50 * pf + 0.30 * hf + 0.20 * local_rms

        # 段落密度对比权重：intro 0.55, verse 0.72, pre-chorus 0.88, chorus 1.18, bridge 0.60, outro 0.50
        dw = SECTION_DENSITY_WEIGHT.get(sec_label, 0.75)
        beat_boost = 0.24 if is_downbeat else (0.12 if sub == 0 else (0.04 if sub == 2 else -0.14))
        if sec_label == "chorus" and sub in (1, 3):
            beat_boost += 0.08
        score = base * dw + beat_boost + (dw - 0.75) * 0.48
        if rest_kind == "low_energy":
            score -= 0.12

        tail_1 = _np_window_avg(rms, hop_ms, t_ms + beat_ms * 0.35, t_ms + beat_ms * 1.15)
        tail_2 = _np_window_avg(rms, hop_ms, t_ms + beat_ms * 1.15, t_ms + beat_ms * 1.95)
        grid.append({
            "s": s,
            "t": t_ms,
            "sub": sub,
            "is_downbeat": is_downbeat,
            "sec": sec_label,
            "is_sec_head": is_sec_head,
            "rest_kind": rest_kind,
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
    sections: Optional[List[dict]] = None,
) -> NoteTimeline:
    prof = DIFFICULTY_PROFILES[difficulty]
    tl = NoteTimeline(mode, duration_ms)
    lc = tl.lane_count
    half = lc // 2
    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0

    # 用歌曲特征 + 引擎生成确定性种子
    seed = (duration_ms * 31 + len(grid) * 7 + (0 if mode == "4B" else 101) + hash(engine) % 997) & 0xFFFFFFFF
    anti = _AntiDnaState(lc, seed)
    phrase_plan = _plan_phrase_patterns(
        sections or [], bpm, grid[0]["t"] % beat_ms if grid else 0.0, duration_ms, mode, seed ^ 0x5A5A,
        allow_ln_counter=(difficulty != "NORMAL"),
    )

    last_t = -99999.0
    last_hold_t = -99999.0
    hold_count = 0
    max_hold_ratio = float(prof["max_hold_ratio"])
    hold_cd_beats = float(prof["hold_cooldown_beats"])
    last_side_t = -99999.0
    last_chord_t = -99999.0
    last_crit_t = -99999.0
    last_catch_t = -99999.0
    side_toggle = 0
    chord_idx = 0
    trill_left = 0
    trill_pair = (0, 2) if lc == 4 else (0, 3)
    trill_flip = 0
    catch_left = 0
    catch_step_dir = 2
    side_busy_until = {"L": -99999.0, "R": -99999.0}

    # 跨轨跳指交互模板（严格非相邻 DNA！）
    if lc == 4:
        alt_motifs = [[0, 2, 1, 3], [3, 1, 2, 0], [1, 3, 0, 2], [2, 0, 3, 1]]
        chord_pairs = [(0, 3), (0, 2), (1, 3), (1, 2)]
        # DJMax 经典双键同按 Hold 手型（优先 DF / JK 同手双押长条与对称双押）
        chord_hold_pairs = [(0, 1), (2, 3), (0, 3), (1, 2), (0, 2), (1, 3)]
        broken_pairs = [[0, 3, 1, 3], [3, 0, 2, 0], [0, 2, 0, 3], [3, 1, 3, 0]]
    else:
        alt_motifs = [[0, 3, 1, 4, 2, 5], [5, 2, 4, 1, 3, 0], [0, 4, 2, 5, 1, 3], [1, 5, 3, 0, 4, 2]]
        chord_pairs = [(0, 5), (0, 3), (2, 5), (1, 4), (1, 5), (0, 4)]
        chord_hold_pairs = [(0, 1), (4, 5), (1, 2), (3, 4), (0, 5), (1, 4), (2, 3)]
        broken_pairs = [[0, 4, 2, 5], [5, 1, 3, 0], [0, 3, 5, 2], [2, 5, 0, 3]]
    chord_hold_idx = seed % len(chord_hold_pairs)
    motif_pos = 0
    base_min_gap = beat_ms * (0.46 if difficulty == "NORMAL" else (0.24 if difficulty == "HARD" else 0.22))

    def choose_free_lane(cand: dict, preferred: Optional[int], forbid_adj: bool = False) -> Optional[int]:
        t_ms = int(round(cand["t"]))
        free = [i for i in range(lc) if tl.can_place(i, t_ms, t_ms)]
        if not free:
            return None
        return anti.pick_lane(free, cand["t"], preferred, beat_ms, forbid_adjacent=forbid_adj)

    def hold_budget_ok(cand: dict, sec: str) -> bool:
        cd_beats = 2.5 if (difficulty == "HARD" and sec == "bridge") else hold_cd_beats
        if (cand["t"] - last_hold_t) < beat_ms * cd_beats:
            return False
        total_so_far = tl.count_notes()
        return ((hold_count + 1) / max(8, total_so_far + 1)) <= max_hold_ratio

    for cand in grid:
        t_ms = int(round(cand["t"]))
        sec = cand["sec"]
        dw = SECTION_DENSITY_WEIGHT.get(sec, 0.75)

        if cand["rest_kind"] == "low_energy":
            # 低能量休息段最多放 1 个强拍锚点（有 Hold 预算时放 LN，否则干脆 tap）
            if cand["is_downbeat"] and cand["tail_1"] >= 0.08:
                lane = choose_free_lane(cand, int(round(cand["br"] * (lc - 1))))
                if lane is not None:
                    placed_hold = False
                    if hold_budget_ok(cand, sec) and (difficulty != "NORMAL" or (cand["tail_2"] >= max(0.24, cand["rms"] * 0.78) and cand["pf"] < 0.72)):
                        end_ms = tl.max_hold_end(lane, t_ms, min(play_end_ms, t_ms + beat_ms * 1.6))
                        if end_ms - t_ms >= 220 and tl.add(lane, t_ms, "hold", end_ms):
                            hold_count += 1
                            last_hold_t = cand["t"]
                            anti.record(lane, cand["t"])
                            last_t = cand["t"]
                            placed_hold = True
                    if not placed_hold and tl.add(lane, t_ms, "tap"):
                        anti.record(lane, cand["t"])
                        last_t = cand["t"]
            continue

        if cand["score"] < threshold and not (cand["is_downbeat"] and sec == "chorus"):
            continue
        sec_gap = base_min_gap / max(0.65, min(1.15, dw)) if difficulty == "NORMAL" else base_min_gap
        if cand["t"] - last_t < sec_gap:
            continue

        arch = _archetype_at(phrase_plan, cand["t"])

        # 独立左右外侧轨（side / side_hold）精简安排：干净利落，避免侧轨杂乱
        if difficulty == "NORMAL":
            side_cooldown = 5200.0
            want_side = (cand["is_sec_head"] and sec == "chorus") or (
                sec == "chorus" and cand["is_downbeat"] and cand["pl"] > 0.45
            )
        elif difficulty == "HARD":
            side_cooldown = 3600.0
            want_side = (cand["is_sec_head"] and sec in ("chorus", "pre-chorus", "bridge")) or (
                sec == "chorus" and cand["is_downbeat"] and cand["pl"] > 0.42
            )
        else:
            side_cooldown = 2800.0
            want_side = (
                (cand["is_sec_head"] and sec in ("chorus", "pre-chorus", "bridge"))
                or (cand["is_phrase_head"] and engine == "lyrics-melody" and sec in ("chorus", "pre-chorus"))
                or (sec == "chorus" and cand["is_downbeat"] and cand["pl"] > 0.38)
            )
        if want_side and cand["t"] - last_side_t >= side_cooldown:
            sl = "L" if side_toggle % 2 == 0 else "R"
            side_toggle += 1
            if t_ms > side_busy_until[sl] + 140:
                if prof["allow_side_hold"] and cand["tail_1"] >= max(0.20, cand["rms"] * 0.72) and (
                    cand["is_sec_head"] or (sec == "chorus" and cand["is_downbeat"])
                ):
                    beats_len = 2 if (cand["he"] > 0.42 and sec in ("chorus", "bridge")) else 1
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

        # 短 trill（最多 3 音），收尾必须跨轨跳跃！
        if trill_left > 0 and (cand["t"] - last_t) <= beat_ms * 0.56:
            pref = trill_pair[trill_flip % 2]
            trill_flip += 1
            lane = choose_free_lane(cand, pref, forbid_adj=(trill_left == 1))
            if lane is not None and tl.add(lane, t_ms, "tap"):
                anti.record(lane, cand["t"])
                last_t = cand["t"]
                trill_left -= 1
                continue
            trill_left = 0

        # 短 catch 弧线（<= 2~3 音，强制跨轨跳跃防止 DNA）
        if catch_left > 0 and prof["allow_catch"]:
            base_ln = anti.prev_lane if anti.prev_lane is not None else 0
            pref = (base_ln + catch_step_dir) % lc
            if abs(pref - base_ln) == 1 and catch_left == 1:
                pref = (base_ln + 2) % lc
            lane = choose_free_lane(cand, pref, forbid_adj=True)
            if lane is not None and (cand["t"] - last_t) <= 230.0 and tl.add(lane, t_ms, "catch"):
                anti.record(lane, cand["t"])
                last_t = cand["t"]
                catch_left -= 1
                continue
            catch_left = 0

        # 依据当前 2 小节 Ranked 手型原型给出首选轨道
        raw_pitch = int(round(cand["br"] * (lc - 1)))
        if arch == "hand_alt_anchor":
            seq = alt_motifs[(cand["s"] // 16) % len(alt_motifs)]
            preferred = seq[motif_pos % len(seq)]
            motif_pos += 1
        elif arch == "broken_chord":
            seq = broken_pairs[(cand["s"] // 16) % len(broken_pairs)]
            preferred = seq[motif_pos % len(seq)]
            motif_pos += 1
        elif arch == "ln_counter":
            # 与当前活跃长条异手分布
            preferred = (raw_pitch + half) % lc
        elif engine == "lyrics-melody" and cand["in_phrase"]:
            # 歌词旋律映射用跨度 >= 2 的温和跳跃替代连续 ±1 环绕
            preferred = raw_pitch if anti.prev_lane is None or abs(raw_pitch - anti.prev_lane) != 1 else (raw_pitch + 2) % lc
        else:
            preferred = raw_pitch

        # 触发短 catch 滑键（仅 HARD/MAXIMUM，<= 3 音）
        catch_cd = 3000.0 if difficulty == "HARD" else 2400.0
        if prof["allow_catch"] and sec in ("chorus", "pre-chorus", "bridge") and cand["t"] - last_catch_t >= catch_cd and cand["he"] > 0.24:
            lane = choose_free_lane(cand, preferred, forbid_adj=True)
            if lane is not None and tl.add(lane, t_ms, "catch"):
                anti.record(lane, cand["t"])
                last_t = cand["t"]
                last_catch_t = cand["t"]
                catch_left = 2
                catch_step_dir = 2 if lane < half else -2
                continue

        # 触发短 trill（最多 3 音且两端非相邻）
        if arch == "short_trill" and sec in ("chorus", "pre-chorus") and cand["sub"] in (0, 2) and (cand["t"] - last_t) >= beat_ms * 0.45 and difficulty != "NORMAL":
            trill_pair = (0, 2) if lc == 4 else ((0, 3) if motif_pos % 2 == 0 else (2, 5))
            if motif_pos % 2 == 1 and lc == 4:
                trill_pair = (1, 3)
            lane = choose_free_lane(cand, trill_pair[0], forbid_adj=True)
            if lane is not None and tl.add(lane, t_ms, "tap"):
                anti.record(lane, cand["t"])
                last_t = cand["t"]
                trill_left = 2
                trill_flip = 1
                continue

        # Hold 长按音符（严格按难度预算与冷却控制，避免长条粘手）
        if difficulty == "NORMAL":
            want_hold = (
                cand["sub"] == 0
                and sec in ("intro", "verse", "bridge", "outro", "pre-chorus")
                and cand["tail_1"] >= max(0.18, cand["rms"] * 0.72)
                and cand["pf"] < 0.78
            )
        elif difficulty == "HARD":
            want_hold = (
                cand["sub"] == 0
                and sec in ("intro", "verse", "bridge", "outro", "pre-chorus", "chorus")
                and cand["tail_1"] >= max(0.16, cand["rms"] * 0.68)
            )
        else:
            want_hold = (
                (arch == "ln_counter" and cand["sub"] in (0, 2))
                or (cand["sub"] == 0 and sec in ("intro", "verse", "bridge", "outro", "pre-chorus", "chorus"))
            ) and cand["tail_1"] >= max(0.15, cand["rms"] * 0.64)

        if want_hold and hold_budget_ok(cand, sec):
            beats_len = 2 if (cand["tail_2"] >= cand["rms"] * 0.66 and sec in ("intro", "bridge", "outro")) else 1
            desired_end = min(play_end_ms, t_ms + beats_len * beat_ms - step_ms * 0.5)
            # 优先尝试 DJMax 经典双键同按 Hold（如 DF / JK 同手双押长条及对称双押）
            total_so_far = tl.count_notes()
            can_chord_hold = (
                ((hold_count + 2) / max(8, total_so_far + 2)) <= max_hold_ratio
                and (sec in ("chorus", "pre-chorus", "bridge", "intro", "outro") or (cand["s"] // 16) % 2 == 0)
                and (chord_hold_idx % (3 if difficulty == "NORMAL" else 2) == 0)
            )
            placed_chord_hold = False
            if can_chord_hold:
                for offset in range(len(chord_hold_pairs)):
                    a_ln, b_ln = chord_hold_pairs[(chord_hold_idx + offset) % len(chord_hold_pairs)]
                    end_a = tl.max_hold_end(a_ln, t_ms, desired_end)
                    end_b = tl.max_hold_end(b_ln, t_ms, desired_end)
                    shared_end = min(end_a, end_b)
                    if shared_end - t_ms >= max(220, beat_ms * 0.65) and tl.can_place(a_ln, t_ms, shared_end) and tl.can_place(b_ln, t_ms, shared_end):
                        if tl.add(a_ln, t_ms, "hold", shared_end) and tl.add(b_ln, t_ms, "hold", shared_end):
                            hold_count += 2
                            last_hold_t = cand["t"]
                            anti.record(a_ln, cand["t"])
                            last_t = cand["t"]
                            chord_hold_idx = (chord_hold_idx + offset + 1) % len(chord_hold_pairs)
                            placed_chord_hold = True
                            break
            if placed_chord_hold:
                continue
            chord_hold_idx = (chord_hold_idx + 1) % len(chord_hold_pairs)

            lane = choose_free_lane(cand, preferred)
            if lane is not None:
                end_ms = tl.max_hold_end(lane, t_ms, desired_end)
                if end_ms - t_ms >= max(200, beat_ms * 0.6) and tl.add(lane, t_ms, "hold", end_ms):
                    hold_count += 1
                    last_hold_t = cand["t"]
                    anti.record(lane, cand["t"])
                    last_t = cand["t"]
                    continue

        # jumpstream / accent_chord_syncopation / 副歌重音双押
        chord_cd = beat_ms * (1.7 if difficulty == "HARD" else 1.15)
        want_chord = prof["allow_chords"] and cand["t"] - last_chord_t >= chord_cd and (
            (arch in ("jumpstream", "accent_chord_syncopation") and sec in ("chorus", "pre-chorus") and cand["sub"] in (0, 2))
            or (sec == "chorus" and (cand["is_downbeat"] or (cand["pf"] > 0.34 and cand["pl"] > 0.30)))
        )
        if want_chord:
            pair = chord_pairs[(chord_idx + (cand["s"] // 8)) % len(chord_pairs)]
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
                    anti.record(pair[-1], cand["t"])
                    last_chord_t = cand["t"]
                    last_t = cand["t"]
                    if make_crit:
                        last_crit_t = cand["t"]
                    continue

        # Critical 黄金重音
        lane = choose_free_lane(cand, preferred)
        if lane is None:
            continue
        if prof["allow_critical"] and (cand["is_downbeat"] or cand["is_sec_head"] or cand["pf"] > 0.56) and cand["t"] - last_crit_t >= 2200:
            if tl.add(lane, t_ms, "critical"):
                anti.record(lane, cand["t"])
                last_t = cand["t"]
                last_crit_t = cand["t"]
                continue

        if tl.add(lane, t_ms, "tap"):
            anti.record(lane, cand["t"])
            last_t = cand["t"]

    return tl


def _make_comment(engine: str, difficulty: str, mode: str, song_name: str, phrases_count: int) -> str:
    eng_label = {
        "stft-hpss": "STFT 谐波/打击乐分离",
        "lyrics-melody": f"实测人声乐句引导（{phrases_count} 句）" if phrases_count else "谐波乐句轮廓引导",
        "pattern-grammar": "舒适手型语法编排",
    }.get(engine, engine)
    if difficulty == "NORMAL":
        feat = "以 Tap / 双押 Hold / Side 为主，节拍平稳适合入门与熟悉旋律"
    elif difficulty == "HARD":
        feat = "融入双键同按长条（双押 Hold）、Side Hold 飞翼长按与副歌 Critical 重音"
    else:
        feat = "包含 16 分复合交互、双押切分、多键同按长条、Side Hold 锁手与 Critical 爆发"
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
            features, hop_ms, phrases, play_start_ms, play_end_ms, sections=sections,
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
    notes = _enforce_anti_dna_pc(best_tl.export_notes(), mode)
    actual_nps = len(notes) / dur_sec
    constant = _compute_constant(diff, level, actual_nps)
    comment = _make_comment(engine, diff, mode, song_name, len(phrases))
    return notes, constant, comment


# ==================== 手机端 Deemo × Cytus 横屏 8 轨引擎 ====================

M8_DIFF_PROFILES: Dict[str, dict] = {
    "NORMAL": {
        "short": "normal",
        "level_range": (5, 8),
        "nps_range": (2.8, 4.4),
        "allow_16th": False,
        "allow_chord": True,
        "allow_critical": True,
        "max_span": 2,
        "max_hold_ratio": 0.11,
        "hold_cooldown_beats": 3.0,
    },
    "HARD": {
        "short": "hard",
        "level_range": (9, 11),
        "nps_range": (4.6, 6.6),
        "allow_16th": True,
        "allow_chord": True,
        "allow_critical": True,
        "max_span": 3,
        "max_hold_ratio": 0.13,
        "hold_cooldown_beats": 2.0,
    },
    "MAXIMUM": {
        "short": "maximum",
        "level_range": (12, 14),
        "nps_range": (6.6, 8.8),
        "allow_16th": True,
        "allow_chord": True,
        "allow_critical": True,
        "max_span": 3,
        "max_hold_ratio": 0.16,
        "hold_cooldown_beats": 1.5,
    },
}


class M8Timeline:
    """严格保证 8 轨无重叠（按 [lane, lane+span-1]）与任意时刻同时在线手指数 <= 2。"""

    def __init__(self, duration_ms: int) -> None:
        self.duration_ms = duration_ms
        self.lane_intervals: List[List[Tuple[int, int]]] = [[] for _ in range(8)]
        self.holds: List[Tuple[int, int]] = []  # (start_ms, end_ms + 30 cushion)
        self.hold_halves: List[Tuple[int, int, int]] = []  # (start_ms, end_ms + 30, half: 0=L, 1=R)
        self.point_counts: Dict[int, int] = {}
        self.last_catch: Optional[Tuple[int, float, int]] = None  # (t_ms, center, chain_id)
        self.chains: List[Tuple[int, int]] = []
        self.notes: List[dict] = []
        self._seq = 1

    def _next_id(self) -> str:
        nid = f"m{self._seq}"
        self._seq += 1
        return nid

    def _interval_free(self, lane: int, span: int, s: int, e: int, min_gap: int = 42) -> bool:
        if lane < 0 or span < 1 or span > 3 or lane + span > 8:
            return False
        if s < 0 or e > self.duration_ms or e < s:
            return False
        for ln in range(lane, lane + span):
            for s0, e0 in self.lane_intervals[ln]:
                if not (e + min_gap <= s0 or s >= e0 + min_gap):
                    return False
        return True

    def _hands_at(self, t_ms: int) -> int:
        # 使用 +30ms 安全余量判定活跃长条，确保绝对不会贴边触发 JS 校验 > 2
        ah = sum(1 for hs, he in self.holds if hs <= t_ms <= he)
        ac = sum(1 for cs, ce in self.chains if cs <= t_ms <= ce)
        pt = self.point_counts.get(t_ms, 0)
        return ah + ac + pt

    def can_place_point(self, lane: int, span: int, t_ms: int, is_catch_cont: bool = False) -> bool:
        if not self._interval_free(lane, span, t_ms, t_ms):
            return False
        if is_catch_cont:
            return True
        return self._hands_at(t_ms) + 1 <= 2

    def can_place_hold(self, lane: int, span: int, s: int, e: int) -> bool:
        if e - s < 160:
            return False
        if not self._interval_free(lane, span, s, e):
            return False
        # 检查 hold 起止跨度内已有时刻都不会因新增此 hold 超过 2 指
        if self._hands_at(s) + 1 > 2:
            return False
        # 统计同时存在的其他 hold / point / catch 滑链
        for cs, ce in self.chains:
            if not (e + 30 < cs or s > ce):
                for t_chk in (cs, ce):
                    if s <= t_chk <= e + 30:
                        ah = sum(1 for hs, he in self.holds if hs <= t_chk <= he)
                        ac = sum(1 for c0, c1 in self.chains if c0 <= t_chk <= c1)
                        pt = self.point_counts.get(t_chk, 0)
                        if ah + 1 + ac + pt > 2:
                            return False
        for t in self.point_counts:
            if s <= t <= e + 30:
                ah = sum(1 for hs, he in self.holds if hs <= t <= he)
                ac = sum(1 for cs, ce in self.chains if cs <= t <= ce)
                if ah + 1 + ac + self.point_counts[t] > 2:
                    return False
        for hs, he in self.holds:
            if not (e + 30 < hs or s > he):
                # 仅在确实出现三指重叠时拒绝
                overlap_s = max(s, hs)
                overlap_e = min(e + 30, he)
                cnt = sum(1 for hs2, he2 in self.holds if hs2 <= overlap_s <= he2 or hs2 <= overlap_e <= he2)
                if cnt >= 2:
                    return False
        return True

    def add(self, lane: int, span: int, t_ms: int, ntype: str, end_ms: Optional[int] = None) -> bool:
        t = int(round(t_ms))
        if ntype == "hold":
            if end_ms is None:
                return False
            e = int(round(end_ms))
            if not self.can_place_hold(lane, span, t, e):
                return False
            note = {"id": self._next_id(), "timeMs": t, "lane": lane, "type": "hold", "endMs": e, "span": span}
            for ln in range(lane, lane + span):
                self.lane_intervals[ln].append((t, e))
            self.holds.append((t, e + 30))
            self.hold_halves.append((t, e + 30, 0 if (lane + (span - 1) * 0.5) < 4.0 else 1))
            self.notes.append(note)
            return True

        if ntype == "catch":
            center = lane + (span - 1) * 0.5
            is_cont = False
            cid = -1
            if self.last_catch is not None:
                pt, pc, prev_cid = self.last_catch
                if 0 < (t - pt) <= 220 and abs(center - pc) <= 2.0:
                    # 续接前一条滑链（严格检查无其他活跃滑链/超指）
                    ah = sum(1 for hs, he in self.holds if hs <= t <= he)
                    pt_cnt = self.point_counts.get(t, 0)
                    other_ac = sum(1 for i, (cs, ce) in enumerate(self.chains) if i != prev_cid and cs <= t <= ce)
                    if ah + other_ac + pt_cnt + 1 <= 2 and self._interval_free(lane, span, t, t):
                        is_cont = True
                        cid = prev_cid
            if not is_cont:
                if not self.can_place_point(lane, span, t):
                    return False
                cid = len(self.chains)
                self.chains.append((t, t))
            else:
                cs, _ = self.chains[cid]
                self.chains[cid] = (cs, t)
            self.last_catch = (t, center, cid)
            note = {"id": self._next_id(), "timeMs": t, "lane": lane, "type": "catch", "span": span}
            for ln in range(lane, lane + span):
                self.lane_intervals[ln].append((t, t))
            self.notes.append(note)
            return True

        # tap / critical
        if not self.can_place_point(lane, span, t):
            return False
        note = {"id": self._next_id(), "timeMs": t, "lane": lane, "type": ntype, "span": span}
        for ln in range(lane, lane + span):
            self.lane_intervals[ln].append((t, t))
        self.point_counts[t] = self.point_counts.get(t, 0) + 1
        self.notes.append(note)
        return True

    def max_hold_end(self, lane: int, span: int, start_ms: int, desired_end_ms: int, min_gap: int = 48) -> int:
        cap = min(self.duration_ms - 100, int(round(desired_end_ms)))
        for ln in range(lane, lane + span):
            for s0, _ in self.lane_intervals[ln]:
                if s0 > start_ms:
                    cap = min(cap, s0 - min_gap)
        return cap

    def export_notes(self) -> List[dict]:
        self.notes.sort(key=lambda n: (n["timeMs"], n["lane"]))
        for idx, n in enumerate(self.notes, 1):
            n["id"] = f"m{idx}"
        return self.notes


def _render_m8_pass(
    grid: List[dict],
    threshold: float,
    difficulty: str,
    bpm: float,
    duration_ms: int,
    play_end_ms: float,
    sections: Optional[List[dict]] = None,
) -> M8Timeline:
    prof = M8_DIFF_PROFILES[difficulty]
    tl = M8Timeline(duration_ms)
    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0
    max_span = prof["max_span"]

    seed = (duration_ms * 17 + len(grid) * 13 + hash(difficulty) % 991) & 0xFFFFFFFF
    anti = _AntiDnaState(8, seed)
    phrase_plan = _plan_phrase_patterns(
        sections or [], bpm, grid[0]["t"] % beat_ms if grid else 0.0, duration_ms, "M8", seed ^ 0xA5A5,
        allow_ln_counter=(difficulty != "NORMAL"),
    )

    last_t = -99999.0
    last_hold_t = -99999.0
    hold_count = 0
    max_hold_ratio = float(prof["max_hold_ratio"])
    hold_cd_beats = float(prof["hold_cooldown_beats"])
    last_catch_t = -99999.0
    last_crit_t = -99999.0
    last_chord_t = -99999.0
    catch_left = 0
    catch_dir = 1
    catch_chain_anchor: Optional[float] = None
    last_catch_end_t = -99999.0
    base_min_gap = beat_ms * (0.36 if difficulty == "NORMAL" else (0.22 if difficulty == "HARD" else 0.19))

    # 多样非对称双手双押模板（对标 Cytus II / Project SEKAI / Deemo）
    asym_chords: List[Tuple[int, int]] = [
        (0, 4), (1, 6), (2, 5), (0, 7), (3, 6), (1, 5), (2, 7),
        (0, 5), (1, 7), (2, 4), (3, 5), (0, 6),
    ]
    chord_idx = seed % len(asym_chords)
    alt_half = 0

    def choose_m8_lane(
        cand: dict,
        span: int,
        preferred: int,
        forbid_adj: bool = False,
        require_half: Optional[int] = None,
    ) -> Optional[int]:
        t_ms = int(round(cand["t"]))
        max_ln = 8 - span
        if require_half == 0:
            pool = [ln for ln in range(0, min(4, max_ln + 1)) if tl.can_place_point(ln, span, t_ms)]
        elif require_half == 1:
            pool = [ln for ln in range(4, max_ln + 1) if tl.can_place_point(ln, span, t_ms)]
        else:
            pool = []
        if not pool:
            pool = [ln for ln in range(0, max_ln + 1) if tl.can_place_point(ln, span, t_ms)]
        if not pool:
            return None
        pref_c = max(0, min(max_ln, preferred))
        if require_half is not None:
            in_half = [ln for ln in pool if (ln < 4) == (require_half == 0)]
            if in_half:
                pref_c = min(in_half, key=lambda ln: abs(ln - pref_c))
        return anti.pick_lane(pool, cand["t"], pref_c, beat_ms, forbid_adjacent=forbid_adj)

    def m8_hold_budget_ok(cand: dict, sec: str) -> bool:
        cd_beats = 2.5 if (difficulty == "HARD" and sec == "bridge") else hold_cd_beats
        if (cand["t"] - last_hold_t) < beat_ms * cd_beats:
            return False
        total_so_far = len(tl.notes)
        return ((hold_count + 1) / max(8, total_so_far + 1)) <= max_hold_ratio

    for cand in grid:
        t_ms = int(round(cand["t"]))
        sec = cand["sec"]
        dw = SECTION_DENSITY_WEIGHT.get(sec, 0.75)

        if cand["rest_kind"] == "low_energy":
            if cand["is_downbeat"] and cand["tail_1"] >= 0.08:
                h_span = min(2, max_span)
                h_ln = max(0, min(8 - h_span, int(round(cand["br"] * (8 - h_span)))))
                placed_hold = False
                if m8_hold_budget_ok(cand, sec) and (difficulty != "NORMAL" or (cand["tail_2"] >= max(0.24, cand["rms"] * 0.78) and cand["pf"] < 0.72)):
                    end_ms = tl.max_hold_end(h_ln, h_span, t_ms, min(play_end_ms, t_ms + beat_ms * 1.6))
                    if end_ms - t_ms >= 220 and tl.add(h_ln, h_span, t_ms, "hold", end_ms):
                        hold_count += 1
                        last_hold_t = cand["t"]
                        anti.record(h_ln, cand["t"])
                        last_t = cand["t"]
                        placed_hold = True
                if not placed_hold and tl.add(h_ln, h_span, t_ms, "tap"):
                    anti.record(h_ln, cand["t"])
                    last_t = cand["t"]
            continue

        if cand["score"] < threshold and not (cand["is_downbeat"] and sec == "chorus"):
            continue
        sec_gap = base_min_gap / max(0.65, min(1.15, dw)) if difficulty == "NORMAL" else base_min_gap
        if cand["t"] - last_t < sec_gap:
            continue

        arch = _archetype_at(phrase_plan, cand["t"])

        # 根据副歌能量选择 Deemo 宽琴键 span (1..max_span)
        if sec == "chorus" and cand["is_downbeat"] and max_span >= 3:
            span = 3
        elif (sec in ("chorus", "pre-chorus") and cand["sub"] == 0 and max_span >= 2) or (cand["he"] > 0.55 and max_span >= 2):
            span = 2
        else:
            span = 1

        max_lane = 8 - span
        raw_lane = max(0, min(max_lane, int(round(cand["br"] * max_lane))))

        # 续接 <= 3 音短流光 catch 弧线（步距可为 ±1 或 ±2，严格控制在单指滑链区间内且绝不连成 DNA）
        if catch_left > 0 and (cand["t"] - last_t) <= 215.0 and catch_chain_anchor is not None:
            c_span = 1 if difficulty == "NORMAL" else min(2, max_span)
            c_max = 8 - c_span
            step = 2 * catch_dir if catch_left == 1 else catch_dir
            next_ln = max(0, min(c_max, int(round(catch_chain_anchor)) + step))
            if abs((next_ln + (c_span - 1) * 0.5) - catch_chain_anchor) <= 2.0 and tl.add(next_ln, c_span, t_ms, "catch"):
                anti.record(next_ln, cand["t"])
                last_t = cand["t"]
                catch_chain_anchor = next_ln + (c_span - 1) * 0.5
                last_catch_end_t = cand["t"]
                catch_left -= 1
                continue
            catch_left = 0

        # catch 弧线刚刚结束：强制下一音跨轨跳跃（|Δ| >= 2）避免续接成 >=5 DNA 阶梯
        just_finished_catch = (cand["t"] - last_catch_end_t) <= 460.0

        # 判断当前是否有活跃单手 Hold，若有则强制另一半区自由手演奏（单手 Hold + 异手反拍连打）
        opp_half: Optional[int] = None
        for hs, he, hh in tl.hold_halves:
            if hs <= t_ms <= he:
                opp_half = 1 - hh
                break

        # 高速双手交替交互（L={0..3} <-> R={4..7}）用于 HARD/MAXIMUM 副歌/前奏密集音
        want_alt_half = opp_half
        if want_alt_half is None and difficulty in ("HARD", "MAXIMUM") and sec in ("chorus", "pre-chorus") and (cand["t"] - last_t) <= beat_ms * 0.30:
            want_alt_half = alt_half
            alt_half = 1 - alt_half

        # 触发新的 <= 3~4 音灵动 Cytus 滑键弧线（保持 |Δlane|=2 跳距保零 DNA）
        catch_cd = 3400.0 if difficulty == "NORMAL" else (2200.0 if difficulty == "HARD" else 1600.0)
        if sec in ("chorus", "pre-chorus", "bridge") and cand["t"] - last_catch_t >= catch_cd and (cand["he"] > 0.24 or cand["hf"] > 0.20):
            c_span = 1 if difficulty == "NORMAL" else min(2, max_span)
            c_lane = choose_m8_lane(cand, c_span, raw_lane, forbid_adj=True, require_half=opp_half)
            if c_lane is not None and tl.add(c_lane, c_span, t_ms, "catch"):
                anti.record(c_lane, cand["t"])
                last_t = cand["t"]
                catch_chain_anchor = c_lane + (c_span - 1) * 0.5
                last_catch_t = cand["t"]
                last_catch_end_t = cand["t"]
                catch_left = 2 if difficulty == "NORMAL" else 3
                catch_dir = 1 if c_lane < 4 else -1
                continue

        # 旋律 Hold（无尾判，严格按难度预算与冷却控制）
        if difficulty == "NORMAL":
            want_hold = (
                cand["sub"] == 0
                and sec in ("intro", "verse", "bridge", "outro", "pre-chorus")
                and cand["tail_1"] >= max(0.18, cand["rms"] * 0.72)
                and cand["pf"] < 0.78
            )
        elif difficulty == "HARD":
            want_hold = (
                cand["sub"] == 0
                and sec in ("intro", "verse", "bridge", "outro", "pre-chorus")
                and cand["tail_1"] >= max(0.16, cand["rms"] * 0.68)
            )
        else:
            want_hold = (
                (arch == "ln_counter" and cand["sub"] in (0, 2))
                or (cand["sub"] == 0 and sec in ("intro", "verse", "bridge", "outro", "pre-chorus"))
            ) and cand["tail_1"] >= max(0.15, cand["rms"] * 0.64)

        if want_hold and opp_half is None and m8_hold_budget_ok(cand, sec):
            h_span = min(2, max_span)
            h_lane = choose_m8_lane(cand, h_span, raw_lane, forbid_adj=just_finished_catch)
            if h_lane is not None:
                beats_len = 2 if (cand["tail_2"] >= cand["rms"] * 0.66 and sec in ("intro", "bridge", "outro")) else 1
                desired_end = min(play_end_ms, t_ms + beats_len * beat_ms - step_ms * 0.5)
                end_ms = tl.max_hold_end(h_lane, h_span, t_ms, desired_end)
                if end_ms - t_ms >= max(200, beat_ms * 0.55) and tl.add(h_lane, h_span, t_ms, "hold", end_ms):
                    hold_count += 1
                    last_hold_t = cand["t"]
                    anti.record(h_lane, cand["t"])
                    last_t = cand["t"]
                    continue

        # 丰富非对称双手双押 & 跳押（NORMAL 仅副歌强拍；HARD/MAXIMUM 高频多样双押与 span=2 撞击）
        chord_cd = beat_ms * (2.4 if difficulty == "NORMAL" else (1.15 if difficulty == "HARD" else 0.72))
        chord_sec_ok = (sec == "chorus" and cand["sub"] == 0) if difficulty == "NORMAL" else (
            sec in ("chorus", "pre-chorus") or (difficulty == "MAXIMUM" and sec == "verse" and cand["is_downbeat"])
        )
        chord_trigger = (
            cand["is_downbeat"]
            or (difficulty == "NORMAL" and cand["sub"] == 0 and cand["pf"] > 0.34)
            or (difficulty == "HARD" and (cand["sub"] in (0, 2) or cand["pf"] > 0.34 or arch in ("jumpstream", "accent_chord_syncopation")))
            or (difficulty == "MAXIMUM" and (cand["sub"] in (0, 2) or cand["pf"] > 0.28 or sec == "chorus"))
        )
        if prof["allow_chord"] and opp_half is None and chord_sec_ok and chord_trigger and cand["t"] - last_chord_t >= chord_cd:
            base_l, base_r = asym_chords[chord_idx % len(asym_chords)]
            chord_idx += 1
            # 副歌重拍使用 span=2 宽琴键撞击双押（严格保证 L+span <= R 零重叠）
            c_span = 2 if (difficulty in ("HARD", "MAXIMUM") and sec == "chorus" and cand["is_downbeat"]) else 1
            l_lane = max(0, min(4 - c_span, base_l))
            r_lane = max(4, min(8 - c_span, base_r))
            if l_lane + c_span <= r_lane and tl._hands_at(t_ms) == 0 and tl.can_place_point(l_lane, c_span, t_ms) and tl.can_place_point(r_lane, c_span, t_ms):
                nt = "critical" if (prof["allow_critical"] and cand["is_downbeat"] and cand["t"] - last_crit_t >= 1800) else "tap"
                if tl.add(l_lane, c_span, t_ms, nt):
                    tl.add(r_lane, c_span, t_ms, nt)
                    anti.record(l_lane, cand["t"])
                    anti.record(r_lane, cand["t"])
                    last_t = cand["t"]
                    last_chord_t = cand["t"]
                    if nt == "critical":
                        last_crit_t = cand["t"]
                    continue

        # Critical 黄金重音（NORMAL 也适度加入副歌重拍 Critical 增强打击爽感）
        chosen = choose_m8_lane(cand, span, raw_lane, forbid_adj=just_finished_catch, require_half=want_alt_half)
        if chosen is None:
            continue
        crit_cd = 3200 if difficulty == "NORMAL" else (2000 if difficulty == "HARD" else 1600)
        if prof["allow_critical"] and (cand["is_downbeat"] or cand["is_sec_head"] or (difficulty != "NORMAL" and cand["pf"] > 0.54)) and cand["t"] - last_crit_t >= crit_cd:
            if tl.add(chosen, span, t_ms, "critical"):
                anti.record(chosen, cand["t"])
                last_t = cand["t"]
                last_crit_t = cand["t"]
                continue

        if tl.add(chosen, span, t_ms, "tap"):
            anti.record(chosen, cand["t"])
            last_t = cand["t"]

    return tl


def _enforce_anti_dna_m8(notes: List[dict]) -> List[dict]:
    """最终 M8 硬性反 DNA 安全网（保持 span 零重叠且 max_hands <= 2）。"""
    if len(notes) < 4:
        return notes
    cur_run = 1
    prev_ln = int(notes[0]["lane"])
    prev_t = int(notes[0]["timeMs"])

    def lane_free(cand_ln: int, span: int, t: int, e: int, skip_idx: int) -> bool:
        if cand_ln < 0 or cand_ln + span > 8:
            return False
        for j, other in enumerate(notes):
            if j == skip_idx:
                continue
            ot = int(other["timeMs"])
            oe = int(other["endMs"]) if other["type"] == "hold" else ot
            if e + 36 <= ot or t >= oe + 36:
                continue
            oln = int(other["lane"])
            osp = int(other.get("span") or 1)
            if not (cand_ln + span <= oln or cand_ln >= oln + osp):
                return False
        return True

    for i in range(1, len(notes)):
        n = notes[i]
        t = int(n["timeMs"])
        ln = int(n["lane"])
        dt = t - prev_t
        if dt == 0:
            continue
        if 0 < dt <= 450 and abs(ln - prev_ln) == 1:
            cur_run += 1
            if cur_run >= 3:
                span = int(n.get("span") or 1)
                e = int(n["endMs"]) if n["type"] == "hold" else t
                alts = [c for c in range(0, 9 - span) if abs(c - prev_ln) >= 2 and c != ln and lane_free(c, span, t, e, i)]
                if n["type"] == "catch":
                    alts.sort(key=lambda c: (abs(abs(c - prev_ln) - 2), abs(c - ln)))
                else:
                    alts.sort(key=lambda c: -abs(c - prev_ln))
                if alts:
                    old_ln = ln
                    n["lane"] = alts[0]
                    if check_m8_max_hands(notes) > 2:
                        n["lane"] = old_ln
                    else:
                        ln = alts[0]
                        cur_run = 1
        else:
            cur_run = 1
        prev_ln = ln
        prev_t = t
    notes.sort(key=lambda n: (n["timeMs"], int(n["lane"])))
    for idx, n in enumerate(notes, 1):
        n["id"] = f"m{idx}"
    return notes


def generate_m8_chart(
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    difficulty: str,
    level: int,
    sections: List[dict],
    phrases: List[dict],
    song_name: str,
) -> Tuple[List[dict], float, str]:
    """生成手机端 Deemo × Cytus 横屏 8 轨谱面（<= 2 手，0 mine，0 侧轨，反 DNA / 呼吸留白）。"""
    diff = difficulty.upper()
    prof = M8_DIFF_PROFILES[diff]
    lv_lo, lv_hi = prof["level_range"]
    nps_lo, nps_hi = prof["nps_range"]
    t = (level - lv_lo) / max(1, lv_hi - lv_lo)
    target_nps = _lerp(nps_lo + 0.15, nps_hi - 0.15, t)
    dur_sec = max(10.0, duration_ms / 1000.0)

    grid, _, play_end_ms = _build_grid_candidates(
        features, hop_ms, bpm, offset_ms, duration_ms, sections, phrases, "stft-hpss", prof["allow_16th"]
    )
    comment = f"《{song_name}》横屏 8 轨 {diff}（Deemo×Cytus 触控）：宽琴键跳指 + 短弧滑键 + 留白呼吸 + 双指人体工学排布。"
    if not grid:
        return [], float(level), comment

    scores = np.array([g["score"] for g in grid], dtype=np.float32)
    q_lo, q_hi = 0.0, 96.0
    best_tl: Optional[M8Timeline] = None
    best_err = 9999.0
    for _ in range(5):
        q_mid = 0.5 * (q_lo + q_hi)
        thresh = float(np.percentile(scores, q_mid))
        tl = _render_m8_pass(grid, thresh, diff, bpm, duration_ms, play_end_ms, sections=sections)
        nps = len(tl.notes) / dur_sec
        err = abs(nps - target_nps)
        if err < best_err:
            best_err = err
            best_tl = tl
        if nps_lo + 0.08 <= nps <= nps_hi - 0.08:
            best_tl = tl
            break
        if nps > target_nps:
            q_lo = q_mid
        else:
            q_hi = q_mid

    assert best_tl is not None
    notes = _enforce_anti_dna_m8(best_tl.export_notes())
    # 最终双指安全网：极端边界（跨滑链重叠）自动移除多余非主音符直到 maxHands <= 2
    guard = 0
    while check_m8_max_hands(notes) > 2 and guard < 40:
        guard += 1
        s_notes = sorted(notes, key=lambda x: (int(x["timeMs"]), int(x["lane"])))
        holds = [(int(n["timeMs"]), int(n["endMs"])) for n in s_notes if n["type"] == "hold"]
        chains: List[Tuple[int, int]] = []
        last_c = None
        pt_map: Dict[int, List[dict]] = {}
        for n in s_notes:
            t = int(n["timeMs"])
            if n["type"] == "catch":
                c = int(n["lane"]) + (int(n.get("span") or 1) - 1) * 0.5
                if last_c is not None and 0 <= (t - last_c[1]) <= 240 and abs(c - last_c[2]) <= 2.0:
                    cs, _ = chains[last_c[0]]
                    chains[last_c[0]] = (cs, t)
                    last_c = (last_c[0], t, c)
                else:
                    chains.append((t, t))
                    last_c = (len(chains) - 1, t, c)
            else:
                pt_map.setdefault(t, []).append(n)
        victim = None
        for t in sorted(pt_map.keys()):
            ah = sum(1 for hs, he in holds if hs < t <= he)
            ac = sum(1 for cs, ce in chains if cs <= t <= ce)
            if ah + ac + len(pt_map[t]) > 2:
                # 优先移除同刻多余 tap，其次 critical，最后 hold
                cands = sorted(pt_map[t], key=lambda x: (0 if x["type"] == "tap" else (1 if x["type"] == "critical" else 2)))
                victim = cands[0]
                break
        if victim is None:
            # 滑链本身冲突：剔除一条非关键 catch 端点
            catch_notes = [n for n in s_notes if n["type"] == "catch"]
            if not catch_notes:
                break
            victim = catch_notes[-1]
        notes = [n for n in notes if n is not victim]
    for idx, n in enumerate(notes, 1):
        n["id"] = f"m{idx}"
    actual_nps = len(notes) / dur_sec
    ratio = max(0.0, min(1.0, (actual_nps - nps_lo) / max(0.4, nps_hi - nps_lo)))
    constant = round(max(float(level), min(float(level) + 0.9, level + 0.05 + ratio * 0.75)), 1)
    return notes, constant, comment
