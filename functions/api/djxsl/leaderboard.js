// /api/djxsl/leaderboard - DJ.xsl 世界段位排行与单曲排行榜（Cloudflare Pages Function）
// 存储于 R2 bucket `xsl_buttons`，前缀 `djxsl/lb/v1/`：
//   djxsl/lb/v1/world.json              全服段位分排行榜
//   djxsl/lb/v1/charts/<safeId>.json    单曲谱面最高分排行榜
// 使用请求头 `x-djxsl-visitor` 的 SHA-256 哈希绑定存档名归属，防止冒名覆盖他人成绩。

const PREFIX = 'djxsl/lb/v1/';
const WORLD_KEY = `${PREFIX}world.json`;
const WORLD_MOBILE_KEY = `${PREFIX}world-mobile.json`;
const CHART_PREFIX = `${PREFIX}charts/`;
const MOBILE_CHART_PREFIX = `${PREFIX}mcharts/`;

function normalizePlatform(raw) {
  return String(raw || '').trim().toLowerCase() === 'mobile' ? 'mobile' : 'pc';
}

function worldKeyForPlatform(platform) {
  return platform === 'mobile' ? WORLD_MOBILE_KEY : WORLD_KEY;
}

function chartPrefixForPlatform(platform) {
  return platform === 'mobile' ? MOBILE_CHART_PREFIX : CHART_PREFIX;
}
const MAX_NAME_LENGTH = 30;
const MAX_PAYLOAD_BYTES = 128 * 1024;
const MAX_WORLD_ENTRIES = 500;
const MAX_CHART_ENTRIES = 200;
const MAX_WRITE_ATTEMPTS = 6;
const RETRY_BASE_MS = 12;
const RETRY_MAX_MS = 80;
const VALID_GRADES = new Set(['', 'C', 'B', 'A', 'S']);
const VALID_CLEAR_STATUSES = new Set(['', 'CLEAR', 'MAX COMBO', 'PERFECT PLAY']);
const GRADE_RANK = Object.freeze({ '': 0, C: 1, B: 2, A: 3, S: 4 });
const CLEAR_RANK = Object.freeze({ '': 0, CLEAR: 1, 'MAX COMBO': 2, 'PERFECT PLAY': 3 });
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'etag',
  'cache-control': 'no-store',
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function sleep(ms) {
  return ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
}

function bareEtag(object) {
  if (!object) return '';
  let raw = object.httpEtag || (object.etag ? `"${object.etag}"` : '');
  raw = String(raw || '').trim().replace(/^W\//i, '').trim();
  return raw.replace(/^"|"$/g, '');
}

async function readObjectJson(obj) {
  if (!obj) return null;
  try {
    const text = typeof obj.text === 'function' ? await obj.text() : String(obj.body || '');
    return text ? JSON.parse(text) : null;
  } catch (err) {
    return null;
  }
}

async function readRequestJson(request, maxBytes) {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null && rawLength !== '') {
    const declared = Number(rawLength);
    if (!Number.isFinite(declared) || declared < 0) return { error: 'invalid data', status: 400 };
    if (declared > maxBytes) return { error: 'payload too large', status: 413 };
  }
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { error: 'payload too large', status: 413 };
    }
    const body = JSON.parse(text);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return { error: 'invalid data', status: 400 };
    }
    return { body };
  } catch (err) {
    return { error: 'invalid data', status: 400 };
  }
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function extractVisitorHash(request) {
  const raw = String(request.headers.get('x-djxsl-visitor') || '').trim();
  if (!raw || raw.length < 16 || raw.length > 256 || CONTROL_CHARS.test(raw)) return '';
  return sha256Hex(raw);
}

function validateArchiveName(raw) {
  const name = String(raw || '').trim();
  if (!name || name === '.' || name === '..' || [...name].length > MAX_NAME_LENGTH) return '';
  if (/[\\/\u0000-\u001f\u007f]/.test(name) || UNSAFE_KEYS.has(name)) return '';
  return name;
}

function safeChartIdOf(raw) {
  const text = String(raw || '').trim();
  if (!text || text.length > 160 || CONTROL_CHARS.test(text) || UNSAFE_KEYS.has(text)) return '';
  if (text.includes('..') || text.includes('/') || text.includes('\\')) return '';
  const safe = text.replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safe || safe.length > 96) return '';
  return safe;
}

function clampInt(value, min, max, fallback = min) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function clampFloat(value, min, max, fallback = min, decimals = 2) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.max(min, Math.min(max, num));
  const factor = 10 ** decimals;
  return Math.round(clamped * factor) / factor;
}

function sanitizeShortText(value, maxLen = 64) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

