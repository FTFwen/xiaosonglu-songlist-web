// /api/audio/<id> - 单个音频对象
// GET 公开（游客可播放）；PUT 上传、DELETE 删除（需管理员 token）
import { isAdmin, unauth } from '../../_auth.js';

const AUDIO_PREFIX = 'audio/';
const VALID_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_AUDIO_BYTES = 64 * 1024 * 1024;
const ALLOWED_MEDIA_TYPES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/x-aac',
  'audio/vnd.dlna.adts',
  'audio/ogg',
  'audio/opus',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/flac',
  'audio/x-flac',
  'audio/webm',
  'audio/3gpp',
  'audio/3gpp2',
  // buttons/buttons.js 允许上传 MP4/M4V/MOV/WebM/MKV/OGG 容器用于取声播放；
  // 配合 GET 强制 nosniff 与 CSP default-src 'none'，安全且不误杀存量与新增媒体。
  'video/mp4',
  'video/x-m4v',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'application/ogg',
]);

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function validAudioId(rawId) {
  const id = typeof rawId === 'string' ? rawId : '';
  if (!id || id === '.' || id === '..' || !VALID_ID_PATTERN.test(id)) return '';
  return id;
}

function normalizeAudioContentType(rawHeader) {
  if (!rawHeader) return 'audio/mpeg';
  const base = String(rawHeader).split(';')[0].trim().toLowerCase();
  return ALLOWED_MEDIA_TYPES.has(base) ? base : '';
}

