import {
  canonicalSongKeyOf,
  computeChartDensity,
  countNoteTypes,
  createEmptyChart,
  detectPlatform,
  downloadChartJson,
  formatTimeMs,
  keyLabelsForMode,
  loadChartData,
  loadChartManifest,
  loadMainCatalogAndFilter,
  normalizeChart,
  platformForMode,
  resolveAudioUrl,
  validateChart,
} from './chart-schema.js?v=12';
import { AudioPreloader, OffsetCalibrator } from './audio-preloader.js?v=10';
import { DJMaxGameEngine } from './game-engine.js?v=32';
import { ChartEditor, formatEditorStats } from './chart-editor.js?v=11';
import { LyricsSyncController } from './lyrics-sync.js?v=2';
import { VoiceEasterController } from './voice-easter.js?v=1';
import { TrainerViewController } from './trainer-view.js?v=9';
import {
  DECK_STYLES,
  DEFAULT_MOBILE_THEME,
  DEFAULT_VISUAL_STYLE,
  FEVER_STYLES,
  HOLD_STYLES,
  MOBILE_THEMES,
  NOTE_SKINS,
  PLAY_THEMES,
  SIDE_ALERT_STYLES,
  getDeckStyle,
  getFeverStyle,
  getHoldStyle,
  getMobileTheme,
  getNoteSkin,
  getPlayTheme,
  getSideAlertStyle,
} from './play-themes.js?v=10';
import {
  DJXSLArchiveStore,
  DJXSL_VISITOR_KEY,
  FAV_CURRENT_KEY,
  FAVORITES_KEY,
} from './archive-store.js?v=10';
import {
  checkRankedEligibility,
  computeB20SkillSummary,
  getDanTier,
  recommendChallengeCharts,
} from './dan-rating.js?v=9';

const PLATFORM = detectPlatform();
const IS_MOBILE_PLATFORM = PLATFORM === 'mobile';
const DEFAULT_MODE = IS_MOBILE_PLATFORM ? 'M8' : '4B';
const STORAGE_DRAFT_PREFIX = IS_MOBILE_PLATFORM ? 'djxsl:mdraft:' : 'djxsl:draft:';
const STORAGE_SETTINGS_KEY = 'djxsl:settings:v1';
const COMMUNITY_API_URL = '/api/djxsl/community-charts';
const ADMIN_TOKEN_KEY = 'xsl:buttons:token';
const PAGE_SIZE = 60;

// 绑定当前平台专属存档存储实例，严格隔离 PC 与手机成绩/段位/排行榜
const djxslArchiveStore = new DJXSLArchiveStore({ platform: PLATFORM });

const DIFF_ORDER = { NORMAL: 0, HARD: 1, MAXIMUM: 2, SC: 3 };
const GENERATOR_LABELS = {
  'stft-hpss': 'STFT 谐波分离',
  'lyrics-melody': '歌词旋律引导',
  'pattern-grammar': '手型语法编排',
  'ai-handcrafted-mcp': 'AI 特制手写谱',
  classic: '经典分析引擎',
};

const DEFAULT_KEY_BINDINGS = {
  '4B': ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
  side4B: ['ShiftLeft', 'ShiftRight'],
  '6B': ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
  side6B: ['ShiftLeft', 'ShiftRight'],
};

const DEFAULT_SETTINGS = {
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
  playTheme: DEFAULT_VISUAL_STYLE.playTheme,
  noteSkin: DEFAULT_VISUAL_STYLE.noteSkin,
  holdStyle: DEFAULT_VISUAL_STYLE.holdStyle,
  sideAlertStyle: DEFAULT_VISUAL_STYLE.sideAlertStyle,
  deckStyle: DEFAULT_VISUAL_STYLE.deckStyle,
  feverStyle: DEFAULT_VISUAL_STYLE.feverStyle,
  keyBindings: structuredClone(DEFAULT_KEY_BINDINGS),
};

const state = {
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
  settings: structuredClone(DEFAULT_SETTINGS),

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

const els = {};

function $(id) {
  return document.getElementById(id);
}

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = els.statusToast;
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2600);
}

function formatBytesMB(bytes) {
  const n = Number(bytes) || 0;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatLampShort(status) {
  if (status === 'PERFECT PLAY') return { text: 'PP', cls: 'lamp-pp' };
  if (status === 'MAX COMBO') return { text: 'MC', cls: 'lamp-mc' };
  if (status === 'CLEAR') return { text: 'CL', cls: 'lamp-cl' };
  return null;
}

function getLangBadgeClass(lang) {
  const s = String(lang || '').trim().toLowerCase();
  if (!s) return 'lang-other';
  if (s.includes('粤')) return 'lang-cantonese';
  if (s.includes('中') || s.includes('国') || s.includes('华')) return 'lang-zh';
  if (s.includes('日')) return 'lang-ja';
  if (s.includes('英') || s.includes('en')) return 'lang-en';
  return 'lang-other';
}

function getDiffCssClass(difficulty) {
  const d = String(difficulty || 'NORMAL').toUpperCase();
  if (d === 'SC' || d === 'SPECIAL') return 'diff-sc';
  if (d === 'MAXIMUM' || d === 'MAX') return 'diff-maximum';
  if (d === 'HARD') return 'diff-hard';
  return 'diff-normal';
}

function formatDiffShort(mode, difficulty, level) {
  const diff = String(difficulty || 'NORMAL').toUpperCase();
  let tag = diff.slice(0, 2);
  if (diff === 'NORMAL') tag = 'NM';
  else if (diff === 'HARD') tag = 'HD';
  else if (diff === 'MAXIMUM' || diff === 'MAX') tag = 'MX';
  else if (diff === 'EASY') tag = 'EZ';
  else if (diff === 'SPECIAL' || diff === 'SC') tag = 'SC';
  return `${mode || '4B'} ${tag} Lv.${level || 1}`;
}

function formatDiffMobileCompact(difficulty, level) {
  const diff = String(difficulty || 'NORMAL').toUpperCase();
  let tag = diff.slice(0, 2);
  if (diff === 'NORMAL') tag = 'NM';
  else if (diff === 'HARD') tag = 'HD';
  else if (diff === 'MAXIMUM' || diff === 'MAX') tag = 'MX';
  else if (diff === 'EASY') tag = 'EZ';
  else if (diff === 'SPECIAL' || diff === 'SC') tag = 'SC';
  return `${tag} Lv.${level || 1}`;
}

function formatGeneratorLabel(gen, handcrafted) {
  if (handcrafted) return '✦ AI 特制手写谱';
  const key = String(gen || '').trim();
  return GENERATOR_LABELS[key] || (key ? key : '内置谱面');
}

function formatRelativeDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatKeyCodeShort(code) {
  const map = {
    ShiftLeft: 'L⇧', ShiftRight: 'R⇧', ControlLeft: 'LC', ControlRight: 'RC',
    AltLeft: 'LA', AltRight: 'RA', Space: 'SPC', ArrowLeft: '←', ArrowRight: '→',
    ArrowUp: '↑', ArrowDown: '↓', Semicolon: ';', Quote: "'", Comma: ',',
    Period: '.', Slash: '/', Backslash: '\\', BracketLeft: '[', BracketRight: ']',
    Minus: '-', Equal: '=', Backquote: '`', Enter: 'ENT', Tab: 'TAB', CapsLock: 'CAP',
  };
  const s = String(code || '');
  if (map[s]) return map[s];
  if (s.startsWith('Key') && s.length === 4) return s.slice(3).toUpperCase();
  if (s.startsWith('Digit') && s.length === 6) return s.slice(5);
  if (s.startsWith('Numpad')) return `N${s.slice(6)}`;
  return s.slice(0, 4).toUpperCase() || '?';
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/* ========== 共享 Preloader / Engine / Editor / Calibrator ========== */
const preloader = new AudioPreloader({ maxEntries: 8 });
const calibrator = new OffsetCalibrator({ bpm: 120, countInBeats: 4, sampleBeats: 8 });
const lyricsSync = new LyricsSyncController();
const voiceEaster = new VoiceEasterController();
const trainerView = new TrainerViewController({
  platform: PLATFORM,
  getSettings: () => state.settings,
  onStatus: (msg) => showToast(msg),
  onTiltChange: (deg) => {
    state.settings.perspectiveTilt = clampNum(deg, 0, 52, DEFAULT_SETTINGS.perspectiveTilt);
    applySettingsToEngineAndUi();
    saveSettings();
  },
});

function getVisitorId() {
  try {
    let v = localStorage.getItem(DJXSL_VISITOR_KEY);
    if (!v || v.length < 16) {
      const rand = crypto.getRandomValues(new Uint8Array(16));
      v = [...rand].map((b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(DJXSL_VISITOR_KEY, v);
    }
    return v;
  } catch {
    return 'local-visitor-fallback-0001';
  }
}

function showVoiceCaption(text) {
  const el = els.voiceEasterToast;
  if (!el || !text) return;
  el.textContent = `♪ 小松绿：${text}`;
  el.hidden = false;
  el.classList.add('show');
  clearTimeout(showVoiceCaption._timer);
  showVoiceCaption._timer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => {
      if (!el.classList.contains('show')) el.hidden = true;
    }, 240);
  }, 3200);
}

function formatModSummary(mods) {
  if (!mods) return '';
  const tags = [];
  if (mods.mirror) tags.push('MIRROR');
  if (mods.random) tags.push('RANDOM');
  if (mods.autoplay) tags.push('AUTO');
  if (mods.hidden) tags.push('HIDDEN');
  if (mods.sudden) tags.push('SUDDEN');
  return tags.join(' · ');
}

function syncModifierButtonsUi() {
  const mods = state.settings.modifiers || {};
  document.querySelectorAll('.mod-pill[data-mod]').forEach((btn) => {
    const key = btn.dataset.mod;
    const active = Boolean(mods[key]);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  if (els.startModHint) {
    if (mods.autoplay) {
      els.startModHint.hidden = false;
      els.startModHint.textContent = '演示模式（AutoPlay）：自动打击看谱，不保存成绩与段位。';
    } else if (mods.random) {
      els.startModHint.hidden = false;
      els.startModHint.textContent = '随机排轨（Random）：本次成绩不计入段位 RP 与官方榜单。';
    } else {
      els.startModHint.hidden = true;
    }
  }
}

let lastPcMvLyricSig = '';

function updatePcMvLyrics(lineInfo) {
  const adj = Number(lyricsSync.userAdjustSec) || 0;
  if (els.pcLyricOffsetLabel) {
    els.pcLyricOffsetLabel.textContent = `${adj >= 0 ? '+' : ''}${adj.toFixed(1)}s`;
  }
  if (!els.pcMvLyricsLayer || IS_MOBILE_PLATFORM) return;

  const enabled = Boolean(state.settings.lyricsSync);
  if (!enabled) {
    els.pcMvLyricsLayer.hidden = true;
    els.pcMvLyricsLayer.classList.add('is-empty');
    lastPcMvLyricSig = '';
    return;
  }
  els.pcMvLyricsLayer.hidden = false;

  const status = lineInfo?.status || lyricsSync.status;
  let mainText = '';
  let subText = '';
  if (status === 'ready' && lineInfo) {
    if (lineInfo.currentText) {
      mainText = lineInfo.currentText;
      subText = lineInfo.nextText || '';
    } else if ((lineInfo.isIntro || lineInfo.isInterlude) && lineInfo.nextText) {
      subText = lineInfo.nextText;
    }
  }

  const sig = `${mainText}\u0000${subText}`;
  if (sig === lastPcMvLyricSig) return;
  lastPcMvLyricSig = sig;

  const hasText = Boolean(mainText || subText);
  els.pcMvLyricsLayer.classList.toggle('is-empty', !hasText);
  if (els.pcLyricCurrent) els.pcLyricCurrent.textContent = mainText;
  if (els.pcLyricNext) els.pcLyricNext.textContent = subText;

  if (hasText && !engine.reducedMotion) {
    els.pcMvLyricsLayer.classList.remove('is-entering');
    void els.pcMvLyricsLayer.offsetWidth;
    els.pcMvLyricsLayer.classList.add('is-entering');
  } else {
    els.pcMvLyricsLayer.classList.remove('is-entering');
  }
}

async function loadLyricsForChart(chart) {
  if (!chart?.songId) {
    lyricsSync.reset();
    updatePcMvLyrics({ status: 'empty' });
    return;
  }
  lyricsSync.resetUserAdjust();
  updatePcMvLyrics({ status: 'loading' });
  await lyricsSync.loadForSong({ songId: chart.songId });
  const info = lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0));
  engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: info });
  updatePcMvLyrics(info);
}

function maybeShowPcTutorial() {
  if (IS_MOBILE_PLATFORM || state.settings.pcTutorialSeen) return;
  if (!els.pcTutorialDialog || els.pcTutorialDialog.open) return;
  try {
    els.pcTutorialDialog.showModal();
  } catch {
    els.pcTutorialDialog.setAttribute('open', '');
  }
}

const engine = new DJMaxGameEngine({
  canvas: null,
  audioElement: null,
  preloader,
  onHud: (hud) => {
    if (els.hudSection) els.hudSection.textContent = hud.section;
    if (state.settings.lyricsSync && Number.isFinite(hud.songMs)) {
      const lineInfo = lyricsSync.getActiveLine(hud.songMs);
      engine.setLyricsState({ show: true, line: lineInfo });
      updatePcMvLyrics(lineInfo);
    } else {
      engine.setLyricsState({ show: false });
      updatePcMvLyrics(null);
    }
    if (els.cnt100) els.cnt100.textContent = String(hud.counts.j100);
    if (els.cnt90) els.cnt90.textContent = String(hud.counts.j90);
    if (els.cnt80) els.cnt80.textContent = String(hud.counts.j80);
    if (els.cnt70) els.cnt70.textContent = String(hud.counts.j70);
    if (els.cnt50) els.cnt50.textContent = String(hud.counts.j50);
    if (els.cnt1) els.cnt1.textContent = String(hud.counts.j1);
    if (els.cntBreak) els.cntBreak.textContent = String(hud.counts.brk);
    if (els.cntSideMiss) els.cntSideMiss.textContent = String(hud.counts.sideMiss);
    if (IS_MOBILE_PLATFORM && els.mobilePlayHud) {
      els.mobileHudScore.textContent = String(hud.score).padStart(7, '0');
      els.mobileHudRate.textContent = `${hud.rate.toFixed(2)}%`;
      els.mobileHudCombo.textContent = `${hud.combo} CMB`;
      els.mobileHudFeverMult.textContent = `${hud.feverMult}X`;
      els.mobileHudFeverFill.style.width = `${Math.round(hud.feverGauge)}%`;
    }
  },
  onPauseChange: (isPaused) => {
    if (IS_MOBILE_PLATFORM) return;
    if (isPaused) {
      if (!els.playSettingsDialog?.open && !els.offsetCalibDialog?.open) {
        updatePcPauseOverlay(true);
      }
    } else {
      updatePcPauseOverlay(false);
    }
  },
  onLoadProgress: (info) => updatePreloadUi(info),
  onFinish: (res) => handlePlayFinish(res),
  onStatus: showToast,
});

const editor = new ChartEditor({
  canvas: null,
  preloader,
  onChartChange: (chart) => {
    state.activeChart = chart;
    syncActiveHeader();
    els.editorStatsLabel.textContent = formatEditorStats(chart);
  },
  onTimeUpdate: (cur, total) => {
    els.editorTimeLabel.textContent = `${formatTimeMs(cur)} / ${formatTimeMs(total)}`;
  },
  onStatus: showToast,
});

/* ========== 设置持久化与 reduced-motion ========== */
function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw);
    const kb = parsed?.keyBindings || {};
    const validArr = (arr, len, fallback) =>
      Array.isArray(arr) && arr.length === len && arr.every((x) => typeof x === 'string' && x)
        ? arr.slice(0, len)
        : [...fallback];
    const legacyDim = Number.isFinite(Number(parsed.bgDim)) ? clampNum(parsed.bgDim, 0, 100, 35) : null;
    const rawBrightness = parsed.bgBrightness !== undefined
      ? parsed.bgBrightness
      : legacyDim !== null
        ? 100 - legacyDim
        : DEFAULT_SETTINGS.bgBrightness;
    return {
      speed: clampNum(parsed.speed, 1.2, 12.0, DEFAULT_SETTINGS.speed),
      perspectiveTilt: clampNum(parsed.perspectiveTilt, 0, 52, DEFAULT_SETTINGS.perspectiveTilt),
      offset: clampNum(parsed.offset, -200, 200, DEFAULT_SETTINGS.offset),
      autoFever: parsed.autoFever !== false,
      hitSound: parsed.hitSound !== false,
      hitVolume: clampNum(parsed.hitVolume, 0, 100, DEFAULT_SETTINGS.hitVolume),
      hitsoundPack: typeof parsed.hitsoundPack === 'string' && parsed.hitsoundPack ? parsed.hitsoundPack : 'auto',
      lyricsSync: parsed.lyricsSync !== false,
      voiceEaster: parsed.voiceEaster !== false,
      pcTutorialSeen: Boolean(parsed.pcTutorialSeen),
      modifiers: {
        mirror: Boolean(parsed.modifiers?.mirror),
        random: Boolean(parsed.modifiers?.random),
        autoplay: Boolean(parsed.modifiers?.autoplay),
        hidden: Boolean(parsed.modifiers?.hidden),
        sudden: Boolean(parsed.modifiers?.sudden),
      },
      laneCover: clampNum(parsed.laneCover, 0, 60, DEFAULT_SETTINGS.laneCover),
      scrollWarnSec: clampNum(parsed.scrollWarnSec, 0.5, 5.0, DEFAULT_SETTINGS.scrollWarnSec),
      bgBrightness: clampNum(rawBrightness, 0, 100, DEFAULT_SETTINGS.bgBrightness),
      showJudgeHud: Boolean(parsed.showJudgeHud),
      rankedEnabled: parsed.rankedEnabled !== false,
      mobileTheme: getMobileTheme(parsed.mobileTheme).id,
      playTheme: getPlayTheme(parsed.playTheme).id,
      noteSkin: getNoteSkin(parsed.noteSkin).id,
      holdStyle: getHoldStyle(parsed.holdStyle).id,
      sideAlertStyle: getSideAlertStyle(parsed.sideAlertStyle).id,
      deckStyle: getDeckStyle(parsed.deckStyle).id,
      feverStyle: getFeverStyle(parsed.feverStyle).id,
      keyBindings: {
        '4B': validArr(kb['4B'], 4, DEFAULT_KEY_BINDINGS['4B']),
        side4B: validArr(kb.side4B || kb.side, 2, DEFAULT_KEY_BINDINGS.side4B),
        '6B': validArr(kb['6B'], 6, DEFAULT_KEY_BINDINGS['6B']),
        side6B: validArr(kb.side6B || kb.side, 2, DEFAULT_KEY_BINDINGS.side6B),
      },
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {}
}

function applySettingsToEngineAndUi() {
  const s = state.settings;
  const tiltLabel = s.perspectiveTilt <= 0 ? '关闭（平面）' : `${s.perspectiveTilt}°`;
  engine.speed = s.speed;
  engine.perspectiveTilt = IS_MOBILE_PLATFORM ? s.perspectiveTilt : 0;
  engine.userOffsetMs = s.offset;
  engine.autoFever = s.autoFever;
  engine.hitSound = s.hitSound;
  engine.hitVolume = s.hitVolume / 100;
  engine.setHitSoundPack(s.hitsoundPack || 'auto');
  engine.setModifiers(s.modifiers || {});
  engine.setLyricsState({ show: Boolean(s.lyricsSync) });
  updatePcMvLyrics(lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0)));
  engine.laneCover = s.laneCover / 100;
  engine.scrollWarnLeadMs = Math.round(clampNum(s.scrollWarnSec, 0.5, 5.0, 1.8) * 1000);
  if (els.hitsoundPackSelect) els.hitsoundPackSelect.value = s.hitsoundPack || 'auto';
  if (els.lyricsSyncCheck) els.lyricsSyncCheck.checked = Boolean(s.lyricsSync);
  if (els.mobileLyricsSyncCheck) els.mobileLyricsSyncCheck.checked = Boolean(s.lyricsSync);
  if (els.voiceEasterCheck) els.voiceEasterCheck.checked = Boolean(s.voiceEaster);
  syncModifierButtonsUi();
  engine.bgBrightness = s.bgBrightness / 100;
  engine.setVisualStyle({
    playTheme: s.playTheme,
    noteSkin: s.noteSkin,
    holdStyle: s.holdStyle,
    sideAlertStyle: s.sideAlertStyle,
    deckStyle: s.deckStyle,
    feverStyle: s.feverStyle,
  });
  engine.setMobileTheme(s.mobileTheme || DEFAULT_MOBILE_THEME);
  engine.setKeyBindings(s.keyBindings);
  if (els.mobileThemeQuickSelect) els.mobileThemeQuickSelect.value = s.mobileTheme || DEFAULT_MOBILE_THEME;
  if (els.playStage) {
    els.playStage.style.setProperty('--play-bg-brightness', String((s.bgBrightness / 100).toFixed(2)));
    if (IS_MOBILE_PLATFORM) {
      const mt = getMobileTheme(s.mobileTheme);
      els.playStage.dataset.mobileTheme = mt.id;
      if (els.playBgLayer) {
        if (mt.bgUrl) {
          els.playBgLayer.style.backgroundImage = `url("${mt.bgUrl}")`;
        } else {
          els.playBgLayer.style.backgroundImage = '';
        }
      }
    }
  }

  els.speedRange.value = String(s.speed);
  els.speedValue.textContent = `${s.speed.toFixed(1)}x`;
  if (els.themePreviewSpeedLabel) els.themePreviewSpeedLabel.textContent = `${s.speed.toFixed(1)}x`;
  if (els.mobileSpeedRange) els.mobileSpeedRange.value = String(s.speed);
  if (els.mobileSpeedValue) els.mobileSpeedValue.textContent = `${s.speed.toFixed(1)}x`;
  if (els.startSpeedRange) els.startSpeedRange.value = String(s.speed);
  if (els.startSpeedValue) els.startSpeedValue.textContent = `${s.speed.toFixed(1)}x`;
  if (els.mobileTiltRange) els.mobileTiltRange.value = String(s.perspectiveTilt);
  if (els.mobileTiltValue) els.mobileTiltValue.textContent = tiltLabel;
  if (els.startTiltRange) els.startTiltRange.value = String(s.perspectiveTilt);
  if (els.startTiltValue) els.startTiltValue.textContent = tiltLabel;
  els.offsetRange.value = String(s.offset);
  els.offsetValue.textContent = `${s.offset} ms`;
  if (els.audioLatencyHint) {
    const latMs = Math.round((engine.getAudioOutputLatencySec?.() || 0) * 1000);
    els.audioLatencyHint.textContent = latMs > 0
      ? `已自动补偿音频硬件延迟 ~${latMs} ms · 偏 SLOW 往右(+)，偏 FAST 往左(-)`
      : '已启用音频输出延迟自动补偿 · 偏 SLOW 往右(+)，偏 FAST 往左(-)';
  }
  if (els.mobileOffsetRange) els.mobileOffsetRange.value = String(s.offset);
  if (els.mobileOffsetValue) els.mobileOffsetValue.textContent = `${s.offset} ms`;
  if (els.startOffsetRange) els.startOffsetRange.value = String(s.offset);
  if (els.startOffsetValue) els.startOffsetValue.textContent = `${s.offset} ms`;
  if (els.startMobileSettings) els.startMobileSettings.hidden = !IS_MOBILE_PLATFORM;
  els.hitVolumeRange.value = String(s.hitVolume);
  els.hitVolumeValue.textContent = `${s.hitVolume}%`;
  els.laneCoverRange.value = String(s.laneCover);
  els.laneCoverValue.textContent = `${s.laneCover}%`;
  const swText = `${clampNum(s.scrollWarnSec, 0.5, 5.0, 1.8).toFixed(1)}s`;
  if (els.scrollWarnRange) els.scrollWarnRange.value = String(s.scrollWarnSec);
  if (els.scrollWarnValue) els.scrollWarnValue.textContent = swText;
  if (els.mobileScrollWarnRange) els.mobileScrollWarnRange.value = String(s.scrollWarnSec);
  if (els.mobileScrollWarnValue) els.mobileScrollWarnValue.textContent = swText;
  els.bgBrightnessRange.value = String(s.bgBrightness);
  els.bgBrightnessValue.textContent = `${s.bgBrightness}%`;
  els.autoFeverCheck.checked = s.autoFever;
  els.hitSoundCheck.checked = s.hitSound;
  els.showJudgeHudCheck.checked = s.showJudgeHud;
  els.pcJudgeFloat.hidden = !s.showJudgeHud;
  els.previewRankedToggle.checked = s.rankedEnabled;
  els.startRankedToggle.checked = s.rankedEnabled;

  updateKeyLegendUi();
  if (els.themePresetGrid && state.view === 'theme') {
    syncThemeStudioUi();
  }
  if (state.view === 'play') {
    engine.renderFrame();
  }
}

