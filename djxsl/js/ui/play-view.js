// djxsl/js/ui/play-view.js
// DJ.xsl 游玩视图控制器（横屏门禁、暂停遮罩、MV 漂浮歌词、语音彩蛋提示、预缓存进度与结算卡）

import { countNoteTypes, createEmptyChart, formatTimeMs } from '#core/chart-schema';
import { DEFAULT_MODE, DEFAULT_SETTINGS, IS_MOBILE_PLATFORM } from '#core/app-store';
import { clampNum, esc, formatBytesMB, formatDiffShort } from '#core/utils';
import {
  buildResultShareText,
  buildResultShareUrl,
  compactJudgeSummary,
} from '#core/share-link';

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

let _captionHideTimer = null;
let _captionFinalTimer = null;
let _finishSeq = 0;
let _lastSharePayload = null;
let _shareResetTimer = null;

function cancelPendingFinishAudio() {
  _finishSeq += 1;
  voiceEaster?.stop?.();
  clearTimeout(_captionHideTimer);
  clearTimeout(_captionFinalTimer);
  _captionHideTimer = null;
  _captionFinalTimer = null;
  if (els.voiceEasterToast) {
    els.voiceEasterToast.classList.remove('show');
    els.voiceEasterToast.hidden = true;
  }
}

