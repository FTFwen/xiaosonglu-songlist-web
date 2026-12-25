/**
 * 套系四：液态玻璃黑胶唱机 (mini-radio)
 * - 默认 5x3 精致四层黑胶唱卡（兼容 5x2 极简胶囊与 6x4/8x4/12x3 展开态）：
 *   1) 顶层黑胶区 (.radio-deck)：旋转黑胶唱盘 + 联动 SVG 唱臂 + 5 柱律动声谱 + 歌名/版本微标/原唱 + 本地红心收藏 & 队列详情入口
 *   2) 元信息微芯片 (.radio-meta-chips)：语种 · 风格 · 唱过 N 次 + B站原歌切直链（含最近演唱/备注提示）
 *   3) 进度条区 (.radio-scrub-row)：实时已播/总时长 + 拖拽进度条（宽卡附加内联音量）
 *   4) 底部控制栏 (.radio-footer-bar)：播放模式循环（随机/顺序/单曲循环）+ 上一首/播放/下一首 + 频道音量弹窗（含 ♥ 我的红心）+ 今日一曲
 * - Top-Layer 待播队列 & 歌曲详情弹窗 (.popover-panel.radio-queue-popover, popover="auto")：
 *   - 「待播队列」：真实渲染 audioState.queue 播放顺序（高亮并滚动定位当前曲目）+ 全库 456 首瞬时检索 + 每行红心
 *   - 「歌曲详情」：完整曲目元数据、B站原歌切 & 主站完整歌词直链、按需懒加载历次直播演唱记录
 */

import { audioHub } from '#core/audio-hub';
import {
  announceStatus,
  closePopoverAnimated,
  isImeComposing,
  setupPopoverPositioning,
  showToast,
} from '#core/dialog-utils';
import { sanitizeHttpUrl } from '#core/url-safety';
import { getPinyinInitials } from '#ui/command-palette';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VINYL_COVER_ASSET = 'assets/ui/vinyl-cover-default.webp';
const catalogPinyinCache = new WeakMap();

const MOOD_CHANNELS = Object.freeze([
  { id: 'healing', label: '治愈抒情' },
  { id: 'genki-jp', label: '元气日系' },
  { id: 'cnv-gufeng', label: '中V·古风' },
  { id: 'roam', label: '全库漫游' },
  { id: 'liked', label: '♥ 我的红心' },
  { id: 'fav', label: '收藏清单' },
]);

const PLAY_MODE_META = Object.freeze({
  shuffle: { label: '随机播放', short: '随机' },
  order: { label: '顺序播放', short: '顺序' },
  'loop-one': { label: '单曲循环', short: '单曲循环' },
});

function createUseIcon(symbolId, className = 'icon-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

function createHeartSvg(className = 'icon-svg radio-heart-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M12 20.4l-1.35-1.23C5.8 14.78 2.6 11.88 2.6 8.32 2.6 5.42 4.88 3.2 7.75 3.2c1.64 0 3.22.77 4.25 1.98A5.64 5.64 0 0 1 16.25 3.2c2.87 0 5.15 2.22 5.15 5.12 0 3.56-3.2 6.46-8.05 10.86L12 20.4z'
  );
  svg.appendChild(path);
  return svg;
}

function createQueueSvg(className = 'icon-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M4 6a1 1 0 0 1 1-1h14a1 1 0 1 1 0 2H5a1 1 0 0 1-1-1zm0 5a1 1 0 0 1 1-1h14a1 1 0 1 1 0 2H5a1 1 0 0 1-1-1zm0 5a1 1 0 0 1 1-1h8a1 1 0 1 1 0 2H5a1 1 0 0 1-1-1zm13-1.2a1 1 0 0 1 1.54-.84l3.1 2.02a1 1 0 0 1 0 1.68l-3.1 2.02A1 1 0 0 1 17 18.84v-4.04z'
  );
  svg.appendChild(path);
  return svg;
}

function createPlayModeSvg(mode) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon-svg radio-mode-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');

  if (mode === 'order') {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute(
      'd',
      'M4 7a1 1 0 0 1 1-1h11.59l-1.3-1.29a1 1 0 1 1 1.42-1.42l3 3a1 1 0 0 1 0 1.42l-3 3a1 1 0 1 1-1.42-1.42L16.59 8H5a1 1 0 0 1-1-1zm16 10a1 1 0 0 1-1 1H7.41l1.3 1.29a1 1 0 1 1-1.42 1.42l-3-3a1 1 0 0 1 0-1.42l3-3a1 1 0 1 1 1.42 1.42L7.41 16H19a1 1 0 0 1 1 1z'
    );
    svg.appendChild(p);
    return svg;
  }

  if (mode === 'loop-one') {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute(
      'd',
      'M7 7h9.59l-1.3-1.29a1 1 0 1 1 1.42-1.42l3 3a1 1 0 0 1 0 1.42l-3 3a1 1 0 1 1-1.42-1.42L16.59 9H7a2 2 0 0 0-2 2v1a1 1 0 1 1-2 0v-1a4 4 0 0 1 4-4zm12 6a1 1 0 0 1 1 1v1a4 4 0 0 1-4 4H7.41l1.3 1.29a1 1 0 1 1-1.42 1.42l-3-3a1 1 0 0 1 0-1.42l3-3a1 1 0 1 1 1.42 1.42L7.41 17H16a2 2 0 0 0 2-2v-1a1 1 0 0 1 1-1zm-6.4-2.8a.9.9 0 0 1 .9.9v4a.9.9 0 1 1-1.8 0v-2.6l-.55.34a.8.8 0 0 1-.84-1.36l1.75-1.08a1 1 0 0 1 .54-.2z'
    );
    svg.appendChild(p);
    return svg;
  }

  // shuffle (default)
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute(
    'd',
    'M16.29 4.29a1 1 0 0 1 1.42 0l3 3a1 1 0 0 1 0 1.42l-3 3a1 1 0 1 1-1.42-1.42L17.59 9H15.8l-2.16 2.88 2.16 2.87h1.79l-1.3-1.29a1 1 0 1 1 1.42-1.42l3 3a1 1 0 0 1 0 1.42l-3 3a1 1 0 1 1-1.42-1.42L17.59 17h-2.29a1 1 0 0 1-.8-.4l-2.11-2.82-2.11 2.82a1 1 0 0 1-.8.4H4a1 1 0 1 1 0-2h4.98l2.16-2.88L8.98 9H4a1 1 0 1 1 0-2h5.48a1 1 0 0 1 .8.4l2.11 2.82L14.5 7.4a1 1 0 0 1 .8-.4h2.29l-1.3-1.29a1 1 0 0 1 0-1.42z'
  );
  svg.appendChild(p);
  return svg;
}

/**
 * Tactile SVG pivoting vinyl tonearm (.vinyl-tonearm).
 * Pivots smoothly onto the spinning record when `.w-mini-radio.is-playing` is set.
 */
function createTonearmSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'vinyl-tonearm');
  svg.setAttribute('viewBox', '0 0 36 64');
  svg.setAttribute('aria-hidden', 'true');

  const pivotOuter = document.createElementNS(SVG_NS, 'circle');
  pivotOuter.setAttribute('cx', '26');
  pivotOuter.setAttribute('cy', '10');
  pivotOuter.setAttribute('r', '6');
  pivotOuter.setAttribute('class', 'tonearm-pivot');

  const pivotInner = document.createElementNS(SVG_NS, 'circle');
  pivotInner.setAttribute('cx', '26');
  pivotInner.setAttribute('cy', '10');
  pivotInner.setAttribute('r', '2.5');
  pivotInner.setAttribute('class', 'tonearm-pivot-core');

  const armPath = document.createElementNS(SVG_NS, 'path');
  armPath.setAttribute('d', 'M26 10 L23 38 Q22 46 14 52');
  armPath.setAttribute('fill', 'none');
  armPath.setAttribute('stroke', 'currentColor');
  armPath.setAttribute('stroke-width', '2.4');
  armPath.setAttribute('stroke-linecap', 'round');
  armPath.setAttribute('class', 'tonearm-shaft');

  const head = document.createElementNS(SVG_NS, 'rect');
  head.setAttribute('x', '9.5');
  head.setAttribute('y', '49.5');
  head.setAttribute('width', '6.5');
  head.setAttribute('height', '9');
  head.setAttribute('rx', '2');
  head.setAttribute('transform', 'rotate(24 12.7 54)');
  head.setAttribute('class', 'tonearm-head');

  svg.append(pivotOuter, armPath, head, pivotInner);
  return svg;
}

function formatClockTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function getSongTitle(song) {
  if (!song) return '';
  return song.display_song_name || song.song_name || song.name || '未命名曲目';
}

function getSongKey(song) {
  if (!song) return '';
  if (typeof audioHub.getSongId === 'function') {
    const canonical = audioHub.getSongId(song);
    if (canonical) return String(canonical);
  }
  return song.row_key || song.song_name || song.display_song_name || String(song.song_id || '');
}

function getSafeCutHref(song) {
  if (!song) return '';
  if (typeof audioHub.getSafeCutLink === 'function') {
    return audioHub.getSafeCutLink(song) || '';
  }
  return sanitizeHttpUrl(song.cut_link || '') || '';
}

function getSafeLyricsHref(song) {
  if (!song) return 'https://viridis.love/';
  if (typeof audioHub.getSafeLyricsUrl === 'function') {
    return audioHub.getSafeLyricsUrl(song) || 'https://viridis.love/';
  }
  const name = song.song_name || getSongTitle(song);
  return sanitizeHttpUrl(`https://viridis.love/?song=${encodeURIComponent(name)}`) || 'https://viridis.love/';
}

function compactStyleLabel(rawType) {
  const raw = String(rawType || '').trim();
  if (!raw) return '';
  const parts = raw
    .split(/[、,，/]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= 2) return parts.join('·');
  return `${parts[0]}·${parts[1]}`;
}

function buildCutTooltip(song) {
  if (!song) return '查看 B 站原歌切';
  const lines = [];
  if (song.last_sing_at) lines.push(`最近演唱：${song.last_sing_at}`);
  if (song.remark) {
    const clean = String(song.remark).trim();
    lines.push(clean.length > 96 ? `${clean.slice(0, 96)}…` : clean);
  }
  return lines.length > 0 ? `B站原歌切\n${lines.join('\n')}` : '打开 B 站原歌切';
}

