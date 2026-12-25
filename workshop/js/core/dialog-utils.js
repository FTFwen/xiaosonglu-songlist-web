/**
 * workshop/js/core/dialog-utils.js
 * Shared modern-web-guidance utilities for:
 *  - Safari `<dialog closedby="any">` light-dismiss fallback & `returnValue` hygiene
 *  - Runtime `canTransitionDisplay()` probe (Firefox bug 1882408) + `[data-closing]` top-layer exit
 *  - `[popover]` JS coordinate flip fallback when CSS Anchor Positioning is unsupported + `aria-expanded` sync
 *  - IME composition guard (Safari WebKit bug 165004) & global shortcut guard (`composedPath()[0]`)
 *  - Centralized `#desktop-a11y-status` debounced status announcements & accessible Toast with optional action
 */

let supportsDisplayTransitionCache;
let a11yTimer = null;
let toastTimer = null;
let activeViewTransition = null;

/**
 * Resilient wrapper around `document.startViewTransition`:
 *  - Skips animation cleanly when `prefers-reduced-motion: reduce`, `data-motion-paused="true"`,
 *    hidden tab, or unsupported browser.
 *  - Gracefully skips any in-flight concurrent transition so rapid toggling never piles up or
 *    surfaces unhandled `AbortError` / `InvalidStateError` promise rejections on `.ready` or `.finished`.
 *  - Guarantees `onSettled()` ALWAYS runs exactly once after the DOM update settles.
 *
 * @param {() => (void | Promise<void>)} updateFn
 * @param {() => void} [onSettled]
 * @returns {Promise<void>}
 */
export function safeViewTransition(updateFn, onSettled) {
  let settled = false;
  const runSettled = () => {
    if (settled) return;
    settled = true;
    if (typeof onSettled === 'function') {
      try {
        onSettled();
      } catch (err) {
        console.warn('[safeViewTransition] onSettled error:', err);
      }
    }
  };

  const runDirect = () => {
    try {
      const res = typeof updateFn === 'function' ? updateFn() : undefined;
      if (res && typeof res.then === 'function') {
        return Promise.resolve(res)
          .catch((err) => {
            console.warn('[safeViewTransition] update error:', err);
          })
          .finally(runSettled);
      }
    } catch (err) {
      console.warn('[safeViewTransition] update error:', err);
    }
    runSettled();
    return Promise.resolve();
  };

  if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function') {
    return runDirect();
  }

  let reducedMotion = false;
  try {
    reducedMotion = Boolean(
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch (_) {}

  const motionPaused = document.documentElement?.dataset?.motionPaused === 'true';
  if (reducedMotion || motionPaused || document.hidden) {
    return runDirect();
  }

  // Cancel any in-flight transition cleanly before starting the next one
  if (activeViewTransition) {
    try {
      activeViewTransition.skipTransition?.();
    } catch (_) {}
    activeViewTransition = null;
  }

  let transition;
  try {
    transition = document.startViewTransition(() => {
      if (typeof updateFn === 'function') {
        return updateFn();
      }
      return undefined;
    });
  } catch (_) {
    return runDirect();
  }

  activeViewTransition = transition;

  // Swallow expected AbortError / InvalidStateError rejections on rapid toggles
  if (transition.ready && typeof transition.ready.catch === 'function') {
    transition.ready.catch(() => {});
  }
  if (transition.updateCallbackDone && typeof transition.updateCallbackDone.catch === 'function') {
    transition.updateCallbackDone.catch(() => {});
  }

  const finishedPromise =
    transition.finished && typeof transition.finished.then === 'function'
      ? transition.finished
      : Promise.resolve();

  return finishedPromise
    .catch(() => {})
    .finally(() => {
      if (activeViewTransition === transition) {
        activeViewTransition = null;
      }
      runSettled();
    });
}

/**
 * Guard all Enter/keydown handlers against IME composition (including Safari WebKit bug 165004).
 */
export function isImeComposing(event) {
  if (!event) return false;
  return Boolean(event.isComposing || event.keyCode === 229 || event.which === 229);
}

/**
 * Detect whether the keyboard event originated from an editable control using `composedPath()[0]`.
 */
export function isEditableTarget(event) {
  if (!event) return false;
  const path = typeof event.composedPath === 'function' ? event.composedPath() : null;
  const target = (path && path.length > 0 ? path[0] : event.target) || null;
  if (!target || typeof target !== 'object') return false;

  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;

  if (typeof target.closest === 'function') {
    if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="textbox"]')) {
      return true;
    }
  }
  return false;
}

