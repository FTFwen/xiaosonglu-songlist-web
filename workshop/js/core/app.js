/**
 * workshop/js/core/app.js
 * Desktop Main Assembler & Global Coordinator for Workshop v2:
 *  - Hydrates Local-First store (with v1->v2 migration & multi-tab sync)
 *  - Drives the 60fps zero-runtime-blur `ambient-bleed` wallpaper stage & 3x2 spatial luminance zones
 *  - Coordinates `LightingEngine`, `skinBridge`, `weatherHub`, `audioHub`, `GridEngine`, and `site-dock`
 *  - Manages top-right global control capsule, lighting popover (with WCAG 2.2.2 motion pause),
 *    shared lightbox dialog, and WCAG 2.2.2 global audio fallback mute pill
 *  - Lazily loads `#ui/command-palette`, `#ui/widget-drawer`, `#ui/wallpaper-picker`, `#ui/zen-view`
 *    only when first invoked via click or guarded global shortcut (`E`, `Z`, `/`, `Ctrl+K`, `Ctrl+Z`)
 */

import { store } from '#core/store';
import {
  DEFAULT_LAYOUT_ID,
  OFFICIAL_WALLPAPERS,
  PRESETS,
  findPresetWallpaperById,
} from '#core/presets';
import { idbMedia } from '#core/idb-media';
import { audioHub } from '#core/audio-hub';
import { weatherHub } from '#core/weather-hub';
import { sanitizeHttpUrl } from '#core/url-safety';
import {
  announceStatus,
  closeDialogAnimated,
  closePopoverAnimated,
  isEditableTarget,
  isImeComposing,
  safeViewTransition,
  setupDialogEnhancements,
  setupPopoverPositioning,
  shouldIgnoreGlobalShortcut,
  showToast,
} from '#core/dialog-utils';
import { lightingEngine } from '#lighting/engine';
import { skinBridge } from '#lighting/skin-bridge';
import { GridEngine } from '#grid/engine';
import { mountSiteDock } from '#widgets/site-dock';

const TIME_META = Object.freeze({
  dawn: { icon: '🌅', label: '晨露' },
  noon: { icon: '🌿', label: '晴午' },
  sunset: { icon: '🌇', label: '暮金' },
  night: { icon: '🌙', label: '林夜' },
});

const CROSS_PAGE_LIGHTING_KEY = 'xsl_lighting_pref_v2';
const VALID_CROSS_PAGE_PHASES = new Set(['dawn', 'noon', 'sunset', 'night']);

function resolveCurrentTimePeriod() {
  const mins = new Date().getHours() * 60 + new Date().getMinutes();
  if (mins >= 330 && mins < 540) return 'dawn';
  if (mins >= 540 && mins < 990) return 'noon';
  if (mins >= 990 && mins < 1170) return 'sunset';
  return 'night';
}

function readCrossPageLightingPref() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(CROSS_PAGE_LIGHTING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const mode = parsed.mode === 'manual' ? 'manual' : (parsed.mode === 'auto' ? 'auto' : null);
    const time = VALID_CROSS_PAGE_PHASES.has(parsed.time) ? parsed.time : null;
    const motion = parsed.motion === 'static' ? 'static' : (parsed.motion === 'dynamic' ? 'dynamic' : null);
    if (!mode && !motion) return null;
    return { mode, time, motion, raw };
  } catch (_) {
    return null;
  }
}

let booted = false;

/**
 * Boot the PC desktop workspace. Idempotent across repeated calls.
 */
