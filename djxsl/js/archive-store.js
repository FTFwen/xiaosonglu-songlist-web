// djxsl/js/archive-store.js
// DJ.xsl 成绩持久化、段位档案与主站中意存档（/api/fav/<name>）无损共用存储层
// 与主站 js/app.js 共用 localStorage 键与 favoriteMapSignature 协议，确保双向同步不丢失数据。

import {
  getDanTier,
  computeRankedDelta,
  singleChartSkillRating,
} from './dan-rating.js?v=9';
import {
  detectPlatform,
  platformForMode,
} from './chart-schema.js?v=11';

export const FAVORITES_KEY = 'favorites:shared';
export const FAV_CURRENT_KEY = 'favorites:currentName';
export const FAV_AUTO_SYNC_KEY = 'favorites:autoSyncEnabled';
export const FAV_LAST_ACK_KEY = 'favorites:autoSyncLastAck';
export const FAV_API_BASE = '/api/fav/';
export const FAV_NAME_MAX_LENGTH = 30;
export const FAV_REQUEST_TIMEOUT_MS = 15000;

export const LEADERBOARD_API_BASE = '/api/djxsl/leaderboard';
export const DJXSL_PREFIX = 'djxsl:';
export const DJXSL_SCORE_PREFIX = 'djxsl:score:';
export const DJXSL_RECORD_TYPE = 'djxsl_score_v1';
export const DJXSL_PROFILE_KEY = 'djxsl:profile:v1';
export const DJXSL_PROFILE_RECORD_TYPE = 'djxsl_profile_v1';
export const DJXSL_MOBILE_SCORE_PREFIX = 'djxsl:mscore:';
export const DJXSL_MOBILE_RECORD_TYPE = 'djxsl_mscore_v1';
export const DJXSL_MOBILE_PROFILE_KEY = 'djxsl:mprofile:v1';
export const DJXSL_MOBILE_PROFILE_RECORD_TYPE = 'djxsl_mprofile_v1';
export const DJXSL_VISITOR_KEY = 'djxsl:visitor:v1';

function normalizePlatform(raw, fallback = 'pc') {
  const text = String(raw ?? '').trim().toLowerCase();
  if (text === 'mobile') return 'mobile';
  if (text === 'pc') return 'pc';
  return fallback === 'mobile' ? 'mobile' : 'pc';
}

function scorePrefixForPlatform(platform) {
  return platform === 'mobile' ? DJXSL_MOBILE_SCORE_PREFIX : DJXSL_SCORE_PREFIX;
}

function scoreRecordTypeForPlatform(platform) {
  return platform === 'mobile' ? DJXSL_MOBILE_RECORD_TYPE : DJXSL_RECORD_TYPE;
}

function profileKeyForPlatform(platform) {
  return platform === 'mobile' ? DJXSL_MOBILE_PROFILE_KEY : DJXSL_PROFILE_KEY;
}

function profileRecordTypeForPlatform(platform) {
  return platform === 'mobile' ? DJXSL_MOBILE_PROFILE_RECORD_TYPE : DJXSL_PROFILE_RECORD_TYPE;
}

function isScoreKey(key) {
  return key.startsWith(DJXSL_SCORE_PREFIX) || key.startsWith(DJXSL_MOBILE_SCORE_PREFIX);
}

function platformForScoreKey(key) {
  return String(key || '').startsWith(DJXSL_MOBILE_SCORE_PREFIX) ? 'mobile' : 'pc';
}

function resolveChartPlatform(chartOrSong, modeOverride = null, platformOverride = null) {
  if (platformOverride === 'mobile' || platformOverride === 'pc') return platformOverride;
  if (chartOrSong?.platform === 'mobile' || chartOrSong?.platform === 'pc') return chartOrSong.platform;
  const mode = stripControlChars(modeOverride ?? chartOrSong?.mode ?? '').toUpperCase();
  if (mode) return platformForMode(mode);
  return 'pc';
}

const MAX_KEY_LENGTH = 200;
const MAX_SONG_FIELDS = 40;
const MAX_FIELD_NAME_LENGTH = 64;
const MAX_FIELD_STRING_LENGTH = 2000;
const MAX_SONGS_COUNT = 5000;
const DEFAULT_CONFLICT_RETRIES = 3;
const UNSAFE_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const CONTROL_CHARS_GLOBAL = /[\u0000-\u001f\u007f]/g;

export const CLEAR_STATUS_RANK = Object.freeze({
  '': 0,
  CLEAR: 1,
  'MAX COMBO': 2,
  'PERFECT PLAY': 3,
});

export const GRADE_RANK = Object.freeze({
  '': 0,
  C: 1,
  B: 2,
  A: 3,
  S: 4,
});

function stripControlChars(value) {
  return String(value ?? '').replace(CONTROL_CHARS_GLOBAL, '').trim();
}

function safeSliceUtf16(str, maxLen) {
  if (str.length <= maxLen) return str;
  if (maxLen <= 0) return '';
  let end = maxLen;
  const lastCode = str.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return str.slice(0, end);
}

