/**
 * workshop/js/lighting/engine.js
 * Unified Physical 4-Period x Weather Lighting & Botanical Interactive Sky Engine
 * (`LightingEngine` / `lightingEngine`).
 *
 * Architecture:
 *  - 1 pure CSS optical layer driven by solar/lunar azimuth (`--light-angle`), color temperature
 *    (`--light-tint`), and weather modulation (`clear` / `cloudy` / `mist` / `rain` / `snow`).
 *  - 1 silky 60fps Single-RAF Canvas Particle & Interactive Sky layer:
 *      * Always alive across ALL 4 periods x weather modes when enabled:
 *        - `noon-botanical`  : far bokeh orbs + Komorebi sunlit motes + 3D-fluttering Viridis leaves & cream petals
 *        - `dawn-dew`        : peach/lavender bokeh + floating dandelion seeds + morning dew sparkles
 *        - `sunset-glow`     : amber/apricot/rose bokeh + glowing sunset embers + backlit dandelion seeds & leaves
 *        - `night-fireflies` : multi-size twinkling starlight + breathing golden fireflies + periodic shooting stars
 *        - `rain`            : 3-depth parallax raindrops + lower-viewport water splash ripples + silver mist shimmer
 *        - `snow`            : 3-depth soft-bokeh snowflakes + crisp 6-point crystal star flakes in wind waves
 *        - `mist-drift`      : dreamy slow mist-light bokeh orbs + gentle floating sage leaves & spore motes
 *      * Interactive Pointer Magic (all inside the SAME single RAF loop — 0 extra RAFs):
 *        - Physically damped botanical wind field around moving cursor (~140px radius)
 *        - Refined period-tinted luminous cursor stardust/dewdrop trail (capped <= 42)
 *        - Open-backdrop click liquid-glass ripple ring + botanical micro-burst
 *        - Custom event bursts: `xsl-todo-celebrate` & `xsl-fx-burst` (`heart` / `sparkle` / `leaf`)
 *        - Playing music floating notes (`♪` / `♫`) rising from `.radio-vinyl` via `xsl-radio-state`
 *        - Smooth damped wallpaper depth parallax (`--parallax-x` ±7px, `--parallax-y` ±5px on `.wallpaper-stage`)
 *  - Strict 60fps, A11y & Festival Skin Guardrails:
 *      * 100% festival skin mutual exclusion (`christmas` / `midautumn`): immediate Canvas RAF yield & parallax reset
 *      * Strict `dt <= 0.033` clamp; 0 RAF on hidden tab, `motionPaused`, `prefers-reduced-motion: reduce`,
 *        `contentvisibilityautostatechange` (`skipped`), or `html.motion-scrolling`
 *      * Demand-only sleep when `particlesEnabled === false` & `interactiveFx === true` (0 RAF once FX decay to 0)
 *      * Strict Christmas light-surface protection in `_applyDomLighting()`
 */

const VALID_TIME_MODES = new Set(['auto', 'dawn', 'noon', 'sunset', 'night']);
const VALID_WEATHERS = new Set(['clear', 'cloudy', 'mist', 'rain', 'snow']);

const PERIOD_SPECS = Object.freeze({
  dawn: Object.freeze({ angle: '135deg', tint: '#fde3c4', defaultIntensity: 0.78 }),
  noon: Object.freeze({ angle: '180deg', tint: '#f8f7de', defaultIntensity: 0.72 }),
  sunset: Object.freeze({ angle: '225deg', tint: '#f2be8f', defaultIntensity: 0.8 }),
  night: Object.freeze({ angle: '160deg', tint: '#c8d8f0', defaultIntensity: 0.85 }),
});

const LEAF_COLORS_NOON = Object.freeze(['#7ea044', '#9ebc5e', '#c0d684']);
const LEAF_COLORS_MIST = Object.freeze(['#88a25a', '#a8be7c', '#c6d6a4']);
const LEAF_COLORS_SUNSET = Object.freeze(['#d98b3c', '#c89b44', '#9aa84c', '#e6a050']);
const LEAF_COLORS_CELEBRATE = Object.freeze(['#6c9c38', '#8eb952', '#b2d672', '#568830']);
const CREAM_PETAL_COLOR = '#fff8e2';

const TRAIL_PALETTES = Object.freeze({
  noon: Object.freeze(['#7ca63e', '#98bf54', '#e4b23c', '#f0c858', '#689648']),
  dawn: Object.freeze(['#ea965e', '#f0a68a', '#d888a4', '#f2c474', '#e09a72']),
  sunset: Object.freeze(['#f28e34', '#f8b048', '#e67862', '#ffce6e', '#e89642']),
  night: Object.freeze(['#f6e29c', '#fff7d4', '#c8dff8', '#dbeaff', '#e8d898']),
});

const NOTE_PALETTES = Object.freeze({
  noon: Object.freeze({ text: '#6d9c3a', alt: '#d89628', stroke: 'rgba(255, 253, 244, 0.88)', glow: '248, 232, 162' }),
  dawn: Object.freeze({ text: '#d87a4a', alt: '#c86c84', stroke: 'rgba(255, 250, 242, 0.86)', glow: '255, 214, 174' }),
  sunset: Object.freeze({ text: '#d96e28', alt: '#e69530', stroke: 'rgba(255, 246, 224, 0.86)', glow: '255, 194, 118' }),
  night: Object.freeze({ text: '#fae28e', alt: '#d4e8a4', stroke: 'rgba(18, 28, 38, 0.56)', glow: '250, 228, 144' }),
});

const RIPPLE_TINTS = Object.freeze({
  noon: '176, 208, 126',
  dawn: '242, 186, 152',
  sunset: '246, 174, 108',
  night: '216, 234, 255',
});

const MAX_TRAIL_POOL = 42;
const MAX_BURST_POOL = 96;
const MAX_RIPPLE_POOL = 18;
const MAX_RAIN_RIPPLE_POOL = 16;
const MAX_MUSIC_NOTES = 12;

const WIND_RADIUS = 140;
const WIND_RADIUS_SQ = WIND_RADIUS * WIND_RADIUS;
const PARALLAX_MAX_X = 7;
const PARALLAX_MAX_Y = 5;
const TRAIL_MIN_INTERVAL_MS = 28;
const TRAIL_MIN_DIST_SQ = 12 * 12;
const VINYL_RECT_TTL_MS = 1400;

const INTERACTIVE_BLOCK_SELECTOR = [
  'a',
  'button',
  'input',
  'textarea',
  'select',
  'label',
  'summary',
  'dialog',
  '[popover]',
  '[role="button"]',
  '[role="menuitem"]',
  '[contenteditable="true"]',
  '.grid-widget',
  '.desktop-topbar',
  '.site-dock',
  '.popover-panel',
  '.global-toast',
].join(', ');

const TYPING_BLOCK_SELECTOR = 'input, textarea, select, [contenteditable="true"]';
const VINYL_SELECTOR = '.w-radio .radio-vinyl, .w-mini-radio .radio-vinyl, .radio-vinyl';

/**
 * Resolve natural time period from local wall clock.
 * - dawn:   05:00 - 08:29
 * - noon:   08:30 - 16:29
 * - sunset: 16:30 - 19:29
 * - night:  19:30 - 04:59
 *
 * @param {Date} [now]
 * @returns {'dawn' | 'noon' | 'sunset' | 'night'}
 */
export function resolveTimePeriod(now = new Date()) {
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins >= 300 && mins < 510) return 'dawn';
  if (mins >= 510 && mins < 990) return 'noon';
  if (mins >= 990 && mins < 1170) return 'sunset';
  return 'night';
}

