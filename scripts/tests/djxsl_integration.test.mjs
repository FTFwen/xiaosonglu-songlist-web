import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import vm from 'node:vm';

import {
  SCHEMA_VERSION,
  DIFFICULTIES,
  NOTE_TYPES,
  normalizeChart,
  validateChart,
  countNoteTypes,
  computeChartDensity,
  canonicalSongKeyOf,
  loadChartManifest,
  resolveAudioUrl,
} from '../../djxsl/js/chart-schema.js';
import { AudioPreloader, OffsetCalibrator } from '../../djxsl/js/audio-preloader.js';
import { DJMaxGameEngine } from '../../djxsl/js/game-engine.js';
import { ChartEditor } from '../../djxsl/js/chart-editor.js';
import {
  DAN_TIERS,
  getDanTier,
  checkRankedEligibility,
  computeRankedDelta,
  computeB20SkillSummary,
  recommendChallengeCharts,
} from '../../djxsl/js/dan-rating.js';
import {
  DJXSLArchiveStore,
  FAVORITES_KEY,
  FAV_CURRENT_KEY,
  FAV_LAST_ACK_KEY,
  DJXSL_PROFILE_KEY,
  buildScoreKey,
  normalizeFavoriteMap as archiveNormalizeFavoriteMap,
  favoriteMapSignature as archiveFavoriteMapSignature,
  mergeScoreRecords,
} from '../../djxsl/js/archive-store.js';
import { onRequestGet as favGet, onRequestPut as favPut } from '../../functions/api/fav/[name].js';
import {
  onRequestGet as lbGet,
  onRequestPut as lbPut,
  onRequestOptions as lbOptions,
} from '../../functions/api/djxsl/leaderboard.js';
import { createTestBucket } from './_test-r2.mjs';

const root = new URL('../../', import.meta.url);

function sourceBetween(source, startText, endText) {
  const normalized = source.replace(/\r\n/g, '\n');
  const start = normalized.indexOf(startText.replace(/\r\n/g, '\n'));
  assert.notEqual(start, -1, `missing source marker: ${startText}`);
  const end = normalized.indexOf(endText.replace(/\r\n/g, '\n'), start);
  assert.notEqual(end, -1, `missing source marker: ${endText}`);
  return normalized.slice(start, end);
}

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    getItem(k) {
      return data.has(k) ? data.get(k) : null;
    },
    setItem(k, v) {
      data.set(String(k), String(v));
    },
    removeItem(k) {
      data.delete(String(k));
    },
    clear() {
      data.clear();
    },
  };
}

function createMockEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return true;
      for (const fn of [...set]) fn(event);
      return !event.defaultPrevented;
    },
  };
}

function createMockCanvas() {
  const target = createMockEventTarget();
  const ctx = {
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    rect() {},
    roundRect() {},
    closePath() {},
    fill() {},
    stroke() {},
    save() {},
    restore() {},
    clip() {},
    translate() {},
    scale() {},
    rotate() {},
    fillText() {},
    strokeText() {},
    measureText: (t) => ({ width: String(t || '').length * 8 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return {
    width: 960,
    height: 640,
    parentElement: {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 640 }),
    },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 640 }),
    getContext: () => ctx,
    setPointerCapture() {},
    ...target,
  };
}

async function withPatchedGlobals(patches, fn) {
  const saved = new Map();
  for (const [key, value] of Object.entries(patches)) {
    const desc = Object.getOwnPropertyDescriptor(globalThis, key);
    saved.set(key, desc);
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  try {
    return await fn();
  } finally {
    for (const [key, desc] of saved.entries()) {
      if (desc) {
        Object.defineProperty(globalThis, key, desc);
      } else {
        delete globalThis[key];
      }
    }
  }
}

function createMockAudioElement() {
  let src = '';
  return {
    get src() { return src; },
    set src(v) { src = String(v || ''); },
    removeAttribute(attr) { if (attr === 'src') src = ''; },
    load() {},
    paused: true,
    ended: false,
    currentTime: 0,
    playCalls: 0,
    play() {
      this.playCalls += 1;
      this.paused = false;
      this.ended = false;
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
    },
  };
}

function createFakeAudioCtx({ decodeShouldFail = false, sampleRate = 44100 } = {}) {
  let nowSec = 0;
  return {
    state: 'running',
    sampleRate,
    destination: {},
    get currentTime() { return nowSec; },
    set currentTime(v) { nowSec = v; },
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
    createBuffer: (ch, len, sr) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
      duration: len / sr,
      getChannelData: () => new Float32Array(len),
    }),
    createBufferSource: () => ({
      buffer: null,
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
    }),
    createBiquadFilter: () => ({
      type: 'bandpass',
      frequency: { setValueAtTime() {} },
      Q: { setValueAtTime() {} },
      connect() {},
    }),
    createGain: () => ({
      gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
    }),
    createOscillator: () => ({
      type: 'sine',
      frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
      connect() {},
      disconnect() {},
      start() {},
      stop() {},
    }),
    async decodeAudioData(buf) {
      if (decodeShouldFail) throw new Error('decode failed');
      return { duration: 120, byteLength: buf.byteLength };
    },
  };
}

// =============================================================================
// 1. 39 张多难度谱面与清单 v2 校验
// =============================================================================