function updateKeyLegendUi() {
  if (IS_MOBILE_PLATFORM) {
    if (els.startKeySummary) {
      els.startKeySummary.innerHTML =
        '触控玩法：<strong>8 轨无框宽舞台</strong> · 长条按住至尾端即满分（无需精准松手），中途提前松手判 BAD；横滑连击 <strong>Catch</strong> 滑键';
    }
    if (els.playKeyLegend) {
      els.playKeyLegend.innerHTML =
        '<div class="hud-label" style="margin-bottom:6px;">触控玩法说明</div>' +
        '<div class="key-legend-note">• <strong>Deemo × Cytus 横屏 8 轨</strong>：点击可变宽琴键条（1x–3x）。<br>' +
        '• <strong>Catch 滑键</strong>：按住横滑自动连续 PERFECT。<br>' +
        '• <strong>Hold 长按</strong>：长条按住至尾端即满分（无需精准松手），中途提前松手判 BAD。<br>' +
        '• <strong>Critical 黄金重音</strong>：±70ms 宽判与 2.2× Fever。</div>';
    }
    return;
  }
  const k4 = engine.getKeyLabels('4B') || keyLabelsForMode('4B');
  const k6 = engine.getKeyLabels('6B') || keyLabelsForMode('6B');
  const ks4 = engine.getSideKeyLabels('4B') || ['L⇧', 'R⇧'];
  const ks6 = engine.getSideKeyLabels('6B') || ['L⇧', 'R⇧'];
  els.startKeySummary.innerHTML =
    `4B: <strong>${esc(ks4[0])} | ${esc(k4.join(' '))} | ${esc(ks4[1])}</strong> · 6B: <strong>${esc(ks6[0])} | ${esc(k6.join(' '))} | ${esc(ks6[1])}</strong>（4B/6B 独立键位 · 侧轨漏按不断连）`;
  els.keyLegend4B.innerHTML = `4B：<kbd>${esc(ks4[0])}</kbd> | ${k4.map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')} | <kbd>${esc(ks4[1])}</kbd>`;
  els.keyLegend6B.innerHTML = `6B：<kbd>${esc(ks6[0])}</kbd> | ${k6.map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')} | <kbd>${esc(ks6[1])}</kbd>`;
}

function setupReducedMotionSync() {
  if (typeof window.matchMedia !== 'function') return;
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  engine.reducedMotion = mq.matches;
  const handler = (e) => { engine.reducedMotion = e.matches; };
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', handler);
  else if (typeof mq.addListener === 'function') mq.addListener(handler);
}

/* ========== 原生 <dialog> closedby fallback ========== */
function setupDialogLightDismissFallback() {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  document.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
    let downOutside = false;
    const isOutside = (ev) => {
      if (ev.target !== dialog) return false;
      const r = dialog.getBoundingClientRect();
      return !(r.top <= ev.clientY && ev.clientY <= r.top + r.height && r.left <= ev.clientX && ev.clientX <= r.left + r.width);
    };
    dialog.addEventListener('pointerdown', (ev) => { downOutside = isOutside(ev); });
    dialog.addEventListener('pointerup', (ev) => {
      if (downOutside && isOutside(ev)) dialog.close();
      downOutside = false;
    });
  });
}

/* ========== 曲目 / 草稿 / 索引辅助 ========== */
function draftKeyFor(songId) {
  return `${STORAGE_DRAFT_PREFIX}${songId}`;
}

function loadLocalDraft(songId, { useCache = true } = {}) {
  const id = Number(songId);
  if (useCache && state.draftCache.has(id)) return state.draftCache.get(id);
  let draft = null;
  try {
    const raw = localStorage.getItem(draftKeyFor(id));
    if (raw) draft = normalizeChart(JSON.parse(raw));
  } catch {
    draft = null;
  }
  state.draftCache.set(id, draft);
  return draft;
}

function isDraftPlayable(draft) {
  return Boolean(draft && Array.isArray(draft.notes) && draft.notes.length > 0);
}

function invalidateDraftCache(songId) {
  if (songId === undefined) state.draftCache.clear();
  else state.draftCache.delete(Number(songId));
}

function getPreloadedBufferFor(chart) {
  if (!editor.audioBuffer || !chart?.audioUrl) return null;
  const resolved = resolveAudioUrl(chart.audioUrl);
  return resolved && editor.loadedAudioUrl === resolved ? editor.audioBuffer : null;
}

function getBuiltinChartsForSong(song) {
  if (!song) return [];
  const seen = new Set();
  const out = [];
  const addList = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const meta of arr) {
      const uid = meta.id || meta.path;
      if (!uid || seen.has(uid)) continue;
      seen.add(uid);
      out.push(meta);
    }
  };
  addList(state.manifest.bySongId.get(Number(song.song_id)));
  const key = canonicalSongKeyOf(song);
  if (key) addList(state.manifest.bySongKey.get(key));
  out.sort((a, b) => {
    const ma = a.mode === '6B' ? 1 : 0;
    const mb = b.mode === '6B' ? 1 : 0;
    if (ma !== mb) return ma - mb;
    const da = DIFF_ORDER[String(a.difficulty || '').toUpperCase()] ?? 9;
    const db = DIFF_ORDER[String(b.difficulty || '').toUpperCase()] ?? 9;
    if (da !== db) return da - db;
    return (Number(a.level) || 0) - (Number(b.level) || 0);
  });
  return out;
}

function getChartOptionsForSong(song) {
  if (!song) return [];
  const opts = [];
  const builtins = getBuiltinChartsForSong(song);
  for (const meta of builtins) {
    opts.push({
      id: meta.id || meta.path,
      kind: 'builtin',
      isOfficial: true,
      label: formatDiffShort(meta.mode, meta.difficulty, meta.level),
      mode: meta.mode || '4B',
      difficulty: String(meta.difficulty || 'NORMAL').toUpperCase(),
      level: Number(meta.level) || 1,
      constant: Number(meta.constant) || Number(meta.level) || 1,
      bpm: Number(meta.bpm) || 128,
      durationMs: Number(meta.durationMs) || song.estimatedDurationMs || 180000,
      noteCount: Number(meta.noteCount) || 0,
      counts: meta.counts || null,
      generator: meta.generator || '',
      handcrafted: Boolean(meta.handcrafted),
      chartComment: String(meta.chartComment || '').trim(),
      path: meta.path,
      meta,
      chart: state.chartCache.get(meta.path) || null,
    });
  }
  const draft = loadLocalDraft(song.song_id);
  if (draft) {
    const cnt = countNoteTypes(draft.notes);
    opts.push({
      id: `draft:${song.song_id}`,
      kind: 'draft',
      isOfficial: false,
      label: `草稿 · ${draft.mode} Lv.${draft.level || 1}`,
      mode: draft.mode || '4B',
      difficulty: String(draft.difficulty || 'NORMAL').toUpperCase(),
      level: Number(draft.level) || 1,
      constant: Number(draft.constant) || Number(draft.level) || 1,
      bpm: Number(draft.bpm) || 128,
      durationMs: Number(draft.durationMs) || song.estimatedDurationMs || 180000,
      noteCount: cnt.total,
      counts: cnt,
      generator: 'local-draft',
      handcrafted: false,
      chartComment: String(draft.chartComment || '').trim(),
      path: '',
      meta: null,
      chart: draft,
    });
  }
  const sid = Number(song.song_id);
  const myItems = state.communityMine.filter((x) => Number(x.songId) === sid && x.status !== 'approved' && (!IS_MOBILE_PLATFORM ? x.mode !== 'M8' : x.mode === 'M8'));
  for (const cm of myItems) {
    const tag = cm.status === 'rejected' ? '已驳回' : '待审';
    opts.push({
      id: `cm-mine:${cm.id}`,
      kind: 'community-mine',
      isOfficial: false,
      label: `${tag} · ${cm.mode} Lv.${cm.level}`,
      mode: cm.mode,
      difficulty: 'COMMUNITY',
      level: Number(cm.level) || 1,
      constant: Number(cm.level) || 1,
      bpm: Number(cm.bpm) || 128,
      durationMs: song.estimatedDurationMs || 180000,
      noteCount: Number(cm.noteCount) || 0,
      counts: null,
      generator: 'community',
      handcrafted: false,
      chartComment: cm.status === 'rejected'
        ? `❌ 已驳回：${cm.rejectReason || '请调整后重传'}`
        : `⏳ 审核中（仅自己可见）· 谱师 ${cm.charter || '匿名'}`,
      path: '',
      meta: cm,
      chart: state.communityChartCache.get(cm.id) || null,
    });
  }
  const approvedItems = state.communityApproved.filter((x) => Number(x.songId) === sid && (!IS_MOBILE_PLATFORM ? x.mode !== 'M8' : x.mode === 'M8'));
  for (const cm of approvedItems) {
    opts.push({
      id: `cm:${cm.id}`,
      kind: 'community',
      isOfficial: false,
      label: `社区 · ${cm.mode} Lv.${cm.level}`,
      mode: cm.mode,
      difficulty: 'COMMUNITY',
      level: Number(cm.level) || 1,
      constant: Number(cm.level) || 1,
      bpm: Number(cm.bpm) || 128,
      durationMs: song.estimatedDurationMs || 180000,
      noteCount: Number(cm.noteCount) || 0,
      counts: null,
      generator: 'community',
      handcrafted: false,
      chartComment: `社区自制谱 · 谱师 ${cm.charter || '匿名'}${cm.description ? ` · ${cm.description}` : ''}`,
      path: '',
      meta: cm,
      chart: state.communityChartCache.get(cm.id) || null,
    });
  }
  return opts;
}

function getSelectedOptionForPreview() {
  const song = state.songById.get(Number(state.selectedSongId));
  if (!song) return null;
  const opts = getChartOptionsForSong(song);
  return opts.find((o) => o.id === state.selectedOptionId) || opts[0] || null;
}

function isChartOfficialMeta(chart) {
  if (!chart) return false;
  if (state.activeChartOption && state.activeChartOption.kind === 'draft') return false;
  const id = String(chart.id || '').trim();
  if (!id) return false;
  return state.manifest.charts.some((m) => String(m.id || '') === id);
}

async function fetchBuiltinChart(meta, songFallback = null) {
  if (!meta) return null;
  const cacheKey = meta.id || meta.path || '';
  if (cacheKey && state.chartCache.has(cacheKey)) {
    return structuredClone(state.chartCache.get(cacheKey));
  }
  const parsed = await loadChartData(meta);
  if (!parsed) throw new Error(`读取谱面失败：${cacheKey}`);
  if (!parsed.id && meta.id) parsed.id = meta.id;
  if (!parsed.rowKey && (meta.rowKey || songFallback?.row_key)) {
    parsed.rowKey = meta.rowKey || songFallback.row_key;
  }
  if (!parsed.audioUrl && (songFallback?.pinnedAudioUrl || songFallback?.audioUrl)) {
    parsed.audioUrl = songFallback.pinnedAudioUrl || songFallback.audioUrl;
  }
  if (!parsed.constant && meta.constant) parsed.constant = Number(meta.constant);
  if (!parsed.generator && meta.generator) parsed.generator = meta.generator;
  if (meta.handcrafted) parsed.handcrafted = true;
  if (!parsed.chartComment && meta.chartComment) parsed.chartComment = meta.chartComment;
  if (meta.singCount && !parsed.singCount) parsed.singCount = Number(meta.singCount);
  if (cacheKey) state.chartCache.set(cacheKey, parsed);
  return structuredClone(parsed);
}

async function resolveChartFromOption(song, opt) {
  if (!song || !opt) return null;
  if (opt.kind === 'draft') {
    const draft = loadLocalDraft(song.song_id, { useCache: false });
    if (!draft) return null;
    if (!draft.audioUrl && song.audioUrl) draft.audioUrl = song.audioUrl;
    if (!draft.rowKey && song.row_key) draft.rowKey = song.row_key;
    return draft;
  }
  if (opt.kind === 'community' || opt.kind === 'community-mine') {
    const id = opt.meta?.id;
    if (!id) return null;
    if (state.communityChartCache.has(id)) return structuredClone(state.communityChartCache.get(id));
    const res = await fetch(`${COMMUNITY_API_URL}?id=${encodeURIComponent(id)}`, {
      headers: { 'x-djxsl-visitor': getVisitorId() },
    });
    if (!res.ok) throw new Error(`社区谱读取失败：HTTP ${res.status}`);
    const data = await res.json();
    if (!data?.chart) throw new Error('社区谱数据缺失');
    const c = normalizeChart(data.chart);
    if (!c.audioUrl && song.audioUrl) c.audioUrl = song.audioUrl;
    if (!c.rowKey && song.row_key) c.rowKey = song.row_key;
    c.isCommunity = true;
    state.communityChartCache.set(id, c);
    return structuredClone(c);
  }
  return fetchBuiltinChart(opt.meta, song);
}

function getBestScoreForSong(song) {
  if (!song) return null;
  const key = canonicalSongKeyOf(song);
  return (key && djxslArchiveStore.getBestSongScore(key)) || djxslArchiveStore.getBestSongScore(song.song_id) || null;
}

function getScoreForOption(song, opt) {
  if (!song || !opt) return null;
  const key = canonicalSongKeyOf(song);
  let records = key ? djxslArchiveStore.getSongScores(key) : [];
  if (!records.length) records = djxslArchiveStore.getSongScores(song.song_id);
  const mode = String(opt.mode || '4B').toUpperCase();
  const diff = String(opt.difficulty || 'NORMAL').toUpperCase();
  return records.find(
    (r) => String(r.mode || '').toUpperCase() === mode && String(r.difficulty || '').toUpperCase() === diff
  ) || null;
}

function isSongFav(song) {
  return Boolean(song && djxslArchiveStore.isSongFavorited(song));
}

function getCurrentDanProfile() {
  try {
    const p = djxslArchiveStore.getDanProfile();
    if (p && typeof p === 'object') {
      const rp = Number(p.danRp) || 0;
      return { ...p, danRp: rp, danTier: p.danTier || getDanTier(rp) };
    }
  } catch {}
  return {
    danRp: 0,
    peakDanRp: 0,
    rankedPlays: 0,
    rankedWins: 0,
    totalPlayCount: 0,
    danTier: getDanTier(0),
  };
}

/* ========== 视图切换与顶栏 ========== */
function stopPreviewAudio() {
  state.previewPlayingUrl = '';
  preloader.stopPreview({ fadeMs: 140 });
  els.previewVinyl?.classList.remove('is-playing');
  if (els.previewAudioBtn) {
    els.previewAudioBtn.classList.remove('is-playing');
    els.previewAudioBtn.textContent = '🔊 试听片段';
  }
}

function isMobilePortraitLocked() {
  if (!IS_MOBILE_PLATFORM) return false;
  return window.innerWidth <= window.innerHeight;
}

function updateLandscapeGate() {
  if (!els.mobilePortraitGate) return;
  const locked = isMobilePortraitLocked();
  if (locked) {
    els.mobilePortraitGate.hidden = false;
    document.body.classList.add('is-portrait-locked');
    stopPreviewAudio();
    if (engine.running && !engine.paused) {
      engine.togglePause();
    }
  } else {
    const wasLocked = document.body.classList.contains('is-portrait-locked');
    els.mobilePortraitGate.hidden = true;
    document.body.classList.remove('is-portrait-locked');
    if (wasLocked) {
      engine.renderFrame();
      requestAnimationFrame(() => engine.renderFrame());
      setupListIntersectionObserver();
    }
  }
}

function updatePcPauseOverlay(show) {
  if (IS_MOBILE_PLATFORM || !els.pcPauseOverlay) return;
  if (show) {
    const { score, rate, grade } = engine.computeMetrics();
    const cur = formatTimeMs(Math.max(0, engine.currentSongMs)).slice(0, 5);
    const total = formatTimeMs(engine.chart?.durationMs || 0).slice(0, 5);
    els.pcPauseMeta.textContent = `${state.activeChart?.displaySongName || ''} · ${cur} / ${total} · ${String(score).padStart(7, '0')} (${rate.toFixed(2)}% · ${grade})`;
    els.pcPauseOverlay.hidden = false;
  } else {
    els.pcPauseOverlay.hidden = true;
  }
}

function switchView(name) {
  state.view = name;
  document.body.dataset.view = name;
  document.body.classList.toggle('in-play-view', name === 'play');
  const mobTrainerBtn = document.getElementById('trainerMobOpenDrawerBtn');
  if (mobTrainerBtn) {
    mobTrainerBtn.hidden = !(IS_MOBILE_PLATFORM && name === 'trainer');
  }
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === name);
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `view-${name}`);
  });
  if (els.mobilePlayHud) {
    els.mobilePlayHud.hidden = !(IS_MOBILE_PLATFORM && name === 'play');
  }
  if (els.mobilePauseSheet) {
    els.mobilePauseSheet.hidden = true;
  }
  updatePcPauseOverlay(false);
  if (name !== 'trainer') trainerView.deactivate();
  if (name === 'play') {
    stopThemePreviewLoop();
    stopPreviewAudio();
    editor.stop();
    engine.renderFrame();
  } else if (name === 'editor') {
    stopThemePreviewLoop();
    stopPreviewAudio();
    engine.stop();
    editor.render();
  } else if (name === 'rank') {
    stopThemePreviewLoop();
    stopPreviewAudio();
    engine.stop();
    editor.stop();
    renderRankView();
  } else if (name === 'theme') {
    stopPreviewAudio();
    engine.stop();
    editor.stop();
    renderThemeStudioCards();
    syncThemeStudioUi();
    startThemePreviewLoop();
  } else if (name === 'trainer') {
    stopThemePreviewLoop();
    stopPreviewAudio();
    engine.stop();
    editor.stop();
    trainerView.activate();
  } else {
    stopThemePreviewLoop();
    engine.stop();
    editor.stop();
  }
  updateLandscapeGate();
}

function syncActiveHeader() {
  const c = state.activeChart;
  if (!c) {
    els.activeSongPill.textContent = '未选择谱面';
    els.startSongTitle.textContent = '未选择曲目';
    els.startSongMeta.textContent = '请先在选曲大厅选择可打歌曲目';
    els.pcHudSong.textContent = '未选择曲目';
    els.pcHudMeta.textContent = '—';
    return;
  }
  const constStr = Number(c.constant) > 0 ? ` · 定数 ${Number(c.constant).toFixed(1)}` : '';
  els.activeSongPill.textContent = `${c.displaySongName} · ${c.mode} ${c.difficulty}`;
  els.startSongTitle.textContent = c.displaySongName;
  const cnt = countNoteTypes(c.notes);
  els.startSongMeta.textContent =
    `${c.artist || '未知歌手'} · ${c.mode} ${c.difficulty} Lv.${c.level}${constStr} · BPM ${c.bpm} · ${cnt.total} 物量`;
  els.pcHudSong.textContent = c.displaySongName;
  els.pcHudMeta.textContent = `${c.mode} ${c.difficulty} Lv.${c.level}${constStr} · BPM ${c.bpm}`;
  if (els.mobileHudSong) {
    els.mobileHudSong.textContent = c.displaySongName;
    els.mobileHudMeta.textContent = `${c.mode} ${c.difficulty} Lv.${c.level}${constStr}`;
  }
}

function updateDanStatusPill() {
  const profile = getCurrentDanProfile();
  const tier = profile.danTier || getDanTier(profile.danRp);
  els.danStatusDot.style.background = tier.color;
  els.danStatusText.textContent = `${tier.title} · ${profile.danRp} RP`;
  els.danStatusBtn.title = `当前段位 ${tier.title}（${profile.danRp} RP），点击查看排行与段位生涯`;
}

function updateArchiveStatusUi() {
  const name = djxslArchiveStore.getActiveArchiveName();
  const btn = els.archiveStatusBtn;
  if (name) {
    btn.classList.remove('is-unbound');
    btn.classList.add('is-bound');
    btn.textContent = `📁 存档：${name}`;
    btn.title = `当前已绑定存档「${name}」，点击管理或同步`;
  } else {
    btn.classList.remove('is-bound');
    btn.classList.add('is-unbound');
    btn.textContent = '⚠ 未绑定存档 · 点击设置';
    btn.title = '尚未绑定云端存档，点击读取已有或新建存档';
  }

  if (name) {
    const map = djxslArchiveStore.readFavoritesMap();
    const keys = Object.keys(map);
    const favCnt = keys.filter((k) => !k.startsWith('djxsl:')).length;
    const scoreCnt = keys.filter((k) => k.startsWith('djxsl:score:')).length;
    els.archiveCurrentBanner.hidden = false;
    els.archiveCurrentName.textContent = name;
    els.archiveCurrentMeta.textContent = `中意 ${favCnt} 首 · 音游记录 ${scoreCnt} 条`;
  } else {
    els.archiveCurrentBanner.hidden = true;
  }
  updateDanStatusPill();
}

/* ========== 排位开关与实时资格提示 ========== */
function renderRankedStatusBox(boxEl, textEl, chartOrOpt, isOfficial) {
  if (!boxEl || !textEl) return;
  boxEl.classList.remove('is-warning', 'is-eligible', 'is-disabled');

  if (!state.settings.rankedEnabled) {
    boxEl.classList.add('is-disabled');
    textEl.textContent = '自由练习模式 · 本局不计段位分（正常保存歌曲最高分）';
    return;
  }
  if (!chartOrOpt) {
    textEl.textContent = '选择官方谱面后显示段位计分资格';
    return;
  }
  if (!isOfficial) {
    boxEl.classList.add('is-disabled');
    textEl.textContent = '自制/草稿谱面 · 本局不计段位分';
    return;
  }
  const profile = getCurrentDanProfile();
  const tier = profile.danTier || getDanTier(profile.danRp);
  const elig = checkRankedEligibility({ currentRp: profile.danRp, chart: chartOrOpt });
  if (!elig.eligible && elig.reason === 'too_easy') {
    boxEl.classList.add('is-warning');
    textEl.textContent = `⚠️ 歌曲过于简单（当前 ${tier.title} 需 Lv.${elig.minRequiredLevel}+），本局不计段位分`;
    return;
  }
  if (elig.eligible) {
    boxEl.classList.add('is-eligible');
    textEl.textContent = `✓ ${elig.label}`;
    return;
  }
  textEl.textContent = elig.label || '本局不计段位分';
}

function updateAllRankedBoxes() {
  const previewOpt = getSelectedOptionForPreview();
  renderRankedStatusBox(
    els.previewRankedBox,
    els.previewRankedStatus,
    previewOpt,
    Boolean(previewOpt && previewOpt.kind === 'builtin')
  );
  renderRankedStatusBox(
    els.startRankedBox,
    els.startRankedStatus,
    state.activeChart,
    state.activeChartIsOfficial
  );
}

/* ========== 选曲大厅筛选、排序与无限滚动 ========== */
function aggregateLangsAndTags() {
  const langCount = new Map();
  const tagSet = new Set();
  for (const s of state.eligibleSongs) {
    const lang = String(s.language || '').trim();
    if (lang) langCount.set(lang, (langCount.get(lang) || 0) + 1);
    String(s.type || '')
      .split(/[、,，/／|｜]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => tagSet.add(t));
  }
  const langs = [...langCount.entries()].sort((a, b) => b[1] - a[1]);
  els.langPills.innerHTML = [
    `<button type="button" class="lang-pill${state.activeLang === '' ? ' active' : ''}" data-lang="">全部语种</button>`,
    ...langs.map(
      ([lang, cnt]) =>
        `<button type="button" class="lang-pill${state.activeLang === lang ? ' active' : ''}" data-lang="${esc(lang)}">${esc(lang)} <span>${cnt}</span></button>`
    ),
  ].join('');

  const tags = [...tagSet].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  els.songTagFilter.innerHTML =
    '<option value="">全部曲风</option>' +
    tags.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
  els.songTagFilter.value = state.activeTag;
}

function songMatchesModeFilter(song, modeFilter) {
  if (!modeFilter || modeFilter === 'ALL') return true;
  const builtins = getBuiltinChartsForSong(song);
  if (builtins.some((m) => String(m.mode || '').toUpperCase() === modeFilter)) return true;
  const draft = loadLocalDraft(song.song_id);
  return Boolean(draft && String(draft.mode || '').toUpperCase() === modeFilter);
}

function updateHallTabCounts() {
  let playable = 0;
  let fav = 0;
  let draft = 0;
  const draftIds = new Set(state.communityMine.map((x) => Number(x.songId)));
  for (const s of state.eligibleSongs) {
    const hasBuiltin = getBuiltinChartsForSong(s).length > 0;
    const localDraft = loadLocalDraft(s.song_id);
    const hasMine = draftIds.has(Number(s.song_id));
    const hasDraft = Boolean(localDraft) || hasMine;
    const hasPlayableDraft = isDraftPlayable(localDraft);
    if (hasBuiltin || hasPlayableDraft) playable++;
    if (hasDraft) draft++;
    if (isSongFav(s)) fav++;
  }
  els.tabCountAll.textContent = String(state.eligibleSongs.length);
  els.tabCountPlayable.textContent = String(playable);
  els.tabCountFavorite.textContent = String(fav);
  els.tabCountDraft.textContent = String(draft);
}

