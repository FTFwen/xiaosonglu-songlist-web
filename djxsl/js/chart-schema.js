export const SCHEMA_VERSION = 3;
export const PLATFORMS = Object.freeze(['pc', 'mobile']);
export const MODES = Object.freeze(['4B', '6B', 'M8']);
export const DIFFICULTIES = Object.freeze(['NORMAL', 'MIDDLE', 'HARD', 'MAXIMUM', 'SC']);
export const NOTE_TYPES = Object.freeze(['tap', 'hold', 'side', 'side_hold', 'catch', 'critical']);
const COMPACT_TYPE_CODES = Object.freeze(['tap', 'hold', 'side', 'side_hold', 'catch', 'critical']);
export const VALID_SNAPS = Object.freeze([1, 2, 4, 8, 12, 16]);
export const EXCLUDED_KEYWORDS_RE = /半场|清唱|半首|绿四句|片段|ED|重唱|以进错|进错|合唱/i;
export const MIN_AUDIO_BYTES = 3_000_000;
export const MAX_AUDIO_BYTES = 8_500_000;

export function platformForMode(mode) {
  return mode === 'M8' ? 'mobile' : 'pc';
}

export function laneCountForMode(mode) {
  if (mode === 'M8') return 8;
  return mode === '6B' ? 6 : 4;
}

export function keyLabelsForMode(mode) {
  if (mode === 'M8') return ['1', '2', '3', '4', '5', '6', '7', '8'];
  return mode === '6B' ? ['S', 'D', 'F', 'J', 'K', 'L'] : ['D', 'F', 'J', 'K'];
}

export function detectPlatform(override) {
  if (override === 'mobile' || override === 'pc') return override;
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (nav) {
    if (nav.userAgentData?.mobile === true) return 'mobile';
    const ua = String(nav.userAgent || '');
    if (/Android|iPhone|iPod|iPad|Mobile|HarmonyOS/i.test(ua)) return 'mobile';
    if (nav.platform === 'MacIntel' && Number(nav.maxTouchPoints) > 1) return 'mobile';
  }
  try {
    if (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse) and (hover: none)').matches
    ) {
      return 'mobile';
    }
  } catch {}
  return 'pc';
}

export function beatMsOf(bpm) {
  const safe = Number(bpm);
  return Number.isFinite(safe) && safe > 0 ? 60000 / safe : 500;
}

export function snapTimeMs(rawMs, bpm, offsetMs = 0, snapDiv = 4) {
  const beatMs = beatMsOf(bpm);
  const stepMs = beatMs / Math.max(1, Number(snapDiv) || 4);
  const relative = Number(rawMs) - Number(offsetMs || 0);
  const snapped = Math.round(relative / stepMs) * stepMs + Number(offsetMs || 0);
  return Math.max(0, Math.round(snapped));
}

export function formatTimeMs(ms) {
  const clamped = Math.max(0, Number(ms) || 0);
  const totalSec = Math.floor(clamped / 1000);
  const mins = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const secs = String(totalSec % 60).padStart(2, '0');
  const cs = String(Math.floor((clamped % 1000) / 10)).padStart(2, '0');
  return `${mins}:${secs}.${cs}`;
}

export function resolveAudioUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) return '';
  if (/^(?:https?:|\/|\.\.\/|blob:|data:)/i.test(url)) return url;
  return `../${url.replace(/^\.?\//, '')}`;
}