test('v0.3 manifest lists 39 valid schemaVersion=2 charts (12 songs, 4B/6B, 4 diffs, 4 handcrafted SC, 0 mines)', async () => {
  assert.equal(SCHEMA_VERSION, 2);
  assert.deepEqual([...DIFFICULTIES], ['NORMAL', 'HARD', 'MAXIMUM', 'SC']);
  assert.deepEqual([...NOTE_TYPES], ['tap', 'hold', 'side', 'side_hold', 'catch', 'critical']);

  const manifest = JSON.parse(await readFile(new URL('djxsl/charts/index.json', root), 'utf8'));
  const audioIndex = JSON.parse(await readFile(new URL('data/xiaosonglu/audio_index.json', root), 'utf8'));
  const audioMap = audioIndex.audios || {};

  assert.equal(manifest.schemaVersion, 2);
  assert.ok(Array.isArray(manifest.charts));
  assert.equal(manifest.charts.length, 39);

  const songIds = new Set();
  const modes = new Set();
  const diffs = new Set();
  const handcraftedSc = [];

  for (const meta of manifest.charts) {
    const fileUrl = new URL(`djxsl/${meta.path}`, root);
    assert.ok(existsSync(fileUrl), `missing chart file: ${meta.path}`);

    const rawChart = JSON.parse(await readFile(fileUrl, 'utf8'));
    assert.ok(
      (rawChart.notes || []).every((n) => String(n?.type || '').toLowerCase() !== 'mine'),
      `chart ${meta.id} must contain zero mine notes`
    );

    const normalized = normalizeChart(rawChart);
    const errors = validateChart(normalized);
    assert.deepEqual(errors, [], `chart ${meta.id} validation errors: ${errors.join('; ')}`);

    const counts = countNoteTypes(normalized.notes);
    assert.equal(Object.prototype.hasOwnProperty.call(counts, 'mines'), false, 'countNoteTypes must not expose mines');
    assert.equal(Object.prototype.hasOwnProperty.call(counts, 'playableTotal'), false, 'countNoteTypes must not expose playableTotal');
    const sumSix = counts.taps + counts.holds + counts.sides + counts.sideHolds + counts.catches + counts.criticals;
    assert.equal(sumSix, counts.total, `6-type sum mismatch for ${meta.id}`);
    assert.equal(meta.noteCount, counts.total, `noteCount mismatch for ${meta.id}`);
    assert.equal(meta.counts.taps, counts.taps, `taps mismatch for ${meta.id}`);
    assert.equal(meta.counts.holds, counts.holds, `holds mismatch for ${meta.id}`);
    assert.equal(meta.counts.sides, counts.sides, `sides mismatch for ${meta.id}`);
    assert.equal(meta.counts.sideHolds, counts.sideHolds, `sideHolds mismatch for ${meta.id}`);
    assert.equal(meta.counts.catches, counts.catches, `catches mismatch for ${meta.id}`);
    assert.equal(meta.counts.criticals, counts.criticals, `criticals mismatch for ${meta.id}`);
    assert.equal(Object.prototype.hasOwnProperty.call(meta.counts, 'mines'), false);

    const mappedAudio = audioMap[rawChart.songName] || audioMap[meta.rowKey] || audioMap[meta.songName];
    assert.ok(mappedAudio, `audioUrl mapping missing in audio_index.json for ${meta.songName}`);
    assert.equal(
      String(rawChart.audioUrl).split('?')[0],
      String(mappedAudio).split('?')[0],
      `chart audioUrl path mismatch for ${meta.id}`
    );

    const density = computeChartDensity(normalized, 36);
    assert.equal(density.bins.length, 36);
    assert.ok(density.durationSec > 0 && density.avgNps > 0 && density.peakNps >= density.avgNps);
    assert.ok(canonicalSongKeyOf(meta).length > 0);

    songIds.add(meta.songId);
    modes.add(meta.mode);
    diffs.add(meta.difficulty);
    if (meta.handcrafted) handcraftedSc.push(meta.id);
  }

  assert.equal(songIds.size, 12, 'manifest must cover 12 eligible songs');
  assert.deepEqual([...modes].sort(), ['4B', '6B']);
  assert.deepEqual([...diffs].sort(), ['HARD', 'MAXIMUM', 'NORMAL', 'SC']);
  assert.deepEqual(
    handcraftedSc.sort(),
    [
      'sc-216-aishite-6b',
      'sc-437-yoru-ni-kakeru-4b',
      'sc-437-yoru-ni-kakeru-6b',
      'sc-460-seiza-ni-naretara-4b',
    ]
  );

  // 验证遗留 type: 'mine' 在 normalizeChart 中被直接丢弃，不误转为 tap
  const dropped = normalizeChart({
    id: 'legacy-mine-check',
    songId: 0,
    mode: '4B',
    durationMs: 5000,
    notes: [
      { id: 't1', timeMs: 1000, lane: 0, type: 'tap' },
      { id: 'm1', timeMs: 1500, lane: 1, type: 'mine' },
      { id: 'c1', timeMs: 2000, lane: 2, type: 'catch' },
      { id: 'sh1', timeMs: 2500, lane: 'L', type: 'side_hold', endMs: 3200 },
      { id: 'cr1', timeMs: 3500, lane: 3, type: 'critical' },
    ],
  });
  assert.equal(dropped.notes.length, 4, 'legacy mine note must be dropped by normalizeChart');
  assert.deepEqual(dropped.notes.map((n) => n.type), ['tap', 'catch', 'side_hold', 'critical']);

  // 验证 loadChartManifest 正常建索引
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => manifest,
  });
  await withPatchedGlobals({ fetch: fakeFetch }, async () => {
    const loaded = await loadChartManifest('charts/index.json');
    assert.equal(loaded.charts.length, 39);
    assert.ok(loaded.bySongId.get(437)?.length >= 6);
    assert.ok(loaded.bySongKey.get('夜に駆ける')?.length >= 6);
  });
});

// =============================================================================
// 2. AudioPreloader & OffsetCalibrator 行为单测
// =============================================================================

