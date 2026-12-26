// djxsl/js/ui/select-hall-view.js
// DJ.xsl 选曲大厅视图控制器（筛选项、无限滚动列表、舞台预览台、NPS 曲线、TOP5 榜单与音频试听）

import { canonicalSongKeyOf, computeChartDensity, countNoteTypes, formatTimeMs } from '#core/chart-schema';
import { DIFF_ORDER, IS_MOBILE_PLATFORM, PAGE_SIZE, PLATFORM } from '#core/app-store';
import {
  esc,
  formatDiffMobileCompact,
  formatDiffShort,
  formatGeneratorLabel,
  formatLampShort,
  getDiffCssClass,
  getLangBadgeClass,
} from '#core/utils';
import {
  computeCenterScrollTop,
  computeWheelPaddingY,
  findCenteredItemIndex,
} from '#core/wheel-center-sync';

export function createSelectHallView(ctx) {
  const { state, els, archiveStore: djxslArchiveStore, preloader, catalog, showToast, getActions } = ctx;
  const {
    loadLocalDraft,
    isDraftPlayable,
    getBuiltinChartsForSong,
    getChartOptionsForSong,
    getSelectedOptionForPreview,
    getBestScoreForSong,
    getScoreForOption,
    isSongFav,
    resolveChartFromOption,
  } = catalog;
  const updateAllRankedBoxes = (...args) => getActions().updateAllRankedBoxes(...args);
  const openSelectedSongIn = (...args) => getActions().openSelectedSongIn(...args);
  const switchView = (...args) => getActions().switchView(...args);

  // 手机端滚轮居中双向联动状态（全生命周期托管，支持 destroy 完整释放）
  let wheelAbortCtrl = null;
  let wheelRafId = null;
  let wheelSettleTimer = null;
  let programmaticScrollSeq = 0;
  let programmaticTargetSongId = null;
  let programmaticReleaseTimer = null;
  let lastHydratedSongId = null;
  let lastHydratedOptionId = '';

  function prefersReducedMotion() {
    try {
      return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  }

  function clearProgrammaticScrollLock() {
    programmaticScrollSeq += 1;
    programmaticTargetSongId = null;
    if (programmaticReleaseTimer) {
      clearTimeout(programmaticReleaseTimer);
      programmaticReleaseTimer = null;
    }
  }

  function syncMobileWheelPadding() {
    if (!IS_MOBILE_PLATFORM || !els.hallListPane) return;
    const paneH = els.hallListPane.clientHeight;
    if (!paneH || paneH <= 0) return;
    const sampleRow = els.songList?.querySelector('.song-row');
    const rowH = sampleRow ? sampleRow.getBoundingClientRect().height : 54;
    const pad = computeWheelPaddingY(paneH, rowH > 0 ? rowH : 54);
    els.hallListPane.style.setProperty('--mobile-wheel-pad', `${pad}px`);
  }

  function pickCenteredMobileSongId() {
    if (!IS_MOBILE_PLATFORM || !els.hallListPane || !els.songList) return null;
    const paneRect = els.hallListPane.getBoundingClientRect();
    if (!paneRect.height || paneRect.height <= 0) return null;
    const rows = [...els.songList.querySelectorAll('.song-row[data-song-id]')];
    if (!rows.length) return null;
    const bounds = rows.map((row) => {
      const r = row.getBoundingClientRect();
      return { id: Number(row.dataset.songId), top: r.top, height: r.height };
    });
    const best = findCenteredItemIndex(paneRect.top + paneRect.height / 2, bounds);
    return best ? Number(best.id) : null;
  }

  function centerSongInMobileWheel(songId, { behavior = 'smooth' } = {}) {
    if (!IS_MOBILE_PLATFORM || !els.hallListPane || !els.songList) return;
    syncMobileWheelPadding();
    const row = els.songList.querySelector(`.song-row[data-song-id="${Number(songId)}"]`);
    if (!row) return;
    const pane = els.hallListPane;
    const paneRect = pane.getBoundingClientRect();
    if (!paneRect.height || paneRect.height <= 0) return;
    const rowRect = row.getBoundingClientRect();
    const itemOffsetTop = rowRect.top - paneRect.top + pane.scrollTop;
    const maxScrollTop = Math.max(0, pane.scrollHeight - pane.clientHeight);
    const targetTop = computeCenterScrollTop({
      containerClientHeight: pane.clientHeight,
      itemOffsetTop,
      itemOffsetHeight: rowRect.height,
      maxScrollTop,
    });
    const resolvedBehavior = prefersReducedMotion() ? 'auto' : behavior;
    if (Math.abs(pane.scrollTop - targetTop) < 1) {
      clearProgrammaticScrollLock();
      return;
    }
    const seq = ++programmaticScrollSeq;
    programmaticTargetSongId = Number(songId);
    if (programmaticReleaseTimer) {
      clearTimeout(programmaticReleaseTimer);
      programmaticReleaseTimer = null;
    }
    try {
      const ret = pane.scrollTo({ top: targetTop, behavior: resolvedBehavior });
      if (ret && typeof ret.then === 'function') {
        ret.then(() => {
          if (seq === programmaticScrollSeq) clearProgrammaticScrollLock();
        });
      }
    } catch {
      pane.scrollTop = targetTop;
      clearProgrammaticScrollLock();
      return;
    }
    // 兜底释放锁，兼容不支持 scroll promise 或未触发 scrollend 的浏览器
    programmaticReleaseTimer = setTimeout(() => {
      if (seq === programmaticScrollSeq) clearProgrammaticScrollLock();
    }, resolvedBehavior === 'smooth' ? 420 : 120);
  }

  function settleMobileWheelSelection() {
    if (!IS_MOBILE_PLATFORM || state.view !== 'select') return;
    const hadTarget = programmaticTargetSongId;
    clearProgrammaticScrollLock();
    const centeredId = hadTarget != null ? hadTarget : pickCenteredMobileSongId();
    if (!Number.isFinite(centeredId) || centeredId <= 0) return;
    const needsHydrate = centeredId !== lastHydratedSongId || state.selectedOptionId !== lastHydratedOptionId;
    if (centeredId !== Number(state.selectedSongId) || needsHydrate) {
      void selectSong(centeredId, { deferAsync: false });
    }
  }

function stopPreviewAudio() {
  state.previewPlayingUrl = '';
  preloader.stopPreview({ fadeMs: 140 });
  els.previewVinyl?.classList.remove('is-playing');
  if (els.previewAudioBtn) {
    els.previewAudioBtn.classList.remove('is-playing');
    els.previewAudioBtn.textContent = '🔊 试听片段';
  }
}

function aggregateLangsAndTags() {
  const langCount = new Map();
  const tagSet = new Set();
  for (const s of state.eligibleSongs) {
    const lang = String(s.language || '').trim();
    if (lang) langCount.set(lang, (langCount.get(lang) || 0) + 1);
    String(s.type || '')
      .split(/[、,，/／|｜]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .forEach((t) => tagSet.add(t));
  }
  const langs = [...langCount.entries()].sort((a, b) => b[1] - a[1]);
  els.langPills.innerHTML = [
    `<button type="button" class="lang-pill${state.activeLang === '' ? ' active' : ''}" data-lang="">全部语种</button>`,
    ...langs.map(
      ([lang, cnt]) =>
        `<button type="button" class="lang-pill${state.activeLang === lang ? ' active' : ''}" data-lang="${esc(lang)}">${esc(lang)} <span>${cnt}</span></button>`
    ),
  ].join('');

  const tags = [...tagSet].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  els.songTagFilter.innerHTML =
    '<option value="">全部曲风</option>' +
    tags.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
  els.songTagFilter.value = state.activeTag;
}

function songMatchesModeFilter(song, modeFilter) {
  if (!modeFilter || modeFilter === 'ALL') return true;
  const builtins = getBuiltinChartsForSong(song);
  if (builtins.some((m) => String(m.mode || '').toUpperCase() === modeFilter)) return true;
  const draft = loadLocalDraft(song.song_id);
  return Boolean(draft && String(draft.mode || '').toUpperCase() === modeFilter);
}

function updateHallTabCounts() {
  let playable = 0;
  let fav = 0;
  let draft = 0;
  const draftIds = new Set(state.communityMine.map((x) => Number(x.songId)));
  for (const s of state.eligibleSongs) {
    const hasBuiltin = getBuiltinChartsForSong(s).length > 0;
    const localDraft = loadLocalDraft(s.song_id);
    const hasMine = draftIds.has(Number(s.song_id));
    const hasDraft = Boolean(localDraft) || hasMine;
    const hasPlayableDraft = isDraftPlayable(localDraft);
    if (hasBuiltin || hasPlayableDraft) playable++;
    if (hasDraft) draft++;
    if (isSongFav(s)) fav++;
  }
  els.tabCountAll.textContent = String(state.eligibleSongs.length);
  els.tabCountPlayable.textContent = String(playable);
  els.tabCountFavorite.textContent = String(fav);
  els.tabCountDraft.textContent = String(draft);
}

function computeFilteredSongs() {
  const q = state.searchQuery.trim().toLowerCase();
  const tab = state.activeTab;
  const modeFilter = state.activeModeFilter;
  const lang = state.activeLang;
  const tag = state.activeTag;

  const list = state.eligibleSongs.filter((s) => {
    const hasBuiltin = getBuiltinChartsForSong(s).length > 0;
    const localDraft = loadLocalDraft(s.song_id);
    const hasMine = state.communityMine.some((x) => Number(x.songId) === Number(s.song_id));
    const hasDraft = Boolean(localDraft) || hasMine;
    const hasPlayableDraft = isDraftPlayable(localDraft);
    if (tab === 'playable' && !hasBuiltin && !hasPlayableDraft) return false;
    if (tab === 'favorite' && !isSongFav(s)) return false;
    if (tab === 'draft' && !hasDraft) return false;
    if (!songMatchesModeFilter(s, modeFilter)) return false;
    if (lang && String(s.language || '').trim() !== lang) return false;
    if (tag && !String(s.type || '').includes(tag)) return false;
    if (!q) return true;
    return `${s.song_name} ${s.display_song_name} ${s.artist} ${s.type} ${s.language}`.toLowerCase().includes(q);
  });

  const sortBy = state.sortBy;
  list.sort((a, b) => {
    if (sortBy === 'singCount') {
      const ca = Number(a.sing_count || a.singCount || 1);
      const cb = Number(b.sing_count || b.singCount || 1);
      return cb - ca || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
    }
    if (sortBy === 'recent') {
      return String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
    }
    if (sortBy === 'title') {
      return String(a.display_song_name || a.song_name).localeCompare(String(b.display_song_name || b.song_name), 'zh-CN');
    }
    if (sortBy === 'score') {
      const sa = getBestScoreForSong(a)?.bestScore || 0;
      const sb = getBestScoreForSong(b)?.bestScore || 0;
      return sb - sa || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
    }
    if (sortBy === 'duration') {
      return (Number(a.estimatedDurationMs) || 0) - (Number(b.estimatedDurationMs) || 0);
    }
    const pa = getBuiltinChartsForSong(a).length > 0
      ? (getBuiltinChartsForSong(a).some((m) => m.handcrafted) ? 3 : 2)
      : isDraftPlayable(loadLocalDraft(a.song_id)) ? 1 : 0;
    const pb = getBuiltinChartsForSong(b).length > 0
      ? (getBuiltinChartsForSong(b).some((m) => m.handcrafted) ? 3 : 2)
      : isDraftPlayable(loadLocalDraft(b.song_id)) ? 1 : 0;
    return pb - pa || String(b.last_sing_at || '').localeCompare(String(a.last_sing_at || ''));
  });

  state.filteredSongs = list;
}

function buildSongRowHtml(s) {
  const builtins = getBuiltinChartsForSong(s);
  const filteredBuiltins = state.activeModeFilter === 'ALL'
    ? builtins
    : builtins.filter((m) => String(m.mode || '').toUpperCase() === state.activeModeFilter);
  const displayBuiltins = filteredBuiltins.length ? filteredBuiltins : builtins;
  const draft = loadLocalDraft(s.song_id);
  const hasBuiltin = builtins.length > 0;
  const hasDraft = Boolean(draft);
  const hasSc = builtins.some((m) => String(m.difficulty || '').toUpperCase() === 'SC' || m.handcrafted);
  const isSelected = Number(s.song_id) === Number(state.selectedSongId);
  const fav = isSongFav(s);
  const best = getBestScoreForSong(s);
  const lamp = best ? formatLampShort(best.clearStatus) : null;

  const badges = [];
  if (displayBuiltins.length) {
    const shown = displayBuiltins.slice(0, 3);
    for (const ch of shown) {
      badges.push(`<span class="diff-chip ${getDiffCssClass(ch.difficulty)}">${esc(formatDiffShort(ch.mode, ch.difficulty, ch.level))}</span>`);
    }
    if (displayBuiltins.length > shown.length) {
      badges.push(`<span class="diff-chip">+${displayBuiltins.length - shown.length}</span>`);
    }
  }
  if (hasDraft) {
    badges.push('<span class="diff-chip is-draft">草稿</span>');
  }
  if (best && best.bestGrade) {
    badges.push(`<span class="grade-chip grade-${esc(best.bestGrade)}">${esc(best.bestGrade)}</span>`);
  }
  if (lamp) {
    badges.push(`<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>`);
  }
  badges.push(`<span class="duration-chip">${formatTimeMs(s.estimatedDurationMs).slice(0, 5)}</span>`);

  const classes = ['song-row'];
  if (hasBuiltin || isDraftPlayable(draft)) classes.push('has-chart');
  if (hasBuiltin) classes.push('has-builtin');
  if (hasSc) classes.push('has-sc');
  if (hasDraft) classes.push('has-draft');
  if (isSelected) classes.push('selected');

  // 手机端极简曲目卡：只保留歌名（收藏♥）与全部难度列表，释放纵向空间
  if (IS_MOBILE_PLATFORM) {
    const mobileBadges = displayBuiltins.length
      ? displayBuiltins.map((ch) => `<span class="diff-chip ${getDiffCssClass(ch.difficulty)}">${esc(formatDiffMobileCompact(ch.difficulty, ch.level))}</span>`)
      : ['<span class="diff-chip is-empty">暂无谱面</span>'];
    return `
      <button type="button" class="${classes.join(' ')}" role="option" aria-selected="${isSelected ? 'true' : 'false'}" data-song-id="${s.song_id}">
        <div class="song-row-main">
          <div class="song-row-title-line">
            <span class="song-row-title">${esc(s.display_song_name || s.song_name)}</span>
            ${fav ? '<span class="song-row-fav" title="中意收藏">♥</span>' : ''}
          </div>
        </div>
        <div class="song-row-badges">${mobileBadges.join('')}</div>
      </button>
    `;
  }

  const metaParts = [s.artist || '歌手未填写', s.last_sing_at || ''].filter(Boolean);
  const langChip = s.language
    ? `<span class="lang-badge ${getLangBadgeClass(s.language)}">${esc(s.language)}</span>`
    : '';

  const singCnt = Number(s.sing_count || s.singCount || 1);
  const singBadge = singCnt >= 2
    ? `<span class="sing-count-badge${singCnt >= 4 ? ' is-high' : ''}" title="小松绿累计演唱 ${singCnt} 次">🎤 唱过 ${singCnt} 次</span>`
    : '';

  return `
    <button type="button" class="${classes.join(' ')}" role="option" aria-selected="${isSelected ? 'true' : 'false'}" data-song-id="${s.song_id}">
      <div class="song-row-main">
        <div class="song-row-title-line">
          <span class="song-row-title">${esc(s.display_song_name || s.song_name)}</span>
          ${singBadge}
          ${hasSc ? '<span class="song-row-sc-mark" title="含特制手写 SC 谱面">✦ SC</span>' : ''}
          ${fav ? '<span class="song-row-fav" title="中意收藏">♥</span>' : ''}
        </div>
        <div class="song-row-sub">${langChip}<span>${esc(metaParts.join(' · '))}</span></div>
      </div>
      <div class="song-row-badges">${badges.join('')}</div>
    </button>
  `;
}

function renderSongList({ resetVisible = true } = {}) {
  updateHallTabCounts();
  computeFilteredSongs();
  if (resetVisible) state.visibleCount = PAGE_SIZE;

  const r = state.rejected;
  els.filterSummary.innerHTML =
    `主站 <strong>${state.totalSongs}</strong> 首 → 合规 <strong>${state.eligibleSongs.length}</strong> 首 · 当前匹配 <strong>${state.filteredSongs.length}</strong> 首` +
    `（共 <strong>${state.manifest.charts.length}</strong> 张官方谱面）`;

  if (!state.filteredSongs.length) {
    els.songList.innerHTML = '<div class="list-empty">没有符合当前筛选条件的曲目，试试切换分类、模式或清空搜索词。</div>';
    els.listProgressText.textContent = '0 / 0';
    els.loadMoreSongsBtn.hidden = true;
    return;
  }

  const slice = state.filteredSongs.slice(0, state.visibleCount);
  els.songList.innerHTML = slice.map(buildSongRowHtml).join('');
  updateListFooter();
  if (IS_MOBILE_PLATFORM) {
    syncMobileWheelPadding();
    if (resetVisible && state.filteredSongs.length > 0) {
      const stillInList = state.filteredSongs.some((s) => Number(s.song_id) === Number(state.selectedSongId));
      if (!stillInList) {
        if (els.hallListPane) els.hallListPane.scrollTop = 0;
        void selectSong(state.filteredSongs[0].song_id, { deferAsync: false, centerInWheel: true, scrollBehavior: 'auto' });
      }
    }
  }
}

function appendMoreSongs() {
  if (state.visibleCount >= state.filteredSongs.length) return;
  const prev = state.visibleCount;
  const next = Math.min(state.filteredSongs.length, prev + PAGE_SIZE);
  const chunk = state.filteredSongs.slice(prev, next).map(buildSongRowHtml).join('');
  els.songList.insertAdjacentHTML('beforeend', chunk);
  state.visibleCount = next;
  updateListFooter();
}

function updateListFooter() {
  const shown = Math.min(state.visibleCount, state.filteredSongs.length);
  const total = state.filteredSongs.length;
  els.listProgressText.textContent = `已显示 ${shown} / ${total} 首`;
  els.loadMoreSongsBtn.hidden = shown >= total;
  if (shown < total) {
    els.loadMoreSongsBtn.textContent = `加载更多（剩余 ${total - shown} 首）`;
  }
}

function setupListIntersectionObserver() {
  if (state.listObserver) {
    state.listObserver.disconnect();
    state.listObserver = null;
  }
  if (typeof IntersectionObserver !== 'function') return;
  const root = IS_MOBILE_PLATFORM
    ? els.hallListPane
    : (window.innerWidth <= 980 ? null : els.hallListPane);
  state.listObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && state.view === 'select') {
        appendMoreSongs();
      }
    },
    { root, rootMargin: '160px 0px', threshold: 0.01 }
  );
  state.listObserver.observe(els.listSentinel);
}