export function normalizeChart(raw) {
  const mode = raw?.mode === 'M8' ? 'M8' : raw?.mode === '6B' ? '6B' : '4B';
  const isM8 = mode === 'M8';
  const platform = isM8 || raw?.platform === 'mobile' ? 'mobile' : 'pc';
  const count = laneCountForMode(mode);
  const bpm = Math.max(40, Math.min(300, Number(raw?.bpm) || 128));
  const offsetMs = Number.isFinite(Number(raw?.offsetMs)) ? Number(raw.offsetMs) : 0;
  const durationMs = Math.max(1000, Number(raw?.durationMs) || 180000);
  const validMain = new Set(Array.from({ length: count }, (_, i) => i));
  let seq = 1;
  const notes = [];
  const rawList = Array.isArray(raw?.notes) && raw.notes.length > 0
    ? raw.notes
    : Array.isArray(raw?.notesCompact)
    ? raw.notesCompact.map((tuple, idx) => {
        if (!Array.isArray(tuple)) return null;
        const [t, l, tc, endOr0, spanOr1] = tuple;
        const type = COMPACT_TYPE_CODES[Number(tc)] || 'tap';
        return {
          id: `c${idx + 1}`,
          timeMs: t,
          lane: l,
          type,
          ...(Number(endOr0) > 0 ? { endMs: endOr0 } : {}),
          ...(Number(spanOr1) > 1 ? { span: spanOr1 } : {}),
        };
      })
    : [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rawLane = item.lane;
    const rawType = String(item.type || '').toLowerCase();
    if (rawType === 'mine') continue;
    const isSide = rawLane === 'L' || rawLane === 'R' || rawType === 'side' || rawType === 'side_hold';
    if (isM8 && isSide) continue;
    let lane;
    if (isSide) {
      lane = rawLane === 'R' ? 'R' : 'L';
    } else {
      const n = Number(rawLane);
      if (!Number.isInteger(n) || !validMain.has(n)) continue;
      lane = n;
    }
    const id = String(item.id || `n${seq++}`);
    const timeMs = Math.max(0, Math.min(durationMs, Math.round(Number(item.timeMs) || 0)));
    const span = isM8
      ? Math.max(1, Math.min(3, 8 - lane, Math.round(Number(item.span) || 1)))
      : 1;
    const spanField = isM8 ? { span } : {};
    if (isSide) {
      if (rawType === 'side_hold' && Number(item.endMs) > timeMs + 60) {
        notes.push({
          id,
          timeMs,
          lane,
          type: 'side_hold',
          endMs: Math.min(durationMs, Math.round(Number(item.endMs))),
        });
      } else if (rawType === 'critical') {
        notes.push({ id, timeMs, lane, type: 'critical' });
      } else {
        notes.push({ id, timeMs, lane, type: 'side' });
      }
    } else if (rawType === 'hold' && Number(item.endMs) > timeMs + 60) {
      notes.push({
        id,
        timeMs,
        lane,
        type: 'hold',
        endMs: Math.min(durationMs, Math.round(Number(item.endMs))),
        ...spanField,
      });
    } else if (rawType === 'catch') {
      if (isM8) {
        notes.push({ id, timeMs, lane, type: 'catch', ...spanField });
      } else {
        // PC 模式已取消 catch 滑键，自动兼容归并为 tap 普通音符
        notes.push({ id, timeMs, lane, type: 'tap', ...spanField });
      }
    } else if (rawType === 'critical') {
      notes.push({ id, timeMs, lane, type: 'critical', ...spanField });
    } else {
      notes.push({ id, timeMs, lane, type: 'tap', ...spanField });
    }
  }
  notes.sort((a, b) => a.timeMs - b.timeMs || String(a.lane).localeCompare(String(b.lane)));
  const rawConst = Number(raw?.constant);
  const result = {
    schemaVersion: SCHEMA_VERSION,
    id: String(raw?.id || `song-${raw?.songId || 'custom'}-${mode.toLowerCase()}`),
    songId: Number(raw?.songId) || 0,
    songName: String(raw?.songName || '未命名曲目'),
    displaySongName: String(raw?.displaySongName || raw?.songName || '未命名曲目'),
    artist: String(raw?.artist || ''),
    language: String(raw?.language || ''),
    type: String(raw?.type || ''),
    audioUrl: String(raw?.audioUrl || ''),
    platform,
    mode,
    difficulty: String(raw?.difficulty || 'NORMAL').toUpperCase(),
    level: Math.max(1, Math.min(18, Math.round(Number(raw?.level) || 6))),
    bpm,
    offsetMs: Math.round(offsetMs * 10) / 10,
    durationMs: Math.round(durationMs),
    author: String(raw?.author || 'DJ.xsl Chart Editor'),
    sections: Array.isArray(raw?.sections) ? raw.sections : [],
    notes,
  };
  if (raw?.rowKey !== undefined && String(raw.rowKey).trim()) {
    result.rowKey = String(raw.rowKey).trim();
  }
  if (Number.isFinite(rawConst) && rawConst > 0) {
    result.constant = Math.round(rawConst * 100) / 100;
  }
  if (raw?.generator !== undefined && String(raw.generator).trim()) {
    result.generator = String(raw.generator).trim();
  }
  if (typeof raw?.handcrafted === 'boolean') {
    result.handcrafted = raw.handcrafted;
  }
  if (raw?.chartComment !== undefined && String(raw.chartComment).trim()) {
    result.chartComment = String(raw.chartComment).trim();
  }
  if (Number.isFinite(Number(raw?.singCount)) && Number(raw.singCount) > 0) {
    result.singCount = Math.round(Number(raw.singCount));
  }
  if (raw?.pack !== undefined && String(raw.pack).trim()) {
    result.pack = String(raw.pack).trim();
  }
  if (raw?.audioSha256 !== undefined && String(raw.audioSha256).trim()) {
    result.audioSha256 = String(raw.audioSha256).trim();
  }
  const rawEffEnd = Number(raw?.effectiveEndMs);
  if (Number.isFinite(rawEffEnd) && rawEffEnd >= 1000 && rawEffEnd <= durationMs) {
    result.effectiveEndMs = Math.round(rawEffEnd);
  }
  if (Array.isArray(raw?.scrollChanges) && raw.scrollChanges.length > 0) {
    const byTime = new Map();
    for (const sc of raw.scrollChanges) {
      if (!sc || typeof sc !== 'object') continue;
      const tRaw = Number(sc.timeMs);
      const mRaw = Number(sc.speedMult);
      if (!Number.isFinite(tRaw) || !Number.isFinite(mRaw)) continue;
      const timeMs = Math.max(0, Math.min(durationMs, Math.round(tRaw)));
      const speedMult = Math.round(Math.max(0.4, Math.min(2.5, mRaw)) * 100) / 100;
      const entry = { timeMs, speedMult };
      if (sc.label !== undefined && String(sc.label).trim()) {
        entry.label = String(sc.label).trim().slice(0, 24);
      }
      byTime.set(timeMs, entry);
    }
    const normalizedSv = [...byTime.values()].sort((a, b) => a.timeMs - b.timeMs);
    if (normalizedSv.length > 0) {
      result.scrollChanges = normalizedSv;
    }
  }
  return result;
}