test('AudioPreloader streams chunks, reports downloading->decoding->ready, deduplicates inflight, evicts LRU, and falls back to blobUrl on decode failure', async () => {
  let fetchCalls = 0;
  const createdUrls = [];
  const revokedUrls = [];
  let blobSeq = 0;
  const OriginalURL = globalThis.URL;

  const mockURL = Object.assign(function URLWrapper(u, b) { return new OriginalURL(u, b); }, {
    createObjectURL: () => {
      const url = `blob:mock-${++blobSeq}`;
      createdUrls.push(url);
      return url;
    },
    revokeObjectURL: (url) => {
      revokedUrls.push(url);
    },
  });

  const makeStreamResponse = (bytes, chunkSize = 4) => {
    let offset = 0;
    return {
      ok: true,
      status: 200,
      headers: {
        get: (h) => {
          const k = String(h).toLowerCase();
          if (k === 'content-type') return 'audio/mp4; codecs=mp4a.40.2';
          if (k === 'content-length') return String(bytes.byteLength);
          return null;
        },
      },
      body: {
        getReader: () => ({
          async read() {
            await Promise.resolve();
            if (offset >= bytes.byteLength) return { done: true, value: undefined };
            const end = Math.min(bytes.byteLength, offset + chunkSize);
            const slice = bytes.slice(offset, end);
            offset = end;
            return { done: false, value: slice };
          },
          async cancel() {},
        }),
      },
    };
  };

  const sampleBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const mockFetch = async () => {
    fetchCalls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return makeStreamResponse(sampleBytes, 4);
  };

  await withPatchedGlobals({ fetch: mockFetch, URL: mockURL }, async () => {
    const preloader = new AudioPreloader({ maxEntries: 2 });
    const ctxOk = createFakeAudioCtx({ decodeShouldFail: false });
    const phasesA = [];
    const phasesB = [];

    const [resA, resB] = await Promise.all([
      preloader.preload('assets/audio/a.m4a', { audioCtx: ctxOk, onProgress: (p) => phasesA.push(p.phase) }),
      preloader.preload('assets/audio/a.m4a', { audioCtx: ctxOk, onProgress: (p) => phasesB.push(p.phase) }),
    ]);

    assert.equal(fetchCalls, 1, 'concurrent preloads must deduplicate to a single fetch');
    assert.equal(resA.byteLength, sampleBytes.byteLength);
    assert.equal(resA.blobUrl, resB.blobUrl);
    assert.ok(resA.audioBuffer && resA.audioBuffer.byteLength === sampleBytes.byteLength);
    assert.equal(resA.mime, 'audio/mp4');
    assert.ok(phasesA.includes('downloading'));
    assert.ok(phasesA.includes('decoding'));
    assert.equal(phasesA[phasesA.length - 1], 'ready');
    assert.ok(phasesA.indexOf('downloading') < phasesA.indexOf('decoding'));
    assert.ok(phasesA.indexOf('decoding') < phasesA.indexOf('ready'));
    assert.equal(phasesB[phasesB.length - 1], 'ready');

    const resBFile = await preloader.preload('assets/audio/b.m4a', { audioCtx: ctxOk });
    assert.equal(preloader.isCached('assets/audio/a.m4a'), true);
    assert.ok(preloader.getCached('assets/audio/a.m4a'));

    const ctxFail = createFakeAudioCtx({ decodeShouldFail: true });
    const resC = await preloader.preload('assets/audio/c.m4a', { audioCtx: ctxFail });
    assert.equal(resC.audioBuffer, null, 'decode failure must keep audioBuffer null');
    assert.ok(resC.blobUrl.startsWith('blob:mock-'), 'decode failure must preserve local blobUrl');
    assert.equal(preloader.isCached('assets/audio/a.m4a'), true);
    assert.equal(preloader.isCached('assets/audio/b.m4a'), false, 'b.m4a should be evicted as LRU');
    assert.ok(revokedUrls.includes(resBFile.blobUrl), 'evicted entry must revokeObjectURL');

    preloader.dispose();
    assert.equal(revokedUrls.length, createdUrls.length, 'dispose must revoke all remaining blobUrls');
  });
});

test('OffsetCalibrator trims extremes and recommends offset rounded to 5ms steps', () => {
  const fakeCtx = createFakeAudioCtx();
  const cal = new OffsetCalibrator({ bpm: 120, countInBeats: 4, sampleBeats: 8 });
  try {
    cal.start({ audioCtx: fakeCtx });
    const diffsMs = [-240, 20, 20, 25, 20, 25, 25, 230];
    for (let i = 0; i < diffsMs.length; i += 1) {
      fakeCtx.currentTime = cal.beatTimesSec[cal.countInBeats + i] + diffsMs[i] / 1000;
      const sample = cal.tap();
      assert.ok(sample, `expected sample for beat ${i}`);
    }
    const rec = cal.computeRecommendation();
    assert.equal(rec.sampleCount, 8);
    assert.equal(rec.usedCount, 6, 'should drop min and max outliers');
    assert.equal(rec.offsetMs % 5, 0, 'recommended offset must align to 5ms step');
    assert.equal(rec.offsetMs, 25);
  } finally {
    cal.stop();
  }
});

// =============================================================================
// 3. DJMaxGameEngine 核心机制不变量（含 v0.3 catch / side_hold / critical & 编辑器）
// =============================================================================

