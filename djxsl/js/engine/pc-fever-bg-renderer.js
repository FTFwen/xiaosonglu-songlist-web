// djxsl/js/engine/pc-fever-bg-renderer.js
// DJ.xsl PC 端专属 Fever 主题联动舞台背景动效渲染器（方案 G-1：微风旋律 · 实绘精灵图集驱动）
// 核心规范：
// 1. 仅使用生图提取的 2×6 透明 WebP UI 精灵图集（assets/fever-bg/fever-bg-<theme>.webp）驱动真实质感；
// 2. 不做全屏恒定狂风，改为机台左右两侧独立 S 形局部旋律波轨，错峰按乐句轻盈飘动并自然淡入淡出；
// 3. 通过 evenodd 逆向裁剪严格挖空中央上轨机台与按键底座，确保 0 像素侵入打歌界面；
// 4. 手机端 M8 完全跳过，prefers-reduced-motion 自动降级为极淡静止两侧装饰。

import { clamp } from '#core/utils';
import { getSkinSprite } from '#engine/canvas-primitives';

export const FEVER_BG_SPRITE_COLS = 6;
export const FEVER_BG_SPRITE_ROWS = 2;

export const PC_FEVER_BG_THEMES = Object.freeze({
  'viridis-forest': Object.freeze({
    kind: 'melodic-sprites',
    ribbonGlow: 'rgba(216, 208, 152, 0.24)',
    ribbonCore: 'rgba(255, 250, 224, 0.42)',
    ambientLeft: [182, 209, 100],
    ambientRight: [232, 214, 148],
    ambientStrength: 0.08,
    baseScale: 1.0,
    maxOpacity: 0.90,
    swayAmp: 0.022,
    phraseSpeed: 0.068,
    ribbonOpacity: 0.34,
    // 主体 6 姿态 + 2 精致变体，配 1 辅花瓣/点缀，2 柔光星尘/晨露，1 丝带笔刷
    mainCells: Object.freeze([0, 1, 2, 3, 4, 5, 6, 7]),
    accentCells: Object.freeze([8]),
    sparkCells: Object.freeze([9, 10]),
    ribbonCell: 11,
  }),
  'tablet-academy': Object.freeze({
    kind: 'melodic-sprites',
    ribbonGlow: 'rgba(125, 211, 252, 0.22)',
    ribbonCore: 'rgba(240, 249, 255, 0.40)',
    ambientLeft: [56, 189, 248],
    ambientRight: [249, 168, 212],
    ambientStrength: 0.08,
    baseScale: 0.96,
    maxOpacity: 0.86,
    swayAmp: 0.020,
    phraseSpeed: 0.072,
    ribbonOpacity: 0.32,
    mainCells: Object.freeze([0, 1, 2, 3, 4, 5, 6, 8]),
    accentCells: Object.freeze([7]),
    sparkCells: Object.freeze([9, 10]),
    ribbonCell: 11,
  }),
  'cyber-respect': Object.freeze({
    kind: 'melodic-sprites',
    ribbonGlow: 'rgba(34, 211, 238, 0.20)',
    ribbonCore: 'rgba(250, 204, 21, 0.34)',
    ambientLeft: [34, 211, 238],
    ambientRight: [239, 68, 68],
    ambientStrength: 0.075,
    baseScale: 0.98,
    maxOpacity: 0.88,
    swayAmp: 0.016,
    phraseSpeed: 0.088,
    ribbonOpacity: 0.32,
    mainCells: Object.freeze([0, 1, 2, 3, 4, 5, 6]),
    accentCells: Object.freeze([7, 8]),
    sparkCells: Object.freeze([9, 10]),
    ribbonCell: 11,
  }),
  'piano-concert': Object.freeze({
    kind: 'melodic-sprites',
    ribbonGlow: 'rgba(246, 201, 91, 0.20)',
    ribbonCore: 'rgba(254, 243, 199, 0.38)',
    ambientLeft: [246, 201, 91],
    ambientRight: [212, 166, 86],
    ambientStrength: 0.085,
    baseScale: 1.0,
    maxOpacity: 0.90,
    swayAmp: 0.024,
    phraseSpeed: 0.062,
    ribbonOpacity: 0.32,
    mainCells: Object.freeze([0, 1, 2, 3, 4, 5, 6, 8]),
    accentCells: Object.freeze([7]),
    sparkCells: Object.freeze([9, 10]),
    ribbonCell: 11,
  }),
  'arcade-bms': Object.freeze({
    kind: 'melodic-sprites',
    ribbonGlow: 'rgba(96, 165, 250, 0.22)',
    ribbonCore: 'rgba(251, 191, 36, 0.36)',
    ambientLeft: [59, 130, 246],
    ambientRight: [245, 158, 11],
    ambientStrength: 0.075,
    baseScale: 0.92,
    maxOpacity: 0.86,
    swayAmp: 0.018,
    phraseSpeed: 0.078,
    ribbonOpacity: 0.30,
    mainCells: Object.freeze([0, 1, 2, 3, 4, 5, 6, 8]),
    accentCells: Object.freeze([7]),
    sparkCells: Object.freeze([9, 10]),
    ribbonCell: 11,
  }),
  'pure-focus': Object.freeze({
    kind: 'melodic-sprites',
    ribbonGlow: 'rgba(186, 230, 253, 0.14)',
    ribbonCore: 'rgba(248, 250, 252, 0.24)',
    ambientLeft: [103, 232, 249],
    ambientRight: [226, 232, 240],
    ambientStrength: 0.05,
    baseScale: 0.86,
    maxOpacity: 0.62,
    swayAmp: 0.014,
    phraseSpeed: 0.056,
    ribbonOpacity: 0.20,
    mainCells: Object.freeze([0, 1, 2, 3, 4, 5, 6]),
    accentCells: Object.freeze([7, 8]),
    sparkCells: Object.freeze([9, 10]),
    ribbonCell: 11,
  }),
});

