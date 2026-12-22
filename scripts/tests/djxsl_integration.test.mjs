import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import vm from 'node:vm';

import {
  SCHEMA_VERSION,
  PLATFORMS,
  MODES,
  DIFFICULTIES,
  NOTE_TYPES,
  platformForMode,
  laneCountForMode,
  detectPlatform,
  normalizeChart,
  validateChart,
  countNoteTypes,
  computeChartDensity,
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
  DJXSL_SCORE_PREFIX,
  DJXSL_PROFILE_KEY,
  DJXSL_MOBILE_SCORE_PREFIX,
  DJXSL_MOBILE_PROFILE_KEY,
  FAV_CURRENT_KEY,
  FAV_LAST_ACK_KEY,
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
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { data.set(String(k), String(v)); },
    removeItem(k) { data.delete(String(k)); },
    clear() { data.clear(); },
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
    setTransform() {}, clearRect() {}, fillRect() {}, strokeRect() {},
    beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, rect() {}, roundRect() {},
    closePath() {}, fill() {}, stroke() {}, save() {}, restore() {}, clip() {},
    translate() {}, scale() {}, rotate() {}, fillText() {}, strokeText() {},
    measureText: (t) => ({ width: String(t || '').length * 8 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };
  return {
    width: 960,
    height: 640,
    parentElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 640 }) },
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
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  try {
    return await fn();
  } finally {
    for (const [key, desc] of saved.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  }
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
      numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr,
      getChannelData: () => new Float32Array(len),
    }),
    createBufferSource: () => ({ buffer: null, connect() {}, disconnect() {}, start() {}, stop() {} }),
    createBiquadFilter: () => ({ type: 'bandpass', frequency: { setValueAtTime() {} }, Q: { setValueAtTime() {} }, connect() {} }),
    createGain: () => ({ gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }),
    createOscillator: () => ({ type: 'sine', frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {}, disconnect() {}, start() {}, stop() {} }),
    async decodeAudioData(buf) {
      if (decodeShouldFail) throw new Error('decode failed');
      return { duration: 120, byteLength: buf.byteLength };
    },
  };
}

function createEngineHarness(fn) {
  const docTarget = createMockEventTarget();
  let openDialog = false;
  const mockDoc = {
    hidden: false,
    querySelector: (sel) => (sel === 'dialog[open]' && openDialog ? {} : null),
    ...docTarget,
  };
  const winTarget = createMockEventTarget();
  const fakeAudioCtx = createFakeAudioCtx();
  const mockWin = {
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    AudioContext: function MockAudioContext() { return fakeAudioCtx; },
    ...winTarget,
  };
  let rafSeq = 1;
  return withPatchedGlobals(
    {
      window: mockWin,
      document: mockDoc,
      requestAnimationFrame: () => ++rafSeq,
      cancelAnimationFrame: () => {},
    },
    () => fn({
      mockDoc,
      mockWin,
      winTarget,
      fakeAudioCtx,
      setOpenDialog: (v) => { openDialog = v; },
    })
  );
}

function maxDnaRunOf(notes) {
  const main = (notes || [])
    .filter((n) => typeof n.lane === 'number')
    .sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
  let maxRun = 1;
  let run = 1;
  let prev = null;
  for (const n of main) {
    if (!prev) {
      prev = n;
      run = 1;
      continue;
    }
    const dt = n.timeMs - prev.timeMs;
    if (dt === 0) {
      // 同时双押不作为单音连续阶梯 DNA 计数
      prev = n;
      continue;
    }
    if (dt <= 450 && Math.abs(n.lane - prev.lane) === 1) {
      run += 1;
      if (run > maxRun) maxRun = run;
    } else {
      run = 1;
    }
    prev = n;
  }
  return maxRun;
}

// =============================================================================
// 1. 355 曲冻结快照、v3 双端清单、32 分片包 + 16 张独立 SC 全量校验 & 反 DNA/Hold 审计
// =============================================================================

