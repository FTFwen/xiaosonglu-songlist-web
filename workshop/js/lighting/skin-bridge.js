/**
 * workshop/js/lighting/skin-bridge.js
 * Coordinates the classic IIFE festival skin engine (`window.XSLFestivalSkin` / `midautumn-skin.js`)
 * with the ES Module `LightingEngine` (`#lighting/engine`):
 *  - Yields/restores LightingEngine Canvas immediately on `xsl-skin-changed` (single-RAF guarantee)
 *  - Enforces Christmas light-surface protection (NEVER sets `data-ambience-time="night"`,
 *    `data-time="night"`, or `color-scheme: dark` under `christmas`)
 *  - Synchronizes `#festivalSkinBtn`, `#midautumnSkinToggle` (+ `#midautumnStatusTag`), and
 *    `#christmasSkinToggle` (+ `#christmasStatusTag`)
 *  - Provides `subscribe(fn)` for reactive UI consumers.
 */

const SKIN_STORAGE_KEY = 'xsl_festival_skin_pref';
const LEGACY_SKIN_KEY = 'xsl_midautumn_skin_pref';
const MOTION_STORAGE_KEY = 'xsl_festival_motion_pref';
const VALID_PREFS = new Set(['auto', 'default', 'midautumn', 'christmas']);

let initialized = false;
let lightingRef = null;
let lightingPromise = null;
const listeners = new Set();
const cleanups = [];

function resolveLightingEngine() {
  if (lightingRef) return Promise.resolve(lightingRef);
  if (!lightingPromise) {
    lightingPromise = import('#lighting/engine')
      .then((mod) => {
        lightingRef = mod.lightingEngine;
        return lightingRef;
      })
      .catch(() => null);
  }
  return lightingPromise;
}

function getFestivalApi() {
  if (typeof window === 'undefined') return null;
  return window.XSLFestivalSkin || window.MidAutumnSkin || null;
}

function enforceChristmasLightProtection() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (root.dataset.skin !== 'christmas') return;

  if (root.getAttribute('data-ambience-time') === 'night') {
    root.removeAttribute('data-ambience-time');
  }
  if (root.getAttribute('data-time') === 'night') {
    root.removeAttribute('data-time');
  }
  if (root.style.colorScheme === 'dark') {
    root.style.colorScheme = 'light';
  }
  const metaCs = document.querySelector('meta[name="color-scheme"]');
  if (metaCs && metaCs.content === 'dark') {
    metaCs.content = 'light';
  }
}

function syncMotionPills() {
  if (typeof document === 'undefined') return;
  const motion = skinBridge.getMotionPref();
  const snowBtn = document.getElementById('atmosphereMotionSnow');
  const cursorBtn = document.getElementById('atmosphereMotionCursor');
  if (snowBtn) {
    snowBtn.classList.toggle('is-on', Boolean(motion.snow));
    snowBtn.setAttribute('aria-pressed', motion.snow ? 'true' : 'false');
  }
  if (cursorBtn) {
    cursorBtn.classList.toggle('is-on', Boolean(motion.cursor));
    cursorBtn.setAttribute('aria-pressed', motion.cursor ? 'true' : 'false');
  }
}

