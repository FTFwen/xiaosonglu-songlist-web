// _rating.js - 歌曲评分共享逻辑（`_` 前缀不会被注册为路由，可被 functions/api/rating/* 导入）
//
// 存储布局（R2 bucket `xsl_buttons`，这里只把 R2 当键值存储用，歌曲音频仍走静态资产）：
//   rating/v1/agg-<bucket>.json    每首歌的总分/人数/分布（服务端聚合，供所有人读）
//   rating/v1/user-<bucket>.json   同一分片内各访客对每首歌的评分（按访客标识哈希，只回给本人）
//
// 两个文件用同一个 bucket 函数分片，所以一次评分只读写一对小文件；
// 评分明细不会随聚合返回值下发，避免把所有人的打分一览暴露出去。
// 新评分使用浏览器随机凭据。旧 IP 明细仅保留作为历史数据。

// 分片数：越多 → 单首歌的并发写入越不容易撞车；越少 → 前端拿一屏评分需要的请求越少。
// 168 首歌散在 16 片里，平均每片约 10 首，一屏卡片大约只涉及十来个分片。
export const BUCKET_COUNT = 16;
const STORAGE_VERSION = 'v1';
const AGG_PREFIX = `rating/${STORAGE_VERSION}/agg-`;
const USER_PREFIX = `rating/${STORAGE_VERSION}/user-`;
const MAX_KEY_LENGTH = 120;
const MAX_KEY_BYTES = 360;
const MAX_SHARD_BYTES = 2 * 1024 * 1024;
const DETAIL_WRITE_ATTEMPTS = 8;
const AGG_WRITE_ATTEMPTS = 8;
const RETRY_BASE_MS = 60;
const RETRY_MAX_MS = 800;
const CATALOG_CACHE_TTL_MS = 60 * 1000;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

// 与 js/app.js 中 DERIVATIVE_TRACKS 保持同步的 15 首内置二创曲目评分键。
export const DERIVATIVE_SONG_KEYS = new Set([
  '小松绿-云烟成雨',
  '小松绿-单相思',
  '小松绿-江南',
  '小松绿-群青',
  '小松绿-雨爱',
  '小松绿-不问天',
  '小松绿-世末积雨云',
  '小松绿-失落沙洲',
  '小松绿-春天的芭蕾',
  '小松绿-梦境与魔女',
  '小松绿-神曼波',
  '小松绿-心墙',
  '小松绿-天狼星的心脏',
  '小松绿-茉莉雨',
  '小松绿-マリーの架空世界',
]);

export class RatingStorageError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.name = 'RatingStorageError';
    this.status = status;
    this.code = code;
  }
}

function isUnsafeKey(key) {
  return UNSAFE_KEYS.has(key);
}

function toNullProtoDict(source) {
  const out = Object.create(null);
  if (!source || typeof source !== 'object' || Array.isArray(source)) return out;
  for (const key of Object.keys(source)) {
    if (isUnsafeKey(key)) continue;
    out[key] = source[key];
  }
  return out;
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'etag',
  'cache-control': 'no-store',
};

export function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extraHeaders } });
}

// 与前端 js/rating.js 的 hashSongKey 必须逐位一致：按 UTF-16 码元做 djb2。
// 前端只用服务端返回的 bucket 做一致性校验，不自己决定分片。
export function hashSongKey(value) {
  const text = String(value == null ? '' : value);
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  }
  return hash >>> 0;
}

export function bucketOf(songKey) {
  return hashSongKey(songKey) % BUCKET_COUNT;
}

// 归一化请以「歌名」为稳定键：歌名跨房间、跨管线重建都不变，song_id 会随收录顺序浮动。
export function normalizeSongKey(raw) {
  const text = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (isUnsafeKey(text)) return '';
  if ([...text].length > MAX_KEY_LENGTH) return '';
  if (new TextEncoder().encode(text).byteLength > MAX_KEY_BYTES) return '';
  if (/[\u0000-\u001f\u007f]/.test(text)) return '';
  return text;
}

const catalogCache = new WeakMap();

