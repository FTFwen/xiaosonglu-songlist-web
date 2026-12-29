import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import moduleApi from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

import { onRequestGet as favGet, onRequestPut as favPut } from '../../functions/api/fav/[name].js';
import {
  onRequestGet as lbGet,
  onRequestPut as lbPut,
  onRequestOptions as lbOptions,
} from '../../functions/api/djxsl/leaderboard.js';
import {
  onRequestGet as cmGet,
  onRequestPost as cmPost,
  onRequestPatch as cmPatch,
  onRequestDelete as cmDelete,
  onRequestOptions as cmOptions,
} from '../../functions/api/djxsl/community-charts.js';
import { makeToken } from '../../functions/_auth.js';
import { createTestBucket } from './_test-r2.mjs';

const root = new URL('../../', import.meta.url);
const djxslRootPath = fileURLToPath(new URL('djxsl/', root));
const djxslIndexHtmlForHooks = readFileSync(path.join(djxslRootPath, 'index.html'), 'utf8');
const importMapMatch = /<script\s+type="importmap"\s*>([\s\S]*?)<\/script>/i.exec(djxslIndexHtmlForHooks);
assert.ok(importMapMatch, 'djxsl/index.html 必须包含 <script type="importmap">');
const DJXSL_IMPORT_MAP = JSON.parse(importMapMatch[1]).imports;

moduleApi.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.prototype.hasOwnProperty.call(DJXSL_IMPORT_MAP, specifier)) {
      const targetRel = DJXSL_IMPORT_MAP[specifier].split('?')[0];
      const absPath = path.resolve(djxslRootPath, targetRel);
      return {
        url: pathToFileURL(absPath).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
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
} = await import('#core/chart-schema');
const { AudioPreloader, OffsetCalibrator } = await import('#core/audio-preloader');
const { DJMaxGameEngine } = await import('#engine/game-engine');
const {
  DECK_STYLES,
  FEVER_STYLES,
  HOLD_STYLES,
  NOTE_SKINS,
  PLAY_THEMES,
  collectAllSkinSpriteUrls,
  SIDE_ALERT_STYLES,
  SIDE_NOTE_ASSET_URL,
  MOBILE_THEMES,
  DEFAULT_MOBILE_THEME,
  getMobileTheme,
  MOBILE_NOTE_STYLES,
  DEFAULT_MOBILE_NOTE_STYLE,
  getMobileNoteStyle,
} = await import('#core/play-themes');
const { HITSOUND_PACKS, HitsoundSynth, resolveHitsoundPackId } = await import('#core/hitsound-packs');
const { LyricsSyncController } = await import('#core/lyrics-sync');
const { ChartEditor } = await import('#editor/chart-editor');
const {
  DAN_TIERS,
  getDanTier,
  checkRankedEligibility,
  computeRankedDelta,
  computeB20SkillSummary,
  recommendChallengeCharts,
} = await import('#core/dan-rating');
const {
  DJXSLArchiveStore,
  DJXSL_SCORE_PREFIX,
  DJXSL_PROFILE_KEY,
  DJXSL_MOBILE_SCORE_PREFIX,
  DJXSL_MOBILE_PROFILE_KEY,
  FAV_CURRENT_KEY,
  FAV_LAST_ACK_KEY,
  buildScoreKey,
  normalizeFavoriteMap: archiveNormalizeFavoriteMap,
  favoriteMapSignature: archiveFavoriteMapSignature,
  mergeScoreRecords,
} = await import('#core/archive-store');
const {
  PC_PATTERN_CATALOG,
  MOBILE_PATTERN_CATALOG,
  TRAINER_VOICE_PACKS,
  TrainerAudio,
  evaluatePatternDifficulty,
  TrainerPatternGenerator,
  TrainerTimingClock,
  TrainerJudgeEngine,
  PatternTrainerSession,
} = await import('#trainer/trainer-engine');
const { esc: coreEsc } = await import('#core/utils');
const { createAppState, createEventBus, DEFAULT_SETTINGS: APP_DEFAULT_SETTINGS } = await import('#core/app-store');
const { createSongCatalogService } = await import('#core/song-catalog-service');
const { computePerspectiveConfig: sharedPerspective, mapStagePointToPlane: sharedMapStageToPlane } = await import('#engine/perspective');
const { matchJudgeTier: sharedMatchJudgeTier } = await import('#engine/judge-config');
const { VoiceEasterController } = await import('#core/voice-easter');
const {
  compactJudgeSummary,
  buildResultShareUrl,
  buildResultShareText,
  parseShareLinkParams,
  pickOptionForSharedLink,
} = await import('#core/share-link');
const {
  findCenteredItemIndex,
  computeCenterScrollTop,
  computeWheelPaddingY,
} = await import('#core/wheel-center-sync');
const {
  PC_FEVER_DURATION_MS,
  computePcFeverNotesPerTrigger,
  computePcFeverChargeDelta,
  simulatePcFeverActivations,
} = await import('#engine/pc-fever-logic');
const {
  PC_FEVER_BG_THEMES,
  createPcFeverBgState,
  updatePcFeverBgState,
  renderPcFeverBackground,
} = await import('#engine/pc-fever-bg-renderer');
const {
  SILENT_OUTRO_MIN_REMAINING_MS,
  detectSilentOutroStartMs,
  computeEffectiveSongEndMs,
  computeOutroFadeGain,
} = await import('#engine/outro-fade');

async function readAllDjxslCss() {
  const cssDir = path.join(djxslRootPath, 'css');
  const files = (await readdir(cssDir)).filter((f) => f.endsWith('.css')).sort();
  const chunks = await Promise.all(files.map((f) => readFile(path.join(cssDir, f), 'utf8')));
  return { files, text: chunks.join('\n') };
}

async function listDjxslJsFiles(dir = path.join(djxslRootPath, 'js')) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listDjxslJsFiles(full)));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out.sort();
}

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

function maxDeadSpiralRunOf(notes) {
  // 仅检测无旋律变化、无多押打断的 >=10 音周期往复死循环螺旋，合法 4-8 音顺向/折返楼梯放行
  const byTime = new Map();
  for (const n of notes || []) {
    if (typeof n.lane !== 'number') continue;
    let arr = byTime.get(n.timeMs);
    if (!arr) { arr = []; byTime.set(n.timeMs, arr); }
    arr.push(n.lane);
  }
  const times = [...byTime.keys()].sort((a, b) => a - b);
  let maxSpiral = 1;
  let seq = [];
  let prevT = -99999;
  for (const t of times) {
    const lanes = byTime.get(t);
    if (lanes.length >= 2 || t - prevT > 430) {
      seq = lanes.length === 1 ? [lanes[0]] : [];
      prevT = t;
      continue;
    }
    const ln = lanes[0];
    if (seq.length === 0 || Math.abs(ln - seq[seq.length - 1]) === 1) {
      seq.push(ln);
      // 检查是否出现严格 2/3/4 周期机械死循环（长度 >= 10）
      if (seq.length >= 10) {
        for (const p of [2, 3, 4]) {
          let periodic = true;
          for (let i = seq.length - 10; i < seq.length; i += 1) {
            if (seq[i] !== seq[i - p < seq.length - 10 ? i : i - p]) {
              periodic = false;
              break;
            }
          }
          if (periodic && seq.length > maxSpiral) maxSpiral = seq.length;
        }
      }
    } else {
      seq = [ln];
    }
    prevT = t;
  }
  return maxSpiral;
}

function countM8Vibro(notes, dtLimit = 125) {
  const byLane = new Map();
  for (const n of notes || []) {
    if (n.type === 'catch' || typeof n.lane !== 'number') continue;
    const sp = Math.max(1, Number(n.span) || 1);
    for (let l = n.lane; l < n.lane + sp; l += 1) {
      let arr = byLane.get(l);
      if (!arr) { arr = []; byLane.set(l, arr); }
      arr.push(n.timeMs);
    }
  }
  let vibros = 0;
  for (const ts of byLane.values()) {
    ts.sort((a, b) => a - b);
    for (let i = 1; i < ts.length; i += 1) {
      if (ts[i] - ts[i - 1] <= dtLimit) vibros += 1;
    }
  }
  return vibros;
}

function maxPcRapidRun(notes, dtLimit = 145) {
  const byLane = new Map();
  for (const n of notes || []) {
    if (typeof n.lane !== 'number') continue;
    let arr = byLane.get(n.lane);
    if (!arr) { arr = []; byLane.set(n.lane, arr); }
    arr.push(n.timeMs);
  }
  let maxRun = 1;
  for (const ts of byLane.values()) {
    ts.sort((a, b) => a - b);
    let run = 1;
    for (let i = 1; i < ts.length; i += 1) {
      if (ts[i] - ts[i - 1] <= dtLimit) {
        run += 1;
        if (run > maxRun) maxRun = run;
      } else {
        run = 1;
      }
    }
  }
  return maxRun;
}

function minPcSameLaneDt(notes) {
  const byLane = new Map();
  for (const n of notes || []) {
    if (typeof n.lane !== 'number') continue;
    let arr = byLane.get(n.lane);
    if (!arr) { arr = []; byLane.set(n.lane, arr); }
    arr.push(n.timeMs);
  }
  let minDt = Infinity;
  for (const ts of byLane.values()) {
    ts.sort((a, b) => a - b);
    for (let i = 1; i < ts.length; i += 1) {
      const dt = ts[i] - ts[i - 1];
      if (dt < minDt) minDt = dt;
    }
  }
  return minDt;
}

function computePeak1s(notes) {
  const times = (notes || []).map((n) => n.timeMs).sort((a, b) => a - b);
  let pk = 0;
  let left = 0;
  for (let right = 0; right < times.length; right += 1) {
    while (times[left] < times[right] - 999) left += 1;
    if (right - left + 1 > pk) pk = right - left + 1;
  }
  return pk;
}

// =============================================================================
// 1. 355 曲冻结快照、v3 双端清单、32 分片包 + 16 张独立 SC 全量校验 & 反 DNA/Hold 审计
// =============================================================================

