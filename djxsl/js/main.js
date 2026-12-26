// djxsl/js/main.js
// DJ.xsl 轻量装配入口：初始化共享服务、实例化引擎与 6 大 UI 视图控制器并协调视图切换与引导流程。
// 所有领域逻辑已拆至 ./core/*，引擎渲染已拆至 ./engine/*，视图控制器已拆至 ./ui/*。

import {
  formatTimeMs,
  loadChartManifest,
  loadMainCatalogAndFilter,
} from '#core/chart-schema';
import { AudioPreloader, OffsetCalibrator } from '#core/audio-preloader';
import { DJMaxGameEngine } from '#engine/game-engine';
import { ChartEditor, formatEditorStats } from '#editor/chart-editor';
import { LyricsSyncController } from '#core/lyrics-sync';
import { VoiceEasterController } from '#core/voice-easter';
import { TrainerViewController } from '#trainer/trainer-view';
import { DJXSLArchiveStore, FAV_CURRENT_KEY, FAVORITES_KEY } from '#core/archive-store';
import {
  COMMUNITY_API_URL,
  DEFAULT_MODE,
  DEFAULT_SETTINGS,
  IS_MOBILE_PLATFORM,
  PLATFORM,
  STORAGE_DRAFT_PREFIX,
  createAppState,
  createEventBus,
  loadSettings,
} from '#core/app-store';
import { createSongCatalogService } from '#core/song-catalog-service';
import { parseShareLinkParams, pickOptionForSharedLink } from '#core/share-link';
import { clampNum, setupDialogLightDismissFallback, showToast as showToastOnEl } from '#core/utils';
import { bindDomRefs } from '#ui/dom-refs';
import { createSelectHallView } from '#ui/select-hall-view';
import { createPlayView } from '#ui/play-view';
import { createSettingsDialogController } from '#ui/settings-dialog';
import { createRankView } from '#ui/rank-view';
import { createThemeStudioView } from '#ui/theme-studio-view';
import { createEditorView } from '#ui/editor-view';

// 绑定当前平台专属存档存储实例，严格隔离 PC 与手机成绩/段位/排行榜
const djxslArchiveStore = new DJXSLArchiveStore({ platform: PLATFORM });
const state = createAppState();
const bus = createEventBus();
const els = {};
const preloader = new AudioPreloader({ maxEntries: 8 });
const calibrator = new OffsetCalibrator({ bpm: 120, countInBeats: 4, sampleBeats: 8 });
const lyricsSync = new LyricsSyncController();
const voiceEaster = new VoiceEasterController();

const showToast = (msg) => showToastOnEl(els.statusToast, msg);

const catalog = createSongCatalogService({
  state,
  archiveStore: djxslArchiveStore,
  preloader,
  storageDraftPrefix: STORAGE_DRAFT_PREFIX,
  defaultMode: DEFAULT_MODE,
  communityApiUrl: COMMUNITY_API_URL,
});

// 延迟绑定跨视图动作表，彻底消除视图模块之间的循环 import
const actions = {};
const getActions = () => actions;

