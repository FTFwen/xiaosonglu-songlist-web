/**
 * workshop/js/grid/smart-stack.js
 * Smart Stack heterogeneous merge validator, common supportedSpans intersection calculator,
 * immutable merge/unstack pure helpers (with single-child auto-unwrapping), and lazy-mounting
 * Smart Stack UI container with >=24x24px WCAG 2.5.8 pagination buttons + `.dot-pip`.
 *
 * Pure exports (`canMergeIntoStack`, `getStackSupportedSpans`, `mergeIntoStack`, `unstackChild`)
 * have ZERO DOM or browser-only static imports so Node unit tests can import them directly.
 */

const GRID_COLS = 24;
const GRID_ROWS = 12;
const MAX_STACK_CHILDREN = 4;
const WHEEL_SWITCH_COOLDOWN_MS = 260;

// ============================================================================
// Pure Helpers (Zero DOM / Node-Safe)
// ============================================================================

function makeSpanTuple(w, h) {
  const tuple = [w, h];
  Object.defineProperties(tuple, {
    w: { value: w, enumerable: false },
    h: { value: h, enumerable: false },
    key: { value: `${w}x${h}`, enumerable: false },
  });
  return tuple;
}

function normalizeSpan(span) {
  if (!span) return null;
  if (Array.isArray(span) && span.length >= 2) {
    const w = Math.round(Number(span[0]));
    const h = Math.round(Number(span[1]));
    if (w >= 1 && h >= 1) return [w, h];
    return null;
  }
  if (typeof span === 'string') {
    const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(span.trim());
    if (match) return [Number(match[1]), Number(match[2])];
    return null;
  }
  if (typeof span === 'object' && span.w != null && span.h != null) {
    const w = Math.round(Number(span.w));
    const h = Math.round(Number(span.h));
    if (w >= 1 && h >= 1) return [w, h];
    return null;
  }
  return null;
}

function lookupRegistryMeta(type, registryMap) {
  if (!type || !registryMap) return null;
  if (registryMap instanceof Map) return registryMap.get(type) || null;
  if (typeof registryMap === 'object' && Object.prototype.hasOwnProperty.call(registryMap, type)) {
    return registryMap[type] || null;
  }
  return null;
}

function getWidgetNormalizedSpans(type, registryMap) {
  const meta = lookupRegistryMeta(type, registryMap);
  if (!meta || !Array.isArray(meta.supportedSpans)) return [];
  const result = [];
  const seen = new Set();
  for (const raw of meta.supportedSpans) {
    const pair = normalizeSpan(raw);
    if (!pair) continue;
    const key = `${pair[0]}x${pair[1]}`;
    if (!seen.has(key)) {
      seen.add(key);
      result.push(pair);
    }
  }
  return result;
}

function spansInclude(spans, w, h) {
  for (let i = 0; i < spans.length; i += 1) {
    if (spans[i][0] === w && spans[i][1] === h) return true;
  }
  return false;
}

function cloneWidget(widget) {
  if (!widget || typeof widget !== 'object') return widget;
  const copy = {
    ...widget,
    viewPrefs: widget.viewPrefs ? { ...widget.viewPrefs } : {},
  };
  if (Array.isArray(widget.children)) {
    copy.children = widget.children.map((c) => ({
      ...c,
      viewPrefs: c && c.viewPrefs ? { ...c.viewPrefs } : {},
    }));
  }
  return copy;
}

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

function findNearestFreeSlot(widgets, w, h, anchorX = 1, anchorY = 1) {
  let best = null;
  let bestDist = Infinity;

  for (let y = 1; y <= GRID_ROWS - h + 1; y += 1) {
    for (let x = 1; x <= GRID_COLS - w + 1; x += 1) {
      const cand = { x, y, w, h };
      let collides = false;
      for (let i = 0; i < widgets.length; i += 1) {
        if (rectsOverlap(cand, widgets[i])) {
          collides = true;
          break;
        }
      }
      if (collides) continue;
      const dist = Math.hypot(x - anchorX, y - anchorY);
      if (dist < bestDist - 1e-9 || (Math.abs(dist - bestDist) <= 1e-9 && (!best || y < best.y || (y === best.y && x < best.x)))) {
        bestDist = dist;
        best = cand;
      }
    }
  }
  return best;
}

