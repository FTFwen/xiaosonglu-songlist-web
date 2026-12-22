import {
  beatMsOf,
  countNoteTypes,
  formatTimeMs,
  keyLabelsForMode,
  laneCountForMode,
  normalizeChart,
  resolveAudioUrl,
  snapTimeMs,
} from './chart-schema.js?v=11';

const SECTION_COLORS = {
  intro: 'rgba(111, 183, 240, 0.14)',
  verse: 'rgba(138, 154, 78, 0.11)',
  'pre-chorus': 'rgba(246, 201, 91, 0.13)',
  chorus: 'rgba(244, 162, 97, 0.18)',
  bridge: 'rgba(180, 167, 245, 0.14)',
  outro: 'rgba(114, 194, 179, 0.12)',
};

export class ChartEditor {
  constructor({ canvas, preloader = null, onChartChange, onStatus, onTimeUpdate } = {}) {
    this.canvas = canvas;
    this.ctx = canvas ? canvas.getContext('2d') : null;
    this.preloader = preloader || null;
    this.onChartChange = onChartChange || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onTimeUpdate = onTimeUpdate || (() => {});

    this.chart = null;
    this.audioCtx = null;
    this.audioBuffer = null;
    this.waveformPeaks = null;
    this.loadedAudioUrl = '';
    this.bufferSource = null;

    this.tool = 'place'; // 'place' | 'erase'
    this.placeNoteType = 'tap'; // 'tap' | 'catch' | 'critical'
    this.placeSpan = 1; // M8: 1 | 2 | 3
    this.snapDiv = 4;
    this.pxPerMs = 0.28;
    this.playheadMs = 0;
    this.playing = false;
    this.playStartCtxTime = 0;
    this.playStartMs = 0;
    this.rafId = 0;
    this.lastPlayedBeat = -1;
    this.playedNoteIds = new Set();

    this.metronome = false;
    this.noteTick = true;

    this.history = [];
    this.redoStack = [];
    this.dragNote = null;
    this.nextSeq = 10000;

    this.bindEvents();
  }

  setAudioPreloader(preloader) {
    this.preloader = preloader || null;
  }

  setMode(mode) {
    if (!this.chart) return;
    const nextMode = mode === 'M8' ? 'M8' : mode === '6B' ? '6B' : '4B';
    if (this.chart.mode === nextMode) return;
    this.pushHistory();
    if (nextMode !== 'M8' && this.placeNoteType === 'catch') {
      this.placeNoteType = 'tap';
    }
    this.chart = normalizeChart({ ...this.chart, mode: nextMode });
    this.onChartChange(this.chart);
    this.render();
    this.onStatus(`已切换为 ${nextMode} 模式`);
  }

  setPlaceSpan(span) {
    const n = Math.round(Number(span));
    this.placeSpan = Number.isFinite(n) ? Math.max(1, Math.min(3, n)) : 1;
    this.onStatus(`音符跨度：${this.placeSpan} 轨`);
  }

  setPlaceNoteType(type) {
    const allowed = new Set(['tap', 'catch', 'critical']);
    let next = allowed.has(type) ? type : 'tap';
    if (next === 'catch' && this.chart && this.chart.mode !== 'M8') {
      this.placeNoteType = 'tap';
      this.onStatus('PC 模式已取消滑键，已切换为 Tap');
      return;
    }
    this.placeNoteType = next;
    this.onStatus(`放置音符类型：${next.toUpperCase()}`);
  }

  setLevel(level) {
    if (!this.chart) return;
    const parsed = Math.round(Number(level));
    const nextLevel = Number.isFinite(parsed) ? Math.max(1, Math.min(18, parsed)) : this.chart.level;
    this.chart.level = nextLevel;
    this.onChartChange(this.chart);
    this.render();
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

  pushHistory() {
    if (!this.chart) return;
    this.history.push(JSON.stringify({ mode: this.chart.mode, notes: this.chart.notes }));
    if (this.history.length > 50) this.history.shift();
    this.redoStack = [];
  }

  _applyHistorySnapshot(raw) {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      this.chart.notes = parsed;
    } else if (parsed && typeof parsed === 'object') {
      this.chart.mode = parsed.mode === '6B' ? '6B' : '4B';
      this.chart.notes = Array.isArray(parsed.notes) ? parsed.notes : [];
    }
  }

