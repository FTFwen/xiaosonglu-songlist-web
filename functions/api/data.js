// /api/data - 读取/保存按钮墙元数据（分类+按钮 meta），存 R2 的 `meta` key
// GET 公开（游客也能看到列表）；PUT 需管理员 token
import { isAdmin, unauth } from '../_auth.js';

const META_KEY = 'meta';
const MAX_META_BYTES = 2 * 1024 * 1024;
const MAX_CATS = 200;
const MAX_BUTTONS = 5000;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const DEFAULT_META = {
  cats: [
    { id: 'mdichang', name: '名场面' },
    { id: 'bdong', name: 'b动静' },
    { id: 'nangyang', name: '娘养' },
    { id: 'other', name: '其他' }
  ],
  buttons: []
};

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'access-control-expose-headers': 'etag',
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function etagOf(object) {
  if (!object) return '';
  if (object.httpEtag) return object.httpEtag;
  return object.etag ? `"${object.etag}"` : '';
}

function bareEtag(value) {
  return String(value || '').trim().replace(/^W\//i, '').trim().replace(/^"|"$/g, '');
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isSafeString(value, maxLen, allowEmpty = false) {
  if (typeof value !== 'string') return false;
  if (!allowEmpty && !value.trim()) return false;
  if (value.length > maxLen || CONTROL_CHARS.test(value)) return false;
  return true;
}

function isValidMeta(meta) {
  if (!isPlainObject(meta)) return false;
  if (!Array.isArray(meta.cats) || !Array.isArray(meta.buttons)) return false;
  if (meta.cats.length > MAX_CATS || meta.buttons.length > MAX_BUTTONS) return false;
  for (const cat of meta.cats) {
    if (!isPlainObject(cat)) return false;
    if (!isSafeString(cat.id, 100) || !isSafeString(cat.name, 200)) return false;
  }
  for (const btn of meta.buttons) {
    if (!isPlainObject(btn)) return false;
    if (!isSafeString(btn.id, 128) || !isSafeString(btn.name, 200, true) || !isSafeString(btn.cat, 100)) return false;
    if (btn.desc != null && !isSafeString(btn.desc, 1000, true)) return false;
    if (btn.audio != null && !isSafeString(btn.audio, 500, true)) return false;
    if (btn.idb != null && typeof btn.idb !== 'boolean') return false;
    if (btn.duration != null && (typeof btn.duration !== 'number' || !Number.isFinite(btn.duration) || btn.duration < 0)) {
      return false;
    }
  }
  return true;
}

async function readJsonBody(request, maxBytes) {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength !== '') {
    const declared = Number(rawLength);
    if (!Number.isFinite(declared) || declared < 0) return { error: 'invalid meta', status: 400 };
    if (declared > maxBytes) return { error: 'payload too large', status: 413 };
  }
  if (!request.body) return { error: 'invalid meta', status: 400 };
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
  } catch (e) {
    return { error: 'invalid meta', status: 400 };
  } finally {
    if (!doneReading) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function onRequestGet(context) {
  const { env } = context;
  let obj;
  try {
    obj = await env.xsl_buttons.get(META_KEY);
  } catch (e) {
    return jsonResponse({ error: 'storage unavailable' }, 503);
  }
  if (!obj) {
    return jsonResponse(DEFAULT_META, 200);
  }
  const etag = etagOf(obj);
  return new Response(obj.body, {
    status: 200,
    headers: { ...JSON_HEADERS, ...(etag ? { etag } : {}) },
  });
}

export async function onRequestPut(context) {
  const { request, env } = context;
  if (!(await isAdmin(env, request))) return unauth();

  const parsed = await readJsonBody(request, MAX_META_BYTES);
  if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
  const meta = parsed.body;
  if (!isValidMeta(meta)) {
    return jsonResponse({ error: 'invalid meta' }, 400);
  }

  const hasBodyEtag = Object.prototype.hasOwnProperty.call(meta, 'expectedEtag');
  const ifMatchHeader = request.headers.get('if-match');
  const hasExpectedEtag = hasBodyEtag || ifMatchHeader !== null;
  const rawExpected = hasBodyEtag
    ? (meta.expectedEtag == null ? '' : String(meta.expectedEtag).trim())
    : String(ifMatchHeader || '').trim();
  const expectedEtag = bareEtag(rawExpected);
  if (hasExpectedEtag && rawExpected && !expectedEtag) {
    return jsonResponse({ error: 'invalid etag' }, 400);
  }

  const storedPayload = { cats: meta.cats, buttons: meta.buttons };
  const serialized = JSON.stringify(storedPayload);
  if (new TextEncoder().encode(serialized).byteLength > MAX_META_BYTES) {
    return jsonResponse({ error: 'payload too large' }, 413);
  }

  try {
    const putOptions = {
      httpMetadata: { contentType: 'application/json' },
    };
    if (hasExpectedEtag) {
      putOptions.onlyIf = expectedEtag
        ? { etagMatches: expectedEtag }
        : { etagDoesNotMatch: '*' };
    }
    const stored = await env.xsl_buttons.put(META_KEY, serialized, putOptions);
    if (!stored) {
      const latest = await env.xsl_buttons.head(META_KEY).catch(() => null);
      const latestEtag = etagOf(latest);
      return jsonResponse(
        { error: 'meta changed', etag: latestEtag },
        409,
        latestEtag ? { etag: latestEtag } : {}
      );
    }
    const etag = etagOf(stored);
    return jsonResponse(
      { ok: true, ...(etag ? { etag } : {}) },
      200,
      etag ? { etag } : {}
    );
  } catch (e) {
    return jsonResponse({ error: 'storage unavailable' }, 503);
  }
}