/**
 * Compute exact common `supportedSpans` intersection across all children of a Smart Stack.
 * Preserves deterministic ordering from the first child.
 *
 * @param {Array<{ type: string }>} children
 * @param {object | Map} registryMap
 * @returns {Array<[number, number]>}
 */
export function getStackSupportedSpans(children, registryMap) {
  if (!Array.isArray(children) || children.length === 0) return [];

  let common = getWidgetNormalizedSpans(children[0]?.type, registryMap);
  if (common.length === 0) return [];

  for (let i = 1; i < children.length; i += 1) {
    const childSpans = getWidgetNormalizedSpans(children[i]?.type, registryMap);
    const childKeys = new Set(childSpans.map(([w, h]) => `${w}x${h}`));
    common = common.filter(([w, h]) => childKeys.has(`${w}x${h}`));
    if (common.length === 0) return [];
  }

  return common.map(([w, h]) => makeSpanTuple(w, h));
}

/**
 * Determine whether `dragWidget` can be merged onto `targetWidget` in-place at `targetWidget`'s
 * current `(w, h)` without triggering secondary grid resizing/collisions.
 *
 * Rules (§4.4):
 * - Cannot merge with self, cannot nest a `smart-stack`, cannot include `smart-search`
 *   (or any widget with `stackable === false`).
 * - Total children after merge MUST be `<= 4`.
 * - Target's current `(targetWidget.w, targetWidget.h)` MUST be in `dragWidget.supportedSpans`
 *   (and valid for target / target's children).
 *
 * @param {object} dragWidget
 * @param {object} targetWidget
 * @param {object | Map} registryMap
 * @returns {boolean}
 */
export function canMergeIntoStack(dragWidget, targetWidget, registryMap) {
  if (!dragWidget || !targetWidget || dragWidget.id === targetWidget.id) return false;
  if (dragWidget.type === 'smart-stack') return false;
  if (dragWidget.type === 'smart-search' || targetWidget.type === 'smart-search') return false;

  const dragMeta = lookupRegistryMeta(dragWidget.type, registryMap);
  if (dragMeta && dragMeta.stackable === false) return false;

  const dragSpans = getWidgetNormalizedSpans(dragWidget.type, registryMap);
  if (!spansInclude(dragSpans, targetWidget.w, targetWidget.h)) {
    return false;
  }

  if (targetWidget.type === 'smart-stack') {
    const existingChildren = Array.isArray(targetWidget.children) ? targetWidget.children : [];
    if (existingChildren.length === 0 || existingChildren.length >= MAX_STACK_CHILDREN) {
      return false;
    }
    if (existingChildren.some((c) => c && c.id === dragWidget.id)) {
      return false;
    }
    // Verify combined children share at least the target's current span
    const combinedSpans = getStackSupportedSpans([...existingChildren, dragWidget], registryMap);
    return spansInclude(combinedSpans, targetWidget.w, targetWidget.h);
  }

  const targetMeta = lookupRegistryMeta(targetWidget.type, registryMap);
  if (targetMeta && targetMeta.stackable === false) return false;

  const targetSpans = getWidgetNormalizedSpans(targetWidget.type, registryMap);
  if (targetSpans.length > 0 && !spansInclude(targetSpans, targetWidget.w, targetWidget.h)) {
    return false;
  }

  return true;
}

/**
 * Purely merge `dragId` into `targetId` (either creating a new `smart-stack` or appending
 * to an existing `smart-stack`) at `targetId`'s exact coordinates and dimensions.
 *
 * @param {Array<object>} widgets
 * @param {string} dragId
 * @param {string} targetId
 * @param {object | Map} registryMap
 * @returns {{ merged: boolean, widgets: Array<object>, stackId: string | null }}
 */