test('v0.4 frozen snapshot, v3 dual-platform manifests, all 32 packs + 16 standalone SC pass validateChart, anti-DNA, and Hold budget audits', async () => {
  assert.equal(SCHEMA_VERSION, 3);
  assert.deepEqual([...PLATFORMS], ['pc', 'mobile']);
  assert.deepEqual([...MODES], ['4B', '6B', 'M8']);
  assert.deepEqual([...DIFFICULTIES], ['NORMAL', 'MIDDLE', 'HARD', 'MAXIMUM', 'SC']);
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
  assert.equal(indexPc.charts.length, 1825);
  assert.equal(indexMob.charts.length, 1448);
  assert.ok(indexPc.charts.every((c) => c.platform === 'pc' && (c.mode === '4B' || c.mode === '6B')));
  assert.ok(indexMob.charts.every((c) => c.platform === 'mobile' && c.mode === 'M8'));
  // 全库补谱覆盖底线：355 曲每首 PC>=5 张（含 4B MIDDLE）、Mobile>=4 张（含 M8 MIDDLE）
  const pcPerSong = new Map();
  const mobPerSong = new Map();
  for (const c of indexPc.charts) pcPerSong.set(c.songId, (pcPerSong.get(c.songId) || 0) + 1);
  for (const c of indexMob.charts) mobPerSong.set(c.songId, (mobPerSong.get(c.songId) || 0) + 1);
  for (const sid of Object.keys(indexAll.songs || {}).map(Number)) {
    assert.ok((pcPerSong.get(sid) || 0) >= 5, `song ${sid} must have >=5 PC charts, got ${pcPerSong.get(sid) || 0}`);
    assert.ok((mobPerSong.get(sid) || 0) >= 4, `song ${sid} must have >=4 Mobile charts, got ${mobPerSong.get(sid) || 0}`);
  }
  // NM / MD / HD 彻底移除侧轨硬断言；4B SC / 6B SC / M8 SC 数量守卫
  const pcNmHdWithSide = indexPc.charts.filter(
    (c) => (c.difficulty === 'NORMAL' || c.difficulty === 'MIDDLE' || c.difficulty === 'HARD')
      && (Number(c.counts?.sides || 0) > 0 || Number(c.counts?.sideHolds || 0) > 0)
  );
  assert.equal(pcNmHdWithSide.length, 0, `PC NM/MD/HD must have 0 side notes in index-pc.json, got ${pcNmHdWithSide.length}`);
  const pc4bScCount = indexPc.charts.filter((c) => c.mode === '4B' && c.difficulty === 'SC').length;
  const pc6bScCount = indexPc.charts.filter((c) => c.mode === '6B' && c.difficulty === 'SC').length;
  const mobScCount = indexMob.charts.filter((c) => c.mode === 'M8' && c.difficulty === 'SC').length;
  assert.equal(pc4bScCount, 30, `expected 30 PC 4B SC charts, got ${pc4bScCount}`);
  assert.equal(pc6bScCount, 20, `expected 20 PC 6B SC charts, got ${pc6bScCount}`);
  assert.equal(mobScCount, 28, `expected 28 Mobile M8 SC charts, got ${mobScCount}`);
  // Lv.3-4 入门简单谱充足性守卫 & 4B MAXIMUM 断层补齐守卫
  const pcNormalLv34 = indexPc.charts.filter((c) => c.mode === '4B' && c.difficulty === 'NORMAL' && (c.level === 3 || c.level === 4));
  const mobNormalLv34 = indexMob.charts.filter((c) => c.mode === 'M8' && c.difficulty === 'NORMAL' && (c.level === 3 || c.level === 4));
  assert.ok(pcNormalLv34.length >= 230, `PC 4B NORMAL Lv.3-4 must be >=230, got ${pcNormalLv34.length}`);
  assert.ok(mobNormalLv34.length >= 230, `M8 NORMAL Lv.3-4 must be >=230, got ${mobNormalLv34.length}`);
  assert.ok(indexPc.charts.filter((c) => c.mode === '4B' && c.difficulty === 'MAXIMUM').length >= 100, 'PC must include 4B MAXIMUM charts bridging HARD and SC');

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
  let globalMaxSpiral = 0;
  let pcPackCatches = 0;
  let pcNmHdPackSides = 0;
  let pcMaxPackSides = 0;
  let pcChordHoldGroups = 0;
  let mobPackCatches = 0;
  let mobPackVibros = 0;
  const holdRatios = { NORMAL: [], MIDDLE: [], HARD: [], MAXIMUM: [] };
  const mobNps = { NORMAL: [], MIDDLE: [], HARD: [], MAXIMUM: [] };
  const pc4bNps = { NORMAL: [], MIDDLE: [], HARD: [], MAXIMUM: [] };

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
        const sideTotal = (counts.sides || 0) + (counts.sideHolds || 0);
        if (normalized.difficulty === 'NORMAL' || normalized.difficulty === 'MIDDLE' || normalized.difficulty === 'HARD') {
          pcNmHdPackSides += sideTotal;
        } else if (normalized.difficulty === 'MAXIMUM') {
          pcMaxPackSides += sideTotal;
        }
        const maxRun145 = maxPcRapidRun(normalized.notes, 145);
        if (normalized.difficulty === 'NORMAL') {
          assert.ok(minPcSameLaneDt(normalized.notes) >= 240, `${file}:${chartId} NORMAL must have zero rapid jacks (minDt=${minPcSameLaneDt(normalized.notes)})`);
        } else if (normalized.difficulty === 'MIDDLE') {
          assert.ok(minPcSameLaneDt(normalized.notes) >= 210, `${file}:${chartId} MIDDLE must respect lane_min_dt>=210ms (got ${minPcSameLaneDt(normalized.notes)}ms)`);
          assert.ok(maxRun145 <= 1, `${file}:${chartId} MIDDLE rapid run dt<=145ms must be <=1, got ${maxRun145}`);
        } else if (normalized.difficulty === 'HARD') {
          assert.ok(minPcSameLaneDt(normalized.notes) >= 180, `${file}:${chartId} HARD must respect lane_min_dt>=180ms (got ${minPcSameLaneDt(normalized.notes)}ms)`);
          assert.ok(maxRun145 <= 2, `${file}:${chartId} HARD rapid run dt<=145ms must be <=2, got ${maxRun145}`);
        } else if (normalized.difficulty === 'MAXIMUM') {
          assert.ok(maxRun145 <= 2, `${file}:${chartId} MAXIMUM rapid run dt<=145ms must be <=2, got ${maxRun145}`);
        }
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
        const limit = (normalized.difficulty === 'NORMAL' || normalized.difficulty === 'MIDDLE' || normalized.difficulty === 'HARD') ? 125 : 85;
        mobPackVibros += countM8Vibro(normalized.notes, limit);
      }

      const maxSpiral = maxDeadSpiralRunOf(normalized.notes);
      if (maxSpiral > globalMaxSpiral) globalMaxSpiral = maxSpiral;

      if (holdRatios[normalized.difficulty]) {
        const holdCount = counts.holds + (counts.sideHolds || 0);
        holdRatios[normalized.difficulty].push(counts.total > 0 ? holdCount / counts.total : 0);
      }
      if (normalized.platform === 'mobile' && normalized.mode === 'M8' && mobNps[normalized.difficulty]) {
        mobNps[normalized.difficulty].push(counts.total / Math.max(1, normalized.durationMs / 1000));
      }
      if (normalized.platform === 'pc' && normalized.mode === '4B' && pc4bNps[normalized.difficulty]) {
        pc4bNps[normalized.difficulty].push(counts.total / Math.max(1, normalized.durationMs / 1000));
      }
    }
  }
  assert.equal(packChartCount, 3231, '32 packs should contain 3231 generated charts (incl. 710 MIDDLE)');
  assert.equal(pcPackCatches, 0, `PC packs must contain 0 catch notes, found ${pcPackCatches}`);
  assert.equal(pcNmHdPackSides, 0, `PC NM/HD packs must contain 0 side/side_hold notes, found ${pcNmHdPackSides}`);
  assert.ok(pcMaxPackSides > 0, 'PC MAXIMUM packs must keep side/side_hold notes');
  assert.ok(mobPackCatches > 0, 'Mobile M8 packs must keep catch notes');
  assert.equal(mobPackVibros, 0, `Mobile M8 packs must have 0 illegal vibro/overlap, found ${mobPackVibros}`);
  assert.ok(pcChordHoldGroups >= 1000, `PC packs should include rich multi-key chord holds (>=1000 groups), got ${pcChordHoldGroups}`);
  assert.ok(indexPc.charts.every((c) => Number(c.counts?.catches || 0) === 0), 'index-pc.json must report 0 catch notes for every PC chart');
  assert.ok(globalMaxSpiral < 10, `expected zero dead-loop spirals >=10, got ${globalMaxSpiral}`);

  const avg = (arr) => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const normalAvgHold = avg(holdRatios.NORMAL);
  const middleAvgHold = avg(holdRatios.MIDDLE);
  const hardAvgHold = avg(holdRatios.HARD);
  assert.ok(normalAvgHold <= 0.12, `NORMAL avg hold ratio ${normalAvgHold.toFixed(4)} must be <= 0.12`);
  assert.ok(middleAvgHold <= 0.135, `MIDDLE avg hold ratio ${middleAvgHold.toFixed(4)} must be <= 0.135`);
  assert.ok(hardAvgHold <= 0.145, `HARD avg hold ratio ${hardAvgHold.toFixed(4)} must be <= 0.145`);

  // PC 4B 与手机 M8 难度梯度递增断言（NM < MD < HD < MX）
  assert.ok(avg(pc4bNps.NORMAL) < avg(pc4bNps.MIDDLE) && avg(pc4bNps.MIDDLE) < avg(pc4bNps.HARD) && avg(pc4bNps.HARD) < avg(pc4bNps.MAXIMUM), 'PC 4B NPS must strictly increase NM < MD < HD < MX');
  assert.ok(avg(mobNps.NORMAL) >= 1.4 && avg(mobNps.NORMAL) <= 2.9, `M8 NORMAL avg NPS ${avg(mobNps.NORMAL).toFixed(2)} must be in [1.4, 2.9]`);
  assert.ok(avg(mobNps.MIDDLE) >= 2.3 && avg(mobNps.MIDDLE) <= 4.1, `M8 MIDDLE avg NPS ${avg(mobNps.MIDDLE).toFixed(2)} must be in [2.3, 4.1]`);
  assert.ok(avg(mobNps.NORMAL) < avg(mobNps.MIDDLE) && avg(mobNps.MIDDLE) < avg(mobNps.HARD), 'M8 NPS must strictly increase NM < MD < HD');
  assert.ok(avg(mobNps.HARD) >= 4.5, `M8 HARD avg NPS ${avg(mobNps.HARD).toFixed(2)} must be >= 4.5`);
  assert.ok(avg(mobNps.MAXIMUM) >= 8.0, `M8 MAXIMUM avg NPS ${avg(mobNps.MAXIMUM).toFixed(2)} must be >= 8.0`);

  // 校验全部 42 张独立精选 SC 谱面（18 4B SC + 8 6B SC + 16 M8 SC）
  const chartDirEntries = await readdir(new URL('djxsl/charts/', root));
  const scFiles = chartDirEntries.filter((f) => /^(sc|mob-sc)-.+\.json$/.test(f)).sort();
  assert.equal(scFiles.length, 42, 'must have exactly 42 standalone SC charts');
  assert.equal(chartDirEntries.filter((f) => /^(song|gen)-.+\.json$/.test(f)).length, 0, 'no legacy song-*.json or loose gen-*.json allowed');

  let pcScChordHoldGroups = 0;
  let pcScSides = 0;
  let svScCount = 0;
  for (const file of scFiles) {
    const rawChart = JSON.parse(await readFile(new URL(`djxsl/charts/${file}`, root), 'utf8'));
    assert.equal(rawChart.handcrafted, true);
    assert.ok((rawChart.notes || []).every((n) => String(n?.type || '').toLowerCase() !== 'mine'));
    const normalized = normalizeChart(rawChart);
    const errs = validateChart(normalized);
    assert.deepEqual(errs, [], `standalone SC ${file} invalid: ${errs.join('; ')}`);
    const density = computeChartDensity(normalized, 36);
    assert.equal(density.bins.length, 36);
    const nps = normalized.notes.length / Math.max(1, normalized.durationMs / 1000);
    const pk1s = computePeak1s(normalized.notes);
    if (Array.isArray(normalized.scrollChanges) && normalized.scrollChanges.length >= 2) {
      svScCount += 1;
    }
    if (file.startsWith('mob-sc-')) {
      assert.ok(normalized.level >= 15 && normalized.level <= 18, `${file} level ${normalized.level} must be in 15..18`);
      assert.ok(nps >= 12.0, `${file} M8 SC boss NPS ${nps.toFixed(2)} must be >= 12.0`);
      assert.equal(countM8Vibro(normalized.notes, 85), 0, `${file} M8 SC must have 0 hard overlap (dt<=85ms)`);
      // 确认真实存在 4 指以上多押爆发配置
      const byT = new Map();
      for (const n of normalized.notes) byT.set(n.timeMs, (byT.get(n.timeMs) || 0) + 1);
      const maxChord = Math.max(0, ...byT.values());
      assert.ok(maxChord >= 4, `${file} M8 SC must include >=4-key chords, got ${maxChord}`);
    } else {
      assert.ok((rawChart.notes || []).every((n) => String(n?.type || '').toLowerCase() !== 'catch'), `PC SC ${file} must have 0 catch notes`);
      assert.ok(normalized.level >= 14 && normalized.level <= 18, `${file} PC SC level ${normalized.level} must be in 14..18`);
      assert.ok(nps >= 8.0, `${file} PC SC avg NPS ${nps.toFixed(2)} must be >= 8.0`);
      assert.ok(pk1s >= 15, `${file} PC SC peak1s ${pk1s} must be >= 15`);
      const scCounts = countNoteTypes(normalized.notes);
      pcScSides += (scCounts.sides || 0) + (scCounts.sideHolds || 0);
      const maxRun145 = maxPcRapidRun(normalized.notes, 145);
      const runCap = normalized.level >= 17 ? 6 : 3;
      assert.ok(maxRun145 <= runCap, `${file} PC SC Lv.${normalized.level} rapid run dt<=145ms must be <=${runCap}, got ${maxRun145}`);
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
  assert.ok(pcScSides > 0, 'PC SC charts must keep side/side_hold notes');
  assert.ok(svScCount >= 20 && svScCount <= 42, `expected 20..42 SOFLAN scroll-change SC charts (v0.7 M8 SC + PC SC), got ${svScCount}`);

  // 验证 SOFLAN scrollChanges 规范化、校验与分段线性积分
  const svChart = normalizeChart({
    id: 'sv-test',
    songId: 0,
    mode: '4B',
    durationMs: 5000,
    scrollChanges: [
      { timeMs: 1000, speedMult: 0.5, label: 'SLOW' },
      { timeMs: 2000, speedMult: 1.5, label: 'ACCEL' },
    ],
    notes: [{ id: 't1', timeMs: 1000, lane: 0, type: 'tap' }],
  });
  assert.deepEqual(validateChart(svChart), []);
  assert.equal(svChart.scrollChanges.length, 2);
  assert.ok(validateChart({ ...svChart, scrollChanges: [{ timeMs: 1000, speedMult: 5.0 }] }).some((e) => e.includes('变速倍率越界')));
  const svEngine = Object.create(DJMaxGameEngine.prototype);
  svEngine._buildScrollMap(svChart.scrollChanges);
  assert.equal(svEngine.getVisualPosMs(500), 500);
  assert.equal(svEngine.getVisualPosMs(1000), 1000);
  assert.equal(svEngine.getVisualPosMs(2000), 1500);
  assert.equal(svEngine.getVisualPosMs(3000), 3000);
  assert.equal(svEngine.getScrollMultAt(1500), 0.5);
  assert.equal(svEngine.getUpcomingScrollChange(500, 1200)?.speedMult, 0.5);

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
      assert.equal(pcManifest.charts.length, 1825);
      assert.equal(mobManifest.charts.length, 1448);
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
  const { text: djCss } = await readAllDjxslCss();
  const djAppStore = await readFile(new URL('djxsl/js/core/app-store.js', root), 'utf8');
  const djHallView = await readFile(new URL('djxsl/js/ui/select-hall-view.js', root), 'utf8');
  const djPlayView = await readFile(new URL('djxsl/js/ui/play-view.js', root), 'utf8');
  const djSettings = await readFile(new URL('djxsl/js/ui/settings-dialog.js', root), 'utf8');
  const djDomRefs = await readFile(new URL('djxsl/js/ui/dom-refs.js', root), 'utf8');

  // 强制横屏门禁，无旧可关闭提示条，无平台切换按钮，无 mine UI
  assert.match(djHtml, /id="mobilePortraitGate"/);
  assert.doesNotMatch(djHtml, /id="landscapeHintBar"|id="btnDismissLandscape"/);
  assert.doesNotMatch(djHtml, /id="(?:platformToggle|btnSwitchPlatform|switchPlatform)"/);
  assert.doesNotMatch(djHtml, /\b(mine|mines|mineHit|playableTotal)\b|荆棘|避障|地雷/i);
  assert.match(djHtml, /href="css\/00-layers\.css\?v=\d+"/);
  assert.match(djHtml, /src="js\/main\.js\?v=50"/);
  assert.match(djHtml, /id="trainerVoicePackSelect"/);
  assert.match(djHtml, /id="trainerVoiceBgCheck"/);
  assert.match(djHtml, /小松绿音游 · v0\.7/);
  // v0.6/v0.7 双端键型练习器 & 可调变速预警 DOM 契约
  assert.match(djHtml, /data-view="trainer"/);
  assert.match(djHtml, /id="view-trainer"/);
  assert.match(djHtml, /id="trainerMobOpenDrawerBtn"/);
  assert.match(djHtml, /id="trainerHudCanvas"/);
  assert.match(djHtml, /id="trainerTiltRange"/);
  assert.match(djHtml, /id="trainerBpmRange"[^>]*max="280"/);
  assert.match(djHtml, /id="scrollWarnRange"/);
  assert.match(djHtml, /id="mobileScrollWarnRange"/);
  assert.match(djHtml, /id="pcMvLyricsLayer"/);
  assert.match(djHtml, /id="playBgPerson"/);
  assert.match(djHtml, /id="btnLyricMinus"/);
  assert.match(djHtml, /id="btnLyricPlus"/);
  assert.match(djHtml, /id="pcLyricOffsetLabel"/);
  assert.doesNotMatch(djHtml, /id="pcLyricsCard"/);
  assert.match(djHtml, /<meta\s+name="color-scheme"\s+content="light"/i);
  // 主题与外观独立页、机台底座 / 非直管 Fever 选配区与 12.0x 流速上限契约
  assert.match(djHtml, /data-view="theme"/);
  assert.match(djHtml, /id="view-theme"/);
  assert.match(djHtml, /id="deckStyleGrid"/);
  assert.match(djHtml, /id="feverStyleGrid"/);
  assert.match(djHtml, /id="themePreviewCanvas"/);
  assert.match(djHtml, /id="speedRange"[^>]*max="12\.0"/);
  assert.match(djHtml, /id="mobileSpeedRange"[^>]*max="12\.0"/);
  assert.match(djHtml, /id="startSpeedRange"[^>]*max="12\.0"/);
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
  assert.match(djHallView, /fetchSongLeaderboard\(opt\.id,\s*\{\s*limit:\s*5\s*\}\)/);
  assert.match(await readFile(new URL('djxsl/js/main.js', root), 'utf8'), /state\.previewRankCache\.clear\(\)/);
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

  // Import Map 统一版本契约（v0.14：集中管理全部模块版本号，彻底消除双实例撕裂）
  assert.match(djHtml, /src="js\/main\.js\?v=50"/);
  assert.equal(DJXSL_IMPORT_MAP['#engine/game-engine'], './js/game-engine.js?v=37');
  assert.equal(DJXSL_IMPORT_MAP['#trainer/trainer-view'], './js/trainer-view.js?v=11');
  assert.equal(DJXSL_IMPORT_MAP['#trainer/trainer-engine'], './js/trainer-engine.js?v=8');
  assert.equal(DJXSL_IMPORT_MAP['#core/chart-schema'], './js/chart-schema.js?v=15');
  assert.equal(DJXSL_IMPORT_MAP['#engine/outro-fade'], './js/engine/outro-fade.js?v=1');
  assert.equal(DJXSL_IMPORT_MAP['#editor/chart-editor'], './js/chart-editor.js?v=12');
  assert.equal(DJXSL_IMPORT_MAP['#core/play-themes'], './js/play-themes.js?v=13');
  assert.equal(DJXSL_IMPORT_MAP['#core/lyrics-sync'], './js/lyrics-sync.js?v=3');
  assert.equal(DJXSL_IMPORT_MAP['#core/voice-easter'], './js/voice-easter.js?v=3');
  assert.equal(DJXSL_IMPORT_MAP['#core/audio-preloader'], './js/audio-preloader.js?v=11');
  assert.equal(DJXSL_IMPORT_MAP['#core/archive-store'], './js/archive-store.js?v=11');
  assert.equal(DJXSL_IMPORT_MAP['#core/dan-rating'], './js/dan-rating.js?v=10');
  assert.equal(DJXSL_IMPORT_MAP['#core/utils'], './js/core/utils.js?v=2');
  assert.equal(DJXSL_IMPORT_MAP['#core/app-store'], './js/core/app-store.js?v=2');
  assert.equal(DJXSL_IMPORT_MAP['#core/share-link'], './js/core/share-link.js?v=1');
  assert.equal(DJXSL_IMPORT_MAP['#engine/note-renderer'], './js/engine/note-renderer.js?v=2');
  assert.equal(DJXSL_IMPORT_MAP['#ui/dom-refs'], './js/ui/dom-refs.js?v=3');
  assert.equal(DJXSL_IMPORT_MAP['#ui/settings-dialog'], './js/ui/settings-dialog.js?v=3');
  assert.equal(DJXSL_IMPORT_MAP['#ui/theme-studio-view'], './js/ui/theme-studio-view.js?v=4');
  assert.equal(DJXSL_IMPORT_MAP['#ui/editor-view'], './js/ui/editor-view.js?v=3');
  assert.equal(DJXSL_IMPORT_MAP['#core/song-catalog-service'], './js/core/song-catalog-service.js?v=2');
  assert.equal(DJXSL_IMPORT_MAP['#ui/play-view'], './js/ui/play-view.js?v=3');
  assert.match(djAppStore, /scrollWarnSec:\s*1\.8,/);
  // 自定义改键回归守卫：必须在 window 捕获阶段监听 keydown，并在重绘后恢复监听按钮焦点，且拦截 Esc cancel
  assert.match(djSettings, /window\.addEventListener\('keydown',\s*\(e\)\s*=>\s*\{\s*if\s*\(!els\.playSettingsDialog\?\.open\s*\|\|\s*!state\.listeningSlot\)\s*return;/);
  assert.match(djSettings, /querySelector\('\.keybind-slot\.listening'\)/);
  assert.match(djSettings, /els\.playSettingsDialog\.addEventListener\('cancel'/);
  assert.match(djAppStore, /DEFAULT_SETTINGS\s*=\s*\{[\s\S]*?speed:\s*2\.8,/);
  assert.match(djAppStore, /perspectiveTilt:\s*IS_MOBILE_PLATFORM\s*\?\s*42\s*:\s*0/);
  assert.match(djHallView, /els\.npsSvg\.setAttribute\('hidden',\s*''\)/);
  assert.match(djHallView, /els\.npsSvg\.removeAttribute\('hidden'\)/);
  assert.doesNotMatch(djHallView, /els\.npsSvg\.hidden\s*=/);
  assert.match(djPlayView, /function\s+isMobilePortraitLocked\s*\(/);

  // 回归守卫：全量 djxsl/js/**/*.js 中所有 els.<prop> 必须都在 DOM_IDS 注册且存在于 index.html
  const htmlIds = new Set([...djHtml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const domMatch = djDomRefs.match(/export const DOM_IDS = Object\.freeze\(\[([\s\S]*?)\]\);/);
  assert.ok(domMatch, 'DOM_IDS array must exist in ui/dom-refs.js');
  const boundIds = new Set([...domMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
  const allJsFiles = await listDjxslJsFiles();
  const usedEls = new Set();
  for (const fp of allJsFiles) {
    if (fp.endsWith('trainer-view.js')) continue; // trainerView 维护独立 this.els
    const code = await readFile(fp, 'utf8');
    for (const m of code.matchAll(/\bels\.([A-Za-z0-9_]+)/g)) usedEls.add(m[1]);
  }
  const unbound = [...usedEls].filter((k) => !boundIds.has(k));
  const missingInHtml = [...usedEls].filter((k) => !htmlIds.has(k));
  assert.deepEqual(unbound, [], `els.* missing from DOM_IDS: ${unbound.join(', ')}`);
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

test('high scroll speeds (10x/12x), audio output latency compensation, SIDE TRACK warnings, and all theme/skin combos render cleanly', async () => {
  await createEngineHarness(async ({ fakeAudioCtx }) => {
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas() });
    const pcGeo = { isM8: false, top: 0, judgeY: 670 };
    engine.speed = 10.0;
    const approach10 = pcGeo.judgeY / engine.getEffectivePxPerMs(pcGeo);
    engine.speed = 12.0;
    const approach12 = pcGeo.judgeY / engine.getEffectivePxPerMs(pcGeo);
    assert.ok(approach10 < 300 && approach10 > 260, `10x approach expected ~279ms, got ${approach10}`);
    assert.ok(approach12 < 245 && approach12 > 220, `12x approach expected ~232ms, got ${approach12}`);

    // 音频硬件延迟自动补偿（baseLatency=0.012, outputLatency=0.048 => 60ms）
    engine.setChart(normalizeChart({
      id: 'latency-side-test',
      songId: 0,
      mode: '4B',
      durationMs: 6000,
      notes: [
        { id: 'sL', timeMs: 2500, lane: 'L', type: 'side' },
        { id: 'sR', timeMs: 4200, lane: 'R', type: 'side_hold', endMs: 4800 },
        { id: 't0', timeMs: 1200, lane: 0, type: 'tap' },
        { id: 'h1', timeMs: 1500, lane: 1, type: 'hold', endMs: 2000 },
      ],
    }));
    engine.ensureAudioContext();
    engine.audioBuffer = { duration: 10 };
    engine.running = true;
    engine.paused = false;
    engine.audioStarted = true;
    engine.startSongMs = 1000;
    engine.startCtxTime = 0;
    fakeAudioCtx.currentTime = 0.5;
    fakeAudioCtx.baseLatency = 0;
    fakeAudioCtx.outputLatency = 0;
    assert.equal(engine.getAudioOutputLatencySec(), 0);
    assert.ok(Math.abs(engine.getClockMs() - 1500) < 0.01);

    engine._lastMonotonicClockMs = null;
    fakeAudioCtx.baseLatency = 0.012;
    fakeAudioCtx.outputLatency = 0.048;
    assert.ok(Math.abs(engine.getAudioOutputLatencySec() - 0.06) < 0.001);
    assert.ok(Math.abs(engine.getClockMs() - 1440) < 0.1, 'clock must subtract 60ms audio output latency');

    // SIDE TRACK 提前高亮预警窗口（1600ms）
    const wFar = engine.computeSideTrackWarnings(500, 1600);
    assert.equal(wFar.L.active, false);
    assert.equal(wFar.R.active, false);
    const wLeft = engine.computeSideTrackWarnings(1200, 1600);
    assert.equal(wLeft.L.active, true);
    assert.equal(wLeft.L.urgent, false);
    assert.equal(wLeft.R.active, false);
    const wUrgent = engine.computeSideTrackWarnings(2100, 1600);
    assert.equal(wUrgent.L.active, true);
    assert.equal(wUrgent.L.urgent, true);
    const wRightHold = engine.computeSideTrackWarnings(3500, 1600);
    assert.equal(wRightHold.R.active, true);
    assert.equal(wRightHold.R.isHold, true);

    // 验证 4B 与 6B 侧轨完全独立：4B 绑定 S/L 与 6B 主轨 S/L 互不冲突
    engine.setKeyBindings({
      '4B': ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
      side4B: ['KeyS', 'KeyL'],
      '6B': ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
      side6B: ['ShiftLeft', 'ShiftRight'],
    });
    engine.setChart(normalizeChart({ id: 'indep-4b', songId: 0, mode: '4B', durationMs: 5000, notes: [{ id: 'a', timeMs: 1000, lane: 0, type: 'tap' }] }));
    assert.deepEqual(engine.getSideKeyLabels('4B'), ['S', 'L']);
    assert.equal(engine.laneFromKeyCode('KeyS'), 'L');
    assert.equal(engine.laneFromKeyCode('KeyL'), 'R');
    engine.setChart(normalizeChart({ id: 'indep-6b', songId: 0, mode: '6B', durationMs: 5000, notes: [{ id: 'b', timeMs: 1000, lane: 0, type: 'tap' }] }));
    assert.deepEqual(engine.getSideKeyLabels('6B'), ['L⇧', 'R⇧']);
    assert.equal(engine.laneFromKeyCode('KeyS'), 0);
    assert.equal(engine.laneFromKeyCode('KeyL'), 5);
    assert.equal(engine.laneFromKeyCode('ShiftLeft'), 'L');
    assert.equal(engine.laneFromKeyCode('ShiftRight'), 'R');

    // 全部 6 套完整一体化主题、独立分层透明精灵磁盘完整性守卫与 SIDE TRACK 安全带断言
    assert.equal(PLAY_THEMES.length, 6);
    assert.equal(DECK_STYLES.length, 6);
    assert.equal(FEVER_STYLES.length, 6);
    assert.equal(NOTE_SKINS.length, 6);
    assert.equal(HOLD_STYLES.length, 4);
    assert.equal(SIDE_ALERT_STYLES.length, 4);

    const assertAssetExists = (relUrl, label) => {
      const cleanRel = String(relUrl || '').split('?')[0];
      assert.ok(cleanRel, `missing asset URL for ${label}`);
      const absUrl = new URL(`djxsl/${cleanRel}`, root);
      assert.ok(existsSync(absUrl), `asset file not found for ${label}: ${cleanRel}`);
    };
    for (const t of PLAY_THEMES) {
      assertAssetExists(t.conceptUrl, `theme concept ${t.id}`);
      assert.ok(t.preset && t.preset.deckStyle && t.preset.feverStyle && t.preset.noteSkin, `theme ${t.id} missing preset`);
    }
    for (const d of DECK_STYLES) {
      assertAssetExists(d.thumbUrl, `deck thumb ${d.id}`);
      for (const reqPart of ['chassis', 'keyOuter', 'keyInner', 'keySide', 'gaugeSpeed', 'displayScore', 'badgeMode']) {
        assertAssetExists(d.assets?.[reqPart], `deck ${d.id}.${reqPart}`);
      }
    }
    for (const f of FEVER_STYLES) {
      assertAssetExists(f.thumbUrl, `fever thumb ${f.id}`);
      if (f.id !== 'minimal-rail') assertAssetExists(f.spriteUrl, `fever sprite ${f.id}`);
    }
    for (const n of NOTE_SKINS) {
      assertAssetExists(n.outerAssetUrl, `note outer ${n.id}`);
      assertAssetExists(n.innerAssetUrl, `note inner ${n.id}`);
    }
    assertAssetExists(SIDE_NOTE_ASSET_URL, 'side note sprite');

    // SIDE TRACK 预警安全纵坐标断言（永不碰撞中央 COMBO 与下方 MAX 100%）
    for (const mockH of [560, 640, 780]) {
      const g = engine.getTrackGeometry(960, mockH);
      const comboY = g.judgeY - 210;
      const by = engine.getSideWarningBoxY(g, 66);
      assert.ok(by >= 68, `H=${mockH} side warning top ${by} must be >= 68`);
      assert.ok(by + 66 <= comboY - 20, `H=${mockH} side warning bottom ${by + 66} must stay above COMBO (${comboY})`);
    }

    engine.setChart(normalizeChart({
      id: 'sv-render-check',
      songId: 0,
      mode: '4B',
      durationMs: 6000,
      scrollChanges: [
        { timeMs: 2500, speedMult: 0.72, label: 'SLOW' },
        { timeMs: 4500, speedMult: 1.25, label: 'ACCEL' },
      ],
      notes: [
        { id: 't1', timeMs: 2200, lane: 0, type: 'tap' },
        { id: 's1', timeMs: 2800, lane: 'L', type: 'side' },
      ],
    }));
    engine.currentSongMs = 1500;
    engine.feverGauge = 72;
    engine.feverMult = 1;
    for (const mode of ['4B', '6B']) {
      engine.chart.mode = mode;
      for (const d of DECK_STYLES) {
        for (const f of FEVER_STYLES) {
          engine.setVisualStyle({ deckStyle: d.id, feverStyle: f.id });
          engine.renderFrame();
        }
      }
    }
    engine.chart.mode = '4B';
    engine.feverMult = 2;
    for (const t of PLAY_THEMES) {
      for (const n of NOTE_SKINS) {
        for (const h of HOLD_STYLES) {
          for (const a of SIDE_ALERT_STYLES) {
            engine.setVisualStyle({ playTheme: t.id, noteSkin: n.id, holdStyle: h.id, sideAlertStyle: a.id });
            engine.renderFrame();
          }
        }
      }
    }
  });
});

// =============================================================================
// 7. v0.5 修饰器、音效包、同步歌词、手机 M8 四主题与社区制谱审核严格隔离测试
// =============================================================================

test('v0.5 modifiers, 6 hitsound packs, and LyricsSyncController', async () => {
  await createEngineHarness(async ({ fakeAudioCtx }) => {
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas() });

    // MIRROR：4B [0, 1, L, R] -> [3, 2, R, L]
    const pcChart = normalizeChart({
      id: 'mod-pc-test',
      songId: 0,
      mode: '4B',
      durationMs: 6000,
      notes: [
        { id: 'n0', timeMs: 1000, lane: 0, type: 'tap' },
        { id: 'n1', timeMs: 1500, lane: 1, type: 'tap' },
        { id: 'n2', timeMs: 2000, lane: 'L', type: 'side' },
        { id: 'n3', timeMs: 2500, lane: 'R', type: 'side' },
      ],
    });
    engine.setChart(pcChart);
    engine.setModifiers({ mirror: true });
    assert.deepEqual(
      engine.notesState.map((s) => s.lane),
      [3, 2, 'R', 'L']
    );

    // MIRROR：M8 span=2 lane=0 -> lane=6
    const m8Chart = normalizeChart({
      id: 'mod-m8-test',
      songId: 0,
      mode: 'M8',
      durationMs: 6000,
      notes: [
        { id: 'm0', timeMs: 1000, lane: 0, span: 2, type: 'tap' },
      ],
    });
    engine.setChart(m8Chart);
    engine.setModifiers({ mirror: true });
    assert.equal(engine.notesState[0].lane, 6);

    // RANDOM：4B 保持相同物量与合法轨道，且生成非恒等置换
    engine.setChart(pcChart);
    engine.setModifiers({ random: true });
    const mainNotes = engine.notesState.filter((n) => typeof n.lane === 'number');
    assert.equal(mainNotes.length, 2);
    assert.ok(mainNotes.every((n) => n.lane >= 0 && n.lane <= 3));
    const perm = engine._buildRandomLanePerm(4);
    assert.equal(new Set(perm).size, 4);
    assert.ok(perm.some((v, idx) => v !== idx), 'random perm must not be identity');

    // HIDDEN / SUDDEN / AUTOPLAY 渲染不报错
    engine.setModifiers({ hidden: true, sudden: true, autoplay: true });
    engine.currentSongMs = 1200;
    engine.renderFrame();

    // 6 套音效包 + auto 联动主题
    assert.equal(HITSOUND_PACKS.length, 7);
    assert.equal(resolveHitsoundPackId('auto', 'cyber-respect'), 'cyber-pulse');
    assert.equal(resolveHitsoundPackId('auto', 'piano-concert'), 'piano-felt');
    assert.equal(resolveHitsoundPackId('unknown-pack'), 'forest-crisp');

    const synth = new HitsoundSynth(() => fakeAudioCtx);
    for (const pack of HITSOUND_PACKS) {
      if (pack.id === 'auto') continue;
      synth.playTap(pack.id, false, 0.7);
      synth.playTap(pack.id, true, 0.7);
      synth.playCritical(pack.id, false, 0.7);
      synth.playCatch(pack.id, 0.7);
      synth.playHoldEnd(pack.id, false, 0.7);
      synth.playFever(pack.id, 0.7);
    }
  });

  // LyricsSyncController：使用磁盘真实 data/lyrics/tracks/song-1.json 与对应 source
  const trackText = await readFile(new URL('data/lyrics/tracks/song-1.json', root), 'utf8');
  const trackJson = JSON.parse(trackText);
  const sourceId = Number(trackJson?.match?.sourceId);
  assert.ok(Number.isSafeInteger(sourceId) && sourceId > 0, 'song-1 must have matched sourceId');
  const sourceText = await readFile(new URL(`data/lyrics/sources/${sourceId}.json`, root), 'utf8');

  await withPatchedGlobals(
    {
      fetch: async (url) => {
        const u = String(url);
        if (u.endsWith('data/lyrics/tracks/song-1.json')) {
          return new Response(trackText, { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (u.endsWith(`data/lyrics/sources/${sourceId}.json`)) {
          return new Response(sourceText, { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('not found', { status: 404 });
      },
    },
    async () => {
      const ctrl = new LyricsSyncController();
      const res = await ctrl.loadForSong({ songId: 1 });
      assert.equal(res.ok, true);
      assert.equal(ctrl.status, 'ready');
      assert.ok(ctrl.lines.length >= 2);

      // 前奏阶段返回 isIntro
      const intro = ctrl.getActiveLine(0);
      assert.equal(intro.isIntro, true);
      assert.equal(intro.currentText, '');
      assert.ok(intro.nextText.length > 0);

      // 曲中某个有效时间点返回非空歌词
      const sampleLine = ctrl.lines[Math.min(5, ctrl.lines.length - 1)];
      const sampleMs = Math.max(0, (Number(sampleLine.t) + 0.5 + (ctrl.useLocalAlignment ? 0 : ctrl.offsetSec)) * 1000);
      const mid = ctrl.getActiveLine(sampleMs);
      assert.ok(mid.currentText.length > 0, `expected non-empty lyric at ${sampleMs}ms`);

      // ±0.5s 微调与重置
      assert.equal(ctrl.adjustOffset(0.5), 0.5);
      assert.equal(ctrl.adjustOffset(-0.5), 0);
      ctrl.adjustOffset(1.5);
      ctrl.resetUserAdjust();
      assert.equal(ctrl.userAdjustSec, 0);
    }
  );
});

test('v0.5 mobile M8 4 themes asset integrity and renderFrame', async () => {
  assert.equal(DEFAULT_MOBILE_THEME, 'mobile-minimal');
  assert.deepEqual(
    MOBILE_THEMES.map((t) => t.id),
    ['mobile-minimal', 'mobile-forest-firefly', 'mobile-halo-horizon', 'mobile-starlit-grand']
  );

  for (const theme of MOBILE_THEMES) {
    assert.equal(getMobileTheme(theme.id).id, theme.id);
    if (theme.bgUrl) {
      const rel = theme.bgUrl.split('?')[0];
      assert.ok(existsSync(new URL(`djxsl/${rel}`, root)), `missing mobile theme bgUrl: ${rel}`);
    }
    if (theme.conceptUrl) {
      const rel = theme.conceptUrl.split('?')[0];
      assert.ok(existsSync(new URL(`djxsl/${rel}`, root)), `missing mobile theme conceptUrl: ${rel}`);
    }
  }

  await createEngineHarness(async () => {
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas() });
    engine.setChart(normalizeChart({
      id: 'm8-themes-render',
      songId: 1,
      mode: 'M8',
      durationMs: 8000,
      notes: [
        { id: 't1', timeMs: 1200, lane: 0, span: 2, type: 'tap' },
        { id: 'h1', timeMs: 1800, lane: 2, span: 2, type: 'hold', endMs: 2600 },
        { id: 'c1', timeMs: 3000, lane: 4, span: 2, type: 'catch' },
        { id: 'k1', timeMs: 3400, lane: 6, span: 2, type: 'critical' },
      ],
    }));
    engine.setLyricsState({ show: true, line: { currentText: '测试歌词', nextText: '下一句' } });
    engine.currentSongMs = 1500;
    for (const theme of MOBILE_THEMES) {
      engine.setMobileTheme(theme.id);
      for (const tilt of [0, 42]) {
        engine.perspectiveTilt = tilt;
        engine.renderFrame();
      }
    }
  });
});

test('v0.5 community charts API strict pending isolation, mine visibility, and admin review flow', async () => {
  const bucket = createTestBucket();
  const env = {
    xsl_buttons: bucket,
    BUTTONS_ADMIN_SECRET: 'test-secret-0123456789',
    BUTTONS_ADMIN_USER: 'admin',
    BUTTONS_ADMIN_PASS: 'pass1234',
  };
  const adminToken = await makeToken(env, 'admin', 'pass1234');
  assert.ok(adminToken, 'adminToken must be minted');

  const visitorA = 'visitor-alpha-0123456789';
  const visitorB = 'visitor-bravo-9876543210';

  const makeNotes = (count = 12) => Array.from({ length: count }, (_, i) => ({
    id: `n${i + 1}`,
    timeMs: 1000 + i * 350,
    lane: i % 4,
    type: 'tap',
  }));

  const validChart = {
    songId: 1,
    songTitle: '测试社区曲目',
    artist: '小松绿',
    mode: '4B',
    level: 6,
    bpm: 128,
    durationMs: 25000,
    notes: makeNotes(12),
  };

  const req = (url, opts = {}) => new Request(url, opts);

  // OPTIONS -> 204
  const optRes = await cmOptions();
  assert.equal(optRes.status, 204);

  // POST 缺少 visitor -> 400
  const noVisitor = await cmPost({
    request: req('https://example.test/api/djxsl/community-charts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chart: validChart }),
    }),
    env,
  });
  assert.equal(noVisitor.status, 400);

  // POST 音符不足 (<10) -> 400
  const tooFew = await cmPost({
    request: req('https://example.test/api/djxsl/community-charts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-djxsl-visitor': visitorA },
      body: JSON.stringify({ chart: { ...validChart, notes: makeNotes(5) } }),
    }),
    env,
  });
  assert.equal(tooFew.status, 400);

  // POST 伪造 status: 'approved' 仍强制 pending，且不泄露 visitorHash
  const createRes = await cmPost({
    request: req('https://example.test/api/djxsl/community-charts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-djxsl-visitor': visitorA },
      body: JSON.stringify({
        title: '测试投稿',
        charter: '谱师A',
        status: 'approved',
        chart: { ...validChart, status: 'approved' },
      }),
    }),
    env,
  });
  assert.equal(createRes.status, 201);
  const createText = await createRes.text();
  assert.equal(createText.includes('visitorHash'), false);
  const created = JSON.parse(createText);
  assert.equal(created.ok, true);
  assert.equal(created.item.status, 'pending');
  const chartId = created.item.id;
  assert.ok(chartId);

  // 公开 GET 严禁返回 pending
  const pub0 = await (await cmGet({ request: req('https://example.test/api/djxsl/community-charts'), env })).json();
  assert.equal(pub0.items.length, 0);

  // GET ?mine=1 仅本人可见
  const mineA = await (await cmGet({
    request: req('https://example.test/api/djxsl/community-charts?mine=1', { headers: { 'x-djxsl-visitor': visitorA } }),
    env,
  })).text();
  assert.equal(mineA.includes('visitorHash'), false);
  assert.equal(JSON.parse(mineA).items.length, 1);

  const mineB = await (await cmGet({
    request: req('https://example.test/api/djxsl/community-charts?mine=1', { headers: { 'x-djxsl-visitor': visitorB } }),
    env,
  })).json();
  assert.equal(mineB.items.length, 0);

  // GET ?id= 匿名 / Visitor B -> 403；Visitor A -> 200
  const idAnon = await cmGet({ request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`), env });
  assert.equal(idAnon.status, 403);
  const idB = await cmGet({
    request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`, { headers: { 'x-djxsl-visitor': visitorB } }),
    env,
  });
  assert.equal(idB.status, 403);
  const idA = await cmGet({
    request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`, { headers: { 'x-djxsl-visitor': visitorA } }),
    env,
  });
  assert.equal(idA.status, 200);
  const idAData = await idA.json();
  assert.equal(idAData.chart.notes.length, 12);

  // 未授权 admin scope / PATCH -> 401
  assert.equal((await cmGet({ request: req('https://example.test/api/djxsl/community-charts?scope=admin'), env })).status, 401);
  assert.equal((await cmPatch({
    request: req('https://example.test/api/djxsl/community-charts', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: chartId, action: 'approve' }),
    }),
    env,
  })).status, 401);

  // 管理员读取待审列表与单谱 -> 200
  const adminList = await (await cmGet({
    request: req('https://example.test/api/djxsl/community-charts?scope=admin', {
      headers: { authorization: `Bearer ${adminToken}` },
    }),
    env,
  })).json();
  assert.equal(adminList.items.length, 1);
  assert.equal((await cmGet({
    request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`, {
      headers: { authorization: `Bearer ${adminToken}` },
    }),
    env,
  })).status, 200);

  // 管理员 approve -> 全服公开
  const approveRes = await (await cmPatch({
    request: req('https://example.test/api/djxsl/community-charts', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ id: chartId, action: 'approve' }),
    }),
    env,
  })).json();
  assert.equal(approveRes.item.status, 'approved');
  const pub1 = await (await cmGet({ request: req('https://example.test/api/djxsl/community-charts'), env })).json();
  assert.equal(pub1.items.length, 1);
  assert.equal((await cmGet({ request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`), env })).status, 200);

  // 已公开谱面本人不可直接删除 -> 403
  assert.equal((await cmDelete({
    request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`, {
      method: 'DELETE',
      headers: { 'x-djxsl-visitor': visitorA },
    }),
    env,
  })).status, 403);

  // 管理员 unpublish -> 回到 pending，公开列表清零
  const unpubRes = await (await cmPatch({
    request: req('https://example.test/api/djxsl/community-charts', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ id: chartId, action: 'unpublish' }),
    }),
    env,
  })).json();
  assert.equal(unpubRes.item.status, 'pending');
  assert.equal((await (await cmGet({ request: req('https://example.test/api/djxsl/community-charts'), env })).json()).items.length, 0);

  // 管理员 reject -> 本人 mine=1 可见驳回原因
  const rejRes = await (await cmPatch({
    request: req('https://example.test/api/djxsl/community-charts', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ id: chartId, action: 'reject', rejectReason: '节奏需微调' }),
    }),
    env,
  })).json();
  assert.equal(rejRes.item.status, 'rejected');
  assert.equal((await (await cmGet({ request: req('https://example.test/api/djxsl/community-charts'), env })).json()).items.length, 0);
  const mineARej = await (await cmGet({
    request: req('https://example.test/api/djxsl/community-charts?mine=1', { headers: { 'x-djxsl-visitor': visitorA } }),
    env,
  })).json();
  assert.equal(mineARej.items[0].status, 'rejected');
  assert.equal(mineARej.items[0].rejectReason, '节奏需微调');

  // Visitor B DELETE -> 403；Visitor A DELETE -> 200
  assert.equal((await cmDelete({
    request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`, {
      method: 'DELETE',
      headers: { 'x-djxsl-visitor': visitorB },
    }),
    env,
  })).status, 403);
  const delA = await cmDelete({
    request: req(`https://example.test/api/djxsl/community-charts?id=${chartId}`, {
      method: 'DELETE',
      headers: { 'x-djxsl-visitor': visitorA },
    }),
    env,
  });
  assert.equal(delA.status, 200);
  const mineAAfter = await (await cmGet({
    request: req('https://example.test/api/djxsl/community-charts?mine=1', { headers: { 'x-djxsl-visitor': visitorA } }),
    env,
  })).json();
  assert.equal(mineAAfter.items.length, 0);
});

