import {
  canonicalSongKeyOf,
  computeChartDensity,
  countNoteTypes,
  createEmptyChart,
  downloadChartJson,
  formatTimeMs,
  keyLabelsForMode,
  loadChartManifest,
  loadMainCatalogAndFilter,
  normalizeChart,
  resolveAudioUrl,
  validateChart,
} from './chart-schema.js?v=5';
import { AudioPreloader, OffsetCalibrator } from './audio-preloader.js?v=5';
import { DJMaxGameEngine } from './game-engine.js?v=5';
import { ChartEditor, formatEditorStats } from './chart-editor.js?v=5';
import {
  djxslArchiveStore,
  FAV_CURRENT_KEY,
  FAVORITES_KEY,
} from './archive-store.js?v=5';

const STORAGE_DRAFT_PREFIX = 'djxsl:draft:';
const STORAGE_SETTINGS_KEY = 'djxsl:settings:v1';
const PAGE_SIZE = 60;

const DEFAULT_KEY_BINDINGS = {
  '4B': ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
  '6B': ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
  side: ['ShiftLeft', 'ShiftRight'],
};

const DEFAULT_SETTINGS = {
  speed: 2.8,
  offset: 0,
  autoFever: true,
  hitSound: true,
  hitVolume: 70, // 0..100
  laneCover: 0, // 0..60
  bgDim: 15, // 0..100 (mapped to 0.15)
  keyBindings: structuredClone(DEFAULT_KEY_BINDINGS),
};

