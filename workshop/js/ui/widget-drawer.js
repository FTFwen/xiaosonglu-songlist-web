/**
 * workshop/js/ui/widget-drawer.js
 * UI Overlay Controller: 组件抽屉、外观滑块与备份恢复面板
 * - 原生 <dialog closedby="any"> + ARIA tablist/tab/tabpanel (3 页签)
 *   (a) 5 套系 21 组件目录（查找首个 24x12 空位直接添加或进入编辑模式）
 *   (b) 6 组护栏外观滑块（glassBlur 6..18, cardOpacity 48..92%, cardRadius 12..28,
 *       gridGap 8..20, lightIntensity 0..100%, wallpaperDim 0..45%）+ Dock 停靠/自动隐藏 + 重置外观 / 恢复默认布局
 *   (c) JSON v1/v2 备份导出与导入
 */

import { store as defaultStore } from '#core/store';
import { getShanghaiDateKey } from '#core/lunar-solar';
import { WIDGET_SUITES, WIDGET_REGISTRY, getWidgetsBySuite } from '#widgets/registry';
import {
  setupDialogEnhancements,
  closeDialogAnimated,
  isImeComposing,
  safeViewTransition,
  showToast,
  announceStatus,
} from '#core/dialog-utils';
import { getPinyinInitials } from '#ui/command-palette';

const GRID_COLS = 24;
const GRID_ROWS = 12;

const TABS = [
  { id: 'catalog', label: '组件目录' },
  { id: 'appearance', label: '外观与 Dock' },
  { id: 'backup', label: '备份与恢复' },
];

const APPEARANCE_SLIDERS = [
  {
    key: 'glassBlur',
    label: '玻璃模糊度',
    min: 6,
    max: 18,
    step: 1,
    toUi: (v) => Math.round(v),
    fromUi: (v) => Number(v),
    format: (v) => `${Math.round(v)} px`,
    cssVar: '--glass-blur',
    toCss: (v) => `${Math.round(v)}px`,
  },
  {
    key: 'cardOpacity',
    label: '卡片不透明度',
    min: 48,
    max: 92,
    step: 1,
    toUi: (v) => Math.round(v * 100),
    fromUi: (v) => Math.round(Number(v)) / 100,
    format: (v) => `${Math.round(v)}%`,
    cssVar: '--card-opacity',
    toCss: (v) => String(Math.round(v) / 100),
  },
  {
    key: 'cardRadius',
    label: '卡片圆角',
    min: 12,
    max: 28,
    step: 1,
    toUi: (v) => Math.round(v),
    fromUi: (v) => Number(v),
    format: (v) => `${Math.round(v)} px`,
    cssVar: '--card-radius',
    toCss: (v) => `${Math.round(v)}px`,
  },
  {
    key: 'gridGap',
    label: '网格间距',
    min: 8,
    max: 20,
    step: 1,
    toUi: (v) => Math.round(v),
    fromUi: (v) => Number(v),
    format: (v) => `${Math.round(v)} px`,
    cssVar: '--grid-gap',
    toCss: (v) => `${Math.round(v)}px`,
  },
  {
    key: 'lightIntensity',
    label: '天光粒子强度',
    min: 0,
    max: 100,
    step: 5,
    toUi: (v) => Math.round(v * 100),
    fromUi: (v) => Math.round(Number(v)) / 100,
    format: (v) => `${Math.round(v)}%`,
    cssVar: '--light-intensity',
    toCss: (v) => String(Math.round(v) / 100),
  },
  {
    key: 'wallpaperDim',
    label: '壁纸柔和压暗',
    min: 0,
    max: 45,
    step: 1,
    toUi: (v) => Math.round(v * 100),
    fromUi: (v) => Math.round(Number(v)) / 100,
    format: (v) => `${Math.round(v)}%`,
    cssVar: '--wallpaper-dim',
    toCss: (v) => String(Math.round(v) / 100),
  },
];

let addSeq = 0;
function makeWidgetId(type) {
  addSeq += 1;
  return `w-${type}-${Date.now().toString(36)}-${addSeq.toString(36)}`;
}

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

/**
 * Find the first open non-overlapping 24x12 slot for the requested widget span.
 * Falls back to smaller supportedSpans if defaultSpan cannot fit cleanly.
 */
