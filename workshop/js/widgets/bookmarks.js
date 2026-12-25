/**
 * 套系一：可编辑书签墙与文件夹 (bookmarks)
 * - Tier 1: 15 枚内置品牌矢量 <use href="#brand-...">（0 网络请求）
 * - Tier 2: Intl.Segmenter 字素安全森系 Monogram 兜底（6 组 oklab 低饱和渐变）
 * - Tier 3: 可选源站 /favicon.ico 叠加（默认关闭，4s 超时，7 天熔断存入 xsl_favicon_fail_v2）
 * - 单层 [popover="auto"] 文件夹 + 独立「整理书签」微开关（stopPropagation + WCAG 2.5.7 点击重排/移动）
 * - <dialog closedby="any"> 新增/编辑书签与文件夹（强制 sanitizeHttpUrl + sanitizeColor）
 * - DOMParser 解析浏览器 bookmarks.html 导入（上限 500 条，多层目录拍平为「父夹 / 子夹」）
 */

import {
  announceStatus,
  closePopoverAnimated,
  isImeComposing,
  setupDialogEnhancements,
  setupPopoverPositioning,
  showToast,
} from '#core/dialog-utils';
import { safeGetStorage, safeSetStorage } from '#core/store';
import { extractGrapheme, sanitizeColor, sanitizeHttpUrl } from '#core/url-safety';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FAVICON_FAIL_KEY = 'xsl_favicon_fail_v2';
const FAVICON_FAIL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAVICON_TIMEOUT_MS = 4000;
const IMPORT_BOOKMARK_CAP = 500;

export const BUILTIN_BRAND_ICONS = Object.freeze([
  { key: 'viridis', label: '小松绿', hosts: ['viridis.love', 'viridis.website'] },
  { key: 'bilibili', label: '哔哩哔哩', hosts: ['bilibili.com', 'b23.tv'] },
  { key: 'github', label: 'GitHub', hosts: ['github.com', 'github.io'] },
  { key: 'youtube', label: 'YouTube', hosts: ['youtube.com', 'youtu.be'] },
  { key: 'bing', label: '必应', hosts: ['bing.com'] },
  { key: 'music', label: '音乐', hosts: ['music.163.com', 'y.qq.com', 'kugou.com', 'kuwo.cn', 'spotify.com'] },
  { key: 'weibo', label: '微博', hosts: ['weibo.com', 'weibo.cn'] },
  { key: 'zhihu', label: '知乎', hosts: ['zhihu.com'] },
  { key: 'baidu', label: '百度', hosts: ['baidu.com'] },
  { key: 'v2ex', label: 'V2EX', hosts: ['v2ex.com'] },
  { key: 'juejin', label: '掘金', hosts: ['juejin.cn'] },
  { key: 'xiaohongshu', label: '小红书', hosts: ['xiaohongshu.com', 'xhslink.com'] },
  { key: 'douban', label: '豆瓣', hosts: ['douban.com'] },
  { key: 'mail', label: '邮箱', hosts: ['mail.qq.com', 'mail.163.com', 'mail.126.com', 'mail.google.com', 'outlook.live.com', 'outlook.office.com'] },
  { key: 'ai', label: 'AI 助手', hosts: ['chatgpt.com', 'openai.com', 'claude.ai', 'gemini.google.com', 'deepseek.com', 'kimi.moonshot.cn', 'doubao.com', 'chat.qwen.ai'] },
]);

const VALID_BRAND_KEYS = new Set(BUILTIN_BRAND_ICONS.map((b) => b.key));

const BOTANICAL_PALETTE = Object.freeze([
  '#7e8f48',
  '#5d7b6f',
  '#9c7a4c',
  '#6a7d5c',
  '#8c6d62',
  '#5f7688',
]);

const CURATED_COLOR_SWATCHES = Object.freeze([
  { hex: '#7e8f48', label: '小松苔绿' },
  { hex: '#4f8a6c', label: '林间松青' },
  { hex: '#4b7f9e', label: '晴空天蓝' },
  { hex: '#6d6ea8', label: '暮色鸢尾' },
  { hex: '#b56b7a', label: '樱粉桃霞' },
  { hex: '#c4824d', label: '桂花暖琥' },
  { hex: '#8c6d62', label: '橡木暖棕' },
  { hex: '#4e5d6c', label: '远山黛灰' },
]);

function genId(prefix = 'bm') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function parseHostname(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function matchBrandKey(item) {
  if (item.iconKey && VALID_BRAND_KEYS.has(item.iconKey)) {
    return item.iconKey;
  }
  const host = parseHostname(item.url || '');
  if (!host) return null;
  for (const brand of BUILTIN_BRAND_ICONS) {
    for (const suffix of brand.hosts) {
      if (host === suffix || host.endsWith(`.${suffix}`)) {
        return brand.key;
      }
    }
  }
  return null;
}

function loadFaviconFailMap() {
  try {
    const raw = safeGetStorage(FAVICON_FAIL_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const cleaned = {};
    for (const [host, exp] of Object.entries(parsed)) {
      if (typeof exp === 'number' && exp > now) {
        cleaned[host] = exp;
      }
    }
    return cleaned;
  } catch {
    return {};
  }
}

function recordFaviconFailure(host) {
  if (!host) return;
  const map = loadFaviconFailMap();
  map[host] = Date.now() + FAVICON_FAIL_TTL_MS;
  try {
    safeSetStorage(FAVICON_FAIL_KEY, JSON.stringify(map));
  } catch {
    // ignore cache failure
  }
}

function isFaviconBlocked(host) {
  if (!host) return true;
  const map = loadFaviconFailMap();
  return typeof map[host] === 'number' && map[host] > Date.now();
}

function createInlineSvg(pathD, className = 'icon-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', pathD);
  svg.appendChild(p);
  return svg;
}

function createBrandSvg(brandKey) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'bm-brand-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#brand-${brandKey}`);
  svg.appendChild(use);
  return svg;
}