/* ========== 右侧常驻舞台预览台 ========== */
function renderNpsSvg(chart) {
  if (!chart || !Array.isArray(chart.notes) || !chart.notes.length) {
    els.npsSvg.setAttribute('hidden', '');
    els.npsEmptyHint.hidden = false;
    els.npsEmptyHint.textContent = '当前谱面暂无音符';
    els.previewNpsSummary.textContent = 'avg 0.00 / peak 0.00';
    return;
  }
  const density = computeChartDensity(chart, 36);
  const bins = density.bins;
  const maxVal = Math.max(1, density.peakNps * 1.12);
  const w = 360;
  const h = 88;
  const padY = 8;
  const usableH = h - padY * 2;
  const stepX = w / Math.max(1, bins.length - 1);

  const pts = bins.map((v, i) => [i * stepX, h - padY - (v / maxVal) * usableH]);
  const linePath = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${w},${h} L0,${h} Z`;
  const peakIdx = bins.indexOf(density.peakNps);
  const [px, py] = pts[peakIdx >= 0 ? peakIdx : 0];

  els.npsSvg.innerHTML = `
    <defs>
      <linearGradient id="npsAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#7d9442" stop-opacity="0.46"/>
        <stop offset="68%" stop-color="#b6d164" stop-opacity="0.18"/>
        <stop offset="100%" stop-color="#f4f6e8" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <line x1="0" y1="${(h - padY - (density.avgNps / maxVal) * usableH).toFixed(1)}" x2="${w}" y2="${(h - padY - (density.avgNps / maxVal) * usableH).toFixed(1)}" stroke="rgba(196, 138, 28, 0.52)" stroke-dasharray="4 4" stroke-width="1.2"/>
    <path d="${areaPath}" fill="url(#npsAreaGrad)"/>
    <path d="${linePath}" fill="none" stroke="#5f722c" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.6" fill="#d47628" stroke="#ffffff" stroke-width="1.5"/>
  `;
  els.npsSvg.removeAttribute('hidden');
  els.npsEmptyHint.hidden = true;
  els.previewNpsSummary.textContent = `avg ${density.avgNps.toFixed(2)} / peak ${density.peakNps.toFixed(2)}`;
}

function renderRatioBar(counts) {
  const taps = Number(counts?.taps) || 0;
  const holds = Number(counts?.holds) || 0;
  const sides = Number(counts?.sides) || 0;
  const sideHolds = Number(counts?.sideHolds) || 0;
  const catches = Number(counts?.catches) || 0;
  const criticals = Number(counts?.criticals) || 0;
  const total = taps + holds + sides + sideHolds + catches + criticals;
  if (!total) {
    els.previewRatioWrap.hidden = true;
    return;
  }
  els.previewRatioWrap.hidden = false;
  els.ratioTap.style.width = `${(taps / total) * 100}%`;
  els.ratioHold.style.width = `${(holds / total) * 100}%`;
  els.ratioSide.style.width = `${(sides / total) * 100}%`;
  els.ratioSideHold.style.width = `${(sideHolds / total) * 100}%`;
  els.ratioCatch.style.width = `${(catches / total) * 100}%`;
  els.ratioCritical.style.width = `${(criticals / total) * 100}%`;

  const legend = [
    taps > 0 ? `<span style="color:var(--tap-blue)">Tap ${taps}</span>` : '',
    holds > 0 ? `<span style="color:var(--hold-color)">Hold ${holds}</span>` : '',
    sides > 0 ? `<span style="color:var(--side-color)">侧轨 ${sides}</span>` : '',
    sideHolds > 0 ? `<span style="color:#b87d14">飞翼长按 ${sideHolds}</span>` : '',
    catches > 0 ? `<span style="color:#0a8d62">滑键 ${catches}</span>` : '',
    criticals > 0 ? `<span style="color:#b85f04">重音 ${criticals}</span>` : '',
  ].filter(Boolean);
  els.ratioLegend.innerHTML = legend.join('');
}

const PREVIEW_RANK_CACHE_TTL_MS = 30000;

function formatGradeOrbClass(grade) {
  const g = String(grade || '').toUpperCase();
  if (g === 'S' || g === 'A' || g === 'B' || g === 'C') return `has-grade grade-${g}`;
  return '';
}

function renderBestScoreCard(song, opt) {
  const archiveName = djxslArchiveStore.getActiveArchiveName();
  const rec = opt ? getScoreForOption(song, opt) : getBestScoreForSong(song);

  els.previewArchiveTag.textContent = archiveName ? `存档：${archiveName}` : '未绑定存档';
  els.previewBindArchiveBtn.hidden = Boolean(archiveName);

  if (rec) {
    els.bestGradeOrb.textContent = rec.bestGrade || '—';
    els.bestGradeOrb.className = `score-grade-orb ${formatGradeOrbClass(rec.bestGrade)}`.trim();
    els.bestScoreNum.textContent = String(rec.bestScore || 0).padStart(7, '0');
    els.bestRateText.textContent = `RATE ${(Number(rec.bestRate) || 0).toFixed(2)}%`;
    els.bestPlayCount.textContent = `${rec.playCount || 0} 次`;
    if (rec.clearStatus === 'PERFECT PLAY') {
      els.bestLampBadge.textContent = 'PERFECT PLAY';
      els.bestLampBadge.className = 'lamp-badge lamp-pp';
    } else if (rec.clearStatus === 'MAX COMBO') {
      els.bestLampBadge.textContent = 'MAX COMBO';
      els.bestLampBadge.className = 'lamp-badge lamp-mc';
    } else if (rec.clearStatus === 'CLEAR') {
      els.bestLampBadge.textContent = 'CLEAR';
      els.bestLampBadge.className = 'lamp-badge lamp-clear';
    } else {
      els.bestLampBadge.textContent = '已游玩';
      els.bestLampBadge.className = 'lamp-badge lamp-none';
    }
  } else {
    els.bestGradeOrb.textContent = '—';
    els.bestGradeOrb.className = 'score-grade-orb';
    els.bestScoreNum.textContent = '0000000';
    els.bestRateText.textContent = 'RATE —';
    els.bestLampBadge.textContent = '未游玩';
    els.bestLampBadge.className = 'lamp-badge lamp-none';
    els.bestPlayCount.textContent = '0 次';
  }
}

function buildPreviewRankRowHtml(entry, { extra = false } = {}) {
  const rank = Number(entry.rank) || 0;
  const posCls = rank >= 1 && rank <= 3 ? `preview-lb-pos top-${rank}` : 'preview-lb-pos';
  const rowCls = ['preview-lb-row'];
  if (entry.isSelf) rowCls.push('is-self');
  if (extra) rowCls.push('is-self-extra');
  const lamp = formatLampShort(entry.clearStatus);
  const grade = String(entry.bestGrade || '').toUpperCase();
  const scoreStr = String(entry.bestScore || 0).padStart(7, '0');
  const rateStr = `${(Number(entry.bestRate) || 0).toFixed(2)}%`;
  return `
    <div class="${rowCls.join(' ')}" role="listitem">
      <span class="${posCls}">#${rank}</span>
      <div class="preview-lb-player">
        <span class="preview-lb-name" title="${esc(entry.archiveName)}">${esc(entry.archiveName)}</span>
        ${entry.isSelf ? '<span class="preview-lb-self-tag">我</span>' : ''}
      </div>
      <div class="preview-lb-badges">
        ${grade ? `<span class="grade-chip grade-${esc(grade)}">${esc(grade)}</span>` : ''}
        ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}
      </div>
      <div class="preview-lb-score">
        <strong>${scoreStr}</strong>
        <span>${rateStr}</span>
      </div>
    </div>`;
}

function applyPreviewRankData(data, localRec) {
  const total = Number(data?.total) || (Array.isArray(data?.entries) ? data.entries.length : 0);
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  const top5 = entries.slice(0, 5);
  const selfRank = Number(data?.selfRank) || 0;
  const selfEntry = data?.selfEntry || null;

  if (selfRank > 0) {
    els.previewSelfRankPill.classList.add('is-ranked');
    els.previewSelfRankValue.textContent = `#${selfRank}`;
    els.previewSelfRankSub.textContent = total > 0 ? `/ ${total} 人` : '已上榜';
  } else if (!data?.ok && !entries.length) {
    els.previewSelfRankPill.classList.remove('is-ranked');
    els.previewSelfRankValue.textContent = '离线';
    els.previewSelfRankSub.textContent = localRec ? '仅本地成绩' : '暂不可用';
  } else {
    els.previewSelfRankPill.classList.remove('is-ranked');
    els.previewSelfRankValue.textContent = '未上榜';
    els.previewSelfRankSub.textContent = localRec ? '待同步榜单' : (total > 0 ? `共 ${total} 人` : '虚位以待');
  }

  if (!data?.ok && !entries.length) {
    els.previewTop5Meta.textContent = '离线预览';
    els.previewTop5List.innerHTML = '<div class="preview-lb-empty">当前无法连接单曲排行（离线或本地预览环境），本地成绩已保留。</div>';
    return;
  }

  if (!top5.length) {
    els.previewTop5Meta.textContent = '0 人上榜';
    els.previewTop5List.innerHTML = '<div class="preview-lb-empty">暂无世界排行记录，来打下首个 #1 吧！</div>';
    return;
  }

  els.previewTop5Meta.textContent = total > 0 ? `共 ${total} 人` : `前 ${top5.length} 名`;
  const rowsHtml = top5.map((entry) => buildPreviewRankRowHtml(entry));
  if (selfRank > 5 && selfEntry) {
    rowsHtml.push(buildPreviewRankRowHtml({ ...selfEntry, rank: selfRank, isSelf: true }, { extra: true }));
  }
  els.previewTop5List.innerHTML = rowsHtml.join('');
}