const state = {
  view: 'select',
  totalSongs: 0,
  eligibleSongs: [],
  songById: new Map(),
  rejected: {},
  manifest: { charts: [], bySongId: new Map(), bySongKey: new Map() },
  chartCache: new Map(), // path -> normalizedChart
  draftCache: new Map(), // songId -> normalizedChart | null

  // 选曲大厅状态
  activeTab: 'all', // all | playable | favorite | draft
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
  skipArchivePrompt: false,
  pendingPlayAction: null,
  lastPlayFromMs: 0,
  settings: structuredClone(DEFAULT_SETTINGS),

  // 校准与键位
  calibRecommendMs: null,
  listeningSlot: null, // { group: '4B'|'6B'|'side', index: number }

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

function formatKeyCodeShort(code) {
  const map = {
    ShiftLeft: 'L⇧',
    ShiftRight: 'R⇧',
    ControlLeft: 'LC',
    ControlRight: 'RC',
    AltLeft: 'LA',
    AltRight: 'RA',
    Space: 'SPC',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Backslash: '\\',
    BracketLeft: '[',
    BracketRight: ']',
    Minus: '-',
    Equal: '=',
    Backquote: '`',
    Enter: 'ENT',
    Tab: 'TAB',
    CapsLock: 'CAP',
  };
  const s = String(code || '');
  if (map[s]) return map[s];
  if (s.startsWith('Key') && s.length === 4) return s.slice(3).toUpperCase();
  if (s.startsWith('Digit') && s.length === 6) return s.slice(5);
  if (s.startsWith('Numpad')) return `N${s.slice(6)}`;
  return s.slice(0, 4).toUpperCase() || '?';
}

/* ========== 共享 Preloader / Engine / Editor / Calibrator ========== */
const preloader = new AudioPreloader({ maxEntries: 8 });
const calibrator = new OffsetCalibrator({ bpm: 120, countInBeats: 4, sampleBeats: 8 });

const engine = new DJMaxGameEngine({
  canvas: null,
  audioElement: null,
  preloader,
  onHud: (hud) => {
    els.hudScore.textContent = String(hud.score).padStart(7, '0');
    els.hudRate.textContent = `${hud.rate.toFixed(2)}%`;
    els.hudGrade.textContent = hud.grade;
    els.hudCombo.textContent = String(hud.combo);
    els.hudMaxCombo.textContent = String(hud.maxCombo);
    els.hudFeverMult.textContent = `${hud.feverMult}X`;
    els.hudFeverFill.style.width = `${Math.round(hud.feverGauge)}%`;
    els.hudSection.textContent = hud.section;
    els.cnt100.textContent = String(hud.counts.j100);
    els.cnt90.textContent = String(hud.counts.j90);
    els.cnt80.textContent = String(hud.counts.j80);
    els.cnt70.textContent = String(hud.counts.j70);
    els.cnt50.textContent = String(hud.counts.j50);
    els.cnt1.textContent = String(hud.counts.j1);
    els.cntBreak.textContent = String(hud.counts.brk);
    els.cntSideMiss.textContent = String(hud.counts.sideMiss);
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
    return {
      speed: clampNum(parsed.speed, 1.2, 6.0, DEFAULT_SETTINGS.speed),
      offset: clampNum(parsed.offset, -200, 200, DEFAULT_SETTINGS.offset),
      autoFever: parsed.autoFever !== false,
      hitSound: parsed.hitSound !== false,
      hitVolume: clampNum(parsed.hitVolume, 0, 100, DEFAULT_SETTINGS.hitVolume),
      laneCover: clampNum(parsed.laneCover, 0, 60, DEFAULT_SETTINGS.laneCover),
      bgDim: clampNum(parsed.bgDim, 0, 100, DEFAULT_SETTINGS.bgDim),
      keyBindings: {
        '4B': validArr(kb['4B'], 4, DEFAULT_KEY_BINDINGS['4B']),
        '6B': validArr(kb['6B'], 6, DEFAULT_KEY_BINDINGS['6B']),
        side: validArr(kb.side, 2, DEFAULT_KEY_BINDINGS.side),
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

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function applySettingsToEngineAndUi() {
  const s = state.settings;
  engine.speed = s.speed;
  engine.userOffsetMs = s.offset;
  engine.autoFever = s.autoFever;
  engine.hitSound = s.hitSound;
  engine.hitVolume = s.hitVolume / 100;
  engine.laneCover = s.laneCover / 100;
  engine.bgDim = s.bgDim / 100;
  engine.setKeyBindings(s.keyBindings);

  els.speedRange.value = String(s.speed);
  els.speedValue.textContent = `${s.speed.toFixed(1)}x`;
  els.offsetRange.value = String(s.offset);
  els.offsetValue.textContent = `${s.offset} ms`;
  els.hitVolumeRange.value = String(s.hitVolume);
  els.hitVolumeValue.textContent = `${s.hitVolume}%`;
  els.laneCoverRange.value = String(s.laneCover);
  els.laneCoverValue.textContent = `${s.laneCover}%`;
  els.bgDimRange.value = String(s.bgDim);
  els.bgDimValue.textContent = `${s.bgDim}%`;
  els.autoFeverCheck.checked = s.autoFever;
  els.hitSoundCheck.checked = s.hitSound;

  updateKeyLegendUi();
}

function updateKeyLegendUi() {
  const k4 = engine.getKeyLabels('4B') || keyLabelsForMode('4B');
  const k6 = engine.getKeyLabels('6B') || keyLabelsForMode('6B');
  const ks = engine.getSideKeyLabels() || ['L⇧', 'R⇧'];
  els.startKeySummary.innerHTML =
    `键位：4B 为 <strong>${esc(k4.join(' '))}</strong>，6B 为 <strong>${esc(k6.join(' '))}</strong>，侧轨为 <strong>${esc(ks.join(' / '))}</strong>`;
  els.keyLegend4B.innerHTML = `4B 主轨：${k4.map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')}`;
  els.keyLegend6B.innerHTML = `6B 主轨：${k6.map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')}`;
  els.keyLegendSide.innerHTML = `侧轨 Side：<kbd>${esc(ks[0])}</kbd> / <kbd>${esc(ks[1])}</kbd>`;
}

function setupReducedMotionSync() {
  if (typeof window.matchMedia !== 'function') return;
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  engine.reducedMotion = mq.matches;
  const handler = (e) => {
    engine.reducedMotion = e.matches;
  };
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
    dialog.addEventListener('pointerdown', (ev) => {
      downOutside = isOutside(ev);
    });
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
    if (raw) {
      draft = normalizeChart(JSON.parse(raw));
    }
  } catch {
    draft = null;
  }
  state.draftCache.set(id, draft);
  return draft;
}

function invalidateDraftCache(songId) {
  if (songId === undefined) state.draftCache.clear();
  else state.draftCache.delete(Number(songId));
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
      label: formatDiffShort(meta.mode, meta.difficulty, meta.level),
      mode: meta.mode || '4B',
      difficulty: String(meta.difficulty || 'NORMAL').toUpperCase(),
      level: Number(meta.level) || 1,
      bpm: Number(meta.bpm) || 128,
      durationMs: Number(meta.durationMs) || song.estimatedDurationMs || 180000,
      noteCount: Number(meta.noteCount) || 0,
      counts: meta.counts || null,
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
      label: `草稿 · ${draft.mode} Lv.${draft.level || 1}`,
      mode: draft.mode || '4B',
      difficulty: String(draft.difficulty || 'DRAFT').toUpperCase(),
      level: Number(draft.level) || 1,
      bpm: Number(draft.bpm) || 128,
      durationMs: Number(draft.durationMs) || song.estimatedDurationMs || 180000,
      noteCount: cnt.total,
      counts: cnt,
      path: '',
      meta: null,
      chart: draft,
    });
  }
  return opts;
}

async function fetchBuiltinChart(meta, songFallback = null) {
  if (!meta?.path) return null;
  if (state.chartCache.has(meta.path)) {
    return structuredClone(state.chartCache.get(meta.path));
  }
  const resp = await fetch(meta.path);
  if (!resp.ok) throw new Error(`读取谱面失败（HTTP ${resp.status}）：${meta.path}`);
  const parsed = normalizeChart(await resp.json());
  if (!parsed.id && meta.id) parsed.id = meta.id;
  if (!parsed.rowKey && (meta.rowKey || songFallback?.row_key)) {
    parsed.rowKey = meta.rowKey || songFallback.row_key;
  }
  if (!parsed.audioUrl && songFallback?.audioUrl) {
    parsed.audioUrl = songFallback.audioUrl;
  }
  state.chartCache.set(meta.path, parsed);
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

function switchView(name) {
  state.view = name;
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === name);
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `view-${name}`);
  });
  if (name === 'play') {
    stopPreviewAudio();
    editor.stop();
    engine.renderFrame();
  } else if (name === 'editor') {
    stopPreviewAudio();
    engine.stop();
    editor.render();
  } else {
    engine.stop();
    editor.stop();
  }
}