function computeFilteredSongs() {
  const q = state.searchQuery.trim().toLowerCase();
  const tab = state.activeTab;
  const modeFilter = state.activeModeFilter;
  const lang = state.activeLang;
  const tag = state.activeTag;

  const list = state.eligibleSongs.filter((s) => {
    const hasBuiltin = getBuiltinChartsForSong(s).length > 0;
    const localDraft = loadLocalDraft(s.song_id);
    const hasMine = state.communityMine.some((x) => Number(x.songId) === Number(s.song_id));
    const hasDraft = Boolean(localDraft) || hasMine;
    const hasPlayableDraft = isDraftPlayable(localDraft);
    if (tab === 'playable' && !hasBuiltin && !hasPlayableDraft) return false;
    if (tab === 'favorite' && !isSongFav(s)) return false;
    if (tab === 'draft' && !hasDraft) return false;
    if (!songMatchesModeFilter(s, modeFilter)) return false;
    if (lang && String(s.language || '').trim() !== lang) return false;
    if (tag && !String(s.type || '').includes(tag)) return false;
    if (!q) return true;
    return `${s.song_name} ${s.display_song_name} ${s.artist} ${s.type} ${s.language}`.toLowerCase().includes(q);
  });

  const sortBy = state.sortBy;
  list.sort((a, b) => {
    if (sortBy === 'singCount') {
      const ca = Number(a.sing_count || a.singCount || 1);
      const cb = Number(b.sing_count || b.singCount || 1);
      return cb - ca || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
    }
    if (sortBy === 'recent') {
      return String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
    }
    if (sortBy === 'title') {
      return String(a.display_song_name || a.song_name).localeCompare(String(b.display_song_name || b.song_name), 'zh-CN');
    }
    if (sortBy === 'score') {
      const sa = getBestScoreForSong(a)?.bestScore || 0;
      const sb = getBestScoreForSong(b)?.bestScore || 0;
      return sb - sa || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
    }
    if (sortBy === 'duration') {
      return (Number(a.estimatedDurationMs) || 0) - (Number(b.estimatedDurationMs) || 0);
    }
    const pa = getBuiltinChartsForSong(a).length > 0
      ? (getBuiltinChartsForSong(a).some((m) => m.handcrafted) ? 3 : 2)
      : isDraftPlayable(loadLocalDraft(a.song_id)) ? 1 : 0;
    const pb = getBuiltinChartsForSong(b).length > 0
      ? (getBuiltinChartsForSong(b).some((m) => m.handcrafted) ? 3 : 2)
      : isDraftPlayable(loadLocalDraft(b.song_id)) ? 1 : 0;
    return pb - pa || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
  });

  state.filteredSongs = list;
}

function buildSongRowHtml(s) {
  const builtins = getBuiltinChartsForSong(s);
  const filteredBuiltins = state.activeModeFilter === 'ALL'
    ? builtins
    : builtins.filter((m) => String(m.mode || '').toUpperCase() === state.activeModeFilter);
  const displayBuiltins = filteredBuiltins.length ? filteredBuiltins : builtins;
  const draft = loadLocalDraft(s.song_id);
  const hasBuiltin = builtins.length > 0;
  const hasDraft = Boolean(draft);
  const hasSc = builtins.some((m) => String(m.difficulty || '').toUpperCase() === 'SC' || m.handcrafted);
  const isSelected = Number(s.song_id) === Number(state.selectedSongId);
  const fav = isSongFav(s);
  const best = getBestScoreForSong(s);
  const lamp = best ? formatLampShort(best.clearStatus) : null;

  const badges = [];
  if (displayBuiltins.length) {
    const shown = displayBuiltins.slice(0, 3);
    for (const ch of shown) {
      badges.push(`<span class="diff-chip ${getDiffCssClass(ch.difficulty)}">${esc(formatDiffShort(ch.mode, ch.difficulty, ch.level))}</span>`);
    }
    if (displayBuiltins.length > shown.length) {
      badges.push(`<span class="diff-chip">+${displayBuiltins.length - shown.length}</span>`);
    }
  }
  if (hasDraft) {
    badges.push('<span class="diff-chip is-draft">草稿</span>');
  }
  if (best && best.bestGrade) {
    badges.push(`<span class="grade-chip grade-${esc(best.bestGrade)}">${esc(best.bestGrade)}</span>`);
  }
  if (lamp) {
    badges.push(`<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>`);
  }
  badges.push(`<span class="duration-chip">${formatTimeMs(s.estimatedDurationMs).slice(0, 5)}</span>`);

  const classes = ['song-row'];
  if (hasBuiltin || isDraftPlayable(draft)) classes.push('has-chart');
  if (hasBuiltin) classes.push('has-builtin');
  if (hasSc) classes.push('has-sc');
  if (hasDraft) classes.push('has-draft');
  if (isSelected) classes.push('selected');

  // 手机端极简曲目卡：只保留歌名（收藏♥）与全部难度列表，释放纵向空间
  if (IS_MOBILE_PLATFORM) {
    const mobileBadges = displayBuiltins.length
      ? displayBuiltins.map((ch) => `<span class="diff-chip ${getDiffCssClass(ch.difficulty)}">${esc(formatDiffMobileCompact(ch.difficulty, ch.level))}</span>`)
      : ['<span class="diff-chip is-empty">暂无谱面</span>'];
    return `
      <button type="button" class="${classes.join(' ')}" role="option" aria-selected="${isSelected ? 'true' : 'false'}" data-song-id="${s.song_id}">
        <div class="song-row-main">
          <div class="song-row-title-line">
            <span class="song-row-title">${esc(s.display_song_name || s.song_name)}</span>
            ${fav ? '<span class="song-row-fav" title="中意收藏">♥</span>' : ''}
          </div>
        </div>
        <div class="song-row-badges">${mobileBadges.join('')}</div>
      </button>
    `;
  }

  const metaParts = [s.artist || '歌手未填写', s.last_sing_at || ''].filter(Boolean);
  const langChip = s.language
    ? `<span class="lang-badge ${getLangBadgeClass(s.language)}">${esc(s.language)}</span>`
    : '';

  const singCnt = Number(s.sing_count || s.singCount || 1);
  const singBadge = singCnt >= 2
    ? `<span class="sing-count-badge${singCnt >= 4 ? ' is-high' : ''}" title="小松绿累计演唱 ${singCnt} 次">🎤 唱过 ${singCnt} 次</span>`
    : '';

  return `
    <button type="button" class="${classes.join(' ')}" role="option" aria-selected="${isSelected ? 'true' : 'false'}" data-song-id="${s.song_id}">
      <div class="song-row-main">
        <div class="song-row-title-line">
          <span class="song-row-title">${esc(s.display_song_name || s.song_name)}</span>
          ${singBadge}
          ${hasSc ? '<span class="song-row-sc-mark" title="含特制手写 SC 谱面">✦ SC</span>' : ''}
          ${fav ? '<span class="song-row-fav" title="中意收藏">♥</span>' : ''}
        </div>
        <div class="song-row-sub">${langChip}<span>${esc(metaParts.join(' · '))}</span></div>
      </div>
      <div class="song-row-badges">${badges.join('')}</div>
    </button>
  `;
}

function renderSongList({ resetVisible = true } = {}) {
  updateHallTabCounts();
  computeFilteredSongs();
  if (resetVisible) state.visibleCount = PAGE_SIZE;

  const r = state.rejected;
  els.filterSummary.innerHTML =
    `主站 <strong>${state.totalSongs}</strong> 首 → 合规 <strong>${state.eligibleSongs.length}</strong> 首 · 当前匹配 <strong>${state.filteredSongs.length}</strong> 首` +
    `（共 <strong>${state.manifest.charts.length}</strong> 张官方谱面）`;

  if (!state.filteredSongs.length) {
    els.songList.innerHTML = '<div class="list-empty">没有符合当前筛选条件的曲目，试试切换分类、模式或清空搜索词。</div>';
    els.listProgressText.textContent = '0 / 0';
    els.loadMoreSongsBtn.hidden = true;
    return;
  }

  const slice = state.filteredSongs.slice(0, state.visibleCount);
  els.songList.innerHTML = slice.map(buildSongRowHtml).join('');
  updateListFooter();
}

function appendMoreSongs() {
  if (state.visibleCount >= state.filteredSongs.length) return;
  const prev = state.visibleCount;
  const next = Math.min(state.filteredSongs.length, prev + PAGE_SIZE);
  const chunk = state.filteredSongs.slice(prev, next).map(buildSongRowHtml).join('');
  els.songList.insertAdjacentHTML('beforeend', chunk);
  state.visibleCount = next;
  updateListFooter();
}

function updateListFooter() {
  const shown = Math.min(state.visibleCount, state.filteredSongs.length);
  const total = state.filteredSongs.length;
  els.listProgressText.textContent = `已显示 ${shown} / ${total} 首`;
  els.loadMoreSongsBtn.hidden = shown >= total;
  if (shown < total) {
    els.loadMoreSongsBtn.textContent = `加载更多（剩余 ${total - shown} 首）`;
  }
}

function setupListIntersectionObserver() {
  if (state.listObserver) {
    state.listObserver.disconnect();
    state.listObserver = null;
  }
  if (typeof IntersectionObserver !== 'function') return;
  const root = window.innerWidth <= 980 ? null : els.hallListPane;
  state.listObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && state.view === 'select') {
        appendMoreSongs();
      }
    },
    { root, rootMargin: '160px 0px', threshold: 0.01 }
  );
  state.listObserver.observe(els.listSentinel);
}

/* ========== 右侧常驻舞台预览台 ========== */
function renderNpsSvg(chart) {
  if (!chart || !Array.isArray(chart.notes) || !chart.notes.length) {
    els.npsSvg.setAttribute('hidden', '');
    els.npsEmptyHint.hidden = false;
    els.npsEmptyHint.textContent = '当前谱面暂无音符';
    els.previewNpsSummary.textContent = 'avg 0.00 / peak 0.00';
    return;
  }
  const density = computeChartDensity(chart, 36);
  const bins = density.bins;
  const maxVal = Math.max(1, density.peakNps * 1.12);
  const w = 360;
  const h = 88;
  const padY = 8;
  const usableH = h - padY * 2;
  const stepX = w / Math.max(1, bins.length - 1);

  const pts = bins.map((v, i) => [i * stepX, h - padY - (v / maxVal) * usableH]);
  const linePath = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${w},${h} L0,${h} Z`;
  const peakIdx = bins.indexOf(density.peakNps);
  const [px, py] = pts[peakIdx >= 0 ? peakIdx : 0];

  els.npsSvg.innerHTML = `
    <defs>
      <linearGradient id="npsAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#8a9a4e" stop-opacity="0.42"/>
        <stop offset="68%" stop-color="#b6d164" stop-opacity="0.16"/>
        <stop offset="100%" stop-color="#f4f6e8" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <line x1="0" y1="${(h - padY - (density.avgNps / maxVal) * usableH).toFixed(1)}" x2="${w}" y2="${(h - padY - (density.avgNps / maxVal) * usableH).toFixed(1)}" stroke="rgba(184, 125, 20, 0.55)" stroke-dasharray="4 4" stroke-width="1.2"/>
    <path d="${areaPath}" fill="url(#npsAreaGrad)"/>
    <path d="${linePath}" fill="none" stroke="#6f7d3d" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.6" fill="#d47628" stroke="#ffffff" stroke-width="1.5"/>
  `;
  els.npsSvg.removeAttribute('hidden');
  els.npsEmptyHint.hidden = true;
  els.previewNpsSummary.textContent = `avg ${density.avgNps.toFixed(2)} / peak ${density.peakNps.toFixed(2)}`;
}

function renderRatioBar(counts) {
  const taps = Number(counts?.taps) || 0;
  const holds = Number(counts?.holds) || 0;
  const sides = Number(counts?.sides) || 0;
  const sideHolds = Number(counts?.sideHolds) || 0;
  const catches = Number(counts?.catches) || 0;
  const criticals = Number(counts?.criticals) || 0;
  const total = taps + holds + sides + sideHolds + catches + criticals;
  if (!total) {
    els.previewRatioWrap.hidden = true;
    return;
  }
  els.previewRatioWrap.hidden = false;
  els.ratioTap.style.width = `${(taps / total) * 100}%`;
  els.ratioHold.style.width = `${(holds / total) * 100}%`;
  els.ratioSide.style.width = `${(sides / total) * 100}%`;
  els.ratioSideHold.style.width = `${(sideHolds / total) * 100}%`;
  els.ratioCatch.style.width = `${(catches / total) * 100}%`;
  els.ratioCritical.style.width = `${(criticals / total) * 100}%`;

  const legend = [
    taps > 0 ? `<span style="color:var(--tap-blue)">Tap ${taps}</span>` : '',
    holds > 0 ? `<span style="color:var(--hold-color)">Hold ${holds}</span>` : '',
    sides > 0 ? `<span style="color:var(--side-color)">侧轨 ${sides}</span>` : '',
    sideHolds > 0 ? `<span style="color:#b87d14">飞翼长按 ${sideHolds}</span>` : '',
    catches > 0 ? `<span style="color:#0a8d62">滑键 ${catches}</span>` : '',
    criticals > 0 ? `<span style="color:#b85f04">重音 ${criticals}</span>` : '',
  ].filter(Boolean);
  els.ratioLegend.innerHTML = legend.join('');
}

const PREVIEW_RANK_CACHE_TTL_MS = 30000;

function formatGradeOrbClass(grade) {
  const g = String(grade || '').toUpperCase();
  if (g === 'S' || g === 'A' || g === 'B' || g === 'C') return `has-grade grade-${g}`;
  return '';
}

function renderBestScoreCard(song, opt) {
  const archiveName = djxslArchiveStore.getActiveArchiveName();
  const rec = opt ? getScoreForOption(song, opt) : getBestScoreForSong(song);

  els.previewArchiveTag.textContent = archiveName ? `存档：${archiveName}` : '未绑定存档';
  els.previewBindArchiveBtn.hidden = Boolean(archiveName);

  if (rec) {
    els.bestGradeOrb.textContent = rec.bestGrade || '—';
    els.bestGradeOrb.className = `score-grade-orb ${formatGradeOrbClass(rec.bestGrade)}`.trim();
    els.bestScoreNum.textContent = String(rec.bestScore || 0).padStart(7, '0');
    els.bestRateText.textContent = `RATE ${(Number(rec.bestRate) || 0).toFixed(2)}%`;
    els.bestPlayCount.textContent = `${rec.playCount || 0} 次`;
    if (rec.clearStatus === 'PERFECT PLAY') {
      els.bestLampBadge.textContent = 'PERFECT PLAY';
      els.bestLampBadge.className = 'lamp-badge lamp-pp';
    } else if (rec.clearStatus === 'MAX COMBO') {
      els.bestLampBadge.textContent = 'MAX COMBO';
      els.bestLampBadge.className = 'lamp-badge lamp-mc';
    } else if (rec.clearStatus === 'CLEAR') {
      els.bestLampBadge.textContent = 'CLEAR';
      els.bestLampBadge.className = 'lamp-badge lamp-clear';
    } else {
      els.bestLampBadge.textContent = '已游玩';
      els.bestLampBadge.className = 'lamp-badge lamp-none';
    }
  } else {
    els.bestGradeOrb.textContent = '—';
    els.bestGradeOrb.className = 'score-grade-orb';
    els.bestScoreNum.textContent = '0000000';
    els.bestRateText.textContent = 'RATE —';
    els.bestLampBadge.textContent = '未游玩';
    els.bestLampBadge.className = 'lamp-badge lamp-none';
    els.bestPlayCount.textContent = '0 次';
  }
}

function buildPreviewRankRowHtml(entry, { extra = false } = {}) {
  const rank = Number(entry.rank) || 0;
  const posCls = rank >= 1 && rank <= 3 ? `preview-lb-pos top-${rank}` : 'preview-lb-pos';
  const rowCls = ['preview-lb-row'];
  if (entry.isSelf) rowCls.push('is-self');
  if (extra) rowCls.push('is-self-extra');
  const lamp = formatLampShort(entry.clearStatus);
  const grade = String(entry.bestGrade || '').toUpperCase();
  const scoreStr = String(entry.bestScore || 0).padStart(7, '0');
  const rateStr = `${(Number(entry.bestRate) || 0).toFixed(2)}%`;
  return `
    <div class="${rowCls.join(' ')}" role="listitem">
      <span class="${posCls}">#${rank}</span>
      <div class="preview-lb-player">
        <span class="preview-lb-name" title="${esc(entry.archiveName)}">${esc(entry.archiveName)}</span>
        ${entry.isSelf ? '<span class="preview-lb-self-tag">我</span>' : ''}
      </div>
      <div class="preview-lb-badges">
        ${grade ? `<span class="grade-chip grade-${esc(grade)}">${esc(grade)}</span>` : ''}
        ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}
      </div>
      <div class="preview-lb-score">
        <strong>${scoreStr}</strong>
        <span>${rateStr}</span>
      </div>
    </div>`;
}

function applyPreviewRankData(data, localRec) {
  const total = Number(data?.total) || (Array.isArray(data?.entries) ? data.entries.length : 0);
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  const top5 = entries.slice(0, 5);
  const selfRank = Number(data?.selfRank) || 0;
  const selfEntry = data?.selfEntry || null;

  if (selfRank > 0) {
    els.previewSelfRankPill.classList.add('is-ranked');
    els.previewSelfRankValue.textContent = `#${selfRank}`;
    els.previewSelfRankSub.textContent = total > 0 ? `/ ${total} 人` : '已上榜';
  } else if (!data?.ok && !entries.length) {
    els.previewSelfRankPill.classList.remove('is-ranked');
    els.previewSelfRankValue.textContent = '离线';
    els.previewSelfRankSub.textContent = localRec ? '仅本地成绩' : '暂不可用';
  } else {
    els.previewSelfRankPill.classList.remove('is-ranked');
    els.previewSelfRankValue.textContent = '未上榜';
    els.previewSelfRankSub.textContent = localRec ? '待同步榜单' : (total > 0 ? `共 ${total} 人` : '虚位以待');
  }

  if (!data?.ok && !entries.length) {
    els.previewTop5Meta.textContent = '离线预览';
    els.previewTop5List.innerHTML = '<div class="preview-lb-empty">当前无法连接单曲排行（离线或本地预览环境），本地成绩已保留。</div>';
    return;
  }

  if (!top5.length) {
    els.previewTop5Meta.textContent = '0 人上榜';
    els.previewTop5List.innerHTML = '<div class="preview-lb-empty">暂无世界排行记录，来打下首个 #1 吧！</div>';
    return;
  }

  els.previewTop5Meta.textContent = total > 0 ? `共 ${total} 人` : `前 ${top5.length} 名`;
  const rowsHtml = top5.map((entry) => buildPreviewRankRowHtml(entry));
  if (selfRank > 5 && selfEntry) {
    rowsHtml.push(buildPreviewRankRowHtml({ ...selfEntry, rank: selfRank, isSelf: true }, { extra: true }));
  }
  els.previewTop5List.innerHTML = rowsHtml.join('');
}

async function renderPreviewLeaderboard(song, opt, { force = false } = {}) {
  const token = ++state.previewRankToken;
  const localRec = opt ? getScoreForOption(song, opt) : null;

  if (!opt || opt.kind !== 'builtin' || !opt.id) {
    els.previewOpenRankBtn.hidden = true;
    els.previewSelfRankPill.classList.remove('is-ranked');
    els.previewSelfRankValue.textContent = '—';
    els.previewSelfRankSub.textContent = opt?.kind === 'draft' ? '本地草稿' : '暂无谱面';
    els.previewTop5Meta.textContent = '不计入榜单';
    els.previewTop5List.innerHTML = opt?.kind === 'draft'
      ? '<div class="preview-lb-empty">本地草稿谱面不参与世界排行榜，切换官方谱面可查看 TOP 5。</div>'
      : '<div class="preview-lb-empty">选择官方谱面后显示 TOP 5 榜单与你的排名。</div>';
    return;
  }

  els.previewOpenRankBtn.hidden = false;
  const cacheKey = `${PLATFORM}:${opt.id}`;
  const cached = !force ? state.previewRankCache.get(cacheKey) : null;
  if (cached && (Date.now() - cached.fetchedAt) < PREVIEW_RANK_CACHE_TTL_MS) {
    applyPreviewRankData(cached.data, localRec);
    return;
  }

  els.previewSelfRankPill.classList.remove('is-ranked');
  els.previewSelfRankValue.textContent = '—';
  els.previewSelfRankSub.textContent = '加载中';
  els.previewTop5Meta.textContent = '获取中…';
  els.previewTop5List.innerHTML = '<div class="preview-lb-skeleton" aria-hidden="true"></div><div class="preview-lb-skeleton" aria-hidden="true"></div><div class="preview-lb-skeleton" aria-hidden="true"></div>';

  const data = await djxslArchiveStore.fetchSongLeaderboard(opt.id, { limit: 5 });
  if (token !== state.previewRankToken) return;
  if (data.ok) {
    state.previewRankCache.set(cacheKey, { data, fetchedAt: Date.now() });
  }
  applyPreviewRankData(data, localRec);
}

