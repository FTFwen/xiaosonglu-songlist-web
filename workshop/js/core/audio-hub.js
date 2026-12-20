/**
 * workshop/js/core/audio-hub.js
 * Persistent out-of-grid audio singleton:
 *  - Preserves `mobile_card_playback.test.mjs` contracts (`AUDIO_ASSET_VERSION = '4'`, hex version check, `audioAbs`)
 *  - Loads `song_catalog.json` (457) + `audio_index.json?v=4` (456 playable via `row_key || song_name || display_song_name`)
 *  - 4 verified mood channels (`healing`, `genki-jp`, `cnv-gufeng`, `roam` Fisher-Yates) + CORS-simple `/api/fav/<name>`
 *  - Cross-tab `AUDIO_CLAIM` single-active lease (250ms smooth fade pause, ZERO auto-play on boot)
 *  - 2-skip `onerror` circuit breaker, race-safe `playRequestId`, MediaSession, ducking callbacks, `window.playWorkshopSong`
 */

import { store } from '#core/store';
import { getShanghaiDateKey } from '#core/lunar-solar';
import { sanitizeHttpUrl } from '#core/url-safety';
import { showToast } from '#core/dialog-utils';

export const AUDIO_ASSET_VERSION = '4';

export const PLAY_MODES = Object.freeze(['shuffle', 'order', 'loop-one']);
const VALID_PLAY_MODES = new Set(PLAY_MODES);
const MAX_LIKED_IDS = 500;

export const MOOD_CHANNELS = Object.freeze([
  Object.freeze({ id: 'healing', label: '治愈抒情', desc: '华语抒情、民谣与温暖流行' }),
  Object.freeze({ id: 'genki-jp', label: '元气日系', desc: 'J-Pop、动画、偶像与日V' }),
  Object.freeze({ id: 'cnv-gufeng', label: '中V / 古风', desc: '中V、国风与古风翻唱' }),
  Object.freeze({ id: 'roam', label: '全库漫游', desc: '456 首洗牌随机漫游' }),
  Object.freeze({ id: 'liked', label: '我的红心', desc: '本地红心收藏曲目' }),
  Object.freeze({ id: 'fav', label: '云端中意', desc: '只读导入主站中意清单' }),
]);

/**
 * Canonical stable song identifier used for local heart favorites and queue matching.
 */
export function getSongId(song) {
  if (!song) return '';
  if (typeof song === 'string') return song.trim();
  const raw =
    song.id ||
    song.audio_id ||
    song.song_name ||
    song.display_song_name ||
    song.row_key ||
    (song.song_id != null ? String(song.song_id) : '');
  return String(raw || '').trim();
}

function sameSong(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.song_id != null && b.song_id != null && a.song_id === b.song_id) return true;
  const idA = getSongId(a);
  const idB = getSongId(b);
  return Boolean(idA && idB && idA === idB);
}

/**
 * Resolve a relative audio path (`assets/audio/song_xx.m4a?v=...`) to an absolute `viridis.love` URL
 * with strict 12-64 hex hash verification and `AUDIO_ASSET_VERSION` cache-bust fallback.
 */
export function audioAbs(audioRel) {
  if (!audioRel || typeof audioRel !== 'string') return '';
  const trimmed = audioRel.trim();
  if (!trimmed || (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^https?:/i.test(trimmed))) return '';
  const rawUrl = trimmed.startsWith('http')
    ? trimmed
    : ('https://viridis.love/' + trimmed.replace(/^\.?\//, ''));
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (url.pathname.startsWith('/assets/audio/')) {
      const suppliedVersion = url.searchParams.get('v') || '';
      if (!/^[0-9a-f]{12,64}$/i.test(suppliedVersion)) url.searchParams.set('v', AUDIO_ASSET_VERSION);
    }
    return url.href;
  } catch (_) {
    return '';
  }
}

function isLockedSong(song) {
  const identification = String((song && song.identification) || '').trim();
  const type = String((song && song.type) || '').trim();
  return identification === '锁定' || type === '锁定';
}

function isBannedSong(song) {
  const identification = String((song && song.identification) || '').trim();
  const type = String((song && song.type) || '').trim();
  return identification === '禁曲' || type === '禁曲';
}

function fisherYatesShuffle(list, avoidFirstId = null) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  if (avoidFirstId != null && arr.length > 1 && arr[0].song_id === avoidFirstId) {
    const swapIdx = 1 + Math.floor(Math.random() * (arr.length - 1));
    [arr[0], arr[swapIdx]] = [arr[swapIdx], arr[0]];
  }
  return arr;
}

