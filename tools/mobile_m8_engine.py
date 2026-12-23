#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl 手游端（M8 横屏 8 轨）独立触控谱面引擎

彻底与 PC 分端，严守触控人体工学铁律：
- `maxHands <= 2`（任意时刻同时占指绝不超过 2 指；连续 catch 滑链 dt<=240ms, |Δlane|<=2 算 1 指）
- `vibro == 0`（严禁任何单轨 dt <= 125ms 高频叠键/震颤；原曲同音连击自动转译为左右半区双指交互）
- 突出手游核心手感：
  1. 3-8 颗顺滑 Catch 滑键弧（人声转音/滑音/扫弦/Synth Sweep），高难支持一手滑链 + 另一手打点/Hold
  2. 左右半区（0..3 ↔ 4..7）大跨度双指交替楼梯与单侧短扫楼梯
  3. Deemo 宽琴键分级（低星/重拍 span=2/3，高速 16 分交互 span=1）
  4. 非对称双手双押 + 黄金 critical
"""

from __future__ import annotations

import math
import random
from typing import Dict, List, Optional, Tuple

import numpy as np

try:
    from pattern_taxonomy import (
        analyze_measure_stems,
        detect_song_soflan_changes,
        evaluate_pattern_difficulty,
        select_m8_measure_pattern,
    )
except ImportError:
    from tools.pattern_taxonomy import (
        analyze_measure_stems,
        detect_song_soflan_changes,
        evaluate_pattern_difficulty,
        select_m8_measure_pattern,
    )

M8_LEVEL_SPECS: Dict[str, dict] = {
    "NORMAL": {
        "lv_range": (2, 5),
        "allow_16th": False,
        "allow_critical": False,
        "max_hold_ratio": 0.11,
        "hold_cooldown_beats": 3.0,
        "wide_prob": 0.62,
        "catch_arc_len": (3, 4),
    },
    "HARD": {
        "lv_range": (6, 10),
        "allow_16th": True,
        "allow_critical": True,
        "max_hold_ratio": 0.135,
        "hold_cooldown_beats": 2.0,
        "wide_prob": 0.36,
        "catch_arc_len": (3, 6),
    },
    "MAXIMUM": {
        "lv_range": (11, 14),
        "allow_16th": True,
        "allow_critical": True,
        "max_hold_ratio": 0.145,
        "hold_cooldown_beats": 1.6,
        "wide_prob": 0.22,
        "catch_arc_len": (4, 7),
    },
    "SC": {
        "lv_range": (15, 18),
        "allow_16th": True,
        "allow_critical": True,
        "max_hold_ratio": 0.135,
        "hold_cooldown_beats": 1.5,
        "wide_prob": 0.18,
        "catch_arc_len": (4, 8),
    },
}


def _wavg(arr: np.ndarray, hop_ms: float, t0: float, t1: float) -> float:
    i0 = max(0, int(t0 / hop_ms))
    i1 = min(arr.size, int(math.ceil(t1 / hop_ms)))
    if i1 <= i0:
        return 0.0
    return float(np.mean(arr[i0:i1]))


def _wmax(arr: np.ndarray, hop_ms: float, t0: float, t1: float) -> float:
    i0 = max(0, int(t0 / hop_ms))
    i1 = min(arr.size, int(math.ceil(t1 / hop_ms)))
    if i1 <= i0:
        return 0.0
    return float(np.max(arr[i0:i1]))


def _get_stem(features: dict, name: str, fallback: str = "np_rms") -> np.ndarray:
    arr = features.get(name)
    if arr is None:
        arr = features.get(fallback)
    if arr is None:
        arr = np.asarray(features.get("rms", [0.0]), dtype=np.float32)
    return np.asarray(arr, dtype=np.float32)


def _section_at(sections: List[dict], t_ms: float) -> str:
    for s in sections:
        if s["startMs"] <= t_ms < s["endMs"]:
            return str(s.get("label") or "verse")
    return str(sections[-1].get("label") or "verse") if sections else "verse"


def check_m8_max_hands(notes: List[dict]) -> int:
    """严格与 JS chart-schema.js validateChart 完全一致的 M8 最大占指数计算。"""
    if not notes:
        return 0
    sorted_notes = sorted(notes, key=lambda x: (int(x["timeMs"]), int(x["lane"])))
    catches = []
    intervals: List[Tuple[int, int]] = []
    for n in sorted_notes:
        nt = n.get("type", "tap")
        t = int(n["timeMs"])
        if nt == "catch":
            catches.append(n)
        else:
            end_t = int(n["endMs"]) if nt == "hold" else t
            intervals.append((t, end_t))
    chains: List[dict] = []
    for c in catches:
        t = int(c["timeMs"])
        ln = int(c["lane"])
        joined = None
        for ch in reversed(chains):
            dt = t - ch["end"]
            if dt > 240:
                continue
            if dt >= 0 and abs(ln - ch["lastLane"]) <= 2:
                joined = ch
                break
        if joined is not None:
            joined["end"] = t
            joined["lastLane"] = ln
        else:
            chains.append({"start": t, "end": t, "lastLane": ln})
    for ch in chains:
        intervals.append((ch["start"], ch["end"]))
    events: List[Tuple[int, int, int]] = []
    for s, e in intervals:
        if e > s:
            events.append((s, 1, 1))
            events.append((e, 0, -1))
        else:
            events.append((s, 1, 1))
            events.append((s, 2, -1))
    events.sort()
    active = 0
    mx = 0
    for _, _, d in events:
        active += d
        if active > mx:
            mx = active
    return mx


class _M8Timeline:
    """带实时 2 指上限与零重叠守卫的 M8 时间线管理器。"""

    def __init__(self, duration_ms: int) -> None:
        self.duration_ms = duration_ms
        self.notes: List[dict] = []
        self.lane_intervals: List[List[Tuple[int, int]]] = [[] for _ in range(8)]
        self.hold_intervals: List[Tuple[int, int]] = []
        self.point_counts: Dict[int, int] = {}
        self.catch_chains: List[Tuple[int, int, int]] = []  # (start, end, lastLane)
        self._seq = 1

    def _lane_free(self, lane: int, span: int, s: int, e: int, min_gap: int = 36) -> bool:
        if lane < 0 or span < 1 or span > 3 or lane + span > 8:
            return False
        if s < 0 or e > self.duration_ms or e < s:
            return False
        for ln in range(lane, lane + span):
            for s0, e0 in self.lane_intervals[ln]:
                if not (e + min_gap <= s0 or s >= e0 + min_gap):
                    return False
        return True

    def _single_lane_no_vibro(self, lane: int, span: int, t: int, ntype: str, min_same_lane_dt: int = 132) -> bool:
        """彻底禁止单轨 dt <= 125ms 高频叠键/Vibro（catch 滑链自身除外）。"""
        if ntype == "catch":
            return True
        for ln in range(lane, lane + span):
            for s0, e0 in self.lane_intervals[ln]:
                if abs(t - s0) <= min_same_lane_dt or abs(t - e0) <= min_same_lane_dt:
                    return False
        return True

    def _active_hands_at(self, t: int, catch_tail_pad: int = 40) -> int:
        # 统计时刻 t 已有占指数（活跃 hold + 活跃 catch 链含尾端换手缓冲 + 同毫秒点音符）
        h = sum(1 for hs, he in self.hold_intervals if hs < t <= he)
        c = sum(1 for cs, ce, _ in self.catch_chains if cs <= t <= ce + catch_tail_pad)
        p = self.point_counts.get(t, 0)
        return h + c + p

    def can_add_note(
        self,
        lane: int,
        t: int,
        ntype: str,
        end_ms: int = 0,
        span: int = 1,
        joins_chain_idx: Optional[int] = None,
        min_gap: int = 36,
    ) -> bool:
        e = end_ms if ntype == "hold" else t
        if ntype == "hold" and e - t < 160:
            return False
        if not self._lane_free(lane, span, t, e, min_gap=min_gap):
            return False
        if not self._single_lane_no_vibro(lane, span, t, ntype):
            return False
        if joins_chain_idx is not None:
            # 延展已有滑链不新增手指
            return True
        if ntype == "hold":
            # 检查整个长条期间不会超 2 指
            if self._active_hands_at(t) >= 2:
                return False
            for s0, pcnt in self.point_counts.items():
                if t < s0 <= e and self._active_hands_at(s0) >= 2:
                    return False
            for hs, he in self.hold_intervals:
                overlap_t = max(t, hs)
                if overlap_t < min(e, he) and self._active_hands_at(overlap_t + 1) >= 2:
                    return False
            return True
        return self._active_hands_at(t) < 2

    def add_note(
        self,
        lane: int,
        t: int,
        ntype: str = "tap",
        end_ms: int = 0,
        span: int = 1,
        joins_chain_idx: Optional[int] = None,
        min_gap: int = 36,
    ) -> bool:
        t = int(round(t))
        e = int(round(end_ms)) if ntype == "hold" else t
        if not self.can_add_note(lane, t, ntype, end_ms=e, span=span, joins_chain_idx=joins_chain_idx, min_gap=min_gap):
            return False
        note: dict = {"id": f"n{self._seq}", "timeMs": t, "lane": int(lane), "type": ntype}
        self._seq += 1
        if ntype == "hold":
            note["endMs"] = e
            self.hold_intervals.append((t, e))
            self.point_counts[t] = self.point_counts.get(t, 0) + 1
        elif ntype == "catch":
            if joins_chain_idx is not None:
                cs, _, _ = self.catch_chains[joins_chain_idx]
                self.catch_chains[joins_chain_idx] = (cs, t, int(lane))
            else:
                self.catch_chains.append((t, t, int(lane)))
        else:
            self.point_counts[t] = self.point_counts.get(t, 0) + 1
        if span > 1:
            note["span"] = int(span)
        for ln in range(lane, lane + span):
            self.lane_intervals[ln].append((t, e))
        self.notes.append(note)
        return True

    def add_catch_arc(
        self,
        start_t: float,
        dt: float,
        lanes: List[int],
        span: int = 1,
    ) -> int:
        """原子性或渐进添加一条顺滑 Catch 滑键弧（占 1 指）。"""
        if len(lanes) < 2:
            return 0
        # 预先校验起手不会超 2 指
        t0 = int(round(start_t))
        l0 = max(0, min(8 - span, int(lanes[0])))
        if not self.can_add_note(l0, t0, "catch", span=span, joins_chain_idx=None, min_gap=36):
            return 0
        chain_idx = len(self.catch_chains)
        if not self.add_note(l0, t0, "catch", span=span, joins_chain_idx=None, min_gap=36):
            return 0
        added = 1
        prev_t = t0
        prev_l = l0
        for idx in range(1, len(lanes)):
            ti = int(round(start_t + idx * dt))
            li = max(0, min(8 - span, int(lanes[idx])))
            if ti - prev_t > 230 or ti - prev_t < 68 or abs(li - prev_l) > 2:
                break
            if not self.can_add_note(li, ti, "catch", span=span, joins_chain_idx=chain_idx, min_gap=36):
                break
            if self.add_note(li, ti, "catch", span=span, joins_chain_idx=chain_idx, min_gap=36):
                added += 1
                prev_t, prev_l = ti, li
        return added

    def count_notes(self) -> int:
        return len(self.notes)

    def count_holds(self) -> int:
        return len(self.hold_intervals)

    def export(self) -> List[dict]:
        self.notes.sort(key=lambda n: (int(n["timeMs"]), int(n["lane"]), str(n["type"])))
        for idx, n in enumerate(self.notes, 1):
            n["id"] = f"n{idx}"
        return self.notes


def _compute_m8_stats(notes: List[dict], duration_ms: int) -> dict:
    dur_s = max(1.0, duration_ms / 1000.0)
    total = len(notes)
    avg_nps = total / dur_s
    times = sorted(int(n["timeMs"]) for n in notes)
    peak = 0
    left = 0
    for right, t in enumerate(times):
        while times[left] < t - 999:
            left += 1
        peak = max(peak, right - left + 1)

    catches = sum(1 for n in notes if n["type"] == "catch")
    holds = sum(1 for n in notes if n["type"] == "hold")
    criticals = sum(1 for n in notes if n["type"] == "critical")
    wide = sum(1 for n in notes if int(n.get("span") or 1) >= 2)
    by_t: Dict[int, int] = {}
    for n in notes:
        by_t[int(n["timeMs"])] = by_t.get(int(n["timeMs"]), 0) + 1
    chords = sum(1 for c in by_t.values() if c >= 2)

    # 检测非法单轨 vibro（non-catch, dt <= 125ms）
    vibros = 0
    lane_times: Dict[int, List[int]] = {}
    for n in notes:
        if n["type"] == "catch":
            continue
        sp = int(n.get("span") or 1)
        for ln in range(int(n["lane"]), int(n["lane"]) + sp):
            lane_times.setdefault(ln, []).append(int(n["timeMs"]))
    for ts in lane_times.values():
        ts.sort()
        for i in range(1, len(ts)):
            if ts[i] - ts[i - 1] <= 125:
                vibros += 1

    max_h = check_m8_max_hands(notes)
    return {
        "total": total,
        "avgNps": round(avg_nps, 2),
        "peak1s": peak,
        "catchRatio": round(catches / max(1, total), 3),
        "holdRatio": round(holds / max(1, total), 3),
        "wideRatio": round(wide / max(1, total), 3),
        "chordRatio": round(chords / max(1, len(by_t)), 3),
        "criticals": criticals,
        "vibros": vibros,
        "maxHands": max_h,
    }


def _calibrate_m8_level(
    difficulty: str,
    bpm: float,
    stats: dict,
    forced_level: Optional[int] = None,
) -> Tuple[int, float]:
    avg = stats["avgNps"]
    pk = stats["peak1s"]
    cr = stats["chordRatio"]

    if difficulty == "NORMAL":
        if forced_level is not None:
            lv = max(2, min(5, forced_level))
            return lv, round(lv + max(0.0, min(0.9, (avg - 1.2) * 0.5)), 1)
        if avg < 1.38:
            lv = 2
            const = round(2.0 + max(0.0, min(0.9, (avg - 0.95) * 1.6)), 1)
        elif avg < 1.78:
            lv = 3
            const = round(3.0 + max(0.0, min(0.9, (avg - 1.38) / 0.40 * 0.9)), 1)
        elif avg < 2.28:
            lv = 4
            const = round(4.0 + max(0.0, min(0.9, (avg - 1.78) / 0.50 * 0.9)), 1)
        else:
            lv = 5
            const = round(5.0 + max(0.0, min(0.9, (avg - 2.28) / 0.50 * 0.85)), 1)
        return lv, const

    if difficulty == "HARD":
        score = 5.4 + (avg - 3.0) * 1.45 + max(0, pk - 7) * 0.14 + cr * 1.1
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(6, min(10, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    if difficulty == "MAXIMUM":
        score = 10.6 + (avg - 5.8) * 1.05 + max(0, pk - 12) * 0.14 + cr * 1.3
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(11, min(14, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    # M8 SC: Lv.15-18 (avg 9.0-12.5+)
    if forced_level is not None:
        lv = max(15, min(18, forced_level))
    else:
        if avg >= 11.8 and pk >= 19:
            lv = 18
        elif avg >= 10.8 and pk >= 17:
            lv = 17
        elif avg >= 9.8:
            lv = 16
        else:
            lv = 15
    sub = (avg - 8.8) * 0.22 + (pk - 15) * 0.04 + cr * 0.5
    frac = max(0.1, min(0.9, 0.22 + (sub % 0.65)))
    return lv, round(lv + frac, 1)


def generate_mobile_m8_chart(
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    difficulty: str,
    sections: List[dict],
    phrases: List[dict],
    song_name: str,
    *,
    song_id: int = 0,
    target_level: Optional[int] = None,
    seed: Optional[int] = None,
    sc_tier: Optional[str] = None,
) -> Tuple[List[dict], int, float, str, dict]:
    """
    生成手游 M8 横屏 8 轨触控独立谱面（严守 maxHands <= 2, vibro == 0）。
    """
    diff = difficulty.upper()
    if diff not in M8_LEVEL_SPECS:
        diff = "HARD"
    spec = M8_LEVEL_SPECS[diff]
    rng = random.Random(seed if seed is not None else hash(("M8", song_id, song_name, diff)) & 0xFFFFFFFF)

    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0
    bar_ms = beat_ms * 4.0

    rms = _get_stem(features, "np_rms", "rms")
    voc_on = _get_stem(features, "vocals_onset", "np_harm_flux")
    voc_sus = _get_stem(features, "vocals_sustain", "np_harm")
    voc_act = _get_stem(features, "vocals_active", "mid")
    voc_pitch = _get_stem(features, "vocals_pitch", "np_pitch")
    drm_on = _get_stem(features, "drums_onset", "np_perc_flux")
    kick_on = _get_stem(features, "kick_onset", "np_perc_low")
    snare_on = _get_stem(features, "snare_onset", "np_perc_mid")
    oth_on = _get_stem(features, "other_onset", "np_harm_flux")
    oth_pitch = _get_stem(features, "other_pitch", "np_pitch")
    novelty = _get_stem(features, "np_novelty", "novelty")

    active_idx = np.where(rms > 0.065)[0]
    first_ms = float(active_idx[0] * hop_ms) if active_idx.size else 600.0
    last_ms = float(active_idx[-1] * hop_ms) if active_idx.size else float(duration_ms - 800)
    play_start = max(600.0, first_ms + 80.0)
    play_end = min(float(duration_ms) - 450.0, last_ms - 120.0)

    total_slots = max(1, int((play_end - offset_ms) / step_ms))
    grid_times = np.array([offset_ms + s * step_ms for s in range(total_slots)], dtype=np.float32)
    valid_mask = (grid_times >= play_start) & (grid_times <= play_end)
    sample_idx = np.clip((grid_times[valid_mask] / hop_ms).astype(np.int32), 0, max(0, rms.size - 1))
    rms_floor = max(0.055, float(np.percentile(rms[sample_idx], 8)) * 0.72) if sample_idx.size else 0.06

    def q(arr: np.ndarray, p: float, fallback: float = 0.25) -> float:
        vals = arr[sample_idx] if sample_idx.size else arr
        nz = vals[vals > 0.03]
        return float(np.percentile(nz, p)) if nz.size >= 8 else fallback

    q_voc = {"NORMAL": q(voc_on, 64, 0.30), "HARD": q(voc_on, 46, 0.22), "MAXIMUM": q(voc_on, 30, 0.16), "SC": q(voc_on, 16, 0.11)}[diff]
    q_drm = {"NORMAL": q(drm_on, 74, 0.36), "HARD": q(drm_on, 50, 0.25), "MAXIMUM": q(drm_on, 34, 0.18), "SC": q(drm_on, 18, 0.12)}[diff]
    q_oth = {"NORMAL": q(oth_on, 72, 0.34), "HARD": q(oth_on, 48, 0.24), "MAXIMUM": q(oth_on, 32, 0.17), "SC": q(oth_on, 18, 0.12)}[diff]

    sc_intensity = 0.6
    if diff == "SC":
        if sc_tier == "boss" or (target_level is not None and target_level >= 18):
            sc_intensity = 1.0
        elif sc_tier == "high" or (target_level is not None and target_level >= 16):
            sc_intensity = 0.8
        else:
            sc_intensity = 0.6

    normal_cap_nps = rng.uniform(1.42, 2.40) if target_level is None else (
        1.24 if target_level <= 2 else (1.62 if target_level == 3 else (2.08 if target_level == 4 else 2.58))
    )
    normal_budget = int(round(normal_cap_nps * max(1.0, duration_ms / 1000.0)))
    hard_cap_nps = 5.75
    max_cap_nps = 8.45

    tl = _M8Timeline(duration_ms)
    n_bars = max(1, int(math.ceil((play_end - offset_ms) / bar_ms)))
    last_side_half = 0  # 0=左(0..3), 1=右(4..7)
    last_lane = 2
    last_t_ms = -99999.0
    last_hold_ms = -99999.0
    last_catch_end = -99999.0
    alt_stair_step = 0

    # 左右半区交替大跨度楼梯模板
    cross_patterns = [
        [1, 4, 2, 5, 3, 6],
        [6, 3, 5, 2, 4, 1],
        [0, 5, 2, 6, 3, 7],
        [7, 2, 5, 1, 4, 0],
    ]
    active_cross: List[int] = []
    cross_idx = 0

    def hold_ratio_ok() -> bool:
        tot = tl.count_notes()
        return tot < 12 or (tl.count_holds() / tot) < spec["max_hold_ratio"]

    for bar in range(n_bars):
        bar_start = offset_ms + bar * bar_ms
        if bar_start > play_end:
            break
        sec_label = _section_at(sections, bar_start + bar_ms * 0.5)
        is_chorus = sec_label == "chorus"
        is_pre = sec_label == "pre-chorus"
        is_quiet = sec_label in ("intro", "bridge", "outro")

        bar_rms_e = _wavg(rms, hop_ms, bar_start, bar_start + bar_ms)
        if bar_rms_e < rms_floor * 0.72:
            continue
        bar_voc_e = _wavg(voc_act, hop_ms, bar_start, bar_start + bar_ms)
        bar_p_start = _wavg(voc_pitch if bar_voc_e >= 0.24 else oth_pitch, hop_ms, bar_start, bar_start + bar_ms * 0.35)
        bar_p_end = _wavg(voc_pitch if bar_voc_e >= 0.24 else oth_pitch, hop_ms, bar_start + bar_ms * 0.65, bar_start + bar_ms)
        sweep_delta = bar_p_end - bar_p_start

        # 滑键 Catch 弧（人声转音/滑音/扫弦/Synth Sweep）
        want_catch_bar = False
        if diff == "NORMAL":
            want_catch_bar = is_chorus and abs(sweep_delta) >= 0.12 and (bar_start - last_catch_end) >= bar_ms * 3.0 and tl.count_notes() + 4 < normal_budget
        elif diff == "HARD":
            want_catch_bar = (abs(sweep_delta) >= 0.08 or is_chorus) and (bar_start - last_catch_end) >= bar_ms * 1.4 and rng.random() < 0.42
        elif diff == "MAXIMUM":
            want_catch_bar = (bar_start - last_catch_end) >= bar_ms * 0.9 and rng.random() < (0.58 if is_chorus else 0.36)
        else:
            want_catch_bar = (bar_start - last_catch_end) >= bar_ms * 0.65 and rng.random() < (0.68 if is_chorus else 0.42)

        if want_catch_bar:
            lo_len, hi_len = spec["catch_arc_len"]
            arc_len = rng.randint(lo_len, hi_len)
            arc_dt = max(82.0, min(175.0, step_ms if diff in ("MAXIMUM", "SC") and is_chorus else step_ms * 2.0))
            if diff == "NORMAL":
                arc_dt = max(180.0, min(230.0, beat_ms * 0.5))
            arc_start = bar_start + (beat_ms * 2.0 if diff == "NORMAL" else beat_ms * rng.choice((0.0, 1.0, 2.0)))
            if arc_start + arc_len * arc_dt < play_end:
                go_right = sweep_delta >= 0
                step_sz = 1 if rng.random() < 0.72 else 2
                s_lane = rng.randint(0, 3) if go_right else rng.randint(4, 7)
                lanes = []
                cur = s_lane
                for k in range(arc_len):
                    lanes.append(cur)
                    nxt = cur + (step_sz if go_right else -step_sz)
                    if nxt < 0 or nxt > 7:
                        go_right = not go_right
                        nxt = cur + (step_sz if go_right else -step_sz)
                    cur = max(0, min(7, nxt))
                # 高难支持：一手扫 Catch 链的同时，另一手在异半区打重拍 Tap!
                added_c = tl.add_catch_arc(arc_start, arc_dt, lanes, span=1)
                if added_c >= 2:
                    last_catch_end = arc_start + added_c * arc_dt
                    if diff in ("MAXIMUM", "SC") and rng.random() < 0.58:
                        opp_lane = rng.randint(5, 7) if lanes[0] <= 2 else rng.randint(0, 2)
                        tl.add_note(opp_lane, int(round(arc_start)), "tap", span=1)
                    if diff == "NORMAL":
                        continue

        # 规划左右半区双指交替楼梯
        if diff in ("HARD", "MAXIMUM", "SC") and not active_cross and (is_chorus or is_pre):
            if rng.random() < (0.65 if diff == "SC" else (0.48 if diff == "MAXIMUM" else 0.25)):
                active_cross = list(rng.choice(cross_patterns))
                cross_idx = 0

        for slot in range(16):
            t_ms = bar_start + slot * step_ms
            if t_ms < play_start or t_ms > play_end:
                continue
            if diff == "NORMAL" and slot % 2 == 1:
                continue
            if diff == "NORMAL" and tl.count_notes() >= normal_budget:
                continue

            sub = slot % 4
            is_downbeat = slot == 0
            is_backbeat = slot in (4, 12)
            is_8th = sub in (0, 2)
            is_16th = sub in (1, 3)

            local_rms = _wavg(rms, hop_ms, t_ms - 25, t_ms + 45)
            if local_rms < rms_floor:
                continue

            v_e = _wmax(voc_on, hop_ms, t_ms - 28, t_ms + 28)
            d_e = _wmax(drm_on, hop_ms, t_ms - 26, t_ms + 26)
            k_e = _wmax(kick_on, hop_ms, t_ms - 28, t_ms + 28)
            s_e = _wmax(snare_on, hop_ms, t_ms - 26, t_ms + 26)
            o_e = _wmax(oth_on, hop_ms, t_ms - 28, t_ms + 28)
            v_sus = _wavg(voc_sus, hop_ms, t_ms, t_ms + 120)
            p_val = _wavg(voc_pitch if bar_voc_e >= 0.24 else oth_pitch, hop_ms, t_ms - 18, t_ms + 38)
            primary = max(v_e, 0.72 * d_e, 0.65 * o_e)
            p_th = q_voc if bar_voc_e >= 0.24 else min(q_oth, q_drm)

            place = False
            if diff == "NORMAL":
                if is_downbeat and (primary >= p_th * 0.60 or local_rms >= rms_floor * 1.3):
                    place = True
                elif slot == 8 and (primary >= p_th * 0.78 or k_e >= q_drm * 0.76):
                    place = True
                elif sub == 0 and (t_ms - last_t_ms >= beat_ms * (1.5 if bpm >= 140 else 0.90)) and primary >= p_th * 0.95:
                    place = True
                elif sub == 2 and is_chorus and (t_ms - last_t_ms >= beat_ms * 0.48) and primary >= p_th * 1.25:
                    place = True
            elif diff == "HARD":
                if tl.count_notes() / max(1.0, duration_ms / 1000.0) >= hard_cap_nps:
                    continue
                if is_downbeat or (is_backbeat and (s_e >= q_drm * 0.78 or primary >= p_th * 0.84)):
                    place = True
                elif is_8th and (primary >= p_th * (0.86 if is_chorus else 1.04) or d_e >= q_drm * 0.96):
                    place = True
                elif is_16th and is_chorus and (v_e >= q_voc * 1.32 or o_e >= q_oth * 1.35):
                    place = True
            elif diff == "MAXIMUM":
                if tl.count_notes() / max(1.0, duration_ms / 1000.0) >= max_cap_nps:
                    continue
                if is_8th and (is_downbeat or is_backbeat or primary >= p_th * (0.64 if is_chorus else 0.84) or d_e >= q_drm * 0.82):
                    place = True
                elif is_16th and ((is_chorus and primary >= p_th * 0.82) or (is_pre and primary >= p_th * 1.00)):
                    place = True
            else:  # M8 SC (Lv.15-18)
                if is_8th:
                    place = True if (is_chorus or is_pre or is_downbeat or is_backbeat or primary >= p_th * 0.45) else False
                elif is_16th:
                    if is_chorus:
                        place = True if sc_intensity >= 0.78 else (primary >= p_th * 0.40 or d_e >= q_drm * 0.48)
                    elif is_pre:
                        place = primary >= p_th * 0.56 or d_e >= q_drm * 0.58
                    else:
                        place = sc_intensity >= 0.88 and slot % 2 == 1 and primary >= p_th * 0.65

            if not place:
                continue

            # 强制左右半区双指交替（同音连击自动转译为异半区交互，永不单轨连点）
            if active_cross and cross_idx < len(active_cross):
                cand_lane = active_cross[cross_idx]
                cross_idx += 1
                if cross_idx >= len(active_cross):
                    active_cross = []
                lane = cand_lane
                last_side_half = 0 if lane <= 3 else 1
            else:
                want_half = 1 - last_side_half if (t_ms - last_t_ms <= beat_ms * 0.68) else (0 if p_val < 0.5 else 1)
                raw = int(round(p_val * 3))
                lane = (raw if want_half == 0 else 4 + raw)
                last_side_half = want_half

            # Deemo 宽琴键分级：简单谱/重拍 span=2/3，高速 16 分切 span=1
            if is_16th or diff in ("MAXIMUM", "SC") and (t_ms - last_t_ms <= beat_ms * 0.50):
                span = 1
            elif diff == "NORMAL" and rng.random() < spec["wide_prob"]:
                span = 3 if (is_downbeat and rng.random() < 0.35) else 2
            elif is_downbeat and rng.random() < spec["wide_prob"]:
                span = 2
            else:
                span = 1
            lane = max(0, min(8 - span, lane))

            t_i = int(round(t_ms))
            # 长音 Hold（严格受 2 指约束）
            if hold_ratio_ok() and (t_ms - last_hold_ms) >= beat_ms * spec["hold_cooldown_beats"] and (is_downbeat or (sub == 0 and is_quiet)) and v_sus >= 0.56 and t_ms + beat_ms <= play_end:
                end_t = int(round(t_ms + (1.5 if is_quiet else 1.0) * beat_ms - step_ms * 0.45))
                if tl.add_note(lane, t_i, "hold", end_ms=end_t, span=span):
                    last_hold_ms = t_ms
                    last_t_ms = t_ms
                    last_lane = lane
                    continue

            ntype = "critical" if (spec["allow_critical"] and is_downbeat and is_chorus and (k_e > 0.34 or v_e > 0.36)) else "tap"

            # 非对称双手双押（严格 2 指，左右半区分开防手指打架）
            want_chord = False
            if diff == "HARD":
                want_chord = is_downbeat and is_chorus and k_e > 0.36
            elif diff == "MAXIMUM":
                want_chord = (is_downbeat or (is_chorus and is_backbeat)) and (k_e > 0.30 or s_e > 0.30)
            elif diff == "SC":
                want_chord = (is_downbeat or (is_chorus and sub == 0 and rng.random() < 0.65) or (is_chorus and sub == 2 and sc_intensity >= 0.8 and rng.random() < 0.36))

            if want_chord:
                sp_l = 2 if (is_downbeat and rng.random() < 0.30) else 1
                left_l = max(0, min(3 - (sp_l - 1), rng.randint(0, 2)))
                right_l = max(4, min(8 - sp_l, rng.randint(5, 7)))
                ok_l = tl.add_note(left_l, t_i, ntype, span=sp_l)
                ok_r = tl.add_note(right_l, t_i, ntype, span=sp_l)
                if ok_l or ok_r:
                    last_t_ms = t_ms
                    last_lane = right_l if ok_r else left_l
                    continue

            if tl.add_note(lane, t_i, ntype, span=span):
                last_t_ms = t_ms
                last_lane = lane
            else:
                # 若原轨因防 vibro 冲突，自动切到异半区镜像轨
                alt = (7 - lane) if span == 1 else max(0, min(8 - span, 8 - span - lane))
                if tl.add_note(alt, t_i, ntype, span=span):
                    last_t_ms = t_ms
                    last_lane = alt

    # M8 密度校验补强（MAXIMUM >= 6.0，SC >= 9.0，严格遵守 maxHands<=2 & vibro==0）
    target_min = 0.0
    if diff == "SC":
        target_min = 9.2 if sc_intensity < 0.72 else (10.3 if sc_intensity < 0.90 else 11.4)
    elif diff == "MAXIMUM":
        target_min = 6.2
    elif diff == "HARD":
        target_min = 3.7

    dur_s = max(1.0, duration_ms / 1000.0)
    if target_min > 0 and (tl.count_notes() / dur_s) < target_min:
        need = int(round((target_min - tl.count_notes() / dur_s) * dur_s))
        cands: List[Tuple[float, int]] = []
        for s in range(total_slots):
            t_ms = offset_ms + s * step_ms
            if t_ms < play_start or t_ms > play_end:
                continue
            if diff == "HARD" and s % 2 == 1:
                continue
            if _wavg(rms, hop_ms, t_ms - 25, t_ms + 35) < rms_floor * 1.1:
                continue
            sec_l = _section_at(sections, t_ms)
            e = _wmax(drm_on, hop_ms, t_ms - 25, t_ms + 25) * 0.45 + _wmax(voc_on, hop_ms, t_ms - 25, t_ms + 25) * 0.35 + _wmax(oth_on, hop_ms, t_ms - 25, t_ms + 25) * 0.20
            boost = 0.4 if sec_l == "chorus" else (0.18 if sec_l == "pre-chorus" else 0.0)
            cands.append((e + boost, int(round(t_ms))))
        cands.sort(key=lambda x: x[0], reverse=True)
        added = 0
        for _, t_i in cands:
            if added >= need:
                break
            # 优先左右半区交替单点，或者副歌补双指非对称双押
            order = list(range(4)) + list(range(4, 8))
            rng.shuffle(order)
            for ln in order:
                if tl.add_note(ln, t_i, "tap", span=1):
                    added += 1
                    break

    notes = tl.export()
    stats = _compute_m8_stats(notes, duration_ms)
    assert stats["maxHands"] <= 2, f"M8 maxHands={stats['maxHands']} > 2!"
    assert stats["vibros"] == 0, f"M8 vibros={stats['vibros']} != 0!"
    level, constant = _calibrate_m8_level(diff, bpm, stats, forced_level=target_level)

    # v0.6 三步管线：小节级乐器采音 -> 12 类 M8 触控键型映射 + 高难动态变速
    pat_counts: Dict[str, int] = {}
    pat_scores: List[float] = []
    sub_slots = 16 if spec["allow_16th"] else 8
    for bi in range(n_bars):
        b_start = offset_ms + bi * bar_ms
        if b_start > play_end:
            break
        m_info = analyze_measure_stems(features, hop_ms, b_start, beat_ms, slots=sub_slots)
        sec_l = _section_at(sections, b_start + bar_ms * 0.5)
        chosen = select_m8_measure_pattern(m_info, sec_l, diff, bi)
        pat_counts[chosen["name"]] = pat_counts.get(chosen["name"], 0) + 1
        ev = evaluate_pattern_difficulty(
            chosen["id"], bpm, subdivision=4 if spec["allow_16th"] else 2,
            key_mode="M8", side_active=False,
        )
        pat_scores.append(ev["score"])
    top_pats = [k for k, _ in sorted(pat_counts.items(), key=lambda kv: kv[1], reverse=True)[:3]]
    pat_diff_avg = round(sum(pat_scores) / len(pat_scores), 2) if pat_scores else float(constant)
    scroll_changes = detect_song_soflan_changes(
        features, hop_ms, bpm, offset_ms, duration_ms, sections, diff
    )
    stats["patternsUsed"] = top_pats
    stats["patternDiffAvg"] = pat_diff_avg
    stats["scrollChanges"] = scroll_changes
    pat_note = f" 键型：{' / '.join(top_pats)}（均难 {pat_diff_avg:.1f}）" if top_pats else ""
    sv_note = f" · 含 {len(scroll_changes)} 段动态变速(提前3s预警)" if scroll_changes else ""

    if diff == "NORMAL":
        comment = (
            f"【手机 M8 NORMAL · Lv.{level}】Deemo 宽琴键入门谱（span=2/3 占比 {int(round(stats['wideRatio']*100))}%），"
            f"0 十六分、0 叠键、≤2 指，平均 {stats['avgNps']:.2f} NPS。{pat_note}"
        )
    elif diff == "HARD":
        comment = (
            f"【手机 M8 HARD · Lv.{level}】顺滑 Catch 滑键弧 + 左右半区交替流 + 非对称双押，严格 ≤2 指 0 Vibro，"
            f"平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}"
        )
    elif diff == "MAXIMUM":
        comment = (
            f"【手机 M8 MAXIMUM · Lv.{level}】高速双指交替楼梯、跨轨 Catch 弧与重音宽键冲击，严格 ≤2 指 0 Vibro，"
            f"平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}{sv_note}"
        )
    else:
        comment = (
            f"【特制手机 M8 SC · Lv.{constant:.1f}】4 轨剥离重制触控旗舰（{features.get('backend', 'stem')}）："
            f"大跨度双指交替楼梯、复杂 Catch 弧线与非对称双押（严格 ≤2 指、0 Vibro），"
            f"平均 {stats['avgNps']:.2f} / 1s 峰值 {stats['peak1s']} NPS。{pat_note}{sv_note}"
        )
    return notes, level, constant, comment, stats