async function selectSong(songId, { preferredChartId = '', scrollIntoView = false } = {}) {
  const song = state.songById.get(Number(songId));
  if (!song) return;
  const changedSong = Number(state.selectedSongId) !== Number(song.song_id);
  if (changedSong) stopPreviewAudio();

  state.selectedSongId = Number(song.song_id);

  els.songList.querySelectorAll('.song-row').forEach((row) => {
    const sel = Number(row.dataset.songId) === state.selectedSongId;
    row.classList.toggle('selected', sel);
    row.setAttribute('aria-selected', sel ? 'true' : 'false');
    if (sel && scrollIntoView) {
      row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });

  const options = getChartOptionsForSong(song);
  let chosen = null;
  if (preferredChartId) {
    chosen = options.find((o) => o.id === preferredChartId) || null;
  }
  if (!chosen && !changedSong && state.selectedOptionId) {
    chosen = options.find((o) => o.id === state.selectedOptionId) || null;
  }
  if (!chosen && state.activeModeFilter !== 'ALL') {
    chosen = options.find((o) => String(o.mode || '').toUpperCase() === state.activeModeFilter) || null;
  }
  if (!chosen && options.length) {
    chosen = options[0];
  }
  state.selectedOptionId = chosen?.id || '';

  els.previewSongTitle.textContent = song.display_song_name || song.song_name;
  els.previewSongArtist.textContent = `${song.artist || '歌手未填写'}${song.last_sing_at ? ` · 演唱 ${song.last_sing_at}` : ''}`;
  els.previewVinylLang.textContent = song.language || '歌曲';
  els.previewFavBadge.hidden = !isSongFav(song);
  els.previewAudioBtn.disabled = !song.audioUrl;

  const tagParts = String(song.type || '')
    .split(/[、,，/／|｜]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const singCnt = Number(song.sing_count || song.singCount || 1);
  els.previewSongTags.innerHTML = [
    singCnt >= 2 ? `<span class="sing-count-badge${singCnt >= 4 ? ' is-high' : ''}">🎤 唱过 ${singCnt} 次</span>` : '',
    song.language ? `<span class="lang-badge ${getLangBadgeClass(song.language)}">${esc(song.language)}</span>` : '',
    ...tagParts.map((t) => `<span class="tag-pill">${esc(t)}</span>`),
    `<span class="tag-pill">约 ${formatTimeMs(song.estimatedDurationMs).slice(0, 5)}</span>`,
  ].filter(Boolean).join('');

  const hasBuiltin = options.some((o) => o.kind === 'builtin');
  const hasPlayableDraft = options.some((o) => o.kind === 'draft' && o.noteCount > 0);
  const hasAnyDraft = options.some((o) => o.kind === 'draft');
  if (hasBuiltin) {
    els.previewStatusBadge.textContent = '官方谱面可玩';
    els.previewStatusBadge.className = 'status-badge is-ready';
  } else if (hasPlayableDraft) {
    els.previewStatusBadge.textContent = '本地草稿可玩';
    els.previewStatusBadge.className = 'status-badge is-draft';
  } else if (hasAnyDraft) {
    els.previewStatusBadge.textContent = '空草稿（待编谱）';
    els.previewStatusBadge.className = 'status-badge';
  } else {
    els.previewStatusBadge.textContent = '尚未制谱';
    els.previewStatusBadge.className = 'status-badge';
  }

  els.previewHandcraftedBadge.hidden = !(chosen && chosen.handcrafted);

  const isChosenPlayable = Boolean(chosen && (chosen.kind === 'builtin' || chosen.noteCount > 0));
  els.previewPlayBtn.disabled = !isChosenPlayable;
  const editText = chosen ? '🛠️ 编辑谱面' : '🛠️ 新建谱面';
  els.previewEditBtn.textContent = editText;
  els.mobileEditChartBtn.textContent = editText;
  if (changedSong && (IS_MOBILE_PLATFORM || window.matchMedia?.('(max-height: 540px) and (orientation: landscape)')?.matches)) {
    try {
      els.hallPreviewPane.scrollTo({ top: 0, behavior: 'instant' });
    } catch {
      els.hallPreviewPane.scrollTop = 0;
    }
  }

  els.previewChartHint.textContent = options.length ? `${options.length} 个可用谱面` : '暂无谱面';
  if (options.length) {
    els.previewChartPills.innerHTML = options.map((opt) => {
      const isAct = opt.id === state.selectedOptionId;
      const cls = ['chart-pill'];
      if (opt.kind === 'draft') cls.push('is-draft');
      else cls.push(getDiffCssClass(opt.difficulty));
      if (isAct) cls.push('active');
      const star = opt.handcrafted ? '✦ ' : '';
      return `<button type="button" class="${cls.join(' ')}" data-opt-id="${esc(opt.id)}">${star}${esc(opt.label)}</button>`;
    }).join('');
  } else {
    els.previewChartPills.innerHTML = '<span class="chart-pill-empty">此曲尚未收录内置谱面或草稿，点击「新建谱面」开始创作。</span>';
  }

  if (chosen) {
    els.previewChartMetaRow.hidden = false;
    const constVal = Number(chosen.constant || chosen.level || 0);
    els.previewConstChip.textContent = `Lv.${chosen.level} · 定数 ${constVal.toFixed(1)}`;
    els.previewGeneratorChip.textContent = chosen.kind === 'draft'
      ? '本地编辑草稿'
      : formatGeneratorLabel(chosen.generator, chosen.handcrafted);
    if (chosen.chartComment) {
      els.previewChartComment.hidden = false;
      els.previewChartComment.textContent = `谱师寄语：${chosen.chartComment}`;
    } else {
      els.previewChartComment.hidden = true;
    }
  } else {
    els.previewChartMetaRow.hidden = true;
    els.previewChartComment.hidden = true;
  }

  renderBestScoreCard(song, chosen);
  renderPreviewLeaderboard(song, chosen);
  updateAllRankedBoxes();

  if (!chosen) {
    els.previewVinylBpm.textContent = '--';
    els.statBpm.textContent = '—';
    els.statDuration.textContent = formatTimeMs(song.estimatedDurationMs).slice(0, 5);
    els.statNotes.textContent = '0';
    els.statLevel.textContent = '—';
    els.previewRatioWrap.hidden = true;
    els.npsSvg.setAttribute('hidden', '');
    els.npsEmptyHint.hidden = false;
    els.npsEmptyHint.textContent = '当前曲目暂无谱面，可在编辑器中快速新建';
    els.previewNpsSummary.textContent = '—';
    return;
  }

  const constDisplay = Number(chosen.constant || chosen.level || 0).toFixed(1);
  els.previewVinylBpm.textContent = String(Math.round(chosen.bpm));
  els.statBpm.textContent = Number(chosen.bpm).toFixed(1);
  els.statDuration.textContent = formatTimeMs(chosen.durationMs).slice(0, 5);
  els.statNotes.textContent = String(chosen.noteCount);
  els.statLevel.textContent = `Lv.${chosen.level} / ${constDisplay}`;
  renderRatioBar(chosen.counts);

  if (chosen.chart) {
    renderNpsSvg(chosen.chart);
    return;
  }

  const token = ++state.previewLoadToken;
  els.npsSvg.setAttribute('hidden', '');
  els.npsEmptyHint.hidden = false;
  els.npsEmptyHint.textContent = '正在加载谱面密度曲线…';
  els.previewNpsSummary.textContent = '加载中…';

  try {
    const loaded = await resolveChartFromOption(song, chosen);
    if (token !== state.previewLoadToken) return;
    if (loaded) {
      const cnt = countNoteTypes(loaded.notes);
      els.statBpm.textContent = Number(loaded.bpm).toFixed(1);
      els.statDuration.textContent = formatTimeMs(loaded.durationMs).slice(0, 5);
      els.statNotes.textContent = String(cnt.total);
      renderRatioBar(cnt);
      renderNpsSvg(loaded);
    }
  } catch (err) {
    if (token !== state.previewLoadToken) return;
    els.npsEmptyHint.textContent = `加载谱面失败：${err.message || err}`;
  }
}

/* ========== 预缓存进度 UI ========== */
function updatePreloadUi(info) {
  if (!info) return;
  els.preloadBox.hidden = false;
  els.preloadBox.classList.remove('is-ready', 'is-error');
  els.preloadErrorText.hidden = true;
  els.btnRetryPreload.hidden = true;

  const pct = Math.max(0, Math.min(100, Math.round(Number(info.percent) || 0)));
  els.preloadFill.style.width = `${pct}%`;
  els.preloadProgressBar.setAttribute('aria-valuenow', String(pct));

  if (info.phase === 'downloading') {
    els.preloadPhaseText.textContent = '正在全曲预缓存音频…';
    if (info.totalBytes > 0) {
      els.preloadMetaText.textContent = `${pct}% · ${formatBytesMB(info.loadedBytes)} / ${formatBytesMB(info.totalBytes)}`;
    } else {
      els.preloadMetaText.textContent = `${pct}% · ${formatBytesMB(info.loadedBytes)}`;
    }
  } else if (info.phase === 'decoding') {
    els.preloadPhaseText.textContent = '音频解码中，即将进入倒计时…';
    els.preloadMetaText.textContent = `${pct}%`;
  } else if (info.phase === 'ready') {
    els.preloadBox.classList.add('is-ready');
    els.preloadPhaseText.textContent = info.cached ? '已全曲缓存（秒开）' : '预缓存完成，准备开局！';
    els.preloadMetaText.textContent = '100%';
  } else if (info.phase === 'error') {
    els.preloadBox.classList.add('is-error');
    els.preloadPhaseText.textContent = '音频预缓存失败';
    els.preloadMetaText.textContent = '已中止开局';
    els.preloadErrorText.hidden = false;
    els.preloadErrorText.textContent = info.message || '网络异常或音频文件不可用，请重试。';
    els.btnRetryPreload.hidden = false;
    els.btnStartGame.disabled = false;
  }
}

/* ========== 统一开局与存档拦截流程 ========== */
function openArchiveDialog({ fromPlay = false } = {}) {
  els.archiveDialogError.hidden = true;
  els.archiveDialogError.textContent = '';
  els.btnPlayWithoutArchive.hidden = !fromPlay;
  els.archiveDialogSub.textContent = fromPlay
    ? '当前尚未绑定存档。绑定后可保存历史最佳与段位排位，也可直接试玩（不计入云端成绩）。'
    : '绑定存档后，DJ.xsl 游玩成绩与段位档案将与主站「中意收藏」共同云端同步。';
  updateArchiveStatusUi();
  if (!els.archivePromptDialog.open) {
    els.archivePromptDialog.showModal();
  }
}

async function runPlayWithPreload(chart, fromMs = 0, { isOfficial = null } = {}) {
  if (!chart) return;
  if (isMobilePortraitLocked()) {
    updateLandscapeGate();
    showToast('请先将手机横屏后再开始游玩');
    return;
  }
  state.activeChart = chart;
  state.activeChartIsOfficial = isOfficial === null ? isChartOfficialMeta(chart) : Boolean(isOfficial);
  state.lastPlayFromMs = fromMs;
  syncActiveHeader();
  updateAllRankedBoxes();
  switchView('play');

  els.playResultOverlay.hidden = true;
  els.playStartOverlay.hidden = false;
  els.preloadBox.hidden = false;
  els.preloadBox.classList.remove('is-ready', 'is-error');
  els.preloadErrorText.hidden = true;
  els.btnRetryPreload.hidden = true;
  els.btnStartGame.disabled = true;
  els.preloadPhaseText.textContent = '准备全曲预缓存…';
  els.preloadMetaText.textContent = '0%';
  els.preloadFill.style.width = '0%';

  engine.setChart(chart, getPreloadedBufferFor(chart));
  engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: null });
  void loadLyricsForChart(chart);
  const started = await engine.start(fromMs);
  els.btnStartGame.disabled = false;
  if (started) {
    els.playStartOverlay.hidden = true;
  }
}

function requestStartPlay(chart, fromMs = 0, { skipPromptCheck = false, isOfficial = null } = {}) {
  if (!chart) return;
  if (isMobilePortraitLocked()) {
    updateLandscapeGate();
    showToast('请先将手机横屏后再开始游玩');
    return;
  }
  state.activeChart = chart;
  state.activeChartIsOfficial = isOfficial === null ? isChartOfficialMeta(chart) : Boolean(isOfficial);
  syncActiveHeader();
  updateAllRankedBoxes();

  if (!skipPromptCheck && !djxslArchiveStore.hasActiveArchive() && !state.skipArchivePrompt) {
    state.pendingPlayAction = () => runPlayWithPreload(chart, fromMs, { isOfficial: state.activeChartIsOfficial });
    openArchiveDialog({ fromPlay: true });
    return;
  }
  runPlayWithPreload(chart, fromMs, { isOfficial: state.activeChartIsOfficial });
}

async function openSelectedSongIn(targetView, { autoPlay = false, preferredChartId = '' } = {}) {
  const song = state.songById.get(Number(state.selectedSongId));
  if (!song) return;
  const options = getChartOptionsForSong(song);
  const opt =
    (preferredChartId && options.find((o) => o.id === preferredChartId)) ||
    options.find((o) => o.id === state.selectedOptionId) ||
    options[0] ||
    null;

  let chart = null;
  if (opt) {
    try {
      chart = await resolveChartFromOption(song, opt);
    } catch (err) {
      showToast(`谱面加载失败：${err.message || err}`);
      return;
    }
  } else if (targetView === 'editor') {
    chart = createEmptyChart(song, { mode: DEFAULT_MODE, bpm: 128 });
  } else {
    showToast('此曲暂无可用谱面，请先在编辑器创建谱面');
    return;
  }

  if (targetView === 'play' && (!chart || !Array.isArray(chart.notes) || chart.notes.length === 0)) {
    showToast('当前谱面暂无音符，请先在编辑器添加音符');
    return;
  }

  const isOfficial = Boolean(opt && opt.kind === 'builtin');
  state.activeChart = chart;
  state.activeChartOption = opt;
  state.activeChartIsOfficial = isOfficial;
  syncActiveHeader();
  syncEditorInputs(chart);
  updateEditorRestoreBtn(song);
  updateAllRankedBoxes();

  if (targetView === 'editor') {
    switchView('editor');
    await editor.setChart(chart);
  } else if (autoPlay) {
    requestStartPlay(chart, 0, { isOfficial });
  } else {
    switchView('play');
    els.playResultOverlay.hidden = true;
    els.playStartOverlay.hidden = false;
    els.preloadBox.hidden = true;
    els.btnRetryPreload.hidden = true;
    els.btnStartGame.disabled = false;
    engine.setChart(chart, getPreloadedBufferFor(chart));
    void loadLyricsForChart(chart);
    maybeShowPcTutorial();
  }
}

/* ========== 结算与段位排位结算卡 ========== */
function renderResultDanCard(saved) {
  const card = els.resultDanCard;
  const dan = saved?.danUpdate;
  if (!dan) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  card.classList.remove('is-up', 'is-down');
  els.resDanEvent.hidden = true;
  els.resDanEvent.classList.remove('is-demoted');

  const tier = dan.nextTier || saved?.profile?.danTier || getDanTier(saved?.profile?.danRp || 0);
  const rp = Number(dan.nextRp ?? saved?.profile?.danRp ?? 0);
  els.resDanDot.style.background = tier.color;
  els.resDanTitle.textContent = tier.title;
  els.resDanRpValue.textContent = `${rp} RP`;
  els.resDanProgressFill.style.width = `${Math.round((tier.progress || 0) * 100)}%`;
  els.resDanNextText.textContent = tier.nextTitle
    ? `距 ${tier.nextTitle} 还需 ${Math.max(0, tier.nextMinRp - rp)} RP`
    : '已达最高段位！';

  if (dan.applied) {
    const d = Number(dan.deltaRp) || 0;
    if (d > 0) {
      card.classList.add('is-up');
      els.resDanDelta.textContent = `+${d} RP`;
    } else if (d < 0) {
      card.classList.add('is-down');
      els.resDanDelta.textContent = `${d} RP`;
    } else {
      els.resDanDelta.textContent = '±0 RP';
    }
    if (dan.promoted) {
      els.resDanEvent.hidden = false;
      els.resDanEvent.textContent = 'PROMOTED!';
    } else if (dan.demoted) {
      els.resDanEvent.hidden = false;
      els.resDanEvent.classList.add('is-demoted');
      els.resDanEvent.textContent = 'DEMOTED';
    }
  } else {
    els.resDanDelta.textContent = '不计分';
  }

  const notes = [];
  if (dan.label) notes.push(dan.label);
  if (saved.leaderboardSynced) {
    const rankParts = [];
    if (saved.worldRank) rankParts.push(`世界段位第 ${saved.worldRank} 名`);
    if (saved.chartRank) rankParts.push(`本曲榜第 ${saved.chartRank} 名`);
    if (rankParts.length) notes.push(rankParts.join(' · '));
  }
  els.resDanNote.textContent = notes.join(' ｜ ');
}

async function handlePlayFinish(res) {
  els.resultSongTitle.textContent = res.songTitle || '演奏结束';
  els.resultStatusLabel.textContent = res.status;
  els.resultGrade.textContent = res.grade;
  els.resScore.textContent = String(res.score).padStart(7, '0');
  els.resRate.textContent = `${res.rate.toFixed(2)}%`;
  els.resMaxCombo.textContent = String(res.maxCombo);
  const isMobileResult = res.platform === 'mobile' || res.mode === 'M8';
  const judgeRows = isMobileResult
    ? [
      ['PERFECT', res.counts.j100 || 0, 'judge-lbl-perfect'],
      ['GREAT', (res.counts.j90 || 0) + (res.counts.j80 || 0), 'judge-lbl-great'],
      ['GOOD', (res.counts.j70 || 0) + (res.counts.j50 || 0) + (res.counts.j1 || 0), 'judge-lbl-good'],
      ['BAD', res.counts.brk || 0, 'judge-lbl-bad'],
    ]
    : [
      ['MAX 100%', res.counts.j100 || 0, 'judge-lbl-max'],
      ['PERFECT 90%', res.counts.j90 || 0, 'judge-lbl-perfect'],
      ['GREAT 80%', res.counts.j80 || 0, 'judge-lbl-great'],
      ['GREAT 70%', res.counts.j70 || 0, 'judge-lbl-great'],
      ['GOOD 50%', res.counts.j50 || 0, 'judge-lbl-good'],
      ['GOOD 1%', res.counts.j1 || 0, 'judge-lbl-good'],
      ['BAD', res.counts.brk || 0, 'judge-lbl-bad'],
      ['SIDE MISS', res.counts.sideMiss || 0, 'judge-lbl-side'],
    ];
  els.resJudgeGrid.innerHTML = judgeRows
    .map(([k, v, cls]) => `<div><span class="${cls}">${k}</span><span>${v}</span></div>`)
    .join('');

  els.resultNewRecordBadge.hidden = true;
  els.resultSyncBadge.hidden = true;
  els.resultSyncBadge.className = 'sync-status-badge';
  const modText = formatModSummary(res.modifiers || state.settings.modifiers);
  if (els.resultModBadge) {
    els.resultModBadge.hidden = !modText;
    els.resultModBadge.textContent = modText ? `MOD: ${modText}` : '';
  }
  els.resultDanCard.hidden = true;
  const allowOfficialBoard = state.activeChartIsOfficial && !res.isAutoPlay && !res.isRandomMod;
  state.lastFinishedChartId = allowOfficialBoard ? String(state.activeChart?.id || '') : '';
  els.btnResultToChartRank.hidden = !state.lastFinishedChartId;
  els.playResultOverlay.hidden = false;

  if (state.settings.voiceEaster) {
    const vEv = res.status === 'PERFECT PLAY' ? 'perfect' : res.status === 'MAX COMBO' ? 'combo' : 'clear';
    void voiceEaster.trigger(vEv, { volume: Math.max(0.35, state.settings.hitVolume / 100), onCaption: showVoiceCaption });
  }

  if (res.isAutoPlay) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = '演示模式（AutoPlay）· 不保存成绩与段位';
    return;
  }

  if (!res.isFullPlay) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = '片段试玩 · 不计入正式成绩与段位';
    return;
  }

  try {
    const isCommunity = Boolean(state.activeChart?.isCommunity || state.activeChartOption?.kind === 'community' || state.activeChartOption?.kind === 'community-mine');
    const saved = await djxslArchiveStore.recordPlayResult(state.activeChart, res, {
      rankedEnabled: state.settings.rankedEnabled && !res.isRandomMod && !isCommunity,
      isOfficialChart: allowOfficialBoard && !isCommunity,
    });
    if (saved.isNewRecord) {
      els.resultNewRecordBadge.hidden = false;
      if (state.settings.voiceEaster) {
        void voiceEaster.trigger('record', { volume: Math.max(0.4, state.settings.hitVolume / 100), onCaption: showVoiceCaption });
      }
    }
    els.resultSyncBadge.hidden = false;
    if (res.isRandomMod) {
      els.resultSyncBadge.textContent = '随机排轨（Random）· 仅本地记录，不计段位与榜单';
    } else if (isCommunity) {
      els.resultSyncBadge.textContent = '社区自制谱 · 已记录娱乐成绩，不计段位';
    } else if (saved.synced) {
      els.resultSyncBadge.textContent = `已同步至云端存档「${saved.archiveName}」`;
      els.resultSyncBadge.classList.add('is-synced');
    } else if (saved.offline) {
      els.resultSyncBadge.textContent = '离线模式 · 成绩与段位已暂存本地';
      els.resultSyncBadge.classList.add('is-offline');
    } else if (saved.reason === 'no_active_archive') {
      els.resultSyncBadge.textContent = '未绑定存档 · 仅保存本地临时记录';
    }
    renderResultDanCard(saved);
    refreshAfterArchiveChange();
  } catch (err) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = `记录保存异常：${err.message || err}`;
    els.resultSyncBadge.classList.add('is-offline');
  }
}

function refreshAfterArchiveChange() {
  state.previewRankCache.clear();
  updateArchiveStatusUi();
  renderSongList({ resetVisible: false });
  if (state.selectedSongId) selectSong(state.selectedSongId);
  if (state.view === 'rank') renderRankView();
}

/* ========== 视图 4：排行与段位生涯 ========== */
function populateRankChartSelect() {
  const charts = state.manifest.charts;
  els.rankChartSelect.innerHTML = charts.map((c) => {
    const name = c.displaySongName || c.songName;
    const star = c.handcrafted ? '✦ ' : '';
    return `<option value="${esc(c.id)}">${star}${esc(name)} · ${esc(formatDiffShort(c.mode, c.difficulty, c.level))}</option>`;
  }).join('');
  if (!state.rankSelectedChartId && charts.length) {
    state.rankSelectedChartId = String(charts[0].id || '');
  }
  if (state.rankSelectedChartId) {
    els.rankChartSelect.value = state.rankSelectedChartId;
  }
}

function renderDanCareerCard() {
  const profile = getCurrentDanProfile();
  const tier = profile.danTier || getDanTier(profile.danRp);
  const archiveName = djxslArchiveStore.getActiveArchiveName();
  const allScores = djxslArchiveStore.getAllScores();
  const b20 = computeB20SkillSummary(allScores, state.manifest.charts);

  els.careerDanDot.style.background = tier.color;
  els.careerDanGroup.textContent = tier.group.split(' ')[0];
  els.careerDanTitle.textContent = tier.title;
  els.careerDanRp.textContent = `${profile.danRp} RP`;
  els.careerArchiveTag.textContent = archiveName ? `存档：${archiveName}` : '未绑定存档（仅本地）';
  els.careerDanProgressFill.style.width = `${Math.round((tier.progress || 0) * 100)}%`;
  els.careerNextTierText.textContent = tier.nextTitle
    ? `距下一阶「${tier.nextTitle}」还需 ${Math.max(0, tier.nextMinRp - profile.danRp)} RP`
    : '已登顶最高段位「皆传 · 枼绿神域」';
  els.careerMinLevelText.textContent = `当前段位最低计分等级：Lv.${tier.minLevel}+`;

  const rankedPlays = Number(profile.rankedPlays) || 0;
  const rankedWins = Number(profile.rankedWins) || 0;
  const winRate = rankedPlays > 0 ? `${Math.round((rankedWins / rankedPlays) * 100)}%` : '—';
  els.careerPeakRp.textContent = String(profile.peakDanRp || profile.danRp || 0);
  els.careerRankedRecord.textContent = `${rankedPlays} / ${winRate}`;
  els.careerTotalPlays.textContent = String(profile.totalPlayCount || 0);
  els.careerB20Avg.textContent = b20.b20Avg.toFixed(2);
  els.careerB20Sub.textContent = `B20 总和 ${b20.b20Sum.toFixed(2)} · 均准度 ${b20.avgRate.toFixed(2)}% · 点击推荐直达选曲`;

  const recs = recommendChallengeCharts(profile.danRp, state.manifest.charts, allScores, 4);
  if (!recs.length) {
    els.rankRecommendList.innerHTML = '<div class="rank-empty" style="padding:12px;">暂无推荐谱面</div>';
    return;
  }
  els.rankRecommendList.innerHTML = recs.map((c) => `
    <button type="button" class="rec-chart-card" data-rec-song-id="${c.songId}" data-rec-chart-id="${esc(c.id)}">
      <div class="rec-chart-title">${c.handcrafted ? '✦ ' : ''}${esc(c.displaySongName || c.songName)}</div>
      <div class="rec-chart-meta">
        <span class="diff-chip ${getDiffCssClass(c.difficulty)}">${esc(formatDiffShort(c.mode, c.difficulty, c.level))}</span>
        <span>定数 ${Number(c.constant || c.level || 0).toFixed(1)}</span>
      </div>
      <div class="rec-chart-reason">${esc(c.reasonTag || '冲段推荐')}${c.eligibility?.effectiveTargetRate ? ` · 目标 ${c.eligibility.effectiveTargetRate.toFixed(1)}%` : ''}</div>
    </button>
  `).join('');
}

function updateRankToolbarVisibility() {
  const t = state.activeRankTab;
  els.rankChartSelect.hidden = t !== 'chart';
  els.rankScoreModeFilter.hidden = t !== 'personalScore';
  els.rankScoreDiffFilter.hidden = t !== 'personalScore';
  els.rankScoreSortSelect.hidden = t !== 'personalScore';
}

function renderRankNumCell(rank) {
  const cls = rank <= 3 ? `rank-num top-${rank}` : 'rank-num';
  return `<td class="${cls}">#${rank}</td>`;
}