function findFirstOpenSlot(widgets, meta) {
  const candidates = [];
  if (meta.defaultSpan) {
    candidates.push([meta.defaultSpan[0], meta.defaultSpan[1]]);
  }
  if (Array.isArray(meta.supportedSpans)) {
    for (const sp of meta.supportedSpans) {
      const w = sp[0];
      const h = sp[1];
      if (!candidates.some((c) => c[0] === w && c[1] === h)) {
        candidates.push([w, h]);
      }
    }
  }

  for (const [w, h] of candidates) {
    for (let y = 1; y <= GRID_ROWS - h + 1; y += 1) {
      for (let x = 1; x <= GRID_COLS - w + 1; x += 1) {
        const rect = { x, y, w, h };
        const collides = widgets.some((other) => rectsOverlap(rect, other));
        if (!collides) {
          return rect;
        }
      }
    }
  }
  return null;
}

function countPlacedType(widgets, type) {
  let count = 0;
  for (const w of widgets || []) {
    if (w.type === type) count += 1;
    if (w.type === 'smart-stack' && Array.isArray(w.children)) {
      for (const ch of w.children) {
        if (ch.type === type) count += 1;
      }
    }
  }
  return count;
}

function findPlacedInstances(widgets, type) {
  const hits = [];
  for (const w of widgets || []) {
    if (w.type === type) {
      hits.push({ widgetId: w.id, containerId: w.id, inStack: false, stackChildIdx: -1 });
    } else if (w.type === 'smart-stack' && Array.isArray(w.children)) {
      w.children.forEach((ch, idx) => {
        if (ch.type === type) {
          hits.push({ widgetId: ch.id, containerId: w.id, inStack: true, stackChildIdx: idx });
        }
      });
    }
  }
  return hits;
}

function matchesWidgetSearch(meta, suiteName, qLower, qCompact) {
  if (!qLower) return true;
  const hay = `${meta.name || ''} ${meta.title || ''} ${meta.description || ''} ${meta.type || ''} ${suiteName || ''}`.toLowerCase();
  if (hay.includes(qLower)) return true;
  if (qCompact) {
    const py = `${getPinyinInitials(meta.name || '')} ${getPinyinInitials(meta.description || '')} ${getPinyinInitials(suiteName || '')}`;
    if (py.includes(qCompact)) return true;
  }
  return false;
}

