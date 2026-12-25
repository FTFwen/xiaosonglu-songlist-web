/**
 * 套系四：直播状态指示卡 (live-status)
 * - 前台每 60s 轮询 https://viridis.love/api/live-status，页面隐藏立即挂起定时器
 * - 共享可驱逐缓存 xsl_live_cache_v2 (45s TTL) + navigator.locks('xsl-poll-live-status') 跨页去重
 * - 无 navigator.locks 时自动降级 localStorage 8s inflightUntil 租约
 * - 未开播呈低存在感温润静息态；开播点亮暖色呼吸点、直播标题与 B 站直播间直达链，并派发 xsl-live-online
 */

import { safeGetStorage, safeSetStorage } from '#core/store';
import { announceStatus, showToast } from '#core/dialog-utils';
import { getShanghaiParts } from '#core/lunar-solar';
import { normalizeProtocolRelativeUrl, sanitizeHttpUrl } from '#core/url-safety';

const SVG_NS = 'http://www.w3.org/2000/svg';
const LIVE_ENDPOINT = 'https://viridis.love/api/live-status';
const MAIN_SITE_URL = 'https://viridis.love/';
const LIVE_ROOM_ID = '1727071052';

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
const LIVE_ROOM_URL = `https://live.bilibili.com/${LIVE_ROOM_ID}`;
const CACHE_KEY = 'xsl_live_cache_v2';
const LOCK_NAME = 'xsl-poll-live-status';
const CACHE_TTL_MS = 45 * 1000;
const POLL_INTERVAL_MS = 60 * 1000;
const INFLIGHT_LEASE_MS = 8 * 1000;
const FETCH_TIMEOUT_MS = 6000;