// 从 env.ASSETS 校验 songKey 是否属于真实曲库或 15 首内置二创；
// 在无 env.ASSETS 的单元测试环境中优雅放行。
export async function validateSongKeyInCatalog(context, songKey) {
  const assets = context && context.env && context.env.ASSETS;
  if (typeof assets?.fetch !== 'function') {
    return { ok: true, skipped: true };
  }
  if (DERIVATIVE_SONG_KEYS.has(songKey)) {
    return { ok: true };
  }
  const now = Date.now();
  let cached = catalogCache.get(assets);
  if (!cached || now >= cached.expiresAt) {
    let data;
    try {
      const url = new URL('/data/xiaosonglu/song_catalog.json', context.request.url);
      const res = await assets.fetch(new Request(url, { headers: { accept: 'application/json' } }));
      if (!res.ok) return { ok: false, status: 503, error: 'catalog unavailable' };
      data = await res.json();
    } catch (error) {
      return { ok: false, status: 503, error: 'catalog unavailable' };
    }
    if (!data || typeof data !== 'object' || !Array.isArray(data.songs)) {
      return { ok: false, status: 503, error: 'catalog invalid' };
    }
    const keys = new Set(DERIVATIVE_SONG_KEYS);
    for (const song of data.songs) {
      if (!song || typeof song !== 'object') continue;
      for (const field of [song.display_song_name, song.song_name, song.row_key]) {
        const normalized = normalizeSongKey(field);
        if (normalized) keys.add(normalized);
      }
    }
    cached = { keys, expiresAt: now + CATALOG_CACHE_TTL_MS };
    catalogCache.set(assets, cached);
  }
  if (cached.keys.has(songKey)) return { ok: true };
  return { ok: false, status: 404, error: 'unknown song' };
}

// 评分接受 1-10 的任意整数分（半颗星就是 1 分），0 表示撤销。
// 0 会删除明细并把它从平均分里扣掉。
export function normalizeScore(raw) {
  const score = Number(raw);
  if (!Number.isInteger(score) || score < 0 || score > 10) return null;
  return score;
}

export async function clientIdOf({ request }) {
  const token = request.headers.get('x-rating-visitor') || '';
  if (!/^[0-9a-f]{64}$/.test(token)) return '';
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  return `browser:${hash}`;
}

export function requestKeyOf(context) {
  const { request } = context;
  const url = new URL(request.url);
  const fromQuery = normalizeSongKey(url.searchParams.get('key') || '');
  if (fromQuery) return fromQuery;
  return normalizeSongKey(request.headers.get('x-rating-key') || '');
}

function aggregateEntry(entry) {
  const total = Number(entry && entry.total) || 0;
  const count = Number(entry && entry.count) || 0;
  const average = count > 0 ? total / count : 0;
  const distribution = entry && entry.distribution && typeof entry.distribution === 'object' ? entry.distribution : {};
  return {
    total: Math.max(0, total),
    count: Math.max(0, count),
    average: Math.round(average * 100) / 100,
    distribution: normalizeDistribution(distribution),
  };
}

// 分布只保留 1-10 的合法档位，脏数据在读取时忽略，不影响响应。
function normalizeDistribution(raw) {
  const result = {};
  for (let score = 1; score <= 10; score++) {
    const value = Number(raw[score]);
    if (Number.isInteger(value) && value > 0) result[String(score)] = value;
  }
  return result;
}

// 访客自己的评分只回给他本人，同一分片里其他人的明细不下发。
export function ownScoreOf(details, clientId, songKey) {
  if (!details || !clientId || !songKey || isUnsafeKey(clientId) || isUnsafeKey(songKey)) return 0;
  if (!Object.prototype.hasOwnProperty.call(details, clientId)) return 0;
  const own = details[clientId];
  if (!own || typeof own !== 'object' || !Object.prototype.hasOwnProperty.call(own, songKey)) return 0;
  const record = own[songKey];
  if (!record || typeof record !== 'object') return 0;
  const score = Number(record.score);
  return Number.isInteger(score) && score > 0 && score <= 10 ? score : 0;
}

