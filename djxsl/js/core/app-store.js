// djxsl/js/core/app-store.js
// DJ.xsl 全局应用常量、设置持久化、初始状态工厂与轻量事件总线（零 DOM 依赖，可独立单测）

import { detectPlatform } from '#core/chart-schema';
import {
  DEFAULT_MOBILE_NOTE_STYLE,
  DEFAULT_MOBILE_THEME,
  DEFAULT_VISUAL_STYLE,
  getDeckStyle,
  getFeverStyle,
  getHoldStyle,
  getMobileNoteStyle,
  getMobileTheme,
  getNoteSkin,
  getPlayTheme,
  getSideAlertStyle,
} from '#core/play-themes';
import { clampNum } from '#core/utils';

export const PLATFORM = detectPlatform();
export const IS_MOBILE_PLATFORM = PLATFORM === 'mobile';
export const DEFAULT_MODE = IS_MOBILE_PLATFORM ? 'M8' : '4B';
export const STORAGE_DRAFT_PREFIX = IS_MOBILE_PLATFORM ? 'djxsl:mdraft:' : 'djxsl:draft:';
export const STORAGE_SETTINGS_KEY = 'djxsl:settings:v1';
export const COMMUNITY_API_URL = '/api/djxsl/community-charts';
export const ADMIN_TOKEN_KEY = 'xsl:buttons:token';
export const PAGE_SIZE = 60;

export const DIFF_ORDER = Object.freeze({ NORMAL: 0, MIDDLE: 1, HARD: 2, MAXIMUM: 3, SC: 4 });

export const DEFAULT_KEY_BINDINGS = Object.freeze({
  '4B': Object.freeze(['KeyD', 'KeyF', 'KeyJ', 'KeyK']),
  side4B: Object.freeze(['ShiftLeft', 'ShiftRight']),
  '6B': Object.freeze(['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL']),
  side6B: Object.freeze(['ShiftLeft', 'ShiftRight']),
});

function cloneDefaultKeyBindings() {
  return {
    '4B': [...DEFAULT_KEY_BINDINGS['4B']],
    side4B: [...DEFAULT_KEY_BINDINGS.side4B],
    '6B': [...DEFAULT_KEY_BINDINGS['6B']],
    side6B: [...DEFAULT_KEY_BINDINGS.side6B],
  };
}

export const DEFAULT_SETTINGS = {
  speed: 2.8,
  perspectiveTilt: IS_MOBILE_PLATFORM ? 42 : 0,
  offset: 0,
  autoFever: true,
  hitSound: true,
  hitVolume: 70, // 0..100
  hitsoundPack: 'auto',
  lyricsSync: true,
  voiceEaster: true,
  pcTutorialSeen: false,
  modifiers: {
    mirror: false,
    random: false,
    autoplay: false,
    hidden: false,
    sudden: false,
  },
  laneCover: 0, // 0..60
  scrollWarnSec: 1.8, // 0.5..5.0s（变速预警默认 1.8s，可玩家自调）
  bgBrightness: 65, // 0..100（默认 65% 通透森系原画）
  showJudgeHud: false,
  rankedEnabled: true,
  mobileTheme: DEFAULT_MOBILE_THEME,
  mobileNoteStyle: DEFAULT_MOBILE_NOTE_STYLE,
  playTheme: DEFAULT_VISUAL_STYLE.playTheme,
  noteSkin: DEFAULT_VISUAL_STYLE.noteSkin,
  holdStyle: DEFAULT_VISUAL_STYLE.holdStyle,
  sideAlertStyle: DEFAULT_VISUAL_STYLE.sideAlertStyle,
  deckStyle: DEFAULT_VISUAL_STYLE.deckStyle,
  feverStyle: DEFAULT_VISUAL_STYLE.feverStyle,
  keyBindings: cloneDefaultKeyBindings(),
};

export function createDefaultSettings() {
  return {
    ...DEFAULT_SETTINGS,
    modifiers: { ...DEFAULT_SETTINGS.modifiers },
    keyBindings: cloneDefaultKeyBindings(),
  };
}

export function createAppState() {
  return {
    view: 'select',
    totalSongs: 0,
    eligibleSongs: [],
    songById: new Map(),
    rejected: {},
    manifest: { charts: [], bySongId: new Map(), bySongKey: new Map() },
    chartCache: new Map(),
    draftCache: new Map(),

    // 选曲大厅状态
    activeTab: 'all', // all | playable | favorite | draft
    activeModeFilter: 'ALL', // ALL | 4B | 6B
    activeLang: '',
    activeTag: '',
    sortBy: 'playable',
    searchQuery: '',
    filteredSongs: [],
    visibleCount: PAGE_SIZE,
    selectedSongId: null,
    selectedOptionId: '',
    previewLoadToken: 0,
    previewPlayingUrl: '',

    // 游玩与存档状态
    activeChart: null,
    activeChartOption: null,
    activeChartIsOfficial: false,
    lastFinishedChartId: '',
    skipArchivePrompt: false,
    pendingPlayAction: null,
    lastPlayFromMs: 0,
    settings: createDefaultSettings(),

    // 排行榜与段位状态
    activeRankTab: 'world', // world | chart | personalScore | personalCount
    rankSelectedChartId: '',
    rankScoreMode: 'ALL',
    rankScoreDiff: 'ALL',
    rankScoreSort: 'score',
    rankFetchToken: 0,
    previewRankToken: 0,
    previewRankCache: new Map(),

    // 校准与键位
    calibRecommendMs: null,
    listeningSlot: null,
    settingsOpenedFromPause: false,

    // 主题工坊预览
    themePreviewMode: '4B',
    themePreviewRaf: 0,
    themePreviewStartTs: 0,

    // 社区自制谱与审核台
    communityApproved: [],
    communityMine: [],
    communityAdminItems: [],
    communityChartCache: new Map(),
    activeReviewTab: 'pending',

    listObserver: null,
  };
}