function shortHashHex(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function generateVisitorHex() {
  const bytes = new Uint8Array(32);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

function isValidKey(key) {
  return typeof key === 'string'
    && key.length > 0
    && key.trim().length > 0
    && key.length <= MAX_KEY_LENGTH
    && !UNSAFE_KEYS.has(key)
    && !CONTROL_CHARS.test(key);
}

function isValidPrimitive(value) {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= MAX_FIELD_STRING_LENGTH;
  return false;
}

const LANGUAGE_TAG_ALIASES = Object.freeze({ '日语': '日文', '英语': '英文' });
const LANGUAGE_SEPARATOR_RE = /([、,，/／|｜])/u;

function canonicalLanguage(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return text.split(LANGUAGE_SEPARATOR_RE).map(part => {
    if (LANGUAGE_SEPARATOR_RE.test(part)) return part;
    const token = part.trim();
    return LANGUAGE_TAG_ALIASES[token] || token;
  }).join('');
}

function canonicalType(value) {
  const seen = new Set();
  return String(value ?? '').split(/[、,，/／|｜]/u)
    .map(item => item.trim())
    .filter(item => item && !seen.has(item) && seen.add(item))
    .join('、');
}

function normalizeEtag(value) {
  let etag = String(value || '').trim().replace(/^W\//i, '').trim();
  etag = etag.replace(/^"|"$/g, '');
  return etag ? `"${etag}"` : '';
}

function normalizeClearStatus(value) {
  const upper = stripControlChars(value).toUpperCase();
  return Object.prototype.hasOwnProperty.call(CLEAR_STATUS_RANK, upper) ? upper : '';
}

function normalizeGrade(value) {
  const upper = stripControlChars(value).toUpperCase();
  return Object.prototype.hasOwnProperty.call(GRADE_RANK, upper) ? upper : '';
}

function toFiniteNumber(value, fallback = 0) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toRoundNonNegInt(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.round(num));
}

function toSignedInt(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(num);
}

function toRateNumber(value, fallback = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(100, Math.round(num * 100) / 100));
}

function compareIso(a, b) {
  const strA = typeof a === 'string' ? a : '';
  const strB = typeof b === 'string' ? b : '';
  if (!strA && !strB) return 0;
  if (!strA) return -1;
  if (!strB) return 1;
  const tsA = Date.parse(strA);
  const tsB = Date.parse(strB);
  if (Number.isFinite(tsA) && Number.isFinite(tsB)) {
    if (tsA === tsB) return 0;
    return tsA > tsB ? 1 : -1;
  }
  return strA.localeCompare(strB);
}

function pickNewerIso(a, b) {
  return compareIso(b, a) >= 0 ? (typeof b === 'string' ? b : '') : (typeof a === 'string' ? a : '');
}

export function extractSongKey(chartOrSong) {
  if (!chartOrSong || typeof chartOrSong !== 'object') return 'unknown';
  const raw = chartOrSong.rowKey
    || chartOrSong.row_key
    || chartOrSong.songName
    || chartOrSong.song_name
    || chartOrSong.displaySongName
    || chartOrSong.display_song_name
    || (chartOrSong.songId !== undefined && chartOrSong.songId !== null ? String(chartOrSong.songId) : '')
    || (chartOrSong.song_id !== undefined && chartOrSong.song_id !== null ? String(chartOrSong.song_id) : '');
  const clean = stripControlChars(raw);
  return clean || 'unknown';
}

export function buildScoreKey(chartOrSong, modeOverride = null, difficultyOverride = null, platformOverride = null) {
  const songKey = extractSongKey(chartOrSong);
  const platform = resolveChartPlatform(chartOrSong, modeOverride, platformOverride);
  const prefix = scorePrefixForPlatform(platform);
  const defaultMode = platform === 'mobile' ? 'M8' : '4B';
  const mode = stripControlChars(modeOverride ?? chartOrSong?.mode ?? defaultMode).toUpperCase() || defaultMode;
  const difficulty = stripControlChars(difficultyOverride ?? chartOrSong?.difficulty ?? 'NORMAL').toUpperCase() || 'NORMAL';
  const suffix = `:${mode}:${difficulty}`;
  const full = `${prefix}${songKey}${suffix}`;
  if (full.length <= MAX_KEY_LENGTH) return full;

  const fixedLen = prefix.length + suffix.length;
  if (fixedLen >= MAX_KEY_LENGTH - 2) {
    const hash = shortHashHex(full);
    return safeSliceUtf16(`${prefix}${hash}${suffix}`, MAX_KEY_LENGTH);
  }
  const budget = MAX_KEY_LENGTH - fixedLen;
  const hashTag = `~${shortHashHex(songKey)}`;
  const truncatedSongKey = budget > hashTag.length + 1
    ? `${safeSliceUtf16(songKey, budget - hashTag.length)}${hashTag}`
    : safeSliceUtf16(songKey, budget);
  return safeSliceUtf16(`${prefix}${truncatedSongKey}${suffix}`, MAX_KEY_LENGTH);
}

export function validateArchiveName(value) {
  const name = String(value || '').trim();
  if (!name) return { name: '', error: '先输入存档名吧' };
  if (name === '.' || name === '..') return { name, error: '存档名不能为 . 或 ..' };
  if ([...name].length > FAV_NAME_MAX_LENGTH) {
    return { name, error: `存档名最多 ${FAV_NAME_MAX_LENGTH} 个字` };
  }
  if (/[\\/\u0000-\u001f\u007f]/.test(name)) {
    return { name, error: '存档名不能包含斜杠或控制字符' };
  }
  return { name, error: '' };
}

function sanitizeDjxslEntry(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const clean = {};
  let count = 0;
  for (const field of Object.keys(item)) {
    if (count >= MAX_SONG_FIELDS) break;
    if (!field || field.length > MAX_FIELD_NAME_LENGTH || UNSAFE_KEYS.has(field) || CONTROL_CHARS.test(field)) {
      continue;
    }
    const value = item[field];
    if (!isValidPrimitive(value)) continue;
    clean[field] = value;
    count += 1;
  }
  return clean;
}

function normalizeFavoriteEntry(key, item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const rawSongId = item.song_id;
  const songId = (rawSongId === null || rawSongId === undefined)
    ? null
    : (typeof rawSongId === 'number' && Number.isFinite(rawSongId))
      ? rawSongId
      : (typeof rawSongId === 'string' && rawSongId.length <= MAX_FIELD_STRING_LENGTH ? rawSongId : null);
  const rawTone = item.tone;
  const tone = (rawTone === null || rawTone === undefined)
    ? ''
    : (typeof rawTone === 'number' && Number.isFinite(rawTone))
      ? rawTone
      : (typeof rawTone === 'string' ? safeSliceUtf16(rawTone, MAX_FIELD_STRING_LENGTH) : '');

  return {
    key,
    song_id: songId,
    row_key: safeSliceUtf16(String(item.row_key || item.song_name || ''), MAX_FIELD_STRING_LENGTH),
    song_name: safeSliceUtf16(String(item.song_name || item.display_song_name || ''), MAX_FIELD_STRING_LENGTH),
    display_song_name: safeSliceUtf16(String(item.display_song_name || item.song_name || ''), MAX_FIELD_STRING_LENGTH),
    artist: safeSliceUtf16(String(item.artist || ''), MAX_FIELD_STRING_LENGTH),
    artist_search: safeSliceUtf16(String(item.artist_search || ''), MAX_FIELD_STRING_LENGTH),
    feat_artist: safeSliceUtf16(String(item.feat_artist || ''), MAX_FIELD_STRING_LENGTH),
    sing_count: toFiniteNumber(item.sing_count, 0),
    last_sing_at: safeSliceUtf16(String(item.last_sing_at || ''), MAX_FIELD_STRING_LENGTH),
    status_labels: safeSliceUtf16(String(item.status_labels || ''), MAX_FIELD_STRING_LENGTH),
    language: safeSliceUtf16(canonicalLanguage(item.language || ''), MAX_FIELD_STRING_LENGTH),
    display_version: safeSliceUtf16(String(item.display_version || ''), MAX_FIELD_STRING_LENGTH),
    tone,
    remark: safeSliceUtf16(String(item.remark || ''), MAX_FIELD_STRING_LENGTH),
    type: safeSliceUtf16(canonicalType(item.type || ''), MAX_FIELD_STRING_LENGTH),
    identification: safeSliceUtf16(String(item.identification || ''), MAX_FIELD_STRING_LENGTH),
    importedManual: !!item.importedManual,
  };
}

export function normalizeFavoriteMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const key of Object.keys(raw)) {
    if (count >= MAX_SONGS_COUNT) break;
    if (!isValidKey(key)) continue;
    const item = raw[key];
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (key.startsWith(DJXSL_PREFIX)) {
      const clean = sanitizeDjxslEntry(item);
      if (clean) {
        out[key] = clean;
        count += 1;
      }
    } else {
      const clean = normalizeFavoriteEntry(key, item);
      if (clean) {
        out[key] = clean;
        count += 1;
      }
    }
  }
  return out;
}

export function favoriteMapSignature(raw) {
  const normalized = normalizeFavoriteMap(raw);
  const rows = Object.keys(normalized).sort().map(key => {
    const item = normalized[key];
    return [key, Object.keys(item).sort().map(field => [field, item[field]])];
  });
  return JSON.stringify(rows);
}

function isBetterClearStatus(candidate, current) {
  return (CLEAR_STATUS_RANK[normalizeClearStatus(candidate)] || 0) > (CLEAR_STATUS_RANK[normalizeClearStatus(current)] || 0);
}

function isBetterGrade(candidate, current) {
  return (GRADE_RANK[normalizeGrade(candidate)] || 0) > (GRADE_RANK[normalizeGrade(current)] || 0);
}