async function renderRankBoard() {
  updateRankToolbarVisibility();
  const tab = state.activeRankTab;
  const token = ++state.rankFetchToken;
  els.rankSelfBanner.hidden = true;

  if (tab === 'world') {
    els.rankTableContainer.innerHTML = '<div class="rank-empty">正在加载世界段位排行榜…</div>';
    const data = await djxslArchiveStore.fetchWorldDanLeaderboard({ limit: 100 });
    if (token !== state.rankFetchToken) return;
    if (data.selfRank && data.selfEntry) {
      els.rankSelfBanner.hidden = false;
      els.rankSelfBanner.innerHTML =
        `<span>我的世界排名：<strong>#${data.selfRank}</strong> / ${data.total}</span>` +
        `<span class="rank-mono">${esc(data.selfEntry.danTitle)} · ${data.selfEntry.danRp} RP（峰值 ${data.selfEntry.peakDanRp || data.selfEntry.danRp}）</span>`;
    }
    if (!data.ok && !data.entries.length) {
      els.rankTableContainer.innerHTML = `<div class="rank-empty">暂时无法连接世界段位榜（${esc(data.error || '离线模式')}），本地段位分已正常保存。</div>`;
      return;
    }
    if (!data.entries.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">世界段位榜暂无记录，完成一局排位来抢占 #1 吧！</div>';
      return;
    }
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>存档名</th><th>段位</th><th>当前 RP</th><th>峰值 RP</th><th>排位局数</th><th>通关谱面</th><th>均准度</th></tr>
        </thead>
        <tbody>
          ${data.entries.map((e) => {
            const tier = getDanTier(e.danRp);
            return `
              <tr class="${e.isSelf ? 'is-self' : ''}">
                ${renderRankNumCell(e.rank)}
                <td><strong>${esc(e.archiveName)}</strong>${e.isSelf ? '<span class="rank-self-tag">我</span>' : ''}</td>
                <td><span style="display:inline-flex;align-items:center;gap:5px;"><span class="dan-dot" style="background:${tier.color}"></span>${esc(e.danTitle || tier.title)}</span></td>
                <td class="rank-mono">${e.danRp}</td>
                <td class="rank-mono" style="color:var(--text-muted)">${e.peakDanRp ?? e.danRp}</td>
                <td class="rank-mono">${e.rankedPlays ?? 0}</td>
                <td class="rank-mono">${e.clearedCharts ?? 0}</td>
                <td class="rank-mono">${(Number(e.avgRate) || 0).toFixed(2)}%</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
    return;
  }

  if (tab === 'chart') {
    const chartId = state.rankSelectedChartId || state.manifest.charts[0]?.id || '';
    state.rankSelectedChartId = chartId;
    if (chartId) els.rankChartSelect.value = chartId;
    els.rankTableContainer.innerHTML = '<div class="rank-empty">正在加载单曲世界排行榜…</div>';
    const data = await djxslArchiveStore.fetchSongLeaderboard(chartId, { limit: 50 });
    if (token !== state.rankFetchToken) return;
    if (data.selfRank || data.selfRecord) {
      els.rankSelfBanner.hidden = false;
      const parts = [];
      if (data.selfRank) parts.push(`本曲世界排名：<strong>#${data.selfRank}</strong> / ${data.total}`);
      if (data.selfRecord) {
        parts.push(`我的本地最佳：<strong>${String(data.selfRecord.bestScore || 0).padStart(7, '0')}</strong>（${(Number(data.selfRecord.bestRate) || 0).toFixed(2)}% · ${esc(data.selfRecord.bestGrade || '—')}）`);
      }
      els.rankSelfBanner.innerHTML = parts.join('<span>·</span>');
    }
    if (!data.ok && !data.entries.length) {
      els.rankTableContainer.innerHTML = `<div class="rank-empty">暂时无法连接单曲排行（${esc(data.error || '离线模式')}）。</div>`;
      return;
    }
    if (!data.entries.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">该谱面暂无世界排行记录，来打下首个记录吧！</div>';
      return;
    }
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>存档名</th><th>最高分</th><th>得分率</th><th>评级 / 灯号</th><th>段位</th><th>更新时间</th></tr>
        </thead>
        <tbody>
          ${data.entries.map((e) => {
            const lamp = formatLampShort(e.clearStatus);
            const tier = getDanTier(e.danRp || 0);
            return `
              <tr class="${e.isSelf ? 'is-self' : ''}">
                ${renderRankNumCell(e.rank)}
                <td><strong>${esc(e.archiveName)}</strong>${e.isSelf ? '<span class="rank-self-tag">我</span>' : ''}</td>
                <td class="rank-mono">${String(e.bestScore || 0).padStart(7, '0')}</td>
                <td class="rank-mono">${(Number(e.bestRate) || 0).toFixed(2)}%</td>
                <td>${e.bestGrade ? `<span class="grade-chip grade-${esc(e.bestGrade)}">${esc(e.bestGrade)}</span>` : '—'} ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}</td>
                <td><span style="display:inline-flex;align-items:center;gap:5px;"><span class="dan-dot" style="background:${tier.color}"></span>${esc(e.danTitle || tier.title)}</span></td>
                <td style="color:var(--text-muted);font-size:11.5px;">${esc(formatRelativeDate(e.updatedAt))}</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
    return;
  }

  if (tab === 'personalScore') {
    const rows = djxslArchiveStore.getPersonalScoreRanking({
      mode: state.rankScoreMode,
      difficulty: state.rankScoreDiff,
      sortBy: state.rankScoreSort,
    });
    if (!rows.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">当前筛选条件下暂无个人游玩成绩。</div>';
      return;
    }
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>曲名</th><th>模式 / 难度</th><th>最高分</th><th>得分率</th><th>评级 / 灯号</th><th>潜力值</th><th>次数</th></tr>
        </thead>
        <tbody>
          ${rows.map((r, i) => {
            const lamp = formatLampShort(r.clearStatus);
            return `
              <tr>
                ${renderRankNumCell(i + 1)}
                <td><strong>${esc(r.songName || r.songKey)}</strong></td>
                <td><span class="diff-chip ${getDiffCssClass(r.difficulty)}">${esc(formatDiffShort(r.mode, r.difficulty, r.level))}</span></td>
                <td class="rank-mono">${String(r.bestScore || 0).padStart(7, '0')}</td>
                <td class="rank-mono">${(Number(r.bestRate) || 0).toFixed(2)}%</td>
                <td>${r.bestGrade ? `<span class="grade-chip grade-${esc(r.bestGrade)}">${esc(r.bestGrade)}</span>` : '—'} ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}</td>
                <td class="rank-mono" style="color:var(--primary-dark)">${(Number(r.potential) || 0).toFixed(2)}</td>
                <td class="rank-mono">${r.playCount || 0}</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
    return;
  }

  if (tab === 'personalCount') {
    const rows = djxslArchiveStore.getPersonalPlayCountRanking();
    if (!rows.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">还没有打歌记录，快去选曲大厅游玩一首吧！</div>';
      return;
    }
    const maxCnt = Math.max(1, rows[0].totalPlayCount || 1);
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>曲名</th><th>累计次数</th><th>游玩难度数</th><th>最高分 / 准度</th><th>评级 / 灯号</th><th>最近游玩</th></tr>
        </thead>
        <tbody>
          ${rows.map((r, i) => {
            const lamp = formatLampShort(r.clearStatus);
            const pct = Math.max(6, Math.round(((r.totalPlayCount || 0) / maxCnt) * 100));
            return `
              <tr>
                ${renderRankNumCell(i + 1)}
                <td><strong>${esc(r.songName || r.songKey)}</strong></td>
                <td>
                  <div class="rank-count-bar-wrap">
                    <span class="rank-mono">${r.totalPlayCount || 0} 次</span>
                    <div class="rank-count-bar"><div class="rank-count-fill" style="width:${pct}%"></div></div>
                  </div>
                </td>
                <td class="rank-mono">${r.chartCount || 0} 张</td>
                <td class="rank-mono">${String(r.bestScore || 0).padStart(7, '0')} · ${(Number(r.bestRate) || 0).toFixed(2)}%</td>
                <td>${r.bestGrade ? `<span class="grade-chip grade-${esc(r.bestGrade)}">${esc(r.bestGrade)}</span>` : '—'} ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}</td>
                <td style="color:var(--text-muted);font-size:11.5px;">${esc(formatRelativeDate(r.lastPlayedAt))}</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
  }
}

function renderRankView() {
  renderDanCareerCard();
  renderRankBoard();
}

/* ========== 编辑器同步 ========== */
function syncEditorSpanVisibility(mode) {
  const isM8 = mode === 'M8';
  if (els.editorSpanPicker) {
    els.editorSpanPicker.hidden = !isM8;
  }
  if (els.editorNoteCatchBtn) {
    els.editorNoteCatchBtn.hidden = !isM8;
  }
  if (!isM8 && editor.placeNoteType === 'catch') {
    editor.placeNoteType = 'tap';
    document.querySelectorAll('.note-type-btn[data-note-type]').forEach((b) => {
      b.classList.toggle('active', b.dataset.noteType === 'tap');
    });
  }
}

function syncEditorInputs(chart) {
  if (!chart) return;
  els.editorModeSelect.value = chart.mode;
  syncEditorSpanVisibility(chart.mode);
  els.editorDifficultyInput.value = ['NORMAL', 'HARD', 'MAXIMUM', 'SC'].includes(String(chart.difficulty || '').toUpperCase())
    ? String(chart.difficulty).toUpperCase()
    : 'NORMAL';
  els.editorLevelInput.value = String(clampNum(chart.level, 1, 18, 6));
  els.editorBpmInput.value = String(chart.bpm);
  els.editorOffsetInput.value = String(chart.offsetMs);
  els.editorStatsLabel.textContent = formatEditorStats(chart);
  if (state.eligibleSongs.some((s) => Number(s.song_id) === Number(chart.songId))) {
    els.editorSongSelect.value = String(chart.songId);
  }
}

function updateEditorRestoreBtn(song) {
  const builtins = song ? getBuiltinChartsForSong(song) : [];
  if (builtins.length) {
    els.editorLoadProtoBtn.textContent = '恢复默认内置谱面';
    els.editorLoadProtoBtn.disabled = false;
  } else if (state.manifest.charts.length) {
    els.editorLoadProtoBtn.textContent = '载入示例内置谱面';
    els.editorLoadProtoBtn.disabled = false;
  } else {
    els.editorLoadProtoBtn.textContent = '无内置谱面';
    els.editorLoadProtoBtn.disabled = true;
  }
}

function populateEditorSongSelect() {
  els.editorSongSelect.innerHTML = state.eligibleSongs
    .map((s) => `<option value="${s.song_id}">${esc(s.display_song_name || s.song_name)} — ${esc(s.artist || '未知')}</option>`)
    .join('');
}

async function openSongInEditorById(songId) {
  const song = state.songById.get(Number(songId));
  if (!song) return;
  state.selectedSongId = Number(songId);
  const builtins = getBuiltinChartsForSong(song);
  const draft = loadLocalDraft(songId);
  let chart = null;
  let isOfficial = false;
  if (draft) {
    chart = draft;
    if (!chart.audioUrl && song.audioUrl) chart.audioUrl = song.audioUrl;
  } else if (builtins.length) {
    try {
      chart = await fetchBuiltinChart(builtins[0], song);
      isOfficial = true;
    } catch (err) {
      showToast(`内置谱面加载失败：${err.message || err}`);
      chart = createEmptyChart(song, { mode: DEFAULT_MODE, bpm: 128 });
    }
  } else {
    chart = createEmptyChart(song, { mode: DEFAULT_MODE, bpm: 128 });
  }
  state.activeChart = chart;
  state.activeChartIsOfficial = isOfficial;
  syncActiveHeader();
  syncEditorInputs(chart);
  updateEditorRestoreBtn(song);
  switchView('editor');
  await editor.setChart(chart);
}

/* ========== 延迟校准向导 UI ========== */
function renderCalibDots(activeBeat = -1) {
  els.calibBeatDots.innerHTML = Array.from({ length: 12 }, (_, i) => {
    const cls = ['calib-dot'];
    if (i >= 4) cls.push('is-sample');
    if (i < activeBeat) cls.push('is-done');
    if (i === activeBeat) cls.push('is-active');
    return `<span class="${cls.join(' ')}"></span>`;
  }).join('');
}

function openOffsetCalibDialog() {
  state.calibRecommendMs = null;
  calibrator.stop();
  renderCalibDots(-1);
  els.calibStatusText.textContent = '点击「开始校准」启动 120 BPM 节拍器';
  els.calibSamplesText.textContent = '采样：0 / 8';
  els.calibResultBox.hidden = true;
  els.calibTapBtn.disabled = true;
  els.calibApplyBtn.disabled = true;
  els.calibStartBtn.textContent = '开始校准';
  if (!els.offsetCalibDialog.open) els.offsetCalibDialog.showModal();
}

function startCalibration() {
  engine.ensureAudioContext();
  state.calibRecommendMs = null;
  els.calibResultBox.hidden = true;
  els.calibApplyBtn.disabled = true;
  els.calibTapBtn.disabled = false;
  els.calibStartBtn.textContent = '重新开始';
  els.calibStatusText.textContent = '预备拍：跟着节拍器听节奏…';
  els.calibSamplesText.textContent = '采样：0 / 8';
  renderCalibDots(0);

  calibrator.start({
    audioCtx: engine.audioCtx,
    onBeat: ({ beat, isCountIn }) => {
      const idx = Math.max(0, (Number(beat) || 1) - 1);
      renderCalibDots(idx);
      if (isCountIn) els.calibStatusText.textContent = `预备拍 ${beat} / 4`;
      else els.calibStatusText.textContent = `采样敲击 ${beat - 4} / 8 · 请按 Space 或点击按钮`;
    },
    onSample: ({ count, diffMs }) => {
      const sign = diffMs >= 0 ? '+' : '';
      els.calibSamplesText.textContent = `采样：${count} / 8（本次误差 ${sign}${Math.round(diffMs)} ms）`;
    },
    onComplete: (rec) => {
      els.calibTapBtn.disabled = true;
      els.calibStartBtn.textContent = '重新校准';
      renderCalibDots(12);
      const sampleCount = Number(rec?.sampleCount ?? rec?.samples?.length ?? 0);
      const offsetMs = Number(rec?.offsetMs ?? rec?.recommendedOffsetMs);
      if (sampleCount > 0 && Number.isFinite(offsetMs)) {
        state.calibRecommendMs = clampNum(offsetMs, -200, 200, 0);
        els.calibRecommendValue.textContent = `${state.calibRecommendMs >= 0 ? '+' : ''}${state.calibRecommendMs} ms`;
        els.calibRecommendMeta.textContent = `有效采样 ${rec.usedCount ?? sampleCount} / ${sampleCount} 次（中位数 ${rec.medianMs}ms / 均值 ${rec.meanMs}ms）`;
        els.calibResultBox.hidden = false;
        els.calibApplyBtn.disabled = false;
        els.calibStatusText.textContent = '校准完成！点击「应用推荐值」即可生效。';
      } else {
        els.calibStatusText.textContent = '采样次数不足，请重新校准。';
      }
    },
  });
}

/* ========== 自定义键位 UI ========== */
function renderKeybindDialog() {
  const buildGroup = (group, container, labels, isSide = false) => {
    if (!container) return;
    const codes = state.settings.keyBindings[group];
    container.innerHTML = codes.map((code, idx) => {
      const isListening = state.listeningSlot?.group === group && state.listeningSlot?.index === idx;
      const cls = ['keybind-slot'];
      if (isSide) cls.push('is-side-slot');
      if (isListening) cls.push('listening');
      return `
        <button type="button" class="${cls.join(' ')}" data-group="${group}" data-index="${idx}" aria-pressed="${isListening ? 'true' : 'false'}">
          <span>${esc(labels[idx])}</span>
          ${isListening ? '按键…' : esc(formatKeyCodeShort(code))}
        </button>`;
    }).join('');
  };
  buildGroup('side4B', els.keybindRowSide4B, ['4B 左', '4B 右'], true);
  buildGroup('4B', els.keybindRow4B, ['L1', 'L2', 'L3', 'L4']);
  buildGroup('6B', els.keybindRow6B, ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  buildGroup('side6B', els.keybindRowSide6B, ['6B 左', '6B 右'], true);
  if (state.listeningSlot && els.playSettingsDialog?.open) {
    const activeBtn = els.playSettingsDialog.querySelector('.keybind-slot.listening');
    if (activeBtn && typeof activeBtn.focus === 'function') {
      activeBtn.focus({ preventScroll: true });
    }
  }
}

function openPlaySettingsDialog() {
  state.listeningSlot = null;
  state.settingsOpenedFromPause = engine.running && !engine.paused;
  if (state.settingsOpenedFromPause) {
    engine.togglePause();
    updatePcPauseOverlay(false);
  }
  els.keybindHintText.textContent = '提示：点击轨道框后按下目标按键即可绑定。';
  applySettingsToEngineAndUi();
  renderKeybindDialog();
  if (!els.playSettingsDialog.open) els.playSettingsDialog.showModal();
}

/* ========== PC 主题与掉落样式工坊 ========== */
let themePreviewEngine = null;

function buildDemoPreviewChart(mode = '4B') {
  if (mode === 'M8') {
    return {
      id: 'theme-preview-m8',
      platform: 'mobile',
      songId: 0,
      displaySongName: '少女レイ',
      mode: 'M8',
      difficulty: 'HARD',
      level: 12,
      bpm: 132,
      offsetMs: 0,
      durationMs: 6000,
      notes: [
        { id: 'm1', timeMs: 550, lane: 0, span: 2, type: 'tap' },
        { id: 'm2', timeMs: 850, lane: 3, span: 2, type: 'tap' },
        { id: 'm3', timeMs: 1150, lane: 5, span: 2, type: 'critical' },
        { id: 'm4', timeMs: 1450, lane: 1, span: 1, type: 'hold', endMs: 2250 },
        { id: 'm5', timeMs: 1450, lane: 5, span: 2, type: 'hold', endMs: 2350 },
        { id: 'm6', timeMs: 2450, lane: 3, span: 1, type: 'catch' },
        { id: 'm7', timeMs: 2700, lane: 4, span: 1, type: 'catch' },
        { id: 'm8', timeMs: 3000, lane: 0, span: 2, type: 'tap' },
        { id: 'm9', timeMs: 3250, lane: 6, span: 2, type: 'tap' },
        { id: 'm10', timeMs: 3600, lane: 2, span: 2, type: 'critical' },
        { id: 'm11', timeMs: 3900, lane: 4, span: 2, type: 'hold', endMs: 4700 },
        { id: 'm12', timeMs: 4300, lane: 1, span: 1, type: 'catch' },
        { id: 'm13', timeMs: 4750, lane: 2, span: 2, type: 'tap' },
        { id: 'm14', timeMs: 5050, lane: 5, span: 2, type: 'tap' },
        { id: 'm15', timeMs: 5400, lane: 3, span: 2, type: 'critical' },
      ],
    };
  }
  const is6B = mode === '6B';
  const notes = [
    { id: 'd1', timeMs: 600, lane: 0, type: 'tap' },
    { id: 'd2', timeMs: 850, lane: is6B ? 2 : 1, type: 'tap' },
    { id: 'd3', timeMs: 1100, lane: is6B ? 4 : 2, type: 'critical' },
    { id: 'd4', timeMs: 1400, lane: 0, type: 'hold', endMs: 2150 },
    { id: 'd5', timeMs: 1400, lane: 1, type: 'hold', endMs: 2150 },
    { id: 'd6', timeMs: 1750, lane: 'L', type: 'side_hold', endMs: 2600 },
    { id: 'd7', timeMs: 2450, lane: is6B ? 3 : 2, type: 'tap' },
    { id: 'd8', timeMs: 2700, lane: is6B ? 5 : 3, type: 'tap' },
    { id: 'd9', timeMs: 3100, lane: is6B ? 4 : 2, type: 'hold', endMs: 3900 },
    { id: 'd10', timeMs: 3100, lane: is6B ? 5 : 3, type: 'hold', endMs: 3900 },
    { id: 'd11', timeMs: 3400, lane: 'R', type: 'side' },
    { id: 'd12', timeMs: 4050, lane: 1, type: 'critical' },
    { id: 'd13', timeMs: 4350, lane: is6B ? 2 : 0, type: 'tap' },
    { id: 'd14', timeMs: 4650, lane: is6B ? 3 : 3, type: 'tap' },
    { id: 'd15', timeMs: 5000, lane: 'L', type: 'side' },
    { id: 'd16', timeMs: 5250, lane: is6B ? 1 : 1, type: 'hold', endMs: 5850 },
  ];
  return {
    id: `theme-preview-${mode.toLowerCase()}`,
    platform: 'pc',
    songId: 0,
    displaySongName: '主题预览',
    mode,
    difficulty: 'HARD',
    level: 8,
    bpm: 132,
    offsetMs: 0,
    durationMs: 6000,
    notes,
  };
}

function ensureThemePreviewEngine() {
  if (!els.themePreviewCanvas) return null;
  if (!themePreviewEngine) {
    themePreviewEngine = new DJMaxGameEngine({ canvas: els.themePreviewCanvas });
    themePreviewEngine.running = false;
    themePreviewEngine.paused = false;
    themePreviewEngine.bgDim = 0.25;
  }
  themePreviewEngine.canvas = els.themePreviewCanvas;
  themePreviewEngine.stageEl = els.themePreviewCanvas.parentElement;
  themePreviewEngine.ctx = els.themePreviewCanvas.getContext('2d');
  return themePreviewEngine;
}

function renderThemeStudioCards() {
  if (els.mobileThemeGrid) {
    const curMob = getMobileTheme(state.settings.mobileTheme).id;
    els.mobileThemeGrid.innerHTML = MOBILE_THEMES.map((mt) => `
      <div role="radio" tabindex="0" aria-checked="${curMob === mt.id ? 'true' : 'false'}" class="theme-option-card theme-preset-card${curMob === mt.id ? ' active' : ''}" data-mobile-theme="${esc(mt.id)}">
        <div class="theme-concept-thumb">
          ${mt.conceptUrl
            ? `<img class="theme-concept-img" src="${esc(mt.conceptUrl)}" alt="${esc(mt.name)} 概念效果图" loading="lazy"><button type="button" class="theme-concept-inspect-btn" data-inspect-mobile-concept="${esc(mt.id)}" title="查看高清效果图">原画</button>`
            : '<div class="mobile-theme-minimal-preview" aria-hidden="true"></div>'}
        </div>
        <div class="theme-swatch-bar">${mt.swatches.map((c) => `<span style="background:${esc(c)}"></span>`).join('')}</div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(mt.name)}</span>
          <span class="theme-card-tag">${curMob === mt.id ? '使用中' : esc(mt.tag)}</span>
        </div>
        <div class="theme-card-desc">${esc(mt.desc)}</div>
      </div>
    `).join('');
  }
  if (!els.themePresetGrid || !els.noteSkinGrid || !els.holdStyleGrid) return;
  const s = state.settings;
  els.themePresetGrid.innerHTML = PLAY_THEMES.map((t) => `
    <div role="radio" tabindex="0" aria-checked="${s.playTheme === t.id ? 'true' : 'false'}" class="theme-option-card theme-preset-card${s.playTheme === t.id ? ' active' : ''}" data-play-theme="${esc(t.id)}">
      <div class="theme-concept-thumb">
        <img class="theme-concept-img" src="${esc(t.conceptUrl || '')}" alt="${esc(t.name)} 概念原画" loading="lazy">
        <button type="button" class="theme-concept-inspect-btn" data-inspect-concept="${esc(t.id)}" title="查看高清概念原画">原画</button>
      </div>
      <div class="theme-swatch-bar">${t.swatches.map((c) => `<span style="background:${esc(c)}"></span>`).join('')}</div>
      <div class="theme-card-top">
        <span class="theme-card-name">${esc(t.name)}</span>
        <span class="theme-card-tag">${s.playTheme === t.id ? '使用中' : esc(t.tag)}</span>
      </div>
      <div class="theme-card-desc">${esc(t.desc)}</div>
    </div>
  `).join('');

  if (els.deckStyleGrid) {
    els.deckStyleGrid.innerHTML = DECK_STYLES.map((d) => `
      <button type="button" role="radio" aria-checked="${s.deckStyle === d.id ? 'true' : 'false'}" class="theme-option-card${s.deckStyle === d.id ? ' active' : ''}" data-deck-style="${esc(d.id)}">
        <div class="deck-thumb deck-thumb-has-img" aria-hidden="true">
          <img class="deck-thumb-img" src="${esc(d.thumbUrl || '')}" alt="" loading="lazy">
        </div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(d.name)}</span>
          <span class="theme-card-tag">${s.deckStyle === d.id ? '使用中' : esc(d.tag)}</span>
        </div>
        <div class="theme-card-desc">${esc(d.desc)}</div>
      </button>
    `).join('');
  }

  if (els.feverStyleGrid) {
    els.feverStyleGrid.innerHTML = FEVER_STYLES.map((f) => `
      <button type="button" role="radio" aria-checked="${s.feverStyle === f.id ? 'true' : 'false'}" class="theme-option-card${s.feverStyle === f.id ? ' active' : ''}" data-fever-style="${esc(f.id)}">
        <div class="fever-thumb fever-thumb-has-img" aria-hidden="true">
          <img class="fever-thumb-img-full" src="${esc(f.thumbUrl || '')}" alt="" loading="lazy">
        </div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(f.name)}</span>
          <span class="theme-card-tag">${s.feverStyle === f.id ? '使用中' : esc(f.tag)}</span>
        </div>
        <div class="theme-card-desc">${esc(f.desc)}</div>
      </button>
    `).join('');
  }

  els.noteSkinGrid.innerHTML = NOTE_SKINS.map((n) => `
    <button type="button" role="radio" aria-checked="${s.noteSkin === n.id ? 'true' : 'false'}" class="theme-option-card${s.noteSkin === n.id ? ' active' : ''}" data-note-skin="${esc(n.id)}">
      <div class="skin-thumb skin-thumb-has-img skin-thumb-pair" aria-hidden="true">
        <img class="skin-thumb-img is-${esc(n.id)}" src="${esc(n.outerAssetUrl || n.assetUrl)}" alt="" loading="lazy">
        <img class="skin-thumb-img is-${esc(n.id)}" src="${esc(n.innerAssetUrl || n.assetUrl)}" alt="" loading="lazy">
      </div>
      <div class="theme-card-top">
        <span class="theme-card-name">${esc(n.name)}</span>
        <span class="theme-card-tag">${s.noteSkin === n.id ? '使用中' : '可选'}</span>
      </div>
      <div class="theme-card-desc">${esc(n.desc)}</div>
    </button>
  `).join('');

  els.holdStyleGrid.innerHTML = HOLD_STYLES.map((h) => `
    <button type="button" role="radio" aria-checked="${s.holdStyle === h.id ? 'true' : 'false'}" class="theme-option-card${s.holdStyle === h.id ? ' active' : ''}" data-hold-style="${esc(h.id)}">
      <div class="hold-thumb" aria-hidden="true"><span class="hold-thumb-bar is-${esc(h.id)}"></span></div>
      <div class="theme-card-top">
        <span class="theme-card-name">${esc(h.name)}</span>
        <span class="theme-card-tag">${s.holdStyle === h.id ? '使用中' : '可选'}</span>
      </div>
      <div class="theme-card-desc">${esc(h.desc)}</div>
    </button>
  `).join('');

  if (els.sideAlertGrid) {
    els.sideAlertGrid.innerHTML = SIDE_ALERT_STYLES.map((a) => `
      <button type="button" role="radio" aria-checked="${s.sideAlertStyle === a.id ? 'true' : 'false'}" class="theme-option-card${s.sideAlertStyle === a.id ? ' active' : ''}" data-side-alert="${esc(a.id)}">
        <div class="alert-thumb" aria-hidden="true">
          <span class="alert-thumb-chip is-${esc(a.id)}">${
            a.id === 'respect' ? 'SIDE TRACK' :
            a.id === 'arrow-wave' ? '◀◀◀  SIDE' :
            a.id === 'edge-glow' ? 'L-SIDE   R-SIDE' :
            '⚠ LEFT SIDE'
          }</span>
        </div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(a.name)}</span>
          <span class="theme-card-tag">${s.sideAlertStyle === a.id ? '使用中' : '可选'}</span>
        </div>
        <div class="theme-card-desc">${esc(a.desc)}</div>
      </button>
    `).join('');
  }
}

function syncThemeStudioUi() {
  const t = getPlayTheme(state.settings.playTheme);
  const d = getDeckStyle(state.settings.deckStyle);
  const f = getFeverStyle(state.settings.feverStyle);
  const n = getNoteSkin(state.settings.noteSkin);
  const h = getHoldStyle(state.settings.holdStyle);
  const a = getSideAlertStyle(state.settings.sideAlertStyle);
  if (els.themeActiveSummary) {
    els.themeActiveSummary.textContent = `当前搭配：${t.name} · ${d.name} · ${f.name} · ${n.name} · ${h.name}`;
  }
  if (els.themePreviewSpeedLabel) {
    els.themePreviewSpeedLabel.textContent = `${state.settings.speed.toFixed(1)}x`;
  }
  if (els.themePreviewModeBtn) {
    els.themePreviewModeBtn.textContent = state.themePreviewMode === '6B' ? '切换 4B' : '切换 6B';
    els.themePreviewModeBtn.hidden = IS_MOBILE_PLATFORM;
  }
  if (IS_MOBILE_PLATFORM && els.themeActiveSummary) {
    const mt = getMobileTheme(state.settings.mobileTheme);
    els.themeActiveSummary.textContent = `当前手机舞台：${mt.name}（${mt.tag}）`;
  }
  document.querySelectorAll('[data-mobile-theme]').forEach((el) => {
    const act = el.dataset.mobileTheme === getMobileTheme(state.settings.mobileTheme).id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (MOBILE_THEMES.find((p) => p.id === el.dataset.mobileTheme)?.tag || '可选');
  });
  document.querySelectorAll('[data-play-theme]').forEach((el) => {
    const act = el.dataset.playTheme === t.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (PLAY_THEMES.find((p) => p.id === el.dataset.playTheme)?.tag || '可选');
  });
  document.querySelectorAll('[data-deck-style]').forEach((el) => {
    const act = el.dataset.deckStyle === d.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (DECK_STYLES.find((p) => p.id === el.dataset.deckStyle)?.tag || '可选');
  });
  document.querySelectorAll('[data-fever-style]').forEach((el) => {
    const act = el.dataset.feverStyle === f.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (FEVER_STYLES.find((p) => p.id === el.dataset.feverStyle)?.tag || '可选');
  });
  document.querySelectorAll('[data-note-skin]').forEach((el) => {
    const act = el.dataset.noteSkin === n.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : '可选';
  });
  document.querySelectorAll('[data-hold-style]').forEach((el) => {
    const act = el.dataset.holdStyle === h.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : '可选';
  });
  document.querySelectorAll('[data-side-alert]').forEach((el) => {
    const act = el.dataset.sideAlert === a.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : '可选';
  });
  const pe = ensureThemePreviewEngine();
  if (pe) {
    pe.speed = clampNum(state.settings.speed, 1.2, 6.0, 2.8);
    pe.setKeyBindings(state.settings.keyBindings);
    pe.setMobileTheme(state.settings.mobileTheme || DEFAULT_MOBILE_THEME);
    if (IS_MOBILE_PLATFORM && pe.stageEl) {
      const mt = getMobileTheme(state.settings.mobileTheme);
      pe.stageEl.style.backgroundImage = mt.bgUrl ? `url("${mt.bgUrl}")` : '';
      pe.stageEl.style.backgroundSize = mt.bgUrl ? 'cover' : '';
      pe.stageEl.style.backgroundPosition = mt.bgUrl ? 'center' : '';
    }
    pe.setVisualStyle({
      playTheme: t.id,
      noteSkin: n.id,
      holdStyle: h.id,
      sideAlertStyle: a.id,
      deckStyle: d.id,
      feverStyle: f.id,
    });
    pe.renderFrame();
  }
}

function stopThemePreviewLoop() {
  if (state.themePreviewRaf) {
    cancelAnimationFrame(state.themePreviewRaf);
    state.themePreviewRaf = 0;
  }
}

function startThemePreviewLoop() {
  stopThemePreviewLoop();
  const pe = ensureThemePreviewEngine();
  if (!pe) return;
  const previewMode = IS_MOBILE_PLATFORM ? 'M8' : state.themePreviewMode;
  pe.chart = buildDemoPreviewChart(previewMode);
  pe.perspectiveTilt = IS_MOBILE_PLATFORM ? 38 : 0;
  pe.setMobileTheme(state.settings.mobileTheme || DEFAULT_MOBILE_THEME);
  pe.prepareNoteStates(0);
  pe.speed = clampNum(state.settings.speed, 1.2, 6.0, 2.8);
  pe.setKeyBindings(state.settings.keyBindings);
  pe.setVisualStyle({
    playTheme: state.settings.playTheme,
    noteSkin: state.settings.noteSkin,
    holdStyle: state.settings.holdStyle,
    sideAlertStyle: state.settings.sideAlertStyle,
    deckStyle: state.settings.deckStyle,
    feverStyle: state.settings.feverStyle,
  });
  pe.combo = 128;
  pe.judgedUnits = 10;
  pe.accSum = 10;
  pe.feverGauge = 64;
  pe.feverMult = 1;
  state.themePreviewStartTs = performance.now();

  const LOOP_MS = 6000;
  let lastElapsed = 0;
  let lastTs = state.themePreviewStartTs;
  let hitSeq = 0;

  const resetPreviewCycle = () => {
    pe.prepareNoteStates(0);
    pe.combo = 128;
    pe.judgedUnits = 10;
    pe.accSum = 10;
    pe.feverGauge = 64;
    pe.lanePressed.clear();
  };

  const triggerPreviewHit = (note, nowTs) => {
    note.headJudged = true;
    const isCritical = note.type === 'critical';
    const isHold = note.type === 'hold' || note.type === 'side_hold';
    const isMobilePrev = pe.chart?.mode === 'M8';
    const cycleMod = hitSeq++ % 5;
    let tier;
    if (isCritical) {
      tier = { label: 'CRITICAL!', tierKind: 'critical', key: 'j100', value: 1.0, color: '#fbbf24', breaksCombo: false };
    } else if (isMobilePrev) {
      tier = cycleMod === 3
        ? { label: 'GREAT', tierKind: 'great', key: 'j90', value: 0.8, color: '#ff69b4', breaksCombo: false }
        : cycleMod === 4
          ? { label: 'GOOD', tierKind: 'good', key: 'j70', value: 0.5, color: '#38bdf8', breaksCombo: false }
          : { label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false };
    } else {
      tier = cycleMod === 2
        ? { label: 'PERFECT 90%', tierKind: 'perfect', key: 'j90', value: 0.9, color: '#ffd24c', breaksCombo: false }
        : cycleMod === 3
          ? { label: 'GREAT 80%', tierKind: 'great', key: 'j80', value: 0.8, color: '#ff69b4', breaksCombo: false }
          : cycleMod === 4
            ? { label: 'GOOD 50%', tierKind: 'good', key: 'j50', value: 0.5, color: '#38bdf8', breaksCombo: false }
            : { label: 'MAX 100%', tierKind: 'max', key: 'j100', value: 1.0, color: '#ffe57f', breaksCombo: false };
    }

    pe.laneFlash.set(note.lane, 1.0);
    pe.combo += 1;
    pe.comboPulse = pe.reducedMotion ? 0.15 : 0.92;
    pe.feverGauge = (pe.feverGauge + (isCritical ? 9 : 4)) % 100;
    pe.judgePop = pe.buildJudgePop(
      tier.tierKind,
      tier.label,
      isCritical && !isMobilePrev ? 'EXACT 0ms' : '',
      '#ffe58f',
      nowTs,
    );
    pe._triggerHitVfx(note, tier, isCritical);

    if (isHold) {
      note.holding = true;
      pe.activeHolds.set(note.lane, note);
    }
  };

  const tick = (ts) => {
    if (state.view !== 'theme') {
      state.themePreviewRaf = 0;
      return;
    }
    const dtSec = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    const elapsed = (ts - state.themePreviewStartTs) % LOOP_MS;

    if (elapsed < lastElapsed) {
      resetPreviewCycle();
    }
    lastElapsed = elapsed;

    pe.currentSongMs = elapsed;
    pe.userOffsetMs = 0;
    // 平滑演示 Fever 从 0% → 100% 满槽并在后半程点亮 FEVER ×2
    const cycleRatio = elapsed / LOOP_MS;
    if (cycleRatio < 0.62) {
      pe.feverMult = 1;
      pe.feverGauge = Math.round((cycleRatio / 0.62) * 100);
    } else {
      pe.feverMult = 2;
      pe.feverGauge = 100;
    }

    // 自动在判定线触发真实击打特效、星芒、粒子、按键亮起与 Hold 持续光环
    for (const n of pe.notesState) {
      if (!n.headJudged && elapsed >= n.timeMs) {
        triggerPreviewHit(n, ts);
      } else if ((n.type === 'hold' || n.type === 'side_hold') && n.holding && elapsed >= (n.endMs ?? n.timeMs)) {
        n.holding = false;
        n.tailDone = true;
        pe.activeHolds.delete(n.lane);
        pe.laneFlash.set(n.lane, 0.72);
      }
    }

    pe.updateVisualEffects(dtSec);
    pe.renderFrame();
    state.themePreviewRaf = requestAnimationFrame(tick);
  };

  // 首帧快进至 1100ms 附近并预触发一颗特效，打开页面瞬间就能看到精致击打效果
  pe.currentSongMs = 700;
  for (const n of pe.notesState) {
    if (n.timeMs <= 700) {
      n.headJudged = true;
      if (n.timeMs >= 580) {
        triggerPreviewHit(n, state.themePreviewStartTs);
      }
    }
  }
  pe.renderFrame();
  state.themePreviewRaf = requestAnimationFrame(tick);
}

/* ========== DOM 绑定与事件监听 ========== */
function bindDomRefs() {
  const ids = [
    'danStatusBtn', 'danStatusDot', 'danStatusText',
    'archiveStatusBtn', 'activeSongPill',
    'tabCountAll', 'tabCountPlayable', 'tabCountFavorite', 'tabCountDraft',
    'songSearchInput', 'songTagFilter', 'songSortSelect', 'randomSongBtn',
    'modeFilterPills', 'mobileModeBanner', 'langPills', 'filterSummary', 'hallListPane', 'songList', 'listFooter',
    'listProgressText', 'loadMoreSongsBtn', 'listSentinel',
    'hallPreviewPane', 'deckInitialFold', 'deckDetailsFold', 'mobilePreviewScrollCue',
    'previewVinyl', 'previewVinylBpm', 'previewVinylLang', 'previewAudioBtn',
    'previewStatusBadge', 'previewHandcraftedBadge', 'previewFavBadge', 'previewSongTitle', 'previewSongArtist', 'previewSongTags',
    'previewChartBlockTitle', 'previewChartHint', 'previewChartPills', 'previewChartMetaRow', 'previewConstChip', 'previewGeneratorChip', 'previewChartComment',
    'previewNpsSummary', 'statBpm', 'statDuration', 'statNotes', 'statLevel',
    'previewRatioWrap', 'ratioTap', 'ratioHold', 'ratioSide', 'ratioSideHold', 'ratioCatch', 'ratioCritical', 'ratioLegend',
    'npsChartBox', 'npsEmptyHint', 'npsSvg',
    'previewArchiveTag', 'previewOpenRankBtn', 'bestGradeOrb', 'bestScoreNum', 'bestRateText',
    'bestLampBadge', 'bestPlayCount', 'previewSelfRankPill', 'previewSelfRankValue', 'previewSelfRankSub',
    'previewTop5Section', 'previewTop5Meta', 'previewTop5List', 'previewBindArchiveBtn',
    'previewRankedBox', 'previewRankedToggle', 'previewRankedStatus',
    'previewPlayBtn', 'previewEditBtn', 'mobileEditChartBtn',
    'playStage', 'playBgLayer', 'pcMvLyricsLayer', 'playBgPerson', 'playBgScrim', 'gameCanvas', 'gameHudCanvas',
    'pcPlayHud', 'pcHudSong', 'pcHudMeta', 'btnOpenPlaySettings', 'pcJudgeFloat',
    'btnLyricMinus', 'pcLyricOffsetLabel', 'btnLyricPlus', 'pcLyricCurrent', 'pcLyricNext',
    'pcPauseOverlay', 'pcPauseMeta', 'btnPcResume', 'btnPcPauseSettings', 'btnPcPauseRestart', 'btnPcPauseExit',
    'mobilePlayHud', 'mobileHudSong', 'mobileHudMeta', 'mobileHudFeverMult', 'mobileHudFeverFill',
    'mobileHudScore', 'mobileHudRate', 'mobileHudCombo', 'mobilePauseBtn', 'mobilePauseSheet',
    'mobileSpeedValue', 'mobileSpeedRange', 'mobileTiltValue', 'mobileTiltRange', 'mobileOffsetValue', 'mobileOffsetRange', 'mobileScrollWarnValue', 'mobileScrollWarnRange', 'mobileThemeQuickSelect', 'mobileLyricsSyncCheck',
    'startMobileSettings', 'startSpeedValue', 'startSpeedRange', 'startTiltValue', 'startTiltRange', 'startOffsetValue', 'startOffsetRange',
    'startModBar', 'startModHint', 'settingsModBar',
    'mobileResumeBtn', 'mobileRestartBtn', 'mobileExitToSelectBtn',
    'mobilePortraitGate', 'portraitGateTip', 'btnEnterLandscape',
    'playStartOverlay', 'startSongTitle', 'startSongMeta', 'startKeySummary',
    'startRankedBox', 'startRankedToggle', 'startRankedStatus',
    'preloadBox', 'preloadPhaseText', 'preloadMetaText', 'preloadProgressBar', 'preloadFill', 'preloadErrorText',
    'btnStartGame', 'btnStartSettings', 'btnRetryPreload', 'btnStartEdit', 'btnStartToSelect',
    'playResultOverlay', 'resultNewRecordBadge', 'resultModBadge', 'resultSyncBadge',
    'resultSongTitle', 'resultStatusLabel', 'resultGrade', 'resScore', 'resRate',
    'resMaxCombo', 'resJudgeGrid',
    'resultDanCard', 'resDanDot', 'resDanTitle', 'resDanEvent', 'resDanDelta', 'resDanRpValue', 'resDanNextText', 'resDanProgressFill', 'resDanNote',
    'btnRetryGame', 'btnResultToChartRank', 'btnResultToEditor', 'btnResultToSelect',
    'hudSection', 'hudJudgeGrid',
    'cnt100', 'cnt90', 'cnt80', 'cnt70', 'cnt50', 'cnt1', 'cntBreak', 'cntSideMiss',
    'speedValue', 'speedRange', 'speedDecFastBtn', 'speedDecBtn', 'speedIncBtn', 'speedIncFastBtn',
    'bgBrightnessValue', 'bgBrightnessRange',
    'offsetValue', 'offsetRange', 'audioLatencyHint', 'openOffsetCalibBtn',
    'hitVolumeValue', 'hitVolumeRange', 'laneCoverValue', 'laneCoverRange', 'scrollWarnValue', 'scrollWarnRange',
    'hitsoundPackSelect', 'btnPreviewHitsound',
    'autoFeverCheck', 'hitSoundCheck', 'lyricsSyncCheck', 'voiceEasterCheck', 'btnPreviewVoiceEaster', 'showJudgeHudCheck', 'btnOpenPcTutorial',
    'btnPauseGame', 'btnRestartGame',
    'playKeyLegend', 'keyLegend4B', 'keyLegend6B', 'keyLegendSide',
    'editorSongSelect', 'editorModeSelect', 'editorDifficultyInput', 'editorLevelInput',
    'editorBpmInput', 'editorOffsetInput', 'editorSnapSelect', 'editorZoomRange', 'editorSpanPicker',
    'editorNoteCatchBtn',
    'toolPlaceBtn', 'toolEraseBtn', 'editorUndoBtn', 'editorRedoBtn',
    'editorAutoDraftBtn', 'editorClearBtn', 'editorTestFromHereBtn', 'editorTestFullBtn',
    'editorSaveLocalBtn', 'editorLoadProtoBtn', 'editorExportBtn', 'editorCopyBtn', 'editorImportBtn',
    'editorImportFile', 'editorCharterInput', 'editorRemarkInput', 'editorUploadCommunityBtn', 'editorUploadStatusText', 'btnOpenCommunityReview',
    'editorPlayBtn', 'editorStopBtn', 'editorTimeLabel', 'editorMetronomeCheck',
    'editorNoteTickCheck', 'editorCanvas', 'editorStatsLabel',
    'careerDanEmblem', 'careerDanDot', 'careerDanGroup', 'careerDanTitle', 'careerDanRp', 'careerArchiveTag',
    'careerDanProgressFill', 'careerNextTierText', 'careerMinLevelText',
    'careerPeakRp', 'careerRankedRecord', 'careerTotalPlays', 'careerB20Avg', 'careerB20Sub',
    'rankRecommendList', 'rankChartSelect', 'rankScoreModeFilter', 'rankScoreDiffFilter', 'rankScoreSortSelect',
    'rankRefreshBtn', 'rankSelfBanner', 'rankTableContainer',
    'archivePromptDialog', 'archiveDialogSub', 'archiveCurrentBanner', 'archiveCurrentName', 'archiveCurrentMeta',
    'archiveSyncNowBtn', 'loadArchiveNameInput', 'btnLoadArchive', 'createArchiveNameInput', 'btnCreateArchive',
    'archiveDialogError', 'btnPlayWithoutArchive',
    'offsetCalibDialog', 'calibBeatDots', 'calibStatusText', 'calibSamplesText',
    'calibResultBox', 'calibRecommendValue', 'calibRecommendMeta',
    'calibStartBtn', 'calibTapBtn', 'calibApplyBtn',
    'playSettingsDialog', 'keybindRow4B', 'keybindRowSide4B', 'keybindRow6B', 'keybindRowSide6B', 'keybindHintText', 'keybindResetBtn',
    'themeActiveSummary', 'themeResetBtn', 'mobileThemeSection', 'mobileThemeGrid', 'themePresetGrid', 'deckStyleGrid', 'feverStyleGrid', 'noteSkinGrid', 'holdStyleGrid', 'sideAlertGrid',
    'themePreviewModeBtn', 'themePreviewSpeedLabel', 'themePreviewCanvas',
    'conceptPreviewDialog', 'conceptPreviewTitle', 'conceptPreviewDesc', 'conceptPreviewImg', 'conceptPreviewApplyBtn',
    'pcTutorialDialog', 'btnClosePcTutorial',
    'communityReviewDialog', 'reviewLoginBox', 'reviewUserInput', 'reviewPassInput', 'btnReviewLogin', 'reviewLoginErr',
    'reviewPanelBox', 'reviewTabs', 'reviewCountPending', 'reviewCountApproved', 'reviewCountRejected',
    'reviewListContainer', 'btnReviewLogout', 'btnReviewRefresh',
    'voiceEasterToast', 'fallbackAudio', 'statusToast',
  ];
  for (const id of ids) els[id] = $(id);
  engine.stageEl = els.playStage;
  engine.canvas = els.gameCanvas;
  engine.hudCanvas = els.gameHudCanvas;
  engine.hudCtx = els.gameHudCanvas ? els.gameHudCanvas.getContext('2d') : null;
  engine.fallbackAudio = els.fallbackAudio;
  engine.bindEvents();
  editor.canvas = els.editorCanvas;
  editor.bindEvents();
}

function bindUiEvents() {
  // 顶栏导航
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.dataset.view;
      if (target === 'editor' && state.activeChart) {
        switchView('editor');
        await editor.setChart(state.activeChart, { resetPlayhead: false });
      } else if (target === 'editor' && state.selectedSongId) {
        await openSongInEditorById(state.selectedSongId);
      } else if (target === 'play' && state.activeChart) {
        switchView('play');
        els.playResultOverlay.hidden = true;
        els.playStartOverlay.hidden = false;
        els.preloadBox.hidden = true;
        updateAllRankedBoxes();
        engine.setChart(state.activeChart, getPreloadedBufferFor(state.activeChart));
        void loadLyricsForChart(state.activeChart);
      } else if (target === 'play' && state.selectedSongId) {
        await openSelectedSongIn('play', { autoPlay: false });
      } else {
        switchView(target);
      }
    });
  });

  els.danStatusBtn.addEventListener('click', () => switchView('rank'));
  els.archiveStatusBtn.addEventListener('click', () => openArchiveDialog({ fromPlay: false }));
  els.previewBindArchiveBtn.addEventListener('click', () => openArchiveDialog({ fromPlay: false }));

  // 排位开关（预览台 & 准备层双向同步）
  const onRankedToggleChange = (checked) => {
    state.settings.rankedEnabled = Boolean(checked);
    els.previewRankedToggle.checked = state.settings.rankedEnabled;
    els.startRankedToggle.checked = state.settings.rankedEnabled;
    saveSettings();
    updateAllRankedBoxes();
  };
  els.previewRankedToggle.addEventListener('change', () => onRankedToggleChange(els.previewRankedToggle.checked));
  els.startRankedToggle.addEventListener('change', () => onRankedToggleChange(els.startRankedToggle.checked));

  // 选曲大厅筛选与排序
  document.querySelectorAll('.hall-tab[data-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      // 手机端仅保留「中意收藏」按钮，再次点击切换回全部曲目
      if (IS_MOBILE_PLATFORM && tabBtn.dataset.tab === 'favorite') {
        state.activeTab = state.activeTab === 'favorite' ? 'all' : 'favorite';
      } else {
        state.activeTab = tabBtn.dataset.tab;
      }
      document.querySelectorAll('.hall-tab[data-tab]').forEach((b) => {
        const active = b.dataset.tab === state.activeTab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderSongList({ resetVisible: true });
    });
  });

  els.modeFilterPills.addEventListener('click', (e) => {
    const chip = e.target.closest('.mode-chip[data-mode-filter]');
    if (!chip) return;
    state.activeModeFilter = chip.dataset.modeFilter;
    els.modeFilterPills.querySelectorAll('.mode-chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderSongList({ resetVisible: true });
  });

  els.langPills.addEventListener('click', (e) => {
    const pill = e.target.closest('.lang-pill');
    if (!pill) return;
    state.activeLang = pill.dataset.lang || '';
    els.langPills.querySelectorAll('.lang-pill').forEach((p) => p.classList.toggle('active', p === pill));
    renderSongList({ resetVisible: true });
  });

  els.songSearchInput.addEventListener('input', () => {
    state.searchQuery = els.songSearchInput.value;
    renderSongList({ resetVisible: true });
  });
  els.songTagFilter.addEventListener('change', () => {
    state.activeTag = els.songTagFilter.value;
    renderSongList({ resetVisible: true });
  });
  els.songSortSelect.addEventListener('change', () => {
    state.sortBy = els.songSortSelect.value;
    renderSongList({ resetVisible: true });
  });

  els.randomSongBtn.addEventListener('click', () => {
    const list = state.filteredSongs.length ? state.filteredSongs : state.eligibleSongs;
    if (!list.length) return;
    const idx = Math.floor(Math.random() * list.length);
    const picked = list[idx];
    if (idx >= state.visibleCount) {
      state.visibleCount = Math.min(list.length, idx + 20);
      renderSongList({ resetVisible: false });
    }
    selectSong(picked.song_id, { scrollIntoView: true });
    showToast(`🎲 已随机选中《${picked.display_song_name || picked.song_name}》`);
  });

  els.loadMoreSongsBtn.addEventListener('click', appendMoreSongs);

  els.songList.addEventListener('click', (e) => {
    const row = e.target.closest('.song-row[data-song-id]');
    if (!row) return;
    selectSong(Number(row.dataset.songId));
  });

  // 预览台
  els.previewChartPills.addEventListener('click', (e) => {
    const pill = e.target.closest('.chart-pill[data-opt-id]');
    if (!pill || !state.selectedSongId) return;
    state.selectedOptionId = pill.dataset.optId;
    selectSong(state.selectedSongId, { preferredChartId: state.selectedOptionId });
  });

  els.previewAudioBtn.addEventListener('click', () => {
    const song = state.songById.get(Number(state.selectedSongId));
    if (!song?.audioUrl) return;
    if (state.previewPlayingUrl === song.audioUrl) {
      stopPreviewAudio();
      return;
    }
    stopPreviewAudio();
    state.previewPlayingUrl = song.audioUrl;
    preloader.startPreview(song.audioUrl, {
      startRatio: 0.25,
      durationSec: 18,
      volume: 0.55,
      onStateChange: ({ playing, loading, error }) => {
        if (error) {
          state.previewPlayingUrl = '';
          els.previewVinyl.classList.remove('is-playing');
          els.previewAudioBtn.classList.remove('is-playing');
          els.previewAudioBtn.textContent = '🔊 试听片段';
          showToast(`试听失败：${error}`);
          return;
        }
        if (loading) {
          els.previewAudioBtn.classList.add('is-playing');
          els.previewAudioBtn.textContent = '⏳ 缓冲中…';
          return;
        }
        if (playing) {
          if (state.previewPlayingUrl !== song.audioUrl) return;
          els.previewVinyl.classList.add('is-playing');
          els.previewAudioBtn.classList.add('is-playing');
          els.previewAudioBtn.textContent = '⏹ 停止试听';
        } else {
          state.previewPlayingUrl = '';
          els.previewVinyl.classList.remove('is-playing');
          els.previewAudioBtn.classList.remove('is-playing');
          els.previewAudioBtn.textContent = '🔊 试听片段';
        }
      },
    });
  });

  els.previewPlayBtn.addEventListener('click', () => openSelectedSongIn('play', { autoPlay: true }));
  els.previewEditBtn.addEventListener('click', () => openSelectedSongIn('editor'));
  els.mobileEditChartBtn.addEventListener('click', () => openSelectedSongIn('editor'));
  els.mobilePreviewScrollCue.addEventListener('click', () => {
    els.deckDetailsFold.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  els.previewOpenRankBtn.addEventListener('click', () => {
    if (!state.selectedOptionId) return;
    state.rankSelectedChartId = state.selectedOptionId;
    state.activeRankTab = 'chart';
    document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((b) => {
      const act = b.dataset.rankTab === 'chart';
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    switchView('rank');
  });

  // 游玩视图控制
  els.btnStartGame.addEventListener('click', () => {
    if (!state.activeChart) return;
    requestStartPlay(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnRetryPreload.addEventListener('click', () => {
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, state.lastPlayFromMs || 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnStartEdit.addEventListener('click', () => {
    if (state.activeChart) openSongInEditorById(state.activeChart.songId);
  });
  els.btnStartToSelect.addEventListener('click', () => switchView('select'));
  els.btnRetryGame.addEventListener('click', () => {
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnResultToChartRank.addEventListener('click', () => {
    if (state.lastFinishedChartId) {
      state.rankSelectedChartId = state.lastFinishedChartId;
      state.activeRankTab = 'chart';
      document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((b) => {
        const act = b.dataset.rankTab === 'chart';
        b.classList.toggle('active', act);
        b.setAttribute('aria-selected', act ? 'true' : 'false');
      });
    }
    switchView('rank');
  });
  els.btnResultToEditor.addEventListener('click', () => {
    if (state.activeChart) openSongInEditorById(state.activeChart.songId);
  });
  els.btnResultToSelect.addEventListener('click', () => switchView('select'));
  els.btnPauseGame.addEventListener('click', () => engine.togglePause());
  els.btnRestartGame.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnOpenPlaySettings.addEventListener('click', openPlaySettingsDialog);
  els.btnStartSettings.addEventListener('click', openPlaySettingsDialog);
  els.btnPcResume.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    if (engine.running && engine.paused) engine.togglePause();
  });
  els.btnPcPauseSettings.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    openPlaySettingsDialog();
  });
  els.btnPcPauseRestart.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    if (state.activeChart) runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnPcPauseExit.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    switchView('select');
  });

  // 手机悬浮暂停抽屉、开局前设置与横屏引导
  const bindSpeedInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.speed = clampNum(inputEl.value, 1.2, 12.0, DEFAULT_SETTINGS.speed);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  const bindTiltInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.perspectiveTilt = clampNum(inputEl.value, 0, 52, DEFAULT_SETTINGS.perspectiveTilt);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  const bindOffsetInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.offset = clampNum(inputEl.value, -200, 200, DEFAULT_SETTINGS.offset);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };

  bindSpeedInput(els.mobileSpeedRange);
  bindSpeedInput(els.startSpeedRange);
  bindTiltInput(els.mobileTiltRange);
  bindTiltInput(els.startTiltRange);
  bindOffsetInput(els.mobileOffsetRange);
  bindOffsetInput(els.startOffsetRange);

  if (els.mobilePauseBtn) {
    els.mobilePauseBtn.addEventListener('click', () => {
      if (engine.running && !engine.paused) engine.togglePause();
      applySettingsToEngineAndUi();
      els.mobilePauseSheet.hidden = false;
    });
    els.mobileResumeBtn.addEventListener('click', () => {
      els.mobilePauseSheet.hidden = true;
      if (engine.running && engine.paused) engine.togglePause();
    });
    els.mobileRestartBtn.addEventListener('click', () => {
      els.mobilePauseSheet.hidden = true;
      if (state.activeChart) runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
    });
    els.mobileExitToSelectBtn.addEventListener('click', () => {
      els.mobilePauseSheet.hidden = true;
      switchView('select');
    });
  }
  if (els.btnEnterLandscape) {
    els.btnEnterLandscape.addEventListener('click', async () => {
      try {
        await document.documentElement.requestFullscreen?.();
        await screen.orientation?.lock?.('landscape');
      } catch {}
      updateLandscapeGate();
      if (isMobilePortraitLocked() && els.portraitGateTip) {
        els.portraitGateTip.textContent = '未能自动旋转，请先关闭系统竖屏/旋转锁定，然后手动横握手机即可自动解锁。';
      }
    });
  }

  // 排行与段位视图事件
  document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeRankTab = btn.dataset.rankTab;
      document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((b) => {
        const act = b === btn;
        b.classList.toggle('active', act);
        b.setAttribute('aria-selected', act ? 'true' : 'false');
      });
      renderRankBoard();
    });
  });
  els.rankChartSelect.addEventListener('change', () => {
    state.rankSelectedChartId = els.rankChartSelect.value;
    renderRankBoard();
  });
  els.rankScoreModeFilter.addEventListener('change', () => {
    state.rankScoreMode = els.rankScoreModeFilter.value;
    renderRankBoard();
  });
  els.rankScoreDiffFilter.addEventListener('change', () => {
    state.rankScoreDiff = els.rankScoreDiffFilter.value;
    renderRankBoard();
  });
  els.rankScoreSortSelect.addEventListener('change', () => {
    state.rankScoreSort = els.rankScoreSortSelect.value;
    renderRankBoard();
  });
  els.rankRefreshBtn.addEventListener('click', () => renderRankView());

  els.rankRecommendList.addEventListener('click', (e) => {
    const card = e.target.closest('.rec-chart-card[data-rec-song-id]');
    if (!card) return;
    const songId = Number(card.dataset.recSongId);
    const chartId = card.dataset.recChartId || '';
    state.activeTab = 'all';
    state.activeModeFilter = 'ALL';
    state.activeLang = '';
    state.activeTag = '';
    state.searchQuery = '';
    els.songSearchInput.value = '';
    els.songTagFilter.value = '';
    els.modeFilterPills.querySelectorAll('.mode-chip').forEach((c) => c.classList.toggle('active', c.dataset.modeFilter === 'ALL'));
    document.querySelectorAll('.hall-tab[data-tab]').forEach((b) => {
      const act = b.dataset.tab === 'all';
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    switchView('select');
    renderSongList({ resetVisible: true });
    const idx = state.filteredSongs.findIndex((s) => Number(s.song_id) === songId);
    if (idx >= state.visibleCount) {
      state.visibleCount = Math.min(state.filteredSongs.length, idx + 20);
      renderSongList({ resetVisible: false });
    }
    selectSong(songId, { preferredChartId: chartId, scrollIntoView: true });
  });

  // 游玩设置持久化
  bindSpeedInput(els.speedRange);
  const bumpSpeed = (delta) => {
    state.settings.speed = Math.round(clampNum(state.settings.speed + delta, 1.2, 12.0, DEFAULT_SETTINGS.speed) * 10) / 10;
    applySettingsToEngineAndUi();
    saveSettings();
  };
  els.speedDecFastBtn.addEventListener('click', () => bumpSpeed(-0.5));
  els.speedDecBtn.addEventListener('click', () => bumpSpeed(-0.1));
  els.speedIncBtn.addEventListener('click', () => bumpSpeed(0.1));
  els.speedIncFastBtn.addEventListener('click', () => bumpSpeed(0.5));

  // 主题与掉落样式工坊事件（点击整套主题一键联动底座 / Fever / 音符 / 长条 / 预警）
  const applyFullPlayTheme = (themeId) => {
    const t = getPlayTheme(themeId);
    state.settings.playTheme = t.id;
    if (t.preset) {
      state.settings.deckStyle = getDeckStyle(t.preset.deckStyle).id;
      state.settings.feverStyle = getFeverStyle(t.preset.feverStyle).id;
      state.settings.noteSkin = getNoteSkin(t.preset.noteSkin).id;
      state.settings.holdStyle = getHoldStyle(t.preset.holdStyle).id;
      state.settings.sideAlertStyle = getSideAlertStyle(t.preset.sideAlertStyle).id;
    }
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换整套主题：${t.name}（已联动配套底座、Fever 与音符）`);
  };
  let inspectingConceptThemeId = null;
  const openConceptPreview = (themeId) => {
    const t = getPlayTheme(themeId);
    inspectingConceptThemeId = t.id;
    els.conceptPreviewTitle.textContent = `${t.name} · 概念原画`;
    els.conceptPreviewDesc.textContent = t.desc;
    els.conceptPreviewImg.src = t.conceptUrl || '';
    els.conceptPreviewImg.alt = `${t.name} 整套概念设计原画`;
    if (!els.conceptPreviewDialog.open) els.conceptPreviewDialog.showModal();
  };
  els.conceptPreviewApplyBtn.addEventListener('click', () => {
    if (inspectingConceptThemeId) {
      if (inspectingConceptThemeId.startsWith('mobile-')) {
        state.settings.mobileTheme = getMobileTheme(inspectingConceptThemeId).id;
        applySettingsToEngineAndUi();
        saveSettings();
        showToast(`已切换手机主题：${getMobileTheme(state.settings.mobileTheme).name}`);
      } else {
        applyFullPlayTheme(inspectingConceptThemeId);
      }
    }
    els.conceptPreviewDialog.close();
  });
  els.mobileThemeQuickSelect?.addEventListener('change', () => {
    state.settings.mobileTheme = getMobileTheme(els.mobileThemeQuickSelect.value).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换手机舞台皮肤：${getMobileTheme(state.settings.mobileTheme).name}`);
  });
  els.mobileThemeGrid?.addEventListener('click', (e) => {
    const inspectBtn = e.target.closest('[data-inspect-mobile-concept]');
    if (inspectBtn) {
      e.stopPropagation();
      const mt = getMobileTheme(inspectBtn.dataset.inspectMobileConcept);
      if (!mt.conceptUrl) return;
      inspectingConceptThemeId = mt.id;
      els.conceptPreviewTitle.textContent = `${mt.name} · 概念原画`;
      els.conceptPreviewDesc.textContent = mt.desc;
      els.conceptPreviewImg.src = mt.conceptUrl;
      els.conceptPreviewImg.alt = `${mt.name} 手机横屏效果图`;
      if (!els.conceptPreviewDialog.open) els.conceptPreviewDialog.showModal();
      return;
    }
    const card = e.target.closest('[data-mobile-theme]');
    if (!card) return;
    state.settings.mobileTheme = getMobileTheme(card.dataset.mobileTheme).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换手机舞台皮肤：${getMobileTheme(state.settings.mobileTheme).name}`);
  });
  els.themePresetGrid.addEventListener('click', (e) => {
    const inspectBtn = e.target.closest('[data-inspect-concept]');
    if (inspectBtn) {
      e.stopPropagation();
      openConceptPreview(inspectBtn.dataset.inspectConcept);
      return;
    }
    const card = e.target.closest('[data-play-theme]');
    if (!card) return;
    applyFullPlayTheme(card.dataset.playTheme);
  });
  els.themePresetGrid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('[data-inspect-concept]')) return;
    const card = e.target.closest('[data-play-theme]');
    if (!card) return;
    e.preventDefault();
    applyFullPlayTheme(card.dataset.playTheme);
  });
  const previewStageEl = els.themePreviewCanvas?.parentElement;
  if (previewStageEl) {
    previewStageEl.addEventListener('contentvisibilityautostatechange', (ev) => {
      if (ev.skipped) stopThemePreviewLoop();
      else if (state.view === 'theme' && !document.hidden) startThemePreviewLoop();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopThemePreviewLoop();
    else if (state.view === 'theme') startThemePreviewLoop();
  });
  if (els.deckStyleGrid) {
    els.deckStyleGrid.addEventListener('click', (e) => {
      const card = e.target.closest('[data-deck-style]');
      if (!card) return;
      state.settings.deckStyle = getDeckStyle(card.dataset.deckStyle).id;
      applySettingsToEngineAndUi();
      saveSettings();
      showToast(`已切换机台底座：${getDeckStyle(state.settings.deckStyle).name}`);
    });
  }
  if (els.feverStyleGrid) {
    els.feverStyleGrid.addEventListener('click', (e) => {
      const card = e.target.closest('[data-fever-style]');
      if (!card) return;
      state.settings.feverStyle = getFeverStyle(card.dataset.feverStyle).id;
      applySettingsToEngineAndUi();
      saveSettings();
      showToast(`已切换 Fever 能量槽：${getFeverStyle(state.settings.feverStyle).name}`);
    });
  }
  els.noteSkinGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-note-skin]');
    if (!card) return;
    state.settings.noteSkin = getNoteSkin(card.dataset.noteSkin).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换掉落音符：${getNoteSkin(state.settings.noteSkin).name}`);
  });
  els.holdStyleGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-hold-style]');
    if (!card) return;
    state.settings.holdStyle = getHoldStyle(card.dataset.holdStyle).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换长条样式：${getHoldStyle(state.settings.holdStyle).name}`);
  });
  els.sideAlertGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-side-alert]');
    if (!card) return;
    state.settings.sideAlertStyle = getSideAlertStyle(card.dataset.sideAlert).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换侧键预警风格：${getSideAlertStyle(state.settings.sideAlertStyle).name}`);
  });
  els.themePreviewModeBtn.addEventListener('click', () => {
    state.themePreviewMode = state.themePreviewMode === '6B' ? '4B' : '6B';
    syncThemeStudioUi();
    startThemePreviewLoop();
  });
  els.themeResetBtn.addEventListener('click', () => {
    state.settings.playTheme = DEFAULT_VISUAL_STYLE.playTheme;
    state.settings.deckStyle = DEFAULT_VISUAL_STYLE.deckStyle;
    state.settings.feverStyle = DEFAULT_VISUAL_STYLE.feverStyle;
    state.settings.noteSkin = DEFAULT_VISUAL_STYLE.noteSkin;
    state.settings.holdStyle = DEFAULT_VISUAL_STYLE.holdStyle;
    state.settings.sideAlertStyle = DEFAULT_VISUAL_STYLE.sideAlertStyle;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast('已恢复默认外观（森系枼绿 · 森系唱片台 · 森系花叶绽放 · 经典光条）');
  });
  bindOffsetInput(els.offsetRange);
  els.hitVolumeRange.addEventListener('input', () => {
    state.settings.hitVolume = Number(els.hitVolumeRange.value);
    engine.hitVolume = state.settings.hitVolume / 100;
    els.hitVolumeValue.textContent = `${state.settings.hitVolume}%`;
    saveSettings();
  });
  els.laneCoverRange.addEventListener('input', () => {
    state.settings.laneCover = Number(els.laneCoverRange.value);
    engine.laneCover = state.settings.laneCover / 100;
    els.laneCoverValue.textContent = `${state.settings.laneCover}%`;
    engine.renderFrame();
    saveSettings();
  });
  const bindScrollWarnInput = (inputEl) => {
    inputEl?.addEventListener('input', () => {
      state.settings.scrollWarnSec = Math.round(clampNum(inputEl.value, 0.5, 5.0, DEFAULT_SETTINGS.scrollWarnSec) * 10) / 10;
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  bindScrollWarnInput(els.scrollWarnRange);
  bindScrollWarnInput(els.mobileScrollWarnRange);
  els.bgBrightnessRange.addEventListener('input', () => {
    state.settings.bgBrightness = clampNum(els.bgBrightnessRange.value, 0, 100, DEFAULT_SETTINGS.bgBrightness);
    applySettingsToEngineAndUi();
    saveSettings();
  });
  els.autoFeverCheck.addEventListener('change', () => {
    state.settings.autoFever = els.autoFeverCheck.checked;
    engine.autoFever = state.settings.autoFever;
    saveSettings();
  });
  els.hitSoundCheck.addEventListener('change', () => {
    state.settings.hitSound = els.hitSoundCheck.checked;
    engine.hitSound = state.settings.hitSound;
    saveSettings();
  });
  els.showJudgeHudCheck.addEventListener('change', () => {
    state.settings.showJudgeHud = els.showJudgeHudCheck.checked;
    els.pcJudgeFloat.hidden = !state.settings.showJudgeHud;
    saveSettings();
  });

  // 存档弹窗事件
  const showArchiveErr = (msg) => {
    els.archiveDialogError.textContent = msg;
    els.archiveDialogError.hidden = false;
  };
  const finishArchiveBind = (msg) => {
    showToast(msg);
    refreshAfterArchiveChange();
    const pending = state.pendingPlayAction;
    state.pendingPlayAction = null;
    els.archivePromptDialog.close();
    if (pending) pending();
  };

  els.btnLoadArchive.addEventListener('click', async () => {
    els.archiveDialogError.hidden = true;
    const raw = els.loadArchiveNameInput.value.trim();
    const check = djxslArchiveStore.validateArchiveName(raw);
    if (check.error) { showArchiveErr(check.error); return; }
    els.btnLoadArchive.disabled = true;
    try {
      const res = await djxslArchiveStore.loadExistingArchive(check.name);
      els.loadArchiveNameInput.value = '';
      finishArchiveBind(`已读取存档「${res.name}」（收藏 ${res.favoriteCount} / 成绩 ${res.scoreCount}）`);
    } catch (err) {
      showArchiveErr(err.message || '读取存档失败，请检查存档名或网络。');
    } finally {
      els.btnLoadArchive.disabled = false;
    }
  });

  els.btnCreateArchive.addEventListener('click', async () => {
    els.archiveDialogError.hidden = true;
    const raw = els.createArchiveNameInput.value.trim();
    const check = djxslArchiveStore.validateArchiveName(raw);
    if (check.error) { showArchiveErr(check.error); return; }
    els.btnCreateArchive.disabled = true;
    try {
      const res = await djxslArchiveStore.createNewArchive(check.name);
      els.createArchiveNameInput.value = '';
      finishArchiveBind(`已新建并绑定存档「${res.name}」`);
    } catch (err) {
      if (err?.code === 'ARCHIVE_EXISTS') {
        showArchiveErr(`存档「${check.name}」已存在，请换一个名称，或在左侧「读取已有存档」中载入。`);
      } else {
        showArchiveErr(err.message || '新建存档失败，请稍后重试。');
      }
    } finally {
      els.btnCreateArchive.disabled = false;
    }
  });

  els.archiveSyncNowBtn.addEventListener('click', async () => {
    els.archiveDialogError.hidden = true;
    els.archiveSyncNowBtn.disabled = true;
    try {
      const res = await djxslArchiveStore.syncNow();
      if (res.synced) {
        showToast(`存档「${res.name}」已同步至云端`);
        refreshAfterArchiveChange();
      } else {
        showArchiveErr(`同步失败：${res.error || '当前处于离线状态'}`);
      }
    } finally {
      els.archiveSyncNowBtn.disabled = false;
    }
  });

  els.btnPlayWithoutArchive.addEventListener('click', () => {
    state.skipArchivePrompt = true;
    const pending = state.pendingPlayAction;
    state.pendingPlayAction = null;
    els.archivePromptDialog.close();
    if (pending) pending();
  });

  els.archivePromptDialog.addEventListener('close', () => { state.pendingPlayAction = null; });

  // 校准向导事件
  els.openOffsetCalibBtn.addEventListener('click', openOffsetCalibDialog);
  els.calibStartBtn.addEventListener('click', startCalibration);
  els.calibTapBtn.addEventListener('click', () => calibrator.tap());
  els.calibApplyBtn.addEventListener('click', () => {
    if (state.calibRecommendMs === null) return;
    state.settings.offset = state.calibRecommendMs;
    applySettingsToEngineAndUi();
    saveSettings();
    els.offsetCalibDialog.close();
    showToast(`已应用推荐判定偏移：${state.calibRecommendMs >= 0 ? '+' : ''}${state.calibRecommendMs} ms`);
  });
  els.offsetCalibDialog.addEventListener('close', () => calibrator.stop());
  els.offsetCalibDialog.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !els.calibTapBtn.disabled) {
      e.preventDefault();
      calibrator.tap();
    }
  });

  // 统一游玩设置弹窗内嵌自定义键位事件
  els.playSettingsDialog.addEventListener('click', (e) => {
    const slot = e.target.closest('.keybind-slot');
    if (!slot) {
      if (state.listeningSlot && e.target.closest('input, select')) {
        state.listeningSlot = null;
        els.keybindHintText.textContent = '已取消当前键位监听。';
        renderKeybindDialog();
      }
      return;
    }
    const nextGroup = slot.dataset.group;
    const nextIndex = Number(slot.dataset.index);
    if (state.listeningSlot && state.listeningSlot.group === nextGroup && state.listeningSlot.index === nextIndex) {
      state.listeningSlot = null;
      els.keybindHintText.textContent = '已取消当前键位监听。';
      renderKeybindDialog();
      return;
    }
    state.listeningSlot = { group: nextGroup, index: nextIndex };
    els.keybindHintText.textContent = '请按下你想要绑定的键盘按键（按 Esc 取消）…';
    renderKeybindDialog();
  });
  // 使用 window 捕获阶段监听，避免 DOM 重绘失焦或其他控件拦截导致改键无响应
  window.addEventListener('keydown', (e) => {
    if (!els.playSettingsDialog?.open || !state.listeningSlot) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      state.listeningSlot = null;
      els.keybindHintText.textContent = '已取消当前键位监听。';
      renderKeybindDialog();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.repeat) return;

    const { group, index } = state.listeningSlot;
    const code = String(e.code || '').trim();
    const forbidden = new Set([
      '', 'Unidentified', 'Space', 'KeyR', 'Tab',
      'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight',
      'ContextMenu', 'PrintScreen', 'CapsLock', 'NumLock', 'ScrollLock', 'Pause',
    ]);
    if (forbidden.has(code)) {
      els.keybindHintText.textContent = `键位 ${formatKeyCodeShort(code || '未知按键')} 不可用于绑定（保留或系统键），请换一个按键。`;
      return;
    }

    // 4B 与 6B 键位完全独立命名空间：改 4B（含 side4B）绝不与 6B（含 side6B）冲突！
    const is4BNamespace = group === '4B' || group === 'side4B';
    const peerGroup = is4BNamespace
      ? (group === '4B' ? 'side4B' : '4B')
      : (group === '6B' ? 'side6B' : '6B');
    const modeTag = is4BNamespace ? '4B' : '6B';

    const labelOf = (grp, idx) => {
      if (grp === 'side4B') return idx === 0 ? '4B 左' : '4B 右';
      if (grp === 'side6B') return idx === 0 ? '6B 左' : '6B 右';
      return `${grp} L${idx + 1}`;
    };

    const groupArr = state.settings.keyBindings[group];
    const peerArr = state.settings.keyBindings[peerGroup];
    const prevCode = groupArr[index];
    const sameGroupDupIdx = groupArr.findIndex((c, i) => i !== index && c === code);
    const peerDupIdx = peerArr.findIndex((c) => c === code);
    let msg = `已将 ${labelOf(group, index)} 绑定为 ${formatKeyCodeShort(code)} 并保存。`;
    if (sameGroupDupIdx >= 0) {
      groupArr[sameGroupDupIdx] = prevCode;
      groupArr[index] = code;
      msg = `已在 ${modeTag} 内互换 ${labelOf(group, index)} 与 ${labelOf(group, sameGroupDupIdx)}（${formatKeyCodeShort(code)} ↔ ${formatKeyCodeShort(prevCode)}）。`;
    } else if (peerDupIdx >= 0) {
      peerArr[peerDupIdx] = prevCode;
      groupArr[index] = code;
      msg = `已在 ${modeTag} 内互换 ${labelOf(group, index)} 与 ${labelOf(peerGroup, peerDupIdx)}（${formatKeyCodeShort(code)} ↔ ${formatKeyCodeShort(prevCode)}）。`;
    } else {
      groupArr[index] = code;
    }

    state.listeningSlot = null;
    applySettingsToEngineAndUi();
    saveSettings();
    renderKeybindDialog();
    els.keybindHintText.textContent = msg;
    showToast(msg);
  }, true);
  els.playSettingsDialog.addEventListener('cancel', (e) => {
    if (!state.listeningSlot) return;
    e.preventDefault();
    state.listeningSlot = null;
    els.keybindHintText.textContent = '已取消当前键位监听。';
    renderKeybindDialog();
  });
  els.playSettingsDialog.addEventListener('close', () => {
    state.listeningSlot = null;
    if (state.settingsOpenedFromPause && engine.running && engine.paused && !els.offsetCalibDialog.open) {
      updatePcPauseOverlay(true);
    }
    state.settingsOpenedFromPause = false;
  });
  els.keybindResetBtn.addEventListener('click', () => {
    state.settings.keyBindings = structuredClone(DEFAULT_KEY_BINDINGS);
    state.listeningSlot = null;
    applySettingsToEngineAndUi();
    saveSettings();
    renderKeybindDialog();
    els.keybindHintText.textContent = '已恢复默认键位。';
    showToast('已恢复默认键位。');
  });

  // 编辑器控制
  els.editorSongSelect.addEventListener('change', () => openSongInEditorById(Number(els.editorSongSelect.value)));
  els.editorModeSelect.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.setMode(els.editorModeSelect.value);
    syncEditorSpanVisibility(editor.chart.mode);
    syncActiveHeader();
    els.editorStatsLabel.textContent = formatEditorStats(editor.chart);
  });
  els.editorDifficultyInput.addEventListener('change', () => {
    if (editor.chart) editor.chart.difficulty = els.editorDifficultyInput.value.toUpperCase();
  });
  els.editorLevelInput.addEventListener('change', () => {
    if (!editor.chart) return;
    const lvl = clampNum(els.editorLevelInput.value, 1, 18, 6);
    els.editorLevelInput.value = String(lvl);
    editor.setLevel(lvl);
    syncActiveHeader();
  });
  els.editorBpmInput.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.chart.bpm = clampNum(els.editorBpmInput.value, 40, 300, 128);
    syncActiveHeader();
    editor.render();
  });
  els.editorOffsetInput.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.chart.offsetMs = Number(els.editorOffsetInput.value) || 0;
    editor.render();
  });
  els.editorSnapSelect.addEventListener('change', () => {
    editor.snapDiv = Number(els.editorSnapSelect.value) || 4;
    editor.render();
  });
  els.editorZoomRange.addEventListener('input', () => {
    editor.pxPerMs = Number(els.editorZoomRange.value) || 0.28;
    editor.render();
  });

  els.toolPlaceBtn.addEventListener('click', () => {
    editor.tool = 'place';
    els.toolPlaceBtn.classList.add('active');
    els.toolEraseBtn.classList.remove('active');
  });
  els.toolEraseBtn.addEventListener('click', () => {
    editor.tool = 'erase';
    els.toolEraseBtn.classList.add('active');
    els.toolPlaceBtn.classList.remove('active');
  });
  document.querySelectorAll('.note-type-btn[data-note-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const noteType = btn.dataset.noteType;
      if (typeof editor.setPlaceNoteType === 'function') {
        editor.setPlaceNoteType(noteType);
      } else {
        editor.placeNoteType = noteType;
      }
      document.querySelectorAll('.note-type-btn[data-note-type]').forEach((b) => b.classList.toggle('active', b === btn));
      editor.tool = 'place';
      els.toolPlaceBtn.classList.add('active');
      els.toolEraseBtn.classList.remove('active');
    });
  });
  document.querySelectorAll('.span-btn[data-span]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const span = Number(btn.dataset.span) || 1;
      if (typeof editor.setPlaceSpan === 'function') editor.setPlaceSpan(span);
      document.querySelectorAll('.span-btn[data-span]').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });

  els.editorUndoBtn.addEventListener('click', () => editor.undo());
  els.editorRedoBtn.addEventListener('click', () => editor.redo());
  els.editorAutoDraftBtn.addEventListener('click', () => editor.autoDraftFromBuffer());
  els.editorClearBtn.addEventListener('click', () => {
    if (window.confirm('确认清空当前谱面中的全部音符吗？（可 Ctrl+Z 撤销）')) editor.clearNotes();
  });

  els.editorPlayBtn.addEventListener('click', () => editor.togglePlay());
  els.editorStopBtn.addEventListener('click', () => editor.seekTo(0));
  els.editorMetronomeCheck.addEventListener('change', () => { editor.metronome = els.editorMetronomeCheck.checked; });
  els.editorNoteTickCheck.addEventListener('change', () => { editor.noteTick = els.editorNoteTickCheck.checked; });

  els.editorTestFromHereBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    const errors = validateChart(editor.chart);
    if (errors.length) { showToast(`谱面存在问题：${errors[0]}`); return; }
    const startMs = Math.max(0, editor.playheadMs);
    const liveChart = normalizeChart(editor.chart);
    runPlayWithPreload(liveChart, startMs, { isOfficial: false });
  });
  els.editorTestFullBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    const liveChart = normalizeChart(editor.chart);
    requestStartPlay(liveChart, 0, { isOfficial: false });
  });

  els.editorSaveLocalBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    try {
      const normalized = normalizeChart(editor.chart);
      localStorage.setItem(draftKeyFor(normalized.songId), JSON.stringify(normalized));
      invalidateDraftCache(normalized.songId);
      renderSongList({ resetVisible: false });
      if (Number(state.selectedSongId) === Number(normalized.songId)) {
        selectSong(normalized.songId, { preferredChartId: `draft:${normalized.songId}` });
      }
      showToast('谱面草稿已保存到当前浏览器');
    } catch {
      showToast('保存失败：localStorage 空间不足');
    }
  });

  els.editorLoadProtoBtn.addEventListener('click', async () => {
    const curSong = editor.chart ? state.songById.get(Number(editor.chart.songId)) : null;
    const curBuiltins = curSong ? getBuiltinChartsForSong(curSong) : [];
    const targetMeta = curBuiltins[0] || state.manifest.charts[0];
    if (!targetMeta) { showToast('当前没有可用的内置谱面'); return; }
    const targetSong = state.songById.get(Number(targetMeta.songId)) || curSong;
    try {
      const fresh = await fetchBuiltinChart(targetMeta, targetSong);
      localStorage.removeItem(draftKeyFor(fresh.songId));
      invalidateDraftCache(fresh.songId);
      state.activeChartIsOfficial = true;
      await editor.setChart(fresh);
      syncEditorInputs(fresh);
      updateEditorRestoreBtn(targetSong);
      renderSongList({ resetVisible: false });
      showToast(`已恢复《${fresh.displaySongName}》默认内置谱面`);
    } catch (err) {
      showToast(`恢复失败：${err.message || err}`);
    }
  });

  els.editorExportBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    downloadChartJson(editor.chart);
    showToast('已导出 JSON 谱面文件');
  });
  els.editorCopyBtn.addEventListener('click', async () => {
    if (!editor.chart) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(normalizeChart(editor.chart), null, 2));
      showToast('谱面 JSON 已复制到剪贴板');
    } catch {
      showToast('复制失败，请使用导出 JSON');
    }
  });
  els.editorImportBtn.addEventListener('click', () => els.editorImportFile.click());

  // v0.5：玩法修饰器切换（开局浮层 + 设置弹窗双向同步）
  document.querySelectorAll('.mod-pill[data-mod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const modKey = btn.dataset.mod;
      if (!modKey) return;
      state.settings.modifiers = state.settings.modifiers || {};
      state.settings.modifiers[modKey] = !state.settings.modifiers[modKey];
      engine.setModifiers(state.settings.modifiers);
      saveSettings();
      syncModifierButtonsUi();
      updateAllRankedBoxes();
    });
  });

  // v0.5：打击音效包 / 试听 / 歌词开关 / 语音彩蛋 / 新手引导
  els.hitsoundPackSelect?.addEventListener('change', () => {
    state.settings.hitsoundPack = els.hitsoundPackSelect.value || 'auto';
    engine.setHitSoundPack(state.settings.hitsoundPack);
    saveSettings();
    engine.previewHitSoundPack(state.settings.hitsoundPack);
  });
  els.btnPreviewHitsound?.addEventListener('click', () => {
    engine.previewHitSoundPack(state.settings.hitsoundPack || 'auto');
  });
  els.lyricsSyncCheck?.addEventListener('change', () => {
    state.settings.lyricsSync = Boolean(els.lyricsSyncCheck.checked);
    if (els.mobileLyricsSyncCheck) els.mobileLyricsSyncCheck.checked = state.settings.lyricsSync;
    engine.setLyricsState({ show: state.settings.lyricsSync });
    updatePcMvLyrics(lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0)));
    saveSettings();
  });
  els.btnLyricMinus?.addEventListener('click', () => {
    lyricsSync.adjustOffset(-0.5);
    const info = lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0));
    engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: info });
    updatePcMvLyrics(info);
  });
  els.btnLyricPlus?.addEventListener('click', () => {
    lyricsSync.adjustOffset(0.5);
    const info = lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0));
    engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: info });
    updatePcMvLyrics(info);
  });
  els.mobileLyricsSyncCheck?.addEventListener('change', () => {
    state.settings.lyricsSync = Boolean(els.mobileLyricsSyncCheck.checked);
    if (els.lyricsSyncCheck) els.lyricsSyncCheck.checked = state.settings.lyricsSync;
    engine.setLyricsState({ show: state.settings.lyricsSync });
    saveSettings();
  });
  els.voiceEasterCheck?.addEventListener('change', () => {
    state.settings.voiceEaster = Boolean(els.voiceEasterCheck.checked);
    saveSettings();
  });
  els.btnPreviewVoiceEaster?.addEventListener('click', () => {
    void voiceEaster.preview({ volume: Math.max(0.45, state.settings.hitVolume / 100), onCaption: showVoiceCaption });
  });
  els.btnOpenPcTutorial?.addEventListener('click', () => {
    if (els.playSettingsDialog?.open) els.playSettingsDialog.close();
    try { els.pcTutorialDialog?.showModal(); } catch { els.pcTutorialDialog?.setAttribute('open', ''); }
  });
  els.btnClosePcTutorial?.addEventListener('click', () => {
    state.settings.pcTutorialSeen = true;
    saveSettings();
    els.pcTutorialDialog?.close();
  });

  // v0.5：社区自制谱上传（默认 pending，仅本人可见）
  els.editorUploadCommunityBtn?.addEventListener('click', async () => {
    if (!editor.chart) return;
    const chart = normalizeChart(editor.chart);
    if (!Array.isArray(chart.notes) || chart.notes.length < 10) {
      els.editorUploadStatusText.textContent = '⚠ 至少需要 10 个音符才能投稿审核。';
      showToast('至少需要 10 个音符才能投稿审核');
      return;
    }
    const charter = (els.editorCharterInput?.value || djxslArchiveStore.getActiveArchiveName() || '匿名谱师').trim().slice(0, 24);
    const description = (els.editorRemarkInput?.value || '').trim().slice(0, 120);
    els.editorUploadCommunityBtn.disabled = true;
    els.editorUploadStatusText.textContent = '正在上传至服务器等待审核…';
    try {
      saveLocalDraft(chart);
      const res = await fetch(COMMUNITY_API_URL, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-djxsl-visitor': getVisitorId(),
        },
        body: JSON.stringify({
          title: chart.displaySongName || chart.songTitle || `歌曲 ${chart.songId}`,
          charter,
          description,
          chart,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      state.communityMine.unshift(data.item);
      state.communityChartCache.set(data.item.id, chart);
      updateHallTabCounts();
      renderSongList({ resetVisible: false });
      els.editorUploadStatusText.textContent = '✅ 上传成功！当前为「待审核」状态，仅你本地可见；管理员通过后将全服公开。';
      showToast('投稿成功，待管理员审核通过后公开');
    } catch (err) {
      els.editorUploadStatusText.textContent = `❌ 上传失败：${err.message || err}`;
      showToast(`上传失败：${err.message || err}`);
    } finally {
      els.editorUploadCommunityBtn.disabled = false;
    }
  });

  // v0.5：管理员社区谱审核台（复用 /api/login token）
  const renderReviewList = () => {
    const items = state.communityAdminItems || [];
    const cPend = items.filter((x) => x.status === 'pending').length;
    const cApp = items.filter((x) => x.status === 'approved').length;
    const cRej = items.filter((x) => x.status === 'rejected').length;
    if (els.reviewCountPending) els.reviewCountPending.textContent = String(cPend);
    if (els.reviewCountApproved) els.reviewCountApproved.textContent = String(cApp);
    if (els.reviewCountRejected) els.reviewCountRejected.textContent = String(cRej);
    const filtered = items.filter((x) => x.status === state.activeReviewTab);
    if (!filtered.length) {
      els.reviewListContainer.innerHTML = '<div class="rank-empty">当前分类暂无投稿</div>';
      return;
    }
    els.reviewListContainer.innerHTML = filtered.map((item) => `
      <div class="review-item-card" data-cid="${esc(item.id)}">
        <div class="review-item-head">
          <span class="review-item-title">${esc(item.songTitle || item.title)} · ${esc(item.mode)} Lv.${esc(item.level)}</span>
          <span class="status-chip is-${esc(item.status)}">${item.status === 'approved' ? '已公开' : item.status === 'rejected' ? '已驳回' : '待审核'}</span>
        </div>
        <div class="review-item-meta">谱师：${esc(item.charter)} · 音符 ${esc(item.noteCount)} · BPM ${esc(item.bpm)} · ${esc(formatRelativeDate(item.submittedAt))}${item.description ? ` · ${esc(item.description)}` : ''}${item.rejectReason ? `<br>驳回原因：${esc(item.rejectReason)}` : ''}</div>
        <div class="review-item-actions">
          <button type="button" class="btn btn-xs" data-rev-act="play" data-cid="${esc(item.id)}">▶ 试玩</button>
          ${item.status !== 'approved' ? `<button type="button" class="btn btn-xs btn-primary" data-rev-act="approve" data-cid="${esc(item.id)}">✅ 通过并公开</button>` : `<button type="button" class="btn btn-xs" data-rev-act="unpublish" data-cid="${esc(item.id)}">↩ 下架为待审</button>`}
          ${item.status !== 'rejected' ? `<button type="button" class="btn btn-xs" data-rev-act="reject" data-cid="${esc(item.id)}">❌ 驳回</button>` : ''}
          <button type="button" class="btn btn-xs btn-danger" data-rev-act="delete" data-cid="${esc(item.id)}">删除</button>
        </div>
      </div>
    `).join('');
  };

  const loadAdminReviews = async () => {
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
    if (!token) {
      if (els.reviewLoginBox) els.reviewLoginBox.hidden = false;
      if (els.reviewPanelBox) els.reviewPanelBox.hidden = true;
      return;
    }
    if (els.reviewLoginBox) els.reviewLoginBox.hidden = true;
    if (els.reviewPanelBox) els.reviewPanelBox.hidden = false;
    els.reviewListContainer.innerHTML = '<div class="rank-empty">正在读取投稿队列…</div>';
    try {
      const res = await fetch(`${COMMUNITY_API_URL}?scope=admin`, {
        headers: { authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        sessionStorage.removeItem(ADMIN_TOKEN_KEY);
        els.reviewLoginBox.hidden = false;
        els.reviewPanelBox.hidden = true;
        return;
      }
      const data = await res.json();
      state.communityAdminItems = Array.isArray(data?.items) ? data.items : [];
      renderReviewList();
    } catch (err) {
      els.reviewListContainer.innerHTML = `<div class="rank-empty">加载失败：${esc(err.message || err)}</div>`;
    }
  };

  els.btnOpenCommunityReview?.addEventListener('click', () => {
    try { els.communityReviewDialog?.showModal(); } catch { els.communityReviewDialog?.setAttribute('open', ''); }
    void loadAdminReviews();
  });
  els.btnReviewLogin?.addEventListener('click', async () => {
    const user = (els.reviewUserInput?.value || '').trim();
    const pass = els.reviewPassInput?.value || '';
    els.reviewLoginErr.hidden = true;
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user, pass }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.token) throw new Error(data?.error || '登录失败');
      sessionStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      if (els.reviewPassInput) els.reviewPassInput.value = '';
      await loadAdminReviews();
    } catch (err) {
      els.reviewLoginErr.textContent = err.message || '登录失败';
      els.reviewLoginErr.hidden = false;
    }
  });
  els.btnReviewLogout?.addEventListener('click', () => {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    els.reviewLoginBox.hidden = false;
    els.reviewPanelBox.hidden = true;
  });
  els.btnReviewRefresh?.addEventListener('click', () => void loadAdminReviews());
  els.reviewTabs?.querySelectorAll('[data-review-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeReviewTab = btn.dataset.reviewTab || 'pending';
      els.reviewTabs.querySelectorAll('[data-review-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      renderReviewList();
    });
  });
  els.reviewListContainer?.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-rev-act]');
    if (!btn) return;
    const act = btn.dataset.revAct;
    const cid = btn.dataset.cid;
    const token = sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
    if (!cid || !token) return;
    try {
      if (act === 'play') {
        const res = await fetch(`${COMMUNITY_API_URL}?id=${encodeURIComponent(cid)}`, {
          headers: { authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        if (!res.ok || !data?.chart) throw new Error(data?.error || '读取谱面失败');
        const chart = normalizeChart(data.chart);
        const song = state.songById.get(Number(chart.songId));
        if (!chart.audioUrl && song?.audioUrl) chart.audioUrl = song.audioUrl;
        chart.isCommunity = true;
        els.communityReviewDialog.close();
        state.activeChart = chart;
        state.activeChartOption = { id: `cm-admin:${cid}`, kind: 'community-mine', isOfficial: false, meta: data.meta };
        state.activeChartIsOfficial = false;
        switchView('play');
        els.playResultOverlay.hidden = true;
        els.playStartOverlay.hidden = false;
        engine.setChart(chart, getPreloadedBufferFor(chart));
        void loadLyricsForChart(chart);
        showToast('已载入待审谱面试玩');
        return;
      }
      if (act === 'delete') {
        const res = await fetch(`${COMMUNITY_API_URL}?id=${encodeURIComponent(cid)}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        showToast('已删除该投稿');
      } else {
        let rejectReason = '';
        if (act === 'reject') {
          rejectReason = window.prompt('请输入驳回原因（可选）：', '节奏对齐或配置需要调整') ?? '';
        }
        const res = await fetch(COMMUNITY_API_URL, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ id: cid, action: act, rejectReason }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        showToast(act === 'approve' ? '已审核通过并全服公开' : act === 'reject' ? '已驳回投稿' : '已下架为待审');
      }
      await loadAdminReviews();
      await loadCommunityIndexes();
    } catch (err) {
      showToast(`操作失败：${err.message || err}`);
    }
  });
  els.editorImportFile.addEventListener('change', async () => {
    const file = els.editorImportFile.files?.[0];
    if (!file) return;
    try {
      const parsed = normalizeChart(JSON.parse(await file.text()));
      const errs = validateChart(parsed);
      if (errs.length) showToast(`已导入，但检测到提示：${errs[0]}`);
      else showToast(`成功导入谱面：${parsed.displaySongName} (${parsed.notes.length} 音符)`);
      state.activeChartIsOfficial = false;
      await editor.setChart(parsed);
      syncEditorInputs(parsed);
    } catch (err) {
      showToast(`导入失败：${err.message || err}`);
    } finally {
      els.editorImportFile.value = '';
    }
  });

  // 编辑器快捷键
  window.addEventListener('keydown', (e) => {
    if (state.view !== 'editor') return;
    if (document.querySelector('dialog[open]')) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (e.code === 'Space') {
      e.preventDefault();
      editor.togglePlay();
    } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) editor.redo();
      else editor.undo();
    } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
      e.preventDefault();
      editor.redo();
    }
  });

  // 跨标签页与主站同步
  window.addEventListener('storage', (e) => {
    if (e.key === FAVORITES_KEY || e.key === FAV_CURRENT_KEY) {
      refreshAfterArchiveChange();
    } else if (e.key && e.key.startsWith(STORAGE_DRAFT_PREFIX)) {
      invalidateDraftCache();
      renderSongList({ resetVisible: false });
      if (state.selectedSongId) selectSong(state.selectedSongId);
    }
  });
  window.addEventListener('favorites:shared:changed', () => updateArchiveStatusUi());

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    updateLandscapeGate();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(setupListIntersectionObserver, 180);
  });
  window.addEventListener('orientationchange', updateLandscapeGate);
  window.screen?.orientation?.addEventListener?.('change', updateLandscapeGate);
  window.visualViewport?.addEventListener?.('resize', updateLandscapeGate);
}

