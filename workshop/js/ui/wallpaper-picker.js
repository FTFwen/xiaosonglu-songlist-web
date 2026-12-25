/**
 * workshop/js/ui/wallpaper-picker.js
 * UI Overlay Controller: 壁纸与画幅选择器
 * - 原生 <dialog closedby="any">
 * - 3 张锁定官方绿图 (wp-1 / wp-2 / wp-3)
 * - 3 档画幅模式：ambient-bleed（居右/居中）、cover（焦点对齐）、contain（完整居中）
 * - 本地自定义图片上传（经 #core/idb-media WebP 压缩 + 96x54 bleedLqip + 3x2 亮度分区采样）
 * - 可选「跟随壁纸自动调色」(adaptiveSeedFromWallpaper) 开关
 */

import { store as defaultStore } from '#core/store';
import {
  OFFICIAL_WALLPAPERS,
  SCENIC_WALLPAPERS,
  ALL_ART_WALLPAPERS,
} from '#core/presets';
import { idbMedia } from '#core/idb-media';
import {
  setupDialogEnhancements,
  closeDialogAnimated,
  showToast,
  announceStatus,
} from '#core/dialog-utils';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const FIT_MODES = [
  { id: 'ambient-bleed', label: '氛围剧场（推荐）', desc: '柔焦扩底 + 无裁切羽化主画幅' },
  { id: 'cover', label: '沉浸铺满', desc: '等比铺满视口，可调构图焦点' },
  { id: 'contain', label: '完整居中', desc: '整张画幅完整居中留边呈现' },
];

const FOCAL_ALIGNS = [
  { id: 'right', label: '人物居右（左留白）' },
  { id: 'center', label: '画幅居中' },
];

const COVER_POSITIONS = [
  { value: 'center 18%', label: '人物黄金位 (18%)' },
  { value: 'center top', label: '顶部对齐' },
  { value: 'center center', label: '正中居中' },
  { value: 'center bottom', label: '底部对齐' },
];

