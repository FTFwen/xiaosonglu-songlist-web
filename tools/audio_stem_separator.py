#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
DJ.xsl 第一步：4 轨音频剥离与紧凑特征缓存引擎

统一输出 `djxsl/cache/stems-features/song-<id>.npz`（11.6ms 级帧分辨率，每首 ~120-200KB），
供 PC（4B/6B）与手游（M8）分端谱面引擎直接消费。

支持双后端：
1. `htdemucs`：直接加载本机 UVR5 已有权重 `955717e8-8726e21a.th`（PyTorch CUDA，FP16），
   真实神经网络端到端分离 `vocals / drums / bass / other` 4 轨；
2. `stereo-ms-hpss`：无需 GPU/PyTorch，用 ffmpeg 解码立体声 WAV（-ac 2），
   Mid-Side 中置相干掩膜 + `data/lyrics/tracks` 歌词人声窗口门控抽人声，
   双阶 HPSS（scipy.ndimage.median_filter）拆分 drums(kick/snare/hihat)、bass(40-220Hz)、
   other(220Hz-6kHz) 并追踪音高曲线与延音包络。多进程并行，全库 355 首仅数十秒。
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import math
import os
import subprocess
import sys
import tempfile
import time
import wave
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from scipy.ndimage import median_filter, uniform_filter1d

REPO_ROOT = Path(__file__).resolve().parent.parent
LOCAL_FFMPEG = REPO_ROOT / "tools" / "ffmpeg" / "ffmpeg.exe"
DEFAULT_FFMPEG = Path(r"E:\tool\UVR5\Ultimate Vocal Remover\ffmpeg.exe")
UVR5_HTDEMUCS_PATH = Path(
    r"E:\tool\UVR5\Ultimate Vocal Remover\models\Demucs_Models\v3_v4_repo\955717e8-8726e21a.th"
)
CACHE_DIR = REPO_ROOT / "djxsl" / "cache" / "stems-features"

# 现有与扩容 SC 曲目 ID（优先走 htdemucs 真 4 轨分离）
DEFAULT_SC_SONG_IDS = (
    1, 3, 6, 17, 63, 67, 76, 216, 228, 258, 437, 458, 460,
)

# 兼容特征接口
TARGET_SR = 22050
TARGET_HOP = 256  # ~11.61ms
TARGET_N_FFT = 1024


def find_ffmpeg(explicit: Optional[str] = None) -> Path:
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


def _normalize_1d(arr: np.ndarray, p_high: float = 99.7) -> np.ndarray:
    arr = np.asarray(arr, dtype=np.float32)
    if arr.size == 0:
        return arr
    peak = float(np.percentile(arr, p_high)) if arr.size > 32 else float(np.max(arr))
    if peak <= 1e-8:
        peak = float(np.max(arr))
    if peak <= 1e-8:
        return np.zeros_like(arr, dtype=np.float32)
    return np.clip(arr / peak, 0.0, 1.0).astype(np.float32)


def _positive_flux_mat(mag: np.ndarray, log_compress: float = 5.0) -> np.ndarray:
    comp = np.log1p(np.maximum(mag, 0.0) * log_compress)
    diff = np.diff(comp, axis=1, prepend=comp[:, :1])
    np.maximum(diff, 0.0, out=diff)
    return _normalize_1d(np.mean(diff, axis=0))


def _adaptive_novelty(raw: np.ndarray, hop_ms: float, window_sec: float = 0.32, subtract_ratio: float = 0.88) -> np.ndarray:
    win = max(5, int(round((window_sec * 1000.0) / max(1.0, hop_ms))))
    if win % 2 == 0:
        win += 1
    local_mean = uniform_filter1d(raw.astype(np.float32), size=win, mode="nearest")
    out = np.maximum(0.0, raw - local_mean * subtract_ratio)
    return _normalize_1d(out)


