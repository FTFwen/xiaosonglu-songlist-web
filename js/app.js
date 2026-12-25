// app.js - 小松绿歌单网页版（由浏览器插件 popup.js 改造，已删除直播间操作功能）
// 改动点：
//  1. chrome.storage.local -> localStorage（Promise 封装，接口一致）
//  2. chrome.runtime.getURL -> 相对路径
//  3. 删除：点歌 / 调音 / 打call / 房间切换 / 随机点歌 / 点歌前缀设置（直播间相关功能）
//  4. 保留：歌曲总览、搜索、高级筛选、演唱详情、歌切链接、中意清单、历史每日歌曲（对齐 song.nagisa.live 浏览功能）
//  5. 本地 JSON 读取：优先 fetch 相对路径；file:// 打开失败时回退 window.XSL_DATA 内嵌数据
//  6. 固定房间：小松绿（数据在本地）

const SONG_CACHE_TTL = 5 * 60 * 1000;
const HISTORY_CACHE_TTL = 30 * 60 * 1000;
const AUDIO_ASSET_VERSION = '4';
// 中意存档（单一本地存档，浏览器 localStorage）
const FAVORITES_KEY = 'favorites:shared';
// 当前用的中意清单名（上传/导入存档时记录，刷新按它拉取）
const FAV_CURRENT_KEY = 'favorites:currentName';
const FAV_AUTO_SYNC_KEY = 'favorites:autoSyncEnabled';
const FAV_LAST_ACK_KEY = 'favorites:autoSyncLastAck';
const FAV_NAME_MAX_LENGTH = 30;
const FAV_REQUEST_TIMEOUT_MS = 15000;
// 二创歌曲（手动导入，本地存储；勾选"只看二创"才显示）
const DERIVATIVE_KEY = 'songs:derivative';

// 二创曲目的演唱者 / 制作人标注：这些翻唱都是「白烁」制作的。
// 不要写成"AI"，也不要写成合成器名字（DiffSinger 只是工具，做这些歌的人是白烁）。
const DERIVATIVE_ARTIST = '白烁';

// 小松绿翻唱（二创）音频：曲名 / 模型版本 / assets/derivative 下的文件名 / 文件 SHA-256 前 12 位
// 音频随 Git 一起发布（assets/derivative/ 不入 assets/audio/，后者是歌切管线独占的本机目录）。
// ?v= 用内容哈希，替换文件后同步改这里就能绕过 CDN 缓存；新增一首只需在表里加一行。
const DERIVATIVE_TRACKS = [
  ['云烟成雨', '1.0', 'yunyan-chengyu.mp3', 'a57ebeff7a64'],
  ['单相思', '1.0', 'danxiangsi.mp3', 'f645a1e4bb90'],
  ['江南', '1.0', 'jiangnan.mp3', '6836f1989035'],
  ['群青', '1.0', 'qunqing.mp3', '4a57d94b4ea6'],
  ['雨爱', '1.0', 'yuai.mp3', '8428a5a9df1e'],
  ['不问天', '1.1', 'buwentian.mp3', 'ba84af9fedbd'],
  ['世末积雨云', '1.1', 'shimo-jiyuyun.mp3', 'c44ecef8ded1'],
  ['失落沙洲', '1.1', 'shiluo-shazhou.mp3', '8c1ca0c5f934'],
  ['春天的芭蕾', '1.1', 'chuntian-de-balei.mp3', 'd15453441f50'],
  ['梦境与魔女', '1.1', 'mengjing-yu-monv.mp3', 'd0a5868fbab7'],
  ['神曼波', '1.1', 'shenmanbo.mp3', '37a67e350cbf'],
  ['心墙', '', 'xinqiang.mp3', '4d9823892608'],
  ['天狼星的心脏', '', 'tianlangxing-de-xinzang.mp3', 'b986e4c72837'],
  // Diffsinger 二创：BV1ohpj6vEVo《茉莉雨》（原曲 林俊杰）、BV1a7pm61EVt《マリーの架空世界》（原曲 じん）
  // 两首都是 UP 主自制翻调，简介未标注声库版本，故 modelVersion 留空
  ['茉莉雨', '', 'moli-yu.mp3', '905eb3aabe7b'],
  ['マリーの架空世界', '', 'mary-no-kakuu-sekai.mp3', '7f8f5c4ec906']
].map(([songName, modelVersion, fileName, contentHash], index) => ({
  song_id: -1101 - index, // 负数 id 与真实歌曲区分，保证卡片播放键能匹配到
  row_key: `小松绿-${songName}`,
  // song_name 也带前缀，避免和同名的直播歌共用收藏/评分身份
  song_name: `小松绿-${songName}`,
  display_song_name: `小松绿-${songName}`,
  display_version: modelVersion,
  artist: DERIVATIVE_ARTIST,
  type: '',
  language: '',
  audio: `assets/derivative/${fileName}?v=${contentHash}`
}));

// 曾经内置、但本地已经没有音频文件（点播放只会提示"暂时没有收录音频"）的二创歌。
// 旧浏览器里可能还留着一份 localStorage 副本，加载时按名字剔除，免得它们又被顶回列表。
const LEGACY_DERIVATIVE_WITHOUT_AUDIO = new Set([
  'ai小松绿爱情讯息 3',
  '小松绿春意红包 2',
  '小松绿5.20am',
  'xsl大悲咒纯享版',
  'ai小松绿虚言',
  'ai小松绿千金胧梦'
].map(name => name.toLowerCase()));

// 内置的二创歌曲（随站点版本发布，勾选"只看二创"才显示）。
// 这里的每一首都必须带 assets/derivative/ 下的音频文件；没有音频的不要登记，否则列表里会出现点不响的歌。
const BUILTIN_DERIVATIVE = [
  ...DERIVATIVE_TRACKS
];

// 加载二创歌曲（内置 + 本地导入），勾选"只看二创"时合并进列表
function loadDerivativeSongs() {
  let local = [];
  try {
    const raw = localStorage.getItem(DERIVATIVE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (Array.isArray(arr)) local = arr.filter(s => s && (s.song_name || s.display_song_name));
  } catch (e) { local = []; }
  // 内置二创歌（含 assets/derivative 音频）始终可见，本地导入只作为补充，
  // 否则老浏览器里残留的 localStorage 会把新上线的二创歌整批顶掉。
  const builtinNames = new Set(BUILTIN_DERIVATIVE.map(s => String(s.song_name || '').trim().toLowerCase()));
  // 已下线（本地没有音频文件）的老内置二创歌：即使 localStorage 里还留着也不再显示
  const isDropped = s => LEGACY_DERIVATIVE_WITHOUT_AUDIO.has(
    String(s.song_name || s.display_song_name || '').trim().toLowerCase()
  );
  const list = [
    ...BUILTIN_DERIVATIVE.map(s => ({ ...s, custom: true, derivative: true })),
    ...local.filter(s => !builtinNames.has(String(s.song_name || s.display_song_name || '').trim().toLowerCase()))
      .filter(s => !isDropped(s))
      .map(s => ({ ...s, custom: true, derivative: true }))
  ];
  // 为缺 song_id 的二创歌补唯一负数 id（保证卡片播放键能匹配到、能播放）
  let nextId = -2000;
  list.forEach(s => { if (typeof s.song_id === 'number' && s.song_id < nextId) nextId = s.song_id; });
  state.derivativeSongs = list.map(s => {
    const normalized = {
      ...s,
      language: normalizeLanguageTag(s.language || ''),
      type: normalizeTypeTags(s.type || '')
    };
    if (typeof s.song_id === 'number' && s.song_id !== null) return normalized;
    return { ...normalized, song_id: nextId--, custom: true, derivative: true };
  });
}
// 保存二创歌曲到本地
function saveDerivativeSongs() {
  try { localStorage.setItem(DERIVATIVE_KEY, JSON.stringify(state.derivativeSongs)); }
  catch (e) { /* ignore */ }
}

// 「二创歌曲」开关（工具栏按钮）与 state.songFilters.derivativeOnly 保持同步
function syncDerivativeOnlyButton() {
  const btn = dom.derivativeOnlyBtn;
  if (!btn) return;
  const on = !!state.songFilters.derivativeOnly;
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  const label = btn.querySelector('.derivative-label');
  if (label) label.textContent = on ? '二创歌曲（开）' : '二创歌曲';
}

function setDerivativeOnly(on) {
  state.songFilters.derivativeOnly = !!on;
  syncDerivativeOnlyButton();
  applySongFilters();
}

// 把导入的歌曲数据加入二创歌曲（标记 custom:true），去重（按歌名），并重新渲染
function importDerivativeSongsFromData(items) {
  const arr = Array.isArray(items) ? items : [];
  const existing = new Set(state.derivativeSongs.map(s => (s.display_song_name || s.song_name || '').trim()));
  // 为新增二创歌分配唯一负数 song_id，避免与真实歌曲冲突，保证播放点击能匹配到
  let nextDerivId = -2000;
  state.derivativeSongs.forEach(s => { if (s.song_id && s.song_id < nextDerivId) nextDerivId = s.song_id; });
  arr.forEach(item => {
    const name = String((item.display_song_name || item.song_name || item.row_key || '').trim());
    if (!name) return;
    const key = name.toLowerCase();
    if (existing.has(key)) return; // 去重
    state.derivativeSongs.push({
      song_id: nextDerivId--, // 唯一负数 id
      row_key: name,
      song_name: name,
      display_song_name: item.display_song_name || name,
      artist: item.artist || '',
      artist_search: '',
      feat_artist: '',
      sing_count: 0,
      last_sing_at: '',
      status_labels: '',
      language: normalizeLanguageTag(item.language || ''),
      display_version: '',
      tone: '',
      remark: '',
      type: normalizeTypeTags(item.type || ''),
      identification: '',
      custom: true, // 二创歌曲标记
      derivative: true
    });
    existing.add(key);
  });
  saveDerivativeSongs();
  applySongFilters();
}

// 中意存档服务器接口
const FAV_API_BASE = '/api/fav/';
const favCurrentName = async () => (await storageGet(FAV_CURRENT_KEY))[FAV_CURRENT_KEY] || '';
const setFavCurrentName = name => storageSet({ [FAV_CURRENT_KEY]: name }, { throwOnError: true });
function updateFavCurrentNameUi() {
  const name = (state.favCurrentNameValue || '').trim();
  dom.favCurrentName.textContent = name ? `当前清单：${name}` : '当前清单：未保存';
}

const state = {
  currentRoomKey: 'xiaosonglu',
  favCurrentNameValue: '', // 当前中意清单名（本地记录 + 刷新拉取依据）
  favAutoSyncEnabled: false,
  favAutoSyncReady: false,
  favAutoSyncPhase: 'off',
  favAutoSyncError: '',
  favAutoSyncEtag: '',
  favAutoSyncAckSignature: '',
  favAutoSyncGeneration: 0,
  favAutoSyncRevision: 0,
  favAutoSyncAckRevision: 0,
  favAutoSyncPending: false,
  favAutoSyncLoop: null,
  favAutoSyncAbortController: null,
  favAutoSyncOperationController: null,
  favAutoSyncConflict: null,
  favAutoSyncTriggerId: 'headerFavAutoSyncToggle',
  favArchiveOperationEpoch: 0,
  favArchiveOperationController: null,
  currentRoom: getRoomConfig('xiaosonglu'),
  settings: {
    lastRoomKey: 'xiaosonglu',
    roomSettings: {}
  },
  searchMode: 'mixed',
  filtersVisible: false,
  favoritesOnly: false,
  derivativeSongs: [], // 二创歌曲（手动导入，勾选"只看二创"才显示）
  allSongs: [],
  filteredSongs: [],
  favoritesMap: {},
  favoriteList: [],
  favoritesImportVisible: false,
  selectedSong: null,
  isSongLoading: false,
  songDataUpdatedAt: null,
  songDataFromCache: false,
  detailsCache: {},
  historyMeta: null,
  historyEntries: [],
  historyPage: 1,
  historyTotalPages: 1,
  historySelectedDate: null,
  isHistoryLoading: false,
  songFilters: {
    query: '',
    countMin: null,
    countMax: null,
    daysMin: null,
    daysMax: null,
    languages: [],
    tags: [],
    derivativeOnly: false,
    sortField: 'last_sing_at',
    sortDir: 'desc'
  },
  audioIndex: null,
  audioIndexLoaded: false,
  cutInfo: null,
  playlist: [],
  songlists: [],
  songlistView: { type: 'list' },
  // 「按评分排序」需要先批量拉回全量评分再重排，用单调序号防止并发/过期回写
  ratingSortLoading: false,
  ratingSortEpoch: 0,
  djxslPlayableIds: new Set(),
  djxslPlayableKeys: new Set(),
  djxslModesById: new Map(),
  djxslModesByKey: new Map(),
  djxslChartCountById: new Map(),
  djxslChartCountByKey: new Map(),
  djxslManifestLoaded: false
};

const dom = {};

function $(id) {
  return document.getElementById(id);
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text, window.location.href);
    if (url.protocol === 'http:' || url.protocol === 'https:') return text;
  } catch (e) { /* ignore invalid URL */ }
  return '';
}

function getSongCutUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^https?:\/\//i.test(text)) return safeHttpUrl(text);
  const match = text.match(/(BV[0-9A-Za-z]+)/i);
  return match ? `https://www.bilibili.com/video/${match[1]}/` : '';
}

function showToast(message, duration = 2200) {
  const toast = dom.toast;
  if (!toast) return;
  const text = String(message ?? '');
  toast.classList.remove('is-christmas-letter');
  toast.textContent = text;
  if (
    document.documentElement.dataset.skin === 'christmas' &&
    /^已复制(：|歌名)/.test(text) &&
    typeof window.XSLFestivalSkin?.celebrateCopy === 'function'
  ) {
    try {
      window.XSLFestivalSkin.celebrateCopy({ message: text, toastEl: toast });
    } catch (e) { /* 皮肤动效异常不影响基础提示 */ }
  }
  clearTimeout(showToast._timer);
  clearTimeout(showToast._hideTimer);
  if (typeof toast.showPopover === 'function') {
    try {
      if (!toast.matches(':popover-open')) toast.showPopover();
    } catch (err) {}
  }
  toast.classList.add('show');
  showToast._timer = setTimeout(() => {
    toast.classList.remove('show');
    if (typeof toast.hidePopover === 'function') {
      showToast._hideTimer = setTimeout(() => {
        if (!toast.classList.contains('show')) {
          try {
            if (toast.matches(':popover-open')) toast.hidePopover();
          } catch (err) {}
        }
      }, 260);
    }
  }, duration);
}

function setHeaderStatus(text, cls = '') {
  if (!dom.headerStatus) return;
  dom.headerStatus.textContent = text;
  dom.headerStatus.className = `status-pill${cls ? ` ${cls}` : ''}`;
}

function formatTone(tone) {
  if (tone === null || tone === undefined || tone === '') return '';
  const num = Number(tone);
  if (Number.isFinite(num)) {
    if (num > 0) return `+${num}`;
    return `${num}`;
  }
  return String(tone);
}

function getDaysAgo(dateText) {
  if (!dateText) return null;
  const raw = String(dateText).trim();
  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw);
  let then;
  if (ymd) {
    then = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
  } else {
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return null;
    then = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }
  if (Number.isNaN(then.getTime())) return null;
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((start - then) / 86400000));
}

function formatLastSing(dateText) {
  if (!dateText) return '—';
  const days = getDaysAgo(dateText);
  if (days === null) return dateText;
  if (days === 0) return '今天';
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  if (days < 30) return `${Math.floor(days / 7)} 周前`;
  return dateText;
}

const INTERNAL_STATUS_LABELS = new Set([
  '歌切直补',
  '待原始回放定位',
  '待后续回放时间定位',
  '歌切合集补录',
  '自动识别待人工复核'
]);

const INTERNAL_TYPE_LABELS = new Set([
  '歌切补录'
]);

const INTERNAL_TYPE_LABEL_RE = /待(?:审核|复核|核实|确认|补|定)|未核实|出处待/;

function splitStatusLabels(text) {
  return String(text || '')
    .split(/[、,，]/)
    .map(item => item.trim())
    .filter(Boolean);
}

function splitTypeLabels(text) {
  return String(text || '')
    .split(/[、,，/／|｜]/)
    .map(item => item.trim())
    .filter(Boolean);
}

function isInternalStatusLabel(label) {
  const text = String(label || '').trim();
  if (!text) return false;
  if (INTERNAL_STATUS_LABELS.has(text)) return true;
  // 含识歌流水线关键词的一律不展示（自动识别/待复核/待审核/歌切复核/回放定位/歌切补录等），
  // 这些是内部处理标记，不是给用户看的信息
  return /自动识别|待人工复核|待复核|待审核|歌切.*复核|歌切确认|交叉验证|回放定位|歌切直补|歌切补录|合集补录/.test(text);
}

function isInternalTypeLabel(label) {
  const text = String(label || '').trim();
  if (!text) return false;
  if (INTERNAL_TYPE_LABELS.has(text)) return true;
  return INTERNAL_TYPE_LABEL_RE.test(text);
}

function getVisibleStatusLabels(value) {
  const labels = Array.isArray(value) ? value : splitStatusLabels(value);
  return labels.filter(label => !isInternalStatusLabel(label));
}

function getVisibleTypeLabels(value) {
  return splitTypeLabels(normalizeTypeTags(value))
    .filter(label => !isInternalTypeLabel(label))
    .slice(0, 5);
}

function getVisibleStatusText(value) {
  return getVisibleStatusLabels(value).join('、');
}

function getLanguageBadgeClass(lang) {
  const tags = typeof splitLanguageTags === 'function'
    ? splitLanguageTags(lang)
    : [normalizeLanguageTag(lang)].filter(Boolean);
  if (!tags.length) return 'lang-other';
  if (tags.includes('英文') || tags.includes('英语')) return 'lang-en';
  if (tags.includes('粤语')) return 'lang-cantonese';
  if (tags[0] === '中文') return 'lang-zh';
  if (tags[0] === '日文') return 'lang-ja';
  return 'lang-other';
}

function copyToClipboard(text) {
  const value = String(text ?? '');
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard.writeText(value).then(() => true, () => fallbackCopy(value));
  }
  return Promise.resolve(fallbackCopy(value));
}