function buildBookmarkAvatar(item, { tryOriginFavicon = false } = {}) {
  const avatar = document.createElement('span');
  avatar.className = 'bm-avatar';

  const host = parseHostname(item.url || '');
  const paletteIndex = hashString(host || item.title || item.id || 'xsl') % BOTANICAL_PALETTE.length;
  avatar.classList.add(`bm-palette-${paletteIndex}`);

  const rawBg = item.iconBg || item.color || '';
  if (rawBg) {
    avatar.style.setProperty('--bm-bg', sanitizeColor(rawBg, BOTANICAL_PALETTE[paletteIndex]));
  } else {
    avatar.style.setProperty('--bm-bg', BOTANICAL_PALETTE[paletteIndex]);
  }

  const brandKey = matchBrandKey(item);
  if (brandKey) {
    avatar.dataset.brand = brandKey;
    avatar.appendChild(createBrandSvg(brandKey));
    return avatar;
  }

  const labelSource = (item.title || item.name || host || '★').trim();
  const grapheme = extractGrapheme(labelSource).toUpperCase() || '★';
  const mono = document.createElement('span');
  mono.className = 'bm-monogram';
  mono.setAttribute('aria-hidden', 'true');
  mono.textContent = grapheme;
  avatar.appendChild(mono);

  if (tryOriginFavicon && item.url) {
    try {
      const parsed = new URL(item.url);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !isFaviconBlocked(parsed.hostname)) {
        const img = document.createElement('img');
        img.className = 'bm-favicon-overlay';
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.referrerPolicy = 'no-referrer';

        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          img.src = '';
          img.remove();
          recordFaviconFailure(parsed.hostname);
        }, FAVICON_TIMEOUT_MS);

        img.addEventListener(
          'load',
          () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            if (img.naturalWidth >= 16) {
              img.classList.add('is-loaded');
              mono.hidden = true;
            } else {
              img.remove();
              recordFaviconFailure(parsed.hostname);
            }
          },
          { once: true }
        );

        img.addEventListener(
          'error',
          () => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            img.remove();
            recordFaviconFailure(parsed.hostname);
          },
          { once: true }
        );

        img.src = `${parsed.origin}/favicon.ico`;
        avatar.appendChild(img);
      }
    } catch {
      // ignore invalid origin
    }
  }

  return avatar;
}

/**
 * 使用惰性 DOMParser 解析浏览器导出的 bookmarks.html，
 * 上限 500 条，全部经 sanitizeHttpUrl 清洗，超过 1 层的嵌套目录拍平为「父夹 / 子夹」。
 * @param {string} htmlText
 */
export function parseBookmarksHtml(htmlText) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(htmlText || ''), 'text/html');
  const rootItems = [];
  const foldersByName = new Map();
  let totalImported = 0;

  function addBookmark(title, rawHref, folderPath) {
    if (totalImported >= IMPORT_BOOKMARK_CAP) return;
    const url = sanitizeHttpUrl(rawHref);
    if (!url) return;
    const cleanTitle = (title || parseHostname(url) || '未命名书签').trim().slice(0, 60);
    const bm = {
      id: genId('bm'),
      title: cleanTitle,
      url,
    };
    const matchedBrand = matchBrandKey(bm);
    if (matchedBrand) bm.iconKey = matchedBrand;

    totalImported += 1;
    if (folderPath.length === 0) {
      rootItems.push(bm);
      return;
    }

    const flatFolderTitle = folderPath.join(' / ').slice(0, 60);
    let folder = foldersByName.get(flatFolderTitle);
    if (!folder) {
      folder = {
        id: genId('fld'),
        type: 'folder',
        title: flatFolderTitle,
        items: [],
      };
      foldersByName.set(flatFolderTitle, folder);
      rootItems.push(folder);
    }
    folder.items.push(bm);
  }

  function walkDl(dlEl, path) {
    if (!dlEl || totalImported >= IMPORT_BOOKMARK_CAP) return;
    const children = Array.from(dlEl.children);
    for (let i = 0; i < children.length && totalImported < IMPORT_BOOKMARK_CAP; i += 1) {
      const child = children[i];
      const tag = child.tagName;
      if (tag === 'DT') {
        const directH3 = Array.from(child.children).find((c) => c.tagName === 'H3');
        const directA = Array.from(child.children).find((c) => c.tagName === 'A');
        const nestedDl =
          Array.from(child.children).find((c) => c.tagName === 'DL') ||
          (children[i + 1] && children[i + 1].tagName === 'DL' ? children[i + 1] : null);

        if (directH3) {
          const folderName = directH3.textContent.trim();
          const skipTopBar = /^(bookmarks bar|书签栏|收藏夹栏|bookmarks menu|书签菜单)$/i.test(folderName);
          const nextPath = folderName && !skipTopBar ? [...path, folderName] : path;
          if (nestedDl) {
            walkDl(nestedDl, nextPath);
          }
        } else if (directA) {
          addBookmark(directA.textContent, directA.getAttribute('href') || '', path);
        } else if (nestedDl) {
          walkDl(nestedDl, path);
        }
      } else if (tag === 'DL') {
        walkDl(child, path);
      } else if (tag === 'A') {
        addBookmark(child.textContent, child.getAttribute('href') || '', path);
      }
    }
  }

  const firstDl = doc.querySelector('dl');
  if (firstDl) {
    walkDl(firstDl, []);
  } else {
    for (const a of doc.querySelectorAll('a[href]')) {
      if (totalImported >= IMPORT_BOOKMARK_CAP) break;
      addBookmark(a.textContent, a.getAttribute('href') || '', []);
    }
  }

  return {
    entries: rootItems,
    totalImported,
    folderCount: foldersByName.size,
  };
}

function normalizeBookmarkEntries(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === 'folder' || Array.isArray(entry.items)) {
      const children = [];
      for (const child of Array.isArray(entry.items) ? entry.items : []) {
        const safeUrl = sanitizeHttpUrl(child?.url);
        if (!safeUrl) continue;
        const childColor = child.iconBg || child.color || '';
        children.push({
          id: child.id || genId('bm'),
          title: String(child.title || child.name || parseHostname(safeUrl) || '书签').trim(),
          url: safeUrl,
          ...(child.iconKey && VALID_BRAND_KEYS.has(child.iconKey) ? { iconKey: child.iconKey } : {}),
          ...(childColor ? { iconBg: sanitizeColor(childColor) } : {}),
        });
      }
      out.push({
        id: entry.id || genId('fld'),
        type: 'folder',
        title: String(entry.title || entry.name || '未命名文件夹').trim(),
        items: children,
      });
    } else {
      const safeUrl = sanitizeHttpUrl(entry.url);
      if (!safeUrl) continue;
      const entryColor = entry.iconBg || entry.color || '';
      out.push({
        id: entry.id || genId('bm'),
        title: String(entry.title || entry.name || parseHostname(safeUrl) || '书签').trim(),
        url: safeUrl,
        ...(entry.iconKey && VALID_BRAND_KEYS.has(entry.iconKey) ? { iconKey: entry.iconKey } : {}),
        ...(entryColor ? { iconBg: sanitizeColor(entryColor) } : {}),
      });
    }
  }
  return out;
}