export function createPcFeverBgState() {
  return {
    alpha: 0,
    burst: 0,
    time: 0,
    themeId: '',
    actors: [],
    ribbonWisp: [],
    items: [], // 兼容别名：指向主旋律实体精灵列表
  };
}

export function triggerPcFeverBgBurst(state) {
  if (!state) return;
  state.burst = 1.0;
}

function resolveThemeConfig(themeId) {
  return PC_FEVER_BG_THEMES[themeId] || PC_FEVER_BG_THEMES['viridis-forest'];
}

function pseudoRand(seed) {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * 构建 G-1 方案的左右两侧独立旋律精灵队列（克制 16 枚主精灵/点缀 + 6 枚微光 + 2 道轻柔丝带）。
 */
function initThemeActors(state, themeId) {
  const cfg = resolveThemeConfig(themeId);
  state.themeId = themeId;
  const actors = [];

  // 左侧 8 枚（6 主精灵 + 2 辅花瓣/点缀）+ 右侧 8 枚（6 主精灵 + 2 辅花瓣/点缀）
  for (let side = 0; side < 2; side += 1) {
    const laneSide = side === 0 ? 'left' : 'right';
    const countMain = 6;
    for (let i = 0; i < countMain; i += 1) {
      const r1 = pseudoRand(side * 101 + i * 13 + 3);
      const r2 = pseudoRand(side * 101 + i * 13 + 7);
      const r3 = pseudoRand(side * 101 + i * 13 + 11);
      const cell = cfg.mainCells[(i + side * 3) % cfg.mainCells.length];
      actors.push({
        role: 'main',
        side: laneSide,
        cell,
        u: ((i / countMain) + side * 0.085 + r1 * 0.06) % 1,
        speed: cfg.phraseSpeed * (0.86 + r2 * 0.30),
        yBand: (i % 2 === 0 ? 0.38 : 0.56) + (r3 - 0.5) * 0.14,
        curveOffset: (r1 - 0.5) * 0.08,
        sizePx: (32 + r2 * 22) * cfg.baseScale,
        baseAngle: (r3 - 0.5) * 0.52,
        swayAngleAmp: 0.18 + r1 * 0.16,
        swayFreq: 1.15 + r2 * 0.85,
        swayPhase: r3 * Math.PI * 2,
        tumble: r1 * Math.PI * 2,
        tumbleSpeed: 0.8 + r2 * 0.9,
        alphaScale: 0.78 + r3 * 0.22,
        flipX: side === 1 && r2 > 0.45 ? -1 : 1,
        tierMin: i < 4 ? 1 : (i === 4 ? 2 : 3),
      });
    }

    const countAccent = 2;
    for (let i = 0; i < countAccent; i += 1) {
      const r1 = pseudoRand(side * 211 + i * 17 + 5);
      const r2 = pseudoRand(side * 211 + i * 17 + 9);
      const cell = cfg.accentCells[(i + side) % cfg.accentCells.length];
      actors.push({
        role: 'accent',
        side: laneSide,
        cell,
        u: (i * 0.48 + side * 0.22 + r1 * 0.08) % 1,
        speed: cfg.phraseSpeed * (0.78 + r2 * 0.22),
        yBand: 0.44 + (i === 0 ? -0.10 : 0.14),
        curveOffset: (r2 - 0.5) * 0.07,
        sizePx: (20 + r1 * 10) * cfg.baseScale,
        baseAngle: (r1 - 0.5) * 0.9,
        swayAngleAmp: 0.24,
        swayFreq: 1.35 + r1 * 0.6,
        swayPhase: r2 * Math.PI * 2,
        tumble: r2 * Math.PI * 2,
        tumbleSpeed: 0.6 + r1 * 0.7,
        alphaScale: 0.72 + r2 * 0.22,
        flipX: side === 1 ? -1 : 1,
        tierMin: 1,
      });
    }

    // 柔和晨露光斑 / 旋律微星（每侧 3 枚）
    for (let i = 0; i < 3; i += 1) {
      const r1 = pseudoRand(side * 307 + i * 19 + 2);
      const r2 = pseudoRand(side * 307 + i * 19 + 6);
      const cell = cfg.sparkCells[(i + side) % cfg.sparkCells.length];
      actors.push({
        role: 'spark',
        side: laneSide,
        cell,
        u: (i * 0.33 + side * 0.16 + r1 * 0.08) % 1,
        speed: cfg.phraseSpeed * (0.62 + r2 * 0.28),
        yBand: 0.46 + (r2 - 0.5) * 0.22,
        curveOffset: (r1 - 0.5) * 0.09,
        sizePx: (15 + r1 * 13) * cfg.baseScale,
        baseAngle: 0,
        swayAngleAmp: 0.06,
        swayFreq: 1.6 + r1 * 0.8,
        swayPhase: r1 * Math.PI * 2,
        tumble: r2 * Math.PI * 2,
        tumbleSpeed: 1.8 + r1 * 0.8,
        alphaScale: 0.42 + r2 * 0.28,
        flipX: 1,
        tierMin: 1,
      });
    }
  }

  state.actors = actors;
  state.items = actors.filter((a) => a.role === 'main');
  state.ribbonWisp = [
    { side: 'left', u: 0.12, speed: cfg.phraseSpeed * 0.82, yBand: 0.46, sizePx: 148 * cfg.baseScale },
    { side: 'right', u: 0.58, speed: cfg.phraseSpeed * 0.82, yBand: 0.42, sizePx: 148 * cfg.baseScale },
  ];
}

/**
 * 推进 PC Fever 背景局部旋律波轨状态（手机端 M8 直接跳过）。
 */
export function updatePcFeverBgState(engine, dtSec) {
  if (!engine || engine.chart?.mode === 'M8') return;
  if (!engine._feverBgState) engine._feverBgState = createPcFeverBgState();
  const state = engine._feverBgState;
  const dt = clamp(Number(dtSec) || 0, 0, 0.05);
  const themeId = engine.playTheme || 'viridis-forest';
  if (state.themeId !== themeId || !Array.isArray(state.actors) || state.actors.length === 0) {
    initThemeActors(state, themeId);
  }

  const active = engine.feverMult > 1;
  if (active) {
    state.alpha = Math.min(1, state.alpha + dt * 1.8);
  } else {
    state.alpha = Math.max(0, state.alpha - dt * 0.85);
  }
  state.burst = Math.max(0, state.burst - dt * 1.25);

  if (state.alpha <= 0.004 || engine.reducedMotion) return;
  state.time += dt;
  const t = state.time;
  const multBoost = 1 + Math.max(0, (engine.feverMult || 1) - 2) * 0.08;

  // 乐句呼吸节奏：并非全屏一直狂吹，而是像音乐旋律般轻推、缓荡、停顿衔接
  const phrasePulseL = 0.72 + 0.36 * Math.sin(t * 0.92) + state.burst * 0.55;
  const phrasePulseR = 0.72 + 0.36 * Math.sin(t * 0.92 + Math.PI * 0.78) + state.burst * 0.55;

  for (const a of state.actors) {
    const pulse = a.side === 'left' ? phrasePulseL : phrasePulseR;
    a.u = (a.u + a.speed * pulse * multBoost * dt) % 1;
    a.tumble += a.tumbleSpeed * dt;
  }
  for (const rw of state.ribbonWisp) {
    const pulse = rw.side === 'left' ? phrasePulseL : phrasePulseR;
    rw.u = (rw.u + rw.speed * pulse * multBoost * dt) % 1;
  }
}

/**
 * 计算左右两侧局部 S 形旋律走廊内的采样点（与 G-1 预览图构图一致）。
 */
function sampleMelodicPoint(side, u, yBand, curveOffset, leftEdge, rightEdge, W, H, t, swayAmp, swayPhase) {
  const safeLeftW = Math.max(40, leftEdge - 6);
  const safeRightStart = rightEdge + 6;
  const safeRightW = Math.max(40, W - safeRightStart);

  if (side === 'left') {
    const x = -18 + u * (safeLeftW + 18);
    // 左走廊：柔和向下微掠再轻柔抬尾的 S 形旋律弧
    const baseY = (yBand - 0.07 + u * 0.14 + Math.sin(u * Math.PI * 2 + 0.35) * 0.055 + curveOffset) * H;
    const swayY = Math.sin(t * 1.45 + swayPhase + u * 3.1) * swayAmp * H;
    return { x, y: baseY + swayY };
  }
  // 右走廊：自机台右缘轻柔上扬漂过小松绿身旁的 S 形旋律弧
  const x = safeRightStart + u * (safeRightW + 18);
  const baseY = (yBand + 0.06 - u * 0.15 - Math.sin(u * Math.PI * 2 + 0.8) * 0.055 + curveOffset) * H;
  const swayY = Math.sin(t * 1.38 + swayPhase + u * 2.8) * swayAmp * H;
  return { x, y: baseY + swayY };
}

function drawCorridorRibbon(ctx, side, leftEdge, rightEdge, W, H, t, cfg, effAlpha, brightScale) {
  const baseA = cfg.ribbonOpacity * effAlpha * brightScale;
  if (baseA <= 0.01) return;
  const xStart = side === 'left' ? -10 : rightEdge + 2;
  const xEnd = side === 'left' ? leftEdge - 2 : W + 10;
  const spanW = xEnd - xStart;
  if (spanW < 40) return;

  const drawArc = (yShift, phaseOff, glowW, coreW, alphaMul) => {
    const pts = [];
    const segs = 16;
    for (let i = 0; i <= segs; i += 1) {
      const u = i / segs;
      const x = xStart + u * spanW;
      const slope = side === 'left' ? (-0.06 + u * 0.13) : (0.07 - u * 0.15);
      const wave = Math.sin(u * Math.PI * 2.1 - t * 0.72 + phaseOff) * 0.048;
      const y = (yShift + slope + wave) * H;
      pts.push([x, y]);
    }
    ctx.save();
    if ('lineCap' in ctx) ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 1) {
      if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]);
      else ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.globalAlpha = baseA * alphaMul;
    ctx.strokeStyle = cfg.ribbonGlow;
    ctx.lineWidth = glowW;
    ctx.stroke();

    ctx.globalAlpha = baseA * alphaMul * 0.85;
    ctx.strokeStyle = cfg.ribbonCore;
    ctx.lineWidth = coreW;
    ctx.stroke();
    ctx.restore();
  };

  drawArc(side === 'left' ? 0.44 : 0.42, side === 'left' ? 0.2 : 1.8, 12, 1.5, 0.76);
  drawArc(side === 'left' ? 0.56 : 0.53, side === 'left' ? 1.5 : 3.2, 8, 1.0, 0.48);
}

