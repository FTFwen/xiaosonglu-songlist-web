/**
 * workshop/js/lighting/engine.js
 * Unified Physical 4-Period x Weather Lighting & Procedural Vector Sky Engine
 * (`LightingEngine` / `lightingEngine`).
 *
 * Architecture:
 *  - 1 pure CSS optical layer driven by solar/lunar azimuth (`--light-angle`), color temperature
 *    (`--light-tint`), and weather modulation (`clear` / `cloudy` / `mist` / `rain` / `snow`).
 *  - 1 silky 60fps Single-RAF Canvas Particle & Interactive Sky layer using a pre-baked procedural
 *    offscreen vector sprite atlas (`_spriteCache`, <= 160KB VRAM, 0 OS emoji, 0 per-frame
 *    `shadowBlur` / `createRadialGradient` / `createLinearGradient`):
 *      * 4 Clear Ambient Modes (<= 58 draws/frame, WCAG 2.3.1 twinkle/pulse <= 0.256Hz, period >= 4.0s):
 *        - `dawn-dew`        : 12 crystal dewdrops + 12 dual-depth celadon pine needles & leaves (122deg)
 *                              + 10 dual-hue 4-point morning glints + 4 vector notes + periodic `dawn-dew-flurry`
 *        - `noon-botanical`  : 10 subtle Komorebi bokeh orbs (<= 0.13 alpha) + 16 dual-depth willow-matcha
 *                              leaves & pine needles (158deg) + 12 sunlit pollen motes + 4 glints + 4 vector notes
 *                              + periodic `noon-komorebi-flurry`
 *        - `sunset-glow`     : 8 subtle amber/rose bokeh orbs (<= 0.13 alpha) + 14 backlit golden-hour
 *                              dandelion seeds (232deg) + 12 terracotta/maple leaves & needles + 10 warm embers
 *                              + 3 glints + periodic right-sky-biased `sunset-dandelion-drift`
 *        - `night-fireflies` : 30 crisp 3-tint twinkling stars (40% 4-point cross) + 16 dual-hue far/near
 *                              fireflies (10 lantern-gold + 6 celadon pine-jade) + 4 silver-blue pine needles
 *                              + periodic pre-baked 96x12 `METEOR` shooting star
 *      * 3 Weather Modes:
 *        - `rain`            : 3-depth parallax raindrops + lower-viewport splash ripples + pre-baked mist shimmer
 *        - `snow`            : 3-depth pre-baked soft-bokeh snowflakes + pre-baked 6-point crystal star flakes
 *        - `mist-drift`      : pre-baked slow mist bokeh orbs (<= 0.095) + spore motes + pre-baked sage leaves & needles
 *      * Interactive Pointer Magic (inside the SAME single RAF loop — 0 extra RAFs):
 *        - Physically damped 140px botanical wind field around moving cursor
 *        - Silky phase-pigmented cursor trail (22ms/9px throttle, <= 24 pool, brisk midpoint fill, 480-640ms bell decay)
 *        - Compact <= 21px feathered dew click ripple (8->15px dew bloom + 3.5->21px double-pass feathered ring
 *          + 65ms-delayed 2->13px inner echo + 2-3 micro-dew droplets)
 *        - Custom event bursts: `xsl-todo-celebrate` & `xsl-fx-burst` (`heart` / `sparkle` / `leaf`)
 *        - Playing radio floating procedural vector notes (`♪` / `♫`) rising from `.radio-vinyl` via `xsl-radio-state`
 *        - Smooth damped wallpaper depth parallax (`--parallax-x` ±7px, `--parallax-y` ±5px on `.wallpaper-stage`)
 *  - Strict 60fps, A11y & Festival Skin Guardrails:
 *      * 100% festival skin mutual exclusion (`christmas` / `midautumn`): immediate Canvas RAF yield & parallax reset
 *      * Strict `dt <= 0.033` clamp; 0 RAF on hidden tab, `motionPaused`, `prefers-reduced-motion: reduce`,
 *        `contentvisibilityautostatechange` (`skipped`), or `html.motion-scrolling`
 *      * Demand-only idle sleep when `particlesEnabled === false` & `interactiveFx === true` (0 RAF once FX decay)
 *      * Strict Christmas light-surface protection & Mid-Autumn dark-surface preservation in `_applyDomLighting()`
 */

const VALID_TIME_MODES = new Set(['auto', 'dawn', 'noon', 'sunset', 'night']);
const VALID_PHASES = new Set(['dawn', 'noon', 'sunset', 'night']);
const VALID_WEATHERS = new Set(['clear', 'cloudy', 'mist', 'rain', 'snow']);

const PERIOD_SPECS = Object.freeze({
  dawn: Object.freeze({ angle: '122deg', tint: '#fde4c8', defaultIntensity: 0.78 }),
  noon: Object.freeze({ angle: '158deg', tint: '#f8f6da', defaultIntensity: 0.72 }),
  sunset: Object.freeze({ angle: '232deg', tint: '#f5c694', defaultIntensity: 0.8 }),
  night: Object.freeze({ angle: '148deg', tint: '#e8cf9c', defaultIntensity: 0.85 }),
});

// Exact Japanese soft-natural phase pigments for silky cursor trail & <= 21px feathered dew click ripple
const FX_PHASE_STYLE = Object.freeze({
  dawn: Object.freeze({
    primaryHex: '#3f7f92',
    secondaryHex: '#df8542',
    starUseSecondary: true,
    rippleOuter: 'rgba(63, 127, 146, ',
    rippleInner: 'rgba(223, 133, 66, ',
    outerAlpha: 0.42,
    innerAlpha: 0.32,
    bloomAlpha: 0.21,
    sparkleDotAlpha: Object.freeze([0.52, 0.62]),
    sparkleCrossAlpha: Object.freeze([0.54, 0.64]),
    clickMoteAlpha: Object.freeze([0.34, 0.42]),
  }),
  noon: Object.freeze({
    primaryHex: '#4d8036',
    secondaryHex: '#d49a1e',
    starUseSecondary: true,
    rippleOuter: 'rgba(77, 128, 54, ',
    rippleInner: 'rgba(212, 154, 30, ',
    outerAlpha: 0.42,
    innerAlpha: 0.32,
    bloomAlpha: 0.21,
    sparkleDotAlpha: Object.freeze([0.52, 0.62]),
    sparkleCrossAlpha: Object.freeze([0.54, 0.64]),
    clickMoteAlpha: Object.freeze([0.34, 0.42]),
  }),
  sunset: Object.freeze({
    primaryHex: '#bd543c',
    secondaryHex: '#e08a2a',
    starUseSecondary: true,
    rippleOuter: 'rgba(189, 84, 60, ',
    rippleInner: 'rgba(224, 138, 42, ',
    outerAlpha: 0.44,
    innerAlpha: 0.33,
    bloomAlpha: 0.22,
    sparkleDotAlpha: Object.freeze([0.54, 0.64]),
    sparkleCrossAlpha: Object.freeze([0.55, 0.64]),
    clickMoteAlpha: Object.freeze([0.35, 0.42]),
  }),
  night: Object.freeze({
    primaryHex: '#d49226',
    secondaryHex: '#5a86b8',
    starUseSecondary: false,
    rippleOuter: 'rgba(90, 134, 184, ',
    rippleInner: 'rgba(212, 146, 38, ',
    outerAlpha: 0.42,
    innerAlpha: 0.32,
    bloomAlpha: 0.21,
    sparkleDotAlpha: Object.freeze([0.54, 0.64]),
    sparkleCrossAlpha: Object.freeze([0.55, 0.64]),
    clickMoteAlpha: Object.freeze([0.34, 0.42]),
  }),
});

// Phase wind directions & flurry timing (WCAG 2.3.1: every pulse period >= 4.0s => <= 0.250Hz <= 0.256Hz)
const CLEAR_MODE_CONFIG = Object.freeze({
  'dawn-dew': Object.freeze({
    phase: 'dawn',
    dirX: 0.85,
    dirY: 0.53,
    flurry: Object.freeze({
      id: 'dawn-dew-flurry',
      minCooldown: 6.0,
      maxCooldown: 10.0,
      initMinCooldown: 2.6,
      initMaxCooldown: 4.5,
      minCount: 4,
      maxCount: 5,
      minDur: 2.4,
      maxDur: 3.2,
    }),
  }),
  'noon-botanical': Object.freeze({
    phase: 'noon',
    dirX: 0.37,
    dirY: 0.93,
    flurry: Object.freeze({
      id: 'noon-komorebi-flurry',
      minCooldown: 6.5,
      maxCooldown: 11.0,
      initMinCooldown: 2.8,
      initMaxCooldown: 4.8,
      minCount: 5,
      maxCount: 6,
      minDur: 2.6,
      maxDur: 3.6,
    }),
  }),
  'sunset-glow': Object.freeze({
    phase: 'sunset',
    dirX: -0.79,
    dirY: 0.62,
    flurry: Object.freeze({
      id: 'sunset-dandelion-drift',
      minCooldown: 6.0,
      maxCooldown: 10.0,
      initMinCooldown: 2.6,
      initMaxCooldown: 4.5,
      minCount: 4,
      maxCount: 5,
      minDur: 2.8,
      maxDur: 3.8,
    }),
  }),
  'night-fireflies': Object.freeze({
    phase: 'night',
    dirX: -0.53,
    dirY: 0.85,
    meteor: Object.freeze({
      minCooldown: 5.5,
      maxCooldown: 10.0,
      initMinCooldown: 2.4,
      initMaxCooldown: 4.4,
      minDur: 0.65,
      maxDur: 0.92,
      minLen: 84,
      maxLen: 128,
      minDeg: 26,
      maxDeg: 38,
    }),
  }),
});

const DAY_SPRITE = Object.freeze({
  MOTE_A: 0,
  MOTE_B: 1,
  NEEDLE: 2,
  LEAF_A: 3,
  LEAF_B: 4,
  NOTE_A: 5,
  NOTE_B: 6,
  BEAMED_NOTE_A: 7,
  BEAMED_NOTE_B: 8,
  GLINT_A: 9,
  GLINT_B: 10,
  DEW_A: 11,
  DEW_B: 12,
  BOKEH_A: 13,
  BOKEH_B: 14,
  DANDELION: 15,
  FX_DOT_A: 16,
  FX_DOT_B: 17,
  FX_CROSS: 18,
});

const NIGHT_SPRITE = Object.freeze({
  STAR_SILVER_DOT: 0,
  STAR_CHAMPAGNE_DOT: 1,
  STAR_PERIWINKLE_DOT: 2,
  STAR_SILVER_CROSS: 3,
  STAR_CHAMPAGNE_CROSS: 4,
  STAR_PERIWINKLE_CROSS: 5,
  FIREFLY_GOLD_NEAR: 6,
  FIREFLY_GOLD_FAR: 7,
  FIREFLY_JADE_NEAR: 8,
  FIREFLY_JADE_FAR: 9,
  NEEDLE: 10,
  METEOR: 11,
  NOTE_A: 12,
  NOTE_B: 13,
  BEAMED_NOTE_A: 14,
  BEAMED_NOTE_B: 15,
  FX_DOT_A: 16,
  FX_DOT_B: 17,
  FX_CROSS: 18,
});

const LEAF_COLORS_NOON = Object.freeze(['#7ea044', '#9ebc5e', '#c0d684']);
const LEAF_COLORS_CELEBRATE = Object.freeze(['#6c9c38', '#8eb952', '#b2d672', '#568830']);
const CREAM_PETAL_COLOR = '#fff8e2';

const MAX_TRAIL_POOL = 24;
const MAX_BURST_POOL = 96;
const MAX_DEW_RIPPLE_POOL = 5;
const MAX_CELEBRATE_RIPPLE_POOL = 10;
const MAX_RAIN_RIPPLE_POOL = 16;
const MAX_MUSIC_NOTES = 12;
const MAX_CACHED_PHASE_ATLASES = 2;

const RAIN_BUCKET_STYLES = Object.freeze([
  Object.freeze({ strokeStyle: 'rgba(220, 238, 244, 0.14)', lineWidth: 0.75 }),
  Object.freeze({ strokeStyle: 'rgba(220, 238, 244, 0.24)', lineWidth: 1.05 }),
  Object.freeze({ strokeStyle: 'rgba(220, 238, 244, 0.34)', lineWidth: 1.45 }),
]);

const WIND_RADIUS = 140;
const WIND_RADIUS_SQ = WIND_RADIUS * WIND_RADIUS;
const PARALLAX_MAX_X = 7;
const PARALLAX_MAX_Y = 5;
const TRAIL_MIN_INTERVAL_MS = 22;
const TRAIL_MIN_DIST_SQ = 9 * 9;
const TRAIL_BRISK_DIST_SQ = 22 * 22;
const TRAIL_BRISK_MAX_MS = 180;
const CLICK_RIPPLE_COOLDOWN_MS = 90;
const VINYL_RECT_TTL_MS = 1400;
const BOKEH_MAX_ALPHA = 0.13;

const TYPING_BLOCK_SELECTOR = 'input, textarea, select, [contenteditable="true"]';
const CLICK_SKIP_SELECTOR = 'input[type="range"], input, textarea, select, [contenteditable="true"], dialog, [popover]';
const VINYL_SELECTOR = '.w-radio .radio-vinyl, .w-mini-radio .radio-vinyl, .radio-vinyl';

/**
 * Resolve natural time period from local wall clock (aligned with main site):
 * - dawn:   05:30 - 08:59 (330..539)
 * - noon:   09:00 - 16:29 (540..989)
 * - sunset: 16:30 - 19:29 (990..1169)
 * - night:  19:30 - 05:29 (1170..1439, 0..329)
 *
 * @param {Date} [now]
 * @returns {'dawn' | 'noon' | 'sunset' | 'night'}
 */
export function resolveTimePeriod(now = new Date()) {
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins >= 330 && mins < 540) return 'dawn';
  if (mins >= 540 && mins < 990) return 'noon';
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

