// djxsl/js/trainer-view.js
// DJ.xsl v0.6 森系毛玻璃「键型练习」独立页签 UI + Canvas 渲染器 + 16 步自点网格 + 实时弱点热力诊断

import {
  BEATS_PER_MEASURE,
  MOBILE_PATTERN_CATALOG,
  MOBILE_TRAINER_CATEGORIES,
  PC_PATTERN_CATALOG,
  PC_TRAINER_CATEGORIES,
  PatternTrainerSession,
  TRAINER_SIDE_L,
  TRAINER_SIDE_R,
  createDefaultM8CustomGrid,
  createDefaultPcCustomGrid,
  evaluatePatternDifficulty,
  isSideLane,
  loadTrainerHistory,
} from './trainer-engine.js?v=7';

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const FORMAT_KEY = (code) => {
  const m = {
    ShiftLeft: 'L⇧', ShiftRight: 'R⇧', ControlLeft: 'LC', ControlRight: 'RC',
    Space: 'SPC', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  };
  const s = String(code || '');
  if (m[s]) return m[s];
  if (s.startsWith('Key') && s.length === 4) return s.slice(3).toUpperCase();
  if (s.startsWith('Digit') && s.length === 6) return s.slice(5);
  return s.slice(0, 4).toUpperCase() || '?';
};

export class TrainerViewController {
  constructor({ platform = 'pc', getSettings = () => ({}), onStatus = () => {}, onTiltChange = null } = {}) {
    this.platform = platform === 'mobile' ? 'mobile' : 'pc';
    this.isMobile = this.platform === 'mobile';
    this.getSettings = getSettings;
    this.onStatus = onStatus;
    this.onTiltChange = onTiltChange;

    this.session = new PatternTrainerSession({
      onEvent: (type, payload) => this._handleSessionEvent(type, payload),
    });
    this.session.params.platform = this.platform;
    this.session.params.patternId = this.isMobile ? 'm_trill' : 'single_stairs';
    this.session.params.bpm = this.isMobile ? 128 : 125;

    this.activeCategory = this.isMobile ? 'm_basic' : 'basic';
    this.scrollSpeed = 3.2; // 独立流速倍率
    this.perspectiveTilt = this.isMobile ? 42 : 0;
    this._persp = null;
    this.active = false;
    this.rafId = 0;
    this.lastJudgePop = null;
    this.hitFlashes = [];
    this.reducedMotion = Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    this.activePointers = new Map(); // pointerId -> lane
    this.customGridMode = this.isMobile ? 'm8' : '4B';
    this.customGridNoteType = 'tap';

    this.els = {};
    this._boundKeyDown = (e) => this._onKeyDown(e);
    this._boundKeyUp = (e) => this._onKeyUp(e);
  }

  mount() {
    const ids = [
      'trainerCategoryTabs', 'trainerPatternList', 'trainerPatternDesc', 'trainerDiffBadge',
      'trainerModeGroup', 'trainerKeyModeGroup', 'trainerBpmRange', 'trainerBpmVal',
      'trainerSpeedRange', 'trainerSpeedVal', 'trainerSubdivSelect', 'trainerDiffLevelSelect',
      'trainerJudgeTierSelect', 'trainerDrillMeasuresSelect', 'trainerRampRow', 'trainerMeasuresRow',
      'trainerRampStartInput', 'trainerRampMaxInput', 'trainerRampStepInput',
      'trainerSideCheck', 'trainerSideOptions', 'trainerSideDensityRange', 'trainerSideDensityVal',
      'trainerMirrorCheck', 'trainerSwingRange', 'trainerSwingVal', 'trainerShuffleCheck',
      'trainerMetronomeCheck', 'trainerStrictSideCheck', 'trainerLaneMasks', 'trainerLanePresets',
      'trainerVoicePackSelect', 'trainerVoiceBgCheck',
      'trainerBtnCustomGrid', 'trainerBtnStart', 'trainerBtnPause', 'trainerBtnStop',
      'trainerCanvasBox', 'trainerCanvas', 'trainerHudCanvas', 'trainerMobIdleCta',
      'trainerTiltRow', 'trainerTiltRange', 'trainerTiltVal',
      'trainerHudBpm', 'trainerHudAcc', 'trainerHudCombo', 'trainerHudMeasure',
      'trainerHudBreak', 'trainerLaneHeatmap', 'trainerWeakestHint', 'trainerHistorySvg',
      'trainerPcOnlyControls', 'trainerMobileNoteTip', 'trainerLastSummary',
      'trainerCustomGridDialog', 'trainerGridTable', 'trainerGridTypeRow',
      'trainerGridClearBtn', 'trainerGridPresetBtn', 'trainerGridApplyBtn',
      'trainerWorkbench',
      'trainerMobOpenDrawerBtn', 'trainerMobDrawerBackdrop', 'trainerMobDrawerHeader',
      'trainerMobCloseDrawerBtn',
    ];
    for (const id of ids) this.els[id] = document.getElementById(id);
    if (!this.els.trainerCanvas) return;

    this._renderCategories();
    this._renderPatterns();
    this._renderLaneMasks();
    this._updateDifficultyBadge();
    this._updateHistoryChart();
    this._updateModeVisibility();
    this._syncAudioAndKeybindings();
    // 平台默认策略：PC 默认开启完整原声「酱~」+ 每小节一次背景声；手机默认关闭可一键切换
    this.session.audio.voicePack = this.isMobile ? 'off' : 'jiang';
    this.session.audio.voiceBgEnabled = !this.isMobile;
    if (this.els.trainerVoicePackSelect) this.els.trainerVoicePackSelect.value = this.session.audio.voicePack;
    if (this.els.trainerVoiceBgCheck) this.els.trainerVoiceBgCheck.checked = this.session.audio.voiceBgEnabled;
    this._bindEvents();
    this._renderCanvas();
  }

  activate() {
    this.active = true;
    this._syncAudioAndKeybindings();
    if (this.session.audio.voicePack && this.session.audio.voicePack !== 'off') {
      this.session.audio.preloadVoices();
    }
    window.addEventListener('keydown', this._boundKeyDown);
    window.addEventListener('keyup', this._boundKeyUp);
    this._renderLaneMasks();
    this._updateDifficultyBadge();
    this._updateHistoryChart();
    this._startLoop();
  }