function fallbackCopy(text) {
  const previousFocus = document.activeElement;
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.top = '0';
  document.body.appendChild(ta);
  let ok = false;
  try {
    ta.select();
    ok = document.execCommand('copy');
  } catch (err) {
    ok = false;
  }
  document.body.removeChild(ta);
  if (previousFocus && typeof previousFocus.focus === 'function') {
    try { previousFocus.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
  }
  return ok;
}

// ---- 存储：localStorage（Promise 封装） ----

function storageGet(keys) {
  return Promise.resolve().then(() => {
    const list = Array.isArray(keys) ? keys : [keys];
    const out = {};
    list.forEach(key => {
      try {
        const raw = localStorage.getItem(key);
        out[key] = raw === null ? null : JSON.parse(raw);
      } catch (err) {
        out[key] = null;
      }
    });
    return out;
  });
}

function storageSet(obj, { throwOnError = false } = {}) {
  return Promise.resolve().then(() => {
    let firstError = null;
    Object.keys(obj).forEach(key => {
      try {
        localStorage.setItem(key, JSON.stringify(obj[key]));
        // 中意数据变化 → 同页广播给 content script（插件 viridis-sync.js）
        // storage 事件只在其他标签页触发，同页操作要靠自定义事件通知
        if (key === FAVORITES_KEY) {
          try {
            window.dispatchEvent(new CustomEvent('favorites:shared:changed', { detail: obj[key] }));
          } catch (e) { /* 忽略 */ }
        }
      } catch (err) {
        if (!firstError) firstError = err;
        console.warn('[歌单网页] 保存失败（localStorage 可能已满或不可用）:', key, err);
      }
    });
    if (throwOnError && firstError) {
      const error = new Error('本地存档保存失败，请检查浏览器存储权限或先导出备份');
      error.cause = firstError;
      throw error;
    }
  });
}

function storageRemove(keys) {
  return Promise.resolve().then(() => {
    const list = Array.isArray(keys) ? keys : [keys];
    list.forEach(key => {
      try {
        localStorage.removeItem(key);
      } catch (err) {
        console.warn('[歌单网页] 清理本地存储失败:', key, err);
      }
    });
  });
}

async function loadGlobalSettings() {
  const result = await storageGet(['settings:global']);
  const saved = result['settings:global'];
  if (saved && typeof saved === 'object') {
    state.settings = {
      lastRoomKey: saved.lastRoomKey || 'xiaosonglu',
      roomSettings: saved.roomSettings || {}
    };
  }
}

async function saveGlobalSettings() {
  await storageSet({ 'settings:global': state.settings });
}

function renderRoomContextSummary() {
  const current = state.currentRoom;
  if (dom.roomSubtitle) dom.roomSubtitle.textContent = current.subtitle;
}

function getSongSearchText(song, mode) {
  const name = `${song.display_song_name || ''} ${song.song_name || ''} ${song.search_name || ''} ${song.row_key || ''}`.toLowerCase();
  const artist = `${song.artist || ''} ${song.artist_search || ''} ${song.feat_artist || ''}`.toLowerCase();
  const version = `${song.display_version || ''} ${song.type || ''} ${song.remark || ''}`.toLowerCase();
  if (mode === 'song') return `${name} ${(song.display_version || '').toLowerCase()}`;
  if (mode === 'artist') return artist;
  return `${name} ${artist} ${version}`;
}

function dedupeSongs(rows) {
  const map = new Map();
  rows.forEach((row, index) => {
    const song = normalizeRoomSong(row, index);
    const key = song.song_name || song.row_key || String(song.song_id || index);
    if (!map.has(key)) {
      map.set(key, song);
      return;
    }
    const existing = map.get(key);
    const mergedStatuses = new Set([...splitStatusLabels(existing.status_labels), ...splitStatusLabels(song.status_labels)]);
    existing.status_labels = Array.from(mergedStatuses).join('、');
    if (!existing.last_sing_at || (song.last_sing_at && song.last_sing_at > existing.last_sing_at)) {
      existing.last_sing_at = song.last_sing_at;
    }
    if ((song.sing_count || 0) > (existing.sing_count || 0)) {
      existing.sing_count = song.sing_count;
    }
    if (!existing.identification && song.identification) existing.identification = song.identification;
  });
  return Array.from(map.values());
}

function getLocalResourceUrl(resourcePath) {
  return (window.APP_BASE_URL || '') + resourcePath;
}

// 内嵌数据映射：本地 JSON 路径 -> window.XSL_DATA 里的键（file:// 下 fetch 不可用时回退）
const EMBEDDED_DATA_MAP = {
  'data/xiaosonglu/song_catalog.json': 'song_catalog',
  'data/xiaosonglu/history_index.json': 'history_index',
  'data/xiaosonglu/song_details.json': 'song_details',
  'data/xiaosonglu/audio_index.json': 'audio_index',
  'data/xiaosonglu/song_cut_info.json': 'song_cut_info'
};

async function fetchLocalJson(resourcePath) {
  try {
    const resp = await fetch(getLocalResourceUrl(resourcePath), { cache: 'no-cache' });
    if (resp.ok) {
      try {
        return await resp.json();
      } catch (err) {
        throw new Error(`JSON 解析失败（${err.message}）`);
      }
    }
    throw new Error(`HTTP ${resp.status}`);
  } catch (err) {
    // file:// 等场景 fetch 本地 JSON 会被 CORS 拦截 -> 回退内嵌数据
    const embeddedKey = EMBEDDED_DATA_MAP[resourcePath];
    if (embeddedKey && window.XSL_DATA && window.XSL_DATA[embeddedKey]) {
      return window.XSL_DATA[embeddedKey];
    }
    throw new Error(`本地数据文件读取失败：${err.message || err}`);
  }
}

function paginateLocalHistory(entries, page, pageSize) {
  const total = Array.isArray(entries) ? entries.length : 0;
  const safeSize = Math.max(1, Number(pageSize) || 30);
  const totalPages = total ? Math.ceil(total / safeSize) : 1;
  const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (safePage - 1) * safeSize;
  return {
    page: safePage,
    totalPages,
    entries: entries.slice(start, start + safeSize)
  };
}

function mapLocalHistoryEntry(entry) {
  return {
    song_name: entry.song_name || '',
    sing_time: entry.sing_time || entry.start_time || '',
    statuses: Array.isArray(entry.statuses) ? entry.statuses : splitStatusLabels(entry.statuses),
    artist: entry.artist || '',
    replay_title: entry.replay_title || '',
    replay_url: entry.replay_url || '',
    cut_link: getSongCutUrl(entry.cut_link)
  };
}

async function getCachedSongs(roomKey) {
  const keys = getStorageKeys(roomKey);
  const result = await storageGet([keys.songCache, keys.songCacheTime]);
  const cache = result[keys.songCache];
  const time = result[keys.songCacheTime];
  if (!Array.isArray(cache) || !time) return null;
  if (Date.now() - time > SONG_CACHE_TTL) return null;
  return { songs: cache, time };
}

async function saveSongCache(roomKey, songs) {
  const keys = getStorageKeys(roomKey);
  await storageSet({
    [keys.songCache]: songs,
    [keys.songCacheTime]: Date.now()
  });
}

async function loadSongData(forceRefresh = false) {
  const roomKey = state.currentRoomKey;
  const room = state.currentRoom;
  state.isSongLoading = true;
  setHeaderStatus('歌单加载中…');

  // 只保留主播唱过的歌（sing_count > 0）；未唱过的不出现在歌单/中意里。
  // 仅旧 localStorage 缓存需要用 canonicalTypeForCachedSong 归一化；新鲜拉回的 JSON 直接保留自身 type。
  const keepSungSongs = (songs, { fromCache = false } = {}) => {
    const raw = Array.isArray(songs) ? songs : [];
    return raw
      .filter(song => song && typeof song === 'object')
      .map(song => ({
        ...song,
        language: normalizeLanguageTag(song.language || ''),
        type: fromCache ? canonicalTypeForCachedSong(song) : normalizeTypeTags(song.type || '')
      }))
      .filter(song => (Number(song.sing_count) || 0) > 0);
  };

  try {
    if (!forceRefresh) {
      const cached = await getCachedSongs(roomKey);
      if (cached) {
        if (state.currentRoomKey !== roomKey) return; // 已切换房间，丢弃过期结果
        let hydratedCached = null;
        try {
          hydratedCached = keepSungSongs(cached.songs, { fromCache: true });
        } catch (cacheErr) {
          console.warn('[歌单网页] 歌曲缓存损坏，回退网络拉取:', cacheErr);
          hydratedCached = null;
        }
        if (hydratedCached && (hydratedCached.length > 0 || cached.songs.length === 0)) {
          state.allSongs = hydratedCached;
          applySongFilters();
          setHeaderStatus('歌单已更新', 'ok');
          updateSongMetaText(new Date(cached.time), true);
          return;
        }
        const storageKeys = getStorageKeys(roomKey);
        await storageRemove([storageKeys.songCache, storageKeys.songCacheTime]);
      }
    }

    let songs;
    if (room.sourceType === 'local-json' && room.songDataUrl) {
      const payload = await fetchLocalJson(room.songDataUrl);
      songs = dedupeSongs(Array.isArray(payload.songs) ? payload.songs : []);
    }

    if (state.currentRoomKey !== roomKey) return; // 已切换房间，丢弃过期结果
    state.allSongs = keepSungSongs(songs || [], { fromCache: false });
    await saveSongCache(roomKey, songs || []); // 缓存原始数据，缓存命中时才能重新计算隐藏数
    applySongFilters();
    setHeaderStatus('歌单已更新', 'ok');
    updateSongMetaText(new Date(), false);
    showToast(`歌单已刷新，共 ${state.allSongs.length} 首`);
  } catch (error) {
    if (state.currentRoomKey !== roomKey) return;
    console.error('[歌单网页] 加载歌曲失败:', error);
    setHeaderStatus('歌单加载失败', 'err');
    renderSongs(error.message);
  } finally {
    state.isSongLoading = false;
  }
}

function updateSongMetaText(dateObj, fromCache) {
  state.songDataUpdatedAt = dateObj || null;
  state.songDataFromCache = !!fromCache;
  const count = state.filteredSongs.length;
  const isDerivative = !!state.songFilters.derivativeOnly;
  const total = isDerivative ? state.derivativeSongs.length : state.allSongs.length;
  dom.songMetaText.textContent = isDerivative
    ? `共 ${total} 首二创歌曲 · 当前显示 ${count} 首`
    : `共 ${total} 首歌曲 · 当前显示 ${count} 首`;
}

function normalizeSongIdentity(song) {
  return String(song?.song_name || song?.display_song_name || song?.row_key || '')
    .normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('und');
}

// A pre-update local cache may still contain the broad “虚拟歌手” label. When
// the embedded canonical catalog has the same song, use its reviewed type;
// built lazily once as an O(N) Map to avoid O(N^2) main-thread stalls.
let _canonicalTypeCatalogRef = null;
let _canonicalTypeMap = null;

function getCanonicalTypeMap() {
  const catalog = window.XSL_DATA?.song_catalog?.songs;
  if (!Array.isArray(catalog)) return null;
  if (_canonicalTypeCatalogRef === catalog && _canonicalTypeMap) return _canonicalTypeMap;
  const map = new Map();
  for (let i = 0; i < catalog.length; i++) {
    const item = catalog[i];
    if (!item || typeof item !== 'object') continue;
    const identity = normalizeSongIdentity(item);
    if (identity && !map.has(identity)) {
      map.set(identity, normalizeTypeTags(item.type || ''));
    }
  }
  _canonicalTypeCatalogRef = catalog;
  _canonicalTypeMap = map;
  return map;
}

function canonicalTypeForCachedSong(song) {
  const map = getCanonicalTypeMap();
  if (map) {
    const identity = normalizeSongIdentity(song);
    if (identity && map.has(identity)) return map.get(identity);
  }
  return normalizeTypeTags(song?.type || '');
}

// 拼音检索：为歌曲按字段生成拼音索引（全拼 + 首字母），供搜索匹配
const pinyinCache = new Map();
let pinyinLoadPromise = null;
// 懒加载 pinyin-pro（仅用户使用搜索/拼音检索时才加载，首页不加载省 315KB）
function loadPinyinPro() {
  if (window.pinyinPro) return Promise.resolve();
  if (pinyinLoadPromise) return pinyinLoadPromise;
  pinyinLoadPromise = new Promise((resolve) => {
    const s = document.createElement('script');
    const scriptPath = 'js/pinyin-pro.js?v=1';
    s.src = typeof getLocalResourceUrl === 'function'
      ? getLocalResourceUrl(scriptPath)
      : ((window.APP_BASE_URL || '') + scriptPath);
    s.onload = () => {
      resolve();
      // 库就绪前若已经搜过，那些歌曲当时算不出拼音（不会被缓存，见 getSongPinyin），
      // 这里补一次重算，否则用户要再动一下输入框才能出结果。
      if (dom.searchInput && (dom.searchInput.value || '').trim()) applySongFilters();
    };
    s.onerror = () => {
      // 断网或加载失败时清空 Promise，允许网络恢复后重试
      pinyinLoadPromise = null;
      if (typeof s.remove === 'function') s.remove();
      resolve();
    };
    document.head.appendChild(s);
  });
  return pinyinLoadPromise;
}

function buildPinyinIndex(text) {
  const raw = String(text || '').trim();
  if (!raw || !window.pinyinPro) return { full: '', initials: '' };
  const arr = window.pinyinPro.pinyin(raw, { toneType: 'none', type: 'array', nonZh: 'consecutive', v: true });
  const full = arr.join('').toLowerCase().replace(/\s+/g, '');
  const initials = arr
    .flatMap(token => String(token || '').trim().split(/\s+/).filter(Boolean))
    .map(part => {
      const m = part.match(/[a-z0-9]/i);
      return m ? m[0] : part.charAt(0);
    })
    .join('')
    .toLowerCase();
  return { full, initials };
}

function getSongPinyin(song, mode = 'mixed') {
  const key = song.row_key || song.song_name || song.song_id;
  // 库还没就绪时不要落缓存也不要以空结果为准：早期版本把这里的空结果写进了缓存，
  // 结果冷启动后第一次输入就把所有歌的拼音索引固定成空串，拼音检索从此整个失效。
  if (!window.pinyinPro) return { full: '', initials: '' };
  let entry = pinyinCache.get(key);
  if (!entry) {
    entry = {
      song: { full: '', initials: '' },
      artist: { full: '', initials: '' },
      mixed: { full: '', initials: '' }
    };
    try {
      const displayName = String(song.display_song_name || '').trim();
      const rawName = String(song.song_name || '').trim();
      const songText = displayName && rawName && displayName !== rawName
        ? `${displayName} ${rawName}`
        : (displayName || rawName);
      const artistText = [song.artist || '', song.artist_search || '', song.feat_artist || '']
        .map(v => String(v || '').trim())
        .filter(Boolean)
        .join(' ');
      const songPy = buildPinyinIndex(songText);
      const artistPy = buildPinyinIndex(artistText);
      entry = {
        song: songPy,
        artist: artistPy,
        mixed: {
          full: `${songPy.full}${artistPy.full}`,
          initials: `${songPy.initials}${artistPy.initials}`
        }
      };
    } catch (e) { /* 拼音生成失败不影响普通搜索 */ }
    pinyinCache.set(key, entry);
  }
  if (mode === 'song') return entry.song;
  if (mode === 'artist') return entry.artist;
  return entry.mixed;
}

// 匹配前统一去掉非字母数字：pinyin-pro 遇到日文假名会原样保留，
// 于是「少女レイ」的 full 变成 "shaonvレイみきとp/chuyinミク"，里面混着假名和斜杠，
// 用户敲 "shaonv" 之后的任何字母都匹配不上。去掉噪声后至少能匹配到假名之前的汉字部分。
function normalizePinyinForMatch(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// 仅当搜索词不含汉字/假名/谚文等非 ASCII 字符时才允许走拼音回退，
// 避免「a完全不存在的歌名」剥离汉字后退化为「a」误命中大批歌曲。
function canUsePinyinFallback(query) {
  const text = String(query || '').trim();
  if (!text) return false;
  if (/[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/.test(text)) return false;
  if (/[^\x00-\x7F\s'’\-_.,]/.test(text)) return false;
  return normalizePinyinForMatch(text).length > 0;
}

function getAllRatingKeys() {
  const keys = [];
  const seen = new Set();
  for (const song of [...state.allSongs, ...state.derivativeSongs]) {
    const key = String(song && (song.display_song_name || song.song_name || song.row_key) || '').trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

function applySongFilters() {
  const options = arguments[0] && typeof arguments[0] === 'object' ? arguments[0] : {};
  const skipRatingLoad = !!options.skipRatingLoad;
  if (!skipRatingLoad) {
    state.ratingSortEpoch = (state.ratingSortEpoch || 0) + 1;
  }
  const currentRatingEpoch = state.ratingSortEpoch;

  const query = (dom.searchInput.value || '').trim().toLowerCase();
  state.songFilters.query = query;
  state.songFilters.tags = Array.from(new Set(
    state.songFilters.tags.flatMap(tag => splitTypeLabels(normalizeTypeTags(tag))),
  ));

  // 先按「二创歌曲」模式选定数据源，再统一执行搜索、拼音回退、仅看中意与适用筛选
  const isDerivativeMode = !!state.songFilters.derivativeOnly;
  let rows = isDerivativeMode ? state.derivativeSongs.slice() : state.allSongs.slice();
  if (query) {
    const allowPinyin = canUsePinyinFallback(query);
    const q = allowPinyin ? normalizePinyinForMatch(query) : '';
    rows = rows.filter(song => {
      if (getSongSearchText(song, state.searchMode).includes(query)) return true;
      // 拼音检索：严格按当前搜索模式（歌名 / 歌手 / 综合）匹配全拼或首字母
      if (!q) return false;
      const pi = getSongPinyin(song, state.searchMode);
      return (pi.full && normalizePinyinForMatch(pi.full).includes(q))
        || (pi.initials && normalizePinyinForMatch(pi.initials).includes(q));
    });
  }

  rows = rows.filter(song => {
    if (!isDerivativeMode) {
      if (state.songFilters.countMin !== null && (song.sing_count || 0) < state.songFilters.countMin) return false;
      if (state.songFilters.countMax !== null && (song.sing_count || 0) > state.songFilters.countMax) return false;

      const days = getDaysAgo(song.last_sing_at);
      if (state.songFilters.daysMin !== null) {
        if (days === null || days < state.songFilters.daysMin) return false;
      }
      if (state.songFilters.daysMax !== null) {
        if (days === null || days > state.songFilters.daysMax) return false;
      }
    }

    if (!songMatchesLanguageFilter(song.language || '', state.songFilters.languages)) return false;
    if (state.songFilters.tags.length > 0) {
      const songTags = new Set(splitTypeLabels(normalizeTypeTags(song.type || '')));
      const selectedTags = state.songFilters.tags.flatMap(tag => splitTypeLabels(normalizeTypeTags(tag)));
      const hit = selectedTags.some(tag => songTags.has(tag));
      if (!hit) return false;
    }
    if (state.favoritesOnly && !isSongFavorited(song)) return false;
    return true;
  });

  rows.sort((a, b) => compareSongs(a, b, state.songFilters.sortField, state.songFilters.sortDir));
  state.filteredSongs = rows;

  // 手机筛选抽屉打开期间只更新筛选状态和结果数量；关闭后再统一重绘歌曲卡片。
  // 避免每点一次标签都在遮罩后面重建整份长列表，显著降低操作卡顿。
  const deferVisualRender = state.filtersVisible
    && isCompactMobileViewport();
  if (!deferVisualRender) {
    hydrateFavoriteList();
    renderSongs();
    renderFavorites();
    if (state.songDataUpdatedAt) {
      updateSongMetaText(state.songDataUpdatedAt, state.songDataFromCache);
    } else {
      updateSongMetaText(null, false);
    }
  }
  syncFilterSummary();

  // 「按评分排序」的均分存在服务端，卡片又是懒加载的，所以排序前传入全量曲库 keys 批量取回，
  // 用单调递增 ratingSortEpoch 隔离过期回写；仅在确实补拉到新评分时重排 1 次，避免重复重绘。
  if (state.songFilters.sortField === 'rating' && !skipRatingLoad) {
    const ratingApi = window.XSLRating || window.__XSL_RATING || null;
    if (ratingApi && typeof ratingApi.loadAll === 'function') {
      const keys = getAllRatingKeys();
      state.ratingSortLoading = true;
      Promise.resolve()
        .then(() => ratingApi.loadAll(keys))
        .catch(() => 0)
        .then(loaded => {
          if (state.ratingSortEpoch === currentRatingEpoch) {
            state.ratingSortLoading = false;
          }
          // 期间用户若换了筛选条件或换了排序方式，或已全部命中缓存（loaded === 0），无需重复重绘
          if (state.ratingSortEpoch !== currentRatingEpoch || state.songFilters.sortField !== 'rating') return;
          if (loaded === 0) return;
          applySongFilters({ skipRatingLoad: true });
        });
    }
  }
}

function compareSongs(a, b, field, dir) {
  let va;
  let vb;
  if (field === 'rating') {
    // 均分来自服务端。没评分的歌无论升序降序都排在最后（否则一堆 0 分会把降序结果淹掉）；
    // 两边都没评分时退回按演唱次数排，保证顺序稳定不随机。
    const ratingApi = window.XSLRating || window.__XSL_RATING || null;
    const keyOf = song => String(song && (song.display_song_name || song.song_name || song.row_key) || '').trim();
    const ra = ratingApi && ratingApi.averageOf ? ratingApi.averageOf(keyOf(a)) : 0;
    const rb = ratingApi && ratingApi.averageOf ? ratingApi.averageOf(keyOf(b)) : 0;
    const ca = ratingApi && ratingApi.countOf ? ratingApi.countOf(keyOf(a)) : 0;
    const cb = ratingApi && ratingApi.countOf ? ratingApi.countOf(keyOf(b)) : 0;
    if (!ca && !cb) return Number(b.sing_count || 0) - Number(a.sing_count || 0);
    if (!ca) return 1;
    if (!cb) return -1;
    if (ra < rb) return dir === 'asc' ? -1 : 1;
    if (ra > rb) return dir === 'asc' ? 1 : -1;
    return 0;
  }
  if (field === 'sing_count') {
    va = Number(a.sing_count || 0);
    vb = Number(b.sing_count || 0);
  } else if (field === 'last_sing_at') {
    va = a.last_sing_at || '';
    vb = b.last_sing_at || '';
  } else if (field === 'artist') {
    va = (a.artist || '').toLowerCase();
    vb = (b.artist || '').toLowerCase();
  } else {
    va = (a.display_song_name || a.song_name || '').toLowerCase();
    vb = (b.display_song_name || b.song_name || '').toLowerCase();
  }
  if (va < vb) return dir === 'asc' ? -1 : 1;
  if (va > vb) return dir === 'asc' ? 1 : -1;
  return 0;
}

let djxslManifestIds = new Set();
let djxslManifestKeys = new Set();
let djxslManifestModesById = new Map();
let djxslManifestModesByKey = new Map();
let djxslManifestChartCountById = new Map();
let djxslManifestChartCountByKey = new Map();

// 与 djxsl/js/chart-schema.js 的 detectPlatform() 规则一致：手机/平板走触屏谱面，PC 走键盘谱面（两端严格隔离）
function detectDjxslPlatform(override) {
  if (override === 'pc' || override === 'mobile') return override;
  try {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    if (nav) {
      if (nav.userAgentData && nav.userAgentData.mobile === true) return 'mobile';
      const ua = String(nav.userAgent || '');
      if (/Android|iPhone|iPod|iPad|Mobile/i.test(ua)) return 'mobile';
      if (nav.platform === 'MacIntel' && Number(nav.maxTouchPoints) > 1) return 'mobile';
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      if (window.matchMedia('(pointer: coarse) and (hover: none)').matches) return 'mobile';
    }
  } catch (e) { /* 检测失败按 PC */ }
  return 'pc';
}

function scanDjxslDraftStorage() {
  const ids = new Set();
  const modesById = new Map();
  if (typeof localStorage === 'undefined' || !localStorage) return { ids, modesById };
  const isMobile = detectDjxslPlatform() === 'mobile';
  const draftPattern = isMobile ? /^djxsl:mdraft:(\d+)$/ : /^djxsl:draft:(\d+)$/;
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      const match = draftPattern.exec(key);
      if (!match) continue;
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.notes) && parsed.notes.length > 0) {
        const songId = Number(match[1]);
        if (Number.isFinite(songId) && songId >= 0) {
          ids.add(songId);
          const mode = isMobile ? 'M8' : String(parsed.mode || '').trim().toUpperCase();
          if (mode === '4B' || mode === '6B' || mode === 'M8') {
            if (!modesById.has(songId)) modesById.set(songId, new Set());
            modesById.get(songId).add(mode);
          }
        }
      }
    }
  } catch (e) {}
  return { ids, modesById };
}

function cloneModeMap(source) {
  const out = new Map();
  if (source instanceof Map) {
    source.forEach((set, key) => {
      out.set(key, new Set(set));
    });
  }
  return out;
}

function modeMapsEqual(a, b) {
  if (!(a instanceof Map) || !(b instanceof Map) || a.size !== b.size) return false;
  for (const [k, setA] of a.entries()) {
    const setB = b.get(k);
    if (!(setB instanceof Set) || setA.size !== setB.size) return false;
    for (const m of setA) {
      if (!setB.has(m)) return false;
    }
  }
  return true;
}

function rebuildDjxslPlayableSets() {
  if (typeof state === 'undefined' || !state) return false;
  const prevIds = state.djxslPlayableIds instanceof Set ? state.djxslPlayableIds : new Set();
  const prevKeys = state.djxslPlayableKeys instanceof Set ? state.djxslPlayableKeys : new Set();
  const prevModesById = state.djxslModesById instanceof Map ? state.djxslModesById : new Map();
  const prevModesByKey = state.djxslModesByKey instanceof Map ? state.djxslModesByKey : new Map();
  const draft = scanDjxslDraftStorage();
  const nextIds = new Set(djxslManifestIds);
  draft.ids.forEach(id => nextIds.add(id));
  const nextKeys = new Set(djxslManifestKeys);
  const nextModesById = cloneModeMap(djxslManifestModesById);
  draft.modesById.forEach((modes, id) => {
    if (!nextModesById.has(id)) nextModesById.set(id, new Set());
    modes.forEach(m => nextModesById.get(id).add(m));
  });
  const nextModesByKey = cloneModeMap(djxslManifestModesByKey);
  let changed = nextIds.size !== prevIds.size || nextKeys.size !== prevKeys.size
    || !modeMapsEqual(nextModesById, prevModesById)
    || !modeMapsEqual(nextModesByKey, prevModesByKey);
  if (!changed) {
    for (const id of nextIds) {
      if (!prevIds.has(id)) { changed = true; break; }
    }
  }
  if (!changed) {
    for (const k of nextKeys) {
      if (!prevKeys.has(k)) { changed = true; break; }
    }
  }
  state.djxslPlayableIds = nextIds;
  state.djxslPlayableKeys = nextKeys;
  state.djxslModesById = nextModesById;
  state.djxslModesByKey = nextModesByKey;
  state.djxslChartCountById = new Map(djxslManifestChartCountById);
  state.djxslChartCountByKey = new Map(djxslManifestChartCountByKey);
  return changed;
}

async function loadDjxslPlayableManifest() {
  rebuildDjxslPlayableSets();
  try {
    if (typeof fetch !== 'function') {
      state.djxslManifestLoaded = true;
      return;
    }
    const response = await fetch('djxsl/charts/index.json');
    if (response && response.ok) {
      const data = await response.json();
      const platform = detectDjxslPlatform();
      const ids = new Set();
      const keys = new Set();
      const modesById = new Map();
      const modesByKey = new Map();
      const countById = new Map();
      const countByKey = new Map();
      // 统一登记：同一首歌在当前平台上的谱面数量与模式
      const register = (songId, nameKeys, count, modeList) => {
        if (!(count > 0)) return;
        const modes = modeList.map(m => String(m || '').trim().toUpperCase()).filter(Boolean);
        if (Number.isFinite(songId) && songId >= 0) {
          ids.add(songId);
          countById.set(songId, (countById.get(songId) || 0) + count);
          modes.forEach(m => {
            if (!modesById.has(songId)) modesById.set(songId, new Set());
            modesById.get(songId).add(m);
          });
        }
        const seenChartKeys = new Set();
        nameKeys.forEach(val => {
          const text = String(val || '').trim();
          if (!text || seenChartKeys.has(text)) return;
          seenChartKeys.add(text);
          keys.add(text);
          countByKey.set(text, (countByKey.get(text) || 0) + count);
          modes.forEach(m => {
            if (!modesByKey.has(text)) modesByKey.set(text, new Set());
            modesByKey.get(text).add(m);
          });
        });
      };
      if (data && data.songs && typeof data.songs === 'object' && !Array.isArray(data.songs)) {
        // v3：songs: { [songId]: { songId, rowKey, pcModes, pcCount, mobileModes, mobileCount, singCount } }
        Object.keys(data.songs).forEach(mapKey => {
          const entry = data.songs[mapKey];
          if (!entry || typeof entry !== 'object') return;
          const songId = Number(entry.songId ?? mapKey);
          const count = Number(platform === 'mobile' ? entry.mobileCount : entry.pcCount) || 0;
          const modeList = platform === 'mobile' ? entry.mobileModes : entry.pcModes;
          register(songId, [entry.rowKey, entry.songName, entry.displaySongName], count, Array.isArray(modeList) ? modeList : []);
        });
      } else {
        // v2：charts: [{ songId, mode, ... }]，按谱面所属平台过滤
        const charts = Array.isArray(data && data.charts) ? data.charts : [];
        charts.forEach(chart => {
          if (!chart || typeof chart !== 'object') return;
          const mode = String(chart.mode || '').trim().toUpperCase();
          const chartPlatform = chart.platform === 'mobile' || chart.platform === 'pc'
            ? chart.platform
            : (mode === 'M8' ? 'mobile' : 'pc');
          if (chartPlatform !== platform) return;
          register(Number(chart.songId), [chart.rowKey, chart.songName, chart.displaySongName], 1, mode ? [mode] : []);
        });
      }
      djxslManifestIds = ids;
      djxslManifestKeys = keys;
      djxslManifestModesById = modesById;
      djxslManifestModesByKey = modesByKey;
      djxslManifestChartCountById = countById;
      djxslManifestChartCountByKey = countByKey;
    }
  } catch (e) {
    // 兼容 file:// 或无清单环境，静默降级
  } finally {
    rebuildDjxslPlayableSets();
    if (typeof state !== 'undefined' && state) {
      state.djxslManifestLoaded = true;
      if (state.allSongs && state.allSongs.length) {
        renderSongs();
        renderFavorites();
      }
    }
  }
}

function getDjxslModesOfSong(song) {
  const modeSet = new Set();
  if (!song || typeof state === 'undefined' || !state) return [];
  const songId = Number(song.song_id ?? song.songId);
  if (Number.isFinite(songId) && songId >= 0 && state.djxslModesById instanceof Map) {
    const set = state.djxslModesById.get(songId);
    if (set instanceof Set) set.forEach(m => modeSet.add(m));
  }
  if (state.djxslModesByKey instanceof Map) {
    [song.row_key, song.rowKey, song.song_name, song.songName, song.display_song_name, song.displaySongName].forEach(val => {
      const text = String(val || '').trim();
      if (!text) return;
      const set = state.djxslModesByKey.get(text);
      if (set instanceof Set) set.forEach(m => modeSet.add(m));
    });
  }
  return Array.from(modeSet).sort();
}

function getDjxslChartCountOfSong(song) {
  if (!song || typeof state === 'undefined' || !state) return 0;
  let maxCount = 0;
  const songId = Number(song.song_id ?? song.songId);
  if (Number.isFinite(songId) && songId >= 0 && state.djxslChartCountById instanceof Map) {
    maxCount = Math.max(maxCount, state.djxslChartCountById.get(songId) || 0);
  }
  if (state.djxslChartCountByKey instanceof Map) {
    [song.row_key, song.rowKey, song.song_name, song.songName, song.display_song_name, song.displaySongName].forEach(val => {
      const text = String(val || '').trim();
      if (!text) return;
      maxCount = Math.max(maxCount, state.djxslChartCountByKey.get(text) || 0);
    });
  }
  return maxCount;
}

function buildDjxslBadgeLabel(song) {
  if (detectDjxslPlatform() === 'mobile') return '触屏音游';
  const modes = getDjxslModesOfSong(song).filter(m => m === '4B' || m === '6B');
  return modes.length ? `音游 ${modes.join('/')}` : '音游';
}

function buildDjxslScorePillHtml(song) {
  if (typeof window === 'undefined' || !window.XSL_DJXSL_ARCHIVE || typeof window.XSL_DJXSL_ARCHIVE.getSongPlaySummary !== 'function') {
    return '';
  }
  const summary = window.XSL_DJXSL_ARCHIVE.getSongPlaySummary(song);
  if (!summary) return '';
  const rawGrade = String(summary.bestGrade || 'C').trim().toUpperCase();
  const grade = (rawGrade === 'S' || rawGrade === 'A' || rawGrade === 'B' || rawGrade === 'C') ? rawGrade : 'C';
  const scoreText = Math.round(Number(summary.bestScore || 0)).toLocaleString('en-US');
  const rateText = `${Number(summary.bestRate || 0).toFixed(2)}%`;
  const titleParts = ['DJ.xsl 最高分'];
  if (summary.playCount > 0) titleParts.push(`累计游玩 ${summary.playCount} 次`);
  if (summary.clearStatus) titleParts.push(summary.clearStatus);
  if (summary.modes && summary.modes.length) titleParts.push(`模式 ${summary.modes.join('/')}`);
  return `<span class="djxsl-score-pill" title="${escHtml(titleParts.join(' · '))}"><span class="djxsl-score-grade grade-${grade.toLowerCase()}">${escHtml(grade)}</span><span class="djxsl-score-num">${escHtml(scoreText)}</span><span class="djxsl-score-rate">${escHtml(rateText)}</span></span>`;
}

function isSongDjxslPlayable(song) {
  if (!song || song.derivative || song.custom) return false;
  const songId = Number(song.song_id);
  if (!Number.isFinite(songId) || songId < 0) return false;
  if (typeof state === 'undefined' || !state) return false;
  if (state.djxslPlayableIds && state.djxslPlayableIds.has(songId)) return true;
  if (state.djxslPlayableKeys && state.djxslPlayableKeys.size) {
    const candidates = [song.row_key, song.song_name, song.display_song_name];
    for (let i = 0; i < candidates.length; i += 1) {
      const text = String(candidates[i] || '').trim();
      if (text && state.djxslPlayableKeys.has(text)) return true;
    }
  }
  return false;
}

function getSongCardHtml(song) {
  const favoriteKey = getFavoriteKey(song);
  const favoriteActive = isSongFavorited(song);
  const statuses = getVisibleStatusLabels(song.status_labels);
  const identification = (song.identification || '').trim();
  const days = getDaysAgo(song.last_sing_at);
  const badges = [];
  const visibleTypes = getVisibleTypeLabels(song.type);
  const locked = isLockedSong(song);
  const banned = isBannedSong(song);

  if (song.language) badges.push(`<span class="badge ${getLanguageBadgeClass(song.language)}">${escHtml(song.language)}</span>`);
  if (song.display_version) badges.push(`<span class="badge">Ver. ${escHtml(song.display_version)}</span>`);
  visibleTypes.forEach(type => badges.push(`<span class="badge">${escHtml(type)}</span>`));
  if (identification) badges.push(`<span class="badge id ${banned ? 'banned' : locked ? 'locked' : ''}">${escHtml(identification)}</span>`);
  if (song.tone !== '' && song.tone !== null && song.tone !== undefined) badges.push(`<span class="badge tone">Tone ${escHtml(formatTone(song.tone))}</span>`);

  const statusHtml = statuses.map(item => `<span class="badge status">${escHtml(item)}</span>`).join('');
  const artistLine = [song.artist || '', song.feat_artist ? `feat. ${song.feat_artist}` : ''].filter(Boolean).join(' · ');
  const bottomLine = [
    song.last_sing_at ? `最近：${formatLastSing(song.last_sing_at)}` : '最近：—',
    days === null ? '距今：—' : `距今：${days} 天`
  ].join(' · ');
  const cutUrl = getSongCutUrl(song.cut_link);
  const cutTitle = cutTitleOf(song);
  const cutLabel = cutTitle || '打开视频';
  const audioUrl = audioUrlOf(song);
  const mobileLiteMode = usesMobilePlaybackVisuals();
  const isNowPlaying = !!(player.current && String(player.current.song_id) === String(song.song_id) && player.playing);
  const waveHtml = isNowPlaying && !mobileLiteMode
    ? '<span class="playing-bars" aria-hidden="true"><span class="bar"></span><span class="bar"></span><span class="bar"></span></span>'
    : '';
  const songLabel = String(song.display_song_name || song.song_name || '歌曲').trim();
  const playBtnHtml = audioUrl
    ? `<button type="button" class="song-play-btn${isNowPlaying ? ' playing' : ''}" data-play-song="${song.song_id}" title="${isNowPlaying ? '暂停' : '播放音频'}" aria-label="${escHtml(isNowPlaying ? `暂停 ${songLabel}` : `播放 ${songLabel}`)}">${iconSvg(isNowPlaying ? 'pause' : 'caret-right')}</button>`
    : '';
  const inSomeSonglist = isSongInAnySonglist(song);
  const songlistAddHtml = `<button type="button" class="songlist-add-btn${inSomeSonglist ? ' in-some' : ''}" data-songlist-pick="${song.song_id}" title="${inSomeSonglist ? '已在歌单中，点击管理' : '加入歌单'}" aria-label="${escHtml(inSomeSonglist ? `管理歌单：${songLabel}` : `将 ${songLabel} 加入歌单`)}" aria-pressed="${inSomeSonglist ? 'true' : 'false'}">${iconSvg('folder-add')}</button>`;
  // 「下一首播放」锚点：歌词条右侧图标行下面的一枚小按钮，点击后这首歌会被插到
  // 播放列表里当前播放曲目的下一位。只有“已经在下一首”的那张卡片会点亮。
  const nextUpSong = player.queue === state.playlist && player.index >= 0 ? state.playlist[player.index + 1] : null;
  const isNextUp = !!(audioUrl && nextUpSong && String(nextUpSong.song_id) === String(song.song_id));
  const playNextHtml = audioUrl
    ? `<button type="button" class="song-next-btn${isNextUp ? ' next-up' : ''}" data-play-next="${song.song_id}" title="${isNextUp ? '已经在播放列表的下一首' : '下一首播放：插到当前播放歌曲的下一位'}">${iconSvg('step-forward')}<span>下一首播放</span></button>`
    : '';
  const djxslPlayable = isSongDjxslPlayable(song);
  const djxslBadgeLabel = djxslPlayable ? buildDjxslBadgeLabel(song) : '';
  const djxslBadgeHtml = djxslPlayable
    ? `<span class="djxsl-deco-badge" title="支持 DJ.xsl 音游游玩"><svg class="djxsl-deco-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5v7.6a2.2 2.2 0 1 1-1.2-1.96V5.1l7.4-1.8v6.2a2.2 2.2 0 1 1-1.2-1.96V4.9L5.5 6.1" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>${escHtml(djxslBadgeLabel)}</span>`
    : '';
  const djxslScorePillHtml = buildDjxslScorePillHtml(song);
  const djxslBtnHtml = djxslPlayable
    ? `<a class="song-djxsl-btn" href="${escHtml(`djxsl/?song=${encodeURIComponent(song.song_id)}&key=${encodeURIComponent(song.row_key || song.song_name || '')}&play=1`)}" data-djxsl-link="${escHtml(song.song_id)}" title="跳转到 DJ.xsl 打歌"><svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 3.2l8.3 4.8-8.3 4.8V3.2z" fill="currentColor"/></svg><span>去打歌</span></a>`
    : '';
  const subActionsHtml = (playNextHtml || djxslBtnHtml)
    ? `<div class="song-sub-actions">${playNextHtml}${djxslBtnHtml}</div>`
    : '';
  // 评分键用歌名：跨房间、跨数据重建都稳定（song_id 会随收录顺序浮动）；
  // 具体星级与交互由 js/rating.js 挂载，这里只留一个锚点。
  const ratingKey = String(song.display_song_name || song.song_name || song.row_key || '').trim();

  return `
    <div class="song-item${isNowPlaying ? ' now-playing' : ''}${state.selectedSong && state.selectedSong.song_id === song.song_id ? ' selected' : ''}${djxslPlayable ? ' djxsl-playable' : ''}" data-song-id="${song.song_id}"${ratingKey ? ` data-rating-key="${escHtml(ratingKey)}" data-rating-name="${escHtml(song.display_song_name || song.song_name || ratingKey)}"` : ''}>
      <div class="song-top">
        <div class="song-vinyl-wrap${isNowPlaying && !mobileLiteMode ? ' spinning' : ''}${audioUrl ? '' : ' no-audio'}"${audioUrl ? ` data-play-song="${song.song_id}"` : ''} title="${audioUrl ? (isNowPlaying ? '暂停' : '点击播放') : '暂无试听音频'}">
          <div class="song-vinyl">
            <div class="vinyl-core">${isNowPlaying && !mobileLiteMode ? '🌻' : '🌱'}</div>
          </div>
        </div>
        <div class="song-main">
          <div class="song-name-row">
            <span class="song-name-text">${escHtml(song.display_song_name || song.song_name || '')}</span>
            ${djxslBadgeHtml}
            ${waveHtml}
          </div>
          <div class="song-sub">${escHtml(artistLine || '歌手未填写')}</div>
        </div>
        <div class="song-action-stack">
          <div class="song-actions">
            ${playBtnHtml}
            ${songlistAddHtml}
            <button type="button" class="favorite-star${favoriteActive ? ' active' : ''}" data-favorite-key="${escHtml(favoriteKey)}" ${canFavoriteSong(song) ? '' : 'disabled'} title="${favoriteActive ? '取消中意' : '加入中意'}" aria-label="${escHtml(favoriteActive ? `取消中意 ${songLabel}` : `加入中意 ${songLabel}`)}" aria-pressed="${favoriteActive ? 'true' : 'false'}">${iconSvg(favoriteActive ? 'heart-fill' : 'heart')}</button>
          </div>
          ${subActionsHtml}
        </div>
      </div>
      <div class="badge-wrap">
        <button class="badge count" data-detail-song="${escHtml(song.song_name || song.row_key || '')}" data-detail-label="${escHtml(song.display_song_name || song.song_name || '')}" data-detail-count="${escHtml(song.sing_count || 0)}">次数 ${escHtml(song.sing_count || 0)}</button>
        ${badges.join('')}
        ${djxslScorePillHtml}
      </div>
      ${statuses.length ? `<div class="status-wrap">${statusHtml}</div>` : ''}
      <div class="song-bottom">
        <div class="song-bottom-left">
          <span>${escHtml(bottomLine)}</span>
        </div>
        <div class="song-rating-host" data-rating-host></div>
      </div>
      ${cutUrl ? `<div class="song-sub song-cut-row">歌切：<a href="${escHtml(cutUrl)}" target="_blank" rel="noreferrer" data-song-cut-link="${escHtml(cutUrl)}" title="${escHtml(cutTitle || cutUrl)}">${escHtml(cutLabel)}</a></div>` : ''}
    </div>
  `;
}

/* ===== 音频播放器（对齐 komichi-vup.com/sings 的在线播放能力） ===== */
const PLAYLIST_KEY = 'playlist:xiaosonglu';
const SONGLISTS_KEY = 'songlists:xiaosonglu';
const CROSS_PAGE_HANDOFF_KEY = 'xsl:cross-page-player:handoff:v1';
const CROSS_PAGE_HANDOFF_MAX_AGE = 5 * 60 * 1000;

// 内联图标（Ant Design 线性图标，sprite 定义在 index.html）
function iconSvg(id, extraClass = '') {
  return `<svg class="icon${extraClass ? ` ${extraClass}` : ''}" aria-hidden="true"><use href="#icon-${id}"></use></svg>`;
}

// 播放模式：random=随机播放 / single=单曲循环 / list=歌单循环（默认）
const PLAY_MODES = [
  { key: 'list',    icon: 'redo',    label: '歌单循环', desc: '按顺序播放，播完循环整个播放列表' },
  { key: 'random',  icon: 'random-shuffle', label: '随机播放', desc: '播完随机切换下一首' },
  { key: 'single',  icon: 'sync',    label: '单曲循环', desc: '当前曲目循环播放' }
];
const PLAY_MODE_MAP = Object.fromEntries(PLAY_MODES.map(m => [m.key, m]));

const player = {
  audio: new Audio(),
  queue: [],        // 当前播放队列（song 对象数组）
  index: -1,
  playMode: 'list', // 'random' | 'single' | 'list'
  shuffleOrder: null, // 随机播放顺序（索引数组，洗牌后不重复），null 表示未初始化
  shufflePos: 0,      // 当前在 shuffleOrder 里的位置
  volume: 0.8,
  wantedPlaying: false,
  playing: false,
  playRequestId: 0,
  audioRetryAttempted: false, // 本曲是否已因网络错误用同一内容哈希 URL 重试过
  get current() { return this.queue[this.index] || null; }
};
player.audio.preload = 'auto';
player.audio.volume = player.volume;

// 进度条拖动状态：拖动中只预览，松开后才真正跳转
let seekDragging = false;
let renderedPlayerTime = '';
let renderedPlayerDuration = '';
let renderedPlayerSeekMax = '';

// ===== 睡眠定时（月亮图标）=====
const timerState = {
  running: false,     // 是否在倒计时
  totalSec: 0,        // 当前设定的总秒数
  remainSec: 0,       // 剩余秒数
  endAt: 0,           // 结束时间戳（ms），避免 interval 慢漂移
  pickerH: 0,         // 弹层里的时
  pickerM: 0,         // 弹层里的分
  snapshotSec: -1,    // 打开弹层时的值快照（秒），用于判断用户是否调整过
  timerId: null
};

// 倒计时进行中：图标高亮样式（running），不显示数字、不做复杂动效
function renderTimerButton() {
  if (dom.playerTimerBtn) {
    dom.playerTimerBtn.classList.toggle('running', timerState.running);
    dom.playerTimerBtn.title = timerState.running
      ? '睡眠定时倒计时中（点击调整，0:0 即关闭）'
      : '睡眠定时：设置倒计时，结束后自动暂停';
  }
  // 手机端悬浮按钮同步状态
  if (dom.mobileTimerFab) {
    dom.mobileTimerFab.classList.toggle('timer-running', timerState.running);
    dom.mobileTimerFab.title = timerState.running
      ? '睡眠定时倒计时中（点击调整，0:0 即关闭）'
      : '睡眠定时：设置倒计时，结束后自动暂停';
  }
}

const MOBILE_LANDSCAPE_QUERY = '(orientation: landscape) and (max-height: 540px) and (max-width: 1024px)';
function isCompactMobileViewport() {
  return !!(window.matchMedia && window.matchMedia(`(max-width: 768px), ${MOBILE_LANDSCAPE_QUERY}`).matches);
}

function formatTimerTime(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

// #playerTimerPopover 已独立挂载在 <body> 下：桌面端按 #playerTimerBtn 动态定位到按钮上方，
// 移动端清理内联坐标交由 CSS 居中固定定位。
function positionTimerPopover() {
  const pop = dom.playerTimerPopover;
  if (!pop) return;
  const isMobile = isCompactMobileViewport();
  if (isMobile) {
    pop.style.left = '';
    pop.style.right = '';
    pop.style.top = '';
    pop.style.bottom = '';
    pop.style.transform = '';
    return;
  }
  const btn = dom.playerTimerBtn;
  if (!btn || typeof btn.getBoundingClientRect !== 'function') return;
  const rect = btn.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const popWidth = pop.offsetWidth || 196;
  const left = Math.min(
    Math.max(12, rect.left + rect.width / 2 - popWidth / 2),
    Math.max(12, window.innerWidth - popWidth - 12)
  );
  const bottom = Math.max(12, window.innerHeight - rect.top + 10);
  pop.style.left = `${Math.round(left)}px`;
  pop.style.right = 'auto';
  pop.style.top = 'auto';
  pop.style.bottom = `${Math.round(bottom)}px`;
  pop.style.transform = '';
}

function openTimerPopover() {
  if (!dom.playerTimerPopover) return;
  // 打开时预填：未运行时用 0:0；运行中显示向上取整的剩余分钟（避免 <60s 显示 0:0 导致无法确认关闭）
  if (timerState.running) {
    if (timerState.endAt > 0) {
      timerState.remainSec = Math.max(0, Math.ceil((timerState.endAt - Date.now()) / 1000));
    }
    const displayMinutes = Math.max(1, Math.ceil(timerState.remainSec / 60));
    timerState.pickerH = Math.min(23, Math.floor(displayMinutes / 60));
    timerState.pickerM = displayMinutes % 60;
  }
  dom.timerValH.textContent = String(timerState.pickerH);
  dom.timerValM.textContent = String(timerState.pickerM);
  // 记录打开时的值作为快照：倒计时中若未调整，确定/取消都不应重置倒计时
  timerState.snapshotSec = pickerToSec();
  dom.playerTimerPopover.classList.add('show');
  if (dom.playerTimerBtn) dom.playerTimerBtn.classList.add('active');
  dom.playerTimerPopTitle.textContent = timerState.running ? '调整定时（0:0 即关闭）' : '睡眠定时（0:0 即关闭）';
  positionTimerPopover();
}

function closeTimerPopover() {
  if (dom.playerTimerPopover) dom.playerTimerPopover.classList.remove('show');
  if (dom.playerTimerBtn) dom.playerTimerBtn.classList.remove('active');
}

// 应用弹层里的 时/分 → 秒；0 时 0 分视为关闭计时
function pickerToSec() {
  return timerState.pickerH * 3600 + timerState.pickerM * 60;
}

// 确定弹层：0:0 始终关闭运行中的定时；倒计时中且值未变（sec === snapshotSec）→ 只收起不重置；否则按值处理
function confirmTimerPopover() {
  const sec = pickerToSec();
  if (sec <= 0) {
    if (timerState.running) startTimer(0);
    else closeTimerPopover();
    return;
  }
  if (timerState.running && sec === timerState.snapshotSec) {
    // 未做任何调整：保持当前倒计时继续流动
    closeTimerPopover();
    return;
  }
  startTimer(sec);
}

// 开始倒计时（sec 秒后暂停播放）；sec<=0 表示关闭计时功能
function startTimer(sec) {
  if (sec <= 0) {
    stopTimer(true);
    closeTimerPopover();
    showToast('已关闭睡眠定时');
    return;
  }
  stopTimer(true); // 重置旧计时
  timerState.running = true;
  timerState.totalSec = sec;
  timerState.remainSec = sec;
  timerState.endAt = Date.now() + sec * 1000;
  clearInterval(timerState.timerId);
  timerState.timerId = setInterval(() => {
    const remain = Math.max(0, Math.ceil((timerState.endAt - Date.now()) / 1000));
    timerState.remainSec = remain;
    // 按钮不显示剩余秒数，倒计时期间无需每秒重复改 class/title。
    if (remain <= 0) {
      onTimerFinished();
    }
  }, 500);
  renderTimerButton();
  closeTimerPopover();
  showToast(`睡眠定时 ${formatTimerTime(sec)} 后自动暂停播放`);
}

// 停止计时（clear 是否清空运行状态）
function stopTimer(clear = false) {
  if (timerState.timerId) {
    clearInterval(timerState.timerId);
    timerState.timerId = null;
  }
  if (clear) {
    timerState.running = false;
    timerState.totalSec = 0;
    timerState.remainSec = 0;
    timerState.endAt = 0;
  }
  renderTimerButton();
}

// 倒计时结束：暂停播放（保留播放进度，可继续）
function onTimerFinished() {
  stopTimer(true);
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('⏳ 定时已到；当前处于一起听成员模式，播放由房主控制');
    return;
  }
  if (player.wantedPlaying || !player.audio.paused) pauseAudioPlayback();
  showToast('⏳ 定时结束，已暂停播放');
}

// play() 被切歌/暂停等正常中断（AbortError），不应提示用户
function isPlayAborted(err) {
  return !!err && (err.name === 'AbortError' || /interrupted by a call to pause/i.test(err.message || ''));
}

function pauseAudioPlayback() {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  // 让所有尚未落定的旧 play() Promise 失效，避免它们稍后覆盖当前曲目的状态。
  player.playRequestId += 1;
  player.wantedPlaying = false;
  player.playing = false;
  player.audio.pause();
  updatePlayerUI();
  if (typeof listenRoomPublish === 'function') listenRoomPublish('state');
  return true;
}

function requestAudioPlayback({ failurePrefix = '播放失败', failureMessage = '' } = {}) {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  const requestId = ++player.playRequestId;
  const requestedSrc = player.audio.src;
  player.wantedPlaying = true;
  if (player.audio.paused || player.audio.ended) player.playing = false;
  updatePlayerUI();

  const isCurrentRequest = () => requestId === player.playRequestId && player.audio.src === requestedSrc;
  const markPlaying = () => {
    if (!isCurrentRequest() || player.audio.paused || player.audio.ended) return;
    player.wantedPlaying = true;
    player.playing = true;
    updatePlayerUI();
  };
  const markFailed = err => {
    if (!isCurrentRequest() || isPlayAborted(err)) return;
    console.warn(`[播放器] ${failurePrefix}:`, err);
    player.wantedPlaying = false;
    player.playing = false;
    updatePlayerUI();
    const isAutoplayBlocked = !!err && err.name === 'NotAllowedError';
    const fallbackMsg = isAutoplayBlocked
      ? '歌曲已就绪，请点击播放按钮开始'
      : `${failurePrefix}：${err && (err.message || err) || '未知错误'}`;
    showToast(failureMessage || fallbackMsg);
  };

  try {
    const result = player.audio.play();
    if (result && typeof result.then === 'function') result.then(markPlaying).catch(markFailed);
    else markPlaying();
  } catch (err) {
    markFailed(err);
  }
  if (typeof listenRoomPublish === 'function') listenRoomPublish('state');
  return requestId;
}

function versionedAudioUrl(rawUrl) {
  if (!rawUrl || rawUrl.startsWith('data:')) return rawUrl || '';
  try {
    const url = new URL(rawUrl, document.baseURI);
    if (url.origin === window.location.origin && url.pathname.startsWith('/assets/audio/')) {
      // Pages/CDN may retain a negative cache entry from an older deployment; a new asset
      // revision also upgrades stale cross-page handoffs that still carry ?v=2.
      const suppliedVersion = url.searchParams.get('v') || '';
      if (!/^[0-9a-f]{12,64}$/i.test(suppliedVersion)) url.searchParams.set('v', AUDIO_ASSET_VERSION);
    }
    return url.href;
  } catch (e) {
    return rawUrl;
  }
}

// 播放队列、中意清单里存的是快照（只留身份字段），二创音频不在歌切音频索引里，
// 所以快照丢了 audio 字段后必须按身份回查内置二创表，否则点播放会报「这首歌暂时没有收录音频」。
function derivativeAudioOf(song) {
  if (!song) return '';
  const list = Array.isArray(state.derivativeSongs) ? state.derivativeSongs : [];
  if (!list.length) return '';
  const keys = [song.row_key, song.song_name, song.display_song_name]
    .map(value => String(value || '').trim())
    .filter(Boolean);
  if (!keys.length) return '';
  const hit = list.find(item => {
    if (!item || !item.audio) return false;
    return keys.some(key => key === String(item.row_key || '').trim()
      || key === String(item.song_name || '').trim()
      || key === String(item.display_song_name || '').trim());
  });
  return hit ? hit.audio : '';
}

function audioUrlOf(song) {
  if (!song) return '';
  // 二创歌曲自带音频（assets/derivative/ 下、随 Git 发布的独立文件），不进歌切音频索引
  const ownAudio = song.audio || derivativeAudioOf(song);
  if (ownAudio) {
    const own = ownAudio.startsWith('http://') || ownAudio.startsWith('https://') || ownAudio.startsWith('data:')
      ? ownAudio
      : (window.APP_BASE_URL || '') + ownAudio;
    return versionedAudioUrl(own);
  }
  const key = song.row_key || song.song_name || '';
  const rel = state.audioIndex && state.audioIndex.audios ? (state.audioIndex.audios[key] || '') : '';
  if (rel) {
    return versionedAudioUrl(rel.startsWith('http://') || rel.startsWith('https://') || rel.startsWith('data:')
      ? rel
      : (window.APP_BASE_URL || '') + rel);
  }
  if (song.cross_page_src) {
    try {
      const restoredUrl = new URL(song.cross_page_src, window.location.origin);
      if (restoredUrl.origin === window.location.origin) return versionedAudioUrl(restoredUrl.href);
    } catch (e) { /* ignore invalid restored URL */ }
  }
  return '';
}

// 歌切切片标题：优先歌切台账标题（单曲视频标题 / 合集分P标题），兜底回放标题
function cutTitleOf(song) {
  if (!song || !state.cutInfo || !state.cutInfo.cuts) return '';
  const key = song.row_key || song.song_name || '';
  const info = state.cutInfo.cuts[key];
  return info && info.title ? info.title : '';
}

function formatAudioTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getPlayableSongs() {
  return state.filteredSongs.filter(s => audioUrlOf(s));
}

function usesMobilePlaybackVisuals() {
  return !!(window.matchMedia && window.matchMedia('(max-width: 768px), (hover: none) and (pointer: coarse)').matches);
}

function usesTapToPlaySongCards() {
  // 与毛玻璃/性能 CSS 使用同一设备条件，避免“能点播却显示成桌面动画态”。
  return usesMobilePlaybackVisuals();
}

function syncPlayingButton() {
  // 手机版/粗指针设备保留一张静态毛玻璃播放卡，但继续禁用呼吸光晕、黑胶旋转和声波动画。
  const mobileLiteMode = usesMobilePlaybackVisuals();
  document.querySelectorAll('.song-item.now-playing').forEach(item => {
    item.classList.remove('now-playing');
    const bars = item.querySelector('.playing-bars');
    if (bars) bars.remove();
    const vinylWrap = item.querySelector('.song-vinyl-wrap');
    if (vinylWrap) {
      vinylWrap.classList.remove('spinning');
      const core = vinylWrap.querySelector('.vinyl-core');
      if (core) core.textContent = '🌱';
    }
  });
  document.querySelectorAll('.song-item .song-play-btn.playing').forEach(b => {
    b.classList.remove('playing');
    b.innerHTML = iconSvg('caret-right');
    b.title = '播放音频';
    if (typeof b.setAttribute === 'function') {
      const cardEl = typeof b.closest === 'function' ? b.closest('.song-item') : null;
      const nameText = cardEl && typeof cardEl.querySelector === 'function'
        ? (cardEl.querySelector('.song-name-text')?.textContent || '').trim()
        : '';
      b.setAttribute('aria-label', nameText ? `播放 ${nameText}` : '播放音频');
    }
  });
  const cur = player.current;
  if (cur && player.playing) {
    const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
      ? CSS.escape(String(cur.song_id))
      : String(cur.song_id).replace(/["\\]/g, '\\$&');
    const card = dom.songListWrap && dom.songListWrap.querySelector(`.song-item[data-song-id="${escapedId}"]`);
    if (card) {
      card.classList.add('now-playing');
      if (!mobileLiteMode) {
        const songNameEl = card.querySelector('.song-name-row') || card.querySelector('.song-name');
        if (songNameEl && !songNameEl.querySelector('.playing-bars')) {
          songNameEl.insertAdjacentHTML('beforeend', '<span class="playing-bars" aria-hidden="true"><span class="bar"></span><span class="bar"></span><span class="bar"></span></span>');
        }
        const vinylWrap = card.querySelector('.song-vinyl-wrap');
        if (vinylWrap) {
          vinylWrap.classList.add('spinning');
          const core = vinylWrap.querySelector('.vinyl-core');
          if (core) core.textContent = '🌻';
        }
      }
      const el = card.querySelector('.song-play-btn');
      if (el) {
        el.classList.add('playing');
        el.innerHTML = iconSvg('pause');
        el.title = '暂停';
        if (typeof el.setAttribute === 'function') {
          const curLabel = String(cur.display_song_name || cur.song_name || '').trim();
          el.setAttribute('aria-label', curLabel ? `暂停 ${curLabel}` : '暂停');
        }
      }
    }
  }
  // 「下一首播放」高亮：只有排在当前播放曲目之后的那首歌的按钮会点亮
  const nextUpSong = player.queue === state.playlist && player.index >= 0 ? state.playlist[player.index + 1] : null;
  const nextUpId = nextUpSong ? String(nextUpSong.song_id) : '';
  document.querySelectorAll('.song-item .song-next-btn').forEach(btn => {
    btn.classList.toggle('next-up', !!nextUpId && String(btn.dataset.playNext) === nextUpId);
  });
}

function updatePlayerUI() {
  const hasAudio = !!(
    (state.audioIndex && state.audioIndex.audios && Object.keys(state.audioIndex.audios).length) ||
    (Array.isArray(state.derivativeSongs) && state.derivativeSongs.some(s => s && s.audio)) ||
    player.current
  );
  if (hasAudio) {
    if (dom.playerBar.style.display !== 'flex') dom.playerBar.style.display = 'flex';
    document.body.classList.add('has-player');
    dom.playAllBtn.style.display = '';
    dom.playShuffleBtn.style.display = '';
    dom.playerShuffleBtn.style.display = '';
  } else {
    if (dom.playerBar.style.display !== 'none') dom.playerBar.style.display = 'none';
    document.body.classList.remove('has-player');
    dom.playAllBtn.style.display = 'none';
    dom.playShuffleBtn.style.display = 'none';
    dom.playerShuffleBtn.style.display = 'none';
  }
  const cur = player.current;
  dom.playerSongName.textContent = cur ? (cur.display_song_name || cur.song_name || '未命名') : '未选择歌曲';
  dom.playerSongArtist.textContent = cur ? (cur.artist || '') : '';
  dom.playerToggleBtn.innerHTML = iconSvg(player.playing ? 'pause' : 'caret-right');
  dom.playerToggleBtn.title = player.playing ? '暂停' : '播放';
  const mode = PLAY_MODE_MAP[player.playMode] || PLAY_MODE_MAP.list;
  // 歌单循环/单曲循环图标比随机播放小 2px
  const modeShrink = (player.playMode === 'list' || player.playMode === 'single');
  dom.playerShuffleBtn.innerHTML = iconSvg(mode.icon, modeShrink ? 'icon-sm' : '');
  dom.playerShuffleBtn.title = `播放模式：${mode.label}（${mode.desc}），点击切换`;
  updatePlayerFavState();
  syncPlayingButton();
  renderPlaylist();
  if (lyricsPip) lyricsPip.refresh();
}

// 更新播放栏收藏按钮：根据当前播放的歌是否已加入中意，切换爱心实/空心
function updatePlayerFavState() {
  if (!dom.playerFavBtn) return;
  const cur = player.current;
  const active = !!cur && isSongFavorited(cur);
  dom.playerFavBtn.innerHTML = iconSvg(active ? 'heart-fill' : 'heart');
  dom.playerFavBtn.classList.toggle('active', active);
  dom.playerFavBtn.title = cur ? (active ? '取消中意' : '收藏到中意清单') : '';
  dom.playerFavBtn.disabled = !cur;
}

function listenRoomIsMember() {
  return !!(typeof window !== 'undefined' &&
    window.XSLListenTogether &&
    window.XSLListenTogether.isMember &&
    window.XSLListenTogether.isMember() &&
    !(window.XSLListenTogether.isApplyingRemote && window.XSLListenTogether.isApplyingRemote()));
}

function listenRoomPublish(reason = 'control') {
  if (typeof window !== 'undefined' && window.XSLListenTogether && typeof window.XSLListenTogether.publish === 'function') {
    window.XSLListenTogether.publish(reason);
  }
}

function playSongAt(index) {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  const song = player.queue[index];
  if (!song) return false;
  const url = audioUrlOf(song);
  if (!url) {
    // 防御旧版持久队列或外部调用：绝不能让旧音频继续响、current 却指向无音频歌曲。
    pauseAudioPlayback();
    player.index = -1;
    updatePlayerUI();
    showToast('这首歌暂时没有收录音频');
    return false;
  }

  pauseAudioPlayback();
  // 随机模式：直接指定 index 播放时，同步 shufflePos 到该曲在洗牌顺序里的位置
  if (player.playMode === 'random') {
    if (!player.shuffleOrder || player.shuffleOrder.length !== player.queue.length) {
      buildShuffleOrder();
    }
    const pos = player.shuffleOrder.indexOf(index);
    if (pos >= 0) player.shufflePos = pos;
  }
  player.index = index;
  player.audioRetryAttempted = false;
  player.audio.src = url;
  // Setting src already starts resource selection; an immediate load() can abort and
  // restart the same request on slow mobile/CDN paths.
  requestAudioPlayback({ failurePrefix: '音频播放失败' });
  return true;
}

function startPlaybackFrom(song) {
  const queue = getPlayableSongs();
  if (!queue.length) { showToast('当前列表没有可播放的音频'); return; }
  player.queue = queue;
  const idx = queue.findIndex(s => s.song_id === song.song_id);
  playSongAt(idx >= 0 ? idx : 0);
}

function playAllSongs() {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  const songs = getPlayableSongs();
  if (!songs.length) { showToast('当前列表没有可播放的音频'); return false; }
  state.playlist = songs.map(snapshotOf);
  savePlaylist();
  player.queue = state.playlist;
  player.shuffleOrder = null;
  player.shufflePos = 0;
  player.playMode = 'list';
  playSongAt(0);
  renderPlaylist();
  updatePlayerUI();
  return true;
}

function playShuffleAll() {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  const songs = getPlayableSongs();
  if (!songs.length) { showToast('当前列表没有可播放的音频'); return false; }
  state.playlist = songs.map(snapshotOf);
  savePlaylist();
  player.queue = state.playlist;
  player.playMode = 'random';
  buildShuffleOrder(); // 洗牌一次，定下随机播放顺序（不重复）
  playSongAt(player.shuffleOrder[0]);
  renderPlaylist();
  updatePlayerUI();
  return true;
}

// 生成随机播放顺序（洗牌 0..queue.length-1，不重复）；若队列为空则置 null
function buildShuffleOrder() {
  const len = player.queue.length;
  if (!len) { player.shuffleOrder = null; player.shufflePos = 0; return; }
  const order = Array.from({ length: len }, (_, i) => i);
  // Fisher-Yates 洗牌
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  player.shuffleOrder = order;
  player.shufflePos = 0;
}

/* ===== 播放列表（点击歌曲加入并播放，localStorage 持久化） ===== */
function snapshotOf(song) {
  return {
    song_id: song.song_id,
    row_key: song.row_key || song.song_name || '',
    song_name: song.song_name || '',
    display_song_name: song.display_song_name || song.song_name || '',
    artist: song.artist || '',
    // 二创歌的音频地址随快照一起带走；歌切歌留空，仍然按歌名走 audio_index.json
    audio: song.audio || ''
  };
}

function normalizeCrossPageDestination(urlValue) {
  try {
    const url = new URL(urlValue, window.location.href);
    if (url.origin !== window.location.origin) return '';
    const path = url.pathname.replace(/\/index\.html$/i, '/').replace(/\/{2,}/g, '/');
    if (path === '/') return '/';
    if (path === '/buttons' || path.startsWith('/buttons/')) return '/buttons/';
    if (path === '/24xsl' || path.startsWith('/24xsl/')) return '/24xsl/';
    return '';
  } catch (e) {
    return '';
  }
}

function crossPageQueueItem(song) {
  const rawUrl = audioUrlOf(song);
  if (!rawUrl) return null;
  try {
    const url = new URL(rawUrl, document.baseURI);
    if (url.origin !== window.location.origin) return null;
    return { ...snapshotOf(song), src: url.href };
  } catch (e) {
    return null;
  }
}

function writeCrossPageHandoff(destination) {
  const current = player.current;
  if (!current || !destination) return false;
  const song = crossPageQueueItem(current);
  if (!song) return false;
  const queue = player.queue.map(crossPageQueueItem).filter(Boolean);
  const index = Math.max(0, queue.findIndex(item =>
    String(item.song_id) === String(song.song_id) || item.src === song.src
  ));
  const wantedPlaying = player.wantedPlaying || (!!player.audio.currentSrc && !player.audio.paused && !player.audio.ended);
  const payload = {
    version: 1,
    source: normalizeCrossPageDestination(window.location.href) || '/',
    destination,
    createdAt: Date.now(),
    nonce: (window.crypto && typeof window.crypto.randomUUID === 'function')
      ? window.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    song,
    queue: queue.length ? queue : [song],
    index,
    currentTime: Number.isFinite(player.audio.currentTime) ? player.audio.currentTime : 0,
    duration: Number.isFinite(player.audio.duration) ? player.audio.duration : 0,
    volume: player.audio.volume,
    wantedPlaying,
    playMode: player.playMode,
  };
  try {
    sessionStorage.setItem(CROSS_PAGE_HANDOFF_KEY, JSON.stringify(payload));
    return true;
  } catch (e) {
    return false;
  }
}

function initCrossPageNavigation() {
  document.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest && event.target.closest('a[href]');
    if (!link || link.target === '_blank' || link.hasAttribute('download')) return;
    const pipWindow = window.documentPictureInPicture && window.documentPictureInPicture.window;
    if (pipWindow && !pipWindow.closed) {
      const url = new URL(link.href, window.location.href);
      const samePageHash = url.hash && url.pathname === window.location.pathname && url.search === window.location.search;
      if (url.origin === window.location.origin && !samePageHash && !link.getAttribute('href').startsWith('#')) {
        event.preventDefault();
        window.open(link.href, '_blank', 'noopener');
        showToast('已在新标签打开，以保留歌词窗口');
        return;
      }
    }
    const destination = normalizeCrossPageDestination(link.href);
    if (destination !== '/buttons/' && destination !== '/24xsl/') return;
    writeCrossPageHandoff(destination);
  }, { capture: true });
}

function restoreAudioPositionIfCurrent(restoredSrc, restoredSongId, startAt) {
  if (player.audio.src !== restoredSrc || !player.current || String(player.current.song_id) !== String(restoredSongId)) return false;
  const duration = Number.isFinite(player.audio.duration) ? player.audio.duration : 0;
  player.audio.currentTime = duration > 0 ? Math.min(startAt, Math.max(0, duration - 0.15)) : startAt;
  updatePlayerUI();
  return true;
}

function restoreCrossPageHandoff() {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    try { sessionStorage.removeItem(CROSS_PAGE_HANDOFF_KEY); } catch (e) { /* ignore */ }
    return false;
  }
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(CROSS_PAGE_HANDOFF_KEY) || 'null');
  } catch (e) {
    saved = null;
  }
  if (!saved) return false;

  const currentDestination = normalizeCrossPageDestination(window.location.href) || '/';
  const valid = saved.version === 1 &&
    saved.destination === currentDestination &&
    Number.isFinite(saved.createdAt) &&
    Date.now() - saved.createdAt <= CROSS_PAGE_HANDOFF_MAX_AGE &&
    saved.song && saved.song.src;
  if (!valid) {
    try { sessionStorage.removeItem(CROSS_PAGE_HANDOFF_KEY); } catch (e) { /* ignore */ }
    return false;
  }
  try { sessionStorage.removeItem(CROSS_PAGE_HANDOFF_KEY); } catch (e) { /* ignore */ }

  const catalog = [...state.allSongs, ...state.derivativeSongs];
  const restoredQueue = (Array.isArray(saved.queue) ? saved.queue : [saved.song]).map(item => {
    if (!item || !item.src) return null;
    let safeUrl = '';
    try {
      const url = new URL(item.src, window.location.origin);
      if (url.origin !== window.location.origin) return null;
      safeUrl = url.href;
    } catch (e) {
      return null;
    }
    const matched = catalog.find(song =>
      String(song.song_id) === String(item.song_id) ||
      (item.row_key && (song.row_key || song.song_name) === item.row_key)
    );
    return { ...(matched ? snapshotOf(matched) : snapshotOf(item)), cross_page_src: safeUrl };
  }).filter(Boolean);
  if (!restoredQueue.length) return false;

  player.queue = restoredQueue;
  state.playlist = restoredQueue;
  savePlaylist();
  // 按 saved.song 重定位过滤后队列中的准确索引，避免前序无效条目被过滤后索引漂移
  let targetIndex = -1;
  if (saved.song) {
    const savedSongId = saved.song.song_id != null ? String(saved.song.song_id) : '';
    const savedRowKey = String(saved.song.row_key || saved.song.song_name || '');
    const savedSrc = String(saved.song.src || '');
    targetIndex = restoredQueue.findIndex(item =>
      (savedSongId && String(item.song_id) === savedSongId) ||
      (savedRowKey && String(item.row_key || item.song_name || '') === savedRowKey) ||
      (savedSrc && item.cross_page_src === savedSrc)
    );
  }
  player.index = targetIndex >= 0
    ? targetIndex
    : Math.min(Math.max(Number(saved.index) || 0, 0), restoredQueue.length - 1);
  player.shuffleOrder = null;
  player.shufflePos = 0;
  player.playMode = PLAY_MODE_MAP[saved.playMode] ? saved.playMode : 'list';
  player.volume = Number.isFinite(saved.volume) ? Math.min(1, Math.max(0, saved.volume)) : player.volume;
  player.audio.volume = player.volume;
  dom.playerVolume.value = String(Math.round(player.volume * 100));

  const item = player.current;
  const startAt = Math.max(0, Number(saved.currentTime) || 0) +
    (saved.wantedPlaying ? Math.max(0, (Date.now() - saved.createdAt) / 1000) : 0);
  player.audio.src = audioUrlOf(item);
  const restoredSrc = player.audio.src;
  const restoredSongId = item.song_id;
  player.audio.addEventListener('loadedmetadata', () => {
    restoreAudioPositionIfCurrent(restoredSrc, restoredSongId, startAt);
  }, { once: true });
  player.audio.load();
  if (saved.wantedPlaying) {
    requestAudioPlayback({ failureMessage: '歌曲已接续，请点播放继续' });
  } else {
    player.wantedPlaying = false;
    player.playing = false;
    updatePlayerUI();
  }
  return true;
}