function syncToggleControls(activeSkin) {
  if (typeof document === 'undefined') return;
  const api = getFestivalApi();
  const pref = skinBridge.getPreference();

  // Unified Atmosphere & Skin Center choice cards + auto chip
  const skinGroup = document.getElementById('atmosphereSkinGroup');
  if (skinGroup) {
    for (const card of skinGroup.querySelectorAll('[data-skin-choice]')) {
      const target = card.dataset.skinChoice;
      const isActive = target === 'auto' ? pref === 'auto' : activeSkin === target;
      card.classList.toggle('is-active', isActive);
      card.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    }
  }
  const autoChip = document.getElementById('atmosphereSkinAutoBtn');
  if (autoChip) {
    const isAuto = pref === 'auto';
    autoChip.classList.toggle('is-active', isAuto);
    autoChip.setAttribute('aria-pressed', isAuto ? 'true' : 'false');
  }

  const xmasMotionRow = document.getElementById('atmosphereXmasMotionRow');
  if (xmasMotionRow) {
    xmasMotionRow.hidden = activeSkin !== 'christmas';
  }
  syncMotionPills();

  const midToggle = document.getElementById('midautumnSkinToggle');
  const midTag = document.getElementById('midautumnStatusTag');
  if (midToggle && 'checked' in midToggle) {
    midToggle.checked = activeSkin === 'midautumn';
  }
  if (midTag) {
    const inPeriod = Boolean(api?.isMidAutumnPeriod?.());
    midTag.textContent = activeSkin === 'midautumn' ? '已开启' : (inPeriod ? '佳节开启' : '未启用');
  }

  const xmasToggle = document.getElementById('christmasSkinToggle');
  const xmasTag = document.getElementById('christmasStatusTag');
  if (xmasToggle && 'checked' in xmasToggle) {
    xmasToggle.checked = activeSkin === 'christmas';
  }
  if (xmasTag) {
    const inPeriod = Boolean(api?.isChristmasPeriod?.());
    xmasTag.textContent = activeSkin === 'christmas' ? '已开启' : (inPeriod ? '圣诞周开启' : '未启用');
  }

  // Ensure #festivalSkinBtn compatibility hook stays synchronized
  const btn = document.getElementById('festivalSkinBtn');
  if (btn) {
    btn.classList.toggle('active', activeSkin !== 'default');
    btn.classList.toggle('is-christmas', activeSkin === 'christmas');
    btn.classList.toggle('is-midautumn', activeSkin === 'midautumn');
  }
}

function bindToggleControls() {
  if (typeof document === 'undefined') return;

  const skinGroup = document.getElementById('atmosphereSkinGroup');
  if (skinGroup && !skinGroup.dataset.skinBridgeBound) {
    skinGroup.dataset.skinBridgeBound = '1';
    const onGroupClick = (e) => {
      const btn = e.target.closest('[data-skin-choice]');
      if (!btn) return;
      e.stopPropagation();
      const target = btn.dataset.skinChoice;
      if (VALID_PREFS.has(target)) {
        skinBridge.setSkin(target);
      }
    };
    skinGroup.addEventListener('click', onGroupClick);
    cleanups.push(() => {
      skinGroup.removeEventListener('click', onGroupClick);
      delete skinGroup.dataset.skinBridgeBound;
    });
  }

  const autoChip = document.getElementById('atmosphereSkinAutoBtn');
  if (autoChip && !autoChip.dataset.skinBridgeBound) {
    autoChip.dataset.skinBridgeBound = '1';
    const onAutoClick = (e) => {
      e.stopPropagation();
      skinBridge.setSkin('auto');
    };
    autoChip.addEventListener('click', onAutoClick);
    cleanups.push(() => {
      autoChip.removeEventListener('click', onAutoClick);
      delete autoChip.dataset.skinBridgeBound;
    });
  }

  const xmasMotionRow = document.getElementById('atmosphereXmasMotionRow');
  if (xmasMotionRow && !xmasMotionRow.dataset.skinBridgeBound) {
    xmasMotionRow.dataset.skinBridgeBound = '1';
    const onMotionClick = (e) => {
      const pill = e.target.closest('[data-motion-key]');
      if (!pill) return;
      e.stopPropagation();
      const key = pill.dataset.motionKey;
      if (key === 'snow' || key === 'cursor') {
        const cur = skinBridge.getMotionPref();
        skinBridge.setMotionPref({ [key]: !cur[key] });
        syncMotionPills();
      }
    };
    xmasMotionRow.addEventListener('click', onMotionClick);
    cleanups.push(() => {
      xmasMotionRow.removeEventListener('click', onMotionClick);
      delete xmasMotionRow.dataset.skinBridgeBound;
    });
  }

  const midToggle = document.getElementById('midautumnSkinToggle');
  if (midToggle && !midToggle.dataset.skinBridgeBound) {
    midToggle.dataset.skinBridgeBound = '1';
    const onMidChange = () => {
      skinBridge.setSkin(midToggle.checked ? 'midautumn' : 'default');
    };
    midToggle.addEventListener('change', onMidChange);
    cleanups.push(() => {
      midToggle.removeEventListener('change', onMidChange);
      delete midToggle.dataset.skinBridgeBound;
    });
  }

  const xmasToggle = document.getElementById('christmasSkinToggle');
  if (xmasToggle && !xmasToggle.dataset.skinBridgeBound) {
    xmasToggle.dataset.skinBridgeBound = '1';
    const onXmasChange = () => {
      skinBridge.setSkin(xmasToggle.checked ? 'christmas' : 'default');
    };
    xmasToggle.addEventListener('change', onXmasChange);
    cleanups.push(() => {
      xmasToggle.removeEventListener('change', onXmasChange);
      delete xmasToggle.dataset.skinBridgeBound;
    });
  }
}