function sortWorldEntries(entries) {
  return entries.sort((a, b) => {
    if ((b.danRp || 0) !== (a.danRp || 0)) return (b.danRp || 0) - (a.danRp || 0);
    if ((b.peakDanRp || 0) !== (a.peakDanRp || 0)) return (b.peakDanRp || 0) - (a.peakDanRp || 0);
    if ((b.avgRate || 0) !== (a.avgRate || 0)) return (b.avgRate || 0) - (a.avgRate || 0);
    return String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''));
  });
}

function sortChartEntries(entries) {
  return entries.sort((a, b) => {
    if ((b.bestScore || 0) !== (a.bestScore || 0)) return (b.bestScore || 0) - (a.bestScore || 0);
    if ((b.bestRate || 0) !== (a.bestRate || 0)) return (b.bestRate || 0) - (a.bestRate || 0);
    return String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''));
  });
}

function toPublicWorldEntry(entry, rank, visitorHash) {
  const isSelf = !!(visitorHash && entry.visitorHash && entry.visitorHash === visitorHash);
  return {
    rank,
    archiveName: entry.archiveName,
    danRp: entry.danRp || 0,
    peakDanRp: entry.peakDanRp || 0,
    danTierId: entry.danTierId || 'sprout_3',
    danTitle: entry.danTitle || '新芽 III',
    rankedPlays: entry.rankedPlays || 0,
    clearedCharts: entry.clearedCharts || 0,
    avgRate: entry.avgRate || 0,
    updatedAt: entry.updatedAt || '',
    isSelf,
  };
}

function toPublicChartEntry(entry, rank, visitorHash) {
  const isSelf = !!(visitorHash && entry.visitorHash && entry.visitorHash === visitorHash);
  return {
    rank,
    archiveName: entry.archiveName,
    bestScore: entry.bestScore || 0,
    bestRate: entry.bestRate || 0,
    bestGrade: entry.bestGrade || '',
    clearStatus: entry.clearStatus || '',
    danRp: entry.danRp || 0,
    danTitle: entry.danTitle || '新芽 III',
    updatedAt: entry.updatedAt || '',
    isSelf,
  };
}

async function updateWithOptimisticRetry(bucket, key, updater) {
  for (let attempt = 1; attempt <= MAX_WRITE_ATTEMPTS; attempt += 1) {
    const obj = await bucket.get(key);
    const etag = bareEtag(obj);
    const current = obj ? (await readObjectJson(obj)) : null;
    const outcome = updater(current);
    if (outcome.error) return outcome;
    const body = JSON.stringify(outcome.doc);
    const options = {
      httpMetadata: { contentType: 'application/json' },
      onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: '*' },
    };
    const stored = await bucket.put(key, body, options);
    if (stored) {
      return { ok: true, ...outcome.meta };
    }
    if (attempt < MAX_WRITE_ATTEMPTS) {
      const waitMs = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * attempt + Math.floor(Math.random() * 16));
      await sleep(waitMs);
    }
  }
  return { error: 'leaderboard busy, retry later', status: 409, code: 'LEADERBOARD_CONFLICT' };
}

export function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, PUT, OPTIONS',
      'access-control-allow-headers': 'content-type, x-djxsl-visitor',
      'access-control-max-age': '86400',
      'cache-control': 'no-store',
    },
  });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env || !env.xsl_buttons) {
    return json({ error: 'storage unavailable' }, 503);
  }
  const url = new URL(request.url);
  const typeParam = String(url.searchParams.get('type') || '').trim().toLowerCase();
  const chartIdRaw = url.searchParams.get('chartId') || '';
  const mode = typeParam || (chartIdRaw ? 'chart' : 'world');
  const platform = normalizePlatform(url.searchParams.get('platform'));
  const visitorHash = await extractVisitorHash(request);

  if (mode === 'world') {
    const limit = clampInt(url.searchParams.get('limit'), 1, 200, 100);
    let doc = null;
    try {
      const obj = await env.xsl_buttons.get(worldKeyForPlatform(platform));
      doc = obj ? await readObjectJson(obj) : null;
    } catch (err) {
      return json({ error: 'storage unavailable' }, 503);
    }
    const rawEntries = Array.isArray(doc?.entries) ? doc.entries.filter(e => e && e.archiveName) : [];
    const sorted = sortWorldEntries([...rawEntries]);
    let selfRank = null;
    let selfEntry = null;
    const allPublic = sorted.map((entry, idx) => {
      const pub = toPublicWorldEntry(entry, idx + 1, visitorHash);
      if (pub.isSelf && selfRank === null) {
        selfRank = pub.rank;
        selfEntry = pub;
      }
      return pub;
    });
    return json({
      ok: true,
      type: 'world',
      platform,
      total: allPublic.length,
      entries: allPublic.slice(0, limit),
      selfRank,
      selfEntry,
    });
  }

  if (mode === 'chart') {
    const safeId = safeChartIdOf(chartIdRaw);
    if (!safeId) {
      return json({ error: 'invalid chartId' }, 400);
    }
    const limit = clampInt(url.searchParams.get('limit'), 1, 200, 50);
    let doc = null;
    try {
      const obj = await env.xsl_buttons.get(`${chartPrefixForPlatform(platform)}${safeId}.json`);
      doc = obj ? await readObjectJson(obj) : null;
    } catch (err) {
      return json({ error: 'storage unavailable' }, 503);
    }
    const rawEntries = Array.isArray(doc?.entries) ? doc.entries.filter(e => e && e.archiveName) : [];
    const sorted = sortChartEntries([...rawEntries]);
    let selfRank = null;
    let selfEntry = null;
    const allPublic = sorted.map((entry, idx) => {
      const pub = toPublicChartEntry(entry, idx + 1, visitorHash);
      if (pub.isSelf && selfRank === null) {
        selfRank = pub.rank;
        selfEntry = pub;
      }
      return pub;
    });
    return json({
      ok: true,
      type: 'chart',
      platform,
      chartId: String(chartIdRaw).trim(),
      total: allPublic.length,
      entries: allPublic.slice(0, limit),
      selfRank,
      selfEntry,
    });
  }

  return json({ error: 'invalid leaderboard type' }, 400);
}

