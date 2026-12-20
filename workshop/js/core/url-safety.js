/**
 * workshop/js/core/url-safety.js
 * Unified XSS & URL/color/grapheme safety boundary for the entire workshop v2 app.
 * Strictly allows ONLY `http:` and `https:` protocols.
 */

export const BOOKMARK_PALETTE = Object.freeze([
  '#8a9a4e', // 森系橄榄
  '#5f8769', // 松针青绿
  '#6a8b9b', // 晴空雾蓝
  '#c08b5c', // 琥珀暖棕
  '#9c7a8c', // 藕粉暮紫
  '#7e8c68', // 苔藓柔绿
]);

export const SAFE_COLOR_TOKENS = Object.freeze({
  olive: '#8a9a4e',
  'olive-deep': '#687933',
  moss: '#5f8769',
  sage: '#7e8c68',
  sky: '#6a8b9b',
  amber: '#c08b5c',
  peach: '#e8b890',
  berry: '#9c7a8c',
  slate: '#5e6b73',
  teal: '#008373',
  bilibili: '#00aeec',
  zhihu: '#0066ff',
  music: '#d43c33',
  weibo: '#e6162d',
  github: '#24292e',
});

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HEX6_RE = /^#[0-9a-fA-F]{6}$/;
const HEX3_RE = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/;

let graphemeSegmenter = null;
function getGraphemeSegmenter() {
  if (graphemeSegmenter !== null) return graphemeSegmenter;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      graphemeSegmenter = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' });
    } else {
      graphemeSegmenter = false;
    }
  } catch (_) {
    graphemeSegmenter = false;
  }
  return graphemeSegmenter;
}

/**
 * Strictly sanitize an external URL to `http:` or `https:` only.
 * Rejects `javascript:`, `data:`, `vbscript:`, `file:`, `blob:`, control chars, etc.
 * Bare hostnames like `example.com/path` are normalized to `https://example.com/path`.
 * Returns `''` when invalid or unsafe.
 */
export function sanitizeHttpUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return '';
  if (CONTROL_CHAR_RE.test(trimmed)) return '';

  let candidate = trimmed;

  if (EXPLICIT_SCHEME_RE.test(candidate)) {
    // Explicit scheme present: MUST be http: or https:
    if (!/^https?:/i.test(candidate)) return '';
    // Reject malformed `http:foo` without authority slashes
    if (!/^https?:\/\//i.test(candidate)) return '';
  } else if (candidate.startsWith('//')) {
    // Protocol-relative URL: require valid non-empty authority right after `//`
    if (/^\/\/[/\\@\s]/.test(candidate)) return '';
    candidate = 'https:' + candidate;
  } else {
    // Reject relative paths like `/foo`, `./foo`, `../foo`, `?q=`, `#hash`
    if (/^[/\\.?#]/.test(candidate)) return '';
    // Require a plausible hostname (domain with dot or localhost)
    const hostPart = candidate.split(/[/?#]/, 1)[0];
    if (!hostPart || (!hostPart.includes('.') && !/^localhost(:\d+)?$/i.test(hostPart))) {
      return '';
    }
    candidate = 'https://' + candidate;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
    return parsed.href;
  } catch (_) {
    return '';
  }
}

/**
 * Normalize a protocol-relative URL (`//www.bilibili.com/...`) to `https://...`
 * and validate it through `sanitizeHttpUrl`.
 */
export function normalizeProtocolRelativeUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) {
    return sanitizeHttpUrl('https:' + trimmed);
  }
  return sanitizeHttpUrl(trimmed);
}

/**
 * Strictly sanitize a color value for `--bm-bg` / icon tinting.
 * Accepts `#rrggbb`, `#rgb` (normalized to `#rrggbb`), or a known palette token name.
 * Rejects CSS injection vectors (`;`, `url()`, `expression()`, etc.).
 */
export function sanitizeColor(raw, fallback = '#8a9a4e') {
  const safeFallback = HEX6_RE.test(fallback) ? fallback : '#8a9a4e';
  if (typeof raw !== 'string') return safeFallback;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return safeFallback;
  if (/[;(){}"'\\<>]/.test(trimmed)) return safeFallback;

  if (HEX6_RE.test(trimmed)) return trimmed.toLowerCase();

  const m3 = trimmed.match(HEX3_RE);
  if (m3) {
    return `#${m3[1]}${m3[1]}${m3[2]}${m3[2]}${m3[3]}${m3[3]}`.toLowerCase();
  }

  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(SAFE_COLOR_TOKENS, lower)) {
    return SAFE_COLOR_TOKENS[lower];
  }

  return safeFallback;
}

/**
 * Extract the first full user-perceived grapheme cluster (Emoji / CJK / surrogate safe).
 */
export function extractGrapheme(str, fallback = '★') {
  if (typeof str !== 'string') return fallback;
  const trimmed = str.trim();
  if (!trimmed) return fallback;

  let first = '';
  const seg = getGraphemeSegmenter();
  if (seg) {
    for (const part of seg.segment(trimmed)) {
      if (part.segment && part.segment.trim()) {
        first = part.segment;
        break;
      }
    }
  }
  if (!first) {
    const chars = Array.from(trimmed);
    first = chars[0] || fallback;
  }
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

/**
 * Deterministic low-saturation botanical palette pick from a seed string (e.g. hostname).
 */
export function pickBotanicalColor(seed = '') {
  const text = String(seed || '');
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return BOOKMARK_PALETTE[(h >>> 0) % BOOKMARK_PALETTE.length];
}