/**
 * Guard single-key global shortcuts (`E`, `Z`, `/`): ignore when composing, modifier held,
 * focused inside an editable target, or any modal `<dialog>` is open.
 */
export function shouldIgnoreGlobalShortcut(event) {
  if (!event) return true;
  if (isImeComposing(event)) return true;
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  if (isEditableTarget(event)) return true;
  if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return true;
  return false;
}

/**
 * Announce a polite screen-reader status update through the single `#desktop-a11y-status` region.
 * Default debounce: 450ms per §4.3.
 */
export function announceStatus(text, { debounceMs = 450 } = {}) {
  if (typeof document === 'undefined') return;
  const msg = String(text || '').trim();
  if (!msg) return;

  const commit = () => {
    const region = document.getElementById('desktop-a11y-status');
    if (!region) return;
    // Clear then set so repeated identical messages are still announced
    region.textContent = '';
    requestAnimationFrame(() => {
      region.textContent = msg;
    });
  };

  if (a11yTimer) {
    clearTimeout(a11yTimer);
    a11yTimer = null;
  }
  if (debounceMs <= 0) {
    commit();
  } else {
    a11yTimer = setTimeout(() => {
      a11yTimer = null;
      commit();
    }, debounceMs);
  }
}

/**
 * Display a lightweight non-blocking toast (with optional Undo/action button).
 * Uses safe DOM creation (`textContent`), never `innerHTML`.
 */
export function showToast(msg, opts = {}) {
  if (typeof document === 'undefined' || !document.body) return;
  const text = String(msg || '').trim();
  if (!text) return;

  const {
    duration = 2800,
    actionLabel = '',
    onAction = null,
    tone = 'default',
  } = opts && typeof opts === 'object' ? opts : {};

  let toast = document.getElementById('globalToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'globalToast';
    toast.className = 'global-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('popover', 'manual');
    document.body.appendChild(toast);
  }

  toast.dataset.tone = tone;
  toast.replaceChildren();

  const textSpan = document.createElement('span');
  textSpan.className = 'global-toast-text';
  textSpan.textContent = text;
  toast.appendChild(textSpan);

  const hideToast = () => {
    toast.classList.remove('show');
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    try {
      if (toast.matches(':popover-open') && typeof toast.hidePopover === 'function') {
        toast.hidePopover();
      }
    } catch (_) {}
  };

  if (actionLabel && typeof onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'global-toast-action';
    btn.textContent = actionLabel;
    btn.addEventListener('click', () => {
      hideToast();
      try {
        onAction();
      } catch (err) {
        console.warn('[Toast] action failed:', err);
      }
    });
    toast.appendChild(btn);
  }

  try {
    if (typeof toast.showPopover === 'function' && !toast.matches(':popover-open')) {
      toast.showPopover();
    }
  } catch (_) {}
  toast.classList.add('show');

  if (toastTimer) clearTimeout(toastTimer);
  const effectiveDuration = actionLabel ? Math.max(duration, 4500) : duration;
  toastTimer = setTimeout(hideToast, effectiveDuration);
}

/**
 * Runtime probe for genuine discrete `display` transition support.
 * Correctly returns `false` on Firefox 129+ (bug 1882408), which parses `allow-discrete`
 * without actually keeping `display` visible during exit.
 */
export function canTransitionDisplay() {
  if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !document.body ||
    !window.CSS ||
    typeof window.CSS.supports !== 'function' ||
    !window.CSS.supports('transition-behavior', 'allow-discrete')
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransitionCache;
}

function supportsTopLayerExit() {
  return Boolean(
    typeof window !== 'undefined' &&
    window.CSS &&
    typeof window.CSS.supports === 'function' &&
    window.CSS.supports('overlay', 'auto') &&
    canTransitionDisplay()
  );
}

