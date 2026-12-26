import { resolveAudioUrl } from '#core/chart-schema';

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function makeAbortError() {
  try {
    return new DOMException('音频加载已取消', 'AbortError');
  } catch {
    const err = new Error('音频加载已取消');
    err.name = 'AbortError';
    return err;
  }
}

function canUseBlobUrl() {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined';
}

function safeRevokeObjectURL(url) {
  if (!url) return;
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  } catch {}
}

function concatChunks(chunks, totalLength) {
  if (chunks.length === 1) return chunks[0];
  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * 全曲内存 LRU 预加载与选曲试听控制器。
 * 确保打歌开局前完成 100% 全曲缓存至本地内存，杜绝演奏中途拉取网络流导致卡顿/脱拍。
 */
export class AudioPreloader {
  constructor({ maxEntries = 8 } = {}) {
    this.maxEntries = Math.max(1, Math.floor(Number(maxEntries) || 8));
    this.cache = new Map(); // resolvedUrl -> { resolvedUrl, audioBuffer, blobUrl, byteLength, mime, lastUsed, decodeFailed }
    this.inflight = new Map(); // resolvedUrl -> { promise, listeners: Set<Function> }
    this._clearGen = 0;

    // 选曲试听状态
    this._previewAudio = null;
    this._previewFadeTimer = 0;
    this._previewEndTimer = 0;
    this._previewUrl = '';
    this._previewToken = 0;
    this._previewOnStateChange = null;
    this._previewCleanupListeners = null;
    this._fadeOutTimers = new Set();
  }

  _touch(resolvedUrl, entry) {
    entry.lastUsed = Date.now();
    this.cache.delete(resolvedUrl);
    this.cache.set(resolvedUrl, entry);
  }

  _evictIfNeeded() {
    while (this.cache.size > this.maxEntries) {
      let evictKey = null;
      for (const [key, entry] of this.cache.entries()) {
        // 尽量不淘汰当前正在试听的条目
        if (this._previewAudio && entry.blobUrl && this._previewAudio.src === entry.blobUrl && this.cache.size > 1) {
          continue;
        }
        evictKey = key;
        break;
      }
      if (evictKey === null) {
        evictKey = this.cache.keys().next().value;
      }
      const victim = this.cache.get(evictKey);
      this.cache.delete(evictKey);
      if (victim?.blobUrl) {
        if (this._previewAudio && this._previewAudio.src === victim.blobUrl) {
          this.stopPreview({ fadeMs: 0 });
        }
        safeRevokeObjectURL(victim.blobUrl);
      }
    }
  }

  getCached(rawUrl) {
    const resolved = resolveAudioUrl(rawUrl);
    if (!resolved) return null;
    const entry = this.cache.get(resolved);
    if (!entry) return null;
    this._touch(resolved, entry);
    return entry;
  }

  isCached(rawUrl) {
    const resolved = resolveAudioUrl(rawUrl);
    return Boolean(resolved && this.cache.has(resolved));
  }

  clear() {
    this._clearGen += 1;
    for (const entry of this.cache.values()) {
      safeRevokeObjectURL(entry.blobUrl);
    }
    this.cache.clear();
  }

  async _tryUpgradeDecode(entry, audioCtx, onProgress) {
    if (!entry || entry.audioBuffer || entry.decodeFailed || !entry.blobUrl) return entry;
    if (!audioCtx || typeof audioCtx.decodeAudioData !== 'function') return entry;
    try {
      onProgress?.({
        phase: 'decoding',
        loadedBytes: entry.byteLength,
        totalBytes: entry.byteLength,
        percent: 92,
      });
      const blobResp = await fetch(entry.blobUrl);
      if (!blobResp.ok) return entry;
      const arr = await blobResp.arrayBuffer();
      entry.audioBuffer = await audioCtx.decodeAudioData(arr.slice(0));
    } catch {
      entry.audioBuffer = null;
      entry.decodeFailed = true;
    }
    return entry;
  }

  async preload(rawUrl, { audioCtx = null, onProgress = null, signal = undefined } = {}) {
    const resolved = resolveAudioUrl(rawUrl);
    if (!resolved) {
      throw new Error('无效的音频地址');
    }
    if (signal?.aborted) {
      throw makeAbortError();
    }

    // 1) 命中内存 LRU 缓存
    const cached = this.getCached(resolved);
    if (cached) {
      if (!cached.audioBuffer && audioCtx && !cached.decodeFailed) {
        await this._tryUpgradeDecode(cached, audioCtx, onProgress);
      }
      onProgress?.({
        phase: 'ready',
        percent: 100,
        loadedBytes: cached.byteLength,
        totalBytes: cached.byteLength,
        cached: true,
      });
      return {
        resolvedUrl: cached.resolvedUrl,
        audioBuffer: cached.audioBuffer,
        blobUrl: cached.blobUrl,
        byteLength: cached.byteLength,
        mime: cached.mime,
      };
    }

    // 2) 并发去重：若已有同 URL 请求在途中，直接复用并广播进度
    const existing = this.inflight.get(resolved);
    if (existing) {
      if (onProgress) existing.listeners.add(onProgress);
      try {
        const entry = await existing.promise;
        if (signal?.aborted) throw makeAbortError();
        if (!entry.audioBuffer && audioCtx && !entry.decodeFailed) {
          await this._tryUpgradeDecode(entry, audioCtx, onProgress);
        }
        onProgress?.({
          phase: 'ready',
          percent: 100,
          loadedBytes: entry.byteLength,
          totalBytes: entry.byteLength,
          cached: true,
        });
        return {
          resolvedUrl: entry.resolvedUrl,
          audioBuffer: entry.audioBuffer,
          blobUrl: entry.blobUrl,
          byteLength: entry.byteLength,
          mime: entry.mime,
        };
      } finally {
        if (onProgress) existing.listeners.delete(onProgress);
      }
    }

    const gen = this._clearGen;
    const listeners = new Set();
    if (onProgress) listeners.add(onProgress);
    const notify = (payload) => {
      for (const fn of listeners) {
        try {
          fn(payload);
        } catch {}
      }
    };

    const task = (async () => {
      try {
        notify({ phase: 'downloading', loadedBytes: 0, totalBytes: 0, percent: 0 });
        const resp = await fetch(resolved, signal ? { signal } : undefined);
        if (!resp || !resp.ok) {
          throw new Error(`HTTP ${resp ? resp.status : 'NETWORK'}`);
        }

        const headerType = resp.headers?.get?.('content-type') || '';
        const mime = headerType.split(';')[0].trim() || 'audio/mp4';
        const contentLen = Number(resp.headers?.get?.('content-length')) || 0;

        let bytes;
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          const chunks = [];
          let loadedBytes = 0;
          while (true) {
            if (signal?.aborted) {
              try {
                await reader.cancel();
              } catch {}
              throw makeAbortError();
            }
            const { done, value } = await reader.read();
            if (done) break;
            if (value && value.byteLength > 0) {
              const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
              chunks.push(chunk);
              loadedBytes += chunk.byteLength;
              const percent =
                contentLen > 0
                  ? Math.min(88, Math.round((loadedBytes / contentLen) * 88))
                  : Math.min(85, Math.round(88 * (1 - Math.exp(-loadedBytes / 2_500_000))));
              notify({
                phase: 'downloading',
                loadedBytes,
                totalBytes: contentLen || loadedBytes,
                percent,
              });
            }
          }
          bytes = concatChunks(chunks, loadedBytes);
        } else {
          const ab = await resp.arrayBuffer();
          bytes = new Uint8Array(ab);
          notify({
            phase: 'downloading',
            loadedBytes: bytes.byteLength,
            totalBytes: bytes.byteLength,
            percent: 88,
          });
        }

        if (signal?.aborted) throw makeAbortError();

        // 3) 生成本地内存 Blob URL（后续即使 WebAudio 解码失败，也只播本地内存 Blob，绝不中途拉网络）
        const blobUrl = canUseBlobUrl()
          ? URL.createObjectURL(new Blob([bytes], { type: mime || 'audio/mp4' }))
          : '';

        // 4) 尝试 WebAudio 解码
        notify({
          phase: 'decoding',
          loadedBytes: bytes.byteLength,
          totalBytes: bytes.byteLength,
          percent: 92,
        });

        let audioBuffer = null;
        let decodeFailed = false;
        if (audioCtx && typeof audioCtx.decodeAudioData === 'function') {
          try {
            const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
            audioBuffer = await audioCtx.decodeAudioData(copy);
          } catch {
            audioBuffer = null;
            decodeFailed = true;
          }
        }

        if (signal?.aborted) {
          safeRevokeObjectURL(blobUrl);
          throw makeAbortError();
        }

        const entry = {
          resolvedUrl: resolved,
          audioBuffer,
          blobUrl,
          byteLength: bytes.byteLength,
          mime,
          lastUsed: Date.now(),
          decodeFailed,
        };

        // 如果中途发生 clear()/dispose()，避免把过期条目重新塞回缓存造成泄漏
        if (gen !== this._clearGen) {
          safeRevokeObjectURL(blobUrl);
          throw makeAbortError();
        }

        this.cache.set(resolved, entry);
        this._evictIfNeeded();

        notify({
          phase: 'ready',
          loadedBytes: bytes.byteLength,
          totalBytes: bytes.byteLength,
          percent: 100,
          cached: false,
        });

        return {
          resolvedUrl: entry.resolvedUrl,
          audioBuffer: entry.audioBuffer,
          blobUrl: entry.blobUrl,
          byteLength: entry.byteLength,
          mime: entry.mime,
        };
      } catch (err) {
        notify({
          phase: 'error',
          percent: 0,
          loadedBytes: 0,
          totalBytes: 0,
          error: err,
        });
        throw err;
      } finally {
        this.inflight.delete(resolved);
      }
    })();

    this.inflight.set(resolved, { promise: task, listeners });
    try {
      return await task;
    } finally {
      if (onProgress) listeners.delete(onProgress);
    }
  }

  _clearPreviewTimers() {
    if (this._previewFadeTimer) {
      clearInterval(this._previewFadeTimer);
      this._previewFadeTimer = 0;
    }
    if (this._previewEndTimer) {
      clearTimeout(this._previewEndTimer);
      this._previewEndTimer = 0;
    }
  }

  _fadeAudioTo(audio, targetVolume, durationMs, onDone) {
    if (this._previewFadeTimer) {
      clearInterval(this._previewFadeTimer);
      this._previewFadeTimer = 0;
    }
    const startVol = Number(audio.volume) || 0;
    const endVol = clamp(targetVolume, 0, 1);
    if (!durationMs || durationMs <= 0) {
      audio.volume = endVol;
      onDone?.();
      return;
    }
    const steps = Math.max(1, Math.round(durationMs / 30));
    let step = 0;
    this._previewFadeTimer = setInterval(() => {
      step += 1;
      const t = Math.min(1, step / steps);
      try {
        audio.volume = clamp(startVol + (endVol - startVol) * t, 0, 1);
      } catch {}
      if (t >= 1) {
        clearInterval(this._previewFadeTimer);
        this._previewFadeTimer = 0;
        onDone?.();
      }
    }, 30);
  }

  startPreview(rawUrl, { startRatio = 0.25, durationSec = 18, volume = 0.55, onStateChange = null } = {}) {
    this.stopPreview({ fadeMs: 0 });
    const resolved = resolveAudioUrl(rawUrl);
    if (!resolved || typeof Audio === 'undefined') {
      onStateChange?.({ playing: false, loading: false, url: resolved, error: '当前环境不支持音频试听' });
      return false;
    }

    const token = ++this._previewToken;
    const cached = this.getCached(resolved);
    const src = cached?.blobUrl || resolved;
    const targetVol = clamp(Number(volume) || 0.55, 0, 1);
    const durMs = Math.max(2000, (Number(durationSec) || 18) * 1000);
    const ratio = clamp(Number(startRatio) || 0.25, 0, 0.85);

    const audio = new Audio();
    audio.preload = 'auto';
    audio.volume = 0;
    this._previewAudio = audio;
    this._previewUrl = resolved;
    this._previewOnStateChange = onStateChange;

    onStateChange?.({ playing: false, loading: true, url: resolved });

    let started = false;
    const beginPlay = () => {
      if (started || token !== this._previewToken) return;
      started = true;
      try {
        if (Number.isFinite(audio.duration) && audio.duration > 2) {
          audio.currentTime = clamp(audio.duration * ratio, 0, Math.max(0, audio.duration - 2));
        }
      } catch {}
      const playPromise = audio.play();
      const onStarted = () => {
        if (token !== this._previewToken) return;
        onStateChange?.({ playing: true, loading: false, url: resolved });
        this._fadeAudioTo(audio, targetVol, 420);
        const fadeOutMs = Math.min(700, Math.max(250, durMs * 0.15));
        this._previewEndTimer = setTimeout(() => {
          if (token !== this._previewToken) return;
          this.stopPreview({ fadeMs: fadeOutMs });
        }, Math.max(500, durMs - fadeOutMs));
      };
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.then(onStarted).catch((err) => {
          if (token !== this._previewToken) return;
          this.stopPreview({ fadeMs: 0 });
          onStateChange?.({ playing: false, loading: false, url: resolved, error: err?.message || String(err) });
        });
      } else {
        onStarted();
      }
    };

    const onEnded = () => {
      if (token === this._previewToken) this.stopPreview({ fadeMs: 0 });
    };
    const onError = () => {
      if (token !== this._previewToken) return;
      const cb = this._previewOnStateChange;
      this.stopPreview({ fadeMs: 0 });
      cb?.({ playing: false, loading: false, url: resolved, error: '试听音频加载失败' });
    };
    audio.addEventListener('loadedmetadata', beginPlay, { once: true });
    audio.addEventListener('canplay', beginPlay, { once: true });
    audio.addEventListener('ended', onEnded, { once: true });
    audio.addEventListener('error', onError, { once: true });
    this._previewCleanupListeners = () => {
      audio.removeEventListener('loadedmetadata', beginPlay);
      audio.removeEventListener('canplay', beginPlay);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };

    audio.src = src;
    try {
      audio.load();
    } catch {}
    return true;
  }

  stopPreview({ fadeMs = 180 } = {}) {
    this._previewToken += 1;
    this._clearPreviewTimers();
    const audio = this._previewAudio;
    const url = this._previewUrl;
    const cb = this._previewOnStateChange;
    const cleanup = this._previewCleanupListeners;
    this._previewCleanupListeners = null;
    this._previewAudio = null;
    this._previewUrl = '';
    this._previewOnStateChange = null;
    cleanup?.();

    if (!audio) {
      if (cb && url) cb({ playing: false, loading: false, url });
      return;
    }

    const finalize = () => {
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {}
    };

    if (fadeMs > 0 && !audio.paused && audio.volume > 0.01) {
      const steps = Math.max(1, Math.round(fadeMs / 25));
      const startVol = audio.volume;
      let step = 0;
      const timer = setInterval(() => {
        step += 1;
        const t = Math.min(1, step / steps);
        try {
          audio.volume = clamp(startVol * (1 - t), 0, 1);
        } catch {}
        if (t >= 1) {
          clearInterval(timer);
          this._fadeOutTimers.delete(timer);
          finalize();
        }
      }, 25);
      this._fadeOutTimers.add(timer);
    } else {
      finalize();
    }

    cb?.({ playing: false, loading: false, url });
  }

  dispose() {
    for (const timer of this._fadeOutTimers) {
      clearInterval(timer);
    }
    this._fadeOutTimers.clear();
    this.stopPreview({ fadeMs: 0 });
    this.clear();
  }
}