  undo() {
    if (!this.chart || !this.history.length) return;
    this.redoStack.push(JSON.stringify({ mode: this.chart.mode, notes: this.chart.notes }));
    this._applyHistorySnapshot(this.history.pop());
    this.onChartChange(this.chart);
    this.render();
    this.onStatus('已撤销');
  }

  redo() {
    if (!this.chart || !this.redoStack.length) return;
    this.history.push(JSON.stringify({ mode: this.chart.mode, notes: this.chart.notes }));
    this._applyHistorySnapshot(this.redoStack.pop());
    this.onChartChange(this.chart);
    this.render();
    this.onStatus('已重做');
  }

  async setChart(chart, { resetPlayhead = true } = {}) {
    this.stop();
    this.chart = normalizeChart(chart);
    if (this.chart.mode !== 'M8' && this.placeNoteType === 'catch') {
      this.placeNoteType = 'tap';
    }
    this.history = [];
    this.redoStack = [];
    if (resetPlayhead) this.playheadMs = 0;
    this.render();
    this.onChartChange(this.chart);
    this.onTimeUpdate(this.playheadMs, this.chart.durationMs);
    if (this.chart.audioUrl) {
      await this.loadAudio(this.chart.audioUrl);
      this.render();
    }
  }

  async loadAudio(rawUrl) {
    const resolved = resolveAudioUrl(rawUrl);
    if (!resolved) return null;
    if (this.loadedAudioUrl === resolved && this.audioBuffer) return this.audioBuffer;
    this.loadedAudioUrl = resolved;
    this.audioBuffer = null;
    this.waveformPeaks = null;
    try {
      this.ensureAudioContext();
      let buffer = null;
      if (this.preloader && typeof this.preloader.preload === 'function') {
        const entry = await this.preloader.preload(rawUrl, { audioCtx: this.audioCtx });
        if (this.loadedAudioUrl !== resolved) return null;
        if (entry?.audioBuffer) {
          buffer = entry.audioBuffer;
        } else {
          throw new Error('音频无法解码为波形');
        }
      } else {
        const resp = await fetch(resolved);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const arr = await resp.arrayBuffer();
        buffer = await this.audioCtx.decodeAudioData(arr.slice(0));
        if (this.loadedAudioUrl !== resolved) return null;
      }
      this.audioBuffer = buffer;
      if (this.chart) {
        this.chart.durationMs = Math.round(this.audioBuffer.duration * 1000);
      }
      this.buildWaveformPeaks(this.audioBuffer);
      this.onTimeUpdate(this.playheadMs, this.chart?.durationMs || 0);
      return this.audioBuffer;
    } catch (err) {
      this.onStatus(`波形加载失败：${err.message || err}`);
      return null;
    }
  }

  buildWaveformPeaks(buffer) {
    const bucketMs = 25;
    const ch0 = buffer.getChannelData(0);
    const totalMs = buffer.duration * 1000;
    const numBuckets = Math.ceil(totalMs / bucketMs);
    const peaks = new Float32Array(numBuckets);
    const samplesPerBucket = Math.max(1, Math.floor((buffer.sampleRate * bucketMs) / 1000));
    for (let b = 0; b < numBuckets; b++) {
      const start = b * samplesPerBucket;
      const end = Math.min(ch0.length, start + samplesPerBucket);
      let maxAbs = 0;
      for (let i = start; i < end; i += 4) {
        const v = Math.abs(ch0[i]);
        if (v > maxAbs) maxAbs = v;
      }
      peaks[b] = maxAbs;
    }
    this.waveformPeaks = { bucketMs, peaks };
  }

  togglePlay() {
    if (!this.chart) return;
    if (this.playing) this.stop();
    else this.play();
  }

