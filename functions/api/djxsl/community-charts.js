// /api/djxsl/community-charts - DJ.xsl 玩家自制谱投稿与管理员审核 API（Cloudflare Pages Function）
// 存储于 R2 bucket `xsl_buttons`，前缀 `djxsl/community/v1/`：
//   djxsl/community/v1/index.json            社区谱面索引（含 status: pending | approved | rejected）
//   djxsl/community/v1/charts/<safeId>.json  完整谱面数据
//
// 严格可见性隔离规则：
// - POST 投稿：强制 status = 'pending'，记录上传者 visitorHash (SHA-256)
// - GET（公开列表）：仅返回 status === 'approved' 且剥离 visitorHash
// - GET ?mine=1：必须携带 x-djxsl-visitor，仅返回本人提交记录
// - GET ?scope=admin：必须通过管理员 Bearer Token (functions/_auth.js)
// - GET ?id=<id>：仅 approved 可公开；pending/rejected 仅限上传者本人或管理员
// - PATCH：仅管理员可审批（approve / reject / unpublish）
// - DELETE ?id=<id>：管理员可删任意；上传者仅可撤回/删除自己的 pending / rejected

import { isAdmin, unauth } from '../../_auth.js';

const PREFIX = 'djxsl/community/v1/';
const INDEX_KEY = `${PREFIX}index.json`;
const CHART_PREFIX = `${PREFIX}charts/`;

const MAX_PAYLOAD_BYTES = 512 * 1024;
const MAX_NOTES = 6000;
const MIN_NOTES = 10;
const MAX_PENDING_PER_VISITOR = 12;
const MAX_INDEX_ITEMS = 600;
const MAX_WRITE_ATTEMPTS = 6;
const RETRY_BASE_MS = 15;
const RETRY_MAX_MS = 85;
const VALID_MODES = new Set(['4B', '6B', 'M8']);
const VALID_NOTE_TYPES = new Set(['tap', 'hold', 'side', 'side_hold', 'catch', 'critical']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, authorization, x-djxsl-visitor',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'cache-control': 'no-store',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function bareEtag(obj) {
  if (!obj) return '';
  let raw = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  return String(raw || '').trim().replace(/^W\//i, '').trim().replace(/^"|"$/g, '');
}

async function readObjectJson(obj) {
  if (!obj) return null;
  try {
    const text = typeof obj.text === 'function' ? await obj.text() : String(obj.body || '');
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

async function readRequestJson(request, maxBytes) {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength !== '') {
    const declared = Number(rawLength);
    if (!Number.isFinite(declared) || declared < 0) return { error: 'invalid payload', status: 400 };
    if (declared > maxBytes) return { error: 'payload too large', status: 413 };
  }
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { error: 'payload too large', status: 413 };
    }
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { error: 'invalid payload', status: 400 };
    }
    return { body };
  } catch {
    return { error: 'invalid payload', status: 400 };
  }
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function extractVisitorHash(request) {
  const raw = String(request.headers.get('x-djxsl-visitor') || '').trim();
  if (!raw || raw.length < 16 || raw.length > 256 || CONTROL_CHARS.test(raw)) return '';
  return sha256Hex(raw);
}

