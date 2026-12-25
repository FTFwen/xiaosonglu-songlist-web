/**
 * workshop/js/grid/engine.js
 * 24x12 Magnetic Micro-Grid Engine & Deterministic 4-Tier Anti-Avalanche Collision Solver.
 *
 * Pure exports (`resolvePlacement`, `resolveResize`, `rectsOverlap`, `sortWidgetsReadingOrder`,
 * `computeLisIndices`) have ZERO DOM or browser-only top-level dependencies so Node unit tests
 * can import and verify grid invariants directly.
 *
 * Runtime dependencies (`#core/store`, `#core/dialog-utils`, `#widgets/registry`,
 * `#grid/smart-stack`, `#grid/keyboard-nav`) are loaded via native importmap specifiers inside
 * `GridEngine` so browser modules share a single cache-busted instance.
 */

export const GRID_COLS = 24;
export const GRID_ROWS = 12;

const MAX_NUDGE_DISTANCE = 4;
const MAX_RESIZE_NUDGE_DISTANCE = 3;
const DRAG_THRESHOLD_PX = 4;
const SNAP_GUIDE_THRESHOLD_PX = 10;
const STACK_HOVER_MS = 350;
const FLIP_DURATION_MS = 320;
const DIR_TIE_ORDER = ['down', 'right', 'left', 'up'];

// Critically damped zero-overshoot settle curve (~320ms)
const SETTLE_EASING_LINEAR =
  'linear(0, 0.008, 0.032 2%, 0.129 4.5%, 0.432 10.5%, 0.675 16.5%, 0.824 23%, 0.912 31%, 0.961 41%, 0.985 53%, 0.996 70%, 1)';
const SETTLE_EASING_FALLBACK = 'cubic-bezier(0.22, 1, 0.36, 1)';

// ============================================================================
// Pure Geometry & Cloning Helpers
// ============================================================================

function clampInt(val, min, max) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function cloneWidget(widget) {
  if (!widget || typeof widget !== 'object') return widget;
  const copy = {
    ...widget,
    viewPrefs: widget.viewPrefs ? { ...widget.viewPrefs } : {},
  };
  if (Array.isArray(widget.children)) {
    copy.children = widget.children.map((child) => ({
      ...child,
      viewPrefs: child && child.viewPrefs ? { ...child.viewPrefs } : {},
    }));
  }
  return copy;
}

export function isInsideGrid(rect) {
  if (!rect) return false;
  return (
    rect.w >= 1 &&
    rect.h >= 1 &&
    rect.x >= 1 &&
    rect.y >= 1 &&
    rect.x + rect.w - 1 <= GRID_COLS &&
    rect.y + rect.h - 1 <= GRID_ROWS
  );
}

export function clampRect(rect) {
  const w = clampInt(rect.w, 1, GRID_COLS);
  const h = clampInt(rect.h, 1, GRID_ROWS);
  const x = clampInt(rect.x, 1, GRID_COLS - w + 1);
  const y = clampInt(rect.y, 1, GRID_ROWS - h + 1);
  return { x, y, w, h };
}

