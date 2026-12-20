/**
 * workshop/js/core/specimen-hub.js
 * Bilibili 「小松绿的标本馆」 Fan-Art Data Hub:
 *  - Tier 1: Same-origin live API `/api/specimen?type=draw&limit=100` (3500ms timeout)
 *  - Tier 2: Repo static snapshot `../data/specimen/index.json` (filters `draw` posts with images)
 *  - Tier 3: CORS-enabled production API `https://viridis.love/api/specimen?type=draw&limit=100` (for standalone subdomain)
 *  - Tier 4: Offline fallback to `ALL_ART_WALLPAPERS` (18 official artworks)
 *  - In-memory + lightweight sessionStorage TTL cache (15min, capped payload)
 *  - Strict URL allowlist (`https://*.hdslb.com/` for images/avatars, `https://t.bilibili.com/<id>` for posts)
 *  - Sorting: `'featured'` (weighted likes + recency), `'latest'`, `'random'` (seeded Fisher-Yates)
 */

import { ALL_ART_WALLPAPERS } from '#core/presets';
import { sanitizeHttpUrl } from '#core/url-safety';

const SESSION_CACHE_KEY = 'xsl_specimen_cache_v1';
const CACHE_TTL_MS = 15 * 60 * 1000;
const API_TIMEOUT_MS = 3500;
const SNAPSHOT_TIMEOUT_MS = 4500;
const MAX_CACHED_ITEMS = 120;

const HDSLB_URL_RE = /^https:\/\/[a-z0-9.-]+\.hdslb\.com\//i;
const BILIBILI_POST_RE = /^https:\/\/t\.bilibili\.com\/\d+$/;
const DIGITS_RE = /^\d+$/;

/**
 * Strictly validate a Bilibili CDN image or avatar URL (`https://*.hdslb.com/...`).
 * Returns `''` if invalid or outside the allowlist.
 */
export function sanitizeHdslbUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || !HDSLB_URL_RE.test(trimmed)) return '';
  const safe = sanitizeHttpUrl(trimmed);
  if (!safe || !HDSLB_URL_RE.test(safe)) return '';
  return safe;
}

/**
 * Strictly validate a Bilibili dynamic post URL (`https://t.bilibili.com/<digits>`).
 */
export function sanitizeBilibiliPostUrl(rawUrl, fallbackId = '') {
  const idStr = typeof fallbackId === 'string' && DIGITS_RE.test(fallbackId.trim())
    ? fallbackId.trim()
    : '';
  const candidate = typeof rawUrl === 'string' && BILIBILI_POST_RE.test(rawUrl.trim())
    ? rawUrl.trim()
    : idStr
      ? `https://t.bilibili.com/${idStr}`
      : '';
  if (!candidate || !BILIBILI_POST_RE.test(candidate)) return '';
  const safe = sanitizeHttpUrl(candidate);
  return safe && BILIBILI_POST_RE.test(safe) ? safe : '';
}

function cleanSnippet(raw, maxLen = 64) {
  const firstLine = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) || '';
  if (!firstLine) return '';
  // Strip raw Bilibili emote tags like [星幕回响_甩葱] for cleaner gallery captions
  const stripped = firstLine.replace(/\[[^\[\]\s]{1,24}\]/g, '').replace(/\s{2,}/g, ' ').trim();
  const str = stripped || firstLine;
  return str.length > maxLen ? `${str.slice(0, maxLen - 1)}…` : str;
}

function createTimeoutFetch(url, timeoutMs, opts = {}) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function hashSeed(seed) {
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return (seed >>> 0) || 1;
  }
  const str = String(seed || 'xsl-specimen');
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}

/**
 * Deterministic seeded Fisher-Yates shuffle (Mulberry32 PRNG).
 */
