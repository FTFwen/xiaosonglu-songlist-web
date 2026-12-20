const ROOM_CONFIGS = {
  miting: {
    key: 'miting',
    roomId: '31368705',
    name: '米汀',
    title: '米汀歌单',
    subtitle: 'song.nagisa.live 临时网页歌单',
    orderPrefix: '点歌 ',
    sourceType: 'song-nagisa-live',
    sourceLabel: 'song.nagisa.live',
    songPageUrl: 'https://song.nagisa.live/song_all_readonly',
    historyPageUrl: 'https://song.nagisa.live/history',
    detailApiBase: 'https://song.nagisa.live/songs_count',
    supportsHistory: true,
    supportsFavorites: true,
    supportsRemoteDetails: true,
    placeholder: false,
    notes: '支持歌曲总览、历史每日歌曲、中意清单和演唱详情。'
  },
  xiaosonglu: {
    key: 'xiaosonglu',
    roomId: '1727071052',
    name: '小松绿',
    title: '小松绿歌单',
    subtitle: '小松绿唱过的歌都在这里',
    orderPrefix: '点歌 ',
    sourceType: 'local-json',
    sourceLabel: '小松绿直播回放识歌（本地数据）',
    songDataUrl: 'data/xiaosonglu/song_catalog.json',
    historyDataUrl: 'data/xiaosonglu/history_index.json',
    detailDataUrl: 'data/xiaosonglu/song_details.json',
    audioIndexDataUrl: 'data/xiaosonglu/audio_index.json',
    cutInfoDataUrl: 'data/xiaosonglu/song_cut_info.json',
    historyPageSize: 30,
    supportsHistory: true,
    supportsFavorites: true,
    supportsRemoteDetails: false,
    placeholder: false,
    notes: '通过小松绿 B 站直播回放识别唱歌片段，聚合为本地歌单与历史数据。'
  }
};

const ROOM_ORDER = ['miting', 'xiaosonglu'];
const SUPPORTED_ROOM_IDS = ROOM_ORDER.map(key => ROOM_CONFIGS[key].roomId);
const BILIBILI_ROOM_RE = /^https:\/\/live\.bilibili\.com\/(\d+)/i;

// Keep legacy/localStorage data on the same language tag vocabulary as the
// generated ledger. Delimiters are preserved for composite labels.
const LANGUAGE_TAG_ALIASES = Object.freeze({ '日语': '日文', '英语': '英文' });
const LANGUAGE_SEPARATOR_RE = /([、,，/／|｜])/u;
function normalizeLanguageTag(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return text.split(LANGUAGE_SEPARATOR_RE).map(part => {
    if (LANGUAGE_SEPARATOR_RE.test(part)) return part;
    const token = part.trim();
    return LANGUAGE_TAG_ALIASES[token] || token;
  }).join('');
}

// A composite label such as “日文/英文” still describes a single song, but the
// filter must treat each component as its own tag: choosing 日文 has to surface
// the songs labelled “日文/英文” and “中文/日文” alike.
function splitLanguageTags(value) {
  const normalized = normalizeLanguageTag(value);
  if (!normalized) return [];
  const seen = new Set();
  return normalized
    .split(LANGUAGE_SEPARATOR_RE)
    .map(part => part.trim())
    .filter(part => part && !LANGUAGE_SEPARATOR_RE.test(part) && !seen.has(part) && seen.add(part));
}

// Filter helper: a song matches when any of its language components is selected,
// so picking 日文 also keeps songs labelled “日文/英文”.
function songMatchesLanguageFilter(songLanguage, selectedLanguages) {
  const wanted = new Set((selectedLanguages || []).flatMap(value => splitLanguageTags(value)));
  if (wanted.size === 0) return true;
  return splitLanguageTags(songLanguage).some(lang => wanted.has(lang));
}