async function renderPreviewLeaderboard(song, opt, { force = false } = {}) {
  const token = ++state.previewRankToken;
  const localRec = opt ? getScoreForOption(song, opt) : null;

  if (!opt || opt.kind !== 'builtin' || !opt.id) {
    els.previewOpenRankBtn.hidden = true;
    els.previewSelfRankPill.classList.remove('is-ranked');
    els.previewSelfRankValue.textContent = '—';
    els.previewSelfRankSub.textContent = opt?.kind === 'draft' ? '本地草稿' : '暂无谱面';
    els.previewTop5Meta.textContent = '不计入榜单';
    els.previewTop5List.innerHTML = opt?.kind === 'draft'
      ? '<div class="preview-lb-empty">本地草稿谱面不参与世界排行榜，切换官方谱面可查看 TOP 5。</div>'
      : '<div class="preview-lb-empty">选择官方谱面后显示 TOP 5 榜单与你的排名。</div>';
    return;
  }

  els.previewOpenRankBtn.hidden = false;
  const cacheKey = `${PLATFORM}:${opt.id}`;
  const cached = !force ? state.previewRankCache.get(cacheKey) : null;
  if (cached && (Date.now() - cached.fetchedAt) < PREVIEW_RANK_CACHE_TTL_MS) {
    applyPreviewRankData(cached.data, localRec);
    return;
  }

  els.previewSelfRankPill.classList.remove('is-ranked');
  els.previewSelfRankValue.textContent = '—';
  els.previewSelfRankSub.textContent = '加载中';
  els.previewTop5Meta.textContent = '获取中…';
  els.previewTop5List.innerHTML = '<div class="preview-lb-skeleton" aria-hidden="true"></div><div class="preview-lb-skeleton" aria-hidden="true"></div><div class="preview-lb-skeleton" aria-hidden="true"></div>';

  const data = await djxslArchiveStore.fetchSongLeaderboard(opt.id, { limit: 5 });
  if (token !== state.previewRankToken) return;
  if (data.ok) {
    state.previewRankCache.set(cacheKey, { data, fetchedAt: Date.now() });
  }
  applyPreviewRankData(data, localRec);
}

