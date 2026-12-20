/**
 * workshop/js/core/migration.js
 * Lossless one-shot v1 -> v2 storage migration (covering all legacy keys in §6.4),
 * full v1/v2 portable JSON backup validation & sanitization, and strict URL/bounds enforcement.
 */

import { sanitizeHttpUrl, sanitizeColor, pickBotanicalColor } from '#core/url-safety';
import {
  createDefaultState,
  DEFAULT_LAYOUT_ID,
  DEFAULT_LAYOUT_VERSION,
  DEFAULT_APPEARANCE,
  DEFAULT_WALLPAPER,
  DEFAULT_LIGHTING,
  DEFAULT_SEED_BOOKMARKS,
  PRESETS,
  findBuiltinCity,
  findPresetWallpaperById,
} from '#core/presets';

export const LEGACY_PRESET_IDS = new Set(['morning-dew', 'daily-studio', 'cozy-gallery']);

export const V1_STORAGE_KEYS = Object.freeze([
  'start_bookmarks_v1',
  'start_todos_v1',
  'start_memo_v1',
  'start_settings_v1',
  'start_wallpaper_v1',
  'start_custom_wp_data',
  'start_search_engine_v1',
  'start_weather_city_v1',
  'start_weather_v1',
  'xsl_ambience_pref_v1',
]);

const VALID_ENGINES = new Set(['baidu', 'bing', 'google', 'bilibili', 'zhihu', 'github', 'songs']);
const VALID_TIME_MODES = new Set(['auto', 'dawn', 'noon', 'sunset', 'night']);
const VALID_FIT_MODES = new Set(['ambient-bleed', 'cover', 'contain']);
const VALID_FOCAL_ALIGNS = new Set(['right', 'center']);
const VALID_DOCK_POSITIONS = new Set(['bottom', 'left']);
const VALID_RADIO_MOODS = new Set(['healing', 'genki-jp', 'cnv-gufeng', 'roam', 'liked', 'fav']);
const VALID_PLAY_MODES = new Set(['shuffle', 'order', 'loop-one']);
const SAFE_PINNED_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const FULL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SHORT_DATE_RE = /^\d{2}-\d{2}$/;
const VALID_WIDGET_TYPES = new Set([
  'smart-search', 'bookmarks', 'clock', 'weather', 'calendar', 'countdown',
  'todo', 'memo', 'pomodoro', 'ambient-mixer', 'mini-radio', 'live-status',
  'weekly-schedule', 'art-frame', 'companion', 'calculator', 'quick-translate',
  'feed-reader', 'smart-stack',
]);

const MAX_MEMO_CHARS = 32 * 1024;
const MAX_TODOS = 100;
const MAX_SEARCH_HISTORY = 12;
const MAX_BOOKMARKS = 500;
const MAX_COUNTDOWNS = 30;
const MAX_FEEDS = 20;
const MAX_LIKED_IDS = 500;