function loadPlaylist() {
  try {
    const raw = localStorage.getItem(PLAYLIST_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    state.playlist = Array.isArray(arr)
      ? arr.filter(p => p && typeof p === 'object' && p.song_id != null && Number.isFinite(Number(p.song_id)))
      : [];
  } catch (e) {
    state.playlist = [];
  }
  player.queue = state.playlist;
  player.shuffleOrder = null;
  player.shufflePos = 0;
}

function pruneUnplayablePlaylist() {
  // 索引加载失败、结构异常或意外为空时都不可信，绝不能因此清空用户队列。
  const audios = state.audioIndex && state.audioIndex.audios;
  if (!audios || typeof audios !== 'object' || Array.isArray(audios) || Object.keys(audios).length === 0) return 0;
  const previous = state.playlist;
  const playable = previous.filter(song => audioUrlOf(song));
  if (playable.length === previous.length) return 0;

  const wasPlaylistQueue = player.queue === previous;
  const currentId = wasPlaylistQueue && player.current ? player.current.song_id : null;
  state.playlist = playable;
  if (wasPlaylistQueue) {
    player.queue = state.playlist;
    player.shuffleOrder = null;
    player.shufflePos = 0;
    player.index = currentId == null
      ? -1
      : state.playlist.findIndex(song => String(song.song_id) === String(currentId));
    if (player.index < 0 && (player.playing || !player.audio.paused)) pauseAudioPlayback();
  }
  savePlaylist();
  return previous.length - playable.length;
}

function savePlaylist() {
  try { localStorage.setItem(PLAYLIST_KEY, JSON.stringify(state.playlist)); } catch (e) { /* ignore */ }
}

// 点击歌曲：加入播放列表并播放；正在播的这首再次点击 = 暂停/恢复。
// 播放列表为空时，按当前筛选结果整体建表并从点击的歌开始；
// 点击列表中已有的歌 = 原位跳播，不改变列表顺序；
// 点击列表外的新歌 = 插到“当前播放的下一首”，播完后接着放原本的下一首。
function toggleSongPlayback(song) {
  return addToPlaylist(song, true);
}

function addToPlaylist(song, autoplay = true) {
  if (!song) return false;
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  if (autoplay && !audioUrlOf(song)) {
    showToast('这首歌暂时没有收录音频');
    return false;
  }
  const snap = snapshotOf(song);
  // 正在播放的这首再次点击 = 暂停/恢复（按歌曲身份判断，不依赖队列引用/索引，避免误判成重新播放）
  const cur = player.current;
  if (cur && player.index >= 0 && String(cur.song_id) === String(song.song_id)) {
    if (player.audio.paused) requestAudioPlayback();
    else pauseAudioPlayback();
    return true;
  }

  if (!state.playlist.length) {
    // 规则一：还没有播放列表时，用当前筛选结果整体建表，从点击的歌开始播
    const songs = getPlayableSongs();
    if (!songs.length) { showToast('当前列表没有可播放的音频'); return false; }
    state.playlist = songs.map(snapshotOf);
    let idx = state.playlist.findIndex(p => String(p.song_id) === String(song.song_id));
    if (idx < 0) { state.playlist.push(snap); idx = state.playlist.length - 1; }
    savePlaylist();
    player.queue = state.playlist;
    player.shuffleOrder = null;
    player.shufflePos = 0;
    if (autoplay) playSongAt(idx);
    renderPlaylist();
    updatePlayerUI();
    return true;
  }

  const existing = state.playlist.findIndex(p => String(p.song_id) === String(song.song_id));
  if (existing >= 0) {
    // 规则二：已在列表中 → 原位跳播，不改变列表顺序
    player.queue = state.playlist;
    if (autoplay) playSongAt(existing);
    renderPlaylist();
    updatePlayerUI();
    return true;
  }

  // 规则三：新歌插到“当前播放的下一首”，播完后接着放原本的下一首
  const insertAt = player.queue === state.playlist && player.index >= 0
    ? player.index + 1
    : state.playlist.length;
  state.playlist.splice(insertAt, 0, snap);
  savePlaylist();
  player.queue = state.playlist;
  if (player.playMode === 'random' && player.shuffleOrder &&
      player.shuffleOrder.length === state.playlist.length - 1 && player.shufflePos >= 0) {
    // 随机模式：已有索引整体后移，再把新歌插进洗牌序列的当前曲之后；
    // playSongAt 会把 shufflePos 对准新歌，后续随机顺序保持原样
    for (let i = 0; i < player.shuffleOrder.length; i++) {
      if (player.shuffleOrder[i] >= insertAt) player.shuffleOrder[i] += 1;
    }
    player.shuffleOrder.splice(Math.min(player.shufflePos + 1, player.shuffleOrder.length), 0, insertAt);
  } else {
    player.shuffleOrder = null;
    player.shufflePos = 0;
  }
  if (autoplay) playSongAt(insertAt);
  renderPlaylist();
  updatePlayerUI();
  return true;
}

// 「下一首播放」：把这首歌插到播放列表里**当前播放曲目的下一位**，并且不打断当前播放。
// 已在列表里的歌会从原位置挪过来（不产生重复条目），列表为空或尚未开始播放时插到最前面。
function playNextInPlaylist(song) {
  if (!song) return false;
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  if (!audioUrlOf(song)) {
    showToast('这首歌暂时没有收录音频');
    return false;
  }
  const songId = String(song.song_id);
  const isPlaylistQueue = player.queue === state.playlist;
  const current = isPlaylistQueue && player.index >= 0 && player.index < state.playlist.length ? player.index : -1;
  const existing = state.playlist.findIndex(item => item && String(item.song_id) === songId);

  if (existing >= 0 && existing === current) {
    showToast('这首歌正在播放');
    return false;
  }
  if (current >= 0 && existing === current + 1) {
    showToast('这首歌已经是播放列表的下一首');
    return false;
  }

  // 先按“摘掉旧位置”修正当前播放曲目的索引，再算插入点，插到当前曲之后。
  let newCurrent = current;
  if (existing >= 0 && existing < current) newCurrent -= 1;
  const insertAt = newCurrent >= 0 ? newCurrent + 1 : 0;
  const previousLength = state.playlist.length;
  if (existing >= 0) state.playlist.splice(existing, 1);
  state.playlist.splice(insertAt, 0, snapshotOf(song));
  savePlaylist();
  player.queue = state.playlist;
  if (newCurrent >= 0) player.index = newCurrent;
  syncShuffleOrderAfterPlaylistEdit(previousLength, existing, insertAt, newCurrent);
  renderPlaylist();
  updatePlayerUI();
  showToast(`已设为下一首播放：${song.display_song_name || song.song_name || ''}`);
  return true;
}

// 手动挪动播放列表（下一首播放）之后同步随机播放顺序：
// 把被摘掉的索引从洗牌序列里删除、其余索引平移，再把新插入的索引补在**当前曲之后**，
// 这样随机模式下点“下一首”也会先播这首；序列不可信时干脆重新洗牌。
function syncShuffleOrderAfterPlaylistEdit(previousLength, removedIndex, insertAt, currentIndex) {
  if (player.playMode !== 'random') return;
  if (!Array.isArray(player.shuffleOrder) || player.shuffleOrder.length !== previousLength) {
    buildShuffleOrder();
    return;
  }
  const mapOldIndex = oldIndex => {
    if (oldIndex === removedIndex) return -1;
    let next = oldIndex;
    if (removedIndex >= 0 && oldIndex > removedIndex) next -= 1;
    if (next >= insertAt) next += 1;
    return next;
  };
  const order = [];
  for (const oldIndex of player.shuffleOrder) {
    const mapped = mapOldIndex(oldIndex);
    if (mapped >= 0) order.push(mapped);
  }
  const currentPos = currentIndex >= 0 ? order.indexOf(currentIndex) : -1;
  order.splice(currentPos >= 0 ? currentPos + 1 : order.length, 0, insertAt);
  player.shuffleOrder = order;
  player.shufflePos = currentPos >= 0 ? currentPos : 0;
}

function removeFromPlaylist(index) {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  if (index < 0 || index >= state.playlist.length) return false;
  const previousLength = state.playlist.length;
  const wasPlaylistQueue = player.queue === state.playlist;
  const wasCurrent = wasPlaylistQueue && player.index === index;
  state.playlist.splice(index, 1);
  savePlaylist();
  if (wasPlaylistQueue) {
    if (Array.isArray(player.shuffleOrder) && player.shuffleOrder.length === previousLength) {
      const nextOrder = [];
      for (const oldIdx of player.shuffleOrder) {
        if (oldIdx === index) continue;
        nextOrder.push(oldIdx > index ? oldIdx - 1 : oldIdx);
      }
      player.shuffleOrder = nextOrder.length ? nextOrder : null;
    } else {
      player.shuffleOrder = null;
      player.shufflePos = 0;
    }
  }
  if (wasCurrent) {
    if (state.playlist.length === 0) {
      pauseAudioPlayback();
      player.index = -1;
      player.shuffleOrder = null;
      player.shufflePos = 0;
      player.audio.removeAttribute('src');
    } else {
      const nextIdx = Math.min(index, state.playlist.length - 1);
      playSongAt(nextIdx);
    }
  } else if (wasPlaylistQueue && player.index > index) {
    player.index--;
  }
  if (wasPlaylistQueue && player.shuffleOrder && player.index >= 0) {
    const pos = player.shuffleOrder.indexOf(player.index);
    if (pos >= 0) player.shufflePos = pos;
  }
  renderPlaylist();
  updatePlayerUI();
  return true;
}

function clearPlaylist() {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  pauseAudioPlayback();
  state.playlist = [];
  savePlaylist();
  player.queue = state.playlist;
  player.index = -1;
  player.shuffleOrder = null;
  player.shufflePos = 0;
  player.audio.removeAttribute('src');
  renderPlaylist();
  updatePlayerUI();
  return true;
}

let playlistRenderSignature = '';

function renderPlaylist(force = false) {
  const wrap = dom.playlistListWrap;
  const playlistFingerprint = JSON.stringify(state.playlist.map(item => [
    item && item.song_id,
    item && (item.display_song_name || item.song_name || ''),
    item && (item.artist || ''),
  ]));
  const signature = `${player.queue === state.playlist ? 'playlist' : 'queue'}|${player.index}|${playlistFingerprint}`;
  if (!force && playlistRenderSignature === signature) return;
  playlistRenderSignature = signature;
  // 自动开合：有歌曲时展开播放列表，没有歌曲时收起
  dom.playlistPanel.classList.toggle('show', state.playlist.length > 0);
  dom.playlistCountText.textContent = `${state.playlist.length} 首`;
  if (!state.playlist.length) {
    wrap.innerHTML = '<div class="playlist-empty">播放列表还是空的～<br>点击任意歌曲卡片即可加入并播放</div>';
    return;
  }
  wrap.innerHTML = state.playlist.map((item, index) => {
    const isCurrent = player.queue === state.playlist && player.index === index;
    const name = item.display_song_name || item.song_name || '';
    return `
      <div class="playlist-item${isCurrent ? ' playing' : ''}" data-playlist-index="${index}">
        <span class="playlist-item-idx">${isCurrent ? iconSvg('caret-right') : index + 1}</span>
        <div class="playlist-item-main">
          <div class="playlist-item-name">${escHtml(name)}</div>
          <div class="playlist-item-artist">${escHtml(item.artist || '')}</div>
        </div>
        <button class="mini-btn" data-playlist-copy="${index}" title="复制歌名">${iconSvg('copy')}</button>
        <button class="mini-btn danger" data-playlist-remove="${index}" title="从播放列表移除">${iconSvg('close')}</button>
      </div>`;
  }).join('');
}

/* 面板拖动：拖住上边缘可移动位置（指针事件，鼠标/触屏通用；位置不持久化，刷新后回到默认） */
function initPanelDrag(panel) {
  const head = panel && (panel.querySelector('.playlist-head') || panel.querySelector('.songlist-head'));
  if (!panel || !head) return;
  let drag = null;
  head.addEventListener('pointerdown', e => {
    // 头部按钮（清空等）正常点击，不启动拖动
    if (e.button !== 0 || e.target.closest('button, input, a')) return;
    // 手机端抽屉展开时不拖动，保持底部吸附定位
    if (panel.classList.contains('mobile-open')) return;
    const rect = panel.getBoundingClientRect();
    drag = {
      startX: e.clientX,
      startY: e.clientY,
      origLeft: rect.left,
      origTop: rect.top,
      moved: false
    };
    document.body.classList.add('dragging-panel');
    e.preventDefault();
  });
  document.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      drag.moved = true;
      // 确认进入拖动后再转成像素定位，避免单击标题栏就写死内联坐标影响移动端布局
      panel.style.transform = 'none';
      panel.style.bottom = 'auto';
    }
    if (!drag.moved) return;
    const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
    const maxTop = Math.max(0, window.innerHeight - panel.offsetHeight);
    panel.style.left = `${Math.min(Math.max(0, drag.origLeft + dx), maxLeft)}px`;
    panel.style.top = `${Math.min(Math.max(0, drag.origTop + dy), maxTop)}px`;
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('dragging-panel');
  };
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);
}

