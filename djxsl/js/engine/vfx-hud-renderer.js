// djxsl/js/engine/vfx-hud-renderer.js
// DJ.xsl 打击粒子、光环波纹、BAD 暗红收缩纹与屏上 HUD / 变速预警渲染模块（可独立热替换）

import { clamp } from '#core/utils';
import { getMobileTheme, getPlayTheme } from '#core/play-themes';
import { drawRoundedRect } from '#engine/canvas-primitives';
import { JUDGE_VISUAL_SPECS, resolveVfxIntensity } from '#engine/judge-config';
import { updatePcFeverBgState } from '#engine/pc-fever-bg-renderer';

export function themeParticleShapes(vfxStyle) {
  if (vfxStyle === 'forest') return ['leaf', 'diamond', 'dot'];
  if (vfxStyle === 'cyber') return ['shard', 'diamond', 'spark'];
  if (vfxStyle === 'arcade') return ['spark', 'diamond', 'dot'];
  if (vfxStyle === 'pixel') return ['pixel'];
  return ['dot', 'spark'];
}

export function triggerHitVfx(engine, note, tier, isCritical = false) {
  const intensity = resolveVfxIntensity(tier, isCritical);
  if (intensity === 'bad') {
    triggerBadVfx(engine, note);
    return;
  }
  const spec = JUDGE_VISUAL_SPECS[intensity] || JUDGE_VISUAL_SPECS.perfect;
  const primary = spec.primary;
  const secondary = spec.secondary;
  const accent = spec.accent;

  const isM8 = engine.chart?.mode === 'M8';
  const countMap = isM8
    ? (engine.reducedMotion
      ? { critical: 2, max: 2, perfect: 2, great: 1, good: 1 }
      : { critical: 6, max: 5, perfect: 5, great: 3, good: 2 })
    : (engine.reducedMotion
      ? { critical: 4, max: 3, perfect: 3, great: 2, good: 1 }
      : { critical: 16, max: 13, perfect: 11, great: 7, good: 3 });
  const mainCount = countMap[intensity] || (isM8 ? 3 : 6);

  spawnParticles(engine, note, primary, mainCount, { intensity, role: 'main' });
  if (!isM8 && !engine.reducedMotion && (intensity === 'critical' || intensity === 'max' || intensity === 'perfect')) {
    spawnParticles(engine, note, secondary, intensity === 'critical' ? 7 : intensity === 'max' ? 5 : 4, { intensity, role: 'accent' });
    if (intensity === 'critical' || intensity === 'max') {
      spawnParticles(engine, note, accent, intensity === 'critical' ? 5 : 3, { intensity, role: 'spark' });
    }
  }
  spawnHitFlare(engine, note, primary, intensity === 'critical' || intensity === 'max' || intensity === 'perfect', {
    intensity,
    secondaryColor: secondary,
    accentColor: accent,
  });
}

export function triggerBadVfx(engine, note) {
  if (!note) return;
  const isM8 = engine.chart?.mode === 'M8';
  const spec = JUDGE_VISUAL_SPECS.bad;
  spawnParticles(engine, note, spec.primary, engine.reducedMotion ? 1 : (isM8 ? 2 : 4), { intensity: 'bad', role: 'bad' });
  spawnHitFlare(engine, note, spec.primary, false, {
    intensity: 'bad',
    secondaryColor: spec.secondary,
    accentColor: spec.accent,
  });
}

