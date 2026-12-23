#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl 手写 DJMAX RESPECT V 风格 4B / 6B SC 编排引擎与专属剧本库

针对节奏特别快（148.8–170.9 BPM）且尚无 SC 的 10 首精选曲目，
编写 10 张 4B SC（Lv.16–18）+ 2 张 6B SC（Lv.18）共 12 张逐乐段手写特制谱。

核心 DJMAX RESPECT V SC 技法库：
- 4B:
  * trill_4b / jump_trill_4b : 跨手高速大交互（0-2/1-3）与 [0,2]-[1,3] 交互双押
  * return_stair_4b / double_stair_4b : 音高折返楼梯与 2K 双楼梯（[0,1]-[1,2]-[2,3]-[1,2]）
  * chordstream_4b : 16 分 Jumpstream + 强拍 3K Handstream 锚点
  * jack_4b : 受控 16 分 2–3 连短叠键与 Chordjack（硬上限 <= 3 连）
  * ln_tech_4b : 单/双押长按 LN + 另手 16 分楼梯/交互 + 副手流畅衔接
  * side_stream_4b : DJMAX 风格交错主轨切分节奏型，并由统一侧键模块在重拍/段落转折处克制点缀
  * anchor_synco_4b : 主歌/Rap 单手锚点 + 16 分反拍切分留白
- 6B:
  * denim_6b : [0,2,4]<->[1,3,5] 与 0-3-1-4-2-5 错位交错瀑布流
  * stair_6b / sym_frame_6b : 6 轨大扫折返楼梯、[0,5]-[1,4]-[2,3] 对称收张与 1-6 外框夹心
  * ln_tech_6b / side_stream_6b : 6 轨 LN 控手与交错主轨节奏型（搭配克制侧轨重拍点缀）