function normalizeProfileRecord(raw, platform = 'pc') {
  const safePlatform = normalizePlatform(platform, 'pc');
  const danRp = toRoundNonNegInt(raw?.danRp, 0);
  const tier = getDanTier(danRp);
  const peakDanRp = Math.max(danRp, toRoundNonNegInt(raw?.peakDanRp, danRp));
  return {
    key: profileKeyForPlatform(safePlatform),
    recordType: profileRecordTypeForPlatform(safePlatform),
    danRp,
    peakDanRp,
    danTierId: safeSliceUtf16(stripControlChars(raw?.danTierId || tier.id), 48) || tier.id,
    danTitle: safeSliceUtf16(stripControlChars(raw?.danTitle || tier.title), 48) || tier.title,
    rankedPlays: toRoundNonNegInt(raw?.rankedPlays, 0),
    rankedWins: toRoundNonNegInt(raw?.rankedWins, 0),
    totalPlayCount: toRoundNonNegInt(raw?.totalPlayCount, 0),
    lastDeltaRp: toSignedInt(raw?.lastDeltaRp, 0),
    updatedAt: safeSliceUtf16(String(raw?.updatedAt || ''), 64),
  };
}

export function mergeProfileRecords(remoteRaw, localRaw, platform = 'pc') {
  const safePlatform = normalizePlatform(platform, 'pc');
  if (!remoteRaw && !localRaw) return normalizeProfileRecord({}, safePlatform);
  if (!remoteRaw) return normalizeProfileRecord(localRaw, safePlatform);
  if (!localRaw) return normalizeProfileRecord(remoteRaw, safePlatform);
  const remote = normalizeProfileRecord(remoteRaw, safePlatform);
  const local = normalizeProfileRecord(localRaw, safePlatform);
  const preferLocal = compareIso(local.updatedAt, remote.updatedAt) >= 0;
  const latest = preferLocal ? local : remote;
  const danRp = latest.danRp;
  const tier = getDanTier(danRp);
  return {
    key: profileKeyForPlatform(safePlatform),
    recordType: profileRecordTypeForPlatform(safePlatform),
    danRp,
    peakDanRp: Math.max(remote.peakDanRp, local.peakDanRp, danRp),
    danTierId: tier.id,
    danTitle: tier.title,
    rankedPlays: Math.max(remote.rankedPlays, local.rankedPlays),
    rankedWins: Math.max(remote.rankedWins, local.rankedWins),
    totalPlayCount: Math.max(remote.totalPlayCount, local.totalPlayCount),
    lastDeltaRp: latest.lastDeltaRp,
    updatedAt: pickNewerIso(remote.updatedAt, local.updatedAt),
  };
}

function normalizeScoreRecord(key, raw) {
  if (!raw || typeof raw !== 'object') return null;
  const platform = platformForScoreKey(key);
  const defaultMode = platform === 'mobile' ? 'M8' : '4B';
  const rawSongId = raw.songId ?? raw.song_id;
  const songId = (rawSongId !== null && rawSongId !== undefined && rawSongId !== '' && Number.isFinite(Number(rawSongId)))
    ? Number(rawSongId)
    : null;
  const rec = {
    key,
    recordType: scoreRecordTypeForPlatform(platform),
    chartId: safeSliceUtf16(String(raw.chartId ?? raw.id ?? ''), MAX_FIELD_STRING_LENGTH),
    songId,
    songKey: safeSliceUtf16(stripControlChars(raw.songKey || ''), MAX_FIELD_STRING_LENGTH),
    songName: safeSliceUtf16(stripControlChars(raw.songName || ''), MAX_FIELD_STRING_LENGTH),
    mode: safeSliceUtf16(stripControlChars(raw.mode || defaultMode).toUpperCase(), 32) || defaultMode,
    difficulty: safeSliceUtf16(stripControlChars(raw.difficulty || 'NORMAL').toUpperCase(), 64) || 'NORMAL',
    level: toRoundNonNegInt(raw.level, 0),
    bestScore: toRoundNonNegInt(raw.bestScore, 0),
    bestRate: toRateNumber(raw.bestRate, 0),
    bestGrade: normalizeGrade(raw.bestGrade),
    bestCombo: toRoundNonNegInt(raw.bestCombo, 0),
    clearStatus: normalizeClearStatus(raw.clearStatus),
    playCount: toRoundNonNegInt(raw.playCount, 0),
    updatedAt: safeSliceUtf16(String(raw.updatedAt || ''), 64),
  };
  if (raw.lastScore !== undefined && raw.lastScore !== null) {
    rec.lastScore = toRoundNonNegInt(raw.lastScore, rec.bestScore);
  }
  if (raw.lastRate !== undefined && raw.lastRate !== null) {
    rec.lastRate = toRateNumber(raw.lastRate, rec.bestRate);
  }
  if (typeof raw.lastPlayedAt === 'string' && raw.lastPlayedAt) {
    rec.lastPlayedAt = safeSliceUtf16(raw.lastPlayedAt, 64);
  }
  return rec;
}

function buildScoreCandidate(chart, result, nowIso, platformOverride = null) {
  const platform = resolveChartPlatform(chart, result?.mode, platformOverride);
  const defaultMode = platform === 'mobile' ? 'M8' : '4B';
  const key = buildScoreKey(chart, result?.mode, result?.difficulty, platform);
  const songKey = extractSongKey(chart);
  const songName = safeSliceUtf16(
    stripControlChars(
      chart?.displaySongName
      || chart?.display_song_name
      || chart?.songName
      || chart?.song_name
      || result?.songTitle
      || songKey
    ),
    MAX_FIELD_STRING_LENGTH
  );
  const rawSongId = chart?.songId ?? chart?.song_id;
  const songId = (rawSongId !== null && rawSongId !== undefined && rawSongId !== '' && Number.isFinite(Number(rawSongId)))
    ? Number(rawSongId)
    : null;
  const mode = safeSliceUtf16(stripControlChars(result?.mode ?? chart?.mode ?? defaultMode).toUpperCase(), 32) || defaultMode;
  const difficulty = safeSliceUtf16(stripControlChars(result?.difficulty ?? chart?.difficulty ?? 'NORMAL').toUpperCase(), 64) || 'NORMAL';
  const playScore = toRoundNonNegInt(result?.score ?? result?.bestScore, 0);
  const playRate = toRateNumber(result?.rate ?? result?.bestRate, 0);
  const playedAt = safeSliceUtf16(String(result?.updatedAt || nowIso), 64);

  return {
    key,
    recordType: scoreRecordTypeForPlatform(platform),
    chartId: safeSliceUtf16(String(result?.chartId ?? chart?.id ?? chart?.chartId ?? ''), MAX_FIELD_STRING_LENGTH),
    songId,
    songKey: safeSliceUtf16(songKey, MAX_FIELD_STRING_LENGTH),
    songName,
    mode,
    difficulty,
    level: toRoundNonNegInt(result?.level ?? chart?.level, 0),
    bestScore: playScore,
    bestRate: playRate,
    bestGrade: normalizeGrade(result?.grade ?? result?.bestGrade),
    bestCombo: toRoundNonNegInt(result?.maxCombo ?? result?.bestCombo, 0),
    clearStatus: normalizeClearStatus(result?.status ?? result?.clearStatus),
    playCount: 1,
    lastScore: playScore,
    lastRate: playRate,
    lastPlayedAt: playedAt,
    updatedAt: playedAt,
  };
}

/**
 * 合并两条成绩记录（幂等：用于远程/本地存档合并，playCount 取较大值）
 */