/**
 * 延迟校准节拍器（默认 120 BPM：4 拍预备 + 8 拍采样 = 12 拍）。
 * 按键时间差与 DJMaxGameEngine 的 `judgeTime = liveMs - userOffsetMs` 符号一致：
 *   按键偏晚（+diffMs）→ 推荐正向 offsetMs。
 */
export class OffsetCalibrator {
  constructor({ bpm = 120, countInBeats = 4, sampleBeats = 8 } = {}) {
    this.bpm = clamp(Number(bpm) || 120, 60, 240);
    this.countInBeats = Math.max(2, Math.floor(Number(countInBeats) || 4));
    this.sampleBeats = Math.max(4, Math.floor(Number(sampleBeats) || 8));
    this.totalBeats = this.countInBeats + this.sampleBeats;
    this.beatSec = 60 / this.bpm;

    this.audioCtx = null;
    this._ownsCtx = false;
    this.running = false;
    this.startTimeSec = 0;
    this.beatTimesSec = [];
    this.samples = [];
    this._timers = [];
    this._nodes = [];
    this._onBeat = null;
    this._onSample = null;
    this._onComplete = null;
  }

  _nowSec() {
    if (this.audioCtx && typeof this.audioCtx.currentTime === 'number') {
      return this.audioCtx.currentTime;
    }
    return performance.now() / 1000;
  }

