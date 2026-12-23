#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
离线制作 DJ.xsl 键型练习器「小松绿原声完整采样包 (v2)」
原则：
- 保留头尾完整自然发音，绝不截断字头字尾
- 保持 1.0x 原汁原味音色，不做失真重采样拉慢/变尖
- 仅做 85Hz 轻微高通去底噪 + 首尾纯静音裁剪 + 峰值响度归一化 (-1.5 dBFS)
"""

from __future__ import annotations

import subprocess
import tempfile
import urllib.request
from pathlib import Path

import numpy as np
from scipy.io import wavfile

REPO_ROOT = Path(__file__).resolve().parent.parent
FFMPEG = REPO_ROOT / "tools" / "ffmpeg" / "ffmpeg.exe"
OUT_DIR = REPO_ROOT / "djxsl" / "assets" / "trainer-voices"
SR = 44100

CLIPS = [
    ("xsl-jiang",  "btn_1788072113261_lq5j", "酱~(默认)"),
    ("xsl-la",     "btn_1788009254398_iggt", "嗯~~~(完整)"),
    ("xsl-nya",    "btn_1788712327258_rduj", "nya(完整)"),
    ("xsl-da",     "btn_1789265247064_xp7n", "哒哒哒(完整)"),
    ("xsl-wa",     "btn_1788357212465_jqpt", "哇~~(完整)"),
    ("xsl-side-l", "btn_1788008269416_bps7", "对！(左轨)"),
    ("xsl-side-r", "btn_1789492345733_e8uu", "恰咯！(右轨)"),
]


def download_audio(btn_id: str, dest: Path) -> None:
    url = f"https://viridis.love/api/audio/{btn_id}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 djxsl-voice-builder"})
    with urllib.request.urlopen(req, timeout=25) as resp:
        dest.write_bytes(resp.read())


def decode_to_wav(src: Path, dst: Path) -> np.ndarray:
    cmd = [
        str(FFMPEG), "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(src),
        "-af", "highpass=f=85",
        "-ac", "1", "-ar", str(SR),
        "-f", "wav", str(dst),
    ]
    subprocess.run(cmd, check=True)
    sr, data = wavfile.read(str(dst))
    assert sr == SR
    if data.dtype == np.int16:
        return data.astype(np.float32) / 32768.0
    if data.dtype == np.int32:
        return data.astype(np.float32) / 2147483648.0
    return data.astype(np.float32)


def trim_silence_only(x: np.ndarray) -> np.ndarray:
    """仅裁去首尾纯静音，完整保留头尾发音与自然余韵。"""
    if x.size == 0:
        return x
    hop = max(1, int(SR * 0.004))
    env = np.array([np.sqrt(np.mean(x[i:i + hop] ** 2)) for i in range(0, len(x) - hop, hop)], dtype=np.float32)
    env_max = float(np.max(env)) + 1e-9
    active = np.where(env >= env_max * 0.04)[0]
    if active.size == 0:
        seg = x.copy()
    else:
        s0 = max(0, int(active[0] * hop) - int(SR * 0.008))   # 头部留 8ms 自然起音
        s1 = min(len(x), int((active[-1] + 1) * hop) + int(SR * 0.025))  # 尾部留 25ms 自然余韵
        seg = x[s0:s1].copy()
    # 极短平滑防爆音（4ms 淡入，18ms 淡出）
    fi = min(len(seg) // 6, int(SR * 0.004))
    fo = min(len(seg) // 4, int(SR * 0.018))
    if fi > 1:
        seg[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    if fo > 1:
        seg[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)
    return seg


def normalize_and_encode(x: np.ndarray, mp3_path: Path, tmp_wav: Path) -> None:
    peak = float(np.max(np.abs(x))) + 1e-9
    target_peak = 10.0 ** (-1.5 / 20.0)
    y = np.clip(x * (target_peak / peak), -0.99, 0.99)
    wavfile.write(str(tmp_wav), SR, (y * 32767.0).astype(np.int16))
    cmd = [
        str(FFMPEG), "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(tmp_wav),
        "-ac", "1", "-ar", str(SR),
        "-c:a", "libmp3lame", "-b:a", "96k",
        "-write_xing", "0",
        str(mp3_path),
    ]
    subprocess.run(cmd, check=True)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    total_bytes = 0
    with tempfile.TemporaryDirectory(prefix="xsl_voices_v2_") as td:
        tmp = Path(td)
        for out_name, btn_id, label in CLIPS:
            raw_file = tmp / f"{out_name}.raw"
            wav_in = tmp / f"{out_name}.in.wav"
            wav_out = tmp / f"{out_name}.out.wav"
            mp3_out = OUT_DIR / f"{out_name}.mp3"

            download_audio(btn_id, raw_file)
            arr = decode_to_wav(raw_file, wav_in)
            seg = trim_silence_only(arr)
            normalize_and_encode(seg, mp3_out, wav_out)
            sz = mp3_out.stat().st_size
            total_bytes += sz
            dur_ms = int(round(len(seg) / SR * 1000))
            orig_ms = int(round(len(arr) / SR * 1000))
            print(f"[OK] {out_name:11s} ({label:12s}) orig={orig_ms:4d}ms trimmed={dur_ms:4d}ms size={sz/1024:5.1f}KB")
    print(f"TOTAL_SIZE: {total_bytes/1024:.1f} KB across {len(CLIPS)} files -> {OUT_DIR}")


if __name__ == "__main__":
    main()
