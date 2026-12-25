/**
 * workshop/js/widgets/feed-reader.js
 * Suite 5: 可选订阅动态卡（RSS / Atom / JSON Feed + B站快捷卡）
 * - 纯前端 CORS 诚实边界：AbortSignal.timeout(5000)、流式 512 KB 上限截断、
 *   DOMParser('application/xml') / JSON.parse 纯文本提取（0 innerHTML）
 * - 所有链接强走 sanitizeHttpUrl 并附 rel="noopener noreferrer"
 * - 缓存严格隔离于可驱逐键 xsl_feeds_cache_v2（绝不混入 xsl_home_state_v2）
 */

import { store as defaultStore, safeGetStorage, safeSetStorage } from '#core/store';
import { sanitizeHttpUrl, normalizeProtocolRelativeUrl } from '#core/url-safety';
import { isImeComposing, showToast, announceStatus } from '#core/dialog-utils';

const SVG_NS = 'http://www.w3.org/2000/svg';
const FEEDS_CACHE_KEY = 'xsl_feeds_cache_v2';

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
const FETCH_TIMEOUT_MS = 5000;
const MAX_STREAM_BYTES = 512 * 1024; // 512 KB hard cap
const MAX_FEEDS = 12;
const MAX_ITEMS_PER_FEED = 12;
const MAX_TOTAL_ITEMS = 30;
const CACHE_TTL_MS = 15 * 60_000;

const DEFAULT_BILI_SHORTCUTS = [
  {
    id: 'bili-live',
    label: '小松绿直播间',
    url: 'https://live.bilibili.com/1727071052',
    badge: 'LIVE',
  },
  {
    id: 'bili-cuts',
    label: 'B站歌切检索',
    url: 'https://search.bilibili.com/all?keyword=%E5%B0%8F%E6%9D%BE%E7%BB%BFViridis',
    badge: 'B站',
  },
  {
    id: 'bili-opus',
    label: '最新置顶周表',
    url: 'https://www.bilibili.com/',
    badge: '动态',
    fromManifest: true,
  },
];

const STARTER_FEEDS = Object.freeze([
  {
    label: 'Hacker News',
    title: 'Hacker News',
    url: 'https://hnrss.org/frontpage',
    corsFriendly: true,
    siteUrl: 'https://news.ycombinator.com/',
  },
  {
    label: '阮一峰科技周刊',
    title: '阮一峰的网络日志',
    url: 'https://www.ruanyifeng.com/blog/atom.xml',
    corsFriendly: false,
    siteUrl: 'https://www.ruanyifeng.com/blog/',
    rsshubRoute: '/ruanyifeng/blog',
  },
  {
    label: '少数派',
    title: '少数派',
    url: 'https://sspai.com/feed',
    corsFriendly: false,
    siteUrl: 'https://sspai.com/',
    rsshubRoute: '/sspai/matrix',
  },
]);

const MAX_VISITED_URLS = 200;

let uidSeq = 0;
function makeFeedId() {
  uidSeq += 1;
  return `fd-${Date.now().toString(36)}-${uidSeq.toString(36)}`;
}

function readFeedsCache() {
  try {
    const raw = safeGetStorage(FEEDS_CACHE_KEY);
    if (!raw) return { updatedAt: 0, entries: {}, errors: {}, visited: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { updatedAt: 0, entries: {}, errors: {}, visited: [] };
    return {
      updatedAt: Number(parsed.updatedAt) || 0,
      entries: parsed.entries && typeof parsed.entries === 'object' ? parsed.entries : {},
      errors: parsed.errors && typeof parsed.errors === 'object' ? parsed.errors : {},
      visited: Array.isArray(parsed.visited)
        ? parsed.visited.filter((u) => typeof u === 'string' && u).slice(0, MAX_VISITED_URLS)
        : [],
    };
  } catch {
    return { updatedAt: 0, entries: {}, errors: {}, visited: [] };
  }
}

function writeFeedsCache(cacheObj) {
  try {
    safeSetStorage(FEEDS_CACHE_KEY, JSON.stringify(cacheObj));
  } catch {
    // Evictable cache: ignore quota failure silently
  }
}

function createTimeoutSignal(ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return { signal: AbortSignal.timeout(ms), cleanup: () => {} };
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(new Error('Timeout')), ms);
  return {
    signal: ctrl.signal,
    cleanup: () => window.clearTimeout(timer),
  };
}