def _track_pitch_contour(mag: np.ndarray, freqs: np.ndarray, f_lo: float, f_hi: float) -> np.ndarray:
    """在指定频带内追踪能量加权的对数频率主音高轮廓（归一化 0..1）。"""
    mask = (freqs >= f_lo) & (freqs <= f_hi)
    if not np.any(mask):
        return np.zeros(mag.shape[1], dtype=np.float32)
    sub = mag[mask, :]
    sub_f = freqs[mask]
    log_f = np.log2(np.maximum(sub_f, 1.0))

    # 取峰值附近加权质心避免杂音抖动
    peak_idx = np.argmax(sub, axis=0)
    n_t = sub.shape[1]
    n_b = sub.shape[0]
    raw_pitch = np.zeros(n_t, dtype=np.float32)
    for delta in (-1, 0, 1):
        idx = np.clip(peak_idx + delta, 0, n_b - 1)
        w = sub[idx, np.arange(n_t)]
        raw_pitch += log_f[idx] * w
    w_sum = np.zeros(n_t, dtype=np.float32)
    for delta in (-1, 0, 1):
        idx = np.clip(peak_idx + delta, 0, n_b - 1)
        w_sum += sub[idx, np.arange(n_t)]
    energy = np.sum(sub, axis=0)
    valid = (w_sum > 1e-6) & (energy > np.percentile(energy, 25) * 0.6)
    fallback = float(np.median(log_f))
    out = np.where(valid, raw_pitch / np.maximum(w_sum, 1e-6), fallback).astype(np.float32)
    if np.any(valid):
        vals = out[valid]
        lo = float(np.percentile(vals, 8))
        hi = max(lo + 0.5, float(np.percentile(vals, 92)))
        out = np.clip((out - lo) / (hi - lo), 0.0, 1.0)
        out = median_filter(out, size=7, mode="nearest")
    else:
        out = np.full(n_t, 0.5, dtype=np.float32)
    return out.astype(np.float32)


def _compute_sustain(env: np.ndarray, hop_ms: float) -> np.ndarray:
    """估算每帧之后 180-680ms 窗口的延音维持强度（用于长音 Hold 精准放置）。"""
    n = env.size
    if n == 0:
        return env
    i_start = max(1, int(round(180.0 / hop_ms)))
    i_end = max(i_start + 2, int(round(680.0 / hop_ms)))
    csum = np.concatenate(([0.0], np.cumsum(env, dtype=np.float64)))
    idx = np.arange(n)
    a = np.minimum(n, idx + i_start)
    b = np.minimum(n, idx + i_end)
    cnt = np.maximum(1, b - a)
    future_mean = (csum[b] - csum[a]) / cnt
    sustain = np.clip(future_mean / np.maximum(env * 0.85, 0.12), 0.0, 1.5)
    # 能量本身过低时不算延音
    sustain *= np.clip((env - 0.08) / 0.18, 0.0, 1.0)
    return np.clip(sustain, 0.0, 1.0).astype(np.float32)


def load_lyric_phrases(root: Path, song_id: int) -> List[dict]:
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
        phrases.append({"startMs": int(round(st_ms)), "endMs": int(round(en_ms))})
    phrases.sort(key=lambda x: x["startMs"])
    return phrases


def _build_vocal_gate(n_frames: int, hop_ms: float, phrases: List[dict]) -> np.ndarray:
    if not phrases:
        return np.ones(n_frames, dtype=np.float32)
    gate = np.full(n_frames, 0.32, dtype=np.float32)
    pad_ms = 180.0
    for ph in phrases:
        i0 = max(0, int((ph["startMs"] - pad_ms) / hop_ms))
        i1 = min(n_frames, int(math.ceil((ph["endMs"] + pad_ms) / hop_ms)))
        if i1 > i0:
            gate[i0:i1] = 1.0
    return uniform_filter1d(gate, size=9, mode="nearest").astype(np.float32)


def _stft_mag(samples: np.ndarray, n_fft: int = TARGET_N_FFT, hop: int = TARGET_HOP) -> np.ndarray:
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
    return np.fft.rfft(frames * window, axis=1).T.astype(np.complex64)


def _log_compress_bands(mag: np.ndarray, freqs: np.ndarray, n_bands: int = 64) -> Tuple[np.ndarray, np.ndarray]:
    n_bins = mag.shape[0]
    edges = np.unique(np.round(np.geomspace(1, n_bins - 1, n_bands + 1)).astype(np.int32))
    bands = []
    centers = []
    for i in range(len(edges) - 1):
        b0, b1 = int(edges[i]), max(int(edges[i]) + 1, int(edges[i + 1]))
        bands.append(np.mean(mag[b0:b1, :], axis=0))
        centers.append(float(np.mean(freqs[b0:b1])))
    return np.vstack(bands).astype(np.float32), np.asarray(centers, dtype=np.float32)


def _band_flux(mag: np.ndarray, freqs: np.ndarray, f_lo: float, f_hi: float) -> np.ndarray:
    mask = (freqs >= f_lo) & (freqs <= f_hi)
    if not np.any(mask):
        return np.zeros(mag.shape[1], dtype=np.float32)
    return _positive_flux_mat(mag[mask, :])


def _band_rms(mag: np.ndarray, freqs: np.ndarray, f_lo: float, f_hi: float) -> np.ndarray:
    mask = (freqs >= f_lo) & (freqs <= f_hi)
    if not np.any(mask):
        return np.zeros(mag.shape[1], dtype=np.float32)
    return _normalize_1d(np.sqrt(np.mean(mag[mask, :] ** 2, axis=0)))