// =============================================================================
// 8. v0.6 双端键型练习器（PC 27 + M8 12）、难度评估器与可调变速预警测试
// =============================================================================

test('v0.6/v0.7 pattern trainer engine, 27 PC + 24 M8 patterns, multi-finger chords, difficulty evaluator, and configurable SOFLAN warning lead', () => {
  assert.equal(PC_PATTERN_CATALOG.length, 27, 'PC trainer must have exactly 27 patterns');
  assert.equal(MOBILE_PATTERN_CATALOG.length, 24, 'Mobile M8 trainer must have exactly 24 patterns');

  const gen = new TrainerPatternGenerator();

  // 遍历全部 27 种 PC 键型（4B & 6B）
  for (const pat of PC_PATTERN_CATALOG) {
    for (const keyMode of [4, 6]) {
      gen.reset();
      const notes = gen.generateMeasure(0, 0, {
        platform: 'pc',
        patternId: pat.id,
        keyMode,
        bpm: pat.bpm,
        subdivision: 4,
        difficulty: 2,
        sideEnabled: true,
        sideLEnabled: true,
        sideREnabled: true,
        sideDensity: 0.5,
        enabledMainLanes: Array(keyMode).fill(true),
        mirror: false,
        swingRatio: 0,
        shuffleEvery4Measures: false,
      });
      assert.ok(Array.isArray(notes) && notes.length > 0, `PC pattern ${pat.id} (${keyMode}B) must generate notes`);
      const diff = evaluatePatternDifficulty({
        platform: 'pc',
        keyMode: `${keyMode}B`,
        patternId: pat.id,
        bpm: pat.bpm,
        subdivision: 4,
        difficulty: 2,
        sideEnabled: true,
        sideDensity: 0.5,
      });
      assert.ok(diff.score >= 1 && diff.score <= 18, `PC difficulty score out of range for ${pat.id}: ${diff.score}`);
    }
  }

  // 遍历全部 24 种手机 M8 键型（验证多指爆发与交错魔王键型真实输出）
  const maxSimultaneous = (list) => {
    const m = new Map();
    for (const n of list) {
      const k = Math.round(n.beatStart * 48);
      m.set(k, (m.get(k) || 0) + 1);
    }
    return Math.max(0, ...m.values());
  };
  for (const pat of MOBILE_PATTERN_CATALOG) {
    gen.reset();
    const notes = gen.generateMeasure(0, 0, {
      platform: 'mobile',
      patternId: pat.id,
      keyMode: 8,
      bpm: pat.bpm,
      subdivision: 4,
      difficulty: 2,
      mirror: false,
      swingRatio: 0,
      enabledMainLanes: Array(8).fill(true),
    });
    assert.ok(Array.isArray(notes) && notes.length > 0, `Mobile M8 pattern ${pat.id} must generate notes`);
    const diff = evaluatePatternDifficulty({
      platform: 'mobile',
      keyMode: 'M8',
      patternId: pat.id,
      bpm: pat.bpm,
      subdivision: 4,
      difficulty: 2,
    });
    assert.ok(diff.score >= 1 && diff.score <= 18, `M8 difficulty score out of range for ${pat.id}: ${diff.score}`);
    if (pat.id === 'm_chord_3k') assert.ok(maxSimultaneous(notes) >= 3, 'm_chord_3k must contain >=3-key chords');
    if (pat.id === 'm_chord_4k') assert.ok(maxSimultaneous(notes) >= 4, 'm_chord_4k must contain >=4-key chords');
    if (pat.id === 'm_dual_hold_trill') assert.ok(notes.filter((n) => n.type === 'hold').length >= 2, 'm_dual_hold_trill must contain dual holds');
    if (pat.id === 'm_boss_medley') assert.ok(maxSimultaneous(notes) >= 4 && diff.score >= 14.5, `m_boss_medley must be boss tier >=14.5 with >=4-key chords (got ${diff.score})`);
    if (pat.id === 'm_scissor_cross') assert.ok(diff.score >= 14.5, `m_scissor_cross must be boss tier >=14.5 (got ${diff.score})`);
  }

  // 无缝 BPM 切换连续性
  const clock = new TrainerTimingClock();
  clock.start(120);
  const t4Before = clock.beatToMs(4);
  assert.equal(Math.round(t4Before), 2000);
  clock.scheduleBpmChange(4, 150);
  assert.equal(Math.round(clock.beatToMs(4)), 2000, 'anchor beat time must stay continuous');
  assert.equal(Math.round(clock.beatToMs(8)), 3600, '4 beats at 150 BPM must take 1600ms');
  assert.ok(Math.abs(clock.msToBeat(3600) - 8) < 1e-6);

  // 判定窗严格度与弱点轨道诊断
  const judge = new TrainerJudgeEngine();
  judge.reset('pc', 4);
  judge.tier = 'normal';
  assert.equal(judge.evaluateOffset(18), 100);
  judge.tier = 'max';
  assert.ok(judge.evaluateOffset(18) < 100, 'max tier window must be stricter than normal');
  judge.recordHit(0, 100, -2);
  judge.recordHit(2, 70, 22);
  judge.recordBreak(2);
  const weak = judge.getWeakestLanes(1);
  assert.equal(weak[0]?.lane, 2, 'lane 2 must be flagged as weakest');

  // DJMaxGameEngine 默认 1.8s 变速预警 & 自定义提前时间
  const svEng = new DJMaxGameEngine(createMockCanvas(), { mode: '4B' });
  assert.equal(svEng.scrollWarnLeadMs, 1800);
  svEng._buildScrollMap([{ timeMs: 5000, speedMult: 1.5 }]);
  assert.equal(svEng.getUpcomingScrollChange(3000), null, '2000ms away must be outside default 1800ms window');
  assert.equal(svEng.getUpcomingScrollChange(3300)?.speedMult, 1.5, '1700ms away must trigger default 1800ms warning');
  svEng.scrollWarnLeadMs = 3000;
  assert.equal(svEng.getUpcomingScrollChange(2100)?.speedMult, 1.5, '2900ms away must trigger custom 3000ms warning');
});

