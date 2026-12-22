import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import vm from 'node:vm';

import {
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
import {
  DJXSLArchiveStore,
  FAVORITES_KEY,
  FAV_CURRENT_KEY,
  FAV_LAST_ACK_KEY,
  DJXSL_SCORE_PREFIX,
  buildScoreKey,
  normalizeFavoriteMap as archiveNormalizeFavoriteMap,
  favoriteMapSignature as archiveFavoriteMapSignature,
  mergeScoreRecords,
} from '../../djxsl/js/archive-store.js';
import { onRequestGet as favGet, onRequestPut as favPut } from '../../functions/api/fav/[name].js';
import { createTestBucket } from './_test-r2.mjs';

const root = new URL('../../', import.meta.url);

function sourceBetween(source, startText, endText) {
  const start = source.indexOf(startText);
  assert.notEqual(start, -1, `missing source marker: ${startText}`);
  const end = source.indexOf(endText, start);
  assert.notEqual(end, -1, `missing source marker: ${endText}`);
  return source.slice(start, end);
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
    _dump() {
      const out = {};
      for (const [k, v] of data.entries()) out[k] = v;
      return out;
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
    listenerCount(type) {
      return listeners.get(type)?.size || 0;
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
// 1. 多谱面清单与 4 张内置谱面校验
// =============================================================================

test('djxsl manifest lists 4 valid built-in charts with 0 overlaps, >=4-bar sections, audio mapping, and 36-bin density', async () => {
  const manifestPath = new URL('djxsl/charts/index.json', root);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const audioIndex = JSON.parse(await readFile(new URL('data/xiaosonglu/audio_index.json', root), 'utf8'));
  const audioMap = audioIndex.audios || {};

  assert.equal(manifest.schemaVersion, 1);
  assert.ok(Array.isArray(manifest.charts));
  assert.equal(manifest.charts.length, 4);

  const expectedIds = [437, 463, 460, 358];
  assert.deepEqual(
    manifest.charts.map((c) => c.songId).sort((a, b) => a - b),
    [...expectedIds].sort((a, b) => a - b)
  );

  for (const meta of manifest.charts) {
    const fileUrl = new URL(`djxsl/${meta.path}`, root);
    assert.ok(existsSync(fileUrl), `missing chart file: ${meta.path}`);

    const rawChart = JSON.parse(await readFile(fileUrl, 'utf8'));
    const normalized = normalizeChart(rawChart);
    const errors = validateChart(normalized);
    assert.deepEqual(errors, [], `chart ${meta.id} validation errors: ${errors.join('; ')}`);

    const counts = countNoteTypes(normalized.notes);
    assert.equal(meta.noteCount, normalized.notes.length, `noteCount mismatch for ${meta.id}`);
    assert.equal(meta.noteCount, counts.total, `counts.total mismatch for ${meta.id}`);
    assert.equal(meta.counts.taps, counts.taps, `taps mismatch for ${meta.id}`);
    assert.equal(meta.counts.holds, counts.holds, `holds mismatch for ${meta.id}`);
    assert.equal(meta.counts.sides, counts.sides, `sides mismatch for ${meta.id}`);

    assert.ok(Array.isArray(normalized.sections) && normalized.sections.length > 0, `sections missing for ${meta.id}`);
    for (const sec of normalized.sections) {
      const spanBars = Number(sec.endBar) - Number(sec.startBar) + 1;
      assert.ok(
        spanBars >= 4,
        `section ${sec.label} in ${meta.id} has span ${spanBars} bars (< 4)`
      );
    }

    const mappedAudio = audioMap[rawChart.songName] || audioMap[meta.rowKey] || audioMap[meta.songName];
    assert.ok(mappedAudio, `audioUrl mapping missing in audio_index.json for ${meta.songName}`);
    assert.equal(
      String(rawChart.audioUrl).split('?')[0],
      String(mappedAudio).split('?')[0],
      `chart audioUrl path mismatch for ${meta.id}`
    );

    const density = computeChartDensity(normalized, 36);
    assert.equal(density.bins.length, 36);
    assert.ok(density.durationSec > 0);
    assert.ok(density.avgNps > 0);
    assert.ok(density.peakNps >= density.avgNps);
    assert.ok(density.bins.every((v) => Number.isFinite(v) && v >= 0));

    assert.ok(canonicalSongKeyOf(meta).length > 0);
  }

  // 验证 loadChartManifest 正常建索引
  const fakeFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => manifest,
  });
  await withPatchedGlobals({ fetch: fakeFetch }, async () => {
    const loaded = await loadChartManifest('charts/index.json');
    assert.equal(loaded.charts.length, 4);
    for (const id of expectedIds) {
      assert.equal(loaded.bySongId.get(id)?.length, 1);
    }
    assert.equal(loaded.bySongKey.get('夜に駆ける')?.length, 1);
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
  const OriginalURL = globalThis.URL;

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

    // 并发 inflight 去重 + 流式进度回调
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

    // 再载入 b.m4a，触碰 a.m4a 使其变为 MRU，再载入 c.m4a 应淘汰 b.m4a
    const resBFile = await preloader.preload('assets/audio/b.m4a', { audioCtx: ctxOk });
    assert.equal(preloader.isCached('assets/audio/a.m4a'), true); // touch LRU -> a newer than b
    assert.ok(preloader.getCached('assets/audio/a.m4a'));

    // decodeAudioData 失败时仍保留本地 blobUrl 回退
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
    // 8 拍采样偏移（ms）：含 2 个极端值 -240 / +230，中间 6 个值均值约 23ms，中位数 22.5ms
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
// 3. DJMaxGameEngine 核心机制不变量
// =============================================================================

test('DJMaxGameEngine clears stale audio on setChart, removes Hold tail judgment, uses live clock, guards dialog/input keys, aborts on preload error, and finishes fallback/silent songs', async () => {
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
  const mockRaf = () => ++rafSeq;
  const mockCancelRaf = () => {};

  const fakeAudioCtx = createFakeAudioCtx();
  mockWin.AudioContext = function MockAudioContext() { return fakeAudioCtx; };

  await withPatchedGlobals(
    {
      window: mockWin,
      document: mockDoc,
      requestAnimationFrame: mockRaf,
      cancelAnimationFrame: mockCancelRaf,
    },
    async () => {
      // --- 3a. setChart 切歌立即清空旧 audioBuffer / loadedBlobUrl ---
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

      const finishEvents = [];
      const engine = new DJMaxGameEngine({
        canvas,
        audioElement: fallbackAudio,
        preloader,
        onFinish: (res) => finishEvents.push(res),
      });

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

      engine.setChart(chartA, { resolvedUrl: resolveAudioUrl(chartA.audioUrl), audioBuffer: { duration: 100 }, blobUrl: 'blob:song-a' });
      assert.ok(engine.audioBuffer);
      assert.equal(engine.loadedBlobUrl, 'blob:song-a');

      const chartB = normalizeChart({
        id: 'c-b',
        songId: 2,
        songName: 'B',
        audioUrl: 'assets/audio/song-b.m4a',
        mode: '4B',
        durationMs: 6000,
        notes: [],
      });
      engine.setChart(chartB);
      assert.equal(engine.audioBuffer, null, 'switching chart must immediately clear previous audioBuffer');
      assert.equal(engine.loadedBlobUrl, '', 'switching chart must immediately clear previous loadedBlobUrl');
      assert.equal(fallbackAudio.src, '', 'switching chart must clear fallbackAudio.src');

      // --- 3b. Hold 彻底无尾判 + 提前松手 & 越过 endMs+300ms 零二次判定 ---
      engine.setChart(chartA, { resolvedUrl: resolveAudioUrl(chartA.audioUrl), audioBuffer: { duration: 100 }, blobUrl: 'blob:song-a' });
      assert.equal(engine.totalUnits, 3, 'tap + hold + side must total exactly 3 judgment units');

      // 手动启动运行状态以精确控制时钟
      engine.ensureAudioContext();
      engine.running = true;
      engine.paused = false;
      engine.audioStarted = true;
      engine.startSongMs = 2000;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0; // liveMs = 2000ms
      engine.currentSongMs = 9999; // 刻意设成旧帧错误时间，验证 handleLanePress 使用实时 getClockMs()

      engine.handleLanePress(1); // 命中 Hold 起按 (2000ms EXACT)
      assert.equal(engine.judgedUnits, 1, 'Hold head press must judge exactly 1 unit');
      assert.equal(engine.counts.j100, 1, 'handleLanePress must use live getClockMs(), not stale currentSongMs');
      assert.equal(engine.counts.brk, 0);

      // 提前松手绝不触发第二次判定
      engine.handleLaneRelease(1);
      assert.equal(engine.judgedUnits, 1);
      assert.equal(engine.counts.brk, 0);

      // 再测试全程按住越过 endMs + 300ms 也绝不触发第二次判定
      engine.prepareNoteStates(0);
      engine.ensureAudioContext();
      engine.running = true;
      engine.audioStarted = true;
      engine.startSongMs = 2000;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress(1);
      assert.equal(engine.judgedUnits, 1);
      engine.currentSongMs = 3300; // endMs(3000) + 300ms
      engine.updateGameplay(0.016);
      assert.equal(engine.judgedUnits, 1, 'holding past endMs+300ms must not trigger a tail judgment');
      assert.equal(engine.counts.brk, 0);

      // 起按漏过超过 +165ms 仅计 1 次 BREAK（不再多判尾判 BREAK）
      engine.prepareNoteStates(0);
      engine.running = true;
      engine.audioStarted = true;
      engine.currentSongMs = 2200; // hold(2000) 起按漏 200ms (>165ms)
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1, 'missed hold head must equal 1 BREAK');
      engine.currentSongMs = 3300;
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1, 'missed hold tail must not add another BREAK');

      // --- 3c. dialog[open] 或输入框聚焦时按键守卫生效 ---
      engine.running = true;
      engine.paused = false;
      openDialog = true;
      let prevented = false;
      winTarget.dispatchEvent({
        type: 'keydown',
        code: 'Escape',
        target: { tagName: 'BODY' },
        preventDefault() { prevented = true; },
      });
      assert.equal(engine.paused, false, 'Escape must be ignored when dialog[open]');
      assert.equal(prevented, false);

      openDialog = false;
      winTarget.dispatchEvent({
        type: 'keydown',
        code: 'KeyD',
        target: { tagName: 'INPUT' },
        preventDefault() { prevented = true; },
      });
      assert.equal(prevented, false, 'lane keys must be ignored when INPUT is focused');

      // --- 3d. 预加载失败时 start(0) 中止开局，绝不赋远端 URL 给 fallbackAudio.src ---
      const failingEngine = new DJMaxGameEngine({
        canvas: createMockCanvas(),
        audioElement: fallbackAudio,
        preloader: {
          getCached: () => null,
          preload: async () => { throw new Error('network down'); },
          dispose() {},
        },
      });
      const chartRemote = normalizeChart({
        id: 'c-remote',
        songId: 99,
        songName: 'Remote',
        audioUrl: 'https://cdn.example.com/remote.m4a',
        mode: '4B',
        durationMs: 5000,
        notes: [],
      });
      failingEngine.setChart(chartRemote);
      const started = await failingEngine.start(0);
      assert.equal(started, false);
      assert.equal(failingEngine.running, false);
      assert.equal(fallbackAudio.src, '', 'must never assign remote URL to fallbackAudio.src on preload failure');
      failingEngine.destroy();

      // --- 3e. 本地 Blob <audio> 曲末 ended 收尾段推进至 finishSong() ---
      const blobAudio = createMockAudioElement();
      const blobFinishes = [];
      const blobEngine = new DJMaxGameEngine({
        canvas: createMockCanvas(),
        audioElement: blobAudio,
        preloader: {
          getCached: () => ({
            resolvedUrl: '../assets/audio/blob-only.m4a',
            audioBuffer: null,
            blobUrl: 'blob:local-only',
            byteLength: 2048,
            mime: 'audio/mp4',
          }),
          preload: async () => ({
            resolvedUrl: '../assets/audio/blob-only.m4a',
            audioBuffer: null,
            blobUrl: 'blob:local-only',
            byteLength: 2048,
            mime: 'audio/mp4',
          }),
          dispose() {},
        },
        onFinish: (r) => blobFinishes.push(r),
      });
      const shortBlobChart = normalizeChart({
        id: 'c-blob',
        songId: 77,
        songName: 'BlobSong',
        audioUrl: 'assets/audio/blob-only.m4a',
        mode: '4B',
        durationMs: 4000,
        notes: [],
      });
      blobEngine.setChart(shortBlobChart);
      const blobStarted = await blobEngine.start(0);
      assert.equal(blobStarted, true);
      blobEngine.useFallbackAudio = true;
      blobEngine.beginAudioAt(3900);
      blobAudio.currentTime = 3.95;
      const tBeforeEnd = blobEngine.getClockMs();
      assert.ok(Math.abs(tBeforeEnd - 3950) < 20);
      // 模拟浏览器到达曲末置 ended=true, paused=true
      blobAudio.paused = true;
      blobAudio.ended = true;
      blobEngine._fallbackBasePerfMs = performance.now() - 1500;
      const tAfterEnd = blobEngine.getClockMs();
      assert.ok(tAfterEnd >= 5200, `expected ended tail clock >= 5200, got ${tAfterEnd}`);
      blobEngine.currentSongMs = tAfterEnd;
      blobEngine.updateGameplay(0.016);
      assert.equal(blobFinishes.length, 1, 'fallback ended tail must advance to finishSong()');
      assert.equal(blobFinishes[0].isFullPlay, true);
      blobEngine.destroy();

      // --- 3f. 静音谱面（无 audioUrl）时钟持续推进至 finishSong() ---
      const silentFinishes = [];
      const silentEngine = new DJMaxGameEngine({
        canvas: createMockCanvas(),
        audioElement: null,
        preloader: { getCached: () => null, preload: async () => null, dispose() {} },
        onFinish: (r) => silentFinishes.push(r),
      });
      const silentChart = normalizeChart({
        id: 'c-silent',
        songId: 0,
        songName: 'SilentChart',
        audioUrl: '',
        mode: '4B',
        durationMs: 3000,
        notes: [],
      });
      silentEngine.setChart(silentChart);
      const silentStarted = await silentEngine.start(0);
      assert.equal(silentStarted, true);
      fakeAudioCtx.currentTime = 0;
      silentEngine.beginAudioAt(0);
      fakeAudioCtx.currentTime = 4.5; // 4500ms > 3000 + 1200ms
      const silentClock = silentEngine.getClockMs();
      assert.ok(silentClock >= 4400, `silent chart clock must keep advancing, got ${silentClock}`);
      silentEngine.currentSongMs = silentClock;
      silentEngine.updateGameplay(0.016);
      assert.equal(silentFinishes.length, 1, 'silent chart must advance to finishSong()');
      silentEngine.destroy();

      engine.destroy();
    }
  );
});

// =============================================================================
// 4. 中意存档跨模块往返与签名一致性
// =============================================================================

test('DJXSLArchiveStore round-trips through real /api/fav/[name].js, matches main-site signature byte-for-byte, handles 409/partial-play/clearFavorites/custom-song isolation', async () => {
  const sharedSrc = await readFile(new URL('js/shared.js', root), 'utf8');
  const appSrc = await readFile(new URL('js/app.js', root), 'utf8');

  const mainLangHelpers = sourceBetween(sharedSrc, 'const LANGUAGE_TAG_ALIASES', 'function splitLanguageTags');
  const mainNormalize = sourceBetween(appSrc, 'function normalizeFavoriteMap', 'function hydrateFavoriteList');
  const mainSignature = sourceBetween(appSrc, 'function favoriteMapSignature', 'function favoriteMapCount');
  const mainClear = sourceBetween(appSrc, 'async function clearFavorites', 'function validateFavoriteArchiveName');
  const mainArchiveBridge = sourceBetween(appSrc, "if (typeof window !== 'undefined') {\r\n  const sortDjxslScores", 'function hasUnsyncedFavoriteChanges');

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

  // 4a. 混合数据（含复合语种 '日语 / 英语'、普通收藏、无 .key 的 djxsl:* 与 djxsl:score:*）签名逐字节一致
  const chart437 = {
    id: 'song-437-4b-prototype',
    songId: 437,
    rowKey: '夜に駆ける',
    songName: '夜に駆ける',
    displaySongName: '夜に駆ける',
    mode: '4B',
    difficulty: 'NORMAL',
    level: 6,
  };
  const scoreKey437 = buildScoreKey(chart437);
  const mixedPayload = {
    'name:混合语种曲': {
      song_id: 101,
      row_key: '混合语种曲',
      song_name: '混合语种曲',
      display_song_name: '混合语种曲',
      artist: 'Test Artist',
      language: '日语 / 英语',
      type: '流行 / 动画、流行',
      sing_count: 1,
    },
    'djxsl:meta:prefs': {
      speed: 3.1,
      note: 'keep-without-key',
    },
    [scoreKey437]: {
      key: scoreKey437,
      recordType: 'djxsl_score_v1',
      chartId: chart437.id,
      songId: 437,
      songKey: '夜に駆ける',
      songName: '夜に駆ける',
      mode: '4B',
      difficulty: 'NORMAL',
      level: 6,
      bestScore: 985000,
      bestRate: 98.5,
      bestGrade: 'S',
      bestCombo: 520,
      clearStatus: 'MAX COMBO',
      playCount: 2,
      updatedAt: '2026-12-22T02:00:00.000Z',
    },
  };

  assert.equal(
    archiveFavoriteMapSignature(mixedPayload),
    mainCtx.favoriteMapSignature(mixedPayload),
    'archive-store and main-site favoriteMapSignature must match byte-for-byte'
  );
  assert.equal(
    archiveNormalizeFavoriteMap(mixedPayload)['name:混合语种曲'].language,
    '日文/英文'
  );
  assert.equal(
    mainCtx.normalizeFavoriteMap(mixedPayload)['name:混合语种曲'].language,
    '日文/英文'
  );
  assert.equal(
    Object.prototype.hasOwnProperty.call(archiveNormalizeFavoriteMap(mixedPayload)['djxsl:meta:prefs'], 'key'),
    false,
    'djxsl:* entry without key must not have synthetic key injected'
  );

  // 4b. 直连真实 /api/fav/[name].js + createTestBucket 往返读写与 409 冲突重试不重复累加 playCount
  const bucket = createTestBucket();
  let injectConflictOnce = false;
  const routeFetch = async (url, init = {}) => {
    const parsed = new URL(url, 'https://example.test');
    const encodedName = parsed.pathname.replace(/^\/api\/fav\//, '');
    const context = {
      env: { xsl_buttons: bucket },
      params: { name: encodedName },
      request: new Request(parsed.toString(), {
        method: init.method || 'GET',
        headers: init.headers || {},
        body: init.body,
      }),
    };
    if ((init.method || 'GET').toUpperCase() === 'PUT') {
      if (injectConflictOnce) {
        injectConflictOnce = false;
        // 模拟另一端抢先写入同一份存档，触发真实 409 冲突
        const curRaw = await bucket.get(`fav/${decodeURIComponent(encodedName)}`);
        const curData = JSON.parse(await curRaw.text());
        curData.songs['name:另一设备新增'] = {
          song_id: 202,
          row_key: '另一设备新增',
          song_name: '另一设备新增',
          display_song_name: '另一设备新增',
          language: '中文',
          sing_count: 1,
        };
        await bucket.put(`fav/${decodeURIComponent(encodedName)}`, JSON.stringify(curData));
      }
      return favPut(context);
    }
    return favGet(context);
  };

  const storage = createMemoryStorage();
  const store = new DJXSLArchiveStore({ storage, fetchImpl: routeFetch, maxConflictRetries: 3 });
  store.writeFavoritesMap(mixedPayload);

  const created = await store.createNewArchive('QA存档');
  assert.equal(created.ok, true);
  assert.equal(store.getActiveArchiveName(), 'QA存档');

  // isFullPlay: false 不写分
  const partial = await store.recordPlayResult(chart437, {
    isFullPlay: false,
    score: 999999,
    rate: 99.99,
    grade: 'S',
    maxCombo: 881,
    status: 'PERFECT PLAY',
  });
  assert.equal(partial.saved, false);
  assert.equal(partial.reason, 'partial_play');
  assert.equal(store.getBestSongScore(437).bestScore, 985000);

  // 注入一次 409 并发冲突后提交更低分：最高分保留 985000，playCount 严格从 2 → 3（不重复累加）
  injectConflictOnce = true;
  const playLow = await store.recordPlayResult(chart437, {
    isFullPlay: true,
    score: 910000,
    rate: 91.0,
    grade: 'A',
    maxCombo: 300,
    status: 'CLEAR',
  });
  assert.equal(playLow.synced, true);
  assert.equal(playLow.attempts, 2, 'should retry once after 409 conflict');
  assert.equal(playLow.record.bestScore, 985000, 'bestScore must retain highest value');
  assert.equal(playLow.record.playCount, 3, '409 retry must not double-increment playCount');
  assert.ok(store.readFavoritesMap()['name:另一设备新增'], 'conflict merge must preserve remote favorite');

  // 提交更高分：刷新最高分，playCount 严格 3 → 4
  const playHigh = await store.recordPlayResult(chart437, {
    isFullPlay: true,
    score: 992000,
    rate: 99.2,
    grade: 'S',
    maxCombo: 881,
    status: 'MAX COMBO',
  });
  assert.equal(playHigh.isNewRecord, true);
  assert.equal(playHigh.record.bestScore, 992000);
  assert.equal(playHigh.record.playCount, 4);

  // 幂等 mergeScoreRecords 验证
  const mergedDup = mergeScoreRecords(playHigh.record, { ...playHigh.record, bestScore: 800000, playCount: 4 });
  assert.equal(mergedDup.bestScore, 992000);
  assert.equal(mergedDup.playCount, 4);

  // 验证远端存盘内容经主站 normalizeFavoriteMap/favoriteMapSignature 校验逐字节一致
  const remoteAfter = await store.fetchRemoteArchive('QA存档');
  assert.equal(
    archiveFavoriteMapSignature(remoteAfter.songs),
    mainCtx.favoriteMapSignature(remoteAfter.songs)
  );
  assert.ok(storage.getItem(FAV_CURRENT_KEY));
  assert.ok(storage.getItem(FAV_LAST_ACK_KEY));

  // 4c. 主站 clearFavorites 必须保留 djxsl:score:* 与其他 djxsl:* 键
  mainCtx.state.favoritesMap = JSON.parse(storage.getItem(FAVORITES_KEY));
  mainCtx.state.favoriteList = [{ song_name: '混合语种曲' }, { song_name: '另一设备新增' }];
  await mainCtx.clearFavorites();
  const afterClearKeys = Object.keys(mainCtx.state.favoritesMap);
  assert.ok(afterClearKeys.includes(scoreKey437), 'clearFavorites must preserve djxsl:score:*');
  assert.ok(afterClearKeys.includes('djxsl:meta:prefs'), 'clearFavorites must preserve djxsl:*');
  assert.equal(afterClearKeys.some((k) => k.startsWith('name:')), false, 'clearFavorites must remove normal favorites');

  // 4d. songId: 0 自制谱防串分与预留接口对齐（DJXSLArchiveStore vs window.XSL_DJXSL_ARCHIVE）
  const customA = { id: 'custom-a', songId: 0, songName: '自制曲A', displaySongName: '自制曲A', mode: '4B', difficulty: 'NORMAL', level: 5 };
  const customB = { id: 'custom-b', songId: 0, songName: '自制曲B', displaySongName: '自制曲B', mode: '6B', difficulty: 'HARD', level: 8 };
  await store.recordPlayResult(customA, { isFullPlay: true, score: 800000, rate: 80, grade: 'B', maxCombo: 100, status: 'CLEAR' });
  await store.recordPlayResult(customB, { isFullPlay: true, score: 950000, rate: 95, grade: 'A', maxCombo: 200, status: 'CLEAR' });

  mainCtx.state.favoritesMap = store.readFavoritesMap();
  const bridge = mainCtx.window.XSL_DJXSL_ARCHIVE;
  assert.equal(store.getSongScores(0).length, 0, 'getSongScores(0) must not match custom charts');
  assert.equal(bridge.getSongScores(0).length, 0, 'XSL_DJXSL_ARCHIVE.getSongScores(0) must not match custom charts');
  assert.equal(store.getSongScores({ songId: 0, songName: '自制曲A' }).length, 1);
  assert.equal(bridge.getSongScores({ songId: 0, songName: '自制曲A' }).length, 1);
  assert.equal(store.getBestSongScore(customB, '6B')?.bestScore, 950000);
  assert.equal(bridge.getBestSongScore(customB, '6B')?.bestScore, 950000);
  assert.equal(store.getBestSongScore(customB, '4B'), null);
  assert.equal(bridge.getBestSongScore(customB, '4B'), null);

  const allFromStore = store.getAllScores();
  const allFromBridge = bridge.getAllScores();
  assert.ok(Array.isArray(allFromStore) && allFromBridge && typeof allFromBridge.length === 'number');
  assert.equal(allFromStore.length, allFromBridge.length);
  assert.deepEqual(
    allFromStore.map((r) => [r.key, r.bestScore]),
    Array.from(allFromBridge, (r) => [r.key, r.bestScore]),
    'getAllScores must return identical descending score arrays on both sides'
  );

  // fetchSongLeaderboard 预留接口
  const lb = await store.fetchSongLeaderboard(chart437.id, { limit: 10 });
  assert.equal(lb.ok, true);
  assert.equal(lb.reserved, true);
  assert.equal(lb.chartId, chart437.id);
  assert.ok(Array.isArray(lb.entries));
  assert.equal(lb.selfRecord?.bestScore, 992000);
});

// =============================================================================
// 5. 主站与 DJ.xsl 主题/资源版本契约
// =============================================================================

test('main site playable cards and DJ.xsl theme/asset/dialog contracts hold', async () => {
  const mainHtml = await readFile(new URL('index.html', root), 'utf8');
  const mainApp = await readFile(new URL('js/app.js', root), 'utf8');
  const djHtml = await readFile(new URL('djxsl/index.html', root), 'utf8');

  // 主站版本号与 .song-item.djxsl-playable 零 backdrop-filter: blur
  assert.match(mainHtml, /js\/app\.js\?v=120\b/);
  const playableCssMatch = /\.song-item\.djxsl-playable\s*\{[\s\S]*?\}/g;
  const playableBlocks = mainHtml.match(playableCssMatch) || [];
  assert.ok(playableBlocks.length > 0, 'missing .song-item.djxsl-playable CSS rules');
  for (const block of playableBlocks) {
    assert.doesNotMatch(block, /backdrop-filter\s*:\s*blur/i, '.song-item.djxsl-playable must not use backdrop-filter: blur');
  }
  assert.match(mainApp, /djxsl-deco-badge/);
  assert.match(mainApp, /data-djxsl-link/);
  assert.match(mainApp, /djxsl-playable/);

  // DJ.xsl 浅色森系主题、无节日皮肤引用、资源版本号
  assert.match(djHtml, /<meta\s+name="color-scheme"\s+content="light"/i);
  assert.doesNotMatch(djHtml, /midautumn-skin|christmas-skin|data-skin=/i);
  assert.match(djHtml, /href="style\.css\?v=5"/);
  assert.match(djHtml, /src="js\/main\.js\?v=6"/);

  // 3 个原生 <dialog> 无冗余 role="dialog" / aria-modal
  const dialogTags = djHtml.match(/<dialog\b[^>]*>/gi) || [];
  assert.equal(dialogTags.length, 3, 'djxsl/index.html should have exactly 3 native <dialog> elements');
  for (const tag of dialogTags) {
    assert.doesNotMatch(tag, /role\s*=\s*["']dialog["']/i, `native <dialog> must not have redundant role="dialog": ${tag}`);
    assert.doesNotMatch(tag, /aria-modal\s*=/i, `native <dialog> must not have redundant aria-modal: ${tag}`);
  }

  // djxsl/js/*.js 内部 import ?v=5 统一
  const jsFiles = [
    'djxsl/js/audio-preloader.js',
    'djxsl/js/chart-editor.js',
    'djxsl/js/game-engine.js',
    'djxsl/js/main.js',
  ];
  for (const rel of jsFiles) {
    const src = await readFile(new URL(rel, root), 'utf8');
    const localImports = [...src.matchAll(/from\s+['"](\.\/[^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(localImports.length > 0, `${rel} should have local ES module imports`);
    for (const spec of localImports) {
      assert.match(spec, /\?v=5$/, `${rel} local import must use ?v=5: ${spec}`);
    }
  }
});
