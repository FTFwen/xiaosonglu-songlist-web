// djxsl/js/ui/play-view.js
// DJ.xsl 游玩视图控制器（横屏门禁、暂停遮罩、MV 漂浮歌词、语音彩蛋提示、预缓存进度与结算卡）

import { countNoteTypes, createEmptyChart, formatTimeMs } from '#core/chart-schema';
import { DEFAULT_MODE, DEFAULT_SETTINGS, IS_MOBILE_PLATFORM } from '#core/app-store';
import { getDanTier } from '#core/dan-rating';
import { clampNum, formatBytesMB, formatModSummary } from '#core/utils';

export function createPlayView(ctx) {
  const { state, els, archiveStore: djxslArchiveStore, engine, editor, lyricsSync, voiceEaster, catalog, showToast, getActions } = ctx;
  const {
    getPreloadedBufferFor,
    getChartOptionsForSong,
    isChartOfficialMeta,
    resolveChartFromOption,
  } = catalog;
  const switchView = (...args) => getActions().switchView(...args);
  const setupListIntersectionObserver = (...args) => getActions().setupListIntersectionObserver(...args);
  const updateAllRankedBoxes = (...args) => getActions().updateAllRankedBoxes(...args);
  const stopPreviewAudio = (...args) => getActions().stopPreviewAudio(...args);
  const openArchiveDialog = (...args) => getActions().openArchiveDialog(...args);
  const openPlaySettingsDialog = (...args) => getActions().openPlaySettingsDialog(...args);
  const openSongInEditorById = (...args) => getActions().openSongInEditorById(...args);
  const syncEditorInputs = (...args) => getActions().syncEditorInputs(...args);
  const updateEditorRestoreBtn = (...args) => getActions().updateEditorRestoreBtn(...args);
  const applySettingsToEngineAndUi = (...args) => getActions().applySettingsToEngineAndUi(...args);
  const saveSettings = (...args) => getActions().saveSettings(...args);
  const refreshAfterArchiveChange = (...args) => getActions().refreshAfterArchiveChange(...args);

function showVoiceCaption(text) {
  const el = els.voiceEasterToast;
  if (!el || !text) return;
  el.textContent = `♪ 小松绿：${text}`;
  el.hidden = false;
  el.classList.add('show');
  clearTimeout(showVoiceCaption._timer);
  showVoiceCaption._timer = setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => {
      if (!el.classList.contains('show')) el.hidden = true;
    }, 240);
  }, 3200);
}


  let lastPcMvLyricSig = '';
  function updatePcMvLyrics(lineInfo) {
  const adj = Number(lyricsSync.userAdjustSec) || 0;
  if (els.pcLyricOffsetLabel) {
    els.pcLyricOffsetLabel.textContent = `${adj >= 0 ? '+' : ''}${adj.toFixed(1)}s`;
  }
  if (!els.pcMvLyricsLayer || IS_MOBILE_PLATFORM) return;

  const enabled = Boolean(state.settings.lyricsSync);
  if (!enabled) {
    els.pcMvLyricsLayer.hidden = true;
    els.pcMvLyricsLayer.classList.add('is-empty');
    lastPcMvLyricSig = '';
    return;
  }
  els.pcMvLyricsLayer.hidden = false;

  const status = lineInfo?.status || lyricsSync.status;
  let mainText = '';
  let subText = '';
  if (status === 'ready' && lineInfo) {
    if (lineInfo.currentText) {
      mainText = lineInfo.currentText;
      subText = lineInfo.nextText || '';
    } else if ((lineInfo.isIntro || lineInfo.isInterlude) && lineInfo.nextText) {
      subText = lineInfo.nextText;
    }
  }

  const sig = `${mainText}\u0000${subText}`;
  if (sig === lastPcMvLyricSig) return;
  lastPcMvLyricSig = sig;

  const hasText = Boolean(mainText || subText);
  els.pcMvLyricsLayer.classList.toggle('is-empty', !hasText);
  if (els.pcLyricCurrent) els.pcLyricCurrent.textContent = mainText;
  if (els.pcLyricNext) els.pcLyricNext.textContent = subText;

  if (hasText && !engine.reducedMotion) {
    els.pcMvLyricsLayer.classList.remove('is-entering');
    void els.pcMvLyricsLayer.offsetWidth;
    els.pcMvLyricsLayer.classList.add('is-entering');
  } else {
    els.pcMvLyricsLayer.classList.remove('is-entering');
  }
}

