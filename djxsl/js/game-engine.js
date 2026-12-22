import { beatMsOf, keyLabelsForMode, laneCountForMode, platformForMode, resolveAudioUrl } from './chart-schema.js?v=9';
import { AudioPreloader } from './audio-preloader.js?v=8';

const LEAD_IN_MS = 2200;
const BASE_PIXELS_PER_MS = 0.24;
const PC_REF_JUDGE_Y = 670;
const JUDGE_WINDOW_MAX_MS = 165;
const HOLD_TAIL_FORGIVENESS_MS = 140;

// DJMax Respect V 近似分级判定窗口（单位：ms）
const JUDGE_TIERS = [
  { maxAbs: 32, label: 'MAX 100%', key: 'j100', value: 1.0, color: '#ffe58f', breaksCombo: false },
  { maxAbs: 52, label: 'MAX 90%', key: 'j90', value: 0.9, color: '#c4f17b', breaksCombo: false },
  { maxAbs: 72, label: 'MAX 80%', key: 'j80', value: 0.8, color: '#8ad8c0', breaksCombo: false },
  { maxAbs: 95, label: 'MAX 70%', key: 'j70', value: 0.7, color: '#78b9f2', breaksCombo: false },
  { maxAbs: 120, label: 'MAX 50%', key: 'j50', value: 0.5, color: '#b4a7f5', breaksCombo: false },
  { maxAbs: 145, label: 'MAX 1%', key: 'j1', value: 0.01, color: '#e6a06c', breaksCombo: false },
];

const DEFAULT_KEY_CODES_4B = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
const DEFAULT_KEY_CODES_6B = ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'];
const DEFAULT_KEY_CODES_SIDE = ['ShiftLeft', 'ShiftRight'];

const SPECIAL_KEY_LABELS = {
  ShiftLeft: 'L⇧',
  ShiftRight: 'R⇧',
  ControlLeft: 'LC',
  ControlRight: 'RC',
  AltLeft: 'LA',
  AltRight: 'RA',
  Space: 'SPC',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Enter: 'ENT',
  Tab: 'TAB',
  CapsLock: 'CAP',
};

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function formatKeyCodeLabel(code) {
  const s = String(code || '').trim();
  if (!s) return '?';
  if (SPECIAL_KEY_LABELS[s]) return SPECIAL_KEY_LABELS[s];
  if (s.startsWith('Key') && s.length === 4) return s.slice(3).toUpperCase();
  if (s.startsWith('Digit') && s.length === 6) return s.slice(5);
  if (s.startsWith('Numpad')) return `N${s.slice(6)}`;
  return s.slice(0, 3).toUpperCase();
}

function detectReducedMotion() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;
  } catch {
    return false;
  }
}

export class DJMaxGameEngine {
  constructor({
    canvas = null,
    hudCanvas = null,
    stageEl = null,
    audioElement = null,
    preloader = null,
    onHud,
    onFinish,
    onStatus,
    onLoadProgress,
    onPauseChange,
  } = {}) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.hudCanvas = hudCanvas;
    this.hudCtx = hudCanvas ? hudCanvas.getContext('2d') : null;
    this.stageEl = stageEl;
    this._pointerTarget = null;
    this.fallbackAudio = audioElement;
    this.preloader = preloader || new AudioPreloader();
    this._ownsPreloader = !preloader;

    this.onHud = onHud || (() => {});
    this.onFinish = onFinish || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onLoadProgress = onLoadProgress || (() => {});
    this.onPauseChange = onPauseChange || (() => {});

    this.chart = null;
    this.audioCtx = null;
    this.audioBuffer = null;
    this.loadedAudioUrl = '';
    this.loadedBlobUrl = '';
    this.bufferSource = null;
    this._noiseBuffer = null;
    this._loadAbort = null;

    this.running = false;
    this.paused = false;
    this.finished = false;
    this.useFallbackAudio = false;
    this.isLoadingAudio = false;
    this.startedFromZero = true;
    this.rafId = 0;

    this.startCtxTime = 0;
    this.startSongMs = -LEAD_IN_MS;
    this.pausedSongMs = -LEAD_IN_MS;
    this.currentSongMs = -LEAD_IN_MS;
    this.audioStarted = false;
    this._fallbackBaseSongMs = null;
    this._fallbackBasePerfMs = null;

    this.speed = 2.8;
    this.perspectiveTilt = 0; // 0..52 deg（手机横屏 M8 斜面透视倾角，PC 保持 0）
    this._persp = { active: false };
    this.userOffsetMs = 0;
    this.autoFever = true;
    this.hitSound = true;
    this.hitVolume = 0.7; // 0..1
    this.laneCover = 0; // 0..0.6
    this._bgDim = 0.35; // 0..1（与 bgBrightness 互为补数）
    this.reducedMotion = detectReducedMotion();

    this.keyBindings = {
      '4B': [...DEFAULT_KEY_CODES_4B],
      '6B': [...DEFAULT_KEY_CODES_6B],
      side: [...DEFAULT_KEY_CODES_SIDE],
    };

    this.lanePressed = new Set();
    this.pointerLanes = new Map(); // pointerId -> lane
    this.activePointers = new Map(); // pointerId -> { x, y, lane, laneFloat, time }
    this.activeHolds = new Map(); // PC: lane -> noteState; M8: noteId -> noteState
    this.laneFlash = new Map(); // lane -> alpha
    this.particles = [];
    this.hitFlares = [];
    this.errorHistory = [];
    this.lastErrorMs = null;
    this.judgePop = null;
    this.comboPulse = 0;
    this._holdParticleAcc = 0;