  deactivate() {
    this.active = false;
    window.removeEventListener('keydown', this._boundKeyDown);
    window.removeEventListener('keyup', this._boundKeyUp);
    if (this.session.clock.isRunning()) {
      this.session.stop(true);
    }
    this.activePointers.clear();
    if (this.isMobile) this._setMobileDrawerOpen(false);
    this._applyPerspectiveCanvasStyle(null);
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  _syncAudioAndKeybindings() {
    const s = this.getSettings() || {};
    this.session.audio.hitsoundPack = (s.hitsoundPack && s.hitsoundPack !== 'auto') ? s.hitsoundPack : 'forest-crisp';
    this.session.audio.hitsoundVolume = clamp((Number(s.hitVolume) || 70) / 100, 0, 1);
    this.session.params.audioOffsetMs = Number(s.offset) || 0;
    this.session.audio.hitsoundEnabled = s.hitSound !== false;
    if (this.isMobile) {
      const tilt = Number(s.perspectiveTilt);
      this.perspectiveTilt = Number.isFinite(tilt) ? clamp(tilt, 0, 52) : 42;
      if (this.els.trainerTiltRange) this.els.trainerTiltRange.value = String(this.perspectiveTilt);
      if (this.els.trainerTiltVal) this.els.trainerTiltVal.textContent = `${Math.round(this.perspectiveTilt)}°`;
    } else {
      this.perspectiveTilt = 0;
    }
  }

  _getKeyMap() {
    const s = this.getSettings() || {};
    const kb = s.keyBindings || {};
    if (this.session.params.keyMode === 6) {
      const main = Array.isArray(kb['6B']) && kb['6B'].length === 6 ? kb['6B'] : ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'];
      const side = Array.isArray(kb.side6B) && kb.side6B.length === 2 ? kb.side6B : ['ShiftLeft', 'ShiftRight'];
      return { main, side };
    }
    const main = Array.isArray(kb['4B']) && kb['4B'].length === 4 ? kb['4B'] : ['KeyD', 'KeyF', 'KeyJ', 'KeyK'];
    const side = Array.isArray(kb.side4B) && kb.side4B.length === 2 ? kb.side4B : ['ShiftLeft', 'ShiftRight'];
    return { main, side };
  }

  _laneFromCode(code) {
    if (this.isMobile) return null;
    const { main, side } = this._getKeyMap();
    const mi = main.indexOf(code);
    if (mi >= 0) return mi;
    if (code === side[0]) return TRAINER_SIDE_L;
    if (code === side[1]) return TRAINER_SIDE_R;
    return null;
  }

  _renderCategories() {
    const cats = this.isMobile ? MOBILE_TRAINER_CATEGORIES : PC_TRAINER_CATEGORIES;
    if (!this.els.trainerCategoryTabs) return;
    this.els.trainerCategoryTabs.innerHTML = cats.map((c) => `
      <button type="button" class="hall-tab${c.id === this.activeCategory ? ' active' : ''}" data-tcat="${c.id}">${c.name}</button>
    `).join('');
  }

  _renderPatterns() {
    const cat = this.isMobile ? MOBILE_PATTERN_CATALOG : PC_PATTERN_CATALOG;
    const list = cat.filter((p) => p.cat === this.activeCategory);
    if (!this.els.trainerPatternList) return;
    this.els.trainerPatternList.innerHTML = list.map((p) => {
      const evalRes = evaluatePatternDifficulty({
        platform: this.platform,
        keyMode: `${this.session.params.keyMode}B`,
        patternId: p.id,
        bpm: p.bpm,
        subdivision: this.session.params.subdivision,
        difficulty: this.session.params.difficulty,
        sideEnabled: this.session.params.sideEnabled,
        sideDensity: this.session.params.sideDensity,
      });
      const active = this.session.params.patternId === p.id;
      const fingerTag = this.isMobile ? `${p.fingers || 2}指${(p.fingers || 2) >= 4 ? '魔王' : ''} · ` : '';
      return `
        <button type="button" class="trainer-pattern-card${active ? ' active' : ''}" data-tpat="${p.id}">
          <div class="trainer-pat-head">
            <span class="trainer-pat-name">${p.name}</span>
            <span class="trainer-tier-chip is-${evalRes.tier === '入门' ? 'easy' : evalRes.tier === '进阶' ? 'mid' : evalRes.tier === '高难' ? 'high' : 'boss'}">Lv.${evalRes.score.toFixed(1)}</span>
          </div>
          <div class="trainer-pat-meta">${fingerTag}推荐 ${p.bpm} BPM · ${evalRes.tier}</div>
        </button>
      `;
    }).join('');
    const cur = cat.find((p) => p.id === this.session.params.patternId);
    if (cur && this.els.trainerPatternDesc) this.els.trainerPatternDesc.textContent = cur.desc;
  }

  _renderLaneMasks() {
    if (!this.els.trainerLaneMasks) return;
    if (this.isMobile) {
      this.els.trainerLaneMasks.innerHTML = '<span class="trainer-mobile-tip">M8 横屏 8 轨 · 支持双指点击与滑动 Catch</span>';
      return;
    }
    const km = this.session.params.keyMode;
    const { main, side } = this._getKeyMap();
    const mask = this.session.params.enabledMainLanes;
    const btns = [];
    btns.push(`<button type="button" class="trainer-lane-chip is-side${this.session.params.sideEnabled && this.session.params.sideLEnabled ? ' active' : ''}" data-tmask="L">${FORMAT_KEY(side[0])}</button>`);
    for (let i = 0; i < km; i++) {
      btns.push(`<button type="button" class="trainer-lane-chip${mask[i] !== false ? ' active' : ''}" data-tmask="${i}">${FORMAT_KEY(main[i])}</button>`);
    }
    btns.push(`<button type="button" class="trainer-lane-chip is-side${this.session.params.sideEnabled && this.session.params.sideREnabled ? ' active' : ''}" data-tmask="R">${FORMAT_KEY(side[1])}</button>`);
    this.els.trainerLaneMasks.innerHTML = btns.join('');
  }

  _updateDifficultyBadge() {
    const res = evaluatePatternDifficulty({
      platform: this.platform,
      keyMode: `${this.session.params.keyMode}B`,
      patternId: this.session.params.patternId,
      bpm: this.session.clock.isRunning() ? this.session.currentBpm : this.session.params.bpm,
      subdivision: this.session.params.subdivision,
      difficulty: this.session.params.difficulty,
      sideEnabled: this.session.params.sideEnabled,
      sideDensity: this.session.params.sideDensity,
    });
    if (this.els.trainerDiffBadge) {
      this.els.trainerDiffBadge.textContent = `${res.name} · 难度 Lv.${res.score.toFixed(1)} (${res.tier}) · 约 ${res.npsEst} NPS`;
    }
    if (this.els.trainerMobIdleCta) {
      this.els.trainerMobIdleCta.textContent = `▶ 开始练习 · ${res.name}`;
      this.els.trainerMobIdleCta.hidden = !this.isMobile || this.session.clock.isRunning();
    }
  }

  _setMobileDrawerOpen(open, tab) {
    if (!this.isMobile || !this.els.trainerWorkbench) return;
    if (tab) {
      this.els.trainerWorkbench.dataset.mdtab = tab;
      this.els.trainerMobDrawerHeader?.querySelectorAll('[data-mdtab]').forEach((b) => {
        b.classList.toggle('active', b.dataset.mdtab === tab);
      });
    }
    const isOpen = Boolean(open);
    this.els.trainerWorkbench.classList.toggle('is-mobile-drawer-open', isOpen);
    if (this.els.trainerMobDrawerBackdrop) this.els.trainerMobDrawerBackdrop.hidden = !isOpen;
    if (this.els.trainerMobDrawerHeader) this.els.trainerMobDrawerHeader.hidden = !isOpen;
  }

  _updateModeVisibility() {
    const m = this.session.drillMode;
    if (this.els.trainerRampRow) this.els.trainerRampRow.hidden = m !== 'auto_ramp';
    if (this.els.trainerMeasuresRow) this.els.trainerMeasuresRow.hidden = m !== 'measure_drill';
    if (this.els.trainerPcOnlyControls) this.els.trainerPcOnlyControls.hidden = this.isMobile;
    if (this.els.trainerKeyModeGroup) this.els.trainerKeyModeGroup.hidden = this.isMobile;
    if (this.els.trainerMobileNoteTip) this.els.trainerMobileNoteTip.hidden = !this.isMobile;
    if (this.els.trainerTiltRow) this.els.trainerTiltRow.hidden = !this.isMobile;
    if (this.els.trainerMobIdleCta) this.els.trainerMobIdleCta.hidden = !this.isMobile || this.session.clock.isRunning();
    if (this.els.trainerSideOptions) this.els.trainerSideOptions.hidden = this.isMobile || !this.session.params.sideEnabled;
  }

  _updateDiagnosticsUi() {
    const j = this.session.judge;
    if (this.els.trainerHudBpm) this.els.trainerHudBpm.textContent = `${Math.round(this.session.currentBpm)}`;
    if (this.els.trainerHudAcc) this.els.trainerHudAcc.textContent = `${j.getAccuracy().toFixed(2)}%`;
    if (this.els.trainerHudCombo) this.els.trainerHudCombo.textContent = String(j.combo);
    if (this.els.trainerHudBreak) this.els.trainerHudBreak.textContent = String(j.breaks);

    if (this.els.trainerLaneHeatmap) {
      const lanes = this.isMobile
        ? [0, 1, 2, 3, 4, 5, 6, 7]
        : [TRAINER_SIDE_L, ...Array.from({ length: this.session.params.keyMode }, (_, i) => i), TRAINER_SIDE_R];
      const { main, side } = this._getKeyMap();
      const cells = lanes.map((l) => {
        const st = j.laneStats.get(l);
        const acc = st && st.total ? (st.pctSum / st.total) : 100;
        const label = this.isMobile ? `${l + 1}` : (l === TRAINER_SIDE_L ? FORMAT_KEY(side[0]) : l === TRAINER_SIDE_R ? FORMAT_KEY(side[1]) : FORMAT_KEY(main[l]));
        const cls = !st || !st.total ? 'is-idle' : acc >= 97 ? 'is-good' : acc >= 90 ? 'is-warn' : 'is-bad';
        return `<div class="trainer-heat-cell ${cls}"><span class="hc-key">${label}</span><span class="hc-acc">${st && st.total ? `${acc.toFixed(0)}%` : '—'}</span><span class="hc-fs">${st && st.breaks ? `B${st.breaks}` : ''}</span></div>`;
      });
      this.els.trainerLaneHeatmap.innerHTML = cells.join('');
    }
    if (this.els.trainerWeakestHint) {
      const weak = j.getWeakestLanes(2);
      if (!weak.length) {
        this.els.trainerWeakestHint.textContent = '开始练习后实时诊断薄弱轨道与偏快/偏慢倾向。';
      } else {
        const desc = weak.map((w) => {
          const name = isSideLane(w.lane) ? (w.lane === TRAINER_SIDE_L ? 'L侧' : 'R侧') : `轨${w.lane + 1}`;
          const bias = w.meanMs < -4 ? '偏快' : w.meanMs > 4 ? '偏慢' : '稳定';
          return `${name} ${w.acc.toFixed(1)}% (${bias} ${w.meanMs >= 0 ? '+' : ''}${w.meanMs.toFixed(1)}ms)`;
        }).join(' · ');
        this.els.trainerWeakestHint.textContent = `弱点关注：${desc}`;
      }
    }
  }

  _updateHistoryChart() {
    if (!this.els.trainerHistorySvg) return;
    const all = loadTrainerHistory().filter((h) => h.patternId === this.session.params.patternId).slice(-14);
    if (all.length < 1) {
      this.els.trainerHistorySvg.innerHTML = '<text x="110" y="34" text-anchor="middle" fill="#6b7455" font-size="11">暂无此键型练习记录</text>';
      return;
    }
    const W = 220;
    const H = 64;
    const bpms = all.map((x) => Number(x.bpm) || 120);
    const minB = Math.min(...bpms) - 8;
    const maxB = Math.max(...bpms) + 8;
    const span = Math.max(10, maxB - minB);
    const pts = all.map((x, idx) => {
      const px = all.length === 1 ? W / 2 : 12 + (idx / (all.length - 1)) * (W - 24);
      const py = H - 14 - (((Number(x.bpm) || 120) - minB) / span) * (H - 26);
      return [px, py, x];
    });
    const pathD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const dots = pts.map(([x, y, item]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.2" fill="#6f7d3d"><title>${item.bpm} BPM · ${item.accuracy}%</title></circle>`).join('');
    this.els.trainerHistorySvg.innerHTML = `
      <path d="${pathD}" fill="none" stroke="#8a9a4e" stroke-width="2" stroke-linejoin="round"/>
      ${dots}
      <text x="6" y="12" fill="#5c6648" font-size="9.5">最高 ${Math.max(...bpms)} BPM</text>
    `;
  }

  _bindEvents() {
    this.els.trainerCategoryTabs?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tcat]');
      if (!btn) return;
      this.activeCategory = btn.dataset.tcat;
      this._renderCategories();
      const cat = this.isMobile ? MOBILE_PATTERN_CATALOG : PC_PATTERN_CATALOG;
      const first = cat.find((p) => p.cat === this.activeCategory);
      if (first) {
        this.session.params.patternId = first.id;
        this.session.params.bpm = first.bpm;
        if (this.els.trainerBpmRange) this.els.trainerBpmRange.value = String(first.bpm);
        if (this.els.trainerBpmVal) this.els.trainerBpmVal.textContent = String(first.bpm);
      }
      this._renderPatterns();
      this._updateDifficultyBadge();
      this._updateHistoryChart();
    });

    this.els.trainerPatternList?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tpat]');
      if (!btn) return;
      const pid = btn.dataset.tpat;
      const cat = this.isMobile ? MOBILE_PATTERN_CATALOG : PC_PATTERN_CATALOG;
      const item = cat.find((p) => p.id === pid);
      if (!item) return;
      this.session.params.patternId = item.id;
      this.session.params.bpm = item.bpm;
      if (this.els.trainerBpmRange) this.els.trainerBpmRange.value = String(item.bpm);
      if (this.els.trainerBpmVal) this.els.trainerBpmVal.textContent = String(item.bpm);
      this._renderPatterns();
      this._updateDifficultyBadge();
      this._updateHistoryChart();
      if (pid === 'custom' || pid === 'm_custom') this._openCustomGridDialog();
    });

    this.els.trainerModeGroup?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tmode]');
      if (!btn) return;
      this.session.drillMode = btn.dataset.tmode;
      this.els.trainerModeGroup.querySelectorAll('[data-tmode]').forEach((b) => b.classList.toggle('active', b === btn));
      this._updateModeVisibility();
    });

    this.els.trainerKeyModeGroup?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tkm]');
      if (!btn) return;
      const km = Number(btn.dataset.tkm) === 6 ? 6 : 4;
      this.session.params.keyMode = km;
      this.session.params.enabledMainLanes = Array(km).fill(true);
      this.els.trainerKeyModeGroup.querySelectorAll('[data-tkm]').forEach((b) => b.classList.toggle('active', b === btn));
      this._renderLaneMasks();
      this._renderPatterns();
      this._updateDifficultyBadge();
      if (this.session.clock.isRunning()) this.session.start();
    });

    this.els.trainerBpmRange?.addEventListener('input', () => {
      const v = Number(this.els.trainerBpmRange.value) || 125;
      if (this.els.trainerBpmVal) this.els.trainerBpmVal.textContent = String(v);
      this.session.adjustLiveBpm(v - (this.session.clock.isRunning() ? this.session.currentBpm : this.session.params.bpm));
      this._updateDifficultyBadge();
    });

    this.els.trainerSpeedRange?.addEventListener('input', () => {
      this.scrollSpeed = Number(this.els.trainerSpeedRange.value) || 3.2;
      if (this.els.trainerSpeedVal) this.els.trainerSpeedVal.textContent = `${this.scrollSpeed.toFixed(1)}x`;
    });

    this.els.trainerTiltRange?.addEventListener('input', () => {
      const deg = clamp(Number(this.els.trainerTiltRange.value) || 0, 0, 52);
      this.perspectiveTilt = deg;
      if (this.els.trainerTiltVal) this.els.trainerTiltVal.textContent = `${Math.round(deg)}°`;
      if (typeof this.onTiltChange === 'function') this.onTiltChange(deg);
    });

    this.els.trainerSubdivSelect?.addEventListener('change', () => {
      this.session.params.subdivision = Number(this.els.trainerSubdivSelect.value) || 4;
      this._renderPatterns();
      this._updateDifficultyBadge();
    });
    this.els.trainerDiffLevelSelect?.addEventListener('change', () => {
      this.session.params.difficulty = Number(this.els.trainerDiffLevelSelect.value) || 2;
      this._renderPatterns();
      this._updateDifficultyBadge();
    });
    this.els.trainerJudgeTierSelect?.addEventListener('change', () => {
      this.session.judge.tier = this.els.trainerJudgeTierSelect.value || 'normal';
    });
    this.els.trainerDrillMeasuresSelect?.addEventListener('change', () => {
      this.session.drillTargetMeasures = Number(this.els.trainerDrillMeasuresSelect.value) || 16;
    });
    this.els.trainerRampStartInput?.addEventListener('change', () => { this.session.rampStartBpm = clamp(Number(this.els.trainerRampStartInput.value) || 110, 50, 260); });
    this.els.trainerRampMaxInput?.addEventListener('change', () => { this.session.rampMaxBpm = clamp(Number(this.els.trainerRampMaxInput.value) || 185, 60, 280); });
    this.els.trainerRampStepInput?.addEventListener('change', () => { this.session.rampStepBpm = clamp(Number(this.els.trainerRampStepInput.value) || 5, 1, 20); });

    this.els.trainerSideCheck?.addEventListener('change', () => {
      this.session.params.sideEnabled = Boolean(this.els.trainerSideCheck.checked);
      this._updateModeVisibility();
      this._renderLaneMasks();
      this._renderPatterns();
      this._updateDifficultyBadge();
    });
    this.els.trainerSideDensityRange?.addEventListener('input', () => {
      const v = clamp(Number(this.els.trainerSideDensityRange.value) || 0, 0, 1);
      this.session.params.sideDensity = v;
      if (this.els.trainerSideDensityVal) this.els.trainerSideDensityVal.textContent = `${Math.round(v * 100)}%`;
      this._updateDifficultyBadge();
    });
    this.els.trainerMirrorCheck?.addEventListener('change', () => { this.session.params.mirror = Boolean(this.els.trainerMirrorCheck.checked); });
    this.els.trainerShuffleCheck?.addEventListener('change', () => { this.session.params.shuffleEvery4Measures = Boolean(this.els.trainerShuffleCheck.checked); });
    this.els.trainerSwingRange?.addEventListener('input', () => {
      const v = clamp(Number(this.els.trainerSwingRange.value) || 0, 0, 0.5);
      this.session.params.swingRatio = v;
      if (this.els.trainerSwingVal) this.els.trainerSwingVal.textContent = `${Math.round(v * 100)}%`;
    });
    this.els.trainerMetronomeCheck?.addEventListener('change', () => { this.session.audio.metronomeEnabled = Boolean(this.els.trainerMetronomeCheck.checked); });
    this.els.trainerVoicePackSelect?.addEventListener('change', () => {
      const val = this.els.trainerVoicePackSelect.value || 'off';
      this.session.audio.voicePack = val;
      if (val !== 'off') {
        this.session.audio.playVoicePreview(val);
      }
    });
    this.els.trainerVoiceBgCheck?.addEventListener('change', () => {
      this.session.audio.voiceBgEnabled = Boolean(this.els.trainerVoiceBgCheck.checked);
    });
    this.els.trainerStrictSideCheck?.addEventListener('change', () => { this.session.judge.strictSideBreak = Boolean(this.els.trainerStrictSideCheck.checked); });

    this.els.trainerLaneMasks?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tmask]');
      if (!btn || this.isMobile) return;
      const m = btn.dataset.tmask;
      if (m === 'L') this.session.params.sideLEnabled = !this.session.params.sideLEnabled;
      else if (m === 'R') this.session.params.sideREnabled = !this.session.params.sideREnabled;
      else {
        const idx = Number(m);
        const cur = this.session.params.enabledMainLanes;
        cur[idx] = cur[idx] === false;
        if (!cur.some(Boolean)) cur[idx] = true;
      }
      this._renderLaneMasks();
    });

    this.els.trainerLanePresets?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tpreset]');
      if (!btn || this.isMobile) return;
      const preset = btn.dataset.tpreset;
      const km = this.session.params.keyMode;
      const half = km / 2;
      this.session.params.enabledMainLanes = Array.from({ length: km }, (_, i) => {
        if (preset === 'left') return i < half;
        if (preset === 'right') return i >= half;
        if (preset === 'inner') return i === half - 1 || i === half;
        if (preset === 'outer') return i === 0 || i === km - 1;
        return true;
      });
      if (preset === 'left') { this.session.params.sideLEnabled = true; this.session.params.sideREnabled = false; }
      else if (preset === 'right') { this.session.params.sideLEnabled = false; this.session.params.sideREnabled = true; }
      else { this.session.params.sideLEnabled = true; this.session.params.sideREnabled = true; }
      this._renderLaneMasks();
    });

    this.els.trainerBtnCustomGrid?.addEventListener('click', () => this._openCustomGridDialog());
    this.els.trainerBtnStart?.addEventListener('click', () => {
      this._syncAudioAndKeybindings();
      if (this.isMobile) this._setMobileDrawerOpen(false);
      this.session.start();
    });
    this.els.trainerBtnPause?.addEventListener('click', () => this.session.togglePause());
    this.els.trainerBtnStop?.addEventListener('click', () => this.session.stop(true));

    // 手机横屏浮窗与顶栏快捷控制
    this.els.trainerMobOpenDrawerBtn?.addEventListener('click', () => {
      if (this.session.clock.isRunning() && !this.session.clock.isPaused()) {
        this.session.togglePause();
      }
      this._setMobileDrawerOpen(true, this.els.trainerWorkbench?.dataset.mdtab || 'patterns');
    });
    this.els.trainerMobCloseDrawerBtn?.addEventListener('click', () => this._setMobileDrawerOpen(false));
    this.els.trainerMobDrawerBackdrop?.addEventListener('click', () => this._setMobileDrawerOpen(false));
    this.els.trainerMobDrawerHeader?.querySelectorAll('[data-mdtab]').forEach((btn) => {
      btn.addEventListener('click', () => this._setMobileDrawerOpen(true, btn.dataset.mdtab));
    });
    this.els.trainerMobIdleCta?.addEventListener('click', () => {
      this._syncAudioAndKeybindings();
      this._setMobileDrawerOpen(false);
      this.session.start();
    });

    // 多点触控支持（Mobile M8 逆透视精准命中 + PC 鼠标也可点击调试）
    const stageEl = this.els.trainerCanvasBox || this.els.trainerCanvas;
    const laneAtPoint = (ev) => {
      const r = stageEl.getBoundingClientRect();
      const sx = ev.clientX - r.left;
      const sy = ev.clientY - r.top;
      const persp = this._persp || this._computePerspectiveConfig(r.width, r.height);
      const pt = this._mapStagePointToPlane(sx, sy, persp);
      const g = this._getGeometry(persp.planeW, persp.planeH, persp);
      if (this.isMobile) {
        if (pt.x < g.left || pt.x > g.right) return null;
        return clamp(Math.floor((pt.x - g.left) / g.laneW), 0, 7);
      }
      if (pt.x >= g.sideLeftX && pt.x <= g.sideLeftX + g.sideW) return TRAINER_SIDE_L;
      if (pt.x >= g.sideRightX && pt.x <= g.sideRightX + g.sideW) return TRAINER_SIDE_R;
      if (pt.x >= g.left && pt.x <= g.right) return clamp(Math.floor((pt.x - g.left) / g.laneW), 0, this.session.params.keyMode - 1);
      return null;
    };
    stageEl.addEventListener('pointerdown', (ev) => {
      if (ev.target?.closest?.('button')) return;
      const lane = laneAtPoint(ev);
      if (lane === null) return;
      ev.preventDefault();
      try { stageEl.setPointerCapture(ev.pointerId); } catch {}
      this.activePointers.set(ev.pointerId, lane);
      this.session.handleLanePress(lane);
    });
    stageEl.addEventListener('pointermove', (ev) => {
      if (!this.activePointers.has(ev.pointerId)) return;
      const prev = this.activePointers.get(ev.pointerId);
      const lane = laneAtPoint(ev);
      if (lane !== null && lane !== prev) {
        this.activePointers.set(ev.pointerId, lane);
        this.session.handleLaneRelease(prev);
        if (this.isMobile) this.session.handleLaneSlide(lane);
        else this.session.handleLanePress(lane);
      } else if (lane !== null && this.isMobile) {
        this.session.handleLaneSlide(lane);
      }
    });
    const endPtr = (ev) => {
      const lane = this.activePointers.get(ev.pointerId);
      if (lane === undefined) return;
      this.activePointers.delete(ev.pointerId);
      this.session.handleLaneRelease(lane);
    };
    stageEl.addEventListener('pointerup', endPtr);
    stageEl.addEventListener('pointercancel', endPtr);

    // 16 步自定义网格弹窗事件
    this.els.trainerGridTypeRow?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-gtype]');
      if (!btn) return;
      this.customGridNoteType = btn.dataset.gtype;
      this.els.trainerGridTypeRow.querySelectorAll('[data-gtype]').forEach((b) => b.classList.toggle('active', b === btn));
    });
    this.els.trainerGridClearBtn?.addEventListener('click', () => {
      if (this.isMobile) this.session.params.m8CustomGridNotes = [];
      else this.session.params.customGridNotes = [];
      this._renderCustomGridTable();
    });
    this.els.trainerGridPresetBtn?.addEventListener('click', () => {
      if (this.isMobile) this.session.params.m8CustomGridNotes = createDefaultM8CustomGrid();
      else this.session.params.customGridNotes = createDefaultPcCustomGrid();
      this._renderCustomGridTable();
    });
    this.els.trainerGridApplyBtn?.addEventListener('click', () => {
      this.session.params.patternId = this.isMobile ? 'm_custom' : 'custom';
      this.activeCategory = this.isMobile ? 'm_custom' : 'ln_side';
      this._renderCategories();
      this._renderPatterns();
      this._updateDifficultyBadge();
      this.els.trainerCustomGridDialog?.close();
      this.onStatus('已应用自点 16 步键型网格！');
    });
  }

  _openCustomGridDialog() {
    if (!this.els.trainerCustomGridDialog) return;
    if (this.els.trainerGridTypeRow) this.els.trainerGridTypeRow.hidden = !this.isMobile;
    this._renderCustomGridTable();
    try { this.els.trainerCustomGridDialog.showModal(); } catch { this.els.trainerCustomGridDialog.setAttribute('open', ''); }
  }

  _renderCustomGridTable() {
    if (!this.els.trainerGridTable) return;
    const isMob = this.isMobile;
    const km = this.session.params.keyMode;
    const rows = isMob
      ? [0, 1, 2, 3, 4, 5, 6, 7].map((l) => ({ lane: l, label: `轨${l + 1}` }))
      : [
          { lane: TRAINER_SIDE_L, label: 'L-Side' },
          ...Array.from({ length: km }, (_, i) => ({ lane: i, label: `轨${i + 1}` })),
          { lane: TRAINER_SIDE_R, label: 'R-Side' },
        ];
    const items = isMob ? this.session.params.m8CustomGridNotes : this.session.params.customGridNotes;
    const findItem = (lane, step) => items.find((it) => Number(it.lane) === lane && Number(it.step) === step);

    let html = '<div class="cg-header"><span class="cg-corner">轨\\步</span>';
    for (let s = 0; s < 16; s++) html += `<span class="cg-step${s % 4 === 0 ? ' is-beat' : ''}">${s + 1}</span>`;
    html += '</div>';
    for (const row of rows) {
      html += `<div class="cg-row"><span class="cg-lane-label${isSideLane(row.lane) ? ' is-side' : ''}">${row.label}</span>`;
      for (let s = 0; s < 16; s++) {
        const ex = findItem(row.lane, s);
        const cls = ex ? ` is-on is-${ex.len > 1 ? 'hold' : (ex.type || 'tap')}` : '';
        html += `<button type="button" class="cg-cell${s % 4 === 0 ? ' is-beat' : ''}${cls}" data-cglane="${row.lane}" data-cgstep="${s}">${ex ? (ex.len > 1 ? `${ex.len}` : (ex.type === 'catch' ? '◇' : ex.type === 'critical' ? '★' : '●')) : ''}</button>`;
      }
      html += '</div>';
    }
    this.els.trainerGridTable.innerHTML = html;
    this.els.trainerGridTable.onclick = (e) => {
      const btn = e.target.closest('[data-cglane]');
      if (!btn) return;
      const lane = Number(btn.dataset.cglane);
      const step = Number(btn.dataset.cgstep);
      const idx = items.findIndex((it) => Number(it.lane) === lane && Number(it.step) === step);
      if (idx >= 0) {
        const cur = items[idx];
        if ((cur.len || 1) === 1 && !e.shiftKey) items.splice(idx, 1);
        else cur.len = cur.len >= 4 ? 1 : (cur.len || 1) + 1;
      } else {
        items.push(isMob
          ? { lane, step, len: this.customGridNoteType === 'hold' ? 3 : 1, type: this.customGridNoteType, span: 1 }
          : { lane, step, len: e.shiftKey ? 3 : 1 });
      }
      this._renderCustomGridTable();
    };
  }

  _onKeyDown(e) {
    if (!this.active || document.querySelector('dialog[open]')) return;
    const tag = (e.target?.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
    if (e.code === 'F1') { e.preventDefault(); this.scrollSpeed = clamp(this.scrollSpeed - 0.2, 1.4, 8.0); if (this.els.trainerSpeedRange) this.els.trainerSpeedRange.value = String(this.scrollSpeed); if (this.els.trainerSpeedVal) this.els.trainerSpeedVal.textContent = `${this.scrollSpeed.toFixed(1)}x`; return; }
    if (e.code === 'F2') { e.preventDefault(); this.scrollSpeed = clamp(this.scrollSpeed + 0.2, 1.4, 8.0); if (this.els.trainerSpeedRange) this.els.trainerSpeedRange.value = String(this.scrollSpeed); if (this.els.trainerSpeedVal) this.els.trainerSpeedVal.textContent = `${this.scrollSpeed.toFixed(1)}x`; return; }
    if (e.code === 'F3') { e.preventDefault(); this.session.adjustLiveBpm(-5); if (this.els.trainerBpmVal) this.els.trainerBpmVal.textContent = String(Math.round(this.session.currentBpm)); return; }
    if (e.code === 'F4') { e.preventDefault(); this.session.adjustLiveBpm(5); if (this.els.trainerBpmVal) this.els.trainerBpmVal.textContent = String(Math.round(this.session.currentBpm)); return; }
    if (e.code === 'F5') { e.preventDefault(); this.session.togglePause(); return; }
    if (e.code === 'F6') { e.preventDefault(); this.session.start(); return; }
    if (e.code === 'F7') { e.preventDefault(); this.session.stop(true); return; }
    if (e.code === 'F8') { e.preventDefault(); this.session.params.mirror = !this.session.params.mirror; if (this.els.trainerMirrorCheck) this.els.trainerMirrorCheck.checked = this.session.params.mirror; this.onStatus(this.session.params.mirror ? '已开启镜像' : '已关闭镜像'); return; }
    if (e.repeat) return;
    const lane = this._laneFromCode(e.code);
    if (lane !== null) {
      e.preventDefault();
      this.session.handleLanePress(lane);
    }
  }

  _onKeyUp(e) {
    if (!this.active) return;
    const lane = this._laneFromCode(e.code);
    if (lane !== null) this.session.handleLaneRelease(lane);
  }

  _handleSessionEvent(type, payload) {
    if (type === 'state') {
      if (this.els.trainerBtnStart) this.els.trainerBtnStart.textContent = payload.running ? '↻ 重开 (F6)' : '▶ 开始练习 (F5)';
      if (this.els.trainerBtnPause) this.els.trainerBtnPause.disabled = !payload.running;
      if (this.els.trainerBtnStop) this.els.trainerBtnStop.disabled = !payload.running;
      if (this.els.trainerMobIdleCta) {
        this.els.trainerMobIdleCta.hidden = !this.isMobile || Boolean(payload.running);
      }
    } else if (type === 'judge') {
      const pct = Number(payload.pct ?? 0);
      const isSideMiss = Boolean(payload.isSideMiss);
      let tierKind;
      let label;
      if (isSideMiss) {
        tierKind = 'sideMiss';
        label = 'SIDE MISS';
      } else if (this.isMobile) {
        // 手机端 M8 经典 4 档（无百分数）
        if (pct >= 100) { tierKind = 'perfect'; label = 'PERFECT'; }
        else if (pct >= 75) { tierKind = 'great'; label = 'GREAT'; }
        else if (pct > 0) { tierKind = 'good'; label = 'GOOD'; }
        else { tierKind = 'bad'; label = 'BAD'; }
      } else {
        // PC 端 5 档词 + 百分数
        if (pct >= 100) { tierKind = 'max'; label = 'MAX 100%'; }
        else if (pct >= 90) { tierKind = 'perfect'; label = `PERFECT ${pct}%`; }
        else if (pct >= 70) { tierKind = 'great'; label = `GREAT ${pct}%`; }
        else if (pct > 0) { tierKind = 'good'; label = `GOOD ${pct}%`; }
        else { tierKind = 'bad'; label = 'BAD'; }
      }
      const now = performance.now();
      this.lastJudgePop = { pct, tierKind, label, offsetMs: payload.offsetMs, ts: now };
      if (payload.lane !== undefined && payload.lane !== null && !isSideMiss) {
        this.hitFlashes.push({ lane: payload.lane, tierKind, born: now });
        if (this.hitFlashes.length > 24) this.hitFlashes.splice(0, this.hitFlashes.length - 24);
      }
      this._updateDiagnosticsUi();
    } else if (type === 'measure') {
      if (this.els.trainerHudMeasure) {
        this.els.trainerHudMeasure.textContent = payload.target ? `${payload.current}/${payload.target}` : `${payload.current}`;
      }
    } else if (type === 'ramp') {
      this.onStatus(`🎯 达标提速！${payload.oldBpm} → ${payload.newBpm} BPM (${payload.winAcc.toFixed(1)}%)`);
      if (this.els.trainerBpmVal) this.els.trainerBpmVal.textContent = String(Math.round(payload.newBpm));
      this._updateDifficultyBadge();
    } else if (type === 'finish') {
      this.onStatus(`测验完成！评级 ${payload.grade} · Acc ${payload.accuracy}% · ${payload.bpm} BPM`);
      if (this.els.trainerLastSummary) {
        this.els.trainerLastSummary.textContent = `上次测验：${payload.grade} · Acc ${payload.accuracy}% · BAD ${payload.breaks} · MaxCombo ${payload.maxCombo} · ${payload.bpm} BPM`;
      }
      this._updateHistoryChart();
      this._handleSessionEvent('state', { running: false, paused: false, bpm: payload.bpm });
    }
  }

  _startLoop() {
    if (this.rafId) return;
    const step = (now) => {
      if (!this.active) { this.rafId = 0; return; }
      this.session.tick(now);
      this._renderCanvas();
      this.rafId = requestAnimationFrame(step);
    };
    this.rafId = requestAnimationFrame(step);
  }

  _computePerspectiveConfig(stageW, stageH) {
    const safeW = Math.max(1, Number(stageW) || 1);
    const safeH = Math.max(1, Number(stageH) || 1);
    // 与主游玩引擎一致：抬高手机端判定线（~22.5% 屏高），避开曲面屏边缘与底部手势区
    const flatBottom = Math.min(safeH * 0.30, Math.max(78, Math.min(118, safeH * 0.225)));
    const isActive = this.isMobile && safeW > safeH && Number(this.perspectiveTilt) > 0.5;
    if (!isActive) {
      return {
        active: false,
        stageW: safeW,
        stageH: safeH,
        planeW: safeW,
        planeH: safeH,
        tiltDeg: 0,
        d: 0,
        cos: 1,
        sin: 0,
        horizonScreenY: 0,
        judgeScreenY: safeH - flatBottom,
        bottomMargin: flatBottom,
        cssTransform: 'none',
        matrix: null,
      };
    }

    const tiltDeg = clamp(Number(this.perspectiveTilt) || 0, 0, 52);
    const theta = (tiltDeg * Math.PI) / 180;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const d = Math.max(420, safeH * 1.65);
    const targetProjH = safeH * 0.88;
    const denom = d * cos - targetProjH * sin;
    const rawPlaneH = denom > d * 0.24 ? (targetProjH * d) / denom : safeH * 2.6;
    const planeH = Math.round(clamp(rawPlaneH, safeH, Math.min(safeH * 2.8, 1280)));
    const actualProjH = (d * planeH * cos) / (d + planeH * sin);
    const horizonScreenY = Math.max(0, safeH - actualProjH);
    const targetProjUp = Math.min(safeH * 0.28, Math.max(74, Math.min(114, safeH * 0.215)));
    const bmDenom = Math.max(d * 0.2, d * cos - targetProjUp * sin);
    const bottomMargin = clamp((d * targetProjUp) / bmDenom, flatBottom, planeH * 0.32);
    const judgeProjUp = (d * bottomMargin * cos) / (d + bottomMargin * sin);
    const judgeScreenY = safeH - judgeProjUp;
    const matrix = [
      1, 0, 0, 0,
      0, cos, sin, -sin / d,
      0, -sin, cos, -cos / d,
      0, 0, 0, 1,
    ];
    const cssTransform = `matrix3d(${matrix.map((v) => Number(v.toFixed(6))).join(',')})`;

    return {
      active: true,
      stageW: safeW,
      stageH: safeH,
      planeW: safeW,
      planeH,
      tiltDeg,
      d,
      cos,
      sin,
      horizonScreenY,
      judgeScreenY,
      bottomMargin,
      cssTransform,
      matrix,
    };
  }

  _mapStagePointToPlane(sx, sy, persp = this._persp) {
    if (!persp?.active) return { x: sx, y: sy };
    const clampedSy = clamp(sy, persp.horizonScreenY + 4, persp.judgeScreenY);
    const Xs = sx - persp.stageW * 0.5;
    const Ys = clampedSy - persp.stageH;
    const invDenom = Math.max(1e-3, persp.d * persp.cos + Ys * persp.sin);
    const yPlane = persp.planeH + (persp.d * Ys) / invDenom;
    const wc = (persp.d * persp.cos) / invDenom;
    const xPlane = persp.planeW * 0.5 + Xs * wc;
    return { x: xPlane, y: yPlane };
  }

  _applyPerspectiveCanvasStyle(persp) {
    const canvas = this.els.trainerCanvas;
    if (!canvas?.style) return;
    if (persp?.active) {
      canvas.classList?.add?.('is-perspective-3d');
      canvas.style.height = `${persp.planeH}px`;
      canvas.style.transform = persp.cssTransform;
    } else {
      canvas.classList?.remove?.('is-perspective-3d');
      canvas.style.height = '';
      canvas.style.transform = '';
    }
  }

  _getGeometry(cssW, cssH, persp = null) {
    if (this.isMobile) {
      const margin = 10;
      const w = Math.max(240, cssW - margin * 2);
      const laneW = w / 8;
      const bottomMargin = persp?.bottomMargin || 84;
      return {
        isM8: true,
        left: margin,
        right: margin + w,
        width: w,
        laneW,
        sideW: 0,
        sideLeftX: 0,
        sideRightX: 0,
        judgeY: cssH - bottomMargin,
        top: persp?.active ? 10 : 14,
      };
    }
    const km = this.session.params.keyMode;
    const laneW = clamp(Math.floor((cssW - 140) / (km + 1.5)), 40, 68);
    const sideW = Math.round(laneW * 0.72);
    const gap = 8;
    const width = laneW * km;
    const left = Math.round((cssW - width) / 2);
    return {
      isM8: false, left, right: left + width, width, laneW, sideW,
      sideLeftX: left - gap - sideW, sideRightX: left + width + gap,
      judgeY: cssH - 72, top: 18,
    };
  }

  _renderCanvas() {
    const canvas = this.els.trainerCanvas;
    if (!canvas) return;
    // 严格读取未做 3D 变换的父容器尺寸，防止 matrix3d getBoundingClientRect() 引发尺寸抖动
    const stageEl = this.els.trainerCanvasBox || canvas.parentElement || canvas;
    const rect = stageEl.getBoundingClientRect();
    const stageW = Math.max(280, Math.round(rect.width || 600));
    const stageH = Math.max(260, Math.round(rect.height || 520));
    const persp = this._computePerspectiveConfig(stageW, stageH);
    this._persp = persp;
    this._applyPerspectiveCanvasStyle(persp);

    const cssW = persp.planeW;
    const cssH = persp.planeH;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // 3D 透视态使用透明背景露出舞台深林渐变，平面态绘制深林底板
    if (!persp.active) {
      const bgGrad = ctx.createLinearGradient(0, 0, 0, cssH);
      bgGrad.addColorStop(0, '#121a11');
      bgGrad.addColorStop(1, '#1a2517');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, cssW, cssH);
    }

    const g = this._getGeometry(cssW, cssH, persp);
    const km = this.isMobile ? 8 : this.session.params.keyMode;
    const { main, side } = this._getKeyMap();

    // 侧轨底色（仅 PC）
    if (!g.isM8) {
      ctx.fillStyle = 'rgba(46, 36, 18, 0.85)';
      ctx.fillRect(g.sideLeftX, g.top, g.sideW, g.judgeY - g.top);
      ctx.fillRect(g.sideRightX, g.top, g.sideW, g.judgeY - g.top);
      ctx.strokeStyle = 'rgba(214, 182, 101, 0.55)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(g.sideLeftX, g.top, g.sideW, g.judgeY - g.top);
      ctx.strokeRect(g.sideRightX, g.top, g.sideW, g.judgeY - g.top);
    }

    // 主轨底色 & 分隔线
    const trackH = g.judgeY - g.top;
    if (persp.active) {
      const tg = ctx.createLinearGradient(0, g.top, 0, g.judgeY);
      tg.addColorStop(0, 'rgba(10, 16, 10, 0.25)');
      tg.addColorStop(0.2, 'rgba(10, 16, 10, 0.88)');
      tg.addColorStop(1, 'rgba(10, 16, 10, 0.96)');
      ctx.fillStyle = tg;
    } else {
      ctx.fillStyle = 'rgba(10, 16, 10, 0.94)';
    }
    ctx.fillRect(g.left, g.top, g.width, trackH);
    for (let i = 0; i < km; i++) {
      const lx = g.left + i * g.laneW;
      if (i % 2 === 1) { ctx.fillStyle = 'rgba(138, 154, 78, 0.05)'; ctx.fillRect(lx, g.top, g.laneW, trackH); }
      if (this.session.pressedLanes.has(i)) {
        const glowH = persp.active ? Math.min(260, trackH * 0.42) : 120;
        const lg = ctx.createLinearGradient(0, g.judgeY - glowH, 0, g.judgeY);
        lg.addColorStop(0, 'rgba(182, 209, 100, 0)');
        lg.addColorStop(1, 'rgba(182, 209, 100, 0.36)');
        ctx.fillStyle = lg;
        ctx.fillRect(lx, g.judgeY - glowH, g.laneW, glowH);
      }
      ctx.strokeStyle = 'rgba(203, 219, 173, 0.14)';
      ctx.lineWidth = persp.active ? 1.5 : 1;
      ctx.beginPath(); ctx.moveTo(lx, g.top); ctx.lineTo(lx, g.judgeY); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(214, 182, 101, 0.72)';
    ctx.lineWidth = 2;
    ctx.strokeRect(g.left, g.top, g.width, trackH);

    // 侧轨按下高亮
    if (!g.isM8) {
      [[TRAINER_SIDE_L, g.sideLeftX], [TRAINER_SIDE_R, g.sideRightX]].forEach(([lane, sx]) => {
        if (this.session.pressedLanes.has(lane)) {
          const sg = ctx.createLinearGradient(0, g.judgeY - 110, 0, g.judgeY);
          sg.addColorStop(0, 'rgba(245, 158, 11, 0)');
          sg.addColorStop(1, 'rgba(245, 158, 11, 0.42)');
          ctx.fillStyle = sg;
          ctx.fillRect(sx, g.judgeY - 110, g.sideW, 110);
        }
      });
    }

    // 判定线
    ctx.fillStyle = '#b6d164';
    ctx.fillRect(g.isM8 ? g.left : g.sideLeftX, g.judgeY - 2, g.isM8 ? g.width : (g.sideRightX + g.sideW - g.sideLeftX), persp.active ? 5 : 4);

    // 小节线 & 音符渲染（3D 拉长轨道按比例缩放下落速度以保持视觉一致性）
    const tMs = this.session.clock.isRunning() ? this.session.clock.getCachedTimeMs() : 0;
    const trackSpan = Math.max(200, trackH);
    const pxPerMs = persp.active ? (0.24 * this.scrollSpeed * (trackSpan / 340)) : (0.24 * this.scrollSpeed);

    if (this.session.clock.isRunning()) {
      const firstBeat = Math.floor(this.session.clock.msToBeat(tMs)) - 1;
      const lastBeat = Math.ceil(this.session.clock.msToBeat(tMs + trackSpan / pxPerMs)) + 1;
      for (let b = firstBeat; b <= lastBeat; b++) {
        const bMs = this.session.clock.beatToMs(b);
        const y = g.judgeY - (bMs - tMs) * pxPerMs;
        if (y < g.top || y > g.judgeY) continue;
        const isMeasure = (b % BEATS_PER_MEASURE + BEATS_PER_MEASURE) % BEATS_PER_MEASURE === 0;
        ctx.strokeStyle = isMeasure ? 'rgba(253, 247, 216, 0.3)' : 'rgba(203, 219, 173, 0.09)';
        ctx.lineWidth = isMeasure ? (persp.active ? 2 : 1.5) : 1;
        ctx.beginPath(); ctx.moveTo(g.left, y); ctx.lineTo(g.right, y); ctx.stroke();
      }

      const noteH = persp.active ? 16 : 12;
      // 手机端 M8：先绘制连续 catch 绯樱双层引导滑轨
      if (g.isM8) {
        const catches = this.session.activeNotes.filter((x) => x.type === 'catch');
        const segs = [];
        for (let i = 1; i < catches.length; i++) {
          const a = catches[i - 1];
          const b = catches[i];
          const dt = b.timeStartMs - a.timeStartMs;
          if (dt <= 0 || dt > 240) continue;
          if (Math.abs(b.lane - a.lane) > 2) continue;
          if (a.state === 'hit' && b.state === 'hit') continue;
          const ya = g.judgeY - (a.timeStartMs - tMs) * pxPerMs;
          const yb = g.judgeY - (b.timeStartMs - tMs) * pxPerMs;
          if (Math.min(ya, yb) > g.judgeY + 30 || Math.max(ya, yb) < g.top - 30) continue;
          const xa = g.left + (a.lane + (a.span || 1) * 0.5) * g.laneW;
          const xb = g.left + (b.lane + (b.span || 1) * 0.5) * g.laneW;
          segs.push([xa, ya, xb, yb]);
        }
        if (segs.length > 0) {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.strokeStyle = 'rgba(244, 63, 94, 0.42)';
          ctx.lineWidth = Math.max(10, g.laneW * 0.28);
          ctx.beginPath();
          for (const [xa, ya, xb, yb] of segs) { ctx.moveTo(xa, ya); ctx.lineTo(xb, yb); }
          ctx.stroke();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          for (const [xa, ya, xb, yb] of segs) { ctx.moveTo(xa, ya); ctx.lineTo(xb, yb); }
          ctx.stroke();
          ctx.restore();
        }
      }
      for (const n of this.session.activeNotes) {
        const isHold = n.type === 'hold' || n.type === 'side_hold';
        const isDimmedHold = isHold && (n.state === 'missed' || n.state === 'released_early');
        if (n.state === 'hit' || (!isDimmedHold && (n.state === 'missed' || n.state === 'released_early'))) continue;

        const headMs = n.state === 'released_early'
          ? Math.max(n.timeStartMs, Math.min(n.timeEndMs, n.releaseMs ?? n.timeStartMs))
          : n.timeStartMs;
        const yHead = n.state === 'holding' ? g.judgeY : (g.judgeY - (headMs - tMs) * pxPerMs);
        const yTail = g.judgeY - (n.timeEndMs - tMs) * pxPerMs;
        const bottomClipY = isDimmedHold ? (cssH + 24) : (g.judgeY + 24);
        if (yTail > bottomClipY || yHead < g.top - 24) continue;

        let nx = g.left;
        let nw = g.laneW;
        if (n.lane === TRAINER_SIDE_L) { nx = g.sideLeftX + 2; nw = g.sideW - 4; }
        else if (n.lane === TRAINER_SIDE_R) { nx = g.sideRightX + 2; nw = g.sideW - 4; }
        else { nx = g.left + n.lane * g.laneW + 2; nw = g.laneW * (n.span || 1) - 4; }

        if (isDimmedHold) {
          const topY = Math.max(g.top, yTail);
          const botY = Math.min(cssH + 24, yHead);
          const bodyX = nx + 4;
          const bodyW = Math.max(6, nw - 8);
          if (botY > topY) {
            ctx.fillStyle = 'rgba(94, 102, 114, 0.48)';
            ctx.fillRect(bodyX, topY, bodyW, botY - topY);
            ctx.strokeStyle = 'rgba(150, 158, 170, 0.55)';
            ctx.lineWidth = 1;
            ctx.strokeRect(bodyX, topY, bodyW, botY - topY);
          }
          if (yTail >= g.top - 6 && yTail <= cssH + 16) {
            ctx.fillStyle = 'rgba(150, 158, 170, 0.55)';
            ctx.fillRect(bodyX - 1, yTail - 1.5, bodyW + 2, 3);
          }
          if (yHead >= g.top - 10 && yHead <= cssH + 16) {
            ctx.fillStyle = 'rgba(150, 158, 170, 0.55)';
            ctx.fillRect(nx + 2, yHead - 2.5, Math.max(8, nw - 4), 5);
          }
          continue;
        }

        if (isHold) {
          const topY = Math.max(g.top, yTail);
          const botY = Math.min(g.judgeY, yHead);
          if (botY > topY) {
            ctx.fillStyle = isSideLane(n.lane) ? 'rgba(245, 158, 11, 0.65)' : 'rgba(114, 194, 179, 0.72)';
            ctx.fillRect(nx + 4, topY, Math.max(6, nw - 8), botY - topY);
          }
        }
        const headY = yHead;
        if (headY >= g.top - 10 && headY <= g.judgeY + 18) {
          if (n.type === 'catch') {
            // 方案 A · 绯樱菱晶双翼滑梭
            const cx = nx + nw * 0.5;
            const hw = Math.max(10, nw * 0.50);
            const hh = Math.max(7.5, noteH * 0.62);
            const traceWing = () => {
              ctx.beginPath();
              ctx.moveTo(cx, headY - hh - 2);
              ctx.lineTo(cx + hw * 0.72, headY - hh * 0.36);
              ctx.lineTo(cx + hw + 2.5, headY);
              ctx.lineTo(cx + hw * 0.72, headY + hh * 0.36);
              ctx.lineTo(cx, headY + hh + 2);
              ctx.lineTo(cx - hw * 0.72, headY + hh * 0.36);
              ctx.lineTo(cx - hw - 2.5, headY);
              ctx.lineTo(cx - hw * 0.72, headY - hh * 0.36);
              ctx.closePath();
            };
            traceWing();
            ctx.strokeStyle = '#831843';
            ctx.lineWidth = 2.4;
            ctx.stroke();
            traceWing();
            ctx.fillStyle = '#ff3b82';
            ctx.fill();
            ctx.strokeStyle = '#fff1f5';
            ctx.lineWidth = 1.6;
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(cx, headY - hh * 0.52);
            ctx.lineTo(cx + hh * 0.66, headY);
            ctx.lineTo(cx, headY + hh * 0.52);
            ctx.lineTo(cx - hh * 0.66, headY);
            ctx.closePath();
            ctx.fillStyle = '#ffffff';
            ctx.fill();
          } else {
            ctx.fillStyle = isSideLane(n.lane) ? '#f59e0b'
              : n.type === 'critical' ? '#fbbf24'
                : (n.lane === 0 || n.lane === km - 1 || (km === 6 && (n.lane === 2 || n.lane === 3))) ? '#e6f0da' : '#6fb7f0';
            ctx.fillRect(nx, headY - noteH / 2, nw, noteH);
            ctx.strokeStyle = 'rgba(255,255,255,0.72)';
            ctx.lineWidth = 1;
            ctx.strokeRect(nx, headY - noteH / 2, nw, noteH);
          }
        }
      }
    } else if (!this.isMobile) {
      ctx.fillStyle = 'rgba(253, 247, 216, 0.72)';
      ctx.font = '700 15px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('按 F5 或点击「开始练习」启动键型特训', cssW / 2, cssH * 0.44);
    }

    // 判定线差异化短促光效（手游 M8 同步收敛尺寸与时长，绝不遮挡读谱）
    if (this.hitFlashes.length > 0) {
      const nowFlash = performance.now();
      const dur = this.reducedMotion ? (this.isMobile ? 120 : 150) : (this.isMobile ? 175 : 220);
      this.hitFlashes = this.hitFlashes.filter((f) => nowFlash - f.born < dur);
      for (const f of this.hitFlashes) {
        const p = Math.min(1, (nowFlash - f.born) / dur);
        const easeOut = 1 - (1 - p) * (1 - p) * (1 - p);
        const cx = f.lane === TRAINER_SIDE_L ? g.sideLeftX + g.sideW / 2
          : f.lane === TRAINER_SIDE_R ? g.sideRightX + g.sideW / 2
            : g.left + (Number(f.lane) + 0.5) * g.laneW;
        const baseW = this.isMobile ? Math.min(g.laneW * 0.72, 46) : (isSideLane(f.lane) ? g.sideW : g.laneW);
        ctx.save();
        ctx.translate(cx, g.judgeY);
        if (f.tierKind === 'bad') {
          const arm = baseW * ((this.isMobile ? 0.24 : 0.34) - easeOut * (this.isMobile ? 0.08 : 0.12));
          ctx.globalAlpha = (1 - p) * (this.reducedMotion ? 0.45 : (this.isMobile ? 0.76 : 0.85));
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = Math.max(1.2, (this.isMobile ? 2.0 : 2.8) * (1 - p * 0.5));
          ctx.beginPath();
          ctx.moveTo(-arm, -arm * 0.55); ctx.lineTo(arm, arm * 0.55);
          ctx.moveTo(arm, -arm * 0.55); ctx.lineTo(-arm, arm * 0.55);
          ctx.stroke();
        } else {
          const col = f.tierKind === 'max' ? '#fde047' : f.tierKind === 'perfect' ? '#ffd24c' : f.tierKind === 'great' ? '#ff69b4' : '#38bdf8';
          const rx = this.isMobile
            ? baseW * ((f.tierKind === 'good' ? 0.22 : 0.28) + easeOut * (f.tierKind === 'good' ? 0.13 : f.tierKind === 'great' ? 0.18 : 0.24))
            : baseW * ((f.tierKind === 'good' ? 0.30 : 0.38) + easeOut * (f.tierKind === 'good' ? 0.20 : f.tierKind === 'great' ? 0.30 : 0.40));
          ctx.globalAlpha = (1 - p) * (f.tierKind === 'good' ? 0.62 : (this.isMobile ? 0.78 : 0.88));
          ctx.strokeStyle = col;
          ctx.lineWidth = Math.max(0.7, (this.isMobile ? (f.tierKind === 'good' ? 1.1 : 1.5) : (f.tierKind === 'good' ? 1.3 : 2.1)) * (1 - p));
          if (typeof ctx.ellipse === 'function') {
            ctx.beginPath();
            ctx.ellipse(0, 0, rx, rx * 0.42, 0, 0, Math.PI * 2);
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.arc(0, 0, rx * 0.72, 0, Math.PI * 2);
            ctx.stroke();
          }
          if (!this.reducedMotion && (f.tierKind === 'max' || f.tierKind === 'perfect')) {
            const r2 = baseW * (this.isMobile ? (0.18 + easeOut * 0.28) : (0.24 + easeOut * 0.46));
            ctx.globalAlpha = (1 - p) * (this.isMobile ? 0.52 : 0.62);
            ctx.strokeStyle = '#fef3c7';
            ctx.lineWidth = Math.max(0.5, (this.isMobile ? 1.1 : 1.4) * (1 - p));
            if (typeof ctx.ellipse === 'function') {
              ctx.beginPath();
              ctx.ellipse(0, 0, r2, r2 * 0.34, 0, 0, Math.PI * 2);
              ctx.stroke();
            }
          }
        }
        ctx.restore();
      }
    }

    // 底部按键底座提示
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 12px ui-monospace, Menlo, monospace';
    if (!g.isM8) {
      [[g.sideLeftX, FORMAT_KEY(side[0])], [g.sideRightX, FORMAT_KEY(side[1])]].forEach(([sx, lb]) => {
        ctx.fillStyle = '#3b2d14'; ctx.fillRect(sx, g.judgeY + 6, g.sideW, 28);
        ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 1; ctx.strokeRect(sx, g.judgeY + 6, g.sideW, 28);
        ctx.fillStyle = '#fef3c7'; ctx.fillText(lb, sx + g.sideW / 2, g.judgeY + 20);
      });
    }
    for (let i = 0; i < km; i++) {
      const lx = g.left + i * g.laneW;
      ctx.fillStyle = this.session.pressedLanes.has(i) ? '#6f7d3d' : '#24301b';
      ctx.fillRect(lx + 1, g.judgeY + 6, g.laneW - 2, 28);
      ctx.strokeStyle = 'rgba(214, 182, 101, 0.45)'; ctx.lineWidth = 1; ctx.strokeRect(lx + 1, g.judgeY + 6, g.laneW - 2, 28);
      ctx.fillStyle = '#fdfbf2'; ctx.fillText(g.isM8 ? `${i + 1}` : FORMAT_KEY(main[i]), lx + g.laneW / 2, g.judgeY + 20);
    }

    // 手机端：把 Error Bar / 遥测 / READY / 判定跳字绘制到平铺不倾斜的 #trainerHudCanvas
    const hudCanvas = this.els.trainerHudCanvas;
    if (this.isMobile && hudCanvas) {
      if (hudCanvas.width !== Math.round(stageW * dpr) || hudCanvas.height !== Math.round(stageH * dpr)) {
        hudCanvas.width = Math.round(stageW * dpr);
        hudCanvas.height = Math.round(stageH * dpr);
      }
      const hctx = hudCanvas.getContext('2d');
      hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      hctx.clearRect(0, 0, stageW, stageH);

      // 运行态顶部中央极简一行遥测
      if (this.session.clock.isRunning()) {
        const bpm = Math.round(this.session.currentBpm);
        const acc = this.session.judge.getAccuracy().toFixed(1);
        const cmb = this.session.judge.combo;
        const txt = `${bpm} BPM · ${acc}% · ${cmb} CMB`;
        hctx.font = '700 11px ui-monospace, Menlo, monospace';
        hctx.textAlign = 'center';
        hctx.textBaseline = 'middle';
        const tw = Math.max(150, hctx.measureText(txt).width + 22);
        hctx.fillStyle = 'rgba(16, 24, 12, 0.62)';
        hctx.beginPath();
        hctx.roundRect(stageW / 2 - tw / 2, 6, tw, 20, 10);
        hctx.fill();
        hctx.strokeStyle = 'rgba(214, 182, 101, 0.42)';
        hctx.lineWidth = 1;
        hctx.stroke();
        hctx.fillStyle = '#f6f8e8';
        hctx.fillText(txt, stageW / 2, 16);
      }

      // 手机端精简 HUD：仅保留倒计时与单一主评价（隐藏误差刻度条与 FAST/SLOW ms）
      this._drawJudgeAndCountdown(hctx, stageW / 2, stageH * 0.44, tMs, true);
      return;
    }

    // PC 端：清空 HUD 叠加层并保留原画布绘制
    if (hudCanvas) {
      if (hudCanvas.width !== Math.round(stageW * dpr) || hudCanvas.height !== Math.round(stageH * dpr)) {
        hudCanvas.width = Math.round(stageW * dpr);
        hudCanvas.height = Math.round(stageH * dpr);
      }
      const hctx = hudCanvas.getContext('2d');
      hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      hctx.clearRect(0, 0, stageW, stageH);
    }

    const ebW = Math.min(240, g.width);
    const ebX = (cssW - ebW) / 2;
    const ebY = g.judgeY + 46;
    this._drawErrorBar(ctx, cssW / 2, ebX, ebY, ebW);
    this._drawJudgeAndCountdown(ctx, cssW / 2, g.judgeY * 0.56, tMs);
  }

  _drawErrorBar(ctx, centerX, ebX, ebY, ebW) {
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(ebX, ebY, ebW, 6);
    ctx.fillStyle = '#fdf7d8';
    ctx.fillRect(centerX - 1, ebY - 3, 2, 12);
    const maxW = this.session.judge.getWindows().miss;
    for (let i = 0; i < this.session.judge.errorBar.length; i++) {
      const item = this.session.judge.errorBar[i];
      if (item.pct <= 0) continue;
      const alpha = 0.25 + 0.75 * (i / Math.max(1, this.session.judge.errorBar.length - 1));
      const px = centerX + clamp(item.ms / maxW, -1, 1) * (ebW / 2);
      ctx.fillStyle = item.ms < -15 ? `rgba(56, 189, 248, ${alpha})` : item.ms > 15 ? `rgba(251, 146, 60, ${alpha})` : `rgba(182, 209, 100, ${alpha})`;
      ctx.fillRect(px - 1.5, ebY - 2, 3, 10);
    }
  }

  _drawJudgeAndCountdown(ctx, centerX, centerY, tMs, hideOffset = false) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (this.session.clock.isRunning() && tMs < 0) {
      ctx.fillStyle = '#fdf7d8';
      ctx.font = '900 28px ui-monospace, Menlo, monospace';
      ctx.fillText(`READY · ${Math.ceil(Math.abs(tMs) / (60000 / Math.max(40, this.session.currentBpm)))}`, centerX, centerY - 24);
    } else if (this.lastJudgePop && performance.now() - this.lastJudgePop.ts < 560) {
      const p = this.lastJudgePop;
      const age = (performance.now() - p.ts) / 1000;
      const kind = p.tierKind || (p.pct >= 100 ? 'perfect' : p.pct >= 70 ? 'great' : p.pct > 0 ? 'good' : 'bad');
      const specMap = {
        max: { top: '#ffffff', mid: '#fde68a', bot: '#f59e0b', glow: 'rgba(253,224,71,0.82)', solid: '#ffe57f' },
        perfect: { top: '#fff8d6', mid: '#ffd24c', bot: '#f59e0b', glow: 'rgba(255,210,76,0.78)', solid: '#ffd24c' },
        great: { top: '#ffe4f2', mid: '#ff69b4', bot: '#db2777', glow: 'rgba(255,105,180,0.64)', solid: '#ff69b4' },
        good: { top: '#e0f7ff', mid: '#38bdf8', bot: '#0284c7', glow: 'rgba(56,189,248,0.50)', solid: '#38bdf8' },
        bad: { top: '#fecdd3', mid: '#ef4444', bot: '#991b1b', glow: 'rgba(239,68,68,0.60)', solid: '#ef4444' },
        sideMiss: { top: '#ffedd5', mid: '#f4a261', bot: '#c2410c', glow: 'rgba(244,162,97,0.52)', solid: '#f4a261' },
      };
      const spec = specMap[kind] || specMap.perfect;
      const easeOut = 1 - Math.pow(1 - Math.min(1, age / 0.24), 3);
      let scale = 1;
      let dx = 0;
      let dy = 0;
      if (this.reducedMotion) {
        if (kind === 'bad') dy = Math.min(1, age / 0.24) * 4;
      } else if (kind === 'max' || kind === 'perfect') {
        scale = age < 0.09 ? (kind === 'max' ? 1.28 : 1.25) - (age / 0.09) * (kind === 'max' ? 0.28 : 0.25) : 1;
        dy = (kind === 'max' ? -7 : -6) * easeOut;
      } else if (kind === 'great') {
        scale = age < 0.08 ? 1.14 - (age / 0.08) * 0.14 : 1;
        dy = -2 * easeOut;
      } else if (kind === 'good') {
        scale = age < 0.065 ? 1.05 - (age / 0.065) * 0.05 : 1;
      } else if (kind === 'bad') {
        dx = Math.sin(age * 55) * 6 * Math.max(0, 1 - age / 0.22);
        dy = Math.min(1, age / 0.24) * 7;
        scale = 0.96;
      } else if (kind === 'sideMiss') {
        dy = Math.min(1, age / 0.24) * 5;
      }
      const alpha = age < 0.34 ? 1 : Math.max(0, 1 - (age - 0.34) / 0.22);
      const txt = p.label || (kind === 'bad' ? 'BAD' : kind === 'max' ? 'MAX 100%' : kind.toUpperCase());

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(centerX + dx, centerY + dy);
      ctx.scale(scale, scale);
      ctx.font = hideOffset ? '900 24px ui-monospace, Menlo, monospace' : '900 22px ui-monospace, Menlo, monospace';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = 'rgba(6, 10, 8, 0.92)';
      if ('lineJoin' in ctx) ctx.lineJoin = 'round';
      ctx.strokeText(txt, 0, 0);
      let fill = spec.solid;
      if (typeof ctx.createLinearGradient === 'function') {
        const g = ctx.createLinearGradient(0, -14, 0, 14);
        g.addColorStop(0, spec.top);
        g.addColorStop(0.52, spec.mid);
        g.addColorStop(1, spec.bot);
        fill = g;
      }
      ctx.fillStyle = fill;
      ctx.shadowColor = spec.glow;
      ctx.shadowBlur = kind === 'good' ? 6 : 12;
      ctx.fillText(txt, 0, 0);
      ctx.restore();

      if (!hideOffset && p.pct > 0 && kind !== 'sideMiss') {
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.font = '700 11px ui-monospace, Menlo, monospace';
        ctx.fillStyle = p.offsetMs < -8 ? '#7dd3fc' : p.offsetMs > 8 ? '#fdba74' : '#d9f99d';
        ctx.fillText(`${p.offsetMs < 0 ? 'FAST ' : p.offsetMs > 0 ? 'SLOW +' : 'EXACT '}${p.offsetMs.toFixed(0)}ms`, centerX, centerY + 21);
        ctx.restore();
      }
    }
  }
}