// 一次 get 同时拿到「快照」和它的 ETag：二者必须来自同一个版本，
// 否则会出现「读旧快照 → 中途别人写入 → head 取到新 ETag → 条件写入通过并覆盖别人」的丢失更新。
// 流读取或 JSON 解析失败时必须抛结构化 503 错误，绝不返回 { data: null, etag } 触发清库覆写。
async function readShard(env, key) {
  const bucket = env && env.xsl_buttons;
  if (typeof bucket?.get !== 'function' || typeof bucket?.put !== 'function') {
    throw new RatingStorageError(503, 'storage_unavailable', 'rating storage unavailable');
  }
  let object;
  try {
    object = await bucket.get(key);
  } catch (error) {
    throw new RatingStorageError(503, 'storage_unavailable', 'rating storage unavailable');
  }
  if (!object) return { data: null, etag: '' };
  const etag = etagOf(object);
  if (!etag) {
    throw new RatingStorageError(503, 'storage_unavailable', 'rating shard missing etag');
  }
  let parsed;
  try {
    parsed = JSON.parse(await object.text());
  } catch (error) {
    throw new RatingStorageError(503, 'shard_corrupt', 'rating shard is corrupted');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RatingStorageError(503, 'shard_corrupt', 'rating shard has invalid structure');
  }
  return { data: parsed, etag };
}

function songsOf(shard) {
  return toNullProtoDict(shard && shard.songs);
}

function byteLengthOf(text) {
  return new TextEncoder().encode(text).byteLength;
}

function detailsOf(shard) {
  return toNullProtoDict(shard && shard.details);
}

function computeSongAggregate(details, songKey) {
  let total = 0;
  let count = 0;
  const distribution = Object.create(null);
  if (details && typeof details === 'object' && !isUnsafeKey(songKey)) {
    for (const owner of Object.keys(details)) {
      if (isUnsafeKey(owner)) continue;
      const own = details[owner];
      if (!own || typeof own !== 'object' || !Object.prototype.hasOwnProperty.call(own, songKey)) continue;
      const record = own[songKey];
      if (!record || typeof record !== 'object') continue;
      const score = Number(record.score);
      if (!Number.isInteger(score) || score < 1 || score > 10) continue;
      total += score;
      count += 1;
      const key = String(score);
      distribution[key] = (distribution[key] || 0) + 1;
    }
  }
  return { total, count, distribution };
}

function etagOf(metadata) {
  const httpEtag = metadata && metadata.httpEtag;
  if (httpEtag) return httpEtag;
  const etag = metadata && metadata.etag;
  return etag ? `"${etag}"` : '';
}

function bareEtag(value) {
  const etag = String(value || '').trim().replace(/^W\//i, '').trim();
  return etag.replace(/^"|"$/g, '');
}

async function putJson(env, key, payload, onlyIf) {
  const body = JSON.stringify(payload);
  if (byteLengthOf(body) > MAX_SHARD_BYTES) {
    return { ok: false, full: true };
  }
  let written;
  try {
    written = await env.xsl_buttons.put(key, body, {
      httpMetadata: { contentType: 'application/json' },
      ...(onlyIf ? { onlyIf } : {}),
    });
  } catch (error) {
    throw new RatingStorageError(503, 'storage_unavailable', 'rating storage unavailable');
  }
  if (!written) return { ok: false, conflict: true };
  return { ok: true, object: written };
}

// 通用「读-改-写」：每次都按当前 ETag 做条件写入，冲突就重读重试。
// 分片超出 MAX_SHARD_BYTES 时立即返回 { full: true }，绝不空转重试。
async function writeShard(env, key, attempts, build) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    // 指数退避 + 抖动：几个请求同时撞车后错开重试时机，避免一直踩在同一拍上。
    if (attempt > 0) {
      const backoff = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempt - 1));
      await sleep(backoff + Math.floor(Math.random() * RETRY_BASE_MS));
    }
    const shard = await readShard(env, key);
    const next = await build(shard.data);
    if (!next) return { payload: null };
    // 用与快照同源的 ETag 做条件写入；对象不存在时用 create-only，避免并发创建互相覆盖。
    const onlyIf = shard.etag
      ? { etagMatches: bareEtag(shard.etag) }
      : { etagDoesNotMatch: '*' };
    const result = await putJson(env, key, next.payload, onlyIf);
    if (result.ok) return next;
    if (result.full) return { full: true };
  }
  return { conflict: true };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// 顺序固定为「先明细、后权威重算聚合」：