/**
 * Stream response body up to MAX_STREAM_BYTES (512 KB), preventing runaway payloads.
 */
async function readBoundedText(response, maxBytes = MAX_STREAM_BYTES) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const txt = await response.text();
    return txt.slice(0, maxBytes);
  }

  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore
    }
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

function stripTagsToText(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  // Safe text-only extraction via inert DOMParser (never inserted into live document)
  if (str.includes('<') && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(str, 'text/html');
      return (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
    } catch {
      // Fallback below
    }
  }
  return str.replace(/\s+/g, ' ').trim();
}

function parseTimestamp(raw) {
  if (!raw) return 0;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : 0;
}

function formatShortTime(ts) {
  if (!ts) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * Pure text-only RSS / Atom / JSON Feed parser.
 */
export function parseFeedDocument(rawText, feedUrl, fallbackTitle = '') {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) throw new Error('空响应内容');

  // 1. JSON Feed
  if (trimmed.startsWith('{')) {
    const json = JSON.parse(trimmed);
    const feedTitle = stripTagsToText(json.title) || fallbackTitle || feedUrl;
    const rawItems = Array.isArray(json.items) ? json.items : [];
    const items = [];
    for (const it of rawItems.slice(0, MAX_ITEMS_PER_FEED)) {
      if (!it || typeof it !== 'object') continue;
      const title = stripTagsToText(it.title || it.content_text || it.summary).slice(0, 140);
      if (!title) continue;
      const safeLink = sanitizeHttpUrl(it.url || it.external_url || '');
      items.push({
        title,
        link: safeLink || '',
        dateMs: parseTimestamp(it.date_published || it.date_modified),
        source: feedTitle,
      });
    }
    return { feedTitle, items };
  }

  // 2. XML RSS 2.0 / Atom 1.0 via DOMParser('application/xml')
  const doc = new DOMParser().parseFromString(trimmed, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('XML 解析失败（非标准 RSS/Atom 格式）');
  }

  const isAtom = doc.documentElement && doc.documentElement.localName === 'feed';
  const items = [];
  let feedTitle = fallbackTitle || feedUrl;

  if (isAtom) {
    const titleNode = doc.querySelector('feed > title');
    if (titleNode?.textContent) feedTitle = stripTagsToText(titleNode.textContent);

    const entries = Array.from(doc.getElementsByTagName('entry')).slice(0, MAX_ITEMS_PER_FEED);
    for (const entry of entries) {
      const title = stripTagsToText(entry.getElementsByTagName('title')[0]?.textContent || '').slice(0, 140);
      if (!title) continue;
      let rawHref = '';
      const links = Array.from(entry.getElementsByTagName('link'));
      const alt = links.find((l) => !l.getAttribute('rel') || l.getAttribute('rel') === 'alternate') || links[0];
      if (alt) rawHref = alt.getAttribute('href') || alt.textContent || '';
      const safeLink = sanitizeHttpUrl(rawHref);
      const dateRaw =
        entry.getElementsByTagName('published')[0]?.textContent ||
        entry.getElementsByTagName('updated')[0]?.textContent ||
        '';
      items.push({
        title,
        link: safeLink || '',
        dateMs: parseTimestamp(dateRaw),
        source: feedTitle,
      });
    }
  } else {
    const channelTitle = doc.querySelector('channel > title')?.textContent;
    if (channelTitle) feedTitle = stripTagsToText(channelTitle);

    const rssItems = Array.from(doc.getElementsByTagName('item')).slice(0, MAX_ITEMS_PER_FEED);
    for (const item of rssItems) {
      const title = stripTagsToText(item.getElementsByTagName('title')[0]?.textContent || '').slice(0, 140);
      if (!title) continue;
      const rawLink = item.getElementsByTagName('link')[0]?.textContent || '';
      const safeLink = sanitizeHttpUrl(rawLink);
      const dateRaw =
        item.getElementsByTagName('pubDate')[0]?.textContent ||
        item.getElementsByTagName('dc:date')[0]?.textContent ||
        item.getElementsByTagNameNS?.('http://purl.org/dc/elements/1.1/', 'date')?.[0]?.textContent ||
        '';
      items.push({
        title,
        link: safeLink || '',
        dateMs: parseTimestamp(dateRaw),
        source: feedTitle,
      });
    }
  }

  return { feedTitle, items };
}

