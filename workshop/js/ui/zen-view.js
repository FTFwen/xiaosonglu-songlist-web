/**
 * workshop/js/ui/zen-view.js
 * UI Overlay Controller: 临时纯享赏图态 (Ephemeral Zen View)
 * - 单击时钟（非编辑态）或按 Z 触发
 * - 使用 document.startViewTransition() 隐藏网格组件，仅留边角微时钟与正在播音的迷你音频胶囊
 * - 首次进入展示 1.5s 轻提示「单击任意处、按 Esc 或 Z 返回桌面」
 * - 严格遵守 modern-web-guidance (same-document-transitions) WCAG 焦点路由：
 *   在 transition.finished.finally()（及无 VT 回退分支）显式转移/还原键盘焦点
 * - 点击任意空白处 / 按 Esc / 按 Z 退出，全程不中断音频与白噪音
 */

import { audioHub } from '#core/audio-hub';
import {
  shouldIgnoreGlobalShortcut,
  announceStatus,
  safeViewTransition,
} from '#core/dialog-utils';

const HINT_SEEN_KEY = 'xsl_zen_hint_seen_v2';
const SVG_NS = 'http://www.w3.org/2000/svg';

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

function formatMicroTime(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function hasSeenHint() {
  try {
    return window.sessionStorage?.getItem(HINT_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}

function markHintSeen() {
  try {
    window.sessionStorage?.setItem(HINT_SEEN_KEY, '1');
  } catch {
    // Ignore
  }
}

export function createZenView(opts = {}) {
  let callbacks = { ...opts };
  let active = false;
  let previousTriggerEl = null;
  let clockTimer = null;
  let hintTimer = null;
  let unsubAudio = null;
  let barEl = null;
  let microClockBtn = null;
  let timeTextEl = null;
  let audioPillEl = null;
  let audioLabelEl = null;
  let audioPlayBtn = null;
  let audioNextBtn = null;
  let audioMuteBtn = null;
  let hintEl = null;
  let zenSessionHadRadio = false;
  let lastZenPlayIcon = null;

  function ensureZenDom() {
    if (barEl && barEl.isConnected) return;

    barEl = document.getElementById('zenExitBar');
    if (!barEl) {
      barEl = document.createElement('div');
      barEl.id = 'zenExitBar';
      barEl.className = 'zen-exit-bar';
      document.body.append(barEl);
    }
    barEl.replaceChildren();

    microClockBtn = document.createElement('button');
    microClockBtn.type = 'button';
    microClockBtn.className = 'zen-micro-clock';
    microClockBtn.setAttribute('aria-label', '退出纯享赏图，返回桌面');

    timeTextEl = document.createElement('time');
    timeTextEl.className = 'zen-micro-time tabular-nums';
    timeTextEl.textContent = formatMicroTime();

    const exitText = document.createElement('span');
    exitText.className = 'zen-micro-exit-label';
    exitText.textContent = '返回桌面';

    microClockBtn.append(timeTextEl, exitText);
    microClockBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      exit();
    });

    // Active mini-audio sanctuary pill (Play/Pause + Next Track + Mute)
    audioPillEl = document.createElement('div');
    audioPillEl.className = 'global-audio-pill zen-audio-pill';
    audioPillEl.hidden = true;

    const dot = document.createElement('span');
    dot.className = 'global-audio-dot';
    dot.setAttribute('aria-hidden', 'true');

    audioLabelEl = document.createElement('span');
    audioLabelEl.className = 'global-audio-label';

    const audioControls = document.createElement('div');
    audioControls.className = 'zen-audio-controls';

    audioPlayBtn = document.createElement('button');
    audioPlayBtn.type = 'button';
    audioPlayBtn.className = 'zen-audio-btn zen-audio-play-btn';
    audioPlayBtn.setAttribute('aria-label', '暂停或继续播放');
    audioPlayBtn.setAttribute('aria-pressed', 'false');
    audioPlayBtn.title = '播放 / 暂停';
    audioPlayBtn.appendChild(createUseIcon('icon-pause'));
    lastZenPlayIcon = 'pause';
    audioPlayBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        if (!audioHub.getPlayableSongs?.()?.length) {
          await audioHub.loadCatalog?.();
        }
        audioHub.togglePlay?.();
      } catch {
        // Ignore
      }
      syncAudioPill();
    });

    audioNextBtn = document.createElement('button');
    audioNextBtn.type = 'button';
    audioNextBtn.className = 'zen-audio-btn zen-audio-next-btn';
    audioNextBtn.setAttribute('aria-label', '下一首歌曲');
    audioNextBtn.title = '下一首';
    audioNextBtn.appendChild(createUseIcon('icon-next'));
    audioNextBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        if (!audioHub.getPlayableSongs?.()?.length) {
          await audioHub.loadCatalog?.();
        }
        zenSessionHadRadio = true;
        audioHub.next?.();
      } catch {
        // Ignore
      }
      syncAudioPill();
    });

    audioMuteBtn = document.createElement('button');
    audioMuteBtn.type = 'button';
    audioMuteBtn.className = 'global-audio-mute-btn';
    audioMuteBtn.textContent = '静音';
    audioMuteBtn.setAttribute('aria-label', '暂停并静音当前所有音频');
    audioMuteBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      zenSessionHadRadio = false;
      if (typeof audioHub.stopAll === 'function') audioHub.stopAll();
      else audioHub.pause(200);
      try {
        const mod = await import('#widgets/ambient-mixer');
        mod.ambientMixer.mute(200);
      } catch {
        // Ignore
      }
      syncAudioPill();
    });

    audioControls.append(audioPlayBtn, audioNextBtn, audioMuteBtn);
    audioPillEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });
    audioPillEl.append(dot, audioLabelEl, audioControls);
    barEl.append(microClockBtn, audioPillEl);

    hintEl = document.getElementById('zenHint');
    if (!hintEl) {
      hintEl = document.createElement('p');
      hintEl.id = 'zenHint';
      hintEl.className = 'zen-hint';
      hintEl.setAttribute('aria-hidden', 'true');
      hintEl.textContent = '单击任意处、按 Esc 或 Z 返回桌面';
      document.body.append(hintEl);
    }
  }

  function syncAudioPill() {
    if (!audioPillEl || !audioLabelEl) return;
    const radioState = audioHub && typeof audioHub.getState === 'function' ? audioHub.getState() : null;
    const radioPlaying = Boolean(radioState && radioState.isPlaying);
    const hasRadioSong = Boolean(radioState && radioState.currentSong);
    const ambientPlaying = Boolean(window.__xslAmbientActive || window.__xslAmbientPlaying);

    if (radioPlaying) {
      zenSessionHadRadio = true;
    }

    const showRadioControls = radioPlaying || (zenSessionHadRadio && hasRadioSong);
    if (!showRadioControls && !ambientPlaying) {
      audioPillEl.hidden = true;
      return;
    }

    audioPillEl.hidden = false;
    audioPillEl.classList.toggle('is-paused', !radioPlaying && !ambientPlaying);

    if (audioPlayBtn) {
      audioPlayBtn.hidden = !showRadioControls;
      const desiredIcon = radioPlaying ? 'pause' : 'play';
      if (lastZenPlayIcon !== desiredIcon) {
        lastZenPlayIcon = desiredIcon;
        audioPlayBtn.replaceChildren(createUseIcon(radioPlaying ? 'icon-pause' : 'icon-play'));
      }
      audioPlayBtn.setAttribute('aria-label', radioPlaying ? '暂停电台播放' : '继续电台播放');
      audioPlayBtn.setAttribute('aria-pressed', String(radioPlaying));
      audioPlayBtn.title = radioPlaying ? '暂停' : '继续播放';
    }
    if (audioNextBtn) {
      audioNextBtn.hidden = !showRadioControls;
    }

    if (showRadioControls) {
      const songName =
        radioState.currentSong?.display_song_name ||
        radioState.currentSong?.song_name ||
        '黑胶电台';
      const prefix = radioPlaying ? '♪' : '⏸';
      audioLabelEl.textContent = ambientPlaying ? `${prefix} ${songName} + 声景` : `${prefix} ${songName}`;
    } else {
      audioLabelEl.textContent = '🍃 自然白噪音';
    }
  }

  function startZenListeners() {
    if (clockTimer !== null) window.clearInterval(clockTimer);
    clockTimer = window.setInterval(() => {
      if (timeTextEl) timeTextEl.textContent = formatMicroTime();
    }, 1000);

    if (!unsubAudio && audioHub && typeof audioHub.subscribe === 'function') {
      unsubAudio = audioHub.subscribe(() => syncAudioPill());
    }
    window.addEventListener('xsl-ambient-state', syncAudioPill);
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('keydown', onDocumentKeydown, true);
  }

  function stopZenListeners() {
    if (clockTimer !== null) {
      window.clearInterval(clockTimer);
      clockTimer = null;
    }
    if (hintTimer !== null) {
      window.clearTimeout(hintTimer);
      hintTimer = null;
    }
    if (unsubAudio) {
      unsubAudio();
      unsubAudio = null;
    }
    window.removeEventListener('xsl-ambient-state', syncAudioPill);
    document.removeEventListener('click', onDocumentClick, true);
    document.removeEventListener('keydown', onDocumentKeydown, true);
  }

  function onDocumentClick(e) {
    if (!active) return;
    // Ignore clicks on open dialogs or the mini-audio pill itself
    if (document.querySelector('dialog[open]')) return;
    if (audioPillEl && audioPillEl.contains(e.target)) return;
    if (microClockBtn && microClockBtn.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    exit();
  }

  function onDocumentKeydown(e) {
    if (!active) return;
    if (document.querySelector('dialog[open]')) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      exit();
      return;
    }
    if ((e.key === 'z' || e.key === 'Z') && !shouldIgnoreGlobalShortcut(e)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      exit();
    }
  }

  function showFirstTimeHint() {
    if (!hintEl || hasSeenHint()) return;
    markHintSeen();
    hintEl.classList.add('is-visible');
    if (hintTimer !== null) window.clearTimeout(hintTimer);
    hintTimer = window.setTimeout(() => {
      hintTimer = null;
      hintEl?.classList.remove('is-visible');
    }, 1500);
  }

  function applyEnterDom() {
    zenSessionHadRadio = Boolean(audioHub?.getState?.()?.isPlaying);
    document.documentElement.setAttribute('data-zen', 'true');
    if (timeTextEl) timeTextEl.textContent = formatMicroTime();
    syncAudioPill();
  }

  function applyExitDom() {
    zenSessionHadRadio = false;
    document.documentElement.removeAttribute('data-zen');
    hintEl?.classList.remove('is-visible');
  }

  function routeFocusOnEnter() {
    if (microClockBtn && microClockBtn.isConnected) {
      microClockBtn.focus({ preventScroll: true });
    }
    showFirstTimeHint();
    announceStatus('已进入纯享赏图态，单击任意处或按 Esc 返回桌面');
    callbacks.onStateChange?.(true);
  }

  function routeFocusOnExit() {
    let restored = false;
    if (previousTriggerEl && previousTriggerEl.isConnected && typeof previousTriggerEl.focus === 'function') {
      const visible =
        typeof previousTriggerEl.checkVisibility === 'function'
          ? previousTriggerEl.checkVisibility()
          : true;
      if (visible) {
        previousTriggerEl.focus({ preventScroll: true });
        restored = true;
      }
    }
    if (!restored) {
      const main = document.getElementById('desktop-main');
      if (main) {
        if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
        main.focus({ preventScroll: true });
      }
    }
    previousTriggerEl = null;
    announceStatus('已返回日常桌面');
    callbacks.onStateChange?.(false);
  }

  function enter(triggerEl = null) {
    if (active) return;
    if (typeof callbacks.isEditMode === 'function' && callbacks.isEditMode()) return;

    ensureZenDom();
    previousTriggerEl =
      triggerEl && triggerEl.nodeType === 1
        ? triggerEl
        : document.activeElement && document.activeElement !== document.body
          ? document.activeElement
          : null;
    active = true;

    // Close any open non-modal popovers before entering Zen
    try {
      document.querySelectorAll('[popover]').forEach((pop) => {
        if (pop.id === 'globalToast') return;
        try {
          if (pop.matches(':popover-open') && typeof pop.hidePopover === 'function') {
            pop.hidePopover();
          }
        } catch (_) {}
      });
    } catch (_) {}

    // Defer click listener by 1 tick so the triggering clock click does not immediately exit Zen
    window.setTimeout(() => {
      if (active) startZenListeners();
    }, 0);

    safeViewTransition(
      () => applyEnterDom(),
      () => {
        if (active) routeFocusOnEnter();
      }
    );
  }

  function exit() {
    if (!active) return;
    active = false;
    stopZenListeners();

    safeViewTransition(
      () => applyExitDom(),
      () => {
        if (!active) routeFocusOnExit();
      }
    );
  }

  function toggle(triggerEl = null) {
    if (active) exit();
    else enter(triggerEl);
  }

  function isActive() {
    return active;
  }

  function setCallbacks(next = {}) {
    callbacks = { ...callbacks, ...next };
  }

  function destroy() {
    if (active) {
      active = false;
      stopZenListeners();
      applyExitDom();
    }
  }

  return { enter, exit, toggle, isActive, setCallbacks, destroy };
}

export const zenView = createZenView();

export function initZenView(opts = {}) {
  zenView.setCallbacks(opts);
  return zenView;
}
