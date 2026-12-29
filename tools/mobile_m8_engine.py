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
        "max_hands": 2,
        "min_same_lane_dt": 132,
        "allow_16th": False,
        "allow_critical": False,
        "max_hold_ratio": 0.11,
        "hold_cooldown_beats": 3.0,
        "wide_prob": 0.62,
        "catch_arc_len": (3, 4),
    },
    "MIDDLE": {
        "lv_range": (5, 8),
        "max_hands": 2,
        "min_same_lane_dt": 132,
        "allow_16th": False,
        "allow_critical": True,
        "max_hold_ratio": 0.125,
        "hold_cooldown_beats": 2.4,
        "wide_prob": 0.45,
        "catch_arc_len": (3, 5),
    },
    "HARD": {
        "lv_range": (6, 10),
        "max_hands": 3,
        "min_same_lane_dt": 130,
        "allow_16th": True,
        "allow_critical": True,
        "max_hold_ratio": 0.135,
        "hold_cooldown_beats": 2.0,
        "wide_prob": 0.32,
        "catch_arc_len": (3, 6),
    },
    "MAXIMUM": {
        "lv_range": (11, 14),
        "max_hands": 4,
        "min_same_lane_dt": 112,
        "allow_16th": True,
        "allow_critical": True,
        "max_hold_ratio": 0.145,
        "hold_cooldown_beats": 1.6,
        "wide_prob": 0.16,
        "catch_arc_len": (4, 7),
    },
    "SC": {
        "lv_range": (15, 18),
        "max_hands": 6,
        "min_same_lane_dt": 96,
        "allow_16th": True,
        "allow_critical": True,
        "max_hold_ratio": 0.14,
        "hold_cooldown_beats": 1.4,
        "wide_prob": 0.10,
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
    """带分难度多指上限（NORMAL<=2 / HARD<=3 / MAXIMUM<=4 / SC<=6）、滑块防撞走廊与零重叠守卫的 M8 时间线管理器。"""

    def __init__(self, duration_ms: int, max_hands: int = 2, min_same_lane_dt: int = 132) -> None:
        self.duration_ms = duration_ms
        self.max_hands = max(2, min(6, int(max_hands)))
        self.min_same_lane_dt = int(min_same_lane_dt)
        self.catch_same_lane_gap: int = 110 if self.min_same_lane_dt < 105 else 135
        self.catch_adj_time_pad: int = 75
        self.catch_corridor_time_pad: int = 85
        self.notes: List[dict] = []
        self.lane_intervals: List[List[Tuple[int, int]]] = [[] for _ in range(8)]
        self.hold_intervals: List[Tuple[int, int]] = []
        self.point_counts: Dict[int, int] = {}
        self.catch_chains: List[Tuple[int, int, int]] = []  # (start, end, lastLane)
        self.catch_notes: List[Tuple[int, int, int]] = []  # (t, l0, l1)
        self.non_catch_notes: List[Tuple[int, int, int, int]] = []  # (s, e, l0, l1)
        self.catch_corridors: List[Tuple[int, int, int, int]] = []  # (t_a, t_b, lmin, lmax)
        self._seq = 1

    def _corridor_clear_of_non_catch(self, ta: int, tb: int, cmin: int, cmax: int) -> bool:
        t0 = ta - self.catch_corridor_time_pad
        t1 = tb + self.catch_corridor_time_pad
        for os, oe, ol0, ol1 in self.non_catch_notes:
            if max(cmin, ol0) < min(cmax, ol1) and os <= t1 and oe >= t0:
                return False
        return True

    def _catch_tap_clear(self, lane: int, span: int, s: int, e: int, ntype: str) -> bool:
        """双向防重叠：确保 catch 与 tap/hold/critical 同轨留足 gap、同窗 ±75ms 至少空 1 轨且滑块弧走廊干净。"""
        l0 = int(lane)
        l1 = l0 + int(span)
        gap = self.catch_same_lane_gap
        adj_pad = self.catch_adj_time_pad
        cor_pad = self.catch_corridor_time_pad
        if ntype == "catch":
            for os, oe, ol0, ol1 in self.non_catch_notes:
                if max(l0, ol0) < min(l1, ol1):
                    # 同轨或跨 span 重叠：时间间距 >= gap
                    if not (s >= oe + gap or s + gap <= os):
                        return False
                elif l1 == ol0 or ol1 == l0:
                    # 紧邻轨道：±75ms 窗内留 1 轨缓冲防触控热区互抢
                    if s <= oe + adj_pad and s >= os - adj_pad:
                        return False
            # 防止与先前独立 catch 节点形成 0<dt<=240 & |Δlane|<=2 的隐式连线走廊穿过已有 Tap/Hold
            for pt, pl0, pl1 in self.catch_notes:
                dt_c = abs(s - pt)
                if 0 < dt_c <= 240 and abs(l0 - pl0) <= 2:
                    if not self._corridor_clear_of_non_catch(min(s, pt), max(s, pt), min(l0, pl0), max(l1, pl1)):
                        return False
            return True

        for ct, cl0, cl1 in self.catch_notes:
            if max(l0, cl0) < min(l1, cl1):
                if not (e + gap <= ct or s >= ct + gap):
                    return False
            elif l1 == cl0 or cl1 == l0:
                if not (e + adj_pad < ct or s > ct + adj_pad):
                    return False
        for ta, tb, cmin, cmax in self.catch_corridors:
            if max(l0, cmin) < min(l1, cmax):
                if not (e + cor_pad < ta or s > tb + cor_pad):
                    return False
        return True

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

    def _single_lane_no_vibro(self, lane: int, span: int, t: int, ntype: str, min_same_lane_dt: Optional[int] = None) -> bool:
        """按难度拦截单轨高频叠键（NORMAL/HARD>=130ms 严格 0 Vibro；MAXIMUM/SC 允许可控微纵连）。"""
        if ntype == "catch":
            return True
        lim = self.min_same_lane_dt if min_same_lane_dt is None else int(min_same_lane_dt)
        for ln in range(lane, lane + span):
            for s0, e0 in self.lane_intervals[ln]:
                if abs(t - s0) <= lim or abs(t - e0) <= lim:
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
        if not self._catch_tap_clear(lane, span, t, e, ntype):
            return False
        if joins_chain_idx is not None:
            # 延展已有滑链不新增手指
            return True
        if ntype == "hold":
            # 检查整个长条期间不会超当前难度手指上限
            if self._active_hands_at(t) >= self.max_hands:
                return False
            for s0, pcnt in self.point_counts.items():
                if t < s0 <= e and self._active_hands_at(s0) >= self.max_hands:
                    return False
            for hs, he in self.hold_intervals:
                overlap_t = max(t, hs)
                if overlap_t < min(e, he) and self._active_hands_at(overlap_t + 1) >= self.max_hands:
                    return False
            return True
        return self._active_hands_at(t) < self.max_hands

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
            self.non_catch_notes.append((t, e, int(lane), int(lane) + int(span)))
            self.point_counts[t] = self.point_counts.get(t, 0) + 1
        elif ntype == "catch":
            new_l0, new_l1 = int(lane), int(lane) + int(span)
            for pt, pl0, pl1 in self.catch_notes:
                dt_c = abs(t - pt)
                if 0 < dt_c <= 240 and abs(new_l0 - pl0) <= 2:
                    self.catch_corridors.append((min(t, pt), max(t, pt), min(new_l0, pl0), max(new_l1, pl1)))
            self.catch_notes.append((t, new_l0, new_l1))
            if joins_chain_idx is not None:
                cs, _, _ = self.catch_chains[joins_chain_idx]
                self.catch_chains[joins_chain_idx] = (cs, t, int(lane))
            else:
                self.catch_chains.append((t, t, int(lane)))
        else:
            self.non_catch_notes.append((t, e, int(lane), int(lane) + int(span)))
            self.point_counts[t] = self.point_counts.get(t, 0) + 1
        if span > 1:
            note["span"] = int(span)
        for ln in range(lane, lane + span):
            self.lane_intervals[ln].append((t, e))
        self.notes.append(note)
        return True

    def load_existing_notes(self, items: List[dict]) -> None:
        """将已通过防撞的既有音符装回时间线，以便安全执行全曲补漏与锚点兜底。"""
        ordered = sorted(items, key=lambda n: (int(n["timeMs"]), 0 if n.get("type") == "catch" else 1, int(n["lane"])))
        arc_last: Dict[int, Tuple[int, int, int]] = {}
        for n in ordered:
            t = int(n["timeMs"])
            ln = int(n["lane"])
            sp = int(n.get("span") or 1)
            nt = str(n.get("type") or "tap")
            e = int(n.get("endMs", t)) if nt == "hold" else t
            cp = dict(n)
            self.notes.append(cp)
            if nt == "hold":
                self.hold_intervals.append((t, e))
                self.non_catch_notes.append((t, e, ln, ln + sp))
                self.point_counts[t] = self.point_counts.get(t, 0) + 1
            elif nt == "catch":
                l0, l1 = ln, ln + sp
                arc_id = cp.get("_arc_id")
                if arc_id is not None and arc_id in arc_last:
                    pt, pl0, pl1 = arc_last[arc_id]
                    self.catch_corridors.append((min(t, pt), max(t, pt), min(l0, pl0), max(l1, pl1)))
                else:
                    for pt, pl0, pl1 in self.catch_notes:
                        dt_c = abs(t - pt)
                        if 0 < dt_c <= 240 and abs(l0 - pl0) <= 2:
                            self.catch_corridors.append((min(t, pt), max(t, pt), min(l0, pl0), max(l1, pl1)))
                self.catch_notes.append((t, l0, l1))
                if arc_id is not None:
                    arc_last[arc_id] = (t, l0, l1)
                # 按与 check_m8_max_hands 完全一致的连续链规则合并 [start, end]，防止链中段漏计占指
                joined_idx = None
                for ci in range(len(self.catch_chains) - 1, -1, -1):
                    cs, ce, cl = self.catch_chains[ci]
                    dt_ch = t - ce
                    if dt_ch > 240:
                        continue
                    if dt_ch >= 0 and abs(ln - cl) <= 2:
                        joined_idx = ci
                        break
                if joined_idx is not None:
                    cs, _, _ = self.catch_chains[joined_idx]
                    self.catch_chains[joined_idx] = (cs, t, ln)
                else:
                    self.catch_chains.append((t, t, ln))
            else:
                self.non_catch_notes.append((t, e, ln, ln + sp))
                self.point_counts[t] = self.point_counts.get(t, 0) + 1
            for sub_ln in range(ln, ln + sp):
                if 0 <= sub_ln < 8:
                    self.lane_intervals[sub_ln].append((t, e))
        self._seq = len(self.notes) + 1

    def add_catch_arc(
        self,
        start_t: float,
        dt: float,
        lanes: List[int],
        span: int = 1,
    ) -> int:
        """原子性添加顺滑 Catch 滑键弧（占 1 指），且确保弧首段与后续走廊无拦截 Tap/Hold。"""
        if len(lanes) < 2:
            return 0
        t0 = int(round(start_t))
        l0 = max(0, min(8 - span, int(lanes[0])))
        t1 = int(round(start_t + dt))
        l1 = max(0, min(8 - span, int(lanes[1])))
        if t1 - t0 > 230 or t1 - t0 < 68 or abs(l1 - l0) > 2:
            return 0
        # 原子性预判：前 2 颗节点与首段走廊均可无撞放入时才开始写入，避免残存孤立单点 catch
        if not self.can_add_note(l0, t0, "catch", span=span, joins_chain_idx=None, min_gap=36):
            return 0
        if not self.can_add_note(l1, t1, "catch", span=span, joins_chain_idx=None, min_gap=36):
            return 0
        c0_min, c0_max = min(l0, l1), max(l0 + span, l1 + span)
        if not self._corridor_clear_of_non_catch(t0, t1, c0_min, c0_max):
            return 0
        chain_idx = len(self.catch_chains)
        if not self.add_note(l0, t0, "catch", span=span, joins_chain_idx=None, min_gap=36):
            return 0
        self.notes[-1]["_arc_id"] = chain_idx
        added = 1
        prev_t = t0
        prev_l = l0
        for idx in range(1, len(lanes)):
            ti = int(round(start_t + idx * dt))
            li = max(0, min(8 - span, int(lanes[idx])))
            if ti - prev_t > 230 or ti - prev_t < 68 or abs(li - prev_l) > 2:
                break
            cmin, cmax = min(prev_l, li), max(prev_l + span, li + span)
            if not self._corridor_clear_of_non_catch(prev_t, ti, cmin, cmax):
                break
            if not self.can_add_note(li, ti, "catch", span=span, joins_chain_idx=chain_idx, min_gap=36):
                break
            if self.add_note(li, ti, "catch", span=span, joins_chain_idx=chain_idx, min_gap=36):
                self.notes[-1]["_arc_id"] = chain_idx
                self.catch_corridors.append((prev_t, ti, cmin, cmax))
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


def count_m8_catch_tap_overlaps(notes: List[dict], same_lane_gap: int = 135, adj_pad: int = 75, corridor_pad: int = 85) -> int:
    """与自动化测试完全同口径的 M8 catch 与 tap/hold/critical 重叠、紧邻及走廊碰撞审计。"""
    catches = sorted((n for n in notes if n.get("type") == "catch"), key=lambda x: int(x["timeMs"]))
    others = sorted((n for n in notes if n.get("type") != "catch"), key=lambda x: int(x["timeMs"]))
    if not catches or not others:
        return 0
    hits = 0
    j = 0
    for c in catches:
        ct = int(c["timeMs"])
        cl0 = int(c["lane"])
        cl1 = cl0 + int(c.get("span") or 1)
        while j < len(others) and int(others[j].get("endMs", others[j]["timeMs"])) < ct - same_lane_gap:
            j += 1
        k = j
        while k < len(others) and int(others[k]["timeMs"]) <= ct + same_lane_gap:
            o = others[k]
            k += 1
            os = int(o["timeMs"])
            oe = int(o.get("endMs", os)) if o.get("type") == "hold" else os
            ol0 = int(o["lane"])
            ol1 = ol0 + int(o.get("span") or 1)
            if max(cl0, ol0) < min(cl1, ol1):
                if not (ct >= oe + same_lane_gap or ct + same_lane_gap <= os):
                    hits += 1
            elif cl1 == ol0 or ol1 == cl0:
                if ct <= oe + adj_pad and ct >= os - adj_pad:
                    hits += 1
    # 滑块弧走廊碰撞检测
    import bisect
    ot_starts = [int(o["timeMs"]) for o in others]
    for i in range(1, len(catches)):
        a = catches[i - 1]
        b = catches[i]
        dt = int(b["timeMs"]) - int(a["timeMs"])
        if 0 < dt <= 240 and abs(int(b["lane"]) - int(a["lane"])) <= 2:
            cmin = min(int(a["lane"]), int(b["lane"]))
            cmax = max(int(a["lane"]) + int(a.get("span") or 1), int(b["lane"]) + int(b.get("span") or 1))
            t0 = int(a["timeMs"]) - corridor_pad
            t1 = int(b["timeMs"]) + corridor_pad
            lo = bisect.bisect_left(ot_starts, t0 - 4000)
            hi = bisect.bisect_right(ot_starts, t1)
            for k in range(lo, hi):
                o = others[k]
                os = int(o["timeMs"])
                oe = int(o.get("endMs", os)) if o.get("type") == "hold" else os
                ol0 = int(o["lane"])
                ol1 = ol0 + int(o.get("span") or 1)
                if max(cmin, ol0) < min(cmax, ol1) and os <= t1 and oe >= t0:
                    hits += 1
    return hits


def _compute_m8_stats(notes: List[dict], duration_ms: int, catch_gap: int = 135) -> dict:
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

    # 检测非法单轨 vibro（non-catch, dt <= 125ms；高难允许可控微纵连 >= 95ms）
    vibros = 0
    hard_overlaps = 0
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
            dt = ts[i] - ts[i - 1]
            if dt <= 125:
                vibros += 1
            if dt <= 85:
                hard_overlaps += 1

    max_h = check_m8_max_hands(notes)
    catch_ov = count_m8_catch_tap_overlaps(notes, same_lane_gap=catch_gap)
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
        "hardOverlaps": hard_overlaps,
        "catchTapOverlaps": catch_ov,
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

    if difficulty == "MIDDLE":
        # 目标均匀覆盖 Lv.5-8，严格桥接 M8 NORMAL(Lv.2-4) 与 HARD(Lv.7-10)
        score = 4.55 + (avg - 2.48) * 2.1 + max(0, pk - 5) * 0.10 + cr * 0.8
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(5, min(8, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    if difficulty == "HARD":
        score = 5.8 + (avg - 3.6) * 1.15 + max(0, pk - 8) * 0.12 + cr * 1.2 + max(0, stats.get("maxHands", 2) - 2) * 0.45
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(6, min(10, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    if difficulty == "MAXIMUM":
        score = 10.6 + (avg - 7.6) * 0.85 + max(0, pk - 14) * 0.12 + cr * 1.4 + max(0, stats.get("maxHands", 2) - 2) * 0.45
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(11, min(14, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    # M8 SC 魔王级: Lv.15-18 (avg 12.0-17.5+, peak 20-28+)
    if forced_level is not None:
        lv = max(15, min(18, forced_level))
    else:
        if avg >= 15.2 and pk >= 23:
            lv = 18
        elif avg >= 13.8 and pk >= 20:
            lv = 17
        elif avg >= 12.4:
            lv = 16
        else:
            lv = 15
    sub = (avg - 11.8) * 0.18 + (pk - 18) * 0.03 + cr * 0.55
    frac = max(0.1, min(0.9, 0.22 + (sub % 0.65)))
    return lv, round(lv + frac, 1)


def _compute_effective_music_bounds(rms: np.ndarray, hop_ms: float, duration_ms: int) -> Tuple[float, float, np.ndarray]:
    """统一用 500ms 滑动均值 RMS > 0.06 计算有效音乐结尾与平滑包络。"""
    win = max(1, int(round(500.0 / max(1.0, hop_ms))))
    if rms.size >= win:
        kernel = np.ones(win, dtype=np.float32) / float(win)
        smooth = np.convolve(rms, kernel, mode="same")
    else:
        smooth = rms
    idx60 = np.where(smooth > 0.06)[0]
    if idx60.size:
        music_end_ms = float(idx60[-1] * hop_ms)
    else:
        nz = np.where(rms > 0.04)[0]
        music_end_ms = float(nz[-1] * hop_ms) if nz.size else float(max(800, duration_ms - 600))
    music_end_ms = min(float(duration_ms), max(1000.0, music_end_ms))
    active_play_end = min(float(duration_ms) - 450.0, max(1200.0, music_end_ms - 120.0))
    return music_end_ms, active_play_end, smooth


def _thin_m8_notes_uniformly(
    notes: List[dict],
    target_budget: int,
    *,
    diff: str,
    max_hold_ratio: float,
    offset_ms: float,
    beat_ms: float,
    bar_ms: float,
    step_ms: float,
    play_start: float,
    sections: List[dict],
    voc_on: np.ndarray,
    drm_on: np.ndarray,
    oth_on: np.ndarray,
    hop_ms: float,
) -> List[dict]:
    """手游 M8 全曲按活跃窗口比例均匀抽稀（原子 Catch 弧不可拆碎、锁死尾锚点、守住 Hold 上限）。"""
    if not notes:
        return notes

    def _cap_holds(items: List[dict]) -> List[dict]:
        total = len(items)
        if total < 12:
            return items
        max_holds = int(math.floor(total * max_hold_ratio))
        hold_indices = [i for i, n in enumerate(items) if n.get("type") == "hold"]
        if len(hold_indices) <= max_holds:
            return items
        hold_indices.sort(
            key=lambda i: (
                int(items[i].get("endMs", items[i]["timeMs"])) - int(items[i]["timeMs"]),
                -int(items[i]["timeMs"]),
            )
        )
        for i in hold_indices[: len(hold_indices) - max_holds]:
            items[i]["type"] = "tap"
            items[i].pop("endMs", None)
        return items

    if len(notes) <= target_budget:
        return _cap_holds(notes)

    # 将 Catch 弧聚合为不可拆分的原子单元，避免抽稀产生碎点滑键
    units_by_arc: Dict[int, List[dict]] = {}
    all_units: List[List[dict]] = []
    for n in notes:
        arc_id = n.get("_arc_id")
        if arc_id is not None and n.get("type") == "catch":
            units_by_arc.setdefault(int(arc_id), []).append(n)
        else:
            all_units.append([n])
    for grp in units_by_arc.values():
        grp.sort(key=lambda x: int(x["timeMs"]))
        all_units.append(grp)

    win_ms = max(6000.0, bar_ms * 4.0)
    buckets: Dict[int, List[List[dict]]] = {}
    bucket_note_counts: Dict[int, int] = {}
    for u in all_units:
        t0 = float(u[0]["timeMs"])
        wk = max(0, int((t0 - play_start) / win_ms))
        buckets.setdefault(wk, []).append(u)
        bucket_note_counts[wk] = bucket_note_counts.get(wk, 0) + len(u)

    w_keys = sorted(buckets.keys())
    total_cands = len(notes)
    min_keep_base = 2 if diff == "NORMAL" else (3 if diff == "MIDDLE" else 4)
    quotas: Dict[int, int] = {}
    raw_floats: Dict[int, float] = {}
    used = 0
    for wk in w_keys:
        cnt = bucket_note_counts[wk]
        floor_k = min(cnt, min_keep_base)
        raw_k = target_budget * (cnt / total_cands)
        raw_floats[wk] = raw_k
        q_k = max(floor_k, min(cnt, int(math.floor(raw_k))))
        quotas[wk] = q_k
        used += q_k

    if used < target_budget:
        rem = target_budget - used
        order = sorted(w_keys, key=lambda wk: raw_floats[wk] - math.floor(raw_floats[wk]), reverse=True)
        for _ in range(len(w_keys) * 8):
            if rem <= 0:
                break
            changed = False
            for wk in order:
                if rem <= 0:
                    break
                if quotas[wk] < bucket_note_counts[wk]:
                    quotas[wk] += 1
                    rem -= 1
                    changed = True
            if not changed:
                break
    elif used > target_budget:
        rem = used - target_budget
        order = sorted(w_keys, key=lambda wk: (raw_floats[wk] - math.floor(raw_floats[wk]), -bucket_note_counts[wk]))
        for _ in range(len(w_keys) * 8):
            if rem <= 0:
                break
            changed = False
            for wk in order:
                if rem <= 0:
                    break
                floor_k = min(bucket_note_counts[wk], min_keep_base)
                if quotas[wk] > floor_k:
                    quotas[wk] -= 1
                    rem -= 1
                    changed = True
            if not changed:
                break

    def score_unit(u: List[dict]) -> float:
        n0 = u[0]
        t = float(n0["timeMs"])
        rel = (t - offset_ms) % max(1.0, bar_ms)
        beat_rel = (t - offset_ms) % max(1.0, beat_ms)
        is_down = rel < step_ms * 0.65 or (bar_ms - rel) < step_ms * 0.65
        is_beat = beat_rel < step_ms * 0.65 or (beat_ms - beat_rel) < step_ms * 0.65
        sec_l = _section_at(sections, t)
        sc = (
            _wmax(voc_on, hop_ms, t - 24, t + 24) * 0.55
            + _wmax(drm_on, hop_ms, t - 24, t + 24) * 0.60
            + _wmax(oth_on, hop_ms, t - 24, t + 24) * 0.35
        )
        if len(u) >= 2:
            sc += 1.45  # 完整 Catch 滑键弧作为特色手型优先保留
        if is_down:
            sc += 2.1
        elif is_beat:
            sc += 1.1
        if sec_l == "chorus":
            sc += 0.55
        if n0.get("type") == "critical":
            sc += 0.9
        elif n0.get("type") == "hold":
            sc += 0.25
        return sc

    last_wk = w_keys[-1]
    selected: List[dict] = []
    for wk in w_keys:
        u_list = buckets[wk]
        qk = max(1, min(bucket_note_counts[wk], quotas[wk]))
        if qk >= bucket_note_counts[wk]:
            for u in u_list:
                selected.extend(u)
            continue
        cur_picked: List[dict] = []
        pool = list(u_list)
        if wk == last_wk:
            # 锁死最后一个活跃窗口最靠尾端的原子单元
            tail_u = max(pool, key=lambda u: max(int(x.get("endMs", x["timeMs"])) for x in u))
            pool.remove(tail_u)
            cur_picked.extend(tail_u)
        pool.sort(key=lambda u: (score_unit(u), -int(u[0]["timeMs"])), reverse=True)
        for u in pool:
            if len(cur_picked) >= qk:
                break
            if len(cur_picked) + len(u) <= qk or (len(cur_picked) == 0):
                cur_picked.extend(u)
        selected.extend(cur_picked)

    selected.sort(key=lambda n: (int(n["timeMs"]), int(n["lane"]), str(n["type"])))
    selected = _cap_holds(selected)
    for idx, n in enumerate(selected, 1):
        n["id"] = f"n{idx}"
    return selected


def _ensure_m8_coverage_anchors(
    tl: _M8Timeline,
    *,
    diff: str,
    offset_ms: float,
    beat_ms: float,
    duration_ms: int,
    play_start: float,
    music_end_ms: float,
    smooth_rms: np.ndarray,
    hop_ms: float,
) -> None:
    """确保 M8 谱面尾段与中段有效音乐区间零断谱（通过 _M8Timeline 严守 maxHands / 0 overlap / 0 vibro）。"""
    step_gap = beat_ms * (2.0 if diff in ("NORMAL", "MIDDLE") else 1.0)
    safe_end = min(float(duration_ms) - 450.0, music_end_ms - 150.0)
    side_half = 0

    def try_place(t_i: int) -> bool:
        nonlocal side_half
        span = 2 if diff == "NORMAL" else 1
        candidates = (
            [0, 2, 1, 3, 4, 6, 5, 7]
            if side_half == 0
            else [4, 6, 5, 7, 0, 2, 1, 3]
        )
        for ln in candidates:
            cl = max(0, min(8 - span, ln))
            if tl.add_note(cl, t_i, "tap", span=span):
                side_half = 0 if cl >= 4 else 1
                return True
        if span > 1:
            for ln in candidates:
                if tl.add_note(ln, t_i, "tap", span=1):
                    side_half = 0 if ln >= 4 else 1
                    return True
        return False

    def fill_range(t_from: float, t_to: float, rms_th: float, force_last: bool = False) -> None:
        t = t_from
        placed = False
        while t <= t_to:
            e_val = _wavg(smooth_rms, hop_ms, t - 200.0, t + 200.0)
            if e_val >= rms_th or (force_last and not placed and t + step_gap > t_to):
                if try_place(int(round(t))):
                    placed = True
            t += step_gap
        if force_last and safe_end > t_from:
            cur_last = max((int(n.get("endMs", n["timeMs"])) for n in tl.notes), default=0)
            if music_end_ms - cur_last > 4500.0:
                try_place(int(round(safe_end)))

    # 1) 中段断档检查（> 14s 且区间内存在有效音乐）
    ordered = sorted(tl.notes, key=lambda n: (int(n["timeMs"]), int(n["lane"])))
    if len(ordered) >= 2:
        gaps: List[Tuple[float, float]] = []
        prev_end = max(int(ordered[0].get("endMs", ordered[0]["timeMs"])), int(ordered[0]["timeMs"]))
        for n in ordered[1:]:
            t0 = int(n["timeMs"])
            t1 = int(n.get("endMs", t0))
            if t0 - prev_end > 14000:
                gaps.append((float(prev_end), float(t0)))
            if t1 > prev_end:
                prev_end = t1
        for g0, g1 in gaps:
            seg_t0 = max(play_start, g0 + step_gap)
            seg_t1 = g1 - step_gap
            if seg_t1 > seg_t0 and _wmax(smooth_rms, hop_ms, g0 + 500.0, g1 - 500.0) >= 0.045:
                fill_range(seg_t0, seg_t1, rms_th=0.042, force_last=False)

    # 2) 尾段断谱检查（music_end_ms - last_end > 5s）
    last_end = max((int(n.get("endMs", n["timeMs"])) for n in tl.notes), default=0)
    if music_end_ms - last_end > 5000.0 and safe_end > last_end + 400.0:
        base_n = math.ceil(((last_end + step_gap) - offset_ms) / step_gap)
        t_start = max(float(last_end) + max(400.0, beat_ms * 0.5), offset_ms + base_n * step_gap)
        if t_start > safe_end:
            t_start = safe_end
        fill_range(t_start, safe_end, rms_th=0.038, force_last=True)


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

    music_end_ms, active_play_end, smooth_rms = _compute_effective_music_bounds(rms, hop_ms, duration_ms)
    active_idx = np.where(rms > 0.065)[0]
    first_ms = float(active_idx[0] * hop_ms) if active_idx.size else 600.0
    play_start = max(600.0, first_ms + 80.0)
    play_end = active_play_end

    total_slots = max(1, int((play_end - offset_ms) / step_ms))
    grid_times = np.array([offset_ms + s * step_ms for s in range(total_slots)], dtype=np.float32)
    valid_mask = (grid_times >= play_start) & (grid_times <= play_end)
    sample_idx = np.clip((grid_times[valid_mask] / hop_ms).astype(np.int32), 0, max(0, rms.size - 1))
    rms_floor = max(0.055, float(np.percentile(rms[sample_idx], 8)) * 0.72) if sample_idx.size else 0.06

    def q(arr: np.ndarray, p: float, fallback: float = 0.25) -> float:
        vals = arr[sample_idx] if sample_idx.size else arr
        nz = vals[vals > 0.03]
        return float(np.percentile(nz, p)) if nz.size >= 8 else fallback

    q_voc = {"NORMAL": q(voc_on, 64, 0.30), "MIDDLE": q(voc_on, 55, 0.26), "HARD": q(voc_on, 46, 0.22), "MAXIMUM": q(voc_on, 30, 0.16), "SC": q(voc_on, 16, 0.11)}[diff]
    q_drm = {"NORMAL": q(drm_on, 74, 0.36), "MIDDLE": q(drm_on, 62, 0.30), "HARD": q(drm_on, 50, 0.25), "MAXIMUM": q(drm_on, 34, 0.18), "SC": q(drm_on, 18, 0.12)}[diff]
    q_oth = {"NORMAL": q(oth_on, 72, 0.34), "MIDDLE": q(oth_on, 60, 0.29), "HARD": q(oth_on, 48, 0.24), "MAXIMUM": q(oth_on, 32, 0.17), "SC": q(oth_on, 18, 0.12)}[diff]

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
    middle_cap_nps = rng.uniform(2.42, 3.92) if target_level is None else (
        2.48 if target_level <= 5 else (2.98 if target_level == 6 else (3.48 if target_level == 7 else 3.98))
    )
    active_dur_sec = max(1.0, (play_end - play_start) / 1000.0)
    normal_budget = int(round(normal_cap_nps * active_dur_sec))
    middle_budget = int(round(middle_cap_nps * active_dur_sec))
    hard_cap_nps = 6.9
    max_cap_nps = 11.8
    hard_budget = int(round(hard_cap_nps * active_dur_sec))
    max_budget = int(round(max_cap_nps * active_dur_sec))

    tl = _M8Timeline(
        duration_ms,
        max_hands=spec["max_hands"],
        min_same_lane_dt=spec["min_same_lane_dt"],
    )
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
            want_catch_bar = is_chorus and abs(sweep_delta) >= 0.12 and (bar_start - last_catch_end) >= bar_ms * 3.0
        elif diff == "MIDDLE":
            want_catch_bar = (abs(sweep_delta) >= 0.10 or is_chorus) and (bar_start - last_catch_end) >= bar_ms * 2.1 and rng.random() < 0.36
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
                        arc_used = lanes[:added_c]
                        safe_opps = [ln for ln in range(8) if min(abs(ln - al) for al in arc_used) >= 2]
                        if safe_opps:
                            tl.add_note(rng.choice(safe_opps), int(round(arc_start)), "tap", span=1)
                    if diff == "NORMAL":
                        continue

        # v0.7 多指魔王乐句注入（HD 3指 / MX 4指 / SC 全面放开 4-5指 + 24分爆发 + 双长条夹交互 + 剪刀交错）
        if diff in ("MAXIMUM", "SC") and (is_chorus or is_pre) and bar_rms_e >= rms_floor * 1.15:
            phrase_roll = (bar + song_id) % (6 if diff == "SC" else 8)
            if diff == "SC" and is_chorus and phrase_roll == 0:
                # 4/5 押重拍轰炸 + 局部 3 押切分
                bombs = [
                    (0, [0, 2, 4, 6, 7], "critical"),
                    (2, [1, 3, 5], "tap"),
                    (4, [0, 2, 5, 7], "critical"),
                    (6, [1, 3, 4, 6], "tap"),
                    (8, [0, 3, 5, 7], "critical"),
                    (10, [1, 2, 4, 6], "tap"),
                    (12, [0, 1, 3, 5, 6], "critical"),
                    (14, [2, 4, 7], "tap"),
                ]
                for sl, lns, tp in bombs:
                    ti = int(round(bar_start + sl * step_ms))
                    if play_start <= ti <= play_end:
                        for ln in lns:
                            tl.add_note(ln, ti, tp, span=1)
                continue
            elif phrase_roll == 1:
                # 双轨同步双楼梯 / 剪刀反向交错流
                scissor = (bar % 2 == 1)
                seq_l = [0, 1, 2, 3, 4, 5, 6, 7] if scissor else [0, 1, 2, 3, 2, 1, 0, 1]
                seq_r = [7, 6, 5, 4, 3, 2, 1, 0] if scissor else [7, 6, 5, 4, 5, 6, 7, 6]
                stride = 1 if (diff == "SC" or is_chorus) else 2
                for idx_s, sl in enumerate(range(0, 16, stride)):
                    ti = int(round(bar_start + sl * step_ms))
                    if play_start <= ti <= play_end:
                        la = seq_l[idx_s % len(seq_l)]
                        lb = seq_r[idx_s % len(seq_r)]
                        tp = "critical" if sl in (0, 8) else "tap"
                        tl.add_note(la, ti, tp, span=1)
                        if lb != la:
                            tl.add_note(lb, ti, "tap", span=1)
                continue
            elif phrase_roll == 2 and hold_ratio_ok() and bar_start + bar_ms <= play_end:
                # 双长条锁手 + 内轨高速 16 分交互（4 指分脑）
                tl.add_note(0, int(round(bar_start)), "hold", end_ms=int(round(bar_start + beat_ms * 3.5)), span=1)
                tl.add_note(7, int(round(bar_start)), "hold", end_ms=int(round(bar_start + beat_ms * 3.5)), span=1)
                mid_seq = [2, 5, 3, 4, 2, 4, 3, 5] if (bar % 2 == 0) else [2, 3, 4, 5, 5, 4, 3, 2]
                for sl in range(16):
                    ti = int(round(bar_start + sl * step_ms))
                    if play_start <= ti <= play_end:
                        tl.add_note(mid_seq[sl % len(mid_seq)], ti, "critical" if sl in (0, 8) else "tap", span=1)
                last_hold_ms = bar_start
                continue
            elif phrase_roll == 3 and (diff == "SC" or is_chorus):
                # 双押高速交互海（左手双押 ↔ 右手双押）
                lp = [[0, 2], [1, 3]]
                rp = [[5, 7], [4, 6]]
                st_ch = 2 if diff == "MAXIMUM" else 1
                for k_c, sl in enumerate(range(0, 16, st_ch)):
                    ti = int(round(bar_start + sl * step_ms))
                    if play_start <= ti <= play_end:
                        pair = lp[(k_c // 2) % 2] if k_c % 2 == 0 else rp[(k_c // 2) % 2]
                        for ln in pair:
                            tl.add_note(ln, ti, "critical" if sl in (0, 8) else "tap", span=1)
                continue
            elif diff == "SC" and phrase_roll == 4 and is_chorus:
                # 24 分高速跨屏阶梯爆发（后 2 拍）接 4 押爆点
                for i in range(8):
                    ti = int(round(bar_start + i * step_ms))
                    if play_start <= ti <= play_end:
                        tl.add_note([0, 4, 2, 6, 1, 5, 3, 7][i], ti, "tap", span=1)
                burst = [0, 1, 2, 3, 4, 5, 6, 7, 5, 3, 1, 0] if bar % 2 == 0 else [7, 6, 5, 4, 3, 2, 1, 0, 2, 4, 6, 7]
                dt24 = beat_ms / 6.0
                for i, ln in enumerate(burst):
                    ti = int(round(bar_start + beat_ms * 2.0 + i * dt24))
                    if play_start <= ti <= play_end:
                        tl.add_note(ln, ti, "critical" if i == 0 else "tap", span=1)
                t_end = int(round(bar_start + beat_ms * 3.75))
                if play_start <= t_end <= play_end:
                    for ln in (0, 2, 5, 7):
                        tl.add_note(ln, t_end, "critical", span=1)
                continue
            elif diff == "SC" and phrase_roll == 5:
                # 可控微纵连转 4 押爆发 + 点划复合
                jl = 1 if bar % 2 == 0 else 6
                for sl in (0, 1, 2):
                    tl.add_note(jl, int(round(bar_start + sl * step_ms)), "tap", span=1, min_gap=32)
                for ln in (0, 3, 5, 7):
                    tl.add_note(ln, int(round(bar_start + beat_ms * 1.0)), "critical", span=1)
                tl.add_catch_arc(bar_start + beat_ms * 1.5, max(80.0, step_ms * 0.9), [2, 3, 4, 5, 6], span=1)
                for sl in (8, 10, 12):
                    tl.add_note(0, int(round(bar_start + sl * step_ms)), "tap", span=1)
                for ln in (0, 2, 5, 7):
                    tl.add_note(ln, int(round(bar_start + beat_ms * 3.5)), "critical", span=1)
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
            if diff == "MIDDLE" and slot % 2 == 1:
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
            elif diff == "MIDDLE":
                if is_downbeat or (is_backbeat and (s_e >= q_drm * 0.84 or primary >= p_th * 0.86)):
                    place = True
                elif is_8th and (primary >= p_th * (0.94 if is_chorus else 1.12) or (is_chorus and k_e >= q_drm * 0.90)):
                    place = True
            elif diff == "HARD":
                if is_downbeat or (is_backbeat and (s_e >= q_drm * 0.78 or primary >= p_th * 0.84)):
                    place = True
                elif is_8th and (primary >= p_th * (0.86 if is_chorus else 1.04) or d_e >= q_drm * 0.96):
                    place = True
                elif is_16th and is_chorus and (v_e >= q_voc * 1.32 or o_e >= q_oth * 1.35):
                    place = True
            elif diff == "MAXIMUM":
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
            elif diff in ("NORMAL", "MIDDLE") and rng.random() < spec["wide_prob"]:
                span = 3 if (diff == "NORMAL" and is_downbeat and rng.random() < 0.35) else 2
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

            # 多指非对称多押（HARD 3指 / MAXIMUM 4指 / SC 4-5指全面放开）
            want_chord = False
            chord_size = 2
            if diff == "MIDDLE":
                if is_downbeat and is_chorus and k_e > 0.34 and rng.random() < 0.45:
                    want_chord = True
                    chord_size = 2
            elif diff == "HARD":
                if is_downbeat and is_chorus and k_e > 0.30:
                    want_chord = True
                    chord_size = 3 if rng.random() < 0.45 else 2
            elif diff == "MAXIMUM":
                if (is_downbeat or (is_chorus and is_backbeat)) and (k_e > 0.24 or s_e > 0.26):
                    want_chord = True
                    chord_size = 4 if (is_downbeat and is_chorus and rng.random() < 0.38) else (3 if rng.random() < 0.55 else 2)
            elif diff == "SC":
                if is_downbeat or (is_chorus and sub == 0 and rng.random() < 0.78) or (is_chorus and sub == 2 and rng.random() < 0.50):
                    want_chord = True
                    chord_size = 5 if (is_downbeat and is_chorus and sc_intensity >= 0.9 and rng.random() < 0.28) else (4 if (is_downbeat or rng.random() < 0.42) else 3)

            if want_chord:
                if chord_size >= 5:
                    pick = rng.choice([(0, 2, 4, 6, 7), (0, 1, 3, 5, 7), (0, 2, 3, 5, 7)])
                elif chord_size == 4:
                    pick = rng.choice([(0, 2, 5, 7), (1, 3, 4, 6), (0, 3, 4, 7), (1, 2, 5, 6)])
                elif chord_size == 3:
                    pick = rng.choice([(0, 3, 6), (1, 4, 7), (0, 2, 5), (2, 5, 7), (1, 3, 6)])
                else:
                    pick = (rng.randint(0, 2), rng.randint(5, 7))
                ok_any = False
                for cl in pick:
                    if tl.add_note(cl, t_i, ntype, span=1):
                        ok_any = True
                if ok_any:
                    last_t_ms = t_ms
                    last_lane = pick[-1]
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

    # 先按活跃窗口均匀抽稀超预算音符（保护原子 Catch 弧与尾锚点），再执行全曲均衡补强与断档兜底
    exported_pre = tl.export()
    if diff in ("NORMAL", "MIDDLE", "HARD", "MAXIMUM"):
        target_budget = {
            "NORMAL": normal_budget,
            "MIDDLE": middle_budget,
            "HARD": hard_budget,
            "MAXIMUM": max_budget,
        }[diff]
        exported_pre = _thin_m8_notes_uniformly(
            exported_pre,
            target_budget,
            diff=diff,
            max_hold_ratio=float(spec["max_hold_ratio"]),
            offset_ms=offset_ms,
            beat_ms=beat_ms,
            bar_ms=bar_ms,
            step_ms=step_ms,
            play_start=play_start,
            sections=sections,
            voc_on=voc_on,
            drm_on=drm_on,
            oth_on=oth_on,
            hop_ms=hop_ms,
        )
    tl = _M8Timeline(
        duration_ms,
        max_hands=spec["max_hands"],
        min_same_lane_dt=spec["min_same_lane_dt"],
    )
    tl.load_existing_notes(exported_pre)

    # v0.7 多指密度补强（按活跃窗口轮询均摊，杜绝扎堆后半段造成中段空白断档）
    target_min = 0.0
    if diff == "SC":
        target_min = 12.6 if sc_intensity < 0.72 else (14.2 if sc_intensity < 0.90 else 15.6)
    elif diff == "MAXIMUM":
        target_min = 8.6
    elif diff == "HARD":
        target_min = 4.6
    elif diff == "MIDDLE":
        target_min = 2.48

    dur_s = max(1.0, active_dur_sec)
    if target_min > 0 and (tl.count_notes() / dur_s) < target_min:
        need = int(round((target_min - tl.count_notes() / dur_s) * dur_s))
        win_ms_b = max(6000.0, bar_ms * 4.0)
        by_win: Dict[int, List[Tuple[float, int]]] = {}
        for s in range(total_slots):
            t_ms = offset_ms + s * step_ms
            if t_ms < play_start or t_ms > play_end:
                continue
            if diff == "HARD" and s % 2 == 1 and _wmax(drm_on, hop_ms, t_ms - 25, t_ms + 25) < q_drm * 0.9:
                continue
            if diff == "MIDDLE" and s % 2 == 1:
                continue
            if _wavg(rms, hop_ms, t_ms - 25, t_ms + 35) < rms_floor * 0.95:
                continue
            sec_l = _section_at(sections, t_ms)
            e = _wmax(drm_on, hop_ms, t_ms - 25, t_ms + 25) * 0.45 + _wmax(voc_on, hop_ms, t_ms - 25, t_ms + 25) * 0.35 + _wmax(oth_on, hop_ms, t_ms - 25, t_ms + 25) * 0.20
            boost = 0.45 if sec_l == "chorus" else (0.22 if sec_l == "pre-chorus" else 0.0)
            wk = max(0, int((t_ms - play_start) / win_ms_b))
            by_win.setdefault(wk, []).append((e + boost, int(round(t_ms))))
        for wk in by_win:
            by_win[wk].sort(key=lambda x: x[0], reverse=True)
        w_order = sorted(by_win.keys())
        cands: List[Tuple[float, int]] = []
        depth = 0
        while True:
            got = False
            for wk in w_order:
                lst = by_win[wk]
                if depth < len(lst):
                    cands.append(lst[depth])
                    got = True
            if not got:
                break
            depth += 1
        added = 0
        for _pass in range(2 if diff == "HARD" else 3):
            if added >= need:
                break
            for _, t_i in cands:
                if added >= need:
                    break
                order = list(range(8))
                rng.shuffle(order)
                for ln in order:
                    if tl.add_note(ln, t_i, "tap", span=1):
                        added += 1
                        break

    # 尾段与中段有效音乐锚点兜底（严守 maxHands / catchTapOverlaps==0 / vibros==0）
    _ensure_m8_coverage_anchors(
        tl,
        diff=diff,
        offset_ms=offset_ms,
        beat_ms=beat_ms,
        duration_ms=duration_ms,
        play_start=play_start,
        music_end_ms=music_end_ms,
        smooth_rms=smooth_rms,
        hop_ms=hop_ms,
    )

    notes = tl.export()
    for n in notes:
        n.pop("_arc_id", None)
    stats = _compute_m8_stats(notes, duration_ms, catch_gap=tl.catch_same_lane_gap)
    assert stats["maxHands"] <= spec["max_hands"], f"M8 {diff} maxHands={stats['maxHands']} > {spec['max_hands']}!"
    assert stats["catchTapOverlaps"] == 0, f"M8 {diff} catchTapOverlaps={stats['catchTapOverlaps']} != 0!"
    if diff in ("NORMAL", "MIDDLE", "HARD"):
        assert stats["vibros"] == 0, f"M8 {diff} vibros={stats['vibros']} != 0!"
    else:
        assert stats["hardOverlaps"] == 0, f"M8 {diff} hardOverlaps={stats['hardOverlaps']} != 0!"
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
    elif diff == "MIDDLE":
        comment = (
            f"【手机 M8 MIDDLE · Lv.{level}】衔接 NORMAL 与 HARD 的纯双指中级过渡谱（≤2 指、0 Vibro、0 十六分）："
            f"流畅 8 分交替 + 适中宽琴键与顺滑 Catch 弧，平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}"
        )
    elif diff == "HARD":
        comment = (
            f"【手机 M8 HARD · Lv.{level}】3 指进阶多押（实测峰值 {stats['maxHands']} 指）、顺滑 Catch 弧与交替流，"
            f"严格 0 Vibro，平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}"
        )
    elif diff == "MAXIMUM":
        comment = (
            f"【手机 M8 MAXIMUM · Lv.{level}】4 指多押高难（实测峰值 {stats['maxHands']} 指）："
            f"双押交互海、双楼梯、剪刀交错与双长条锁手，平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}{sv_note}"
        )
    else:
        comment = (
            f"【手机 M8 SC 魔王 · Lv.{constant:.1f}】多指全面放开（实测峰值 {stats['maxHands']} 指）："
            f"4/5 押重拍轰炸、剪刀交错、双长条夹交互、点划地狱与 24 分爆发，"
            f"平均 {stats['avgNps']:.2f} / 1s 峰值 {stats['peak1s']} NPS。{pat_note}{sv_note}"
        )
    return notes, level, constant, comment, stats
