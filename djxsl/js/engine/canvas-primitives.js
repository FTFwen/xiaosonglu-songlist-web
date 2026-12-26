// djxsl/js/engine/canvas-primitives.js
// DJ.xsl 通用 Canvas 2D 绘图原语与皮肤精灵缓存（无状态，供主游玩引擎与键型练习器共用）

import { collectAllSkinSpriteUrls } from '#core/play-themes';

export const SKIN_SPRITE_URLS = Object.freeze(collectAllSkinSpriteUrls());

const _sharedSkinSprites = new Map();

export function getSkinSprite(key, onLoad) {
  if (typeof Image !== 'function') return null;
  const url = SKIN_SPRITE_URLS[key];
  if (!url) return null;
  let entry = _sharedSkinSprites.get(key);
  if (!entry) {
    const img = new Image();
    img.decoding = 'async';
    entry = { img, loaded: false, failed: false, listeners: new Set() };
    img.onload = () => {
      entry.loaded = true;
      for (const cb of entry.listeners) {
        try { cb(); } catch {}
      }
      entry.listeners.clear();
    };
    img.onerror = () => {
      entry.failed = true;
      entry.listeners.clear();
    };
    _sharedSkinSprites.set(key, entry);
    img.src = url;
  }
  if (entry.loaded && entry.img.naturalWidth > 0) return entry.img;
  if (!entry.failed && typeof onLoad === 'function') entry.listeners.add(onLoad);
  return null;
}

