// djxsl/js/ui/settings-dialog.js
// DJ.xsl 设置弹窗、存档管理、段位徽章、排位开关、延迟校准向导、独立 4B/6B 改键与 v0.5 修饰器/音效控制

import { keyLabelsForMode } from '#core/chart-schema';
import { DEFAULT_MOBILE_NOTE_STYLE, DEFAULT_MOBILE_THEME, getMobileNoteStyle, getMobileTheme } from '#core/play-themes';
import {
  DEFAULT_KEY_BINDINGS,
  DEFAULT_SETTINGS,
  IS_MOBILE_PLATFORM,
  saveSettings as persistSettings,
} from '#core/app-store';
import { DJXSL_MOBILE_SCORE_PREFIX, DJXSL_SCORE_PREFIX } from '#core/archive-store';
import { checkRankedEligibility, getDanTier } from '#core/dan-rating';
import { clampNum, esc, formatKeyCodeShort } from '#core/utils';

export function createSettingsDialogController(ctx) {
  const { state, els, archiveStore: djxslArchiveStore, engine, trainerView, calibrator, lyricsSync, voiceEaster, catalog, showToast, getActions } = ctx;
  const { getCurrentDanProfile, getSelectedOptionForPreview } = catalog;
  const updatePcPauseOverlay = (...args) => getActions().updatePcPauseOverlay(...args);
  const refreshAfterArchiveChange = (...args) => getActions().refreshAfterArchiveChange(...args);
  const syncThemeStudioUi = (...args) => getActions().syncThemeStudioUi(...args);
  const showVoiceCaption = (...args) => getActions().showVoiceCaption(...args);
  const updatePcMvLyrics = (...args) => getActions().updatePcMvLyrics(...args);
  const loadLyricsForChart = (...args) => getActions().loadLyricsForChart(...args);

  function saveSettings() {
    persistSettings(state.settings);
  }

function syncModifierButtonsUi() {
  const mods = state.settings.modifiers || {};
  document.querySelectorAll('.mod-pill[data-mod]').forEach((btn) => {
    const key = btn.dataset.mod;
    const active = Boolean(mods[key]);
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
  if (els.startModHint) {
    if (mods.autoplay) {
      els.startModHint.hidden = false;
      els.startModHint.textContent = '演示模式（AutoPlay）：自动打击看谱，不保存成绩与段位。';
    } else if (mods.random) {
      els.startModHint.hidden = false;
      els.startModHint.textContent = '随机排轨（Random）：本次成绩不计入段位 RP 与官方榜单。';
    } else {
      els.startModHint.hidden = true;
    }
  }
}

let lastPcMvLyricSig = '';


function applySettingsToEngineAndUi() {
  const s = state.settings;
  const tiltLabel = s.perspectiveTilt <= 0 ? '关闭（平面）' : `${s.perspectiveTilt}°`;
  engine.speed = s.speed;
  engine.perspectiveTilt = IS_MOBILE_PLATFORM ? s.perspectiveTilt : 0;
  engine.userOffsetMs = s.offset;
  engine.autoFever = s.autoFever;
  engine.hitSound = s.hitSound;
  engine.hitVolume = s.hitVolume / 100;
  engine.setHitSoundPack(s.hitsoundPack || 'auto');
  engine.setModifiers(s.modifiers || {});
  engine.setLyricsState({ show: Boolean(s.lyricsSync) });
  updatePcMvLyrics(lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0)));
  engine.laneCover = s.laneCover / 100;
  engine.scrollWarnLeadMs = Math.round(clampNum(s.scrollWarnSec, 0.5, 5.0, 1.8) * 1000);
  if (els.hitsoundPackSelect) els.hitsoundPackSelect.value = s.hitsoundPack || 'auto';
  if (els.lyricsSyncCheck) els.lyricsSyncCheck.checked = Boolean(s.lyricsSync);
  if (els.mobileLyricsSyncCheck) els.mobileLyricsSyncCheck.checked = Boolean(s.lyricsSync);
  if (els.voiceEasterCheck) els.voiceEasterCheck.checked = Boolean(s.voiceEaster);
  syncModifierButtonsUi();
  engine.bgBrightness = s.bgBrightness / 100;
  engine.setVisualStyle({
    playTheme: s.playTheme,
    noteSkin: s.noteSkin,
    holdStyle: s.holdStyle,
    sideAlertStyle: s.sideAlertStyle,
    deckStyle: s.deckStyle,
    feverStyle: s.feverStyle,
  });
  engine.setMobileTheme(s.mobileTheme || DEFAULT_MOBILE_THEME);
  engine.setMobileNoteStyle(s.mobileNoteStyle || DEFAULT_MOBILE_NOTE_STYLE);
  engine.setKeyBindings(s.keyBindings);
  if (els.mobileThemeQuickSelect) els.mobileThemeQuickSelect.value = s.mobileTheme || DEFAULT_MOBILE_THEME;
  if (els.mobileNoteStyleQuickSelect) els.mobileNoteStyleQuickSelect.value = s.mobileNoteStyle || DEFAULT_MOBILE_NOTE_STYLE;
  if (els.startMobileNoteStyleSelect) els.startMobileNoteStyleSelect.value = s.mobileNoteStyle || DEFAULT_MOBILE_NOTE_STYLE;
  if (els.playStage) {
    els.playStage.style.setProperty('--play-bg-brightness', String((s.bgBrightness / 100).toFixed(2)));
    if (IS_MOBILE_PLATFORM) {
      const mt = getMobileTheme(s.mobileTheme);
      els.playStage.dataset.mobileTheme = mt.id;
      if (els.playBgLayer) {
        if (mt.bgUrl) {
          els.playBgLayer.style.backgroundImage = `url("${mt.bgUrl}")`;
        } else {
          els.playBgLayer.style.backgroundImage = '';
        }
      }
    }
  }

  els.speedRange.value = String(s.speed);
  els.speedValue.textContent = `${s.speed.toFixed(1)}x`;
  if (els.themePreviewSpeedLabel) els.themePreviewSpeedLabel.textContent = `${s.speed.toFixed(1)}x`;
  if (els.mobileSpeedRange) els.mobileSpeedRange.value = String(s.speed);
  if (els.mobileSpeedValue) els.mobileSpeedValue.textContent = `${s.speed.toFixed(1)}x`;
  if (els.startSpeedRange) els.startSpeedRange.value = String(s.speed);
  if (els.startSpeedValue) els.startSpeedValue.textContent = `${s.speed.toFixed(1)}x`;
  if (els.mobileTiltRange) els.mobileTiltRange.value = String(s.perspectiveTilt);
  if (els.mobileTiltValue) els.mobileTiltValue.textContent = tiltLabel;
  if (els.startTiltRange) els.startTiltRange.value = String(s.perspectiveTilt);
  if (els.startTiltValue) els.startTiltValue.textContent = tiltLabel;
  els.offsetRange.value = String(s.offset);
  els.offsetValue.textContent = `${s.offset} ms`;
  if (els.audioLatencyHint) {
    const latMs = Math.round((engine.getAudioOutputLatencySec?.() || 0) * 1000);
    els.audioLatencyHint.textContent = latMs > 0
      ? `已自动补偿音频硬件延迟 ~${latMs} ms · 偏 SLOW 往右(+)，偏 FAST 往左(-)`
      : '已启用音频输出延迟自动补偿 · 偏 SLOW 往右(+)，偏 FAST 往左(-)';
  }
  if (els.mobileOffsetRange) els.mobileOffsetRange.value = String(s.offset);
  if (els.mobileOffsetValue) els.mobileOffsetValue.textContent = `${s.offset} ms`;
  if (els.startOffsetRange) els.startOffsetRange.value = String(s.offset);
  if (els.startOffsetValue) els.startOffsetValue.textContent = `${s.offset} ms`;
  if (els.startMobileSettings) els.startMobileSettings.hidden = !IS_MOBILE_PLATFORM;
  els.hitVolumeRange.value = String(s.hitVolume);
  els.hitVolumeValue.textContent = `${s.hitVolume}%`;
  els.laneCoverRange.value = String(s.laneCover);
  els.laneCoverValue.textContent = `${s.laneCover}%`;
  const swText = `${clampNum(s.scrollWarnSec, 0.5, 5.0, 1.8).toFixed(1)}s`;
  if (els.scrollWarnRange) els.scrollWarnRange.value = String(s.scrollWarnSec);
  if (els.scrollWarnValue) els.scrollWarnValue.textContent = swText;
  if (els.mobileScrollWarnRange) els.mobileScrollWarnRange.value = String(s.scrollWarnSec);
  if (els.mobileScrollWarnValue) els.mobileScrollWarnValue.textContent = swText;
  els.bgBrightnessRange.value = String(s.bgBrightness);
  els.bgBrightnessValue.textContent = `${s.bgBrightness}%`;
  els.autoFeverCheck.checked = s.autoFever;
  els.hitSoundCheck.checked = s.hitSound;
  els.showJudgeHudCheck.checked = s.showJudgeHud;
  els.pcJudgeFloat.hidden = !s.showJudgeHud;
  els.previewRankedToggle.checked = s.rankedEnabled;
  els.startRankedToggle.checked = s.rankedEnabled;

  updateKeyLegendUi();
  if (els.themePresetGrid && state.view === 'theme') {
    syncThemeStudioUi();
  }
  if (state.view === 'play') {
    engine.renderFrame();
  }
}

function updateKeyLegendUi() {
  if (IS_MOBILE_PLATFORM) {
    if (els.startKeySummary) {
      els.startKeySummary.innerHTML =
        '触控玩法：<strong>8 轨无框宽舞台</strong> · 长条按住至尾端即满分（无需精准松手），中途提前松手判 BAD；横滑连击 <strong>Catch</strong> 滑键';
    }
    if (els.playKeyLegend) {
      els.playKeyLegend.innerHTML =
        '<div class="hud-label" style="margin-bottom:6px;">触控玩法说明</div>' +
        '<div class="key-legend-note">• <strong>Deemo × Cytus 横屏 8 轨</strong>：点击可变宽琴键条（1x–3x）。<br>' +
        '• <strong>Catch 滑键</strong>：按住横滑自动连续 PERFECT。<br>' +
        '• <strong>Hold 长按</strong>：长条按住至尾端即满分（无需精准松手），中途提前松手判 BAD。<br>' +
        '• <strong>Critical 黄金重音</strong>：±70ms 宽判与 2.2× Fever。</div>';
    }
    return;
  }
  const k4 = engine.getKeyLabels('4B') || keyLabelsForMode('4B');
  const k6 = engine.getKeyLabels('6B') || keyLabelsForMode('6B');
  const ks4 = engine.getSideKeyLabels('4B') || ['L⇧', 'R⇧'];
  const ks6 = engine.getSideKeyLabels('6B') || ['L⇧', 'R⇧'];
  els.startKeySummary.innerHTML =
    `4B: <strong>${esc(ks4[0])} | ${esc(k4.join(' '))} | ${esc(ks4[1])}</strong> · 6B: <strong>${esc(ks6[0])} | ${esc(k6.join(' '))} | ${esc(ks6[1])}</strong>（4B/6B 独立键位 · 侧轨漏按不断连）`;
  els.keyLegend4B.innerHTML = `4B：<kbd>${esc(ks4[0])}</kbd> | ${k4.map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')} | <kbd>${esc(ks4[1])}</kbd>`;
  els.keyLegend6B.innerHTML = `6B：<kbd>${esc(ks6[0])}</kbd> | ${k6.map((k) => `<kbd>${esc(k)}</kbd>`).join(' ')} | <kbd>${esc(ks6[1])}</kbd>`;
}

function setupReducedMotionSync() {
  if (typeof window.matchMedia !== 'function') return;
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
  engine.reducedMotion = mq.matches;
  const handler = (e) => { engine.reducedMotion = e.matches; };
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', handler);
  else if (typeof mq.addListener === 'function') mq.addListener(handler);
}


function updateDanStatusPill() {
  const profile = getCurrentDanProfile();
  const tier = profile.danTier || getDanTier(profile.danRp);
  els.danStatusDot.style.background = tier.color;
  els.danStatusText.textContent = `${tier.title} · ${profile.danRp} RP`;
  els.danStatusBtn.title = `当前段位 ${tier.title}（${profile.danRp} RP），点击查看排行与段位生涯`;
}

function updateArchiveStatusUi() {
  const name = djxslArchiveStore.getActiveArchiveName();
  const btn = els.archiveStatusBtn;
  if (name) {
    btn.classList.remove('is-unbound');
    btn.classList.add('is-bound');
    btn.textContent = `📁 存档：${name}`;
    btn.title = `当前已绑定存档「${name}」，点击管理或同步`;
  } else {
    btn.classList.remove('is-bound');
    btn.classList.add('is-unbound');
    btn.textContent = '⚠ 未绑定存档 · 点击设置';
    btn.title = '尚未绑定云端存档，点击读取已有或新建存档';
  }

  if (name) {
    const map = djxslArchiveStore.readFavoritesMap();
    const keys = Object.keys(map);
    const favCnt = keys.filter((k) => !k.startsWith('djxsl:')).length;
    const scorePrefix = IS_MOBILE_PLATFORM ? DJXSL_MOBILE_SCORE_PREFIX : DJXSL_SCORE_PREFIX;
    const scoreCnt = keys.filter((k) => k.startsWith(scorePrefix)).length;
    els.archiveCurrentBanner.hidden = false;
    els.archiveCurrentName.textContent = name;
    els.archiveCurrentMeta.textContent = `中意 ${favCnt} 首 · 音游记录 ${scoreCnt} 条`;
  } else {
    els.archiveCurrentBanner.hidden = true;
  }
  updateDanStatusPill();
}

function renderRankedStatusBox(boxEl, textEl, chartOrOpt, isOfficial) {
  if (!boxEl || !textEl) return;
  boxEl.classList.remove('is-warning', 'is-eligible', 'is-disabled');

  if (!state.settings.rankedEnabled) {
    boxEl.classList.add('is-disabled');
    textEl.textContent = '自由练习模式 · 本局不计段位分（正常保存歌曲最高分）';
    return;
  }
  if (!chartOrOpt) {
    textEl.textContent = '选择官方谱面后显示段位计分资格';
    return;
  }
  if (!isOfficial) {
    boxEl.classList.add('is-disabled');
    textEl.textContent = '自制/草稿谱面 · 本局不计段位分';
    return;
  }
  const profile = getCurrentDanProfile();
  const tier = profile.danTier || getDanTier(profile.danRp);
  const elig = checkRankedEligibility({ currentRp: profile.danRp, chart: chartOrOpt });
  if (!elig.eligible && elig.reason === 'too_easy') {
    boxEl.classList.add('is-warning');
    textEl.textContent = `⚠️ 歌曲过于简单（当前 ${tier.title} 需 Lv.${elig.minRequiredLevel}+），本局不计段位分`;
    return;
  }
  if (elig.eligible) {
    boxEl.classList.add('is-eligible');
    textEl.textContent = `✓ ${elig.label}`;
    return;
  }
  textEl.textContent = elig.label || '本局不计段位分';
}

function updateAllRankedBoxes() {
  const previewOpt = getSelectedOptionForPreview();
  renderRankedStatusBox(
    els.previewRankedBox,
    els.previewRankedStatus,
    previewOpt,
    Boolean(previewOpt && previewOpt.kind === 'builtin')
  );
  renderRankedStatusBox(
    els.startRankedBox,
    els.startRankedStatus,
    state.activeChart,
    state.activeChartIsOfficial
  );
}


function openArchiveDialog({ fromPlay = false } = {}) {
  els.archiveDialogError.hidden = true;
  els.archiveDialogError.textContent = '';
  els.btnPlayWithoutArchive.hidden = !fromPlay;
  els.archiveDialogSub.textContent = fromPlay
    ? '当前尚未绑定存档。绑定后可保存历史最佳与段位排位，也可直接试玩（不计入云端成绩）。'
    : '绑定存档后，DJ.xsl 游玩成绩与段位档案将与主站「中意收藏」共同云端同步。';
  updateArchiveStatusUi();
  if (!els.archivePromptDialog.open) {
    els.archivePromptDialog.showModal();
  }
}

function renderCalibDots(activeBeat = -1) {
  els.calibBeatDots.innerHTML = Array.from({ length: 12 }, (_, i) => {
    const cls = ['calib-dot'];
    if (i >= 4) cls.push('is-sample');
    if (i < activeBeat) cls.push('is-done');
    if (i === activeBeat) cls.push('is-active');
    return `<span class="${cls.join(' ')}"></span>`;
  }).join('');
}

function openOffsetCalibDialog() {
  state.calibRecommendMs = null;
  calibrator.stop();
  renderCalibDots(-1);
  els.calibStatusText.textContent = '点击「开始校准」启动 120 BPM 节拍器';
  els.calibSamplesText.textContent = '采样：0 / 8';
  els.calibResultBox.hidden = true;
  els.calibTapBtn.disabled = true;
  els.calibApplyBtn.disabled = true;
  els.calibStartBtn.textContent = '开始校准';
  if (!els.offsetCalibDialog.open) els.offsetCalibDialog.showModal();
}

function startCalibration() {
  engine.ensureAudioContext();
  state.calibRecommendMs = null;
  els.calibResultBox.hidden = true;
  els.calibApplyBtn.disabled = true;
  els.calibTapBtn.disabled = false;
  els.calibStartBtn.textContent = '重新开始';
  els.calibStatusText.textContent = '预备拍：跟着节拍器听节奏…';
  els.calibSamplesText.textContent = '采样：0 / 8';
  renderCalibDots(0);

  calibrator.start({
    audioCtx: engine.audioCtx,
    onBeat: ({ beat, isCountIn }) => {
      const idx = Math.max(0, (Number(beat) || 1) - 1);
      renderCalibDots(idx);
      if (isCountIn) els.calibStatusText.textContent = `预备拍 ${beat} / 4`;
      else els.calibStatusText.textContent = `采样敲击 ${beat - 4} / 8 · 请按 Space 或点击按钮`;
    },
    onSample: ({ count, diffMs }) => {
      const sign = diffMs >= 0 ? '+' : '';
      els.calibSamplesText.textContent = `采样：${count} / 8（本次误差 ${sign}${Math.round(diffMs)} ms）`;
    },
    onComplete: (rec) => {
      els.calibTapBtn.disabled = true;
      els.calibStartBtn.textContent = '重新校准';
      renderCalibDots(12);
      const sampleCount = Number(rec?.sampleCount ?? rec?.samples?.length ?? 0);
      const offsetMs = Number(rec?.offsetMs ?? rec?.recommendedOffsetMs);
      if (sampleCount > 0 && Number.isFinite(offsetMs)) {
        state.calibRecommendMs = clampNum(offsetMs, -200, 200, 0);
        els.calibRecommendValue.textContent = `${state.calibRecommendMs >= 0 ? '+' : ''}${state.calibRecommendMs} ms`;
        els.calibRecommendMeta.textContent = `有效采样 ${rec.usedCount ?? sampleCount} / ${sampleCount} 次（中位数 ${rec.medianMs}ms / 均值 ${rec.meanMs}ms）`;
        els.calibResultBox.hidden = false;
        els.calibApplyBtn.disabled = false;
        els.calibStatusText.textContent = '校准完成！点击「应用推荐值」即可生效。';
      } else {
        els.calibStatusText.textContent = '采样次数不足，请重新校准。';
      }
    },
  });
}

/* ========== 自定义键位 UI ========== */
function renderKeybindDialog() {
  const buildGroup = (group, container, labels, isSide = false) => {
    if (!container) return;
    const codes = state.settings.keyBindings[group];
    container.innerHTML = codes.map((code, idx) => {
      const isListening = state.listeningSlot?.group === group && state.listeningSlot?.index === idx;
      const cls = ['keybind-slot'];
      if (isSide) cls.push('is-side-slot');
      if (isListening) cls.push('listening');
      return `
        <button type="button" class="${cls.join(' ')}" data-group="${group}" data-index="${idx}" aria-pressed="${isListening ? 'true' : 'false'}">
          <span>${esc(labels[idx])}</span>
          ${isListening ? '按键…' : esc(formatKeyCodeShort(code))}
        </button>`;
    }).join('');
  };
  buildGroup('side4B', els.keybindRowSide4B, ['4B 左', '4B 右'], true);
  buildGroup('4B', els.keybindRow4B, ['L1', 'L2', 'L3', 'L4']);
  buildGroup('6B', els.keybindRow6B, ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']);
  buildGroup('side6B', els.keybindRowSide6B, ['6B 左', '6B 右'], true);
  if (state.listeningSlot && els.playSettingsDialog?.open) {
    const activeBtn = els.playSettingsDialog.querySelector('.keybind-slot.listening');
    if (activeBtn && typeof activeBtn.focus === 'function') {
      activeBtn.focus({ preventScroll: true });
    }
  }
}

function openPlaySettingsDialog() {
  state.listeningSlot = null;
  state.settingsOpenedFromPause = engine.running && !engine.paused;
  if (state.settingsOpenedFromPause) {
    engine.togglePause();
    updatePcPauseOverlay(false);
  }
  els.keybindHintText.textContent = '提示：点击轨道框后按下目标按键即可绑定。';
  applySettingsToEngineAndUi();
  renderKeybindDialog();
  if (!els.playSettingsDialog.open) els.playSettingsDialog.showModal();
}


  function bindEvents() {
  // 排位开关（预览台 & 准备层双向同步）
  const onRankedToggleChange = (checked) => {
    state.settings.rankedEnabled = Boolean(checked);
    els.previewRankedToggle.checked = state.settings.rankedEnabled;
    els.startRankedToggle.checked = state.settings.rankedEnabled;
    saveSettings();
    updateAllRankedBoxes();
  };
  els.previewRankedToggle.addEventListener('change', () => onRankedToggleChange(els.previewRankedToggle.checked));
  els.startRankedToggle.addEventListener('change', () => onRankedToggleChange(els.startRankedToggle.checked));

  // 游玩设置持久化
  const bindSpeedInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.speed = clampNum(inputEl.value, 1.2, 12.0, DEFAULT_SETTINGS.speed);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  bindSpeedInput(els.speedRange);
  const bumpSpeed = (delta) => {
    state.settings.speed = Math.round(clampNum(state.settings.speed + delta, 1.2, 12.0, DEFAULT_SETTINGS.speed) * 10) / 10;
    applySettingsToEngineAndUi();
    saveSettings();
  };
  els.speedDecFastBtn.addEventListener('click', () => bumpSpeed(-0.5));
  els.speedDecBtn.addEventListener('click', () => bumpSpeed(-0.1));
  els.speedIncBtn.addEventListener('click', () => bumpSpeed(0.1));
  els.speedIncFastBtn.addEventListener('click', () => bumpSpeed(0.5));

  // 存档弹窗事件
  const showArchiveErr = (msg) => {
    els.archiveDialogError.textContent = msg;
    els.archiveDialogError.hidden = false;
  };
  const finishArchiveBind = (msg) => {
    showToast(msg);
    refreshAfterArchiveChange();
    const pending = state.pendingPlayAction;
    state.pendingPlayAction = null;
    els.archivePromptDialog.close();
    if (pending) pending();
  };

  els.btnLoadArchive.addEventListener('click', async () => {
    els.archiveDialogError.hidden = true;
    const raw = els.loadArchiveNameInput.value.trim();
    const check = djxslArchiveStore.validateArchiveName(raw);
    if (check.error) { showArchiveErr(check.error); return; }
    els.btnLoadArchive.disabled = true;
    try {
      const res = await djxslArchiveStore.loadExistingArchive(check.name);
      els.loadArchiveNameInput.value = '';
      finishArchiveBind(`已读取存档「${res.name}」（收藏 ${res.favoriteCount} / 成绩 ${res.scoreCount}）`);
    } catch (err) {
      showArchiveErr(err.message || '读取存档失败，请检查存档名或网络。');
    } finally {
      els.btnLoadArchive.disabled = false;
    }
  });

  els.btnCreateArchive.addEventListener('click', async () => {
    els.archiveDialogError.hidden = true;
    const raw = els.createArchiveNameInput.value.trim();
    const check = djxslArchiveStore.validateArchiveName(raw);
    if (check.error) { showArchiveErr(check.error); return; }
    els.btnCreateArchive.disabled = true;
    try {
      const res = await djxslArchiveStore.createNewArchive(check.name);
      els.createArchiveNameInput.value = '';
      finishArchiveBind(`已新建并绑定存档「${res.name}」`);
    } catch (err) {
      if (err?.code === 'ARCHIVE_EXISTS') {
        showArchiveErr(`存档「${check.name}」已存在，请换一个名称，或在左侧「读取已有存档」中载入。`);
      } else {
        showArchiveErr(err.message || '新建存档失败，请稍后重试。');
      }
    } finally {
      els.btnCreateArchive.disabled = false;
    }
  });

  els.archiveSyncNowBtn.addEventListener('click', async () => {
    els.archiveDialogError.hidden = true;
    els.archiveSyncNowBtn.disabled = true;
    try {
      const res = await djxslArchiveStore.syncNow();
      if (res.synced) {
        showToast(`存档「${res.name}」已同步至云端`);
        refreshAfterArchiveChange();
      } else {
        showArchiveErr(`同步失败：${res.error || '当前处于离线状态'}`);
      }
    } finally {
      els.archiveSyncNowBtn.disabled = false;
    }
  });

  els.btnPlayWithoutArchive.addEventListener('click', () => {
    state.skipArchivePrompt = true;
    const pending = state.pendingPlayAction;
    state.pendingPlayAction = null;
    els.archivePromptDialog.close();
    if (pending) pending();
  });

  els.archivePromptDialog.addEventListener('close', () => { state.pendingPlayAction = null; });

  // 校准向导事件
  els.openOffsetCalibBtn.addEventListener('click', openOffsetCalibDialog);
  els.calibStartBtn.addEventListener('click', startCalibration);
  els.calibTapBtn.addEventListener('click', () => calibrator.tap());
  els.calibApplyBtn.addEventListener('click', () => {
    if (state.calibRecommendMs === null) return;
    state.settings.offset = state.calibRecommendMs;
    applySettingsToEngineAndUi();
    saveSettings();
    els.offsetCalibDialog.close();
    showToast(`已应用推荐判定偏移：${state.calibRecommendMs >= 0 ? '+' : ''}${state.calibRecommendMs} ms`);
  });
  els.offsetCalibDialog.addEventListener('close', () => calibrator.stop());
  els.offsetCalibDialog.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !els.calibTapBtn.disabled) {
      e.preventDefault();
      calibrator.tap();
    }
  });

  // 统一游玩设置弹窗内嵌自定义键位事件
  els.playSettingsDialog.addEventListener('click', (e) => {
    const slot = e.target.closest('.keybind-slot');
    if (!slot) {
      if (state.listeningSlot && e.target.closest('input, select')) {
        state.listeningSlot = null;
        els.keybindHintText.textContent = '已取消当前键位监听。';
        renderKeybindDialog();
      }
      return;
    }
    const nextGroup = slot.dataset.group;
    const nextIndex = Number(slot.dataset.index);
    if (state.listeningSlot && state.listeningSlot.group === nextGroup && state.listeningSlot.index === nextIndex) {
      state.listeningSlot = null;
      els.keybindHintText.textContent = '已取消当前键位监听。';
      renderKeybindDialog();
      return;
    }
    state.listeningSlot = { group: nextGroup, index: nextIndex };
    els.keybindHintText.textContent = '请按下你想要绑定的键盘按键（按 Esc 取消）…';
    renderKeybindDialog();
  });
  // 使用 window 捕获阶段监听，避免 DOM 重绘失焦或其他控件拦截导致改键无响应
  window.addEventListener('keydown', (e) => {
    if (!els.playSettingsDialog?.open || !state.listeningSlot) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      state.listeningSlot = null;
      els.keybindHintText.textContent = '已取消当前键位监听。';
      renderKeybindDialog();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.repeat) return;

    const { group, index } = state.listeningSlot;
    const code = String(e.code || '').trim();
    const forbidden = new Set([
      '', 'Unidentified', 'Space', 'KeyR', 'Tab',
      'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight',
      'ContextMenu', 'PrintScreen', 'CapsLock', 'NumLock', 'ScrollLock', 'Pause',
    ]);
    if (forbidden.has(code)) {
      els.keybindHintText.textContent = `键位 ${formatKeyCodeShort(code || '未知按键')} 不可用于绑定（保留或系统键），请换一个按键。`;
      return;
    }

    // 4B 与 6B 键位完全独立命名空间：改 4B（含 side4B）绝不与 6B（含 side6B）冲突！
    const is4BNamespace = group === '4B' || group === 'side4B';
    const peerGroup = is4BNamespace
      ? (group === '4B' ? 'side4B' : '4B')
      : (group === '6B' ? 'side6B' : '6B');
    const modeTag = is4BNamespace ? '4B' : '6B';

    const labelOf = (grp, idx) => {
      if (grp === 'side4B') return idx === 0 ? '4B 左' : '4B 右';
      if (grp === 'side6B') return idx === 0 ? '6B 左' : '6B 右';
      return `${grp} L${idx + 1}`;
    };

    const groupArr = state.settings.keyBindings[group];
    const peerArr = state.settings.keyBindings[peerGroup];
    const prevCode = groupArr[index];
    const sameGroupDupIdx = groupArr.findIndex((c, i) => i !== index && c === code);
    const peerDupIdx = peerArr.findIndex((c) => c === code);
    let msg = `已将 ${labelOf(group, index)} 绑定为 ${formatKeyCodeShort(code)} 并保存。`;
    if (sameGroupDupIdx >= 0) {
      groupArr[sameGroupDupIdx] = prevCode;
      groupArr[index] = code;
      msg = `已在 ${modeTag} 内互换 ${labelOf(group, index)} 与 ${labelOf(group, sameGroupDupIdx)}（${formatKeyCodeShort(code)} ↔ ${formatKeyCodeShort(prevCode)}）。`;
    } else if (peerDupIdx >= 0) {
      peerArr[peerDupIdx] = prevCode;
      groupArr[index] = code;
      msg = `已在 ${modeTag} 内互换 ${labelOf(group, index)} 与 ${labelOf(peerGroup, peerDupIdx)}（${formatKeyCodeShort(code)} ↔ ${formatKeyCodeShort(prevCode)}）。`;
    } else {
      groupArr[index] = code;
    }

    state.listeningSlot = null;
    applySettingsToEngineAndUi();
    saveSettings();
    renderKeybindDialog();
    els.keybindHintText.textContent = msg;
    showToast(msg);
  }, true);
  els.playSettingsDialog.addEventListener('cancel', (e) => {
    if (!state.listeningSlot) return;
    e.preventDefault();
    state.listeningSlot = null;
    els.keybindHintText.textContent = '已取消当前键位监听。';
    renderKeybindDialog();
  });
  els.playSettingsDialog.addEventListener('close', () => {
    state.listeningSlot = null;
    if (state.settingsOpenedFromPause && engine.running && engine.paused && !els.offsetCalibDialog.open) {
      updatePcPauseOverlay(true);
    }
    state.settingsOpenedFromPause = false;
  });
  els.keybindResetBtn.addEventListener('click', () => {
    state.settings.keyBindings = structuredClone(DEFAULT_KEY_BINDINGS);
    state.listeningSlot = null;
    applySettingsToEngineAndUi();
    saveSettings();
    renderKeybindDialog();
    els.keybindHintText.textContent = '已恢复默认键位。';
    showToast('已恢复默认键位。');
  });

  // v0.5：玩法修饰器切换（开局浮层 + 设置弹窗双向同步）
  document.querySelectorAll('.mod-pill[data-mod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const modKey = btn.dataset.mod;
      if (!modKey) return;
      state.settings.modifiers = state.settings.modifiers || {};
      state.settings.modifiers[modKey] = !state.settings.modifiers[modKey];
      engine.setModifiers(state.settings.modifiers);
      saveSettings();
      syncModifierButtonsUi();
      updateAllRankedBoxes();
    });
  });

  // v0.5：打击音效包 / 试听 / 歌词开关 / 语音彩蛋 / 新手引导
  els.hitsoundPackSelect?.addEventListener('change', () => {
    state.settings.hitsoundPack = els.hitsoundPackSelect.value || 'auto';
    engine.setHitSoundPack(state.settings.hitsoundPack);
    saveSettings();
    engine.previewHitSoundPack(state.settings.hitsoundPack);
  });
  els.btnPreviewHitsound?.addEventListener('click', () => {
    engine.previewHitSoundPack(state.settings.hitsoundPack || 'auto');
  });
  els.lyricsSyncCheck?.addEventListener('change', () => {
    state.settings.lyricsSync = Boolean(els.lyricsSyncCheck.checked);
    if (els.mobileLyricsSyncCheck) els.mobileLyricsSyncCheck.checked = state.settings.lyricsSync;
    engine.setLyricsState({ show: state.settings.lyricsSync });
    updatePcMvLyrics(lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0)));
    saveSettings();
  });
  els.btnLyricMinus?.addEventListener('click', () => {
    lyricsSync.adjustOffset(-0.5);
    const info = lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0));
    engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: info });
    updatePcMvLyrics(info);
  });
  els.btnLyricPlus?.addEventListener('click', () => {
    lyricsSync.adjustOffset(0.5);
    const info = lyricsSync.getActiveLine(Math.max(0, engine.currentSongMs || 0));
    engine.setLyricsState({ show: Boolean(state.settings.lyricsSync), line: info });
    updatePcMvLyrics(info);
  });
  const bindMobileNoteStyleSelect = (selEl) => {
    selEl?.addEventListener('change', () => {
      const styleObj = getMobileNoteStyle(selEl.value);
      state.settings.mobileNoteStyle = styleObj.id;
      applySettingsToEngineAndUi();
      saveSettings();
      showToast(`已切换音符样式：${styleObj.name}（${styleObj.tag}）`);
    });
  };
  bindMobileNoteStyleSelect(els.mobileNoteStyleQuickSelect);
  bindMobileNoteStyleSelect(els.startMobileNoteStyleSelect);

  els.mobileLyricsSyncCheck?.addEventListener('change', () => {
    state.settings.lyricsSync = Boolean(els.mobileLyricsSyncCheck.checked);
    if (els.lyricsSyncCheck) els.lyricsSyncCheck.checked = state.settings.lyricsSync;
    engine.setLyricsState({ show: state.settings.lyricsSync });
    saveSettings();
  });
  els.voiceEasterCheck?.addEventListener('change', () => {
    state.settings.voiceEaster = Boolean(els.voiceEasterCheck.checked);
    saveSettings();
  });
  els.btnPreviewVoiceEaster?.addEventListener('click', () => {
    void voiceEaster.preview({ volume: Math.max(0.45, state.settings.hitVolume / 100), onCaption: showVoiceCaption });
  });
  els.btnOpenPcTutorial?.addEventListener('click', () => {
    if (els.playSettingsDialog?.open) els.playSettingsDialog.close();
    try { els.pcTutorialDialog?.showModal(); } catch { els.pcTutorialDialog?.setAttribute('open', ''); }
  });
  els.btnClosePcTutorial?.addEventListener('click', () => {
    state.settings.pcTutorialSeen = true;
    saveSettings();
    els.pcTutorialDialog?.close();
  });

  }

  return {
    saveSettings,
    syncModifierButtonsUi,
    applySettingsToEngineAndUi,
    updateKeyLegendUi,
    setupReducedMotionSync,
    updateDanStatusPill,
    updateArchiveStatusUi,
    renderRankedStatusBox,
    updateAllRankedBoxes,
    openArchiveDialog,
    renderCalibDots,
    openOffsetCalibDialog,
    startCalibration,
    renderKeybindDialog,
    openPlaySettingsDialog,
    bindEvents,
  };
}