function clamp(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function readStorageKey(storage, key) {
  if (!storage) return null;
  try {
    if (typeof storage.getItem === 'function') return storage.getItem(key);
    if (storage instanceof Map) return storage.has(key) ? storage.get(key) : null;
    if (Object.prototype.hasOwnProperty.call(storage, key)) return storage[key];
  } catch (_) {}
  return null;
}

function writeStorageKey(storage, key, value) {
  if (!storage) return;
  try {
    if (typeof storage.setItem === 'function') storage.setItem(key, value);
    else if (storage instanceof Map) storage.set(key, value);
    else storage[key] = value;
  } catch (_) {}
}

function safeJsonParse(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function extractColorFromV1IconBg(rawBg, seed = '') {
  if (typeof rawBg !== 'string') return pickBotanicalColor(seed);
  const direct = sanitizeColor(rawBg, '');
  if (direct && rawBg.trim().startsWith('#')) return direct;
  const hexMatch = rawBg.match(/#[0-9a-fA-F]{6}/);
  if (hexMatch) return sanitizeColor(hexMatch[0], pickBotanicalColor(seed));
  return sanitizeColor(rawBg, pickBotanicalColor(seed));
}

function inferIconKeyFromUrl(safeUrl) {
  try {
    const host = new URL(safeUrl).hostname.toLowerCase();
    if (host === 'viridis.love' || host.endsWith('.viridis.love') || host === 'viridis.website' || host.endsWith('.viridis.website')) return 'viridis';
    if (host.includes('bilibili.com') || host.endsWith('.b23.tv')) return 'bilibili';
    if (host === 'github.com' || host.endsWith('.github.com')) return 'github';
    if (host.includes('youtube.com') || host === 'youtu.be') return 'youtube';
    if (host.includes('bing.com')) return 'bing';
    if (host.includes('music.163.com') || host.includes('y.qq.com')) return 'music';
    if (host.includes('weibo.com')) return 'weibo';
    if (host.includes('zhihu.com')) return 'zhihu';
    if (host.includes('baidu.com')) return 'baidu';
    if (host.includes('v2ex.com')) return 'v2ex';
    if (host.includes('juejin.cn')) return 'juejin';
    if (host.includes('xiaohongshu.com')) return 'xiaohongshu';
    if (host.includes('douban.com')) return 'douban';
    if (host.includes('mail.')) return 'mail';
    if (host.includes('deepseek.com') || host.includes('kimi.moonshot.cn') || host.includes('chatgpt.com') || host.includes('claude.ai') || host.includes('gemini.google.com')) return 'ai';
  } catch (_) {}
  return '';
}

function sanitizeBookmarkLeaf(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const url = sanitizeHttpUrl(String(raw.url || ''));
  if (!url) return null;

  const title = String(raw.title || raw.name || '').trim().slice(0, 60) || new URL(url).hostname;
  const id = String(raw.id || `bm-${index}-${Date.now().toString(36)}`).slice(0, 64);

  let iconKey = '';
  if (typeof raw.iconKey === 'string' && /^[a-z0-9-]{1,24}$/.test(raw.iconKey.trim())) {
    iconKey = raw.iconKey.trim();
  } else if (typeof raw.svgIcon === 'string') {
    const stripped = raw.svgIcon.trim().replace(/^(?:icon-)?brand-/, '');
    if (/^[a-z0-9-]{1,24}$/.test(stripped)) iconKey = stripped;
  }
  if (!iconKey) iconKey = inferIconKeyFromUrl(url);

  const colorSource = raw.color || raw.iconBg || '';
  const color = extractColorFromV1IconBg(colorSource, new URL(url).hostname);

  const entry = { id, title, url, color };
  if (iconKey) entry.iconKey = iconKey;
  if (typeof raw.char === 'string' && raw.char.trim()) {
    entry.char = raw.char.trim().slice(0, 4);
  }
  return entry;
}

/**
 * Sanitize bookmark list (supports single-level folders using `items` or legacy `children`,
 * preserves empty folders, and normalizes folder children into `items` to match bookmarks.js).
 */
export function sanitizeBookmarks(rawList) {
  if (!Array.isArray(rawList)) return null;
  const result = [];
  let totalCount = 0;

  for (let i = 0; i < rawList.length && totalCount < MAX_BOOKMARKS; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;

    const isFolder = item.type === 'folder' || Array.isArray(item.items) || Array.isArray(item.children);
    if (isFolder) {
      const folderTitle = String(item.title || item.name || '文件夹').trim().slice(0, 40) || '文件夹';
      const folderId = String(item.id || `bmf-${i}`).slice(0, 64);
      const rawChildren = Array.isArray(item.items)
        ? item.items
        : Array.isArray(item.children)
          ? item.children
          : [];
      const items = [];
      for (let j = 0; j < rawChildren.length && totalCount < MAX_BOOKMARKS; j++) {
        const leaf = sanitizeBookmarkLeaf(rawChildren[j], j);
        if (leaf) {
          items.push(leaf);
          totalCount++;
        }
      }
      result.push({
        id: folderId,
        type: 'folder',
        title: folderTitle,
        color: sanitizeColor(item.color, pickBotanicalColor(folderTitle)),
        items,
      });
    } else {
      const leaf = sanitizeBookmarkLeaf(item, i);
      if (leaf) {
        result.push(leaf);
        totalCount++;
      }
    }
  }
  return result;
}

function sanitizeTodosItems(rawItems) {
  if (!Array.isArray(rawItems)) return null;
  const out = [];
  for (let i = 0; i < rawItems.length && out.length < MAX_TODOS; i++) {
    const item = rawItems[i];
    if (!item || typeof item !== 'object') continue;
    const text = String(item.text || '').trim().slice(0, 200);
    if (!text) continue;
    out.push({
      id: String(item.id ?? `todo-${i}-${Date.now().toString(36)}`).slice(0, 64),
      text,
      done: Boolean(item.done),
    });
  }
  return out;
}

function sanitizeWidgetNode(raw, index) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || '').trim();
  if (!VALID_WIDGET_TYPES.has(type)) return null;

  const w = Math.round(clamp(raw.w, 2, 24, 6));
  const h = Math.round(clamp(raw.h, 2, 12, 3));
  const x = Math.round(clamp(raw.x, 1, 25 - w, 1));
  const y = Math.round(clamp(raw.y, 1, 13 - h, 1));
  const id = String(raw.id || `w-${type}-${index}`).slice(0, 64);
  const viewPrefs = raw.viewPrefs && typeof raw.viewPrefs === 'object' && !Array.isArray(raw.viewPrefs)
    ? { ...raw.viewPrefs }
    : {};

  if (type === 'smart-stack') {
    const rawChildren = Array.isArray(raw.children) ? raw.children : [];
    const children = [];
    for (let j = 0; j < rawChildren.length && children.length < 4; j++) {
      const child = rawChildren[j];
      if (!child || typeof child !== 'object') continue;
      const cType = String(child.type || '').trim();
      if (!VALID_WIDGET_TYPES.has(cType) || cType === 'smart-stack' || cType === 'smart-search') continue;
      children.push({
        id: String(child.id || `w-${cType}-${index}-${j}`).slice(0, 64),
        type: cType,
        viewPrefs: child.viewPrefs && typeof child.viewPrefs === 'object' && !Array.isArray(child.viewPrefs)
          ? { ...child.viewPrefs }
          : {},
      });
    }
    if (children.length === 0) return null;
    if (children.length === 1) {
      // Auto-unwrap single-child stack into standalone widget
      return { id: children[0].id, type: children[0].type, x, y, w, h, viewPrefs: children[0].viewPrefs };
    }
    const activeIndex = Math.round(clamp(viewPrefs.activeIndex, 0, children.length - 1, 0));
    return { id, type, x, y, w, h, viewPrefs: { ...viewPrefs, activeIndex }, children };
  }

  return { id, type, x, y, w, h, viewPrefs };
}

function sanitizeCountdownIcon(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f<>]/g, '').trim();
  if (!cleaned) return '';
  return Array.from(cleaned).slice(0, 8).join('');
}