// Keep legacy/localStorage type labels deduplicated without guessing broad
// categories. Ambiguous labels such as “虚拟歌手” must be resolved during review.
const TYPE_TAG_ALIASES = Object.freeze({});
const TYPE_TAG_SEPARATOR_RE = /[、,，/／|｜]/u;
function normalizeTypeTags(value) {
  const values = Array.isArray(value) ? value : [value];
  const seen = new Set();
  return values
    .flatMap(item => String(item ?? '').split(TYPE_TAG_SEPARATOR_RE))
    .map(item => TYPE_TAG_ALIASES[item.trim()] || item.trim())
    .filter(item => item && !seen.has(item) && seen.add(item))
    .join('、');
}

function getRoomConfig(roomKey) {
  return ROOM_CONFIGS[roomKey] || ROOM_CONFIGS.miting;
}

function getRoomKeyById(roomId) {
  const id = String(roomId || '').trim();
  return ROOM_ORDER.find(key => ROOM_CONFIGS[key].roomId === id) || null;
}

function detectRoomFromUrl(url) {
  const text = String(url || '');
  const match = text.match(BILIBILI_ROOM_RE);
  if (!match) {
    return { roomKey: null, roomId: null, supported: false };
  }
  const roomId = match[1];
  const roomKey = getRoomKeyById(roomId);
  return {
    roomKey,
    roomId,
    supported: !!roomKey
  };
}

function getStorageKeys(roomKey) {
  const key = roomKey || 'default';
  return {
    songCache: `songCache:${key}`,
    songCacheTime: `songCacheTime:${key}`,
    favorites: `favorites:${key}`,
    callwords: `callwords:${key}`,
    historyCache: `historyCache:${key}`,
    historyCacheTime: `historyCacheTime:${key}`,
    bubblePosition: `bubblePosition:${key}`,
    settings: 'settings:global'
  };
}

function normalizeRoomSong(raw, index) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const songId = src.song_id != null && src.song_id !== '' ? Number(src.song_id) : index + 1;
  return {
    song_id: Number.isFinite(songId) ? songId : index + 1,
    song_name: src.song_name || src.display_song_name || src.row_key || '',
    display_song_name: src.display_song_name || src.song_name || src.row_key || '',
    artist: src.artist || '',
    artist_search: src.artist_search || '',
    feat_artist: src.feat_artist || '',
    remark: src.remark || '',
    tone: src.tone === undefined ? '' : src.tone,
    language: normalizeLanguageTag(src.language || ''),
    type: normalizeTypeTags(src.type || ''),
    identification: src.identification || '',
    display_version: src.display_version || '',
    search_name: src.search_name || '',
    cut_link: src.cut_link || '',
    sing_count: src.sing_count == null || src.sing_count === '' ? 0 : Number(src.sing_count),
    status_labels: src.status_labels || '',
    last_sing_at: src.last_sing_at || '',
    row_key: src.row_key || src.song_name || src.display_song_name || String(songId)
  };
}

function getFavoriteKey(song) {
  if (!song) return '';
  // 中意存档跨直播间通用：优先使用稳定的唯一曲目键（row_key / song_name），避免多版本同名歌撞键
  const name = String(song.row_key || song.song_name || song.display_song_name || '').trim();
  return name ? `name:${name}` : '';
}

function getLegacyFavoriteKey(song) {
  if (!song) return '';
  const displayName = String(song.display_song_name || '').trim();
  if (!displayName) return '';
  const legacyKey = `name:${displayName}`;
  return legacyKey !== getFavoriteKey(song) ? legacyKey : '';
}

function isLockedSong(song) {
  const identification = String(song && song.identification || '').trim();
  const type = String(song && song.type || '').trim();
  return identification === '锁定' || type === '锁定';
}

function isBannedSong(song) {
  const identification = String(song && song.identification || '').trim();
  const type = String(song && song.type || '').trim();
  return identification === '禁曲' || type === '禁曲';
}

function canFavoriteSong(song) {
  return !!getFavoriteKey(song) && !isLockedSong(song) && !isBannedSong(song);
}
