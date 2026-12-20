/**
 * 套系四：自动本周周表 (weekly-schedule)
 * - fetch('data/weekly/manifest.json', { cache: 'no-cache' })
 * - 将协议相对地址 "//..." dynamicUrl 归一化为 "https://..." 并经 sanitizeHttpUrl 严格校验
 * - 强制拼接 ?v=${encodeURIComponent(manifest.fingerprint)} 穿透 ECS 1 年 immutable 静态缓存
 * - 单击缩略图打开 <dialog closedby="any"> 1080p 高清周表灯箱
 */

import { announceStatus, setupDialogEnhancements, showToast } from '#core/dialog-utils';
import { getShanghaiParts } from '#core/lunar-solar';
import { normalizeProtocolRelativeUrl, sanitizeHttpUrl } from '#core/url-safety';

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

function formatFreshUpdatedDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const { month, day } = getShanghaiParts(d);
  if (!month || !day) return '';
  return `${month}月${day}日更新`;
}

function formatIsoDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const { month, day } = getShanghaiParts(d);
  const shanghaiShifted = new Date(d.getTime() + 8 * 3600_000);
  const hh = String(shanghaiShifted.getUTCHours()).padStart(2, '0');
  const mm = String(shanghaiShifted.getUTCMinutes()).padStart(2, '0');
  return `${month}月${day}日 ${hh}:${mm}`;
}