function fnv1aHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Verified 456-song mood predicates (§5.2)
const RE_HEALING_TYPE = /(抒情|民谣|华语经典|经典|影视)/;
const RE_JP_LANG = /(日文|日语)/;
const RE_GENKI_JP_TYPE = /(J-Pop|动画|动漫|偶像|LoveLive|日V|Project SEKAI|少女歌剧|学园偶像大师|HoneyWorks|AKB48|SNH48)/;
const RE_CNV_GUFENG_TYPE = /(中V|中文Vocaloid|中文V家|Synthesizer V|古风|国风|忘川风华录|洛天依|时之歌|平行四界|ACE|X Studio|UTAU)/;

function filterByMood(playableSongs, mood) {
  if (mood === 'healing') {
    return playableSongs.filter(
      (s) => RE_HEALING_TYPE.test(s.type || '') || ((s.language || '').includes('中文') && s.type === '流行')
    );
  }
  if (mood === 'genki-jp') {
    return playableSongs.filter(
      (s) => RE_JP_LANG.test(s.language || '') || RE_GENKI_JP_TYPE.test(s.type || '')
    );
  }
  if (mood === 'cnv-gufeng') {
    return playableSongs.filter(
      (s) => !RE_JP_LANG.test(s.language || '') && RE_CNV_GUFENG_TYPE.test(s.type || '')
    );
  }
  return playableSongs;
}

// ===== AudioHub Singleton State =====
const audio = typeof Audio === 'function' ? new Audio() : null;
if (audio) {
  audio.preload = 'none';
}

let allSongs = [];
let audioMap = {};
let playableSongs = [];
let favSongs = [];
let catalogLoaded = false;
let loadPromise = null;

let songDetailsCache = null;
let songDetailsPromise = null;

let currentMood = 'healing';
let playMode = 'shuffle';
let likedIds = [];
let likedIdSet = new Set();
let favArchiveName = '';
let volume = 0.75;
let queue = [];
let queueIndex = -1;
let currentSong = null;

let isPlaying = false;
let wantedPlaying = false;
let isBuffering = false;
let currentTime = 0;
let duration = 0;
let lastError = '';

let playRequestId = 0;
let consecutiveErrors = 0;
let errorSkipTimer = null;
let fadeRafId = null;

const subscribers = new Set();
const duckingCallbacks = new Set();
let busBound = false;
let prefsSynced = false;

function getAudioRel(song) {
  if (!song || !audioMap) return '';
  return (
    audioMap[song.row_key] ||
    audioMap[song.song_name] ||
    audioMap[song.display_song_name] ||
    ''
  );
}

function songDisplayTitle(song) {
  if (!song) return '';
  return song.display_song_name || song.song_name || song.row_key || '未知曲目';
}

function getSnapshot() {
  return {
    loaded: catalogLoaded,
    totalCount: allSongs.length,
    playableCount: playableSongs.length,
    mood: currentMood,
    playMode,
    likedIds: [...likedIds],
    favArchiveName,
    volume,
    isPlaying,
    wantedPlaying,
    isBuffering,
    currentSong,
    currentTime,
    duration,
    queue: [...queue],
    queueIndex,
    error: lastError,
  };
}

let lastRadioEventPlaying = false;
let lastRadioEventSongKey = '';
let lastRadioEventSongRef = null;

function emitRadioStateIfChanged() {
  const playingNow = Boolean(isPlaying);
  const songNow = currentSong || null;
  const songKeyNow = songNow ? getSongId(songNow) : '';
  const playingChanged = playingNow !== lastRadioEventPlaying;
  const trackChangedWhilePlaying =
    playingNow &&
    (songKeyNow !== lastRadioEventSongKey || (songKeyNow === '' && songNow !== lastRadioEventSongRef));

  if (!playingChanged && !trackChangedWhilePlaying) return;

  lastRadioEventPlaying = playingNow;
  lastRadioEventSongKey = songKeyNow;
  lastRadioEventSongRef = songNow;

  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent('xsl-radio-state', {
        detail: { isPlaying: playingNow, song: songNow },
      })
    );
  }
}

function emitState() {
  const snap = getSnapshot();
  for (const fn of subscribers) {
    try {
      fn(snap);
    } catch (err) {
      console.warn('[AudioHub] subscriber error:', err);
    }
  }
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('xsl-audio-state', { detail: snap }));
  }
  emitRadioStateIfChanged();
}