/* 手机端：歌单 / 播放列表默认收起为悬浮气泡，点击气泡开合面板 */
function initMobileFabs() {
  const closeAll = () => {
    dom.songlistPanel.classList.remove('mobile-open');
    dom.playlistPanel.classList.remove('mobile-open');
    dom.songlistFab.classList.remove('active');
    dom.playlistFab.classList.remove('active');
  };
  const togglePanel = (panel, fab) => {
    const opening = !panel.classList.contains('mobile-open');
    closeAll();
    closeTimerPopover();
    if (opening) {
      // 清除桌面拖动可能残留的内联定位，保证移动端抽屉定位准确
      panel.style.left = '';
      panel.style.top = '';
      panel.style.bottom = '';
      panel.style.transform = '';
      panel.classList.add('mobile-open');
      fab.classList.add('active');
    }
  };
  dom.songlistFab.addEventListener('click', () => togglePanel(dom.songlistPanel, dom.songlistFab));
  dom.playlistFab.addEventListener('click', () => togglePanel(dom.playlistPanel, dom.playlistFab));
  // 手机端睡眠定时：点击收起面板，再切换定时弹层
  dom.mobileTimerFab.addEventListener('click', () => {
    closeAll();
    if (dom.playerTimerPopover.classList.contains('show')) {
      confirmTimerPopover();
    } else {
      openTimerPopover();
    }
  });
  // 手机端：点抽屉外空白处收起歌单 / 播放列表
  document.addEventListener('pointerdown', e => {
    if (!dom.songlistPanel.classList.contains('mobile-open') &&
        !dom.playlistPanel.classList.contains('mobile-open')) return;
    if (dom.songlistPanel.contains(e.target) || dom.playlistPanel.contains(e.target)) return;
    if (dom.mobileFabs && dom.mobileFabs.contains(e.target)) return;
    closeAll();
  });
}

/* ===== 歌单系统（左上角，localStorage 持久化；内置“中意歌曲”与收藏联动） ===== */
function getFavoritesSonglist() {
  return { id: 'favorites', name: '中意歌曲', builtin: true, songKeys: Object.keys(state.favoritesMap) };
}

function getAllSonglists() {
  return [getFavoritesSonglist(), ...state.songlists];
}

function loadSonglists() {
  try {
    const raw = localStorage.getItem(SONGLISTS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    state.songlists = Array.isArray(arr)
      ? arr.filter(l => l && l.id && !l.builtin && Array.isArray(l.songKeys))
      : [];
  } catch (e) {
    state.songlists = [];
  }
}

function saveSonglists() {
  try { localStorage.setItem(SONGLISTS_KEY, JSON.stringify(state.songlists)); } catch (e) { /* ignore */ }
}

function getSonglistKeys(list) {
  if (!list) return [];
  if (list.builtin) return Object.keys(state.favoritesMap);
  return Array.isArray(list.songKeys) ? list.songKeys : [];
}

function isSongInSonglist(song, list) {
  if (!song || !list) return false;
  if (list.builtin) return isSongFavorited(song);
  const key = getFavoriteKey(song);
  if (!key) return false;
  const keys = getSonglistKeys(list);
  if (keys.includes(key)) return true;
  const legacyKey = typeof getLegacyFavoriteKey === 'function' ? getLegacyFavoriteKey(song) : '';
  if (legacyKey && keys.includes(legacyKey)) {
    const resolved = resolveSongForFavoriteEntry(legacyKey, null);
    return !!resolved && getFavoriteKey(resolved) === key;
  }
  return false;
}

function isSongInAnySonglist(song) {
  return getAllSonglists().some(list => isSongInSonglist(song, list));
}

function findSongByFavoriteKey(key) {
  if (!key) return null;
  const snapshot = state.favoritesMap && state.favoritesMap[key] ? state.favoritesMap[key] : null;
  return resolveSongForFavoriteEntry(key, snapshot);
}

function getSonglistSongsWithMeta(list) {
  if (!list) return [];
  const result = [];
  const seen = new Set();
  if (list.builtin) {
    Object.keys(state.favoritesMap).forEach(entryKey => {
      const song = resolveSongForFavoriteEntry(entryKey, state.favoritesMap[entryKey]);
      if (!song) return;
      const canonical = getFavoriteKey(song);
      if (canonical && !seen.has(canonical)) {
        seen.add(canonical);
        result.push({ key: entryKey, song });
      }
    });
    return result;
  }
  getSonglistKeys(list).forEach(entryKey => {
    const song = resolveSongForFavoriteEntry(entryKey, null);
    if (!song) return;
    const canonical = getFavoriteKey(song);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      result.push({ key: entryKey, song });
    }
  });
  return result;
}

function getSonglistSongCount(list) {
  return getSonglistSongsWithMeta(list).length;
}

async function toggleSongInSonglist(song, list) {
  if (!song || !list) return;
  if (list.builtin) {
    await toggleFavoriteBySong(song); // 中意歌曲歌单 = 收藏/取消收藏
    renderSonglistPanel();
    return;
  }
  const key = getFavoriteKey(song);
  if (!key) return;
  let idx = list.songKeys.indexOf(key);
  if (idx < 0 && typeof getLegacyFavoriteKey === 'function') {
    const legacyKey = getLegacyFavoriteKey(song);
    if (legacyKey) {
      const legacyIdx = list.songKeys.indexOf(legacyKey);
      if (legacyIdx >= 0) {
        const resolved = resolveSongForFavoriteEntry(legacyKey, null);
        if (resolved && getFavoriteKey(resolved) === key) idx = legacyIdx;
      }
    }
  }
  if (idx >= 0) list.songKeys.splice(idx, 1);
  else list.songKeys.push(key);
  saveSonglists();
}

function createSonglist(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return null;
  const id = 'sl_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const list = { id, name: trimmed, builtin: false, songKeys: [] };
  state.songlists.push(list);
  saveSonglists();
  return list;
}

function deleteSonglist(id) {
  if (id === 'favorites') return;
  state.songlists = state.songlists.filter(l => l.id !== id);
  saveSonglists();
  if (state.songlistView.type === 'detail' && state.songlistView.id === id) {
    state.songlistView = { type: 'list' };
  }
}

// 歌单面板：列表 / 详情 两视图
function renderSonglistPanel() {
  const wrap = dom.songlistBodyWrap;
  if (state.songlistView.type === 'detail') {
    const list = getAllSonglists().find(l => l.id === state.songlistView.id);
    if (!list) {
      state.songlistView = { type: 'list' };
      renderSonglistPanel();
      return;
    }
    renderSonglistDetail(wrap, list);
    return;
  }
  const lists = getAllSonglists();
  wrap.innerHTML = lists.map(list => {
    const icon = list.builtin ? '❤️' : '🎵';
    const delBtn = list.builtin ? '' : `<button type="button" class="mini-btn" data-songlist-del="${escHtml(list.id)}" title="删除歌单">${iconSvg('delete')}</button>`;
    return `
      <div class="songlist-item-row">
        <button type="button" class="songlist-item${list.builtin ? ' builtin' : ''}" data-songlist-open="${escHtml(list.id)}">
          <span class="songlist-item-icon">${icon}</span>
          <span class="songlist-item-main">
            <span class="songlist-item-name">${escHtml(list.name)}</span>
            <span class="songlist-item-count">${getSonglistSongCount(list)} 首</span>
          </span>
        </button>
        <button type="button" class="songlist-play-btn" data-songlist-playlist-play="${escHtml(list.id)}" title="播放歌单：将播放列表重置为该歌单内全部曲目并开始播放">${iconSvg('caret-right')}</button>
        ${delBtn}
      </div>`;
  }).join('') || '<div class="songlist-empty">还没有歌单<br>点「＋ 新建」创建一个吧</div>';
}

// 播放歌单：把播放列表重置为该歌单内可播放的曲目并从第一首开始播放
function playSonglist(listId) {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  const list = getAllSonglists().find(l => l.id === listId);
  if (!list) return false;
  const allSongs = getSonglistSongsWithMeta(list).map(item => item.song);
  if (!allSongs.length) {
    showToast('这个歌单还没有歌曲');
    return false;
  }
  const songs = allSongs.filter(song => audioUrlOf(song));
  if (!songs.length) {
    showToast('这个歌单里的歌曲暂时都没有收录音频');
    return false;
  }
  if (songs.length < allSongs.length) {
    showToast(`已跳过 ${allSongs.length - songs.length} 首暂无音频的歌曲`);
  }
  state.playlist = songs.map(snapshotOf);
  savePlaylist();
  player.queue = state.playlist;
  player.shuffleOrder = null;
  player.shufflePos = 0;
  player.playMode = 'list';
  playSongAt(0);
  renderPlaylist();
  updatePlayerUI();
  return true;
}

function renderSonglistDetail(wrap, list) {
  const items = getSonglistSongsWithMeta(list);
  wrap.innerHTML = `
    <div class="songlist-detail-head">
      <button class="tool-btn" id="songlistBackBtn" title="返回">${iconSvg('arrow-left')}</button>
      <span class="songlist-detail-name">${escHtml(list.name)}</span>
      <span class="songlist-detail-count">${items.length} 首</span>
      <button type="button" class="tool-btn primary" data-songlist-detail-play="${escHtml(list.id)}" title="播放歌单">${iconSvg('caret-right')}</button>
    </div>
    ${items.length ? items.map(item => {
      const isPlaying = player.queue === state.playlist && player.index >= 0 &&
        state.playlist[player.index] && state.playlist[player.index].song_id === item.song.song_id;
      return `
      <div class="songlist-song${isPlaying ? ' playing' : ''}" data-songlist-play="${escHtml(item.key)}">
        <div class="songlist-song-main">
          <div class="songlist-song-name">${escHtml(item.song.display_song_name || item.song.song_name || '')}</div>
          <div class="songlist-song-artist">${escHtml(item.song.artist || '')}</div>
        </div>
        <button type="button" class="mini-btn" data-songlist-copy="${escHtml(item.key)}" title="复制歌名">${iconSvg('copy')}</button>
        <button type="button" class="mini-btn danger" data-songlist-remove="${escHtml(item.key)}" title="从歌单移除">${iconSvg('close')}</button>
      </div>`;
    }).join('') : '<div class="songlist-empty">这个歌单还没有歌曲<br>在歌曲卡片上点 📁 就能加入</div>'}
  `;
}

// 歌单选择浮层（歌曲卡片 📁）
let pickerSong = null;

function openSonglistPicker(song) {
  closeTimerPopover();
  pickerSong = song;
  dom.pickerSongName.textContent = song ? (song.display_song_name || song.song_name || '') : '';
  renderSonglistPicker();
  dom.songlistPickerOverlay.classList.add('show');
}

function closeSonglistPicker() {
  dom.songlistPickerOverlay.classList.remove('show');
  pickerSong = null;
}

function renderSonglistPicker() {
  if (!pickerSong) return;
  dom.pickerBody.innerHTML = getAllSonglists().map(list => {
    const checked = isSongInSonglist(pickerSong, list);
    return `
      <button type="button" class="picker-item${checked ? ' checked' : ''}" data-picker-list="${escHtml(list.id)}">
        <span class="picker-item-check">${iconSvg('check')}</span>
        <span class="picker-item-main">
          <span class="picker-item-name">${escHtml(list.name)}</span>
          <span class="picker-item-count">${getSonglistSongCount(list)} 首</span>
        </span>
      </button>`;
  }).join('');
}

async function togglePickerList(listId) {
  if (!pickerSong) return;
  const list = getAllSonglists().find(l => l.id === listId);
  if (!list) return;
  await toggleSongInSonglist(pickerSong, list);
  renderSonglistPicker();
  renderSonglistPanel();
  renderSongs(); // 刷新卡片 📁 高亮
}

function confirmCreateSonglist() {
  const name = (dom.songlistNewName.value || '').trim();
  if (!name) {
    showToast('歌单名不能为空');
    return;
  }
  const list = createSonglist(name);
  dom.songlistDialogOverlay.classList.remove('show');
  if (list) {
    showToast(`已创建歌单：${list.name}`);
    renderSonglistPanel();
  }
}

function togglePlay() {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return;
  }
  if (player.queue.length === 0 || player.index < 0) {
    playAllSongs();
    return;
  }
  if (player.audio.paused) requestAudioPlayback({ failurePrefix: '恢复播放失败' });
  else pauseAudioPlayback();
}

function playNext(auto = false) {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    // 曲末自动触发（auto=true）在成员模式下静默等待房主快照，不误弹提示
    if (!auto) showToast('你现在是成员，播放由房主控制');
    return false;
  }
  if (!player.queue.length) return false;
  const mode = player.playMode;
  // 单曲循环：自动播完时重播当前曲目
  if (mode === 'single' && auto) {
    player.audio.currentTime = 0;
    requestAudioPlayback({ failurePrefix: '单曲重播失败' });
    return;
  }
  let next;
  if (mode === 'random') {
    // 按内部洗牌顺序播放（不重复）；播完一轮自动重新洗牌
    if (!player.shuffleOrder || player.shuffleOrder.length !== player.queue.length) {
      buildShuffleOrder();
      // 若当前已有正在播放的曲目，将其对齐至洗牌队首，避免立刻跳项或重复播当前曲
      if (player.index >= 0 && player.shuffleOrder && player.shuffleOrder.length > 1) {
        const curPos = player.shuffleOrder.indexOf(player.index);
        if (curPos > 0) {
          [player.shuffleOrder[0], player.shuffleOrder[curPos]] = [player.shuffleOrder[curPos], player.shuffleOrder[0]];
        }
        player.shufflePos = 0;
      }
    }
    player.shufflePos += 1;
    if (player.shufflePos >= player.shuffleOrder.length) {
      buildShuffleOrder(); // 一轮播完，重新洗牌
    }
    next = player.shuffleOrder[player.shufflePos];
  } else {
    // 歌单循环 / 单曲循环下的手动切歌：按顺序下一首，播完回到第一首
    next = player.index + 1;
    if (next >= player.queue.length) next = 0;
  }
  const changed = playSongAt(next);
  if (changed) listenRoomPublish('state');
  return changed;
}

function playPrev() {
  if (typeof listenRoomIsMember === 'function' && listenRoomIsMember()) {
    showToast('你现在是成员，播放由房主控制');
    return false;
  }
  if (!player.queue.length) return false;
  let prev;
  if (player.playMode === 'random' && player.shuffleOrder && player.shuffleOrder.length === player.queue.length) {
    player.shufflePos -= 1;
    if (player.shufflePos < 0) player.shufflePos = player.shuffleOrder.length - 1; // 回到上一轮最后
    prev = player.shuffleOrder[player.shufflePos];
  } else {
    prev = player.index - 1;
    if (prev < 0) prev = player.queue.length - 1;
  }
  const changed = playSongAt(prev);
  if (changed) listenRoomPublish('state');
  return changed;
}

async function loadAudioIndex() {
  const room = state.currentRoom;
  state.audioIndex = null;
  state.cutInfo = null;
  if (room.audioIndexDataUrl) {
    try {
      state.audioIndex = await fetchLocalJson(room.audioIndexDataUrl);
    } catch (err) {
      console.warn('[播放器] 音频索引加载失败:', err.message);
    }
  }
  if (room.cutInfoDataUrl) {
    try {
      state.cutInfo = await fetchLocalJson(room.cutInfoDataUrl);
    } catch (err) {
      console.warn('[播放器] 歌切信息加载失败:', err.message);
    }
  }
  state.audioIndexLoaded = true;
  updatePlayerUI();
  // 音频索引加载完成后，若歌单已渲染过则重建一次以显示播放按钮
  if (state.allSongs.length) renderSongs();
}

player.audio.addEventListener('ended', () => {
  player.playRequestId += 1;
  player.wantedPlaying = false;
  player.playing = false;
  updatePlayerUI();
  playNext(true);
});
player.audio.addEventListener('play', () => {
  if (player.audio.paused || player.audio.ended) return;
  player.wantedPlaying = true;
  updatePlayerUI();
});
player.audio.addEventListener('playing', () => {
  if (player.audio.paused || player.audio.ended) return;
  player.wantedPlaying = true;
  player.playing = true;
  player.audioRetryAttempted = false;
  updatePlayerUI();
});
player.audio.addEventListener('pause', () => {
  // 已开始下一次播放后才送达的旧 pause 事件不能覆盖新状态。
  if (!player.audio.paused) return;
  player.playRequestId += 1;
  player.wantedPlaying = false;
  player.playing = false;
  updatePlayerUI();
});
function updatePlayerDurationUI() {
  const dur = Number.isFinite(player.audio.duration) ? player.audio.duration : 0;
  const durationLabel = formatAudioTime(dur);
  const seekMax = String(Math.max(1, Math.floor(dur)));
  if (renderedPlayerDuration !== durationLabel) {
    renderedPlayerDuration = durationLabel;
    dom.playerTimeDur.textContent = durationLabel;
  }
  if (renderedPlayerSeekMax !== seekMax) {
    renderedPlayerSeekMax = seekMax;
    dom.playerSeek.max = seekMax;
  }
}

player.audio.addEventListener('loadedmetadata', () => {
  updatePlayerDurationUI();
  dom.playerSeek.value = player.audio.currentTime || 0;
});
player.audio.addEventListener('durationchange', updatePlayerDurationUI);
player.audio.addEventListener('timeupdate', () => {
  const cur = player.audio.currentTime || 0;
  const currentLabel = formatAudioTime(cur);
  if (renderedPlayerTime !== currentLabel) {
    renderedPlayerTime = currentLabel;
    dom.playerTimeCur.textContent = currentLabel;
  }
  // 拖动进度条时不要覆盖滑块位置，松开后再同步。
  if (!seekDragging && player.audio.duration) dom.playerSeek.value = cur;
});
player.audio.addEventListener('error', () => {
  const mediaError = player.audio.error;
  const failedSrc = player.audio.src || '';
  // Only retry transport failures. Keep the content-hash URL stable so a partial
  // response and CDN/browser cache remain reusable; decode/source errors need a fix,
  // not another full download under a timestamp cache key.
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  const networkErrorCode = typeof MediaError === 'undefined' ? 2 : MediaError.MEDIA_ERR_NETWORK;
  const isListenMember = () => !!(typeof window !== 'undefined' &&
    window.XSLListenTogether &&
    typeof window.XSLListenTogether.isMember === 'function' &&
    window.XSLListenTogether.isMember());
  if (!player.audioRetryAttempted && isOnline && !isListenMember() && mediaError &&
      mediaError.code === networkErrorCode && failedSrc.includes('/assets/audio/')) {
    player.audioRetryAttempted = true;
    const retrySrc = failedSrc;
    const retryRequestId = player.playRequestId;
    showToast('音频网络波动，正在重试…');
    window.setTimeout(() => {
      if (isListenMember() || player.audio.src !== retrySrc || player.audio.error !== mediaError ||
          player.playRequestId !== retryRequestId || !player.wantedPlaying) return;
      player.audio.src = retrySrc;
      requestAudioPlayback({ failurePrefix: '音频播放失败' });
    }, 800);
    return;
  }
  player.playRequestId += 1;
  player.wantedPlaying = false;
  player.playing = false;
  updatePlayerUI();
  if (!isListenMember()) showToast('音频加载失败，可能暂时没有收录');
});

let songRenderToken = 0; // 分批渲染令牌：新一轮渲染使进行中的批次失效

function renderSongs(errorMessage = '') {
  if (errorMessage) {
    dom.songListWrap.innerHTML = `
      <div class="card empty-card">
        <div class="empty-icon-cute">🍂</div>
        <div class="empty-title" style="font-size:15px; font-weight:700; color:var(--text); margin-bottom:6px;">歌曲加载失败</div>
        <div>${escHtml(errorMessage)}</div>
      </div>
    `;
    deselectSong(true);
    return;
  }

  if (state.isSongLoading && state.allSongs.length === 0) {
    dom.songListWrap.innerHTML = `
      <div class="card empty-card">
        <div class="empty-icon-cute">🌱</div>
        <div class="empty-title" style="font-size:15px; font-weight:700; color:var(--text); margin-bottom:6px;">正在准备歌单…</div>
        <div>等一下哦，正在读取小松绿的歌单数据。</div>
      </div>
    `;
    return;
  }

  if (state.filteredSongs.length === 0) {
    const canReset = !!(
      state.allSongs.length > 0 ||
      (state.songFilters.query || '').trim() ||
      (state.songFilters.languages && state.songFilters.languages.length) ||
      (state.songFilters.tags && state.songFilters.tags.length) ||
      state.songFilters.countMin !== null ||
      state.songFilters.countMax !== null ||
      state.songFilters.daysMin !== null ||
      state.songFilters.daysMax !== null ||
      state.songFilters.derivativeOnly ||
      state.favoritesOnly
    );
    dom.songListWrap.innerHTML = `
      <div class="card empty-card">
        <div class="empty-icon-cute" aria-hidden="true">🌻</div>
        <div class="empty-title" style="font-size:15px; font-weight:700; color:var(--text); margin-bottom:6px;">没有找到匹配歌曲</div>
        <div>可以试试换个关键词，或者点下方按钮一键清空全部筛选条件~</div>
        ${canReset ? '<div class="empty-actions" style="margin-top:12px;"><button type="button" class="tool-btn primary empty-reset-btn" data-empty-reset-filters>清空全部筛选</button></div>' : ''}
      </div>
    `;
    deselectSong(true);
    return;
  }

  // 分批渲染：每帧插入 80 行，避免上千行一次性渲染阻塞主线程
  const list = state.filteredSongs;
  const token = ++songRenderToken;
  const CHUNK = 80;
  let i = 0;
  let html = '';
  dom.songListWrap.innerHTML = '';
  function step() {
    if (token !== songRenderToken) return; // 新一轮渲染已开始，放弃本批
    const end = Math.min(i + CHUNK, list.length);
    for (; i < end; i++) html += getSongCardHtml(list[i]);
    dom.songListWrap.insertAdjacentHTML('beforeend', html);
    html = '';
    if (i < list.length) requestAnimationFrame(step);
  }
  step();
}

function syncFilterSummary() {
  const chips = [];

  // 1. 语言过滤
  if (state.songFilters.languages && state.songFilters.languages.length) {
    chips.push({
      type: 'languages',
      label: `语言: ${state.songFilters.languages.join('/')}`,
      action: () => {
        state.songFilters.languages = [];
        renderLanguageChips();
        applySongFilters();
      }
    });
  }

  // 2. 标签过滤
  if (state.songFilters.tags && state.songFilters.tags.length) {
    state.songFilters.tags.forEach(t => {
      chips.push({
        type: 'tag',
        label: `#${t}`,
        action: () => {
          state.songFilters.tags = state.songFilters.tags.filter(x => x !== t);
          renderTagChips();
          applySongFilters();
        }
      });
    });
  }

  // 3. 次数过滤
  if (state.songFilters.countMin !== null || state.songFilters.countMax !== null) {
    const cLabel = (state.songFilters.countMin === 1 && state.songFilters.countMax === 1)
      ? '仅1次'
      : (state.songFilters.countMin ? `≥${state.songFilters.countMin}次` : `≤${state.songFilters.countMax}次`);
    chips.push({
      type: 'count',
      label: `次数: ${cLabel}`,
      action: () => {
        state.songFilters.countMin = null;
        state.songFilters.countMax = null;
        syncPresetButtons();
        applySongFilters();
      }
    });
  }

  // 4. 天数过滤
  if (state.songFilters.daysMin !== null || state.songFilters.daysMax !== null) {
    let dLabel = '天数筛选';
    if (state.songFilters.daysMin === 0 && state.songFilters.daysMax === 7) dLabel = '近7天';
    else if (state.songFilters.daysMin === 0 && state.songFilters.daysMax === 30) dLabel = '近30天';
    else if (state.songFilters.daysMin === 0 && state.songFilters.daysMax === 90) dLabel = '近90天';
    else if (state.songFilters.daysMin === 90 && state.songFilters.daysMax === null) dLabel = '90天以上';
    chips.push({
      type: 'days',
      label: dLabel,
      action: () => {
        state.songFilters.daysMin = null;
        state.songFilters.daysMax = null;
        syncPresetButtons();
        applySongFilters();
      }
    });
  }

  // 5. 二创过滤
  if (state.songFilters.derivativeOnly) {
    chips.push({
      type: 'derivative',
      label: '仅二创',
      action: () => setDerivativeOnly(false)
    });
  }

  // 6. 仅看中意过滤（保证 0 收藏时空状态仍有「清空筛选」按钮可一键恢复）
  if (state.favoritesOnly) {
    chips.push({
      type: 'favorites',
      label: '仅看中意',
      action: () => {
        state.favoritesOnly = false;
        applySongFilters();
      }
    });
  }

  dom.toggleFilterBtn.classList.toggle('active', state.filtersVisible || chips.length > 0);
  dom.favoritesOnlyBtn.classList.toggle('active', state.favoritesOnly);
  dom.favoritesOnlyBtn.textContent = state.favoritesOnly ? '只看中意（开）' : '仅看中意';
  syncDerivativeOnlyButton();

  // 渲染活动胶囊条
  if (dom.activeFiltersBar && dom.activeChipsList) {
    if (chips.length > 0) {
      dom.activeFiltersBar.style.display = 'flex';
      dom.activeChipsList.innerHTML = chips.map((c, idx) => `
        <button type="button" class="active-chip" data-chip-idx="${idx}" title="点击移除此条件" aria-label="移除筛选：${escHtml(c.label)}">
          <span>${escHtml(c.label)}</span>
          <span class="chip-x" aria-hidden="true">✕</span>
        </button>
      `).join('');

      dom.activeChipsList.querySelectorAll('.active-chip').forEach(el => {
        el.addEventListener('click', () => {
          const idx = parseInt(el.dataset.chipIdx, 10);
          if (chips[idx] && typeof chips[idx].action === 'function') {
            chips[idx].action();
          }
        });
      });
    } else {
      dom.activeFiltersBar.style.display = 'none';
      dom.activeChipsList.innerHTML = '';
    }
  }
}

function selectSong(song) {
  state.selectedSong = song;
  dom.actionPanel.style.display = 'block';
  dom.selectedSongName.textContent = `🎵 ${song.display_song_name || song.song_name || ''}`;
  const cutUrl = getSongCutUrl(song.cut_link);
  const cutTitle = cutTitleOf(song);
  dom.selectedSongCutWrap.innerHTML = cutUrl
    ? `歌切：<a href="${escHtml(cutUrl)}" target="_blank" rel="noreferrer" title="${escHtml(cutTitle || cutUrl)}">${escHtml(cutTitle || '打开对应视频')}</a>`
    : '歌切：暂时还没有补到对应视频';
  syncSelectedSongCard();
}

function deselectSong(silent = false) {
  state.selectedSong = null;
  dom.actionPanel.style.display = 'none';
  dom.selectedSongCutWrap.innerHTML = '歌切：暂时还没有补到对应视频';
  if (!silent) syncSelectedSongCard();
}