function drawSpriteCell(ctx, img, cellIdx, x, y, sizePx, angle, flipX, scaleY, alpha) {
  if (!img || !img.naturalWidth || !img.naturalHeight || typeof ctx.drawImage !== 'function') return;
  const sw = img.naturalWidth / FEVER_BG_SPRITE_COLS;
  const sh = img.naturalHeight / FEVER_BG_SPRITE_ROWS;
  const col = cellIdx % FEVER_BG_SPRITE_COLS;
  const row = Math.floor(cellIdx / FEVER_BG_SPRITE_COLS);
  const sx = col * sw;
  const sy = row * sh;
  ctx.save();
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.scale(flipX, scaleY);
  ctx.drawImage(img, sx, sy, sw, sh, -sizePx * 0.5, -sizePx * 0.5, sizePx, sizePx);
  ctx.restore();
}

function drawSoftAmbientGlow(ctx, W, H, cfg, effAlpha, brightScale) {
  if (typeof ctx.createRadialGradient !== 'function') return;
  const [lr, lg, lb] = cfg.ambientLeft;
  const [rr, rg, rb] = cfg.ambientRight;
  const aL = cfg.ambientStrength * effAlpha * brightScale;
  const aR = cfg.ambientStrength * 0.9 * effAlpha * brightScale;

  const gL = ctx.createRadialGradient(W * 0.13, H * 0.48, 10, W * 0.13, H * 0.48, Math.max(W, H) * 0.34);
  gL.addColorStop(0, `rgba(${lr}, ${lg}, ${lb}, ${aL})`);
  gL.addColorStop(1, `rgba(${lr}, ${lg}, ${lb}, 0)`);
  ctx.fillStyle = gL;
  ctx.fillRect(0, 0, W, H);

  const gR = ctx.createRadialGradient(W * 0.87, H * 0.44, 10, W * 0.87, H * 0.44, Math.max(W, H) * 0.34);
  gR.addColorStop(0, `rgba(${rr}, ${rg}, ${rb}, ${aR})`);
  gR.addColorStop(1, `rgba(${rr}, ${rg}, ${rb}, 0)`);
  ctx.fillStyle = gR;
  ctx.fillRect(0, 0, W, H);
}

