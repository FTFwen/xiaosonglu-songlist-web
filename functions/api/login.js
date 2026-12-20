// /api/login - 管理员登录，校验账号密码后签发 token
import { makeToken } from '../_auth.js';

const MAX_BODY_BYTES = 4096;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_IP = 10;
const MAX_TRACKED_IPS = 5000;

const failedAttemptsByIp = new Map();

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders,
    },
  });
}

function setBounded(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > MAX_TRACKED_IPS) {
    map.delete(map.keys().next().value);
  }
}

async function readJsonPayload(request, maxBytes) {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength !== '') {
    const declared = Number(rawLength);
    if (!Number.isFinite(declared) || declared < 0) return { error: 'invalid payload', status: 400 };
    if (declared > maxBytes) return { error: 'payload too large', status: 413 };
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
    return { body: JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) };
  } catch (e) {
    return { error: 'invalid payload', status: 400 };
  } finally {
    if (!doneReading) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const ip = String(request.headers.get('CF-Connecting-IP') || '').trim();
  const now = Date.now();
  if (ip) {
    const record = failedAttemptsByIp.get(ip);
    if (record && record.resetAt > now && record.count >= MAX_FAILURES_PER_IP) {
      const retryAfterSec = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
      return jsonResponse(
        { error: '登录尝试过于频繁，请稍后再试' },
        429,
        { 'retry-after': String(retryAfterSec) }
      );
    }
  }

  const parsed = await readJsonPayload(request, MAX_BODY_BYTES);
  if (parsed.error) return jsonResponse({ error: parsed.error }, parsed.status);
  const body = parsed.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return jsonResponse({ error: 'invalid payload' }, 400);
  }

  const user = typeof body.user === 'string' ? body.user.trim() : '';
  const pass = typeof body.pass === 'string' ? body.pass : '';
  const token = await makeToken(env, user, pass);
  if (!token) {
    if (ip) {
      const current = failedAttemptsByIp.get(ip);
      const next = current && current.resetAt > now
        ? { count: current.count + 1, resetAt: current.resetAt }
        : { count: 1, resetAt: now + FAILURE_WINDOW_MS };
      setBounded(failedAttemptsByIp, ip, next);
    }
    return jsonResponse({ error: '用户名或密码错误' }, 401);
  }
  if (ip) failedAttemptsByIp.delete(ip);
  return jsonResponse({ ok: true, token }, 200);
}