function sanitizeOptionalHexColor(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!SAFE_HEX_COLOR_RE.test(trimmed)) return '';
  return sanitizeColor(trimmed);
}

function attachCountdownStyleFields(entry, item) {
  const icon = sanitizeCountdownIcon(item.icon);
  if (icon) entry.icon = icon;
  const color = sanitizeOptionalHexColor(item.color);
  if (color) entry.color = color;
  if (typeof item.createdAt === 'string' && FULL_DATE_RE.test(item.createdAt.trim())) {
    entry.createdAt = item.createdAt.trim();
  }
  return entry;
}

function sanitizeCountdowns(rawList) {
  if (!Array.isArray(rawList)) return null;
  const out = [];
  for (let i = 0; i < rawList.length && out.length < MAX_COUNTDOWNS; i++) {
    const item = rawList[i];
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || '').trim().slice(0, 48);
    if (!title) continue;
    const id = String(item.id || `cd-${i}`).slice(0, 64);
    const kind = String(item.kind || 'date');
    const enabled = item.enabled !== false;
    const builtin = Boolean(item.builtin);

    if (kind === 'next-solar-term' || kind === 'next-weekend') {
      out.push(attachCountdownStyleFields({ id, title, kind, builtin, enabled }, item));
    } else if (kind === 'annual') {
      const rawDate = String(item.date || '').trim();
      const rawTarget = String(item.targetDate || '').trim();
      let month = Number.isFinite(Number(item.month)) ? Math.round(clamp(item.month, 1, 12, 8)) : null;
      let day = Number.isFinite(Number(item.day)) ? Math.round(clamp(item.day, 1, 31, 7)) : null;
      const candidate = SHORT_DATE_RE.test(rawDate)
        ? rawDate
        : SHORT_DATE_RE.test(rawTarget)
          ? rawTarget
          : FULL_DATE_RE.test(rawDate)
            ? rawDate.slice(5, 10)
            : FULL_DATE_RE.test(rawTarget)
              ? rawTarget.slice(5, 10)
              : '';
      if ((month == null || day == null) && candidate) {
        const [mm, dd] = candidate.split('-').map(Number);
        month = Math.round(clamp(mm, 1, 12, 8));
        day = Math.round(clamp(dd, 1, 31, 7));
      }
      if (month == null) month = 8;
      if (day == null) day = 7;
      const dateStr = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const entry = {
        id,
        title,
        kind: 'annual',
        month,
        day,
        date: dateStr,
        builtin,
        enabled,
      };
      if (FULL_DATE_RE.test(rawTarget) || SHORT_DATE_RE.test(rawTarget)) {
        entry.targetDate = rawTarget;
      }
      if (item.repeatYearly !== undefined) {
        entry.repeatYearly = Boolean(item.repeatYearly);
      }
      out.push(attachCountdownStyleFields(entry, item));
    } else {
      const rawTarget = String(item.targetDate || '').trim();
      const rawDate = String(item.date || '').trim();
      const validTarget = FULL_DATE_RE.test(rawTarget) || SHORT_DATE_RE.test(rawTarget) ? rawTarget : '';
      const validDate = FULL_DATE_RE.test(rawDate) || SHORT_DATE_RE.test(rawDate) ? rawDate : '';
      const primary = validTarget || validDate;
      if (primary) {
        const entry = {
          id,
          title,
          kind: 'date',
          targetDate: validTarget || primary,
          date: validDate || primary,
          repeatYearly: Boolean(item.repeatYearly || SHORT_DATE_RE.test(primary)),
          builtin,
          enabled,
        };
        out.push(attachCountdownStyleFields(entry, item));
      }
    }
  }
  return out;
}