function emitDucking(duckingActive) {
  for (const fn of duckingCallbacks) {
    try {
      fn(Boolean(duckingActive));
    } catch (err) {
      console.warn('[AudioHub] ducking listener error:', err);
    }
  }
}

function clearTimers() {
  if (errorSkipTimer) {
    clearTimeout(errorSkipTimer);
    errorSkipTimer = null;
  }
  if (fadeRafId && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(fadeRafId);
    fadeRafId = null;
  }
}

function updateMediaSession() {
  if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
  try {
    if (currentSong && typeof MediaMetadata === 'function') {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: songDisplayTitle(currentSong),
        artist: currentSong.artist || '小松绿',
        album: '小松绿 · 林间电台',
      });
    }
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  } catch (_) {}
}

function bindMediaSessionHandlers() {
  if (typeof navigator === 'undefined' || !navigator.mediaSession) return;
  const actions = {
    play: () => audioHub.togglePlay(),
    pause: () => audioHub.pause(),
    previoustrack: () => audioHub.prev(),
    nexttrack: () => audioHub.next(),
    seekto: (details) => {
      if (audio && Number.isFinite(details?.seekTime) && Number.isFinite(audio.duration) && audio.duration > 0) {
        audio.currentTime = Math.max(0, Math.min(details.seekTime, audio.duration));
      }
    },
  };
  for (const [action, handler] of Object.entries(actions)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (_) {}
  }
}

function getLikedPlayableSongs() {
  if (likedIdSet.size === 0 || playableSongs.length === 0) return [];
  return playableSongs.filter((s) => likedIdSet.has(getSongId(s)));
}

function rebuildQueueForMood(mood, preserveCurrentSong = true) {
  let effectiveMood = mood;
  if (effectiveMood === 'fav' && favSongs.length === 0) {
    effectiveMood = 'roam';
  }

  let pool;
  if (effectiveMood === 'fav') {
    pool = [...favSongs];
  } else if (effectiveMood === 'liked') {
    pool = getLikedPlayableSongs();
    if (pool.length === 0) {
      queue = [];
      queueIndex = -1;
      if (!preserveCurrentSong) {
        currentSong = null;
      }
      return;
    }
  } else {
    pool = filterByMood(playableSongs, effectiveMood);
  }

  const list = pool.length > 0 ? pool : playableSongs;
  const ordered =
    playMode === 'order'
      ? [...list]
      : fisherYatesShuffle(list, currentSong?.song_id);

  if (preserveCurrentSong && currentSong) {
    const existingIdx = ordered.findIndex((s) => sameSong(s, currentSong));
    if (existingIdx >= 0) {
      queue = ordered;
      queueIndex = existingIdx;
      return;
    }
    if (effectiveMood === 'liked') {
      queue = ordered;
      queueIndex = -1;
      return;
    }
    queue = [currentSong, ...ordered];
    queueIndex = 0;
    return;
  }

  queue = ordered;
  queueIndex = queue.length > 0 ? 0 : -1;
  if (!preserveCurrentSong || !currentSong) {
    currentSong = queue[0] || null;
  }
}

function applyLikedIdsList(rawList) {
  const next = [];
  const nextSet = new Set();
  if (Array.isArray(rawList)) {
    for (const rawId of rawList) {
      const clean = String(rawId || '').trim();
      if (clean && !nextSet.has(clean)) {
        nextSet.add(clean);
        next.push(clean);
        if (next.length >= MAX_LIKED_IDS) break;
      }
    }
  }
  likedIds = next;
  likedIdSet = nextSet;
}

function syncPrefsFromStore() {
  try {
    const radioPrefs = store.getState()?.userData?.radio;
    if (radioPrefs) {
      applyLikedIdsList(radioPrefs.likedIds);
      if (typeof radioPrefs.playMode === 'string' && VALID_PLAY_MODES.has(radioPrefs.playMode)) {
        playMode = radioPrefs.playMode;
      }
      if (typeof radioPrefs.mood === 'string' && MOOD_CHANNELS.some((c) => c.id === radioPrefs.mood)) {
        if (radioPrefs.mood === 'fav' && favSongs.length === 0) {
          currentMood = 'roam';
        } else if (radioPrefs.mood === 'liked' && likedIds.length === 0) {
          currentMood = 'roam';
        } else {
          currentMood = radioPrefs.mood;
        }
      }
      if (Number.isFinite(Number(radioPrefs.volume))) {
        volume = Math.max(0, Math.min(1, Number(radioPrefs.volume)));
        if (audio) audio.volume = volume;
      }
      if (typeof radioPrefs.favArchiveName === 'string') {
        favArchiveName = radioPrefs.favArchiveName;
      }
      prefsSynced = true;
    }
  } catch (_) {}
}

