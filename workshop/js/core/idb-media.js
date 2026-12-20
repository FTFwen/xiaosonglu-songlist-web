/**
 * workshop/js/core/idb-media.js
 * IndexedDB (`XslStartDB` v2) media storage + 60fps pre-baked `96x54` `bleedLqip` generator
 * + `64x64` dominant hue & `3x2` spatial luminance/std zone sampler with SecurityError guard.
 * Preserves legacy v1 object store `custom_wallpaper` while adding `media_blobs`.
 */

import { OFFICIAL_WALLPAPERS } from '#core/presets';

const DB_NAME = 'XslStartDB';
const DB_VERSION = 2;
const LEGACY_STORE = 'custom_wallpaper';
const MEDIA_STORE = 'media_blobs';
const CUSTOM_WP_KEY = 'custom_wallpaper';
const LEGACY_LS_KEY = 'start_custom_wp_data';
const MAX_UPLOAD_DIM = 2560;
const DEFAULT_SEED_HUE = 108;

const managedObjectUrls = new Set();
let activeCustomPreviewUrl = null;
let cachedDbPromise = null;

function createNeutralZones() {
  return Array.from({ length: 6 }, () => ({ y: 0.42, std: 0.12 }));
}

function srgbChannelToLinear(c255) {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbToHue(r255, g255, b255) {
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d < 0.08) return { hue: null, sat: 0, lum: (max + min) / 2 };
  const lum = (max + min) / 2;
  const sat = d / (1 - Math.abs(2 * lum - 1));
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { hue: h, sat, lum };
}

function createCanvas(width, height) {
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    return c;
  }
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(width, height);
  }
  return null;
}

function isCrossOriginUrl(src) {
  if (typeof src !== 'string' || typeof window === 'undefined' || !window.location) return false;
  if (src.startsWith('data:') || src.startsWith('blob:')) return false;
  try {
    const resolved = new URL(src, window.location.href);
    return (
      (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
      resolved.origin !== window.location.origin
    );
  } catch (_) {
    return false;
  }
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Only set CORS mode for genuine cross-origin URLs so same-origin images reuse
    // the non-CORS <link rel="preload"> / <img> cache entry with zero duplicate fetches.
    if (isCrossOriginUrl(src)) {
      img.crossOrigin = 'anonymous';
    }
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err || new Error('Image load failed'));
    img.src = src;
  });
}

async function resolveImageDrawable(imgSource) {
  if (!imgSource) return null;
  if (typeof imgSource === 'string') {
    const img = await loadImageElement(imgSource);
    return { drawable: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, cleanup: null };
  }
  if (typeof Blob !== 'undefined' && imgSource instanceof Blob) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(imgSource);
        return { drawable: bitmap, width: bitmap.width, height: bitmap.height, cleanup: () => bitmap.close() };
      } catch (_) {}
    }
    const url = URL.createObjectURL(imgSource);
    try {
      const img = await loadImageElement(url);
      return { drawable: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, cleanup: () => URL.revokeObjectURL(url) };
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
  }
  const w = imgSource.naturalWidth || imgSource.width || 0;
  const h = imgSource.naturalHeight || imgSource.height || 0;
  if (w > 0 && h > 0) {
    return { drawable: imgSource, width: w, height: h, cleanup: null };
  }
  return null;
}

function drawCover(ctx, drawable, srcW, srcH, dstW, dstH, focusY = 0.5) {
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (dstW - drawW) / 2;
  const dy = (dstH - drawH) * focusY;
  ctx.drawImage(drawable, dx, dy, drawW, drawH);
}