function sanitizeText(raw, maxLen = 60) {
  return String(raw || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

function safeChartId(raw) {
  const text = String(raw || '').trim();
  if (!text || text.length > 96 || UNSAFE_KEYS.has(text)) return '';
  if (!/^[A-Za-z0-9._-]+$/.test(text) || text.includes('..')) return '';
  return text;
}

function generateId() {
  const rand = crypto.getRandomValues(new Uint8Array(5));
  const hex = [...rand].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `cm-${Date.now().toString(36)}-${hex}`;
}

function stripPrivateFields(item) {
  const { visitorHash: _vh, ...pub } = item || {};
  return pub;
}

function validateAndSanitizeChart(rawChart) {
  if (!rawChart || typeof rawChart !== 'object' || Array.isArray(rawChart)) {
    return { error: '无效的谱面对象' };
  }
  const songId = Number(rawChart.songId);
  if (!Number.isSafeInteger(songId) || songId === 0) {
    return { error: 'songId 无效，请先选择主站合规歌曲' };
  }
  const mode = String(rawChart.mode || '4B').trim().toUpperCase();
  if (!VALID_MODES.has(mode)) {
    return { error: 'mode 仅支持 4B / 6B / M8' };
  }
  const level = Math.round(Number(rawChart.level) || 1);
  if (level < 1 || level > 18) {
    return { error: '难度等级必须在 1–18 之间' };
  }
  const bpm = Number(rawChart.bpm);
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 420) {
    return { error: 'BPM 必须在 30–420 之间' };
  }
  const durationMs = Number(rawChart.durationMs);
  if (!Number.isFinite(durationMs) || durationMs < 5000 || durationMs > 900000) {
    return { error: '曲目时长异常' };
  }
  const notes = Array.isArray(rawChart.notes) ? rawChart.notes : null;
  if (!notes || notes.length < MIN_NOTES || notes.length > MAX_NOTES) {
    return { error: `音符数量需在 ${MIN_NOTES}–${MAX_NOTES} 之间（当前 ${notes ? notes.length : 0}）` };
  }

  const maxLane = mode === 'M8' ? 7 : mode === '6B' ? 5 : 3;
  const cleanNotes = [];
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i];
    if (!n || typeof n !== 'object') return { error: `第 ${i + 1} 个音符格式无效` };
    const timeMs = Number(n.timeMs);
    if (!Number.isFinite(timeMs) || timeMs < 0 || timeMs > durationMs + 5000) {
      return { error: `第 ${i + 1} 个音符时间戳超出范围` };
    }
    const type = VALID_NOTE_TYPES.has(n.type) ? n.type : 'tap';
    const isSide = type === 'side' || type === 'side_hold';
    let lane = n.lane;
    if (isSide) {
      if (mode === 'M8') return { error: 'M8 模式不支持侧轨音符' };
      if (lane !== 'L' && lane !== 'R') return { error: `第 ${i + 1} 个侧轨音符轨道无效` };
    } else {
      lane = Math.round(Number(lane));
      if (!Number.isFinite(lane) || lane < 0 || lane > maxLane) {
        return { error: `第 ${i + 1} 个音符轨道超出 0..${maxLane}` };
      }
    }
    const clean = {
      id: sanitizeText(n.id || `n${i + 1}`, 32),
      timeMs: Math.round(timeMs),
      lane,
      type,
    };
    if (type === 'hold' || type === 'side_hold') {
      const endMs = Number(n.endMs);
      if (!Number.isFinite(endMs) || endMs <= timeMs + 40 || endMs > durationMs + 8000) {
        return { error: `第 ${i + 1} 个长条结束时间无效` };
      }
      clean.endMs = Math.round(endMs);
    }
    if (mode === 'M8' && !isSide) {
      const span = Math.max(1, Math.min(3, Math.round(Number(n.span) || 1)));
      clean.span = Math.min(span, 8 - lane);
    }
    cleanNotes.push(clean);
  }
  cleanNotes.sort((a, b) => a.timeMs - b.timeMs);

  const cleanScrollEvents = Array.isArray(rawChart.scrollEvents)
    ? rawChart.scrollEvents
        .slice(0, 120)
        .map((ev) => ({
          timeMs: Math.max(0, Math.round(Number(ev?.timeMs) || 0)),
          mult: Math.max(0.3, Math.min(3.5, Number(ev?.mult) || 1)),
          label: sanitizeText(ev?.label || '', 24),
        }))
    : [];

  return {
    chart: {
      version: 1,
      songId,
      songTitle: sanitizeText(rawChart.songTitle || rawChart.title || '', 80),
      artist: sanitizeText(rawChart.artist || '', 60),
      audioUrl: sanitizeText(rawChart.audioUrl || '', 240),
      mode,
      level,
      bpm,
      offsetMs: Math.max(-5000, Math.min(5000, Math.round(Number(rawChart.offsetMs) || 0))),
      durationMs: Math.round(durationMs),
      difficulty: sanitizeText(rawChart.difficulty || 'COMMUNITY', 24),
      scrollEvents: cleanScrollEvents,
      notes: cleanNotes,
    },
  };
}

async function readIndexWithEtag(bucket) {
  const obj = await bucket.get(INDEX_KEY);
  if (!obj) return { items: [], etag: '' };
  const data = await readObjectJson(obj);
  const items = Array.isArray(data?.items) ? data.items : [];
  return { items, etag: bareEtag(obj) };
}

