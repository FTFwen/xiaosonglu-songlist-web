/**
 * workshop/js/widgets/pomodoro.js
 * Suite 3: 零漂移番茄专注计时器 — 双色呼吸光环 + 可定制时长预设
 * - 持久化绝对截止时间戳 { phase, status, endAtEpochMs, remainingMsWhenPaused, focusMinutes, breakMinutes }，后台节流 0 秒漂移
 * - 接通 viewPrefs.focusMinutes / viewPrefs.breakMinutes 与 15/3、25/5、45/10 快捷预设胶囊
 * - 新增「跳过阶段」按钮，可从专注直达休息或从休息直达专注
 * - 始终在 .widget-pomodoro.w-pomodoro 根元素同步 data-phase="focus|short-break|long-break" 与 data-status="idle|running|paused"
 * - 导出 isPomodoroRunning() 并同步 window.__xslPomodoroRunning 与 xsl-pomodoro-state 事件供智搜判断
 * - 绑定当前今日主焦 (MIT)、可选联动 ambient-mixer、到点 Web Audio 泛音轻铃、document.title 同步
 */

import { store as defaultStore, safeGetStorage, safeSetStorage } from '#core/store';
import { getShanghaiDateKey } from '#core/lunar-solar';
import { showToast, announceStatus } from '#core/dialog-utils';

const STORAGE_KEY = 'xsl_pomodoro_state_v2';
const SVG_NS = 'http://www.w3.org/2000/svg';

const DEFAULT_FOCUS_MINUTES = 25;
const DEFAULT_BREAK_MINUTES = 5;

const PHASES = Object.freeze({
  focus: { id: 'focus', label: '专注' },
  'short-break': { id: 'short-break', label: '短休' },
  'long-break': { id: 'long-break', label: '长休' },
});

const PHASE_CYCLE = Object.freeze(['focus', 'short-break', 'long-break']);

export const POMODORO_PRESETS = Object.freeze([
  Object.freeze({ id: '15-3', label: '15/3', focusMinutes: 15, breakMinutes: 3, longBreakMinutes: 9 }),
  Object.freeze({ id: '25-5', label: '25/5', focusMinutes: 25, breakMinutes: 5, longBreakMinutes: 15 }),
  Object.freeze({ id: '45-10', label: '45/10', focusMinutes: 45, breakMinutes: 10, longBreakMinutes: 20 }),
]);

const DEFAULT_BASE_TITLE =
  typeof document !== 'undefined' && document.title ? document.title : '小松绿 · 个人日常主页';

let capturedBaseTitle = DEFAULT_BASE_TITLE;

function normalizePhase(raw) {
  if (raw === 'short-break' || raw === 'long-break') return raw;
  // Normalize legacy 'work' -> 'focus'
  return 'focus';
}

function clampMinutes(val, min, max, fallback) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function getLongBreakMinutes(focusMinutes, breakMinutes) {
  const match = POMODORO_PRESETS.find(
    (p) => p.focusMinutes === focusMinutes && p.breakMinutes === breakMinutes
  );
  if (match) return match.longBreakMinutes;
  return Math.max(5, Math.min(30, Math.round(breakMinutes * 3)));
}

function getPhaseDurationMs(phase, focusMinutes = DEFAULT_FOCUS_MINUTES, breakMinutes = DEFAULT_BREAK_MINUTES) {
  const normalized = normalizePhase(phase);
  if (normalized === 'short-break') return breakMinutes * 60_000;
  if (normalized === 'long-break') return getLongBreakMinutes(focusMinutes, breakMinutes) * 60_000;
  return focusMinutes * 60_000;
}

function defaultPomoState() {
  const todayDate = getShanghaiDateKey(new Date());
  return {
    phase: 'focus',
    status: 'idle', // 'idle' | 'running' | 'paused'
    endAtEpochMs: null,
    remainingMsWhenPaused: DEFAULT_FOCUS_MINUTES * 60_000,
    focusMinutes: DEFAULT_FOCUS_MINUTES,
    breakMinutes: DEFAULT_BREAK_MINUTES,
    hasSavedDurations: false,
    todayDate,
    todayCount: 0,
    totalCount: 0,
    completedCount: 0,
    linkAmbient: false,
    muteChime: false,
    lastChimeEpochMs: null,
    pendingCompletion: null,
  };
}

