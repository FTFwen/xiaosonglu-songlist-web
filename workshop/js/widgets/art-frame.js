/**
 * 套系四：标本馆 · 二创轮播画框 (art-frame)
 * - 接入 #core/specimen-hub（优先 /api/specimen?type=draw&limit=100，无缝降级 ../data/specimen/index.json 与官方 18 绿图）
 * - 三源自由切换：标本馆二创 (specimen，默认) / 官方18绿图 (official) / 全部混播 (mixed)
 * - 支持热门 / 最新 / 随机排序、8s 自动轮播与底部细进度条、悬停/聚焦/切屏/减少动态/编辑态自动暂停
 * - 双层柔和淡入淡出 + 环境虚化柔焦底图（绝无空白信箱边）+ 下一张静默预加载 + 坏图自动跳过
 * - 全量 B 站 hdslb.com 图片与头像强制设置 referrerPolicy = 'no-referrer' 与 decoding = 'async'
 * - 单击画面打开高清灯箱并附「前往 B 站原动态 →」直达链接
 */

import {
  announceStatus,
  closePopoverAnimated,
  setupDialogEnhancements,
  setupPopoverPositioning,
  showToast,
} from '#core/dialog-utils';
import { getShanghaiDateKey } from '#core/lunar-solar';
import { specimenHub } from '#core/specimen-hub';
import { extractGrapheme, sanitizeHttpUrl } from '#core/url-safety';

const SVG_NS = 'http://www.w3.org/2000/svg';
const SOURCE_OPTIONS = Object.freeze([
  { id: 'specimen', label: '标本馆二创', shortLabel: '标本馆' },
  { id: 'official', label: '官方 18 绿图', shortLabel: '官方绿图' },
  { id: 'mixed', label: '全部混播', shortLabel: '全部混播' },
]);
const SORT_OPTIONS = Object.freeze([
  { id: 'featured', label: '热门' },
  { id: 'latest', label: '最新' },
  { id: 'random', label: '随机' },
]);
const FIT_OPTIONS = Object.freeze([
  { id: 'smart', label: '智能画幅' },
  { id: 'cover', label: '充满画框' },
  { id: 'contain', label: '完整无裁' },
]);
const INTERVAL_OPTIONS = Object.freeze([6, 8, 15]);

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

function createHeartSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon-svg art-heart-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M12 20.4l-1.3-1.2C5.6 14.6 2.5 11.8 2.5 8.3 2.5 5.5 4.7 3.5 7.4 3.5c1.6 0 3.1.8 4.1 2 1-1.2 2.5-2 4.1-2 2.7 0 4.9 2 4.9 4.8 0 3.5-3.1 6.3-8.2 10.9L12 20.4z'
  );
  svg.appendChild(path);
  return svg;
}

function formatDateShort(iso) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDailySeedNumber() {
  const key = getShanghaiDateKey(new Date());
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 42;
}

function getDailyIndex(total) {
  if (!total) return 0;
  return getDailySeedNumber() % total;
}

