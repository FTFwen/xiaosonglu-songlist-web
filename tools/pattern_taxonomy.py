#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl v0.6 键型词典、量化难度评估模型、小节级乐器采音映射与动态变速检测器

源自 DJMAX Pattern Trainer (27 类 PC 4B/6B + Side Track 键型) 与主流手游音游
(PJSK / Phigros / Cytus / Deemo 12 类 M8 触控键型)，服务于三步写谱流水线：
  第一步：4 轨音频剥离 (vocals / drums[kick,snare,hihat] / bass / other)
  第二步：小节级 8 分 / 16 分节拍网格采音 (measure quantization & salience)
  第三步：按主导乐器与难度标尺注入合适键型 + 高难动态变速 (scrollChanges)
"""

from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple

import numpy as np

# ── 1. PC 27 类键型词典（完整映射自 DJMAX_Pattern_Trainer PatternEngine.gd）──
PC_PATTERN_TAXONOMY: List[dict] = [
    # 基础 (6)
    {"id": "single_stairs",   "cat": "basic",   "name": "单向楼梯",    "base_diff": 3.5,  "min_diff": "NORMAL",  "requires_side": False, "instruments": ("vocals", "other")},
    {"id": "zigzag_stairs",   "cat": "basic",   "name": "折返楼梯",    "base_diff": 4.2,  "min_diff": "NORMAL",  "requires_side": False, "instruments": ("vocals", "other")},
    {"id": "one_hand_trill",  "cat": "basic",   "name": "单手交互",    "base_diff": 5.8,  "min_diff": "HARD",    "requires_side": False, "instruments": ("hihat", "vocals")},
    {"id": "two_hand_trill",  "cat": "basic",   "name": "双手交互",    "base_diff": 5.0,  "min_diff": "NORMAL",  "requires_side": False, "instruments": ("snare", "vocals", "hihat")},
    {"id": "jump_trill",      "cat": "basic",   "name": "对拍",        "base_diff": 6.4,  "min_diff": "HARD",    "requires_side": False, "instruments": ("kick", "snare")},
    {"id": "split_rails",     "cat": "basic",   "name": "散点",        "base_diff": 4.8,  "min_diff": "NORMAL",  "requires_side": False, "instruments": ("other", "vocals")},
    # 切类 / Streams (6)
    {"id": "single_stream",   "cat": "stream",  "name": "单切 1111",   "base_diff": 8.0,  "min_diff": "HARD",    "requires_side": False, "instruments": ("vocals", "other", "hihat")},
    {"id": "light_js",        "cat": "stream",  "name": "小切 2111",   "base_diff": 10.2, "min_diff": "MAXIMUM", "requires_side": False, "instruments": ("kick", "vocals")},
    {"id": "dense_js",        "cat": "stream",  "name": "大切 2121",   "base_diff": 12.0, "min_diff": "MAXIMUM", "requires_side": False, "instruments": ("kick", "snare", "vocals")},
    {"id": "light_hs",        "cat": "stream",  "name": "轻强切 3111", "base_diff": 13.4, "min_diff": "MAXIMUM", "requires_side": False, "instruments": ("kick", "snare", "other")},
    {"id": "heavy_hs",        "cat": "stream",  "name": "强切 3212",   "base_diff": 15.6, "min_diff": "SC",      "requires_side": False, "instruments": ("kick", "snare", "other")},
    {"id": "anchor_stream",   "cat": "stream",  "name": "锚切",        "base_diff": 10.8, "min_diff": "MAXIMUM", "requires_side": False, "instruments": ("hihat", "vocals")},
    # 叠 / 纵连 (6)
    {"id": "minijack",        "cat": "jack",    "name": "小叠 11",     "base_diff": 9.2,  "min_diff": "HARD",    "requires_side": False, "instruments": ("kick", "snare")},
    {"id": "long_jack",       "cat": "jack",    "name": "纵连",        "base_diff": 13.8, "min_diff": "SC",      "requires_side": False, "instruments": ("snare", "kick")},
    {"id": "jump_jack",       "cat": "jack",    "name": "中叠 2222",   "base_diff": 12.4, "min_diff": "MAXIMUM", "requires_side": False, "instruments": ("kick", "bass")},
    {"id": "chord_jack",      "cat": "jack",    "name": "大叠 3232",   "base_diff": 15.8, "min_diff": "SC",      "requires_side": False, "instruments": ("kick", "snare", "bass")},
    {"id": "double_jack",     "cat": "jack",    "name": "双纵",        "base_diff": 14.5, "min_diff": "SC",      "requires_side": False, "instruments": ("kick", "snare")},
    {"id": "anchor_jack",     "cat": "jack",    "name": "锚叠",        "base_diff": 13.6, "min_diff": "SC",      "requires_side": False, "instruments": ("hihat", "kick")},
    # 面 / 侧 / 节奏 (9)
    {"id": "ln_single",       "cat": "ln_side", "name": "单面拆指",    "base_diff": 7.6,  "min_diff": "HARD",    "requires_side": False, "instruments": ("bass", "vocals")},
    {"id": "ln_dual",         "cat": "ln_side", "name": "双面拆指",    "base_diff": 11.4, "min_diff": "MAXIMUM", "requires_side": False, "instruments": ("bass", "other")},
    {"id": "ln_relay",        "cat": "ln_side", "name": "接力面条",    "base_diff": 8.4,  "min_diff": "HARD",    "requires_side": False, "instruments": ("vocals", "other")},
    {"id": "ln_shield",       "cat": "ln_side", "name": "盾面",        "base_diff": 12.2, "min_diff": "MAXIMUM", "requires_side": False, "instruments": ("vocals", "snare")},
    {"id": "side_interleave", "cat": "ln_side", "name": "侧轨穿插",    "base_diff": 11.2, "min_diff": "MAXIMUM", "requires_side": True,  "instruments": ("snare", "hihat")},
    {"id": "side_hold_mix",   "cat": "ln_side", "name": "侧轨长条",    "base_diff": 12.6, "min_diff": "MAXIMUM", "requires_side": True,  "instruments": ("bass", "other")},
    {"id": "side_sc_ttt",     "cat": "ln_side", "name": "SC双侧",      "base_diff": 15.2, "min_diff": "SC",      "requires_side": True,  "instruments": ("kick", "snare", "other")},
    {"id": "syncopation",     "cat": "ln_side", "name": "切分摇摆",    "base_diff": 8.8,  "min_diff": "HARD",    "requires_side": False, "instruments": ("vocals", "hihat")},
    {"id": "custom",          "cat": "ln_side", "name": "自点键型",    "base_diff": 8.0,  "min_diff": "HARD",    "requires_side": False, "instruments": ("other",)},
]

# ── 2. 手机 M8 24 类触控与多指魔王键型词典（PJSK APPEND / Phigros AT / Arcaea BYD / Cytus / Deemo）──
MOBILE_PATTERN_TAXONOMY: List[dict] = [
    {"id": "m_trill",            "cat": "m_basic",  "name": "基础双指交互",       "base_diff": 4.5,  "min_diff": "NORMAL",  "fingers": 2, "instruments": ("snare", "hihat", "vocals")},
    {"id": "m_grand_stairs",     "cat": "m_basic",  "name": "跨手大楼梯",         "base_diff": 6.2,  "min_diff": "NORMAL",  "fingers": 2, "instruments": ("other", "vocals")},
    {"id": "m_sweep_stairs",     "cat": "m_basic",  "name": "折返扫键楼梯",       "base_diff": 7.4,  "min_diff": "HARD",    "fingers": 2, "instruments": ("vocals", "other")},
    {"id": "m_wide_chord",       "cat": "m_basic",  "name": "宽键双押对拍",       "base_diff": 5.2,  "min_diff": "NORMAL",  "fingers": 2, "instruments": ("kick", "snare")},
    {"id": "m_catch_snake",      "cat": "m_flow",   "name": "绿条蛇形滑链",       "base_diff": 6.0,  "min_diff": "NORMAL",  "fingers": 2, "instruments": ("vocals", "other")},
    {"id": "m_catch_weave",      "cat": "m_flow",   "name": "双轨交错滑键",       "base_diff": 11.4, "min_diff": "MAXIMUM", "fingers": 2, "instruments": ("other", "vocals")},
    {"id": "m_lock_hold",        "cat": "m_flow",   "name": "锁手压键拆指",       "base_diff": 8.8,  "min_diff": "HARD",    "fingers": 2, "instruments": ("bass", "vocals")},
    {"id": "m_hold_catch",       "cat": "m_flow",   "name": "拖打滑键混合",       "base_diff": 12.2, "min_diff": "MAXIMUM", "fingers": 2, "instruments": ("bass", "other")},
    {"id": "m_hand_switch",      "cat": "m_tech",   "name": "换手引导阶梯",       "base_diff": 10.6, "min_diff": "MAXIMUM", "fingers": 2, "instruments": ("vocals", "snare")},
    {"id": "m_jack_trill",       "cat": "m_tech",   "name": "纵连转交互",         "base_diff": 12.8, "min_diff": "MAXIMUM", "fingers": 2, "instruments": ("kick", "snare")},
    {"id": "m_crit_sync",        "cat": "m_tech",   "name": "黄金重音切分",       "base_diff": 11.8, "min_diff": "HARD",    "fingers": 2, "instruments": ("kick", "snare")},
    # 多押爆发（3-4 指）
    {"id": "m_chord_3k",         "cat": "m_chord",  "name": "三押轮转节拍",       "base_diff": 12.2, "min_diff": "HARD",    "fingers": 3, "instruments": ("kick", "snare", "other")},
    {"id": "m_chord_4k",         "cat": "m_chord",  "name": "四押重拍轰炸",       "base_diff": 14.0, "min_diff": "MAXIMUM", "fingers": 4, "instruments": ("kick", "snare")},
    {"id": "m_chord_trill",      "cat": "m_chord",  "name": "双押高速交互海",     "base_diff": 14.6, "min_diff": "MAXIMUM", "fingers": 4, "instruments": ("kick", "snare", "hihat")},
    {"id": "m_dual_stairs",      "cat": "m_chord",  "name": "双轨同步双楼梯",     "base_diff": 15.0, "min_diff": "MAXIMUM", "fingers": 4, "instruments": ("other", "vocals")},
    {"id": "m_micro_jack_chord", "cat": "m_chord",  "name": "微纵连转多押爆发",   "base_diff": 15.4, "min_diff": "SC",      "fingers": 4, "instruments": ("kick", "snare")},
    {"id": "m_24th_burst",       "cat": "m_chord",  "name": "24分高速阶梯爆发",   "base_diff": 16.0, "min_diff": "SC",      "fingers": 4, "instruments": ("other", "hihat")},
    # 交错魔王（3-5 指）
    {"id": "m_scissor_cross",    "cat": "m_boss",   "name": "剪刀反向交错流",     "base_diff": 15.2, "min_diff": "MAXIMUM", "fingers": 4, "instruments": ("other", "vocals")},
    {"id": "m_cross_excursion",  "cat": "m_boss",   "name": "反手出张换手轴",     "base_diff": 14.8, "min_diff": "HARD",    "fingers": 3, "instruments": ("vocals", "snare")},
    {"id": "m_dual_hold_trill",  "cat": "m_boss",   "name": "双长条锁手+双指交互", "base_diff": 15.6, "min_diff": "MAXIMUM", "fingers": 4, "instruments": ("bass", "snare")},
    {"id": "m_hold_burst",       "cat": "m_boss",   "name": "长条底押+单手拆指",  "base_diff": 15.0, "min_diff": "HARD",    "fingers": 3, "instruments": ("bass", "other")},
    {"id": "m_tap_catch_hell",   "cat": "m_boss",   "name": "点划地狱复合",       "base_diff": 15.8, "min_diff": "MAXIMUM", "fingers": 4, "instruments": ("vocals", "other", "hihat")},
    {"id": "m_boss_medley",      "cat": "m_boss",   "name": "全能魔王综合发狂",   "base_diff": 17.0, "min_diff": "SC",      "fingers": 5, "instruments": ("kick", "snare", "vocals", "other")},
    {"id": "m_custom",           "cat": "m_custom", "name": "M8自点网格",         "base_diff": 7.0,  "min_diff": "HARD",    "fingers": 6, "instruments": ("other",)},
]

PC_PATTERN_BY_ID: Dict[str, dict] = {p["id"]: p for p in PC_PATTERN_TAXONOMY}
M8_PATTERN_BY_ID: Dict[str, dict] = {p["id"]: p for p in MOBILE_PATTERN_TAXONOMY}

_DIFF_RANK = {"NORMAL": 0, "MIDDLE": 1, "HARD": 2, "MAXIMUM": 3, "SC": 4}


def evaluate_pattern_difficulty(
    pattern_id: str,
    bpm: float,
    subdivision: int = 4,
    key_mode: str = "4B",
    side_active: bool = False,
) -> dict:
    """量化评估单个键型在指定 BPM / 细分 / 键位下的体感难度 (1.0..18.0)。"""
    entry = PC_PATTERN_BY_ID.get(pattern_id) or M8_PATTERN_BY_ID.get(pattern_id)
    base = float(entry["base_diff"]) if entry else 6.0
    safe_bpm = max(50.0, min(300.0, float(bpm or 120.0)))
    sub = max(2, min(6, int(subdivision or 4)))

    bpm_factor = (safe_bpm / 128.0 - 1.0) * 5.2
    sub_factor = (sub - 2) * 1.15
    mode_factor = 1.25 if key_mode == "6B" else 0.0
    side_factor = 0.9 if (side_active and key_mode != "M8") else 0.0

    score = max(1.0, min(18.0, base + bpm_factor + sub_factor + mode_factor + side_factor))
    if score < 6.0:
        tier = "入门"
    elif score < 11.0:
        tier = "进阶"
    elif score < 14.5:
        tier = "高难"
    else:
        tier = "魔王"

    nps_est = round((safe_bpm / 60.0) * sub * (1.35 if "hs" in pattern_id or "chord" in pattern_id else 1.0), 2)
    return {
        "patternId": pattern_id,
        "name": entry["name"] if entry else pattern_id,
        "score": round(score, 2),
        "tier": tier,
        "npsEst": nps_est,
    }


def _wavg(arr: np.ndarray, hop_ms: float, t0: float, t1: float) -> float:
    if arr is None or arr.size == 0:
        return 0.0
    i0 = max(0, int(t0 / max(1e-3, hop_ms)))
    i1 = min(arr.size, int(math.ceil(t1 / max(1e-3, hop_ms))))
    if i1 <= i0:
        return 0.0
    return float(np.mean(arr[i0:i1]))


def analyze_measure_stems(
    features: dict,
    hop_ms: float,
    start_ms: float,
    beat_ms: float,
    slots: int = 16,
) -> dict:
    """第二步核心：将单个 4/4 小节拆分为 8 分或 16 分网格并提取各轨显著度与主导乐器。"""
    slot_ms = (beat_ms * 4.0) / float(slots)
    def _sample(key: str) -> List[float]:
        arr = features.get(key)
        if arr is None or len(arr) == 0:
            return [0.0] * slots
        np_arr = np.asarray(arr, dtype=np.float32)
        return [
            _wavg(np_arr, hop_ms, start_ms + s * slot_ms, start_ms + (s + 1) * slot_ms)
            for s in range(slots)
        ]

    vocals = _sample("vocals_onset") if features.get("vocals_onset") is not None else _sample("vocals")
    kick = _sample("kick") if features.get("kick") is not None else _sample("low")
    snare = _sample("snare") if features.get("snare") is not None else _sample("mid")
    hihat = _sample("hihat") if features.get("hihat") is not None else _sample("high")
    bass = _sample("bass") if features.get("bass") is not None else _sample("low")
    other = _sample("other_onset") if features.get("other_onset") is not None else _sample("other")
    rms = _sample("rms")

    means = {
        "vocals": float(np.mean(vocals)),
        "kick": float(np.mean(kick)),
        "snare": float(np.mean(snare)),
        "hihat": float(np.mean(hihat)),
        "bass": float(np.mean(bass)),
        "other": float(np.mean(other)),
    }
    dominant = max(means.items(), key=lambda kv: kv[1])[0]
    energy = float(np.mean(rms))
    offbeat_energy = float(np.mean([rms[i] for i in range(slots) if i % 4 in (1, 3)])) if slots >= 4 else energy
    sync_ratio = offbeat_energy / max(1e-5, energy)

    return {
        "slots": slots,
        "vocals": vocals,
        "kick": kick,
        "snare": snare,
        "hihat": hihat,
        "bass": bass,
        "other": other,
        "rms": rms,
        "means": means,
        "dominant": dominant,
        "energy": energy,
        "syncRatio": sync_ratio,
    }


def select_pc_measure_pattern(
    measure_info: dict,
    section_label: str,
    difficulty: str,
    measure_idx: int,
    allow_side: bool = False,
) -> dict:
    """第三步核心：按当前小节主导乐器、切分比、段落与难度挑选最贴合的 PC 键型（严格阻断 NM/HD 侧轨）。"""
    diff = difficulty.upper()
    diff_rank = _DIFF_RANK.get(diff, 1)
    safe_allow_side = bool(allow_side) and diff in ("MAXIMUM", "SC")
    dom = measure_info["dominant"]
    sync_r = measure_info["syncRatio"]
    energy = measure_info["energy"]

    candidates = [
        p for p in PC_PATTERN_TAXONOMY
        if p["id"] != "custom"
        and _DIFF_RANK.get(p["min_diff"], 9) <= diff_rank
        and (safe_allow_side or not p["requires_side"])
    ]
    if not candidates:
        return PC_PATTERN_BY_ID["single_stairs"]

    # 按乐器亲和度与段落情绪打分
    scored = []
    for p in candidates:
        pid = p["id"]
        sc = 1.0
        if dom in p["instruments"]:
            sc += 3.2
        if section_label == "chorus":
            if p["cat"] in ("stream", "jack") or pid in ("side_sc_ttt", "side_interleave", "jump_trill"):
                sc += 1.6
        elif section_label in ("intro", "outro", "bridge"):
            if pid in ("single_stairs", "zigzag_stairs", "split_rails", "ln_single", "ln_dual", "ln_relay", "side_hold_mix"):
                sc += 1.8
        if sync_r > 0.92 and pid == "syncopation":
            sc += 2.2
        if energy > 0.62 and diff == "SC" and pid in ("heavy_hs", "chord_jack", "side_sc_ttt", "dense_js"):
            sc += 1.8
        if diff == "NORMAL" and pid in ("single_stairs", "zigzag_stairs", "two_hand_trill", "split_rails"):
            sc += 1.4
        # 温和轮换，避免连续多小节机械重复同一键型
        phase_bonus = 0.35 * ((measure_idx + len(pid)) % 3 == 0)
        scored.append((sc + phase_bonus, p))

    scored.sort(key=lambda kv: kv[0], reverse=True)
    top_k = scored[:min(4, len(scored))]
    return top_k[measure_idx % len(top_k)][1]


def select_m8_measure_pattern(
    measure_info: dict,
    section_label: str,
    difficulty: str,
    measure_idx: int,
) -> dict:
    """第三步核心（手游 M8）：按主导乐器、段落与难度挑选最贴合的 24 类触控/多指魔王键型。"""
    diff = difficulty.upper()
    diff_rank = _DIFF_RANK.get(diff, 1)
    dom = measure_info["dominant"]

    candidates = [
        p for p in MOBILE_PATTERN_TAXONOMY
        if p["id"] != "m_custom" and _DIFF_RANK.get(p["min_diff"], 9) <= diff_rank
    ]
    if not candidates:
        return M8_PATTERN_BY_ID["m_trill"]

    scored = []
    for p in candidates:
        pid = p["id"]
        sc = 1.0
        if dom in p["instruments"]:
            sc += 3.0
        if diff == "SC" and section_label in ("chorus", "pre-chorus") and p["cat"] in ("m_chord", "m_boss"):
            sc += 2.6
        elif diff == "MAXIMUM" and section_label == "chorus" and p["cat"] in ("m_chord", "m_boss"):
            sc += 2.0
        elif diff == "HARD" and section_label == "chorus" and pid in ("m_chord_3k", "m_hold_burst", "m_cross_excursion", "m_crit_sync"):
            sc += 1.9
        elif section_label == "chorus" and pid in ("m_catch_weave", "m_jack_trill", "m_crit_sync", "m_sweep_stairs", "m_hand_switch"):
            sc += 1.4
        elif section_label in ("intro", "bridge", "outro") and pid in ("m_catch_snake", "m_lock_hold", "m_dual_hold_trill", "m_wide_chord", "m_grand_stairs"):
            sc += 1.6
        phase_bonus = 0.4 * ((measure_idx + len(pid)) % 3 == 0)
        scored.append((sc + phase_bonus, p))

    scored.sort(key=lambda kv: kv[0], reverse=True)
    top_k = scored[:min(4, len(scored))]
    return top_k[measure_idx % len(top_k)][1]


def detect_song_soflan_changes(
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    sections: List[dict],
    difficulty: str,
) -> List[dict]:
    """
    依据歌曲自身段落能量与局部节奏快慢变化，仅在高难谱（MAXIMUM / SC）生成克制顺手的动态变速事件。
    - 绝不出现在 NORMAL / HARD 谱面
    - 首个变速不早于 4500ms（确保 3 秒前置预警横幅完整呈现）
    - 相邻变速间隔 >= 6000ms，倍率范围限定在 0.72×..1.26× 并自然回到 1.00×
    """
    diff = str(difficulty or "").upper()
    if diff not in ("MAXIMUM", "SC"):
        return []
    if not sections or duration_ms < 25000:
        return []

    rms = np.asarray(features.get("rms") if features.get("rms") is not None else [], dtype=np.float32)
    if rms.size < 32:
        return []

    global_rms = float(np.mean(rms))
    if global_rms <= 1e-4:
        return []

    max_events = 6 if diff == "SC" else 4
    min_gap_ms = 6500
    events: List[dict] = []
    cur_mult = 1.0
    last_t = -99999.0

    for sec in sections:
        s_start = float(sec.get("startMs") or 0.0)
        s_end = float(sec.get("endMs") or 0.0)
        label = str(sec.get("label") or "verse")
        if s_start < 4500.0 or s_end > duration_ms - 3000.0 or (s_end - s_start) < 4000.0:
            continue
        if s_start - last_t < min_gap_ms:
            continue

        sec_rms = _wavg(rms, hop_ms, s_start, s_end)
        ratio = sec_rms / max(1e-5, global_rms)

        target_mult = 1.0
        ev_label = "NORMAL"
        if label in ("bridge", "outro") or ratio < 0.72:
            target_mult = 0.76 if diff == "SC" else 0.82
            ev_label = "SLOW"
        elif label == "chorus" and ratio > 1.18:
            target_mult = 1.22 if diff == "SC" else 1.14
            ev_label = "ACCEL"
        elif label == "pre-chorus" and ratio < 0.88:
            target_mult = 0.88
            ev_label = "HOLD BACK"
        else:
            target_mult = 1.0
            ev_label = "NORMAL"

        target_mult = round(max(0.72, min(1.26, target_mult)), 2)
        if abs(target_mult - cur_mult) < 0.08:
            continue

        events.append({
            "timeMs": int(round(s_start)),
            "speedMult": target_mult,
            "label": ev_label,
        })
        cur_mult = target_mult
        last_t = s_start
        if len(events) >= max_events - 1:
            break

    # 若结尾未回到 1.00× 且有足够时间，温和复位
    if events and abs(cur_mult - 1.0) >= 0.05:
        reset_t = min(duration_ms - 4000, max(int(last_t) + min_gap_ms, int(duration_ms * 0.88)))
        if reset_t > last_t + 4500:
            events.append({
                "timeMs": int(reset_t),
                "speedMult": 1.0,
                "label": "NORMAL",
            })

    return events


if __name__ == "__main__":
    print(f"PC patterns: {len(PC_PATTERN_TAXONOMY)}, M8 patterns: {len(MOBILE_PATTERN_TAXONOMY)}")
    for pid in ("single_stairs", "dense_js", "side_sc_ttt", "m_catch_snake", "m_jack_trill"):
        print(" ", evaluate_pattern_difficulty(pid, 148.0, 4, "6B" if pid == "side_sc_ttt" else "4B", pid == "side_sc_ttt"))