export function mergeIntoStack(widgets, dragId, targetId, registryMap) {
  const list = Array.isArray(widgets) ? widgets : [];
  const dragWidget = list.find((w) => w && w.id === dragId);
  const targetWidget = list.find((w) => w && w.id === targetId);

  if (!canMergeIntoStack(dragWidget, targetWidget, registryMap)) {
    return {
      merged: false,
      widgets: list.map(cloneWidget),
      stackId: null,
    };
  }

  const dragChild = {
    id: dragWidget.id,
    type: dragWidget.type,
    viewPrefs: dragWidget.viewPrefs ? { ...dragWidget.viewPrefs } : {},
  };

  if (targetWidget.type === 'smart-stack') {
    const nextWidgets = list
      .filter((w) => w.id !== dragId)
      .map((w) => {
        const copy = cloneWidget(w);
        if (copy.id === targetId) {
          const children = Array.isArray(copy.children) ? copy.children : [];
          children.push(dragChild);
          copy.children = children;
          copy.viewPrefs = { ...(copy.viewPrefs || {}), activeIndex: children.length - 1 };
        }
        return copy;
      });
    return {
      merged: true,
      widgets: nextWidgets,
      stackId: targetWidget.id,
    };
  }

  // Create a brand new unique stack ID at targetWidget's exact slot
  const existingIds = new Set(list.map((w) => w.id));
  let stackId = `w-stack-${String(targetWidget.id).replace(/^w-/, '')}`;
  let suffix = 2;
  while (existingIds.has(stackId)) {
    stackId = `w-stack-${String(targetWidget.id).replace(/^w-/, '')}-${suffix}`;
    suffix += 1;
  }

  const targetChild = {
    id: targetWidget.id,
    type: targetWidget.type,
    viewPrefs: targetWidget.viewPrefs ? { ...targetWidget.viewPrefs } : {},
  };

  const newStack = {
    id: stackId,
    type: 'smart-stack',
    x: targetWidget.x,
    y: targetWidget.y,
    w: targetWidget.w,
    h: targetWidget.h,
    viewPrefs: { activeIndex: 1 },
    children: [targetChild, dragChild],
  };

  const nextWidgets = [];
  for (const w of list) {
    if (w.id === dragId) continue;
    if (w.id === targetId) {
      nextWidgets.push(newStack);
    } else {
      nextWidgets.push(cloneWidget(w));
    }
  }

  return {
    merged: true,
    widgets: nextWidgets,
    stackId,
  };
}

/**
 * Purely remove or extract `childId` from `stackId`.
 * Automatically unwraps the Smart Stack back into a standalone single widget when exactly
 * 1 child remains (preserving original stack coordinates and the remaining child's viewPrefs).
 *
 * @param {Array<object>} widgets
 * @param {string} stackId
 * @param {string} childId
 * @param {{ removeChild?: boolean, registryMap?: object | Map }} [opts]
 * @returns {{ unstacked: boolean, autoUnwrapped: boolean, reason?: string, widgets: Array<object>, extractedWidget: object | null }}
 */