export function spawnParticles(engine, laneOrNote, color, count = 8, options = {}) {
  if (!engine.canvas) return;
  const rect = engine._getStageRect();
  if (!rect || rect.width < 10 || rect.height < 10) return;
  const persp = engine.computePerspectiveConfig(rect.width, rect.height);
  const geo = engine.getTrackGeometry(persp.planeW, persp.planeH, persp);
  const cx = engine._laneCenterX(laneOrNote, geo);
  const lane = laneOrNote && typeof laneOrNote === 'object' ? laneOrNote.lane : laneOrNote;
  const span = laneOrNote && typeof laneOrNote === 'object' && geo.isM8 ? Math.max(1, Number(laneOrNote.span) || 1) : 1;
  const isSide = lane === 'L' || lane === 'R';
  const themeObj = getPlayTheme(engine.playTheme);
  const vfxStyle = themeObj.palette.vfxStyle || themeObj.gearStyle || 'forest';
  const shapes = engine._themeParticleShapes(vfxStyle);
  const role = options.role || 'main';
  const intensity = options.intensity || 'perfect';
  const isHoldSpark = role === 'hold';
  const isBadShard = role === 'bad' || intensity === 'bad';
  const isMinimal = vfxStyle === 'minimal';

  const maxPool = engine.reducedMotion ? 60 : 180;
  if (engine.particles.length > maxPool) {
    engine.particles.splice(0, engine.particles.length - maxPool);
  }

  const spreadW = geo.isM8
    ? Math.min(geo.laneW * 0.42, 26)
    : (isSide ? geo.sideW * 0.5 : geo.laneW * span * 0.46);
  const speedScale = intensity === 'critical' ? 1.24
    : intensity === 'max' ? 1.14
      : intensity === 'perfect' ? 1.05
        : intensity === 'great' ? 0.85
          : 0.64;

  for (let i = 0; i < count; i++) {
    let ang;
    let spd;
    let life;
    let size;
    let shape;

    if (isBadShard) {
      // BAD 暗红下坠碎屑：向下方及两侧短促坠落，绝不向上喷发与正向打击混淆
      ang = Math.PI * (0.18 + Math.random() * 0.64);
      spd = geo.isM8 ? (36 + Math.random() * 44) : (55 + Math.random() * 75);
      life = engine.reducedMotion ? (geo.isM8 ? 0.12 : 0.14) : (geo.isM8 ? 0.18 + Math.random() * 0.06 : 0.24 + Math.random() * 0.08);
      size = geo.isM8 ? (2.4 + Math.random() * 1.3) : (3.6 + Math.random() * 2.4);
      shape = 'shard';
    } else if (isHoldSpark) {
      // Hold 持续升腾火花：窄角轻柔上飘，绝不挡谱
      ang = -Math.PI * (0.34 + Math.random() * 0.32);
      spd = (geo.isM8 ? (36 + Math.random() * 44) : (65 + Math.random() * 95)) * (isMinimal ? 0.72 : 1);
      life = geo.isM8 ? (0.16 + Math.random() * 0.08) : (0.22 + Math.random() * 0.14);
      size = geo.isM8
        ? (2.0 + Math.random() * 1.2)
        : (isMinimal ? 2.5 + Math.random() * 1.5 : 3.2 + Math.random() * 2.6);
      shape = vfxStyle === 'pixel' ? 'pixel' : (vfxStyle === 'forest' && Math.random() < 0.35 ? 'leaf' : 'spark');
    } else {
      // 打击爆裂：偏向两侧与斜上方喷射（避开正上方密集未来落点）
      const goLeft = i % 2 === 0;
      const sideBand = Math.random() < 0.72;
      if (sideBand) {
        ang = goLeft
          ? -Math.PI * (0.72 + Math.random() * 0.26)
          : -Math.PI * (0.02 + Math.random() * 0.26);
      } else {
        ang = -Math.PI * (0.28 + Math.random() * 0.44);
      }
      spd = (geo.isM8 ? (48 + Math.random() * 64) : (95 + Math.random() * 175)) * speedScale * (isMinimal ? 0.75 : 1);
      life = geo.isM8
        ? (engine.reducedMotion ? 0.12 : 0.16 + Math.random() * 0.08)
        : (engine.reducedMotion ? 0.16 : (role === 'spark' ? 0.22 : 0.28) + Math.random() * 0.14);
      size = geo.isM8
        ? (2.0 + Math.random() * 1.5)
        : (isMinimal
          ? 2.8 + Math.random() * 2.0
          : (role === 'accent' ? 4.2 + Math.random() * 3.0 : (intensity === 'good' ? 3.0 + Math.random() * 1.8 : 4.5 + Math.random() * 4.0)));
      shape = geo.isM8
        ? (intensity === 'good' ? 'dot' : (i % 2 === 0 ? 'diamond' : 'dot'))
        : (role === 'spark'
          ? (vfxStyle === 'pixel' ? 'pixel' : 'spark')
          : (intensity === 'good' ? 'dot' : shapes[Math.floor(Math.random() * shapes.length)]));
    }

    engine.particles.push({
      x: cx + (Math.random() - 0.5) * spreadW,
      y: geo.judgeY + (Math.random() - 0.5) * 4,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd,
      life,
      maxLife: life,
      size,
      color,
      shape,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * (shape === 'leaf' ? 9 : 6),
      drag: isBadShard ? 2.4 : isHoldSpark ? 2.2 : (vfxStyle === 'arcade' ? 3.2 : 4.0),
      gravity: isBadShard ? 340 : isHoldSpark ? -45 : (shape === 'leaf' ? 140 : 280),
      alphaMul: isBadShard ? 0.85 : (isMinimal ? 0.62 : 1),
    });
  }
}