async function loadLyricsForChart(chart) {
  if (!chart?.songId) {
    lyricsSync.reset();
    updatePcMvLyrics({ status: 'empty' });
    return;
  }
  lyricsSync.resetUserAdjust();
  updatePcMvLyrics({ status: 'loading' });
  await lyricsSync.loadForSong({ songId: chart.songId });
  const info = lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0));
  engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: info });
  updatePcMvLyrics(info);
}

function maybeShowPcTutorial() {
  if (IS_MOBILE_PLATFORM || state.settings.pcTutorialSeen) return;
  if (!els.pcTutorialDialog || els.pcTutorialDialog.open) return;
  try {
    els.pcTutorialDialog.showModal();
  } catch {
    els.pcTutorialDialog.setAttribute('open', '');
  }
}


function isMobilePortraitLocked() {
  if (!IS_MOBILE_PLATFORM) return false;
  return window.innerWidth <= window.innerHeight;
}

function updateLandscapeGate() {
  if (!els.mobilePortraitGate) return;
  const locked = isMobilePortraitLocked();
  if (locked) {
    els.mobilePortraitGate.hidden = false;
    document.body.classList.add('is-portrait-locked');
    stopPreviewAudio();
    if (engine.running && !engine.paused) {
      engine.togglePause();
    }
  } else {
    const wasLocked = document.body.classList.contains('is-portrait-locked');
    els.mobilePortraitGate.hidden = true;
    document.body.classList.remove('is-portrait-locked');
    if (wasLocked) {
      engine.renderFrame();
      requestAnimationFrame(() => engine.renderFrame());
      setupListIntersectionObserver();
    }
  }
}

function updatePcPauseOverlay(show) {
  if (IS_MOBILE_PLATFORM || !els.pcPauseOverlay) return;
  if (show) {
    const { score, rate, grade } = engine.computeMetrics();
    const cur = formatTimeMs(Math.max(0, engine.currentSongMs)).slice(0, 5);
    const total = formatTimeMs(engine.chart?.durationMs || 0).slice(0, 5);
    els.pcPauseMeta.textContent = `${state.activeChart?.displaySongName || ''} · ${cur} / ${total} · ${String(score).padStart(7, '0')} (${rate.toFixed(2)}% · ${grade})`;
    els.pcPauseOverlay.hidden = false;
  } else {
    els.pcPauseOverlay.hidden = true;
  }
}

function syncActiveHeader() {
  const c = state.activeChart;
  if (!c) {
    els.activeSongPill.textContent = '未选择谱面';
    els.startSongTitle.textContent = '未选择曲目';
    els.startSongMeta.textContent = '请先在选曲大厅选择可打歌曲目';
    els.pcHudSong.textContent = '未选择曲目';
    els.pcHudMeta.textContent = '—';
    return;
  }
  const constStr = Number(c.constant) > 0 ? ` · 定数 ${Number(c.constant).toFixed(1)}` : '';
  els.activeSongPill.textContent = `${c.displaySongName} · ${c.mode} ${c.difficulty}`;
  els.startSongTitle.textContent = c.displaySongName;
  const cnt = countNoteTypes(c.notes);
  els.startSongMeta.textContent =
    `${c.artist || '未知歌手'} · ${c.mode} ${c.difficulty} Lv.${c.level}${constStr} · BPM ${c.bpm} · ${cnt.total} 物量`;
  els.pcHudSong.textContent = c.displaySongName;
  els.pcHudMeta.textContent = `${c.mode} ${c.difficulty} Lv.${c.level}${constStr} · BPM ${c.bpm}`;
  if (els.mobileHudSong) {
    els.mobileHudSong.textContent = c.displaySongName;
    els.mobileHudMeta.textContent = `${c.mode} ${c.difficulty} Lv.${c.level}${constStr}`;
  }
}