  play() {
    if (!this.chart || this.playing) return;
    this.ensureAudioContext();
    this.playing = true;
    this.playStartMs = this.playheadMs;
    this.playStartCtxTime = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
    this.lastPlayedBeat = Math.floor((this.playheadMs - (this.chart.offsetMs || 0)) / beatMsOf(this.chart.bpm));
    this.playedNoteIds.clear();

    if (this.audioBuffer && this.audioCtx) {
      const src = this.audioCtx.createBufferSource();
      src.buffer = this.audioBuffer;
      src.connect(this.audioCtx.destination);
      const offsetSec = Math.max(0, Math.min(this.audioBuffer.duration - 0.05, this.playheadMs / 1000));
      src.start(0, offsetSec);
      this.bufferSource = src;
    }
    cancelAnimationFrame(this.rafId);
    this.rafId = requestAnimationFrame(() => this.loop());
  }

  stop() {
    this.playing = false;
    cancelAnimationFrame(this.rafId);
    if (this.bufferSource) {
      try {
        this.bufferSource.stop();
        this.bufferSource.disconnect();
      } catch {}
      this.bufferSource = null;
    }
    this.render();
  }

  seekTo(ms) {
    const wasPlaying = this.playing;
    if (wasPlaying) this.stop();
    this.playheadMs = Math.max(0, Math.min(this.chart?.durationMs || 0, ms));
    this.onTimeUpdate(this.playheadMs, this.chart?.durationMs || 0);
    this.render();
    if (wasPlaying) this.play();
  }