export function spawnHitFlare(engine, laneOrNote, color, isDouble = false, options = {}) {
  if (!engine.canvas) return;
  const rect = engine._getStageRect();
  if (!rect || rect.width < 10 || rect.height < 10) return;
  const persp = engine.computePerspectiveConfig(rect.width, rect.height);
  const geo = engine.getTrackGeometry(persp.planeW, persp.planeH, persp);
  const cx = engine._laneCenterX(laneOrNote, geo);
  const lane = laneOrNote && typeof laneOrNote === 'object' ? laneOrNote.lane : laneOrNote;
  const span = laneOrNote && typeof laneOrNote === 'object' && geo.isM8 ? Math.max(1, Number(laneOrNote.span) || 1) : 1;
  const isSide = lane === 'L' || lane === 'R';
  const themeObj = getPlayTheme(engine.playTheme);
  const vfxStyle = themeObj.palette.vfxStyle || themeObj.gearStyle || 'forest';
  const intensity = options.intensity || (isDouble ? 'critical' : 'perfect');
  const maxFlares = engine.reducedMotion ? 10 : 28;
  if (engine.hitFlares.length > maxFlares) {
    engine.hitFlares.splice(0, engine.hitFlares.length - maxFlares);
  }

  const durMap = geo.isM8
    ? (engine.reducedMotion
      ? { critical: 0.13, max: 0.12, perfect: 0.12, great: 0.10, good: 0.09, bad: 0.12 }
      : { critical: 0.21, max: 0.19, perfect: 0.19, great: 0.16, good: 0.13, bad: 0.17 })
    : (engine.reducedMotion
      ? { critical: 0.16, max: 0.15, perfect: 0.14, great: 0.12, good: 0.10, bad: 0.14 }
      : { critical: 0.28, max: 0.25, perfect: 0.23, great: 0.19, good: 0.15, bad: 0.22 });
  // 手游 M8 打击光环封顶为单轨紧凑尺寸，避免宽键（span=2/3）炸出遮屏大光团
  const flareLaneW = geo.isM8
    ? Math.min(geo.laneW * 0.72, 46)
    : (isSide ? geo.sideW : geo.laneW * Math.min(2, span));
  const maxSizeBase = geo.isM8
    ? flareLaneW
    : (isSide ? geo.sideW * 0.96 : geo.laneW * Math.min(2, span) * 0.88);
  const sizeMul = intensity === 'critical' ? 1.24
    : intensity === 'max' ? 1.12
      : intensity === 'perfect' ? 1.04
        : intensity === 'great' ? 0.86
          : intensity === 'bad' ? 0.78
            : 0.66;
  const isDoubleRing = intensity === 'critical' || intensity === 'max' || intensity === 'perfect';

  engine.hitFlares.push({
    x: cx,
    y: geo.judgeY,
    color,
    secondaryColor: options.secondaryColor || '#fef3c7',
    accentColor: options.accentColor || '#ffffff',
    vfxStyle,
    intensity,
    isM8: geo.isM8,
    double: isDoubleRing,
    life: durMap[intensity] || (geo.isM8 ? 0.17 : 0.22),
    maxLife: durMap[intensity] || (geo.isM8 ? 0.17 : 0.22),
    maxSize: maxSizeBase * sizeMul,
    laneW: flareLaneW,
  });
}

