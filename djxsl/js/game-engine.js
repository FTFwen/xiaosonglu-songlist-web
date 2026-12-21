import { beatMsOf, keyLabelsForMode, laneCountForMode, resolveAudioUrl } from './chart-schema.js?v=2';

const LEAD_IN_MS = 2200;
const BASE_PIXELS_PER_MS = 0.24;

// DJMax Respect V 近似分级判定窗口（单位：ms）
const JUDGE_TIERS = [
  { maxAbs: 32, label: 'MAX 100%', key: 'j100', value: 1.0, color: '#ffe58f', breaksCombo: false },
  { maxAbs: 52, label: 'MAX 90%', key: 'j90', value: 0.9, color: '#c4f17b', breaksCombo: false },
  { maxAbs: 72, label: 'MAX 80%', key: 'j80', value: 0.8, color: '#8ad8c0', breaksCombo: false },
  { maxAbs: 95, label: 'MAX 70%', key: 'j70', value: 0.7, color: '#78b9f2', breaksCombo: false },
  { maxAbs: 120, label: 'MAX 50%', key: 'j50', value: 0.5, color: '#b4a7f5', breaksCombo: false },
  { maxAbs: 145, label: 'MAX 1%', key: 'j1', value: 0.01, color: '#e6a06c', breaksCombo: false },
];

const KEY_CODES_4B = ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
const KEY_CODES_6B = ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'];

export class DJMaxGameEngine {
  constructor({ canvas, audioElement, onHud, onFinish, onStatus }) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.fallbackAudio = audioElement;
    this.onHud = onHud || (() => {});
    this.onFinish = onFinish || (() => {});
    this.onStatus = onStatus || (() => {});

    this.chart = null;
    this.audioCtx = null;
    this.audioBuffer = null;
    this.loadedAudioUrl = '';
    this.bufferSource = null;

    this.running = false;
    this.paused = false;
    this.finished = false;
    this.useFallbackAudio = false;
    this.rafId = 0;

    this.startCtxTime = 0;
    this.startSongMs = -LEAD_IN_MS;
    this.pausedSongMs = -LEAD_IN_MS;
    this.currentSongMs = -LEAD_IN_MS;
    this.audioStarted = false;

    this.speed = 2.8;
    this.userOffsetMs = 0;
    this.autoFever = true;
    this.hitSound = true;

