/**
 * workshop/js/core/store.js
 * Local-First state engine with:
 *  - Layout / UserData decoupling (switching presets or deleting widgets NEVER loses user data)
 *  - Monotonic `rev` Read-Modify-Merge dirty-slice persistence (multi-tab Ctrl+T safe)
 *  - `storage` + `BroadcastChannel('xsl_home_bus_v2')` real-time sync (remote edits never touch local Undo stack)
 *  - 30-step local Undo/Redo stack
 *  - `safeSetStorage()` QuotaExceededError auto-eviction of temporary caches + in-memory Map fallback
 *  - `xsl_home_boot_v2` (<2.5KB) zero-FOUC snapshot writer
 */

import {
  DEFAULT_LAYOUT_ID,
  DEFAULT_LAYOUT_VERSION,
  PRESETS,
  DEFAULT_APPEARANCE,
  OFFICIAL_WALLPAPERS,
  findPresetWallpaperById,
  createDefaultState,
} from '#core/presets';
import {
  LEGACY_PRESET_IDS,
  hasV1Data,
  migrateV1ToV2,
  sanitizeStateV2,
  parseAndValidateBackup,
  buildBackupPayload,
} from '#core/migration';
import { showToast } from '#core/dialog-utils';

export const STORAGE_KEYS = Object.freeze({
  STATE: 'xsl_home_state_v2',
  BOOT: 'xsl_home_boot_v2',
  AUDIO_CLAIM: 'xsl_audio_claim_v2',
});

export const EVICTABLE_CACHE_KEYS = Object.freeze([
  'xsl_ip_geo_cache_v2',
  'xsl_weather_cache_v2',
  'xsl_live_cache_v2',
  'xsl_feeds_cache_v2',
  'xsl_favicon_fail_v2',
  'start_custom_wp_data',
]);

const BUS_CHANNEL_NAME = 'xsl_home_bus_v2';
const MAX_UNDO_STEPS = 30;
const VALID_BOOT_TIME_MODES = new Set(['auto', 'dawn', 'noon', 'sunset', 'night']);

function generateTabId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `t-${crypto.randomUUID().slice(0, 8)}`;
    }
  } catch (_) {}
  return `t-${Math.random().toString(36).slice(2, 10)}`;
}

export const TAB_ID = generateTabId();

// ===== Storage Resilience (QuotaExceededError eviction + In-Memory Fallback) =====
const memoryStorage = new Map();
let storageRestricted = false;
let restrictedNotified = false;
let customStorageBackend = null;

function getStorageBackend() {
  if (customStorageBackend) return customStorageBackend;
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch (_) {
    storageRestricted = true;
  }
  return null;
}

function isQuotaError(err) {
  if (!err) return false;
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014
  );
}

function markStorageRestricted() {
  storageRestricted = true;
  if (!restrictedNotified && typeof document !== 'undefined' && document.body) {
    restrictedNotified = true;
    showToast('当前处于隐私存储受限环境，修改仅本次会话有效，可随时导出 JSON 备份', { duration: 4800 });
  }
}

export function safeGetStorage(key) {
  const backend = getStorageBackend();
  if (backend && !storageRestricted) {
    try {
      const val = backend.getItem(key);
      if (val !== null && val !== undefined) return val;
    } catch (_) {
      markStorageRestricted();
    }
  }
  return memoryStorage.has(key) ? memoryStorage.get(key) : null;
}

export function safeRemoveStorage(key) {
  memoryStorage.delete(key);
  const backend = getStorageBackend();
  if (backend && !storageRestricted) {
    try {
      backend.removeItem(key);
    } catch (_) {}
  }
}

export function safeSetStorage(key, val) {
  const strVal = String(val);
  memoryStorage.set(key, strVal);

  const backend = getStorageBackend();
  if (!backend) {
    markStorageRestricted();
    return false;
  }

  try {
    backend.setItem(key, strVal);
    return true;
  } catch (err) {
    if (isQuotaError(err)) {
      // Auto-evict temporary caches & huge legacy base64 wallpaper key, then retry once
      for (const cacheKey of EVICTABLE_CACHE_KEYS) {
        if (cacheKey === key) continue;
        try {
          backend.removeItem(cacheKey);
        } catch (_) {}
        memoryStorage.delete(cacheKey);
      }
      try {
        backend.setItem(key, strVal);
        return true;
      } catch (_) {
        markStorageRestricted();
        return false;
      }
    }
    markStorageRestricted();
    return false;
  }
}