function smoothstep01(u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u * u * (3 - 2 * u);
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function parseHexRgb(color) {
  if (typeof color !== 'string') return [255, 255, 255];
  const hex = color.trim().replace(/^#/, '');
  if (hex.length !== 6) return [255, 255, 255];
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return [255, 255, 255];
  return [r, g, b];
}

function mixRgb(rgbA, rgbB, t) {
  return [
    Math.round(rgbA[0] + (rgbB[0] - rgbA[0]) * t),
    Math.round(rgbA[1] + (rgbB[1] - rgbA[1]) * t),
    Math.round(rgbA[2] + (rgbB[2] - rgbA[2]) * t),
  ];
}

function rgbaOf(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function hexToRgba(color, alpha) {
  if (typeof color !== 'string') return `rgba(255, 255, 255, ${alpha})`;
  const trimmed = color.trim();
  if (trimmed.charAt(0) !== '#') return trimmed;
  const hex = trimmed.slice(1);
  if (hex.length !== 6) return trimmed;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return trimmed;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ============================================================================
// Pre-Baked Offscreen Procedural Vector Sprite Bakers (0 Per-Frame Gradients)
// ============================================================================

function createOffscreenCanvas(width, height) {
  const h = height || width;
  if (typeof OffscreenCanvas === 'function') {
    try {
      return new OffscreenCanvas(width, h);
    } catch (_) {}
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = h;
    return c;
  }
  return null;
}

function bakeRadialSprite(size, stops) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.createRadialGradient !== 'function') return c;
  const half = size * 0.5;
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  for (let i = 0; i < stops.length; i += 1) {
    grad.addColorStop(stops[i][0], stops[i][1]);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return c;
}

function bakeStarCrossSprite(size, stops, spikeColor, coreColor) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.createRadialGradient !== 'function') return c;
  const half = size * 0.5;

  const halo = ctx.createRadialGradient(half, half, 0, half, half, half * 0.74);
  for (let i = 0; i < stops.length; i += 1) {
    halo.addColorStop(stops[i][0], stops[i][1]);
  }
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  if (typeof ctx.createLinearGradient === 'function' && typeof ctx.beginPath === 'function') {
    const tipInset = 1.5;
    const halfThick = Math.max(0.95, size * 0.032);

    const hGrad = ctx.createLinearGradient(tipInset, half, size - tipInset, half);
    hGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    hGrad.addColorStop(0.28, spikeColor);
    hGrad.addColorStop(0.5, coreColor);
    hGrad.addColorStop(0.72, spikeColor);
    hGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = hGrad;
    ctx.beginPath();
    ctx.moveTo(tipInset, half);
    ctx.lineTo(half, half - halfThick);
    ctx.lineTo(size - tipInset, half);
    ctx.lineTo(half, half + halfThick);
    ctx.closePath();
    ctx.fill();

    const vGrad = ctx.createLinearGradient(half, tipInset, half, size - tipInset);
    vGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    vGrad.addColorStop(0.28, spikeColor);
    vGrad.addColorStop(0.5, coreColor);
    vGrad.addColorStop(0.72, spikeColor);
    vGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = vGrad;
    ctx.beginPath();
    ctx.moveTo(half, tipInset);
    ctx.lineTo(half + halfThick, half);
    ctx.lineTo(half, size - tipInset);
    ctx.lineTo(half - halfThick, half);
    ctx.closePath();
    ctx.fill();
  }

  const core = ctx.createRadialGradient(half, half, 0, half, half, half * 0.22);
  core.addColorStop(0, 'rgba(255, 255, 255, 1)');
  core.addColorStop(0.55, coreColor);
  core.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = core;
  ctx.fillRect(0, 0, size, size);

  return c;
}

function bakeFxSprites(phase) {
  const style = FX_PHASE_STYLE[phase] || FX_PHASE_STYLE.noon;
  const primaryRgb = parseHexRgb(style.primaryHex);
  const secondaryRgb = parseHexRgb(style.secondaryHex);
  const warmPearl = [255, 253, 244];

  const primaryCore = mixRgb(primaryRgb, warmPearl, 0.16);
  const primaryMid = mixRgb(primaryRgb, warmPearl, 0.05);
  const secondaryCore = mixRgb(secondaryRgb, warmPearl, 0.16);
  const secondaryMid = mixRgb(secondaryRgb, warmPearl, 0.05);

  const dotA = bakeRadialSprite(24, [
    [0, rgbaOf(primaryCore, 0.99)],
    [0.3, rgbaOf(primaryMid, 0.94)],
    [0.56, rgbaOf(primaryRgb, 0.64)],
    [0.78, rgbaOf(primaryRgb, 0.24)],
    [0.92, rgbaOf(primaryRgb, 0.06)],
    [1, rgbaOf(primaryRgb, 0)],
  ]);

  const dotB = bakeRadialSprite(24, [
    [0, rgbaOf(secondaryCore, 0.99)],
    [0.3, rgbaOf(secondaryMid, 0.94)],
    [0.56, rgbaOf(secondaryRgb, 0.64)],
    [0.78, rgbaOf(secondaryRgb, 0.24)],
    [0.92, rgbaOf(secondaryRgb, 0.06)],
    [1, rgbaOf(secondaryRgb, 0)],
  ]);

  const starRgb = style.starUseSecondary ? secondaryRgb : primaryRgb;
  const haloRgb = style.starUseSecondary ? primaryRgb : secondaryRgb;
  const starCore = mixRgb(starRgb, warmPearl, 0.26);
  const starMid = mixRgb(starRgb, warmPearl, 0.08);

  const cross = createOffscreenCanvas(24, 24);
  if (cross) {
    const ctx = typeof cross.getContext === 'function' ? cross.getContext('2d') : null;
    if (ctx && typeof ctx.createRadialGradient === 'function') {
      const size = 24;
      const half = size * 0.5;

      const haloGrad = ctx.createRadialGradient(half, half, 0, half, half, half * 0.88);
      haloGrad.addColorStop(0, rgbaOf(starCore, 0.92));
      haloGrad.addColorStop(0.32, rgbaOf(starRgb, 0.6));
      haloGrad.addColorStop(0.64, rgbaOf(haloRgb, 0.24));
      haloGrad.addColorStop(1, rgbaOf(haloRgb, 0));
      ctx.fillStyle = haloGrad;
      ctx.fillRect(0, 0, size, size);

      if (typeof ctx.beginPath === 'function' && typeof ctx.quadraticCurveTo === 'function') {
        const tip = 1.0;
        const waist = 1.85;
        const starGrad = ctx.createRadialGradient(half, half, 0, half, half, half - tip);
        starGrad.addColorStop(0, rgbaOf(mixRgb(starRgb, warmPearl, 0.42), 1));
        starGrad.addColorStop(0.3, rgbaOf(starCore, 0.96));
        starGrad.addColorStop(0.6, rgbaOf(starMid, 0.82));
        starGrad.addColorStop(0.86, rgbaOf(starRgb, 0.34));
        starGrad.addColorStop(1, rgbaOf(starRgb, 0));
        ctx.fillStyle = starGrad;
        ctx.beginPath();
        ctx.moveTo(half, tip);
        ctx.quadraticCurveTo(half + waist, half - waist, size - tip, half);
        ctx.quadraticCurveTo(half + waist, half + waist, half, size - tip);
        ctx.quadraticCurveTo(half - waist, half + waist, tip, half);
        ctx.quadraticCurveTo(half - waist, half - waist, half, tip);
        ctx.closePath();
        ctx.fill();
      }
    }
  }

  return [dotA, dotB, cross];
}

function bakePineNeedleSprite(size, color, highlightColor) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.beginPath !== 'function') return c;
  const s = size / 28;
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(5.4 * s, 21.2 * s);
  if (hasQuad) {
    ctx.quadraticCurveTo(13.0 * s, 10.8 * s, 24.6 * s, 4.6 * s);
    ctx.quadraticCurveTo(15.2 * s, 13.6 * s, 7.4 * s, 22.1 * s);
  } else {
    ctx.lineTo(24.6 * s, 4.6 * s);
    ctx.lineTo(7.4 * s, 22.1 * s);
  }
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(6.0 * s, 21.7 * s);
  if (hasQuad) {
    ctx.quadraticCurveTo(15.4 * s, 15.2 * s, 25.6 * s, 12.4 * s);
    ctx.quadraticCurveTo(16.2 * s, 17.8 * s, 7.6 * s, 23.0 * s);
  } else {
    ctx.lineTo(25.6 * s, 12.4 * s);
    ctx.lineTo(7.6 * s, 23.0 * s);
  }
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(4.0 * s, 23.2 * s);
  ctx.lineTo(6.8 * s, 20.2 * s);
  ctx.lineTo(8.5 * s, 22.1 * s);
  ctx.lineTo(5.5 * s, 24.5 * s);
  ctx.closePath();
  ctx.fill();

  if (highlightColor && typeof ctx.stroke === 'function') {
    ctx.strokeStyle = highlightColor;
    ctx.lineWidth = Math.max(0.65, 0.78 * s);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(7.6 * s, 19.6 * s);
    if (hasQuad) {
      ctx.quadraticCurveTo(14.2 * s, 12.5 * s, 22.0 * s, 6.6 * s);
    } else {
      ctx.lineTo(22.0 * s, 6.6 * s);
    }
    ctx.stroke();
  }

  return c;
}

function bakeLeafSprite(size, color, veinColor, tipColor) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.beginPath !== 'function') return c;
  const s = size / 28;
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';

  if (typeof ctx.createLinearGradient === 'function') {
    const grad = ctx.createLinearGradient(4 * s, 14 * s, 25 * s, 12 * s);
    grad.addColorStop(0, color);
    grad.addColorStop(0.62, tipColor || color);
    grad.addColorStop(1, tipColor || veinColor || color);
    ctx.fillStyle = grad;
  } else {
    ctx.fillStyle = color;
  }

  ctx.beginPath();
  ctx.moveTo(4.4 * s, 15.2 * s);
  if (hasQuad) {
    ctx.quadraticCurveTo(13.2 * s, 5.8 * s, 25.0 * s, 12.6 * s);
    ctx.quadraticCurveTo(15.2 * s, 22.4 * s, 4.4 * s, 15.2 * s);
  } else {
    ctx.lineTo(14.5 * s, 7.8 * s);
    ctx.lineTo(25.0 * s, 12.6 * s);
    ctx.lineTo(14.5 * s, 20.0 * s);
  }
  ctx.closePath();
  ctx.fill();

  if (typeof ctx.stroke === 'function') {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.6, 0.72 * s);
    ctx.stroke();

    ctx.strokeStyle = veinColor || color;
    ctx.lineWidth = Math.max(0.75, 0.95 * s);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(2.2 * s, 16.5 * s);
    if (hasQuad) {
      ctx.quadraticCurveTo(12.8 * s, 13.8 * s, 22.8 * s, 12.9 * s);
    } else {
      ctx.lineTo(22.8 * s, 12.9 * s);
    }
    ctx.stroke();

    ctx.lineWidth = Math.max(0.55, 0.65 * s);
    ctx.beginPath();
    ctx.moveTo(9.8 * s, 14.4 * s);
    ctx.lineTo(13.6 * s, 10.9 * s);
    ctx.moveTo(14.4 * s, 13.7 * s);
    ctx.lineTo(18.0 * s, 16.4 * s);
    ctx.moveTo(16.6 * s, 13.3 * s);
    ctx.lineTo(19.8 * s, 11.1 * s);
    ctx.stroke();
  }

  return c;
}

function bakeNoteSprite(size, color) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.beginPath !== 'function') return c;
  const s = size / 24;
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';

  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';

  ctx.beginPath();
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(9.0 * s, 17.4 * s, 4.0 * s, 2.8 * s, -0.34, 0, Math.PI * 2);
  } else if (typeof ctx.arc === 'function') {
    ctx.arc(9.0 * s, 17.4 * s, 3.2 * s, 0, Math.PI * 2);
  }
  ctx.fill();

  if (typeof ctx.stroke === 'function') {
    ctx.lineWidth = Math.max(1.3, 1.75 * s);
    ctx.beginPath();
    ctx.moveTo(12.4 * s, 16.4 * s);
    ctx.lineTo(12.4 * s, 4.6 * s);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.moveTo(12.2 * s, 4.4 * s);
  if (hasQuad) {
    ctx.quadraticCurveTo(19.6 * s, 7.6 * s, 17.6 * s, 13.6 * s);
    ctx.quadraticCurveTo(17.4 * s, 9.4 * s, 12.2 * s, 7.2 * s);
  } else {
    ctx.lineTo(18.6 * s, 8.8 * s);
    ctx.lineTo(17.2 * s, 13.0 * s);
    ctx.lineTo(12.2 * s, 7.2 * s);
  }
  ctx.closePath();
  ctx.fill();

  return c;
}

function bakeBeamedNoteSprite(size, color) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.beginPath !== 'function') return c;
  const s = size / 28;

  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';

  ctx.beginPath();
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(7.4 * s, 21.2 * s, 3.6 * s, 2.5 * s, -0.34, 0, Math.PI * 2);
  } else if (typeof ctx.arc === 'function') {
    ctx.arc(7.4 * s, 21.2 * s, 3.0 * s, 0, Math.PI * 2);
  }
  ctx.fill();

  ctx.beginPath();
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(19.4 * s, 18.6 * s, 3.6 * s, 2.5 * s, -0.34, 0, Math.PI * 2);
  } else if (typeof ctx.arc === 'function') {
    ctx.arc(19.4 * s, 18.6 * s, 3.0 * s, 0, Math.PI * 2);
  }
  ctx.fill();

  if (typeof ctx.stroke === 'function') {
    ctx.lineWidth = Math.max(1.35, 1.8 * s);
    ctx.beginPath();
    ctx.moveTo(10.4 * s, 20.4 * s);
    ctx.lineTo(10.4 * s, 7.6 * s);
    ctx.moveTo(22.4 * s, 17.8 * s);
    ctx.lineTo(22.4 * s, 5.0 * s);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.moveTo(9.6 * s, 7.4 * s);
  ctx.lineTo(23.2 * s, 4.6 * s);
  ctx.lineTo(23.2 * s, 7.5 * s);
  ctx.lineTo(9.6 * s, 10.3 * s);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(10.0 * s, 11.4 * s);
  ctx.lineTo(22.8 * s, 8.8 * s);
  ctx.lineTo(22.8 * s, 10.5 * s);
  ctx.lineTo(10.0 * s, 13.1 * s);
  ctx.closePath();
  ctx.fill();

  return c;
}

function bakeDewdropSprite(size, rimColor, fillColor) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.beginPath !== 'function') return c;
  const half = size * 0.5;
  const r = size * 0.36;

  if (typeof ctx.createRadialGradient === 'function') {
    const aura = ctx.createRadialGradient(half, half, r * 0.45, half, half, size * 0.49);
    aura.addColorStop(0, hexToRgba(fillColor, 0.32));
    aura.addColorStop(0.62, hexToRgba(rimColor, 0.14));
    aura.addColorStop(1, hexToRgba(rimColor, 0));
    ctx.fillStyle = aura;
    ctx.fillRect(0, 0, size, size);

    const bodyGrad = ctx.createRadialGradient(
      half - r * 0.28,
      half - r * 0.28,
      r * 0.08,
      half,
      half,
      r
    );
    bodyGrad.addColorStop(0, 'rgba(255, 255, 255, 0.90)');
    bodyGrad.addColorStop(0.36, hexToRgba(fillColor, 0.44));
    bodyGrad.addColorStop(0.76, hexToRgba(rimColor, 0.34));
    bodyGrad.addColorStop(1, hexToRgba(rimColor, 0.64));
    ctx.fillStyle = bodyGrad;
  } else {
    ctx.fillStyle = hexToRgba(fillColor, 0.55);
  }

  if (typeof ctx.arc === 'function') {
    ctx.beginPath();
    ctx.arc(half, half, r, 0, Math.PI * 2);
    ctx.fill();

    if (typeof ctx.stroke === 'function') {
      ctx.strokeStyle = hexToRgba(rimColor, 0.9);
      ctx.lineWidth = Math.max(1.1, size * 0.052);
      ctx.beginPath();
      ctx.arc(half, half, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.lineWidth = Math.max(0.85, size * 0.044);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(half, half, r * 0.74, 0.22, 1.38);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(half - r * 0.34, half - r * 0.34, r * 0.24, r * 0.17, -0.55, 0, Math.PI * 2);
    } else {
      ctx.arc(half - r * 0.34, half - r * 0.34, r * 0.2, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.beginPath();
    ctx.arc(half - r * 0.04, half - r * 0.52, r * 0.09, 0, Math.PI * 2);
    ctx.fill();
  }

  return c;
}

function bakeDandelionSprite(size, fluffColor, stemColor) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.beginPath !== 'function') return c;
  const s = size / 32;
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const hubX = 16.0 * s;
  const hubY = 12.6 * s;

  if (typeof ctx.createRadialGradient === 'function') {
    const glow = ctx.createRadialGradient(hubX, 9.6 * s, 0.8 * s, hubX, 10.4 * s, 11.8 * s);
    glow.addColorStop(0, 'rgba(255, 248, 224, 0.78)');
    glow.addColorStop(0.45, hexToRgba(fluffColor, 0.48));
    glow.addColorStop(0.82, hexToRgba(fluffColor, 0.14));
    glow.addColorStop(1, hexToRgba(fluffColor, 0));
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, size, size * 0.78);
  }

  const rayAngles = [-2.68, -2.3, -1.94, -1.57, -1.2, -0.84, -0.46];
  const rayLens = [9.2, 10.4, 11.0, 11.2, 11.0, 10.4, 9.2];

  if (typeof ctx.stroke === 'function') {
    ctx.lineCap = 'round';
    ctx.strokeStyle = hexToRgba(stemColor, 0.42);
    ctx.lineWidth = Math.max(0.95, 1.15 * s);
    for (let i = 0; i < rayAngles.length; i += 1) {
      const ang = rayAngles[i];
      const len = rayLens[i] * s;
      const tipX = hubX + Math.cos(ang) * len;
      const tipY = hubY + Math.sin(ang) * len;
      const ctrlX = hubX + Math.cos(ang) * (len * 0.56);
      const ctrlY = hubY + Math.sin(ang) * (len * 0.44) - 1.1 * s;
      ctx.beginPath();
      ctx.moveTo(hubX, hubY);
      if (hasQuad) ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
      else ctx.lineTo(tipX, tipY);
      ctx.stroke();
    }

    ctx.strokeStyle = hexToRgba(fluffColor, 0.96);
    ctx.lineWidth = Math.max(0.7, 0.82 * s);
    for (let i = 0; i < rayAngles.length; i += 1) {
      const ang = rayAngles[i];
      const len = rayLens[i] * s;
      const tipX = hubX + Math.cos(ang) * len;
      const tipY = hubY + Math.sin(ang) * len;
      const ctrlX = hubX + Math.cos(ang) * (len * 0.56);
      const ctrlY = hubY + Math.sin(ang) * (len * 0.44) - 1.1 * s;
      ctx.beginPath();
      ctx.moveTo(hubX, hubY);
      if (hasQuad) ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
      else ctx.lineTo(tipX, tipY);
      ctx.stroke();

      if (typeof ctx.arc === 'function') {
        ctx.fillStyle = 'rgba(255, 250, 232, 0.90)';
        ctx.beginPath();
        ctx.arc(tipX, tipY, 0.85 * s, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.strokeStyle = hexToRgba(stemColor, 0.94);
    ctx.lineWidth = Math.max(0.9, 1.05 * s);
    ctx.beginPath();
    ctx.moveTo(hubX, hubY);
    if (hasQuad) ctx.quadraticCurveTo(15.3 * s, 17.2 * s, 16.0 * s, 21.8 * s);
    else ctx.lineTo(16.0 * s, 21.8 * s);
    ctx.stroke();
  }

  if (typeof ctx.arc === 'function') {
    ctx.fillStyle = hexToRgba(fluffColor, 0.95);
    ctx.beginPath();
    ctx.arc(hubX, hubY, 1.25 * s, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = hexToRgba(stemColor, 0.96);
  ctx.beginPath();
  ctx.moveTo(16.0 * s, 21.0 * s);
  if (hasQuad) {
    ctx.quadraticCurveTo(17.9 * s, 24.4 * s, 16.0 * s, 28.8 * s);
    ctx.quadraticCurveTo(14.1 * s, 24.4 * s, 16.0 * s, 21.0 * s);
  } else {
    ctx.lineTo(17.4 * s, 24.6 * s);
    ctx.lineTo(16.0 * s, 28.8 * s);
    ctx.lineTo(14.6 * s, 24.6 * s);
  }
  ctx.closePath();
  ctx.fill();

  if (typeof ctx.stroke === 'function') {
    ctx.strokeStyle = hexToRgba(fluffColor, 0.82);
    ctx.lineWidth = Math.max(0.6, 0.65 * s);
    ctx.beginPath();
    ctx.moveTo(16.5 * s, 22.0 * s);
    ctx.lineTo(16.4 * s, 26.8 * s);
    ctx.stroke();
  }

  return c;
}

function bakeBokehOrbSprite(size, coreColor, rimColor) {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.createRadialGradient !== 'function') return c;
  const half = size * 0.5;
  const r = half * 0.92;

  const grad = ctx.createRadialGradient(half, half, 0, half, half, r);
  grad.addColorStop(0, hexToRgba(coreColor, 0.42));
  grad.addColorStop(0.56, hexToRgba(coreColor, 0.3));
  grad.addColorStop(0.79, hexToRgba(rimColor, 0.54));
  grad.addColorStop(0.89, hexToRgba(rimColor, 0.22));
  grad.addColorStop(1, hexToRgba(rimColor, 0));
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  if (typeof ctx.arc === 'function' && typeof ctx.stroke === 'function') {
    ctx.strokeStyle = hexToRgba(rimColor, 0.34);
    ctx.lineWidth = Math.max(1.0, size * 0.026);
    ctx.beginPath();
    ctx.arc(half, half, r * 0.79, 0, Math.PI * 2);
    ctx.stroke();
  }

  return c;
}

function bakeMeteorSprite(width, height, headColor, tailColor) {
  const c = createOffscreenCanvas(width, height);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.createLinearGradient !== 'function') return c;
  const cy = height * 0.5;
  const headX = width - height * 0.55;

  const tailGrad = ctx.createLinearGradient(2, cy, headX + 2, cy);
  tailGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
  tailGrad.addColorStop(0.42, tailColor);
  tailGrad.addColorStop(0.88, headColor);
  tailGrad.addColorStop(1, 'rgba(255, 255, 255, 1)');
  ctx.fillStyle = tailGrad;
  ctx.beginPath();
  ctx.moveTo(2, cy);
  ctx.lineTo(headX, cy - Math.max(1.2, height * 0.14));
  ctx.lineTo(headX + 2.2, cy);
  ctx.lineTo(headX, cy + Math.max(1.2, height * 0.14));
  ctx.closePath();
  ctx.fill();

  if (typeof ctx.createRadialGradient === 'function') {
    const r = height * 0.48;
    const headGrad = ctx.createRadialGradient(headX, cy, 0, headX, cy, r);
    headGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
    headGrad.addColorStop(0.38, headColor);
    headGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = headGrad;
    ctx.fillRect(headX - r, cy - r, r * 2, r * 2);
  }

  return c;
}

function bakeSnowCrystalSprite(size, strokeColor = 'rgba(244, 251, 255, 0.96)') {
  const c = createOffscreenCanvas(size, size);
  if (!c) return null;
  const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
  if (!ctx || typeof ctx.beginPath !== 'function') return c;
  const half = size * 0.5;
  const r = size * 0.42;

  if (typeof ctx.createRadialGradient === 'function') {
    const sheen = ctx.createRadialGradient(half, half, 0, half, half, r * 0.72);
    sheen.addColorStop(0, 'rgba(255, 255, 255, 0.45)');
    sheen.addColorStop(0.55, 'rgba(220, 240, 255, 0.14)');
    sheen.addColorStop(1, 'rgba(220, 240, 255, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, size, size);
  }

  if (typeof ctx.stroke === 'function') {
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = Math.max(0.85, size * 0.048);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let k = 0; k < 6; k += 1) {
      const a = (k * Math.PI) / 3;
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      ctx.moveTo(half, half);
      ctx.lineTo(half + cos * r, half + sin * r);

      const bx = half + cos * r * 0.58;
      const by = half + sin * r * 0.58;
      const twig = r * 0.3;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(a - 0.68) * twig, by + Math.sin(a - 0.68) * twig);
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(a + 0.68) * twig, by + Math.sin(a + 0.68) * twig);
    }
    ctx.stroke();
  }

  return c;
}