function sanitizeFeeds(rawFeeds) {
  if (!Array.isArray(rawFeeds)) return null;
  const out = [];
  for (let i = 0; i < rawFeeds.length && out.length < MAX_FEEDS; i++) {
    const f = rawFeeds[i];
    if (!f || typeof f !== 'object') continue;
    const url = sanitizeHttpUrl(String(f.url || ''));
    if (!url) continue;
    const title = String(f.title || '').trim().slice(0, 60) || new URL(url).hostname;
    out.push({
      id: String(f.id || `feed-${i}`).slice(0, 64),
      title,
      url,
    });
  }
  return out;
}

function applyV1SettingsToState(state, v1Settings) {
  if (!v1Settings || typeof v1Settings !== 'object') return;

  // Critical §6.4 rule: v1 default cardOpacity was 45 -> upgrade untouched default to v2 golden 0.78!
  if (v1Settings.cardOpacity !== undefined && v1Settings.cardOpacity !== null) {
    const rawOp = Number(v1Settings.cardOpacity);
    if (Number.isFinite(rawOp)) {
      if (rawOp === 45) {
        state.appearance.cardOpacity = 0.78;
      } else {
        const normalized = rawOp > 1 ? rawOp / 100 : rawOp;
        state.appearance.cardOpacity = Number(clamp(normalized, 0.48, 0.92, 0.78).toFixed(2));
      }
    }
  }

  if (v1Settings.cardBlur !== undefined && v1Settings.cardBlur !== null) {
    state.appearance.glassBlur = Math.round(clamp(v1Settings.cardBlur, 6, 18, DEFAULT_APPEARANCE.glassBlur));
  }

  if (v1Settings.maskDarkness !== undefined && v1Settings.maskDarkness !== null) {
    const rawDim = Number(v1Settings.maskDarkness);
    if (Number.isFinite(rawDim)) {
      const normalized = rawDim > 1 ? rawDim / 100 : rawDim;
      state.appearance.wallpaperDim = Number(clamp(normalized, 0, 0.45, DEFAULT_APPEARANCE.wallpaperDim).toFixed(2));
    }
  }

  if (typeof v1Settings.wpFit === 'string') {
    const fit = v1Settings.wpFit.trim().toLowerCase();
    if (fit === 'contain') state.wallpaper.fitMode = 'contain';
    else if (fit === 'cover' || fit === 'fill') state.wallpaper.fitMode = 'cover';
    else if (fit === 'ambient-bleed') state.wallpaper.fitMode = 'ambient-bleed';
  }

  if (typeof v1Settings.wpPos === 'string' && /^[a-z0-9%\s.-]{2,32}$/i.test(v1Settings.wpPos.trim())) {
    state.wallpaper.coverPos = v1Settings.wpPos.trim();
  }

  // Respect v1 widget hide preferences
  const wFlags = v1Settings.widgets;
  if (wFlags && typeof wFlags === 'object') {
    const disabledTypes = new Set();
    if (wFlags.search === false) disabledTypes.add('smart-search');
    if (wFlags.bookmarks === false) disabledTypes.add('bookmarks');
    if (wFlags.player === false) disabledTypes.add('mini-radio');
    if (wFlags.calWeather === false) disabledTypes.add('weather');
    if (wFlags.todo === false) disabledTypes.add('todo');

    if (disabledTypes.size > 0) {
      const nextWidgets = [];
      for (const w of state.layout.widgets) {
        if (w.type === 'smart-stack' && Array.isArray(w.children)) {
          const kept = w.children.filter((c) => !disabledTypes.has(c.type));
          if (kept.length >= 2) {
            nextWidgets.push({ ...w, children: kept, viewPrefs: { ...w.viewPrefs, activeIndex: 0 } });
          } else if (kept.length === 1) {
            // Auto-unwrap when 1 child remains
            nextWidgets.push({
              id: kept[0].id,
              type: kept[0].type,
              x: w.x,
              y: w.y,
              w: w.w,
              h: w.h,
              viewPrefs: kept[0].viewPrefs || {},
            });
          }
        } else if (!disabledTypes.has(w.type)) {
          nextWidgets.push(w);
        }
      }
      state.layout.widgets = nextWidgets;
      state.layout.activePreset = 'custom';
    }
  }
}

/**
 * Sanitize and bounds-clamp any partial or full v2 state object.
 */
