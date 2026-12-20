// 全站直播状态组件：读取代理接口，并同步更新所有 [data-live-status] 节点。
(() => {
  'use strict';

  const FALLBACK_ENDPOINT = 'https://viridis.love/api/live-status';
  const ENDPOINT = (typeof window !== 'undefined' && typeof window.XSL_LIVE_STATUS_ENDPOINT === 'string' && window.XSL_LIVE_STATUS_ENDPOINT.trim())
    ? window.XSL_LIVE_STATUS_ENDPOINT.trim()
    : (typeof location !== 'undefined' && location.protocol === 'file:' ? FALLBACK_ENDPOINT : '/api/live-status');
  const REFRESH_INTERVAL = 60 * 1000;
  let lastUpdatedAt = 0;
  let lastAttemptAt = 0;
  let requestSeq = 0;
  let inFlight = false;
  let lastValidTitle = '';

  function render(state, title) {
    const widgets = document.querySelectorAll('[data-live-status]');
    widgets.forEach(widget => {
      const label = widget.querySelector('[data-live-label]');
      const titleEl = widget.querySelector('[data-live-title]');
      const safeTitle = title || (state === 'live' ? '小松绿正在直播' : '暂时没有直播标题');

      widget.classList.remove('is-loading', 'is-live', 'is-offline', 'is-error');
      widget.classList.add(`is-${state}`);

      if (label) {
        label.textContent = state === 'live'
          ? '直播中'
          : state === 'offline'
            ? '未开播'
            : '状态暂不可用';
      }
      if (titleEl) {
        titleEl.textContent = safeTitle;
        titleEl.title = safeTitle;
      }
    });
  }

  async function refreshLiveStatus() {
    if (!document.querySelector('[data-live-status]')) return;
    if (document.hidden) return;
    if (inFlight) return;

    const seq = ++requestSeq;
    inFlight = true;
    lastAttemptAt = Date.now();
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 6000);
    try {
      const sep = ENDPOINT.includes('?') ? '&' : '?';
      const response = await fetch(`${ENDPOINT}${sep}t=${Math.floor(Date.now() / 30000)}`, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      if (!payload || payload.ok !== true || !payload.status || typeof payload.status.live !== 'boolean') {
        throw new Error('直播状态数据格式无效');
      }
      if (seq !== requestSeq) return;

      lastUpdatedAt = Date.now();
      const nextState = payload.status.live ? 'live' : 'offline';
      const nextTitle = payload.status.title || (nextState === 'live' ? '小松绿正在直播' : '暂时没有直播标题');
      lastValidTitle = nextTitle;
      render(nextState, nextTitle);
    } catch (error) {
      if (seq !== requestSeq) return;
      console.warn('[直播状态] 获取失败：', error);
      // 单次网络抖动保留上次有效直播标题，避免清空已有标题
      render('error', lastValidTitle || '稍后会自动重试');
    } finally {
      window.clearTimeout(timeout);
      if (seq === requestSeq) inFlight = false;
    }
  }

  function init() {
    if (!document.querySelector('[data-live-status]')) return;
    if (!document.hidden) refreshLiveStatus();
    window.setInterval(() => {
      if (!document.hidden) refreshLiveStatus();
    }, REFRESH_INTERVAL);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - Math.max(lastUpdatedAt, lastAttemptAt) > 45000) {
        refreshLiveStatus();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