export function mount(containerEl, ctx = {}) {
  const uid = `art-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let disposed = false;
  let currentState = ctx.store?.getState?.() || {};
  let currentPrefs = {
    source: 'specimen',
    sort: 'featured',
    autoPlay: true,
    intervalSec: 8,
    fitMode: 'smart',
    ...(ctx.viewPrefs || {}),
  };

  let items = [];
  let currentIndex = 0;
  let subImageIndex = 0;
  let randomSeed = getDailySeedNumber();
  let activeLayerIdx = 0;
  let loadSeq = 0;
  let consecutiveErrors = 0;
  const failedUrls = new Set();

  let hoverPaused = false;
  let focusPaused = false;
  let popoverOpen = false;
  let timerId = null;
  let preloaderImg = null;
  let lastRenderedSrc = '';

  const reducedMotionMq =
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  // Root carousel landmark
  const root = document.createElement('section');
  root.className = 'w-art-frame is-translucent-gallery';
  root.dataset.widgetType = 'art-frame';
  root.dataset.source = currentPrefs.source;
  root.dataset.fit = currentPrefs.fitMode;
  root.setAttribute('aria-roledescription', 'carousel');
  root.setAttribute('aria-label', '标本馆二创轮播画框');

  // Full-bleed stage container
  const stage = document.createElement('div');
  stage.className = 'art-carousel-stage art-frame-stage art-frame-mat';
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-roledescription', 'slide');

  // Soft blurred ambient backdrop so portrait/landscape artworks NEVER leave ugly blank bars
  const backdropImg = document.createElement('img');
  backdropImg.className = 'art-stage-backdrop';
  backdropImg.alt = '';
  backdropImg.setAttribute('aria-hidden', 'true');
  backdropImg.referrerPolicy = 'no-referrer';
  backdropImg.decoding = 'async';
  backdropImg.loading = 'eager';

  // Shimmer loading skeleton shown until first artwork finishes decoding
  const skeletonEl = document.createElement('div');
  skeletonEl.className = 'art-skeleton xsl-shimmer';
  skeletonEl.setAttribute('aria-hidden', 'true');

  // Clickable slide layer opening shared HD Lightbox
  const slideLayerBtn = document.createElement('button');
  slideLayerBtn.type = 'button';
  slideLayerBtn.className = 'art-slide-layer';
  slideLayerBtn.setAttribute('aria-label', '点击放大欣赏高清原图（空格键可暂停或继续轮播）');

  const slideImgs = [0, 1].map((idx) => {
    const img = document.createElement('img');
    img.className = idx === 0 ? 'art-slide-img art-frame-img is-active' : 'art-slide-img art-frame-img';
    img.referrerPolicy = 'no-referrer';
    img.decoding = 'async';
    img.loading = 'eager';
    img.setAttribute('fetchpriority', 'low');
    return img;
  });
  slideLayerBtn.append(slideImgs[0], slideImgs[1]);

  slideLayerBtn.addEventListener(
    'click',
    () => {
      if (ctx.isEditMode?.()) return;
      const art = getActiveItem();
      if (art) openArtworkLightbox(art);
    },
    { signal }
  );

  function toggleAutoPlay() {
    const nextAuto = !Boolean(currentPrefs.autoPlay);
    currentPrefs = { ...currentPrefs, autoPlay: nextAuto };
    ctx.setViewPrefs?.({ autoPlay: nextAuto });
    if (nextAuto && isCurrentPinned()) {
      unpinArtwork();
    }
    syncControlStates();
    syncAutoPlayTimer(true);
    announceStatus(nextAuto ? '已开启画框自动轮播' : '已暂停画框自动轮播');
  }

  // Subtle floating top bar (Source/Sort pill + Counter + Play/Pause + Pin)
  const topBar = document.createElement('div');
  topBar.className = 'art-top-bar';

  const settingsPopId = `${uid}-settings`;
  const sourceBtn = document.createElement('button');
  sourceBtn.type = 'button';
  sourceBtn.className = 'art-source-btn btn-nowrap';
  sourceBtn.setAttribute('popovertarget', settingsPopId);
  sourceBtn.setAttribute('aria-expanded', 'false');
  sourceBtn.setAttribute('aria-label', '切换画框图源、排序与轮播设置');

  const sourceIcon = createUseIcon('icon-gallery', 'icon-svg art-source-icon');
  const sourceTextEl = document.createElement('span');
  sourceTextEl.className = 'art-source-label';
  sourceTextEl.textContent = '标本馆 · 热门';
  sourceBtn.append(sourceIcon, sourceTextEl);
  sourceBtn.addEventListener('click', (e) => e.stopPropagation(), { signal });

  const topActions = document.createElement('div');
  topActions.className = 'art-top-actions art-frame-controls';

  const counterPill = document.createElement('span');
  counterPill.className = 'art-counter-pill art-frame-badge tabular-nums hide-when-narrow';
  counterPill.textContent = '-- / --';

  const playToggleBtn = document.createElement('button');
  playToggleBtn.type = 'button';
  playToggleBtn.className = 'art-ctrl-btn art-play-toggle';
  playToggleBtn.setAttribute('aria-label', '暂停自动轮播');
  playToggleBtn.setAttribute('aria-pressed', 'true');
  playToggleBtn.appendChild(createUseIcon('icon-pause'));
  playToggleBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      toggleAutoPlay();
    },
    { signal }
  );

  const pinBtn = document.createElement('button');
  pinBtn.type = 'button';
  pinBtn.className = 'art-ctrl-btn art-pin-btn';
  pinBtn.setAttribute('aria-pressed', 'false');
  pinBtn.setAttribute('aria-label', '固定当前画作');
  pinBtn.appendChild(createUseIcon('icon-pin'));
  pinBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      togglePinCurrent();
    },
    { signal }
  );

  topActions.append(counterPill, playToggleBtn, pinBtn);
  topBar.append(sourceBtn, topActions);

  // Hover/focus Previous & Next carousel buttons
  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'art-nav-btn art-prev-btn';
  prevBtn.setAttribute('aria-label', '上一幅画作');
  prevBtn.appendChild(createUseIcon('icon-prev'));
  prevBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      stepSlide(-1, { userInitiated: true });
    },
    { signal }
  );

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'art-nav-btn art-next-btn';
  nextBtn.setAttribute('aria-label', '下一幅画作');
  nextBtn.appendChild(createUseIcon('icon-next'));
  nextBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      stepSlide(1, { userInitiated: true });
    },
    { signal }
  );

  // Translucent dark-scrim glass caption overlay at bottom
  const captionOverlay = document.createElement('div');
  captionOverlay.className = 'art-caption-overlay art-frame-bar art-frame-footer';

  const avatarWrap = document.createElement('span');
  avatarWrap.className = 'art-author-avatar-wrap';
  avatarWrap.setAttribute('aria-hidden', 'true');

  const avatarImg = document.createElement('img');
  avatarImg.className = 'art-author-avatar';
  avatarImg.referrerPolicy = 'no-referrer';
  avatarImg.decoding = 'async';
  avatarImg.loading = 'lazy';
  avatarImg.width = 28;
  avatarImg.height = 28;
  avatarImg.alt = '';
  avatarImg.hidden = true;

  const avatarFallback = document.createElement('span');
  avatarFallback.className = 'art-author-avatar-fallback';
  avatarFallback.textContent = '绿';

  avatarImg.addEventListener(
    'load',
    () => {
      if (avatarImg.naturalWidth > 0) {
        avatarImg.hidden = false;
        avatarFallback.hidden = true;
      }
    },
    { signal }
  );
  avatarImg.addEventListener(
    'error',
    () => {
      avatarImg.hidden = true;
      avatarFallback.hidden = false;
    },
    { signal }
  );

  avatarWrap.append(avatarImg, avatarFallback);

  const captionText = document.createElement('div');
  captionText.className = 'art-caption-text art-frame-meta';

  const titleEl = document.createElement('span');
  titleEl.className = 'art-frame-title';
  titleEl.textContent = '正在加载标本馆二创…';

  const authorEl = document.createElement('span');
  authorEl.className = 'art-author-name';
  authorEl.textContent = '小松绿的标本馆';

  captionText.append(titleEl, authorEl);

  const captionBadges = document.createElement('div');
  captionBadges.className = 'art-caption-badges';

  const likeBadge = document.createElement('span');
  likeBadge.className = 'art-like-badge tabular-nums';
  likeBadge.hidden = true;
  const likeHeart = createHeartSvg();
  const likeCountEl = document.createElement('span');
  likeCountEl.className = 'art-like-count';
  likeBadge.append(likeHeart, likeCountEl);

  const multiBadge = document.createElement('button');
  multiBadge.type = 'button';
  multiBadge.className = 'art-multi-badge tabular-nums btn-nowrap';
  multiBadge.hidden = true;
  multiBadge.setAttribute('aria-label', '切换同条动态的下一张插图');
  multiBadge.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      const art = getActiveItem();
      if (!art || art.imageCount <= 1) return;
      subImageIndex = (subImageIndex + 1) % art.imageCount;
      renderCurrentSlide({ restartProgress: true });
      announceStatus(`已切换至该投稿第 ${subImageIndex + 1} / ${art.imageCount} 张插图`);
    },
    { signal }
  );

  const extLinkBtn = document.createElement('a');
  extLinkBtn.className = 'art-ext-btn';
  extLinkBtn.target = '_blank';
  extLinkBtn.rel = 'noopener noreferrer';
  extLinkBtn.setAttribute('aria-label', '前往 B 站原动态');
  extLinkBtn.title = '前往 B 站原动态';
  extLinkBtn.hidden = true;
  extLinkBtn.appendChild(createUseIcon('icon-external'));
  extLinkBtn.addEventListener('click', (e) => e.stopPropagation(), { signal });

  const dotsWrap = document.createElement('div');
  dotsWrap.className = 'art-dots hide-when-compact';
  dotsWrap.setAttribute('role', 'group');
  dotsWrap.setAttribute('aria-label', '选择画作幻灯片');
  dotsWrap.addEventListener(
    'click',
    (e) => {
      const btn = e.target?.closest?.('.art-dot-btn');
      if (!btn) return;
      e.stopPropagation();
      const targetIdx = Number(btn.dataset.slideIndex);
      if (Number.isInteger(targetIdx)) {
        goToSlide(targetIdx, { userInitiated: true });
      }
    },
    { signal }
  );

  captionBadges.append(likeBadge, multiBadge, extLinkBtn, dotsWrap);
  captionOverlay.append(avatarWrap, captionText, captionBadges);

  // Slim bottom auto-play progress hairline
  const progressTrack = document.createElement('div');
  progressTrack.className = 'art-progress-track';
  progressTrack.setAttribute('aria-hidden', 'true');
  const progressBar = document.createElement('div');
  progressBar.className = 'art-progress-bar';
  progressTrack.appendChild(progressBar);

  stage.append(backdropImg, skeletonEl, slideLayerBtn, topBar, prevBtn, nextBtn, captionOverlay, progressTrack);

  // Settings [popover="auto"] for Source / Sort / Fit / Interval / Pin
  const settingsPopover = document.createElement('div');
  settingsPopover.id = settingsPopId;
  settingsPopover.className = 'popover-panel art-settings-popover';
  settingsPopover.setAttribute('popover', 'auto');
  settingsPopover.addEventListener('click', (e) => e.stopPropagation(), { signal });

  const popHeading = document.createElement('p');
  popHeading.className = 'popover-heading';
  popHeading.textContent = '画框图源';

  const sourceGroup = document.createElement('div');
  sourceGroup.className = 'art-opt-group';
  sourceGroup.setAttribute('role', 'group');
  sourceGroup.setAttribute('aria-label', '选择画框图源');
  const sourceBtns = new Map();

  for (const opt of SOURCE_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'art-opt-btn btn-nowrap';
    btn.textContent = opt.label;
    btn.addEventListener(
      'click',
      () => {
        currentPrefs = { ...currentPrefs, source: opt.id };
        ctx.setViewPrefs?.({ source: opt.id });
        rebuildItemList({ resetIndex: true });
        closePopoverAnimated(settingsPopover);
        showToast(`画框已切换为「${opt.label}」`);
      },
      { signal }
    );
    sourceBtns.set(opt.id, btn);
    sourceGroup.appendChild(btn);
  }

  const sortHeading = document.createElement('p');
  sortHeading.className = 'popover-heading art-pop-subheading';
  sortHeading.textContent = '排序方式';

  const sortGroup = document.createElement('div');
  sortGroup.className = 'art-opt-group';
  sortGroup.setAttribute('role', 'group');
  sortGroup.setAttribute('aria-label', '选择二创排序方式');
  const sortBtns = new Map();

  for (const opt of SORT_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'art-opt-btn btn-nowrap';
    btn.textContent = opt.label;
    btn.addEventListener(
      'click',
      () => {
        if (opt.id === 'random') {
          randomSeed = ((randomSeed * 1664525 + 1013904223) >>> 0) || Date.now();
        }
        currentPrefs = { ...currentPrefs, sort: opt.id };
        ctx.setViewPrefs?.({ sort: opt.id });
        rebuildItemList({ resetIndex: true });
        closePopoverAnimated(settingsPopover);
        announceStatus(`画框排序已切换为${opt.label}`);
      },
      { signal }
    );
    sortBtns.set(opt.id, btn);
    sortGroup.appendChild(btn);
  }

  const fitHeading = document.createElement('p');
  fitHeading.className = 'popover-heading art-pop-subheading';
  fitHeading.textContent = '画面适配与轮播间隔';

  const fitGroup = document.createElement('div');
  fitGroup.className = 'art-opt-group';
  fitGroup.setAttribute('role', 'group');
  fitGroup.setAttribute('aria-label', '选择画面适配方式');
  const fitBtns = new Map();
  for (const opt of FIT_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'art-opt-btn btn-nowrap';
    btn.textContent = opt.label;
    btn.addEventListener(
      'click',
      () => {
        currentPrefs = { ...currentPrefs, fitMode: opt.id };
        ctx.setViewPrefs?.({ fitMode: opt.id });
        root.dataset.fit = opt.id;
        syncControlStates();
        applyRatioMatch(slideImgs[activeLayerIdx]);
      },
      { signal }
    );
    fitBtns.set(opt.id, btn);
    fitGroup.appendChild(btn);
  }

  const intervalGroup = document.createElement('div');
  intervalGroup.className = 'art-opt-group art-interval-group';
  intervalGroup.setAttribute('role', 'group');
  intervalGroup.setAttribute('aria-label', '选择自动轮播间隔');
  const intervalBtns = new Map();
  for (const sec of INTERVAL_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'art-opt-btn btn-nowrap';
    btn.textContent = `${sec} 秒`;
    btn.addEventListener(
      'click',
      () => {
        currentPrefs = { ...currentPrefs, intervalSec: sec };
        ctx.setViewPrefs?.({ intervalSec: sec });
        syncControlStates();
        syncAutoPlayTimer(true);
      },
      { signal }
    );
    intervalBtns.set(sec, btn);
    intervalGroup.appendChild(btn);
  }

  const popPinBtn = document.createElement('button');
  popPinBtn.type = 'button';
  popPinBtn.className = 'art-opt-btn art-pop-pin-btn btn-nowrap';
  popPinBtn.setAttribute('aria-pressed', 'false');
  popPinBtn.textContent = '📌 固定当前画作';
  popPinBtn.addEventListener(
    'click',
    () => {
      togglePinCurrent();
      closePopoverAnimated(settingsPopover);
    },
    { signal }
  );

  const popExtLink = document.createElement('a');
  popExtLink.className = 'art-pop-ext-link';
  popExtLink.href = 'https://viridis.website';
  popExtLink.target = '_blank';
  popExtLink.rel = 'noopener noreferrer';
  popExtLink.textContent = '访问小松绿线上标本馆 ↗';

  settingsPopover.append(
    popHeading,
    sourceGroup,
    sortHeading,
    sortGroup,
    fitHeading,
    fitGroup,
    intervalGroup,
    popPinBtn,
    popExtLink
  );

  // Fallback <dialog closedby="any"> lightbox (with no-referrer & Bilibili post link)
  const dialog = document.createElement('dialog');
  dialog.className = 'workshop-dialog lightbox-dialog art-lightbox';
  dialog.setAttribute('closedby', 'any');
  const lbTitleId = `${uid}-lb-title`;
  dialog.setAttribute('aria-labelledby', lbTitleId);

  const lbHead = document.createElement('div');
  lbHead.className = 'lightbox-header';
  const lbTitle = document.createElement('h3');
  lbTitle.id = lbTitleId;
  lbTitle.className = 'dialog-title';
  const lbClose = document.createElement('button');
  lbClose.type = 'button';
  lbClose.className = 'dialog-close-btn';
  lbClose.setAttribute('aria-label', '关闭艺术画框灯箱');
  lbClose.textContent = '×';
  lbClose.addEventListener('click', () => dialog.close(), { signal });
  lbHead.append(lbTitle, lbClose);

  const lbImg = document.createElement('img');
  lbImg.className = 'lightbox-img';
  lbImg.referrerPolicy = 'no-referrer';
  lbImg.decoding = 'async';

  const lbFoot = document.createElement('div');
  lbFoot.className = 'lightbox-meta';
  const lbSub = document.createElement('span');
  lbSub.className = 'lightbox-subtitle';
  const lbExtLink = document.createElement('a');
  lbExtLink.className = 'lightbox-ext-link';
  lbExtLink.target = '_blank';
  lbExtLink.rel = 'noopener noreferrer';
  lbExtLink.textContent = '前往 B 站原动态 →';
  lbExtLink.hidden = true;
  lbFoot.append(lbSub, lbExtLink);

  dialog.append(lbHead, lbImg, lbFoot);
  const cleanDialog = setupDialogEnhancements(dialog);
  dialog.addEventListener(
    'close',
    () => {
      dialog.returnValue = '';
    },
    { signal }
  );

  root.append(stage, settingsPopover, dialog);
  containerEl.replaceChildren(root);

  const cleanPopPos = setupPopoverPositioning(sourceBtn, settingsPopover, { placement: 'bottom-start' });
  settingsPopover.addEventListener(
    'toggle',
    (e) => {
      popoverOpen = e.newState === 'open';
      sourceBtn.setAttribute('aria-expanded', String(popoverOpen));
      root.classList.toggle('is-popover-open', popoverOpen);
      syncAutoPlayTimer(false);
    },
    { signal }
  );

  // Pause autoplay on hover & focus-within
  root.addEventListener(
    'pointerenter',
    () => {
      hoverPaused = true;
      syncAutoPlayTimer(false);
    },
    { signal }
  );
  root.addEventListener(
    'pointerleave',
    () => {
      hoverPaused = false;
      syncAutoPlayTimer(false);
    },
    { signal }
  );
  root.addEventListener(
    'focusin',
    () => {
      focusPaused = true;
      syncAutoPlayTimer(false);
    },
    { signal }
  );
  root.addEventListener(
    'focusout',
    (e) => {
      if (!root.contains(e.relatedTarget)) {
        focusPaused = false;
        syncAutoPlayTimer(false);
      }
    },
    { signal }
  );

  // Keyboard navigation & Space pause/resume when focused inside carousel
  root.addEventListener(
    'keydown',
    (e) => {
      if (popoverOpen || ctx.isEditMode?.()) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepSlide(-1, { userInitiated: true });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepSlide(1, { userInitiated: true });
      } else if (
        (e.key === ' ' || e.code === 'Space') &&
        (e.target === root || e.target === stage || e.target === slideLayerBtn)
      ) {
        e.preventDefault();
        toggleAutoPlay();
      }
    },
    { signal }
  );

  function getArtPinPrefs() {
    const pref = currentState?.userData?.artFrame || {};
    return {
      mode: pref.mode === 'pinned' ? 'pinned' : 'daily',
      pinnedId: pref.pinnedId || null,
    };
  }

  function isCurrentPinned() {
    const art = getActiveItem();
    if (!art) return false;
    const { mode, pinnedId } = getArtPinPrefs();
    return mode === 'pinned' && pinnedId === art.id;
  }

  function unpinArtwork() {
    ctx.store?.updateSlice?.('userData.artFrame', () => ({
      mode: 'daily',
      pinnedId: null,
    }));
  }

  function togglePinCurrent() {
    const art = getActiveItem();
    if (!art) return;
    if (isCurrentPinned()) {
      unpinArtwork();
      showToast('已取消固定，恢复自动轮播');
      announceStatus('已取消固定当前画作');
    } else {
      ctx.store?.updateSlice?.('userData.artFrame', () => ({
        mode: 'pinned',
        pinnedId: art.id,
      }));
      showToast(`已固定画作「${art.title}」`);
      announceStatus(`已固定画作 ${art.title}`);
    }
    syncControlStates();
    syncAutoPlayTimer(false);
  }

  function getActiveItem() {
    if (items.length === 0) return null;
    const idx = ((currentIndex % items.length) + items.length) % items.length;
    return items[idx];
  }

  function getSlideUrl(art, subIdx = 0) {
    if (!art) return '';
    if (Array.isArray(art.allImages) && art.allImages.length > 0) {
      return art.allImages[subIdx % art.allImages.length] || art.imageUrl || '';
    }
    return art.imageUrl || '';
  }

  function isMotionPausedGlobally() {
    if (reducedMotionMq?.matches) return true;
    if (typeof document !== 'undefined') {
      if (document.visibilityState === 'hidden') return true;
      if (document.documentElement?.getAttribute('data-motion-paused') === 'true') return true;
    }
    return false;
  }

  function shouldAutoPlayRun() {
    if (disposed || items.length <= 1) return false;
    if (!currentPrefs.autoPlay) return false;
    if (isCurrentPinned()) return false;
    if (hoverPaused || focusPaused || popoverOpen) return false;
    if (ctx.isEditMode?.()) return false;
    if (isMotionPausedGlobally()) return false;
    return true;
  }

  function getIntervalMs() {
    const sec = Math.max(4, Math.min(30, Number(currentPrefs.intervalSec) || 8));
    return sec * 1000;
  }

  function restartProgressAnimation() {
    const ms = getIntervalMs();
    progressTrack.style.setProperty('--art-duration', `${ms}ms`);
    progressBar.classList.remove('is-running');
    progressBar.style.animation = 'none';
    // Force reflow so hairline ALWAYS restarts cleanly from 0% on auto or manual slide change
    void progressBar.offsetWidth;
    progressBar.style.animation = '';
    if (currentPrefs.autoPlay && items.length > 1 && !isCurrentPinned() && !isMotionPausedGlobally()) {
      progressBar.classList.add('is-running');
    }
  }

  function stopAutoPlayTimer() {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  }

  function syncAutoPlayTimer(resetBar = false) {
    stopAutoPlayTimer();
    const active = shouldAutoPlayRun();
    root.classList.toggle('is-paused', !active);
    root.classList.toggle('is-autoplay-off', !currentPrefs.autoPlay || isCurrentPinned());

    if (resetBar) {
      restartProgressAnimation();
    }

    if (!active) return;

    timerId = window.setTimeout(() => {
      timerId = null;
      if (!shouldAutoPlayRun()) return;
      stepSlide(1, { userInitiated: false });
    }, getIntervalMs());
  }

  function applyRatioMatch(imgEl) {
    if (!imgEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return;
    const rect = stage.getBoundingClientRect();
    const fit = currentPrefs.fitMode || 'smart';
    if (fit === 'cover') {
      imgEl.classList.add('is-ratio-matched');
      return;
    }
    if (fit === 'contain') {
      imgEl.classList.remove('is-ratio-matched');
      return;
    }
    // Smart fit: use seamless cover when aspect ratios are reasonably close (<= 1.38x),
    // otherwise preserve full uncropped illustration over ambient blurred backdrop!
    if (rect.width > 20 && rect.height > 20) {
      const stageRatio = rect.width / rect.height;
      const imgRatio = imgEl.naturalWidth / imgEl.naturalHeight;
      const distortion = Math.max(stageRatio / imgRatio, imgRatio / stageRatio);
      imgEl.classList.toggle('is-ratio-matched', distortion <= 1.38);
    }
  }

  function preloadNextSlide() {
    if (items.length <= 1) return;
    const nextItem = items[(currentIndex + 1) % items.length];
    const nextUrl = getSlideUrl(nextItem, 0);
    if (!nextUrl || failedUrls.has(nextUrl)) return;
    try {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.src = nextUrl;
      preloaderImg = img;
    } catch {
      // ignore preloader errors
    }
  }

  function renderDots() {
    dotsWrap.replaceChildren();
    if (items.length <= 1) return;
    const visibleCount = Math.min(5, items.length);
    const activeDotIdx =
      items.length <= 5 ? currentIndex : Math.min(4, Math.floor((currentIndex / items.length) * 5));
    for (let i = 0; i < visibleCount; i += 1) {
      const targetIdx =
        items.length <= 5 ? i : Math.min(items.length - 1, Math.ceil((i * items.length) / visibleCount));
      const isActive = i === activeDotIdx;
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = isActive ? 'art-dot art-dot-btn is-active' : 'art-dot art-dot-btn';
      dot.dataset.slideIndex = String(targetIdx);
      dot.setAttribute('aria-label', `切换至第 ${targetIdx + 1} 幅画作`);
      dot.setAttribute('aria-pressed', String(isActive));
      if (isActive) dot.setAttribute('aria-current', 'true');
      dotsWrap.appendChild(dot);
    }
  }

  function syncControlStates() {
    const srcOpt = SOURCE_OPTIONS.find((s) => s.id === currentPrefs.source) || SOURCE_OPTIONS[0];
    const sortOpt = SORT_OPTIONS.find((s) => s.id === currentPrefs.sort) || SORT_OPTIONS[0];
    const hubState = specimenHub.getState();

    root.dataset.source = currentPrefs.source;
    root.dataset.fit = currentPrefs.fitMode || 'smart';

    if (currentPrefs.source === 'official') {
      sourceTextEl.textContent = srcOpt.shortLabel;
    } else if (hubState.offlineFallback) {
      sourceTextEl.textContent = '官方绿图 · 离线';
    } else {
      sourceTextEl.textContent = `${srcOpt.shortLabel} · ${sortOpt.label}`;
    }

    const showSort = currentPrefs.source !== 'official';
    sortHeading.hidden = !showSort;
    sortGroup.hidden = !showSort;

    for (const [id, btn] of sourceBtns) {
      const active = id === currentPrefs.source;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const [id, btn] of sortBtns) {
      const active = id === currentPrefs.sort;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const [id, btn] of fitBtns) {
      const active = id === (currentPrefs.fitMode || 'smart');
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    for (const [sec, btn] of intervalBtns) {
      const active = sec === (Number(currentPrefs.intervalSec) || 8);
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }

    const pinned = isCurrentPinned();
    const isPlaying = Boolean(currentPrefs.autoPlay) && !pinned;
    playToggleBtn.replaceChildren(createUseIcon(isPlaying ? 'icon-pause' : 'icon-play'));
    playToggleBtn.setAttribute('aria-label', isPlaying ? '暂停自动轮播' : '继续自动轮播');
    playToggleBtn.setAttribute('aria-pressed', String(isPlaying));
    playToggleBtn.classList.toggle('is-active', isPlaying);

    pinBtn.classList.toggle('is-active', pinned);
    pinBtn.setAttribute('aria-pressed', String(pinned));
    pinBtn.setAttribute('aria-label', pinned ? '取消固定当前画作' : '固定当前画作');

    popPinBtn.classList.toggle('is-active', pinned);
    popPinBtn.setAttribute('aria-pressed', String(pinned));
    popPinBtn.textContent = pinned ? '📌 已固定画作（点击取消）' : '📌 固定当前画作';
  }

  function renderCurrentSlide({ restartProgress = true } = {}) {
    const art = getActiveItem();
    if (!art) {
      titleEl.textContent = specimenHub.getState().loading ? '正在加载标本馆二创…' : '暂无画作素材';
      authorEl.textContent = '小松绿的标本馆';
      counterPill.textContent = '-- / --';
      likeBadge.hidden = true;
      multiBadge.hidden = true;
      extLinkBtn.hidden = true;
      return;
    }

    const imgUrl = getSlideUrl(art, subImageIndex);
    stage.setAttribute('aria-label', `第 ${currentIndex + 1} 幅，共 ${items.length} 幅：${art.title}`);
    counterPill.textContent = `${currentIndex + 1} / ${items.length}`;
    titleEl.textContent = art.title;
    authorEl.textContent = art.source === 'specimen' ? `@${art.authorName}` : art.authorName;

    // Author avatar with graceful grapheme fallback
    avatarFallback.textContent = extractGrapheme(art.authorName || '绿', '绿');
    if (art.authorFace && !failedUrls.has(art.authorFace)) {
      if (avatarImg.getAttribute('src') !== art.authorFace) {
        avatarImg.hidden = true;
        avatarFallback.hidden = false;
        avatarImg.referrerPolicy = 'no-referrer';
        avatarImg.src = art.authorFace;
      }
    } else {
      avatarImg.hidden = true;
      avatarFallback.hidden = false;
    }

    // Likes & Multi-image badges
    if (art.source === 'specimen' && art.likes > 0) {
      likeCountEl.textContent = String(art.likes);
      likeBadge.hidden = false;
    } else {
      likeBadge.hidden = true;
    }

    if (art.imageCount > 1) {
      multiBadge.textContent = `${subImageIndex + 1}/${art.imageCount}`;
      multiBadge.hidden = false;
    } else {
      multiBadge.hidden = true;
    }

    const safePostUrl = art.source === 'specimen' && art.url ? sanitizeHttpUrl(art.url) : '';
    if (safePostUrl) {
      extLinkBtn.href = safePostUrl;
      extLinkBtn.setAttribute('aria-label', `前往 B 站查看「${art.title}」原动态`);
      extLinkBtn.hidden = false;
    } else {
      extLinkBtn.removeAttribute('href');
      extLinkBtn.hidden = true;
    }

    renderDots();
    syncControlStates();

    // Crossfade transition onto inactive <img> layer
    if (imgUrl && imgUrl !== lastRenderedSrc) {
      const seq = ++loadSeq;
      const nextLayerIdx = lastRenderedSrc ? 1 - activeLayerIdx : activeLayerIdx;
      const incoming = slideImgs[nextLayerIdx];
      const outgoing = slideImgs[activeLayerIdx];

      incoming.onload = () => {
        if (disposed || seq !== loadSeq) return;
        consecutiveErrors = 0;
        lastRenderedSrc = imgUrl;
        applyRatioMatch(incoming);
        if (nextLayerIdx !== activeLayerIdx) {
          incoming.classList.add('is-active');
          outgoing.classList.remove('is-active');
          activeLayerIdx = nextLayerIdx;
        } else {
          incoming.classList.add('is-active');
        }
        backdropImg.referrerPolicy = 'no-referrer';
        if (backdropImg.getAttribute('src') !== imgUrl) {
          backdropImg.src = imgUrl;
        }
        root.classList.remove('is-loading');
        skeletonEl.hidden = true;
        preloadNextSlide();
      };

      incoming.onerror = () => {
        if (disposed || seq !== loadSeq) return;
        failedUrls.add(imgUrl);
        consecutiveErrors += 1;

        // Try next image within the same multi-image post first
        if (art.imageCount > 1 && subImageIndex + 1 < art.imageCount) {
          subImageIndex += 1;
          renderCurrentSlide({ restartProgress: false });
          return;
        }

        // Skip gracefully to next slide up to bounded retry budget, then fallback to official local art
        if (consecutiveErrors < Math.min(items.length, 6)) {
          stepSlide(1, { userInitiated: false, fromError: true });
        } else if (currentPrefs.source !== 'official') {
          items = specimenHub.getOfficialArtworks();
          currentIndex = getDailyIndex(items.length);
          subImageIndex = 0;
          consecutiveErrors = 0;
          renderCurrentSlide({ restartProgress: true });
        }
      };

      incoming.referrerPolicy = 'no-referrer';
      incoming.alt = art.title;
      incoming.src = imgUrl;
    } else if (imgUrl) {
      applyRatioMatch(slideImgs[activeLayerIdx]);
      root.classList.remove('is-loading');
      skeletonEl.hidden = true;
      preloadNextSlide();
    }

    syncAutoPlayTimer(restartProgress);
  }

  function goToSlide(targetIdx, { userInitiated = true } = {}) {
    if (items.length <= 1) return;
    if (userInitiated && isCurrentPinned()) {
      unpinArtwork();
    }

    const normalized = ((targetIdx % items.length) + items.length) % items.length;
    let attempts = 0;
    let nextIdx = normalized;
    while (attempts < items.length) {
      const cand = items[nextIdx];
      const url = getSlideUrl(cand, 0);
      if (url && !failedUrls.has(url)) break;
      nextIdx = (nextIdx + 1) % items.length;
      attempts += 1;
    }

    currentIndex = nextIdx;
    subImageIndex = 0;
    renderCurrentSlide({ restartProgress: true });

    if (userInitiated) {
      const art = getActiveItem();
      if (art) {
        announceStatus(`第 ${currentIndex + 1} 幅，共 ${items.length} 幅：${art.title}`);
      }
    }
  }

  function stepSlide(delta, { userInitiated = false, fromError = false } = {}) {
    if (items.length <= 1) return;
    if (userInitiated && isCurrentPinned()) {
      unpinArtwork();
    }

    let attempts = 0;
    let nextIdx = currentIndex;
    while (attempts < items.length) {
      nextIdx = ((nextIdx + delta) % items.length + items.length) % items.length;
      const cand = items[nextIdx];
      const url = getSlideUrl(cand, 0);
      if (url && !failedUrls.has(url)) break;
      attempts += 1;
    }

    currentIndex = nextIdx;
    subImageIndex = 0;
    renderCurrentSlide({ restartProgress: true });

    if (userInitiated && !fromError) {
      const art = getActiveItem();
      if (art) {
        announceStatus(`第 ${currentIndex + 1} 幅，共 ${items.length} 幅：${art.title}`);
      }
    }
  }

  function buildLightboxSlide(item, itemIdx, totalItems, imgIdx = 0) {
    const src = getSlideUrl(item, imgIdx);
    const metaParts = [];
    if (item.source === 'specimen') {
      metaParts.push(`@${item.authorName}`);
      if (item.likes > 0) metaParts.push(`♥ ${item.likes}`);
      const d = formatDateShort(item.publishedAt);
      if (d) metaParts.push(d);
      if (item.imageCount > 1) metaParts.push(`图 ${imgIdx + 1}/${item.imageCount}`);
    } else {
      metaParts.push(`官方画集 · ${itemIdx + 1}/${totalItems}`);
      if (item.width && item.height) metaParts.push(`${item.width}×${item.height}`);
    }
    const safeLink = item.source === 'specimen' && item.url ? sanitizeHttpUrl(item.url) : '';
    return {
      src,
      alt: item.title,
      title: item.title,
      subtitle: metaParts.join(' · '),
      linkUrl: safeLink,
      linkLabel: '前往 B 站原动态 →',
      downloadUrl: src,
      referrerPolicy: 'no-referrer',
      ...(item.source === 'official' ? { wallpaperId: item.id } : {}),
    };
  }

  function openArtworkLightbox(art) {
    const src = getSlideUrl(art, subImageIndex);
    if (!src) return;

    const slides = [];
    let activeSlideIdx = 0;
    items.forEach((item, idx) => {
      const imgs = Array.isArray(item.allImages) && item.allImages.length > 0
        ? item.allImages
        : item.imageUrl
          ? [item.imageUrl]
          : [];
      imgs.forEach((_, subIdx) => {
        if (idx === currentIndex && subIdx === subImageIndex) {
          activeSlideIdx = slides.length;
        }
        slides.push(buildLightboxSlide(item, idx, items.length, subIdx));
      });
    });

    const activeSlide =
      slides[activeSlideIdx] || buildLightboxSlide(art, currentIndex, items.length, subImageIndex);

    if (typeof ctx.openLightbox === 'function') {
      ctx.openLightbox({
        ...activeSlide,
        slides,
        index: activeSlideIdx,
      });
      return;
    }

    lbTitle.textContent = activeSlide.title;
    lbImg.referrerPolicy = 'no-referrer';
    lbImg.src = activeSlide.src;
    lbImg.alt = activeSlide.title;
    lbSub.textContent = activeSlide.subtitle;
    if (activeSlide.linkUrl) {
      lbExtLink.href = activeSlide.linkUrl;
      lbExtLink.hidden = false;
    } else {
      lbExtLink.hidden = true;
    }
    if (!dialog.open) dialog.showModal();
  }

  function rebuildItemList({ resetIndex = false } = {}) {
    const prevId = getActiveItem()?.id || null;
    const fetched = specimenHub.getItems({
      source: currentPrefs.source || 'specimen',
      sort: currentPrefs.sort || 'featured',
      seed: randomSeed,
      limit: 100,
    });

    if (fetched.length > 0) {
      items = fetched;
    } else {
      // While specimen hub is loading asynchronously on first paint, show official fallback seamlessly
      items = specimenHub.getOfficialArtworks();
    }

    const { mode, pinnedId } = getArtPinPrefs();
    if (mode === 'pinned' && pinnedId) {
      const pinIdx = items.findIndex((x) => x.id === pinnedId || x.imageUrl.endsWith(pinnedId));
      if (pinIdx !== -1) {
        currentIndex = pinIdx;
        subImageIndex = 0;
        renderCurrentSlide({ restartProgress: true });
        return;
      }
    }

    if (resetIndex) {
      currentIndex = currentPrefs.source === 'official' && currentPrefs.sort !== 'random'
        ? getDailyIndex(items.length)
        : 0;
      subImageIndex = 0;
    } else if (prevId) {
      const keepIdx = items.findIndex((x) => x.id === prevId);
      currentIndex = keepIdx !== -1 ? keepIdx : 0;
    } else {
      currentIndex = 0;
    }

    renderCurrentSlide({ restartProgress: true });
  }

  // Visibility, reduced motion, and global data-motion-paused observers
  document.addEventListener(
    'visibilitychange',
    () => {
      syncAutoPlayTimer(document.visibilityState === 'visible');
    },
    { signal }
  );

  if (reducedMotionMq && typeof reducedMotionMq.addEventListener === 'function') {
    reducedMotionMq.addEventListener(
      'change',
      () => syncAutoPlayTimer(false),
      { signal }
    );
  }

  let motionObserver = null;
  if (typeof MutationObserver === 'function' && typeof document !== 'undefined') {
    motionObserver = new MutationObserver(() => {
      syncAutoPlayTimer(false);
    });
    motionObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-motion-paused'],
    });
  }

  let resizeObserver = null;
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      if (!disposed) applyRatioMatch(slideImgs[activeLayerIdx]);
    });
    resizeObserver.observe(stage);
  }

  const unsubHub = specimenHub.subscribe((hubState) => {
    if (disposed) return;
    if (hubState.loaded && currentPrefs.source !== 'official') {
      rebuildItemList({ resetIndex: items.every((x) => x.source === 'official') });
    }
  });

  // Boot load
  root.classList.add('is-loading');
  if (specimenHub.getState().loaded || currentPrefs.source === 'official') {
    rebuildItemList({ resetIndex: true });
  } else {
    specimenHub.load().then(() => {
      if (!disposed && currentPrefs.source !== 'official') {
        rebuildItemList({ resetIndex: true });
      }
    });
  }

  function update(nextState, nextPrefs) {
    if (nextState) currentState = nextState;
    let listChanged = false;
    if (nextPrefs && typeof nextPrefs === 'object') {
      const prevSource = currentPrefs.source;
      const prevSort = currentPrefs.sort;
      currentPrefs = { ...currentPrefs, ...nextPrefs };
      if (currentPrefs.source !== prevSource || currentPrefs.sort !== prevSort) {
        listChanged = true;
      }
    }
    if (listChanged) {
      rebuildItemList({ resetIndex: true });
    } else {
      syncControlStates();
      syncAutoPlayTimer(false);
    }
  }

  return {
    update,
    destroy() {
      disposed = true;
      stopAutoPlayTimer();
      unsubHub?.();
      motionObserver?.disconnect();
      resizeObserver?.disconnect();
      preloaderImg = null;
      ac.abort();
      cleanPopPos?.();
      cleanDialog?.();
      containerEl.replaceChildren();
    },
  };
}