    this.lanePressed = new Set();
    this.activeHolds = new Map(); // lane -> noteState
    this.laneFlash = new Map(); // lane -> alpha
    this.particles = [];
    this.judgePop = null;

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
    this.judgePop = null;
    this.activeHolds.clear();
    this.laneFlash.clear();
  }

  ensureAudioContext() {
    if (!this.audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.audioCtx = new AC();
    }
    if (this.audioCtx && this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
  }

  async loadAudio(rawUrl) {
    const resolved = resolveAudioUrl(rawUrl);
    if (!resolved) return null;
    if (this.loadedAudioUrl === resolved && this.audioBuffer) return this.audioBuffer;
    this.loadedAudioUrl = resolved;
    this.audioBuffer = null;
    try {
      this.ensureAudioContext();
      const resp = await fetch(resolved);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const arr = await resp.arrayBuffer();
      if (this.audioCtx) {
        this.audioBuffer = await this.audioCtx.decodeAudioData(arr.slice(0));
      }
      this.useFallbackAudio = false;
      return this.audioBuffer;
    } catch (err) {
      this.useFallbackAudio = true;
      if (this.fallbackAudio) {
        this.fallbackAudio.src = resolved;
        this.fallbackAudio.load();
      }
      this.onStatus(`音频改为流式播放回退：${err.message || err}`);
      return null;
    }
  }

  setChart(chart, preloadedBuffer = null) {
    this.stop();
    this.chart = chart;
    if (preloadedBuffer && resolveAudioUrl(chart?.audioUrl) === this.loadedAudioUrl) {
      this.audioBuffer = preloadedBuffer;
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
      .filter((n) => (n.type === 'hold' ? (n.endMs ?? n.timeMs) : n.timeMs) >= fromMs - 100)
      .map((n) => {
        units += n.type === 'hold' ? 2 : 1; // 长按音符头尾双判定
        return {
          ...n,
          headJudged: false,
          tailJudged: n.type !== 'hold',
          missed: false,
          holding: false,
          releaseEarly: false,
        };
      });
    this.totalUnits = Math.max(1, units);
  }

  async start(fromMs = 0) {
    if (!this.chart) return;
    this.stopAudioPlayback();
    this.ensureAudioContext();
    this.prepareNoteStates(fromMs);

    if (!this.audioBuffer && this.chart.audioUrl) {
      this.onStatus('正在解码音频以对齐节拍…');
      await this.loadAudio(this.chart.audioUrl);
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
  }

  beginAudioAt(songMs) {
    if (this.audioStarted) return;
    this.audioStarted = true;
    const offsetSec = Math.max(0, songMs / 1000);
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
    } else if (this.fallbackAudio && this.fallbackAudio.src) {
      this.fallbackAudio.currentTime = offsetSec;
      this.fallbackAudio.play().catch(() => {});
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
      this.fallbackAudio.pause();
    }
    this.audioStarted = false;
  }

  togglePause() {
    if (!this.running || this.finished) return;
    if (!this.paused) {
      this.paused = true;
      this.pausedSongMs = this.currentSongMs;
      this.stopAudioPlayback();
      cancelAnimationFrame(this.rafId);
      this.renderFrame();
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
      this.onStatus('继续演奏');
    }
  }

  stop() {
    this.running = false;
    this.paused = false;
    cancelAnimationFrame(this.rafId);
    this.stopAudioPlayback();
    this.lanePressed.clear();
    this.activeHolds.clear();
  }

  getClockMs() {
    if (!this.running || this.paused) return this.currentSongMs;
    if (!this.audioStarted) {
      const nowSec = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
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
    if (this.fallbackAudio && !this.fallbackAudio.paused) {
      return this.fallbackAudio.currentTime * 1000;
    }
    return this.currentSongMs;
  }

  playHitSound(isSide = false) {
    if (!this.hitSound || !this.audioCtx) return;
    try {
      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = isSide ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(isSide ? 520 : 880, now);
      osc.frequency.exponentialRampToValueAtTime(isSide ? 180 : 320, now + 0.045);
      gain.gain.setValueAtTime(isSide ? 0.14 : 0.08, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.06);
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

    if (isSideMiss) {
      // DJMax Respect V 规则：侧轨漏按只扣准确率（Rate/Score），不断 Combo！
      this.counts.sideMiss++;
      this.judgePop = { text: 'SIDE MISS', color: '#f4a261', diffText: '', born: performance.now() };
      return;
    }

    this.counts[tier.key]++;
    if (tier.breaksCombo) {
      this.combo = 0;
      this.feverMult = 1;
      this.feverGauge = 0;
      this.feverActiveMsLeft = 0;
    } else {
      const inc = Math.max(1, this.feverMult);
      this.combo += inc;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
      this.feverGauge = Math.min(100, this.feverGauge + (tier.value >= 0.9 ? 4.2 : 2.1));
      if (this.autoFever && this.feverGauge >= 100) {
        this.activateFever();
      }
      this.spawnParticles(note.lane, tier.color);
    }

    const diffText =
      typeof diffMs === 'number' && !tier.breaksCombo
        ? `${diffMs > 0 ? 'SLOW +' : diffMs < 0 ? 'FAST ' : ''}${Math.round(diffMs)}ms`
        : '';
    this.judgePop = {
      text: tier.label,
      color: tier.color,
      diffText,
      born: performance.now(),
    };
  }

  matchTier(absMs) {
    for (const tier of JUDGE_TIERS) {
      if (absMs <= tier.maxAbs) return tier;
    }
    return { maxAbs: Infinity, label: 'BREAK', key: 'brk', value: 0, color: '#e06c75', breaksCombo: true };
  }

  handleLanePress(lane) {
    this.lanePressed.add(lane);
    this.laneFlash.set(lane, 1.0);
    if (!this.running || this.paused || !this.chart) return;

    const judgeTime = this.currentSongMs - this.userOffsetMs;
    let bestNote = null;
    let bestAbs = Infinity;
    let bestDiff = 0;

    for (const n of this.notesState) {
      if (n.headJudged || n.missed || n.lane !== lane) continue;
      const diff = judgeTime - n.timeMs;
      const abs = Math.abs(diff);
      if (abs <= 165 && abs < bestAbs) {
        bestAbs = abs;
        bestDiff = diff;
        bestNote = n;
      }
    }

    if (!bestNote) return;
    this.playHitSound(bestNote.type === 'side');
    bestNote.headJudged = true;
    const tier = this.matchTier(bestAbs);
    this.applyJudgment(tier, bestDiff, bestNote, false);

    if (bestNote.type === 'hold' && !tier.breaksCombo) {
      bestNote.holding = true;
      this.activeHolds.set(lane, bestNote);
    } else if (bestNote.type === 'hold' && tier.breaksCombo) {
      bestNote.tailJudged = true;
      this.applyJudgment({ key: 'brk', label: 'BREAK', value: 0, color: '#e06c75', breaksCombo: true }, null, bestNote, false);
    }
  }

  handleLaneRelease(lane) {
    this.lanePressed.delete(lane);
    const hold = this.activeHolds.get(lane);
    if (!hold || !this.running || this.paused) return;
    this.activeHolds.delete(lane);
    hold.holding = false;
    if (hold.tailJudged) return;
    hold.tailJudged = true;

    const judgeTime = this.currentSongMs - this.userOffsetMs;
    const diff = judgeTime - hold.endMs;
    const abs = Math.abs(diff);
    if (abs <= 165) {
      const tier = this.matchTier(abs);
      this.applyJudgment(tier, diff, hold, false);
    } else if (diff < -165) {
      // 过早松开：尾判 BREAK
      this.applyJudgment({ key: 'brk', label: 'BREAK', value: 0, color: '#e06c75', breaksCombo: true }, diff, hold, false);
    } else {
      this.applyJudgment(JUDGE_TIERS[JUDGE_TIERS.length - 1], diff, hold, false);
    }
  }

  laneFromKeyCode(code) {
    if (!this.chart) return null;
    if (code === 'ShiftLeft') return 'L';
    if (code === 'ShiftRight') return 'R';
    const map = this.chart.mode === '6B' ? KEY_CODES_6B : KEY_CODES_4B;
    const idx = map.indexOf(code);
    return idx >= 0 ? idx : null;
  }

  bindEvents() {
    if (!this.canvas || this._eventsBound) return;
    if (!this.ctx) this.ctx = this.canvas.getContext('2d');
    this._eventsBound = true;
    this._onKeyDown = (e) => {
      if (!this.running) return;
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
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const geo = this.getTrackGeometry(rect.width, rect.height);
      if (x < geo.left || x > geo.right) return;
      if (y < geo.judgeY - 70 && y > geo.top) {
        // 点上方区域可触发侧轨
        this.handleLanePress(x < geo.left + geo.width / 2 ? 'L' : 'R');
        return;
      }
      const laneIdx = Math.floor((x - geo.left) / geo.laneW);
      if (laneIdx >= 0 && laneIdx < geo.laneCount) {
        this.handleLanePress(laneIdx);
      }
    };

    this._onPointerUp = () => {
      for (const lane of [...this.lanePressed]) {
        this.handleLaneRelease(lane);
      }
    };

    this._onVisibility = () => {
      if (document.hidden && this.running && !this.paused) {
        this.togglePause();
      }
    };

    this._onResize = () => this.renderFrame();

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('resize', this._onResize);
    document.addEventListener('visibilitychange', this._onVisibility);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointerup', this._onPointerUp);
  }

  destroy() {
    this.stop();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('resize', this._onResize);
    document.removeEventListener('visibilitychange', this._onVisibility);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointerup', this._onPointerUp);
  }

  getTrackGeometry(cssW, cssH) {
    const laneCount = laneCountForMode(this.chart?.mode || '4B');
    const laneW = Math.min(88, Math.max(52, Math.floor((cssW * 0.62) / laneCount)));
    const width = laneW * laneCount;
    const left = (cssW - width) / 2;
    const right = left + width;
    const top = 0;
    const judgeY = cssH - Math.max(82, Math.min(115, cssH * 0.14));
    return { laneCount, laneW, width, left, right, top, judgeY };
  }

  spawnParticles(lane, color) {
    const rect = this.canvas.getBoundingClientRect();
    const geo = this.getTrackGeometry(rect.width, rect.height);
    let cx = geo.left + geo.width / 2;
    if (lane === 'L') cx = geo.left + geo.width * 0.25;
    else if (lane === 'R') cx = geo.left + geo.width * 0.75;
    else cx = geo.left + (Number(lane) + 0.5) * geo.laneW;

    for (let i = 0; i < 8; i++) {
      const ang = -Math.PI * (0.1 + Math.random() * 0.8);
      const spd = 70 + Math.random() * 140;
      this.particles.push({
        x: cx,
        y: geo.judgeY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: 0.34,
        maxLife: 0.34,
        color,
      });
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

    // 处理漏判（Miss / Side Miss）与长按尾判自动结束
    for (const n of this.notesState) {
      if (!n.headJudged && !n.missed && judgeTime - n.timeMs > 165) {
        n.missed = true;
        if (n.type === 'side') {
          this.applyJudgment({ key: 'sideMiss', value: 0, breaksCombo: false }, null, n, true);
        } else {
          this.applyJudgment({ key: 'brk', label: 'BREAK', value: 0, color: '#e06c75', breaksCombo: true }, null, n, false);
          if (n.type === 'hold' && !n.tailJudged) {
            n.tailJudged = true;
            this.applyJudgment({ key: 'brk', label: 'BREAK', value: 0, color: '#e06c75', breaksCombo: true }, null, n, false);
          }
        }
      } else if (n.type === 'hold' && n.headJudged && !n.tailJudged && n.holding) {
        if (Math.random() < 0.35) this.spawnParticles(n.lane, '#72c2b3');
        if (judgeTime - n.endMs > 165) {
          n.tailJudged = true;
          n.holding = false;
          this.activeHolds.delete(n.lane);
          this.applyJudgment(JUDGE_TIERS[JUDGE_TIERS.length - 1], judgeTime - n.endMs, n, false);
        }
      }
    }

    // 更新按键光束衰减
    for (const [lane, alpha] of this.laneFlash.entries()) {
      const next = alpha - dtSec * 4.5;
      if (next <= 0) this.laneFlash.delete(lane);
      else this.laneFlash.set(lane, next);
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
    const isPerfect = this.counts.brk === 0 && this.counts.sideMiss === 0 && this.counts.j100 === this.totalUnits;
    const isMaxCombo = this.counts.brk === 0;
    this.onFinish({
      songTitle: this.chart?.displaySongName || '',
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

  renderFrame() {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width < 10 || rect.height < 10) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rect.width;
    const H = rect.height;
    ctx.clearRect(0, 0, W, H);

    const geo = this.getTrackGeometry(W, H);
    const pxPerMs = BASE_PIXELS_PER_MS * this.speed;
    const songMs = this.currentSongMs;

    // 轨道背景框
    ctx.fillStyle = 'rgba(10, 14, 11, 0.9)';
    ctx.fillRect(geo.left - 8, 0, geo.width + 16, H);
    ctx.strokeStyle = this.feverMult > 1 ? 'rgba(246, 201, 91, 0.7)' : 'rgba(182, 209, 100, 0.35)';
    ctx.lineWidth = this.feverMult > 1 ? 3 : 2;
    ctx.strokeRect(geo.left - 8, 0, geo.width + 16, H);

    // 主轨底色与分隔线
    for (let i = 0; i < geo.laneCount; i++) {
      const lx = geo.left + i * geo.laneW;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.02)' : 'rgba(138,154,78,0.03)';
      ctx.fillRect(lx, 0, geo.laneW, H);

      // 按键高亮光束
      const isDown = this.lanePressed.has(i);
      const flash = this.laneFlash.get(i) || 0;
      if (isDown || flash > 0) {
        const a = Math.max(isDown ? 0.24 : 0, flash * 0.34);
        const grad = ctx.createLinearGradient(0, geo.judgeY, 0, Math.max(0, geo.judgeY - 260));
        grad.addColorStop(0, `rgba(182, 209, 100, ${a})`);
        grad.addColorStop(1, 'rgba(182, 209, 100, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(lx, 0, geo.laneW, geo.judgeY);
      }

      if (i > 0) {
        ctx.strokeStyle = 'rgba(203,219,173,0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(lx, 0);
        ctx.lineTo(lx, H);
        ctx.stroke();
      }
    }

    // 侧轨高亮光束
    for (const side of ['L', 'R']) {
      if (this.lanePressed.has(side) || (this.laneFlash.get(side) || 0) > 0) {
        const sx = side === 'L' ? geo.left : geo.left + geo.width / 2;
        ctx.fillStyle = `rgba(244, 162, 97, ${Math.max(this.lanePressed.has(side) ? 0.16 : 0, (this.laneFlash.get(side) || 0) * 0.22)})`;
        ctx.fillRect(sx, geo.judgeY - 120, geo.width / 2, 120);
      }
    }

    // 绘制小节线与拍线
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
        if (y < -4 || y > H) continue;
        const isBar = b % 4 === 0;
        ctx.strokeStyle = isBar ? 'rgba(203,219,173,0.28)' : 'rgba(203,219,173,0.08)';
        ctx.lineWidth = isBar ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(geo.left, y);
        ctx.lineTo(geo.right, y);
        ctx.stroke();
      }
    }

    // 绘制左右侧轨（底层半宽横条，还原 DJMax Side Track）
    for (const n of this.notesState) {
      if (n.type !== 'side' || n.headJudged || n.missed) continue;
      const y = geo.judgeY - (n.timeMs - songMs) * pxPerMs;
      if (y < -30 || y > H + 40) continue;
      const sx = n.lane === 'L' ? geo.left + 2 : geo.left + geo.width / 2 + 2;
      const sw = geo.width / 2 - 4;
      ctx.fillStyle = 'rgba(244, 162, 97, 0.85)';
      ctx.fillRect(sx, y - 6, sw, 12);
      ctx.fillStyle = '#fff2df';
      ctx.fillRect(sx, y - 2, sw, 4);
    }

    // 绘制 Hold 长条
    for (const n of this.notesState) {
      if (n.type !== 'hold' || n.tailJudged) continue;
      const headT = n.holding ? Math.max(songMs, n.timeMs) : n.timeMs;
      const yHead = geo.judgeY - (headT - songMs) * pxPerMs;
      const yTail = geo.judgeY - (n.endMs - songMs) * pxPerMs;
      if (yTail > H + 20 || yHead < -40) continue;
      const lx = geo.left + n.lane * geo.laneW + 6;
      const lw = geo.laneW - 12;
      const topY = Math.min(yHead, yTail);
      const bodyH = Math.max(8, Math.abs(yHead - yTail));
      ctx.fillStyle = n.holding ? 'rgba(114, 194, 179, 0.92)' : 'rgba(114, 194, 179, 0.62)';
      ctx.fillRect(lx, topY, lw, bodyH);
      ctx.strokeStyle = '#d4fff6';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(lx, topY, lw, bodyH);
      // 头部音符帽
      ctx.fillStyle = '#d4fff6';
      ctx.fillRect(lx - 2, yHead - 8, lw + 4, 12);
    }

    // 绘制普通 Tap 音符
    for (const n of this.notesState) {
      if (n.type !== 'tap' || n.headJudged || n.missed) continue;
      const y = geo.judgeY - (n.timeMs - songMs) * pxPerMs;
      if (y < -30 || y > H + 30) continue;
      const lx = geo.left + n.lane * geo.laneW + 4;
      const lw = geo.laneW - 8;
      const isOuter = n.lane === 0 || n.lane === geo.laneCount - 1;
      const baseColor = isOuter ? '#eef3e6' : '#6fb7f0';
      ctx.fillStyle = baseColor;
      ctx.fillRect(lx, y - 7, lw, 14);
      ctx.fillStyle = isOuter ? '#8a9a4e' : '#bfe3ff';
      ctx.fillRect(lx + 4, y - 3, lw - 8, 6);
    }

    // 判定线
    ctx.fillStyle = '#b6d164';
    ctx.fillRect(geo.left - 8, geo.judgeY - 3, geo.width + 16, 6);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(geo.left - 6, geo.judgeY - 1, geo.width + 12, 2);

    // 底部按键帽提示
    const keyLabels = keyLabelsForMode(this.chart?.mode || '4B');
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 14px ui-monospace, Menlo, monospace';
    for (let i = 0; i < geo.laneCount; i++) {
      const lx = geo.left + i * geo.laneW;
      const active = this.lanePressed.has(i);
      ctx.fillStyle = active ? '#b6d164' : 'rgba(28, 36, 30, 0.92)';
      ctx.fillRect(lx + 2, geo.judgeY + 8, geo.laneW - 4, H - geo.judgeY - 14);
      ctx.strokeStyle = active ? '#eef3e6' : 'rgba(203,219,173,0.22)';
      ctx.strokeRect(lx + 2, geo.judgeY + 8, geo.laneW - 4, H - geo.judgeY - 14);
      ctx.fillStyle = active ? '#10150d' : '#cfd9bf';
      ctx.fillText(keyLabels[i], lx + geo.laneW / 2, geo.judgeY + 34);
    }

    // 打击粒子
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - 3, p.y - 3, 6, 6);
    }
    ctx.globalAlpha = 1;

    // 判定与 Combo 中心文字
    const centerX = geo.left + geo.width / 2;
    if (this.combo > 0) {
      ctx.fillStyle = this.feverMult > 1 ? '#f6c95b' : '#eef3e6';
      ctx.font = '900 44px ui-monospace, Menlo, monospace';
      ctx.fillText(String(this.combo), centerX, geo.judgeY - 190);
      ctx.font = '700 12px ui-monospace, Menlo, monospace';
      ctx.fillStyle = '#9ead8c';
      ctx.fillText(this.feverMult > 1 ? `COMBO · FEVER ${this.feverMult}X` : 'COMBO', centerX, geo.judgeY - 156);
    }

    if (this.judgePop) {
      const age = (performance.now() - this.judgePop.born) / 1000;
      if (age < 0.65) {
        ctx.globalAlpha = Math.max(0, 1 - age / 0.65);
        ctx.fillStyle = this.judgePop.color;
        ctx.font = '900 22px ui-monospace, Menlo, monospace';
        ctx.fillText(this.judgePop.text, centerX, geo.judgeY - 110);
        if (this.judgePop.diffText) {
          ctx.font = '600 12px ui-monospace, Menlo, monospace';
          ctx.fillStyle = '#eef3e6';
          ctx.fillText(this.judgePop.diffText, centerX, geo.judgeY - 88);
        }
        ctx.globalAlpha = 1;
      }
    }

    // 顶部进度条
    if (this.chart && this.chart.durationMs > 0) {
      const prog = Math.max(0, Math.min(1, songMs / this.chart.durationMs));
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(0, 0, W, 4);
      ctx.fillStyle = '#b6d164';
      ctx.fillRect(0, 0, W * prog, 4);
    }

    // Lead-in 准备倒计时提示
    if (this.running && songMs < 0) {
      ctx.fillStyle = 'rgba(238, 243, 230, 0.9)';
      ctx.font = '800 20px ui-monospace, Menlo, monospace';
      ctx.fillText(`READY · ${Math.ceil(Math.abs(songMs) / 1000)}`, centerX, geo.judgeY - 245);
    }
  }
}