/**
 * 渲染 PC 端 Fever 期间的 G-1 淡雅旋律实体精灵背景（严格裁剪挖空中央打歌机台区域）。
 */
export function renderPcFeverBackground(engine, ctx, geo, W, H, _theme, bgDim, now) {
  if (!engine || !ctx || !geo || geo.isM8) return;
  if (!engine._feverBgState) engine._feverBgState = createPcFeverBgState();
  const state = engine._feverBgState;
  const themeId = engine.playTheme || 'viridis-forest';
  if (state.themeId !== themeId || !Array.isArray(state.actors) || state.actors.length === 0) {
    initThemeActors(state, themeId);
  }

  const effAlpha = engine.feverMult > 1 ? Math.max(state.alpha, 0.78) : state.alpha;
  if (effAlpha <= 0.004) return;

  const cab = geo.cabinet;
  const leftEdge = cab ? cab.upperFrameLeft : geo.outerLeft;
  const rightEdge = cab ? cab.upperFrameRight : geo.outerRight;
  const bgBrightness = 1 - clamp(Number(bgDim) || 0, 0, 1);
  const brightScale = 0.62 + 0.38 * bgBrightness;
  const cfg = resolveThemeConfig(themeId);
  const t = state.time || (Number(now) || 0) * 0.001;
  const spriteImg = getSkinSprite(`fever-bg-${themeId}`, engine._onSpriteReady);

  ctx.save();
  // 逆向裁剪：严格挖空中央上轨机台与按键底座，确保 0 像素侵入打歌区
  if (cab && typeof ctx.clip === 'function') {
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.rect(cab.upperFrameLeft - 2, cab.topMargin - 2, cab.upperFrameW + 4, Math.max(10, cab.highwayBot - cab.topMargin + 4));
    ctx.rect(cab.deckLeft - 2, cab.deckTop - 2, cab.deckW + 4, cab.deckH + 4);
    try {
      ctx.clip('evenodd');
    } catch {
      // 兼容极简 mock Canvas
    }
  }

  // L1：极淡柔和的边缘暖光呼吸（克制不刺眼）
  drawSoftAmbientGlow(ctx, W, H, cfg, effAlpha, brightScale);

  // prefers-reduced-motion：仅呈现 4 枚极淡静止两侧实体精灵，零动画零扫光
  if (engine.reducedMotion) {
    if (spriteImg) {
      const staticSpots = [
        { side: 'left', u: 0.28, y: 0.42, cell: cfg.mainCells[0], size: 38 * cfg.baseScale, ang: -0.18 },
        { side: 'left', u: 0.68, y: 0.56, cell: cfg.mainCells[2], size: 32 * cfg.baseScale, ang: 0.22 },
        { side: 'right', u: 0.26, y: 0.48, cell: cfg.mainCells[1], size: 36 * cfg.baseScale, ang: 0.16 },
        { side: 'right', u: 0.66, y: 0.36, cell: cfg.accentCells[0], size: 24 * cfg.baseScale, ang: -0.12 },
      ];
      for (const s of staticSpots) {
        const pt = sampleMelodicPoint(s.side, s.u, s.y, 0, leftEdge, rightEdge, W, H, 0, 0, 0);
        drawSpriteCell(ctx, spriteImg, s.cell, pt.x, pt.y, s.size, s.ang, s.side === 'right' ? -1 : 1, 1, effAlpha * brightScale * 0.55);
      }
    }
    ctx.restore();
    return;
  }

  // L2：G-1 标志性的极淡双弧 S 形旋律微光丝带（仅在机台左右两侧空白区轻柔蜿蜒）
  if (leftEdge > 48) {
    drawCorridorRibbon(ctx, 'left', leftEdge, rightEdge, W, H, t, cfg, effAlpha, brightScale);
  }
  if (W - rightEdge > 48) {
    drawCorridorRibbon(ctx, 'right', leftEdge, rightEdge, W, H, t, cfg, effAlpha, brightScale);
  }

  if (!spriteImg) {
    ctx.restore();
    return;
  }

  // L2b：伴随旋律弧线轻滑的生图微风丝带笔刷精灵（cell 11）
  for (const rw of state.ribbonWisp) {
    const env = Math.sin(clamp(rw.u, 0, 1) * Math.PI);
    const pt = sampleMelodicPoint(rw.side, rw.u, rw.yBand, 0, leftEdge, rightEdge, W, H, t, 0.015, rw.side === 'left' ? 0 : 1.7);
    const a = effAlpha * brightScale * env * cfg.ribbonOpacity * 1.15;
    if (a > 0.01) {
      drawSpriteCell(ctx, spriteImg, cfg.ribbonCell, pt.x, pt.y, rw.sizePx, rw.side === 'left' ? 0.14 : -0.16, rw.side === 'right' ? -1 : 1, 1, a);
    }
  }

  // L3：生图提取的实体手绘绿叶 / 棱晶 / 金箔音符等主题精灵（按 Fever 阶梯温柔增减）
  const activeTier = Math.max(1, (engine.feverMult || 1) - 1);
  for (const a of state.actors) {
    if (a.tierMin > activeTier + 1 && a.role === 'main') continue;
    if (a.side === 'left' && leftEdge <= 36) continue;
    if (a.side === 'right' && W - rightEdge <= 36) continue;

    // 首尾平滑淡入淡出，保持像旋律一样自然浮现与消散
    const env = Math.pow(Math.sin(clamp(a.u, 0, 1) * Math.PI), 0.72);
    const pt = sampleMelodicPoint(a.side, a.u, a.yBand, a.curveOffset, leftEdge, rightEdge, W, H, t, cfg.swayAmp, a.swayPhase);
    const swayAngle = a.baseAngle + Math.sin(t * a.swayFreq + a.swayPhase) * a.swayAngleAmp;
    // 克制的 3D 翻面缩放（0.68..1.0），让手绘叶脉与纹理全程清晰有实体感
    const scaleY = a.role === 'spark'
      ? (0.78 + 0.22 * Math.sin(t * 2.4 + a.swayPhase))
      : (0.68 + 0.32 * Math.abs(Math.cos(a.tumble)));
    const sparkTwinkle = a.role === 'spark' ? (0.62 + 0.38 * Math.sin(t * 2.8 + a.swayPhase)) : 1;
    const drawAlpha = effAlpha * brightScale * env * a.alphaScale * cfg.maxOpacity * sparkTwinkle;
    if (drawAlpha <= 0.01) continue;

    drawSpriteCell(ctx, spriteImg, a.cell, pt.x, pt.y, a.sizePx, swayAngle, a.flipX, scaleY, drawAlpha);
  }

  ctx.restore();
}