export function drawRoundedRect(ctx, x, y, w, h, r) {
  if (typeof ctx.quadraticCurveTo !== 'function') {
    ctx.beginPath();
    ctx.rect?.(x, y, w, h);
    return;
  }
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export function traceChamferRect(ctx, x, y, w, h, cutTop = 0, cutBot = cutTop) {
  const ct = Math.max(0, Math.min(cutTop, w * 0.45, h * 0.45));
  const cb = Math.max(0, Math.min(cutBot, w * 0.45, h * 0.45));
  ctx.beginPath();
  ctx.moveTo(x + ct, y);
  ctx.lineTo(x + w - ct, y);
  if (ct > 0) ctx.lineTo(x + w, y + ct);
  ctx.lineTo(x + w, y + h - cb);
  if (cb > 0) ctx.lineTo(x + w - cb, y + h);
  ctx.lineTo(x + cb, y + h);
  if (cb > 0) ctx.lineTo(x, y + h - cb);
  ctx.lineTo(x, y + ct);
  ctx.closePath();
}

export function safeHexRgb(hex, fallback = [182, 209, 100]) {
  if (Array.isArray(hex) && hex.length === 3) return hex;
  const s = String(hex || '').trim();
  const m = /^#?([0-9a-f]{6})$/i.exec(s);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function drawStarburstPath(ctx, cx, cy, armX, armY, waist = 2.6) {
  ctx.beginPath();
  ctx.moveTo(cx - armX, cy);
  ctx.lineTo(cx - waist, cy - waist * 0.85);
  ctx.lineTo(cx, cy - armY);
  ctx.lineTo(cx + waist, cy - waist * 0.85);
  ctx.lineTo(cx + armX, cy);
  ctx.lineTo(cx + waist, cy + waist * 0.85);
  ctx.lineTo(cx, cy + armY);
  ctx.lineTo(cx - waist, cy + waist * 0.85);
  ctx.closePath();
}

export function drawHexagonPath(ctx, cx, cy, rx, ry = rx) {
  ctx.beginPath();
  for (let k = 0; k < 6; k++) {
    const ang = (Math.PI / 3) * k - Math.PI / 6;
    const px = cx + Math.cos(ang) * rx;
    const py = cy + Math.sin(ang) * ry;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

export function drawHorizontal3Slice(ctx, img, x, y, w, h, capRatio = 0.18) {
  if (!img || !img.naturalWidth || !img.naturalHeight || typeof ctx.drawImage !== 'function') return false;
  const sw = img.naturalWidth;
  const sh = img.naturalHeight;
  const capSrc = Math.max(1, Math.round(sw * capRatio));
  const capDst = Math.min(w * 0.42, h * (capSrc / Math.max(1, sh)));
  const midSrc = Math.max(1, sw - capSrc * 2);
  const midDst = Math.max(0, w - capDst * 2);
  ctx.drawImage(img, 0, 0, capSrc, sh, x, y, capDst, h);
  if (midDst > 0.5) {
    ctx.drawImage(img, capSrc, 0, midSrc, sh, x + capDst, y, midDst, h);
  }
  ctx.drawImage(img, sw - capSrc, 0, capSrc, sh, x + capDst + midDst, y, capDst, h);
  return true;
}

export function drawVertical3Slice(ctx, img, x, y, w, h, capRatio = 0.15) {
  if (!img || !img.naturalWidth || !img.naturalHeight || typeof ctx.drawImage !== 'function') return false;
  const sw = img.naturalWidth;
  const sh = img.naturalHeight;
  const capSrc = Math.max(1, Math.round(sh * capRatio));
  const capDst = Math.min(h * 0.42, w * (capSrc / Math.max(1, sw)));
  const midSrc = Math.max(1, sh - capSrc * 2);
  const midDst = Math.max(0, h - capDst * 2);
  ctx.drawImage(img, 0, 0, sw, capSrc, x, y, w, capDst);
  if (midDst > 0.5) {
    ctx.drawImage(img, 0, capSrc, sw, midSrc, x, y + capDst, w, midDst);
  }
  ctx.drawImage(img, 0, sh - capSrc, sw, capSrc, x, y + capDst + midDst, w, capDst);
  return true;
}

export function drawM8CatchPrism(ctx, cx, y, rw, rh, mPal) {
  // 方案 A · 绯樱菱晶：高饱和玫红双翼菱梭 + 深樱外描边 + 珍珠白内边 + 亮白菱晶核
  const hw = Math.max(12, rw * 1.02);
  const hh = Math.max(8, rh * 0.88);
  const cTop = mPal?.catchTop || '#ff9ec2';
  const cMid = mPal?.catchFill || '#ff3b82';
  const cBot = mPal?.catchBot || '#be185d';
  const cStroke = mPal?.catchStroke || '#fff1f5';
  const cRim = mPal?.catchDarkRim || '#831843';
  const cCore = mPal?.catchCore || '#ffffff';

  if (typeof ctx.createRadialGradient === 'function') {
    const glowR = Math.max(hw + 6, hh + 10);
    const glow = ctx.createRadialGradient(cx, y, hh * 0.2, cx, y, glowR);
    glow.addColorStop(0, 'rgba(244, 63, 94, 0.34)');
    glow.addColorStop(1, 'rgba(244, 63, 94, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(cx - glowR, y - glowR, glowR * 2, glowR * 2);
  }

  const traceWing = () => {
    ctx.beginPath();
    ctx.moveTo(cx, y - hh - 2.5);
    ctx.lineTo(cx + hw * 0.72, y - hh * 0.36);
    ctx.lineTo(cx + hw + 3, y);
    ctx.lineTo(cx + hw * 0.72, y + hh * 0.36);
    ctx.lineTo(cx, y + hh + 2.5);
    ctx.lineTo(cx - hw * 0.72, y + hh * 0.36);
    ctx.lineTo(cx - hw - 3, y);
    ctx.lineTo(cx - hw * 0.72, y - hh * 0.36);
    ctx.closePath();
  };

  traceWing();
  ctx.strokeStyle = cRim;
  ctx.lineWidth = 2.6;
  ctx.stroke();

  traceWing();
  if (typeof ctx.createLinearGradient === 'function') {
    const cg = ctx.createLinearGradient(cx, y - hh - 2.5, cx, y + hh + 2.5);
    cg.addColorStop(0, cTop);
    cg.addColorStop(0.45, cMid);
    cg.addColorStop(1, cBot);
    ctx.fillStyle = cg;
  } else {
    ctx.fillStyle = cMid;
  }
  ctx.fill();

  ctx.strokeStyle = cStroke;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 中央亮白菱晶核心
  const kh = Math.max(3.8, hh * 0.50);
  const kw = Math.max(5.2, kh * 1.25);
  ctx.beginPath();
  ctx.moveTo(cx, y - kh);
  ctx.lineTo(cx + kw, y);
  ctx.lineTo(cx, y + kh);
  ctx.lineTo(cx - kw, y);
  ctx.closePath();
  ctx.fillStyle = cCore;
  ctx.fill();
}