// 每次写入 agg-<bucket>.json 时，先读 agg 快照，再读最新的 user-<bucket>.json，
// 由当前桶全部访客明细权威重算目标 songKey 的 total/count/distribution。
// 由于先读 agg 再读 user 且受 agg ETag CAS 保护，旧快照永不可能覆盖新快照，
// 失败后重试也完全幂等，绝不出现漏计、重复扣减或误删他人聚合。
export async function applyRating(context, songKey, clientId, score) {
  const { env } = context;
  if (!songKey || isUnsafeKey(songKey)) {
    return { ok: false, status: 400, code: 'invalid_key', error: 'invalid key' };
  }
  const bucket = bucketOf(songKey);
  const detailKey = `${USER_PREFIX}${bucket}.json`;
  const aggKey = `${AGG_PREFIX}${bucket}.json`;
  const now = new Date().toISOString();
  const owner = clientId || `anon:${bucket}`;
  if (isUnsafeKey(owner)) {
    return { ok: false, status: 400, code: 'invalid_visitor', error: 'invalid visitor' };
  }

  try {
    let previous = 0;
    const detail = await writeShard(env, detailKey, DETAIL_WRITE_ATTEMPTS, function (shard) {
      const details = detailsOf(shard);
      const own = toNullProtoDict(details[owner]);
      previous = ownScoreOf({ [owner]: own }, owner, songKey);
      if (score > 0) own[songKey] = { score, at: now };
      else delete own[songKey];
      if (Object.keys(own).length) details[owner] = own;
      else delete details[owner];
      return { payload: { v: STORAGE_VERSION, details, updatedAt: now } };
    });
    if (detail.full) return { ok: false, status: 507, code: 'shard_full', error: 'rating store is full for this shard' };
    if (detail.conflict) return { ok: false, status: 409, code: 'conflict', error: 'rating write conflict, please retry' };
    if (!detail.payload) return { ok: false, status: 503, code: 'storage_unavailable', error: 'rating storage unavailable' };

    let aggregate = null;
    const agg = await writeShard(env, aggKey, AGG_WRITE_ATTEMPTS, async function (shard) {
      const songs = songsOf(shard);
      // 必须在读取 agg 之后再读取最新 user 分片，保证任何成功 CAS 的聚合都基于不早于它的明细版本。
      const latestDetail = await readShard(env, detailKey);
      const computed = computeSongAggregate(detailsOf(latestDetail.data), songKey);
      if (computed.total > 0 && computed.count > 0) {
        songs[songKey] = {
          total: computed.total,
          count: computed.count,
          distribution: computed.distribution,
          updatedAt: now,
        };
      } else {
        delete songs[songKey];
      }
      aggregate = aggregateEntry(songs[songKey]);
      return { payload: { v: STORAGE_VERSION, songs, updatedAt: now }, aggregate };
    });
    if (agg.full) return { ok: false, status: 507, code: 'shard_full', error: 'rating store is full for this shard' };
    if (agg.conflict) return { ok: false, status: 409, code: 'busy', error: 'rating is busy, please retry' };
    if (!agg.payload) return { ok: false, status: 503, code: 'storage_unavailable', error: 'rating storage unavailable' };

    return { ok: true, bucket, score, previous, aggregate: agg.aggregate || aggregate };
  } catch (error) {
    if (error instanceof RatingStorageError) {
      return { ok: false, status: error.status, code: error.code, error: error.message };
    }
    return { ok: false, status: 503, code: 'storage_unavailable', error: 'rating storage unavailable' };
  }
}

// 批量读：按 bucketOf(k) 自动分组并行读各分片，同一分片只读一对文件，跨分片也能准确返回各自均分。
export async function readRatings(context, songKeys, clientId) {
  const { env } = context;
  const result = Object.create(null);
  if (!songKeys.length) return result;
  const byBucket = new Map();
  for (const songKey of songKeys) {
    if (!songKey || isUnsafeKey(songKey)) continue;
    const bucket = bucketOf(songKey);
    let list = byBucket.get(bucket);
    if (!list) {
      list = [];
      byBucket.set(bucket, list);
    }
    list.push(songKey);
  }
  await Promise.all(Array.from(byBucket.entries(), async ([bucket, keys]) => {
    const [aggShard, detailShard] = await Promise.all([
      readShard(env, `${AGG_PREFIX}${bucket}.json`),
      clientId ? readShard(env, `${USER_PREFIX}${bucket}.json`) : Promise.resolve({ data: null, etag: '' }),
    ]);
    const songs = songsOf(aggShard.data);
    const details = detailsOf(detailShard.data);
    for (const songKey of keys) {
      const entry = Object.prototype.hasOwnProperty.call(songs, songKey) ? songs[songKey] : undefined;
      result[songKey] = {
        bucket,
        average: aggregateEntry(entry),
        own: clientId ? ownScoreOf(details, clientId, songKey) : 0,
      };
    }
  }));
  return result;
}
