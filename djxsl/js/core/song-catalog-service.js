// djxsl/js/core/song-catalog-service.js
// DJ.xsl 曲库索引、草稿读写、谱面解析、评分查询与深链查找纯业务服务（零 DOM 依赖，可独立单测）

import {
  canonicalSongKeyOf,
  loadChartData,
  normalizeChart,
} from '#core/chart-schema';
import { DJXSL_VISITOR_KEY } from '#core/archive-store';
import { formatDiffShort } from '#core/utils';

export function createSongCatalogService({
  state,
  archiveStore,
  preloader,
  storageDraftPrefix,
  defaultMode,
  communityApiUrl,
  storage = typeof localStorage !== 'undefined' ? localStorage : null,
  fetchFn = typeof fetch === 'function' ? fetch : null,
} = {}) {
  function getVisitorId() {
    try {
      if (!storage) return `anon_${Date.now().toString(36)}`;
      let v = storage.getItem(DJXSL_VISITOR_KEY);
      if (!v || v.length < 16) {
        const bytes = new Uint8Array(12);
        if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
        else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        v = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
        storage.setItem(DJXSL_VISITOR_KEY, v);
      }
      return v;
    } catch {
      return `anon_${Date.now().toString(36)}`;
    }
  }

  function draftKeyFor(songId) {
    return `${storageDraftPrefix}${songId}`;
  }

  function loadLocalDraft(songId) {
    const key = Number(songId);
    if (state.draftCache.has(key)) return state.draftCache.get(key);
    try {
      const raw = storage?.getItem(draftKeyFor(key));
      if (!raw) {
        state.draftCache.set(key, null);
        return null;
      }
      const parsed = normalizeChart(JSON.parse(raw));
      state.draftCache.set(key, parsed);
      return parsed;
    } catch {
      state.draftCache.set(key, null);
      return null;
    }
  }

  function saveLocalDraft(chart) {
    const normalized = normalizeChart(chart);
    if (!storage) throw new Error('当前环境不支持 localStorage');
    storage.setItem(draftKeyFor(normalized.songId), JSON.stringify(normalized));
    invalidateDraftCache(normalized.songId);
    return normalized;
  }

  function removeLocalDraft(songId) {
    try {
      storage?.removeItem(draftKeyFor(songId));
    } catch {}
    invalidateDraftCache(songId);
  }

  function isDraftPlayable(draft) {
    return Boolean(draft && Array.isArray(draft.notes) && draft.notes.length > 0);
  }

  function invalidateDraftCache(songId = null) {
    if (songId === null) state.draftCache.clear();
    else state.draftCache.delete(Number(songId));
  }

  function getPreloadedBufferFor(chart) {
    if (!chart?.audioUrl) return null;
    return preloader?.getCached(chart.audioUrl)?.audioBuffer || null;
  }

  function getBuiltinChartsForSong(song) {
    if (!song) return [];
    const byId = state.manifest.bySongId?.get(Number(song.song_id));
    if (byId && byId.length) return byId;
    const key = canonicalSongKeyOf(song);
    return (key && state.manifest.bySongKey?.get(key)) || [];
  }

  function getChartOptionsForSong(song) {
    if (!song) return [];
    const opts = [];
    const builtins = getBuiltinChartsForSong(song);
    for (const meta of builtins) {
      opts.push({
        id: meta.id,
        kind: 'builtin',
        isOfficial: true,
        label: formatDiffShort(meta.mode || defaultMode, meta.difficulty || 'NORMAL', Number(meta.level) || 1),
        mode: meta.mode || defaultMode,
        difficulty: meta.difficulty || 'NORMAL',
        level: Number(meta.level) || 1,
        constant: Number(meta.constant) || 0,
        bpm: Number(meta.bpm) || 120,
        noteCount: Number(meta.noteCount) || 0,
        handcrafted: Boolean(meta.handcrafted),
        generator: meta.generator || '',
        comment: meta.comment || '',
        meta,
      });
    }
    const draft = loadLocalDraft(song.song_id);
    if (draft) {
      opts.push({
        id: `draft:${song.song_id}`,
        kind: 'draft',
        isOfficial: false,
        label: `草稿 · ${draft.mode || defaultMode} Lv.${Number(draft.level) || 1}`,
        mode: draft.mode || defaultMode,
        difficulty: draft.difficulty || 'CUSTOM',
        level: Number(draft.level) || 1,
        constant: 0,
        bpm: Number(draft.bpm) || 120,
        noteCount: draft.notes?.length || 0,
        handcrafted: false,
        generator: 'local-draft',
        comment: '本地浏览器草稿（仅当前设备可见，不计入段位排位）',
        draft,
      });
    }
    const sId = Number(song.song_id);
    const sKey = canonicalSongKeyOf(song);
    for (const cm of state.communityApproved || []) {
      if (Number(cm.songId) === sId || (sKey && cm.songKey === sKey)) {
        opts.push({
          id: `cm:${cm.id}`,
          kind: 'community',
          isOfficial: false,
          label: `玩家谱 · ${cm.mode || defaultMode} Lv.${Number(cm.level) || 1}`,
          mode: cm.mode || defaultMode,
          difficulty: cm.difficulty || 'COMMUNITY',
          level: Number(cm.level) || 1,
          constant: 0,
          bpm: Number(cm.bpm) || 120,
          noteCount: Number(cm.noteCount) || 0,
          handcrafted: false,
          generator: 'community',
          charter: cm.charter || '匿名谱师',
          comment: `玩家自制谱 · 谱师：${cm.charter || '匿名'}${cm.description ? ` · ${cm.description}` : ''}`,
          meta: cm,
        });
      }
    }
    for (const cm of state.communityMine || []) {
      if (cm.status === 'approved') continue;
      if (Number(cm.songId) === sId || (sKey && cm.songKey === sKey)) {
        opts.push({
          id: `cm-mine:${cm.id}`,
          kind: 'community-mine',
          isOfficial: false,
          label: `${cm.status === 'rejected' ? '已驳回' : '待审'} · ${cm.mode || defaultMode} Lv.${Number(cm.level) || 1}`,
          mode: cm.mode || defaultMode,
          difficulty: cm.status === 'rejected' ? '已驳回' : '待审核',
          level: Number(cm.level) || 1,
          constant: 0,
          bpm: Number(cm.bpm) || 120,
          noteCount: Number(cm.noteCount) || 0,
          handcrafted: false,
          generator: 'community-pending',
          charter: cm.charter || '我',
          comment: cm.status === 'rejected'
            ? `投稿未通过（仅本人可见）：${cm.rejectReason || '请联系管理员'}`
            : '正在等待管理员审核（仅当前设备可见，不公开且不计段位）',
          meta: cm,
        });
      }
    }
    return opts;
  }

  function getSelectedOptionForPreview(song) {
    const options = getChartOptionsForSong(song);
    if (!options.length) return null;
    const hit = options.find((o) => o.id === state.selectedOptionId);
    return hit || options[0];
  }

  function isChartOfficialMeta(chart) {
    if (!chart?.id) return false;
    const id = String(chart.id);
    if (id.startsWith('draft-')) return false;
    return state.manifest.charts.some((m) => String(m.id) === id);
  }

  async function fetchBuiltinChart(meta, songFallback = null) {
    if (!meta?.id) throw new Error('无效的谱面元数据');
    if (state.chartCache.has(meta.id)) {
      return normalizeChart(state.chartCache.get(meta.id));
    }
    const raw = await loadChartData(meta);
    const chart = normalizeChart({
      ...raw,
      audioUrl: raw.audioUrl || songFallback?.audioUrl || '',
      displaySongName: raw.displaySongName || songFallback?.display_song_name || songFallback?.song_name || '',
      artist: raw.artist || songFallback?.artist || '',
      language: raw.language || songFallback?.language || '',
      tags: raw.tags?.length ? raw.tags : (songFallback?.tags || []),
    });
    state.chartCache.set(meta.id, chart);
    return normalizeChart(chart);
  }

  async function resolveChartFromOption(song, opt) {
    if (!opt) return null;
    if (opt.kind === 'draft' && opt.draft) {
      const c = normalizeChart(opt.draft);
      if (!c.audioUrl && song?.audioUrl) c.audioUrl = song.audioUrl;
      return c;
    }
    if ((opt.kind === 'community' || opt.kind === 'community-mine') && opt.meta?.id) {
      if (state.communityChartCache.has(opt.meta.id)) {
        return normalizeChart(state.communityChartCache.get(opt.meta.id));
      }
      if (!fetchFn) throw new Error('当前环境不支持网络请求');
      const headers = opt.kind === 'community-mine' ? { 'x-djxsl-visitor': getVisitorId() } : {};
      const res = await fetchFn(`${communityApiUrl}?id=${encodeURIComponent(opt.meta.id)}`, { headers, cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.chart) throw new Error(data?.error || '读取社区谱面失败');
      const c = normalizeChart(data.chart);
      if (!c.audioUrl && song?.audioUrl) c.audioUrl = song.audioUrl;
      c.isCommunity = true;
      c.charter = opt.meta.charter || c.charter || '';
      state.communityChartCache.set(opt.meta.id, c);
      return normalizeChart(c);
    }
    if (opt.kind === 'builtin' && opt.meta) {
      return fetchBuiltinChart(opt.meta, song);
    }
    return null;
  }

  function getBestScoreForSong(song) {
    if (!song) return null;
    return archiveStore.getBestSongScore(song);
  }

  function getScoreForOption(song, opt) {
    if (!song || !opt) return null;
    const all = archiveStore.getSongScores(song);
    if (!all.length) return null;
    const byId = all.find((r) => r.chartId === opt.id);
    if (byId) return byId;
    const exact = all.find((r) => r.mode === opt.mode && r.difficulty === opt.difficulty);
    return exact || null;
  }

  function isSongFav(song) {
    return archiveStore.isSongFavorited(song);
  }

  function getCurrentDanProfile() {
    try {
      return archiveStore.getDanProfile();
    } catch {
      return {
        danRp: 0,
        peakRp: 0,
        rankedPlays: 0,
        rankedWins: 0,
        danTier: { id: 'sprout-3', title: '新芽 III', color: '#8a9a4e', progress: 0 },
      };
    }
  }

  function findSongByDeepLink(songParam, keyParam) {
    if (songParam) {
      const id = Number(songParam);
      if (Number.isFinite(id) && state.songById.has(id)) return state.songById.get(id);
    }
    if (keyParam) {
      const needle = String(keyParam).trim();
      return state.eligibleSongs.find(
        (s) =>
          canonicalSongKeyOf(s) === needle ||
          String(s.row_key || '').trim() === needle ||
          String(s.song_name || '').trim() === needle ||
          String(s.display_song_name || '').trim() === needle
      ) || null;
    }
    return null;
  }

  async function loadCommunityIndexes({ onUpdated } = {}) {
    if (!fetchFn) return;
    try {
      const [pubRes, mineRes] = await Promise.all([
        fetchFn(communityApiUrl, { cache: 'no-store' }).catch(() => null),
        fetchFn(`${communityApiUrl}?mine=1`, { headers: { 'x-djxsl-visitor': getVisitorId() }, cache: 'no-store' }).catch(() => null),
      ]);
      if (pubRes && pubRes.ok) {
        const pubData = await pubRes.json().catch(() => null);
        state.communityApproved = Array.isArray(pubData?.items) ? pubData.items : [];
      }
      if (mineRes && mineRes.ok) {
        const mineData = await mineRes.json().catch(() => null);
        state.communityMine = Array.isArray(mineData?.items) ? mineData.items : [];
      }
      onUpdated?.();
    } catch {}
  }

  return {
    getVisitorId,
    draftKeyFor,
    loadLocalDraft,
    saveLocalDraft,
    removeLocalDraft,
    isDraftPlayable,
    invalidateDraftCache,
    getPreloadedBufferFor,
    getBuiltinChartsForSong,
    getChartOptionsForSong,
    getSelectedOptionForPreview,
    isChartOfficialMeta,
    fetchBuiltinChart,
    resolveChartFromOption,
    getBestScoreForSong,
    getScoreForOption,
    isSongFav,
    getCurrentDanProfile,
    findSongByDeepLink,
    loadCommunityIndexes,
  };
}