export function createWallpaperPicker(opts = {}) {
  const store = opts.store || defaultStore;
  let callbacks = { ...opts };
  let dialogEl = null;
  let cleanupDialog = null;
  let unsubStore = null;

  let presetCards = new Map();
  let fitButtons = new Map();
  let focalRow = null;
  let focalButtons = new Map();
  let coverPosRow = null;
  let coverPosButtons = new Map();
  let customPreviewBox = null;
  let customPreviewImg = null;
  let clearCustomBtn = null;
  let uploadStatusEl = null;
  let adaptiveSeedCb = null;
  let uploading = false;

  function ensureDialogDom() {
    if (dialogEl && dialogEl.isConnected) return dialogEl;

    dialogEl = document.getElementById('wallpaperPickerDialog');
    if (!dialogEl) {
      dialogEl = document.createElement('dialog');
      dialogEl.id = 'wallpaperPickerDialog';
      document.body.append(dialogEl);
    }

    dialogEl.setAttribute('closedby', 'any');
    dialogEl.classList.add('workshop-dialog', 'wallpaper-picker-dialog');
    dialogEl.setAttribute('aria-labelledby', 'wpPickerTitle');
    dialogEl.replaceChildren();

    const shell = document.createElement('div');
    shell.className = 'wp-picker-shell';

    // Header
    const header = document.createElement('header');
    header.className = 'dialog-header wp-picker-header';

    const titleEl = document.createElement('h2');
    titleEl.id = 'wpPickerTitle';
    titleEl.className = 'dialog-title wp-picker-title';
    titleEl.textContent = '壁纸与画幅剧场';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dialog-close-btn';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭壁纸选择器');
    closeBtn.addEventListener('click', () => close());

    header.append(titleEl, closeBtn);

    const body = document.createElement('div');
    body.className = 'dialog-body wp-picker-body grid-widget-scroll';

    function createWallpaperCard(wp, extraClass = '') {
      const li = document.createElement('li');
      li.className = `wp-preset-item${extraClass ? ` ${extraClass}` : ''}`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `wp-preset-card wallpaper-option-card${wp.orientation === 'landscape' ? ' is-widescreen' : ''}`;
      btn.dataset.wpId = wp.id;

      const thumbWrap = document.createElement('span');
      thumbWrap.className = 'wp-thumb-wrap';

      const img = document.createElement('img');
      img.className = 'wp-thumb-img wallpaper-thumb';
      img.src = wp.file;
      img.alt = wp.title;
      img.width = wp.width;
      img.height = wp.height;
      img.loading = 'lazy';
      img.decoding = 'async';
      img.setAttribute('fetchpriority', 'low');

      thumbWrap.append(img);

      const caption = document.createElement('span');
      caption.className = 'wp-preset-caption';
      caption.textContent = wp.title;

      btn.append(thumbWrap, caption);
      btn.addEventListener('click', () => selectPresetWallpaper(wp));

      presetCards.set(wp.id, btn);
      li.append(btn);
      return li;
    }

    presetCards = new Map();

    // Section 1: 3 locked official wallpapers
    const officialSec = document.createElement('section');
    officialSec.className = 'wp-section';

    const officialHeading = document.createElement('h3');
    officialHeading.className = 'wp-section-title';
    officialHeading.textContent = '官方精选绿图';

    const presetGrid = document.createElement('ul');
    presetGrid.className = 'wp-preset-grid wallpaper-picker-grid';
    presetGrid.setAttribute('role', 'list');
    for (const wp of OFFICIAL_WALLPAPERS) {
      presetGrid.append(createWallpaperCard(wp));
    }
    officialSec.append(officialHeading, presetGrid);

    // Section 1B: 2 new 16:9 widescreen Botanical Conservatory wallpapers
    const scenicSec = document.createElement('section');
    scenicSec.className = 'wp-section wp-scenic-section';

    const scenicHeading = document.createElement('h3');
    scenicHeading.className = 'wp-section-title';
    scenicHeading.textContent = '16:9 宽屏花房场景（全新）';

    const scenicGrid = document.createElement('ul');
    scenicGrid.className = 'wp-preset-grid wp-scenic-grid wallpaper-picker-grid';
    scenicGrid.setAttribute('role', 'list');
    for (const wp of SCENIC_WALLPAPERS) {
      scenicGrid.append(createWallpaperCard(wp, 'is-scenic-item'));
    }
    scenicSec.append(scenicHeading, scenicGrid);

    // Section 1C: All 18 official gallery artworks
    const gallerySec = document.createElement('section');
    gallerySec.className = 'wp-section wp-gallery-section';

    const galleryHeading = document.createElement('h3');
    galleryHeading.className = 'wp-section-title';
    galleryHeading.textContent = '全套 18 张小松绿画廊壁纸';

    const galleryGrid = document.createElement('ul');
    galleryGrid.className = 'wp-preset-grid wp-gallery-grid wallpaper-picker-grid';
    galleryGrid.setAttribute('role', 'list');
    for (const wp of ALL_ART_WALLPAPERS) {
      galleryGrid.append(createWallpaperCard(wp, 'is-gallery-item'));
    }
    gallerySec.append(galleryHeading, galleryGrid);

    // Section 2: Fit mode & focal alignment
    const fitSec = document.createElement('section');
    fitSec.className = 'wp-section';

    const fitHeading = document.createElement('h3');
    fitHeading.className = 'wp-section-title';
    fitHeading.textContent = '画幅呈现方式';

    const fitGroup = document.createElement('div');
    fitGroup.className = 'wp-fit-group';
    fitGroup.setAttribute('role', 'group');
    fitGroup.setAttribute('aria-label', '选择壁纸画幅模式');

    fitButtons = new Map();
    for (const fm of FIT_MODES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wp-fit-btn';
      btn.dataset.fitMode = fm.id;

      const lbl = document.createElement('span');
      lbl.className = 'wp-fit-btn-label';
      lbl.textContent = fm.label;

      const sub = document.createElement('span');
      sub.className = 'wp-fit-btn-desc';
      sub.textContent = fm.desc;

      btn.append(lbl, sub);
      btn.addEventListener('click', () => updateWallpaperSlice({ fitMode: fm.id }));
      fitButtons.set(fm.id, btn);
      fitGroup.append(btn);
    }

    // Sub-row A: ambient-bleed focalAlign (right / center)
    focalRow = document.createElement('div');
    focalRow.className = 'wp-sub-options';

    const focalLabel = document.createElement('span');
    focalLabel.className = 'wp-sub-label';
    focalLabel.textContent = '主画幅位置：';
    focalRow.append(focalLabel);

    focalButtons = new Map();
    for (const fa of FOCAL_ALIGNS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wp-chip-btn';
      btn.textContent = fa.label;
      btn.addEventListener('click', () => updateWallpaperSlice({ focalAlign: fa.id }));
      focalButtons.set(fa.id, btn);
      focalRow.append(btn);
    }

    // Sub-row B: cover focal position
    coverPosRow = document.createElement('div');
    coverPosRow.className = 'wp-sub-options';

    const coverLabel = document.createElement('span');
    coverLabel.className = 'wp-sub-label';
    coverLabel.textContent = '铺满焦点：';
    coverPosRow.append(coverLabel);

    coverPosButtons = new Map();
    for (const cp of COVER_POSITIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wp-chip-btn';
      btn.textContent = cp.label;
      btn.addEventListener('click', () => updateWallpaperSlice({ coverPos: cp.value }));
      coverPosButtons.set(cp.value, btn);
      coverPosRow.append(btn);
    }

    fitSec.append(fitHeading, fitGroup, focalRow, coverPosRow);

    // Section 3: Local custom upload via IndexedDB
    const uploadSec = document.createElement('section');
    uploadSec.className = 'wp-section';

    const uploadHeading = document.createElement('h3');
    uploadHeading.className = 'wp-section-title';
    uploadHeading.textContent = '本地自定义壁纸';

    const uploadRow = document.createElement('div');
    uploadRow.className = 'wp-upload-row';

    const fileInputId = 'wp-custom-file-input';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.id = fileInputId;
    fileInput.accept = 'image/jpeg,image/png,image/webp,image/avif';
    fileInput.className = 'visually-hidden';

    const uploadBtn = document.createElement('label');
    uploadBtn.htmlFor = fileInputId;
    uploadBtn.className = 'wp-upload-btn btn-primary is-primary';
    uploadBtn.textContent = '上传本地图片（仅存本机 IndexedDB）';

    clearCustomBtn = document.createElement('button');
    clearCustomBtn.type = 'button';
    clearCustomBtn.className = 'wp-clear-custom-btn btn-secondary';
    clearCustomBtn.textContent = '清除自定义壁纸';
    clearCustomBtn.hidden = true;
    clearCustomBtn.addEventListener('click', handleClearCustom);

    uploadRow.append(fileInput, uploadBtn, clearCustomBtn);

    customPreviewBox = document.createElement('div');
    customPreviewBox.className = 'wp-custom-preview';
    customPreviewBox.hidden = true;

    customPreviewImg = document.createElement('img');
    customPreviewImg.className = 'wp-custom-preview-img';
    customPreviewImg.alt = '当前自定义壁纸预览';
    customPreviewImg.loading = 'lazy';
    customPreviewImg.decoding = 'async';

    const useCustomBtn = document.createElement('button');
    useCustomBtn.type = 'button';
    useCustomBtn.className = 'wp-chip-btn';
    useCustomBtn.textContent = '使用此自定义壁纸';
    useCustomBtn.addEventListener('click', () => {
      updateWallpaperSlice({ source: 'custom', id: 'custom' });
    });

    customPreviewBox.append(customPreviewImg, useCustomBtn);

    uploadStatusEl = document.createElement('p');
    uploadStatusEl.className = 'wp-upload-status';
    uploadStatusEl.textContent = '自动压缩至长边 ≤ 2560px 的 WebP，并实时采样 3×2 空间亮度保护文字对比度。';

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      await handleUploadFile(file);
    });

    uploadSec.append(uploadHeading, uploadRow, customPreviewBox, uploadStatusEl);

    // Section 4: Adaptive seed color toggle
    const colorSec = document.createElement('section');
    colorSec.className = 'wp-section wp-adaptive-section';

    const seedId = 'wp-adaptive-seed-cb';
    const seedLabel = document.createElement('label');
    seedLabel.htmlFor = seedId;
    seedLabel.className = 'wp-adaptive-toggle';

    adaptiveSeedCb = document.createElement('input');
    adaptiveSeedCb.type = 'checkbox';
    adaptiveSeedCb.id = seedId;
    adaptiveSeedCb.addEventListener('change', () => {
      const enabled = adaptiveSeedCb.checked;
      store.updateSlice('appearance', (prev) => ({
        ...(prev || {}),
        adaptiveSeedFromWallpaper: enabled,
      }));
      callbacks.onWallpaperChange?.(store.getState().wallpaper);
      announceStatus(enabled ? '已开启跟随壁纸自动调色' : '已恢复默认森系橄榄主题色');
    });

    const seedTextWrap = document.createElement('span');
    seedTextWrap.className = 'wp-adaptive-text';
    const seedTitle = document.createElement('strong');
    seedTitle.textContent = '跟随壁纸自动调色';
    const seedDesc = document.createElement('small');
    seedDesc.textContent = '提取当前壁纸主色相微调强调色（色度护栏钳制，关闭即回归森系橄榄绿）';
    seedTextWrap.append(seedTitle, seedDesc);

    seedLabel.append(adaptiveSeedCb, seedTextWrap);
    colorSec.append(seedLabel);

    body.append(officialSec, scenicSec, gallerySec, fitSec, uploadSec, colorSec);
    shell.append(header, body);
    dialogEl.append(shell);

    cleanupDialog = setupDialogEnhancements(dialogEl);

    if (!unsubStore) {
      unsubStore = store.subscribe(() => {
        if (dialogEl && dialogEl.open) {
          syncUiState();
        }
      });
    }

    return dialogEl;
  }

  function updateWallpaperSlice(patch) {
    store.updateSlice('wallpaper', (prev) => ({
      ...(prev || {}),
      ...patch,
    }));
    syncUiState();
    callbacks.onWallpaperChange?.(store.getState().wallpaper);
  }

  function selectPresetWallpaper(wp) {
    const patch = {
      source: 'preset',
      id: wp.id,
      coverPos: wp.defaultCoverPos || (wp.orientation === 'landscape' ? 'center center' : 'center 18%'),
    };
    if (wp.defaultFitMode) {
      patch.fitMode = wp.defaultFitMode;
    } else if (wp.orientation === 'landscape') {
      patch.fitMode = 'cover';
    } else {
      patch.fitMode = 'ambient-bleed';
    }
    updateWallpaperSlice(patch);
    showToast(`已切换壁纸：${wp.title} 🌿`);
    announceStatus(`已切换壁纸为 ${wp.title}`);
  }

  async function handleUploadFile(file) {
    if (uploading) return;
    if (file.type && !file.type.startsWith('image/')) {
      showToast('请选择 JPG / PNG / WebP / AVIF 图片文件');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast('图片文件过大（上限 25 MB），请压缩后再上传');
      return;
    }

    uploading = true;
    if (uploadStatusEl) uploadStatusEl.textContent = '正在本地压缩并计算 3×2 空间光影分区…';

    try {
      const wpCfg = store.getState()?.wallpaper || {};
      const saved = await idbMedia.saveCustomWallpaper(file, {
        fitMode: wpCfg.fitMode || 'ambient-bleed',
        focalAlign: wpCfg.focalAlign || 'right',
      });

      store.updateSlice('wallpaper', (prev) => ({
        ...(prev || {}),
        source: 'custom',
        id: 'custom',
      }));
      store.syncBootSnapshot({
        bleedLqip: saved.bleedLqip,
        seedHue: saved.seedHue,
        zones: saved.zones,
      });

      if (customPreviewImg && saved.objectUrl) {
        customPreviewImg.src = saved.objectUrl;
      }
      if (customPreviewBox) customPreviewBox.hidden = false;
      if (clearCustomBtn) clearCustomBtn.hidden = false;
      if (uploadStatusEl) {
        uploadStatusEl.textContent = `已保存自定义壁纸（${saved.width}×${saved.height}）✨`;
      }

      callbacks.onWallpaperChange?.(store.getState().wallpaper, saved);
      showToast('自定义壁纸已保存至本机 ✨');
      announceStatus('自定义壁纸已上传并生效');
    } catch (err) {
      console.warn('[WallpaperPicker] Upload failed:', err);
      const msg = err?.message || '图片解码或存储失败';
      if (uploadStatusEl) uploadStatusEl.textContent = `上传失败：${msg}`;
      showToast(`上传失败：${msg}`);
    } finally {
      uploading = false;
    }
  }

  async function handleClearCustom() {
    try {
      await idbMedia.deleteCustomWallpaper();
      if (customPreviewBox) customPreviewBox.hidden = true;
      if (clearCustomBtn) clearCustomBtn.hidden = true;
      if (uploadStatusEl) uploadStatusEl.textContent = '已清除本地自定义壁纸。';

      const cur = store.getState()?.wallpaper;
      if (cur?.source === 'custom') {
        updateWallpaperSlice({
          source: 'preset',
          id: 'wp-2',
          fitMode: 'ambient-bleed',
          coverPos: 'center 18%',
        });
      }
      showToast('已清除自定义壁纸，恢复精选绿图 🌿');
      announceStatus('已清除自定义壁纸');
    } catch {
      showToast('清除失败，请稍后重试');
    }
  }

  async function refreshCustomPreview() {
    try {
      const rec = await idbMedia.getCustomWallpaperBlob();
      if (rec && rec.blob) {
        const preview = await idbMedia.getWallpaperPreviewUrl({ source: 'custom', id: 'custom' });
        const url = typeof preview === 'string' ? preview : preview?.url || '';
        if (url && customPreviewImg) customPreviewImg.src = url;
        if (customPreviewBox) customPreviewBox.hidden = false;
        if (clearCustomBtn) clearCustomBtn.hidden = false;
      } else {
        if (customPreviewBox) customPreviewBox.hidden = true;
        if (clearCustomBtn) clearCustomBtn.hidden = true;
      }
    } catch {
      // Ignore IDB read error
    }
  }

  function syncUiState() {
    const state = store.getState();
    const wp = state?.wallpaper || {};
    const app = state?.appearance || {};

    for (const [id, btn] of presetCards) {
      const active = wp.source !== 'custom' && wp.id === id;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    const fitMode = wp.fitMode || 'ambient-bleed';
    for (const [modeId, btn] of fitButtons) {
      const active = modeId === fitMode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (focalRow) focalRow.hidden = fitMode !== 'ambient-bleed';
    if (coverPosRow) coverPosRow.hidden = fitMode !== 'cover';

    const focalAlign = wp.focalAlign === 'center' ? 'center' : 'right';
    for (const [fa, btn] of focalButtons) {
      const active = fa === focalAlign;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    const coverPos = wp.coverPos || 'center 18%';
    for (const [pos, btn] of coverPosButtons) {
      const active = pos === coverPos;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    if (adaptiveSeedCb) {
      adaptiveSeedCb.checked = Boolean(app.adaptiveSeedFromWallpaper);
    }
  }

  function open() {
    const dlg = ensureDialogDom();
    syncUiState();
    refreshCustomPreview();
    if (!dlg.open) {
      dlg.showModal();
    }
    announceStatus('已打开壁纸与画幅选择器');
  }

  function close() {
    if (dialogEl && dialogEl.open) {
      closeDialogAnimated(dialogEl);
    }
  }

  function isOpen() {
    return Boolean(dialogEl && dialogEl.open);
  }

  function setCallbacks(next = {}) {
    callbacks = { ...callbacks, ...next };
  }

  function destroy() {
    close();
    if (unsubStore) {
      unsubStore();
      unsubStore = null;
    }
    if (cleanupDialog) {
      cleanupDialog();
      cleanupDialog = null;
    }
  }

  return { open, close, isOpen, setCallbacks, destroy };
}

export const wallpaperPicker = createWallpaperPicker();

export function initWallpaperPicker(opts = {}) {
  wallpaperPicker.setCallbacks(opts);
  return wallpaperPicker;
}
