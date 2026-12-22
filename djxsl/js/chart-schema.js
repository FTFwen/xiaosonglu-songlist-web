export const SCHEMA_VERSION = 2;
export const MODES = Object.freeze(['4B', '6B']);
export const DIFFICULTIES = Object.freeze(['NORMAL', 'HARD', 'MAXIMUM', 'SC']);
export const NOTE_TYPES = Object.freeze(['tap', 'hold', 'side', 'side_hold', 'catch', 'critical']);
export const VALID_SNAPS = Object.freeze([1, 2, 4, 8, 12, 16]);
export const EXCLUDED_KEYWORDS_RE = /半场|清唱|半首|绿四句|片段|ED|重唱|以进错|进错|合唱/i;
export const MIN_AUDIO_BYTES = 3_000_000;
export const MAX_AUDIO_BYTES = 8_500_000;

export function laneCountForMode(mode) {
  return mode === '6B' ? 6 : 4;
}

export function keyLabelsForMode(mode) {
  return mode === '6B' ? ['S', 'D', 'F', 'J', 'K', 'L'] : ['D', 'F', 'J', 'K'];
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
  const mode = raw?.mode === '6B' ? '6B' : '4B';
  const count = laneCountForMode(mode);
  const bpm = Math.max(40, Math.min(300, Number(raw?.bpm) || 128));
  const offsetMs = Number.isFinite(Number(raw?.offsetMs)) ? Number(raw.offsetMs) : 0;
  const durationMs = Math.max(1000, Number(raw?.durationMs) || 180000);
  const validMain = new Set(Array.from({ length: count }, (_, i) => i));
  let seq = 1;
  const notes = [];
  for (const item of Array.isArray(raw?.notes) ? raw.notes : []) {
    if (!item || typeof item !== 'object') continue;
    const rawLane = item.lane;
    const rawType = String(item.type || '').toLowerCase();
    if (rawType === 'mine') continue;
    const isSide = rawLane === 'L' || rawLane === 'R' || rawType === 'side' || rawType === 'side_hold';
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
      });
    } else if (rawType === 'catch') {
      notes.push({ id, timeMs, lane, type: 'catch' });
    } else if (rawType === 'critical') {
      notes.push({ id, timeMs, lane, type: 'critical' });
    } else {
      notes.push({ id, timeMs, lane, type: 'tap' });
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
    mode,
    difficulty: String(raw?.difficulty || 'NORMAL').toUpperCase(),
    level: Math.max(1, Math.min(15, Math.round(Number(raw?.level) || 6))),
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
  return result;
}

export function validateChart(chart) {
  const errors = [];
  if (!chart || typeof chart !== 'object') return ['谱面不是有效的 JSON 对象'];
  if (!MODES.includes(chart.mode)) errors.push(`不支持的模式: ${chart.mode}`);
  const count = laneCountForMode(chart.mode);
  const validLanes = new Set([...Array.from({ length: count }, (_, i) => i), 'L', 'R']);
  const busy = new Map();
  for (const n of Array.isArray(chart.notes) ? chart.notes : []) {
    if (!validLanes.has(n.lane)) errors.push(`非法轨道 ${n.lane}`);
    if (n.timeMs < 0 || n.timeMs > chart.durationMs) errors.push(`音符时间越界: ${n.timeMs}ms`);
    const prevEnd = busy.get(n.lane) ?? -9999;
    if (n.timeMs <= prevEnd) errors.push(`轨道 ${n.lane} 在 ${n.timeMs}ms 存在重叠音符`);
    const isLong = n.type === 'hold' || n.type === 'side_hold';
    busy.set(n.lane, isLong ? Number(n.endMs || n.timeMs) + 30 : n.timeMs + 30);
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

export async function loadMainCatalogAndFilter() {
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

export async function loadChartManifest(url = 'charts/index.json') {
  let res;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error(`无法加载谱面索引（网络异常）：${url}`);
  }
  if (!res.ok) {
    throw new Error(`无法加载谱面索引（HTTP ${res.status}）：${url}`);
  }
  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new Error(`谱面索引 JSON 解析失败：${url}`);
  }
  const charts = Array.isArray(payload?.charts) ? payload.charts : [];
  const bySongId = new Map();
  const bySongKey = new Map();
  for (const meta of charts) {
    if (!meta || typeof meta !== 'object') continue;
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
  return { charts, bySongId, bySongKey };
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