export function mount(containerEl, ctx) {
  const uid = `wk-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let disposed = false;
  let currentData = null;
  let loading = false;

  const root = document.createElement('div');
  root.className = 'w-weekly-schedule';
  root.dataset.widgetType = 'weekly-schedule';

  // Header
  const header = document.createElement('div');
  header.className = 'widget-header weekly-header';

  const heading = document.createElement('h2');
  heading.className = 'widget-title';
  heading.textContent = '本周周表';

  const headerRight = document.createElement('div');
  headerRight.className = 'weekly-header-right';

  const metaEl = document.createElement('span');
  metaEl.className = 'weekly-updated hide-when-narrow';
  metaEl.textContent = '加载中…';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'weekly-refresh-btn';
  refreshBtn.setAttribute('aria-label', '刷新最新周表');
  refreshBtn.title = '刷新最新周表';
  refreshBtn.appendChild(createUseIcon('icon-refresh'));
  refreshBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      loadManifest({ manual: true });
    },
    { signal }
  );

  headerRight.append(metaEl, refreshBtn);
  header.append(heading, headerRight);

  // Preview trigger button (sets --weekly-thumb-url for soft ambient backdrop)
  const previewBtn = document.createElement('button');
  previewBtn.type = 'button';
  previewBtn.className = 'weekly-preview-btn weekly-thumb-btn compact-priority';
  previewBtn.setAttribute('aria-label', '点击放大查看高清周表');

  const imgEl = document.createElement('img');
  imgEl.className = 'weekly-preview-img weekly-thumb';
  imgEl.alt = '小松绿本周直播周表预览';
  imgEl.loading = 'lazy';
  imgEl.decoding = 'async';

  imgEl.addEventListener(
    'error',
    () => {
      if (disposed || !imgEl.getAttribute('src')) return;
      showErrorState('周表图片暂时无法加载');
    },
    { signal }
  );

  const zoomHint = document.createElement('span');
  zoomHint.className = 'weekly-zoom-hint btn-nowrap';
  zoomHint.append(createUseIcon('icon-search'), document.createTextNode('点击高清大图'));

  previewBtn.append(imgEl, zoomHint);
  previewBtn.addEventListener(
    'click',
    () => {
      if (ctx.isEditMode?.() || !currentData) return;
      openLightbox();
    },
    { signal }
  );

  // Interactive retryable error state (never permanently locks disabled)
  const errorBox = document.createElement('div');
  errorBox.className = 'weekly-error-box compact-priority';
  errorBox.hidden = true;

  const errorMsg = document.createElement('p');
  errorMsg.className = 'weekly-error-msg';
  errorMsg.textContent = '周表数据加载失败';

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'weekly-retry-btn btn-nowrap';
  retryBtn.append(createUseIcon('icon-refresh'), document.createTextNode('重试'));
  retryBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      loadManifest({ manual: true });
    },
    { signal }
  );

  errorBox.append(errorMsg, retryBtn);

  // Footer strip with title & safe dynamic link
  const footer = document.createElement('div');
  footer.className = 'weekly-meta-bar weekly-footer hide-when-compact';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'weekly-caption';
  titleSpan.textContent = '等待同步最新置顶周表';

  const dynLink = document.createElement('a');
  dynLink.className = 'weekly-dyn-link btn-nowrap';
  dynLink.target = '_blank';
  dynLink.rel = 'noopener noreferrer';
  dynLink.append(document.createTextNode('原动态'), createUseIcon('icon-external'));
  dynLink.hidden = true;

  footer.append(titleSpan, dynLink);

  // Self-contained <dialog closedby="any"> lightbox fallback
  const dialog = document.createElement('dialog');
  dialog.className = 'workshop-dialog lightbox-dialog weekly-lightbox';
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
  lbClose.setAttribute('aria-label', '关闭周表灯箱');
  lbClose.textContent = '×';
  lbClose.addEventListener('click', () => dialog.close(), { signal });
  lbHead.append(lbTitle, lbClose);

  const lbImg = document.createElement('img');
  lbImg.className = 'lightbox-img';
  lbImg.decoding = 'async';

  const lbFoot = document.createElement('div');
  lbFoot.className = 'lightbox-meta';
  const lbSub = document.createElement('span');
  lbSub.className = 'lightbox-subtitle';
  const lbExtLink = document.createElement('a');
  lbExtLink.className = 'lightbox-ext-link';
  lbExtLink.target = '_blank';
  lbExtLink.rel = 'noopener noreferrer';
  lbExtLink.textContent = '前往 B 站查看置顶动态 →';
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

  root.append(header, previewBtn, errorBox, footer, dialog);
  containerEl.replaceChildren(root);

  function showErrorState(reason = '周表数据暂不可用') {
    currentData = null;
    root.classList.remove('is-ready');
    root.classList.add('is-error');
    metaEl.textContent = '暂不可用';
    titleSpan.textContent = '周表加载失败，点击重试';
    errorMsg.textContent = reason;
    previewBtn.hidden = true;
    errorBox.hidden = false;
    previewBtn.style.removeProperty('--weekly-thumb-url');
  }

  function openLightbox() {
    if (!currentData) return;
    const { src, title, subtitle, dynamicUrl } = currentData;

    if (typeof ctx.openLightbox === 'function') {
      ctx.openLightbox({
        src,
        alt: title,
        title,
        subtitle,
        linkUrl: dynamicUrl,
        linkLabel: '前往 B 站查看置顶动态',
      });
      return;
    }

    lbTitle.textContent = title;
    lbImg.src = src;
    lbImg.alt = title;
    lbSub.textContent = subtitle;
    if (dynamicUrl) {
      lbExtLink.href = dynamicUrl;
      lbExtLink.hidden = false;
    } else {
      lbExtLink.hidden = true;
    }
    if (!dialog.open) dialog.showModal();
  }

  async function loadManifest({ manual = false } = {}) {
    if (loading || disposed) return;
    loading = true;
    const started = Date.now();
    refreshBtn.classList.add('is-spinning');
    retryBtn.disabled = true;
    try {
      const url = manual ? `data/weekly/manifest.json?t=${Date.now()}` : 'data/weekly/manifest.json';
      const res = await fetch(url, { cache: 'no-cache', signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      if (disposed) return;

      const firstImg = Array.isArray(manifest?.images) ? manifest.images[0] : null;
      const rawFile = firstImg?.file || 'current.jpg';
      // Guard file name against traversal
      const safeFile = /^[a-zA-Z0-9._-]+$/.test(rawFile) ? rawFile : 'current.jpg';
      const fingerprint = manifest?.fingerprint ? String(manifest.fingerprint) : '';
      const cacheQuery = fingerprint
        ? `?v=${encodeURIComponent(fingerprint)}${manual ? `&t=${Date.now()}` : ''}`
        : manual
          ? `?t=${Date.now()}`
          : '';
      const src = `assets/weekly/${safeFile}${cacheQuery}`;

      const safeDynamicUrl = manifest?.dynamicUrl
        ? sanitizeHttpUrl(normalizeProtocolRelativeUrl(manifest.dynamicUrl))
        : '';

      const title = manifest?.title ? `本周周表 · ${manifest.title}` : '小松绿本周直播周表';
      const freshDateLabel = formatFreshUpdatedDate(manifest?.updatedAt);
      const updatedDetail = formatIsoDate(manifest?.updatedAt) || manifest?.title || manifest?.pubTime || '最新置顶';

      currentData = {
        src,
        title,
        subtitle: `同步于 ${updatedDetail}`,
        dynamicUrl: safeDynamicUrl,
        width: firstImg?.width || 1920,
        height: firstImg?.height || 1080,
      };

      root.classList.remove('is-error');
      errorBox.hidden = true;
      previewBtn.hidden = false;
      previewBtn.disabled = false;
      let resolvedThumbHref = src;
      try {
        resolvedThumbHref = new URL(src, document.baseURI).href;
      } catch {
        // Fallback to relative path if document.baseURI is unavailable
      }
      previewBtn.style.setProperty(
        '--weekly-thumb-url',
        `url("${resolvedThumbHref.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}")`
      );

      imgEl.width = currentData.width;
      imgEl.height = currentData.height;
      imgEl.src = src;
      imgEl.alt = title;

      // Prefer fresh manifest.updatedAt over stale pubTime
      metaEl.textContent = freshDateLabel || manifest?.title || manifest?.pubTime || '最新置顶';
      titleSpan.textContent = manifest?.title || '最新置顶周表';

      if (safeDynamicUrl) {
        dynLink.href = safeDynamicUrl;
        dynLink.hidden = false;
      } else {
        dynLink.hidden = true;
      }
      root.classList.add('is-ready');
      if (manual) {
        showToast('已同步最新本周周表');
        announceStatus('已刷新本周周表');
      }
    } catch {
      if (disposed) return;
      currentData = null;
      showErrorState('周表清单暂时无法加载，请稍后重试');
      if (manual) showToast('周表清单暂时无法加载');
    } finally {
      loading = false;
      retryBtn.disabled = false;
      if (!disposed) {
        const remain = manual ? Math.max(0, 360 - (Date.now() - started)) : 0;
        if (remain > 0) {
          window.setTimeout(() => {
            if (!disposed) refreshBtn.classList.remove('is-spinning');
          }, remain);
        } else {
          refreshBtn.classList.remove('is-spinning');
        }
      }
    }
  }

  loadManifest();

  return {
    update() {
      // Static weekly manifest; no state slice updates needed
    },
    destroy() {
      disposed = true;
      ac.abort();
      cleanDialog?.();
      containerEl.replaceChildren();
    },
  };
}