export function updateVisualEffects(engine, dtSec) {
  updatePcFeverBgState(engine, dtSec);
  // 持续按住 Hold / Side Hold 时按节拍升腾主题色细火花
  engine._holdParticleAcc += dtSec;
  const emitHoldSpark = engine._holdParticleAcc >= (engine.reducedMotion ? 0.14 : 0.048);
  if (emitHoldSpark) engine._holdParticleAcc = 0;

  if (emitHoldSpark && engine.activeHolds.size > 0) {
    const theme = getPlayTheme(engine.playTheme).palette;
    for (const hold of engine.activeHolds.values()) {
      if (!hold?.holding) continue;
      const isSideHold = hold.type === 'side_hold' || hold.lane === 'L' || hold.lane === 'R';
      const sparkColor = isSideHold ? (theme.sideNoteEdge || '#fde68a') : (theme.holdEdge || '#72f0dc');
      spawnParticles(engine, hold, sparkColor, engine.reducedMotion ? 1 : 2, { role: 'hold', intensity: 'great' });
    }
  }

  // 更新按键光束衰减
  for (const [lane, alpha] of engine.laneFlash.entries()) {
    const next = alpha - dtSec * (engine.reducedMotion ? 6.2 : 4.4);
    if (next <= 0) engine.laneFlash.delete(lane);
    else engine.laneFlash.set(lane, next);
  }

  // Combo 弹性缩放衰减
  if (engine.comboPulse > 0) {
    engine.comboPulse = Math.max(0, engine.comboPulse - dtSec * 5.2);
  }

  // 冲击波与星芒光波衰减
  for (let i = engine.hitFlares.length - 1; i >= 0; i--) {
    const f = engine.hitFlares[i];
    f.life -= dtSec;
    if (f.life <= 0) engine.hitFlares.splice(i, 1);
  }

  // 更新打击粒子（含空气阻力、重力与自转）
  for (let i = engine.particles.length - 1; i >= 0; i--) {
    const p = engine.particles[i];
    p.life -= dtSec;
    const damp = Math.max(0, 1 - (p.drag || 3.2) * dtSec);
    p.vx *= damp;
    p.vy *= damp;
    p.x += p.vx * dtSec;
    p.y += p.vy * dtSec;
    p.vy += (p.gravity ?? 260) * dtSec;
    p.angle = (p.angle || 0) + (p.spin || 0) * dtSec;
    if (p.life <= 0) engine.particles.splice(i, 1);
  }
}

