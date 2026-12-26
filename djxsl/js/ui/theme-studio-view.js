// djxsl/js/ui/theme-studio-view.js
// DJ.xsl PC/M8 主题与掉落样式工坊视图控制器（含 60fps 实时预览画布与概念原画弹层）

import {
  DECK_STYLES,
  DEFAULT_MOBILE_NOTE_STYLE,
  DEFAULT_MOBILE_THEME,
  DEFAULT_VISUAL_STYLE,
  FEVER_STYLES,
  HOLD_STYLES,
  MOBILE_NOTE_STYLES,
  MOBILE_THEMES,
  NOTE_SKINS,
  PLAY_THEMES,
  SIDE_ALERT_STYLES,
  getDeckStyle,
  getFeverStyle,
  getHoldStyle,
  getMobileNoteStyle,
  getMobileTheme,
  getNoteSkin,
  getPlayTheme,
  getSideAlertStyle,
} from '#core/play-themes';
import { DJMaxGameEngine } from '#engine/game-engine';
import { DEFAULT_SETTINGS, IS_MOBILE_PLATFORM } from '#core/app-store';
import { clampNum, esc } from '#core/utils';

export function createThemeStudioView(ctx) {
  const { state, els, engine, showToast, getActions } = ctx;
  const applySettingsToEngineAndUi = (...args) => getActions().applySettingsToEngineAndUi(...args);
  const saveSettings = (...args) => getActions().saveSettings(...args);

let themePreviewEngine = null;

function buildDemoPreviewChart(mode = '4B') {
  if (mode === 'M8') {
    return {
      id: 'theme-preview-m8',
      platform: 'mobile',
      songId: 0,
      displaySongName: '少女レイ',
      mode: 'M8',
      difficulty: 'HARD',
      level: 12,
      bpm: 132,
      offsetMs: 0,
      durationMs: 6000,
      notes: [
        { id: 'm1', timeMs: 550, lane: 0, span: 2, type: 'tap' },
        { id: 'm2', timeMs: 850, lane: 3, span: 2, type: 'tap' },
        { id: 'm3', timeMs: 1150, lane: 5, span: 2, type: 'critical' },
        { id: 'm4', timeMs: 1450, lane: 1, span: 1, type: 'hold', endMs: 2250 },
        { id: 'm5', timeMs: 1450, lane: 5, span: 2, type: 'hold', endMs: 2350 },
        { id: 'm6', timeMs: 2450, lane: 3, span: 1, type: 'catch' },
        { id: 'm7', timeMs: 2700, lane: 4, span: 1, type: 'catch' },
        { id: 'm8', timeMs: 3000, lane: 0, span: 2, type: 'tap' },
        { id: 'm9', timeMs: 3250, lane: 6, span: 2, type: 'tap' },
        { id: 'm10', timeMs: 3600, lane: 2, span: 2, type: 'critical' },
        { id: 'm11', timeMs: 3900, lane: 4, span: 2, type: 'hold', endMs: 4700 },
        { id: 'm12', timeMs: 4300, lane: 1, span: 1, type: 'catch' },
        { id: 'm13', timeMs: 4750, lane: 2, span: 2, type: 'tap' },
        { id: 'm14', timeMs: 5050, lane: 5, span: 2, type: 'tap' },
        { id: 'm15', timeMs: 5400, lane: 3, span: 2, type: 'critical' },
      ],
    };
  }
  const is6B = mode === '6B';
  const notes = [
    { id: 'd1', timeMs: 600, lane: 0, type: 'tap' },
    { id: 'd2', timeMs: 850, lane: is6B ? 2 : 1, type: 'tap' },
    { id: 'd3', timeMs: 1100, lane: is6B ? 4 : 2, type: 'critical' },
    { id: 'd4', timeMs: 1400, lane: 0, type: 'hold', endMs: 2150 },
    { id: 'd5', timeMs: 1400, lane: 1, type: 'hold', endMs: 2150 },
    { id: 'd6', timeMs: 1750, lane: 'L', type: 'side_hold', endMs: 2600 },
    { id: 'd7', timeMs: 2450, lane: is6B ? 3 : 2, type: 'tap' },
    { id: 'd8', timeMs: 2700, lane: is6B ? 5 : 3, type: 'tap' },
    { id: 'd9', timeMs: 3100, lane: is6B ? 4 : 2, type: 'hold', endMs: 3900 },
    { id: 'd10', timeMs: 3100, lane: is6B ? 5 : 3, type: 'hold', endMs: 3900 },
    { id: 'd11', timeMs: 3400, lane: 'R', type: 'side' },
    { id: 'd12', timeMs: 4050, lane: 1, type: 'critical' },
    { id: 'd13', timeMs: 4350, lane: is6B ? 2 : 0, type: 'tap' },
    { id: 'd14', timeMs: 4650, lane: is6B ? 3 : 3, type: 'tap' },
    { id: 'd15', timeMs: 5000, lane: 'L', type: 'side' },
    { id: 'd16', timeMs: 5250, lane: is6B ? 1 : 1, type: 'hold', endMs: 5850 },
  ];
  return {
    id: `theme-preview-${mode.toLowerCase()}`,
    platform: 'pc',
    songId: 0,
    displaySongName: '主题预览',
    mode,
    difficulty: 'HARD',
    level: 8,
    bpm: 132,
    offsetMs: 0,
    durationMs: 6000,
    notes,
  };
}

function ensureThemePreviewEngine() {
  if (!els.themePreviewCanvas) return null;
  if (!themePreviewEngine) {
    themePreviewEngine = new DJMaxGameEngine({ canvas: els.themePreviewCanvas });
    themePreviewEngine.running = false;
    themePreviewEngine.paused = false;
    themePreviewEngine.bgDim = 0.25;
  }
  themePreviewEngine.canvas = els.themePreviewCanvas;
  themePreviewEngine.stageEl = els.themePreviewCanvas.parentElement;
  themePreviewEngine.ctx = els.themePreviewCanvas.getContext('2d');
  return themePreviewEngine;
}

function renderThemeStudioCards() {
  if (els.mobileThemeGrid) {
    const curMob = getMobileTheme(state.settings.mobileTheme).id;
    els.mobileThemeGrid.innerHTML = MOBILE_THEMES.map((mt) => `
      <div role="radio" tabindex="0" aria-checked="${curMob === mt.id ? 'true' : 'false'}" class="theme-option-card theme-preset-card${curMob === mt.id ? ' active' : ''}" data-mobile-theme="${esc(mt.id)}">
        <div class="theme-concept-thumb">
          ${mt.conceptUrl
            ? `<img class="theme-concept-img" src="${esc(mt.conceptUrl)}" alt="${esc(mt.name)} 概念效果图" loading="lazy"><button type="button" class="theme-concept-inspect-btn" data-inspect-mobile-concept="${esc(mt.id)}" title="查看高清效果图">原画</button>`
            : '<div class="mobile-theme-minimal-preview" aria-hidden="true"></div>'}
        </div>
        <div class="theme-swatch-bar">${mt.swatches.map((c) => `<span style="background:${esc(c)}"></span>`).join('')}</div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(mt.name)}</span>
          <span class="theme-card-tag">${curMob === mt.id ? '使用中' : esc(mt.tag)}</span>
        </div>
        <div class="theme-card-desc">${esc(mt.desc)}</div>
      </div>
    `).join('');
  }
  if (els.mobileNoteStyleGrid) {
    const curNs = getMobileNoteStyle(state.settings.mobileNoteStyle).id;
    els.mobileNoteStyleGrid.innerHTML = MOBILE_NOTE_STYLES.map((ms) => `
      <button type="button" role="radio" aria-checked="${curNs === ms.id ? 'true' : 'false'}" class="theme-option-card${curNs === ms.id ? ' active' : ''}" data-mobile-note-style="${esc(ms.id)}">
        <div class="m8-note-thumb" aria-hidden="true">
          <span class="m8-note-thumb-bar is-${esc(ms.shape)}"></span>
          <span class="m8-note-thumb-bar is-${esc(ms.shape)} is-wide"></span>
        </div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(ms.name)}</span>
          <span class="theme-card-tag">${curNs === ms.id ? '使用中' : esc(ms.tag)}</span>
        </div>
        <div class="theme-card-desc">${esc(ms.desc)}</div>
      </button>
    `).join('');
  }
  if (!els.themePresetGrid || !els.noteSkinGrid || !els.holdStyleGrid) return;
  const s = state.settings;
  els.themePresetGrid.innerHTML = PLAY_THEMES.map((t) => `
    <div role="radio" tabindex="0" aria-checked="${s.playTheme === t.id ? 'true' : 'false'}" class="theme-option-card theme-preset-card${s.playTheme === t.id ? ' active' : ''}" data-play-theme="${esc(t.id)}">
      <div class="theme-concept-thumb">
        <img class="theme-concept-img" src="${esc(t.conceptUrl || '')}" alt="${esc(t.name)} 概念原画" loading="lazy">
        <button type="button" class="theme-concept-inspect-btn" data-inspect-concept="${esc(t.id)}" title="查看高清概念原画">原画</button>
      </div>
      <div class="theme-swatch-bar">${t.swatches.map((c) => `<span style="background:${esc(c)}"></span>`).join('')}</div>
      <div class="theme-card-top">
        <span class="theme-card-name">${esc(t.name)}</span>
        <span class="theme-card-tag">${s.playTheme === t.id ? '使用中' : esc(t.tag)}</span>
      </div>
      <div class="theme-card-desc">${esc(t.desc)}</div>
    </div>
  `).join('');

  if (els.deckStyleGrid) {
    els.deckStyleGrid.innerHTML = DECK_STYLES.map((d) => `
      <button type="button" role="radio" aria-checked="${s.deckStyle === d.id ? 'true' : 'false'}" class="theme-option-card${s.deckStyle === d.id ? ' active' : ''}" data-deck-style="${esc(d.id)}">
        <div class="deck-thumb deck-thumb-has-img" aria-hidden="true">
          <img class="deck-thumb-img" src="${esc(d.thumbUrl || '')}" alt="" loading="lazy">
        </div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(d.name)}</span>
          <span class="theme-card-tag">${s.deckStyle === d.id ? '使用中' : esc(d.tag)}</span>
        </div>
        <div class="theme-card-desc">${esc(d.desc)}</div>
      </button>
    `).join('');
  }

  if (els.feverStyleGrid) {
    els.feverStyleGrid.innerHTML = FEVER_STYLES.map((f) => `
      <button type="button" role="radio" aria-checked="${s.feverStyle === f.id ? 'true' : 'false'}" class="theme-option-card${s.feverStyle === f.id ? ' active' : ''}" data-fever-style="${esc(f.id)}">
        <div class="fever-thumb fever-thumb-has-img" aria-hidden="true">
          <img class="fever-thumb-img-full" src="${esc(f.thumbUrl || '')}" alt="" loading="lazy">
        </div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(f.name)}</span>
          <span class="theme-card-tag">${s.feverStyle === f.id ? '使用中' : esc(f.tag)}</span>
        </div>
        <div class="theme-card-desc">${esc(f.desc)}</div>
      </button>
    `).join('');
  }

  els.noteSkinGrid.innerHTML = NOTE_SKINS.map((n) => `
    <button type="button" role="radio" aria-checked="${s.noteSkin === n.id ? 'true' : 'false'}" class="theme-option-card${s.noteSkin === n.id ? ' active' : ''}" data-note-skin="${esc(n.id)}">
      <div class="skin-thumb skin-thumb-has-img skin-thumb-pair" aria-hidden="true">
        <img class="skin-thumb-img is-${esc(n.id)}" src="${esc(n.outerAssetUrl || n.assetUrl)}" alt="" loading="lazy">
        <img class="skin-thumb-img is-${esc(n.id)}" src="${esc(n.innerAssetUrl || n.assetUrl)}" alt="" loading="lazy">
      </div>
      <div class="theme-card-top">
        <span class="theme-card-name">${esc(n.name)}</span>
        <span class="theme-card-tag">${s.noteSkin === n.id ? '使用中' : '可选'}</span>
      </div>
      <div class="theme-card-desc">${esc(n.desc)}</div>
    </button>
  `).join('');

  els.holdStyleGrid.innerHTML = HOLD_STYLES.map((h) => `
    <button type="button" role="radio" aria-checked="${s.holdStyle === h.id ? 'true' : 'false'}" class="theme-option-card${s.holdStyle === h.id ? ' active' : ''}" data-hold-style="${esc(h.id)}">
      <div class="hold-thumb" aria-hidden="true"><span class="hold-thumb-bar is-${esc(h.id)}"></span></div>
      <div class="theme-card-top">
        <span class="theme-card-name">${esc(h.name)}</span>
        <span class="theme-card-tag">${s.holdStyle === h.id ? '使用中' : '可选'}</span>
      </div>
      <div class="theme-card-desc">${esc(h.desc)}</div>
    </button>
  `).join('');

  if (els.sideAlertGrid) {
    els.sideAlertGrid.innerHTML = SIDE_ALERT_STYLES.map((a) => `
      <button type="button" role="radio" aria-checked="${s.sideAlertStyle === a.id ? 'true' : 'false'}" class="theme-option-card${s.sideAlertStyle === a.id ? ' active' : ''}" data-side-alert="${esc(a.id)}">
        <div class="alert-thumb" aria-hidden="true">
          <span class="alert-thumb-chip is-${esc(a.id)}">${
            a.id === 'respect' ? 'SIDE TRACK' :
            a.id === 'arrow-wave' ? '◀◀◀  SIDE' :
            a.id === 'edge-glow' ? 'L-SIDE   R-SIDE' :
            '⚠ LEFT SIDE'
          }</span>
        </div>
        <div class="theme-card-top">
          <span class="theme-card-name">${esc(a.name)}</span>
          <span class="theme-card-tag">${s.sideAlertStyle === a.id ? '使用中' : '可选'}</span>
        </div>
        <div class="theme-card-desc">${esc(a.desc)}</div>
      </button>
    `).join('');
  }
}

function syncThemeStudioUi() {
  const t = getPlayTheme(state.settings.playTheme);
  const d = getDeckStyle(state.settings.deckStyle);
  const f = getFeverStyle(state.settings.feverStyle);
  const n = getNoteSkin(state.settings.noteSkin);
  const h = getHoldStyle(state.settings.holdStyle);
  const a = getSideAlertStyle(state.settings.sideAlertStyle);
  if (els.themeActiveSummary) {
    els.themeActiveSummary.textContent = `当前搭配：${t.name} · ${d.name} · ${f.name} · ${n.name} · ${h.name}`;
  }
  if (els.themePreviewSpeedLabel) {
    els.themePreviewSpeedLabel.textContent = `${state.settings.speed.toFixed(1)}x`;
  }
  if (els.themePreviewModeBtn) {
    els.themePreviewModeBtn.textContent = state.themePreviewMode === '6B' ? '切换 4B' : '切换 6B';
    els.themePreviewModeBtn.hidden = IS_MOBILE_PLATFORM;
  }
  if (IS_MOBILE_PLATFORM && els.themeActiveSummary) {
    const mt = getMobileTheme(state.settings.mobileTheme);
    const ms = getMobileNoteStyle(state.settings.mobileNoteStyle);
    els.themeActiveSummary.textContent = `当前手机舞台：${mt.name} · 音符：${ms.name}（${ms.tag}）`;
  }
  document.querySelectorAll('[data-mobile-note-style]').forEach((el) => {
    const act = el.dataset.mobileNoteStyle === getMobileNoteStyle(state.settings.mobileNoteStyle).id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (MOBILE_NOTE_STYLES.find((p) => p.id === el.dataset.mobileNoteStyle)?.tag || '可选');
  });
  document.querySelectorAll('[data-mobile-theme]').forEach((el) => {
    const act = el.dataset.mobileTheme === getMobileTheme(state.settings.mobileTheme).id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (MOBILE_THEMES.find((p) => p.id === el.dataset.mobileTheme)?.tag || '可选');
  });
  document.querySelectorAll('[data-play-theme]').forEach((el) => {
    const act = el.dataset.playTheme === t.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (PLAY_THEMES.find((p) => p.id === el.dataset.playTheme)?.tag || '可选');
  });
  document.querySelectorAll('[data-deck-style]').forEach((el) => {
    const act = el.dataset.deckStyle === d.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (DECK_STYLES.find((p) => p.id === el.dataset.deckStyle)?.tag || '可选');
  });
  document.querySelectorAll('[data-fever-style]').forEach((el) => {
    const act = el.dataset.feverStyle === f.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : (FEVER_STYLES.find((p) => p.id === el.dataset.feverStyle)?.tag || '可选');
  });
  document.querySelectorAll('[data-note-skin]').forEach((el) => {
    const act = el.dataset.noteSkin === n.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : '可选';
  });
  document.querySelectorAll('[data-hold-style]').forEach((el) => {
    const act = el.dataset.holdStyle === h.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : '可选';
  });
  document.querySelectorAll('[data-side-alert]').forEach((el) => {
    const act = el.dataset.sideAlert === a.id;
    el.classList.toggle('active', act);
    el.setAttribute('aria-checked', act ? 'true' : 'false');
    const tag = el.querySelector('.theme-card-tag');
    if (tag) tag.textContent = act ? '使用中' : '可选';
  });
  const pe = ensureThemePreviewEngine();
  if (pe) {
    pe.speed = clampNum(state.settings.speed, 1.2, 6.0, 2.8);
    pe.setKeyBindings(state.settings.keyBindings);
    pe.setMobileTheme(state.settings.mobileTheme || DEFAULT_MOBILE_THEME);
    pe.setMobileNoteStyle(state.settings.mobileNoteStyle || DEFAULT_MOBILE_NOTE_STYLE);
    if (IS_MOBILE_PLATFORM && pe.stageEl) {
      const mt = getMobileTheme(state.settings.mobileTheme);
      pe.stageEl.style.backgroundImage = mt.bgUrl ? `url("${mt.bgUrl}")` : '';
      pe.stageEl.style.backgroundSize = mt.bgUrl ? 'cover' : '';
      pe.stageEl.style.backgroundPosition = mt.bgUrl ? 'center' : '';
    }
    pe.setVisualStyle({
      playTheme: t.id,
      noteSkin: n.id,
      holdStyle: h.id,
      sideAlertStyle: a.id,
      deckStyle: d.id,
      feverStyle: f.id,
    });
    pe.renderFrame();
  }
}

function stopThemePreviewLoop() {
  if (state.themePreviewRaf) {
    cancelAnimationFrame(state.themePreviewRaf);
    state.themePreviewRaf = 0;
  }
}

function startThemePreviewLoop() {
  stopThemePreviewLoop();
  const pe = ensureThemePreviewEngine();
  if (!pe) return;
  const previewMode = IS_MOBILE_PLATFORM ? 'M8' : state.themePreviewMode;
  pe.chart = buildDemoPreviewChart(previewMode);
  pe.perspectiveTilt = IS_MOBILE_PLATFORM ? 38 : 0;
  pe.setMobileTheme(state.settings.mobileTheme || DEFAULT_MOBILE_THEME);
  pe.setMobileNoteStyle(state.settings.mobileNoteStyle || DEFAULT_MOBILE_NOTE_STYLE);
  pe.prepareNoteStates(0);
  pe.speed = clampNum(state.settings.speed, 1.2, 6.0, 2.8);
  pe.setKeyBindings(state.settings.keyBindings);
  pe.setVisualStyle({
    playTheme: state.settings.playTheme,
    noteSkin: state.settings.noteSkin,
    holdStyle: state.settings.holdStyle,
    sideAlertStyle: state.settings.sideAlertStyle,
    deckStyle: state.settings.deckStyle,
    feverStyle: state.settings.feverStyle,
  });
  pe.combo = 128;
  pe.judgedUnits = 10;
  pe.accSum = 10;
  pe.feverGauge = 64;
  pe.feverMult = 1;
  state.themePreviewStartTs = performance.now();

  const LOOP_MS = 6000;
  let lastElapsed = 0;
  let lastTs = state.themePreviewStartTs;
  let hitSeq = 0;

  const resetPreviewCycle = () => {
    pe.prepareNoteStates(0);
    pe.combo = 128;
    pe.judgedUnits = 10;
    pe.accSum = 10;
    pe.feverGauge = 64;
    pe.lanePressed.clear();
  };

  const triggerPreviewHit = (note, nowTs) => {
    note.headJudged = true;
    const isCritical = note.type === 'critical';
    const isHold = note.type === 'hold' || note.type === 'side_hold';
    const isMobilePrev = pe.chart?.mode === 'M8';
    const cycleMod = hitSeq++ % 5;
    let tier;
    if (isCritical) {
      tier = { label: 'CRITICAL!', tierKind: 'critical', key: 'j100', value: 1.0, color: '#fbbf24', breaksCombo: false };
    } else if (isMobilePrev) {
      tier = cycleMod === 3
        ? { label: 'GREAT', tierKind: 'great', key: 'j90', value: 0.8, color: '#ff69b4', breaksCombo: false }
        : cycleMod === 4
          ? { label: 'GOOD', tierKind: 'good', key: 'j70', value: 0.5, color: '#38bdf8', breaksCombo: false }
          : { label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false };
    } else {
      tier = cycleMod === 2
        ? { label: 'PERFECT 90%', tierKind: 'perfect', key: 'j90', value: 0.9, color: '#ffd24c', breaksCombo: false }
        : cycleMod === 3
          ? { label: 'GREAT 80%', tierKind: 'great', key: 'j80', value: 0.8, color: '#ff69b4', breaksCombo: false }
          : cycleMod === 4
            ? { label: 'GOOD 50%', tierKind: 'good', key: 'j50', value: 0.5, color: '#38bdf8', breaksCombo: false }
            : { label: 'MAX 100%', tierKind: 'max', key: 'j100', value: 1.0, color: '#ffe57f', breaksCombo: false };
    }

    pe.laneFlash.set(note.lane, 1.0);
    pe.combo += 1;
    pe.comboPulse = pe.reducedMotion ? 0.15 : 0.92;
    pe.feverGauge = (pe.feverGauge + (isCritical ? 9 : 4)) % 100;
    pe.judgePop = pe.buildJudgePop(
      tier.tierKind,
      tier.label,
      isCritical && !isMobilePrev ? 'EXACT 0ms' : '',
      '#ffe58f',
      nowTs,
    );
    pe._triggerHitVfx(note, tier, isCritical);

    if (isHold) {
      note.holding = true;
      pe.activeHolds.set(note.lane, note);
    }
  };

  const tick = (ts) => {
    if (state.view !== 'theme') {
      state.themePreviewRaf = 0;
      return;
    }
    const dtSec = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    const elapsed = (ts - state.themePreviewStartTs) % LOOP_MS;

    if (elapsed < lastElapsed) {
      resetPreviewCycle();
    }
    lastElapsed = elapsed;

    pe.currentSongMs = elapsed;
    pe.userOffsetMs = 0;
    // 平滑演示 Fever 从 0% → 100% 满槽并在后半程点亮 FEVER ×2
    const cycleRatio = elapsed / LOOP_MS;
    if (cycleRatio < 0.62) {
      pe.feverMult = 1;
      pe.feverGauge = Math.round((cycleRatio / 0.62) * 100);
    } else {
      pe.feverMult = 2;
      pe.feverGauge = 100;
    }

    // 自动在判定线触发真实击打特效、星芒、粒子、按键亮起与 Hold 持续光环
    for (const n of pe.notesState) {
      if (!n.headJudged && elapsed >= n.timeMs) {
        triggerPreviewHit(n, ts);
      } else if ((n.type === 'hold' || n.type === 'side_hold') && n.holding && elapsed >= (n.endMs ?? n.timeMs)) {
        n.holding = false;
        n.tailDone = true;
        pe.activeHolds.delete(n.lane);
        pe.laneFlash.set(n.lane, 0.72);
      }
    }

    pe.updateVisualEffects(dtSec);
    pe.renderFrame();
    state.themePreviewRaf = requestAnimationFrame(tick);
  };

  // 首帧快进至 1100ms 附近并预触发一颗特效，打开页面瞬间就能看到精致击打效果
  pe.currentSongMs = 700;
  for (const n of pe.notesState) {
    if (n.timeMs <= 700) {
      n.headJudged = true;
      if (n.timeMs >= 580) {
        triggerPreviewHit(n, state.themePreviewStartTs);
      }
    }
  }
  pe.renderFrame();
  state.themePreviewRaf = requestAnimationFrame(tick);
}


  function bindEvents() {
  // 主题与掉落样式工坊事件（点击整套主题一键联动底座 / Fever / 音符 / 长条 / 预警）
  const applyFullPlayTheme = (themeId) => {
    const t = getPlayTheme(themeId);
    state.settings.playTheme = t.id;
    if (t.preset) {
      state.settings.deckStyle = getDeckStyle(t.preset.deckStyle).id;
      state.settings.feverStyle = getFeverStyle(t.preset.feverStyle).id;
      state.settings.noteSkin = getNoteSkin(t.preset.noteSkin).id;
      state.settings.holdStyle = getHoldStyle(t.preset.holdStyle).id;
      state.settings.sideAlertStyle = getSideAlertStyle(t.preset.sideAlertStyle).id;
    }
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换整套主题：${t.name}（已联动配套底座、Fever 与音符）`);
  };
  let inspectingConceptThemeId = null;
  const openConceptPreview = (themeId) => {
    const t = getPlayTheme(themeId);
    inspectingConceptThemeId = t.id;
    els.conceptPreviewTitle.textContent = `${t.name} · 概念原画`;
    els.conceptPreviewDesc.textContent = t.desc;
    els.conceptPreviewImg.src = t.conceptUrl || '';
    els.conceptPreviewImg.alt = `${t.name} 整套概念设计原画`;
    if (!els.conceptPreviewDialog.open) els.conceptPreviewDialog.showModal();
  };
  els.conceptPreviewApplyBtn.addEventListener('click', () => {
    if (inspectingConceptThemeId) {
      if (inspectingConceptThemeId.startsWith('mobile-')) {
        state.settings.mobileTheme = getMobileTheme(inspectingConceptThemeId).id;
        applySettingsToEngineAndUi();
        saveSettings();
        showToast(`已切换手机主题：${getMobileTheme(state.settings.mobileTheme).name}`);
      } else {
        applyFullPlayTheme(inspectingConceptThemeId);
      }
    }
    els.conceptPreviewDialog.close();
  });
  els.mobileThemeQuickSelect?.addEventListener('change', () => {
    state.settings.mobileTheme = getMobileTheme(els.mobileThemeQuickSelect.value).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换手机舞台皮肤：${getMobileTheme(state.settings.mobileTheme).name}`);
  });
  els.mobileNoteStyleGrid?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-mobile-note-style]');
    if (!card) return;
    const ms = getMobileNoteStyle(card.dataset.mobileNoteStyle);
    state.settings.mobileNoteStyle = ms.id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换手机音符样式：${ms.name}（${ms.tag}）`);
  });
  els.mobileThemeGrid?.addEventListener('click', (e) => {
    const inspectBtn = e.target.closest('[data-inspect-mobile-concept]');
    if (inspectBtn) {
      e.stopPropagation();
      const mt = getMobileTheme(inspectBtn.dataset.inspectMobileConcept);
      if (!mt.conceptUrl) return;
      inspectingConceptThemeId = mt.id;
      els.conceptPreviewTitle.textContent = `${mt.name} · 概念原画`;
      els.conceptPreviewDesc.textContent = mt.desc;
      els.conceptPreviewImg.src = mt.conceptUrl;
      els.conceptPreviewImg.alt = `${mt.name} 手机横屏效果图`;
      if (!els.conceptPreviewDialog.open) els.conceptPreviewDialog.showModal();
      return;
    }
    const card = e.target.closest('[data-mobile-theme]');
    if (!card) return;
    state.settings.mobileTheme = getMobileTheme(card.dataset.mobileTheme).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换手机舞台皮肤：${getMobileTheme(state.settings.mobileTheme).name}`);
  });
  els.themePresetGrid.addEventListener('click', (e) => {
    const inspectBtn = e.target.closest('[data-inspect-concept]');
    if (inspectBtn) {
      e.stopPropagation();
      openConceptPreview(inspectBtn.dataset.inspectConcept);
      return;
    }
    const card = e.target.closest('[data-play-theme]');
    if (!card) return;
    applyFullPlayTheme(card.dataset.playTheme);
  });
  els.themePresetGrid.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    if (e.target.closest('[data-inspect-concept]')) return;
    const card = e.target.closest('[data-play-theme]');
    if (!card) return;
    e.preventDefault();
    applyFullPlayTheme(card.dataset.playTheme);
  });
  const previewStageEl = els.themePreviewCanvas?.parentElement;
  if (previewStageEl) {
    previewStageEl.addEventListener('contentvisibilityautostatechange', (ev) => {
      if (ev.skipped) stopThemePreviewLoop();
      else if (state.view === 'theme' && !document.hidden) startThemePreviewLoop();
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopThemePreviewLoop();
    else if (state.view === 'theme') startThemePreviewLoop();
  });
  if (els.deckStyleGrid) {
    els.deckStyleGrid.addEventListener('click', (e) => {
      const card = e.target.closest('[data-deck-style]');
      if (!card) return;
      state.settings.deckStyle = getDeckStyle(card.dataset.deckStyle).id;
      applySettingsToEngineAndUi();
      saveSettings();
      showToast(`已切换机台底座：${getDeckStyle(state.settings.deckStyle).name}`);
    });
  }
  if (els.feverStyleGrid) {
    els.feverStyleGrid.addEventListener('click', (e) => {
      const card = e.target.closest('[data-fever-style]');
      if (!card) return;
      state.settings.feverStyle = getFeverStyle(card.dataset.feverStyle).id;
      applySettingsToEngineAndUi();
      saveSettings();
      showToast(`已切换 Fever 能量槽：${getFeverStyle(state.settings.feverStyle).name}`);
    });
  }
  els.noteSkinGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-note-skin]');
    if (!card) return;
    state.settings.noteSkin = getNoteSkin(card.dataset.noteSkin).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换掉落音符：${getNoteSkin(state.settings.noteSkin).name}`);
  });
  els.holdStyleGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-hold-style]');
    if (!card) return;
    state.settings.holdStyle = getHoldStyle(card.dataset.holdStyle).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换长条样式：${getHoldStyle(state.settings.holdStyle).name}`);
  });
  els.sideAlertGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-side-alert]');
    if (!card) return;
    state.settings.sideAlertStyle = getSideAlertStyle(card.dataset.sideAlert).id;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast(`已切换侧键预警风格：${getSideAlertStyle(state.settings.sideAlertStyle).name}`);
  });
  els.themePreviewModeBtn.addEventListener('click', () => {
    state.themePreviewMode = state.themePreviewMode === '6B' ? '4B' : '6B';
    syncThemeStudioUi();
    startThemePreviewLoop();
  });
  els.themeResetBtn.addEventListener('click', () => {
    state.settings.playTheme = DEFAULT_VISUAL_STYLE.playTheme;
    state.settings.deckStyle = DEFAULT_VISUAL_STYLE.deckStyle;
    state.settings.feverStyle = DEFAULT_VISUAL_STYLE.feverStyle;
    state.settings.noteSkin = DEFAULT_VISUAL_STYLE.noteSkin;
    state.settings.holdStyle = DEFAULT_VISUAL_STYLE.holdStyle;
    state.settings.sideAlertStyle = DEFAULT_VISUAL_STYLE.sideAlertStyle;
    state.settings.mobileNoteStyle = DEFAULT_MOBILE_NOTE_STYLE;
    applySettingsToEngineAndUi();
    saveSettings();
    showToast('已恢复默认外观（森系枼绿 · 森系唱片台 · 森系花叶绽放 · 经典光条）');
  });
  const bindOffsetInput = (inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener('input', () => {
      state.settings.offset = clampNum(inputEl.value, -200, 200, DEFAULT_SETTINGS.offset);
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  bindOffsetInput(els.offsetRange);
  els.hitVolumeRange.addEventListener('input', () => {
    state.settings.hitVolume = Number(els.hitVolumeRange.value);
    engine.hitVolume = state.settings.hitVolume / 100;
    els.hitVolumeValue.textContent = `${state.settings.hitVolume}%`;
    saveSettings();
  });
  els.laneCoverRange.addEventListener('input', () => {
    state.settings.laneCover = Number(els.laneCoverRange.value);
    engine.laneCover = state.settings.laneCover / 100;
    els.laneCoverValue.textContent = `${state.settings.laneCover}%`;
    engine.renderFrame();
    saveSettings();
  });
  const bindScrollWarnInput = (inputEl) => {
    inputEl?.addEventListener('input', () => {
      state.settings.scrollWarnSec = Math.round(clampNum(inputEl.value, 0.5, 5.0, DEFAULT_SETTINGS.scrollWarnSec) * 10) / 10;
      applySettingsToEngineAndUi();
      saveSettings();
    });
  };
  bindScrollWarnInput(els.scrollWarnRange);
  bindScrollWarnInput(els.mobileScrollWarnRange);
  els.bgBrightnessRange.addEventListener('input', () => {
    state.settings.bgBrightness = clampNum(els.bgBrightnessRange.value, 0, 100, DEFAULT_SETTINGS.bgBrightness);
    applySettingsToEngineAndUi();
    saveSettings();
  });
  els.autoFeverCheck.addEventListener('change', () => {
    state.settings.autoFever = els.autoFeverCheck.checked;
    engine.autoFever = state.settings.autoFever;
    saveSettings();
  });
  els.hitSoundCheck.addEventListener('change', () => {
    state.settings.hitSound = els.hitSoundCheck.checked;
    engine.hitSound = state.settings.hitSound;
    saveSettings();
  });
  els.showJudgeHudCheck.addEventListener('change', () => {
    state.settings.showJudgeHud = els.showJudgeHudCheck.checked;
    els.pcJudgeFloat.hidden = !state.settings.showJudgeHud;
    saveSettings();
  });

  }

  return {
    renderThemeStudioCards,
    syncThemeStudioUi,
    stopThemePreviewLoop,
    startThemePreviewLoop,
    bindEvents,
  };
}