function loadPomoState() {
  const fallback = defaultPomoState();
  try {
    const raw = safeGetStorage(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return fallback;
    const phase = normalizePhase(parsed.phase);
    const status =
      parsed.status === 'running' || parsed.status === 'paused' || parsed.status === 'idle'
        ? parsed.status
        : 'idle';
    const hasSavedDurations =
      typeof parsed.focusMinutes === 'number' && typeof parsed.breakMinutes === 'number';
    const focusMinutes = clampMinutes(parsed.focusMinutes, 1, 120, DEFAULT_FOCUS_MINUTES);
    const breakMinutes = clampMinutes(parsed.breakMinutes, 1, 60, DEFAULT_BREAK_MINUTES);
    const endAtEpochMs =
      typeof parsed.endAtEpochMs === 'number' && Number.isFinite(parsed.endAtEpochMs)
        ? parsed.endAtEpochMs
        : null;
    const remainingMsWhenPaused =
      typeof parsed.remainingMsWhenPaused === 'number' && Number.isFinite(parsed.remainingMsWhenPaused)
        ? Math.max(0, parsed.remainingMsWhenPaused)
        : getPhaseDurationMs(phase, focusMinutes, breakMinutes);

    const todayKey = getShanghaiDateKey(new Date());
    const storedTotal = Number.isFinite(parsed.totalCount)
      ? Math.max(0, Math.floor(parsed.totalCount))
      : Number.isFinite(parsed.completedCount)
        ? Math.max(0, Math.floor(parsed.completedCount))
        : 0;
    const storedTodayDate =
      typeof parsed.todayDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.todayDate)
        ? parsed.todayDate
        : '';
    const todayCount =
      storedTodayDate === todayKey && Number.isFinite(parsed.todayCount)
        ? Math.max(0, Math.floor(parsed.todayCount))
        : 0;

    const pendingRaw = parsed.pendingCompletion;
    const pendingCompletion =
      pendingRaw &&
      typeof pendingRaw === 'object' &&
      typeof pendingRaw.epoch === 'number' &&
      Number.isFinite(pendingRaw.epoch)
        ? { phase: normalizePhase(pendingRaw.phase), epoch: pendingRaw.epoch }
        : null;

    return {
      phase,
      status: status === 'running' && endAtEpochMs === null ? 'idle' : status,
      endAtEpochMs,
      remainingMsWhenPaused,
      focusMinutes,
      breakMinutes,
      hasSavedDurations,
      todayDate: todayKey,
      todayCount,
      totalCount: storedTotal,
      completedCount: todayCount,
      linkAmbient: Boolean(parsed.linkAmbient),
      muteChime: Boolean(parsed.muteChime),
      lastChimeEpochMs: typeof parsed.lastChimeEpochMs === 'number' ? parsed.lastChimeEpochMs : null,
      pendingCompletion,
    };
  } catch {
    return fallback;
  }
}

function savePomoState(s) {
  try {
    safeSetStorage(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Ignore
  }
}

function getRemainingMs(s, now = Date.now()) {
  if (s.status === 'running' && typeof s.endAtEpochMs === 'number') {
    return Math.max(0, s.endAtEpochMs - now);
  }
  return Math.max(
    0,
    s.remainingMsWhenPaused ?? getPhaseDurationMs(s.phase, s.focusMinutes, s.breakMinutes)
  );
}

function formatClock(ms) {
  const totalSec = Math.ceil(Math.max(0, ms) / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Play a gentle Web Audio harmonic bell chime on completion, then suspend/close context (0% idle CPU)
 */
function playHarmonicChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime + 0.02;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.22, now);
    master.connect(ctx.destination);

    // Gentle botanical triad + octave harmonic chime (C5, E5, G5, C6)
    const notes = [
      { freq: 523.25, offset: 0, gain: 0.35, decay: 1.2 },
      { freq: 659.25, offset: 0.14, gain: 0.28, decay: 1.1 },
      { freq: 783.99, offset: 0.28, gain: 0.24, decay: 1.1 },
      { freq: 1046.5, offset: 0.42, gain: 0.16, decay: 1.3 },
    ];

    for (const n of notes) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, now + n.offset);

      g.gain.setValueAtTime(0.0001, now + n.offset);
      g.gain.linearRampToValueAtTime(n.gain, now + n.offset + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, now + n.offset + n.decay);

      osc.connect(g);
      g.connect(master);
      osc.start(now + n.offset);
      osc.stop(now + n.offset + n.decay + 0.05);
    }

    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 2000);
  } catch {
    // Ignore autoplay restriction or missing Web Audio
  }
}