export function loadSettings(storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  const base = createDefaultSettings();
  if (!storage) return base;
  try {
    const raw = JSON.parse(storage.getItem(STORAGE_SETTINGS_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return base;
    const kb = raw.keyBindings || {};
    const validArr = (arr, len, fallback) =>
      Array.isArray(arr) && arr.length === len && arr.every((c) => typeof c === 'string' && c.length > 0)
        ? arr.slice(0, len)
        : [...fallback];
    const side4Fallback = validArr(kb.side, 2, DEFAULT_KEY_BINDINGS.side4B);
    const side6Fallback = validArr(kb.side, 2, DEFAULT_KEY_BINDINGS.side6B);
    return {
      speed: clampNum(raw.speed, 1.2, 12.0, base.speed),
      perspectiveTilt: clampNum(raw.perspectiveTilt, 0, 52, base.perspectiveTilt),
      offset: clampNum(raw.offset, -200, 200, base.offset),
      autoFever: typeof raw.autoFever === 'boolean' ? raw.autoFever : base.autoFever,
      hitSound: typeof raw.hitSound === 'boolean' ? raw.hitSound : base.hitSound,
      hitVolume: clampNum(raw.hitVolume, 0, 100, base.hitVolume),
      hitsoundPack: typeof raw.hitsoundPack === 'string' && raw.hitsoundPack ? raw.hitsoundPack : 'auto',
      lyricsSync: typeof raw.lyricsSync === 'boolean' ? raw.lyricsSync : base.lyricsSync,
      voiceEaster: typeof raw.voiceEaster === 'boolean' ? raw.voiceEaster : base.voiceEaster,
      pcTutorialSeen: typeof raw.pcTutorialSeen === 'boolean' ? raw.pcTutorialSeen : base.pcTutorialSeen,
      modifiers: {
        mirror: Boolean(raw.modifiers?.mirror),
        random: Boolean(raw.modifiers?.random),
        autoplay: Boolean(raw.modifiers?.autoplay),
        hidden: Boolean(raw.modifiers?.hidden),
        sudden: Boolean(raw.modifiers?.sudden),
      },
      laneCover: clampNum(raw.laneCover, 0, 60, base.laneCover),
      scrollWarnSec: clampNum(raw.scrollWarnSec, 0.5, 5.0, base.scrollWarnSec),
      bgBrightness: clampNum(raw.bgBrightness, 0, 100, base.bgBrightness),
      showJudgeHud: typeof raw.showJudgeHud === 'boolean' ? raw.showJudgeHud : base.showJudgeHud,
      rankedEnabled: typeof raw.rankedEnabled === 'boolean' ? raw.rankedEnabled : base.rankedEnabled,
      mobileTheme: getMobileTheme(raw.mobileTheme).id,
      mobileNoteStyle: getMobileNoteStyle(raw.mobileNoteStyle).id,
      playTheme: getPlayTheme(raw.playTheme).id,
      noteSkin: getNoteSkin(raw.noteSkin).id,
      holdStyle: getHoldStyle(raw.holdStyle).id,
      sideAlertStyle: getSideAlertStyle(raw.sideAlertStyle).id,
      deckStyle: getDeckStyle(raw.deckStyle).id,
      feverStyle: getFeverStyle(raw.feverStyle).id,
      keyBindings: {
        '4B': validArr(kb['4B'], 4, DEFAULT_KEY_BINDINGS['4B']),
        side4B: validArr(kb.side4B, 2, side4Fallback),
        '6B': validArr(kb['6B'], 6, DEFAULT_KEY_BINDINGS['6B']),
        side6B: validArr(kb.side6B, 2, side6Fallback),
      },
    };
  } catch {
    return base;
  }
}

export function saveSettings(settings, storage = typeof localStorage !== 'undefined' ? localStorage : null) {
  if (!storage) return false;
  try {
    storage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function createEventBus() {
  const listeners = new Map();
  return {
    on(event, handler) {
      if (typeof handler !== 'function') return () => {};
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(handler);
      return () => set.delete(handler);
    },
    off(event, handler) {
      listeners.get(event)?.delete(handler);
    },
    emit(event, payload) {
      const set = listeners.get(event);
      if (!set) return;
      for (const handler of [...set]) {
        handler(payload);
      }
    },
    clear() {
      listeners.clear();
    },
  };
}
