/**
 * workshop/js/grid/keyboard-nav.js
 * Accessible Keyboard Grab-and-Drop, Geometric Spatial Arrow Navigation (`checkVisibility()`),
 * and WCAG 2.5.7 Single-Pointer Positioning Popover (4-way nudge staying open on click,
 * Click-to-Place canvas target mode, valid span pills, Smart Stack merge/unstack, remove).
 *
 * Follows modern-web-guidance `spatial-navigation` and `viewport-aware-dropdowns`:
 *  - Edge-based direction filter + perpendicular overlap preference + weighted fallback;
 *  - Never calls `preventDefault()` when no spatial candidate exists (preserves native scroll);
 *  - Uses `e.composedPath()[0]` editable/range guard;
 *  - Plain button-group `[popover="auto"]` (no fake `role="menu"` or `aria-haspopup`);
 *  - Single `#desktop-a11y-status` announcements via `#core/dialog-utils` `announceStatus()`.
 */

const EDGE_TOLERANCE_PX = 2;
const FALLBACK_PERP_WEIGHT = 2.5;

let depsCachePromise = null;
function loadDeps() {
  if (!depsCachePromise) {
    depsCachePromise = Promise.all([
      import('#core/dialog-utils').catch(() => null),
      import('#grid/engine').catch(() => null),
      import('#grid/smart-stack').catch(() => null),
    ]).then(([dialogUtils, gridEngineMod, smartStackMod]) => ({
      dialogUtils,
      gridEngineMod,
      smartStackMod,
    }));
  }
  return depsCachePromise;
}

// ============================================================================
// Geometric Spatial Navigation (modern-web-guidance `spatial-navigation`)
// ============================================================================

function isElementVisible(el) {
  if (!el || !el.isConnected) return false;
  if (typeof el.checkVisibility === 'function') {
    try {
      return el.checkVisibility();
    } catch (_) {}
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && el.offsetParent !== null;
}

function isInteractiveArrowConsumer(event) {
  if (!event) return true;
  if (event.defaultPrevented) return true;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return true;
  const path = typeof event.composedPath === 'function' ? event.composedPath() : null;
  const target = (path && path.length > 0 ? path[0] : event.target) || null;
  if (!target || typeof target !== 'object') return false;
  if (typeof target.matches === 'function') {
    try {
      if (target.matches(':read-write, select, input[type="range"], [role="slider"], [role="tab"]')) {
        return true;
      }
    } catch (_) {}
  }
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable);
}

/**
 * Find the best spatial navigation candidate in `direction` (`up`|`down`|`left`|`right`)
 * using fresh live `getBoundingClientRect()` geometry, edge-based direction filtering,
 * perpendicular overlap priority, and weighted fallback scoring.
 */