async function mutateIndex(bucket, mutator) {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const { items, etag } = await readIndexWithEtag(bucket);
    const res = mutator(items.slice());
    if (res?.error) return res;
    const payload = JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), items: res.items });
    try {
      const opts = { httpMetadata: { contentType: 'application/json; charset=utf-8' } };
      if (etag) opts.onlyIf = { etagMatches: etag };
      await bucket.put(INDEX_KEY, payload, opts);
      return { ok: true, result: res.result, items: res.items };
    } catch (err) {
      if (attempt === MAX_WRITE_ATTEMPTS - 1) throw err;
      await sleep(Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (attempt + 1)));
    }
  }
  return { error: 'write conflict', status: 409 };
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: JSON_HEADERS });
}

export async function onRequestGet({ request, env }) {
  const bucket = env?.xsl_buttons;
  if (!bucket) return json({ error: 'R2 binding xsl_buttons unavailable' }, 503);

  const url = new URL(request.url);
  const scope = url.searchParams.get('scope') || '';
  const mine = url.searchParams.get('mine') === '1';
  const idParam = url.searchParams.get('id');

  // 1) 单个谱面读取：approved 公开，pending/rejected 仅限上传者本人或管理员
  if (idParam !== null) {
    const id = safeChartId(idParam);
    if (!id) return json({ error: 'invalid chart id' }, 400);
    const { items } = await readIndexWithEtag(bucket);
    const meta = items.find((x) => x.id === id);
    if (!meta) return json({ error: 'not found' }, 404);
    if (meta.status !== 'approved') {
      const adminOk = await isAdmin(env, request);
      const visitorHash = adminOk ? '' : await extractVisitorHash(request);
      if (!adminOk && (!visitorHash || visitorHash !== meta.visitorHash)) {
        return json({ error: 'forbidden' }, 403);
      }
    }
    const obj = await bucket.get(`${CHART_PREFIX}${id}.json`);
    if (!obj) return json({ error: 'chart payload missing' }, 404);
    const chart = await readObjectJson(obj);
    return json({ ok: true, meta: stripPrivateFields(meta), chart });
  }

  // 2) 管理员审核列表：严格校验 Bearer token
  if (scope === 'admin') {
    if (!(await isAdmin(env, request))) return unauth();
    const { items } = await readIndexWithEtag(bucket);
    return json({
      ok: true,
      items: items.map(stripPrivateFields).sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || '')),
    });
  }

  // 3) 玩家本人投稿列表：必须携带 visitor token
  if (mine) {
    const visitorHash = await extractVisitorHash(request);
    if (!visitorHash) return json({ ok: true, items: [] });
    const { items } = await readIndexWithEtag(bucket);
    return json({
      ok: true,
      items: items
        .filter((x) => x.visitorHash === visitorHash)
        .map(stripPrivateFields)
        .sort((a, b) => (b.submittedAt || '').localeCompare(a.submittedAt || '')),
    });
  }

  // 4) 公开列表：严禁泄露任何 pending 或 rejected 谱面
  const { items } = await readIndexWithEtag(bucket);
  return json({
    ok: true,
    items: items
      .filter((x) => x.status === 'approved')
      .map(stripPrivateFields)
      .sort((a, b) => (b.reviewedAt || b.submittedAt || '').localeCompare(a.reviewedAt || a.submittedAt || '')),
  });
}

