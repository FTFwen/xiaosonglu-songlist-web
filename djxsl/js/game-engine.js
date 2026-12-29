// djxsl/js/game-engine.js
// DJ.xsl 核心游玩引擎（输入判定、时钟同步、状态机与渲染管线编排）
// 判定配置、3D 透视、绘图原语、音符渲染、机台底座渲染、粒子/HUD 渲染已拆至 ./engine/* 支持独立热替换。

import { beatMsOf, keyLabelsForMode, laneCountForMode, platformForMode, resolveAudioUrl } from '#core/chart-schema';
import { AudioPreloader } from '#core/audio-preloader';
import {
  DEFAULT_MOBILE_NOTE_STYLE,
  DEFAULT_MOBILE_THEME,
  DEFAULT_VISUAL_STYLE,
  getDeckStyle,
  getFeverStyle,
  getHoldStyle,
  getMobileNoteStyle,
  getMobileTheme,
  getNoteSkin,
  getPlayTheme,
  getSideAlertStyle,
} from '#core/play-themes';
import { HitsoundSynth } from '#core/hitsound-packs';
import { clamp, detectReducedMotion, formatKeyCodeShort } from '#core/utils';
import {
  BASE_PIXELS_PER_MS,
  DEFAULT_KEY_CODES_4B,
  DEFAULT_KEY_CODES_6B,
  DEFAULT_KEY_CODES_SIDE,
  HOLD_TAIL_FORGIVENESS_MS,
  JUDGE_VISUAL_SPECS,
  LEAD_IN_MS,
  M8_CATCH_MISS_MS,
  M8_CATCH_PRESS_WINDOW_MS,
  M8_CATCH_SWEEP_EARLY_MS,
  M8_CATCH_SWEEP_LATE_MS,
  PC_REF_JUDGE_Y,
  buildJudgePop,
  getJudgeWindowMaxMs,
  matchJudgeTier,
  resolveVfxIntensity,
} from '#engine/judge-config';
import {
  applyPerspectiveCanvasStyle,
  computePerspectiveConfig,
  mapStagePointToPlane,
  projectPlanePointToStage,
} from '#engine/perspective';
import {
  drawHexagonPath,
  drawHorizontal3Slice,
  drawM8CatchPrism,
  drawRoundedRect,
  drawStarburstPath,
  drawVertical3Slice,
  getSkinSprite,
  safeHexRgb,
  traceChamferRect,
} from '#engine/canvas-primitives';
import * as defaultNoteRenderer from '#engine/note-renderer';
import * as defaultGearRenderer from '#engine/gear-renderer';
import * as defaultVfxHudRenderer from '#engine/vfx-hud-renderer';
import {
  PC_FEVER_DURATION_MS,
  computeNextPcFeverMult,
  computePcFeverChargeDelta,
} from '#engine/pc-fever-logic';
import {
  createPcFeverBgState,
  renderPcFeverBackground,
  triggerPcFeverBgBurst,
} from '#engine/pc-fever-bg-renderer';
import {
  computeEffectiveSongEndMs,
  computeOutroFadeGain,
} from '#engine/outro-fade';

