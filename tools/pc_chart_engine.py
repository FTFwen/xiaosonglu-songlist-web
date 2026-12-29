#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl PC 端独立谱面引擎（4B / 6B）

彻底与手游 M8 分端，严守 `catch == 0`。
基于 4 轨音频特征（vocals / drums[kick,snare,hihat] / bass / other）与 4/4 小节 16 格网格（8分/16分），
落实 osu!mania 4K/6K 与 DJMAX RESPECT V 经典键型词典：
- 切（Syncopation）：16 分反拍切分（slot in {1,3,6,7,11,14} + 前留气口）
- 楼梯（Staircase / 折返）：音高驱动顺向 4 音与 6-8 音折返楼梯（6B 含 Denim 错位交替）
  解除 cur_run>=3 误杀，仅禁止无旋律驱动的 >=10 音周期死循环螺旋
- 叠（Jack / Minijack）：底鼓/军鼓/同音高重复音节驱动的受控短纵连
  HARD: 8 分 2 连；MAXIMUM: 16 分 2 连；SC: 16 分 2-3 连与 Chordjack
- 双押 Hold / LN Counter：长音人声/贝斯延音 -> 1-2 轨 Hold（含 DF/JK 双押 Hold & Side Hold）
- Jumpstream / Handstream / Chordjack：副歌 kick+vocal 2K JS，三重重音 3K HS（MX顶/SC）
- 克制短 Vibro（仅 SC Lv.17-18 Boss）：军鼓滚奏/Drop 巅峰 dt in [75,105]ms，单段 <=6 颗，后接 >=1 拍松弛
"""

from __future__ import annotations

import math
import random
from typing import Dict, List, Optional, Tuple
import bisect

import numpy as np

try:
    from pattern_taxonomy import (
        analyze_measure_stems,
        detect_song_soflan_changes,
        evaluate_pattern_difficulty,
        select_pc_measure_pattern,
    )
except ImportError:
    from tools.pattern_taxonomy import (
        analyze_measure_stems,
        detect_song_soflan_changes,
        evaluate_pattern_difficulty,
        select_pc_measure_pattern,
    )


# 难度等级标尺（PC 4B/6B，覆盖 Lv.1-18）
PC_LEVEL_SPECS: Dict[str, dict] = {
    "NORMAL": {
        "lv_range": (2, 5),
        "allow_16th": False,
        "allow_jack": False,
        "allow_vibro": False,
        "allow_side": False,
        "allow_side_hold": False,
        "allow_critical": False,
        "allow_hs": False,
        "max_hold_ratio": 0.11,
        "hold_cooldown_beats": 3.0,
    },
    "MIDDLE": {
        "lv_range": (5, 8),
        "allow_16th": True,
        "allow_jack": False,
        "allow_vibro": False,
        "allow_side": False,
        "allow_side_hold": False,
        "allow_critical": False,
        "allow_hs": False,
        "max_hold_ratio": 0.125,
        "hold_cooldown_beats": 2.4,
    },
    "HARD": {
        "lv_range": (6, 10),
        "allow_16th": True,
        "allow_jack": True,
        "allow_vibro": False,
        "allow_side": False,
        "allow_side_hold": False,
        "allow_critical": True,
        "allow_hs": False,
        "max_hold_ratio": 0.135,
        "hold_cooldown_beats": 2.0,
    },
    "MAXIMUM": {
        "lv_range": (11, 13),
        "allow_16th": True,
        "allow_jack": True,
        "allow_vibro": False,
        "allow_side": True,
        "allow_side_hold": True,
        "allow_critical": True,
        "allow_hs": True,
        "max_hold_ratio": 0.15,
        "hold_cooldown_beats": 1.6,
    },
    "SC": {
        "lv_range": (14, 18),
        "allow_16th": True,
        "allow_jack": True,
        "allow_vibro": True,
        "allow_side": True,
        "allow_side_hold": True,
        "allow_critical": True,
        "allow_hs": True,
        "max_hold_ratio": 0.145,
        "hold_cooldown_beats": 1.5,
    },
}

SECTION_DENSITY_MULT = {
    "intro": 0.62,
    "verse": 0.78,
    "pre-chorus": 0.92,
    "chorus": 1.22,
    "bridge": 0.66,
    "outro": 0.54,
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


def _compute_peak_1s(notes: List[dict], duration_ms: int) -> int:
    if not notes:
        return 0
    times = sorted(int(n["timeMs"]) for n in notes)
    peak = 0
    left = 0
    for right, t in enumerate(times):
        while times[left] < t - 999:
            left += 1
        cnt = right - left + 1
        if cnt > peak:
            peak = cnt
    return peak


def _compute_pc_stats(notes: List[dict], duration_ms: int, bpm: float) -> dict:
    dur_s = max(1.0, duration_ms / 1000.0)
    total = len(notes)
    avg_nps = total / dur_s
    peak_1s = _compute_peak_1s(notes, duration_ms)

    # 双押/多押组数
    by_t: Dict[int, List[dict]] = {}
    for n in notes:
        by_t.setdefault(int(n["timeMs"]), []).append(n)
    chord_2 = sum(1 for grp in by_t.values() if sum(1 for x in grp if isinstance(x["lane"], int)) == 2)
    chord_3p = sum(1 for grp in by_t.values() if sum(1 for x in grp if isinstance(x["lane"], int)) >= 3)
    chord_groups = chord_2 + chord_3p
    chord_ratio = chord_groups / max(1, len(by_t))

    # 楼梯（|Δlane|==1, 连续 >=3 步）与 Jack（|Δlane|==0, dt<=240ms）
    main = sorted((n for n in notes if isinstance(n["lane"], int)), key=lambda x: (x["timeMs"], x["lane"]))
    step_ms = 60000.0 / bpm / 4.0
    sub16 = 0
    jacks = 0
    vibros = 0
    stair_notes = 0
    run = 1
    prev_t = -99999
    prev_l = -99
    for n in main:
        t = int(n["timeMs"])
        l = int(n["lane"])
        dt = t - prev_t
        if dt > 0:
            if dt <= step_ms * 1.28:
                sub16 += 1
            if abs(l - prev_l) == 1 and dt <= 420:
                run += 1
                if run >= 4:
                    stair_notes += 1
            else:
                run = 1
        prev_t, prev_l = t, l

    by_lane: Dict[int, List[int]] = {}
    for n in main:
        by_lane.setdefault(int(n["lane"]), []).append(int(n["timeMs"]))
    max_rapid_run = 1
    for times in by_lane.values():
        times.sort()
        run_r = 1
        for i in range(1, len(times)):
            dt = times[i] - times[i - 1]
            if dt <= 240:
                jacks += 1
            if dt <= 145:
                run_r += 1
                if run_r > max_rapid_run:
                    max_rapid_run = run_r
                if run_r >= 3:
                    vibros += 1
            else:
                run_r = 1

    holds = sum(1 for n in notes if n["type"] in ("hold", "side_hold"))
    hold_ratio = holds / max(1, total)

    return {
        "total": total,
        "avgNps": round(avg_nps, 2),
        "peak1s": peak_1s,
        "chord2": chord_2,
        "chord3p": chord_3p,
        "chordRatio": round(chord_ratio, 3),
        "sub16Ratio": round(sub16 / max(1, len(main)), 3),
        "stairRatio": round(stair_notes / max(1, len(main)), 3),
        "jacks": jacks,
        "vibros": vibros,
        "maxRapidRun125": max_rapid_run,
        "holdRatio": round(hold_ratio, 3),
    }


def _calibrate_pc_level(
    difficulty: str,
    mode: str,
    bpm: float,
    stats: dict,
    forced_level: Optional[int] = None,
) -> Tuple[int, float]:
    """按真实 BPM、NPS、峰值密度与键型复杂度自动定级并给出精确小数定数。"""
    avg = stats["avgNps"]
    pk = stats["peak1s"]
    cr = stats["chordRatio"]
    sr = stats["sub16Ratio"]
    mode_bonus = 0.35 if mode == "6B" else 0.0

    if difficulty == "NORMAL":
        # 目标 Lv.2-5，使 75%+ 落在 Lv.3-4（均匀分布在 3 与 4）
        if forced_level is not None:
            lv = max(2, min(5, forced_level))
            return lv, round(lv + max(0.0, min(0.9, (avg - 1.0) * 0.45)), 1)
        if avg < 1.32:
            lv = 2
            const = round(2.0 + max(0.0, min(0.9, (avg - 0.9) * 1.8)), 1)
        elif avg < 1.72:
            lv = 3
            const = round(3.0 + max(0.0, min(0.9, (avg - 1.32) / 0.40 * 0.9)), 1)
        elif avg < 2.28:
            lv = 4
            const = round(4.0 + max(0.0, min(0.9, (avg - 1.72) / 0.56 * 0.9)), 1)
        else:
            lv = 5
            const = round(5.0 + max(0.0, min(0.9, (avg - 2.28) / 0.55 * 0.85)), 1)
        return lv, const

    if difficulty == "MIDDLE":
        # 目标均匀覆盖 Lv.5-8，桥接 PC 4B NORMAL(Lv.2-5) 与 HARD(Lv.6-10)
        score = 5.0 + (avg - 2.32) * 2.0 + max(0, pk - 5) * 0.12 + sr * 0.8 + cr * 1.0 + mode_bonus
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(5, min(8, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    if difficulty == "HARD":
        score = 5.6 + (avg - 2.9) * 1.55 + max(0, pk - 7) * 0.14 + sr * 1.0 + cr * 1.2 + mode_bonus
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(6, min(10, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    if difficulty == "MAXIMUM":
        score = 10.7 + (avg - 5.5) * 0.82 + max(0, pk - 12) * 0.12 + cr * 1.4 + mode_bonus
        lv = forced_level if forced_level is not None else int(round(score))
        lv = max(11, min(13, lv))
        frac = max(0.0, min(0.9, score - lv + 0.45))
        return lv, round(lv + frac, 1)

    # SC: Lv.14-18 (Lv.14-15 avg 8.5-11 / pk 16-20; Lv.16-17 avg 10.5-13.5 / pk 20-24; Lv.18 avg 13-16+ / pk 24-30+)
    if forced_level is not None:
        lv = max(14, min(18, forced_level))
    else:
        if avg >= 13.0 and pk >= 23:
            lv = 18
        elif avg >= 11.4 and pk >= 20:
            lv = 17
        elif avg >= 10.2 and pk >= 18:
            lv = 16
        elif avg >= 9.0:
            lv = 15
        else:
            lv = 14
    sub_score = (avg - 8.2) * 0.15 + (pk - 15) * 0.04 + cr * 0.6 + sr * 0.4
    frac = max(0.1, min(0.9, 0.25 + (sub_score % 0.65)))
    return lv, round(lv + frac, 1)


class _PCTimeline:
    def __init__(self, mode: str, duration_ms: int) -> None:
        self.lc = 6 if mode == "6B" else 4
        self.duration_ms = duration_ms
        self.lanes: Dict[object, List[Tuple[int, int, str, dict]]] = {
            ln: [] for ln in list(range(self.lc)) + ["L", "R"]
        }
        self._seq = 1

    def can_place(self, lane: object, start_ms: int, end_ms: int, min_gap: int = 38) -> bool:
        if lane not in self.lanes or start_ms < 0 or end_ms > self.duration_ms or end_ms < start_ms:
            return False
        for s0, e0, _, _ in self.lanes[lane]:
            if not (end_ms + min_gap <= s0 or start_ms >= e0 + min_gap):
                return False
        return True

    def add(self, lane: object, time_ms: int, ntype: str = "tap", end_ms: Optional[int] = None, min_gap: int = 38) -> bool:
        t = int(round(time_ms))
        if ntype in ("hold", "side_hold"):
            if end_ms is None:
                return False
            e = int(round(end_ms))
            if e - t < 150 or not self.can_place(lane, t, e, min_gap=min_gap):
                return False
            n = {"id": f"n{self._seq}", "timeMs": t, "lane": lane, "type": ntype, "endMs": e}
            self._seq += 1
            self.lanes[lane].append((t, e, ntype, n))
            return True
        if not self.can_place(lane, t, t, min_gap=min_gap):
            return False
        n = {"id": f"n{self._seq}", "timeMs": t, "lane": lane, "type": ntype}
        self._seq += 1
        self.lanes[lane].append((t, t, ntype, n))
        return True

    def is_lane_busy(self, lane: int, t_ms: int, pad: int = 40) -> bool:
        for s0, e0, nt, _ in self.lanes[lane]:
            if nt == "hold":
                if s0 - pad <= t_ms <= e0 + pad:
                    return True
            else:
                if abs(t_ms - s0) < pad:
                    return True
        return False

    def last_hit_before(self, lane: int, t_ms: int) -> int:
        best = -999999
        for s0, e0, _, _ in self.lanes[lane]:
            if s0 < t_ms and e0 > best:
                best = e0
        return best

    def rapid_run_if_added(self, lane: int, t_ms: int, dt_limit: int = 145) -> int:
        """计算在 lane 的 t_ms 放置一个音符后会形成的 dt<=dt_limit 连续单轨纵连长度。"""
        ts = sorted(int(s0) for s0, _, _, _ in self.lanes[lane])
        # 向前数
        left_run = 0
        cur = t_ms
        for s0 in reversed(ts):
            if s0 >= cur:
                continue
            if cur - s0 <= dt_limit:
                left_run += 1
                cur = s0
            else:
                break
        # 向后数
        right_run = 0
        cur = t_ms
        for s0 in ts:
            if s0 <= cur:
                continue
            if s0 - cur <= dt_limit:
                right_run += 1
                cur = s0
            else:
                break
        return left_run + 1 + right_run

    def free_lanes(self, t_ms: int, pad: int = 42) -> List[int]:
        return [ln for ln in range(self.lc) if not self.is_lane_busy(ln, t_ms, pad=pad)]

    def count_notes(self) -> int:
        return sum(len(v) for v in self.lanes.values())

    def count_holds(self) -> int:
        return sum(1 for v in self.lanes.values() for _, _, nt, _ in v if nt in ("hold", "side_hold"))

    def export(self) -> List[dict]:
        out: List[dict] = []
        for items in self.lanes.values():
            for _, _, _, n in items:
                out.append(n)
        out.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
        for idx, n in enumerate(out, 1):
            n["id"] = f"n{idx}"
        return out


def _break_dead_dna_loops(notes: List[dict], lc: int, min_lane_dt: int = 115) -> List[dict]:
    """按时间戳聚合单音序列，仅打破 >=8 音连续相邻/周期往复死循环，严格遵守 min_lane_dt，保留 4-7 音楼梯。"""
    notes.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
    by_t_idx: Dict[int, List[int]] = {}
    for i, n in enumerate(notes):
        if isinstance(n.get("lane"), int):
            by_t_idx.setdefault(int(n["timeMs"]), []).append(i)
    times = sorted(by_t_idx.keys())
    if len(times) < 8:
        return notes

    def lane_safe(idx_self: int, new_lane: int, t: int, min_gap: int) -> bool:
        for j in range(max(0, idx_self - 30), min(len(notes), idx_self + 31)):
            if j == idx_self or not isinstance(notes[j].get("lane"), int):
                continue
            if int(notes[j]["lane"]) != new_lane:
                continue
            nj_s = int(notes[j]["timeMs"])
            nj_e = int(notes[j].get("endMs", nj_s))
            if nj_s - min_gap < t < nj_e + min_gap:
                return False
        return True

    safe_gap = max(115, int(min_lane_dt))
    run_len = 0
    prev_t = -99999
    prev_l = -99
    for t in times:
        idxs = by_t_idx[t]
        if len(idxs) >= 2 or t - prev_t > 430:
            run_len = 1 if len(idxs) == 1 else 0
            prev_l = int(notes[idxs[0]]["lane"]) if len(idxs) == 1 else -99
            prev_t = t
            continue
        idx = idxs[0]
        n = notes[idx]
        l = int(n["lane"])
        if run_len == 0 or abs(l - prev_l) == 1:
            run_len += 1
            if run_len >= 8 and n.get("type") == "tap":
                cands = [c for c in range(lc) if abs(c - prev_l) >= 2]
                cands.sort(key=lambda c: -abs(c - l))
                swapped = False
                for cand in cands:
                    if lane_safe(idx, cand, t, min_gap=safe_gap):
                        n["lane"] = cand
                        l = cand
                        run_len = 1
                        swapped = True
                        break
                if not swapped and lane_safe(idx, prev_l, t, min_gap=max(190, safe_gap)):
                    n["lane"] = prev_l
                    l = prev_l
                    run_len = 1
        else:
            run_len = 1
        prev_t = t
        prev_l = l

    notes.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
    for i, n in enumerate(notes, 1):
        n["id"] = f"n{i}"
    return notes


def _cap_rapid_lane_runs(
    notes: List[dict],
    lc: int,
    max_run: int,
    min_lane_dt: int,
    dt_limit: int = 132,
    protected_windows: Optional[List[Tuple[float, float]]] = None,
) -> List[dict]:
    """硬性守卫：确保非保护区间内任意单轨 dt<=dt_limit 连续纵连绝不超过 max_run。

    超限音符优先迁移至空闲且不形成长纵连的其他轨道，保持 JS/HS 密度与打击感；若无合法轨道则剔除。
    """
    notes.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
    p_wins = protected_windows or []

    def is_protected(t_ms: int) -> bool:
        for ws, we in p_wins:
            if ws <= t_ms <= we:
                return True
        return False

    # 按轨建立时间戳列表以做精确扫描
    drop_ids = set()
    kept_by_lane: Dict[int, List[int]] = {ln: [] for ln in range(lc)}
    used_at_t: Dict[int, set] = {}
    for n in notes:
        if not isinstance(n.get("lane"), int):
            continue
        used_at_t.setdefault(int(n["timeMs"]), set()).add(int(n["lane"]))

    for n in notes:
        if not isinstance(n.get("lane"), int):
            continue
        t = int(n["timeMs"])
        ln = int(n["lane"])
        if is_protected(t):
            kept_by_lane[ln].append(t)
            continue

        # 计算若保留在 ln 的连续 dt<=dt_limit 纵连长度
        def run_len_on(cand_lane: int) -> int:
            ts = kept_by_lane[cand_lane]
            r = 1
            cur = t
            for prev_t in reversed(ts):
                if cur - prev_t <= dt_limit:
                    r += 1
                    cur = prev_t
                else:
                    break
            return r

        def gap_ok_on(cand_lane: int) -> bool:
            ts = kept_by_lane[cand_lane]
            if not ts:
                return True
            return (t - ts[-1]) >= min_lane_dt

        if run_len_on(ln) <= max_run:
            kept_by_lane[ln].append(t)
            continue

        # 优先挪到其他空闲且不形成长纵连的轨道
        used = used_at_t.get(t, set())
        if n.get("type") == "tap":
            cands = [c for c in range(lc) if c not in used and gap_ok_on(c) and run_len_on(c) <= max_run]
            if cands:
                # 选距上次击打最久的轨道，自然形成跨手交替
                cands.sort(key=lambda c: (kept_by_lane[c][-1] if kept_by_lane[c] else -999999))
                new_ln = cands[0]
                used.discard(ln)
                used.add(new_ln)
                n["lane"] = new_ln
                kept_by_lane[new_ln].append(t)
                continue
        drop_ids.add(n["id"])

    if drop_ids:
        notes = [n for n in notes if n["id"] not in drop_ids]
    notes.sort(key=lambda n: (n["timeMs"], str(n["lane"]), n["type"]))
    for i, n in enumerate(notes, 1):
        n["id"] = f"n{i}"
    return notes


def place_restrained_pc_sides(
    notes: List[dict],
    mode: str,
    diff: str,
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    sections: List[dict],
    play_start: float,
    play_end: float,
    rng: random.Random,
) -> List[dict]:
    """为 PC 4B/6B MAXIMUM 与 SC 谱面投放极致克制且顺手的侧轨音符（L/R）。

    规则要点：
    1. NORMAL / MIDDLE / HARD 严守 0 侧键，直接原样返回；
    2. 按模式与难度控制硬上限与最小冷却间隔，杜绝高频切指；
    3. 优先在段落首拍（chorus/pre-chorus/bridge/outro）与小节首拍重拍处投放；
    4. 自动择手避让同侧手主轨（4B: L={0,1}/R={2,3}; 6B: L={0,1,2}/R={3,4,5}），
       绝不在同侧 Hold 区间内投放，且严格遵守 ±85ms 同侧零硬撞红线；
    5. 仅在长音延音强且该侧全程空闲时少量升级为 side_hold（整曲最多 2~3 颗）。
    """
    diff_u = str(diff or "").upper()
    if diff_u in ("NORMAL", "MIDDLE", "HARD"):
        return notes

    # 先清理可能残留的任何侧轨音符，确保所有侧轨均由本函数统一规划
    main_notes = [n for n in notes if n.get("type") not in ("side", "side_hold")]
    if diff_u not in ("MAXIMUM", "SC"):
        return main_notes

    mode_u = str(mode or "4B").upper()
    lc = 6 if mode_u == "6B" else 4
    left_lanes = {0, 1} if lc == 4 else {0, 1, 2}
    right_lanes = {2, 3} if lc == 4 else {3, 4, 5}

    dur_min = max(0.5, float(duration_ms) / 60000.0)
    safe_bpm = max(40.0, float(bpm))
    beat_ms = 60000.0 / safe_bpm
    bar_ms = beat_ms * 4.0

    # 按模式与难度计算预算硬上限、下限目标与最小间隔
    if diff_u == "MAXIMUM":
        if mode_u == "6B":
            max_cap = min(12, max(4, int(round(dur_min * 2.8))))
            min_gap_ms = max(6500.0, beat_ms * 10.0)
            min_floor = min(max_cap, 4)
        else:
            max_cap = min(10, max(4, int(round(dur_min * 2.4))))
            min_gap_ms = max(7500.0, beat_ms * 12.0)
            min_floor = min(max_cap, 4)
        max_side_holds = 2
    else:  # SC
        if mode_u == "6B":
            max_cap = min(20, max(10, int(round(dur_min * 4.8))))
            min_gap_ms = max(4200.0, beat_ms * 7.0)
            min_floor = min(max_cap, 10)
        else:
            max_cap = min(18, max(8, int(round(dur_min * 4.2))))
            min_gap_ms = max(4800.0, beat_ms * 8.0)
            min_floor = min(max_cap, 8)
        max_side_holds = 3

    # 构建左右手主轨占用索引（单点时间戳 + Hold 区间）
    hand_points: Dict[str, List[int]] = {"L": [], "R": []}
    hand_holds: Dict[str, List[Tuple[int, int]]] = {"L": [], "R": []}
    for n in main_notes:
        ln = n.get("lane")
        if not isinstance(ln, int):
            continue
        side_key = "L" if ln in left_lanes else ("R" if ln in right_lanes else None)
        if side_key is None:
            continue
        t0 = int(n["timeMs"])
        hand_points[side_key].append(t0)
        if n.get("type") == "hold":
            e0 = int(n.get("endMs", t0))
            hand_holds[side_key].append((t0, e0))
    hand_points["L"].sort()
    hand_points["R"].sort()
    hand_holds["L"].sort()
    hand_holds["R"].sort()

    def count_conflicts(side_key: str, t_i: int, half_win: int) -> int:
        pts = hand_points[side_key]
        lo = bisect.bisect_left(pts, t_i - half_win)
        hi = bisect.bisect_right(pts, t_i + half_win)
        cnt = hi - lo
        for hs, he in hand_holds[side_key]:
            if hs - half_win <= t_i <= he + half_win:
                cnt += 1
        return cnt

    def in_hold_window(side_key: str, t_i: int, pad: int) -> bool:
        for hs, he in hand_holds[side_key]:
            if hs - pad <= t_i <= he + pad:
                return True
        return False

    def is_side_clean(side_key: str, t_i: int, win: int) -> bool:
        # 严禁在同侧正在按住的 Hold 区间内投放，且同侧在 win 内零冲突
        hard_hold_pad = max(win, 90)
        if in_hold_window(side_key, t_i, hard_hold_pad):
            return False
        return count_conflicts(side_key, t_i, win) == 0

    def is_hold_path_clear(side_key: str, t0: int, t1: int, pre_pad: int = 90, post_pad: int = 180) -> bool:
        pts = hand_points[side_key]
        lo = bisect.bisect_left(pts, t0 - pre_pad)
        hi = bisect.bisect_right(pts, t1 + post_pad)
        if hi > lo:
            return False
        for hs, he in hand_holds[side_key]:
            if not (t1 + post_pad < hs or t0 - pre_pad > he):
                return False
        return True

    # 读取音频特征，用于评估重拍打击感与延音长度
    rms = _get_stem(features, "np_rms", "rms")
    kick_on = _get_stem(features, "kick_onset", "np_perc_low")
    snare_on = _get_stem(features, "snare_onset", "np_perc_mid")
    hihat_on = _get_stem(features, "hihat_onset", "np_perc_high")
    drm_on = _get_stem(features, "drums_onset", "np_perc_flux")
    voc_sus = _get_stem(features, "vocals_sustain", "np_harm")
    bas_sus = _get_stem(features, "bass_sustain", "low")

    active_rms = rms[rms > 0.05]
    rms_floor = max(0.055, float(np.percentile(active_rms, 10)) * 0.72) if active_rms.size else 0.06

    # 识别关键乐段进入点（每个乐段首拍只匹配最近的一个小节首拍）
    n_bars = max(1, int(math.ceil((play_end - offset_ms) / bar_ms)))
    sec_head_bars: Dict[int, str] = {}
    key_sec_labels = ("chorus", "pre-chorus", "bridge", "outro")
    for sec in sections or []:
        lbl = str(sec.get("label") or "")
        if lbl not in key_sec_labels:
            continue
        sec_t = float(sec.get("startMs", 0.0))
        if sec_t < play_start - beat_ms or sec_t > play_end - 250.0:
            continue
        nearest_bar = int(round((sec_t - offset_ms) / bar_ms))
        if 0 <= nearest_bar < n_bars:
            bar_t = offset_ms + nearest_bar * bar_ms
            if abs(bar_t - sec_t) <= beat_ms * 1.5:
                # 若同小节被多个乐段命中，优先保留 chorus
                prev_lbl = sec_head_bars.get(nearest_bar)
                if prev_lbl != "chorus":
                    sec_head_bars[nearest_bar] = lbl

    sec_head_bonus = {
        "chorus": 2.40,
        "pre-chorus": 1.65,
        "bridge": 1.40,
        "outro": 1.15,
    }
    sec_body_bonus = {
        "chorus": 0.65,
        "pre-chorus": 0.30,
        "verse": 0.12,
        "bridge": 0.10,
        "intro": 0.05,
        "outro": 0.05,
    }

    # 第一梯队候选：段落首拍 + 小节首拍（downbeat）
    # 第二梯队候选：仅当极端密集满流曲主候选干净点不足下限时启用（第 3 拍 / 第 2,4 拍强重拍）
    primary_cands: List[Tuple[float, int, bool, bool]] = []
    secondary_cands: List[Tuple[float, int, bool, bool]] = []

    safe_end = min(float(play_end) - 220.0, float(duration_ms) - 350.0)
    for bar in range(n_bars):
        bar_t = offset_ms + bar * bar_ms
        if bar_t < play_start or bar_t > safe_end:
            continue
        local_rms = _wavg(rms, hop_ms, bar_t - 30.0, bar_t + 60.0)
        if local_rms < rms_floor:
            continue

        sec_label = _section_at(sections, bar_t + beat_ms * 0.5)
        head_lbl = sec_head_bars.get(bar)
        is_sec_head = head_lbl is not None

        k_e = _wmax(kick_on, hop_ms, bar_t - 32.0, bar_t + 32.0)
        s_e = _wmax(snare_on, hop_ms, bar_t - 32.0, bar_t + 32.0)
        hh_e = _wmax(hihat_on, hop_ms, bar_t - 28.0, bar_t + 28.0)
        d_e = _wmax(drm_on, hop_ms, bar_t - 30.0, bar_t + 30.0)
        accent = 0.45 * k_e + 0.30 * s_e + 0.25 * max(hh_e, d_e)

        score = (
            (sec_head_bonus.get(head_lbl, 0.0) if is_sec_head else 0.0)
            + sec_body_bonus.get(sec_label, 0.08)
            + accent * 1.25
            + rng.uniform(0.0, 0.03)
        )
        t_i = int(round(bar_t))
        if 0 <= t_i <= duration_ms - 200:
            primary_cands.append((score, t_i, is_sec_head, True))

        # 采集同小节内的次级正拍重音（仅作为满流 SC 干净点不足时的后备）
        for beat_off, mult in ((2.0, 0.68), (1.0, 0.48), (3.0, 0.48)):
            sub_t = bar_t + beat_off * beat_ms
            if sub_t < play_start or sub_t > safe_end:
                continue
            sub_rms = _wavg(rms, hop_ms, sub_t - 25.0, sub_t + 50.0)
            if sub_rms < rms_floor * 1.10:
                continue
            sk = _wmax(kick_on, hop_ms, sub_t - 30.0, sub_t + 30.0)
            ss = _wmax(snare_on, hop_ms, sub_t - 30.0, sub_t + 30.0)
            sh = _wmax(hihat_on, hop_ms, sub_t - 26.0, sub_t + 26.0)
            sd = _wmax(drm_on, hop_ms, sub_t - 28.0, sub_t + 28.0)
            s_acc = 0.40 * sk + 0.35 * ss + 0.25 * max(sh, sd)
            s_score = (sec_body_bonus.get(sec_label, 0.08) + s_acc * 1.15) * mult + rng.uniform(0.0, 0.02)
            st_i = int(round(sub_t))
            if 0 <= st_i <= duration_ms - 200:
                secondary_cands.append((s_score, st_i, False, False))

    primary_cands.sort(key=lambda x: x[0], reverse=True)
    secondary_cands.sort(key=lambda x: x[0], reverse=True)

    # 选中的点列表: (timeMs, ok_L, ok_R, is_sec_head, is_downbeat)
    selected: List[Tuple[int, bool, bool, bool, bool]] = []
    selected_times: List[int] = []

    def try_select(
        cands: List[Tuple[float, int, bool, bool]],
        req_win: int,
        target_limit: int,
    ) -> None:
        for _, t_i, is_head, is_db in cands:
            if len(selected) >= target_limit:
                break
            if any(abs(t_i - pt) < min_gap_ms for pt in selected_times):
                continue
            ok_l = is_side_clean("L", t_i, req_win)
            ok_r = is_side_clean("R", t_i, req_win)
            if not ok_l and not ok_r:
                continue
            selected.append((t_i, ok_l, ok_r, is_head, is_db))
            selected_times.append(t_i)

    # 阶段 1：严格 ±220ms 零冲突（优先在段落首拍与小节首拍择优）
    try_select(primary_cands, req_win=220, target_limit=max_cap)

    # 阶段 2：若干净点未达预算，放宽至 ±110ms（仍严格守住 ±90ms / ±85ms 零硬撞）
    if len(selected) < max_cap:
        try_select(primary_cands, req_win=110, target_limit=max_cap)
    if len(selected) < min_floor:
        try_select(secondary_cands, req_win=220, target_limit=min_floor)
    if len(selected) < min_floor:
        try_select(secondary_cands, req_win=110, target_limit=min_floor)

    # 阶段 3：极端高速满流曲兜底，严守 ±90ms（高于 ±85ms 绝对红线）零硬撞
    if len(selected) < min_floor:
        try_select(primary_cands, req_win=90, target_limit=min_floor)
    if len(selected) < min_floor:
        try_select(secondary_cands, req_win=90, target_limit=min_floor)

    # 按时间升序排列，再统一做左右手舒适交替分配与少量 side_hold 升级
    selected.sort(key=lambda x: x[0])
    assigned: List[Tuple[int, str, bool, bool]] = []
    last_side: Optional[str] = None
    for t_i, ok_l, ok_r, is_head, is_db in selected:
        if ok_l and not ok_r:
            chosen = "L"
        elif ok_r and not ok_l:
            chosen = "R"
        else:
            # 两侧均通过当前窗口时，优先选择 ±220ms 更空闲的一侧；同等空闲则 L/R 温和交替
            c_l = count_conflicts("L", t_i, 220)
            c_r = count_conflicts("R", t_i, 220)
            if c_l < c_r:
                chosen = "L"
            elif c_r < c_l:
                chosen = "R"
            else:
                if last_side == "L":
                    chosen = "R"
                elif last_side == "R":
                    chosen = "L"
                else:
                    chosen = "L"
        assigned.append((t_i, chosen, is_head, is_db))
        last_side = chosen

    # 升级少量 side_hold（整曲不超过 2~3 颗，且要求该侧长条全程无任何主轨占用）
    side_notes: List[dict] = []
    side_hold_count = 0
    for idx, (t_i, chosen_side, is_head, is_db) in enumerate(assigned):
        made_hold = False
        if (is_db or is_head) and side_hold_count < max_side_holds:
            b_sus = _wavg(bas_sus, hop_ms, float(t_i), float(t_i) + 120.0)
            v_sus = _wavg(voc_sus, hop_ms, float(t_i), float(t_i) + 120.0)
            if b_sus >= 0.54 or v_sus >= 0.58:
                sh_len = int(round(min(beat_ms * 1.5, min_gap_ms * 0.35)))
                end_i = t_i + sh_len
                next_same_t = duration_ms + 99999
                for nxt_t, nxt_side, _, _ in assigned[idx + 1:]:
                    if nxt_side == chosen_side:
                        next_same_t = nxt_t
                        break
                if (
                    sh_len >= 180
                    and end_i <= min(int(play_end) - 80, duration_ms - 80)
                    and end_i + 350 < next_same_t
                    and is_hold_path_clear(chosen_side, t_i, end_i, pre_pad=90, post_pad=180)
                ):
                    side_notes.append({
                        "id": "",
                        "timeMs": t_i,
                        "lane": chosen_side,
                        "type": "side_hold",
                        "endMs": end_i,
                    })
                    side_hold_count += 1
                    made_hold = True
        if not made_hold:
            side_notes.append({
                "id": "",
                "timeMs": t_i,
                "lane": chosen_side,
                "type": "side",
            })

    out = list(main_notes) + side_notes
    out.sort(key=lambda n: (int(n["timeMs"]), str(n["lane"]), str(n.get("type", "tap"))))
    for i, n in enumerate(out, 1):
        n["id"] = f"n{i}"
    return out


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


def _thin_pc_notes_uniformly(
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
    active_play_end: float,
    sections: List[dict],
    voc_on: np.ndarray,
    drm_on: np.ndarray,
    oth_on: np.ndarray,
    hop_ms: float,
) -> List[dict]:
    """全曲按活跃窗口比例均匀抽稀（杜绝前段耗尽预算截断后半段），并锁死尾段锚点与 Hold 占比上限。"""
    if not notes:
        return notes

    def _cap_holds(items: List[dict]) -> List[dict]:
        total = len(items)
        if total < 12:
            return items
        max_holds = int(math.floor(total * max_hold_ratio))
        hold_indices = [i for i, n in enumerate(items) if n.get("type") in ("hold", "side_hold")]
        if len(hold_indices) <= max_holds:
            return items
        # 优先保留成对双押 Hold，先将最短的非成对 Hold 降级为 Tap
        hold_by_t: Dict[int, int] = {}
        for i in hold_indices:
            t_i = int(items[i]["timeMs"])
            hold_by_t[t_i] = hold_by_t.get(t_i, 0) + 1
        hold_indices.sort(
            key=lambda i: (
                1 if hold_by_t.get(int(items[i]["timeMs"]), 0) >= 2 else 0,
                int(items[i].get("endMs", items[i]["timeMs"])) - int(items[i]["timeMs"]),
                -int(items[i]["timeMs"]),
            )
        )
        excess = len(hold_indices) - max_holds
        for i in hold_indices[:excess]:
            n = items[i]
            n["type"] = "side" if n.get("type") == "side_hold" else "tap"
            n.pop("endMs", None)
        return items

    if len(notes) <= target_budget:
        return _cap_holds(notes)

    win_ms = max(6000.0, bar_ms * 4.0)
    buckets: Dict[int, List[dict]] = {}
    for n in notes:
        t = float(n["timeMs"])
        w_idx = max(0, int((t - play_start) / win_ms))
        buckets.setdefault(w_idx, []).append(n)

    w_keys = sorted(buckets.keys())
    total_cands = len(notes)
    # 预计算每窗最低保底（保证任何活跃窗口都不被抽空）
    min_keep_base = 2 if diff == "NORMAL" else (3 if diff == "MIDDLE" else 4)
    quotas: Dict[int, int] = {}
    raw_floats: Dict[int, float] = {}
    used = 0
    for wk in w_keys:
        cnt = len(buckets[wk])
        floor_k = min(cnt, min_keep_base)
        raw_k = target_budget * (cnt / total_cands)
        raw_floats[wk] = raw_k
        q_k = max(floor_k, min(cnt, int(math.floor(raw_k))))
        quotas[wk] = q_k
        used += q_k

    # 调整配额使 sum(quotas) == target_budget（优先按小数余数增减）
    if used < target_budget:
        rem = target_budget - used
        order = sorted(w_keys, key=lambda wk: raw_floats[wk] - math.floor(raw_floats[wk]), reverse=True)
        guard = 0
        while rem > 0 and guard < len(w_keys) * 8:
            changed = False
            for wk in order:
                if rem <= 0:
                    break
                if quotas[wk] < len(buckets[wk]):
                    quotas[wk] += 1
                    rem -= 1
                    changed = True
            if not changed:
                break
            guard += 1
    elif used > target_budget:
        rem = used - target_budget
        order = sorted(
            w_keys,
            key=lambda wk: (raw_floats[wk] - math.floor(raw_floats[wk]), -len(buckets[wk])),
        )
        guard = 0
        while rem > 0 and guard < len(w_keys) * 8:
            changed = False
            for wk in order:
                if rem <= 0:
                    break
                floor_k = min(len(buckets[wk]), min_keep_base)
                if quotas[wk] > floor_k:
                    quotas[wk] -= 1
                    rem -= 1
                    changed = True
            if not changed:
                break
            guard += 1

    # 统计双押 Hold 时间戳（成对保护）
    hold_t_counts: Dict[int, int] = {}
    for n in notes:
        if n.get("type") == "hold":
            ti = int(n["timeMs"])
            hold_t_counts[ti] = hold_t_counts.get(ti, 0) + 1

    def score_note(n: dict) -> float:
        t = float(n["timeMs"])
        ti = int(n["timeMs"])
        rel = (t - offset_ms) % max(1.0, bar_ms)
        beat_rel = (t - offset_ms) % max(1.0, beat_ms)
        is_down = rel < step_ms * 0.65 or (bar_ms - rel) < step_ms * 0.65
        is_beat = beat_rel < step_ms * 0.65 or (beat_ms - beat_rel) < step_ms * 0.65
        is_8th = (t - offset_ms) % max(1.0, beat_ms * 0.5) < step_ms * 0.65
        sec_l = _section_at(sections, t)
        v_e = _wmax(voc_on, hop_ms, t - 24, t + 24)
        d_e = _wmax(drm_on, hop_ms, t - 24, t + 24)
        o_e = _wmax(oth_on, hop_ms, t - 24, t + 24)
        sc = (v_e * 0.55 + d_e * 0.60 + o_e * 0.35)
        if is_down:
            sc += 2.2
        elif is_beat:
            sc += 1.15
        elif is_8th:
            sc += 0.45
        if sec_l == "chorus":
            sc += 0.55
        if n.get("type") == "critical":
            sc += 1.0
        elif n.get("type") == "hold":
            sc += 0.55 if hold_t_counts.get(ti, 0) >= 2 else 0.20
        return sc

    last_wk = w_keys[-1]
    selected: List[dict] = []
    for wk in w_keys:
        items = buckets[wk]
        qk = max(1, min(len(items), quotas[wk]))
        if qk >= len(items):
            selected.extend(items)
            continue
        # 按时间分桶（同时间戳按组评分），锁死尾窗末颗音符，确保不丢尾锚点
        if wk == last_wk:
            tail_anchor = max(items, key=lambda n: (int(n.get("endMs", n["timeMs"])), int(n["timeMs"])))
            rest = [n for n in items if n is not tail_anchor]
            rest_ranked = sorted(rest, key=lambda n: (score_note(n), -int(n["timeMs"])), reverse=True)
            picked = [tail_anchor] + rest_ranked[: max(0, qk - 1)]
            # 若选入了成对 Hold 中的一半，尽量把另一半替换进来
            selected.extend(picked)
        else:
            # 轻微防扎堆：同时间戳第 1 颗全分，第 2+ 颗微降（双押 Hold 保留原分）
            by_t: Dict[int, List[dict]] = {}
            for n in items:
                by_t.setdefault(int(n["timeMs"]), []).append(n)
            scored: List[Tuple[float, dict]] = []
            for ti, grp in by_t.items():
                grp_sorted = sorted(grp, key=score_note, reverse=True)
                is_pair_hold = sum(1 for x in grp if x.get("type") == "hold") >= 2
                for gi, n in enumerate(grp_sorted):
                    base_s = score_note(n)
                    if gi > 0 and not (is_pair_hold and n.get("type") == "hold"):
                        base_s -= 0.45 * gi
                    scored.append((base_s, n))
            scored.sort(key=lambda x: x[0], reverse=True)
            selected.extend(n for _, n in scored[:qk])

    selected.sort(key=lambda n: (int(n["timeMs"]), 0 if isinstance(n["lane"], int) else 1, str(n["lane"])))
    # 重新编号
    selected = _cap_holds(selected)
    for idx, n in enumerate(selected, 1):
        n["id"] = f"n{idx}"
    return selected


def _ensure_pc_coverage_anchors(
    notes: List[dict],
    *,
    lc: int,
    diff: str,
    lane_min_dt: int,
    offset_ms: float,
    beat_ms: float,
    duration_ms: int,
    play_start: float,
    music_end_ms: float,
    smooth_rms: np.ndarray,
    hop_ms: float,
) -> List[dict]:
    """确保 PC 谱面尾段与中段有效音乐区间均无大段空白断谱（严守 lane_min_dt 与零重叠）。"""
    out = list(notes)
    out.sort(key=lambda n: (int(n["timeMs"]), 0 if isinstance(n["lane"], int) else 1, str(n["lane"])))
    step_gap = beat_ms * (2.0 if diff in ("NORMAL", "MIDDLE") else 1.0)
    safe_end = min(float(duration_ms) - 450.0, music_end_ms - 150.0)
    # 构建现有轨道占用区间
    lane_busy: Dict[int, List[Tuple[int, int]]] = {ln: [] for ln in range(lc)}
    for n in out:
        if isinstance(n.get("lane"), int):
            t0 = int(n["timeMs"])
            t1 = int(n.get("endMs", t0))
            lane_busy[int(n["lane"])].append((t0, t1))

    def can_put(ln: int, t_i: int) -> bool:
        for s, e in lane_busy[ln]:
            if t_i >= s - lane_min_dt and t_i <= e + lane_min_dt:
                return False
        return True

    def add_anchor_span(t_from: float, t_to: float, rms_th: float, force_last: bool = False) -> None:
        nonlocal next_lane
        t = t_from
        placed_any = False
        while t <= t_to:
            t_i = int(round(t))
            e_val = _wavg(smooth_rms, hop_ms, t - 200.0, t + 200.0)
            if e_val >= rms_th or (force_last and not placed_any and t + step_gap > t_to):
                for off in range(lc):
                    cand = (next_lane + off) % lc
                    if can_put(cand, t_i):
                        out.append({"id": "tmp", "timeMs": t_i, "lane": cand, "type": "tap"})
                        lane_busy[cand].append((t_i, t_i))
                        next_lane = (cand + 1) % lc
                        placed_any = True
                        break
            t += step_gap
        # 若末尾仍距 safe_end 较远且 safe_end 有音，补一颗收尾音符
        if force_last and safe_end > t_from:
            cur_last = max((int(n.get("endMs", n["timeMs"])) for n in out), default=0)
            if music_end_ms - cur_last > 4500.0:
                t_i = int(round(safe_end))
                for off in range(lc):
                    cand = (next_lane + off) % lc
                    if can_put(cand, t_i):
                        out.append({"id": "tmp", "timeMs": t_i, "lane": cand, "type": "tap"})
                        lane_busy[cand].append((t_i, t_i))
                        next_lane = (cand + 1) % lc
                        break

    next_lane = 0
    # 1) 中段断档检查（> 14s 且区间内存在有效音乐）
    if len(out) >= 2:
        gaps: List[Tuple[float, float]] = []
        prev_end = max(int(out[0].get("endMs", out[0]["timeMs"])), int(out[0]["timeMs"]))
        for n in out[1:]:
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
                add_anchor_span(seg_t0, seg_t1, rms_th=0.042, force_last=False)

    # 2) 尾段断谱检查（music_end_ms - last_end > 5s）
    last_end = max((int(n.get("endMs", n["timeMs"])) for n in out), default=0)
    if music_end_ms - last_end > 5000.0 and safe_end > last_end + 400.0:
        # 对齐到最近的拍网格起点，确保踩拍自然
        base_n = math.ceil(((last_end + step_gap) - offset_ms) / step_gap)
        t_start = max(float(last_end) + max(400.0, beat_ms * 0.5), offset_ms + base_n * step_gap)
        if t_start > safe_end:
            t_start = safe_end
        add_anchor_span(t_start, safe_end, rms_th=0.038, force_last=True)

    out.sort(key=lambda n: (int(n["timeMs"]), 0 if isinstance(n["lane"], int) else 1, str(n["lane"])))
    for idx, n in enumerate(out, 1):
        n["id"] = f"n{idx}"
    return out


def generate_pc_chart(
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    mode: str,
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
    生成 PC 4B / 6B 独立谱面（严守 catch == 0）。
    返回: (notes, level, constant, chart_comment, stats)
    """
    diff = difficulty.upper()
    if diff not in PC_LEVEL_SPECS:
        diff = "HARD"
    spec = PC_LEVEL_SPECS[diff]
    lc = 6 if mode == "6B" else 4
    rng = random.Random(seed if seed is not None else hash((song_id, song_name, mode, diff)) & 0xFFFFFFFF)

    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0  # 16分音符网格
    bar_ms = beat_ms * 4.0

    # 读取 4 轨特征（兼容回退）
    rms = _get_stem(features, "np_rms", "rms")
    voc_rms = _get_stem(features, "vocals_rms", "mid")
    voc_on = _get_stem(features, "vocals_onset", "np_harm_flux")
    voc_sus = _get_stem(features, "vocals_sustain", "np_harm")
    voc_act = _get_stem(features, "vocals_active", "mid")
    voc_pitch = _get_stem(features, "vocals_pitch", "np_pitch")
    drm_on = _get_stem(features, "drums_onset", "np_perc_flux")
    kick_on = _get_stem(features, "kick_onset", "np_perc_low")
    snare_on = _get_stem(features, "snare_onset", "np_perc_mid")
    hihat_on = _get_stem(features, "hihat_onset", "np_perc_high")
    bas_rms = _get_stem(features, "bass_rms", "low")
    bas_on = _get_stem(features, "bass_onset", "np_perc_low")
    bas_sus = _get_stem(features, "bass_sustain", "low")
    oth_on = _get_stem(features, "other_onset", "np_harm_flux")
    oth_pitch = _get_stem(features, "other_pitch", "np_pitch")
    oth_sus = _get_stem(features, "other_sustain", "np_harm")
    novelty = _get_stem(features, "np_novelty", "novelty")
    pitch = _get_stem(features, "np_pitch", "pitch")

    # 有效音频边界（严禁无声凑密；统一 500ms 滑动均值 RMS > 0.06 定位有效音乐结尾）
    music_end_ms, active_play_end, smooth_rms = _compute_effective_music_bounds(rms, hop_ms, duration_ms)
    active_idx = np.where(rms > 0.065)[0]
    first_ms = float(active_idx[0] * hop_ms) if active_idx.size else 600.0
    play_start = max(600.0, first_ms + 80.0)
    play_end = active_play_end

    # 歌词句首/句尾窗口索引
    def in_vocal_phrase(t_ms: float) -> bool:
        for p in phrases:
            if p["startMs"] - 100 <= t_ms <= p["endMs"] + 100:
                return True
        return False

    # 阈值基准（自适应全曲动态范围）
    total_slots = max(1, int((play_end - offset_ms) / step_ms))
    grid_times = np.array([offset_ms + s * step_ms for s in range(total_slots)], dtype=np.float32)
    valid_mask = (grid_times >= play_start) & (grid_times <= play_end)
    sample_idx = np.clip((grid_times[valid_mask] / hop_ms).astype(np.int32), 0, max(0, rms.size - 1))
    active_rms_vals = rms[sample_idx]
    rms_floor = max(0.055, float(np.percentile(active_rms_vals, 8)) * 0.72) if active_rms_vals.size else 0.06

    def q(arr: np.ndarray, p: float, fallback: float = 0.25) -> float:
        vals = arr[sample_idx] if sample_idx.size else arr
        nz = vals[vals > 0.03]
        return float(np.percentile(nz, p)) if nz.size >= 8 else fallback

    q_voc = {
        "NORMAL": q(voc_on, 64, 0.30),
        "MIDDLE": q(voc_on, 54, 0.26),
        "HARD": q(voc_on, 44, 0.22),
        "MAXIMUM": q(voc_on, 30, 0.16),
        "SC": q(voc_on, 16, 0.11),
    }[diff]
    q_drm = {
        "NORMAL": q(drm_on, 74, 0.36),
        "MIDDLE": q(drm_on, 62, 0.30),
        "HARD": q(drm_on, 50, 0.25),
        "MAXIMUM": q(drm_on, 34, 0.18),
        "SC": q(drm_on, 18, 0.12),
    }[diff]
    q_oth = {
        "NORMAL": q(oth_on, 72, 0.34),
        "MIDDLE": q(oth_on, 60, 0.29),
        "HARD": q(oth_on, 48, 0.24),
        "MAXIMUM": q(oth_on, 32, 0.17),
        "SC": q(oth_on, 18, 0.12),
    }[diff]
    q_nov = {
        "NORMAL": q(novelty, 66, 0.32),
        "MIDDLE": q(novelty, 54, 0.26),
        "HARD": q(novelty, 42, 0.20),
        "MAXIMUM": q(novelty, 26, 0.14),
        "SC": q(novelty, 14, 0.09),
    }[diff]

    # SC 子档位密度目标（覆盖 Lv.14-18）
    sc_intensity = 0.55
    if diff == "SC":
        if sc_tier == "boss" or (target_level is not None and target_level >= 18):
            sc_intensity = 1.00
        elif sc_tier == "high" or (target_level is not None and target_level >= 16):
            sc_intensity = 0.78
        elif target_level is not None and target_level <= 14:
            sc_intensity = 0.45
        else:
            sc_intensity = 0.62

    # 预计算 4/4 小节结构
    n_bars = max(1, int(math.ceil((play_end - offset_ms) / bar_ms)))
    tl = _PCTimeline(mode, duration_ms)

    # 状态变量
    last_lane = 0
    last_t_ms = -99999.0
    last_hold_ms = -99999.0
    last_chord_ms = -99999.0
    last_vibro_end = -99999.0
    vibro_windows: List[Tuple[float, float]] = []
    vibro_cooldown_windows: List[Tuple[float, float]] = []
    # 单轨连续 dt<=132ms 高频纵连硬上限
    max_rapid_run = 2 if diff == "MAXIMUM" else (3 if diff == "SC" else 1)

    def in_vibro_cooldown(t_ms: float) -> bool:
        for ws, we in vibro_cooldown_windows:
            if ws <= t_ms <= we:
                return True
        return False
    prev_pitch = 0.5
    stair_dir = 1
    stair_mode_remaining = 0
    stair_lane = 0
    prev_section = ""

    # 常用舒适双押 / 三押 / 对称 Hold 手型模板
    if lc == 4:
        pairs_wide = [(0, 3), (1, 2)]
        pairs_hand = [(0, 2), (1, 3), (0, 1), (2, 3)]
        chord_holds = [(0, 1), (2, 3), (0, 3), (1, 2)]
        triples = [(0, 1, 2), (1, 2, 3), (0, 2, 3), (0, 1, 3)]
        stair_seq_up = [0, 1, 2, 3]
        stair_seq_turn = [0, 1, 2, 3, 2, 1]
        stair_seq_turn_rev = [3, 2, 1, 0, 1, 2]
    else:
        pairs_wide = [(0, 5), (1, 4), (2, 3)]
        pairs_hand = [(0, 3), (2, 5), (1, 3), (2, 4), (0, 2), (3, 5)]
        chord_holds = [(0, 2), (3, 5), (0, 5), (1, 4), (0, 1), (4, 5)]
        triples = [(0, 2, 4), (1, 3, 5), (0, 2, 5), (0, 3, 5), (1, 2, 4)]
        stair_seq_up = [0, 1, 2, 3, 4, 5]
        stair_seq_turn = [0, 1, 2, 3, 4, 5, 4, 3]
        stair_seq_turn_rev = [5, 4, 3, 2, 1, 0, 1, 2]

    # 统计当前 Hold 比例上限控制
    def hold_ratio_ok() -> bool:
        tot = tl.count_notes()
        if tot < 12:
            return True
        return (tl.count_holds() / tot) < spec["max_hold_ratio"]

    # 各难度单轨最小安全间距（杜绝 HARD/MX 随机碎 Vibro，仅 SC Boss 显式爆发段允许 78-102ms）
    lane_min_dt = {
        "NORMAL": 260,
        "MIDDLE": 225,
        "HARD": 190,
        "MAXIMUM": 122,
        "SC": 114 if sc_intensity < 0.76 else 110,
    }[diff]

    # NORMAL 单曲目标平均 NPS 上下限（均衡落在 Lv.2-5，Lv.3-4 占 75%+）
    normal_cap_nps = rng.uniform(1.36, 2.38) if target_level is None else (
        1.20 if target_level <= 2 else (1.56 if target_level == 3 else (2.05 if target_level == 4 else 2.55))
    )
    # MIDDLE 单曲目标平均 NPS 上下限（均匀落在 Lv.5-8，桥接 NORMAL 与 HARD）
    middle_cap_nps = rng.uniform(2.38, 3.88) if target_level is None else (
        2.44 if target_level <= 5 else (2.94 if target_level == 6 else (3.42 if target_level == 7 else 3.90))
    )
    dur_sec = max(1.0, (play_end - play_start) / 1000.0)
    normal_budget = int(round(normal_cap_nps * dur_sec))
    middle_budget = int(round(middle_cap_nps * dur_sec))
    hard_cap_nps = 5.65
    max_cap_nps = 8.45
    hard_budget = int(round(hard_cap_nps * dur_sec))
    max_budget = int(round(max_cap_nps * dur_sec))

    # 逐小节采样（每小节 16 格）
    active_stair_pattern: List[int] = []
    stair_pos = 0
    chordjack_remaining = 0
    last_jack_lane = -1
    jack_streak = 0
    prev_slot_placed = False

    # 记录副歌前呼吸空拍（仅非 SC Boss 保留清晰留白对比）
    anticipation_windows: List[Tuple[float, float]] = []
    for sec in sections:
        if sec["label"] == "chorus" and sec["startMs"] > 4000:
            anticipation_windows.append((sec["startMs"] - beat_ms * 0.95, sec["startMs"] - beat_ms * 0.08))

    def in_anticipation(t_ms: float) -> bool:
        if diff == "SC" and sc_intensity >= 0.85:
            return False
        for ws, we in anticipation_windows:
            if ws <= t_ms <= we:
                return True
        return False

    for bar in range(n_bars):
        bar_start = offset_ms + bar * bar_ms
        if bar_start > play_end:
            break
        sec_label = _section_at(sections, bar_start + bar_ms * 0.5)
        is_sec_head = sec_label != prev_section
        prev_section = sec_label
        is_chorus = sec_label == "chorus"
        is_pre = sec_label == "pre-chorus"
        is_quiet = sec_label in ("intro", "bridge", "outro")

        # 决定本小节主导轨：人声段 V 主导 + D/M 点缀；间奏/Drop 由 M+D 主导
        bar_voc_e = _wavg(voc_act, hop_ms, bar_start, bar_start + bar_ms)
        bar_rms_e = _wavg(rms, hop_ms, bar_start, bar_start + bar_ms)
        bar_drm_e = _wavg(drm_on, hop_ms, bar_start, bar_start + bar_ms)
        bar_hh_e = _wavg(hihat_on, hop_ms, bar_start, bar_start + bar_ms)
        bar_p_start = _wavg(pitch, hop_ms, bar_start, bar_start + bar_ms * 0.35)
        bar_p_end = _wavg(pitch, hop_ms, bar_start + bar_ms * 0.65, bar_start + bar_ms)
        pitch_delta = bar_p_end - bar_p_start

        if bar_rms_e < rms_floor * 0.72:
            continue

        vocal_lead = bar_voc_e >= 0.24 or in_vocal_phrase(bar_start + bar_ms * 0.5)

        # 按小节规划经典键型（音高驱动，拒绝死循环）
        want_stair = False
        if diff in ("MIDDLE", "HARD", "MAXIMUM", "SC") and not active_stair_pattern:
            if abs(pitch_delta) >= 0.14 or (is_chorus and bar % 2 == 1) or (diff == "SC" and bar_drm_e >= 0.20):
                up = pitch_delta >= -0.02
                if diff == "MIDDLE":
                    if is_chorus and rng.random() < 0.22:
                        active_stair_pattern = list(stair_seq_up if up else reversed(stair_seq_up))
                        stair_pos = 0
                elif diff == "HARD":
                    if rng.random() < 0.38:
                        active_stair_pattern = list(stair_seq_up if up else reversed(stair_seq_up))
                        stair_pos = 0
                elif diff == "MAXIMUM":
                    if rng.random() < 0.58:
                        use_turn = rng.random() < 0.55
                        if use_turn:
                            active_stair_pattern = list(stair_seq_turn if up else stair_seq_turn_rev)
                        else:
                            active_stair_pattern = list(stair_seq_up if up else reversed(stair_seq_up))
                        stair_pos = 0
                else:  # SC
                    if rng.random() < (0.72 if lc == 4 else 0.78):
                        if lc == 6 and rng.random() < 0.32:
                            # 6B Denim 错位交替楼梯
                            active_stair_pattern = [0, 3, 1, 4, 2, 5, 4, 1]
                        else:
                            active_stair_pattern = list(stair_seq_turn if up else stair_seq_turn_rev)
                        stair_pos = 0

        # SC Boss 克制短 Vibro：仅在 Lv.17-18 高能副歌 Drop，dt in [78,102]ms，单段 <=5 颗，后接 >=1 拍松弛
        if (
            diff == "SC"
            and target_level is not None
            and target_level >= 17
            and is_chorus
            and bar_hh_e >= 0.14
            and bar_drm_e >= 0.18
            and (bar_start - last_vibro_end) >= bar_ms * 4.5
            and rng.random() < (0.45 if target_level >= 18 else 0.28)
        ):
            v_start = bar_start + beat_ms * 2.0
            v_dt = max(80.0, min(102.0, step_ms))
            v_len = 5 if target_level >= 18 else 4
            if v_start + v_len * v_dt < play_end and v_start > last_t_ms + beat_ms * 0.45:
                vlane_a = rng.randrange(0, lc)
                vlane_b = (vlane_a + (2 if lc >= 4 else 1)) % lc
                single_jack_vibro = rng.random() < 0.55
                actual_len = min(4, v_len) if single_jack_vibro else v_len
                placed_v = 0
                v_end_ms = v_start
                for k in range(actual_len):
                    vt = v_start + k * v_dt
                    vl = vlane_a if (single_jack_vibro or k % 2 == 0) else vlane_b
                    if tl.add(vl, int(round(vt)), "tap", min_gap=60):
                        placed_v += 1
                        v_end_ms = vt
                        last_t_ms = vt
                        last_lane = vl
                if placed_v > 0:
                    cool_end = v_end_ms + beat_ms * 1.15  # 强制 >=1 拍松弛恢复
                    vibro_windows.append((v_start - 10.0, v_end_ms + 10.0))
                    vibro_cooldown_windows.append((v_start - 10.0, cool_end))
                    last_vibro_end = cool_end
                    continue

        for slot in range(16):
            t_ms = bar_start + slot * step_ms
            if t_ms < play_start or t_ms > play_end:
                continue
            if in_vibro_cooldown(t_ms):
                continue
            if in_anticipation(t_ms):
                prev_slot_placed = False
                continue

            sub = slot % 4         # 0=正拍, 2=八分反拍, 1/3=十六分切分
            beat_idx = slot // 4   # 0..3
            is_downbeat = slot == 0
            is_backbeat = slot in (4, 12)
            is_8th = sub in (0, 2)
            is_16th = sub in (1, 3)
            is_synco_slot = slot in (1, 3, 6, 7, 11, 14)

            if diff == "NORMAL" and is_16th:
                prev_slot_placed = False
                continue

            local_rms = _wavg(rms, hop_ms, t_ms - 25, t_ms + 45)
            if local_rms < rms_floor:
                prev_slot_placed = False
                continue

            v_e = _wmax(voc_on, hop_ms, t_ms - 28, t_ms + 28)
            d_e = _wmax(drm_on, hop_ms, t_ms - 26, t_ms + 26)
            k_e = _wmax(kick_on, hop_ms, t_ms - 28, t_ms + 28)
            s_e = _wmax(snare_on, hop_ms, t_ms - 26, t_ms + 26)
            hh_e = _wmax(hihat_on, hop_ms, t_ms - 24, t_ms + 24)
            b_e = _wmax(bas_on, hop_ms, t_ms - 30, t_ms + 30)
            o_e = _wmax(oth_on, hop_ms, t_ms - 28, t_ms + 28)
            n_e = _wmax(novelty, hop_ms, t_ms - 28, t_ms + 28)
            p_val = _wavg(voc_pitch if vocal_lead else oth_pitch, hop_ms, t_ms - 18, t_ms + 38)
            p_jump = abs(p_val - prev_pitch)
            v_sus = _wavg(voc_sus, hop_ms, t_ms, t_ms + 120)
            b_sus = _wavg(bas_sus, hop_ms, t_ms, t_ms + 120)
            o_sus = _wavg(oth_sus, hop_ms, t_ms, t_ms + 120)

            # 主干事件判定
            if vocal_lead:
                primary = max(v_e, 0.72 * d_e, 0.65 * o_e)
                p_th = q_voc
            else:
                primary = max(o_e, d_e, 0.60 * v_e)
                p_th = min(q_oth, q_drm)

            place = False
            if diff == "NORMAL":
                # 全曲完整采样，结束后按活跃窗口均匀抽稀至 normal_budget（严禁前段耗尽截断尾段）
                if is_downbeat and (primary >= p_th * 0.68 or local_rms >= rms_floor * 1.4):
                    place = True
                elif slot == 8 and (primary >= p_th * 0.85 or k_e >= q_drm * 0.82):
                    place = True
                elif sub == 0 and (t_ms - last_t_ms >= beat_ms * (1.8 if bpm >= 138 else 0.92)) and primary >= p_th * 1.05:
                    place = True
                elif sub == 2 and is_chorus and (t_ms - last_t_ms >= beat_ms * 0.48) and primary >= p_th * 1.28:
                    place = True
            elif diff == "MIDDLE":
                # 8 分主干 + 副歌少量顺手 16 分切分点缀，全曲采样后均匀抽稀至 middle_budget
                if is_downbeat or (is_backbeat and (s_e >= q_drm * 0.84 or primary >= p_th * 0.86)):
                    place = True
                elif is_8th and (primary >= p_th * (0.94 if is_chorus else 1.12) or (is_chorus and k_e >= q_drm * 0.90)):
                    place = True
                elif is_16th and is_chorus and is_synco_slot and not prev_slot_placed and primary >= p_th * 1.32:
                    place = True
            elif diff == "HARD":
                if is_downbeat or (is_backbeat and (s_e >= q_drm * 0.80 or primary >= p_th * 0.85)):
                    place = True
                elif is_8th and (primary >= p_th * (0.88 if is_chorus else 1.05) or n_e >= q_nov * 1.02):
                    place = True
                elif is_16th and (is_chorus or is_pre):
                    if (is_synco_slot and not prev_slot_placed and primary >= p_th * 1.08) or (
                        is_chorus and (v_e >= q_voc * 1.32 or o_e >= q_oth * 1.35)
                    ):
                        place = True
            elif diff == "MAXIMUM":
                if is_8th:
                    if is_downbeat or is_backbeat or primary >= p_th * (0.64 if is_chorus else 0.84) or d_e >= q_drm * 0.82:
                        place = True
                elif is_16th:
                    if is_chorus and (primary >= p_th * 0.82 or n_e >= q_nov * 0.86 or hh_e >= q_drm * 0.90):
                        place = True
                    elif is_pre and (primary >= p_th * 0.98 or s_e >= q_drm * 1.02):
                        place = True
                    elif not is_quiet and is_synco_slot and primary >= p_th * 1.12:
                        place = True
            else:  # SC
                # 高能段落允许饱满 16 分流式；低能段落依真实乐器呼吸留白
                if is_8th:
                    if is_downbeat or is_backbeat or is_chorus or primary >= p_th * 0.45 or d_e >= q_drm * 0.55:
                        place = True
                elif is_16th:
                    if is_chorus:
                        place = True if sc_intensity >= 0.62 else (primary >= p_th * 0.40 or n_e >= q_nov * 0.45 or hh_e >= 0.14)
                    elif is_pre:
                        place = (sc_intensity >= 0.72) or (primary >= p_th * 0.52 or d_e >= q_drm * 0.55)
                    elif sec_label == "verse":
                        place = (sc_intensity >= 0.78) and (slot % 2 == 1 and (primary >= p_th * 0.55 or d_e >= q_drm * 0.58))
                    else:
                        place = (sc_intensity >= 0.82) and (primary >= p_th * 0.62 or o_e >= q_oth * 0.65)

            if not place:
                prev_slot_placed = False
                continue

            free = tl.free_lanes(int(round(t_ms)), pad=lane_min_dt)
            if not free:
                continue

            # 决定轨道（音高驱动 + 楼梯 + 受控叠键）
            raw_lane = max(0, min(lc - 1, int(round(p_val * (lc - 1)))))
            chosen_lane: Optional[int] = None
            dt_prev = t_ms - last_t_ms

            # 1) 受控叠键 Jack（同音高重复音节 / 底鼓军鼓连续重音）
            want_jack = False
            if spec["allow_jack"] and last_lane in free and dt_prev > 0:
                if diff == "HARD":
                    # 仅 8 分 2 连 Jack
                    if is_8th and 195.0 <= dt_prev <= beat_ms * 0.58 and p_jump < 0.08 and (k_e > 0.44 or s_e > 0.44) and jack_streak == 0 and rng.random() < 0.25:
                        want_jack = True
                elif diff == "MAXIMUM":
                    # 16 分 2 连 Minijack 或 8 分 2 连
                    if (is_16th and 122.0 <= dt_prev <= step_ms * 1.35 and p_jump < 0.06 and jack_streak == 0 and rng.random() < 0.16):
                        want_jack = True
                    elif is_8th and dt_prev <= beat_ms * 0.58 and (k_e > 0.40 or p_jump < 0.07) and jack_streak < 1 and rng.random() < 0.14:
                        want_jack = True
                else:  # SC
                    # 允许 16 分 2-3 连与 Chordjack
                    max_j = 2 if sc_intensity >= 0.72 else 1
                    if dt_prev >= 112.0 and dt_prev <= beat_ms * 0.58 and (p_jump < 0.10 or k_e > 0.36 or s_e > 0.36) and jack_streak < max_j:
                        prob = 0.14 + 0.12 * sc_intensity if is_chorus else 0.08
                        if rng.random() < prob:
                            want_jack = True

            if want_jack:
                chosen_lane = last_lane
                jack_streak += 1
            elif active_stair_pattern and stair_pos < len(active_stair_pattern):
                cand = active_stair_pattern[stair_pos]
                stair_pos += 1
                if stair_pos >= len(active_stair_pattern):
                    active_stair_pattern = []
                if cand in free:
                    chosen_lane = cand
                else:
                    chosen_lane = min(free, key=lambda x: abs(x - cand))
                jack_streak = 0
            else:
                if raw_lane in free and (raw_lane != last_lane or dt_prev >= beat_ms * 0.90):
                    chosen_lane = raw_lane
                else:
                    # 按音高趋势和双手交替选轨
                    cands = [x for x in free if x != last_lane] or free
                    prefer_opposite = (dt_prev <= beat_ms * 0.56)
                    if prefer_opposite:
                        opp = [x for x in cands if (x < lc // 2) != (last_lane < lc // 2)]
                        if opp:
                            cands = opp
                    chosen_lane = min(cands, key=lambda x: abs(x - raw_lane) + rng.uniform(-0.35, 0.35))
                jack_streak = 0

            # 长音 Hold / 双押 Hold (LN Counter)
            is_sustained = (vocal_lead and v_sus >= 0.56) or (b_sus >= 0.62) or (o_sus >= 0.60)
            can_hold = (
                hold_ratio_ok()
                and (t_ms - last_hold_ms) >= beat_ms * spec["hold_cooldown_beats"]
                and (is_downbeat or (sub == 0 and is_quiet) or (sub == 0 and diff == "SC" and v_sus >= 0.66))
                and is_sustained
            )
            if can_hold and t_ms + beat_ms * 1.1 <= play_end:
                beats_len = 2.0 if (is_quiet and diff != "SC") else (1.5 if diff == "SC" else 1.0)
                end_t = int(round(t_ms + beats_len * beat_ms - step_ms * 0.45))
                # PC 双押 Hold（DF/JK 或对称双押）
                if diff in ("HARD", "MAXIMUM", "SC") and is_downbeat and rng.random() < (0.52 if diff == "SC" else 0.35):
                    pair = rng.choice(chord_holds)
                    if all(tl.can_place(p, int(round(t_ms)), end_t, min_gap=lane_min_dt) for p in pair):
                        for p in pair:
                            tl.add(p, int(round(t_ms)), "hold", end_t, min_gap=lane_min_dt)
                        last_hold_ms = t_ms + beat_ms * 0.5
                        last_t_ms = t_ms
                        last_lane = pair[-1]
                        prev_pitch = p_val
                        prev_slot_placed = True
                        continue
                if tl.add(chosen_lane, int(round(t_ms)), "hold", end_t, min_gap=lane_min_dt):
                    last_hold_ms = t_ms
                    last_t_ms = t_ms
                    last_lane = chosen_lane
                    prev_pitch = p_val
                    prev_slot_placed = True
                    continue

            # 多押层：Jumpstream (2K) / Handstream (3K) / Chordjack / Critical
            added_lanes: List[int] = []
            note_type = "tap"
            if spec["allow_critical"] and is_downbeat and is_chorus and (k_e > 0.34 or v_e > 0.36):
                note_type = "critical"

            want_triple = False
            want_double = False
            if diff == "NORMAL":
                want_double = False
            elif diff == "MIDDLE":
                want_double = (
                    is_downbeat
                    and is_chorus
                    and (k_e > 0.36 or s_e > 0.36)
                    and (t_ms - last_chord_ms >= beat_ms * 2.0)
                )
            elif diff == "HARD":
                want_double = (
                    (is_downbeat or (is_backbeat and is_chorus))
                    and (k_e > 0.34 or s_e > 0.34)
                    and (t_ms - last_chord_ms >= beat_ms * 1.4)
                )
            elif diff == "MAXIMUM":
                if is_chorus and sub == 0 and (k_e > 0.30 or s_e > 0.30):
                    want_double = True
                elif is_chorus and sub == 2 and (v_e > 0.34 and d_e > 0.28) and rng.random() < 0.40:
                    want_double = True
                elif is_downbeat and (k_e > 0.32 or b_e > 0.30):
                    want_double = True
                if spec["allow_hs"] and is_chorus and is_downbeat and (k_e > 0.28 or s_e > 0.28) and rng.random() < 0.42:
                    want_triple = True
            else:  # SC (高密度 Jumpstream / Handstream / Chordjack)
                if is_chorus:
                    if sub == 0:
                        want_double = True
                        if k_e > 0.26 or s_e > 0.26 or sc_intensity >= 0.72:
                            if rng.random() < (0.28 + 0.36 * sc_intensity):
                                want_triple = True
                    elif sub == 2:
                        if rng.random() < (0.38 + 0.40 * sc_intensity):
                            want_double = True
                        if sc_intensity >= 0.85 and rng.random() < 0.26:
                            want_triple = True
                    elif is_16th and sc_intensity >= 0.72 and rng.random() < (0.14 + 0.30 * sc_intensity):
                        want_double = True
                elif is_pre:
                    if sub == 0 and rng.random() < (0.45 + 0.35 * sc_intensity):
                        want_double = True
                    elif sub == 2 and rng.random() < (0.18 + 0.25 * sc_intensity):
                        want_double = True
                else:
                    if is_downbeat and rng.random() < (0.40 + 0.30 * sc_intensity):
                        want_double = True

            t_i = int(round(t_ms))
            if want_triple and len(free) >= 3:
                pool = [t for t in triples if all(x in free for x in t)]
                chosen_grp = list(rng.choice(pool)) if pool else sorted(free)[:3]
                for ln in chosen_grp:
                    if tl.rapid_run_if_added(ln, t_i, 145) <= max_rapid_run and tl.add(ln, t_i, note_type, min_gap=lane_min_dt):
                        added_lanes.append(ln)
            elif want_double and len(free) >= 2:
                partner_cands = [x for x in free if x != chosen_lane]
                opp = [x for x in partner_cands if (x < lc // 2) != (chosen_lane < lc // 2)]
                partner = rng.choice(opp if opp else partner_cands)
                for ln in (chosen_lane, partner):
                    if tl.rapid_run_if_added(ln, t_i, 145) <= max_rapid_run and tl.add(ln, t_i, note_type, min_gap=lane_min_dt):
                        added_lanes.append(ln)
            else:
                if tl.rapid_run_if_added(chosen_lane, t_i, 145) <= max_rapid_run and tl.add(chosen_lane, t_i, note_type, min_gap=lane_min_dt):
                    added_lanes.append(chosen_lane)
                else:
                    # 避免形成超长纵连，改选距上次击打最久的空闲轨
                    alt_free = [x for x in free if tl.rapid_run_if_added(x, t_i, 145) <= max_rapid_run]
                    if alt_free:
                        alt_free.sort(key=lambda x: tl.last_hit_before(x, t_i))
                        alt_ln = alt_free[0]
                        if tl.add(alt_ln, t_i, note_type, min_gap=lane_min_dt):
                            added_lanes.append(alt_ln)

            if added_lanes:
                if len(added_lanes) >= 2:
                    last_chord_ms = t_ms
                last_t_ms = t_ms
                last_lane = added_lanes[-1]
                prev_pitch = p_val
                prev_slot_placed = True

    # SC Boss 二次密度增压（确保高能副歌绝不偏水，始终达到对应 Lv.14-18 硬核下限）
    if diff == "SC":
        min_avg_target = 8.8 if sc_intensity < 0.55 else (10.2 if sc_intensity < 0.72 else (11.6 if sc_intensity < 0.90 else 13.6))
        dur_s = max(1.0, duration_ms / 1000.0)
        cur_avg = tl.count_notes() / dur_s
        if cur_avg < min_avg_target:
            # 在已有高能副歌/预副歌/主歌 16 分网格上按真实 4 轨强度加厚 JS/HS/双押（严禁在静音处凑点）
            need = int(round((min_avg_target - cur_avg) * dur_s))
            candidates: List[Tuple[float, int]] = []
            for s in range(total_slots):
                t_ms = offset_ms + s * step_ms
                if t_ms < play_start or t_ms > play_end or in_vibro_cooldown(t_ms):
                    continue
                if _wavg(rms, hop_ms, t_ms - 25, t_ms + 35) < rms_floor * 1.15:
                    continue
                sec_l = _section_at(sections, t_ms)
                e = (
                    _wmax(voc_on, hop_ms, t_ms - 25, t_ms + 25) * 0.35
                    + _wmax(drm_on, hop_ms, t_ms - 25, t_ms + 25) * 0.40
                    + _wmax(oth_on, hop_ms, t_ms - 25, t_ms + 25) * 0.25
                )
                sec_boost = 0.40 if sec_l == "chorus" else (0.18 if sec_l == "pre-chorus" else 0.0)
                candidates.append((e + sec_boost, int(round(t_ms))))
            candidates.sort(key=lambda x: x[0], reverse=True)
            added = 0
            # 按最久未击打轨补 2K JS / 3K HS，严禁形成超长单轨纵连
            for _, t_i in candidates:
                if added >= need:
                    break
                free = [x for x in tl.free_lanes(t_i, pad=lane_min_dt) if tl.rapid_run_if_added(x, t_i, 145) <= max_rapid_run]
                if not free:
                    continue
                max_sim = 3 if (sc_intensity >= 0.72 and lc >= 4) else 2
                cur_sim = lc - len(tl.free_lanes(t_i, pad=40))
                if cur_sim >= max_sim:
                    continue
                free.sort(key=lambda x: tl.last_hit_before(x, t_i))
                ln = free[0]
                if tl.add(ln, t_i, "tap", min_gap=lane_min_dt):
                    added += 1

    notes = tl.export()
    if diff in ("NORMAL", "MIDDLE", "HARD", "MAXIMUM"):
        target_budget = {
            "NORMAL": normal_budget,
            "MIDDLE": middle_budget,
            "HARD": hard_budget,
            "MAXIMUM": max_budget,
        }[diff]
        notes = _thin_pc_notes_uniformly(
            notes,
            target_budget,
            diff=diff,
            max_hold_ratio=float(spec["max_hold_ratio"]),
            offset_ms=offset_ms,
            beat_ms=beat_ms,
            bar_ms=bar_ms,
            step_ms=step_ms,
            play_start=play_start,
            active_play_end=play_end,
            sections=sections,
            voc_on=voc_on,
            drm_on=drm_on,
            oth_on=oth_on,
            hop_ms=hop_ms,
        )
    notes = _ensure_pc_coverage_anchors(
        notes,
        lc=lc,
        diff=diff,
        lane_min_dt=lane_min_dt,
        offset_ms=offset_ms,
        beat_ms=beat_ms,
        duration_ms=duration_ms,
        play_start=play_start,
        music_end_ms=music_end_ms,
        smooth_rms=smooth_rms,
        hop_ms=hop_ms,
    )
    notes = _break_dead_dna_loops(notes, lc, min_lane_dt=lane_min_dt)
    notes = _cap_rapid_lane_runs(
        notes,
        lc,
        max_run=max_rapid_run,
        min_lane_dt=lane_min_dt,
        dt_limit=145,
        protected_windows=vibro_windows if diff == "SC" else None,
    )
    # 主轨完成抗 DNA 与 rapid_run 修整后，统一投放极致克制且避让同侧主轨的侧键
    notes = place_restrained_pc_sides(
        notes,
        mode=mode,
        diff=diff,
        features=features,
        hop_ms=hop_ms,
        bpm=bpm,
        offset_ms=offset_ms,
        duration_ms=duration_ms,
        sections=sections,
        play_start=play_start,
        play_end=play_end,
        rng=rng,
    )
    if diff in ("NORMAL", "MIDDLE", "HARD"):
        assert all(n.get("type") not in ("side", "side_hold") for n in notes), (
            f"PC {mode} {diff} must never contain side tracks!"
        )

    stats = _compute_pc_stats(notes, duration_ms, bpm)
    level, constant = _calibrate_pc_level(diff, mode, bpm, stats, forced_level=target_level)

    # v0.6 三步管线：小节级 4 轨乐器采音 -> 27 键型映射与难度评分 -> 高难动态变速
    pat_counts: Dict[str, int] = {}
    pat_scores: List[float] = []
    sub_slots = 16 if spec["allow_16th"] else 8
    for bi in range(n_bars):
        b_start = offset_ms + bi * bar_ms
        if b_start > play_end:
            break
        m_info = analyze_measure_stems(features, hop_ms, b_start, beat_ms, slots=sub_slots)
        sec_l = _section_at(sections, b_start + bar_ms * 0.5)
        chosen = select_pc_measure_pattern(
            m_info, sec_l, diff, bi, allow_side=bool(spec["allow_side"])
        )
        pat_counts[chosen["name"]] = pat_counts.get(chosen["name"], 0) + 1
        ev = evaluate_pattern_difficulty(
            chosen["id"], bpm, subdivision=4 if spec["allow_16th"] else 2,
            key_mode=mode, side_active=bool(spec["allow_side"]),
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
            f"【PC {mode} NORMAL · Lv.{level}】基于 4 轨分频采音，仅保留主旋律 4/8 分骨架与长音 Hold，"
            f"0 侧轨、0 十六分、0 叠键，平均 {stats['avgNps']:.2f} NPS。{pat_note}"
        )
    elif diff == "MIDDLE":
        comment = (
            f"【PC {mode} MIDDLE · Lv.{level}】衔接 NORMAL 与 HARD 的中级过渡谱（0 侧轨、0 叠键）："
            f"8 分主干 + 副歌克制 16 分切分点缀与间隔双押，平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}"
        )
    elif diff == "HARD":
        comment = (
            f"【PC {mode} HARD · Lv.{level}】人声主干 + 副歌 16 分切分、顺向 4 音楼梯、受控 8 分短 Jack 与双押 Hold，"
            f"0 侧轨，平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}"
        )
    elif diff == "MAXIMUM":
        comment = (
            f"【PC {mode} MAXIMUM · Lv.{level}】4 轨剥离 + 16 分小节采音，融合切类/楼梯/交互/面条与克制侧轨，"
            f"平均 {stats['avgNps']:.2f} / 峰值 {stats['peak1s']} NPS。{pat_note}{sv_note}"
        )
    else:
        vib_tag = "，Boss 段含克制短 Vibro" if stats["vibros"] > 0 else ""
        comment = (
            f"【特制 PC {mode} SC · Lv.{constant:.1f}】4 轨剥离重制硬核谱面（{features.get('backend', 'stem')}）："
            f"JS/HS/Chordjack、音高折返楼梯、双押 Hold 与克制侧轨重拍点缀{vib_tag}，"
            f"平均 {stats['avgNps']:.2f} / 1s 峰值 {stats['peak1s']} NPS。{pat_note}{sv_note}"
        )

    return notes, level, constant, comment, stats