function getCatalogPinyin(song) {
  let cached = catalogPinyinCache.get(song);
  if (!cached) {
    cached = {
      name: getPinyinInitials(song.display_song_name || song.song_name || ''),
      artist: getPinyinInitials(song.artist_search || song.artist || ''),
    };
    catalogPinyinCache.set(song, cached);
  }
  return cached;
}

function scoreCatalogMatch(song, qLower, qCompact = '') {
  if (!song || !qLower) return 0;
  const disp = String(song.display_song_name || '').toLowerCase();
  const name = String(song.song_name || '').toLowerCase();
  const search = String(song.search_name || '').toLowerCase();
  const artist = String(song.artist_search || song.artist || '').toLowerCase();
  const lang = String(song.language || '').toLowerCase();
  const type = String(song.type || '').toLowerCase();
  const remark = String(song.remark || '').toLowerCase();

  if (disp === qLower || name === qLower) return 100;
  if (disp.startsWith(qLower) || name.startsWith(qLower)) return 85;
  const py = qCompact ? getCatalogPinyin(song) : null;
  if (py && py.name.startsWith(qCompact)) return 80;
  if (disp.includes(qLower) || name.includes(qLower) || search.includes(qLower)) return 70;
  if (py && py.name.includes(qCompact)) return 60;
  if (artist.includes(qLower) || (py && py.artist.startsWith(qCompact))) return 50;
  if (type.includes(qLower) || lang.includes(qLower)) return 30;
  if (remark.includes(qLower)) return 15;
  return 0;
}