function buildPhaseSpriteAtlas(phase) {
  const key = VALID_PHASES.has(phase) ? phase : 'noon';

  if (key === 'dawn') {
    return [
      null,
      null,
      bakePineNeedleSprite(24, 'rgba(75, 126, 138, 0.96)', 'rgba(176, 214, 222, 0.88)'),
      bakeLeafSprite(24, 'rgba(75, 126, 138, 0.95)', 'rgba(218, 238, 236, 0.92)', 'rgba(121, 168, 154, 0.94)'),
      bakeLeafSprite(24, 'rgba(196, 134, 88, 0.94)', 'rgba(252, 232, 212, 0.90)', 'rgba(214, 159, 116, 0.94)'),
      bakeNoteSprite(20, 'rgba(71, 115, 130, 0.96)'),
      bakeNoteSprite(20, 'rgba(197, 130, 82, 0.95)'),
      bakeBeamedNoteSprite(28, 'rgba(71, 115, 130, 0.96)'),
      bakeBeamedNoteSprite(28, 'rgba(197, 130, 82, 0.95)'),
      bakeStarCrossSprite(
        24,
        [
          [0, 'rgba(255, 252, 240, 1)'],
          [0.24, 'rgba(245, 184, 118, 0.84)'],
          [0.58, 'rgba(232, 160, 88, 0.28)'],
          [1, 'rgba(232, 160, 88, 0)'],
        ],
        'rgba(228, 156, 82, 0.76)',
        'rgba(255, 244, 222, 0.98)'
      ),
      bakeStarCrossSprite(
        24,
        [
          [0, 'rgba(248, 254, 255, 1)'],
          [0.24, 'rgba(110, 166, 186, 0.82)'],
          [0.58, 'rgba(84, 146, 168, 0.26)'],
          [1, 'rgba(84, 146, 168, 0)'],
        ],
        'rgba(82, 142, 164, 0.76)',
        'rgba(240, 252, 255, 0.98)'
      ),
      bakeDewdropSprite(28, '#5d93a3', '#d6eef2'),
      bakeDewdropSprite(28, '#e6a97a', '#fae5d2'),
      null,
      null,
      null,
      ...bakeFxSprites('dawn'),
    ];
  }

  if (key === 'noon') {
    return [
      bakeRadialSprite(18, [
        [0, 'rgba(255, 244, 196, 0.98)'],
        [0.28, 'rgba(216, 182, 72, 0.88)'],
        [0.66, 'rgba(188, 158, 56, 0.28)'],
        [1, 'rgba(188, 158, 56, 0)'],
      ]),
      bakeRadialSprite(18, [
        [0, 'rgba(248, 252, 224, 0.96)'],
        [0.3, 'rgba(162, 190, 82, 0.84)'],
        [0.68, 'rgba(132, 164, 66, 0.24)'],
        [1, 'rgba(132, 164, 66, 0)'],
      ]),
      bakePineNeedleSprite(24, 'rgba(78, 120, 57, 0.96)', 'rgba(176, 208, 134, 0.88)'),
      bakeLeafSprite(24, 'rgba(78, 120, 57, 0.95)', 'rgba(212, 232, 174, 0.92)', 'rgba(115, 156, 82, 0.95)'),
      bakeLeafSprite(24, 'rgba(115, 156, 82, 0.95)', 'rgba(238, 246, 196, 0.92)', 'rgba(168, 190, 82, 0.95)'),
      bakeNoteSprite(20, 'rgba(77, 112, 56, 0.96)'),
      bakeNoteSprite(20, 'rgba(182, 152, 52, 0.95)'),
      bakeBeamedNoteSprite(28, 'rgba(77, 112, 56, 0.96)'),
      bakeBeamedNoteSprite(28, 'rgba(182, 152, 52, 0.95)'),
      bakeStarCrossSprite(
        24,
        [
          [0, 'rgba(255, 248, 212, 1)'],
          [0.24, 'rgba(216, 182, 72, 0.84)'],
          [0.58, 'rgba(196, 158, 48, 0.26)'],
          [1, 'rgba(196, 158, 48, 0)'],
        ],
        'rgba(194, 156, 46, 0.76)',
        'rgba(255, 244, 196, 0.98)'
      ),
      null,
      null,
      null,
      bakeBokehOrbSprite(48, '#f2d67c', '#e6bd50'),
      bakeBokehOrbSprite(48, '#cbe08e', '#9ec458'),
      null,
      ...bakeFxSprites('noon'),
    ];
  }

  if (key === 'sunset') {
    return [
      bakeRadialSprite(18, [
        [0, 'rgba(255, 246, 224, 0.98)'],
        [0.28, 'rgba(242, 168, 92, 0.88)'],
        [0.66, 'rgba(218, 128, 62, 0.28)'],
        [1, 'rgba(218, 128, 62, 0)'],
      ]),
      bakeRadialSprite(18, [
        [0, 'rgba(255, 240, 234, 0.96)'],
        [0.3, 'rgba(226, 143, 132, 0.86)'],
        [0.68, 'rgba(196, 108, 100, 0.26)'],
        [1, 'rgba(196, 108, 100, 0)'],
      ]),
      bakePineNeedleSprite(24, 'rgba(184, 94, 70, 0.96)', 'rgba(242, 194, 152, 0.88)'),
      bakeLeafSprite(24, 'rgba(184, 94, 70, 0.95)', 'rgba(252, 224, 184, 0.92)', 'rgba(214, 140, 62, 0.95)'),
      bakeLeafSprite(24, 'rgba(170, 88, 84, 0.94)', 'rgba(248, 212, 206, 0.90)', 'rgba(189, 112, 107, 0.94)'),
      bakeNoteSprite(20, 'rgba(156, 84, 62, 0.96)'),
      bakeNoteSprite(20, 'rgba(201, 129, 66, 0.95)'),
      bakeBeamedNoteSprite(28, 'rgba(156, 84, 62, 0.96)'),
      bakeBeamedNoteSprite(28, 'rgba(201, 129, 66, 0.95)'),
      bakeStarCrossSprite(
        24,
        [
          [0, 'rgba(255, 248, 228, 1)'],
          [0.24, 'rgba(242, 168, 92, 0.86)'],
          [0.58, 'rgba(218, 132, 58, 0.28)'],
          [1, 'rgba(218, 132, 58, 0)'],
        ],
        'rgba(216, 130, 56, 0.78)',
        'rgba(255, 242, 214, 0.98)'
      ),
      null,
      null,
      null,
      bakeBokehOrbSprite(48, '#f2a85c', '#e08942'),
      bakeBokehOrbSprite(48, '#e28f84', '#c96c64'),
      bakeDandelionSprite(32, '#f7c982', '#a85842'),
      ...bakeFxSprites('sunset'),
    ];
  }

  // night: 3-tint stars + dual-hue far/near fireflies + moonlit pine needles + 96x12 meteor + radio notes + FX
  return [
    bakeRadialSprite(20, [
      [0, 'rgba(255, 255, 255, 1)'],
      [0.18, 'rgba(238, 245, 255, 0.96)'],
      [0.36, 'rgba(186, 218, 250, 0.24)'],
      [0.64, 'rgba(160, 202, 244, 0.05)'],
      [1, 'rgba(160, 202, 244, 0)'],
    ]),
    bakeRadialSprite(20, [
      [0, 'rgba(255, 253, 244, 1)'],
      [0.18, 'rgba(255, 241, 212, 0.96)'],
      [0.38, 'rgba(252, 222, 160, 0.22)'],
      [0.66, 'rgba(246, 208, 140, 0.05)'],
      [1, 'rgba(246, 208, 140, 0)'],
    ]),
    bakeRadialSprite(20, [
      [0, 'rgba(248, 252, 255, 1)'],
      [0.18, 'rgba(214, 230, 255, 0.95)'],
      [0.38, 'rgba(168, 198, 248, 0.24)'],
      [0.66, 'rgba(146, 182, 238, 0.05)'],
      [1, 'rgba(146, 182, 238, 0)'],
    ]),
    bakeStarCrossSprite(
      28,
      [
        [0, 'rgba(255, 255, 255, 1)'],
        [0.18, 'rgba(238, 245, 255, 0.90)'],
        [0.4, 'rgba(186, 218, 250, 0.22)'],
        [0.7, 'rgba(160, 202, 244, 0.05)'],
        [1, 'rgba(160, 202, 244, 0)'],
      ],
      'rgba(186, 218, 250, 0.30)',
      'rgba(238, 245, 255, 0.95)'
    ),
    bakeStarCrossSprite(
      28,
      [
        [0, 'rgba(255, 253, 246, 1)'],
        [0.18, 'rgba(255, 241, 212, 0.90)'],
        [0.4, 'rgba(252, 222, 160, 0.20)'],
        [0.7, 'rgba(246, 208, 140, 0.05)'],
        [1, 'rgba(246, 208, 140, 0)'],
      ],
      'rgba(252, 222, 160, 0.28)',
      'rgba(255, 241, 212, 0.95)'
    ),
    bakeStarCrossSprite(
      28,
      [
        [0, 'rgba(248, 252, 255, 1)'],
        [0.18, 'rgba(214, 230, 255, 0.90)'],
        [0.4, 'rgba(168, 198, 248, 0.22)'],
        [0.7, 'rgba(146, 182, 238, 0.05)'],
        [1, 'rgba(146, 182, 238, 0)'],
      ],
      'rgba(168, 198, 248, 0.30)',
      'rgba(214, 230, 255, 0.95)'
    ),
    bakeRadialSprite(28, [
      [0, 'rgba(255, 252, 234, 1)'],
      [0.15, 'rgba(255, 229, 156, 0.96)'],
      [0.36, 'rgba(248, 200, 102, 0.40)'],
      [0.66, 'rgba(232, 176, 78, 0.12)'],
      [1, 'rgba(232, 176, 78, 0)'],
    ]),
    bakeRadialSprite(20, [
      [0, 'rgba(255, 246, 206, 0.96)'],
      [0.2, 'rgba(255, 229, 156, 0.84)'],
      [0.46, 'rgba(248, 200, 102, 0.34)'],
      [0.74, 'rgba(232, 176, 78, 0.08)'],
      [1, 'rgba(232, 176, 78, 0)'],
    ]),
    bakeRadialSprite(28, [
      [0, 'rgba(242, 255, 234, 1)'],
      [0.16, 'rgba(196, 238, 178, 0.95)'],
      [0.38, 'rgba(144, 216, 146, 0.34)'],
      [0.66, 'rgba(112, 194, 128, 0.10)'],
      [1, 'rgba(112, 194, 128, 0)'],
    ]),
    bakeRadialSprite(20, [
      [0, 'rgba(232, 254, 220, 0.95)'],
      [0.22, 'rgba(196, 238, 178, 0.82)'],
      [0.48, 'rgba(144, 216, 146, 0.28)'],
      [0.76, 'rgba(112, 194, 128, 0.07)'],
      [1, 'rgba(112, 194, 128, 0)'],
    ]),
    bakePineNeedleSprite(24, 'rgba(146, 174, 202, 0.84)', 'rgba(216, 232, 248, 0.78)'),
    bakeMeteorSprite(96, 12, 'rgba(238, 245, 255, 0.94)', 'rgba(176, 210, 246, 0.38)'),
    bakeNoteSprite(20, 'rgba(244, 212, 130, 0.96)'),
    bakeNoteSprite(20, 'rgba(192, 232, 172, 0.95)'),
    bakeBeamedNoteSprite(28, 'rgba(244, 212, 130, 0.96)'),
    bakeBeamedNoteSprite(28, 'rgba(192, 232, 172, 0.95)'),
    ...bakeFxSprites('night'),
  ];
}

export class LightingEngine {
  constructor() {
    this._initialized = false;
    this._destroyed = false;

    this._timeMode = 'auto';
    this._period = resolveTimePeriod();
    this._lastDispatchedPeriod = null;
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
    this._fxCanvasEl = null;
    this._wallpaperStageEl = null;
    this._ctx = null;
    this._fxCtx = null;
    this._width = 0;
    this._height = 0;

    this._rafId = null;
    this._lastTs = 0;
    this._elapsed = 0;
    this._particleMode = 'none';
    this._seededPeriod = null;
    this._particles = [];

    // Periodic daylight flurries, night shooting stars & rain splash ripples
    this._flurry = null;
    this._nextFlurryIn = 0;
    this._lastFlurrySide = 'right';
    this._shootingStars = [];
    this._nextShootingStarIn = 3.0;
    this._rainRipples = [];
    this._rainSplashes = [];
    this._rainBuckets = [[], [], []];

    // Interactive FX pools (all rendered inside the single RAF loop)
    this._trailParticles = [];
    this._burstParticles = [];
    this._clickRipples = [];
    this._celebrateRipples = [];
    this._musicNotes = [];

    // Pointer wind field & cursor trail throttle
    this._ptrActive = false;
    this._ptrX = -9999;
    this._ptrY = -9999;
    this._ptrVx = 0;
    this._ptrVy = 0;
    this._lastPtrTs = 0;
    this._lastTrailTs = -1000;
    this._lastTrailX = -9999;
    this._lastTrailY = -9999;
    this._lastClickRippleTs = -1000;
    this._finePointer = false;
    this._pointerFlushHook = null;

    // Smooth damped wallpaper depth parallax state
    this._parallaxTargetX = 0;
    this._parallaxTargetY = 0;
    this._parallaxX = 0;
    this._parallaxY = 0;
    this._parallaxActive = false;
    this._lastWrittenPx = '';
    this._lastWrittenPy = '';

    // Playing radio floating notes state + throttled rect cache
    this._radioPlaying = false;
    this._musicNoteTimer = 0.3;
    this._vinylEl = null;
    this._vinylRect = null;
    this._vinylRectTs = 0;

    // Pre-baked procedural vector sprite atlas cache (<= 160KB VRAM, 0 per-frame gradients)
    this._spriteCache = new Map();
    this._weatherSprites = new Map();

    this._clockTimer = null;
    this._cleanups = [];
    this._boundTick = this._tick.bind(this);
  }

  setPointerFlushHook(fn) {
    this._pointerFlushHook = typeof fn === 'function' ? fn : null;
  }

  isCanvasLoopActive() {
    return Boolean(this._rafId);
  }