function formatKeyCodeLabel(code) {
  return formatKeyCodeShort(code, 3);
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
    onRestartRequest = null,
    renderers = null,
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
    this.onRestartRequest = typeof onRestartRequest === 'function' ? onRestartRequest : null;
    this._renderers = {
      note: { ...defaultNoteRenderer, ...(renderers?.note || {}) },
      gear: { ...defaultGearRenderer, ...(renderers?.gear || {}) },
      vfx: { ...defaultVfxHudRenderer, ...(renderers?.vfx || {}) },
      hud: { ...defaultVfxHudRenderer, ...(renderers?.hud || {}) },
    };
    this._startSeq = 0;

    this.chart = null;
    this.audioCtx = null;
    this.audioBuffer = null;
    this.loadedAudioUrl = '';
    this.loadedBlobUrl = '';
    this.bufferSource = null;
    this.musicGain = null;
    this._noiseBuffer = null;
    this._loadAbort = null;
    this._lastNoteEndMs = 0;
    this._outroPlan = null;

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
    this._lastMonotonicClockMs = null;

    this.speed = 2.8;
    this.perspectiveTilt = 0; // 0..52 deg（手机横屏 M8 斜面透视倾角，PC 保持 0）
    this._persp = { active: false };
    this.userOffsetMs = 0;
    this.scrollWarnLeadMs = 1800; // 默认 1.8s，支持玩家自由调节 500..5000ms
    this.autoFever = true;
    this.hitSound = true;
    this.hitVolume = 0.7; // 0..1
    this.hitSoundPack = 'auto';
    this._hitsoundSynth = new HitsoundSynth(() => this.audioCtx);
    this.modifiers = {
      mirror: false,
      random: false,
      autoplay: false,
      hidden: false,
      sudden: false,
    };
    this._randomLanePerm = null;
    this.showLyrics = true;
    this.lyricsLine = { currentText: '', nextText: '' };
    this._autoLaneFlashUntil = new Map();
    this.laneCover = 0; // 0..0.6
    this._bgDim = 0.35; // 0..1（与 bgBrightness 互为补数）
    this.playTheme = DEFAULT_VISUAL_STYLE.playTheme;
    this.mobileTheme = DEFAULT_MOBILE_THEME;
    this.mobileNoteStyle = DEFAULT_MOBILE_NOTE_STYLE;
    this.noteSkin = DEFAULT_VISUAL_STYLE.noteSkin;
    this.holdStyle = DEFAULT_VISUAL_STYLE.holdStyle;
    this.sideAlertStyle = DEFAULT_VISUAL_STYLE.sideAlertStyle;
    this.deckStyle = DEFAULT_VISUAL_STYLE.deckStyle;
    this.feverStyle = DEFAULT_VISUAL_STYLE.feverStyle;
    this._vuPeakHold = 0.25;
    this._vuPeakTime = 0;
    this._spriteRefreshQueued = false;
    this._onSpriteReady = () => {
      if (this._spriteRefreshQueued) return;
      this._spriteRefreshQueued = true;
      const run = () => {
        this._spriteRefreshQueued = false;
        if (!this.running || this.paused) this.renderFrame();
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
      else setTimeout(run, 16);
    };
    this.reducedMotion = detectReducedMotion();

    this.keyBindings = {
      '4B': [...DEFAULT_KEY_CODES_4B],
      side4B: [...DEFAULT_KEY_CODES_SIDE],
      '6B': [...DEFAULT_KEY_CODES_6B],
      side6B: [...DEFAULT_KEY_CODES_SIDE],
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
    this._scrollSegments = null;
    this._minScrollMult = 1;

    this.resetStats();
    this.bindEvents();
  }

  _buildScrollMap(scrollChanges) {
    if (!Array.isArray(scrollChanges) || scrollChanges.length === 0) {
      this._scrollSegments = null;
      this._minScrollMult = 1;
      return;
    }
    const sorted = scrollChanges
      .filter((s) => s && Number.isFinite(Number(s.timeMs)) && Number.isFinite(Number(s.speedMult)))
      .map((s) => ({
        timeMs: Math.max(0, Number(s.timeMs)),
        mult: clamp(Number(s.speedMult), 0.4, 2.5),
        label: s.label ? String(s.label) : '',
      }))
      .sort((a, b) => a.timeMs - b.timeMs);
    if (sorted.length === 0) {
      this._scrollSegments = null;
      this._minScrollMult = 1;
      return;
    }
    const segs = [{ timeMs: 0, posMs: 0, mult: 1, label: '' }];
    let minMult = 1;
    for (const ev of sorted) {
      const prev = segs[segs.length - 1];
      if (ev.timeMs <= prev.timeMs) {
        prev.mult = ev.mult;
        prev.label = ev.label;
      } else {
        const nextPos = prev.posMs + (ev.timeMs - prev.timeMs) * prev.mult;
        segs.push({ timeMs: ev.timeMs, posMs: nextPos, mult: ev.mult, label: ev.label });
      }
      if (ev.mult < minMult) minMult = ev.mult;
    }
    this._scrollSegments = segs;
    this._minScrollMult = Math.max(0.4, minMult);
  }

  getVisualPosMs(tMs) {
    const segs = this._scrollSegments;
    if (!segs || segs.length === 0) return tMs;
    if (tMs <= 0) return tMs * segs[0].mult;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segs[mid].timeMs <= tMs) lo = mid;
      else hi = mid - 1;
    }
    const seg = segs[lo];
    return seg.posMs + (tMs - seg.timeMs) * seg.mult;
  }

  getScrollMultAt(tMs) {
    const segs = this._scrollSegments;
    if (!segs || segs.length === 0) return 1;
    if (tMs <= 0) return segs[0].mult;
    let lo = 0;
    let hi = segs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (segs[mid].timeMs <= tMs) lo = mid;
      else hi = mid - 1;
    }
    return segs[lo].mult;
  }

  getUpcomingScrollChange(tMs, leadMs = this.scrollWarnLeadMs) {
    const segs = this._scrollSegments;
    if (!segs || segs.length < 2) return null;
    for (let i = 1; i < segs.length; i++) {
      const seg = segs[i];
      const prev = segs[i - 1];
      const dt = seg.timeMs - tMs;
      if (dt > 0 && dt <= leadMs && Math.abs(seg.mult - prev.mult) >= 0.01) {
        return {
          timeMs: seg.timeMs,
          dt,
          speedMult: seg.mult,
          prevMult: prev.mult,
          label: seg.label || (seg.mult < prev.mult ? 'SLOW' : 'ACCEL'),
        };
      }
      if (dt > leadMs) break;
    }
    return null;
  }

  resetStats() {
    this.combo = 0;
    this.maxCombo = 0;
    this.feverGauge = 0; // 0..100
    this.feverMult = 1; // 1..5
    this.feverActiveMsLeft = 0;
    this.feverStreakTier = 0;
    this.feverDurationMs = PC_FEVER_DURATION_MS;
    this._feverBgState = createPcFeverBgState();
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
    this._lastScrollWarnTimeMs = -1;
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

  setVisualStyle({ playTheme, noteSkin, holdStyle, sideAlertStyle, deckStyle, feverStyle } = {}) {
    if (playTheme !== undefined) this.playTheme = getPlayTheme(playTheme).id;
    if (noteSkin !== undefined) this.noteSkin = getNoteSkin(noteSkin).id;
    if (holdStyle !== undefined) this.holdStyle = getHoldStyle(holdStyle).id;
    if (sideAlertStyle !== undefined) this.sideAlertStyle = getSideAlertStyle(sideAlertStyle).id;
    if (deckStyle !== undefined) this.deckStyle = getDeckStyle(deckStyle).id;
    if (feverStyle !== undefined) this.feverStyle = getFeverStyle(feverStyle).id;
    if (!this.running || this.paused) this.renderFrame();
  }

  setHitSoundPack(packId) {
    this.hitSoundPack = String(packId || 'auto').trim() || 'auto';
  }

  setMobileTheme(id) {
    this.mobileTheme = getMobileTheme(id).id;
    if (!this.running || this.paused) this.renderFrame();
  }

  setMobileNoteStyle(id) {
    this.mobileNoteStyle = getMobileNoteStyle(id).id;
    if (!this.running || this.paused) this.renderFrame();
  }

  previewHitSoundPack(packId) {
    this.ensureAudioContext();
    this._hitsoundSynth.preview(this._resolveEffectivePack(packId ?? this.hitSoundPack), this.hitVolume);
  }

  _resolveEffectivePack(packId = this.hitSoundPack) {
    return packId === 'auto' ? this._themeDefaultPack() : (packId || 'forest-crisp');
  }

  _themeDefaultPack() {
    switch (this.playTheme) {
      case 'tablet-academy':
      case 'pure-focus':
        return 'pjsk-flick';
      case 'cyber-respect':
        return 'cyber-pulse';
      case 'piano-concert':
        return 'piano-felt';
      case 'arcade-bms':
        return 'arcade-micro';
      default:
        return 'forest-crisp';
    }
  }

  setModifiers(mods = {}) {
    const next = {
      mirror: Boolean(mods.mirror),
      random: Boolean(mods.random),
      autoplay: Boolean(mods.autoplay),
      hidden: Boolean(mods.hidden),
      sudden: Boolean(mods.sudden),
    };
    this.modifiers = next;
    if (!this.running && this.chart) {
      this.prepareNoteStates(0);
      this.renderFrame();
    }
  }

  setLyricsState({ show, line } = {}) {
    if (show !== undefined) this.showLyrics = Boolean(show);
    if (line !== undefined) {
      this.lyricsLine = line && typeof line === 'object'
        ? { currentText: String(line.currentText || ''), nextText: String(line.nextText || '') }
        : { currentText: '', nextText: '' };
    }
  }

  _buildRandomLanePerm(laneCount) {
    const perm = Array.from({ length: laneCount }, (_, i) => i);
    for (let i = laneCount - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [perm[i], perm[j]] = [perm[j], perm[i]];
    }
    if (perm.every((v, idx) => v === idx) && laneCount >= 2) {
      [perm[0], perm[1]] = [perm[1], perm[0]];
    }
    return perm;
  }

  _mapNoteForModifiers(note, laneCount, isM8, perm) {
    let lane = note.lane;
    const isSide = lane === 'L' || lane === 'R' || note.type === 'side' || note.type === 'side_hold';
    const span = isM8 && !isSide ? Math.max(1, Number(note.span) || 1) : 1;

    if (this.modifiers.mirror) {
      if (isSide) {
        lane = lane === 'L' ? 'R' : 'L';
      } else if (typeof lane === 'number') {
        lane = isM8 ? Math.max(0, 8 - lane - span) : (laneCount - 1 - lane);
      }
    }
    if (this.modifiers.random && perm && !isSide && typeof lane === 'number') {
      if (isM8) {
        lane = span > 1 ? Math.max(0, 8 - lane - span) : (perm[lane] ?? lane);
      } else {
        lane = perm[lane] ?? lane;
      }
    }
    return lane;
  }

  _noteVisibilityAlpha(y, topY, judgeY) {
    const hidden = this.modifiers?.hidden;
    const sudden = this.modifiers?.sudden;
    if (!hidden && !sudden) return 1;
    const span = Math.max(80, judgeY - topY);
    const t = clamp((y - topY) / span, 0, 1);
    let alpha = 1;
    if (hidden) {
      if (t >= 0.66) alpha = Math.min(alpha, clamp((0.90 - t) / 0.24, 0, 1));
    }
    if (sudden) {
      if (t <= 0.44) alpha = Math.min(alpha, clamp((t - 0.28) / 0.16, 0, 1));
    }
    return alpha;
  }

  getAudioOutputLatencySec() {
    if (!this.audioCtx || this.useFallbackAudio) return 0;
    try {
      if (typeof this.audioCtx.getOutputTimestamp === 'function') {
        const ts = this.audioCtx.getOutputTimestamp();
        if (ts && Number(ts.contextTime) > 0 && Number(ts.performanceTime) > 0) {
          const perfNow = typeof performance !== 'undefined' ? performance.now() : 0;
          if (perfNow > 0) {
            const playedCtxTime = ts.contextTime + (perfNow - ts.performanceTime) / 1000;
            const lat = this.audioCtx.currentTime - playedCtxTime;
            if (Number.isFinite(lat) && lat >= 0 && lat <= 0.28) return lat;
          }
        }
      }
    } catch {}
    const base = Number(this.audioCtx.baseLatency) || 0;
    const out = Number(this.audioCtx.outputLatency) || 0;
    return clamp(base + out, 0, 0.28);
  }

  setKeyBindings(bindings = {}) {
    if (Array.isArray(bindings['4B']) && bindings['4B'].length === 4) {
      this.keyBindings['4B'] = bindings['4B'].map((c) => String(c));
    }
    if (Array.isArray(bindings['6B']) && bindings['6B'].length === 6) {
      this.keyBindings['6B'] = bindings['6B'].map((c) => String(c));
    }
    if (Array.isArray(bindings.side4B) && bindings.side4B.length === 2) {
      this.keyBindings.side4B = bindings.side4B.map((c) => String(c));
    }
    if (Array.isArray(bindings.side6B) && bindings.side6B.length === 2) {
      this.keyBindings.side6B = bindings.side6B.map((c) => String(c));
    }
    if (Array.isArray(bindings.side) && bindings.side.length === 2) {
      this.keyBindings.side = bindings.side.map((c) => String(c));
      if (!Array.isArray(bindings.side4B)) this.keyBindings.side4B = [...this.keyBindings.side];
      if (!Array.isArray(bindings.side6B)) this.keyBindings.side6B = [...this.keyBindings.side];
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

  getSideKeyLabels(mode = this.chart?.mode || '4B') {
    const safeKey = mode === '6B' ? 'side6B' : 'side4B';
    const codes = this.keyBindings[safeKey] || this.keyBindings.side;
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
      this._refreshOutroPlan();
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

    this._buildScrollMap(chart?.scrollChanges);
    this.prepareNoteStates(0);
    this._refreshOutroPlan();
    this.renderFrame();
    this.emitHud(true);
  }

  _refreshOutroPlan() {
    let lastEnd = 0;
    const rawNotes = this.chart?.notes || [];
    for (const n of rawNotes) {
      const e = Number(n?.type === 'hold' || n?.type === 'side_hold' ? n?.endMs ?? n?.timeMs : n?.timeMs) || 0;
      if (e > lastEnd) lastEnd = e;
    }
    this._lastNoteEndMs = lastEnd;
    this._outroPlan = computeEffectiveSongEndMs({
      chart: this.chart,
      lastNoteEndMs: lastEnd,
      audioBuffer: this.audioBuffer,
    });
  }

  prepareNoteStates(fromMs = 0) {
    this.resetStats();
    this._autoLaneFlashUntil?.clear?.();
    if (!this.chart) return;
    const isM8 = this.chart.mode === 'M8';
    const laneCount = laneCountForMode(this.chart.mode || '4B');
    const perm = this.modifiers?.random ? this._buildRandomLanePerm(laneCount) : null;
    this._randomLanePerm = perm;
    let units = 0;
    this.notesState = (this.chart.notes || [])
      .filter((n) => (n.type === 'hold' || n.type === 'side_hold' ? n.endMs ?? n.timeMs : n.timeMs) >= fromMs - 100)
      .map((n) => {
        const mappedLane = this._mapNoteForModifiers(n, laneCount, isM8, perm);
        // 彻底去掉 Hold / SideHold 尾判；全部 6 类音符各计 1 个判定单元
        units += 1;
        return {
          ...n,
          lane: mappedLane,
          headJudged: false,
          headTier: null,
          missed: false,
          holding: false,
          releasedEarly: false,
          headBroken: false,
          failMs: null,
          tailDone: n.type !== 'hold' && n.type !== 'side_hold',
        };
      });
    this.totalUnits = Math.max(1, units);
  }

  async start(fromMs = 0) {
    if (!this.chart) return false;
    const startSeq = ++this._startSeq;
    const wasPaused = this.paused;
    this.stopAudioPlayback();
    this.ensureAudioContext();
    this.startedFromZero = fromMs <= 0;
    this.prepareNoteStates(fromMs);

    const targetChart = this.chart;
    const targetUrl = resolveAudioUrl(targetChart.audioUrl);

    // 强制 100% 全曲内存缓存完成再进入 Lead-in，杜绝中途拉流卡顿
    this.isLoadingAudio = true;
    const ready = await this.ensureAudioReady();
    if (startSeq !== this._startSeq) {
      return false;
    }
    this.isLoadingAudio = false;

    if (
      !ready.ok ||
      ready.aborted ||
      this.chart !== targetChart ||
      resolveAudioUrl(this.chart?.audioUrl) !== targetUrl
    ) {
      this.running = false;
      this.paused = false;
      if (wasPaused) this.onPauseChange(false);
      return false;
    }

    this.finished = false;
    this.paused = false;
    if (wasPaused) this.onPauseChange(false);
    this.running = true;
    this.audioStarted = false;
    this.startSongMs = fromMs > 0 ? Math.max(0, fromMs - 1000) : -LEAD_IN_MS;
    this.currentSongMs = this.startSongMs;
    this.startCtxTime = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
    this.lastFrameTime = performance.now();
    this._lastMonotonicClockMs = null;

    if (this.startSongMs >= 0) {
      this.beginAudioAt(this.startSongMs);
    }

    this.emitHud(true);
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    if (typeof requestAnimationFrame === 'function') this.rafId = requestAnimationFrame((ts) => this.loop(ts));
    return true;
  }

  beginAudioAt(songMs) {
    if (this.audioStarted) return;
    // 启动前先释放可能残留的旧音轨，防止 WebAudio 与 fallback <audio> 双路叠加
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
    this.audioStarted = true;
    const offsetSec = Math.max(0, songMs / 1000);
    // 统一记录基准时钟，确保静音谱面与 fallback <audio> 结尾收尾段也能持续推进至结算
    this.startSongMs = offsetSec * 1000;
    this.startCtxTime = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
    this._fallbackBaseSongMs = null;
    this._fallbackBasePerfMs = null;
    this._lastMonotonicClockMs = null;
    if (this.audioBuffer && this.audioCtx && !this.useFallbackAudio) {
      try {
        const src = this.audioCtx.createBufferSource();
        src.buffer = this.audioBuffer;
        const gainNode = typeof this.audioCtx.createGain === 'function' ? this.audioCtx.createGain() : null;
        if (gainNode) {
          gainNode.gain.value = 1;
          src.connect(gainNode);
          gainNode.connect(this.audioCtx.destination);
          this.musicGain = gainNode;
        } else {
          src.connect(this.audioCtx.destination);
          this.musicGain = null;
        }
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
        this.fallbackAudio.volume = 1;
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
    if (this.musicGain) {
      try {
        this.musicGain.disconnect();
      } catch {}
      this.musicGain = null;
    }
    if (this.fallbackAudio) {
      try {
        this.fallbackAudio.pause();
        this.fallbackAudio.volume = 1;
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
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
      this.renderFrame();
      this.onPauseChange(true);
      this.onStatus('已暂停（按 Esc 或点击继续恢复）');
    } else {
      this.paused = false;
      this.ensureAudioContext();
      this.startSongMs = this.pausedSongMs;
      this.startCtxTime = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
      this.audioStarted = false;
      this._lastMonotonicClockMs = null;
      if (this.pausedSongMs >= 0) {
        this.beginAudioAt(this.pausedSongMs);
      }
      this.lastFrameTime = performance.now();
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
      if (typeof requestAnimationFrame === 'function') this.rafId = requestAnimationFrame((ts) => this.loop(ts));
      this.onPauseChange(false);
      this.onStatus('继续演奏');
    }
  }

  stop() {
    this._startSeq += 1;
    this.running = false;
    this.paused = false;
    this.isLoadingAudio = false;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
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
      const latencySec = this.getAudioOutputLatencySec();
      let ms = this.startSongMs + (this.audioCtx.currentTime - this.startCtxTime - latencySec) * 1000;
      if (this._lastMonotonicClockMs !== null && ms < this._lastMonotonicClockMs && (this._lastMonotonicClockMs - ms) < 300) {
        ms = this._lastMonotonicClockMs;
      }
      this._lastMonotonicClockMs = ms;
      return ms;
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
    if (!this.hitSound || !this.audioCtx) return;
    this._hitsoundSynth.playTap(this._resolveEffectivePack(), isSide, this.hitVolume);
  }

  playCatchSound() {
    if (!this.hitSound || !this.audioCtx) return;
    this._hitsoundSynth.playCatch(this._resolveEffectivePack(), this.hitVolume);
  }

  playCriticalSound(isSide = false) {
    if (!this.hitSound || !this.audioCtx) return;
    this._hitsoundSynth.playCritical(this._resolveEffectivePack(), isSide, this.hitVolume);
  }

  playHoldEndSound(isSide = false) {
    if (!this.hitSound || !this.audioCtx) return;
    this._hitsoundSynth.playHoldEnd(this._resolveEffectivePack(), isSide, this.hitVolume);
  }

  playScrollWarningCue(isSlow = false) {
    if (!this.hitSound || !this.audioCtx || this.hitVolume <= 0.001) return;
    try {
      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const vol = clamp(this.hitVolume * 0.24, 0.04, 0.22);
      const freqs = isSlow ? [660, 494] : [523.25, 783.99];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        const t0 = now + idx * 0.065;
        osc.frequency.setValueAtTime(f, t0);
        g.gain.setValueAtTime(vol, t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
        osc.connect(g);
        g.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.15);
      });
    } catch {}
  }

  activateFever() {
    const isM8 = this.chart?.mode === 'M8';
    if (isM8) {
      if (this.feverGauge < 100 || this.feverMult >= 5) return;
      this.feverMult = Math.min(5, this.feverMult + 1);
      this.feverGauge = 0;
      this.feverActiveMsLeft = 10000;
    } else {
      if (this.feverGauge < 100 - 1e-6 || this.feverActiveMsLeft > 0) return;
      const { streakTier, mult } = computeNextPcFeverMult(this.feverStreakTier);
      this.feverStreakTier = streakTier;
      this.feverMult = mult;
      this.feverDurationMs = PC_FEVER_DURATION_MS;
      this.feverActiveMsLeft = PC_FEVER_DURATION_MS;
      this.feverGauge = 100;
      triggerPcFeverBgBurst(this._feverBgState);
    }
    if (this.hitSound && this.audioCtx) {
      this._hitsoundSynth.playFever(this._resolveEffectivePack(), this.hitVolume);
    }
  }

  buildJudgePop(tierKind, label, diffText = '', diffColor = '#eef3e6', born = performance.now()) {
    return buildJudgePop(tierKind, label, diffText, diffColor, born);
  }

  applyJudgment(tier, diffMs, note, isSideMiss = false) {
    this.judgedUnits++;
    this.accSum += tier.value;

    const now = performance.now();

    if (isSideMiss) {
      // DJMax Respect V 规则：侧轨漏按只扣准确率（Rate/Score），不断 Combo
      this.counts.sideMiss++;
      this.judgePop = this.buildJudgePop('sideMiss', 'SIDE MISS', '', '#eef3e6', now);
      return;
    }

    this.counts[tier.key]++;
    if (tier.breaksCombo) {
      this.combo = 0;
      this.comboPulse = 0;
      this.feverMult = 1;
      this.feverStreakTier = 0;
      this.feverGauge = 0;
      this.feverActiveMsLeft = 0;
      if (note) this._triggerBadVfx(note);
    } else {
      const inc = Math.max(1, this.feverMult);
      this.combo += inc;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.comboPulse = this.reducedMotion ? 0.15 : 1.0;
      const isCritical = note?.type === 'critical';
      const isM8 = this.chart?.mode === 'M8';
      if (isM8) {
        // 手机端 M8 严格保持既有 Fever 充能节奏不变
        const feverBase = tier.value >= 0.99 ? 4.2 : tier.value >= 0.75 ? 3.2 : 1.8;
        this.feverGauge = Math.min(100, this.feverGauge + feverBase * (isCritical ? 2.2 : 1));
        if (this.autoFever && this.feverGauge >= 100) {
          this.activateFever();
        }
      } else if (this.feverActiveMsLeft <= 0) {
        // PC 端按曲目总物量自适应蓄力，全曲约触发 2～3 次 Fever
        const delta = computePcFeverChargeDelta({
          totalUnits: this.totalUnits,
          tierValue: tier.value,
          isCritical,
        });
        this.feverGauge = Math.min(100, this.feverGauge + delta);
        if (this.feverGauge >= 100 - 1e-6) this.feverGauge = 100;
        if (this.autoFever && this.feverGauge >= 100) {
          this.activateFever();
        }
      }
      if (isCritical) {
        this._triggerHitVfx(note, tier, true);
      } else {
        this._triggerHitVfx(note, tier, false);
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

    const resolvedKind = tier.tierKind || this._resolveVfxIntensity(tier, note?.type === 'critical');
    this.judgePop = this.buildJudgePop(resolvedKind, tier.label, diffText, diffColor, now);
  }

  getJudgeWindowMaxMs(isM8 = this.chart?.mode === 'M8') {
    return getJudgeWindowMaxMs(isM8);
  }

  matchTier(absMs, isCritical = false, isM8 = this.chart?.mode === 'M8') {
    return matchJudgeTier(absMs, isCritical, isM8);
  }

  handleLanePress(lane) {
    this.lanePressed.add(lane);
    this.laneFlash.set(lane, 1.0);
    if (!this.running || this.paused || !this.chart) return;

    // 实时亚帧级判定时钟：直接读取 liveMs，不使用上一帧缓存的 this.currentSongMs
    const liveMs = this.getClockMs();
    const judgeTime = liveMs - this.userOffsetMs;

    // 匹配待判音符（PC 4B/6B 对齐 DJMAX ±195ms；catch 支持 ±150ms）
    let bestNote = null;
    let bestAbs = Infinity;
    let bestDiff = 0;

    for (const n of this.notesState) {
      if (n.headJudged || n.missed || n.lane !== lane) continue;
      const diff = judgeTime - n.timeMs;
      const abs = Math.abs(diff);
      const maxWin = n.type === 'catch' ? M8_CATCH_PRESS_WINDOW_MS : this.getJudgeWindowMaxMs(false);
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
      const catchTier = { maxAbs: M8_CATCH_PRESS_WINDOW_MS, label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false };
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
        // 起按已 BREAK：进入变暗下落态并直接完结，绝不再追加第二次 BREAK
        bestNote.headBroken = true;
        bestNote.failMs = bestNote.timeMs;
        bestNote.tailDone = true;
      }
    }
  }

  penalizeHoldEarlyRelease(hold, releaseMs = null) {
    if (!hold || hold.tailDone || hold.releasedEarly) return;
    const rawFailMs = Number.isFinite(releaseMs) ? releaseMs : (this.getClockMs() - this.userOffsetMs);
    const endBound = Number.isFinite(hold.endMs) ? hold.endMs : hold.timeMs;
    hold.failMs = Math.max(hold.timeMs, Math.min(endBound, rawFailMs));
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
      this.judgePop = this.buildJudgePop('sideMiss', 'SIDE MISS', '松手过早', '#ffd4a3', performance.now());
    } else {
      this.counts.brk++;
      this.combo = 0;
      this.comboPulse = 0;
      this.feverMult = 1;
      this.feverGauge = 0;
      this.feverActiveMsLeft = 0;
      this._triggerBadVfx(hold);
      this.judgePop = this.buildJudgePop('bad', 'BAD', '提前松手', '#fecdd3', performance.now());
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
        this.penalizeHoldEarlyRelease(hold, judgeTime);
      }
    }
  }

  laneFromKeyCode(code) {
    if (!this.chart) return null;
    const mode = this.chart.mode === '6B' ? '6B' : '4B';
    const sideKey = mode === '6B' ? 'side6B' : 'side4B';
    const side = this.keyBindings[sideKey] || this.keyBindings.side || DEFAULT_KEY_CODES_SIDE;
    if (code === side[0]) return 'L';
    if (code === side[1]) return 'R';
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
    const { insetBottom } = this._readSafeInsets();
    return computePerspectiveConfig({
      stageW,
      stageH,
      isMobileLandscape: this.chart?.mode === 'M8',
      perspectiveTilt: this.perspectiveTilt,
      insetBottom,
    });
  }

  projectPlanePointToStage(xPlane, yPlane, persp = this._persp) {
    return projectPlanePointToStage(xPlane, yPlane, persp);
  }

  mapStagePointToPlane(sx, sy, persp = this._persp) {
    return mapStagePointToPlane(sx, sy, persp);
  }

  applyPerspectiveCanvasStyle(persp) {
    applyPerspectiveCanvasStyle(this.canvas, persp);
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
        if (this.paused) this.onPauseChange(false);
        if (this.onRestartRequest) this.onRestartRequest();
        else this.start(0);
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
      const maxWin = n.type === 'catch' ? M8_CATCH_PRESS_WINDOW_MS : this.getJudgeWindowMaxMs(true);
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
      const catchTier = { maxAbs: M8_CATCH_PRESS_WINDOW_MS, label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false };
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
        bestNote.headBroken = true;
        bestNote.failMs = bestNote.timeMs;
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
            this.penalizeHoldEarlyRelease(hold, judgeTime);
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
      if (judgeTime < n.timeMs - M8_CATCH_SWEEP_EARLY_MS || judgeTime > n.timeMs + M8_CATCH_SWEEP_LATE_MS) continue;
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
        const catchTier = { maxAbs: M8_CATCH_SWEEP_LATE_MS, label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false };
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
      const baseBottom = Math.max(78, Math.min(118, stageH * 0.225));
      const bottomMargin = persp?.active
        ? persp.bottomMargin
        : Math.min(cssH * 0.30, baseBottom + insetBottom);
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
    const isNarrowPreview = cssW < 700;
    const themeObj = getPlayTheme(this.playTheme);
    const deckObj = getDeckStyle(this.deckStyle);
    const feverObj = getFeverStyle(this.feverStyle);
    const fl = themeObj.frameLayout || {
      topMarginRatio: 0.02, bottomMarginRatio: 0.018, crownStyle: 'gold-bar',
      crownH: 10, crownOverhang: 4, bezelW: 16, silhouette: 'forest-pilaster', innerGlassSheen: false,
    };
    const dl = deckObj.deckLayout || {
      shape: 'stepped-rounded', widthScale: 1.2, heightRatio: 0.215,
      minH: 132, maxH: 172, neckH: 0, keybedRatio: 0.42,
      keyStyle: 'round-aperture', speedStyle: 'vinyl-clean', scoreMode: 'rate-grade', badgeStyle: 'medallion',
    };
    const fv = feverObj.feverLayout || { mount: 'deck-shoulder-vines', sideGap: 0, wingReserve: 72 };

    const previewScale = isNarrowPreview ? clamp(cssW / 600, 0.56, 0.90) : 1;
    const sideGap = isNarrowPreview ? 4 : 6;
    const bezelW = Math.max(isNarrowPreview ? 7 : 10, Math.round(fl.bezelW * previewScale));
    const wingReserve = Math.round((fv.wingReserve || 28) * (isNarrowPreview ? previewScale * 0.84 : 1));
    const widthScale = Math.max(1.0, Number(dl.widthScale) || 1.0);
    const availW = Math.max(240, cssW - (isNarrowPreview ? 10 : 28));
    const maxOuterForDeck = (availW - bezelW * 2) / widthScale;
    const maxOuterForWings = availW - bezelW * 2 - wingReserve * 2;
    const maxOuter = Math.max(180, Math.min(maxOuterForDeck, maxOuterForWings));
    const maxLaneW = isNarrowPreview ? 58 : (laneCount >= 6 ? 68 : 78);
    const minLaneW = isNarrowPreview ? 28 : 44;
    const targetOuterFrac = isNarrowPreview ? maxOuter : Math.min(maxOuter, cssW * 0.44);
    const laneW = Math.round(clamp(Math.floor(targetOuterFrac / (laneCount + 1.56)), minLaneW, maxLaneW));
    const sideW = Math.max(isNarrowPreview ? 22 : 34, Math.round(laneW * 0.72));
    const width = laneW * laneCount;
    const left = Math.round((cssW - width) / 2);
    const right = left + width;
    const sideLeftX = left - sideGap - sideW;
    const sideRightX = right + sideGap;
    const outerLeft = sideLeftX;
    const outerRight = sideRightX + sideW;
    const outerWidth = outerRight - outerLeft;

    const topMargin = Math.round(clamp(cssH * fl.topMarginRatio, 6, 20));
    const bottomMargin = Math.round(clamp(cssH * fl.bottomMarginRatio, 4, 16));
    const crownH = Math.round(fl.crownH * (isNarrowPreview ? 0.72 : 1));
    const neckH = Math.round((dl.neckH || 0) * (isNarrowPreview ? 0.72 : 1));
    let deckH = Math.round(clamp(cssH * dl.heightRatio, dl.minH * (isNarrowPreview ? 0.82 : 1), dl.maxH));
    // 保证 cssH >= 540 时 judgeY >= 368，严守 SIDE TRACK 预警与 COMBO 安全带不变量
    if (cssH >= 540) {
      const maxDeckTotal = Math.max(110, Math.min(cssH * 0.32, cssH - 368));
      const over = (deckH + neckH + bottomMargin) - maxDeckTotal;
      if (over > 0) deckH = Math.max(104, Math.round(deckH - over));
    }
    const judgeY = cssH - bottomMargin - deckH - neckH;
    const trackTop = topMargin + crownH;

    const upperFrameLeft = outerLeft - bezelW;
    const upperFrameRight = outerRight + bezelW;
    const upperFrameW = upperFrameRight - upperFrameLeft;
    const deckW = Math.min(cssW - (isNarrowPreview ? 6 : 16), Math.round(upperFrameW * widthScale));
    const deckLeft = Math.round((cssW - deckW) / 2);
    const deckRight = deckLeft + deckW;
    const deckTop = judgeY + neckH;
    const deckBot = deckTop + deckH;
    const keybedH = Math.round(deckH * clamp(dl.keybedRatio || 0.44, 0.34, 0.56));
    const fasciaTop = deckTop + keybedH;
    const fasciaH = Math.max(36, deckBot - fasciaTop);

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
      top: trackTop,
      judgeY,
      bottomDeckH: cssH - judgeY,
      isM8: false,
      cabinet: {
        topMargin,
        bottomMargin,
        crownH,
        crownOverhang: Math.round((fl.crownOverhang || 0) * (isNarrowPreview ? 0.65 : 1)),
        trackTop,
        highwayBot: judgeY,
        neckH,
        upperFrameLeft,
        upperFrameRight,
        upperFrameW,
        bezelW,
        deckLeft,
        deckRight,
        deckW,
        deckTop,
        deckH,
        deckBot,
        keybedH,
        fasciaTop,
        fasciaH,
        isNarrowPreview,
        fl,
        dl,
        fv,
      },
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

  _resolveVfxIntensity(tier, isCritical = false) {
    return resolveVfxIntensity(tier, isCritical);
  }

  _themeParticleShapes(vfxStyle) {
    return this._renderers.vfx.themeParticleShapes(vfxStyle);
  }

  _triggerHitVfx(note, tier, isCritical = false) {
    this._renderers.vfx.triggerHitVfx(this, note, tier, isCritical);
  }

  _triggerBadVfx(note) {
    this._renderers.vfx.triggerBadVfx(this, note);
  }

  spawnParticles(laneOrNote, color, count = 8, options = {}) {
    this._renderers.vfx.spawnParticles(this, laneOrNote, color, count, options);
  }

  spawnHitFlare(laneOrNote, color, isDouble = false, options = {}) {
    this._renderers.vfx.spawnHitFlare(this, laneOrNote, color, isDouble, options);
  }

  updateVisualEffects(dtSec) {
    this._renderers.vfx.updateVisualEffects(this, dtSec);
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
      songMs: this.currentSongMs,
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
      const isM8Fever = this.chart?.mode === 'M8';
      this.feverActiveMsLeft = Math.max(0, this.feverActiveMsLeft - dtSec * 1000);
      if (!isM8Fever) {
        const dur = Math.max(1, this.feverDurationMs || PC_FEVER_DURATION_MS);
        this.feverGauge = (this.feverActiveMsLeft / dur) * 100;
      }
      if (this.feverActiveMsLeft <= 0 && this.feverMult > 1) {
        this.feverMult = 1;
        if (!isM8Fever) this.feverGauge = 0;
      }
    }

    // 自动释放演示按键闪光
    const perfNow = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this._autoLaneFlashUntil && this._autoLaneFlashUntil.size > 0) {
      for (const [k, until] of this._autoLaneFlashUntil.entries()) {
        if (perfNow >= until) {
          this._autoLaneFlashUntil.delete(k);
          if (!this.activeHolds.has(k)) this.lanePressed.delete(k);
        }
      }
    }

    // 处理漏判（Miss / Side Miss，Hold 漏判也只判 1 次 BREAK）、AutoPlay 演示与 Hold 平滑完结（绝不调用 applyJudgment）
    const isM8 = this.chart?.mode === 'M8';
    const isAuto = Boolean(this.modifiers?.autoplay);
    for (const n of this.notesState) {
      if (isAuto && !n.headJudged && !n.missed && judgeTime >= n.timeMs) {
        if (n.type === 'catch' && !isM8) {
          n.headJudged = true;
          continue;
        }
        const isSide = n.type === 'side' || n.type === 'side_hold' || n.lane === 'L' || n.lane === 'R';
        n.headJudged = true;
        if (n.type === 'critical') this.playCriticalSound(isSide);
        else if (n.type === 'catch') this.playCatchSound();
        else this.playHitSound(isSide);
        const autoTier = isM8
          ? { maxAbs: 55, label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false }
          : { maxAbs: 42, label: 'MAX 100%', tierKind: 'max', key: 'j100', value: 1.0, color: '#ffe57f', breaksCombo: false };
        this.applyJudgment(autoTier, 0, n, false);
        this.lanePressed.add(n.lane);
        this.laneFlash.set(n.lane, 1);
        this._autoLaneFlashUntil?.set(n.lane, perfNow + 95);
        if (n.type === 'hold' || n.type === 'side_hold') {
          n.holding = true;
          this.activeHolds.set(isM8 ? n.id : n.lane, n);
        }
        continue;
      }

      // catch（滑键/接音）：仅移动端 M8 启用横滑接音；PC 模式已取消滑键
      if (n.type === 'catch' && !n.headJudged && !n.missed) {
        if (!isM8) {
          n.headJudged = true;
          continue;
        }
        let caught = false;
        if (judgeTime >= n.timeMs - M8_CATCH_SWEEP_EARLY_MS && judgeTime <= n.timeMs + M8_CATCH_SWEEP_LATE_MS) {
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
          const catchTier = { maxAbs: M8_CATCH_SWEEP_LATE_MS, label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false };
          this.applyJudgment(catchTier, judgeTime - n.timeMs, n, false);
          continue;
        }
        if (judgeTime - n.timeMs > M8_CATCH_MISS_MS) {
          n.missed = true;
          this.applyJudgment(
            { key: 'brk', label: 'BAD', tierKind: 'bad', value: 0, color: '#ef4444', breaksCombo: true },
            null,
            n,
            false
          );
        }
        continue;
      }

      if (!n.headJudged && !n.missed && judgeTime - n.timeMs > this.getJudgeWindowMaxMs(isM8)) {
        n.missed = true;
        const isSideMiss = n.type === 'side' || n.type === 'side_hold' || n.lane === 'L' || n.lane === 'R';
        if (isSideMiss) {
          this.applyJudgment({ key: 'sideMiss', value: 0, breaksCombo: false }, null, n, true);
        } else {
          this.applyJudgment(
            { key: 'brk', label: 'BAD', tierKind: 'bad', value: 0, color: '#ef4444', breaksCombo: true },
            null,
            n,
            false
          );
        }
        if (n.type === 'hold' || n.type === 'side_hold') {
          n.failMs = n.timeMs;
          n.tailDone = true;
        }
      } else if ((n.type === 'hold' || n.type === 'side_hold') && n.headJudged && !n.tailDone) {
        if (n.holding) {
          if (judgeTime >= n.endMs) {
            n.tailDone = true;
            n.holding = false;
            const holdKey = isM8 ? n.id : n.lane;
            this.activeHolds.delete(holdKey);
            if (isAuto) this.lanePressed.delete(n.lane);
            this.playHoldEndSound(n.type === 'side_hold' || n.lane === 'L' || n.lane === 'R');
            // 尾端平滑完结：零扣分、不调用 applyJudgment
          }
        } else if (judgeTime >= n.endMs) {
          n.tailDone = true;
        }
      }
    }

    // 统一更新 Hold 火花、光束衰减、Combo 弹跳、冲击波与打击粒子
    this.updateVisualEffects(dtSec);

    // 清理过期误差刻度
    const now = performance.now();
    while (this.errorHistory.length > 0 && now - this.errorHistory[0].born > 3600) {
      this.errorHistory.shift();
    }

    // 检测曲目结束（支持末尾真实静音尾声柔和淡出并提前收尾）
    const outroPlan = this._outroPlan;
    const endMs = outroPlan?.endMs ?? (this.chart?.durationMs || 180000) + 1200;
    if (outroPlan?.isEarlySilentOutro && outroPlan.fadeStartMs !== null && this.currentSongMs >= outroPlan.fadeStartMs) {
      const gain = computeOutroFadeGain(this.currentSongMs, outroPlan.fadeStartMs, endMs);
      if (this.musicGain?.gain) {
        this.musicGain.gain.value = gain;
      } else if (this.fallbackAudio) {
        try {
          this.fallbackAudio.volume = Math.max(0, Math.min(1, gain));
        } catch {}
      }
    }
    if (this.currentSongMs >= endMs) {
      this.finishSong();
    }
  }

  finishSong() {
    if (this.finished) return;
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
      modifiers: { ...this.modifiers },
      isAutoPlay: Boolean(this.modifiers?.autoplay),
      isRandomMod: Boolean(this.modifiers?.random),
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
    this._renderers.hud.renderScreenHud(this, hudCtx, hudW, hudH, centerX, hudJudgeY, songMs, now, barWidth);
  }

  computeSideTrackWarnings(visualSongMs, leadMs = 1600) {
    return this._renderers.note.computeSideTrackWarnings(this, visualSongMs, leadMs);
  }

  _drawRoundedRect(ctx, x, y, w, h, r) {
    drawRoundedRect(ctx, x, y, w, h, r);
  }

  _traceChamferRect(ctx, x, y, w, h, c) {
    traceChamferRect(ctx, x, y, w, h, c);
  }

  getSideWarningBoxY(geo, boxH) {
    return this._renderers.note.getSideWarningBoxY(geo, boxH);
  }

  _drawSideTrackWarnings(ctx, geo, warn, sideKeyLabels, now) {
    this._renderers.note.drawSideTrackWarnings(this, ctx, geo, warn, sideKeyLabels, now);
  }

  _safeHexRgb(hex, fallback = [16, 185, 129]) {
    return safeHexRgb(hex, fallback);
  }

  _drawStarburstPath(ctx, cx, cy, outerR, innerR, points = 4) {
    drawStarburstPath(ctx, cx, cy, outerR, innerR, points);
  }

  _drawHexagonPath(ctx, cx, cy, r) {
    drawHexagonPath(ctx, cx, cy, r);
  }

  _drawStyledTapNote(ctx, lx, y, lw, nh, isOuter, theme, noteSkin, laneIndex = 0, laneCount = 4) {
    this._renderers.note.drawStyledTapNote(this, ctx, lx, y, lw, nh, isOuter, theme, noteSkin, laneIndex, laneCount);
  }

  _isHoldDimmed(note) {
    return this._renderers.note.isHoldDimmed(note);
  }

  _drawM8CatchPrism(ctx, cx, y, rw, rh, mPal = null) {
    drawM8CatchPrism(ctx, cx, y, rw, rh, mPal);
  }

  _drawStyledHoldBody(ctx, lx, topY, lw, bodyH, yHead, capH, holding, isDimmed, isSideHold, theme, holdStyle, now, noteSkin = this.noteSkin, showHeadCap = true) {
    this._renderers.note.drawStyledHoldBody(this, ctx, lx, topY, lw, bodyH, yHead, capH, holding, isDimmed, isSideHold, theme, holdStyle, now, noteSkin, showHeadCap);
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
    const mNoteStyle = geo.isM8 ? getMobileNoteStyle(this.mobileNoteStyle) : null;
    const mHoldCapH = 12 * noteScaleY * (mNoteStyle ? mNoteStyle.holdCapScale : 1);
    const mTapH = 16 * noteScaleY * (mNoteStyle ? mNoteStyle.heightScale : 1);
    const mCatchRh = 11 * noteScaleY * (mNoteStyle ? mNoteStyle.catchHeightScale : 1);
    const mCritH = 17 * noteScaleY * (mNoteStyle ? Math.min(1.55, 0.35 + 0.65 * mNoteStyle.heightScale) : 1);
    const songMs = this.currentSongMs;
    const visualSongMs = songMs - (Number(this.userOffsetMs) || 0);
    const curVisPos = this.getVisualPosMs(visualSongMs);
    const yOf = (t) => geo.judgeY - (this.getVisualPosMs(t) - curVisPos) * pxPerMs;
    const curScrollMult = this.getScrollMultAt(visualSongMs);
    const now = performance.now();
    const rawBgDim = Number(this.bgDim);
    const bgDim = Number.isFinite(rawBgDim) ? clamp(rawBgDim, 0, 1) : 0.15;
    const themeObj = getPlayTheme(this.playTheme);
    const theme = themeObj.palette;
    const mThemeObj = geo.isM8 ? getMobileTheme(this.mobileTheme) : null;
    const mPal = mThemeObj ? mThemeObj.palette : null;
    const isStyledM8 = Boolean(mPal && mPal.noteStyle !== 'minimal');
    const gearStyle = themeObj.gearStyle || 'forest';
    const deckStyle = getDeckStyle(this.deckStyle).id;
    const feverStyle = getFeverStyle(this.feverStyle).id;
    const noteSkin = getNoteSkin(this.noteSkin).id;
    const holdStyle = getHoldStyle(this.holdStyle).id;

    // 舞台外侧柔和深橄榄暗化遮罩：PC 背景亮度由 .play-bg-layer / .play-bg-scrim 控制，Canvas 保持透明以露出森系原画
    if (geo.isM8 && !isStyledM8 && bgDim > 0.01 && !persp.active) {
      ctx.fillStyle = `rgba(42, 52, 28, ${bgDim * 0.72})`;
      ctx.fillRect(0, 0, W, H);
    }

    // 轨道背景框：M8 采用 Deemo×Cytus 无框宽舞台（支持 1:1 主题跑道）；PC 采用居中 Gear 机台
    const sideKeyLabels = this.getSideKeyLabels();
    if (geo.isM8) {
      const stageGrad = ctx.createLinearGradient(0, 0, 0, H);
      if (isStyledM8) {
        stageGrad.addColorStop(0, mPal.runwayTop);
        stageGrad.addColorStop(persp.active ? 0.32 : 0.48, mPal.runwayMid);
        stageGrad.addColorStop(1, mPal.runwayBot);
      } else {
        stageGrad.addColorStop(0, `rgba(20, 28, 18, ${persp.active ? 0.12 : Math.min(0.88, 0.72 + bgDim * 0.16)})`);
        stageGrad.addColorStop(persp.active ? 0.18 : 0.5, `rgba(20, 28, 18, ${Math.min(0.90, 0.74 + bgDim * 0.16)})`);
        stageGrad.addColorStop(1, `rgba(18, 25, 16, ${Math.min(0.95, 0.86 + bgDim * 0.09)})`);
      }
      ctx.fillStyle = stageGrad;
      ctx.fillRect(geo.left, 0, geo.width, H);
      if (persp.active || isStyledM8) {
        ctx.fillStyle = isStyledM8
          ? (this.feverMult > 1 ? mPal.railFever : mPal.railNormal)
          : (this.feverMult > 1 ? 'rgba(246, 201, 91, 0.82)' : 'rgba(182, 209, 100, 0.62)');
        ctx.fillRect(geo.left - 3, 0, 3, H);
        ctx.fillRect(geo.right, 0, 3, H);
        ctx.fillStyle = isStyledM8 ? mPal.railInnerLine : 'rgba(253, 247, 216, 0.34)';
        ctx.fillRect(geo.left, 0, 1.2, H);
        ctx.fillRect(geo.right - 1.2, 0, 1.2, H);
      }
    } else {
      const cab = geo.cabinet;
      const frameStyle = themeObj.frameStyle || 'forest';
      const isFever = this.feverMult > 1;
      const frameLeft = cab.upperFrameLeft;
      const frameRight = cab.upperFrameRight;
      const frameW = cab.upperFrameW;

      // PC 端专属 Fever 舞台背景动效（逆向裁剪严格挖空中央打歌机台，确保零干扰）
      renderPcFeverBackground(this, ctx, geo, W, H, theme, bgDim, now);

      // 5 区域声明式上轨框与顶冠（灯箱 / 雕花檐口 / 八角装甲 / 一体化平板外壳）
      this._drawGearUpperFrame(ctx, geo, theme, themeObj, isFever, now);

      // 左右侧翼与异形 Fever 能量机构（挂于上轨框外侧 / 扎根底座肩部，严格等比）
      this._drawGearFeverAndWings(ctx, geo, theme, themeObj, feverStyle, frameLeft, frameRight, W, H, now);

      // 侧轨顶部键位标签 + SIDE（随 geo.top 下移，绝不撞顶冠）
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '700 10px ui-monospace, Menlo, monospace';
      ctx.fillStyle = frameStyle === 'tablet' ? '#bae6fd' : 'rgba(253, 230, 138, 0.86)';
      ctx.fillText(sideKeyLabels[0] || 'L⇧', geo.sideLeftX + geo.sideW * 0.5, geo.top + 17);
      ctx.fillText(sideKeyLabels[1] || 'R⇧', geo.sideRightX + geo.sideW * 0.5, geo.top + 17);
      ctx.font = '700 7.5px ui-monospace, Menlo, monospace';
      ctx.fillStyle = frameStyle === 'tablet' ? 'rgba(186, 230, 253, 0.62)' : 'rgba(253, 230, 138, 0.56)';
      ctx.fillText('SIDE', geo.sideLeftX + geo.sideW * 0.5, geo.top + 29);
      ctx.fillText('SIDE', geo.sideRightX + geo.sideW * 0.5, geo.top + 29);
      ctx.restore();
    }

    // 主轨视口裁剪（PC 从 geo.top 到 geo.judgeY，确保音符与拍线绝不穿出顶冠/装甲框）
    const laneTopY = geo.isM8 ? 0 : geo.top;
    const laneBottomY = geo.isM8 ? H : geo.judgeY;
    const clipActive = !geo.isM8 && typeof ctx.clip === 'function';
    if (clipActive) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(geo.outerLeft - 2, laneTopY, geo.outerWidth + 4, Math.max(10, laneBottomY - laneTopY + 14));
      ctx.clip();
    }

    // 主轨底色、谐波导引弦、按键光束与按住 Hold 脉冲光柱
    for (let i = 0; i < geo.laneCount; i++) {
      const lx = geo.left + i * geo.laneW;
      ctx.fillStyle = i % 2 === 0 ? theme.laneAltA : theme.laneAltB;
      ctx.fillRect(lx, laneTopY, geo.laneW, laneBottomY - laneTopY);

      const isDown = this.lanePressed.has(i);
      const isHolding = geo.isM8
        ? [...this.activeHolds.values()].some((h) => h.holding && i >= h.lane && i < h.lane + Math.max(1, Number(h.span) || 1))
        : this.activeHolds.has(i);
      const flash = this.laneFlash.get(i) || 0;
      if (isDown || flash > 0 || isHolding) {
        const pulse = isHolding && !this.reducedMotion ? 0.5 + 0.5 * Math.sin(now * 0.016) : 0;
        const rawA = Math.max(
          isHolding ? 0.16 + pulse * 0.06 : isDown ? 0.12 : 0,
          flash * (this.reducedMotion ? 0.11 : 0.18)
        );
        const a = geo.isM8 ? rawA * 0.78 : rawA;
        const beamH = Math.min(laneBottomY - laneTopY, geo.isM8 ? (isHolding ? 145 : 96) : (isHolding ? 250 : 190));
        const grad = ctx.createLinearGradient(0, geo.judgeY, 0, Math.max(laneTopY, geo.judgeY - beamH));
        if (isHolding) {
          const [r, g, b] = theme.beamHold;
          grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${a})`);
          grad.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${a * 0.28})`);
          grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        } else {
          const [r, g, b] = theme.beamMain;
          grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${a})`);
          grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        }
        ctx.fillStyle = grad;
        ctx.fillRect(lx, Math.max(laneTopY, geo.judgeY - beamH), geo.laneW, beamH);
      }

      if (i > 0) {
        ctx.strokeStyle = geo.isM8
          ? i === 4
            ? (mPal?.centerDivider || 'rgba(253, 247, 216, 0.28)')
            : (mPal?.laneDivider || 'rgba(203, 219, 173, 0.14)')
          : theme.laneDivider;
        ctx.lineWidth = geo.isM8 && i === 4 ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(lx, laneTopY);
        ctx.lineTo(lx, laneBottomY);
        ctx.stroke();
      }
    }

    // 独立左右外侧轨高亮光束（严格限制在 sideLeftX / sideRightX 内，绝不与主轨重叠）
    if (!geo.isM8) {
      const [sr, sg, sb] = theme.beamSide;
      for (const side of ['L', 'R']) {
        const isHoldingSide = this.activeHolds.get(side)?.type === 'side_hold';
        if (isHoldingSide || this.lanePressed.has(side) || (this.laneFlash.get(side) || 0) > 0) {
          const sx = side === 'L' ? geo.sideLeftX : geo.sideRightX;
          const pulse = isHoldingSide && !this.reducedMotion ? 0.5 + 0.5 * Math.sin(now * 0.02) : 0;
          const a = Math.max(
            isHoldingSide ? 0.19 + pulse * 0.07 : this.lanePressed.has(side) ? 0.13 : 0,
            (this.laneFlash.get(side) || 0) * (this.reducedMotion ? 0.11 : 0.19)
          );
          const beamH = Math.min(laneBottomY - laneTopY, isHoldingSide ? 260 : 170);
          const grad = ctx.createLinearGradient(0, geo.judgeY, 0, Math.max(laneTopY, geo.judgeY - beamH));
          grad.addColorStop(0, `rgba(${sr}, ${sg}, ${sb}, ${a})`);
          grad.addColorStop(1, `rgba(${sr}, ${sg}, ${sb}, 0)`);
          ctx.fillStyle = grad;
          ctx.fillRect(sx, Math.max(laneTopY, geo.judgeY - beamH), geo.sideW, beamH);
        }
      }
    }

    // 绘制小节线与拍线（PC 跨 [outerLeft, outerRight]）
    if (this.chart) {
      const beatMs = beatMsOf(this.chart.bpm);
      const offsetMs = this.chart.offsetMs || 0;
      const minVisMs = visualSongMs - 180;
      const maxVisMs = visualSongMs + (geo.judgeY - laneTopY + 80) / (pxPerMs * Math.max(0.4, this._minScrollMult || 1));
      const firstBeat = Math.max(0, Math.floor((minVisMs - offsetMs) / beatMs));
      const lastBeat = Math.ceil((maxVisMs - offsetMs) / beatMs);
      for (let b = firstBeat; b <= lastBeat; b++) {
        const t = offsetMs + b * beatMs;
        const y = yOf(t);
        if (y < laneTopY - 4 || y > laneBottomY) continue;
        const isBar = b % 4 === 0;
        ctx.strokeStyle = isBar ? 'rgba(203,219,173,0.28)' : 'rgba(203,219,173,0.08)';
        ctx.lineWidth = isBar ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(geo.outerLeft, y);
        ctx.lineTo(geo.outerRight, y);
        ctx.stroke();
      }
    }

    // （侧键高亮预警已移至最上层：所有音符、长条、粒子绘制完成后渲染，避免被长条遮挡）

    // 绘制独立左右外侧轨飞翼长按（side_hold，无尾判；失活后变暗灰继续随谱下落至底边）
    if (!geo.isM8) {
      for (const n of this.notesState) {
        const isDimmed = this._isHoldDimmed(n);
        if (n.type !== 'side_hold' || (n.tailDone && !isDimmed)) continue;
        const headT = n.holding
          ? Math.max(visualSongMs, n.timeMs)
          : (n.releasedEarly && Number.isFinite(n.failMs)
            ? Math.max(n.timeMs, Math.min(n.endMs, n.failMs))
            : n.timeMs);
        const yHead = yOf(headT);
        const yTail = yOf(n.endMs);
        if (yTail > H + 30 || yHead < -40) continue;
        const visA = this._noteVisibilityAlpha(isDimmed ? Math.min(yHead, geo.judgeY) : yHead, laneTopY, geo.judgeY);
        if (visA <= 0.01) continue;
        const sx = (n.lane === 'L' ? geo.sideLeftX : geo.sideRightX) + 4;
        const sw = Math.max(12, geo.sideW - 8);
        const drawHeadY = Math.min(yHead, H + 30);
        const topY = Math.min(drawHeadY, yTail);
        const bodyH = Math.max(8, Math.abs(drawHeadY - yTail));
        const showHeadCap = yHead <= H + 16;
        ctx.save();
        if (visA < 0.999) ctx.globalAlpha = visA;
        this._drawStyledHoldBody(ctx, sx, topY, sw, bodyH, yHead, 13, n.holding, isDimmed, true, theme, holdStyle, now, noteSkin, showHeadCap);
        ctx.restore();
      }

      // 绘制独立左右外侧轨单键（优先使用 note-side 琥珀金 3D 切角透明精灵，居中叠锐利方向标）
      const sideSprite = getSkinSprite('note-side', this._onSpriteReady);
      for (const n of this.notesState) {
        if (n.type !== 'side' || n.headJudged || n.missed) continue;
        const y = yOf(n.timeMs);
        if (y < -30 || y > H + 40) continue;
        const visA = this._noteVisibilityAlpha(y, laneTopY, geo.judgeY);
        if (visA <= 0.01) continue;
        ctx.save();
        ctx.globalAlpha = visA;
        const isLeft = n.lane === 'L';
        const sx = (isLeft ? geo.sideLeftX : geo.sideRightX) + 2;
        const sw = Math.max(14, geo.sideW - 4);
        if (sideSprite && typeof ctx.drawImage === 'function') {
          const sRatio = sideSprite.naturalWidth / Math.max(1, sideSprite.naturalHeight);
          const drawW = sw * 1.02;
          const drawH = Math.max(14, Math.min(24, drawW / sRatio));
          ctx.drawImage(sideSprite, sx + (sw - drawW) * 0.5, y - drawH * 0.5, drawW, drawH);
          ctx.fillStyle = '#3b1d06';
          ctx.font = 'bold 9px ui-monospace, Menlo, monospace';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(isLeft ? '◀' : '▶', sx + sw * 0.5, y + 0.5);
          ctx.restore();
          continue;
        }
        const chamfer = 4.5;
        ctx.beginPath();
        ctx.moveTo(sx + chamfer, y - 9);
        ctx.lineTo(sx + sw - chamfer, y - 9);
        ctx.lineTo(sx + sw, y);
        ctx.lineTo(sx + sw - chamfer, y + 9);
        ctx.lineTo(sx + chamfer, y + 9);
        ctx.lineTo(sx, y);
        ctx.closePath();
        ctx.strokeStyle = theme.noteDarkRim || '#2a1608';
        ctx.lineWidth = 2.8;
        ctx.stroke();
        if (typeof ctx.createLinearGradient === 'function') {
          const sg = ctx.createLinearGradient(0, y - 9, 0, y + 9);
          sg.addColorStop(0, theme.sideNoteEdge);
          sg.addColorStop(0.45, theme.sideNote);
          sg.addColorStop(1, '#92400e');
          ctx.fillStyle = sg;
        } else {
          ctx.fillStyle = theme.sideNote;
        }
        ctx.fill();
        ctx.strokeStyle = theme.sideNoteEdge;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.fillStyle = theme.sideNoteCore;
        ctx.fillRect(sx + 6, y - 2.5, Math.max(4, sw - 12), 5);
        ctx.fillStyle = '#3b1d06';
        ctx.font = 'bold 9px ui-monospace, Menlo, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(isLeft ? '◀' : '▶', sx + sw * 0.5, y + 0.5);
        ctx.restore();
      }
    }

    // 仅移动端 M8 绘制相邻异轨 catch 绯樱双层流光引导滑轨；PC 模式已取消滑键
    if (geo.isM8) {
      const activeCatches = this.notesState.filter((n) => n.type === 'catch');
      const segs = [];
      for (let i = 1; i < activeCatches.length; i++) {
        const a = activeCatches[i - 1];
        const b = activeCatches[i];
        const dt = b.timeMs - a.timeMs;
        if (dt <= 0 || dt > 240) continue;
        if (Math.abs(b.lane - a.lane) > 2) continue;
        if (b.headJudged && a.headJudged) continue;
        const ya = yOf(a.timeMs);
        const yb = yOf(b.timeMs);
        if (Math.min(ya, yb) > H + 40 || Math.max(ya, yb) < -40) continue;
        segs.push([this._laneCenterX(a, geo), ya, this._laneCenterX(b, geo), yb]);
      }
      if (segs.length > 0) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.strokeStyle = mPal?.catchTrack || 'rgba(244, 63, 94, 0.42)';
        ctx.lineWidth = Math.max(11, geo.laneW * 0.30);
        ctx.beginPath();
        for (const [xa, ya, xb, yb] of segs) {
          ctx.moveTo(xa, ya);
          ctx.lineTo(xb, yb);
        }
        ctx.stroke();

        ctx.strokeStyle = mPal?.catchTrackDash || 'rgba(255, 255, 255, 0.78)';
        ctx.lineWidth = 2.2;
        if (typeof ctx.setLineDash === 'function') {
          ctx.setLineDash([6, 7]);
          ctx.lineDashOffset = this.reducedMotion ? 0 : -((now * 0.045) % 13);
        }
        ctx.beginPath();
        for (const [xa, ya, xb, yb] of segs) {
          ctx.moveTo(xa, ya);
          ctx.lineTo(xb, yb);
        }
        ctx.stroke();
        if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
        ctx.restore();
      }
    }

    // 多键同按 Hold 同步连接高光线（仅 PC 模式：同时起按的 DF / JK 等双押长条）
    if (!geo.isM8) {
      const activeHoldGroups = new Map();
      for (const n of this.notesState) {
        if (n.type !== 'hold' || n.tailDone || n.missed || n.holding) continue;
        const yHead = yOf(n.timeMs);
        if (yHead < -30 || yHead > geo.judgeY + 20) continue;
        let grp = activeHoldGroups.get(n.timeMs);
        if (!grp) {
          grp = [];
          activeHoldGroups.set(n.timeMs, grp);
        }
        grp.push(n);
      }
      ctx.save();
      ctx.strokeStyle = theme.holdChordLine;
      ctx.lineWidth = 3;
      for (const grp of activeHoldGroups.values()) {
        if (grp.length < 2) continue;
        let minX = Infinity;
        let maxX = -Infinity;
        const yHead = yOf(grp[0].timeMs);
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

    // 绘制 Hold 长条（支持 4 套长条样式，M8 支持 span 1..3，兼容 Hidden/Sudden；失活后变暗灰继续随谱下落至底边）
    for (const n of this.notesState) {
      const isDimmed = this._isHoldDimmed(n);
      if (n.type !== 'hold' || (n.tailDone && !isDimmed)) continue;
      const span = geo.isM8 ? Math.max(1, Number(n.span) || 1) : 1;
      const headT = n.holding
        ? Math.max(visualSongMs, n.timeMs)
        : (n.releasedEarly && Number.isFinite(n.failMs)
          ? Math.max(n.timeMs, Math.min(n.endMs, n.failMs))
          : n.timeMs);
      const yHead = yOf(headT);
      const yTail = yOf(n.endMs);
      if (yTail > H + 30 || yHead < -40) continue;
      const visA = this._noteVisibilityAlpha(isDimmed ? Math.min(yHead, geo.judgeY) : yHead, laneTopY, geo.judgeY);
      if (visA <= 0.01) continue;
      const lx = geo.left + n.lane * geo.laneW + 6;
      const lw = geo.laneW * span - 12;
      const drawHeadY = Math.min(yHead, H + 30);
      const topY = Math.min(drawHeadY, yTail);
      const bodyH = Math.max(8, Math.abs(drawHeadY - yTail));
      const showHeadCap = yHead <= H + 16;
      ctx.save();
      if (visA < 0.999) ctx.globalAlpha = visA;
      const holdTheme = isStyledM8
        ? {
            ...theme,
            holdBody: mPal.holdBody,
            holdBodyActive: mPal.holdBodyActive,
            holdEdge: mPal.holdEdge,
            holdCap: mPal.holdCap,
          }
        : theme;
      const effHoldStyle = isStyledM8 ? (mPal.noteStyle === 'halo-glass' ? 'crystal' : 'ribbon') : holdStyle;
      this._drawStyledHoldBody(ctx, lx, topY, lw, bodyH, yHead, mHoldCapH, n.holding, isDimmed, false, holdTheme, effHoldStyle, now, noteSkin, showHeadCap);
      ctx.restore();
    }

    // 绘制普通 Tap 音符（PC 支持 5 套掉落音符样式；M8 保留 span 琴键条 + 收缩光环，兼容 Hidden/Sudden）
    for (const n of this.notesState) {
      if (n.type !== 'tap' || n.headJudged || n.missed) continue;
      const y = yOf(n.timeMs);
      if (y < -30 || y > H + 30) continue;
      const visA = this._noteVisibilityAlpha(y, laneTopY, geo.judgeY);
      if (visA <= 0.01) continue;
      const span = geo.isM8 ? Math.max(1, Number(n.span) || 1) : 1;
      const lx = geo.left + n.lane * geo.laneW + 4;
      const lw = geo.laneW * span - 8;

      ctx.save();
      if (visA < 0.999) ctx.globalAlpha = visA;
      if (geo.isM8) {
        const dt = n.timeMs - visualSongMs;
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
        this._renderers.note.drawM8TapNote(ctx, lx, y, lw, mTapH, span, n.lane, mNoteStyle, isStyledM8, mPal);
      } else {
        const isOuter = n.lane === 0 || n.lane === geo.laneCount - 1;
        this._drawStyledTapNote(ctx, lx, y, lw, 14, isOuter, theme, noteSkin, n.lane, geo.laneCount);
      }
      ctx.restore();
    }

    // 仅移动端 M8 绘制滑键 / 接音（catch）：方案 A · 绯樱菱晶双翼滑梭
    if (geo.isM8) {
      for (const n of this.notesState) {
        if (n.type !== 'catch' || n.headJudged || n.missed) continue;
        const y = yOf(n.timeMs);
        if (y < -30 || y > H + 30) continue;
        const visA = this._noteVisibilityAlpha(y, laneTopY, geo.judgeY);
        if (visA <= 0.01) continue;
        ctx.save();
        if (visA < 0.999) ctx.globalAlpha = visA;
        const span = Math.max(1, Number(n.span) || 1);
        const cx = this._laneCenterX(n, geo);
        const rw = geo.laneW * span * 0.44;
        const rh = mCatchRh;
        this._drawM8CatchPrism(ctx, cx, y, rw, rh, mPal);
        ctx.restore();
      }
    }

    // 绘制黄金重音（critical）：金冠双翼金属渐变音符条（紧凑辉光不糊眼）
    for (const n of this.notesState) {
      if (n.type !== 'critical' || n.headJudged || n.missed) continue;
      const y = yOf(n.timeMs);
      if (y < -30 || y > H + 30) continue;
      const visA = this._noteVisibilityAlpha(y, laneTopY, geo.judgeY);
      if (visA <= 0.01) continue;
      const isSide = n.lane === 'L' || n.lane === 'R';
      if (geo.isM8 && isSide) continue;
      const span = geo.isM8 && !isSide ? Math.max(1, Number(n.span) || 1) : 1;
      const lx = isSide
        ? (n.lane === 'L' ? geo.sideLeftX : geo.sideRightX) + 2
        : geo.left + n.lane * geo.laneW + 1;
      const lw = isSide ? Math.max(14, geo.sideW - 4) : geo.laneW * span - 2;
      const ch = mCritH;
      const chIn = ch * (6.5 / 17);
      const cx = lx + lw * 0.5;
      ctx.save();
      if (visA < 0.999) ctx.globalAlpha = visA;
      if (typeof ctx.createRadialGradient === 'function') {
        const glow = ctx.createRadialGradient(cx, y, ch * 0.2, cx, y, lw * 0.58);
        glow.addColorStop(0, 'rgba(251, 191, 36, 0.34)');
        glow.addColorStop(1, 'rgba(251, 191, 36, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(lx - 8, y - ch, lw + 16, ch * 2);
      }
      this._drawRoundedRect(ctx, lx, y - ch * 0.5, lw, ch, 3);
      ctx.strokeStyle = '#451a03';
      ctx.lineWidth = 3.0;
      ctx.stroke();
      if (typeof ctx.createLinearGradient === 'function') {
        const cg = ctx.createLinearGradient(0, y - ch * 0.5, 0, y + ch * 0.5);
        cg.addColorStop(0, isStyledM8 ? mPal.criticalTop : '#ffffff');
        cg.addColorStop(0.24, isStyledM8 ? mPal.criticalMid : theme.criticalCore);
        cg.addColorStop(0.62, isStyledM8 ? mPal.criticalMid : theme.criticalMain);
        cg.addColorStop(1, isStyledM8 ? mPal.criticalBot : '#b45309');
        ctx.fillStyle = cg;
      } else {
        ctx.fillStyle = isStyledM8 ? mPal.criticalMid : theme.criticalMain;
      }
      ctx.fill();
      ctx.strokeStyle = theme.criticalCore;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = theme.criticalCore;
      ctx.fillRect(lx + 5, y - chIn * 0.5, Math.max(4, lw - 10), chIn);
      ctx.fillStyle = theme.criticalMain;
      ctx.beginPath();
      ctx.moveTo(lx, y - ch * 0.5);
      ctx.lineTo(lx - 5.5, y - ch * 0.5 - 4.5);
      ctx.lineTo(lx + 6, y - ch * 0.5);
      ctx.moveTo(lx + lw, y - ch * 0.5);
      ctx.lineTo(lx + lw + 5.5, y - ch * 0.5 - 4.5);
      ctx.lineTo(lx + lw - 6, y - ch * 0.5);
      ctx.fill();
      ctx.fillStyle = '#78350f';
      ctx.font = 'bold 10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('✦', cx, y + 0.5);
      ctx.restore();
    }

    // 轨道上挡板（Sudden+ / Lane Cover，跨 [outerLeft, outerRight]，从 laneTopY 起算）
    const coverRatio = clamp(Number(this.laneCover) || 0, 0, 0.6);
    if (coverRatio > 0.005) {
      const coverH = Math.round((geo.judgeY - laneTopY) * coverRatio);
      const coverGrad = ctx.createLinearGradient(0, laneTopY, 0, laneTopY + coverH);
      coverGrad.addColorStop(0, 'rgba(10, 14, 11, 0.96)');
      coverGrad.addColorStop(0.88, 'rgba(18, 25, 20, 0.94)');
      coverGrad.addColorStop(1, 'rgba(28, 38, 30, 0.98)');
      ctx.fillStyle = coverGrad;
      ctx.fillRect(geo.outerLeft - 2, laneTopY, geo.outerWidth + 4, coverH);
      ctx.fillStyle = theme.judgeMain || 'rgba(182, 209, 100, 0.72)';
      ctx.fillRect(geo.outerLeft - 2, laneTopY + coverH - 2, geo.outerWidth + 4, 2);
    }

    // 结束主轨视口裁剪（确保判定线发光与下底座完全不被裁剪）
    if (clipActive) {
      ctx.restore();
    }

    // 判定线（M8 采用 1:1 主题发光触控判定线 + 双层同心波纹；无底部键盘键帽 box）
    if (geo.isM8) {
      ctx.save();
      const jGlow = isStyledM8
        ? (this.feverMult > 1 ? mPal.judgeGlowFever : mPal.judgeGlow)
        : (this.feverMult > 1 ? 'rgba(246, 201, 91, 0.24)' : 'rgba(182, 209, 100, 0.2)');
      const jMain = isStyledM8
        ? (this.feverMult > 1 ? mPal.judgeFever : mPal.judgeMain)
        : (this.feverMult > 1 ? '#f6c95b' : '#b6d164');
      const jCore = isStyledM8 ? mPal.judgeCore : '#fdf7d8';
      ctx.fillStyle = jGlow;
      ctx.fillRect(geo.left, geo.judgeY - 10, geo.width, 20);
      ctx.fillStyle = jMain;
      ctx.fillRect(geo.left, geo.judgeY - 3, geo.width, 6);
      ctx.fillStyle = jCore;
      ctx.fillRect(geo.left, geo.judgeY - 1, geo.width, 2);
      if (isStyledM8 && mPal.judgeTicks) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        for (let k = 0; k <= geo.laneCount; k++) {
          const tx = geo.left + k * geo.laneW;
          ctx.fillRect(tx - 0.8, geo.judgeY - (k === 4 ? 8 : 5), 1.6, k === 4 ? 16 : 10);
        }
      }
      ctx.restore();

      // 实时触控点双层同心波纹光晕
      if (this.activePointers.size > 0) {
        ctx.save();
        const rPrim = isStyledM8 ? mPal.ripplePrimary : 'rgba(253, 247, 216, 0.65)';
        const rSec = isStyledM8 ? mPal.rippleSecondary : 'rgba(52, 211, 153, 0.28)';
        for (const ptr of this.activePointers.values()) {
          const r = this.reducedMotion ? 11 : 14 + 2.5 * Math.sin(now * 0.025);
          const rg = ctx.createRadialGradient(ptr.x, geo.judgeY, 1, ptr.x, geo.judgeY, r * 1.25);
          rg.addColorStop(0, rPrim);
          rg.addColorStop(0.55, rSec);
          rg.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(ptr.x, geo.judgeY, r * 1.25, 0, Math.PI * 2);
          ctx.fill();
          if (isStyledM8) {
            ctx.strokeStyle = rPrim;
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.arc(ptr.x, geo.judgeY, r * 0.85, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = rSec;
            ctx.lineWidth = 0.9;
            ctx.beginPath();
            ctx.arc(ptr.x, geo.judgeY, r * 1.18, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
    } else {
      // 判定线跨 [outerLeft, outerRight]：随主题切换配色
      ctx.fillStyle = theme.judgeSide;
      ctx.fillRect(geo.sideLeftX - 4, geo.judgeY - 3, geo.sideW + 4, 6);
      ctx.fillRect(geo.sideRightX, geo.judgeY - 3, geo.sideW + 4, 6);
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(geo.sideLeftX - 2, geo.judgeY - 1, geo.sideW + 2, 2);
      ctx.fillRect(geo.sideRightX, geo.judgeY - 1, geo.sideW + 2, 2);

      ctx.fillStyle = this.feverMult > 1 ? theme.judgeFever : theme.judgeMain;
      ctx.fillRect(geo.left, geo.judgeY - 3, geo.width, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(geo.left, geo.judgeY - 1, geo.width, 2);

      // ====== PC 机台底座区（6 套差异化底座 + 按键/分数/速度/等级仪表，参考 DJMAX/Deemo/EZ2ON/BA/Cytus/RACING） ======
      this._drawGearBottomDeck(ctx, geo, theme, deckStyle, feverStyle, sideKeyLabels, curScrollMult, W, H, now);
    }

    // Hold 持续按住时的平稳柔和暖金/主题双同心细光环 + 轻电弧火花（松手即止，不过曝）
    if (this.activeHolds.size > 0) {
      const [hr, hg, hb] = theme.beamHold || [114, 240, 220];
      const [sr, sg, sb] = theme.beamSide || [251, 191, 36];
      const pulse = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(now * 0.014);
      const rot = this.reducedMotion ? Math.PI / 4 : now * 0.0022;
      for (const hold of this.activeHolds.values()) {
        if (!hold?.holding) continue;
        const isSide = hold.type === 'side_hold' || hold.lane === 'L' || hold.lane === 'R';
        const hx = this._laneCenterX(hold, geo);
        const hy = geo.judgeY;
        const span = geo.isM8 ? Math.max(1, Number(hold.span) || 1) : 1;
        const laneW = geo.isM8 ? Math.min(geo.laneW * 0.72, 46) : (isSide ? geo.sideW : geo.laneW * Math.min(2, span));
        const [rr, rg, rb] = isSide ? [sr, sg, sb] : [hr, hg, hb];
        const ringR = laneW * (geo.isM8 ? (0.26 + pulse * 0.05) : (0.34 + pulse * 0.08));

        ctx.save();
        // 平稳柔光核（收敛不刺眼）
        if (typeof ctx.createRadialGradient === 'function') {
          const glowR = ringR * (geo.isM8 ? 1.15 : 1.45);
          const glow = ctx.createRadialGradient(hx, hy, 2, hx, hy, glowR);
          glow.addColorStop(0, geo.isM8 ? 'rgba(255, 251, 235, 0.30)' : 'rgba(255, 251, 235, 0.45)');
          glow.addColorStop(0.5, `rgba(${rr}, ${rg}, ${rb}, ${(geo.isM8 ? 0.14 : 0.22) + pulse * 0.06})`);
          glow.addColorStop(1, `rgba(${rr}, ${rg}, ${rb}, 0)`);
          ctx.fillStyle = glow;
          ctx.beginPath();
          ctx.arc(hx, hy, glowR, 0, Math.PI * 2);
          ctx.fill();
        }
        // 外圈细暖金环 + 内圈主题细环
        ctx.strokeStyle = `rgba(253, 224, 71, ${(geo.isM8 ? 0.44 : 0.55) + pulse * 0.14})`;
        ctx.lineWidth = geo.isM8 ? 1.2 : 1.6;
        if (typeof ctx.ellipse === 'function') {
          ctx.beginPath();
          ctx.ellipse(hx, hy, ringR * 1.12, ringR * 0.56, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(hx, hy, ringR, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.strokeStyle = `rgba(${rr}, ${rg}, ${rb}, ${(geo.isM8 ? 0.54 : 0.68) + pulse * 0.14})`;
        ctx.lineWidth = geo.isM8 ? 1.1 : 1.4;
        ctx.beginPath();
        ctx.arc(hx, hy, ringR * 0.62, 0, Math.PI * 2);
        ctx.stroke();

        // 轻柔 45° 小星芒与微电弧（手游 M8 仅保留中心微星，去掉锯齿电弧防止干扰读谱）
        if (!this.reducedMotion) {
          ctx.translate(hx, hy);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = geo.isM8 ? 'rgba(255, 251, 235, 0.58)' : 'rgba(255, 251, 235, 0.72)';
          const sArm = laneW * (geo.isM8 ? (0.18 + pulse * 0.04) : (0.28 + pulse * 0.06));
          this._drawStarburstPath(ctx, 0, 0, sArm, sArm, geo.isM8 ? 1.0 : 1.3);
          ctx.fill();
          ctx.rotate(-Math.PI / 4);
          if (!geo.isM8) {
            // PC 机台两侧水平细电弧微闪
            ctx.strokeStyle = `rgba(253, 230, 138, ${0.42 + pulse * 0.25})`;
            ctx.lineWidth = 1.1;
            for (const dir of [-1, 1]) {
              const j = Math.sin(now * 0.045 + dir) * 2.5;
              ctx.beginPath();
              ctx.moveTo(dir * ringR * 0.65, 0);
              ctx.lineTo(dir * ringR * 0.96, -3 + j);
              ctx.lineTo(dir * ringR * 1.24, 2 - j * 0.6);
              ctx.stroke();
            }
          }
          // 极轻量旋转刻度点
          ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
          for (let k = 0; k < 2; k++) {
            const ang = rot + k * Math.PI;
            ctx.beginPath();
            ctx.arc(Math.cos(ang) * ringR * 1.04, Math.sin(ang) * ringR * 0.5, geo.isM8 ? 1.2 : 1.6, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    // 命中与失误特效：4/5 档差异化色彩与层级（CRITICAL / MAX / PERFECT 双环星芒电弧；GREAT 粉单环柔星；GOOD 紧凑天蓝单环；BAD 暗红收缩断裂 X 纹）
    for (const f of this.hitFlares) {
      const p = 1 - Math.max(0, f.life / f.maxLife);
      const easeOut = 1 - (1 - p) * (1 - p) * (1 - p);
      const alpha = (1 - p) * (this.reducedMotion ? 0.38 : 0.88);
      const vfxStyle = f.vfxStyle || theme.vfxStyle || 'forest';
      const isMinimal = vfxStyle === 'minimal';
      const isBad = f.intensity === 'bad';
      const isCritical = f.intensity === 'critical';
      const isMax = f.intensity === 'max';
      const isPerfect = f.intensity === 'perfect';
      const isGreat = f.intensity === 'great';
      const isGood = f.intensity === 'good';
      const isM8Flare = Boolean(f.isM8);
      const baseW = f.laneW || f.maxSize || 64;

      ctx.save();
      ctx.translate(f.x, f.y);

      // BAD 专属分支：暗红收缩断裂 X 纹（手游 M8 去掉厚底条，保持利落紧凑不糊屏）
      if (isBad) {
        const arm = baseW * ((isM8Flare ? 0.24 : 0.34) - easeOut * (isM8Flare ? 0.08 : 0.12));
        const hArm = arm * 0.56;
        if (!isM8Flare) {
          ctx.globalAlpha = (1 - p) * (this.reducedMotion ? 0.45 : 0.84);
          ctx.fillStyle = '#991b1b';
          ctx.fillRect(-baseW * 0.42 * (1 - p * 0.25), -2.2, baseW * 0.84 * (1 - p * 0.25), 4.4);
        }
        ctx.globalAlpha = (1 - p) * (this.reducedMotion ? 0.45 : (isM8Flare ? 0.78 : 0.84));
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = Math.max(1.2, (isM8Flare ? 2.2 : 3.0) * (1 - p * 0.5));
        if ('lineCap' in ctx) ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-arm, -hArm);
        ctx.lineTo(arm, hArm);
        ctx.moveTo(arm, -hArm);
        ctx.lineTo(-arm, hArm);
        ctx.stroke();
        ctx.globalAlpha = (1 - p) * (isM8Flare ? 0.45 : 0.55);
        ctx.strokeStyle = '#fecdd3';
        ctx.lineWidth = Math.max(0.7, (isM8Flare ? 1.0 : 1.2) * (1 - p));
        ctx.beginPath();
        ctx.moveTo(-arm * 0.65, -hArm * 0.65);
        ctx.lineTo(arm * 0.65, hArm * 0.65);
        ctx.moveTo(arm * 0.65, -hArm * 0.65);
        ctx.lineTo(-arm * 0.65, hArm * 0.65);
        ctx.stroke();
        ctx.restore();
        continue;
      }

      const ringGrow = isM8Flare
        ? (isCritical ? 0.30 : isMax ? 0.26 : isPerfect ? 0.24 : isGreat ? 0.18 : 0.13)
        : (isCritical ? 0.48 : isMax ? 0.42 : isPerfect ? 0.38 : isGreat ? 0.30 : 0.20);
      const ringBaseFrac = isM8Flare ? (isGood ? 0.22 : 0.28) : (isGood ? 0.30 : 0.38);
      const ringR = baseW * (ringBaseFrac + easeOut * ringGrow);
      const outerRingColor = isCritical ? '#fb923c' : f.color;
      const innerRingColor = isCritical ? '#ef4444' : (f.accentColor || f.color);
      const [fr, fg, fb] = this._safeHexRgb(outerRingColor, [255, 210, 76]);

      // L1 判定线中心克制瞬时闪核（手游进一步收紧半径与亮度，绝不挡音符）
      if (p < 0.42 && typeof ctx.createRadialGradient === 'function') {
        const coreStrength = (isGood ? 0.24 : isGreat ? 0.36 : 0.50) * (isM8Flare ? 0.62 : 1);
        const coreA = (1 - p / 0.42) * (isMinimal ? coreStrength * 0.55 : coreStrength);
        const coreR = ringR * (isM8Flare ? 0.56 : (isGood ? 0.62 : 0.78));
        ctx.save();
        if (typeof ctx.scale === 'function') ctx.scale(1.18, 0.52);
        const cg = ctx.createRadialGradient(0, 0, 1, 0, 0, coreR);
        cg.addColorStop(0, `rgba(255, 255, 255, ${coreA})`);
        cg.addColorStop(0.5, `rgba(${fr}, ${fg}, ${fb}, ${coreA * 0.46})`);
        cg.addColorStop(1, `rgba(${fr}, ${fg}, ${fb}, 0)`);
        ctx.fillStyle = cg;
        ctx.beginPath();
        ctx.arc(0, 0, coreR, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // L2 外层光环（按档次呈现专属主色：金 / 樱粉 / 天蓝）
      const ringW = Math.max(0.6, (isM8Flare
        ? (isCritical ? 1.8 : isMax || isPerfect ? 1.6 : isGreat ? 1.4 : 1.1)
        : (isCritical ? 2.5 : isMax || isPerfect ? 2.1 : isGreat ? 1.8 : 1.3)) * (1 - p));
      ctx.globalAlpha = alpha * (isGood ? 0.68 : isMinimal ? 0.65 : (isM8Flare ? 0.82 : 0.92));
      ctx.strokeStyle = outerRingColor;
      ctx.lineWidth = ringW;
      if (vfxStyle === 'pixel') {
        ctx.strokeRect(-ringR, -ringR * 0.46, ringR * 2, ringR * 0.92);
      } else if (vfxStyle === 'cyber') {
        this._drawHexagonPath(ctx, 0, 0, ringR * 1.06, ringR * 0.50);
        ctx.stroke();
      } else if (typeof ctx.ellipse === 'function') {
        ctx.beginPath();
        ctx.ellipse(0, 0, ringR * 1.12, ringR * 0.46, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, ringR * 0.86, 0, Math.PI * 2);
        ctx.stroke();
      }

      // L2b 第二层同心细光环（CRITICAL! / MAX / PERFECT 专属双环）
      if (f.double && !this.reducedMotion && p > 0.06) {
        const p2 = Math.max(0, (p - 0.06) / 0.94);
        const r2 = baseW * (isM8Flare
          ? (0.18 + p2 * (isCritical ? 0.38 : 0.30))
          : (0.24 + p2 * (isCritical ? 0.56 : isMax ? 0.48 : 0.42)));
        ctx.globalAlpha = (1 - p2) * (isM8Flare ? 0.56 : (isCritical ? 0.84 : isMax ? 0.72 : 0.62));
        ctx.strokeStyle = innerRingColor;
        ctx.lineWidth = Math.max(0.5, (isM8Flare ? 1.2 : 1.6) * (1 - p2));
        if (vfxStyle === 'pixel') {
          ctx.rotate(Math.PI / 4);
          ctx.strokeRect(-r2 * 0.46, -r2 * 0.46, r2 * 0.92, r2 * 0.92);
          ctx.rotate(-Math.PI / 4);
        } else if (typeof ctx.ellipse === 'function') {
          ctx.beginPath();
          ctx.ellipse(0, 0, r2 * 1.22, r2 * 0.36, 0, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, r2 * 0.72, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // L3 对角线 45° 四角星芒（手游 M8 仅在 CRITICAL/PERFECT 画小巧光星，彻底去掉锯齿电弧）
      const showStar = isM8Flare ? (isCritical || isMax || isPerfect) : !isGood;
      if (!this.reducedMotion && showStar && !isMinimal) {
        const diagArm = baseW * (isM8Flare
          ? (isCritical ? 0.44 : 0.34)
          : (isCritical ? 0.78 : isMax ? 0.68 : isPerfect ? 0.62 : 0.42)) * (0.42 + easeOut * 0.58);
        const waist = Math.max(0.8, (isM8Flare ? 1.3 : (isCritical ? 2.8 : isMax || isPerfect ? 2.2 : 1.5)) * (1 - p * 0.78));
        ctx.save();
        if (typeof ctx.scale === 'function') ctx.scale(1.15, 0.58);
        ctx.rotate(Math.PI / 4);
        ctx.globalAlpha = alpha * (isM8Flare ? 0.72 : (isCritical ? 0.95 : isMax || isPerfect ? 0.84 : 0.66));
        ctx.fillStyle = isCritical ? '#fb923c' : outerRingColor;
        this._drawStarburstPath(ctx, 0, 0, diagArm, diagArm, waist);
        ctx.fill();
        ctx.globalAlpha = alpha * (isGreat ? 0.75 : (isM8Flare ? 0.82 : 1));
        ctx.fillStyle = isGreat ? '#ffe4f2' : '#fffbeb';
        this._drawStarburstPath(ctx, 0, 0, diagArm * 0.76, diagArm * 0.76, waist * 0.42);
        ctx.fill();
        ctx.restore();

        // L3b 横向细电弧火花（仅 PC 大机台保留，手游保持干净通透观感）
        if (!isM8Flare && (isCritical || isMax || isPerfect)) {
          ctx.globalAlpha = alpha * (isCritical ? 0.90 : 0.78);
          ctx.strokeStyle = isCritical ? '#fde047' : '#fef3c7';
          ctx.lineWidth = Math.max(0.7, 1.4 * (1 - p));
          for (const dir of [-1, 1]) {
            const sx0 = dir * (baseW * 0.16 + easeOut * baseW * 0.18);
            const sx1 = sx0 + dir * (baseW * 0.22);
            const sx2 = sx1 + dir * (baseW * 0.24);
            const zig = (dir === -1 ? -1 : 1) * (1 - p) * 7;
            ctx.beginPath();
            ctx.moveTo(sx0, 0);
            ctx.lineTo(sx1, zig);
            ctx.lineTo(sx2, -zig * 0.55);
            ctx.stroke();
          }
        }
      }

      // L4 判定线横向克制掠光条（按档次区分明暗与宽度）
      ctx.globalAlpha = alpha * (isM8Flare ? 0.72 : 1) * (isCritical ? 0.78 : isMax || isPerfect ? 0.58 : isGreat ? 0.42 : 0.28);
      ctx.fillStyle = isCritical ? '#fef08a' : isGreat ? '#ffe4f2' : isGood ? '#bae6fd' : '#ffffff';
      const sweepW = baseW * (isM8Flare
        ? (isCritical ? 1.02 : isMax || isPerfect ? 0.88 : isGreat ? 0.72 : 0.54)
        : (isCritical ? 1.52 : isMax ? 1.32 : isPerfect ? 1.20 : isGreat ? 0.98 : 0.68)) * (1 - p * 0.35);
      const sweepH = Math.max(0.8, (isM8Flare
        ? (isCritical ? 2.0 : isMax || isPerfect ? 1.6 : isGreat ? 1.4 : 1.0)
        : (isCritical ? 2.8 : isMax || isPerfect ? 2.2 : isGreat ? 1.7 : 1.2)) * (1 - p));
      ctx.fillRect(-sweepW * 0.5, -sweepH * 0.5, sweepW, sweepH);

      ctx.restore();
    }

    // 主题定制爆裂粒子（森系嫩叶金粉 / 赛博电光菱片 / 街机火花 / 像素方块）
    for (const p of this.particles) {
      const a = Math.max(0, p.life / p.maxLife);
      const sz = (p.size || 5) * (0.55 + 0.45 * a);
      const shape = p.shape || 'dot';
      ctx.save();
      ctx.globalAlpha = a * (p.alphaMul ?? 1);
      ctx.translate(p.x, p.y);
      ctx.fillStyle = p.color;

      if (shape === 'leaf') {
        ctx.rotate(p.angle || 0);
        if (typeof ctx.quadraticCurveTo === 'function') {
          ctx.beginPath();
          ctx.moveTo(-sz, 0);
          ctx.quadraticCurveTo(0, -sz * 0.85, sz, 0);
          ctx.quadraticCurveTo(0, sz * 0.85, -sz, 0);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.fillRect(-sz * 0.7, -sz * 0.4, sz * 1.4, sz * 0.8);
        }
      } else if (shape === 'diamond') {
        ctx.rotate(p.angle || Math.PI / 4);
        ctx.fillRect(-sz * 0.52, -sz * 0.52, sz * 1.04, sz * 1.04);
      } else if (shape === 'shard') {
        ctx.rotate(Math.atan2(p.vy || 0, p.vx || 1));
        ctx.beginPath();
        ctx.moveTo(sz * 1.35, 0);
        ctx.lineTo(0, -sz * 0.42);
        ctx.lineTo(-sz * 0.9, 0);
        ctx.lineTo(0, sz * 0.42);
        ctx.closePath();
        ctx.fill();
      } else if (shape === 'spark') {
        ctx.rotate(Math.atan2(p.vy || 0, p.vx || 1));
        ctx.fillRect(-sz * 1.25, -Math.max(1, sz * 0.24), sz * 2.5, Math.max(2, sz * 0.48));
      } else if (shape === 'pixel') {
        const ps = Math.max(3, Math.round(sz * 1.05));
        ctx.fillRect(-ps * 0.5, -ps * 0.5, ps, ps);
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 0.8;
        ctx.strokeRect(-ps * 0.5, -ps * 0.5, ps, ps);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, sz * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    // 最上层：侧键高亮预警（PC 模式，确保永远浮在所有音符/长条/粒子之上！）
    if (!geo.isM8) {
      const sideWarnings = this.computeSideTrackWarnings(visualSongMs, 1600);
      this._drawSideTrackWarnings(ctx, geo, sideWarnings, sideKeyLabels, now);
    }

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

  _drawHorizontal3Slice(ctx, img, x, y, w, h, capRatio = 0.25) {
    drawHorizontal3Slice(ctx, img, x, y, w, h, capRatio);
  }

  _drawVertical3Slice(ctx, img, x, y, w, h, capRatio = 0.25) {
    drawVertical3Slice(ctx, img, x, y, w, h, capRatio);
  }

  _drawGearUpperFrame(ctx, geo, theme, themeObj, isFever, now) {
    this._renderers.gear.drawGearUpperFrame(this, ctx, geo, theme, themeObj, isFever, now);
  }

  _drawGearFeverAndWings(ctx, geo, theme, themeObj, feverStyle, frameLeft, frameRight, W, H, now) {
    this._renderers.gear.drawGearFeverAndWings(this, ctx, geo, theme, themeObj, feverStyle, frameLeft, frameRight, W, H, now);
  }

  _drawKeycapLabel(ctx, text, cx, cy, keyW, keyH, style, activeStyle, active, isSide) {
    this._renderers.gear.drawKeycapLabel(this, ctx, text, cx, cy, keyW, keyH, style, activeStyle, active, isSide);
  }

  _drawGearBottomDeck(ctx, geo, theme, deckStyle, feverStyle, sideKeyLabels, curScrollMult, W, H, now) {
    this._renderers.gear.drawGearBottomDeck(this, ctx, geo, theme, deckStyle, feverStyle, sideKeyLabels, curScrollMult, W, H, now);
  }
}