export function maxHandsForM8Difficulty(difficulty) {
  const d = String(difficulty || '').toUpperCase();
  if (d === 'NORMAL' || d === 'MIDDLE') return 2;
  if (d === 'HARD') return 3;
  if (d === 'MAXIMUM') return 4;
  if (d === 'SC') return 6;
  return 4;
}

export function validateChart(chart) {
  const errors = [];
  if (!chart || typeof chart !== 'object') return ['谱面不是有效的 JSON 对象'];
  if (!MODES.includes(chart.mode)) errors.push(`不支持的模式: ${chart.mode}`);
  const isM8 = chart.mode === 'M8';
  const count = laneCountForMode(chart.mode);
  const validLanes = isM8
    ? new Set(Array.from({ length: count }, (_, i) => i))
    : new Set([...Array.from({ length: count }, (_, i) => i), 'L', 'R']);
  const busy = new Map();
  const noteList = Array.isArray(chart.notes) ? chart.notes : [];
  const catches = [];
  const intervals = [];

  for (const n of noteList) {
    if (!validLanes.has(n.lane)) {
      errors.push(`非法轨道 ${n.lane}`);
      continue;
    }
    if (isM8 && (n.type === 'side' || n.type === 'side_hold')) {
      errors.push(`M8 模式不允许侧轨音符: ${n.type}`);
      continue;
    }
    if (!isM8 && n.type === 'catch') {
      errors.push(`PC 模式不支持 catch 滑键`);
      continue;
    }
    if (n.timeMs < 0 || n.timeMs > chart.durationMs) {
      errors.push(`音符时间越界: ${n.timeMs}ms`);
    }
    const span = isM8 ? Math.round(Number(n.span) || 1) : 1;
    if (isM8 && (span < 1 || span > 3 || n.lane + span > count)) {
      errors.push(`M8 音符跨度越界: lane=${n.lane} span=${span}`);
    }
    const isLong = n.type === 'hold' || n.type === 'side_hold';
    const endMs = isLong ? Number(n.endMs || n.timeMs) : n.timeMs;
    if (isM8) {
      for (let l = n.lane; l < n.lane + Math.max(1, span); l++) {
        const prevEnd = busy.get(l) ?? -9999;
        if (n.timeMs <= prevEnd) {
          errors.push(`轨道 ${l} 在 ${n.timeMs}ms 存在重叠音符`);
        }
        busy.set(l, endMs + 30);
      }
      if (n.type === 'catch') {
        catches.push(n);
      } else {
        intervals.push({ start: n.timeMs, end: endMs, isLong });
      }
    } else {
      const prevEnd = busy.get(n.lane) ?? -9999;
      if (n.timeMs <= prevEnd) errors.push(`轨道 ${n.lane} 在 ${n.timeMs}ms 存在重叠音符`);
      busy.set(n.lane, endMs + 30);
    }
  }

  // M8 分难度同时在线手指数上限：NORMAL<=2，HARD<=3，MAXIMUM<=4，SC<=6（全面放开）；连续相邻 catch 滑链 dt <= 240ms 且轨距 <= 2 计 1 指
  if (isM8) {
    const maxAllowedHands = maxHandsForM8Difficulty(chart.difficulty);
    const sortedCatches = catches.slice().sort((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
    const chains = [];
    for (const c of sortedCatches) {
      let joined = null;
      for (let i = chains.length - 1; i >= 0; i--) {
        const ch = chains[i];
        const dt = c.timeMs - ch.end;
        if (dt > 240) continue;
        if (dt >= 0 && Math.abs(c.lane - ch.lastLane) <= 2) {
          joined = ch;
          break;
        }
      }
      if (joined) {
        joined.end = c.timeMs;
        joined.lastLane = c.lane;
      } else {
        chains.push({ start: c.timeMs, end: c.timeMs, lastLane: c.lane });
      }
    }
    for (const ch of chains) {
      intervals.push({ start: ch.start, end: ch.end, isLong: ch.end > ch.start });
    }
    const events = [];
    for (const iv of intervals) {
      if (iv.end > iv.start) {
        events.push({ time: iv.start, kind: 1, delta: 1 });
        events.push({ time: iv.end, kind: 0, delta: -1 });
      } else {
        events.push({ time: iv.start, kind: 1, delta: 1 });
        events.push({ time: iv.start, kind: 2, delta: -1 });
      }
    }
    events.sort((a, b) => a.time - b.time || a.kind - b.kind);
    let active = 0;
    let reportedTime = -1;
    for (const ev of events) {
      active += ev.delta;
      if (active > maxAllowedHands && ev.time !== reportedTime) {
        reportedTime = ev.time;
        errors.push(`M8 ${chart.difficulty || ''} 在 ${ev.time}ms 同时需要 ${active} 根手指（上限 ${maxAllowedHands} 指）`);
      }
    }
  }
  if (chart.scrollChanges !== undefined) {
    if (!Array.isArray(chart.scrollChanges)) {
      errors.push('scrollChanges 必须是数组');
    } else {
      for (const sc of chart.scrollChanges) {
        const t = Number(sc?.timeMs);
        const m = Number(sc?.speedMult);
        if (!Number.isFinite(t) || t < 0 || t > chart.durationMs) {
          errors.push(`变速节点时间越界: ${sc?.timeMs}ms`);
        }
        if (!Number.isFinite(m) || m < 0.4 || m > 2.5) {
          errors.push(`变速倍率越界: ${sc?.speedMult}（合法范围 0.4..2.5）`);
        }
      }
    }
  }
  return errors;
}

export function createEmptyChart(song, options = {}) {
  const mode = options.mode === '6B' ? '6B' : '4B';
  return normalizeChart({
    schemaVersion: SCHEMA_VERSION,
    id: `song-${song.song_id}-${mode.toLowerCase()}-custom`,
    songId: song.song_id,
    songName: song.song_name,
    displaySongName: song.display_song_name || song.song_name,
    artist: song.artist || '',
    language: song.language || '',
    type: song.type || '',
    audioUrl: song.audioUrl,
    mode,
    difficulty: options.difficulty || 'NORMAL',
    level: options.level || 5,
    bpm: options.bpm || 128,
    offsetMs: options.offsetMs || 0,
    durationMs: options.durationMs || song.estimatedDurationMs || 210000,
    author: 'Player Draft',
    sections: [],
    notes: [],
  });
}

export function countNoteTypes(notes) {
  let taps = 0;
  let holds = 0;
  let sides = 0;
  let sideHolds = 0;
  let catches = 0;
  let criticals = 0;
  for (const n of notes || []) {
    if (n.type === 'hold') holds++;
    else if (n.type === 'side_hold') sideHolds++;
    else if (n.type === 'side') sides++;
    else if (n.type === 'catch') catches++;
    else if (n.type === 'critical') criticals++;
    else taps++;
  }
  return {
    total: (notes || []).length,
    taps,
    holds,
    sides,
    sideHolds,
    catches,
    criticals,
  };
}

export async function loadMainCatalogAndFilter(snapshotUrl = 'data/song-snapshot.json') {
  // 优先加载冻结曲库快照，不再随主站歌单/音频更新而自动覆盖
  try {
    const snapRes = await fetch(snapshotUrl);
    if (snapRes && snapRes.ok) {
      const snap = await snapRes.json();
      const rawSongs = Array.isArray(snap?.songs) ? snap.songs : [];
      const eligible = rawSongs.map((song) => {
        const bytes = Number(song.audioBytes) || 0;
        return {
          ...song,
          singCount: Number(song.sing_count ?? song.singCount ?? 1),
          audioUrl: song.pinnedAudioUrl || song.audioUrl || '',
          audioBytes: bytes,
          audioSha256: song.audioSha256 || '',
          estimatedDurationMs: bytes ? Math.round((bytes / 24500) * 1000) : 210000,
        };
      });
      eligible.sort((a, b) => String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || '')));
      return {
        totalSongs: eligible.length,
        eligibleSongs: eligible,
        rejected: { repeated: 0, incompleteKeyword: 0, noAudio: 0, sizeOutOfRange: 0 },
        snapshotVersion: Number(snap?.snapshotVersion) || 1,
        frozenAt: String(snap?.frozenAt || ''),
      };
    }
  } catch {}

  const [catRes, audioRes, metricsRes] = await Promise.all([
    fetch('../data/xiaosonglu/song_catalog.json'),
    fetch('../data/xiaosonglu/audio_index.json'),
    fetch('data/audio-metrics.json').catch(() => null),
  ]);
  if (!catRes.ok || !audioRes.ok) {
    throw new Error('无法读取主站歌单数据');
  }
  const catalog = await catRes.json();
  const audioIndex = await audioRes.json();
  const metrics = metricsRes && metricsRes.ok ? await metricsRes.json() : { files: {} };

  const songs = Array.isArray(catalog?.songs) ? catalog.songs : [];
  const audios = audioIndex?.audios || {};
  const files = metrics?.files || {};

  const rejected = {
    repeated: 0,
    incompleteKeyword: 0,
    noAudio: 0,
    sizeOutOfRange: 0,
  };
  const eligible = [];

  for (const song of songs) {
    if (Number(song.sing_count) !== 1) {
      rejected.repeated++;
      continue;
    }
    const mapped = audios[song.song_name] || audios[song.row_key];
    if (!mapped) {
      rejected.noAudio++;
      continue;
    }
    const metaText = `${song.status_labels || ''} ${song.remark || ''}`;
    if (EXCLUDED_KEYWORDS_RE.test(metaText)) {
      rejected.incompleteKeyword++;
      continue;
    }
    const rel = String(mapped).split('?')[0].replace(/\\/g, '/');
    const info = files[rel];
    if (info && (info.bytes < MIN_AUDIO_BYTES || info.bytes > MAX_AUDIO_BYTES)) {
      rejected.sizeOutOfRange++;
      continue;
    }
    eligible.push({
      ...song,
      singCount: Number(song.sing_count) || 1,
      audioUrl: mapped,
      audioBytes: info?.bytes || 0,
      estimatedDurationMs: info?.bytes ? Math.round((info.bytes / 24500) * 1000) : 210000,
    });
  }

  eligible.sort((a, b) => String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || '')));
  return {
    totalSongs: songs.length,
    eligibleSongs: eligible,
    rejected,
    snapshotVersion: 0,
    frozenAt: '',
  };
}