function ensurePrefsSynced() {
  if (!prefsSynced) {
    syncPrefsFromStore();
  }
}

function ensureBusBinding() {
  if (busBound) return;
  busBound = true;
  store.onBusMessage((msg) => {
    if (msg && msg.type === 'AUDIO_CLAIM') {
      if (isPlaying || wantedPlaying) {
        audioHub.pause(250);
      }
    }
  });
  store.subscribe((nextState, meta) => {
    if (!meta || (meta.source !== 'remote' && meta.source !== 'import')) return;
    const radioPrefs = nextState?.userData?.radio;
    if (!radioPrefs) return;
    applyLikedIdsList(radioPrefs.likedIds);
    if (VALID_PLAY_MODES.has(radioPrefs.playMode)) {
      playMode = radioPrefs.playMode;
    }
    if (Number.isFinite(Number(radioPrefs.volume))) {
      volume = Math.max(0, Math.min(1, Number(radioPrefs.volume)));
      if (audio) audio.volume = volume;
    }
    if (typeof radioPrefs.favArchiveName === 'string') {
      favArchiveName = radioPrefs.favArchiveName;
    }
    if (currentMood === 'liked' && catalogLoaded) {
      rebuildQueueForMood('liked', true);
    }
    emitState();
  });
}

function startAudioPlayback(song, { claimLease = true, isRetrySkip = false } = {}) {
  if (!audio || !song) return false;
  const rel = getAudioRel(song);
  const absUrl = audioAbs(rel);
  if (!absUrl) {
    showToast(`《${songDisplayTitle(song)}》暂未收录音频 🎵`);
    return false;
  }

  clearTimers();
  if (!isRetrySkip) consecutiveErrors = 0;

  ensureBusBinding();
  if (claimLease) {
    store.notifyAudioClaim({ source: 'radio' });
  }

  const reqId = ++playRequestId;
  currentSong = song;
  wantedPlaying = true;
  isBuffering = true;
  lastError = '';

  if (audio.src !== absUrl) {
    audio.src = absUrl;
    currentTime = 0;
    duration = 0;
  }
  audio.volume = volume;

  emitState();

  const playPromise = audio.play();
  if (playPromise && typeof playPromise.then === 'function') {
    playPromise
      .then(() => {
        if (reqId !== playRequestId || !wantedPlaying) {
          audio.pause();
          return;
        }
        isBuffering = false;
        isPlaying = true;
        consecutiveErrors = 0;
        updateMediaSession();
        emitDucking(true);
        emitState();
      })
      .catch((err) => {
        if (reqId !== playRequestId) return;
        isBuffering = false;
        isPlaying = false;
        if (err && err.name === 'AbortError') {
          emitState();
          return;
        }
        wantedPlaying = false;
        lastError = err?.message || '播放被浏览器拦截';
        emitDucking(false);
        emitState();
        showToast(`音频播放受阻，请再次点击播放 🎵`);
      });
  }
  return true;
}

// Wire HTMLAudioElement lifecycle events once
if (audio) {
  audio.addEventListener('playing', () => {
    isBuffering = false;
    isPlaying = true;
    consecutiveErrors = 0;
    lastError = '';
    updateMediaSession();
    emitDucking(true);
    emitState();
  });

  audio.addEventListener('pause', () => {
    if (!audio.paused) return;
    isPlaying = false;
    isBuffering = false;
    wantedPlaying = false;
    updateMediaSession();
    emitDucking(false);
    emitState();
  });

  audio.addEventListener('waiting', () => {
    if (wantedPlaying) {
      isBuffering = true;
      emitState();
    }
  });

  audio.addEventListener('timeupdate', () => {
    currentTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    emitState();
  });

  audio.addEventListener('loadedmetadata', () => {
    duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    emitState();
  });

  audio.addEventListener('ended', () => {
    isPlaying = false;
    emitDucking(false);
    emitRadioStateIfChanged();
    if (playMode === 'loop-one' && currentSong) {
      try {
        audio.currentTime = 0;
      } catch (_) {}
      currentTime = 0;
      startAudioPlayback(currentSong, { claimLease: false });
      return;
    }
    audioHub.next({ auto: true });
  });

  audio.addEventListener('error', () => {
    isPlaying = false;
    isBuffering = false;
    emitDucking(false);

    if (!wantedPlaying) {
      emitState();
      return;
    }

    consecutiveErrors += 1;
    if (consecutiveErrors <= 2 && queue.length > 1) {
      lastError = `《${songDisplayTitle(currentSong)}》加载异常，正在尝试下一首…`;
      emitState();
      clearTimers();
      errorSkipTimer = setTimeout(() => {
        errorSkipTimer = null;
        if (!wantedPlaying) return;
        audioHub.next({ auto: true, isRetrySkip: true });
      }, 1500);
    } else {
      wantedPlaying = false;
      lastError = '连续多首音频加载失败，请检查网络后再试';
      emitState();
      showToast('连续多首音频加载失败，请检查网络后再试 🎵');
    }
  });

  bindMediaSessionHandlers();
}