test('DJMaxGameEngine preserves v0.2 invariants and implements catch, side_hold, and critical mechanics cleanly', async () => {
  const docTarget = createMockEventTarget();
  let openDialog = false;
  const mockDoc = {
    hidden: false,
    querySelector: (sel) => (sel === 'dialog[open]' && openDialog ? {} : null),
    ...docTarget,
  };
  const winTarget = createMockEventTarget();
  const mockWin = {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    ...winTarget,
  };
  let rafSeq = 1;
  const fakeAudioCtx = createFakeAudioCtx();
  mockWin.AudioContext = function MockAudioContext() { return fakeAudioCtx; };

  await withPatchedGlobals(
    {
      window: mockWin,
      document: mockDoc,
      requestAnimationFrame: () => ++rafSeq,
      cancelAnimationFrame: () => {},
    },
    async () => {
      const canvas = createMockCanvas();
      const fallbackAudio = createMockAudioElement();
      const preloader = {
        getCached: () => null,
        preload: async () => ({
          resolvedUrl: '../assets/audio/song-a.m4a',
          audioBuffer: { duration: 100 },
          blobUrl: 'blob:song-a',
          byteLength: 1024,
          mime: 'audio/mp4',
        }),
        dispose() {},
      };

      const engine = new DJMaxGameEngine({ canvas, audioElement: fallbackAudio, preloader });

      const chartA = normalizeChart({
        id: 'c-a',
        songId: 1,
        songName: 'A',
        audioUrl: 'assets/audio/song-a.m4a',
        mode: '4B',
        durationMs: 6000,
        notes: [
          { id: 'h1', timeMs: 2000, lane: 1, type: 'hold', endMs: 3000 },
          { id: 't1', timeMs: 4200, lane: 0, type: 'tap' },
          { id: 's1', timeMs: 5000, lane: 'L', type: 'side' },
        ],
      });

      // 3a. setChart 切歌立即清空旧 audioBuffer / loadedBlobUrl
      engine.setChart(chartA, { resolvedUrl: resolveAudioUrl(chartA.audioUrl), audioBuffer: { duration: 100 }, blobUrl: 'blob:song-a' });
      assert.ok(engine.audioBuffer);
      assert.equal(engine.loadedBlobUrl, 'blob:song-a');
      engine.setChart(normalizeChart({ id: 'c-b', songId: 2, songName: 'B', audioUrl: 'assets/audio/song-b.m4a', mode: '4B', durationMs: 6000, notes: [] }));
      assert.equal(engine.audioBuffer, null);
      assert.equal(engine.loadedBlobUrl, '');
      assert.equal(fallbackAudio.src, '');

      // 3b. Hold 彻底无尾判 + 实时时钟
      engine.setChart(chartA, { resolvedUrl: resolveAudioUrl(chartA.audioUrl), audioBuffer: { duration: 100 }, blobUrl: 'blob:song-a' });
      assert.equal(engine.totalUnits, 3);
      engine.ensureAudioContext();
      engine.running = true;
      engine.paused = false;
      engine.audioStarted = true;
      engine.startSongMs = 2000;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0;
      engine.currentSongMs = 9999;

      engine.handleLanePress(1);
      assert.equal(engine.judgedUnits, 1);
      assert.equal(engine.counts.j100, 1);
      assert.equal(engine.counts.brk, 0);
      engine.handleLaneRelease(1);
      assert.equal(engine.judgedUnits, 1);
      assert.equal(engine.counts.brk, 0);

      engine.prepareNoteStates(0);
      engine.ensureAudioContext();
      engine.running = true;
      engine.audioStarted = true;
      engine.startSongMs = 2000;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress(1);
      engine.currentSongMs = 3300;
      engine.updateGameplay(0.016);
      assert.equal(engine.judgedUnits, 1);
      assert.equal(engine.counts.brk, 0);

      engine.prepareNoteStates(0);
      engine.running = true;
      engine.audioStarted = true;
      engine.currentSongMs = 2200;
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1);
      engine.currentSongMs = 3300;
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1);

      // 3c. dialog[open] 与输入框按键守卫
      engine.running = true;
      engine.paused = false;
      openDialog = true;
      let prevented = false;
      winTarget.dispatchEvent({ type: 'keydown', code: 'Escape', target: { tagName: 'BODY' }, preventDefault() { prevented = true; } });
      assert.equal(engine.paused, false);
      assert.equal(prevented, false);
      openDialog = false;
      winTarget.dispatchEvent({ type: 'keydown', code: 'KeyD', target: { tagName: 'INPUT' }, preventDefault() { prevented = true; } });
      assert.equal(prevented, false);

      // 3d. v0.3 catch（滑键/接音）：提前按住滑入自动命中 MAX 100%，漏过 +95ms 判 BREAK
      const catchChart = normalizeChart({
        id: 'c-catch',
        songId: 0,
        mode: '4B',
        durationMs: 6000,
        notes: [
          { id: 'c1', timeMs: 1000, lane: 0, type: 'catch' },
          { id: 'c2', timeMs: 2000, lane: 1, type: 'catch' },
        ],
      });
      engine.setChart(catchChart);
      engine.running = true;
      engine.audioStarted = true;
      engine.lanePressed.add(0);
      engine.currentSongMs = 980; // [1000 - 45, 1000 + 65]
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.j100, 1, 'holding lane into catch window must auto-hit MAX 100%');
      assert.equal(engine.combo, 1);
      assert.equal(engine.counts.brk, 0);
      engine.lanePressed.clear();
      engine.currentSongMs = 2110; // > 2000 + 95
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1, 'unhit catch past +95ms must judge BREAK');
      assert.equal(engine.combo, 0);

      // 3e. v0.3 side_hold（侧轨飞翼长按）：无尾判；漏按计 SIDE MISS 但 Combo 不断
      const sideHoldChart = normalizeChart({
        id: 'c-sh',
        songId: 0,
        mode: '4B',
        durationMs: 6000,
        notes: [
          { id: 't0', timeMs: 500, lane: 0, type: 'tap' },
          { id: 'sh1', timeMs: 1500, lane: 'L', type: 'side_hold', endMs: 2500 },
          { id: 'sh2', timeMs: 3500, lane: 'R', type: 'side_hold', endMs: 4200 },
        ],
      });
      engine.setChart(sideHoldChart);
      assert.equal(engine.totalUnits, 3);
      engine.ensureAudioContext();
      engine.running = true;
      engine.audioStarted = true;
      engine.startSongMs = 500;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress(0); // combo = 1
      assert.equal(engine.combo, 1);
      engine.startSongMs = 1500;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress('L'); // combo = 2, holding side_hold L
      assert.equal(engine.judgedUnits, 2);
      assert.equal(engine.combo, 2);
      engine.handleLaneRelease('L'); // 提前松手零尾判
      assert.equal(engine.judgedUnits, 2);
      assert.equal(engine.counts.brk, 0);
      assert.equal(engine.combo, 2);
      engine.currentSongMs = 3700; // sh2(3500) 完全漏过 +200ms -> SIDE MISS 不断 Combo
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.sideMiss, 1);
      assert.equal(engine.counts.brk, 0);
      assert.equal(engine.combo, 2, 'missed side_hold must preserve Combo');

      // 3f. v0.3 critical（黄金重音）：±48ms 内判 CRITICAL! / MAX 100% 且 Fever 充能 2.2x
      const critChart = normalizeChart({
        id: 'c-crit',
        songId: 0,
        mode: '4B',
        durationMs: 6000,
        notes: [
          { id: 'cr1', timeMs: 1000, lane: 2, type: 'critical' },
          { id: 'tp1', timeMs: 2000, lane: 2, type: 'tap' },
        ],
      });
      engine.setChart(critChart);
      engine.ensureAudioContext();
      engine.running = true;
      engine.audioStarted = true;
      engine.startSongMs = 1042; // +42ms：普通 Tap 为 MAX 90%，Critical 仍为 CRITICAL! / MAX 100%
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress(2);
      assert.equal(engine.counts.j100, 1, 'critical at +42ms must judge MAX 100%');
      assert.equal(engine.judgePop?.text, 'CRITICAL!');
      const critFever = engine.feverGauge;
      engine.startSongMs = 2000;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress(2);
      const tapFeverDelta = engine.feverGauge - critFever;
      assert.ok(
        Math.abs(critFever / tapFeverDelta - 2.2) < 0.01,
        `critical fever gain (${critFever}) must be 2.2x normal tap (${tapFeverDelta})`
      );

      // 3g. ChartEditor.setPlaceNoteType 拒绝 mine 并回退 tap
      const editor = new ChartEditor({ canvas: createMockCanvas() });
      editor.setPlaceNoteType('catch');
      assert.equal(editor.placeNoteType, 'catch');
      editor.setPlaceNoteType('critical');
      assert.equal(editor.placeNoteType, 'critical');
      editor.setPlaceNoteType('mine');
      assert.equal(editor.placeNoteType, 'tap', 'setPlaceNoteType("mine") must fall back to "tap"');
      editor.setPlaceNoteType('tap');
      assert.equal(editor.placeNoteType, 'tap');

      // 3h. 预加载失败时中止开局，绝不赋远端 URL 给 fallbackAudio.src
      const failingEngine = new DJMaxGameEngine({
        canvas: createMockCanvas(),
        audioElement: fallbackAudio,
        preloader: { getCached: () => null, preload: async () => { throw new Error('network down'); }, dispose() {} },
      });
      failingEngine.setChart(normalizeChart({ id: 'c-remote', songId: 99, songName: 'Remote', audioUrl: 'https://cdn.example.com/remote.m4a', mode: '4B', durationMs: 5000, notes: [] }));
      assert.equal(await failingEngine.start(0), false);
      assert.equal(failingEngine.running, false);
      assert.equal(fallbackAudio.src, '');
      failingEngine.destroy();

      // 3i. 本地 Blob <audio> 曲末 ended 收尾段 & 静音谱面推进至 finishSong()
      const blobAudio = createMockAudioElement();
      const blobFinishes = [];
      const blobEngine = new DJMaxGameEngine({
        canvas: createMockCanvas(),
        audioElement: blobAudio,
        preloader: {
          getCached: () => ({ resolvedUrl: '../assets/audio/blob-only.m4a', audioBuffer: null, blobUrl: 'blob:local-only', byteLength: 2048, mime: 'audio/mp4' }),
          preload: async () => ({ resolvedUrl: '../assets/audio/blob-only.m4a', audioBuffer: null, blobUrl: 'blob:local-only', byteLength: 2048, mime: 'audio/mp4' }),
          dispose() {},
        },
        onFinish: (r) => blobFinishes.push(r),
      });
      blobEngine.setChart(normalizeChart({ id: 'c-blob', songId: 77, songName: 'BlobSong', audioUrl: 'assets/audio/blob-only.m4a', mode: '4B', durationMs: 4000, notes: [] }));
      assert.equal(await blobEngine.start(0), true);
      blobEngine.useFallbackAudio = true;
      blobEngine.beginAudioAt(3900);
      blobAudio.currentTime = 3.95;
      blobAudio.paused = true;
      blobAudio.ended = true;
      blobEngine._fallbackBasePerfMs = performance.now() - 1500;
      blobEngine.currentSongMs = blobEngine.getClockMs();
      blobEngine.updateGameplay(0.016);
      assert.equal(blobFinishes.length, 1);
      assert.equal(blobFinishes[0].isFullPlay, true);
      blobEngine.destroy();

      const silentFinishes = [];
      const silentEngine = new DJMaxGameEngine({
        canvas: createMockCanvas(),
        audioElement: null,
        preloader: { getCached: () => null, preload: async () => null, dispose() {} },
        onFinish: (r) => silentFinishes.push(r),
      });
      silentEngine.setChart(normalizeChart({ id: 'c-silent', songId: 0, songName: 'SilentChart', audioUrl: '', mode: '4B', durationMs: 3000, notes: [] }));
      assert.equal(await silentEngine.start(0), true);
      fakeAudioCtx.currentTime = 0;
      silentEngine.beginAudioAt(0);
      fakeAudioCtx.currentTime = 4.5;
      silentEngine.currentSongMs = silentEngine.getClockMs();
      silentEngine.updateGameplay(0.016);
      assert.equal(silentFinishes.length, 1);
      silentEngine.destroy();

      engine.destroy();
    }
  );
});