  _scheduleClick(timeSec, { isAccent = false, isCountIn = false } = {}) {
    if (!this.audioCtx || typeof this.audioCtx.createOscillator !== 'function') return;
    try {
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = isCountIn ? 'sine' : 'triangle';
      const startFreq = isAccent ? (isCountIn ? 960 : 1240) : isCountIn ? 700 : 880;
      const endFreq = isAccent ? 460 : 320;
      const peak = isCountIn ? (isAccent ? 0.2 : 0.12) : isAccent ? 0.34 : 0.24;

      osc.frequency.setValueAtTime(startFreq, timeSec);
      osc.frequency.exponentialRampToValueAtTime(endFreq, timeSec + 0.045);

      gain.gain.setValueAtTime(0.0001, timeSec);
      gain.gain.linearRampToValueAtTime(peak, timeSec + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, timeSec + 0.06);

      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(timeSec);
      osc.stop(timeSec + 0.065);
      this._nodes.push(osc);
    } catch {}
  }

  start({ audioCtx = null, onBeat = null, onSample = null, onComplete = null } = {}) {
    this.stop();
    this._onBeat = onBeat;
    this._onSample = onSample;
    this._onComplete = onComplete;

    if (audioCtx) {
      this.audioCtx = audioCtx;
      this._ownsCtx = false;
    } else if (typeof window !== 'undefined') {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        this.audioCtx = new AC();
        this._ownsCtx = true;
      }
    }

    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }

    this.running = true;
    this.samples = [];
    this.beatTimesSec = [];
    this.startTimeSec = this._nowSec() + 0.22;

    for (let i = 0; i < this.totalBeats; i++) {
      const beatTimeSec = this.startTimeSec + i * this.beatSec;
      this.beatTimesSec.push(beatTimeSec);
      const isCountIn = i < this.countInBeats;
      const isAccent = i % 4 === 0;
      this._scheduleClick(beatTimeSec, { isAccent, isCountIn });

      const delayMs = Math.max(0, (beatTimeSec - this._nowSec()) * 1000);
      const timer = setTimeout(() => {
        if (!this.running) return;
        this._onBeat?.({
          beat: i + 1,
          totalBeats: this.totalBeats,
          isCountIn,
          isSample: !isCountIn,
          sampleIndex: isCountIn ? -1 : i - this.countInBeats,
        });
      }, delayMs);
      this._timers.push(timer);
    }

    const endDelayMs = Math.max(
      0,
      (this.startTimeSec + (this.totalBeats - 1) * this.beatSec + 0.35 - this._nowSec()) * 1000
    );
    const finishTimer = setTimeout(() => {
      if (!this.running) return;
      const result = this.computeRecommendation();
      const cb = this._onComplete;
      this.stop();
      cb?.(result);
    }, endDelayMs);
    this._timers.push(finishTimer);
  }

  tap() {
    if (!this.running || this.beatTimesSec.length === 0) return null;
    const nowSec = this._nowSec();

    let bestBeat = -1;
    let bestDiffMs = 0;
    let bestAbs = Infinity;

    for (let i = this.countInBeats; i < this.totalBeats; i++) {
      const diffMs = (nowSec - this.beatTimesSec[i]) * 1000;
      const abs = Math.abs(diffMs);
      if (abs < bestAbs) {
        bestAbs = abs;
        bestDiffMs = diffMs;
        bestBeat = i;
      }
    }

    // 预备拍期间过早按下忽略不计
    if (bestBeat < 0 || bestDiffMs < -this.beatSec * 0.75 * 1000) {
      return null;
    }

    const clamped = clamp(Math.round(bestDiffMs), -250, 250);
    const sample = {
      beat: bestBeat + 1,
      sampleIndex: bestBeat - this.countInBeats,
      diffMs: clamped,
      rawDiffMs: Math.round(bestDiffMs),
    };
    this.samples.push(sample);
    this._onSample?.({
      ...sample,
      count: this.samples.length,
      samples: [...this.samples],
    });
    return sample;
  }

  computeRecommendation() {
    const raw = this.samples.map((s) => clamp(Number(s.diffMs) || 0, -250, 250));
    if (raw.length === 0) {
      return {
        offsetMs: 0,
        medianMs: 0,
        meanMs: 0,
        rawMeanMs: 0,
        sampleCount: 0,
        usedCount: 0,
        samples: [],
      };
    }

    const rawMeanMs = raw.reduce((a, b) => a + b, 0) / raw.length;
    const sorted = [...raw].sort((a, b) => a - b);
    const trimmed = sorted.length >= 4 ? sorted.slice(1, sorted.length - 1) : sorted;

    const mid = Math.floor(trimmed.length / 2);
    const medianMs =
      trimmed.length % 2 === 1 ? trimmed[mid] : (trimmed[mid - 1] + trimmed[mid]) / 2;
    const meanMs = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;

    // 结合中位数与去极值均值，并取整到 5ms 步长
    const blended = medianMs * 0.6 + meanMs * 0.4;
    const offsetMs = clamp(Math.round(blended / 5) * 5, -250, 250);

    return {
      offsetMs,
      medianMs: Math.round(medianMs),
      meanMs: Math.round(meanMs),
      rawMeanMs: Math.round(rawMeanMs),
      sampleCount: raw.length,
      usedCount: trimmed.length,
      samples: [...this.samples],
    };
  }

  stop() {
    this.running = false;
    for (const t of this._timers) clearTimeout(t);
    this._timers = [];
    for (const node of this._nodes) {
      try {
        node.stop();
        node.disconnect();
      } catch {}
    }
    this._nodes = [];
    if (this._ownsCtx && this.audioCtx) {
      try {
        this.audioCtx.close();
      } catch {}
      this.audioCtx = null;
      this._ownsCtx = false;
    }
  }
}
