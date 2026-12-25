/**
 * 套系四：完整子站边缘 Dock (site-dock)
 * - 导出 mountSiteDock(containerEl, ctx) 挂载于独立视口边缘控制层（支持底部 / 左侧 / 自动隐藏）
 * - 全部子站链接强制使用绝对地址 https://viridis.love/... 与 https://viridis.website
 *   （绝不使用 ../ 或 /buttons/ 等相对路径，保障 workshop.viridis.love 与 viridis.love/workshop/ 双域零 404）
 * - 溢出 [popover="auto"] 菜单收录 /calc/（投喂计算器）、B 站直播间与 Dock 停靠偏好
 */

import {
  announceStatus,
  closePopoverAnimated,
  setupPopoverPositioning,
} from '#core/dialog-utils';
import { sanitizeHttpUrl } from '#core/url-safety';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const PRIMARY_DOCK_LINKS = Object.freeze([
  {
    id: 'songlist',
    label: '歌单',
    description: '小松绿完整直播歌单',
    url: 'https://viridis.love/',
    brandSymbol: 'brand-viridis',
  },
  {
    id: 'buttons',
    label: '按钮墙',
    description: '小松绿语音按钮墙',
    url: 'https://viridis.love/buttons/',
    brandSymbol: 'brand-music',
  },
  {
    id: 'memes',
    label: '烂梗库',
    description: '直播名场面与烂梗库',
    url: 'https://viridis.love/memes/',
    svgPath: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-6.6L8 20.6a.6.6 0 0 1-1-.45V17H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zm2 5a1 1 0 1 0 0 2h10a1 1 0 1 0 0-2H7zm0 4a1 1 0 1 0 0 2h6a1 1 0 1 0 0-2H7z',
  },
  {
    id: 'game24',
    label: '24点',
    description: '小松绿 24 点小游戏',
    url: 'https://viridis.love/24xsl/',
    svgPath: 'M6 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 2v14h10V5H6zm5 3.5l2.5 3.5L11 15.5 8.5 12 11 8.5z',
  },
  {
    id: 'djxsl',
    label: 'DJ小松绿',
    description: '小松绿音游打歌站',
    url: 'https://viridis.love/djxsl/',
    svgPath: 'M12 3a9 9 0 0 0-9 9v5a3 3 0 0 0 3 3h2v-7H5v-1a7 7 0 0 1 14 0v1h-3v7h2a3 3 0 0 0 3-3v-5a9 9 0 0 0-9-9zm-2.5 11h1.4v4.5H9.5V14zm1.8-2.5h1.4v7h-1.4v-7zm1.8 2h1.4v5h-1.4v-5z',
  },
  {
    id: 'specimen',
    label: '标本馆',
    description: '小松绿线上标本馆',
    url: 'https://viridis.website',
    brandSymbol: 'icon-gallery',
  },
]);

export const OVERFLOW_DOCK_LINKS = Object.freeze([
  {
    id: 'calc',
    label: '投喂计算器',
    description: '礼物与舰长投喂计算工具',
    url: 'https://viridis.love/calc/',
    svgPath: 'M6 3h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm1 3v3h10V6H7zm1 6a1 1 0 1 0 0 2h1a1 1 0 1 0 0-2H8zm4 0a1 1 0 1 0 0 2h1a1 1 0 1 0 0-2h-1zm4 0a1 1 0 1 0 0 2h1a1 1 0 1 0 0-2h-1zm-8 4a1 1 0 1 0 0 2h1a1 1 0 1 0 0-2H8zm4 0a1 1 0 1 0 0 2h5a1 1 0 1 0 0-2h-5z',
  },
  {
    id: 'live',
    label: 'B 站直播间',
    description: '直达 1727071052 直播间',
    url: 'https://live.bilibili.com/1727071052',
    brandSymbol: 'brand-bilibili',
  },
]);

function createSymbolSvg(symbolId) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon icon-svg dock-item-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

function createPathSvg(d) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon icon-svg dock-item-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', d);
  svg.appendChild(p);
  return svg;
}

function createLinkVisual(item) {
  const iconWrap = document.createElement('span');
  iconWrap.className = 'dock-item-icon';
  iconWrap.setAttribute('aria-hidden', 'true');
  if (item.brandSymbol) {
    iconWrap.appendChild(createSymbolSvg(item.brandSymbol));
  } else if (item.svgPath) {
    iconWrap.appendChild(createPathSvg(item.svgPath));
  } else {
    iconWrap.textContent = item.emoji || '✦';
  }
  return iconWrap;
}