export function sanitizeStateV2(raw, fallbackBase = null) {
  const base = fallbackBase ? structuredClone(fallbackBase) : createDefaultState();
  if (!raw || typeof raw !== 'object') return base;

  base.schemaVersion = 2;
  if (Number.isInteger(raw.rev) && raw.rev >= 1) base.rev = raw.rev;
  if (Number.isFinite(Number(raw.updatedAt)) && Number(raw.updatedAt) > 0) base.updatedAt = Number(raw.updatedAt);
  if (typeof raw.writerTabId === 'string') base.writerTabId = raw.writerTabId.slice(0, 64);

  // Appearance
  if (raw.appearance && typeof raw.appearance === 'object') {
    const a = raw.appearance;
    base.appearance.glassBlur = Math.round(clamp(a.glassBlur, 6, 18, base.appearance.glassBlur));
    base.appearance.cardOpacity = Number(clamp(a.cardOpacity, 0.48, 0.92, base.appearance.cardOpacity).toFixed(2));
    base.appearance.cardRadius = Math.round(clamp(a.cardRadius, 12, 28, base.appearance.cardRadius));
    base.appearance.gridGap = Math.round(clamp(a.gridGap, 8, 20, base.appearance.gridGap));
    base.appearance.lightIntensity = Number(clamp(a.lightIntensity, 0, 1, base.appearance.lightIntensity).toFixed(2));
    base.appearance.wallpaperDim = Number(clamp(a.wallpaperDim, 0, 0.45, base.appearance.wallpaperDim).toFixed(2));
    base.appearance.adaptiveSeedFromWallpaper = Boolean(a.adaptiveSeedFromWallpaper);
    base.appearance.dockPosition = VALID_DOCK_POSITIONS.has(a.dockPosition) ? a.dockPosition : base.appearance.dockPosition;
    base.appearance.dockAutoHide = Boolean(a.dockAutoHide);
  }

  // Wallpaper
  if (raw.wallpaper && typeof raw.wallpaper === 'object') {
    const wp = raw.wallpaper;
    base.wallpaper.source = wp.source === 'custom' ? 'custom' : 'preset';
    if (base.wallpaper.source === 'custom') {
      base.wallpaper.id = 'custom';
    } else {
      base.wallpaper.id = findPresetWallpaperById(wp.id) ? wp.id : DEFAULT_WALLPAPER.id;
    }
    base.wallpaper.fitMode = VALID_FIT_MODES.has(wp.fitMode) ? wp.fitMode : DEFAULT_WALLPAPER.fitMode;
    base.wallpaper.focalAlign = VALID_FOCAL_ALIGNS.has(wp.focalAlign) ? wp.focalAlign : DEFAULT_WALLPAPER.focalAlign;
    if (typeof wp.coverPos === 'string' && /^[a-z0-9%\s.-]{2,32}$/i.test(wp.coverPos.trim())) {
      base.wallpaper.coverPos = wp.coverPos.trim();
    }
    if (wp.needsLegacyMigration) {
      base.wallpaper.needsLegacyMigration = true;
    }
  }

  // Lighting
  if (raw.lighting && typeof raw.lighting === 'object') {
    const l = raw.lighting;
    base.lighting.timeMode = VALID_TIME_MODES.has(l.timeMode) ? l.timeMode : DEFAULT_LIGHTING.timeMode;
    base.lighting.weatherCoupling = l.weatherCoupling !== false;
    base.lighting.particlesEnabled = l.particlesEnabled !== false;
    base.lighting.interactiveFx = l.interactiveFx !== false;
    base.lighting.motionPaused = Boolean(l.motionPaused);
  }

  // Layout (smart auto-upgrade -> 'clear-sky' v4 for legacy presets & v3 clear-sky, preserving 'custom' & 100% userData)
  if (raw.layout && typeof raw.layout === 'object') {
    const rawActivePreset = typeof raw.layout.activePreset === 'string' ? raw.layout.activePreset : '';
    const rawLayoutVersion = Number.isInteger(raw.layout.layoutVersion) ? raw.layout.layoutVersion : 0;
    const isLegacyPresetUpgrade =
      rawLayoutVersion < DEFAULT_LAYOUT_VERSION &&
      (rawActivePreset === DEFAULT_LAYOUT_ID || LEGACY_PRESET_IDS.has(rawActivePreset));

    if (isLegacyPresetUpgrade) {
      const canonical = PRESETS[DEFAULT_LAYOUT_ID];
      const upgradedWidgets = structuredClone(canonical.widgets);
      if (rawActivePreset === DEFAULT_LAYOUT_ID && Array.isArray(raw.layout.widgets)) {
        const oldPrefsById = new Map();
        for (const oldW of raw.layout.widgets) {
          if (
            oldW &&
            typeof oldW.id === 'string' &&
            oldW.viewPrefs &&
            typeof oldW.viewPrefs === 'object' &&
            !Array.isArray(oldW.viewPrefs)
          ) {
            oldPrefsById.set(oldW.id, oldW.viewPrefs);
          }
        }
        for (const w of upgradedWidgets) {
          const oldPrefs = oldPrefsById.get(w.id);
          if (oldPrefs) {
            w.viewPrefs = { ...w.viewPrefs, ...oldPrefs };
          }
        }
      }
      base.layout = {
        activePreset: DEFAULT_LAYOUT_ID,
        layoutVersion: DEFAULT_LAYOUT_VERSION,
        widgets: upgradedWidgets,
      };

      // Smoothly refresh untouched old v2 default appearance values to the airy Liquid Glass defaults
      if (
        LEGACY_PRESET_IDS.has(rawActivePreset) &&
        base.appearance.cardOpacity === 0.78 &&
        base.appearance.cardRadius === 22 &&
        base.appearance.gridGap === 14 &&
        base.appearance.wallpaperDim === 0.12
      ) {
        base.appearance.cardOpacity = DEFAULT_APPEARANCE.cardOpacity;
        base.appearance.cardRadius = DEFAULT_APPEARANCE.cardRadius;
        base.appearance.gridGap = DEFAULT_APPEARANCE.gridGap;
        base.appearance.wallpaperDim = DEFAULT_APPEARANCE.wallpaperDim;
        if (base.appearance.glassBlur === 16) {
          base.appearance.glassBlur = DEFAULT_APPEARANCE.glassBlur;
        }
      }
    } else {
      if (rawActivePreset === 'custom' || PRESETS[rawActivePreset]) {
        base.layout.activePreset = rawActivePreset;
      } else if (rawActivePreset) {
        base.layout.activePreset = 'custom';
      }
      base.layout.layoutVersion = Math.max(rawLayoutVersion, DEFAULT_LAYOUT_VERSION);
      if (Array.isArray(raw.layout.widgets)) {
        const sanitizedWidgets = [];
        const seenIds = new Set();
        for (let i = 0; i < raw.layout.widgets.length && sanitizedWidgets.length < 36; i++) {
          const w = sanitizeWidgetNode(raw.layout.widgets[i], i);
          if (w && !seenIds.has(w.id)) {
            seenIds.add(w.id);
            sanitizedWidgets.push(w);
          }
        }
        base.layout.widgets = sanitizedWidgets;
      }
    }
  }

  // UserData
  if (raw.userData && typeof raw.userData === 'object') {
    const ud = raw.userData;
    if (typeof ud.searchEngine === 'string' && VALID_ENGINES.has(ud.searchEngine)) {
      base.userData.searchEngine = ud.searchEngine;
    }
    if (Array.isArray(ud.searchHistory)) {
      const dedup = [];
      const seen = new Set();
      for (const q of ud.searchHistory) {
        const s = String(q || '').trim().slice(0, 80);
        if (s && !seen.has(s)) {
          seen.add(s);
          dedup.push(s);
          if (dedup.length >= MAX_SEARCH_HISTORY) break;
        }
      }
      base.userData.searchHistory = dedup;
    }
    if (Array.isArray(ud.bookmarks)) {
      const cleanBm = sanitizeBookmarks(ud.bookmarks);
      if (cleanBm) base.userData.bookmarks = cleanBm;
    }
    if (ud.todos && typeof ud.todos === 'object') {
      if (ud.todos.mit && typeof ud.todos.mit === 'object') {
        base.userData.todos.mit = {
          text: String(ud.todos.mit.text || '').trim().slice(0, 140),
          done: Boolean(ud.todos.mit.done),
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(ud.todos.mit.date || ''))
            ? String(ud.todos.mit.date)
            : base.userData.todos.mit.date,
        };
      }
      if (Array.isArray(ud.todos.items)) {
        base.userData.todos.items = sanitizeTodosItems(ud.todos.items) || [];
      }
    }
    if (ud.memo && typeof ud.memo === 'object') {
      base.userData.memo = {
        content: String(ud.memo.content || '').slice(0, MAX_MEMO_CHARS),
        previewMode: Boolean(ud.memo.previewMode),
      };
    }
    if (Array.isArray(ud.countdowns)) {
      const cleanCd = sanitizeCountdowns(ud.countdowns);
      if (cleanCd) base.userData.countdowns = cleanCd;
    }
    if (ud.weatherCity && typeof ud.weatherCity === 'object') {
      const wc = ud.weatherCity;
      const mode = wc.mode === 'manual' ? 'manual' : 'auto';
      const name = String(wc.name || '').trim().slice(0, 40);
      const lat = wc.lat != null && Number.isFinite(Number(wc.lat)) ? Number(wc.lat) : null;
      const lon = wc.lon != null && Number.isFinite(Number(wc.lon)) ? Number(wc.lon) : null;
      base.userData.weatherCity = { mode, name, lat, lon };
      if (typeof wc.cachedCityHint === 'string' && wc.cachedCityHint.trim()) {
        base.userData.weatherCity.cachedCityHint = wc.cachedCityHint.trim().slice(0, 40);
      }
    }
    if (ud.radio && typeof ud.radio === 'object') {
      const likedIds = [];
      if (Array.isArray(ud.radio.likedIds)) {
        const seenLiked = new Set();
        for (const rawId of ud.radio.likedIds) {
          if (typeof rawId !== 'string' && typeof rawId !== 'number') continue;
          const cleaned = String(rawId).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
          if (cleaned && !seenLiked.has(cleaned)) {
            seenLiked.add(cleaned);
            likedIds.push(cleaned);
            if (likedIds.length >= MAX_LIKED_IDS) break;
          }
        }
      }
      base.userData.radio = {
        mood: VALID_RADIO_MOODS.has(ud.radio.mood) ? ud.radio.mood : 'healing',
        volume: Number(clamp(ud.radio.volume, 0, 1, 0.75).toFixed(2)),
        favArchiveName: String(ud.radio.favArchiveName || '').trim().slice(0, 30),
        playMode: VALID_PLAY_MODES.has(ud.radio.playMode) ? ud.radio.playMode : 'shuffle',
        likedIds,
      };
    }
    if (ud.artFrame && typeof ud.artFrame === 'object') {
      base.userData.artFrame = {
        mode: ud.artFrame.mode === 'pinned' ? 'pinned' : 'daily',
        pinnedId: typeof ud.artFrame.pinnedId === 'string' && SAFE_PINNED_ID_RE.test(ud.artFrame.pinnedId)
          ? ud.artFrame.pinnedId
          : null,
      };
    }
    if (Array.isArray(ud.feeds)) {
      const cleanFeeds = sanitizeFeeds(ud.feeds);
      if (cleanFeeds) base.userData.feeds = cleanFeeds;
    }
  }

  return base;
}