const engine = new DJMaxGameEngine({
  canvas: null,
  audioElement: null,
  preloader,
  onHud: (hud) => {
    if (els.hudSection) els.hudSection.textContent = hud.section;
    if (state.settings.lyricsSync && Number.isFinite(hud.songMs)) {
      const lineInfo = lyricsSync.getActiveLine(hud.songMs);
      engine.setLyricsState({ show: true, line: lineInfo });
      playView.updatePcMvLyrics(lineInfo);
    } else {
      engine.setLyricsState({ show: false });
      playView.updatePcMvLyrics(null);
    }
    if (els.cnt100) els.cnt100.textContent = String(hud.counts.j100);
    if (els.cnt90) els.cnt90.textContent = String(hud.counts.j90);
    if (els.cnt80) els.cnt80.textContent = String(hud.counts.j80);
    if (els.cnt70) els.cnt70.textContent = String(hud.counts.j70);
    if (els.cnt50) els.cnt50.textContent = String(hud.counts.j50);
    if (els.cnt1) els.cnt1.textContent = String(hud.counts.j1);
    if (els.cntBreak) els.cntBreak.textContent = String(hud.counts.brk);
    if (els.cntSideMiss) els.cntSideMiss.textContent = String(hud.counts.sideMiss);
    if (IS_MOBILE_PLATFORM && els.mobilePlayHud) {
      els.mobileHudScore.textContent = String(hud.score).padStart(7, '0');
      els.mobileHudRate.textContent = `${hud.rate.toFixed(2)}%`;
      els.mobileHudCombo.textContent = `${hud.combo} CMB`;
      els.mobileHudFeverMult.textContent = `${hud.feverMult}X`;
      els.mobileHudFeverFill.style.width = `${Math.round(hud.feverGauge)}%`;
    }
  },
  onPauseChange: (isPaused) => {
    if (IS_MOBILE_PLATFORM) return;
    if (isPaused) {
      if (!els.playSettingsDialog?.open && !els.offsetCalibDialog?.open) {
        playView.updatePcPauseOverlay(true);
      }
    } else {
      playView.updatePcPauseOverlay(false);
    }
  },
  onRestartRequest: () => {
    playView.updatePcPauseOverlay(false);
    if (state.activeChart) {
      playView.runPlayWithPreload(state.activeChart, 0, { isOfficial: state.activeChartIsOfficial });
    }
  },
  onLoadProgress: (info) => playView.updatePreloadUi(info),
  onFinish: (res) => playView.handlePlayFinish(res),
  onStatus: showToast,
});

const editor = new ChartEditor({
  canvas: null,
  preloader,
  onChartChange: (chart) => {
    state.activeChart = chart;
    playView.syncActiveHeader();
    els.editorStatsLabel.textContent = formatEditorStats(chart);
  },
  onTimeUpdate: (cur, total) => {
    els.editorTimeLabel.textContent = `${formatTimeMs(cur)} / ${formatTimeMs(total)}`;
  },
  onStatus: showToast,
});

const trainerView = new TrainerViewController({
  platform: PLATFORM,
  getSettings: () => state.settings,
  onStatus: (msg) => showToast(msg),
  onTiltChange: (deg) => {
    state.settings.perspectiveTilt = clampNum(deg, 0, 52, DEFAULT_SETTINGS.perspectiveTilt);
    settingsCtrl.applySettingsToEngineAndUi();
    settingsCtrl.saveSettings();
  },
});

const sharedCtx = {
  state,
  els,
  bus,
  archiveStore: djxslArchiveStore,
  preloader,
  calibrator,
  lyricsSync,
  voiceEaster,
  catalog,
  engine,
  editor,
  trainerView,
  showToast,
  getActions,
};

const selectHallView = createSelectHallView(sharedCtx);
const playView = createPlayView(sharedCtx);
const settingsCtrl = createSettingsDialogController(sharedCtx);
const rankView = createRankView(sharedCtx);
const themeStudioView = createThemeStudioView(sharedCtx);
const editorView = createEditorView(sharedCtx);

function refreshAfterArchiveChange() {
  state.previewRankCache.clear();
  settingsCtrl.updateArchiveStatusUi();
  selectHallView.renderSongList({ resetVisible: false });
  if (state.selectedSongId) selectHallView.selectSong(state.selectedSongId);
  bus.emit('archive:changed');
}