function updatePreloadUi(info) {
  if (!info) return;
  els.preloadBox.hidden = false;
  els.preloadBox.classList.remove('is-ready', 'is-error');
  els.preloadErrorText.hidden = true;
  els.btnRetryPreload.hidden = true;

  const pct = Math.max(0, Math.min(100, Math.round(Number(info.percent) || 0)));
  els.preloadFill.style.width = `${pct}%`;
  els.preloadProgressBar.setAttribute('aria-valuenow', String(pct));

  if (info.phase === 'downloading') {
    els.preloadPhaseText.textContent = '正在全曲预缓存音频…';
    if (info.totalBytes > 0) {
      els.preloadMetaText.textContent = `${pct}% · ${formatBytesMB(info.loadedBytes)} / ${formatBytesMB(info.totalBytes)}`;
    } else {
      els.preloadMetaText.textContent = `${pct}% · ${formatBytesMB(info.loadedBytes)}`;
    }
  } else if (info.phase === 'decoding') {
    els.preloadPhaseText.textContent = '音频解码中，即将进入倒计时…';
    els.preloadMetaText.textContent = `${pct}%`;
  } else if (info.phase === 'ready') {
    els.preloadBox.classList.add('is-ready');
    els.preloadPhaseText.textContent = info.cached ? '已全曲缓存（秒开）' : '预缓存完成，准备开局！';
    els.preloadMetaText.textContent = '100%';
  } else if (info.phase === 'error') {
    els.preloadBox.classList.add('is-error');
    els.preloadPhaseText.textContent = '音频预缓存失败';
    els.preloadMetaText.textContent = '已中止开局';
    els.preloadErrorText.hidden = false;
    els.preloadErrorText.textContent = info.message || '网络异常或音频文件不可用，请重试。';
    els.btnRetryPreload.hidden = false;
    els.btnStartGame.disabled = false;
  }
}

let _playReqSeq = 0;
async function runPlayWithPreload(chart, fromMs = 0, { isOfficial = null } = {}) {
  if (!chart) return;
  const reqSeq = ++_playReqSeq;
  if (isMobilePortraitLocked()) {
    updateLandscapeGate();
    showToast('请先将手机横屏后再开始游玩');
    return;
  }
  state.activeChart = chart;
  state.activeChartIsOfficial = isOfficial === null ? isChartOfficialMeta(chart) : Boolean(isOfficial);
  state.lastPlayFromMs = fromMs;
  syncActiveHeader();
  updateAllRankedBoxes();
  switchView('play');

  els.playResultOverlay.hidden = true;
  els.playStartOverlay.hidden = false;
  els.preloadBox.hidden = false;
  els.preloadBox.classList.remove('is-ready', 'is-error');
  els.preloadErrorText.hidden = true;
  els.btnRetryPreload.hidden = true;
  els.btnStartGame.disabled = true;
  els.preloadPhaseText.textContent = '准备全曲预缓存…';
  els.preloadMetaText.textContent = '0%';
  els.preloadFill.style.width = '0%';

  engine.setChart(chart, getPreloadedBufferFor(chart));
  engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: null });
  void loadLyricsForChart(chart);
  const started = await engine.start(fromMs);
  if (reqSeq !== _playReqSeq) return;
  els.btnStartGame.disabled = false;
  if (started) {
    els.playStartOverlay.hidden = true;
  }
}

function requestStartPlay(chart, fromMs = 0, { skipPromptCheck = false, isOfficial = null } = {}) {
  if (!chart) return;
  if (isMobilePortraitLocked()) {
    updateLandscapeGate();
    showToast('请先将手机横屏后再开始游玩');
    return;
  }
  state.activeChart = chart;
  state.activeChartIsOfficial = isOfficial === null ? isChartOfficialMeta(chart) : Boolean(isOfficial);
  syncActiveHeader();
  updateAllRankedBoxes();

  if (!skipPromptCheck && !djxslArchiveStore.hasActiveArchive() && !state.skipArchivePrompt) {
    state.pendingPlayAction = () => runPlayWithPreload(chart, fromMs, { isOfficial: state.activeChartIsOfficial });
    openArchiveDialog({ fromPlay: true });
    return;
  }
  runPlayWithPreload(chart, fromMs, { isOfficial: state.activeChartIsOfficial });
}

