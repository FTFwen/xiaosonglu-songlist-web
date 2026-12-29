// djxsl/js/engine/outro-fade.js
// 纯逻辑、零 DOM：识别歌曲末尾真实静音/环境淡出尾声，计算平滑提前淡出与结算时机。

export const SILENT_OUTRO_MIN_REMAINING_MS = 6000;
export const SILENT_OUTRO_FADE_MS = 1400;
export const SILENT_OUTRO_TAIL_HOLD_MS = 2800;
export const SILENT_OUTRO_WINDOW_MS = 250;
export const SILENT_OUTRO_MIN_SILENT_RUN_MS = 2000;
export const SILENT_OUTRO_QUIET_RMS = 0.045;
export const SILENT_OUTRO_MAX_AFTER_RMS = 0.09;

/**
 * 扫描已解码的 AudioBuffer PCM，定位末尾真实静音/淡出段起点。
 * 若后半截存在重新响起的音乐（窗口 RMS >= SILENT_OUTRO_MAX_AFTER_RMS），返回 null，绝不误掐。
 */
export function detectSilentOutroStartMs(audioBuffer, searchFromMs = 0, durationMs = 0) {
  if (!audioBuffer || typeof audioBuffer.getChannelData !== 'function') return null;
  const sampleRate = Number(audioBuffer.sampleRate) || 0;
  const length = Number(audioBuffer.length) || 0;
  const channels = Math.max(0, Number(audioBuffer.numberOfChannels) || 0);
  if (sampleRate <= 0 || length <= 0 || channels <= 0) return null;

  const bufDurMs = Math.round((length / sampleRate) * 1000);
  const effectiveDurMs = durationMs > 0 ? Math.min(bufDurMs, durationMs) : bufDurMs;
  const winSamples = Math.max(1, Math.round((SILENT_OUTRO_WINDOW_MS / 1000) * sampleRate));
  const startSample = Math.max(0, Math.min(length, Math.round((Math.max(0, searchFromMs) / 1000) * sampleRate)));
  const endSample = Math.max(startSample, Math.min(length, Math.round((effectiveDurMs / 1000) * sampleRate)));
  const totalWindows = Math.floor((endSample - startSample) / winSamples);
  const minRunWindows = Math.max(1, Math.ceil(SILENT_OUTRO_MIN_SILENT_RUN_MS / SILENT_OUTRO_WINDOW_MS));
  if (totalWindows < minRunWindows) return null;

  const channelData = [];
  for (let c = 0; c < channels; c += 1) {
    channelData.push(audioBuffer.getChannelData(c));
  }

  // 从后向前计算每个窗口的 RMS：遇到第一个“仍明显响亮”的窗口即停止，保证绝不误掐后续重新响起的段落。
  let lastLoudWin = -1;
  let lastQuietButNotSilentWin = -1;
  const winRms = new Float32Array(totalWindows);
  for (let w = 0; w < totalWindows; w += 1) {
    const s0 = startSample + w * winSamples;
    const s1 = s0 + winSamples;
    let sumSq = 0;
    let count = 0;
    // 适度步长采样（保持 250ms 窗口精度同时避免长音频主线程开销）
    const stride = winSamples > 4096 ? 4 : winSamples > 1024 ? 2 : 1;
    for (let i = s0; i < s1; i += stride) {
      let mixed = 0;
      for (let c = 0; c < channels; c += 1) {
        mixed += channelData[c][i] || 0;
      }
      mixed /= channels;
      sumSq += mixed * mixed;
      count += 1;
    }
    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    winRms[w] = rms;
    if (rms >= SILENT_OUTRO_MAX_AFTER_RMS) {
      lastLoudWin = w;
    } else if (rms >= SILENT_OUTRO_QUIET_RMS) {
      lastQuietButNotSilentWin = w;
    }
  }

  // 静音连续段起点必须在最后一个 loud/active 窗口之后
  const candidateStartWin = Math.max(lastLoudWin, lastQuietButNotSilentWin) + 1;
  if (totalWindows - candidateStartWin < minRunWindows) return null;
  if (candidateStartWin < 0 || candidateStartWin >= totalWindows) return null;
  // 双保险：确认 candidateStartWin 之后所有窗口都严格 < SILENT_OUTRO_MAX_AFTER_RMS
  for (let w = candidateStartWin; w < totalWindows; w += 1) {
    if (winRms[w] >= SILENT_OUTRO_MAX_AFTER_RMS) return null;
  }
  return Math.round(((startSample + candidateStartWin * winSamples) / sampleRate) * 1000);
}

/**
 * 计算谱面实际结束时机与可选的柔和淡出区间。
 * 正常曲目（剩余 <= 6000ms 或无真实静音尾声）保持原有 durationMs + 1200ms 结算。
 */
export function computeEffectiveSongEndMs({ chart, lastNoteEndMs = 0, audioBuffer = null } = {}) {
  const durationMs = Math.max(1000, Math.round(Number(chart?.durationMs) || 180000));
  const fallbackEndMs = durationMs + 1200;
  const lastMs = Math.max(0, Math.round(Number(lastNoteEndMs) || 0));

  if (lastMs <= 0 || durationMs - lastMs <= SILENT_OUTRO_MIN_REMAINING_MS) {
    return {
      endMs: fallbackEndMs,
      fadeStartMs: null,
      isEarlySilentOutro: false,
    };
  }

  let targetEndMs = null;
  const rawEff = Number(chart?.effectiveEndMs);
  if (Number.isFinite(rawEff) && rawEff >= 1000 && rawEff < durationMs - 2000) {
    targetEndMs = Math.max(lastMs + SILENT_OUTRO_TAIL_HOLD_MS, Math.min(durationMs, rawEff));
  } else if (audioBuffer) {
    const silentStartMs = detectSilentOutroStartMs(audioBuffer, lastMs + 1200, durationMs);
    if (silentStartMs !== null) {
      targetEndMs = Math.max(lastMs + SILENT_OUTRO_TAIL_HOLD_MS, Math.min(durationMs, silentStartMs + 2000));
    }
  }

  if (targetEndMs === null || targetEndMs >= durationMs - 1500) {
    return {
      endMs: fallbackEndMs,
      fadeStartMs: null,
      isEarlySilentOutro: false,
    };
  }

  const endMs = Math.round(targetEndMs);
  const fadeStartMs = Math.max(lastMs + 200, endMs - SILENT_OUTRO_FADE_MS);
  return {
    endMs,
    fadeStartMs: Math.min(endMs - 100, fadeStartMs),
    isEarlySilentOutro: true,
  };
}

/**
 * 余弦平滑淡出增益系数 [0.0001, 1]。
 */
export function computeOutroFadeGain(songMs, fadeStartMs, endMs) {
  if (!Number.isFinite(fadeStartMs) || !Number.isFinite(endMs) || endMs <= fadeStartMs) return 1;
  if (songMs <= fadeStartMs) return 1;
  if (songMs >= endMs) return 0.0001;
  const t = Math.max(0, Math.min(1, (songMs - fadeStartMs) / (endMs - fadeStartMs)));
  const gain = 0.5 * (1 + Math.cos(Math.PI * t));
  return Math.max(0.0001, Math.min(1, gain));
}