test('v0.4 frozen snapshot, v3 dual-platform manifests, all 32 packs + 16 standalone SC pass validateChart, anti-DNA, and Hold budget audits', async () => {
  assert.equal(SCHEMA_VERSION, 3);
  assert.deepEqual([...PLATFORMS], ['pc', 'mobile']);
  assert.deepEqual([...MODES], ['4B', '6B', 'M8']);
  assert.deepEqual([...DIFFICULTIES], ['NORMAL', 'HARD', 'MAXIMUM', 'SC']);
  assert.deepEqual([...NOTE_TYPES], ['tap', 'hold', 'side', 'side_hold', 'catch', 'critical']);
  assert.equal(platformForMode('M8'), 'mobile');
  assert.equal(platformForMode('4B'), 'pc');
  assert.equal(laneCountForMode('M8'), 8);
  assert.equal(detectPlatform('mobile'), 'mobile');
  assert.equal(detectPlatform('pc'), 'pc');

  // 冻结快照校验
  const snapshot = JSON.parse(await readFile(new URL('djxsl/data/song-snapshot.json', root), 'utf8'));
  assert.equal(snapshot.count, 355);
  assert.equal(snapshot.singleCount, 245);
  assert.equal(snapshot.multiCount, 110);
  assert.equal(snapshot.songs.length, 355);
  assert.equal(snapshot.songs.filter((s) => Number(s.sing_count) === 1).length, 245);
  assert.equal(snapshot.songs.filter((s) => Number(s.sing_count) >= 2).length, 110);

  // v3 双端清单与总表校验
  const indexAll = JSON.parse(await readFile(new URL('djxsl/charts/index.json', root), 'utf8'));
  const indexPc = JSON.parse(await readFile(new URL('djxsl/charts/index-pc.json', root), 'utf8'));
  const indexMob = JSON.parse(await readFile(new URL('djxsl/charts/index-mobile.json', root), 'utf8'));

  assert.equal(indexAll.schemaVersion, 3);
  assert.equal(indexAll.totalSongs, 355);
  assert.equal(Object.keys(indexAll.songs || {}).length, 355);
  assert.equal(indexPc.charts.length, 842);
  assert.equal(indexMob.charts.length, 838);
  assert.ok(indexPc.charts.every((c) => c.platform === 'pc' && (c.mode === '4B' || c.mode === '6B')));
  assert.ok(indexMob.charts.every((c) => c.platform === 'mobile' && c.mode === 'M8'));

  // 校验遗留 mine 在 normalizeChart 中丢弃
  const dropped = normalizeChart({
    id: 'legacy-mine-check',
    songId: 0,
    mode: 'M8',
    durationMs: 5000,
    notes: [
      { id: 't1', timeMs: 1000, lane: 0, type: 'tap', span: 2 },
      { id: 'm1', timeMs: 1500, lane: 2, type: 'mine' },
      { id: 's1', timeMs: 2000, lane: 'L', type: 'side' },
      { id: 'c1', timeMs: 2500, lane: 4, type: 'catch' },
    ],
  });
  assert.equal(dropped.platform, 'mobile');
  assert.deepEqual(dropped.notes.map((n) => n.type), ['tap', 'catch']);

  // 校验全部 32 个分片包
  const packFiles = (await readdir(new URL('djxsl/charts/packs/', root))).filter((f) => f.endsWith('.json')).sort();
  assert.equal(packFiles.length, 32, 'must have exactly 32 shard pack files (pc-00..15 + mob-00..15)');

  let packChartCount = 0;
  let globalMaxDna = 0;
  let totalDnaGe6 = 0;
  let pcPackCatches = 0;
  let pcChordHoldGroups = 0;
  let mobPackCatches = 0;
  const holdRatios = { NORMAL: [], HARD: [], MAXIMUM: [] };
  const mobNps = { NORMAL: [], HARD: [], MAXIMUM: [] };

  for (const file of packFiles) {
    const packJson = JSON.parse(await readFile(new URL(`djxsl/charts/packs/${file}`, root), 'utf8'));
    const chartsObj = packJson.charts || {};
    for (const [chartId, rawChart] of Object.entries(chartsObj)) {
      packChartCount += 1;
      const normalized = normalizeChart(rawChart);
      const errs = validateChart(normalized);
      assert.deepEqual(errs, [], `pack chart ${file}:${chartId} invalid: ${errs.join('; ')}`);
      const counts = countNoteTypes(normalized.notes);
      assert.equal(Object.prototype.hasOwnProperty.call(counts, 'mines'), false);

      if (normalized.platform === 'pc') {
        pcPackCatches += counts.catches;
        const holdByTime = new Map();
        for (const n of normalized.notes) {
          if (n.type === 'hold' && typeof n.lane === 'number') {
            holdByTime.set(n.timeMs, (holdByTime.get(n.timeMs) || 0) + 1);
          }
        }
        for (const cnt of holdByTime.values()) {
          if (cnt >= 2) pcChordHoldGroups += 1;
        }
      } else {
        mobPackCatches += counts.catches;
      }

      const maxDna = maxDnaRunOf(normalized.notes);
      if (maxDna > globalMaxDna) globalMaxDna = maxDna;
      if (maxDna >= 6) totalDnaGe6 += 1;

      if (holdRatios[normalized.difficulty]) {
        const holdCount = counts.holds + (counts.sideHolds || 0);
        holdRatios[normalized.difficulty].push(counts.total > 0 ? holdCount / counts.total : 0);
      }
      if (normalized.platform === 'mobile' && normalized.mode === 'M8' && mobNps[normalized.difficulty]) {
        mobNps[normalized.difficulty].push(counts.total / Math.max(1, normalized.durationMs / 1000));
      }
    }
  }
  assert.equal(packChartCount, 1664, '32 packs should contain 1664 generated charts');
  assert.equal(pcPackCatches, 0, `PC packs must contain 0 catch notes, found ${pcPackCatches}`);
  assert.ok(mobPackCatches > 0, 'Mobile M8 packs must keep catch notes');
  assert.ok(pcChordHoldGroups >= 1000, `PC packs should include rich multi-key chord holds (>=1000 groups), got ${pcChordHoldGroups}`);
  assert.ok(indexPc.charts.every((c) => Number(c.counts?.catches || 0) === 0), 'index-pc.json must report 0 catch notes for every PC chart');
  assert.equal(totalDnaGe6, 0, `expected 0 charts with DNA>=6, found ${totalDnaGe6}`);
  assert.ok(globalMaxDna <= 5, `expected global_max_dna <= 5, got ${globalMaxDna}`);

  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const normalAvgHold = avg(holdRatios.NORMAL);
  const hardAvgHold = avg(holdRatios.HARD);
  assert.ok(normalAvgHold <= 0.12, `NORMAL avg hold ratio ${normalAvgHold.toFixed(4)} must be <= 0.12`);
  assert.ok(hardAvgHold <= 0.145, `HARD avg hold ratio ${hardAvgHold.toFixed(4)} must be <= 0.145`);

  // 手机 M8 难度梯度断言（对标 Cytus II / Project SEKAI / Deemo）
  assert.ok(avg(mobNps.NORMAL) >= 2.4, `M8 NORMAL avg NPS ${avg(mobNps.NORMAL).toFixed(2)} must be >= 2.4`);
  assert.ok(avg(mobNps.HARD) >= 4.8, `M8 HARD avg NPS ${avg(mobNps.HARD).toFixed(2)} must be >= 4.8`);
  assert.ok(avg(mobNps.MAXIMUM) >= 6.0, `M8 MAXIMUM avg NPS ${avg(mobNps.MAXIMUM).toFixed(2)} must be >= 6.0`);

  // 校验全部 16 张独立手写 SC 谱面
  const chartDirEntries = await readdir(new URL('djxsl/charts/', root));
  const scFiles = chartDirEntries.filter((f) => /^(sc|mob-sc)-.+\.json$/.test(f)).sort();
  assert.equal(scFiles.length, 16, 'must have exactly 16 standalone handcrafted SC charts');
  assert.equal(chartDirEntries.filter((f) => /^(song|gen)-.+\.json$/.test(f)).length, 0, 'no legacy song-*.json or loose gen-*.json allowed');

  let pcScChordHoldGroups = 0;
  for (const file of scFiles) {
    const rawChart = JSON.parse(await readFile(new URL(`djxsl/charts/${file}`, root), 'utf8'));
    assert.equal(rawChart.handcrafted, true);
    assert.ok((rawChart.notes || []).every((n) => String(n?.type || '').toLowerCase() !== 'mine'));
    const normalized = normalizeChart(rawChart);
    const errs = validateChart(normalized);
    assert.deepEqual(errs, [], `standalone SC ${file} invalid: ${errs.join('; ')}`);
    const density = computeChartDensity(normalized, 36);
    assert.equal(density.bins.length, 36);
    if (file.startsWith('mob-sc-')) {
      const nps = normalized.notes.length / Math.max(1, normalized.durationMs / 1000);
      assert.ok(normalized.level >= 13, `${file} level ${normalized.level} must be >= 13`);
      assert.ok(nps >= 7.0, `${file} NPS ${nps.toFixed(2)} must be >= 7.0`);
    } else {
      assert.ok((rawChart.notes || []).every((n) => String(n?.type || '').toLowerCase() !== 'catch'), `PC SC ${file} must have 0 catch notes`);
      const holdByTime = new Map();
      for (const n of normalized.notes) {
        if (n.type === 'hold' && typeof n.lane === 'number') {
          holdByTime.set(n.timeMs, (holdByTime.get(n.timeMs) || 0) + 1);
        }
      }
      for (const cnt of holdByTime.values()) {
        if (cnt >= 2) pcScChordHoldGroups += 1;
      }
    }
  }
  assert.ok(pcScChordHoldGroups >= 100, `PC SC charts should include multi-key chord holds (>=100 groups), got ${pcScChordHoldGroups}`);

  // 验证 PC normalizeChart 将遗留 catch 归并为 tap，validateChart 拒绝 PC catch
  const pcNormalized = normalizeChart({
    id: 'pc-catch-compat',
    songId: 0,
    mode: '4B',
    durationMs: 5000,
    notes: [{ id: 'c1', timeMs: 1000, lane: 1, type: 'catch' }],
  });
  assert.equal(pcNormalized.notes[0].type, 'tap');
  const pcRawErrors = validateChart({
    id: 'pc-catch-reject',
    songId: 0,
    mode: '4B',
    durationMs: 5000,
    notes: [{ id: 'c1', timeMs: 1000, lane: 1, type: 'catch' }],
  });
  assert.ok(pcRawErrors.some((e) => e.includes('catch')));

  // 验证 loadChartManifest 双端严格隔离
  await withPatchedGlobals(
    {
      fetch: async (url) => ({
        ok: true,
        status: 200,
        json: async () => (String(url).includes('mobile') ? indexMob : indexPc),
      }),
    },
    async () => {
      const pcManifest = await loadChartManifest(undefined, { platform: 'pc' });
      const mobManifest = await loadChartManifest(undefined, { platform: 'mobile' });
      assert.equal(pcManifest.platform, 'pc');
      assert.equal(mobManifest.platform, 'mobile');
      assert.equal(pcManifest.charts.length, 842);
      assert.equal(mobManifest.charts.length, 838);
      assert.ok(pcManifest.charts.every((c) => c.platform === 'pc'));
      assert.ok(mobManifest.charts.every((c) => c.platform === 'mobile'));
    }
  );
});