export function mergeScoreRecords(baseRaw, incomingRaw) {
  const key = (incomingRaw && incomingRaw.key) || (baseRaw && baseRaw.key) || '';
  if (!baseRaw && !incomingRaw) return null;
  if (!baseRaw) return normalizeScoreRecord(key, incomingRaw);
  if (!incomingRaw) return normalizeScoreRecord(key, baseRaw);

  const a = normalizeScoreRecord(key, baseRaw);
  const b = normalizeScoreRecord(key, incomingRaw);
  const preferBTime = compareIso(b.lastPlayedAt || b.updatedAt, a.lastPlayedAt || a.updatedAt) >= 0;
  const newer = preferBTime ? b : a;

  const merged = {
    key,
    recordType: scoreRecordTypeForPlatform(platformForScoreKey(key)),
    chartId: b.chartId || a.chartId,
    songId: b.songId !== null ? b.songId : a.songId,
    songKey: b.songKey || a.songKey,
    songName: b.songName || a.songName,
    mode: b.mode || a.mode,
    difficulty: b.difficulty || a.difficulty,
    level: b.level > 0 ? b.level : a.level,
    bestScore: Math.max(a.bestScore, b.bestScore),
    bestRate: Math.max(a.bestRate, b.bestRate),
    bestGrade: isBetterGrade(b.bestGrade, a.bestGrade) ? b.bestGrade : a.bestGrade,
    bestCombo: Math.max(a.bestCombo, b.bestCombo),
    clearStatus: isBetterClearStatus(b.clearStatus, a.clearStatus) ? b.clearStatus : a.clearStatus,
    playCount: Math.max(a.playCount, b.playCount),
    updatedAt: pickNewerIso(a.updatedAt, b.updatedAt),
  };
  if (newer.lastScore !== undefined) merged.lastScore = newer.lastScore;
  if (newer.lastRate !== undefined) merged.lastRate = newer.lastRate;
  if (newer.lastPlayedAt !== undefined) merged.lastPlayedAt = newer.lastPlayedAt;
  return merged;
}

/**
 * 将「本次单局新成绩」合并到已有成绩上（playCount 严格 +1，返回 { record, isNewRecord }）
 */
function mergePlayIntoRecord(prevRaw, candidate) {
  const prev = prevRaw ? normalizeScoreRecord(candidate.key, prevRaw) : null;
  if (!prev) {
    return {
      record: { ...candidate, playCount: 1 },
      isNewRecord: true,
    };
  }
  const isNewRecord = candidate.bestScore > prev.bestScore
    || (candidate.bestScore === prev.bestScore && candidate.bestRate > prev.bestRate);

  const merged = {
    key: candidate.key,
    recordType: candidate.recordType || scoreRecordTypeForPlatform(platformForScoreKey(candidate.key)),
    chartId: candidate.chartId || prev.chartId,
    songId: candidate.songId !== null ? candidate.songId : prev.songId,
    songKey: candidate.songKey || prev.songKey,
    songName: candidate.songName || prev.songName,
    mode: candidate.mode || prev.mode,
    difficulty: candidate.difficulty || prev.difficulty,
    level: candidate.level > 0 ? candidate.level : prev.level,
    bestScore: Math.max(prev.bestScore, candidate.bestScore),
    bestRate: Math.max(prev.bestRate, candidate.bestRate),
    bestGrade: isBetterGrade(candidate.bestGrade, prev.bestGrade) ? candidate.bestGrade : prev.bestGrade,
    bestCombo: Math.max(prev.bestCombo, candidate.bestCombo),
    clearStatus: isBetterClearStatus(candidate.clearStatus, prev.clearStatus) ? candidate.clearStatus : prev.clearStatus,
    playCount: prev.playCount + 1,
    lastScore: candidate.lastScore,
    lastRate: candidate.lastRate,
    lastPlayedAt: candidate.lastPlayedAt,
    updatedAt: pickNewerIso(prev.updatedAt, candidate.updatedAt),
  };

  return { record: merged, isNewRecord };
}

function applyPlayToProfile(prevRaw, danUpdate, nowIso, platform = 'pc') {
  const safePlatform = normalizePlatform(platform, 'pc');
  const prev = normalizeProfileRecord(prevRaw, safePlatform);
  const nextRp = danUpdate && danUpdate.applied ? danUpdate.nextRp : prev.danRp;
  const nextTier = getDanTier(nextRp);
  return {
    key: profileKeyForPlatform(safePlatform),
    recordType: profileRecordTypeForPlatform(safePlatform),
    danRp: nextRp,
    peakDanRp: Math.max(prev.peakDanRp, nextRp),
    danTierId: nextTier.id,
    danTitle: nextTier.title,
    rankedPlays: prev.rankedPlays + (danUpdate && danUpdate.applied ? 1 : 0),
    rankedWins: prev.rankedWins + (danUpdate && danUpdate.applied && danUpdate.deltaRp >= 0 ? 1 : 0),
    totalPlayCount: prev.totalPlayCount + 1,
    lastDeltaRp: danUpdate && danUpdate.applied ? danUpdate.deltaRp : prev.lastDeltaRp,
    updatedAt: nowIso,
  };
}

/**
 * 合并远程与本地 favorites:shared 映射：
 * - 非 djxsl: 收藏键：保留远程与本地所有键（键冲突时以远程为主，可通过 preferLocalFavorites 切换）
 * - djxsl:score:* / djxsl:mscore:* 成绩键：按最高成绩合并，playCount 取较大值
 * - djxsl:profile:v1 / djxsl:mprofile:v1 段位档案：按最新 updatedAt 取当前段位分，保留最大 peakDanRp / totalPlayCount
 * - 其他 djxsl:* 键：保留双方内容，冲突时以本地最新为准
 */
export function mergeFavoriteMaps(remoteRaw, localRaw, { preferLocalFavorites = false } = {}) {
  const remote = normalizeFavoriteMap(remoteRaw);
  const local = normalizeFavoriteMap(localRaw);
  const merged = {};

  for (const key of Object.keys(remote)) {
    merged[key] = { ...remote[key] };
  }

  for (const key of Object.keys(local)) {
    if (!Object.prototype.hasOwnProperty.call(merged, key)) {
      merged[key] = { ...local[key] };
      continue;
    }
    if (key === DJXSL_PROFILE_KEY) {
      merged[key] = mergeProfileRecords(merged[key], local[key], 'pc');
    } else if (key === DJXSL_MOBILE_PROFILE_KEY) {
      merged[key] = mergeProfileRecords(merged[key], local[key], 'mobile');
    } else if (isScoreKey(key)) {
      merged[key] = mergeScoreRecords(merged[key], local[key]);
    } else if (key.startsWith(DJXSL_PREFIX)) {
      merged[key] = { ...merged[key], ...local[key] };
    } else if (preferLocalFavorites) {
      merged[key] = { ...local[key] };
    }
  }

  return normalizeFavoriteMap(merged);
}

function getDefaultStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (err) {
    return null;
  }
}

function getDefaultFetch() {
  return typeof fetch === 'function' ? (...args) => fetch(...args) : null;
}

function createCodedError(message, code, extra = {}) {
  const err = new Error(message);
  err.code = code;
  Object.assign(err, extra);
  return err;
}

function scoreMatchesTarget(record, songKeyOrId) {
  if (!record || songKeyOrId === null || songKeyOrId === undefined || songKeyOrId === '') return false;
  const recordSongId = record.songId !== null && record.songId !== undefined && record.songId !== ''
    ? Number(record.songId)
    : NaN;
  const hasPositiveRecordId = Number.isFinite(recordSongId) && recordSongId > 0;

  if (typeof songKeyOrId === 'object') {
    const rawId = songKeyOrId.songId ?? songKeyOrId.song_id;
    const targetId = rawId !== null && rawId !== undefined && rawId !== '' ? Number(rawId) : NaN;
    if (hasPositiveRecordId && Number.isFinite(targetId) && targetId > 0 && recordSongId === targetId) {
      return true;
    }
    const keyCandidates = [
      songKeyOrId.songKey,
      songKeyOrId.rowKey,
      songKeyOrId.row_key,
      songKeyOrId.songName,
      songKeyOrId.song_name,
      songKeyOrId.displaySongName,
      songKeyOrId.display_song_name,
      songKeyOrId.chartId,
      songKeyOrId.id,
    ];
    for (const raw of keyCandidates) {
      const candidate = String(raw ?? '').trim();
      if (!candidate) continue;
      if (record.songKey && record.songKey === candidate) return true;
      if (record.songName && record.songName === candidate) return true;
      if (record.chartId && record.chartId === candidate) return true;
    }
    return false;
  }

  if (typeof songKeyOrId === 'number') {
    if (!Number.isFinite(songKeyOrId) || songKeyOrId <= 0) return false;
    return hasPositiveRecordId && recordSongId === songKeyOrId;
  }

  const target = String(songKeyOrId).trim();
  if (!target) return false;
  if (record.songKey && record.songKey === target) return true;
  if (record.songName && record.songName === target) return true;
  if (record.chartId && record.chartId === target) return true;
  if (hasPositiveRecordId && String(recordSongId) === target) return true;
  return false;
}