async function openSelectedSongIn(targetView, { autoPlay = false, preferredChartId = '' } = {}) {
  const song = state.songById.get(Number(state.selectedSongId));
  if (!song) return;
  const options = getChartOptionsForSong(song);
  const opt =
    (preferredChartId && options.find((o) => o.id === preferredChartId)) ||
    options.find((o) => o.id === state.selectedOptionId) ||
    options[0] ||
    null;

  let chart = null;
  if (opt) {
    try {
      chart = await resolveChartFromOption(song, opt);
    } catch (err) {
      showToast(`谱面加载失败：${err.message || err}`);
      return;
    }
  } else if (targetView === 'editor') {
    chart = createEmptyChart(song, { mode: DEFAULT_MODE, bpm: 128 });
  } else {
    showToast('此曲暂无可用谱面，请先在编辑器创建谱面');
    return;
  }

  if (targetView === 'play' && (!chart || !Array.isArray(chart.notes) || chart.notes.length === 0)) {
    showToast('当前谱面暂无音符，请先在编辑器添加音符');
    return;
  }

  const isOfficial = Boolean(opt && opt.kind === 'builtin');
  state.activeChart = chart;
  state.activeChartOption = opt;
  state.activeChartIsOfficial = isOfficial;
  syncActiveHeader();
  syncEditorInputs(chart);
  updateEditorRestoreBtn(song);
  updateAllRankedBoxes();

  if (targetView === 'editor') {
    switchView('editor');
    await editor.setChart(chart);
  } else if (autoPlay) {
    requestStartPlay(chart, 0, { isOfficial });
  } else {
    switchView('play');
    els.playResultOverlay.hidden = true;
    els.playStartOverlay.hidden = false;
    els.preloadBox.hidden = true;
    els.btnRetryPreload.hidden = true;
    els.btnStartGame.disabled = false;
    engine.setChart(chart, getPreloadedBufferFor(chart));
    void loadLyricsForChart(chart);
    maybeShowPcTutorial();
  }
}

/* ========== 结算与段位排位结算卡 ========== */
function renderResultDanCard(saved) {
  const card = els.resultDanCard;
  const dan = saved?.danUpdate;
  if (!dan) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  card.classList.remove('is-up', 'is-down');
  els.resDanEvent.hidden = true;
  els.resDanEvent.classList.remove('is-demoted');

  const tier = dan.nextTier || saved?.profile?.danTier || getDanTier(saved?.profile?.danRp || 0);
  const rp = Number(dan.nextRp ?? saved?.profile?.danRp ?? 0);
  els.resDanDot.style.background = tier.color;
  els.resDanTitle.textContent = tier.title;
  els.resDanRpValue.textContent = `${rp} RP`;
  els.resDanProgressFill.style.width = `${Math.round((tier.progress || 0) * 100)}%`;
  els.resDanNextText.textContent = tier.nextTitle
    ? `距 ${tier.nextTitle} 还需 ${Math.max(0, tier.nextMinRp - rp)} RP`
    : '已达最高段位！';

  if (dan.applied) {
    const d = Number(dan.deltaRp) || 0;
    if (d > 0) {
      card.classList.add('is-up');
      els.resDanDelta.textContent = `+${d} RP`;
    } else if (d < 0) {
      card.classList.add('is-down');
      els.resDanDelta.textContent = `${d} RP`;
    } else {
      els.resDanDelta.textContent = '±0 RP';
    }
    if (dan.promoted) {
      els.resDanEvent.hidden = false;
      els.resDanEvent.textContent = 'PROMOTED!';
    } else if (dan.demoted) {
      els.resDanEvent.hidden = false;
      els.resDanEvent.classList.add('is-demoted');
      els.resDanEvent.textContent = 'DEMOTED';
    }
  } else {
    els.resDanDelta.textContent = '不计分';
  }

  const notes = [];
  if (dan.label) notes.push(dan.label);
  if (saved.leaderboardSynced) {
    const rankParts = [];
    if (saved.worldRank) rankParts.push(`世界段位第 ${saved.worldRank} 名`);
    if (saved.chartRank) rankParts.push(`本曲榜第 ${saved.chartRank} 名`);
    if (rankParts.length) notes.push(rankParts.join(' · '));
  }
  els.resDanNote.textContent = notes.join(' ｜ ');
}