export function seededShuffle(items, seed = 1) {
  const copy = Array.isArray(items) ? items.slice() : [];
  let state = hashSeed(seed);
  const nextRand = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRand() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

/**
 * Normalize a raw specimen API/snapshot item into a safe, clean record.
 * Filters strictly for `type === 'draw'` posts with >= 1 valid `hdslb.com` image.
 */
export function normalizeSpecimenItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.type !== 'draw') return null;
  if (!Array.isArray(raw.images) || raw.images.length === 0) return null;

  const id = typeof raw.id === 'string' && DIGITS_RE.test(raw.id.trim()) ? raw.id.trim() : '';
  if (!id) return null;

  const allImages = [];
  const seenImg = new Set();
  for (const imgUrl of raw.images) {
    const safeImg = sanitizeHdslbUrl(imgUrl);
    if (safeImg && !seenImg.has(safeImg)) {
      seenImg.add(safeImg);
      allImages.push(safeImg);
    }
  }
  if (allImages.length === 0) return null;

  const publishedAt = typeof raw.publishedAt === 'string' ? raw.publishedAt : '';
  const parsedMs = Date.parse(publishedAt);
  const publishedMs = Number.isFinite(parsedMs) ? parsedMs : 0;

  const authorName = String(raw.author?.name || '').trim().slice(0, 40) || '标本馆投稿';
  const authorFace = sanitizeHdslbUrl(raw.author?.face || '');
  const url = sanitizeBilibiliPostUrl(raw.url, id);
  const text = String(raw.text || '').trim().slice(0, 400);
  const title = cleanSnippet(raw.title || text, 64) || `小松绿二创 #${id.slice(-4)}`;

  const likes = Math.max(0, Math.floor(Number(raw.stats?.like) || 0));
  const comments = Math.max(0, Math.floor(Number(raw.stats?.comment) || 0));

  return Object.freeze({
    id,
    title,
    text,
    url,
    publishedAt,
    publishedMs,
    authorName,
    authorFace,
    imageUrl: allImages[0],
    allImages: Object.freeze(allImages),
    imageCount: allImages.length,
    likes,
    comments,
    source: 'specimen',
  });
}

/**
 * Normalize the 18 official artworks from `ALL_ART_WALLPAPERS` into the same unified shape.
 */
export function getOfficialArtworks() {
  const list = Array.isArray(ALL_ART_WALLPAPERS) ? ALL_ART_WALLPAPERS : [];
  return list
    .map((item, idx) => {
      if (!item) return null;
      const src = item.src || (item.file
        ? (item.file.startsWith('assets/') || item.file.startsWith('/') ? item.file : `assets/wallpapers/${item.file}`)
        : '');
      if (!src) return null;
      const title = item.title || item.name || `官方绿图 #${String(idx + 1).padStart(2, '0')}`;
      return Object.freeze({
        id: item.id || `art-${String(idx + 1).padStart(2, '0')}`,
        title,
        text: `小松绿官方画集 · ${title}`,
        url: 'https://viridis.love/',
        publishedAt: '',
        publishedMs: 0,
        authorName: '官方画集',
        authorFace: '',
        imageUrl: src,
        allImages: Object.freeze([src]),
        imageCount: 1,
        likes: 0,
        comments: 0,
        width: Number(item.width) || 0,
        height: Number(item.height) || 0,
        orientation: item.orientation || 'portrait',
        source: 'official',
      });
    })
    .filter(Boolean);
}

/**
 * Sort normalized specimen entries by `'featured'`, `'latest'`, or `'random'`.
 * `'featured'` uses a weighted blend of high likes, comment engagement, and recency
 * so standout fan art shines first while fresh high-quality works also rise naturally.
 */
export function sortSpecimenItems(items, sort = 'featured', seed = 1) {
  const list = Array.isArray(items) ? items.slice() : [];
  if (list.length <= 1) return list;

  if (sort === 'random') {
    return seededShuffle(list, seed);
  }

  if (sort === 'latest') {
    return list.sort((a, b) => {
      if ((b.publishedMs || 0) !== (a.publishedMs || 0)) {
        return (b.publishedMs || 0) - (a.publishedMs || 0);
      }
      if ((b.likes || 0) !== (a.likes || 0)) {
        return (b.likes || 0) - (a.likes || 0);
      }
      return String(b.id).localeCompare(String(a.id));
    });
  }

  // 'featured' (default): likes + comments + recency exponential decay relative to newest post
  let newestMs = 0;
  for (const it of list) {
    if ((it.publishedMs || 0) > newestMs) newestMs = it.publishedMs;
  }
  const refMs = newestMs || Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;

  const scoreItem = (it) => {
    const likesScore = Math.log1p(it.likes || 0) * 2.35;
    const commentScore = Math.log1p(it.comments || 0) * 0.55;
    const ageDays = it.publishedMs > 0 ? Math.max(0, (refMs - it.publishedMs) / DAY_MS) : 365;
    const recencyScore = Math.exp(-ageDays / 75) * 2.1;
    const multiBonus = (it.imageCount || 1) > 1 ? 0.25 : 0;
    // Gently prioritize community fan-artist works over routine self-greeting posts so gallery shines
    const fanBonus = it.authorName !== '小松绿Viridis' ? 1.85 : 0;
    return likesScore + commentScore + recencyScore + multiBonus + fanBonus;
  };

  const ranked = list
    .map((item) => ({ item, score: scoreItem(item) }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (b.item.likes || 0) - (a.item.likes || 0);
    })
    .map((entry) => entry.item);

  // Soft author diversity pass: avoid back-to-back slides by the same author in featured carousel
  const diversified = [];
  const deferred = [];
  for (const item of ranked) {
    const prev1 = diversified[diversified.length - 1];
    const prev2 = diversified[diversified.length - 2];
    if ((prev1 && prev1.authorName === item.authorName) || (prev2 && prev2.authorName === item.authorName)) {
      deferred.push(item);
    } else {
      diversified.push(item);
    }
  }
  return diversified.concat(deferred);
}