test('v0.7 Xiaosonglu trainer voice pack assets, harmony mapping, and graceful non-browser fallback', async () => {
  assert.equal(TRAINER_VOICE_PACKS.length, 7);
  const voiceDir = new URL('djxsl/assets/trainer-voices/', root);
  const expectedFiles = ['xsl-la.mp3', 'xsl-jiang.mp3', 'xsl-nya.mp3', 'xsl-da.mp3', 'xsl-wa.mp3', 'xsl-side-l.mp3', 'xsl-side-r.mp3'];
  const actual = (await readdir(voiceDir)).sort();
  assert.deepEqual(actual, expectedFiles.slice().sort());
  let totalBytes = 0;
  for (const f of expectedFiles) {
    const buf = await readFile(new URL(f, voiceDir));
    assert.ok(buf.length > 500 && buf.length < 60 * 1024, `${f} size ${buf.length} bytes out of range`);
    totalBytes += buf.length;
  }
  assert.ok(totalBytes < 250 * 1024, `voice pack total size ${totalBytes} must be < 250KB`);

  const ta = new TrainerAudio();
  assert.equal(ta.voicePack, 'jiang');
  assert.equal(ta.voiceBgEnabled, true);
  assert.equal(ta._semitoneForLane(0, 4, 0), -2);
  assert.notEqual(ta._semitoneForLane(0, 4, 1), ta._semitoneForLane(0, 4, 0));
  // 无浏览器 AudioContext 时优雅降级不抛异常
  await ta.preloadVoices('jiang');
  ta.playBeat(0, false, 0);
  ta.playHit(false, false, false, 0, 4, 0);
  ta.playHit(true, false, false, 100, 4, 0);
});

test('v0.8 restrained PC side track budget, cooldown gap, and same-hand ±85ms collision-free audit', async () => {
  const packFiles = (await readdir(new URL('djxsl/charts/packs/', root)))
    .filter((f) => /^pc-\d+\.json$/.test(f))
    .sort();
  assert.equal(packFiles.length, 16, 'must have 16 PC shard packs');
  const scFiles = (await readdir(new URL('djxsl/charts/', root)))
    .filter((f) => /^sc-.+\.json$/.test(f))
    .sort();
  assert.equal(scFiles.length, 26, 'must have 26 standalone PC SC charts');

  const limits = {
    '4B:MAXIMUM': { maxSides: 10, minGapMs: 7500 },
    '6B:MAXIMUM': { maxSides: 12, minGapMs: 6500 },
    '4B:SC': { maxSides: 18, minGapMs: 4800 },
    '6B:SC': { maxSides: 20, minGapMs: 4200 },
  };

  let checkedPcCharts = 0;
  let totalCheckedSides = 0;
  let sameHandCollisions = 0;

  const auditPcChart = (label, rawChart) => {
    const ch = normalizeChart(rawChart);
    if (ch.platform !== 'pc') return;
    checkedPcCharts += 1;
    const sides = ch.notes
      .filter((n) => n.type === 'side' || n.type === 'side_hold')
      .sort((a, b) => a.timeMs - b.timeMs);

    if (ch.difficulty === 'NORMAL' || ch.difficulty === 'MIDDLE' || ch.difficulty === 'HARD') {
      assert.equal(sides.length, 0, `${label} NM/MD/HD must have 0 side notes, got ${sides.length}`);
      return;
    }

    const key = `${ch.mode}:${ch.difficulty}`;
    const lim = limits[key];
    assert.ok(lim, `unexpected PC chart key ${key} for ${label}`);
    assert.ok(
      sides.length <= lim.maxSides,
      `${label} (${key}) side count ${sides.length} exceeds restrained cap ${lim.maxSides}`
    );

    const lc = ch.mode === '6B' ? 6 : 4;
    const half = lc / 2;
    const mainNotes = ch.notes.filter((n) => typeof n.lane === 'number');

    for (let i = 1; i < sides.length; i++) {
      const gap = sides[i].timeMs - sides[i - 1].timeMs;
      assert.ok(
        gap >= lim.minGapMs - 2,
        `${label} (${key}) side gap ${gap}ms < minGap ${lim.minGapMs}ms at ${sides[i].timeMs}ms`
      );
    }

    for (const s of sides) {
      totalCheckedSides += 1;
      const isLeft = s.lane === 'L';
      const sStart = s.timeMs;
      const sEnd = s.type === 'side_hold' ? (s.endMs || s.timeMs) : s.timeMs;
      for (const m of mainNotes) {
        const mLeft = m.lane < half;
        if (mLeft !== isLeft) continue;
        const mStart = m.timeMs;
        const mEnd = m.type === 'hold' ? (m.endMs || m.timeMs) : m.timeMs;
        if (mStart <= sEnd + 85 && mEnd >= sStart - 85) {
          sameHandCollisions += 1;
          break;
        }
      }
    }
  };

  for (const file of packFiles) {
    const pack = JSON.parse(await readFile(new URL(`djxsl/charts/packs/${file}`, root), 'utf8'));
    for (const [cid, raw] of Object.entries(pack.charts || {})) {
      auditPcChart(`${file}:${cid}`, raw);
    }
  }
  for (const file of scFiles) {
    const raw = JSON.parse(await readFile(new URL(`djxsl/charts/${file}`, root), 'utf8'));
    auditPcChart(file, raw);
  }

  assert.equal(checkedPcCharts, 1825, 'must audit all 1825 PC charts');
  assert.ok(totalCheckedSides > 0, 'PC MX/SC charts must retain restrained side accents');
  assert.equal(sameHandCollisions, 0, `expected 0 same-hand ±85ms side collisions, found ${sameHandCollisions}`);
});

