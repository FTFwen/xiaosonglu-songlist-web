import { beatMsOf, keyLabelsForMode, laneCountForMode, platformForMode, resolveAudioUrl } from './chart-schema.js?v=11';
import { AudioPreloader } from './audio-preloader.js?v=10';
import {
  DEFAULT_MOBILE_THEME,
  DEFAULT_VISUAL_STYLE,
  collectAllSkinSpriteUrls,
  getDeckStyle,
  getFeverStyle,
  getHoldStyle,
  getMobileTheme,
  getNoteSkin,
  getPlayTheme,
  getSideAlertStyle,
} from './play-themes.js?v=10';
import { HitsoundSynth } from './hitsound-packs.js?v=1';

const SKIN_SPRITE_URLS = Object.freeze(collectAllSkinSpriteUrls());

const _sharedSkinSprites = new Map();

function getSkinSprite(key, onLoad) {
  if (typeof Image !== 'function') return null;
  const url = SKIN_SPRITE_URLS[key];
  if (!url) return null;
  let entry = _sharedSkinSprites.get(key);
  if (!entry) {
    const img = new Image();
    img.decoding = 'async';
    entry = { img, loaded: false, failed: false, listeners: new Set() };
    img.onload = () => {
      entry.loaded = true;
      for (const cb of entry.listeners) {
        try { cb(); } catch {}
      }
      entry.listeners.clear();
    };
    img.onerror = () => {
      entry.failed = true;
      entry.listeners.clear();
    };
    _sharedSkinSprites.set(key, entry);
    img.src = url;
  }
  if (entry.loaded && entry.img.naturalWidth > 0) return entry.img;
  if (!entry.failed && typeof onLoad === 'function') entry.listeners.add(onLoad);
  return null;
}

const LEAD_IN_MS = 2200;
const BASE_PIXELS_PER_MS = 0.24;
const PC_REF_JUDGE_Y = 670;
const PC_JUDGE_WINDOW_MAX_MS = 195;
const M8_JUDGE_WINDOW_MAX_MS = 205;
const PC_CRITICAL_WINDOW_MS = 58;
const M8_CRITICAL_WINDOW_MS = 70;
const M8_CATCH_PRESS_WINDOW_MS = 150;
const M8_CATCH_SWEEP_EARLY_MS = 65;
const M8_CATCH_SWEEP_LATE_MS = 95;
const M8_CATCH_MISS_MS = 120;
const HOLD_TAIL_FORGIVENESS_MS = 140;

// 主流经典判定视觉色票（PC 5 档：MAX/PERFECT/GREAT/GOOD/BAD；手机 M8 4 档：PERFECT/GREAT/GOOD/BAD；重音保留 CRITICAL!）
const JUDGE_VISUAL_SPECS = {
  critical: {
    label: 'CRITICAL!',
    color: '#fbbf24',
    gradTop: '#fffbeb',
    gradMid: '#fde047',
    gradBot: '#f97316',
    glow: 'rgba(251, 146, 60, 0.82)',
    primary: '#fbbf24',
    secondary: '#fef3c7',
    accent: '#fb923c',
  },
  max: {
    label: 'MAX 100%',
    color: '#ffe57f',
    gradTop: '#ffffff',
    gradMid: '#fde68a',
    gradBot: '#f59e0b',
    glow: 'rgba(253, 224, 71, 0.84)',
    primary: '#fde047',
    secondary: '#ffffff',
    accent: '#f59e0b',
  },
  perfect: {
    label: 'PERFECT',
    color: '#ffd24c',
    gradTop: '#fff8d6',
    gradMid: '#ffd24c',
    gradBot: '#f59e0b',
    glow: 'rgba(255, 210, 76, 0.78)',
    primary: '#ffd24c',
    secondary: '#fffbeb',
    accent: '#f59e0b',
  },
  great: {
    label: 'GREAT',
    color: '#ff69b4',
    gradTop: '#ffe4f2',
    gradMid: '#ff69b4',
    gradBot: '#db2777',
    glow: 'rgba(255, 105, 180, 0.64)',
    primary: '#ff69b4',
    secondary: '#ffe4f2',
    accent: '#db2777',
  },
  good: {
    label: 'GOOD',
    color: '#38bdf8',
    gradTop: '#e0f7ff',
    gradMid: '#38bdf8',
    gradBot: '#0284c7',
    glow: 'rgba(56, 189, 248, 0.50)',
    primary: '#38bdf8',
    secondary: '#e0f7ff',
    accent: '#0284c7',
  },
  bad: {
    label: 'BAD',
    color: '#ef4444',
    gradTop: '#fecdd3',
    gradMid: '#ef4444',
    gradBot: '#991b1b',
    glow: 'rgba(239, 68, 68, 0.60)',
    primary: '#ef4444',
    secondary: '#fecdd3',
    accent: '#991b1b',
  },
  sideMiss: {
    label: 'SIDE MISS',
    color: '#f4a261',
    gradTop: '#ffedd5',
    gradMid: '#f4a261',
    gradBot: '#c2410c',
    glow: 'rgba(244, 162, 97, 0.52)',
    primary: '#f4a261',
    secondary: '#ffedd5',
    accent: '#c2410c',
  },
};

// PC（4B/6B）：保留百分数细分 + 主流 5 档词（MAX / PERFECT / GREAT / GOOD / BAD），对齐 DJMAX RESPECT V 60fps 帧刻度
const PC_JUDGE_TIERS = [
  { maxAbs: 42, label: 'MAX 100%', tierKind: 'max', key: 'j100', value: 1.0, color: '#ffe57f', breaksCombo: false },
  { maxAbs: 67, label: 'PERFECT 90%', tierKind: 'perfect', key: 'j90', value: 0.9, color: '#ffd24c', breaksCombo: false },
  { maxAbs: 92, label: 'GREAT 80%', tierKind: 'great', key: 'j80', value: 0.8, color: '#ff69b4', breaksCombo: false },
  { maxAbs: 117, label: 'GREAT 70%', tierKind: 'great', key: 'j70', value: 0.7, color: '#f472b6', breaksCombo: false },
  { maxAbs: 145, label: 'GOOD 50%', tierKind: 'good', key: 'j50', value: 0.5, color: '#38bdf8', breaksCombo: false },
  { maxAbs: 175, label: 'GOOD 1%', tierKind: 'good', key: 'j1', value: 0.01, color: '#7dd3fc', breaksCombo: false },
];