function readCache() {
  try {
    const raw = safeGetStorage(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCache(patch) {
  try {
    const prev = readCache() || {};
    const next = { ...prev, ...patch };
    safeSetStorage(CACHE_KEY, JSON.stringify(next));
    return next;
  } catch {
    return patch;
  }
}

function formatStartedDuration(startedAt) {
  if (!startedAt) return '';
  const ts = Date.parse(startedAt);
  if (!Number.isFinite(ts)) return '';
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (mins < 60) return `已开播 ${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `已开播 ${h} 小时 ${rem} 分` : `已开播 ${h} 小时`;
}

function formatCheckedAt(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

async function fetchLiveFromNetwork() {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(`${LIVE_ENDPOINT}?t=${Math.floor(Date.now() / 30000)}`, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const payload = await res.json();
    if (!payload || payload.ok !== true || !payload.status || typeof payload.status.live !== 'boolean') {
      throw new Error('invalid payload');
    }
    return {
      ok: true,
      live: payload.status.live,
      title: typeof payload.status.title === 'string' ? payload.status.title.trim() : '',
      startedAt: typeof payload.status.startedAt === 'string' ? payload.status.startedAt : null,
      fetchedAt: Date.now(),
    };
  } finally {
    window.clearTimeout(timer);
  }
}

async function pollWithCrossTabDedup({ force = false } = {}) {
  const cached = readCache();
  const now = Date.now();
  if (!force && cached && cached.ok && typeof cached.fetchedAt === 'number' && now - cached.fetchedAt < CACHE_TTL_MS) {
    return cached;
  }

  const doWork = async () => {
    // Re-check cache after acquiring lock in case another tab just wrote it
    const latest = readCache();
    if (!force && latest && latest.ok && typeof latest.fetchedAt === 'number' && Date.now() - latest.fetchedAt < CACHE_TTL_MS) {
      return latest;
    }
    try {
      const fresh = await fetchLiveFromNetwork();
      writeCache({ ...fresh, inflightUntil: 0 });
      return fresh;
    } catch {
      writeCache({ inflightUntil: 0 });
      return latest && latest.ok ? { ...latest, stale: true } : { ok: false, live: false, title: '', fetchedAt: Date.now() };
    }
  };

  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    let result = null;
    await navigator.locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
      if (!lock) {
        // Another tab is currently fetching; reuse cached state cleanly
        result = readCache() || { ok: false, live: false, title: '', fetchedAt: now };
        return;
      }
      result = await doWork();
    });
    return result;
  }

  // Fallback: localStorage 8s inflightUntil lease
  if (!force && cached && typeof cached.inflightUntil === 'number' && cached.inflightUntil > now) {
    return cached;
  }
  writeCache({ inflightUntil: now + INFLIGHT_LEASE_MS });
  return doWork();
}

export function mount(containerEl, ctx = {}) {
  const ac = new AbortController();
  const { signal } = ac;

  let disposed = false;
  let timerId = null;
  let wasLive = false;

  const root = document.createElement('div');
  root.className = 'w-live-status is-loading';
  root.dataset.widgetType = 'live-status';

  // Clean header row containing status pill, copyable room ID, and refresh button
  const headRow = document.createElement('div');
  headRow.className = 'live-status-head live-status-top';

  const pill = document.createElement('span');
  pill.className = 'live-status-pill btn-nowrap';

  const dot = document.createElement('span');
  dot.className = 'live-status-dot';
  dot.setAttribute('aria-hidden', 'true');

  const stateLabel = document.createElement('span');
  stateLabel.className = 'live-status-label';
  stateLabel.textContent = '检测中…';

  pill.append(dot, stateLabel);

  const headRight = document.createElement('div');
  headRight.className = 'live-status-head-right';

  const roomMeta = document.createElement('button');
  roomMeta.type = 'button';
  roomMeta.className = 'live-status-room live-status-room-btn hide-when-narrow tabular-nums btn-nowrap';
  roomMeta.textContent = `B站 · ${LIVE_ROOM_ID}`;
  roomMeta.setAttribute('aria-label', `点击复制 B 站直播间号 ${LIVE_ROOM_ID}`);
  roomMeta.title = `点击复制直播间号 ${LIVE_ROOM_ID}`;
  roomMeta.addEventListener(
    'click',
    async (e) => {
      e.preventDefault();
      e.stopPropagation();
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(LIVE_ROOM_ID);
          copied = true;
        }
      } catch {
        copied = false;
      }
      showToast(copied ? `已复制直播间号 ${LIVE_ROOM_ID} 📋` : `直播间号：${LIVE_ROOM_ID}`);
      announceStatus(`已复制直播间号 ${LIVE_ROOM_ID}`);
    },
    { signal }
  );

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'live-status-refresh';
  refreshBtn.setAttribute('aria-label', '手动刷新直播状态');
  refreshBtn.title = '刷新直播状态';
  refreshBtn.appendChild(createUseIcon('icon-refresh'));
  refreshBtn.addEventListener(
    'click',
    (e) => {
      e.preventDefault();
      e.stopPropagation();
      refresh({ force: true, manual: true });
    },
    { signal }
  );

  headRight.append(roomMeta, refreshBtn);
  headRow.append(pill, headRight);

  // Main clickable card body with Xiaosonglu avatar halo + title/meta
  const cardLink = document.createElement('a');
  cardLink.className = 'live-status-link live-status-main';
  cardLink.href = LIVE_ROOM_URL;
  cardLink.target = '_blank';
  cardLink.rel = 'noopener noreferrer';
  cardLink.setAttribute('aria-label', '前往小松绿 B 站直播间');

  const avatarWrap = document.createElement('span');
  avatarWrap.className = 'live-status-avatar-wrap is-offline';
  avatarWrap.setAttribute('aria-hidden', 'true');

  const avatarImg = document.createElement('img');
  avatarImg.className = 'live-status-avatar';
  avatarImg.src = 'assets/xiaosonglu-logo.png';
  avatarImg.alt = '';
  avatarImg.width = 44;
  avatarImg.height = 44;
  avatarImg.loading = 'lazy';
  avatarImg.decoding = 'async';

  const avatarRing = document.createElement('span');
  avatarRing.className = 'live-status-avatar-ring';
  avatarWrap.append(avatarImg, avatarRing);

  const bodyCol = document.createElement('div');
  bodyCol.className = 'live-status-body';

  const titleEl = document.createElement('p');
  titleEl.className = 'live-status-title';
  titleEl.textContent = '小松绿直播间';

  const subEl = document.createElement('p');
  subEl.className = 'live-status-sub hide-when-compact';
  subEl.textContent = '等待同步直播状态';

  bodyCol.append(titleEl, subEl);
  cardLink.append(avatarWrap, bodyCol);

  // Adaptive quick-action chips for larger spans (5x3 / 5x5 / 6x4)
  const quickLinks = document.createElement('div');
  quickLinks.className = 'live-status-quick-links';
  quickLinks.setAttribute('aria-label', '直播与周边快捷入口');

  const roomChip = document.createElement('a');
  roomChip.className = 'live-status-chip is-primary btn-nowrap';
  roomChip.href = LIVE_ROOM_URL;
  roomChip.target = '_blank';
  roomChip.rel = 'noopener noreferrer';
  roomChip.append(document.createTextNode('进入直播间'), createUseIcon('icon-external'));

  const weeklyChip = document.createElement('button');
  weeklyChip.type = 'button';
  weeklyChip.className = 'live-status-chip live-status-weekly-chip btn-nowrap';
  weeklyChip.append(createUseIcon('icon-gallery'), document.createTextNode('看本周周表'));
  weeklyChip.addEventListener(
    'click',
    async () => {
      try {
        const res = await fetch('data/weekly/manifest.json', { cache: 'no-cache', signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const manifest = await res.json();
        const firstImg = Array.isArray(manifest?.images) ? manifest.images[0] : null;
        const rawFile = firstImg?.file || 'current.jpg';
        const safeFile = /^[a-zA-Z0-9._-]+$/.test(rawFile) ? rawFile : 'current.jpg';
        const fp = manifest?.fingerprint ? `?v=${encodeURIComponent(manifest.fingerprint)}` : '';
        const src = `assets/weekly/${safeFile}${fp}`;
        const title = manifest?.title ? `本周周表 · ${manifest.title}` : '小松绿最新置顶周表';
        const dynUrl = manifest?.dynamicUrl
          ? sanitizeHttpUrl(normalizeProtocolRelativeUrl(manifest.dynamicUrl))
          : '';
        let subtitle = '';
        if (manifest?.updatedAt) {
          const parsed = new Date(manifest.updatedAt);
          if (!Number.isNaN(parsed.getTime())) {
            const p = getShanghaiParts(parsed);
            subtitle = `${p.month}月${p.day}日更新`;
          }
        }
        if (typeof ctx.openLightbox === 'function') {
          ctx.openLightbox({
            src,
            alt: title,
            title,
            subtitle,
            linkUrl: dynUrl,
            linkLabel: '前往 B 站查看置顶动态',
            downloadUrl: src,
          });
          return;
        }
        if (dynUrl) {
          window.open(dynUrl, '_blank', 'noopener,noreferrer');
          return;
        }
        showToast('请在组件抽屉中添加「本周周表」查看');
      } catch {
        showToast('周表清单暂不可用，请稍后重试');
      }
    },
    { signal }
  );

  const siteChip = document.createElement('a');
  siteChip.className = 'live-status-chip btn-nowrap';
  siteChip.href = MAIN_SITE_URL;
  siteChip.target = '_blank';
  siteChip.rel = 'noopener noreferrer';
  siteChip.append(document.createTextNode('歌单主站'), createUseIcon('icon-external'));

  quickLinks.append(roomChip, weeklyChip, siteChip);

  root.append(headRow, cardLink, quickLinks);
  containerEl.replaceChildren(root);

  function renderStatus(status) {
    if (!status) return;
    root.classList.remove('is-loading', 'is-live', 'is-offline', 'is-error');
    avatarWrap.classList.remove('is-live', 'is-offline');

    if (!status.ok) {
      root.classList.add('is-error');
      avatarWrap.classList.add('is-offline');
      stateLabel.textContent = '状态暂不可用';
      titleEl.textContent = '点击前往小松绿直播间';
      subEl.textContent = '稍后将自动重试';
      return;
    }

    if (status.live) {
      root.classList.add('is-live');
      avatarWrap.classList.add('is-live');
      stateLabel.textContent = '直播中';
      titleEl.textContent = status.title || '小松绿正在直播中！';
      const dur = formatStartedDuration(status.startedAt);
      const checked = formatCheckedAt(status.fetchedAt);
      subEl.textContent = [dur || '点此直达直播间', checked ? `同步于 ${checked}` : '']
        .filter(Boolean)
        .join(' · ');

      if (!wasLive) {
        wasLive = true;
        window.dispatchEvent(
          new CustomEvent('xsl-live-online', {
            detail: { title: status.title, startedAt: status.startedAt },
          })
        );
      }
    } else {
      if (wasLive) {
        wasLive = false;
        window.dispatchEvent(
          new CustomEvent('xsl-live-offline', {
            detail: { title: status.title || '', fetchedAt: status.fetchedAt },
          })
        );
      }
      root.classList.add('is-offline');
      avatarWrap.classList.add('is-offline');
      stateLabel.textContent = '未开播';
      titleEl.textContent = status.title ? `上次主题：${status.title}` : '暂未开播 · 静候林间相见';
      const checked = formatCheckedAt(status.fetchedAt);
      subEl.textContent = checked ? `更新于 ${checked} · 前往直播间` : '点击直达 B 站直播间';
    }
  }

  async function refresh({ force = false, manual = false } = {}) {
    if (disposed) return;
    const started = Date.now();
    if (manual) refreshBtn.classList.add('is-spinning');
    try {
      const res = await pollWithCrossTabDedup({ force });
      if (!disposed) renderStatus(res);
    } finally {
      if (manual && !disposed) {
        const remain = Math.max(0, 360 - (Date.now() - started));
        window.setTimeout(() => {
          if (!disposed) refreshBtn.classList.remove('is-spinning');
        }, remain);
      }
    }
  }

  function stopPolling() {
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
  }

  function startPolling() {
    stopPolling();
    if (document.visibilityState === 'hidden') return;
    timerId = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        refresh({ force: false });
      }
    }, POLL_INTERVAL_MS);
  }

  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') {
        stopPolling();
      } else {
        refresh({ force: false });
        startPolling();
      }
    },
    { signal }
  );

  // Sync instantly when sibling tab writes fresh cache
  window.addEventListener(
    'storage',
    (e) => {
      if (e.key === CACHE_KEY && !disposed) {
        const latest = readCache();
        if (latest) renderStatus(latest);
      }
    },
    { signal }
  );

  const initialCache = readCache();
  if (initialCache && initialCache.ok) {
    renderStatus(initialCache);
  }
  refresh({ force: false });
  startPolling();

  return {
    update() {
      // No state slice dependency; keeps running cleanly
    },
    destroy() {
      disposed = true;
      stopPolling();
      ac.abort();
      containerEl.replaceChildren();
    },
  };
}