function normalizeBareEtag(value) {
  return String(value || '').trim().replace(/^W\//i, '').trim().replace(/^"|"$/g, '');
}

function matchesIfNoneMatch(headerValue, etag) {
  if (!headerValue || !etag) return false;
  const target = normalizeBareEtag(etag);
  if (!target) return false;
  const raw = String(headerValue).trim();
  if (raw === '*') return true;
  const tokens = raw.match(/(?:W\/)?"[^"]*"|\*/g) || raw.split(',');
  return tokens.some(token => {
    const trimmed = token.trim();
    return trimmed === '*' || normalizeBareEtag(trimmed) === target;
  });
}

function cancelBody(obj) {
  if (obj && obj.body && typeof obj.body.cancel === 'function') {
    void obj.body.cancel().catch(() => {});
  }
}

function resolveRange(range, totalSize) {
  if (!range || typeof totalSize !== 'number' || !Number.isFinite(totalSize) || totalSize <= 0) {
    return null;
  }
  let start = 0;
  let length = 0;
  if (typeof range.offset === 'number') {
    start = range.offset;
    if (start < 0 || start >= totalSize) return { unsatisfiable: true };
    const requestedLength = typeof range.length === 'number' ? range.length : (totalSize - start);
    if (requestedLength <= 0) return { unsatisfiable: true };
    // RFC 9110 §14.1.2: 结束字节越过对象总长时应截断至总长末尾返回 206，而非 416。
    length = Math.min(requestedLength, totalSize - start);
  } else if (typeof range.suffix === 'number') {
    if (range.suffix <= 0) return { unsatisfiable: true };
    length = Math.min(range.suffix, totalSize);
    start = totalSize - length;
  } else {
    return null;
  }
  const end = start + length - 1;
  return { start, end, length };
}

async function readBoundedBytes(request, maxBytes) {
  if (!request.body) return { error: 'empty body', status: 400 };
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
    if (size === 0) return { error: 'empty body', status: 400 };
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes };
  } catch (e) {
    return { error: 'invalid audio stream', status: 400 };
  } finally {
    if (!doneReading) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function onRequestGet(context) {
  const { request, env, params } = context;
  const id = validAudioId(params.id);
  if (!id) return jsonResponse({ error: 'invalid audio id' }, 400);

  const hasRangeHeader = request.headers.has('range');
  let obj;
  try {
    obj = await env.xsl_buttons.get(AUDIO_PREFIX + id, hasRangeHeader ? { range: request.headers } : undefined);
  } catch (e) {
    return jsonResponse({ error: 'storage unavailable' }, 503);
  }
  if (!obj) return jsonResponse({ error: 'not found' }, 404);

  const storedType = obj.httpMetadata && obj.httpMetadata.contentType;
  const contentType = normalizeAudioContentType(storedType) || 'audio/mpeg';

  const headers = new Headers();
  headers.set('content-type', contentType);
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', "default-src 'none'");
  // 允许跨域读取 + 支持音频范围请求
  headers.set('accept-ranges', 'bytes');
  headers.set('access-control-allow-origin', '*');
  // 浏览器缓存 5 分钟，之后用 If-None-Match 再验证；重新上传后 R2 etag 变化会拿到新内容
  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  if (etag) headers.set('etag', etag);
  headers.set('cache-control', 'public, max-age=300');

  if (etag && matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) {
    cancelBody(obj);
    return new Response(null, { status: 304, headers });
  }

  if (hasRangeHeader && obj.range) {
    const resolved = resolveRange(obj.range, obj.size);
    if (!resolved || resolved.unsatisfiable) {
      cancelBody(obj);
      const total = typeof obj.size === 'number' && obj.size >= 0 ? obj.size : '*';
      headers.set('content-range', `bytes */${total}`);
      headers.set('cache-control', 'no-store');
      return new Response(null, { status: 416, headers });
    }
    headers.set('content-range', `bytes ${resolved.start}-${resolved.end}/${obj.size}`);
    headers.set('content-length', String(resolved.length));
    return new Response(obj.body, { status: 206, headers });
  }

  if (typeof obj.size === 'number' && Number.isFinite(obj.size) && obj.size >= 0) {
    headers.set('content-length', String(obj.size));
  }
  return new Response(obj.body, { status: 200, headers });
}

export async function onRequestPut(context) {
  const { request, env, params } = context;
  if (!(await isAdmin(env, request))) return unauth();

  const id = validAudioId(params.id);
  if (!id) return jsonResponse({ error: 'invalid audio id' }, 400);

  const rawContentType = request.headers.get('content-type');
  const contentType = normalizeAudioContentType(rawContentType);
  if (!contentType) {
    return jsonResponse({ error: 'unsupported media type' }, 415);
  }

  const rawLength = request.headers.get('content-length');
  let declaredLength = null;
  if (rawLength !== null && rawLength !== '') {
    declaredLength = Number(rawLength);
    if (!Number.isInteger(declaredLength) || declaredLength < 0) {
      return jsonResponse({ error: 'invalid content length' }, 400);
    }
    if (declaredLength === 0) {
      return jsonResponse({ error: 'empty body' }, 400);
    }
    if (declaredLength > MAX_AUDIO_BYTES) {
      return jsonResponse({ error: 'payload too large' }, 413);
    }
  }

  if (typeof env?.xsl_buttons?.put !== 'function') {
    return jsonResponse({ error: 'storage unavailable' }, 503);
  }

  // 在 Cloudflare Workers 运行时带确定 Content-Length 时使用 FixedLengthStream 边校验边流式直写 R2，避免整文件驻留内存 OOM。
  if (declaredLength !== null && typeof FixedLengthStream === 'function' && request.body) {
    const { readable, writable } = new FixedLengthStream(declaredLength);
    const writer = writable.getWriter();
    const reader = request.body.getReader();
    let total = 0;
    let tooLarge = false;
    let lengthMismatch = false;
    let putFailed = false;
    let readerDone = false;
    const putPromise = Promise.resolve().then(() => env.xsl_buttons.put(AUDIO_PREFIX + id, readable, {
      httpMetadata: { contentType },
    }));
    // 若 put 同步抛错或提前拒绝（尚未消费 readable），立即中止 writer 与 reader，避免背压死锁；
    // 标记 putFailed 防止 reader.cancel() 令 reader.read() 返回 { done: true } 后被误判为 400。
    void putPromise.catch(err => {
      putFailed = true;
      if (!readerDone) {
        readerDone = true;
        void reader.cancel().catch(() => {});
      }
      void writer.abort(err).catch(() => {});
    });
    const pumpPromise = (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done || putFailed) {
            readerDone = true;
            break;
          }
          total += value.byteLength;
          if (total > MAX_AUDIO_BYTES) {
            tooLarge = true;
            readerDone = true;
            void reader.cancel().catch(() => {});
            await writer.abort(new Error('payload too large')).catch(() => {});
            return;
          }
          if (total > declaredLength) {
            lengthMismatch = true;
            readerDone = true;
            void reader.cancel().catch(() => {});
            await writer.abort(new Error('content length mismatch')).catch(() => {});
            return;
          }
          await writer.write(value);
        }
        if (putFailed) return;
        if (total !== declaredLength) {
          lengthMismatch = true;
          await writer.abort(new Error('content length mismatch')).catch(() => {});
          return;
        }
        await writer.close();
      } catch (err) {
        if (!readerDone) {
          readerDone = true;
          void reader.cancel().catch(() => {});
        }
        await writer.abort(err).catch(() => {});
        throw err;
      } finally {
        reader.releaseLock();
      }
    })();
    const [pumpRes, putRes] = await Promise.allSettled([pumpPromise, putPromise]);
    if (tooLarge) return jsonResponse({ error: 'payload too large' }, 413);
    if (lengthMismatch) return jsonResponse({ error: 'invalid content length' }, 400);
    if (putRes.status === 'rejected' || pumpRes.status === 'rejected') {
      return jsonResponse({ error: 'storage unavailable' }, 503);
    }
    return jsonResponse({ ok: true }, 200);
  }

  const readResult = await readBoundedBytes(request, MAX_AUDIO_BYTES);
  if (readResult.error) return jsonResponse({ error: readResult.error }, readResult.status);

  try {
    await env.xsl_buttons.put(AUDIO_PREFIX + id, readResult.bytes, {
      httpMetadata: { contentType },
    });
  } catch (e) {
    return jsonResponse({ error: 'storage unavailable' }, 503);
  }
  return jsonResponse({ ok: true }, 200);
}

export async function onRequestDelete(context) {
  const { request, env, params } = context;
  if (!(await isAdmin(env, request))) return unauth();

  const id = validAudioId(params.id);
  if (!id) return jsonResponse({ error: 'invalid audio id' }, 400);

  try {
    await env.xsl_buttons.delete(AUDIO_PREFIX + id);
  } catch (e) {
    return jsonResponse({ error: 'storage unavailable' }, 503);
  }
  return jsonResponse({ ok: true }, 200);
}