  init(opts = {}) {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    if (this._initialized && !opts.force) {
      this._applyDomLighting();
      this._emitPeriodChanged();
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
    this._fxCanvasEl =
      opts.fxCanvasEl ||
      document.getElementById('lightingFxCanvas') ||
      null;
    this._wallpaperStageEl =
      opts.wallpaperStageEl ||
      document.getElementById('wallpaperStage') ||
      document.querySelector('.wallpaper-stage') ||
      null;

    this._finePointer = this._queryFinePointer();

    if (this._canvasEl) {
      this._ctx = this._canvasEl.getContext('2d');
    }
    if (this._fxCanvasEl) {
      this._fxCtx = this._fxCanvasEl.getContext('2d');
    }
    if (this._canvasEl || this._fxCanvasEl) {
      this._resizeCanvas();
    }

    const bootSkin = document.documentElement.dataset.skin;
    if (bootSkin === 'christmas' || bootSkin === 'midautumn') {
      this._yieldedToSkin = true;
      if (this._canvasEl) this._canvasEl.hidden = true;
      if (this._fxCanvasEl) this._fxCanvasEl.hidden = true;
    }

    if (document.querySelector('.w-mini-radio.is-playing, .w-radio.is-playing')) {
      this._radioPlaying = true;
    }

    this._bindEvents();
    this._applyDomLighting();
    this._emitPeriodChanged();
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
        this._lastTrailX = -9999;
        this._lastTrailY = -9999;
        this._parallaxTargetX = 0;
        this._parallaxTargetY = 0;
        this._resetParallaxImmediate();
      }
    };
    window.addEventListener('xsl-edit-mode-changed', onEditModeChanged);
    this._cleanups.push(() => window.removeEventListener('xsl-edit-mode-changed', onEditModeChanged));

    // Radio playing state for floating procedural vector notes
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