test('v0.8 failed holds (missed / early release / head BREAK) remain dimmed while scrolling past judgement line with zero double penalty', async () => {
  const createTracingCanvas = () => {
    const c = createMockCanvas();
    const rawGetCtx = c.getContext.bind(c);
    const baseCtx = rawGetCtx('2d');
    const calls = { dimFills: 0 };
    const origFillRect = baseCtx.fillRect.bind(baseCtx);
    const origCreateLinear = baseCtx.createLinearGradient.bind(baseCtx);
    baseCtx.createLinearGradient = (...args) => {
      const grad = origCreateLinear(...args);
      const origAdd = grad.addColorStop.bind(grad);
      grad.addColorStop = (stop, color) => {
        if (String(color).includes('76, 82, 92') || String(color).includes('112, 118, 128')) {
          calls.dimFills += 1;
        }
        return origAdd(stop, color);
      };
      return grad;
    };
    baseCtx.fillRect = (...args) => {
      const fs = String(baseCtx.fillStyle || '');
      if (fs.includes('90, 96, 106') || fs.includes('148, 156, 168')) {
        calls.dimFills += 1;
      }
      return origFillRect(...args);
    };
    c.getContext = () => baseCtx;
    c._trace = calls;
    return c;
  };

  await createEngineHarness(async ({ fakeAudioCtx }) => {
    const sumCounts = (c) => c.j100 + c.j90 + c.j80 + c.j70 + c.j50 + c.j1 + c.brk + c.sideMiss;

    // 1) 头部超时漏按（missed）：仅判 1 次 BREAK，变暗继续下落，直至尾部滑出屏幕后才停止绘制
    {
      const canvas = createTracingCanvas();
      const engine = new DJMaxGameEngine({ canvas });
      const chart = normalizeChart({
        id: 'dim-hold-missed',
        songId: 0,
        mode: '4B',
        durationMs: 10000,
        notes: [{ id: 'h1', timeMs: 1000, lane: 1, type: 'hold', endMs: 2400 }],
      });
      engine.setChart(chart);
      engine.ensureAudioContext();
      engine.running = true;
      engine.paused = false;
      engine.audioStarted = true;
      engine.currentSongMs = 1250; // > 1000 + JUDGE_WINDOW_MAX_MS(180)
      engine.updateGameplay(0.016);

      const h1 = engine.notesState[0];
      assert.equal(h1.missed, true);
      assert.equal(h1.tailDone, true);
      assert.equal(h1.failMs, 1000);
      assert.equal(engine._isHoldDimmed(h1), true);
      assert.equal(engine.counts.brk, 1);
      assert.equal(sumCounts(engine.counts), engine.judgedUnits);

      canvas._trace.dimFills = 0;
      engine.renderFrame();
      assert.ok(canvas._trace.dimFills > 0, 'missed hold must still render in dimmed gray style while on screen');

      // 继续推进至长条中段与尾端后，绝不追加第二次 BREAK
      engine.currentSongMs = 2000;
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1, 'missed hold must never trigger duplicate BREAK');
      canvas._trace.dimFills = 0;
      engine.renderFrame();
      assert.ok(canvas._trace.dimFills > 0, 'missed hold must keep rendering until tail exits screen');

      // 尾部彻底滚出屏幕底部后停止绘制
      engine.currentSongMs = 6000;
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1);
      canvas._trace.dimFills = 0;
      engine.renderFrame();
      assert.equal(canvas._trace.dimFills, 0, 'missed hold should stop drawing once tail scrolls off screen');
    }

    // 2) 中途提前松手（releasedEarly）：hold & side_hold 均记录 failMs 并以暗灰继续下落、零重复扣分
    {
      const canvas = createTracingCanvas();
      const engine = new DJMaxGameEngine({ canvas });
      const chart = normalizeChart({
        id: 'dim-hold-early-release',
        songId: 0,
        mode: '4B',
        durationMs: 10000,
        notes: [
          { id: 'h1', timeMs: 1000, lane: 1, type: 'hold', endMs: 2600 },
          { id: 'sh1', timeMs: 1000, lane: 'L', type: 'side_hold', endMs: 2600 },
        ],
      });
      engine.setChart(chart);
      engine.ensureAudioContext();
      engine.running = true;
      engine.paused = false;
      engine.audioStarted = true;
      engine.startSongMs = 1000;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress(1);
      engine.handleLanePress('L');
      fakeAudioCtx.currentTime = 0.5; // 1500ms 提前松手
      engine.handleLaneRelease(1);
      engine.handleLaneRelease('L');

      const [h1, sh1] = engine.notesState;
      assert.equal(h1.releasedEarly, true);
      assert.equal(sh1.releasedEarly, true);
      assert.ok(h1.failMs >= 1490 && h1.failMs <= 1510, `expected h1.failMs ~1500, got ${h1.failMs}`);
      assert.ok(sh1.failMs >= 1490 && sh1.failMs <= 1510, `expected sh1.failMs ~1500, got ${sh1.failMs}`);
      assert.equal(engine._isHoldDimmed(h1), true);
      assert.equal(engine._isHoldDimmed(sh1), true);
      assert.equal(engine.counts.brk, 1);
      assert.equal(engine.counts.sideMiss, 1);
      assert.equal(sumCounts(engine.counts), engine.judgedUnits);

      engine.currentSongMs = 1800;
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1);
      assert.equal(engine.counts.sideMiss, 1);
      canvas._trace.dimFills = 0;
      engine.renderFrame();
      assert.ok(canvas._trace.dimFills >= 2, 'both early-released hold and side_hold must render in dimmed gray');
    }

    // 3) 起按直接判 BREAK（headBroken）：同样变暗下落，不重复扣分
    {
      const canvas = createTracingCanvas();
      const engine = new DJMaxGameEngine({ canvas });
      const chart = normalizeChart({
        id: 'dim-hold-head-broken',
        songId: 0,
        mode: '4B',
        durationMs: 10000,
        notes: [{ id: 'h1', timeMs: 1000, lane: 2, type: 'hold', endMs: 2600 }],
      });
      engine.setChart(chart);
      engine.ensureAudioContext();
      engine.running = true;
      engine.paused = false;
      engine.audioStarted = true;
      engine.startSongMs = 1000;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0.185; // abs=185ms -> BREAK (175..195ms)
      engine.handleLanePress(2);

      const h1 = engine.notesState[0];
      assert.equal(h1.headBroken, true);
      assert.equal(h1.tailDone, true);
      assert.equal(engine._isHoldDimmed(h1), true);
      assert.equal(engine.counts.brk, 1);
      engine.currentSongMs = 1600;
      engine.updateGameplay(0.016);
      assert.equal(engine.counts.brk, 1, 'headBroken hold must never trigger duplicate BREAK');
      canvas._trace.dimFills = 0;
      engine.renderFrame();
      assert.ok(canvas._trace.dimFills > 0, 'headBroken hold must continue rendering in dimmed gray');
    }

    // 4) 正常按完的长条（tailDone && !_isHoldDimmed）：到尾端正常消失，不画暗灰
    {
      const canvas = createTracingCanvas();
      const engine = new DJMaxGameEngine({ canvas });
      const chart = normalizeChart({
        id: 'normal-hold-complete',
        songId: 0,
        mode: '4B',
        durationMs: 10000,
        notes: [{ id: 'h1', timeMs: 1000, lane: 0, type: 'hold', endMs: 1800 }],
      });
      engine.setChart(chart);
      engine.ensureAudioContext();
      engine.running = true;
      engine.paused = false;
      engine.audioStarted = true;
      engine.startSongMs = 1000;
      engine.startCtxTime = 0;
      fakeAudioCtx.currentTime = 0;
      engine.handleLanePress(0);
      engine.currentSongMs = 1850;
      engine.updateGameplay(0.016);

      const h1 = engine.notesState[0];
      assert.equal(h1.tailDone, true);
      assert.equal(engine._isHoldDimmed(h1), false);
      canvas._trace.dimFills = 0;
      engine.renderFrame();
      assert.equal(canvas._trace.dimFills, 0, 'completed hold must vanish normally without dimmed fill');
    }
  });

  // 5) 键型练习引擎 PatternTrainerSession 长条漏按与提前松手均写入 releaseMs 且不重复扣分
  {
    const session = new PatternTrainerSession();
    session.start({ platform: 'pc', keyMode: 4, patternId: 'side_hold_mix', bpm: 120 });
    const now = session.clock.getCachedTimeMs();
    const missedHold = {
      id: 'th-miss', lane: 0, type: 'hold', span: 1,
      timeStartMs: now + 200, timeEndMs: now + 1200,
      state: 'pending', isJudged: false,
    };
    const earlyHold = {
      id: 'th-early', lane: 1, type: 'hold', span: 1,
      timeStartMs: now + 200, timeEndMs: now + 1400,
      state: 'holding', isJudged: false,
    };
    session.activeNotes = [missedHold, earlyHold];
    // 模拟时间推进使 missedHold 超时漏按、earlyHold 在中段提前松手
    session.clock._cachedTimeMs = now + 500;
    session.clock.tick = () => now + 500;
    session.tick(500);
    assert.equal(missedHold.state, 'missed');
    assert.equal(missedHold.releaseMs, missedHold.timeStartMs);
    assert.equal(missedHold.isJudged, true);

    const breaksAfterMiss = session.judge.breaks;
    session.handleLaneRelease(1);
    assert.equal(earlyHold.state, 'released_early');
    assert.equal(earlyHold.releaseMs, now + 500);
    assert.equal(earlyHold.isJudged, true);
    assert.equal(session.judge.breaks, breaksAfterMiss + 1);

    // 再次 tick 不重复扣分
    session.tick(800);
    assert.equal(session.judge.breaks, breaksAfterMiss + 1);
  }
});

test('v0.9 mobile M8 catch-vs-tap/hold zero-overlap and arc corridor clearance audit', async () => {
  const mobPacks = (await readdir(new URL('djxsl/charts/packs/', root)))
    .filter((f) => /^mob-\d+\.json$/.test(f))
    .sort();
  assert.equal(mobPacks.length, 16, 'must have 16 mobile shard packs');
  const mobScFiles = (await readdir(new URL('djxsl/charts/', root)))
    .filter((f) => /^mob-sc-.+\.json$/.test(f))
    .sort();
  assert.equal(mobScFiles.length, 16, 'must have 16 standalone mobile SC charts');

  let checkedCharts = 0;
  let totalCatches = 0;
  let sameLaneViolations = 0;
  let adjViolations = 0;
  let corridorViolations = 0;

  const auditMobChart = (label, raw) => {
    const ch = normalizeChart(raw);
    if (ch.platform !== 'mobile' || ch.mode !== 'M8') return;
    checkedCharts += 1;
    const gap = ch.difficulty === 'SC' ? 110 : 135;
    const adjPad = 75;
    const corPad = 85;

    const catches = ch.notes.filter((n) => n.type === 'catch').sort((a, b) => a.timeMs - b.timeMs);
    const others = ch.notes.filter((n) => n.type !== 'catch').sort((a, b) => a.timeMs - b.timeMs);
    totalCatches += catches.length;

    let j = 0;
    for (const c of catches) {
      const ct = c.timeMs;
      const cl0 = c.lane;
      const cl1 = cl0 + Math.max(1, Number(c.span) || 1);
      while (j < others.length && ((others[j].type === 'hold' ? others[j].endMs : others[j].timeMs) < ct - gap)) {
        j += 1;
      }
      for (let k = j; k < others.length && others[k].timeMs <= ct + gap; k += 1) {
        const o = others[k];
        const os = o.timeMs;
        const oe = o.type === 'hold' ? (o.endMs || os) : os;
        const ol0 = o.lane;
        const ol1 = ol0 + Math.max(1, Number(o.span) || 1);
        if (Math.max(cl0, ol0) < Math.min(cl1, ol1)) {
          if (!(ct >= oe + gap || ct + gap <= os)) sameLaneViolations += 1;
        } else if (cl1 === ol0 || ol1 === cl0) {
          if (ct <= oe + adjPad && ct >= os - adjPad) adjViolations += 1;
        }
      }
    }

    // 连续 catch 引导连线走廊检查
    for (let i = 1; i < catches.length; i += 1) {
      const a = catches[i - 1];
      const b = catches[i];
      const dt = b.timeMs - a.timeMs;
      if (dt <= 0 || dt > 240 || Math.abs(b.lane - a.lane) > 2) continue;
      const cmin = Math.min(a.lane, b.lane);
      const cmax = Math.max(
        a.lane + Math.max(1, Number(a.span) || 1),
        b.lane + Math.max(1, Number(b.span) || 1)
      );
      const t0 = a.timeMs - corPad;
      const t1 = b.timeMs + corPad;
      for (const o of others) {
        const os = o.timeMs;
        if (os > t1) break;
        const oe = o.type === 'hold' ? (o.endMs || os) : os;
        if (oe < t0) continue;
        const ol0 = o.lane;
        const ol1 = ol0 + Math.max(1, Number(o.span) || 1);
        if (Math.max(cmin, ol0) < Math.min(cmax, ol1)) {
          corridorViolations += 1;
        }
      }
    }
  };

  for (const file of mobPacks) {
    const pack = JSON.parse(await readFile(new URL(`djxsl/charts/packs/${file}`, root), 'utf8'));
    for (const [cid, raw] of Object.entries(pack.charts || {})) {
      auditMobChart(`${file}:${cid}`, raw);
    }
  }
  for (const file of mobScFiles) {
    const raw = JSON.parse(await readFile(new URL(`djxsl/charts/${file}`, root), 'utf8'));
    auditMobChart(file, raw);
  }

  assert.equal(checkedCharts, 1448, 'must audit all 1448 M8 charts');
  assert.ok(totalCatches > 50000, `expected rich M8 catch notes, got ${totalCatches}`);
  assert.equal(sameLaneViolations, 0, `expected 0 same-lane catch-vs-tap/hold violations, found ${sameLaneViolations}`);
  assert.equal(adjViolations, 0, `expected 0 adjacent-lane ±75ms violations, found ${adjViolations}`);
  assert.equal(corridorViolations, 0, `expected 0 catch arc corridor ±85ms violations, found ${corridorViolations}`);
});

test('v0.9 mobile M8 scheme-A magenta-rose prism catch styling across all 4 themes and metronome-only trainer voice', async () => {
  assert.equal(MOBILE_THEMES.length, 4);
  for (const theme of MOBILE_THEMES) {
    assert.equal(theme.palette.catchShape, 'prism-wing', `${theme.id} must use scheme-A prism-wing catch`);
    assert.equal(theme.palette.catchFill, '#ff3b82', `${theme.id} must use magenta-rose catchFill`);
    assert.ok(theme.palette.catchTrack, `${theme.id} must define catchTrack`);
    assert.ok(theme.palette.catchTrackDash, `${theme.id} must define catchTrackDash`);
  }

  await createEngineHarness(async () => {
    const c = createMockCanvas();
    const baseCtx = c.getContext('2d');
    let roseStrokes = 0;
    let dashCalls = 0;
    const origStroke = baseCtx.stroke.bind(baseCtx);
    baseCtx.stroke = () => {
      if (String(baseCtx.strokeStyle || '').includes('244, 63, 94')) roseStrokes += 1;
      return origStroke();
    };
    baseCtx.setLineDash = (arr) => { if (arr.length > 0) dashCalls += 1; };
    baseCtx.ellipse = () => {};
    c.getContext = () => baseCtx;

    const engine = new DJMaxGameEngine({ canvas: c });
    engine.setChart(normalizeChart({
      id: 'm8-prism-wing-render',
      songId: 1,
      mode: 'M8',
      durationMs: 6000,
      notes: [
        { id: 'c1', timeMs: 1200, lane: 1, type: 'catch' },
        { id: 'c2', timeMs: 1360, lane: 2, type: 'catch' },
        { id: 'c3', timeMs: 1520, lane: 3, type: 'catch' },
        { id: 't1', timeMs: 1360, lane: 6, type: 'tap' },
      ],
    }));
    engine.currentSongMs = 950;
    for (const theme of MOBILE_THEMES) {
      engine.setMobileTheme(theme.id);
      for (const reduced of [false, true]) {
        engine.reducedMotion = reduced;
        roseStrokes = 0;
        dashCalls = 0;
        engine.renderFrame();
        assert.ok(roseStrokes > 0, `${theme.id} (reduced=${reduced}) must stroke rose catch track`);
        assert.ok(dashCalls > 0, `${theme.id} (reduced=${reduced}) must stroke dashed center track`);
      }
    }
  });

  // 确认键型练习引擎 playHit 不再使用小松绿语音覆盖普通击打踩音
  const taSrc = await readFile(new URL('djxsl/js/trainer-engine.js', root), 'utf8');
  const playHitBody = sourceBetween(taSrc, 'playHit(', 'playRampUp(');
  assert.doesNotMatch(playHitBody, /_playVoiceBuffer|_voiceBuffers/, 'trainer playHit must keep pure hitsound, voice is metronome-only');
  const playBeatBody = sourceBetween(taSrc, 'playBeat(', 'playHit(');
  assert.match(playBeatBody, /_playVoiceBuffer/, 'trainer playBeat metronome must retain Xiaosonglu voice');
});