// =============================================================================
// 4. 段位分算法、世界/单曲排行榜 API 与 DJXSLArchiveStore v0.3 联调
// =============================================================================

test('dan-rating, /api/djxsl/leaderboard, /api/fav/[name], DJXSLArchiveStore, and main-site bridge stay in exact sync', async () => {
  // 4a. 段位分算法与排位资格单测
  assert.equal(DAN_TIERS.length, 24);
  assert.equal(getDanTier(0).title, '新芽 III');
  assert.equal(getDanTier(6250).title, '皆传 · 枼绿神域');
  assert.equal(getDanTier(9999).title, '皆传 · 枼绿神域');

  const easyCheck = checkRankedEligibility({ currentRp: 2200, chart: { level: 5, constant: 5.5 } });
  assert.equal(easyCheck.eligible, false);
  assert.equal(easyCheck.reason, 'too_easy');
  assert.equal(easyCheck.minRequiredLevel, 8);

  const passDelta = computeRankedDelta({
    currentRp: 2200,
    chart: { level: 10, constant: 10.6 },
    rate: 96.5,
    clearStatus: 'MAX COMBO',
  });
  assert.equal(passDelta.applied, true);
  assert.ok(passDelta.deltaRp >= 4 && passDelta.deltaRp <= 95);

  const failHigh = computeRankedDelta({
    currentRp: 2200,
    chart: { level: 10, constant: 10.0 },
    rate: 80.0,
    clearStatus: 'CLEAR',
  });
  const failSprout = computeRankedDelta({
    currentRp: 500, // 青叶（无减半）对照
    chart: { level: 5, constant: 5.0 },
    rate: 76.0,
    clearStatus: 'CLEAR',
  });
  const failSproutProtected = computeRankedDelta({
    currentRp: 150, // 新芽 II（扣分减半）
    chart: { level: 3, constant: 3.8 },
    rate: 74.5,
    clearStatus: 'CLEAR',
  });
  assert.ok(failHigh.deltaRp <= -5 && failHigh.deltaRp >= -55);
  assert.ok(failSprout.deltaRp <= -5);
  assert.ok(Math.abs(failSproutProtected.deltaRp) < Math.abs(failSprout.deltaRp), 'sprout tier loss should be halved');

  assert.equal(computeRankedDelta({ currentRp: 1000, chart: { level: 8, constant: 8.5 }, rate: 98, rankedEnabled: false }).reason, 'disabled_by_player');
  assert.equal(computeRankedDelta({ currentRp: 1000, chart: { level: 8, constant: 8.5 }, rate: 98, rankedEnabled: false }).deltaRp, 0);
  assert.equal(computeRankedDelta({ currentRp: 2200, chart: { level: 5, constant: 5.5 }, rate: 99 }).reason, 'too_easy');
  assert.equal(computeRankedDelta({ currentRp: 2200, chart: { level: 5, constant: 5.5 }, rate: 99 }).deltaRp, 0);
  assert.equal(computeRankedDelta({ currentRp: 1000, chart: { level: 8, constant: 8.5 }, rate: 99, isOfficialChart: false }).reason, 'unofficial_chart');
  assert.equal(computeRankedDelta({ currentRp: 1000, chart: { level: 8, constant: 8.5 }, rate: 99, isOfficialChart: false }).deltaRp, 0);

  const manifestCharts = JSON.parse(await readFile(new URL('djxsl/charts/index.json', root), 'utf8')).charts;
  const b20 = computeB20SkillSummary(
    [
      { key: 'k1', chartId: 'sc-437-yoru-ni-kakeru-6b', mode: '6B', difficulty: 'SC', level: 15, bestScore: 980000, bestRate: 98.0, bestGrade: 'S', clearStatus: 'MAX COMBO' },
      { key: 'k2', chartId: 'gen-437-4b-normal', mode: '4B', difficulty: 'NORMAL', level: 6, bestScore: 995000, bestRate: 99.5, bestGrade: 'S', clearStatus: 'PERFECT PLAY' },
    ],
    manifestCharts
  );
  assert.equal(b20.totalPlayedCharts, 2);
  assert.equal(b20.clearedCharts, 2);
  assert.equal(b20.maxComboCharts, 2);
  assert.equal(b20.perfectCharts, 1);
  assert.ok(b20.b20Avg > 0 && b20.bestEntries[0].skillRating >= b20.bestEntries[1].skillRating);

  const recs = recommendChallengeCharts(2200, manifestCharts, [], 4);
  assert.equal(recs.length, 4);
  assert.ok(recs.every((r) => r.eligibility.eligible));

  // 4b. 载入主站真实 shared.js + app.js 逻辑进行签名与桥接校验（兼容 \r\n 与 \n）
  const sharedSrc = await readFile(new URL('js/shared.js', root), 'utf8');
  const appSrc = await readFile(new URL('js/app.js', root), 'utf8');
  const mainLangHelpers = sourceBetween(sharedSrc, 'const LANGUAGE_TAG_ALIASES', 'function splitLanguageTags');
  const mainNormalize = sourceBetween(appSrc, 'function normalizeFavoriteMap', 'function hydrateFavoriteList');
  const mainSignature = sourceBetween(appSrc, 'function favoriteMapSignature', 'function favoriteMapCount');
  const mainClear = sourceBetween(appSrc, 'async function clearFavorites', 'function validateFavoriteArchiveName');
  const mainArchiveBridge = sourceBetween(appSrc, "if (typeof window !== 'undefined') {\n  const sortDjxslScores", 'function hasUnsyncedFavoriteChanges');

  const mainCtx = {
    window: { confirm: () => true },
    state: { favoritesMap: {}, favoriteList: [] },
    showToast() {},
    syncFavoriteViews() {},
    async saveFavorites() {},
  };
  vm.runInNewContext(
    `${mainLangHelpers}\n${mainNormalize}\n${mainSignature}\n${mainClear}\n${mainArchiveBridge}\n` +
      'this.normalizeFavoriteMap = normalizeFavoriteMap;\n' +
      'this.favoriteMapSignature = favoriteMapSignature;\n' +
      'this.clearFavorites = clearFavorites;\n',
    mainCtx
  );

  // 4c. 共享内存 R2 挂载真实 /api/fav/[name].js 与 /api/djxsl/leaderboard
  const bucket = createTestBucket();
  let injectFavConflictOnce = false;
  const routeFetch = async (url, init = {}) => {
    const parsed = new URL(url, 'https://example.test');
    const method = (init.method || 'GET').toUpperCase();

    if (parsed.pathname === '/api/djxsl/leaderboard') {
      const ctx = {
        env: { xsl_buttons: bucket },
        request: new Request(parsed.toString(), { method, headers: init.headers || {}, body: init.body }),
      };
      if (method === 'OPTIONS') return lbOptions();
      if (method === 'PUT') return lbPut(ctx);
      return lbGet(ctx);
    }

    const encodedName = parsed.pathname.replace(/^\/api\/fav\//, '');
    const ctx = {
      env: { xsl_buttons: bucket },
      params: { name: encodedName },
      request: new Request(parsed.toString(), { method, headers: init.headers || {}, body: init.body }),
    };
    if (method === 'PUT') {
      if (injectFavConflictOnce) {
        injectFavConflictOnce = false;
        const curRaw = await bucket.get(`fav/${decodeURIComponent(encodedName)}`);
        const curData = JSON.parse(await curRaw.text());
        curData.songs['name:并发设备收藏'] = {
          song_id: 202,
          row_key: '并发设备收藏',
          song_name: '并发设备收藏',
          display_song_name: '并发设备收藏',
          language: '中文',
          sing_count: 1,
        };
        await bucket.put(`fav/${decodeURIComponent(encodedName)}`, JSON.stringify(curData));
      }
      return favPut(ctx);
    }
    return favGet(ctx);
  };

  // 验证 OPTIONS 预检允许 x-djxsl-visitor
  const optRes = await routeFetch('https://example.test/api/djxsl/leaderboard', { method: 'OPTIONS' });
  assert.equal(optRes.status, 204);
  assert.match(optRes.headers.get('access-control-allow-headers') || '', /x-djxsl-visitor/i);

  const storage = createMemoryStorage();
  const store = new DJXSLArchiveStore({ storage, fetchImpl: routeFetch, maxConflictRetries: 3 });

  const chart437Nm = manifestCharts.find((c) => c.id === 'gen-437-4b-normal');
  const chart437Sc = manifestCharts.find((c) => c.id === 'sc-437-yoru-ni-kakeru-4b');
  const chart460Hd = manifestCharts.find((c) => c.id === 'gen-460-4b-hard');
  const scoreKey437 = buildScoreKey(chart437Nm);

  store.writeFavoritesMap({
    'name:混合语种曲': {
      song_id: 101,
      row_key: '混合语种曲',
      song_name: '混合语种曲',
      display_song_name: '混合语种曲',
      language: '日语 / 英语',
      type: '流行 / 动画、流行',
      sing_count: 1,
    },
    'djxsl:meta:prefs': { speed: 3.1, note: 'keep-without-key' },
  });

  await store.createNewArchive('QA存档v3');

  // isFullPlay: false 不写分
  const partial = await store.recordPlayResult(chart437Nm, { isFullPlay: false, score: 999999, rate: 99.99, grade: 'S', maxCombo: 500, status: 'PERFECT PLAY' });
  assert.equal(partial.saved, false);

  // 正常排位游玩并上报世界榜与单曲榜
  const r1 = await store.recordPlayResult(chart437Nm, { isFullPlay: true, score: 960000, rate: 96.0, grade: 'A', maxCombo: 500, status: 'CLEAR' });
  assert.equal(r1.synced, true);
  assert.equal(r1.leaderboardSynced, true);
  assert.equal(r1.worldRank, 1);
  assert.equal(r1.chartRank, 1);
  assert.ok(r1.danUpdate.applied && r1.danUpdate.deltaRp > 0);

  // 409 并发冲突后重试：playCount 严格 1 -> 2，保留远程新增收藏，保留最高分 960000
  injectFavConflictOnce = true;
  const r2 = await store.recordPlayResult(chart437Nm, { isFullPlay: true, score: 910000, rate: 91.0, grade: 'A', maxCombo: 300, status: 'CLEAR' });
  assert.equal(r2.synced, true);
  assert.equal(r2.attempts, 2);
  assert.equal(r2.record.bestScore, 960000);
  assert.equal(r2.record.playCount, 2);
  assert.ok(store.readFavoritesMap()['name:并发设备收藏']);

  // 再打一首高难曲与另一曲，验证个人次数榜 & 个人分数榜
  await store.recordPlayResult(chart437Sc, { isFullPlay: true, score: 920000, rate: 92.0, grade: 'A', maxCombo: 600, status: 'CLEAR' });
  await store.recordPlayResult(chart460Hd, { isFullPlay: true, score: 985000, rate: 98.5, grade: 'S', maxCombo: 900, status: 'MAX COMBO' });

  // 公开世界榜（不传 limit 测 clampInt(null)）绝不泄露 visitorHash
  const rawWorldRes = await routeFetch('https://example.test/api/djxsl/leaderboard?type=world', {
    headers: { 'x-djxsl-visitor': store.getOrCreateVisitorId() },
  });
  assert.equal(rawWorldRes.status, 200);
  const rawWorldText = await rawWorldRes.text();
  assert.equal(rawWorldText.includes('visitorHash'), false, 'world leaderboard must never leak visitorHash');
  const rawWorldJson = JSON.parse(rawWorldText);
  assert.equal(rawWorldJson.entries.length, 1);
  assert.equal(rawWorldJson.entries[0].isSelf, true);

  const worldLb = await store.fetchWorldDanLeaderboard();
  assert.equal(worldLb.ok, true);
  assert.equal(worldLb.selfRank, 1);
  assert.equal(worldLb.entries[0].isSelf, true);

  const chartLb = await store.fetchSongLeaderboard(chart437Nm.id);
  assert.equal(chartLb.ok, true);
  assert.equal(chartLb.selfRank, 1);
  assert.equal(chartLb.entries[0].bestScore, 960000);
  assert.equal(JSON.stringify(chartLb).includes('visitorHash'), false);

  // 防冒名保护：异访客尝试同名 PUT 必须返回 403 VISITOR_MISMATCH
  const spoofRes = await routeFetch('https://example.test/api/djxsl/leaderboard', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      'x-djxsl-visitor': 'attacker-visitor-id-1234567890',
    },
    body: JSON.stringify({
      archiveName: 'QA存档v3',
      danRp: 9999,
      chartId: chart437Nm.id,
      score: 1000000,
      rate: 100,
      grade: 'S',
      clearStatus: 'PERFECT PLAY',
    }),
  });
  assert.equal(spoofRes.status, 403);
  const spoofBody = await spoofRes.json();
  assert.equal(spoofBody.code, 'VISITOR_MISMATCH');

  // 个人次数榜：437 跨 2 个难度累计 3 次 > 460 的 1 次
  const playRanking = store.getPersonalPlayCountRanking();
  assert.equal(playRanking.length, 2);
  assert.equal(playRanking[0].songId, 437);
  assert.equal(playRanking[0].totalPlayCount, 3);
  assert.equal(playRanking[0].chartCount, 2);
  assert.equal(playRanking[1].songId, 460);
  assert.equal(playRanking[1].totalPlayCount, 1);

  // 个人分数榜过滤与排序
  assert.equal(store.getPersonalScoreRanking({ sortBy: 'score' })[0].bestScore, 985000);
  assert.equal(store.getPersonalScoreRanking({ sortBy: 'rate' })[0].bestRate, 98.5);
  assert.equal(store.getPersonalScoreRanking({ sortBy: 'potential' })[0].chartId, chart437Sc.id);
  assert.equal(store.getPersonalScoreRanking({ mode: '4B', difficulty: 'SC' }).length, 1);

  // 含 djxsl:profile:v1 与 djxsl:score:* 的签名与主站逐字节一致
  const localMap = store.readFavoritesMap();
  assert.ok(localMap[DJXSL_PROFILE_KEY]);
  assert.equal(
    archiveFavoriteMapSignature(localMap),
    mainCtx.favoriteMapSignature(localMap),
    'signature with djxsl:profile:v1 + scores must match byte-for-byte'
  );
  assert.equal(archiveNormalizeFavoriteMap(localMap)['name:混合语种曲'].language, '日文/英文');
  assert.equal(Object.prototype.hasOwnProperty.call(archiveNormalizeFavoriteMap(localMap)['djxsl:meta:prefs'], 'key'), false);

  // 主站 window.XSL_DJXSL_ARCHIVE 桥接（含 getDanProfile / getSongPlaySummary / 自制谱 songId:0 防串分）
  const customA = { id: 'custom-a', songId: 0, songName: '自制曲A', displaySongName: '自制曲A', mode: '4B', difficulty: 'NORMAL', level: 5 };
  const customB = { id: 'custom-b', songId: 0, songName: '自制曲B', displaySongName: '自制曲B', mode: '6B', difficulty: 'HARD', level: 8 };
  await store.recordPlayResult(customA, { isFullPlay: true, score: 800000, rate: 80, grade: 'B', maxCombo: 100, status: 'CLEAR' }, { isOfficialChart: false });
  await store.recordPlayResult(customB, { isFullPlay: true, score: 950000, rate: 95, grade: 'A', maxCombo: 200, status: 'CLEAR' }, { isOfficialChart: false });

  mainCtx.state.favoritesMap = store.readFavoritesMap();
  const bridge = mainCtx.window.XSL_DJXSL_ARCHIVE;
  assert.equal(store.getSongScores(0).length, 0);
  assert.equal(bridge.getSongScores(0).length, 0);
  assert.equal(bridge.getSongScores({ songId: 0, songName: '自制曲A' }).length, 1);
  assert.equal(bridge.getBestSongScore(customB, '6B')?.bestScore, 950000);
  assert.equal(bridge.getBestSongScore(customB, '4B'), null);

  const profileBridge = bridge.getDanProfile();
  assert.ok(profileBridge && profileBridge.danRp === store.getDanProfile().danRp);
  const summary437 = bridge.getSongPlaySummary({ song_id: 437, row_key: '夜に駆ける' });
  assert.ok(summary437);
  assert.equal(summary437.playCount, 3);
  assert.equal(summary437.bestScore, 960000);
  assert.ok(Array.from(summary437.modes).includes('4B'));

  // clearFavorites 保留所有 djxsl:*
  mainCtx.state.favoriteList = [{ song_name: '混合语种曲' }, { song_name: '并发设备收藏' }];
  await mainCtx.clearFavorites();
  const afterClearKeys = Object.keys(mainCtx.state.favoritesMap);
  assert.ok(afterClearKeys.includes(scoreKey437));
  assert.ok(afterClearKeys.includes(DJXSL_PROFILE_KEY));
  assert.ok(afterClearKeys.includes('djxsl:meta:prefs'));
  assert.equal(afterClearKeys.some((k) => k.startsWith('name:')), false);

  // 幂等合并与 localStorage 键校验
  const recA = store.getAllScores()[0];
  assert.equal(mergeScoreRecords(recA, { ...recA, bestScore: 100 }).bestScore, recA.bestScore);
  assert.ok(storage.getItem(FAV_CURRENT_KEY));
  assert.ok(storage.getItem(FAV_LAST_ACK_KEY));
});

