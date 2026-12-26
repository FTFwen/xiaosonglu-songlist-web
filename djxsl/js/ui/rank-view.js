// djxsl/js/ui/rank-view.js
// DJ.xsl 排行与段位生涯视图控制器

import { computeB20SkillSummary, getDanTier, recommendChallengeCharts } from '#core/dan-rating';
import {
  esc,
  formatDiffShort,
  formatLampShort,
  formatRelativeDate,
  getDiffCssClass,
} from '#core/utils';

export function createRankView(ctx) {
  const { state, els, archiveStore: djxslArchiveStore, catalog, getActions } = ctx;
  const { getCurrentDanProfile } = catalog;
  const switchView = (...args) => getActions().switchView(...args);
  const renderSongList = (...args) => getActions().renderSongList(...args);
  const selectSong = (...args) => getActions().selectSong(...args);

function populateRankChartSelect() {
  const charts = state.manifest.charts;
  els.rankChartSelect.innerHTML = charts.map((c) => {
    const name = c.displaySongName || c.songName;
    const star = c.handcrafted ? '✦ ' : '';
    return `<option value="${esc(c.id)}">${star}${esc(name)} · ${esc(formatDiffShort(c.mode, c.difficulty, c.level))}</option>`;
  }).join('');
  if (!state.rankSelectedChartId && charts.length) {
    state.rankSelectedChartId = String(charts[0].id || '');
  }
  if (state.rankSelectedChartId) {
    els.rankChartSelect.value = state.rankSelectedChartId;
  }
}

function renderDanCareerCard() {
  const profile = getCurrentDanProfile();
  const tier = profile.danTier || getDanTier(profile.danRp);
  const archiveName = djxslArchiveStore.getActiveArchiveName();
  const allScores = djxslArchiveStore.getAllScores();
  const b20 = computeB20SkillSummary(allScores, state.manifest.charts);

  els.careerDanDot.style.background = tier.color;
  els.careerDanGroup.textContent = tier.group.split(' ')[0];
  els.careerDanTitle.textContent = tier.title;
  els.careerDanRp.textContent = `${profile.danRp} RP`;
  els.careerArchiveTag.textContent = archiveName ? `存档：${archiveName}` : '未绑定存档（仅本地）';
  els.careerDanProgressFill.style.width = `${Math.round((tier.progress || 0) * 100)}%`;
  els.careerNextTierText.textContent = tier.nextTitle
    ? `距下一阶「${tier.nextTitle}」还需 ${Math.max(0, tier.nextMinRp - profile.danRp)} RP`
    : '已登顶最高段位「皆传 · 枼绿神域」';
  els.careerMinLevelText.textContent = `当前段位最低计分等级：Lv.${tier.minLevel}+`;

  const rankedPlays = Number(profile.rankedPlays) || 0;
  const rankedWins = Number(profile.rankedWins) || 0;
  const winRate = rankedPlays > 0 ? `${Math.round((rankedWins / rankedPlays) * 100)}%` : '—';
  els.careerPeakRp.textContent = String(profile.peakDanRp || profile.danRp || 0);
  els.careerRankedRecord.textContent = `${rankedPlays} / ${winRate}`;
  els.careerTotalPlays.textContent = String(profile.totalPlayCount || 0);
  els.careerB20Avg.textContent = b20.b20Avg.toFixed(2);
  els.careerB20Sub.textContent = `B20 总和 ${b20.b20Sum.toFixed(2)} · 均准度 ${b20.avgRate.toFixed(2)}% · 点击推荐直达选曲`;

  const recs = recommendChallengeCharts(profile.danRp, state.manifest.charts, allScores, 4);
  if (!recs.length) {
    els.rankRecommendList.innerHTML = '<div class="rank-empty" style="padding:12px;">暂无推荐谱面</div>';
    return;
  }
  els.rankRecommendList.innerHTML = recs.map((c) => `
    <button type="button" class="rec-chart-card" data-rec-song-id="${c.songId}" data-rec-chart-id="${esc(c.id)}">
      <div class="rec-chart-title">${c.handcrafted ? '✦ ' : ''}${esc(c.displaySongName || c.songName)}</div>
      <div class="rec-chart-meta">
        <span class="diff-chip ${getDiffCssClass(c.difficulty)}">${esc(formatDiffShort(c.mode, c.difficulty, c.level))}</span>
        <span>定数 ${Number(c.constant || c.level || 0).toFixed(1)}</span>
      </div>
      <div class="rec-chart-reason">${esc(c.reasonTag || '冲段推荐')}${c.eligibility?.effectiveTargetRate ? ` · 目标 ${c.eligibility.effectiveTargetRate.toFixed(1)}%` : ''}</div>
    </button>
  `).join('');
}

function updateRankToolbarVisibility() {
  const t = state.activeRankTab;
  els.rankChartSelect.hidden = t !== 'chart';
  els.rankScoreModeFilter.hidden = t !== 'personalScore';
  els.rankScoreDiffFilter.hidden = t !== 'personalScore';
  els.rankScoreSortSelect.hidden = t !== 'personalScore';
}

function renderRankNumCell(rank) {
  const cls = rank <= 3 ? `rank-num top-${rank}` : 'rank-num';
  return `<td class="${cls}">#${rank}</td>`;
}

async function renderRankBoard() {
  updateRankToolbarVisibility();
  const tab = state.activeRankTab;
  const token = ++state.rankFetchToken;
  els.rankSelfBanner.hidden = true;

  if (tab === 'world') {
    els.rankTableContainer.innerHTML = '<div class="rank-empty">正在加载世界段位排行榜…</div>';
    const data = await djxslArchiveStore.fetchWorldDanLeaderboard({ limit: 100 });
    if (token !== state.rankFetchToken) return;
    if (data.selfRank && data.selfEntry) {
      els.rankSelfBanner.hidden = false;
      els.rankSelfBanner.innerHTML =
        `<span>我的世界排名：<strong>#${data.selfRank}</strong> / ${data.total}</span>` +
        `<span class="rank-mono">${esc(data.selfEntry.danTitle)} · ${data.selfEntry.danRp} RP（峰值 ${data.selfEntry.peakDanRp || data.selfEntry.danRp}）</span>`;
    }
    if (!data.ok && !data.entries.length) {
      els.rankTableContainer.innerHTML = `<div class="rank-empty">暂时无法连接世界段位榜（${esc(data.error || '离线模式')}），本地段位分已正常保存。</div>`;
      return;
    }
    if (!data.entries.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">世界段位榜暂无记录，完成一局排位来抢占 #1 吧！</div>';
      return;
    }
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>存档名</th><th>段位</th><th>当前 RP</th><th>峰值 RP</th><th>排位局数</th><th>通关谱面</th><th>均准度</th></tr>
        </thead>
        <tbody>
          ${data.entries.map((e) => {
            const tier = getDanTier(e.danRp);
            return `
              <tr class="${e.isSelf ? 'is-self' : ''}">
                ${renderRankNumCell(e.rank)}
                <td><strong>${esc(e.archiveName)}</strong>${e.isSelf ? '<span class="rank-self-tag">我</span>' : ''}</td>
                <td><span style="display:inline-flex;align-items:center;gap:5px;"><span class="dan-dot" style="background:${tier.color}"></span>${esc(e.danTitle || tier.title)}</span></td>
                <td class="rank-mono">${e.danRp}</td>
                <td class="rank-mono" style="color:var(--text-muted)">${e.peakDanRp ?? e.danRp}</td>
                <td class="rank-mono">${e.rankedPlays ?? 0}</td>
                <td class="rank-mono">${e.clearedCharts ?? 0}</td>
                <td class="rank-mono">${(Number(e.avgRate) || 0).toFixed(2)}%</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
    return;
  }

  if (tab === 'chart') {
    const chartId = state.rankSelectedChartId || state.manifest.charts[0]?.id || '';
    state.rankSelectedChartId = chartId;
    if (chartId) els.rankChartSelect.value = chartId;
    els.rankTableContainer.innerHTML = '<div class="rank-empty">正在加载单曲世界排行榜…</div>';
    const data = await djxslArchiveStore.fetchSongLeaderboard(chartId, { limit: 50 });
    if (token !== state.rankFetchToken) return;
    if (data.selfRank || data.selfRecord) {
      els.rankSelfBanner.hidden = false;
      const parts = [];
      if (data.selfRank) parts.push(`本曲世界排名：<strong>#${data.selfRank}</strong> / ${data.total}`);
      if (data.selfRecord) {
        parts.push(`我的本地最佳：<strong>${String(data.selfRecord.bestScore || 0).padStart(7, '0')}</strong>（${(Number(data.selfRecord.bestRate) || 0).toFixed(2)}% · ${esc(data.selfRecord.bestGrade || '—')}）`);
      }
      els.rankSelfBanner.innerHTML = parts.join('<span>·</span>');
    }
    if (!data.ok && !data.entries.length) {
      els.rankTableContainer.innerHTML = `<div class="rank-empty">暂时无法连接单曲排行（${esc(data.error || '离线模式')}）。</div>`;
      return;
    }
    if (!data.entries.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">该谱面暂无世界排行记录，来打下首个记录吧！</div>';
      return;
    }
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>存档名</th><th>最高分</th><th>得分率</th><th>评级 / 灯号</th><th>段位</th><th>更新时间</th></tr>
        </thead>
        <tbody>
          ${data.entries.map((e) => {
            const lamp = formatLampShort(e.clearStatus);
            const tier = getDanTier(e.danRp || 0);
            return `
              <tr class="${e.isSelf ? 'is-self' : ''}">
                ${renderRankNumCell(e.rank)}
                <td><strong>${esc(e.archiveName)}</strong>${e.isSelf ? '<span class="rank-self-tag">我</span>' : ''}</td>
                <td class="rank-mono">${String(e.bestScore || 0).padStart(7, '0')}</td>
                <td class="rank-mono">${(Number(e.bestRate) || 0).toFixed(2)}%</td>
                <td>${e.bestGrade ? `<span class="grade-chip grade-${esc(e.bestGrade)}">${esc(e.bestGrade)}</span>` : '—'} ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}</td>
                <td><span style="display:inline-flex;align-items:center;gap:5px;"><span class="dan-dot" style="background:${tier.color}"></span>${esc(e.danTitle || tier.title)}</span></td>
                <td style="color:var(--text-muted);font-size:11.5px;">${esc(formatRelativeDate(e.updatedAt))}</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
    return;
  }

  if (tab === 'personalScore') {
    const rows = djxslArchiveStore.getPersonalScoreRanking({
      mode: state.rankScoreMode,
      difficulty: state.rankScoreDiff,
      sortBy: state.rankScoreSort,
    });
    if (!rows.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">当前筛选条件下暂无个人游玩成绩。</div>';
      return;
    }
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>曲名</th><th>模式 / 难度</th><th>最高分</th><th>得分率</th><th>评级 / 灯号</th><th>潜力值</th><th>次数</th></tr>
        </thead>
        <tbody>
          ${rows.map((r, i) => {
            const lamp = formatLampShort(r.clearStatus);
            return `
              <tr>
                ${renderRankNumCell(i + 1)}
                <td><strong>${esc(r.songName || r.songKey)}</strong></td>
                <td><span class="diff-chip ${getDiffCssClass(r.difficulty)}">${esc(formatDiffShort(r.mode, r.difficulty, r.level))}</span></td>
                <td class="rank-mono">${String(r.bestScore || 0).padStart(7, '0')}</td>
                <td class="rank-mono">${(Number(r.bestRate) || 0).toFixed(2)}%</td>
                <td>${r.bestGrade ? `<span class="grade-chip grade-${esc(r.bestGrade)}">${esc(r.bestGrade)}</span>` : '—'} ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}</td>
                <td class="rank-mono" style="color:var(--primary-dark)">${(Number(r.potential) || 0).toFixed(2)}</td>
                <td class="rank-mono">${r.playCount || 0}</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
    return;
  }

  if (tab === 'personalCount') {
    const rows = djxslArchiveStore.getPersonalPlayCountRanking();
    if (!rows.length) {
      els.rankTableContainer.innerHTML = '<div class="rank-empty">还没有打歌记录，快去选曲大厅游玩一首吧！</div>';
      return;
    }
    const maxCnt = Math.max(1, rows[0].totalPlayCount || 1);
    els.rankTableContainer.innerHTML = `
      <table class="rank-table">
        <thead>
          <tr><th>排名</th><th>曲名</th><th>累计次数</th><th>游玩难度数</th><th>最高分 / 准度</th><th>评级 / 灯号</th><th>最近游玩</th></tr>
        </thead>
        <tbody>
          ${rows.map((r, i) => {
            const lamp = formatLampShort(r.clearStatus);
            const pct = Math.max(6, Math.round(((r.totalPlayCount || 0) / maxCnt) * 100));
            return `
              <tr>
                ${renderRankNumCell(i + 1)}
                <td><strong>${esc(r.songName || r.songKey)}</strong></td>
                <td>
                  <div class="rank-count-bar-wrap">
                    <span class="rank-mono">${r.totalPlayCount || 0} 次</span>
                    <div class="rank-count-bar"><div class="rank-count-fill" style="width:${pct}%"></div></div>
                  </div>
                </td>
                <td class="rank-mono">${r.chartCount || 0} 张</td>
                <td class="rank-mono">${String(r.bestScore || 0).padStart(7, '0')} · ${(Number(r.bestRate) || 0).toFixed(2)}%</td>
                <td>${r.bestGrade ? `<span class="grade-chip grade-${esc(r.bestGrade)}">${esc(r.bestGrade)}</span>` : '—'} ${lamp ? `<span class="lamp-mini ${lamp.cls}">${lamp.text}</span>` : ''}</td>
                <td style="color:var(--text-muted);font-size:11.5px;">${esc(formatRelativeDate(r.lastPlayedAt))}</td>
              </tr>`;
          }).join('')}
        </tbody>
      </table>
    `;
  }
}

function renderRankView() {
  renderDanCareerCard();
  renderRankBoard();
}


  function bindEvents() {
  // 排行与段位视图事件
  document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.activeRankTab = btn.dataset.rankTab;
      document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((b) => {
        const act = b === btn;
        b.classList.toggle('active', act);
        b.setAttribute('aria-selected', act ? 'true' : 'false');
      });
      renderRankBoard();
    });
  });
  els.rankChartSelect.addEventListener('change', () => {
    state.rankSelectedChartId = els.rankChartSelect.value;
    renderRankBoard();
  });
  els.rankScoreModeFilter.addEventListener('change', () => {
    state.rankScoreMode = els.rankScoreModeFilter.value;
    renderRankBoard();
  });
  els.rankScoreDiffFilter.addEventListener('change', () => {
    state.rankScoreDiff = els.rankScoreDiffFilter.value;
    renderRankBoard();
  });
  els.rankScoreSortSelect.addEventListener('change', () => {
    state.rankScoreSort = els.rankScoreSortSelect.value;
    renderRankBoard();
  });
  els.rankRefreshBtn.addEventListener('click', () => renderRankView());

  els.rankRecommendList.addEventListener('click', (e) => {
    const card = e.target.closest('.rec-chart-card[data-rec-song-id]');
    if (!card) return;
    const songId = Number(card.dataset.recSongId);
    const chartId = card.dataset.recChartId || '';
    state.activeTab = 'all';
    state.activeModeFilter = 'ALL';
    state.activeLang = '';
    state.activeTag = '';
    state.searchQuery = '';
    els.songSearchInput.value = '';
    els.songTagFilter.value = '';
    els.modeFilterPills.querySelectorAll('.mode-chip').forEach((c) => c.classList.toggle('active', c.dataset.modeFilter === 'ALL'));
    document.querySelectorAll('.hall-tab[data-tab]').forEach((b) => {
      const act = b.dataset.tab === 'all';
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
    switchView('select');
    renderSongList({ resetVisible: true });
    const idx = state.filteredSongs.findIndex((s) => Number(s.song_id) === songId);
    if (idx >= state.visibleCount) {
      state.visibleCount = Math.min(state.filteredSongs.length, idx + 20);
      renderSongList({ resetVisible: false });
    }
    selectSong(songId, { preferredChartId: chartId, scrollIntoView: true });
  });

  }

  return {
    populateRankChartSelect,
    renderDanCareerCard,
    updateRankToolbarVisibility,
    renderRankNumCell,
    renderRankBoard,
    renderRankView,
    bindEvents,
  };
}