function readSessionCache() {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    if (Date.now() - (Number(parsed.ts) || 0) > CACHE_TTL_MS) return null;
    const valid = parsed.items
      .map((item) => {
        // Re-validate cached URLs strictly on read
        const allImages = Array.isArray(item.allImages)
          ? item.allImages.map(sanitizeHdslbUrl).filter(Boolean)
          : [];
        if (allImages.length === 0) return null;
        const url = sanitizeBilibiliPostUrl(item.url, item.id);
        return Object.freeze({
          id: String(item.id || ''),
          title: String(item.title || ''),
          text: String(item.text || ''),
          url,
          publishedAt: String(item.publishedAt || ''),
          publishedMs: Number(item.publishedMs) || 0,
          authorName: String(item.authorName || '标本馆投稿'),
          authorFace: sanitizeHdslbUrl(item.authorFace || ''),
          imageUrl: allImages[0],
          allImages: Object.freeze(allImages),
          imageCount: allImages.length,
          likes: Math.max(0, Math.floor(Number(item.likes) || 0)),
          comments: Math.max(0, Math.floor(Number(item.comments) || 0)),
          source: 'specimen',
        });
      })
      .filter(Boolean);
    if (valid.length === 0) return null;
    return {
      items: valid,
      ts: Number(parsed.ts) || Date.now(),
      origin: String(parsed.origin || 'cache'),
      updatedAt: String(parsed.updatedAt || ''),
    };
  } catch {
    return null;
  }
}

function writeSessionCache(items, origin, updatedAt = '') {
  if (typeof sessionStorage === 'undefined' || !Array.isArray(items) || items.length === 0) return;
  try {
    // Store featured top slice so sessionStorage stays compact (~60KB)
    const compact = sortSpecimenItems(items, 'featured').slice(0, MAX_CACHED_ITEMS);
    sessionStorage.setItem(
      SESSION_CACHE_KEY,
      JSON.stringify({
        ts: Date.now(),
        origin,
        updatedAt,
        items: compact,
      })
    );
  } catch {
    // Ignore private mode / quota limits
  }
}

function extractNormalizedItems(payload) {
  const rawItems = Array.isArray(payload?.items) ? payload.items : [];
  const dedup = new Set();
  const normalized = [];
  for (const raw of rawItems) {
    const item = normalizeSpecimenItem(raw);
    if (!item || dedup.has(item.id)) continue;
    dedup.add(item.id);
    normalized.push(item);
  }
  return {
    items: normalized,
    updatedAt: typeof payload?.updatedAt === 'string' ? payload.updatedAt : '',
  };
}