function compareScoresDesc(a, b) {
  if ((b.bestScore || 0) !== (a.bestScore || 0)) return (b.bestScore || 0) - (a.bestScore || 0);
  if ((b.bestRate || 0) !== (a.bestRate || 0)) return (b.bestRate || 0) - (a.bestRate || 0);
  return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
}

export class DJXSLArchiveStore {
  constructor(options = {}) {
    this.apiBase = String(options.apiBase || FAV_API_BASE);
    this.leaderboardApiBase = String(options.leaderboardApiBase || LEADERBOARD_API_BASE);
    this.storage = options.storage !== undefined ? options.storage : getDefaultStorage();
    this.fetchImpl = options.fetchImpl !== undefined ? options.fetchImpl : getDefaultFetch();
    this.timeoutMs = Math.max(1000, Number(options.timeoutMs) || FAV_REQUEST_TIMEOUT_MS);
    this.maxConflictRetries = Number.isInteger(options.maxConflictRetries) && options.maxConflictRetries >= 0
      ? options.maxConflictRetries
      : DEFAULT_CONFLICT_RETRIES;
    this.platform = options.platform ? normalizePlatform(options.platform, detectPlatform()) : detectPlatform();
    this._memoryVisitorId = '';
  }

  getPlatform() {
    return this.platform;
  }

  _effectivePlatform(override) {
    if (override === 'mobile' || override === 'pc') return override;
    return this.platform;
  }

  _storageGetRaw(key) {
    if (!this.storage || typeof this.storage.getItem !== 'function') return null;
    try {
      const raw = this.storage.getItem(key);
      return raw === null || raw === undefined ? null : JSON.parse(raw);
    } catch (err) {
      return null;
    }
  }

  _storageSetRaw(key, value) {
    if (!this.storage || typeof this.storage.setItem !== 'function') return false;
    try {
      this.storage.setItem(key, JSON.stringify(value));
      if (key === FAVORITES_KEY && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
          window.dispatchEvent(new CustomEvent('favorites:shared:changed', { detail: value }));
        } catch (e) { /* 忽略事件派发异常 */ }
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  getOrCreateVisitorId() {
    if (this.storage && typeof this.storage.getItem === 'function') {
      try {
        const raw = this.storage.getItem(DJXSL_VISITOR_KEY);
        if (typeof raw === 'string' && raw.trim()) {
          let val = raw.trim();
          if (val.startsWith('"') && val.endsWith('"')) {
            try { val = JSON.parse(val); } catch (e) { /* ignore */ }
          }
          if (typeof val === 'string' && /^[a-f0-9]{32,128}$/i.test(val)) {
            return val;
          }
        }
      } catch (err) { /* ignore */ }
    }
    if (this._memoryVisitorId) return this._memoryVisitorId;
    const generated = generateVisitorHex();
    this._memoryVisitorId = generated;
    if (this.storage && typeof this.storage.setItem === 'function') {
      try {
        this.storage.setItem(DJXSL_VISITOR_KEY, generated);
      } catch (err) { /* ignore */ }
    }
    return generated;
  }

  getActiveArchiveName() {
    const val = this._storageGetRaw(FAV_CURRENT_KEY);
    return typeof val === 'string' ? val.trim() : '';
  }

  hasActiveArchive() {
    return Boolean(this.getActiveArchiveName());
  }

  validateArchiveName(name) {
    return validateArchiveName(name);
  }

  isAutoSyncEnabled() {
    return this._storageGetRaw(FAV_AUTO_SYNC_KEY) === true;
  }

  readFavoritesMap() {
    return normalizeFavoriteMap(this._storageGetRaw(FAVORITES_KEY));
  }

  writeFavoritesMap(map, { archiveName, updateAck = false } = {}) {
    const normalized = normalizeFavoriteMap(map);
    this._storageSetRaw(FAVORITES_KEY, normalized);
    if (archiveName !== undefined) {
      const cleanName = String(archiveName || '').trim();
      this._storageSetRaw(FAV_CURRENT_KEY, cleanName);
    }
    if (updateAck) {
      const ackName = archiveName !== undefined ? String(archiveName || '').trim() : this.getActiveArchiveName();
      if (ackName) {
        this._storageSetRaw(FAV_LAST_ACK_KEY, {
          name: ackName,
          signature: favoriteMapSignature(normalized),
        });
      }
    }
    return normalized;
  }

  getDanProfile(platform = null) {
    const p = this._effectivePlatform(platform);
    const map = this.readFavoritesMap();
    const profile = normalizeProfileRecord(map[profileKeyForPlatform(p)], p);
    return {
      ...profile,
      platform: p,
      danTier: getDanTier(profile.danRp),
    };
  }

  async _request(url, options = {}) {
    if (!this.fetchImpl) {
      throw createCodedError('当前环境不支持网络请求', 'NETWORK_UNAVAILABLE');
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timedOut = false;
    let timerId = null;
    if (controller) {
      timerId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, this.timeoutMs);
    }
    try {
      const response = await this.fetchImpl(url, {
        ...options,
        ...(controller ? { signal: controller.signal } : {}),
      });
      const bodyText = await response.text();
      return { response, bodyText };
    } catch (error) {
      if (timedOut) {
        throw createCodedError('请求超时，请稍后重试', 'REQUEST_TIMEOUT', { name: 'TimeoutError', cause: error });
      }
      throw error;
    } finally {
      if (timerId !== null) clearTimeout(timerId);
    }
  }

  async fetchRemoteArchive(name) {
    const checked = validateArchiveName(name);
    if (checked.error) {
      throw createCodedError(checked.error, 'INVALID_ARCHIVE_NAME', { status: 400 });
    }
    const url = `${this.apiBase}${encodeURIComponent(checked.name)}`;
    const { response: res, bodyText } = await this._request(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });
    if (res.status === 404) {
      return { exists: false, songs: {}, savedAt: '', etag: '' };
    }
    if (!res.ok) {
      throw createCodedError(`服务器返回 ${res.status}`, 'HTTP_ERROR', { status: res.status });
    }
    let data = null;
    try {
      data = JSON.parse(bodyText);
    } catch (err) {
      throw createCodedError('线上存档内容无效', 'INVALID_PAYLOAD');
    }
    if (!data || !data.songs || typeof data.songs !== 'object' || Array.isArray(data.songs)) {
      throw createCodedError('线上存档内容无效', 'INVALID_PAYLOAD');
    }
    return {
      exists: true,
      songs: normalizeFavoriteMap(data.songs),
      savedAt: typeof data.savedAt === 'string' ? data.savedAt : '',
      etag: normalizeEtag(data.etag || (res.headers && typeof res.headers.get === 'function' ? res.headers.get('etag') : '')),
    };
  }

  async putRemoteArchive(name, songs, expectedEtag) {
    const checked = validateArchiveName(name);
    if (checked.error) {
      throw createCodedError(checked.error, 'INVALID_ARCHIVE_NAME', { status: 400 });
    }
    const payload = { songs: normalizeFavoriteMap(songs) };
    if (expectedEtag !== undefined) {
      payload.expectedEtag = expectedEtag;
    }
    const url = `${this.apiBase}${encodeURIComponent(checked.name)}`;
    const { response: res, bodyText } = await this._request(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
    });
    let data = null;
    try {
      data = bodyText ? JSON.parse(bodyText) : null;
    } catch (err) {
      data = null;
    }
    const headerEtag = res.headers && typeof res.headers.get === 'function' ? res.headers.get('etag') : '';
    const etag = normalizeEtag((data && data.etag) || headerEtag);
    if (res.status === 409) {
      throw createCodedError('线上存档刚被其他页面或设备更新，请重新确认', 'FAVORITE_ARCHIVE_CONFLICT', {
        status: 409,
        etag,
      });
    }
    if (!res.ok) {
      throw createCodedError(`服务器返回 ${res.status}`, 'HTTP_ERROR', { status: res.status });
    }
    if (!data || typeof data !== 'object') {
      throw createCodedError('服务器返回了无效内容', 'INVALID_PAYLOAD');
    }
    return {
      ...data,
      etag,
    };
  }