test('v0.10 dual-platform judgement tiers (PC 5-word+% / Mobile M8 4-tier) with differentiated colors, VFX, and minimal mobile HUD', async () => {
  await createEngineHarness(async ({ fakeAudioCtx }) => {
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas() });

    // 1) PC 4B/6B 保留百分数细分 + 主流 5 档词（MAX / PERFECT / GREAT / GOOD / BAD）
    assert.equal(engine.getJudgeWindowMaxMs(false), 195);
    assert.equal(engine.matchTier(42, false, false).label, 'MAX 100%');
    assert.equal(engine.matchTier(67, false, false).label, 'PERFECT 90%');
    assert.equal(engine.matchTier(92, false, false).label, 'GREAT 80%');
    assert.equal(engine.matchTier(117, false, false).label, 'GREAT 70%');
    assert.equal(engine.matchTier(145, false, false).label, 'GOOD 50%');
    assert.equal(engine.matchTier(175, false, false).label, 'GOOD 1%');
    assert.equal(engine.matchTier(185, false, false).label, 'BAD');
    assert.equal(engine.matchTier(58, true, false).label, 'CRITICAL!');

    // 2) Mobile M8 经典 4 档（PERFECT / GREAT / GOOD / BAD，无百分数）
    assert.equal(engine.getJudgeWindowMaxMs(true), 205);
    const mPerf = engine.matchTier(55, false, true);
    const mGreat = engine.matchTier(110, false, true);
    const mGood = engine.matchTier(160, false, true);
    const mBad = engine.matchTier(195, false, true);
    assert.equal(mPerf.label, 'PERFECT');
    assert.equal(mGreat.label, 'GREAT');
    assert.equal(mGood.label, 'GOOD');
    assert.equal(mBad.label, 'BAD');
    assert.equal(engine.matchTier(70, true, true).label, 'CRITICAL!');

    // 3) 4 档独立配色互不相同，且特效层级与粒子数显著区分
    assert.equal(new Set([mPerf.color, mGreat.color, mGood.color, mBad.color]).size, 4, 'all 4 M8 tiers must have distinct colors');

    const m8Chart = normalizeChart({
      id: 'vfx-m8', songId: 0, mode: 'M8', durationMs: 6000,
      notes: [
        { id: 'n1', timeMs: 1000, lane: 1, span: 2, type: 'tap' },
        { id: 'n2', timeMs: 2000, lane: 2, type: 'tap' },
        { id: 'n3', timeMs: 3000, lane: 3, type: 'tap' },
        { id: 'n4', timeMs: 4000, lane: 4, type: 'tap' },
      ],
    });
    engine.setChart(m8Chart);
    engine.reducedMotion = false;

    // 手机端 M8 判定线抬升断言（避开曲面屏底边与手势区）
    engine.perspectiveTilt = 0;
    const flatPerspCheck = engine.computePerspectiveConfig(844, 390);
    assert.ok(390 - flatPerspCheck.judgeScreenY >= 78, `M8 flat judgeY lift expected >=78px, got ${390 - flatPerspCheck.judgeScreenY}`);
    engine.perspectiveTilt = 42;
    const tiltPerspCheck = engine.computePerspectiveConfig(844, 390);
    assert.ok(390 - tiltPerspCheck.judgeScreenY >= 74, `M8 tilted judgeY lift expected >=74px, got ${390 - tiltPerspCheck.judgeScreenY}`);

    // 手机端 M8 打击特效收敛断言（宽音符 span=2 也不炸大光团，粒子数量与射程紧凑）
    engine.particles = []; engine.hitFlares = [];
    engine._triggerHitVfx(engine.notesState[0], mPerf, false);
    const perfCount = engine.particles.length;
    assert.equal(engine.hitFlares[0]?.double, true, 'PERFECT must render double concentric ring');
    assert.equal(engine.hitFlares[0]?.intensity, 'perfect');
    assert.equal(engine.hitFlares[0]?.isM8, true, 'M8 flare must be tagged compact mobile');
    assert.ok(engine.hitFlares[0].laneW <= 48, `M8 flare laneW must stay compact (<=48px) even for span=2, got ${engine.hitFlares[0].laneW}`);
    assert.ok(perfCount <= 6, `M8 PERFECT particle count must stay compact (<=6), got ${perfCount}`);

    engine.particles = []; engine.hitFlares = [];
    engine._triggerHitVfx(engine.notesState[1], mGreat, false);
    const greatCount = engine.particles.length;
    assert.equal(engine.hitFlares[0]?.double, false, 'GREAT must render single ring');
    assert.equal(engine.hitFlares[0]?.intensity, 'great');

    engine.particles = []; engine.hitFlares = [];
    engine._triggerHitVfx(engine.notesState[2], mGood, false);
    const goodCount = engine.particles.length;
    assert.equal(engine.hitFlares[0]?.double, false, 'GOOD must render compact single ring');
    assert.equal(engine.hitFlares[0]?.intensity, 'good');

    assert.ok(perfCount > greatCount && greatCount > goodCount, `expected particle hierarchy perf(${perfCount}) > great(${greatCount}) > good(${goodCount})`);

    engine.particles = []; engine.hitFlares = [];
    engine._triggerBadVfx(engine.notesState[3]);
    assert.equal(engine.hitFlares[0]?.intensity, 'bad', 'BAD must emit bad X-crack flare');
    assert.ok(engine.particles.length >= 2 && engine.particles.length <= 3, `M8 BAD must emit 2 compact downward shards, got ${engine.particles.length}`);
    assert.ok(engine.particles.every((p) => p.vy > 0 && p.shape === 'shard'), 'BAD shards must fall downward');

    // 验证 normal / reducedMotion 两种模式下 renderFrame() 均可正常绘制 4 档 + BAD 特效
    for (const reduced of [false, true]) {
      engine.reducedMotion = reduced;
      engine.particles = []; engine.hitFlares = [];
      engine._triggerHitVfx(engine.notesState[0], mPerf, false);
      engine._triggerHitVfx(engine.notesState[1], mGreat, false);
      engine._triggerHitVfx(engine.notesState[2], mGood, false);
      engine._triggerBadVfx(engine.notesState[3]);
      engine.renderFrame();
    }

    // 4) 手机端 M8 HUD 仅渲染单一主评价（无 FAST/SLOW/EXACT 偏移文字、无 Error Bar），PC 完整保留
    const makeHudTracer = () => {
      const texts = [];
      const fills = [];
      const ctx = {
        save() {}, restore() {}, translate() {}, scale() {},
        beginPath() {}, arc() {}, fill() {}, stroke() {}, strokeText() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        fillRect() { fills.push(String(this.fillStyle || '')); },
        fillText(t) { texts.push(String(t)); },
      };
      return { ctx, texts, fills };
    };

    const m8Hud = makeHudTracer();
    engine.chart = normalizeChart({ id: 'hud-m8', songId: 0, mode: 'M8', durationMs: 6000, notes: [{ id: 't1', timeMs: 1000, lane: 2, type: 'tap' }] });
    engine.running = true;
    engine.reducedMotion = false;
    engine.errorHistory = [{ ms: -22, born: performance.now(), color: '#64d2ff' }];
    engine.lastErrorMs = -22;
    engine.judgePop = engine.buildJudgePop('perfect', 'PERFECT', 'FAST -22ms', '#64d2ff', performance.now());
    engine._renderScreenHud(m8Hud.ctx, 844, 390, 422, 320, 1000, performance.now(), 400);
    assert.ok(m8Hud.texts.includes('PERFECT'), 'M8 HUD must display PERFECT');
    assert.ok(m8Hud.texts.every((t) => !/FAST|SLOW|EXACT|ms/.test(t)), `M8 HUD must hide timing offset text, got: ${m8Hud.texts.join(', ')}`);
    assert.ok(m8Hud.fills.every((f) => !f.includes('100, 210, 255, 0.28')), 'M8 HUD must hide live error bar');

    // BAD 在 reducedMotion=false / true 下均可渲染
    engine.judgePop = engine.buildJudgePop('bad', 'BAD', '', '#fecdd3', performance.now());
    engine._renderScreenHud(makeHudTracer().ctx, 844, 390, 422, 320, 1000, performance.now(), 400);
    engine.reducedMotion = true;
    engine._renderScreenHud(makeHudTracer().ctx, 844, 390, 422, 320, 1000, performance.now(), 400);

    const pcHud = makeHudTracer();
    engine.reducedMotion = false;
    engine.chart = normalizeChart({ id: 'hud-pc', songId: 0, mode: '4B', durationMs: 6000, notes: [{ id: 't1', timeMs: 1000, lane: 1, type: 'tap' }] });
    engine.judgePop = engine.buildJudgePop('max', 'MAX 100%', 'FAST -22ms', '#64d2ff', performance.now());
    engine._renderScreenHud(pcHud.ctx, 1280, 720, 640, 620, 1000, performance.now(), 320);
    assert.ok(pcHud.texts.includes('MAX 100%'), 'PC HUD must display MAX 100%');
    assert.ok(pcHud.texts.some((t) => t.includes('FAST -22ms')), 'PC HUD must keep timing offset text');
    assert.ok(pcHud.fills.some((f) => f.includes('100, 210, 255, 0.28')), 'PC HUD must keep live error bar');

    // 确认 M8 hold 起按 BAD 同样触发暗红特效且不重复扣分
    engine.chart = normalizeChart({ id: 'bad-hold-m8', songId: 0, mode: 'M8', durationMs: 6000, notes: [{ id: 'mh1', timeMs: 1000, lane: 2, type: 'hold', endMs: 2200 }] });
    engine.setChart(engine.chart);
    engine.ensureAudioContext();
    engine.running = true; engine.paused = false; engine.audioStarted = true;
    engine.startSongMs = 1000; engine.startCtxTime = 0;
    engine.hitFlares = [];
    fakeAudioCtx.currentTime = 0.185; // 185ms -> M8 BAD (160..205ms)
    engine.handleM8PointerDown(1, 2.5);
    assert.equal(engine.judgePop?.text, 'BAD');
    assert.equal(engine.hitFlares[0]?.intensity, 'bad');
    assert.equal(engine.counts.brk, 1);
  });

  // 5) 键型练习器：手机 4 档（100/80/50/0）与 PC 百分数档（100/90/70/50/10）及 hold 起按 BAD 防重扣
  const judge = new TrainerJudgeEngine();
  judge.reset('mobile', 8);
  judge.tier = 'normal';
  assert.equal(judge.getWindows().p100, 55);
  assert.equal(judge.getWindows().miss, 205);
  assert.equal(judge.evaluateOffset(40), 100);
  assert.equal(judge.evaluateOffset(90), 80);
  assert.equal(judge.evaluateOffset(140), 50);
  assert.equal(judge.evaluateOffset(180), 0);
  assert.equal(judge.evaluateOffset(220), -1);

  judge.reset('pc', 4);
  judge.tier = 'normal';
  assert.equal(judge.getWindows().p100, 41.67);
  assert.equal(judge.getWindows().miss, 145);
  assert.equal(judge.evaluateOffset(30), 100);
  assert.equal(judge.evaluateOffset(55), 90);
  assert.equal(judge.evaluateOffset(75), 70);
  assert.equal(judge.evaluateOffset(95), 50);
  assert.equal(judge.evaluateOffset(130), 10);

  const session = new PatternTrainerSession();
  session.params.platform = 'mobile';
  session.params.keyMode = 8;
  session.params.patternId = 'm_trill';
  session.params.bpm = 120;
  session.start();
  const now = session.clock.getCachedTimeMs();
  const badHold = { id: 'mh-bad', lane: 2, type: 'hold', span: 1, timeStartMs: now, timeEndMs: now + 900, state: 'pending', isJudged: false };
  session.activeNotes = [badHold];
  session.clock._cachedTimeMs = now + 185; // 185ms -> mobile BAD (0)
  session.clock.tick = () => now + 185;
  session.handleLanePress(2);
  assert.equal(badHold.state, 'missed');
  assert.equal(badHold.isJudged, true);
  assert.equal(session.judge.breaks, 1);
  session.handleLaneRelease(2);
  assert.equal(session.judge.breaks, 1, 'trainer hold head-BAD must not double-break on release');

  // 6) 静态回归防线：全量 JS 与 HTML 已彻底清除旧版 MAX 90%/80%/70%/50%/1% 文案
  const jsFiles = await listDjxslJsFiles();
  for (const fp of [path.join(djxslRootPath, 'index.html'), ...jsFiles]) {
    const src = await readFile(fp, 'utf8');
    assert.doesNotMatch(src, /MAX (90|80|70|50|1)%/, `${fp} must not contain legacy MAX % labels`);
  }
});