export function canonicalSongKeyOf(songOrChart) {
  return String(
    songOrChart?.row_key ||
    songOrChart?.rowKey ||
    songOrChart?.song_name ||
    songOrChart?.songName ||
    songOrChart?.display_song_name ||
    songOrChart?.displaySongName ||
    ''
  ).trim();
}

const CHART_DATA_VERSION = 'v6';
const _packCache = new Map(); // resolvedPackUrl -> Promise<packPayload>

function withChartVersion(url) {
  const s = String(url || '').trim();
  if (!s || /^(?:https?:|blob:|data:)/i.test(s) || s.includes('?')) return s;
  return `${s}?v=${CHART_DATA_VERSION}`;
}

export function clearPackCache() {
  _packCache.clear();
}

export async function loadChartManifest(url, options = {}) {
  const targetPlatform = options.platform || detectPlatform();
  const targetUrl =
    url || withChartVersion(targetPlatform === 'mobile' ? 'charts/index-mobile.json' : 'charts/index-pc.json');
  let res;
  try {
    res = await fetch(targetUrl);
  } catch {
    throw new Error(`无法加载谱面索引（网络异常）：${targetUrl}`);
  }
  if (!res.ok) {
    throw new Error(`无法加载谱面索引（HTTP ${res.status}）：${targetUrl}`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`谱面索引 JSON 解析失败：${targetUrl}`);
  }
  const rawCharts = Array.isArray(payload?.charts) ? payload.charts : [];
  // 强隔离：仅保留目标平台谱面，PC 与 Mobile 严格不可见
  const charts = [];
  const bySongId = new Map();
  const bySongKey = new Map();
  for (const meta of rawCharts) {
    if (!meta || typeof meta !== 'object') continue;
    const itemPlatform = meta.platform || platformForMode(meta.mode);
    if (itemPlatform !== targetPlatform) continue;
    charts.push(meta);
    const songId = Number(meta.songId);
    if (Number.isFinite(songId) && songId > 0) {
      let idList = bySongId.get(songId);
      if (!idList) {
        idList = [];
        bySongId.set(songId, idList);
      }
      idList.push(meta);
    }
    const key = canonicalSongKeyOf(meta);
    if (key) {
      let keyList = bySongKey.get(key);
      if (!keyList) {
        keyList = [];
        bySongKey.set(key, keyList);
      }
      keyList.push(meta);
    }
  }
  return { charts, bySongId, bySongKey, platform: targetPlatform };
}