export function mount(containerEl, ctx) {
  const uid = `bm-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let currentState = ctx.store?.getState?.() || {};
  let currentPrefs = {
    iconSize: 'md',
    tryOriginFavicon: false,
    frameless: true,
    ...(ctx.viewPrefs || {}),
  };
  let organizeMode = false;
  let activeFolderCleanups = [];
  let activeFolderId = null;

  const root = document.createElement('div');
  root.className = 'w-bookmarks widget-bookmarks';
  root.dataset.widgetType = 'bookmarks';
  root.classList.toggle('is-frameless', currentPrefs.frameless !== false);

  // Header bar (overlay-floatable in frameless mode via .bm-header & .bm-floating-actions)
  const header = document.createElement('div');
  header.className = 'widget-header bookmarks-header bm-header';

  const heading = document.createElement('h2');
  heading.className = 'widget-title bm-title';
  heading.textContent = '常用书签';

  const toolbar = document.createElement('div');
  toolbar.className = 'bookmarks-toolbar bm-floating-actions';

  const organizeBtn = document.createElement('button');
  organizeBtn.type = 'button';
  organizeBtn.className = 'bookmarks-tool-btn bookmarks-organize-btn btn-nowrap';
  organizeBtn.setAttribute('aria-pressed', 'false');
  organizeBtn.setAttribute('aria-label', '整理书签');
  organizeBtn.title = '整理书签';
  organizeBtn.textContent = '整理';
  organizeBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      organizeMode = !organizeMode;
      organizeBtn.setAttribute('aria-pressed', String(organizeMode));
      organizeBtn.setAttribute('aria-label', organizeMode ? '完成整理书签' : '整理书签');
      organizeBtn.classList.toggle('is-organizing', organizeMode);
      organizeBtn.textContent = organizeMode ? '完成' : '整理';
      root.classList.toggle('is-organizing', organizeMode);
      organizeBar.hidden = !organizeMode;
      renderGrid();
      announceStatus(organizeMode ? '已进入书签整理模式' : '已退出书签整理模式');
    },
    { signal }
  );

  const addQuickBtn = document.createElement('button');
  addQuickBtn.type = 'button';
  addQuickBtn.className = 'bookmarks-tool-btn bm-add-btn btn-nowrap';
  addQuickBtn.setAttribute('aria-label', '新增书签');
  addQuickBtn.title = '新增书签';
  addQuickBtn.textContent = '＋';
  addQuickBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      openEditorDialog({ mode: 'add-bookmark' });
    },
    { signal }
  );

  toolbar.append(organizeBtn, addQuickBtn);
  header.append(heading, toolbar);

  // Organize sub-bar (isolated from Edit Desktop)
  const organizeBar = document.createElement('div');
  organizeBar.className = 'bookmarks-organize-bar';
  organizeBar.hidden = true;

  const addFolderBtn = document.createElement('button');
  addFolderBtn.type = 'button';
  addFolderBtn.className = 'bookmarks-sub-btn btn-nowrap';
  addFolderBtn.append(
    createInlineSvg('M3 6a2 2 0 0 1 2-2h4.6l2 2H19a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6zm2 2v10h14V8H5z'),
    document.createTextNode('新建文件夹')
  );
  addFolderBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      openEditorDialog({ mode: 'add-folder' });
    },
    { signal }
  );

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.className = 'bookmarks-sub-btn btn-nowrap';
  importBtn.append(
    createInlineSvg('M12 3a1 1 0 0 1 1 1v8.59l2.3-2.3a1 1 0 1 1 1.4 1.42l-4 4a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.42L11 12.59V4a1 1 0 0 1 1-1zM4 17a1 1 0 0 1 1 1v1h14v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1z'),
    document.createTextNode('导入 HTML')
  );

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.html,.htm,text/html';
  fileInput.hidden = true;
  fileInput.setAttribute('aria-label', '选择浏览器导出的 bookmarks.html 文件');
  importBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      fileInput.value = '';
      fileInput.click();
    },
    { signal }
  );
  fileInput.addEventListener(
    'change',
    async () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        handleImportHtml(text);
      } catch {
        showToast('读取书签文件失败');
      }
    },
    { signal }
  );

  const faviconLabel = document.createElement('label');
  faviconLabel.className = 'bookmarks-favicon-toggle';
  const faviconCb = document.createElement('input');
  faviconCb.type = 'checkbox';
  faviconCb.checked = Boolean(currentPrefs.tryOriginFavicon);
  faviconCb.addEventListener(
    'change',
    (e) => {
      e.stopPropagation();
      currentPrefs = { ...currentPrefs, tryOriginFavicon: faviconCb.checked };
      ctx.setViewPrefs?.({ tryOriginFavicon: faviconCb.checked });
      renderGrid();
      showToast(faviconCb.checked ? '已开启源站图标叠加（4s 超时自动熔断）' : '已切换为纯本地零阻塞图标');
    },
    { signal }
  );
  const faviconTxt = document.createElement('span');
  faviconTxt.textContent = '尝试源站图标';
  faviconLabel.append(faviconCb, faviconTxt);

  const framelessLabel = document.createElement('label');
  framelessLabel.className = 'bookmarks-favicon-toggle';
  const framelessCb = document.createElement('input');
  framelessCb.type = 'checkbox';
  framelessCb.checked = currentPrefs.frameless !== false;
  framelessCb.addEventListener(
    'change',
    (e) => {
      e.stopPropagation();
      currentPrefs = { ...currentPrefs, frameless: framelessCb.checked };
      ctx.setViewPrefs?.({ frameless: framelessCb.checked });
      root.classList.toggle('is-frameless', framelessCb.checked);
      renderGrid();
      showToast(framelessCb.checked ? '已切换为无框通透图标簇' : '已切换为磨砂卡片模式');
    },
    { signal }
  );
  const framelessTxt = document.createElement('span');
  framelessTxt.textContent = '无框浮岛';
  framelessLabel.append(framelessCb, framelessTxt);

  const sizeGroup = document.createElement('div');
  sizeGroup.className = 'bm-size-group';
  sizeGroup.setAttribute('role', 'group');
  sizeGroup.setAttribute('aria-label', '书签图标大小');

  const sizeButtons = new Map();
  for (const sz of [
    { id: 'sm', label: '小' },
    { id: 'md', label: '中' },
    { id: 'lg', label: '大' },
  ]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bm-size-btn btn-nowrap';
    btn.dataset.size = sz.id;
    btn.textContent = sz.label;
    btn.setAttribute('aria-label', `书签图标尺寸：${sz.label}`);
    btn.setAttribute('aria-pressed', String((currentPrefs.iconSize || 'md') === sz.id));
    btn.classList.toggle('is-active', (currentPrefs.iconSize || 'md') === sz.id);
    btn.addEventListener(
      'click',
      (e) => {
        e.stopPropagation();
        currentPrefs = { ...currentPrefs, iconSize: sz.id };
        ctx.setViewPrefs?.({ iconSize: sz.id });
        syncSizeButtons();
        renderGrid();
        announceStatus(`书签图标尺寸已切换为${sz.label}`);
      },
      { signal }
    );
    sizeButtons.set(sz.id, btn);
    sizeGroup.appendChild(btn);
  }

  function syncSizeButtons() {
    const activeSz = ['sm', 'md', 'lg'].includes(currentPrefs.iconSize) ? currentPrefs.iconSize : 'md';
    for (const [id, btn] of sizeButtons) {
      const active = id === activeSz;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  organizeBar.append(addFolderBtn, importBtn, fileInput, sizeGroup, framelessLabel, faviconLabel);

  // Scrollable list container
  const scrollWrap = document.createElement('div');
  scrollWrap.className = 'grid-widget-scroll bookmarks-scroll';

  const listEl = document.createElement('ul');
  listEl.className = 'bookmarks-grid';
  listEl.setAttribute('role', 'list');
  scrollWrap.appendChild(listEl);

  // Folder popover host
  const folderPopoverHost = document.createElement('div');
  folderPopoverHost.className = 'bookmarks-popover-host';

  // Native <dialog closedby="any"> for Add/Edit bookmark or folder
  const editorDialog = document.createElement('dialog');
  editorDialog.className = 'workshop-dialog bookmarks-dialog';
  editorDialog.setAttribute('closedby', 'any');

  const dialogTitleId = `${uid}-dlg-title`;
  editorDialog.setAttribute('aria-labelledby', dialogTitleId);

  const dialogForm = document.createElement('form');
  dialogForm.className = 'bookmarks-dialog-form';
  dialogForm.noValidate = true;

  const dialogHeader = document.createElement('div');
  dialogHeader.className = 'dialog-header bookmarks-dialog-header';

  const dialogHeading = document.createElement('h3');
  dialogHeading.id = dialogTitleId;
  dialogHeading.className = 'dialog-title';
  dialogHeading.textContent = '新增书签';

  const dialogCloseBtn = document.createElement('button');
  dialogCloseBtn.type = 'button';
  dialogCloseBtn.className = 'dialog-close-btn';
  dialogCloseBtn.textContent = '×';
  dialogCloseBtn.setAttribute('aria-label', '关闭书签编辑弹窗');
  dialogCloseBtn.addEventListener('click', () => editorDialog.close(), { signal });

  dialogHeader.append(dialogHeading, dialogCloseBtn);

  const titleFieldId = `${uid}-f-title`;
  const titleFieldWrap = document.createElement('div');
  titleFieldWrap.className = 'form-field';
  const titleLabel = document.createElement('label');
  titleLabel.setAttribute('for', titleFieldId);
  titleLabel.textContent = '名称';
  const titleInput = document.createElement('input');
  titleInput.id = titleFieldId;
  titleInput.type = 'text';
  titleInput.maxLength = 60;
  titleInput.required = true;
  titleInput.placeholder = '例如：小松绿歌单';
  titleFieldWrap.append(titleLabel, titleInput);

  const urlFieldId = `${uid}-f-url`;
  const urlFieldWrap = document.createElement('div');
  urlFieldWrap.className = 'form-field';
  const urlLabel = document.createElement('label');
  urlLabel.setAttribute('for', urlFieldId);
  urlLabel.textContent = '网址（仅允许 http / https）';
  const urlInput = document.createElement('input');
  urlInput.id = urlFieldId;
  urlInput.type = 'url';
  urlInput.required = true;
  urlInput.placeholder = 'https://viridis.love/';
  urlFieldWrap.append(urlLabel, urlInput);

  const iconFieldId = `${uid}-f-icon`;
  const iconFieldWrap = document.createElement('div');
  iconFieldWrap.className = 'form-field';
  const iconLabel = document.createElement('label');
  iconLabel.setAttribute('for', iconFieldId);
  iconLabel.textContent = '内置品牌图标';
  const iconSelect = document.createElement('select');
  iconSelect.id = iconFieldId;
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = '自动按域名匹配 / 首字 Monogram';
  iconSelect.appendChild(autoOpt);
  for (const b of BUILTIN_BRAND_ICONS) {
    const opt = document.createElement('option');
    opt.value = b.key;
    opt.textContent = `${b.label} (#${b.key})`;
    iconSelect.appendChild(opt);
  }
  iconFieldWrap.append(iconLabel, iconSelect);

  const folderFieldId = `${uid}-f-folder`;
  const folderFieldWrap = document.createElement('div');
  folderFieldWrap.className = 'form-field';
  const folderLabel = document.createElement('label');
  folderLabel.setAttribute('for', folderFieldId);
  folderLabel.textContent = '所属位置';
  const folderSelect = document.createElement('select');
  folderSelect.id = folderFieldId;
  folderFieldWrap.append(folderLabel, folderSelect);

  const colorFieldId = `${uid}-f-color`;
  const colorFieldWrap = document.createElement('div');
  colorFieldWrap.className = 'form-field';
  const colorLabel = document.createElement('label');
  colorLabel.setAttribute('for', colorFieldId);
  colorLabel.textContent = '自定义底色（可选，#RRGGBB）';

  const colorSwatchesRow = document.createElement('div');
  colorSwatchesRow.className = 'bm-color-swatches';
  colorSwatchesRow.setAttribute('role', 'group');
  colorSwatchesRow.setAttribute('aria-label', '预设森系与品牌底色');

  const swatchButtons = [];

  function syncColorSwatches(rawVal) {
    const normalized = String(rawVal || '').trim().toLowerCase();
    for (const btn of swatchButtons) {
      const hex = btn.dataset.color || '';
      const active = hex === normalized;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  for (const sw of CURATED_COLOR_SWATCHES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'bm-color-swatch';
    btn.dataset.color = sw.hex;
    btn.style.setProperty('--swatch-color', sw.hex);
    btn.setAttribute('aria-label', `${sw.label} (${sw.hex})`);
    btn.setAttribute('aria-pressed', 'false');
    btn.title = `${sw.label} ${sw.hex}`;
    btn.addEventListener(
      'click',
      () => {
        const cur = colorInput.value.trim().toLowerCase();
        const nextVal = cur === sw.hex ? '' : sw.hex;
        colorInput.value = nextVal;
        syncColorSwatches(nextVal);
        if (!errorMsg.hidden) errorMsg.hidden = true;
      },
      { signal }
    );
    swatchButtons.push(btn);
    colorSwatchesRow.appendChild(btn);
  }

  const autoSwatchBtn = document.createElement('button');
  autoSwatchBtn.type = 'button';
  autoSwatchBtn.className = 'bm-color-swatch bm-color-swatch-auto btn-nowrap';
  autoSwatchBtn.dataset.color = '';
  autoSwatchBtn.setAttribute('aria-label', '恢复森系自动配色');
  autoSwatchBtn.setAttribute('aria-pressed', 'true');
  autoSwatchBtn.title = '自动配色';
  autoSwatchBtn.textContent = '自动';
  autoSwatchBtn.addEventListener(
    'click',
    () => {
      colorInput.value = '';
      syncColorSwatches('');
      if (!errorMsg.hidden) errorMsg.hidden = true;
    },
    { signal }
  );
  swatchButtons.push(autoSwatchBtn);
  colorSwatchesRow.appendChild(autoSwatchBtn);

  const colorInput = document.createElement('input');
  colorInput.id = colorFieldId;
  colorInput.type = 'text';
  colorInput.maxLength = 7;
  colorInput.placeholder = '留空使用森系自动配色，如 #8a9a4e';
  colorInput.addEventListener(
    'input',
    () => {
      syncColorSwatches(colorInput.value);
    },
    { signal }
  );
  colorFieldWrap.append(colorLabel, colorSwatchesRow, colorInput);

  const errorMsg = document.createElement('p');
  errorMsg.className = 'form-error';
  errorMsg.setAttribute('role', 'alert');
  errorMsg.hidden = true;

  const dialogBtns = document.createElement('div');
  dialogBtns.className = 'dialog-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn-secondary';
  cancelBtn.textContent = '取消';
  cancelBtn.addEventListener('click', () => editorDialog.close(), { signal });

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn-primary';
  saveBtn.textContent = '保存';
  dialogBtns.append(cancelBtn, saveBtn);

  dialogForm.append(
    dialogHeader,
    titleFieldWrap,
    urlFieldWrap,
    iconFieldWrap,
    folderFieldWrap,
    colorFieldWrap,
    errorMsg,
    dialogBtns
  );
  editorDialog.appendChild(dialogForm);

  const cleanDialog = setupDialogEnhancements(editorDialog);
  editorDialog.addEventListener(
    'close',
    () => {
      editorDialog.returnValue = '';
      errorMsg.hidden = true;
    },
    { signal }
  );

  // Guard IME Enter on dialog form inputs
  dialogForm.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && isImeComposing(e)) {
        e.preventDefault();
      }
    },
    { signal }
  );

  // Native confirmation <dialog closedby="any"> when deleting a non-empty folder
  const confirmDialog = document.createElement('dialog');
  confirmDialog.className = 'workshop-dialog bookmarks-confirm-dialog';
  confirmDialog.setAttribute('closedby', 'any');
  const confirmTitleId = `${uid}-confirm-title`;
  confirmDialog.setAttribute('aria-labelledby', confirmTitleId);

  const confirmBody = document.createElement('div');
  confirmBody.className = 'bookmarks-confirm-body';

  const confirmHeader = document.createElement('div');
  confirmHeader.className = 'dialog-header bookmarks-dialog-header';
  const confirmHeading = document.createElement('h3');
  confirmHeading.id = confirmTitleId;
  confirmHeading.className = 'dialog-title';
  confirmHeading.textContent = '删除非空文件夹';
  const confirmCloseBtn = document.createElement('button');
  confirmCloseBtn.type = 'button';
  confirmCloseBtn.className = 'dialog-close-btn';
  confirmCloseBtn.textContent = '×';
  confirmCloseBtn.setAttribute('aria-label', '关闭删除确认弹窗');
  confirmCloseBtn.addEventListener('click', () => confirmDialog.close(), { signal });
  confirmHeader.append(confirmHeading, confirmCloseBtn);

  const confirmMsg = document.createElement('p');
  confirmMsg.className = 'bookmarks-confirm-msg';

  const confirmActions = document.createElement('div');
  confirmActions.className = 'dialog-actions';
  const confirmCancelBtn = document.createElement('button');
  confirmCancelBtn.type = 'button';
  confirmCancelBtn.className = 'btn-secondary';
  confirmCancelBtn.textContent = '取消';
  confirmCancelBtn.addEventListener('click', () => confirmDialog.close(), { signal });

  const confirmDeleteBtn = document.createElement('button');
  confirmDeleteBtn.type = 'button';
  confirmDeleteBtn.className = 'btn-primary btn-danger';
  confirmDeleteBtn.textContent = '确认删除';
  confirmActions.append(confirmCancelBtn, confirmDeleteBtn);

  confirmBody.append(confirmHeader, confirmMsg, confirmActions);
  confirmDialog.appendChild(confirmBody);

  const cleanConfirmDialog = setupDialogEnhancements(confirmDialog);
  let pendingConfirmDelete = null;
  confirmDeleteBtn.addEventListener(
    'click',
    () => {
      const fn = pendingConfirmDelete;
      pendingConfirmDelete = null;
      confirmDialog.close();
      fn?.();
    },
    { signal }
  );
  confirmDialog.addEventListener(
    'close',
    () => {
      pendingConfirmDelete = null;
      confirmDialog.returnValue = '';
    },
    { signal }
  );

  root.append(header, organizeBar, scrollWrap, folderPopoverHost, editorDialog, confirmDialog);
  containerEl.replaceChildren(root);

  let dialogContext = null;

  function getEntries() {
    return normalizeBookmarkEntries(currentState?.userData?.bookmarks);
  }

  function saveEntries(nextEntries) {
    ctx.store?.updateSlice?.('userData.bookmarks', () => nextEntries);
  }

  function populateFolderSelect(selectedFolderId = '') {
    folderSelect.replaceChildren();
    const rootOpt = document.createElement('option');
    rootOpt.value = '';
    rootOpt.textContent = '书签墙顶层';
    folderSelect.appendChild(rootOpt);
    for (const entry of getEntries()) {
      if (entry.type === 'folder') {
        const opt = document.createElement('option');
        opt.value = entry.id;
        opt.textContent = `📁 ${entry.title}`;
        folderSelect.appendChild(opt);
      }
    }
    folderSelect.value = selectedFolderId || '';
  }

  function openEditorDialog(opts) {
    dialogContext = opts;
    errorMsg.hidden = true;
    errorMsg.textContent = '';

    const isFolderMode = opts.mode === 'add-folder' || opts.mode === 'edit-folder';
    urlFieldWrap.hidden = isFolderMode;
    iconFieldWrap.hidden = isFolderMode;
    folderFieldWrap.hidden = isFolderMode;
    colorFieldWrap.hidden = isFolderMode;

    if (opts.mode === 'add-bookmark') {
      dialogHeading.textContent = '新增书签';
      titleInput.value = '';
      urlInput.value = '';
      iconSelect.value = '';
      colorInput.value = '';
      syncColorSwatches('');
      populateFolderSelect(opts.folderId || '');
    } else if (opts.mode === 'edit-bookmark') {
      dialogHeading.textContent = '编辑书签';
      titleInput.value = opts.item.title || '';
      urlInput.value = opts.item.url || '';
      iconSelect.value = opts.item.iconKey || '';
      colorInput.value = opts.item.iconBg || '';
      syncColorSwatches(opts.item.iconBg || '');
      populateFolderSelect(opts.folderId || '');
    } else if (opts.mode === 'add-folder') {
      dialogHeading.textContent = '新建文件夹';
      titleInput.value = '';
    } else if (opts.mode === 'edit-folder') {
      dialogHeading.textContent = '重命名文件夹';
      titleInput.value = opts.folder.title || '';
    }

    if (!editorDialog.open) {
      editorDialog.showModal();
    }
    titleInput.focus({ preventScroll: true });
  }

  dialogForm.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      if (!dialogContext) return;
      const title = titleInput.value.trim();
      if (!title) {
        errorMsg.textContent = '请输入名称';
        errorMsg.hidden = false;
        titleInput.focus();
        return;
      }

      const entries = structuredClone(getEntries());

      if (dialogContext.mode === 'add-folder') {
        entries.push({ id: genId('fld'), type: 'folder', title, items: [] });
        saveEntries(entries);
        editorDialog.close();
        showToast(`已新建文件夹「${title}」`);
        return;
      }

      if (dialogContext.mode === 'edit-folder') {
        const target = entries.find((x) => x.id === dialogContext.folder.id && x.type === 'folder');
        if (target) target.title = title;
        saveEntries(entries);
        editorDialog.close();
        showToast('文件夹名称已更新');
        return;
      }

      const safeUrl = sanitizeHttpUrl(urlInput.value.trim());
      if (!safeUrl) {
        errorMsg.textContent = '网址无效：仅支持 http:// 或 https:// 链接';
        errorMsg.hidden = false;
        urlInput.focus();
        return;
      }

      const rawColor = colorInput.value.trim();
      const validHexColor = !rawColor || /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(rawColor);
      if (!validHexColor) {
        errorMsg.textContent = '自定义底色需为 6 位十六进制色值（如 #8a9a4e）';
        errorMsg.hidden = false;
        colorInput.focus();
        return;
      }
      const safeBg = rawColor ? sanitizeColor(rawColor) : '';

      const selectedIconKey = iconSelect.value && VALID_BRAND_KEYS.has(iconSelect.value) ? iconSelect.value : '';
      const targetFolderId = folderSelect.value || '';

      const bmPayload = {
        id: dialogContext.mode === 'edit-bookmark' ? dialogContext.item.id : genId('bm'),
        title,
        url: safeUrl,
        ...(selectedIconKey ? { iconKey: selectedIconKey } : {}),
        ...(safeBg ? { iconBg: safeBg } : {}),
      };

      if (dialogContext.mode === 'edit-bookmark') {
        // Remove old occurrence first
        const prevFolderId = dialogContext.folderId || '';
        if (prevFolderId) {
          const prevFld = entries.find((x) => x.id === prevFolderId && x.type === 'folder');
          if (prevFld) {
            const idx = prevFld.items.findIndex((c) => c.id === bmPayload.id);
            if (idx !== -1) {
              if (targetFolderId === prevFolderId) {
                prevFld.items[idx] = bmPayload;
                saveEntries(entries);
                editorDialog.close();
                showToast('书签已更新');
                return;
              }
              prevFld.items.splice(idx, 1);
            }
          }
        } else {
          const idx = entries.findIndex((x) => x.id === bmPayload.id && x.type !== 'folder');
          if (idx !== -1) {
            if (!targetFolderId) {
              entries[idx] = bmPayload;
              saveEntries(entries);
              editorDialog.close();
              showToast('书签已更新');
              return;
            }
            entries.splice(idx, 1);
          }
        }
      }

      // Insert into target folder or top-level
      if (targetFolderId) {
        const fld = entries.find((x) => x.id === targetFolderId && x.type === 'folder');
        if (fld) {
          fld.items.push(bmPayload);
        } else {
          entries.push(bmPayload);
        }
      } else {
        entries.push(bmPayload);
      }

      saveEntries(entries);
      editorDialog.close();
      showToast(dialogContext.mode === 'edit-bookmark' ? '书签已更新' : `已添加书签「${title}」`);
    },
    { signal }
  );

  function reorderTopLevel(index, delta) {
    const entries = structuredClone(getEntries());
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= entries.length) return;
    const [moved] = entries.splice(index, 1);
    entries.splice(targetIdx, 0, moved);
    saveEntries(entries);
    announceStatus(`已将 ${moved.title} 移至第 ${targetIdx + 1} 位`);
  }

  function reorderInFolder(folderId, index, delta) {
    const entries = structuredClone(getEntries());
    const fld = entries.find((x) => x.id === folderId && x.type === 'folder');
    if (!fld) return;
    const targetIdx = index + delta;
    if (targetIdx < 0 || targetIdx >= fld.items.length) return;
    const [moved] = fld.items.splice(index, 1);
    fld.items.splice(targetIdx, 0, moved);
    saveEntries(entries);
    announceStatus(`已在文件夹内移动 ${moved.title}`);
  }

  function moveBookmarkToFolder(bookmarkId, fromFolderId, toFolderId) {
    if (fromFolderId === toFolderId) return;
    const entries = structuredClone(getEntries());
    let moved = null;
    if (fromFolderId) {
      const fromFld = entries.find((x) => x.id === fromFolderId && x.type === 'folder');
      if (fromFld) {
        const idx = fromFld.items.findIndex((c) => c.id === bookmarkId);
        if (idx !== -1) [moved] = fromFld.items.splice(idx, 1);
      }
    } else {
      const idx = entries.findIndex((x) => x.id === bookmarkId && x.type !== 'folder');
      if (idx !== -1) [moved] = entries.splice(idx, 1);
    }
    if (!moved) return;

    if (toFolderId) {
      const toFld = entries.find((x) => x.id === toFolderId && x.type === 'folder');
      if (toFld) toFld.items.push(moved);
      else entries.push(moved);
    } else {
      entries.push(moved);
    }
    saveEntries(entries);
    showToast(toFolderId ? `已将「${moved.title}」移入文件夹` : `已将「${moved.title}」移出至顶层`);
  }

  function deleteEntry(id, folderId = '') {
    const prevEntries = structuredClone(getEntries());
    const entries = structuredClone(prevEntries);
    let targetTitle = '书签';
    let isNonEmptyFolder = false;
    let folderItemCount = 0;

    if (folderId) {
      const fld = entries.find((x) => x.id === folderId && x.type === 'folder');
      if (fld) {
        const hit = fld.items.find((c) => c.id === id);
        if (!hit) return;
        targetTitle = hit.title || '书签';
        fld.items = fld.items.filter((c) => c.id !== id);
      } else {
        return;
      }
    } else {
      const idx = entries.findIndex((x) => x.id === id);
      if (idx === -1) return;
      const hit = entries[idx];
      targetTitle = hit.title || (hit.type === 'folder' ? '文件夹' : '书签');
      if (hit.type === 'folder' && Array.isArray(hit.items) && hit.items.length > 0) {
        isNonEmptyFolder = true;
        folderItemCount = hit.items.length;
      }
      entries.splice(idx, 1);
    }

    const commitDelete = () => {
      if (!folderId && activeFolderId === id) {
        activeFolderId = null;
      }
      saveEntries(entries);
      showToast(`已删除「${targetTitle}」`, {
        actionLabel: '撤销',
        onAction: () => {
          saveEntries(prevEntries);
          showToast(`已恢复「${targetTitle}」`);
          announceStatus(`已撤销删除 ${targetTitle}`);
        },
      });
      announceStatus(`已删除 ${targetTitle}`);
    };

    if (isNonEmptyFolder) {
      confirmMsg.textContent = `文件夹「${targetTitle}」内含 ${folderItemCount} 个书签，确定一并删除吗？（删除后仍可在提示条点击撤销）`;
      pendingConfirmDelete = commitDelete;
      if (!confirmDialog.open) {
        confirmDialog.showModal();
      }
      confirmCancelBtn.focus({ preventScroll: true });
      return;
    }

    commitDelete();
  }

  function handleImportHtml(htmlText) {
    const { entries: parsedEntries, totalImported } = parseBookmarksHtml(htmlText);
    if (totalImported === 0) {
      showToast('未在文件中发现有效 http/https 书签');
      return;
    }

    const existing = structuredClone(getEntries());
    const existingUrls = new Set();
    const existingFoldersByTitle = new Map();

    for (const item of existing) {
      if (item.type === 'folder') {
        existingFoldersByTitle.set(item.title, item);
        for (const child of item.items) existingUrls.add(child.url);
      } else {
        existingUrls.add(item.url);
      }
    }

    let addedCount = 0;
    let addedFolders = 0;

    for (const entry of parsedEntries) {
      if (entry.type === 'folder') {
        const freshChildren = entry.items.filter((c) => !existingUrls.has(c.url));
        if (freshChildren.length === 0) continue;
        let targetFld = existingFoldersByTitle.get(entry.title);
        if (!targetFld) {
          targetFld = { id: entry.id, type: 'folder', title: entry.title, items: [] };
          existing.push(targetFld);
          existingFoldersByTitle.set(entry.title, targetFld);
          addedFolders += 1;
        }
        for (const c of freshChildren) {
          existingUrls.add(c.url);
          targetFld.items.push(c);
          addedCount += 1;
        }
      } else if (!existingUrls.has(entry.url)) {
        existingUrls.add(entry.url);
        existing.push(entry);
        addedCount += 1;
      }
    }

    if (addedCount === 0) {
      showToast('导入文件中的书签已全部存在');
      return;
    }

    saveEntries(existing);
    const folderNote = addedFolders > 0 ? `（含 ${addedFolders} 个新文件夹）` : '';
    const capNote = totalImported >= IMPORT_BOOKMARK_CAP ? `，单次上限 ${IMPORT_BOOKMARK_CAP} 条` : '';
    showToast(`成功导入 ${addedCount} 条书签${folderNote}${capNote}`);
  }

  function buildOrganizeControls({ item, index, total, folderId = '', folders = [] }) {
    const bar = document.createElement('div');
    bar.className = 'bm-item-controls';
    bar.addEventListener('pointerdown', (e) => e.stopPropagation());
    bar.addEventListener('click', (e) => e.stopPropagation());

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'bm-ctrl-btn';
    prevBtn.textContent = '←';
    prevBtn.setAttribute('aria-label', `前移 ${item.title}`);
    prevBtn.disabled = index === 0;
    prevBtn.addEventListener('click', () => {
      if (folderId) reorderInFolder(folderId, index, -1);
      else reorderTopLevel(index, -1);
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'bm-ctrl-btn';
    nextBtn.textContent = '→';
    nextBtn.setAttribute('aria-label', `后移 ${item.title}`);
    nextBtn.disabled = index >= total - 1;
    nextBtn.addEventListener('click', () => {
      if (folderId) reorderInFolder(folderId, index, 1);
      else reorderTopLevel(index, 1);
    });

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'bm-ctrl-btn';
    editBtn.textContent = '✎';
    editBtn.setAttribute('aria-label', `编辑 ${item.title}`);
    editBtn.addEventListener('click', () => {
      if (item.type === 'folder') {
        openEditorDialog({ mode: 'edit-folder', folder: item });
      } else {
        openEditorDialog({ mode: 'edit-bookmark', item, folderId });
      }
    });

    bar.append(prevBtn, nextBtn);

    if (item.type !== 'folder' && (folders.length > 0 || folderId)) {
      const moveBtn = document.createElement('button');
      moveBtn.type = 'button';
      moveBtn.className = 'bm-ctrl-btn';
      moveBtn.textContent = folderId ? '↗' : '📁';
      moveBtn.setAttribute(
        'aria-label',
        folderId ? `将 ${item.title} 移出文件夹` : `将 ${item.title} 移入文件夹`
      );
      moveBtn.addEventListener('click', () => {
        if (folderId) {
          moveBookmarkToFolder(item.id, folderId, '');
        } else if (folders.length === 1) {
          moveBookmarkToFolder(item.id, '', folders[0].id);
        } else {
          openEditorDialog({ mode: 'edit-bookmark', item, folderId });
        }
      });
      bar.appendChild(moveBtn);
    }

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'bm-ctrl-btn bm-ctrl-del';
    delBtn.textContent = '×';
    delBtn.setAttribute('aria-label', `删除 ${item.title}`);
    delBtn.addEventListener('click', () => deleteEntry(item.id, folderId));

    bar.append(editBtn, delBtn);
    return bar;
  }

  function cleanupFolderPopovers() {
    for (const fn of activeFolderCleanups) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    activeFolderCleanups = [];
    folderPopoverHost.replaceChildren();
  }

  function renderGrid() {
    cleanupFolderPopovers();
    listEl.replaceChildren();

    const entries = getEntries();
    const folders = entries.filter((x) => x.type === 'folder');
    const isFrameless = currentPrefs.frameless !== false;
    const iconSize = ['sm', 'md', 'lg'].includes(currentPrefs.iconSize) ? currentPrefs.iconSize : 'md';
    root.dataset.iconSize = iconSize;
    listEl.dataset.iconSize = iconSize;
    root.classList.toggle('is-frameless', isFrameless);

    if (entries.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'bookmarks-empty';
      emptyLi.textContent = '还没有书签，点击右上角 ＋ 添加常用网站。';
      listEl.appendChild(emptyLi);
      return;
    }

    entries.forEach((entry, index) => {
      const li = document.createElement('li');
      li.className = entry.type === 'folder' ? 'bm-cell bm-cell-folder' : 'bm-cell';

      if (entry.type === 'folder') {
        const popoverId = `${uid}-fld-${entry.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
        const triggerBtn = document.createElement('button');
        triggerBtn.type = 'button';
        triggerBtn.className = 'bm-tile bm-folder-tile';
        triggerBtn.setAttribute('popovertarget', popoverId);
        triggerBtn.setAttribute('aria-expanded', 'false');
        triggerBtn.title = `${entry.title}（${entry.items.length} 项）`;

        const preview = document.createElement('span');
        preview.className = 'bm-folder-preview';
        preview.setAttribute('aria-hidden', 'true');
        const miniItems = entry.items.slice(0, 4);
        if (miniItems.length === 0) {
          const emptyIcon = document.createElement('span');
          emptyIcon.className = 'bm-folder-empty-dot';
          emptyIcon.textContent = '📁';
          preview.appendChild(emptyIcon);
        } else {
          for (const child of miniItems) {
            const mini = buildBookmarkAvatar(child, { tryOriginFavicon: false });
            mini.classList.add('bm-avatar-mini');
            preview.appendChild(mini);
          }
        }

        const labelEl = document.createElement('span');
        labelEl.className = 'bm-label';
        labelEl.textContent = entry.title;

        const countEl = document.createElement('span');
        countEl.className = 'bm-sub bm-host hide-when-compact';
        countEl.textContent = `${entry.items.length} 项`;
        countEl.hidden = isFrameless;

        triggerBtn.append(preview, labelEl, countEl);
        li.appendChild(triggerBtn);

        if (organizeMode) {
          li.appendChild(buildOrganizeControls({ item: entry, index, total: entries.length, folders }));
        }

        // Single-level folder Popover
        const pop = document.createElement('div');
        pop.id = popoverId;
        pop.className = 'popover-panel bookmarks-folder-popover';
        pop.setAttribute('popover', 'auto');

        const popHead = document.createElement('div');
        popHead.className = 'bookmarks-folder-head';
        const popTitle = document.createElement('span');
        popTitle.className = 'popover-heading bookmarks-folder-title';
        popTitle.textContent = `${entry.title}（${entry.items.length}）`;
        const popAddBtn = document.createElement('button');
        popAddBtn.type = 'button';
        popAddBtn.className = 'bookmarks-sub-btn btn-nowrap';
        popAddBtn.textContent = '＋ 添加到此夹';
        popAddBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          closePopoverAnimated(pop);
          openEditorDialog({ mode: 'add-bookmark', folderId: entry.id });
        });
        popHead.append(popTitle, popAddBtn);
        pop.appendChild(popHead);

        const folderUl = document.createElement('ul');
        folderUl.className = 'bookmarks-folder-list';
        folderUl.setAttribute('role', 'list');

        if (entry.items.length === 0) {
          const empty = document.createElement('li');
          empty.className = 'bookmarks-empty';
          empty.textContent = '文件夹为空';
          folderUl.appendChild(empty);
        } else {
          entry.items.forEach((child, cIdx) => {
            const cLi = document.createElement('li');
            cLi.className = 'bm-cell';

            const link = document.createElement('a');
            link.className = 'bm-tile';
            link.href = child.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.title = organizeMode ? `点击编辑「${child.title}」` : child.title;
            link.addEventListener('click', (e) => {
              if (!organizeMode) return;
              e.preventDefault();
              e.stopPropagation();
              closePopoverAnimated(pop);
              openEditorDialog({ mode: 'edit-bookmark', item: child, folderId: entry.id });
            });

            const av = buildBookmarkAvatar(child, {
              tryOriginFavicon: Boolean(currentPrefs.tryOriginFavicon),
            });
            const cLabel = document.createElement('span');
            cLabel.className = 'bm-label';
            cLabel.textContent = child.title;
            const cHost = document.createElement('span');
            cHost.className = 'bm-sub bm-host hide-when-compact';
            cHost.textContent = parseHostname(child.url);
            link.append(av, cLabel, cHost);
            cLi.appendChild(link);

            if (organizeMode) {
              cLi.appendChild(
                buildOrganizeControls({
                  item: child,
                  index: cIdx,
                  total: entry.items.length,
                  folderId: entry.id,
                  folders,
                })
              );
            }
            folderUl.appendChild(cLi);
          });
        }

        pop.appendChild(folderUl);
        folderPopoverHost.appendChild(pop);

        const cleanPos = setupPopoverPositioning(triggerBtn, pop, { placement: 'bottom-start' });
        const onToggle = (ev) => {
          const opened = ev.newState === 'open';
          triggerBtn.setAttribute('aria-expanded', String(opened));
          activeFolderId = opened ? entry.id : activeFolderId === entry.id ? null : activeFolderId;
        };
        pop.addEventListener('toggle', onToggle);
        activeFolderCleanups.push(() => {
          pop.removeEventListener('toggle', onToggle);
          cleanPos?.();
        });

        if (activeFolderId === entry.id && typeof pop.showPopover === 'function') {
          requestAnimationFrame(() => {
            try {
              pop.showPopover({ source: triggerBtn });
            } catch {
              try {
                pop.showPopover();
              } catch {
                // ignore if disconnected
              }
            }
          });
        }
      } else {
        const link = document.createElement('a');
        link.className = 'bm-tile';
        link.href = entry.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        const hostName = parseHostname(entry.url);
        link.title = organizeMode
          ? `点击编辑「${entry.title}」`
          : hostName
            ? `${entry.title} · ${hostName}`
            : entry.title;
        link.addEventListener('click', (e) => {
          if (!organizeMode) return;
          e.preventDefault();
          e.stopPropagation();
          openEditorDialog({ mode: 'edit-bookmark', item: entry, folderId: '' });
        });

        const av = buildBookmarkAvatar(entry, {
          tryOriginFavicon: Boolean(currentPrefs.tryOriginFavicon),
        });
        const labelEl = document.createElement('span');
        labelEl.className = 'bm-label';
        labelEl.textContent = entry.title;

        const hostEl = document.createElement('span');
        hostEl.className = 'bm-sub bm-host hide-when-compact';
        hostEl.textContent = hostName;
        hostEl.hidden = isFrameless;

        link.append(av, labelEl, hostEl);
        li.appendChild(link);

        if (organizeMode) {
          li.appendChild(buildOrganizeControls({ item: entry, index, total: entries.length, folders }));
        }
      }

      listEl.appendChild(li);
    });
  }

  function update(nextState, nextPrefs) {
    if (nextState) currentState = nextState;
    if (nextPrefs) {
      currentPrefs = { ...currentPrefs, ...nextPrefs };
      faviconCb.checked = Boolean(currentPrefs.tryOriginFavicon);
      framelessCb.checked = currentPrefs.frameless !== false;
      syncSizeButtons();
    }
    root.classList.toggle('is-frameless', currentPrefs.frameless !== false);
    renderGrid();
  }

  update(currentState, currentPrefs);

  return {
    update,
    destroy() {
      ac.abort();
      cleanupFolderPopovers();
      cleanDialog?.();
      cleanConfirmDialog?.();
      containerEl.replaceChildren();
    },
  };
}