// ===== Dot-path helpers & Read-Modify-Merge =====
function clone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

function getAtPath(obj, path) {
  if (!path) return obj;
  const parts = path.split('.');
  let cur = obj;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

function setAtPathImmutable(obj, path, value) {
  if (!path) return value;
  const parts = path.split('.');
  const root = Array.isArray(obj) ? [...obj] : { ...obj };
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    const next = cur[key];
    cur[key] = next && typeof next === 'object'
      ? (Array.isArray(next) ? [...next] : { ...next })
      : {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
  return root;
}

/**
 * Pure Read-Modify-Merge helper: merges ONLY `dirtyPaths` from `localState` onto `diskState`,
 * returning a merged state with monotonic `rev = Math.max(localRev, diskRev) + 1`.
 */
export function mergeDirtySlices(diskState, localState, dirtyPaths, writerTabId = TAB_ID) {
  const diskRev = Number.isInteger(diskState?.rev) ? diskState.rev : 0;
  const localRev = Number.isInteger(localState?.rev) ? localState.rev : 0;

  let merged;
  if (diskState && diskRev > localRev) {
    merged = clone(diskState);
    for (const path of dirtyPaths) {
      const localVal = getAtPath(localState, path);
      if (localVal !== undefined) {
        merged = setAtPathImmutable(merged, path, clone(localVal));
      }
    }
  } else {
    merged = clone(localState);
  }

  merged.schemaVersion = 2;
  merged.rev = Math.max(diskRev, localRev) + 1;
  merged.updatedAt = Date.now();
  merged.writerTabId = writerTabId;
  return merged;
}

// ===== Store Singleton =====
let state = null;
let initialized = false;
const subscribers = new Set();
const busListeners = new Set();
const dirtyPaths = new Set();
let flushTimer = null;
let undoStack = [];
let redoStack = [];
let channel = null;

function notifySubscribers(meta = { source: 'local', changedPaths: [] }) {
  for (const fn of subscribers) {
    try {
      fn(state, meta);
    } catch (err) {
      console.warn('[Store] subscriber error:', err);
    }
  }
}

function readDiskState() {
  const raw = safeGetStorage(STORAGE_KEYS.STATE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && parsed.schemaVersion === 2) return parsed;
  } catch (_) {}
  return null;
}

function buildBootSnapshot(currentState, extra = {}) {
  let prevBoot = {};
  try {
    const raw = safeGetStorage(STORAGE_KEYS.BOOT);
    if (raw) prevBoot = JSON.parse(raw) || {};
  } catch (_) {}

  const wp = currentState.wallpaper || {};
  const official = findPresetWallpaperById(wp.id) || OFFICIAL_WALLPAPERS[1];
  const sameWp = prevBoot.wallpaper && prevBoot.wallpaper.source === wp.source && prevBoot.wallpaper.id === wp.id;

  const bleedLqip = typeof extra.bleedLqip === 'string'
    ? (extra.bleedLqip.length <= 2400 ? extra.bleedLqip : '')
    : (sameWp && typeof prevBoot.bleedLqip === 'string' ? prevBoot.bleedLqip : '');

  const zones = Array.isArray(extra.zones) && extra.zones.length === 6
    ? extra.zones.map((z) => ({
        y: Number(Number(z.y || 0).toFixed(2)),
        std: Number(Number(z.std || 0).toFixed(2)),
      }))
    : (sameWp && Array.isArray(prevBoot.zones) && prevBoot.zones.length === 6 ? prevBoot.zones : null);

  const seedHue = Number.isFinite(Number(extra.seedHue))
    ? Math.round(Number(extra.seedHue))
    : (sameWp && Number.isFinite(Number(prevBoot.seedHue)) ? Math.round(Number(prevBoot.seedHue)) : 108);

  return {
    v: 2,
    appearance: {
      glassBlur: currentState.appearance.glassBlur,
      cardOpacity: currentState.appearance.cardOpacity,
      cardRadius: currentState.appearance.cardRadius,
      gridGap: currentState.appearance.gridGap,
      lightIntensity: currentState.appearance.lightIntensity,
      wallpaperDim: currentState.appearance.wallpaperDim,
      adaptiveSeedFromWallpaper: currentState.appearance.adaptiveSeedFromWallpaper,
      dockPosition: currentState.appearance.dockPosition,
      dockAutoHide: currentState.appearance.dockAutoHide,
    },
    wallpaper: {
      source: wp.source,
      id: wp.id,
      file: wp.source === 'custom' ? '' : official.file,
      width: wp.source === 'custom' ? (extra.width || prevBoot.wallpaper?.width || 0) : official.width,
      height: wp.source === 'custom' ? (extra.height || prevBoot.wallpaper?.height || 0) : official.height,
      fitMode: wp.fitMode,
      focalAlign: wp.focalAlign,
      coverPos: wp.coverPos,
    },
    lighting: {
      timeMode: VALID_BOOT_TIME_MODES.has(currentState.lighting?.timeMode) ? currentState.lighting.timeMode : 'auto',
      motionPaused: Boolean(currentState.lighting?.motionPaused),
    },
    seedHue,
    bleedLqip,
    zones,
  };
}

function postBusMessage(payload) {
  if (channel) {
    try {
      channel.postMessage(payload);
    } catch (_) {}
  }
}

function handleIncomingBusMessage(msg) {
  if (!msg || typeof msg !== 'object' || msg.tabId === TAB_ID) return;

  if (msg.type === 'STATE_SYNC') {
    applyRemoteDiskSync(Array.isArray(msg.changedPaths) ? msg.changedPaths : []);
  }

  for (const fn of busListeners) {
    try {
      fn(msg);
    } catch (err) {
      console.warn('[Store] bus listener error:', err);
    }
  }
}

function applyRemoteDiskSync(hintPaths = []) {
  const disk = readDiskState();
  if (!disk || !state) return;
  if (disk.writerTabId === TAB_ID) return;
  if ((disk.rev || 0) <= (state.rev || 0)) return;

  const prevMemo = state.userData?.memo?.content || '';
  const diskMemo = disk.userData?.memo?.content || '';
  const remoteMemoChanged = prevMemo !== diskMemo;

  // Preserve any currently unflushed local dirty slices (e.g. memo typing in progress)
  let nextState = sanitizeStateV2(disk);
  if (dirtyPaths.size > 0) {
    for (const path of dirtyPaths) {
      const localVal = getAtPath(state, path);
      if (localVal !== undefined) {
        nextState = setAtPathImmutable(nextState, path, clone(localVal));
      }
    }
  }
  nextState.rev = disk.rev;
  state = nextState;

  // CRITICAL: Remote updates NEVER enter local undoStack/redoStack!
  notifySubscribers({
    source: 'remote',
    changedPaths: hintPaths,
    remoteMemoChanged,
    remoteMemoContent: diskMemo,
  });
}

function flushPending() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!state || dirtyPaths.size === 0) return;

  const pathsSnapshot = Array.from(dirtyPaths);
  const disk = readDiskState();
  const merged = mergeDirtySlices(disk, state, dirtyPaths, TAB_ID);
  state = sanitizeStateV2(merged);
  dirtyPaths.clear();

  safeSetStorage(STORAGE_KEYS.STATE, JSON.stringify(state));

  if (pathsSnapshot.some((p) => p.startsWith('appearance') || p.startsWith('wallpaper') || p.startsWith('lighting'))) {
    store.syncBootSnapshot();
  }

  postBusMessage({
    type: 'STATE_SYNC',
    rev: state.rev,
    tabId: TAB_ID,
    changedPaths: pathsSnapshot,
    ts: Date.now(),
  });
}