    this.resetStats();
    this.bindEvents();
  }

  resetStats() {
    this.combo = 0;
    this.maxCombo = 0;
    this.feverGauge = 0; // 0..100
    this.feverMult = 1; // 1..5
    this.feverActiveMsLeft = 0;
    this.counts = { j100: 0, j90: 0, j80: 0, j70: 0, j50: 0, j1: 0, brk: 0, sideMiss: 0 };
    this.accSum = 0;
    this.judgedUnits = 0;
    this.totalUnits = 1;
    this.notesState = [];
    this.lastFrameTime = 0;
    this.lastHudPush = 0;
    this.particles = [];
    this.hitFlares = [];
    this.errorHistory = [];
    this.lastErrorMs = null;
    this.judgePop = null;
    this.comboPulse = 0;
    this._holdParticleAcc = 0;
    this.activeHolds.clear();
    this.laneFlash.clear();
    this.pointerLanes.clear();
    this.activePointers.clear();
  }

  get bgDim() {
    return this._bgDim;
  }

  set bgDim(v) {
    const num = Number(v);
    this._bgDim = Number.isFinite(num) ? clamp(num, 0, 1) : 0.35;
  }

  get bgBrightness() {
    return clamp(1 - this._bgDim, 0, 1);
  }

  set bgBrightness(v) {
    const num = Number(v);
    this._bgDim = Number.isFinite(num) ? clamp(1 - clamp(num, 0, 1), 0, 1) : 0.35;
  }

  setKeyBindings(bindings = {}) {
    if (Array.isArray(bindings['4B']) && bindings['4B'].length === 4) {
      this.keyBindings['4B'] = bindings['4B'].map((c) => String(c));
    }
    if (Array.isArray(bindings['6B']) && bindings['6B'].length === 6) {
      this.keyBindings['6B'] = bindings['6B'].map((c) => String(c));
    }
    if (Array.isArray(bindings.side) && bindings.side.length === 2) {
      this.keyBindings.side = bindings.side.map((c) => String(c));
    }
    this.lanePressed.clear();
    if (!this.running || this.paused) this.renderFrame();
  }

  getKeyLabels(mode = this.chart?.mode || '4B') {
    const safeMode = mode === '6B' ? '6B' : '4B';
    const codes = this.keyBindings[safeMode];
    if (Array.isArray(codes) && codes.length === laneCountForMode(safeMode)) {
      return codes.map(formatKeyCodeLabel);
    }
    return keyLabelsForMode(safeMode);
  }

  getSideKeyLabels() {
    const codes = this.keyBindings.side;
    if (Array.isArray(codes) && codes.length === 2) {
      return codes.map(formatKeyCodeLabel);
    }
    return ['L⇧', 'R⇧'];
  }

  ensureAudioContext() {
    if (!this.audioCtx && typeof window !== 'undefined') {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.audioCtx = new AC();
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
  }

  _ensureNoiseBuffer() {
    if (this._noiseBuffer || !this.audioCtx || typeof this.audioCtx.createBuffer !== 'function') {
      return this._noiseBuffer;
    }
    const sr = this.audioCtx.sampleRate || 44100;
    const len = Math.max(1, Math.floor(sr * 0.06));
    const buf = this.audioCtx.createBuffer(1, len, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.012));
    }
    this._noiseBuffer = buf;
    return buf;
  }

  _mountFallbackBlob(blobUrl) {
    if (!this.fallbackAudio || !blobUrl) return;
    if (this.fallbackAudio.src !== blobUrl) {
      this.fallbackAudio.src = blobUrl;
      try {
        this.fallbackAudio.load();
      } catch {}
    }
  }

  async ensureAudioReady(onProgress = null) {
    const rawUrl = this.chart?.audioUrl;
    if (!rawUrl) {
      return { ok: true, mode: 'silent' };
    }
    const resolved = resolveAudioUrl(rawUrl);
    if (!resolved) {
      return { ok: true, mode: 'silent' };
    }

    const report = (info) => {
      try {
        this.onLoadProgress(info);
      } catch {}
      try {
        onProgress?.(info);
      } catch {}
    };

    // 已有匹配的全曲内存缓存时直接秒开
    if (this.loadedAudioUrl === resolved && (this.audioBuffer || this.loadedBlobUrl)) {
      const cached = this.preloader?.getCached?.(resolved);
      this.useFallbackAudio = !this.audioBuffer && Boolean(this.loadedBlobUrl);
      if (this.useFallbackAudio) {
        this._mountFallbackBlob(this.loadedBlobUrl);
      }
      report({
        phase: 'ready',
        percent: 100,
        loadedBytes: cached?.byteLength || 0,
        totalBytes: cached?.byteLength || 0,
        cached: true,
      });
      return { ok: true, cached: true };
    }

    if (this._loadAbort) {
      try {
        this._loadAbort.abort();
      } catch {}
    }
    const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    this._loadAbort = abortCtrl;

    try {
      const entry = await this.preloader.preload(rawUrl, {
        audioCtx: this.audioCtx,
        onProgress: report,
        signal: abortCtrl?.signal,
      });

      // 防止异步下载期间已经切歌
      if (resolveAudioUrl(this.chart?.audioUrl) !== resolved) {
        return { ok: false, aborted: true };
      }

      this.loadedAudioUrl = entry.resolvedUrl || resolved;
      this.audioBuffer = entry.audioBuffer || null;
      this.loadedBlobUrl = entry.blobUrl || '';

      if (this.audioBuffer) {
        this.useFallbackAudio = false;
      } else if (this.loadedBlobUrl) {
        // 解码失败但已全曲缓存为本地内存 Blob，绝不中途拉网络
        this.useFallbackAudio = true;
        this._mountFallbackBlob(this.loadedBlobUrl);
        this.onStatus('音频已全曲缓存，切换本地内存播放模式');
      } else {
        throw new Error('未能生成本地内存音频缓存');
      }
      return { ok: true, entry };
    } catch (err) {
      if (err?.name === 'AbortError') {
        return { ok: false, aborted: true };
      }
      this.audioBuffer = null;
      this.loadedBlobUrl = '';
      this.useFallbackAudio = false;
      const message = err?.message || String(err);
      report({
        phase: 'error',
        percent: 0,
        loadedBytes: 0,
        totalBytes: 0,
        error: err,
        message,
      });
      this.onStatus(`音频加载失败，已中止开局：${message}`);
      return { ok: false, error: err };
    } finally {
      if (this._loadAbort === abortCtrl) {
        this._loadAbort = null;
      }
    }
  }

  async loadAudio(rawUrl) {
    const resolved = resolveAudioUrl(rawUrl);
    if (!resolved) return null;
    if (this.loadedAudioUrl === resolved && this.audioBuffer) return this.audioBuffer;
    this.ensureAudioContext();
    try {
      const entry = await this.preloader.preload(rawUrl, {
        audioCtx: this.audioCtx,
        onProgress: (info) => this.onLoadProgress(info),
      });
      // 防止异步下载期间已经切歌，慢请求覆盖新歌状态
      if (this.chart && resolveAudioUrl(this.chart.audioUrl) !== resolved) {
        return entry?.audioBuffer || null;
      }
      this.loadedAudioUrl = entry.resolvedUrl || resolved;
      this.audioBuffer = entry.audioBuffer || null;
      this.loadedBlobUrl = entry.blobUrl || '';
      if (!this.audioBuffer && this.loadedBlobUrl) {
        this.useFallbackAudio = true;
        this._mountFallbackBlob(this.loadedBlobUrl);
      } else {
        this.useFallbackAudio = false;
      }
      return this.audioBuffer;
    } catch (err) {
      if (this.chart && resolveAudioUrl(this.chart.audioUrl) !== resolved) {
        return null;
      }
      this.audioBuffer = null;
      this.loadedBlobUrl = '';
      this.useFallbackAudio = false;
      this.onLoadProgress({
        phase: 'error',
        percent: 0,
        loadedBytes: 0,
        totalBytes: 0,
        error: err,
        message: err?.message || String(err),
      });
      this.onStatus(`音频预加载失败：${err?.message || err}`);
      return null;
    }
  }

  setChart(chart, preloaded = null) {
    this.stop();
    if (this._loadAbort) {
      try {
        this._loadAbort.abort();
      } catch {}
      this._loadAbort = null;
    }
    this.chart = chart;
    const nextUrl = resolveAudioUrl(chart?.audioUrl);
    if (nextUrl !== this.loadedAudioUrl) {
      this.audioBuffer = null;
      this.loadedBlobUrl = '';
      this.loadedAudioUrl = nextUrl;
      this.useFallbackAudio = false;
      if (this.fallbackAudio) {
        try {
          this.fallbackAudio.pause();
          this.fallbackAudio.removeAttribute('src');
          this.fallbackAudio.load();
        } catch {}
      }
    }

    // 支持直接传 AudioBuffer 或 { audioBuffer, blobUrl, resolvedUrl }
    if (preloaded && nextUrl) {
      const isWrapper =
        typeof preloaded === 'object' &&
        ('audioBuffer' in preloaded || 'blobUrl' in preloaded || 'resolvedUrl' in preloaded);
      if (isWrapper) {
        const matches = !preloaded.resolvedUrl || resolveAudioUrl(preloaded.resolvedUrl) === nextUrl;
        if (matches) {
          if (preloaded.audioBuffer) this.audioBuffer = preloaded.audioBuffer;
          if (preloaded.blobUrl) this.loadedBlobUrl = preloaded.blobUrl;
        }
      } else {
        this.audioBuffer = preloaded;
      }
    } else if (nextUrl && this.preloader) {
      const cached = this.preloader.getCached?.(nextUrl);
      if (cached) {
        this.audioBuffer = cached.audioBuffer || null;
        this.loadedBlobUrl = cached.blobUrl || '';
      }
    }

    this.prepareNoteStates(0);
    this.renderFrame();
    this.emitHud(true);
  }

  prepareNoteStates(fromMs = 0) {
    this.resetStats();
    if (!this.chart) return;
    let units = 0;
    this.notesState = (this.chart.notes || [])
      .filter((n) => (n.type === 'hold' || n.type === 'side_hold' ? n.endMs ?? n.timeMs : n.timeMs) >= fromMs - 100)
      .map((n) => {
        // 彻底去掉 Hold / SideHold 尾判；全部 6 类音符各计 1 个判定单元
        units += 1;
        return {
          ...n,
          headJudged: false,
          headTier: null,
          missed: false,
          holding: false,
          releasedEarly: false,
          tailDone: n.type !== 'hold' && n.type !== 'side_hold',
        };
      });
    this.totalUnits = Math.max(1, units);
  }

  async start(fromMs = 0) {
    if (!this.chart) return false;
    this.stopAudioPlayback();
    this.ensureAudioContext();
    this.startedFromZero = fromMs <= 0;
    this.prepareNoteStates(fromMs);

    const targetChart = this.chart;
    const targetUrl = resolveAudioUrl(targetChart.audioUrl);

    // 强制 100% 全曲内存缓存完成再进入 Lead-in，杜绝中途拉流卡顿
    this.isLoadingAudio = true;
    const ready = await this.ensureAudioReady();
    this.isLoadingAudio = false;

    if (
      !ready.ok ||
      ready.aborted ||
      this.chart !== targetChart ||
      resolveAudioUrl(this.chart?.audioUrl) !== targetUrl
    ) {
      this.running = false;
      this.paused = false;
      return false;
    }

    this.finished = false;
    this.paused = false;
    this.running = true;
    this.audioStarted = false;
    this.startSongMs = fromMs > 0 ? Math.max(0, fromMs - 1000) : -LEAD_IN_MS;
    this.currentSongMs = this.startSongMs;
    this.startCtxTime = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
    this.lastFrameTime = performance.now();

    if (this.startSongMs >= 0) {
      this.beginAudioAt(this.startSongMs);
    }

    this.emitHud(true);
    cancelAnimationFrame(this.rafId);
    this.rafId = requestAnimationFrame((ts) => this.loop(ts));
    return true;
  }

  beginAudioAt(songMs) {
    if (this.audioStarted) return;
    this.audioStarted = true;
    const offsetSec = Math.max(0, songMs / 1000);
    // 统一记录基准时钟，确保静音谱面与 fallback <audio> 结尾收尾段也能持续推进至结算
    this.startSongMs = offsetSec * 1000;
    this.startCtxTime = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
    this._fallbackBaseSongMs = null;
    this._fallbackBasePerfMs = null;
    if (this.audioBuffer && this.audioCtx && !this.useFallbackAudio) {
      try {
        const src = this.audioCtx.createBufferSource();
        src.buffer = this.audioBuffer;
        src.connect(this.audioCtx.destination);
        src.start(0, Math.min(offsetSec, Math.max(0, this.audioBuffer.duration - 0.05)));
        this.bufferSource = src;
        this.startCtxTime = this.audioCtx.currentTime;
        this.startSongMs = offsetSec * 1000;
      } catch {
        this.audioStarted = false;
      }
    } else if (this.fallbackAudio && this.loadedBlobUrl) {
      this._mountFallbackBlob(this.loadedBlobUrl);
      try {
        this.fallbackAudio.currentTime = offsetSec;
      } catch {}
      this._fallbackBaseSongMs = offsetSec * 1000;
      this._fallbackBasePerfMs = performance.now();
      this.fallbackAudio.play?.().catch(() => {});
    }
  }

  stopAudioPlayback() {
    if (this.bufferSource) {
      try {
        this.bufferSource.stop();
        this.bufferSource.disconnect();
      } catch {}
      this.bufferSource = null;
    }
    if (this.fallbackAudio) {
      try {
        this.fallbackAudio.pause();
      } catch {}
    }
    this.audioStarted = false;
    this._fallbackBaseSongMs = null;
    this._fallbackBasePerfMs = null;
  }

  togglePause() {
    if (!this.running || this.finished) return;
    if (!this.paused) {
      this.paused = true;
      this.pausedSongMs = this.currentSongMs;
      this.stopAudioPlayback();
      this.lanePressed.clear();
      this.pointerLanes.clear();
      this.activePointers.clear();
      cancelAnimationFrame(this.rafId);
      this.renderFrame();
      this.onPauseChange(true);
      this.onStatus('已暂停（按 Esc 或点击继续恢复）');
    } else {
      this.paused = false;
      this.ensureAudioContext();
      this.startSongMs = this.pausedSongMs;
      this.startCtxTime = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
      this.audioStarted = false;
      if (this.pausedSongMs >= 0) {
        this.beginAudioAt(this.pausedSongMs);
      }
      this.lastFrameTime = performance.now();
      cancelAnimationFrame(this.rafId);
      this.rafId = requestAnimationFrame((ts) => this.loop(ts));
      this.onPauseChange(false);
      this.onStatus('继续演奏');
    }
  }

  stop() {
    this.running = false;
    this.paused = false;
    this.isLoadingAudio = false;
    cancelAnimationFrame(this.rafId);
    this.stopAudioPlayback();
    this.lanePressed.clear();
    this.pointerLanes.clear();
    this.activePointers.clear();
    this.activeHolds.clear();
  }

  getClockMs() {
    if (!this.running || this.paused) return this.currentSongMs;
    const nowSec = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
    if (!this.audioStarted) {
      const ms = this.startSongMs + (nowSec - this.startCtxTime) * 1000;
      if (ms >= 0) {
        this.beginAudioAt(0);
        return 0;
      }
      return ms;
    }
    if (this.audioBuffer && this.audioCtx && !this.useFallbackAudio) {
      return this.startSongMs + (this.audioCtx.currentTime - this.startCtxTime) * 1000;
    }
    if (this.fallbackAudio && this.loadedBlobUrl && this.useFallbackAudio) {
      if (!this.fallbackAudio.paused && !this.fallbackAudio.ended) {
        const ms = this.fallbackAudio.currentTime * 1000;
        this._fallbackBaseSongMs = ms;
        this._fallbackBasePerfMs = performance.now();
        return ms;
      }
      if (this.fallbackAudio.ended && this._fallbackBaseSongMs !== null && this._fallbackBasePerfMs !== null) {
        return this._fallbackBaseSongMs + (performance.now() - this._fallbackBasePerfMs);
      }
    }
    // 静音谱面（无 audioUrl）或回退音频未开始播放时，使用基准时钟持续推进
    return this.startSongMs + (nowSec - this.startCtxTime) * 1000;
  }

  playHitSound(isSide = false) {
    const rawVol = Number(this.hitVolume);
    const vol = Number.isFinite(rawVol) ? clamp(rawVol, 0, 1) : 0.7;
    if (!this.hitSound || !this.audioCtx || vol <= 0.001) return;
    try {
      const now = this.audioCtx.currentTime;

      // 1) 短促带通滤波噪声瞬态 Click
      const noiseBuf = this._ensureNoiseBuffer();
      if (noiseBuf) {
        const src = this.audioCtx.createBufferSource();
        src.buffer = noiseBuf;
        const filter = this.audioCtx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(isSide ? 1850 : 3400, now);
        filter.Q.setValueAtTime(isSide ? 1.8 : 2.6, now);
        const nGain = this.audioCtx.createGain();
        nGain.gain.setValueAtTime((isSide ? 0.24 : 0.19) * vol, now);
        nGain.gain.exponentialRampToValueAtTime(0.001, now + (isSide ? 0.028 : 0.018));
        src.connect(filter);
        filter.connect(nGain);
        nGain.connect(this.audioCtx.destination);
        src.start(now);
        src.stop(now + 0.035);
      }

      // 2) 音高包络鼓体（主轨清脆正弦鼓点，侧轨厚实三角波+泛音区分）
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = isSide ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(isSide ? 420 : 620, now);
      osc.frequency.exponentialRampToValueAtTime(isSide ? 125 : 165, now + (isSide ? 0.072 : 0.048));
      gain.gain.setValueAtTime((isSide ? 0.22 : 0.16) * vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (isSide ? 0.08 : 0.055));
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.085);

      if (isSide) {
        const ping = this.audioCtx.createOscillator();
        const pGain = this.audioCtx.createGain();
        ping.type = 'triangle';
        ping.frequency.setValueAtTime(980, now);
        ping.frequency.exponentialRampToValueAtTime(480, now + 0.045);
        pGain.gain.setValueAtTime(0.09 * vol, now);
        pGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
        ping.connect(pGain);
        pGain.connect(this.audioCtx.destination);
        ping.start(now);
        ping.stop(now + 0.055);
      }
    } catch {}
  }

  playCatchSound() {
    const rawVol = Number(this.hitVolume);
    const vol = Number.isFinite(rawVol) ? clamp(rawVol, 0, 1) : 0.7;
    if (!this.hitSound || !this.audioCtx || vol <= 0.001) return;
    try {
      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(980, now);
      osc.frequency.exponentialRampToValueAtTime(1640, now + 0.045);
      gain.gain.setValueAtTime(0.11 * vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.06);
    } catch {}
  }

  playCriticalSound(isSide = false) {
    const rawVol = Number(this.hitVolume);
    const vol = Number.isFinite(rawVol) ? clamp(rawVol, 0, 1) : 0.7;
    if (!this.hitSound || !this.audioCtx || vol <= 0.001) return;
    this.playHitSound(isSide);
    try {
      const now = this.audioCtx.currentTime;
      // 华丽双音和弦叠加（纯五度明亮金属泛音）
      const freqs = isSide ? [587.33, 880] : [783.99, 1174.66];
      for (const f of freqs) {
        const osc = this.audioCtx.createOscillator();
        const gain = this.audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now);
        osc.frequency.exponentialRampToValueAtTime(f * 1.03, now + 0.09);
        gain.gain.setValueAtTime(0.12 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
        osc.connect(gain);
        gain.connect(this.audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.13);
      }
    } catch {}
  }

  activateFever() {
    if (this.feverGauge < 100 || this.feverMult >= 5) return;
    this.feverMult = Math.min(5, this.feverMult + 1);
    this.feverGauge = 0;
    this.feverActiveMsLeft = 10000;
  }

  applyJudgment(tier, diffMs, note, isSideMiss = false) {
    this.judgedUnits++;
    this.accSum += tier.value;

    const now = performance.now();

    if (isSideMiss) {
      // DJMax Respect V 规则：侧轨漏按只扣准确率（Rate/Score），不断 Combo
      this.counts.sideMiss++;
      this.judgePop = {
        text: 'SIDE MISS',
        color: '#f4a261',
        diffText: '',
        diffColor: '#eef3e6',
        born: now,
      };
      return;
    }

    this.counts[tier.key]++;
    if (tier.breaksCombo) {
      this.combo = 0;
      this.comboPulse = 0;
      this.feverMult = 1;
      this.feverGauge = 0;
      this.feverActiveMsLeft = 0;
    } else {
      const inc = Math.max(1, this.feverMult);
      this.combo += inc;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.comboPulse = this.reducedMotion ? 0.15 : 1.0;
      const isCritical = note?.type === 'critical';
      const feverBase = tier.value >= 0.9 ? 4.2 : 2.1;
      this.feverGauge = Math.min(100, this.feverGauge + feverBase * (isCritical ? 2.2 : 1));
      if (this.autoFever && this.feverGauge >= 100) {
        this.activateFever();
      }
      if (isCritical) {
        this.spawnParticles(note, '#f59e0b', this.reducedMotion ? 5 : 14);
        this.spawnParticles(note, '#fef3c7', this.reducedMotion ? 2 : 6);
        this.spawnHitFlare(note, '#f59e0b', true);
      } else {
        this.spawnParticles(note, tier.color, this.reducedMotion ? 3 : 9);
        this.spawnHitFlare(note, tier.color, false);
      }
    }

    let diffText = '';
    let diffColor = '#eef3e6';
    if (typeof diffMs === 'number' && !tier.breaksCombo) {
      const rounded = Math.round(diffMs);
      this.lastErrorMs = rounded;
      this.errorHistory.push({ ms: rounded, born: now, color: rounded < 0 ? '#64d2ff' : rounded > 0 ? '#ff9e64' : '#ffe58f' });
      if (this.errorHistory.length > 14) this.errorHistory.shift();

      if (rounded < 0) {
        diffText = `FAST ${rounded}ms`;
        diffColor = '#64d2ff';
      } else if (rounded > 0) {
        diffText = `SLOW +${rounded}ms`;
        diffColor = '#ff9e64';
      } else {
        diffText = 'EXACT 0ms';
        diffColor = '#ffe58f';
      }
    }

    this.judgePop = {
      text: tier.label,
      color: tier.color,
      diffText,
      diffColor,
      born: now,
    };
  }

  matchTier(absMs, isCritical = false) {
    if (isCritical && absMs <= 48) {
      return { maxAbs: 48, label: 'CRITICAL!', key: 'j100', value: 1.0, color: '#fbbf24', breaksCombo: false };
    }
    for (const tier of JUDGE_TIERS) {
      if (absMs <= tier.maxAbs) return tier;
    }
    return { maxAbs: Infinity, label: 'BREAK', key: 'brk', value: 0, color: '#e06c75', breaksCombo: true };
  }

  handleLanePress(lane) {
    this.lanePressed.add(lane);
    this.laneFlash.set(lane, 1.0);
    if (!this.running || this.paused || !this.chart) return;

    // 实时亚帧级判定时钟：直接读取 liveMs，不使用上一帧缓存的 this.currentSongMs
    const liveMs = this.getClockMs();
    const judgeTime = liveMs - this.userOffsetMs;

    // 匹配待判音符（catch 支持 ±130ms，其余支持 ±165ms）
    let bestNote = null;
    let bestAbs = Infinity;
    let bestDiff = 0;

    for (const n of this.notesState) {
      if (n.headJudged || n.missed || n.lane !== lane) continue;
      const diff = judgeTime - n.timeMs;
      const abs = Math.abs(diff);
      const maxWin = n.type === 'catch' ? 130 : JUDGE_WINDOW_MAX_MS;
      if (abs <= maxWin && abs < bestAbs) {
        bestAbs = abs;
        bestDiff = diff;
        bestNote = n;
      }
    }

    if (!bestNote) return;
    const isSideLane = lane === 'L' || lane === 'R';
    bestNote.headJudged = true;

    if (bestNote.type === 'catch') {
      this.playCatchSound();
      const catchTier = { maxAbs: 130, label: 'MAX 100%', key: 'j100', value: 1.0, color: '#34d399', breaksCombo: false };
      this.applyJudgment(catchTier, bestDiff, bestNote, false);
      return;
    }

    if (bestNote.type === 'critical') {
      this.playCriticalSound(isSideLane);
    } else {
      this.playHitSound(bestNote.type === 'side' || bestNote.type === 'side_hold' || isSideLane);
    }

    const tier = this.matchTier(bestAbs, bestNote.type === 'critical');
    this.applyJudgment(tier, bestDiff, bestNote, false);

    if (bestNote.type === 'hold' || bestNote.type === 'side_hold') {
      if (!tier.breaksCombo) {
        bestNote.headTier = { key: tier.key, value: tier.value };
        bestNote.holding = true;
        this.activeHolds.set(lane, bestNote);
      } else {
        // 起按已 BREAK：直接完结，绝不再追加第二次 BREAK
        bestNote.tailDone = true;
      }
    }
  }

  penalizeHoldEarlyRelease(hold) {
    if (!hold || hold.tailDone || hold.releasedEarly) return;
    hold.releasedEarly = true;
    hold.tailDone = true;
    hold.holding = false;

    // 回退头部判定，保证每颗音符始终只占 1 个判定单元（sum(counts) === judgedUnits <= totalUnits）
    if (hold.headTier) {
      this.accSum = Math.max(0, this.accSum - hold.headTier.value);
      if (this.counts[hold.headTier.key] > 0) this.counts[hold.headTier.key]--;
    }

    const isSide = hold.type === 'side_hold' || hold.lane === 'L' || hold.lane === 'R';
    if (isSide) {
      this.counts.sideMiss++;
      this.judgePop = {
        text: 'SIDE MISS',
        color: '#f4a261',
        diffText: '松手过早',
        diffColor: '#ffd4a3',
        born: performance.now(),
      };
    } else {
      this.counts.brk++;
      this.combo = 0;
      this.comboPulse = 0;
      this.feverMult = 1;
      this.feverGauge = 0;
      this.feverActiveMsLeft = 0;
      this.judgePop = {
        text: 'BREAK',
        color: '#e06c75',
        diffText: '提前松手',
        diffColor: '#ffb3bd',
        born: performance.now(),
      };
    }
  }

  handleLaneRelease(lane) {
    this.lanePressed.delete(lane);
    if (!this.running || this.paused) return;
    const hold = this.activeHolds.get(lane);
    if (!hold) return;
    this.activeHolds.delete(lane);
    hold.holding = false;
    if (!hold.tailDone) {
      const judgeTime = this.getClockMs() - this.userOffsetMs;
      if (judgeTime >= hold.endMs - HOLD_TAIL_FORGIVENESS_MS) {
        hold.tailDone = true;
      } else {
        this.penalizeHoldEarlyRelease(hold);
      }
    }
  }

  laneFromKeyCode(code) {
    if (!this.chart) return null;
    const side = this.keyBindings.side || DEFAULT_KEY_CODES_SIDE;
    if (code === side[0]) return 'L';
    if (code === side[1]) return 'R';
    const mode = this.chart.mode === '6B' ? '6B' : '4B';
    const map = this.keyBindings[mode] || (mode === '6B' ? DEFAULT_KEY_CODES_6B : DEFAULT_KEY_CODES_4B);
    const idx = map.indexOf(code);
    return idx >= 0 ? idx : null;
  }

  getEffectivePxPerMs(geo) {
    if (!geo?.isM8) {
      return BASE_PIXELS_PER_MS * this.speed;
    }
    const trackSpan = Math.max(200, geo.judgeY - (geo.top || 0));
    return BASE_PIXELS_PER_MS * this.speed * (trackSpan / PC_REF_JUDGE_Y);
  }

  computePerspectiveConfig(stageW, stageH) {
    const safeW = Math.max(1, Number(stageW) || 1);
    const safeH = Math.max(1, Number(stageH) || 1);
    const { insetBottom } = this._readSafeInsets();
    const flatBottom = Math.min(safeH * 0.24, Math.max(46, Math.min(76, safeH * 0.13)) + insetBottom);
    const isActive =
      this.chart?.mode === 'M8' &&
      safeW > safeH &&
      Number(this.perspectiveTilt) > 0.5;

    if (!isActive) {
      return {
        active: false,
        stageW: safeW,
        stageH: safeH,
        planeW: safeW,
        planeH: safeH,
        tiltDeg: 0,
        d: 0,
        cos: 1,
        sin: 0,
        horizonScreenY: 0,
        judgeScreenY: safeH - flatBottom,
        bottomMargin: flatBottom,
        cssTransform: 'none',
        matrix: null,
      };
    }

    const tiltDeg = clamp(Number(this.perspectiveTilt) || 0, 0, 52);
    const theta = (tiltDeg * Math.PI) / 180;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const d = Math.max(420, safeH * 1.65);
    const targetProjH = safeH * 0.88;
    const denom = d * cos - targetProjH * sin;
    const rawPlaneH = denom > d * 0.24 ? (targetProjH * d) / denom : safeH * 2.6;
    const planeH = Math.round(clamp(rawPlaneH, safeH, Math.min(safeH * 2.8, 1280)));
    const actualProjH = (d * planeH * cos) / (d + planeH * sin);
    const horizonScreenY = Math.max(0, safeH - actualProjH);
    const bottomMargin = Math.min(safeH * 0.24, Math.max(46, Math.min(72, safeH * 0.135)) + insetBottom);
    const judgeProjUp = (d * bottomMargin * cos) / (d + bottomMargin * sin);
    const judgeScreenY = safeH - judgeProjUp;
    const matrix = [
      1, 0, 0, 0,
      0, cos, sin, -sin / d,
      0, -sin, cos, -cos / d,
      0, 0, 0, 1,
    ];
    const cssTransform = `matrix3d(${matrix.map((v) => Number(v.toFixed(6))).join(',')})`;

    return {
      active: true,
      stageW: safeW,
      stageH: safeH,
      planeW: safeW,
      planeH,
      tiltDeg,
      d,
      cos,
      sin,
      horizonScreenY,
      judgeScreenY,
      bottomMargin,
      cssTransform,
      matrix,
    };
  }

  projectPlanePointToStage(xPlane, yPlane, persp = this._persp) {
    if (!persp?.active) return { x: xPlane, y: yPlane };
    const X = xPlane - persp.planeW * 0.5;
    const Y = yPlane - persp.planeH;
    const wc = 1 - (Y * persp.sin) / persp.d;
    return {
      x: persp.stageW * 0.5 + X / wc,
      y: persp.stageH + (Y * persp.cos) / wc,
    };
  }

  mapStagePointToPlane(sx, sy, persp = this._persp) {
    if (!persp?.active) return { x: sx, y: sy };
    const clampedSy = clamp(sy, persp.horizonScreenY + 4, persp.judgeScreenY);
    const Xs = sx - persp.stageW * 0.5;
    const Ys = clampedSy - persp.stageH;
    const invDenom = Math.max(1e-3, persp.d * persp.cos + Ys * persp.sin);
    const yPlane = persp.planeH + (persp.d * Ys) / invDenom;
    const wc = (persp.d * persp.cos) / invDenom;
    const xPlane = persp.planeW * 0.5 + Xs * wc;
    return { x: xPlane, y: yPlane };
  }

  applyPerspectiveCanvasStyle(persp) {
    if (!this.canvas?.style) return;
    if (persp?.active) {
      this.canvas.classList?.add?.('is-perspective-3d');
      this.canvas.style.height = `${persp.planeH}px`;
      this.canvas.style.transform = persp.cssTransform;
    } else {
      this.canvas.classList?.remove?.('is-perspective-3d');
      this.canvas.style.height = '';
      this.canvas.style.transform = '';
    }
  }

  _getStageRect() {
    const el = this.stageEl || this.canvas?.parentElement || this.canvas;
    return el?.getBoundingClientRect?.() || null;
  }

  bindEvents() {
    if (!this.canvas || this._eventsBound) return;
    if (!this.ctx) this.ctx = this.canvas.getContext('2d');
    if (this.hudCanvas && !this.hudCtx) this.hudCtx = this.hudCanvas.getContext('2d');
    this._eventsBound = true;
    this._pointerTarget = this.stageEl || this.canvas;

    this._onKeyDown = (e) => {
      if (!this.running) return;
      // 模态对话框或输入控件获得焦点时不拦截按键，防止误触重开/解除暂停/吞字符
      if (typeof document !== 'undefined' && document.querySelector?.('dialog[open]')) return;
      const target = e.target;
      if (target) {
        const tag = String(target.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }
      if (e.code === 'Escape') {
        e.preventDefault();
        this.togglePause();
        return;
      }
      if (e.code === 'KeyR' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this.start(0);
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!this.autoFever && !this.paused) this.activateFever();
        return;
      }
      if (e.repeat) return;
      const lane = this.laneFromKeyCode(e.code);
      if (lane !== null) {
        e.preventDefault();
        this.handleLanePress(lane);
      }
    };

    this._onKeyUp = (e) => {
      const lane = this.laneFromKeyCode(e.code);
      if (lane !== null) {
        this.handleLaneRelease(lane);
      }
    };

    this._onPointerDown = (e) => {
      if (!this.running || this.paused || !this.chart) return;
      if (e.target && e.target !== this.canvas && e.target !== this.stageEl) {
        if (e.target.closest?.('.mobile-play-hud, .mobile-pause-sheet, .play-overlay, button, input, label, select, a')) {
          return;
        }
        return;
      }
      const stageRect = this._getStageRect();
      if (!stageRect || stageRect.width < 10 || stageRect.height < 10) return;
      const sx = e.clientX - stageRect.left;
      const sy = e.clientY - stageRect.top;
      const persp = this.computePerspectiveConfig(stageRect.width, stageRect.height);
      const { x, y } = this.mapStagePointToPlane(sx, sy, persp);
      const geo = this.getTrackGeometry(persp.planeW, persp.planeH, persp);

      if (geo.isM8) {
        const laneFloat = (x - geo.left) / geo.laneW;
        if (laneFloat < -0.9 || laneFloat > geo.laneCount + 0.9) return;
        e.preventDefault?.();
        try {
          this._pointerTarget?.setPointerCapture?.(e.pointerId);
        } catch {}
        const clampedLane = clamp(Math.floor(laneFloat), 0, geo.laneCount - 1);
        this.activePointers.set(e.pointerId, {
          x,
          y,
          lane: clampedLane,
          laneFloat,
          time: performance.now(),
        });
        this.handleM8PointerDown(e.pointerId, laneFloat);
        return;
      }

      if (x < geo.outerLeft || x > geo.outerRight) return;
      let lane = null;
      if (x >= geo.sideLeftX && x < geo.left) {
        lane = 'L';
      } else if (x > geo.right && x <= geo.sideRightX + geo.sideW) {
        lane = 'R';
      } else if (x >= geo.left && x <= geo.right) {
        const laneIdx = Math.floor((x - geo.left) / geo.laneW);
        if (laneIdx >= 0 && laneIdx < geo.laneCount) {
          lane = laneIdx;
        }
      }
      if (lane === null) return;
      e.preventDefault?.();
      try {
        this._pointerTarget?.setPointerCapture?.(e.pointerId);
      } catch {}
      this.pointerLanes.set(e.pointerId, lane);
      this.activePointers.set(e.pointerId, {
        x,
        y,
        lane,
        laneFloat: typeof lane === 'number' ? lane + 0.5 : 0,
        time: performance.now(),
      });
      this.handleLanePress(lane);
    };

    this._onPointerMove = (e) => {
      if (!this.running || this.paused || !this.chart) return;
      const ptr = this.activePointers.get(e.pointerId);
      if (!ptr) return;
      const stageRect = this._getStageRect();
      if (!stageRect || stageRect.width < 10 || stageRect.height < 10) return;
      const sx = e.clientX - stageRect.left;
      const sy = e.clientY - stageRect.top;
      const persp = this.computePerspectiveConfig(stageRect.width, stageRect.height);
      const { x, y } = this.mapStagePointToPlane(sx, sy, persp);
      const geo = this.getTrackGeometry(persp.planeW, persp.planeH, persp);
      ptr.x = x;
      ptr.y = y;
      ptr.time = performance.now();
      if (geo.isM8) {
        const laneFloat = (x - geo.left) / geo.laneW;
        ptr.laneFloat = laneFloat;
        ptr.lane = clamp(Math.floor(laneFloat), 0, geo.laneCount - 1);
        this.laneFlash.set(ptr.lane, Math.max(this.laneFlash.get(ptr.lane) || 0, 0.35));
        this.checkM8CatchSweep();
      }
    };

    this._onPointerUp = (e) => {
      this.activePointers.delete(e.pointerId);
      if (this.chart?.mode === 'M8') {
        this.handleM8PointerUp(e.pointerId);
        return;
      }
      const lane = this.pointerLanes.get(e.pointerId);
      if (lane === undefined) return;
      this.pointerLanes.delete(e.pointerId);
      // 多指触控：只有当没有其他手指仍按着同一轨道时才释放
      for (const otherLane of this.pointerLanes.values()) {
        if (otherLane === lane) return;
      }
      this.handleLaneRelease(lane);
    };

    this._onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden && this.running && !this.paused) {
        this.togglePause();
      }
    };

    this._onResize = () => this.renderFrame();
    this._onOrientation = () => {
      if (this._orientTimer) clearTimeout(this._orientTimer);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => this.renderFrame());
      }
      this._orientTimer = setTimeout(() => this.renderFrame(), 120);
    };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('resize', this._onResize);
    window.visualViewport?.addEventListener?.('resize', this._onResize);
    window.addEventListener('orientationchange', this._onOrientation);
    document.addEventListener('visibilitychange', this._onVisibility);
    this._pointerTarget.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
  }

  handleM8PointerDown(pointerId, laneFloat) {
    if (!this.running || this.paused || !this.chart) return;
    const hitLane = clamp(Math.floor(laneFloat), 0, 7);
    this.laneFlash.set(hitLane, 1.0);

    const liveMs = this.getClockMs();
    const judgeTime = liveMs - this.userOffsetMs;

    let bestNote = null;
    let bestAbs = Infinity;
    let bestDiff = 0;
    let bestDist = Infinity;

    for (const n of this.notesState) {
      if (n.headJudged || n.missed) continue;
      const span = Math.max(1, Number(n.span) || 1);
      // 对称 ±0.85 轨宽容差吸附（修复右边界热区缺失 Bug）
      if (laneFloat < n.lane - 0.85 || laneFloat > n.lane + span + 0.85) continue;
      const diff = judgeTime - n.timeMs;
      const abs = Math.abs(diff);
      const maxWin = n.type === 'catch' ? 130 : JUDGE_WINDOW_MAX_MS;
      if (abs > maxWin) continue;
      const center = n.lane + span * 0.5;
      const dist = Math.abs(laneFloat - center);
      if (abs < bestAbs - 12 || (Math.abs(abs - bestAbs) <= 12 && dist < bestDist)) {
        bestAbs = abs;
        bestDiff = diff;
        bestDist = dist;
        bestNote = n;
      }
    }

    if (!bestNote) return;
    bestNote.headJudged = true;

    if (bestNote.type === 'catch') {
      this.playCatchSound();
      const catchTier = { maxAbs: 130, label: 'MAX 100%', key: 'j100', value: 1.0, color: '#34d399', breaksCombo: false };
      this.applyJudgment(catchTier, bestDiff, bestNote, false);
      return;
    }

    if (bestNote.type === 'critical') {
      this.playCriticalSound(false);
    } else {
      this.playHitSound(false);
    }

    const tier = this.matchTier(bestAbs, bestNote.type === 'critical');
    this.applyJudgment(tier, bestDiff, bestNote, false);

    if (bestNote.type === 'hold') {
      if (!tier.breaksCombo) {
        bestNote.headTier = { key: tier.key, value: tier.value };
        bestNote.holding = true;
        bestNote.pointerId = pointerId;
        this.activeHolds.set(bestNote.id, bestNote);
      } else {
        bestNote.tailDone = true;
      }
    }
  }

  handleM8PointerUp(pointerId) {
    const canJudge = this.running && !this.paused;
    const judgeTime = canJudge ? this.getClockMs() - this.userOffsetMs : 0;
    for (const [key, hold] of [...this.activeHolds.entries()]) {
      if (hold && hold.pointerId === pointerId) {
        this.activeHolds.delete(key);
        hold.holding = false;
        hold.pointerId = null;
        if (canJudge && !hold.tailDone) {
          if (judgeTime >= hold.endMs - HOLD_TAIL_FORGIVENESS_MS) {
            hold.tailDone = true;
          } else {
            this.penalizeHoldEarlyRelease(hold);
          }
        }
      }
    }
  }

  checkM8CatchSweep() {
    if (!this.running || this.paused || !this.chart || this.chart.mode !== 'M8') return;
    if (this.activePointers.size === 0) return;
    const judgeTime = this.getClockMs() - this.userOffsetMs;
    for (const n of this.notesState) {
      if (n.type !== 'catch' || n.headJudged || n.missed) continue;
      if (judgeTime < n.timeMs - 50 || judgeTime > n.timeMs + 75) continue;
      const span = Math.max(1, Number(n.span) || 1);
      const centerLane = n.lane + span * 0.5;
      const reach = span * 0.5 + 0.95;
      let hit = false;
      for (const ptr of this.activePointers.values()) {
        if (Math.abs(ptr.laneFloat - centerLane) <= reach) {
          hit = true;
          break;
        }
      }
      if (hit) {
        n.headJudged = true;
        this.playCatchSound();
        const catchTier = { maxAbs: 75, label: 'MAX 100%', key: 'j100', value: 1.0, color: '#34d399', breaksCombo: false };
        this.applyJudgment(catchTier, judgeTime - n.timeMs, n, false);
      }
    }
  }

  destroy() {
    this.stop();
    if (this._orientTimer) {
      clearTimeout(this._orientTimer);
      this._orientTimer = 0;
    }
    if (this._loadAbort) {
      try {
        this._loadAbort.abort();
      } catch {}
      this._loadAbort = null;
    }
    if (this._ownsPreloader && this.preloader) {
      this.preloader.dispose();
    }
    if (this._eventsBound) {
      window.removeEventListener('keydown', this._onKeyDown);
      window.removeEventListener('keyup', this._onKeyUp);
      window.removeEventListener('resize', this._onResize);
      window.visualViewport?.removeEventListener?.('resize', this._onResize);
      window.removeEventListener('orientationchange', this._onOrientation);
      document.removeEventListener('visibilitychange', this._onVisibility);
      (this._pointerTarget || this.canvas)?.removeEventListener('pointerdown', this._onPointerDown);
      this._pointerTarget = null;
      window.removeEventListener('pointermove', this._onPointerMove);
      window.removeEventListener('pointerup', this._onPointerUp);
      window.removeEventListener('pointercancel', this._onPointerUp);
      this._eventsBound = false;
    }
  }

  _readSafeInsets() {
    let insetX = 0;
    let insetBottom = 0;
    try {
      if (typeof document !== 'undefined' && typeof getComputedStyle === 'function' && document.documentElement) {
        const cs = getComputedStyle(document.documentElement);
        const l = parseFloat(cs.getPropertyValue('--safe-left') || cs.paddingLeft) || 0;
        const r = parseFloat(cs.getPropertyValue('--safe-right') || cs.paddingRight) || 0;
        const b = parseFloat(cs.getPropertyValue('--safe-bottom') || cs.paddingBottom) || 0;
        insetX = Math.max(0, l + r);
        insetBottom = Math.max(0, b);
      }
    } catch {}
    return { insetX, insetBottom };
  }

  getTrackGeometry(cssW, cssH, persp = null) {
    const isM8 = this.chart?.mode === 'M8';
    if (isM8) {
      const laneCount = 8;
      const { insetX, insetBottom } = this._readSafeInsets();
      const stageH = persp?.stageH || cssH;
      const isPortrait = stageH > cssW;
      const safeW = Math.max(240, cssW - (isPortrait ? 0 : insetX));
      const width = isPortrait
        ? Math.min(cssW, cssW * 0.96)
        : Math.min(safeW, Math.max(safeW * 0.80, Math.min(safeW * 0.94, stageH * 2.25)));
      const laneW = width / laneCount;
      const left = (cssW - width) / 2;
      const right = left + width;
      const baseBottom = Math.max(46, Math.min(76, stageH * 0.13));
      const bottomMargin = persp?.active
        ? persp.bottomMargin
        : Math.min(cssH * 0.24, baseBottom + insetBottom);
      const judgeY = cssH - bottomMargin;
      return {
        laneCount,
        laneW,
        sideW: 0,
        sideGap: 0,
        width,
        left,
        right,
        sideLeftX: left,
        sideRightX: right,
        outerLeft: left,
        outerRight: right,
        outerWidth: width,
        top: 0,
        judgeY,
        isM8: true,
      };
    }
    const laneCount = laneCountForMode(this.chart?.mode || '4B');
    const laneW = Math.min(86, Math.max(50, Math.floor((cssW * 0.44) / (laneCount + 1.45))));
    const sideW = Math.max(38, Math.round(laneW * 0.72));
    const sideGap = 6;
    const width = laneW * laneCount;
    const left = (cssW - width) / 2;
    const right = left + width;
    const sideLeftX = left - sideGap - sideW;
    const sideRightX = right + sideGap;
    const outerLeft = sideLeftX;
    const outerRight = sideRightX + sideW;
    const outerWidth = outerRight - outerLeft;
    const top = 0;
    const bottomDeckH = Math.max(122, Math.min(156, cssH * 0.20));
    const judgeY = cssH - bottomDeckH;
    return {
      laneCount,
      laneW,
      sideW,
      sideGap,
      width,
      left,
      right,
      sideLeftX,
      sideRightX,
      outerLeft,
      outerRight,
      outerWidth,
      top,
      judgeY,
      bottomDeckH,
      isM8: false,
    };
  }

  _laneCenterX(laneOrNote, geo) {
    if (laneOrNote && typeof laneOrNote === 'object') {
      if (geo.isM8 && typeof laneOrNote.lane === 'number') {
        const span = Math.max(1, Number(laneOrNote.span) || 1);
        return geo.left + (laneOrNote.lane + span * 0.5) * geo.laneW;
      }
      return this._laneCenterX(laneOrNote.lane, geo);
    }
    if (laneOrNote === 'L') return geo.sideLeftX + geo.sideW * 0.5;
    if (laneOrNote === 'R') return geo.sideRightX + geo.sideW * 0.5;
    return geo.left + (Number(laneOrNote) + 0.5) * geo.laneW;
  }

  spawnParticles(laneOrNote, color, count = 8) {
    if (!this.canvas) return;
    const rect = this._getStageRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;
    const persp = this.computePerspectiveConfig(rect.width, rect.height);
    const geo = this.getTrackGeometry(persp.planeW, persp.planeH, persp);
    const cx = this._laneCenterX(laneOrNote, geo);
    const lane = laneOrNote && typeof laneOrNote === 'object' ? laneOrNote.lane : laneOrNote;
    const span = laneOrNote && typeof laneOrNote === 'object' && geo.isM8 ? Math.max(1, Number(laneOrNote.span) || 1) : 1;

    for (let i = 0; i < count; i++) {
      const ang = -Math.PI * (0.08 + Math.random() * 0.84);
      const spd = 75 + Math.random() * 155;
      this.particles.push({
        x: cx + (Math.random() - 0.5) * (lane === 'L' || lane === 'R' ? geo.sideW * 0.45 : geo.laneW * span * 0.42),
        y: geo.judgeY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.32 + Math.random() * 0.08,
        maxLife: 0.4,
        size: 4 + Math.random() * 3,
        color,
      });
    }
  }

  spawnHitFlare(laneOrNote, color, isDouble = false) {
    if (!this.canvas) return;
    const rect = this._getStageRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;
    const persp = this.computePerspectiveConfig(rect.width, rect.height);
    const geo = this.getTrackGeometry(persp.planeW, persp.planeH, persp);
    const cx = this._laneCenterX(laneOrNote, geo);
    const lane = laneOrNote && typeof laneOrNote === 'object' ? laneOrNote.lane : laneOrNote;
    const span = laneOrNote && typeof laneOrNote === 'object' && geo.isM8 ? Math.max(1, Number(laneOrNote.span) || 1) : 1;
    const isSide = lane === 'L' || lane === 'R';
    this.hitFlares.push({
      x: cx,
      y: geo.judgeY,
      color,
      double: isDouble,
      life: this.reducedMotion ? 0.16 : isDouble ? 0.36 : 0.28,
      maxLife: this.reducedMotion ? 0.16 : isDouble ? 0.36 : 0.28,
      maxSize: (isSide ? geo.sideW * 0.92 : geo.laneW * Math.min(2, span) * 0.78) * (isDouble ? 1.25 : 1),
    });
  }

  sectionLabelAt(ms) {
    for (const s of this.chart?.sections || []) {
      if (ms >= s.startMs && ms < s.endMs) return s.label.toUpperCase();
    }
    return '—';
  }

  computeMetrics() {
    const rate = this.judgedUnits > 0 ? (this.accSum / this.judgedUnits) * 100 : 100;
    const score = Math.round((this.accSum / Math.max(1, this.totalUnits)) * 1_000_000);
    let grade = 'C';
    if (rate >= 97) grade = 'S';
    else if (rate >= 90) grade = 'A';
    else if (rate >= 80) grade = 'B';
    return { rate, score, grade };
  }

  emitHud(force = false) {
    const now = performance.now();
    if (!force && now - this.lastHudPush < 55) return;
    this.lastHudPush = now;
    const { rate, score, grade } = this.computeMetrics();
    this.onHud({
      score,
      rate,
      grade,
      combo: this.combo,
      maxCombo: this.maxCombo,
      feverMult: this.feverMult,
      feverGauge: this.feverGauge,
      section: this.sectionLabelAt(this.currentSongMs),
      counts: { ...this.counts },
    });
  }

  updateGameplay(dtSec) {
    const judgeTime = this.currentSongMs - this.userOffsetMs;

    if (this.feverActiveMsLeft > 0) {
      this.feverActiveMsLeft -= dtSec * 1000;
      if (this.feverActiveMsLeft <= 0 && this.feverMult > 1) {
        this.feverMult = 1;
      }
    }

    // 处理漏判（Miss / Side Miss，Hold 漏判也只判 1 次 BREAK）与 Hold 平滑完结（绝不调用 applyJudgment）
    this._holdParticleAcc += dtSec;
    const emitHoldSpark = this._holdParticleAcc >= (this.reducedMotion ? 0.14 : 0.045);
    if (emitHoldSpark) this._holdParticleAcc = 0;

    const isM8 = this.chart?.mode === 'M8';
    for (const n of this.notesState) {
      // catch（滑键/接音）：仅移动端 M8 启用横滑接音；PC 模式已取消滑键
      if (n.type === 'catch' && !n.headJudged && !n.missed) {
        if (!isM8) {
          n.headJudged = true;
          continue;
        }
        let caught = false;
        if (judgeTime >= n.timeMs - 50 && judgeTime <= n.timeMs + 75) {
          const span = Math.max(1, Number(n.span) || 1);
          const centerLane = n.lane + span * 0.5;
          const reach = span * 0.5 + 0.95;
          for (const ptr of this.activePointers.values()) {
            if (Math.abs(ptr.laneFloat - centerLane) <= reach) {
              caught = true;
              break;
            }
          }
        }
        if (caught) {
          n.headJudged = true;
          this.playCatchSound();
          const catchTier = { maxAbs: 75, label: 'MAX 100%', key: 'j100', value: 1.0, color: '#34d399', breaksCombo: false };
          this.applyJudgment(catchTier, judgeTime - n.timeMs, n, false);
          continue;
        }
        if (judgeTime - n.timeMs > 95) {
          n.missed = true;
          this.applyJudgment(
            { key: 'brk', label: 'BREAK', value: 0, color: '#e06c75', breaksCombo: true },
            null,
            n,
            false
          );
        }
        continue;
      }

      if (!n.headJudged && !n.missed && judgeTime - n.timeMs > JUDGE_WINDOW_MAX_MS) {
        n.missed = true;
        const isSideMiss = n.type === 'side' || n.type === 'side_hold' || n.lane === 'L' || n.lane === 'R';
        if (isSideMiss) {
          this.applyJudgment({ key: 'sideMiss', value: 0, breaksCombo: false }, null, n, true);
        } else {
          this.applyJudgment(
            { key: 'brk', label: 'BREAK', value: 0, color: '#e06c75', breaksCombo: true },
            null,
            n,
            false
          );
        }
        if (n.type === 'hold' || n.type === 'side_hold') {
          n.tailDone = true;
        }
      } else if ((n.type === 'hold' || n.type === 'side_hold') && n.headJudged && !n.tailDone) {
        if (n.holding) {
          if (emitHoldSpark) {
            this.spawnParticles(n, n.type === 'side_hold' ? '#fbbf24' : '#72f0dc', this.reducedMotion ? 1 : 2);
          }
          if (judgeTime >= n.endMs) {
            n.tailDone = true;
            n.holding = false;
            this.activeHolds.delete(isM8 ? n.id : n.lane);
            // 尾端平滑完结：零扣分、不调用 applyJudgment
          }
        } else if (judgeTime >= n.endMs) {
          n.tailDone = true;
        }
      }
    }

    // 更新按键光束衰减
    for (const [lane, alpha] of this.laneFlash.entries()) {
      const next = alpha - dtSec * (this.reducedMotion ? 6.0 : 4.5);
      if (next <= 0) this.laneFlash.delete(lane);
      else this.laneFlash.set(lane, next);
    }

    // Combo 弹性缩放衰减
    if (this.comboPulse > 0) {
      this.comboPulse = Math.max(0, this.comboPulse - dtSec * 5.2);
    }

    // 菱形光波衰减
    for (let i = this.hitFlares.length - 1; i >= 0; i--) {
      const f = this.hitFlares[i];
      f.life -= dtSec;
      if (f.life <= 0) this.hitFlares.splice(i, 1);
    }

    // 更新打击粒子
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dtSec;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.vy += 260 * dtSec;
      if (p.life <= 0) this.particles.splice(i, 1);
    }

    // 清理过期误差刻度
    const now = performance.now();
    while (this.errorHistory.length > 0 && now - this.errorHistory[0].born > 3600) {
      this.errorHistory.shift();
    }

    // 检测曲目结束
    const endMs = (this.chart?.durationMs || 180000) + 1200;
    if (this.currentSongMs >= endMs) {
      this.finishSong();
    }
  }

  finishSong() {
    this.finished = true;
    this.running = false;
    cancelAnimationFrame(this.rafId);
    this.stopAudioPlayback();
    this.emitHud(true);
    const { rate, score, grade } = this.computeMetrics();
    const isPerfect =
      this.counts.brk === 0 &&
      this.counts.sideMiss === 0 &&
      this.counts.j100 === this.totalUnits;
    const isMaxCombo = this.counts.brk === 0;
    this.onFinish({
      songTitle: this.chart?.displaySongName || '',
      chartId: this.chart?.id || '',
      platform: this.chart?.platform || platformForMode(this.chart?.mode),
      mode: this.chart?.mode || '4B',
      difficulty: this.chart?.difficulty || 'NORMAL',
      level: this.chart?.level ?? 0,
      constant: this.chart?.constant ?? this.chart?.level ?? 0,
      handcrafted: Boolean(this.chart?.handcrafted),
      generator: this.chart?.generator || '',
      isFullPlay: this.startedFromZero,
      score,
      rate,
      grade,
      maxCombo: this.maxCombo,
      status: isPerfect ? 'PERFECT PLAY' : isMaxCombo ? 'MAX COMBO' : 'CLEAR',
      counts: { ...this.counts },
    });
  }

  loop(ts) {
    if (!this.running || this.paused) return;
    const dtSec = Math.min(0.05, Math.max(0.001, (ts - this.lastFrameTime) / 1000));
    this.lastFrameTime = ts;
    this.currentSongMs = this.getClockMs();
    this.updateGameplay(dtSec);
    this.renderFrame();
    this.emitHud(false);
    if (this.running && !this.paused) {
      this.rafId = requestAnimationFrame((next) => this.loop(next));
    }
  }

  _renderScreenHud(hudCtx, hudW, hudH, centerX, hudJudgeY, songMs, now, barWidth) {
    if (!hudCtx) return;
    hudCtx.save();
    hudCtx.textAlign = 'center';
    hudCtx.textBaseline = 'middle';

    // 判定、Combo、RATE 准确率焦点（参考 DJMAX Respect V 居中布局）
    const isCompactHud = hudH < 520;
    const isPcGear = this.chart?.mode !== 'M8' && !isCompactHud;
    const comboY = isCompactHud ? Math.max(96, hudJudgeY - Math.round(hudH * 0.44)) : hudJudgeY - 210;
    const comboSubY = isCompactHud ? comboY + 26 : hudJudgeY - 178;
    const rateY = isPcGear ? hudJudgeY - 138 : hudJudgeY - 136;
    const judgeYPop = isCompactHud ? Math.max(comboSubY + 28, hudJudgeY - 82) : hudJudgeY - 104;
    const diffYPop = isCompactHud ? judgeYPop + 18 : hudJudgeY - 76;
    const barY = isCompactHud ? Math.max(diffYPop + 20, hudJudgeY - 38) : hudJudgeY - 52;
    const readyY = isCompactHud ? Math.max(76, comboY - 36) : hudJudgeY - 262;
    const { rate } = this.computeMetrics();

    if (this.combo > 0) {
      const pulseEase = this.comboPulse * this.comboPulse;
      const scale = 1 + pulseEase * (this.reducedMotion ? 0.08 : 0.22);
      hudCtx.save();
      hudCtx.translate(centerX, comboY);
      hudCtx.scale(scale, scale);
      hudCtx.fillStyle = this.feverMult > 1 ? '#f6c95b' : '#f4f7e4';
      hudCtx.shadowColor = 'rgba(12, 18, 12, 0.85)';
      hudCtx.shadowBlur = 10;
      hudCtx.font = isCompactHud ? '900 36px ui-monospace, Menlo, monospace' : '900 42px ui-monospace, Menlo, monospace';
      hudCtx.fillText(String(this.combo), 0, 0);
      hudCtx.restore();

      hudCtx.font = '700 11px ui-monospace, Menlo, monospace';
      hudCtx.fillStyle = this.feverMult > 1 ? '#f6c95b' : '#b4c58c';
      hudCtx.fillText(this.feverMult > 1 ? `COMBO · FEVER ${this.feverMult}X` : 'COMBO', centerX, comboSubY);
    }

    if (isPcGear && (this.running || this.judgedUnits > 0)) {
      hudCtx.save();
      hudCtx.font = '700 13px ui-monospace, Menlo, monospace';
      hudCtx.fillStyle = 'rgba(253, 247, 216, 0.92)';
      hudCtx.shadowColor = 'rgba(10, 16, 10, 0.85)';
      hudCtx.shadowBlur = 6;
      hudCtx.fillText(`RATE  ${rate.toFixed(2)}%`, centerX, rateY);
      hudCtx.restore();
    }

    if (this.judgePop) {
      const age = (now - this.judgePop.born) / 1000;
      if (age < 0.65) {
        const popScale = age < 0.08 && !this.reducedMotion ? 1.14 - (age / 0.08) * 0.14 : 1;
        hudCtx.save();
        hudCtx.globalAlpha = Math.max(0, 1 - age / 0.65);
        hudCtx.translate(centerX, judgeYPop);
        hudCtx.scale(popScale, popScale);
        hudCtx.fillStyle = this.judgePop.color;
        hudCtx.shadowColor = 'rgba(8, 12, 8, 0.88)';
        hudCtx.shadowBlur = 12;
        hudCtx.font = isPcGear ? '900 32px ui-monospace, Menlo, monospace' : '900 22px ui-monospace, Menlo, monospace';
        hudCtx.fillText(this.judgePop.text, 0, 0);
        hudCtx.restore();
        if (this.judgePop.diffText) {
          hudCtx.globalAlpha = Math.max(0, 1 - age / 0.65);
          hudCtx.font = '700 12px ui-monospace, Menlo, monospace';
          hudCtx.fillStyle = this.judgePop.diffColor || '#eef3e6';
          hudCtx.fillText(this.judgePop.diffText, centerX, diffYPop);
          hudCtx.globalAlpha = 1;
        }
      }
    }

    // PC 开局前 3.5 秒柔和键位提示（随后平滑淡出）
    if (isPcGear && this.running && songMs < 1500) {
      const fade = songMs < 500 ? 0.92 : Math.max(0, (1500 - songMs) / 1000) * 0.92;
      if (fade > 0.02) {
        const laneKeys = this.getKeyLabels(this.chart?.mode || '4B');
        const sideKeys = this.getSideKeyLabels();
        const hintY = hudJudgeY - 26;
        hudCtx.save();
        hudCtx.globalAlpha = fade;
        hudCtx.font = '700 11px ui-monospace, Menlo, monospace';
        hudCtx.fillStyle = '#fef3c7';
        hudCtx.shadowColor = 'rgba(0,0,0,0.9)';
        hudCtx.shadowBlur = 6;
        hudCtx.fillText(`SIDE [${sideKeys[0]}]   MAIN [${laneKeys.join(' ')}]   SIDE [${sideKeys[1]}]`, centerX, hintY);
        hudCtx.restore();
      }
    }

    // 中心 ±100ms 实时误差刻度条
    if (this.running || this.errorHistory.length > 0) {
      const barW = Math.min(180, Math.max(120, barWidth));
      hudCtx.fillStyle = 'rgba(12, 18, 14, 0.72)';
      hudCtx.fillRect(centerX - barW / 2, barY - 4, barW, 8);
      hudCtx.fillStyle = 'rgba(100, 210, 255, 0.28)';
      hudCtx.fillRect(centerX - barW / 2, barY - 1, barW / 2, 2);
      hudCtx.fillStyle = 'rgba(255, 158, 100, 0.28)';
      hudCtx.fillRect(centerX, barY - 1, barW / 2, 2);
      hudCtx.fillStyle = 'rgba(255, 255, 255, 0.85)';
      hudCtx.fillRect(centerX - 1, barY - 6, 2, 12);

      for (const tick of this.errorHistory) {
        const age = (now - tick.born) / 3600;
        if (age >= 1) continue;
        const norm = clamp(tick.ms / 100, -1, 1);
        const tx = centerX + norm * (barW / 2 - 2);
        hudCtx.globalAlpha = Math.max(0.08, (1 - age) * 0.78);
        hudCtx.fillStyle = tick.color;
        hudCtx.fillRect(tx - 1, barY - 5, 2, 10);
      }
      if (this.lastErrorMs !== null && this.errorHistory.length > 0) {
        const last = this.errorHistory[this.errorHistory.length - 1];
        const age = (now - last.born) / 1000;
        if (age < 1.2) {
          const norm = clamp(last.ms / 100, -1, 1);
          const tx = centerX + norm * (barW / 2 - 2);
          hudCtx.globalAlpha = Math.max(0, 1 - age / 1.2);
          hudCtx.fillStyle = last.color;
          hudCtx.beginPath();
          hudCtx.arc(tx, barY, 3.2, 0, Math.PI * 2);
          hudCtx.fill();
        }
      }
      hudCtx.globalAlpha = 1;
    }

    // 顶部进度条（适配浅色森系背景）
    if (this.chart && this.chart.durationMs > 0) {
      const prog = Math.max(0, Math.min(1, songMs / this.chart.durationMs));
      hudCtx.fillStyle = 'rgba(61, 70, 48, 0.14)';
      hudCtx.fillRect(0, 0, hudW, 4);
      const progGrad = hudCtx.createLinearGradient(0, 0, Math.max(1, hudW * prog), 0);
      if (this.feverMult > 1) {
        progGrad.addColorStop(0, '#d49a2a');
        progGrad.addColorStop(1, '#f6c95b');
      } else {
        progGrad.addColorStop(0, '#8a9a4e');
        progGrad.addColorStop(1, '#b6d164');
      }
      hudCtx.fillStyle = progGrad;
      hudCtx.fillRect(0, 0, hudW * prog, 4);
    }

    // Lead-in 准备倒计时提示
    if (this.running && songMs < 0) {
      hudCtx.fillStyle = 'rgba(238, 243, 230, 0.94)';
      hudCtx.shadowColor = 'rgba(18, 25, 16, 0.72)';
      hudCtx.shadowBlur = 8;
      hudCtx.font = '800 20px ui-monospace, Menlo, monospace';
      hudCtx.fillText(`READY · ${Math.ceil(Math.abs(songMs) / 1000)}`, centerX, readyY);
    }
    hudCtx.restore();
  }

  renderFrame() {
    if (!this.canvas || !this.ctx) return;
    const rect = this._getStageRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;
    const stageW = rect.width;
    const stageH = rect.height;
    const persp = this.computePerspectiveConfig(stageW, stageH);
    this._persp = persp;
    this.applyPerspectiveCanvasStyle(persp);

    const rawDpr = Math.min(2, window.devicePixelRatio || 1);
    const canvasDpr = persp.active ? Math.min(rawDpr, 2200 / Math.max(1, persp.planeH)) : rawDpr;
    const targetW = Math.round(persp.planeW * canvasDpr);
    const targetH = Math.round(persp.planeH * canvasDpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    const ctx = this.ctx;
    ctx.setTransform(canvasDpr, 0, 0, canvasDpr, 0, 0);
    const W = persp.planeW;
    const H = persp.planeH;
    ctx.clearRect(0, 0, W, H);

    const geo = this.getTrackGeometry(W, H, persp);
    const pxPerMs = this.getEffectivePxPerMs(geo);
    const noteScaleY = persp.active ? clamp(1 / persp.cos, 1, 1.38) : 1;
    const songMs = this.currentSongMs;
    const now = performance.now();
    const rawBgDim = Number(this.bgDim);
    const bgDim = Number.isFinite(rawBgDim) ? clamp(rawBgDim, 0, 1) : 0.15;

    // 舞台外侧柔和深橄榄暗化遮罩：PC 背景亮度由 .play-bg-layer / .play-bg-scrim 控制，Canvas 保持透明以露出森系原画
    if (geo.isM8 && bgDim > 0.01 && !persp.active) {
      ctx.fillStyle = `rgba(42, 52, 28, ${bgDim * 0.72})`;
      ctx.fillRect(0, 0, W, H);
    }

    // 轨道背景框：M8 采用 Deemo×Cytus 无框宽舞台；PC 采用 DJMAX Respect V 居中 Gear 机台 × 小松绿森系皮肤
    const sideKeyLabels = this.getSideKeyLabels();
    if (geo.isM8) {
      const stageGrad = ctx.createLinearGradient(0, 0, 0, H);
      stageGrad.addColorStop(0, `rgba(20, 28, 18, ${persp.active ? 0.12 : Math.min(0.88, 0.72 + bgDim * 0.16)})`);
      stageGrad.addColorStop(persp.active ? 0.18 : 0.5, `rgba(20, 28, 18, ${Math.min(0.90, 0.74 + bgDim * 0.16)})`);
      stageGrad.addColorStop(1, `rgba(18, 25, 16, ${Math.min(0.95, 0.86 + bgDim * 0.09)})`);
      ctx.fillStyle = stageGrad;
      ctx.fillRect(geo.left, 0, geo.width, H);
      if (persp.active) {
        // 3D 斜面外轨暖金/橄榄高光边框，强化透视纵深引导
        ctx.fillStyle = this.feverMult > 1 ? 'rgba(246, 201, 91, 0.82)' : 'rgba(182, 209, 100, 0.62)';
        ctx.fillRect(geo.left - 3, 0, 3, H);
        ctx.fillRect(geo.right, 0, 3, H);
        ctx.fillStyle = 'rgba(253, 247, 216, 0.34)';
        ctx.fillRect(geo.left, 0, 1, H);
        ctx.fillRect(geo.right - 1, 0, 1, H);
      }
    } else {
      const pillarW = 24;
      const frameLeft = geo.outerLeft - pillarW - 8;
      const frameW = geo.outerWidth + (pillarW + 8) * 2;
      const isFever = this.feverMult > 1;

      // 柔和投影光晕，使居中机台从森系背景中浮现
      ctx.save();
      ctx.shadowColor = isFever ? 'rgba(246, 201, 91, 0.34)' : 'rgba(16, 24, 12, 0.55)';
      ctx.shadowBlur = 32;
      ctx.fillStyle = 'rgba(12, 18, 13, 0.92)';
      ctx.fillRect(frameLeft, 0, frameW, H);
      ctx.restore();

      // 左右装饰翼柱（小松绿橄榄渐变边柱 + 奶油金镶边）
      for (const side of ['L', 'R']) {
        const px = side === 'L' ? frameLeft + 4 : geo.outerRight + 4;
        const pGrad = ctx.createLinearGradient(px, 0, px + pillarW, 0);
        if (side === 'L') {
          pGrad.addColorStop(0, isFever ? '#6a5216' : '#3d4c24');
          pGrad.addColorStop(0.55, isFever ? '#c4962c' : '#70843c');
          pGrad.addColorStop(1, '#1a2316');
        } else {
          pGrad.addColorStop(0, '#1a2316');
          pGrad.addColorStop(0.45, isFever ? '#c4962c' : '#70843c');
          pGrad.addColorStop(1, isFever ? '#6a5216' : '#3d4c24');
        }
        ctx.fillStyle = pGrad;
        ctx.fillRect(px, 0, pillarW, H);

        // 纵向 Fever 充能进度光槽
        const trackX = px + (side === 'L' ? 6 : pillarW - 10);
        const slotTop = 28;
        const slotH = Math.max(80, geo.judgeY - 48);
        ctx.fillStyle = 'rgba(10, 14, 9, 0.58)';
        ctx.fillRect(trackX, slotTop, 4, slotH);
        const fillRatio = isFever ? 1 : clamp(this.feverGauge / 100, 0, 1);
        const fillH = Math.round(slotH * fillRatio);
        if (fillH > 1) {
          const fg = ctx.createLinearGradient(0, slotTop + slotH, 0, slotTop + slotH - fillH);
          fg.addColorStop(0, isFever ? '#f59e0b' : '#8a9a4e');
          fg.addColorStop(1, isFever ? '#fef3c7' : '#d6f082');
          ctx.fillStyle = fg;
          ctx.fillRect(trackX, slotTop + slotH - fillH, 4, fillH);
        }

        // 纵向 COMBO xN / FEVER 阶梯字样（致敬 DJMAX Gear 边柱）
        ctx.save();
        ctx.translate(px + pillarW * 0.5 + (side === 'L' ? 4 : -4), geo.judgeY * 0.48);
        ctx.rotate(side === 'L' ? -Math.PI / 2 : Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '800 10px ui-monospace, Menlo, monospace';
        ctx.fillStyle = isFever ? 'rgba(254, 243, 199, 0.9)' : 'rgba(235, 243, 206, 0.42)';
        const label = isFever ? `FEVER ×${this.feverMult}   FEVER ×${this.feverMult}` : `COMBO ×${Math.max(1, this.feverMult)}   DJ.XSL`;
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }

      // 左右独立侧轨暖琥珀深棕底
      ctx.fillStyle = 'rgba(38, 29, 17, 0.94)';
      ctx.fillRect(geo.sideLeftX, 0, geo.sideW, geo.judgeY);
      ctx.fillRect(geo.sideRightX, 0, geo.sideW, geo.judgeY);

      // 中间主轨高对比深森绿底（保证高速下清晰读谱）
      const mainGrad = ctx.createLinearGradient(0, 0, 0, geo.judgeY);
      mainGrad.addColorStop(0, 'rgba(13, 19, 14, 0.96)');
      mainGrad.addColorStop(0.65, 'rgba(18, 26, 18, 0.95)');
      mainGrad.addColorStop(1, 'rgba(22, 32, 20, 0.97)');
      ctx.fillStyle = mainGrad;
      ctx.fillRect(geo.left, 0, geo.width, geo.judgeY);

      // 6px 琥珀金分隔导轨明确区分 L | 主轨 | R
      ctx.fillStyle = 'rgba(245, 158, 11, 0.30)';
      ctx.fillRect(geo.left - geo.sideGap, 0, geo.sideGap, geo.judgeY);
      ctx.fillRect(geo.right, 0, geo.sideGap, geo.judgeY);
      ctx.fillStyle = 'rgba(253, 230, 138, 0.68)';
      ctx.fillRect(geo.left - 1.2, 0, 1.4, geo.judgeY);
      ctx.fillRect(geo.right, 0, 1.4, geo.judgeY);

      // 顶部对称翼边高光描边
      ctx.strokeStyle = isFever ? 'rgba(246, 201, 91, 0.92)' : 'rgba(182, 209, 100, 0.72)';
      ctx.lineWidth = isFever ? 2.5 : 1.6;
      ctx.strokeRect(frameLeft + 1, 0, frameW - 2, H);
      ctx.strokeStyle = isFever ? 'rgba(253, 247, 216, 0.56)' : 'rgba(253, 247, 216, 0.28)';
      ctx.lineWidth = 1;
      ctx.strokeRect(geo.outerLeft - 1, 0, geo.outerWidth + 2, geo.judgeY);

      // 侧轨顶部键位标签 + SIDE
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 11px ui-monospace, Menlo, monospace';
      ctx.fillStyle = 'rgba(253, 230, 138, 0.72)';
      ctx.fillText(sideKeyLabels[0] || 'L⇧', geo.sideLeftX + geo.sideW * 0.5, 22);
      ctx.fillText(sideKeyLabels[1] || 'R⇧', geo.sideRightX + geo.sideW * 0.5, 22);
      ctx.font = '700 8px ui-monospace, Menlo, monospace';
      ctx.fillStyle = 'rgba(253, 230, 138, 0.48)';
      ctx.fillText('SIDE', geo.sideLeftX + geo.sideW * 0.5, 34);
      ctx.fillText('SIDE', geo.sideRightX + geo.sideW * 0.5, 34);
      ctx.restore();
    }

    // 主轨底色、谐波导引弦、按键光束与按住 Hold 脉冲光柱
    const laneBottomY = geo.isM8 ? H : geo.judgeY;
    for (let i = 0; i < geo.laneCount; i++) {
      const lx = geo.left + i * geo.laneW;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.018)' : 'rgba(138,154,78,0.03)';
      ctx.fillRect(lx, 0, geo.laneW, laneBottomY);

      const isDown = this.lanePressed.has(i);
      const isHolding = geo.isM8
        ? [...this.activeHolds.values()].some((h) => h.holding && i >= h.lane && i < h.lane + Math.max(1, Number(h.span) || 1))
        : this.activeHolds.has(i);
      const flash = this.laneFlash.get(i) || 0;
      if (isDown || flash > 0 || isHolding) {
        const pulse = isHolding && !this.reducedMotion ? 0.5 + 0.5 * Math.sin(now * 0.018) : 0;
        const a = Math.max(isHolding ? 0.28 + pulse * 0.14 : isDown ? 0.24 : 0, flash * (this.reducedMotion ? 0.2 : 0.34));
        const grad = ctx.createLinearGradient(0, geo.judgeY, 0, Math.max(0, geo.judgeY - (isHolding ? 340 : 260)));
        if (isHolding) {
          grad.addColorStop(0, `rgba(114, 240, 220, ${a})`);
          grad.addColorStop(0.55, `rgba(114, 240, 220, ${a * 0.32})`);
          grad.addColorStop(1, 'rgba(114, 240, 220, 0)');
        } else {
          grad.addColorStop(0, `rgba(182, 209, 100, ${a})`);
          grad.addColorStop(1, 'rgba(182, 209, 100, 0)');
        }
        ctx.fillStyle = grad;
        ctx.fillRect(lx, 0, geo.laneW, geo.judgeY);
      }

      if (i > 0) {
        ctx.strokeStyle = geo.isM8
          ? i === 4
            ? 'rgba(253, 247, 216, 0.28)'
            : 'rgba(203, 219, 173, 0.14)'
          : 'rgba(203,219,173,0.12)';
        ctx.lineWidth = geo.isM8 && i === 4 ? 1.4 : 1;
        ctx.beginPath();
        ctx.moveTo(lx, 0);
        ctx.lineTo(lx, laneBottomY);
        ctx.stroke();
      }
    }

    // 独立左右外侧轨高亮光束（严格限制在 sideLeftX / sideRightX 内，绝不与主轨重叠）
    if (!geo.isM8) {
      for (const side of ['L', 'R']) {
        const isHoldingSide = this.activeHolds.get(side)?.type === 'side_hold';
        if (isHoldingSide || this.lanePressed.has(side) || (this.laneFlash.get(side) || 0) > 0) {
          const sx = side === 'L' ? geo.sideLeftX : geo.sideRightX;
          const pulse = isHoldingSide && !this.reducedMotion ? 0.5 + 0.5 * Math.sin(now * 0.02) : 0;
          const a = Math.max(
            isHoldingSide ? 0.36 + pulse * 0.16 : this.lanePressed.has(side) ? 0.24 : 0,
            (this.laneFlash.get(side) || 0) * (this.reducedMotion ? 0.2 : 0.34)
          );
          const beamH = isHoldingSide ? 360 : 220;
          const grad = ctx.createLinearGradient(0, geo.judgeY, 0, Math.max(0, geo.judgeY - beamH));
          if (isHoldingSide) {
            grad.addColorStop(0, `rgba(245, 158, 11, ${a})`);
            grad.addColorStop(0.55, `rgba(253, 230, 138, ${a * 0.4})`);
            grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
          } else {
            grad.addColorStop(0, `rgba(246, 182, 76, ${a})`);
            grad.addColorStop(1, 'rgba(246, 182, 76, 0)');
          }
          ctx.fillStyle = grad;
          ctx.fillRect(sx, Math.max(0, geo.judgeY - beamH), geo.sideW, beamH);
        }
      }
    }

    // 绘制小节线与拍线（PC 跨 [outerLeft, outerRight]）
    if (this.chart) {
      const beatMs = beatMsOf(this.chart.bpm);
      const offsetMs = this.chart.offsetMs || 0;
      const minVisMs = songMs - 180;
      const maxVisMs = songMs + (geo.judgeY + 60) / pxPerMs;
      const firstBeat = Math.max(0, Math.floor((minVisMs - offsetMs) / beatMs));
      const lastBeat = Math.ceil((maxVisMs - offsetMs) / beatMs);
      for (let b = firstBeat; b <= lastBeat; b++) {
        const t = offsetMs + b * beatMs;
        const y = geo.judgeY - (t - songMs) * pxPerMs;
        if (y < -4 || y > laneBottomY) continue;
        const isBar = b % 4 === 0;
        ctx.strokeStyle = isBar ? 'rgba(203,219,173,0.28)' : 'rgba(203,219,173,0.08)';
        ctx.lineWidth = isBar ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(geo.outerLeft, y);
        ctx.lineTo(geo.outerRight, y);
        ctx.stroke();
      }
    }

    // 绘制独立左右外侧轨飞翼长按（side_hold，无尾判）
    if (!geo.isM8) {
      for (const n of this.notesState) {
        if (n.type !== 'side_hold' || n.tailDone || n.missed) continue;
        const headT = n.holding ? Math.max(songMs, n.timeMs) : n.timeMs;
        const yHead = geo.judgeY - (headT - songMs) * pxPerMs;
        const yTail = geo.judgeY - (n.endMs - songMs) * pxPerMs;
        if (yTail > H + 20 || yHead < -40) continue;
        const sx = (n.lane === 'L' ? geo.sideLeftX : geo.sideRightX) + 4;
        const sw = Math.max(12, geo.sideW - 8);
        const topY = Math.min(yHead, yTail);
        const bodyH = Math.max(10, Math.abs(yHead - yTail));
        ctx.save();
        if (n.releasedEarly) ctx.globalAlpha = 0.28;
        if (n.holding) {
          const glow = this.reducedMotion ? 0.85 : 0.78 + 0.16 * Math.sin(now * 0.022);
          ctx.fillStyle = `rgba(245, 158, 11, ${glow})`;
          ctx.fillRect(sx, topY, sw, bodyH);
          ctx.strokeStyle = '#fffbeb';
          ctx.lineWidth = 2;
          ctx.strokeRect(sx, topY, sw, bodyH);
        } else {
          ctx.fillStyle = 'rgba(245, 158, 11, 0.56)';
          ctx.fillRect(sx, topY, sw, bodyH);
          ctx.strokeStyle = '#fde68a';
          ctx.lineWidth = 1.5;
          ctx.strokeRect(sx, topY, sw, bodyH);
        }
        if (!n.releasedEarly) {
          ctx.fillStyle = n.holding ? '#ffffff' : '#fef3c7';
          ctx.fillRect(sx - 2, yHead - 7, sw + 4, 13);
        }
        ctx.restore();
      }

      // 绘制独立左右外侧轨单键（side：亮琥珀橙斜边条 + 奶油亮芯 + 方向翼标 ◀ / ▶）
      for (const n of this.notesState) {
        if (n.type !== 'side' || n.headJudged || n.missed) continue;
        const y = geo.judgeY - (n.timeMs - songMs) * pxPerMs;
        if (y < -30 || y > H + 40) continue;
        const isLeft = n.lane === 'L';
        const sx = (isLeft ? geo.sideLeftX : geo.sideRightX) + 3;
        const sw = Math.max(14, geo.sideW - 6);
        const chamfer = 4;
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.moveTo(sx + chamfer, y - 8);
        ctx.lineTo(sx + sw - chamfer, y - 8);
        ctx.lineTo(sx + sw, y);
        ctx.lineTo(sx + sw - chamfer, y + 8);
        ctx.lineTo(sx + chamfer, y + 8);
        ctx.lineTo(sx, y);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = '#fff7ed';
        ctx.fillRect(sx + 6, y - 2.5, Math.max(4, sw - 12), 5);
        ctx.fillStyle = '#78350f';
        ctx.font = 'bold 9px ui-monospace, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(isLeft ? '◀' : '▶', sx + sw * 0.5, y + 0.5);
      }
    }

    // 仅移动端 M8 绘制相邻异轨 catch 滑轨引导连线；PC 模式已取消滑键
    if (geo.isM8) {
      const activeCatches = this.notesState.filter((n) => n.type === 'catch');
      ctx.save();
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.52)';
      ctx.lineWidth = Math.max(10, geo.laneW * 0.28);
      ctx.lineCap = 'round';
      for (let i = 1; i < activeCatches.length; i++) {
        const a = activeCatches[i - 1];
        const b = activeCatches[i];
        const dt = b.timeMs - a.timeMs;
        if (dt <= 0 || dt > 240) continue;
        if (Math.abs(b.lane - a.lane) > 2) continue;
        if (b.headJudged && a.headJudged) continue;
        const ya = geo.judgeY - (a.timeMs - songMs) * pxPerMs;
        const yb = geo.judgeY - (b.timeMs - songMs) * pxPerMs;
        if (Math.min(ya, yb) > H + 40 || Math.max(ya, yb) < -40) continue;
        ctx.beginPath();
        ctx.moveTo(this._laneCenterX(a, geo), ya);
        ctx.lineTo(this._laneCenterX(b, geo), yb);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 多键同按 Hold 同步连接高光线（仅 PC 模式：同时起按的 DF / JK 等双押长条）
    if (!geo.isM8) {
      const activeHoldGroups = new Map();
      for (const n of this.notesState) {
        if (n.type !== 'hold' || n.tailDone || n.missed || n.holding) continue;
        const yHead = geo.judgeY - (n.timeMs - songMs) * pxPerMs;
        if (yHead < -30 || yHead > geo.judgeY + 20) continue;
        let grp = activeHoldGroups.get(n.timeMs);
        if (!grp) {
          grp = [];
          activeHoldGroups.set(n.timeMs, grp);
        }
        grp.push(n);
      }
      ctx.save();
      ctx.strokeStyle = 'rgba(253, 247, 216, 0.58)';
      ctx.lineWidth = 3;
      for (const grp of activeHoldGroups.values()) {
        if (grp.length < 2) continue;
        let minX = Infinity;
        let maxX = -Infinity;
        const yHead = geo.judgeY - (grp[0].timeMs - songMs) * pxPerMs;
        for (const hn of grp) {
          const cx = geo.left + (hn.lane + 0.5) * geo.laneW;
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
        }
        ctx.beginPath();
        ctx.moveTo(minX, yHead - 2);
        ctx.lineTo(maxX, yHead - 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 绘制 Hold 长条（无尾判：提前松手淡出无惩罚，按住脉冲发光，M8 支持 span 1..3）
    for (const n of this.notesState) {
      if (n.type !== 'hold' || n.tailDone || n.missed) continue;
      const span = geo.isM8 ? Math.max(1, Number(n.span) || 1) : 1;
      const headT = n.holding ? Math.max(songMs, n.timeMs) : n.timeMs;
      const yHead = geo.judgeY - (headT - songMs) * pxPerMs;
      const yTail = geo.judgeY - (n.endMs - songMs) * pxPerMs;
      if (yTail > H + 20 || yHead < -40) continue;
      const lx = geo.left + n.lane * geo.laneW + 6;
      const lw = geo.laneW * span - 12;
      const topY = Math.min(yHead, yTail);
      const bodyH = Math.max(8, Math.abs(yHead - yTail));

      ctx.save();
      if (n.releasedEarly) {
        ctx.globalAlpha = 0.34;
      }
      if (n.holding) {
        const glow = this.reducedMotion ? 0.88 : 0.84 + 0.14 * Math.sin(now * 0.022);
        const bodyGrad = ctx.createLinearGradient(lx, topY, lx + lw, topY);
        bodyGrad.addColorStop(0, `rgba(114, 240, 220, ${glow})`);
        bodyGrad.addColorStop(0.5, `rgba(220, 255, 248, ${glow})`);
        bodyGrad.addColorStop(1, `rgba(114, 240, 220, ${glow})`);
        ctx.fillStyle = bodyGrad;
        ctx.fillRect(lx, topY, lw, bodyH);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.strokeRect(lx, topY, lw, bodyH);
      } else {
        ctx.fillStyle = 'rgba(114, 194, 179, 0.62)';
        ctx.fillRect(lx, topY, lw, bodyH);
        ctx.strokeStyle = '#d4fff6';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(lx, topY, lw, bodyH);
      }

      if (!n.releasedEarly) {
        const capH = 12 * noteScaleY;
        ctx.fillStyle = n.holding ? '#ffffff' : '#d4fff6';
        ctx.fillRect(lx - 2, yHead - capH * 0.66, lw + 4, capH);
      }
      ctx.restore();
    }

    // 绘制普通 Tap 音符（M8 含可变 span 琴键条 + Cytus 趋近收缩光环）
    for (const n of this.notesState) {
      if (n.type !== 'tap' || n.headJudged || n.missed) continue;
      const y = geo.judgeY - (n.timeMs - songMs) * pxPerMs;
      if (y < -30 || y > H + 30) continue;
      const span = geo.isM8 ? Math.max(1, Number(n.span) || 1) : 1;
      const lx = geo.left + n.lane * geo.laneW + 4;
      const lw = geo.laneW * span - 8;

      if (geo.isM8) {
        const dt = n.timeMs - songMs;
        if (dt > 0 && dt <= 650 && !this.reducedMotion) {
          const tNorm = dt / 650;
          const cx = lx + lw / 2;
          const rw = lw * (0.52 + tNorm * 0.44);
          const rh = 11 + tNorm * 22;
          ctx.save();
          ctx.strokeStyle = `rgba(253, 247, 216, ${(1 - tNorm) * 0.68})`;
          ctx.lineWidth = 1.5 + (1 - tNorm) * 1.2;
          ctx.beginPath();
          ctx.ellipse(cx, y, rw, rh, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        const nh = 16 * noteScaleY;
        const innerH = 6 * noteScaleY;
        ctx.fillStyle = span >= 2 ? '#fdf7d8' : '#eef3e6';
        ctx.fillRect(lx, y - nh * 0.5, lw, nh);
        ctx.fillStyle = span >= 2 ? '#8a9a4e' : '#34d399';
        ctx.fillRect(lx + 4, y - innerH * 0.5, Math.max(4, lw - 8), innerH);
      } else {
        const isOuter = n.lane === 0 || n.lane === geo.laneCount - 1;
        const baseColor = isOuter ? '#eef3e6' : '#6fb7f0';
        ctx.fillStyle = baseColor;
        ctx.fillRect(lx, y - 7, lw, 14);
        ctx.fillStyle = isOuter ? '#8a9a4e' : '#bfe3ff';
        ctx.fillRect(lx + 4, y - 3, lw - 8, 6);
      }
    }

    // 仅移动端 M8 绘制滑键 / 接音（catch）：金边圆润滑键节点
    if (geo.isM8) {
      for (const n of this.notesState) {
        if (n.type !== 'catch' || n.headJudged || n.missed) continue;
        const y = geo.judgeY - (n.timeMs - songMs) * pxPerMs;
        if (y < -30 || y > H + 30) continue;
        const span = Math.max(1, Number(n.span) || 1);
        const cx = this._laneCenterX(n, geo);
        const rw = geo.laneW * span * 0.44;
        const rh = 11 * noteScaleY;
        ctx.fillStyle = '#34d399';
        ctx.beginPath();
        ctx.ellipse(cx, y, rw, rh, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#ecfdf5';
        ctx.beginPath();
        ctx.ellipse(cx, y, rw * 0.45, rh * 0.42, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 绘制黄金重音（critical）：双翼金冠亮金音符条（侧轨严格限定在外侧轨，M8 支持 span 1..3）
    for (const n of this.notesState) {
      if (n.type !== 'critical' || n.headJudged || n.missed) continue;
      const y = geo.judgeY - (n.timeMs - songMs) * pxPerMs;
      if (y < -30 || y > H + 30) continue;
      const isSide = n.lane === 'L' || n.lane === 'R';
      if (geo.isM8 && isSide) continue;
      const span = geo.isM8 && !isSide ? Math.max(1, Number(n.span) || 1) : 1;
      const lx = isSide
        ? (n.lane === 'L' ? geo.sideLeftX : geo.sideRightX) + 2
        : geo.left + n.lane * geo.laneW + 1;
      const lw = isSide ? Math.max(14, geo.sideW - 4) : geo.laneW * span - 2;
      const ch = 16 * noteScaleY;
      const chIn = 6 * noteScaleY;
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(lx, y - ch * 0.5, lw, ch);
      ctx.strokeStyle = '#fef3c7';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(lx, y - ch * 0.5, lw, ch);
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(lx + 5, y - chIn * 0.5, Math.max(4, lw - 10), chIn);
      ctx.beginPath();
      ctx.moveTo(lx, y - ch * 0.5);
      ctx.lineTo(lx - 5, y - ch * 0.5 - 4);
      ctx.lineTo(lx + 5, y - ch * 0.5);
      ctx.moveTo(lx + lw, y - ch * 0.5);
      ctx.lineTo(lx + lw + 5, y - ch * 0.5 - 4);
      ctx.lineTo(lx + lw - 5, y - ch * 0.5);
      ctx.fill();
      ctx.fillStyle = '#92400e';
      ctx.font = 'bold 9px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('✦', lx + lw * 0.5, y + 0.5);
    }

    // 轨道上挡板（Sudden+ / Lane Cover，跨 [outerLeft, outerRight]）
    const coverRatio = clamp(Number(this.laneCover) || 0, 0, 0.6);
    if (coverRatio > 0.005) {
      const coverH = Math.round(geo.judgeY * coverRatio);
      const coverGrad = ctx.createLinearGradient(0, 0, 0, coverH);
      coverGrad.addColorStop(0, 'rgba(10, 14, 11, 0.96)');
      coverGrad.addColorStop(0.88, 'rgba(18, 25, 20, 0.94)');
      coverGrad.addColorStop(1, 'rgba(28, 38, 30, 0.98)');
      ctx.fillStyle = coverGrad;
      ctx.fillRect(geo.outerLeft - 6, 0, geo.outerWidth + 12, coverH);
      ctx.fillStyle = 'rgba(182, 209, 100, 0.72)';
      ctx.fillRect(geo.outerLeft - 6, coverH - 2, geo.outerWidth + 12, 2);
    }

    // 判定线（M8 采用 Deemo 钢琴地平线双层发光判定线；无底部键盘键帽 box）
    if (geo.isM8) {
      ctx.save();
      ctx.fillStyle = this.feverMult > 1 ? 'rgba(246, 201, 91, 0.24)' : 'rgba(182, 209, 100, 0.2)';
      ctx.fillRect(geo.left, geo.judgeY - 9, geo.width, 18);
      ctx.fillStyle = this.feverMult > 1 ? '#f6c95b' : '#b6d164';
      ctx.fillRect(geo.left, geo.judgeY - 3, geo.width, 6);
      ctx.fillStyle = '#fdf7d8';
      ctx.fillRect(geo.left, geo.judgeY - 1, geo.width, 2);
      ctx.restore();

      // 实时触控点波纹光晕
      if (this.activePointers.size > 0) {
        ctx.save();
        for (const ptr of this.activePointers.values()) {
          const r = this.reducedMotion ? 16 : 22 + 5 * Math.sin(now * 0.025);
          const rg = ctx.createRadialGradient(ptr.x, geo.judgeY, 2, ptr.x, geo.judgeY, r * 1.4);
          rg.addColorStop(0, 'rgba(253, 247, 216, 0.65)');
          rg.addColorStop(0.55, 'rgba(52, 211, 153, 0.28)');
          rg.addColorStop(1, 'rgba(52, 211, 153, 0)');
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(ptr.x, geo.judgeY, r * 1.4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
    } else {
      // 判定线跨 [outerLeft, outerRight]：侧轨段琥珀金光，主轨段橄榄绿/奶油金光
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(geo.sideLeftX - 4, geo.judgeY - 3, geo.sideW + 4, 6);
      ctx.fillRect(geo.sideRightX, geo.judgeY - 3, geo.sideW + 4, 6);
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(geo.sideLeftX - 2, geo.judgeY - 1, geo.sideW + 2, 2);
      ctx.fillRect(geo.sideRightX, geo.judgeY - 1, geo.sideW + 2, 2);

      ctx.fillStyle = this.feverMult > 1 ? '#f6c95b' : '#b6d164';
      ctx.fillRect(geo.left, geo.judgeY - 3, geo.width, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(geo.left, geo.judgeY - 1, geo.width, 2);

      // ====== PC 机台底座区（判定线至屏幕底边，致敬 DJMAX Gear 底座 × 小松绿配色） ======
      const deckY = geo.judgeY + 3;
      const deckH = Math.max(80, H - deckY);
      const deckGrad = ctx.createLinearGradient(0, deckY, 0, H);
      deckGrad.addColorStop(0, '#182115');
      deckGrad.addColorStop(0.45, '#222d1a');
      deckGrad.addColorStop(1, '#12180e');
      ctx.fillStyle = deckGrad;
      ctx.fillRect(geo.outerLeft - 4, deckY, geo.outerWidth + 8, deckH);

      // 装饰弧光底纹
      const deckGlow = ctx.createRadialGradient(
        geo.left + geo.width * 0.5,
        deckY + deckH * 0.85,
        12,
        geo.left + geo.width * 0.5,
        deckY + deckH * 0.85,
        geo.outerWidth * 0.58
      );
      deckGlow.addColorStop(0, this.feverMult > 1 ? 'rgba(246, 201, 91, 0.24)' : 'rgba(138, 154, 78, 0.22)');
      deckGlow.addColorStop(1, 'rgba(18, 24, 14, 0)');
      ctx.fillStyle = deckGlow;
      ctx.fillRect(geo.outerLeft - 4, deckY, geo.outerWidth + 8, deckH);

      // 上半排：圆环快门式键帽（侧轨 + 主轨）
      const keyLabels = this.getKeyLabels(this.chart?.mode || '4B');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const orbCy = deckY + Math.min(36, deckH * 0.29);
      const orbR = Math.max(15, Math.min(22, Math.min(geo.laneW * 0.34, deckH * 0.2)));

      for (const [side, sx, label] of [
        ['L', geo.sideLeftX, sideKeyLabels[0] || 'L⇧'],
        ['R', geo.sideRightX, sideKeyLabels[1] || 'R⇧'],
      ]) {
        const cx = sx + geo.sideW * 0.5;
        const sr = Math.max(13, Math.min(18, geo.sideW * 0.36));
        const active = this.lanePressed.has(side) || this.activeHolds.get(side)?.type === 'side_hold';
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, orbCy, sr, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#f6b64c' : '#2c2012';
        ctx.fill();
        ctx.lineWidth = active ? 2.5 : 1.6;
        ctx.strokeStyle = active ? '#fffbeb' : 'rgba(245, 158, 11, 0.72)';
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, orbCy, sr * 0.62, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#fef3c7' : 'rgba(245, 158, 11, 0.22)';
        ctx.fill();
        ctx.fillStyle = active ? '#2b1603' : '#fde68a';
        ctx.font = 'bold 10px ui-monospace, Menlo, monospace';
        ctx.fillText(label, cx, orbCy + 0.5);
        ctx.restore();
      }

      for (let i = 0; i < geo.laneCount; i++) {
        const cx = geo.left + (i + 0.5) * geo.laneW;
        const active = this.lanePressed.has(i) || this.activeHolds.has(i);
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, orbCy, orbR, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#b6d164' : '#182215';
        ctx.fill();
        ctx.lineWidth = active ? 2.5 : 1.8;
        ctx.strokeStyle = active ? '#fdf7d8' : 'rgba(182, 209, 100, 0.58)';
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, orbCy, orbR * 0.64, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#34d399' : 'rgba(138, 154, 78, 0.24)';
        ctx.fill();
        ctx.fillStyle = active ? '#0f170c' : '#eaf2d8';
        ctx.font = '800 13px ui-monospace, Menlo, monospace';
        ctx.fillText(keyLabels[i] || '', cx, orbCy + 0.5);
        ctx.restore();
      }

      // 下半排：中央 SCORE / GRADE 菱形铭牌 + 左下 SPEED 徽章 + 右下 模式/难度 徽章
      const badgeRowY = H - Math.max(28, deckH * 0.24);
      const { score, grade } = this.computeMetrics();
      const centerXDeck = geo.left + geo.width * 0.5;

      // 中央分数铭牌（宽六边形）
      const plateW = Math.min(geo.width * 0.72, 208);
      const plateH = 34;
      const plx = centerXDeck - plateW * 0.5;
      const ply = badgeRowY - plateH * 0.5;
      ctx.save();
      ctx.fillStyle = 'rgba(15, 22, 12, 0.92)';
      ctx.beginPath();
      ctx.moveTo(plx + 12, ply);
      ctx.lineTo(plx + plateW - 12, ply);
      ctx.lineTo(plx + plateW, badgeRowY);
      ctx.lineTo(plx + plateW - 12, ply + plateH);
      ctx.lineTo(plx + 12, ply + plateH);
      ctx.lineTo(plx, badgeRowY);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = this.feverMult > 1 ? '#f6c95b' : '#b6d164';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      ctx.fillStyle = '#9fb470';
      ctx.font = '700 8px ui-monospace, Menlo, monospace';
      ctx.fillText('SCORE', centerXDeck - 14, ply + 9);
      ctx.fillStyle = '#fdf7d8';
      ctx.font = '900 16px ui-monospace, Menlo, monospace';
      ctx.fillText(String(score).padStart(7, '0'), centerXDeck - 14, badgeRowY + 5);

      ctx.fillStyle = grade === 'S' ? '#f6c95b' : grade === 'A' ? '#c4f17b' : '#d6e3be';
      ctx.font = '900 18px ui-monospace, Menlo, monospace';
      ctx.fillText(grade, plx + plateW - 26, badgeRowY + 1);
      ctx.restore();

      // 左下角 SPEED 徽章
      const spdW = Math.max(48, Math.min(62, geo.sideW + 14));
      const spdH = 38;
      const spdX = geo.outerLeft + 4;
      const spdY = badgeRowY - spdH * 0.5;
      ctx.save();
      ctx.fillStyle = '#2f3c1c';
      ctx.fillRect(spdX, spdY, spdW, spdH);
      ctx.strokeStyle = '#b6d164';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(spdX, spdY, spdW, spdH);
      ctx.fillStyle = '#cfe09c';
      ctx.font = '700 8px ui-monospace, Menlo, monospace';
      ctx.fillText('SPEED', spdX + spdW * 0.5, spdY + 10);
      ctx.fillStyle = '#ffffff';
      ctx.font = '900 16px ui-monospace, Menlo, monospace';
      ctx.fillText(Number(this.speed).toFixed(1), spdX + spdW * 0.5, spdY + 26);
      ctx.restore();

      // 右下角 模式/难度 徽章
      const modeW = Math.max(54, Math.min(72, geo.sideW + 20));
      const modeX = geo.outerRight - modeW - 4;
      ctx.save();
      ctx.fillStyle = this.feverMult > 1 ? '#594210' : '#26331a';
      ctx.fillRect(modeX, spdY, modeW, spdH);
      ctx.strokeStyle = this.feverMult > 1 ? '#f6c95b' : '#8a9a4e';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(modeX, spdY, modeW, spdH);
      const diffRaw = String(this.chart?.difficulty || 'NORMAL').toUpperCase();
      const diffShort = diffRaw === 'NORMAL' ? 'NM' : diffRaw === 'HARD' ? 'HD' : diffRaw === 'MAXIMUM' ? 'MX' : diffRaw;
      ctx.fillStyle = this.feverMult > 1 ? '#fde68a' : '#cfe09c';
      ctx.font = '700 8px ui-monospace, Menlo, monospace';
      ctx.fillText(`${this.chart?.mode || '4B'} ${diffShort}`, modeX + modeW * 0.5, spdY + 10);
      ctx.fillStyle = this.feverMult > 1 ? '#f6c95b' : '#eef3e6';
      ctx.font = '900 15px ui-monospace, Menlo, monospace';
      ctx.fillText(this.feverMult > 1 ? `${this.feverMult}X` : `Lv.${this.chart?.level || 1}`, modeX + modeW * 0.5, spdY + 26);
      ctx.restore();
    }

    // 命中菱形光波扩散
    for (const f of this.hitFlares) {
      const p = 1 - Math.max(0, f.life / f.maxLife);
      const easeOut = 1 - (1 - p) * (1 - p);
      const r = 8 + easeOut * f.maxSize;
      const alpha = (1 - p) * (this.reducedMotion ? 0.45 : 0.85);
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(Math.PI / 4);
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = f.color;
      ctx.lineWidth = Math.max(1, 3.2 * (1 - p));
      ctx.strokeRect(-r / 2, -r / 2, r, r);
      if (f.double) {
        const ir = r * 0.68;
        ctx.strokeStyle = '#fef3c7';
        ctx.lineWidth = Math.max(1, 2.4 * (1 - p));
        ctx.strokeRect(-ir / 2, -ir / 2, ir, ir);
      }
      if (!this.reducedMotion) {
        ctx.globalAlpha = alpha * 0.25;
        ctx.fillStyle = f.color;
        ctx.fillRect(-r / 2, -r / 2, r, r);
        // DJMAX 风格十字星芒高光闪
        ctx.rotate(-Math.PI / 4);
        ctx.globalAlpha = alpha * 0.85;
        ctx.fillStyle = '#ffffff';
        const arm = r * (f.double ? 1.15 : 0.92);
        const thick = Math.max(1.5, 4 * (1 - p));
        ctx.fillRect(-arm, -thick / 2, arm * 2, thick);
        ctx.fillRect(-thick / 2, -arm * 0.72, thick, arm * 1.44);
      }
      ctx.restore();
    }

    // 打击粒子
    for (const p of this.particles) {
      const a = Math.max(0, p.life / p.maxLife);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      const sz = (p.size || 6) * (0.65 + 0.35 * a);
      ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;

    // 3D 斜面远端淡出雾化（单次 fillRect destination-in，防止二次 fillRect 擦除下半部跑道）
    if (persp.active) {
      const fadeRatio = clamp(0.14, 0.05, 0.25);
      ctx.save();
      ctx.globalCompositeOperation = 'destination-in';
      const fadeGrad = ctx.createLinearGradient(0, 0, 0, H);
      fadeGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      fadeGrad.addColorStop(fadeRatio, 'rgba(0, 0, 0, 1)');
      fadeGrad.addColorStop(1, 'rgba(0, 0, 0, 1)');
      ctx.fillStyle = fadeGrad;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    // 判定、Combo、FAST/SLOW、误差条、进度条与 READY（透视模式下绘于平面 #gameHudCanvas）
    const centerX = geo.left + geo.width / 2;
    if (persp.active && this.hudCanvas) {
      if (!this.hudCtx) this.hudCtx = this.hudCanvas.getContext('2d');
      const hudW = Math.round(stageW * rawDpr);
      const hudH = Math.round(stageH * rawDpr);
      if (this.hudCanvas.width !== hudW || this.hudCanvas.height !== hudH) {
        this.hudCanvas.width = hudW;
        this.hudCanvas.height = hudH;
      }
      if (this.hudCtx) {
        this.hudCtx.setTransform(rawDpr, 0, 0, rawDpr, 0, 0);
        this.hudCtx.clearRect(0, 0, stageW, stageH);
        this._renderScreenHud(
          this.hudCtx,
          stageW,
          stageH,
          stageW * 0.5,
          persp.judgeScreenY,
          songMs,
          now,
          geo.width * 0.42
        );
      }
    } else {
      if (this.hudCanvas && this.hudCtx) {
        this.hudCtx.setTransform(1, 0, 0, 1, 0, 0);
        this.hudCtx.clearRect(0, 0, this.hudCanvas.width, this.hudCanvas.height);
      }
      this._renderScreenHud(ctx, W, H, centerX, geo.judgeY, songMs, now, geo.width * 0.56);
    }
  }
}