function syncSelectedSongCard() {
  if (!dom.songListWrap) return;
  const selectedId = state.selectedSong ? String(state.selectedSong.song_id) : '';
  dom.songListWrap.querySelectorAll('.song-item.selected').forEach(el => {
    if (!selectedId || String(el.dataset.songId) !== selectedId) {
      el.classList.remove('selected');
    }
  });
  if (selectedId) {
    const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
      ? CSS.escape(selectedId)
      : selectedId.replace(/["\\]/g, '\\$&');
    const card = dom.songListWrap.querySelector(`.song-item[data-song-id="${escapedId}"]`);
    if (card) card.classList.add('selected');
  }
}

async function doCopySong() {
  if (!state.selectedSong) return;
  const name = state.selectedSong.display_song_name || state.selectedSong.song_name || '';
  const ok = await copyToClipboard(name);
  showToast(ok ? `已复制歌名：${name}` : '复制失败，请手动复制');
}

// 生成并复制「点歌」文本：点歌 歌名[ 版本/歌手]（ゆめこ → yumeko）
async function copyOrderTextOf(song, withPrefix = false) {
  if (!song) return;
  const name = (song.display_song_name || song.song_name || '').trim();
  if (!name) return;
  let version = (song.display_version || '').trim();
  if (version === 'ゆめこ') version = 'yumeko';
  const artist = (song.artist || '').trim();
  const parts = [name];
  if (version) parts.push(version);
  else if (artist) parts.push(artist);
  const text = (withPrefix ? '点歌 ' : '') + parts.join(' ');
  const ok = await copyToClipboard(text);
  showToast(ok ? `已复制：${text}` : '复制失败，请手动复制');
}

// 复制「歌名 + 版本/歌手」（不含点歌前缀；ゆめこ → yumeko）
async function doCopyOrderText() {
  if (!state.selectedSong) return;
  await copyOrderTextOf(state.selectedSong, false);
}

function getAllLanguageTags() {
  // One chip per atomic language: a song labelled “日文/英文” contributes to both
  // the 日文 and 英文 chips instead of creating a separate composite chip.
  return Array.from(new Set(state.allSongs.flatMap(song => splitLanguageTags(song.language || '')))).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function renderLanguageChips() {
  const langs = getAllLanguageTags();
  if (langs.length === 0) {
    dom.languageChips.innerHTML = '<span class="muted">暂无语言标签</span>';
    return;
  }
  const selectedLanguages = new Set(state.songFilters.languages.flatMap(splitLanguageTags));
  dom.languageChips.innerHTML = langs.map(lang => {
    const active = selectedLanguages.has(lang);
    return `<button class="filter-chip${active ? ' active' : ''}" data-lang-chip="${escHtml(lang)}">${escHtml(lang)}</button>`;
  }).join('');
}

// 标签筛选：取全部歌曲 type 标签中出现次数最高的前 N 个
const TAG_FILTER_LIMIT = 10;

function getTopTags(limit = TAG_FILTER_LIMIT) {
  const count = new Map();
  state.allSongs.forEach(song => {
    splitTypeLabels(normalizeTypeTags(song.type || '')).forEach(tag => {
      if (isInternalTypeLabel(tag)) return;
      count.set(tag, (count.get(tag) || 0) + 1);
    });
  });
  return Array.from(count.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, limit)
    .map(([tag]) => tag);
}

function renderTagChips() {
  const topTags = getTopTags();
  if (topTags.length === 0) {
    dom.tagChips.innerHTML = '<span class="muted">暂无标签</span>';
    return;
  }
  dom.tagChips.innerHTML = topTags.map(tag => {
    const active = state.songFilters.tags.includes(normalizeTypeTags(tag));
    return `<button class="filter-chip${active ? ' active' : ''}" data-tag-chip="${escHtml(tag)}">${escHtml(tag)}</button>`;
  }).join('');
}

let _catalogIndexRefAll = null;
let _catalogIndexRefDeriv = null;
let _catalogIndexCache = null;

function getCatalogIndex() {
  if (_catalogIndexCache && _catalogIndexRefAll === state.allSongs && _catalogIndexRefDeriv === state.derivativeSongs) {
    return _catalogIndexCache;
  }
  const byCanonical = new Map();
  const byLegacyFirst = new Map();
  const bySongId = new Map();
  const addSong = song => {
    if (!song || typeof song !== 'object') return;
    const ck = getFavoriteKey(song);
    if (ck && !byCanonical.has(ck)) byCanonical.set(ck, song);
    if (typeof getLegacyFavoriteKey === 'function') {
      const lk = getLegacyFavoriteKey(song);
      if (lk && !byLegacyFirst.has(lk)) byLegacyFirst.set(lk, song);
    }
    if (song.song_id != null) bySongId.set(String(song.song_id), song);
  };
  state.allSongs.forEach(addSong);
  state.derivativeSongs.forEach(addSong);
  _catalogIndexRefAll = state.allSongs;
  _catalogIndexRefDeriv = state.derivativeSongs;
  _catalogIndexCache = { byCanonical, byLegacyFirst, bySongId };
  return _catalogIndexCache;
}

// 向下兼容旧存档 `name:<display_song_name>` 键：
// 1. 快照自带精确 row_key/song_name 或 song_id 时优先定位到对应版本；
// 2. 否则先精确命中 canonical key，最后才回退到首个 display_song_name 一致的曲目。
function resolveSongForFavoriteEntry(entryKey, snapshot = null) {
  if (!entryKey && !snapshot) return null;
  const { byCanonical, byLegacyFirst, bySongId } = getCatalogIndex();
  if (snapshot && typeof snapshot === 'object') {
    const snapKey = getFavoriteKey({
      row_key: snapshot.row_key,
      song_name: snapshot.song_name,
      display_song_name: ''
    });
    if (snapKey && byCanonical.has(snapKey)) {
      return byCanonical.get(snapKey);
    }
    if (snapshot.song_id != null && bySongId.has(String(snapshot.song_id))) {
      const idSong = bySongId.get(String(snapshot.song_id));
      const idLegacy = typeof getLegacyFavoriteKey === 'function' ? getLegacyFavoriteKey(idSong) : '';
      if (getFavoriteKey(idSong) === entryKey || idLegacy === entryKey) {
        return idSong;
      }
    }
  }
  if (entryKey && byCanonical.has(entryKey)) return byCanonical.get(entryKey);
  if (entryKey && byLegacyFirst.has(entryKey)) return byLegacyFirst.get(entryKey);
  return null;
}

function getActiveFavoriteMapKeys(song) {
  if (!song) return [];
  const keys = [];
  const canonicalKey = getFavoriteKey(song);
  if (canonicalKey && state.favoritesMap[canonicalKey]) {
    const resolved = resolveSongForFavoriteEntry(canonicalKey, state.favoritesMap[canonicalKey]);
    if (!resolved || getFavoriteKey(resolved) === canonicalKey) keys.push(canonicalKey);
  }
  const legacyKey = typeof getLegacyFavoriteKey === 'function' ? getLegacyFavoriteKey(song) : '';
  if (legacyKey && legacyKey !== canonicalKey && state.favoritesMap[legacyKey]) {
    const resolved = resolveSongForFavoriteEntry(legacyKey, state.favoritesMap[legacyKey]);
    if (resolved && getFavoriteKey(resolved) === canonicalKey) keys.push(legacyKey);
  }
  return keys;
}

function getActiveFavoriteMapKey(song) {
  return getActiveFavoriteMapKeys(song)[0] || '';
}

function writeFavoriteForSong(song) {
  const key = getFavoriteKey(song);
  if (!key) return '';
  // 先清理归属该曲的旧键（如 name:单相思），避免新旧键并存导致重复展示或取消不掉
  getActiveFavoriteMapKeys(song).forEach(oldKey => {
    if (oldKey !== key) delete state.favoritesMap[oldKey];
  });
  // 若精确键位被旧存档中的另一版本占用，先将旧条目无损迁到它自己的唯一键位
  if (state.favoritesMap[key]) {
    const displaced = resolveSongForFavoriteEntry(key, state.favoritesMap[key]);
    const displacedKey = displaced ? getFavoriteKey(displaced) : '';
    if (displacedKey && displacedKey !== key && !state.favoritesMap[displacedKey]) {
      state.favoritesMap[displacedKey] = { ...state.favoritesMap[key], key: displacedKey };
    }
  }
  state.favoritesMap[key] = favoriteSnapshotFromSong(song);
  return key;
}

function isSongFavorited(song) {
  return getActiveFavoriteMapKeys(song).length > 0;
}

// 收藏变更后统一同步全部关联视图：中意列表、主歌单卡片（尽量局部更新以保留爱心动效）、歌单面板、底栏爱心与画中画歌词
function syncFavoriteViews({ song = null } = {}) {
  hydrateFavoriteList();
  if (!state.favoritesOnly && song && dom.songListWrap) {
    const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
      ? CSS.escape(String(song.song_id))
      : String(song.song_id).replace(/["\\]/g, '\\$&');
    const card = dom.songListWrap.querySelector(`.song-item[data-song-id="${escapedId}"]`);
    if (card) {
      const songLabel = String(song.display_song_name || song.song_name || '歌曲').trim();
      const favBtn = card.querySelector('.favorite-star');
      const active = isSongFavorited(song);
      if (favBtn) {
        favBtn.classList.toggle('active', active);
        favBtn.innerHTML = iconSvg(active ? 'heart-fill' : 'heart');
        favBtn.title = active ? '取消中意' : '加入中意';
        if (typeof favBtn.setAttribute === 'function') {
          favBtn.setAttribute('aria-label', active ? `取消中意 ${songLabel}` : `加入中意 ${songLabel}`);
          favBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
        }
      }
      const addBtn = card.querySelector('.songlist-add-btn');
      if (addBtn) {
        const inSome = isSongInAnySonglist(song);
        addBtn.classList.toggle('in-some', inSome);
        addBtn.title = inSome ? '已在歌单中，点击管理' : '加入歌单';
        if (typeof addBtn.setAttribute === 'function') {
          addBtn.setAttribute('aria-label', inSome ? `管理歌单：${songLabel}` : `将 ${songLabel} 加入歌单`);
          addBtn.setAttribute('aria-pressed', inSome ? 'true' : 'false');
        }
      }
      renderFavorites();
      renderSonglistPanel();
      updatePlayerFavState();
      if (lyricsPip && typeof lyricsPip.refresh === 'function') lyricsPip.refresh();
      return;
    }
  }
  applySongFilters();
  renderSonglistPanel();
  updatePlayerFavState();
  if (lyricsPip && typeof lyricsPip.refresh === 'function') lyricsPip.refresh();
}

function favoriteSnapshotFromSong(song, overrides = {}) {
  return {
    key: getFavoriteKey(song),
    song_id: song.song_id,
    row_key: song.row_key || song.song_name || '',
    song_name: song.song_name || '',
    display_song_name: song.display_song_name || song.song_name || '',
    artist: song.artist || '',
    artist_search: song.artist_search || '',
    feat_artist: song.feat_artist || '',
    sing_count: song.sing_count || 0,
    last_sing_at: song.last_sing_at || '',
    status_labels: song.status_labels || '',
    display_version: song.display_version || '',
    tone: song.tone ?? '',
    remark: song.remark || '',
    identification: song.identification || '',
    importedManual: false,
    ...overrides,
    language: normalizeLanguageTag(overrides.language ?? song.language ?? ''),
    type: normalizeTypeTags(overrides.type ?? song.type ?? '')
  };
}

function normalizeFavoriteMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const canonicalLanguage = value => {
    if (typeof normalizeLanguageTag === 'function') return normalizeLanguageTag(value);
    return String(value ?? '').trim()
      .replace(/(^|[、,，/／|｜])\s*日语(?=\s*(?:$|[、,，/／|｜]))/gu, '$1日文')
      .replace(/(^|[、,，/／|｜])\s*英语(?=\s*(?:$|[、,，/／|｜]))/gu, '$1英文');
  };
  const canonicalType = value => {
    if (typeof normalizeTypeTags === 'function') return normalizeTypeTags(value);
    const seen = new Set();
    return String(value ?? '').split(/[、,，/／|｜]/u)
      .map(item => item.trim())
      .filter(item => item && !seen.has(item) && seen.add(item))
      .join('、');
  };
  const out = {};
  Object.keys(raw).forEach(key => {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor') return;
    const item = raw[key];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    if (key.startsWith('djxsl:')) {
      if (!key.trim() || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key)) return;
      const clean = {};
      const fields = Object.keys(item);
      let count = 0;
      for (let i = 0; i < fields.length && count < 40; i += 1) {
        const field = fields[i];
        if (!field || field.length > 64 || field === '__proto__' || field === 'prototype' || field === 'constructor') continue;
        if (/[\u0000-\u001f\u007f]/.test(field)) continue;
        const val = item[field];
        if (val === null || typeof val === 'boolean') {
          clean[field] = val;
          count += 1;
        } else if (typeof val === 'number') {
          if (Number.isFinite(val)) {
            clean[field] = val;
            count += 1;
          }
        } else if (typeof val === 'string') {
          if (val.length <= 2000) {
            clean[field] = val;
            count += 1;
          }
        }
      }
      out[key] = clean;
      return;
    }
    out[key] = {
      key,
      song_id: item.song_id ?? null,
      row_key: item.row_key || item.song_name || '',
      song_name: item.song_name || item.display_song_name || '',
      display_song_name: item.display_song_name || item.song_name || '',
      artist: item.artist || '',
      artist_search: item.artist_search || '',
      feat_artist: item.feat_artist || '',
      sing_count: Number(item.sing_count || 0),
      last_sing_at: item.last_sing_at || '',
      status_labels: item.status_labels || '',
      language: canonicalLanguage(item.language || ''),
      display_version: item.display_version || '',
      tone: item.tone ?? '',
      remark: item.remark || '',
      type: canonicalType(item.type || ''),
      identification: item.identification || '',
      importedManual: !!item.importedManual
    };
  });
  return out;
}

function hydrateFavoriteList() {
  state.favoriteList = Object.entries(state.favoritesMap)
    .filter(([mapKey, snapshot]) => !String(mapKey).startsWith('djxsl:') && snapshot && !String(snapshot.key || '').startsWith('djxsl:'))
    .map(([, snapshot]) => {
      const liveSong = snapshot && snapshot.key ? resolveSongForFavoriteEntry(snapshot.key, snapshot) : null;
      if (liveSong) {
        return favoriteSnapshotFromSong(liveSong, { key: snapshot.key, importedManual: !!snapshot.importedManual });
      }
      return { ...snapshot };
    }).filter(item => item && item.key);
}

async function loadFavorites() {
  const result = await storageGet([
    FAVORITES_KEY,
    FAV_CURRENT_KEY,
    FAV_AUTO_SYNC_KEY,
    FAV_LAST_ACK_KEY,
    'favorites:miting',
    'favorites:xiaosonglu'
  ]);
  state.favoritesMap = normalizeFavoriteMap(result[FAVORITES_KEY]);

  // 迁移旧版「按房间分存」的收藏 → 全局共享存档（优先保留唯一曲目键）
  let migrated = 0;
  ['miting', 'xiaosonglu'].forEach(roomKey => {
    const legacy = result[`favorites:${roomKey}`];
    if (!legacy || typeof legacy !== 'object') return;
    Object.values(normalizeFavoriteMap(legacy)).forEach(item => {
      const key = getFavoriteKey(item);
      if (!key) return;
      if (!state.favoritesMap[key]) {
        state.favoritesMap[key] = { ...item, key };
        migrated += 1;
      }
    });
  });
  if (migrated) {
    await saveFavorites({ autoSync: false });
    await storageRemove(['favorites:miting', 'favorites:xiaosonglu']);
  }

  hydrateFavoriteList();
  renderFavorites();
  state.favCurrentNameValue = String(result[FAV_CURRENT_KEY] || '').trim();
  state.favAutoSyncEnabled = result[FAV_AUTO_SYNC_KEY] === true;
  const savedAck = result[FAV_LAST_ACK_KEY];
  state.favAutoSyncAckSignature = savedAck && savedAck.name === state.favCurrentNameValue
    ? String(savedAck.signature || '')
    : '';
  state.favAutoSyncAckRevision = state.favAutoSyncRevision;
  state.favAutoSyncPending = state.favAutoSyncEnabled &&
    favoriteMapSignature(state.favoritesMap) !== state.favAutoSyncAckSignature;
  state.favAutoSyncReady = false;
  state.favAutoSyncPhase = state.favAutoSyncEnabled ? 'connecting' : 'off';
  updateFavCurrentNameUi();
  updateFavoriteAutoSyncUi();
}

async function saveFavorites({ autoSync = true } = {}) {
  let localSaved = true;
  try {
    await storageSet({ [FAVORITES_KEY]: state.favoritesMap }, { throwOnError: true });
  } catch (error) {
    localSaved = false;
    showToast('本地中意清单保存失败，请先下载存档备份；本页修改仍会保留');
  }
  if (autoSync) {
    state.favAutoSyncRevision += 1;
    state.favAutoSyncPending = true;
    void runFavoriteAutoSyncLoop();
  }
  return localSaved;
}

async function toggleFavoriteBySong(song) {
  const key = getFavoriteKey(song);
  if (!key || !canFavoriteSong(song)) return;
  const existingKeys = getActiveFavoriteMapKeys(song);
  if (existingKeys.length) {
    existingKeys.forEach(activeKey => { delete state.favoritesMap[activeKey]; });
  } else {
    writeFavoriteForSong(song);
  }
  await saveFavorites();
  syncFavoriteViews({ song });
}

function getFavoriteArtistLine(song) {
  return [song.artist || '', song.feat_artist ? `feat. ${song.feat_artist}` : ''].filter(Boolean).join(' · ');
}

function getFavoriteImportKey(name, artist = '') {
  // 与全局存档一致用歌名键
  return `name:${String(name || '').trim()}`;
}

function findSongForImportedLine(name, artist = '') {
  const targetName = String(name || '').trim().toLowerCase();
  const targetArtist = String(artist || '').trim().toLowerCase();
  if (!targetName) return null;
  const catalog = [...state.allSongs, ...state.derivativeSongs];
  const exact = catalog.find(song => {
    const names = [song.row_key, song.song_name, song.display_song_name, song.search_name]
      .map(item => String(item || '').trim().toLowerCase())
      .filter(Boolean);
    if (!names.includes(targetName)) return false;
    if (!targetArtist) return true;
    const artists = [song.artist, song.artist_search, song.feat_artist]
      .map(item => String(item || '').trim().toLowerCase())
      .filter(Boolean);
    return artists.some(item => item.includes(targetArtist));
  });
  if (exact) return exact;
  return catalog.find(song => {
    const names = [song.row_key, song.song_name, song.display_song_name, song.search_name]
      .map(item => String(item || '').trim().toLowerCase())
      .filter(Boolean);
    return names.some(item => item.includes(targetName) || targetName.includes(item));
  }) || null;
}

function renderFavorites() {
  hydrateFavoriteList();
  // 只显示当前曲库（含二创）里能定位到的歌，按 canonical key 去重（防止新旧键并存重复展示）
  const seenCanonical = new Set();
  const list = state.favoriteList
    .filter(item => {
      if (!item || !item.key) return false;
      const resolved = resolveSongForFavoriteEntry(item.key, item);
      if (!resolved) return false;
      const canonical = getFavoriteKey(resolved);
      if (!canonical || seenCanonical.has(canonical)) return false;
      seenCanonical.add(canonical);
      return true;
    })
    .sort((a, b) => compareSongs(a, b, 'last_sing_at', 'desc'));
  dom.favoritesCountText.textContent = `${list.length} 首`;
  dom.favoritesMetaText.textContent = list.length
    ? `共 ${list.length} 首`
    : '还没有中意歌曲。';

  if (!list.length) {
    dom.favoritesListWrap.innerHTML = '<div class="fav-empty">还没有中意歌曲。可以在总览点星星收藏，或导入一份存档。</div>';
    return;
  }

  dom.favoritesListWrap.innerHTML = list.map(song => {
    const artistLine = getFavoriteArtistLine(song) || '未填写歌手';
    const lastText = song.last_sing_at ? `最近 ${formatLastSing(song.last_sing_at)}` : '还没有最近演唱数据';
    const statuses = getVisibleStatusLabels(song.status_labels);
    const days = getDaysAgo(song.last_sing_at);
    const extraBadges = [];
    if (song.language) extraBadges.push(`<span class="badge ${getLanguageBadgeClass(song.language)}">${escHtml(song.language)}</span>`);
    if (song.display_version) extraBadges.push(`<span class="badge">Ver. ${escHtml(song.display_version)}</span>`);
    getVisibleTypeLabels(song.type).forEach(type => extraBadges.push(`<span class="badge">${escHtml(type)}</span>`));
    if (song.importedManual) extraBadges.push('<span class="badge">导入</span>');
    const djxslFavPlayable = isSongDjxslPlayable(song);
    const djxslFavBadgeHtml = djxslFavPlayable
      ? `<span class="djxsl-deco-badge" title="支持 DJ.xsl 音游游玩"><svg class="djxsl-deco-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5v7.6a2.2 2.2 0 1 1-1.2-1.96V5.1l7.4-1.8v6.2a2.2 2.2 0 1 1-1.2-1.96V4.9L5.5 6.1" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>${escHtml(buildDjxslBadgeLabel(song))}</span>`
      : '';
    const djxslFavScorePillHtml = buildDjxslScorePillHtml(song);
    return `
      <div class="fav-item" data-favorite-key-item="${escHtml(song.key)}">
        <div class="fav-item-main">
          <div class="fav-item-name">${escHtml(song.display_song_name || song.song_name || '')}</div>
          <div class="fav-item-meta">${escHtml(artistLine)}<br>${escHtml(lastText)}</div>
          <div class="fav-item-extra">
            ${extraBadges.join('')}
            <span class="badge count">次数 ${escHtml(song.sing_count || 0)}</span>
            ${song.tone !== '' && song.tone !== null && song.tone !== undefined ? `<span class="badge tone">Tone ${escHtml(formatTone(song.tone))}</span>` : ''}
            ${djxslFavBadgeHtml}
            ${djxslFavScorePillHtml}
            ${days === null ? '' : `<span class="fav-item-days">${days} 天</span>`}
          </div>
          ${statuses.length ? `<div class="fav-item-status" style="margin-top:8px;">${statuses.map(item => `<span class="badge status">${escHtml(item)}</span>`).join('')}</div>` : ''}
          <div class="fav-item-actions">
            ${song.song_name || song.display_song_name ? `<button class="tool-btn" data-favorite-copy-key="${escHtml(song.key)}">复制歌名</button>` : ''}
            ${djxslFavPlayable ? `<a class="tool-btn song-djxsl-fav-btn" href="${escHtml(`djxsl/?song=${encodeURIComponent(song.song_id)}&key=${encodeURIComponent(song.row_key || song.song_name || '')}&play=1`)}" data-djxsl-link="${escHtml(song.song_id)}" title="跳转到 DJ.xsl 打歌">去打歌</a>` : ''}
          </div>
        </div>
        <button class="fav-item-remove" data-favorite-remove-key="${escHtml(song.key)}" title="移除">${iconSvg('close')}</button>
      </div>
    `;
  }).join('');
}

async function clearFavorites() {
  if (!state.favoriteList.length) {
    showToast('中意清单已经是空的啦');
    return;
  }
  if (!window.confirm(`确定清空 ${state.favoriteList.length} 首中意歌曲吗？`)) return;
  const preserved = {};
  Object.keys(state.favoritesMap || {}).forEach(key => {
    if (String(key).startsWith('djxsl:')) {
      preserved[key] = state.favoritesMap[key];
    }
  });
  state.favoritesMap = preserved;
  await saveFavorites();
  syncFavoriteViews();
  showToast('已清空中意清单');
}

function validateFavoriteArchiveName(value) {
  const name = String(value || '').trim();
  if (!name) return { name: '', error: '先输入存档名吧' };
  if ([...name].length > FAV_NAME_MAX_LENGTH) {
    return { name, error: `存档名最多 ${FAV_NAME_MAX_LENGTH} 个字` };
  }
  if (/[\\/\u0000-\u001f\u007f]/.test(name)) {
    return { name, error: '存档名不能包含斜杠或控制字符' };
  }
  return { name, error: '' };
}

function favoriteMapSignature(raw) {
  const normalized = normalizeFavoriteMap(raw);
  const rows = Object.keys(normalized).sort().map(key => {
    const item = normalized[key];
    return [key, Object.keys(item).sort().map(field => [field, item[field]])];
  });
  return JSON.stringify(rows);
}

function favoriteMapCount(raw) {
  return Object.keys(normalizeFavoriteMap(raw)).filter(key => !key.startsWith('djxsl:')).length;
}

if (typeof window !== 'undefined') {
  const resolveArchivePlatform = platform => (
    platform === 'pc' || platform === 'mobile'
      ? platform
      : (typeof detectDjxslPlatform === 'function' ? detectDjxslPlatform() : 'pc')
  );
  const scorePrefixOf = platform => (resolveArchivePlatform(platform) === 'mobile' ? 'djxsl:mscore:' : 'djxsl:score:');
  const profileKeyOf = platform => (resolveArchivePlatform(platform) === 'mobile' ? 'djxsl:mprofile:v1' : 'djxsl:profile:v1');
  const sortDjxslScores = list => list.sort(
    (a, b) => (Number(b.bestScore ?? b.score ?? 0) - Number(a.bestScore ?? a.score ?? 0))
      || (Number(b.bestRate ?? b.rate ?? 0) - Number(a.bestRate ?? a.rate ?? 0))
  );
  const getAllDjxslScores = (platform) => {
    const prefix = scorePrefixOf(platform);
    const list = [];
    const map = (typeof state !== 'undefined' && state && state.favoritesMap) ? state.favoritesMap : {};
    Object.keys(map).forEach(key => {
      if (String(key).startsWith(prefix) && map[key] && typeof map[key] === 'object' && !Array.isArray(map[key])) {
        list.push({ key, ...map[key] });
      }
    });
    return sortDjxslScores(list);
  };
  const getDjxslSongScores = (songOrId, platform) => {
    const prefix = scorePrefixOf(platform);
    const all = getAllDjxslScores(platform);
    let targetId = NaN;
    const targetKeys = new Set();
    if (songOrId && typeof songOrId === 'object') {
      const id = Number(songOrId.song_id ?? songOrId.songId);
      if (Number.isFinite(id) && id > 0) targetId = id;
      [songOrId.row_key, songOrId.rowKey, songOrId.song_name, songOrId.songName, songOrId.display_song_name, songOrId.displaySongName].forEach(val => {
        const text = String(val || '').trim();
        if (text) targetKeys.add(text);
      });
    } else if (typeof songOrId === 'number' && Number.isFinite(songOrId) && songOrId > 0) {
      targetId = songOrId;
    } else if (typeof songOrId === 'string') {
      const trimmed = songOrId.trim();
      if (trimmed) {
        if (/^\d+$/.test(trimmed) && Number(trimmed) > 0) targetId = Number(trimmed);
        targetKeys.add(trimmed);
      }
    }
    const matches = all.filter(entry => {
      const key = String(entry.key || '');
      const entryId = Number(entry.songId ?? entry.song_id);
      const idMatch = Number.isFinite(targetId) && targetId > 0 && Number.isFinite(entryId) && entryId > 0 && entryId === targetId;
      let keyMatch = false;
      if (!idMatch && targetKeys.size) {
        const entryCandidates = [entry.rowKey, entry.row_key, entry.songKey, entry.songName, entry.song_name, entry.displaySongName, entry.display_song_name];
        for (let i = 0; i < entryCandidates.length; i += 1) {
          const text = String(entryCandidates[i] || '').trim();
          if (text && targetKeys.has(text)) { keyMatch = true; break; }
        }
        if (!keyMatch) {
          for (const tk of targetKeys) {
            if (key === `${prefix}${tk}` || key.startsWith(`${prefix}${tk}:`)) {
              keyMatch = true;
              break;
            }
          }
        }
      }
      return idMatch || keyMatch;
    });
    return sortDjxslScores(matches);
  };
  const getBestDjxslSongScore = (songOrId, mode = null, platform) => {
    let list = getDjxslSongScores(songOrId, platform);
    if (mode !== null && mode !== undefined && String(mode).trim() !== '') {
      const targetMode = String(mode).trim().toUpperCase();
      list = list.filter(entry => String(entry.mode || '').trim().toUpperCase() === targetMode);
    }
    return list.length ? list[0] : null;
  };
  const getDjxslDanProfile = (platform) => {
    const map = (typeof state !== 'undefined' && state && state.favoritesMap) ? state.favoritesMap : {};
    const profile = map[profileKeyOf(platform)];
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return null;
    return { ...profile };
  };
  const DJXSL_GRADE_RANK = { '': 0, C: 1, B: 2, A: 3, S: 4 };
  const DJXSL_CLEAR_RANK = { '': 0, CLEAR: 1, 'MAX COMBO': 2, 'PERFECT PLAY': 3 };
  const getDjxslSongPlaySummary = (song, platform) => {
    const resolvedPlatform = resolveArchivePlatform(platform);
    const scores = getDjxslSongScores(song, resolvedPlatform);
    if (!scores.length) return null;
    let playCount = 0;
    let bestScore = 0;
    let bestRate = 0;
    let bestGrade = '';
    let clearStatus = '';
    const modeSet = new Set(
      (resolvedPlatform === (typeof detectDjxslPlatform === 'function' ? detectDjxslPlatform() : 'pc') && typeof getDjxslModesOfSong === 'function')
        ? getDjxslModesOfSong(song)
        : []
    );
    scores.forEach(entry => {
      playCount += Math.max(0, Number(entry.playCount || 0));
      bestScore = Math.max(bestScore, Number(entry.bestScore ?? entry.score ?? 0));
      bestRate = Math.max(bestRate, Number(entry.bestRate ?? entry.rate ?? 0));
      const g = String(entry.bestGrade ?? entry.grade ?? '').trim().toUpperCase();
      if ((DJXSL_GRADE_RANK[g] || 0) > (DJXSL_GRADE_RANK[bestGrade] || 0)) bestGrade = g;
      const c = String(entry.clearStatus || '').trim().toUpperCase();
      if ((DJXSL_CLEAR_RANK[c] || 0) > (DJXSL_CLEAR_RANK[clearStatus] || 0)) clearStatus = c;
      const m = String(entry.mode || '').trim().toUpperCase();
      if (m) modeSet.add(m);
    });
    if (playCount <= 0) playCount = scores.length;
    const manifestChartCount = (resolvedPlatform === (typeof detectDjxslPlatform === 'function' ? detectDjxslPlatform() : 'pc') && typeof getDjxslChartCountOfSong === 'function')
      ? getDjxslChartCountOfSong(song)
      : 0;
    return {
      playCount,
      bestScore,
      bestRate,
      bestGrade,
      clearStatus,
      modes: Array.from(modeSet).sort(),
      chartCount: Math.max(manifestChartCount, scores.length)
    };
  };
  window.XSL_DJXSL_ARCHIVE = {
    getSongScores: getDjxslSongScores,
    getBestSongScore: getBestDjxslSongScore,
    getAllScores: getAllDjxslScores,
    getDanProfile: getDjxslDanProfile,
    getSongPlaySummary: getDjxslSongPlaySummary
  };
}

function hasUnsyncedFavoriteChanges() {
  return state.favAutoSyncPending ||
    state.favAutoSyncRevision !== state.favAutoSyncAckRevision ||
    favoriteMapSignature(state.favoritesMap) !== state.favAutoSyncAckSignature;
}

async function persistFavoriteAutoSyncAck(name, songs) {
  const signature = favoriteMapSignature(songs);
  await storageSet(
    { [FAV_LAST_ACK_KEY]: { name: String(name || '').trim(), signature } },
    { throwOnError: true }
  );
  state.favAutoSyncAckSignature = signature;
}

function normalizeFavoriteArchiveEtag(value) {
  let etag = String(value || '').trim().replace(/^W\//i, '').trim();
  etag = etag.replace(/^"|"$/g, '');
  return etag ? `"${etag}"` : '';
}

async function favoriteArchiveFetch(url, options = {}) {
  const externalSignal = options.signal;
  const controller = new AbortController();
  let timedOut = false;
  const abortFromExternal = () => controller.abort(externalSignal && externalSignal.reason);
  if (externalSignal) {
    if (externalSignal.aborted) abortFromExternal();
    else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
  }
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, FAV_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    const bodyText = await response.text();
    return { response, bodyText };
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error('请求超时，请稍后重试');
      timeoutError.name = 'TimeoutError';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal) externalSignal.removeEventListener('abort', abortFromExternal);
  }
}

async function fetchFavoriteArchive(name, { signal } = {}) {
  const { response: res, bodyText } = await favoriteArchiveFetch(FAV_API_BASE + encodeURIComponent(name), {
    method: 'GET',
    headers: { accept: 'application/json' },
    cache: 'no-store',
    signal
  });
  if (res.status === 404) return { exists: false, songs: {}, etag: '' };
  if (!res.ok) throw new Error(`服务器返回 ${res.status}`);
  let data = null;
  try { data = JSON.parse(bodyText); } catch (error) { throw new Error('线上存档内容无效'); }
  if (!data || !data.songs || typeof data.songs !== 'object' || Array.isArray(data.songs)) {
    throw new Error('线上存档内容无效');
  }
  return {
    exists: true,
    songs: normalizeFavoriteMap(data.songs),
    savedAt: data.savedAt || '',
    etag: normalizeFavoriteArchiveEtag(data.etag || res.headers.get('etag'))
  };
}

async function putFavoriteArchive(name, songs, { signal, expectedEtag } = {}) {
  const payload = { songs: normalizeFavoriteMap(songs) };
  if (expectedEtag !== undefined) payload.expectedEtag = expectedEtag;
  const { response: res, bodyText } = await favoriteArchiveFetch(FAV_API_BASE + encodeURIComponent(name), {
    method: 'PUT',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal
  });
  if (res.status === 409) {
    const error = new Error('线上存档刚被其他页面或设备更新，请重新确认');
    error.code = 'FAVORITE_ARCHIVE_CONFLICT';
    throw error;
  }
  if (!res.ok) throw new Error(`服务器返回 ${res.status}`);
  let data = null;
  try { data = JSON.parse(bodyText); } catch (error) { throw new Error('服务器返回了无效内容'); }
  return { ...data, etag: normalizeFavoriteArchiveEtag(data.etag || res.headers.get('etag')) };
}

function favoriteSyncErrorText(error) {
  if (!error) return '未知错误';
  if (error.name === 'AbortError') return '';
  return error.message || '网络错误';
}

function updateFavoriteAutoSyncUi() {
  const toggles = [dom.headerFavAutoSyncToggle, dom.favAutoSyncToggle].filter(Boolean);
  toggles.forEach(toggle => { toggle.checked = state.favAutoSyncEnabled; });
  const phase = state.favAutoSyncEnabled ? state.favAutoSyncPhase : 'off';
  const labels = {
    off: '已关闭',
    setup: '等待选择存档',
    connecting: '正在读取…',
    conflict: '等待处理冲突',
    syncing: '同步中…',
    ready: '已同步',
    dirty: '有未同步修改',
    error: '同步失败'
  };
  const label = labels[phase] || labels.off;
  if (dom.favAutoSyncStatus) {
    dom.favAutoSyncStatus.textContent = label;
    dom.favAutoSyncStatus.dataset.state = phase;
    dom.favAutoSyncStatus.title = phase === 'error' ? state.favAutoSyncError : '';
  }
  if (dom.favAutoSyncRetry) dom.favAutoSyncRetry.hidden = phase !== 'error';
  if (dom.headerFavAutoSyncControl) {
    dom.headerFavAutoSyncControl.dataset.state = phase;
    dom.headerFavAutoSyncControl.title = `中意存档自动同步：${label}`;
  }
  if (dom.headerFavAutoSyncToggle) {
    dom.headerFavAutoSyncToggle.setAttribute('aria-label', `中意存档自动同步：${label}`);
  }
}

function focusFavoriteAutoSyncTrigger() {
  const toggle = dom[state.favAutoSyncTriggerId] || dom.headerFavAutoSyncToggle || dom.favAutoSyncToggle;
  if (toggle) toggle.focus({ preventScroll: true });
}

function setFavoriteAutoSyncPhase(phase, error = '') {
  state.favAutoSyncPhase = phase;
  state.favAutoSyncError = error;
  updateFavoriteAutoSyncUi();
}

async function setActiveFavoriteArchiveName(name) {
  const normalized = String(name || '').trim();
  await setFavCurrentName(normalized);
  state.favCurrentNameValue = normalized;
  updateFavCurrentNameUi();
}

function abortFavoriteAutoSyncRequests() {
  [state.favAutoSyncAbortController, state.favAutoSyncOperationController].forEach(controller => {
    if (controller) controller.abort();
  });
  state.favAutoSyncAbortController = null;
  state.favAutoSyncOperationController = null;
}

function setFavoriteAutoSyncSetupBusy(busy, hint = '', isError = false) {
  [dom.favAutoSyncSetupCancel, dom.favAutoSyncSetupLoad, dom.favAutoSyncSetupCreate].forEach(button => {
    if (button) button.disabled = !!busy;
  });
  if (dom.favAutoSyncSetupName) dom.favAutoSyncSetupName.disabled = !!busy;
  if (dom.favAutoSyncSetupHint) {
    dom.favAutoSyncSetupHint.textContent = hint;
    dom.favAutoSyncSetupHint.classList.toggle('error', !!isError);
  }
}

function openFavoriteAutoSyncSetup() {
  state.favAutoSyncReady = false;
  setFavoriteAutoSyncPhase('setup');
  dom.favAutoSyncSetupName.value = '';
  setFavoriteAutoSyncSetupBusy(false, '');
  dom.favAutoSyncSetupOverlay.classList.add('show');
  setTimeout(() => dom.favAutoSyncSetupName.focus(), 50);
}

function closeFavoriteAutoSyncSetup() {
  dom.favAutoSyncSetupOverlay.classList.remove('show');
  setFavoriteAutoSyncSetupBusy(false, '');
  focusFavoriteAutoSyncTrigger();
}

function setFavoriteConflictBusy(busy, hint = '', isError = false) {
  [dom.favAutoSyncConflictCancel, dom.favAutoSyncUseRemote, dom.favAutoSyncKeepLocal].forEach(button => {
    if (button) button.disabled = !!busy;
  });
  if (dom.favAutoSyncConflictHint) {
    dom.favAutoSyncConflictHint.textContent = hint;
    dom.favAutoSyncConflictHint.classList.toggle('error', !!isError);
  }
}

function openFavoriteAutoSyncConflict(name, remoteSongs, generation, remoteEtag = '', remoteExists = true) {
  state.favAutoSyncConflict = {
    name,
    remoteSongs: normalizeFavoriteMap(remoteSongs),
    remoteEtag,
    remoteExists,
    generation
  };
  const localCount = favoriteMapCount(state.favoritesMap);
  const remoteCount = favoriteMapCount(remoteSongs);
  dom.favAutoSyncConflictText.textContent = remoteExists
    ? `存档「${name}」的本地内容（${localCount} 首）与线上内容（${remoteCount} 首）不同，请选择要保留的版本。`
    : `存档「${name}」刚刚被其他页面或设备删除了。本地仍有 ${localCount} 首，可以用本地内容重新建立线上存档。`;
  setFavoriteConflictBusy(false, remoteExists
    ? '选择线上会覆盖本地；保留本地会覆盖线上。'
    : '线上版本已不存在，请保留本地并重新建立，或关闭自动同步。');
  dom.favAutoSyncUseRemote.disabled = !remoteExists;
  closeFavoriteAutoSyncSetup();
  dom.favAutoSyncConflictOverlay.classList.add('show');
  state.favAutoSyncReady = false;
  setFavoriteAutoSyncPhase('conflict');
  setTimeout(() => (remoteExists ? dom.favAutoSyncUseRemote : dom.favAutoSyncKeepLocal).focus(), 50);
}

function closeFavoriteAutoSyncConflict() {
  dom.favAutoSyncConflictOverlay.classList.remove('show');
  setFavoriteConflictBusy(false, '');
  state.favAutoSyncConflict = null;
  focusFavoriteAutoSyncTrigger();
}

async function disableFavoriteAutoSync({ notify = false, persist = true } = {}) {
  state.favAutoSyncGeneration += 1;
  state.favAutoSyncEnabled = false;
  state.favAutoSyncReady = false;
  state.favAutoSyncEtag = '';
  state.favAutoSyncPending = false;
  abortFavoriteAutoSyncRequests();
  closeFavoriteAutoSyncSetup();
  closeFavoriteAutoSyncConflict();
  setFavoriteAutoSyncPhase('off');
  try {
    if (persist) await storageSet({ [FAV_AUTO_SYNC_KEY]: false }, { throwOnError: true });
    if (notify) showToast('中意存档自动同步已关闭');
  } catch (error) {
    showToast('当前页已关闭同步，但开关状态保存失败；刷新后请再确认一次');
  }
}

async function markFavoriteAutoSyncReady(name, generation, message = '', syncedRevision = null, etag = '', acknowledgedSongs = null) {
  if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return false;
  await setActiveFavoriteArchiveName(name);
  if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return false;
  await persistFavoriteAutoSyncAck(name, acknowledgedSongs || state.favoritesMap);
  if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return false;
  closeFavoriteAutoSyncSetup();
  closeFavoriteAutoSyncConflict();
  if (syncedRevision !== null) {
    state.favAutoSyncAckRevision = syncedRevision;
    if (syncedRevision === state.favAutoSyncRevision) state.favAutoSyncPending = false;
  }
  state.favAutoSyncEtag = etag || '';
  state.favAutoSyncReady = true;
  setFavoriteAutoSyncPhase('ready');
  if (message) showToast(message);
  if (state.favAutoSyncPending) void runFavoriteAutoSyncLoop();
  return true;
}

async function reconcileFavoriteAutoSync(name, generation, { createIfMissing = true, announce = true } = {}) {
  if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
  if (state.favAutoSyncOperationController) state.favAutoSyncOperationController.abort();
  const controller = new AbortController();
  state.favAutoSyncOperationController = controller;
  setFavoriteAutoSyncPhase('connecting');
  try {
    const remote = await fetchFavoriteArchive(name, { signal: controller.signal });
    if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
    if (!remote.exists) {
      if (!createIfMissing) {
        openFavoriteAutoSyncSetup();
        setFavoriteAutoSyncSetupBusy(false, `没有找到线上存档「${name}」`, true);
        return;
      }
      const syncedRevision = state.favAutoSyncRevision;
      const snapshot = normalizeFavoriteMap(state.favoritesMap);
      setFavoriteAutoSyncPhase('syncing');
      const saved = await putFavoriteArchive(name, snapshot, { signal: controller.signal, expectedEtag: null });
      if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
      await markFavoriteAutoSyncReady(name, generation, announce ? `已新建并同步存档「${name}」` : '', syncedRevision, saved.etag, snapshot);
      return;
    }
    if (favoriteMapSignature(remote.songs) === favoriteMapSignature(state.favoritesMap)) {
      const syncedRevision = state.favAutoSyncRevision;
      await markFavoriteAutoSyncReady(name, generation, announce ? `存档「${name}」已同步` : '', syncedRevision, remote.etag, remote.songs);
      return;
    }
    openFavoriteAutoSyncConflict(name, remote.songs, generation, remote.etag);
  } catch (error) {
    if (error.name === 'AbortError' || !state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
    state.favAutoSyncReady = false;
    setFavoriteAutoSyncPhase('error', favoriteSyncErrorText(error));
    showToast(`自动同步连接失败：${favoriteSyncErrorText(error)}`);
  } finally {
    if (state.favAutoSyncOperationController === controller) state.favAutoSyncOperationController = null;
  }
}

async function enableFavoriteAutoSync({ persist = true, announce = true } = {}) {
  const generation = state.favAutoSyncGeneration + 1;
  state.favAutoSyncGeneration = generation;
  state.favAutoSyncEnabled = true;
  state.favAutoSyncReady = false;
  state.favAutoSyncEtag = '';
  state.favAutoSyncPending = favoriteMapSignature(state.favoritesMap) !== state.favAutoSyncAckSignature;
  abortFavoriteAutoSyncRequests();
  setFavoriteAutoSyncPhase('connecting');
  try {
    if (persist) await storageSet({ [FAV_AUTO_SYNC_KEY]: true }, { throwOnError: true });
  } catch (error) {
    state.favAutoSyncEnabled = false;
    state.favAutoSyncReady = false;
    setFavoriteAutoSyncPhase('off');
    showToast('自动同步开关保存失败，请检查浏览器存储权限');
    return;
  }
  if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
  const name = String(state.favCurrentNameValue || '').trim();
  if (!name) {
    openFavoriteAutoSyncSetup();
    return;
  }
  await reconcileFavoriteAutoSync(name, generation, { createIfMissing: true, announce });
}

async function handleFavoriteAutoSyncSetup(mode) {
  const checked = validateFavoriteArchiveName(dom.favAutoSyncSetupName.value);
  if (checked.error) {
    setFavoriteAutoSyncSetupBusy(false, checked.error, true);
    return;
  }
  const generation = state.favAutoSyncGeneration;
  if (!state.favAutoSyncEnabled) return;
  if (state.favAutoSyncOperationController) state.favAutoSyncOperationController.abort();
  const controller = new AbortController();
  state.favAutoSyncOperationController = controller;
  setFavoriteAutoSyncSetupBusy(true, mode === 'load' ? '正在读取线上存档…' : '正在检查存档名…');
  try {
    const remote = await fetchFavoriteArchive(checked.name, { signal: controller.signal });
    if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
    if (!remote.exists) {
      if (mode === 'load') {
        setFavoriteAutoSyncSetupBusy(false, `没有找到线上存档「${checked.name}」`, true);
        return;
      }
      const syncedRevision = state.favAutoSyncRevision;
      const snapshot = normalizeFavoriteMap(state.favoritesMap);
      setFavoriteAutoSyncSetupBusy(true, '正在新建并上传本地中意清单…');
      const saved = await putFavoriteArchive(checked.name, snapshot, { signal: controller.signal, expectedEtag: null });
      if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
      await markFavoriteAutoSyncReady(checked.name, generation, `已新建并开启「${checked.name}」自动同步`, syncedRevision, saved.etag, snapshot);
      return;
    }
    if (favoriteMapSignature(remote.songs) === favoriteMapSignature(state.favoritesMap)) {
      const syncedRevision = state.favAutoSyncRevision;
      await markFavoriteAutoSyncReady(checked.name, generation, `已开启「${checked.name}」自动同步`, syncedRevision, remote.etag, remote.songs);
      return;
    }
    openFavoriteAutoSyncConflict(checked.name, remote.songs, generation, remote.etag);
  } catch (error) {
    if (error.name === 'AbortError' || !state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return;
    setFavoriteAutoSyncSetupBusy(false, `连接失败：${favoriteSyncErrorText(error)}`, true);
  } finally {
    if (state.favAutoSyncOperationController === controller) state.favAutoSyncOperationController = null;
    if (dom.favAutoSyncSetupOverlay.classList.contains('show') && !dom.favAutoSyncSetupHint.classList.contains('error')) {
      setFavoriteAutoSyncSetupBusy(false, dom.favAutoSyncSetupHint.textContent || '');
    }
  }
}

async function resolveFavoriteAutoSyncConflict(choice) {
  const conflict = state.favAutoSyncConflict;
  if (!conflict || !state.favAutoSyncEnabled || conflict.generation !== state.favAutoSyncGeneration) return;
  if (choice === 'remote' && !conflict.remoteExists) return;
  let controller = null;
  const startedRevision = state.favAutoSyncRevision;
  let syncedRevision = startedRevision;
  let syncedEtag = conflict.remoteEtag || '';
  let acknowledgedSongs = normalizeFavoriteMap(conflict.remoteSongs);
  setFavoriteConflictBusy(true, choice === 'remote' ? '正在使用线上存档…' : '正在更新线上存档…');
  try {
    if (choice === 'remote') {
      controller = new AbortController();
      state.favAutoSyncOperationController = controller;
      const latest = await fetchFavoriteArchive(conflict.name, { signal: controller.signal });
      if (!state.favAutoSyncEnabled || conflict.generation !== state.favAutoSyncGeneration) return;
      if (startedRevision !== state.favAutoSyncRevision) {
        openFavoriteAutoSyncConflict(
          conflict.name,
          latest.songs,
          conflict.generation,
          latest.etag,
          latest.exists
        );
        showToast('选择期间本地中意清单有变化，请重新确认');
        return;
      }
      if (!latest.exists || latest.etag !== conflict.remoteEtag) {
        openFavoriteAutoSyncConflict(
          conflict.name,
          latest.songs,
          conflict.generation,
          latest.etag,
          latest.exists
        );
        showToast('线上存档刚有变化，请按最新内容重新选择');
        return;
      }
      state.favoritesMap = normalizeFavoriteMap(latest.songs);
      acknowledgedSongs = normalizeFavoriteMap(latest.songs);
      syncedEtag = latest.etag;
      syncedRevision = startedRevision;
      await saveFavorites({ autoSync: false });
      syncFavoriteViews();
      if (!state.favAutoSyncEnabled || conflict.generation !== state.favAutoSyncGeneration) return;
    } else {
      syncedRevision = state.favAutoSyncRevision;
      const snapshot = normalizeFavoriteMap(state.favoritesMap);
      acknowledgedSongs = snapshot;
      controller = new AbortController();
      state.favAutoSyncOperationController = controller;
      const saved = await putFavoriteArchive(conflict.name, snapshot, {
        signal: controller.signal,
        expectedEtag: conflict.remoteExists ? conflict.remoteEtag : null
      });
      if (!state.favAutoSyncEnabled || conflict.generation !== state.favAutoSyncGeneration) return;
      syncedEtag = saved.etag;
    }
    await markFavoriteAutoSyncReady(
      conflict.name,
      conflict.generation,
      choice === 'remote' ? `已使用线上存档「${conflict.name}」` : `已用本地内容更新存档「${conflict.name}」`,
      syncedRevision,
      syncedEtag,
      acknowledgedSongs
    );
  } catch (error) {
    if (error.name === 'AbortError' || !state.favAutoSyncEnabled || conflict.generation !== state.favAutoSyncGeneration) return;
    if (error.code === 'FAVORITE_ARCHIVE_CONFLICT') {
      try {
        setFavoriteConflictBusy(true, '线上存档又有更新，正在重新读取…');
        const latest = await fetchFavoriteArchive(conflict.name, { signal: controller ? controller.signal : undefined });
        if (!state.favAutoSyncEnabled || conflict.generation !== state.favAutoSyncGeneration) return;
        if (favoriteMapSignature(latest.songs) === favoriteMapSignature(state.favoritesMap) && latest.exists) {
          await markFavoriteAutoSyncReady(
            conflict.name,
            conflict.generation,
            `存档「${conflict.name}」已经同步到最新版本`,
            state.favAutoSyncRevision,
            latest.etag,
            latest.songs
          );
        } else {
          openFavoriteAutoSyncConflict(
            conflict.name,
            latest.songs,
            conflict.generation,
            latest.etag,
            latest.exists
          );
          showToast('线上存档刚有变化，请按最新内容重新选择');
        }
      } catch (refreshError) {
        if (refreshError.name !== 'AbortError' && state.favAutoSyncEnabled && conflict.generation === state.favAutoSyncGeneration) {
          setFavoriteConflictBusy(false, `重新读取失败：${favoriteSyncErrorText(refreshError)}`, true);
        }
      }
      return;
    }
    setFavoriteConflictBusy(false, `处理失败：${favoriteSyncErrorText(error)}`, true);
  } finally {
    if (controller && state.favAutoSyncOperationController === controller) state.favAutoSyncOperationController = null;
  }
}

async function retryFavoriteAutoSync() {
  if (!state.favAutoSyncEnabled) return;
  if (state.favAutoSyncReady && state.favCurrentNameValue) {
    state.favAutoSyncPending = true;
    await runFavoriteAutoSyncLoop();
    return;
  }
  const name = String(state.favCurrentNameValue || '').trim();
  if (!name) {
    openFavoriteAutoSyncSetup();
    return;
  }
  await reconcileFavoriteAutoSync(name, state.favAutoSyncGeneration, { createIfMissing: true, announce: true });
}

async function runFavoriteAutoSyncLoop() {
  if (!state.favAutoSyncEnabled || !state.favAutoSyncReady || !state.favAutoSyncPending) return false;
  if (state.favAutoSyncLoop) return state.favAutoSyncLoop;
  const generation = state.favAutoSyncGeneration;
  const loop = (async () => {
    while (state.favAutoSyncEnabled && state.favAutoSyncReady && state.favAutoSyncPending && generation === state.favAutoSyncGeneration) {
      state.favAutoSyncPending = false;
      const revision = state.favAutoSyncRevision;
      const name = String(state.favCurrentNameValue || '').trim();
      if (!name) {
        state.favAutoSyncReady = false;
        openFavoriteAutoSyncSetup();
        return false;
      }
      const snapshot = normalizeFavoriteMap(state.favoritesMap);
      const controller = new AbortController();
      state.favAutoSyncAbortController = controller;
      setFavoriteAutoSyncPhase('syncing');
      try {
        const saved = await putFavoriteArchive(name, snapshot, {
          signal: controller.signal,
          expectedEtag: state.favAutoSyncEtag || ''
        });
        if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return false;
        state.favAutoSyncEtag = saved.etag || '';
        state.favAutoSyncAckRevision = revision;
        await persistFavoriteAutoSyncAck(name, snapshot);
        if (!state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return false;
      } catch (error) {
        if (error.name === 'AbortError' || !state.favAutoSyncEnabled || generation !== state.favAutoSyncGeneration) return false;
        state.favAutoSyncPending = state.favAutoSyncRevision !== state.favAutoSyncAckRevision ||
          favoriteMapSignature(state.favoritesMap) !== state.favAutoSyncAckSignature;
        if (error.code === 'FAVORITE_ARCHIVE_CONFLICT') state.favAutoSyncReady = false;
        setFavoriteAutoSyncPhase('error', favoriteSyncErrorText(error));
        showToast(`中意存档同步失败：${favoriteSyncErrorText(error)}`);
        return false;
      } finally {
        if (state.favAutoSyncAbortController === controller) state.favAutoSyncAbortController = null;
      }
      if (revision !== state.favAutoSyncRevision) state.favAutoSyncPending = true;
    }
    if (state.favAutoSyncEnabled && state.favAutoSyncReady && generation === state.favAutoSyncGeneration) {
      setFavoriteAutoSyncPhase('ready');
    }
    return true;
  })();
  state.favAutoSyncLoop = loop;
  try {
    return await loop;
  } finally {
    if (state.favAutoSyncLoop === loop) state.favAutoSyncLoop = null;
    if (state.favAutoSyncEnabled && state.favAutoSyncReady && state.favAutoSyncPending && state.favAutoSyncPhase !== 'error') {
      queueMicrotask(() => { void runFavoriteAutoSyncLoop(); });
    }
  }
}

async function adoptManualFavoriteArchive(name, { syncedRevision = null, etag = '', acknowledgedSongs = null } = {}) {
  state.favAutoSyncGeneration += 1;
  const generation = state.favAutoSyncGeneration;
  abortFavoriteAutoSyncRequests();
  closeFavoriteAutoSyncSetup();
  closeFavoriteAutoSyncConflict();
  if (state.favAutoSyncEnabled) {
    state.favAutoSyncReady = false;
    setFavoriteAutoSyncPhase('connecting');
  }
  try {
    await setActiveFavoriteArchiveName(name);
    if (generation !== state.favAutoSyncGeneration) return;
    await persistFavoriteAutoSyncAck(name, acknowledgedSongs || state.favoritesMap);
    if (generation !== state.favAutoSyncGeneration) return;
  } catch (error) {
    if (state.favAutoSyncEnabled && generation === state.favAutoSyncGeneration) {
      setFavoriteAutoSyncPhase('error', favoriteSyncErrorText(error));
    }
    throw error;
  }
  if (syncedRevision !== null) state.favAutoSyncAckRevision = syncedRevision;
  state.favAutoSyncPending = syncedRevision !== null && syncedRevision !== state.favAutoSyncRevision;
  state.favAutoSyncEtag = etag || '';
  if (state.favAutoSyncEnabled) {
    state.favAutoSyncReady = true;
    setFavoriteAutoSyncPhase('ready');
    if (state.favAutoSyncPending) void runFavoriteAutoSyncLoop();
  } else {
    setFavoriteAutoSyncPhase('off');
  }
}

// ===== 中意清单 服务器存档（访客用清单名区分） =====

function setFavoriteArchiveButtonsDisabled(disabled) {
  [dom.refreshBtn, dom.favoritesRefreshBtn, dom.favoritesUploadBtn, dom.favoritesLoadBtn].forEach(button => {
    if (button) button.disabled = !!disabled;
  });
}

function beginFavoriteArchiveOperation() {
  if (state.favArchiveOperationController) state.favArchiveOperationController.abort();
  state.favArchiveOperationEpoch += 1;
  state.favArchiveOperationController = new AbortController();
  setFavoriteArchiveButtonsDisabled(true);
  return state.favArchiveOperationEpoch;
}

function favoriteArchiveOperationSignal(epoch) {
  return isCurrentFavoriteArchiveOperation(epoch) && state.favArchiveOperationController
    ? state.favArchiveOperationController.signal
    : undefined;
}

function waitForFavoriteAutoSyncLoop(epoch) {
  if (!state.favAutoSyncLoop) return Promise.resolve();
  const signal = favoriteArchiveOperationSignal(epoch);
  if (!signal) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
  return Promise.race([
    state.favAutoSyncLoop,
    new Promise((resolve, reject) => {
      if (signal.aborted) {
        reject(new DOMException('Cancelled', 'AbortError'));
        return;
      }
      signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
    })
  ]);
}

function isCurrentFavoriteArchiveOperation(epoch) {
  return epoch === state.favArchiveOperationEpoch;
}

function finishFavoriteArchiveOperation(epoch) {
  if (!isCurrentFavoriteArchiveOperation(epoch)) return;
  state.favArchiveOperationController = null;
  setFavoriteArchiveButtonsDisabled(false);
}

function cancelFavoriteArchiveOperation() {
  state.favArchiveOperationEpoch += 1;
  if (state.favArchiveOperationController) state.favArchiveOperationController.abort();
  state.favArchiveOperationController = null;
  setFavoriteArchiveButtonsDisabled(false);
  [dom.favUploadOk, dom.favUploadName, dom.favLoadOk, dom.favLoadName].forEach(element => {
    if (element) element.disabled = false;
  });
}

// 上传存档：打开弹窗输入清单名
function openFavUpload() {
  closeTimerPopover();
  const cur = (state.favCurrentNameValue || '').trim();
  dom.favUploadName.value = cur;
  dom.favUploadOverlay.classList.add('show');
  setTimeout(() => dom.favUploadName.focus(), 50);
}
function closeFavUpload() {
  dom.favUploadOverlay.classList.remove('show');
  dom.favUploadName.value = '';
}
// 把当前 favoritesMap 上传到服务器；先读取再询问，避免“询问前已经覆盖”。
async function submitFavUpload() {
  const checked = validateFavoriteArchiveName(dom.favUploadName.value);
  if (checked.error) { showToast(checked.error); return; }
  const operationEpoch = beginFavoriteArchiveOperation();
  [dom.favUploadOk, dom.favUploadName].forEach(element => { element.disabled = true; });
  try {
    await waitForFavoriteAutoSyncLoop(operationEpoch);
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    const syncedRevision = state.favAutoSyncRevision;
    const snapshot = normalizeFavoriteMap(state.favoritesMap);
    const remote = await fetchFavoriteArchive(checked.name, { signal: favoriteArchiveOperationSignal(operationEpoch) });
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    if (syncedRevision !== state.favAutoSyncRevision) {
      showToast('上传期间本地中意清单有变化，请再点一次上传');
      return;
    }
    const differs = remote.exists && favoriteMapSignature(remote.songs) !== favoriteMapSignature(snapshot);
    if (differs && !window.confirm(`服务器已有同名清单「${checked.name}」，是否用当前本地内容覆盖？`)) return;
    let etag = remote.etag;
    if (!remote.exists || differs) {
      const saved = await putFavoriteArchive(checked.name, snapshot, {
        expectedEtag: remote.exists ? remote.etag : null,
        signal: favoriteArchiveOperationSignal(operationEpoch)
      });
      etag = saved.etag;
    }
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    await adoptManualFavoriteArchive(checked.name, { syncedRevision, etag, acknowledgedSongs: snapshot });
    closeFavUpload();
    showToast(remote.exists && !differs ? `存档「${checked.name}」内容已经一致` : `已上传清单「${checked.name}」`);
  } catch (error) {
    if (error.name !== 'AbortError') showToast(`上传失败：${favoriteSyncErrorText(error)}`);
  } finally {
    [dom.favUploadOk, dom.favUploadName].forEach(element => { element.disabled = false; });
    finishFavoriteArchiveOperation(operationEpoch);
  }
}

// 导入存档：打开弹窗输入清单名
function openFavLoad() {
  closeTimerPopover();
  dom.favLoadName.value = (state.favCurrentNameValue || '').trim();
  dom.favLoadOverlay.classList.add('show');
  setTimeout(() => dom.favLoadName.focus(), 50);
}
function closeFavLoad() {
  dom.favLoadOverlay.classList.remove('show');
  dom.favLoadName.value = '';
}
// 从服务器拉取清单并导入（这是显式操作，因此直接以线上内容覆盖本地）。
async function submitFavLoad() {
  const checked = validateFavoriteArchiveName(dom.favLoadName.value);
  if (checked.error) { showToast(checked.error); return; }
  const operationEpoch = beginFavoriteArchiveOperation();
  [dom.favLoadOk, dom.favLoadName].forEach(element => { element.disabled = true; });
  try {
    await waitForFavoriteAutoSyncLoop(operationEpoch);
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    const startedRevision = state.favAutoSyncRevision;
    const startedGeneration = state.favAutoSyncGeneration;
    const remote = await fetchFavoriteArchive(checked.name, { signal: favoriteArchiveOperationSignal(operationEpoch) });
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    if (startedGeneration !== state.favAutoSyncGeneration) return;
    if (!remote.exists) {
      showToast(`没有找到清单「${checked.name}」`);
      return;
    }
    if (startedRevision !== state.favAutoSyncRevision) {
      showToast('读取期间本地中意清单有变化，已保留本地，请重试');
      return;
    }
    if (state.favAutoSyncEnabled && checked.name === state.favCurrentNameValue && hasUnsyncedFavoriteChanges()) {
      closeFavLoad();
      openFavoriteAutoSyncConflict(checked.name, remote.songs, startedGeneration, remote.etag, true);
      return;
    }
    state.favoritesMap = normalizeFavoriteMap(remote.songs);
    await saveFavorites({ autoSync: false });
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    syncFavoriteViews();
    await adoptManualFavoriteArchive(checked.name, { syncedRevision: startedRevision, etag: remote.etag, acknowledgedSongs: remote.songs });
    closeFavLoad();
    showToast(`已导入清单「${checked.name}」，共 ${state.favoriteList.length} 首`);
  } catch (error) {
    if (error.name !== 'AbortError') showToast(`拉取失败：${favoriteSyncErrorText(error)}`);
  } finally {
    [dom.favLoadOk, dom.favLoadName].forEach(element => { element.disabled = false; });
    finishFavoriteArchiveOperation(operationEpoch);
  }
}

// 刷新清单：按当前清单名从服务器拉取。
async function refreshFavoritesFromServer() {
  const name = String(state.favCurrentNameValue || '').trim();
  if (!name) { showToast('还没有当前清单名，先上传或导入一个存档'); return; }
  const operationEpoch = beginFavoriteArchiveOperation();
  try {
    await waitForFavoriteAutoSyncLoop(operationEpoch);
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    const startedRevision = state.favAutoSyncRevision;
    const startedGeneration = state.favAutoSyncGeneration;
    const remote = await fetchFavoriteArchive(name, { signal: favoriteArchiveOperationSignal(operationEpoch) });
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    if (startedGeneration !== state.favAutoSyncGeneration) return;
    if (startedRevision !== state.favAutoSyncRevision) {
      showToast('刷新期间本地中意清单有变化，已保留本地，请重试');
      return;
    }
    if (!remote.exists) {
      if (state.favAutoSyncEnabled) {
        openFavoriteAutoSyncConflict(name, {}, startedGeneration, '', false);
      }
      showToast(`服务器没有清单「${name}」`);
      return;
    }
    if (state.favAutoSyncEnabled &&
        favoriteMapSignature(remote.songs) !== favoriteMapSignature(state.favoritesMap)) {
      openFavoriteAutoSyncConflict(name, remote.songs, startedGeneration, remote.etag, true);
      return;
    }
    state.favoritesMap = normalizeFavoriteMap(remote.songs);
    await saveFavorites({ autoSync: false });
    if (!isCurrentFavoriteArchiveOperation(operationEpoch)) return;
    syncFavoriteViews();
    await adoptManualFavoriteArchive(name, { syncedRevision: startedRevision, etag: remote.etag, acknowledgedSongs: remote.songs });
    showToast(`已刷新清单「${name}」`);
  } catch (error) {
    if (error.name !== 'AbortError') showToast(`刷新失败：${favoriteSyncErrorText(error)}`);
  } finally {
    finishFavoriteArchiveOperation(operationEpoch);
  }
}

// ===== 中意清单 本地 TXT 导入/导出 =====

// 下载存档：把当前中意清单导出为 TXT 文件
function exportFavoritesToFile() {
  if (!state.favoriteList.length) {
    showToast('中意清单还是空的');
    return;
  }
  const lines = ['歌名\t歌手\t次数\t最近演唱日期'];
  state.favoriteList.forEach(song => {
    let artist = song.artist || '';
    if (song.feat_artist) artist = artist ? `${artist} feat. ${song.feat_artist}` : `feat. ${song.feat_artist}`;
    lines.push([
      song.display_song_name || song.song_name || '',
      artist,
      song.sing_count || 0,
      song.last_sing_at || ''
    ].join('\t'));
  });
  const text = '\uFEFF' + lines.join('\r\n'); // BOM 便于 Excel 打开
  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const fileName = `小松绿歌单-中意 ${now.getFullYear()}.${pad(now.getMonth()+1)}.${pad(now.getDate())}.txt`;
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已下载存档：${fileName}`);
}

// 导入本地存档：弹出文件选择，读取 TXT 并导入
function handleFavoritesFileImport() {
  const file = dom.favoritesImportFileInput.files && dom.favoritesImportFileInput.files[0];
  dom.favoritesImportFileInput.value = ''; // 允许重复选同一文件
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    importFavoritesFromTxt(String(reader.result || ''));
  };
  reader.onerror = () => showToast('读取存档文件失败');
  reader.readAsText(file, 'utf-8');
}

// 解析 TXT 存档文本并导入中意清单（歌名\t歌手\t次数\t日期，每行一首）
async function importFavoritesFromTxt(rawText) {
  const lines = String(rawText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) { showToast('文件里没有内容'); return; }
  let matched = 0, manual = 0;
  lines.forEach(line => {
    const parts = line.split('\t').map(x => x.trim());
    const first = parts[0] || '';
    if (!first || first === '歌名') return; // 跳过表头
    const artist = parts[1] || '';
    const found = findSongForImportedLine(first, artist);
    if (found) {
      writeFavoriteForSong(found);
      matched += 1;
      return;
    }
    const key = getFavoriteImportKey(first, artist);
    state.favoritesMap[key] = {
      key, song_id: null, row_key: first, song_name: first,
      display_song_name: first, artist, artist_search: '',
      feat_artist: '', sing_count: 0, last_sing_at: '',
      status_labels: '', language: '', display_version: '',
      tone: '', remark: '', type: '', identification: '',
      importedManual: true
    };
    manual += 1;
  });
  await saveFavorites();
  syncFavoriteViews();
  showToast(`导入完成：匹配 ${matched} 首，手动保留 ${manual} 首`);
}

// 语言 全选 = 选中当前全部语言（再点单项仅排除该语言）；全不选 = 不过滤
function setLanguageChipsAll(all) {
  state.songFilters.languages = all ? getAllLanguageTags() : [];
  renderLanguageChips();
  applySongFilters();
}

// 预设按钮高亮：与当前次数/天数输入一致
function syncPresetButtons() {
  dom.countPresetRow.querySelectorAll('.preset-btn').forEach(btn => {
    const min = btn.dataset.countMin === '' ? null : Number(btn.dataset.countMin);
    const max = btn.dataset.countMax === '' ? null : Number(btn.dataset.countMax);
    btn.classList.toggle('active', min === state.songFilters.countMin && max === state.songFilters.countMax);
  });
  dom.daysPresetRow.querySelectorAll('.preset-btn').forEach(btn => {
    const min = btn.dataset.daysMin === '' ? null : Number(btn.dataset.daysMin);
    const max = btn.dataset.daysMax === '' ? null : Number(btn.dataset.daysMax);
    btn.classList.toggle('active', min === state.songFilters.daysMin && max === state.songFilters.daysMax);
  });
}

async function fetchHistoryMeta(room, forceRefresh = false) {
  if (room.placeholder || !room.supportsHistory || (!room.historyPageUrl && !room.historyDataUrl)) {
    state.historyMeta = { dateTree: {}, latest: null };
    return state.historyMeta;
  }

  const keys = getStorageKeys(state.currentRoomKey);
  if (!forceRefresh) {
    const cached = await storageGet([keys.historyCache, keys.historyCacheTime]);
    if (cached[keys.historyCache] && cached[keys.historyCacheTime] && Date.now() - cached[keys.historyCacheTime] < HISTORY_CACHE_TTL) {
      state.historyMeta = cached[keys.historyCache];
      return state.historyMeta;
    }
  }

  let meta;
  if (room.sourceType === 'local-json' && room.historyDataUrl) {
    meta = await fetchLocalJson(room.historyDataUrl);
    meta.latest = meta.latest || findLatestDateFromTree(meta.dateTree || {});
  }

  await storageSet({
    [keys.historyCache]: meta,
    [keys.historyCacheTime]: Date.now()
  });
  state.historyMeta = meta;
  return meta;
}

function findLatestDateFromTree(dateTree) {
  const years = Object.keys(dateTree || {}).sort((a, b) => Number(b) - Number(a));
  for (const year of years) {
    const months = Object.keys(dateTree[year] || {}).sort((a, b) => Number(b) - Number(a));
    for (const month of months) {
      const days = Object.keys(dateTree[year][month] || {}).sort((a, b) => Number(b) - Number(a));
      if (days.length) return { year, month, day: days[0] };
    }
  }
  return null;
}

function fillHistoryDateSelectors() {
  const meta = state.historyMeta;
  const dateTree = (meta && meta.dateTree) || {};
  const years = Object.keys(dateTree).sort((a, b) => Number(b) - Number(a));
  dom.historyYearSelect.innerHTML = years.map(year => `<option value="${escHtml(year)}">${escHtml(year)} 年</option>`).join('');

  if (!years.length) {
    dom.historyMonthSelect.innerHTML = '';
    dom.historyDaySelect.innerHTML = '';
    return;
  }

  const current = state.historySelectedDate || meta.latest || { year: years[0] };
  dom.historyYearSelect.value = current.year;
  if (!dom.historyYearSelect.value && years.length) dom.historyYearSelect.value = years[0];
  fillHistoryMonthSelector();
  dom.historyMonthSelect.value = current.month;
  if (!dom.historyMonthSelect.value && dom.historyMonthSelect.options.length) {
    dom.historyMonthSelect.value = dom.historyMonthSelect.options[0].value;
  }
  fillHistoryDaySelector();
  dom.historyDaySelect.value = current.day;
  if (!dom.historyDaySelect.value && dom.historyDaySelect.options.length) {
    dom.historyDaySelect.value = dom.historyDaySelect.options[0].value;
  }
}

function fillHistoryMonthSelector() {
  const year = dom.historyYearSelect.value;
  const dateTree = (state.historyMeta && state.historyMeta.dateTree) || {};
  const months = Object.keys((dateTree[year] || {})).sort((a, b) => Number(b) - Number(a));
  dom.historyMonthSelect.innerHTML = months.map(month => `<option value="${escHtml(month)}">${escHtml(month)} 月</option>`).join('');
}

function fillHistoryDaySelector() {
  const year = dom.historyYearSelect.value;
  const month = dom.historyMonthSelect.value;
  const dateTree = (state.historyMeta && state.historyMeta.dateTree) || {};
  const days = Object.keys((((dateTree[year] || {})[month]) || {})).sort((a, b) => Number(b) - Number(a));
  dom.historyDaySelect.innerHTML = days.map(day => `<option value="${escHtml(day)}">${escHtml(day)} 日</option>`).join('');
}

async function loadHistory(forceRefreshMeta = false) {
  const room = state.currentRoom;
  if (room.placeholder || !room.supportsHistory) {
    dom.historyMetaText.textContent = '历史数据暂不可用。';
    dom.historyListWrap.innerHTML = `
      <div class="card empty-card">
        <div class="empty-title">历史页面暂时不可用</div>
        <div>暂时还没有历史歌单数据。</div>
      </div>
    `;
    return;
  }

  try {
    const meta = await fetchHistoryMeta(room, forceRefreshMeta);
    if (!meta || !meta.latest) {
      dom.historyMetaText.textContent = '没有可用的历史日期。';
      dom.historyListWrap.innerHTML = `
        <div class="card empty-card">
          <div class="empty-title">还没有历史数据</div>
          <div>这个房间暂时没有读到历史每日歌曲记录。</div>
        </div>
      `;
      return;
    }

    if (!state.historySelectedDate) state.historySelectedDate = meta.latest;
    fillHistoryDateSelectors();
    await loadHistoryPage(1);
  } catch (error) {
    console.error('[歌单网页] 加载历史元数据失败:', error);
    dom.historyMetaText.textContent = `历史数据加载失败：${error.message}`;
    dom.historyListWrap.innerHTML = `
      <div class="card empty-card">
        <div class="empty-title">历史数据加载失败</div>
        <div>${escHtml(error.message)}</div>
      </div>
    `;
  }
}

let historyPageLoadToken = 0;

async function loadHistoryPage(page = 1) {
  const room = state.currentRoom;
  if (room.placeholder || (!room.historyPageUrl && !room.historyDataUrl)) return;
  const year = dom.historyYearSelect.value;
  const month = dom.historyMonthSelect.value;
  const day = dom.historyDaySelect.value;
  if (!year || !month || !day) return;

  const token = ++historyPageLoadToken;
  state.isHistoryLoading = true;
  state.historySelectedDate = { year, month, day };
  dom.historyMetaText.textContent = `正在读取 ${year}-${month}-${day} 的历史记录…`;
  dom.historyListWrap.innerHTML = `
    <div class="card empty-card">
      <div class="empty-title">历史加载中…</div>
      <div>等一下，我在翻歌单档案。</div>
    </div>
  `;

  try {
    let parsed;
    if (room.sourceType === 'local-json' && room.historyDataUrl) {
      const payload = state.historyMeta && state.historyMeta.byDate ? state.historyMeta : await fetchLocalJson(room.historyDataUrl);
      if (token !== historyPageLoadToken) return;
      const dateKey = `${year}-${month}-${day}`;
      const entries = Array.isArray(payload.byDate && payload.byDate[dateKey]) ? payload.byDate[dateKey].map(mapLocalHistoryEntry) : [];
      parsed = paginateLocalHistory(entries, page, room.historyPageSize || 30);
    }

    if (token !== historyPageLoadToken) return;
    state.historyEntries = parsed.entries;
    state.historyPage = parsed.page;
    state.historyTotalPages = parsed.totalPages;
    renderHistoryEntries();
    const totalCount = room.sourceType === 'local-json' && state.historyMeta && state.historyMeta.byDate
      ? ((state.historyMeta.byDate[`${year}-${month}-${day}`] || []).length)
      : parsed.entries.length;
    dom.historyMetaText.textContent = `${year}-${month}-${day} · 第 ${state.historyPage} / ${state.historyTotalPages} 页 · 共 ${totalCount} 条`;
    syncHistoryPager();
  } catch (error) {
    if (token !== historyPageLoadToken) return;
    console.error('[歌单网页] 加载历史列表失败:', error);
    dom.historyMetaText.textContent = `历史记录加载失败：${error.message}`;
    dom.historyListWrap.innerHTML = `
      <div class="card empty-card">
        <div class="empty-title">历史记录加载失败</div>
        <div>${escHtml(error.message)}</div>
      </div>
    `;
  } finally {
    if (token === historyPageLoadToken) state.isHistoryLoading = false;
  }
}

function renderHistoryEntries() {
  if (!state.historyEntries.length) {
    dom.historyListWrap.innerHTML = `
      <div class="card empty-card">
        <div class="empty-title">这一天没有记录</div>
        <div>可以换个日期看看，也许那天刚好没有唱歌。</div>
      </div>
    `;
    return;
  }

  dom.historyListWrap.innerHTML = state.historyEntries.map((entry, index) => {
    const safeReplayUrl = safeHttpUrl(entry.replay_url);
    return `
    <div class="history-item" data-history-index="${index}">
      <div class="history-top">
        <div class="history-main">
          <div class="history-name">${escHtml(entry.song_name)}</div>
          <div class="history-sub">演唱时间：${escHtml(entry.sing_time || '未记录')}${entry.artist ? ` · ${escHtml(entry.artist)}` : ''}</div>
        </div>
        ${entry.song_name ? `<button class="tool-btn" data-history-copy="${index}">复制歌名</button>` : ''}
      </div>
      ${entry.replay_title || safeReplayUrl ? `<div class="history-sub" style="margin-top:8px;">回放：${safeReplayUrl ? `<a href="${escHtml(safeReplayUrl)}" target="_blank" rel="noreferrer">${escHtml(entry.replay_title || '打开回放')}</a>` : escHtml(entry.replay_title)}</div>` : ''}
    </div>
  `;
  }).join('');
}

function syncHistoryPager() {
  dom.historyPageInfo.textContent = `第 ${state.historyPage} / ${state.historyTotalPages} 页`;
  dom.historyPrevBtn.disabled = state.historyPage <= 1;
  dom.historyNextBtn.disabled = state.historyPage >= state.historyTotalPages;
}

let detailLoadToken = 0;

async function loadSongDetail(songName, displayLabel, singCount) {
  if (!songName) return;
  closeTimerPopover();
  const token = ++detailLoadToken;
  dom.detailTitle.textContent = displayLabel || songName;
  dom.detailSub.textContent = singCount != null ? `总演唱 ${singCount} 次` : '正在加载详情…';
  dom.detailBody.innerHTML = '<div class="muted">正在加载演唱详情…</div>';
  dom.detailOverlay.classList.add('show');
  dom.detailModal.classList.add('show');

  const cacheKey = `${state.currentRoomKey}:${songName}`;
  if (state.detailsCache[cacheKey]) {
    renderSongDetail(state.detailsCache[cacheKey]);
    return;
  }

  try {
    let parsed;
    if (state.currentRoom.sourceType === 'local-json' && state.currentRoom.detailDataUrl) {
      const detailsPayload = state.detailsCache[`__details_file__:${state.currentRoomKey}`] || await fetchLocalJson(state.currentRoom.detailDataUrl);
      if (token !== detailLoadToken || !dom.detailModal.classList.contains('show')) return;
      state.detailsCache[`__details_file__:${state.currentRoomKey}`] = detailsPayload;
      const bySongKey = detailsPayload.bySongKey || {};
      const match = Object.values(bySongKey).find(item => {
        return item && [item.row_key, item.song_name, item.display_song_name].filter(Boolean).includes(songName);
      });
      parsed = match ? {
        display_song_name: match.display_song_name || match.song_name || songName,
        total_count: match.total_count,
        cut_link: getSongCutUrl(match.cut_link),
        entries: Array.isArray(match.entries) ? match.entries.map(entry => ({
          ...entry,
          cut_link: getSongCutUrl(entry.cut_link)
        })) : []
      } : { display_song_name: displayLabel || songName, total_count: singCount || 0, cut_link: '', entries: [] };
    }
    state.detailsCache[cacheKey] = parsed;
    if (token !== detailLoadToken || !dom.detailModal.classList.contains('show')) return;
    renderSongDetail(parsed);
  } catch (error) {
    if (token !== detailLoadToken || !dom.detailModal.classList.contains('show')) return;
    console.error('[歌单网页] 详情加载失败:', error);
    dom.detailBody.innerHTML = `<div class="muted">加载失败：${escHtml(error.message)}</div>`;
  }
}

function renderSongDetail(detail) {
  if (detail.display_song_name) dom.detailTitle.textContent = detail.display_song_name;
  if (detail.total_count != null) dom.detailSub.textContent = `总演唱 ${detail.total_count} 次`;
  const primaryCutUrl = getSongCutUrl(detail.cut_link);
  if (!detail.entries.length) {
    dom.detailBody.innerHTML = '<div class="muted">没有找到对应的演唱记录。</div>';
    return;
  }
  const rows = detail.entries.map(item => {
    const visibleStatus = getVisibleStatusText(item.status) || '—';
    return `
    <tr>
      <td>${escHtml(item.date || '—')}</td>
      <td>${escHtml(item.time || '—')}</td>
      <td>${escHtml(visibleStatus)}</td>
    </tr>
  `;
  }).join('');
  const replayExtra = detail.entries.some(item => item.replay_title || safeHttpUrl(item.replay_url))
    ? `<div style="margin-top:10px; font-size:12px; color:#6271a8; line-height:1.7;">${detail.entries.map(item => {
        const safeReplayUrl = safeHttpUrl(item.replay_url);
        if (!item.replay_title && !safeReplayUrl) return '';
        const label = escHtml(item.date || '未标日期');
        const text = escHtml(item.replay_title || '打开回放');
        return safeReplayUrl
          ? `<div>${label}：<a href="${escHtml(safeReplayUrl)}" target="_blank" rel="noreferrer">${text}</a></div>`
          : `<div>${label}：${text}</div>`;
      }).filter(Boolean).join('')}</div>`
    : '';
  const clipExtra = primaryCutUrl || detail.entries.some(item => item.cut_link)
    ? `<div style="margin-top:10px; font-size:12px; color:#6271a8; line-height:1.7;">${[
        primaryCutUrl ? `<div>歌曲歌切：<a href="${escHtml(primaryCutUrl)}" target="_blank" rel="noreferrer">打开对应视频</a></div>` : '',
        ...detail.entries.map(item => {
          const entryCutUrl = getSongCutUrl(item.cut_link);
          if (!entryCutUrl || entryCutUrl === primaryCutUrl) return '';
          const label = escHtml(item.date || '未标日期');
          return `<div>${label}：<a href="${escHtml(entryCutUrl)}" target="_blank" rel="noreferrer">打开该次歌切</a></div>`;
        }).filter(Boolean)
      ].join('')}</div>`
    : '';
  dom.detailBody.innerHTML = `
    <table>
      <thead>
        <tr><th>演唱日期</th><th>演唱时间</th><th>状态</th></tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    ${clipExtra}
    ${replayExtra}
  `;
}

function closeDetailModal() {
  detailLoadToken += 1;
  dom.detailOverlay.classList.remove('show');
  dom.detailModal.classList.remove('show');
}

function syncFilterInputs() {
  dom.sortFieldSelect.value = state.songFilters.sortField;
  dom.sortDirSelect.value = state.songFilters.sortDir;
}

function parseNullableNumber(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function applyFilterInputs() {
  state.songFilters.sortField = dom.sortFieldSelect.value;
  state.songFilters.sortDir = dom.sortDirSelect.value;
  syncPresetButtons();
  applySongFilters();
}

function resetSongFilters() {
  state.songFilters = {
    query: '',
    countMin: null,
    countMax: null,
    daysMin: null,
    daysMax: null,
    languages: [],
    tags: [],
    derivativeOnly: false,
    sortField: 'last_sing_at',
    sortDir: 'desc'
  };
  state.favoritesOnly = false;
  syncDerivativeOnlyButton();
  if (dom.favoritesOnlyBtn) dom.favoritesOnlyBtn.classList.remove('active');
  state.searchMode = 'mixed';
  dom.searchInput.value = '';
  syncSearchModeButtons();
  syncFilterInputs();
  syncPresetButtons();
  renderLanguageChips();
  renderTagChips();
  syncClearButton();
  applySongFilters();
}

function syncSearchModeButtons() {
  document.querySelectorAll('.search-mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === state.searchMode);
  });
}

function syncClearButton() {
  dom.clearSearchBtn.classList.toggle('show', !!dom.searchInput.value);
}

async function initRoom(forceRefreshSongs = false) {
  const roomKey = 'xiaosonglu';
  state.currentRoomKey = roomKey;
  state.currentRoom = getRoomConfig(roomKey);
  state.settings.lastRoomKey = roomKey;
  await saveGlobalSettings();

  renderRoomContextSummary();
  state.allSongs = [];
  state.filteredSongs = [];
  state.favoritesMap = {};
  state.favoriteList = [];
  state.songDataUpdatedAt = null;
  state.songDataFromCache = false;
  state.historyEntries = [];
  state.historyMeta = null;
  state.historySelectedDate = null;
  state.historyPage = 1;
  state.historyTotalPages = 1;
  deselectSong(true);
  state.detailsCache = {};
  renderSongs();
  renderFavorites();

  // 并行加载：收藏 / 歌曲 / 历史（手动刷新时同步刷新历史与音频索引）互不依赖，一起拉取缩短等待
  const tasks = [
    loadFavorites(),
    loadSongData(forceRefreshSongs),
    loadHistory(forceRefreshSongs)
  ];
  if (forceRefreshSongs) tasks.push(loadAudioIndex());
  const [favResult] = await Promise.all(tasks);
  void favResult;
  renderLanguageChips();
  renderTagChips();
  syncFilterInputs();
  syncPresetButtons();
  applySongFilters();
  if (state.favAutoSyncEnabled) await enableFavoriteAutoSync({ persist: false, announce: false });
}

function bindDom() {
  [
    'refreshBtn','headerStatus','roomSubtitle','headerFavAutoSyncControl','headerFavAutoSyncToggle','searchInput','clearSearchBtn','toggleFilterBtn','favoritesOnlyBtn',
    'activeFiltersBar','activeChipsList','clearAllFilterBtn','filterDrawerBackdrop','closeFilterDrawerBtn','confirmFilterDrawerBtn',
    'songMetaText','songListWrap','filterCard','sortFieldSelect','sortDirSelect',
    'languageChips','tagChips','langAllBtn','langNoneBtn','tagAllBtn','tagNoneBtn','countPresetRow','daysPresetRow','resetFiltersBtn','derivativeOnlyBtn','actionPanel','selectedSongName','selectedSongCutWrap',
    'copySongBtn','copyOrderTextBtn','clearSelectionBtn','historyYearSelect','historyMonthSelect',
    'historyDaySelect','historyPrevBtn','historyNextBtn','historyPageInfo','historyMetaText','historyListWrap','favoritesRefreshBtn',
    'favoritesUploadBtn','favUploadOverlay','favUploadName','favUploadCancel','favUploadOk',
    'favoritesLoadBtn','favLoadOverlay','favLoadName','favLoadCancel','favLoadOk',
    'favCurrentName','favAutoSyncToggle','favAutoSyncStatus','favAutoSyncRetry',
    'favAutoSyncSetupOverlay','favAutoSyncSetupName','favAutoSyncSetupHint','favAutoSyncSetupCancel','favAutoSyncSetupLoad','favAutoSyncSetupCreate',
    'favAutoSyncConflictOverlay','favAutoSyncConflictText','favAutoSyncConflictHint','favAutoSyncConflictCancel','favAutoSyncUseRemote','favAutoSyncKeepLocal',
    'thanksBtn','thanksOverlay','thanksCloseBtn',
    'favoritesExportFileBtn','favoritesImportFileBtn','favoritesImportFileInput',
    'favoritesClearBtn','favoritesMetaText','favoritesCountText','favoritesListWrap',
    'detailOverlay','detailModal','detailTitle','detailSub','detailBody','detailCloseBtn','toast','backTopBtn',
    'playerBar','playerPrevBtn','playerToggleBtn','playerNextBtn','playerSongName','playerSongArtist','playerSeek','playerTimeCur','playerTimeDur','playerShuffleBtn','playerFavBtn','playerVolume','playAllBtn','playShuffleBtn',
    'playerTimerWrap','playerTimerBtn','playerTimerPopover','playerTimerPopTitle','timerValH','timerValM','timerCancelBtn','timerStartBtn',
    'playlistPanel','playlistCountText','playlistClearBtn','playlistCloseBtn','playlistListWrap',
    'songlistPanel','songlistNewBtn','songlistBodyWrap','songlistToggleBtn','songlistCloseBtn',
    'songlistDialogOverlay','songlistNewName','songlistDialogCancel','songlistDialogOk',
    'songlistPickerOverlay','pickerSongName','pickerBody','pickerCloseBtn',
    'mobileFabs','songlistFab','playlistFab','mobileTimerFab'
  ].forEach(id => dom[id] = $(id));
}

async function handleSongListClick(event) {
  const target = event && event.target;
  if (!target || typeof target.closest !== 'function') return;

  const emptyResetBtn = target.closest('[data-empty-reset-filters]');
  if (emptyResetBtn) {
    if (typeof resetSongFilters === 'function') resetSongFilters();
    return;
  }

  const songlistPickBtn = target.closest('[data-songlist-pick]');
  if (songlistPickBtn) {
    const song = state.filteredSongs.find(item => item.song_id === Number(songlistPickBtn.dataset.songlistPick));
    if (song) openSonglistPicker(song);
    return;
  }

  // 「下一首播放」：只把歌插进播放列表的下一位，不改变当前正在播放的曲目。
  const playNextBtn = target.closest('[data-play-next]');
  if (playNextBtn) {
    const song = state.filteredSongs.find(item => String(item.song_id) === String(playNextBtn.dataset.playNext));
    if (song && playNextInPlaylist(song)) {
      playNextBtn.classList.add('anim-pop');
      setTimeout(() => playNextBtn.classList.remove('anim-pop'), 450);
    }
    return;
  }

  const playTarget = target.closest('[data-play-song]');
  const nestedInteractive = target.closest('button, a, input, select, textarea, [role="button"]');
  if (playTarget && (!nestedInteractive || nestedInteractive === playTarget)) {
    const song = state.filteredSongs.find(item => item.song_id === Number(playTarget.dataset.playSong));
    if (song) toggleSongPlayback(song);
    return;
  }

  const favoriteBtn = target.closest('[data-favorite-key]');
  if (favoriteBtn) {
    favoriteBtn.classList.add('anim-pop');
    setTimeout(() => favoriteBtn.classList.remove('anim-pop'), 450);
    const songEl = favoriteBtn.closest('.song-item');
    const songId = Number(songEl && songEl.dataset.songId);
    const song = state.filteredSongs.find(item => item.song_id === songId);
    if (song) await toggleFavoriteBySong(song);
    return;
  }

  const detailBtn = target.closest('[data-detail-song]');
  if (detailBtn) {
    await loadSongDetail(detailBtn.dataset.detailSong, detailBtn.dataset.detailLabel, detailBtn.dataset.detailCount);
    return;
  }

  if (target.closest('[data-djxsl-link]')) {
    if (typeof pauseAudioPlayback === 'function' && typeof player !== 'undefined' && player && player.playing) {
      pauseAudioPlayback();
    }
    return;
  }

  if (target.closest('[data-song-cut-link]')) return;

  // 未知的交互控件不应冒泡成整张卡片的播放操作。
  if (nestedInteractive) return;

  const songEl = target.closest('.song-item');
  if (!songEl) return;
  const song = state.filteredSongs.find(item => item.song_id === Number(songEl.dataset.songId));
  if (!song) return;
  // 手机版/粗指针设备点击卡片 = 播放或暂停；桌面端保留点击复制点歌文本的原行为。
  if (usesTapToPlaySongCards()) toggleSongPlayback(song);
  else await copyOrderTextOf(song, true);
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(item => {
        item.classList.remove('active');
        item.setAttribute('aria-selected', 'false');
      });
      document.querySelectorAll('.tab-panel').forEach(panel => panel.classList.remove('active'));
      btn.classList.add('active');
      btn.setAttribute('aria-selected', 'true');
      $(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  dom.refreshBtn.addEventListener('click', async () => {
    const operationEpoch = beginFavoriteArchiveOperation();
    state.favAutoSyncGeneration += 1;
    state.favAutoSyncReady = false;
    abortFavoriteAutoSyncRequests();
    try {
      await initRoom(true);
      if (isCurrentFavoriteArchiveOperation(operationEpoch)) showToast('已经重新刷新歌单数据');
    } catch (error) {
      if (isCurrentFavoriteArchiveOperation(operationEpoch)) showToast(`刷新失败：${error.message || '请稍后重试'}`);
    } finally {
      finishFavoriteArchiveOperation(operationEpoch);
    }
  });

  document.querySelectorAll('.search-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      state.searchMode = btn.dataset.mode;
      syncSearchModeButtons();
      applySongFilters();
    });
  });

  dom.searchInput.addEventListener('input', () => {
    loadPinyinPro(); // 首次输入时懒加载拼音检索库（首页不加载，省 315KB）
    syncClearButton();
    applySongFilters();
  });

  dom.clearSearchBtn.addEventListener('click', () => {
    dom.searchInput.value = '';
    syncClearButton();
    applySongFilters();
    dom.searchInput.focus();
  });

  let filterDrawerScrollY = 0;

  function lockFilterDrawerScroll() {
    filterDrawerScrollY = window.scrollY || document.documentElement.scrollTop || 0;
    document.documentElement.classList.add('filter-drawer-open');
    document.body.classList.add('filter-drawer-open');
    // 手机浏览器需要固定 body 才能彻底阻止遮罩后的列表滚动穿透。
    if (isCompactMobileViewport()) {
      document.body.style.top = `-${filterDrawerScrollY}px`;
    }
  }

  function unlockFilterDrawerScroll() {
    document.documentElement.classList.remove('filter-drawer-open');
    document.body.classList.remove('filter-drawer-open');
    document.body.style.top = '';
    window.scrollTo(0, filterDrawerScrollY);
  }

  function openFilterDrawer() {
    closeTimerPopover();
    state.filtersVisible = true;
    lockFilterDrawerScroll();
    dom.filterCard.style.display = 'flex';
    if (isCompactMobileViewport()) {
      dom.filterCard.classList.add('open');
      if (dom.filterDrawerBackdrop) dom.filterDrawerBackdrop.classList.add('show');
    } else {
      requestAnimationFrame(() => {
        dom.filterCard.classList.add('open');
        if (dom.filterDrawerBackdrop) dom.filterDrawerBackdrop.classList.add('show');
      });
    }
    syncFilterSummary();
  }

  function closeFilterDrawer() {
    const mobileDrawer = isCompactMobileViewport();
    state.filtersVisible = false;
    dom.filterCard.classList.remove('open');
    if (dom.filterDrawerBackdrop) dom.filterDrawerBackdrop.classList.remove('show');
    if (mobileDrawer) {
      // 手机端不等待退场动画：先移除高层面板并恢复滚动，再一次性渲染筛选结果。
      dom.filterCard.style.display = 'none';
      unlockFilterDrawerScroll();
      requestAnimationFrame(() => applySongFilters());
    } else {
      unlockFilterDrawerScroll();
      setTimeout(() => {
        if (!state.filtersVisible) dom.filterCard.style.display = 'none';
      }, 240);
      syncFilterSummary();
    }
  }

  dom.toggleFilterBtn.addEventListener('click', () => {
    if (state.filtersVisible) closeFilterDrawer();
    else openFilterDrawer();
  });

  if (dom.closeFilterDrawerBtn) {
    dom.closeFilterDrawerBtn.addEventListener('click', closeFilterDrawer);
  }
  if (dom.confirmFilterDrawerBtn) {
    dom.confirmFilterDrawerBtn.addEventListener('click', closeFilterDrawer);
  }
  if (dom.filterDrawerBackdrop) {
    dom.filterDrawerBackdrop.addEventListener('click', closeFilterDrawer);
  }
  if (dom.clearAllFilterBtn) {
    dom.clearAllFilterBtn.addEventListener('click', resetSongFilters);
  }

  dom.favoritesOnlyBtn.addEventListener('click', () => {
    state.favoritesOnly = !state.favoritesOnly;
    applySongFilters();
  });
  if (dom.songlistToggleBtn) {
    dom.songlistToggleBtn.addEventListener('click', () => {
      closeTimerPopover();
      dom.songlistPanel.classList.toggle('show');
    });
  }
  if (dom.songlistCloseBtn) {
    dom.songlistCloseBtn.addEventListener('click', () => {
      // 同时收起桌面（show）与手机（mobile-open）两种展开状态
      dom.songlistPanel.classList.remove('show');
      dom.songlistPanel.classList.remove('mobile-open');
      if (dom.songlistFab) dom.songlistFab.classList.remove('active');
    });
  }
  if (dom.playlistCloseBtn) {
    dom.playlistCloseBtn.addEventListener('click', () => {
      dom.playlistPanel.classList.remove('show');
      dom.playlistPanel.classList.remove('mobile-open');
      if (dom.playlistFab) dom.playlistFab.classList.remove('active');
    });
  }
  // 二创歌曲开关（工具栏按钮）：点开只看二创歌，再点关闭恢复普通歌单
  dom.derivativeOnlyBtn.addEventListener('click', () => {
    setDerivativeOnly(!state.songFilters.derivativeOnly);
  });

  [dom.sortFieldSelect, dom.sortDirSelect].forEach(el => {
    el.addEventListener('change', applyFilterInputs);
  });

  dom.languageChips.addEventListener('click', event => {
    const btn = event.target.closest('[data-lang-chip]');
    if (!btn) return;
    const lang = btn.dataset.langChip;
    if (state.songFilters.languages.includes(lang)) {
      state.songFilters.languages = state.songFilters.languages.filter(item => item !== lang);
    } else {
      state.songFilters.languages = [...state.songFilters.languages, lang];
    }
    renderLanguageChips();
    applySongFilters();
  });

  dom.tagChips.addEventListener('click', event => {
    const btn = event.target.closest('[data-tag-chip]');
    if (!btn) return;
    const tag = normalizeTypeTags(btn.dataset.tagChip);
    if (state.songFilters.tags.includes(tag)) {
      state.songFilters.tags = state.songFilters.tags.filter(item => item !== tag);
    } else {
      state.songFilters.tags = [...state.songFilters.tags, tag];
    }
    renderTagChips();
    applySongFilters();
  });

  // 次数/天数预设（事件委托）
  dom.countPresetRow.addEventListener('click', event => {
    const btn = event.target.closest('.preset-btn');
    if (!btn) return;
    state.songFilters.countMin = btn.dataset.countMin === '' ? null : Number(btn.dataset.countMin);
    state.songFilters.countMax = btn.dataset.countMax === '' ? null : Number(btn.dataset.countMax);
    syncFilterInputs();
    syncPresetButtons();
    applySongFilters();
  });

  dom.daysPresetRow.addEventListener('click', event => {
    const btn = event.target.closest('.preset-btn');
    if (!btn) return;
    state.songFilters.daysMin = btn.dataset.daysMin === '' ? null : Number(btn.dataset.daysMin);
    state.songFilters.daysMax = btn.dataset.daysMax === '' ? null : Number(btn.dataset.daysMax);
    syncFilterInputs();
    syncPresetButtons();
    applySongFilters();
  });

  // 语言 全选/全不选 = 不过滤（与网站语义一致）
  dom.langAllBtn.addEventListener('click', () => setLanguageChipsAll(true));
  dom.langNoneBtn.addEventListener('click', () => setLanguageChipsAll(false));

  // 标签 全选 = 只看这些标签；全不选 = 不过滤
  dom.tagAllBtn.addEventListener('click', () => {
    state.songFilters.tags = getTopTags();
    renderTagChips();
    applySongFilters();
  });
  dom.tagNoneBtn.addEventListener('click', () => {
    state.songFilters.tags = [];
    renderTagChips();
    applySongFilters();
  });

  dom.resetFiltersBtn.addEventListener('click', resetSongFilters);

  dom.songListWrap.addEventListener('click', handleSongListClick);

  dom.copySongBtn.addEventListener('click', doCopySong);
  dom.copyOrderTextBtn.addEventListener('click', doCopyOrderText);
  dom.clearSelectionBtn.addEventListener('click', () => deselectSong(false));

  // ===== 音频播放器事件 =====
  dom.playAllBtn.addEventListener('click', () => {
    playAllSongs();
  });
  dom.playShuffleBtn.addEventListener('click', playShuffleAll);
  dom.playerPrevBtn.addEventListener('click', playPrev);
  dom.playerToggleBtn.addEventListener('click', togglePlay);
  dom.playerNextBtn.addEventListener('click', () => playNext(false));
  dom.playerShuffleBtn.addEventListener('click', () => {
    if (listenRoomIsMember()) {
      showToast('你现在是成员，播放由房主控制');
      return;
    }
    // 播放模式轮切：歌单循环 → 随机播放 → 单曲循环 → 歌单循环
    const order = PLAY_MODES.map(m => m.key);
    const idx = order.indexOf(player.playMode);
    player.playMode = order[(idx + 1) % order.length];
    if (player.playMode === 'random') {
      player.shuffleOrder = null;
      player.shufflePos = 0;
    }
    const mode = PLAY_MODE_MAP[player.playMode];
    updatePlayerUI();
    showToast(`播放模式：${mode.label}（${mode.desc}）`);
    listenRoomPublish('state');
  });

  // 播放栏收藏按钮：把当前播放的歌加入/移出中意清单
  dom.playerFavBtn.addEventListener('click', async () => {
    const cur = player.current;
    if (!cur) return;
    await toggleFavoriteBySong(cur);
    updatePlayerFavState();
  });

  // ===== 睡眠定时（月亮图标）=====
  function adjustTimerValue(part, delta) {
    if (part === 'h') {
      timerState.pickerH = Math.max(0, Math.min(23, timerState.pickerH + delta));
      dom.timerValH.textContent = String(timerState.pickerH);
    } else {
      // 分钟：0-59 循环
      timerState.pickerM = ((timerState.pickerM + delta) % 60 + 60) % 60;
      dom.timerValM.textContent = String(timerState.pickerM);
    }
  }

  // 点击月亮图标：未打开则打开；已打开则确定（0:0 即关闭计时）
  dom.playerTimerBtn.addEventListener('click', () => {
    if (dom.playerTimerPopover.classList.contains('show')) {
      confirmTimerPopover();
    } else {
      openTimerPopover();
    }
  });

  // 上下箭头调整
  document.querySelectorAll('[data-timer-arrow]').forEach(btn => {
    btn.addEventListener('click', () => {
      const part = btn.dataset.timerArrow;
      const dir = Number(btn.dataset.dir);
      adjustTimerValue(part, dir);
    });
  });

  // 拖动数字调整（指针事件，上下拖动改值）
  let dragTimerPart = null;
  let dragTimerStartY = 0;
  let dragTimerAccum = 0;
  [dom.timerValH, dom.timerValM].forEach(el => {
    el.addEventListener('pointerdown', e => {
      dragTimerPart = el.dataset.timerValue;
      dragTimerStartY = e.clientY;
      dragTimerAccum = 0;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', e => {
      if (!dragTimerPart) return;
      const deltaY = dragTimerStartY - e.clientY;
      dragTimerStartY = e.clientY;
      dragTimerAccum += deltaY;
      // 每 12px 触发一次调整，避免抖动
      while (Math.abs(dragTimerAccum) >= 12) {
        const step = dragTimerAccum > 0 ? 1 : -1;
        adjustTimerValue(dragTimerPart, step);
        dragTimerAccum -= step * 12;
      }
    });
    el.addEventListener('pointerup', () => { dragTimerPart = null; });
    el.addEventListener('pointercancel', () => { dragTimerPart = null; });
  });

  dom.timerCancelBtn.addEventListener('click', () => {
    closeTimerPopover();
  });

  dom.timerStartBtn.addEventListener('click', () => {
    confirmTimerPopover();
  });

  // 点击空白处关闭弹层（不影响正在进行的倒计时）。
  // 注意：#playerTimerPopover 已独立挂载至 body，需同时放行弹层本身、按钮容器与手机悬浮列，
  // 否则点击弹层内部或月亮按钮会触发误关闭/闪关再开。
  document.addEventListener('pointerdown', e => {
    if (!dom.playerTimerPopover || !dom.playerTimerPopover.classList.contains('show')) return;
    const insidePopover = dom.playerTimerPopover.contains(e.target);
    const insideTimer = dom.playerTimerWrap && dom.playerTimerWrap.contains(e.target);
    const insideFab = dom.mobileFabs && dom.mobileFabs.contains(e.target);
    if (!insidePopover && !insideTimer && !insideFab) {
      closeTimerPopover();
    }
  });
  window.addEventListener('resize', () => {
    if (dom.playerTimerPopover && dom.playerTimerPopover.classList.contains('show')) {
      positionTimerPopover();
    }
  }, { passive: true });
  window.addEventListener('storage', event => {
    if (!event || typeof event.key !== 'string') return;
    if (event.key.startsWith('djxsl:draft:') || event.key.startsWith('djxsl:mdraft:')) {
      if (rebuildDjxslPlayableSets() && state.allSongs && state.allSongs.length) {
        renderSongs();
        renderFavorites();
      }
      return;
    }
    if (event.key === FAVORITES_KEY) {
      try {
        const parsed = event.newValue ? JSON.parse(event.newValue) : {};
        state.favoritesMap = normalizeFavoriteMap(parsed);
        hydrateFavoriteList();
        renderFavorites();
        if (state.allSongs && state.allSongs.length) renderSongs();
      } catch (e) {}
      return;
    }
    if (event.key === FAV_CURRENT_KEY) {
      state.favCurrentNameValue = String(event.newValue || '').trim();
      updateFavCurrentNameUi();
      renderFavorites();
      if (state.allSongs && state.allSongs.length) renderSongs();
    }
  });
  // 打开一起听入口前先收起睡眠定时弹层，避免浮层叠加
  document.addEventListener('click', e => {
    if (!dom.playerTimerPopover || !dom.playerTimerPopover.classList.contains('show')) return;
    if (e.target && e.target.closest && e.target.closest('.listen-together-launch, .listen-fab, .listen-fab-desktop')) {
      closeTimerPopover();
    }
  }, { capture: true });
  // 进度条：拖动中不预览也不跳转，松开（change）后直接跳到对应进度
  dom.playerSeek.addEventListener('pointerdown', e => {
    if (listenRoomIsMember()) {
      e.preventDefault();
      showToast('你现在是成员，播放由房主控制');
      return;
    }
    seekDragging = true;
  });
  dom.playerSeek.addEventListener('change', () => {
    seekDragging = false;
    if (listenRoomIsMember()) {
      dom.playerSeek.value = player.audio.currentTime || 0;
      showToast('你现在是成员，播放由房主控制');
      return;
    }
    const dur = player.audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const t = Number(dom.playerSeek.value);
    if (Number.isFinite(t) && t >= 0) {
      player.audio.currentTime = Math.min(t, dur);
      listenRoomPublish('state');
    }
  });
  // 在滑块外松开时也重置拖动状态，避免 timeupdate 一直不更新滑块
  document.addEventListener('pointerup', () => { seekDragging = false; });
  dom.playerVolume.addEventListener('input', () => {
    player.volume = Number(dom.playerVolume.value) / 100;
    player.audio.volume = player.volume;
  });

  // ===== 播放列表事件 =====
  dom.playlistClearBtn.addEventListener('click', () => {
    if (state.playlist.length && clearPlaylist()) {
      showToast('播放列表已清空');
    }
  });
  dom.playlistListWrap.addEventListener('click', async event => {
    const removeBtn = event.target.closest('[data-playlist-remove]');
    if (removeBtn) {
      removeFromPlaylist(Number(removeBtn.dataset.playlistRemove));
      return;
    }
    const copyBtn = event.target.closest('[data-playlist-copy]');
    if (copyBtn) {
      const item = state.playlist[Number(copyBtn.dataset.playlistCopy)];
      if (item) {
        const ok = await copyToClipboard(item.display_song_name || item.song_name || '');
        showToast(ok ? '已复制歌名' : '复制失败，请手动复制');
      }
      return;
    }
    const row = event.target.closest('[data-playlist-index]');
    if (row) {
      if (listenRoomIsMember()) {
        showToast('你现在是成员，播放由房主控制');
        return;
      }
      const idx = Number(row.dataset.playlistIndex);
      const item = state.playlist[idx];
      const cur = player.current;
      // 点击正在播放的这首：暂停 / 继续（按歌曲身份判断，不依赖队列引用/索引）
      if (cur && item && player.index >= 0 && String(cur.song_id) === String(item.song_id)) {
        if (player.audio.paused) requestAudioPlayback();
        else pauseAudioPlayback();
      } else {
        player.queue = state.playlist;
        playSongAt(idx);
      }
      return;
    }
  });

  // ===== 歌单系统事件 =====
  dom.songlistNewBtn.addEventListener('click', () => {
    dom.songlistNewName.value = '';
    dom.songlistDialogOverlay.classList.add('show');
    dom.songlistNewName.focus();
  });
  dom.songlistDialogCancel.addEventListener('click', () => dom.songlistDialogOverlay.classList.remove('show'));
  dom.songlistDialogOk.addEventListener('click', confirmCreateSonglist);
  dom.songlistDialogOverlay.addEventListener('click', event => {
    if (event.target === dom.songlistDialogOverlay) dom.songlistDialogOverlay.classList.remove('show');
  });
  dom.songlistNewName.addEventListener('keydown', event => {
    if (event.key === 'Enter') confirmCreateSonglist();
  });

  dom.songlistBodyWrap.addEventListener('click', async event => {
    const listPlay = event.target.closest('[data-songlist-playlist-play]');
    if (listPlay) {
      playSonglist(listPlay.dataset.songlistPlaylistPlay);
      return;
    }
    const detailPlay = event.target.closest('[data-songlist-detail-play]');
    if (detailPlay) {
      playSonglist(detailPlay.dataset.songlistDetailPlay);
      return;
    }
    const del = event.target.closest('[data-songlist-del]');
    if (del) {
      const id = del.dataset.songlistDel;
      const list = state.songlists.find(l => l.id === id);
      if (list && confirm(`删除歌单「${list.name}」？`)) {
        deleteSonglist(id);
        renderSonglistPanel();
        showToast('歌单已删除');
      }
      return;
    }
    const open = event.target.closest('[data-songlist-open]');
    if (open) {
      state.songlistView = { type: 'detail', id: open.dataset.songlistOpen };
      renderSonglistPanel();
      return;
    }
    const back = event.target.closest('#songlistBackBtn');
    if (back) {
      state.songlistView = { type: 'list' };
      renderSonglistPanel();
      return;
    }
    const play = event.target.closest('[data-songlist-play]');
    if (play) {
      const song = findSongByFavoriteKey(play.dataset.songlistPlay);
      if (song) toggleSongPlayback(song);
      return;
    }
    const copy = event.target.closest('[data-songlist-copy]');
    if (copy) {
      const song = findSongByFavoriteKey(copy.dataset.songlistCopy);
      if (song) {
        const ok = await copyToClipboard(song.display_song_name || song.song_name || '');
        showToast(ok ? '已复制歌名' : '复制失败，请手动复制');
      }
      return;
    }
    const remove = event.target.closest('[data-songlist-remove]');
    if (remove) {
      const list = getAllSonglists().find(l => l.id === state.songlistView.id);
      const song = findSongByFavoriteKey(remove.dataset.songlistRemove);
      if (list && song) await toggleSongInSonglist(song, list);
      renderSonglistPanel();
      renderSongs();
    }
  });

  dom.pickerBody.addEventListener('click', event => {
    const item = event.target.closest('[data-picker-list]');
    if (item) togglePickerList(item.dataset.pickerList);
  });
  dom.pickerCloseBtn.addEventListener('click', closeSonglistPicker);
  dom.songlistPickerOverlay.addEventListener('click', event => {
    if (event.target === dom.songlistPickerOverlay) closeSonglistPicker();
  });

  // 切换日期后直接加载对应日期的歌曲，无需再点"查看"
  dom.historyYearSelect.addEventListener('change', () => {
    fillHistoryMonthSelector();
    fillHistoryDaySelector();
    loadHistoryPage(1);
  });
  dom.historyMonthSelect.addEventListener('change', () => {
    fillHistoryDaySelector();
    loadHistoryPage(1);
  });
  dom.historyDaySelect.addEventListener('change', () => loadHistoryPage(1));
  dom.historyPrevBtn.addEventListener('click', () => loadHistoryPage(Math.max(1, state.historyPage - 1)));
  dom.historyNextBtn.addEventListener('click', () => loadHistoryPage(Math.min(state.historyTotalPages, state.historyPage + 1)));

  dom.historyListWrap.addEventListener('click', async event => {
    const btn = event.target.closest('[data-history-copy]');
    if (!btn) return;
    const entry = state.historyEntries[Number(btn.dataset.historyCopy)];
    if (!entry || !entry.song_name) return;
    const ok = await copyToClipboard(entry.song_name);
    showToast(ok ? `已复制歌名：${entry.song_name}` : '复制失败，请手动复制');
  });

  dom.favoritesRefreshBtn.addEventListener('click', refreshFavoritesFromServer);
  dom.favoritesUploadBtn.addEventListener('click', openFavUpload);
  dom.favUploadCancel.addEventListener('click', () => {
    cancelFavoriteArchiveOperation();
    closeFavUpload();
  });
  dom.favUploadOk.addEventListener('click', submitFavUpload);
  dom.favUploadName.addEventListener('keydown', event => {
    if (event.key === 'Enter') void submitFavUpload();
  });
  dom.favUploadOverlay.addEventListener('click', event => {
    if (event.target === dom.favUploadOverlay) {
      cancelFavoriteArchiveOperation();
      closeFavUpload();
    }
  });
  dom.favoritesLoadBtn.addEventListener('click', openFavLoad);
  dom.favLoadCancel.addEventListener('click', () => {
    cancelFavoriteArchiveOperation();
    closeFavLoad();
  });
  dom.favLoadOk.addEventListener('click', submitFavLoad);
  dom.favLoadName.addEventListener('keydown', event => {
    if (event.key === 'Enter') void submitFavLoad();
  });
  dom.favLoadOverlay.addEventListener('click', event => {
    if (event.target === dom.favLoadOverlay) {
      cancelFavoriteArchiveOperation();
      closeFavLoad();
    }
  });
  [dom.headerFavAutoSyncToggle, dom.favAutoSyncToggle].forEach(toggle => {
    toggle.addEventListener('change', () => {
      state.favAutoSyncTriggerId = toggle.id;
      if (toggle.checked) void enableFavoriteAutoSync({ persist: true, announce: true });
      else void disableFavoriteAutoSync({ notify: true });
    });
  });
  dom.favAutoSyncRetry.addEventListener('click', () => { void retryFavoriteAutoSync(); });
  dom.favAutoSyncSetupCancel.addEventListener('click', () => { void disableFavoriteAutoSync(); });
  dom.favAutoSyncSetupLoad.addEventListener('click', () => { void handleFavoriteAutoSyncSetup('load'); });
  dom.favAutoSyncSetupCreate.addEventListener('click', () => { void handleFavoriteAutoSyncSetup('create'); });
  dom.favAutoSyncSetupName.addEventListener('keydown', event => {
    if (event.key === 'Enter') void handleFavoriteAutoSyncSetup('load');
  });
  dom.favAutoSyncSetupOverlay.addEventListener('click', event => {
    if (event.target === dom.favAutoSyncSetupOverlay) void disableFavoriteAutoSync();
  });
  dom.favAutoSyncConflictCancel.addEventListener('click', () => { void disableFavoriteAutoSync(); });
  dom.favAutoSyncUseRemote.addEventListener('click', () => { void resolveFavoriteAutoSyncConflict('remote'); });
  dom.favAutoSyncKeepLocal.addEventListener('click', () => { void resolveFavoriteAutoSyncConflict('local'); });
  dom.favAutoSyncConflictOverlay.addEventListener('click', event => {
    if (event.target === dom.favAutoSyncConflictOverlay) void disableFavoriteAutoSync();
  });
  dom.favoritesExportFileBtn.addEventListener('click', exportFavoritesToFile);
  dom.favoritesImportFileBtn.addEventListener('click', () => dom.favoritesImportFileInput.click());
  dom.favoritesImportFileInput.addEventListener('change', handleFavoritesFileImport);
  dom.favoritesClearBtn.addEventListener('click', clearFavorites);
  dom.thanksBtn.addEventListener('click', () => {
    closeTimerPopover();
    dom.thanksOverlay.classList.add('show');
  });
  dom.thanksCloseBtn.addEventListener('click', () => dom.thanksOverlay.classList.remove('show'));
  dom.thanksOverlay.addEventListener('click', event => { if (event.target === dom.thanksOverlay) dom.thanksOverlay.classList.remove('show'); });

  dom.favoritesListWrap.addEventListener('click', async event => {
    if (event.target && event.target.closest && event.target.closest('[data-djxsl-link]')) {
      if (typeof pauseAudioPlayback === 'function' && typeof player !== 'undefined' && player && player.playing) {
        pauseAudioPlayback();
      }
      return;
    }
    const removeBtn = event.target.closest('[data-favorite-remove-key]');
    if (removeBtn) {
      const key = removeBtn.dataset.favoriteRemoveKey;
      if (key && state.favoritesMap[key]) {
        const resolved = resolveSongForFavoriteEntry(key, state.favoritesMap[key]);
        if (resolved) {
          getActiveFavoriteMapKeys(resolved).forEach(otherKey => {
            if (otherKey !== key) delete state.favoritesMap[otherKey];
          });
        }
        delete state.favoritesMap[key];
        await saveFavorites();
        syncFavoriteViews();
      }
      return;
    }

    const copyBtn = event.target.closest('[data-favorite-copy-key]');
    if (copyBtn) {
      const key = copyBtn.dataset.favoriteCopyKey;
      const snapshot = state.favoriteList.find(item => item.key === key);
      if (!snapshot) return;
      const ok = await copyToClipboard(snapshot.display_song_name || snapshot.song_name || '');
      showToast(ok ? '已复制歌名' : '复制失败，请手动复制');
    }
  });

  dom.detailOverlay.addEventListener('click', closeDetailModal);
  dom.detailCloseBtn.addEventListener('click', closeDetailModal);
  // 统一 Escape 关闭（按最顶层弹窗/浮层/抽屉优先关闭，每次只收起当前最上层）
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (dom.favAutoSyncConflictOverlay && dom.favAutoSyncConflictOverlay.classList.contains('show')) {
      void disableFavoriteAutoSync();
      return;
    }
    if (dom.favAutoSyncSetupOverlay && dom.favAutoSyncSetupOverlay.classList.contains('show')) {
      void disableFavoriteAutoSync();
      return;
    }
    if (dom.songlistDialogOverlay && dom.songlistDialogOverlay.classList.contains('show')) {
      dom.songlistDialogOverlay.classList.remove('show');
      return;
    }
    if (dom.songlistPickerOverlay && dom.songlistPickerOverlay.classList.contains('show')) {
      closeSonglistPicker();
      return;
    }
    if (dom.favUploadOverlay && dom.favUploadOverlay.classList.contains('show')) {
      cancelFavoriteArchiveOperation();
      closeFavUpload();
      return;
    }
    if (dom.favLoadOverlay && dom.favLoadOverlay.classList.contains('show')) {
      cancelFavoriteArchiveOperation();
      closeFavLoad();
      return;
    }
    if (dom.thanksOverlay && dom.thanksOverlay.classList.contains('show')) {
      dom.thanksOverlay.classList.remove('show');
      return;
    }
    if (dom.detailModal && dom.detailModal.classList.contains('show')) {
      closeDetailModal();
      return;
    }
    if (dom.playerTimerPopover && dom.playerTimerPopover.classList.contains('show')) {
      closeTimerPopover();
      return;
    }
    if (state.filtersVisible) {
      closeFilterDrawer();
      return;
    }
    if (dom.songlistPanel && (dom.songlistPanel.classList.contains('show') || dom.songlistPanel.classList.contains('mobile-open'))) {
      dom.songlistPanel.classList.remove('show', 'mobile-open');
      if (dom.songlistFab) dom.songlistFab.classList.remove('active');
      return;
    }
    if (dom.playlistPanel && dom.playlistPanel.classList.contains('mobile-open')) {
      dom.playlistPanel.classList.remove('mobile-open');
      if (dom.playlistFab) dom.playlistFab.classList.remove('active');
    }
  });

  // ===== 回到顶部：滚动超过一屏高度后显示，点击平滑回顶 =====
  const BACK_TOP_THRESHOLD = 480;
  const updateBackTop = () => {
    const y = window.scrollY || document.documentElement.scrollTop || 0;
    dom.backTopBtn.classList.toggle('show', y > BACK_TOP_THRESHOLD);
  };
  window.addEventListener('scroll', updateBackTop, { passive: true });
  updateBackTop();
  dom.backTopBtn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

function listenRoomTrackSnapshot(song) {
  if (!song || !song.song_id || song.song_id < 0) return null;
  const src = audioUrlOf(song);
  if (!src) return null;
  let assetVersion = '';
  try { assetVersion = new URL(src, document.baseURI).searchParams.get('v') || ''; } catch (_) { /* ignore */ }
  if (!/^[0-9a-f]{12,64}$/i.test(assetVersion)) return null;
  return {
    songId: Number(song.song_id),
    rowKey: String(song.row_key || song.song_name || ''),
    name: String(song.display_song_name || song.song_name || song.row_key || ''),
    artist: String(song.artist || ''),
    assetVersion: assetVersion.toLowerCase(),
  };
}

function findSongForListenRoom(track) {
  if (!track || !Number.isSafeInteger(Number(track.songId))) return null;
  const catalog = [...state.allSongs, ...state.derivativeSongs];
  return catalog.find(song => Number(song.song_id) === Number(track.songId) &&
    String(song.row_key || song.song_name || '') === String(track.rowKey || '')) ||
    catalog.find(song => Number(song.song_id) === Number(track.songId)) || null;
}

let listenRoomLoadToken = 0;
let activeListenRoomLoadCancel = null;

function cancelPendingListenRoomLoad(result = { superseded: true }) {
  if (typeof activeListenRoomLoadCancel === 'function') {
    const cancel = activeListenRoomLoadCancel;
    activeListenRoomLoadCancel = null;
    cancel(result);
  }
}

function loadListenRoomTrack(track, targetPositionSeconds, shouldPlay, playMode = 'list', options = {}) {
  cancelPendingListenRoomLoad({ superseded: true });
  const signal = options && options.signal ? options.signal : null;
  if (signal && signal.aborted) {
    return Promise.resolve({ superseded: true, aborted: true });
  }
  const song = findSongForListenRoom(track);
  if (!song || !audioUrlOf(song)) throw new Error('这首歌在当前歌单中不可播放');
  const loadToken = ++listenRoomLoadToken;
  const queue = [snapshotOf(song)];
  player.queue = queue;
  state.playlist = queue;
  player.index = 0;
  player.shuffleOrder = null;
  player.shufflePos = 0;
  player.playMode = PLAY_MODE_MAP[playMode] ? playMode : player.playMode;
  player.playRequestId += 1;
  player.audio['pause']();
  player.audio.src = audioUrlOf(song);
  const source = player.audio.src;
  const bounded = Math.max(0, Number(targetPositionSeconds) || 0);
  player.wantedPlaying = !!shouldPlay;
  player.playing = false;
  updatePlayerUI();

  const isStillActive = () => {
    if (loadToken !== listenRoomLoadToken) return false;
    if (signal && signal.aborted) return false;
    if (player.audio.src !== source || player.current !== queue[0]) return false;
    if (typeof window !== 'undefined' && window.XSLListenTogether &&
        typeof window.XSLListenTogether.isMember === 'function' &&
        !window.XSLListenTogether.isMember()) {
      return false;
    }
    return true;
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      player.audio.removeEventListener('loadedmetadata', onMetadata);
      player.audio.removeEventListener('error', onError);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (activeListenRoomLoadCancel === cancel) activeListenRoomLoadCancel = null;
    };
    const settleResolve = value => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const settleReject = err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const cancel = (result = { superseded: true }) => {
      settleResolve(result);
    };
    const onAbort = () => {
      // 退房或取消同步时禁止继续起播
      if (player.audio.src === source && player.current === queue[0]) {
        player.audio['pause']();
        player.wantedPlaying = false;
        player.playing = false;
        updatePlayerUI();
      }
      settleResolve({ superseded: true, aborted: true });
    };
    const onError = () => {
      if (!isStillActive()) {
        settleResolve({ superseded: true });
        return;
      }
      settleReject(new Error('音频加载失败'));
    };
    const onMetadata = () => {
      if (!isStillActive()) {
        settleResolve({ superseded: true });
        return;
      }
      const duration = Number.isFinite(player.audio.duration) ? player.audio.duration : 0;
      player.audio.currentTime = duration > 0 ? Math.min(bounded, Math.max(0, duration - 0.15)) : bounded;
      updatePlayerUI();
      if (!shouldPlay) {
        settleResolve({ autoplayBlocked: false });
        return;
      }
      let result;
      try {
        result = player.audio.play();
      } catch (error) {
        player.wantedPlaying = false;
        settleResolve({ autoplayBlocked: true, error });
        return;
      }
      if (result && typeof result.then === 'function') {
        result.then(() => {
          if (!isStillActive()) {
            if (player.audio.src === source && player.current === queue[0]) {
              player.audio['pause']();
              player.wantedPlaying = false;
              player.playing = false;
              updatePlayerUI();
            }
            settleResolve({ superseded: true });
            return;
          }
          settleResolve({ autoplayBlocked: false });
        }).catch(error => {
          if (!isStillActive()) {
            settleResolve({ superseded: true });
            return;
          }
          if (error && error.name === 'NotAllowedError') settleResolve({ autoplayBlocked: true });
          else settleReject(error);
        });
      } else {
        settleResolve({ autoplayBlocked: false });
      }
    };

    activeListenRoomLoadCancel = cancel;
    player.audio.addEventListener('loadedmetadata', onMetadata);
    player.audio.addEventListener('error', onError);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    player.audio.load();
  });
}

function initListenTogether() {
  if (!window.XSLListenTogether || typeof window.XSLListenTogether.init !== 'function') return;
  window.XSLListenTogether.init({
    endpoint: window.XSL_LISTEN_ENDPOINT,
    showMessage: showToast,
    adapter: {
      getSnapshot() {
        const song = listenRoomTrackSnapshot(player.current);
        if (!song) return null;
        return {
          track: song,
          playing: !!player.wantedPlaying && !player.audio.paused && !player.audio.ended,
          positionSeconds: Number.isFinite(player.audio.currentTime) ? Math.max(0, player.audio.currentTime) : 0,
          playMode: player.playMode,
        };
      },
      async applyRemoteSnapshot(snapshot, options = {}) {
        const signal = (options && options.signal) || (snapshot && snapshot.signal) || null;
        if (signal && signal.aborted) {
          cancelPendingListenRoomLoad({ superseded: true, aborted: true });
          return { superseded: true, aborted: true };
        }
        if (!snapshot.track) {
          cancelPendingListenRoomLoad({ superseded: true });
          player.audio.pause();
          player.wantedPlaying = false;
          player.playing = false;
          updatePlayerUI();
          return { autoplayBlocked: false };
        }
        const current = listenRoomTrackSnapshot(player.current);
        const target = Math.max(0, Number(snapshot.targetPositionSeconds) || 0);
        const sameTrack = current && current.songId === snapshot.track.songId && current.rowKey === snapshot.track.rowKey &&
          current.assetVersion === snapshot.track.assetVersion;
        if (!sameTrack) return loadListenRoomTrack(snapshot.track, target, !!snapshot.playing, snapshot.playMode, { signal });
        cancelPendingListenRoomLoad({ superseded: true });
        // 已经对齐（播放状态一致且位置偏差 < 2 秒）时不要 seek，
        // 避免成员的 resync 自动恢复把顺畅中的播放打断。
        const playingNow = !player.audio.paused && !player.audio.ended;
        if (playingNow === !!snapshot.playing && Math.abs((player.audio.currentTime || 0) - target) < 2) {
          player.playMode = PLAY_MODE_MAP[snapshot.playMode] ? snapshot.playMode : player.playMode;
          return { autoplayBlocked: false };
        }
        if (Number.isFinite(player.audio.duration) && player.audio.duration > 0) {
          player.audio.currentTime = Math.min(target, Math.max(0, player.audio.duration - 0.15));
        } else player.audio.currentTime = target;
        player.playMode = PLAY_MODE_MAP[snapshot.playMode] ? snapshot.playMode : player.playMode;
        if (snapshot.playing) {
          try {
            const result = player.audio.play();
            if (result && typeof result.then === 'function') await result;
            if (signal && signal.aborted) {
              player.audio['pause']();
              player.wantedPlaying = false;
              player.playing = false;
              updatePlayerUI();
              return { superseded: true, aborted: true };
            }
            player.wantedPlaying = true;
            player.playing = true;
            updatePlayerUI();
            return { autoplayBlocked: false };
          } catch (error) {
            if (signal && signal.aborted) {
              player.audio['pause']();
              player.wantedPlaying = false;
              player.playing = false;
              updatePlayerUI();
              return { superseded: true, aborted: true };
            }
            player.wantedPlaying = true;
            player.playing = false;
            updatePlayerUI();
            return { autoplayBlocked: error && error.name === 'NotAllowedError' };
          }
        }
        player.audio.pause();
        player.wantedPlaying = false;
        player.playing = false;
        updatePlayerUI();
        return { autoplayBlocked: false };
      },
      async unlockPlayback() {
        if (!player.current) return { autoplayBlocked: false };
        try {
          const result = player.audio.play();
          if (result && typeof result.then === 'function') await result;
          player.wantedPlaying = true;
          player.playing = true;
          updatePlayerUI();
          return { autoplayBlocked: false };
        } catch (error) {
          return { autoplayBlocked: error && error.name === 'NotAllowedError' };
        }
      },
    },
  });
}

// 画中画只读取当前播放器，控制复用原有队列/一起听/收藏逻辑。
let lyricsPip = null;
function initLyricsPip() {
  if (!window.XSLLyricsPip) return;
  lyricsPip = window.XSLLyricsPip.init({
    button: document.getElementById('playerLyricsPipBtn'),
    audio: player.audio,
    getTrack() {
      const song = player.current;
      return song ? {
        songId: song.song_id,
        rowKey: song.row_key || song.song_name || '',
        name: song.display_song_name || song.song_name || '未命名',
        artist: song.artist || '',
        audioUrl: audioUrlOf(song),
      } : null;
    },
    getFavorite: () => !!player.current && isSongFavorited(player.current),
    setVolume(value) {
      if (!Number.isFinite(value)) return;
      player.volume = Math.max(0, Math.min(1, value));
      player.audio.volume = player.volume;
      if (player.volume > 0) player.audio.muted = false;
      dom.playerVolume.value = String(Math.round(player.volume * 100));
    },
    previous: playPrev,
    next: () => playNext(false),
    toggle: togglePlay,
    async favorite() {
      const song = player.current;
      if (!song) return;
      await toggleFavoriteBySong(song);
      updatePlayerFavState();
    },
    showMessage: showToast,
  });
}

async function init() {
  bindDom();
  bindEvents();
  initLyricsPip();
  syncClearButton();
  syncSearchModeButtons();
  syncFilterInputs();
  initPanelDrag(dom.playlistPanel);
  initPanelDrag(dom.songlistPanel);
  initMobileFabs();
  initCrossPageNavigation();

  await loadGlobalSettings();
  loadDerivativeSongs(); // 加载本地二创歌曲（勾选"只看二创"时显示）
  // 音频索引与歌曲/历史数据并行加载，缩短首屏等待
  const audioIndexPromise = loadAudioIndex();
  void loadDjxslPlayableManifest();
  await initRoom(false);
  loadPlaylist();
  renderPlaylist();
  loadSonglists();
  renderSonglistPanel();
  await audioIndexPromise;
  if (pruneUnplayablePlaylist() > 0) renderPlaylist(true);
  initListenTogether();
  restoreCrossPageHandoff();
  try {
    const params = new URLSearchParams(window.location.search);
    const q = params.get('q') || params.get('search');
    if (q && dom.searchInput) {
      dom.searchInput.value = q;
      loadPinyinPro();
      syncClearButton();
      applySongFilters();
    }
    // ?play=<歌名>：从工作室/插件跳转过来自动播放该曲（工作台“今日随心听”等）
    const playName = params.get('play');
    const name = playName ? playName.trim() : '';
    if (name) {
      const pool = [...state.allSongs, ...state.derivativeSongs];
      const target = pool.find(s => (s.display_song_name || s.song_name || '') === name) ||
                     pool.find(s => (s.row_key || s.song_name || '').includes(name));
      if (target) {
        if (toggleSongPlayback(target)) {
          const display = target.display_song_name || target.song_name || '';
          const targetId = String(target.song_id);
          const notifyPlaying = () => {
            if (player.current && String(player.current.song_id) === targetId && player.playing) {
              showToast(`正在播放：${display}`);
            }
          };
          if (player.playing) notifyPlaying();
          else player.audio.addEventListener('playing', notifyPlaying, { once: true });
        }
      } else {
        showToast(`未找到歌曲：${name}`);
      }
    }
  } catch (e) {}
}

init().catch(error => {
  console.error('[歌单网页] 初始化失败:', error);
  setHeaderStatus('初始化失败', 'err');
  showToast(`初始化失败：${error.message}`);
});