function drawContainInBox(ctx, drawable, srcW, srcH, boxX, boxY, boxW, boxH) {
  const scale = Math.min(boxW / srcW, boxH / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = boxX + (boxW - drawW) / 2;
  const dy = boxY + (boxH - drawH) / 2;
  ctx.drawImage(drawable, dx, dy, drawW, drawH);
}

function detectCanvasFilterSupport(ctx) {
  try {
    if (!('filter' in ctx)) return false;
    ctx.filter = 'blur(2px)';
    const ok = ctx.filter === 'blur(2px)';
    ctx.filter = 'none';
    return ok;
  } catch (_) {
    return false;
  }
}

/**
 * Generate a `< 1.8KB` 96x54 pre-baked soft ambient bleed WebP DataURL (0 runtime CSS blur).
 * Uses 2-pass downsample fallback when `ctx.filter` is unavailable (Safari < 18).
 */
function generateBleedLqip(drawable, srcW, srcH) {
  const canvas = createCanvas(96, 54);
  if (!canvas || typeof canvas.toDataURL !== 'function') {
    return { lqip: '', bleedCanvas: null };
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return { lqip: '', bleedCanvas: null };

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (detectCanvasFilterSupport(ctx)) {
    ctx.save();
    ctx.filter = 'blur(6px) saturate(1.18)';
    // Overscan slightly so blur edges remain opaque
    const scale = Math.max(112 / srcW, 64 / srcH);
    const drawW = srcW * scale;
    const drawH = srcH * scale;
    ctx.drawImage(drawable, (96 - drawW) / 2, (54 - drawH) / 2, drawW, drawH);
    ctx.restore();
  } else {
    // 2-pass smooth downsample -> bilinear upscale fallback for Safari <18
    const tiny = createCanvas(16, 9);
    const tctx = tiny && tiny.getContext('2d');
    if (tctx) {
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      drawCover(tctx, drawable, srcW, srcH, 16, 9, 0.4);
      ctx.drawImage(tiny, 0, 0, 96, 54);
    } else {
      drawCover(ctx, drawable, srcW, srcH, 96, 54, 0.4);
    }
  }

  let lqip = '';
  try {
    lqip = canvas.toDataURL('image/webp', 0.62);
    // Fallback if browser returned PNG or exceeded ~1.8KB budget
    if (!lqip.startsWith('data:image/webp') || lqip.length > 2200) {
      lqip = canvas.toDataURL('image/jpeg', 0.55);
    }
    if (lqip.length > 2300) {
      lqip = canvas.toDataURL('image/jpeg', 0.42);
    }
  } catch (_) {
    lqip = '';
  }

  return { lqip, bleedCanvas: canvas };
}

/**
 * Sample dominant hue & 3x2 spatial luminance mean + standard deviation from a 64x64 composite canvas.
 */
function sampleCompositeCanvas(drawable, srcW, srcH, bleedCanvas, fitMode = 'ambient-bleed', focalAlign = 'right') {
  const size = 64;
  const canvas = createCanvas(size, size);
  if (!canvas) {
    return { seedHue: DEFAULT_SEED_HUE, zones: createNeutralZones() };
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { seedHue: DEFAULT_SEED_HUE, zones: createNeutralZones() };
  }

  // Paint backdrop bleed first
  if (bleedCanvas) {
    ctx.drawImage(bleedCanvas, 0, 0, size, size);
  } else {
    drawCover(ctx, drawable, srcW, srcH, size, size, 0.35);
  }

  // Paint subject matching actual wallpaper-stage composition
  if (fitMode === 'cover') {
    drawCover(ctx, drawable, srcW, srcH, size, size, 0.18);
  } else if (fitMode === 'contain') {
    drawContainInBox(ctx, drawable, srcW, srcH, 0, 0, size, size);
  } else {
    // 'ambient-bleed'
    const subjectW = size * 0.56;
    const boxX = focalAlign === 'center'
      ? (size - subjectW) / 2
      : size - subjectW - size * 0.04;
    drawContainInBox(ctx, drawable, srcW, srcH, boxX, 0, subjectW, size);
  }

  const { data } = ctx.getImageData(0, 0, size, size);

  // 3 columns x 2 rows = 6 optical zones
  const zoneSums = new Float64Array(6);
  const zoneSqSums = new Float64Array(6);
  const zoneCounts = new Uint32Array(6);

  // Circular weighted mean for dominant hue
  let sinSum = 0;
  let cosSum = 0;
  let hueWeightSum = 0;

  for (let py = 0; py < size; py++) {
    const row = py < 32 ? 0 : 1;
    for (let px = 0; px < size; px++) {
      const col = px < 21 ? 0 : (px < 43 ? 1 : 2);
      const zoneIdx = row * 3 + col;
      const offset = (py * size + px) * 4;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];

      const yLum =
        0.2126 * srgbChannelToLinear(r) +
        0.7152 * srgbChannelToLinear(g) +
        0.0722 * srgbChannelToLinear(b);

      zoneSums[zoneIdx] += yLum;
      zoneSqSums[zoneIdx] += yLum * yLum;
      zoneCounts[zoneIdx] += 1;

      const { hue, sat, lum } = rgbToHue(r, g, b);
      if (hue !== null && sat > 0.14 && lum > 0.15 && lum < 0.88) {
        const w = sat * (1 - Math.abs(lum - 0.52));
        const rad = (hue * Math.PI) / 180;
        sinSum += Math.sin(rad) * w;
        cosSum += Math.cos(rad) * w;
        hueWeightSum += w;
      }
    }
  }

  const zones = [];
  for (let i = 0; i < 6; i++) {
    const count = zoneCounts[i] || 1;
    const mean = zoneSums[i] / count;
    const variance = Math.max(0, zoneSqSums[i] / count - mean * mean);
    const std = Math.sqrt(variance);
    zones.push({
      y: Number(mean.toFixed(2)),
      std: Number(std.toFixed(2)),
    });
  }

  let seedHue = DEFAULT_SEED_HUE;
  if (hueWeightSum > 2) {
    let angle = (Math.atan2(sinSum, cosSum) * 180) / Math.PI;
    if (angle < 0) angle += 360;
    seedHue = Math.round(angle) % 360;
  }

  return { seedHue, zones };
}

async function compressImageToWebpBlob(fileOrBlob) {
  const resolved = await resolveImageDrawable(fileOrBlob);
  if (!resolved) throw new Error('无法解析图片文件');

  try {
    const { drawable, width, height } = resolved;
    const maxEdge = Math.max(width, height);
    const ratio = maxEdge > MAX_UPLOAD_DIM ? MAX_UPLOAD_DIM / maxEdge : 1;
    const outW = Math.max(1, Math.round(width * ratio));
    const outH = Math.max(1, Math.round(height * ratio));

    let blob = null;
    if (typeof OffscreenCanvas === 'function') {
      const oc = new OffscreenCanvas(outW, outH);
      const octx = oc.getContext('2d');
      octx.drawImage(drawable, 0, 0, outW, outH);
      try {
        blob = await oc.convertToBlob({ type: 'image/webp', quality: 0.86 });
      } catch (_) {
        blob = await oc.convertToBlob({ type: 'image/jpeg', quality: 0.88 });
      }
    } else if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = outW;
      c.height = outH;
      const cctx = c.getContext('2d');
      cctx.drawImage(drawable, 0, 0, outW, outH);
      blob = await new Promise((resolve) => {
        c.toBlob((b) => {
          if (b) resolve(b);
          else c.toBlob((fallback) => resolve(fallback), 'image/jpeg', 0.88);
        }, 'image/webp', 0.86);
      });
    }

    if (!blob) throw new Error('图片编码失败');
    return { blob, width: outW, height: outH };
  } finally {
    if (resolved.cleanup) resolved.cleanup();
  }
}