export function findSpatialCandidate(currentEl, candidates, direction) {
  if (!currentEl || !Array.isArray(candidates) || candidates.length === 0) return null;
  const cur = currentEl.getBoundingClientRect();
  const curCx = (cur.left + cur.right) / 2;
  const curCy = (cur.top + cur.bottom) / 2;

  const aligned = [];
  const fallback = [];

  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (el === currentEl || !isElementVisible(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;

    let gap = 0;
    let inDirection = false;
    let overlapsPerp = false;
    let perpOffset = 0;

    const candCx = (rect.left + rect.right) / 2;
    const candCy = (rect.top + rect.bottom) / 2;

    if (direction === 'right') {
      inDirection = rect.left >= cur.right - EDGE_TOLERANCE_PX;
      gap = Math.max(0, rect.left - cur.right);
      overlapsPerp = rect.top < cur.bottom && rect.bottom > cur.top;
      perpOffset = Math.abs(candCy - curCy);
    } else if (direction === 'left') {
      inDirection = rect.right <= cur.left + EDGE_TOLERANCE_PX;
      gap = Math.max(0, cur.left - rect.right);
      overlapsPerp = rect.top < cur.bottom && rect.bottom > cur.top;
      perpOffset = Math.abs(candCy - curCy);
    } else if (direction === 'down') {
      inDirection = rect.top >= cur.bottom - EDGE_TOLERANCE_PX;
      gap = Math.max(0, rect.top - cur.bottom);
      overlapsPerp = rect.left < cur.right && rect.right > cur.left;
      perpOffset = Math.abs(candCx - curCx);
    } else if (direction === 'up') {
      inDirection = rect.bottom <= cur.top + EDGE_TOLERANCE_PX;
      gap = Math.max(0, cur.top - rect.bottom);
      overlapsPerp = rect.left < cur.right && rect.right > cur.left;
      perpOffset = Math.abs(candCx - curCx);
    }

    if (!inDirection) continue;

    if (overlapsPerp) {
      aligned.push({ el, gap, perpOffset });
    } else {
      fallback.push({ el, score: gap + FALLBACK_PERP_WEIGHT * perpOffset, gap, perpOffset });
    }
  }

  if (aligned.length > 0) {
    aligned.sort((a, b) => a.gap - b.gap || a.perpOffset - b.perpOffset);
    return aligned[0].el;
  }

  if (fallback.length > 0) {
    fallback.sort((a, b) => a.score - b.score || a.gap - b.gap);
    return fallback[0].el;
  }

  return null;
}

// ============================================================================
// WCAG 2.5.7 Single-Pointer Positioning Popover
// ============================================================================

let sharedPopoverEl = null;
let teardownPositioning = null;
let currentPopoverCtx = null;

function ensurePositionPopover() {
  if (sharedPopoverEl && sharedPopoverEl.isConnected) return sharedPopoverEl;
  const el = document.createElement('div');
  el.id = 'gridPositionPopover';
  el.className = 'popover-panel grid-position-popover';
  el.dataset.align = 'end';
  // Use setAttribute('popover', 'auto') per modern-web-guidance polyfill rules
  el.setAttribute('popover', 'auto');
  el.setAttribute('aria-label', '调整组件位置与尺寸');
  document.body.appendChild(el);
  sharedPopoverEl = el;
  return el;
}

function getWidgetSpans(widget, gridEngine, smartStackMod) {
  const reg = gridEngine.getRegistryMap();
  if (widget.type === 'smart-stack' && smartStackMod) {
    return smartStackMod.getStackSupportedSpans(widget.children || [], reg);
  }
  const meta = reg[widget.type];
  return Array.isArray(meta?.supportedSpans) && meta.supportedSpans.length > 0
    ? meta.supportedSpans.map((s) => (Array.isArray(s) ? [s[0], s[1]] : [s.w, s.h]))
    : [[widget.w, widget.h]];
}

/**
 * Open the WCAG 2.5.7 single-pointer positioning Popover anchored to `triggerEl`.
 * Supports:
 *  - 4-way nudge buttons (stay open for rapid multi-step clicking)
 *  - Click-to-Place canvas target mode
 *  - Valid span pills (with Smart Stack intersection hint)
 *  - Smart Stack merge / unstack (with single-child auto-unwrap)
 *  - Remove widget
 *
 * @param {string} widgetId
 * @param {HTMLElement} triggerEl
 * @param {object} gridEngine
 */
export async function openPositionPopover(widgetId, triggerEl, gridEngine) {
  if (typeof document === 'undefined' || !gridEngine || !widgetId) return;
  const { dialogUtils, gridEngineMod, smartStackMod } = await loadDeps();
  const popover = ensurePositionPopover();

  const announce = (msg) => {
    dialogUtils?.announceStatus?.(msg, { debounceMs: 200 });
  };

  const closePopover = () => {
    if (dialogUtils && typeof dialogUtils.closePopoverAnimated === 'function') {
      dialogUtils.closePopoverAnimated(popover);
    } else if (typeof popover.hidePopover === 'function') {
      try { popover.hidePopover(); } catch (_) {}
    }
  };

  // Re-bind positioning to the active trigger button
  if (teardownPositioning) {
    teardownPositioning();
    teardownPositioning = null;
  }
  if (triggerEl && dialogUtils && typeof dialogUtils.setupPopoverPositioning === 'function') {
    teardownPositioning = dialogUtils.setupPopoverPositioning(triggerEl, popover, {
      placement: 'bottom-end',
      gap: 8,
    });
  }

  currentPopoverCtx = { widgetId, triggerEl, gridEngine };

  function renderPopoverBody() {
    const allWidgets = gridEngine.getWidgets();
    const widget = allWidgets.find((w) => w.id === widgetId);
    if (!widget) {
      closePopover();
      return;
    }

    const label = gridEngine.getWidgetLabel(widget);
    const spans = getWidgetSpans(widget, gridEngine, smartStackMod);
    const reg = gridEngine.getRegistryMap();

    popover.replaceChildren();

    // Header row
    const header = document.createElement('div');
    header.className = 'widget-header';

    const heading = document.createElement('p');
    heading.className = 'popover-heading';
    heading.textContent = `${label} · (${widget.x}, ${widget.y}) ${widget.w}×${widget.h}`;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'widget-icon-btn';
    closeBtn.setAttribute('aria-label', '关闭定位菜单');
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closePopover();
    });

    header.append(heading, closeBtn);
    popover.appendChild(header);

    // 4-Way Nudge D-Pad (stays open on every click!)
    const dpad = document.createElement('div');
    dpad.className = 'pos-dpad';
    dpad.setAttribute('role', 'group');
    dpad.setAttribute('aria-label', '四向步进微移');

    const nudge = (dx, dy, dirLabel) => {
      const latest = gridEngine.getWidgets();
      const cur = latest.find((w) => w.id === widgetId);
      if (!cur || !gridEngineMod) return;
      const res = gridEngineMod.resolvePlacement(
        latest,
        widgetId,
        { x: cur.x + dx, y: cur.y + dy, w: cur.w, h: cur.h },
        { dx, dy }
      );
      if (res.valid && res.movedIds.length > 0) {
        gridEngine.commitWidgets(res.widgets, {
          recordUndo: true,
          announceText: `${label} 已向${dirLabel}移至第 ${res.rect.x} 列第 ${res.rect.y} 行`,
        });
        renderPopoverBody();
      } else {
        announce(`向${dirLabel}方向无可用空间`);
      }
    };

    const makeSpacer = () => {
      const sp = document.createElement('span');
      sp.setAttribute('aria-hidden', 'true');
      return sp;
    };

    const makeDpadBtn = (symbol, ariaLabel, onClick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pos-dpad-btn';
      b.textContent = symbol;
      b.setAttribute('aria-label', ariaLabel);
      b.title = ariaLabel;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
      return b;
    };

    const upBtn = makeDpadBtn('↑', '向上移动一格', () => nudge(0, -1, '上'));
    const leftBtn = makeDpadBtn('←', '向左移动一格', () => nudge(-1, 0, '左'));
    const placeBtn = makeDpadBtn('⌖', '点击画布选择目标位置', () => {
      closePopover();
      gridEngine.enterClickToPlace(widgetId);
    });
    const rightBtn = makeDpadBtn('→', '向右移动一格', () => nudge(1, 0, '右'));
    const downBtn = makeDpadBtn('↓', '向下移动一格', () => nudge(0, 1, '下'));

    dpad.append(
      makeSpacer(), upBtn, makeSpacer(),
      leftBtn, placeBtn, rightBtn,
      makeSpacer(), downBtn, makeSpacer()
    );
    popover.appendChild(dpad);

    // Click-to-Place explicit button (WCAG 2.5.7 non-drag target selection)
    const clickPlaceBtn = document.createElement('button');
    clickPlaceBtn.type = 'button';
    clickPlaceBtn.className = 'btn-secondary';
    clickPlaceBtn.textContent = '点击画布目标格落位';
    clickPlaceBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closePopover();
      gridEngine.enterClickToPlace(widgetId);
    });
    popover.appendChild(clickPlaceBtn);

    // Valid Span Pills
    if (spans.length > 0) {
      const spanSection = document.createElement('div');
      const spanLabel = document.createElement('p');
      spanLabel.className = 'popover-heading';
      spanLabel.textContent = '尺寸档位';

      const pillGroup = document.createElement('div');
      pillGroup.className = 'pos-span-pills';
      pillGroup.setAttribute('role', 'group');
      pillGroup.setAttribute('aria-label', '可选尺寸档位');

      for (const [sw, sh] of spans) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'pos-span-pill';
        const isCurrent = widget.w === sw && widget.h === sh;
        if (isCurrent) pill.classList.add('is-active');
        pill.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
        pill.textContent = `${sw}×${sh}`;
        pill.addEventListener('click', (e) => {
          e.stopPropagation();
          if (isCurrent || !gridEngineMod) return;
          const latest = gridEngine.getWidgets();
          const res = gridEngineMod.resolveResize(latest, widgetId, [sw, sh], spans);
          if (res.valid) {
            gridEngine.commitWidgets(res.widgets, {
              recordUndo: true,
              toastText: `已将 ${label} 调整为 ${sw}×${sh}`,
              announceText: `${label} 尺寸已调整为 ${sw} 乘 ${sh}`,
            });
            renderPopoverBody();
          } else {
            dialogUtils?.showToast?.(`无法调整至 ${sw}×${sh}，周围空间不足`);
            announce(`无法调整至 ${sw} 乘 ${sh}，周围空间不足`);
          }
        });
        pillGroup.appendChild(pill);
      }

      spanSection.append(spanLabel, pillGroup);

      if (widget.type === 'smart-stack' && spans.length <= 1) {
        const hint = document.createElement('p');
        hint.className = 'wp-sub-label';
        hint.textContent = '拆出部分子卡后可解锁更多尺寸档位';
        spanSection.appendChild(hint);
      }
      popover.appendChild(spanSection);
    }

    // Smart Stack Merge / Unstack Controls
    if (widget.type === 'smart-stack' && smartStackMod && Array.isArray(widget.children)) {
      const stackSection = document.createElement('div');
      const stackTitle = document.createElement('p');
      stackTitle.className = 'popover-heading';
      stackTitle.textContent = `叠放子卡（${widget.children.length}/4）`;
      stackSection.appendChild(stackTitle);

      const listWrap = document.createElement('div');
      listWrap.className = 'pos-span-pills';

      widget.children.forEach((child, idx) => {
        const childName = reg[child.type]?.name || child.type;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pos-span-pill';
        btn.textContent = `拆出 ${childName}`;
        btn.title = `将 ${childName} 拆出为独立卡片`;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const latest = gridEngine.getWidgets();
          const res = smartStackMod.unstackChild(latest, widgetId, child.id, { registryMap: reg });
          if (res.unstacked) {
            closePopover();
            gridEngine.commitWidgets(res.widgets, {
              recordUndo: true,
              toastText: res.autoUnwrapped
                ? `已拆出 ${childName} 并还原为独立卡片`
                : `已从叠放卡拆出 ${childName}`,
              announceText: res.autoUnwrapped
                ? `已拆出 ${childName}，剩余卡片已自动还原为独立组件`
                : `已从叠放卡拆出 ${childName}`,
            });
          } else {
            dialogUtils?.showToast?.('桌面暂无空余格位可放置拆出的组件');
            announce('桌面暂无空余格位可放置拆出的组件');
          }
        });
        listWrap.appendChild(btn);

        // Quick switch page button if >1 child
        if (idx !== Number(widget.viewPrefs?.activeIndex || 0)) {
          const swBtn = document.createElement('button');
          swBtn.type = 'button';
          swBtn.className = 'pos-span-pill';
          swBtn.textContent = `显示 ${childName}`;
          swBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            gridEngine.updateWidgetViewPrefs(widgetId, { activeIndex: idx });
            gridEngine.render(gridEngine.getWidgets(), { animate: false });
            renderPopoverBody();
          });
          listWrap.appendChild(swBtn);
        }
      });

      stackSection.appendChild(listWrap);
      popover.appendChild(stackSection);
    } else if (smartStackMod) {
      const compatibleTargets = allWidgets.filter((other) =>
        smartStackMod.canMergeIntoStack(widget, other, reg)
      );
      if (compatibleTargets.length > 0) {
        const mergeSection = document.createElement('div');
        const mergeTitle = document.createElement('p');
        mergeTitle.className = 'popover-heading';
        mergeTitle.textContent = '合入智能叠放';
        const mergeList = document.createElement('div');
        mergeList.className = 'pos-span-pills';

        for (const target of compatibleTargets) {
          const targetLabel = gridEngine.getWidgetLabel(target);
          const mergeBtn = document.createElement('button');
          mergeBtn.type = 'button';
          mergeBtn.className = 'pos-span-pill';
          mergeBtn.textContent = `叠放到 ${targetLabel}`;
          mergeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const latest = gridEngine.getWidgets();
            const res = smartStackMod.mergeIntoStack(latest, widgetId, target.id, reg);
            if (res.merged) {
              closePopover();
              gridEngine.commitWidgets(res.widgets, {
                recordUndo: true,
                toastText: `已将 ${label} 合入 ${targetLabel}`,
                announceText: `已将 ${label} 与 ${targetLabel} 合并为智能叠放卡`,
              });
            }
          });
          mergeList.appendChild(mergeBtn);
        }
        mergeSection.append(mergeTitle, mergeList);
        popover.appendChild(mergeSection);
      }
    }

    // Remove Widget button
    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-secondary';
    removeBtn.textContent = '从桌面移除此组件';
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closePopover();
      gridEngine.removeWidget(widgetId);
    });
    popover.appendChild(removeBtn);
  }

  renderPopoverBody();

  try {
    if (typeof popover.showPopover === 'function') {
      if (!popover.matches(':popover-open')) {
        if (triggerEl) {
          try {
            popover.showPopover({ source: triggerEl });
          } catch (_) {
            popover.showPopover();
          }
        } else {
          popover.showPopover();
        }
      }
    } else {
      popover.classList.add(':popover-open');
    }
  } catch (_) {
    popover.classList.add(':popover-open');
  }
}