/* ========== URL 参数直达解析 ========== */
function findSongByDeepLink(songParam, keyParam) {
  if (songParam) {
    const id = Number(songParam);
    if (Number.isFinite(id) && state.songById.has(id)) return state.songById.get(id);
  }
  if (keyParam) {
    const needle = String(keyParam).trim();
    return state.eligibleSongs.find(
      (s) =>
        canonicalSongKeyOf(s) === needle ||
        String(s.row_key || '').trim() === needle ||
        String(s.song_name || '').trim() === needle ||
        String(s.display_song_name || '').trim() === needle
    ) || null;
  }
  return null;
}

async function loadCommunityIndexes() {
  try {
    const [pubRes, mineRes] = await Promise.all([
      fetch(COMMUNITY_API_URL, { cache: 'no-store' }).catch(() => null),
      fetch(`${COMMUNITY_API_URL}?mine=1`, { headers: { 'x-djxsl-visitor': getVisitorId() }, cache: 'no-store' }).catch(() => null),
    ]);
    if (pubRes && pubRes.ok) {
      const pubData = await pubRes.json().catch(() => null);
      state.communityApproved = Array.isArray(pubData?.items) ? pubData.items : [];
    }
    if (mineRes && mineRes.ok) {
      const mineData = await mineRes.json().catch(() => null);
      state.communityMine = Array.isArray(mineData?.items) ? mineData.items : [];
    }
    updateHallTabCounts();
    renderSongList({ resetVisible: false });
    if (state.selectedSongId) selectSong(state.selectedSongId);
  } catch {}
}