function normalizeOpticalWeather(raw) {
  if (!raw) return 'clear';
  const s = String(raw).trim().toLowerCase();
  if (VALID_WEATHERS.has(s)) return s;
  if (s.includes('snow') || s.includes('sleet')) return 'snow';
  if (s.includes('rain') || s.includes('drizzle') || s.includes('storm') || s.includes('shower')) return 'rain';
  if (s.includes('fog') || s.includes('mist') || s.includes('haze')) return 'mist';
  if (s.includes('cloud') || s.includes('overcast')) return 'cloudy';
  return 'clear';
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class LightingEngine {
  constructor() {
    this._initialized = false;
    this._destroyed = false;

    this._timeMode = 'auto';
    this._period = resolveTimePeriod();
    this._weather = 'clear';
    this._weatherCoupling = true;
    this._particlesEnabled = true;
    this._interactiveFx = true;
    this._motionPaused = false;
    this._lightIntensity = 0.72;
    this._yieldedToSkin = false;
    this._contentSkipped = false;

    this._layerEl = null;
    this._canvasEl = null;
    this._wallpaperStageEl = null;
    this._ctx = null;
    this._width = 0;
    this._height = 0;

    this._rafId = null;
    this._lastTs = 0;
    this._elapsed = 0;
    this._particleMode = 'none';
    this._particles = [];

    // Night shooting stars & rain splash ripples
    this._shootingStars = [];
    this._nextShootingStarIn = 2.8;
    this._rainRipples = [];
    this._rainSplashes = [];

    // Interactive FX pools (all rendered inside the single RAF loop)
    this._trailParticles = [];
    this._burstParticles = [];
    this._clickRipples = [];
    this._musicNotes = [];

    // Pointer wind field & cursor trail throttle
    this._ptrActive = false;
    this._ptrX = -9999;
    this._ptrY = -9999;
    this._ptrVx = 0;
    this._ptrVy = 0;
    this._lastPtrTs = 0;
    this._lastTrailTs = 0;
    this._lastTrailX = -9999;
    this._lastTrailY = -9999;
    this._finePointer = false;

    // Smooth damped wallpaper depth parallax state
    this._parallaxTargetX = 0;
    this._parallaxTargetY = 0;
    this._parallaxX = 0;
    this._parallaxY = 0;
    this._lastWrittenPx = '';
    this._lastWrittenPy = '';

    // Playing radio floating notes state + throttled rect cache
    this._radioPlaying = false;
    this._musicNoteTimer = 0.3;
    this._vinylEl = null;
    this._vinylRect = null;
    this._vinylRectTs = 0;

    // Lazy-baked offscreen radial glow sprite cache (0 per-frame gradient churn)
    this._glowSprites = new Map();

    this._clockTimer = null;
    this._cleanups = [];
    this._boundTick = this._tick.bind(this);
  }

  init(opts = {}) {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (this._initialized && !opts.force) {
      this._applyDomLighting();
      this._syncCanvasLoop();
      return;
    }

    this._destroyed = false;
    this._initialized = true;

    this._layerEl = opts.layerEl || document.querySelector('.lighting-layer') || null;
    this._canvasEl =
      opts.canvasEl ||
      document.getElementById('lightingCanvas') ||
      this._layerEl?.querySelector('canvas') ||
      null;
    this._wallpaperStageEl =
      opts.wallpaperStageEl ||
      document.getElementById('wallpaperStage') ||
      document.querySelector('.wallpaper-stage') ||
      null;

    this._finePointer = this._queryFinePointer();

    if (this._canvasEl) {
      this._ctx = this._canvasEl.getContext('2d');
      this._resizeCanvas();
    }

    // Check if a festival skin is already active at boot
    const bootSkin = document.documentElement.dataset.skin;
    if (bootSkin === 'christmas' || bootSkin === 'midautumn') {
      this._yieldedToSkin = true;
    }

    // Detect if radio was already playing prior to engine init
    if (document.querySelector('.w-mini-radio.is-playing, .w-radio.is-playing')) {
      this._radioPlaying = true;
    }

    this._bindEvents();
    this._applyDomLighting();
    this._syncCanvasLoop();
  }

  _queryFinePointer() {
    try {
      return Boolean(
        typeof window !== 'undefined' &&
        window.matchMedia &&
        window.matchMedia('(hover: hover) and (pointer: fine)').matches
      );
    } catch (_) {
      return false;
    }
  }

  _isEditMode() {
    return typeof document !== 'undefined' && document.documentElement.dataset.editMode === 'true';
  }

  _isHardStopped() {
    if (typeof document === 'undefined') return true;
    return (
      this._destroyed ||
      this._yieldedToSkin ||
      this._motionPaused ||
      this._contentSkipped ||
      this._prefersReducedMotion() ||
      document.visibilityState === 'hidden' ||
      document.hidden ||
      Boolean(document.documentElement.dataset.skin)
    );
  }

  _canRunInteractiveFx() {
    return !this._isHardStopped() && this._interactiveFx && !this._isEditMode();
  }

  _bindEvents() {
    if (this._cleanups.length > 0) return;

    const onResize = () => {
      this._resizeCanvas();
      this._vinylRectTs = 0;
    };
    window.addEventListener('resize', onResize, { passive: true });
    this._cleanups.push(() => window.removeEventListener('resize', onResize));

    // Weather hub real-time optical coupling
    const onWeatherUpdated = (e) => {
      const detail = e?.detail || {};
      const optical = detail.opticalState || detail.optical || detail.weather || detail.condition;
      if (optical) {
        this.setWeatherState(optical);
      }
    };
    window.addEventListener('xsl-weather-updated', onWeatherUpdated);
    this._cleanups.push(() => window.removeEventListener('xsl-weather-updated', onWeatherUpdated));

    // Festival skin mutual exclusion: immediately yield/resume Canvas RAF & parallax
    const onSkinChanged = (e) => {
      const skin = e?.detail?.skin || document.documentElement.dataset.skin || 'default';
      const isFestival = skin === 'christmas' || skin === 'midautumn';
      this.yieldCanvasToSkin(isFestival);
      this._applyDomLighting();
    };
    window.addEventListener('xsl-skin-changed', onSkinChanged);
    this._cleanups.push(() => window.removeEventListener('xsl-skin-changed', onSkinChanged));

    // Edit Mode synchronization: cleanly calm parallax & pause pointer FX while rearranging cards
    const onEditModeChanged = (e) => {
      const editing = Boolean(e?.detail?.editing ?? this._isEditMode());
      if (editing) {
        this._ptrActive = false;
        this._ptrVx = 0;
        this._ptrVy = 0;
        this._parallaxTargetX = 0;
        this._parallaxTargetY = 0;
        this._resetParallaxImmediate();
      }
    };
    window.addEventListener('xsl-edit-mode-changed', onEditModeChanged);
    this._cleanups.push(() => window.removeEventListener('xsl-edit-mode-changed', onEditModeChanged));

    // Radio playing state for floating music notes
    const onRadioState = (e) => {
      const playing = Boolean(e?.detail?.isPlaying);
      this._radioPlaying = playing;
      if (playing) {
        this._vinylRectTs = 0;
        this._musicNoteTimer = Math.min(this._musicNoteTimer, 0.22);
        this._ensureLoopForInteractive();
      }
    };
    window.addEventListener('xsl-radio-state', onRadioState);
    this._cleanups.push(() => window.removeEventListener('xsl-radio-state', onRadioState));

    // Todo completion celebration burst
    const onTodoCelebrate = () => {
      if (this._isHardStopped() || !this._interactiveFx) return;
      this.triggerTodoCelebrate();
    };
    window.addEventListener('xsl-todo-celebrate', onTodoCelebrate);
    this._cleanups.push(() => window.removeEventListener('xsl-todo-celebrate', onTodoCelebrate));

    // Localized custom FX burst (`heart` | `sparkle` | `leaf`)
    const onFxBurst = (e) => {
      if (this._isHardStopped() || !this._interactiveFx) return;
      const detail = e?.detail || {};
      const x = Number.isFinite(Number(detail.x)) ? Number(detail.x) : (this._width || 1280) * 0.5;
      const y = Number.isFinite(Number(detail.y)) ? Number(detail.y) : (this._height || 720) * 0.5;
      const kind = typeof detail.kind === 'string' ? detail.kind : 'sparkle';
      this.triggerFxBurst(x, y, kind);
    };
    window.addEventListener('xsl-fx-burst', onFxBurst);
    this._cleanups.push(() => window.removeEventListener('xsl-fx-burst', onFxBurst));

    // Pointer wind field + luminous cursor trail + wallpaper depth parallax
    const onPointerMove = (e) => {
      if (document.documentElement.dataset.skin === 'christmas') return;
      if (!this._canRunInteractiveFx()) return;
      if (document.documentElement.classList.contains('motion-scrolling')) return;

      const x = e.clientX;
      const y = e.clientY;
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const dtMs = this._lastPtrTs > 0 ? Math.max(4, Math.min(100, now - this._lastPtrTs)) : 16;

      if (this._ptrActive) {
        const rawVx = ((x - this._ptrX) / dtMs) * 1000;
        const rawVy = ((y - this._ptrY) / dtMs) * 1000;
        this._ptrVx = clamp(this._ptrVx * 0.45 + rawVx * 0.55, -900, 900);
        this._ptrVy = clamp(this._ptrVy * 0.45 + rawVy * 0.55, -900, 900);
      } else {
        this._ptrVx = 0;
        this._ptrVy = 0;
      }

      this._ptrActive = true;
      this._ptrX = x;
      this._ptrY = y;
      this._lastPtrTs = now;

      // Update damped wallpaper parallax targets (-1..1 -> ±7px, ±5px)
      const w = this._width || window.innerWidth || 1280;
      const h = this._height || window.innerHeight || 720;
      if (w > 0 && h > 0) {
        const nx = clamp((x / w) * 2 - 1, -1, 1);
        const ny = clamp((y / h) * 2 - 1, -1, 1);
        this._parallaxTargetX = nx * PARALLAX_MAX_X;
        this._parallaxTargetY = ny * PARALLAX_MAX_Y;
      }

      // Refined luminous cursor trail (fine pointer only, non-typing targets)
      const isMouseOrFine = e.pointerType === 'mouse' || (e.pointerType !== 'touch' && this._finePointer);
      if (isMouseOrFine && now - this._lastTrailTs >= TRAIL_MIN_INTERVAL_MS) {
        const dx = x - this._lastTrailX;
        const dy = y - this._lastTrailY;
        if (this._lastTrailTs === 0 || dx * dx + dy * dy >= TRAIL_MIN_DIST_SQ) {
          const target = e.target;
          const overTyping = Boolean(target && typeof target.closest === 'function' && target.closest(TYPING_BLOCK_SELECTOR));
          if (!overTyping) {
            this._lastTrailTs = now;
            this._lastTrailX = x;
            this._lastTrailY = y;
            this._spawnTrailMote(x, y, this._ptrVx, this._ptrVy);
          }
        }
      }

      this._ensureLoopForInteractive();
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    this._cleanups.push(() => window.removeEventListener('pointermove', onPointerMove));

    // Smoothly reset parallax & pointer wind when cursor leaves window
    const onPointerExit = () => {
      this._ptrActive = false;
      this._ptrVx = 0;
      this._ptrVy = 0;
      this._parallaxTargetX = 0;
      this._parallaxTargetY = 0;
      if (Math.abs(this._parallaxX) > 0.04 || Math.abs(this._parallaxY) > 0.04) {
        this._ensureLoopForInteractive();
      }
    };
    document.documentElement.addEventListener('mouseleave', onPointerExit, { passive: true });
    window.addEventListener('blur', onPointerExit, { passive: true });
    this._cleanups.push(() => {
      document.documentElement.removeEventListener('mouseleave', onPointerExit);
      window.removeEventListener('blur', onPointerExit);
    });

    // Open desktop backdrop click -> liquid-glass ripple ring + botanical micro-burst
    const onPointerDown = (e) => {
      if (document.documentElement.dataset.skin === 'christmas') return;
      if (!this._canRunInteractiveFx()) return;
      if (e.button != null && e.button !== 0) return;

      const target = e.target;
      if (target && typeof target.closest === 'function' && target.closest(INTERACTIVE_BLOCK_SELECTOR)) {
        return;
      }

      this._spawnClickRippleBurst(e.clientX, e.clientY);
      this._ensureLoopForInteractive();
    };
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    this._cleanups.push(() => window.removeEventListener('pointerdown', onPointerDown));

    // Background tab 0% CPU sleep
    const onVisChange = () => {
      if (document.visibilityState === 'hidden' || document.hidden) {
        this._stopCanvas();
        this._stopClockTimer();
      } else {
        this._refreshAutoPeriod();
        this._startClockTimer();
        this._syncCanvasLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    this._cleanups.push(() => document.removeEventListener('visibilitychange', onVisChange));

    // Off-screen content-visibility auto-pause (capture: true per modern-web-guidance)
    const onContentVis = (e) => {
      if (!this._layerEl && !this._canvasEl) return;
      const matchesLayer =
        this._layerEl && (e.target === this._layerEl || (e.target && e.target.contains && e.target.contains(this._layerEl)));
      const matchesCanvas =
        this._canvasEl && (e.target === this._canvasEl || (e.target && e.target.contains && e.target.contains(this._canvasEl)));
      if (matchesLayer || matchesCanvas) {
        this._contentSkipped = Boolean(e.skipped);
        if (this._contentSkipped) {
          this._stopCanvas();
        } else {
          this._syncCanvasLoop();
        }
      }
    };
    document.addEventListener('contentvisibilityautostatechange', onContentVis, { capture: true });
    this._cleanups.push(() =>
      document.removeEventListener('contentvisibilityautostatechange', onContentVis, { capture: true })
    );

    // Scroll idle resume (when html.motion-scrolling clears)
    const onScrollIdle = () => {
      if (!this._destroyed && document.visibilityState !== 'hidden') {
        this._syncCanvasLoop();
      }
    };
    document.addEventListener('motion-scroll-idle', onScrollIdle);
    this._cleanups.push(() => document.removeEventListener('motion-scroll-idle', onScrollIdle));

    // Reduced motion & fine pointer live listeners
    if (typeof window.matchMedia === 'function') {
      const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const onReducedChange = () => {
        if (reducedMq.matches) {
          this._stopCanvas();
        } else {
          this._syncCanvasLoop();
        }
      };
      if (typeof reducedMq.addEventListener === 'function') {
        reducedMq.addEventListener('change', onReducedChange);
        this._cleanups.push(() => reducedMq.removeEventListener('change', onReducedChange));
      }

      const fineMq = window.matchMedia('(hover: hover) and (pointer: fine)');
      const onFineChange = () => {
        this._finePointer = Boolean(fineMq.matches);
      };
      if (typeof fineMq.addEventListener === 'function') {
        fineMq.addEventListener('change', onFineChange);
        this._cleanups.push(() => fineMq.removeEventListener('change', onFineChange));
      }
    }

    this._startClockTimer();
  }

  _startClockTimer() {
    this._stopClockTimer();
    if (typeof setInterval === 'undefined') return;
    this._clockTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      this._refreshAutoPeriod();
    }, 60_000);
  }

  _stopClockTimer() {
    if (this._clockTimer) {
      clearInterval(this._clockTimer);
      this._clockTimer = null;
    }
  }

  _refreshAutoPeriod() {
    if (this._timeMode !== 'auto') return;
    const next = resolveTimePeriod();
    if (next !== this._period) {
      this._period = next;
      this._applyDomLighting();
      this._syncCanvasLoop();
    }
  }

  _prefersReducedMotion() {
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

  /**
   * Apply full lighting preferences & optional wallpaper/appearance config.
   * @param {object} lightingPrefs
   * @param {object} [wallpaperConfig]
   */
  applyState(lightingPrefs = {}, wallpaperConfig = null) {
    if (lightingPrefs && typeof lightingPrefs === 'object') {
      if (typeof lightingPrefs.timeMode === 'string' && VALID_TIME_MODES.has(lightingPrefs.timeMode)) {
        this._timeMode = lightingPrefs.timeMode;
      }
      if (typeof lightingPrefs.weatherCoupling === 'boolean') {
        this._weatherCoupling = lightingPrefs.weatherCoupling;
      }
      if (typeof lightingPrefs.particlesEnabled === 'boolean') {
        this._particlesEnabled = lightingPrefs.particlesEnabled;
      }
      if (typeof lightingPrefs.interactiveFx === 'boolean') {
        this._interactiveFx = lightingPrefs.interactiveFx;
        if (!this._interactiveFx) {
          this._clearInteractiveFx();
          this._resetParallaxImmediate();
        }
      }
      if (typeof lightingPrefs.motionPaused === 'boolean') {
        this._motionPaused = lightingPrefs.motionPaused;
      }
      if (Number.isFinite(Number(lightingPrefs.lightIntensity))) {
        this._lightIntensity = clamp(Number(lightingPrefs.lightIntensity), 0, 1);
      }
    }

    if (
      wallpaperConfig &&
      typeof wallpaperConfig === 'object' &&
      !Number.isFinite(Number(lightingPrefs?.lightIntensity)) &&
      Number.isFinite(Number(wallpaperConfig.lightIntensity))
    ) {
      this._lightIntensity = clamp(Number(wallpaperConfig.lightIntensity), 0, 1);
    }

    this._period = this._timeMode === 'auto' ? resolveTimePeriod() : this._timeMode;
    this._wallpaperConfig = wallpaperConfig || this._wallpaperConfig || null;

    this._applyDomLighting();
    this._syncCanvasLoop();
  }

  setWeatherState(opticalState) {
    const next = normalizeOpticalWeather(opticalState);
    if (next === this._weather) return;
    this._weather = next;
    this._applyDomLighting();
    this._syncCanvasLoop();
  }

  setTimeMode(mode) {
    const valid = VALID_TIME_MODES.has(mode) ? mode : 'auto';
    this._timeMode = valid;
    this._period = valid === 'auto' ? resolveTimePeriod() : valid;
    this._applyDomLighting();
    this._syncCanvasLoop();
  }

  setInteractiveFx(enabled) {
    const next = Boolean(enabled);
    if (this._interactiveFx === next) return;
    this._interactiveFx = next;
    if (!next) {
      this._clearInteractiveFx();
      this._resetParallaxImmediate();
    }
    this._syncCanvasLoop();
  }

  setMotionPaused(paused) {
    const next = Boolean(paused);
    this._motionPaused = next;
    if (typeof document !== 'undefined') {
      document.documentElement.dataset.motionPaused = next ? 'true' : 'false';
      document.documentElement.classList.toggle('motion-paused', next);
    }
    if (next) {
      this._stopCanvas();
    } else {
      this._syncCanvasLoop();
    }
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('xsl-motion-paused-changed', { detail: { paused: next } }));
    }
  }

  yieldCanvasToSkin(active) {
    const next = Boolean(active);
    this._yieldedToSkin = next;
    if (next) {
      this._stopCanvas();
    } else {
      this._syncCanvasLoop();
    }
  }

  // Compatibility hook for midautumn-skin.js legacy WeatherAmbience.stopParticles() call
  stopParticles() {
    this.yieldCanvasToSkin(true);
  }

  _getFxCount() {
    return (
      this._trailParticles.length +
      this._burstParticles.length +
      this._clickRipples.length +
      this._musicNotes.length
    );
  }

  getState() {
    const effectiveWeather = this._weatherCoupling ? this._weather : 'clear';
    const spec = PERIOD_SPECS[this._period] || PERIOD_SPECS.noon;
    return {
      timeMode: this._timeMode,
      period: this._period,
      weather: this._weather,
      effectiveWeather,
      weatherCoupling: this._weatherCoupling,
      particlesEnabled: this._particlesEnabled,
      interactiveFx: this._interactiveFx,
      motionPaused: this._motionPaused,
      lightIntensity: this._lightIntensity,
      lightAngle: spec.angle,
      yieldedToSkin: this._yieldedToSkin,
      canvasActive: Boolean(this._rafId),
      particleMode: this._particleMode,
      ambientCount: this._particles.length,
      fxCount: this._getFxCount(),
    };
  }

  _applyDomLighting() {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const activeSkin = root.dataset.skin || '';
    const spec = PERIOD_SPECS[this._period] || PERIOD_SPECS.noon;
    const effectiveWeather = this._weatherCoupling ? this._weather : 'clear';

    root.dataset.motionPaused = this._motionPaused ? 'true' : 'false';
    root.classList.toggle('motion-paused', this._motionPaused);
    root.style.setProperty('--light-angle', spec.angle);
    root.style.setProperty('--light-intensity', String(this._lightIntensity));

    // CRITICAL Christmas light-surface protection:
    // NEVER set data-time="night", data-ambience-time="night", or color-scheme: dark under Christmas!
    if (activeSkin === 'christmas') {
      if (root.getAttribute('data-time') === 'night') root.removeAttribute('data-time');
      if (root.getAttribute('data-ambience-time') === 'night') root.removeAttribute('data-ambience-time');
      if (root.style.colorScheme === 'dark') root.style.colorScheme = 'light';
      const metaCs = document.querySelector('meta[name="color-scheme"]');
      if (metaCs && metaCs.content === 'dark') metaCs.content = 'light';
      root.removeAttribute('data-weather');
      return;
    }

    if (activeSkin === 'midautumn') {
      // Mid-Autumn skin owns its dark moonlit backdrop; yield default weather/time overlay
      root.removeAttribute('data-weather');
      return;
    }

    // Default Botanical Conservatory Glass optical state
    root.setAttribute('data-time', this._period);
    root.setAttribute('data-ambience-time', this._period);
    root.setAttribute('data-weather', effectiveWeather);

    const metaCs = document.querySelector('meta[name="color-scheme"]');
    if (metaCs) {
      metaCs.content = this._period === 'night' ? 'dark' : 'light';
    }
  }

  // --------------------------------------------------------------------------
  // Single-RAF Botanical Particle & Interactive Sky Loop Lifecycle
  // --------------------------------------------------------------------------

  _resolveRequiredParticleMode() {
    if (this._isHardStopped()) return 'none';
    if (!this._particlesEnabled || this._lightIntensity <= 0.01) return 'none';

    const effectiveWeather = this._weatherCoupling ? this._weather : 'clear';
    if (effectiveWeather === 'rain') return 'rain';
    if (effectiveWeather === 'snow') return 'snow';
    if (effectiveWeather === 'cloudy' || effectiveWeather === 'mist') return 'mist-drift';

    if (this._period === 'dawn') return 'dawn-dew';
    if (this._period === 'sunset') return 'sunset-glow';
    if (this._period === 'night') return 'night-fireflies';
    return 'noon-botanical';
  }

  _hasActiveInteractiveWork(now) {
    if (!this._interactiveFx) return false;
    if (this._getFxCount() > 0) return true;
    if (
      Math.abs(this._parallaxTargetX - this._parallaxX) > 0.04 ||
      Math.abs(this._parallaxTargetY - this._parallaxY) > 0.04
    ) {
      return true;
    }
    if (this._radioPlaying && !this._isEditMode()) {
      const ts = now ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
      if (this._getThrottledVinylRect(ts)) return true;
    }
    return false;
  }

  _ensureLoopForInteractive() {
    if (typeof document === 'undefined') return;
    if (document.documentElement.dataset.skin === 'christmas') return;
    if (this._isHardStopped() || !this._interactiveFx) return;
    if (document.documentElement.classList.contains('motion-scrolling')) return;

    if (this._canvasEl) {
      if (!this._ctx) this._ctx = this._canvasEl.getContext('2d');
      if (this._width <= 0 || this._height <= 0) this._resizeCanvas();
      if (this._getFxCount() > 0 || this._radioPlaying || this._particleMode !== 'none') {
        this._canvasEl.hidden = false;
      }
    }

    if (!this._rafId && typeof requestAnimationFrame === 'function') {
      this._lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this._rafId = requestAnimationFrame(this._boundTick);
    }
  }

  _syncCanvasLoop() {
    if (typeof document === 'undefined') return;
    // Explicit Christmas short-circuit guard (tested by christmas_skin.test.mjs)
    if (document.documentElement.dataset.skin === 'christmas') return;

    if (this._isHardStopped()) {
      this._stopCanvas();
      return;
    }

    const desiredMode = this._resolveRequiredParticleMode();
    if (desiredMode === 'none') {
      this._particleMode = 'none';
      this._particles = [];
      this._shootingStars = [];
      this._rainRipples = [];
      this._rainSplashes = [];

      if (!this._interactiveFx || !this._hasActiveInteractiveWork()) {
        this._sleepCanvasIdle();
        return;
      }

      this._ensureLoopForInteractive();
      return;
    }

    if (!this._canvasEl) return;
    if (!this._ctx) this._ctx = this._canvasEl.getContext('2d');
    if (!this._ctx) return;

    this._canvasEl.hidden = false;
    if (this._particleMode !== desiredMode || this._particles.length === 0) {
      this._particleMode = desiredMode;
      this._resizeCanvas();
      this._seedParticles(desiredMode);
    }

    if (!this._rafId && !document.documentElement.classList.contains('motion-scrolling')) {
      this._lastTs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      this._rafId = requestAnimationFrame(this._boundTick);
    }
  }

  _sleepCanvasIdle() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    if (this._ctx && this._width > 0 && this._height > 0) {
      this._ctx.clearRect(0, 0, this._width, this._height);
    }
    if (this._canvasEl) {
      this._canvasEl.hidden = true;
    }
  }

  _clearInteractiveFx() {
    this._trailParticles = [];
    this._burstParticles = [];
    this._clickRipples = [];
    this._musicNotes = [];
    this._ptrActive = false;
    this._ptrVx = 0;
    this._ptrVy = 0;
  }

  _stopCanvas() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._particleMode = 'none';
    this._particles = [];
    this._shootingStars = [];
    this._rainRipples = [];
    this._rainSplashes = [];
    this._clearInteractiveFx();
    this._resetParallaxImmediate();

    if (this._ctx && this._width > 0 && this._height > 0) {
      this._ctx.clearRect(0, 0, this._width, this._height);
    }
    if (this._canvasEl) {
      this._canvasEl.hidden = true;
    }
  }

  _getWallpaperStageEl() {
    if (this._wallpaperStageEl && this._wallpaperStageEl.isConnected) {
      return this._wallpaperStageEl;
    }
    if (typeof document === 'undefined') return null;
    this._wallpaperStageEl =
      document.getElementById('wallpaperStage') ||
      document.querySelector('.wallpaper-stage') ||
      null;
    return this._wallpaperStageEl;
  }

  _writeParallax(x, y) {
    const stage = this._getWallpaperStageEl();
    if (!stage) return;
    const sx = `${x.toFixed(2)}px`;
    const sy = `${y.toFixed(2)}px`;
    if (sx !== this._lastWrittenPx) {
      stage.style.setProperty('--parallax-x', sx);
      this._lastWrittenPx = sx;
    }
    if (sy !== this._lastWrittenPy) {
      stage.style.setProperty('--parallax-y', sy);
      this._lastWrittenPy = sy;
    }
  }

  _resetParallaxImmediate() {
    this._parallaxTargetX = 0;
    this._parallaxTargetY = 0;
    this._parallaxX = 0;
    this._parallaxY = 0;
    const stage = this._getWallpaperStageEl();
    if (stage) {
      stage.style.setProperty('--parallax-x', '0px');
      stage.style.setProperty('--parallax-y', '0px');
    }
    this._lastWrittenPx = '0px';
    this._lastWrittenPy = '0px';
  }

  _resizeCanvas() {
    if (!this._canvasEl || typeof window === 'undefined') return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const nextW = window.innerWidth || 1280;
    const nextH = window.innerHeight || 720;
    const prevW = this._width || nextW;
    const prevH = this._height || nextH;

    this._width = nextW;
    this._height = nextH;
    this._canvasEl.width = Math.round(nextW * dpr);
    this._canvasEl.height = Math.round(nextH * dpr);
    this._canvasEl.style.width = `${nextW}px`;
    this._canvasEl.style.height = `${nextH}px`;
    if (this._ctx && typeof this._ctx.setTransform === 'function') {
      this._ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    // Proportionally remap existing ambient particles on viewport resize so they stay evenly distributed
    if (this._particles.length > 0 && prevW > 0 && prevH > 0 && (prevW !== nextW || prevH !== nextH)) {
      const sx = nextW / prevW;
      const sy = nextH / prevH;
      for (let i = 0; i < this._particles.length; i += 1) {
        this._particles[i].x *= sx;
        this._particles[i].y *= sy;
      }
    }
  }

  // --------------------------------------------------------------------------
  // Pre-baked Offscreen Radial Glow Sprite Cache (60fps Zero-Gradient Churn)
  // --------------------------------------------------------------------------

  _getGlowSprite(rgbStr, softStop = 0.35) {
    const key = `${rgbStr}|${softStop}`;
    const cached = this._glowSprites.get(key);
    if (cached !== undefined) return cached;

    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      this._glowSprites.set(key, null);
      return null;
    }

    try {
      const size = 64;
      const half = size / 2;
      const off = document.createElement('canvas');
      off.width = size;
      off.height = size;
      const octx = off.getContext('2d');
      if (!octx) {
        this._glowSprites.set(key, null);
        return null;
      }
      const grad = octx.createRadialGradient(half, half, 0, half, half, half);
      grad.addColorStop(0, `rgba(${rgbStr}, 1)`);
      grad.addColorStop(softStop, `rgba(${rgbStr}, 0.55)`);
      grad.addColorStop(0.74, `rgba(${rgbStr}, 0.14)`);
      grad.addColorStop(1, `rgba(${rgbStr}, 0)`);
      octx.fillStyle = grad;
      octx.fillRect(0, 0, size, size);
      this._glowSprites.set(key, off);
      return off;
    } catch (_) {
      this._glowSprites.set(key, null);
      return null;
    }
  }

  _drawGlowOrb(ctx, x, y, r, rgbStr, alpha, softStop = 0.35) {
    if (alpha <= 0.002 || r <= 0.3) return;
    const sprite = this._getGlowSprite(rgbStr, softStop);
    if (sprite) {
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = prevAlpha * clamp(alpha, 0, 1);
      ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
      ctx.globalAlpha = prevAlpha;
      return;
    }
    const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, `rgba(${rgbStr}, ${clamp(alpha, 0, 1).toFixed(3)})`);
    grad.addColorStop(1, `rgba(${rgbStr}, 0)`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // --------------------------------------------------------------------------
  // Ambient Seeding Across All 7 Atmosphere Modes
  // --------------------------------------------------------------------------

  _seedParticles(mode) {
    const w = this._width || 1280;
    const h = this._height || 720;
    this._particles = [];
    this._shootingStars = [];
    this._rainRipples = [];
    this._rainSplashes = [];

    if (mode === 'noon-botanical') {
      // Far layer: 11 gentle soft bokeh light orbs (capped <= 0.105 so foreground canvas never hazes card text)
      const bokehColors = ['255, 248, 212', '252, 242, 196', '208, 238, 198', '224, 245, 222'];
      for (let i = 0; i < 11; i += 1) {
        this._particles.push({
          kind: 'bokeh',
          layer: 0,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(16, 40),
          vx: randRange(4, 11),
          vy: randRange(-3, 3),
          windVx: 0,
          windVy: 0,
          windFactor: 0.16,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.35, 0.72),
          waveAmp: randRange(6, 15),
          opacity: randRange(0.05, 0.105),
          rgb: bokehColors[i % bokehColors.length],
        });
      }

      // Mid layer: 28 sunlit Komorebi dust motes (r: 1.3..2.8px, diagonal sunbeam drift)
      const moteColors = ['255, 244, 190', '246, 224, 138', '214, 236, 168'];
      for (let i = 0; i < 28; i += 1) {
        this._particles.push({
          kind: 'mote',
          layer: 1,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(1.3, 2.8),
          vx: randRange(7, 19),
          vy: randRange(-6, 7),
          windVx: 0,
          windVy: 0,
          windFactor: 0.65,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(1.1, 2.4),
          opacity: randRange(0.38, 0.8),
          rgb: moteColors[i % moteColors.length],
        });
      }

      // Foreground layer: 12 Viridis botanical leaves & tender cream petals
      for (let i = 0; i < 12; i += 1) {
        const isPetal = i >= 8; // 8 Viridis leaves + 4 tender cream petals
        this._particles.push({
          kind: isPetal ? 'petal' : 'leaf',
          layer: 2,
          x: Math.random() * w,
          y: Math.random() * h,
          size: isPetal ? randRange(5.4, 8.0) : randRange(6.4, 10.4),
          vx: randRange(16, 34),
          vy: randRange(10, 24),
          windVx: 0,
          windVy: 0,
          windFactor: 1.0,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.9, 0.9),
          spin: Math.random() * Math.PI * 2,
          spinSpeed: randRange(1.2, 2.5),
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.85, 1.55),
          swayAmp: randRange(12, 24),
          opacity: isPetal ? randRange(0.6, 0.86) : randRange(0.56, 0.84),
          color: isPetal ? CREAM_PETAL_COLOR : LEAF_COLORS_NOON[i % LEAF_COLORS_NOON.length],
        });
      }
      return;
    }

    if (mode === 'dawn-dew') {
      // Far layer: 10 gentle peach-gold & lavender-mist bokeh orbs (<= 0.105)
      const dawnBokeh = ['255, 224, 188', '255, 210, 172', '224, 214, 246', '246, 220, 236'];
      for (let i = 0; i < 10; i += 1) {
        this._particles.push({
          kind: 'bokeh',
          layer: 0,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(18, 40),
          vx: randRange(4, 10),
          vy: randRange(-5, -1),
          windVx: 0,
          windVy: 0,
          windFactor: 0.16,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.32, 0.65),
          waveAmp: randRange(6, 14),
          opacity: randRange(0.055, 0.105),
          rgb: dawnBokeh[i % dawnBokeh.length],
        });
      }

      // Mid layer: 24 glistening morning dew sparkles
      const dewColors = ['255, 236, 204', '252, 208, 168', '196, 232, 204'];
      for (let i = 0; i < 24; i += 1) {
        this._particles.push({
          kind: 'dew-sparkle',
          layer: 1,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(1.4, 2.7),
          vx: randRange(5, 14),
          vy: randRange(-10, -2),
          windVx: 0,
          windVy: 0,
          windFactor: 0.68,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(1.5, 3.1),
          opacity: randRange(0.45, 0.85),
          rgb: dewColors[i % dewColors.length],
          starGlint: i % 3 === 0,
        });
      }

      // Foreground layer: 12 floating dandelion seeds drifting gently upward-right
      for (let i = 0; i < 12; i += 1) {
        this._particles.push({
          kind: 'dandelion',
          layer: 2,
          x: Math.random() * w,
          y: Math.random() * h,
          size: randRange(9.5, 15),
          vx: randRange(14, 28),
          vy: randRange(-14, -4),
          windVx: 0,
          windVy: 0,
          windFactor: 1.05,
          rot: randRange(-0.28, 0.35),
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.8, 1.45),
          swayAmp: randRange(10, 20),
          opacity: randRange(0.58, 0.84),
          seedColor: 'rgba(176, 128, 88, 0.9)',
          wispColor: 'rgba(255, 244, 224, 0.94)',
          glowRgb: '255, 224, 184',
        });
      }
      return;
    }

    if (mode === 'sunset-glow') {
      // Far layer: 10 gentle warm amber/apricot/rose bokeh orbs (<= 0.105 so cards stay crystal clear)
      const sunsetBokeh = ['250, 182, 102', '246, 154, 104', '238, 148, 164', '255, 202, 126'];
      for (let i = 0; i < 10; i += 1) {
        this._particles.push({
          kind: 'bokeh',
          layer: 0,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(18, 42),
          vx: randRange(-10, -4),
          vy: randRange(-4, 2),
          windVx: 0,
          windVy: 0,
          windFactor: 0.16,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.32, 0.68),
          waveAmp: randRange(6, 14),
          opacity: randRange(0.055, 0.105),
          rgb: sunsetBokeh[i % sunsetBokeh.length],
        });
      }

      // Mid layer: 28 rich warm amber/apricot floating golden sunset embers (clearly visible over bright sky)
      const emberColors = ['255, 154, 60', '255, 184, 92', '242, 125, 78', '255, 206, 114'];
      for (let i = 0; i < 28; i += 1) {
        this._particles.push({
          kind: 'ember',
          layer: 1,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(1.8, 3.6),
          vx: randRange(-18, -6),
          vy: randRange(-13, -3),
          windVx: 0,
          windVy: 0,
          windFactor: 0.72,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(1.2, 2.6),
          opacity: randRange(0.58, 0.92),
          rgb: emberColors[i % emberColors.length],
        });
      }

      // Foreground layer: 8 crisp backlit dandelion seeds + 6 evening sunset leaves
      for (let i = 0; i < 8; i += 1) {
        this._particles.push({
          kind: 'dandelion',
          layer: 2,
          x: Math.random() * w,
          y: Math.random() * h,
          size: randRange(10, 15.5),
          vx: randRange(-26, -12),
          vy: randRange(-10, -2),
          windVx: 0,
          windVy: 0,
          windFactor: 1.0,
          rot: randRange(-0.35, 0.25),
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.8, 1.4),
          swayAmp: randRange(10, 18),
          opacity: randRange(0.64, 0.88),
          seedColor: 'rgba(176, 92, 42, 0.94)',
          wispColor: 'rgba(255, 214, 146, 0.95)',
          glowRgb: '255, 180, 96',
        });
      }
      for (let i = 0; i < 6; i += 1) {
        this._particles.push({
          kind: 'leaf',
          layer: 2,
          x: Math.random() * w,
          y: Math.random() * h,
          size: randRange(6.8, 10.4),
          vx: randRange(-28, -14),
          vy: randRange(8, 20),
          windVx: 0,
          windVy: 0,
          windFactor: 1.0,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.85, 0.85),
          spin: Math.random() * Math.PI * 2,
          spinSpeed: randRange(1.1, 2.2),
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.85, 1.4),
          swayAmp: randRange(10, 20),
          opacity: randRange(0.62, 0.88),
          color: LEAF_COLORS_SUNSET[i % LEAF_COLORS_SUNSET.length],
        });
      }
      return;
    }

    if (mode === 'night-fireflies') {
      // Far layer: 32 twinkling multi-size starlight motes
      const starColors = ['220, 236, 255', '246, 250, 255', '246, 234, 192'];
      for (let i = 0; i < 32; i += 1) {
        const upperBias = i < 22 ? Math.random() * h * 0.68 : Math.random() * h;
        this._particles.push({
          kind: 'star',
          layer: 0,
          x: Math.random() * w,
          y: upperBias,
          r: randRange(0.8, 2.2),
          vx: randRange(-3, 3),
          vy: randRange(-2.5, 1.5),
          windVx: 0,
          windVy: 0,
          windFactor: 0.2,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.9, 2.4),
          opacity: randRange(0.28, 0.85),
          rgb: starColors[i % starColors.length],
          starGlint: i % 5 === 0,
        });
      }

      // Mid/Foreground layer: 16 warm breathing fireflies with soft golden radial glow halos
      for (let i = 0; i < 16; i += 1) {
        const isLimeGold = i % 3 === 0;
        this._particles.push({
          kind: 'firefly',
          layer: 2,
          x: Math.random() * w,
          y: randRange(h * 0.14, h * 0.94),
          r: randRange(1.7, 2.7),
          haloR: randRange(10, 20),
          vx: randRange(-12, 12),
          vy: randRange(-12, -3),
          windVx: 0,
          windVy: 0,
          windFactor: 0.95,
          phase: Math.random() * Math.PI * 2,
          pulseSpeed: randRange(1.1, 2.1),
          wanderPhase: Math.random() * Math.PI * 2,
          wanderFreq: randRange(0.45, 0.95),
          haloRgb: isLimeGold ? '210, 236, 122' : '250, 218, 118',
          coreRgb: '255, 253, 232',
        });
      }

      // Schedule first shooting star promptly (2.2..4.2s), subsequent ones every 4..7s
      this._nextShootingStarIn = randRange(2.2, 4.2);
      return;
    }

    if (mode === 'rain') {
      // Faint silver mist shimmer orbs (7)
      for (let i = 0; i < 7; i += 1) {
        this._particles.push({
          kind: 'bokeh',
          layer: 0,
          x: Math.random() * w,
          y: randRange(h * 0.45, h * 0.96),
          r: randRange(36, 68),
          vx: randRange(-16, -6),
          vy: randRange(-2, 2),
          windVx: 0,
          windVy: 0,
          windFactor: 0.12,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.28, 0.55),
          waveAmp: randRange(4, 10),
          opacity: randRange(0.035, 0.075),
          rgb: '216, 234, 240',
        });
      }

      // 3-depth parallax raindrops: far (20), mid (20), near (14)
      const depthSpecs = [
        { count: 20, layer: 0, len: [10, 16], vy: [310, 410], vx: [-42, -26], opacity: [0.09, 0.16], width: [0.65, 0.85], windFactor: 0.25 },
        { count: 20, layer: 1, len: [16, 25], vy: [470, 610], vx: [-68, -46], opacity: [0.16, 0.28], width: [0.9, 1.2], windFactor: 0.55 },
        { count: 14, layer: 2, len: [24, 38], vy: [660, 860], vx: [-95, -68], opacity: [0.24, 0.38], width: [1.25, 1.65], windFactor: 0.85 },
      ];
      for (const spec of depthSpecs) {
        for (let i = 0; i < spec.count; i += 1) {
          this._particles.push({
            kind: 'raindrop',
            layer: spec.layer,
            x: Math.random() * (w + 140),
            y: Math.random() * h,
            len: randRange(spec.len[0], spec.len[1]),
            vy: randRange(spec.vy[0], spec.vy[1]),
            vx: randRange(spec.vx[0], spec.vx[1]),
            windVx: 0,
            windVy: 0,
            windFactor: spec.windFactor,
            opacity: randRange(spec.opacity[0], spec.opacity[1]),
            width: randRange(spec.width[0], spec.width[1]),
            splashY: randRange(h * 0.8, h * 0.985),
          });
        }
      }
      return;
    }

    if (mode === 'snow') {
      // 3-depth parallax soft-bokeh snowflakes: far (16), mid (14), near (8) + 8 crisp 6-point crystal star flakes
      for (let i = 0; i < 16; i += 1) {
        this._particles.push({
          kind: 'snow-bokeh',
          layer: 0,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(1.5, 2.8),
          vx: randRange(-8, 8),
          vy: randRange(16, 28),
          windVx: 0,
          windVy: 0,
          windFactor: 0.3,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.7, 1.25),
          swayAmp: randRange(8, 16),
          opacity: randRange(0.28, 0.48),
        });
      }
      for (let i = 0; i < 14; i += 1) {
        this._particles.push({
          kind: 'snow-bokeh',
          layer: 1,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(3.2, 5.8),
          vx: randRange(-12, 12),
          vy: randRange(26, 44),
          windVx: 0,
          windVy: 0,
          windFactor: 0.65,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.85, 1.55),
          swayAmp: randRange(14, 24),
          opacity: randRange(0.38, 0.65),
        });
      }
      for (let i = 0; i < 8; i += 1) {
        this._particles.push({
          kind: 'snow-bokeh',
          layer: 2,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(6.5, 10.5),
          vx: randRange(-16, 16),
          vy: randRange(38, 58),
          windVx: 0,
          windVy: 0,
          windFactor: 1.0,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.75, 1.35),
          swayAmp: randRange(18, 30),
          opacity: randRange(0.22, 0.42),
        });
      }
      for (let i = 0; i < 8; i += 1) {
        this._particles.push({
          kind: 'snow-crystal',
          layer: 2,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(5.2, 8.8),
          vx: randRange(-12, 14),
          vy: randRange(28, 46),
          windVx: 0,
          windVy: 0,
          windFactor: 0.95,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.7, 0.7),
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.85, 1.5),
          swayAmp: randRange(14, 26),
          opacity: randRange(0.45, 0.76),
        });
      }
      return;
    }

    if (mode === 'mist-drift') {
      const isNight = this._period === 'night';
      const mistBokeh = isNight
        ? ['196, 214, 236', '184, 206, 224', '210, 224, 238']
        : ['236, 245, 236', '224, 238, 224', '245, 248, 236', '212, 232, 218'];
      const mistMote = isNight ? '218, 232, 248' : '242, 249, 234';

      // Far layer: 10 dreamy slow-drifting soft mist-light bokeh orbs (<= 0.095 at z-index 35)
      for (let i = 0; i < 10; i += 1) {
        this._particles.push({
          kind: 'bokeh',
          layer: 0,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(24, 48),
          vx: randRange(3, 9),
          vy: randRange(-2.5, 2.5),
          windVx: 0,
          windVy: 0,
          windFactor: 0.16,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.25, 0.52),
          waveAmp: randRange(5, 12),
          opacity: randRange(0.045, 0.095),
          rgb: mistBokeh[i % mistBokeh.length],
        });
      }

      // Mid layer: 20 gentle spore motes
      for (let i = 0; i < 20; i += 1) {
        this._particles.push({
          kind: 'mote',
          layer: 1,
          x: Math.random() * w,
          y: Math.random() * h,
          r: randRange(1.2, 2.6),
          vx: randRange(4, 12),
          vy: randRange(-5, 4),
          windVx: 0,
          windVy: 0,
          windFactor: 0.62,
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.85, 1.8),
          opacity: randRange(0.26, 0.64),
          rgb: mistMote,
        });
      }

      // Foreground layer: 8 gentle floating sage leaves
      for (let i = 0; i < 8; i += 1) {
        this._particles.push({
          kind: 'leaf',
          layer: 2,
          x: Math.random() * w,
          y: Math.random() * h,
          size: randRange(5.8, 9.2),
          vx: randRange(10, 22),
          vy: randRange(6, 16),
          windVx: 0,
          windVy: 0,
          windFactor: 0.95,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.65, 0.65),
          spin: Math.random() * Math.PI * 2,
          spinSpeed: randRange(0.9, 1.8),
          phase: Math.random() * Math.PI * 2,
          freq: randRange(0.7, 1.25),
          swayAmp: randRange(10, 18),
          opacity: isNight ? randRange(0.32, 0.56) : randRange(0.42, 0.68),
          color: LEAF_COLORS_MIST[i % LEAF_COLORS_MIST.length],
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // Interactive FX Spawners (Trail, Click Ripples, Celebration & Music Notes)
  // --------------------------------------------------------------------------

  _spawnTrailMote(x, y, ptrVx, ptrVy) {
    const palette = TRAIL_PALETTES[this._period] || TRAIL_PALETTES.noon;
    const isStar = Math.random() < 0.38;
    const mote = {
      x: x + randRange(-3, 3),
      y: y + randRange(-3, 3),
      vx: clamp(ptrVx * 0.06, -34, 34) + randRange(-14, 14),
      vy: clamp(ptrVy * 0.04, -24, 24) - randRange(10, 26),
      r: isStar ? randRange(4.4, 7.0) : randRange(2.3, 4.0),
      isStar,
      rot: Math.random() * Math.PI,
      rotSpeed: randRange(-1.8, 1.8),
      life: 0,
      maxLife: randRange(0.65, 0.96),
      color: pickRandom(palette),
      glowRgb: this._period === 'night'
        ? '248, 228, 152'
        : this._period === 'dawn'
          ? '246, 178, 134'
          : this._period === 'sunset'
            ? '252, 168, 86'
            : '176, 208, 112',
    };

    if (this._trailParticles.length >= MAX_TRAIL_POOL) {
      this._trailParticles.shift();
    }
    this._trailParticles.push(mote);
  }

  _pushRipple(x, y, maxR, maxLife, rgb) {
    if (this._clickRipples.length >= MAX_RIPPLE_POOL) {
      this._clickRipples.shift();
    }
    this._clickRipples.push({
      x,
      y,
      r: 5,
      maxR,
      life: 0,
      maxLife,
      rgb: rgb || RIPPLE_TINTS[this._period] || RIPPLE_TINTS.noon,
    });
  }

  _pushBurstParticle(p) {
    if (this._burstParticles.length >= MAX_BURST_POOL) {
      this._burstParticles.shift();
    }
    this._burstParticles.push(p);
  }

  _spawnClickRippleBurst(x, y) {
    this._pushRipple(x, y, 66, 0.78, RIPPLE_TINTS[this._period] || RIPPLE_TINTS.noon);

    const palette = TRAIL_PALETTES[this._period] || TRAIL_PALETTES.noon;
    const count = 7; // 6-8 tiny leaf & stardust particles blooming outward
    for (let i = 0; i < count; i += 1) {
      const baseAngle = (Math.PI * 2 * i) / count + randRange(-0.28, 0.28);
      const speed = randRange(48, 112);
      const isLeaf = i % 2 === 0;
      const isPetal = isLeaf && i === 4;
      this._pushBurstParticle({
        shape: isPetal ? 'petal' : isLeaf ? 'leaf' : 'sparkle',
        x,
        y,
        vx: Math.cos(baseAngle) * speed,
        vy: Math.sin(baseAngle) * speed - randRange(12, 26),
        gravity: isLeaf ? 34 : 14,
        drag: 3.1,
        size: isLeaf ? randRange(4.2, 6.2) : randRange(3.2, 5.2),
        rot: Math.random() * Math.PI * 2,
        rotSpeed: randRange(-3.2, 3.2),
        spin: Math.random() * Math.PI * 2,
        spinSpeed: randRange(3.2, 5.5),
        life: 0,
        maxLife: randRange(0.82, 1.28),
        color: isPetal
          ? CREAM_PETAL_COLOR
          : isLeaf
            ? pickRandom(LEAF_COLORS_NOON)
            : pickRandom(palette),
        glowRgb: RIPPLE_TINTS[this._period] || RIPPLE_TINTS.noon,
      });
    }
  }

  triggerTodoCelebrate() {
    const w = this._width || (typeof window !== 'undefined' ? window.innerWidth : 1280) || 1280;
    const h = this._height || (typeof window !== 'undefined' ? window.innerHeight : 720) || 720;
    const cx = w * 0.5;
    const cy = h * 0.36;

    this._pushRipple(cx, cy, 96, 0.95, '218, 244, 178');

    // 22 celebratory emerald leaves & golden sparkles floating gracefully
    const total = 22;
    for (let i = 0; i < total; i += 1) {
      const isLeaf = i < 10;
      const angle = randRange(-Math.PI * 0.88, -Math.PI * 0.12) + randRange(-0.35, 0.35);
      const speed = randRange(75, 210);
      this._pushBurstParticle({
        shape: isLeaf ? 'leaf' : i % 3 === 0 ? 'mote' : 'sparkle',
        x: cx + randRange(-65, 65),
        y: cy + randRange(-18, 20),
        vx: Math.cos(angle) * speed + randRange(-35, 35),
        vy: Math.sin(angle) * speed - randRange(20, 65),
        gravity: isLeaf ? 68 : 42,
        drag: isLeaf ? 1.8 : 2.1,
        size: isLeaf ? randRange(5.8, 9.2) : randRange(3.5, 6.4),
        rot: Math.random() * Math.PI * 2,
        rotSpeed: randRange(-3.5, 3.5),
        spin: Math.random() * Math.PI * 2,
        spinSpeed: randRange(3.0, 5.6),
        life: 0,
        maxLife: randRange(1.55, 2.45),
        color: isLeaf
          ? pickRandom(LEAF_COLORS_CELEBRATE)
          : pickRandom(['#ffe07a', '#fff4ba', '#f5c24f', '#d7ee9c']),
        glowRgb: isLeaf ? '186, 224, 128' : '255, 228, 134',
      });
    }

    this._ensureLoopForInteractive();
  }

  triggerFxBurst(x, y, kind = 'sparkle') {
    const normalized = kind === 'heart' || kind === 'leaf' ? kind : 'sparkle';

    if (normalized === 'heart') {
      this._pushRipple(x, y, 52, 0.7, '244, 132, 156');
      const heartColors = ['#e85872', '#f47892', '#f29864', '#ff8aa4'];
      const sparkColors = ['#ffd482', '#ffeab8', '#ff9eb2'];
      for (let i = 0; i < 12; i += 1) {
        const isHeart = i < 6;
        const angle = isHeart
          ? randRange(-Math.PI * 0.85, -Math.PI * 0.15)
          : (Math.PI * 2 * i) / 12 + randRange(-0.25, 0.25);
        const speed = isHeart ? randRange(48, 114) : randRange(54, 126);
        this._pushBurstParticle({
          shape: isHeart ? 'heart' : 'sparkle',
          x: x + randRange(-6, 6),
          y: y + randRange(-4, 4),
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - (isHeart ? 36 : 14),
          gravity: isHeart ? 18 : 24,
          drag: 2.3,
          size: isHeart ? randRange(5.8, 8.8) : randRange(3.4, 5.6),
          rot: isHeart ? randRange(-0.35, 0.35) : Math.random() * Math.PI,
          rotSpeed: isHeart ? randRange(-0.8, 0.8) : randRange(-2.5, 2.5),
          spin: 0,
          spinSpeed: 0,
          life: 0,
          maxLife: isHeart ? randRange(1.05, 1.55) : randRange(0.75, 1.15),
          color: isHeart ? pickRandom(heartColors) : pickRandom(sparkColors),
          glowRgb: '250, 164, 184',
        });
      }
    } else if (normalized === 'leaf') {
      this._pushRipple(x, y, 54, 0.72, '204, 234, 168');
      for (let i = 0; i < 12; i += 1) {
        const isLeaf = i < 8;
        const angle = (Math.PI * 2 * i) / 12 + randRange(-0.25, 0.25);
        const speed = randRange(55, 128);
        this._pushBurstParticle({
          shape: isLeaf ? (i % 4 === 0 ? 'petal' : 'leaf') : 'sparkle',
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 22,
          gravity: 42,
          drag: 2.4,
          size: isLeaf ? randRange(4.8, 7.6) : randRange(3.2, 5.2),
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-3.2, 3.2),
          spin: Math.random() * Math.PI * 2,
          spinSpeed: randRange(3.2, 5.2),
          life: 0,
          maxLife: randRange(0.95, 1.48),
          color: isLeaf
            ? (i % 4 === 0 ? CREAM_PETAL_COLOR : pickRandom(LEAF_COLORS_NOON))
            : '#fff0b8',
          glowRgb: '214, 238, 178',
        });
      }
    } else {
      // 'sparkle'
      this._pushRipple(x, y, 56, 0.72, '255, 236, 176');
      const colors = ['#ffe282', '#fff6cc', '#c8e69a', '#ffffff'];
      for (let i = 0; i < 14; i += 1) {
        const angle = (Math.PI * 2 * i) / 14 + randRange(-0.22, 0.22);
        const speed = randRange(48, 132);
        this._pushBurstParticle({
          shape: i % 3 === 0 ? 'mote' : 'sparkle',
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 18,
          gravity: 22,
          drag: 2.6,
          size: i % 3 === 0 ? randRange(2.0, 3.5) : randRange(3.6, 6.2),
          rot: Math.random() * Math.PI,
          rotSpeed: randRange(-2.6, 2.6),
          spin: 0,
          spinSpeed: 0,
          life: 0,
          maxLife: randRange(0.8, 1.3),
          color: pickRandom(colors),
          glowRgb: '255, 236, 172',
        });
      }
    }

    this._ensureLoopForInteractive();
  }

  _getThrottledVinylRect(now) {
    if (typeof document === 'undefined') return null;
    if (
      this._vinylEl &&
      this._vinylEl.isConnected &&
      this._vinylRect &&
      now - this._vinylRectTs < VINYL_RECT_TTL_MS
    ) {
      return this._vinylRect;
    }

    const el =
      (this._vinylEl && this._vinylEl.isConnected ? this._vinylEl : null) ||
      document.querySelector(VINYL_SELECTOR);
    this._vinylEl = el || null;
    this._vinylRectTs = now;
    if (!el || typeof el.getBoundingClientRect !== 'function') {
      this._vinylRect = null;
      return null;
    }

    const rect = el.getBoundingClientRect();
    if (
      rect.width < 4 ||
      rect.height < 4 ||
      rect.bottom < 0 ||
      rect.top > (this._height || 720) ||
      rect.right < 0 ||
      rect.left > (this._width || 1280)
    ) {
      this._vinylRect = null;
      return null;
    }

    this._vinylRect = rect;
    return rect;
  }

  _spawnMusicNote(now) {
    const rect = this._getThrottledVinylRect(now);
    if (!rect) return;
    if (this._musicNotes.length >= MAX_MUSIC_NOTES) {
      this._musicNotes.shift();
    }

    const palette = NOTE_PALETTES[this._period] || NOTE_PALETTES.noon;
    const isDouble = Math.random() < 0.42;
    const startX = rect.left + rect.width * randRange(0.22, 0.78);
    const startY = rect.top + rect.height * randRange(-0.05, 0.14);

    this._musicNotes.push({
      glyph: isDouble ? '♫' : '♪',
      originX: startX,
      x: startX,
      y: startY,
      vy: -randRange(28, 42),
      driftX: randRange(-6, 14),
      swayAmp: randRange(11, 22),
      swayFreq: randRange(2.0, 3.2),
      phase: Math.random() * Math.PI * 2,
      size: randRange(14, 18),
      life: 0,
      maxLife: randRange(2.4, 3.2),
      color: Math.random() < 0.62 ? palette.text : palette.alt,
      strokeColor: palette.stroke,
      glowRgb: palette.glow,
    });
  }

  _spawnShootingStar() {
    const w = this._width || 1280;
    const h = this._height || 720;
    const goRight = Math.random() < 0.65;
    const startX = goRight ? randRange(w * 0.06, w * 0.62) : randRange(w * 0.38, w * 0.94);
    const startY = randRange(h * 0.04, h * 0.32);
    const angle = goRight ? randRange(0.32, 0.56) : Math.PI - randRange(0.32, 0.56);
    const speed = randRange(540, 760);

    this._shootingStars.push({
      x: startX,
      y: startY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      ux: Math.cos(angle),
      uy: Math.sin(angle),
      tailLen: randRange(95, 165),
      width: randRange(1.7, 2.5),
      life: 0,
      maxLife: randRange(0.68, 1.05),
    });
  }

  _spawnRainRipple(x, y, depthLayer) {
    if (this._rainRipples.length < MAX_RAIN_RIPPLE_POOL) {
      this._rainRipples.push({
        x,
        y,
        r: 2,
        maxR: depthLayer === 2 ? randRange(16, 26) : randRange(10, 17),
        life: 0,
        maxLife: randRange(0.45, 0.72),
        alpha: depthLayer === 2 ? 0.34 : 0.22,
      });
    }
    if (depthLayer === 2 && this._rainSplashes.length < 18 && Math.random() < 0.55) {
      for (let k = 0; k < 2; k += 1) {
        this._rainSplashes.push({
          x,
          y,
          vx: (k === 0 ? -1 : 1) * randRange(16, 36),
          vy: -randRange(38, 66),
          life: 0,
          maxLife: randRange(0.24, 0.38),
          r: randRange(0.9, 1.5),
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // Custom Botanical & Celestial Vector Drawing Primitives
  // --------------------------------------------------------------------------

  _drawLeaf(ctx, size, color, rollCos) {
    const scaleY = (rollCos >= 0 ? 1 : -1) * Math.max(0.24, Math.abs(rollCos));
    ctx.scale(1, scaleY);
    ctx.beginPath();
    ctx.moveTo(-size, 0);
    ctx.bezierCurveTo(-size * 0.45, -size * 0.68, size * 0.42, -size * 0.62, size, 0);
    ctx.bezierCurveTo(size * 0.42, size * 0.62, -size * 0.45, size * 0.68, -size, 0);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(-size * 0.74, 0);
    ctx.quadraticCurveTo(0, -size * 0.05, size * 0.68, 0);
    ctx.strokeStyle = 'rgba(255, 254, 240, 0.36)';
    ctx.lineWidth = Math.max(0.6, size * 0.085);
    ctx.stroke();
  }

  _drawPetal(ctx, size, color, rollCos) {
    const scaleX = (rollCos >= 0 ? 1 : -1) * Math.max(0.28, Math.abs(rollCos));
    ctx.scale(scaleX, 1);
    ctx.beginPath();
    ctx.moveTo(0, size * 0.76);
    ctx.bezierCurveTo(-size * 0.76, size * 0.2, -size * 0.7, -size * 0.68, -size * 0.14, -size * 0.76);
    ctx.quadraticCurveTo(0, -size * 0.54, size * 0.14, -size * 0.76);
    ctx.bezierCurveTo(size * 0.7, -size * 0.68, size * 0.76, size * 0.2, 0, size * 0.76);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = 'rgba(182, 166, 118, 0.34)';
    ctx.lineWidth = 0.65;
    ctx.stroke();
  }

  _drawDandelionSeed(ctx, size, seedColor, wispColor) {
    // Tiny organic achene seed at base
    ctx.fillStyle = seedColor;
    ctx.beginPath();
    ctx.ellipse(0, size * 0.64, size * 0.1, size * 0.22, 0, 0, Math.PI * 2);
    ctx.fill();

    // Slender stem
    const hubY = -size * 0.16;
    ctx.strokeStyle = wispColor;
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.0;
    ctx.beginPath();
    ctx.moveTo(0, size * 0.44);
    ctx.lineTo(0, hubY);
    ctx.stroke();

    // Radial parasol wisps (7 delicate filaments)
    const wispCount = 7;
    const halfSpread = 1.18;
    ctx.lineWidth = 0.82;
    ctx.beginPath();
    for (let k = 0; k < wispCount; k += 1) {
      const t = k / (wispCount - 1) - 0.5;
      const ang = -Math.PI * 0.5 + t * halfSpread * 2;
      const len = size * (0.64 - Math.abs(t) * 0.16);
      const ex = Math.cos(ang) * len;
      const ey = hubY + Math.sin(ang) * len;
      const cx = Math.cos(ang) * len * 0.52;
      const cy = hubY + Math.sin(ang) * len * 0.42 - size * 0.08;
      ctx.moveTo(0, hubY);
      ctx.quadraticCurveTo(cx, cy, ex, ey);
    }
    ctx.stroke();
  }

  _drawSparkle(ctx, r, color) {
    const inner = r * 0.23;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(inner, -inner, r, 0);
    ctx.quadraticCurveTo(inner, inner, 0, r);
    ctx.quadraticCurveTo(-inner, inner, -r, 0);
    ctx.quadraticCurveTo(-inner, -inner, 0, -r);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  _drawSnowCrystal(ctx, r, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.75, r * 0.12);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let k = 0; k < 6; k += 1) {
      const a = (k * Math.PI) / 3;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.moveTo(0, 0);
      ctx.lineTo(cos * r, sin * r);

      const bx = cos * r * 0.6;
      const by = sin * r * 0.6;
      const twig = r * 0.3;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(a - 0.68) * twig, by + Math.sin(a - 0.68) * twig);
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(a + 0.68) * twig, by + Math.sin(a + 0.68) * twig);
    }
    ctx.stroke();
  }

  _drawHeart(ctx, size, color) {
    ctx.beginPath();
    ctx.moveTo(0, size * 0.36);
    ctx.bezierCurveTo(-size * 0.94, -size * 0.26, -size * 0.72, -size * 1.04, 0, -size * 0.42);
    ctx.bezierCurveTo(size * 0.72, -size * 1.04, size * 0.94, -size * 0.26, 0, size * 0.36);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  // --------------------------------------------------------------------------
  // Physics Helpers: Botanical Pointer Wind Field & Smooth Parallax Update
  // --------------------------------------------------------------------------

  _applyWindField(p, dt, windActive, ptrSpeed) {
    if (windActive && p.windFactor > 0) {
      const dx = p.x - this._ptrX;
      const dy = p.y - this._ptrY;
      const distSq = dx * dx + dy * dy;
      if (distSq > 1 && distSq < WIND_RADIUS_SQ) {
        const dist = Math.sqrt(distSq);
        const falloff = 1 - dist / WIND_RADIUS;
        const influence = falloff * falloff * p.windFactor;

        // Gentle radial parting + tangential directional wake from moving cursor
        const radialStrength = (18 + Math.min(ptrSpeed, 620) * 0.085) * influence;
        const ax = (dx / dist) * radialStrength + this._ptrVx * 0.24 * influence;
        const ay = (dy / dist) * radialStrength + this._ptrVy * 0.24 * influence;

        p.windVx = clamp(p.windVx + ax * dt * 5.2, -165, 165);
        p.windVy = clamp(p.windVy + ay * dt * 5.2, -165, 165);

        if (p.spin !== undefined) {
          p.spin += influence * (0.8 + Math.min(ptrSpeed, 500) * 0.004) * dt;
        }
      }
    }

    // Smooth aerodynamic damping
    const damp = Math.exp(-4.2 * dt);
    p.windVx *= damp;
    p.windVy *= damp;
    if (Math.abs(p.windVx) < 0.05) p.windVx = 0;
    if (Math.abs(p.windVy) < 0.05) p.windVy = 0;
  }

  _updateWallpaperParallax(dt) {
    const canParallax = this._interactiveFx && !this._isEditMode() && !this._isHardStopped();
    const targetX = canParallax ? this._parallaxTargetX : 0;
    const targetY = canParallax ? this._parallaxTargetY : 0;

    const lerp = 1 - Math.exp(-5.5 * dt);
    this._parallaxX += (targetX - this._parallaxX) * lerp;
    this._parallaxY += (targetY - this._parallaxY) * lerp;

    if (targetX === 0 && Math.abs(this._parallaxX) < 0.03) this._parallaxX = 0;
    if (targetY === 0 && Math.abs(this._parallaxY) < 0.03) this._parallaxY = 0;

    this._writeParallax(this._parallaxX, this._parallaxY);
  }

  // --------------------------------------------------------------------------
  // Single-RAF Master Render Loop (`_tick`)
  // --------------------------------------------------------------------------

  _tick(now) {
    this._rafId = null;

    const isPaused =
      this._destroyed ||
      this._motionPaused ||
      this._yieldedToSkin ||
      this._contentSkipped ||
      (!this._particlesEnabled && !this._interactiveFx) ||
      this._prefersReducedMotion() ||
      document.visibilityState === 'hidden' ||
      document.hidden;
    const scrolling = document.documentElement.classList.contains('motion-scrolling');

    if (isPaused || scrolling || document.documentElement.dataset.skin) {
      if (isPaused || document.documentElement.dataset.skin) {
        this._stopCanvas();
      }
      return;
    }

    // Strict dt <= 0.033 clamp prevents particle teleportation after tab sleep or scroll resume
    const dt = Math.min(Math.max((now - this._lastTs) / 1000, 0.001), 0.033);
    this._lastTs = now;
    this._elapsed += dt;

    // Decay pointer velocity smoothly when cursor stops moving
    const ptrDecay = Math.exp(-7.5 * dt);
    this._ptrVx *= ptrDecay;
    this._ptrVy *= ptrDecay;
    if (Math.abs(this._ptrVx) < 0.5) this._ptrVx = 0;
    if (Math.abs(this._ptrVy) < 0.5) this._ptrVy = 0;

    // Smooth damped wallpaper depth parallax
    this._updateWallpaperParallax(dt);

    // Emit floating music notes while radio is playing
    const interactiveActive = this._interactiveFx && !this._isEditMode();
    if (interactiveActive && this._radioPlaying) {
      this._musicNoteTimer -= dt;
      if (this._musicNoteTimer <= 0) {
        this._spawnMusicNote(now);
        this._musicNoteTimer = randRange(0.7, 0.82);
      }
    }

    const hasAmbient = this._particleMode !== 'none' && this._particles.length > 0;
    const hasFx = this._getFxCount() > 0;

    if (this._ctx && (hasAmbient || hasFx)) {
      if (this._canvasEl && this._canvasEl.hidden) {
        this._canvasEl.hidden = false;
      }
      const ctx = this._ctx;
      const w = this._width || 1280;
      const h = this._height || 720;
      // Calibrated intensity scaling (foreground canvas renders at full opacity: 1)
      const intensityScale = clamp(0.42 + this._lightIntensity * 0.62, 0.35, 1.05);

      ctx.clearRect(0, 0, w, h);

      if (hasAmbient) {
        const windActive = interactiveActive && this._ptrActive;
        const ptrSpeed = windActive ? Math.hypot(this._ptrVx, this._ptrVy) : 0;
        this._renderAmbientParticles(ctx, w, h, dt, intensityScale, windActive, ptrSpeed);
      }

      if (hasFx) {
        this._renderInteractiveFx(ctx, dt);
      }
    } else if (this._ctx && this._width > 0 && this._height > 0) {
      this._ctx.clearRect(0, 0, this._width, this._height);
      if (this._canvasEl && !this._canvasEl.hidden && !this._radioPlaying) {
        this._canvasEl.hidden = true;
      }
    }

    // Demand-only auto-sleep when ambient is OFF and all transient FX & parallax have settled
    if (!hasAmbient && !this._hasActiveInteractiveWork(now)) {
      this._sleepCanvasIdle();
      return;
    }

    this._rafId = requestAnimationFrame(this._boundTick);
  }

  _renderAmbientParticles(ctx, w, h, dt, intensityScale, windActive, ptrSpeed) {
    const mode = this._particleMode;

    // 1. Update & draw main ambient particles (seeded back-to-front: far -> mid -> fg)
    for (let i = 0; i < this._particles.length; i += 1) {
      const p = this._particles[i];
      this._applyWindField(p, dt, windActive, ptrSpeed);

      if (p.kind === 'bokeh') {
        p.phase += p.freq * dt;
        p.x += (p.vx + p.windVx) * dt;
        p.y += (p.vy + Math.sin(p.phase) * p.waveAmp * 0.28 + p.windVy) * dt;

        const pad = p.r + 12;
        if (p.x > w + pad) p.x = -pad;
        else if (p.x < -pad) p.x = w + pad;
        if (p.y > h + pad) p.y = -pad;
        else if (p.y < -pad) p.y = h + pad;

        const breath = 0.78 + 0.22 * Math.sin(p.phase * 0.9);
        this._drawGlowOrb(ctx, p.x, p.y, p.r, p.rgb, p.opacity * breath * intensityScale, 0.42);
      } else if (p.kind === 'mote' || p.kind === 'dew-sparkle' || p.kind === 'ember') {
        p.phase += p.freq * dt;
        const waveX = Math.sin(p.phase * 0.65) * 4.5;
        const waveY = Math.cos(p.phase * 0.55) * 3.5;
        p.x += (p.vx + waveX + p.windVx) * dt;
        p.y += (p.vy + waveY + p.windVy) * dt;

        if (p.x > w + 16) p.x = -16;
        else if (p.x < -16) p.x = w + 16;
        if (p.y > h + 16) p.y = -16;
        else if (p.y < -16) p.y = h + 16;

        const twinkle = 0.28 + 0.72 * (0.5 + 0.5 * Math.sin(p.phase));
        const alpha = clamp(p.opacity * twinkle * intensityScale, 0, 0.95);

        // Soft luminous halo for embers & larger sunlit motes
        if (p.kind === 'ember' || p.r > 1.85) {
          this._drawGlowOrb(ctx, p.x, p.y, p.r * (p.kind === 'ember' ? 3.8 : 2.8), p.rgb, alpha * 0.52, 0.3);
        }

        if (p.starGlint && twinkle > 0.78) {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.globalAlpha = alpha;
          this._drawSparkle(ctx, p.r * 2.1, `rgb(${p.rgb})`);
          ctx.restore();
        } else {
          ctx.fillStyle = `rgba(${p.rgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (p.kind === 'leaf' || p.kind === 'petal') {
        p.phase += p.freq * dt;
        p.rot += p.rotSpeed * dt;
        p.spin += p.spinSpeed * dt;

        p.x += (p.vx + Math.sin(p.phase) * p.swayAmp + p.windVx) * dt;
        p.y += (p.vy + Math.cos(p.phase * 0.7) * 5 + p.windVy) * dt;

        if (p.x > w + 28) {
          p.x = -24;
          p.y = randRange(-10, h * 0.88);
        } else if (p.x < -28) {
          p.x = w + 24;
          p.y = randRange(-10, h * 0.88);
        }
        if (p.y > h + 28) {
          p.y = -24;
          p.x = randRange(-20, w + 20);
        } else if (p.y < -28) {
          p.y = h + 24;
        }

        const alpha = clamp(p.opacity * intensityScale, 0, 0.92);
        const rollCos = Math.cos(p.spin);

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot + Math.sin(p.phase) * 0.16);
        if (p.kind === 'leaf') {
          this._drawLeaf(ctx, p.size, p.color, rollCos);
        } else {
          this._drawPetal(ctx, p.size, p.color, rollCos);
        }
        ctx.restore();
      } else if (p.kind === 'dandelion') {
        p.phase += p.freq * dt;
        p.x += (p.vx + Math.sin(p.phase) * p.swayAmp * 0.65 + p.windVx) * dt;
        p.y += (p.vy + Math.cos(p.phase * 0.85) * p.swayAmp * 0.45 + p.windVy) * dt;

        if (p.x > w + 30) {
          p.x = -24;
          p.y = randRange(h * 0.15, h * 1.02);
        } else if (p.x < -30) {
          p.x = w + 24;
          p.y = randRange(h * 0.15, h * 1.02);
        }
        if (p.y < -30) {
          p.y = h + 26;
          p.x = randRange(0, w);
        } else if (p.y > h + 34) {
          p.y = -22;
        }

        const alpha = clamp(p.opacity * intensityScale, 0, 0.9);
        const tilt = p.rot + Math.sin(p.phase * 0.9) * 0.2 + clamp(p.windVx * 0.004, -0.45, 0.45);

        this._drawGlowOrb(ctx, p.x, p.y - p.size * 0.25, p.size * 0.95, p.glowRgb, alpha * 0.22, 0.3);

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(tilt);
        this._drawDandelionSeed(ctx, p.size, p.seedColor, p.wispColor);
        ctx.restore();
      } else if (p.kind === 'star') {
        p.phase += p.freq * dt;
        p.x += (p.vx + p.windVx) * dt;
        p.y += (p.vy + p.windVy) * dt;

        if (p.x > w + 12) p.x = -12;
        else if (p.x < -12) p.x = w + 12;
        if (p.y < -12) p.y = h + 12;
        else if (p.y > h + 12) p.y = -12;

        const twinkle = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(p.phase));
        const alpha = clamp(p.opacity * twinkle * intensityScale, 0, 0.95);

        if (p.starGlint && twinkle > 0.72) {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.globalAlpha = alpha;
          this._drawSparkle(ctx, p.r * 2.5, `rgb(${p.rgb})`);
          ctx.restore();
        } else {
          ctx.fillStyle = `rgba(${p.rgb}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (p.kind === 'firefly') {
        p.phase += p.pulseSpeed * dt;
        p.wanderPhase += p.wanderFreq * dt;

        const steerX = Math.sin(p.wanderPhase) * 14 + Math.cos(p.wanderPhase * 0.6) * 6;
        const steerY = Math.cos(p.wanderPhase * 0.85) * 10;
        p.x += (p.vx * 0.45 + steerX + p.windVx) * dt;
        p.y += (p.vy * 0.45 + steerY + p.windVy) * dt;

        if (p.y < -20) {
          p.y = h + 18;
          p.x = Math.random() * w;
        } else if (p.y > h + 24) {
          p.y = -16;
        }
        if (p.x > w + 24) p.x = -20;
        else if (p.x < -24) p.x = w + 20;

        const pulse = 0.22 + 0.78 * (0.5 + 0.5 * Math.sin(p.phase));
        const alpha = clamp(pulse * intensityScale, 0, 1);
        const haloR = p.haloR * (0.78 + 0.32 * pulse);

        this._drawGlowOrb(ctx, p.x, p.y, haloR, p.haloRgb, alpha * 0.65, 0.28);

        ctx.fillStyle = `rgba(${p.coreRgb}, ${(0.45 + 0.55 * alpha).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * (0.8 + 0.25 * pulse), 0, Math.PI * 2);
        ctx.fill();
      } else if (p.kind === 'raindrop') {
        p.x += (p.vx + p.windVx * 0.5) * dt;
        p.y += p.vy * dt;

        if (p.layer >= 1 && p.y >= p.splashY) {
          this._spawnRainRipple(p.x, p.splashY, p.layer);
          p.y = -randRange(16, 60);
          p.x = Math.random() * (w + 160);
          p.splashY = randRange(h * 0.8, h * 0.985);
        } else if (p.y > h + 30 || p.x < -30) {
          p.y = -randRange(16, 60);
          p.x = Math.random() * (w + 160);
        }

        const alpha = clamp(p.opacity * intensityScale, 0, 0.6);
        const slantX = (p.vx + p.windVx * 0.4) * 0.032;
        ctx.strokeStyle = `rgba(220, 238, 244, ${alpha.toFixed(3)})`;
        ctx.lineWidth = p.width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x + slantX, p.y + p.len);
        ctx.stroke();
      } else if (p.kind === 'snow-bokeh') {
        p.phase += p.freq * dt;
        p.x += (p.vx + Math.sin(p.phase) * p.swayAmp + p.windVx) * dt;
        p.y += (p.vy + p.windVy * 0.45) * dt;

        if (p.y > h + p.r + 10) {
          p.y = -(p.r + 10);
          p.x = Math.random() * w;
        }
        if (p.x > w + 18) p.x = -18;
        else if (p.x < -18) p.x = w + 18;

        const alpha = clamp(p.opacity * intensityScale, 0, 0.9);
        if (p.r >= 3.2) {
          this._drawGlowOrb(ctx, p.x, p.y, p.r * 1.45, '248, 252, 255', alpha, 0.48);
        } else {
          ctx.fillStyle = `rgba(248, 252, 255, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (p.kind === 'snow-crystal') {
        p.phase += p.freq * dt;
        p.rot += p.rotSpeed * dt;
        p.x += (p.vx + Math.sin(p.phase) * p.swayAmp + p.windVx) * dt;
        p.y += (p.vy + p.windVy * 0.45) * dt;

        if (p.y > h + 20) {
          p.y = -20;
          p.x = Math.random() * w;
        }
        if (p.x > w + 20) p.x = -20;
        else if (p.x < -20) p.x = w + 20;

        const alpha = clamp(p.opacity * intensityScale, 0, 0.92);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        this._drawSnowCrystal(ctx, p.r, 'rgba(244, 251, 255, 0.95)');
        ctx.restore();
      }
    }

    // 2. Night shooting stars (periodic graceful meteor every 4..7s across upper 45% sky)
    if (mode === 'night-fireflies') {
      this._nextShootingStarIn -= dt;
      if (this._nextShootingStarIn <= 0 && this._shootingStars.length < 2) {
        this._spawnShootingStar();
        this._nextShootingStarIn = randRange(4.0, 7.0);
      }

      let write = 0;
      for (let i = 0; i < this._shootingStars.length; i += 1) {
        const s = this._shootingStars[i];
        s.life += dt;
        if (s.life >= s.maxLife) continue;

        s.x += s.vx * dt;
        s.y += s.vy * dt;

        const t = s.life / s.maxLife;
        const fade = t < 0.16 ? t / 0.16 : 1 - (t - 0.16) / 0.84;
        const alpha = clamp(fade * intensityScale, 0, 1);

        const curTail = s.tailLen * (0.45 + 0.55 * Math.sin(t * Math.PI));
        const tx = s.x - s.ux * curTail;
        const ty = s.y - s.uy * curTail;

        const grad = ctx.createLinearGradient(tx, ty, s.x, s.y);
        grad.addColorStop(0, 'rgba(210, 232, 255, 0)');
        grad.addColorStop(0.6, `rgba(226, 240, 255, ${(alpha * 0.45).toFixed(3)})`);
        grad.addColorStop(1, `rgba(255, 253, 236, ${(alpha * 0.95).toFixed(3)})`);

        ctx.strokeStyle = grad;
        ctx.lineWidth = s.width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();

        this._drawGlowOrb(ctx, s.x, s.y, 7, '255, 250, 224', alpha * 0.72, 0.25);

        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.globalAlpha = alpha * 0.95;
        this._drawSparkle(ctx, 4.5, '#fffef2');
        ctx.restore();

        this._shootingStars[write] = s;
        write += 1;
      }
      this._shootingStars.length = write;
    }

    // 3. Rain expanding water splash ripples & micro crown droplets along lower 20% viewport
    if (mode === 'rain') {
      let rWrite = 0;
      for (let i = 0; i < this._rainRipples.length; i += 1) {
        const rp = this._rainRipples[i];
        rp.life += dt;
        if (rp.life >= rp.maxLife) continue;

        const t = rp.life / rp.maxLife;
        const ease = 1 - (1 - t) * (1 - t);
        const rx = 2 + (rp.maxR - 2) * ease;
        const ry = rx * 0.32;
        const alpha = rp.alpha * (1 - t) * intensityScale;

        ctx.strokeStyle = `rgba(224, 242, 248, ${clamp(alpha, 0, 0.5).toFixed(3)})`;
        ctx.lineWidth = Math.max(0.5, 1.3 * (1 - t * 0.6));
        ctx.beginPath();
        ctx.ellipse(rp.x, rp.y, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();

        this._rainRipples[rWrite] = rp;
        rWrite += 1;
      }
      this._rainRipples.length = rWrite;

      let sWrite = 0;
      for (let i = 0; i < this._rainSplashes.length; i += 1) {
        const sp = this._rainSplashes[i];
        sp.life += dt;
        if (sp.life >= sp.maxLife) continue;

        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vy += 240 * dt;

        const alpha = 0.42 * (1 - sp.life / sp.maxLife) * intensityScale;
        ctx.fillStyle = `rgba(232, 246, 252, ${clamp(alpha, 0, 0.55).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
        ctx.fill();

        this._rainSplashes[sWrite] = sp;
        sWrite += 1;
      }
      this._rainSplashes.length = sWrite;
    }
  }

  _renderInteractiveFx(ctx, dt) {
    // 1. Liquid-glass click ripple rings
    let ripWrite = 0;
    for (let i = 0; i < this._clickRipples.length; i += 1) {
      const rp = this._clickRipples[i];
      rp.life += dt;
      if (rp.life >= rp.maxLife) continue;

      const t = rp.life / rp.maxLife;
      const ease = 1 - Math.pow(1 - t, 3);
      const r = 6 + (rp.maxR - 6) * ease;
      const fade = Math.pow(1 - t, 1.35);

      // Subtle translucent glass sheen fill on initial touch
      if (t < 0.45) {
        const fillAlpha = (1 - t / 0.45) * 0.12;
        ctx.fillStyle = `rgba(${rp.rgb}, ${fillAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Outer specular liquid-glass ring
      ctx.strokeStyle = `rgba(${rp.rgb}, ${(fade * 0.62).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.5, 2.0 * (1 - t * 0.72));
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, r, 0, Math.PI * 2);
      ctx.stroke();

      // Delicate inner echo ring
      if (r > 12) {
        ctx.strokeStyle = `rgba(255, 255, 252, ${(fade * 0.34).toFixed(3)})`;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, r * 0.68, 0, Math.PI * 2);
        ctx.stroke();
      }

      this._clickRipples[ripWrite] = rp;
      ripWrite += 1;
    }
    this._clickRipples.length = ripWrite;

      // 2. Refined luminous cursor trail motes
    let trWrite = 0;
    for (let i = 0; i < this._trailParticles.length; i += 1) {
      const p = this._trailParticles[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;

      const damp = Math.exp(-2.8 * dt);
      p.vx *= damp;
      p.vy = p.vy * damp - 6 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.rotSpeed * dt;

      const t = p.life / p.maxLife;
      const fade = t < 0.12 ? t / 0.12 : Math.pow(1 - (t - 0.12) / 0.88, 1.25);
      const scale = 1 - t * 0.32;

      this._drawGlowOrb(ctx, p.x, p.y, p.r * 2.6 * scale, p.glowRgb, fade * 0.48, 0.32);

      ctx.save();
      ctx.globalAlpha = clamp(fade * 0.92, 0, 1);
      ctx.translate(p.x, p.y);
      if (p.isStar) {
        ctx.rotate(p.rot);
        this._drawSparkle(ctx, p.r * scale, p.color);
        ctx.strokeStyle = 'rgba(255, 254, 246, 0.62)';
        ctx.lineWidth = 0.65;
        ctx.stroke();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(0.7, p.r * scale), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      this._trailParticles[trWrite] = p;
      trWrite += 1;
    }
    this._trailParticles.length = trWrite;

    // 3. Micro-bursts, Todo celebration & Custom event bursts (leaf / petal / heart / sparkle / mote)
    let bWrite = 0;
    for (let i = 0; i < this._burstParticles.length; i += 1) {
      const p = this._burstParticles[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;

      const drag = Math.exp(-p.drag * dt);
      p.vx *= drag;
      p.vy = p.vy * drag + p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.rotSpeed * dt;
      p.spin += p.spinSpeed * dt;

      const t = p.life / p.maxLife;
      const pop = t < 0.12 ? 0.45 + (t / 0.12) * 0.65 : 1.1 - t * 0.32;
      const fade = t < 0.1 ? t / 0.1 : Math.pow(1 - (t - 0.1) / 0.9, 1.25);

      if (p.shape === 'sparkle' || p.shape === 'mote' || p.shape === 'heart') {
        this._drawGlowOrb(ctx, p.x, p.y, p.size * 2.1 * pop, p.glowRgb, fade * 0.34, 0.3);
      }

      ctx.save();
      ctx.globalAlpha = clamp(fade * 0.92, 0, 1);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      const sz = p.size * pop;

      if (p.shape === 'leaf') {
        this._drawLeaf(ctx, sz, p.color, Math.cos(p.spin));
      } else if (p.shape === 'petal') {
        this._drawPetal(ctx, sz, p.color, Math.cos(p.spin));
      } else if (p.shape === 'heart') {
        this._drawHeart(ctx, sz, p.color);
      } else if (p.shape === 'sparkle') {
        this._drawSparkle(ctx, sz, p.color);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(0, 0, Math.max(0.8, sz), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      this._burstParticles[bWrite] = p;
      bWrite += 1;
    }
    this._burstParticles.length = bWrite;

    // 4. Playing radio floating music notes (`♪` / `♫`)
    let nWrite = 0;
    for (let i = 0; i < this._musicNotes.length; i += 1) {
      const n = this._musicNotes[i];
      n.life += dt;
      if (n.life >= n.maxLife) continue;

      n.originX += n.driftX * dt;
      n.y += n.vy * dt;
      n.phase += n.swayFreq * dt;
      n.x = n.originX + Math.sin(n.phase) * n.swayAmp;

      const t = n.life / n.maxLife;
      const fadeIn = t < 0.18 ? t / 0.18 : 1;
      const fadeOut = t > 0.62 ? 1 - (t - 0.62) / 0.38 : 1;
      const alpha = clamp(fadeIn * fadeOut * 0.94, 0, 0.96);
      const scale = 0.8 + Math.min(t * 1.4, 0.32);

      this._drawGlowOrb(ctx, n.x, n.y, n.size * 1.2 * scale, n.glowRgb, alpha * 0.44, 0.32);

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(n.x, n.y);
      ctx.rotate(Math.sin(n.phase * 0.85) * 0.16);
      ctx.scale(scale, scale);
      ctx.font = `700 ${Math.round(n.size)}px system-ui, -apple-system, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (n.strokeColor) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = n.strokeColor;
        ctx.strokeText(n.glyph, 0, 0);
      }
      ctx.fillStyle = n.color;
      ctx.fillText(n.glyph, 0, 0);
      ctx.restore();

      this._musicNotes[nWrite] = n;
      nWrite += 1;
    }
    this._musicNotes.length = nWrite;
  }

  destroy() {
    this._destroyed = true;
    this._initialized = false;
    this._stopCanvas();
    this._stopClockTimer();
    this._glowSprites.clear();
    this._vinylEl = null;
    this._vinylRect = null;
    for (const fn of this._cleanups) {
      try { fn(); } catch (_) {}
    }
    this._cleanups = [];
  }
}

export const lightingEngine = new LightingEngine();