test('v0.11 mobile select-hall minimal toolbar and compact full-difficulty song rows', async () => {
  const { text: djCss } = await readAllDjxslCss();
  const djHallView = await readFile(new URL('djxsl/js/ui/select-hall-view.js', root), 'utf8');

  // 1) CSS 严格限定在 body[data-platform="mobile"] #view-select，隐藏多余分类与次级筛选条，未误伤 .trainer-cat-tabs
  assert.match(djCss, /body\[data-platform="mobile"\]\s+#view-select\s+\.hall-tab:not\(\[data-tab="favorite"\]\)\s*\{\s*display:\s*none\s*!important;/);
  assert.match(djCss, /body\[data-platform="mobile"\]\s+#view-select\s+\.hall-toolbar-sub\s*\{\s*display:\s*none\s*!important;/);
  assert.match(djCss, /body\[data-platform="mobile"\]\s+\.song-row-sub,[\s\S]*?display:\s*none\s*!important;/);
  assert.doesNotMatch(djCss, /body\[data-platform="mobile"\]\s+\.trainer-cat-tabs\s+\.hall-tab:not/);

  // 2) select-hall-view.js：手机端「中意收藏」再次点击切回 all，buildSongRowHtml 手机分支列举全部难度且无副行/唱过次数
  assert.match(djHallView, /IS_MOBILE_PLATFORM\s*&&\s*tabBtn\.dataset\.tab\s*===\s*'favorite'/);
  assert.match(djHallView, /state\.activeTab\s*=\s*state\.activeTab\s*===\s*'favorite'\s*\?\s*'all'\s*:\s*'favorite'/);

  const rowSrc = sourceBetween(djHallView, 'function buildSongRowHtml(', 'function renderSongList(');
  const mobileBranch = sourceBetween(rowSrc, 'if (IS_MOBILE_PLATFORM) {', 'const metaParts =');
  assert.match(mobileBranch, /displayBuiltins\.map\(/, 'mobile row must list all difficulties without .slice(0, 3)');
  assert.doesNotMatch(mobileBranch, /\.slice\(|song-row-sub|sing-count-badge|duration-chip|grade-chip|lamp-mini|is-draft/);
});

test('v0.12 modular architecture: importmap integrity, layered CSS, zero-DOM core modules, and race/timer/archive bug regressions', async () => {
  const djHtml = await readFile(new URL('djxsl/index.html', root), 'utf8');

  // 1) Import Map 100% 覆盖、统一 ?v= 缓存穿透且全量 djxsl/js 零硬编码 ?v= / 相对路径 import
  for (const [alias, target] of Object.entries(DJXSL_IMPORT_MAP)) {
    assert.match(target, /^\.\/js\/.+\.js\?v=\d+$/, `importmap entry ${alias} must include ?v= version: ${target}`);
    const abs = path.resolve(djxslRootPath, target.split('?')[0]);
    assert.ok(existsSync(abs), `importmap entry ${alias} target missing on disk: ${abs}`);
  }
  const allJs = await listDjxslJsFiles();
  for (const fp of allJs) {
    const src = await readFile(fp, 'utf8');
    assert.doesNotMatch(src, /(?:from|import\()\s*['"][^'"]+\?v=/, `${fp} must not hardcode ?v= import`);
    assert.doesNotMatch(src, /(?:from|import\()\s*['"]\.\.?\//, `${fp} must use importmap #alias instead of relative import`);
  }

  // 2) CSS 级联层拆分：10 个独立样式表按序加载、旧 style.css 已移除、花括号 100% 平衡、零 @import
  assert.ok(!existsSync(path.join(djxslRootPath, 'style.css')), 'legacy monolithic djxsl/style.css must be removed');
  const { files: cssFiles, text: allCss } = await readAllDjxslCss();
  assert.equal(cssFiles.length, 10, `expected 10 layered CSS modules, got ${cssFiles.length}: ${cssFiles.join(', ')}`);
  assert.match(allCss, /^[\s\S]*@layer\s+reset,\s*tokens,\s*base,\s*layout,\s*components,\s*views,\s*theme,\s*mobile,\s*utilities;/);
  assert.doesNotMatch(allCss, /@import\b/);
  for (const f of cssFiles) {
    assert.match(djHtml, new RegExp(`href="css/${f.replace('.', '\\.')}\\?v=\\d+"`), `index.html missing CSS link for ${f}`);
    const rawContent = await readFile(path.join(djxslRootPath, 'css', f), 'utf8');
    const content = rawContent.replace(/\/\*[\s\S]*?\*\//g, '');
    const openB = (content.match(/\{/g) || []).length;
    const closeB = (content.match(/\}/g) || []).length;
    assert.equal(openB, closeB, `CSS braces unbalanced in ${f}: {=${openB}, }=${closeB}`);
    for (const m of rawContent.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) {
      const rawUrl = m[1].trim();
      if (/^(?:data:|https?:|#|\/)/.test(rawUrl)) continue;
      const resolved = path.resolve(djxslRootPath, 'css', rawUrl.split('?')[0].split('#')[0]);
      assert.ok(existsSync(resolved), `CSS url() asset missing for ${f}: ${rawUrl} -> ${resolved}`);
    }
  }

  // 3) Core 模块零 DOM 独立可测：utils.esc 转义 5 类危险字符、app-store 事件总线、song-catalog-service saveLocalDraft/removeLocalDraft、共享 perspective/judge-config
  assert.equal(coreEsc(`<a href="x" onclick='y'>&</a>`), '&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;');
  const bus = createEventBus();
  let busCount = 0;
  const off = bus.on('ping', (n) => { busCount += n; });
  bus.emit('ping', 2);
  off();
  bus.emit('ping', 5);
  assert.equal(busCount, 2);

  const memMap = new Map();
  const mockStorage = {
    getItem: (k) => (memMap.has(k) ? memMap.get(k) : null),
    setItem: (k, v) => memMap.set(k, String(v)),
    removeItem: (k) => memMap.delete(k),
  };
  const appState = createAppState();
  assert.equal(APP_DEFAULT_SETTINGS.scrollWarnSec, 1.8);
  const catalogSvc = createSongCatalogService({
    state: appState,
    archiveStore: new DJXSLArchiveStore({ platform: 'pc', storage: mockStorage }),
    preloader: null,
    storageDraftPrefix: 'djxsl:draft:',
    defaultMode: '4B',
    communityApiUrl: '/api/djxsl/community-charts',
    storage: mockStorage,
    fetchFn: null,
  });
  const savedDraft = catalogSvc.saveLocalDraft({ songId: 777, mode: '4B', bpm: 130, notes: [{ id: 'n1', timeMs: 500, lane: 0, type: 'tap' }] });
  assert.equal(savedDraft.songId, 777);
  assert.equal(catalogSvc.loadLocalDraft(777)?.notes.length, 1);
  catalogSvc.removeLocalDraft(777);
  assert.equal(catalogSvc.loadLocalDraft(777), null);

  const persp = sharedPerspective({ stageW: 844, stageH: 390, isMobileLandscape: true, perspectiveTilt: 42 });
  assert.equal(persp.active, true);
  assert.ok(sharedMapStageToPlane(422, persp.judgeScreenY, persp).y > 0);
  assert.equal(sharedMatchJudgeTier(35, false, false).label, 'MAX 100%');
  assert.equal(sharedMatchJudgeTier(45, false, true).label, 'PERFECT');

  // 4) Bug 回归 A：DJMaxGameEngine.start() 异步预加载中途调用 stop() 后不得在后台偷跑
  const raceEngine = new DJMaxGameEngine({ canvas: null });
  raceEngine.chart = normalizeChart({ id: 'race-c', songId: 1, mode: '4B', audioUrl: '/assets/audio/test.mp3', durationMs: 5000, notes: [{ id: 'n1', timeMs: 1000, lane: 0, type: 'tap' }] });
  let resolveReady;
  raceEngine.ensureAudioReady = () => new Promise((r) => { resolveReady = r; });
  const startPromise = raceEngine.start(0);
  raceEngine.stop();
  resolveReady({ ok: true, aborted: false });
  const startedAfterStop = await startPromise;
  assert.equal(startedAfterStop, false, 'start() must abort cleanly when stop() was called during ensureAudioReady()');
  assert.equal(raceEngine.running, false);

  // 5) Bug 回归 B：暂停态触发 KeyR 重开必须回调 onPauseChange(false) 与 onRestartRequest()
  await createEngineHarness(async () => {
    let pauseCleared = false;
    let restartRequested = false;
    const restartEngine = new DJMaxGameEngine({
      canvas: createMockCanvas(),
      onPauseChange: (p) => { if (!p) pauseCleared = true; },
      onRestartRequest: () => { restartRequested = true; },
    });
    restartEngine.running = true;
    restartEngine.paused = true;
    restartEngine._onKeyDown({ code: 'KeyR', ctrlKey: false, metaKey: false, preventDefault() {} });
    assert.equal(pauseCleared, true, 'KeyR while paused must clear pause overlay');
    assert.equal(restartRequested, true, 'KeyR while paused must invoke onRestartRequest');
    restartEngine.destroy();
  });

  // 6) Bug 回归 C：AudioPreloader.dispose() 彻底清空 stopPreview 渐出定时器集合
  const ap = new AudioPreloader();
  let clearedCount = 0;
  const origClear = globalThis.clearInterval;
  globalThis.clearInterval = (id) => { if (id === 99999) clearedCount += 1; return origClear(id); };
  ap._fadeOutTimers.add(99999);
  ap.dispose();
  globalThis.clearInterval = origClear;
  assert.equal(clearedCount, 1, 'dispose() must clear lingering fade-out intervals');
  assert.equal(ap._fadeOutTimers.size, 0);

  // 7) Bug 回归 D：settings-dialog.js 按平台前缀统计存档记录（手机端识别 djxsl:mscore:）
  const djSettingsSrc = await readFile(new URL('djxsl/js/ui/settings-dialog.js', root), 'utf8');
  assert.match(djSettingsSrc, /IS_MOBILE_PLATFORM\s*\?\s*DJXSL_MOBILE_SCORE_PREFIX\s*:\s*DJXSL_SCORE_PREFIX/);
});

test('v0.13 MIDDLE difficulty tier (Lv.5-8) on both platforms & mobile vertical-thickness note style presets (no slider)', async () => {
  // 1) 双端 MIDDLE 数量与 Lv.5-8 分布完整性断言
  const indexPc = JSON.parse(await readFile(new URL('djxsl/charts/index-pc.json', root), 'utf8'));
  const indexMob = JSON.parse(await readFile(new URL('djxsl/charts/index-mobile.json', root), 'utf8'));
  const pcMid = indexPc.charts.filter((c) => c.difficulty === 'MIDDLE');
  const mobMid = indexMob.charts.filter((c) => c.difficulty === 'MIDDLE');
  assert.equal(pcMid.length, 355, `expected 355 PC 4B MIDDLE charts, got ${pcMid.length}`);
  assert.equal(mobMid.length, 355, `expected 355 Mobile M8 MIDDLE charts, got ${mobMid.length}`);
  assert.ok(pcMid.every((c) => c.mode === '4B' && c.level >= 5 && c.level <= 8), 'all PC MIDDLE charts must be 4B Lv.5-8');
  assert.ok(mobMid.every((c) => c.mode === 'M8' && c.level >= 5 && c.level <= 8), 'all M8 MIDDLE charts must be M8 Lv.5-8');
  for (const lv of [5, 6, 7, 8]) {
    assert.ok(pcMid.filter((c) => c.level === lv).length >= 20, `PC 4B MIDDLE Lv.${lv} must have >=20 charts`);
    assert.ok(mobMid.filter((c) => c.level === lv).length >= 20, `M8 MIDDLE Lv.${lv} must have >=20 charts`);
  }
  // 确认既有 NM/HD/MX/SC 零流失
  assert.equal(indexPc.charts.filter((c) => c.mode === '4B' && c.difficulty === 'NORMAL').length, 355);
  assert.equal(indexPc.charts.filter((c) => c.mode === '4B' && c.difficulty === 'HARD').length, 355);
  assert.equal(indexPc.charts.filter((c) => c.mode === '4B' && c.difficulty === 'MAXIMUM').length, 355);
  assert.equal(indexPc.charts.filter((c) => c.mode === '6B' && c.difficulty === 'MAXIMUM').length, 355);
  assert.equal(indexMob.charts.filter((c) => c.difficulty === 'NORMAL').length, 355);
  assert.equal(indexMob.charts.filter((c) => c.difficulty === 'HARD').length, 355);
  assert.equal(indexMob.charts.filter((c) => c.difficulty === 'MAXIMUM').length, 355);

  // 2) 4 套手机 M8 纵向加厚预设样式（严格非滑杆 UI）
  assert.equal(DEFAULT_MOBILE_NOTE_STYLE, 'classic-slim');
  assert.equal(MOBILE_NOTE_STYLES.length, 4);
  for (let i = 1; i < MOBILE_NOTE_STYLES.length; i += 1) {
    assert.ok(
      MOBILE_NOTE_STYLES[i].heightScale > MOBILE_NOTE_STYLES[i - 1].heightScale,
      'MOBILE_NOTE_STYLES heightScale must strictly increase'
    );
  }
  assert.equal(getMobileNoteStyle('unknown-id').id, 'classic-slim');
  const djHtml = await readFile(new URL('djxsl/index.html', root), 'utf8');
  const noteSec = sourceBetween(djHtml, 'id="mobileNoteStyleSection"', '<h3>打歌机台主题</h3>');
  assert.doesNotMatch(noteSec, /type="range"/i, 'mobile note style picker must use preset cards instead of range slider');
  assert.match(djHtml, /id="mobileNoteStyleQuickSelect"/);
  assert.match(djHtml, /id="startMobileNoteStyleSelect"/);
  assert.equal((djHtml.match(/<option value="MIDDLE">MIDDLE<\/option>/g) || []).length, 2);

  // 3) 4 预设 × 4 手机主题实时渲染回归（zero error）
  await createEngineHarness(async () => {
    const c = createMockCanvas();
    const baseCtx = c.getContext('2d');
    baseCtx.setLineDash = () => {};
    baseCtx.ellipse = () => {};
    baseCtx.quadraticCurveTo = () => {};
    c.getContext = () => baseCtx;
    const engine = new DJMaxGameEngine({ canvas: c });
    engine.setChart(normalizeChart({
      id: 'v013-m8-thickness',
      songId: 1,
      mode: 'M8',
      durationMs: 6000,
      notes: [
        { id: 'n1', timeMs: 1200, lane: 0, span: 2, type: 'tap' },
        { id: 'n2', timeMs: 1400, lane: 3, span: 1, type: 'critical' },
        { id: 'n3', timeMs: 1600, lane: 5, span: 2, type: 'hold', endMs: 2400 },
        { id: 'n4', timeMs: 1900, lane: 2, span: 1, type: 'catch' },
      ],
    }));
    engine.currentSongMs = 950;
    for (const style of MOBILE_NOTE_STYLES) {
      engine.setMobileNoteStyle(style.id);
      assert.equal(engine.mobileNoteStyle, style.id);
      for (const theme of MOBILE_THEMES) {
        engine.setMobileTheme(theme.id);
        engine.renderFrame();
      }
    }
    engine.destroy();
  });

  // 4) theme-studio-view.js 预览循环同步 mobileNoteStyle 且无重复监听
  const tvSrc = await readFile(new URL('djxsl/js/ui/theme-studio-view.js', root), 'utf8');
  const startPreviewSrc = sourceBetween(tvSrc, 'function startThemePreviewLoop()', 'function bindEvents()');
  assert.match(startPreviewSrc, /pe\.setMobileNoteStyle\(/, 'startThemePreviewLoop must sync mobileNoteStyle');
  assert.equal((tvSrc.match(/els\.mobileNoteStyleGrid\?\.addEventListener\('click'/g) || []).length, 1, 'mobileNoteStyleGrid click listener must be bound exactly once');

  // 5) 回归守卫：song-catalog-service.js 返回的右侧难度胶囊必须含非空 label（如 4B MD Lv.6），且 CSS 含 .chart-pill.diff-middle
  const dummyState = createAppState();
  dummyState.manifest.bySongId.set(999, [
    { id: 'gen-999-4b-middle', songId: 999, mode: '4B', difficulty: 'MIDDLE', level: 6, constant: 6.4, bpm: 128, noteCount: 520 },
  ]);
  const dummySvc = createSongCatalogService({ state: dummyState, storageDraftPrefix: 'djxsl:draft:', defaultMode: '4B', storage: null });
  const opts = dummySvc.getChartOptionsForSong({ song_id: 999 });
  assert.equal(opts[0]?.label, '4B MD Lv.6');
  const { text: allCss } = await readAllDjxslCss();
  assert.match(allCss, /\.chart-pill\.diff-middle\b/);
  assert.match(allCss, /\.chart-pill\.active\.diff-middle\b/);
});

test('v0.14 compact result screen, single-shot voice easter anti-double-play, finishSong guard, and cross-platform share link', async () => {
  // 1) VoiceEasterController 并发 trigger 防双播 + stop() 取消挂起的异步 init()
  const played = [];
  await withPatchedGlobals(
    {
      Audio: function MockAudio(src) {
        this.src = src;
        this.volume = 1;
        this.paused = false;
        this.pause = () => { this.paused = true; };
        this.play = () => { played.push(this.src); return Promise.resolve(); };
      },
    },
    async () => {
      const ve = new VoiceEasterController({ apiBase: '/api', cooldownMs: 3500 });
      let resolveInit;
      ve.init = () => new Promise((r) => {
        resolveInit = () => {
          ve.buttons = [{ id: 'btn-1', name: '好棒！' }];
          ve.loaded = true;
          r(1);
        };
      });
      const p1 = ve.trigger('perfect');
      const p2 = ve.trigger('record');
      resolveInit();
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(r1?.id, 'btn-1');
      assert.equal(r2, null, 'concurrent trigger during async init must be blocked by sync cooldown lock');
      assert.equal(played.length, 1, 'audio must play exactly once');

      // stop() 必须立即终止正在播放的音轨并让挂起的异步请求失效
      const ve2 = new VoiceEasterController({ apiBase: '/api', cooldownMs: 3500 });
      let resolveInit2;
      ve2.init = () => new Promise((r) => {
        resolveInit2 = () => {
          ve2.buttons = [{ id: 'btn-2', name: '辛苦了' }];
          ve2.loaded = true;
          r(1);
        };
      });
      const pCancel = ve2.trigger('clear');
      ve2.stop();
      resolveInit2();
      const cancelled = await pCancel;
      assert.equal(cancelled, null, 'stop() must cancel pending async trigger before audio plays');
      assert.equal(played.length, 1);
    }
  );

  // 2) DJMaxGameEngine.finishSong() 防重入
  await createEngineHarness(async () => {
    let finishCalls = 0;
    const engine = new DJMaxGameEngine({ canvas: createMockCanvas(), onFinish: () => { finishCalls += 1; } });
    engine.setChart(normalizeChart({ id: 'fin-guard', songId: 1, mode: '4B', durationMs: 4000, notes: [{ id: 'n1', timeMs: 1000, lane: 0, type: 'tap' }] }));
    engine.finishSong();
    engine.finishSong();
    assert.equal(finishCalls, 1, 'finishSong() must only fire onFinish once');
    engine.destroy();
  });

  // 3) 静态契约：play-view.js 仅 1 处 voiceEaster.trigger(，具备 _finishSeq 守卫与 cancelPendingFinishAudio；结算界面已精简
  const pvSrc = await readFile(new URL('djxsl/js/ui/play-view.js', root), 'utf8');
  assert.equal((pvSrc.match(/voiceEaster\.trigger\(/g) || []).length, 1, 'play-view.js must trigger voiceEaster at most once per finish');
  assert.match(pvSrc, /_finishSeq/);
  assert.match(pvSrc, /cancelPendingFinishAudio/);
  const mainSrc = await readFile(new URL('djxsl/js/main.js', root), 'utf8');
  assert.match(mainSrc, /playView\.cancelPendingFinishAudio\(\)/);
  assert.match(mainSrc, /pickOptionForSharedLink\(/);
  const evSrc = await readFile(new URL('djxsl/js/ui/editor-view.js', root), 'utf8');
  assert.match(evSrc, /import\s*\{[^}]*\bformatEditorStats\b[^}]*\}\s*from\s*'#editor\/chart-editor'/);

  const djHtml = await readFile(new URL('djxsl/index.html', root), 'utf8');
  assert.doesNotMatch(djHtml, /id="resultDanCard"|id="btnResultToEditor"|id="btnResultToChartRank"|id="resultModBadge"|id="resultSyncBadge"/);
  assert.match(djHtml, /id="btnShareResult"/);
  assert.match(djHtml, /id="resultChartMeta"/);
  assert.match(djHtml, /id="resultDanMiniBadge"/);
  assert.match(djHtml, /id="startShareChallenge"/);

  // 4) share-link.js：摘要、URL 编解码、QQ 群分享文案与 PC <-> Mobile 跨端同等难度匹配
  const pcRes = {
    songTitle: '少女レイ',
    platform: 'pc',
    mode: '4B',
    difficulty: 'MIDDLE',
    level: 8,
    score: 976540,
    rate: 97.65,
    grade: 'S',
    status: 'MAX COMBO',
    maxCombo: 388,
    counts: { j100: 320, j90: 40, j80: 18, j70: 4, j50: 3, j1: 2, brk: 1, sideMiss: 0 },
  };
  const pcRows = compactJudgeSummary(pcRes);
  assert.equal(pcRows.length, 5);
  assert.deepEqual(pcRows.map((r) => [r.short, r.count]), [
    ['MAX', 320], ['PERF', 40], ['GREAT', 22], ['GOOD', 5], ['BAD', 1],
  ]);
  assert.equal(compactJudgeSummary({ ...pcRes, counts: { ...pcRes.counts, sideMiss: 2 } }).length, 6);

  const mobRes = { ...pcRes, platform: 'mobile', mode: 'M8', counts: { j100: 360, j90: 15, j80: 7, j70: 3, j50: 1, j1: 1, brk: 0 } };
  assert.deepEqual(compactJudgeSummary(mobRes).map((r) => [r.short, r.count]), [
    ['PERFECT', 360], ['GREAT', 22], ['GOOD', 5], ['BAD', 0],
  ]);

  const url = buildResultShareUrl(pcRes, {
    baseUrl: 'https://viridis.love/djxsl/?old=1#hash',
    songId: 437,
    chartId: 'gen-437-4b-middle',
    isOfficial: true,
    archiveName: '小松绿粉丝',
  });
  assert.ok(url.startsWith('https://viridis.love/djxsl/?'));
  const shareText = buildResultShareText(pcRes, url, { archiveName: '小松绿粉丝' });
  assert.match(shareText, /【DJ\.xsl 战绩分享】《少女レイ》4B MD Lv\.8 · 小松绿粉丝/);
  assert.match(shareText, /评级 S（MAX COMBO）｜分数 0976540｜RATE 97\.65%｜最大连击 388/);
  assert.match(shareText, /判定：MAX 320 \/ PERF 40 \/ GREAT 22 \/ GOOD 5 \/ BAD 1/);
  assert.ok(shareText.includes(url));

  const parsed = parseShareLinkParams(new URL(url).search);
  assert.equal(parsed.song, '437');
  assert.equal(parsed.difficulty, 'MIDDLE');
  assert.equal(parsed.mode, '4B');
  assert.equal(parsed.play, true);
  assert.equal(parsed.sharedChallenge?.score, 976540);
  assert.equal(parsed.sharedChallenge?.rate, 97.65);
  assert.equal(parsed.sharedChallenge?.grade, 'S');
  assert.equal(parsed.sharedChallenge?.status, 'MAX COMBO');
  assert.equal(parsed.sharedChallenge?.sharerName, '小松绿粉丝');
  assert.deepEqual(parsed.sharedChallenge?.judgeParts, [320, 40, 22, 5, 1]);

  // 跨端等价难度匹配
  const pcOptions = [
    { id: 'gen-437-4b-normal', kind: 'builtin', mode: '4B', difficulty: 'NORMAL', level: 3 },
    { id: 'gen-437-4b-middle', kind: 'builtin', mode: '4B', difficulty: 'MIDDLE', level: 8 },
    { id: 'gen-437-4b-hard', kind: 'builtin', mode: '4B', difficulty: 'HARD', level: 10 },
    { id: 'gen-437-4b-maximum', kind: 'builtin', mode: '4B', difficulty: 'MAXIMUM', level: 13 },
    { id: 'gen-437-6b-maximum', kind: 'builtin', mode: '6B', difficulty: 'MAXIMUM', level: 13 },
  ];
  const mobOptions = [
    { id: 'mob-gen-437-m8-normal', kind: 'builtin', mode: 'M8', difficulty: 'NORMAL', level: 3 },
    { id: 'mob-gen-437-m8-middle', kind: 'builtin', mode: 'M8', difficulty: 'MIDDLE', level: 8 },
    { id: 'mob-gen-437-m8-hard', kind: 'builtin', mode: 'M8', difficulty: 'HARD', level: 10 },
    { id: 'mob-gen-437-m8-maximum', kind: 'builtin', mode: 'M8', difficulty: 'MAXIMUM', level: 14 },
  ];
  assert.equal(pickOptionForSharedLink(mobOptions, { chartId: 'gen-437-4b-middle', difficulty: 'MIDDLE', mode: '4B', platform: 'mobile' })?.id, 'mob-gen-437-m8-middle');
  assert.equal(pickOptionForSharedLink(mobOptions, { chartId: 'gen-437-6b-maximum', difficulty: 'MAXIMUM', mode: '6B', platform: 'mobile' })?.id, 'mob-gen-437-m8-maximum');
  assert.equal(pickOptionForSharedLink(pcOptions, { chartId: 'mob-gen-437-m8-hard', difficulty: 'HARD', mode: 'M8', platform: 'pc' })?.id, 'gen-437-4b-hard');
  // 缺失精确难度时就近回退
  const pcWithoutSc = pcOptions.filter((o) => o.difficulty !== 'SC');
  assert.equal(pickOptionForSharedLink(pcWithoutSc, { chartId: 'mob-sc-437', difficulty: 'SC', mode: 'M8', platform: 'pc' })?.id, 'gen-437-4b-maximum');
});

test('v0.15 select-hall A-1 & A-Mobile redesign + mobile wheel-center bidirectional sync', async () => {
  // 1) 纯函数模块 #core/wheel-center-sync 独立单测
  assert.equal(findCenteredItemIndex(150, []), null);
  assert.equal(findCenteredItemIndex(Number.NaN, [{ id: 1, top: 0, height: 50 }]), null);

  const bounds = [
    { id: 101, top: 20, height: 56 },  // center 48
    { id: 102, top: 82, height: 56 },  // center 110
    { id: 103, top: 144, height: 56 }, // center 172
    { id: 104, top: 206, height: 56 }, // center 234
  ];
  assert.deepEqual(findCenteredItemIndex(10, bounds)?.id, 101);
  assert.deepEqual(findCenteredItemIndex(115, bounds)?.id, 102);
  assert.deepEqual(findCenteredItemIndex(168, bounds)?.id, 103);
  assert.deepEqual(findCenteredItemIndex(400, bounds)?.id, 104);

  assert.equal(
    computeCenterScrollTop({ containerClientHeight: 260, itemOffsetTop: 320, itemOffsetHeight: 56, maxScrollTop: 800 }),
    218
  );
  assert.equal(
    computeCenterScrollTop({ containerClientHeight: 260, itemOffsetTop: 20, itemOffsetHeight: 56, maxScrollTop: 800 }),
    0
  );
  assert.equal(
    computeCenterScrollTop({ containerClientHeight: 260, itemOffsetTop: 980, itemOffsetHeight: 56, maxScrollTop: 800 }),
    800
  );

  assert.equal(computeWheelPaddingY(260, 56), 102);
  assert.equal(computeWheelPaddingY(40, 56), 0);
  assert.equal(computeWheelPaddingY(0, 56), 0);

  // 2) HTML 完整性与 A-1 黑胶唱臂/声波环装饰标记
  const djHtml = await readFile(new URL('djxsl/index.html', root), 'utf8');
  assert.match(djHtml, /class="vinyl-pulse-ring ring-1"/);
  assert.match(djHtml, /class="vinyl-pulse-ring ring-2"/);
  assert.match(djHtml, /class="vinyl-tonearm"/);
  assert.match(djHtml, /"#core\/wheel-center-sync":\s*"\.\/js\/core\/wheel-center-sync\.js\?v=\d+"/);
  for (const id of [
    'tabCountAll', 'tabCountPlayable', 'tabCountFavorite', 'tabCountDraft',
    'songSearchInput', 'songTagFilter', 'songSortSelect', 'randomSongBtn',
    'modeFilterPills', 'langPills', 'filterSummary',
    'previewVinyl', 'previewAudioBtn', 'previewChartPills', 'previewPlayBtn', 'previewEditBtn',
    'previewScoreBlock', 'previewTop5List', 'previewDensityBlock', 'previewRatioWrap', 'npsSvg',
    'previewRankedBox', 'previewRankedToggle', 'mobilePreviewScrollCue',
  ]) {
    assert.ok(djHtml.includes(`id="${id}"`), `djxsl/index.html must preserve id="${id}"`);
  }

  // 3) CSS 分层契约：A-1 容器查询双列显式网格、胶囊开关、手机滚轮 snap 与 --mobile-wheel-pad、动效无障碍
  const { text: allCss } = await readAllDjxslCss();
  assert.match(allCss, /container:\s*stage-deck\s*\/\s*inline-size;/);
  assert.match(allCss, /@container\s+stage-deck\s*\(min-width:\s*470px\)/);
  assert.match(allCss, /#previewScoreBlock\s*\{[\s\S]*?grid-column:\s*1;[\s\S]*?grid-row:\s*1\s*\/\s*span\s*2;/);
  assert.match(allCss, /#previewDensityBlock\s*\{[\s\S]*?grid-column:\s*2;[\s\S]*?grid-row:\s*1;/);
  assert.match(allCss, /#previewRankedBox\s*\{[\s\S]*?grid-column:\s*2;[\s\S]*?grid-row:\s*2;/);
  assert.match(allCss, /\.ranked-switch-input\s*\{[\s\S]*?appearance:\s*none;/);
  assert.match(allCss, /scroll-snap-type:\s*y\s+mandatory;/);
  assert.match(allCss, /scroll-snap-align:\s*center;/);
  assert.match(allCss, /--mobile-wheel-pad/);
  assert.match(allCss, /@media\s*\(prefers-reduced-motion:\s*no-preference\)[\s\S]*?vinyl-pulse-expand/);

  // 4) select-hall-view.js 契约：引入居中模块、手机端 IntersectionObserver root、deferAsync 与用户手势抢占 + destroy()
  const hallSrc = await readFile(new URL('djxsl/js/ui/select-hall-view.js', root), 'utf8');
  assert.match(hallSrc, /from\s+'#core\/wheel-center-sync'/);
  assert.match(hallSrc, /const root = IS_MOBILE_PLATFORM\s*\?\s*els\.hallListPane/);
  assert.match(hallSrc, /deferAsync\s*=\s*false/);
  assert.match(hallSrc, /centerInWheel\s*=\s*false/);
  assert.match(hallSrc, /'touchstart',\s*releaseOnUserGesture/);
  assert.match(hallSrc, /'pointerdown',\s*releaseOnUserGesture/);
  assert.match(hallSrc, /'wheel',\s*releaseOnUserGesture/);
  assert.match(hallSrc, /scrollsnapchanging/);
  assert.match(hallSrc, /scrollend/);
  assert.match(hallSrc, /function destroy\(\)/);
  assert.match(hallSrc, /wheelAbortCtrl\.abort\(\)/);
});

test('v0.16 PC-only adaptive Fever (2-3 triggers per song) & theme-matched Fever background VFX (mobile untouched)', async () => {
  // 1) 全难度中位物量模拟验证：Full Combo 整首均落在 2~3 次 Fever 区间
  for (const [label, totalUnits] of [
    ['4B NORMAL', 402],
    ['4B MIDDLE', 724],
    ['4B HARD', 1217],
    ['4B MAXIMUM', 1654],
    ['4B SC', 2650],
  ]) {
    const sim = simulatePcFeverActivations({ totalUnits, durationMs: 210000 });
    assert.ok(
      sim.activations >= 2 && sim.activations <= 3,
      `${label} (${totalUnits} notes) expected 2~3 PC Fever activations, got ${sim.activations} (notesPerTrigger=${sim.notesPerTrigger})`
    );
  }
  assert.equal(computePcFeverNotesPerTrigger(100), 65);
  assert.equal(computePcFeverNotesPerTrigger(4000), 600);
  const tapD = computePcFeverChargeDelta({ totalUnits: 1200, tierValue: 1.0, isCritical: false });
  const critD = computePcFeverChargeDelta({ totalUnits: 1200, tierValue: 1.0, isCritical: true });
  assert.ok(Math.abs(critD / tapD - 2.2) < 0.001);

  // 2) PC 引擎行为：16s 倒计时期间不重叠二连触发、不断连阶梯升至 ×3、断连清零 streakTier
  await createEngineHarness(async () => {
    const canvas = createMockCanvas();
    const notes = [];
    for (let i = 0; i < 400; i += 1) {
      notes.push({ id: `p${i}`, timeMs: 1000 + i * 200, lane: i % 4, type: 'tap' });
    }
    const engine = new DJMaxGameEngine({ canvas });
    engine.setChart(normalizeChart({ id: 'v016-pc-fever', songId: 1, mode: '4B', durationMs: 90000, notes }));
    const maxTier = { key: 'j100', label: 'MAX 100%', value: 1.0, breaksCombo: false };
    const badTier = { key: 'brk', label: 'BAD', value: 0, breaksCombo: true };

    const need = computePcFeverNotesPerTrigger(engine.totalUnits);
    assert.equal(need, 106);
    for (let i = 0; i < need - 1; i += 1) {
      engine.applyJudgment(maxTier, 0, notes[i], false);
    }
    assert.equal(engine.feverMult, 1);
    engine.applyJudgment(maxTier, 0, notes[need - 1], false);
    assert.equal(engine.feverMult, 2);
    assert.equal(engine.feverStreakTier, 1);
    assert.equal(engine.feverActiveMsLeft, PC_FEVER_DURATION_MS);

    // 活跃期内不叠加升级
    engine.applyJudgment(maxTier, 0, notes[need], false);
    assert.equal(engine.feverMult, 2);
    assert.equal(engine.feverActiveMsLeft, PC_FEVER_DURATION_MS);

    // 经过 16s 后平滑回 ×1 且能量条清零，保留 streakTier 供下次升阶 ×3
    for (let k = 0; k < 400; k += 1) engine.updateGameplay(0.05);
    assert.equal(engine.feverMult, 1);
    assert.equal(engine.feverGauge, 0);
    assert.equal(engine.feverStreakTier, 1);

    for (let i = 0; i < need; i += 1) {
      engine.applyJudgment(maxTier, 0, notes[need + i], false);
    }
    assert.equal(engine.feverMult, 3);
    assert.equal(engine.feverStreakTier, 2);

    // 断连全部重置
    engine.applyJudgment(badTier, null, notes[0], false);
    assert.equal(engine.feverMult, 1);
    assert.equal(engine.feverStreakTier, 0);
    assert.equal(engine.feverGauge, 0);
    engine.destroy();
  });

  // 3) 手机端 M8 严格不受影响：单击 4.2 充能、10000ms 持续时间、PC 背景动效状态零增长
  await createEngineHarness(async () => {
    const canvas = createMockCanvas();
    const mNotes = [];
    for (let i = 0; i < 400; i += 1) {
      mNotes.push({ id: `m${i}`, timeMs: 1000 + i * 200, lane: i % 8, span: 1, type: 'tap' });
    }
    const mob = new DJMaxGameEngine({ canvas });
    mob.setChart(normalizeChart({ id: 'v016-m8-fever', songId: 2, mode: 'M8', platform: 'mobile', durationMs: 90000, notes: mNotes }));
    const perfTier = { key: 'j100', label: 'PERFECT', value: 1.0, breaksCombo: false };
    mob.applyJudgment(perfTier, 0, mNotes[0], false);
    assert.ok(Math.abs(mob.feverGauge - 4.2) < 0.001, 'mobile M8 Fever charge must remain 4.2 per note');
    mob.feverGauge = 100;
    mob.activateFever();
    assert.equal(mob.feverActiveMsLeft, 10000, 'mobile M8 Fever duration must remain 10000ms');
    mob._feverBgState = createPcFeverBgState();
    updatePcFeverBgState(mob, 0.05);
    assert.equal(mob._feverBgState.alpha, 0, 'mobile M8 must not drive PC Fever background VFX');
    mob.destroy();
  });

  // 4) 全部 6 套 PC 主题 G-1 实体精灵图集完整性、左右局部旋律走廊、drawImage 精灵绘制与 evenodd 逆向裁剪隔离
  const spriteUrls = collectAllSkinSpriteUrls();
  for (const t of PLAY_THEMES) {
    assert.ok(t.feverBgSpriteUrl, `theme ${t.id} missing feverBgSpriteUrl`);
    assert.equal(spriteUrls[`fever-bg-${t.id}`], t.feverBgSpriteUrl);
    const rel = t.feverBgSpriteUrl.split('?')[0];
    const abs = path.join(djxslRootPath, rel);
    assert.ok(existsSync(abs), `missing Fever BG sprite asset: ${abs}`);
    const buf = await readFile(abs);
    assert.ok(buf.byteLength > 10_000, `Fever BG sprite too small/empty: ${abs} (${buf.byteLength} bytes)`);
  }

  const clipRules = [];
  const drawImageCalls = [];
  await withPatchedGlobals(
    {
      Image: function MockSpriteImage() {
        this.naturalWidth = 1536;
        this.naturalHeight = 512;
        this.decoding = 'async';
        this.onload = null;
        this.onerror = null;
        Object.defineProperty(this, 'src', {
          set: () => {
            if (typeof this.onload === 'function') this.onload();
          },
        });
      },
    },
    () => createEngineHarness(async () => {
      const canvas = createMockCanvas();
      const ctx = canvas.getContext('2d');
      const origClip = ctx.clip;
      ctx.clip = (rule) => { clipRules.push(rule); origClip?.call(ctx, rule); };
      ctx.drawImage = (...args) => { drawImageCalls.push(args); };
      ctx.bezierCurveTo = () => {};
      ctx.quadraticCurveTo = () => {};
      ctx.ellipse = () => {};
      ctx.setLineDash = () => {};

      const eng = new DJMaxGameEngine({ canvas });
      eng.setChart(normalizeChart({
        id: 'v016-bg-themes',
        songId: 3,
        mode: '4B',
        durationMs: 20000,
        notes: [{ id: 't1', timeMs: 1000, lane: 0, type: 'tap' }],
      }));
      eng.feverMult = 3;
      for (const themeId of Object.keys(PC_FEVER_BG_THEMES)) {
        eng.setVisualStyle({ playTheme: themeId });
        eng.reducedMotion = false;
        updatePcFeverBgState(eng, 0.04);
        updatePcFeverBgState(eng, 0.04);
        eng.renderFrame();
        eng.reducedMotion = true;
        eng.renderFrame();
      }
      eng.setVisualStyle({ playTheme: 'viridis-forest' });
      eng.reducedMotion = false;
      updatePcFeverBgState(eng, 0.04);
      const actors = eng._feverBgState.actors || [];
      assert.ok(actors.some((a) => a.side === 'left' && a.role === 'main'), 'G-1 left melodic corridor must have main sprites');
      assert.ok(actors.some((a) => a.side === 'right' && a.role === 'main'), 'G-1 right melodic corridor must have main sprites');
      assert.ok(actors.some((a) => a.role === 'accent'), 'G-1 must include accent sprites (e.g. daisy petal)');
      drawImageCalls.length = 0;
      clipRules.length = 0;
      renderPcFeverBackground(eng, ctx, eng.getTrackGeometry(1280, 720, { active: false }), 1280, 720, {}, 0.35, 1000);
      assert.ok(clipRules.includes('evenodd'), 'PC Fever background must use evenodd inverse clip to protect playfield');
      assert.ok(drawImageCalls.length >= 10, `expected G-1 sprite drawImage calls >= 10, got ${drawImageCalls.length}`);
      eng.destroy();
    })
  );
});

test('v0.17 full-song coverage anti-truncation, long-song scaling, and silent outro fade-out', async () => {
  // 1) 全库 3,273 张谱面尾段覆盖与中段最大断档硬断言
  const packDir = new URL('djxsl/charts/packs/', root);
  const packFiles = (await readdir(packDir)).filter((f) => f.endsWith('.json')).sort();
  const scFiles = (await readdir(new URL('djxsl/charts/', root))).filter((f) => /^(sc|mob-sc)-.+\.json$/.test(f)).sort();

  const pcMidLong = [];
  const pcMidShort = [];
  const mobMidLong = [];
  const mobMidShort = [];
  let silentMarkedCount = 0;

  const auditOne = (raw, label) => {
    const ch = normalizeChart(raw);
    const notes = ch.notes || [];
    assert.ok(notes.length > 0, `${label} must not be empty`);
    const spans = notes
      .map((n) => [Number(n.timeMs) || 0, Math.max(Number(n.timeMs) || 0, Number(n.endMs ?? n.timeMs) || 0)])
      .sort((a, b) => a[0] - b[0]);
    let lastEnd = spans[0][1];
    let prevEnd = spans[0][1];
    let maxGap = 0;
    for (let i = 1; i < spans.length; i += 1) {
      if (spans[i][1] > lastEnd) lastEnd = spans[i][1];
      const gap = spans[i][0] - prevEnd;
      if (gap > maxGap) maxGap = gap;
      if (spans[i][1] > prevEnd) prevEnd = spans[i][1];
    }
    const refEnd = Number.isFinite(Number(ch.effectiveEndMs)) ? Number(ch.effectiveEndMs) : Number(ch.durationMs);
    if (Number.isFinite(Number(ch.effectiveEndMs))) silentMarkedCount += 1;
    const tailGap = refEnd - lastEnd;
    const maxTailAllowed = Number.isFinite(Number(ch.effectiveEndMs)) ? 15000 : 12000;
    assert.ok(
      tailGap <= maxTailAllowed,
      `${label} tail gap ${Math.round(tailGap)}ms exceeds ${maxTailAllowed}ms (lastEnd=${lastEnd}, refEnd=${refEnd}, dur=${ch.durationMs})`
    );
    assert.ok(
      maxGap <= 20000,
      `${label} internal gap ${Math.round(maxGap)}ms exceeds 20000ms`
    );

    if (ch.difficulty === 'MIDDLE') {
      const avgNps = notes.length / Math.max(1, ch.durationMs / 1000);
      if (ch.platform === 'pc' && ch.mode === '4B') {
        if (ch.durationMs >= 320000) pcMidLong.push({ count: notes.length, nps: avgNps });
        else if (ch.durationMs <= 215000) pcMidShort.push({ count: notes.length, nps: avgNps });
      } else if (ch.platform === 'mobile' && ch.mode === 'M8') {
        if (ch.durationMs >= 320000) mobMidLong.push({ count: notes.length, nps: avgNps });
        else if (ch.durationMs <= 215000) mobMidShort.push({ count: notes.length, nps: avgNps });
      }
    }
  };

  for (const pf of packFiles) {
    const pack = JSON.parse(await readFile(new URL(`djxsl/charts/packs/${pf}`, root), 'utf8'));
    for (const [cid, ch] of Object.entries(pack.charts || {})) {
      auditOne(ch, `${pf}:${cid}`);
    }
  }
  for (const sf of scFiles) {
    const ch = JSON.parse(await readFile(new URL(`djxsl/charts/${sf}`, root), 'utf8'));
    auditOne(ch, sf);
  }
  assert.ok(silentMarkedCount > 0, 'silent outro songs should carry effectiveEndMs');

  const mean = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0) / Math.max(1, arr.length);
  assert.ok(pcMidLong.length > 0 && pcMidShort.length > 0, 'need both long and short PC MIDDLE songs');
  assert.ok(mobMidLong.length > 0 && mobMidShort.length > 0, 'need both long and short M8 MIDDLE songs');
  assert.ok(
    mean(pcMidLong, (x) => x.count) > mean(pcMidShort, (x) => x.count) * 1.4,
    `long PC MIDDLE songs should have significantly more notes than short ones (${mean(pcMidLong, (x) => x.count).toFixed(1)} vs ${mean(pcMidShort, (x) => x.count).toFixed(1)})`
  );
  assert.ok(
    mean(mobMidLong, (x) => x.count) > mean(mobMidShort, (x) => x.count) * 1.4,
    `long M8 MIDDLE songs should have significantly more notes than short ones (${mean(mobMidLong, (x) => x.count).toFixed(1)} vs ${mean(mobMidShort, (x) => x.count).toFixed(1)})`
  );
  assert.ok(
    Math.abs(mean(pcMidLong, (x) => x.nps) - mean(pcMidShort, (x) => x.nps)) <= 1.2,
    'PC MIDDLE NPS should remain consistent across song lengths'
  );

  // 2) outro-fade.js 纯逻辑单测
  const normalPlan = computeEffectiveSongEndMs({
    chart: { durationMs: 200000 },
    lastNoteEndMs: 200000 - (SILENT_OUTRO_MIN_REMAINING_MS - 1000),
  });
  assert.equal(normalPlan.isEarlySilentOutro, false);
  assert.equal(normalPlan.endMs, 201200);

  const effPlan = computeEffectiveSongEndMs({
    chart: { durationMs: 240000, effectiveEndMs: 222000 },
    lastNoteEndMs: 218000,
  });
  assert.equal(effPlan.isEarlySilentOutro, true);
  assert.equal(effPlan.endMs, 222000);
  assert.ok(effPlan.fadeStartMs < effPlan.endMs && effPlan.fadeStartMs > 218000);

  const makeMockBuffer = (durSec, segments) => {
    const sr = 1000;
    const len = durSec * sr;
    const data = new Float32Array(len);
    for (const [sSec, eSec, amp] of segments) {
      for (let i = Math.round(sSec * sr); i < Math.min(len, Math.round(eSec * sr)); i += 1) {
        data[i] = amp;
      }
    }
    return {
      sampleRate: sr,
      length: len,
      numberOfChannels: 1,
      getChannelData: () => data,
    };
  };
  const silentBuf = makeMockBuffer(40, [[0, 22, 0.3], [22, 40, 0.01]]);
  const detected = detectSilentOutroStartMs(silentBuf, 20000, 40000);
  assert.ok(detected !== null && detected >= 21500 && detected <= 23000, `expected silent start near 22s, got ${detected}`);

  const reboundBuf = makeMockBuffer(40, [[0, 22, 0.3], [22, 32, 0.01], [32, 39, 0.25]]);
  assert.equal(detectSilentOutroStartMs(reboundBuf, 20000, 40000), null, 'must never cut a song that becomes loud again near the end');

  const g0 = computeOutroFadeGain(10000, 10000, 12000);
  const gMid = computeOutroFadeGain(11000, 10000, 12000);
  const gEnd = computeOutroFadeGain(12000, 10000, 12000);
  assert.equal(g0, 1);
  assert.ok(gMid > gEnd && gMid < g0 && gMid > 0.3 && gMid < 0.7);
  assert.ok(gEnd <= 0.001);

  // 3) DJMaxGameEngine 静音尾声提前淡出与结算集成测试
  await createEngineHarness(async () => {
    let finishCalled = 0;
    const mockFallback = { volume: 1, paused: false, pause() { this.paused = true; }, load() {}, removeAttribute() {} };
    const eng = new DJMaxGameEngine({
      canvas: createMockCanvas(),
      audioElement: mockFallback,
      onFinish: () => { finishCalled += 1; },
    });
    eng.setChart(normalizeChart({
      id: 'v017-silent-outro-test',
      songId: 441,
      mode: '4B',
      durationMs: 240000,
      effectiveEndMs: 222000,
      notes: [{ id: 'n1', timeMs: 217000, lane: 0, type: 'tap' }],
    }));
    eng.running = true;
    eng.currentSongMs = 221300;
    eng.updateGameplay(0.016);
    assert.ok(mockFallback.volume < 0.95 && mockFallback.volume > 0, `expected fade gain < 0.95, got ${mockFallback.volume}`);
    assert.equal(finishCalled, 0);
    eng.currentSongMs = 222050;
    eng.updateGameplay(0.016);
    assert.equal(finishCalled, 1, 'should finish early at effectiveEndMs');
    assert.equal(mockFallback.volume, 1, 'stopAudioPlayback must restore volume to 1');
    eng.destroy();
  });
});