async function selectSong(
  songId,
  { preferredChartId = '', scrollIntoView = false, deferAsync = false, centerInWheel = false, scrollBehavior = 'smooth' } = {}
) {
  const song = state.songById.get(Number(songId));
  if (!song) return;
  const changedSong = Number(state.selectedSongId) !== Number(song.song_id);
  if (changedSong) stopPreviewAudio();

  state.selectedSongId = Number(song.song_id);

  els.songList.querySelectorAll('.song-row').forEach((row) => {
    const sel = Number(row.dataset.songId) === state.selectedSongId;
    row.classList.toggle('selected', sel);
    row.setAttribute('aria-selected', sel ? 'true' : 'false');
    if (sel && scrollIntoView && !IS_MOBILE_PLATFORM) {
      row.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : scrollBehavior });
    }
  });
  if (IS_MOBILE_PLATFORM && (centerInWheel || scrollIntoView)) {
    centerSongInMobileWheel(song.song_id, { behavior: scrollBehavior });
  }

  const options = getChartOptionsForSong(song);
  let chosen = null;
  if (preferredChartId) {
    chosen = options.find((o) => o.id === preferredChartId) || null;
  }
  if (!chosen && !changedSong && state.selectedOptionId) {
    chosen = options.find((o) => o.id === state.selectedOptionId) || null;
  }
  if (!chosen && state.activeModeFilter !== 'ALL') {
    chosen = options.find((o) => String(o.mode || '').toUpperCase() === state.activeModeFilter) || null;
  }
  if (!chosen && options.length) {
    chosen = options[0];
  }
  state.selectedOptionId = chosen?.id || '';

  els.previewSongTitle.textContent = song.display_song_name || song.song_name;
  els.previewSongArtist.textContent = `${song.artist || '歌手未填写'}${song.last_sing_at ? ` · 演唱 ${song.last_sing_at}` : ''}`;
  els.previewVinylLang.textContent = song.language || '歌曲';
  els.previewFavBadge.hidden = !isSongFav(song);
  els.previewAudioBtn.disabled = !song.audioUrl;

  const tagParts = String(song.type || '')
    .split(/[、,，/／|｜]/)
    .map((t) => t.trim())
    .filter(Boolean);
  const singCnt = Number(song.sing_count || song.singCount || 1);
  els.previewSongTags.innerHTML = [
    singCnt >= 2 ? `<span class="sing-count-badge${singCnt >= 4 ? ' is-high' : ''}">🎤 唱过 ${singCnt} 次</span>` : '',
    song.language ? `<span class="lang-badge ${getLangBadgeClass(song.language)}">${esc(song.language)}</span>` : '',
    ...tagParts.map((t) => `<span class="tag-pill">${esc(t)}</span>`),
    `<span class="tag-pill">约 ${formatTimeMs(song.estimatedDurationMs).slice(0, 5)}</span>`,
  ].filter(Boolean).join('');

  const hasBuiltin = options.some((o) => o.kind === 'builtin');
  const hasPlayableDraft = options.some((o) => o.kind === 'draft' && o.noteCount > 0);
  const hasAnyDraft = options.some((o) => o.kind === 'draft');
  if (hasBuiltin) {
    els.previewStatusBadge.textContent = '官方谱面可玩';
    els.previewStatusBadge.className = 'status-badge is-ready';
  } else if (hasPlayableDraft) {
    els.previewStatusBadge.textContent = '本地草稿可玩';
    els.previewStatusBadge.className = 'status-badge is-draft';
  } else if (hasAnyDraft) {
    els.previewStatusBadge.textContent = '空草稿（待编谱）';
    els.previewStatusBadge.className = 'status-badge';
  } else {
    els.previewStatusBadge.textContent = '尚未制谱';
    els.previewStatusBadge.className = 'status-badge';
  }

  els.previewHandcraftedBadge.hidden = !(chosen && chosen.handcrafted);

  const isChosenPlayable = Boolean(chosen && (chosen.kind === 'builtin' || chosen.noteCount > 0));
  els.previewPlayBtn.disabled = !isChosenPlayable;
  const editText = chosen ? '🛠️ 编辑谱面' : '🛠️ 新建谱面';
  els.previewEditBtn.textContent = editText;
  els.mobileEditChartBtn.textContent = editText;
  if (changedSong && (IS_MOBILE_PLATFORM || window.matchMedia?.('(max-height: 540px) and (orientation: landscape)')?.matches)) {
    try {
      els.hallPreviewPane.scrollTo({ top: 0, behavior: 'instant' });
    } catch {
      els.hallPreviewPane.scrollTop = 0;
    }
  }

  els.previewChartHint.textContent = options.length ? `${options.length} 个可用谱面` : '暂无谱面';
  if (options.length) {
    els.previewChartPills.innerHTML = options.map((opt) => {
      const isAct = opt.id === state.selectedOptionId;
      const cls = ['chart-pill'];
      if (opt.kind === 'draft') cls.push('is-draft');
      else cls.push(getDiffCssClass(opt.difficulty));
      if (isAct) cls.push('active');
      const star = opt.handcrafted ? '✦ ' : '';
      return `<button type="button" class="${cls.join(' ')}" data-opt-id="${esc(opt.id)}">${star}${esc(opt.label)}</button>`;
    }).join('');
  } else {
    els.previewChartPills.innerHTML = '<span class="chart-pill-empty">此曲尚未收录内置谱面或草稿，点击「新建谱面」开始创作。</span>';
  }

  if (chosen) {
    els.previewChartMetaRow.hidden = false;
    const constVal = Number(chosen.constant || chosen.level || 0);
    els.previewConstChip.textContent = `Lv.${chosen.level} · 定数 ${constVal.toFixed(1)}`;
    els.previewGeneratorChip.textContent = chosen.kind === 'draft'
      ? '本地编辑草稿'
      : formatGeneratorLabel(chosen.generator, chosen.handcrafted);
    if (chosen.chartComment) {
      els.previewChartComment.hidden = false;
      els.previewChartComment.textContent = `谱师寄语：${chosen.chartComment}`;
    } else {
      els.previewChartComment.hidden = true;
    }
  } else {
    els.previewChartMetaRow.hidden = true;
    els.previewChartComment.hidden = true;
  }

  renderBestScoreCard(song, chosen);
  if (deferAsync) {
    // 滑动高频帧仅更新同步 UI，并作废旧在途异步结果，停稳后统一补拉 TOP 5 与 NPS 曲线
    state.previewRankToken += 1;
    state.previewLoadToken += 1;
    updateAllRankedBoxes();
    if (!chosen) {
      els.previewVinylBpm.textContent = '--';
      els.statBpm.textContent = '—';
      els.statDuration.textContent = formatTimeMs(song.estimatedDurationMs).slice(0, 5);
      els.statNotes.textContent = '0';
      els.statLevel.textContent = '—';
      els.previewRatioWrap.hidden = true;
      els.npsSvg.setAttribute('hidden', '');
      els.npsEmptyHint.hidden = false;
      els.npsEmptyHint.textContent = '当前曲目暂无谱面，可在编辑器中快速新建';
      els.previewNpsSummary.textContent = '—';
      return;
    }
    const constDisplay = Number(chosen.constant || chosen.level || 0).toFixed(1);
    els.previewVinylBpm.textContent = String(Math.round(chosen.bpm));
    els.statBpm.textContent = Number(chosen.bpm).toFixed(1);
    els.statDuration.textContent = formatTimeMs(chosen.durationMs).slice(0, 5);
    els.statNotes.textContent = String(chosen.noteCount);
    els.statLevel.textContent = `Lv.${chosen.level} / ${constDisplay}`;
    renderRatioBar(chosen.counts);
    return;
  }

  lastHydratedSongId = Number(song.song_id);
  lastHydratedOptionId = chosen?.id || '';
  renderPreviewLeaderboard(song, chosen);
  updateAllRankedBoxes();

  if (!chosen) {
    els.previewVinylBpm.textContent = '--';
    els.statBpm.textContent = '—';
    els.statDuration.textContent = formatTimeMs(song.estimatedDurationMs).slice(0, 5);
    els.statNotes.textContent = '0';
    els.statLevel.textContent = '—';
    els.previewRatioWrap.hidden = true;
    els.npsSvg.setAttribute('hidden', '');
    els.npsEmptyHint.hidden = false;
    els.npsEmptyHint.textContent = '当前曲目暂无谱面，可在编辑器中快速新建';
    els.previewNpsSummary.textContent = '—';
    return;
  }

  const constDisplay = Number(chosen.constant || chosen.level || 0).toFixed(1);
  els.previewVinylBpm.textContent = String(Math.round(chosen.bpm));
  els.statBpm.textContent = Number(chosen.bpm).toFixed(1);
  els.statDuration.textContent = formatTimeMs(chosen.durationMs).slice(0, 5);
  els.statNotes.textContent = String(chosen.noteCount);
  els.statLevel.textContent = `Lv.${chosen.level} / ${constDisplay}`;
  renderRatioBar(chosen.counts);

  if (chosen.chart) {
    renderNpsSvg(chosen.chart);
    return;
  }

  const token = ++state.previewLoadToken;
  els.npsSvg.setAttribute('hidden', '');
  els.npsEmptyHint.hidden = false;
  els.npsEmptyHint.textContent = '正在加载谱面密度曲线…';
  els.previewNpsSummary.textContent = '加载中…';

  try {
    const loaded = await resolveChartFromOption(song, chosen);
    if (token !== state.previewLoadToken) return;
    if (loaded) {
      const cnt = countNoteTypes(loaded.notes);
      els.statBpm.textContent = Number(loaded.bpm).toFixed(1);
      els.statDuration.textContent = formatTimeMs(loaded.durationMs).slice(0, 5);
      els.statNotes.textContent = String(cnt.total);
      renderRatioBar(cnt);
      renderNpsSvg(loaded);
    }
  } catch (err) {
    if (token !== state.previewLoadToken) return;
    els.npsEmptyHint.textContent = `加载谱面失败：${err.message || err}`;
  }
}


  function bindEvents() {
  // 选曲大厅筛选与排序
  document.querySelectorAll('.hall-tab[data-tab]').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      // 手机端仅保留「中意收藏」按钮，再次点击切换回全部曲目
      if (IS_MOBILE_PLATFORM && tabBtn.dataset.tab === 'favorite') {
        state.activeTab = state.activeTab === 'favorite' ? 'all' : 'favorite';
      } else {
        state.activeTab = tabBtn.dataset.tab;
      }
      document.querySelectorAll('.hall-tab[data-tab]').forEach((b) => {
        const active = b.dataset.tab === state.activeTab;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      renderSongList({ resetVisible: true });
    });
  });

  els.modeFilterPills.addEventListener('click', (e) => {
    const chip = e.target.closest('.mode-chip[data-mode-filter]');
    if (!chip) return;
    state.activeModeFilter = chip.dataset.modeFilter;
    els.modeFilterPills.querySelectorAll('.mode-chip').forEach((c) => c.classList.toggle('active', c === chip));
    renderSongList({ resetVisible: true });
  });

  els.langPills.addEventListener('click', (e) => {
    const pill = e.target.closest('.lang-pill');
    if (!pill) return;
    state.activeLang = pill.dataset.lang || '';
    els.langPills.querySelectorAll('.lang-pill').forEach((p) => p.classList.toggle('active', p === pill));
    renderSongList({ resetVisible: true });
  });

  els.songSearchInput.addEventListener('input', () => {
    state.searchQuery = els.songSearchInput.value;
    renderSongList({ resetVisible: true });
  });
  els.songTagFilter.addEventListener('change', () => {
    state.activeTag = els.songTagFilter.value;
    renderSongList({ resetVisible: true });
  });
  els.songSortSelect.addEventListener('change', () => {
    state.sortBy = els.songSortSelect.value;
    renderSongList({ resetVisible: true });
  });

  els.randomSongBtn.addEventListener('click', () => {
    const list = state.filteredSongs.length ? state.filteredSongs : state.eligibleSongs;
    if (!list.length) return;
    const idx = Math.floor(Math.random() * list.length);
    const picked = list[idx];
    if (idx >= state.visibleCount) {
      state.visibleCount = Math.min(list.length, idx + 20);
      renderSongList({ resetVisible: false });
    }
    selectSong(picked.song_id, { scrollIntoView: true, centerInWheel: IS_MOBILE_PLATFORM });
    showToast(`🎲 已随机选中《${picked.display_song_name || picked.song_name}》`);
  });

  els.loadMoreSongsBtn.addEventListener('click', appendMoreSongs);

  els.songList.addEventListener('click', (e) => {
    const row = e.target.closest('.song-row[data-song-id]');
    if (!row) return;
    const clickedId = Number(row.dataset.songId);
    if (IS_MOBILE_PLATFORM) {
      selectSong(clickedId, { deferAsync: false, centerInWheel: true, scrollBehavior: 'smooth' });
    } else {
      selectSong(clickedId);
    }
  });

  // 手机端左侧曲目列表：滑动自动居中高亮并联动右侧 + 点击平滑居中（含 touchstart/pointerdown/wheel 抢占接管）
  function bindMobileWheelSync() {
    if (wheelAbortCtrl) {
      wheelAbortCtrl.abort();
      wheelAbortCtrl = null;
    }
    if (!IS_MOBILE_PLATFORM || !els.hallListPane) return;
    wheelAbortCtrl = new AbortController();
    const { signal } = wheelAbortCtrl;
    const pane = els.hallListPane;

    const releaseOnUserGesture = () => {
      if (programmaticTargetSongId !== null) clearProgrammaticScrollLock();
    };
    pane.addEventListener('touchstart', releaseOnUserGesture, { passive: true, signal });
    pane.addEventListener('pointerdown', releaseOnUserGesture, { passive: true, signal });
    pane.addEventListener('wheel', releaseOnUserGesture, { passive: true, signal });

    if ('onscrollsnapchanging' in HTMLElement.prototype) {
      pane.addEventListener('scrollsnapchanging', (event) => {
        if (state.view !== 'select' || programmaticTargetSongId !== null) return;
        const target = event?.snapTargetBlock;
        const sid = Number(target?.dataset?.songId);
        if (Number.isFinite(sid) && sid > 0 && sid !== Number(state.selectedSongId)) {
          void selectSong(sid, { deferAsync: true });
        }
      }, { passive: true, signal });
    }

    pane.addEventListener('scroll', () => {
      if (state.view !== 'select') return;
      if (programmaticTargetSongId === null && !wheelRafId) {
        wheelRafId = requestAnimationFrame(() => {
          wheelRafId = null;
          if (programmaticTargetSongId !== null) return;
          const centeredId = pickCenteredMobileSongId();
          if (Number.isFinite(centeredId) && centeredId > 0 && centeredId !== Number(state.selectedSongId)) {
            void selectSong(centeredId, { deferAsync: true });
          }
        });
      }
      if (wheelSettleTimer) clearTimeout(wheelSettleTimer);
      wheelSettleTimer = setTimeout(() => {
        wheelSettleTimer = null;
        settleMobileWheelSelection();
      }, 140);
    }, { passive: true, signal });

    pane.addEventListener('scrollend', () => {
      if (wheelSettleTimer) {
        clearTimeout(wheelSettleTimer);
        wheelSettleTimer = null;
      }
      settleMobileWheelSelection();
    }, { passive: true, signal });
  }
  bindMobileWheelSync();

  // 预览台
  els.previewChartPills.addEventListener('click', (e) => {
    const pill = e.target.closest('.chart-pill[data-opt-id]');
    if (!pill || !state.selectedSongId) return;
    state.selectedOptionId = pill.dataset.optId;
    selectSong(state.selectedSongId, { preferredChartId: state.selectedOptionId });
  });

  els.previewAudioBtn.addEventListener('click', () => {
    const song = state.songById.get(Number(state.selectedSongId));
    if (!song?.audioUrl) return;
    if (state.previewPlayingUrl === song.audioUrl) {
      stopPreviewAudio();
      return;
    }
    stopPreviewAudio();
    state.previewPlayingUrl = song.audioUrl;
    preloader.startPreview(song.audioUrl, {
      startRatio: 0.25,
      durationSec: 18,
      volume: 0.55,
      onStateChange: ({ playing, loading, error }) => {
        if (error) {
          state.previewPlayingUrl = '';
          els.previewVinyl.classList.remove('is-playing');
          els.previewAudioBtn.classList.remove('is-playing');
          els.previewAudioBtn.textContent = '🔊 试听片段';
          showToast(`试听失败：${error}`);
          return;
        }
        if (loading) {
          els.previewAudioBtn.classList.add('is-playing');
          els.previewAudioBtn.textContent = '⏳ 缓冲中…';
          return;
        }
        if (playing) {
          if (state.previewPlayingUrl !== song.audioUrl) return;
          els.previewVinyl.classList.add('is-playing');
          els.previewAudioBtn.classList.add('is-playing');
          els.previewAudioBtn.textContent = '⏹ 停止试听';
        } else {
          state.previewPlayingUrl = '';
          els.previewVinyl.classList.remove('is-playing');
          els.previewAudioBtn.classList.remove('is-playing');
          els.previewAudioBtn.textContent = '🔊 试听片段';
        }
      },
    });
  });

  els.previewPlayBtn.addEventListener('click', () => openSelectedSongIn('play', { autoPlay: true }));
  els.previewEditBtn.addEventListener('click', () => openSelectedSongIn('editor'));
  els.mobileEditChartBtn.addEventListener('click', () => openSelectedSongIn('editor'));
  els.mobilePreviewScrollCue.addEventListener('click', () => {
    els.deckDetailsFold.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  els.previewOpenRankBtn.addEventListener('click', () => {
    if (!state.selectedOptionId) return;
    state.rankSelectedChartId = state.selectedOptionId;
    state.activeRankTab = 'chart';
    document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((b) => {
      const act = b.dataset.rankTab === 'chart';
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    switchView('rank');
  });

  }

  function destroy() {
    clearProgrammaticScrollLock();
    if (wheelRafId) {
      cancelAnimationFrame(wheelRafId);
      wheelRafId = null;
    }
    if (wheelSettleTimer) {
      clearTimeout(wheelSettleTimer);
      wheelSettleTimer = null;
    }
    if (wheelAbortCtrl) {
      wheelAbortCtrl.abort();
      wheelAbortCtrl = null;
    }
    if (state.listObserver) {
      state.listObserver.disconnect();
      state.listObserver = null;
    }
  }

  return {
    stopPreviewAudio,
    aggregateLangsAndTags,
    songMatchesModeFilter,
    updateHallTabCounts,
    computeFilteredSongs,
    buildSongRowHtml,
    renderSongList,
    appendMoreSongs,
    updateListFooter,
    setupListIntersectionObserver,
    syncMobileWheelPadding,
    centerSongInMobileWheel,
    renderNpsSvg,
    renderRatioBar,
    renderBestScoreCard,
    renderPreviewLeaderboard,
    selectSong,
    bindEvents,
    destroy,
  };
}