function switchView(name) {
  state.view = name;
  document.body.dataset.view = name;
  document.body.classList.toggle('in-play-view', name === 'play');
  const mobTrainerBtn = document.getElementById('trainerMobOpenDrawerBtn');
  if (mobTrainerBtn) {
    mobTrainerBtn.hidden = !(IS_MOBILE_PLATFORM && name === 'trainer');
  }
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === name);
  });
  document.querySelectorAll('.view-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `view-${name}`);
  });
  if (els.mobilePlayHud) {
    els.mobilePlayHud.hidden = !(IS_MOBILE_PLATFORM && name === 'play');
  }
  if (els.mobilePauseSheet) {
    els.mobilePauseSheet.hidden = true;
  }
  playView.updatePcPauseOverlay(false);
  playView.cancelPendingFinishAudio();
  if (name !== 'trainer') trainerView.deactivate();
  if (name === 'play') {
    themeStudioView.stopThemePreviewLoop();
    selectHallView.stopPreviewAudio();
    editor.stop();
    engine.renderFrame();
  } else if (name === 'editor') {
    themeStudioView.stopThemePreviewLoop();
    selectHallView.stopPreviewAudio();
    engine.stop();
    editor.render();
  } else if (name === 'rank') {
    themeStudioView.stopThemePreviewLoop();
    selectHallView.stopPreviewAudio();
    engine.stop();
    editor.stop();
    rankView.renderRankView();
  } else if (name === 'theme') {
    selectHallView.stopPreviewAudio();
    engine.stop();
    editor.stop();
    themeStudioView.renderThemeStudioCards();
    themeStudioView.syncThemeStudioUi();
    themeStudioView.startThemePreviewLoop();
  } else if (name === 'trainer') {
    themeStudioView.stopThemePreviewLoop();
    selectHallView.stopPreviewAudio();
    engine.stop();
    editor.stop();
    trainerView.activate();
  } else {
    themeStudioView.stopThemePreviewLoop();
    engine.stop();
    editor.stop();
    if (name === 'select') selectHallView.syncMobileWheelPadding?.();
  }
  playView.updateLandscapeGate();
  bus.emit('view:changed', name);
}

Object.assign(actions, {
  switchView,
  refreshAfterArchiveChange,
  stopPreviewAudio: selectHallView.stopPreviewAudio,
  renderSongList: selectHallView.renderSongList,
  selectSong: selectHallView.selectSong,
  updateHallTabCounts: selectHallView.updateHallTabCounts,
  setupListIntersectionObserver: selectHallView.setupListIntersectionObserver,
  updateLandscapeGate: playView.updateLandscapeGate,
  updatePcPauseOverlay: playView.updatePcPauseOverlay,
  syncActiveHeader: playView.syncActiveHeader,
  updatePcMvLyrics: playView.updatePcMvLyrics,
  loadLyricsForChart: playView.loadLyricsForChart,
  showVoiceCaption: playView.showVoiceCaption,
  runPlayWithPreload: playView.runPlayWithPreload,
  requestStartPlay: playView.requestStartPlay,
  openSelectedSongIn: playView.openSelectedSongIn,
  saveSettings: settingsCtrl.saveSettings,
  applySettingsToEngineAndUi: settingsCtrl.applySettingsToEngineAndUi,
  updateArchiveStatusUi: settingsCtrl.updateArchiveStatusUi,
  updateAllRankedBoxes: settingsCtrl.updateAllRankedBoxes,
  openArchiveDialog: settingsCtrl.openArchiveDialog,
  openPlaySettingsDialog: settingsCtrl.openPlaySettingsDialog,
  syncThemeStudioUi: themeStudioView.syncThemeStudioUi,
  syncEditorInputs: editorView.syncEditorInputs,
  updateEditorRestoreBtn: editorView.updateEditorRestoreBtn,
  openSongInEditorById: editorView.openSongInEditorById,
});