"""

from __future__ import annotations

import math
import random
from typing import Dict, List, Optional, Tuple

import numpy as np

try:
    from pc_chart_engine import (
        _PCTimeline,
        _break_dead_dna_loops,
        _calibrate_pc_level,
        _cap_rapid_lane_runs,
        _compute_pc_stats,
        _get_stem,
        _section_at,
        _wavg,
        _wmax,
        place_restrained_pc_sides,
    )
except ImportError:
    from tools.pc_chart_engine import (
        _PCTimeline,
        _break_dead_dna_loops,
        _calibrate_pc_level,
        _cap_rapid_lane_runs,
        _compute_pc_stats,
        _get_stem,
        _section_at,
        _wavg,
        _wmax,
        place_restrained_pc_sides,
    )


# ---------------------------------------------------------------------------
# 10 首全新高 BPM 快歌的 12 份手写 DJMAX SC 逐乐段编排剧本（与原有 13 首零重复）
# ---------------------------------------------------------------------------
HANDCRAFTED_SC_BLUEPRINTS: Dict[str, dict] = {
    # === 4B SC Lv.18 Boss (3 张) ===
    "sc-83-idol-4b": {
        "songId": 83,
        "mode": "4B",
        "targetLevel": 18,
        "scTier": "boss",
        "minAvg": 13.0,
        "minPeak": 24,
        "title": "アイドル · 4B SC Lv.18 Boss（DJMAX 综合魔王谱）",
        "comment": (
            "【手写 4B SC Lv.18 Boss】对标 DJMAX RESPECT V 4B 顶尖 SC："
            "主歌切分锚点与克制侧轨重拍点缀、预副歌双楼梯爬升、三段副歌递进演变为 "
            "Jump Trill / Handstream / Chordjack 综合连打，桥段 LN 控手过渡，"
            "终副歌爆发 4B 极限综合交互。"
        ),
        "chorus_seq": [
            ["chordstream", "side_stream", "double_stair", "jump_trill"],
            ["chordstream", "jack_burst", "side_stream", "handstream_peak"],
            ["jump_trill", "double_stair", "jack_burst", "handstream_peak"],
        ],
        "pre_seq": ["return_stair", "ln_tech", "side_stream", "chordstream"],
        "verse_seq": ["anchor_synco", "trill", "ln_tech", "return_stair"],
        "bridge_seq": ["ln_tech", "side_stream", "return_stair", "trill"],
        "intro_seq": ["ln_tech", "anchor_synco", "return_stair"],
        "outro_seq": ["double_stair", "ln_tech", "side_stream"],
        "side_density": 0.68,
        "triple_prob": 0.56,
        "double_prob": 0.68,
        "jack_prob": 0.24,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-401-wanshenji-4b": {
        "songId": 401,
        "mode": "4B",
        "targetLevel": 18,
        "scTier": "boss",
        "minAvg": 13.0,
        "minPeak": 24,
        "title": "万神纪 · 4B SC Lv.18 Boss（古风双楼梯与重炮 Chordjack）",
        "comment": (
            "【手写 4B SC Lv.18 Boss】围绕 166 BPM 澎湃鼓点与古风长乐句编排："
            "副歌以 2K 双楼梯、3K Handstream 与受控 16 分 Chordjack 为骨架，"
            "穿插双押 LN 长音控手与克制左右侧轨重拍点缀，尾段密集切分收束。"
        ),
        "chorus_seq": [
            ["double_stair", "chordstream", "side_stream", "handstream_peak"],
            ["jack_burst", "double_stair", "jump_trill", "handstream_peak"],
            ["handstream_peak", "double_stair", "jack_burst", "side_stream"],
        ],
        "pre_seq": ["return_stair", "side_stream", "double_stair", "ln_tech"],
        "verse_seq": ["anchor_synco", "return_stair", "ln_tech", "trill"],
        "bridge_seq": ["ln_tech", "anchor_synco", "return_stair", "double_stair"],
        "intro_seq": ["anchor_synco", "return_stair", "side_stream"],
        "outro_seq": ["ln_tech", "return_stair", "side_stream"],
        "side_density": 0.64,
        "triple_prob": 0.58,
        "double_prob": 0.70,
        "jack_prob": 0.26,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-355-emotion-4b": {
        "songId": 355,
        "mode": "4B",
        "targetLevel": 18,
        "scTier": "boss",
        "minAvg": 13.0,
        "minPeak": 24,
        "title": "EMOTION · 4B SC Lv.18 Boss（171 BPM 疾速 Trill 与折返流）",
        "comment": (
            "【手写 4B SC Lv.18 Boss】充分发挥 170.9 BPM 极速优势："
            "副歌采用高密度跨手大交互（0-2 / 1-3）、Jump Trill 与折返双楼梯无缝衔接，"
            "主歌留白配合克制侧轨点缀与短叠键呼吸，考验高速耐力与水平读谱。"
        ),
        "chorus_seq": [
            ["jump_trill", "trill", "chordstream", "side_stream"],
            ["trill", "double_stair", "jump_trill", "handstream_peak"],
            ["jump_trill", "handstream_peak", "double_stair", "jack_burst"],
        ],
        "pre_seq": ["trill", "return_stair", "side_stream", "chordstream"],
        "verse_seq": ["anchor_synco", "trill", "ln_tech", "return_stair"],
        "bridge_seq": ["ln_tech", "trill", "side_stream", "double_stair"],
        "intro_seq": ["trill", "ln_tech", "return_stair"],
        "outro_seq": ["double_stair", "side_stream", "ln_tech"],
        "side_density": 0.62,
        "triple_prob": 0.52,
        "double_prob": 0.66,
        "jack_prob": 0.20,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    # === 4B SC Lv.17 (4 张) ===
    "sc-82-starlight-prologue-4b": {
        "songId": 82,
        "mode": "4B",
        "targetLevel": 17,
        "scTier": "high",
        "minAvg": 11.6,
        "minPeak": 22,
        "title": "Starlight Prologue · 4B SC Lv.17（闪耀楼梯与双押流）",
        "comment": (
            "【手写 4B SC Lv.17】165.3 BPM 偶像舞台疾速谱：以流畅 4B 折返楼梯、"
            "清爽双押流与克制侧轨重拍点缀为核心，副歌二/三段叠加 Jump Trill 与 3K 锚点。"
        ),
        "chorus_seq": [
            ["return_stair", "chordstream", "side_stream", "double_stair"],
            ["chordstream", "jump_trill", "side_stream", "handstream_peak"],
            ["double_stair", "jump_trill", "chordstream", "handstream_peak"],
        ],
        "pre_seq": ["return_stair", "ln_tech", "side_stream"],
        "verse_seq": ["anchor_synco", "return_stair", "ln_tech"],
        "bridge_seq": ["ln_tech", "anchor_synco", "side_stream"],
        "intro_seq": ["return_stair", "ln_tech"],
        "outro_seq": ["return_stair", "ln_tech"],
        "side_density": 0.58,
        "triple_prob": 0.42,
        "double_prob": 0.58,
        "jack_prob": 0.16,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-278-mystic-light-quest-4b": {
        "songId": 278,
        "mode": "4B",
        "targetLevel": 17,
        "scTier": "high",
        "minAvg": 11.6,
        "minPeak": 22,
        "title": "Mystic Light Quest · 4B SC Lv.17（电音切分与 LN 控手）",
        "comment": (
            "【手写 4B SC Lv.17】方舟电音 160.2 BPM 特制谱："
            "强调 LN 长音控手、合成器 16 分切分锚点、跳跃双押流与克制侧轨重拍点缀。"
        ),
        "chorus_seq": [
            ["ln_tech", "chordstream", "side_stream", "jump_trill"],
            ["chordstream", "double_stair", "side_stream", "jack_burst"],
            ["jump_trill", "ln_tech", "handstream_peak", "double_stair"],
        ],
        "pre_seq": ["ln_tech", "side_stream", "return_stair"],
        "verse_seq": ["anchor_synco", "ln_tech", "trill"],
        "bridge_seq": ["ln_tech", "side_stream", "return_stair"],
        "intro_seq": ["anchor_synco", "ln_tech"],
        "outro_seq": ["ln_tech", "side_stream"],
        "side_density": 0.62,
        "triple_prob": 0.40,
        "double_prob": 0.58,
        "jack_prob": 0.18,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-144-juetijueming-4b": {
        "songId": 144,
        "mode": "4B",
        "targetLevel": 17,
        "scTier": "high",
        "minAvg": 11.6,
        "minPeak": 22,
        "title": "绝体绝命 · 4B SC Lv.17（暗黑 Chordjack 与短叠键爆发）",
        "comment": (
            "【手写 4B SC Lv.17】紧扣 152 BPM 锐利鼓点：主歌以切分锚点压迫铺垫，"
            "副歌倾泻受控 16 分短叠键（<=3 连）、Chordjack 与 Handstream 重击，"
            "桥段切换双押 LN 拉扯呼吸。"
        ),
        "chorus_seq": [
            ["jack_burst", "chordstream", "side_stream", "double_stair"],
            ["chordstream", "jack_burst", "jump_trill", "handstream_peak"],
            ["jack_burst", "handstream_peak", "side_stream", "double_stair"],
        ],
        "pre_seq": ["anchor_synco", "jack_burst", "side_stream"],
        "verse_seq": ["anchor_synco", "trill", "ln_tech"],
        "bridge_seq": ["ln_tech", "anchor_synco", "return_stair"],
        "intro_seq": ["anchor_synco", "side_stream"],
        "outro_seq": ["jack_burst", "ln_tech"],
        "side_density": 0.56,
        "triple_prob": 0.44,
        "double_prob": 0.62,
        "jack_prob": 0.28,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-413-jiujiubashiyi-4b": {
        "songId": 413,
        "mode": "4B",
        "targetLevel": 17,
        "scTier": "high",
        "minAvg": 11.6,
        "minPeak": 22,
        "title": "九九八十一 · 4B SC Lv.17（疾走双楼梯与交错交互）",
        "comment": (
            "【手写 4B SC Lv.17】148.8 BPM 长曲耐力综合谱："
            "以连续折返楼梯、2K 双楼梯和跨手 Trill 为主干，副歌逐轮递进强化双押密度并以克制侧轨重拍点缀乐段转折。"
        ),
        "chorus_seq": [
            ["double_stair", "return_stair", "chordstream", "side_stream"],
            ["double_stair", "jump_trill", "jack_burst", "chordstream"],
            ["handstream_peak", "double_stair", "jump_trill", "side_stream"],
        ],
        "pre_seq": ["return_stair", "double_stair", "side_stream"],
        "verse_seq": ["anchor_synco", "return_stair", "trill"],
        "bridge_seq": ["ln_tech", "return_stair", "side_stream"],
        "intro_seq": ["return_stair", "anchor_synco"],
        "outro_seq": ["double_stair", "ln_tech"],
        "side_density": 0.55,
        "triple_prob": 0.40,
        "double_prob": 0.60,
        "jack_prob": 0.20,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    # === 4B SC Lv.16 (3 张) ===
    "sc-439-ballerina-4b": {
        "songId": 439,
        "mode": "4B",
        "targetLevel": 16,
        "scTier": "mid",
        "minAvg": 10.4,
        "minPeak": 20,
        "title": "バレリーコ · 4B SC Lv.16（跳拍切分与摇摆双押）",
        "comment": (
            "【手写 4B SC Lv.16】149.8 BPM 轻快摇摆风：主歌突出 16 分切分锚点与单手 LN 滑落，"
            "副歌以明快折返楼梯、跳跃双押与克制侧轨重拍点缀营造舞蹈律动。"
        ),
        "chorus_seq": [
            ["return_stair", "chordstream", "anchor_synco", "side_stream"],
            ["chordstream", "double_stair", "jump_trill", "side_stream"],
        ],
        "pre_seq": ["return_stair", "ln_tech", "anchor_synco"],
        "verse_seq": ["anchor_synco", "ln_tech", "trill"],
        "bridge_seq": ["ln_tech", "return_stair", "side_stream"],
        "intro_seq": ["anchor_synco", "return_stair"],
        "outro_seq": ["return_stair", "ln_tech"],
        "side_density": 0.50,
        "triple_prob": 0.26,
        "double_prob": 0.50,
        "jack_prob": 0.14,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-367-clear-4b": {
        "songId": 367,
        "mode": "4B",
        "targetLevel": 16,
        "scTier": "mid",
        "minAvg": 10.4,
        "minPeak": 20,
        "title": "CLEAR · 4B SC Lv.16（清透高速流与 LN 过渡）",
        "comment": (
            "【手写 4B SC Lv.16】164.1 BPM 通透疾速谱：强调纯净 16 分交互流、顺滑折返楼梯与 "
            "清爽 LN 控手过渡，副歌二段起加入 Jump Trill 与克制侧轨重拍点缀。"
        ),
        "chorus_seq": [
            ["return_stair", "trill", "chordstream", "side_stream"],
            ["chordstream", "double_stair", "side_stream", "jump_trill"],
        ],
        "pre_seq": ["ln_tech", "return_stair", "side_stream"],
        "verse_seq": ["ln_tech", "anchor_synco", "return_stair"],
        "bridge_seq": ["ln_tech", "trill", "anchor_synco"],
        "intro_seq": ["ln_tech", "return_stair"],
        "outro_seq": ["ln_tech", "side_stream"],
        "side_density": 0.48,
        "triple_prob": 0.24,
        "double_prob": 0.48,
        "jack_prob": 0.12,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-417-lime-letter-4b": {
        "songId": 417,
        "mode": "4B",
        "targetLevel": 16,
        "scTier": "mid",
        "minAvg": 10.4,
        "minPeak": 20,
        "title": "酸橙色信笺 · 4B SC Lv.16（高速单押流与侧轨点缀）",
        "comment": (
            "【手写 4B SC Lv.16】160.2 BPM 清新高速流式入门 SC："
            "大量运用易读的顺/折返楼梯、单手 LN 与克制侧轨重拍点缀，手感顺滑流畅。"
        ),
        "chorus_seq": [
            ["return_stair", "chordstream", "trill", "side_stream"],
            ["double_stair", "chordstream", "side_stream", "jump_trill"],
        ],
        "pre_seq": ["return_stair", "side_stream", "ln_tech"],
        "verse_seq": ["anchor_synco", "return_stair", "ln_tech"],
        "bridge_seq": ["ln_tech", "return_stair", "trill"],
        "intro_seq": ["return_stair", "ln_tech"],
        "outro_seq": ["ln_tech", "return_stair"],
        "side_density": 0.50,
        "triple_prob": 0.24,
        "double_prob": 0.48,
        "jack_prob": 0.12,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    # === 6B SC Lv.18 Boss (2 张) ===
    "sc-83-idol-6b": {
        "songId": 83,
        "mode": "6B",
        "targetLevel": 18,
        "scTier": "boss",
        "minAvg": 14.0,
        "minPeak": 26,
        "title": "アイドル · 6B SC Lv.18 Boss（Denim 瀑布与 6B LN Tech）",
        "comment": (
            "【手写 6B SC Lv.18 Boss】对标 DJMAX RESPECT V 6B 顶尖 SC："
            "副歌融合错位 Denim 瀑布（[0,2,4]<->[1,3,5] / 0-3-1-4-2-5）、"
            "6 轨对称收张（1-6 夹心）、LN 控手与克制侧轨重拍点缀。"
        ),
        "chorus_seq": [
            ["denim_6b", "side_stream", "sym_frame_6b", "chordstream"],
            ["denim_6b", "stair_6b", "side_stream", "handstream_peak"],
            ["sym_frame_6b", "denim_6b", "jack_burst", "handstream_peak"],
        ],
        "pre_seq": ["stair_6b", "ln_tech", "side_stream", "denim_6b"],
        "verse_seq": ["anchor_synco", "stair_6b", "ln_tech", "trill"],
        "bridge_seq": ["ln_tech", "sym_frame_6b", "side_stream", "stair_6b"],
        "intro_seq": ["ln_tech", "stair_6b"],
        "outro_seq": ["sym_frame_6b", "ln_tech", "side_stream"],
        "side_density": 0.66,
        "triple_prob": 0.56,
        "double_prob": 0.68,
        "jack_prob": 0.18,
        "ln_release_side": True,
        "boss_vibro": False,
    },
    "sc-401-wanshenji-6b": {
        "songId": 401,
        "mode": "6B",
        "targetLevel": 18,
        "scTier": "boss",
        "minAvg": 14.0,
        "minPeak": 26,
        "title": "万神纪 · 6B SC Lv.18 Boss（古风大扫楼梯与 1-6 夹心）",
        "comment": (
            "【手写 6B SC Lv.18 Boss】充分发挥 6 轨横向空间："
            "编排 6 轨全幅大扫折返楼梯、[0,5]-[1,4]-[2,3] 对称收张、"
            "Denim 交错瀑布与克制双侧轨重拍点缀，还原古风管弦史诗压迫感。"
        ),
        "chorus_seq": [
            ["stair_6b", "denim_6b", "sym_frame_6b", "side_stream"],
            ["sym_frame_6b", "denim_6b", "chordstream", "handstream_peak"],
            ["denim_6b", "stair_6b", "jack_burst", "handstream_peak"],
        ],
        "pre_seq": ["stair_6b", "sym_frame_6b", "side_stream", "ln_tech"],
        "verse_seq": ["anchor_synco", "stair_6b", "ln_tech", "sym_frame_6b"],
        "bridge_seq": ["ln_tech", "sym_frame_6b", "stair_6b", "side_stream"],
        "intro_seq": ["sym_frame_6b", "stair_6b"],
        "outro_seq": ["sym_frame_6b", "ln_tech", "side_stream"],
        "side_density": 0.64,
        "triple_prob": 0.58,
        "double_prob": 0.70,
        "jack_prob": 0.20,
        "ln_release_side": True,
        "boss_vibro": False,
    },
}


# ---------------------------------------------------------------------------
# 技法词典（按 4/4 小节 16 格 slot=0..15 定义每一格的目标轨道组）
# ---------------------------------------------------------------------------
def _pick_bar_pattern(tech: str, lc: int, bar_idx: int, rng: random.Random) -> List[List[int]]:
    """返回长度 16 的轨道组列表（空列表表示该 16 分格留白或依能量补点）。"""
    flip = (bar_idx % 2 == 1)
    if lc == 4:
        if tech == "trill":
            pairs = [(0, 2), (1, 3), (0, 1), (2, 3), (0, 3), (1, 2)]
            a, b = pairs[bar_idx % len(pairs)]
            return [[a] if s % 2 == 0 else [b] for s in range(16)]
        if tech == "jump_trill":
            p1, p2 = ([0, 2], [1, 3]) if not flip else ([0, 3], [1, 2])
            seq = []
            for s in range(16):
                if s in (0, 4, 8, 12):
                    seq.append(p1)
                elif s in (2, 6, 10, 14):
                    seq.append(p2)
                else:
                    seq.append([p1[0] if s % 4 == 1 else p2[1]])
            return seq
        if tech == "return_stair":
            # 6-8 音折返楼梯避免 >=10 音单调死循环螺旋
            base = [0, 1, 2, 3, 2, 1, 0, 2, 3, 1, 2, 0, 1, 3, 2, 0]
            if flip:
                base = [3 - x for x in base]
            return [[x] for x in base]
        if tech == "double_stair":
            motifs = [
                [[0, 1], [2], [1, 2], [3], [2, 3], [1], [1, 2], [0],
                 [0, 2], [1], [1, 3], [2], [0, 3], [1], [2, 3], [0]],
                [[2, 3], [1], [1, 2], [0], [0, 1], [2], [1, 2], [3],
                 [1, 3], [2], [0, 2], [1], [0, 1], [3], [1, 3], [2]],
            ]
            return motifs[bar_idx % len(motifs)]
        if tech == "chordstream":
            js = [
                [[0, 2], [1], [3], [2], [1, 3], [0], [2], [1],
                 [0, 3], [2], [1], [3], [0, 2], [3], [1], [2]],
                [[1, 3], [0], [2], [3], [0, 2], [1], [3], [2],
                 [1, 2], [3], [0], [2], [0, 3], [1], [2], [0]],
            ]
            return js[bar_idx % len(js)]
        if tech == "handstream_peak":
            hs = [
                [[0, 1, 3], [2], [0, 2], [1], [0, 2, 3], [1], [3], [2],
                 [1, 2, 3], [0], [1, 3], [2], [0, 1, 2], [3], [0, 2], [1]],
                [[0, 2, 3], [1], [1, 3], [0], [0, 1, 2], [3], [0, 2], [1],
                 [0, 1, 3], [2], [2, 3], [0], [1, 2, 3], [0], [1, 3], [2]],
            ]
            return hs[bar_idx % len(hs)]
        if tech == "jack_burst":
            # 受控 2-3 连短叠键 + 跨手缓冲
            jl = [0, 3, 1, 2][bar_idx % 4]
            alt = 3 - jl
            mid = (jl + 1) % 4
            other = (alt + 1) % 4
            return [
                [jl, alt], [jl], [mid], [other],
                [alt, other], [alt], [jl], [mid],
                [jl, mid], [jl], [other], [alt],
                [mid, alt], [mid], [jl], [other],
            ]
        if tech == "side_stream":
            pat = [
                [[0], [2], [1, 3], [0], [2], [1], [0, 3], [2],
                 [3], [1], [0, 2], [3], [1], [2], [1, 3], [0]],
                [[3], [1], [0, 2], [3], [1], [2], [1, 3], [0],
                 [0], [2], [1, 3], [0], [2], [1], [0, 3], [2]],
            ]
            return pat[bar_idx % len(pat)]
        if tech == "anchor_synco":
            # 单手锚点 + 16 分切分留白
            anc = 0 if not flip else 3
            return [
                [anc, 3 - anc], [], [1 if anc == 0 else 2], [anc],
                [], [2 if anc == 0 else 1], [3 - anc], [anc],
                [anc, 2 if anc == 0 else 1], [], [3 - anc], [anc],
                [1, 2], [], [3 - anc], [],
            ]
        # ln_tech 默认副手流
        hold_side = 0 if not flip else 3
        other_lanes = [1, 2, 3] if hold_side == 0 else [2, 1, 0]
        return [[other_lanes[s % 3]] if s % 2 == 0 or s in (3, 7, 11, 15) else [] for s in range(16)]

    # 6B 技法词典
    if tech == "denim_6b":
        if not flip:
            return [
                [0, 2, 4], [1], [3, 5], [2],
                [0, 4], [1, 3], [5], [2],
                [0, 2, 4], [3], [1, 5], [0],
                [2, 4], [1, 3, 5], [0], [2],
            ]
        return [
            [0], [3], [1], [4], [2], [5], [1], [4],
            [0, 3], [2], [1, 4], [5], [2, 5], [1], [0, 3], [4],
        ]
    if tech == "stair_6b":
        if not flip:
            seq = [0, 1, 2, 3, 4, 5, 3, 2, 1, 0, 2, 4, 5, 3, 1, 0]
        else:
            seq = [5, 4, 3, 2, 1, 0, 2, 3, 4, 5, 3, 1, 0, 2, 4, 5]
        return [[x] if s not in (0, 8) else [x, 5 - x] for s, x in enumerate(seq)]
    if tech == "sym_frame_6b":
        return [
            [0, 5], [2], [1, 4], [3],
            [2, 3], [0], [1, 4], [5],
            [0, 5], [1], [2, 4], [3],
            [1, 3, 5], [0], [2, 4], [1],
        ]
    if tech == "chordstream":
        return [
            [0, 4], [2], [1, 5], [3],
            [0, 3], [2], [4, 5], [1],
            [0, 2, 5], [3], [1, 4], [2],
            [0, 5], [1], [3, 4], [2],
        ]
    if tech == "handstream_peak":
        return [
            [0, 2, 5], [1], [3, 4], [2],
            [1, 3, 5], [0], [2, 4], [3],
            [0, 3, 5], [1], [2, 4], [0],
            [0, 2, 4], [5], [1, 3, 5], [2],
        ]
    if tech == "jack_burst":
        jl = [0, 5, 2, 3][bar_idx % 4]
        return [
            [jl, 5 - jl], [jl], [(jl + 1) % 6], [(5 - jl + 5) % 6],
            [5 - jl, (jl + 2) % 6], [5 - jl], [(jl + 1) % 6], [jl],
            [jl, (jl + 2) % 6], [jl], [(5 - jl)], [(jl + 3) % 6],
            [(jl + 1) % 6, 5 - jl], [(jl + 1) % 6], [0], [5],
        ]
    if tech == "side_stream":
        return [
            [0, 5], [2], [3], [1], [4], [2], [0, 4], [3],
            [1, 5], [2], [0], [4], [3], [1], [2, 5], [0],
        ]
    if tech == "trill":
        a, b = ([(0, 4), (1, 5), (2, 3), (0, 5)][bar_idx % 4])
        return [[a] if s % 2 == 0 else [b] for s in range(16)]
    if tech == "anchor_synco":
        anc = 0 if not flip else 5
        return [
            [anc, 5 - anc], [], [2], [anc],
            [], [3], [4], [anc],
            [anc, 3], [], [1], [anc],
            [2, 4], [], [5 - anc], [],
        ]
    # ln_tech 6B
    hold_side = 0 if not flip else 5
    other = [2, 3, 4, 1] if hold_side == 0 else [3, 2, 1, 4]
    return [[other[s % len(other)]] if s % 2 == 0 or s in (3, 7, 11, 15) else [] for s in range(16)]


def build_handcrafted_djmax_sc(
    chart_id: str,
    features: dict,
    hop_ms: float,
    bpm: float,
    offset_ms: float,
    duration_ms: int,
    sections: List[dict],
    phrases: List[dict],
    song_name: str,
    *,
    seed: Optional[int] = None,
) -> Tuple[List[dict], int, float, str, dict]:
    """根据 HANDCRAFTED_SC_BLUEPRINTS 构建手写 DJMAX RESPECT V 风格 4B/6B SC 谱面。"""
    bp = HANDCRAFTED_SC_BLUEPRINTS[chart_id]
    mode = bp["mode"]
    lc = 6 if mode == "6B" else 4
    target_lv = int(bp["targetLevel"])
    min_avg = float(bp["minAvg"])
    min_peak = int(bp["minPeak"])
    rng = random.Random(seed if seed is not None else hash((chart_id, bp["songId"], mode)) & 0xFFFFFFFF)

    beat_ms = 60000.0 / bpm
    step_ms = beat_ms / 4.0
    bar_ms = beat_ms * 4.0
    # 与 pc_chart_engine 保持一致：4B/6B SC 安全单轨间距
    lane_min_dt = max(108, int(round(step_ms * 0.85)))
    max_rapid_run = 3  # 硬性守卫：非保护区间单轨 dt<=145ms 连击 <= 3

    rms = _get_stem(features, "np_rms", "rms")
    voc_on = _get_stem(features, "vocals_onset", "np_harm_flux")
    voc_sus = _get_stem(features, "vocals_sustain", "np_harm")
    drm_on = _get_stem(features, "drums_onset", "np_perc_flux")
    kick_on = _get_stem(features, "kick_onset", "np_perc_low")
    snare_on = _get_stem(features, "snare_onset", "np_perc_mid")
    hihat_on = _get_stem(features, "hihat_onset", "np_perc_high")
    bas_sus = _get_stem(features, "bass_sustain", "low")
    oth_on = _get_stem(features, "other_onset", "np_harm_flux")

    active_idx = np.where(rms > 0.065)[0]
    first_ms = float(active_idx[0] * hop_ms) if active_idx.size else 550.0
    last_ms = float(active_idx[-1] * hop_ms) if active_idx.size else float(duration_ms - 700)
    play_start = max(550.0, first_ms + 70.0)
    play_end = min(float(duration_ms) - 420.0, last_ms - 100.0)

    total_bars = max(1, int(math.ceil((play_end - offset_ms) / bar_ms)))
    total_slots = max(1, int((play_end - offset_ms) / step_ms))
    sample_idx = np.clip(
        (np.array([offset_ms + s * step_ms for s in range(total_slots)], dtype=np.float32) / hop_ms).astype(np.int32),
        0,
        max(0, rms.size - 1),
    )
    active_rms_vals = rms[sample_idx]
    rms_floor = max(0.052, float(np.percentile(active_rms_vals, 8)) * 0.70) if active_rms_vals.size else 0.058

    tl = _PCTimeline(mode, duration_ms)
    last_hold_ms = -99999.0
    hold_budget = 0.145
    chorus_visit = -1
    prev_sec_label = ""

    for bar_idx in range(total_bars):
        bar_start = offset_ms + bar_idx * bar_ms
        if bar_start + bar_ms < play_start or bar_start > play_end:
            continue
        sec_label = _section_at(sections, bar_start + bar_ms * 0.35)
        if sec_label == "chorus" and prev_sec_label != "chorus":
            chorus_visit += 1
        prev_sec_label = sec_label

        # 选择本小节专属手写技法
        if sec_label == "chorus":
            c_groups = bp["chorus_seq"]
            grp = c_groups[min(len(c_groups) - 1, max(0, chorus_visit))]
            tech = grp[bar_idx % len(grp)]
        elif sec_label == "pre-chorus":
            seq = bp["pre_seq"]
            tech = seq[bar_idx % len(seq)]
        elif sec_label == "bridge":
            seq = bp["bridge_seq"]
            tech = seq[bar_idx % len(seq)]
        elif sec_label == "intro":
            seq = bp["intro_seq"]
            tech = seq[bar_idx % len(seq)]
        elif sec_label == "outro":
            seq = bp["outro_seq"]
            tech = seq[bar_idx % len(seq)]
        else:
            seq = bp["verse_seq"]
            tech = seq[bar_idx % len(seq)]

        is_chorus = sec_label == "chorus"
        is_pre = sec_label == "pre-chorus"
        is_quiet = sec_label in ("intro", "bridge", "outro")

        bar_rms = _wavg(rms, hop_ms, bar_start, bar_start + bar_ms)
        if bar_rms < rms_floor * 0.90:
            continue

        pattern = _pick_bar_pattern(tech, lc, bar_idx, rng)

        def hold_ratio_ok() -> bool:
            tot = max(1, tl.count_notes())
            return (tl.count_holds() / tot) < hold_budget

        # LN Tech 小节：在首拍放 1 轨长按或双押 LN（侧键统一在主轨完成后克制投放）
        if tech == "ln_tech" and hold_ratio_ok() and bar_start >= play_start:
            end_beats = 2.0 if not is_chorus else 1.5
            ln_end = int(round(bar_start + end_beats * beat_ms - step_ms * 0.45))
            if ln_end < play_end and (bar_start - last_hold_ms) >= beat_ms * 1.4:
                h_lane = 0 if bar_idx % 2 == 0 else (lc - 1)
                h_pair = [h_lane]
                if not is_quiet and is_pre and lc == 6 and rng.random() < 0.45:
                    h_pair = [0, 1] if h_lane == 0 else [4, 5]
                if all(tl.can_place(p, int(round(bar_start)), ln_end, min_gap=lane_min_dt) for p in h_pair):
                    for p in h_pair:
                        tl.add(p, int(round(bar_start)), "hold", ln_end, min_gap=lane_min_dt)
                    last_hold_ms = bar_start

        for slot in range(16):
            t_ms = bar_start + slot * step_ms
            if t_ms < play_start or t_ms > play_end:
                continue
            local_rms = _wavg(rms, hop_ms, t_ms - 25, t_ms + 45)
            if local_rms < rms_floor:
                continue

            t_i = int(round(t_ms))
            sub = slot % 4
            is_downbeat = slot == 0
            v_e = _wmax(voc_on, hop_ms, t_ms - 28, t_ms + 28)
            d_e = _wmax(drm_on, hop_ms, t_ms - 26, t_ms + 26)
            k_e = _wmax(kick_on, hop_ms, t_ms - 28, t_ms + 28)
            o_e = _wmax(oth_on, hop_ms, t_ms - 28, t_ms + 28)
            v_sus = _wavg(voc_sus, hop_ms, t_ms, t_ms + 120)
            b_sus = _wavg(bas_sus, hop_ms, t_ms, t_ms + 120)

            target_lanes = list(pattern[slot])
            # 静音呼吸 / 低能段落避免过度密集
            if not target_lanes:
                if is_chorus and (v_e > 0.28 or d_e > 0.28 or o_e > 0.28):
                    target_lanes = [rng.randrange(0, lc)]
                else:
                    continue
            if is_quiet and slot % 2 == 1 and d_e < 0.24 and v_e < 0.24 and o_e < 0.24:
                continue

            # 副歌强拍与高潮处动态加厚双押 / 3K Handstream 锚点
            if is_chorus and len(target_lanes) == 1 and sub == 0 and rng.random() < bp["double_prob"]:
                opp_cands = [x for x in range(lc) if (x < lc // 2) != (target_lanes[0] < lc // 2)]
                if opp_cands:
                    target_lanes.append(rng.choice(opp_cands))
            if is_chorus and len(target_lanes) == 2 and is_downbeat and rng.random() < bp["triple_prob"]:
                extra_cands = [x for x in range(lc) if x not in target_lanes]
                if extra_cands:
                    target_lanes.append(rng.choice(extra_cands))

            # 副歌低概率加双押 Hold（DF/JK 或 6B 对称）
            if (
                is_downbeat
                and tech != "ln_tech"
                and (v_sus >= 0.56 or b_sus >= 0.58)
                and hold_ratio_ok()
                and (t_ms - last_hold_ms) >= beat_ms * 2.2
                and t_ms + beat_ms * 1.2 <= play_end
            ):
                pair = (1, 2) if lc == 4 else ((1, 4) if bar_idx % 2 == 0 else (2, 3))
                h_end = int(round(t_ms + beat_ms * 1.2 - step_ms * 0.4))
                if all(tl.can_place(p, t_i, h_end, min_gap=lane_min_dt) for p in pair):
                    for p in pair:
                        tl.add(p, t_i, "hold", h_end, min_gap=lane_min_dt)
                    last_hold_ms = t_ms
                    continue

            ntype = "critical" if (is_downbeat and is_chorus and (k_e > 0.28 or v_e > 0.30)) else "tap"
            free = tl.free_lanes(t_i, pad=lane_min_dt)
            if not free:
                continue

            for want_ln in target_lanes:
                ln = want_ln if want_ln in free else None
                if ln is not None and tl.rapid_run_if_added(ln, t_i, 145) > max_rapid_run:
                    ln = None
                if ln is None:
                    alts = [x for x in free if tl.rapid_run_if_added(x, t_i, 145) <= max_rapid_run]
                    if not alts:
                        continue
                    alts.sort(key=lambda x: tl.last_hit_before(x, t_i))
                    ln = alts[0]
                if tl.add(ln, t_i, ntype, min_gap=lane_min_dt):
                    free.remove(ln)

    # 密度保底精修：若实际曲目留白较多导致均速低于该档位硬核下限，按真实 4 轨强度加厚 JS/HS
    dur_s = max(1.0, duration_ms / 1000.0)
    cur_avg = tl.count_notes() / dur_s
    if cur_avg < min_avg:
        need = int(round((min_avg - cur_avg) * dur_s))
        cands: List[Tuple[float, int]] = []
        for s in range(total_slots):
            t_ms = offset_ms + s * step_ms
            if t_ms < play_start or t_ms > play_end:
                continue
            if _wavg(rms, hop_ms, t_ms - 25, t_ms + 35) < rms_floor * 1.12:
                continue
            sec_l = _section_at(sections, t_ms)
            e = (
                _wmax(voc_on, hop_ms, t_ms - 25, t_ms + 25) * 0.35
                + _wmax(drm_on, hop_ms, t_ms - 25, t_ms + 25) * 0.42
                + _wmax(oth_on, hop_ms, t_ms - 25, t_ms + 25) * 0.23
            )
            boost = 0.42 if sec_l == "chorus" else (0.20 if sec_l == "pre-chorus" else 0.0)
            cands.append((e + boost, int(round(t_ms))))
        cands.sort(key=lambda x: x[0], reverse=True)
        added = 0
        max_sim = 3 if (target_lv >= 17 or lc == 6) else 2
        for _, t_i in cands:
            if added >= need:
                break
            cur_sim = lc - len(tl.free_lanes(t_i, pad=40))
            if cur_sim >= max_sim:
                continue
            free = [x for x in tl.free_lanes(t_i, pad=lane_min_dt) if tl.rapid_run_if_added(x, t_i, 145) <= max_rapid_run]
            if not free:
                continue
            free.sort(key=lambda x: tl.last_hit_before(x, t_i))
            if tl.add(free[0], t_i, "tap", min_gap=lane_min_dt):
                added += 1

    # 若峰值仍不足 minPeak，在最高能副歌小节强拍温和补强 Handstream 锚点
    notes = tl.export()
    notes = _break_dead_dna_loops(notes, lc, min_lane_dt=lane_min_dt)
    notes = _cap_rapid_lane_runs(
        notes,
        lc,
        max_run=max_rapid_run,
        min_lane_dt=lane_min_dt,
        dt_limit=145,
        protected_windows=None,
    )
    stats = _compute_pc_stats(notes, duration_ms, bpm)
    if stats["peak1s"] < min_peak:
        # 找到能量最高的副歌小节，温和补强 2K 双押 / 3K Handstream 锚点（严守 rapid_run<=3 且避开 Hold 区间）
        by_t: Dict[int, set] = {}
        spans_by_lane: Dict[int, List[Tuple[int, int]]] = {ln: [] for ln in range(lc)}
        for n in notes:
            if isinstance(n.get("lane"), int):
                t0 = int(n["timeMs"])
                e0 = int(n.get("endMs", t0))
                by_t.setdefault(t0, set()).add(int(n["lane"]))
                spans_by_lane[int(n["lane"])].append((t0, e0))

        # 峰值补强允许受控 16 分 2 连短 Jack（间距 >= 84ms 且严格守住 rapid_run<=3，不破坏手感与测试守卫）
        peak_lane_dt = max(84, int(round(step_ms * 0.88)))

        def can_add_peak_note(cand_ln: int, t_i: int) -> bool:
            if any(s0 - peak_lane_dt < t_i < e0 + peak_lane_dt for s0, e0 in spans_by_lane[cand_ln]):
                return False
            # 校验加入后单轨 dt<=145ms 连续纵连不超过 max_rapid_run
            ts = sorted([s0 for s0, _ in spans_by_lane[cand_ln]] + [t_i])
            pos = ts.index(t_i)
            l_run = 0
            cur = t_i
            for k in range(pos - 1, -1, -1):
                if cur - ts[k] <= 145:
                    l_run += 1
                    cur = ts[k]
                else:
                    break
            r_run = 0
            cur = t_i
            for k in range(pos + 1, len(ts)):
                if ts[k] - cur <= 145:
                    r_run += 1
                    cur = ts[k]
                else:
                    break
            return (l_run + 1 + r_run) <= max_rapid_run

        chorus_bars: List[Tuple[float, float]] = []
        for b in range(total_bars):
            bs = offset_ms + b * bar_ms
            if bs < play_start or bs + bar_ms > play_end:
                continue
            if _section_at(sections, bs + bar_ms * 0.5) != "chorus":
                continue
            chorus_bars.append((_wavg(rms, hop_ms, bs, bs + bar_ms), bs))
        chorus_bars.sort(key=lambda x: x[0], reverse=True)
        if not chorus_bars:
            chorus_bars = [(1.0, play_start)]

        nid = len(notes) + 1
        # 在能量最高的副歌小节中，先补齐 2K 双押，再按需补 3K 强拍锚点，达标即停
        for _, best_bar_start in chorus_bars[:3]:
            for max_sim_cap, slot_order in (
                (2, [0, 4, 8, 12, 2, 6, 10, 14, 1, 3, 5, 7, 9, 11, 13, 15]),
                (3, [0, 4, 8, 12, 2, 6, 10, 14, 1, 5, 9, 13]),
            ):
                for s in slot_order:
                    t_i = int(round(best_bar_start + s * step_ms))
                    if t_i < play_start or t_i > play_end:
                        continue
                    used = by_t.setdefault(t_i, set())
                    if len(used) >= max_sim_cap:
                        continue
                    # 优先选择异手空闲轨以保持舒适交互手感
                    cands = [c for c in range(lc) if c not in used and can_add_peak_note(c, t_i)]
                    if not cands:
                        continue
                    if used:
                        first_u = next(iter(used))
                        opp = [c for c in cands if (c < lc // 2) != (first_u < lc // 2)]
                        if opp:
                            cands = opp
                    chosen_c = cands[0]
                    notes.append({"id": f"n{nid}", "timeMs": t_i, "lane": chosen_c, "type": "tap"})
                    nid += 1
                    used.add(chosen_c)
                    spans_by_lane[chosen_c].append((t_i, t_i))
                    if _compute_pc_stats(notes, duration_ms, bpm)["peak1s"] >= min_peak:
                        break
                if _compute_pc_stats(notes, duration_ms, bpm)["peak1s"] >= min_peak:
                    break
            if _compute_pc_stats(notes, duration_ms, bpm)["peak1s"] >= min_peak:
                break

        notes = _break_dead_dna_loops(notes, lc, min_lane_dt=peak_lane_dt)
        notes = _cap_rapid_lane_runs(notes, lc, max_run=max_rapid_run, min_lane_dt=peak_lane_dt, dt_limit=145)

    # 主轨与峰值补强完成后，统一调用克制侧键算法（杜绝高频切指与同侧手硬撞）
    notes = place_restrained_pc_sides(
        notes,
        mode=mode,
        diff="SC",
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
    stats = _compute_pc_stats(notes, duration_ms, bpm)

    level, constant = _calibrate_pc_level("SC", mode, bpm, stats, forced_level=target_lv)
    sides = sum(1 for n in notes if n.get("type") in ("side", "side_hold"))
    comment = (
        f"{bp['comment']} "
        f"[手写编排 · {bpm:.1f} BPM · 均 {stats['avgNps']:.2f} / 1s峰值 {stats['peak1s']} NPS · "
        f"双押 {stats['chord2']} / 三押+ {stats['chord3p']} / 侧轨 {sides}]"
    )
    stats["sides"] = sides
    stats["handcraftedSc"] = True
    return notes, level, constant, comment, stats


# ---------------------------------------------------------------------------
# DJMAX RESPECT V / SC 同款中途变速（SOFLAN scrollChanges）
# 精选 3 首强戏剧张力快歌 Boss（PC 4B/6B 与手机 M8 同步启用）
# ---------------------------------------------------------------------------
SOFLAN_SC_PROFILES: Dict[int, List[dict]] = {
    83: [  # アイドル (166 BPM)
        {"section": "bridge", "occurrence": 0, "speedMult": 0.72, "label": "SLOW"},
        {"section": "pre-chorus", "occurrence": "after", "speedMult": 1.0, "label": "NORM"},
        {"section": "chorus", "occurrence": "last", "speedMult": 1.22, "label": "ACCEL"},
        {"section": "outro", "occurrence": 0, "speedMult": 1.0, "label": "NORM"},
    ],
    401: [  # 万神纪 (166 BPM)
        {"section": "bridge", "occurrence": 0, "speedMult": 0.75, "label": "SLOW"},
        {"section": "pre-chorus", "occurrence": "last", "speedMult": 1.2, "label": "ACCEL"},
        {"section": "outro", "occurrence": 0, "speedMult": 1.0, "label": "NORM"},
    ],
    278: [  # Mystic Light Quest (160.2 BPM)
        {"section": "bridge", "occurrence": 0, "speedMult": 0.68, "label": "SLOW"},
        {"section": "chorus", "occurrence": "last", "speedMult": 1.25, "label": "ACCEL"},
        {"section": "pre-chorus", "occurrence": "last", "speedMult": 1.0, "label": "NORM"},
    ],
}


def _snap_to_bar_ms(t_ms: float, bpm: float, offset_ms: float, duration_ms: int) -> int:
    bar_ms = 60000.0 / bpm * 4.0
    k = max(0, int(round((t_ms - offset_ms) / bar_ms)))
    snapped = offset_ms + k * bar_ms
    return max(0, min(duration_ms - 500, int(round(snapped))))


def build_soflan_scroll_changes(
    song_id: int,
    sections: List[dict],
    bpm: float,
    offset_ms: float,
    duration_ms: int,
) -> List[dict]:
    """根据乐段起始处最近小节首拍生成单调递增的 SOFLAN 变速节点（相邻间隔 >= 4s）。"""
    profile = SOFLAN_SC_PROFILES.get(int(song_id))
    if not profile or not sections:
        return []

    by_label: Dict[str, List[dict]] = {}
    for s in sections:
        lbl = str(s.get("label") or "")
        by_label.setdefault(lbl, []).append(s)

    raw_events: List[dict] = []
    last_raw_ms = 0.0
    for step in profile:
        lbl = str(step["section"])
        occ = step["occurrence"]
        mult = round(max(0.4, min(2.5, float(step["speedMult"]))), 2)
        tag = str(step.get("label") or "")
        candidates = by_label.get(lbl) or []
        if not candidates:
            continue

        chosen = None
        if occ == "after":
            for c in candidates:
                if float(c["startMs"]) > last_raw_ms + 3000.0:
                    chosen = c
                    break
        elif occ == "last":
            chosen = candidates[-1]
        elif isinstance(occ, int) and 0 <= occ < len(candidates):
            chosen = candidates[occ]
        if chosen is None:
            continue

        t_snapped = _snap_to_bar_ms(float(chosen["startMs"]), bpm, offset_ms, duration_ms)
        if t_snapped <= 2000 or t_snapped >= duration_ms - 2000:
            continue
        raw_events.append({"timeMs": t_snapped, "speedMult": mult, "label": tag})
        last_raw_ms = float(chosen["startMs"])

    raw_events.sort(key=lambda x: x["timeMs"])
    out: List[dict] = []
    cur_mult = 1.0
    for ev in raw_events:
        if out and ev["timeMs"] - out[-1]["timeMs"] < 4000:
            # 间隔过短时保留较后的事件以防闪烁（若倍率变化有效）
            if abs(ev["speedMult"] - cur_mult) < 0.01:
                continue
            out[-1] = ev
            cur_mult = ev["speedMult"]
            continue
        if abs(ev["speedMult"] - cur_mult) < 0.01:
            continue
        out.append(ev)
        cur_mult = ev["speedMult"]

    # 确保尾声至少有一次回归常速或明确加速变化（不留下无效单节点无变化）
    if len(out) == 1 and abs(out[0]["speedMult"] - 1.0) < 0.01:
        return []
    return out