function showVoiceCaption(text) {
  const el = els.voiceEasterToast;
  if (!el || !text) return;
  el.textContent = `♪ 小松绿：${text}`;
  el.hidden = false;
  el.classList.add('show');
  clearTimeout(_captionHideTimer);
  clearTimeout(_captionFinalTimer);
  _captionHideTimer = setTimeout(() => {
    el.classList.remove('show');
    _captionFinalTimer = setTimeout(() => {
      if (!el.classList.contains('show')) el.hidden = true;
    }, 240);
  }, 3200);
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function renderStartShareChallenge(challenge, matchedChart) {
  const el = els.startShareChallenge;
  if (!el) return;
  if (!challenge) {
    el.hidden = true;
    el.innerHTML = '';
    return;
  }
  const sharer = challenge.sharerName ? `${esc(challenge.sharerName)} 的` : '好友';
  const scoreStr = String(challenge.score || 0).padStart(7, '0');
  const rateStr = `${(Number(challenge.rate) || 0).toFixed(2)}%`;
  const origDiffTag = formatDiffShort(challenge.mode || '4B', challenge.difficulty, challenge.level || matchedChart?.level || 1);
  const crossPlatform = Boolean(
    challenge.mode && matchedChart?.mode && String(challenge.mode).toUpperCase() !== String(matchedChart.mode).toUpperCase()
  );
  const matchedTag = matchedChart
    ? formatDiffShort(matchedChart.mode, matchedChart.difficulty, matchedChart.level)
    : '';
  const adaptNote = crossPlatform && matchedTag
    ? ` · 跨端已自动匹配本端：<strong>${esc(matchedTag)}</strong>`
    : '';
  const judgeText = (() => {
    const parts = Array.isArray(challenge.judgeParts) ? challenge.judgeParts : [];
    if (!parts.length) return '';
    const labels = parts.length === 4 ? ['PERF', 'GREAT', 'GOOD', 'BAD'] : ['MAX', 'PERF', 'GREAT', 'GOOD', 'BAD'];
    return parts.map((v, i) => `${labels[i] || ''} ${v}`.trim()).filter(Boolean).join(' / ');
  })();

  el.innerHTML = `
    <div class="ssc-head">
      <span class="ssc-pill">挑战战绩</span>
      <span>${sharer} <strong>${esc(challenge.grade)}</strong>（${esc(challenge.status)}）· ${esc(scoreStr)} · ${esc(rateStr)} · ${challenge.maxCombo} 连击</span>
    </div>
    <div class="ssc-sub">原谱 ${esc(origDiffTag)}${judgeText ? ` ｜ ${esc(judgeText)}` : ''}${adaptNote}</div>
  `;
  el.hidden = false;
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
  cancelPendingFinishAudio();
  renderStartShareChallenge(null, null);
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

async function openSelectedSongIn(targetView, { autoPlay = false, preferredChartId = '', sharedChallenge = null } = {}) {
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
    cancelPendingFinishAudio();
    switchView('play');
    els.playResultOverlay.hidden = true;
    els.playStartOverlay.hidden = false;
    els.preloadBox.hidden = true;
    els.btnRetryPreload.hidden = true;
    els.btnStartGame.disabled = false;
    engine.setChart(chart, getPreloadedBufferFor(chart));
    renderStartShareChallenge(sharedChallenge, chart);
    void loadLyricsForChart(chart);
    maybeShowPcTutorial();
  }
}

/* ========== 精简结算卡片与一键分享 ========== */
async function handlePlayFinish(res) {
  const seq = ++_finishSeq;
  els.resultSongTitle.textContent = res.songTitle || '演奏结束';
  if (els.resultChartMeta) {
    const diffStr = formatDiffShort(res.mode, res.difficulty, res.level);
    els.resultChartMeta.textContent = `${diffStr} · ${res.status || 'CLEAR'}`;
  }
  els.resultGrade.textContent = res.grade;
  els.resScore.textContent = String(res.score).padStart(7, '0');
  els.resRate.textContent = `${res.rate.toFixed(2)}%`;
  els.resMaxCombo.textContent = String(res.maxCombo);

  const judgeRows = compactJudgeSummary(res);
  els.resJudgeGrid.dataset.cols = String(judgeRows.length);
  els.resJudgeGrid.innerHTML = judgeRows
    .map((row) => `<div class="rjg-cell"><span class="${esc(row.cls)}">${esc(row.short)}</span><b>${row.count}</b></div>`)
    .join('');

  els.resultNewRecordBadge.hidden = true;
  if (els.resultDanMiniBadge) {
    els.resultDanMiniBadge.hidden = true;
    els.resultDanMiniBadge.className = 'result-dan-mini';
    els.resultDanMiniBadge.textContent = '';
  }
  if (els.btnShareResult) {
    clearTimeout(_shareResetTimer);
    els.btnShareResult.textContent = '📤 分享成绩';
    els.btnShareResult.classList.remove('is-copied');
  }

  _lastSharePayload = {
    res,
    songId: state.activeChart?.songId || 0,
    chartId: state.activeChart?.id || '',
    isOfficial: Boolean(state.activeChartIsOfficial),
  };

  els.playResultOverlay.hidden = false;

  // 全结算流程仅触发 1 次语音彩蛋（彻底消除 recordPlayResult 返回后的二次触发）
  if (state.settings.voiceEaster) {
    const vEv = res.status === 'PERFECT PLAY' ? 'perfect' : res.status === 'MAX COMBO' ? 'combo' : 'clear';
    void voiceEaster.trigger(vEv, { volume: Math.max(0.35, state.settings.hitVolume / 100), onCaption: showVoiceCaption });
  }

  if (res.isAutoPlay || !res.isFullPlay) {
    return;
  }

  try {
    const isCommunity = Boolean(
      state.activeChart?.isCommunity
      || state.activeChartOption?.kind === 'community'
      || state.activeChartOption?.kind === 'community-mine'
    );
    const saved = await djxslArchiveStore.recordPlayResult(state.activeChart, res, {
      rankedEnabled: state.settings.rankedEnabled && !res.isRandomMod && !isCommunity,
      isOfficialChart: state.activeChartIsOfficial && !res.isRandomMod && !isCommunity,
    });
    if (seq !== _finishSeq || state.view !== 'play' || els.playResultOverlay.hidden) {
      refreshAfterArchiveChange();
      return;
    }
    if (saved.isNewRecord) {
      els.resultNewRecordBadge.hidden = false;
    }
    const deltaRp = Number(saved?.danUpdate?.deltaRp) || 0;
    if (els.resultDanMiniBadge && saved?.danUpdate?.applied && deltaRp !== 0) {
      els.resultDanMiniBadge.hidden = false;
      els.resultDanMiniBadge.textContent = deltaRp > 0 ? `+${deltaRp} RP` : `${deltaRp} RP`;
      els.resultDanMiniBadge.classList.add(deltaRp > 0 ? 'is-up' : 'is-down');
    }
    refreshAfterArchiveChange();
  } catch (err) {
    if (seq === _finishSeq) {
      showToast(`记录保存异常：${err.message || err}`);
    }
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
    cancelPendingFinishAudio();
    if (!state.activeChart) return;
    runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
  });
  els.btnShareResult?.addEventListener('click', async () => {
    if (!_lastSharePayload) return;
    const archiveName = djxslArchiveStore.getActiveArchiveName?.() || '';
    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    const shareUrl = buildResultShareUrl(_lastSharePayload.res, {
      baseUrl,
      songId: _lastSharePayload.songId,
      chartId: _lastSharePayload.chartId,
      isOfficial: _lastSharePayload.isOfficial,
      archiveName,
    });
    const shareText = buildResultShareText(_lastSharePayload.res, shareUrl, { archiveName });
    const copied = await copyTextToClipboard(shareText);
    if (copied) {
      els.btnShareResult.textContent = '✓ 已复制，去 QQ 群粘贴';
      els.btnShareResult.classList.add('is-copied');
      clearTimeout(_shareResetTimer);
      _shareResetTimer = setTimeout(() => {
        if (els.btnShareResult) {
          els.btnShareResult.textContent = '📤 分享成绩';
          els.btnShareResult.classList.remove('is-copied');
        }
      }, 1800);
      showToast('已复制成绩与直达链接，发到 QQ 群点开即可同难度开打！');
    } else {
      showToast(`请手动复制：${shareUrl}`);
    }
  });
  els.btnResultToSelect.addEventListener('click', () => {
    cancelPendingFinishAudio();
    switchView('select');
  });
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
    cancelPendingFinishAudio,
    handlePlayFinish,
    bindEvents,
  };
}
