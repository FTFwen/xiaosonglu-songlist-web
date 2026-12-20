// /api/rating/song - 单曲/批量评分读写（公开）
// GET  ?key=<歌名>&key=<歌名>...   一次最多 64 首，返回平均分/人数/分布 + 当前访客自己的评分
// PUT  { key, score }              写入单曲评分；score 为 0/2/4/6/8/10，0 表示撤销（需 confirmRemove）
//
// 访客身份来自浏览器随机凭据，R2 只保存其 SHA-256。
import {
  RatingStorageError,
  applyRating,
  clientIdOf,
  json,
  normalizeScore,
  normalizeSongKey,
  readRatings,
  requestKeyOf,
  validateSongKeyInCatalog,
} from '../../_rating.js';

const MAX_KEYS_PER_REQUEST = 64;
// 同一访客两次评分之间的最小间隔，防连点与脚本刷分。
const COOLDOWN_MS = 800;
// 同一出口 IP 在窗口内允许的评分写入次数：兼容宿舍/校园网 NAT 多人同时打分，同时拦截换随机访客头刷分。
const IP_WINDOW_MS = 60 * 1000;
const IP_MAX_WRITES_PER_WINDOW = 20;
const MAX_RATE_LIMIT_ENTRIES = 5000;
const MAX_PAYLOAD_BYTES = 4096;

function setBounded(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_RATE_LIMIT_ENTRIES) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

async function readJsonBody(request, maxBytes) {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength !== '') {
    const declaredLength = Number(rawLength);
    if (!Number.isFinite(declaredLength) || declaredLength < 0) return { error: 'invalid payload', status: 400 };
    if (declaredLength > maxBytes) return { error: 'payload too large', status: 413 };
  }
  if (!request.body) return { error: 'invalid payload', status: 400 };
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  let doneReading = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        doneReading = true;
        return { error: 'payload too large', status: 413 };
      }
      chunks.push(value);
    }
    doneReading = true;
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return { body: JSON.parse(text) };
  } catch (error) {
    return { error: 'invalid payload', status: 400 };
  } finally {
    if (!doneReading) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, PUT, OPTIONS',
      'access-control-allow-headers': 'content-type, x-rating-visitor, x-rating-key',
      'access-control-max-age': '86400',
      'cache-control': 'no-store',
    },
  });
}

export async function onRequestGet(context) {
  try {
    const url = new URL(context.request.url);
    const keys = [];
    const seen = new Set();
    for (const raw of url.searchParams.getAll('key')) {
      const songKey = normalizeSongKey(raw);
      if (!songKey || seen.has(songKey)) continue;
      seen.add(songKey);
      keys.push(songKey);
    }
    if (!keys.length) return json({ error: 'invalid key' }, 400);
    if (keys.length > MAX_KEYS_PER_REQUEST) return json({ error: 'too many keys' }, 400);

    const clientId = await clientIdOf(context);
    const items = await readRatings(context, keys, clientId);
    return json({
      ok: true,
      items,
      // 缺少有效浏览器凭据时只返回社区均分。
      identified: !!clientId,
    });
  } catch (error) {
    if (error instanceof RatingStorageError) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: 'rating service unavailable' }, 503);
  }
}

export async function onRequestPut(context) {
  try {
    const { request } = context;
    // 先取 URL/头里的 key，再读 body：body 是流，读掉就没了。
    let songKey = requestKeyOf(context);

    const parsed = await readJsonBody(request, MAX_PAYLOAD_BYTES);
    if (parsed.error) return json({ error: parsed.error }, parsed.status);
    const body = parsed.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ error: 'invalid payload' }, 400);
    }
    const bodyKey = normalizeSongKey(body.key);
    if (songKey && bodyKey && bodyKey !== songKey) return json({ error: 'key mismatch' }, 400);
    songKey = songKey || bodyKey;
    if (!songKey) return json({ error: 'invalid key' }, 400);

    const score = normalizeScore(body.score);
    if (score === null) return json({ error: 'invalid score' }, 400);
    if (score === 0 && body.confirmRemove !== true) {
      return json({ error: 'removal requires confirmRemove' }, 400);
    }

    const clientId = await clientIdOf(context);
    if (!clientId) return json({ error: 'invalid or missing rating visitor' }, 400);

    const now = Date.now();
    const last = recentWrites.get(clientId) || 0;
    if (now - last < COOLDOWN_MS) {
      const retryAfterMs = COOLDOWN_MS - (now - last);
      return json(
        { error: 'too many requests', retryAfterMs },
        429,
        { 'retry-after': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) }
      );
    }

    const ip = String(request.headers.get('CF-Connecting-IP') || '').trim();
    let ipWindow = null;
    if (ip) {
      const prev = recentIpWrites.get(ip) || [];
      ipWindow = prev.filter(ts => now - ts < IP_WINDOW_MS);
      if (ipWindow.length >= IP_MAX_WRITES_PER_WINDOW) {
        const retryAfterMs = Math.max(1, ipWindow[0] + IP_WINDOW_MS - now);
        setBounded(recentIpWrites, ip, ipWindow);
        return json(
          { error: 'too many requests', retryAfterMs },
          429,
          { 'retry-after': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) }
        );
      }
    }

    setBounded(recentWrites, clientId, now);
    if (ip && ipWindow) {
      ipWindow.push(now);
      setBounded(recentIpWrites, ip, ipWindow);
    }

    const catalogCheck = await validateSongKeyInCatalog(context, songKey);
    if (!catalogCheck.ok) {
      return json({ error: catalogCheck.error }, catalogCheck.status);
    }

    const result = await applyRating(context, songKey, clientId, score);
    if (!result.ok) return json({ error: result.error }, result.status || 409);
    return json({
      ok: true,
      songKey,
      bucket: result.bucket,
      score: result.score,
      previous: result.previous,
      average: result.aggregate,
      own: result.score,
      identified: true,
    });
  } catch (error) {
    if (error instanceof RatingStorageError) {
      return json({ error: error.message }, error.status);
    }
    return json({ error: 'rating service unavailable' }, 503);
  }
}

// 同一 worker 实例内的轻量节流表（硬上限 5000 条，O(1) 淘汰最旧条目）；多实例并存时只是放宽，不构成正确性依赖。
const recentWrites = new Map();
const recentIpWrites = new Map();