// ============================================================================
// Keyboard Grab/Drop & Geometric Spatial Navigation Controller
// ============================================================================

/**
 * Initialize keyboard grab/move/resize/drop and geometric spatial arrow navigation
 * scoped to `gridEl`.
 *
 * @param {object} gridEngine
 * @param {HTMLElement} gridEl
 */
export function initGridKeyboardNav(gridEngine, gridEl) {
  if (!gridEngine || !gridEl) {
    return { destroy() {}, openPositionPopover() {}, isGrabbed: () => false };
  }

  // Pre-warm lazy deps
  let cachedDeps = { dialogUtils: null, gridEngineMod: null, smartStackMod: null };
  loadDeps().then((d) => {
    cachedDeps = d;
  });

  let grabSession = null;

  function announce(msg, debounceMs = 450) {
    if (cachedDeps.dialogUtils?.announceStatus) {
      cachedDeps.dialogUtils.announceStatus(msg, { debounceMs });
    } else {
      loadDeps().then((d) => d.dialogUtils?.announceStatus?.(msg, { debounceMs }));
    }
  }

  function getCardCandidates() {
    return Array.from(gridEl.querySelectorAll(':scope > .grid-widget')).filter(isElementVisible);
  }

  function startGrab(article) {
    const widgetId = article.dataset.widgetId;
    const widgets = gridEngine.getWidgets();
    const active = widgets.find((w) => w.id === widgetId);
    if (!active) return;

    grabSession = {
      widgetId,
      article,
      baseLayout: widgets,
      originRect: { x: active.x, y: active.y, w: active.w, h: active.h },
      curRect: { x: active.x, y: active.y, w: active.w, h: active.h },
      lastValidWidgets: widgets,
    };

    article.classList.add('is-grabbed');
    article.dataset.kbdGrabbed = 'true';
    const label = gridEngine.getWidgetLabel(active);
    announce(
      `已抓起 ${label}，使用方向键移动，Shift 加方向键调整尺寸，回车落位，Esc 取消`,
      0
    );
  }

  function finishGrab(commit) {
    if (!grabSession) return;
    const session = grabSession;
    grabSession = null;

    session.article.classList.remove('is-grabbed');
    delete session.article.dataset.kbdGrabbed;

    if (commit) {
      const moved =
        session.curRect.x !== session.originRect.x ||
        session.curRect.y !== session.originRect.y ||
        session.curRect.w !== session.originRect.w ||
        session.curRect.h !== session.originRect.h;

      if (moved) {
        const w = session.lastValidWidgets.find((item) => item.id === session.widgetId);
        const label = gridEngine.getWidgetLabel(w);
        gridEngine.commitWidgets(session.lastValidWidgets, {
          recordUndo: true,
          toastText: `已更新 ${label} 布局`,
          announceText: w
            ? `已将 ${label} 放置在第 ${w.x} 列第 ${w.y} 行，尺寸 ${w.w} 乘 ${w.h}`
            : '布局已更新',
        });
      } else {
        announce('组件保留在原位', 0);
      }
    } else {
      gridEngine.previewLayout(session.baseLayout, null);
      announce('已取消移动，组件退回原位', 0);
    }

    const updatedEl = gridEngine.getWidgetElement(session.widgetId);
    updatedEl?.focus?.({ preventScroll: true });
  }

  function handleGrabKeyDown(e) {
    if (!grabSession) return false;
    const { gridEngineMod, smartStackMod } = cachedDeps;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finishGrab(false);
      return true;
    }

    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      finishGrab(true);
      return true;
    }

    const arrowMap = {
      ArrowUp: [0, -1, '上'],
      ArrowDown: [0, 1, '下'],
      ArrowLeft: [-1, 0, '左'],
      ArrowRight: [1, 0, '右'],
    };
    const delta = arrowMap[e.key];
    if (!delta || !gridEngineMod) return false;

    e.preventDefault();
    e.stopPropagation();

    const [dx, dy, dirLabel] = delta;

    // Shift + Arrow cycles supportedSpans via resolveResize
    if (e.shiftKey) {
      const active = grabSession.lastValidWidgets.find((w) => w.id === grabSession.widgetId);
      if (!active) return true;
      const spans = getWidgetSpans(active, gridEngine, smartStackMod);
      if (spans.length <= 1) {
        announce('该组件暂无其他可选尺寸档位', 120);
        return true;
      }

      // Sort spans monotonically by area then width so Right/Down grows and Left/Up shrinks
      const ordered = [...spans].sort((a, b) => a[0] * a[1] - b[0] * b[1] || a[0] - b[0]);
      const curIdx = Math.max(0, ordered.findIndex(([w, h]) => w === grabSession.curRect.w && h === grabSession.curRect.h));
      const step = dx > 0 || dy > 0 ? 1 : -1;
      const nextIdx = (curIdx + step + ordered.length) % ordered.length;
      const targetSpan = ordered[nextIdx];

      const res = gridEngineMod.resolveResize(
        grabSession.lastValidWidgets,
        grabSession.widgetId,
        targetSpan,
        ordered
      );
      if (res.valid) {
        grabSession.curRect = res.rect;
        grabSession.lastValidWidgets = res.widgets;
        gridEngine.previewLayout(res.widgets, null);
        announce(`尺寸已调整为 ${res.rect.w} 乘 ${res.rect.h}`, 200);
      } else {
        announce(`无法调整至 ${targetSpan[0]} 乘 ${targetSpan[1]}，空间不足`, 200);
      }
      return true;
    }

    // Arrow key moves 1 cell against frozen baseLayout (or current span)
    const nextX = grabSession.curRect.x + dx;
    const nextY = grabSession.curRect.y + dy;
    const res = gridEngineMod.resolvePlacement(
      grabSession.baseLayout,
      grabSession.widgetId,
      { x: nextX, y: nextY, w: grabSession.curRect.w, h: grabSession.curRect.h },
      { dx, dy }
    );

    if (res.valid) {
      grabSession.curRect = res.rect;
      grabSession.lastValidWidgets = res.widgets;
      gridEngine.previewLayout(res.widgets, null);
      announce(`第 ${res.rect.x} 列，第 ${res.rect.y} 行`, 250);
    } else {
      announce(`向${dirLabel}方向无可用空间`, 200);
    }
    return true;
  }

  const onKeyDown = (e) => {
    if (cachedDeps.dialogUtils?.isImeComposing?.(e)) return;

    // 1. Active keyboard grab session owns arrow / Enter / Space / Esc
    if (grabSession) {
      handleGrabKeyDown(e);
      return;
    }

    const activeEl = document.activeElement;
    if (!activeEl || !gridEl.contains(activeEl)) return;

    // 2. Edit-mode Space / Enter on focused .grid-widget or .widget-drag-handle grabs the widget
    if (gridEngine.isEditMode() && (e.key === ' ' || e.key === 'Enter')) {
      const isCardSelf = activeEl.classList?.contains('grid-widget');
      const isDragHandle = activeEl.classList?.contains('widget-drag-handle');
      if (isCardSelf || isDragHandle) {
        const card = isCardSelf ? activeEl : activeEl.closest('.grid-widget');
        if (card) {
          e.preventDefault();
          startGrab(card);
          return;
        }
      }
    }

    // 3. Geometric Spatial Arrow Navigation among .grid-widget cards
    const dirByKey = {
      ArrowUp: 'up',
      ArrowDown: 'down',
      ArrowLeft: 'left',
      ArrowRight: 'right',
    };
    const direction = dirByKey[e.key];
    if (!direction) return;
    if (isInteractiveArrowConsumer(e)) return;

    const candidates = getCardCandidates();
    // Act ONLY when the focused element is itself a grid-widget candidate (never hijack inner controls)
    if (!candidates.includes(activeEl)) return;

    const target = findSpatialCandidate(activeEl, candidates, direction);
    if (!target) {
      // CRITICAL (WCAG 1.4.10): No candidate in direction -> DO NOT call preventDefault()
      return;
    }

    e.preventDefault();
    activeEl.tabIndex = -1;
    target.tabIndex = 0;
    target.focus();
    target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  };

  // Cancel grab cleanly if edit mode exits
  const onEditModeChange = (e) => {
    if (e?.detail?.editing === false && grabSession) {
      finishGrab(false);
    }
  };

  gridEl.addEventListener('keydown', onKeyDown);
  window.addEventListener('xsl-edit-mode-changed', onEditModeChange);

  return {
    isGrabbed: () => Boolean(grabSession),
    openPositionPopover: (widgetId, triggerEl) => openPositionPopover(widgetId, triggerEl, gridEngine),
    destroy() {
      if (grabSession) finishGrab(false);
      gridEl.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('xsl-edit-mode-changed', onEditModeChange);
      if (teardownPositioning) {
        teardownPositioning();
        teardownPositioning = null;
      }
      if (currentPopoverCtx && currentPopoverCtx.gridEngine === gridEngine) {
        currentPopoverCtx = null;
      }
    },
  };
}