function notifyListeners() {
  const snapshot = {
    skin: skinBridge.getActiveSkin(),
    pref: skinBridge.getPreference(),
    motion: skinBridge.getMotionPref(),
  };
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch (err) {
      console.warn('[SkinBridge] subscriber error:', err);
    }
  }
}

function syncWithLightingEngine(skinId) {
  const isFestival = skinId === 'christmas' || skinId === 'midautumn';
  if (skinId === 'christmas') {
    enforceChristmasLightProtection();
  }

  resolveLightingEngine().then((engine) => {
    if (!engine) return;
    engine.yieldCanvasToSkin(isFestival);
    if (skinId === 'default') {
      // Restore natural 4-period lighting attributes when returning from festival skin
      engine.applyState({});
    } else if (skinId === 'christmas') {
      enforceChristmasLightProtection();
    }
  });
}

export const skinBridge = {
  /**
   * Initialize bridge between `window.XSLFestivalSkin`, DOM controls, and `lightingEngine`.
   * @param {{ lightingEngine?: object }} [opts]
   */
  init(opts = {}) {
    if (opts && opts.lightingEngine) {
      lightingRef = opts.lightingEngine;
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // Expose synchronous stopParticles hook for classic midautumn-skin.js compatibility
    if (!window.WeatherAmbience) {
      window.WeatherAmbience = {
        stopParticles() {
          if (lightingRef) {
            lightingRef.yieldCanvasToSkin(true);
          } else {
            resolveLightingEngine().then((eng) => eng?.yieldCanvasToSkin?.(true));
          }
        },
      };
    }

    if (!initialized) {
      initialized = true;

      const onSkinChanged = (e) => {
        const skin = e?.detail?.skin || skinBridge.getActiveSkin();
        syncWithLightingEngine(skin);
        syncToggleControls(skin);
        notifyListeners();
      };

      const onMotionChanged = () => {
        syncMotionPills();
        notifyListeners();
      };

      window.addEventListener('xsl-skin-changed', onSkinChanged);
      window.addEventListener('xsl-festival-motion-changed', onMotionChanged);
      cleanups.push(
        () => window.removeEventListener('xsl-skin-changed', onSkinChanged),
        () => window.removeEventListener('xsl-festival-motion-changed', onMotionChanged)
      );
    }

    bindToggleControls();

    const active = skinBridge.getActiveSkin();
    syncWithLightingEngine(active);
    syncToggleControls(active);
  },

  getActiveSkin() {
    const api = getFestivalApi();
    if (api && typeof api.getActiveSkinId === 'function') {
      return api.getActiveSkinId();
    }
    if (typeof document !== 'undefined') {
      const ds = document.documentElement.dataset.skin;
      if (ds === 'christmas' || ds === 'midautumn') return ds;
    }
    return 'default';
  },

  getPreference() {
    const api = getFestivalApi();
    if (api && typeof api.getPreference === 'function') {
      return api.getPreference();
    }
    try {
      const pref = localStorage.getItem(SKIN_STORAGE_KEY);
      if (pref && VALID_PREFS.has(pref)) return pref;
      const legacy = localStorage.getItem(LEGACY_SKIN_KEY);
      if (legacy === 'on') return 'midautumn';
      if (legacy === 'off') return 'default';
    } catch (_) {}
    return 'auto';
  },

  setSkin(pref) {
    const target = VALID_PREFS.has(pref) ? pref : 'default';
    const api = getFestivalApi();
    if (api && typeof api.setPreference === 'function') {
      api.setPreference(target, { transition: true });
      enforceChristmasLightProtection();
      return skinBridge.getActiveSkin();
    }

    // Fallback when classic midautumn-skin.js is unavailable
    try {
      if (target === 'auto') {
        localStorage.removeItem(SKIN_STORAGE_KEY);
        localStorage.removeItem(LEGACY_SKIN_KEY);
      } else {
        localStorage.setItem(SKIN_STORAGE_KEY, target);
        localStorage.setItem(LEGACY_SKIN_KEY, target === 'midautumn' ? 'on' : 'off');
      }
    } catch (_) {}

    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      if (target === 'christmas') {
        root.setAttribute('data-skin', 'christmas');
        root.removeAttribute('data-midautumn-skin');
        enforceChristmasLightProtection();
      } else if (target === 'midautumn') {
        root.setAttribute('data-skin', 'midautumn');
        root.setAttribute('data-midautumn-skin', 'true');
      } else {
        root.removeAttribute('data-skin');
        root.removeAttribute('data-midautumn-skin');
      }
    }

    const active = skinBridge.getActiveSkin();
    syncWithLightingEngine(active);
    syncToggleControls(active);
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('xsl-skin-changed', { detail: { skin: active, pref: target } }));
    }
    notifyListeners();
    return active;
  },

  getMotionPref() {
    const api = getFestivalApi();
    if (api && typeof api.getMotionPref === 'function') {
      return api.getMotionPref();
    }
    try {
      const raw = localStorage.getItem(MOTION_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          snow: typeof parsed?.snow === 'boolean' ? parsed.snow : true,
          cursor: typeof parsed?.cursor === 'boolean' ? parsed.cursor : true,
        };
      }
    } catch (_) {}
    return { snow: true, cursor: true };
  },

  setMotionPref(patch) {
    const api = getFestivalApi();
    if (api && typeof api.setMotionPref === 'function') {
      const next = api.setMotionPref(patch);
      notifyListeners();
      return next;
    }
    const cur = skinBridge.getMotionPref();
    const next = {
      snow: typeof patch?.snow === 'boolean' ? patch.snow : cur.snow,
      cursor: typeof patch?.cursor === 'boolean' ? patch.cursor : cur.cursor,
    };
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, JSON.stringify(next));
    } catch (_) {}
    notifyListeners();
    return next;
  },

  isChristmasPeriod(date) {
    const api = getFestivalApi();
    if (api && typeof api.isChristmasPeriod === 'function') return api.isChristmasPeriod(date);
    const d = date || new Date();
    return d.getMonth() === 11 && d.getDate() >= 20 && d.getDate() <= 28;
  },

  isMidAutumnPeriod(date) {
    const api = getFestivalApi();
    if (api && typeof api.isMidAutumnPeriod === 'function') return api.isMidAutumnPeriod(date);
    return false;
  },

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  destroy() {
    for (const fn of cleanups) {
      try { fn(); } catch (_) {}
    }
    cleanups.length = 0;
    listeners.clear();
    initialized = false;
  },
};