def decode_to_stereo_wav(ffmpeg: Path, audio_file: Path, wav_path: Path, sample_rate: int = TARGET_SR) -> None:
    cmd = [
        str(ffmpeg),
        "-y", "-hide_banner", "-loglevel", "error",
        "-i", str(audio_file),
        "-vn", "-ac", "2", "-ar", str(sample_rate), "-sample_fmt", "s16",
        str(wav_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0 or not wav_path.is_file():
        raise RuntimeError(f"ffmpeg 解码立体声失败: {proc.stderr}")


def extract_features_stereo_ms_hpss(
    audio_file: Path,
    ffmpeg: Path,
    phrases: List[dict],
    sr: int = TARGET_SR,
    n_fft: int = TARGET_N_FFT,
    hop: int = TARGET_HOP,
) -> Dict[str, np.ndarray]:
    """方案 B：立体声 Mid-Side 中置人声掩膜 + 歌词门控 + 双阶 HPSS 4 轨特征抽取。"""
    with tempfile.TemporaryDirectory(prefix="djxsl_stem_") as tmp_dir:
        wav_path = Path(tmp_dir) / "stereo.wav"
        decode_to_stereo_wav(ffmpeg, audio_file, wav_path, sample_rate=sr)
        with wave.open(str(wav_path), "rb") as wf:
            actual_sr = wf.getframerate()
            n_ch = wf.getnchannels()
            n_frames_wav = wf.getnframes()
            raw = wf.readframes(n_frames_wav)

    duration_ms = int(round(n_frames_wav * 1000.0 / actual_sr))
    pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    if n_ch == 2:
        left = pcm[0::2]
        right = pcm[1::2]
    else:
        left = pcm
        right = pcm

    spec_l = _stft_mag(left, n_fft=n_fft, hop=hop)
    spec_r = _stft_mag(right, n_fft=n_fft, hop=hop)
    spec_m = 0.5 * (spec_l + spec_r)
    spec_s = 0.5 * (spec_l - spec_r)

    mag_m = np.abs(spec_m)
    mag_s = np.abs(spec_s)
    mag_total = np.sqrt(0.5 * (np.abs(spec_l) ** 2 + np.abs(spec_r) ** 2)).astype(np.float32)

    n_bins, n_t = mag_m.shape
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / actual_sr).astype(np.float32)
    hop_ms = float(hop * 1000.0 / actual_sr)

    # 压缩到 64 对数频带用于高速 C 级 HPSS
    band_total, b_freqs = _log_compress_bands(mag_total, freqs, n_bands=64)
    band_m, _ = _log_compress_bands(mag_m, freqs, n_bands=64)
    band_s, _ = _log_compress_bands(mag_s, freqs, n_bands=64)

    # 第一阶 HPSS：全混音谐波/打击乐分离
    harm_med = median_filter(band_total, size=(1, 17), mode="nearest")
    perc_med = median_filter(band_total, size=(9, 1), mode="nearest")
    h2 = harm_med * harm_med
    p2 = perc_med * perc_med
    denom = h2 + p2 + 1e-12
    harm_band = band_total * (h2 / denom)
    perc_band = band_total * (p2 / denom)

    # Mid-Side 中置人声相干掩膜（抑制两侧伴奏吉他/Synth）
    m2 = band_m * band_m
    s2 = band_s * band_s
    center_mask = np.clip((m2 - 0.78 * s2) / (m2 + s2 + 1e-10), 0.0, 1.0)
    # 平滑频带权重：主攻 180Hz ~ 4800Hz 人声基频与泛音
    voc_bw = np.zeros_like(b_freqs)
    for i, f in enumerate(b_freqs):
        if 180.0 <= f <= 4800.0:
            voc_bw[i] = 1.0
        elif 110.0 <= f < 180.0:
            voc_bw[i] = (f - 110.0) / 70.0
        elif 4800.0 < f <= 6800.0:
            voc_bw[i] = (6800.0 - f) / 2000.0
    voc_bw = voc_bw[:, None]

    lyric_gate = _build_vocal_gate(n_t, hop_ms, phrases)[None, :]
    # 在谐波成分基础上叠加中置掩膜与歌词门控
    voc_mag = harm_band * center_mask * voc_bw * (0.45 + 0.55 * lyric_gate)
    # 再从谐波中减去人声掩膜得到 other(旋律乐器) + bass
    non_voc_harm = np.maximum(0.0, harm_band - voc_mag * 0.85)

    # 4 轨频带拆解
    vocals_rms = _normalize_1d(np.sqrt(np.mean(voc_mag ** 2, axis=0)))
    vocals_onset = _adaptive_novelty(_positive_flux_mat(voc_mag), hop_ms, window_sec=0.28, subtract_ratio=0.82)
    vocals_pitch = _track_pitch_contour(voc_mag, b_freqs, 180.0, 2200.0)
    vocals_sustain = _compute_sustain(vocals_rms, hop_ms)
    vocals_active = np.clip((vocals_rms - 0.10) / 0.25, 0.0, 1.0) * np.clip(lyric_gate[0], 0.25, 1.0)

    # 鼓组（perc_band 按频段拆分 Kick / Snare / HiHat）
    kick_onset = _adaptive_novelty(_band_flux(perc_band, b_freqs, 38.0, 145.0), hop_ms, 0.28, 0.82)
    snare_onset = _adaptive_novelty(_band_flux(perc_band, b_freqs, 175.0, 2600.0), hop_ms, 0.28, 0.84)
    hihat_onset = _adaptive_novelty(_band_flux(perc_band, b_freqs, 4800.0, 11000.0), hop_ms, 0.24, 0.86)
    drums_rms = _normalize_1d(np.sqrt(np.mean(perc_band ** 2, axis=0)))
    drums_onset = _normalize_1d(0.46 * kick_onset + 0.36 * snare_onset + 0.18 * hihat_onset)

    # 贝斯（谐波低频 40-220Hz）
    bass_rms = _band_rms(harm_band, b_freqs, 38.0, 230.0)
    bass_onset = _adaptive_novelty(_band_flux(harm_band, b_freqs, 38.0, 230.0), hop_ms, 0.32, 0.84)
    bass_sustain = _compute_sustain(bass_rms, hop_ms)

    # 旋律乐器 Other（非人声谐波 220Hz-6kHz）
    other_mask = (b_freqs >= 220.0) & (b_freqs <= 6200.0)
    other_sub = non_voc_harm[other_mask, :]
    other_freqs = b_freqs[other_mask]
    other_rms = _normalize_1d(np.sqrt(np.mean(other_sub ** 2, axis=0)))
    other_onset = _adaptive_novelty(_positive_flux_mat(other_sub), hop_ms, 0.30, 0.84)
    other_pitch = _track_pitch_contour(other_sub, other_freqs, 220.0, 4200.0)
    other_sustain = _compute_sustain(other_rms, hop_ms)

    # 综合与兼容字段
    global_rms = _normalize_1d(np.sqrt(np.mean(band_total ** 2, axis=0)))
    harm_flux = _positive_flux_mat(harm_band)
    perc_flux = _adaptive_novelty(
        0.46 * _band_flux(perc_band, b_freqs, 38.0, 145.0)
        + 0.34 * _band_flux(perc_band, b_freqs, 175.0, 2600.0)
        + 0.20 * _band_flux(perc_band, b_freqs, 4800.0, 11000.0),
        hop_ms,
    )
    novelty = _normalize_1d(0.45 * drums_onset + 0.35 * vocals_onset + 0.20 * other_onset)

    # 主音高曲线：人声活跃处用 vocals_pitch，否则平滑过渡至 other_pitch
    v_w = np.clip(vocals_active, 0.0, 1.0)
    pitch = (v_w * vocals_pitch + (1.0 - v_w) * other_pitch).astype(np.float32)

    h_sum = np.sum(harm_band, axis=0) + 1e-8
    centroid = np.sum(harm_band * (b_freqs[:, None] / float(actual_sr * 0.5)), axis=0) / h_sum
    c_lo = float(np.percentile(centroid, 10))
    c_hi = max(c_lo + 1e-4, float(np.percentile(centroid, 90)))
    bright = np.clip((centroid - c_lo) / (c_hi - c_lo), 0.0, 1.0).astype(np.float32)

    return {
        "sr": np.int32(actual_sr),
        "hop": np.int32(hop),
        "hop_ms": np.float32(hop_ms),
        "duration_ms": np.int32(duration_ms),
        "backend": np.array("stereo-ms-hpss"),
        "rms": global_rms,
        "low": _band_rms(band_total, b_freqs, 35.0, 240.0),
        "mid": _band_rms(band_total, b_freqs, 240.0, 2500.0),
        "high": _band_rms(band_total, b_freqs, 2500.0, 11000.0),
        "harm": _normalize_1d(np.sqrt(np.mean(harm_band ** 2, axis=0))),
        "perc": drums_rms,
        "harm_flux": harm_flux,
        "perc_flux": perc_flux,
        "novelty": novelty,
        "pitch": pitch,
        "bright": bright,
        "vocals_rms": vocals_rms,
        "vocals_onset": vocals_onset,
        "vocals_pitch": vocals_pitch,
        "vocals_sustain": vocals_sustain,
        "vocals_active": vocals_active.astype(np.float32),
        "drums_rms": drums_rms,
        "drums_onset": drums_onset,
        "kick_onset": kick_onset,
        "snare_onset": snare_onset,
        "hihat_onset": hihat_onset,
        "bass_rms": bass_rms,
        "bass_onset": bass_onset,
        "bass_sustain": bass_sustain,
        "other_rms": other_rms,
        "other_onset": other_onset,
        "other_pitch": other_pitch,
        "other_sustain": other_sustain,
    }


def _extract_from_stem_arrays(
    stems: Dict[str, np.ndarray],
    sr: int,
    duration_ms: int,
    phrases: List[dict],
    backend_name: str,
    n_fft: int = TARGET_N_FFT,
    hop: int = TARGET_HOP,
) -> Dict[str, np.ndarray]:
    """从真实 4 轨时域波形（drums / bass / other / vocals，mono float32）抽取统一特征。"""
    mix = stems["drums"] + stems["bass"] + stems["other"] + stems["vocals"]
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr).astype(np.float32)
    hop_ms = float(hop * 1000.0 / sr)

    def mag_of(sig: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        m = np.abs(_stft_mag(sig.astype(np.float32), n_fft=n_fft, hop=hop))
        bm, bf = _log_compress_bands(m, freqs, n_bands=64)
        return bm, bf

    b_mix, bf = mag_of(mix)
    b_voc, _ = mag_of(stems["vocals"])
    b_drm, _ = mag_of(stems["drums"])
    b_bas, _ = mag_of(stems["bass"])
    b_oth, _ = mag_of(stems["other"])

    n_t = b_mix.shape[1]
    lyric_gate = _build_vocal_gate(n_t, hop_ms, phrases)

    vocals_rms = _normalize_1d(np.sqrt(np.mean(b_voc ** 2, axis=0)))
    vocals_onset = _adaptive_novelty(_positive_flux_mat(b_voc), hop_ms, 0.26, 0.80)
    vocals_pitch = _track_pitch_contour(b_voc, bf, 140.0, 2400.0)
    vocals_sustain = _compute_sustain(vocals_rms, hop_ms)
    vocals_active = np.clip((vocals_rms - 0.08) / 0.22, 0.0, 1.0) * (0.55 + 0.45 * lyric_gate)

    kick_onset = _adaptive_novelty(_band_flux(b_drm, bf, 35.0, 150.0), hop_ms, 0.26, 0.80)
    snare_onset = _adaptive_novelty(_band_flux(b_drm, bf, 170.0, 2800.0), hop_ms, 0.26, 0.82)
    hihat_onset = _adaptive_novelty(_band_flux(b_drm, bf, 4500.0, 11000.0), hop_ms, 0.22, 0.84)
    drums_rms = _normalize_1d(np.sqrt(np.mean(b_drm ** 2, axis=0)))
    drums_onset = _normalize_1d(0.46 * kick_onset + 0.36 * snare_onset + 0.18 * hihat_onset)

    bass_rms = _normalize_1d(np.sqrt(np.mean(b_bas ** 2, axis=0)))
    bass_onset = _adaptive_novelty(_positive_flux_mat(b_bas), hop_ms, 0.30, 0.82)
    bass_sustain = _compute_sustain(bass_rms, hop_ms)

    other_rms = _normalize_1d(np.sqrt(np.mean(b_oth ** 2, axis=0)))
    other_onset = _adaptive_novelty(_positive_flux_mat(b_oth), hop_ms, 0.28, 0.82)
    other_pitch = _track_pitch_contour(b_oth, bf, 180.0, 4500.0)
    other_sustain = _compute_sustain(other_rms, hop_ms)

    global_rms = _normalize_1d(np.sqrt(np.mean(b_mix ** 2, axis=0)))
    harm_band = b_voc + b_bas + b_oth
    novelty = _normalize_1d(0.45 * drums_onset + 0.35 * vocals_onset + 0.20 * other_onset)

    v_w = np.clip(vocals_active, 0.0, 1.0)
    pitch = (v_w * vocals_pitch + (1.0 - v_w) * other_pitch).astype(np.float32)

    h_sum = np.sum(harm_band, axis=0) + 1e-8
    centroid = np.sum(harm_band * (bf[:, None] / float(sr * 0.5)), axis=0) / h_sum
    c_lo = float(np.percentile(centroid, 10))
    c_hi = max(c_lo + 1e-4, float(np.percentile(centroid, 90)))
    bright = np.clip((centroid - c_lo) / (c_hi - c_lo), 0.0, 1.0).astype(np.float32)

    return {
        "sr": np.int32(sr),
        "hop": np.int32(hop),
        "hop_ms": np.float32(hop_ms),
        "duration_ms": np.int32(duration_ms),
        "backend": np.array(backend_name),
        "rms": global_rms,
        "low": _band_rms(b_mix, bf, 35.0, 240.0),
        "mid": _band_rms(b_mix, bf, 240.0, 2500.0),
        "high": _band_rms(b_mix, bf, 2500.0, 11000.0),
        "harm": _normalize_1d(np.sqrt(np.mean(harm_band ** 2, axis=0))),
        "perc": drums_rms,
        "harm_flux": _positive_flux_mat(harm_band),
        "perc_flux": drums_onset,
        "novelty": novelty,
        "pitch": pitch,
        "bright": bright,
        "vocals_rms": vocals_rms,
        "vocals_onset": vocals_onset,
        "vocals_pitch": vocals_pitch,
        "vocals_sustain": vocals_sustain,
        "vocals_active": vocals_active.astype(np.float32),
        "drums_rms": drums_rms,
        "drums_onset": drums_onset,
        "kick_onset": kick_onset,
        "snare_onset": snare_onset,
        "hihat_onset": hihat_onset,
        "bass_rms": bass_rms,
        "bass_onset": bass_onset,
        "bass_sustain": bass_sustain,
        "other_rms": other_rms,
        "other_onset": other_onset,
        "other_pitch": other_pitch,
        "other_sustain": other_sustain,
    }


def load_htdemucs_model(model_path: Path = UVR5_HTDEMUCS_PATH):
    """直接加载 UVR5 本地 htdemucs 权重（零下载）。"""
    import torch
    from demucs.states import load_model

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = load_model(str(model_path))
    model.eval()
    model.to(device)
    return model, device


def extract_features_htdemucs(
    audio_file: Path,
    ffmpeg: Path,
    phrases: List[dict],
    model,
    device: str,
) -> Dict[str, np.ndarray]:
    """方案 A1：用 PyTorch + UVR5 本地 htdemucs 权重做真实 4 轨深度神经网络分离。"""
    import torch
    from demucs.apply import apply_model

    model_sr = int(getattr(model, "samplerate", 44100))
    with tempfile.TemporaryDirectory(prefix="djxsl_htd_") as tmp_dir:
        wav_path = Path(tmp_dir) / "audio44k.wav"
        decode_to_stereo_wav(ffmpeg, audio_file, wav_path, sample_rate=model_sr)
        with wave.open(str(wav_path), "rb") as wf:
            n_frames_wav = wf.getnframes()
            raw = wf.readframes(n_frames_wav)

    duration_ms = int(round(n_frames_wav * 1000.0 / model_sr))
    pcm = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768.0
    stereo = np.stack([pcm[0::2], pcm[1::2]], axis=0)  # (2, N)

    ref = stereo.mean(axis=0)
    mean_v = float(ref.mean())
    std_v = float(ref.std()) + 1e-8
    norm_stereo = (stereo - mean_v) / std_v

    wav_t = torch.from_numpy(norm_stereo).unsqueeze(0).to(device)  # (1, 2, N)
    with torch.inference_mode():
        if device == "cuda":
            with torch.autocast(device_type="cuda", dtype=torch.float16):
                out = apply_model(model, wav_t, shifts=0, split=True, overlap=0.25, progress=False)
        else:
            out = apply_model(model, wav_t, shifts=0, split=True, overlap=0.25, progress=False)

    # out shape: (1, 4, 2, N), sources order: ['drums', 'bass', 'other', 'vocals']
    out_np = (out[0].float().cpu().numpy() * std_v) + mean_v * 0.25
    source_names = list(getattr(model, "sources", ("drums", "bass", "other", "vocals")))

    stems_22k: Dict[str, np.ndarray] = {}
    for idx, name in enumerate(source_names):
        mono_44k = out_np[idx].mean(axis=0)
        # 2x 简易下采样到 22050Hz（先 2 点平均抗混叠）
        if model_sr == 44100:
            n_even = (mono_44k.size // 2) * 2
            stems_22k[name] = (0.5 * (mono_44k[0:n_even:2] + mono_44k[1:n_even:2])).astype(np.float32)
        else:
            stems_22k[name] = mono_44k.astype(np.float32)

    return _extract_from_stem_arrays(
        stems_22k,
        sr=TARGET_SR if model_sr == 44100 else model_sr,
        duration_ms=duration_ms,
        phrases=phrases,
        backend_name="htdemucs",
        n_fft=TARGET_N_FFT,
        hop=TARGET_HOP,
    )


def save_features_npz(out_path: Path, data: Dict[str, np.ndarray]) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    compact: Dict[str, np.ndarray] = {}
    for k, v in data.items():
        if v.ndim == 1 and v.dtype == np.float32:
            compact[k] = v.astype(np.float16)
        else:
            compact[k] = v
    np.savez_compressed(str(out_path), **compact)


def load_features_npz(path: Path) -> Dict[str, np.ndarray]:
    with np.load(str(path), allow_pickle=False) as z:
        out: Dict[str, np.ndarray] = {}
        for k in z.files:
            arr = z[k]
            if arr.ndim == 1 and arr.dtype == np.float16:
                out[k] = arr.astype(np.float32)
            else:
                out[k] = arr
        return out


def npz_to_engine_features(npz: Dict[str, np.ndarray]) -> Tuple[dict, float, int]:
    """将缓存 `.npz` 转换为写谱引擎与 BPM 检测统一的 features 字典。"""
    hop_ms = float(npz["hop_ms"])
    duration_ms = int(npz["duration_ms"])
    backend = str(npz["backend"].item()) if npz["backend"].ndim == 0 else str(npz["backend"])
    features = {
        "backend": backend,
        "rms": npz["rms"].tolist(),
        "low": npz["low"].tolist(),
        "mid": npz["mid"].tolist(),
        "high": npz["high"].tolist(),
        "zcr": npz["bright"].tolist(),
        "onsetLow": npz["kick_onset"].tolist(),
        "onsetMid": npz["snare_onset"].tolist(),
        "novelty": npz["novelty"].tolist(),
        "np_rms": npz["rms"].astype(np.float32),
        "np_harm": npz["harm"].astype(np.float32),
        "np_perc": npz["perc"].astype(np.float32),
        "np_perc_low": npz["kick_onset"].astype(np.float32),
        "np_perc_mid": npz["snare_onset"].astype(np.float32),
        "np_perc_high": npz["hihat_onset"].astype(np.float32),
        "np_perc_flux": npz["drums_onset"].astype(np.float32),
        "np_harm_flux": npz["harm_flux"].astype(np.float32),
        "np_novelty": npz["novelty"].astype(np.float32),
        "np_pitch": npz["pitch"].astype(np.float32),
        "np_bright": npz["bright"].astype(np.float32),
        # 真实 4 轨特征
        "vocals_rms": npz["vocals_rms"].astype(np.float32),
        "vocals_onset": npz["vocals_onset"].astype(np.float32),
        "vocals_pitch": npz["vocals_pitch"].astype(np.float32),
        "vocals_sustain": npz["vocals_sustain"].astype(np.float32),
        "vocals_active": npz["vocals_active"].astype(np.float32),
        "drums_rms": npz["drums_rms"].astype(np.float32),
        "drums_onset": npz["drums_onset"].astype(np.float32),
        "kick_onset": npz["kick_onset"].astype(np.float32),
        "snare_onset": npz["snare_onset"].astype(np.float32),
        "hihat_onset": npz["hihat_onset"].astype(np.float32),
        "bass_rms": npz["bass_rms"].astype(np.float32),
        "bass_onset": npz["bass_onset"].astype(np.float32),
        "bass_sustain": npz["bass_sustain"].astype(np.float32),
        "other_rms": npz["other_rms"].astype(np.float32),
        "other_onset": npz["other_onset"].astype(np.float32),
        "other_pitch": npz["other_pitch"].astype(np.float32),
        "other_sustain": npz["other_sustain"].astype(np.float32),
    }
    return features, hop_ms, duration_ms


def resolve_song_audio(root: Path, song: dict) -> Path:
    rel = str(song.get("pinnedAudioUrl") or song["audioUrl"]).split("?", 1)[0].replace("\\", "/")
    audio_file = (root / "djxsl" / rel) if rel.startswith("audio/pinned/") else (root / rel)
    if not audio_file.is_file():
        audio_file = root / str(song["audioUrl"]).split("?", 1)[0].replace("\\", "/")
    return audio_file


def _worker_ms_hpss(args_tuple: tuple) -> dict:
    root_str, ffmpeg_str, cache_str, song, force = args_tuple
    root = Path(root_str)
    sid = int(song["song_id"])
    out_path = Path(cache_str) / f"song-{sid}.npz"
    if out_path.is_file() and not force:
        existing = load_features_npz(out_path)
        return {"songId": sid, "status": "cached", "backend": str(existing["backend"]), "bytes": out_path.stat().st_size}
    audio_file = resolve_song_audio(root, song)
    phrases = load_lyric_phrases(root, sid)
    feats = extract_features_stereo_ms_hpss(audio_file, Path(ffmpeg_str), phrases)
    save_features_npz(out_path, feats)
    return {"songId": sid, "status": "ok", "backend": "stereo-ms-hpss", "bytes": out_path.stat().st_size}


def run_separation(
    root: Path,
    backend: str,
    song_ids: Optional[List[int]] = None,
    force: bool = False,
    workers: int = 8,
    ffmpeg_path: Optional[str] = None,
) -> dict:
    ffmpeg = find_ffmpeg(ffmpeg_path)
    snap = json.loads((root / "djxsl" / "data" / "song-snapshot.json").read_text(encoding="utf-8"))
    songs = snap["songs"]
    if song_ids:
        wanted = set(int(x) for x in song_ids)
        songs = [s for s in songs if int(s["song_id"]) in wanted]
    cache_dir = root / "djxsl" / "cache" / "stems-features"
    cache_dir.mkdir(parents=True, exist_ok=True)
    t0 = time.perf_counter()

    if backend == "htdemucs":
        if not UVR5_HTDEMUCS_PATH.is_file():
            raise FileNotFoundError(f"未找到 UVR5 htdemucs 权重: {UVR5_HTDEMUCS_PATH}")
        model, device = load_htdemucs_model(UVR5_HTDEMUCS_PATH)
        print(f"[stem-sep] loaded htdemucs on {device}, processing {len(songs)} songs...", flush=True)
        done = 0
        total_bytes = 0
        for s in songs:
            sid = int(s["song_id"])
            out_path = cache_dir / f"song-{sid}.npz"
            if out_path.is_file() and not force:
                existing = load_features_npz(out_path)
                if str(existing.get("backend", "")) == "htdemucs":
                    total_bytes += out_path.stat().st_size
                    done += 1
                    continue
            audio_file = resolve_song_audio(root, s)
            phrases = load_lyric_phrases(root, sid)
            ts = time.perf_counter()
            feats = extract_features_htdemucs(audio_file, ffmpeg, phrases, model, device)
            save_features_npz(out_path, feats)
            sz = out_path.stat().st_size
            total_bytes += sz
            done += 1
            print(f"[htdemucs] ({done}/{len(songs)}) song-{sid} {s['display_song_name']} {time.perf_counter()-ts:.1f}s ({sz/1024:.0f}KB)", flush=True)
        return {
            "ok": True,
            "backend": "htdemucs",
            "device": device,
            "count": done,
            "totalMB": round(total_bytes / (1024 * 1024), 2),
            "elapsedSec": round(time.perf_counter() - t0, 2),
        }

    # stereo-ms-hpss 多进程并行
    max_workers = max(1, min(workers, os.cpu_count() or 4))
    tasks = [(str(root), str(ffmpeg), str(cache_dir), s, force) for s in songs]
    done = 0
    cached = 0
    total_bytes = 0
    errors = []
    with concurrent.futures.ProcessPoolExecutor(max_workers=max_workers) as pool:
        for fut in concurrent.futures.as_completed([pool.submit(_worker_ms_hpss, t) for t in tasks]):
            try:
                res = fut.result()
                done += 1
                if res["status"] == "cached":
                    cached += 1
                total_bytes += res["bytes"]
                if done % 50 == 0 or done == len(songs):
                    print(f"[stereo-ms-hpss] {done}/{len(songs)} done (cached={cached}, {time.perf_counter()-t0:.1f}s)", flush=True)
            except Exception as exc:
                errors.append(str(exc))
    if errors:
        raise RuntimeError(f"分离失败 {len(errors)} 首: {errors[:5]}")
    return {
        "ok": True,
        "backend": "stereo-ms-hpss",
        "count": done,
        "cached": cached,
        "totalMB": round(total_bytes / (1024 * 1024), 2),
        "elapsedSec": round(time.perf_counter() - t0, 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="DJ.xsl 4 轨音频剥离与特征缓存工具")
    parser.add_argument("--root", default=str(REPO_ROOT))
    parser.add_argument("--backend", choices=("stereo-ms-hpss", "htdemucs"), default="stereo-ms-hpss")
    parser.add_argument("--all", action="store_true", help="处理全库 355 首")
    parser.add_argument("--sc-only", action="store_true", help="仅处理 SC 精选曲目")
    parser.add_argument("--song-ids", type=int, nargs="*", default=None, help="指定 song_id 列表")
    parser.add_argument("--force", action="store_true", help="强制覆盖已有缓存")
    parser.add_argument("--workers", type=int, default=max(4, (os.cpu_count() or 8) - 2))
    parser.add_argument("--ffmpeg", default=None)
    args = parser.parse_args()

    ids = args.song_ids
    if not ids and args.sc_only:
        ids = list(DEFAULT_SC_SONG_IDS)
    elif not ids and not args.all:
        ids = list(DEFAULT_SC_SONG_IDS)

    res = run_separation(
        Path(args.root).resolve(),
        backend=args.backend,
        song_ids=ids,
        force=args.force,
        workers=args.workers,
        ffmpeg_path=args.ffmpeg,
    )
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