export async function onRequestPut(context) {
  const { request, env } = context;
  if (!env || !env.xsl_buttons) {
    return json({ error: 'storage unavailable' }, 503);
  }
  const visitorHash = await extractVisitorHash(request);
  if (!visitorHash) {
    return json({ error: 'missing or invalid x-djxsl-visitor header', code: 'MISSING_VISITOR' }, 400);
  }

  const parsed = await readRequestJson(request, MAX_PAYLOAD_BYTES);
  if (parsed.error) return json({ error: parsed.error }, parsed.status);
  const body = parsed.body;

  const archiveName = validateArchiveName(body.archiveName);
  if (!archiveName) return json({ error: 'invalid archiveName' }, 400);
  const platform = normalizePlatform(body.platform);

  const rawDanRp = Number(body.danRp);
  if (!Number.isFinite(rawDanRp) || rawDanRp < 0 || rawDanRp > 99999) {
    return json({ error: 'invalid danRp' }, 400);
  }
  const danRp = Math.round(rawDanRp);
  const peakDanRp = Math.max(danRp, clampInt(body.peakDanRp, 0, 99999, danRp));
  const danTierId = sanitizeShortText(body.danTierId || 'sprout_3', 48) || 'sprout_3';
  const danTitle = sanitizeShortText(body.danTitle || '新芽 III', 48) || '新芽 III';
  const rankedPlays = clampInt(body.rankedPlays, 0, 1000000, 0);
  const clearedCharts = clampInt(body.clearedCharts, 0, 100000, 0);
  const avgRate = clampFloat(body.avgRate, 0, 100, 0, 2);
  const nowIso = new Date().toISOString();

  const hasChart = body.chartId !== undefined && body.chartId !== null && String(body.chartId).trim() !== '';
  let safeChartId = '';
  let chartScore = 0;
  let chartRate = 0;
  let chartGrade = '';
  let chartClearStatus = '';
  if (hasChart) {
    safeChartId = safeChartIdOf(body.chartId);
    if (!safeChartId) return json({ error: 'invalid chartId' }, 400);
    const rawScore = Number(body.score);
    const rawRate = Number(body.rate);
    if (!Number.isFinite(rawScore) || rawScore < 0 || rawScore > 1000000) {
      return json({ error: 'invalid score' }, 400);
    }
    if (!Number.isFinite(rawRate) || rawRate < 0 || rawRate > 100) {
      return json({ error: 'invalid rate' }, 400);
    }
    chartScore = Math.round(rawScore);
    chartRate = clampFloat(rawRate, 0, 100, 0, 2);
    const upperGrade = sanitizeShortText(body.grade || '', 8).toUpperCase();
    chartGrade = VALID_GRADES.has(upperGrade) ? upperGrade : '';
    const upperClear = sanitizeShortText(body.clearStatus || '', 24).toUpperCase();
    chartClearStatus = VALID_CLEAR_STATUSES.has(upperClear) ? upperClear : '';
  }

  let worldRes;
  try {
    worldRes = await updateWithOptimisticRetry(env.xsl_buttons, worldKeyForPlatform(platform), current => {
      const entries = Array.isArray(current?.entries) ? current.entries.filter(e => e && e.archiveName) : [];
      const existingIdx = entries.findIndex(e => e.archiveName === archiveName);
      if (existingIdx >= 0) {
        const existing = entries[existingIdx];
        if (existing.visitorHash && existing.visitorHash !== visitorHash) {
          return { error: 'archive name already bound to another visitor', status: 403, code: 'VISITOR_MISMATCH' };
        }
        entries[existingIdx] = {
          archiveName,
          danRp,
          peakDanRp: Math.max(Number(existing.peakDanRp) || 0, peakDanRp),
          danTierId,
          danTitle,
          rankedPlays: Math.max(Number(existing.rankedPlays) || 0, rankedPlays),
          clearedCharts: Math.max(Number(existing.clearedCharts) || 0, clearedCharts),
          avgRate: avgRate > 0 ? avgRate : (Number(existing.avgRate) || 0),
          updatedAt: nowIso,
          visitorHash,
        };
      } else {
        entries.push({
          archiveName,
          danRp,
          peakDanRp,
          danTierId,
          danTitle,
          rankedPlays,
          clearedCharts,
          avgRate,
          updatedAt: nowIso,
          visitorHash,
        });
      }
      const sorted = sortWorldEntries(entries).slice(0, MAX_WORLD_ENTRIES);
      const rankIdx = sorted.findIndex(e => e.archiveName === archiveName);
      return {
        doc: { schemaVersion: 1, platform, updatedAt: nowIso, entries: sorted },
        meta: { worldRank: rankIdx >= 0 ? rankIdx + 1 : null, worldTotal: sorted.length },
      };
    });
  } catch (err) {
    return json({ error: 'storage unavailable' }, 503);
  }
  if (worldRes.error) {
    return json({ error: worldRes.error, ...(worldRes.code ? { code: worldRes.code } : {}) }, worldRes.status || 500);
  }

  let chartRank = null;
  let chartTotal = null;
  if (hasChart && body.isFullPlay !== false) {
    let chartRes;
    try {
      chartRes = await updateWithOptimisticRetry(env.xsl_buttons, `${chartPrefixForPlatform(platform)}${safeChartId}.json`, current => {
        const entries = Array.isArray(current?.entries) ? current.entries.filter(e => e && e.archiveName) : [];
        const existingIdx = entries.findIndex(e => e.archiveName === archiveName);
        if (existingIdx >= 0) {
          const existing = entries[existingIdx];
          if (existing.visitorHash && existing.visitorHash !== visitorHash) {
            return { error: 'archive name already bound to another visitor', status: 403, code: 'VISITOR_MISMATCH' };
          }
          const prevGrade = VALID_GRADES.has(existing.bestGrade) ? existing.bestGrade : '';
          const prevClear = VALID_CLEAR_STATUSES.has(existing.clearStatus) ? existing.clearStatus : '';
          entries[existingIdx] = {
            archiveName,
            bestScore: Math.max(Number(existing.bestScore) || 0, chartScore),
            bestRate: Math.max(Number(existing.bestRate) || 0, chartRate),
            bestGrade: (GRADE_RANK[chartGrade] || 0) >= (GRADE_RANK[prevGrade] || 0) ? chartGrade : prevGrade,
            clearStatus: (CLEAR_RANK[chartClearStatus] || 0) >= (CLEAR_RANK[prevClear] || 0) ? chartClearStatus : prevClear,
            danRp,
            danTitle,
            updatedAt: nowIso,
            visitorHash,
          };
        } else {
          entries.push({
            archiveName,
            bestScore: chartScore,
            bestRate: chartRate,
            bestGrade: chartGrade,
            clearStatus: chartClearStatus,
            danRp,
            danTitle,
            updatedAt: nowIso,
            visitorHash,
          });
        }
        const sorted = sortChartEntries(entries).slice(0, MAX_CHART_ENTRIES);
        const rankIdx = sorted.findIndex(e => e.archiveName === archiveName);
        return {
          doc: { schemaVersion: 1, platform, chartId: String(body.chartId).trim(), updatedAt: nowIso, entries: sorted },
          meta: { chartRank: rankIdx >= 0 ? rankIdx + 1 : null, chartTotal: sorted.length },
        };
      });
    } catch (err) {
      return json({ error: 'storage unavailable' }, 503);
    }
    if (chartRes.error) {
      return json({ error: chartRes.error, ...(chartRes.code ? { code: chartRes.code } : {}) }, chartRes.status || 500);
    }
    chartRank = chartRes.chartRank;
    chartTotal = chartRes.chartTotal;
  }

  return json({
    ok: true,
    platform,
    archiveName,
    worldRank: worldRes.worldRank,
    worldTotal: worldRes.worldTotal,
    chartRank,
    chartTotal,
    savedAt: nowIso,
  });
}