// 手机触控（M8）：经典 4 档（PERFECT / GREAT / GOOD / BAD），对齐主流触控音游（PJSK / Arcaea / Cytus II / Phigros）舒适手感
const M8_JUDGE_TIERS = [
  { maxAbs: 55, label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false },
  { maxAbs: 110, label: 'GREAT', tierKind: 'great', key: 'j90', value: 0.8, color: '#ff69b4', breaksCombo: false },
  { maxAbs: 160, label: 'GOOD', tierKind: 'good', key: 'j70', value: 0.5, color: '#38bdf8', breaksCombo: false },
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
    this.renderFrame();
    this.emitHud(true);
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
    this._lastMonotonicClockMs = null;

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
    this._lastMonotonicClockMs = null;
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
      this._lastMonotonicClockMs = null;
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
    if (this.feverGauge < 100 || this.feverMult >= 5) return;
    this.feverMult = Math.min(5, this.feverMult + 1);
    this.feverGauge = 0;
    this.feverActiveMsLeft = 10000;
    if (this.hitSound && this.audioCtx) {
      this._hitsoundSynth.playFever(this._resolveEffectivePack(), this.hitVolume);
    }
  }

  buildJudgePop(tierKind, label, diffText = '', diffColor = '#eef3e6', born = performance.now()) {
    const spec = JUDGE_VISUAL_SPECS[tierKind] || JUDGE_VISUAL_SPECS.perfect;
    return {
      text: label || spec.label,
      tierKind: JUDGE_VISUAL_SPECS[tierKind] ? tierKind : 'perfect',
      color: spec.color,
      gradTop: spec.gradTop,
      gradMid: spec.gradMid,
      gradBot: spec.gradBot,
      glowColor: spec.glow,
      diffText,
      diffColor,
      born,
    };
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
      this.feverGauge = 0;
      this.feverActiveMsLeft = 0;
      if (note) this._triggerBadVfx(note);
    } else {
      const inc = Math.max(1, this.feverMult);
      this.combo += inc;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.comboPulse = this.reducedMotion ? 0.15 : 1.0;
      const isCritical = note?.type === 'critical';
      const feverBase = tier.value >= 0.99 ? 4.2 : tier.value >= 0.75 ? 3.2 : 1.8;
      this.feverGauge = Math.min(100, this.feverGauge + feverBase * (isCritical ? 2.2 : 1));
      if (this.autoFever && this.feverGauge >= 100) {
        this.activateFever();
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
    return isM8 ? M8_JUDGE_WINDOW_MAX_MS : PC_JUDGE_WINDOW_MAX_MS;
  }

  matchTier(absMs, isCritical = false, isM8 = this.chart?.mode === 'M8') {
    const critWin = isM8 ? M8_CRITICAL_WINDOW_MS : PC_CRITICAL_WINDOW_MS;
    if (isCritical && absMs <= critWin) {
      return { maxAbs: critWin, label: 'CRITICAL!', tierKind: 'critical', key: 'j100', value: 1.0, color: '#fbbf24', breaksCombo: false };
    }
    const tiers = isM8 ? M8_JUDGE_TIERS : PC_JUDGE_TIERS;
    for (const tier of tiers) {
      if (absMs <= tier.maxAbs) return tier;
    }
    return { maxAbs: Infinity, label: 'BAD', tierKind: 'bad', key: 'brk', value: 0, color: '#ef4444', breaksCombo: true };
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
    const safeW = Math.max(1, Number(stageW) || 1);
    const safeH = Math.max(1, Number(stageH) || 1);
    const { insetBottom } = this._readSafeInsets();
    // 抬高手机端判定线（~22.5% 屏高），避开曲面屏边缘与底部手势区
    const flatBottom = Math.min(safeH * 0.30, Math.max(78, Math.min(118, safeH * 0.225)) + insetBottom);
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
    // 按屏幕真实视觉高度反算平面底边距（390px 横屏下约 84px，避开曲面屏底边）
    const targetProjUp = Math.min(safeH * 0.28, Math.max(74, Math.min(114, safeH * 0.215)) + insetBottom);
    const bmDenom = Math.max(d * 0.2, d * cos - targetProjUp * sin);
    const bottomMargin = clamp((d * targetProjUp) / bmDenom, flatBottom, planeH * 0.32);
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
    if (tier?.breaksCombo || tier?.tierKind === 'bad' || Number(tier?.value) <= 0) return 'bad';
    if (isCritical || tier?.label === 'CRITICAL!' || tier?.tierKind === 'critical') return 'critical';
    if (tier?.tierKind === 'max') return 'max';
    if (tier?.tierKind === 'perfect') return 'perfect';
    if (tier?.tierKind === 'great') return 'great';
    if (tier?.tierKind === 'good') return 'good';
    const val = Number(tier?.value ?? 1);
    if (val >= 0.99) return 'perfect';
    if (val >= 0.7) return 'great';
    return 'good';
  }

  _themeParticleShapes(vfxStyle) {
    if (vfxStyle === 'forest') return ['leaf', 'diamond', 'dot'];
    if (vfxStyle === 'cyber') return ['shard', 'diamond', 'spark'];
    if (vfxStyle === 'arcade') return ['spark', 'diamond', 'dot'];
    if (vfxStyle === 'pixel') return ['pixel'];
    return ['dot', 'spark'];
  }

  _triggerHitVfx(note, tier, isCritical = false) {
    const intensity = this._resolveVfxIntensity(tier, isCritical);
    if (intensity === 'bad') {
      this._triggerBadVfx(note);
      return;
    }
    const spec = JUDGE_VISUAL_SPECS[intensity] || JUDGE_VISUAL_SPECS.perfect;
    const primary = spec.primary;
    const secondary = spec.secondary;
    const accent = spec.accent;

    const isM8 = this.chart?.mode === 'M8';
    const countMap = isM8
      ? (this.reducedMotion
        ? { critical: 2, max: 2, perfect: 2, great: 1, good: 1 }
        : { critical: 6, max: 5, perfect: 5, great: 3, good: 2 })
      : (this.reducedMotion
        ? { critical: 4, max: 3, perfect: 3, great: 2, good: 1 }
        : { critical: 16, max: 13, perfect: 11, great: 7, good: 3 });
    const mainCount = countMap[intensity] || (isM8 ? 3 : 6);

    this.spawnParticles(note, primary, mainCount, { intensity, role: 'main' });
    if (!isM8 && !this.reducedMotion && (intensity === 'critical' || intensity === 'max' || intensity === 'perfect')) {
      this.spawnParticles(note, secondary, intensity === 'critical' ? 7 : intensity === 'max' ? 5 : 4, { intensity, role: 'accent' });
      if (intensity === 'critical' || intensity === 'max') {
        this.spawnParticles(note, accent, intensity === 'critical' ? 5 : 3, { intensity, role: 'spark' });
      }
    }
    this.spawnHitFlare(note, primary, intensity === 'critical' || intensity === 'max' || intensity === 'perfect', {
      intensity,
      secondaryColor: secondary,
      accentColor: accent,
    });
  }

  _triggerBadVfx(note) {
    if (!note) return;
    const isM8 = this.chart?.mode === 'M8';
    const spec = JUDGE_VISUAL_SPECS.bad;
    this.spawnParticles(note, spec.primary, this.reducedMotion ? 1 : (isM8 ? 2 : 4), { intensity: 'bad', role: 'bad' });
    this.spawnHitFlare(note, spec.primary, false, {
      intensity: 'bad',
      secondaryColor: spec.secondary,
      accentColor: spec.accent,
    });
  }

  spawnParticles(laneOrNote, color, count = 8, options = {}) {
    if (!this.canvas) return;
    const rect = this._getStageRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;
    const persp = this.computePerspectiveConfig(rect.width, rect.height);
    const geo = this.getTrackGeometry(persp.planeW, persp.planeH, persp);
    const cx = this._laneCenterX(laneOrNote, geo);
    const lane = laneOrNote && typeof laneOrNote === 'object' ? laneOrNote.lane : laneOrNote;
    const span = laneOrNote && typeof laneOrNote === 'object' && geo.isM8 ? Math.max(1, Number(laneOrNote.span) || 1) : 1;
    const isSide = lane === 'L' || lane === 'R';
    const themeObj = getPlayTheme(this.playTheme);
    const vfxStyle = themeObj.palette.vfxStyle || themeObj.gearStyle || 'forest';
    const shapes = this._themeParticleShapes(vfxStyle);
    const role = options.role || 'main';
    const intensity = options.intensity || 'perfect';
    const isHoldSpark = role === 'hold';
    const isBadShard = role === 'bad' || intensity === 'bad';
    const isMinimal = vfxStyle === 'minimal';

    const maxPool = this.reducedMotion ? 60 : 180;
    if (this.particles.length > maxPool) {
      this.particles.splice(0, this.particles.length - maxPool);
    }

    const spreadW = geo.isM8
      ? Math.min(geo.laneW * 0.42, 26)
      : (isSide ? geo.sideW * 0.5 : geo.laneW * span * 0.46);
    const speedScale = intensity === 'critical' ? 1.24
      : intensity === 'max' ? 1.14
        : intensity === 'perfect' ? 1.05
          : intensity === 'great' ? 0.85
            : 0.64;

    for (let i = 0; i < count; i++) {
      let ang;
      let spd;
      let life;
      let size;
      let shape;

      if (isBadShard) {
        // BAD 暗红下坠碎屑：向下方及两侧短促坠落，绝不向上喷发与正向打击混淆
        ang = Math.PI * (0.18 + Math.random() * 0.64);
        spd = geo.isM8 ? (36 + Math.random() * 44) : (55 + Math.random() * 75);
        life = this.reducedMotion ? (geo.isM8 ? 0.12 : 0.14) : (geo.isM8 ? 0.18 + Math.random() * 0.06 : 0.24 + Math.random() * 0.08);
        size = geo.isM8 ? (2.4 + Math.random() * 1.3) : (3.6 + Math.random() * 2.4);
        shape = 'shard';
      } else if (isHoldSpark) {
        // Hold 持续升腾火花：窄角轻柔上飘，绝不挡谱
        ang = -Math.PI * (0.34 + Math.random() * 0.32);
        spd = (geo.isM8 ? (36 + Math.random() * 44) : (65 + Math.random() * 95)) * (isMinimal ? 0.72 : 1);
        life = geo.isM8 ? (0.16 + Math.random() * 0.08) : (0.22 + Math.random() * 0.14);
        size = geo.isM8
          ? (2.0 + Math.random() * 1.2)
          : (isMinimal ? 2.5 + Math.random() * 1.5 : 3.2 + Math.random() * 2.6);
        shape = vfxStyle === 'pixel' ? 'pixel' : (vfxStyle === 'forest' && Math.random() < 0.35 ? 'leaf' : 'spark');
      } else {
        // 打击爆裂：偏向两侧与斜上方喷射（避开正上方密集未来落点）
        const goLeft = i % 2 === 0;
        const sideBand = Math.random() < 0.72;
        if (sideBand) {
          ang = goLeft
            ? -Math.PI * (0.72 + Math.random() * 0.26)
            : -Math.PI * (0.02 + Math.random() * 0.26);
        } else {
          ang = -Math.PI * (0.28 + Math.random() * 0.44);
        }
        spd = (geo.isM8 ? (48 + Math.random() * 64) : (95 + Math.random() * 175)) * speedScale * (isMinimal ? 0.75 : 1);
        life = geo.isM8
          ? (this.reducedMotion ? 0.12 : 0.16 + Math.random() * 0.08)
          : (this.reducedMotion ? 0.16 : (role === 'spark' ? 0.22 : 0.28) + Math.random() * 0.14);
        size = geo.isM8
          ? (2.0 + Math.random() * 1.5)
          : (isMinimal
            ? 2.8 + Math.random() * 2.0
            : (role === 'accent' ? 4.2 + Math.random() * 3.0 : (intensity === 'good' ? 3.0 + Math.random() * 1.8 : 4.5 + Math.random() * 4.0)));
        shape = geo.isM8
          ? (intensity === 'good' ? 'dot' : (i % 2 === 0 ? 'diamond' : 'dot'))
          : (role === 'spark'
            ? (vfxStyle === 'pixel' ? 'pixel' : 'spark')
            : (intensity === 'good' ? 'dot' : shapes[Math.floor(Math.random() * shapes.length)]));
      }

      this.particles.push({
        x: cx + (Math.random() - 0.5) * spreadW,
        y: geo.judgeY + (Math.random() - 0.5) * 4,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life,
        maxLife: life,
        size,
        color,
        shape,
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * (shape === 'leaf' ? 9 : 6),
        drag: isBadShard ? 2.4 : isHoldSpark ? 2.2 : (vfxStyle === 'arcade' ? 3.2 : 4.0),
        gravity: isBadShard ? 340 : isHoldSpark ? -45 : (shape === 'leaf' ? 140 : 280),
        alphaMul: isBadShard ? 0.85 : (isMinimal ? 0.62 : 1),
      });
    }
  }

  spawnHitFlare(laneOrNote, color, isDouble = false, options = {}) {
    if (!this.canvas) return;
    const rect = this._getStageRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;
    const persp = this.computePerspectiveConfig(rect.width, rect.height);
    const geo = this.getTrackGeometry(persp.planeW, persp.planeH, persp);
    const cx = this._laneCenterX(laneOrNote, geo);
    const lane = laneOrNote && typeof laneOrNote === 'object' ? laneOrNote.lane : laneOrNote;
    const span = laneOrNote && typeof laneOrNote === 'object' && geo.isM8 ? Math.max(1, Number(laneOrNote.span) || 1) : 1;
    const isSide = lane === 'L' || lane === 'R';
    const themeObj = getPlayTheme(this.playTheme);
    const vfxStyle = themeObj.palette.vfxStyle || themeObj.gearStyle || 'forest';
    const intensity = options.intensity || (isDouble ? 'critical' : 'perfect');
    const maxFlares = this.reducedMotion ? 10 : 28;
    if (this.hitFlares.length > maxFlares) {
      this.hitFlares.splice(0, this.hitFlares.length - maxFlares);
    }

    const durMap = geo.isM8
      ? (this.reducedMotion
        ? { critical: 0.13, max: 0.12, perfect: 0.12, great: 0.10, good: 0.09, bad: 0.12 }
        : { critical: 0.21, max: 0.19, perfect: 0.19, great: 0.16, good: 0.13, bad: 0.17 })
      : (this.reducedMotion
        ? { critical: 0.16, max: 0.15, perfect: 0.14, great: 0.12, good: 0.10, bad: 0.14 }
        : { critical: 0.28, max: 0.25, perfect: 0.23, great: 0.19, good: 0.15, bad: 0.22 });
    // 手游 M8 打击光环封顶为单轨紧凑尺寸，避免宽键（span=2/3）炸出遮屏大光团
    const flareLaneW = geo.isM8
      ? Math.min(geo.laneW * 0.72, 46)
      : (isSide ? geo.sideW : geo.laneW * Math.min(2, span));
    const maxSizeBase = geo.isM8
      ? flareLaneW
      : (isSide ? geo.sideW * 0.96 : geo.laneW * Math.min(2, span) * 0.88);
    const sizeMul = intensity === 'critical' ? 1.24
      : intensity === 'max' ? 1.12
        : intensity === 'perfect' ? 1.04
          : intensity === 'great' ? 0.86
            : intensity === 'bad' ? 0.78
              : 0.66;
    const isDoubleRing = intensity === 'critical' || intensity === 'max' || intensity === 'perfect';

    this.hitFlares.push({
      x: cx,
      y: geo.judgeY,
      color,
      secondaryColor: options.secondaryColor || '#fef3c7',
      accentColor: options.accentColor || '#ffffff',
      vfxStyle,
      intensity,
      isM8: geo.isM8,
      double: isDoubleRing,
      life: durMap[intensity] || (geo.isM8 ? 0.17 : 0.22),
      maxLife: durMap[intensity] || (geo.isM8 ? 0.17 : 0.22),
      maxSize: maxSizeBase * sizeMul,
      laneW: flareLaneW,
    });
  }

  updateVisualEffects(dtSec) {
    // 持续按住 Hold / Side Hold 时按节拍升腾主题色细火花
    this._holdParticleAcc += dtSec;
    const emitHoldSpark = this._holdParticleAcc >= (this.reducedMotion ? 0.14 : 0.048);
    if (emitHoldSpark) this._holdParticleAcc = 0;

    if (emitHoldSpark && this.activeHolds.size > 0) {
      const theme = getPlayTheme(this.playTheme).palette;
      for (const hold of this.activeHolds.values()) {
        if (!hold?.holding) continue;
        const isSideHold = hold.type === 'side_hold' || hold.lane === 'L' || hold.lane === 'R';
        const sparkColor = isSideHold ? (theme.sideNoteEdge || '#fde68a') : (theme.holdEdge || '#72f0dc');
        this.spawnParticles(hold, sparkColor, this.reducedMotion ? 1 : 2, { role: 'hold', intensity: 'great' });
      }
    }

    // 更新按键光束衰减
    for (const [lane, alpha] of this.laneFlash.entries()) {
      const next = alpha - dtSec * (this.reducedMotion ? 6.2 : 4.4);
      if (next <= 0) this.laneFlash.delete(lane);
      else this.laneFlash.set(lane, next);
    }

    // Combo 弹性缩放衰减
    if (this.comboPulse > 0) {
      this.comboPulse = Math.max(0, this.comboPulse - dtSec * 5.2);
    }

    // 冲击波与星芒光波衰减
    for (let i = this.hitFlares.length - 1; i >= 0; i--) {
      const f = this.hitFlares[i];
      f.life -= dtSec;
      if (f.life <= 0) this.hitFlares.splice(i, 1);
    }

    // 更新打击粒子（含空气阻力、重力与自转）
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dtSec;
      const damp = Math.max(0, 1 - (p.drag || 3.2) * dtSec);
      p.vx *= damp;
      p.vy *= damp;
      p.x += p.vx * dtSec;
      p.y += p.vy * dtSec;
      p.vy += (p.gravity ?? 260) * dtSec;
      p.angle = (p.angle || 0) + (p.spin || 0) * dtSec;
      if (p.life <= 0) this.particles.splice(i, 1);
    }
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
      this.feverActiveMsLeft -= dtSec * 1000;
      if (this.feverActiveMsLeft <= 0 && this.feverMult > 1) {
        this.feverMult = 1;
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
    if (!hudCtx) return;
    hudCtx.save();
    hudCtx.textAlign = 'center';
    hudCtx.textBaseline = 'middle';

    // 判定、Combo、RATE 准确率焦点（参考 DJMAX Respect V 居中布局）
    const isCompactHud = hudH < 520;
    const isM8Hud = this.chart?.mode === 'M8';
    const isPcGear = !isM8Hud && !isCompactHud;
    const comboY = isCompactHud ? Math.max(96, hudJudgeY - Math.round(hudH * 0.44)) : hudJudgeY - 210;
    const comboSubY = isCompactHud ? comboY + 26 : hudJudgeY - 178;
    const rateY = isPcGear ? hudJudgeY - 138 : hudJudgeY - 136;
    const judgeYPop = isM8Hud
      ? Math.max(comboSubY + 32, hudJudgeY - 72)
      : (isCompactHud ? Math.max(comboSubY + 28, hudJudgeY - 82) : hudJudgeY - 104);
    const diffYPop = isCompactHud ? judgeYPop + 18 : hudJudgeY - 76;
    const barY = isCompactHud ? Math.max(diffYPop + 20, hudJudgeY - 38) : hudJudgeY - 52;
    const readyY = isCompactHud ? Math.max(76, comboY - 36) : hudJudgeY - 262;
    const { rate } = this.computeMetrics();

    if (this.combo > 0) {
      const mComboPal = this.chart?.mode === 'M8' ? getMobileTheme(this.mobileTheme).palette : null;
      const comboCol = mComboPal
        ? (this.feverMult > 1 ? mComboPal.comboFeverColor : mComboPal.comboColor)
        : (this.feverMult > 1 ? '#f6c95b' : '#f4f7e4');
      const comboShadow = mComboPal?.noteStyle === 'halo-glass' ? 'rgba(15, 37, 64, 0.72)' : 'rgba(12, 18, 12, 0.85)';
      const pulseEase = this.comboPulse * this.comboPulse;
      const scale = 1 + pulseEase * (this.reducedMotion ? 0.08 : 0.22);
      hudCtx.save();
      hudCtx.translate(centerX, comboY);
      hudCtx.scale(scale, scale);
      hudCtx.fillStyle = comboCol;
      hudCtx.shadowColor = comboShadow;
      hudCtx.shadowBlur = 10;
      hudCtx.font = isCompactHud ? '900 36px ui-monospace, Menlo, monospace' : '900 42px ui-monospace, Menlo, monospace';
      hudCtx.fillText(String(this.combo), 0, 0);
      hudCtx.restore();

      hudCtx.save();
      hudCtx.font = '700 11px ui-monospace, Menlo, monospace';
      hudCtx.fillStyle = comboCol;
      hudCtx.shadowColor = comboShadow;
      hudCtx.shadowBlur = 6;
      hudCtx.fillText(this.feverMult > 1 ? `COMBO · FEVER ${this.feverMult}X` : 'COMBO', centerX, comboSubY);
      hudCtx.restore();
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
        const rawText = String(this.judgePop.text || '');
        const kind = this.judgePop.tierKind
          || (rawText === 'CRITICAL!' ? 'critical'
            : rawText.startsWith('MAX') ? 'max'
              : rawText.startsWith('PERFECT') ? 'perfect'
                : rawText.startsWith('GREAT') ? 'great'
                  : rawText.startsWith('GOOD') ? 'good'
                    : rawText === 'SIDE MISS' ? 'sideMiss'
                      : 'bad');
        const spec = JUDGE_VISUAL_SPECS[kind] || JUDGE_VISUAL_SPECS.perfect;
        const easeOut = 1 - Math.pow(1 - Math.min(1, age / 0.24), 3);

        let popScale = 1;
        let dx = 0;
        let dy = 0;
        let glowBlur = 10;

        if (this.reducedMotion) {
          if (kind === 'bad') dy = Math.min(1, age / 0.26) * 4;
          else if (kind === 'sideMiss') dy = Math.min(1, age / 0.26) * 3;
          glowBlur = kind === 'good' ? 6 : 10;
        } else if (kind === 'critical') {
          const t = Math.min(1, age / 0.095);
          popScale = age < 0.095 ? 1.34 - t * 0.34 : 1;
          dy = -8 * easeOut;
          glowBlur = 16;
        } else if (kind === 'max') {
          const t = Math.min(1, age / 0.092);
          popScale = age < 0.092 ? 1.28 - t * 0.28 : 1;
          dy = -7 * easeOut;
          glowBlur = 15;
        } else if (kind === 'perfect') {
          const t = Math.min(1, age / 0.09);
          popScale = age < 0.09 ? 1.25 - t * 0.25 : 1;
          dy = -6 * easeOut;
          glowBlur = 14;
        } else if (kind === 'great') {
          const t = Math.min(1, age / 0.08);
          popScale = age < 0.08 ? 1.14 - t * 0.14 : 1;
          dy = -2 * easeOut;
          glowBlur = 10;
        } else if (kind === 'good') {
          const t = Math.min(1, age / 0.065);
          popScale = age < 0.065 ? 1.05 - t * 0.05 : 1;
          dy = 0;
          glowBlur = 6;
        } else if (kind === 'bad') {
          const damp = Math.max(0, 1 - age / 0.24);
          dx = Math.sin(age * 55) * 6.5 * damp;
          dy = Math.min(1, age / 0.26) * 8;
          popScale = 0.96;
          glowBlur = 10;
        } else if (kind === 'sideMiss') {
          dy = Math.min(1, age / 0.26) * 5;
          glowBlur = 8;
        }

        const judgeAlpha = age < 0.36 ? 1.0 : Math.max(0, 1 - (age - 0.36) / 0.29);
        hudCtx.save();
        hudCtx.globalAlpha = judgeAlpha;
        hudCtx.translate(centerX + dx, judgeYPop + dy);
        hudCtx.scale(popScale, popScale);
        hudCtx.font = isPcGear
          ? '900 32px ui-monospace, Menlo, monospace'
          : (isM8Hud ? '900 26px ui-monospace, Menlo, monospace' : '900 22px ui-monospace, Menlo, monospace');
        hudCtx.lineWidth = isPcGear ? 4.4 : 3.4;
        hudCtx.strokeStyle = 'rgba(6, 10, 8, 0.92)';
        if ('lineJoin' in hudCtx) hudCtx.lineJoin = 'round';
        hudCtx.strokeText(rawText, 0, 0);

        let textFill = this.judgePop.color || spec.color;
        if (typeof hudCtx.createLinearGradient === 'function') {
          const halfH = isPcGear ? 18 : 14;
          const grad = hudCtx.createLinearGradient(0, -halfH, 0, halfH);
          grad.addColorStop(0, this.judgePop.gradTop || spec.gradTop);
          grad.addColorStop(0.52, this.judgePop.gradMid || spec.gradMid);
          grad.addColorStop(1, this.judgePop.gradBot || spec.gradBot);
          textFill = grad;
        }
        hudCtx.fillStyle = textFill;
        hudCtx.shadowColor = this.judgePop.glowColor || spec.glow;
        hudCtx.shadowBlur = glowBlur;
        hudCtx.fillText(rawText, 0, 0);
        hudCtx.restore();
        if (!isM8Hud && this.judgePop.diffText) {
          hudCtx.globalAlpha = judgeAlpha;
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

    // 中心 ±100ms 实时误差刻度条（仅 PC 端展示；手机端 M8 精简为纯主评价）
    if (!isM8Hud && (this.running || this.errorHistory.length > 0)) {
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

    // 同步歌词字幕：PC 端已移至机台左侧独立毛玻璃歌词卡（零遮挡轨道）；此处仅手机横屏 M8 绘制悬浮胶囊
    if (this.chart?.mode === 'M8' && this.showLyrics && (this.lyricsLine?.currentText || this.lyricsLine?.nextText)) {
      const lyText = this.lyricsLine.currentText || `♪ ${this.lyricsLine.nextText}`;
      const lyY = isCompactHud ? Math.max(46, Math.round(hudH * 0.145)) : Math.max(36, Math.round(hudH * 0.082));
      hudCtx.save();
      hudCtx.font = isCompactHud ? '600 13px "PingFang SC", "Microsoft YaHei", sans-serif' : '600 14.5px "PingFang SC", "Microsoft YaHei", sans-serif';
      const maxLyW = Math.min(hudW - 64, isCompactHud ? 520 : 460);
      let shown = lyText;
      if (hudCtx.measureText && hudCtx.measureText(shown).width > maxLyW - 24) {
        while (shown.length > 4 && hudCtx.measureText(shown + '…').width > maxLyW - 24) {
          shown = shown.slice(0, -1);
        }
        shown += '…';
      }
      const tw = hudCtx.measureText ? Math.min(maxLyW, hudCtx.measureText(shown).width + 26) : 220;
      const mLyricTheme = getMobileTheme(this.mobileTheme).palette;
      hudCtx.globalAlpha = this.lyricsLine.currentText ? 1 : 0.72;
      hudCtx.fillStyle = mLyricTheme?.lyricBg || 'rgba(12, 18, 14, 0.52)';
      this._drawRoundedRect(hudCtx, centerX - tw * 0.5, lyY - 13, tw, 26, 13);
      hudCtx.fill();
      hudCtx.strokeStyle = mLyricTheme?.lyricBorder || 'rgba(214, 182, 101, 0.32)';
      hudCtx.lineWidth = 1;
      hudCtx.stroke();
      hudCtx.fillStyle = mLyricTheme?.lyricText || 'rgba(253, 247, 216, 0.94)';
      hudCtx.textAlign = 'center';
      hudCtx.textBaseline = 'middle';
      hudCtx.fillText(shown, centerX, lyY + 0.5);
      hudCtx.restore();
    }

    // Lead-in 准备倒计时提示
    if (this.running && songMs < 0) {
      hudCtx.fillStyle = 'rgba(238, 243, 230, 0.94)';
      hudCtx.shadowColor = 'rgba(18, 25, 16, 0.72)';
      hudCtx.shadowBlur = 8;
      hudCtx.font = '800 20px ui-monospace, Menlo, monospace';
      hudCtx.fillText(`READY · ${Math.ceil(Math.abs(songMs) / 1000)}`, centerX, readyY);
    }

    // SOFLAN 变速前置醒目双层预警横幅（PC 与手机 M8 共用平面 HUD 层，默认提前 1.8s，支持玩家自调 0.5s–5.0s）
    if (this._scrollSegments && this._scrollSegments.length > 1) {
      const visualSongMs = songMs - (Number(this.userOffsetMs) || 0);
      const leadMs = clamp(Number(this.scrollWarnLeadMs) || 1800, 500, 5000);
      const upcoming = this.getUpcomingScrollChange(visualSongMs, leadMs);
      const curMult = this.getScrollMultAt(visualSongMs);
      if (upcoming) {
        const isSlow = upcoming.speedMult < upcoming.prevMult;
        if (this.running && !this.paused && this._lastScrollWarnTimeMs !== upcoming.timeMs) {
          this._lastScrollWarnTimeMs = upcoming.timeMs;
          this.playScrollWarningCue(isSlow);
        }
        const prog = clamp(upcoming.dt / leadMs, 0, 1);
        const pulse = this.reducedMotion ? 1 : 0.9 + 0.1 * Math.sin(now * 0.016);
        const arrow = isSlow ? '▼▼▼' : '▲▲▲';
        const secLeft = (upcoming.dt / 1000).toFixed(1);
        const titleTxt = `⚡ 变速预警 · ${secLeft}s 后${isSlow ? '减速' : '加速'}`;
        const tag = upcoming.label || (isSlow ? 'SLOW' : 'SPEED UP');
        const subTxt = `${upcoming.prevMult.toFixed(2)}× → ${upcoming.speedMult.toFixed(2)}×  (${tag})`;
        const pillW = Math.min(Math.max(246, hudW * 0.48), 320);
        const pillH = 48;
        const pillX = centerX - pillW * 0.5;
        const pillY = Math.max(16, Math.min(hudH * 0.14, 78));
        hudCtx.save();
        hudCtx.globalAlpha = pulse;
        if (!this.reducedMotion) {
          hudCtx.shadowColor = isSlow ? 'rgba(56, 189, 248, 0.58)' : 'rgba(251, 146, 60, 0.66)';
          hudCtx.shadowBlur = 18;
        }
        hudCtx.fillStyle = isSlow ? 'rgba(10, 32, 50, 0.95)' : 'rgba(58, 22, 12, 0.95)';
        hudCtx.strokeStyle = isSlow ? '#7dd3fc' : '#fdba74';
        hudCtx.lineWidth = 2.2;
        if (typeof hudCtx.roundRect === 'function') {
          hudCtx.beginPath();
          hudCtx.roundRect(pillX, pillY, pillW, pillH, 12);
          hudCtx.fill();
          hudCtx.stroke();
        } else {
          hudCtx.fillRect(pillX, pillY, pillW, pillH);
          hudCtx.strokeRect(pillX, pillY, pillW, pillH);
        }
        hudCtx.shadowBlur = 0;
        // 底部倒计时收缩进度条
        const barPad = 12;
        const barMaxW = pillW - barPad * 2;
        hudCtx.fillStyle = 'rgba(255,255,255,0.18)';
        hudCtx.fillRect(pillX + barPad, pillY + pillH - 6, barMaxW, 3.5);
        hudCtx.fillStyle = isSlow ? '#7dd3fc' : '#fb923c';
        hudCtx.fillRect(pillX + barPad, pillY + pillH - 6, barMaxW * prog, 3.5);
        // 左右动态三箭头 + 居中双行醒目文案
        hudCtx.textAlign = 'center';
        hudCtx.textBaseline = 'middle';
        hudCtx.fillStyle = isSlow ? '#bae6fd' : '#fed7aa';
        hudCtx.font = '900 10.5px ui-monospace, Menlo, monospace';
        hudCtx.fillText(arrow, pillX + 24, pillY + pillH * 0.44);
        hudCtx.fillText(arrow, pillX + pillW - 24, pillY + pillH * 0.44);
        hudCtx.fillStyle = isSlow ? '#f0f9ff' : '#fff7ed';
        hudCtx.font = '900 13.5px "Microsoft YaHei", ui-monospace, Menlo, monospace';
        hudCtx.fillText(titleTxt, centerX, pillY + 15, pillW - 72);
        hudCtx.fillStyle = isSlow ? '#7dd3fc' : '#fdba74';
        hudCtx.font = '700 10.5px ui-monospace, Menlo, monospace';
        hudCtx.fillText(subTxt, centerX, pillY + 31, pillW - 72);
        hudCtx.restore();
      } else if (Math.abs(curMult - 1) >= 0.02) {
        const isSlow = curMult < 1;
        const badgeW = 92;
        const badgeH = 22;
        const bx = centerX - badgeW * 0.5;
        const by = Math.max(14, Math.min(hudH * 0.075, 40)) - badgeH * 0.5;
        hudCtx.save();
        hudCtx.fillStyle = isSlow ? 'rgba(10, 32, 50, 0.84)' : 'rgba(58, 22, 12, 0.86)';
        hudCtx.strokeStyle = isSlow ? 'rgba(125, 211, 252, 0.85)' : 'rgba(253, 186, 116, 0.88)';
        hudCtx.lineWidth = 1.25;
        if (typeof hudCtx.roundRect === 'function') {
          hudCtx.beginPath();
          hudCtx.roundRect(bx, by, badgeW, badgeH, 999);
          hudCtx.fill();
          hudCtx.stroke();
        } else {
          hudCtx.fillRect(bx, by, badgeW, badgeH);
        }
        hudCtx.fillStyle = isSlow ? '#bae6fd' : '#fed7aa';
        hudCtx.font = '800 11.5px ui-monospace, Menlo, monospace';
        hudCtx.textAlign = 'center';
        hudCtx.textBaseline = 'middle';
        hudCtx.fillText(`SV ×${curMult.toFixed(2)}`, centerX, by + badgeH * 0.5 + 0.5);
        hudCtx.restore();
      }
    }
    hudCtx.restore();
  }

  computeSideTrackWarnings(visualSongMs, leadMs = 1600) {
    const res = {
      L: { active: false, dt: Infinity, progress: 0, urgent: false, isHold: false },
      R: { active: false, dt: Infinity, progress: 0, urgent: false, isHold: false },
    };
    if (!this.notesState || !this.notesState.length) return res;
    for (const n of this.notesState) {
      if (n.headJudged || n.missed) continue;
      if (n.lane !== 'L' && n.lane !== 'R') continue;
      const dt = n.timeMs - visualSongMs;
      if (dt < -80 || dt > leadMs) continue;
      const slot = res[n.lane];
      if (!slot.active || dt < slot.dt) {
        slot.active = true;
        slot.dt = dt;
        slot.progress = clamp(1 - dt / leadMs, 0, 1);
        slot.urgent = dt <= 550;
        slot.isHold = n.type === 'side_hold';
      }
    }
    return res;
  }

  _drawRoundedRect(ctx, x, y, w, h, r) {
    if (typeof ctx.quadraticCurveTo !== 'function') {
      ctx.beginPath();
      ctx.rect?.(x, y, w, h);
      return;
    }
    const rr = Math.min(r, w * 0.5, h * 0.5);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  _traceChamferRect(ctx, x, y, w, h, cutTop = 0, cutBot = cutTop) {
    const ct = Math.max(0, Math.min(cutTop, w * 0.45, h * 0.45));
    const cb = Math.max(0, Math.min(cutBot, w * 0.45, h * 0.45));
    ctx.beginPath();
    ctx.moveTo(x + ct, y);
    ctx.lineTo(x + w - ct, y);
    if (ct > 0) ctx.lineTo(x + w, y + ct);
    ctx.lineTo(x + w, y + h - cb);
    if (cb > 0) ctx.lineTo(x + w - cb, y + h);
    ctx.lineTo(x + cb, y + h);
    if (cb > 0) ctx.lineTo(x, y + h - cb);
    ctx.lineTo(x, y + ct);
    ctx.closePath();
  }

  getSideWarningBoxY(geo, boxH) {
    // 严格置于顶部 SOFLAN 横幅 / 顶冠下方 与 中央 COMBO (judgeY - 210) 之间的安全阅读带，零遮挡！
    const comboY = geo.judgeY - 210;
    const safeTop = Math.max(68, (geo.top || 0) + 18);
    const safeMaxBottom = Math.max(safeTop + boxH, comboY - 36);
    const maxY = Math.max(safeTop, safeMaxBottom - boxH);
    const preferred = Math.round((geo.top || 0) + (geo.judgeY - (geo.top || 0)) * 0.24);
    return clamp(preferred, safeTop, maxY);
  }

  _drawSideTrackWarnings(ctx, geo, warn, sideKeyLabels, now) {
    if (geo.isM8) return;
    const theme = getPlayTheme(this.playTheme).palette;
    const alertStyle = getSideAlertStyle(this.sideAlertStyle).id;
    const bothActive = Boolean(warn.L?.active && warn.R?.active);

    // 1) 外侧轨纵向预热发光导带（所有风格通用，保证视线能直接关联外侧轨）
    for (const side of ['L', 'R']) {
      const info = warn[side];
      if (!info?.active) continue;
      const isLeft = side === 'L';
      const pulse = this.reducedMotion ? 0.85 : 0.62 + 0.36 * Math.sin(now * (info.urgent ? 0.026 : 0.013));
      const sx = isLeft ? geo.sideLeftX : geo.sideRightX;
      const preGrad = ctx.createLinearGradient(0, 0, 0, geo.judgeY);
      preGrad.addColorStop(0, `rgba(251, 191, 36, ${0.08 * pulse})`);
      preGrad.addColorStop(0.6, `rgba(251, 191, 36, ${0.22 * pulse})`);
      preGrad.addColorStop(1, `rgba(251, 191, 36, ${(info.urgent ? 0.48 : 0.30) * pulse})`);
      ctx.save();
      ctx.fillStyle = preGrad;
      ctx.fillRect(sx, 0, geo.sideW, geo.judgeY);
      ctx.strokeStyle = `rgba(254, 243, 199, ${0.82 * pulse})`;
      ctx.lineWidth = info.urgent ? 3 : 2;
      ctx.strokeRect(sx + 1, 1, geo.sideW - 2, geo.judgeY - 2);
      ctx.restore();
    }

    // 2) 风格 4：顶部宽幅横幅（banner-flash）
    if (alertStyle === 'banner-flash') {
      if (!warn.L?.active && !warn.R?.active) return;
      const urgent = Boolean((warn.L?.active && warn.L.urgent) || (warn.R?.active && warn.R.urgent));
      const pulse = this.reducedMotion ? 0.9 : 0.72 + 0.28 * Math.sin(now * (urgent ? 0.026 : 0.014));
      const bx = geo.left + 8;
      const bw = geo.width - 16;
      const bh = 56;
      const by = this.getSideWarningBoxY(geo, bh);
      const prog = Math.max(warn.L?.active ? warn.L.progress : 0, warn.R?.active ? warn.R.progress : 0);
      const label = bothActive
        ? `⚠ BOTH SIDES  [${sideKeyLabels[0] || 'L⇧'} / ${sideKeyLabels[1] || 'R⇧'}]`
        : warn.L?.active
          ? `◀ LEFT SIDE TRACK  [${sideKeyLabels[0] || 'L⇧'}${warn.L.isHold ? ' HOLD' : ''}]`
          : `RIGHT SIDE TRACK  [${warn.R.isHold ? 'HOLD ' : ''}${sideKeyLabels[1] || 'R⇧'}] ▶`;
      ctx.save();
      ctx.globalAlpha = Math.min(1, 0.86 + 0.14 * pulse);
      this._drawRoundedRect(ctx, bx, by, bw, bh, 10);
      ctx.fillStyle = theme.sideTrackAlertBg;
      ctx.fill();
      ctx.lineWidth = urgent ? 3 : 2.2;
      ctx.strokeStyle = urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.shadowColor = urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.shadowBlur = urgent ? 18 : 10;
      ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.fillStyle = theme.sideTrackAlertText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${bw >= 260 ? 16 : 13}px ui-monospace, Menlo, monospace`;
      ctx.fillText(label, bx + bw * 0.5, by + bh * 0.42, Math.max(60, bw - 22));

      const pad = 14;
      ctx.fillStyle = 'rgba(0,0,0,0.42)';
      ctx.fillRect(bx + pad, by + bh - 11, bw - pad * 2, 4.5);
      ctx.fillStyle = urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.fillRect(bx + pad, by + bh - 11, (bw - pad * 2) * clamp(prog, 0.06, 1), 4.5);
      ctx.restore();
      return;
    }

    // 3) 左右分侧预警风格：respect / arrow-wave / edge-glow
    for (const side of ['L', 'R']) {
      const info = warn[side];
      if (!info?.active) continue;
      const isLeft = side === 'L';
      const keyLbl = sideKeyLabels[isLeft ? 0 : 1] || (isLeft ? 'L⇧' : 'R⇧');
      const pulse = this.reducedMotion ? 0.88 : 0.68 + 0.32 * Math.sin(now * (info.urgent ? 0.026 : 0.013));

      if (alertStyle === 'edge-glow') {
        const gw = Math.max(44, Math.round(geo.width * 0.28));
        const gx = isLeft ? geo.left : geo.right - gw;
        const grad = ctx.createLinearGradient(isLeft ? gx : gx + gw, 0, isLeft ? gx + gw : gx, 0);
        grad.addColorStop(0, info.urgent ? `rgba(253, 224, 71, ${0.44 * pulse})` : `rgba(251, 191, 36, ${0.32 * pulse})`);
        grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
        ctx.save();
        ctx.fillStyle = grad;
        ctx.fillRect(gx, 0, gw, geo.judgeY);
        const badgeW = Math.min(120, Math.max(82, (geo.width - 16) * 0.46));
        const badgeH = 38;
        const bbx = isLeft ? geo.left + 6 : geo.right - badgeW - 6;
        const bby = this.getSideWarningBoxY(geo, badgeH);
        this._drawRoundedRect(ctx, bbx, bby, badgeW, badgeH, 8);
        ctx.fillStyle = theme.sideTrackAlertBg;
        ctx.fill();
        ctx.lineWidth = info.urgent ? 2.6 : 2;
        ctx.strokeStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
        ctx.stroke();
        ctx.fillStyle = theme.sideTrackAlertText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '900 12.5px ui-monospace, Menlo, monospace';
        ctx.fillText(isLeft ? `◀ ${keyLbl}` : `${keyLbl} ▶`, bbx + badgeW * 0.5, bby + 14, Math.max(36, badgeW - 12));
        ctx.font = '700 9px ui-monospace, Menlo, monospace';
        ctx.fillStyle = theme.sideTrackAlertEdge;
        ctx.fillText(info.isHold ? 'SIDE HOLD' : 'SIDE TRACK', bbx + badgeW * 0.5, bby + 28, Math.max(36, badgeW - 12));
        ctx.restore();
        continue;
      }

      if (alertStyle === 'arrow-wave') {
        const boxW = Math.min(156, Math.max(96, (geo.width - 14) * 0.48));
        const boxH = 64;
        const bx = isLeft ? geo.left + 5 : geo.right - boxW - 5;
        const by = this.getSideWarningBoxY(geo, boxH);
        const waveShift = this.reducedMotion ? 0 : Math.sin(now * 0.018) * 5 * (isLeft ? -1 : 1);
        ctx.save();
        ctx.globalAlpha = Math.min(1, 0.86 + 0.14 * pulse);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
        ctx.shadowColor = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
        ctx.shadowBlur = info.urgent ? 18 : 10;
        ctx.font = `900 ${boxW >= 122 ? 28 : 22}px ui-monospace, Menlo, monospace`;
        ctx.fillText(isLeft ? '◀◀◀' : '▶▶▶', bx + boxW * 0.5 + waveShift, by + 20);
        ctx.shadowBlur = 0;

        const pillX = bx + 4;
        const pillW = boxW - 8;
        this._drawRoundedRect(ctx, pillX, by + 38, pillW, 24, 999);
        ctx.fillStyle = theme.sideTrackAlertBg;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
        ctx.stroke();

        ctx.fillStyle = theme.sideTrackAlertText;
        ctx.font = `900 ${pillW >= 118 ? 11.5 : 10}px ui-monospace, Menlo, monospace`;
        const arrowWaveLabel = `${isLeft ? 'L' : 'R'}-SIDE [${keyLbl}]${info.isHold ? ' H' : ''}`;
        ctx.fillText(arrowWaveLabel, bx + boxW * 0.5, by + 50, Math.max(40, pillW - 14));
        ctx.restore();
        continue;
      }

      // 默认：respect 发光 SIDE TRACK 玻璃预警牌（位于安全阅读带，绝不碰撞 COMBO / MAX 100%）
      const halfW = (geo.width - 14) * 0.5;
      const boxW = Math.min(156, Math.max(96, halfW));
      const boxH = 66;
      const bx = isLeft ? geo.left + 5 : geo.right - boxW - 5;
      const by = this.getSideWarningBoxY(geo, boxH);

      ctx.save();
      ctx.globalAlpha = info.urgent ? Math.min(1, 0.92 + 0.08 * pulse) : 0.84 + 0.16 * pulse;
      this._drawRoundedRect(ctx, bx, by, boxW, boxH, 9);
      ctx.fillStyle = theme.sideTrackAlertBg;
      ctx.fill();

      ctx.save();
      if (typeof ctx.clip === 'function') ctx.clip();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 6;
      for (let x = bx - boxH; x < bx + boxW + boxH; x += 20) {
        ctx.beginPath();
        ctx.moveTo(x, by + boxH);
        ctx.lineTo(x + boxH * 0.8, by);
        ctx.stroke();
      }
      ctx.restore();

      this._drawRoundedRect(ctx, bx, by, boxW, boxH, 9);
      ctx.lineWidth = info.urgent ? 3 : 2.2;
      ctx.strokeStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.shadowColor = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.shadowBlur = info.urgent ? 16 : 9;
      ctx.stroke();
      ctx.shadowBlur = 0;

      ctx.fillStyle = theme.sideTrackAlertText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `900 ${boxW >= 122 ? 17 : 14}px ui-monospace, Menlo, monospace`;
      ctx.fillText('SIDE', bx + boxW * 0.5, by + 18, Math.max(42, boxW - 14));
      ctx.fillText('TRACK', bx + boxW * 0.5, by + 35, Math.max(42, boxW - 14));

      ctx.font = '800 10px ui-monospace, Menlo, monospace';
      ctx.fillStyle = info.urgent ? '#fef08a' : theme.sideTrackAlertEdge;
      ctx.fillText(
        isLeft ? `◀ ${keyLbl}${info.isHold ? ' HOLD' : ''}` : `${info.isHold ? 'HOLD ' : ''}${keyLbl} ▶`,
        bx + boxW * 0.5,
        by + 50,
        Math.max(42, boxW - 14)
      );

      const barPad = 9;
      const barW = boxW - barPad * 2;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
      ctx.fillRect(bx + barPad, by + boxH - 7, barW, 4);
      ctx.fillStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.fillRect(bx + barPad, by + boxH - 7, barW * clamp(info.progress, 0.06, 1), 4);
      ctx.restore();
    }
  }

  _safeHexRgb(hex, fallback = [182, 209, 100]) {
    if (Array.isArray(hex) && hex.length === 3) return hex;
    const s = String(hex || '').trim();
    const m = /^#?([0-9a-f]{6})$/i.exec(s);
    if (!m) return fallback;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  _drawStarburstPath(ctx, cx, cy, armX, armY, waist = 2.6) {
    ctx.beginPath();
    ctx.moveTo(cx - armX, cy);
    ctx.lineTo(cx - waist, cy - waist * 0.85);
    ctx.lineTo(cx, cy - armY);
    ctx.lineTo(cx + waist, cy - waist * 0.85);
    ctx.lineTo(cx + armX, cy);
    ctx.lineTo(cx + waist, cy + waist * 0.85);
    ctx.lineTo(cx, cy + armY);
    ctx.lineTo(cx - waist, cy + waist * 0.85);
    ctx.closePath();
  }

  _drawHexagonPath(ctx, cx, cy, rx, ry = rx) {
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      const ang = (Math.PI / 3) * k - Math.PI / 6;
      const px = cx + Math.cos(ang) * rx;
      const py = cy + Math.sin(ang) * ry;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  }

  _drawStyledTapNote(ctx, lx, y, lw, nh, isOuter, theme, noteSkin, laneIndex = 0, laneCount = 4) {
    const base = isOuter ? theme.noteOuter : theme.noteInner;
    const core = isOuter ? theme.noteOuterCore : theme.noteInnerCore;
    const rim = theme.noteDarkRim || 'rgba(10, 15, 22, 0.85)';
    const [gr, gg, gb] = this._safeHexRgb(base, theme.noteGlowRgb || [182, 209, 100]);
    const h = Math.max(nh, 15);
    const top = y - h * 0.5;
    const cx = lx + lw * 0.5;
    const hasRadial = typeof ctx.createRadialGradient === 'function';
    const hasLinear = typeof ctx.createLinearGradient === 'function';
    const hasQuad = typeof ctx.quadraticCurveTo === 'function';

    ctx.save();

    // 优先使用 Nano Banana 双色分离透明 WebP 音符精灵（outer 银白 / inner 彩核，高速读谱一眼秒分）
    const roleSuffix = isOuter ? 'outer' : 'inner';
    const noteSprite = getSkinSprite(`note-${noteSkin}-${roleSuffix}`, this._onSpriteReady);
    if (noteSprite && typeof ctx.drawImage === 'function') {
      const natRatio = noteSprite.naturalWidth / Math.max(1, noteSprite.naturalHeight);
      let sw;
      let sh;
      if (noteSkin === 'classic' || noteSkin === 'pill') {
        sw = lw * 0.99;
        sh = Math.max(14, Math.min(26, sw / natRatio));
      } else if (noteSkin === 'leaf') {
        sw = lw * 1.0;
        sh = Math.max(16, Math.min(28, sw / natRatio));
      } else if (noteSkin === 'diamond') {
        sw = lw * 0.94;
        sh = Math.max(18, Math.min(32, sw / natRatio));
      } else {
        sh = Math.min(lw * 0.78, noteSkin === 'circle' ? 36 : 32);
        sw = sh * natRatio;
      }
      // 底层克制光晕，增强暗色轨道立体感
      if (hasRadial) {
        const tint = isOuter ? '248, 250, 252' : `${gr}, ${gg}, ${gb}`;
        const g = ctx.createRadialGradient(cx, y, 2, cx, y, Math.max(sw, sh) * 0.56);
        g.addColorStop(0, `rgba(${tint}, ${isOuter ? 0.24 : 0.30})`);
        g.addColorStop(1, `rgba(${tint}, 0)`);
        ctx.fillStyle = g;
        ctx.fillRect(cx - sw * 0.64, y - sh * 0.64, sw * 1.28, sh * 1.28);
      }
      if (noteSkin === 'arrow') {
        // 原图箭头朝下 (+PI/2)，按 4B/6B 轨道方向精确旋转
        const angles4 = [Math.PI, Math.PI * 0.5, -Math.PI * 0.5, 0];
        const angles6 = [Math.PI, Math.PI * 0.75, Math.PI * 0.5, -Math.PI * 0.5, -Math.PI * 0.25, 0];
        const ang = laneCount >= 6
          ? (angles6[laneIndex % angles6.length] ?? 0)
          : (angles4[laneIndex % angles4.length] ?? 0);
        ctx.translate(cx, y);
        ctx.rotate(ang - Math.PI * 0.5);
        ctx.drawImage(noteSprite, -sw * 0.5, -sh * 0.5, sw, sh);
      } else {
        ctx.drawImage(noteSprite, cx - sw * 0.5, y - sh * 0.5, sw, sh);
      }
      ctx.restore();
      return;
    }

    if (noteSkin === 'circle') {
      // 对标《蔚蓝档案》光环 Note + osu!mania tekkito2：精密光环轮盘（无塑料球感，高速极锐利）
      const r = Math.min(lw * 0.42, 19.5);
      const outerAccent = isOuter ? '#f1f5f9' : base;
      const coreTint = isOuter ? '#ffffff' : core;

      // L1 极贴边微柔光（克制不溢散，避免高密纵连糊边）
      if (hasRadial) {
        const glow = ctx.createRadialGradient(cx, y, r * 0.88, cx, y, r * 1.18);
        glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.24)`);
        glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, y, r * 1.18, 0, Math.PI * 2);
        ctx.fill();
      }

      // L2 外圈深色隔离底盘（拉高与黑底轨道的边缘对比）
      ctx.beginPath();
      ctx.arc(cx, y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#0d131a';
      ctx.fill();

      // L2b 外圈第一层锐利银白描边
      ctx.lineWidth = 2.0;
      ctx.strokeStyle = '#f8fafc';
      ctx.stroke();

      // L2c 第二层间隔银白细光环
      ctx.beginPath();
      ctx.arc(cx, y, r * 0.84, 0, Math.PI * 2);
      ctx.strokeStyle = outerAccent;
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // L3 深色内环轮盘底色
      ctx.beginPath();
      ctx.arc(cx, y, r * 0.72, 0, Math.PI * 2);
      ctx.fillStyle = isOuter ? 'rgba(30, 41, 59, 0.92)' : `rgba(${Math.max(8, Math.round(gr * 0.22))}, ${Math.max(12, Math.round(gg * 0.22))}, ${Math.max(20, Math.round(gb * 0.26))}, 0.92)`;
      ctx.fill();

      // L4 内环 8 等分精密辐射刻度纹路（光环表盘质感）
      ctx.strokeStyle = isOuter ? 'rgba(241, 245, 249, 0.56)' : `rgba(${gr}, ${gg}, ${gb}, 0.72)`;
      ctx.lineWidth = 1.25;
      for (let k = 0; k < 8; k++) {
        const ang = (Math.PI / 4) * k;
        const innerTick = r * (k % 2 === 0 ? 0.48 : 0.56);
        const outerTick = r * 0.71;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * innerTick, y + Math.sin(ang) * innerTick);
        ctx.lineTo(cx + Math.cos(ang) * outerTick, y + Math.sin(ang) * outerTick);
        ctx.stroke();
      }

      // L5 高对比平实明亮内芯（外轨冰白/暖白、内轨清透天蓝/青绿）
      ctx.beginPath();
      ctx.arc(cx, y, r * 0.42, 0, Math.PI * 2);
      if (hasRadial) {
        const cg = ctx.createRadialGradient(cx, y, 0, cx, y, r * 0.42);
        cg.addColorStop(0, '#ffffff');
        cg.addColorStop(0.55, coreTint);
        cg.addColorStop(1, outerAccent);
        ctx.fillStyle = cg;
      } else {
        ctx.fillStyle = coreTint;
      }
      ctx.fill();

      // 内芯锐利白描边 + 中心小基准点
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, y, Math.max(1.8, r * 0.12), 0, Math.PI * 2);
      ctx.fillStyle = isOuter ? 'rgba(51, 65, 85, 0.65)' : '#ffffff';
      ctx.fill();

      ctx.restore();
      return;
    }

    if (noteSkin === 'arrow') {
      // 对标 osu!mania almond skin 4：圆角钝头粗箭头 + 纯白实线外描边，高速辨识度极高
      const angles4 = [Math.PI, Math.PI * 0.5, -Math.PI * 0.5, 0];
      const angles6 = [Math.PI, Math.PI * 0.75, Math.PI * 0.5, -Math.PI * 0.5, -Math.PI * 0.25, 0];
      const ang = laneCount >= 6
        ? (angles6[laneIndex % angles6.length] ?? 0)
        : (angles4[laneIndex % angles4.length] ?? 0);
      const sz = Math.min(lw * 0.41, 18.5);
      ctx.translate(cx, y);
      ctx.rotate(ang);

      const traceChunkyArrow = (s) => {
        ctx.beginPath();
        // 钝头宽翼粗箭头
        ctx.moveTo(s * 0.94, 0);
        ctx.lineTo(s * 0.04, -s * 0.88);
        ctx.lineTo(-s * 0.22, -s * 0.68);
        ctx.lineTo(s * 0.04, -s * 0.42);
        ctx.lineTo(-s * 0.88, -s * 0.42);
        ctx.lineTo(-s * 0.88, s * 0.42);
        ctx.lineTo(s * 0.04, s * 0.42);
        ctx.lineTo(-s * 0.22, s * 0.68);
        ctx.lineTo(s * 0.04, s * 0.88);
        ctx.closePath();
      };

      // L1 极贴合微暗影底托
      traceChunkyArrow(sz);
      ctx.lineWidth = 4.6;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.52)';
      if ('lineJoin' in ctx) ctx.lineJoin = 'round';
      ctx.stroke();

      // L2 主体饱满渐变填充
      if (hasLinear) {
        const ag = ctx.createLinearGradient(-sz * 0.88, 0, sz * 0.94, 0);
        ag.addColorStop(0, base);
        ag.addColorStop(0.68, core);
        ag.addColorStop(1, '#ffffff');
        ctx.fillStyle = ag;
      } else {
        ctx.fillStyle = base;
      }
      ctx.fill();

      // L3 清晰均匀的纯白实线外描边（almond 风格标志特征）
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // L4 内部简约高光 V 标（增强方向瞬时锁定）
      ctx.beginPath();
      ctx.moveTo(sz * 0.52, 0);
      ctx.lineTo(sz * 0.02, -sz * 0.34);
      ctx.lineTo(sz * 0.14, 0);
      ctx.lineTo(sz * 0.02, sz * 0.34);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
      ctx.fill();

      ctx.restore();
      return;
    }

    if (noteSkin === 'diamond') {
      // 晶棱宝石：六角折光晶块 + 紧致外发光 + 上下双面受光切面 + 内核十字棱线 + 镜面反光
      const ch = Math.min(11, lw * 0.22);
      const traceHex = (ox, oy, w, hh, c) => {
        ctx.beginPath();
        ctx.moveTo(ox + c, oy);
        ctx.lineTo(ox + w - c, oy);
        ctx.lineTo(ox + w, oy + hh * 0.5);
        ctx.lineTo(ox + w - c, oy + hh);
        ctx.lineTo(ox + c, oy + hh);
        ctx.lineTo(ox, oy + hh * 0.5);
        ctx.closePath();
      };

      // L1 紧致外发光
      if (hasRadial) {
        const glow = ctx.createRadialGradient(cx, y, h * 0.3, cx, y, lw * 0.58);
        glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.28)`);
        glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
        ctx.fillStyle = glow;
        ctx.fillRect(lx - 8, top - 8, lw + 16, h + 16);
      }

      // L2 深色外框 + L3 主体折光渐变
      traceHex(lx, top, lw, h, ch);
      ctx.strokeStyle = rim;
      ctx.lineWidth = 3.2;
      ctx.stroke();
      if (hasLinear) {
        const dg = ctx.createLinearGradient(0, top, 0, top + h);
        dg.addColorStop(0, '#ffffff');
        dg.addColorStop(0.26, core);
        dg.addColorStop(0.55, base);
        dg.addColorStop(1, `rgba(${Math.max(0, gr - 55)}, ${Math.max(0, gg - 55)}, ${Math.max(0, gb - 55)}, 0.96)`);
        ctx.fillStyle = dg;
      } else {
        ctx.fillStyle = base;
      }
      ctx.fill();

      // L4 上受光斜切面 + 下暗面棱线
      ctx.beginPath();
      ctx.moveTo(lx + ch, top + 1);
      ctx.lineTo(lx + lw - ch, top + 1);
      ctx.lineTo(lx + lw - 4, y);
      ctx.lineTo(lx + 4, y);
      ctx.closePath();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
      ctx.fill();

      // 外圈高光描边
      traceHex(lx, top, lw, h, ch);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // L5 内部晶核与切面棱线
      traceHex(lx + 6, top + 3.5, Math.max(8, lw - 12), Math.max(6, h - 7), Math.max(4, ch - 3));
      ctx.fillStyle = core;
      ctx.globalAlpha = 0.88;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 中心棱脊闪线
      ctx.beginPath();
      ctx.moveTo(lx + 4, y);
      ctx.lineTo(lx + lw - 4, y);
      ctx.moveTo(cx, top + 2);
      ctx.lineTo(cx, top + h - 2);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.56)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // L6 左上角镜面折光点
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      this._drawStarburstPath(ctx, lx + ch + 5, top + 4.5, 4.5, 3.2, 1.0);
      ctx.fill();

      ctx.restore();
      return;
    }

    if (noteSkin === 'pill') {
      // 霓虹丸粒：磨砂灯管胶囊 + 紧致外发光 + 双层描边 + 居中亮芯 + 双端高光帽 + 顶部玻璃弧光
      const rad = h * 0.5;
      if (hasRadial) {
        const glow = ctx.createRadialGradient(cx, y, h * 0.25, cx, y, lw * 0.56);
        glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.34)`);
        glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
        ctx.fillStyle = glow;
        ctx.fillRect(lx - 8, top - 8, lw + 16, h + 16);
      }

      // L2 深色描边 + L3 上下渐变主体
      this._drawRoundedRect(ctx, lx, top, lw, h, rad);
      ctx.strokeStyle = rim;
      ctx.lineWidth = 3.2;
      ctx.stroke();
      if (hasLinear) {
        const pg = ctx.createLinearGradient(0, top, 0, top + h);
        pg.addColorStop(0, '#ffffff');
        pg.addColorStop(0.24, core);
        pg.addColorStop(0.76, base);
        pg.addColorStop(1, `rgba(${Math.max(0, gr - 50)}, ${Math.max(0, gg - 50)}, ${Math.max(0, gb - 50)}, 0.96)`);
        ctx.fillStyle = pg;
      } else {
        ctx.fillStyle = base;
      }
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // L5 居中霓虹灯管芯
      const innerH = Math.max(4, h * 0.36);
      const innerPad = 7;
      this._drawRoundedRect(ctx, lx + innerPad, y - innerH * 0.5, Math.max(6, lw - innerPad * 2), innerH, innerH * 0.5);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fill();

      // 双端胶囊微高光点
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(lx + rad, y, Math.max(1.8, h * 0.14), 0, Math.PI * 2);
      ctx.arc(lx + lw - rad, y, Math.max(1.8, h * 0.14), 0, Math.PI * 2);
      ctx.fill();

      // L6 顶部玻璃镜面反光带
      const sheenW = Math.max(8, lw - rad * 2 - 4);
      this._drawRoundedRect(ctx, lx + rad + 2, top + 1.8, sheenW, Math.max(2, h * 0.18), 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
      ctx.fill();

      ctx.restore();
      return;
    }

    if (noteSkin === 'flat') {
      // 保留极简平条兼容分支
      ctx.fillStyle = base;
      ctx.fillRect(lx, y - h * 0.38, lw, h * 0.76);
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.fillRect(lx, y - h * 0.38, lw, Math.max(2, h * 0.18));
      ctx.strokeStyle = rim;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(lx, y - h * 0.38, lw, h * 0.76);
      ctx.restore();
      return;
    }

    if (noteSkin === 'leaf') {
      // 小松嫩叶：晨露琉璃叶形 + 柔金微晕 + 渐变叶肉 + 主叶脉与对称侧叶脉 + 露珠高光
      const lh = Math.max(h + 2, 17);
      const lTop = y - lh * 0.5;
      if (hasRadial) {
        const glow = ctx.createRadialGradient(cx, y, lh * 0.25, cx, y, lw * 0.56);
        glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.28)`);
        glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
        ctx.fillStyle = glow;
        ctx.fillRect(lx - 8, lTop - 8, lw + 16, lh + 16);
      }

      if (!hasQuad) {
        ctx.fillStyle = base;
        ctx.fillRect(lx, lTop, lw, lh);
        ctx.fillStyle = core;
        ctx.fillRect(lx + 6, y - 1.5, Math.max(6, lw - 12), 3);
        ctx.restore();
        return;
      }

      const r = Math.min(lh * 0.72, 12);
      const traceLeaf = () => {
        ctx.beginPath();
        ctx.moveTo(lx, lTop + r);
        ctx.quadraticCurveTo(lx, lTop, lx + r, lTop);
        ctx.lineTo(lx + lw - 2, lTop);
        ctx.quadraticCurveTo(lx + lw, lTop, lx + lw, lTop + lh * 0.36);
        ctx.lineTo(lx + lw, lTop + lh - r);
        ctx.quadraticCurveTo(lx + lw, lTop + lh, lx + lw - r, lTop + lh);
        ctx.lineTo(lx + 2, lTop + lh);
        ctx.quadraticCurveTo(lx, lTop + lh, lx, lTop + lh * 0.64);
        ctx.closePath();
      };

      // L2 深色对比边
      traceLeaf();
      ctx.strokeStyle = rim;
      ctx.lineWidth = 3.0;
      ctx.stroke();

      // L3 晨露渐变填充
      if (hasLinear) {
        const lg = ctx.createLinearGradient(lx, lTop, lx + lw, lTop + lh);
        lg.addColorStop(0, '#ffffff');
        lg.addColorStop(0.28, base);
        lg.addColorStop(0.75, core);
        lg.addColorStop(1, `rgba(${Math.max(0, gr - 38)}, ${Math.max(0, gg - 30)}, ${Math.max(0, gb - 40)}, 0.96)`);
        ctx.fillStyle = lg;
      } else {
        ctx.fillStyle = base;
      }
      ctx.fill();

      // L2b 奶油亮边
      ctx.strokeStyle = 'rgba(254, 249, 195, 0.88)';
      ctx.lineWidth = 1.4;
      ctx.stroke();

      // L5 弧形主叶脉 + 左右细侧叶脉
      ctx.beginPath();
      ctx.moveTo(lx + 5, lTop + lh - 4);
      ctx.quadraticCurveTo(cx, y - 1, lx + lw - 5, lTop + 4);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = 1.6;
      if ('lineCap' in ctx) ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.moveTo(cx - lw * 0.14, y + 1);
      ctx.lineTo(cx - lw * 0.24, y - lh * 0.24);
      ctx.moveTo(cx, y - 0.5);
      ctx.lineTo(cx + lw * 0.12, y + lh * 0.28);
      ctx.moveTo(cx + lw * 0.16, y - 2);
      ctx.lineTo(cx + lw * 0.08, y - lh * 0.3);
      ctx.stroke();

      // L6 顶部晨露镜面高光点
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.beginPath();
      ctx.arc(lx + lw * 0.22, lTop + lh * 0.28, 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
      return;
    }

    // classic（经典光条 · 对标 DJMAX RESPECT V 默认：略扁圆角 + 柔和渐变 + 顶部白高光 + 上下微羽化）
    const chClassic = Math.max(12.5, Math.round(h * 0.86));
    const cTop = y - chClassic * 0.5;
    if (hasLinear) {
      // 上下微羽化柔光垫层（收敛克制）
      const feather = ctx.createLinearGradient(0, cTop - 3, 0, cTop + chClassic + 3);
      feather.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0)`);
      feather.addColorStop(0.24, `rgba(${gr}, ${gg}, ${gb}, 0.22)`);
      feather.addColorStop(0.76, `rgba(${gr}, ${gg}, ${gb}, 0.22)`);
      feather.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
      ctx.fillStyle = feather;
      ctx.fillRect(lx, cTop - 3, lw, chClassic + 6);
    }

    // 主体略扁圆角渐变光条
    this._drawRoundedRect(ctx, lx, cTop, lw, chClassic, 4);
    ctx.strokeStyle = rim;
    ctx.lineWidth = 2.0;
    ctx.stroke();
    if (hasLinear) {
      const cg = ctx.createLinearGradient(0, cTop, 0, cTop + chClassic);
      cg.addColorStop(0, '#ffffff');
      cg.addColorStop(0.26, core);
      cg.addColorStop(0.68, base);
      cg.addColorStop(1, `rgba(${Math.max(0, gr - 52)}, ${Math.max(0, gg - 52)}, ${Math.max(0, gb - 52)}, 0.96)`);
      ctx.fillStyle = cg;
    } else {
      ctx.fillStyle = base;
    }
    ctx.fill();

    // 柔和白细边
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
    ctx.lineWidth = 1.0;
    ctx.stroke();

    // 顶部轻柔白高光带 + 居中柔和亮芯
    this._drawRoundedRect(ctx, lx + 3, cTop + 1.4, Math.max(6, lw - 6), Math.max(2, chClassic * 0.22), 1.5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fill();
    this._drawRoundedRect(ctx, lx + 6, y - 1.2, Math.max(4, lw - 12), 2.8, 1.4);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
    ctx.fill();

    ctx.restore();
  }

  _isHoldDimmed(note) {
    return Boolean(note && (note.missed || note.releasedEarly || note.headBroken));
  }

  _drawM8CatchPrism(ctx, cx, y, rw, rh, mPal) {
    // 方案 A · 绯樱菱晶：高饱和玫红双翼菱梭 + 深樱外描边 + 珍珠白内边 + 亮白菱晶核
    const hw = Math.max(12, rw * 1.02);
    const hh = Math.max(8, rh * 0.88);
    const cTop = mPal?.catchTop || '#ff9ec2';
    const cMid = mPal?.catchFill || '#ff3b82';
    const cBot = mPal?.catchBot || '#be185d';
    const cStroke = mPal?.catchStroke || '#fff1f5';
    const cRim = mPal?.catchDarkRim || '#831843';
    const cCore = mPal?.catchCore || '#ffffff';

    if (typeof ctx.createRadialGradient === 'function') {
      const glowR = Math.max(hw + 6, hh + 10);
      const glow = ctx.createRadialGradient(cx, y, hh * 0.2, cx, y, glowR);
      glow.addColorStop(0, 'rgba(244, 63, 94, 0.34)');
      glow.addColorStop(1, 'rgba(244, 63, 94, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(cx - glowR, y - glowR, glowR * 2, glowR * 2);
    }

    const traceWing = () => {
      ctx.beginPath();
      ctx.moveTo(cx, y - hh - 2.5);
      ctx.lineTo(cx + hw * 0.72, y - hh * 0.36);
      ctx.lineTo(cx + hw + 3, y);
      ctx.lineTo(cx + hw * 0.72, y + hh * 0.36);
      ctx.lineTo(cx, y + hh + 2.5);
      ctx.lineTo(cx - hw * 0.72, y + hh * 0.36);
      ctx.lineTo(cx - hw - 3, y);
      ctx.lineTo(cx - hw * 0.72, y - hh * 0.36);
      ctx.closePath();
    };

    traceWing();
    ctx.strokeStyle = cRim;
    ctx.lineWidth = 2.6;
    ctx.stroke();

    traceWing();
    if (typeof ctx.createLinearGradient === 'function') {
      const cg = ctx.createLinearGradient(cx, y - hh - 2.5, cx, y + hh + 2.5);
      cg.addColorStop(0, cTop);
      cg.addColorStop(0.45, cMid);
      cg.addColorStop(1, cBot);
      ctx.fillStyle = cg;
    } else {
      ctx.fillStyle = cMid;
    }
    ctx.fill();

    ctx.strokeStyle = cStroke;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    // 中央亮白菱晶核心
    const kh = Math.max(3.8, hh * 0.50);
    const kw = Math.max(5.2, kh * 1.25);
    ctx.beginPath();
    ctx.moveTo(cx, y - kh);
    ctx.lineTo(cx + kw, y);
    ctx.lineTo(cx, y + kh);
    ctx.lineTo(cx - kw, y);
    ctx.closePath();
    ctx.fillStyle = cCore;
    ctx.fill();
  }

  _drawStyledHoldBody(ctx, lx, topY, lw, bodyH, yHead, capH, holding, isDimmed, isSideHold, theme, holdStyle, now, noteSkin = this.noteSkin, showHeadCap = true) {
    const baseFill = isSideHold
      ? (holding ? theme.sideHoldActive : theme.sideHoldBody)
      : (holding ? theme.holdBodyActive : theme.holdBody);
    const edgeColor = isSideHold ? theme.sideNoteEdge : theme.holdEdge;
    const capColor = isSideHold ? (holding ? '#ffffff' : theme.sideNoteEdge) : (holding ? '#ffffff' : theme.holdCap);
    const [er, eg, eb] = this._safeHexRgb(edgeColor, [212, 255, 246]);
    const hasLinear = typeof ctx.createLinearGradient === 'function';
    const hasRadial = typeof ctx.createRadialGradient === 'function';

    ctx.save();
    const baseAlpha = Number.isFinite(ctx.globalAlpha) ? ctx.globalAlpha : 1;
    if (isDimmed) {
      // 失活/漏按/提前松手/起按 BREAK 长条：静止低饱和暗灰继续随谱下落，不放流光/脉冲/光晕，天然兼容 prefers-reduced-motion
      ctx.globalAlpha = baseAlpha * 0.56;
      if (hasLinear) {
        const dimGrad = ctx.createLinearGradient(lx, topY, lx + lw, topY);
        dimGrad.addColorStop(0, 'rgba(76, 82, 92, 0.34)');
        dimGrad.addColorStop(0.5, 'rgba(112, 118, 128, 0.48)');
        dimGrad.addColorStop(1, 'rgba(76, 82, 92, 0.34)');
        ctx.fillStyle = dimGrad;
      } else {
        ctx.fillStyle = 'rgba(90, 96, 106, 0.44)';
      }
      ctx.fillRect(lx, topY, lw, bodyH);

      // 居中极淡细线
      ctx.fillStyle = 'rgba(176, 184, 196, 0.22)';
      ctx.fillRect(lx + lw * 0.5 - 1, topY, 2, bodyH);

      // 双侧暗灰边轨
      ctx.fillStyle = 'rgba(148, 156, 168, 0.50)';
      ctx.fillRect(lx, topY, 2, bodyH);
      ctx.fillRect(lx + lw - 2, topY, 2, bodyH);

      // 低调暗灰尾帽（无白高光，保留明确收尾边界辅助读谱）
      if (bodyH > 12 && topY < yHead - 8) {
        const tailCapH = Math.max(3, capH * 0.36);
        ctx.fillStyle = 'rgba(148, 156, 168, 0.52)';
        ctx.fillRect(lx - 1, topY - tailCapH * 0.5, lw + 2, tailCapH);
      }

      // 柔和暗灰残断端边（仅在底边裁剪范围内绘制）
      if (showHeadCap) {
        const brokenCapH = Math.max(3.5, capH * 0.42);
        ctx.fillStyle = 'rgba(148, 156, 168, 0.52)';
        ctx.fillRect(lx - 1.5, yHead - brokenCapH * 0.5, lw + 3, brokenCapH);
      }

      ctx.restore();
      return;
    }

    ctx.globalAlpha = baseAlpha * (holding ? 0.92 : 0.78); // 未按中低透明度防遮挡

    if (holdStyle === 'pulse') {
      // 霓虹脉冲：半透明主体 + 居中激光芯 + 向上流动光节 + 双侧霓虹边
      if (hasLinear) {
        const bg = ctx.createLinearGradient(lx, 0, lx + lw, 0);
        bg.addColorStop(0, `rgba(${er}, ${eg}, ${eb}, 0.22)`);
        bg.addColorStop(0.5, baseFill);
        bg.addColorStop(1, `rgba(${er}, ${eg}, ${eb}, 0.22)`);
        ctx.fillStyle = bg;
      } else {
        ctx.fillStyle = baseFill;
      }
      ctx.fillRect(lx, topY, lw, bodyH);
      // 中心能量激光芯
      const coreW = Math.max(4, lw * (holding ? 0.30 : 0.22));
      ctx.fillStyle = holding ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.62)';
      ctx.fillRect(lx + (lw - coreW) * 0.5, topY, coreW, bodyH);
      // 动态向上疾行脉冲横纹
      const shift = this.reducedMotion ? 0 : (now * (holding ? 0.22 : 0.14)) % 24;
      ctx.fillStyle = holding ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.22)';
      for (let yy = topY + bodyH - shift; yy > topY; yy -= 24) {
        ctx.fillRect(lx + 2, yy - 2, Math.max(4, lw - 4), 3.5);
      }
      ctx.fillStyle = holding ? '#ffffff' : edgeColor;
      ctx.fillRect(lx, topY, 2.2, bodyH);
      ctx.fillRect(lx + lw - 2.2, topY, 2.2, bodyH);
    } else if (holdStyle === 'crystal') {
      // 晶格导轨：双侧亮金属导轨 + 流动斜向折光晶格 + 居中微光丝
      ctx.fillStyle = baseFill;
      ctx.fillRect(lx, topY, lw, bodyH);
      ctx.save();
      ctx.beginPath();
      ctx.rect?.(lx, topY, lw, bodyH);
      if (typeof ctx.clip === 'function') ctx.clip();
      const drift = this.reducedMotion ? 0 : (now * 0.08) % 18;
      ctx.strokeStyle = holding ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.24)';
      ctx.lineWidth = 2;
      for (let yy = topY - lw + drift; yy < topY + bodyH + lw; yy += 18) {
        ctx.beginPath();
        ctx.moveTo(lx, yy);
        ctx.lineTo(lx + lw, yy + lw * 0.65);
        ctx.stroke();
      }
      ctx.restore();
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.fillRect(lx + lw * 0.5 - 1, topY, 2, bodyH);
      ctx.fillStyle = holding ? '#ffffff' : edgeColor;
      ctx.fillRect(lx, topY, 3, bodyH);
      ctx.fillRect(lx + lw - 3, topY, 3, bodyH);
    } else if (holdStyle === 'block') {
      // 极简实心：高可读色柱 + 锐利亮边 + 中心细光丝
      ctx.fillStyle = baseFill;
      ctx.fillRect(lx + 1, topY, Math.max(6, lw - 2), bodyH);
      ctx.fillStyle = holding ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.16)';
      ctx.fillRect(lx + lw * 0.5 - 2, topY, 4, bodyH);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = holding ? 2 : 1.3;
      ctx.strokeRect(lx + 1, topY, Math.max(6, lw - 2), bodyH);
    } else {
      // ribbon（默认流光丝带）：半透明丝带 + 流动光波扫光 + 两侧柔和亮边
      if (hasLinear) {
        const bodyGrad = ctx.createLinearGradient(lx, topY, lx + lw, topY);
        bodyGrad.addColorStop(0, `rgba(${er}, ${eg}, ${eb}, ${holding ? 0.45 : 0.25})`);
        bodyGrad.addColorStop(0.5, holding ? 'rgba(240, 255, 252, 0.88)' : baseFill);
        bodyGrad.addColorStop(1, `rgba(${er}, ${eg}, ${eb}, ${holding ? 0.45 : 0.25})`);
        ctx.fillStyle = bodyGrad;
      } else {
        ctx.fillStyle = baseFill;
      }
      ctx.fillRect(lx, topY, lw, bodyH);

      // 流动光效波带（按住时更快更亮）
      if (!this.reducedMotion && bodyH > 20 && hasLinear) {
        const period = 84;
        const pos = ((now * (holding ? 0.16 : 0.08)) % period) / period;
        const waveY = topY + bodyH - pos * (bodyH + 40);
        const wg = ctx.createLinearGradient(0, waveY - 26, 0, waveY + 26);
        wg.addColorStop(0, 'rgba(255, 255, 255, 0)');
        wg.addColorStop(0.5, holding ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 255, 255, 0.20)');
        wg.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = wg;
        ctx.fillRect(lx + 2, Math.max(topY, waveY - 26), Math.max(4, lw - 4), Math.min(bodyH, 52));
      }

      // 居中纤细能量光丝
      ctx.fillStyle = holding ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.34)';
      ctx.fillRect(lx + lw * 0.5 - 1.5, topY, 3, bodyH);

      // 两侧亮边导轨
      ctx.fillStyle = holding ? '#ffffff' : edgeColor;
      ctx.fillRect(lx, topY, 2, bodyH);
      ctx.fillRect(lx + lw - 2, topY, 2, bodyH);
    }

    if (!isDimmed) {
      const headCx = lx + lw * 0.5;
      const isCircleSkin = noteSkin === 'circle' && !isSideHold;

      // 尾端帽：circle 皮肤采用半圆形圆顶收口，与精密光环呼应；其他保持平直清晰端帽
      if (bodyH > 14 && topY < yHead - 10) {
        if (isCircleSkin) {
          const domeR = Math.min(lw * 0.44, 18);
          ctx.beginPath();
          ctx.arc(headCx, topY, domeR, Math.PI, 0);
          ctx.closePath();
          ctx.fillStyle = baseFill;
          ctx.fill();
          ctx.strokeStyle = edgeColor;
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(headCx, topY, domeR * 0.52, Math.PI, 0);
          ctx.strokeStyle = 'rgba(255,255,255,0.78)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        } else {
          const tailCapH = Math.max(4, capH * 0.45);
          ctx.fillStyle = edgeColor;
          ctx.fillRect(lx - 1.5, topY - tailCapH * 0.5, lw + 3, tailCapH);
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(lx + 2, topY - 1, Math.max(4, lw - 4), 2);
        }
      }

      // 头端克制柔光 + 端帽
      if (hasRadial) {
        const haloR = (holding ? 0.92 : 0.58) * Math.max(lw * 0.5, 16);
        const halo = ctx.createRadialGradient(headCx, yHead, 2, headCx, yHead, haloR);
        halo.addColorStop(0, `rgba(255, 255, 255, ${holding ? 0.48 : 0.24})`);
        halo.addColorStop(0.55, `rgba(${er}, ${eg}, ${eb}, ${holding ? 0.24 : 0.12})`);
        halo.addColorStop(1, `rgba(${er}, ${eg}, ${eb}, 0)`);
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(headCx, yHead, haloR, 0, Math.PI * 2);
        ctx.fill();
      }

      if (isCircleSkin) {
        // 圆环呼应头帽
        const hr = Math.min(lw * 0.34, 14);
        ctx.beginPath();
        ctx.arc(headCx, yHead, hr, 0, Math.PI * 2);
        ctx.fillStyle = '#0d131a';
        ctx.fill();
        ctx.lineWidth = 2.0;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(headCx, yHead, hr * 0.52, 0, Math.PI * 2);
        ctx.fillStyle = holding ? '#ffffff' : edgeColor;
        ctx.fill();
      } else {
        ctx.fillStyle = capColor;
        if (holdStyle === 'ribbon') {
          this._drawRoundedRect(ctx, lx - 2.5, yHead - capH * 0.66, lw + 5, capH, 4.5);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.88)';
          ctx.lineWidth = 1.2;
          ctx.stroke();
        } else {
          ctx.fillRect(lx - 2.5, yHead - capH * 0.66, lw + 5, capH);
        }
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.fillRect(lx + 3, yHead - capH * 0.25, Math.max(4, lw - 6), 2.2);
      }
    }
    ctx.restore();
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
      this._drawStyledHoldBody(ctx, lx, topY, lw, bodyH, yHead, 12 * noteScaleY, n.holding, isDimmed, false, holdTheme, effHoldStyle, now, noteSkin, showHeadCap);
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
        const nh = 16 * noteScaleY;
        const innerH = 6 * noteScaleY;
        if (isStyledM8) {
          const isWide = span >= 2;
          const isInnerLane = n.lane >= 2 && n.lane <= 5;
          const cTop = isWide ? mPal.tapWideTop : isInnerLane ? mPal.tapInnerTop : mPal.tapOuterTop;
          const cMid = isWide ? mPal.tapWideMid : isInnerLane ? mPal.tapInnerMid : mPal.tapOuterMid;
          const cBot = isWide ? mPal.tapWideBot : isInnerLane ? mPal.tapInnerBot : mPal.tapOuterBot;
          const cEdge = isWide ? mPal.tapWideEdge : isInnerLane ? mPal.tapInnerEdge : mPal.tapOuterEdge;
          const radius = mPal.noteStyle === 'halo-glass' ? 3 : 4;
          this._drawRoundedRect(ctx, lx, y - nh * 0.5, lw, nh, radius);
          if (typeof ctx.createLinearGradient === 'function') {
            const ng = ctx.createLinearGradient(0, y - nh * 0.5, 0, y + nh * 0.5);
            ng.addColorStop(0, cTop);
            ng.addColorStop(0.45, cMid);
            ng.addColorStop(1, cBot);
            ctx.fillStyle = ng;
          } else {
            ctx.fillStyle = cMid;
          }
          ctx.fill();
          ctx.strokeStyle = cEdge;
          ctx.lineWidth = 1.6;
          ctx.stroke();
          // 顶部高光琉璃反射条
          ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
          ctx.fillRect(lx + 4, y - nh * 0.5 + 2, Math.max(4, lw - 8), Math.max(2, nh * 0.24));
        } else {
          ctx.fillStyle = span >= 2 ? '#fdf7d8' : '#eef3e6';
          ctx.fillRect(lx, y - nh * 0.5, lw, nh);
          ctx.fillStyle = span >= 2 ? '#8a9a4e' : '#34d399';
          ctx.fillRect(lx + 4, y - innerH * 0.5, Math.max(4, lw - 8), innerH);
        }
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
        const rh = 11 * noteScaleY;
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
      const ch = 17 * noteScaleY;
      const chIn = 6.5 * noteScaleY;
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

  _drawHorizontal3Slice(ctx, img, x, y, w, h, capRatio = 0.18) {
    if (!img || !img.naturalWidth || !img.naturalHeight || typeof ctx.drawImage !== 'function') return false;
    const sw = img.naturalWidth;
    const sh = img.naturalHeight;
    const capSrc = Math.max(1, Math.round(sw * capRatio));
    const capDst = Math.min(w * 0.42, h * (capSrc / Math.max(1, sh)));
    const midSrc = Math.max(1, sw - capSrc * 2);
    const midDst = Math.max(0, w - capDst * 2);
    ctx.drawImage(img, 0, 0, capSrc, sh, x, y, capDst, h);
    if (midDst > 0.5) {
      ctx.drawImage(img, capSrc, 0, midSrc, sh, x + capDst, y, midDst, h);
    }
    ctx.drawImage(img, sw - capSrc, 0, capSrc, sh, x + capDst + midDst, y, capDst, h);
    return true;
  }

  _drawVertical3Slice(ctx, img, x, y, w, h, capRatio = 0.15) {
    if (!img || !img.naturalWidth || !img.naturalHeight || typeof ctx.drawImage !== 'function') return false;
    const sw = img.naturalWidth;
    const sh = img.naturalHeight;
    const capSrc = Math.max(1, Math.round(sh * capRatio));
    const capDst = Math.min(h * 0.42, w * (capSrc / Math.max(1, sw)));
    const midSrc = Math.max(1, sh - capSrc * 2);
    const midDst = Math.max(0, h - capDst * 2);
    ctx.drawImage(img, 0, 0, sw, capSrc, x, y, w, capDst);
    if (midDst > 0.5) {
      ctx.drawImage(img, 0, capSrc, sw, midSrc, x, y + capDst, w, midDst);
    }
    ctx.drawImage(img, 0, sh - capSrc, sw, capSrc, x, y + capDst + midDst, w, capDst);
    return true;
  }

  _drawGearUpperFrame(ctx, geo, theme, themeObj, isFever, now) {
    const cab = geo.cabinet;
    if (!cab) return;
    const frameStyle = themeObj.frameStyle || 'forest';
    const fl = cab.fl || {};
    const hasGrad = typeof ctx.createLinearGradient === 'function';
    const hasQuad = typeof ctx.quadraticCurveTo === 'function';
    const frameLeft = cab.upperFrameLeft;
    const frameRight = cab.upperFrameRight;
    const frameW = cab.upperFrameW;
    const topY = cab.topMargin;
    const crownH = cab.crownH;
    const trackTop = cab.trackTop;
    const highwayBot = cab.highwayBot;
    const overhang = cab.crownOverhang || 0;
    const bw = cab.bezelW;
    const highH = Math.max(40, highwayBot - trackTop);

    // 1. 外轮廓阴影与主题一体化上轨机身 + 顶冠
    ctx.save();
    if (frameStyle === 'tablet') {
      // 学院平板一体化珍珠白外壳（自顶部包裹至底座最底端）
      const totalH = Math.max(120, cab.deckBot - topY);
      const cut = cab.isNarrowPreview ? 12 : 18;
      ctx.save();
      ctx.shadowColor = isFever ? 'rgba(244, 114, 182, 0.55)' : 'rgba(56, 189, 248, 0.35)';
      ctx.shadowBlur = 24;
      this._traceChamferRect(ctx, frameLeft - 2, topY, frameW + 4, totalH, cut, cut);
      if (hasGrad) {
        const tg = ctx.createLinearGradient(frameLeft, topY, frameRight, cab.deckBot);
        tg.addColorStop(0, '#f4fbff');
        tg.addColorStop(0.5, '#e2f2fa');
        tg.addColorStop(1, '#cbe6f5');
        ctx.fillStyle = tg;
      } else {
        ctx.fillStyle = '#e8f4fc';
      }
      ctx.fill();
      ctx.restore();
      this._traceChamferRect(ctx, frameLeft - 2, topY, frameW + 4, totalH, cut, cut);
      ctx.strokeStyle = isFever ? '#f472b6' : '#38bdf8';
      ctx.lineWidth = 2.0;
      ctx.stroke();

      // 顶部粉色/冰青装饰凹槽与四角微螺丝
      const notchW = Math.min(82, frameW * 0.22);
      ctx.fillStyle = '#f9a8d4';
      this._drawRoundedRect(ctx, frameLeft + frameW * 0.5 - notchW * 0.5, topY + 3, notchW, 4, 2);
      ctx.fill();
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(frameLeft + bw * 0.45, topY + crownH + 14, 3, Math.min(48, highH * 0.14));
      ctx.fillRect(frameRight - bw * 0.45 - 3, topY + crownH + 14, 3, Math.min(48, highH * 0.14));
      ctx.fillStyle = '#f9a8d4';
      ctx.fillRect(frameLeft + bw * 0.45, highwayBot - 44, 3, 28);
      ctx.fillRect(frameRight - bw * 0.45 - 3, highwayBot - 44, 3, 28);
      // 屏幕内嵌凹槽边框
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.52)';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(geo.outerLeft - 2, trackTop - 2, geo.outerWidth + 4, highH + 4);
      // 顶部内螺丝
      ctx.fillStyle = '#94a3b8';
      for (const [rx, ry] of [
        [frameLeft + 9, topY + 11], [frameRight - 9, topY + 11],
        [frameLeft + 9, highwayBot - 4], [frameRight - 9, highwayBot - 4],
      ]) {
        ctx.beginPath();
        ctx.arc(rx, ry, 2.0, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (frameStyle === 'mecha') {
      // 重装街机八角切角钢灰装甲上框
      const cut = cab.isNarrowPreview ? 14 : 22;
      ctx.save();
      ctx.shadowColor = isFever ? 'rgba(245, 158, 11, 0.45)' : 'rgba(6, 10, 14, 0.68)';
      ctx.shadowBlur = 24;
      this._traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, cut);
      if (hasGrad) {
        const mg = ctx.createLinearGradient(frameLeft, topY, frameRight, topY);
        mg.addColorStop(0, '#475569');
        mg.addColorStop(0.18, '#334155');
        mg.addColorStop(0.5, '#1e293b');
        mg.addColorStop(0.82, '#334155');
        mg.addColorStop(1, '#475569');
        ctx.fillStyle = mg;
      } else {
        ctx.fillStyle = '#2d3440';
      }
      ctx.fill();
      ctx.restore();
      this._traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, cut);
      ctx.strokeStyle = isFever ? '#f59e0b' : '#94a3b8';
      ctx.lineWidth = 2.0;
      ctx.stroke();
      // 内斜切装甲凹线
      this._traceChamferRect(ctx, frameLeft + 4, topY + 4, frameW - 8, (highwayBot - topY) - 4, Math.max(8, cut - 4), Math.max(8, cut - 4));
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      // 8 颗四角机械铆钉
      ctx.fillStyle = '#cbd5e1';
      for (const [rx, ry] of [
        [frameLeft + cut * 0.62, topY + 9], [frameRight - cut * 0.62, topY + 9],
        [frameLeft + 8, topY + cut * 0.72], [frameRight - 8, topY + cut * 0.72],
        [frameLeft + 8, highwayBot - cut * 0.65], [frameRight - 8, highwayBot - cut * 0.65],
        [frameLeft + cut * 0.62, highwayBot - 4], [frameRight - cut * 0.62, highwayBot - 4],
      ]) {
        ctx.beginPath();
        ctx.arc(rx, ry, 2.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#334155';
        ctx.fillRect(rx - 1, ry - 0.5, 2, 1);
        ctx.fillStyle = '#cbd5e1';
      }
    } else if (frameStyle === 'racing') {
      // 疾速赛车立柱与宽幅顶部发光灯箱（CYBER-RESPECT）
      ctx.save();
      ctx.shadowColor = isFever ? 'rgba(250, 204, 21, 0.5)' : 'rgba(239, 68, 68, 0.30)';
      ctx.shadowBlur = 22;
      ctx.fillStyle = '#14171f';
      ctx.fillRect(frameLeft, trackTop, frameW, highH + 8);
      ctx.restore();
      // 左右双色霓虹光轨（外红内青）
      ctx.fillStyle = '#1f2532';
      ctx.fillRect(frameLeft, trackTop, bw, highH + 8);
      ctx.fillRect(frameRight - bw, trackTop, bw, highH + 8);
      ctx.fillStyle = isFever ? '#facc15' : '#ef4444';
      ctx.fillRect(frameLeft + 2, trackTop + 8, 3, highH - 12);
      ctx.fillRect(frameRight - 5, trackTop + 8, 3, highH - 12);
      ctx.fillStyle = isFever ? '#fef08a' : '#22d3ee';
      ctx.fillRect(frameLeft + bw - 4, trackTop + 4, 2, highH - 4);
      ctx.fillRect(frameRight - bw + 2, trackTop + 4, 2, highH - 4);
      // 斜向导风进气刻槽
      ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
      for (let vy = trackTop + 26; vy < highwayBot - 24; vy += 46) {
        ctx.fillRect(frameLeft + 6, vy, 5, 1.8);
        ctx.fillRect(frameRight - 11, vy, 5, 1.8);
      }
      // 顶部宽幅灯箱
      const mqX = frameLeft - overhang;
      const mqW = frameW + overhang * 2;
      const mqCut = 8;
      this._traceChamferRect(ctx, mqX, topY, mqW, crownH + 2, mqCut, 4);
      if (hasGrad) {
        const qg = ctx.createLinearGradient(mqX, topY, mqX, topY + crownH);
        qg.addColorStop(0, '#2a303e');
        qg.addColorStop(0.5, '#12151c');
        qg.addColorStop(1, '#1f242f');
        ctx.fillStyle = qg;
      } else {
        ctx.fillStyle = '#151922';
      }
      ctx.fill();
      ctx.strokeStyle = isFever ? '#facc15' : '#64748b';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      // 灯箱内部青红斜条纹与发光标题
      ctx.fillStyle = '#22d3ee';
      ctx.fillRect(mqX + 14, topY + 6, mqW * 0.26, 2.2);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(mqX + mqW - 14 - mqW * 0.26, topY + crownH - 6, mqW * 0.26, 2.2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `italic 900 ${cab.isNarrowPreview ? 13 : 20}px ui-sans-serif, system-ui, sans-serif`;
      if (hasGrad) {
        const lg = ctx.createLinearGradient(mqX + mqW * 0.2, topY, mqX + mqW * 0.8, topY);
        lg.addColorStop(0, '#67e8f9');
        lg.addColorStop(0.5, '#f8fafc');
        lg.addColorStop(1, '#f87171');
        ctx.fillStyle = lg;
      } else {
        ctx.fillStyle = '#f8fafc';
      }
      ctx.fillText('CYBER-RESPECT', mqX + mqW * 0.5, topY + crownH * 0.44);
      ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
      ctx.font = `700 ${cab.isNarrowPreview ? 6.5 : 8}px ui-monospace, Menlo, monospace`;
      ctx.fillText('RACING GEAR SYSTEM', mqX + mqW * 0.5, topY + crownH * 0.78);
    } else if (frameStyle === 'piano') {
      // 音乐厅胡桃木立柱 + 外伸古典雕花木檐口
      ctx.save();
      ctx.shadowColor = isFever ? 'rgba(246, 201, 91, 0.45)' : 'rgba(12, 8, 4, 0.72)';
      ctx.shadowBlur = 26;
      ctx.fillStyle = '#311f12';
      ctx.fillRect(frameLeft, trackTop, frameW, highH + 4);
      ctx.restore();
      // 左右胡桃木立柱木纹渐变与双道古铜镶线
      for (const px of [frameLeft, frameRight - bw]) {
        if (hasGrad) {
          const wg = ctx.createLinearGradient(px, trackTop, px + bw, trackTop);
          wg.addColorStop(0, '#4f331e');
          wg.addColorStop(0.35, '#2b1a0e');
          wg.addColorStop(0.75, '#462c18');
          wg.addColorStop(1, '#24150a');
          ctx.fillStyle = wg;
        } else {
          ctx.fillStyle = '#3a2415';
        }
        ctx.fillRect(px, trackTop, bw, highH + 4);
      }
      ctx.fillStyle = isFever ? '#fde047' : '#d4a656';
      ctx.fillRect(frameLeft + 3, trackTop, 2, highH + 2);
      ctx.fillRect(frameLeft + bw - 3, trackTop, 1.4, highH + 2);
      ctx.fillRect(frameRight - bw + 1.6, trackTop, 1.4, highH + 2);
      ctx.fillRect(frameRight - 5, trackTop, 2, highH + 2);
      // 顶部古典阶梯式木雕檐口
      const cnX = frameLeft - overhang;
      const cnW = frameW + overhang * 2;
      if (hasGrad) {
        const cg = ctx.createLinearGradient(cnX, topY, cnX, topY + crownH);
        cg.addColorStop(0, '#5a3a22');
        cg.addColorStop(0.32, '#3c2514');
        cg.addColorStop(0.78, '#2b1a0e');
        cg.addColorStop(1, '#1e1208');
        ctx.fillStyle = cg;
      } else {
        ctx.fillStyle = '#3c2514';
      }
      ctx.fillRect(cnX, topY, cnW, Math.round(crownH * 0.48));
      ctx.fillRect(cnX + 5, topY + Math.round(crownH * 0.48), cnW - 10, Math.round(crownH * 0.30));
      ctx.fillRect(frameLeft - 3, topY + Math.round(crownH * 0.78), frameW + 6, Math.max(4, crownH - Math.round(crownH * 0.78)));
      // 古铜金镶边与居中巴洛克花饰
      ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(cnX + 1, topY + 1, cnW - 2, Math.round(crownH * 0.46));
      ctx.fillStyle = isFever ? '#fef08a' : '#e6be73';
      ctx.beginPath();
      const midX = cnX + cnW * 0.5;
      const crestY = topY + crownH * 0.56;
      ctx.moveTo(midX, crestY - 8);
      ctx.lineTo(midX + 16, crestY);
      ctx.lineTo(midX, crestY + 6);
      ctx.lineTo(midX - 16, crestY);
      ctx.closePath();
      ctx.fill();
      if (hasQuad) {
        ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
        ctx.lineWidth = 1.5;
        for (const dir of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(midX + dir * 18, crestY);
          ctx.quadraticCurveTo(midX + dir * 36, crestY - 10, midX + dir * 56, crestY);
          ctx.quadraticCurveTo(midX + dir * 38, crestY + 8, midX + dir * 24, crestY + 2);
          ctx.stroke();
        }
      }
    } else if (frameStyle === 'forest') {
      // 森系香槟金竖柱与拉丝橄榄绿内槽（止于底座肩部，形成阶梯错落！）
      ctx.save();
      ctx.shadowColor = isFever ? 'rgba(246, 201, 91, 0.42)' : 'rgba(18, 28, 16, 0.56)';
      ctx.shadowBlur = 24;
      ctx.fillStyle = '#2e3b22';
      ctx.fillRect(frameLeft, topY, frameW, (highwayBot - topY) + 4);
      ctx.restore();
      for (const px of [frameLeft, frameRight - bw]) {
        if (hasGrad) {
          const fg = ctx.createLinearGradient(px, topY, px + bw, topY);
          fg.addColorStop(0, '#c8ab62');
          fg.addColorStop(0.28, '#f0d88b');
          fg.addColorStop(0.55, '#9f8645');
          fg.addColorStop(0.82, '#3a4a2a');
          fg.addColorStop(1, '#26331b');
          ctx.fillStyle = fg;
        } else {
          ctx.fillStyle = '#c8ab62';
        }
        ctx.fillRect(px, topY, bw, (highwayBot - topY) + 4);
      }
      // 顶部横梁（微外伸）
      ctx.fillStyle = hasGrad
        ? (() => {
            const bg = ctx.createLinearGradient(0, topY, 0, topY + crownH);
            bg.addColorStop(0, '#4a5c36');
            bg.addColorStop(1, '#28341e');
            return bg;
          })()
        : '#3a4a2a';
      ctx.fillRect(frameLeft - overhang, topY, frameW + overhang * 2, crownH + 2);
      ctx.strokeStyle = isFever ? '#fde047' : '#d6b665';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(frameLeft - overhang + 0.5, topY + 0.5, frameW + overhang * 2 - 1, crownH + 1);
      // 柱顶金铆钉
      ctx.fillStyle = '#fef3c7';
      for (const rx of [frameLeft + bw * 0.42, frameRight - bw * 0.42]) {
        ctx.beginPath();
        ctx.arc(rx, topY + crownH * 0.5 + 1, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // pure-focus 极简曜黑钛灰切角框
      const cut = 10;
      ctx.save();
      ctx.shadowColor = isFever ? 'rgba(103, 232, 249, 0.35)' : 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = 16;
      this._traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, 0);
      ctx.fillStyle = '#141923';
      ctx.fill();
      ctx.restore();
      this._traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, 0);
      ctx.strokeStyle = isFever ? '#67e8f9' : 'rgba(148, 163, 184, 0.62)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = isFever ? '#67e8f9' : 'rgba(103, 232, 249, 0.42)';
      ctx.fillRect(frameLeft + 2, trackTop + 18, 1.8, Math.max(40, highH - 36));
      ctx.fillRect(frameRight - 3.8, trackTop + 18, 1.8, Math.max(40, highH - 36));
    }

    // 2. 轨道背景：左右独立侧轨 + 中央高对比主轨 + 分隔导轨
    ctx.fillStyle = theme.sideTrackBg;
    ctx.fillRect(geo.sideLeftX, trackTop, geo.sideW, highH);
    ctx.fillRect(geo.sideRightX, trackTop, geo.sideW, highH);

    if (hasGrad) {
      const mainGrad = ctx.createLinearGradient(0, trackTop, 0, highwayBot);
      mainGrad.addColorStop(0, theme.mainTop);
      mainGrad.addColorStop(0.65, theme.mainMid);
      mainGrad.addColorStop(1, theme.mainBot);
      ctx.fillStyle = mainGrad;
    } else {
      ctx.fillStyle = theme.mainMid;
    }
    ctx.fillRect(geo.left, trackTop, geo.width, highH);

    // 学院平板专属右上角玻璃斜向柔光反光
    if (fl.innerGlassSheen && hasGrad) {
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(geo.left + geo.width * 0.35, trackTop);
      ctx.lineTo(geo.outerRight, trackTop);
      ctx.lineTo(geo.outerRight, trackTop + highH * 0.56);
      ctx.closePath();
      const sg = ctx.createLinearGradient(geo.left + geo.width * 0.35, trackTop, geo.outerRight, trackTop + highH * 0.48);
      sg.addColorStop(0, 'rgba(255, 255, 255, 0)');
      sg.addColorStop(0.5, 'rgba(224, 242, 254, 0.045)');
      sg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = sg;
      ctx.fill();
      ctx.restore();
    }

    // 分隔导轨明确区分 L | 主轨 | R
    ctx.fillStyle = theme.sideGapTint;
    ctx.fillRect(geo.left - geo.sideGap, trackTop, geo.sideGap, highH);
    ctx.fillRect(geo.right, trackTop, geo.sideGap, highH);
    ctx.fillStyle = theme.sideGapLine;
    ctx.fillRect(geo.left - 1.2, trackTop, 1.4, highH);
    ctx.fillRect(geo.right, trackTop, 1.4, highH);

    // 内屏精致描边
    ctx.strokeStyle = isFever ? 'rgba(253, 247, 216, 0.58)' : 'rgba(253, 247, 216, 0.24)';
    ctx.lineWidth = 1;
    ctx.strokeRect(geo.outerLeft - 1, trackTop, geo.outerWidth + 2, highH);
    ctx.restore();
  }

  _drawGearFeverAndWings(ctx, geo, theme, themeObj, feverStyle, frameLeft, frameRight, W, H, now) {
    const cab = geo.cabinet || {
      trackTop: geo.top || 0,
      highwayBot: geo.judgeY,
      deckTop: geo.judgeY,
      upperFrameLeft: frameLeft,
      upperFrameRight: frameRight,
      fv: { mount: 'deck-shoulder-vines', sideGap: 0, wingReserve: 72 },
    };
    const isFever = this.feverMult > 1;
    const fillRatio = isFever ? 1 : clamp(this.feverGauge / 100, 0, 1);
    const pulse = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(now * 0.008);
    const hasDrawImg = typeof ctx.drawImage === 'function';
    const hasRad = typeof ctx.createRadialGradient === 'function';
    const hasGrad = typeof ctx.createLinearGradient === 'function';
    const hasBezier = typeof ctx.bezierCurveTo === 'function';
    const leftAvail = Math.max(18, frameLeft - 2);
    const rightAvail = Math.max(18, W - frameRight - 2);
    const sideAvail = Math.min(leftAvail, rightAvail);
    const trackH = Math.max(100, cab.highwayBot - cab.trackTop);

    // 1. 森系花叶绽放：扎根于更宽的底座左右肩部向上盘绕绽放
    if (feverStyle === 'petal-bloom') {
      const wingSp = getSkinSprite('fever-petal-bloom', this._onSpriteReady);
      const wingW = clamp(sideAvail + 2, 30, 92);
      const natRatio = wingSp && wingSp.naturalWidth > 0 ? wingSp.naturalHeight / wingSp.naturalWidth : 1.94;
      const wingH = Math.min(trackH + 14, Math.max(130, Math.round(wingW * natRatio)));
      const baseY = cab.deckTop + 6;
      const topY = Math.max(cab.trackTop + 4, baseY - wingH);

      for (const side of ['L', 'R']) {
        const drawX = side === 'L' ? Math.max(1, frameLeft - wingW + 3) : Math.min(W - wingW - 1, frameRight - 3);
        if (wingSp && hasDrawImg) {
          const drawWing = (alphaVal, clipRatio) => {
            ctx.save();
            ctx.globalAlpha = alphaVal;
            if (clipRatio < 0.999 && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
              const ch = wingH * clipRatio;
              ctx.beginPath();
              ctx.rect(drawX - 4, topY + wingH - ch, wingW + 8, ch + 8);
              ctx.clip();
            }
            if (side === 'R') {
              ctx.translate(drawX + wingW, topY);
              ctx.scale(-1, 1);
              ctx.drawImage(wingSp, 0, 0, wingW, wingH);
            } else {
              ctx.drawImage(wingSp, drawX, topY, wingW, wingH);
            }
            ctx.restore();
          };
          drawWing(0.42, 1);
          if (fillRatio > 0.01) {
            drawWing(isFever ? 0.98 : 0.92, isFever ? 1 : fillRatio);
          }
          // 已点亮花苞柔光光晕
          if (hasRad && fillRatio > 0.15) {
            ctx.save();
            for (const fpos of [0.22, 0.45, 0.68, 0.88]) {
              if (!isFever && fillRatio < fpos) continue;
              const bx = drawX + wingW * (side === 'L' ? 0.34 : 0.66);
              const by = topY + wingH * (1 - fpos);
              const g = ctx.createRadialGradient(bx, by, 1, bx, by, wingW * 0.36);
              g.addColorStop(0, isFever ? 'rgba(254, 240, 138, 0.62)' : 'rgba(190, 242, 100, 0.36)');
              g.addColorStop(1, 'rgba(190, 242, 100, 0)');
              ctx.fillStyle = g;
              ctx.beginPath();
              ctx.arc(bx, by, wingW * 0.36, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          }
          if (isFever && !this.reducedMotion) {
            ctx.save();
            for (let p = 0; p < 5; p++) {
              const fy = topY + wingH - ((now * 0.05 + p * 60) % wingH);
              const fx = drawX + wingW * (0.25 + 0.50 * Math.sin(now * 0.002 + p * 1.9));
              ctx.fillStyle = p % 2 === 0 ? '#fef08a' : '#bef264';
              ctx.globalAlpha = 0.78;
              ctx.beginPath();
              ctx.arc(fx, fy, 1.8 + (p % 2), 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.restore();
          }
        }
      }
      return;
    }

    // 2. 双悬浮六边全息环：与珍珠白平板保持 10..16px 清晰悬空距离
    if (feverStyle === 'hex-twin-rings') {
      const hexSp = getSkinSprite('fever-hex-ring', this._onSpriteReady);
      const airGap = Math.min(14, Math.max(6, Math.round(sideAvail * 0.16)));
      const size = clamp(sideAvail - airGap - 2, 42, 92);
      const r = size * 0.39;
      const ringY = Math.round(cab.trackTop + trackH * 0.44);
      const drawHex = (cx, cy, ratio, ringColor, glowColor, topTxt, mainTxt) => {
        ctx.save();
        if (hasRad) {
          const hg = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, size * 0.72);
          hg.addColorStop(0, glowColor);
          hg.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.fillStyle = hg;
          ctx.beginPath();
          ctx.arc(cx, cy, size * 0.72, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const ang = (Math.PI / 3) * k - Math.PI / 2;
          const px = cx + Math.cos(ang) * r;
          const py = cy + Math.sin(ang) * r;
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(10, 18, 32, 0.92)';
        ctx.fill();

        if (hexSp && hasDrawImg) {
          const spH = size;
          const spW = spH * (hexSp.naturalWidth / Math.max(1, hexSp.naturalHeight));
          ctx.drawImage(hexSp, cx - spW * 0.5, cy - spH * 0.5, spW, spH);
        } else {
          ctx.strokeStyle = ringColor;
          ctx.lineWidth = 2;
          ctx.stroke();
        }

        const innerR = r * 0.70;
        ctx.beginPath();
        ctx.arc(cx, cy, innerR, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * clamp(ratio, 0.04, 1));
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = 3.2;
        if ('lineCap' in ctx) ctx.lineCap = 'round';
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(224, 242, 254, 0.84)';
        ctx.font = `700 ${size < 52 ? 6.5 : 8.5}px ui-monospace, Menlo, monospace`;
        ctx.fillText(topTxt, cx, cy - (size < 52 ? 6 : 8));
        ctx.fillStyle = ringColor;
        ctx.font = `900 ${size < 52 ? 10 : 14}px ui-monospace, Menlo, monospace`;
        ctx.fillText(mainTxt, cx, cy + (size < 52 ? 5 : 6));
        ctx.restore();
      };
      const leftCx = Math.max(size * 0.5 + 1, frameLeft - airGap - size * 0.5);
      const rightCx = Math.min(W - size * 0.5 - 1, frameRight + airGap + size * 0.5);
      drawHex(leftCx, ringY, fillRatio, isFever ? '#fde047' : '#38bdf8', 'rgba(52, 211, 153, 0.28)', 'FEVER', `${Math.round(fillRatio * 100)}%`);
      drawHex(rightCx, ringY, isFever ? 1 : Math.max(0.22, fillRatio * 0.65), isFever ? '#f472b6' : '#e879f9', 'rgba(232, 121, 249, 0.28)', 'MULT', `×${Math.max(1, this.feverMult)}`);
      return;
    }

    // 3. LED 电平矩阵：独立螺栓金属支架外挂于八角钢灰机框两侧
    if (feverStyle === 'vu-led-matrix') {
      const vuSp = getSkinSprite('fever-vu-housing', this._onSpriteReady);
      const bracketGap = clamp(Math.round(sideAvail * 0.14), 5, 10);
      const vuW = clamp(sideAvail - bracketGap - 4, 24, 46);
      const vuH = Math.min(trackH - 42, Math.max(140, Math.round(trackH * 0.78)));
      const topY = Math.round(cab.trackTop + (trackH - vuH) * 0.5);
      const segCount = 18;
      const innerPadY = Math.max(12, Math.round(vuH * 0.065));
      const innerH = vuH - innerPadY * 2;
      const segStep = innerH / segCount;

      for (const side of ['L', 'R']) {
        const drawX = side === 'L' ? Math.max(2, frameLeft - bracketGap - vuW) : Math.min(W - vuW - 2, frameRight + bracketGap);
        // 上下斜切螺栓金属安装支架
        ctx.save();
        ctx.fillStyle = '#475569';
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        for (const by of [topY + 18, topY + vuH - 36]) {
          const bx = side === 'L' ? drawX + vuW - 2 : frameRight - 2;
          ctx.fillRect(bx, by, bracketGap + 4, 18);
          ctx.strokeRect(bx, by, bracketGap + 4, 18);
          ctx.fillStyle = '#cbd5e1';
          ctx.beginPath();
          ctx.arc(bx + (bracketGap + 4) * 0.5, by + 9, 1.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#475569';
        }
        ctx.restore();

        if (vuSp && hasDrawImg) {
          this._drawVertical3Slice(ctx, vuSp, drawX, topY, vuW, vuH, 0.14);
        } else {
          ctx.fillStyle = '#1b1f27';
          ctx.fillRect(drawX, topY, vuW, vuH);
        }
        const jitter = this.reducedMotion ? 0 : (this.lanePressed.size > 0 ? 0.12 : 0.03) * (0.5 + 0.5 * Math.sin(now * 0.02 + (side === 'L' ? 0 : 1.7)));
        const activeRatio = isFever ? 0.96 : clamp(fillRatio * 0.92 + jitter, 0.08, 1);
        if (activeRatio >= (this._vuPeakHold || 0) || (now - (this._vuPeakTime || 0)) > 950) {
          this._vuPeakHold = activeRatio;
          this._vuPeakTime = now;
        }
        const litCount = Math.round(segCount * activeRatio);
        const peakIdx = Math.min(segCount - 1, Math.max(0, Math.round(segCount * (this._vuPeakHold || 0)) - 1));
        const ledW = Math.max(10, vuW * 0.50);
        const ledX = drawX + (vuW - ledW) * 0.5;
        for (let s = 0; s < segCount; s++) {
          const sy = topY + innerPadY + innerH - (s + 1) * segStep + 1.6;
          const sh = Math.max(2.6, segStep - 3.6);
          const lit = s < litCount;
          const isPeak = s === peakIdx && peakIdx > 0;
          const color = s >= 14 ? '#ef4444' : s >= 10 ? '#f59e0b' : s >= 6 ? '#84cc16' : '#38bdf8';
          ctx.fillStyle = (lit || isPeak) ? color : 'rgba(8, 12, 16, 0.72)';
          ctx.fillRect(ledX, sy, ledW, sh);
          if (lit || isPeak) {
            ctx.fillStyle = 'rgba(255,255,255,0.36)';
            ctx.fillRect(ledX, sy, ledW, 1.1);
            if (isPeak) {
              ctx.fillStyle = 'rgba(248, 113, 113, 0.35)';
              ctx.fillRect(ledX - 4, sy - 1, ledW + 8, sh + 2);
            }
          }
        }
      }
      return;
    }

    // 4. 曲面玻璃灯柱：古铜巴洛克壁灯托架外挂，外壳全程完整显示，内部按 S 形曲线充液发光！
    if (feverStyle === 'curved-capsule') {
      const capSp = getSkinSprite('fever-capsule-chamber', this._onSpriteReady);
      const sconceGap = clamp(Math.round(sideAvail * 0.16), 7, 13);
      const capW = clamp(sideAvail - sconceGap - 4, 28, 66);
      const natRatio = capSp && capSp.naturalWidth > 0 ? capSp.naturalHeight / capSp.naturalWidth : 2.45;
      const capH = Math.min(trackH - 42, Math.max(140, Math.round(capW * natRatio)));
      const topY = Math.round(cab.trackTop + (trackH - capH) * 0.56);

      for (const side of ['L', 'R']) {
        const drawX = side === 'L' ? Math.max(2, frameLeft - sconceGap - capW) : Math.min(W - capW - 2, frameRight + sconceGap);
        const dir = side === 'L' ? -1 : 1;
        const anchorX = side === 'L' ? frameLeft + 1 : frameRight - 1;
        const tubeEdgeX = side === 'L' ? drawX + capW * 0.72 : drawX + capW * 0.28;

        // 古铜雕花壁灯上下托臂
        ctx.save();
        ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
        ctx.lineWidth = 3.2;
        if (hasBezier) {
          for (const armY of [topY + capH * 0.22, topY + capH * 0.80]) {
            ctx.beginPath();
            ctx.moveTo(anchorX, armY);
            ctx.bezierCurveTo(anchorX + dir * sconceGap * 0.6, armY - 8, tubeEdgeX, armY + 6, tubeEdgeX, armY);
            ctx.stroke();
            ctx.fillStyle = '#d4a656';
            ctx.beginPath();
            ctx.arc(anchorX, armY, 3.6, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          ctx.fillStyle = '#d4a656';
          ctx.fillRect(Math.min(anchorX, tubeEdgeX), topY + capH * 0.22 - 2, Math.abs(tubeEdgeX - anchorX), 4);
          ctx.fillRect(Math.min(anchorX, tubeEdgeX), topY + capH * 0.80 - 2, Math.abs(tubeEdgeX - anchorX), 4);
        }
        ctx.restore();

        // 完整显示玻璃管外壳（永不半截透明切掉金属盖）
        if (capSp && hasDrawImg) {
          ctx.save();
          ctx.globalAlpha = 0.94;
          if (side === 'R') {
            ctx.translate(drawX + capW, topY);
            ctx.scale(-1, 1);
            ctx.drawImage(capSp, 0, 0, capW, capH);
          } else {
            ctx.drawImage(capSp, drawX, topY, capW, capH);
          }
          ctx.restore();

          // S 形内腔液柱 + 上升气泡动态遮罩
          if (fillRatio > 0.02 && hasBezier && typeof ctx.clip === 'function') {
            ctx.save();
            const liquidTopY = topY + capH * (0.86 - 0.60 * fillRatio);
            ctx.beginPath();
            ctx.rect(drawX, liquidTopY, capW, topY + capH * 0.88 - liquidTopY);
            ctx.clip();
            ctx.beginPath();
            const cx = drawX + capW * 0.5;
            const rIn = capW * 0.16;
            const yTop = topY + capH * 0.24;
            const yBot = topY + capH * 0.86;
            ctx.moveTo(cx - rIn, yTop);
            ctx.bezierCurveTo(cx - rIn - dir * capW * 0.22, topY + capH * 0.44, cx - rIn + dir * capW * 0.22, topY + capH * 0.66, cx - rIn, yBot);
            ctx.lineTo(cx + rIn, yBot);
            ctx.bezierCurveTo(cx + rIn + dir * capW * 0.22, topY + capH * 0.66, cx + rIn - dir * capW * 0.22, topY + capH * 0.44, cx + rIn, yTop);
            ctx.closePath();
            if (hasGrad) {
              const lg = ctx.createLinearGradient(0, yBot, 0, yTop);
              lg.addColorStop(0, 'rgba(245, 158, 11, 0.58)');
              lg.addColorStop(0.55, 'rgba(253, 224, 71, 0.68)');
              lg.addColorStop(1, 'rgba(255, 251, 235, 0.78)');
              ctx.fillStyle = lg;
            } else {
              ctx.fillStyle = 'rgba(253, 224, 71, 0.55)';
            }
            ctx.fill();
            // 细微气泡
            if (!this.reducedMotion) {
              ctx.fillStyle = 'rgba(255, 251, 235, 0.78)';
              for (let b = 0; b < 4; b++) {
                const by = yBot - ((now * 0.03 + b * 36) % Math.max(20, yBot - liquidTopY));
                const bx = cx + Math.sin(now * 0.004 + b * 2.1) * rIn * 0.85;
                ctx.beginPath();
                ctx.arc(bx, by, 1.4 + (b % 2) * 0.7, 0, Math.PI * 2);
                ctx.fill();
              }
            }
            ctx.restore();
          }

          // 顶端切面水晶球冠发光
          const domeCx = drawX + capW * 0.5;
          const domeCy = topY + capH * 0.09;
          if (hasRad) {
            const dg = ctx.createRadialGradient(domeCx, domeCy, 1, domeCx, domeCy, capW * 0.58);
            dg.addColorStop(0, isFever ? 'rgba(255, 251, 235, 0.96)' : `rgba(253, 224, 71, ${0.32 + fillRatio * 0.52})`);
            dg.addColorStop(1, 'rgba(253, 224, 71, 0)');
            ctx.fillStyle = dg;
            ctx.beginPath();
            ctx.arc(domeCx, domeCy, capW * 0.58, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      return;
    }

    // 5. 弧形彩虹转速表：完全移除旧版左右红色直条！全部表盘渲染收敛至底座中央拱舱
    if (feverStyle === 'tachometer-arc') {
      return;
    }

    // 6. minimal-rail：嵌入钛灰外沿斜角导轨的极简呼吸光丝
    const slotTop = cab.trackTop + 18;
    const slotH = Math.max(80, trackH - 36);
    const fillH = Math.round(slotH * fillRatio);
    for (const side of ['L', 'R']) {
      const rx = side === 'L' ? frameLeft + 1 : frameRight - 4;
      ctx.save();
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      ctx.fillRect(rx, slotTop, 3, slotH);
      if (fillH > 1) {
        const fy = slotTop + slotH - fillH;
        ctx.fillStyle = isFever ? theme.judgeFever : '#67e8f9';
        ctx.globalAlpha = isFever ? 0.96 : 0.88;
        ctx.fillRect(rx, fy, 3, fillH);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(rx + 1.5, fy, 2.8 + pulse * 0.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  _drawKeycapLabel(ctx, text, cx, cy, keyW, keyH, style, activeStyle, active, isSide) {
    const label = String(text || '').trim();
    if (!label) return;
    const base = style || {};
    const act = activeStyle || {};
    const s = active ? { ...base, ...act } : base;

    const minDim = Math.max(16, Math.min(keyW || 36, keyH || 36));
    let fontSz = isSide
      ? clamp(Math.round(minDim * 0.34 * (base.fontScale || 1)), 10.5, 12.5)
      : clamp(Math.round(minDim * 0.40 * (base.fontScale || 1)), 13, 17.5);
    if (isSide) {
      if (label.length >= 3) fontSz = Math.max(9.5, fontSz * 0.86);
    } else if (label.length >= 3) {
      fontSz = Math.max(10, fontSz * 0.64);
    } else if (label.length === 2) {
      fontSz = Math.max(11, fontSz * 0.76);
    }

    const ly = cy + (keyH || 36) * (base.yOffRatio || 0);
    const hasPath = typeof ctx.beginPath === 'function' && typeof ctx.fill === 'function';

    // Subtle recessed legend cushion / nameplate for glossy or textured keycap surfaces
    if (base.plateFill && base.plateShape && hasPath) {
      ctx.save();
      const fillAlpha = active ? 0.55 : 1;
      ctx.globalAlpha = fillAlpha;
      const pw = isSide
        ? Math.max(22, Math.min(keyW * 0.92, fontSz * Math.max(2.0, label.length * 0.95) + 6))
        : Math.max(20, Math.min(keyW * 0.68, fontSz * Math.max(1.55, label.length * 0.92) + 8));
      const ph = Math.max(fontSz + 5, isSide ? 16 : 20);
      if (base.plateShape === 'circle' && typeof ctx.arc === 'function') {
        const pr = Math.max(pw, ph) * 0.48;
        ctx.beginPath();
        ctx.arc(cx, ly, pr, 0, Math.PI * 2);
        ctx.fillStyle = base.plateFill;
        ctx.fill();
        if (base.plateStroke && typeof ctx.stroke === 'function') {
          ctx.strokeStyle = base.plateStroke;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      } else if (base.plateShape === 'diamond' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
        const rx = Math.max(12, Math.min(keyW * 0.34, pw * 0.66));
        const ry = Math.max(12, Math.min(keyH * 0.34, ph * 0.68));
        ctx.beginPath();
        ctx.moveTo(cx, ly - ry);
        ctx.lineTo(cx + rx, ly);
        ctx.lineTo(cx, ly + ry);
        ctx.lineTo(cx - rx, ly);
        ctx.closePath();
        ctx.fillStyle = base.plateFill;
        ctx.fill();
        if (base.plateStroke && typeof ctx.stroke === 'function') {
          ctx.strokeStyle = base.plateStroke;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      } else if (typeof this._drawRoundedRect === 'function') {
        this._drawRoundedRect(ctx, cx - pw * 0.5, ly - ph * 0.5, pw, ph, ph * 0.46);
        ctx.fillStyle = base.plateFill;
        ctx.fill();
        if (base.plateStroke && typeof ctx.stroke === 'function') {
          ctx.strokeStyle = base.plateStroke;
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${fontSz}px 'Bahnschrift', 'Segoe UI', 'Arial Black', system-ui, sans-serif`;

    // Opposite-luminance crisp halo (never dark stroke on dark text)
    if (s.stroke && typeof ctx.strokeText === 'function') {
      const baseLw = s.strokeWidth || (isSide ? 2.4 : 2.8);
      ctx.lineWidth = Math.max(1.8, baseLw + (active ? 0.25 : 0));
      ctx.strokeStyle = s.stroke;
      if ('lineJoin' in ctx) ctx.lineJoin = 'round';
      if ('miterLimit' in ctx) ctx.miterLimit = 2;
      ctx.strokeText(label, cx, ly);
    }

    // Optional soft drop-shadow or backlit LED glow on fill pass only
    const shadowCol = !this.reducedMotion ? (active ? (s.glow || s.shadow) : (s.glow || s.shadow)) : null;
    if (shadowCol && 'shadowBlur' in ctx) {
      ctx.shadowColor = shadowCol;
      ctx.shadowBlur = active ? 6 : (s.glow ? 5 : 3);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = s.glow ? 0 : 1;
    }

    ctx.fillStyle = s.fill || '#f8fafc';
    ctx.fillText(label, cx, ly);

    if ('shadowBlur' in ctx) {
      ctx.shadowBlur = 0;
      ctx.shadowColor = 'transparent';
    }
    ctx.restore();
  }

  _drawGearBottomDeck(ctx, geo, theme, deckStyle, feverStyle, sideKeyLabels, curScrollMult, W, H, now) {
    const deck = getDeckStyle(deckStyle);
    const dl = deck.deckLayout || {};
    const cab = geo.cabinet || {
      deckLeft: Math.max(2, geo.outerLeft - 10),
      deckRight: Math.min(W - 2, geo.outerRight + 10),
      deckW: Math.min(W - 4, geo.outerWidth + 20),
      deckTop: geo.judgeY + 2,
      deckH: Math.max(96, H - geo.judgeY - 4),
      deckBot: H - 2,
      upperFrameLeft: geo.outerLeft - 10,
      upperFrameRight: geo.outerRight + 10,
      upperFrameW: geo.outerWidth + 20,
      highwayBot: geo.judgeY,
      neckH: 0,
      keybedH: Math.round(Math.max(96, H - geo.judgeY - 4) * 0.44),
      fasciaTop: geo.judgeY + Math.round(Math.max(96, H - geo.judgeY - 4) * 0.44),
      fasciaH: Math.max(40, Math.round(Math.max(96, H - geo.judgeY - 4) * 0.56)),
      isNarrowPreview: W < 700,
    };
    const ts = deck.textStyle || {
      keyOuter: '#f8fafc', keyInner: '#fef9c3', keySide: '#fde68a', keyStroke: 'rgba(10,14,10,0.8)',
      keyActive: '#0f172a', scoreColor: '#fdf7d8', gradeS: '#f6c95b', speedColor: '#ffffff', badgeColor: '#fef08a',
    };
    const isFever = this.feverMult > 1;
    const fillRatio = isFever ? 1 : clamp(this.feverGauge / 100, 0, 1);
    const centerXDeck = geo.left + geo.width * 0.5;
    const hasGrad = typeof ctx.createLinearGradient === 'function';
    const hasRad = typeof ctx.createRadialGradient === 'function';
    const hasDrawImg = typeof ctx.drawImage === 'function';
    const keyLabels = this.getKeyLabels(this.chart?.mode || '4B');
    const { score, rate, grade } = this.computeMetrics();
    const speedNum = Number(this.speed) || 2.8;
    const isSv = Math.abs(curScrollMult - 1) >= 0.02;
    const svColor = curScrollMult < 1 ? '#7dd3fc' : '#fdba74';

    const targetX = cab.deckLeft;
    const targetW = cab.deckW;
    const targetY = cab.deckTop;
    const targetH = cab.deckH;
    const fasciaTop = cab.fasciaTop;
    const fasciaH = cab.fasciaH;
    const shape = dl.shape || 'stepped-rounded';
    const chassisSp = getSkinSprite(`deck-${deck.id}-chassis`, this._onSpriteReady);

    // Layer 4a：6 套差异化机台底座外轮廓（阶梯圆角 / 颈部收腰 / 双层外扩梯形碳纤 / 双层胡桃木琴床）
    ctx.save();
    if (cab.neckH > 0) {
      // 机械颈部过渡连接（arcade-bms / cyber-respect / tablet-academy）
      const neckX = cab.upperFrameLeft + (shape === 'tablet-chin' ? 0 : 10);
      const neckW = cab.upperFrameW - (shape === 'tablet-chin' ? 0 : 20);
      ctx.fillStyle = shape === 'tablet-chin' ? '#e8f4fc' : '#141923';
      ctx.fillRect(neckX, cab.highwayBot, neckW, cab.neckH + 2);
      if (shape === 'trapezoid-armor') {
        ctx.strokeStyle = '#64748b';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(neckX, cab.highwayBot, neckW, cab.neckH);
      }
    }

    if (shape === 'cockpit-2tier') {
      // Tier 1: 外扩梯形碳纤维键床
      ctx.beginPath();
      ctx.moveTo(cab.upperFrameLeft, targetY);
      ctx.lineTo(cab.upperFrameRight, targetY);
      ctx.lineTo(cab.deckLeft + targetW, fasciaTop + 4);
      ctx.lineTo(cab.deckLeft, fasciaTop + 4);
      ctx.closePath();
      if (hasGrad) {
        const kg = ctx.createLinearGradient(0, targetY, 0, fasciaTop + 4);
        kg.addColorStop(0, '#2a303c');
        kg.addColorStop(1, '#12151d');
        ctx.fillStyle = kg;
      } else {
        ctx.fillStyle = '#1b1f28';
      }
      ctx.fill();
      ctx.strokeStyle = isFever ? '#facc15' : '#ef4444';
      ctx.lineWidth = 2;
      ctx.stroke();
      // Tier 2: 垂直碳纤维前面板
      if (!this._drawHorizontal3Slice(ctx, chassisSp, targetX, fasciaTop, targetW, fasciaH, 0.16)) {
        ctx.fillStyle = theme.deckMid;
        ctx.fillRect(targetX, fasciaTop, targetW, fasciaH);
      }
    } else if (shape === 'piano-2tier') {
      // Tier 1: 外扩透视胡桃木琴床 + 古铜斜边
      ctx.beginPath();
      ctx.moveTo(cab.upperFrameLeft, targetY);
      ctx.lineTo(cab.upperFrameRight, targetY);
      ctx.lineTo(cab.deckLeft + targetW, fasciaTop + 4);
      ctx.lineTo(cab.deckLeft, fasciaTop + 4);
      ctx.closePath();
      if (hasGrad) {
        const pg = ctx.createLinearGradient(0, targetY, 0, fasciaTop + 4);
        pg.addColorStop(0, '#4f331d');
        pg.addColorStop(0.55, '#2c1b0e');
        pg.addColorStop(1, '#1c1008');
        ctx.fillStyle = pg;
      } else {
        ctx.fillStyle = '#332012';
      }
      ctx.fill();
      ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      // 凹陷黑色琴键槽
      const bedPad = Math.max(12, Math.round(targetW * 0.08));
      ctx.fillStyle = '#120b06';
      ctx.fillRect(geo.outerLeft - 6, targetY + 4, geo.outerWidth + 12, cab.keybedH - 6);
      // Tier 2: 垂直胡桃木雕花前面板
      if (!this._drawHorizontal3Slice(ctx, chassisSp, targetX, fasciaTop, targetW, fasciaH, 0.16)) {
        ctx.fillStyle = '#2a1a0f';
        ctx.fillRect(targetX, fasciaTop, targetW, fasciaH);
      }
      // 顶部连接金线
      ctx.fillStyle = isFever ? '#fef08a' : '#d4a656';
      ctx.fillRect(targetX + 6, fasciaTop, targetW - 12, 1.8);
      void bedPad;
    } else if (shape === 'trapezoid-armor') {
      // 上层外扩装甲键床 + 下层宽幅铆钉钢板
      ctx.beginPath();
      ctx.moveTo(cab.upperFrameLeft + 6, targetY);
      ctx.lineTo(cab.upperFrameRight - 6, targetY);
      ctx.lineTo(targetX + targetW, fasciaTop + 6);
      ctx.lineTo(targetX, fasciaTop + 6);
      ctx.closePath();
      ctx.fillStyle = '#2a303b';
      ctx.fill();
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      if (!this._drawHorizontal3Slice(ctx, chassisSp, targetX, fasciaTop - 2, targetW, fasciaH + 2, 0.16)) {
        ctx.fillStyle = theme.deckMid;
        ctx.fillRect(targetX, fasciaTop, targetW, fasciaH);
      }
    } else if (shape === 'tablet-chin') {
      // 学院平板底部珍珠白触控下巴（内嵌浅冰青键槽）
      const keyWellX = targetX + Math.round(targetW * 0.045);
      const keyWellW = targetW - Math.round(targetW * 0.09);
      this._drawRoundedRect(ctx, keyWellX, targetY + 4, keyWellW, cab.keybedH - 4, 10);
      ctx.fillStyle = 'rgba(186, 230, 253, 0.38)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      if (!this._drawHorizontal3Slice(ctx, chassisSp, targetX + 8, fasciaTop + 2, targetW - 16, fasciaH - 6, 0.16)) {
        ctx.fillStyle = '#e8f4fc';
        ctx.fillRect(targetX + 8, fasciaTop + 2, targetW - 16, fasciaH - 6);
      }
    } else {
      // forest-vinyl (阶梯圆角) & crystal-prism (极简切角)
      if (!this._drawHorizontal3Slice(ctx, chassisSp, targetX, targetY, targetW, targetH, 0.16)) {
        if (hasGrad) {
          const dg = ctx.createLinearGradient(0, targetY, 0, targetY + targetH);
          dg.addColorStop(0, theme.deckTop);
          dg.addColorStop(0.5, theme.deckMid);
          dg.addColorStop(1, theme.deckBot);
          ctx.fillStyle = dg;
        } else {
          ctx.fillStyle = theme.deckMid;
        }
        this._traceChamferRect(ctx, targetX, targetY, targetW, targetH, shape === 'chamfer-slim' ? 8 : 6, 10);
        ctx.fill();
        ctx.strokeStyle = isFever ? theme.borderFever : theme.borderNormal;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      // 阶梯投影线强化上下错层感
      ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
      ctx.fillRect(cab.upperFrameLeft, targetY + 1, cab.upperFrameW, 4);
      ctx.fillStyle = isFever ? theme.judgeFever : theme.judgeMain;
      ctx.globalAlpha = 0.72;
      ctx.fillRect(targetX + 8, targetY, targetW - 16, 2);
    }
    ctx.restore();

    // 独立弧形彩虹 LED 转速表（半弧凹舱自然坐落底座顶沿与赛道底端之间）
    if (feverStyle === 'tachometer-arc') {
      const tSp = getSkinSprite('fever-tacho-bezel', this._onSpriteReady);
      const tW = Math.min(targetW * 0.40, W < 700 ? 118 : 168);
      const natRatio = tSp && tSp.naturalWidth > 0 ? tSp.naturalHeight / tSp.naturalWidth : 0.545;
      const tH = Math.round(tW * natRatio);
      const tx = centerXDeck - tW * 0.5;
      const ty = targetY - Math.round(tH * 0.76);
      const arcCx = centerXDeck;
      const arcCy = ty + tH * 0.88;
      ctx.save();
      if (tSp && hasDrawImg) {
        ctx.drawImage(tSp, tx, ty, tW, tH);
      } else {
        ctx.fillStyle = '#0e1116';
        ctx.beginPath();
        ctx.arc(arcCx, arcCy, tW * 0.46, Math.PI, 0);
        ctx.fill();
      }
      const segs = 14;
      const rx = tW * 0.34;
      const ry = tH * 0.58;
      for (let s = 0; s < segs; s++) {
        const lit = isFever || fillRatio >= (s + 1) / segs;
        const a = Math.PI * 1.08 + (Math.PI * 0.84 / (segs - 1)) * s;
        const lx = arcCx + Math.cos(a) * rx;
        const ly = arcCy + Math.sin(a) * ry;
        ctx.fillStyle = !lit ? 'rgba(255,255,255,0.12)' : (s >= 11 ? '#ef4444' : s >= 8 ? '#f97316' : s >= 4 ? '#facc15' : '#4ade80');
        ctx.beginPath();
        ctx.arc(lx, ly, W < 700 ? 2.1 : 2.8, 0, Math.PI * 2);
        ctx.fill();
      }
      const needleAng = Math.PI * 1.08 + Math.PI * 0.84 * (isFever ? 0.96 : fillRatio);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = W < 700 ? 1.6 : 2.1;
      ctx.beginPath();
      ctx.moveTo(arcCx, arcCy);
      ctx.lineTo(arcCx + Math.cos(needleAng) * (rx * 0.86), arcCy + Math.sin(needleAng) * (ry * 0.86));
      ctx.stroke();
      ctx.fillStyle = isFever ? '#fde047' : '#e2e8f0';
      ctx.font = `900 ${W < 700 ? 7.5 : 9}px ui-monospace, Menlo, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(isFever ? `×${this.feverMult}` : 'FEVER', arcCx, arcCy - tH * 0.18);
      ctx.restore();
    }

    // Layer 4b：轨道精确对齐的独立主轨键帽（钢琴键保留修长比例，其余按底座键床居中）
    const isPiano = Boolean(deck.isPiano);
    const keyCy = isPiano
      ? targetY + cab.keybedH * 0.50
      : targetY + cab.keybedH * (feverStyle === 'tachometer-arc' ? 0.58 : 0.50);
    const outerKeySp = getSkinSprite(`deck-${deck.id}-keyOuter`, this._onSpriteReady);
    const innerKeySp = getSkinSprite(`deck-${deck.id}-keyInner`, this._onSpriteReady);
    const sideKeySp = getSkinSprite(`deck-${deck.id}-keySide`, this._onSpriteReady);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const keyLabelStyles = deck.keyLabelStyle || {
      outer: { fill: ts.keyOuter, stroke: 'rgba(10, 14, 18, 0.9)', strokeWidth: 3.2 },
      inner: { fill: ts.keyInner, stroke: 'rgba(10, 14, 18, 0.9)', strokeWidth: 3.2 },
      side: { fill: ts.keySide, stroke: 'rgba(10, 14, 18, 0.9)', strokeWidth: 3.0 },
      active: { fill: '#ffffff', stroke: 'rgba(10, 14, 18, 0.95)', strokeWidth: 3.5 },
    };

    for (let i = 0; i < geo.laneCount; i++) {
      const cx = geo.left + (i + 0.5) * geo.laneW;
      const active = this.lanePressed.has(i) || this.activeHolds.has(i);
      const isInner = isPiano
        ? (geo.laneCount === 4 ? (i === 1 || i === 2) : (i === 1 || i === 4))
        : (i > 0 && i < geo.laneCount - 1);
      const sp = isInner ? innerKeySp : outerKeySp;
      const pressY = active ? 2.5 : 0;
      const pressScale = active ? 0.94 : 1.0;

      ctx.save();
      let bw = 36;
      let bh = 36;
      if (sp && hasDrawImg) {
        const maxH = isPiano
          ? Math.min(cab.keybedH - 8, 72)
          : Math.min(cab.keybedH - 8, 48);
        const maxW = isPiano
          ? Math.min(geo.laneW - 4, Math.max(30, maxH * (sp.naturalWidth / Math.max(1, sp.naturalHeight)) * 1.15))
          : Math.min(geo.laneW - 5, 52);
        const scale = Math.min(maxW / Math.max(1, sp.naturalWidth), maxH / Math.max(1, sp.naturalHeight)) * pressScale;
        bw = sp.naturalWidth * scale;
        bh = sp.naturalHeight * scale;
        ctx.drawImage(sp, cx - bw * 0.5, keyCy - bh * 0.5 + pressY, bw, bh);
      } else {
        const r = Math.min(18, geo.laneW * 0.32) * pressScale;
        bw = r * 2;
        bh = r * 2;
        ctx.beginPath();
        ctx.arc(cx, keyCy + pressY, r, 0, Math.PI * 2);
        ctx.fillStyle = active ? theme.orbActive : theme.orbBg;
        ctx.fill();
        ctx.strokeStyle = active ? '#ffffff' : theme.orbRing;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      if (active && hasRad) {
        const glowR = Math.min(30, geo.laneW * 0.50);
        const kg = ctx.createRadialGradient(cx, keyCy + pressY, Math.max(2, glowR * 0.28), cx, keyCy + pressY, glowR);
        kg.addColorStop(0, isFever ? 'rgba(253, 224, 71, 0.14)' : 'rgba(255, 255, 255, 0.12)');
        kg.addColorStop(0.62, isFever ? 'rgba(253, 224, 71, 0.36)' : 'rgba(186, 230, 253, 0.28)');
        kg.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = kg;
        ctx.beginPath();
        ctx.arc(cx, keyCy + pressY, glowR, 0, Math.PI * 2);
        ctx.fill();
      }
      this._drawKeycapLabel(
        ctx,
        keyLabels[i] || '',
        cx,
        keyCy + pressY,
        bw,
        bh,
        isInner ? keyLabelStyles.inner : keyLabelStyles.outer,
        keyLabelStyles.active,
        active,
        false
      );
      ctx.restore();
    }

    // Layer 4c：独立左右侧轨键帽控件
    for (const [side, sx, label] of [
      ['L', geo.sideLeftX, sideKeyLabels[0] || 'L⇧'],
      ['R', geo.sideRightX, sideKeyLabels[1] || 'R⇧'],
    ]) {
      const cx = sx + geo.sideW * 0.5;
      const active = this.lanePressed.has(side) || this.activeHolds.get(side)?.type === 'side_hold';
      const pressY = active ? 2 : 0;
      ctx.save();
      let bw = 28;
      let bh = 28;
      if (sideKeySp && hasDrawImg) {
        const maxW = Math.min(geo.sideW + 2, 40);
        const maxH = isPiano ? Math.min(cab.keybedH - 16, 56) : Math.min(cab.keybedH - 14, 38);
        const sc = Math.min(maxW / Math.max(1, sideKeySp.naturalWidth), maxH / Math.max(1, sideKeySp.naturalHeight)) * (active ? 0.93 : 1);
        bw = sideKeySp.naturalWidth * sc;
        bh = sideKeySp.naturalHeight * sc;
        ctx.drawImage(sideKeySp, cx - bw * 0.5, keyCy - bh * 0.5 + pressY, bw, bh);
      } else {
        const sr = Math.max(11, Math.min(15, geo.sideW * 0.34));
        bw = sr * 2;
        bh = sr * 2;
        ctx.beginPath();
        ctx.arc(cx, keyCy + pressY, sr, 0, Math.PI * 2);
        ctx.fillStyle = active ? '#f6b64c' : '#261c10';
        ctx.fill();
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (active && hasRad) {
        const sg = ctx.createRadialGradient(cx, keyCy + pressY, 4, cx, keyCy + pressY, 20);
        sg.addColorStop(0, 'rgba(253, 224, 71, 0.12)');
        sg.addColorStop(0.62, 'rgba(253, 224, 71, 0.34)');
        sg.addColorStop(1, 'rgba(253, 224, 71, 0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.arc(cx, keyCy + pressY, 20, 0, Math.PI * 2);
        ctx.fill();
      }
      this._drawKeycapLabel(
        ctx,
        label,
        cx,
        keyCy + pressY,
        bw,
        bh,
        keyLabelStyles.side,
        keyLabelStyles.active,
        active,
        true
      );
      ctx.restore();
    }

    // Layer 4d：独立下排三大仪表（严格按原画对齐 speedStyle / scoreMode / badgeStyle）
    const meterCy = fasciaTop + fasciaH * 0.50;
    const slotSideW = Math.max(54, Math.min(84, targetW * 0.21));
    const spdCx = targetX + slotSideW * 0.5 + Math.max(10, targetW * 0.025);
    const modeCx = targetX + targetW - slotSideW * 0.5 - Math.max(10, targetW * 0.025);
    const speedStyle = dl.speedStyle || 'vinyl-clean';
    const scoreMode = dl.scoreMode || 'score-grade';

    const spdSp = getSkinSprite(`deck-${deck.id}-gaugeSpeed`, this._onSpriteReady);
    ctx.save();
    if (spdSp && hasDrawImg) {
      const maxSw = slotSideW - 6;
      const maxSh = Math.min(fasciaH - 12, 54);
      const sc = Math.min(maxSw / Math.max(1, spdSp.naturalWidth), maxSh / Math.max(1, spdSp.naturalHeight));
      const sw = spdSp.naturalWidth * sc;
      const sh = spdSp.naturalHeight * sc;
      if (deck.isVinyl) {
        ctx.save();
        ctx.translate(spdCx, meterCy);
        if (!this.reducedMotion) ctx.rotate(now * 0.0009);
        ctx.drawImage(spdSp, -sw * 0.5, -sh * 0.5, sw, sh);
        ctx.restore();
      } else {
        ctx.drawImage(spdSp, spdCx - sw * 0.5, meterCy - sh * 0.5, sw, sh);
      }
      if (deck.hasNeedle) {
        const sNorm = clamp((speedNum - 1.2) / 10.8, 0, 1);
        const nAng = Math.PI * 0.85 + Math.PI * 1.3 * sNorm;
        const nr = Math.min(13, Math.min(sw, sh) * 0.36);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2.0;
        ctx.beginPath();
        ctx.moveTo(spdCx, meterCy);
        ctx.lineTo(spdCx + Math.cos(nAng) * nr, meterCy + Math.sin(nAng) * nr);
        ctx.stroke();
      } else if (speedStyle === 'pocket-watch') {
        const sNorm = clamp((speedNum - 1.2) / 10.8, 0, 1);
        const nAng = -Math.PI * 0.5 + Math.PI * 1.6 * sNorm;
        const nr = Math.min(11, Math.min(sw, sh) * 0.32);
        ctx.strokeStyle = '#3b1d06';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(spdCx, meterCy + 2);
        ctx.lineTo(spdCx + Math.cos(nAng) * nr, meterCy + 2 + Math.sin(nAng) * nr);
        ctx.stroke();
      }
    } else {
      ctx.fillStyle = '#14171d';
      ctx.fillRect(spdCx - 22, meterCy - 14, 44, 28);
      ctx.strokeStyle = theme.borderNormal;
      ctx.lineWidth = 1.3;
      ctx.strokeRect(spdCx - 22, meterCy - 14, 44, 28);
    }
    if (speedStyle === 'vinyl-clean') {
      ctx.fillStyle = isSv ? svColor : '#2d1c07';
      ctx.font = `900 ${slotSideW < 62 ? 7 : 8.5}px ui-monospace, Menlo, monospace`;
      ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : `${speedNum.toFixed(1)}`, spdCx, meterCy + 0.5);
    } else if (speedStyle === 'spd-pill') {
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 ${slotSideW < 62 ? 8 : 9.5}px ui-monospace, Menlo, monospace`;
      ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : `SPD ${speedNum.toFixed(1)}`, spdCx, meterCy + 0.5);
    } else if (speedStyle === 'speed-header') {
      ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
      ctx.font = `700 ${slotSideW < 62 ? 6 : 7}px ui-monospace, Menlo, monospace`;
      ctx.fillText('SPEED', spdCx, meterCy - 7);
      ctx.fillStyle = isSv ? svColor : ts.speedColor;
      ctx.font = `900 ${slotSideW < 62 ? 10 : 12.5}px ui-monospace, Menlo, monospace`;
      ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : speedNum.toFixed(1), spdCx, meterCy + 6);
    } else if (speedStyle === 'led-box-x') {
      ctx.fillStyle = isSv ? svColor : '#f87171';
      ctx.font = `900 ${slotSideW < 62 ? 10 : 12.5}px ui-monospace, Menlo, monospace`;
      ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : `${speedNum.toFixed(1)}x`, spdCx, meterCy + 0.5);
    } else {
      ctx.fillStyle = isSv ? svColor : ts.speedColor;
      ctx.font = `900 ${slotSideW < 62 ? 8 : 9}px ui-monospace, Menlo, monospace`;
      ctx.fillText(isSv ? `×${curScrollMult.toFixed(2)}` : speedNum.toFixed(1), spdCx, meterCy + 11);
    }
    ctx.restore();

    const scrSp = getSkinSprite(`deck-${deck.id}-displayScore`, this._onSpriteReady);
    const scrW = Math.max(120, Math.min(256, targetW - slotSideW * 2 - 42));
    const scrH = Math.min(fasciaH - 16, 46);
    const scrLeft = centerXDeck - scrW * 0.5;
    ctx.save();
    if (!this._drawHorizontal3Slice(ctx, scrSp, scrLeft, meterCy - scrH * 0.5, scrW, scrH, 0.20)) {
      ctx.fillStyle = 'rgba(10, 14, 14, 0.92)';
      ctx.fillRect(scrLeft, meterCy - scrH * 0.5, scrW, scrH);
      ctx.strokeStyle = isFever ? theme.judgeFever : theme.borderNormal;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(scrLeft, meterCy - scrH * 0.5, scrW, scrH);
    }
    const scrFont = scrW < 155 ? 14 : 18;
    const grdFont = scrW < 155 ? 16 : 21;
    if (scoreMode === 'rate-grade') {
      const rateStr = `${Number(rate ?? 100).toFixed(2)}%`;
      ctx.fillStyle = ts.scoreColor;
      ctx.font = `800 ${scrFont}px ui-monospace, Menlo, monospace`;
      ctx.fillText(rateStr, centerXDeck - scrW * 0.14, meterCy + 0.5, scrW * 0.56);
      ctx.fillStyle = grade === 'S' ? ts.gradeS : grade === 'A' ? '#bef264' : '#e2e8f0';
      ctx.font = `900 ${grdFont}px Georgia, ui-serif, serif`;
      ctx.fillText(grade === 'S' && rate >= 99 ? 'S+' : grade, centerXDeck + scrW * 0.30, meterCy + 0.5);
    } else if (scoreMode === 'score-only-7' || scoreMode === 'score-only-6') {
      const digits = scoreMode === 'score-only-6' ? 6 : 7;
      const padded = String(score).padStart(digits, '0').slice(-digits);
      ctx.font = `900 ${scrFont + 2}px ui-monospace, Menlo, monospace`;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.34)';
      ctx.fillText(padded, centerXDeck, meterCy + 0.5, scrW * 0.84);
      const activeIdx = padded.search(/[1-9]/);
      if (activeIdx >= 0) {
        ctx.fillStyle = ts.scoreColor;
        ctx.fillText(padded.slice(activeIdx).padStart(digits, ' '), centerXDeck, meterCy + 0.5, scrW * 0.84);
      }
    } else {
      ctx.fillStyle = ts.scoreColor;
      ctx.font = `900 ${scrFont}px ui-monospace, Menlo, monospace`;
      ctx.fillText(String(score).padStart(7, '0'), centerXDeck - scrW * 0.11, meterCy + 0.5, scrW * 0.62);
      ctx.fillStyle = grade === 'S' ? ts.gradeS : grade === 'A' ? '#bef264' : '#e2e8f0';
      ctx.font = `900 ${grdFont}px ui-monospace, Menlo, monospace`;
      ctx.fillText(grade, centerXDeck + scrW * 0.34, meterCy + 0.5);
    }
    ctx.restore();

    const badgeSp = getSkinSprite(`deck-${deck.id}-badgeMode`, this._onSpriteReady);
    ctx.save();
    if (badgeSp && hasDrawImg) {
      const maxBw = slotSideW - 4;
      const maxBh = Math.min(fasciaH - 12, 52);
      const sc = Math.min(maxBw / Math.max(1, badgeSp.naturalWidth), maxBh / Math.max(1, badgeSp.naturalHeight));
      const bw = badgeSp.naturalWidth * sc;
      const bh = badgeSp.naturalHeight * sc;
      ctx.drawImage(badgeSp, modeCx - bw * 0.5, meterCy - bh * 0.5, bw, bh);
    } else {
      ctx.fillStyle = isFever ? '#b45309' : '#1b2116';
      ctx.fillRect(modeCx - 22, meterCy - 13, 44, 26);
    }
    ctx.fillStyle = isFever ? '#fef08a' : ts.badgeColor;
    ctx.font = `900 ${slotSideW < 62 ? 8 : 9.5}px ui-monospace, Menlo, monospace`;
    const badgeLabel = dl.badgeStyle === 'fever-plate'
      ? (isFever ? `×${this.feverMult}` : 'FEVER')
      : (isFever ? `×${this.feverMult}` : `Lv.${this.chart?.level || 1}`);
    ctx.fillText(badgeLabel, modeCx, meterCy + 0.5);
    ctx.restore();
  }
}