export function createWidgetDrawer(opts = {}) {
  const store = opts.store || defaultStore;
  let callbacks = { ...opts };
  let dialogEl = null;
  let activeTab = 'catalog';
  let tabButtons = new Map();
  let tabPanels = new Map();
  let cleanupDialog = null;
  let unsubStore = null;
  let sliderRefs = new Map();
  let dockPosRadios = new Map();
  let dockAutoHideCb = null;
  let backupStatusEl = null;
  let catalogSearchInput = null;
  let catalogListHost = null;
  let catalogQuery = '';
  let locateHighlightTimer = null;

  function ensureDialogDom() {
    if (dialogEl && dialogEl.isConnected) return dialogEl;

    dialogEl = document.getElementById('widgetDrawerDialog');
    if (!dialogEl) {
      dialogEl = document.createElement('dialog');
      dialogEl.id = 'widgetDrawerDialog';
      document.body.append(dialogEl);
    }

    dialogEl.setAttribute('closedby', 'any');
    dialogEl.classList.add('workshop-dialog', 'widget-drawer-dialog');
    dialogEl.setAttribute('aria-labelledby', 'widgetDrawerTitle');
    dialogEl.replaceChildren();

    const shell = document.createElement('div');
    shell.className = 'drawer-shell';

    // Header
    const header = document.createElement('header');
    header.className = 'dialog-header drawer-header';

    const titleEl = document.createElement('h2');
    titleEl.id = 'widgetDrawerTitle';
    titleEl.className = 'dialog-title drawer-title';
    titleEl.textContent = '桌面定制与组件库';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dialog-close-btn';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭定制抽屉');
    closeBtn.addEventListener('click', () => close());

    header.append(titleEl, closeBtn);

    // Tablist
    const tablist = document.createElement('div');
    tablist.className = 'drawer-tabs drawer-tablist';
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', '桌面定制分区');

    tabButtons = new Map();
    tabPanels = new Map();

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'dialog-body drawer-body grid-widget-scroll';

    TABS.forEach((tab, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `drawer-tab-${tab.id}`;
      btn.className = 'drawer-tab-btn';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-controls', `drawer-panel-${tab.id}`);
      btn.setAttribute('aria-selected', tab.id === activeTab ? 'true' : 'false');
      btn.tabIndex = tab.id === activeTab ? 0 : -1;
      btn.textContent = tab.label;

      btn.addEventListener('click', () => selectTab(tab.id));
      btn.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          let nextIdx = idx;
          if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
          else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
          else if (e.key === 'Home') nextIdx = 0;
          else if (e.key === 'End') nextIdx = TABS.length - 1;
          const nextTab = TABS[nextIdx].id;
          selectTab(nextTab);
          tabButtons.get(nextTab)?.focus();
        }
      });

      const panel = document.createElement('section');
      panel.id = `drawer-panel-${tab.id}`;
      panel.className = `drawer-tabpanel drawer-panel-${tab.id}`;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', btn.id);
      panel.hidden = tab.id !== activeTab;

      tabButtons.set(tab.id, btn);
      tabPanels.set(tab.id, panel);
      tablist.append(btn);
      bodyWrap.append(panel);
    });

    shell.append(header, tablist, bodyWrap);
    dialogEl.append(shell);

    buildCatalogPanel(tabPanels.get('catalog'));
    buildAppearancePanel(tabPanels.get('appearance'));
    buildBackupPanel(tabPanels.get('backup'));

    cleanupDialog = setupDialogEnhancements(dialogEl);

    if (!unsubStore) {
      unsubStore = store.subscribe(() => {
        if (dialogEl && dialogEl.open) {
          refreshActiveContent();
        }
      });
    }

    return dialogEl;
  }

  function buildCatalogPanel(panel) {
    if (!panel) return;
    panel.replaceChildren();

    const searchWrap = document.createElement('div');
    searchWrap.className = 'drawer-search-wrap';

    const searchId = 'drawerCatalogSearch';
    const searchLabel = document.createElement('label');
    searchLabel.htmlFor = searchId;
    searchLabel.className = 'visually-hidden';
    searchLabel.textContent = '搜索全部 21 个组件';

    catalogSearchInput = document.createElement('input');
    catalogSearchInput.id = searchId;
    catalogSearchInput.type = 'search';
    catalogSearchInput.className = 'drawer-search-input';
    catalogSearchInput.placeholder = '搜索全部 21 个组件（名称 / 简介 / 拼音）…';
    catalogSearchInput.autocomplete = 'off';
    catalogSearchInput.spellcheck = false;
    catalogSearchInput.value = catalogQuery;

    catalogSearchInput.addEventListener('input', () => {
      catalogQuery = catalogSearchInput.value;
      renderCatalogPanel();
    });
    catalogSearchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (isImeComposing(e)) return;
        e.preventDefault();
      } else if (e.key === 'Escape' && catalogSearchInput.value) {
        e.preventDefault();
        e.stopPropagation();
        catalogSearchInput.value = '';
        catalogQuery = '';
        renderCatalogPanel();
      }
    });

    searchWrap.append(searchLabel, catalogSearchInput);

    catalogListHost = document.createElement('div');
    catalogListHost.className = 'drawer-catalog-list-host';

    panel.append(searchWrap, catalogListHost);
  }

  function selectTab(tabId) {
    if (!tabButtons.has(tabId)) return;
    activeTab = tabId;
    for (const [id, btn] of tabButtons) {
      const selected = id === activeTab;
      btn.setAttribute('aria-selected', selected ? 'true' : 'false');
      btn.tabIndex = selected ? 0 : -1;
      btn.classList.toggle('is-active', selected);
    }
    for (const [id, panel] of tabPanels) {
      panel.hidden = id !== activeTab;
    }
    refreshActiveContent();
  }

  function locateWidgetOnCanvas(meta) {
    const state = store.getState();
    const placedWidgets = Array.isArray(state?.layout?.widgets) ? state.layout.widgets : [];
    const hits = findPlacedInstances(placedWidgets, meta.type);
    const target = hits[0];
    if (!target) {
      showToast(`桌面上暂未放置「${meta.name}」`);
      return;
    }

    // If inside a smart-stack, ensure the target child tab is visible
    if (target.inStack) {
      const nextWidgets = structuredClone(placedWidgets);
      const stack = nextWidgets.find((w) => w.id === target.containerId && w.type === 'smart-stack');
      if (stack) {
        stack.viewPrefs = { ...(stack.viewPrefs || {}), activeIndex: target.stackChildIdx };
        store.commitLayout(nextWidgets, { recordUndo: false });
      }
    }

    close();

    requestAnimationFrame(() => {
      const safeId =
        typeof window !== 'undefined' && window.CSS && typeof window.CSS.escape === 'function'
          ? window.CSS.escape(target.containerId)
          : target.containerId;
      const safeType =
        typeof window !== 'undefined' && window.CSS && typeof window.CSS.escape === 'function'
          ? window.CSS.escape(meta.type)
          : meta.type;
      const node =
        document.querySelector(`.grid-widget[data-widget-id="${safeId}"]`) ||
        document.querySelector(`.grid-widget[data-widget-type="${safeType}"]`);
      if (!node) return;

      node.scrollIntoView?.({ behavior: 'smooth', block: 'center', inline: 'center' });
      document.querySelectorAll('.grid-widget.is-located').forEach((el) => el.classList.remove('is-located'));
      void node.offsetWidth;
      node.classList.add('is-located');

      if (locateHighlightTimer !== null) window.clearTimeout(locateHighlightTimer);
      locateHighlightTimer = window.setTimeout(() => {
        locateHighlightTimer = null;
        node.classList.remove('is-located');
      }, 1600);
    });

    showToast(`已定位「${meta.name}」`);
    announceStatus(`已在桌面定位组件 ${meta.name}`);
  }

  function removeWidgetFromCanvas(meta) {
    const state = store.getState();
    const currentWidgets = Array.isArray(state?.layout?.widgets) ? state.layout.widgets : [];
    const nextWidgets = structuredClone(currentWidgets);

    let removed = false;
    // Prefer removing a top-level widget of this type (most recent first)
    for (let i = nextWidgets.length - 1; i >= 0; i -= 1) {
      if (nextWidgets[i].type === meta.type) {
        nextWidgets.splice(i, 1);
        removed = true;
        break;
      }
    }

    // Fallback: remove from inside a smart-stack (unwrapping if only 1 child remains)
    if (!removed) {
      for (let i = nextWidgets.length - 1; i >= 0; i -= 1) {
        const w = nextWidgets[i];
        if (w.type === 'smart-stack' && Array.isArray(w.children)) {
          const chIdx = w.children.findIndex((c) => c.type === meta.type);
          if (chIdx !== -1) {
            w.children.splice(chIdx, 1);
            if (w.children.length === 1) {
              const lone = w.children[0];
              nextWidgets[i] = {
                ...lone,
                x: w.x,
                y: w.y,
                w: w.w,
                h: w.h,
                viewPrefs: { ...(lone.viewPrefs || {}) },
              };
            } else if (w.children.length === 0) {
              nextWidgets.splice(i, 1);
            } else {
              const curActive = Number(w.viewPrefs?.activeIndex) || 0;
              w.viewPrefs = {
                ...(w.viewPrefs || {}),
                activeIndex: Math.min(curActive, w.children.length - 1),
              };
            }
            removed = true;
            break;
          }
        }
      }
    }

    if (!removed) return;

    store.commitLayout(nextWidgets, { recordUndo: true });
    showToast(`已从桌面移除「${meta.name}」`, {
      actionLabel: '撤销',
      onAction: () => store.undo(),
    });
    announceStatus(`已从桌面移除组件 ${meta.name}`);
    renderCatalogPanel();
  }

  function renderCatalogPanel() {
    const host = catalogListHost || tabPanels.get('catalog');
    if (!host) return;
    const state = store.getState();
    const placedWidgets = state?.layout?.widgets || [];
    const qTrim = String(catalogQuery || '').trim();
    const qLower = qTrim.toLowerCase();
    const qCompact = qLower.replace(/\s+/g, '');

    const frag = document.createDocumentFragment();
    let totalShown = 0;

    const suitesToRender = [...WIDGET_SUITES];
    if (qLower && WIDGET_REGISTRY['smart-stack']) {
      suitesToRender.push({
        id: 'meta',
        name: '智能容器',
        icon: '⧉',
        description: '拖拽同尺寸组件重叠自动合成的智能叠放容器',
      });
    }

    for (const suite of suitesToRender) {
      const suiteWidgets = getWidgetsBySuite(suite.id).filter((meta) =>
        matchesWidgetSearch(meta, suite.name, qLower, qCompact)
      );
      if (suiteWidgets.length === 0) continue;
      totalShown += suiteWidgets.length;

      const section = document.createElement('div');
      section.className = 'drawer-suite-section';

      const heading = document.createElement('h3');
      heading.className = 'drawer-suite-heading';
      heading.textContent = `${suite.icon} ${suite.name}`;

      const desc = document.createElement('p');
      desc.className = 'drawer-suite-desc';
      desc.textContent = suite.description;

      const grid = document.createElement('ul');
      grid.className = 'drawer-widget-list drawer-catalog-grid';
      grid.setAttribute('role', 'list');

      for (const meta of suiteWidgets) {
        const li = document.createElement('li');
        li.className = 'drawer-widget-card';

        const topRow = document.createElement('div');
        topRow.className = 'drawer-widget-card-top';

        const iconSpan = document.createElement('span');
        iconSpan.className = 'drawer-widget-icon';
        iconSpan.setAttribute('aria-hidden', 'true');
        iconSpan.textContent = meta.icon || '✦';

        const info = document.createElement('div');
        info.className = 'drawer-widget-info';

        const nameEl = document.createElement('h4');
        nameEl.className = 'drawer-widget-name';
        nameEl.textContent = meta.name;

        const subEl = document.createElement('p');
        subEl.className = 'drawer-widget-desc';
        subEl.textContent = meta.description;

        info.append(nameEl, subEl);
        topRow.append(iconSpan, info);

        const bottomRow = document.createElement('div');
        bottomRow.className = 'drawer-widget-card-bottom';

        const placedCount = countPlacedType(placedWidgets, meta.type);

        const spanBadge = document.createElement('span');
        spanBadge.className = 'drawer-widget-spans';
        if (meta.kind === 'overlay') {
          spanBadge.textContent = `热键 ${meta.hotkey || 'Ctrl+K'}`;
        } else if (meta.kind === 'dock') {
          spanBadge.textContent = '边缘专属停靠';
        } else if (meta.defaultSpan) {
          spanBadge.textContent =
            placedCount > 0
              ? `已在桌面 (${placedCount}) · ${meta.defaultSpan[0]}×${meta.defaultSpan[1]}`
              : `默认 ${meta.defaultSpan[0]}×${meta.defaultSpan[1]}`;
        }

        const actionsWrap = document.createElement('div');
        actionsWrap.className = 'drawer-widget-actions';

        if (meta.type === 'command-palette') {
          const actionBtn = document.createElement('button');
          actionBtn.type = 'button';
          actionBtn.className = 'drawer-widget-action-btn btn-secondary btn-nowrap';
          actionBtn.textContent = '立即唤起';
          actionBtn.addEventListener('click', () => {
            close();
            callbacks.onOpenCommandPalette?.();
          });
          actionsWrap.append(actionBtn);
        } else if (meta.type === 'site-dock') {
          const actionBtn = document.createElement('button');
          actionBtn.type = 'button';
          actionBtn.className = 'drawer-widget-action-btn btn-secondary btn-nowrap';
          actionBtn.textContent = '调整 Dock';
          actionBtn.addEventListener('click', () => selectTab('appearance'));
          actionsWrap.append(actionBtn);
        } else if (!meta.addable) {
          const actionBtn = document.createElement('button');
          actionBtn.type = 'button';
          actionBtn.className = 'drawer-widget-action-btn btn-secondary btn-nowrap';
          actionBtn.textContent = '内置容器';
          actionBtn.disabled = true;
          actionsWrap.append(actionBtn);
        } else if (placedCount > 0) {
          const locateBtn = document.createElement('button');
          locateBtn.type = 'button';
          locateBtn.className = 'drawer-widget-action-btn drawer-widget-locate-btn btn-secondary btn-nowrap';
          locateBtn.textContent = '定位';
          locateBtn.setAttribute('aria-label', `在桌面定位 ${meta.name}`);
          locateBtn.addEventListener('click', () => locateWidgetOnCanvas(meta));

          const removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'drawer-widget-action-btn drawer-widget-remove-btn btn-secondary btn-nowrap';
          removeBtn.textContent = '移除';
          removeBtn.setAttribute('aria-label', `从桌面移除 ${meta.name}`);
          removeBtn.addEventListener('click', () => removeWidgetFromCanvas(meta));

          actionsWrap.append(locateBtn, removeBtn);

          if (!meta.singleton) {
            const addMoreBtn = document.createElement('button');
            addMoreBtn.type = 'button';
            addMoreBtn.className = 'drawer-widget-action-btn btn-primary is-primary btn-nowrap';
            addMoreBtn.textContent = '+ 再添';
            addMoreBtn.title = `再添加一张「${meta.name}」`;
            addMoreBtn.setAttribute('aria-label', `再添加一张 ${meta.name}`);
            addMoreBtn.addEventListener('click', () => handleAddWidget(meta));
            actionsWrap.append(addMoreBtn);
          }
        } else {
          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'drawer-widget-action-btn btn-primary is-primary btn-nowrap';
          addBtn.textContent = '+ 添加到桌面';
          addBtn.addEventListener('click', () => handleAddWidget(meta));
          actionsWrap.append(addBtn);
        }

        bottomRow.append(spanBadge, actionsWrap);
        li.append(topRow, bottomRow);
        grid.append(li);
      }

      section.append(heading, desc, grid);
      frag.append(section);
    }

    if (totalShown === 0) {
      const emptyEl = document.createElement('p');
      emptyEl.className = 'drawer-catalog-empty';
      emptyEl.textContent = `未找到包含「${qTrim}」的组件，试试输入时钟、天气、待办、电台等关键词`;
      frag.append(emptyEl);
    }

    host.replaceChildren(frag);
  }

  function handleAddWidget(meta) {
    const state = store.getState();
    const currentWidgets = Array.isArray(state?.layout?.widgets) ? state.layout.widgets : [];
    const slot = findFirstOpenSlot(currentWidgets, meta);

    if (!slot) {
      close();
      callbacks.onEnterEditMode?.();
      showToast('当前桌面空间已满，已进入编辑模式，可腾出空位或叠放整理 🌿');
      return;
    }

    const newWidget = {
      id: makeWidgetId(meta.type),
      type: meta.type,
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
      viewPrefs: { ...(meta.defaultViewPrefs || {}) },
    };

    store.commitLayout([...currentWidgets, newWidget], { recordUndo: true });
    showToast(`已添加「${meta.name}」到桌面 ✨`, {
      actionLabel: '撤销',
      onAction: () => store.undo(),
    });
    announceStatus(`已添加组件 ${meta.name} 到桌面第 ${slot.y} 行第 ${slot.x} 列`);
    renderCatalogPanel();
  }

  function buildAppearancePanel(panel) {
    if (!panel) return;
    panel.replaceChildren();
    sliderRefs = new Map();
    dockPosRadios = new Map();

    const slidersGroup = document.createElement('div');
    slidersGroup.className = 'drawer-sliders-group';

    for (const def of APPEARANCE_SLIDERS) {
      const row = document.createElement('div');
      row.className = 'drawer-slider-row appearance-slider-row';

      const inputId = `appearance-slider-${def.key}`;
      const label = document.createElement('label');
      label.htmlFor = inputId;
      label.className = 'drawer-slider-label';
      label.textContent = def.label;

      const input = document.createElement('input');
      input.type = 'range';
      input.id = inputId;
      input.className = 'drawer-slider-input';
      input.min = String(def.min);
      input.max = String(def.max);
      input.step = String(def.step);

      const readout = document.createElement('output');
      readout.className = 'drawer-slider-value appearance-slider-val tabular-nums';
      readout.htmlFor = inputId;

      input.addEventListener('input', () => {
        const uiVal = Number(input.value);
        readout.textContent = def.format(uiVal);
        document.documentElement.style.setProperty(def.cssVar, def.toCss(uiVal));
        const storeVal = def.fromUi(uiVal);
        store.updateSlice(
          'appearance',
          (prev) => ({
            ...(prev || {}),
            [def.key]: storeVal,
          }),
          { debounceMs: 120 }
        );
      });

      row.append(label, input, readout);
      slidersGroup.append(row);
      sliderRefs.set(def.key, { def, input, readout });
    }

    // Dock settings
    const dockSection = document.createElement('fieldset');
    dockSection.className = 'drawer-dock-fieldset';

    const legend = document.createElement('legend');
    legend.className = 'drawer-fieldset-legend';
    legend.textContent = '边缘子站 Dock';

    const posRow = document.createElement('div');
    posRow.className = 'drawer-dock-pos-row';

    for (const opt of [
      { value: 'bottom', label: '底部居中停靠' },
      { value: 'left', label: '左侧垂直停靠' },
    ]) {
      const lbl = document.createElement('label');
      lbl.className = 'drawer-radio-pill';
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'dockPosition';
      radio.value = opt.value;
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        if (opt.value === 'left') {
          document.documentElement.setAttribute('data-dock-position', 'left');
        } else {
          document.documentElement.removeAttribute('data-dock-position');
        }
        store.updateSlice('appearance', (prev) => ({
          ...(prev || {}),
          dockPosition: opt.value,
        }));
      });
      const text = document.createElement('span');
      text.textContent = opt.label;
      lbl.append(radio, text);
      dockPosRadios.set(opt.value, radio);
      posRow.append(lbl);
    }

    const autoHideId = 'drawer-dock-autohide';
    const autoHideLabel = document.createElement('label');
    autoHideLabel.htmlFor = autoHideId;
    autoHideLabel.className = 'drawer-checkbox-row';

    dockAutoHideCb = document.createElement('input');
    dockAutoHideCb.type = 'checkbox';
    dockAutoHideCb.id = autoHideId;
    dockAutoHideCb.addEventListener('change', () => {
      const checked = dockAutoHideCb.checked;
      if (checked) {
        document.documentElement.setAttribute('data-dock-autohide', 'true');
      } else {
        document.documentElement.removeAttribute('data-dock-autohide');
      }
      store.updateSlice('appearance', (prev) => ({
        ...(prev || {}),
        dockAutoHide: checked,
      }));
    });

    const autoHideText = document.createElement('span');
    autoHideText.textContent = '自动隐藏边缘 Dock（悬停或聚焦时滑出，释放更多画布）';
    autoHideLabel.append(dockAutoHideCb, autoHideText);

    dockSection.append(legend, posRow, autoHideLabel);

    // Reset appearance & default layout buttons
    const footerRow = document.createElement('div');
    footerRow.className = 'drawer-appearance-footer';

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'drawer-reset-btn btn-secondary';
    resetBtn.textContent = '重置默认外观';
    resetBtn.addEventListener('click', () => {
      store.resetAppearance();
      syncAppearanceValues();
      showToast('已恢复默认清透外观 🌿');
      announceStatus('已重置所有外观参数为默认值');
    });

    const resetLayoutBtn = document.createElement('button');
    resetLayoutBtn.type = 'button';
    resetLayoutBtn.className = 'drawer-reset-btn btn-secondary';
    resetLayoutBtn.textContent = '恢复默认布局';
    resetLayoutBtn.title = '恢复「晴空浮岛」默认桌面布局（保留全部个人数据，支持撤销）';
    resetLayoutBtn.addEventListener('click', () => {
      if (typeof callbacks.onResetLayout === 'function') {
        callbacks.onResetLayout();
      } else if (typeof callbacks.onApplyPreset === 'function') {
        callbacks.onApplyPreset('clear-sky');
      } else {
        safeViewTransition(() => {
          store.resetToDefaultLayout({ recordUndo: true });
        });
        showToast('已恢复默认布局「晴空浮岛」✨', {
          actionLabel: '撤销',
          onAction: () => store.undo(),
        });
        announceStatus('已恢复默认桌面布局 晴空浮岛');
      }
    });

    footerRow.append(resetBtn, resetLayoutBtn);
    panel.append(slidersGroup, dockSection, footerRow);
  }

  function syncAppearanceValues() {
    const app = store.getState()?.appearance || {};
    for (const [key, ref] of sliderRefs) {
      const rawVal = app[key];
      if (typeof rawVal !== 'number') continue;
      const uiVal = ref.def.toUi(rawVal);
      if (document.activeElement !== ref.input) {
        ref.input.value = String(uiVal);
      }
      ref.readout.textContent = ref.def.format(uiVal);
    }
    const pos = app.dockPosition === 'left' ? 'left' : 'bottom';
    for (const [val, radio] of dockPosRadios) {
      radio.checked = val === pos;
    }
    if (dockAutoHideCb) {
      dockAutoHideCb.checked = Boolean(app.dockAutoHide);
    }
  }

  function buildBackupPanel(panel) {
    if (!panel) return;
    panel.replaceChildren();

    const intro = document.createElement('p');
    intro.className = 'drawer-backup-intro';
    intro.textContent =
      '纯本地优先存储：你可以随时将书签、待办、便签、倒数日、桌面布局与外观配置导出为便携 JSON 文件，导入时同时兼容新版 v2 与旧版 v1 备份。';

    const actions = document.createElement('div');
    actions.className = 'drawer-backup-actions';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'drawer-backup-btn btn-primary is-primary';
    exportBtn.textContent = '导出 JSON 备份';
    exportBtn.addEventListener('click', () => {
      try {
        const jsonText = store.exportBackupJson();
        const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const dateKey = getShanghaiDateKey(new Date());
        a.href = url;
        a.download = `xiaosonglu-workshop-backup-${dateKey}.json`;
        document.body.append(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (backupStatusEl) backupStatusEl.textContent = `已导出备份文件（${dateKey}）`;
        showToast('备份 JSON 已开始下载 ✨');
      } catch (err) {
        showToast('导出备份失败');
        if (backupStatusEl) backupStatusEl.textContent = `导出失败：${err?.message || '未知错误'}`;
      }
    });

    const fileInputId = 'drawer-backup-file-input';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.id = fileInputId;
    fileInput.accept = '.json,application/json';
    fileInput.className = 'visually-hidden';

    const importLabelBtn = document.createElement('label');
    importLabelBtn.htmlFor = fileInputId;
    importLabelBtn.className = 'drawer-backup-btn btn-secondary';
    importLabelBtn.textContent = '导入 JSON 备份 (v1 / v2)';

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (!file) return;
      if (file.size > 4 * 1024 * 1024) {
        showToast('备份文件超过 4 MB 限制');
        return;
      }
      try {
        const text = await file.text();
        const res = store.importBackupJson(text);
        if (!res || !res.ok) {
          const reason = res?.error || '备份文件格式无效';
          showToast(`导入失败：${reason}`);
          if (backupStatusEl) backupStatusEl.textContent = `导入失败：${reason}`;
          return;
        }
        const verTag = res.sourceVersion === 1 ? 'v1 旧版备份（已自动迁移）' : 'v2 备份';
        const warnMsg =
          Array.isArray(res.warnings) && res.warnings.length > 0
            ? `（已安全清洗 ${res.warnings.length} 项异常字段）`
            : '';
        const msg = `成功导入 ${verTag}${warnMsg}`;
        if (backupStatusEl) backupStatusEl.textContent = msg;
        showToast(`${msg} ✨`);
        announceStatus(msg);
        refreshActiveContent();
      } catch (err) {
        showToast('读取备份文件失败');
        if (backupStatusEl) backupStatusEl.textContent = `读取失败：${err?.message || '文件损坏'}`;
      }
    });

    actions.append(exportBtn, fileInput, importLabelBtn);

    backupStatusEl = document.createElement('p');
    backupStatusEl.className = 'drawer-backup-status';
    backupStatusEl.setAttribute('aria-live', 'polite');

    panel.append(intro, actions, backupStatusEl);
  }

  function refreshActiveContent() {
    if (activeTab === 'catalog') renderCatalogPanel();
    else if (activeTab === 'appearance') syncAppearanceValues();
  }

  function open(tab = 'catalog') {
    const dlg = ensureDialogDom();
    if (catalogSearchInput && catalogQuery) {
      catalogQuery = '';
      catalogSearchInput.value = '';
    }
    selectTab(TABS.some((t) => t.id === tab) ? tab : 'catalog');
    if (!dlg.open) {
      dlg.showModal();
    }
    announceStatus('已打开桌面定制抽屉');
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
    if (locateHighlightTimer !== null) {
      window.clearTimeout(locateHighlightTimer);
      locateHighlightTimer = null;
    }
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

export const widgetDrawer = createWidgetDrawer();

export function initWidgetDrawer(opts = {}) {
  widgetDrawer.setCallbacks(opts);
  return widgetDrawer;
}