    // Pointer wind field + silky feathered cursor trail + damped wallpaper depth parallax
    const onPointerMove = (e) => {
      if (document.documentElement.dataset.skin === 'christmas') return;
      if (!this._canRunInteractiveFx()) return;
      if (document.documentElement.classList.contains('motion-scrolling')) return;

      const x = e.clientX;
      const y = e.clientY;
      if (typeof x !== 'number' || typeof y !== 'number') return;

      const now = nowMs();
      const dtMs = this._lastPtrTs > 0 ? Math.max(4, Math.min(180, now - this._lastPtrTs)) : 16;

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

      // Silky feathered cursor trail (fine pointer only, 22ms/9px throttle, brisk midpoint fill)
      const isMouseOrFine = e.pointerType === 'mouse' || (e.pointerType !== 'touch' && this._finePointer);
      if (isMouseOrFine && now - this._lastTrailTs >= TRAIL_MIN_INTERVAL_MS) {
        const dx = x - this._lastTrailX;
        const dy = y - this._lastTrailY;
        const distSq = dx * dx + dy * dy;
        if (this._lastTrailX <= -9000 || distSq >= TRAIL_MIN_DIST_SQ) {
          const target = e.target;
          const overTyping = Boolean(
            target && typeof target.closest === 'function' && target.closest(TYPING_BLOCK_SELECTOR)
          );
          if (!overTyping) {
            const prevX = this._lastTrailX;
            const prevTs = this._lastTrailTs;
            this._lastTrailTs = now;
            this._lastTrailX = x;
            this._lastTrailY = y;

            // Brisk-move midpoint fill (>= 22px within 180ms) for silky continuous ribbon
            if (prevX > -9000 && now - prevTs < TRAIL_BRISK_MAX_MS && distSq >= TRAIL_BRISK_DIST_SQ) {
              const dist = Math.sqrt(distSq);
              const backRatio = Math.min(0.48, 22 / dist);
              const mx = x - dx * backRatio + randRange(-2.4, 2.4);
              const my = y - dy * backRatio + randRange(-2.4, 2.4);
              this._spawnTrailMote(mx, my, this._ptrVx, this._ptrVy);
            }

            this._spawnTrailMote(x + randRange(-2.4, 2.4), y + randRange(-2.4, 2.4), this._ptrVx, this._ptrVy);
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
      this._lastTrailX = -9999;
      this._lastTrailY = -9999;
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

    // Compact <= 21px feathered dew click ripple + 2-3 micro-dew droplets
    const onPointerDown = (e) => {
      if (document.documentElement.dataset.skin === 'christmas') return;
      if (!this._canRunInteractiveFx()) return;
      if (e.pointerType === 'touch') return;
      if (e.button != null && e.button !== 0) return;

      const target = e.target;
      if (target && typeof target.closest === 'function' && target.closest(CLICK_SKIP_SELECTOR)) {
        return;
      }

      const now = nowMs();
      if (now - this._lastClickRippleTs < CLICK_RIPPLE_COOLDOWN_MS) return;
      this._lastClickRippleTs = now;

      this._spawnClickDewRipple(e.clientX, e.clientY);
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

  _msUntilNextPhaseBoundary(now = new Date()) {
    const mins = now.getHours() * 60 + now.getMinutes();
    const secs = now.getSeconds();
    const ms = now.getMilliseconds();
    const boundaries = [330, 540, 990, 1170];
    let targetMins = null;
    for (let i = 0; i < boundaries.length; i += 1) {
      if (boundaries[i] > mins) {
        targetMins = boundaries[i];
        break;
      }
    }
    const deltaMins = targetMins !== null ? targetMins - mins : 1440 - mins + boundaries[0];
    return Math.max(1000, deltaMins * 60_000 - secs * 1000 - ms + 250);
  }

  _startClockTimer() {
    this._stopClockTimer();
    if (typeof setTimeout === 'undefined') return;
    const delay = this._msUntilNextPhaseBoundary(new Date());
    this._clockTimer = setTimeout(() => {
      this._clockTimer = null;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      this._refreshAutoPeriod();
      if (!this._destroyed) {
        this._startClockTimer();
      }
    }, delay);
  }

  _stopClockTimer() {
    if (this._clockTimer) {
      clearTimeout(this._clockTimer);
      this._clockTimer = null;
    }
  }

  _emitPeriodChanged(force = false) {
    const effectiveWeather = this._weatherCoupling ? this._weather : 'clear';
    if (!force && this._lastDispatchedPeriod === this._period) return;
    this._lastDispatchedPeriod = this._period;
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(
        new CustomEvent('xsl-lighting-period-changed', {
          detail: { period: this._period, weather: effectiveWeather },
        })
      );
    }
  }

  _refreshAutoPeriod() {
    if (this._timeMode !== 'auto') return;
    const next = resolveTimePeriod();
    if (next !== this._period) {
      this._period = next;
      this._applyDomLighting();
      this._emitPeriodChanged(true);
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

    const prevPeriod = this._period;
    this._period = this._timeMode === 'auto' ? resolveTimePeriod() : this._timeMode;
    this._wallpaperConfig = wallpaperConfig || this._wallpaperConfig || null;

    this._applyDomLighting();
    if (prevPeriod !== this._period || this._lastDispatchedPeriod !== this._period) {
      this._emitPeriodChanged(true);
    }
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
    const prevMode = this._timeMode;
    const prevPeriod = this._period;
    this._timeMode = valid;
    this._period = valid === 'auto' ? resolveTimePeriod() : valid;
    this._applyDomLighting();
    if (prevPeriod !== this._period || prevMode !== this._timeMode || this._lastDispatchedPeriod !== this._period) {
      this._emitPeriodChanged(true);
    }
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
      this._celebrateRipples.length +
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

    // CRITICAL Christmas light-surface protection:
    // NEVER set data-time="night", data-ambience-time="night", or color-scheme: dark under Christmas!
    if (activeSkin === 'christmas') {
      root.style.removeProperty('--light-angle');
      if (root.getAttribute('data-time') === 'night') root.removeAttribute('data-time');
      if (root.getAttribute('data-ambience-time') === 'night') root.removeAttribute('data-ambience-time');
      if (root.style.colorScheme === 'dark') root.style.colorScheme = 'light';
      const metaCs = document.querySelector('meta[name="color-scheme"]');
      if (metaCs && metaCs.content === 'dark') metaCs.content = 'light';
      root.removeAttribute('data-weather');
      return;
    }

    if (activeSkin === 'midautumn') {
      // Mid-Autumn skin owns its dark moonlit backdrop & color-scheme: dark; never overwrite it
      root.style.removeProperty('--light-angle');
      root.removeAttribute('data-weather');
      return;
    }

    root.style.setProperty('--light-angle', spec.angle);
    root.style.setProperty('--light-intensity', String(this._lightIntensity));

    // Default Botanical Conservatory Glass optical state
    // 「外夜内暖灯」: all 4 normal lighting phases use warm light-surface washi glass (`color-scheme: light`)
    root.setAttribute('data-time', this._period);
    root.setAttribute('data-ambience-time', this._period);
    root.setAttribute('data-weather', effectiveWeather);

    if (root.style.colorScheme === 'dark') {
      root.style.colorScheme = 'light';
    }
    const metaCs = document.querySelector('meta[name="color-scheme"]');
    if (metaCs && metaCs.content !== 'light') {
      metaCs.content = 'light';
    }
  }

  // --------------------------------------------------------------------------
  // Sprite Cache Helpers (<= 160KB VRAM LRU + On-Demand Weather Sprites)
  // --------------------------------------------------------------------------

  _getPhaseSprites(phase = this._period) {
    const key = VALID_PHASES.has(phase) ? phase : 'noon';
    if (this._spriteCache.has(key)) {
      const hit = this._spriteCache.get(key);
      // Refresh LRU position
      this._spriteCache.delete(key);
      this._spriteCache.set(key, hit);
      return hit;
    }

    if (this._spriteCache.size >= MAX_CACHED_PHASE_ATLASES) {
      const oldestKey = this._spriteCache.keys().next().value;
      if (oldestKey !== undefined) {
        this._spriteCache.delete(oldestKey);
      }
    }

    const atlas = buildPhaseSpriteAtlas(key);
    this._spriteCache.set(key, atlas);
    return atlas;
  }

  _getWeatherSprite(name) {
    if (this._weatherSprites.has(name)) {
      return this._weatherSprites.get(name);
    }

    let sprite = null;
    if (name === 'snow-crystal') {
      sprite = bakeSnowCrystalSprite(24, 'rgba(244, 251, 255, 0.96)');
    } else if (name === 'snow-bokeh') {
      sprite = bakeRadialSprite(24, [
        [0, 'rgba(255, 255, 255, 1)'],
        [0.44, 'rgba(248, 252, 255, 0.72)'],
        [0.78, 'rgba(232, 244, 255, 0.20)'],
        [1, 'rgba(232, 244, 255, 0)'],
      ]);
    } else if (name === 'rain-mist') {
      sprite = bakeRadialSprite(32, [
        [0, 'rgba(216, 234, 240, 0.95)'],
        [0.45, 'rgba(216, 234, 240, 0.45)'],
        [0.8, 'rgba(216, 234, 240, 0.10)'],
        [1, 'rgba(216, 234, 240, 0)'],
      ]);
    } else if (name === 'mist-bokeh-day') {
      sprite = bakeBokehOrbSprite(40, '#e6f0e4', '#c6dac4');
    } else if (name === 'mist-bokeh-night') {
      sprite = bakeBokehOrbSprite(40, '#c4d6ec', '#9cb4d2');
    } else if (name === 'mist-mote-day') {
      sprite = bakeRadialSprite(18, [
        [0, 'rgba(248, 252, 240, 0.96)'],
        [0.35, 'rgba(214, 232, 206, 0.76)'],
        [0.75, 'rgba(186, 210, 180, 0.18)'],
        [1, 'rgba(186, 210, 180, 0)'],
      ]);
    } else if (name === 'mist-mote-night') {
      sprite = bakeRadialSprite(18, [
        [0, 'rgba(238, 246, 255, 0.94)'],
        [0.35, 'rgba(188, 212, 238, 0.72)'],
        [0.75, 'rgba(156, 184, 216, 0.16)'],
        [1, 'rgba(156, 184, 216, 0)'],
      ]);
    } else if (name === 'mist-leaf') {
      sprite = bakeLeafSprite(24, 'rgba(112, 146, 86, 0.92)', 'rgba(222, 238, 198, 0.88)', 'rgba(154, 182, 118, 0.92)');
    } else if (name === 'mist-needle') {
      sprite = bakePineNeedleSprite(24, 'rgba(96, 134, 92, 0.92)', 'rgba(196, 222, 184, 0.84)');
    } else if (name === 'celebrate-leaf') {
      sprite = bakeLeafSprite(24, 'rgba(86, 136, 48, 0.96)', 'rgba(224, 242, 184, 0.92)', 'rgba(142, 185, 82, 0.95)');
    } else if (name === 'heart-glow') {
      sprite = bakeRadialSprite(24, [
        [0, 'rgba(255, 226, 234, 0.96)'],
        [0.36, 'rgba(244, 132, 156, 0.72)'],
        [0.74, 'rgba(244, 132, 156, 0.18)'],
        [1, 'rgba(244, 132, 156, 0)'],
      ]);
    }

    this._weatherSprites.set(name, sprite);
    return sprite;
  }

  _getFxSpriteIndices(phase = this._period) {
    if (phase === 'night') {
      return {
        dotA: NIGHT_SPRITE.FX_DOT_A,
        dotB: NIGHT_SPRITE.FX_DOT_B,
        cross: NIGHT_SPRITE.FX_CROSS,
        noteA: NIGHT_SPRITE.NOTE_A,
        noteB: NIGHT_SPRITE.NOTE_B,
        beamedA: NIGHT_SPRITE.BEAMED_NOTE_A,
        beamedB: NIGHT_SPRITE.BEAMED_NOTE_B,
      };
    }
    return {
      dotA: DAY_SPRITE.FX_DOT_A,
      dotB: DAY_SPRITE.FX_DOT_B,
      cross: DAY_SPRITE.FX_CROSS,
      noteA: DAY_SPRITE.NOTE_A,
      noteB: DAY_SPRITE.NOTE_B,
      beamedA: DAY_SPRITE.BEAMED_NOTE_A,
      beamedB: DAY_SPRITE.BEAMED_NOTE_B,
    };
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
      const ts = now ?? nowMs();
      if (this._getThrottledVinylRect(ts)) return true;
    }
    return false;
  }

  _ensureLoopForInteractive() {
    if (typeof document === 'undefined') return;
    if (document.documentElement.dataset.skin === 'christmas') return;
    if (this._isHardStopped() || !this._interactiveFx) return;
    if (document.documentElement.classList.contains('motion-scrolling')) return;

    if (this._canvasEl && !this._ctx) {
      this._ctx = this._canvasEl.getContext('2d');
    }
    if (this._fxCanvasEl && !this._fxCtx) {
      this._fxCtx = this._fxCanvasEl.getContext('2d');
    }
    if ((this._canvasEl || this._fxCanvasEl) && (this._width <= 0 || this._height <= 0)) {
      this._resizeCanvas();
    }

    const hasFxOrRadio = this._getFxCount() > 0 || this._radioPlaying;
    if (this._fxCanvasEl) {
      if (hasFxOrRadio) {
        this._fxCanvasEl.hidden = false;
      }
      if (this._canvasEl && this._particleMode !== 'none') {
        this._canvasEl.hidden = false;
      }
    } else if (this._canvasEl) {
      if (hasFxOrRadio || this._particleMode !== 'none') {
        this._canvasEl.hidden = false;
      }
    }

    if (!this._rafId && typeof requestAnimationFrame === 'function') {
      this._lastTs = nowMs();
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
      this._seededPeriod = null;
      this._particles = [];
      this._flurry = null;
      this._shootingStars = [];
      this._rainRipples = [];
      this._rainSplashes = [];

      // Clear & hide ambient canvas when a dedicated interactive FX canvas handles foreground FX
      if (this._fxCanvasEl) {
        if (this._ctx && this._width > 0 && this._height > 0) {
          this._ctx.clearRect(0, 0, this._width, this._height);
        }
        if (this._canvasEl) {
          this._canvasEl.hidden = true;
        }
      }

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
    if (this._fxCanvasEl && !this._fxCtx) {
      this._fxCtx = this._fxCanvasEl.getContext('2d');
    }

    this._canvasEl.hidden = false;
    if (this._fxCanvasEl && this._getFxCount() === 0 && !this._radioPlaying) {
      this._fxCanvasEl.hidden = true;
    }
    const needsReseed =
      this._particleMode !== desiredMode ||
      (desiredMode === 'mist-drift' && this._seededPeriod !== this._period) ||
      this._particles.length === 0;
    if (needsReseed) {
      this._particleMode = desiredMode;
      this._seededPeriod = this._period;
      this._resizeCanvas();
      this._seedParticles(desiredMode);
    }

    if (!this._rafId && !document.documentElement.classList.contains('motion-scrolling')) {
      this._lastTs = nowMs();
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
    if (this._fxCtx && this._width > 0 && this._height > 0) {
      this._fxCtx.clearRect(0, 0, this._width, this._height);
    }
    if (this._fxCanvasEl) {
      this._fxCanvasEl.hidden = true;
    }
  }

  _clearInteractiveFx() {
    this._trailParticles = [];
    this._burstParticles = [];
    this._clickRipples = [];
    this._celebrateRipples = [];
    this._musicNotes = [];
    this._ptrActive = false;
    this._ptrVx = 0;
    this._ptrVy = 0;
    this._lastTrailX = -9999;
    this._lastTrailY = -9999;
  }

  _stopCanvas() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._particleMode = 'none';
    this._seededPeriod = null;
    this._particles = [];
    this._flurry = null;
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
    if (this._fxCtx && this._width > 0 && this._height > 0) {
      this._fxCtx.clearRect(0, 0, this._width, this._height);
    }
    if (this._fxCanvasEl) {
      this._fxCanvasEl.hidden = true;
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
    this._parallaxActive = false;
    const stage = this._getWallpaperStageEl();
    if (stage) {
      stage.classList?.remove('is-parallax-active');
      stage.style.setProperty('--parallax-x', '0px');
      stage.style.setProperty('--parallax-y', '0px');
    }
    this._lastWrittenPx = '0px';
    this._lastWrittenPy = '0px';
  }

  _resizeCanvas() {
    if ((!this._canvasEl && !this._fxCanvasEl) || typeof window === 'undefined') return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const nextW = window.innerWidth || 1280;
    const nextH = window.innerHeight || 720;
    const prevW = this._width || nextW;
    const prevH = this._height || nextH;

    this._width = nextW;
    this._height = nextH;

    const pixelW = Math.round(nextW * dpr);
    const pixelH = Math.round(nextH * dpr);

    if (this._canvasEl) {
      this._canvasEl.width = pixelW;
      this._canvasEl.height = pixelH;
      this._canvasEl.style.width = `${nextW}px`;
      this._canvasEl.style.height = `${nextH}px`;
      if (this._ctx && typeof this._ctx.setTransform === 'function') {
        this._ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    if (this._fxCanvasEl) {
      this._fxCanvasEl.width = pixelW;
      this._fxCanvasEl.height = pixelH;
      this._fxCanvasEl.style.width = `${nextW}px`;
      this._fxCanvasEl.style.height = `${nextH}px`;
      if (this._fxCtx && typeof this._fxCtx.setTransform === 'function') {
        this._fxCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    if (prevW > 0 && prevH > 0 && (prevW !== nextW || prevH !== nextH)) {
      const sx = nextW / prevW;
      const sy = nextH / prevH;
      for (let i = 0; i < this._particles.length; i += 1) {
        const p = this._particles[i];
        p.x *= sx;
        p.y *= sy;
        if (typeof p.baseX === 'number') p.baseX *= sx;
        if (typeof p.baseY === 'number') p.baseY *= sy;
        if (typeof p.minY === 'number') p.minY *= sy;
        if (typeof p.maxY === 'number') p.maxY *= sy;
        if (typeof p.splashY === 'number') p.splashY *= sy;
      }
      if (this._flurry) {
        for (let i = 0; i < this._flurry.length; i += 1) {
          this._flurry[i].x *= sx;
          this._flurry[i].y *= sy;
        }
      }
    }
  }

  // --------------------------------------------------------------------------
  // Ambient Seeding Across All 4 Clear + 3 Weather Modes (<= 58 draws/frame)
  // --------------------------------------------------------------------------

  _seedParticles(mode) {
    const w = this._width || 1280;
    const h = this._height || 720;
    this._particles = [];
    this._flurry = null;
    this._nextFlurryIn = 0;
    this._shootingStars = [];
    this._rainRipples = [];
    this._rainSplashes = [];

    if (mode === 'dawn-dew') {
      const cfg = CLEAR_MODE_CONFIG['dawn-dew'];
      this._getPhaseSprites('dawn');

      // 12 crystal dewdrops (#5d93a3 / #e6a97a) gliding along 122deg
      for (let i = 0; i < 12; i += 1) {
        const period = randRange(4.8, 8.2);
        this._particles.push({
          kind: 'dew',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: randRange(10, 17),
          spriteIdx: i % 2 === 0 ? DAY_SPRITE.DEW_A : DAY_SPRITE.DEW_B,
          speed: randRange(6.0, 12.5),
          swayAmp: 4.4,
          swayFreq: randRange(0.28, 0.56),
          swayPhase: Math.random() * Math.PI * 2,
          buoyFreq: randRange(0.42, 0.78),
          buoyPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.36,
          maxAlpha: randRange(0.56, 0.74),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.72,
        });
      }

      // 12 dual-depth celadon pine needles (5) & apricot/willow leaves (7) along 122deg
      for (let i = 0; i < 12; i += 1) {
        const isNeedle = i < 5;
        const isFar = i < 5;
        const speedBase = randRange(11.0, 21.0);
        this._particles.push({
          kind: isNeedle ? 'needle' : 'leaf',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: isFar ? randRange(12, 17) : randRange(17, 24),
          spriteIdx: isNeedle
            ? DAY_SPRITE.NEEDLE
            : (i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B),
          speed: isFar ? speedBase * 0.78 : speedBase,
          swayAmp: isFar ? 6.4 : 8.8,
          swayFreq: randRange(0.32, 0.62),
          swayPhase: Math.random() * Math.PI * 2,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.85, 0.85),
          spin: Math.random() * Math.PI * 2,
          spinSpeed: randRange(0.9, 1.65),
          alpha: isFar ? randRange(0.42, 0.58) : randRange(0.56, 0.78),
          windVx: 0,
          windVy: 0,
          windFactor: isFar ? 0.68 : 1.0,
        });
      }

      // 10 dual-hue 4-point morning glints (period >= 4.6s => <= 0.217Hz)
      for (let i = 0; i < 10; i += 1) {
        const period = randRange(4.6, 8.4);
        const minY = h * 0.04;
        const maxY = h * 0.68;
        const x = Math.random() * w;
        const y = randRange(minY, maxY);
        this._particles.push({
          kind: 'glint',
          x,
          y,
          baseX: x,
          minY,
          maxY,
          drawSize: randRange(12, 20),
          spriteIdx: i % 2 === 0 ? DAY_SPRITE.GLINT_A : DAY_SPRITE.GLINT_B,
          speed: randRange(0.6, 1.5),
          minAlpha: 0.28,
          maxAlpha: randRange(0.54, 0.76),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          swayFreq: randRange(0.16, 0.3),
          swayPhase: Math.random() * Math.PI * 2,
          swayAmp: randRange(2.4, 4.6),
          windVx: 0,
          windVy: 0,
          windFactor: 0.24,
        });
      }

      // 4 subtle procedural vector notes (♪ / ♫) rising softly
      for (let i = 0; i < 4; i += 1) {
        const isBeamed = i >= 2;
        const useAlt = i % 2 === 1;
        const x = randRange(w * 0.08, w * 0.92);
        this._particles.push({
          kind: 'ambient-note',
          x,
          y: randRange(h * 0.14, h * 0.88),
          baseX: x,
          drawSize: isBeamed ? randRange(16, 21) : randRange(13, 18),
          spriteIdx: isBeamed
            ? (useAlt ? DAY_SPRITE.BEAMED_NOTE_B : DAY_SPRITE.BEAMED_NOTE_A)
            : (useAlt ? DAY_SPRITE.NOTE_B : DAY_SPRITE.NOTE_A),
          speed: randRange(7.0, 12.0),
          swayAmp: randRange(7.5, 11.5),
          swayFreq: randRange(0.45, 0.82),
          swayPhase: Math.random() * Math.PI * 2,
          rockPhase: Math.random() * Math.PI * 2,
          alpha: randRange(0.28, 0.48),
          windVx: 0,
          windVy: 0,
          windFactor: 0.42,
        });
      }

      this._nextFlurryIn = randRange(cfg.flurry.initMinCooldown, cfg.flurry.initMaxCooldown);
      return;
    }

    if (mode === 'noon-botanical') {
      const cfg = CLEAR_MODE_CONFIG['noon-botanical'];
      this._getPhaseSprites('noon');

      // 10 soft Komorebi bokeh orbs (strictly capped <= 0.13 alpha at z:35 so zero card haze!)
      for (let i = 0; i < 10; i += 1) {
        const period = randRange(6.2, 10.5);
        this._particles.push({
          kind: 'bokeh',
          x: Math.random() * w,
          y: randRange(h * 0.04, h * 0.84),
          drawSize: randRange(26, 46),
          spriteIdx: i % 2 === 0 ? DAY_SPRITE.BOKEH_A : DAY_SPRITE.BOKEH_B,
          speed: randRange(2.4, 5.4),
          swayAmp: 4.5,
          swayFreq: randRange(0.16, 0.34),
          swayPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.055,
          maxAlpha: randRange(0.09, 0.125),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.16,
        });
      }

      // 12 sunlit pollen motes (period 4.8-8.0s)
      for (let i = 0; i < 12; i += 1) {
        const period = randRange(4.8, 8.0);
        this._particles.push({
          kind: 'mote',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: randRange(9.5, 17.5),
          spriteIdx: i % 2 === 0 ? DAY_SPRITE.MOTE_A : DAY_SPRITE.MOTE_B,
          speed: randRange(6.5, 13.0),
          swayAmp: 5.0,
          swayFreq: randRange(0.26, 0.54),
          swayPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.3,
          maxAlpha: randRange(0.48, 0.66),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.65,
        });
      }

      // 16 dual-depth willow-matcha leaves (10) & pine needles (6) drifting along 158deg
      for (let i = 0; i < 16; i += 1) {
        const isNeedle = i < 6;
        const isFar = i < 6;
        const speedBase = randRange(11.5, 22.5);
        this._particles.push({
          kind: isNeedle ? 'needle' : 'leaf',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: isFar ? randRange(12, 17) : randRange(17, 24),
          spriteIdx: isNeedle
            ? DAY_SPRITE.NEEDLE
            : (i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B),
          speed: isFar ? speedBase * 0.78 : speedBase,
          swayAmp: isFar ? 7.2 : 9.8,
          swayFreq: randRange(0.32, 0.62),
          swayPhase: Math.random() * Math.PI * 2,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.85, 0.85),
          spin: Math.random() * Math.PI * 2,
          spinSpeed: randRange(0.95, 1.7),
          alpha: isFar ? randRange(0.44, 0.6) : randRange(0.58, 0.78),
          windVx: 0,
          windVy: 0,
          windFactor: isFar ? 0.7 : 1.0,
        });
      }

      // 4 Komorebi 4-point glints (period >= 4.6s)
      for (let i = 0; i < 4; i += 1) {
        const period = randRange(4.6, 8.0);
        const minY = h * 0.04;
        const maxY = h * 0.62;
        const x = Math.random() * w;
        const y = randRange(minY, maxY);
        this._particles.push({
          kind: 'glint',
          x,
          y,
          baseX: x,
          minY,
          maxY,
          drawSize: randRange(12, 19),
          spriteIdx: DAY_SPRITE.GLINT_A,
          speed: randRange(0.6, 1.5),
          minAlpha: 0.3,
          maxAlpha: randRange(0.5, 0.66),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          swayFreq: randRange(0.16, 0.3),
          swayPhase: Math.random() * Math.PI * 2,
          swayAmp: randRange(2.4, 4.4),
          windVx: 0,
          windVy: 0,
          windFactor: 0.24,
        });
      }

      // 4 subtle procedural vector notes (♪ / ♫)
      for (let i = 0; i < 4; i += 1) {
        const isBeamed = i >= 2;
        const useAlt = i % 2 === 1;
        const x = randRange(w * 0.08, w * 0.92);
        this._particles.push({
          kind: 'ambient-note',
          x,
          y: randRange(h * 0.14, h * 0.88),
          baseX: x,
          drawSize: isBeamed ? randRange(16, 21) : randRange(13, 18),
          spriteIdx: isBeamed
            ? (useAlt ? DAY_SPRITE.BEAMED_NOTE_B : DAY_SPRITE.BEAMED_NOTE_A)
            : (useAlt ? DAY_SPRITE.NOTE_B : DAY_SPRITE.NOTE_A),
          speed: randRange(7.5, 12.5),
          swayAmp: randRange(8.0, 11.5),
          swayFreq: randRange(0.45, 0.82),
          swayPhase: Math.random() * Math.PI * 2,
          rockPhase: Math.random() * Math.PI * 2,
          alpha: randRange(0.28, 0.48),
          windVx: 0,
          windVy: 0,
          windFactor: 0.42,
        });
      }

      this._nextFlurryIn = randRange(cfg.flurry.initMinCooldown, cfg.flurry.initMaxCooldown);
      return;
    }

    if (mode === 'sunset-glow') {
      const cfg = CLEAR_MODE_CONFIG['sunset-glow'];
      this._getPhaseSprites('sunset');

      // 8 warm amber/rose bokeh orbs (strictly capped <= 0.13 alpha)
      for (let i = 0; i < 8; i += 1) {
        const period = randRange(6.0, 10.0);
        this._particles.push({
          kind: 'bokeh',
          x: Math.random() * w,
          y: randRange(h * 0.04, h * 0.84),
          drawSize: randRange(26, 46),
          spriteIdx: i % 2 === 0 ? DAY_SPRITE.BOKEH_A : DAY_SPRITE.BOKEH_B,
          speed: randRange(2.4, 5.5),
          swayAmp: 4.5,
          swayFreq: randRange(0.16, 0.34),
          swayPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.055,
          maxAlpha: randRange(0.09, 0.125),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.16,
        });
      }

      // 10 warm amber/rose glowing embers (period 4.6-7.8s)
      for (let i = 0; i < 10; i += 1) {
        const period = randRange(4.6, 7.8);
        this._particles.push({
          kind: 'mote',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: randRange(9.5, 17.5),
          spriteIdx: i % 2 === 0 ? DAY_SPRITE.MOTE_A : DAY_SPRITE.MOTE_B,
          speed: randRange(6.5, 13.0),
          swayAmp: 4.6,
          swayFreq: randRange(0.26, 0.52),
          swayPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.34,
          maxAlpha: randRange(0.54, 0.72),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.72,
        });
      }

      // 14 backlit golden-hour dandelion seeds gliding along 232deg
      for (let i = 0; i < 14; i += 1) {
        const isFar = i < 5;
        const speedBase = randRange(9.5, 17.0);
        this._particles.push({
          kind: 'dandelion',
          x: Math.random() * w,
          y: randRange(h * 0.04, h * 0.92),
          drawSize: isFar ? randRange(18, 23) : randRange(23, 31),
          spriteIdx: DAY_SPRITE.DANDELION,
          speed: isFar ? speedBase * 0.78 : speedBase,
          swayAmp: isFar ? 6.0 : 8.2,
          swayFreq: randRange(0.36, 0.68),
          swayPhase: Math.random() * Math.PI * 2,
          bobAmp: isFar ? randRange(3.2, 6.2) : randRange(4.5, 8.8),
          bobFreq: randRange(0.55, 0.95),
          bobPhase: Math.random() * Math.PI * 2,
          baseTilt: randRange(-0.42, -0.14),
          rockAmp: randRange(0.14, 0.28),
          rockFreq: randRange(0.7, 1.15),
          rockPhase: Math.random() * Math.PI * 2,
          alpha: isFar ? randRange(0.44, 0.6) : randRange(0.58, 0.82),
          windVx: 0,
          windVy: 0,
          windFactor: isFar ? 0.72 : 1.05,
        });
      }

      // 12 terracotta/maple leaves (8) & pine needles (4) along 232deg
      for (let i = 0; i < 12; i += 1) {
        const isNeedle = i < 4;
        const isFar = i < 5;
        const speedBase = randRange(10.5, 20.5);
        this._particles.push({
          kind: isNeedle ? 'needle' : 'leaf',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: isFar ? randRange(12, 17) : randRange(17, 24),
          spriteIdx: isNeedle
            ? DAY_SPRITE.NEEDLE
            : (i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B),
          speed: isFar ? speedBase * 0.78 : speedBase,
          swayAmp: isFar ? 6.6 : 9.0,
          swayFreq: randRange(0.32, 0.62),
          swayPhase: Math.random() * Math.PI * 2,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.85, 0.85),
          spin: Math.random() * Math.PI * 2,
          spinSpeed: randRange(0.9, 1.65),
          alpha: isFar ? randRange(0.44, 0.6) : randRange(0.58, 0.8),
          windVx: 0,
          windVy: 0,
          windFactor: isFar ? 0.7 : 1.0,
        });
      }

      // 3 golden-hour 4-point glints (period >= 4.6s)
      for (let i = 0; i < 3; i += 1) {
        const period = randRange(4.6, 7.8);
        const minY = h * 0.05;
        const maxY = h * 0.56;
        const x = randRange(w * 0.14, w * 0.94);
        const y = randRange(minY, maxY);
        this._particles.push({
          kind: 'glint',
          x,
          y,
          baseX: x,
          minY,
          maxY,
          drawSize: randRange(12, 19),
          spriteIdx: DAY_SPRITE.GLINT_A,
          speed: randRange(0.6, 1.4),
          minAlpha: 0.3,
          maxAlpha: randRange(0.48, 0.62),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          swayFreq: randRange(0.16, 0.3),
          swayPhase: Math.random() * Math.PI * 2,
          swayAmp: randRange(2.2, 4.2),
          windVx: 0,
          windVy: 0,
          windFactor: 0.24,
        });
      }

      this._nextFlurryIn = randRange(cfg.flurry.initMinCooldown, cfg.flurry.initMaxCooldown);
      return;
    }

    if (mode === 'night-fireflies') {
      const cfg = CLEAR_MODE_CONFIG['night-fireflies'];
      this._getPhaseSprites('night');

      // 30 crisp 3-tint twinkling stars (#eef5ff ice-silver, #fff1d4 champagne, #d6e6ff periwinkle)
      // 40% 4-point cross, 60% sharp dot; twinkle period strictly >= 4.6s (<= 0.217Hz)
      for (let i = 0; i < 30; i += 1) {
        const tintMod = i % 10;
        const tint = tintMod < 4 ? 0 : (tintMod < 7 ? 1 : 2);
        const isCross = (i % 5) === 0 || (i % 5) === 3;
        const radius = isCross ? randRange(1.75, 2.35) : randRange(1.1, 1.7);
        const spriteIdx = isCross
          ? (NIGHT_SPRITE.STAR_SILVER_CROSS + tint)
          : (NIGHT_SPRITE.STAR_SILVER_DOT + tint);
        const drawSize = radius * (isCross ? 7.2 : 4.6);
        const period = randRange(4.6, 9.0);
        const x = Math.random() * w;
        const y = i < 22 ? randRange(h * 0.02, h * 0.66) : randRange(h * 0.12, h * 0.88);
        this._particles.push({
          kind: 'star',
          x,
          y,
          baseX: x,
          drawSize,
          spriteIdx,
          speed: randRange(0.5, 1.5),
          minAlpha: 0.2,
          maxAlpha: isCross ? randRange(0.64, 0.82) : randRange(0.48, 0.72),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          swayFreq: randRange(0.14, 0.28),
          swayPhase: Math.random() * Math.PI * 2,
          swayAmp: randRange(1.6, 3.2),
          windVx: 0,
          windVy: 0,
          windFactor: 0.15,
        });
      }

      // 4 quiet moonlit silver-blue pine needles
      for (let i = 0; i < 4; i += 1) {
        this._particles.push({
          kind: 'needle',
          x: Math.random() * w,
          y: randRange(h * 0.05, h * 0.9),
          drawSize: randRange(14, 20),
          spriteIdx: NIGHT_SPRITE.NEEDLE,
          speed: randRange(7.0, 12.0),
          swayAmp: 4.5,
          swayFreq: randRange(0.24, 0.46),
          swayPhase: Math.random() * Math.PI * 2,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: randRange(-0.45, 0.45),
          spin: 0,
          spinSpeed: 0,
          alpha: randRange(0.2, 0.34),
          windVx: 0,
          windVy: 0,
          windFactor: 0.85,
        });
      }

      // 16 dual-hue fireflies: 10 lantern-gold (#ffe59c) + 6 celadon pine-jade (#c4eeb2)
      // Far (6, 4.6-7.4s) + Near (10, 4.0-6.8s => <= 0.250Hz WCAG 2.3.1 compliant)
      const jadeIndices = new Set([1, 4, 7, 10, 12, 15]);
      for (let i = 0; i < 16; i += 1) {
        const isNear = i >= 6;
        const isJade = jadeIndices.has(i);
        const radius = isNear ? randRange(3.2, 5.0) : randRange(2.0, 3.1);
        const period = isNear ? randRange(4.0, 6.8) : randRange(4.6, 7.4);
        let spriteIdx;
        if (isJade) {
          spriteIdx = isNear ? NIGHT_SPRITE.FIREFLY_JADE_NEAR : NIGHT_SPRITE.FIREFLY_JADE_FAR;
        } else {
          spriteIdx = isNear ? NIGHT_SPRITE.FIREFLY_GOLD_NEAR : NIGHT_SPRITE.FIREFLY_GOLD_FAR;
        }
        this._particles.push({
          kind: 'firefly',
          x: Math.random() * w,
          y: randRange(h * 0.1, h * 0.92),
          drawSize: radius * (isNear ? 7.0 : 6.4),
          spriteIdx,
          speed: isNear ? randRange(7.5, 11.5) : randRange(5.0, 7.8),
          minAlpha: isNear ? 0.14 : 0.12,
          maxAlpha: isNear ? randRange(0.66, 0.82) : randRange(0.48, 0.64),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          heading: randRange(-Math.PI, Math.PI),
          turnFreqA: randRange(0.16, 0.3),
          turnFreqB: randRange(0.07, 0.15),
          turnPhaseA: Math.random() * Math.PI * 2,
          turnPhaseB: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: isNear ? 0.95 : 0.6,
        });
      }

      this._nextShootingStarIn = randRange(cfg.meteor.initMinCooldown, cfg.meteor.initMaxCooldown);
      return;
    }

    if (mode === 'rain') {
      this._getWeatherSprite('rain-mist');
      // 6 subtle silver mist shimmer orbs (pre-baked sprite, 0 per-frame gradients)
      for (let i = 0; i < 6; i += 1) {
        const period = randRange(6.0, 9.5);
        this._particles.push({
          kind: 'weather-bokeh',
          spriteName: 'rain-mist',
          x: Math.random() * w,
          y: randRange(h * 0.45, h * 0.96),
          drawSize: randRange(72, 128),
          vx: randRange(-16, -6),
          vy: randRange(-2, 2),
          waveAmp: randRange(4, 10),
          swayFreq: randRange(0.24, 0.5),
          swayPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.032,
          maxAlpha: 0.075,
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.12,
        });
      }

      // 3-depth parallax raindrops (18 far + 18 mid + 14 near = 50, total <= 56)
      const depthSpecs = [
        { count: 18, layer: 0, len: [10, 16], vy: [310, 410], vx: [-42, -26], opacity: [0.09, 0.16], width: [0.65, 0.85], windFactor: 0.25 },
        { count: 18, layer: 1, len: [16, 25], vy: [470, 610], vx: [-68, -46], opacity: [0.16, 0.28], width: [0.9, 1.2], windFactor: 0.55 },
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
      this._getWeatherSprite('snow-bokeh');
      this._getWeatherSprite('snow-crystal');

      // 3-depth parallax soft-bokeh snowflakes (16 far + 14 mid + 8 near) using pre-baked snow-bokeh sprite
      const snowSpecs = [
        { count: 16, r: [1.6, 2.9], vx: [-8, 8], vy: [16, 28], windFactor: 0.3, freq: [0.7, 1.25], sway: [8, 16], alpha: [0.28, 0.48] },
        { count: 14, r: [3.2, 5.8], vx: [-12, 12], vy: [26, 44], windFactor: 0.65, freq: [0.85, 1.55], sway: [14, 24], alpha: [0.38, 0.65] },
        { count: 8, r: [6.5, 10.5], vx: [-16, 16], vy: [38, 58], windFactor: 1.0, freq: [0.75, 1.35], sway: [18, 30], alpha: [0.22, 0.42] },
      ];
      for (const sp of snowSpecs) {
        for (let i = 0; i < sp.count; i += 1) {
          const r = randRange(sp.r[0], sp.r[1]);
          this._particles.push({
            kind: 'snow-bokeh',
            x: Math.random() * w,
            y: Math.random() * h,
            drawSize: r * 2.9,
            vx: randRange(sp.vx[0], sp.vx[1]),
            vy: randRange(sp.vy[0], sp.vy[1]),
            windVx: 0,
            windVy: 0,
            windFactor: sp.windFactor,
            phase: Math.random() * Math.PI * 2,
            freq: randRange(sp.freq[0], sp.freq[1]),
            swayAmp: randRange(sp.sway[0], sp.sway[1]),
            opacity: randRange(sp.alpha[0], sp.alpha[1]),
          });
        }
      }

      // 8 crisp 6-point crystal star flakes using pre-baked snow-crystal sprite
      for (let i = 0; i < 8; i += 1) {
        this._particles.push({
          kind: 'snow-crystal',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: randRange(12, 20),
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
          opacity: randRange(0.48, 0.78),
        });
      }
      return;
    }

    if (mode === 'mist-drift') {
      const isNight = this._period === 'night';
      const bokehKey = isNight ? 'mist-bokeh-night' : 'mist-bokeh-day';
      const moteKey = isNight ? 'mist-mote-night' : 'mist-mote-day';
      this._getWeatherSprite(bokehKey);
      this._getWeatherSprite(moteKey);
      this._getWeatherSprite('mist-leaf');
      this._getWeatherSprite('mist-needle');

      // 10 dreamy slow-drifting soft mist-light bokeh orbs (<= 0.095 alpha)
      for (let i = 0; i < 10; i += 1) {
        const period = randRange(6.0, 10.0);
        this._particles.push({
          kind: 'weather-bokeh',
          spriteName: bokehKey,
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: randRange(44, 82),
          vx: randRange(3, 9),
          vy: randRange(-2.5, 2.5),
          waveAmp: randRange(5, 12),
          swayFreq: randRange(0.22, 0.48),
          swayPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.04,
          maxAlpha: 0.095,
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.16,
        });
      }

      // 16 gentle spore motes (period 4.8-8.2s)
      for (let i = 0; i < 16; i += 1) {
        const period = randRange(4.8, 8.2);
        this._particles.push({
          kind: 'weather-mote',
          spriteName: moteKey,
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: randRange(8, 15),
          vx: randRange(4, 12),
          vy: randRange(-5, 4),
          swayFreq: randRange(0.3, 0.65),
          swayPhase: Math.random() * Math.PI * 2,
          minAlpha: 0.24,
          maxAlpha: randRange(0.44, 0.62),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          windVx: 0,
          windVy: 0,
          windFactor: 0.62,
        });
      }

      // 10 floating pre-baked sage leaves (6) & pine needles (4)
      for (let i = 0; i < 10; i += 1) {
        const isNeedle = i < 4;
        this._particles.push({
          kind: 'weather-foliage',
          isLeaf: !isNeedle,
          spriteName: isNeedle ? 'mist-needle' : 'mist-leaf',
          x: Math.random() * w,
          y: Math.random() * h,
          drawSize: isNeedle ? randRange(15, 21) : randRange(14, 21),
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
          opacity: isNight ? randRange(0.3, 0.52) : randRange(0.44, 0.68),
        });
      }
    }
  }

  // --------------------------------------------------------------------------
  // Periodic Daylight Flurries & Night Shooting Star Spawners
  // --------------------------------------------------------------------------

  _spawnDaylightFlurry(mode, w, h) {
    const cfg = CLEAR_MODE_CONFIG[mode];
    if (!cfg || !cfg.flurry) return;
    const fSpec = cfg.flurry;
    const phase = cfg.phase;
    const count = fSpec.minCount + Math.floor(Math.random() * (fSpec.maxCount - fSpec.minCount + 1));

    // Bias sunset-dandelion-drift toward right open sky; alternate smoothly for dawn & noon
    let side;
    if (phase === 'sunset') {
      side = Math.random() < 0.78 ? 'right' : 'left';
    } else {
      side = this._lastFlurrySide === 'left' ? 'right' : 'left';
    }
    this._lastFlurrySide = side;

    const dirX = cfg.dirX;
    const dirY = phase === 'sunset' ? cfg.dirY * 0.72 : cfg.dirY;
    const norm = Math.hypot(dirX, dirY) || 1;
    const ux = dirX / norm;
    const uy = dirY / norm;
    const perpX = -uy;
    const perpY = ux;

    let anchorX;
    if (phase === 'sunset') {
      anchorX = side === 'right' ? randRange(w * 0.64, w * 0.98) : randRange(w * 0.34, w * 0.62);
    } else if (ux >= 0) {
      anchorX = side === 'right' ? randRange(w * 0.44, w * 0.72) : randRange(w * 0.04, w * 0.34);
    } else {
      anchorX = side === 'right' ? randRange(w * 0.62, w * 0.96) : randRange(w * 0.24, w * 0.56);
    }
    const anchorY = randRange(h * 0.06, h * 0.36);

    const baseDur = randRange(fSpec.minDur, fSpec.maxDur);
    const travelDist = randRange(220, 340);
    const baseSpeed = travelDist / baseDur;
    const ribbonPhase = Math.random() * Math.PI * 2;
    const mid = (count - 1) * 0.5;
    const items = [];

    for (let i = 0; i < count; i += 1) {
      const lateral = (i - mid) * randRange(14, 24) + randRange(-5, 5);
      const dur = baseDur * randRange(0.9, 1.12);
      const spd = baseSpeed * randRange(0.88, 1.14);
      let kind = 'leaf';
      let spriteIdx = DAY_SPRITE.LEAF_A;
      let drawSize = randRange(16, 22);
      let maxAlpha = randRange(0.66, 0.84);

      if (phase === 'dawn') {
        if (i % 3 === 0) {
          kind = 'glint';
          spriteIdx = i === 0 ? DAY_SPRITE.GLINT_A : DAY_SPRITE.GLINT_B;
          drawSize = randRange(14, 21);
          maxAlpha = randRange(0.7, 0.88);
        } else if (i % 3 === 1) {
          kind = 'dew';
          spriteIdx = i % 2 === 0 ? DAY_SPRITE.DEW_A : DAY_SPRITE.DEW_B;
          drawSize = randRange(13, 18);
          maxAlpha = randRange(0.64, 0.82);
        } else {
          kind = 'leaf';
          spriteIdx = i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B;
          drawSize = randRange(17, 23);
          maxAlpha = randRange(0.62, 0.8);
        }
      } else if (phase === 'noon') {
        if (i === count - 1 || i === 1) {
          kind = 'glint';
          spriteIdx = DAY_SPRITE.GLINT_A;
          drawSize = randRange(14, 20);
          maxAlpha = randRange(0.66, 0.84);
        } else if (i % 3 === 0) {
          kind = 'needle';
          spriteIdx = DAY_SPRITE.NEEDLE;
          drawSize = randRange(17, 23);
          maxAlpha = randRange(0.64, 0.8);
        } else {
          kind = 'leaf';
          spriteIdx = i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B;
          drawSize = randRange(17, 24);
          maxAlpha = randRange(0.64, 0.82);
        }
      } else {
        // sunset-dandelion-drift
        if (i % 2 === 0) {
          kind = 'dandelion';
          spriteIdx = DAY_SPRITE.DANDELION;
          drawSize = randRange(23, 31);
          maxAlpha = randRange(0.7, 0.86);
        } else {
          kind = i === 1 ? 'glint' : 'spark';
          spriteIdx = i === 1 ? DAY_SPRITE.GLINT_A : DAY_SPRITE.MOTE_A;
          drawSize = i === 1 ? randRange(15, 22) : randRange(12, 18);
          maxAlpha = randRange(0.66, 0.84);
        }
      }

      items.push({
        kind,
        spriteIdx,
        drawSize,
        x: anchorX + perpX * lateral - ux * (i * 11),
        y: anchorY + perpY * lateral - uy * (i * 11),
        vx: ux * spd,
        vy: uy * spd,
        perpX,
        perpY,
        waveAmp: randRange(12, 22),
        waveFreq: randRange(1.4, 2.2),
        wavePhase: ribbonPhase + i * 0.45,
        delay: i * randRange(0.11, 0.19),
        age: 0,
        dur,
        rot: kind === 'dandelion' ? randRange(-0.42, -0.16) : randRange(0, Math.PI * 2),
        rotSpeed: kind === 'dandelion' ? randRange(-0.22, 0.22) : randRange(-1.4, 1.4),
        spin: Math.random() * Math.PI * 2,
        spinSpeed: randRange(1.4, 2.4),
        maxAlpha,
      });
    }

    this._flurry = items;
  }

  _spawnShootingStar() {
    const mSpec = CLEAR_MODE_CONFIG['night-fireflies'].meteor;
    const w = this._width || 1280;
    const h = this._height || 720;
    const fromRight = Math.random() < 0.62;
    const deg = randRange(mSpec.minDeg, mSpec.maxDeg);
    const rad = (deg * Math.PI) / 180;
    const dur = randRange(mSpec.minDur, mSpec.maxDur);
    const length = randRange(mSpec.minLen, mSpec.maxLen);
    const dist = randRange(240, 420);

    const startX = fromRight ? randRange(w * 0.56, w * 0.96) : randRange(w * 0.06, w * 0.48);
    const startY = randRange(h * 0.04, h * 0.28);
    const angle = fromRight ? Math.PI - rad : rad;
    const speed = dist / dur;

    this._shootingStars.push({
      x: startX,
      y: startY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      angle,
      length,
      thickness: randRange(10, 13),
      life: 0,
      maxLife: dur,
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
  // Interactive FX Spawners (Silky Trail, <= 21px Dew Ripple, Celebrations, Radio Notes)
  // --------------------------------------------------------------------------

  _spawnTrailMote(x, y, ptrVx, ptrVy) {
    if (this._trailParticles.length >= MAX_TRAIL_POOL) {
      this._trailParticles.shift();
    }

    const fxTheme = FX_PHASE_STYLE[this._period] || FX_PHASE_STYLE.noon;
    const isCross = Math.random() < 0.24;
    const fxKind = isCross ? 'cross' : (Math.random() < 0.56 ? 'dotA' : 'dotB');
    // 76% feathered glow dots (6.8-11.2px) + 24% soft 4-point concave stars (6.5-8.8px)
    const drawSize = isCross ? randRange(6.5, 8.8) : randRange(3.4, 5.6) * 2;
    const alphaRange = isCross ? fxTheme.sparkleCrossAlpha : fxTheme.sparkleDotAlpha;
    const clampedVx = clamp(ptrVx || 0, -460, 460);
    const clampedVy = clamp(ptrVy || 0, -460, 460);
    const speed = Math.hypot(clampedVx, clampedVy);

    let perpVx;
    let perpVy;
    if (speed > 8) {
      const sign = Math.random() < 0.5 ? -1 : 1;
      const perpMag = randRange(3.5, 8.5) * sign;
      perpVx = (-clampedVy / speed) * perpMag;
      perpVy = (clampedVx / speed) * perpMag;
    } else {
      perpVx = randRange(-4.0, 4.0);
      perpVy = randRange(-3.0, 3.0);
    }

    this._trailParticles.push({
      x,
      y,
      vx: clampedVx * 0.1 + perpVx,
      vy: clampedVy * 0.1 + perpVy,
      driftX: randRange(-2.5, 2.5),
      driftY: -randRange(4.0, 8.0),
      damp: 2.2,
      fxKind,
      drawSize,
      life: 0,
      maxLife: randRange(480, 640) / 1000,
      maxAlpha: randRange(alphaRange[0], alphaRange[1]),
      isTrail: true,
    });
  }

  _spawnClickDewRipple(x, y) {
    if (this._clickRipples.length >= MAX_DEW_RIPPLE_POOL) {
      this._clickRipples.shift();
    }
    const fxTheme = FX_PHASE_STYLE[this._period] || FX_PHASE_STYLE.noon;
    this._clickRipples.push({
      x,
      y,
      age: 0,
      life: 0.43,
      innerDelay: 0.065,
      bloomLife: 0.26,
      outerColor: fxTheme.rippleOuter,
      innerColor: fxTheme.rippleInner,
      outerAlpha: fxTheme.outerAlpha,
      innerAlpha: fxTheme.innerAlpha,
      bloomAlpha: fxTheme.bloomAlpha,
    });

    // 2-3 close-range micro-dew droplets (1.3-2.2px radius => 2.6-4.4px drawSize) drifting 8-13px
    const burstCount = Math.random() < 0.55 ? 2 : 3;
    const baseAngle = Math.random() * Math.PI * 2;
    const moteAlphaRange = fxTheme.clickMoteAlpha;
    const damp = 3.4;
    for (let i = 0; i < burstCount; i += 1) {
      if (this._trailParticles.length >= MAX_TRAIL_POOL) {
        this._trailParticles.shift();
      }
      const ang = baseAngle + (Math.PI * 2 * i) / burstCount + randRange(-0.32, 0.32);
      const maxLife = randRange(340, 420) / 1000;
      const travel = randRange(8, 13);
      const dampIntegral = (1 - Math.exp(-damp * maxLife)) / damp;
      const spd = travel / dampIntegral;
      this._trailParticles.push({
        x: x + Math.cos(ang) * 1.5,
        y: y + Math.sin(ang) * 1.5,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        driftX: 0,
        driftY: -1.8,
        damp,
        fxKind: i % 2 === 0 ? 'dotA' : 'dotB',
        drawSize: randRange(1.3, 2.2) * 2,
        life: 0,
        maxLife,
        maxAlpha: randRange(moteAlphaRange[0], moteAlphaRange[1]),
        isTrail: false,
      });
    }
  }

  _pushCelebrateRipple(x, y, maxR, maxLife, rgb) {
    if (this._celebrateRipples.length >= MAX_CELEBRATE_RIPPLE_POOL) {
      this._celebrateRipples.shift();
    }
    this._celebrateRipples.push({
      x,
      y,
      maxR,
      life: 0,
      maxLife,
      rgb,
    });
  }

  _pushBurstParticle(p) {
    if (this._burstParticles.length >= MAX_BURST_POOL) {
      this._burstParticles.shift();
    }
    this._burstParticles.push(p);
  }

  triggerTodoCelebrate() {
    const w = this._width || (typeof window !== 'undefined' ? window.innerWidth : 1280) || 1280;
    const h = this._height || (typeof window !== 'undefined' ? window.innerHeight : 720) || 720;
    const cx = w * 0.5;
    const cy = h * 0.36;

    this._pushCelebrateRipple(cx, cy, 96, 0.95, '218, 244, 178');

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
        haloKind: isLeaf ? 'dotA' : 'dotB',
      });
    }

    this._ensureLoopForInteractive();
  }

  triggerFxBurst(x, y, kind = 'sparkle') {
    const normalized = kind === 'heart' || kind === 'leaf' ? kind : 'sparkle';

    if (normalized === 'heart') {
      this._pushCelebrateRipple(x, y, 52, 0.7, '244, 132, 156');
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
          haloKind: 'heart',
        });
      }
    } else if (normalized === 'leaf') {
      this._pushCelebrateRipple(x, y, 54, 0.72, '204, 234, 168');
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
          haloKind: 'dotA',
        });
      }
    } else {
      this._pushCelebrateRipple(x, y, 56, 0.72, '255, 236, 176');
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
          haloKind: 'dotB',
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

    const isDouble = Math.random() < 0.44;
    const useAlt = Math.random() >= 0.62;
    const startX = rect.left + rect.width * randRange(0.22, 0.78);
    const startY = rect.top + rect.height * randRange(-0.05, 0.14);

    this._musicNotes.push({
      isDouble,
      useAlt,
      originX: startX,
      x: startX,
      y: startY,
      vy: -randRange(28, 42),
      driftX: randRange(-6, 14),
      swayAmp: randRange(11, 22),
      swayFreq: randRange(2.0, 3.2),
      phase: Math.random() * Math.PI * 2,
      drawSize: isDouble ? randRange(18, 23) : randRange(14, 19),
      life: 0,
      maxLife: randRange(2.4, 3.2),
    });
  }

  // --------------------------------------------------------------------------
  // Lightweight Vector Primitives for Custom Event Celebrations Only
  // --------------------------------------------------------------------------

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
  // Physics Helpers: 140px Botanical Pointer Wind Field & Smooth Parallax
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

        const radialStrength = (18 + Math.min(ptrSpeed, 620) * 0.085) * influence;
        const ax = (dx / dist) * radialStrength + this._ptrVx * 0.24 * influence;
        const ay = (dy / dist) * radialStrength + this._ptrVy * 0.24 * influence;

        p.windVx = clamp(p.windVx + ax * dt * 5.2, -165, 165);
        p.windVy = clamp(p.windVy + ay * dt * 5.2, -165, 165);

        if (p.spin !== undefined && p.spinSpeed) {
          p.spin += influence * (0.8 + Math.min(ptrSpeed, 500) * 0.004) * dt;
        }
      }
    }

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

    const isMoving =
      Math.abs(targetX - this._parallaxX) > 0.04 ||
      Math.abs(targetY - this._parallaxY) > 0.04;

    if (!isMoving) {
      this._parallaxX = targetX;
      this._parallaxY = targetY;
    }

    const stage = this._getWallpaperStageEl();
    if (stage && stage.classList && isMoving !== this._parallaxActive) {
      this._parallaxActive = isMoving;
      stage.classList.toggle('is-parallax-active', isMoving);
    }

    this._writeParallax(this._parallaxX, this._parallaxY);
  }