class PomodoroController {
  constructor() {
    this.state = loadPomoState();
    this.listeners = new Set();
    this.tickTimer = null;

    if (typeof document !== 'undefined') {
      if (document.title && !/^\d{2}:\d{2}\s·/.test(document.title)) {
        capturedBaseTitle = document.title;
      }
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          this._ensureTodayBucket();
          const completed = this._reconcileDeadline(true);
          const flushed = this._flushPendingCompletion();
          if (completed || flushed || this.state.status === 'running') {
            this._emit();
          }
        }
      });
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY) {
          this.state = loadPomoState();
          this._syncLoop();
          this._emit();
        }
      });
    }

    this._reconcileDeadline(false);
    this._syncLoop();
    this._syncGlobals();
  }

  _ensureTodayBucket() {
    const todayKey = getShanghaiDateKey(new Date());
    if (this.state.todayDate !== todayKey) {
      this.state = {
        ...this.state,
        todayDate: todayKey,
        todayCount: 0,
        completedCount: 0,
      };
      savePomoState(this.state);
      return true;
    }
    return false;
  }

  _fireCompletionNotice(finishedPhase, finishedEpoch) {
    if (this.state.lastChimeEpochMs === finishedEpoch) return false;
    this.state = {
      ...this.state,
      lastChimeEpochMs: finishedEpoch,
      pendingCompletion: null,
    };
    savePomoState(this.state);

    if (!this.state.muteChime) {
      playHarmonicChime();
    }
    const msg =
      finishedPhase === 'focus'
        ? '本轮番茄专注完成！起来喝口水放松一下吧 🌿'
        : '休息结束，准备进入下一轮专注 ✨';
    showToast(msg);
    announceStatus(msg);
    return true;
  }

  _flushPendingCompletion() {
    const pending = this.state.pendingCompletion;
    if (!pending || typeof pending.epoch !== 'number') return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    return this._fireCompletionNotice(normalizePhase(pending.phase), pending.epoch);
  }

  isRunning() {
    return this.state.status === 'running' && getRemainingMs(this.state) > 0;
  }

  getState() {
    this._ensureTodayBucket();
    const remainingMs = getRemainingMs(this.state);
    const durationMs = getPhaseDurationMs(
      this.state.phase,
      this.state.focusMinutes,
      this.state.breakMinutes
    );
    return {
      ...this.state,
      remainingMs,
      durationMs,
      running: this.isRunning(),
      progress: durationMs > 0 ? Math.max(0, Math.min(1, 1 - remainingMs / durationMs)) : 0,
    };
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    this.listeners.add(fn);
    try {
      fn(this.getState());
    } catch {
      // Ignore
    }
    return () => this.listeners.delete(fn);
  }

  _syncGlobals() {
    const running = this.isRunning();
    const remainingMs = getRemainingMs(this.state);
    if (typeof window !== 'undefined') {
      window.__xslPomodoroRunning = running;
      window.dispatchEvent(
        new CustomEvent('xsl-pomodoro-state', {
          detail: { running, phase: this.state.phase, remainingMs },
        })
      );
    }
    if (typeof document !== 'undefined') {
      if (running) {
        const label = (PHASES[this.state.phase] || PHASES.focus).label;
        document.title = `${formatClock(remainingMs)} · ${label} - ${capturedBaseTitle}`;
      } else if (/^\d{2}:\d{2}\s·/.test(document.title)) {
        document.title = capturedBaseTitle;
      }
    }
  }

  _emit() {
    this._syncGlobals();
    const snap = this.getState();
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch {
        // Ignore
      }
    }
  }

  _syncLoop() {
    if (this.state.status === 'running') {
      if (this.tickTimer === null) {
        this.tickTimer = window.setInterval(() => this._tick(), 500);
      }
    } else if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  _syncAmbientLink(shouldPlay) {
    if (!this.state.linkAmbient) return;
    import('#widgets/ambient-mixer')
      .then((mod) => {
        if (!mod || !mod.ambientMixer) return;
        if (shouldPlay) mod.ambientMixer.startFromPomodoro();
        else mod.ambientMixer.stopFromPomodoro();
      })
      .catch(() => {});
  }

  _reconcileDeadline(allowChime = true) {
    if (this.state.status !== 'running' || typeof this.state.endAtEpochMs !== 'number') {
      return false;
    }
    const now = Date.now();
    if (now < this.state.endAtEpochMs) return false;

    this._ensureTodayBucket();
    const finishedEpoch = this.state.endAtEpochMs;
    const finishedPhase = normalizePhase(this.state.phase);
    const isVisible = typeof document !== 'undefined' && !document.hidden && document.visibilityState === 'visible';
    const canNotifyNow = allowChime && this.state.lastChimeEpochMs !== finishedEpoch && isVisible;
    const shouldDeferNotice = allowChime && this.state.lastChimeEpochMs !== finishedEpoch && !isVisible;

    let nextTodayCount = this.state.todayCount;
    let nextTotalCount = this.state.totalCount;
    let nextPhase = 'focus';
    if (finishedPhase === 'focus') {
      nextTodayCount += 1;
      nextTotalCount += 1;
      nextPhase = nextTodayCount % 4 === 0 ? 'long-break' : 'short-break';
    } else {
      nextPhase = 'focus';
    }

    this.state = {
      ...this.state,
      phase: nextPhase,
      status: 'idle',
      endAtEpochMs: null,
      remainingMsWhenPaused: getPhaseDurationMs(
        nextPhase,
        this.state.focusMinutes,
        this.state.breakMinutes
      ),
      todayDate: getShanghaiDateKey(new Date()),
      todayCount: nextTodayCount,
      totalCount: nextTotalCount,
      completedCount: nextTodayCount,
      lastChimeEpochMs: canNotifyNow ? finishedEpoch : (allowChime ? this.state.lastChimeEpochMs : finishedEpoch),
      pendingCompletion: shouldDeferNotice ? { phase: finishedPhase, epoch: finishedEpoch } : null,
    };
    savePomoState(this.state);
    this._syncLoop();
    this._syncAmbientLink(false);

    if (canNotifyNow) {
      if (!this.state.muteChime) {
        playHarmonicChime();
      }
      const msg =
        finishedPhase === 'focus'
          ? '本轮番茄专注完成！起来喝口水放松一下吧 🌿'
          : '休息结束，准备进入下一轮专注 ✨';
      showToast(msg);
      announceStatus(msg);
    }
    return true;
  }

  _tick() {
    const completed = this._reconcileDeadline(true);
    this._flushPendingCompletion();
    this._emit();
    return completed;
  }

  start() {
    if (this.state.status === 'running') return;
    const remaining =
      this.state.remainingMsWhenPaused > 0
        ? this.state.remainingMsWhenPaused
        : getPhaseDurationMs(this.state.phase, this.state.focusMinutes, this.state.breakMinutes);
    this.state = {
      ...this.state,
      status: 'running',
      endAtEpochMs: Date.now() + remaining,
      remainingMsWhenPaused: remaining,
      pendingCompletion: null,
    };
    savePomoState(this.state);
    this._syncLoop();
    if (this.state.phase === 'focus') {
      this._syncAmbientLink(true);
    }
    this._emit();
    announceStatus(`番茄计时开始：${(PHASES[this.state.phase] || PHASES.focus).label}`);
  }

  pause() {
    if (this.state.status !== 'running') return;
    const remaining = getRemainingMs(this.state);
    this.state = {
      ...this.state,
      status: 'paused',
      endAtEpochMs: null,
      remainingMsWhenPaused: remaining,
    };
    savePomoState(this.state);
    this._syncLoop();
    this._syncAmbientLink(false);
    this._emit();
    announceStatus('番茄计时已暂停');
  }

  toggle() {
    if (this.isRunning()) this.pause();
    else this.start();
  }

  reset() {
    const duration = getPhaseDurationMs(
      this.state.phase,
      this.state.focusMinutes,
      this.state.breakMinutes
    );
    this.state = {
      ...this.state,
      status: 'idle',
      endAtEpochMs: null,
      remainingMsWhenPaused: duration,
      pendingCompletion: null,
    };
    savePomoState(this.state);
    this._syncLoop();
    this._syncAmbientLink(false);
    this._emit();
    announceStatus('番茄计时已重置');
  }

  setPhase(phase) {
    const nextPhase = normalizePhase(phase);
    const duration = getPhaseDurationMs(
      nextPhase,
      this.state.focusMinutes,
      this.state.breakMinutes
    );
    this.state = {
      ...this.state,
      phase: nextPhase,
      status: 'idle',
      endAtEpochMs: null,
      remainingMsWhenPaused: duration,
      pendingCompletion: null,
    };
    savePomoState(this.state);
    this._syncLoop();
    this._syncAmbientLink(false);
    this._emit();
  }

  skipPhase() {
    const curPhase = normalizePhase(this.state.phase);
    const curIdx = PHASE_CYCLE.indexOf(curPhase);
    const nextPhase = PHASE_CYCLE[(curIdx + 1) % PHASE_CYCLE.length];
    const duration = getPhaseDurationMs(
      nextPhase,
      this.state.focusMinutes,
      this.state.breakMinutes
    );
    this.state = {
      ...this.state,
      phase: nextPhase,
      status: 'idle',
      endAtEpochMs: null,
      remainingMsWhenPaused: duration,
      pendingCompletion: null,
    };
    savePomoState(this.state);
    this._syncLoop();
    this._syncAmbientLink(false);
    this._emit();
    const label = (PHASES[nextPhase] || PHASES.focus).label;
    showToast(`已跳过当前阶段 → ${label}`);
    announceStatus(`已跳过当前阶段，切换至${label}`);
  }

  setDurations({ focusMinutes, breakMinutes } = {}, { onlyWhenIdle = false, silent = false } = {}) {
    if (onlyWhenIdle && this.state.status !== 'idle') {
      return false;
    }
    const nextFocus = clampMinutes(focusMinutes, 1, 120, this.state.focusMinutes);
    const nextBreak = clampMinutes(breakMinutes, 1, 60, this.state.breakMinutes);
    const changed =
      nextFocus !== this.state.focusMinutes ||
      nextBreak !== this.state.breakMinutes ||
      !this.state.hasSavedDurations;
    if (!changed) return true;

    const nextRemaining =
      this.state.status === 'idle'
        ? getPhaseDurationMs(this.state.phase, nextFocus, nextBreak)
        : this.state.remainingMsWhenPaused;

    this.state = {
      ...this.state,
      focusMinutes: nextFocus,
      breakMinutes: nextBreak,
      hasSavedDurations: true,
      remainingMsWhenPaused: nextRemaining,
    };
    savePomoState(this.state);
    this._emit();

    if (!silent) {
      showToast(`番茄时长已设为 ${nextFocus}/${nextBreak} 分钟`);
      announceStatus(`番茄时长已切换为专注 ${nextFocus} 分钟，短休 ${nextBreak} 分钟`);
    }
    return true;
  }

  setLinkAmbient(enabled) {
    this.state = {
      ...this.state,
      linkAmbient: Boolean(enabled),
    };
    savePomoState(this.state);
    if (this.state.linkAmbient && this.isRunning() && this.state.phase === 'focus') {
      this._syncAmbientLink(true);
    }
    this._emit();
  }

  setMuteChime(muted) {
    this.state = {
      ...this.state,
      muteChime: Boolean(muted),
    };
    savePomoState(this.state);
    this._emit();
    announceStatus(this.state.muteChime ? '番茄结束提示音已静音' : '番茄结束提示音已开启');
  }
}