async function waitClosingAnimations(el, timeoutMs = 450) {
  if (!el || typeof el.getAnimations !== 'function') return;
  const animations = el.getAnimations({ subtree: true });
  if (animations.length === 0) return;
  await Promise.race([
    Promise.allSettled(animations.map((a) => a.finished)),
    new Promise((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

/**
 * Close a `[popover]` element with exit animation fallback when `overlay` or discrete `display`
 * transitions are unsupported (Firefox / Safari).
 */
export async function closePopoverAnimated(popoverEl) {
  if (!popoverEl) return;
  let isOpen = false;
  try {
    isOpen = popoverEl.matches(':popover-open') || popoverEl.classList.contains(':popover-open');
  } catch (_) {
    isOpen = popoverEl.classList.contains(':popover-open');
  }
  if (!isOpen) return;

  if (!supportsTopLayerExit()) {
    popoverEl.setAttribute('data-closing', '');
    await waitClosingAnimations(popoverEl, 450);
    if (!popoverEl.hasAttribute('data-closing')) return;
    popoverEl.removeAttribute('data-closing');
  }

  if (typeof popoverEl.hidePopover === 'function') {
    try {
      popoverEl.hidePopover();
    } catch (_) {}
  }
}

/**
 * Close a `<dialog>` element with exit animation fallback when `overlay` or discrete `display`
 * transitions are unsupported.
 */
export async function closeDialogAnimated(dialogEl, returnValue) {
  if (!dialogEl || !dialogEl.open) return;

  if (!supportsTopLayerExit()) {
    dialogEl.setAttribute('data-closing', '');
    await waitClosingAnimations(dialogEl, 450);
    if (!dialogEl.hasAttribute('data-closing')) return;
    dialogEl.removeAttribute('data-closing');
  }

  if (typeof dialogEl.close === 'function' && dialogEl.open) {
    if (returnValue !== undefined) dialogEl.close(returnValue);
    else dialogEl.close();
  }
}

function isPointerOutsideRect(event, el) {
  const r = el.getBoundingClientRect();
  return (
    event.clientX < r.left ||
    event.clientX > r.right ||
    event.clientY < r.top ||
    event.clientY > r.bottom
  );
}

/**
 * Enhance a native `<dialog>` element per modern-web-guidance:
 *  - Safari `closedby="any"` light-dismiss fallback (requires press + release outside rect)
 *  - Resets `dialog.returnValue = ''` after `close` listeners finish reading it
 *  - Smooth exit animation fallback on `cancel` when native top-layer exit is unsupported
 */
export function setupDialogEnhancements(dialogEl) {
  if (!dialogEl || dialogEl.dataset.xslDialogEnhanced === 'true') return () => {};
  dialogEl.dataset.xslDialogEnhanced = 'true';

  const cleanups = [];

  // Reset stale returnValue right after synchronous close listeners read it
  const onClose = () => {
    dialogEl.removeAttribute('data-closing');
    queueMicrotask(() => {
      try {
        dialogEl.returnValue = '';
      } catch (_) {}
    });
  };
  dialogEl.addEventListener('close', onClose);
  cleanups.push(() => dialogEl.removeEventListener('close', onClose));

  // Safari fallback for `closedby="any"`
  const supportsClosedBy =
    typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

  if (!supportsClosedBy) {
    let pressedOutside = false;
    const onPointerDown = (e) => {
      if (dialogEl.getAttribute('closedby') !== 'any') {
        pressedOutside = false;
        return;
      }
      pressedOutside = isPointerOutsideRect(e, dialogEl);
    };
    const onPointerUp = (e) => {
      if (dialogEl.getAttribute('closedby') !== 'any') return;
      if (pressedOutside && isPointerOutsideRect(e, dialogEl)) {
        pressedOutside = false;
        closeDialogAnimated(dialogEl);
      } else {
        pressedOutside = false;
      }
    };
    dialogEl.addEventListener('pointerdown', onPointerDown);
    dialogEl.addEventListener('pointerup', onPointerUp);
    cleanups.push(() => {
      dialogEl.removeEventListener('pointerdown', onPointerDown);
      dialogEl.removeEventListener('pointerup', onPointerUp);
    });
  }

  return () => {
    cleanups.forEach((fn) => fn());
    delete dialogEl.dataset.xslDialogEnhanced;
  };
}

let popoverAnchorSeq = 0;

function getNativeAnchorConfig(placement, gap) {
  switch (placement) {
    case 'bottom-end':
      return {
        area: 'block-end span-inline-start',
        fallbacks: 'flip-block, flip-inline, flip-block flip-inline',
        margin: `${gap}px 0 0 0`,
        origin: 'top right',
      };
    case 'top-start':
      return {
        area: 'block-start span-inline-end',
        fallbacks: 'flip-block, flip-inline, flip-block flip-inline',
        margin: `0 0 ${gap}px 0`,
        origin: 'bottom left',
      };
    case 'top-end':
      return {
        area: 'block-start span-inline-start',
        fallbacks: 'flip-block, flip-inline, flip-block flip-inline',
        margin: `0 0 ${gap}px 0`,
        origin: 'bottom right',
      };
    case 'right-start':
      return {
        area: 'inline-end span-block-end',
        fallbacks: 'flip-inline, flip-block, flip-inline flip-block',
        margin: `0 0 0 ${gap}px`,
        origin: 'top left',
      };
    case 'right-end':
      return {
        area: 'inline-end span-block-start',
        fallbacks: 'flip-inline, flip-block, flip-inline flip-block',
        margin: `0 0 0 ${gap}px`,
        origin: 'bottom left',
      };
    case 'left-start':
      return {
        area: 'inline-start span-block-end',
        fallbacks: 'flip-inline, flip-block, flip-inline flip-block',
        margin: `0 ${gap}px 0 0`,
        origin: 'top right',
      };
    case 'left-end':
      return {
        area: 'inline-start span-block-start',
        fallbacks: 'flip-inline, flip-block, flip-inline flip-block',
        margin: `0 ${gap}px 0 0`,
        origin: 'bottom right',
      };
    case 'bottom-start':
    default:
      return {
        area: 'block-end span-inline-end',
        fallbacks: 'flip-block, flip-inline, flip-block flip-inline',
        margin: `${gap}px 0 0 0`,
        origin: 'top left',
      };
  }
}

/**
 * Bind a `[popover]` panel to its trigger button:
 *  - Syncs `aria-expanded` on the trigger via `toggle` event (fills invokers-polyfill ARIA gap)
 *  - Assigns an explicit unique `--xsl-pop-anchor-<n>` via `anchor-name` / `position-anchor`
 *    whenever CSS Anchor Positioning is supported so programmatic `.showPopover()` calls never
 *    detach to viewport origin on Chrome 129+
 *  - Supports static or dynamic (`() => placement`) placements including `'right-start'` / `'right-end'`
 *  - Provides viewport-aware coordinate flip fallback on browsers lacking CSS Anchor Positioning
 */
export function setupPopoverPositioning(triggerEl, popoverEl, opts = {}) {
  if (!triggerEl || !popoverEl) return () => {};

  const {
    placement = 'bottom-start', // 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start' | 'right-end' | 'left-start' | 'left-end' | () => string
    gap = 8,
    viewportPadding = 12,
  } = opts;

  const supportsAnchorName = Boolean(
    typeof window !== 'undefined' &&
    window.CSS &&
    typeof window.CSS.supports === 'function' &&
    window.CSS.supports('anchor-name', '--a')
  );

  const hasNativeAnchor = Boolean(
    supportsAnchorName &&
    window.CSS.supports('position-area', 'block-end')
  );

  let anchorIdent = '';
  let ownsTriggerAnchorName = false;

  function resolvePlacement() {
    if (typeof placement === 'function') {
      const dynamic = placement();
      if (typeof dynamic === 'string' && dynamic) return dynamic;
    }
    if (popoverEl.dataset?.placement) {
      return popoverEl.dataset.placement;
    }
    return typeof placement === 'string' && placement ? placement : 'bottom-start';
  }

  function applyNativeAnchorBinding() {
    if (!supportsAnchorName) return;
    const existing = triggerEl.style.getPropertyValue('anchor-name').trim();
    if (existing) {
      anchorIdent = existing;
    } else {
      popoverAnchorSeq += 1;
      anchorIdent = `--xsl-pop-anchor-${popoverAnchorSeq}`;
      triggerEl.style.setProperty('anchor-name', anchorIdent);
      ownsTriggerAnchorName = true;
    }
    popoverEl.style.setProperty('position-anchor', anchorIdent);

    if (hasNativeAnchor) {
      const activePlacement = resolvePlacement();
      const cfg = getNativeAnchorConfig(activePlacement, gap);
      popoverEl.style.setProperty('inset', 'auto');
      popoverEl.style.setProperty('position-area', cfg.area);
      popoverEl.style.setProperty('position-try-fallbacks', cfg.fallbacks);
      popoverEl.style.setProperty('margin', cfg.margin);
      popoverEl.style.setProperty('--origin', cfg.origin);
    }
  }

  function clearNativeAnchorBinding() {
    if (!supportsAnchorName) return;
    if (anchorIdent && popoverEl.style.getPropertyValue('position-anchor').trim() === anchorIdent) {
      popoverEl.style.removeProperty('position-anchor');
    }
    if (hasNativeAnchor) {
      popoverEl.style.removeProperty('inset');
      popoverEl.style.removeProperty('position-area');
      popoverEl.style.removeProperty('position-try-fallbacks');
      popoverEl.style.removeProperty('margin');
    }
    if (ownsTriggerAnchorName && anchorIdent && triggerEl.style.getPropertyValue('anchor-name').trim() === anchorIdent) {
      triggerEl.style.removeProperty('anchor-name');
    }
    ownsTriggerAnchorName = false;
  }

  applyNativeAnchorBinding();

  function positionFallback() {
    if (hasNativeAnchor) return;
    if (!triggerEl.isConnected || !popoverEl.isConnected) return;

    const trigRect = triggerEl.getBoundingClientRect();
    const popRect = popoverEl.getBoundingClientRect();
    const popW = popRect.width || popoverEl.offsetWidth || 220;
    const popH = popRect.height || popoverEl.offsetHeight || 160;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const activePlacement = resolvePlacement();
    let left;
    let top;
    let originX;
    let originY;

    if (activePlacement.startsWith('right') || activePlacement.startsWith('left')) {
      const preferLeft = activePlacement.startsWith('left');
      const preferEnd = activePlacement.endsWith('end');

      left = preferLeft ? trigRect.left - popW - gap : trigRect.right + gap;
      originX = preferLeft ? 'right' : 'left';
      if (!preferLeft && left + popW > vw - viewportPadding && trigRect.left - popW - gap >= viewportPadding) {
        left = trigRect.left - popW - gap;
        originX = 'right';
      } else if (preferLeft && left < viewportPadding && trigRect.right + popW + gap <= vw - viewportPadding) {
        left = trigRect.right + gap;
        originX = 'left';
      }
      left = Math.max(viewportPadding, Math.min(left, vw - popW - viewportPadding));

      top = preferEnd ? trigRect.bottom - popH : trigRect.top;
      originY = preferEnd ? 'bottom' : 'top';
      if (!preferEnd && top + popH > vh - viewportPadding) {
        top = trigRect.bottom - popH;
        originY = 'bottom';
      } else if (preferEnd && top < viewportPadding) {
        top = trigRect.top;
        originY = 'top';
      }
      top = Math.max(viewportPadding, Math.min(top, vh - popH - viewportPadding));
    } else {
      const preferTop = activePlacement.startsWith('top');
      const preferEnd = activePlacement.endsWith('end');

      top = preferTop ? trigRect.top - popH - gap : trigRect.bottom + gap;
      originY = preferTop ? 'bottom' : 'top';
      if (!preferTop && top + popH > vh - viewportPadding && trigRect.top - popH - gap >= viewportPadding) {
        top = trigRect.top - popH - gap;
        originY = 'bottom';
      } else if (preferTop && top < viewportPadding && trigRect.bottom + popH + gap <= vh - viewportPadding) {
        top = trigRect.bottom + gap;
        originY = 'top';
      }
      top = Math.max(viewportPadding, Math.min(top, vh - popH - viewportPadding));

      left = preferEnd ? trigRect.right - popW : trigRect.left;
      originX = preferEnd ? 'right' : 'left';
      if (!preferEnd && left + popW > vw - viewportPadding) {
        left = trigRect.right - popW;
        originX = 'right';
      } else if (preferEnd && left < viewportPadding) {
        left = trigRect.left;
        originX = 'left';
      }
      left = Math.max(viewportPadding, Math.min(left, vw - popW - viewportPadding));
    }

    popoverEl.style.position = 'fixed';
    popoverEl.style.inset = 'auto';
    popoverEl.style.margin = '0';
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
    popoverEl.style.setProperty('--origin', `${originY} ${originX}`);
  }

  function clearFallbackStyles() {
    if (hasNativeAnchor) return;
    popoverEl.style.left = '';
    popoverEl.style.top = '';
    popoverEl.style.position = '';
    popoverEl.style.inset = '';
    popoverEl.style.margin = '';
  }

  const onViewportChange = () => {
    try {
      if (popoverEl.matches(':popover-open')) positionFallback();
    } catch (_) {}
  };

  const onBeforeToggle = (e) => {
    if (e.newState === 'open') {
      popoverEl.removeAttribute('data-closing');
      if (hasNativeAnchor) {
        applyNativeAnchorBinding();
      } else {
        requestAnimationFrame(positionFallback);
      }
    }
  };

  const onToggle = (e) => {
    const isOpen = e.newState === 'open';
    triggerEl.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (isOpen) {
      if (hasNativeAnchor) {
        applyNativeAnchorBinding();
      } else {
        positionFallback();
        window.addEventListener('resize', onViewportChange, { passive: true });
        window.addEventListener('scroll', onViewportChange, { passive: true, capture: true });
      }
    } else {
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
      clearFallbackStyles();
    }
  };

  triggerEl.setAttribute('aria-expanded', 'false');
  popoverEl.addEventListener('beforetoggle', onBeforeToggle);
  popoverEl.addEventListener('toggle', onToggle);

  return () => {
    popoverEl.removeEventListener('beforetoggle', onBeforeToggle);
    popoverEl.removeEventListener('toggle', onToggle);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);
    clearFallbackStyles();
    clearNativeAnchorBinding();
  };
}