/**
 * Detect whether storage contains any legacy v1 key.
 */
export function hasV1Data(storage) {
  if (!storage) return false;
  return V1_STORAGE_KEYS.some((key) => {
    const val = readStorageKey(storage, key);
    return val !== null && val !== undefined && val !== '';
  });
}

/**
 * Migrate all legacy v1 localStorage keys (§6.4) into a clean Schema v2 state.
 * Keeps legacy text keys intact as rollback safety net (only custom wp base64 is freed after IDB migration).
 */
export function migrateV1ToV2(storage) {
  const state = createDefaultState(DEFAULT_LAYOUT_ID);
  if (!storage) return state;

  // 1. start_bookmarks_v1
  const rawBookmarks = safeJsonParse(readStorageKey(storage, 'start_bookmarks_v1'));
  if (Array.isArray(rawBookmarks)) {
    const cleanBm = sanitizeBookmarks(rawBookmarks);
    if (cleanBm && cleanBm.length > 0) {
      state.userData.bookmarks = cleanBm;
    } else {
      state.userData.bookmarks = structuredClone(DEFAULT_SEED_BOOKMARKS);
    }
  }

  // 2. start_todos_v1
  const rawTodos = safeJsonParse(readStorageKey(storage, 'start_todos_v1'));
  if (Array.isArray(rawTodos)) {
    state.userData.todos.items = sanitizeTodosItems(rawTodos) || [];
  }

  // 3. start_memo_v1
  const rawMemo = readStorageKey(storage, 'start_memo_v1');
  if (typeof rawMemo === 'string') {
    state.userData.memo.content = rawMemo.slice(0, MAX_MEMO_CHARS);
  }

  // 4. start_settings_v1
  const rawSettings = safeJsonParse(readStorageKey(storage, 'start_settings_v1'));
  if (rawSettings && typeof rawSettings === 'object') {
    applyV1SettingsToState(state, rawSettings);
  }

  // 5. start_wallpaper_v1 + start_custom_wp_data
  const rawWp = readStorageKey(storage, 'start_wallpaper_v1');
  const rawCustomWpData = readStorageKey(storage, 'start_custom_wp_data');
  if (rawWp === 'custom' || (typeof rawCustomWpData === 'string' && rawCustomWpData.startsWith('data:image/'))) {
    state.wallpaper.source = 'custom';
    state.wallpaper.id = 'custom';
    state.wallpaper.needsLegacyMigration = true;
  } else if (rawWp === '1' || rawWp === 'wp-1') {
    state.wallpaper.source = 'preset';
    state.wallpaper.id = 'wp-1';
  } else if (rawWp === '2' || rawWp === 'wp-2') {
    state.wallpaper.source = 'preset';
    state.wallpaper.id = 'wp-2';
  } else if (rawWp === '3' || rawWp === 'wp-3') {
    state.wallpaper.source = 'preset';
    state.wallpaper.id = 'wp-3';
  }

  // 6. start_search_engine_v1
  const rawEngine = readStorageKey(storage, 'start_search_engine_v1');
  if (typeof rawEngine === 'string' && VALID_ENGINES.has(rawEngine.trim())) {
    state.userData.searchEngine = rawEngine.trim();
  }

  // 7. start_weather_city_v1 + start_weather_v1
  const rawCity = readStorageKey(storage, 'start_weather_city_v1');
  const rawWeatherCache = safeJsonParse(readStorageKey(storage, 'start_weather_v1'));
  if (typeof rawCity === 'string' && rawCity.trim()) {
    const cityStr = rawCity.trim().slice(0, 40);
    const matched = findBuiltinCity(cityStr);
    if (matched) {
      state.userData.weatherCity = {
        mode: 'manual',
        name: matched.name,
        lat: matched.lat,
        lon: matched.lon,
      };
    } else {
      state.userData.weatherCity = {
        mode: 'manual',
        name: cityStr,
        lat: null,
        lon: null,
      };
    }
  } else {
    state.userData.weatherCity = { mode: 'auto', name: '', lat: null, lon: null };
    const cachedCityName = rawWeatherCache && rawWeatherCache.data && typeof rawWeatherCache.data.cityName === 'string'
      ? rawWeatherCache.data.cityName.trim()
      : '';
    if (cachedCityName && cachedCityName !== '本地' && cachedCityName !== '当前位置') {
      state.userData.weatherCity.cachedCityHint = cachedCityName.slice(0, 40);
    }
  }

  // 8. xsl_ambience_pref_v1: { remember, disabled, mode, time, weather }
  const rawAmbience = safeJsonParse(readStorageKey(storage, 'xsl_ambience_pref_v1'));
  if (rawAmbience && typeof rawAmbience === 'object') {
    if (rawAmbience.remember === true && rawAmbience.mode === 'manual' && VALID_TIME_MODES.has(rawAmbience.time)) {
      state.lighting.timeMode = rawAmbience.time;
    } else {
      state.lighting.timeMode = 'auto';
    }
    if (rawAmbience.disabled === true) {
      state.lighting.particlesEnabled = false;
      state.lighting.motionPaused = true;
    }
  }

  // 9. xsl_midautumn_skin_pref compatibility bridge -> xsl_festival_skin_pref (if not yet set)
  const existingFestivalPref = readStorageKey(storage, 'xsl_festival_skin_pref');
  const legacyMidAutumnPref = readStorageKey(storage, 'xsl_midautumn_skin_pref');
  if (!existingFestivalPref && legacyMidAutumnPref) {
    if (legacyMidAutumnPref === 'on') {
      writeStorageKey(storage, 'xsl_festival_skin_pref', 'midautumn');
    } else if (legacyMidAutumnPref === 'off') {
      writeStorageKey(storage, 'xsl_festival_skin_pref', 'default');
    }
  }

  return sanitizeStateV2(state);
}