export const pomodoroController = new PomodoroController();

export function isPomodoroRunning() {
  return pomodoroController.isRunning();
}

export function togglePomodoro() {
  pomodoroController.toggle();
  return pomodoroController.getState();
}

export function getPomodoroState() {
  return pomodoroController.getState();
}

export function mount(containerEl, ctx = {}) {
  const store = ctx.store || defaultStore;
  const widgetUid = ctx.widgetId || 'pomo-w';
  let destroyed = false;
  let lastAppState = store.getState();
  let lastViewPrefs = { ...(ctx.viewPrefs || {}) };

  // Wire viewPrefs.focusMinutes & viewPrefs.breakMinutes on mount
  const initState = pomodoroController.getState();
  const hasCustomViewPrefs =
    typeof lastViewPrefs.focusMinutes === 'number' || typeof lastViewPrefs.breakMinutes === 'number';
  if (hasCustomViewPrefs) {
    const vpFocus = clampMinutes(lastViewPrefs.focusMinutes, 1, 120, DEFAULT_FOCUS_MINUTES);
    const vpBreak = clampMinutes(lastViewPrefs.breakMinutes, 1, 60, DEFAULT_BREAK_MINUTES);
    const isNonDefaultVp = vpFocus !== DEFAULT_FOCUS_MINUTES || vpBreak !== DEFAULT_BREAK_MINUTES;
    if (!initState.hasSavedDurations || (isNonDefaultVp && initState.status === 'idle')) {
      pomodoroController.setDurations(
        { focusMinutes: vpFocus, breakMinutes: vpBreak },
        { onlyWhenIdle: false, silent: true }
      );
    }
  }
  if (typeof lastViewPrefs.linkAmbient === 'boolean' && !initState.hasSavedDurations && lastViewPrefs.linkAmbient) {
    pomodoroController.setLinkAmbient(true);
  }

  const root = document.createElement('section');
  root.className = 'widget-pomodoro w-pomodoro';
  root.setAttribute('aria-label', '番茄专注计时器');
  root.dataset.phase = initState.phase;
  root.dataset.status = initState.status;

  // Top bar: phase pills + duration preset chips
  const topBar = document.createElement('div');
  topBar.className = 'pomo-top-bar hide-when-compact';

  const phaseBar = document.createElement('div');
  phaseBar.className = 'pomo-phase-bar';
  phaseBar.setAttribute('role', 'group');
  phaseBar.setAttribute('aria-label', '计时阶段');

  const phaseBtns = new Map();
  for (const key of ['focus', 'short-break', 'long-break']) {
    const cfg = PHASES[key];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pomo-phase-btn btn-nowrap';
    btn.textContent = cfg.label;
    btn.dataset.phase = key;
    btn.addEventListener('click', () => pomodoroController.setPhase(key));
    phaseBtns.set(key, btn);
    phaseBar.append(btn);
  }

  // Compact duration preset chips (15/3, 25/5, 45/10)
  const presetRow = document.createElement('div');
  presetRow.className = 'pomo-preset-row hide-when-narrow';
  presetRow.setAttribute('role', 'group');
  presetRow.setAttribute('aria-label', '专注时长预设');

  const presetBtns = new Map();
  for (const preset of POMODORO_PRESETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pomo-preset-btn btn-nowrap tabular-nums';
    btn.textContent = preset.label;
    btn.dataset.presetId = preset.id;
    btn.title = `专注 ${preset.focusMinutes} 分钟 / 短休 ${preset.breakMinutes} 分钟`;
    btn.setAttribute('aria-label', `设为专注 ${preset.focusMinutes} 分钟、短休 ${preset.breakMinutes} 分钟`);
    btn.addEventListener('click', () => {
      const cur = pomodoroController.getState();
      if (cur.status !== 'idle') {
        showToast('计时进行中，请先重置后再切换时长方案');
        return;
      }
      const updated = pomodoroController.setDurations(
        { focusMinutes: preset.focusMinutes, breakMinutes: preset.breakMinutes },
        { onlyWhenIdle: true }
      );
      if (updated) {
        lastViewPrefs = {
          ...lastViewPrefs,
          focusMinutes: preset.focusMinutes,
          breakMinutes: preset.breakMinutes,
        };
        ctx.setViewPrefs?.({
          focusMinutes: preset.focusMinutes,
          breakMinutes: preset.breakMinutes,
        });
      }
    });
    presetBtns.set(preset.id, btn);
    presetRow.append(btn);
  }

  topBar.append(phaseBar, presetRow);

  // Main body: SVG progress ring + time + MIT chip + controls
  const mainBody = document.createElement('div');
  mainBody.className = 'pomo-main';

  const ringWrap = document.createElement('button');
  ringWrap.type = 'button';
  ringWrap.className = 'pomo-ring-wrap pomo-ring-btn';
  ringWrap.setAttribute('aria-label', '开始番茄计时');
  ringWrap.title = '点击开始 / 暂停计时';
  ringWrap.addEventListener('click', () => pomodoroController.toggle());

  const radius = 44;
  const circumference = 2 * Math.PI * radius;

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'pomo-ring-svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');

  const bgCircle = document.createElementNS(SVG_NS, 'circle');
  bgCircle.setAttribute('class', 'pomo-ring-track');
  bgCircle.setAttribute('cx', '50');
  bgCircle.setAttribute('cy', '50');
  bgCircle.setAttribute('r', String(radius));

  const fgCircle = document.createElementNS(SVG_NS, 'circle');
  fgCircle.setAttribute('class', 'pomo-ring-progress');
  fgCircle.setAttribute('cx', '50');
  fgCircle.setAttribute('cy', '50');
  fgCircle.setAttribute('r', String(radius));
  fgCircle.setAttribute('stroke-dasharray', String(circumference));
  fgCircle.setAttribute('stroke-dashoffset', String(circumference));

  svg.append(bgCircle, fgCircle);

  const timeOverlay = document.createElement('div');
  timeOverlay.className = 'pomo-time-overlay';

  const phaseLabelEl = document.createElement('span');
  phaseLabelEl.className = 'pomo-phase-tag';

  const timeEl = document.createElement('time');
  timeEl.className = 'pomo-time tabular-nums';

  timeOverlay.append(phaseLabelEl, timeEl);
  ringWrap.append(svg, timeOverlay);

  // Linear bar for compact 4x2 pill layout
  const linearTrack = document.createElement('div');
  linearTrack.className = 'pomo-linear-track';
  linearTrack.setAttribute('aria-hidden', 'true');
  const linearFill = document.createElement('div');
  linearFill.className = 'pomo-linear-fill';
  linearTrack.append(linearFill);

  // Info & controls side
  const sideCol = document.createElement('div');
  sideCol.className = 'pomo-side';

  const mitChip = document.createElement('p');
  mitChip.className = 'pomo-mit-chip';

  const controlsRow = document.createElement('div');
  controlsRow.className = 'pomo-controls';

  const toggleBtn = document.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'pomo-btn pomo-toggle-btn is-primary btn-nowrap';
  toggleBtn.addEventListener('click', () => pomodoroController.toggle());

  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'pomo-btn pomo-reset-btn btn-nowrap';
  resetBtn.textContent = '重置';
  resetBtn.setAttribute('aria-label', '重置番茄计时');
  resetBtn.addEventListener('click', () => pomodoroController.reset());

  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'pomo-btn pomo-skip-btn btn-nowrap';
  skipBtn.textContent = '跳过';
  skipBtn.title = '跳过当前阶段';
  skipBtn.setAttribute('aria-label', '跳过当前阶段');
  skipBtn.addEventListener('click', () => pomodoroController.skipPhase());

  controlsRow.append(toggleBtn, resetBtn, skipBtn);

  // Optional link to ambient-mixer
  const ambientLinkId = `${widgetUid}-link-ambient`;
  const ambientLabel = document.createElement('label');
  ambientLabel.htmlFor = ambientLinkId;
  ambientLabel.className = 'pomo-ambient-link';

  const ambientCb = document.createElement('input');
  ambientCb.type = 'checkbox';
  ambientCb.id = ambientLinkId;
  ambientCb.addEventListener('change', () => {
    pomodoroController.setLinkAmbient(ambientCb.checked);
    lastViewPrefs = { ...lastViewPrefs, linkAmbient: ambientCb.checked };
    ctx.setViewPrefs?.({ linkAmbient: ambientCb.checked });
  });

  const ambientSpan = document.createElement('span');
  ambientSpan.textContent = '联动白噪音';
  ambientLabel.append(ambientCb, ambientSpan);

  const chimeBtn = document.createElement('button');
  chimeBtn.type = 'button';
  chimeBtn.className = 'pomo-chime-btn btn-nowrap';
  chimeBtn.textContent = '🔔';
  chimeBtn.title = '切换番茄结束提示音';
  chimeBtn.setAttribute('aria-label', '番茄结束提示音开关');
  chimeBtn.addEventListener('click', () => {
    const nextMuted = !pomodoroController.getState().muteChime;
    pomodoroController.setMuteChime(nextMuted);
    lastViewPrefs = { ...lastViewPrefs, muteChime: nextMuted };
    ctx.setViewPrefs?.({ muteChime: nextMuted });
  });

  const countNote = document.createElement('span');
  countNote.className = 'pomo-completed-note btn-nowrap hide-when-narrow tabular-nums';

  const metaRow = document.createElement('div');
  metaRow.className = 'pomo-meta-row hide-when-compact';
  metaRow.append(ambientLabel, chimeBtn, countNote);

  sideCol.append(mitChip, controlsRow, metaRow);
  mainBody.append(ringWrap, sideCol);

  root.append(topBar, mainBody, linearTrack);
  containerEl.replaceChildren(root);

  function renderMit(appState) {
    const mit = appState?.userData?.todos?.mit;
    const text = mit && typeof mit.text === 'string' ? mit.text.trim() : '';
    if (text) {
      mitChip.textContent = mit.done ? `✓ 主焦已完成：${text}` : `主焦：${text}`;
      mitChip.classList.toggle('is-done', Boolean(mit.done));
      mitChip.title = text;
    } else {
      mitChip.textContent = '专注当下 · 每一刻都算数';
      mitChip.classList.remove('is-done');
      mitChip.title = '';
    }
  }

  function renderTimer(ps) {
    if (destroyed) return;
    const phase = normalizePhase(ps.phase);
    root.dataset.phase = phase;
    root.dataset.status = ps.status;

    const cfg = PHASES[phase] || PHASES.focus;
    phaseLabelEl.textContent = cfg.label;
    timeEl.textContent = formatClock(ps.remainingMs);

    const offset = circumference * (1 - ps.progress);
    fgCircle.setAttribute('stroke-dashoffset', offset.toFixed(2));
    linearFill.style.transform = `scaleX(${ps.progress.toFixed(4)})`;
    linearFill.style.setProperty('--progress', `${Math.round(ps.progress * 100)}%`);

    ringWrap.setAttribute(
      'aria-label',
      `${cfg.label} ${formatClock(ps.remainingMs)}，点击${ps.running ? '暂停' : '开始'}计时`
    );
    ringWrap.setAttribute('aria-pressed', ps.running ? 'true' : 'false');
    ringWrap.title = ps.running ? '点击暂停计时' : '点击开始计时';

    toggleBtn.textContent = ps.running ? '暂停' : ps.status === 'paused' ? '继续' : '开始';
    toggleBtn.setAttribute('aria-pressed', ps.running ? 'true' : 'false');

    const nextIdx = (PHASE_CYCLE.indexOf(phase) + 1) % PHASE_CYCLE.length;
    const nextLabel = (PHASES[PHASE_CYCLE[nextIdx]] || PHASES.focus).label;
    skipBtn.title = `跳过当前阶段，进入${nextLabel}`;
    skipBtn.setAttribute('aria-label', `跳过当前阶段，进入${nextLabel}`);

    ambientCb.checked = ps.linkAmbient;
    const chimeMuted = Boolean(ps.muteChime);
    chimeBtn.textContent = chimeMuted ? '🔕' : '🔔';
    chimeBtn.classList.toggle('is-muted', chimeMuted);
    chimeBtn.setAttribute('aria-pressed', chimeMuted ? 'true' : 'false');
    chimeBtn.title = chimeMuted ? '提示音已静音，点击开启' : '提示音已开启，点击静音';
    chimeBtn.setAttribute('aria-label', chimeMuted ? '开启番茄结束提示音' : '静音番茄结束提示音');

    if (ps.todayCount > 0) {
      countNote.textContent = `今日 🍅×${ps.todayCount}`;
      countNote.title = `今日完成 ${ps.todayCount} 轮 · 累计 ${ps.totalCount} 轮`;
    } else if (ps.totalCount > 0) {
      countNote.textContent = `累计 🍅×${ps.totalCount}`;
      countNote.title = `今日尚未完成 · 累计 ${ps.totalCount} 轮`;
    } else {
      countNote.textContent = '';
      countNote.title = '';
    }

    for (const [pid, btn] of phaseBtns) {
      const active = pid === phase;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    const locked = ps.status !== 'idle';
    presetRow.classList.toggle('is-locked', locked);
    for (const preset of POMODORO_PRESETS) {
      const btn = presetBtns.get(preset.id);
      if (!btn) continue;
      const active =
        ps.focusMinutes === preset.focusMinutes && ps.breakMinutes === preset.breakMinutes;
      btn.classList.toggle('is-active', active);
      btn.classList.toggle('is-disabled', locked);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.setAttribute('aria-disabled', locked ? 'true' : 'false');
    }
  }

  renderMit(lastAppState);
  const unsubscribe = pomodoroController.subscribe(renderTimer);

  return {
    update(state, viewPrefs) {
      if (destroyed) return;
      lastAppState = state || store.getState();
      if (viewPrefs && typeof viewPrefs === 'object') {
        const focusChanged =
          typeof viewPrefs.focusMinutes === 'number' &&
          viewPrefs.focusMinutes !== lastViewPrefs.focusMinutes;
        const breakChanged =
          typeof viewPrefs.breakMinutes === 'number' &&
          viewPrefs.breakMinutes !== lastViewPrefs.breakMinutes;
        if (focusChanged || breakChanged) {
          pomodoroController.setDurations(
            {
              focusMinutes: viewPrefs.focusMinutes ?? pomodoroController.getState().focusMinutes,
              breakMinutes: viewPrefs.breakMinutes ?? pomodoroController.getState().breakMinutes,
            },
            { onlyWhenIdle: false, silent: true }
          );
        }
        lastViewPrefs = { ...lastViewPrefs, ...viewPrefs };
      }
      renderMit(lastAppState);
      renderTimer(pomodoroController.getState());
    },
    destroy() {
      destroyed = true;
      unsubscribe();
      if (!pomodoroController.isRunning() && /^\d{2}:\d{2}\s·/.test(document.title)) {
        document.title = capturedBaseTitle;
      }
      containerEl.replaceChildren();
    },
  };
}