function resolveChartAssetUrl(rawPath) {
  const p = String(rawPath || '').trim();
  if (!p) return '';
  if (/^(?:https?:|\/|\.\.\/|blob:|data:|charts\/)/i.test(p)) return withChartVersion(p);
  return withChartVersion(`charts/${p.replace(/^\.?\//, '')}`);
}

export async function loadChartData(meta) {
  if (!meta || typeof meta !== 'object') {
    throw new Error('无效的谱面元数据');
  }
  if (meta.pack) {
    const packUrl = resolveChartAssetUrl(meta.pack);
    let packPromise = _packCache.get(packUrl);
    if (!packPromise) {
      packPromise = (async () => {
        const res = await fetch(packUrl);
        if (!res.ok) throw new Error(`分片包加载失败 (HTTP ${res.status}): ${packUrl}`);
        return await res.json();
      })().catch((err) => {
        _packCache.delete(packUrl);
        throw err;
      });
      _packCache.set(packUrl, packPromise);
    }
    const packPayload = await packPromise;
    let found = null;
    if (packPayload && typeof packPayload === 'object') {
      if (packPayload.charts && !Array.isArray(packPayload.charts)) {
        found = packPayload.charts[meta.id] || null;
      } else if (Array.isArray(packPayload.charts)) {
        found = packPayload.charts.find((c) => c && c.id === meta.id) || null;
      } else {
        found = packPayload[meta.id] || null;
      }
    }
    if (!found) {
      throw new Error(`分片包 ${packUrl} 中未找到谱面: ${meta.id}`);
    }
    return normalizeChart({ ...meta, ...found });
  }
  const pathUrl = resolveChartAssetUrl(meta.path);
  if (!pathUrl) {
    throw new Error(`谱面缺少路径: ${meta.id || ''}`);
  }
  const res = await fetch(pathUrl);
  if (!res.ok) {
    throw new Error(`谱面加载失败 (HTTP ${res.status}): ${pathUrl}`);
  }
  return normalizeChart(await res.json());
}