export function renderScreenHud(engine, hudCtx, hudW, hudH, centerX, hudJudgeY, songMs, now, barWidth) {
  if (!hudCtx) return;
  hudCtx.save();
  hudCtx.textAlign = 'center';
  hudCtx.textBaseline = 'middle';

  // 判定、Combo、RATE 准确率焦点（参考 DJMAX Respect V 居中布局）
  const isCompactHud = hudH < 520;
  const isM8Hud = engine.chart?.mode === 'M8';
  const isPcGear = !isM8Hud && !isCompactHud;
  const comboY = isCompactHud ? Math.max(96, hudJudgeY - Math.round(hudH * 0.44)) : hudJudgeY - 210;
  const comboSubY = isCompactHud ? comboY + 26 : hudJudgeY - 178;
  const rateY = isPcGear ? hudJudgeY - 138 : hudJudgeY - 136;
  const judgeYPop = isM8Hud
    ? Math.max(comboSubY + 32, hudJudgeY - 72)
    : (isCompactHud ? Math.max(comboSubY + 28, hudJudgeY - 82) : hudJudgeY - 104);
  const diffYPop = isCompactHud ? judgeYPop + 18 : hudJudgeY - 76;
  const barY = isCompactHud ? Math.max(diffYPop + 20, hudJudgeY - 38) : hudJudgeY - 52;
  const readyY = isCompactHud ? Math.max(76, comboY - 36) : hudJudgeY - 262;
  const { rate } = engine.computeMetrics();

  if (engine.combo > 0) {
    const mComboPal = engine.chart?.mode === 'M8' ? getMobileTheme(engine.mobileTheme).palette : null;
    const comboCol = mComboPal
      ? (engine.feverMult > 1 ? mComboPal.comboFeverColor : mComboPal.comboColor)
      : (engine.feverMult > 1 ? '#f6c95b' : '#f4f7e4');
    const comboShadow = mComboPal?.noteStyle === 'halo-glass' ? 'rgba(15, 37, 64, 0.72)' : 'rgba(12, 18, 12, 0.85)';
    const pulseEase = engine.comboPulse * engine.comboPulse;
    const scale = 1 + pulseEase * (engine.reducedMotion ? 0.08 : 0.22);
    hudCtx.save();
    hudCtx.translate(centerX, comboY);
    hudCtx.scale(scale, scale);
    hudCtx.fillStyle = comboCol;
    hudCtx.shadowColor = comboShadow;
    hudCtx.shadowBlur = 10;
    hudCtx.font = isCompactHud ? '900 36px ui-monospace, Menlo, monospace' : '900 42px ui-monospace, Menlo, monospace';
    hudCtx.fillText(String(engine.combo), 0, 0);
    hudCtx.restore();

    hudCtx.save();
    hudCtx.font = '700 11px ui-monospace, Menlo, monospace';
    hudCtx.fillStyle = comboCol;
    hudCtx.shadowColor = comboShadow;
    hudCtx.shadowBlur = 6;
    hudCtx.fillText(engine.feverMult > 1 ? `COMBO · FEVER ${engine.feverMult}X` : 'COMBO', centerX, comboSubY);
    hudCtx.restore();
  }

  if (isPcGear && (engine.running || engine.judgedUnits > 0)) {
    hudCtx.save();
    hudCtx.font = '700 13px ui-monospace, Menlo, monospace';
    hudCtx.fillStyle = 'rgba(253, 247, 216, 0.92)';
    hudCtx.shadowColor = 'rgba(10, 16, 10, 0.85)';
    hudCtx.shadowBlur = 6;
    hudCtx.fillText(`RATE  ${rate.toFixed(2)}%`, centerX, rateY);
    hudCtx.restore();
  }

  if (engine.judgePop) {
    const age = (now - engine.judgePop.born) / 1000;
    if (age < 0.65) {
      const rawText = String(engine.judgePop.text || '');
      const kind = engine.judgePop.tierKind
        || (rawText === 'CRITICAL!' ? 'critical'
          : rawText.startsWith('MAX') ? 'max'
            : rawText.startsWith('PERFECT') ? 'perfect'
              : rawText.startsWith('GREAT') ? 'great'
                : rawText.startsWith('GOOD') ? 'good'
                  : rawText === 'SIDE MISS' ? 'sideMiss'
                    : 'bad');
      const spec = JUDGE_VISUAL_SPECS[kind] || JUDGE_VISUAL_SPECS.perfect;
      const easeOut = 1 - Math.pow(1 - Math.min(1, age / 0.24), 3);

      let popScale = 1;
      let dx = 0;
      let dy = 0;
      let glowBlur = 10;

      if (engine.reducedMotion) {
        if (kind === 'bad') dy = Math.min(1, age / 0.26) * 4;
        else if (kind === 'sideMiss') dy = Math.min(1, age / 0.26) * 3;
        glowBlur = kind === 'good' ? 6 : 10;
      } else if (kind === 'critical') {
        const t = Math.min(1, age / 0.095);
        popScale = age < 0.095 ? 1.34 - t * 0.34 : 1;
        dy = -8 * easeOut;
        glowBlur = 16;
      } else if (kind === 'max') {
        const t = Math.min(1, age / 0.092);
        popScale = age < 0.092 ? 1.28 - t * 0.28 : 1;
        dy = -7 * easeOut;
        glowBlur = 15;
      } else if (kind === 'perfect') {
        const t = Math.min(1, age / 0.09);
        popScale = age < 0.09 ? 1.25 - t * 0.25 : 1;
        dy = -6 * easeOut;
        glowBlur = 14;
      } else if (kind === 'great') {
        const t = Math.min(1, age / 0.08);
        popScale = age < 0.08 ? 1.14 - t * 0.14 : 1;
        dy = -2 * easeOut;
        glowBlur = 10;
      } else if (kind === 'good') {
        const t = Math.min(1, age / 0.065);
        popScale = age < 0.065 ? 1.05 - t * 0.05 : 1;
        dy = 0;
        glowBlur = 6;
      } else if (kind === 'bad') {
        const damp = Math.max(0, 1 - age / 0.24);
        dx = Math.sin(age * 55) * 6.5 * damp;
        dy = Math.min(1, age / 0.26) * 8;
        popScale = 0.96;
        glowBlur = 10;
      } else if (kind === 'sideMiss') {
        dy = Math.min(1, age / 0.26) * 5;
        glowBlur = 8;
      }

      const judgeAlpha = age < 0.36 ? 1.0 : Math.max(0, 1 - (age - 0.36) / 0.29);
      hudCtx.save();
      hudCtx.globalAlpha = judgeAlpha;
      hudCtx.translate(centerX + dx, judgeYPop + dy);
      hudCtx.scale(popScale, popScale);
      hudCtx.font = isPcGear
        ? '900 32px ui-monospace, Menlo, monospace'
        : (isM8Hud ? '900 26px ui-monospace, Menlo, monospace' : '900 22px ui-monospace, Menlo, monospace');
      hudCtx.lineWidth = isPcGear ? 4.4 : 3.4;
      hudCtx.strokeStyle = 'rgba(6, 10, 8, 0.92)';
      if ('lineJoin' in hudCtx) hudCtx.lineJoin = 'round';
      hudCtx.strokeText(rawText, 0, 0);

      let textFill = engine.judgePop.color || spec.color;
      if (typeof hudCtx.createLinearGradient === 'function') {
        const halfH = isPcGear ? 18 : 14;
        const grad = hudCtx.createLinearGradient(0, -halfH, 0, halfH);
        grad.addColorStop(0, engine.judgePop.gradTop || spec.gradTop);
        grad.addColorStop(0.52, engine.judgePop.gradMid || spec.gradMid);
        grad.addColorStop(1, engine.judgePop.gradBot || spec.gradBot);
        textFill = grad;
      }
      hudCtx.fillStyle = textFill;
      hudCtx.shadowColor = engine.judgePop.glowColor || spec.glow;
      hudCtx.shadowBlur = glowBlur;
      hudCtx.fillText(rawText, 0, 0);
      hudCtx.restore();
      if (!isM8Hud && engine.judgePop.diffText) {
        hudCtx.globalAlpha = judgeAlpha;
        hudCtx.font = '700 12px ui-monospace, Menlo, monospace';
        hudCtx.fillStyle = engine.judgePop.diffColor || '#eef3e6';
        hudCtx.fillText(engine.judgePop.diffText, centerX, diffYPop);
        hudCtx.globalAlpha = 1;
      }
    }
  }

  // PC 开局前 3.5 秒柔和键位提示（随后平滑淡出）
  if (isPcGear && engine.running && songMs < 1500) {
    const fade = songMs < 500 ? 0.92 : Math.max(0, (1500 - songMs) / 1000) * 0.92;
    if (fade > 0.02) {
      const laneKeys = engine.getKeyLabels(engine.chart?.mode || '4B');
      const sideKeys = engine.getSideKeyLabels();
      const hintY = hudJudgeY - 26;
      hudCtx.save();
      hudCtx.globalAlpha = fade;
      hudCtx.font = '700 11px ui-monospace, Menlo, monospace';
      hudCtx.fillStyle = '#fef3c7';
      hudCtx.shadowColor = 'rgba(0,0,0,0.9)';
      hudCtx.shadowBlur = 6;
      hudCtx.fillText(`SIDE [${sideKeys[0]}]   MAIN [${laneKeys.join(' ')}]   SIDE [${sideKeys[1]}]`, centerX, hintY);
      hudCtx.restore();
    }
  }

  // 中心 ±100ms 实时误差刻度条（仅 PC 端展示；手机端 M8 精简为纯主评价）
  if (!isM8Hud && (engine.running || engine.errorHistory.length > 0)) {
    const barW = Math.min(180, Math.max(120, barWidth));
    hudCtx.fillStyle = 'rgba(12, 18, 14, 0.72)';
    hudCtx.fillRect(centerX - barW / 2, barY - 4, barW, 8);
    hudCtx.fillStyle = 'rgba(100, 210, 255, 0.28)';
    hudCtx.fillRect(centerX - barW / 2, barY - 1, barW / 2, 2);
    hudCtx.fillStyle = 'rgba(255, 158, 100, 0.28)';
    hudCtx.fillRect(centerX, barY - 1, barW / 2, 2);
    hudCtx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    hudCtx.fillRect(centerX - 1, barY - 6, 2, 12);

    for (const tick of engine.errorHistory) {
      const age = (now - tick.born) / 3600;
      if (age >= 1) continue;
      const norm = clamp(tick.ms / 100, -1, 1);
      const tx = centerX + norm * (barW / 2 - 2);
      hudCtx.globalAlpha = Math.max(0.08, (1 - age) * 0.78);
      hudCtx.fillStyle = tick.color;
      hudCtx.fillRect(tx - 1, barY - 5, 2, 10);
    }
    if (engine.lastErrorMs !== null && engine.errorHistory.length > 0) {
      const last = engine.errorHistory[engine.errorHistory.length - 1];
      const age = (now - last.born) / 1000;
      if (age < 1.2) {
        const norm = clamp(last.ms / 100, -1, 1);
        const tx = centerX + norm * (barW / 2 - 2);
        hudCtx.globalAlpha = Math.max(0, 1 - age / 1.2);
        hudCtx.fillStyle = last.color;
        hudCtx.beginPath();
        hudCtx.arc(tx, barY, 3.2, 0, Math.PI * 2);
        hudCtx.fill();
      }
    }
    hudCtx.globalAlpha = 1;
  }

  // 顶部进度条（适配浅色森系背景）
  if (engine.chart && engine.chart.durationMs > 0) {
    const prog = Math.max(0, Math.min(1, songMs / engine.chart.durationMs));
    hudCtx.fillStyle = 'rgba(61, 70, 48, 0.14)';
    hudCtx.fillRect(0, 0, hudW, 4);
    const progGrad = hudCtx.createLinearGradient(0, 0, Math.max(1, hudW * prog), 0);
    if (engine.feverMult > 1) {
      progGrad.addColorStop(0, '#d49a2a');
      progGrad.addColorStop(1, '#f6c95b');
    } else {
      progGrad.addColorStop(0, '#8a9a4e');
      progGrad.addColorStop(1, '#b6d164');
    }
    hudCtx.fillStyle = progGrad;
    hudCtx.fillRect(0, 0, hudW * prog, 4);
  }

  // 同步歌词字幕：PC 端已移至机台左侧独立毛玻璃歌词卡（零遮挡轨道）；此处仅手机横屏 M8 绘制悬浮胶囊
  if (engine.chart?.mode === 'M8' && engine.showLyrics && (engine.lyricsLine?.currentText || engine.lyricsLine?.nextText)) {
    const lyText = engine.lyricsLine.currentText || `♪ ${engine.lyricsLine.nextText}`;
    const lyY = isCompactHud ? Math.max(46, Math.round(hudH * 0.145)) : Math.max(36, Math.round(hudH * 0.082));
    hudCtx.save();
    hudCtx.font = isCompactHud ? '600 13px "PingFang SC", "Microsoft YaHei", sans-serif' : '600 14.5px "PingFang SC", "Microsoft YaHei", sans-serif';
    const maxLyW = Math.min(hudW - 64, isCompactHud ? 520 : 460);
    let shown = lyText;
    if (hudCtx.measureText && hudCtx.measureText(shown).width > maxLyW - 24) {
      while (shown.length > 4 && hudCtx.measureText(shown + '…').width > maxLyW - 24) {
        shown = shown.slice(0, -1);
      }
      shown += '…';
    }
    const tw = hudCtx.measureText ? Math.min(maxLyW, hudCtx.measureText(shown).width + 26) : 220;
    const mLyricTheme = getMobileTheme(engine.mobileTheme).palette;
    hudCtx.globalAlpha = engine.lyricsLine.currentText ? 1 : 0.72;
    hudCtx.fillStyle = mLyricTheme?.lyricBg || 'rgba(12, 18, 14, 0.52)';
    drawRoundedRect(hudCtx, centerX - tw * 0.5, lyY - 13, tw, 26, 13);
    hudCtx.fill();
    hudCtx.strokeStyle = mLyricTheme?.lyricBorder || 'rgba(214, 182, 101, 0.32)';
    hudCtx.lineWidth = 1;
    hudCtx.stroke();
    hudCtx.fillStyle = mLyricTheme?.lyricText || 'rgba(253, 247, 216, 0.94)';
    hudCtx.textAlign = 'center';
    hudCtx.textBaseline = 'middle';
    hudCtx.fillText(shown, centerX, lyY + 0.5);
    hudCtx.restore();
  }

  // Lead-in 准备倒计时提示
  if (engine.running && songMs < 0) {
    hudCtx.fillStyle = 'rgba(238, 243, 230, 0.94)';
    hudCtx.shadowColor = 'rgba(18, 25, 16, 0.72)';
    hudCtx.shadowBlur = 8;
    hudCtx.font = '800 20px ui-monospace, Menlo, monospace';
    hudCtx.fillText(`READY · ${Math.ceil(Math.abs(songMs) / 1000)}`, centerX, readyY);
  }

  // SOFLAN 变速前置醒目双层预警横幅（PC 与手机 M8 共用平面 HUD 层，默认提前 1.8s，支持玩家自调 0.5s–5.0s）
  if (engine._scrollSegments && engine._scrollSegments.length > 1) {
    const visualSongMs = songMs - (Number(engine.userOffsetMs) || 0);
    const leadMs = clamp(Number(engine.scrollWarnLeadMs) || 1800, 500, 5000);
    const upcoming = engine.getUpcomingScrollChange(visualSongMs, leadMs);
    const curMult = engine.getScrollMultAt(visualSongMs);
    if (upcoming) {
      const isSlow = upcoming.speedMult < upcoming.prevMult;
      if (engine.running && !engine.paused && engine._lastScrollWarnTimeMs !== upcoming.timeMs) {
        engine._lastScrollWarnTimeMs = upcoming.timeMs;
        engine.playScrollWarningCue(isSlow);
      }
      const prog = clamp(upcoming.dt / leadMs, 0, 1);
      const pulse = engine.reducedMotion ? 1 : 0.9 + 0.1 * Math.sin(now * 0.016);
      const arrow = isSlow ? '▼▼▼' : '▲▲▲';
      const secLeft = (upcoming.dt / 1000).toFixed(1);
      const titleTxt = `⚡ 变速预警 · ${secLeft}s 后${isSlow ? '减速' : '加速'}`;
      const tag = upcoming.label || (isSlow ? 'SLOW' : 'SPEED UP');
      const subTxt = `${upcoming.prevMult.toFixed(2)}× → ${upcoming.speedMult.toFixed(2)}×  (${tag})`;
      const pillW = Math.min(Math.max(246, hudW * 0.48), 320);
      const pillH = 48;
      const pillX = centerX - pillW * 0.5;
      const pillY = Math.max(16, Math.min(hudH * 0.14, 78));
      hudCtx.save();
      hudCtx.globalAlpha = pulse;
      if (!engine.reducedMotion) {
        hudCtx.shadowColor = isSlow ? 'rgba(56, 189, 248, 0.58)' : 'rgba(251, 146, 60, 0.66)';
        hudCtx.shadowBlur = 18;
      }
      hudCtx.fillStyle = isSlow ? 'rgba(10, 32, 50, 0.95)' : 'rgba(58, 22, 12, 0.95)';
      hudCtx.strokeStyle = isSlow ? '#7dd3fc' : '#fdba74';
      hudCtx.lineWidth = 2.2;
      if (typeof hudCtx.roundRect === 'function') {
        hudCtx.beginPath();
        hudCtx.roundRect(pillX, pillY, pillW, pillH, 12);
        hudCtx.fill();
        hudCtx.stroke();
      } else {
        hudCtx.fillRect(pillX, pillY, pillW, pillH);
        hudCtx.strokeRect(pillX, pillY, pillW, pillH);
      }
      hudCtx.shadowBlur = 0;
      // 底部倒计时收缩进度条
      const barPad = 12;
      const barMaxW = pillW - barPad * 2;
      hudCtx.fillStyle = 'rgba(255,255,255,0.18)';
      hudCtx.fillRect(pillX + barPad, pillY + pillH - 6, barMaxW, 3.5);
      hudCtx.fillStyle = isSlow ? '#7dd3fc' : '#fb923c';
      hudCtx.fillRect(pillX + barPad, pillY + pillH - 6, barMaxW * prog, 3.5);
      // 左右动态三箭头 + 居中双行醒目文案
      hudCtx.textAlign = 'center';
      hudCtx.textBaseline = 'middle';
      hudCtx.fillStyle = isSlow ? '#bae6fd' : '#fed7aa';
      hudCtx.font = '900 10.5px ui-monospace, Menlo, monospace';
      hudCtx.fillText(arrow, pillX + 24, pillY + pillH * 0.44);
      hudCtx.fillText(arrow, pillX + pillW - 24, pillY + pillH * 0.44);
      hudCtx.fillStyle = isSlow ? '#f0f9ff' : '#fff7ed';
      hudCtx.font = '900 13.5px "Microsoft YaHei", ui-monospace, Menlo, monospace';
      hudCtx.fillText(titleTxt, centerX, pillY + 15, pillW - 72);
      hudCtx.fillStyle = isSlow ? '#7dd3fc' : '#fdba74';
      hudCtx.font = '700 10.5px ui-monospace, Menlo, monospace';
      hudCtx.fillText(subTxt, centerX, pillY + 31, pillW - 72);
      hudCtx.restore();
    } else if (Math.abs(curMult - 1) >= 0.02) {
      const isSlow = curMult < 1;
      const badgeW = 92;
      const badgeH = 22;
      const bx = centerX - badgeW * 0.5;
      const by = Math.max(14, Math.min(hudH * 0.075, 40)) - badgeH * 0.5;
      hudCtx.save();
      hudCtx.fillStyle = isSlow ? 'rgba(10, 32, 50, 0.84)' : 'rgba(58, 22, 12, 0.86)';
      hudCtx.strokeStyle = isSlow ? 'rgba(125, 211, 252, 0.85)' : 'rgba(253, 186, 116, 0.88)';
      hudCtx.lineWidth = 1.25;
      if (typeof hudCtx.roundRect === 'function') {
        hudCtx.beginPath();
        hudCtx.roundRect(bx, by, badgeW, badgeH, 999);
        hudCtx.fill();
        hudCtx.stroke();
      } else {
        hudCtx.fillRect(bx, by, badgeW, badgeH);
      }
      hudCtx.fillStyle = isSlow ? '#bae6fd' : '#fed7aa';
      hudCtx.font = '800 11.5px ui-monospace, Menlo, monospace';
      hudCtx.textAlign = 'center';
      hudCtx.textBaseline = 'middle';
      hudCtx.fillText(`SV ×${curMult.toFixed(2)}`, centerX, by + badgeH * 0.5 + 0.5);
      hudCtx.restore();
    }
  }
  hudCtx.restore();
}