export async function bootDesktop() {
  if (booted) return;
  booted = true;

  const root = document.documentElement;
  const bootCtx = (typeof window !== 'undefined' && window.__XSL_BOOT__) || {};

  // 1. Hydrate Local-First store (auto-migrates v1 keys or seeds Day-1 defaults)
  let initialState = store.init();
  if (store.isStorageRestricted()) {
    showToast('当前处于隐私存储受限环境，修改仅本次会话有效，可随时导出 JSON 备份', {
      duration: 5000,
    });
  }

  let isApplyingCrossPagePref = false;
  let lastMirroredCrossPageJson = '';

  function mirrorCrossPageLightingPref(lighting = {}) {
    if (isApplyingCrossPagePref) return;
    try {
      if (typeof window === 'undefined' || !window.localStorage) return;
      const timeMode = lighting.timeMode || 'auto';
      const isAuto = timeMode === 'auto';
      const existing = readCrossPageLightingPref();
      const resolvedPeriod = isAuto
        ? (existing?.time || resolveCurrentTimePeriod())
        : (VALID_CROSS_PAGE_PHASES.has(timeMode) ? timeMode : resolveCurrentTimePeriod());
      const serialized = JSON.stringify({
        mode: isAuto ? 'auto' : 'manual',
        time: resolvedPeriod,
        motion: lighting.motionPaused ? 'static' : 'dynamic',
      });
      if (serialized === lastMirroredCrossPageJson) return;
      if (window.localStorage.getItem(CROSS_PAGE_LIGHTING_KEY) === serialized) {
        lastMirroredCrossPageJson = serialized;
        return;
      }
      lastMirroredCrossPageJson = serialized;
      window.localStorage.setItem(CROSS_PAGE_LIGHTING_KEY, serialized);
    } catch (_) {}
  }

  // Reconcile cross-page lighting pref on boot (preserves weatherCoupling/particlesEnabled/interactiveFx)
  const bootCrossPref = readCrossPageLightingPref();
  if (bootCrossPref) {
    lastMirroredCrossPageJson = bootCrossPref.raw || '';
    const curLighting = initialState.lighting || {};
    const nextTimeMode = bootCrossPref.mode === 'auto'
      ? 'auto'
      : (bootCrossPref.mode === 'manual' && bootCrossPref.time
          ? bootCrossPref.time
          : (curLighting.timeMode || 'auto'));
    const nextMotionPaused = bootCrossPref.motion === 'static'
      ? true
      : (bootCrossPref.motion === 'dynamic' ? false : Boolean(curLighting.motionPaused));
    if (nextTimeMode !== curLighting.timeMode || nextMotionPaused !== Boolean(curLighting.motionPaused)) {
      isApplyingCrossPagePref = true;
      try {
        initialState = store.updateSlice(
          'lighting',
          (prev) => ({
            ...prev,
            timeMode: nextTimeMode,
            motionPaused: nextMotionPaused,
          }),
          { silent: true }
        );
      } finally {
        isApplyingCrossPagePref = false;
      }
    }
  }

  // Session-only URL ?wp=1..3 preview (never overwrites persisted custom wallpaper)
  let sessionPreviewWp = bootCtx.previewWp || null;
  let currentSeedHue =
    Number.isFinite(Number(bootCtx.boot?.seedHue)) ? Math.round(Number(bootCtx.boot.seedHue)) : 108;
  let currentZones = Array.isArray(bootCtx.zones) && bootCtx.zones.length === 6 ? bootCtx.zones : null;
  let wallpaperRenderSeq = 0;

  // Lazy-loaded UI controller caches
  let commandPalettePromise = null;
  let widgetDrawerPromise = null;
  let wallpaperPickerPromise = null;
  let zenViewPromise = null;
  let zenViewInstance = null;

  // DOM references
  const wallpaperStage = document.getElementById('wallpaperStage');
  const wallpaperBleedBg = document.getElementById('wallpaperBleedBg');
  const wallpaperSubjectImg = document.getElementById('wallpaperSubjectImg');
  const lightingLayer = document.getElementById('lightingLayer');
  const lightingCanvas = document.getElementById('lightingCanvas');
  const lightingFxCanvas = document.getElementById('lightingFxCanvas');
  const gridEl = document.getElementById('desktopGrid');
  const dockEl = document.getElementById('siteDock');

  // Topbar controls
  const cmdPaletteBtn = document.getElementById('cmdPaletteBtn');
  const editDesktopBtn = document.getElementById('editDesktopBtn');
  const openDrawerBtn = document.getElementById('openDrawerBtn');
  const openWallpaperBtn = document.getElementById('openWallpaperBtn');
  const zenViewBtn = document.getElementById('zenViewBtn');
  const lightingMenuBtn = document.getElementById('lightingMenuBtn');
  const lightingBtnIcon = document.getElementById('lightingBtnIcon');
  const lightingBtnLabel = document.getElementById('lightingBtnLabel');
  const lightingPopover = document.getElementById('lightingPopover');
  const lightingTimeModeGroup = document.getElementById('lightingTimeModeGroup');
  const lightingWeatherCoupling = document.getElementById('lightingWeatherCoupling');
  const lightingParticlesToggle = document.getElementById('lightingParticlesToggle');
  const lightingInteractiveToggle = document.getElementById('lightingInteractiveToggle');
  const motionPauseBtn = document.getElementById('motionPauseBtn');
  const atmosphereWpQuickList = document.getElementById('atmosphereWpQuickList');

  // Edit mode bar controls
  const editUndoBtn = document.getElementById('editUndoBtn');
  const editRedoBtn = document.getElementById('editRedoBtn');
  const editAutoArrangeBtn = document.getElementById('editAutoArrangeBtn');
  const editResetLayoutBtn = document.getElementById('editResetLayoutBtn');
  const editAddWidgetBtn = document.getElementById('editAddWidgetBtn');
  const editDoneBtn = document.getElementById('editDoneBtn');

  let pendingPresetEntrance = false;

  // Global audio fallback pill
  const globalAudioPill = document.getElementById('globalAudioPill');
  const globalAudioLabel = document.getElementById('globalAudioLabel');
  const globalAudioMuteBtn = document.getElementById('globalAudioMuteBtn');

  // Shared Lightbox dialog (single image & multi-slide carousel)
  const sharedLightboxDialog = document.getElementById('sharedLightboxDialog');
  const sharedLightboxTitle = document.getElementById('sharedLightboxTitle');
  const sharedLightboxImg = document.getElementById('sharedLightboxImg');
  const sharedLightboxSubtitle = document.getElementById('sharedLightboxSubtitle');
  const sharedLightboxExtLink = document.getElementById('sharedLightboxExtLink');
  const sharedLightboxCloseBtn = document.getElementById('sharedLightboxCloseBtn');
  const sharedLightboxPrevBtn = document.getElementById('sharedLightboxPrevBtn');
  const sharedLightboxNextBtn = document.getElementById('sharedLightboxNextBtn');
  const sharedLightboxCounter = document.getElementById('sharedLightboxCounter');
  const sharedLightboxDownloadBtn = document.getElementById('sharedLightboxDownloadBtn');
  const sharedLightboxSetWpBtn = document.getElementById('sharedLightboxSetWpBtn');

  // ---------------------------------------------------------------------------
  // Appearance & Dock Attribute Synchronization
  // ---------------------------------------------------------------------------
  function applyAppearance(appearance = {}, seedHue = currentSeedHue) {
    if (!appearance) return;
    if (appearance.glassBlur != null) {
      root.style.setProperty('--glass-blur', `${appearance.glassBlur}px`);
    }
    if (appearance.cardOpacity != null) {
      root.style.setProperty('--card-opacity', String(appearance.cardOpacity));
    }
    if (appearance.cardRadius != null) {
      root.style.setProperty('--card-radius', `${appearance.cardRadius}px`);
    }
    if (appearance.gridGap != null) {
      root.style.setProperty('--grid-gap', `${appearance.gridGap}px`);
    }
    if (appearance.lightIntensity != null) {
      root.style.setProperty('--light-intensity', String(appearance.lightIntensity));
    }
    if (appearance.wallpaperDim != null) {
      root.style.setProperty('--wallpaper-dim', String(appearance.wallpaperDim));
    }

    if (appearance.adaptiveSeedFromWallpaper) {
      root.dataset.adaptiveSeed = 'true';
      root.style.setProperty('--seed-hue', String(seedHue));
    } else {
      root.removeAttribute('data-adaptive-seed');
      root.style.setProperty('--seed-hue', '108');
    }

    if (appearance.dockPosition === 'left') {
      root.setAttribute('data-dock-position', 'left');
    } else {
      root.removeAttribute('data-dock-position');
    }
    if (appearance.dockAutoHide) {
      root.setAttribute('data-dock-autohide', 'true');
    } else {
      root.removeAttribute('data-dock-autohide');
    }
  }

  // ---------------------------------------------------------------------------
  // Shared Lightbox Controller (Single Image & Multi-Slide Carousel)
  // ---------------------------------------------------------------------------
  let lightboxSlides = [];
  let lightboxIndex = 0;

  function resolveSafeLightboxDownloadUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    if (/^assets\/[a-zA-Z0-9/_\-.]+$/.test(trimmed) && !trimmed.includes('..')) {
      return trimmed;
    }
    return sanitizeHttpUrl(trimmed);
  }

  function deriveDownloadFilename(url, title) {
    const cleanUrl = String(url || '').split(/[?#]/)[0];
    const extMatch = /\.(png|jpe?g|webp|gif|avif)$/i.exec(cleanUrl);
    const ext = extMatch ? extMatch[0].toLowerCase() : '.jpg';
    const base = String(title || 'xiaosonglu-artwork')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 64) || 'xiaosonglu-artwork';
    return `${base}${ext}`;
  }

  function applyPresetWallpaperFromId(presetWp) {
    if (!presetWp) return;
    sessionPreviewWp = null;
    const patch = {
      source: 'preset',
      id: presetWp.id,
      coverPos: presetWp.defaultCoverPos || (presetWp.orientation === 'landscape' ? 'center center' : 'center 18%'),
    };
    if (presetWp.defaultFitMode) {
      patch.fitMode = presetWp.defaultFitMode;
    } else if (presetWp.orientation === 'landscape') {
      patch.fitMode = 'cover';
    } else {
      patch.fitMode = 'ambient-bleed';
    }
    store.updateSlice('wallpaper', (prev) => ({ ...(prev || {}), ...patch }));
    syncQuickWallpapers(store.getState().wallpaper);
    showToast(`已切换壁纸：${presetWp.title} 🌿`);
    announceStatus(`已切换壁纸为 ${presetWp.title}`);
  }

  function renderLightboxSlide() {
    if (!sharedLightboxImg) return;
    const slide = lightboxSlides[lightboxIndex];
    if (!slide) return;

    if (sharedLightboxTitle) sharedLightboxTitle.textContent = slide.title || '原图预览';
    // Must set no-referrer BEFORE assigning .src so Bilibili hdslb.com fan arts never 403
    sharedLightboxImg.referrerPolicy = 'no-referrer';
    sharedLightboxImg.src = slide.src;
    sharedLightboxImg.alt = slide.alt || slide.title || '';
    if (sharedLightboxSubtitle) sharedLightboxSubtitle.textContent = slide.subtitle || '';

    if (sharedLightboxExtLink) {
      const safeUrl = slide.linkUrl ? sanitizeHttpUrl(slide.linkUrl) : '';
      if (safeUrl) {
        sharedLightboxExtLink.href = safeUrl;
        sharedLightboxExtLink.textContent = slide.linkLabel || '查看原动态 →';
        sharedLightboxExtLink.hidden = false;
      } else {
        sharedLightboxExtLink.hidden = true;
      }
    }

    const hasMultiple = lightboxSlides.length > 1;
    if (sharedLightboxPrevBtn) sharedLightboxPrevBtn.hidden = !hasMultiple;
    if (sharedLightboxNextBtn) sharedLightboxNextBtn.hidden = !hasMultiple;
    if (sharedLightboxCounter) {
      sharedLightboxCounter.hidden = !hasMultiple;
      sharedLightboxCounter.textContent = hasMultiple
        ? `${lightboxIndex + 1} / ${lightboxSlides.length}`
        : '';
    }

    if (sharedLightboxDownloadBtn) {
      const dlUrl = resolveSafeLightboxDownloadUrl(slide.downloadUrl || slide.src);
      if (dlUrl) {
        sharedLightboxDownloadBtn.hidden = false;
        const filename = slide.downloadName || deriveDownloadFilename(dlUrl, slide.title);
        sharedLightboxDownloadBtn.dataset.downloadUrl = dlUrl;
        sharedLightboxDownloadBtn.dataset.downloadName = filename;
        if (sharedLightboxDownloadBtn.tagName === 'A') {
          sharedLightboxDownloadBtn.href = dlUrl;
          sharedLightboxDownloadBtn.referrerPolicy = 'no-referrer';
          sharedLightboxDownloadBtn.rel = 'noopener noreferrer';
          if (/^https?:\/\//i.test(dlUrl)) {
            sharedLightboxDownloadBtn.target = '_blank';
            sharedLightboxDownloadBtn.removeAttribute('download');
          } else {
            sharedLightboxDownloadBtn.removeAttribute('target');
            sharedLightboxDownloadBtn.setAttribute('download', filename);
          }
        }
      } else {
        sharedLightboxDownloadBtn.hidden = true;
      }
    }

    if (sharedLightboxSetWpBtn) {
      const presetWp = slide.wallpaperId ? findPresetWallpaperById(slide.wallpaperId) : null;
      if (presetWp) {
        const curWp = store.getState()?.wallpaper || {};
        const isCurrent = !sessionPreviewWp && curWp.source !== 'custom' && curWp.id === presetWp.id;
        sharedLightboxSetWpBtn.hidden = false;
        sharedLightboxSetWpBtn.disabled = isCurrent;
        sharedLightboxSetWpBtn.textContent = isCurrent ? '已是当前壁纸' : '设为壁纸';
      } else {
        sharedLightboxSetWpBtn.hidden = true;
      }
    }
  }

  function stepLightbox(delta) {
    if (lightboxSlides.length <= 1) return;
    lightboxIndex = (lightboxIndex + delta + lightboxSlides.length) % lightboxSlides.length;
    renderLightboxSlide();
    const cur = lightboxSlides[lightboxIndex];
    announceStatus(
      `第 ${lightboxIndex + 1} 张，共 ${lightboxSlides.length} 张${cur?.title ? `：${cur.title}` : ''}`,
      { debounceMs: 120 }
    );
  }

  if (sharedLightboxDialog) {
    setupDialogEnhancements(sharedLightboxDialog);
    sharedLightboxCloseBtn?.addEventListener('click', () => {
      closeDialogAnimated(sharedLightboxDialog);
    });
    sharedLightboxPrevBtn?.addEventListener('click', () => stepLightbox(-1));
    sharedLightboxNextBtn?.addEventListener('click', () => stepLightbox(1));
    sharedLightboxDownloadBtn?.addEventListener('click', (e) => {
      if (sharedLightboxDownloadBtn.tagName === 'A') return;
      e.preventDefault();
      const dlUrl = sharedLightboxDownloadBtn.dataset.downloadUrl || '';
      const filename = sharedLightboxDownloadBtn.dataset.downloadName || 'xiaosonglu-artwork.jpg';
      if (!dlUrl) return;
      const a = document.createElement('a');
      a.href = dlUrl;
      a.referrerPolicy = 'no-referrer';
      a.rel = 'noopener noreferrer';
      if (/^https?:\/\//i.test(dlUrl)) {
        a.target = '_blank';
      } else {
        a.download = filename;
      }
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
    sharedLightboxSetWpBtn?.addEventListener('click', () => {
      const slide = lightboxSlides[lightboxIndex];
      const presetWp = slide?.wallpaperId ? findPresetWallpaperById(slide.wallpaperId) : null;
      if (!presetWp) return;
      applyPresetWallpaperFromId(presetWp);
      renderLightboxSlide();
    });
    sharedLightboxDialog.addEventListener('keydown', (e) => {
      if (!sharedLightboxDialog.open || lightboxSlides.length <= 1) return;
      if (isImeComposing(e) || isEditableTarget(e)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepLightbox(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepLightbox(1);
      }
    });
  }

  function openLightbox(opts = {}) {
    if (!sharedLightboxDialog || !sharedLightboxImg) return;
    let normalizedSlides = [];
    if (Array.isArray(opts.slides) && opts.slides.length > 0) {
      normalizedSlides = opts.slides
        .filter((item) => item && typeof item.src === 'string' && item.src.trim())
        .map((item) => ({
          src: item.src,
          alt: item.alt || item.title || '',
          title: item.title || opts.title || '原图预览',
          subtitle: item.subtitle ?? opts.subtitle ?? '',
          linkUrl: item.linkUrl ?? opts.linkUrl ?? '',
          linkLabel: item.linkLabel || opts.linkLabel || '查看原动态 →',
          downloadUrl: item.downloadUrl || item.src,
          downloadName: item.downloadName || '',
          wallpaperId: item.wallpaperId || '',
        }));
    } else if (typeof opts.src === 'string' && opts.src.trim()) {
      normalizedSlides = [
        {
          src: opts.src,
          alt: opts.alt || opts.title || '',
          title: opts.title || '原图预览',
          subtitle: opts.subtitle || '',
          linkUrl: opts.linkUrl || '',
          linkLabel: opts.linkLabel || '查看原动态 →',
          downloadUrl: opts.downloadUrl || opts.src,
          downloadName: opts.downloadName || '',
          wallpaperId: opts.wallpaperId || '',
        },
      ];
    }
    if (normalizedSlides.length === 0) return;

    lightboxSlides = normalizedSlides;
    const requestedIdx = Number.isInteger(opts.index) ? opts.index : Number(opts.index || 0);
    lightboxIndex = Math.max(0, Math.min(normalizedSlides.length - 1, Number.isFinite(requestedIdx) ? Math.floor(requestedIdx) : 0));
    renderLightboxSlide();

    if (!sharedLightboxDialog.open) {
      sharedLightboxDialog.showModal();
    }
  }

  function resetDefaultLayoutWithTransition() {
    const preset = PRESETS[DEFAULT_LAYOUT_ID];
    const layoutName = preset?.name || '晴空浮岛';
    pendingPresetEntrance = true;
    safeViewTransition(
      () => {
        store.resetToDefaultLayout({ recordUndo: true });
      },
      () => {
        pendingPresetEntrance = false;
      }
    );
    showToast(`已恢复默认布局「${layoutName}」✨`, {
      actionLabel: '撤销',
      onAction: () => store.undo(),
    });
    announceStatus(`已恢复默认桌面布局 ${layoutName}`);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Lazy Overlay Loaders (Command Palette / Widget Drawer / Wallpaper Picker / Zen)
  // ---------------------------------------------------------------------------
  async function getCommandPalette() {
    if (!commandPalettePromise) {
      commandPalettePromise = import('#ui/command-palette')
        .then((mod) =>
          mod.initCommandPalette({
            isEditMode: () => gridEngine.isEditMode(),
            onToggleEditMode: () => gridEngine.setEditMode(!gridEngine.isEditMode()),
            onOpenDrawer: (tab) => openWidgetDrawer(tab),
            onOpenWallpaperPicker: () => openWallpaperPicker(),
            onToggleZen: (triggerEl) => toggleZenView(triggerEl),
            onResetLayout: () => resetDefaultLayoutWithTransition(),
            onApplyPreset: () => resetDefaultLayoutWithTransition(),
            onAutoArrange: () => gridEngine.autoArrange(),
          })
        )
        .catch((err) => {
          commandPalettePromise = null;
          throw err;
        });
    }
    return commandPalettePromise;
  }

  async function openCommandPalette(initialQuery = '') {
    try {
      const palette = await getCommandPalette();
      palette.open(initialQuery);
    } catch (err) {
      console.warn('[app] Failed to load command-palette:', err);
      showToast('命令面板加载失败，请刷新重试');
    }
  }

  async function toggleCommandPalette(initialQuery = '') {
    try {
      const palette = await getCommandPalette();
      palette.toggle(initialQuery);
    } catch (err) {
      console.warn('[app] Failed to toggle command-palette:', err);
    }
  }

  async function openWidgetDrawer(tab = 'catalog') {
    try {
      if (!widgetDrawerPromise) {
        widgetDrawerPromise = import('#ui/widget-drawer')
          .then((mod) =>
            mod.initWidgetDrawer({
              onEnterEditMode: () => gridEngine.setEditMode(true),
              onOpenCommandPalette: () => openCommandPalette(),
              onResetLayout: () => resetDefaultLayoutWithTransition(),
              onApplyPreset: () => resetDefaultLayoutWithTransition(),
            })
          )
          .catch((err) => {
            widgetDrawerPromise = null;
            throw err;
          });
      }
      const drawer = await widgetDrawerPromise;
      drawer.open(tab);
    } catch (err) {
      console.warn('[app] Failed to load widget-drawer:', err);
      showToast('定制抽屉加载失败，请刷新重试');
    }
  }

  async function openWallpaperPicker() {
    try {
      if (!wallpaperPickerPromise) {
        wallpaperPickerPromise = import('#ui/wallpaper-picker')
          .then((mod) =>
            mod.initWallpaperPicker({
              onWallpaperChange: () => {
                // Explicit user selection exits any temporary ?wp=1..3 URL preview
                sessionPreviewWp = null;
                renderWallpaperStage(store.getState());
              },
            })
          )
          .catch((err) => {
            wallpaperPickerPromise = null;
            throw err;
          });
      }
      const picker = await wallpaperPickerPromise;
      picker.open();
    } catch (err) {
      console.warn('[app] Failed to load wallpaper-picker:', err);
      showToast('壁纸选择器加载失败，请刷新重试');
    }
  }

  async function toggleZenView(triggerEl = null) {
    if (gridEngine.isEditMode()) return;
    try {
      if (!zenViewPromise) {
        zenViewPromise = import('#ui/zen-view')
          .then((mod) => {
            zenViewInstance = mod.initZenView({
              isEditMode: () => gridEngine.isEditMode(),
              onStateChange: (isZen) => {
                zenViewBtn?.classList.toggle('is-active', Boolean(isZen));
                syncGlobalAudioPill();
              },
            });
            return zenViewInstance;
          })
          .catch((err) => {
            zenViewPromise = null;
            throw err;
          });
      }
      const zen = await zenViewPromise;
      zen.toggle(triggerEl);
    } catch (err) {
      console.warn('[app] Failed to load zen-view:', err);
    }
  }

  // ---------------------------------------------------------------------------
  // 24x12 Magnetic Grid Engine & Edge Site Dock
  // ---------------------------------------------------------------------------
  function syncEditModeControls(editing) {
    if (editDesktopBtn) {
      editDesktopBtn.classList.toggle('is-active', editing);
      editDesktopBtn.setAttribute('aria-pressed', editing ? 'true' : 'false');
    }
    syncUndoRedoButtons();
  }

  function syncUndoRedoButtons() {
    if (editUndoBtn) editUndoBtn.disabled = !store.canUndo();
    if (editRedoBtn) editRedoBtn.disabled = !store.canRedo();
  }

  const gridEngine = new GridEngine(gridEl, {
    store,
    lightingEngine,
    onEditModeChange: (editing) => syncEditModeControls(editing),
    onOpenDrawer: (tab) => openWidgetDrawer(tab || 'catalog'),
    onResetLayout: () => resetDefaultLayoutWithTransition(),
    onApplyPreset: () => resetDefaultLayoutWithTransition(),
    onOpenLightbox: (opts) => openLightbox(opts),
    onOpenCommandPalette: () => openCommandPalette(),
    onToggleZen: () => toggleZenView(),
  });

  // ---------------------------------------------------------------------------
  // 60fps Pre-Baked Wallpaper Stage & 3x2 Spatial Luminance Sampling
  // ---------------------------------------------------------------------------
  async function renderWallpaperStage(state) {
    if (!wallpaperStage || !wallpaperBleedBg || !wallpaperSubjectImg) return;
    const seq = ++wallpaperRenderSeq;
    const wp = state?.wallpaper || {};
    const fitMode = wp.fitMode || 'ambient-bleed';
    const focalAlign = wp.focalAlign === 'center' ? 'center' : 'right';
    const coverPos = wp.coverPos || 'center 18%';

    wallpaperStage.setAttribute('data-fit', fitMode);
    wallpaperStage.setAttribute('data-focal', focalAlign);
    wallpaperStage.style.setProperty('--wp-cover-pos', coverPos);

    // Resolve target media descriptor (session ?wp=1..3 preview takes precedence without mutating store)
    let targetUrl = '';
    let targetW = 0;
    let targetH = 0;
    let knownLqip = '';
    let knownZones = null;
    let knownHue = currentSeedHue;
    let isSessionPreview = false;

    if (sessionPreviewWp && sessionPreviewWp.file) {
      isSessionPreview = true;
      targetUrl = sessionPreviewWp.file;
      targetW = sessionPreviewWp.w || 0;
      targetH = sessionPreviewWp.h || 0;
    } else if (wp.source === 'custom') {
      // Paint cached bleedLqip immediately while awaiting IDB Blob (zero flash)
      if (bootCtx.bleedLqip && !wallpaperBleedBg.style.backgroundImage) {
        wallpaperBleedBg.style.backgroundImage = `url("${bootCtx.bleedLqip}")`;
        wallpaperBleedBg.removeAttribute('data-cold-blur');
      }
      const preview = await idbMedia.getWallpaperPreviewUrl(wp);
      if (seq !== wallpaperRenderSeq) return;
      targetUrl = preview.url;
      targetW = preview.width || 0;
      targetH = preview.height || 0;
      knownLqip = preview.bleedLqip || '';
      knownZones = Array.isArray(preview.zones) && preview.zones.length === 6 ? preview.zones : null;
      if (Number.isFinite(Number(preview.seedHue))) knownHue = Math.round(Number(preview.seedHue));
    } else {
      const official = findPresetWallpaperById(wp.id) || OFFICIAL_WALLPAPERS[1];
      targetUrl = official.file;
      targetW = official.width;
      targetH = official.height;
      const bootWp = bootCtx.boot?.wallpaper;
      if (
        bootWp &&
        bootWp.source !== 'custom' &&
        bootWp.id === official.id &&
        bootWp.fitMode === fitMode &&
        bootWp.focalAlign === focalAlign
      ) {
        if (typeof bootCtx.bleedLqip === 'string' && bootCtx.bleedLqip) {
          knownLqip = bootCtx.bleedLqip;
        }
        if (Array.isArray(bootCtx.zones) && bootCtx.zones.length === 6) {
          knownZones = bootCtx.zones;
        }
      }
    }

    // Apply LCP subject image (explicit dimensions -> 0 CLS, async decoding -> snappy INP)
    if (targetW > 0) wallpaperSubjectImg.width = targetW;
    if (targetH > 0) wallpaperSubjectImg.height = targetH;
    if (targetUrl && wallpaperSubjectImg.getAttribute('src') !== targetUrl) {
      wallpaperSubjectImg.src = targetUrl;
    }

    // Apply cached pre-baked bleedLqip (0 runtime blur) OR cold-start fallback until baked
    if (knownLqip) {
      wallpaperBleedBg.style.backgroundImage = `url("${knownLqip}")`;
      wallpaperBleedBg.removeAttribute('data-cold-blur');
    } else if (targetUrl) {
      wallpaperBleedBg.style.backgroundImage = `url("${targetUrl}")`;
      wallpaperBleedBg.setAttribute('data-cold-blur', 'true');
    }

    if (knownZones) {
      currentZones = knownZones;
      currentSeedHue = knownHue;
      applyAppearance(state.appearance, currentSeedHue);
      gridEngine.applyZoneTones(knownZones);
    }

    // If bleedLqip or 3x2 spatial zones are missing (cold start or fitMode/focalAlign changed),
    // compute offscreen once (< 0.4ms bake) and remove cold blur immediately.
    if ((!knownLqip || !knownZones) && targetUrl) {
      try {
        const optical = await idbMedia.computeBleedAndZones(targetUrl, fitMode, focalAlign);
        if (seq !== wallpaperRenderSeq) return;

        if (optical?.bleedLqip) {
          wallpaperBleedBg.style.backgroundImage = `url("${optical.bleedLqip}")`;
          wallpaperBleedBg.removeAttribute('data-cold-blur');
        }
        if (Array.isArray(optical?.zones) && optical.zones.length === 6) {
          currentZones = optical.zones;
          gridEngine.applyZoneTones(optical.zones);
        }
        if (Number.isFinite(Number(optical?.seedHue))) {
          currentSeedHue = Math.round(Number(optical.seedHue));
          applyAppearance(store.getState().appearance, currentSeedHue);
        }

        if (!isSessionPreview) {
          bootCtx.bleedLqip = optical?.bleedLqip || '';
          bootCtx.zones = optical?.zones || null;
          store.syncBootSnapshot({
            bleedLqip: optical?.bleedLqip || '',
            zones: optical?.zones || null,
            seedHue: currentSeedHue,
            width: targetW,
            height: targetH,
          });
        }
      } catch (err) {
        console.warn('[app] Wallpaper optical sampling fallback:', err);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Unified Atmosphere & Skin Center Popover + WCAG 2.2.2 Motion Pause
  // ---------------------------------------------------------------------------
  function syncAtmosphereTrigger(lighting = store.getState()?.lighting || {}) {
    const activeSkin = skinBridge.getActiveSkin();
    const timeMode = lighting.timeMode || 'auto';
    const paused = Boolean(lighting.motionPaused);

    if (lightingMenuBtn) {
      lightingMenuBtn.classList.toggle('is-christmas', activeSkin === 'christmas');
      lightingMenuBtn.classList.toggle('is-midautumn', activeSkin === 'midautumn');
      lightingMenuBtn.classList.toggle('is-paused', paused);
    }

    let icon = '🌿';
    let label = '晴午';
    if (activeSkin === 'christmas') {
      icon = '🎄';
      label = '圣诞';
    } else if (activeSkin === 'midautumn') {
      icon = '🥮';
      label = '中秋';
    } else if (paused) {
      icon = '⏸';
      label = '已暂停';
    } else {
      const period = timeMode === 'auto' ? resolveCurrentTimePeriod() : timeMode;
      const meta = TIME_META[period] || TIME_META.noon;
      icon = meta.icon;
      label = meta.label;
    }

    if (lightingBtnIcon) lightingBtnIcon.textContent = icon;
    if (lightingBtnLabel) lightingBtnLabel.textContent = label;
  }

  function syncQuickWallpapers(wp = store.getState()?.wallpaper || {}) {
    if (!atmosphereWpQuickList) return;
    for (const btn of atmosphereWpQuickList.querySelectorAll('[data-quick-wp-id]')) {
      const isActive = wp.source !== 'custom' && wp.id === btn.dataset.quickWpId;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }

  function syncLightingControls(lighting = {}) {
    const timeMode = lighting.timeMode || 'auto';
    syncAtmosphereTrigger(lighting);
    if (lightingTimeModeGroup) {
      for (const btn of lightingTimeModeGroup.querySelectorAll('[data-time-mode]')) {
        const isActive = btn.dataset.timeMode === timeMode;
        btn.classList.toggle('is-active', isActive);
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      }
    }
    if (lightingWeatherCoupling) {
      lightingWeatherCoupling.checked = lighting.weatherCoupling !== false;
    }
    if (lightingParticlesToggle) {
      lightingParticlesToggle.checked = lighting.particlesEnabled !== false;
    }
    if (lightingInteractiveToggle) {
      lightingInteractiveToggle.checked = lighting.interactiveFx !== false;
    }
    if (motionPauseBtn) {
      // WCAG 2.2.2: label switches dynamically WITHOUT redundant aria-pressed
      motionPauseBtn.textContent = lighting.motionPaused ? '开启动态' : '暂停动态';
      motionPauseBtn.classList.toggle('is-active', Boolean(lighting.motionPaused));
    }
  }

  if (lightingMenuBtn && lightingPopover) {
    setupPopoverPositioning(lightingMenuBtn, lightingPopover, { placement: 'bottom-end' });
  }

  atmosphereWpQuickList?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quick-wp-id]');
    if (!btn) return;
    const wpId = btn.dataset.quickWpId;
    const presetWp = findPresetWallpaperById(wpId);
    if (!presetWp) return;
    applyPresetWallpaperFromId(presetWp);
  });

  lightingTimeModeGroup?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-time-mode]');
    if (!btn) return;
    const mode = btn.dataset.timeMode;
    const prevSkin = skinBridge.getActiveSkin();
    const prevMode = store.getState()?.lighting?.timeMode || 'auto';

    const applyPhaseSwitch = () => {
      store.updateSlice('lighting', (prev) => ({ ...prev, timeMode: mode }));
      lightingEngine.setTimeMode(mode);
      mirrorCrossPageLightingPref(store.getState().lighting);

      if (prevSkin !== 'default') {
        skinBridge.setSkin('default');
        const prevSkinName = prevSkin === 'christmas' ? '圣诞皮肤' : (prevSkin === 'midautumn' ? '中秋皮肤' : '节日皮肤');
        const modeLabel = mode === 'auto'
          ? `自动 · ${TIME_META[resolveCurrentTimePeriod()]?.label || '自然'}`
          : (TIME_META[mode]?.label || btn.textContent.trim());
        showToast(`已暂离${prevSkinName}，切换为「${modeLabel}」光影`);
      }

      if (currentZones) {
        gridEngine.applyZoneTones(currentZones);
      }
      announceStatus(`光源时段已切换为${btn.textContent}`);
    };

    if (prevSkin === 'default' && prevMode !== mode) {
      root.dataset.lightingTransition = 'true';
      safeViewTransition(applyPhaseSwitch, () => {
        delete root.dataset.lightingTransition;
      });
    } else {
      applyPhaseSwitch();
    }
  });

  lightingWeatherCoupling?.addEventListener('change', () => {
    const enabled = Boolean(lightingWeatherCoupling.checked);
    store.updateSlice('lighting', (prev) => ({ ...prev, weatherCoupling: enabled }));
  });

  lightingParticlesToggle?.addEventListener('change', () => {
    const enabled = Boolean(lightingParticlesToggle.checked);
    store.updateSlice('lighting', (prev) => ({ ...prev, particlesEnabled: enabled }));
  });

  lightingInteractiveToggle?.addEventListener('change', () => {
    const enabled = Boolean(lightingInteractiveToggle.checked);
    store.updateSlice('lighting', (prev) => ({ ...prev, interactiveFx: enabled }));
    if (typeof lightingEngine.setInteractiveFx === 'function') {
      lightingEngine.setInteractiveFx(enabled);
    }
    announceStatus(enabled ? '已开启鼠标互动特效' : '已关闭鼠标互动特效');
  });

  motionPauseBtn?.addEventListener('click', () => {
    const cur = Boolean(store.getState().lighting?.motionPaused);
    const nextPaused = !cur;
    store.updateSlice('lighting', (prev) => ({ ...prev, motionPaused: nextPaused }));
    lightingEngine.setMotionPaused(nextPaused);
    mirrorCrossPageLightingPref(store.getState().lighting);
    announceStatus(nextPaused ? '已暂停所有桌面背景动态效果' : '已开启桌面背景动态效果');
  });

  // ---------------------------------------------------------------------------
  // WCAG 2.2.2 Global Audio Fallback Mute Pill
  // ---------------------------------------------------------------------------
  function isWidgetVisibleOnCanvas(type) {
    const widgets = store.getState()?.layout?.widgets || [];
    for (const w of widgets) {
      if (w.type === type) return true;
      if (w.type === 'smart-stack' && Array.isArray(w.children)) {
        const activeIdx = Math.max(0, Math.min(w.viewPrefs?.activeIndex || 0, w.children.length - 1));
        if (w.children[activeIdx]?.type === type) return true;
      }
    }
    return false;
  }

  function syncGlobalAudioPill() {
    if (!globalAudioPill || !globalAudioLabel) return;
    const radioState = audioHub.getState();
    const radioPlaying = Boolean(radioState?.isPlaying);
    const ambientPlaying = Boolean(window.__xslAmbientPlaying || window.__xslAmbientActive);
    const inZen = Boolean(zenViewInstance && zenViewInstance.isActive());

    // In Zen View, Zen exit bar already hosts its own mini-audio pill
    if (inZen || (!radioPlaying && !ambientPlaying)) {
      globalAudioPill.hidden = true;
      return;
    }

    const radioOffCanvas = radioPlaying && !isWidgetVisibleOnCanvas('mini-radio');
    const ambientOffCanvas = ambientPlaying && !isWidgetVisibleOnCanvas('ambient-mixer');

    if (!radioOffCanvas && !ambientOffCanvas) {
      globalAudioPill.hidden = true;
      return;
    }

    const parts = [];
    if (radioPlaying) {
      const title = radioState.currentSong?.display_song_name || radioState.currentSong?.song_name || '黑胶电台';
      parts.push(`🎵 ${title}`);
    }
    if (ambientPlaying) {
      parts.push('🌿 自然白噪音');
    }
    globalAudioLabel.textContent = parts.join(' · ');
    globalAudioPill.hidden = false;
  }

  globalAudioMuteBtn?.addEventListener('click', async () => {
    audioHub.stopAll();
    if (window.__xslAmbientPlaying || window.__xslAmbientActive) {
      try {
        const mod = await import('#widgets/ambient-mixer');
        mod.ambientMixer?.mute?.(200);
      } catch (_) {}
    }
    syncGlobalAudioPill();
    showToast('已静音当前音频');
    announceStatus('已暂停并静音全部音频');
  });

  audioHub.subscribe(() => syncGlobalAudioPill());
  window.addEventListener('xsl-ambient-state', () => syncGlobalAudioPill());

  // ---------------------------------------------------------------------------
  // Topbar & Edit Bar Button Wiring
  // ---------------------------------------------------------------------------
  cmdPaletteBtn?.addEventListener('click', () => openCommandPalette());
  editDesktopBtn?.addEventListener('click', () => {
    gridEngine.setEditMode(!gridEngine.isEditMode());
  });
  openDrawerBtn?.addEventListener('click', () => openWidgetDrawer('catalog'));
  openWallpaperBtn?.addEventListener('click', () => {
    if (lightingPopover) {
      closePopoverAnimated(lightingPopover);
    }
    openWallpaperPicker();
  });
  zenViewBtn?.addEventListener('click', () => toggleZenView(zenViewBtn));

  editUndoBtn?.addEventListener('click', () => {
    if (store.undo()) {
      showToast('已撤销上一步布局修改');
      announceStatus('已撤销上一步布局修改');
    }
  });
  editRedoBtn?.addEventListener('click', () => {
    if (store.redo()) {
      showToast('已重做布局修改');
      announceStatus('已重做布局修改');
    }
  });
  editAutoArrangeBtn?.addEventListener('click', () => {
    gridEngine.autoArrange();
  });
  editResetLayoutBtn?.addEventListener('click', () => {
    resetDefaultLayoutWithTransition();
  });
  editAddWidgetBtn?.addEventListener('click', () => openWidgetDrawer('catalog'));
  editDoneBtn?.addEventListener('click', () => gridEngine.setEditMode(false));

  // Cross-component custom event bridges
  window.addEventListener('xsl-open-drawer', (e) => {
    openWidgetDrawer(e?.detail?.tab || 'catalog');
  });
  window.addEventListener('xsl-open-command-palette', (e) => {
    openCommandPalette(e?.detail?.query || '');
  });
  window.addEventListener('xsl-open-wallpaper-picker', () => {
    openWallpaperPicker();
  });
  window.addEventListener('xsl-toggle-zen', () => {
    toggleZenView();
  });

  // ---------------------------------------------------------------------------
  // Global Keyboard Shortcuts (Guarded against Inputs / Dialogs / IME)
  // ---------------------------------------------------------------------------
  document.addEventListener('keydown', (e) => {
    if (isImeComposing(e)) return;

    // Ctrl+K / Cmd+K -> Global Command Palette
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      toggleCommandPalette();
      return;
    }

    // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y -> Layout Undo / Redo (never hijack text editing)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !isEditableTarget(e) && !document.querySelector('dialog[open]')) {
      const lower = e.key.toLowerCase();
      if (lower === 'z' && !e.shiftKey) {
        if (store.canUndo()) {
          e.preventDefault();
          store.undo();
          showToast('已撤销布局修改');
        }
        return;
      }
      if ((lower === 'z' && e.shiftKey) || lower === 'y') {
        if (store.canRedo()) {
          e.preventDefault();
          store.redo();
          showToast('已重做布局修改');
        }
        return;
      }
    }

    // Single-key shortcuts strictly guarded via shouldIgnoreGlobalShortcut()
    if (e.defaultPrevented || shouldIgnoreGlobalShortcut(e)) return;

    if (e.key === '/') {
      e.preventDefault();
      openCommandPalette();
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'e') {
      e.preventDefault();
      gridEngine.setEditMode(!gridEngine.isEditMode());
      return;
    }
    if (key === 'z') {
      e.preventDefault();
      toggleZenView();
    }
  });

  // ---------------------------------------------------------------------------
  // Initial Boot Sequence
  // ---------------------------------------------------------------------------
  applyAppearance(initialState.appearance, currentSeedHue);
  syncLightingControls(initialState.lighting);
  syncQuickWallpapers(initialState.wallpaper);

  function applyLightingState(state) {
    const lighting = state?.lighting || {};
    const appearance = state?.appearance || {};
    lightingEngine.applyState(
      {
        ...lighting,
        interactiveFx: lighting.interactiveFx !== false,
        lightIntensity: appearance.lightIntensity,
      },
      state?.wallpaper || null
    );
  }

  lightingEngine.init({
    layerEl: lightingLayer,
    canvasEl: lightingCanvas,
    fxCanvasEl: lightingFxCanvas,
  });
  applyLightingState(initialState);

  // Lightweight passive viewport scroll-freeze controller (pauses canvas RAF during scroll on compact viewports)
  let scrollIdleTimer = null;
  const onViewportScroll = () => {
    if (!root.classList.contains('motion-scrolling')) {
      root.classList.add('motion-scrolling');
    }
    if (scrollIdleTimer) {
      window.clearTimeout(scrollIdleTimer);
    }
    scrollIdleTimer = window.setTimeout(() => {
      scrollIdleTimer = null;
      root.classList.remove('motion-scrolling');
      document.dispatchEvent(new Event('motion-scroll-idle'));
    }, 140);
  };
  window.addEventListener('scroll', onViewportScroll, { passive: true });

  skinBridge.init({ lightingEngine });
  syncAtmosphereTrigger(initialState.lighting);
  skinBridge.subscribe(() => {
    syncAtmosphereTrigger(store.getState().lighting);
    if (currentZones) {
      gridEngine.applyZoneTones(currentZones);
    }
  });

  // Re-apply 3x2 widget tones & topbar label whenever LightingEngine transitions phase (incl. auto clock ticks)
  window.addEventListener('xsl-lighting-period-changed', () => {
    syncAtmosphereTrigger(store.getState().lighting);
    if (currentZones) {
      gridEngine.applyZoneTones(currentZones);
    }
  });

  // Live cross-tab sync when main site (index/buttons/memes) updates shared lighting pref on same origin
  window.addEventListener('storage', (e) => {
    if (!e || e.key !== CROSS_PAGE_LIGHTING_KEY) return;
    if (e.newValue === lastMirroredCrossPageJson) return;
    let parsed = null;
    try {
      parsed = e.newValue ? JSON.parse(e.newValue) : null;
    } catch (_) {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const mode = parsed.mode === 'manual' ? 'manual' : (parsed.mode === 'auto' ? 'auto' : null);
    const time = VALID_CROSS_PAGE_PHASES.has(parsed.time) ? parsed.time : null;
    const motion = parsed.motion === 'static' ? 'static' : (parsed.motion === 'dynamic' ? 'dynamic' : null);
    if (!mode && !motion) return;

    const curLighting = store.getState().lighting || {};
    const nextTimeMode = mode === 'auto'
      ? 'auto'
      : (mode === 'manual' && time ? time : (curLighting.timeMode || 'auto'));
    const nextMotionPaused = motion === 'static'
      ? true
      : (motion === 'dynamic' ? false : Boolean(curLighting.motionPaused));

    lastMirroredCrossPageJson = e.newValue || '';
    if (nextTimeMode === curLighting.timeMode && nextMotionPaused === Boolean(curLighting.motionPaused)) {
      return;
    }

    isApplyingCrossPagePref = true;
    try {
      store.updateSlice('lighting', (prev) => ({
        ...prev,
        timeMode: nextTimeMode,
        motionPaused: nextMotionPaused,
      }));
    } finally {
      isApplyingCrossPagePref = false;
    }
  });

  // Mount independent edge site dock
  const siteDockInstance = dockEl ? mountSiteDock(dockEl, { store }) : null;

  // Initialize and render 24x12 magnetic grid with staggered entrance
  await gridEngine.init();
  gridEngine.render(initialState.layout.widgets, { animate: false, enterAnimation: true });
  if (currentZones) {
    gridEngine.applyZoneTones(currentZones);
  }
  syncUndoRedoButtons();
  syncGlobalAudioPill();

  // Render wallpaper stage (reuses pre-baked bleedLqip when cached, or bakes once offscreen)
  renderWallpaperStage(initialState);

  // Subscribe to store updates with targeted partial reconciliation
  let prevAppearanceJson = JSON.stringify(initialState.appearance);
  let prevWallpaperJson = JSON.stringify(initialState.wallpaper);
  let prevLightingJson = JSON.stringify(initialState.lighting);
  let prevLayoutJson = JSON.stringify(initialState.layout);

  store.subscribe((nextState) => {
    const nextAppearanceJson = JSON.stringify(nextState.appearance);
    if (nextAppearanceJson !== prevAppearanceJson) {
      prevAppearanceJson = nextAppearanceJson;
      applyAppearance(nextState.appearance, currentSeedHue);
      applyLightingState(nextState);
      siteDockInstance?.update?.(nextState);
    }

    const nextWallpaperJson = JSON.stringify(nextState.wallpaper);
    if (nextWallpaperJson !== prevWallpaperJson) {
      prevWallpaperJson = nextWallpaperJson;
      syncQuickWallpapers(nextState.wallpaper);
      renderWallpaperStage(nextState);
      applyLightingState(nextState);
    }

    const nextLightingJson = JSON.stringify(nextState.lighting);
    if (nextLightingJson !== prevLightingJson) {
      prevLightingJson = nextLightingJson;
      applyLightingState(nextState);
      syncLightingControls(nextState.lighting);
      if (currentZones) {
        gridEngine.applyZoneTones(currentZones);
      }
    }

    const nextLayoutJson = JSON.stringify(nextState.layout);
    if (nextLayoutJson !== prevLayoutJson) {
      prevLayoutJson = nextLayoutJson;
      const shouldStagger = pendingPresetEntrance;
      pendingPresetEntrance = false;
      gridEngine.render(nextState.layout.widgets, {
        animate: !shouldStagger,
        enterAnimation: shouldStagger,
      });
      syncUndoRedoButtons();
      syncGlobalAudioPill();
    } else {
      gridEngine.updateWidgetsState(nextState);
    }
  });

  // Idle background hydration: weather hub + legacy custom wallpaper IDB cleanup (never blocks LCP)
  const scheduleIdle =
    typeof window.requestIdleCallback === 'function'
      ? (fn) => window.requestIdleCallback(fn, { timeout: 2000 })
      : (fn) => window.setTimeout(fn, 250);

  scheduleIdle(() => {
    weatherHub.init();
    if (initialState.wallpaper?.source === 'custom') {
      idbMedia.migrateLegacyCustomWallpaper().catch(() => {});
    }
  });

  window.addEventListener('pagehide', () => {
    if (scrollIdleTimer) {
      window.clearTimeout(scrollIdleTimer);
      scrollIdleTimer = null;
      root.classList.remove('motion-scrolling');
    }
    idbMedia.revokeManagedUrls();
  });
}
