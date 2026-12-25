/**
 * scripts/tests/workshop_v2.test.mjs
 * Comprehensive invariant & regression test suite for Workshop v2 (6 invariant groups per §7.2):
 *  1. 24x12 Starter Presets math, zero-overlap, Smart Stack supportedSpans intersection & 4-tier collision/resize solver
 *  2. v1 -> v2 lossless migration (all legacy keys + cardOpacity 45->0.78 + custom wp) & v1/v2 backup import
 *  3. Layout/userData decoupling (0 data loss on preset switch), multi-tab `rev` dirty-slice merge & QuotaExceededError self-heal
 *  4. <script type="importmap"> 1-to-1 disk coverage, ?v= parity, <head> boot/security rules & _headers / font checks
 *  5. Full-site CSS @layer order, 0 unlayered rule leaks, and 0 !important in festival skins
 *  6. Security (sanitizeHttpUrl XSS vectors, 0 eval, safe calculator), IME Enter guards, 2026 Mangzhong solar term,
 *     zero-dep pinyin initials, and 18-wallpaper disk manifest (incl. wallpaper-17.png & wallpaper-15.jpg)
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import moduleApi from 'node:module';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve('.');
const WORKSHOP_DIR = path.join(REPO_ROOT, 'workshop');
const WORKSHOP_HTML_PATH = path.join(WORKSHOP_DIR, 'index.html');
const WORKSHOP_HTML = fs.readFileSync(WORKSHOP_HTML_PATH, 'utf8');

// Extract importmap from workshop/index.html and register synchronous Node 24 loader hooks
// so tests import the exact same bare `#core/*`, `#grid/*`, `#widgets/*`, `#ui/*` specifiers as the browser.
function extractImportMap(html) {
  const match = /<script\s+type="importmap"\s*>([\s\S]*?)<\/script>/i.exec(html);
  assert.ok(match, 'workshop/index.html 必须包含 <script type="importmap">');
  const parsed = JSON.parse(match[1]);
  assert.ok(parsed && typeof parsed.imports === 'object', 'importmap JSON 必须包含 imports 对象');
  return parsed.imports;
}

const IMPORT_MAP = extractImportMap(WORKSHOP_HTML);

moduleApi.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.prototype.hasOwnProperty.call(IMPORT_MAP, specifier)) {
      const targetRel = IMPORT_MAP[specifier].split('?')[0];
      const absPath = path.resolve(WORKSHOP_DIR, targetRel);
      return {
        url: pathToFileURL(absPath).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  DEFAULT_LAYOUT_ID,
  DEFAULT_LAYOUT_VERSION,
  DEFAULT_APPEARANCE,
  DEFAULT_LIGHTING,
  PRESETS,
  OFFICIAL_WALLPAPERS,
  SCENIC_WALLPAPERS,
  ALL_ART_WALLPAPERS,
  BUILTIN_CN_CITIES,
} = await import('#core/presets');
const { sanitizeHdslbUrl, sanitizeBilibiliPostUrl } = await import('#core/specimen-hub');
const { WIDGET_REGISTRY } = await import('#widgets/registry');
const {
  GRID_COLS,
  GRID_ROWS,
  rectsOverlap,
  isInsideGrid,
  resolvePlacement,
  resolveResize,
} = await import('#grid/engine');
const {
  canMergeIntoStack,
  getStackSupportedSpans,
  mergeIntoStack,
  unstackChild,
} = await import('#grid/smart-stack');
const {
  LEGACY_PRESET_IDS,
  sanitizeBookmarks,
  sanitizeStateV2,
  migrateV1ToV2,
  parseAndValidateBackup,
  buildBackupPayload,
} = await import('#core/migration');
const {
  store,
  mergeDirtySlices,
  safeSetStorage,
  STORAGE_KEYS,
} = await import('#core/store');
const {
  audioHub,
  getSongId,
  MOOD_CHANNELS,
  PLAY_MODES,
} = await import('#core/audio-hub');
const { describeUvIndex } = await import('#core/weather-hub');
const { sanitizeHttpUrl, sanitizeColor } = await import('#core/url-safety');
const { getSolarTermForDate, getShanghaiDateKey } = await import('#core/lunar-solar');
const { LightingEngine } = await import('#lighting/engine');
const { evaluateExpression } = await import('#widgets/calculator');
const { resolveNextOccurrence } = await import('#widgets/countdown');
const { parseFeedDocument } = await import('#widgets/feed-reader');
const { matchBuiltinCities } = await import('#widgets/weather');
const { getPinyinInitials, flattenBookmarks } = await import('#ui/command-palette');

function listFilesRecursive(dir, extFilter = null) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, extFilter));
    } else if (!extFilter || entry.name.endsWith(extFilter)) {
      out.push(full);
    }
  }
  return out;
}

function makeMockStorage(initial = {}, { quotaLimitBytes = Infinity, blocked = false } = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  const totalBytes = () => {
    let sum = 0;
    for (const [k, v] of map.entries()) sum += k.length + v.length;
    return sum;
  };
  return {
    _map: map,
    get length() {
      return map.size;
    },
    key(i) {
      return Array.from(map.keys())[i] ?? null;
    },
    getItem(k) {
      if (blocked) throw new Error('SecurityError');
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      if (blocked) throw new Error('SecurityError');
      const val = String(v);
      const prevLen = map.has(k) ? map.get(k).length : 0;
      const nextBytes = totalBytes() - prevLen + val.length + (map.has(k) ? 0 : k.length);
      if (nextBytes > quotaLimitBytes) {
        const err = new Error('QuotaExceededError');
        err.name = 'QuotaExceededError';
        throw err;
      }
      map.set(k, val);
    },
    removeItem(k) {
      if (blocked) throw new Error('SecurityError');
      map.delete(k);
    },
  };
}

function spanMatches(supportedSpans, w, h) {
  return (supportedSpans || []).some((s) => {
    const sw = Array.isArray(s) ? s[0] : s.w;
    const sh = Array.isArray(s) ? s[1] : s.h;
    return sw === w && sh === h;
  });
}

// ============================================================================
// 1. 24x12 Single Canonical Default Layout, Zero Overlap, Smart Stack & Collision Solver
// ============================================================================
test('1. 24x12 单一默认布局（晴空浮岛）边界、零重叠、70%+ 呼吸区、无多预设栏与四级碰撞求解器', () => {
  assert.equal(GRID_COLS, 24);
  assert.equal(GRID_ROWS, 12);
  assert.equal(DEFAULT_LAYOUT_ID, 'clear-sky');
  assert.equal(DEFAULT_LAYOUT_VERSION, 4);

  assert.deepEqual(
    Object.keys(PRESETS),
    ['clear-sky'],
    '仅保留单一默认布局 clear-sky，不得存在多套预设切换',
  );
  assert.ok(!WORKSHOP_HTML.includes('id="presetQuickBar"'), 'workshop/index.html 必须移除多预设栏 #presetQuickBar');
  assert.ok(WORKSHOP_HTML.includes('id="editResetLayoutBtn"'), 'workshop/index.html 编辑栏必须提供 #editResetLayoutBtn 恢复默认按钮');

  const preset = PRESETS[DEFAULT_LAYOUT_ID];
  assert.ok(preset, '缺少单一默认布局 clear-sky');
  assert.equal(preset.widgets.length, 5, '晴空浮岛默认布局应恰好包含 5 个核心浮岛组件');
  assert.deepEqual(
    preset.widgets.map((w) => w.type),
    ['clock', 'weather', 'smart-search', 'bookmarks', 'mini-radio'],
    '晴空浮岛默认布局组件集合应为 clock / weather / smart-search / bookmarks / mini-radio',
  );

  // w-radio upgraded to 5x3 at (8,8), flush top & bottom with w-bm (y=8..10)
  const wRadio = preset.widgets.find((w) => w.id === 'w-radio');
  const wBm = preset.widgets.find((w) => w.id === 'w-bm');
  assert.ok(wRadio && wBm, '晴空浮岛必须包含 w-radio 与 w-bm');
  assert.deepEqual(
    { x: wRadio.x, y: wRadio.y, w: wRadio.w, h: wRadio.h },
    { x: 8, y: 8, w: 5, h: 3 },
    '默认黑胶电台卡应升级为 5x3 且位于 (8,8) 与书签墙顶底齐平',
  );
  assert.equal(wRadio.y, wBm.y, 'w-radio 应与 w-bm 顶部齐平');
  assert.equal(wRadio.y + wRadio.h, wBm.y + wBm.h, 'w-radio 应与 w-bm 底部齐平');
  assert.ok(
    spanMatches(WIDGET_REGISTRY['mini-radio'].supportedSpans, 5, 3),
    'WIDGET_REGISTRY["mini-radio"].supportedSpans 必须包含 5x3',
  );

  let occupiedCells = 0;
  for (let i = 0; i < preset.widgets.length; i += 1) {
    const w = preset.widgets[i];
    assert.ok(isInsideGrid(w), `clear-sky 组件 ${w.id} 越界: (${w.x},${w.y},${w.w},${w.h})`);
    occupiedCells += w.w * w.h;

    for (let j = i + 1; j < preset.widgets.length; j += 1) {
      const other = preset.widgets[j];
      assert.equal(
        rectsOverlap(w, other),
        false,
        `clear-sky 发生重叠: ${w.id} vs ${other.id}`,
      );
    }

    const meta = WIDGET_REGISTRY[w.type];
    assert.ok(meta, `clear-sky 引用了未注册组件 ${w.type}`);
    assert.ok(
      spanMatches(meta.supportedSpans, w.w, w.h),
      `clear-sky 组件 ${w.type} 尺寸 ${w.w}x${w.h} 不在 supportedSpans 中`,
    );
  }

  const whitespaceRatio = 1 - occupiedCells / (GRID_COLS * GRID_ROWS);
  assert.equal(occupiedCells, 79, '晴空浮岛 5x3 黑胶升级后总占用应为 79/288 格');
  assert.ok(
    whitespaceRatio >= 0.70,
    `晴空浮岛留白率应 >=70%，实际 ${(whitespaceRatio * 100).toFixed(1)}%`,
  );

  const rightPristineZone = { x: 13, y: 1, w: 12, h: 12 };
  const skyRiverZone = { x: 1, y: 7, w: 24, h: 1 };
  const topMarginZone = { x: 1, y: 1, w: 24, h: 1 };
  const bottomBufferZone = { x: 1, y: 11, w: 24, h: 2 };
  for (const w of preset.widgets) {
    assert.equal(
      rectsOverlap(w, rightPristineZone),
      false,
      `晴空浮岛右侧人物赏景区 (cols 13..24, rows 1..12) 必须 100% 无遮挡，冲突组件: ${w.id}`,
    );
    assert.equal(
      rectsOverlap(w, skyRiverZone),
      false,
      `晴空浮岛水平天际呼吸带 (row 7) 必须 100% 无遮挡，冲突组件: ${w.id}`,
    );
    assert.equal(
      rectsOverlap(w, topMarginZone),
      false,
      `晴空浮岛顶部留白行 (row 1) 必须 100% 无遮挡，冲突组件: ${w.id}`,
    );
    assert.equal(
      rectsOverlap(w, bottomBufferZone),
      false,
      `晴空浮岛底部 Dock 呼吸缓冲行 (rows 11..12) 必须 100% 无遮挡，冲突组件: ${w.id}`,
    );
  }

  // Pure 4-tier collision solver checks
  const baseLayout = [
    { id: 'a', type: 'clock', x: 1, y: 1, w: 6, h: 3, viewPrefs: {} },
    { id: 'b', type: 'weather', x: 9, y: 1, w: 6, h: 3, viewPrefs: {} },
    { id: 'c', type: 'todo', x: 17, y: 8, w: 6, h: 4, viewPrefs: {} },
  ];

  // Tier 0: empty slot drop leaves neighbors untouched
  const t0 = resolvePlacement(baseLayout, 'a', { x: 1, y: 6, w: 6, h: 3 });
  assert.equal(t0.valid, true);
  assert.equal(t0.tier, 0);
  assert.deepEqual(t0.widgets.find((w) => w.id === 'b'), baseLayout[1]);
  assert.deepEqual(t0.widgets.find((w) => w.id === 'c'), baseLayout[2]);

  // Tier 1: 1-to-1 same-size swap swaps B into A's originRect
  const t1 = resolvePlacement(baseLayout, 'a', { x: 9, y: 1, w: 6, h: 3 });
  assert.equal(t1.valid, true);
  assert.equal(t1.tier, 1);
  assert.equal(t1.widgets.find((w) => w.id === 'b').x, 1);
  assert.equal(t1.widgets.find((w) => w.id === 'b').y, 1);
  assert.deepEqual(t1.widgets.find((w) => w.id === 'c'), baseLayout[2]);

  // Tier 2: Depth-1 local orthogonal nudge (different sizes where B can't swap cleanly)
  const nudgeLayout = [
    { id: 'a', type: 'clock', x: 2, y: 2, w: 4, h: 2, viewPrefs: {} },
    { id: 'blocker', type: 'memo', x: 2, y: 4, w: 6, h: 4, viewPrefs: {} },
    { id: 'b', type: 'mini-radio', x: 10, y: 2, w: 6, h: 4, viewPrefs: {} },
    { id: 'innocent', type: 'art-frame', x: 19, y: 2, w: 5, h: 6, viewPrefs: {} },
  ];
  const t2 = resolvePlacement(nudgeLayout, 'a', { x: 10, y: 2, w: 4, h: 2 }, { dx: 1, dy: 0 });
  assert.equal(t2.valid, true);
  assert.ok(t2.tier === 1 || t2.tier === 2);
  // Innocent third-party card MUST NEVER cascade-move
  assert.deepEqual(t2.widgets.find((w) => w.id === 'innocent'), nudgeLayout[3]);
  // Zero overlap across all returned widgets
  for (let i = 0; i < t2.widgets.length; i += 1) {
    assert.ok(isInsideGrid(t2.widgets[i]));
    for (let j = i + 1; j < t2.widgets.length; j += 1) {
      assert.equal(rectsOverlap(t2.widgets[i], t2.widgets[j]), false);
    }
  }

  // Resize boundary clamp + left edge-borrow near col 24
  const edgeLayout = [{ id: 'r1', type: 'clock', x: 21, y: 1, w: 4, h: 2 }];
  const resized = resolveResize(edgeLayout, 'r1', { w: 8, h: 3 }, WIDGET_REGISTRY.clock.supportedSpans);
  assert.equal(resized.valid, true);
  assert.equal(resized.rect.w, 8);
  assert.equal(resized.rect.x, 17, '贴近第 24 列放大应向左借位至 x=17');
  assert.ok(isInsideGrid(resized.rect));

  // Smart Stack merge & single-child auto-unwrap
  const wWeather = { id: 'w1', type: 'weather', x: 2, y: 2, w: 4, h: 4, viewPrefs: {} };
  const wCountdown = { id: 'w2', type: 'countdown', x: 8, y: 2, w: 4, h: 2, viewPrefs: {} };
  const wSearch = { id: 'w3', type: 'smart-search', x: 12, y: 2, w: 8, h: 2, viewPrefs: {} };
  assert.equal(canMergeIntoStack(wCountdown, wWeather, WIDGET_REGISTRY), true);
  assert.equal(canMergeIntoStack(wSearch, wWeather, WIDGET_REGISTRY), false, 'smart-search 严禁叠放');

  const merged = mergeIntoStack([wWeather, wCountdown], 'w2', 'w1', WIDGET_REGISTRY);
  assert.ok(merged && merged.widgets.length === 1);
  const stack = merged.widgets[0];
  assert.equal(stack.type, 'smart-stack');
  assert.equal(stack.w, 4);
  assert.equal(stack.h, 4);
  assert.equal(stack.children.length, 2);

  const unwrapped = unstackChild(merged.widgets, stack.id, 'w2');
  assert.ok(unwrapped);
  assert.equal(
    unwrapped.widgets.some((w) => w.type === 'smart-stack'),
    false,
    '剩余 1 张子卡时必须自动解包还原为独立组件，不留空壳容器',
  );
  assert.equal(unwrapped.widgets.length, 2);
});

// ============================================================================
// 2. v1 -> v2 Lossless Migration & v1/v2 Backup JSON Import
// ============================================================================
test('2. v1 -> v2 全量旧键无损迁移（含 cardOpacity 45->0.78、XSS 拦截）与 v1/v2 备份导入', () => {
  const v1Storage = makeMockStorage({
    start_bookmarks_v1: JSON.stringify([
      { name: 'B站', url: 'https://www.bilibili.com/', svgIcon: 'icon-brand-bilibili', iconBg: '#00a1d6' },
      { name: 'XSS', url: 'javascript:alert(1)' },
      { name: 'XSS2', url: 'data:text/html,<script>alert(1)</script>' },
      { name: 'GitHub', url: 'github.com', iconBg: 'expression(evil)' },
    ]),
    start_todos_v1: JSON.stringify([
      { id: 't1', text: '听小松绿歌单', done: false },
      { id: 't2', text: '整理书签', done: true },
    ]),
    start_memo_v1: '今日灵感：晨露玻璃很清爽',
    start_settings_v1: JSON.stringify({
      cardOpacity: 45,
      cardBlur: 24,
      maskDarkness: 30,
      wpFit: 'fill',
      wpPos: 'center center',
    }),
    start_wallpaper_v1: JSON.stringify({ type: 'custom' }),
    start_custom_wp_data: 'data:image/jpeg;base64,/9j/4AAQ',
    start_search_engine_v1: 'bilibili',
    start_weather_city_v1: '苏州',
    start_weather_v1: JSON.stringify({ data: { cityName: '苏州' } }),
    xsl_ambience_pref_v1: JSON.stringify({
      remember: true,
      disabled: false,
      mode: 'manual',
      time: 'sunset',
    }),
  });

  const v2 = migrateV1ToV2(v1Storage);
  assert.equal(v2.schemaVersion, 2);
  // cardOpacity === 45 (v1 default) MUST upgrade to v2 golden default 0.78
  assert.equal(v2.appearance.cardOpacity, 0.78, 'v1 默认 cardOpacity=45 必须升级为 v2 黄金默认 0.78');
  assert.equal(v2.appearance.glassBlur, 18, 'cardBlur=24 应钳制至上限 18');
  assert.equal(v2.appearance.wallpaperDim, 0.3, 'maskDarkness=30 应转换为 wallpaperDim=0.3');
  assert.equal(v2.wallpaper.source, 'custom');
  assert.equal(v2.wallpaper.fitMode, 'cover', 'v1 wpFit=fill 应映射为 cover');
  assert.equal(v2.wallpaper.coverPos, 'center center');
  assert.equal(v2.lighting.timeMode, 'sunset');
  assert.equal(v2.userData.searchEngine, 'bilibili');
  assert.equal(v2.userData.memo.content, '今日灵感：晨露玻璃很清爽');
  assert.equal(v2.userData.todos.items.length, 2);
  assert.equal(v2.userData.weatherCity.mode, 'manual');
  assert.equal(v2.userData.weatherCity.name, '苏州');
  assert.ok(Number.isFinite(v2.userData.weatherCity.lat), '苏州应命中内置 60 城离线坐标字典');

  // XSS bookmarks stripped, valid bookmarks kept with sanitized URL & color
  assert.equal(v2.userData.bookmarks.length, 2, 'javascript:/data: 书签必须被全部拦截');
  assert.equal(v2.userData.bookmarks[0].iconKey, 'bilibili');
  assert.equal(v2.userData.bookmarks[1].url, 'https://github.com/');

  // User-modified non-45 cardOpacity is preserved (divided by 100 and clamped)
  const v1CustomOpacity = makeMockStorage({
    start_settings_v1: JSON.stringify({ cardOpacity: 65 }),
    xsl_ambience_pref_v1: JSON.stringify({ disabled: true, remember: false }),
  });
  const v2Custom = migrateV1ToV2(v1CustomOpacity);
  assert.equal(v2Custom.appearance.cardOpacity, 0.65);
  assert.equal(v2Custom.lighting.particlesEnabled, false);
  assert.equal(v2Custom.lighting.motionPaused, true);

  // Backup import: BOTH v1 and v2 formats supported with strict XSS sanitization
  const v1BackupRes = parseAndValidateBackup(
    JSON.stringify({
      version: 1,
      settings: { cardOpacity: 72, cardBlur: 10 },
      bookmarks: [
        { title: '恶链', url: 'javascript:evil()' },
        { title: '主页', url: 'https://viridis.love/' },
      ],
      todos: [{ text: '备份待办', done: false }],
      memo: '来自 v1 备份',
    }),
  );
  assert.equal(v1BackupRes.ok, true);
  assert.equal(v1BackupRes.sourceVersion, 1);
  assert.equal(v1BackupRes.state.userData.bookmarks.length, 1);
  assert.equal(v1BackupRes.state.userData.memo.content, '来自 v1 备份');

  const v2Payload = buildBackupPayload(v2);
  const v2BackupRes = parseAndValidateBackup(JSON.stringify(v2Payload));
  assert.equal(v2BackupRes.ok, true);
  assert.equal(v2BackupRes.sourceVersion, 2);
});

// ============================================================================
// 3. Layout/userData Decoupling, Smart Legacy Upgrade, Multi-Tab Merge & Quota Heal
// ============================================================================
test('3. 布局/业务数据解耦重置与撤销、旧预设与 v3->v4 自动升维、4 项持久化 Bug 回归、多标签 rev 合并与 Quota 自愈', () => {
  const storage = makeMockStorage();
  store.init({ storage, reset: true, noListeners: true });
  assert.equal(store.getState().layout.activePreset, 'clear-sky');
  assert.equal(store.getState().layout.layoutVersion, 4);
  assert.equal(DEFAULT_LIGHTING.interactiveFx, true);
  assert.equal(store.getState().lighting.interactiveFx, true);
  assert.equal(store.getState().userData.radio.playMode, 'shuffle');
  assert.deepEqual(store.getState().userData.radio.likedIds, []);

  store.updateSlice('userData.memo', (m) => ({ ...m, content: '绝不可丢失的长便签' }));
  store.updateSlice('userData.todos', (t) => ({
    ...t,
    mit: { text: '完成毕业歌单整理', done: false, date: '2026-12-15' },
  }));
  store.updateSlice('userData.weatherCity', () => ({
    mode: 'manual',
    name: '杭州',
    lat: 30.2741,
    lon: 120.1551,
  }));

  const beforeUserData = structuredClone(store.getState().userData);

  // (a) Custom layout mutation -> resetToDefaultLayout() -> undo() preserves 100% of userData
  const customWidgets = [
    { id: 'w-custom-clock', type: 'clock', x: 1, y: 1, w: 6, h: 3, viewPrefs: { style: 'minimal' } },
    { id: 'w-custom-memo', type: 'memo', x: 8, y: 2, w: 6, h: 4, viewPrefs: {} },
  ];
  store.commitLayout(customWidgets, { recordUndo: true });
  assert.equal(store.getState().layout.activePreset, 'custom');
  assert.equal(store.getState().layout.layoutVersion, 4);
  assert.equal(store.getState().layout.widgets.length, 2);
  assert.deepEqual(store.getState().userData, beforeUserData, '修改自定义布局严禁丢失任何 userData');

  assert.equal(store.resetToDefaultLayout(), true);
  assert.equal(store.getState().layout.activePreset, 'clear-sky');
  assert.equal(store.getState().layout.layoutVersion, 4);
  assert.equal(store.getState().layout.widgets.length, 5);
  assert.deepEqual(store.getState().userData, beforeUserData, '恢复默认布局严禁丢失任何 userData');

  assert.equal(store.undo(), true);
  assert.equal(store.getState().layout.activePreset, 'custom');
  assert.equal(store.getState().layout.widgets.length, 2);
  assert.deepEqual(store.getState().userData, beforeUserData, '撤销恢复默认布局严禁破坏 userData');

  // Compatibility wrapper applyPreset safely delegates to canonical 'clear-sky'
  assert.equal(store.applyPreset('morning-dew'), true);
  assert.equal(store.getState().layout.activePreset, 'clear-sky');
  assert.deepEqual(store.getState().userData, beforeUserData);

  // (b) Legacy morning-dew / daily-studio / cozy-gallery saved state (< v4) auto-upgrades -> clear-sky v4
  assert.equal(LEGACY_PRESET_IDS.has('morning-dew'), true);
  assert.equal(LEGACY_PRESET_IDS.has('daily-studio'), true);
  assert.equal(LEGACY_PRESET_IDS.has('cozy-gallery'), true);

  for (const legacyId of ['morning-dew', 'daily-studio', 'cozy-gallery']) {
    const legacySaved = {
      schemaVersion: 2,
      rev: 4,
      updatedAt: Date.now() - 10000,
      writerTabId: 'old-tab',
      appearance: {
        glassBlur: 16,
        cardOpacity: 0.78,
        cardRadius: 22,
        gridGap: 14,
        lightIntensity: 0.72,
        wallpaperDim: 0.12,
        adaptiveSeedFromWallpaper: false,
        dockPosition: 'bottom',
        dockAutoHide: false,
      },
      layout: {
        activePreset: legacyId,
        widgets: [
          { id: 'w-old-1', type: 'clock', x: 1, y: 1, w: 7, h: 3, viewPrefs: {} },
          { id: 'w-old-2', type: 'art-frame', x: 18, y: 8, w: 7, h: 5, viewPrefs: {} },
        ],
      },
      userData: structuredClone(beforeUserData),
    };
    const legacyStorage = makeMockStorage({
      [STORAGE_KEYS.STATE]: JSON.stringify(legacySaved),
    });
    const hydrated = store.init({ storage: legacyStorage, reset: true, noListeners: true });
    assert.equal(hydrated.layout.activePreset, 'clear-sky', `旧预设 ${legacyId} 应自动升维为 clear-sky`);
    assert.equal(hydrated.layout.layoutVersion, 4, `旧预设 ${legacyId} 升级后 layoutVersion 应为 4`);
    assert.equal(hydrated.layout.widgets.length, 5, `旧预设 ${legacyId} 升级后应使用 5 枚晴空浮岛组件`);
    const upgradedRadio = hydrated.layout.widgets.find((w) => w.id === 'w-radio');
    assert.deepEqual(
      { x: upgradedRadio.x, y: upgradedRadio.y, w: upgradedRadio.w, h: upgradedRadio.h },
      { x: 8, y: 8, w: 5, h: 3 },
      `旧预设 ${legacyId} 升级后黑胶电台应为 5x3 (8,8)`,
    );
    assert.deepEqual(hydrated.userData, beforeUserData, `旧预设 ${legacyId} 自动升维严禁丢失任何 userData`);
    assert.equal(hydrated.appearance.cardOpacity, DEFAULT_APPEARANCE.cardOpacity, '未改动旧版默认透明度应自动刷新为轻透默认值 0.62');
    assert.equal(hydrated.appearance.cardRadius, DEFAULT_APPEARANCE.cardRadius);
    assert.equal(hydrated.appearance.gridGap, DEFAULT_APPEARANCE.gridGap);
    assert.equal(hydrated.appearance.wallpaperDim, DEFAULT_APPEARANCE.wallpaperDim);

    const syncedBoot = JSON.parse(legacyStorage.getItem(STORAGE_KEYS.BOOT));
    assert.equal(syncedBoot.appearance.cardOpacity, DEFAULT_APPEARANCE.cardOpacity, '自动升维后 boot 快照必须同步刷新');
  }

  // (b2) Smooth Layout v3 -> v4 Auto-Upgrade for 'clear-sky' (5x2 radio -> 5x3 radio, preserving userData & widget viewPrefs)
  const v3ClearSkySaved = {
    schemaVersion: 2,
    rev: 7,
    updatedAt: Date.now() - 8000,
    writerTabId: 'v3-tab',
    appearance: { ...DEFAULT_APPEARANCE },
    layout: {
      activePreset: 'clear-sky',
      layoutVersion: 3,
      widgets: [
        { id: 'w-clock', type: 'clock', x: 2, y: 2, w: 6, h: 3, viewPrefs: { style: 'hero', showSeconds: true } },
        { id: 'w-weather', type: 'weather', x: 8, y: 3, w: 4, h: 2, viewPrefs: {} },
        { id: 'w-search', type: 'smart-search', x: 2, y: 5, w: 10, h: 2, viewPrefs: { autoFocus: false, showHistory: true, openMode: 'smart' } },
        { id: 'w-bm', type: 'bookmarks', x: 2, y: 8, w: 6, h: 3, viewPrefs: { iconSize: 'md', tryOriginFavicon: false, frameless: true } },
        { id: 'w-radio', type: 'mini-radio', x: 8, y: 9, w: 5, h: 2, viewPrefs: { showQueue: false } },
      ],
    },
    userData: structuredClone(beforeUserData),
  };
  const v3Storage = makeMockStorage({ [STORAGE_KEYS.STATE]: JSON.stringify(v3ClearSkySaved) });
  const upgradedV4 = store.init({ storage: v3Storage, reset: true, noListeners: true });
  assert.equal(upgradedV4.layout.activePreset, 'clear-sky');
  assert.equal(upgradedV4.layout.layoutVersion, 4, 'v3 clear-sky 应平滑升级至 layoutVersion=4');
  const v4Radio = upgradedV4.layout.widgets.find((w) => w.id === 'w-radio');
  assert.deepEqual(
    { x: v4Radio.x, y: v4Radio.y, w: v4Radio.w, h: v4Radio.h },
    { x: 8, y: 8, w: 5, h: 3 },
    'v3 clear-sky 升级至 v4 后 w-radio 必须升格为 5x3 (8,8)',
  );
  assert.equal(
    upgradedV4.layout.widgets.find((w) => w.id === 'w-clock')?.viewPrefs?.showSeconds,
    true,
    'v3 -> v4 升级应保留原组件 viewPrefs',
  );
  assert.deepEqual(upgradedV4.userData, beforeUserData, 'v3 -> v4 升级严禁丢失任何 userData');
  const persistedV4 = JSON.parse(v3Storage.getItem(STORAGE_KEYS.STATE));
  assert.equal(persistedV4.layout.layoutVersion, 4, 'v3 -> v4 升级结果必须立即落盘');
  assert.equal(persistedV4.rev, 8, 'v3 -> v4 落盘修订号应递增');

  // Customized sliders on legacy preset must be respected during layout upgrade
  const legacyCustomSliders = sanitizeStateV2({
    schemaVersion: 2,
    appearance: { glassBlur: 10, cardOpacity: 0.86, cardRadius: 22, gridGap: 14, wallpaperDim: 0.12 },
    layout: { activePreset: 'morning-dew', widgets: [] },
    userData: structuredClone(beforeUserData),
  });
  assert.equal(legacyCustomSliders.layout.activePreset, 'clear-sky');
  assert.equal(legacyCustomSliders.layout.layoutVersion, 4);
  assert.equal(legacyCustomSliders.appearance.cardOpacity, 0.86, '用户自定义的外观滑块在布局升维时必须保留');
  assert.equal(legacyCustomSliders.appearance.glassBlur, 10);

  // (c) Saved activePreset === 'custom' layout (v3) MUST NOT be overwritten during v3 -> v4 migration
  const customSaved = {
    schemaVersion: 2,
    rev: 9,
    updatedAt: Date.now() - 5000,
    writerTabId: 'custom-tab',
    appearance: { glassBlur: 14, cardOpacity: 0.7, cardRadius: 20, gridGap: 12, wallpaperDim: 0.1 },
    layout: {
      activePreset: 'custom',
      layoutVersion: 3,
      widgets: structuredClone(customWidgets),
    },
    userData: structuredClone(beforeUserData),
  };
  const customStorage = makeMockStorage({
    [STORAGE_KEYS.STATE]: JSON.stringify(customSaved),
  });
  const hydratedCustom = store.init({ storage: customStorage, reset: true, noListeners: true });
  assert.equal(hydratedCustom.layout.activePreset, 'custom', '用户自定义布局不得被默认升级覆写');
  assert.equal(hydratedCustom.layout.layoutVersion, 4, '用户自定义布局应标记 layoutVersion=4');
  assert.deepEqual(
    hydratedCustom.layout.widgets.map((w) => ({ id: w.id, x: w.x, y: w.y, w: w.w, h: w.h })),
    customWidgets.map((w) => ({ id: w.id, x: w.x, y: w.y, w: w.w, h: w.h })),
    '用户自定义组件坐标必须原封不动保留',
  );
  assert.deepEqual(hydratedCustom.userData, beforeUserData, '自定义布局升维标定严禁丢失 userData');

  // (d) ALL 4 fixed migration.js silent data-loss bugs + new radio fields persistence regression
  const bugRegStorage = makeMockStorage();
  store.init({ storage: bugRegStorage, reset: true, noListeners: true });

  // Bug 1: Custom countdowns using targetDate / repeatYearly / icon / color / MM-DD MUST survive reload
  store.updateSlice('userData.countdowns', (prev) => [
    ...(Array.isArray(prev) ? prev : []),
    {
      id: 'cd-custom-xmas',
      title: '圣诞夜演唱会',
      targetDate: '2026-12-25',
      repeatYearly: true,
      icon: '🎄',
      color: '#c08b5c',
      createdAt: '2026-12-20',
    },
    {
      id: 'cd-custom-mmdd',
      title: '周年特别日',
      date: '09-15',
      color: 'url(javascript:alert(1))',
    },
  ]);

  // Bug 2: Bookmark folders using `items` (from bookmarks.js) OR `children` AND empty folders MUST survive reload
  store.updateSlice('userData.bookmarks', () => [
    { id: 'bm-top', title: '小松绿歌单', url: 'https://viridis.love/', iconKey: 'viridis' },
    {
      id: 'fld-items',
      type: 'folder',
      title: '常用工具',
      items: [
        { id: 'bm-in-1', title: 'B站', url: 'https://www.bilibili.com/' },
        { id: 'bm-evil', title: 'XSS', url: 'javascript:alert(1)' },
      ],
    },
    {
      id: 'fld-empty',
      type: 'folder',
      title: '新建空夹',
      items: [],
    },
    {
      id: 'fld-legacy-children',
      type: 'folder',
      title: '旧结构夹',
      children: [{ id: 'bm-in-2', title: 'GitHub', url: 'https://github.com/' }],
    },
  ]);

  // Bug 3: artFrame.pinnedId accepts BOTH art-01..art-18 AND safe specimen IDs (rejecting unsafe strings)
  store.updateSlice('userData.artFrame', () => ({ mode: 'pinned', pinnedId: '112233445566778899' }));

  // Bug 4: searchEngine 'zhihu' MUST survive reload
  store.updateSlice('userData.searchEngine', () => 'zhihu');

  // New radio fields: playMode, liked mood, likedIds (deduped, CJK/JP safe)
  store.updateSlice('userData.radio', (prev) => ({
    ...prev,
    mood: 'liked',
    playMode: 'loop-one',
    likedIds: ['世末歌者', '少女レイ', '世末歌者', '  \u0007', 'song-42'],
  }));

  // Simulate full browser page refresh from persisted storage
  const reloaded = store.init({ storage: bugRegStorage, reset: true, noListeners: true });

  // Assert Bug 1 fixed
  const cdXmas = reloaded.userData.countdowns.find((c) => c.id === 'cd-custom-xmas');
  assert.ok(cdXmas, 'Bug 1 回归：自定义 targetDate 倒数日刷新后不得丢失');
  assert.equal(cdXmas.targetDate, '2026-12-25');
  assert.equal(cdXmas.date, '2026-12-25');
  assert.equal(cdXmas.repeatYearly, true);
  assert.equal(cdXmas.icon, '🎄');
  assert.equal(cdXmas.color, '#c08b5c');
  assert.equal(cdXmas.createdAt, '2026-12-20');
  const cdMmdd = reloaded.userData.countdowns.find((c) => c.id === 'cd-custom-mmdd');
  assert.ok(cdMmdd, 'Bug 1 回归：MM-DD 自定义倒数日刷新后不得丢失');
  assert.equal(cdMmdd.targetDate, '09-15');
  assert.equal(cdMmdd.repeatYearly, true);
  assert.equal(cdMmdd.color, undefined, '非法 color 注入必须被过滤');

  // Assert Bug 2 fixed
  const fldItems = reloaded.userData.bookmarks.find((b) => b.id === 'fld-items');
  assert.ok(fldItems && fldItems.type === 'folder', 'Bug 2 回归：使用 items 的书签夹刷新后不得丢失');
  assert.equal(fldItems.items.length, 1, '文件夹内非法 javascript: 书签必须被过滤且保留合法书签');
  assert.equal(fldItems.items[0].url, 'https://www.bilibili.com/');
  const fldEmpty = reloaded.userData.bookmarks.find((b) => b.id === 'fld-empty');
  assert.ok(fldEmpty && fldEmpty.type === 'folder' && Array.isArray(fldEmpty.items) && fldEmpty.items.length === 0, 'Bug 2 回归：空书签文件夹必须保留');
  const fldLegacy = reloaded.userData.bookmarks.find((b) => b.id === 'fld-legacy-children');
  assert.ok(fldLegacy && Array.isArray(fldLegacy.items) && fldLegacy.items.length === 1, 'Bug 2 回归：兼容 children 字段并归一化为 items');
  assert.equal(sanitizeBookmarks([{ type: 'folder', title: '空夹', children: [] }])[0].items.length, 0);

  // Assert Bug 3 fixed
  assert.equal(reloaded.userData.artFrame.mode, 'pinned');
  assert.equal(reloaded.userData.artFrame.pinnedId, '112233445566778899', 'Bug 3 回归：标本馆二创 pinnedId 刷新后不得重置为 null');
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, userData: { artFrame: { mode: 'pinned', pinnedId: 'art-12' } } }).userData.artFrame.pinnedId,
    'art-12',
    '官方绿图 art-01..art-18 仍允许固定',
  );
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, userData: { artFrame: { mode: 'pinned', pinnedId: 'specimen_draw-01' } } }).userData.artFrame.pinnedId,
    'specimen_draw-01',
  );
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, userData: { artFrame: { mode: 'pinned', pinnedId: '../evil<script>' } } }).userData.artFrame.pinnedId,
    null,
    '非法 pinnedId 必须被置 null',
  );

  // Assert Bug 4 fixed
  assert.equal(reloaded.userData.searchEngine, 'zhihu', 'Bug 4 回归：知乎搜索引擎刷新后不得回退 bing');

  // Assert new radio fields + audioHub / weatherHub contracts
  assert.equal(reloaded.userData.radio.mood, 'liked');
  assert.equal(reloaded.userData.radio.playMode, 'loop-one');
  assert.deepEqual(reloaded.userData.radio.likedIds, ['世末歌者', '少女レイ', 'song-42']);
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, userData: { radio: { playMode: 'invalid-mode', likedIds: Array.from({ length: 600 }, (_, i) => `s-${i}`) } } }).userData.radio.playMode,
    'shuffle',
  );
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, userData: { radio: { likedIds: Array.from({ length: 600 }, (_, i) => `s-${i}`) } } }).userData.radio.likedIds.length,
    500,
    'likedIds 上限应为 500 条',
  );
  assert.ok(MOOD_CHANNELS.some((c) => c.id === 'liked'), 'audioHub.MOOD_CHANNELS 必须包含 liked 红心频道');
  assert.deepEqual(PLAY_MODES, ['shuffle', 'order', 'loop-one']);
  assert.equal(getSongId({ song_name: '世末歌者', display_song_name: '世末歌者' }), '世末歌者');
  assert.equal(getSongId({ audio_id: 'aud-9', song_name: '世末歌者' }), 'aud-9');
  assert.equal(audioHub.getSafeLyricsUrl({ song_name: '少女レイ' }), 'https://viridis.love/?song=%E5%B0%91%E5%A5%B3%E3%83%AC%E3%82%A4');
  assert.equal(audioHub.setPlayMode('order'), 'order');
  assert.equal(audioHub.cyclePlayMode(), 'loop-one');
  assert.equal(audioHub.cyclePlayMode(), 'shuffle');
  assert.equal(audioHub.toggleLike({ song_name: '蝴蝶' }), true);
  assert.equal(audioHub.isLiked({ song_name: '蝴蝶' }), true);
  assert.equal(audioHub.toggleLike({ song_name: '蝴蝶' }), false);
  assert.equal(audioHub.isLiked({ song_name: '蝴蝶' }), false);
  assert.equal(describeUvIndex(1), '弱');
  assert.equal(describeUvIndex(4), '中等');
  assert.equal(describeUvIndex(6), '较强');
  assert.equal(describeUvIndex(9), '强');
  assert.equal(describeUvIndex(11), '极强');

  // Lighting interactiveFx default & persistence through sanitizeStateV2 + store reload
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, lighting: {} }).lighting.interactiveFx,
    true,
    'lighting.interactiveFx 缺省时经 sanitizeStateV2 应默认为 true',
  );
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, lighting: { interactiveFx: false } }).lighting.interactiveFx,
    false,
    'lighting.interactiveFx=false 经 sanitizeStateV2 必须保留为 false',
  );
  assert.equal(
    sanitizeStateV2({ schemaVersion: 2, lighting: { interactiveFx: true } }).lighting.interactiveFx,
    true,
    'lighting.interactiveFx=true 经 sanitizeStateV2 必须保留为 true',
  );
  store.updateSlice('lighting', (prev) => ({ ...prev, interactiveFx: false }));
  const reloadedInteractiveOff = store.init({ storage: bugRegStorage, reset: true, noListeners: true });
  assert.equal(reloadedInteractiveOff.lighting.interactiveFx, false, 'lighting.interactiveFx=false 刷新后必须持久化');
  store.updateSlice('lighting', (prev) => ({ ...prev, interactiveFx: true }));
  const reloadedInteractiveOn = store.init({ storage: bugRegStorage, reset: true, noListeners: true });
  assert.equal(reloadedInteractiveOn.lighting.interactiveFx, true, 'lighting.interactiveFx=true 刷新后必须持久化');

  // Multi-tab Ctrl+T Read-Modify-Merge (`mergeDirtySlices`)
  const diskState = structuredClone(store.getState());
  diskState.rev = 5;
  diskState.writerTabId = 'tab-B';
  diskState.userData.memo.content = '标签 B 刚刚写下的新便签';
  diskState.layout = {
    activePreset: 'custom',
    layoutVersion: 4,
    widgets: structuredClone(customWidgets),
  };

  const staleTabA = structuredClone(store.getState());
  staleTabA.rev = 3;
  staleTabA.userData.memo.content = '标签 A 旧便签快照';
  staleTabA.userData.todos.items = [{ id: 'a1', text: '标签 A 新待办', done: true }];

  const merged = mergeDirtySlices(diskState, staleTabA, new Set(['userData.todos']), 'tab-A');
  assert.equal(merged.rev, 6, '修订号必须单调递增为 disk.rev + 1');
  assert.equal(merged.userData.memo.content, '标签 B 刚刚写下的新便签', '不得覆写他页未脏切片 memo');
  assert.equal(merged.layout.widgets.length, customWidgets.length, '不得覆写他页最新布局');
  assert.equal(merged.userData.todos.items[0].text, '标签 A 新待办', '必须合并本页脏切片 todos');

  // QuotaExceededError evicts evictable caches + legacy custom wp data and succeeds
  const tightStorage = makeMockStorage(
    {
      xsl_weather_cache_v2: 'x'.repeat(200),
      start_custom_wp_data: 'y'.repeat(300),
    },
    { quotaLimitBytes: 560 },
  );
  store.init({ storage: tightStorage, reset: true, noListeners: true });
  const writeOk = safeSetStorage(STORAGE_KEYS.BOOT, 'z'.repeat(250));
  assert.equal(writeOk, true, 'QuotaExceededError 时应自动驱逐可驱逐缓存并重试成功');
  assert.equal(tightStorage.getItem('xsl_weather_cache_v2'), null, '应已驱逐 xsl_weather_cache_v2');
  assert.equal(tightStorage.getItem('start_custom_wp_data'), null, '应已驱逐巨型 start_custom_wp_data');

  // Fully blocked storage falls back to in-memory Map cleanly
  const blockedStorage = makeMockStorage({}, { blocked: true });
  store.init({ storage: blockedStorage, reset: true, noListeners: true });
  assert.equal(store.isStorageRestricted(), true);
});

// ============================================================================
// 4. Import Map Completeness, Version Parity, <head> / _headers / Font Guards
// ============================================================================
test('4. importmap 映射表 1-to-1 文件树一致性、?v= 版本穿透与 <head> / _headers 基线', () => {
  const dirs = ['core', 'lighting', 'grid', 'ui', 'widgets', 'vendor'];
  const diskTargets = new Set();
  for (const d of dirs) {
    for (const abs of listFilesRecursive(path.join(WORKSHOP_DIR, 'js', d), '.js')) {
      const rel = `./${path.relative(WORKSHOP_DIR, abs).replace(/\\/g, '/')}`;
      diskTargets.add(rel);
    }
  }

  const mappedTargets = new Set();
  for (const [spec, rawTarget] of Object.entries(IMPORT_MAP)) {
    assert.match(rawTarget, /^\.\/js\/.+\.js\?v=\d+$/, `importmap 条目 ${spec} 必须带 ?v=N 版本号: ${rawTarget}`);
    const cleanTarget = rawTarget.split('?')[0];
    const abs = path.resolve(WORKSHOP_DIR, cleanTarget);
    assert.ok(fs.existsSync(abs), `importmap 指向的文件不存在: ${spec} -> ${cleanTarget}`);
    mappedTargets.add(cleanTarget);
  }

  for (const diskRel of diskTargets) {
    assert.ok(mappedTargets.has(diskRel), `磁盘模块漏登 importmap: ${diskRel}`);
  }

  // Every bare `#...` import across workshop/js/**/*.js must exist in IMPORT_MAP
  const allJsFiles = listFilesRecursive(path.join(WORKSHOP_DIR, 'js'), '.js').filter(
    (p) => !p.endsWith('data.js') && !p.endsWith('midautumn-skin.js'),
  );
  const bareImportRe = /['"](#[a-z]+\/[a-z0-9-]+)['"]/g;
  for (const file of allJsFiles) {
    const src = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = bareImportRe.exec(src)) !== null) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(IMPORT_MAP, m[1]),
        `${path.relative(WORKSHOP_DIR, file)} 引用了未登记的 importmap 标识符: ${m[1]}`,
      );
    }
  }

  // <head> & HTML structural contracts
  const head = WORKSHOP_HTML.slice(0, WORKSHOP_HTML.indexOf('</head>'));
  assert.match(head, /<meta\s+name="color-scheme"\s+content="light"\s*>/i);
  const fontPreload = /<link[^>]+xiaosonglu-kuaile-subset\.woff2\?v=\d+[^>]*>/i.exec(head);
  assert.ok(fontPreload, '<head> 必须预加载站酷快乐体子集 ?v=4');
  assert.ok(fontPreload[0].includes('crossorigin'), '字体 preload 必须带 crossorigin');
  assert.ok(!/fetchpriority\s*=\s*["']high["']/i.test(fontPreload[0]), '字体 preload 严禁加 fetchpriority="high"');

  // Desktop CSS stylesheets must be media="(min-width: 769px)"
  for (const cssFile of ['02-lighting.css', '03-grid.css', '04-components.css', 'midautumn-skin.css', 'christmas-skin.css']) {
    assert.match(
      head,
      new RegExp(`<link[^>]+href="css/${cssFile.replace('.', '\\.')}\\?v=\\d+"[^>]+media="\\(min-width: 769px\\)"`, 'i'),
      `${cssFile} 必须带 media="(min-width: 769px)" 防止手机端阻塞下载`,
    );
  }

  // Script 4A (festival) vs Script 4B (boot_v2) isolation
  const inlineScripts = [...head.matchAll(/<script(?![^>]*\b(?:src|type)=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  assert.equal(inlineScripts.length, 2, '<head> 应将防闪烁脚本物理拆分为 4A 与 4B 两个独立 <script>');
  assert.ok(inlineScripts[0].includes('xsl_festival_skin_pref'), '脚本 4A 应处理节日防闪烁');
  assert.ok(!inlineScripts[0].includes('document.createElement') && !inlineScripts[0].includes('document.head'), '脚本 4A 必须 VM 纯净（严禁 createElement/head）');
  assert.ok(!inlineScripts[1].includes('xsl_festival_skin_pref'), '脚本 4B 严禁包含 xsl_festival_skin_pref 字面量');
  assert.ok(inlineScripts[1].includes('xsl_home_boot_v2'), '脚本 4B 应读取 xsl_home_boot_v2');

  // All 15 brand symbols present in inline SVG sprite
  const requiredBrands = [
    'brand-viridis', 'brand-bilibili', 'brand-github', 'brand-youtube', 'brand-bing',
    'brand-music', 'brand-weibo', 'brand-zhihu', 'brand-baidu', 'brand-v2ex',
    'brand-juejin', 'brand-xiaohongshu', 'brand-douban', 'brand-mail', 'brand-ai',
  ];
  for (const sym of requiredBrands) {
    assert.ok(WORKSHOP_HTML.includes(`id="${sym}"`), `workshop/index.html 缺少内置品牌符号 #${sym}`);
  }

  // Zero inline event handlers, zero data.js, zero cross-origin live-status.js, zero /memes/ in mobile gate
  assert.doesNotMatch(WORKSHOP_HTML, /\son(?:click|load|change|input|submit|keydown)\s*=/i, '严禁使用内联事件属性');
  assert.doesNotMatch(WORKSHOP_HTML, /src="js\/data\.js/i, '严禁首屏加载 1.56MB js/data.js');
  assert.doesNotMatch(WORKSHOP_HTML, /viridis\.love\/js\/live-status\.js/i, '严禁加载跨域外链 live-status.js');

  const mobileGateHtml = WORKSHOP_HTML.slice(
    WORKSHOP_HTML.indexOf('class="mobile-gate-card"'),
    WORKSHOP_HTML.indexOf('class="desktop-shell"'),
  );
  assert.ok(mobileGateHtml.includes('https://viridis.love/'), '移动端引导卡必须含主站一键 CTA');
  assert.ok(!mobileGateHtml.includes('/memes/'), '移动端引导卡严禁放置 /memes/ 死循环链接');

  // Font asset & _headers verification
  const fontStat = fs.statSync(path.join(WORKSHOP_DIR, 'assets/xiaosonglu-kuaile-subset.woff2'));
  assert.ok(fontStat.size > 20000, 'workshop/assets/xiaosonglu-kuaile-subset.woff2 必须存在且有效');

  const headersText = fs.readFileSync(path.join(WORKSHOP_DIR, '_headers'), 'utf8');
  assert.ok(!/\bno-store\b/i.test(headersText), 'workshop/_headers 严禁使用 no-store 破坏 bfcache');
  assert.ok(headersText.includes('X-Content-Type-Options: nosniff'));
  assert.ok(headersText.includes('Referrer-Policy: strict-origin-when-cross-origin'));
  assert.ok(headersText.includes('X-Frame-Options: SAMEORIGIN'));
  assert.ok(headersText.includes('Permissions-Policy:'));
});

// ============================================================================
// 5. Full-Site CSS @layer Order, 0 Unlayered Leaks & 0 !important in Skins
// ============================================================================
function assertZeroUnlayeredCssRules(cssText, label) {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  let i = 0;
  const n = stripped.length;
  while (i < n) {
    while (i < n && /\s/.test(stripped[i])) i += 1;
    if (i >= n) break;

    // Read prelude up to `{` or `;`
    const start = i;
    while (i < n && stripped[i] !== '{' && stripped[i] !== ';') i += 1;
    const prelude = stripped.slice(start, i).trim();
    const delim = stripped[i];

    if (delim === ';') {
      assert.ok(
        prelude.startsWith('@layer') || prelude.startsWith('@charset'),
        `${label} 顶层存在非法裸语句: ${prelude}`,
      );
      i += 1;
      continue;
    }

    if (delim === '{') {
      assert.ok(
        prelude.startsWith('@layer') || prelude.startsWith('@font-face') || prelude.startsWith('@property'),
        `${label} 存在未包裹在 @layer 内的顶层规则: ${prelude.slice(0, 80)}`,
      );
      // Skip matching balanced braces
      let depth = 1;
      i += 1;
      while (i < n && depth > 0) {
        if (stripped[i] === '{') depth += 1;
        else if (stripped[i] === '}') depth -= 1;
        i += 1;
      }
      assert.equal(depth, 0, `${label} 花括号未闭合`);
    }
  }
}

test('5. 全站 CSS @layer 层序锁、100% 显式分层（0 未分层泄漏）与节日皮肤 0 !important', () => {
  const expectedOrder = '@layer reset, tokens, layout, components, skin, utilities;';
  const bootStyleMatch = /<style\s+id="boot-critical"[^>]*>([\s\S]*?)<\/style>/i.exec(WORKSHOP_HTML);
  assert.ok(bootStyleMatch, 'workshop/index.html 必须包含 <style id="boot-critical">');
  assert.ok(bootStyleMatch[1].includes(expectedOrder), '#boot-critical 首行必须声明完整 6 层级联序');
  assertZeroUnlayeredCssRules(bootStyleMatch[1], 'workshop/index.html#boot-critical');

  const cssFiles = [
    '00-layers.css',
    '01-tokens.css',
    '02-lighting.css',
    '03-grid.css',
    '04-components.css',
    'midautumn-skin.css',
    'christmas-skin.css',
  ];

  for (const name of cssFiles) {
    const css = fs.readFileSync(path.join(WORKSHOP_DIR, 'css', name), 'utf8');
    assertZeroUnlayeredCssRules(css, `workshop/css/${name}`);
  }

  const layersCss = fs.readFileSync(path.join(WORKSHOP_DIR, 'css/00-layers.css'), 'utf8');
  assert.ok(layersCss.includes(expectedOrder), '00-layers.css 必须声明完整 6 层级联序');

  const gridCss = fs.readFileSync(path.join(WORKSHOP_DIR, 'css/03-grid.css'), 'utf8');
  assert.ok(gridCss.includes('100dvh'), '03-grid.css 必须使用现代 100dvh 视口单位');
  assert.ok(!/\b100vw\b/.test(gridCss), '03-grid.css 严禁使用 100vw 以防横向滚动条');
  assert.ok(gridCss.includes('12 * 46px'), '03-grid.css 必须包含每行 >=46px 确定高度底线');

  // Guard against [popover] base-class `display:` overriding UA `[popover]:not(:popover-open) { display: none }`
  const compCss = fs.readFileSync(path.join(WORKSHOP_DIR, 'css/04-components.css'), 'utf8');
  assert.doesNotMatch(compCss.replace(/\/\*[\s\S]*?\*\//g, ''), /!important/i, '04-components.css 严禁残留任何 !important 声明');
  for (const [fname, cssText] of [['03-grid.css', gridCss], ['04-components.css', compCss]]) {
    const noComments = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
    const popoverBaseBlocks = noComments.matchAll(/\.(?:popover-panel|site-dock-popover|grid-position-popover|radio-vol-popover|global-toast)\s*\{([^}]*)\}/g);
    for (const m of popoverBaseBlocks) {
      assert.doesNotMatch(
        m[1],
        /\bdisplay\s*:/i,
        `${fname} 中关闭态 Popover 基础规则严禁声明 display:（会覆盖 UA [popover]:not(:popover-open) { display: none } 导致隐形遮挡拦截点击）`,
      );
    }
  }

  for (const skinCssName of ['midautumn-skin.css', 'christmas-skin.css']) {
    const skinCss = fs.readFileSync(path.join(WORKSHOP_DIR, 'css', skinCssName), 'utf8');
    const skinCssNoComments = skinCss.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(skinCssNoComments.includes('@layer skin'), `${skinCssName} 必须全部包裹在 @layer skin 中`);
    assert.doesNotMatch(skinCssNoComments, /!important/i, `${skinCssName} 严禁残留任何 !important 声明`);
  }
});

// ============================================================================
// 6. Security (XSS / 0 eval), IME Guards, Solar Term Accuracy, Pinyin & 18 Wallpapers
// ============================================================================
test('6. 安全 XSS 边界、IME 守卫、2026 芒种定气、零依赖拼音首字母与 18 张绿图清单校验', () => {
  // sanitizeHttpUrl strict http/https allowlist
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeHttpUrl('  JaVaScRiPt:void(0)  '), '');
  assert.equal(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(sanitizeHttpUrl('vbscript:msgbox(1)'), '');
  assert.equal(sanitizeHttpUrl('file:///etc/passwd'), '');
  assert.equal(sanitizeHttpUrl('blob:https://viridis.love/123'), '');
  assert.equal(sanitizeHttpUrl('https://viridis.love/?q=test'), 'https://viridis.love/?q=test');
  assert.equal(sanitizeHttpUrl('http://example.com/a'), 'http://example.com/a');
  assert.equal(sanitizeHttpUrl('bilibili.com'), 'https://bilibili.com/');

  assert.equal(sanitizeColor('#8a9a4e'), '#8a9a4e');
  assert.equal(sanitizeColor('url(javascript:alert(1))', '#8a9a4e'), '#8a9a4e');

  // Calculator safe recursive-descent parser (0 eval)
  assert.equal(evaluateExpression('0.1 + 0.2'), 0.3);
  assert.equal(evaluateExpression('(2 + 3) * 4 - 5 / 2'), 17.5);
  assert.equal(evaluateExpression('1 / 0'), null);
  assert.equal(evaluateExpression('process.exit(1)'), null);
  assert.equal(evaluateExpression('alert(1)'), null);

  // Static audit: 0 eval / new Function & IME guard across all ESM modules
  const dialogUtilsSrc = fs.readFileSync(path.join(WORKSHOP_DIR, 'js/core/dialog-utils.js'), 'utf8');
  assert.ok(
    dialogUtilsSrc.includes('isComposing') && dialogUtilsSrc.includes('229'),
    'dialog-utils.js isImeComposing 必须同时检测 isComposing 与 keyCode === 229',
  );

  const esmFiles = listFilesRecursive(path.join(WORKSHOP_DIR, 'js'), '.js').filter(
    (p) => !p.includes(`${path.sep}vendor${path.sep}`) && !p.endsWith('data.js') && !p.endsWith('midautumn-skin.js'),
  );
  for (const file of esmFiles) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /\beval\s*\(/, `${path.relative(WORKSHOP_DIR, file)} 严禁使用 eval()`);
    assert.doesNotMatch(src, /\bnew\s+Function\s*\(/, `${path.relative(WORKSHOP_DIR, file)} 严禁使用 new Function()`);
    if (/\.key\s*===\s*['"]Enter['"]/.test(src)) {
      assert.ok(
        src.includes('isImeComposing') || (src.includes('isComposing') && src.includes('229')),
        `${path.relative(WORKSHOP_DIR, file)} 监听 Enter 必须前置 IME 组合态守卫`,
      );
    }
  }

  // 2026 Mangzhong accurate solar term verification (2026-06-05, NOT June 6!)
  assert.equal(getShanghaiDateKey(new Date('2026-06-05T12:00:00+08:00')), '2026-06-05');
  assert.equal(getSolarTermForDate(new Date('2026-06-05T12:00:00+08:00')), '芒种', '2026 年芒种必须精准判定为 6 月 5 日');
  assert.notEqual(getSolarTermForDate(new Date('2026-06-06T12:00:00+08:00')), '芒种', '2026-06-06 不得误判为芒种');

  // Zero-dependency Intl.Collator pinyin initials
  assert.equal(getPinyinInitials('世末歌者'), 'smgz');
  assert.equal(getPinyinInitials('寄明月'), 'jmy');

  // Offline CN city dictionary coverage
  assert.ok(BUILTIN_CN_CITIES.length >= 60, `内置国内离线城市字典应 >= 60 城，实际 ${BUILTIN_CN_CITIES.length}`);

  // 3 locked official wallpapers + explicit 18-wallpaper gallery manifest on disk
  assert.equal(OFFICIAL_WALLPAPERS.length, 3);
  for (const wp of OFFICIAL_WALLPAPERS) {
    const full = path.join(WORKSHOP_DIR, wp.file);
    assert.ok(fs.existsSync(full), `官方壁纸缺失: ${wp.file}`);
  }
  assert.equal(ALL_ART_WALLPAPERS.length, 18, '艺术画框显式清单必须包含全部 18 张官方绿图');
  assert.ok(ALL_ART_WALLPAPERS.some((w) => w.file.endsWith('wallpaper-17.png')), '必须显式包含 wallpaper-17.png');
  const wp15 = ALL_ART_WALLPAPERS.find((w) => w.file.endsWith('wallpaper-15.jpg'));
  assert.ok(wp15 && wp15.width > wp15.height, 'wallpaper-15.jpg 必须标记为横屏画幅');
  for (const art of ALL_ART_WALLPAPERS) {
    const full = path.join(WORKSHOP_DIR, art.file);
    assert.ok(fs.existsSync(full), `艺术画框壁纸文件缺失: ${art.file}`);
  }

  // 2 new 16:9 scenic conservatory wallpapers + 7 custom UI WebP assets + specimen URL guards
  assert.ok(Array.isArray(SCENIC_WALLPAPERS) && SCENIC_WALLPAPERS.length >= 2, '应包含 2 张 16:9 花房场景壁纸');
  for (const wp of SCENIC_WALLPAPERS) {
    const full = path.join(WORKSHOP_DIR, wp.file);
    assert.ok(fs.existsSync(full), `花房场景壁纸文件缺失: ${wp.file}`);
  }
  const requiredUiAssets = [
    'assets/ui/weather-clear-day.webp',
    'assets/ui/weather-clear-night.webp',
    'assets/ui/weather-cloudy.webp',
    'assets/ui/weather-rain.webp',
    'assets/ui/weather-snow.webp',
    'assets/ui/weather-fog.webp',
    'assets/ui/vinyl-cover-default.webp',
  ];
  for (const rel of requiredUiAssets) {
    assert.ok(fs.existsSync(path.join(WORKSHOP_DIR, rel)), `定制 UI 资产缺失: ${rel}`);
  }
  assert.equal(sanitizeHdslbUrl('https://i0.hdslb.com/bfs/new_dyn/abc.jpg'), 'https://i0.hdslb.com/bfs/new_dyn/abc.jpg');
  assert.equal(sanitizeHdslbUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeHdslbUrl('https://evil.example/a.jpg'), '');
  assert.equal(sanitizeBilibiliPostUrl('https://t.bilibili.com/123456'), 'https://t.bilibili.com/123456');
  assert.equal(sanitizeBilibiliPostUrl('https://evil.example/123'), '');
});

// ============================================================================
// 7. Targeted Swarm Regressions (Bookmarks Folders, Weather Night+Rain & Pinyin,
//    Feed dc:date, Calculator Implicit Multiply, Leap-Day Countdown, Dual-Canvas Lighting)
// ============================================================================
test('7. 核心回归校验：书签文件夹拍平、天气拼音与夜雨薄纱、dc:date、隐式乘法、闰日倒数与双画布光影', () => {
  // 7.1 flattenBookmarks supports canonical `item.items` AND legacy `item.children`
  const flattened = flattenBookmarks([
    { id: 'b1', type: 'link', title: '歌单站', url: 'https://viridis.love/' },
    {
      id: 'f1',
      type: 'folder',
      title: '常用工具',
      items: [
        { id: 'b2', type: 'link', title: 'GitHub', url: 'https://github.com/' },
      ],
    },
    {
      id: 'f2',
      type: 'folder',
      title: '旧版目录',
      children: [
        { id: 'b3', type: 'link', title: 'Bilibili', url: 'https://www.bilibili.com/' },
      ],
    },
  ]);
  assert.equal(flattened.length, 3, 'flattenBookmarks 必须同时展开 canonical item.items 与兼容 item.children');
  assert.deepEqual(
    flattened.map((x) => [x.title, x.folder]),
    [
      ['歌单站', ''],
      ['GitHub', '常用工具'],
      ['Bilibili', '旧版目录'],
    ],
  );

  // 7.2 Weather pinyin alias search (`c.aliases`) + Night+Rain independent `.lighting-weather-veil`
  const bjHits = matchBuiltinCities('beijing');
  assert.ok(bjHits.some((c) => c.name === '北京'), '天气城市搜索必须命中拼音别名 beijing -> 北京');
  const shHits = matchBuiltinCities('shanghai');
  assert.ok(shHits.some((c) => c.name === '上海'), '天气城市搜索必须命中拼音别名 shanghai -> 上海');

  const lightingCss = fs.readFileSync(path.join(WORKSHOP_DIR, 'css/02-lighting.css'), 'utf8');
  assert.ok(
    lightingCss.includes('.lighting-weather-veil'),
    '02-lighting.css 必须通过独立 .lighting-weather-veil 叠加气象薄纱而不覆盖四时段天光',
  );
  assert.match(
    lightingCss,
    /html\[data-time="night"\]\[data-weather="rain"\][\s\S]*?\.lighting-weather-veil\s*\{/,
    '02-lighting.css 必须保留 night+rain 专属深靛蓝夜雨薄纱规则',
  );

  // 7.3 Feed Reader `dc:date` parsing (zero erroneous `dc\\:date` escape)
  const feedSrc = fs.readFileSync(path.join(WORKSHOP_DIR, 'js/widgets/feed-reader.js'), 'utf8');
  assert.ok(!feedSrc.includes("dc\\\\:date"), 'feed-reader.js 严禁使用错误的 getElementsByTagName(\'dc\\\\:date\')');
  assert.ok(feedSrc.includes("getElementsByTagName('dc:date')"), 'feed-reader.js 必须使用 getElementsByTagName(\'dc:date\')');

  const prevDOMParser = globalThis.DOMParser;
  try {
    globalThis.DOMParser = class StubDOMParser {
      parseFromString() {
        const makeEl = (text) => ({ textContent: text, getAttribute: () => '' });
        const item = {
          getElementsByTagName(tag) {
            if (tag === 'title') return [makeEl('DC Date Entry')];
            if (tag === 'link') return [makeEl('https://example.com/dc-post')];
            if (tag === 'dc:date') return [makeEl('2026-12-25T08:00:00Z')];
            return [];
          },
          getElementsByTagNameNS() {
            return [];
          },
        };
        return {
          querySelector(sel) {
            if (sel === 'parsererror') return null;
            if (sel === 'channel > title') return makeEl('DC Feed');
            return null;
          },
          getElementsByTagName(tag) {
            return tag === 'item' ? [item] : [];
          },
        };
      }
    };
    const parsedFeed = parseFeedDocument('<rss><channel><item/></channel></rss>', 'https://example.com/rss.xml');
    assert.equal(parsedFeed.items.length, 1);
    assert.equal(parsedFeed.items[0].title, 'DC Date Entry');
    assert.equal(parsedFeed.items[0].dateMs, Date.parse('2026-12-25T08:00:00Z'), 'parseFeedDocument 必须正确解析 <dc:date>');
  } finally {
    globalThis.DOMParser = prevDOMParser;
  }

  // 7.4 Calculator implicit multiplication & floating-point precision (zero eval)
  assert.equal(evaluateExpression('5(2+3)'), 25, '计算器必须支持 5(2+3) 隐式乘法');
  assert.equal(evaluateExpression('(2)(3)'), 6, '计算器必须支持 (2)(3) 隐式乘法');
  assert.equal(evaluateExpression('(2+3)4'), 20, '计算器必须支持 (2+3)4 隐式乘法');
  assert.equal(evaluateExpression('2(3+4)(5)'), 70, '计算器必须支持连续括号隐式乘法');
  assert.equal(evaluateExpression('0.1 + 0.2'), 0.3, '计算器必须保持 0.1 + 0.2 === 0.3');
  assert.equal(evaluateExpression('alert(1)'), null, '计算器必须拦截非法标识符');

  // 7.5 Countdown leap-day `02-29` annual rollover without corrupting stored MM-DD
  assert.equal(resolveNextOccurrence('02-29', true, '2026-01-01').dateKey, '2026-02-28', '非闰年 02-29 应平滑钳位至 02-28');
  assert.equal(resolveNextOccurrence('02-29', true, '2028-01-01').dateKey, '2028-02-29', '闰年 2028 必须恢复精准 02-29');

  // 7.6 Quick Translate calls window.open() synchronously BEFORE async clipboard write
  const qtSrc = fs.readFileSync(path.join(WORKSHOP_DIR, 'js/widgets/quick-translate.js'), 'utf8');
  const launchFn = qtSrc.slice(qtSrc.indexOf('function launchProvider('), qtSrc.indexOf('for (const provider of PROVIDERS)'));
  assert.ok(!/async\s+function\s+launchProvider/.test(qtSrc), 'launchProvider 必须同步执行避免丢失用户激活手势');
  const openPos = launchFn.indexOf('window.open(');
  const clipPos = launchFn.indexOf('clipboard');
  assert.ok(openPos > 0 && (clipPos < 0 || openPos < clipPos), 'quick-translate.js 必须在剪贴板写入之前同步调用 window.open()');

  // 7.7 Dual-canvas Workshop LightingEngine: ambient (#lightingCanvas) + FX (#lightingFxCanvas) + single-canvas fallback + _pointerFlushHook
  const makeMockCtx = () => ({
    clearRectCount: 0,
    drawImageCount: 0,
    strokeCount: 0,
    arcCount: 0,
    globalAlpha: 1,
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    setTransform() {},
    clearRect() { this.clearRectCount += 1; },
    drawImage() { this.drawImageCount += 1; },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    arc() { this.arcCount += 1; },
    stroke() { this.strokeCount += 1; },
    save() {},
    restore() {},
    translate() {},
    rotate() {},
  });
  const makeMockCanvas = (ctx) => ({
    width: 0,
    height: 0,
    hidden: false,
    style: {},
    getContext() { return ctx; },
  });

  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  try {
    const rootDataset = {};
    const rootClasses = new Set();
    globalThis.document = {
      hidden: false,
      visibilityState: 'visible',
      documentElement: {
        dataset: rootDataset,
        classList: {
          contains: (c) => rootClasses.has(c),
          toggle: (c, v) => (v ? rootClasses.add(c) : rootClasses.delete(c)),
          add: (c) => rootClasses.add(c),
          remove: (c) => rootClasses.delete(c),
        },
        style: { setProperty() {}, removeProperty() {}, colorScheme: 'light' },
        setAttribute() {},
        removeAttribute() {},
        getAttribute() { return null; },
        addEventListener() {},
        removeEventListener() {},
      },
      getElementById() { return null; },
      querySelector() { return null; },
      addEventListener() {},
      removeEventListener() {},
    };
    const scheduledRafs = [];
    globalThis.requestAnimationFrame = (cb) => {
      scheduledRafs.push(cb);
      return scheduledRafs.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    globalThis.window = {
      innerWidth: 1440,
      innerHeight: 900,
      devicePixelRatio: 1,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
    };

    // Dual-canvas path: rain ambient strokes (<= 3 batched calls) go to bgCtx, click ripple goes to fxCtx, pointerFlushHook runs once per tick
    let eng = null;
    let soloEng = null;
    try {
      const bgCtx = makeMockCtx();
      const fxCtx = makeMockCtx();
      const bgCanvas = makeMockCanvas(bgCtx);
      const fxCanvas = makeMockCanvas(fxCtx);
      eng = new LightingEngine();
      eng.init({ canvasEl: bgCanvas, fxCanvasEl: fxCanvas, force: true });
      let pointerFlushes = 0;
      eng.setPointerFlushHook(() => { pointerFlushes += 1; });
      eng._particleMode = 'rain';
      eng._particles = [
        { kind: 'raindrop', layer: 0, x: 100, y: 100, vx: -40, vy: 520, windVx: 0, len: 18, splashY: 9999 },
        { kind: 'raindrop', layer: 1, x: 200, y: 200, vx: -50, vy: 620, windVx: 0, len: 22, splashY: 9999 },
        { kind: 'raindrop', layer: 2, x: 300, y: 300, vx: -60, vy: 720, windVx: 0, len: 26, splashY: 9999 },
        { kind: 'raindrop', layer: 2, x: 350, y: 310, vx: -60, vy: 720, windVx: 0, len: 26, splashY: 9999 },
      ];
      eng._clickRipples = [{
        x: 500, y: 400, age: 0, life: 0.43, bloomLife: 0.26, innerDelay: 0.065,
        bloomAlpha: 0.35, outerAlpha: 0.35, innerAlpha: 0.25,
        haloRgb: '255, 255, 255', coreRgb: '255, 255, 255',
      }];
      eng._lastTs = 1000;
      eng._tick(1016);

      assert.equal(pointerFlushes, 1, 'LightingEngine._tick 必须同帧调用一次 _pointerFlushHook 维持单 RAF');
      assert.equal(bgCtx.strokeCount, 3, '4 滴跨 3 深度层的雨丝必须在背景画布合批为 3 次 stroke()');
      assert.ok(fxCtx.arcCount > 0 && fxCtx.strokeCount > 0, '点击涟漪交互 FX 必须渲染至前景 #lightingFxCanvas');
      assert.equal(bgCtx.arcCount, 0, '双画布模式下前景点击涟漪不得绘制到背景 #lightingCanvas');

      // Automatic single-canvas fallback when _fxCanvasEl is absent
      const soloCtx = makeMockCtx();
      const soloCanvas = makeMockCanvas(soloCtx);
      soloEng = new LightingEngine();
      soloEng.init({ canvasEl: soloCanvas, force: true });
      soloEng._particleMode = 'none';
      soloEng._particles = [];
      soloEng._clickRipples = [{
        x: 420, y: 320, age: 0, life: 0.43, bloomLife: 0.26, innerDelay: 0.065,
        bloomAlpha: 0.35, outerAlpha: 0.35, innerAlpha: 0.25,
        haloRgb: '255, 255, 255', coreRgb: '255, 255, 255',
      }];
      soloEng._lastTs = 2000;
      soloEng._tick(2016);
      assert.ok(soloCtx.arcCount > 0 && soloCtx.strokeCount > 0, '缺少 #lightingFxCanvas 时必须自动回退单画布渲染交互 FX');
    } finally {
      eng?.destroy();
      soloEng?.destroy();
    }
  } finally {
    globalThis.window = prevWin;
    globalThis.document = prevDoc;
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCaf;
  }

  // 7.8 Workshop Script 4B cross-page lighting pre-hydration (`xsl_lighting_pref_v2`)
  const head = WORKSHOP_HTML.slice(0, WORKSHOP_HTML.indexOf('</head>'));
  const inlineScripts = [...head.matchAll(/<script(?![^>]*\b(?:src|type)=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
  const attrs = new Map();
  const classSet = new Set();
  const styleProps = new Map();
  const bootSandbox = {
    localStorage: {
      getItem(k) {
        if (k === 'xsl_lighting_pref_v2') return JSON.stringify({ mode: 'manual', time: 'sunset', motion: 'static' });
        return null;
      },
    },
    location: { search: '' },
    URLSearchParams,
    window: { innerWidth: 1440, matchMedia: () => ({ matches: false }) },
    document: {
      documentElement: {
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) || null; },
        removeAttribute(k) { attrs.delete(k); },
        classList: { add: (c) => classSet.add(c) },
        style: { setProperty: (k, v) => styleProps.set(k, v) },
      },
      querySelector() { return { content: '' }; },
      createElement() { return { setAttribute() {} }; },
      head: { appendChild() {} },
    },
    Date,
    JSON,
    Boolean,
    String,
    Array,
    Math,
  };
  vm.runInNewContext(inlineScripts[1], bootSandbox);
  assert.equal(attrs.get('data-time'), 'sunset', 'Script 4B 应优先预水合跨页手动时段 sunset');
  assert.equal(attrs.get('data-motion-paused'), 'true', 'Script 4B 应优先预水合跨页 static 静默态');
});