async function dataUrlToBlob(dataUrl) {
  const res = await fetch(dataUrl);
  return res.blob();
}

function idbReq(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function idbTxDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}

export const idbMedia = {
  openDB() {
    if (cachedDbPromise) return cachedDbPromise;
    cachedDbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        cachedDbPromise = null;
        reject(new Error('IndexedDB not supported'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(LEGACY_STORE)) {
          db.createObjectStore(LEGACY_STORE);
        }
        if (!db.objectStoreNames.contains(MEDIA_STORE)) {
          db.createObjectStore(MEDIA_STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedDbPromise = null;
        reject(req.error);
      };
    });
    return cachedDbPromise;
  },

  /**
   * Compute `<1.8KB` `bleedLqip`, `64x64` dominant `seedHue`, and `3x2` spatial `{ y, std }` zones.
   * Guarded against canvas tainting (`SecurityError`), safely falling back to neutral dark `y = 0.42`.
   */
  async computeBleedAndZones(imgSource, fitMode = 'ambient-bleed', focalAlign = 'right') {
    let resolved = null;
    try {
      resolved = await resolveImageDrawable(imgSource);
      if (!resolved) {
        return { bleedLqip: '', seedHue: DEFAULT_SEED_HUE, zones: createNeutralZones(), width: 0, height: 0, tainted: true };
      }
      const { drawable, width, height } = resolved;
      const { lqip, bleedCanvas } = generateBleedLqip(drawable, width, height);
      const { seedHue, zones } = sampleCompositeCanvas(drawable, width, height, bleedCanvas, fitMode, focalAlign);
      return { bleedLqip: lqip, seedHue, zones, width, height, tainted: false };
    } catch (err) {
      console.warn('[idbMedia] Canvas sampling fallback:', err?.name || err);
      return {
        bleedLqip: '',
        seedHue: DEFAULT_SEED_HUE,
        zones: createNeutralZones(),
        width: resolved?.width || 0,
        height: resolved?.height || 0,
        tainted: true,
      };
    } finally {
      if (resolved && resolved.cleanup) resolved.cleanup();
    }
  },

  /**
   * Compress a user-uploaded image to WebP <= 2560px, store in `media_blobs`, and compute optical metadata.
   */
  async saveCustomWallpaper(file, { fitMode = 'ambient-bleed', focalAlign = 'right' } = {}) {
    if (!file || (file.type && !file.type.startsWith('image/'))) {
      throw new Error('请选择有效的图片文件');
    }
    const { blob, width, height } = await compressImageToWebpBlob(file);
    const optical = await this.computeBleedAndZones(blob, fitMode, focalAlign);

    const record = {
      blob,
      width,
      height,
      mimeType: blob.type || 'image/webp',
      bleedLqip: optical.bleedLqip,
      seedHue: optical.seedHue,
      zones: optical.zones,
      updatedAt: Date.now(),
    };

    const db = await this.openDB();
    const tx = db.transaction(MEDIA_STORE, 'readwrite');
    tx.objectStore(MEDIA_STORE).put(record, CUSTOM_WP_KEY);
    await idbTxDone(tx);

    // Free legacy localStorage base64 fallback if it still exists
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(LEGACY_LS_KEY);
    } catch (_) {}

    if (activeCustomPreviewUrl) {
      URL.revokeObjectURL(activeCustomPreviewUrl);
      managedObjectUrls.delete(activeCustomPreviewUrl);
    }
    activeCustomPreviewUrl = URL.createObjectURL(blob);
    managedObjectUrls.add(activeCustomPreviewUrl);

    return { ...record, objectUrl: activeCustomPreviewUrl };
  },

  async getCustomWallpaperBlob() {
    try {
      const db = await this.openDB();
      const tx = db.transaction(MEDIA_STORE, 'readonly');
      const record = await idbReq(tx.objectStore(MEDIA_STORE).get(CUSTOM_WP_KEY));
      if (record && record.blob instanceof Blob) {
        return record;
      }
    } catch (err) {
      console.warn('[idbMedia] Failed reading media_blobs:', err);
    }
    return this.migrateLegacyCustomWallpaper();
  },

  async deleteCustomWallpaper() {
    if (activeCustomPreviewUrl) {
      URL.revokeObjectURL(activeCustomPreviewUrl);
      managedObjectUrls.delete(activeCustomPreviewUrl);
      activeCustomPreviewUrl = null;
    }
    try {
      const db = await this.openDB();
      const stores = [];
      if (db.objectStoreNames.contains(MEDIA_STORE)) stores.push(MEDIA_STORE);
      if (db.objectStoreNames.contains(LEGACY_STORE)) stores.push(LEGACY_STORE);
      if (stores.length > 0) {
        const tx = db.transaction(stores, 'readwrite');
        if (stores.includes(MEDIA_STORE)) tx.objectStore(MEDIA_STORE).delete(CUSTOM_WP_KEY);
        if (stores.includes(LEGACY_STORE)) tx.objectStore(LEGACY_STORE).delete('current');
        await idbTxDone(tx);
      }
    } catch (err) {
      console.warn('[idbMedia] Delete custom wallpaper error:', err);
    }
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(LEGACY_LS_KEY);
    } catch (_) {}
  },

  /**
   * Migrate v1 `XslStartDB.custom_wallpaper['current']` or `localStorage['start_custom_wp_data']`
   * into compressed WebP `media_blobs`, freeing `start_custom_wp_data` ONLY after confirmed IDB write.
   */
  async migrateLegacyCustomWallpaper() {
    let legacyData = null;
    let cameFromLocalStorage = false;

    try {
      const db = await this.openDB();
      if (db.objectStoreNames.contains(MEDIA_STORE)) {
        const txCheck = db.transaction(MEDIA_STORE, 'readonly');
        const existing = await idbReq(txCheck.objectStore(MEDIA_STORE).get(CUSTOM_WP_KEY));
        if (existing && existing.blob instanceof Blob) {
          try {
            if (typeof localStorage !== 'undefined') localStorage.removeItem(LEGACY_LS_KEY);
          } catch (_) {}
          return existing;
        }
      }
      if (db.objectStoreNames.contains(LEGACY_STORE)) {
        const txLegacy = db.transaction(LEGACY_STORE, 'readonly');
        legacyData = await idbReq(txLegacy.objectStore(LEGACY_STORE).get('current'));
      }
    } catch (_) {}

    if (!legacyData && typeof localStorage !== 'undefined') {
      try {
        const lsData = localStorage.getItem(LEGACY_LS_KEY);
        if (lsData && lsData.startsWith('data:image/')) {
          legacyData = lsData;
          cameFromLocalStorage = true;
        }
      } catch (_) {}
    }

    if (!legacyData) return null;

    try {
      const inputBlob = legacyData instanceof Blob ? legacyData : await dataUrlToBlob(legacyData);
      const saved = await this.saveCustomWallpaper(inputBlob);
      if (cameFromLocalStorage && typeof localStorage !== 'undefined') {
        try {
          localStorage.removeItem(LEGACY_LS_KEY);
        } catch (_) {}
      }
      return saved;
    } catch (err) {
      console.warn('[idbMedia] Legacy custom wallpaper migration failed:', err);
      return null;
    }
  },

  /**
   * Resolve a displayable URL for a wallpaper config (official preset or managed custom ObjectURL).
   */
  async getWallpaperPreviewUrl(wpConfig) {
    if (wpConfig && wpConfig.source === 'custom') {
      const record = await this.getCustomWallpaperBlob();
      if (record && record.blob instanceof Blob) {
        if (activeCustomPreviewUrl) {
          URL.revokeObjectURL(activeCustomPreviewUrl);
          managedObjectUrls.delete(activeCustomPreviewUrl);
        }
        activeCustomPreviewUrl = URL.createObjectURL(record.blob);
        managedObjectUrls.add(activeCustomPreviewUrl);
        return {
          url: activeCustomPreviewUrl,
          isCustom: true,
          width: record.width || 0,
          height: record.height || 0,
          bleedLqip: record.bleedLqip || '',
          seedHue: record.seedHue ?? DEFAULT_SEED_HUE,
          zones: record.zones || null,
        };
      }
    }

    const wp = OFFICIAL_WALLPAPERS.find((item) => item.id === wpConfig?.id) || OFFICIAL_WALLPAPERS[1];
    return {
      url: wp.file,
      isCustom: false,
      width: wp.width,
      height: wp.height,
      bleedLqip: '',
      seedHue: DEFAULT_SEED_HUE,
      zones: null,
    };
  },

  revokeManagedUrls() {
    for (const url of managedObjectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    }
    managedObjectUrls.clear();
    activeCustomPreviewUrl = null;
  },
};