async function fetchSingleFeed(feed) {
  const safeUrl = sanitizeHttpUrl(feed.url);
  if (!safeUrl) {
    throw new Error('仅支持 http/https 订阅源地址');
  }
  const { signal, cleanup } = createTimeoutSignal(FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(safeUrl, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-cache',
      signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await readBoundedText(res, MAX_STREAM_BYTES);
    return parseFeedDocument(text, safeUrl, feed.title);
  } finally {
    cleanup();
  }
}

function normalizeUserFeeds(raw) {
  if (!Array.isArray(raw)) return [];
  const list = [];
  for (const f of raw) {
    if (!f || typeof f !== 'object') continue;
    const safeUrl = sanitizeHttpUrl(f.url);
    if (!safeUrl) continue;
    list.push({
      id: typeof f.id === 'string' && f.id ? f.id : makeFeedId(),
      title: typeof f.title === 'string' && f.title.trim() ? f.title.trim().slice(0, 60) : new URL(safeUrl).hostname,
      url: safeUrl,
    });
    if (list.length >= MAX_FEEDS) break;
  }
  return list;
}

export function mount(containerEl, ctx = {}) {
  const store = ctx.store || defaultStore;
  const widgetUid = ctx.widgetId || 'feed-w';
  const ac = new AbortController();
  const { signal } = ac;

  let destroyed = false;
  let managing = false;
  let loading = false;
  let pendingRefresh = false;
  let pendingRefreshForce = false;
  let activeSourceFilter = 'all';
  let latestManifestUrl = '';
  let cache = readFeedsCache();
  const visitedSet = new Set(cache.visited || []);
  let lastFeeds = normalizeUserFeeds(store.getState()?.userData?.feeds);

  const root = document.createElement('section');
  root.className = 'widget-feeds';
  root.setAttribute('aria-label', '订阅动态与快捷入口');

  // Header
  const header = document.createElement('header');
  header.className = 'widget-header feeds-header';

  const titleEl = document.createElement('h2');
  titleEl.className = 'widget-title';
  titleEl.textContent = '订阅动态';

  const headerActions = document.createElement('div');
  headerActions.className = 'feeds-header-actions';

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'widget-icon-btn feeds-refresh-btn btn-nowrap';
  refreshBtn.append(createUseIcon('icon-refresh'), document.createTextNode('刷新'));
  refreshBtn.setAttribute('aria-label', '刷新所有订阅源');

  const manageBtn = document.createElement('button');
  manageBtn.type = 'button';
  manageBtn.className = 'widget-icon-btn feeds-manage-btn btn-nowrap';
  manageBtn.textContent = '管理源';
  manageBtn.setAttribute('aria-pressed', 'false');

  headerActions.append(refreshBtn, manageBtn);
  header.append(titleEl, headerActions);

  // Optional Bilibili UP / Live shortcut cards strip
  const shortcutsRow = document.createElement('div');
  shortcutsRow.className = 'feeds-bili-shortcuts';
  shortcutsRow.setAttribute('aria-label', 'B站快捷直达');

  const shortcutAnchors = new Map();
  for (const sc of DEFAULT_BILI_SHORTCUTS) {
    const a = document.createElement('a');
    a.className = 'feeds-shortcut-card';
    a.href = sanitizeHttpUrl(sc.url) || 'https://www.bilibili.com/';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';

    const badge = document.createElement('span');
    badge.className = 'feeds-shortcut-badge';
    badge.textContent = sc.badge;

    const lbl = document.createElement('span');
    lbl.className = 'feeds-shortcut-label';
    lbl.textContent = sc.label;

    a.append(badge, lbl);
    shortcutAnchors.set(sc.id, a);
    shortcutsRow.append(a);
  }

  // Feed manager drawer/inline section
  const managePanel = document.createElement('div');
  managePanel.className = 'feeds-manage-panel';
  managePanel.hidden = true;

  const addForm = document.createElement('form');
  addForm.className = 'feeds-add-form';

  const urlInputId = `${widgetUid}-url`;
  const urlLabel = document.createElement('label');
  urlLabel.htmlFor = urlInputId;
  urlLabel.className = 'visually-hidden';
  urlLabel.textContent = '输入 RSS / Atom / JSON Feed 地址';

  const urlInput = document.createElement('input');
  urlInput.type = 'url';
  urlInput.id = urlInputId;
  urlInput.className = 'feeds-url-input';
  urlInput.placeholder = '输入支持 CORS 的 RSS / Atom / JSON 源地址…';
  urlInput.autocomplete = 'off';

  const addBtn = document.createElement('button');
  addBtn.type = 'submit';
  addBtn.className = 'feeds-add-btn btn-nowrap';
  addBtn.textContent = '订阅';

  addForm.append(urlLabel, urlInput, addBtn);

  const corsNote = document.createElement('p');
  corsNote.className = 'feeds-cors-note hide-when-compact';
  corsNote.textContent = '纯前端直连：开放 CORS 的源（如 hnrss / 自建 RSSHub）实时拉取；受限源将展示直达卡片与 RSSHub 提示。';

  const manageStarterSection = document.createElement('div');
  manageStarterSection.className = 'feeds-starter-section';

  const manageStarterLabel = document.createElement('span');
  manageStarterLabel.className = 'feeds-starter-label';
  manageStarterLabel.textContent = '一键推荐源';

  const manageStarterChips = document.createElement('div');
  manageStarterChips.className = 'feeds-starter-chips';

  manageStarterSection.append(manageStarterLabel, manageStarterChips);

  const subscribedList = document.createElement('ul');
  subscribedList.className = 'feeds-source-list';
  subscribedList.setAttribute('role', 'list');

  managePanel.append(addForm, corsNote, manageStarterSection, subscribedList);

  // Per-source filter bar
  const filterBar = document.createElement('div');
  filterBar.className = 'feeds-filter-bar';
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', '按订阅源筛选');
  filterBar.hidden = true;

  // Feed items list
  const itemsList = document.createElement('ul');
  itemsList.className = 'feeds-item-list grid-widget-scroll';
  itemsList.setAttribute('role', 'list');

  const statusLine = document.createElement('p');
  statusLine.className = 'feeds-status-line hide-when-compact';

  root.append(header, shortcutsRow, managePanel, filterBar, itemsList, statusLine);
  containerEl.replaceChildren(root);

  // Load weekly manifest dynamicUrl safely for the opus shortcut
  fetch('data/weekly/manifest.json', { cache: 'no-cache', signal })
    .then((r) => (r.ok ? r.json() : null))
    .then((m) => {
      if (destroyed || !m || !m.dynamicUrl) return;
      const normalized = normalizeProtocolRelativeUrl(m.dynamicUrl);
      const safe = sanitizeHttpUrl(normalized);
      if (safe) {
        latestManifestUrl = safe;
        const anchor = shortcutAnchors.get('bili-opus');
        if (anchor) anchor.href = safe;
      }
    })
    .catch(() => {});

  function markVisited(url, liEl) {
    if (!url) return;
    visitedSet.add(url);
    const list = Array.from(visitedSet);
    if (list.length > MAX_VISITED_URLS) {
      const trimmed = list.slice(list.length - MAX_VISITED_URLS);
      visitedSet.clear();
      for (const u of trimmed) visitedSet.add(u);
    }
    cache = { ...cache, visited: Array.from(visitedSet) };
    writeFeedsCache(cache);
    liEl?.classList.add('is-visited');
  }

  function buildStarterChipsInto(targetEl) {
    const frag = document.createDocumentFragment();
    for (const preset of STARTER_FEEDS) {
      const subscribed = lastFeeds.some((f) => f.url === preset.url);
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `feeds-starter-chip btn-nowrap${subscribed ? ' is-subscribed' : ''}`;
      chip.textContent = subscribed ? `✓ ${preset.label}` : `＋ ${preset.label}`;
      chip.disabled = subscribed;
      chip.title = preset.corsFriendly
        ? `${preset.label}（支持浏览器 CORS 直连）`
        : `${preset.label}（若站方未开 CORS，将提供直达卡片与 RSSHub 提示）`;
      chip.setAttribute('aria-label', subscribed ? `已订阅 ${preset.label}` : `一键订阅 ${preset.label}`);
      chip.addEventListener('click', () => {
        addFeedEntry(preset.url, preset.title);
      });
      frag.append(chip);
    }
    targetEl.replaceChildren(frag);
  }

  function renderFilterBar() {
    if (lastFeeds.length <= 1) {
      activeSourceFilter = 'all';
      filterBar.hidden = true;
      filterBar.replaceChildren();
      return;
    }
    if (activeSourceFilter !== 'all' && !lastFeeds.some((f) => f.url === activeSourceFilter)) {
      activeSourceFilter = 'all';
    }
    filterBar.hidden = false;
    const frag = document.createDocumentFragment();

    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `feeds-filter-pill btn-nowrap${activeSourceFilter === 'all' ? ' is-active' : ''}`;
    allBtn.textContent = '全部';
    allBtn.setAttribute('aria-pressed', String(activeSourceFilter === 'all'));
    allBtn.addEventListener('click', () => {
      if (activeSourceFilter === 'all') return;
      activeSourceFilter = 'all';
      renderFilterBar();
      renderItems();
    });
    frag.append(allBtn);

    for (const feed of lastFeeds) {
      const active = activeSourceFilter === feed.url;
      const hasErr = Boolean(cache.errors?.[feed.url]);
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = `feeds-filter-pill btn-nowrap${active ? ' is-active' : ''}${hasErr ? ' has-error' : ''}`;
      pill.textContent = feed.title;
      pill.title = hasErr ? `${feed.title}（${cache.errors[feed.url]}）` : feed.title;
      pill.setAttribute('aria-pressed', String(active));
      pill.addEventListener('click', () => {
        if (activeSourceFilter === feed.url) return;
        activeSourceFilter = feed.url;
        renderFilterBar();
        renderItems();
      });
      frag.append(pill);
    }

    filterBar.replaceChildren(frag);
  }

  function renderSubscribedSources() {
    buildStarterChipsInto(manageStarterChips);
    const frag = document.createDocumentFragment();
    lastFeeds.forEach((feed, feedIdx) => {
      const li = document.createElement('li');
      li.className = 'feeds-source-row';

      const nameLink = document.createElement('a');
      nameLink.className = 'feeds-source-name';
      nameLink.href = feed.url;
      nameLink.target = '_blank';
      nameLink.rel = 'noopener noreferrer';
      nameLink.textContent = feed.title;

      const errText = cache.errors?.[feed.url];
      if (errText) {
        const errSpan = document.createElement('span');
        errSpan.className = 'feeds-source-err';
        errSpan.textContent = `（${errText}）`;
        li.append(nameLink, errSpan);
      } else {
        li.append(nameLink);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'feeds-source-del btn-nowrap';
      delBtn.textContent = '移除';
      delBtn.setAttribute('aria-label', `取消订阅 ${feed.title}`);
      delBtn.addEventListener('click', () => {
        const removedFeed = { ...feed };
        const removedAt = feedIdx;
        if (activeSourceFilter === removedFeed.url) {
          activeSourceFilter = 'all';
        }
        store.updateSlice('userData.feeds', (prev) =>
          normalizeUserFeeds(prev).filter((x) => x.id !== removedFeed.id)
        );
        showToast(`已取消订阅「${removedFeed.title}」`, {
          actionLabel: '撤销',
          onAction: () => {
            store.updateSlice('userData.feeds', (prev) => {
              const list = normalizeUserFeeds(prev);
              if (list.some((x) => x.url === removedFeed.url)) return list;
              const next = [...list];
              const insertPos = Math.min(removedAt, next.length);
              next.splice(insertPos, 0, removedFeed);
              return next.slice(0, MAX_FEEDS);
            });
            refreshAllFeeds(true);
            announceStatus(`已恢复订阅源 ${removedFeed.title}`);
          },
        });
        announceStatus(`已移除订阅源 ${removedFeed.title}`);
      });

      li.append(delBtn);
      frag.append(li);
    });
    subscribedList.replaceChildren(frag);
  }

  function renderItems() {
    renderFilterBar();
    const visibleFeeds = activeSourceFilter === 'all'
      ? lastFeeds
      : lastFeeds.filter((f) => f.url === activeSourceFilter);

    const merged = [];
    const errorSources = [];

    for (const feed of visibleFeeds) {
      const items = cache.entries?.[feed.url];
      if (Array.isArray(items)) {
        for (const it of items) {
          merged.push({ ...it, feedUrl: feed.url });
        }
      }
      if (cache.errors?.[feed.url]) {
        errorSources.push({ feed, error: cache.errors[feed.url] });
      }
    }

    merged.sort((a, b) => (b.dateMs || 0) - (a.dateMs || 0));
    const displayItems = merged.slice(0, MAX_TOTAL_ITEMS);

    const frag = document.createDocumentFragment();
    for (const it of displayItems) {
      const li = document.createElement('li');
      const safeLink = sanitizeHttpUrl(it.link);
      const isVisited = Boolean(safeLink && visitedSet.has(safeLink));
      li.className = `feeds-item${isVisited ? ' is-visited' : ''}`;

      if (safeLink) {
        const a = document.createElement('a');
        a.className = 'feeds-item-link';
        a.href = safeLink;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = it.title;
        a.addEventListener('click', () => markVisited(safeLink, li));
        a.addEventListener('auxclick', () => markVisited(safeLink, li));
        li.append(a);
      } else {
        const span = document.createElement('span');
        span.className = 'feeds-item-link';
        span.textContent = it.title;
        li.append(span);
      }

      const meta = document.createElement('span');
      meta.className = 'feeds-item-meta';
      const timeStr = formatShortTime(it.dateMs);
      meta.textContent = timeStr ? `${it.source} · ${timeStr}` : it.source;
      li.append(meta);

      frag.append(li);
    }

    // Friendly CORS fallback card + RSSHub hint when feeds cannot be fetched directly in browser
    for (const fail of errorSources) {
      const starterMeta = STARTER_FEEDS.find((s) => s.url === fail.feed.url);
      const li = document.createElement('li');
      li.className = 'feeds-item is-cors-notice';

      const msgWrap = document.createElement('div');
      msgWrap.className = 'feeds-cors-notice-body';

      const msg = document.createElement('span');
      msg.className = 'feeds-cors-notice-title';
      msg.textContent = `${fail.feed.title}：${fail.error}（站方未开放浏览器跨域 CORS）`;

      const hint = document.createElement('span');
      hint.className = 'feeds-cors-notice-hint';
      hint.textContent = starterMeta?.rsshubRoute
        ? `可直达原站，或使用开放 CORS 的 RSSHub 实例订阅 ${starterMeta.rsshubRoute}`
        : '可点击直达原站阅读，或改用开放 CORS 的 RSSHub / Worker 代理源';

      msgWrap.append(msg, hint);

      const directA = document.createElement('a');
      directA.className = 'feeds-cors-direct-link btn-nowrap';
      directA.href = sanitizeHttpUrl(starterMeta?.siteUrl || fail.feed.url) || fail.feed.url;
      directA.target = '_blank';
      directA.rel = 'noopener noreferrer';
      directA.textContent = '直达原站 ↗';

      li.append(msgWrap, directA);
      frag.append(li);
    }

    // Welcoming empty state with 1-click starter feed chips
    if (lastFeeds.length === 0) {
      const emptyLi = document.createElement('li');
      emptyLi.className = 'feeds-empty-state';

      const emptyText = document.createElement('p');
      emptyText.className = 'feeds-empty-text';
      emptyText.textContent = '点击下方一键体验精选订阅源，或点右上「管理源」添加任意 RSS / Atom / JSON 源';

      const emptyChips = document.createElement('div');
      emptyChips.className = 'feeds-starter-chips';
      buildStarterChipsInto(emptyChips);

      emptyLi.append(emptyText, emptyChips);
      frag.append(emptyLi);
    }

    itemsList.replaceChildren(frag);

    if (lastFeeds.length === 0) {
      statusLine.textContent = '纯前端直连阅读器 · 支持 1 键添加推荐源或上方 B站快捷直达';
    } else if (loading) {
      statusLine.textContent = '正在刷新订阅源…';
    } else if (displayItems.length === 0 && errorSources.length === 0) {
      statusLine.textContent = '暂无最新条目，点击「刷新」拉取。';
    } else {
      const stamp = cache.updatedAt ? formatShortTime(cache.updatedAt) : '';
      statusLine.textContent = stamp ? `共 ${displayItems.length} 条 · 更新于 ${stamp}` : `共 ${displayItems.length} 条`;
    }
  }

  async function refreshAllFeeds(force = false) {
    if (destroyed || lastFeeds.length === 0) return;
    if (loading) {
      // Queue pending refresh instead of dropping rapid chip clicks!
      pendingRefresh = true;
      if (force) pendingRefreshForce = true;
      return;
    }
    if (!force && cache.updatedAt && Date.now() - cache.updatedAt < CACHE_TTL_MS) {
      renderItems();
      return;
    }

    loading = true;
    refreshBtn.disabled = true;
    refreshBtn.classList.add('is-spinning');
    renderItems();

    const feedsSnapshot = [...lastFeeds];
    const nextEntries = { ...(cache.entries || {}) };
    const nextErrors = { ...(cache.errors || {}) };

    await Promise.all(
      feedsSnapshot.map(async (feed) => {
        try {
          const parsed = await fetchSingleFeed(feed);
          nextEntries[feed.url] = parsed.items;
          delete nextErrors[feed.url];
        } catch (err) {
          const msg = err?.name === 'TimeoutError' || err?.name === 'AbortError'
            ? '5秒超时'
            : 'CORS受限或网络异常';
          nextErrors[feed.url] = msg;
        }
      })
    );

    if (destroyed) return;

    // Keep cache strictly scoped to current subscribed feeds (including any newly added while fetching)
    const activeUrls = new Set(lastFeeds.map((f) => f.url));
    for (const k of Object.keys(nextEntries)) {
      if (!activeUrls.has(k)) delete nextEntries[k];
    }
    for (const k of Object.keys(nextErrors)) {
      if (!activeUrls.has(k)) delete nextErrors[k];
    }

    cache = {
      updatedAt: Date.now(),
      entries: nextEntries,
      errors: nextErrors,
      visited: Array.from(visitedSet),
    };
    writeFeedsCache(cache);

    loading = false;
    refreshBtn.disabled = false;
    refreshBtn.classList.remove('is-spinning');
    renderSubscribedSources();
    renderItems();

    if (!destroyed && pendingRefresh) {
      const nextForce = pendingRefreshForce;
      pendingRefresh = false;
      pendingRefreshForce = false;
      refreshAllFeeds(nextForce);
    }
  }

  function addFeedEntry(rawUrl, customTitle = '') {
    const safeUrl = sanitizeHttpUrl(rawUrl);
    if (!safeUrl) {
      showToast('请输入合法的 http:// 或 https:// 订阅地址');
      return false;
    }
    if (lastFeeds.length >= MAX_FEEDS) {
      showToast(`最多订阅 ${MAX_FEEDS} 个源`);
      return false;
    }
    if (lastFeeds.some((f) => f.url === safeUrl)) {
      showToast('该订阅源已在列表中');
      return false;
    }

    let title = String(customTitle || '').trim().slice(0, 60);
    if (!title) {
      title = safeUrl;
      try {
        title = new URL(safeUrl).hostname.replace(/^www\./, '');
      } catch {
        // Ignore
      }
    }

    const nextEntry = { id: makeFeedId(), title, url: safeUrl };
    lastFeeds = [...lastFeeds, nextEntry];
    store.updateSlice('userData.feeds', (prev) => [
      ...normalizeUserFeeds(prev),
      nextEntry,
    ]);
    renderSubscribedSources();
    renderItems();
    showToast(`已添加订阅源：${title}`);
    announceStatus(`已添加订阅源 ${title}`);
    refreshAllFeeds(true);
    return true;
  }

  function submitAddFeed() {
    const raw = urlInput.value.trim();
    if (!raw) return;
    if (addFeedEntry(raw)) {
      urlInput.value = '';
    }
  }

  addForm.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      submitAddFeed();
    },
    { signal }
  );

  urlInput.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter') {
        if (isImeComposing(e)) return;
        e.preventDefault();
        submitAddFeed();
      }
    },
    { signal }
  );

  manageBtn.addEventListener(
    'click',
    () => {
      managing = !managing;
      managePanel.hidden = !managing;
      manageBtn.setAttribute('aria-pressed', managing ? 'true' : 'false');
      manageBtn.classList.toggle('is-active', managing);
      if (managing) {
        renderSubscribedSources();
        urlInput.focus();
      }
    },
    { signal }
  );

  refreshBtn.addEventListener(
    'click',
    () => {
      refreshAllFeeds(true);
    },
    { signal }
  );

  renderSubscribedSources();
  renderItems();
  if (lastFeeds.length > 0) {
    refreshAllFeeds(false);
  }

  return {
    update(state) {
      if (destroyed) return;
      const nextFeeds = normalizeUserFeeds(state?.userData?.feeds);
      const changed = JSON.stringify(nextFeeds) !== JSON.stringify(lastFeeds);
      lastFeeds = nextFeeds;
      if (changed) {
        renderSubscribedSources();
        renderItems();
      }
      if (latestManifestUrl && shortcutAnchors.get('bili-opus')) {
        shortcutAnchors.get('bili-opus').href = latestManifestUrl;
      }
    },
    destroy() {
      destroyed = true;
      ac.abort();
      containerEl.replaceChildren();
    },
  };
}