export function rectsOverlap(a, b) {
  if (!a || !b) return false;
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

function overlapArea(a, b) {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

function overlapsAny(rect, list) {
  for (let i = 0; i < list.length; i += 1) {
    if (rectsOverlap(rect, list[i])) return true;
  }
  return false;
}

function normalizeSpanEntry(span) {
  if (!span) return null;
  if (Array.isArray(span) && span.length >= 2) {
    const w = clampInt(span[0], 1, GRID_COLS);
    const h = clampInt(span[1], 1, GRID_ROWS);
    return { w, h };
  }
  if (typeof span === 'string') {
    const match = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(span.trim());
    if (match) {
      return {
        w: clampInt(match[1], 1, GRID_COLS),
        h: clampInt(match[2], 1, GRID_ROWS),
      };
    }
    return null;
  }
  if (typeof span === 'object' && span.w != null && span.h != null) {
    return {
      w: clampInt(span.w, 1, GRID_COLS),
      h: clampInt(span.h, 1, GRID_ROWS),
    };
  }
  return null;
}

function buildPreferredDirOrder(intent = {}) {
  const preferred = [];
  if (intent && typeof intent.preferredDir === 'string' && DIR_TIE_ORDER.includes(intent.preferredDir)) {
    preferred.push(intent.preferredDir);
  }
  const dx = Number(intent?.dx || 0);
  const dy = Number(intent?.dy || 0);
  if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) {
    const horiz = dx > 0 ? 'right' : dx < 0 ? 'left' : null;
    const vert = dy > 0 ? 'down' : dy < 0 ? 'up' : null;
    if (Math.abs(dx) >= Math.abs(dy)) {
      if (horiz && !preferred.includes(horiz)) preferred.push(horiz);
      if (vert && !preferred.includes(vert)) preferred.push(vert);
    } else {
      if (vert && !preferred.includes(vert)) preferred.push(vert);
      if (horiz && !preferred.includes(horiz)) preferred.push(horiz);
    }
  }
  for (const dir of DIR_TIE_ORDER) {
    if (!preferred.includes(dir)) preferred.push(dir);
  }
  return preferred;
}

function applyRectMap(baseLayout, rectUpdates) {
  return baseLayout.map((item) => {
    const cloned = cloneWidget(item);
    const upd = rectUpdates.get(cloned.id);
    if (upd) {
      cloned.x = upd.x;
      cloned.y = upd.y;
      cloned.w = upd.w;
      cloned.h = upd.h;
    }
    return cloned;
  });
}

function buildOrthogonalNudges(blocker, obstacle, fixedObstacles, maxDist, dirOrder, allowedDirs = null) {
  const raw = [
    { dir: 'right', x: obstacle.x + obstacle.w, y: blocker.y, w: blocker.w, h: blocker.h },
    { dir: 'left', x: obstacle.x - blocker.w, y: blocker.y, w: blocker.w, h: blocker.h },
    { dir: 'down', x: blocker.x, y: obstacle.y + obstacle.h, w: blocker.w, h: blocker.h },
    { dir: 'up', x: blocker.x, y: obstacle.y - blocker.h, w: blocker.w, h: blocker.h },
  ];

  const valid = [];
  for (const cand of raw) {
    if (allowedDirs && !allowedDirs.includes(cand.dir)) continue;
    if (!isInsideGrid(cand)) continue;
    const dist = Math.abs(cand.x - blocker.x) + Math.abs(cand.y - blocker.y);
    if (dist <= 0 || dist > maxDist) continue;
    if (overlapsAny(cand, fixedObstacles)) continue;
    const dirRank = dirOrder.indexOf(cand.dir);
    valid.push({ ...cand, dist, dirRank: dirRank === -1 ? 99 : dirRank });
  }

  valid.sort((a, b) => a.dist - b.dist || a.dirRank - b.dirRank);
  return valid;
}

function solveDepth1Nudge(colliders, targetRect, others, maxDist, intent, allowedDirs = null) {
  if (colliders.length === 0 || colliders.length > 2) return null;

  const colliderIds = new Set(colliders.map((c) => c.id));
  const bystanders = others.filter((o) => !colliderIds.has(o.id));
  const fixedObstacles = [targetRect, ...bystanders];
  const dirOrder = buildPreferredDirOrder(intent);

  // Deterministic ordering: overlap area DESC, y ASC, x ASC, id ASC
  const sorted = [...colliders].sort((a, b) => {
    const areaDiff = overlapArea(b, targetRect) - overlapArea(a, targetRect);
    if (areaDiff !== 0) return areaDiff;
    if (a.y !== b.y) return a.y - b.y;
    if (a.x !== b.x) return a.x - b.x;
    return String(a.id).localeCompare(String(b.id));
  });

  if (sorted.length === 1) {
    const cands = buildOrthogonalNudges(sorted[0], targetRect, fixedObstacles, maxDist, dirOrder, allowedDirs);
    if (cands.length === 0) return null;
    return new Map([[sorted[0].id, { x: cands[0].x, y: cands[0].y, w: cands[0].w, h: cands[0].h }]]);
  }

  // Exact optimal pair search for C.length === 2 (<= 16 pairs, zero cascading domino!)
  const cands0 = buildOrthogonalNudges(sorted[0], targetRect, fixedObstacles, maxDist, dirOrder, allowedDirs);
  const cands1 = buildOrthogonalNudges(sorted[1], targetRect, fixedObstacles, maxDist, dirOrder, allowedDirs);
  if (cands0.length === 0 || cands1.length === 0) return null;

  let bestPair = null;
  for (let i = 0; i < cands0.length; i += 1) {
    for (let j = 0; j < cands1.length; j += 1) {
      const a = cands0[i];
      const b = cands1[j];
      if (rectsOverlap(a, b)) continue;
      const totalDist = a.dist + b.dist;
      const score = [totalDist, a.dist, a.dirRank, b.dirRank];
      if (!bestPair || compareTuples(score, bestPair.score) < 0) {
        bestPair = { a, b, score };
      }
    }
  }

  if (!bestPair) return null;
  return new Map([
    [sorted[0].id, { x: bestPair.a.x, y: bestPair.a.y, w: bestPair.a.w, h: bestPair.a.h }],
    [sorted[1].id, { x: bestPair.b.x, y: bestPair.b.y, w: bestPair.b.w, h: bestPair.b.h }],
  ]);
}

function compareTuples(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * Pure deterministic 4-tier anti-avalanche placement solver.
 * Always computes against the frozen `baseLayout` (zero live-preview drift) and guarantees
 * pairwise zero overlap + strict [1..24]x[1..12] bounds whenever `valid === true`.
 *
 * @param {Array<object>} baseLayout
 * @param {string} activeId
 * @param {{ x: number, y: number, w?: number, h?: number }} targetRect
 * @param {{ dx?: number, dy?: number, preferredDir?: string }} [intent]
 * @returns {{ valid: boolean, tier: number, widgets: Array<object>, rect: object|null, movedIds: string[] }}
 */
export function resolvePlacement(baseLayout, activeId, targetRect, intent = {}) {
  const list = Array.isArray(baseLayout) ? baseLayout : [];
  const active = list.find((item) => item && item.id === activeId);
  if (!active || !targetRect) {
    return {
      valid: false,
      tier: -1,
      widgets: list.map(cloneWidget),
      rect: null,
      movedIds: [],
    };
  }

  const originRect = { x: active.x, y: active.y, w: active.w, h: active.h };
  const clampedTarget = clampRect({
    x: targetRect.x,
    y: targetRect.y,
    w: targetRect.w ?? active.w,
    h: targetRect.h ?? active.h,
  });

  const others = list.filter((item) => item.id !== activeId);
  const colliders = others.filter((item) => rectsOverlap(clampedTarget, item));

  // Tier 0: Empty Drop
  if (colliders.length === 0) {
    const updates = new Map([[activeId, clampedTarget]]);
    const moved = clampedTarget.x !== originRect.x || clampedTarget.y !== originRect.y ||
      clampedTarget.w !== originRect.w || clampedTarget.h !== originRect.h;
    return {
      valid: true,
      tier: 0,
      widgets: applyRectMap(list, updates),
      rect: clampedTarget,
      movedIds: moved ? [activeId] : [],
    };
  }

  // Tier 1: 1-to-1 In-Place Swap (preserves whitespace topology 100%)
  if (colliders.length === 1) {
    const targetB = colliders[0];
    const bSwap = clampRect({
      x: originRect.x,
      y: originRect.y,
      w: targetB.w,
      h: targetB.h,
    });
    const bystanders = others.filter((item) => item.id !== targetB.id);
    if (!rectsOverlap(bSwap, clampedTarget) && !overlapsAny(bSwap, bystanders)) {
      const updates = new Map([
        [activeId, clampedTarget],
        [targetB.id, bSwap],
      ]);
      return {
        valid: true,
        tier: 1,
        widgets: applyRectMap(list, updates),
        rect: clampedTarget,
        movedIds: [activeId, targetB.id],
      };
    }
  }

  // Tier 2: Depth-1 Local Orthogonal Nudge (C.length <= 2, |Delta| <= 4, NO cascading domino)
  if (colliders.length <= 2) {
    const nudgeMap = solveDepth1Nudge(colliders, clampedTarget, others, MAX_NUDGE_DISTANCE, intent);
    if (nudgeMap) {
      const updates = new Map([[activeId, clampedTarget], ...nudgeMap.entries()]);
      return {
        valid: true,
        tier: 2,
        widgets: applyRectMap(list, updates),
        rect: clampedTarget,
        movedIds: [activeId, ...nudgeMap.keys()],
      };
    }
  }

  // Tier 3: Manhattan radius-2 empty snap fallback
  const dirOrder = buildPreferredDirOrder(intent);
  for (let radius = 1; radius <= 2; radius += 1) {
    const candidates = [];
    for (let dx = -radius; dx <= radius; dx += 1) {
      const rem = radius - Math.abs(dx);
      const dyValues = rem === 0 ? [0] : [-rem, rem];
      for (const dy of dyValues) {
        const cand = {
          x: clampedTarget.x + dx,
          y: clampedTarget.y + dy,
          w: clampedTarget.w,
          h: clampedTarget.h,
        };
        if (!isInsideGrid(cand)) continue;
        if (overlapsAny(cand, others)) continue;
        const primaryDir =
          Math.abs(dy) >= Math.abs(dx)
            ? dy > 0 ? 'down' : 'up'
            : dx > 0 ? 'right' : 'left';
        const dirRank = dirOrder.indexOf(primaryDir);
        const euclid = Math.hypot(dx, dy);
        candidates.push({ cand, euclid, dirRank: dirRank === -1 ? 99 : dirRank, dy, dx });
      }
    }
    if (candidates.length > 0) {
      candidates.sort(
        (a, b) =>
          a.euclid - b.euclid ||
          a.dirRank - b.dirRank ||
          a.dy - b.dy ||
          a.dx - b.dx
      );
      const best = candidates[0].cand;
      const updates = new Map([[activeId, best]]);
      return {
        valid: true,
        tier: 3,
        widgets: applyRectMap(list, updates),
        rect: best,
        movedIds: [activeId],
      };
    }
  }

  // Reject: caller displays berry-red invalid ghost & settles back to originRect
  return {
    valid: false,
    tier: -1,
    widgets: list.map(cloneWidget),
    rect: originRect,
    movedIds: [],
  };
}

/**
 * Pure deterministic resize solver with supportedSpans snapping, boundary clamping,
 * left/up edge-borrow (without bumping left/up neighbors), and right/down Depth-1 nudge (|Delta| <= 3).
 *
 * @param {Array<object>} baseLayout
 * @param {string} activeId
 * @param {{ w: number, h: number } | [number, number]} targetSpan
 * @param {Array<[number, number] | { w: number, h: number } | string>} supportedSpans
 * @returns {{ valid: boolean, rect: object|null, span: [number, number]|null, widgets: Array<object>, movedIds: string[] }}
 */
export function resolveResize(baseLayout, activeId, targetSpan, supportedSpans) {
  const list = Array.isArray(baseLayout) ? baseLayout : [];
  const active = list.find((item) => item && item.id === activeId);
  if (!active) {
    return {
      valid: false,
      rect: null,
      span: null,
      widgets: list.map(cloneWidget),
      movedIds: [],
    };
  }

  const originRect = { x: active.x, y: active.y, w: active.w, h: active.h };
  const desired = normalizeSpanEntry(targetSpan) || { w: active.w, h: active.h };

  const normalizedSpans = (Array.isArray(supportedSpans) ? supportedSpans : [])
    .map(normalizeSpanEntry)
    .filter(Boolean);

  if (normalizedSpans.length === 0) {
    normalizedSpans.push({ w: active.w, h: active.h });
  }

  // Deduplicate spans while keeping deterministic order
  const uniqueSpans = [];
  const seen = new Set();
  for (const s of normalizedSpans) {
    const key = `${s.w}x${s.h}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueSpans.push(s);
    }
  }

  // Pick nearest allowed span by Euclidean distance to desired (w, h)
  uniqueSpans.sort((a, b) => {
    const distA = Math.hypot(a.w - desired.w, a.h - desired.h);
    const distB = Math.hypot(b.w - desired.w, b.h - desired.h);
    if (Math.abs(distA - distB) > 1e-9) return distA - distB;
    const areaDeltaA = Math.abs(a.w * a.h - desired.w * desired.h);
    const areaDeltaB = Math.abs(b.w * b.h - desired.w * desired.h);
    if (areaDeltaA !== areaDeltaB) return areaDeltaA - areaDeltaB;
    return a.w - b.w || a.h - b.h;
  });

  const snapped = uniqueSpans[0];
  if (snapped.w === active.w && snapped.h === active.h) {
    return {
      valid: true,
      rect: originRect,
      span: [snapped.w, snapped.h],
      widgets: list.map(cloneWidget),
      movedIds: [],
    };
  }

  // Boundary clamp + left/up edge-borrow
  const maxWFromOrigin = GRID_COLS + 1 - active.x;
  const maxHFromOrigin = GRID_ROWS + 1 - active.y;
  const borrowedX = snapped.w > maxWFromOrigin ? GRID_COLS + 1 - snapped.w : active.x;
  const borrowedY = snapped.h > maxHFromOrigin ? GRID_ROWS + 1 - snapped.h : active.y;

  const candRect = { x: borrowedX, y: borrowedY, w: snapped.w, h: snapped.h };
  if (!isInsideGrid(candRect)) {
    return {
      valid: false,
      rect: originRect,
      span: [active.w, active.h],
      widgets: list.map(cloneWidget),
      movedIds: [],
    };
  }

  const others = list.filter((item) => item.id !== activeId);
  const colliders = others.filter((item) => rectsOverlap(candRect, item));

  if (colliders.length === 0) {
    const updates = new Map([[activeId, candRect]]);
    return {
      valid: true,
      rect: candRect,
      span: [snapped.w, snapped.h],
      widgets: applyRectMap(list, updates),
      movedIds: [activeId],
    };
  }

  // Edge-borrow must NOT collide with any neighbor on the borrowed left/up side
  const borrowedLeft = borrowedX < active.x;
  const borrowedUp = borrowedY < active.y;
  for (const col of colliders) {
    if (borrowedLeft && col.x < active.x) {
      return {
        valid: false,
        rect: originRect,
        span: [active.w, active.h],
        widgets: list.map(cloneWidget),
        movedIds: [],
      };
    }
    if (borrowedUp && col.y < active.y) {
      return {
        valid: false,
        rect: originRect,
        span: [active.w, active.h],
        widgets: list.map(cloneWidget),
        movedIds: [],
      };
    }
  }

  // Right/Down Depth-1 local nudge with |Delta| <= 3
  if (colliders.length <= 2) {
    const nudgeMap = solveDepth1Nudge(
      colliders,
      candRect,
      others,
      MAX_RESIZE_NUDGE_DISTANCE,
      { dx: 1, dy: 1 },
      ['right', 'down']
    );
    if (nudgeMap) {
      const updates = new Map([[activeId, candRect], ...nudgeMap.entries()]);
      return {
        valid: true,
        rect: candRect,
        span: [snapped.w, snapped.h],
        widgets: applyRectMap(list, updates),
        movedIds: [activeId, ...nudgeMap.keys()],
      };
    }
  }

  return {
    valid: false,
    rect: originRect,
    span: [active.w, active.h],
    widgets: list.map(cloneWidget),
    movedIds: [],
  };
}

/**
 * Deterministic visual reading order: y ASC, x ASC, id ASC.
 */
export function sortWidgetsReadingOrder(widgets) {
  return [...(Array.isArray(widgets) ? widgets : [])].sort(
    (a, b) => a.y - b.y || a.x - b.x || String(a.id).localeCompare(String(b.id))
  );
}

/**
 * Pure deterministic tidy packing algorithm for 24x12 grid (`一键整理`).
 * Packs widgets left-to-right, top-to-bottom with ZERO overlap and strict bounds.
 * First attempts reading order to preserve user mental map; falls back to
 * area-descending First-Fit Decreasing if reading order fragments space.
 *
 * @param {Array<object>} widgets
 * @returns {Array<object>|null}
 */
export function computeAutoArrangeLayout(widgets) {
  const list = Array.isArray(widgets) ? widgets.map(cloneWidget) : [];
  if (list.length <= 1) {
    if (list.length === 1) {
      const only = list[0];
      return [{ ...only, x: 1, y: 1 }];
    }
    return list;
  }

  function tryPack(ordered) {
    const placed = [];
    for (const item of ordered) {
      const w = clampInt(item.w, 1, GRID_COLS);
      const h = clampInt(item.h, 1, GRID_ROWS);
      let found = null;
      for (let y = 1; y <= GRID_ROWS - h + 1 && !found; y += 1) {
        for (let x = 1; x <= GRID_COLS - w + 1; x += 1) {
          const cand = { x, y, w, h };
          if (!overlapsAny(cand, placed)) {
            found = cand;
            break;
          }
        }
      }
      if (!found) return null;
      placed.push({ ...item, x: found.x, y: found.y, w, h });
    }
    return placed;
  }

  const byReading = sortWidgetsReadingOrder(list);
  const packedReading = tryPack(byReading);
  if (packedReading) return packedReading;

  const byAreaDesc = [...byReading].sort(
    (a, b) =>
      b.w * b.h - a.w * a.h ||
      b.h - a.h ||
      b.w - a.w ||
      a.y - b.y ||
      a.x - b.x
  );
  return tryPack(byAreaDesc);
}

/**
 * Longest Increasing Subsequence indices for minimal-move DOM reordering.
 * Returns a Set of indices into `nums` that form an LIS (stay untouched in DOM).
 * @param {number[]} nums
 * @returns {Set<number>}
 */
export function computeLisIndices(nums) {
  const n = nums.length;
  if (n === 0) return new Set();
  const dp = new Array(n).fill(1);
  const prev = new Array(n).fill(-1);
  let bestEnd = 0;

  for (let i = 1; i < n; i += 1) {
    for (let j = 0; j < i; j += 1) {
      if (nums[j] < nums[i] && dp[j] + 1 > dp[i]) {
        dp[i] = dp[j] + 1;
        prev[i] = j;
      }
    }
    if (dp[i] > dp[bestEnd]) {
      bestEnd = i;
    }
  }

  const keep = new Set();
  for (let k = bestEnd; k !== -1; k = prev[k]) {
    keep.add(k);
  }
  return keep;
}

// ============================================================================
// Browser Helpers: moveBefore() + Safari State Preservation + Selective FLIP
// ============================================================================

function supportsMoveBefore() {
  return (
    typeof Element !== 'undefined' &&
    Object.hasOwn(Element.prototype, 'moveBefore')
  );
}

function prefersReducedMotion() {
  try {
    return Boolean(
      typeof window !== 'undefined' &&
      window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch (_) {
    return false;
  }
}

function isMotionPaused() {
  try {
    return Boolean(
      typeof document !== 'undefined' &&
      document.documentElement?.dataset?.motionPaused === 'true'
    );
  } catch (_) {
    return false;
  }
}

function createSvgIcon(symbolId) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'icon-svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

function getSettleEasing() {
  try {
    if (
      typeof window !== 'undefined' &&
      window.CSS &&
      typeof window.CSS.supports === 'function' &&
      window.CSS.supports('animation-timing-function', 'linear(0, 1)')
    ) {
      return SETTLE_EASING_LINEAR;
    }
  } catch (_) {}
  return SETTLE_EASING_FALLBACK;
}

function atomicMoveNode(parent, node, refNode) {
  if (!parent || !node) return;
  if (node.parentNode === parent && node.nextSibling === refNode) return;

  if (supportsMoveBefore() && typeof parent.moveBefore === 'function') {
    parent.moveBefore(node, refNode);
    return;
  }

  // Safari fallback: snapshot focus, selection, inner scrollTop/Left, and open popovers
  const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
  const hadFocus = Boolean(activeEl && node.contains(activeEl));
  let selectionSnapshot = null;
  if (hadFocus && activeEl) {
    try {
      if (typeof activeEl.selectionStart === 'number' && typeof activeEl.selectionEnd === 'number') {
        selectionSnapshot = {
          start: activeEl.selectionStart,
          end: activeEl.selectionEnd,
          direction: activeEl.selectionDirection || 'none',
        };
      }
    } catch (_) {}
  }

  const scrollSnapshots = [];
  node.querySelectorAll('.grid-widget-scroll').forEach((sc) => {
    scrollSnapshots.push([sc, sc.scrollTop, sc.scrollLeft]);
  });

  const openPopovers = [];
  node.querySelectorAll('[popover]').forEach((pop) => {
    try {
      if (pop.matches(':popover-open')) {
        const invoker = pop.id
          ? node.querySelector(
              `[popovertarget="${typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(pop.id) : pop.id}"]`
            )
          : null;
        openPopovers.push({ pop, invoker });
      }
    } catch (_) {}
  });

  parent.insertBefore(node, refNode);

  for (const [sc, top, left] of scrollSnapshots) {
    sc.scrollTop = top;
    sc.scrollLeft = left;
  }
  for (const { pop, invoker } of openPopovers) {
    try {
      if (typeof pop.showPopover === 'function' && !pop.matches(':popover-open')) {
        if (invoker) {
          try {
            pop.showPopover({ source: invoker });
          } catch (_) {
            pop.showPopover();
          }
        } else {
          pop.showPopover();
        }
      }
    } catch (_) {}
  }
  if (hadFocus && activeEl && typeof activeEl.focus === 'function') {
    try {
      activeEl.focus({ preventScroll: true });
      if (selectionSnapshot && typeof activeEl.setSelectionRange === 'function') {
        activeEl.setSelectionRange(
          selectionSnapshot.start,
          selectionSnapshot.end,
          selectionSnapshot.direction
        );
      }
    } catch (_) {}
  }
}

function captureFirstRectsAndCancelGridFlip(nodeMap) {
  const firstRects = new Map();
  for (const [id, el] of nodeMap.entries()) {
    if (!el || !el.isConnected) continue;
    // Measure current live visual rect BEFORE cancelling in-flight grid-flip
    firstRects.set(id, el.getBoundingClientRect());
    if (typeof el.getAnimations === 'function') {
      // CRITICAL: Cancel ONLY own `id === 'grid-flip'` animations — NEVER call `.finish()` on children!
      const anims = el.getAnimations();
      for (const anim of anims) {
        if (anim.id === 'grid-flip') {
          anim.cancel();
        }
      }
    }
  }
  return firstRects;
}

function playSelectiveFlip(nodeMap, firstRects, skipIds = new Set()) {
  if (prefersReducedMotion()) return;
  const easing = getSettleEasing();

  for (const [id, el] of nodeMap.entries()) {
    if (!el || !el.isConnected || skipIds.has(id)) continue;
    const first = firstRects.get(id);
    if (!first) continue;
    const last = el.getBoundingClientRect();
    if (last.width <= 0 || last.height <= 0) continue;

    const dx = first.left - last.left;
    const dy = first.top - last.top;
    const sx = first.width > 0 ? first.width / last.width : 1;
    const sy = first.height > 0 ? first.height / last.height : 1;

    const moved = Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5;
    const scaled = Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01;
    if (!moved && !scaled) continue;

    if (typeof el.animate === 'function') {
      const fromTransform = scaled
        ? `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
        : `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
      el.animate(
        [
          { transformOrigin: 'top left', transform: fromTransform },
          { transformOrigin: 'top left', transform: 'translate3d(0, 0, 0) scale(1, 1)' },
        ],
        {
          id: 'grid-flip',
          duration: FLIP_DURATION_MS,
          easing,
        }
      );
    }
  }
}

// ============================================================================
// GridEngine Class
// ============================================================================

export class GridEngine {
  /**
   * @param {HTMLElement} gridEl
   * @param {object} [opts]
   */
  constructor(gridEl, opts = {}) {
    this.gridEl = gridEl;
    this.opts = opts || {};

    this._widgets = [];
    this._nodeMap = new Map(); // id -> <article class="grid-widget">
    this._mountedMap = new Map(); // id -> { type, surfaceEl, instance, mountToken }
    this._editMode = false;
    this._lastZones = null;
    this._destroyed = false;

    // Lazy-loaded importmap dependencies
    this._deps = {
      store: opts.store || null,
      lightingEngine: opts.lightingEngine || null,
      dialogUtils: opts.dialogUtils || null,
      registry: opts.registry || null,
      smartStack: opts.smartStack || null,
      keyboardNav: opts.keyboardNav || null,
    };
    this._depsPromise = null;
    this._kbdController = null;

    // Visual overlays managed inside gridEl
    this._dotOverlayEl = null;
    this._ghostEl = null;
    this._resizeHudEl = null;
    this._snapGuideXEl = null;
    this._snapGuideYEl = null;
    this._emptyCardEl = null;
    this._clickPlaceOverlayEl = null;
    this._clickPlaceWidgetId = null;

    // Active pointer drag/resize session
    this._drag = null;
    this._cleanups = [];

    // Liquid Glass pointer-tracked specular glow state
    this._ptrRafId = null;
    this._pendingPtr = null;
    this._activePtrSurface = null;
    this._activePtrRect = null;
    this._activePtrRectTs = 0;

    // Native [popover="auto"] context menu & cursor anchor
    this._ctxAnchorEl = null;
    this._ctxMenuEl = null;
  }

  /**
   * Initialize overlays, pointer/keyboard listeners, and resolve importmap dependencies.
   * Works both awaited (`await grid.init()`) and fire-and-forget (`grid.init()`).
   */
  init() {
    if (this._destroyed || !this.gridEl) return Promise.resolve();

    this._ensureOverlays();
    this._bindGridEvents();

    return this._ensureDeps().then(() => {
      if (this._destroyed) return;
      if (this._deps.keyboardNav && !this._kbdController) {
        this._kbdController = this._deps.keyboardNav.initGridKeyboardNav(this, this.gridEl);
      }
      // If widgets were already passed via render() before deps finished loading, mount them now
      if (this._widgets.length > 0) {
        this._mountAllPendingWidgets();
      }
    });
  }

  _ensureDeps() {
    if (this._depsPromise) return this._depsPromise;
    this._depsPromise = Promise.all([
      this._deps.store ? Promise.resolve({ store: this._deps.store }) : import('#core/store'),
      this._deps.dialogUtils ? Promise.resolve(this._deps.dialogUtils) : import('#core/dialog-utils'),
      this._deps.registry ? Promise.resolve(this._deps.registry) : import('#widgets/registry'),
      this._deps.smartStack ? Promise.resolve(this._deps.smartStack) : import('#grid/smart-stack'),
      this._deps.keyboardNav ? Promise.resolve(this._deps.keyboardNav) : import('#grid/keyboard-nav'),
    ])
      .then(([storeMod, dialogMod, registryMod, stackMod, kbdMod]) => {
        this._deps.store = this._deps.store || storeMod.store;
        this._deps.dialogUtils = this._deps.dialogUtils || dialogMod;
        this._deps.registry = this._deps.registry || registryMod;
        this._deps.smartStack = this._deps.smartStack || stackMod;
        this._deps.keyboardNav = this._deps.keyboardNav || kbdMod;
        return this._deps;
      })
      .catch((err) => {
        console.warn('[GridEngine] failed to resolve importmap dependencies:', err);
        return this._deps;
      });
    return this._depsPromise;
  }

  _ensureOverlays() {
    if (!this.gridEl) return;

    this._dotOverlayEl = this.gridEl.querySelector('.edit-grid-overlay');
    if (!this._dotOverlayEl) {
      this._dotOverlayEl = document.createElement('div');
      this._dotOverlayEl.className = 'edit-grid-overlay';
      this._dotOverlayEl.setAttribute('aria-hidden', 'true');
      this.gridEl.prepend(this._dotOverlayEl);
    }

    if (!this._ghostEl) {
      this._ghostEl = document.createElement('div');
      this._ghostEl.className = 'grid-ghost-preview';
      this._ghostEl.setAttribute('aria-hidden', 'true');
      this._ghostEl.hidden = true;
      this.gridEl.appendChild(this._ghostEl);
    }

    if (!this._resizeHudEl) {
      this._resizeHudEl = document.createElement('div');
      this._resizeHudEl.className = 'grid-resize-hud';
      this._resizeHudEl.setAttribute('aria-hidden', 'true');
      this._resizeHudEl.hidden = true;
      this.gridEl.appendChild(this._resizeHudEl);
    }

    if (!this._snapGuideXEl) {
      this._snapGuideXEl = document.createElement('div');
      this._snapGuideXEl.className = 'snap-guide-line is-vertical';
      this._snapGuideXEl.setAttribute('aria-hidden', 'true');
      this._snapGuideXEl.hidden = true;
      this.gridEl.appendChild(this._snapGuideXEl);
    }

    if (!this._snapGuideYEl) {
      this._snapGuideYEl = document.createElement('div');
      this._snapGuideYEl.className = 'snap-guide-line is-horizontal';
      this._snapGuideYEl.setAttribute('aria-hidden', 'true');
      this._snapGuideYEl.hidden = true;
      this.gridEl.appendChild(this._snapGuideYEl);
    }
  }

  _bindGridEvents() {
    if (this._cleanups.length > 0 || !this.gridEl) return;

    const onPointerDown = (e) => this._handlePointerDown(e);
    const onPointerMove = (e) => this._handlePointerMove(e);
    const onPointerUp = (e) => this._handlePointerUp(e);
    const onPointerCancel = (e) => this._handlePointerCancel(e);
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (this._drag) {
          e.preventDefault();
          this._cancelActiveDrag();
        } else if (this._clickPlaceWidgetId) {
          e.preventDefault();
          this.exitClickToPlace();
          this._announce('已取消点击落位');
        }
      }
    };

    const onContextMenu = (e) => {
      // Never hijack native text copy/paste context menus inside inputs or editors
      if (this._deps.dialogUtils?.isEditableTarget?.(e)) return;
      const tag = typeof e.target?.tagName === 'string' ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
        return;
      }

      const widgetArticle = e.target.closest?.('.grid-widget');
      if (widgetArticle && this.gridEl.contains(widgetArticle)) {
        const widgetId = widgetArticle.dataset.widgetId;
        if (widgetId) {
          e.preventDefault();
          this._openWidgetContextMenu(widgetId, e.clientX, e.clientY);
          return;
        }
      }

      // Right-click empty grid canvas toggles Edit Desktop mode per §4.3 diagram
      if (e.target === this.gridEl || e.target === this._dotOverlayEl) {
        e.preventDefault();
        this.setEditMode(!this._editMode);
      }
    };

    // Single passive pointermove throttled via shared LightingEngine RAF (fallback to local RAF)
    const onGridPointerMove = (e) => {
      if (prefersReducedMotion() || isMotionPaused() || document.documentElement.dataset.skin) {
        this._clearPointerGlow();
        return;
      }
      if (this._drag?.movedBeyondThreshold) return;
      if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
      this._pendingPtr = { clientX: e.clientX, clientY: e.clientY, target: e.target };
      if (this._deps.lightingEngine?.isCanvasLoopActive?.()) {
        return;
      }
      if (!this._ptrRafId) {
        this._ptrRafId = requestAnimationFrame(() => {
          this._ptrRafId = null;
          this._flushPointerGlow();
        });
      }
    };

    const onGridPointerLeave = () => {
      this._clearPointerGlow();
    };

    const onPtrViewportInvalidate = () => {
      this._activePtrRect = null;
      this._activePtrRectTs = 0;
    };

    if (typeof this._deps.lightingEngine?.setPointerFlushHook === 'function') {
      this._deps.lightingEngine.setPointerFlushHook(() => {
        if (this._pendingPtr) {
          this._flushPointerGlow();
        }
      });
    }

    this.gridEl.addEventListener('pointerdown', onPointerDown);
    this.gridEl.addEventListener('pointermove', onGridPointerMove, { passive: true });
    this.gridEl.addEventListener('pointerleave', onGridPointerLeave, { passive: true });
    window.addEventListener('resize', onPtrViewportInvalidate, { passive: true });
    window.addEventListener('scroll', onPtrViewportInvalidate, { passive: true, capture: true });
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
    this.gridEl.addEventListener('contextmenu', onContextMenu);

    this._cleanups.push(
      () => this._deps.lightingEngine?.setPointerFlushHook?.(null),
      () => this.gridEl.removeEventListener('pointerdown', onPointerDown),
      () => this.gridEl.removeEventListener('pointermove', onGridPointerMove),
      () => this.gridEl.removeEventListener('pointerleave', onGridPointerLeave),
      () => window.removeEventListener('resize', onPtrViewportInvalidate),
      () => window.removeEventListener('scroll', onPtrViewportInvalidate, true),
      () => window.removeEventListener('pointermove', onPointerMove),
      () => window.removeEventListener('pointerup', onPointerUp),
      () => window.removeEventListener('pointercancel', onPointerCancel),
      () => window.removeEventListener('keydown', onKeyDown),
      () => this.gridEl.removeEventListener('contextmenu', onContextMenu)
    );
  }

  _flushPointerGlow() {
    const pt = this._pendingPtr;
    this._pendingPtr = null;
    if (!pt || this._destroyed || prefersReducedMotion() || isMotionPaused() || document.documentElement.dataset.skin) {
      this._clearPointerGlow();
      return;
    }
    const surface = pt.target?.closest?.('.widget-surface') || null;
    if (this._activePtrSurface && this._activePtrSurface !== surface) {
      delete this._activePtrSurface.dataset.ptrActive;
      this._activePtrSurface = null;
      this._activePtrRect = null;
      this._activePtrRectTs = 0;
    }
    if (!surface || !this.gridEl.contains(surface)) return;

    const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
    if (
      this._activePtrSurface !== surface ||
      !this._activePtrRect ||
      now - (this._activePtrRectTs || 0) > 250
    ) {
      this._activePtrRect = surface.getBoundingClientRect();
      this._activePtrRectTs = now;
    }
    const rect = this._activePtrRect;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const px = Math.max(0, Math.min(100, ((pt.clientX - rect.left) / rect.width) * 100));
    const py = Math.max(0, Math.min(100, ((pt.clientY - rect.top) / rect.height) * 100));
    surface.style.setProperty('--ptr-x', `${px.toFixed(1)}%`);
    surface.style.setProperty('--ptr-y', `${py.toFixed(1)}%`);
    surface.dataset.ptrActive = 'true';
    this._activePtrSurface = surface;
  }

  _clearPointerGlow() {
    if (this._ptrRafId) {
      cancelAnimationFrame(this._ptrRafId);
      this._ptrRafId = null;
    }
    this._pendingPtr = null;
    this._activePtrRect = null;
    this._activePtrRectTs = 0;
    if (this._activePtrSurface) {
      delete this._activePtrSurface.dataset.ptrActive;
      this._activePtrSurface = null;
    }
  }

  // --------------------------------------------------------------------------
  // Public Getters & Coordinate Utilities
  // --------------------------------------------------------------------------

  getWidgets() {
    return this._widgets.map(cloneWidget);
  }

  getWidgetElement(widgetId) {
    return this._nodeMap.get(widgetId) || null;
  }

  getRegistryMap() {
    return this._deps.registry?.WIDGET_REGISTRY || {};
  }

  getWidgetLabel(widget) {
    if (!widget) return '组件';
    if (widget.type === 'smart-stack') {
      const reg = this.getRegistryMap();
      const childNames = (widget.children || [])
        .map((c) => reg[c.type]?.name || c.type)
        .join(' / ');
      return childNames ? `叠放卡（${childNames}）` : '智能叠放卡';
    }
    const meta = this.getRegistryMap()[widget.type];
    return meta?.name || meta?.title || widget.type;
  }

  getGridMetrics() {
    const rect = this.gridEl.getBoundingClientRect();
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(this.gridEl) : null;
    const gapX = parseFloat(cs?.columnGap || cs?.gap || '14') || 14;
    const gapY = parseFloat(cs?.rowGap || cs?.gap || '14') || 14;
    const cellW = (rect.width - gapX * (GRID_COLS - 1)) / GRID_COLS;
    const cellH = (rect.height - gapY * (GRID_ROWS - 1)) / GRID_ROWS;
    return {
      rect,
      gapX,
      gapY,
      cellW: Math.max(1, cellW),
      cellH: Math.max(1, cellH),
      stepX: Math.max(1, cellW + gapX),
      stepY: Math.max(1, cellH + gapY),
    };
  }

  pixelToGridCell(clientX, clientY, w = 1, h = 1) {
    const m = this.getGridMetrics();
    const relX = clientX - m.rect.left;
    const relY = clientY - m.rect.top;
    const col = Math.floor(relX / m.stepX) + 1;
    const row = Math.floor(relY / m.stepY) + 1;
    return {
      x: clampInt(col, 1, GRID_COLS - w + 1),
      y: clampInt(row, 1, GRID_ROWS - h + 1),
    };
  }

  cellRectToPixels(r) {
    const m = this.getGridMetrics();
    return {
      left: (r.x - 1) * m.stepX,
      top: (r.y - 1) * m.stepY,
      width: r.w * m.cellW + (r.w - 1) * m.gapX,
      height: r.h * m.cellH + (r.h - 1) * m.gapY,
    };
  }

  // --------------------------------------------------------------------------
  // Edit Mode
  // --------------------------------------------------------------------------

  isEditMode() {
    return this._editMode;
  }

  setEditMode(bool) {
    const next = Boolean(bool);
    if (this._editMode === next) return;
    this._editMode = next;

    if (!next) {
      if (this._drag) this._cancelActiveDrag();
      if (this._clickPlaceWidgetId) this.exitClickToPlace();
    }

    if (this.gridEl) {
      this.gridEl.classList.toggle('is-editing', next);
      this.gridEl.dataset.editing = next ? 'true' : 'false';
    }
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.editMode = next ? 'true' : 'false';
    }

    let firstAssigned = false;
    for (const el of this._nodeMap.values()) {
      const shield = el.querySelector(':scope > .widget-edit-shield');
      const bar = el.querySelector(':scope > .widget-edit-bar');
      const resize = el.querySelector(':scope > .widget-resize-handle');
      if (shield) shield.hidden = !next;
      if (bar) bar.hidden = !next;
      if (resize) resize.hidden = !next;

      if (next) {
        el.tabIndex = firstAssigned ? -1 : 0;
        firstAssigned = true;
      } else {
        el.tabIndex = -1;
        el.classList.remove('is-grabbed', 'is-dragging', 'is-stack-target');
      }
    }

    if (typeof this.opts.onEditModeChange === 'function') {
      try {
        this.opts.onEditModeChange(next);
      } catch (_) {}
    }
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('xsl-edit-mode-changed', { detail: { editing: next } }));
    }
    this._announce(next ? '已进入编辑桌面模式，可拖动、点击手柄或使用方向键调整组件布局' : '已退出编辑桌面模式');
  }

  // --------------------------------------------------------------------------
  // Render, Reconciliation, LIS Reading Order Sync & Selective WAAPI FLIP
  // --------------------------------------------------------------------------

  render(widgets, { animate = true, skipFlipIds = new Set(), enterAnimation = false } = {}) {
    if (this._destroyed || !this.gridEl) return;
    this._ensureOverlays();

    const nextList = Array.isArray(widgets) ? widgets.map(cloneWidget) : [];
    const firstRects = animate && this._nodeMap.size > 0
      ? captureFirstRectsAndCancelGridFlip(this._nodeMap)
      : new Map();

    this._widgets = nextList;

    // Empty-canvas recovery card when widgets.length === 0
    if (nextList.length === 0) {
      this._unmountAllWidgets();
      this._renderEmptyRecoveryCard();
      return;
    }
    this._removeEmptyRecoveryCard();

    const incomingIds = new Set(nextList.map((w) => w.id));

    // Unmount removed widgets
    for (const [id, el] of Array.from(this._nodeMap.entries())) {
      if (!incomingIds.has(id)) {
        this._destroyMountedWidget(id);
        el.remove();
        this._nodeMap.delete(id);
      }
    }

    const sorted = sortWidgetsReadingOrder(nextList);

    // Create or update each dual-layer card without replacing existing DOM nodes
    for (let i = 0; i < sorted.length; i += 1) {
      const widget = sorted[i];
      let article = this._nodeMap.get(widget.id);
      const isNew = !article;

      if (!article) {
        article = this._createWidgetShell(widget, i === 0);
        this._nodeMap.set(widget.id, article);
        this.gridEl.appendChild(article);
      } else {
        // If widget type changed on the same ID (e.g. unwrapping), remount inner widget
        const prevMount = this._mountedMap.get(widget.id);
        if (prevMount && prevMount.type !== widget.type) {
          this._destroyMountedWidget(widget.id);
          article.dataset.widgetType = widget.type;
          const surface = article.querySelector(':scope > .widget-surface');
          if (surface) surface.replaceChildren();
        }
      }

      article.style.setProperty('--stagger-index', String(i));
      this._applyWidgetCoords(article, widget);
      this._syncWidgetEditAria(article, widget);

      if (isNew || !this._mountedMap.has(widget.id)) {
        this._mountWidgetIntoShell(article, widget);
      } else {
        this._updateMountedWidget(widget);
      }
    }

    // Sync DOM reading order via LIS minimal-move set + moveBefore()
    this.syncDomReadingOrder(sorted);

    // Re-apply 3x2 spatial zone luminance/variance tones
    if (this._lastZones) {
      this.applyZoneTones(this._lastZones);
    }

    // Play staggered entrance on boot / preset switch, or selective FLIP on moved/resized cards
    if (enterAnimation && !prefersReducedMotion() && !isMotionPaused()) {
      this._triggerEntranceAnimation(sorted);
    } else if (animate && firstRects.size > 0) {
      playSelectiveFlip(this._nodeMap, firstRects, skipFlipIds);
    }
  }

  _triggerEntranceAnimation(sortedWidgets) {
    for (let i = 0; i < sortedWidgets.length; i += 1) {
      const el = this._nodeMap.get(sortedWidgets[i].id);
      if (!el) continue;
      el.classList.remove('is-entering');
      void el.offsetWidth;
      el.classList.add('is-entering');
      let cleared = false;
      const clear = () => {
        if (cleared) return;
        cleared = true;
        el.classList.remove('is-entering');
      };
      el.addEventListener('animationend', clear, { once: true });
      window.setTimeout(clear, 760 + i * 55);
    }
  }

  /**
   * Push latest store state (e.g. userData edits) to all mounted widget instances
   * without touching grid geometry or DOM order.
   */
  updateWidgetsState(state) {
    if (this._destroyed) return;
    const widgetsById = new Map(this._widgets.map((w) => [w.id, w]));
    for (const [id, entry] of this._mountedMap.entries()) {
      const w = widgetsById.get(id);
      if (!w || !entry.instance || typeof entry.instance.update !== 'function') continue;
      try {
        entry.instance.update(state, w.viewPrefs || {}, w);
      } catch (err) {
        console.warn(`[GridEngine] widget update error (${w.type}):`, err);
      }
    }
  }

  /**
   * Sync DOM reading order to `y ASC, x ASC` using Longest Increasing Subsequence (LIS)
   * minimal-move set so untouched cards incur ZERO DOM mutations.
   */
  syncDomReadingOrder(sortedWidgets = null) {
    if (!this.gridEl) return;
    const sorted = sortedWidgets || sortWidgetsReadingOrder(this._widgets);
    const orderedNodes = sorted.map((w) => this._nodeMap.get(w.id)).filter(Boolean);
    if (orderedNodes.length <= 1) return;

    // Map each target node to its current relative index among widget children
    const currentWidgets = Array.from(this.gridEl.children).filter((ch) =>
      ch.classList && ch.classList.contains('grid-widget')
    );
    const currentIndexMap = new Map();
    currentWidgets.forEach((el, idx) => currentIndexMap.set(el, idx));

    const positions = orderedNodes.map((node) => {
      const idx = currentIndexMap.get(node);
      return idx === undefined ? -1 : idx;
    });

    // Check if already strictly increasing
    let alreadyOrdered = true;
    for (let i = 1; i < positions.length; i += 1) {
      if (positions[i] <= positions[i - 1]) {
        alreadyOrdered = false;
        break;
      }
    }
    if (alreadyOrdered) return;

    const keepIdxSet = computeLisIndices(positions);
    const tailAnchor = this._ghostEl && this._ghostEl.parentNode === this.gridEl ? this._ghostEl : null;

    // Move only non-LIS nodes backwards so reference nodes are already placed in order
    for (let i = orderedNodes.length - 1; i >= 0; i -= 1) {
      if (keepIdxSet.has(i)) continue;
      const node = orderedNodes[i];
      const refNode = i + 1 < orderedNodes.length ? orderedNodes[i + 1] : tailAnchor;
      atomicMoveNode(this.gridEl, node, refNode);
    }
  }

  _createWidgetShell(widget, isFirst) {
    const article = document.createElement('article');
    article.className = 'grid-widget';
    article.dataset.widgetId = widget.id;
    article.dataset.widgetType = widget.type;
    article.tabIndex = this._editMode && isFirst ? 0 : -1;

    const surface = document.createElement('div');
    surface.className = 'widget-surface glass-surface glass-card';
    const meta = this.getRegistryMap()[widget.type];
    if (meta && meta.surface === 'content') {
      surface.classList.add('surface-content');
      surface.dataset.surface = 'content';
    } else {
      surface.dataset.surface = 'chrome';
    }
    article.appendChild(surface);

    // Edit-mode transparent click-shield isolating card content from widget drag
    const shield = document.createElement('div');
    shield.className = 'widget-edit-shield';
    shield.setAttribute('aria-hidden', 'true');
    shield.hidden = !this._editMode;
    article.appendChild(shield);

    // Edit-mode top-end corner controls (>= 28x28px WCAG 2.5.8 hit targets)
    const editBar = document.createElement('div');
    editBar.className = 'widget-edit-bar';
    editBar.hidden = !this._editMode;

    const dragBtn = document.createElement('button');
    dragBtn.type = 'button';
    dragBtn.className = 'widget-drag-handle';
    dragBtn.textContent = '⋮⋮';
    dragBtn.title = '拖动移动位置，或单击打开定位菜单';

    const sizeCycleBtn = document.createElement('button');
    sizeCycleBtn.type = 'button';
    sizeCycleBtn.className = 'widget-size-cycle-btn';
    sizeCycleBtn.title = '一键切换下一尺寸档位';
    sizeCycleBtn.appendChild(createSvgIcon('icon-size'));
    sizeCycleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cycleWidgetSize(widget.id);
    });

    const menuBtn = document.createElement('button');
    menuBtn.type = 'button';
    menuBtn.className = 'widget-menu-btn';
    menuBtn.textContent = '⋯';
    menuBtn.title = '位置、尺寸与叠放设置';
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this._openPositionMenu(widget.id, menuBtn);
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'widget-remove-btn';
    removeBtn.textContent = '✕';
    removeBtn.title = '从桌面移除此组件';
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.removeWidget(widget.id);
    });

    editBar.append(dragBtn, sizeCycleBtn, menuBtn, removeBtn);
    article.appendChild(editBar);

    // Bottom-end corner resize handle (>= 28x28px hit target)
    const resizeBtn = document.createElement('button');
    resizeBtn.type = 'button';
    resizeBtn.className = 'widget-resize-handle';
    resizeBtn.hidden = !this._editMode;
    resizeBtn.title = '拖动调整组件尺寸，或单击选择档位';
    article.appendChild(resizeBtn);

    return article;
  }

  _syncWidgetEditAria(article, widget) {
    const label = this.getWidgetLabel(widget);
    article.setAttribute('aria-label', `${label}，第 ${widget.x} 列第 ${widget.y} 行，尺寸 ${widget.w} 乘 ${widget.h}`);
    const dragBtn = article.querySelector(':scope > .widget-edit-bar > .widget-drag-handle');
    const sizeBtn = article.querySelector(':scope > .widget-edit-bar > .widget-size-cycle-btn');
    const menuBtn = article.querySelector(':scope > .widget-edit-bar > .widget-menu-btn');
    const removeBtn = article.querySelector(':scope > .widget-edit-bar > .widget-remove-btn');
    const resizeBtn = article.querySelector(':scope > .widget-resize-handle');
    if (dragBtn) dragBtn.setAttribute('aria-label', `移动或定位 ${label}`);
    if (sizeBtn) sizeBtn.setAttribute('aria-label', `一键切换 ${label} 尺寸档位`);
    if (menuBtn) menuBtn.setAttribute('aria-label', `${label} 位置与尺寸菜单`);
    if (removeBtn) removeBtn.setAttribute('aria-label', `移除 ${label}`);
    if (resizeBtn) resizeBtn.setAttribute('aria-label', `调整 ${label} 尺寸`);
  }

  _applyWidgetCoords(article, rect) {
    article.style.setProperty('--gx', String(rect.x));
    article.style.setProperty('--gy', String(rect.y));
    article.style.setProperty('--gw', String(rect.w));
    article.style.setProperty('--gh', String(rect.h));
  }

  _mountAllPendingWidgets() {
    for (const widget of this._widgets) {
      const article = this._nodeMap.get(widget.id);
      if (article && !this._mountedMap.has(widget.id)) {
        this._mountWidgetIntoShell(article, widget);
      }
    }
  }

  _mountWidgetIntoShell(article, widget) {
    const surfaceEl = article.querySelector(':scope > .widget-surface');
    if (!surfaceEl) return;

    const mountToken = Symbol(widget.id);
    this._mountedMap.set(widget.id, {
      type: widget.type,
      surfaceEl,
      instance: null,
      mountToken,
    });

    this._ensureDeps().then(async () => {
      if (this._destroyed) return;
      const entry = this._mountedMap.get(widget.id);
      if (!entry || entry.mountToken !== mountToken) return;

      const meta = this.getRegistryMap()[widget.type];
      if (meta) {
        const isContent = meta.surface === 'content';
        surfaceEl.classList.toggle('surface-content', isContent);
        surfaceEl.dataset.surface = isContent ? 'content' : 'chrome';
      }

      const ctx = this._createWidgetContext(widget, surfaceEl);

      try {
        let instance = null;
        if (widget.type === 'smart-stack' && this._deps.smartStack) {
          instance = this._deps.smartStack.mountSmartStack(surfaceEl, widget, ctx);
        } else if (this._deps.registry && typeof this._deps.registry.loadWidgetModule === 'function') {
          const mod = await this._deps.registry.loadWidgetModule(widget.type);
          // Re-check staleness after async import
          const latest = this._mountedMap.get(widget.id);
          if (this._destroyed || !latest || latest.mountToken !== mountToken) return;
          const mountFn = mod.mount || mod.default;
          if (typeof mountFn === 'function') {
            instance = mountFn(surfaceEl, ctx);
          }
        }
        const latest = this._mountedMap.get(widget.id);
        if (!this._destroyed && latest && latest.mountToken === mountToken) {
          latest.instance = instance || null;
          // Push freshest state in case store changed while loading module
          const currentWidget = this._widgets.find((w) => w.id === widget.id) || widget;
          if (instance && typeof instance.update === 'function' && this._deps.store) {
            instance.update(this._deps.store.getState(), currentWidget.viewPrefs || {}, currentWidget);
          }
        } else if (instance && typeof instance.destroy === 'function') {
          instance.destroy();
        }
      } catch (err) {
        console.warn(`[GridEngine] Failed to mount widget "${widget.type}":`, err);
      }
    });
  }

  _updateMountedWidget(widget) {
    const entry = this._mountedMap.get(widget.id);
    if (!entry || !entry.instance || typeof entry.instance.update !== 'function') return;
    const state = this._deps.store ? this._deps.store.getState() : null;
    try {
      entry.instance.update(state, widget.viewPrefs || {}, widget);
    } catch (err) {
      console.warn(`[GridEngine] Failed to update widget "${widget.type}":`, err);
    }
  }

  _createWidgetContext(widget, surfaceEl) {
    return {
      widgetId: widget.id,
      type: widget.type,
      viewPrefs: widget.viewPrefs ? { ...widget.viewPrefs } : {},
      store: this._deps.store,
      surfaceEl,
      setViewPrefs: (patch) => this.updateWidgetViewPrefs(widget.id, patch),
      setChildViewPrefs: (childId, patch) => this.updateWidgetViewPrefs(childId, patch),
      openLightbox: (opts) => this.opts.onOpenLightbox?.(opts),
      openCommandPalette: () => this.opts.onOpenCommandPalette?.(),
      toggleZen: () => this.opts.onToggleZen?.(),
      isEditMode: () => this.isEditMode(),
      loadWidgetModule: (type) => this._deps.registry?.loadWidgetModule?.(type),
      getWidgetMeta: (type) => this._deps.registry?.getWidgetMeta?.(type),
    };
  }

  _destroyMountedWidget(widgetId) {
    const entry = this._mountedMap.get(widgetId);
    if (!entry) return;
    this._mountedMap.delete(widgetId);
    if (entry.instance && typeof entry.instance.destroy === 'function') {
      try {
        entry.instance.destroy();
      } catch (_) {}
    }
  }

  _unmountAllWidgets() {
    for (const [id, el] of Array.from(this._nodeMap.entries())) {
      this._destroyMountedWidget(id);
      el.remove();
      this._nodeMap.delete(id);
    }
  }

  // --------------------------------------------------------------------------
  // Empty-Canvas Recovery Card (Zero-Lockout Guarantee)
  // --------------------------------------------------------------------------

  _renderEmptyRecoveryCard() {
    if (this._emptyCardEl && this._emptyCardEl.isConnected) return;
    const card = document.createElement('section');
    card.className = 'empty-canvas-card glass-surface glass-card';
    card.setAttribute('aria-label', '桌面画布已清空');

    const title = document.createElement('h2');
    title.className = 'empty-canvas-title';
    title.textContent = '画布已清空 🌿';

    const desc = document.createElement('p');
    desc.className = 'empty-canvas-desc';
    desc.textContent = '你的书签、待办、便签与偏好均安全保留，随时一键恢复排版或挑选组件。';

    const actions = document.createElement('div');
    actions.className = 'empty-canvas-actions';

    const presetBtn = document.createElement('button');
    presetBtn.type = 'button';
    presetBtn.className = 'btn-primary';
    presetBtn.textContent = '恢复默认布局';
    presetBtn.addEventListener('click', () => {
      if (typeof this.opts.onResetLayout === 'function') {
        this.opts.onResetLayout();
      } else if (typeof this.opts.onApplyPreset === 'function') {
        this.opts.onApplyPreset('clear-sky');
      } else if (this._deps.store) {
        if (typeof this._deps.store.resetToDefaultLayout === 'function') {
          this._deps.store.resetToDefaultLayout({ recordUndo: true });
        } else {
          this._deps.store.applyPreset('clear-sky');
        }
        this._announce('已恢复默认桌面布局');
      }
    });

    const drawerBtn = document.createElement('button');
    drawerBtn.type = 'button';
    drawerBtn.className = 'btn-secondary';
    drawerBtn.textContent = '打开组件抽屉';
    drawerBtn.addEventListener('click', () => {
      if (typeof this.opts.onOpenDrawer === 'function') {
        this.opts.onOpenDrawer('catalog');
      } else if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('xsl-open-drawer', { detail: { tab: 'catalog' } }));
      }
    });

    actions.append(presetBtn, drawerBtn);
    card.append(title, desc, actions);
    this._emptyCardEl = card;
    this.gridEl.appendChild(card);
  }

  _removeEmptyRecoveryCard() {
    if (this._emptyCardEl) {
      this._emptyCardEl.remove();
      this._emptyCardEl = null;
    }
  }

  // --------------------------------------------------------------------------
  // 3x2 Spatial Luminance & Variance Tone Application
  // --------------------------------------------------------------------------

  applyZoneTones(zones) {
    if (!zones) return;
    const flat = Array.isArray(zones)
      ? zones.flat()
      : Array.isArray(zones.zones)
        ? zones.zones.flat()
        : null;
    if (!flat || flat.length < 6) return;

    this._lastZones = flat.slice(0, 6);
    const activeSkin = typeof document !== 'undefined' ? document.documentElement.dataset.skin : '';

    for (const widget of this._widgets) {
      const el = this._nodeMap.get(widget.id);
      if (!el) continue;

      // Enforce Christmas light-surface protection (never dark tone under Christmas skin)
      if (activeSkin === 'christmas') {
        el.dataset.tone = 'light';
        el.style.setProperty('--zone-busyness', '0');
        continue;
      }

      if (activeSkin === 'midautumn') {
        el.dataset.tone = 'dark';
        el.style.setProperty('--zone-busyness', '0.25');
        continue;
      }

      // Compute area-weighted luminance (y) and spatial variance (std) across overlapped 8x6 zones
      let totalArea = 0;
      let weightedY = 0;
      let weightedStd = 0;

      for (let zr = 0; zr < 2; zr += 1) {
        const zY1 = zr * 6 + 1;
        const zY2 = zY1 + 6;
        const oy = Math.min(widget.y + widget.h, zY2) - Math.max(widget.y, zY1);
        if (oy <= 0) continue;

        for (let zc = 0; zc < 3; zc += 1) {
          const zX1 = zc * 8 + 1;
          const zX2 = zX1 + 8;
          const ox = Math.min(widget.x + widget.w, zX2) - Math.max(widget.x, zX1);
          if (ox <= 0) continue;

          const zone = flat[zr * 3 + zc] || { y: 0.6, std: 0.1 };
          const area = ox * oy;
          const zY = Number(zone.y);
          const zStd = Number(zone.std);
          totalArea += area;
          weightedY += (Number.isFinite(zY) ? zY : 0.5) * area;
          weightedStd += (Number.isFinite(zStd) ? zStd : 0) * area;
        }
      }

      const avgY = totalArea > 0 ? weightedY / totalArea : 0.6;
      const avgStd = totalArea > 0 ? weightedStd / totalArea : 0.1;

      const isNight = typeof document !== 'undefined' &&
        (document.documentElement.dataset.time === 'night' ||
         document.documentElement.dataset.ambienceTime === 'night');

      // Night uses 「外夜内暖灯」 warm oat-washi lamp-lit glass (`color-scheme: light`),
      // so widgets stay `light` rather than flipping to dark charcoal; during dawn/noon/sunset,
      // probe linear CIE luminance (`zone.y`, sRGB 50% mid-grey ≈ 0.214, daylight sky ≈ 0.39).
      const tone = isNight ? 'light' : (avgY < 0.22 ? 'dark' : 'light');
      const busyness = Math.max(0, Math.min(1, (avgStd - 0.1) / 0.22));

      el.dataset.tone = tone;
      el.style.setProperty('--zone-busyness', busyness.toFixed(3));
    }
  }

  // --------------------------------------------------------------------------
  // Pointer Drag, Resize, ±10px Snap Guides & >=350ms Smart Stack Hover
  // --------------------------------------------------------------------------

  _handlePointerDown(e) {
    if (!this._editMode || this._destroyed) return;
    if (e.button !== 0) return; // Primary button ONLY

    const resizeHandle = e.target.closest?.('.widget-resize-handle');
    const dragHandle = e.target.closest?.('.widget-drag-handle');
    const shield = e.target.closest?.('.widget-edit-shield');
    if (!resizeHandle && !dragHandle && !shield) return;

    const article = e.target.closest?.('.grid-widget');
    if (!article) return;

    const widgetId = article.dataset.widgetId;
    const active = this._widgets.find((w) => w.id === widgetId);
    if (!active) return;

    e.preventDefault();

    const captureTarget = resizeHandle || dragHandle || shield;
    try {
      captureTarget.setPointerCapture?.(e.pointerId);
    } catch (_) {}

    const baseLayout = this._widgets.map(cloneWidget);
    const originRect = { x: active.x, y: active.y, w: active.w, h: active.h };
    const startCardRect = article.getBoundingClientRect();

    this._drag = {
      mode: resizeHandle ? 'resize' : 'move',
      pointerId: e.pointerId,
      captureTarget,
      triggerEl: resizeHandle || dragHandle || article.querySelector('.widget-menu-btn') || article,
      widgetId,
      article,
      baseLayout,
      originRect,
      startCardRect,
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      movedBeyondThreshold: false,
      lastResult: { valid: true, widgets: baseLayout, rect: originRect, movedIds: [] },
      lastPreviewKey: `${originRect.x},${originRect.y},${originRect.w},${originRect.h}`,
      stackHoverTargetId: null,
      stackHoverTimer: null,
      confirmedMergeTargetId: null,
    };
  }

  _handlePointerMove(e) {
    const drag = this._drag;
    if (!drag || e.pointerId !== drag.pointerId) return;

    const dxPx = e.clientX - drag.startClientX;
    const dyPx = e.clientY - drag.startClientY;

    if (!drag.movedBeyondThreshold) {
      if (Math.hypot(dxPx, dyPx) <= DRAG_THRESHOLD_PX) return;
      drag.movedBeyondThreshold = true;
      drag.article.classList.add('is-dragging');
      this.gridEl.classList.add('is-drag-active');
      if (this._ghostEl) {
        this._ghostEl.hidden = false;
        this._applyWidgetCoords(this._ghostEl, drag.originRect);
        this._ghostEl.dataset.dropValid = 'true';
      }
      if (drag.mode === 'resize' && this._resizeHudEl) {
        this._applyWidgetCoords(this._resizeHudEl, drag.originRect);
        this._resizeHudEl.textContent = `${drag.originRect.w} × ${drag.originRect.h}`;
        this._resizeHudEl.dataset.valid = 'true';
        this._resizeHudEl.hidden = false;
      }
    }

    const intentDx = e.clientX - drag.lastClientX || dxPx;
    const intentDy = e.clientY - drag.lastClientY || dyPx;
    drag.lastClientX = e.clientX;
    drag.lastClientY = e.clientY;

    if (drag.mode === 'move') {
      this._updateMoveDrag(drag, dxPx, dyPx, intentDx, intentDy, e.clientX, e.clientY);
    } else {
      this._updateResizeDrag(drag, dxPx, dyPx);
    }
  }

  _updateMoveDrag(drag, dxPx, dyPx, intentDx, intentDy, clientX, clientY) {
    const m = this.getGridMetrics();
    const rawLeft = drag.startCardRect.left - m.rect.left + dxPx;
    const rawTop = drag.startCardRect.top - m.rect.top + dyPx;
    const rawW = drag.startCardRect.width;
    const rawH = drag.startCardRect.height;

    // ±10px magnetic snap alignment guides against other widgets in frozen baseLayout
    const snap = this._computeSnapGuides(drag.baseLayout, drag.widgetId, rawLeft, rawTop, rawW, rawH);
    const snappedLeft = snap.snappedLeft;
    const snappedTop = snap.snappedTop;

    const visualDx = snappedLeft - (drag.startCardRect.left - m.rect.left);
    const visualDy = snappedTop - (drag.startCardRect.top - m.rect.top);
    drag.article.style.transform = `translate3d(${visualDx.toFixed(1)}px, ${visualDy.toFixed(1)}px, 0)`;

    // Check Smart Stack >= 350ms center-50% hover detection
    const hoveredMergeTarget = this._findCompatibleCenterHoverTarget(drag, clientX, clientY);
    if (hoveredMergeTarget) {
      if (drag.stackHoverTargetId !== hoveredMergeTarget.id) {
        this._clearStackMergeHover(drag);
        drag.stackHoverTargetId = hoveredMergeTarget.id;
        drag.stackHoverTimer = setTimeout(() => {
          if (!this._drag || this._drag.stackHoverTargetId !== hoveredMergeTarget.id) return;
          this._drag.confirmedMergeTargetId = hoveredMergeTarget.id;
          this._showStackMergeVisual(hoveredMergeTarget.id);
          // Revert any displaced cards to frozen baseLayout when entering merge state
          this.previewLayout(this._drag.baseLayout, this._drag.widgetId);
          if (this._ghostEl) this._ghostEl.hidden = true;
          this._announce(`松手可与 ${this.getWidgetLabel(hoveredMergeTarget)} 合并为智能叠放卡`);
        }, STACK_HOVER_MS);
      }
      if (drag.confirmedMergeTargetId) {
        return;
      }
    } else if (drag.stackHoverTargetId || drag.confirmedMergeTargetId) {
      this._clearStackMergeHover(drag);
      if (this._ghostEl) this._ghostEl.hidden = false;
    }

    // Project target cell purely against frozen baseLayout (zero-drift preview)
    const targetCol = clampInt(Math.round(snappedLeft / m.stepX) + 1, 1, GRID_COLS - drag.originRect.w + 1);
    const targetRow = clampInt(Math.round(snappedTop / m.stepY) + 1, 1, GRID_ROWS - drag.originRect.h + 1);

    const previewKey = `${targetCol},${targetRow}`;
    if (previewKey === drag.lastPreviewKey) return;
    drag.lastPreviewKey = previewKey;

    const result = resolvePlacement(
      drag.baseLayout,
      drag.widgetId,
      { x: targetCol, y: targetRow, w: drag.originRect.w, h: drag.originRect.h },
      { dx: intentDx, dy: intentDy }
    );
    drag.lastResult = result;

    if (this._ghostEl) {
      this._ghostEl.hidden = false;
      this._applyWidgetCoords(
        this._ghostEl,
        result.valid
          ? result.rect
          : { x: targetCol, y: targetRow, w: drag.originRect.w, h: drag.originRect.h }
      );
      this._ghostEl.dataset.dropValid = result.valid ? 'true' : 'false';
    }

    this.previewLayout(result.valid ? result.widgets : drag.baseLayout, drag.widgetId);
  }

  _updateResizeDrag(drag, dxPx, dyPx) {
    const m = this.getGridMetrics();
    const targetPxW = Math.max(m.cellW, drag.startCardRect.width + dxPx);
    const targetPxH = Math.max(m.cellH, drag.startCardRect.height + dyPx);
    const rawW = clampInt(Math.round((targetPxW + m.gapX) / m.stepX), 1, GRID_COLS);
    const rawH = clampInt(Math.round((targetPxH + m.gapY) / m.stepY), 1, GRID_ROWS);

    const previewKey = `${rawW}x${rawH}`;
    if (previewKey === drag.lastPreviewKey) return;
    drag.lastPreviewKey = previewKey;

    const active = drag.baseLayout.find((w) => w.id === drag.widgetId);
    const supportedSpans = this._getSupportedSpansForWidget(active);

    const result = resolveResize(drag.baseLayout, drag.widgetId, { w: rawW, h: rawH }, supportedSpans);
    drag.lastResult = result;

    const hudRect = result.valid
      ? result.rect
      : clampRect({ x: drag.originRect.x, y: drag.originRect.y, w: rawW, h: rawH });

    if (this._ghostEl) {
      this._ghostEl.hidden = false;
      this._applyWidgetCoords(this._ghostEl, hudRect);
      this._ghostEl.dataset.dropValid = result.valid ? 'true' : 'false';
    }

    if (this._resizeHudEl) {
      this._applyWidgetCoords(this._resizeHudEl, hudRect);
      this._resizeHudEl.textContent = `${hudRect.w} × ${hudRect.h}`;
      this._resizeHudEl.dataset.valid = result.valid ? 'true' : 'false';
      this._resizeHudEl.hidden = false;
    }

    this.previewLayout(result.valid ? result.widgets : drag.baseLayout, null);
  }

  _computeSnapGuides(baseLayout, activeId, rawLeft, rawTop, rawW, rawH) {
    let bestDx = Infinity;
    let snapLineX = null;
    let bestDy = Infinity;
    let snapLineY = null;

    const dragXs = [rawLeft, rawLeft + rawW / 2, rawLeft + rawW];
    const dragYs = [rawTop, rawTop + rawH / 2, rawTop + rawH];

    for (const other of baseLayout) {
      if (other.id === activeId) continue;
      const px = this.cellRectToPixels(other);
      const otherXs = [px.left, px.left + px.width / 2, px.left + px.width];
      const otherYs = [px.top, px.top + px.height / 2, px.top + px.height];

      for (const ox of otherXs) {
        for (const dxAnchor of dragXs) {
          const diff = ox - dxAnchor;
          if (Math.abs(diff) <= SNAP_GUIDE_THRESHOLD_PX && Math.abs(diff) < Math.abs(bestDx)) {
            bestDx = diff;
            snapLineX = ox;
          }
        }
      }
      for (const oy of otherYs) {
        for (const dyAnchor of dragYs) {
          const diff = oy - dyAnchor;
          if (Math.abs(diff) <= SNAP_GUIDE_THRESHOLD_PX && Math.abs(diff) < Math.abs(bestDy)) {
            bestDy = diff;
            snapLineY = oy;
          }
        }
      }
    }

    if (this._snapGuideXEl) {
      if (snapLineX !== null) {
        this._snapGuideXEl.style.left = `${Math.round(snapLineX)}px`;
        this._snapGuideXEl.hidden = false;
      } else {
        this._snapGuideXEl.hidden = true;
      }
    }

    if (this._snapGuideYEl) {
      if (snapLineY !== null) {
        this._snapGuideYEl.style.top = `${Math.round(snapLineY)}px`;
        this._snapGuideYEl.hidden = false;
      } else {
        this._snapGuideYEl.hidden = true;
      }
    }

    return {
      snappedLeft: snapLineX !== null ? rawLeft + bestDx : rawLeft,
      snappedTop: snapLineY !== null ? rawTop + bestDy : rawTop,
    };
  }

  _hideGuidesAndGhost() {
    if (this._snapGuideXEl) this._snapGuideXEl.hidden = true;
    if (this._snapGuideYEl) this._snapGuideYEl.hidden = true;
    if (this._ghostEl) {
      this._ghostEl.hidden = true;
      delete this._ghostEl.dataset.dropValid;
    }
    if (this._resizeHudEl) {
      this._resizeHudEl.hidden = true;
      delete this._resizeHudEl.dataset.valid;
    }
  }

  _findCompatibleCenterHoverTarget(drag, clientX, clientY) {
    const smartStack = this._deps.smartStack;
    if (!smartStack || typeof smartStack.canMergeIntoStack !== 'function') return null;
    const registryMap = this.getRegistryMap();
    const dragWidget = drag.baseLayout.find((w) => w.id === drag.widgetId);
    if (!dragWidget) return null;

    for (const candidate of drag.baseLayout) {
      if (candidate.id === drag.widgetId) continue;
      const el = this._nodeMap.get(candidate.id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      // Center 50% hot-zone: [left + 25%, right - 25%] x [top + 25%, bottom - 25%]
      const insetX = rect.width * 0.25;
      const insetY = rect.height * 0.25;
      if (
        clientX >= rect.left + insetX &&
        clientX <= rect.right - insetX &&
        clientY >= rect.top + insetY &&
        clientY <= rect.bottom - insetY
      ) {
        if (smartStack.canMergeIntoStack(dragWidget, candidate, registryMap)) {
          return candidate;
        }
      }
    }
    return null;
  }

  _showStackMergeVisual(targetId) {
    const el = this._nodeMap.get(targetId);
    if (!el) return;
    el.classList.add('is-stack-target');
    if (!el.querySelector(':scope > .stack-merge-badge')) {
      const badge = document.createElement('span');
      badge.className = 'stack-merge-badge';
      badge.textContent = '松手叠放';
      el.appendChild(badge);
    }
  }

  _clearStackMergeHover(drag) {
    if (!drag) return;
    if (drag.stackHoverTimer) {
      clearTimeout(drag.stackHoverTimer);
      drag.stackHoverTimer = null;
    }
    const prevIds = [drag.stackHoverTargetId, drag.confirmedMergeTargetId].filter(Boolean);
    for (const id of prevIds) {
      const el = this._nodeMap.get(id);
      if (!el) continue;
      el.classList.remove('is-stack-target');
      el.querySelector(':scope > .stack-merge-badge')?.remove();
    }
    drag.stackHoverTargetId = null;
    drag.confirmedMergeTargetId = null;
  }

  _handlePointerUp(e) {
    const drag = this._drag;
    if (!drag || e.pointerId !== drag.pointerId) return;

    this._drag = null;
    try {
      drag.captureTarget.releasePointerCapture?.(e.pointerId);
    } catch (_) {}

    const mergeTargetId = drag.confirmedMergeTargetId;
    this._clearStackMergeHover(drag);
    this._hideGuidesAndGhost();
    this.gridEl.classList.remove('is-drag-active');

    // Click (< 4px movement) opens WCAG 2.5.7 single-pointer positioning Popover!
    if (!drag.movedBeyondThreshold) {
      if (drag.triggerEl && drag.triggerEl.classList &&
          (drag.triggerEl.classList.contains('widget-drag-handle') ||
           drag.triggerEl.classList.contains('widget-resize-handle'))) {
        this._openPositionMenu(drag.widgetId, drag.triggerEl);
      }
      return;
    }

    // Capture dragged card's lifted visual rect BEFORE removing inline transform for smooth FLIP settle
    const firstRects = captureFirstRectsAndCancelGridFlip(this._nodeMap);
    drag.article.classList.remove('is-dragging');
    drag.article.style.transform = '';

    // 1. Confirmed Smart Stack merge
    if (mergeTargetId && this._deps.smartStack) {
      const merged = this._deps.smartStack.mergeIntoStack(
        drag.baseLayout,
        drag.widgetId,
        mergeTargetId,
        this.getRegistryMap()
      );
      if (merged.merged) {
        this.commitWidgets(merged.widgets, {
          recordUndo: true,
          toastText: '已合并为智能叠放卡',
          announceText: '已将组件合并为智能叠放卡',
        });
        return;
      }
    }

    // 2. Valid placement / resize drop
    if (drag.lastResult && drag.lastResult.valid) {
      const changed = drag.lastResult.movedIds && drag.lastResult.movedIds.length > 0;
      if (changed) {
        const dropped = drag.lastResult.widgets.find((w) => w.id === drag.widgetId);
        const label = this.getWidgetLabel(dropped);
        this.commitWidgets(drag.lastResult.widgets, {
          recordUndo: true,
          preCapturedFirstRects: firstRects,
          toastText: drag.mode === 'resize' ? `已调整 ${label} 尺寸` : `已移动 ${label}`,
          announceText: dropped
            ? `${label} 已放置在第 ${dropped.x} 列第 ${dropped.y} 行，尺寸 ${dropped.w} 乘 ${dropped.h}`
            : '布局已更新',
        });
        return;
      }
    }

    // 3. Invalid drop: settle smoothly back to originRect (320ms critically damped)
    for (const w of drag.baseLayout) {
      const el = this._nodeMap.get(w.id);
      if (el) this._applyWidgetCoords(el, w);
    }
    playSelectiveFlip(this._nodeMap, firstRects);
    if (drag.lastResult && !drag.lastResult.valid) {
      this._announce('目标区域空间不足，已退回原位');
    }
  }

  _handlePointerCancel(e) {
    const drag = this._drag;
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    this._cancelActiveDrag();
  }

  _cancelActiveDrag() {
    const drag = this._drag;
    if (!drag) return;
    this._drag = null;
    try {
      drag.captureTarget.releasePointerCapture?.(drag.pointerId);
    } catch (_) {}

    const firstRects = captureFirstRectsAndCancelGridFlip(this._nodeMap);
    this._clearStackMergeHover(drag);
    this._hideGuidesAndGhost();
    this.gridEl.classList.remove('is-drag-active');
    drag.article.classList.remove('is-dragging');
    drag.article.style.transform = '';

    for (const w of drag.baseLayout) {
      const el = this._nodeMap.get(w.id);
      if (el) this._applyWidgetCoords(el, w);
    }
    playSelectiveFlip(this._nodeMap, firstRects);
    this._announce('已取消拖动，组件退回原位');
  }

  // --------------------------------------------------------------------------
  // Live Preview & Store Commit Helpers
  // --------------------------------------------------------------------------

  /**
   * Preview candidate widget coordinates smoothly with selective FLIP (without mutating store).
   */
  previewLayout(widgets, activeDraggedId = null) {
    if (!Array.isArray(widgets)) return;
    const skip = activeDraggedId ? new Set([activeDraggedId]) : new Set();
    const firstRects = captureFirstRectsAndCancelGridFlip(this._nodeMap);
    for (const w of widgets) {
      if (w.id === activeDraggedId) continue;
      const el = this._nodeMap.get(w.id);
      if (el) this._applyWidgetCoords(el, w);
    }
    playSelectiveFlip(this._nodeMap, firstRects, skip);
  }

  commitWidgets(nextWidgets, opts = {}) {
    const {
      recordUndo = true,
      presetName,
      toastText = '',
      announceText = '',
      preCapturedFirstRects = null,
    } = opts;

    const firstRects = preCapturedFirstRects || captureFirstRectsAndCancelGridFlip(this._nodeMap);

    if (this._deps.store && typeof this._deps.store.commitLayout === 'function') {
      this._deps.store.commitLayout(nextWidgets, { recordUndo, presetName });
    }

    // Re-render with pre-captured FLIP rects so dragged card glides smoothly into its slot
    this.render(nextWidgets, { animate: false });
    if (firstRects && firstRects.size > 0) {
      playSelectiveFlip(this._nodeMap, firstRects);
    }

    if (toastText && this._deps.dialogUtils?.showToast) {
      this._deps.dialogUtils.showToast(toastText, {
        actionLabel: recordUndo && this._deps.store?.canUndo?.() ? '撤销' : '',
        onAction: () => {
          if (this._deps.store?.undo?.()) {
            this._announce('已撤销上一步布局更改');
          }
        },
      });
    }

    if (announceText) {
      this._announce(announceText);
    }
  }

  removeWidget(widgetId) {
    const target = this._widgets.find((w) => w.id === widgetId);
    if (!target) return;
    const label = this.getWidgetLabel(target);
    const nextWidgets = this._widgets.filter((w) => w.id !== widgetId);
    this.commitWidgets(nextWidgets, {
      recordUndo: true,
      toastText: `已移除 ${label}`,
      announceText: `已从桌面移除 ${label}`,
    });
  }

  updateWidgetViewPrefs(widgetId, patch) {
    if (!patch || typeof patch !== 'object') return;
    let changed = false;
    const nextWidgets = this._widgets.map((w) => {
      const cloned = cloneWidget(w);
      if (cloned.id === widgetId) {
        cloned.viewPrefs = { ...(cloned.viewPrefs || {}), ...patch };
        changed = true;
      } else if (cloned.type === 'smart-stack' && Array.isArray(cloned.children)) {
        cloned.children = cloned.children.map((c) => {
          if (c.id === widgetId) {
            changed = true;
            return { ...c, viewPrefs: { ...(c.viewPrefs || {}), ...patch } };
          }
          return c;
        });
      }
      return cloned;
    });
    if (!changed) return;
    this._widgets = nextWidgets;
    if (this._deps.store && typeof this._deps.store.updateSlice === 'function') {
      this._deps.store.updateSlice(
        'layout.widgets',
        nextWidgets,
        { debounceMs: 120 }
      );
    }
  }

  _getSupportedSpansForWidget(widget) {
    if (!widget) return [];
    const reg = this.getRegistryMap();
    if (widget.type === 'smart-stack' && this._deps.smartStack) {
      return this._deps.smartStack.getStackSupportedSpans(widget.children || [], reg);
    }
    return reg[widget.type]?.supportedSpans || [[widget.w, widget.h]];
  }

  _openPositionMenu(widgetId, triggerEl) {
    this._ensureDeps().then(() => {
      if (this._destroyed) return;
      this._deps.keyboardNav?.openPositionPopover?.(widgetId, triggerEl, this);
    });
  }

  /**
   * 1-click cycle to the next valid supportedSpan for a widget (instant FLIP resize).
   */
  cycleWidgetSize(widgetId) {
    const widget = this._widgets.find((w) => w.id === widgetId);
    if (!widget) return false;
    const spans = this._getSupportedSpansForWidget(widget)
      .map(normalizeSpanEntry)
      .filter(Boolean);
    const unique = [];
    const seen = new Set();
    for (const sp of spans) {
      const key = `${sp.w}x${sp.h}`;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(sp);
      }
    }
    if (unique.length <= 1) {
      this._deps.dialogUtils?.showToast?.('该组件暂无其他可选尺寸档位');
      return false;
    }

    unique.sort((a, b) => a.w * a.h - b.w * b.h || a.w - b.w || a.h - b.h);
    const curIdx = unique.findIndex((s) => s.w === widget.w && s.h === widget.h);
    const label = this.getWidgetLabel(widget);

    for (let offset = 1; offset < unique.length; offset += 1) {
      const next = unique[(Math.max(0, curIdx) + offset) % unique.length];
      const res = resolveResize(this._widgets, widgetId, next, unique);
      if (res.valid) {
        this.commitWidgets(res.widgets, {
          recordUndo: true,
          toastText: `已将 ${label} 切换为 ${res.rect.w}×${res.rect.h}`,
          announceText: `${label} 尺寸已切换为 ${res.rect.w} 乘 ${res.rect.h}`,
        });
        return true;
      }
    }

    this._deps.dialogUtils?.showToast?.(`周围空间不足，无法切换 ${label} 的尺寸`);
    this._announce(`周围空间不足，无法切换 ${label} 的尺寸`);
    return false;
  }

  /**
   * Deterministic one-click tidy (`一键整理`) packing all widgets cleanly without overlap.
   * Commits via `commitWidgets` (`recordUndo: true`) so Ctrl+Z restores the previous layout.
   */
  autoArrange() {
    if (this._widgets.length === 0) return false;
    const packed = computeAutoArrangeLayout(this._widgets);
    if (!packed) {
      this._deps.dialogUtils?.showToast?.('当前画布组件总面积较满，未能自动重排');
      return false;
    }

    const beforeById = new Map(this._widgets.map((w) => [w.id, w]));
    const changed = packed.some((w) => {
      const prev = beforeById.get(w.id);
      return !prev || prev.x !== w.x || prev.y !== w.y || prev.w !== w.w || prev.h !== w.h;
    });

    if (!changed) {
      this._deps.dialogUtils?.showToast?.('桌面组件已经排布整齐啦 ✨');
      return false;
    }

    this.commitWidgets(packed, {
      recordUndo: true,
      toastText: '已一键整理桌面布局 ✨',
      announceText: '已按阅读顺序一键整理桌面组件布局，可按 Ctrl+Z 撤销',
    });
    return true;
  }

  // --------------------------------------------------------------------------
  // Native [popover="auto"] Card Context Menu (modern-web-guidance `context-menu`)
  // --------------------------------------------------------------------------

  _ensureContextMenuDom() {
    if (typeof document === 'undefined' || !document.body) return null;
    if (!this._ctxAnchorEl || !this._ctxAnchorEl.isConnected) {
      let anchor = document.getElementById('widgetContextAnchor');
      if (!anchor) {
        anchor = document.createElement('span');
        anchor.id = 'widgetContextAnchor';
        anchor.className = 'menu-anchor';
        anchor.setAttribute('aria-hidden', 'true');
        document.body.appendChild(anchor);
      }
      this._ctxAnchorEl = anchor;
    }

    if (!this._ctxMenuEl || !this._ctxMenuEl.isConnected) {
      let menu = document.getElementById('widgetContextMenu');
      if (!menu) {
        menu = document.createElement('div');
        menu.id = 'widgetContextMenu';
        menu.className = 'popover-panel widget-context-menu';
        // Use setAttribute('popover', 'auto') per popover-polyfill rules
        menu.setAttribute('popover', 'auto');
        menu.setAttribute('aria-label', '组件快捷操作菜单');
        document.body.appendChild(menu);
      }

      if (!menu.dataset.ctxBound) {
        menu.dataset.ctxBound = '1';
        menu.addEventListener('keydown', (e) => {
          const items = Array.from(menu.querySelectorAll('button:not(:disabled)'));
          if (items.length === 0) return;
          const idx = items.indexOf(document.activeElement);
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            items[(idx + 1 + items.length) % items.length]?.focus();
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            items[(idx - 1 + items.length) % items.length]?.focus();
          } else if (e.key === 'Home') {
            e.preventDefault();
            items[0]?.focus();
          } else if (e.key === 'End') {
            e.preventDefault();
            items[items.length - 1]?.focus();
          }
        });
      }
      this._ctxMenuEl = menu;
    }

    return { anchor: this._ctxAnchorEl, menu: this._ctxMenuEl };
  }

  _closeContextMenu() {
    const menu = this._ctxMenuEl;
    if (!menu) return;
    if (this._deps.dialogUtils?.closePopoverAnimated) {
      this._deps.dialogUtils.closePopoverAnimated(menu);
    } else if (typeof menu.hidePopover === 'function') {
      try {
        if (menu.matches(':popover-open')) menu.hidePopover();
      } catch (_) {}
    } else {
      menu.classList.remove(':popover-open');
    }
  }

  _positionContextMenuFallback(menu, clientX, clientY) {
    const pad = 12;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const rect = menu.getBoundingClientRect();
    const popW = rect.width || menu.offsetWidth || 236;
    const popH = rect.height || menu.offsetHeight || 220;
    const left = Math.max(pad, Math.min(clientX, vw - popW - pad));
    const top = Math.max(pad, Math.min(clientY, vh - popH - pad));
    menu.style.position = 'fixed';
    menu.style.inset = 'auto';
    menu.style.margin = '0';
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  _openWidgetContextMenu(widgetId, clientX, clientY) {
    this._ensureDeps().then(() => {
      if (this._destroyed) return;
      const widget = this._widgets.find((w) => w.id === widgetId);
      if (!widget) return;

      const dom = this._ensureContextMenuDom();
      if (!dom) return;
      const { anchor, menu } = dom;
      const reg = this.getRegistryMap();
      const label = this.getWidgetLabel(widget);

      menu.replaceChildren();

      // 1. Header
      const header = document.createElement('div');
      header.className = 'ctx-menu-header';
      const titleSpan = document.createElement('span');
      titleSpan.className = 'ctx-menu-title';
      titleSpan.textContent = label;
      const sizeTag = document.createElement('span');
      sizeTag.className = 'ctx-menu-span-badge tabular-nums';
      sizeTag.textContent = `${widget.w}×${widget.h}`;
      header.append(titleSpan, sizeTag);
      menu.appendChild(header);

      // 2. Quick Size Chips (S / M / L valid spans -> instant FLIP resize)
      const rawSpans = this._getSupportedSpansForWidget(widget)
        .map(normalizeSpanEntry)
        .filter(Boolean);
      const uniqueSpans = [];
      const seenSpan = new Set();
      for (const sp of rawSpans) {
        const key = `${sp.w}x${sp.h}`;
        if (!seenSpan.has(key)) {
          seenSpan.add(key);
          uniqueSpans.push(sp);
        }
      }
      uniqueSpans.sort((a, b) => a.w * a.h - b.w * b.h || a.w - b.w || a.h - b.h);

      if (uniqueSpans.length > 0) {
        const sec = document.createElement('div');
        sec.className = 'ctx-menu-section';

        const secTitle = document.createElement('p');
        secTitle.className = 'ctx-menu-label';
        secTitle.textContent = '快捷尺寸';

        const chips = document.createElement('div');
        chips.className = 'ctx-span-chips';
        chips.setAttribute('role', 'group');
        chips.setAttribute('aria-label', '切换卡片尺寸');

        const tierLabels = uniqueSpans.length <= 3 ? ['S', 'M', 'L'] : ['S', 'M', 'L', 'XL'];
        uniqueSpans.forEach((sp, idx) => {
          const isCurrent = widget.w === sp.w && widget.h === sp.h;
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = `ctx-span-chip${isCurrent ? ' is-active' : ''}`;
          chip.setAttribute('aria-pressed', isCurrent ? 'true' : 'false');
          const prefix = idx < tierLabels.length && uniqueSpans.length > 1 ? `${tierLabels[idx]} ` : '';
          chip.textContent = `${prefix}${sp.w}×${sp.h}`;
          chip.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (isCurrent) {
              this._closeContextMenu();
              return;
            }
            const res = resolveResize(this._widgets, widgetId, sp, uniqueSpans);
            this._closeContextMenu();
            if (res.valid) {
              this.commitWidgets(res.widgets, {
                recordUndo: true,
                toastText: `已将 ${label} 调整为 ${sp.w}×${sp.h}`,
                announceText: `${label} 尺寸已调整为 ${sp.w} 乘 ${sp.h}`,
              });
            } else {
              this._deps.dialogUtils?.showToast?.(`无法调整至 ${sp.w}×${sp.h}，周围空间不足`);
            }
          });
          chips.appendChild(chip);
        });

        sec.append(secTitle, chips);
        menu.appendChild(sec);
      }

      // 3. Smart Stack Switch / Unstack section
      if (widget.type === 'smart-stack' && Array.isArray(widget.children) && widget.children.length > 0) {
        const stackSec = document.createElement('div');
        stackSec.className = 'ctx-menu-section';

        const stackLabel = document.createElement('p');
        stackLabel.className = 'ctx-menu-label';
        stackLabel.textContent = `叠放切换（${widget.children.length} 张）`;

        const pageChips = document.createElement('div');
        pageChips.className = 'ctx-span-chips';
        const activeIdx = Math.max(
          0,
          Math.min(Number(widget.viewPrefs?.activeIndex || 0), widget.children.length - 1)
        );

        widget.children.forEach((child, idx) => {
          const childName = reg[child.type]?.name || child.type;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = `ctx-span-chip${idx === activeIdx ? ' is-active' : ''}`;
          btn.setAttribute('aria-pressed', idx === activeIdx ? 'true' : 'false');
          btn.textContent = childName;
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this._closeContextMenu();
            this.updateWidgetViewPrefs(widgetId, { activeIndex: idx });
            this.render(this._widgets, { animate: false });
            this._announce(`已切换叠放卡至 ${childName}`);
          });
          pageChips.appendChild(btn);
        });

        stackSec.append(stackLabel, pageChips);

        const activeChild = widget.children[activeIdx];
        if (activeChild && this._deps.smartStack?.unstackChild) {
          const activeChildName = reg[activeChild.type]?.name || activeChild.type;
          const unstackBtn = document.createElement('button');
          unstackBtn.type = 'button';
          unstackBtn.className = 'ctx-menu-item';
          unstackBtn.append(createSvgIcon('icon-external'));
          const span = document.createElement('span');
          span.textContent = `拆出当前「${activeChildName}」`;
          unstackBtn.append(span);
          unstackBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            this._closeContextMenu();
            const res = this._deps.smartStack.unstackChild(this._widgets, widgetId, activeChild.id, {
              registryMap: reg,
            });
            if (res.unstacked) {
              this.commitWidgets(res.widgets, {
                recordUndo: true,
                toastText: res.autoUnwrapped
                  ? `已拆出 ${activeChildName} 并还原为独立卡片`
                  : `已从叠放卡拆出 ${activeChildName}`,
              });
            } else {
              this._deps.dialogUtils?.showToast?.('桌面暂无空余格位可放置拆出的组件');
            }
          });
          stackSec.appendChild(unstackBtn);
        }

        menu.appendChild(stackSec);
      }

      const divider = document.createElement('hr');
      divider.className = 'ctx-menu-divider';
      menu.appendChild(divider);

      // 4. Primary Actions
      const editToggleBtn = document.createElement('button');
      editToggleBtn.type = 'button';
      editToggleBtn.className = 'ctx-menu-item';
      editToggleBtn.append(createSvgIcon('icon-edit'));
      const editLabel = document.createElement('span');
      editLabel.textContent = this._editMode ? '退出编辑桌面' : '进入编辑桌面';
      editToggleBtn.append(editLabel);
      editToggleBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this._closeContextMenu();
        this.setEditMode(!this._editMode);
      });

      const posBtn = document.createElement('button');
      posBtn.type = 'button';
      posBtn.className = 'ctx-menu-item';
      posBtn.append(createSvgIcon('icon-more'));
      const posLabel = document.createElement('span');
      posLabel.textContent = '精准微移与叠放设置…';
      posBtn.append(posLabel);
      posBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this._closeContextMenu();
        const cardEl = this._nodeMap.get(widgetId);
        const trigger = cardEl?.querySelector('.widget-menu-btn') || cardEl;
        this._openPositionMenu(widgetId, trigger);
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'ctx-menu-item is-danger';
      removeBtn.append(createSvgIcon('icon-trash'));
      const removeLabel = document.createElement('span');
      removeLabel.textContent = '移除此卡片';
      removeBtn.append(removeLabel);
      removeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this._closeContextMenu();
        this.removeWidget(widgetId);
      });

      menu.append(editToggleBtn, posBtn, removeBtn);

      // Position invisible .menu-anchor at exact cursor coordinates
      anchor.style.left = `${Math.round(clientX)}px`;
      anchor.style.top = `${Math.round(clientY)}px`;

      const hasNativeAnchor = Boolean(
        typeof window !== 'undefined' &&
        window.CSS &&
        typeof window.CSS.supports === 'function' &&
        window.CSS.supports('position-area', 'block-end') &&
        window.CSS.supports('anchor-name', '--a')
      );

      // Clear any stale inline fallback coordinates before opening
      menu.style.position = '';
      menu.style.inset = '';
      menu.style.margin = '';
      menu.style.left = '';
      menu.style.top = '';

      // Open via showPopover({ source: anchor }) per modern-web-guidance `context-menu`
      try {
        if (menu.matches(':popover-open') && typeof menu.hidePopover === 'function') {
          menu.hidePopover();
        }
      } catch (_) {}

      let openedWithSource = false;
      try {
        if (typeof menu.showPopover === 'function') {
          menu.showPopover({ source: anchor });
          openedWithSource = true;
        } else {
          menu.classList.add(':popover-open');
        }
      } catch (_) {
        try {
          menu.showPopover?.();
        } catch (__) {
          menu.classList.add(':popover-open');
        }
      }

      if (!hasNativeAnchor || !openedWithSource) {
        this._positionContextMenuFallback(menu, clientX, clientY);
      } else {
        // Verify anchor positioning actually placed the popover on-screen (guards partial browser impls)
        requestAnimationFrame(() => {
          try {
            if (!menu.matches(':popover-open')) return;
            const r = menu.getBoundingClientRect();
            const vw = window.innerWidth || 1280;
            const vh = window.innerHeight || 800;
            const unanchored = r.left <= 2 && r.top <= 2 && (clientX > 40 || clientY > 40);
            const clipped = r.right > vw - 6 || r.bottom > vh - 6 || r.left < 6 || r.top < 6;
            if (unanchored || clipped) {
              this._positionContextMenuFallback(menu, clientX, clientY);
            }
          } catch (_) {}
        });
      }

      // Route keyboard focus to first enabled control inside the menu
      const firstFocusable = menu.querySelector('button:not(:disabled)');
      firstFocusable?.focus?.({ preventScroll: true });
    });
  }

  // --------------------------------------------------------------------------
  // WCAG 2.5.7 Click-to-Place Canvas Target Mode
  // --------------------------------------------------------------------------

  isClickToPlaceActive() {
    return Boolean(this._clickPlaceWidgetId);
  }

  enterClickToPlace(widgetId) {
    const widget = this._widgets.find((w) => w.id === widgetId);
    if (!widget || !this.gridEl) return;
    this.exitClickToPlace();

    this._clickPlaceWidgetId = widgetId;
    const baseLayout = this._widgets.map(cloneWidget);
    const overlay = document.createElement('div');
    overlay.className = 'click-place-overlay';
    overlay.setAttribute('role', 'group');
    overlay.setAttribute('aria-label', `点击画布网格放置 ${this.getWidgetLabel(widget)}，按 Esc 取消`);

    const frag = document.createDocumentFragment();
    for (let row = 1; row <= GRID_ROWS; row += 1) {
      for (let col = 1; col <= GRID_COLS; col += 1) {
        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = 'click-place-cell';
        cell.dataset.col = String(col);
        cell.dataset.row = String(row);
        cell.setAttribute('aria-label', `放置到第 ${col} 列第 ${row} 行`);

        const preview = () => {
          const res = resolvePlacement(baseLayout, widgetId, { x: col, y: row, w: widget.w, h: widget.h });
          if (this._ghostEl) {
            this._ghostEl.hidden = false;
            this._applyWidgetCoords(
              this._ghostEl,
              res.valid ? res.rect : clampRect({ x: col, y: row, w: widget.w, h: widget.h })
            );
            this._ghostEl.dataset.dropValid = res.valid ? 'true' : 'false';
          }
        };

        cell.addEventListener('pointerenter', preview);
        cell.addEventListener('focus', preview);
        cell.addEventListener('click', (e) => {
          e.stopPropagation();
          const res = resolvePlacement(baseLayout, widgetId, { x: col, y: row, w: widget.w, h: widget.h });
          this.exitClickToPlace();
          if (res.valid) {
            const label = this.getWidgetLabel(widget);
            this.commitWidgets(res.widgets, {
              recordUndo: true,
              toastText: `已将 ${label} 移至 (${res.rect.x}, ${res.rect.y})`,
              announceText: `已将 ${label} 放置在第 ${res.rect.x} 列第 ${res.rect.y} 行`,
            });
          } else {
            this._announce('该位置空间不足，未移动组件');
          }
        });
        frag.appendChild(cell);
      }
    }

    overlay.appendChild(frag);
    this._clickPlaceOverlayEl = overlay;
    this.gridEl.appendChild(overlay);
    this._announce(`请点击画布任意网格放置 ${this.getWidgetLabel(widget)}，按 Esc 取消`);
  }

  exitClickToPlace() {
    this._clickPlaceWidgetId = null;
    if (this._clickPlaceOverlayEl) {
      this._clickPlaceOverlayEl.remove();
      this._clickPlaceOverlayEl = null;
    }
    this._hideGuidesAndGhost();
  }

  _announce(text) {
    if (this._deps.dialogUtils && typeof this._deps.dialogUtils.announceStatus === 'function') {
      this._deps.dialogUtils.announceStatus(text);
    }
  }

  // --------------------------------------------------------------------------
  // Teardown
  // --------------------------------------------------------------------------

  destroy() {
    this._destroyed = true;
    this._clearPointerGlow();
    this._closeContextMenu();
    if (this._drag) this._cancelActiveDrag();
    this.exitClickToPlace();
    if (this._kbdController && typeof this._kbdController.destroy === 'function') {
      this._kbdController.destroy();
      this._kbdController = null;
    }
    this._unmountAllWidgets();
    this._removeEmptyRecoveryCard();
    for (const fn of this._cleanups) {
      try {
        fn();
      } catch (_) {}
    }
    this._cleanups = [];
    this._ghostEl?.remove();
    this._resizeHudEl?.remove();
    this._snapGuideXEl?.remove();
    this._snapGuideYEl?.remove();
    this._ghostEl = null;
    this._resizeHudEl = null;
    this._snapGuideXEl = null;
    this._snapGuideYEl = null;
  }
}