export const audioHub = {
  async loadCatalog() {
    if (catalogLoaded) return { songs: allSongs, playable: playableSongs, audioMap };
    if (loadPromise) return loadPromise;

    syncPrefsFromStore();
    ensureBusBinding();

    loadPromise = (async () => {
      try {
        const [catRes, idxRes] = await Promise.all([
          fetch('data/xiaosonglu/song_catalog.json', { cache: 'no-cache' }),
          fetch(`data/xiaosonglu/audio_index.json?v=${AUDIO_ASSET_VERSION}`, { cache: 'no-cache' }),
        ]);

        if (catRes.ok) {
          const catJson = await catRes.json();
          allSongs = Array.isArray(catJson?.songs) ? catJson.songs : [];
        }
        if (idxRes.ok) {
          const idxJson = await idxRes.json();
          audioMap = (idxJson && typeof idxJson.audios === 'object' && idxJson.audios) || {};
        }

        playableSongs = allSongs.filter((s) => this.hasPlayableAudio(s));
        catalogLoaded = true;

        rebuildQueueForMood(currentMood, false);
        if (!currentSong && playableSongs.length > 0) {
          currentSong = this.getSongOfTheDay() || playableSongs[0];
          const idx = queue.findIndex((s) => s.song_id === currentSong.song_id);
          if (idx >= 0) queueIndex = idx;
        }

        emitState();
        return { songs: allSongs, playable: playableSongs, audioMap };
      } catch (err) {
        console.warn('[AudioHub] Catalog load error:', err);
        lastError = '曲库数据加载失败';
        emitState();
        return { songs: allSongs, playable: playableSongs, audioMap };
      } finally {
        loadPromise = null;
      }
    })();

    return loadPromise;
  },

  getCatalog() {
    return allSongs;
  },

  getPlayableSongs() {
    return playableSongs;
  },

  hasPlayableAudio(song) {
    if (!song || isLockedSong(song) || isBannedSong(song)) return false;
    return Boolean(getAudioRel(song));
  },

  getAudioUrl(song) {
    if (!this.hasPlayableAudio(song)) return '';
    return audioAbs(getAudioRel(song));
  },

  getSongId(song) {
    return getSongId(song);
  },

  getChannelSongs(mood = currentMood) {
    ensurePrefsSynced();
    if (mood === 'liked') return getLikedPlayableSongs();
    if (mood === 'fav') return favSongs.length > 0 ? [...favSongs] : [...playableSongs];
    return filterByMood(playableSongs, mood);
  },

  getSongOfTheDay() {
    if (playableSongs.length === 0) return null;
    const key = `xsl-sotd-${getShanghaiDateKey()}`;
    return playableSongs[fnv1aHash(key) % playableSongs.length];
  },

  getState() {
    ensurePrefsSynced();
    return getSnapshot();
  },

  setPlayMode(mode) {
    ensurePrefsSynced();
    if (!VALID_PLAY_MODES.has(mode)) return false;
    if (playMode === mode) return playMode;
    playMode = mode;

    if (catalogLoaded && (mode === 'order' || mode === 'shuffle')) {
      rebuildQueueForMood(currentMood, true);
    }

    try {
      store.updateSlice('userData.radio', (prev) => ({ ...prev, playMode }));
    } catch (_) {}
    emitState();
    return playMode;
  },

  cyclePlayMode() {
    ensurePrefsSynced();
    const curIdx = PLAY_MODES.indexOf(playMode);
    const nextMode = PLAY_MODES[(curIdx + 1) % PLAY_MODES.length];
    return this.setPlayMode(nextMode);
  },

  getLikedIds() {
    ensurePrefsSynced();
    return [...likedIds];
  },

  isLiked(song) {
    ensurePrefsSynced();
    const id = getSongId(song);
    return Boolean(id && likedIdSet.has(id));
  },

  toggleLike(song) {
    ensurePrefsSynced();
    const id = getSongId(song);
    if (!id) return false;

    let nowLiked;
    if (likedIdSet.has(id)) {
      likedIdSet.delete(id);
      likedIds = likedIds.filter((item) => item !== id);
      nowLiked = false;
    } else {
      likedIdSet.add(id);
      likedIds = [id, ...likedIds].slice(0, MAX_LIKED_IDS);
      nowLiked = true;
    }

    try {
      store.updateSlice('userData.radio', (prev) => ({
        ...prev,
        likedIds: [...likedIds],
      }));
    } catch (_) {}

    if (currentMood === 'liked' && catalogLoaded) {
      rebuildQueueForMood('liked', true);
    }

    emitState();
    return nowLiked;
  },

  async playAtQueueIndex(idx) {
    if (!catalogLoaded) await this.loadCatalog();
    const i = Math.floor(Number(idx));
    if (!Number.isInteger(i) || i < 0 || i >= queue.length) return false;
    const target = queue[i];
    if (!target || !this.hasPlayableAudio(target)) {
      showToast(`《${songDisplayTitle(target) || '该曲目'}》暂未收录可播音频 🎵`);
      return false;
    }
    queueIndex = i;
    return startAudioPlayback(target, { claimLease: true });
  },

  async playSongFromCatalog(song) {
    if (!catalogLoaded) await this.loadCatalog();
    if (!song) return false;

    // Allow passing a song_id, canonical ID, or song_name string for convenience
    let target = song;
    if (typeof song === 'string') {
      const q = song.trim();
      target =
        playableSongs.find((s) => getSongId(s) === q || s.song_name === q || s.display_song_name === q || s.row_key === q) ||
        playableSongs.find((s) => (s.display_song_name || '').includes(q) || (s.song_name || '').includes(q));
    } else if (typeof song === 'number') {
      target = playableSongs.find((s) => s.song_id === song);
    }

    if (!target || !this.hasPlayableAudio(target)) {
      const title = typeof song === 'string' ? song : songDisplayTitle(song);
      showToast(`《${title || '该曲目'}》暂未收录可播音频 🎵`);
      return false;
    }

    if (queue.length === 0) {
      rebuildQueueForMood(currentMood, false);
    }

    const idx = queue.findIndex((s) => sameSong(s, target));
    if (idx >= 0) {
      queueIndex = idx;
    } else {
      const insertAt = queueIndex >= 0 ? queueIndex + 1 : 0;
      queue.splice(insertAt, 0, target);
      queueIndex = insertAt;
    }

    return startAudioPlayback(target, { claimLease: true });
  },

  async playSong(song) {
    return this.playSongFromCatalog(song);
  },

  async togglePlay() {
    if (!catalogLoaded) await this.loadCatalog();
    if (isPlaying || wantedPlaying) {
      this.pause();
      return false;
    }
    if (!currentSong) {
      if (queue.length === 0) rebuildQueueForMood(currentMood, false);
      currentSong = queue[queueIndex >= 0 ? queueIndex : 0] || playableSongs[0] || null;
    }
    if (!currentSong) {
      showToast('曲库暂未就绪，请稍后再试 🎵');
      return false;
    }
    return startAudioPlayback(currentSong, { claimLease: true });
  },

  async next({ auto = false, isRetrySkip = false } = {}) {
    if (!catalogLoaded) await this.loadCatalog();
    if (queue.length === 0) {
      if (currentMood === 'liked' && getLikedPlayableSongs().length === 0) {
        currentMood = 'roam';
      }
      rebuildQueueForMood(currentMood, false);
    }
    if (queue.length === 0) return false;

    const shouldPlay = isPlaying || wantedPlaying || auto;
    if (queueIndex + 1 >= queue.length) {
      if (playMode === 'shuffle') {
        // Reshuffle at end of cycle so Fisher-Yates stays fresh with zero immediate repeat
        const lastId = currentSong?.song_id;
        queue = fisherYatesShuffle(queue, lastId);
      }
      queueIndex = 0;
    } else {
      queueIndex += 1;
    }
    currentSong = queue[queueIndex];

    if (shouldPlay) {
      return startAudioPlayback(currentSong, { claimLease: !auto, isRetrySkip });
    }
    currentTime = 0;
    duration = 0;
    emitState();
    return true;
  },

  async prev() {
    if (!catalogLoaded) await this.loadCatalog();
    if (queue.length === 0) {
      if (currentMood === 'liked' && getLikedPlayableSongs().length === 0) {
        currentMood = 'roam';
      }
      rebuildQueueForMood(currentMood, false);
    }
    if (queue.length === 0) return false;

    const shouldPlay = isPlaying || wantedPlaying;
    queueIndex = queueIndex <= 0 ? queue.length - 1 : (queueIndex - 1) % queue.length;
    currentSong = queue[queueIndex];

    if (shouldPlay) {
      return startAudioPlayback(currentSong, { claimLease: true });
    }
    currentTime = 0;
    duration = 0;
    emitState();
    return true;
  },

  async setMood(mood) {
    if (!MOOD_CHANNELS.some((c) => c.id === mood)) return false;
    if (!catalogLoaded) await this.loadCatalog();

    if (mood === 'fav' && favSongs.length === 0) {
      if (favArchiveName) {
        const res = await this.importFavArchive(favArchiveName);
        if (res.ok) return true;
      }
      currentMood = 'roam';
    } else if (mood === 'liked') {
      const likedPool = getLikedPlayableSongs();
      if (likedPool.length === 0) {
        showToast('还没有红心收藏歌曲，点击爱心即可收藏 ♥');
        return false;
      }
      currentMood = 'liked';
    } else {
      currentMood = mood;
    }

    const wasPlaying = isPlaying || wantedPlaying;
    rebuildQueueForMood(currentMood, false);

    try {
      store.updateSlice('userData.radio', (prev) => ({ ...prev, mood: currentMood }), { debounceMs: 200 });
    } catch (_) {}

    if (wasPlaying && currentSong) {
      startAudioPlayback(currentSong, { claimLease: false });
    } else {
      emitState();
    }
    return true;
  },

  setVolume(v) {
    const nextVol = Math.max(0, Math.min(1, Number(v)));
    if (!Number.isFinite(nextVol)) return;
    volume = Number(nextVol.toFixed(2));
    if (audio) audio.volume = volume;
    try {
      store.updateSlice('userData.radio', (prev) => ({ ...prev, volume }), { debounceMs: 250 });
    } catch (_) {}
    emitState();
  },

  seekTo(pct) {
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    const clamped = Math.max(0, Math.min(100, Number(pct)));
    if (!Number.isFinite(clamped)) return;
    audio.currentTime = (clamped / 100) * audio.duration;
    currentTime = audio.currentTime;
    emitState();
  },

  pause(fadeMs = 0) {
    clearTimers();
    playRequestId += 1;
    wantedPlaying = false;
    isBuffering = false;

    if (!audio) {
      isPlaying = false;
      emitDucking(false);
      emitState();
      return;
    }

    if (fadeMs > 0 && !audio.paused && typeof requestAnimationFrame === 'function') {
      const startVol = audio.volume;
      const startTs = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - startTs) / fadeMs);
        audio.volume = Math.max(0, startVol * (1 - t));
        if (t < 1 && !wantedPlaying) {
          fadeRafId = requestAnimationFrame(step);
        } else {
          fadeRafId = null;
          if (!wantedPlaying) {
            audio.pause();
            audio.volume = volume;
            isPlaying = false;
            updateMediaSession();
            emitDucking(false);
            emitState();
          }
        }
      };
      fadeRafId = requestAnimationFrame(step);
      return;
    }

    audio.pause();
    audio.volume = volume;
    isPlaying = false;
    updateMediaSession();
    emitDucking(false);
    emitState();
  },

  stopAll() {
    this.pause(0);
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('xsl-audio-stop-all'));
    }
  },

  /**
   * Read-only CORS simple request to `https://viridis.love/api/fav/<name>`.
   * STRICTLY sends only `headers: { accept: 'application/json' }` and `cache: 'no-store'`
   * (no custom headers / no Content-Type / no Cache-Control header -> zero OPTIONS preflight).
   */
  async importFavArchive(name) {
    const cleanName = String(name || '').trim().slice(0, 30);
    if (!cleanName || /[\\/\u0000-\u001f\u007f]/.test(cleanName)) {
      return { ok: false, count: 0, error: '请输入有效的云端中意清单名称' };
    }
    if (!catalogLoaded) await this.loadCatalog();

    try {
      const url = `https://viridis.love/api/fav/${encodeURIComponent(cleanName)}`;
      const res = await fetch(url, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (res.status === 404) {
        return { ok: false, count: 0, error: `未找到名为「${cleanName}」的中意清单` };
      }
      if (!res.ok) {
        return { ok: false, count: 0, error: `读取失败 (HTTP ${res.status})` };
      }
      const data = await res.json();
      const rawSongsMap = data && typeof data.songs === 'object' && !Array.isArray(data.songs)
        ? data.songs
        : null;
      if (!rawSongsMap) {
        return { ok: false, count: 0, error: '清单数据格式异常' };
      }

      // Strip leading "name:" prefix from favorite archive keys
      const wantedNames = new Set();
      for (const [k, val] of Object.entries(rawSongsMap)) {
        if (!val) continue;
        const stripped = String(k).replace(/^name:/, '').trim();
        if (stripped) wantedNames.add(stripped);
      }

      const matched = playableSongs.filter(
        (s) =>
          wantedNames.has(s.display_song_name) ||
          wantedNames.has(s.song_name) ||
          wantedNames.has(s.row_key)
      );

      if (matched.length === 0) {
        favSongs = [];
        if (currentMood === 'fav') {
          currentMood = 'roam';
          rebuildQueueForMood('roam', true);
        }
        emitState();
        return { ok: false, count: 0, error: `清单「${cleanName}」中暂无可播曲目，已保留漫游频道` };
      }

      favSongs = matched;
      favArchiveName = cleanName;
      currentMood = 'fav';
      rebuildQueueForMood('fav', false);

      try {
        store.updateSlice('userData.radio', (prev) => ({
          ...prev,
          mood: 'fav',
          favArchiveName: cleanName,
        }));
      } catch (_) {}

      emitState();
      return { ok: true, count: matched.length, songs: matched };
    } catch (err) {
      console.warn('[AudioHub] importFavArchive failed:', err);
      return { ok: false, count: 0, error: '网络连接异常，无法导入云端中意清单' };
    }
  },

  getSafeCutLink(song) {
    return sanitizeHttpUrl(song?.cut_link || '');
  },

  getSafeLyricsUrl(song) {
    const name = String(song?.song_name || song?.display_song_name || '').trim();
    if (!name) return '';
    return sanitizeHttpUrl(`https://viridis.love/?song=${encodeURIComponent(name)}`);
  },

  /**
   * Lazily fetch `data/xiaosonglu/song_details.json` once on demand (zero startup cost)
   * and return sanitized historical live performance entries for the given song.
   */
  async loadSongDetails(songName) {
    const candidateKeys = [];
    if (songName && typeof songName === 'object') {
      for (const k of [songName.row_key, songName.song_name, songName.display_song_name]) {
        const clean = String(k || '').trim();
        if (clean && !candidateKeys.includes(clean)) candidateKeys.push(clean);
      }
    } else {
      const clean = String(songName || '').trim();
      if (clean) candidateKeys.push(clean);
    }
    if (candidateKeys.length === 0) return [];

    if (!songDetailsCache) {
      if (!songDetailsPromise) {
        songDetailsPromise = (async () => {
          try {
            const res = await fetch('data/xiaosonglu/song_details.json', { cache: 'no-cache' });
            if (!res.ok) return null;
            const json = await res.json();
            if (json && typeof json.bySongKey === 'object' && json.bySongKey) {
              songDetailsCache = json.bySongKey;
              return songDetailsCache;
            }
            return null;
          } catch (_) {
            return null;
          } finally {
            songDetailsPromise = null;
          }
        })();
      }
      await songDetailsPromise;
    }

    if (!songDetailsCache) return [];

    let record = null;
    for (const key of candidateKeys) {
      if (Object.prototype.hasOwnProperty.call(songDetailsCache, key)) {
        record = songDetailsCache[key];
        break;
      }
    }
    if (!record) {
      for (const item of Object.values(songDetailsCache)) {
        if (!item || typeof item !== 'object') continue;
        if (
          candidateKeys.includes(item.song_name) ||
          candidateKeys.includes(item.display_song_name) ||
          candidateKeys.includes(item.row_key)
        ) {
          record = item;
          break;
        }
      }
    }

    if (!record || !Array.isArray(record.entries)) return [];
    return record.entries.map((entry) => ({
      ...entry,
      cut_link: sanitizeHttpUrl(entry?.cut_link || ''),
      replay_url: sanitizeHttpUrl(entry?.replay_url || ''),
    }));
  },

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  },

  onDuckingChange(fn) {
    if (typeof fn !== 'function') return () => {};
    duckingCallbacks.add(fn);
    return () => duckingCallbacks.delete(fn);
  },
};

// Global compatibility bridge for companion / fortune song / legacy integrations
if (typeof window !== 'undefined') {
  window.playWorkshopSong = function playWorkshopSong(name) {
    if (!name) {
      showToast('未指定歌曲');
      return false;
    }
    audioHub.playSong(String(name)).catch((err) => {
      console.warn('[playWorkshopSong]', err);
    });
    return true;
  };
}