function getElementViewportCenter(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  const rect = el.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function dispatchFxBurst(pos, kind) {
  if (!pos || typeof window === 'undefined' || typeof CustomEvent !== 'function') return;
  window.dispatchEvent(
    new CustomEvent('xsl-fx-burst', {
      detail: { x: pos.x, y: pos.y, kind },
    })
  );
}

function isPopoverOpen(el) {
  if (!el) return false;
  try {
    return el.matches(':popover-open') || el.classList.contains(':popover-open');
  } catch {
    return el.classList.contains(':popover-open');
  }
}

const lyricsMemoryCache = new Map();

async function fetchSameOriginLyrics(song, signal) {
  if (typeof window === 'undefined' || window.location.origin !== 'https://viridis.love') {
    return null;
  }
  const songId = song?.song_id;
  if (!Number.isFinite(Number(songId))) return null;

  const cacheKey = `song-${songId}`;
  if (lyricsMemoryCache.has(cacheKey)) {
    return lyricsMemoryCache.get(cacheKey);
  }

  try {
    const trackRes = await fetch(`/data/lyrics/tracks/song-${encodeURIComponent(songId)}.json`, {
      cache: 'no-cache',
      signal,
    });
    if (!trackRes.ok) {
      lyricsMemoryCache.set(cacheKey, null);
      return null;
    }
    const track = await trackRes.json();
    const sourcePath = track?.match?.status === 'matched' ? track?.match?.sourcePath : '';
    if (!sourcePath || !/^sources\/[a-zA-Z0-9_-]+\.json$/.test(sourcePath)) {
      lyricsMemoryCache.set(cacheKey, null);
      return null;
    }

    const srcRes = await fetch(`/data/lyrics/${sourcePath}`, {
      cache: 'no-cache',
      signal,
    });
    if (!srcRes.ok) {
      lyricsMemoryCache.set(cacheKey, null);
      return null;
    }
    const srcData = await srcRes.json();
    const lines = Array.isArray(srcData?.lines)
      ? srcData.lines
          .filter((l) => l && typeof l.text === 'string' && l.text.trim())
          .map((l) => ({ t: Number(l.t) || 0, text: l.text.trim() }))
      : [];
    const offset = Number.isFinite(Number(track?.alignment?.offsetSeconds))
      ? Number(track.alignment.offsetSeconds)
      : null;

    const result = lines.length > 0 ? { lines, offset } : null;
    lyricsMemoryCache.set(cacheKey, result);
    return result;
  } catch {
    return null;
  }
}

export function mount(containerEl, ctx = {}) {
  const uid = `rad-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let currentState = ctx.store?.getState?.() || {};
  let currentPrefs = {
    showQueue: false,
    ...(ctx.viewPrefs || {}),
  };
  let disposed = false;
  let idleHandle = null;
  let catalogReady = Boolean(audioHub.getPlayableSongs?.()?.length > 0);
  let lastSongKeyForLyrics = '';
  let currentLyrics = null;
  let lyricsAbort = null;
  let isSeeking = false;

  // Popover & render caching state (prevents DOM thrash on 4Hz timeupdate)
  let activeQueueTab = 'queue'; // 'queue' | 'details'
  let queueSearchQuery = '';
  let lastQueuePopSig = '';
  let lastInlineQueueSig = '';
  let lastPlayIconState = null;
  let lastPlayModeIcon = null;
  let lastRenderedSongSig = '';
  let detailsRequestSeq = 0;
  let lastDetailsSongKey = '';
  const songDetailsLocalCache = new Map();

  const isSameOriginViridis =
    typeof window !== 'undefined' && window.location.origin === 'https://viridis.love';

  const root = document.createElement('div');
  root.className = 'w-mini-radio widget-mini-radio';
  root.dataset.widgetType = 'mini-radio';

  function getActiveSongFromState(audioState) {
    return audioState?.currentSong || audioHub.getSongOfTheDay?.() || null;
  }

  function isSongLiked(song) {
    if (!song) return false;
    if (typeof audioHub.isLiked === 'function') {
      return Boolean(audioHub.isLiked(song));
    }
    const key = getSongKey(song);
    const likedList = audioHub.getState?.()?.likedIds || currentState?.userData?.radio?.likedIds || [];
    return Array.isArray(likedList) && likedList.includes(key);
  }

  async function toggleSongLike(song, triggerEl = null) {
    const burstPos = getElementViewportCenter(triggerEl);
    await ensureCatalogLoaded();
    const target = song || getActiveSongFromState(audioHub.getState?.());
    if (!target) {
      showToast('曲库尚未就绪，请稍候');
      return;
    }
    if (typeof audioHub.toggleLike === 'function') {
      const nowLiked = audioHub.toggleLike(target);
      const likedBool = typeof nowLiked === 'boolean' ? nowLiked : isSongLiked(target);
      if (likedBool && burstPos) {
        dispatchFxBurst(burstPos, 'heart');
      }
      const title = getSongTitle(target);
      announceStatus(likedBool ? `已加入红心收藏：${title}` : `已取消红心收藏：${title}`);
      lastQueuePopSig = '';
      lastRenderedSongSig = '';
      renderAudioState(audioHub.getState?.());
    } else {
      showToast('当前版本暂不支持本地红心收藏');
    }
  }

  async function selectMoodChannel(ch) {
    if (!ch || ch.id === 'fav') return false;
    await ensureCatalogLoaded();
    const ok = await audioHub.setMood?.(ch.id);
    if (ok === false) {
      return false;
    }
    ctx.store?.updateSlice?.('userData.radio', (prev) => ({
      ...(prev || {}),
      mood: ch.id,
    }));
    announceStatus(`电台频道已切换为 ${ch.label}`);
    return true;
  }

  async function playSongOfTheDay() {
    await ensureCatalogLoaded();
    const sotd = audioHub.getSongOfTheDay?.();
    if (sotd) {
      if (typeof audioHub.playSongFromCatalog === 'function') {
        audioHub.playSongFromCatalog(sotd);
      } else {
        audioHub.playSong?.(sotd);
      }
      showToast(`今日缘分一曲：《${getSongTitle(sotd)}》`);
    } else {
      showToast('曲库尚未就绪，请稍候');
    }
  }

  function applyVolumePercent(rawPercent) {
    const pct = Math.max(0, Math.min(100, Math.round(Number(rawPercent) || 0)));
    const vol = pct / 100;
    volInput.value = String(pct);
    popoverVolInput.value = String(pct);
    compactVolInput.value = String(pct);
    compactVolPctEl.textContent = `${pct}%`;
    const isMuted = pct <= 0;
    popMuteBtn.classList.toggle('is-muted', isMuted);
    compactVolMuteBtn.classList.toggle('is-muted', isMuted);
    volCompactBtn.classList.toggle('is-muted', isMuted);
    volCompactBtn.setAttribute('aria-label', isMuted ? '电台已静音（点击调节音量）' : `电台音量 ${pct}%（点击调节或静音）`);
    volCompactBtn.title = isMuted ? '已静音（点击调节音量）' : `音量 ${pct}%`;
    audioHub.setVolume?.(vol);
    ctx.store?.updateSlice?.('userData.radio', (prev) => ({
      ...(prev || {}),
      volume: vol,
    }));
  }

  function toggleRadioMute() {
    const curPct = Number(popoverVolInput.value) || 0;
    if (curPct > 0) {
      lastNonZeroVolPct = curPct;
      applyVolumePercent(0);
      announceStatus('电台已静音');
    } else {
      applyVolumePercent(lastNonZeroVolPct);
      announceStatus(`电台音量已恢复至 ${lastNonZeroVolPct}%`);
    }
  }

  async function handleFavArchiveSubmit(inputEl, submitEl, popoverEl) {
    const name = inputEl.value.trim();
    if (!name) {
      showToast('请输入收藏档案名称');
      inputEl.focus();
      return;
    }
    submitEl.disabled = true;
    submitEl.textContent = '导入中…';
    try {
      await ensureCatalogLoaded();
      const res = await audioHub.importFavArchive?.(name);
      const count = typeof res === 'number' ? res : res?.count ?? res?.matchedCount ?? 0;
      if (count > 0) {
        favInput.value = name;
        compactFavInput.value = name;
        closePopoverAnimated(popoverEl);
        showToast(`已导入收藏「${name}」（${count} 首可播）`);
      } else {
        showToast(res?.error || '未匹配到可播曲目，已保持全库漫游');
      }
    } catch {
      showToast('导入收藏清单失败，请检查档案名或网络');
    } finally {
      if (!disposed) {
        submitEl.disabled = false;
        submitEl.textContent = '导入';
      }
    }
  }

  // =========================================================================
  // Tier 1: Top Deck (.radio-deck) — Clickable Vinyl + EQ + Title->Details + Like & Queue
  // =========================================================================
  const deck = document.createElement('div');
  deck.className = 'radio-deck compact-priority';

  const turntable = document.createElement('button');
  turntable.type = 'button';
  turntable.className = 'radio-turntable';
  turntable.setAttribute('aria-label', '点击黑胶唱盘播放或暂停');
  turntable.setAttribute('aria-pressed', 'false');
  turntable.title = '点击黑胶唱盘播放 / 暂停';
  turntable.addEventListener(
    'click',
    async () => {
      if (ctx.isEditMode?.()) return;
      await ensureCatalogLoaded();
      audioHub.togglePlay?.();
    },
    { signal }
  );

  const vinylWrap = document.createElement('div');
  vinylWrap.className = 'radio-vinyl';
  vinylWrap.setAttribute('aria-hidden', 'true');

  const vinylCore = document.createElement('span');
  vinylCore.className = 'radio-vinyl-core radio-vinyl-label';

  const vinylCoverImg = document.createElement('img');
  vinylCoverImg.className = 'radio-vinyl-cover';
  vinylCoverImg.src = VINYL_COVER_ASSET;
  vinylCoverImg.alt = '';
  vinylCoverImg.width = 64;
  vinylCoverImg.height = 64;
  vinylCoverImg.decoding = 'async';
  vinylCoverImg.loading = 'lazy';
  vinylCoverImg.addEventListener(
    'error',
    () => {
      vinylCoverImg.hidden = true;
    },
    { signal }
  );

  const vinylSpindle = document.createElement('span');
  vinylSpindle.className = 'radio-vinyl-spindle';

  vinylCore.append(vinylCoverImg, vinylSpindle);
  vinylWrap.appendChild(vinylCore);

  const tonearmSvg = createTonearmSvg();
  turntable.append(vinylWrap, tonearmSvg);

  const infoCol = document.createElement('div');
  infoCol.className = 'radio-info';

  const titleRow = document.createElement('div');
  titleRow.className = 'radio-title-row';

  const songTitleEl = document.createElement('h2');
  songTitleEl.className = 'radio-song-title';

  const songTitleBtn = document.createElement('button');
  songTitleBtn.type = 'button';
  songTitleBtn.className = 'radio-title-btn';
  songTitleBtn.textContent = '小松绿黑胶电台';
  songTitleBtn.setAttribute('aria-label', '查看当前歌曲详情');
  songTitleBtn.title = '点击查看歌曲详情与演唱记录';
  songTitleBtn.addEventListener(
    'click',
    async () => {
      if (ctx.isEditMode?.()) return;
      await ensureCatalogLoaded();
      activeQueueTab = 'details';
      if (!isPopoverOpen(queuePopover)) {
        try {
          queuePopover.showPopover?.({ source: queueTriggerBtn });
        } catch {
          try {
            queuePopover.showPopover?.();
          } catch {
            // ignore
          }
        }
      }
      setQueuePopoverTab('details');
    },
    { signal }
  );
  songTitleEl.appendChild(songTitleBtn);

  const versionTagEl = document.createElement('span');
  versionTagEl.className = 'radio-version-tag';
  versionTagEl.hidden = true;

  // 5-bar animated CSS equalizer spectrum
  const eqBars = document.createElement('span');
  eqBars.className = 'radio-eq-bars';
  eqBars.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 5; i += 1) {
    const bar = document.createElement('span');
    bar.className = 'radio-eq-bar';
    bar.style.setProperty('--eq-i', String(i));
    eqBars.appendChild(bar);
  }

  titleRow.append(songTitleEl, versionTagEl, eqBars);

  const artistEl = document.createElement('p');
  artistEl.className = 'radio-song-artist';
  artistEl.textContent = '456 首直播切片 · 点击播放';

  infoCol.append(titleRow, artistEl);

  // Top-right action buttons: Local Heart Favorite + Queue & Details Popover trigger
  const deckActions = document.createElement('div');
  deckActions.className = 'radio-deck-actions';

  const likeBtn = document.createElement('button');
  likeBtn.type = 'button';
  likeBtn.className = 'radio-deck-btn radio-like-btn';
  likeBtn.setAttribute('aria-pressed', 'false');
  likeBtn.setAttribute('aria-label', '红心收藏当前歌曲');
  likeBtn.title = '红心收藏';
  likeBtn.appendChild(createHeartSvg());
  likeBtn.addEventListener(
    'click',
    () => {
      toggleSongLike(getActiveSongFromState(audioHub.getState?.()), likeBtn);
    },
    { signal }
  );

  const queuePopoverId = `${uid}-queue-pop`;
  const queueTriggerBtn = document.createElement('button');
  queueTriggerBtn.type = 'button';
  queueTriggerBtn.className = 'radio-deck-btn radio-queue-btn';
  queueTriggerBtn.setAttribute('popovertarget', queuePopoverId);
  queueTriggerBtn.setAttribute('aria-expanded', 'false');
  queueTriggerBtn.setAttribute('aria-label', '待播队列与歌曲详情');
  queueTriggerBtn.title = '待播队列与歌曲详情';
  queueTriggerBtn.appendChild(createQueueSvg());

  deckActions.append(likeBtn, queueTriggerBtn);
  deck.append(turntable, infoCol, deckActions);

  // =========================================================================
  // Tier 2: Meta Chips Row (.radio-meta-chips) — language · style · sing_count + cut link
  // =========================================================================
  const metaChipsRow = document.createElement('div');
  metaChipsRow.className = 'radio-meta-chips';

  const langChipEl = document.createElement('span');
  langChipEl.className = 'radio-meta-chip radio-meta-lang';
  langChipEl.hidden = true;

  const styleChipEl = document.createElement('span');
  styleChipEl.className = 'radio-meta-chip radio-meta-style';
  styleChipEl.hidden = true;

  const countChipEl = document.createElement('span');
  countChipEl.className = 'radio-meta-chip radio-meta-count tabular-nums';
  countChipEl.hidden = true;

  const cutLinkEl = document.createElement('a');
  cutLinkEl.className = 'radio-cut-link btn-nowrap';
  cutLinkEl.href = 'https://viridis.love/';
  cutLinkEl.target = '_blank';
  cutLinkEl.rel = 'noopener noreferrer';
  cutLinkEl.hidden = true;
  const cutLinkText = document.createElement('span');
  cutLinkText.textContent = '原歌切';
  cutLinkEl.append(createUseIcon('icon-external', 'icon-svg'), cutLinkText);

  metaChipsRow.append(langChipEl, styleChipEl, countChipEl, cutLinkEl);

  // =========================================================================
  // Tier 3: Scrubber Row (.radio-scrub-row) — elapsed + seek + duration + wide vol / compact vol popover
  // =========================================================================
  const scrubRow = document.createElement('div');
  scrubRow.className = 'radio-scrub-row';

  const elapsedEl = document.createElement('span');
  elapsedEl.className = 'radio-time radio-time-cur radio-time-elapsed tabular-nums';
  elapsedEl.textContent = '0:00';

  const seekId = `${uid}-seek`;
  const seekLabel = document.createElement('label');
  seekLabel.className = 'visually-hidden';
  seekLabel.setAttribute('for', seekId);
  seekLabel.textContent = '播放进度';

  const seekInput = document.createElement('input');
  seekInput.id = seekId;
  seekInput.type = 'range';
  seekInput.className = 'radio-seek';
  seekInput.min = '0';
  seekInput.max = '100';
  seekInput.step = '0.5';
  seekInput.value = '0';
  seekInput.style.setProperty('--seek-pct', '0%');

  let activeSeekPointerId = null;

  function finishSeek(e, commit = true) {
    if (!isSeeking) return;
    if (e && activeSeekPointerId !== null && e.pointerId !== undefined && e.pointerId !== activeSeekPointerId) {
      return;
    }
    isSeeking = false;
    if (activeSeekPointerId !== null) {
      try {
        if (seekInput.hasPointerCapture?.(activeSeekPointerId)) {
          seekInput.releasePointerCapture(activeSeekPointerId);
        }
      } catch {
        // ignore
      }
      activeSeekPointerId = null;
    }
    if (commit) {
      audioHub.seekTo?.(Number(seekInput.value));
    }
  }

  seekInput.addEventListener(
    'pointerdown',
    (e) => {
      isSeeking = true;
      activeSeekPointerId = e.pointerId ?? null;
      if (e.pointerId !== undefined) {
        try {
          seekInput.setPointerCapture?.(e.pointerId);
        } catch {
          // ignore
        }
      }
    },
    { signal }
  );
  seekInput.addEventListener(
    'input',
    () => {
      const pct = Math.max(0, Math.min(100, Number(seekInput.value) || 0));
      seekInput.style.setProperty('--seek-pct', `${pct.toFixed(1)}%`);
      const dur = Number(audioHub.getState?.()?.duration) || 0;
      if (dur > 0) {
        elapsedEl.textContent = formatClockTime((pct / 100) * dur);
      }
    },
    { signal }
  );
  seekInput.addEventListener('pointerup', (e) => finishSeek(e, true), { signal });
  seekInput.addEventListener('pointercancel', (e) => finishSeek(e, false), { signal });
  seekInput.addEventListener('lostpointercapture', (e) => finishSeek(e, true), { signal });
  window.addEventListener('pointerup', (e) => finishSeek(e, true), { signal });
  window.addEventListener('pointercancel', (e) => finishSeek(e, false), { signal });
  seekInput.addEventListener(
    'change',
    () => {
      isSeeking = false;
      activeSeekPointerId = null;
      audioHub.seekTo?.(Number(seekInput.value));
    },
    { signal }
  );

  const durationEl = document.createElement('span');
  durationEl.className = 'radio-time radio-time-dur radio-time-duration tabular-nums';
  durationEl.textContent = '0:00';

  const initialVolPct = String(Math.round((currentState?.userData?.radio?.volume ?? 0.75) * 100));
  let lastNonZeroVolPct = Math.max(10, Number(initialVolPct) || 75);

  const volWrap = document.createElement('div');
  volWrap.className = 'radio-vol-wrap hide-when-narrow';
  const volId = `${uid}-vol`;
  const volLabel = document.createElement('label');
  volLabel.setAttribute('for', volId);
  volLabel.className = 'radio-vol-icon';
  volLabel.setAttribute('aria-label', '电台音量');
  volLabel.appendChild(createUseIcon('icon-volume'));

  const volInput = document.createElement('input');
  volInput.id = volId;
  volInput.type = 'range';
  volInput.className = 'radio-volume';
  volInput.min = '0';
  volInput.max = '100';
  volInput.step = '1';
  volInput.value = initialVolPct;
  volInput.addEventListener('input', () => applyVolumePercent(volInput.value), { signal });

  volWrap.append(volLabel, volInput);

  // Compact Volume / Mute Popover trigger (visible when narrow <=320px, e.g. default 5x3)
  const volPopoverId = `${uid}-vol-pop`;
  const volCompactBtn = document.createElement('button');
  volCompactBtn.type = 'button';
  volCompactBtn.className = 'radio-vol-compact-btn';
  volCompactBtn.setAttribute('popovertarget', volPopoverId);
  volCompactBtn.setAttribute('aria-expanded', 'false');
  volCompactBtn.setAttribute('aria-label', `电台音量 ${initialVolPct}%（点击调节或静音）`);
  volCompactBtn.title = `音量 ${initialVolPct}%`;
  volCompactBtn.appendChild(createUseIcon('icon-volume', 'icon-svg'));

  const volPopover = document.createElement('div');
  volPopover.id = volPopoverId;
  volPopover.className = 'popover-panel radio-vol-popover';
  volPopover.setAttribute('popover', 'auto');
  volPopover.dataset.align = 'end';

  const compactVolMuteBtn = document.createElement('button');
  compactVolMuteBtn.type = 'button';
  compactVolMuteBtn.className = 'radio-vol-mute-btn radio-pop-mute-btn';
  compactVolMuteBtn.setAttribute('aria-label', '静音或恢复音量');
  compactVolMuteBtn.title = '静音 / 恢复音量';
  compactVolMuteBtn.appendChild(createUseIcon('icon-volume', 'icon-svg'));
  compactVolMuteBtn.addEventListener('click', () => toggleRadioMute(), { signal });

  const compactVolId = `${uid}-cvol`;
  const compactVolLbl = document.createElement('label');
  compactVolLbl.className = 'visually-hidden';
  compactVolLbl.setAttribute('for', compactVolId);
  compactVolLbl.textContent = '调节电台音量';

  const compactVolInput = document.createElement('input');
  compactVolInput.id = compactVolId;
  compactVolInput.type = 'range';
  compactVolInput.className = 'radio-volume radio-compact-volume';
  compactVolInput.min = '0';
  compactVolInput.max = '100';
  compactVolInput.step = '1';
  compactVolInput.value = initialVolPct;
  compactVolInput.addEventListener('input', () => applyVolumePercent(compactVolInput.value), { signal });

  const compactVolPctEl = document.createElement('span');
  compactVolPctEl.className = 'radio-vol-pct tabular-nums';
  compactVolPctEl.textContent = `${initialVolPct}%`;

  volPopover.append(compactVolMuteBtn, compactVolLbl, compactVolInput, compactVolPctEl);

  scrubRow.append(elapsedEl, seekLabel, seekInput, durationEl, volWrap, volCompactBtn);

  // =========================================================================
  // Tier 4: Controls Footer (.radio-footer-bar)
  //   Left: Play Mode cycle | Center: Prev / Play / Next | Right: Mood+Vol & 今日一曲
  // =========================================================================
  const footerBar = document.createElement('div');
  footerBar.className = 'radio-footer-bar';

  const modeBtn = document.createElement('button');
  modeBtn.type = 'button';
  modeBtn.className = 'radio-mode-btn';
  modeBtn.dataset.playMode = 'shuffle';
  modeBtn.setAttribute('aria-label', '播放模式：随机播放（点击切换）');
  modeBtn.title = '随机播放（点击切换）';
  modeBtn.appendChild(createPlayModeSvg('shuffle'));
  modeBtn.addEventListener(
    'click',
    async () => {
      await ensureCatalogLoaded();
      const nextMode = audioHub.cyclePlayMode?.();
      const resolved = PLAY_MODE_META[nextMode]
        ? nextMode
        : audioHub.getState?.()?.playMode || 'shuffle';
      const meta = PLAY_MODE_META[resolved] || PLAY_MODE_META.shuffle;
      announceStatus(`播放模式已切换为 ${meta.label}`);
      showToast(`播放模式：${meta.label}`);
    },
    { signal }
  );

  const controls = document.createElement('div');
  controls.className = 'radio-controls';

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'radio-ctrl-btn radio-prev-btn';
  prevBtn.setAttribute('aria-label', '上一首');
  prevBtn.title = '上一首';
  prevBtn.appendChild(createUseIcon('icon-prev'));
  prevBtn.addEventListener(
    'click',
    async () => {
      await ensureCatalogLoaded();
      audioHub.prev?.();
    },
    { signal }
  );

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'radio-ctrl-btn radio-play-btn';
  playBtn.setAttribute('aria-label', '开始播放');
  playBtn.setAttribute('aria-pressed', 'false');
  playBtn.appendChild(createUseIcon('icon-play'));
  playBtn.addEventListener(
    'click',
    async () => {
      await ensureCatalogLoaded();
      audioHub.togglePlay?.();
    },
    { signal }
  );

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'radio-ctrl-btn radio-next-btn';
  nextBtn.setAttribute('aria-label', '下一首');
  nextBtn.title = '下一首';
  nextBtn.appendChild(createUseIcon('icon-next'));
  nextBtn.addEventListener(
    'click',
    async () => {
      await ensureCatalogLoaded();
      audioHub.next?.();
    },
    { signal }
  );

  controls.append(prevBtn, playBtn, nextBtn);

  const moodPopoverId = `${uid}-mood-pop`;
  const compactTools = document.createElement('div');
  compactTools.className = 'radio-footer-right radio-compact-tools';

  const compactMoodBtn = document.createElement('button');
  compactMoodBtn.type = 'button';
  compactMoodBtn.className = 'radio-compact-mood-btn btn-nowrap';
  compactMoodBtn.setAttribute('popovertarget', moodPopoverId);
  compactMoodBtn.setAttribute('aria-expanded', 'false');
  compactMoodBtn.setAttribute('aria-label', '切换电台频道与音量');
  compactMoodBtn.title = '切换电台频道与音量';

  const compactMoodLabel = document.createElement('span');
  compactMoodLabel.className = 'radio-compact-mood-label';
  compactMoodLabel.textContent = '治愈抒情';

  const compactMoodCaret = document.createElement('span');
  compactMoodCaret.className = 'radio-compact-mood-caret';
  compactMoodCaret.setAttribute('aria-hidden', 'true');
  compactMoodCaret.textContent = '▾';

  compactMoodBtn.append(compactMoodLabel, compactMoodCaret);

  const compactSotdBtn = document.createElement('button');
  compactSotdBtn.type = 'button';
  compactSotdBtn.className = 'radio-compact-sotd-btn';
  compactSotdBtn.setAttribute('aria-label', '播放今日缘分一曲');
  compactSotdBtn.title = '今日一曲';
  compactSotdBtn.appendChild(createUseIcon('icon-sparkle', 'icon-svg'));
  compactSotdBtn.addEventListener(
    'click',
    () => {
      dispatchFxBurst(getElementViewportCenter(compactSotdBtn), 'sparkle');
      playSongOfTheDay();
    },
    { signal }
  );

  compactTools.append(compactMoodBtn, compactSotdBtn);
  footerBar.append(modeBtn, controls, compactTools);

  // =========================================================================
  // Mood + Volume + Cloud Fav Popover (.popover-panel.radio-mood-popover)
  // =========================================================================
  const moodPopover = document.createElement('div');
  moodPopover.id = moodPopoverId;
  moodPopover.className = 'popover-panel radio-mood-popover';
  moodPopover.setAttribute('popover', 'auto');
  moodPopover.dataset.align = 'end';

  const moodPopHeading = document.createElement('p');
  moodPopHeading.className = 'popover-heading';
  moodPopHeading.textContent = '电台频道与音量';

  const moodMenuList = document.createElement('div');
  moodMenuList.className = 'radio-mood-menu-list';

  const compactMoodButtons = new Map();
  for (const ch of MOOD_CHANNELS) {
    const optBtn = document.createElement('button');
    optBtn.type = 'button';
    optBtn.className = 'radio-mood-pill radio-mood-menu-opt btn-nowrap';
    optBtn.dataset.mood = ch.id;
    optBtn.textContent = ch.label;
    optBtn.setAttribute('aria-pressed', 'false');
    if (ch.id === 'fav') {
      optBtn.addEventListener(
        'click',
        async () => {
          const curAudio = audioHub.getState?.() || {};
          const savedFav = curAudio.favArchiveName || currentState?.userData?.radio?.favArchiveName || '';
          if (savedFav && curAudio.mood !== 'fav') {
            await ensureCatalogLoaded();
            const ok = await audioHub.setMood?.('fav');
            if (ok) {
              announceStatus(`电台频道已切换为 ${ch.label}`);
              closePopoverAnimated(moodPopover);
              return;
            }
          }
          compactFavDetails.open = true;
          requestAnimationFrame(() => compactFavInput.focus({ preventScroll: true }));
        },
        { signal }
      );
    } else {
      optBtn.addEventListener(
        'click',
        async () => {
          const switched = await selectMoodChannel(ch);
          if (switched) closePopoverAnimated(moodPopover);
        },
        { signal }
      );
    }
    compactMoodButtons.set(ch.id, optBtn);
    moodMenuList.appendChild(optBtn);
  }

  const compactFavDetails = document.createElement('details');
  compactFavDetails.className = 'radio-compact-fav';
  const compactFavSummary = document.createElement('summary');
  compactFavSummary.className = 'radio-compact-fav-summary';
  compactFavSummary.textContent = '收藏清单（云端导入）';

  const compactFavForm = document.createElement('form');
  compactFavForm.className = 'radio-fav-form';
  compactFavForm.noValidate = true;

  const compactFavInputId = `${uid}-cfav-name`;
  const compactFavLbl = document.createElement('label');
  compactFavLbl.className = 'visually-hidden';
  compactFavLbl.setAttribute('for', compactFavInputId);
  compactFavLbl.textContent = '收藏档案名称';

  const compactFavInput = document.createElement('input');
  compactFavInput.id = compactFavInputId;
  compactFavInput.type = 'text';
  compactFavInput.className = 'radio-fav-input';
  compactFavInput.maxLength = 40;
  compactFavInput.placeholder = '输入主站收藏档案名…';
  compactFavInput.value = currentState?.userData?.radio?.favArchiveName || '';
  compactFavInput.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && isImeComposing(e)) {
        e.preventDefault();
      }
    },
    { signal }
  );

  const compactFavSubmit = document.createElement('button');
  compactFavSubmit.type = 'submit';
  compactFavSubmit.className = 'btn-primary btn-nowrap';
  compactFavSubmit.textContent = '导入';

  compactFavForm.append(compactFavLbl, compactFavInput, compactFavSubmit);
  compactFavForm.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      handleFavArchiveSubmit(compactFavInput, compactFavSubmit, moodPopover);
    },
    { signal }
  );
  compactFavDetails.append(compactFavSummary, compactFavForm);

  // Accessible volume + quick mute inside compact popover (WCAG 2.2.2)
  const popoverVolRow = document.createElement('div');
  popoverVolRow.className = 'radio-popover-vol';
  const popVolId = `${uid}-pop-vol`;
  const popMuteBtn = document.createElement('button');
  popMuteBtn.type = 'button';
  popMuteBtn.className = 'radio-pop-mute-btn';
  popMuteBtn.setAttribute('aria-label', '静音或恢复音量');
  popMuteBtn.title = '静音 / 恢复音量';
  popMuteBtn.appendChild(createUseIcon('icon-volume', 'icon-svg'));

  popMuteBtn.addEventListener('click', () => toggleRadioMute(), { signal });

  const popVolLabel = document.createElement('label');
  popVolLabel.className = 'visually-hidden';
  popVolLabel.setAttribute('for', popVolId);
  popVolLabel.textContent = '电台音量';

  const popoverVolInput = document.createElement('input');
  popoverVolInput.id = popVolId;
  popoverVolInput.type = 'range';
  popoverVolInput.className = 'radio-volume radio-pop-volume';
  popoverVolInput.min = '0';
  popoverVolInput.max = '100';
  popoverVolInput.step = '1';
  popoverVolInput.value = initialVolPct;
  popoverVolInput.addEventListener('input', () => applyVolumePercent(popoverVolInput.value), { signal });

  popoverVolRow.append(popMuteBtn, popVolLabel, popoverVolInput);
  moodPopover.append(moodPopHeading, moodMenuList, compactFavDetails, popoverVolRow);

  // =========================================================================
  // Top-Layer Queue & Song Details Popover (.popover-panel.radio-queue-popover)
  // =========================================================================
  const queuePopover = document.createElement('div');
  queuePopover.id = queuePopoverId;
  queuePopover.className = 'popover-panel radio-queue-popover';
  queuePopover.setAttribute('popover', 'auto');
  queuePopover.dataset.align = 'end';

  const qpopTabs = document.createElement('div');
  qpopTabs.className = 'radio-qpop-tabs';
  qpopTabs.setAttribute('role', 'tablist');
  qpopTabs.setAttribute('aria-label', '电台队列与歌曲详情');

  const tabQueueId = `${uid}-tab-queue`;
  const tabDetailsId = `${uid}-tab-details`;
  const panelQueueId = `${uid}-panel-queue`;
  const panelDetailsId = `${uid}-panel-details`;

  const queueTabBtn = document.createElement('button');
  queueTabBtn.id = tabQueueId;
  queueTabBtn.type = 'button';
  queueTabBtn.className = 'radio-qpop-tab is-active';
  queueTabBtn.setAttribute('role', 'tab');
  queueTabBtn.setAttribute('aria-selected', 'true');
  queueTabBtn.setAttribute('aria-controls', panelQueueId);
  queueTabBtn.tabIndex = 0;
  queueTabBtn.dataset.tab = 'queue';
  const queueTabLabel = document.createElement('span');
  queueTabLabel.textContent = '待播队列';
  const queueTabCount = document.createElement('span');
  queueTabCount.className = 'radio-qpop-tab-count tabular-nums';
  queueTabBtn.append(queueTabLabel, queueTabCount);

  const detailsTabBtn = document.createElement('button');
  detailsTabBtn.id = tabDetailsId;
  detailsTabBtn.type = 'button';
  detailsTabBtn.className = 'radio-qpop-tab';
  detailsTabBtn.setAttribute('role', 'tab');
  detailsTabBtn.setAttribute('aria-selected', 'false');
  detailsTabBtn.setAttribute('aria-controls', panelDetailsId);
  detailsTabBtn.tabIndex = -1;
  detailsTabBtn.dataset.tab = 'details';
  detailsTabBtn.textContent = '歌曲详情';

  qpopTabs.append(queueTabBtn, detailsTabBtn);

  // Panel 1: Real Queue + Full-Catalog Search
  const queuePanel = document.createElement('div');
  queuePanel.id = panelQueueId;
  queuePanel.className = 'radio-qpop-panel radio-qpop-queue-panel';
  queuePanel.setAttribute('role', 'tabpanel');
  queuePanel.setAttribute('aria-labelledby', tabQueueId);

  const qSearchWrap = document.createElement('div');
  qSearchWrap.className = 'radio-queue-search-wrap';
  const qSearchId = `${uid}-qsearch`;
  const qSearchLbl = document.createElement('label');
  qSearchLbl.className = 'visually-hidden';
  qSearchLbl.setAttribute('for', qSearchId);
  qSearchLbl.textContent = '搜索曲库歌曲';

  const qSearchInput = document.createElement('input');
  qSearchInput.id = qSearchId;
  qSearchInput.type = 'search';
  qSearchInput.className = 'radio-queue-search';
  qSearchInput.placeholder = '搜索歌名 / 歌手 / 拼音…';
  qSearchInput.autocomplete = 'off';
  qSearchInput.spellcheck = false;
  qSearchInput.addEventListener(
    'input',
    () => {
      queueSearchQuery = qSearchInput.value.trim();
      lastQueuePopSig = '';
      renderQueuePopoverList(audioHub.getState?.(), { scrollToCurrent: false });
    },
    { signal }
  );
  qSearchInput.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && isImeComposing(e)) {
        e.preventDefault();
      }
    },
    { signal }
  );

  const qSearchMeta = document.createElement('p');
  qSearchMeta.className = 'radio-queue-search-meta';

  qSearchWrap.append(qSearchLbl, qSearchInput, qSearchMeta);

  const qpopList = document.createElement('ul');
  qpopList.className = 'radio-qpop-list';
  qpopList.setAttribute('role', 'list');

  queuePanel.append(qSearchWrap, qpopList);

  // Panel 2: Rich Song Details + Lazy Live Performance History
  const detailsPanel = document.createElement('div');
  detailsPanel.id = panelDetailsId;
  detailsPanel.className = 'radio-qpop-panel radio-qpop-details-panel';
  detailsPanel.setAttribute('role', 'tabpanel');
  detailsPanel.setAttribute('aria-labelledby', tabDetailsId);
  detailsPanel.hidden = true;

  const qpopTabOrder = ['queue', 'details'];
  const qpopTabButtons = { queue: queueTabBtn, details: detailsTabBtn };

  function setQueuePopoverTab(tab) {
    activeQueueTab = tab === 'details' ? 'details' : 'queue';
    const isQ = activeQueueTab === 'queue';
    queueTabBtn.classList.toggle('is-active', isQ);
    queueTabBtn.setAttribute('aria-selected', String(isQ));
    queueTabBtn.tabIndex = isQ ? 0 : -1;
    detailsTabBtn.classList.toggle('is-active', !isQ);
    detailsTabBtn.setAttribute('aria-selected', String(!isQ));
    detailsTabBtn.tabIndex = isQ ? -1 : 0;
    queuePanel.hidden = !isQ;
    detailsPanel.hidden = isQ;

    const audioState = audioHub.getState?.();
    if (isQ) {
      renderQueuePopoverList(audioState, { scrollToCurrent: !queueSearchQuery });
    } else {
      renderSongDetailsPanel(getActiveSongFromState(audioState));
    }
  }

  queueTabBtn.addEventListener('click', () => setQueuePopoverTab('queue'), { signal });
  detailsTabBtn.addEventListener('click', () => setQueuePopoverTab('details'), { signal });
  qpopTabs.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      const curIdx = qpopTabOrder.indexOf(activeQueueTab);
      let nextIdx = curIdx;
      if (e.key === 'ArrowRight') nextIdx = (curIdx + 1) % qpopTabOrder.length;
      else if (e.key === 'ArrowLeft') nextIdx = (curIdx - 1 + qpopTabOrder.length) % qpopTabOrder.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = qpopTabOrder.length - 1;
      const nextTab = qpopTabOrder[nextIdx];
      setQueuePopoverTab(nextTab);
      qpopTabButtons[nextTab]?.focus({ preventScroll: true });
    },
    { signal }
  );

  queuePopover.append(qpopTabs, queuePanel, detailsPanel);

  // =========================================================================
  // Optional Expanded Card Sections (visible only on tall/large spans >= 266px)
  // =========================================================================
  const moodRow = document.createElement('div');
  moodRow.className = 'radio-moods';
  moodRow.setAttribute('aria-label', '电台情绪频道');

  const favPopoverId = `${uid}-fav-pop`;
  const favPopover = document.createElement('div');
  favPopover.id = favPopoverId;
  favPopover.className = 'popover-panel radio-fav-popover';
  favPopover.setAttribute('popover', 'auto');
  favPopover.dataset.align = 'end';

  const favHeading = document.createElement('p');
  favHeading.className = 'popover-heading';
  favHeading.textContent = '导入云端中意清单（只读）';

  const favHint = document.createElement('p');
  favHint.className = 'radio-fav-hint';
  favHint.textContent = '输入你在主站歌单创建的收藏档案名，即可同步播放其中曲目。';

  const favForm = document.createElement('form');
  favForm.className = 'radio-fav-form';
  favForm.noValidate = true;

  const favInputId = `${uid}-fav-name`;
  const favLbl = document.createElement('label');
  favLbl.className = 'visually-hidden';
  favLbl.setAttribute('for', favInputId);
  favLbl.textContent = '收藏档案名称';

  const favInput = document.createElement('input');
  favInput.id = favInputId;
  favInput.type = 'text';
  favInput.className = 'radio-fav-input';
  favInput.maxLength = 40;
  favInput.placeholder = '输入档案名…';
  favInput.value = currentState?.userData?.radio?.favArchiveName || '';
  favInput.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && isImeComposing(e)) {
        e.preventDefault();
      }
    },
    { signal }
  );

  const favSubmit = document.createElement('button');
  favSubmit.type = 'submit';
  favSubmit.className = 'btn-primary btn-nowrap';
  favSubmit.textContent = '导入';

  favForm.append(favLbl, favInput, favSubmit);
  favPopover.append(favHeading, favHint, favForm);

  let favTriggerBtn = null;
  const moodButtons = new Map();

  for (const ch of MOOD_CHANNELS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'radio-mood-pill btn-nowrap';
    btn.dataset.mood = ch.id;
    btn.textContent = ch.label;
    btn.setAttribute('aria-pressed', 'false');

    if (ch.id === 'fav') {
      favTriggerBtn = btn;
      btn.setAttribute('popovertarget', favPopoverId);
      btn.setAttribute('aria-expanded', 'false');
    } else {
      btn.addEventListener('click', () => selectMoodChannel(ch), { signal });
    }

    moodButtons.set(ch.id, btn);
    moodRow.appendChild(btn);
  }

  favForm.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      handleFavArchiveSubmit(favInput, favSubmit, favPopover);
    },
    { signal }
  );

  // Same-origin lyrics preview strip (only populated on https://viridis.love in tall spans)
  const lyricsBox = document.createElement('div');
  lyricsBox.className = 'radio-lyrics-preview hide-when-compact';
  lyricsBox.hidden = true;

  // Expanded inline real-queue list (visible only in tall/expanded spans)
  const queueWrap = document.createElement('div');
  queueWrap.className = 'grid-widget-scroll radio-queue-wrap hide-when-compact';

  const queueList = document.createElement('ul');
  queueList.className = 'radio-queue';
  queueList.setAttribute('role', 'list');
  queueWrap.appendChild(queueList);

  root.append(
    deck,
    metaChipsRow,
    scrubRow,
    footerBar,
    moodRow,
    lyricsBox,
    queueWrap,
    favPopover,
    moodPopover,
    volPopover,
    queuePopover
  );
  containerEl.replaceChildren(root);

  const cleanFavPos = favTriggerBtn
    ? setupPopoverPositioning(favTriggerBtn, favPopover, { placement: 'top-end' })
    : null;
  const cleanMoodPos = setupPopoverPositioning(compactMoodBtn, moodPopover, { placement: 'top-end' });
  const cleanVolPos = setupPopoverPositioning(volCompactBtn, volPopover, { placement: 'top-end' });
  const cleanQueuePos = setupPopoverPositioning(queueTriggerBtn, queuePopover, { placement: 'top-end' });

  favPopover.addEventListener(
    'toggle',
    (e) => {
      favTriggerBtn?.setAttribute('aria-expanded', String(e.newState === 'open'));
      if (e.newState === 'open') {
        requestAnimationFrame(() => favInput.focus({ preventScroll: true }));
      }
    },
    { signal }
  );
  moodPopover.addEventListener(
    'toggle',
    (e) => {
      compactMoodBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
    },
    { signal }
  );
  volPopover.addEventListener(
    'toggle',
    (e) => {
      volCompactBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
    },
    { signal }
  );
  queuePopover.addEventListener(
    'toggle',
    async (e) => {
      const opened = e.newState === 'open';
      queueTriggerBtn.setAttribute('aria-expanded', String(opened));
      if (opened) {
        await ensureCatalogLoaded();
        if (disposed) return;
        const audioState = audioHub.getState?.();
        lastQueuePopSig = '';
        if (activeQueueTab === 'queue') {
          renderQueuePopoverList(audioState, { scrollToCurrent: !queueSearchQuery });
        } else {
          renderSongDetailsPanel(getActiveSongFromState(audioState));
        }
      }
    },
    { signal }
  );

  async function ensureCatalogLoaded() {
    if (catalogReady) return;
    try {
      await audioHub.loadCatalog?.();
      catalogReady = true;
      if (!disposed) {
        lastRenderedSongSig = '';
        lastQueuePopSig = '';
        lastInlineQueueSig = '';
        renderAudioState(audioHub.getState?.());
      }
    } catch {
      if (!disposed) {
        artistEl.textContent = '曲库暂不可达，点击重试';
      }
    }
  }

  function updateLyricsPreview(song, currentTime) {
    if (!isSameOriginViridis || !song) {
      lyricsBox.hidden = true;
      return;
    }

    const key = getSongKey(song);
    if (key !== lastSongKeyForLyrics) {
      lastSongKeyForLyrics = key;
      currentLyrics = null;
      lyricsAbort?.abort();
      lyricsAbort = new AbortController();
      lyricsBox.hidden = true;
      lyricsBox.replaceChildren();

      fetchSameOriginLyrics(song, lyricsAbort.signal).then((data) => {
        if (disposed || key !== lastSongKeyForLyrics) return;
        currentLyrics = data;
        renderLyricsLine(audioHub.getState?.()?.currentTime || 0);
      });
      return;
    }

    renderLyricsLine(currentTime);
  }

  function renderLyricsLine(currentTime) {
    if (!currentLyrics || !currentLyrics.lines?.length) {
      lyricsBox.hidden = true;
      return;
    }
    const lines = currentLyrics.lines;
    const t = (Number(currentTime) || 0) + (currentLyrics.offset || 0);

    let activeIdx = 0;
    if (currentLyrics.offset !== null) {
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].t <= t + 0.25) activeIdx = i;
        else break;
      }
    }

    const activeLine = lines[activeIdx];
    const nextLine = lines[activeIdx + 1];
    lyricsBox.replaceChildren();

    const pCur = document.createElement('p');
    pCur.className = 'radio-lyric-current';
    pCur.textContent = activeLine?.text || '';
    lyricsBox.appendChild(pCur);

    if (nextLine) {
      const pNext = document.createElement('p');
      pNext.className = 'radio-lyric-next';
      pNext.textContent = nextLine.text;
      lyricsBox.appendChild(pNext);
    }
    lyricsBox.hidden = false;
  }

  function getRealQueue(audioState) {
    if (Array.isArray(audioState?.queue) && audioState.queue.length > 0) {
      return audioState.queue;
    }
    const mood = audioState?.mood || currentState?.userData?.radio?.mood || 'healing';
    return audioHub.getChannelSongs?.(mood) || audioHub.getPlayableSongs?.() || [];
  }

  function renderInlineQueue(audioState) {
    const realQueue = getRealQueue(audioState);
    const activeKey = getSongKey(audioState?.currentSong);
    const qIdx = Number.isInteger(audioState?.queueIndex) ? audioState.queueIndex : -1;
    const headSig = realQueue.slice(0, 3).map(getSongKey).join(',');
    const sig = `${audioState?.mood || ''}|${audioState?.playMode || ''}|${realQueue.length}|${qIdx}|${activeKey}|${headSig}|${catalogReady}`;
    if (sig === lastInlineQueueSig) return;
    lastInlineQueueSig = sig;

    queueList.replaceChildren();
    if (!realQueue.length) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'radio-queue-empty';
      emptyLi.textContent = catalogReady ? '当前频道暂无可播曲目' : '曲库空闲水合中…';
      queueList.appendChild(emptyLi);
      return;
    }

    const resolvedIdx =
      qIdx >= 0 && qIdx < realQueue.length
        ? qIdx
        : Math.max(
            0,
            realQueue.findIndex((s) => getSongKey(s) === activeKey)
          );
    const start = Math.max(0, resolvedIdx - 3);
    const end = Math.min(realQueue.length, start + 24);
    const frag = document.createDocumentFragment();

    for (let i = start; i < end; i += 1) {
      const song = realQueue[i];
      const isCurrent = i === resolvedIdx || (resolvedIdx < 0 && getSongKey(song) === activeKey);
      const li = document.createElement('li');
      li.className = 'radio-queue-item';
      if (isCurrent) li.classList.add('is-current');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'radio-queue-row-btn';
      btn.setAttribute('aria-current', isCurrent ? 'true' : 'false');

      const nameSpan = document.createElement('span');
      nameSpan.className = 'radio-queue-name';
      nameSpan.textContent = getSongTitle(song);

      const artSpan = document.createElement('span');
      artSpan.className = 'radio-queue-artist';
      artSpan.textContent = song.artist || '';

      btn.append(nameSpan, artSpan);
      btn.addEventListener('click', () => {
        if (typeof audioHub.playAtQueueIndex === 'function') {
          audioHub.playAtQueueIndex(i);
        } else {
          audioHub.playSong?.(song);
        }
      });
      li.appendChild(btn);
      frag.appendChild(li);
    }

    queueList.appendChild(frag);
  }

  function renderQueuePopoverList(audioState, { scrollToCurrent = false } = {}) {
    if (!isPopoverOpen(queuePopover) || activeQueueTab !== 'queue') return;

    const realQueue = getRealQueue(audioState);
    const activeSong = getActiveSongFromState(audioState);
    const activeKey = getSongKey(activeSong);
    const qIdx = Number.isInteger(audioState?.queueIndex) ? audioState.queueIndex : -1;
    const likedList = audioState?.likedIds || audioHub.getLikedIds?.() || [];
    const likedSig = Array.isArray(likedList) ? `${likedList.length}:${likedList.slice(-4).join(',')}` : '';
    const headSig = realQueue.slice(0, 3).map(getSongKey).join(',');
    const sig = `${queueSearchQuery}|${audioState?.mood || ''}|${audioState?.playMode || ''}|${realQueue.length}|${qIdx}|${activeKey}|${headSig}|${likedSig}|${catalogReady}`;

    queueTabCount.textContent = realQueue.length > 0 ? String(realQueue.length) : '';

    if (sig === lastQueuePopSig && !scrollToCurrent) return;
    lastQueuePopSig = sig;

    qpopList.replaceChildren();

    const mood = audioState?.mood || 'healing';
    const mode = audioState?.playMode || 'shuffle';
    const chObj = MOOD_CHANNELS.find((c) => c.id === mood) || MOOD_CHANNELS[0];
    const modeObj = PLAY_MODE_META[mode] || PLAY_MODE_META.shuffle;

    const isSearchMode = queueSearchQuery.length > 0;
    let rows = [];

    if (isSearchMode) {
      const pool = audioHub.getPlayableSongs?.() || audioHub.getCatalog?.() || realQueue;
      const qLower = queueSearchQuery.toLowerCase();
      const qCompact = qLower.replace(/\s+/g, '');
      const scored = [];
      for (const song of pool) {
        const sc = scoreCatalogMatch(song, qLower, qCompact);
        if (sc > 0) scored.push({ song, sc });
      }
      scored.sort((a, b) => b.sc - a.sc || (Number(b.song.sing_count) || 0) - (Number(a.song.sing_count) || 0));
      rows = scored.slice(0, 60).map((x, idx) => ({ song: x.song, queueIdx: -1, displayNum: idx + 1 }));
      qSearchMeta.textContent = `曲库匹配 ${scored.length} 首（共 ${pool.length} 首可播）`;
    } else {
      rows = realQueue.map((song, idx) => ({ song, queueIdx: idx, displayNum: idx + 1 }));
      qSearchMeta.textContent = `${chObj.label} · ${modeObj.short} · 共 ${realQueue.length} 首`;
    }

    if (rows.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'radio-queue-empty';
      emptyLi.textContent = isSearchMode
        ? '未找到匹配歌曲，可尝试歌名、歌手或拼音首字母'
        : catalogReady
          ? '当前播放队列为空'
          : '曲库加载中…';
      qpopList.appendChild(emptyLi);
      return;
    }

    const frag = document.createDocumentFragment();
    let currentLiEl = null;

    for (const row of rows) {
      const { song, queueIdx, displayNum } = row;
      const isCurrent = isSearchMode
        ? getSongKey(song) === activeKey
        : qIdx >= 0
          ? queueIdx === qIdx
          : getSongKey(song) === activeKey;
      const liked = isSongLiked(song);

      const li = document.createElement('li');
      li.className = 'radio-qpop-item';
      if (isCurrent) {
        li.classList.add('is-current');
        currentLiEl = li;
      }

      const rowBtn = document.createElement('button');
      rowBtn.type = 'button';
      rowBtn.className = 'radio-queue-row-btn';
      rowBtn.setAttribute('aria-current', isCurrent ? 'true' : 'false');

      const idxSpan = document.createElement('span');
      idxSpan.className = 'radio-qpop-idx tabular-nums';
      idxSpan.textContent = isCurrent ? '▶' : String(displayNum);

      const infoSpan = document.createElement('span');
      infoSpan.className = 'radio-qpop-row-info';

      const nameSpan = document.createElement('span');
      nameSpan.className = 'radio-qpop-row-title';
      nameSpan.textContent = getSongTitle(song);

      const subSpan = document.createElement('span');
      subSpan.className = 'radio-qpop-row-sub';
      const subParts = [song.artist, song.language, compactStyleLabel(song.type)].filter(Boolean);
      if (Number(song.sing_count) > 0) subParts.push(`唱过${song.sing_count}次`);
      subSpan.textContent = subParts.join(' · ');

      infoSpan.append(nameSpan, subSpan);
      rowBtn.append(idxSpan, infoSpan);

      rowBtn.addEventListener('click', () => {
        if (!isSearchMode && queueIdx >= 0 && typeof audioHub.playAtQueueIndex === 'function') {
          audioHub.playAtQueueIndex(queueIdx);
        } else if (typeof audioHub.playSongFromCatalog === 'function') {
          audioHub.playSongFromCatalog(song);
        } else {
          audioHub.playSong?.(song);
        }
      });

      const rowLikeBtn = document.createElement('button');
      rowLikeBtn.type = 'button';
      rowLikeBtn.className = 'radio-qpop-like-btn';
      rowLikeBtn.classList.toggle('is-liked', liked);
      rowLikeBtn.setAttribute('aria-pressed', String(liked));
      rowLikeBtn.setAttribute('aria-label', liked ? `取消红心 ${getSongTitle(song)}` : `红心收藏 ${getSongTitle(song)}`);
      rowLikeBtn.title = liked ? '取消红心' : '加入红心';
      rowLikeBtn.appendChild(createHeartSvg('icon-svg radio-heart-svg'));
      rowLikeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSongLike(song, rowLikeBtn);
      });

      li.append(rowBtn, rowLikeBtn);
      frag.appendChild(li);
    }

    qpopList.appendChild(frag);

    if (scrollToCurrent && currentLiEl) {
      requestAnimationFrame(() => {
        if (!disposed && currentLiEl.isConnected) {
          currentLiEl.scrollIntoView?.({ block: 'center', behavior: 'instant' });
        }
      });
    }
  }

  function renderHistoryEntries(historyListEl, entries) {
    historyListEl.replaceChildren();
    if (!Array.isArray(entries) || entries.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'radio-detail-history-empty';
      emptyLi.textContent = '暂无更多历史直播场次记录';
      historyListEl.appendChild(emptyLi);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of entries.slice(0, 8)) {
      if (!entry || typeof entry !== 'object') continue;
      const li = document.createElement('li');
      li.className = 'radio-detail-history-item';

      const head = document.createElement('div');
      head.className = 'radio-history-head';

      const dateSpan = document.createElement('span');
      dateSpan.className = 'radio-history-date tabular-nums';
      dateSpan.textContent = entry.date || '日期未标';
      head.appendChild(dateSpan);

      const entryCutHref = sanitizeHttpUrl(entry.cut_link || entry.replay_url || '');
      if (entryCutHref) {
        const a = document.createElement('a');
        a.className = 'radio-history-link btn-nowrap';
        a.href = entryCutHref;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = '歌切 ↗';
        head.appendChild(a);
      }

      li.appendChild(head);

      const titleText = String(entry.replay_title || entry.status || '').trim();
      if (titleText) {
        const titleP = document.createElement('p');
        titleP.className = 'radio-history-title';
        titleP.textContent = titleText;
        titleP.title = titleText;
        li.appendChild(titleP);
      }

      const noteText = String(entry.remark || '').trim();
      if (noteText) {
        const noteP = document.createElement('p');
        noteP.className = 'radio-history-note';
        noteP.textContent = noteText.length > 76 ? `${noteText.slice(0, 76)}…` : noteText;
        noteP.title = noteText;
        li.appendChild(noteP);
      }

      frag.appendChild(li);
    }

    if (!frag.childNodes.length) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'radio-detail-history-empty';
      emptyLi.textContent = '暂无更多历史直播场次记录';
      historyListEl.appendChild(emptyLi);
      return;
    }
    historyListEl.appendChild(frag);
  }

  function renderSongDetailsPanel(song) {
    if (!isPopoverOpen(queuePopover) || activeQueueTab !== 'details') return;

    detailsPanel.replaceChildren();
    if (!song) {
      const empty = document.createElement('p');
      empty.className = 'radio-queue-empty';
      empty.textContent = catalogReady ? '尚未选择曲目，点击播放即可浏览详情' : '曲库加载中…';
      detailsPanel.appendChild(empty);
      return;
    }

    const title = getSongTitle(song);
    const liked = isSongLiked(song);

    const head = document.createElement('div');
    head.className = 'radio-detail-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'radio-detail-title-wrap';

    const h3 = document.createElement('h3');
    h3.className = 'radio-detail-title';
    h3.textContent = title;
    titleWrap.appendChild(h3);

    if (song.display_version) {
      const ver = document.createElement('span');
      ver.className = 'radio-version-tag';
      ver.textContent = song.display_version;
      titleWrap.appendChild(ver);
    }

    const artistP = document.createElement('p');
    artistP.className = 'radio-detail-artist';
    artistP.textContent = song.artist || '小松绿翻唱切片';

    const headLeft = document.createElement('div');
    headLeft.className = 'radio-detail-head-info';
    headLeft.append(titleWrap, artistP);

    const detailLikeBtn = document.createElement('button');
    detailLikeBtn.type = 'button';
    detailLikeBtn.className = 'radio-deck-btn radio-like-btn radio-detail-like-btn';
    detailLikeBtn.classList.toggle('is-liked', liked);
    detailLikeBtn.setAttribute('aria-pressed', String(liked));
    detailLikeBtn.setAttribute('aria-label', liked ? '取消红心收藏' : '加入红心收藏');
    detailLikeBtn.title = liked ? '取消红心' : '红心收藏';
    detailLikeBtn.appendChild(createHeartSvg());
    detailLikeBtn.addEventListener('click', () => {
      toggleSongLike(song, detailLikeBtn);
    });

    head.append(headLeft, detailLikeBtn);
    detailsPanel.appendChild(head);

    // Structured metadata grid
    const metaGrid = document.createElement('dl');
    metaGrid.className = 'radio-detail-meta';

    const metaEntries = [
      ['语种', song.language || '--'],
      ['风格', song.type || '--'],
      ['演唱次数', Number(song.sing_count) > 0 ? `${song.sing_count} 次` : '--'],
      ['最近演唱', song.last_sing_at || '--'],
    ];
    for (const [k, v] of metaEntries) {
      const cell = document.createElement('div');
      cell.className = 'radio-detail-meta-item';
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.className = 'tabular-nums';
      dd.textContent = v;
      dd.title = v;
      cell.append(dt, dd);
      metaGrid.appendChild(cell);
    }
    detailsPanel.appendChild(metaGrid);

    if (song.remark) {
      const remarkP = document.createElement('p');
      remarkP.className = 'radio-detail-remark';
      remarkP.textContent = String(song.remark).trim();
      detailsPanel.appendChild(remarkP);
    }

    // Action links: B站原歌切 + 主站完整歌词
    const linksRow = document.createElement('div');
    linksRow.className = 'radio-detail-links';

    const cutHref = getSafeCutHref(song);
    if (cutHref) {
      const cutA = document.createElement('a');
      cutA.className = 'radio-detail-link is-primary btn-nowrap';
      cutA.href = cutHref;
      cutA.target = '_blank';
      cutA.rel = 'noopener noreferrer';
      cutA.append(createUseIcon('icon-external', 'icon-svg'), document.createTextNode('B站原歌切'));
      linksRow.appendChild(cutA);
    }

    const lyricsHref = getSafeLyricsHref(song);
    if (lyricsHref) {
      const lyricsA = document.createElement('a');
      lyricsA.className = 'radio-detail-link btn-nowrap';
      lyricsA.href = lyricsHref;
      lyricsA.target = '_blank';
      lyricsA.rel = 'noopener noreferrer';
      lyricsA.append(
        createUseIcon('icon-external', 'icon-svg'),
        document.createTextNode(isSameOriginViridis ? '主站歌单 / 歌词' : '主站完整歌词')
      );
      linksRow.appendChild(lyricsA);
    }

    detailsPanel.appendChild(linksRow);

    // Lazy live performance history section
    const histSection = document.createElement('div');
    histSection.className = 'radio-detail-history';

    const histHead = document.createElement('p');
    histHead.className = 'radio-detail-history-head';
    histHead.textContent = '近期直播演唱记录';

    const histList = document.createElement('ul');
    histList.className = 'radio-detail-history-list';
    histList.setAttribute('role', 'list');

    histSection.append(histHead, histList);
    detailsPanel.appendChild(histSection);

    const lookupName = song.song_name || song.row_key || title;
    lastDetailsSongKey = lookupName;

    if (songDetailsLocalCache.has(lookupName)) {
      renderHistoryEntries(histList, songDetailsLocalCache.get(lookupName));
      return;
    }

    if (typeof audioHub.loadSongDetails !== 'function') {
      renderHistoryEntries(histList, []);
      return;
    }

    const loadingLi = document.createElement('li');
    loadingLi.className = 'radio-detail-history-empty';
    loadingLi.textContent = '正在加载直播演唱记录…';
    histList.appendChild(loadingLi);

    const reqSeq = ++detailsRequestSeq;
    Promise.resolve(audioHub.loadSongDetails(lookupName))
      .then((raw) => {
        if (disposed || reqSeq !== detailsRequestSeq || lookupName !== lastDetailsSongKey) return;
        const entries = Array.isArray(raw)
          ? raw
          : Array.isArray(raw?.entries)
            ? raw.entries
            : [];
        songDetailsLocalCache.set(lookupName, entries);
        renderHistoryEntries(histList, entries);
      })
      .catch(() => {
        if (disposed || reqSeq !== detailsRequestSeq) return;
        renderHistoryEntries(histList, []);
      });
  }

  function renderAudioState(raw) {
    const s = raw || {};
    const playing = Boolean(s.isPlaying ?? s.playing);
    const song = getActiveSongFromState(s);
    const mood = s.mood || currentState?.userData?.radio?.mood || 'healing';
    const playMode = PLAY_MODE_META[s.playMode]
      ? s.playMode
      : PLAY_MODE_META[currentState?.userData?.radio?.playMode]
        ? currentState.userData.radio.playMode
        : 'shuffle';

    root.classList.toggle('is-playing', playing);
    root.classList.toggle('is-buffering', Boolean(s.isBuffering));
    vinylWrap.classList.toggle('is-playing', playing);
    vinylWrap.classList.toggle('is-spinning', playing);
    turntable.setAttribute('aria-pressed', String(playing));
    turntable.setAttribute('aria-label', playing ? '点击黑胶唱盘暂停播放' : '点击黑胶唱盘开始播放');

    if (lastPlayIconState !== playing) {
      lastPlayIconState = playing;
      playBtn.replaceChildren(createUseIcon(playing ? 'icon-pause' : 'icon-play'));
    }
    playBtn.setAttribute('aria-label', playing ? '暂停播放' : '开始播放');
    playBtn.setAttribute('aria-pressed', String(playing));

    if (lastPlayModeIcon !== playMode) {
      lastPlayModeIcon = playMode;
      const modeInfo = PLAY_MODE_META[playMode] || PLAY_MODE_META.shuffle;
      modeBtn.dataset.playMode = playMode;
      modeBtn.replaceChildren(createPlayModeSvg(playMode));
      modeBtn.setAttribute('aria-label', `播放模式：${modeInfo.label}（点击切换）`);
      modeBtn.title = `${modeInfo.label}（点击切换）`;
    }

    const liked = isSongLiked(song);
    const likedCount = Array.isArray(s.likedIds)
      ? s.likedIds.length
      : Array.isArray(audioHub.getLikedIds?.())
        ? audioHub.getLikedIds().length
        : 0;
    const songSig = `${getSongKey(song)}|${liked}|${likedCount}|${mood}|${s.queue?.length || 0}`;

    if (songSig !== lastRenderedSongSig) {
      lastRenderedSongSig = songSig;

      likeBtn.classList.toggle('is-liked', liked);
      likeBtn.setAttribute('aria-pressed', String(liked));
      likeBtn.setAttribute('aria-label', liked ? '取消红心收藏' : '红心收藏当前歌曲');
      likeBtn.title = liked ? '已红心收藏（点击取消）' : '红心收藏';

      if (song) {
        const title = getSongTitle(song);
        const fullTitle = song.display_version ? `${title} (${song.display_version})` : title;
        songTitleBtn.textContent = title;
        songTitleBtn.title = `${fullTitle}（点击查看歌曲详情）`;
        songTitleBtn.setAttribute('aria-label', `查看《${title}》歌曲详情`);

        if (song.display_version) {
          versionTagEl.textContent = song.display_version;
          versionTagEl.hidden = false;
        } else {
          versionTagEl.hidden = true;
        }

        artistEl.textContent = song.artist || '小松绿翻唱切片';
        artistEl.title = song.artist || '';

        if (song.language) {
          langChipEl.textContent = song.language;
          langChipEl.hidden = false;
        } else {
          langChipEl.hidden = true;
        }

        const shortStyle = compactStyleLabel(song.type);
        if (shortStyle) {
          styleChipEl.textContent = shortStyle;
          styleChipEl.title = song.type || shortStyle;
          styleChipEl.hidden = false;
        } else {
          styleChipEl.hidden = true;
        }

        const singCount = Number(song.sing_count) || 0;
        if (singCount > 0) {
          countChipEl.textContent = `唱过 ${singCount} 次`;
          countChipEl.title = song.last_sing_at ? `最近演唱：${song.last_sing_at}` : `累计演唱 ${singCount} 次`;
          countChipEl.hidden = false;
        } else {
          countChipEl.hidden = true;
        }

        const cutHref = getSafeCutHref(song);
        if (cutHref) {
          cutLinkEl.href = cutHref;
          cutLinkEl.title = buildCutTooltip(song);
          cutLinkEl.hidden = false;
        } else {
          cutLinkEl.hidden = true;
        }
      } else {
        songTitleBtn.textContent = '小松绿黑胶电台';
        songTitleBtn.title = '小松绿黑胶电台（点击查看歌曲详情）';
        songTitleBtn.setAttribute('aria-label', '查看歌曲详情');
        versionTagEl.hidden = true;
        artistEl.textContent = '456 首直播切片 · 点击播放';
        artistEl.title = '';
        langChipEl.textContent = '456 首切片';
        langChipEl.hidden = false;
        styleChipEl.hidden = true;
        countChipEl.hidden = true;
        cutLinkEl.hidden = true;
      }

      for (const [mId, btn] of moodButtons.entries()) {
        const active = mId === mood;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
        if (mId === 'liked') {
          btn.textContent = likedCount > 0 ? `♥ 我的红心 (${likedCount})` : '♥ 我的红心';
        }
      }
      for (const [mId, btn] of compactMoodButtons.entries()) {
        const active = mId === mood;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
        if (mId === 'liked') {
          btn.textContent = likedCount > 0 ? `♥ 我的红心 (${likedCount})` : '♥ 我的红心';
        }
      }

      const activeChannel = MOOD_CHANNELS.find((c) => c.id === mood) || MOOD_CHANNELS[0];
      compactMoodLabel.textContent = activeChannel.id === 'liked' ? '我的红心' : activeChannel.label;
      compactMoodBtn.setAttribute('aria-label', `切换电台频道与音量（当前：${activeChannel.label}）`);
      compactMoodBtn.title = `当前频道：${activeChannel.label}（点击切换频道或调节音量）`;

      if (isPopoverOpen(queuePopover) && activeQueueTab === 'details') {
        renderSongDetailsPanel(song);
      }
    }

    const cur = Number(s.currentTime) || 0;
    const dur = Number(s.duration) || 0;
    elapsedEl.textContent = formatClockTime(cur);
    durationEl.textContent = formatClockTime(dur);
    if (!isSeeking) {
      const pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
      seekInput.value = String(pct.toFixed(1));
      seekInput.style.setProperty('--seek-pct', `${pct.toFixed(1)}%`);
    }

    if (Number.isFinite(Number(s.volume))) {
      const volPctNum = Math.round(Number(s.volume) * 100);
      const volPct = String(volPctNum);
      const isMuted = Number(s.volume) <= 0.001;
      volInput.value = volPct;
      popoverVolInput.value = volPct;
      compactVolInput.value = volPct;
      compactVolPctEl.textContent = `${volPctNum}%`;
      popMuteBtn.classList.toggle('is-muted', isMuted);
      compactVolMuteBtn.classList.toggle('is-muted', isMuted);
      volCompactBtn.classList.toggle('is-muted', isMuted);
      volCompactBtn.setAttribute('aria-label', isMuted ? '电台已静音（点击调节音量）' : `电台音量 ${volPctNum}%（点击调节或静音）`);
      volCompactBtn.title = isMuted ? '已静音（点击调节音量）' : `音量 ${volPctNum}%`;
    }

    updateLyricsPreview(song, cur);
    renderInlineQueue(s);
    if (isPopoverOpen(queuePopover) && activeQueueTab === 'queue') {
      renderQueuePopoverList(s, { scrollToCurrent: false });
    }
  }

  const unsubAudio = audioHub.subscribe?.((nextAudio) => {
    if (!disposed) renderAudioState(nextAudio);
  });

  if (typeof window.requestIdleCallback === 'function') {
    idleHandle = window.requestIdleCallback(() => ensureCatalogLoaded(), { timeout: 2500 });
  } else {
    idleHandle = window.setTimeout(() => ensureCatalogLoaded(), 900);
  }

  function update(nextState, nextPrefs) {
    if (nextState) {
      currentState = nextState;
      const favName = nextState?.userData?.radio?.favArchiveName;
      if (typeof favName === 'string') {
        if (document.activeElement !== favInput) favInput.value = favName;
        if (document.activeElement !== compactFavInput) compactFavInput.value = favName;
      }
    }
    if (nextPrefs) {
      currentPrefs = { ...currentPrefs, ...nextPrefs };
    }
    root.classList.toggle('is-queue-pinned', Boolean(currentPrefs.showQueue));
    lastRenderedSongSig = '';
    renderAudioState(audioHub.getState?.());
  }

  update(currentState, currentPrefs);

  return {
    update,
    destroy() {
      disposed = true;
      if (idleHandle !== null) {
        if (typeof window.cancelIdleCallback === 'function') {
          try {
            window.cancelIdleCallback(idleHandle);
          } catch {
            window.clearTimeout(idleHandle);
          }
        } else {
          window.clearTimeout(idleHandle);
        }
      }
      lyricsAbort?.abort();
      unsubAudio?.();
      ac.abort();
      cleanFavPos?.();
      cleanMoodPos?.();
      cleanVolPos?.();
      cleanQueuePos?.();
      containerEl.replaceChildren();
    },
  };
}