async function handlePlayFinish(res) {
  els.resultSongTitle.textContent = res.songTitle || '演奏结束';
  els.resultStatusLabel.textContent = res.status;
  els.resultGrade.textContent = res.grade;
  els.resScore.textContent = String(res.score).padStart(7, '0');
  els.resRate.textContent = `${res.rate.toFixed(2)}%`;
  els.resMaxCombo.textContent = String(res.maxCombo);
  const isMobileResult = res.platform === 'mobile' || res.mode === 'M8';
  const judgeRows = isMobileResult
    ? [
      ['PERFECT', res.counts.j100 || 0, 'judge-lbl-perfect'],
      ['GREAT', (res.counts.j90 || 0) + (res.counts.j80 || 0), 'judge-lbl-great'],
      ['GOOD', (res.counts.j70 || 0) + (res.counts.j50 || 0) + (res.counts.j1 || 0), 'judge-lbl-good'],
      ['BAD', res.counts.brk || 0, 'judge-lbl-bad'],
    ]
    : [
      ['MAX 100%', res.counts.j100 || 0, 'judge-lbl-max'],
      ['PERFECT 90%', res.counts.j90 || 0, 'judge-lbl-perfect'],
      ['GREAT 80%', res.counts.j80 || 0, 'judge-lbl-great'],
      ['GREAT 70%', res.counts.j70 || 0, 'judge-lbl-great'],
      ['GOOD 50%', res.counts.j50 || 0, 'judge-lbl-good'],
      ['GOOD 1%', res.counts.j1 || 0, 'judge-lbl-good'],
      ['BAD', res.counts.brk || 0, 'judge-lbl-bad'],
      ['SIDE MISS', res.counts.sideMiss || 0, 'judge-lbl-side'],
    ];
  els.resJudgeGrid.innerHTML = judgeRows
    .map(([k, v, cls]) => `<div><span class="${cls}">${k}</span><span>${v}</span></div>`)
    .join('');

  els.resultNewRecordBadge.hidden = true;
  els.resultSyncBadge.hidden = true;
  els.resultSyncBadge.className = 'sync-status-badge';
  const modText = formatModSummary(res.modifiers || state.settings.modifiers);
  if (els.resultModBadge) {
    els.resultModBadge.hidden = !modText;
    els.resultModBadge.textContent = modText ? `MOD: ${modText}` : '';
  }
  els.resultDanCard.hidden = true;
  const allowOfficialBoard = state.activeChartIsOfficial && !res.isAutoPlay && !res.isRandomMod;
  state.lastFinishedChartId = allowOfficialBoard ? String(state.activeChart?.id || '') : '';
  els.btnResultToChartRank.hidden = !state.lastFinishedChartId;
  els.playResultOverlay.hidden = false;

  if (state.settings.voiceEaster) {
    const vEv = res.status === 'PERFECT PLAY' ? 'perfect' : res.status === 'MAX COMBO' ? 'combo' : 'clear';
    void voiceEaster.trigger(vEv, { volume: Math.max(0.35, state.settings.hitVolume / 100), onCaption: showVoiceCaption });
  }

  if (res.isAutoPlay) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = '演示模式（AutoPlay）· 不保存成绩与段位';
    return;
  }

  if (!res.isFullPlay) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = '片段试玩 · 不计入正式成绩与段位';
    return;
  }

  try {
    const isCommunity = Boolean(state.activeChart?.isCommunity || state.activeChartOption?.kind === 'community' || state.activeChartOption?.kind === 'community-mine');
    const saved = await djxslArchiveStore.recordPlayResult(state.activeChart, res, {
      rankedEnabled: state.settings.rankedEnabled && !res.isRandomMod && !isCommunity,
      isOfficialChart: allowOfficialBoard && !isCommunity,
    });
    if (saved.isNewRecord) {
      els.resultNewRecordBadge.hidden = false;
      if (state.settings.voiceEaster) {
        void voiceEaster.trigger('record', { volume: Math.max(0.4, state.settings.hitVolume / 100), onCaption: showVoiceCaption });
      }
    }
    els.resultSyncBadge.hidden = false;
    if (res.isRandomMod) {
      els.resultSyncBadge.textContent = '随机排轨（Random）· 仅本地记录，不计段位与榜单';
    } else if (isCommunity) {
      els.resultSyncBadge.textContent = '社区自制谱 · 已记录娱乐成绩，不计段位';
    } else if (saved.synced) {
      els.resultSyncBadge.textContent = `已同步至云端存档「${saved.archiveName}」`;
      els.resultSyncBadge.classList.add('is-synced');
    } else if (saved.offline) {
      els.resultSyncBadge.textContent = '离线模式 · 成绩与段位已暂存本地';
      els.resultSyncBadge.classList.add('is-offline');
    } else if (saved.reason === 'no_active_archive') {
      els.resultSyncBadge.textContent = '未绑定存档 · 仅保存本地临时记录';
    }
    renderResultDanCard(saved);
    refreshAfterArchiveChange();
  } catch (err) {
    els.resultSyncBadge.hidden = false;
    els.resultSyncBadge.textContent = `记录保存异常：${err.message || err}`;
    els.resultSyncBadge.classList.add('is-offline');
  }
}

  function bindEvents() {
  // 游玩视图控制
  els.btnStartGame.addEventListener('click', () => {
    if (!state.activeChart) return;
    requestStartPlay(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnRetryPreload.addEventListener('click', () => {
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, state.lastPlayFromMs || 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnStartEdit.addEventListener('click', () => {
    if (state.activeChart) openSongInEditorById(state.activeChart.songId);
  });
  els.btnStartToSelect.addEventListener('click', () => switchView('select'));
  els.btnRetryGame.addEventListener('click', () => {
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnResultToChartRank.addEventListener('click', () => {
    if (state.lastFinishedChartId) {
      state.rankSelectedChartId = state.lastFinishedChartId;
      state.activeRankTab = 'chart';
      document.querySelectorAll('.hall-tab[data-rank-tab]').forEach((b) => {
        const act = b.dataset.rankTab === 'chart';
        b.classList.toggle('active', act);
        b.setAttribute('aria-selected', act ? 'true' : 'false');
      });
    }
    switchView('rank');
  });
  els.btnResultToEditor.addEventListener('click', () => {
    if (state.activeChart) openSongInEditorById(state.activeChart.songId);
  });
  els.btnResultToSelect.addEventListener('click', () => switchView('select'));
  els.btnPauseGame.addEventListener('click', () => engine.togglePause());
  els.btnRestartGame.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnOpenPlaySettings.addEventListener('click', openPlaySettingsDialog);
  els.btnStartSettings.addEventListener('click', openPlaySettingsDialog);
  els.btnPcResume.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    if (engine.running && engine.paused) engine.togglePause();
  });
  els.btnPcPauseSettings.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    openPlaySettingsDialog();
  });
  els.btnPcPauseRestart.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    if (state.activeChart) runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnPcPauseExit.addEventListener('click', () => {
    updatePcPauseOverlay(false);
    switchView('select');
  });

  // 手机悬浮暂停抽屉、开局前设置与横屏引导
  const bindSpeedInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.speed = clampNum(inputEl.value, 1.2, 12.0, DEFAULT_SETTINGS.speed);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  const bindTiltInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.perspectiveTilt = clampNum(inputEl.value, 0, 52, DEFAULT_SETTINGS.perspectiveTilt);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  const bindOffsetInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.offset = clampNum(inputEl.value, -200, 200, DEFAULT_SETTINGS.offset);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };

  bindSpeedInput(els.mobileSpeedRange);
  bindSpeedInput(els.startSpeedRange);
  bindTiltInput(els.mobileTiltRange);
  bindTiltInput(els.startTiltRange);
  bindOffsetInput(els.mobileOffsetRange);
  bindOffsetInput(els.startOffsetRange);

  if (els.mobilePauseBtn) {
    els.mobilePauseBtn.addEventListener('click', () => {
      if (engine.running && !engine.paused) engine.togglePause();
      applySettingsToEngineAndUi();
      els.mobilePauseSheet.hidden = false;
    });
    els.mobileResumeBtn.addEventListener('click', () => {
      els.mobilePauseSheet.hidden = true;
      if (engine.running && engine.paused) engine.togglePause();
    });
    els.mobileRestartBtn.addEventListener('click', () => {
      els.mobilePauseSheet.hidden = true;
      if (state.activeChart) runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
    });
    els.mobileExitToSelectBtn.addEventListener('click', () => {
      els.mobilePauseSheet.hidden = true;
      switchView('select');
    });
  }
  if (els.btnEnterLandscape) {
    els.btnEnterLandscape.addEventListener('click', async () => {
      try {
        await document.documentElement.requestFullscreen?.();
        await screen.orientation?.lock?.('landscape');
      } catch {}
      updateLandscapeGate();
      if (isMobilePortraitLocked() && els.portraitGateTip) {
        els.portraitGateTip.textContent = '未能自动旋转，请先关闭系统竖屏/旋转锁定，然后手动横握手机即可自动解锁。';
      }
    });
  }

  }

  return {
    showVoiceCaption,
    updatePcMvLyrics,
    loadLyricsForChart,
    maybeShowPcTutorial,
    isMobilePortraitLocked,
    updateLandscapeGate,
    updatePcPauseOverlay,
    syncActiveHeader,
    updatePreloadUi,
    runPlayWithPreload,
    requestStartPlay,
    openSelectedSongIn,
    renderResultDanCard,
    handlePlayFinish,
    bindEvents,
  };
}