function bindGlobalNavAndSyncEvents() {
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const target = btn.dataset.view;
      if (target === 'editor' && state.activeChart) {
        switchView('editor');
        await editor.setChart(state.activeChart, { resetPlayhead: false });
      } else if (target === 'editor' && state.selectedSongId) {
        await editorView.openSongInEditorById(state.selectedSongId);
      } else if (target === 'play' && state.activeChart) {
        switchView('play');
        els.playResultOverlay.hidden = true;
        els.playStartOverlay.hidden = false;
        els.preloadBox.hidden = true;
        settingsCtrl.updateAllRankedBoxes();
        engine.setChart(state.activeChart, catalog.getPreloadedBufferFor(state.activeChart));
        void playView.loadLyricsForChart(state.activeChart);
      } else if (target === 'play' && state.selectedSongId) {
        await playView.openSelectedSongIn('play', { autoPlay: false });
      } else {
        switchView(target);
      }
    });
  });

  els.danStatusBtn.addEventListener('click', () => switchView('rank'));
  els.archiveStatusBtn.addEventListener('click', () => settingsCtrl.openArchiveDialog({ fromPlay: false }));
  els.previewBindArchiveBtn.addEventListener('click', () => settingsCtrl.openArchiveDialog({ fromPlay: false }));

  window.addEventListener('storage', (e) => {
    if (e.key === FAVORITES_KEY || e.key === FAV_CURRENT_KEY) {
      refreshAfterArchiveChange();
    } else if (e.key && e.key.startsWith(STORAGE_DRAFT_PREFIX)) {
      catalog.invalidateDraftCache();
      selectHallView.renderSongList({ resetVisible: false });
      if (state.selectedSongId) selectHallView.selectSong(state.selectedSongId);
    }
  });
  window.addEventListener('favorites:shared:changed', () => settingsCtrl.updateArchiveStatusUi());

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    playView.updateLandscapeGate();
    selectHallView.syncMobileWheelPadding?.();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(selectHallView.setupListIntersectionObserver, 180);
  });
  window.addEventListener('orientationchange', playView.updateLandscapeGate);
  window.screen?.orientation?.addEventListener?.('change', playView.updateLandscapeGate);
  window.visualViewport?.addEventListener?.('resize', playView.updateLandscapeGate);
}