  playTick(freq = 860, dur = 0.04, gainVal = 0.07) {
    if (!this.audioCtx) return;
    try {
      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.01);
    } catch {}
  }

  loop() {
    if (!this.playing || !this.chart) return;
    const nowSec = this.audioCtx ? this.audioCtx.currentTime : performance.now() / 1000;
    const prevMs = this.playheadMs;
    this.playheadMs = this.playStartMs + (nowSec - this.playStartCtxTime) * 1000;

    if (this.metronome) {
      const beatMs = beatMsOf(this.chart.bpm);
      const curBeat = Math.floor((this.playheadMs - (this.chart.offsetMs || 0)) / beatMs);
      if (curBeat > this.lastPlayedBeat) {
        this.lastPlayedBeat = curBeat;
        this.playTick(curBeat % 4 === 0 ? 1150 : 720, 0.04, 0.06);
      }
    }

    if (this.noteTick) {
      for (const n of this.chart.notes) {
        if (n.timeMs >= prevMs && n.timeMs <= this.playheadMs && !this.playedNoteIds.has(n.id)) {
          this.playedNoteIds.add(n.id);
          const freq =
            n.type === 'side' || n.type === 'side_hold'
              ? 520
              : n.type === 'catch'
              ? 1120
              : n.type === 'critical'
              ? 1320
              : 940;
          this.playTick(freq, 0.035, n.type === 'critical' ? 0.075 : 0.055);
        }
      }
    }

    if (this.playheadMs >= this.chart.durationMs) {
      this.playheadMs = this.chart.durationMs;
      this.stop();
    }
    this.onTimeUpdate(this.playheadMs, this.chart.durationMs);
    this.render();
    if (this.playing) this.rafId = requestAnimationFrame(() => this.loop());
  }

  getGeometry(W, H) {
    const mode = this.chart?.mode || '4B';
    const isM8 = mode === 'M8';
    const laneCount = laneCountForMode(mode);
    const sideW = isM8 ? 0 : 46;
    const laneW = Math.min(78, Math.max(isM8 ? 40 : 48, Math.floor((W - 140 - sideW * 2) / laneCount)));
    const mainW = laneW * laneCount;
    const totalW = sideW + mainW + sideW;
    const left = Math.max(66, (W - totalW) / 2);
    const mainLeft = left + sideW;
    const playheadY = H - 72;
    return { mode, isM8, laneCount, sideW, laneW, mainW, totalW, left, mainLeft, playheadY };
  }

  laneFromX(x, geo) {
    if (!geo.isM8) {
      if (x >= geo.left && x < geo.mainLeft) return 'L';
      if (x >= geo.mainLeft + geo.mainW && x <= geo.left + geo.totalW) return 'R';
    }
    if (x >= geo.mainLeft && x < geo.mainLeft + geo.mainW) {
      const idx = Math.floor((x - geo.mainLeft) / geo.laneW);
      return idx >= 0 && idx < geo.laneCount ? idx : null;
    }
    return null;
  }

  timeFromY(y, geo) {
    return this.playheadMs + (geo.playheadY - y) / this.pxPerMs;
  }

  findNoteAt(lane, rawMs) {
    if (!this.chart) return -1;
    const tolMs = Math.max(36, 12 / this.pxPerMs);
    for (let i = 0; i < this.chart.notes.length; i++) {
      const n = this.chart.notes[i];
      const span = this.chart.mode === 'M8' && typeof n.lane === 'number' ? Math.max(1, Number(n.span) || 1) : 1;
      const laneMatch =
        typeof n.lane === 'number' && typeof lane === 'number'
          ? lane >= n.lane && lane < n.lane + span
          : n.lane === lane;
      if (!laneMatch) continue;
      if ((n.type === 'hold' || n.type === 'side_hold') && rawMs >= n.timeMs - tolMs && rawMs <= n.endMs + tolMs) return i;
      if (Math.abs(rawMs - n.timeMs) <= tolMs) return i;
    }
    return -1;
  }

  sortNotes() {
    if (!this.chart) return;
    this.chart.notes.sort((a, b) => a.timeMs - b.timeMs || String(a.lane).localeCompare(String(b.lane)));
  }

  autoDraftFromBuffer() {
    if (!this.chart || !this.audioBuffer) {
      this.onStatus('请先等待音频解码完成再生成草稿');
      return;
    }
    this.pushHistory();
    const ch = this.audioBuffer.getChannelData(0);
    const sr = this.audioBuffer.sampleRate;
    const beatMs = beatMsOf(this.chart.bpm);
    const stepMs = beatMs / 2; // 八分网格草稿，方便玩家后续精修
    const offset = this.chart.offsetMs || 0;
    const laneCount = laneCountForMode(this.chart.mode);
    const durMs = this.audioBuffer.duration * 1000;

    const energies = [];
    for (let t = Math.max(1000, offset); t < durMs - 1000; t += stepMs) {
      const s0 = Math.max(0, Math.floor(((t - 30) * sr) / 1000));
      const s1 = Math.min(ch.length, Math.floor(((t + 40) * sr) / 1000));
      let sum = 0;
      for (let i = s0; i < s1; i += 2) sum += ch[i] * ch[i];
      const rms = s1 > s0 ? Math.sqrt(sum / ((s1 - s0) / 2)) : 0;
      energies.push({ t, rms });
    }
    const sorted = energies.map((e) => e.rms).sort((a, b) => a - b);
    const thresh = sorted[Math.floor(sorted.length * 0.56)] || 0.05;
    const sideThresh = sorted[Math.floor(sorted.length * 0.90)] || 0.2;

    const notes = [];
    let lastLane = 0;
    let lastSideMs = -9999;
    let sideToggle = 0;
    for (let i = 0; i < energies.length; i++) {
      const { t, rms } = energies[i];
      if (rms < thresh) continue;
      const lane = (lastLane + 1 + (i % 2)) % laneCount;
      lastLane = lane;
      notes.push({ id: `ed${this.nextSeq++}`, timeMs: Math.round(t), lane, type: 'tap' });
      if (rms >= sideThresh && i % 4 === 0 && t - lastSideMs >= 2600) {
        notes.push({
          id: `ed${this.nextSeq++}`,
          timeMs: Math.round(t),
          lane: sideToggle++ % 2 === 0 ? 'L' : 'R',
          type: 'side',
        });
        lastSideMs = t;
      }
    }
    this.chart.notes = notes;
    this.sortNotes();
    this.onChartChange(this.chart);
    this.render();
    this.onStatus(`已根据音频能量自动生成 ${notes.length} 个草稿音符，可继续手动精修`);
  }

  clearNotes() {
    if (!this.chart) return;
    this.pushHistory();
    this.chart.notes = [];
    this.onChartChange(this.chart);
    this.render();
    this.onStatus('已清空当前谱面音符');
  }

  bindEvents() {
    if (!this.canvas || this._eventsBound) return;
    if (!this.ctx) this.ctx = this.canvas.getContext('2d');
    this._eventsBound = true;
    this._onContextMenu = (e) => e.preventDefault();

    this._onPointerDown = (e) => {
      if (!this.chart) return;
      this.ensureAudioContext();
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const geo = this.getGeometry(rect.width, rect.height);
      const lane = this.laneFromX(x, geo);
      if (lane === null) return;
      const rawMs = this.timeFromY(y, geo);
      if (rawMs < 0 || rawMs > this.chart.durationMs) return;

      // 右键或橡皮擦：直接删除
      if (e.button === 2 || this.tool === 'erase') {
        const hitIdx = this.findNoteAt(lane, rawMs);
        if (hitIdx >= 0) {
          this.pushHistory();
          this.chart.notes.splice(hitIdx, 1);
          this.onChartChange(this.chart);
          this.render();
        }
        return;
      }

      // 放置模式下点击已有音符：删除（切换）
      const hitIdx = this.findNoteAt(lane, rawMs);
      if (hitIdx >= 0) {
        this.pushHistory();
        this.chart.notes.splice(hitIdx, 1);
        this.onChartChange(this.chart);
        this.render();
        return;
      }

      const snapped = snapTimeMs(rawMs, this.chart.bpm, this.chart.offsetMs, this.snapDiv);
      if (snapped < 0 || snapped > this.chart.durationMs) return;

      // 防重叠：禁止新音符与同轨/跨轨区间内已有音符重叠（M8 按 span 区间检查）
      const isM8 = this.chart.mode === 'M8';
      const newSpan = isM8 && typeof lane === 'number' ? Math.max(1, Math.min(3, this.placeSpan, 8 - lane)) : 1;
      const conflict = this.chart.notes.some((n) => {
        if (typeof lane === 'number' && typeof n.lane === 'number') {
          const nSpan = isM8 ? Math.max(1, Number(n.span) || 1) : 1;
          if (lane + newSpan <= n.lane || n.lane + nSpan <= lane) return false;
        } else if (n.lane !== lane) {
          return false;
        }
        if (n.type === 'hold' || n.type === 'side_hold') {
          return snapped >= n.timeMs - 35 && snapped <= n.endMs + 35;
        }
        return Math.abs(snapped - n.timeMs) < 35;
      });
      if (conflict) {
        this.onStatus('此处与同轨音符间隔过近或与长按重叠');
        return;
      }

      this.pushHistory();
      const isSide = lane === 'L' || lane === 'R';
      const noteType = isSide
        ? this.placeNoteType === 'critical'
          ? 'critical'
          : 'side'
        : this.placeNoteType;
      const note = {
        id: `ed${this.nextSeq++}`,
        timeMs: snapped,
        lane,
        type: noteType,
        ...(isM8 ? { span: newSpan } : {}),
      };
      this.chart.notes.push(note);
      this.sortNotes();
      this.playTick(
        isSide ? 520 : noteType === 'catch' ? 1120 : noteType === 'critical' ? 1320 : 900,
        0.035,
        0.06
      );
      if (noteType === 'tap' || noteType === 'side') {
        this.dragNote = note;
      }
      this.onChartChange(this.chart);
      this.render();
    };

    this._onPointerMove = (e) => {
      if (!this.dragNote || !this.chart) return;
      const rect = this.canvas.getBoundingClientRect();
      const y = e.clientY - rect.top;
      const geo = this.getGeometry(rect.width, rect.height);
      const rawMs = this.timeFromY(y, geo);
      const snapped = snapTimeMs(rawMs, this.chart.bpm, this.chart.offsetMs, this.snapDiv);

      // 限制 Hold / SideHold endMs 不得越过同轨下一颗音符 timeMs - 35
      let maxEndMs = this.chart.durationMs;
      for (const n of this.chart.notes) {
        if (n === this.dragNote || n.lane !== this.dragNote.lane) continue;
        if (n.timeMs > this.dragNote.timeMs) {
          maxEndMs = Math.min(maxEndMs, n.timeMs - 35);
        }
      }
      const clampedEnd = Math.min(maxEndMs, snapped);
      const isSide = this.dragNote.lane === 'L' || this.dragNote.lane === 'R';
      const longType = isSide ? 'side_hold' : 'hold';
      const shortType = isSide ? 'side' : 'tap';

      if (clampedEnd > this.dragNote.timeMs + 80) {
        this.dragNote.type = longType;
        this.dragNote.endMs = clampedEnd;
        this.onChartChange(this.chart);
        this.render();
      } else if (this.dragNote.type === longType) {
        this.dragNote.type = shortType;
        delete this.dragNote.endMs;
        this.onChartChange(this.chart);
        this.render();
      }
    };

    this._onPointerUp = () => {
      this.dragNote = null;
    };

    this._onWheel = (e) => {
      if (!this.chart) return;
      e.preventDefault();
      const deltaMs = (-e.deltaY / this.pxPerMs) * 0.6;
      this.seekTo(this.playheadMs + deltaMs);
    };

    this._onResize = () => this.render();

    this.canvas.addEventListener('contextmenu', this._onContextMenu);
    this.canvas.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    this.canvas.addEventListener('wheel', this._onWheel, { passive: false });
    window.addEventListener('resize', this._onResize);
  }

  destroy() {
    this.stop();
    if (!this.canvas || !this._eventsBound) return;
    this._eventsBound = false;
    this.canvas.removeEventListener('contextmenu', this._onContextMenu);
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('wheel', this._onWheel);
    window.removeEventListener('resize', this._onResize);
  }

  render() {
    if (!this.canvas || !this.ctx) return;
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

    const geo = this.getGeometry(W, H);
    const visMinMs = this.playheadMs - (H - geo.playheadY) / this.pxPerMs;
    const visMaxMs = this.playheadMs + geo.playheadY / this.pxPerMs;

    // 段落色块背景
    for (const sec of this.chart?.sections || []) {
      if (sec.endMs < visMinMs || sec.startMs > visMaxMs) continue;
      const y1 = geo.playheadY - (sec.endMs - this.playheadMs) * this.pxPerMs;
      const y2 = geo.playheadY - (sec.startMs - this.playheadMs) * this.pxPerMs;
      ctx.fillStyle = SECTION_COLORS[sec.label] || 'rgba(255,255,255,0.05)';
      ctx.fillRect(geo.left, y1, geo.totalW, y2 - y1);
      ctx.fillStyle = 'rgba(238,243,230,0.48)';
      ctx.font = '700 10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.fillText(sec.label.toUpperCase(), geo.left + geo.totalW + 8, Math.min(H - 12, y2 - 6));
    }

    // 侧轨区域底色
    if (!geo.isM8) {
      ctx.fillStyle = 'rgba(244, 162, 97, 0.06)';
      ctx.fillRect(geo.left, 0, geo.sideW, H);
      ctx.fillRect(geo.mainLeft + geo.mainW, 0, geo.sideW, H);
    }

    // 真实波形居中铺在主轨背景上
    if (this.waveformPeaks) {
      const { bucketMs, peaks } = this.waveformPeaks;
      const cx = geo.mainLeft + geo.mainW / 2;
      ctx.fillStyle = 'rgba(138, 154, 78, 0.28)';
      const bStart = Math.max(0, Math.floor(visMinMs / bucketMs));
      const bEnd = Math.min(peaks.length - 1, Math.ceil(visMaxMs / bucketMs));
      for (let b = bStart; b <= bEnd; b++) {
        const t = b * bucketMs;
        const y = geo.playheadY - (t - this.playheadMs) * this.pxPerMs;
        const hw = Math.max(1, peaks[b] * (geo.mainW * 0.46));
        ctx.fillRect(cx - hw, y - 1, hw * 2, Math.max(1.5, bucketMs * this.pxPerMs));
      }
    }

    // 节拍网格线与小节编号
    if (this.chart) {
      const beatMs = beatMsOf(this.chart.bpm);
      const offsetMs = this.chart.offsetMs || 0;
      const stepMs = beatMs / Math.max(1, this.snapDiv);
      const sStart = Math.max(0, Math.floor((visMinMs - offsetMs) / stepMs));
      const sEnd = Math.ceil((visMaxMs - offsetMs) / stepMs);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let s = sStart; s <= sEnd; s++) {
        const t = offsetMs + s * stepMs;
        const y = geo.playheadY - (t - this.playheadMs) * this.pxPerMs;
        if (y < -4 || y > H + 4) continue;
        const isBeat = s % this.snapDiv === 0;
        const isBar = s % (this.snapDiv * 4) === 0;
        ctx.strokeStyle = isBar
          ? 'rgba(182, 209, 100, 0.55)'
          : isBeat
          ? 'rgba(203, 219, 173, 0.25)'
          : 'rgba(203, 219, 173, 0.08)';
        ctx.lineWidth = isBar ? 1.6 : 1;
        ctx.beginPath();
        ctx.moveTo(geo.left, y);
        ctx.lineTo(geo.left + geo.totalW, y);
        ctx.stroke();

        if (isBar) {
          const barNo = Math.floor(s / (this.snapDiv * 4)) + 1;
          ctx.fillStyle = '#b6d164';
          ctx.font = '700 11px ui-monospace, Menlo, monospace';
          ctx.fillText(`#${barNo}`, geo.left - 8, y - 6);
          ctx.fillStyle = '#9ead8c';
          ctx.font = '10px ui-monospace, Menlo, monospace';
          ctx.fillText(formatTimeMs(t).slice(0, 5), geo.left - 8, y + 6);
        }
      }
    }

    // 轨道竖分隔线
    ctx.strokeStyle = 'rgba(203, 219, 173, 0.22)';
    ctx.lineWidth = 1;
    const xs = [geo.left, geo.mainLeft];
    for (let i = 1; i < geo.laneCount; i++) xs.push(geo.mainLeft + i * geo.laneW);
    xs.push(geo.mainLeft + geo.mainW, geo.left + geo.totalW);
    for (const x of xs) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }

    // 仅移动端 M8 绘制滑键（catch）引导连线
    if (geo.isM8) {
      const catchNotes = (this.chart?.notes || []).filter((n) => n.type === 'catch');
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
      ctx.lineWidth = 4;
      for (let i = 1; i < catchNotes.length; i++) {
        const a = catchNotes[i - 1];
        const b = catchNotes[i];
        const dt = b.timeMs - a.timeMs;
        if (dt <= 0 || dt > 240 || Math.abs(b.lane - a.lane) > 2) continue;
        if (b.timeMs < visMinMs - 40 || a.timeMs > visMaxMs + 40) continue;
        const xa = geo.mainLeft + (a.lane + 0.5) * geo.laneW;
        const ya = geo.playheadY - (a.timeMs - this.playheadMs) * this.pxPerMs;
        const xb = geo.mainLeft + (b.lane + 0.5) * geo.laneW;
        const yb = geo.playheadY - (b.timeMs - this.playheadMs) * this.pxPerMs;
        ctx.beginPath();
        ctx.moveTo(xa, ya);
        ctx.lineTo(xb, yb);
        ctx.stroke();
      }
    }

    // 绘制全部 6 类音符（M8 支持 span 1..3）
    for (const n of this.chart?.notes || []) {
      const y = geo.playheadY - (n.timeMs - this.playheadMs) * this.pxPerMs;
      const span = geo.isM8 && typeof n.lane === 'number' ? Math.max(1, Number(n.span) || 1) : 1;
      const spanW = span * geo.laneW;
      if (n.type === 'hold') {
        const yEnd = geo.playheadY - (n.endMs - this.playheadMs) * this.pxPerMs;
        if (yEnd > H + 10 || y < -10) continue;
        const lx = geo.mainLeft + n.lane * geo.laneW + 6;
        const lw = spanW - 12;
        ctx.fillStyle = 'rgba(114, 194, 179, 0.72)';
        ctx.fillRect(lx, Math.min(y, yEnd), lw, Math.max(6, Math.abs(y - yEnd)));
        ctx.fillStyle = '#d4fff6';
        ctx.fillRect(lx - 2, y - 6, lw + 4, 10);
      } else if (n.type === 'side_hold') {
        if (geo.isM8) continue;
        const yEnd = geo.playheadY - (n.endMs - this.playheadMs) * this.pxPerMs;
        if (yEnd > H + 10 || y < -10) continue;
        const sx = n.lane === 'L' ? geo.left + 6 : geo.mainLeft + geo.mainW + 6;
        const sw = geo.sideW - 12;
        ctx.fillStyle = 'rgba(245, 158, 11, 0.58)';
        ctx.fillRect(sx, Math.min(y, yEnd), sw, Math.max(6, Math.abs(y - yEnd)));
        ctx.strokeStyle = '#fde68a';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx, Math.min(y, yEnd), sw, Math.max(6, Math.abs(y - yEnd)));
        ctx.fillStyle = '#fef3c7';
        ctx.fillRect(sx - 2, y - 6, sw + 4, 10);
      } else if (n.type === 'side') {
        if (geo.isM8 || y < -20 || y > H + 20) continue;
        const sx = n.lane === 'L' ? geo.left + 4 : geo.mainLeft + geo.mainW + 4;
        ctx.fillStyle = '#f4a261';
        ctx.fillRect(sx, y - 6, geo.sideW - 8, 12);
      } else if (n.type === 'catch') {
        if (y < -20 || y > H + 20) continue;
        const cx = geo.mainLeft + (n.lane + span / 2) * geo.laneW;
        const rw = Math.max(12, spanW * 0.38);
        const rh = 8;
        ctx.fillStyle = '#34d399';
        ctx.beginPath();
        ctx.moveTo(cx, y - rh);
        ctx.lineTo(cx + rw, y);
        ctx.lineTo(cx, y + rh);
        ctx.lineTo(cx - rw, y);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#d1fae5';
        ctx.fillRect(cx - rw * 0.35, y - 2, rw * 0.7, 4);
      } else if (n.type === 'critical') {
        if (y < -20 || y > H + 20) continue;
        const isSide = n.lane === 'L' || n.lane === 'R';
        if (geo.isM8 && isSide) continue;
        const lx = isSide
          ? n.lane === 'L'
            ? geo.left + 3
            : geo.mainLeft + geo.mainW + 3
          : geo.mainLeft + n.lane * geo.laneW + 2;
        const lw = isSide ? geo.sideW - 6 : spanW - 4;
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(lx, y - 7, lw, 14);
        ctx.fillStyle = '#fef3c7';
        ctx.fillRect(lx + 4, y - 3, lw - 8, 6);
      } else {
        if (y < -20 || y > H + 20) continue;
        const lx = geo.mainLeft + n.lane * geo.laneW + 4;
        const lw = spanW - 8;
        const isOuter = n.lane === 0 || n.lane + span - 1 === geo.laneCount - 1;
        ctx.fillStyle = isOuter ? '#eef3e6' : '#6fb7f0';
        ctx.fillRect(lx, y - 6, lw, 12);
      }
    }

    // 当前播放头红/绿线
    ctx.fillStyle = '#b6d164';
    ctx.fillRect(geo.left - 8, geo.playheadY - 2, geo.totalW + 16, 4);

    // 底部轨道键位标识栏
    ctx.fillStyle = 'rgba(14, 18, 15, 0.94)';
    ctx.fillRect(geo.left, H - 36, geo.totalW, 36);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '700 12px ui-monospace, Menlo, monospace';
    if (!geo.isM8) {
      ctx.fillStyle = '#f4a261';
      ctx.fillText('L', geo.left + geo.sideW / 2, H - 18);
      ctx.fillText('R', geo.mainLeft + geo.mainW + geo.sideW / 2, H - 18);
    }
    const keys = keyLabelsForMode(geo.mode);
    ctx.fillStyle = '#eef3e6';
    for (let i = 0; i < geo.laneCount; i++) {
      ctx.fillText(keys[i], geo.mainLeft + (i + 0.5) * geo.laneW, H - 18);
    }
  }
}

export function formatEditorStats(chart) {
  const c = countNoteTypes(chart?.notes);
  const parts = [`Tap ${c.taps}`, `Hold ${c.holds}`, `Side ${c.sides}`];
  if (c.sideHolds) parts.push(`SideHold ${c.sideHolds}`);
  if (c.catches) parts.push(`Catch ${c.catches}`);
  if (c.criticals) parts.push(`Crit ${c.criticals}`);
  return `音符 ${c.total} (${parts.join(' / ')})`;
}