export function computeChartDensity(chart, bucketCount = 36) {
  const count = Math.max(1, Math.round(Number(bucketCount) || 36));
  const durationMs = Math.max(1000, Number(chart?.durationMs) || 180000);
  const durationSec = durationMs / 1000;
  const notes = Array.isArray(chart?.notes) ? chart.notes : [];
  const bucketMs = durationMs / count;
  const bucketSec = bucketMs / 1000;
  const bucketCounts = new Array(count).fill(0);
  let noteCount = 0;
  for (const n of notes) {
    const t = Number(n?.timeMs);
    if (!Number.isFinite(t)) continue;
    noteCount += 1;
    const idx = Math.max(0, Math.min(count - 1, Math.floor(t / bucketMs)));
    bucketCounts[idx] += 1;
  }
  const bins = bucketCounts.map((c) => Math.round((c / bucketSec) * 100) / 100);
  const peakNps = bins.reduce((max, v) => (v > max ? v : max), 0);
  const avgNps = Math.round((noteCount / durationSec) * 100) / 100;
  return {
    durationSec: Math.round(durationSec * 100) / 100,
    avgNps,
    peakNps,
    bins,
  };
}

export function downloadChartJson(chart) {
  const clean = normalizeChart(chart);
  const blob = new Blob([JSON.stringify(clean, null, 2) + '\n'], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = clean.displaySongName.replace(/[\\/:*?"<>|]/g, '_');
  a.href = url;
  a.download = `djxsl-${clean.songId || 'custom'}-${safeName}-${clean.mode}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