  async loadExistingArchive(name) {
    const checked = validateArchiveName(name);
    if (checked.error) {
      throw createCodedError(checked.error, 'INVALID_ARCHIVE_NAME', { status: 400 });
    }
    const remote = await this.fetchRemoteArchive(checked.name);
    if (!remote.exists) {
      throw createCodedError(`未找到存档「${checked.name}」`, 'ARCHIVE_NOT_FOUND', { status: 404 });
    }
    const local = this.readFavoritesMap();
    const merged = mergeFavoriteMaps(remote.songs, local, { preferLocalFavorites: false });
    this.writeFavoritesMap(merged, { archiveName: checked.name, updateAck: true });
    const keys = Object.keys(merged);
    const scoreCount = keys.filter(k => isScoreKey(k)).length;
    const favoriteCount = keys.filter(k => !k.startsWith(DJXSL_PREFIX)).length;
    return {
      ok: true,
      name: checked.name,
      songs: merged,
      remoteSongs: remote.songs,
      etag: remote.etag,
      savedAt: remote.savedAt,
      favoriteCount,
      scoreCount,
    };
  }

  async createNewArchive(name) {
    const checked = validateArchiveName(name);
    if (checked.error) {
      throw createCodedError(checked.error, 'INVALID_ARCHIVE_NAME', { status: 400 });
    }
    const remote = await this.fetchRemoteArchive(checked.name);
    if (remote.exists) {
      throw createCodedError(`存档「${checked.name}」已存在`, 'ARCHIVE_EXISTS', { status: 409, etag: remote.etag });
    }
    const local = this.readFavoritesMap();
    let putRes;
    try {
      putRes = await this.putRemoteArchive(checked.name, local, null);
    } catch (error) {
      if (error && (error.status === 409 || error.code === 'FAVORITE_ARCHIVE_CONFLICT')) {
        throw createCodedError(`存档「${checked.name}」已存在`, 'ARCHIVE_EXISTS', { status: 409, etag: error.etag || '' });
      }
      throw error;
    }
    this.writeFavoritesMap(local, { archiveName: checked.name, updateAck: true });
    return {
      ok: true,
      name: checked.name,
      songs: local,
      etag: putRes.etag,
      savedAt: putRes.savedAt || '',
    };
  }

