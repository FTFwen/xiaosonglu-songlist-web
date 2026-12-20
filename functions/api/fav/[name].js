// /api/fav/<name> - 中意清单存档（访客用清单名区分，公开读写）
// GET 读、PUT 写（覆盖）。存储到 R2 的 fav/<name>.json。
const PREFIX = 'fav/';
const MAX_NAME_LENGTH = 30;
const MAX_PAYLOAD_BYTES = 1024 * 1024;
const MAX_SONGS_COUNT = 5000;
const MAX_SONG_FIELDS = 40;
const MAX_KEY_LENGTH = 200;
const MAX_FIELD_STRING_LENGTH = 2000;
const IP_WINDOW_MS = 60 * 1000;
const IP_MAX_WRITES_PER_WINDOW = 30;
const MAX_RATE_LIMIT_ENTRIES = 5000;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const recentIpWrites = new Map();

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'etag',
  'cache-control': 'no-store',
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extraHeaders } });
}

function setBounded(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_RATE_LIMIT_ENTRIES) {
    map.delete(map.keys().next().value);
  }
}

function archiveNameOf(params) {
  // 当前 Pages worker 的路由匹配器把 pathname 中的参数原样交给函数，这里只解码一次；畸形编码直接拒绝。
  let name = String(params.name || '');
  try {
    name = decodeURIComponent(name);
  } catch (error) {
    return '';
  }
  name = name.trim();
  if (!name || name === '.' || name === '..' || [...name].length > MAX_NAME_LENGTH) return '';
  if (/[\\/\u0000-\u001f\u007f]/.test(name)) return '';
  return name;
}

function etagOf(object) {
  if (!object) return '';
  if (object.httpEtag) return object.httpEtag;
  return object.etag ? `"${object.etag}"` : '';
}

function bareEtag(value) {
  let etag = String(value || '').trim().replace(/^W\//i, '').trim();
  return etag.replace(/^"|"$/g, '');
}

function jsonWithObjectEtag(data, object, status = 200) {
  const etag = etagOf(object);
  return json({ ...data, etag }, status, etag ? { etag } : {});
}

async function readJsonStream(request, maxBytes) {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength !== '') {
    const declared = Number(rawLength);
    if (!Number.isFinite(declared) || declared < 0) return { error: 'invalid data', status: 400 };
    if (declared > maxBytes) return { error: 'payload too large', status: 413 };
  }
  if (!request.body) return { error: 'invalid data', status: 400 };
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
    return { body: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch (error) {
    return { error: 'invalid data', status: 400 };
  } finally {
    if (!doneReading) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function sanitizeSongs(rawSongs) {
  if (!rawSongs || typeof rawSongs !== 'object' || Array.isArray(rawSongs)) return null;
  const entries = Object.entries(rawSongs);
  if (entries.length > MAX_SONGS_COUNT) return null;
  const clean = Object.create(null);
  for (const [songKey, item] of entries) {
    if (!songKey || !songKey.trim() || songKey.length > MAX_KEY_LENGTH || UNSAFE_KEYS.has(songKey) || CONTROL_CHARS.test(songKey)) {
      return null;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const fields = Object.entries(item);
    if (fields.length > MAX_SONG_FIELDS) return null;
    const cleanItem = Object.create(null);
    for (const [field, value] of fields) {
      if (!field || field.length > 64 || UNSAFE_KEYS.has(field) || CONTROL_CHARS.test(field)) return null;
      if (value === null || typeof value === 'boolean') {
        cleanItem[field] = value;
      } else if (typeof value === 'number') {
        if (!Number.isFinite(value)) return null;
        cleanItem[field] = value;
      } else if (typeof value === 'string') {
        if (value.length > MAX_FIELD_STRING_LENGTH) return null;
        cleanItem[field] = value;
      } else {
        return null;
      }
    }
    clean[songKey] = cleanItem;
  }
  return clean;
}

export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, PUT, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
      'cache-control': 'no-store',
    },
  });
}

export async function onRequestGet(context) {
  const { env, params } = context;
  const name = archiveNameOf(params);
  if (!name) return json({ error: 'invalid name' }, 400);
  let obj;
  try {
    obj = await env.xsl_buttons.get(PREFIX + name);
  } catch (error) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (!obj) return json({ error: 'no such list' }, 404);
  const etag = etagOf(obj);
  return new Response(obj.body, {
    status: 200,
    headers: { ...JSON_HEADERS, ...(etag ? { etag } : {}) }
  });
}

export async function onRequestPut(context) {
  const { request, env, params } = context;
  const name = archiveNameOf(params);
  if (!name) return json({ error: 'invalid name' }, 400);

  const ip = String(request.headers.get('CF-Connecting-IP') || '').trim();
  const now = Date.now();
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

  const parsed = await readJsonStream(request, MAX_PAYLOAD_BYTES);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const data = parsed.body;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return json({ error: 'invalid data' }, 400);
  }
  const songs = sanitizeSongs(data.songs);
  if (!songs) {
    return json({ error: 'invalid data' }, 400);
  }

  const payload = { name, songs, savedAt: new Date().toISOString() };
  const body = JSON.stringify(payload);
  if (new TextEncoder().encode(body).byteLength > MAX_PAYLOAD_BYTES) {
    return json({ error: 'payload too large' }, 413);
  }

  const hasExpectedEtag = Object.prototype.hasOwnProperty.call(data, 'expectedEtag');
  const rawExpectedEtag = data.expectedEtag == null ? '' : String(data.expectedEtag).trim();
  const expectedEtag = bareEtag(rawExpectedEtag);
  if (rawExpectedEtag && !expectedEtag) return json({ error: 'invalid etag' }, 400);

  if (ip && ipWindow) {
    ipWindow.push(now);
    setBounded(recentIpWrites, ip, ipWindow);
  }

  let existing = null;
  let stored = null;
  try {
    if (!hasExpectedEtag) {
      existing = await env.xsl_buttons.head(PREFIX + name);
      stored = await env.xsl_buttons.put(PREFIX + name, body, {
        httpMetadata: { contentType: 'application/json' },
      });
    } else if (!expectedEtag) {
      stored = await env.xsl_buttons.put(PREFIX + name, body, {
        httpMetadata: { contentType: 'application/json' },
        onlyIf: { etagDoesNotMatch: '*' },
      });
      if (!stored) {
        const latest = await env.xsl_buttons.head(PREFIX + name);
        return jsonWithObjectEtag({ error: 'archive changed' }, latest, 409);
      }
    } else {
      stored = await env.xsl_buttons.put(PREFIX + name, body, {
        httpMetadata: { contentType: 'application/json' },
        onlyIf: { etagMatches: expectedEtag },
      });
      if (!stored) {
        const latest = await env.xsl_buttons.head(PREFIX + name);
        return jsonWithObjectEtag({ error: 'archive changed' }, latest, 409);
      }
      existing = { etag: expectedEtag };
    }
  } catch (error) {
    return json({ error: 'storage unavailable' }, 503);
  }

  return jsonWithObjectEtag({
    ok: true,
    name,
    exists: !!existing,
    savedAt: payload.savedAt,
  }, stored);
}