/**
 * Parse and validate an imported JSON backup file (supports BOTH v1 and v2 backup formats).
 * Enforces full `sanitizeHttpUrl` & bounds sanitization on every field.
 */
export function parseAndValidateBackup(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, error: '备份文件内容为空' };
  }
  if (rawText.length > 2 * 1024 * 1024) {
    return { ok: false, error: '备份文件体积超过 2MB 上限' };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return { ok: false, error: `JSON 语法错误：${err.message}` };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '备份顶层结构必须是 JSON 对象' };
  }

  const warnings = [];

  // Format A: Schema v2 backup (`{ schemaVersion: 2, ... }`)
  if (parsed.schemaVersion === 2) {
    const sanitized = sanitizeStateV2(parsed);
    if (Array.isArray(parsed.userData?.bookmarks)) {
      const before = parsed.userData.bookmarks.length;
      const after = sanitized.userData.bookmarks.length;
      if (after < before) {
        warnings.push(`已过滤 ${before - after} 条无效或不安全协议的书签`);
      }
    }
    return { ok: true, sourceVersion: 2, state: sanitized, warnings };
  }

  // Format B: Legacy v1 backup (`{ version: 1, settings, bookmarks, todos, memo }`)
  if (parsed.version === 1 || parsed.settings || Array.isArray(parsed.bookmarks) || Array.isArray(parsed.todos) || typeof parsed.memo === 'string') {
    const state = createDefaultState(DEFAULT_LAYOUT_ID);
    if (parsed.settings && typeof parsed.settings === 'object') {
      applyV1SettingsToState(state, parsed.settings);
    }
    if (Array.isArray(parsed.bookmarks)) {
      const cleanBm = sanitizeBookmarks(parsed.bookmarks) || [];
      if (cleanBm.length < parsed.bookmarks.length) {
        warnings.push(`已过滤 ${parsed.bookmarks.length - cleanBm.length} 条无效或不安全协议的书签`);
      }
      state.userData.bookmarks = cleanBm;
    }
    if (Array.isArray(parsed.todos)) {
      state.userData.todos.items = sanitizeTodosItems(parsed.todos) || [];
    }
    if (typeof parsed.memo === 'string') {
      state.userData.memo.content = parsed.memo.slice(0, MAX_MEMO_CHARS);
    }
    return { ok: true, sourceVersion: 1, state: sanitizeStateV2(state), warnings };
  }

  return { ok: false, error: '无法识别的备份版本格式' };
}

/**
 * Build a portable Schema v2 JSON backup payload from the current state.
 */
export function buildBackupPayload(state, opts = {}) {
  const clean = sanitizeStateV2(state);
  const includeLayout = opts.includeLayout !== false;
  const payload = {
    schemaVersion: 2,
    app: 'xiaosonglu-workshop-v2',
    exportedAt: new Date().toISOString(),
    appearance: clean.appearance,
    wallpaper: {
      source: clean.wallpaper.source === 'custom' ? 'preset' : clean.wallpaper.source,
      id: clean.wallpaper.source === 'custom' ? DEFAULT_WALLPAPER.id : clean.wallpaper.id,
      fitMode: clean.wallpaper.fitMode,
      focalAlign: clean.wallpaper.focalAlign,
      coverPos: clean.wallpaper.coverPos,
    },
    lighting: clean.lighting,
    userData: clean.userData,
  };
  if (includeLayout) {
    payload.layout = clean.layout;
  }
  return payload;
}