// =============================================================================
// 2. AudioPreloader & OffsetCalibrator 回归单测
// =============================================================================

test('AudioPreloader streams chunks, deduplicates inflight, evicts LRU, and falls back to blobUrl on decode failure', async () => {
  let fetchCalls = 0;
  const createdUrls = [];
  const revokedUrls = [];
  let blobSeq = 0;
  const OriginalURL = globalThis.URL;
  const mockURL = Object.assign(function URLWrapper(u, b) { return new OriginalURL(u, b); }, {
    createObjectURL: () => { const url = `blob:mock-${++blobSeq}`; createdUrls.push(url); return url; },
    revokeObjectURL: (url) => { revokedUrls.push(url); },
  });
  const sampleBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const mockFetch = async () => {
    fetchCalls += 1;
    await new Promise((r) => setTimeout(r, 8));
    let offset = 0;
    return {
      ok: true,
      status: 200,
      headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'audio/mp4' : String(sampleBytes.byteLength)) },
      body: {
        getReader: () => ({
          async read() {
            if (offset >= sampleBytes.byteLength) return { done: true, value: undefined };
            const end = Math.min(sampleBytes.byteLength, offset + 4);
            const slice = sampleBytes.slice(offset, end);
            offset = end;
            return { done: false, value: slice };
          },
          async cancel() {},
        }),
      },
    };
  };

  await withPatchedGlobals({ fetch: mockFetch, URL: mockURL }, async () => {
    const preloader = new AudioPreloader({ maxEntries: 2 });
    const ctxOk = createFakeAudioCtx({ decodeShouldFail: false });
    const phases = [];
    const [a, b] = await Promise.all([
      preloader.preload('assets/audio/a.m4a', { audioCtx: ctxOk, onProgress: (p) => phases.push(p.phase) }),
      preloader.preload('assets/audio/a.m4a', { audioCtx: ctxOk }),
    ]);
    assert.equal(fetchCalls, 1);
    assert.equal(a.blobUrl, b.blobUrl);
    assert.ok(phases.includes('downloading') && phases.includes('decoding') && phases[phases.length - 1] === 'ready');
    const bFile = await preloader.preload('assets/audio/b.m4a', { audioCtx: ctxOk });
    preloader.getCached('assets/audio/a.m4a');
    const cFile = await preloader.preload('assets/audio/c.m4a', { audioCtx: createFakeAudioCtx({ decodeShouldFail: true }) });
    assert.equal(cFile.audioBuffer, null);
    assert.ok(cFile.blobUrl.startsWith('blob:mock-'));
    assert.ok(revokedUrls.includes(bFile.blobUrl));
    preloader.dispose();
    assert.equal(revokedUrls.length, createdUrls.length);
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
      assert.ok(cal.tap());
    }
    const rec = cal.computeRecommendation();
    assert.equal(rec.usedCount, 6);
    assert.equal(rec.offsetMs, 25);
  } finally {
    cal.stop();
  }
});

// =============================================================================
// 3. Hold / SideHold 提前松手语义（PC & Mobile M8）与暂停保护
// =============================================================================