async function fetchJsonCandidate(url, timeoutMs) {
  const res = await createTimeoutFetch(url, timeoutMs, {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = await res.json();
  const parsed = extractNormalizedItems(payload);
  if (parsed.items.length === 0) throw new Error('Empty specimen draw payload');
  return parsed;
}

// ===== SpecimenHub Singleton =====
const officialCache = getOfficialArtworks();
const subscribers = new Set();
let inflightLoad = null;

const state = {
  loading: false,
  loaded: false,
  offlineFallback: false,
  origin: 'none', // 'api' | 'snapshot' | 'remote-api' | 'cache' | 'official-fallback' | 'none'
  updatedAt: '',
  items: [],
  loadedAt: 0,
};

function emitUpdate() {
  const snap = specimenHub.getState();
  for (const fn of subscribers) {
    try {
      fn(snap);
    } catch (err) {
      console.warn('[SpecimenHub] subscriber error:', err);
    }
  }
}

export const specimenHub = {
  getState() {
    return {
      loading: state.loading,
      loaded: state.loaded,
      offlineFallback: state.offlineFallback,
      origin: state.origin,
      updatedAt: state.updatedAt,
      count: state.items.length,
      items: state.items,
    };
  },

  getOfficialArtworks() {
    return officialCache;
  },

  /**
   * Load Bilibili 「小松绿的标本馆」 fan-art draw entries with multi-tier resilience.
   */
  async load({ force = false } = {}) {
    if (!force && state.loaded && state.items.length > 0 && Date.now() - state.loadedAt < CACHE_TTL_MS) {
      return state.items;
    }

    if (!force && !state.loaded) {
      const cached = readSessionCache();
      if (cached && cached.items.length > 0) {
        state.items = cached.items;
        state.loaded = true;
        state.offlineFallback = false;
        state.origin = cached.origin;
        state.updatedAt = cached.updatedAt;
        state.loadedAt = cached.ts;
        emitUpdate();
        return state.items;
      }
    }

    if (inflightLoad) return inflightLoad;

    state.loading = true;
    emitUpdate();

    inflightLoad = (async () => {
      const isHttp = typeof window !== 'undefined' && /^https?:$/i.test(window.location?.protocol || '');
      const isMainOrigin = typeof window !== 'undefined' && window.location?.origin === 'https://viridis.love';

      const attempts = [];
      if (isHttp) {
        attempts.push({ url: '/api/specimen?type=draw&limit=100', timeout: API_TIMEOUT_MS, tag: 'api' });
        attempts.push({ url: '../data/specimen/index.json', timeout: SNAPSHOT_TIMEOUT_MS, tag: 'snapshot' });
        if (!isMainOrigin) {
          attempts.push({
            url: 'https://viridis.love/api/specimen?type=draw&limit=100',
            timeout: SNAPSHOT_TIMEOUT_MS,
            tag: 'remote-api',
          });
        }
      } else {
        attempts.push({ url: '../data/specimen/index.json', timeout: SNAPSHOT_TIMEOUT_MS, tag: 'snapshot' });
      }

      for (const candidate of attempts) {
        try {
          const parsed = await fetchJsonCandidate(candidate.url, candidate.timeout);
          state.items = parsed.items;
          state.loaded = true;
          state.loading = false;
          state.offlineFallback = false;
          state.origin = candidate.tag;
          state.updatedAt = parsed.updatedAt;
          state.loadedAt = Date.now();
          writeSessionCache(parsed.items, candidate.tag, parsed.updatedAt);
          emitUpdate();
          return state.items;
        } catch {
          // Silently advance to next fallback tier
        }
      }

      // Completely offline or unreachable: fall back gracefully to official 18 artworks
      state.items = officialCache;
      state.loaded = true;
      state.loading = false;
      state.offlineFallback = true;
      state.origin = 'official-fallback';
      state.loadedAt = Date.now();
      emitUpdate();
      return state.items;
    })().finally(() => {
      inflightLoad = null;
    });

    return inflightLoad;
  },

  /**
   * Return sorted artwork list for the requested source (`'specimen' | 'official' | 'mixed'`).
   */
  getItems({ source = 'specimen', sort = 'featured', seed = 1, limit = 100 } = {}) {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100));

    if (source === 'official') {
      if (sort === 'random') return seededShuffle(officialCache, seed);
      return officialCache.slice();
    }

    const specimenPool = state.items.length > 0 ? state.items : [];

    if (source === 'mixed') {
      if (specimenPool.length === 0) {
        return sort === 'random' ? seededShuffle(officialCache, seed) : officialCache.slice();
      }
      if (state.offlineFallback) {
        return sort === 'random' ? seededShuffle(officialCache, seed) : officialCache.slice();
      }
      const sortedSpec = sortSpecimenItems(specimenPool, sort, seed).slice(0, safeLimit);
      const officialList = sort === 'random' ? seededShuffle(officialCache, seed + 17) : officialCache.slice();
      // Interleave 1 official artwork every 4 fan-arts for cohesive gallery variety
      const mixed = [];
      let sIdx = 0;
      let oIdx = 0;
      while (sIdx < sortedSpec.length || oIdx < officialList.length) {
        for (let k = 0; k < 4 && sIdx < sortedSpec.length; k += 1) {
          mixed.push(sortedSpec[sIdx++]);
        }
        if (oIdx < officialList.length) {
          mixed.push(officialList[oIdx++]);
        }
      }
      return mixed.slice(0, safeLimit + officialList.length);
    }

    // Default: 'specimen'
    if (specimenPool.length === 0) return [];
    return sortSpecimenItems(specimenPool, sort, seed).slice(0, safeLimit);
  },

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  },
};