async function init() {
  document.body.dataset.platform = PLATFORM;
  document.body.dataset.view = state.view;
  state.settings = loadSettings();
  Object.assign(els, bindDomRefs(document));

  engine.stageEl = els.playStage;
  engine.canvas = els.gameCanvas;
  engine.hudCanvas = els.gameHudCanvas;
  engine.hudCtx = els.gameHudCanvas ? els.gameHudCanvas.getContext('2d') : null;
  engine.fallbackAudio = els.fallbackAudio;
  engine.bindEvents();
  editor.canvas = els.editorCanvas;
  editor.bindEvents();

  if (IS_MOBILE_PLATFORM) {
    els.mobileModeBanner.hidden = true;
    if (els.previewChartBlockTitle) {
      els.previewChartBlockTitle.textContent = '可用谱面 / 难度（M8 触控）';
    }
    els.editorModeSelect.innerHTML = '<option value="M8">M8 横屏触控（8轨）</option>';
    editorView.syncEditorSpanVisibility('M8');
  } else {
    els.mobileModeBanner.hidden = true;
    els.editorModeSelect.innerHTML = '<option value="4B">4B + 侧轨</option><option value="6B">6B + 侧轨</option>';
    editorView.syncEditorSpanVisibility('4B');
  }

  setupDialogLightDismissFallback();
  settingsCtrl.setupReducedMotionSync();
  settingsCtrl.applySettingsToEngineAndUi();

  bindGlobalNavAndSyncEvents();
  selectHallView.bindEvents();
  playView.bindEvents();
  settingsCtrl.bindEvents();
  rankView.bindEvents();
  themeStudioView.bindEvents();
  editorView.bindEvents();
  trainerView.mount();

  settingsCtrl.updateArchiveStatusUi();
  playView.updateLandscapeGate();

  try {
    const [catalogResult, manifestResult] = await Promise.all([
      loadMainCatalogAndFilter(),
      loadChartManifest(undefined, { platform: PLATFORM }).catch((err) => {
        showToast(err.message || '谱面索引加载失败');
        return { charts: [], bySongId: new Map(), bySongKey: new Map(), platform: PLATFORM };
      }),
    ]);

    state.totalSongs = catalogResult.totalSongs;
    state.eligibleSongs = catalogResult.eligibleSongs;
    state.rejected = catalogResult.rejected;
    state.songById = new Map(state.eligibleSongs.map((s) => [Number(s.song_id), s]));
    state.manifest = manifestResult;

    void catalog.loadCommunityIndexes({
      onUpdated: () => {
        selectHallView.updateHallTabCounts();
        selectHallView.renderSongList({ resetVisible: false });
        if (state.selectedSongId) selectHallView.selectSong(state.selectedSongId);
      },
    });
    void voiceEaster.init();

    selectHallView.aggregateLangsAndTags();
    editorView.populateEditorSongSelect();
    rankView.populateRankChartSelect();
    selectHallView.renderSongList({ resetVisible: true });
    selectHallView.setupListIntersectionObserver();

    const parsedLink = parseShareLinkParams(window.location.search);
    const paramSong = parsedLink.song;
    const paramKey = parsedLink.key;
    const paramPlay = parsedLink.play;
    const paramChart = parsedLink.chartId;

    const linkedSong = catalog.findSongByDeepLink(paramSong, paramKey);
    let initialSong = linkedSong;
    let preferredChartId = paramChart;
    if (!initialSong && state.manifest.charts.length) {
      const preferred = state.manifest.charts.find((c) => c.handcrafted) || state.manifest.charts[0];
      initialSong = state.songById.get(Number(preferred.songId)) || null;
    }
    if (!initialSong && state.filteredSongs.length) {
      initialSong = state.filteredSongs[0];
    }

    if (initialSong) {
      if (linkedSong) {
        const initOpts = catalog.getChartOptionsForSong(initialSong);
        const matched = pickOptionForSharedLink(initOpts, {
          chartId: paramChart,
          difficulty: parsedLink.difficulty,
          mode: parsedLink.mode,
          platform: PLATFORM,
        });
        if (matched) preferredChartId = matched.id;
      }

      const idx = state.filteredSongs.findIndex((s) => Number(s.song_id) === Number(initialSong.song_id));
      if (idx >= state.visibleCount) {
        state.visibleCount = Math.min(state.filteredSongs.length, idx + 20);
        selectHallView.renderSongList({ resetVisible: false });
      }
      await selectHallView.selectSong(initialSong.song_id, {
        preferredChartId,
        scrollIntoView: Boolean(linkedSong) || IS_MOBILE_PLATFORM,
        centerInWheel: IS_MOBILE_PLATFORM,
        scrollBehavior: 'auto',
      });

      const opts = catalog.getChartOptionsForSong(initialSong);
      const chosen = (preferredChartId && opts.find((o) => o.id === preferredChartId)) || opts[0] || null;
      if (chosen) {
        try {
          const chart = await catalog.resolveChartFromOption(initialSong, chosen);
          if (chart) {
            state.activeChart = chart;
            state.activeChartOption = chosen;
            state.activeChartIsOfficial = chosen.kind === 'builtin';
            playView.syncActiveHeader();
            editorView.syncEditorInputs(chart);
            editorView.updateEditorRestoreBtn(initialSong);
            settingsCtrl.updateAllRankedBoxes();
          }
        } catch {}
      }

      if (linkedSong && paramPlay && chosen && (chosen.kind === 'builtin' || chosen.noteCount > 0)) {
        await playView.openSelectedSongIn('play', {
          autoPlay: false,
          preferredChartId: chosen.id,
          sharedChallenge: parsedLink.sharedChallenge,
        });
      }
    }
  } catch (err) {
    showToast(`加载失败：${err.message || err}`);
    els.filterSummary.textContent = `曲库加载失败：${err.message || err}`;
  }
}

init();