export function mountSiteDock(containerEl, ctx = {}) {
  const uid = `dock-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let currentState = ctx.store?.getState?.() || {};

  // Ensure accessible landmark semantics whether containerEl is already <nav class="site-dock"> or a wrapper
  const isNavHost = containerEl.tagName === 'NAV';
  const navHost = isNavHost ? containerEl : document.createElement('nav');
  if (!isNavHost) {
    navHost.className = 'site-dock';
    navHost.setAttribute('aria-label', '小松绿生态子站');
  } else {
    navHost.classList.add('site-dock');
    if (!navHost.getAttribute('aria-label')) {
      navHost.setAttribute('aria-label', '小松绿生态子站');
    }
  }

  const fragment = document.createDocumentFragment();

  for (const item of PRIMARY_DOCK_LINKS) {
    const safeUrl = sanitizeHttpUrl(item.url);
    if (!safeUrl) continue;

    const a = document.createElement('a');
    a.className = 'dock-item site-dock-link';
    a.href = safeUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', `${item.label}（${item.description}）`);
    a.title = `${item.label} · ${item.description}`;
    a.dataset.tooltip = item.label;

    const labelSpan = document.createElement('span');
    labelSpan.className = 'dock-label site-dock-label';
    labelSpan.textContent = item.label;

    a.append(createLinkVisual(item), labelSpan);
    fragment.appendChild(a);
  }

  const divider = document.createElement('span');
  divider.className = 'dock-divider';
  divider.setAttribute('aria-hidden', 'true');
  fragment.appendChild(divider);

  // Overflow trigger + Popover (/calc/ + dock layout preferences)
  const overflowPopId = `${uid}-overflow`;

  const overflowBtn = document.createElement('button');
  overflowBtn.type = 'button';
  overflowBtn.className = 'dock-item site-dock-link site-dock-more-btn';
  overflowBtn.setAttribute('popovertarget', overflowPopId);
  overflowBtn.setAttribute('aria-expanded', 'false');
  overflowBtn.setAttribute('aria-label', '更多子站与停靠栏设置');
  overflowBtn.title = '更多子站与停靠栏设置';
  overflowBtn.dataset.tooltip = '更多';

  const moreIcon = document.createElement('span');
  moreIcon.className = 'dock-item-icon';
  moreIcon.setAttribute('aria-hidden', 'true');
  moreIcon.appendChild(createSymbolSvg('icon-more'));
  const moreLabel = document.createElement('span');
  moreLabel.className = 'dock-label site-dock-label';
  moreLabel.textContent = '更多';
  overflowBtn.append(moreIcon, moreLabel);
  fragment.appendChild(overflowBtn);

  const overflowPopover = document.createElement('div');
  overflowPopover.id = overflowPopId;
  overflowPopover.className = 'popover-panel site-dock-popover';
  overflowPopover.setAttribute('popover', 'auto');

  const popHeading = document.createElement('p');
  popHeading.className = 'popover-heading';
  popHeading.textContent = '更多小松绿子站';
  overflowPopover.appendChild(popHeading);

  const extraUl = document.createElement('ul');
  extraUl.className = 'site-dock-overflow-list';
  extraUl.setAttribute('role', 'list');

  for (const item of OVERFLOW_DOCK_LINKS) {
    const safeUrl = sanitizeHttpUrl(item.url);
    if (!safeUrl) continue;

    const li = document.createElement('li');
    const a = document.createElement('a');
    a.className = 'site-dock-overflow-link';
    a.href = safeUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';

    const txtWrap = document.createElement('span');
    txtWrap.className = 'site-dock-overflow-text';
    const titleEl = document.createElement('span');
    titleEl.className = 'site-dock-overflow-title';
    titleEl.textContent = item.label;
    const descEl = document.createElement('span');
    descEl.className = 'site-dock-overflow-desc';
    descEl.textContent = item.description;
    txtWrap.append(titleEl, descEl);

    a.append(createLinkVisual(item), txtWrap);
    a.addEventListener('click', () => closePopoverAnimated(overflowPopover), { signal });
    li.appendChild(a);
    extraUl.appendChild(li);
  }
  overflowPopover.appendChild(extraUl);

  // Dock position & auto-hide controls
  const dockCfgWrap = document.createElement('div');
  dockCfgWrap.className = 'site-dock-config';

  const posRow = document.createElement('div');
  posRow.className = 'site-dock-pos-switch';

  const posBottomBtn = document.createElement('button');
  posBottomBtn.type = 'button';
  posBottomBtn.className = 'site-dock-cfg-btn';
  posBottomBtn.textContent = '底部停靠';
  posBottomBtn.addEventListener(
    'click',
    () => {
      ctx.store?.updateSlice?.('appearance', (prev) => ({
        ...(prev || {}),
        dockPosition: 'bottom',
      }));
      announceStatus('导航停靠栏已切换至底部');
    },
    { signal }
  );

  const posLeftBtn = document.createElement('button');
  posLeftBtn.type = 'button';
  posLeftBtn.className = 'site-dock-cfg-btn';
  posLeftBtn.textContent = '左侧停靠';
  posLeftBtn.addEventListener(
    'click',
    () => {
      ctx.store?.updateSlice?.('appearance', (prev) => ({
        ...(prev || {}),
        dockPosition: 'left',
      }));
      announceStatus('导航停靠栏已切换至左侧');
    },
    { signal }
  );

  posRow.append(posBottomBtn, posLeftBtn);

  const autoHideLabel = document.createElement('label');
  autoHideLabel.className = 'site-dock-autohide-row';
  const autoHideCb = document.createElement('input');
  autoHideCb.type = 'checkbox';
  autoHideCb.addEventListener(
    'change',
    () => {
      ctx.store?.updateSlice?.('appearance', (prev) => ({
        ...(prev || {}),
        dockAutoHide: autoHideCb.checked,
      }));
      announceStatus(autoHideCb.checked ? '已开启停靠栏自动隐藏' : '已固定显示停靠栏');
    },
    { signal }
  );
  const autoHideText = document.createElement('span');
  autoHideText.textContent = '自动隐藏（贴近边缘显现）';
  autoHideLabel.append(autoHideCb, autoHideText);

  dockCfgWrap.append(posRow, autoHideLabel);
  overflowPopover.appendChild(dockCfgWrap);

  fragment.appendChild(overflowPopover);
  if (isNavHost) {
    containerEl.replaceChildren(fragment);
  } else {
    navHost.replaceChildren(fragment);
    containerEl.replaceChildren(navHost);
  }

  let cleanPos = null;
  let boundPlacement = '';

  function bindOverflowPlacement(pos) {
    const nextPlacement = pos === 'left' ? 'right-end' : 'top-end';
    overflowPopover.dataset.dockSide = pos;
    overflowPopover.dataset.placement = nextPlacement;
    if (nextPlacement === boundPlacement && cleanPos) return;
    cleanPos?.();
    cleanPos = setupPopoverPositioning(overflowBtn, overflowPopover, { placement: nextPlacement });
    boundPlacement = nextPlacement;
  }

  overflowPopover.addEventListener(
    'toggle',
    (e) => {
      overflowBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
    },
    { signal }
  );

  function applyDockAppearance(state) {
    const app = state?.appearance || {};
    const pos = app.dockPosition === 'left' ? 'left' : 'bottom';
    const autoHide = Boolean(app.dockAutoHide);

    navHost.dataset.position = pos;
    navHost.dataset.autohide = String(autoHide);
    navHost.classList.toggle('is-left', pos === 'left');
    navHost.classList.toggle('is-bottom', pos === 'bottom');
    navHost.classList.toggle('is-auto-hide', autoHide);

    if (pos === 'left') {
      document.documentElement.setAttribute('data-dock-position', 'left');
    } else {
      document.documentElement.removeAttribute('data-dock-position');
    }
    if (autoHide) {
      document.documentElement.setAttribute('data-dock-autohide', 'true');
    } else {
      document.documentElement.removeAttribute('data-dock-autohide');
    }

    bindOverflowPlacement(pos);

    posBottomBtn.classList.toggle('is-active', pos === 'bottom');
    posBottomBtn.setAttribute('aria-pressed', String(pos === 'bottom'));
    posLeftBtn.classList.toggle('is-active', pos === 'left');
    posLeftBtn.setAttribute('aria-pressed', String(pos === 'left'));
    autoHideCb.checked = autoHide;
  }

  function update(nextState) {
    if (nextState) currentState = nextState;
    applyDockAppearance(currentState);
  }

  update(currentState);

  return {
    update,
    destroy() {
      ac.abort();
      cleanPos?.();
      cleanPos = null;
      containerEl.replaceChildren();
    },
  };
}

export const mount = mountSiteDock;