export async function onRequestPost({ request, env }) {
  const bucket = env?.xsl_buttons;
  if (!bucket) return json({ error: 'R2 binding xsl_buttons unavailable' }, 503);

  const visitorHash = await extractVisitorHash(request);
  if (!visitorHash) {
    return json({ error: '缺少上传者身份标识，请刷新页面后重试' }, 400);
  }

  const parsed = await readRequestJson(request, MAX_PAYLOAD_BYTES);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);

  const { chart, error } = validateAndSanitizeChart(parsed.body.chart);
  if (error) return json({ error }, 400);

  const charter = sanitizeText(parsed.body.charter || parsed.body.chart?.charter || '匿名谱师', 24) || '匿名谱师';
  const description = sanitizeText(parsed.body.description || '', 160);
  const title = sanitizeText(parsed.body.title || chart.songTitle || `歌曲 ${chart.songId}`, 80);

  const id = generateId();
  chart.id = id;
  chart.charter = charter;
  chart.isCommunity = true;

  const entry = {
    id,
    songId: chart.songId,
    songTitle: chart.songTitle || title,
    artist: chart.artist,
    title,
    mode: chart.mode,
    level: chart.level,
    bpm: chart.bpm,
    noteCount: chart.notes.length,
    charter,
    description,
    status: 'pending', // 强制默认待审，严禁前端直传 approved
    rejectReason: '',
    submittedAt: new Date().toISOString(),
    reviewedAt: '',
    visitorHash,
  };

  // 先写入谱面内容，再原子更新索引（若索引拒写则清理孤立对象）
  await bucket.put(`${CHART_PREFIX}${id}.json`, JSON.stringify(chart), {
    httpMetadata: { contentType: 'application/json; charset=utf-8' },
  });

  const updated = await mutateIndex(bucket, (items) => {
    const pendingCount = items.filter((x) => x.visitorHash === visitorHash && x.status === 'pending').length;
    if (pendingCount >= MAX_PENDING_PER_VISITOR) {
      return { error: `待审核投稿已达上限（${MAX_PENDING_PER_VISITOR} 首），请等待审核或撤回旧稿`, status: 429 };
    }
    items.push(entry);
    while (items.length > MAX_INDEX_ITEMS) {
      const idx = items.findIndex((x) => x.status === 'rejected');
      if (idx >= 0) items.splice(idx, 1);
      else break;
    }
    return { items, result: entry };
  });

  if (updated.error) {
    try { await bucket.delete(`${CHART_PREFIX}${id}.json`); } catch {}
    return json({ error: updated.error }, updated.status || 409);
  }

  return json({ ok: true, item: stripPrivateFields(entry) }, 201);
}

export async function onRequestPatch({ request, env }) {
  if (!(await isAdmin(env, request))) return unauth();
  const bucket = env?.xsl_buttons;
  if (!bucket) return json({ error: 'R2 binding xsl_buttons unavailable' }, 503);

  const parsed = await readRequestJson(request, 16 * 1024);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);

  const id = safeChartId(parsed.body.id);
  const action = String(parsed.body.action || '').trim().toLowerCase();
  if (!id || !['approve', 'reject', 'unpublish'].includes(action)) {
    return json({ error: 'invalid id or action' }, 400);
  }
  const rejectReason = sanitizeText(parsed.body.rejectReason || '', 160);

  const updated = await mutateIndex(bucket, (items) => {
    const target = items.find((x) => x.id === id);
    if (!target) return { error: 'not found', status: 404 };
    if (action === 'approve') {
      target.status = 'approved';
      target.rejectReason = '';
      target.reviewedAt = new Date().toISOString();
    } else if (action === 'reject') {
      target.status = 'rejected';
      target.rejectReason = rejectReason || '暂未通过审核，请调整后重新提交';
      target.reviewedAt = new Date().toISOString();
    } else {
      target.status = 'pending';
      target.reviewedAt = new Date().toISOString();
    }
    return { items, result: stripPrivateFields(target) };
  });

  if (updated.error) return json({ error: updated.error }, updated.status || 400);
  return json({ ok: true, item: updated.result });
}

export async function onRequestDelete({ request, env }) {
  const bucket = env?.xsl_buttons;
  if (!bucket) return json({ error: 'R2 binding xsl_buttons unavailable' }, 503);

  const url = new URL(request.url);
  const id = safeChartId(url.searchParams.get('id'));
  if (!id) return json({ error: 'invalid chart id' }, 400);

  const adminOk = await isAdmin(env, request);
  const visitorHash = adminOk ? '' : await extractVisitorHash(request);

  const updated = await mutateIndex(bucket, (items) => {
    const idx = items.findIndex((x) => x.id === id);
    if (idx < 0) return { error: 'not found', status: 404 };
    const target = items[idx];
    if (!adminOk) {
      if (!visitorHash || visitorHash !== target.visitorHash) {
        return { error: 'forbidden', status: 403 };
      }
      if (target.status === 'approved') {
        return { error: '已公开谱面需联系管理员下架', status: 403 };
      }
    }
    items.splice(idx, 1);
    return { items, result: true };
  });

  if (updated.error) return json({ error: updated.error }, updated.status || 400);
  try { await bucket.delete(`${CHART_PREFIX}${id}.json`); } catch {}
  return json({ ok: true, deletedId: id });
}