test('DJMaxGameEngine enforces hold/side_hold early-release penalty, 140ms forgiveness window, and pause immunity', async () => {
  await createEngineHarness(async ({ fakeAudioCtx }) => {
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas() });
    const sumCounts = (c) => c.j100 + c.j90 + c.j80 + c.j70 + c.j50 + c.j1 + c.brk + c.sideMiss;

    const holdChart = normalizeChart({
      id: 'hold-test-pc',
      songId: 0,
      mode: '4B',
      durationMs: 6000,
      notes: [{ id: 'h1', timeMs: 1000, lane: 1, type: 'hold', endMs: 2000 }],
    });

    // 3a. 全按至 endMs 后 -> 保留 MAX 100%，零 BREAK
    engine.setChart(holdChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(1);
    engine.currentSongMs = 2050;
    engine.updateGameplay(0.016);
    assert.equal(engine.counts.j100, 1);
    assert.equal(engine.counts.brk, 0);
    assert.equal(engine.judgedUnits, engine.totalUnits);

    // 3b. 宽限窗内 (endMs - 80ms = 1920ms) 松手 -> 保留 MAX 100%，零 BREAK
    engine.setChart(holdChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(1);
    fakeAudioCtx.currentTime = 0.92; // 1920ms = endMs - 80ms (>= endMs - 140ms)
    engine.handleLaneRelease(1);
    assert.equal(engine.counts.j100, 1);
    assert.equal(engine.counts.brk, 0);

    // 3c. PC hold 提前松手 (1500ms < endMs - 140ms) -> 转为 BREAK，头部回退，断 Combo，重置 Fever
    engine.setChart(holdChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.audioStarted = true;
    engine.feverMult = 3;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(1);
    assert.equal(engine.counts.j100, 1);
    fakeAudioCtx.currentTime = 0.5; // 1500ms
    engine.handleLaneRelease(1);
    assert.equal(engine.counts.j100, 0, 'head judgment must be rolled back on early hold release');
    assert.equal(engine.counts.brk, 1);
    assert.equal(engine.combo, 0);
    assert.equal(engine.feverMult, 1);
    assert.equal(sumCounts(engine.counts), engine.judgedUnits);

    // 3d. Mobile M8 hold 提前松手 -> 转为 BREAK，头部回退
    const m8HoldChart = normalizeChart({
      id: 'hold-test-m8',
      songId: 0,
      mode: 'M8',
      platform: 'mobile',
      durationMs: 6000,
      notes: [{ id: 'mh1', timeMs: 1000, lane: 2, type: 'hold', endMs: 2200, span: 2 }],
    });
    engine.setChart(m8HoldChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.audioStarted = true;
    engine.feverMult = 2;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleM8PointerDown(7, 2.5);
    assert.equal(engine.counts.j100, 1);
    fakeAudioCtx.currentTime = 0.5; // 1500ms < 2200 - 140
    engine.handleM8PointerUp(7);
    assert.equal(engine.counts.j100, 0);
    assert.equal(engine.counts.brk, 1);
    assert.equal(engine.combo, 0);
    assert.equal(engine.feverMult, 1);
    assert.equal(sumCounts(engine.counts), engine.judgedUnits);

    // 3e. side_hold 提前松手 -> 转为 SIDE MISS，回退 accSum，不断 Combo
    const sideHoldChart = normalizeChart({
      id: 'side-hold-test',
      songId: 0,
      mode: '4B',
      durationMs: 6000,
      notes: [
        { id: 't0', timeMs: 500, lane: 0, type: 'tap' },
        { id: 'sh1', timeMs: 1200, lane: 'L', type: 'side_hold', endMs: 2500 },
      ],
    });
    engine.setChart(sideHoldChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.audioStarted = true;
    engine.startSongMs = 500;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(0); // combo = 1, accSum = 1.0
    const accBeforeSideHold = engine.accSum;
    engine.startSongMs = 1200;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress('L'); // combo = 2, accSum = 2.0
    assert.equal(engine.combo, 2);
    fakeAudioCtx.currentTime = 0.4; // 1600ms < 2500 - 140
    engine.handleLaneRelease('L');
    assert.equal(engine.counts.sideMiss, 1);
    assert.equal(engine.counts.brk, 0);
    assert.equal(engine.accSum, accBeforeSideHold, 'accSum must roll back side_hold head value');
    assert.equal(engine.combo, 2, 'side_hold early release must keep Combo');
    assert.equal(sumCounts(engine.counts), engine.judgedUnits);

    // 3f. togglePause() 暂停期间松手绝不误罚 BREAK
    engine.setChart(holdChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(1);
    engine.currentSongMs = 1300;
    engine.togglePause();
    assert.equal(engine.paused, true);
    engine.handleLaneRelease(1);
    assert.equal(engine.counts.brk, 0, 'releasing key while paused must never penalize hold');
    assert.equal(engine.counts.j100, 1);

    // 3g. PC 多键同按 Hold（如 DF 0+1 同按）：双按至尾端全满分；单轨提前松手只惩罚该轨
    const chordHoldChart = normalizeChart({
      id: 'chord-hold-df-jk',
      songId: 0,
      mode: '4B',
      durationMs: 6000,
      notes: [
        { id: 'df0', timeMs: 1000, lane: 0, type: 'hold', endMs: 2000 },
        { id: 'df1', timeMs: 1000, lane: 1, type: 'hold', endMs: 2000 },
      ],
    });
    engine.setChart(chordHoldChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(0);
    engine.handleLanePress(1);
    assert.equal(engine.activeHolds.size, 2);
    assert.equal(engine.counts.j100, 2);
    engine.currentSongMs = 2050;
    engine.updateGameplay(0.016);
    assert.equal(engine.counts.j100, 2);
    assert.equal(engine.counts.brk, 0);

    // 单键提前松手只罚该轨，另一轨继续按住完结仍保满分
    engine.setChart(chordHoldChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(0);
    engine.handleLanePress(1);
    fakeAudioCtx.currentTime = 0.5; // 1500ms < 2000 - 140
    engine.handleLaneRelease(0);
    assert.equal(engine.counts.brk, 1);
    assert.equal(engine.counts.j100, 1);
    engine.currentSongMs = 2050;
    engine.updateGameplay(0.016);
    assert.equal(engine.counts.brk, 1);
    assert.equal(engine.counts.j100, 1);

    engine.destroy();
  });
});

// =============================================================================
// 4. PC 独立左右外侧轨 & Mobile M8 对称热区 + 新机制/编辑器回归
// =============================================================================

test('PC outer side tracks geometry, M8 symmetric right-edge hitbox, catch/critical mechanics, and ChartEditor mine rejection', async () => {
  await createEngineHarness(async ({ fakeAudioCtx }) => {
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas() });

    // 4a. 4B / 6B 独立左右外侧轨几何
    for (const mode of ['4B', '6B']) {
      engine.setChart(normalizeChart({ id: `geo-${mode}`, songId: 0, mode, durationMs: 5000, notes: [] }));
      const geo = engine.getTrackGeometry(960, 640);
      assert.equal(geo.isM8, false);
      assert.ok(geo.sideW >= 36, `${mode} sideW must be >= 36, got ${geo.sideW}`);
      assert.ok(geo.sideLeftX < geo.left, `${mode} sideLeftX must be left of main left`);
      assert.ok(geo.sideRightX > geo.right, `${mode} sideRightX must be right of main right`);
      assert.equal(geo.outerLeft, geo.sideLeftX);
      assert.equal(geo.outerRight, geo.sideRightX + geo.sideW);
      assert.ok(engine._laneCenterX('L', geo) < geo.left);
      assert.ok(engine._laneCenterX('R', geo) > geo.right);
    }

    // 4b. M8 对称右边界热区容差 laneFloat = n.lane + span + 0.70
    engine.setChart(normalizeChart({
      id: 'm8-right-edge',
      songId: 0,
      mode: 'M8',
      platform: 'mobile',
      durationMs: 5000,
      notes: [{ id: 'n1', timeMs: 1000, lane: 3, type: 'tap', span: 2 }],
    }));
    engine.ensureAudioContext();
    engine.running = true;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleM8PointerDown(42, 3 + 2 + 0.70); // lane + span + 0.70 = 5.70
    assert.equal(engine.counts.j100, 1, 'M8 right-edge tolerance +0.70 must hit note');

    // 4c. PC catch 自动归并为 tap + critical 回归；M8 保留 catch 横滑接音
    const compatChart = normalizeChart({
      id: 'v05-pc-no-catch-crit',
      songId: 0,
      mode: '4B',
      durationMs: 5000,
      notes: [
        { id: 'c1', timeMs: 1000, lane: 0, type: 'catch' },
        { id: 'cr1', timeMs: 2000, lane: 2, type: 'critical' },
        { id: 't1', timeMs: 3000, lane: 2, type: 'tap' },
      ],
    });
    assert.equal(compatChart.notes[0].type, 'tap');
    engine.setChart(compatChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.audioStarted = true;
    engine.startSongMs = 2042;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(2);
    assert.equal(engine.judgePop?.text, 'CRITICAL!');
    const critDelta = engine.feverGauge;
    engine.startSongMs = 3000;
    fakeAudioCtx.currentTime = 0;
    const beforeTapFever = engine.feverGauge;
    engine.handleLanePress(2);
    const tapDelta = engine.feverGauge - beforeTapFever;
    assert.ok(Math.abs(critDelta / tapDelta - 2.2) < 0.01);

    // M8 catch 横滑接音
    engine.setChart(normalizeChart({
      id: 'v05-m8-catch',
      songId: 0,
      mode: 'M8',
      platform: 'mobile',
      durationMs: 5000,
      notes: [{ id: 'mc1', timeMs: 1000, lane: 2, type: 'catch' }],
    }));
    engine.ensureAudioContext();
    engine.running = true;
    engine.audioStarted = true;
    engine.activePointers.set(99, { x: 200, y: 500, lane: 2, laneFloat: 2.5, time: 0 });
    engine.currentSongMs = 995;
    engine.updateGameplay(0.016);
    assert.equal(engine.counts.j100, 1);

    // 4d. ChartEditor 在 PC 模式下拒绝 catch 与 mine 回退 tap；在 M8 模式下允许 catch
    const editor = new ChartEditor({ canvas: createMockCanvas() });
    editor.chart = normalizeChart({ id: 'ed-pc', songId: 0, mode: '4B', durationMs: 5000, notes: [] });
    editor.setPlaceNoteType('catch');
    assert.equal(editor.placeNoteType, 'tap');
    editor.setPlaceNoteType('critical');
    assert.equal(editor.placeNoteType, 'critical');
    editor.setPlaceNoteType('mine');
    assert.equal(editor.placeNoteType, 'tap');
    editor.chart = normalizeChart({ id: 'ed-m8', songId: 0, mode: 'M8', platform: 'mobile', durationMs: 5000, notes: [] });
    editor.setPlaceNoteType('catch');
    assert.equal(editor.placeNoteType, 'catch');

    // 3g. PC 多键同按 Hold（如 DF 0+1 同按）：双按至尾端全满分；单轨提前松手只惩罚该轨
    const chordHoldChart = normalizeChart({
      id: 'chord-hold-df-jk',
      songId: 0,
      mode: '4B',
      durationMs: 6000,
      notes: [
        { id: 'df0', timeMs: 1000, lane: 0, type: 'hold', endMs: 2000 },
        { id: 'df1', timeMs: 1000, lane: 1, type: 'hold', endMs: 2000 },
      ],
    });
    engine.setChart(chordHoldChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(0);
    engine.handleLanePress(1);
    assert.equal(engine.activeHolds.size, 2);
    assert.equal(engine.counts.j100, 2);
    engine.currentSongMs = 2050;
    engine.updateGameplay(0.016);
    assert.equal(engine.counts.j100, 2);
    assert.equal(engine.counts.brk, 0);

    // 单键提前松手只罚该轨，另一轨继续按住完结仍保满分
    engine.setChart(chordHoldChart);
    engine.ensureAudioContext();
    engine.running = true;
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    engine.handleLanePress(0);
    engine.handleLanePress(1);
    fakeAudioCtx.currentTime = 0.5; // 1500ms < 2000 - 140
    engine.handleLaneRelease(0);
    assert.equal(engine.counts.brk, 1);
    assert.equal(engine.counts.j100, 1);
    engine.currentSongMs = 2050;
    engine.updateGameplay(0.016);
    assert.equal(engine.counts.brk, 1);
    assert.equal(engine.counts.j100, 1);

    engine.destroy();
  });
});

// =============================================================================
// 5. 段位分、排行榜 API、双端严格隔离存档与主站桥接
// =============================================================================

test('dan-rating, leaderboard API, DJXSLArchiveStore PC/Mobile isolation, and main-site bridge stay in sync', async () => {
  assert.equal(DAN_TIERS.length, 24);
  assert.equal(getDanTier(0).title, '新芽 III');
  assert.equal(getDanTier(6250).title, '皆传 · 枼绿神域');
  assert.equal(checkRankedEligibility({ currentRp: 2200, chart: { level: 5, constant: 5.5 } }).reason, 'too_easy');
  assert.equal(computeRankedDelta({ currentRp: 1000, chart: { level: 8, constant: 8.5 }, rate: 98, rankedEnabled: false }).reason, 'disabled_by_player');
  assert.ok(computeRankedDelta({ currentRp: 2200, chart: { level: 10, constant: 10.6 }, rate: 96.5, clearStatus: 'MAX COMBO' }).deltaRp >= 4);

  const pcCharts = JSON.parse(await readFile(new URL('djxsl/charts/index-pc.json', root), 'utf8')).charts;
  const mobCharts = JSON.parse(await readFile(new URL('djxsl/charts/index-mobile.json', root), 'utf8')).charts;
  const b20 = computeB20SkillSummary(
    [{ key: 'k1', chartId: pcCharts[0].id, mode: pcCharts[0].mode, difficulty: pcCharts[0].difficulty, level: pcCharts[0].level, bestScore: 980000, bestRate: 98.0, bestGrade: 'S', clearStatus: 'MAX COMBO' }],
    pcCharts
  );
  assert.equal(b20.clearedCharts, 1);
  assert.equal(recommendChallengeCharts(2200, pcCharts, [], 4).length, 4);

  // 验证 PC / Mobile 键名彻底隔离
  assert.equal(DJXSL_SCORE_PREFIX, 'djxsl:score:');
  assert.equal(DJXSL_MOBILE_SCORE_PREFIX, 'djxsl:mscore:');
  assert.equal(DJXSL_PROFILE_KEY, 'djxsl:profile:v1');
  assert.equal(DJXSL_MOBILE_PROFILE_KEY, 'djxsl:mprofile:v1');
  const pcSample = pcCharts.find((c) => c.songId === 437 && c.mode === '4B') || pcCharts[0];
  const mobSample = mobCharts.find((c) => c.songId === 437 && c.mode === 'M8') || mobCharts[0];
  assert.ok(buildScoreKey(pcSample).startsWith(DJXSL_SCORE_PREFIX));
  assert.ok(buildScoreKey(mobSample).startsWith(DJXSL_MOBILE_SCORE_PREFIX));
  assert.notEqual(buildScoreKey(pcSample), buildScoreKey(mobSample));

  const sharedSrc = await readFile(new URL('js/shared.js', root), 'utf8');
  const appSrc = await readFile(new URL('js/app.js', root), 'utf8');
  const mainLangHelpers = sourceBetween(sharedSrc, 'const LANGUAGE_TAG_ALIASES', 'function splitLanguageTags');
  const mainNormalize = sourceBetween(appSrc, 'function normalizeFavoriteMap', 'function hydrateFavoriteList');
  const mainSignature = sourceBetween(appSrc, 'function favoriteMapSignature', 'function favoriteMapCount');
  const mainCtx = { window: {}, state: { favoritesMap: {}, favoriteList: [] } };
  vm.runInNewContext(`${mainLangHelpers}\n${mainNormalize}\n${mainSignature}\nthis.sig = favoriteMapSignature;`, mainCtx);

  const bucket = createTestBucket();
  const routeFetch = async (url, init = {}) => {
    const parsed = new URL(url, 'https://example.test');
    const method = (init.method || 'GET').toUpperCase();
    if (parsed.pathname === '/api/djxsl/leaderboard') {
      const ctx = { env: { xsl_buttons: bucket }, request: new Request(parsed.toString(), { method, headers: init.headers || {}, body: init.body }) };
      if (method === 'OPTIONS') return lbOptions();
      return method === 'PUT' ? lbPut(ctx) : lbGet(ctx);
    }
    const encodedName = parsed.pathname.replace(/^\/api\/fav\//, '');
    const ctx = { env: { xsl_buttons: bucket }, params: { name: encodedName }, request: new Request(parsed.toString(), { method, headers: init.headers || {}, body: init.body }) };
    return method === 'PUT' ? favPut(ctx) : favGet(ctx);
  };

  const storage = createMemoryStorage();
  const pcStore = new DJXSLArchiveStore({ storage, fetchImpl: routeFetch, platform: 'pc' });
  const mobStore = new DJXSLArchiveStore({ storage, fetchImpl: routeFetch, platform: 'mobile' });
  await pcStore.createNewArchive('QA双端隔离');
  await pcStore.recordPlayResult(pcSample, { isFullPlay: true, score: 960000, rate: 96, grade: 'A', maxCombo: 300, status: 'CLEAR' });
  await mobStore.recordPlayResult(mobSample, { isFullPlay: true, score: 985000, rate: 98.5, grade: 'S', maxCombo: 400, status: 'MAX COMBO' });

  const allRaw = pcStore.readFavoritesMap();
  assert.ok(allRaw[DJXSL_PROFILE_KEY]);
  assert.ok(allRaw[DJXSL_MOBILE_PROFILE_KEY]);
  assert.equal(pcStore.getAllScores().every((r) => r.key.startsWith(DJXSL_SCORE_PREFIX)), true);
  assert.equal(mobStore.getAllScores().every((r) => r.key.startsWith(DJXSL_MOBILE_SCORE_PREFIX)), true);
  assert.equal(archiveFavoriteMapSignature(allRaw), mainCtx.sig(allRaw));
  assert.equal(mergeScoreRecords(pcStore.getAllScores()[0], { ...pcStore.getAllScores()[0], bestScore: 100 }).bestScore, 960000);
  assert.ok(storage.getItem(FAV_CURRENT_KEY) && storage.getItem(FAV_LAST_ACK_KEY));

  // 防冒名 403 与无 visitorHash 泄露
  const lbRes = await pcStore.fetchWorldDanLeaderboard();
  assert.equal(lbRes.ok, true);
  assert.equal(JSON.stringify(lbRes).includes('visitorHash'), false);
  const spoof = await routeFetch('https://example.test/api/djxsl/leaderboard', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-djxsl-visitor': 'attacker-visitor-id-1234567890' },
    body: JSON.stringify({ archiveName: 'QA双端隔离', danRp: 9999 }),
  });
  assert.equal(spoof.status, 403);
});

// =============================================================================
// 6. 手机强制横屏门禁、双端无切换按钮与版本号穿透契约
// =============================================================================

test('v0.4 mobile portrait hard gate, zero platform toggle, asset versions, npsSvg hidden fix, and zero mine UI hold', async () => {
  const djHtml = await readFile(new URL('djxsl/index.html', root), 'utf8');
  const djCss = await readFile(new URL('djxsl/style.css', root), 'utf8');
  const djMain = await readFile(new URL('djxsl/js/main.js', root), 'utf8');

  // 强制横屏门禁，无旧可关闭提示条，无平台切换按钮，无 mine UI
  assert.match(djHtml, /id="mobilePortraitGate"/);
  assert.doesNotMatch(djHtml, /id="landscapeHintBar"|id="btnDismissLandscape"/);
  assert.doesNotMatch(djHtml, /id="(?:platformToggle|btnSwitchPlatform|switchPlatform)"/);
  assert.doesNotMatch(djHtml, /\b(mine|mines|mineHit|playableTotal)\b|荆棘|避障|地雷/i);
  assert.match(djHtml, /href="style\.css\?v=16"/);
  assert.match(djHtml, /src="js\/main\.js\?v=19"/);
  assert.match(djHtml, /<meta\s+name="color-scheme"\s+content="light"/i);
  // 选曲大厅右侧重构：个人最佳 + 自己排名 + TOP 5 榜单；手机横屏首屏精简 + 下滑详情区
  for (const hallId of [
    'hallPreviewPane', 'deckInitialFold', 'deckDetailsFold', 'mobilePreviewScrollCue',
    'previewOpenRankBtn', 'previewSelfRankPill', 'previewTop5List', 'mobileEditChartBtn',
  ]) {
    assert.match(djHtml, new RegExp(`id="${hallId}"`), `missing #${hallId} in djxsl/index.html`);
  }
  assert.match(djCss, /\.score-rank-block\s*\{/);
  assert.match(djCss, /\.preview-lb-row\s*\{/);
  assert.match(djCss, /\.deck-initial-fold/);
  assert.match(djCss, /\.deck-details-fold/);
  assert.match(djCss, /\.mobile-scroll-cue/);
  assert.match(djMain, /fetchSongLeaderboard\(opt\.id,\s*\{\s*limit:\s*5\s*\}\)/);
  assert.match(djMain, /state\.previewRankCache\.clear\(\)/);
  // PC 全屏居中机台布局契约：无右侧常驻侧边栏，含统一游玩设置弹窗与背景亮度调节
  assert.doesNotMatch(djHtml, /class="play-sidebar"/);
  assert.match(djHtml, /id="playSettingsDialog"/);
  assert.match(djHtml, /id="bgBrightnessRange"/);
  assert.match(djHtml, /id="pcPauseOverlay"/);
  assert.match(djHtml, /id="editorNoteCatchBtn"[^>]*hidden/);

  // CSS 无手机竖屏适配媒体查询，含 .mobile-portrait-gate 与 3D matrix3d 画布规则
  assert.doesNotMatch(djCss, /@media\s*\(max-width:\s*768px\)\s*and\s*\(orientation:\s*portrait\)/i);
  assert.match(djCss, /\.mobile-portrait-gate\s*\{/);
  assert.match(djCss, /#gameCanvas\.is-perspective-3d\s*\{/);
  assert.match(djCss, /#gameHudCanvas\s*\{/);
  assert.match(djCss, /\.play-bg-layer\s*\{/);

  // main.js import 版本号（game-engine.js?v=12，chart-schema/chart-editor ?v=9，其余 ?v=8）、统一默认流速 2.8、npsSvg setAttribute/removeAttribute、isMobilePortraitLocked()
  assert.match(djMain, /from\s+'\.\/game-engine\.js\?v=12'/);
  assert.match(djMain, /from\s+'\.\/chart-schema\.js\?v=9'/);
  assert.match(djMain, /from\s+'\.\/chart-editor\.js\?v=9'/);
  // 自定义改键回归守卫：必须在 window 捕获阶段监听 keydown，并在重绘后恢复监听按钮焦点，且拦截 Esc cancel
  assert.match(djMain, /window\.addEventListener\('keydown',\s*\(e\)\s*=>\s*\{\s*if\s*\(!els\.playSettingsDialog\?\.open\s*\|\|\s*!state\.listeningSlot\)\s*return;/);
  assert.match(djMain, /querySelector\('\.keybind-slot\.listening'\)/);
  assert.match(djMain, /els\.playSettingsDialog\.addEventListener\('cancel'/);
  assert.match(djMain, /DEFAULT_SETTINGS\s*=\s*\{[\s\S]*?speed:\s*2\.8,/);
  assert.match(djMain, /perspectiveTilt:\s*IS_MOBILE_PLATFORM\s*\?\s*42\s*:\s*0/);
  for (const mod of ['audio-preloader', 'archive-store', 'dan-rating']) {
    assert.match(djMain, new RegExp(`from\\s+'\\./${mod}\\.js\\?v=8'`));
  }
  assert.match(djMain, /els\.npsSvg\.setAttribute\('hidden',\s*''\)/);
  assert.match(djMain, /els\.npsSvg\.removeAttribute\('hidden'\)/);
  assert.doesNotMatch(djMain, /els\.npsSvg\.hidden\s*=/);
  assert.match(djMain, /function\s+isMobilePortraitLocked\s*\(/);

  // 回归守卫：main.js 中所有 els.<prop> 必须都在 bindDomRefs() 注册且存在于 index.html
  const htmlIds = new Set([...djHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const bindMatch = djMain.match(/function\s+bindDomRefs\s*\(\)\s*\{\s*const ids = \[([^\]]+)\]/);
  assert.ok(bindMatch, 'bindDomRefs() ids array must exist');
  const boundIds = new Set([...bindMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
  const usedEls = new Set([...djMain.matchAll(/\bels\.([A-Za-z0-9_]+)/g)].map((m) => m[1]));
  const unbound = [...usedEls].filter((k) => !boundIds.has(k));
  const missingInHtml = [...usedEls].filter((k) => !htmlIds.has(k));
  assert.deepEqual(unbound, [], `els.* missing from bindDomRefs(): ${unbound.join(', ')}`);
  assert.deepEqual(missingInHtml, [], `els.* missing from index.html: ${missingInHtml.join(', ')}`);
});

test('mobile landscape PC-parity scroll speed and CSS matrix3d perspective inverse mapping', () => {
  const pcEngine = new DJMaxGameEngine({ canvas: null });
  pcEngine.chart = { mode: '4B', bpm: 120, notes: [] };
  pcEngine.speed = 2.8;
  pcEngine.perspectiveTilt = 0;

  const pcGeo = { isM8: false, top: 0, judgeY: 670 };
  const pcPxPerMs = pcEngine.getEffectivePxPerMs(pcGeo);
  const pcApproachMs = pcGeo.judgeY / pcPxPerMs;
  assert.ok(Math.abs(pcApproachMs - 997.02) < 1, `PC approach time expected ~997ms, got ${pcApproachMs}`);

  // Mobile landscape M8 flat (0 deg) & tilted (42 deg)
  const mobEngine = new DJMaxGameEngine({ canvas: null });
  mobEngine.chart = { mode: 'M8', bpm: 120, notes: [] };
  mobEngine.speed = 2.8;

  mobEngine.perspectiveTilt = 0;
  const flatPersp = mobEngine.computePerspectiveConfig(844, 390);
  assert.equal(flatPersp.active, false);
  assert.equal(flatPersp.cssTransform, 'none');
  const flatGeo = mobEngine.getTrackGeometry(flatPersp.planeW, flatPersp.planeH, flatPersp);
  const flatApproachMs = flatGeo.judgeY / mobEngine.getEffectivePxPerMs(flatGeo);
  assert.ok(Math.abs(flatApproachMs - pcApproachMs) < 0.5, `Flat M8 approach ${flatApproachMs}ms should match PC ${pcApproachMs}ms`);

  mobEngine.perspectiveTilt = 42;
  const tiltPersp = mobEngine.computePerspectiveConfig(844, 390);
  assert.equal(tiltPersp.active, true);
  assert.match(tiltPersp.cssTransform, /^matrix3d\(/);
  assert.equal(tiltPersp.matrix.length, 16);
  assert.ok(tiltPersp.planeH > 2 * 390, `Tilted planeH (${tiltPersp.planeH}) should exceed 2× stageH`);

  const tiltGeo = mobEngine.getTrackGeometry(tiltPersp.planeW, tiltPersp.planeH, tiltPersp);
  const tiltApproachMs = tiltGeo.judgeY / mobEngine.getEffectivePxPerMs(tiltGeo);
  assert.ok(Math.abs(tiltApproachMs - pcApproachMs) < 0.5, `Tilted M8 approach ${tiltApproachMs}ms should match PC ${pcApproachMs}ms`);

  // Exact closed-form inverse round-trip check across multiple lane points & depths
  for (const laneFrac of [0, 0.25, 0.5, 0.75, 1]) {
    for (const depthFrac of [0.15, 0.45, 0.85, 1]) {
      const px = tiltGeo.left + tiltGeo.width * laneFrac;
      const py = tiltGeo.judgeY * depthFrac;
      const stagePt = mobEngine.projectPlanePointToStage(px, py, tiltPersp);
      if (stagePt.y < tiltPersp.horizonScreenY + 5 || stagePt.y > tiltPersp.judgeScreenY) continue;
      const back = mobEngine.mapStagePointToPlane(stagePt.x, stagePt.y, tiltPersp);
      assert.ok(Math.abs(back.x - px) < 0.01, `x inverse err: ${back.x} vs ${px}`);
      assert.ok(Math.abs(back.y - py) < 0.01, `y inverse err: ${back.y} vs ${py}`);
    }
  }

  // Clamping below judgement line stays pinned to judgement-line plane width
  const below = mobEngine.mapStagePointToPlane(422, 389, tiltPersp);
  assert.ok(Math.abs(below.x - tiltPersp.planeW * 0.5) < 0.01);
  assert.ok(Math.abs(below.y - tiltGeo.judgeY) < 1.5);
});

test('custom keybindings take effect immediately for lane mapping, labels, and hit judgement', async () => {
  await createEngineHarness(async ({ fakeAudioCtx }) => {
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas() });
    const chart = normalizeChart({
      id: 'keybind-test',
      songId: 0,
      mode: '4B',
      durationMs: 5000,
      notes: [
        { id: 't0', timeMs: 1000, lane: 0, type: 'tap' },
        { id: 'sl', timeMs: 1500, lane: 'L', type: 'side_tap' },
      ],
    });
    engine.setChart(chart);
    engine.lanePressed.add(0);

    let renderCalls = 0;
    const origRender = engine.renderFrame.bind(engine);
    engine.renderFrame = () => {
      renderCalls += 1;
      return origRender();
    };
    engine.running = true;
    engine.paused = true;

    engine.setKeyBindings({
      '4B': ['KeyA', 'KeyS', 'KeyK', 'KeyL'],
      side: ['KeyQ', 'KeyP'],
    });

    assert.equal(engine.lanePressed.size, 0, 'setKeyBindings must clear stale pressed lanes');
    assert.ok(renderCalls >= 1, 'setKeyBindings must re-render when paused');
    assert.deepEqual(engine.getKeyLabels('4B'), ['A', 'S', 'K', 'L']);
    assert.deepEqual(engine.getSideKeyLabels(), ['Q', 'P']);
    assert.equal(engine.laneFromKeyCode('KeyA'), 0);
    assert.equal(engine.laneFromKeyCode('KeyD'), null);
    assert.equal(engine.laneFromKeyCode('KeyQ'), 'L');
    assert.equal(engine.laneFromKeyCode('ShiftLeft'), null);

    // 模拟在游玩中使用新键位击打第 0 轨音符
    engine.ensureAudioContext();
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0;
    assert.equal(engine.laneFromKeyCode('KeyD'), null);
    const mappedLane = engine.laneFromKeyCode('KeyA');
    assert.equal(mappedLane, 0);
    engine.handleLanePress(mappedLane);
    assert.equal(engine.counts.j100, 1);
    assert.equal(engine.combo, 1);
  });
});