function syncActiveHeader() {
  const c = state.activeChart;
  if (!c) {
    els.activeSongPill.textContent = '未选择谱面';
    els.startSongTitle.textContent = '未选择曲目';
    els.startSongMeta.textContent = '请先在选曲大厅选择可打歌曲目';
    return;
  }
  els.activeSongPill.textContent = `${c.displaySongName} · ${c.mode} · BPM ${c.bpm}`;
  els.startSongTitle.textContent = c.displaySongName;
  const cnt = countNoteTypes(c.notes);
  els.startSongMeta.textContent =
    `${c.artist || '未知歌手'} · ${c.mode} ${c.difficulty} Lv.${c.level} · BPM ${c.bpm} · ${cnt.total} 物量`;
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

  // 更新弹窗内当前存档横幅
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

function isDraftPlayable(draft) {
  return Boolean(draft && Array.isArray(draft.notes) && draft.notes.length > 0);
}

function getPreloadedBufferFor(chart) {
  if (!editor.audioBuffer || !chart?.audioUrl) return null;
  const resolved = resolveAudioUrl(chart.audioUrl);
  return resolved && editor.loadedAudioUrl === resolved ? editor.audioBuffer : null;
}

function updateHallTabCounts() {
  let playable = 0;
  let fav = 0;
  let draft = 0;
  for (const s of state.eligibleSongs) {
    const hasBuiltin = getBuiltinChartsForSong(s).length > 0;
    const localDraft = loadLocalDraft(s.song_id);
    const hasDraft = Boolean(localDraft);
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
  const lang = state.activeLang;
  const tag = state.activeTag;

  const list = state.eligibleSongs.filter((s) => {
    const hasBuiltin = getBuiltinChartsForSong(s).length > 0;
    const localDraft = loadLocalDraft(s.song_id);
    const hasDraft = Boolean(localDraft);
    const hasPlayableDraft = isDraftPlayable(localDraft);
    if (tab === 'playable' && !hasBuiltin && !hasPlayableDraft) return false;
    if (tab === 'favorite' && !isSongFav(s)) return false;
    if (tab === 'draft' && !hasDraft) return false;
    if (lang && String(s.language || '').trim() !== lang) return false;
    if (tag && !String(s.type || '').includes(tag)) return false;
    if (!q) return true;
    return `${s.song_name} ${s.display_song_name} ${s.artist} ${s.type} ${s.language}`.toLowerCase().includes(q);
  });

  const sortBy = state.sortBy;
  list.sort((a, b) => {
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
    // 默认 playable 优先
    const pa = getBuiltinChartsForSong(a).length > 0 ? 2 : isDraftPlayable(loadLocalDraft(a.song_id)) ? 1 : 0;
    const pb = getBuiltinChartsForSong(b).length > 0 ? 2 : isDraftPlayable(loadLocalDraft(b.song_id)) ? 1 : 0;
    return pb - pa || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
  });

  state.filteredSongs = list;
}

function buildSongRowHtml(s) {
  const builtins = getBuiltinChartsForSong(s);
  const draft = loadLocalDraft(s.song_id);
  const hasBuiltin = builtins.length > 0;
  const hasDraft = Boolean(draft);
  const isSelected = Number(s.song_id) === Number(state.selectedSongId);
  const fav = isSongFav(s);
  const best = getBestScoreForSong(s);
  const lamp = best ? formatLampShort(best.clearStatus) : null;

  const badges = [];
  if (hasBuiltin) {
    const first = builtins[0];
    const isHard = Number(first.level) >= 8 || /HARD|MAX|SC/i.test(first.difficulty || '');
    badges.push(`<span class="diff-chip${isHard ? ' is-hard' : ''}">${esc(formatDiffShort(first.mode, first.difficulty, first.level))}</span>`);
    if (builtins.length > 1) {
      badges.push(`<span class="diff-chip">+${builtins.length - 1}</span>`);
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
  if (hasDraft) classes.push('has-draft');
  if (isSelected) classes.push('selected');

  const metaParts = [s.artist || '歌手未填写', s.last_sing_at || ''].filter(Boolean);
  const langChip = s.language
    ? `<span class="lang-badge ${getLangBadgeClass(s.language)}">${esc(s.language)}</span>`
    : '';

  return `
    <button type="button" class="${classes.join(' ')}" role="option" aria-selected="${isSelected ? 'true' : 'false'}" data-song-id="${s.song_id}">
      <div class="song-row-main">
        <div class="song-row-title-line">
          <span class="song-row-title">${esc(s.display_song_name || s.song_name)}</span>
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
    `（已过滤重复 ${r.repeated || 0} / 不完整 ${r.incompleteKeyword || 0} / 缺音频 ${r.noAudio || 0} / 时长越界 ${r.sizeOutOfRange || 0}）`;

  if (!state.filteredSongs.length) {
    els.songList.innerHTML = '<div class="list-empty">没有符合当前筛选条件的曲目，试试切换分类或清空搜索词。</div>';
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
    els.npsSvg.hidden = true;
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

  const pts = bins.map((v, i) => {
    const x = i * stepX;
    const y = h - padY - (v / maxVal) * usableH;
    return [x, y];
  });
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
  els.npsSvg.hidden = false;
  els.npsEmptyHint.hidden = true;
  els.previewNpsSummary.textContent = `avg ${density.avgNps.toFixed(2)} / peak ${density.peakNps.toFixed(2)}`;
}

function renderRatioBar(counts) {
  const taps = Number(counts?.taps) || 0;
  const holds = Number(counts?.holds) || 0;
  const sides = Number(counts?.sides) || 0;
  const total = taps + holds + sides;
  if (!total) {
    els.previewRatioWrap.hidden = true;
    return;
  }
  els.previewRatioWrap.hidden = false;
  els.ratioTap.style.width = `${(taps / total) * 100}%`;
  els.ratioHold.style.width = `${(holds / total) * 100}%`;
  els.ratioSide.style.width = `${(sides / total) * 100}%`;
  els.ratioLegend.innerHTML =
    `<span style="color:var(--tap-blue)">Tap ${taps}</span>` +
    `<span style="color:var(--hold-color)">Hold ${holds}</span>` +
    `<span style="color:var(--side-color)">Side ${sides}</span>`;
}

function renderBestScoreCard(song, opt) {
  const archiveName = djxslArchiveStore.getActiveArchiveName();
  const rec = opt ? getScoreForOption(song, opt) : getBestScoreForSong(song);

  els.previewArchiveTag.textContent = archiveName ? `存档：${archiveName}` : '未绑定存档';
  els.previewBindArchiveBtn.hidden = Boolean(archiveName);

  if (rec) {
    els.bestGradeOrb.textContent = rec.bestGrade || '—';
    els.bestGradeOrb.classList.toggle('has-grade', Boolean(rec.bestGrade));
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
    els.bestGradeOrb.classList.remove('has-grade');
    els.bestScoreNum.textContent = '0000000';
    els.bestRateText.textContent = 'RATE —';
    els.bestLampBadge.textContent = '未游玩';
    els.bestLampBadge.className = 'lamp-badge lamp-none';
    els.bestPlayCount.textContent = '0 次';
  }
}

async function selectSong(songId, { preferredChartId = '', scrollIntoView = false } = {}) {
  const song = state.songById.get(Number(songId));
  if (!song) return;
  const changedSong = Number(state.selectedSongId) !== Number(song.song_id);
  if (changedSong) stopPreviewAudio();

  state.selectedSongId = Number(song.song_id);

  // 高亮列表选中态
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
  if (!chosen && options.length) {
    chosen = options[0];
  }
  state.selectedOptionId = chosen?.id || '';

  // 基本曲目信息
  els.previewSongTitle.textContent = song.display_song_name || song.song_name;
  els.previewSongArtist.textContent = `${song.artist || '歌手未填写'}${song.last_sing_at ? ` · 演唱 ${song.last_sing_at}` : ''}`;
  els.previewVinylLang.textContent = song.language || '歌曲';
  els.previewFavBadge.hidden = !isSongFav(song);
  els.previewAudioBtn.disabled = !song.audioUrl;

  const tagParts = String(song.type || '')
    .split(/[、,，/／|｜]/)
    .map((t) => t.trim())
    .filter(Boolean);
  els.previewSongTags.innerHTML = [
    song.language ? `<span class="lang-badge ${getLangBadgeClass(song.language)}">${esc(song.language)}</span>` : '',
    ...tagParts.map((t) => `<span class="tag-pill">${esc(t)}</span>`),
    `<span class="tag-pill">约 ${formatTimeMs(song.estimatedDurationMs).slice(0, 5)}</span>`,
  ].filter(Boolean).join('');

  // 状态角标 & 按钮
  const hasBuiltin = options.some((o) => o.kind === 'builtin');
  const hasPlayableDraft = options.some((o) => o.kind === 'draft' && o.noteCount > 0);
  const hasAnyDraft = options.some((o) => o.kind === 'draft');
  if (hasBuiltin) {
    els.previewStatusBadge.textContent = '内置谱面可玩';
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

  const isChosenPlayable = Boolean(chosen && (chosen.kind === 'builtin' || chosen.noteCount > 0));
  els.previewPlayBtn.disabled = !isChosenPlayable;
  els.previewEditBtn.textContent = chosen ? '🛠️ 编辑谱面' : '🛠️ 新建谱面';

  // 多谱面胶囊
  els.previewChartHint.textContent = options.length ? `${options.length} 个可用谱面` : '暂无谱面';
  if (options.length) {
    els.previewChartPills.innerHTML = options.map((opt) => {
      const isAct = opt.id === state.selectedOptionId;
      return `<button type="button" class="chart-pill${opt.kind === 'draft' ? ' is-draft' : ''}${isAct ? ' active' : ''}" data-opt-id="${esc(opt.id)}">${esc(opt.label)}</button>`;
    }).join('');
  } else {
    els.previewChartPills.innerHTML = '<span class="chart-pill-empty">此曲尚未收录内置谱面或草稿，点击「新建谱面」开始创作。</span>';
  }

  renderBestScoreCard(song, chosen);

  if (!chosen) {
    els.previewVinylBpm.textContent = '--';
    els.statBpm.textContent = '—';
    els.statDuration.textContent = formatTimeMs(song.estimatedDurationMs).slice(0, 5);
    els.statNotes.textContent = '0';
    els.statLevel.textContent = '—';
    els.previewRatioWrap.hidden = true;
    els.npsSvg.hidden = true;
    els.npsEmptyHint.hidden = false;
    els.npsEmptyHint.textContent = '当前曲目暂无谱面，可在编辑器中快速新建';
    els.previewNpsSummary.textContent = '—';
    return;
  }

  // 先渲染已知元数据
  els.previewVinylBpm.textContent = String(Math.round(chosen.bpm));
  els.statBpm.textContent = Number(chosen.bpm).toFixed(1);
  els.statDuration.textContent = formatTimeMs(chosen.durationMs).slice(0, 5);
  els.statNotes.textContent = String(chosen.noteCount);
  els.statLevel.textContent = `Lv.${chosen.level}`;
  renderRatioBar(chosen.counts);

  if (chosen.chart) {
    renderNpsSvg(chosen.chart);
    return;
  }

  // 懒加载内置谱面 JSON 绘制精确 NPS 密度曲线
  const token = ++state.previewLoadToken;
  els.npsSvg.hidden = true;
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
    ? '当前尚未绑定存档。绑定后可保存历史最佳与云端同步，也可直接试玩（不计入云端成绩）。'
    : '绑定存档后，DJ.xsl 游玩成绩将与主站「中意收藏」共同云端同步。';
  updateArchiveStatusUi();
  if (!els.archivePromptDialog.open) {
    els.archivePromptDialog.showModal();
  }
}

async function runPlayWithPreload(chart, fromMs = 0) {
  if (!chart) return;
  state.activeChart = chart;
  state.lastPlayFromMs = fromMs;
  syncActiveHeader();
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

  // 如果编辑器刚解好同首音频，直接复用
  engine.setChart(chart, getPreloadedBufferFor(chart));

  const started = await engine.start(fromMs);
  els.btnStartGame.disabled = false;
  if (started) {
    els.playStartOverlay.hidden = true;
  }
}

function requestStartPlay(chart, fromMs = 0, { skipPromptCheck = false } = {}) {
  if (!chart) return;
  state.activeChart = chart;
  syncActiveHeader();

  if (!skipPromptCheck && !djxslArchiveStore.hasActiveArchive() && !state.skipArchivePrompt) {
    state.pendingPlayAction = () => runPlayWithPreload(chart, fromMs);
    openArchiveDialog({ fromPlay: true });
    return;
  }
  runPlayWithPreload(chart, fromMs);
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
    chart = createEmptyChart(song, { mode: '4B', bpm: 128 });
  } else {
    showToast('此曲暂无可用谱面，请先在编辑器创建谱面');
    return;
  }

  if (targetView === 'play' && (!chart || !Array.isArray(chart.notes) || chart.notes.length === 0)) {
    showToast('当前谱面暂无音符，请先在编辑器添加音符');
    return;
  }

  state.activeChart = chart;
  state.activeChartOption = opt;
  syncActiveHeader();
  syncEditorInputs(chart);
  updateEditorRestoreBtn(song);

  if (targetView === 'editor') {
    switchView('editor');
    await editor.setChart(chart);
  } else if (autoPlay) {
    requestStartPlay(chart, 0);
  } else {
    switchView('play');
    els.playResultOverlay.hidden = true;
    els.playStartOverlay.hidden = false;
    els.preloadBox.hidden = true;
    els.btnRetryPreload.hidden = true;
    els.btnStartGame.disabled = false;
    engine.setChart(chart, getPreloadedBufferFor(chart));
  }
}

/* ========== 结算与存档记录 ========== */
async function handlePlayFinish(res) {
  els.resultSongTitle.textContent = res.songTitle || '演奏结束';
  els.resultStatusLabel.textContent = res.status;
  els.resultGrade.textContent = res.grade;
  els.resScore.textContent = String(res.score).padStart(7, '0');
  els.resRate.textContent = `${res.rate.toFixed(2)}%`;
  els.resMaxCombo.textContent = String(res.maxCombo);
  els.resJudgeGrid.innerHTML = [
    ['MAX 100%', res.counts.j100],
    ['MAX 90%', res.counts.j90],
    ['MAX 80%', res.counts.j80],
    ['MAX 70%', res.counts.j70],
    ['MAX 50%', res.counts.j50],
    ['MAX 1%', res.counts.j1],
    ['BREAK', res.counts.brk],
    ['SIDE MISS', res.counts.sideMiss],
  ].map(([k, v]) => `<div><span>${k}</span><span>${v}</span></div>`).join('');

  els.resultNewRecordBadge.hidden = true;
  els.resultSyncBadge.hidden = true;
  els.resultSyncBadge.className = 'sync-status-badge';
  els.playResultOverlay.hidden = false;

  if (!res.isFullPlay) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = '片段试玩 · 不计入正式成绩';
    return;
  }

  try {
    const saved = await djxslArchiveStore.recordPlayResult(state.activeChart, res);
    if (saved.isNewRecord) {
      els.resultNewRecordBadge.hidden = false;
    }
    els.resultSyncBadge.hidden = false;
    if (saved.synced) {
      els.resultSyncBadge.textContent = `已同步至云端存档「${saved.archiveName}」`;
      els.resultSyncBadge.classList.add('is-synced');
    } else if (saved.offline) {
      els.resultSyncBadge.textContent = '离线模式 · 成绩已暂存本地';
      els.resultSyncBadge.classList.add('is-offline');
    } else if (saved.reason === 'no_active_archive') {
      els.resultSyncBadge.textContent = '未绑定存档 · 仅保存本地临时记录';
    }
    refreshAfterArchiveChange();
  } catch (err) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = `记录保存异常：${err.message || err}`;
    els.resultSyncBadge.classList.add('is-offline');
  }
}

function refreshAfterArchiveChange() {
  updateArchiveStatusUi();
  renderSongList({ resetVisible: false });
  if (state.selectedSongId) {
    selectSong(state.selectedSongId);
  }
}

/* ========== 编辑器同步 ========== */
function syncEditorInputs(chart) {
  if (!chart) return;
  els.editorModeSelect.value = chart.mode;
  els.editorDifficultyInput.value = chart.difficulty;
  els.editorLevelInput.value = String(clampNum(chart.level, 1, 15, 6));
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
  if (draft) {
    chart = draft;
    if (!chart.audioUrl && song.audioUrl) chart.audioUrl = song.audioUrl;
  } else if (builtins.length) {
    try {
      chart = await fetchBuiltinChart(builtins[0], song);
    } catch (err) {
      showToast(`内置谱面加载失败：${err.message || err}`);
      chart = createEmptyChart(song, { mode: '4B', bpm: 128 });
    }
  } else {
    chart = createEmptyChart(song, { mode: '4B', bpm: 128 });
  }
  state.activeChart = chart;
  syncActiveHeader();
  syncEditorInputs(chart);
  updateEditorRestoreBtn(song);
  switchView('editor');
  await editor.setChart(chart);
}

/* ========== 延迟校准向导 UI ========== */
function renderCalibDots(activeBeat = -1) {
  const total = 12;
  els.calibBeatDots.innerHTML = Array.from({ length: total }, (_, i) => {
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
      if (isCountIn) {
        els.calibStatusText.textContent = `预备拍 ${beat} / 4`;
      } else {
        els.calibStatusText.textContent = `采样敲击 ${beat - 4} / 8 · 请按 Space 或点击按钮`;
      }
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
  const buildGroup = (group, container, labels) => {
    const codes = state.settings.keyBindings[group];
    container.innerHTML = codes.map((code, idx) => {
      const isListening = state.listeningSlot?.group === group && state.listeningSlot?.index === idx;
      return `
        <button type="button" class="keybind-slot${isListening ? ' listening' : ''}" data-group="${group}" data-index="${idx}">
          <span>${esc(labels[idx])}</span>
          ${isListening ? '按键…' : esc(formatKeyCodeShort(code))}
        </button>`;
    }).join('');
  };
  buildGroup('4B', els.keybindRow4B, ['L1', 'L2', 'L3', 'L4']);
  buildGroup('6B', els.keybindRow6B, ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  buildGroup('side', els.keybindRowSide, ['左侧', '右侧']);
}

function openKeybindDialog() {
  state.listeningSlot = null;
  els.keybindHintText.textContent = '提示：点击轨道框后按下目标按键即可绑定。';
  renderKeybindDialog();
  if (!els.keybindDialog.open) els.keybindDialog.showModal();
}

/* ========== DOM 绑定与事件监听 ========== */
function bindDomRefs() {
  const ids = [
    'archiveStatusBtn', 'activeSongPill',
    'tabCountAll', 'tabCountPlayable', 'tabCountFavorite', 'tabCountDraft',
    'songSearchInput', 'songTagFilter', 'songSortSelect', 'randomSongBtn',
    'langPills', 'filterSummary', 'hallListPane', 'songList', 'listFooter',
    'listProgressText', 'loadMoreSongsBtn', 'listSentinel',
    'previewVinyl', 'previewVinylBpm', 'previewVinylLang', 'previewAudioBtn',
    'previewStatusBadge', 'previewFavBadge', 'previewSongTitle', 'previewSongArtist', 'previewSongTags',
    'previewChartHint', 'previewChartPills', 'previewNpsSummary',
    'statBpm', 'statDuration', 'statNotes', 'statLevel',
    'previewRatioWrap', 'ratioTap', 'ratioHold', 'ratioSide', 'ratioLegend',
    'npsChartBox', 'npsEmptyHint', 'npsSvg',
    'previewArchiveTag', 'bestGradeOrb', 'bestScoreNum', 'bestRateText',
    'bestLampBadge', 'bestPlayCount', 'previewBindArchiveBtn',
    'previewPlayBtn', 'previewEditBtn',
    'gameCanvas', 'playStartOverlay', 'startSongTitle', 'startSongMeta', 'startKeySummary',
    'preloadBox', 'preloadPhaseText', 'preloadMetaText', 'preloadProgressBar', 'preloadFill', 'preloadErrorText',
    'btnStartGame', 'btnRetryPreload', 'btnStartEdit', 'btnStartToSelect',
    'playResultOverlay', 'resultNewRecordBadge', 'resultSyncBadge',
    'resultSongTitle', 'resultStatusLabel', 'resultGrade', 'resScore', 'resRate',
    'resMaxCombo', 'resJudgeGrid', 'btnRetryGame', 'btnResultToEditor', 'btnResultToSelect',
    'hudScore', 'hudRate', 'hudGrade', 'hudCombo', 'hudMaxCombo', 'hudFeverMult', 'hudFeverFill', 'hudSection',
    'cnt100', 'cnt90', 'cnt80', 'cnt70', 'cnt50', 'cnt1', 'cntBreak', 'cntSideMiss',
    'speedValue', 'speedRange', 'offsetValue', 'offsetRange', 'openOffsetCalibBtn',
    'hitVolumeValue', 'hitVolumeRange', 'laneCoverValue', 'laneCoverRange', 'bgDimValue', 'bgDimRange',
    'autoFeverCheck', 'hitSoundCheck', 'openKeybindBtn', 'btnPauseGame', 'btnRestartGame',
    'keyLegend4B', 'keyLegend6B', 'keyLegendSide',
    'editorSongSelect', 'editorModeSelect', 'editorDifficultyInput', 'editorLevelInput',
    'editorBpmInput', 'editorOffsetInput', 'editorSnapSelect', 'editorZoomRange',
    'toolPlaceBtn', 'toolEraseBtn', 'editorUndoBtn', 'editorRedoBtn',
    'editorAutoDraftBtn', 'editorClearBtn', 'editorTestFromHereBtn', 'editorTestFullBtn',
    'editorSaveLocalBtn', 'editorLoadProtoBtn', 'editorExportBtn', 'editorCopyBtn', 'editorImportBtn',
    'editorImportFile', 'editorPlayBtn', 'editorStopBtn', 'editorTimeLabel', 'editorMetronomeCheck',
    'editorNoteTickCheck', 'editorCanvas', 'editorStatsLabel',
    'archivePromptDialog', 'archiveDialogSub', 'archiveCurrentBanner', 'archiveCurrentName', 'archiveCurrentMeta',
    'archiveSyncNowBtn', 'loadArchiveNameInput', 'btnLoadArchive', 'createArchiveNameInput', 'btnCreateArchive',
    'archiveDialogError', 'btnPlayWithoutArchive',
    'offsetCalibDialog', 'calibBeatDots', 'calibStatusText', 'calibSamplesText',
    'calibResultBox', 'calibRecommendValue', 'calibRecommendMeta',
    'calibStartBtn', 'calibTapBtn', 'calibApplyBtn',
    'keybindDialog', 'keybindRow4B', 'keybindRow6B', 'keybindRowSide', 'keybindHintText', 'keybindResetBtn',
    'fallbackAudio', 'statusToast',
  ];
  for (const id of ids) els[id] = $(id);
  engine.canvas = els.gameCanvas;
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
        engine.setChart(state.activeChart, getPreloadedBufferFor(state.activeChart));
      } else if (target === 'play' && state.selectedSongId) {
        await openSelectedSongIn('play', { autoPlay: false });
      } else {
        switchView(target);
      }
    });
  });

  els.archiveStatusBtn.addEventListener('click', () => openArchiveDialog({ fromPlay: false }));
  els.previewBindArchiveBtn.addEventListener('click', () => openArchiveDialog({ fromPlay: false }));

  // 选曲大厅筛选与排序
  document.querySelectorAll('.hall-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      state.activeTab = tabBtn.dataset.tab;
      document.querySelectorAll('.hall-tab').forEach((b) => {
        const active = b === tabBtn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderSongList({ resetVisible: true });
    });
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

  // 游玩视图控制
  els.btnStartGame.addEventListener('click', () => {
    if (!state.activeChart) return;
    requestStartPlay(state.activeChart, 0);
  });
  els.btnRetryPreload.addEventListener('click', () => {
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, state.lastPlayFromMs || 0);
  });
  els.btnStartEdit.addEventListener('click', () => {
    if (state.activeChart) openSongInEditorById(state.activeChart.songId);
  });
  els.btnStartToSelect.addEventListener('click', () => switchView('select'));
  els.btnRetryGame.addEventListener('click', () => {
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, 0);
  });
  els.btnResultToEditor.addEventListener('click', () => {
    if (state.activeChart) openSongInEditorById(state.activeChart.songId);
  });
  els.btnResultToSelect.addEventListener('click', () => switchView('select'));
  els.btnPauseGame.addEventListener('click', () => engine.togglePause());
  els.btnRestartGame.addEventListener('click', () => {
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, 0);
  });

  // 游玩设置持久化
  els.speedRange.addEventListener('input', () => {
    state.settings.speed = Number(els.speedRange.value);
    engine.speed = state.settings.speed;
    els.speedValue.textContent = `${state.settings.speed.toFixed(1)}x`;
    saveSettings();
  });
  els.offsetRange.addEventListener('input', () => {
    state.settings.offset = Number(els.offsetRange.value);
    engine.userOffsetMs = state.settings.offset;
    els.offsetValue.textContent = `${state.settings.offset} ms`;
    saveSettings();
  });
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
  els.bgDimRange.addEventListener('input', () => {
    state.settings.bgDim = Number(els.bgDimRange.value);
    engine.bgDim = state.settings.bgDim / 100;
    els.bgDimValue.textContent = `${state.settings.bgDim}%`;
    engine.renderFrame();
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
    if (check.error) {
      showArchiveErr(check.error);
      return;
    }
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
    if (check.error) {
      showArchiveErr(check.error);
      return;
    }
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

  els.archivePromptDialog.addEventListener('close', () => {
    state.pendingPlayAction = null;
  });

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

  // 自定义键位事件
  els.openKeybindBtn.addEventListener('click', openKeybindDialog);
  els.keybindDialog.addEventListener('click', (e) => {
    const slot = e.target.closest('.keybind-slot');
    if (!slot) return;
    state.listeningSlot = { group: slot.dataset.group, index: Number(slot.dataset.index) };
    els.keybindHintText.textContent = '请按下你想要绑定的键盘按键…';
    renderKeybindDialog();
  });
  els.keybindDialog.addEventListener('keydown', (e) => {
    if (!state.listeningSlot) return;
    if (e.code === 'Escape') {
      // 保留 Esc 默认关闭弹窗语义
      state.listeningSlot = null;
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const { group, index } = state.listeningSlot;
    const code = e.code;
    if (code === 'Space' || code === 'KeyR') {
      els.keybindHintText.textContent = `键位 ${formatKeyCodeShort(code)} 保留用于 Fever/重开，请换一个按键。`;
      return;
    }
    // 防止同模式内冲突
    const sideCodes = group === 'side'
      ? state.settings.keyBindings.side.filter((_, i) => i !== index)
      : state.settings.keyBindings.side;
    const mainCodes = group === 'side'
      ? []
      : state.settings.keyBindings[group].filter((_, i) => i !== index);
    if (sideCodes.includes(code) || mainCodes.includes(code)) {
      els.keybindHintText.textContent = `按键 ${formatKeyCodeShort(code)} 已被占用，请选择其他按键。`;
      return;
    }
    state.settings.keyBindings[group][index] = code;
    state.listeningSlot = null;
    applySettingsToEngineAndUi();
    saveSettings();
    renderKeybindDialog();
    els.keybindHintText.textContent = `已绑定为 ${formatKeyCodeShort(code)} 并保存。`;
  });
  els.keybindDialog.addEventListener('close', () => {
    state.listeningSlot = null;
  });
  els.keybindResetBtn.addEventListener('click', () => {
    state.settings.keyBindings = structuredClone(DEFAULT_KEY_BINDINGS);
    state.listeningSlot = null;
    applySettingsToEngineAndUi();
    saveSettings();
    renderKeybindDialog();
    els.keybindHintText.textContent = '已恢复默认键位。';
  });

  // 编辑器控制
  els.editorSongSelect.addEventListener('change', () => {
    openSongInEditorById(Number(els.editorSongSelect.value));
  });
  els.editorModeSelect.addEventListener('change', () => {
    if (!editor.chart) return;
    editor.setMode(els.editorModeSelect.value);
    syncActiveHeader();
    els.editorStatsLabel.textContent = formatEditorStats(editor.chart);
  });
  els.editorDifficultyInput.addEventListener('input', () => {
    if (editor.chart) editor.chart.difficulty = els.editorDifficultyInput.value.toUpperCase();
  });
  els.editorLevelInput.addEventListener('change', () => {
    if (!editor.chart) return;
    const lvl = clampNum(els.editorLevelInput.value, 1, 15, 6);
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
  els.editorUndoBtn.addEventListener('click', () => editor.undo());
  els.editorRedoBtn.addEventListener('click', () => editor.redo());
  els.editorAutoDraftBtn.addEventListener('click', () => editor.autoDraftFromBuffer());
  els.editorClearBtn.addEventListener('click', () => {
    if (window.confirm('确认清空当前谱面中的全部音符吗？（可 Ctrl+Z 撤销）')) editor.clearNotes();
  });

  els.editorPlayBtn.addEventListener('click', () => editor.togglePlay());
  els.editorStopBtn.addEventListener('click', () => editor.seekTo(0));
  els.editorMetronomeCheck.addEventListener('change', () => {
    editor.metronome = els.editorMetronomeCheck.checked;
  });
  els.editorNoteTickCheck.addEventListener('change', () => {
    editor.noteTick = els.editorNoteTickCheck.checked;
  });

  els.editorTestFromHereBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    const errors = validateChart(editor.chart);
    if (errors.length) {
      showToast(`谱面存在问题：${errors[0]}`);
      return;
    }
    const startMs = Math.max(0, editor.playheadMs);
    const liveChart = normalizeChart(editor.chart);
    runPlayWithPreload(liveChart, startMs);
  });
  els.editorTestFullBtn.addEventListener('click', () => {
    if (!editor.chart) return;
    const liveChart = normalizeChart(editor.chart);
    requestStartPlay(liveChart, 0);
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
    if (!targetMeta) {
      showToast('当前没有可用的内置谱面');
      return;
    }
    const targetSong = state.songById.get(Number(targetMeta.songId)) || curSong;
    try {
      const fresh = await fetchBuiltinChart(targetMeta, targetSong);
      localStorage.removeItem(draftKeyFor(fresh.songId));
      invalidateDraftCache(fresh.songId);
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
  els.editorImportFile.addEventListener('change', async () => {
    const file = els.editorImportFile.files?.[0];
    if (!file) return;
    try {
      const parsed = normalizeChart(JSON.parse(await file.text()));
      const errs = validateChart(parsed);
      if (errs.length) showToast(`已导入，但检测到提示：${errs[0]}`);
      else showToast(`成功导入谱面：${parsed.displaySongName} (${parsed.notes.length} 音符)`);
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
  window.addEventListener('favorites:shared:changed', () => {
    updateArchiveStatusUi();
  });

  // 响应式重建 IntersectionObserver 根容器
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(setupListIntersectionObserver, 180);
  });
}

/* ========== URL 参数直达解析 ========== */
function findSongByDeepLink(songParam, keyParam) {
  if (songParam) {
    const id = Number(songParam);
    if (Number.isFinite(id) && state.songById.has(id)) {
      return state.songById.get(id);
    }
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

async function init() {
  state.settings = loadSettings();
  bindDomRefs();
  setupDialogLightDismissFallback();
  setupReducedMotionSync();
  applySettingsToEngineAndUi();
  bindUiEvents();
  updateArchiveStatusUi();

  try {
    const [catalogResult, manifestResult] = await Promise.all([
      loadMainCatalogAndFilter(),
      loadChartManifest('charts/index.json').catch((err) => {
        showToast(err.message || '谱面索引加载失败');
        return { charts: [], bySongId: new Map(), bySongKey: new Map() };
      }),
    ]);

    state.totalSongs = catalogResult.totalSongs;
    state.eligibleSongs = catalogResult.eligibleSongs;
    state.rejected = catalogResult.rejected;
    state.songById = new Map(state.eligibleSongs.map((s) => [Number(s.song_id), s]));
    state.manifest = manifestResult;

    aggregateLangsAndTags();
    populateEditorSongSelect();
    renderSongList({ resetVisible: true });
    setupListIntersectionObserver();

    // 解析主站跳转参数：?song=<songId>&key=<rowKey>&play=1&chart=<chartId>
    const params = new URLSearchParams(window.location.search);
    const paramSong = params.get('song');
    const paramKey = params.get('key');
    const paramPlay = params.get('play') === '1';
    const paramChart = params.get('chart') || '';

    const linkedSong = findSongByDeepLink(paramSong, paramKey);
    let initialSong = linkedSong;
    if (!initialSong && state.manifest.charts.length) {
      initialSong = state.songById.get(Number(state.manifest.charts[0].songId)) || null;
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

      // 预载入初始 activeChart 到顶部信息
      const opts = getChartOptionsForSong(initialSong);
      const chosen = (paramChart && opts.find((o) => o.id === paramChart)) || opts[0] || null;
      if (chosen) {
        try {
          const chart = await resolveChartFromOption(initialSong, chosen);
          if (chart) {
            state.activeChart = chart;
            syncActiveHeader();
            syncEditorInputs(chart);
            updateEditorRestoreBtn(initialSong);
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