async function init() {
  document.body.dataset.platform = PLATFORM;
  document.body.dataset.view = state.view;
  state.settings = loadSettings();
  bindDomRefs();
  // 严格按本端隔离 UI：编辑器模式下拉仅暴露本端模式，绝不提供跨端切换
  if (IS_MOBILE_PLATFORM) {
    els.mobileModeBanner.hidden = true;
    if (els.previewChartBlockTitle) {
      els.previewChartBlockTitle.textContent = '可用谱面 / 难度（M8 触控）';
    }
    els.editorModeSelect.innerHTML = '<option value="M8">M8 横屏触控（8轨）</option>';
    syncEditorSpanVisibility('M8');
  } else {
    els.mobileModeBanner.hidden = true;
    els.editorModeSelect.innerHTML = '<option value="4B">4B + 侧轨</option><option value="6B">6B + 侧轨</option>';
    syncEditorSpanVisibility('4B');
  }
  setupDialogLightDismissFallback();
  setupReducedMotionSync();
  applySettingsToEngineAndUi();
  bindUiEvents();
  trainerView.mount();
  updateArchiveStatusUi();
  updateLandscapeGate();

  try {
    const [catalogResult, manifestResult] = await Promise.all([
      loadMainCatalogAndFilter(),
      loadChartManifest(undefined, { platform: PLATFORM }).catch((err) => {
        showToast(err.message || '谱面索引加载失败');
        return { charts: [], bySongId: new Map(), bySongKey: new Map(), platform: PLATFORM };
      }),
    ]);

    state.totalSongs = catalogResult.totalSongs;
    state.eligibleSongs = catalogResult.eligibleSongs;
    state.rejected = catalogResult.rejected;
    state.songById = new Map(state.eligibleSongs.map((s) => [Number(s.song_id), s]));
    state.manifest = manifestResult;
    void loadCommunityIndexes();
    void voiceEaster.init();

    aggregateLangsAndTags();
    populateEditorSongSelect();
    populateRankChartSelect();
    renderSongList({ resetVisible: true });
    setupListIntersectionObserver();

    const params = new URLSearchParams(window.location.search);
    const paramSong = params.get('song');
    const paramKey = params.get('key');
    const paramPlay = params.get('play') === '1';
    const paramChart = params.get('chart') || '';

    const linkedSong = findSongByDeepLink(paramSong, paramKey);
    let initialSong = linkedSong;
    if (!initialSong && state.manifest.charts.length) {
      const preferred = state.manifest.charts.find((c) => c.handcrafted) || state.manifest.charts[0];
      initialSong = state.songById.get(Number(preferred.songId)) || null;
    }
    if (!initialSong && state.filteredSongs.length) {
      initialSong = state.filteredSongs[0];
    }

    if (initialSong) {
      const idx = state.filteredSongs.findIndex((s) => Number(s.song_id) === Number(initialSong.song_id));
      if (idx >= state.visibleCount) {
        state.visibleCount = Math.min(state.filteredSongs.length, idx + 20);
        renderSongList({ resetVisible: false });
      }
      await selectSong(initialSong.song_id, { preferredChartId: paramChart, scrollIntoView: Boolean(linkedSong) });

      const opts = getChartOptionsForSong(initialSong);
      const chosen = (paramChart && opts.find((o) => o.id === paramChart)) || opts[0] || null;
      if (chosen) {
        try {
          const chart = await resolveChartFromOption(initialSong, chosen);
          if (chart) {
            state.activeChart = chart;
            state.activeChartOption = chosen;
            state.activeChartIsOfficial = chosen.kind === 'builtin';
            syncActiveHeader();
            syncEditorInputs(chart);
            updateEditorRestoreBtn(initialSong);
            updateAllRankedBoxes();
          }
        } catch {}
      }

      if (linkedSong && paramPlay && chosen && (chosen.kind === 'builtin' || chosen.noteCount > 0)) {
        await openSelectedSongIn('play', { autoPlay: true, preferredChartId: paramChart });
      }
    }
  } catch (err) {
    showToast(`加载失败：${err.message || err}`);
    els.filterSummary.textContent = `曲库加载失败：${err.message || err}`;
  }
}

init();