  async syncNow(nameOverride) {
    const targetName = nameOverride !== undefined ? String(nameOverride || '').trim() : this.getActiveArchiveName();
    if (!targetName) {
      return { ok: false, synced: false, reason: 'no_active_archive' };
    }
    const checked = validateArchiveName(targetName);
    if (checked.error) {
      return { ok: false, synced: false, offline: false, error: checked.error, code: 'INVALID_ARCHIVE_NAME' };
    }
    const archiveName = checked.name;
    const maxAttempts = this.maxConflictRetries + 1;
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const remote = await this.fetchRemoteArchive(archiveName);
        const local = this.readFavoritesMap();
        const merged = mergeFavoriteMaps(remote.songs, local, { preferLocalFavorites: false });
        const expectedEtag = remote.exists ? (remote.etag || undefined) : null;
        const putRes = await this.putRemoteArchive(archiveName, merged, expectedEtag);
        this.writeFavoritesMap(merged, { archiveName, updateAck: true });
        return {
          ok: true,
          synced: true,
          offline: false,
          name: archiveName,
          songs: merged,
          etag: putRes.etag,
          savedAt: putRes.savedAt || '',
          attempts: attempt,
        };
      } catch (error) {
        lastError = error;
        const isConflict = error && (error.status === 409 || error.code === 'FAVORITE_ARCHIVE_CONFLICT');
        if (isConflict && attempt < maxAttempts) {
          continue;
        }
        break;
      }
    }

    return {
      ok: false,
      synced: false,
      offline: true,
      name: archiveName,
      error: lastError ? (lastError.message || String(lastError)) : '同步失败',
      code: lastError && lastError.code ? lastError.code : '',
    };
  }

  _computeLeaderboardStatsFromMap(map, platform = 'pc') {
    const prefix = scorePrefixForPlatform(this._effectivePlatform(platform));
    let clearedCharts = 0;
    let rateSum = 0;
    let rateCount = 0;
    for (const key of Object.keys(map || {})) {
      if (!key.startsWith(prefix)) continue;
      const rec = map[key];
      if (!rec || typeof rec !== 'object') continue;
      const status = String(rec.clearStatus || '').toUpperCase();
      if (status === 'CLEAR' || status === 'MAX COMBO' || status === 'PERFECT PLAY') clearedCharts += 1;
      const r = Number(rec.bestRate);
      if (Number.isFinite(r) && r > 0) {
        rateSum += r;
        rateCount += 1;
      }
    }
    const avgRate = rateCount ? Math.round((rateSum / rateCount) * 100) / 100 : 0;
    return { clearedCharts, avgRate };
  }

  async _reportLeaderboardBestEffort({ archiveName, profile, map, candidate, platform }) {
    if (!this.fetchImpl || !archiveName) {
      return { leaderboardSynced: false, leaderboardError: '' };
    }
    const targetPlatform = this._effectivePlatform(platform);
    try {
      const visitorId = this.getOrCreateVisitorId();
      const { clearedCharts, avgRate } = this._computeLeaderboardStatsFromMap(map, targetPlatform);
      const body = {
        platform: targetPlatform,
        archiveName,
        danRp: profile.danRp,
        peakDanRp: profile.peakDanRp,
        danTierId: profile.danTierId,
        danTitle: profile.danTitle,
        rankedPlays: profile.rankedPlays,
        clearedCharts,
        avgRate,
        chartId: candidate.chartId || '',
        score: candidate.lastScore,
        rate: candidate.lastRate,
        grade: candidate.bestGrade,
        clearStatus: candidate.clearStatus,
        isFullPlay: true,
      };
      const { response: res, bodyText } = await this._request(this.leaderboardApiBase, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-djxsl-visitor': visitorId,
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      let data = null;
      try { data = bodyText ? JSON.parse(bodyText) : null; } catch (e) { data = null; }
      if (!res.ok) {
        return {
          leaderboardSynced: false,
          leaderboardError: (data && data.error) || `排行榜返回 ${res.status}`,
          leaderboardCode: (data && data.code) || '',
        };
      }
      return {
        leaderboardSynced: true,
        platform: data?.platform || targetPlatform,
        worldRank: data?.worldRank ?? null,
        worldTotal: data?.worldTotal ?? null,
        chartRank: data?.chartRank ?? null,
        chartTotal: data?.chartTotal ?? null,
        leaderboardError: '',
      };
    } catch (err) {
      return {
        leaderboardSynced: false,
        leaderboardError: err ? (err.message || String(err)) : '排行榜上报失败',
      };
    }
  }

  async recordPlayResult(chart, result, { rankedEnabled = true, isOfficialChart = true, platform = null } = {}) {
    if (!result || result.isFullPlay === false) {
      return { saved: false, reason: 'partial_play' };
    }
    const targetPlatform = platform === 'mobile' || platform === 'pc'
      ? platform
      : (result?.mode || chart?.mode || chart?.platform
        ? resolveChartPlatform(chart, result?.mode, null)
        : this.platform);
    const profileKey = profileKeyForPlatform(targetPlatform);
    const nowIso = new Date().toISOString();
    const candidate = buildScoreCandidate(chart, result, nowIso, targetPlatform);
    const key = candidate.key;

    const localMap = this.readFavoritesMap();
    const { record: updatedLocal, isNewRecord } = mergePlayIntoRecord(localMap[key], candidate);
    const prevLocalProfile = normalizeProfileRecord(localMap[profileKey], targetPlatform);
    const localDanUpdate = computeRankedDelta({
      currentRp: prevLocalProfile.danRp,
      chart,
      rate: candidate.lastRate,
      clearStatus: candidate.clearStatus,
      rankedEnabled,
      isOfficialChart,
      isFullPlay: true,
    });
    const updatedLocalProfile = applyPlayToProfile(prevLocalProfile, localDanUpdate, nowIso, targetPlatform);

    localMap[key] = updatedLocal;
    localMap[profileKey] = updatedLocalProfile;
    this.writeFavoritesMap(localMap);

    const archiveName = this.getActiveArchiveName();
    if (!archiveName) {
      return {
        saved: true,
        synced: false,
        offline: false,
        reason: 'no_active_archive',
        platform: targetPlatform,
        isNewRecord,
        record: updatedLocal,
        key,
        danUpdate: localDanUpdate,
        profile: { ...updatedLocalProfile, platform: targetPlatform, danTier: getDanTier(updatedLocalProfile.danRp) },
        leaderboardSynced: false,
      };
    }

    const maxAttempts = this.maxConflictRetries + 1;
    let lastError = null;
    let finalSynced = false;
    let finalRecord = updatedLocal;
    let finalProfile = updatedLocalProfile;
    let finalDanUpdate = localDanUpdate;
    let finalMap = localMap;
    let putRes = null;
    let finalAttempts = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      finalAttempts = attempt;
      try {
        const remote = await this.fetchRemoteArchive(archiveName);
        const latestLocal = this.readFavoritesMap();
        const merged = mergeFavoriteMaps(remote.songs, latestLocal, { preferLocalFavorites: false });

        // 基于远程最新成绩叠加本次单局（避免重试或并发导致 playCount 丢失或重复累加）
        const { record: playMerged } = mergePlayIntoRecord(remote.songs[key] || null, candidate);
        merged[key] = {
          ...playMerged,
          playCount: Math.max(playMerged.playCount, updatedLocal.playCount),
        };

        // 基于远程最新段位档案叠加本次单局 RP 变化
        const remoteProfile = remote.songs[profileKey]
          ? normalizeProfileRecord(remote.songs[profileKey], targetPlatform)
          : prevLocalProfile;
        const attemptDanUpdate = computeRankedDelta({
          currentRp: remoteProfile.danRp,
          chart,
          rate: candidate.lastRate,
          clearStatus: candidate.clearStatus,
          rankedEnabled,
          isOfficialChart,
          isFullPlay: true,
        });
        const attemptProfile = applyPlayToProfile(remoteProfile, attemptDanUpdate, nowIso, targetPlatform);
        merged[profileKey] = {
          ...attemptProfile,
          totalPlayCount: Math.max(attemptProfile.totalPlayCount, updatedLocalProfile.totalPlayCount),
          rankedPlays: Math.max(attemptProfile.rankedPlays, updatedLocalProfile.rankedPlays),
          rankedWins: Math.max(attemptProfile.rankedWins, updatedLocalProfile.rankedWins),
          peakDanRp: Math.max(attemptProfile.peakDanRp, updatedLocalProfile.peakDanRp),
        };

        const expectedEtag = remote.exists ? (remote.etag || undefined) : null;
        putRes = await this.putRemoteArchive(archiveName, merged, expectedEtag);
        this.writeFavoritesMap(merged, { archiveName, updateAck: true });
        finalSynced = true;
        finalRecord = merged[key];
        finalProfile = merged[profileKey];
        finalDanUpdate = attemptDanUpdate;
        finalMap = merged;
        break;
      } catch (error) {
        lastError = error;
        const isConflict = error && (error.status === 409 || error.code === 'FAVORITE_ARCHIVE_CONFLICT');
        if (isConflict && attempt < maxAttempts) {
          continue;
        }
        break;
      }
    }

    const lbRes = await this._reportLeaderboardBestEffort({
      archiveName,
      profile: finalProfile,
      map: finalMap,
      candidate,
      platform: targetPlatform,
    });

    if (finalSynced) {
      return {
        saved: true,
        synced: true,
        offline: false,
        platform: targetPlatform,
        isNewRecord,
        record: finalRecord,
        key,
        archiveName,
        etag: putRes?.etag || '',
        savedAt: putRes?.savedAt || '',
        attempts: finalAttempts,
        danUpdate: finalDanUpdate,
        profile: { ...finalProfile, platform: targetPlatform, danTier: getDanTier(finalProfile.danRp) },
        ...lbRes,
      };
    }

    return {
      saved: true,
      synced: false,
      offline: true,
      platform: targetPlatform,
      isNewRecord,
      record: updatedLocal,
      key,
      archiveName,
      danUpdate: localDanUpdate,
      profile: { ...updatedLocalProfile, platform: targetPlatform, danTier: getDanTier(updatedLocalProfile.danRp) },
      error: lastError ? (lastError.message || String(lastError)) : '同步失败',
      code: lastError && lastError.code ? lastError.code : '',
      ...lbRes,
    };
  }

  isSongFavorited(songOrChart) {
    if (!songOrChart || typeof songOrChart !== 'object') return false;
    const map = this.readFavoritesMap();
    const candidates = [
      songOrChart.row_key,
      songOrChart.rowKey,
      songOrChart.song_name,
      songOrChart.songName,
      songOrChart.display_song_name,
      songOrChart.displaySongName,
    ];
    for (const rawName of candidates) {
      const name = String(rawName || '').trim();
      if (!name) continue;
      const favKey = `name:${name}`;
      if (!favKey.startsWith(DJXSL_PREFIX) && Object.prototype.hasOwnProperty.call(map, favKey)) {
        return true;
      }
    }
    return false;
  }

  getAllScores(platform = null) {
    const p = this._effectivePlatform(platform);
    const prefix = scorePrefixForPlatform(p);
    const map = this.readFavoritesMap();
    const list = [];
    for (const key of Object.keys(map)) {
      if (!key.startsWith(prefix)) continue;
      const normalized = normalizeScoreRecord(key, map[key]);
      if (normalized) list.push(normalized);
    }
    list.sort(compareScoresDesc);
    return list;
  }

  getSongScores(songKeyOrId, platform = null) {
    return this.getAllScores(platform).filter(record => scoreMatchesTarget(record, songKeyOrId));
  }

  getBestSongScore(songKeyOrId, mode = null, platform = null) {
    const modeFilter = mode !== null && mode !== undefined && String(mode).trim() !== ''
      ? String(mode).trim().toUpperCase()
      : null;
    const matches = this.getSongScores(songKeyOrId, platform).filter(record => {
      if (!modeFilter) return true;
      return String(record.mode || '').toUpperCase() === modeFilter;
    });
    return matches.length ? matches[0] : null;
  }

  getPersonalPlayCountRanking(platform = null) {
    const all = this.getAllScores(platform);
    const groups = new Map();
    for (const rec of all) {
      const songGroupKey = (rec.songId !== null && rec.songId > 0)
        ? `id:${rec.songId}`
        : `key:${rec.songKey || rec.songName}`;
      if (!groups.has(songGroupKey)) {
        groups.set(songGroupKey, {
          groupKey: songGroupKey,
          songId: rec.songId,
          songKey: rec.songKey,
          songName: rec.songName,
          totalPlayCount: 0,
          bestScore: 0,
          bestRate: 0,
          bestGrade: '',
          clearStatus: '',
          lastPlayedAt: '',
          chartCount: 0,
          charts: [],
        });
      }
      const g = groups.get(songGroupKey);
      g.totalPlayCount += rec.playCount || 0;
      g.chartCount += 1;
      g.charts.push(rec);
      if ((rec.bestScore || 0) > g.bestScore) g.bestScore = rec.bestScore;
      if ((rec.bestRate || 0) > g.bestRate) g.bestRate = rec.bestRate;
      if (isBetterGrade(rec.bestGrade, g.bestGrade)) g.bestGrade = rec.bestGrade;
      if (isBetterClearStatus(rec.clearStatus, g.clearStatus)) g.clearStatus = rec.clearStatus;
      g.lastPlayedAt = pickNewerIso(g.lastPlayedAt, rec.lastPlayedAt || rec.updatedAt);
    }
    const list = [...groups.values()];
    for (const g of list) {
      g.charts.sort(compareScoresDesc);
    }
    list.sort((a, b) => {
      if (b.totalPlayCount !== a.totalPlayCount) return b.totalPlayCount - a.totalPlayCount;
      if (b.bestScore !== a.bestScore) return b.bestScore - a.bestScore;
      return b.bestRate - a.bestRate;
    });
    return list;
  }

  getPersonalScoreRanking({ mode = 'ALL', difficulty = 'ALL', sortBy = 'score', platform = null } = {}) {
    const modeFilter = String(mode || 'ALL').trim().toUpperCase();
    const diffFilter = String(difficulty || 'ALL').trim().toUpperCase();
    const sortKey = String(sortBy || 'score').trim().toLowerCase();

    const list = this.getAllScores(platform)
      .filter(rec => (modeFilter === 'ALL' || String(rec.mode || '').toUpperCase() === modeFilter))
      .filter(rec => (diffFilter === 'ALL' || String(rec.difficulty || '').toUpperCase() === diffFilter))
      .map(rec => ({
        ...rec,
        potential: singleChartSkillRating(rec.level || 0, rec.bestRate || 0),
      }));

    list.sort((a, b) => {
      if (sortKey === 'rate') {
        if (b.bestRate !== a.bestRate) return b.bestRate - a.bestRate;
        return b.bestScore - a.bestScore;
      }
      if (sortKey === 'potential') {
        if (b.potential !== a.potential) return b.potential - a.potential;
        return b.bestRate - a.bestRate;
      }
      return compareScoresDesc(a, b);
    });
    return list;
  }

  async fetchWorldDanLeaderboard({ limit = 100, platform = null } = {}) {
    const targetPlatform = this._effectivePlatform(platform);
    const safeLimit = Math.max(1, Math.min(200, Math.round(Number(limit) || 100)));
    if (!this.fetchImpl) {
      return { ok: false, offline: true, type: 'world', platform: targetPlatform, total: 0, entries: [], selfRank: null, selfEntry: null, error: '当前环境不支持网络请求' };
    }
    try {
      const visitorId = this.getOrCreateVisitorId();
      const url = `${this.leaderboardApiBase}?type=world&platform=${encodeURIComponent(targetPlatform)}&limit=${safeLimit}`;
      const { response: res, bodyText } = await this._request(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'x-djxsl-visitor': visitorId },
        cache: 'no-store',
      });
      if (!res.ok) {
        return { ok: false, offline: true, type: 'world', platform: targetPlatform, total: 0, entries: [], selfRank: null, selfEntry: null, error: `服务器返回 ${res.status}` };
      }
      const data = JSON.parse(bodyText);
      return {
        ...data,
        ok: true,
        offline: false,
        type: 'world',
        platform: data.platform || targetPlatform,
        entries: Array.isArray(data.entries) ? data.entries : [],
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        type: 'world',
        platform: targetPlatform,
        total: 0,
        entries: [],
        selfRank: null,
        selfEntry: null,
        error: err ? (err.message || String(err)) : '网络不可用',
      };
    }
  }

  async fetchSongLeaderboard(chartId, options = {}) {
    const targetPlatform = this._effectivePlatform(options?.platform);
    const normalizedChartId = chartId === undefined || chartId === null ? '' : String(chartId).trim();
    const selfRecord = normalizedChartId
      ? (this.getAllScores(targetPlatform).find(r => r.chartId === normalizedChartId) || null)
      : null;
    const safeLimit = Math.max(1, Math.min(200, Math.round(Number(options?.limit) || 50)));
    if (!normalizedChartId) {
      return { ok: false, offline: false, type: 'chart', platform: targetPlatform, chartId: null, total: 0, entries: [], selfRank: null, selfEntry: null, selfRecord, error: '缺少 chartId' };
    }
    if (!this.fetchImpl) {
      return { ok: false, offline: true, type: 'chart', platform: targetPlatform, chartId: normalizedChartId, total: 0, entries: [], selfRank: null, selfEntry: null, selfRecord, error: '当前环境不支持网络请求' };
    }
    try {
      const visitorId = this.getOrCreateVisitorId();
      const url = `${this.leaderboardApiBase}?type=chart&platform=${encodeURIComponent(targetPlatform)}&chartId=${encodeURIComponent(normalizedChartId)}&limit=${safeLimit}`;
      const { response: res, bodyText } = await this._request(url, {
        method: 'GET',
        headers: { accept: 'application/json', 'x-djxsl-visitor': visitorId },
        cache: 'no-store',
      });
      if (!res.ok) {
        return { ok: false, offline: true, type: 'chart', platform: targetPlatform, chartId: normalizedChartId, total: 0, entries: [], selfRank: null, selfEntry: null, selfRecord, error: `服务器返回 ${res.status}` };
      }
      const data = JSON.parse(bodyText);
      return {
        ...data,
        ok: true,
        offline: false,
        type: 'chart',
        platform: data.platform || targetPlatform,
        chartId: normalizedChartId,
        entries: Array.isArray(data.entries) ? data.entries : [],
        selfRecord,
      };
    } catch (err) {
      return {
        ok: false,
        offline: true,
        type: 'chart',
        platform: targetPlatform,
        chartId: normalizedChartId,
        total: 0,
        entries: [],
        selfRank: null,
        selfEntry: null,
        selfRecord,
        error: err ? (err.message || String(err)) : '网络不可用',
      };
    }
  }
}

export const djxslArchiveStore = new DJXSLArchiveStore();

if (typeof window !== 'undefined') {
  window.DJXSLArchiveStore = DJXSLArchiveStore;
  window.djxslArchiveStore = djxslArchiveStore;
}