export function unstackChild(widgets, stackId, childId, opts = {}) {
  const list = Array.isArray(widgets) ? widgets : [];
  const stack = list.find((w) => w && w.id === stackId && w.type === 'smart-stack');
  if (!stack || !Array.isArray(stack.children)) {
    return {
      unstacked: false,
      autoUnwrapped: false,
      widgets: list.map(cloneWidget),
      extractedWidget: null,
    };
  }

  const childIndex = stack.children.findIndex((c) => c && c.id === childId);
  if (childIndex === -1) {
    return {
      unstacked: false,
      autoUnwrapped: false,
      widgets: list.map(cloneWidget),
      extractedWidget: null,
    };
  }

  const targetChild = stack.children[childIndex];
  const remaining = stack.children.filter((c) => c && c.id !== childId);
  let autoUnwrapped = false;

  // Build intermediate widget list with updated/unwrapped stack
  const nextWidgets = [];
  for (const w of list) {
    if (w.id !== stackId) {
      nextWidgets.push(cloneWidget(w));
      continue;
    }

    if (remaining.length === 0) {
      autoUnwrapped = true;
      continue;
    }

    if (remaining.length === 1) {
      // Auto-unwrap sole remaining child back into a standalone grid widget
      const sole = remaining[0];
      autoUnwrapped = true;
      nextWidgets.push({
        id: sole.id,
        type: sole.type,
        x: stack.x,
        y: stack.y,
        w: stack.w,
        h: stack.h,
        viewPrefs: sole.viewPrefs ? { ...sole.viewPrefs } : {},
      });
    } else {
      const prevIdx = Number(stack.viewPrefs?.activeIndex || 0);
      const nextIdx = Math.max(0, Math.min(remaining.length - 1, prevIdx > childIndex ? prevIdx - 1 : prevIdx));
      nextWidgets.push({
        ...cloneWidget(stack),
        viewPrefs: { ...(stack.viewPrefs || {}), activeIndex: nextIdx },
        children: remaining.map((c) => ({
          ...c,
          viewPrefs: c.viewPrefs ? { ...c.viewPrefs } : {},
        })),
      });
    }
  }

  if (opts && opts.removeChild === true) {
    return {
      unstacked: true,
      autoUnwrapped,
      widgets: nextWidgets,
      extractedWidget: null,
    };
  }

  // Extract child onto the nearest open slot on the 24x12 canvas
  let slot = findNearestFreeSlot(nextWidgets, stack.w, stack.h, stack.x, stack.y);
  if (!slot && opts && opts.registryMap) {
    const childSpans = getWidgetNormalizedSpans(targetChild.type, opts.registryMap);
    // Try smallest-area supported spans as fallback if current stack span doesn't fit anywhere
    const sortedSpans = [...childSpans].sort((a, b) => a[0] * a[1] - b[0] * b[1]);
    for (const [sw, sh] of sortedSpans) {
      slot = findNearestFreeSlot(nextWidgets, sw, sh, stack.x, stack.y);
      if (slot) break;
    }
  }

  if (!slot) {
    return {
      unstacked: false,
      autoUnwrapped: false,
      reason: 'no-space',
      widgets: list.map(cloneWidget),
      extractedWidget: null,
    };
  }

  const extractedWidget = {
    id: targetChild.id,
    type: targetChild.type,
    x: slot.x,
    y: slot.y,
    w: slot.w,
    h: slot.h,
    viewPrefs: targetChild.viewPrefs ? { ...targetChild.viewPrefs } : {},
  };
  nextWidgets.push(extractedWidget);

  return {
    unstacked: true,
    autoUnwrapped,
    widgets: nextWidgets,
    extractedWidget,
  };
}

// ============================================================================
// Smart Stack UI Renderer (Lazy Child Mounting + >=24x24px Pagination)
// ============================================================================

function canScrollElement(el, deltaY) {
  if (!el || deltaY === 0) return false;
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  if (deltaY < 0) return el.scrollTop > 0;
  return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
}

/**
 * Mount a Smart Stack inside `containerEl` (`.widget-surface`).
 * - Renders `>= 24x24px` hit-target `.stack-dot-btn` buttons with inner 6px `.dot-pip`.
 * - Supports click, keyboard (Arrows/Home/End), and non-interfering wheel switching.
 * - Lazily imports & mounts inactive child widgets ONLY when switched active.
 *
 * @param {HTMLElement} containerEl
 * @param {object} stackWidget
 * @param {object} ctx
 */