// =============================================================================
// 5. 主站与 DJ.xsl v0.3 视觉 / 版本 / 无 mine 契约
// =============================================================================

test('main site and DJ.xsl v0.3 theme, asset versions, dialog rules, and zero-mine contracts hold', async () => {
  const mainHtml = await readFile(new URL('index.html', root), 'utf8');
  const mainApp = await readFile(new URL('js/app.js', root), 'utf8');
  const djHtml = await readFile(new URL('djxsl/index.html', root), 'utf8');

  // 主站版本号与零 backdrop-filter: blur
  assert.match(mainHtml, /js\/app\.js\?v=121\b/);
  for (const selectorRe of [/\.song-item\.djxsl-playable\s*\{[\s\S]*?\}/g, /\.djxsl-score-pill\s*\{[\s\S]*?\}/g]) {
    const blocks = mainHtml.match(selectorRe) || [];
    assert.ok(blocks.length > 0, `missing CSS block for ${selectorRe}`);
    for (const block of blocks) {
      assert.doesNotMatch(block, /backdrop-filter\s*:\s*blur/i, `selector must not use backdrop-filter: blur: ${block}`);
    }
  }
  assert.match(mainApp, /djxsl-deco-badge/);
  assert.match(mainApp, /djxsl-score-pill/);
  assert.match(mainApp, /data-djxsl-link/);

  // DJ.xsl v0.3 浅色森系主题、无节日皮肤、资源版本与新视图 DOM
  assert.match(djHtml, /<meta\s+name="color-scheme"\s+content="light"/i);
  assert.doesNotMatch(djHtml, /midautumn-skin|christmas-skin|data-skin=/i);
  assert.match(djHtml, /href="style\.css\?v=6"/);
  assert.match(djHtml, /src="js\/main\.js\?v=7"/);
  assert.match(djHtml, /id="view-rank"/);
  assert.match(djHtml, /id="danStatusBtn"/);
  assert.doesNotMatch(djHtml, /\b(mine|mines|mineHit|playableTotal)\b|荆棘|避障|地雷/i);

  const dialogTags = djHtml.match(/<dialog\b[^>]*>/gi) || [];
  assert.equal(dialogTags.length, 3);
  for (const tag of dialogTags) {
    assert.doesNotMatch(tag, /role\s*=\s*["']dialog["']/i);
    assert.doesNotMatch(tag, /aria-modal\s*=/i);
  }

  // djxsl/js/*.js 内部相对 import 统一 ?v=6
  const jsFiles = [
    'djxsl/js/audio-preloader.js',
    'djxsl/js/archive-store.js',
    'djxsl/js/chart-editor.js',
    'djxsl/js/game-engine.js',
    'djxsl/js/main.js',
  ];
  for (const rel of jsFiles) {
    const src = await readFile(new URL(rel, root), 'utf8');
    const localImports = [...src.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(localImports.length > 0, `${rel} should have local ES module imports`);
    for (const spec of localImports) {
      assert.match(spec, /\?v=6$/, `${rel} local import must use ?v=6: ${spec}`);
    }
  }
});