function scheduleFlush(debounceMs = 0) {
  if (debounceMs <= 0) {
    flushPending();
    return;
  }
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(flushPending, debounceMs);
}

function setupMultiTabSync() {
  if (typeof window === 'undefined') return;

  if (typeof BroadcastChannel === 'function' && !channel) {
    try {
      channel = new BroadcastChannel(BUS_CHANNEL_NAME);
      channel.onmessage = (event) => handleIncomingBusMessage(event.data);
    } catch (_) {
      channel = null;
    }
  }

  window.addEventListener('storage', (event) => {
    if (!event || !event.key) return;
    if (event.key === STORAGE_KEYS.STATE && event.newValue) {
      applyRemoteDiskSync([]);
    } else if (event.key === STORAGE_KEYS.AUDIO_CLAIM && event.newValue) {
      try {
        const msg = JSON.parse(event.newValue);
        handleIncomingBusMessage(msg);
      } catch (_) {}
    }
  });

  window.addEventListener('pagehide', () => flushPending());
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushPending();
    });
  }
}

export const store = {
  /**
   * Initialize state from `xsl_home_state_v2`, or auto-migrate from v1 keys, or seed Day-1 defaults.
   * Accepts optional `{ storage, reset }` for isolated unit tests.
   */
  init(opts = {}) {
    if (opts && opts.storage) {
      customStorageBackend = opts.storage;
      storageRestricted = false;
      restrictedNotified = false;
      memoryStorage.clear();
    }
    if (opts && opts.reset) {
      initialized = false;
      undoStack = [];
      redoStack = [];
      dirtyPaths.clear();
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    }
    if (initialized && state) return state;

    const existing = readDiskState();
    if (existing) {
      const prevVersion = Number.isInteger(existing.layout?.layoutVersion) ? existing.layout.layoutVersion : 0;
      const needsLayoutUpgrade =
        prevVersion < DEFAULT_LAYOUT_VERSION || LEGACY_PRESET_IDS.has(existing.layout?.activePreset);
      state = sanitizeStateV2(existing);
      if (needsLayoutUpgrade) {
        state.rev = (Number.isInteger(state.rev) ? state.rev : 1) + 1;
        state.updatedAt = Date.now();
        state.writerTabId = TAB_ID;
        safeSetStorage(STORAGE_KEYS.STATE, JSON.stringify(state));
      }
    } else {
      const backend = getStorageBackend();
      if (backend && hasV1Data(backend)) {
        state = migrateV1ToV2(backend);
        state.writerTabId = TAB_ID;
        safeSetStorage(STORAGE_KEYS.STATE, JSON.stringify(state));
      } else {
        state = createDefaultState(DEFAULT_LAYOUT_ID, TAB_ID);
        safeSetStorage(STORAGE_KEYS.STATE, JSON.stringify(state));
      }
    }

    // Write initial boot snapshot so subsequent opens get 0-FOUC
    store.syncBootSnapshot();

    if (!opts || !opts.noListeners) {
      setupMultiTabSync();
    }
    initialized = true;
    return state;
  },

  getState() {
    if (!state) this.init();
    return state;
  },

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  },

  /**
   * Update a specific slice path (e.g. `'appearance'`, `'userData.todos'`, `'userData.memo'`, `'wallpaper'`)
   * with Read-Modify-Merge dirty tracking.
   */
  updateSlice(path, updater, opts = {}) {
    if (!state) this.init();
    const { debounceMs = 0, silent = false } = opts || {};

    const currentSlice = getAtPath(state, path);
    const nextSlice = typeof updater === 'function' ? updater(clone(currentSlice), state) : updater;
    if (nextSlice === undefined) return state;

    const candidate = setAtPathImmutable(state, path, nextSlice);
    state = sanitizeStateV2(candidate);
    dirtyPaths.add(path);

    scheduleFlush(debounceMs);
    if (!silent) {
      notifySubscribers({ source: 'local', changedPaths: [path] });
    }
    return state;
  },

  /**
   * Commit a new 24x12 widget layout array. Decoupled from `userData` (0 data loss).
   */
  commitLayout(widgets, { recordUndo = true, presetName } = {}) {
    if (!state) this.init();
    if (recordUndo) {
      undoStack.push(clone(state.layout));
      if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
      redoStack = [];
    }

    const nextLayout = {
      activePreset: presetName || 'custom',
      layoutVersion: DEFAULT_LAYOUT_VERSION,
      widgets: clone(widgets),
    };
    state = sanitizeStateV2(setAtPathImmutable(state, 'layout', nextLayout));
    dirtyPaths.add('layout');
    flushPending();

    notifySubscribers({ source: 'local', changedPaths: ['layout'] });
    return state.layout;
  },

  undo() {
    if (!state || undoStack.length === 0) return false;
    redoStack.push(clone(state.layout));
    const prevLayout = undoStack.pop();
    if (prevLayout && typeof prevLayout === 'object') {
      prevLayout.layoutVersion = Math.max(Number(prevLayout.layoutVersion) || 0, DEFAULT_LAYOUT_VERSION);
    }
    state = sanitizeStateV2(setAtPathImmutable(state, 'layout', prevLayout));
    dirtyPaths.add('layout');
    flushPending();
    notifySubscribers({ source: 'undo', changedPaths: ['layout'] });
    return true;
  },

  redo() {
    if (!state || redoStack.length === 0) return false;
    undoStack.push(clone(state.layout));
    const nextLayout = redoStack.pop();
    if (nextLayout && typeof nextLayout === 'object') {
      nextLayout.layoutVersion = Math.max(Number(nextLayout.layoutVersion) || 0, DEFAULT_LAYOUT_VERSION);
    }
    state = sanitizeStateV2(setAtPathImmutable(state, 'layout', nextLayout));
    dirtyPaths.add('layout');
    flushPending();
    notifySubscribers({ source: 'redo', changedPaths: ['layout'] });
    return true;
  },

  canUndo() {
    return undoStack.length > 0;
  },

  canRedo() {
    return redoStack.length > 0;
  },

  resetAppearance() {
    return this.updateSlice('appearance', { ...DEFAULT_APPEARANCE });
  },

  /**
   * Reset desktop grid layout to the canonical single default layout ('clear-sky')
   * without ever touching `userData` (bookmarks/todos/memo/city/radio/feeds).
   */
  resetToDefaultLayout({ recordUndo = true } = {}) {
    const preset = PRESETS[DEFAULT_LAYOUT_ID];
    if (!preset) return false;
    this.commitLayout(clone(preset.widgets), {
      recordUndo,
      presetName: DEFAULT_LAYOUT_ID,
    });
    return true;
  },

  /**
   * Compatibility wrapper: delegates safely to the canonical single default layout ('clear-sky').
   */
  applyPreset(presetId = DEFAULT_LAYOUT_ID) {
    void presetId;
    return this.resetToDefaultLayout({ recordUndo: true });
  },

  exportBackupJson(opts = {}) {
    if (!state) this.init();
    return JSON.stringify(buildBackupPayload(state, opts), null, 2);
  },

  importBackupJson(rawText) {
    if (!state) this.init();
    const res = parseAndValidateBackup(rawText);
    if (!res.ok) return res;

    undoStack.push(clone(state.layout));
    if (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
    redoStack = [];

    const imported = res.state;
    imported.rev = (state.rev || 1) + 1;
    imported.updatedAt = Date.now();
    imported.writerTabId = TAB_ID;
    state = sanitizeStateV2(imported);

    dirtyPaths.clear();
    safeSetStorage(STORAGE_KEYS.STATE, JSON.stringify(state));
    this.syncBootSnapshot();
    postBusMessage({
      type: 'STATE_SYNC',
      rev: state.rev,
      tabId: TAB_ID,
      changedPaths: ['appearance', 'wallpaper', 'lighting', 'layout', 'userData'],
      ts: Date.now(),
    });
    notifySubscribers({ source: 'import', changedPaths: ['appearance', 'wallpaper', 'lighting', 'layout', 'userData'] });
    return { ok: true, sourceVersion: res.sourceVersion, warnings: res.warnings, state };
  },

  isStorageRestricted() {
    return storageRestricted;
  },

  notifyAudioClaim(meta = {}) {
    const payload = {
      type: 'AUDIO_CLAIM',
      tabId: TAB_ID,
      ts: Date.now(),
      ...meta,
    };
    postBusMessage(payload);
    // Fallback cross-tab ping for environments without BroadcastChannel
    try {
      safeSetStorage(STORAGE_KEYS.AUDIO_CLAIM, JSON.stringify(payload));
    } catch (_) {}
  },

  onBusMessage(fn) {
    if (typeof fn !== 'function') return () => {};
    busListeners.add(fn);
    return () => busListeners.delete(fn);
  },

  syncBootSnapshot(extra = {}) {
    if (!state) this.init();
    const snap = buildBootSnapshot(state, extra);
    safeSetStorage(STORAGE_KEYS.BOOT, JSON.stringify(snap));
    return snap;
  },

  flush() {
    flushPending();
  },
};