export function mountSmartStack(containerEl, stackWidget, ctx = {}) {
  let currentWidget = cloneWidget(stackWidget);
  let children = Array.isArray(currentWidget.children) ? currentWidget.children : [];
  let activeIndex = Math.max(
    0,
    Math.min(children.length - 1, Number(currentWidget.viewPrefs?.activeIndex || 0))
  );
  let lastState = ctx.store?.getState?.() || null;
  let destroyed = false;
  let lastWheelTs = 0;

  // Map childId -> { slideEl, instance, type, mounting, token }
  const childMounts = new Map();
  let registryModPromise = null;
  let dialogModPromise = null;

  function loadRegistry() {
    if (!registryModPromise) {
      registryModPromise = import('#widgets/registry').catch(() => null);
    }
    return registryModPromise;
  }

  function loadDialogUtils() {
    if (!dialogModPromise) {
      dialogModPromise = import('#core/dialog-utils').catch(() => null);
    }
    return dialogModPromise;
  }

  const shell = document.createElement('div');
  shell.className = 'smart-stack-shell';
  shell.dataset.stackId = currentWidget.id;

  const viewport = document.createElement('div');
  viewport.className = 'smart-stack-viewport';
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-roledescription', '智能叠放卡');

  const controlsBar = document.createElement('div');
  controlsBar.className = 'smart-stack-controls';

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'smart-stack-nav is-prev';
  prevBtn.setAttribute('aria-label', '切换到上一张叠放组件');
  prevBtn.title = '上一张';
  prevBtn.textContent = '‹';
  prevBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setActiveIndex(activeIndex - 1, { persist: true, announce: true });
  });

  const dotsBar = document.createElement('div');
  dotsBar.className = 'smart-stack-dots';
  dotsBar.setAttribute('role', 'tablist');
  dotsBar.setAttribute('aria-label', '叠放组件切换');

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'smart-stack-nav is-next';
  nextBtn.setAttribute('aria-label', '切换到下一张叠放组件');
  nextBtn.title = '下一张';
  nextBtn.textContent = '›';
  nextBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setActiveIndex(activeIndex + 1, { persist: true, announce: true });
  });

  const activeLabelEl = document.createElement('span');
  activeLabelEl.className = 'smart-stack-label';
  activeLabelEl.setAttribute('aria-hidden', 'true');

  controlsBar.append(prevBtn, dotsBar, nextBtn, activeLabelEl);
  shell.append(viewport, controlsBar);
  containerEl.replaceChildren(shell);

  function getChildMeta(type) {
    if (typeof ctx.getWidgetMeta === 'function') {
      return ctx.getWidgetMeta(type);
    }
    return null;
  }

  function syncSurfaceTier(activeChild) {
    if (!activeChild) return;
    const surfaceEl = ctx.surfaceEl || containerEl;
    if (!surfaceEl || !surfaceEl.classList) return;
    const applyMeta = (meta) => {
      if (!meta || destroyed) return;
      const isContent = meta.surface === 'content';
      surfaceEl.classList.toggle('surface-content', isContent);
      surfaceEl.dataset.surface = isContent ? 'content' : 'chrome';
    };
    const meta = getChildMeta(activeChild.type);
    if (meta) {
      applyMeta(meta);
    } else {
      loadRegistry().then((reg) => {
        if (reg && typeof reg.getWidgetMeta === 'function') {
          applyMeta(reg.getWidgetMeta(activeChild.type));
        }
      });
    }
  }

  function ensureSlideElement(child) {
    let rec = childMounts.get(child.id);
    if (rec && rec.type === child.type) return rec;
    if (rec) {
      if (rec.instance && typeof rec.instance.destroy === 'function') {
        try { rec.instance.destroy(); } catch (_) {}
      }
      rec.slideEl.remove();
      childMounts.delete(child.id);
    }

    const slideEl = document.createElement('div');
    slideEl.className = 'smart-stack-slide';
    slideEl.id = `stack-slide-${currentWidget.id}-${child.id}`;
    slideEl.setAttribute('role', 'tabpanel');
    slideEl.hidden = true;
    viewport.appendChild(slideEl);

    rec = {
      slideEl,
      instance: null,
      type: child.type,
      mounting: false,
      token: Symbol(child.id),
    };
    childMounts.set(child.id, rec);
    return rec;
  }

  function mountActiveChildLazy(child) {
    if (!child || destroyed) return;
    const rec = ensureSlideElement(child);
    if (rec.instance || rec.mounting) {
      if (rec.instance && typeof rec.instance.update === 'function') {
        try {
          rec.instance.update(lastState, child.viewPrefs || {}, child);
        } catch (_) {}
      }
      return;
    }

    rec.mounting = true;
    const myToken = rec.token;

    const childCtx = {
      widgetId: child.id,
      type: child.type,
      viewPrefs: child.viewPrefs ? { ...child.viewPrefs } : {},
      store: ctx.store,
      surfaceEl: ctx.surfaceEl || containerEl,
      setViewPrefs: (patch) => {
        if (typeof ctx.setChildViewPrefs === 'function') {
          ctx.setChildViewPrefs(child.id, patch);
        } else if (typeof ctx.setViewPrefs === 'function') {
          // Local fallback updating child's viewPrefs inside stack
          child.viewPrefs = { ...(child.viewPrefs || {}), ...patch };
        }
      },
      openLightbox: (opts) => ctx.openLightbox?.(opts),
      openCommandPalette: () => ctx.openCommandPalette?.(),
      toggleZen: () => ctx.toggleZen?.(),
      isEditMode: () => Boolean(ctx.isEditMode?.()),
    };

    const loadFn = typeof ctx.loadWidgetModule === 'function'
      ? () => ctx.loadWidgetModule(child.type)
      : () => loadRegistry().then((reg) => reg?.loadWidgetModule?.(child.type));

    Promise.resolve()
      .then(loadFn)
      .then((mod) => {
        const latest = childMounts.get(child.id);
        if (destroyed || !latest || latest.token !== myToken) return;
        latest.mounting = false;
        const mountFn = mod && (mod.mount || mod.default);
        if (typeof mountFn === 'function') {
          latest.instance = mountFn(latest.slideEl, childCtx) || null;
          if (latest.instance && typeof latest.instance.update === 'function' && lastState) {
            const freshChild = children.find((c) => c.id === child.id) || child;
            latest.instance.update(lastState, freshChild.viewPrefs || {}, freshChild);
          }
        }
      })
      .catch((err) => {
        const latest = childMounts.get(child.id);
        if (latest && latest.token === myToken) latest.mounting = false;
        console.warn(`[SmartStack] Failed to lazy-mount child "${child.type}":`, err);
      });
  }

  function syncActiveLabel(activeChild) {
    if (!activeChild) {
      activeLabelEl.textContent = '';
      activeLabelEl.hidden = true;
      return;
    }
    const meta = getChildMeta(activeChild.type);
    const immediateName = meta?.name || meta?.title || activeChild.type;
    activeLabelEl.textContent = immediateName;
    activeLabelEl.hidden = false;
    viewport.setAttribute('aria-label', `${immediateName}（第 ${activeIndex + 1} / ${children.length} 页）`);
    if (!meta) {
      const targetId = activeChild.id;
      loadRegistry().then((reg) => {
        if (destroyed) return;
        const cur = children[activeIndex];
        if (!cur || cur.id !== targetId) return;
        const resolved = reg?.getWidgetMeta?.(cur.type);
        const resolvedName = resolved?.name || resolved?.title;
        if (resolvedName) {
          activeLabelEl.textContent = resolvedName;
          viewport.setAttribute('aria-label', `${resolvedName}（第 ${activeIndex + 1} / ${children.length} 页）`);
        }
      });
    }
  }

  function renderDots() {
    dotsBar.replaceChildren();
    if (children.length <= 1) {
      controlsBar.hidden = true;
      dotsBar.hidden = true;
      return;
    }
    controlsBar.hidden = false;
    dotsBar.hidden = false;

    const prevChild = children[(activeIndex - 1 + children.length) % children.length];
    const nextChild = children[(activeIndex + 1) % children.length];
    const prevName = prevChild ? (getChildMeta(prevChild.type)?.name || prevChild.type) : '';
    const nextName = nextChild ? (getChildMeta(nextChild.type)?.name || nextChild.type) : '';
    prevBtn.setAttribute('aria-label', prevName ? `切换到上一张：${prevName}` : '切换到上一张叠放组件');
    prevBtn.title = prevName ? `上一张：${prevName}` : '上一张';
    nextBtn.setAttribute('aria-label', nextName ? `切换到下一张：${nextName}` : '切换到下一张叠放组件');
    nextBtn.title = nextName ? `下一张：${nextName}` : '下一张';

    syncActiveLabel(children[activeIndex] || null);

    children.forEach((child, idx) => {
      const meta = getChildMeta(child.type);
      const childName = meta?.name || meta?.title || child.type;
      const isSelected = idx === activeIndex;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stack-dot-btn';
      if (isSelected) btn.classList.add('is-active');
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      btn.setAttribute('aria-controls', `stack-slide-${currentWidget.id}-${child.id}`);
      btn.setAttribute('aria-label', `切换到 ${childName}（第 ${idx + 1} / ${children.length} 页）`);
      btn.title = childName;
      btn.tabIndex = isSelected ? 0 : -1;

      const pip = document.createElement('span');
      pip.className = 'dot-pip';
      pip.setAttribute('aria-hidden', 'true');
      btn.appendChild(pip);

      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setActiveIndex(idx, { persist: true, announce: true });
      });

      dotsBar.appendChild(btn);
    });
  }

  function syncVisibleSlides() {
    const activeChild = children[activeIndex] || null;
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const rec = childMounts.get(child.id);
      if (rec) {
        rec.slideEl.hidden = i !== activeIndex;
      }
    }
    if (activeChild) {
      const rec = ensureSlideElement(activeChild);
      rec.slideEl.hidden = false;
      syncSurfaceTier(activeChild);
      mountActiveChildLazy(activeChild);
    }
    renderDots();
  }

  function setActiveIndex(nextIdx, { persist = true, announce = false, focusDot = false } = {}) {
    if (children.length === 0) return;
    const wrapped = ((nextIdx % children.length) + children.length) % children.length;
    if (wrapped === activeIndex && childMounts.get(children[wrapped]?.id)?.slideEl && !childMounts.get(children[wrapped]?.id)?.slideEl.hidden) {
      return;
    }
    activeIndex = wrapped;
    syncVisibleSlides();

    if (persist && typeof ctx.setViewPrefs === 'function') {
      ctx.setViewPrefs({ activeIndex });
    }

    if (focusDot) {
      const dotBtns = dotsBar.querySelectorAll('.stack-dot-btn');
      dotBtns[activeIndex]?.focus?.();
    }

    if (announce) {
      const activeChild = children[activeIndex];
      const meta = activeChild ? getChildMeta(activeChild.type) : null;
      const name = meta?.name || activeChild?.type || '';
      loadDialogUtils().then((mod) => {
        mod?.announceStatus?.(`叠放卡已切换至 ${name}（第 ${activeIndex + 1} / ${children.length} 页）`, { debounceMs: 120 });
      });
    }
  }

  // Non-interfering wheel page switching
  const onWheel = (e) => {
    if (children.length <= 1) return;
    if (ctx.isEditMode?.()) return;
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(delta) < 12) return;

    // Respect inner scroll containers (e.g. todo / memo / bookmarks list) while they can still scroll
    const scrollParent = e.target?.closest?.('.grid-widget-scroll');
    if (scrollParent && viewport.contains(scrollParent) && canScrollElement(scrollParent, e.deltaY)) {
      return;
    }

    const now = performance.now();
    if (now - lastWheelTs < WHEEL_SWITCH_COOLDOWN_MS) {
      e.preventDefault();
      return;
    }
    lastWheelTs = now;
    e.preventDefault();
    setActiveIndex(activeIndex + (delta > 0 ? 1 : -1), { persist: true, announce: true });
  };
  viewport.addEventListener('wheel', onWheel, { passive: false });

  // Keyboard switching on pagination tablist
  const onDotsKeyDown = (e) => {
    if (children.length <= 1) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(activeIndex + 1, { persist: true, announce: true, focusDot: true });
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(activeIndex - 1, { persist: true, announce: true, focusDot: true });
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActiveIndex(0, { persist: true, announce: true, focusDot: true });
    } else if (e.key === 'End') {
      e.preventDefault();
      setActiveIndex(children.length - 1, { persist: true, announce: true, focusDot: true });
    }
  };
  dotsBar.addEventListener('keydown', onDotsKeyDown);

  // Initial lazy render (mounts ONLY activeIndex child!)
  syncVisibleSlides();

  return {
    setActiveIndex(idx) {
      setActiveIndex(idx, { persist: true, announce: false });
    },

    update(state, viewPrefs, nextStackWidget) {
      if (destroyed) return;
      lastState = state || lastState;

      if (nextStackWidget && Array.isArray(nextStackWidget.children)) {
        const nextChildren = nextStackWidget.children;
        const nextIds = new Set(nextChildren.map((c) => c.id));

        // Destroy removed children
        for (const [cid, rec] of Array.from(childMounts.entries())) {
          if (!nextIds.has(cid)) {
            if (rec.instance && typeof rec.instance.destroy === 'function') {
              try { rec.instance.destroy(); } catch (_) {}
            }
            rec.slideEl.remove();
            childMounts.delete(cid);
          }
        }

        const structureChanged =
          nextChildren.length !== children.length ||
          nextChildren.some((c, i) => !children[i] || c.id !== children[i].id || c.type !== children[i].type);

        children = nextChildren.map((c) => ({ ...c, viewPrefs: c.viewPrefs ? { ...c.viewPrefs } : {} }));
        currentWidget = cloneWidget(nextStackWidget);

        const desiredIdx = viewPrefs && Number.isInteger(viewPrefs.activeIndex)
          ? viewPrefs.activeIndex
          : activeIndex;
        const clampedIdx = Math.max(0, Math.min(Math.max(0, children.length - 1), desiredIdx));

        if (structureChanged || clampedIdx !== activeIndex) {
          activeIndex = clampedIdx;
          syncVisibleSlides();
        }
      } else if (viewPrefs && Number.isInteger(viewPrefs.activeIndex)) {
        const clampedIdx = Math.max(0, Math.min(Math.max(0, children.length - 1), viewPrefs.activeIndex));
        if (clampedIdx !== activeIndex) {
          activeIndex = clampedIdx;
          syncVisibleSlides();
        }
      }

      // Update currently mounted active child with fresh store state
      const activeChild = children[activeIndex];
      if (activeChild) {
        const rec = childMounts.get(activeChild.id);
        if (rec && rec.instance && typeof rec.instance.update === 'function') {
          try {
            rec.instance.update(lastState, activeChild.viewPrefs || {}, activeChild);
          } catch (err) {
            console.warn(`[SmartStack] child update error (${activeChild.type}):`, err);
          }
        }
      }
    },

    destroy() {
      destroyed = true;
      viewport.removeEventListener('wheel', onWheel);
      dotsBar.removeEventListener('keydown', onDotsKeyDown);
      for (const rec of childMounts.values()) {
        if (rec.instance && typeof rec.instance.destroy === 'function') {
          try { rec.instance.destroy(); } catch (_) {}
        }
      }
      childMounts.clear();
      shell.remove();
    },
  };
}

export const mount = mountSmartStack;