  _wrapDirectionalDrifter(p, w, h, dirX, pad) {
    if (p.x > w + pad) {
      p.x = -pad * 0.6;
      p.y = randRange(-pad * 0.3, h * 0.92);
    } else if (p.x < -pad) {
      p.x = w + pad * 0.6;
      p.y = randRange(-pad * 0.3, h * 0.92);
    }
    if (p.y > h + pad) {
      p.y = -pad * 0.6;
      p.x = dirX >= 0 ? randRange(-pad * 0.4, w * 0.96) : randRange(w * 0.04, w + pad * 0.4);
    } else if (p.y < -pad) {
      p.y = h + pad * 0.6;
      p.x = Math.random() * w;
    }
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

    // Flush GridEngine pointer glow inside the exact same single RAF
    this._pointerFlushHook?.();

    // Decay pointer velocity smoothly when cursor stops moving
    const ptrDecay = Math.exp(-7.5 * dt);
    this._ptrVx *= ptrDecay;
    this._ptrVy *= ptrDecay;
    if (Math.abs(this._ptrVx) < 0.5) this._ptrVx = 0;
    if (Math.abs(this._ptrVy) < 0.5) this._ptrVy = 0;

    // Smooth damped wallpaper depth parallax
    this._updateWallpaperParallax(dt);

    // Emit floating procedural vector music notes while radio is playing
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
    const w = this._width || 1280;
    const h = this._height || 720;
    const intensityScale = clamp(0.42 + this._lightIntensity * 0.62, 0.35, 1.05);
    const hasSeparateFx = Boolean(this._fxCanvasEl && this._fxCtx);

    if (hasSeparateFx) {
      // Layer 1 (z:4 behind widgets): Ambient atmospheric particles on #lightingCanvas
      if (this._ctx && hasAmbient) {
        if (this._canvasEl && this._canvasEl.hidden) {
          this._canvasEl.hidden = false;
        }
        this._ctx.clearRect(0, 0, w, h);
        const windActive = interactiveActive && this._ptrActive;
        const ptrSpeed = windActive ? Math.hypot(this._ptrVx, this._ptrVy) : 0;
        this._renderAmbientParticles(this._ctx, w, h, dt, intensityScale, windActive, ptrSpeed);
        this._ctx.globalAlpha = 1;
      } else if (this._ctx && this._width > 0 && this._height > 0 && (!this._canvasEl || !this._canvasEl.hidden)) {
        this._ctx.clearRect(0, 0, this._width, this._height);
        if (this._canvasEl) {
          this._canvasEl.hidden = true;
        }
      }

      // Layer 2 (z:35 over widgets, below dock/topbar): Transient interactive FX on #lightingFxCanvas
      if (hasFx) {
        if (this._fxCanvasEl.hidden) {
          this._fxCanvasEl.hidden = false;
        }
        this._fxCtx.clearRect(0, 0, w, h);
        this._renderInteractiveFx(this._fxCtx, w, h, dt);
        this._fxCtx.globalAlpha = 1;
      } else if (this._width > 0 && this._height > 0 && !this._fxCanvasEl.hidden) {
        this._fxCtx.clearRect(0, 0, this._width, this._height);
        if (!this._radioPlaying) {
          this._fxCanvasEl.hidden = true;
        }
      }
    } else if (this._ctx && (hasAmbient || hasFx)) {
      // Single-canvas automatic fallback (e.g. unit test stubs without #lightingFxCanvas)
      if (this._canvasEl && this._canvasEl.hidden) {
        this._canvasEl.hidden = false;
      }
      const ctx = this._ctx;
      ctx.clearRect(0, 0, w, h);

      if (hasAmbient) {
        const windActive = interactiveActive && this._ptrActive;
        const ptrSpeed = windActive ? Math.hypot(this._ptrVx, this._ptrVy) : 0;
        this._renderAmbientParticles(ctx, w, h, dt, intensityScale, windActive, ptrSpeed);
      }

      if (hasFx) {
        this._renderInteractiveFx(ctx, w, h, dt);
      }
      ctx.globalAlpha = 1;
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

  _renderDaylightFlurry(ctx, w, h, dt, intensityScale, mode, sprites) {
    const cfg = CLEAR_MODE_CONFIG[mode];
    if (!cfg || !cfg.flurry) return;

    if (!this._flurry) {
      this._nextFlurryIn -= dt;
      if (this._nextFlurryIn <= 0) {
        this._spawnDaylightFlurry(mode, w, h);
      }
      return;
    }

    let activeCount = 0;
    for (let i = 0; i < this._flurry.length; i += 1) {
      const f = this._flurry[i];
      if (f.delay > 0) {
        f.delay -= dt;
        activeCount += 1;
        continue;
      }
      f.age += dt;
      const prog = f.age / f.dur;
      if (prog >= 1) continue;
      activeCount += 1;

      const ribbonSway = Math.cos(f.age * f.waveFreq + f.wavePhase) * f.waveAmp;
      f.x += (f.vx + f.perpX * ribbonSway) * dt;
      f.y += (f.vy + f.perpY * ribbonSway) * dt;
      if (f.kind === 'leaf' || f.kind === 'needle') {
        f.rot += f.rotSpeed * dt;
        if (f.kind === 'leaf') f.spin += f.spinSpeed * dt;
      } else if (f.kind === 'dandelion') {
        f.rot += Math.sin(f.age * 1.5 + f.wavePhase) * 0.18 * dt;
      }

      const fadeIn = prog < 0.18 ? prog / 0.18 : 1;
      const fadeOut = prog > 0.68 ? Math.pow(1 - (prog - 0.68) / 0.32, 1.5) : 1;
      const alpha = clamp(f.maxAlpha * fadeIn * fadeOut * intensityScale, 0, 0.92);
      const sprite = sprites ? sprites[f.spriteIdx] : null;
      if (!sprite || alpha <= 0.01) continue;

      const size = f.drawSize;
      if (f.kind === 'leaf' || f.kind === 'needle' || f.kind === 'dandelion') {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.rot);
        if (f.kind === 'leaf') {
          const rawFlip = Math.cos(f.spin);
          const flipY = Math.abs(rawFlip) < 0.16 ? (rawFlip >= 0 ? 0.16 : -0.16) : rawFlip;
          ctx.scale(1, flipY);
        }
        ctx.globalAlpha = alpha;
        ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
        ctx.restore();
      } else {
        ctx.globalAlpha = alpha;
        ctx.drawImage(sprite, f.x - size * 0.5, f.y - size * 0.5, size, size);
      }
    }

    if (activeCount === 0) {
      this._flurry = null;
      this._nextFlurryIn = randRange(cfg.flurry.minCooldown, cfg.flurry.maxCooldown);
    }
  }

  _renderAmbientParticles(ctx, w, h, dt, intensityScale, windActive, ptrSpeed) {
    const mode = this._particleMode;
    const clearCfg = CLEAR_MODE_CONFIG[mode] || null;
    const phaseSprites = clearCfg ? this._getPhaseSprites(clearCfg.phase) : null;
    const dirX = clearCfg ? clearCfg.dirX : 0.4;
    const dirY = clearCfg ? clearCfg.dirY : 0.9;
    const perpX = -dirY;
    const perpY = dirX;
    const tNow = this._elapsed;

    if (mode === 'rain') {
      this._rainBuckets[0].length = 0;
      this._rainBuckets[1].length = 0;
      this._rainBuckets[2].length = 0;
    }

    // 1. Render steady ambient particles (0 per-frame gradients, 0 shadowBlur)
    for (let i = 0; i < this._particles.length; i += 1) {
      const p = this._particles[i];
      this._applyWindField(p, dt, windActive, ptrSpeed);

      if (p.kind === 'bokeh') {
        const pad = p.drawSize * 0.65 + 14;
        const sway = Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp;
        p.x += (dirX * p.speed + perpX * sway + p.windVx) * dt;
        p.y += (dirY * p.speed + perpY * sway + p.windVy) * dt;
        this._wrapDirectionalDrifter(p, w, h, dirX, pad);

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const baseAlpha = p.minAlpha + (p.maxAlpha - p.minAlpha) * wave;
        const alpha = Math.min(BOKEH_MAX_ALPHA, baseAlpha * intensityScale);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.005) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'dew') {
        const sway = Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp;
        const buoy = Math.sin(tNow * p.buoyFreq + p.buoyPhase) * 2.4;
        p.x += (dirX * p.speed + perpX * sway + p.windVx) * dt;
        p.y += (dirY * p.speed + perpY * sway - buoy + p.windVy) * dt;
        this._wrapDirectionalDrifter(p, w, h, dirX, 26);

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const shaped = 0.45 * wave + 0.55 * wave * wave;
        const alpha = clamp((p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped) * intensityScale, 0, 0.9);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'mote') {
        const sway = Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp;
        p.x += (dirX * p.speed + perpX * sway + p.windVx) * dt;
        p.y += (dirY * p.speed + perpY * sway + p.windVy) * dt;
        this._wrapDirectionalDrifter(p, w, h, dirX, 20);

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const alpha = clamp((p.minAlpha + (p.maxAlpha - p.minAlpha) * wave) * intensityScale, 0, 0.9);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'glint') {
        p.y -= p.speed * dt;
        if (p.y < p.minY) p.y = p.maxY;
        p.x = p.baseX + Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp + p.windVx * 0.12;
        if (p.x < 8) p.x = 8;
        else if (p.x > w - 8) p.x = w - 8;

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const shaped = 0.35 * wave + 0.65 * wave * wave;
        let edgeFade = 1;
        const fadeBand = 24;
        if (p.y - p.minY < fadeBand) edgeFade = Math.max(0, (p.y - p.minY) / fadeBand);
        else if (p.maxY - p.y < fadeBand) edgeFade = Math.max(0, (p.maxY - p.y) / fadeBand);
        const alpha = clamp((p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped) * edgeFade * intensityScale, 0, 0.9);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'ambient-note') {
        p.y -= p.speed * dt;
        if (p.y < h * 0.03) {
          p.y = h * 0.9;
          p.baseX = randRange(w * 0.08, w * 0.92);
        }
        p.x = p.baseX + Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp + p.windVx * 0.16;

        let edgeFade = 1;
        if (p.y > h * 0.78) edgeFade = Math.max(0, 1 - (p.y - h * 0.78) / (h * 0.12));
        else if (p.y < h * 0.14) edgeFade = Math.max(0, (p.y - h * 0.03) / (h * 0.11));
        const alpha = clamp(p.alpha * edgeFade * intensityScale, 0, 0.72);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          const rock = Math.sin(tNow * 1.15 + p.rockPhase) * 0.18;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(rock);
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
          ctx.restore();
        }
      } else if (p.kind === 'leaf' || p.kind === 'needle') {
        const sway = Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp;
        p.x += (dirX * p.speed + perpX * sway + p.windVx) * dt;
        p.y += (dirY * p.speed + perpY * sway + p.windVy) * dt;
        p.rot += p.rotSpeed * dt;
        if (p.kind === 'leaf') p.spin += p.spinSpeed * dt;
        this._wrapDirectionalDrifter(p, w, h, dirX, 28);

        const alpha = clamp(p.alpha * intensityScale, 0, 0.9);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          if (p.kind === 'leaf') {
            const rawFlip = Math.cos(p.spin);
            const flipY = Math.abs(rawFlip) < 0.16 ? (rawFlip >= 0 ? 0.16 : -0.16) : rawFlip;
            ctx.scale(1, flipY);
          }
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
          ctx.restore();
        }
      } else if (p.kind === 'dandelion') {
        const sway = Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp;
        const bob = Math.sin(tNow * p.bobFreq + p.bobPhase) * p.bobAmp;
        p.x += (dirX * p.speed + perpX * sway + p.windVx) * dt;
        p.y += (dirY * 0.68 * p.speed + perpY * sway - bob + p.windVy) * dt;
        this._wrapDirectionalDrifter(p, w, h, dirX, 34);

        const alpha = clamp(p.alpha * intensityScale, 0, 0.9);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          const gustTilt = clamp(p.windVx * 0.0032, -0.36, 0.36);
          const tilt = p.baseTilt + Math.sin(tNow * p.rockFreq + p.rockPhase) * p.rockAmp + gustTilt;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(tilt);
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
          ctx.restore();
        }
      } else if (p.kind === 'star') {
        p.y -= p.speed * dt;
        if (p.y < -18) p.y = h * 0.88;
        p.x = p.baseX + Math.sin(tNow * p.swayFreq + p.swayPhase) * p.swayAmp + p.windVx * 0.08;

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const shaped = 0.35 * wave + 0.65 * wave * wave;
        const alpha = clamp((p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped) * intensityScale, 0, 0.94);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'firefly') {
        const turn =
          Math.sin(tNow * p.turnFreqA + p.turnPhaseA) * 0.44 +
          Math.cos(tNow * p.turnFreqB + p.turnPhaseB) * 0.3;
        p.heading += turn * dt;

        // Gentle boundary steering back into viewport
        let steerTarget = null;
        if (p.x < 18) steerTarget = 0;
        else if (p.x > w - 18) steerTarget = Math.PI;
        else if (p.y < h * 0.06) steerTarget = Math.PI * 0.5;
        else if (p.y > h * 0.92) steerTarget = -Math.PI * 0.5;
        if (steerTarget !== null) {
          const diff = Math.atan2(Math.sin(steerTarget - p.heading), Math.cos(steerTarget - p.heading));
          p.heading += diff * Math.min(1, dt * 1.8);
        }

        p.x += (Math.cos(p.heading) * p.speed + p.windVx) * dt;
        p.y += (Math.sin(p.heading) * p.speed + p.windVy) * dt;
        if (p.x < -30) p.x = w + 24;
        else if (p.x > w + 30) p.x = -24;
        if (p.y < -30) p.y = h + 24;
        else if (p.y > h + 30) p.y = -24;

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const shaped = wave * wave;
        const alpha = clamp((p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped) * intensityScale, 0, 0.96);
        const sprite = phaseSprites ? phaseSprites[p.spriteIdx] : null;
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'weather-bokeh') {
        const pad = p.drawSize * 0.6 + 16;
        p.x += (p.vx + p.windVx) * dt;
        p.y += (p.vy + Math.sin(tNow * p.swayFreq + p.swayPhase) * p.waveAmp * 0.25 + p.windVy) * dt;
        if (p.x > w + pad) p.x = -pad;
        else if (p.x < -pad) p.x = w + pad;
        if (p.y > h + pad) p.y = -pad;
        else if (p.y < -pad) p.y = h + pad;

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const alpha = Math.min(0.095, (p.minAlpha + (p.maxAlpha - p.minAlpha) * wave) * intensityScale);
        const sprite = this._getWeatherSprite(p.spriteName);
        if (sprite && alpha > 0.005) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'weather-mote') {
        const waveX = Math.sin(tNow * p.swayFreq + p.swayPhase) * 4.5;
        const waveY = Math.cos(tNow * p.swayFreq * 0.8 + p.swayPhase) * 3.5;
        p.x += (p.vx + waveX + p.windVx) * dt;
        p.y += (p.vy + waveY + p.windVy) * dt;
        if (p.x > w + 16) p.x = -16;
        else if (p.x < -16) p.x = w + 16;
        if (p.y > h + 16) p.y = -16;
        else if (p.y < -16) p.y = h + 16;

        const wave = 0.5 + 0.5 * Math.sin(tNow * p.omega + p.phaseOffset);
        const alpha = clamp((p.minAlpha + (p.maxAlpha - p.minAlpha) * wave) * intensityScale, 0, 0.85);
        const sprite = this._getWeatherSprite(p.spriteName);
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
        }
      } else if (p.kind === 'weather-foliage') {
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

        const alpha = clamp(p.opacity * intensityScale, 0, 0.88);
        const sprite = this._getWeatherSprite(p.spriteName);
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot + Math.sin(p.phase) * 0.16);
          if (p.isLeaf) {
            const rawFlip = Math.cos(p.spin);
            const flipY = Math.abs(rawFlip) < 0.18 ? (rawFlip >= 0 ? 0.18 : -0.18) : rawFlip;
            ctx.scale(1, flipY);
          }
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
          ctx.restore();
        }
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

        const bucket = this._rainBuckets[p.layer] || this._rainBuckets[0];
        bucket.push(p);
      } else if (p.kind === 'snow-bokeh') {
        p.phase += p.freq * dt;
        p.x += (p.vx + Math.sin(p.phase) * p.swayAmp + p.windVx) * dt;
        p.y += (p.vy + p.windVy * 0.45) * dt;

        const pad = p.drawSize * 0.5 + 10;
        if (p.y > h + pad) {
          p.y = -pad;
          p.x = Math.random() * w;
        }
        if (p.x > w + 18) p.x = -18;
        else if (p.x < -18) p.x = w + 18;

        const alpha = clamp(p.opacity * intensityScale, 0, 0.9);
        const sprite = this._getWeatherSprite('snow-bokeh');
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, p.x - sz * 0.5, p.y - sz * 0.5, sz, sz);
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
        const sprite = this._getWeatherSprite('snow-crystal');
        if (sprite && alpha > 0.01) {
          const sz = p.drawSize;
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.drawImage(sprite, -sz * 0.5, -sz * 0.5, sz, sz);
          ctx.restore();
        }
      }
    }

    // 1b. Batched 3-depth raindrop streak rendering (3 static beginPath/stroke calls, 0 per-drop rgba allocs)
    if (mode === 'rain') {
      ctx.lineCap = 'round';
      ctx.globalAlpha = clamp(intensityScale, 0.35, 1);
      for (let layer = 0; layer < 3; layer += 1) {
        const bucket = this._rainBuckets[layer];
        if (bucket.length === 0) continue;
        const style = RAIN_BUCKET_STYLES[layer];
        ctx.strokeStyle = style.strokeStyle;
        ctx.lineWidth = style.lineWidth;
        ctx.beginPath();
        for (let j = 0; j < bucket.length; j += 1) {
          const drop = bucket[j];
          const slantX = (drop.vx + drop.windVx * 0.4) * 0.032;
          ctx.moveTo(drop.x, drop.y);
          ctx.lineTo(drop.x + slantX, drop.y + drop.len);
        }
        ctx.stroke();
        bucket.length = 0;
      }
      ctx.globalAlpha = 1;
    }

    // 2. Periodic daylight ribbon flurries (dawn / noon / sunset)
    if (clearCfg && clearCfg.flurry) {
      this._renderDaylightFlurry(ctx, w, h, dt, intensityScale, mode, phaseSprites);
    }

    // 3. Night shooting stars using pre-baked 96x12 METEOR sprite (0 per-frame createLinearGradient!)
    if (mode === 'night-fireflies') {
      const mSpec = CLEAR_MODE_CONFIG['night-fireflies'].meteor;
      this._nextShootingStarIn -= dt;
      if (this._nextShootingStarIn <= 0 && this._shootingStars.length < 1) {
        this._spawnShootingStar();
        this._nextShootingStarIn = randRange(mSpec.minCooldown, mSpec.maxCooldown);
      }

      const meteorSprite = phaseSprites ? phaseSprites[NIGHT_SPRITE.METEOR] : null;
      let write = 0;
      for (let i = 0; i < this._shootingStars.length; i += 1) {
        const s = this._shootingStars[i];
        s.life += dt;
        if (s.life >= s.maxLife) continue;

        s.x += s.vx * dt;
        s.y += s.vy * dt;

        const prog = s.life / s.maxLife;
        const fadeIn = prog < 0.16 ? prog / 0.16 : 1;
        const fadeOut = Math.pow(1 - prog, 1.8);
        const alpha = clamp(0.88 * fadeIn * fadeOut * intensityScale, 0, 0.96);

        if (meteorSprite && alpha > 0.01) {
          ctx.save();
          ctx.translate(s.x, s.y);
          ctx.rotate(s.angle);
          ctx.globalAlpha = alpha;
          ctx.drawImage(meteorSprite, -s.length + 6, -s.thickness * 0.5, s.length, s.thickness);
          ctx.restore();
        }

        this._shootingStars[write] = s;
        write += 1;
      }
      this._shootingStars.length = write;
    }

    // 4. Rain expanding water splash ripples & micro crown droplets along lower 20% viewport
    if (mode === 'rain') {
      ctx.globalAlpha = 1;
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

  _renderInteractiveFx(ctx, w, h, dt) {
    const sprites = this._getPhaseSprites(this._period);
    const fxIdx = this._getFxSpriteIndices(this._period);
    ctx.globalAlpha = 1;

    // 1. Compact <= 21px feathered dew click ripples
    let dewWrite = 0;
    for (let i = 0; i < this._clickRipples.length; i += 1) {
      const r = this._clickRipples[i];
      r.age += dt;
      const t = r.age / r.life;
      if (t >= 1) continue;

      // 1a. Center dew bloom (8->15px, 260ms, pre-baked radial sprite)
      if (sprites && r.age < r.bloomLife) {
        const tb = r.age / r.bloomLife;
        const bloomEase = 1 - Math.pow(1 - tb, 2.4);
        const bloomSize = 8 + (15 - 8) * bloomEase;
        const bloomEnv = Math.min(1, (smoothstep01(tb / 0.2) * Math.pow(1 - tb, 2.2)) / 0.628);
        const bloomAlpha = r.bloomAlpha * bloomEnv;
        const bloomSprite = sprites[fxIdx.dotB] || sprites[fxIdx.dotA];
        if (bloomSprite && bloomAlpha > 0.005) {
          ctx.globalAlpha = bloomAlpha;
          ctx.drawImage(bloomSprite, r.x - bloomSize * 0.5, r.y - bloomSize * 0.5, bloomSize, bloomSize);
          ctx.globalAlpha = 1;
        }
      }

      // 1b. Outer double-pass feathered ring (3.5->21px, 430ms, 2.4px halo + 0.85px filament)
      const ease = 1 - Math.pow(1 - t, 3);
      const outerRad = 3.5 + (21 - 3.5) * ease;
      const outerEnv = Math.min(1, (smoothstep01(t / 0.12) * Math.pow(1 - t, 3)) / 0.692);
      const outerAlpha = r.outerAlpha * outerEnv;
      if (outerAlpha > 0.006) {
        ctx.beginPath();
        ctx.arc(r.x, r.y, outerRad, 0, Math.PI * 2);
        const haloAlpha = outerAlpha * 0.18;
        if (haloAlpha > 0.004) {
          ctx.strokeStyle = `${r.outerColor}${haloAlpha.toFixed(3)})`;
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }
        ctx.strokeStyle = `${r.outerColor}${outerAlpha.toFixed(3)})`;
        ctx.lineWidth = 0.85;
        ctx.stroke();
      }

      // 1c. 65ms-delayed inner echo ring (2->13px, 2.4px halo + 0.6px core)
      if (r.age > r.innerDelay) {
        const ti = (r.age - r.innerDelay) / (r.life - r.innerDelay);
        const easeI = 1 - Math.pow(1 - ti, 3);
        const innerRad = 2 + (13 - 2) * easeI;
        const innerEnv = Math.min(1, (smoothstep01(ti / 0.12) * Math.pow(1 - ti, 3)) / 0.692);
        const innerAlpha = r.innerAlpha * innerEnv;
        if (innerAlpha > 0.006) {
          ctx.beginPath();
          ctx.arc(r.x, r.y, innerRad, 0, Math.PI * 2);
          const innerHaloAlpha = innerAlpha * 0.18;
          if (innerHaloAlpha > 0.004) {
            ctx.strokeStyle = `${r.innerColor}${innerHaloAlpha.toFixed(3)})`;
            ctx.lineWidth = 2.4;
            ctx.stroke();
          }
          ctx.strokeStyle = `${r.innerColor}${innerAlpha.toFixed(3)})`;
          ctx.lineWidth = 0.6;
          ctx.stroke();
        }
      }

      this._clickRipples[dewWrite] = r;
      dewWrite += 1;
    }
    this._clickRipples.length = dewWrite;

    // 2. Celebration / custom FX burst ripples (`xsl-todo-celebrate` / `xsl-fx-burst`)
    let celWrite = 0;
    for (let i = 0; i < this._celebrateRipples.length; i += 1) {
      const rp = this._celebrateRipples[i];
      rp.life += dt;
      if (rp.life >= rp.maxLife) continue;

      const t = rp.life / rp.maxLife;
      const ease = 1 - Math.pow(1 - t, 3);
      const rad = 6 + (rp.maxR - 6) * ease;
      const fade = Math.pow(1 - t, 1.35);

      if (t < 0.45) {
        const fillAlpha = (1 - t / 0.45) * 0.11;
        ctx.fillStyle = `rgba(${rp.rgb}, ${fillAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.strokeStyle = `rgba(${rp.rgb}, ${(fade * 0.58).toFixed(3)})`;
      ctx.lineWidth = Math.max(0.5, 1.9 * (1 - t * 0.72));
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rad, 0, Math.PI * 2);
      ctx.stroke();

      if (rad > 12) {
        ctx.strokeStyle = `rgba(255, 255, 252, ${(fade * 0.32).toFixed(3)})`;
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rad * 0.68, 0, Math.PI * 2);
        ctx.stroke();
      }

      this._celebrateRipples[celWrite] = rp;
      celWrite += 1;
    }
    this._celebrateRipples.length = celWrite;

    // 3. Silky cursor trail motes & click micro-dew droplets (pre-baked feathered sprites)
    let trWrite = 0;
    for (let i = 0; i < this._trailParticles.length; i += 1) {
      const s = this._trailParticles[i];
      s.life += dt;
      const t = s.life / s.maxLife;
      if (t >= 1) continue;

      const dampFactor = Math.exp(-s.damp * dt);
      s.vx *= dampFactor;
      s.vy *= dampFactor;
      s.x += (s.vx + s.driftX) * dt;
      s.y += (s.vy + s.driftY) * dt;
      if (s.x < -20 || s.x > w + 20 || s.y < -20 || s.y > h + 20) continue;

      const env = s.isTrail
        ? Math.min(1, (smoothstep01(t / 0.1) * Math.pow(1 - t, 1.6)) / 0.847)
        : Math.min(1, (smoothstep01(t / 0.18) * Math.pow(1 - t, 1.9)) / 0.697);
      const alpha = s.maxAlpha * env;
      if (sprites && alpha > 0.006) {
        const sprite = sprites[fxIdx[s.fxKind]] || sprites[fxIdx.dotA];
        if (sprite) {
          const size = s.drawSize * (0.85 + 0.15 * Math.sin(t * Math.PI));
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, s.x - size * 0.5, s.y - size * 0.5, size, size);
        }
      }

      this._trailParticles[trWrite] = s;
      trWrite += 1;
    }
    this._trailParticles.length = trWrite;
    ctx.globalAlpha = 1;

    // 4. Todo celebration & Custom event bursts (leaf / petal / heart / sparkle / mote; 0 per-frame gradients)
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
        const haloSprite =
          p.haloKind === 'heart'
            ? this._getWeatherSprite('heart-glow')
            : sprites
              ? sprites[p.haloKind === 'dotA' ? fxIdx.dotA : fxIdx.dotB]
              : null;
        if (haloSprite) {
          const haloSz = p.size * 4.0 * pop;
          ctx.globalAlpha = clamp(fade * 0.34, 0, 1);
          ctx.drawImage(haloSprite, p.x - haloSz * 0.5, p.y - haloSz * 0.5, haloSz, haloSz);
        }
      }

      ctx.save();
      ctx.globalAlpha = clamp(fade * 0.92, 0, 1);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      const sz = p.size * pop;

      if (p.shape === 'leaf') {
        const leafSprite = this._getWeatherSprite('celebrate-leaf');
        const rollCos = Math.cos(p.spin);
        const scaleY = (rollCos >= 0 ? 1 : -1) * Math.max(0.24, Math.abs(rollCos));
        ctx.scale(1, scaleY);
        if (leafSprite) {
          const drawSz = sz * 2.4;
          ctx.drawImage(leafSprite, -drawSz * 0.5, -drawSz * 0.5, drawSz, drawSz);
        }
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

    // 5. Playing radio floating procedural vector notes (`♪` / `♫` sprites — 0 OS emoji/fillText)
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

      if (sprites) {
        const haloSprite = sprites[n.useAlt ? fxIdx.dotB : fxIdx.dotA];
        if (haloSprite) {
          const haloSz = n.drawSize * 1.9 * scale;
          ctx.globalAlpha = alpha * 0.28;
          ctx.drawImage(haloSprite, n.x - haloSz * 0.5, n.y - haloSz * 0.5, haloSz, haloSz);
        }

        const noteIdx = n.isDouble
          ? (n.useAlt ? fxIdx.beamedB : fxIdx.beamedA)
          : (n.useAlt ? fxIdx.noteB : fxIdx.noteA);
        const noteSprite = sprites[noteIdx];
        if (noteSprite) {
          const drawSz = n.drawSize * scale;
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.translate(n.x, n.y);
          ctx.rotate(Math.sin(n.phase * 0.85) * 0.16);
          ctx.drawImage(noteSprite, -drawSz * 0.5, -drawSz * 0.5, drawSz, drawSz);
          ctx.restore();
        }
      }

      this._musicNotes[nWrite] = n;
      nWrite += 1;
    }
    this._musicNotes.length = nWrite;
    ctx.globalAlpha = 1;
  }

  destroy() {
    this._destroyed = true;
    this._initialized = false;
    this._stopCanvas();
    this._stopClockTimer();
    this._spriteCache.clear();
    this._weatherSprites.clear();
    this._vinylEl = null;
    this._vinylRect = null;
    for (const fn of this._cleanups) {
      try { fn(); } catch (_) {}
    }
    this._cleanups = [];
  }
}

export const lightingEngine = new LightingEngine();
