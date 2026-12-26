// djxsl/js/engine/gear-renderer.js
// DJ.xsl PC 机台框体、6 套差异化底座、键帽标签与非直管 Fever 侧翼渲染模块（可独立热替换）

import { clamp } from '#core/utils';
import { getDeckStyle } from '#core/play-themes';
import {
  drawHorizontal3Slice,
  drawRoundedRect,
  drawVertical3Slice,
  getSkinSprite,
  traceChamferRect,
} from '#engine/canvas-primitives';

export function drawGearUpperFrame(engine, ctx, geo, theme, themeObj, isFever, now) {
  const cab = geo.cabinet;
  if (!cab) return;
  const frameStyle = themeObj.frameStyle || 'forest';
  const fl = cab.fl || {};
  const hasGrad = typeof ctx.createLinearGradient === 'function';
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';
  const frameLeft = cab.upperFrameLeft;
  const frameRight = cab.upperFrameRight;
  const frameW = cab.upperFrameW;
  const topY = cab.topMargin;
  const crownH = cab.crownH;
  const trackTop = cab.trackTop;
  const highwayBot = cab.highwayBot;
  const overhang = cab.crownOverhang || 0;
  const bw = cab.bezelW;
  const highH = Math.max(40, highwayBot - trackTop);

  // 1. 外轮廓阴影与主题一体化上轨机身 + 顶冠
  ctx.save();
  if (frameStyle === 'tablet') {
    // 学院平板一体化珍珠白外壳（自顶部包裹至底座最底端）
    const totalH = Math.max(120, cab.deckBot - topY);
    const cut = cab.isNarrowPreview ? 12 : 18;
    ctx.save();
    ctx.shadowColor = isFever ? 'rgba(244, 114, 182, 0.55)' : 'rgba(56, 189, 248, 0.35)';
    ctx.shadowBlur = 24;
    traceChamferRect(ctx, frameLeft - 2, topY, frameW + 4, totalH, cut, cut);
    if (hasGrad) {
      const tg = ctx.createLinearGradient(frameLeft, topY, frameRight, cab.deckBot);
      tg.addColorStop(0, '#f4fbff');
      tg.addColorStop(0.5, '#e2f2fa');
      tg.addColorStop(1, '#cbe6f5');
      ctx.fillStyle = tg;
    } else {
      ctx.fillStyle = '#e8f4fc';
    }
    ctx.fill();
    ctx.restore();
    traceChamferRect(ctx, frameLeft - 2, topY, frameW + 4, totalH, cut, cut);
    ctx.strokeStyle = isFever ? '#f472b6' : '#38bdf8';
    ctx.lineWidth = 2.0;
    ctx.stroke();

    // 顶部粉色/冰青装饰凹槽与四角微螺丝
    const notchW = Math.min(82, frameW * 0.22);
    ctx.fillStyle = '#f9a8d4';
    drawRoundedRect(ctx, frameLeft + frameW * 0.5 - notchW * 0.5, topY + 3, notchW, 4, 2);
    ctx.fill();
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(frameLeft + bw * 0.45, topY + crownH + 14, 3, Math.min(48, highH * 0.14));
    ctx.fillRect(frameRight - bw * 0.45 - 3, topY + crownH + 14, 3, Math.min(48, highH * 0.14));
    ctx.fillStyle = '#f9a8d4';
    ctx.fillRect(frameLeft + bw * 0.45, highwayBot - 44, 3, 28);
    ctx.fillRect(frameRight - bw * 0.45 - 3, highwayBot - 44, 3, 28);
    // 屏幕内嵌凹槽边框
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.52)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(geo.outerLeft - 2, trackTop - 2, geo.outerWidth + 4, highH + 4);
    // 顶部内螺丝
    ctx.fillStyle = '#94a3b8';
    for (const [rx, ry] of [
      [frameLeft + 9, topY + 11], [frameRight - 9, topY + 11],
      [frameLeft + 9, highwayBot - 4], [frameRight - 9, highwayBot - 4],
    ]) {
      ctx.beginPath();
      ctx.arc(rx, ry, 2.0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (frameStyle === 'mecha') {
    // 重装街机八角切角钢灰装甲上框
    const cut = cab.isNarrowPreview ? 14 : 22;
    ctx.save();
    ctx.shadowColor = isFever ? 'rgba(245, 158, 11, 0.45)' : 'rgba(6, 10, 14, 0.68)';
    ctx.shadowBlur = 24;
    traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, cut);
    if (hasGrad) {
      const mg = ctx.createLinearGradient(frameLeft, topY, frameRight, topY);
      mg.addColorStop(0, '#475569');
      mg.addColorStop(0.18, '#334155');
      mg.addColorStop(0.5, '#1e293b');
      mg.addColorStop(0.82, '#334155');
      mg.addColorStop(1, '#475569');
      ctx.fillStyle = mg;
    } else {
      ctx.fillStyle = '#2d3440';
    }
    ctx.fill();
    ctx.restore();
    traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, cut);
    ctx.strokeStyle = isFever ? '#f59e0b' : '#94a3b8';
    ctx.lineWidth = 2.0;
    ctx.stroke();
    // 内斜切装甲凹线
    traceChamferRect(ctx, frameLeft + 4, topY + 4, frameW - 8, (highwayBot - topY) - 4, Math.max(8, cut - 4), Math.max(8, cut - 4));
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // 8 颗四角机械铆钉
    ctx.fillStyle = '#cbd5e1';
    for (const [rx, ry] of [
      [frameLeft + cut * 0.62, topY + 9], [frameRight - cut * 0.62, topY + 9],
      [frameLeft + 8, topY + cut * 0.72], [frameRight - 8, topY + cut * 0.72],
      [frameLeft + 8, highwayBot - cut * 0.65], [frameRight - 8, highwayBot - cut * 0.65],
      [frameLeft + cut * 0.62, highwayBot - 4], [frameRight - cut * 0.62, highwayBot - 4],
    ]) {
      ctx.beginPath();
      ctx.arc(rx, ry, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#334155';
      ctx.fillRect(rx - 1, ry - 0.5, 2, 1);
      ctx.fillStyle = '#cbd5e1';
    }
  } else if (frameStyle === 'racing') {
    // 疾速赛车立柱与宽幅顶部发光灯箱（CYBER-RESPECT）
    ctx.save();
    ctx.shadowColor = isFever ? 'rgba(250, 204, 21, 0.5)' : 'rgba(239, 68, 68, 0.30)';
    ctx.shadowBlur = 22;
    ctx.fillStyle = '#14171f';
    ctx.fillRect(frameLeft, trackTop, frameW, highH + 8);
    ctx.restore();
    // 左右双色霓虹光轨（外红内青）
    ctx.fillStyle = '#1f2532';
    ctx.fillRect(frameLeft, trackTop, bw, highH + 8);
    ctx.fillRect(frameRight - bw, trackTop, bw, highH + 8);
    ctx.fillStyle = isFever ? '#facc15' : '#ef4444';
    ctx.fillRect(frameLeft + 2, trackTop + 8, 3, highH - 12);
    ctx.fillRect(frameRight - 5, trackTop + 8, 3, highH - 12);
    ctx.fillStyle = isFever ? '#fef08a' : '#22d3ee';
    ctx.fillRect(frameLeft + bw - 4, trackTop + 4, 2, highH - 4);
    ctx.fillRect(frameRight - bw + 2, trackTop + 4, 2, highH - 4);
    // 斜向导风进气刻槽
    ctx.fillStyle = 'rgba(148, 163, 184, 0.25)';
    for (let vy = trackTop + 26; vy < highwayBot - 24; vy += 46) {
      ctx.fillRect(frameLeft + 6, vy, 5, 1.8);
      ctx.fillRect(frameRight - 11, vy, 5, 1.8);
    }
    // 顶部宽幅灯箱
    const mqX = frameLeft - overhang;
    const mqW = frameW + overhang * 2;
    const mqCut = 8;
    traceChamferRect(ctx, mqX, topY, mqW, crownH + 2, mqCut, 4);
    if (hasGrad) {
      const qg = ctx.createLinearGradient(mqX, topY, mqX, topY + crownH);
      qg.addColorStop(0, '#2a303e');
      qg.addColorStop(0.5, '#12151c');
      qg.addColorStop(1, '#1f242f');
      ctx.fillStyle = qg;
    } else {
      ctx.fillStyle = '#151922';
    }
    ctx.fill();
    ctx.strokeStyle = isFever ? '#facc15' : '#64748b';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    // 灯箱内部青红斜条纹与发光标题
    ctx.fillStyle = '#22d3ee';
    ctx.fillRect(mqX + 14, topY + 6, mqW * 0.26, 2.2);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(mqX + mqW - 14 - mqW * 0.26, topY + crownH - 6, mqW * 0.26, 2.2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `italic 900 ${cab.isNarrowPreview ? 13 : 20}px ui-sans-serif, system-ui, sans-serif`;
    if (hasGrad) {
      const lg = ctx.createLinearGradient(mqX + mqW * 0.2, topY, mqX + mqW * 0.8, topY);
      lg.addColorStop(0, '#67e8f9');
      lg.addColorStop(0.5, '#f8fafc');
      lg.addColorStop(1, '#f87171');
      ctx.fillStyle = lg;
    } else {
      ctx.fillStyle = '#f8fafc';
    }
    ctx.fillText('CYBER-RESPECT', mqX + mqW * 0.5, topY + crownH * 0.44);
    ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
    ctx.font = `700 ${cab.isNarrowPreview ? 6.5 : 8}px ui-monospace, Menlo, monospace`;
    ctx.fillText('RACING GEAR SYSTEM', mqX + mqW * 0.5, topY + crownH * 0.78);
  } else if (frameStyle === 'piano') {
    // 音乐厅胡桃木立柱 + 外伸古典雕花木檐口
    ctx.save();
    ctx.shadowColor = isFever ? 'rgba(246, 201, 91, 0.45)' : 'rgba(12, 8, 4, 0.72)';
    ctx.shadowBlur = 26;
    ctx.fillStyle = '#311f12';
    ctx.fillRect(frameLeft, trackTop, frameW, highH + 4);
    ctx.restore();
    // 左右胡桃木立柱木纹渐变与双道古铜镶线
    for (const px of [frameLeft, frameRight - bw]) {
      if (hasGrad) {
        const wg = ctx.createLinearGradient(px, trackTop, px + bw, trackTop);
        wg.addColorStop(0, '#4f331e');
        wg.addColorStop(0.35, '#2b1a0e');
        wg.addColorStop(0.75, '#462c18');
        wg.addColorStop(1, '#24150a');
        ctx.fillStyle = wg;
      } else {
        ctx.fillStyle = '#3a2415';
      }
      ctx.fillRect(px, trackTop, bw, highH + 4);
    }
    ctx.fillStyle = isFever ? '#fde047' : '#d4a656';
    ctx.fillRect(frameLeft + 3, trackTop, 2, highH + 2);
    ctx.fillRect(frameLeft + bw - 3, trackTop, 1.4, highH + 2);
    ctx.fillRect(frameRight - bw + 1.6, trackTop, 1.4, highH + 2);
    ctx.fillRect(frameRight - 5, trackTop, 2, highH + 2);
    // 顶部古典阶梯式木雕檐口
    const cnX = frameLeft - overhang;
    const cnW = frameW + overhang * 2;
    if (hasGrad) {
      const cg = ctx.createLinearGradient(cnX, topY, cnX, topY + crownH);
      cg.addColorStop(0, '#5a3a22');
      cg.addColorStop(0.32, '#3c2514');
      cg.addColorStop(0.78, '#2b1a0e');
      cg.addColorStop(1, '#1e1208');
      ctx.fillStyle = cg;
    } else {
      ctx.fillStyle = '#3c2514';
    }
    ctx.fillRect(cnX, topY, cnW, Math.round(crownH * 0.48));
    ctx.fillRect(cnX + 5, topY + Math.round(crownH * 0.48), cnW - 10, Math.round(crownH * 0.30));
    ctx.fillRect(frameLeft - 3, topY + Math.round(crownH * 0.78), frameW + 6, Math.max(4, crownH - Math.round(crownH * 0.78)));
    // 古铜金镶边与居中巴洛克花饰
    ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(cnX + 1, topY + 1, cnW - 2, Math.round(crownH * 0.46));
    ctx.fillStyle = isFever ? '#fef08a' : '#e6be73';
    ctx.beginPath();
    const midX = cnX + cnW * 0.5;
    const crestY = topY + crownH * 0.56;
    ctx.moveTo(midX, crestY - 8);
    ctx.lineTo(midX + 16, crestY);
    ctx.lineTo(midX, crestY + 6);
    ctx.lineTo(midX - 16, crestY);
    ctx.closePath();
    ctx.fill();
    if (hasQuad) {
      ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
      ctx.lineWidth = 1.5;
      for (const dir of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(midX + dir * 18, crestY);
        ctx.quadraticCurveTo(midX + dir * 36, crestY - 10, midX + dir * 56, crestY);
        ctx.quadraticCurveTo(midX + dir * 38, crestY + 8, midX + dir * 24, crestY + 2);
        ctx.stroke();
      }
    }
  } else if (frameStyle === 'forest') {
    // 森系香槟金竖柱与拉丝橄榄绿内槽（止于底座肩部，形成阶梯错落！）
    ctx.save();
    ctx.shadowColor = isFever ? 'rgba(246, 201, 91, 0.42)' : 'rgba(18, 28, 16, 0.56)';
    ctx.shadowBlur = 24;
    ctx.fillStyle = '#2e3b22';
    ctx.fillRect(frameLeft, topY, frameW, (highwayBot - topY) + 4);
    ctx.restore();
    for (const px of [frameLeft, frameRight - bw]) {
      if (hasGrad) {
        const fg = ctx.createLinearGradient(px, topY, px + bw, topY);
        fg.addColorStop(0, '#c8ab62');
        fg.addColorStop(0.28, '#f0d88b');
        fg.addColorStop(0.55, '#9f8645');
        fg.addColorStop(0.82, '#3a4a2a');
        fg.addColorStop(1, '#26331b');
        ctx.fillStyle = fg;
      } else {
        ctx.fillStyle = '#c8ab62';
      }
      ctx.fillRect(px, topY, bw, (highwayBot - topY) + 4);
    }
    // 顶部横梁（微外伸）
    ctx.fillStyle = hasGrad
      ? (() => {
          const bg = ctx.createLinearGradient(0, topY, 0, topY + crownH);
          bg.addColorStop(0, '#4a5c36');
          bg.addColorStop(1, '#28341e');
          return bg;
        })()
      : '#3a4a2a';
    ctx.fillRect(frameLeft - overhang, topY, frameW + overhang * 2, crownH + 2);
    ctx.strokeStyle = isFever ? '#fde047' : '#d6b665';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(frameLeft - overhang + 0.5, topY + 0.5, frameW + overhang * 2 - 1, crownH + 1);
    // 柱顶金铆钉
    ctx.fillStyle = '#fef3c7';
    for (const rx of [frameLeft + bw * 0.42, frameRight - bw * 0.42]) {
      ctx.beginPath();
      ctx.arc(rx, topY + crownH * 0.5 + 1, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    // pure-focus 极简曜黑钛灰切角框
    const cut = 10;
    ctx.save();
    ctx.shadowColor = isFever ? 'rgba(103, 232, 249, 0.35)' : 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 16;
    traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, 0);
    ctx.fillStyle = '#141923';
    ctx.fill();
    ctx.restore();
    traceChamferRect(ctx, frameLeft, topY, frameW, (highwayBot - topY) + 4, cut, 0);
    ctx.strokeStyle = isFever ? '#67e8f9' : 'rgba(148, 163, 184, 0.62)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = isFever ? '#67e8f9' : 'rgba(103, 232, 249, 0.42)';
    ctx.fillRect(frameLeft + 2, trackTop + 18, 1.8, Math.max(40, highH - 36));
    ctx.fillRect(frameRight - 3.8, trackTop + 18, 1.8, Math.max(40, highH - 36));
  }

  // 2. 轨道背景：左右独立侧轨 + 中央高对比主轨 + 分隔导轨
  ctx.fillStyle = theme.sideTrackBg;
  ctx.fillRect(geo.sideLeftX, trackTop, geo.sideW, highH);
  ctx.fillRect(geo.sideRightX, trackTop, geo.sideW, highH);

  if (hasGrad) {
    const mainGrad = ctx.createLinearGradient(0, trackTop, 0, highwayBot);
    mainGrad.addColorStop(0, theme.mainTop);
    mainGrad.addColorStop(0.65, theme.mainMid);
    mainGrad.addColorStop(1, theme.mainBot);
    ctx.fillStyle = mainGrad;
  } else {
    ctx.fillStyle = theme.mainMid;
  }
  ctx.fillRect(geo.left, trackTop, geo.width, highH);

  // 学院平板专属右上角玻璃斜向柔光反光
  if (fl.innerGlassSheen && hasGrad) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(geo.left + geo.width * 0.35, trackTop);
    ctx.lineTo(geo.outerRight, trackTop);
    ctx.lineTo(geo.outerRight, trackTop + highH * 0.56);
    ctx.closePath();
    const sg = ctx.createLinearGradient(geo.left + geo.width * 0.35, trackTop, geo.outerRight, trackTop + highH * 0.48);
    sg.addColorStop(0, 'rgba(255, 255, 255, 0)');
    sg.addColorStop(0.5, 'rgba(224, 242, 254, 0.045)');
    sg.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = sg;
    ctx.fill();
    ctx.restore();
  }

  // 分隔导轨明确区分 L | 主轨 | R
  ctx.fillStyle = theme.sideGapTint;
  ctx.fillRect(geo.left - geo.sideGap, trackTop, geo.sideGap, highH);
  ctx.fillRect(geo.right, trackTop, geo.sideGap, highH);
  ctx.fillStyle = theme.sideGapLine;
  ctx.fillRect(geo.left - 1.2, trackTop, 1.4, highH);
  ctx.fillRect(geo.right, trackTop, 1.4, highH);

  // 内屏精致描边
  ctx.strokeStyle = isFever ? 'rgba(253, 247, 216, 0.58)' : 'rgba(253, 247, 216, 0.24)';
  ctx.lineWidth = 1;
  ctx.strokeRect(geo.outerLeft - 1, trackTop, geo.outerWidth + 2, highH);
  ctx.restore();
}

export function drawGearFeverAndWings(engine, ctx, geo, theme, themeObj, feverStyle, frameLeft, frameRight, W, H, now) {
  const cab = geo.cabinet || {
    trackTop: geo.top || 0,
    highwayBot: geo.judgeY,
    deckTop: geo.judgeY,
    upperFrameLeft: frameLeft,
    upperFrameRight: frameRight,
    fv: { mount: 'deck-shoulder-vines', sideGap: 0, wingReserve: 72 },
  };
  const isFever = engine.feverMult > 1;
  const fillRatio = isFever ? 1 : clamp(engine.feverGauge / 100, 0, 1);
  const pulse = engine.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(now * 0.008);
  const hasDrawImg = typeof ctx.drawImage === 'function';
  const hasRad = typeof ctx.createRadialGradient === 'function';
  const hasGrad = typeof ctx.createLinearGradient === 'function';
  const hasBezier = typeof ctx.bezierCurveTo === 'function';
  const leftAvail = Math.max(18, frameLeft - 2);
  const rightAvail = Math.max(18, W - frameRight - 2);
  const sideAvail = Math.min(leftAvail, rightAvail);
  const trackH = Math.max(100, cab.highwayBot - cab.trackTop);

  // 1. 森系花叶绽放：扎根于更宽的底座左右肩部向上盘绕绽放
  if (feverStyle === 'petal-bloom') {
    const wingSp = getSkinSprite('fever-petal-bloom', engine._onSpriteReady);
    const wingW = clamp(sideAvail + 2, 30, 92);
    const natRatio = wingSp && wingSp.naturalWidth > 0 ? wingSp.naturalHeight / wingSp.naturalWidth : 1.94;
    const wingH = Math.min(trackH + 14, Math.max(130, Math.round(wingW * natRatio)));
    const baseY = cab.deckTop + 6;
    const topY = Math.max(cab.trackTop + 4, baseY - wingH);

    for (const side of ['L', 'R']) {
      const drawX = side === 'L' ? Math.max(1, frameLeft - wingW + 3) : Math.min(W - wingW - 1, frameRight - 3);
      if (wingSp && hasDrawImg) {
        const drawWing = (alphaVal, clipRatio) => {
          ctx.save();
          ctx.globalAlpha = alphaVal;
          if (clipRatio < 0.999 && typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
            const ch = wingH * clipRatio;
            ctx.beginPath();
            ctx.rect(drawX - 4, topY + wingH - ch, wingW + 8, ch + 8);
            ctx.clip();
          }
          if (side === 'R') {
            ctx.translate(drawX + wingW, topY);
            ctx.scale(-1, 1);
            ctx.drawImage(wingSp, 0, 0, wingW, wingH);
          } else {
            ctx.drawImage(wingSp, drawX, topY, wingW, wingH);
          }
          ctx.restore();
        };
        drawWing(0.42, 1);
        if (fillRatio > 0.01) {
          drawWing(isFever ? 0.98 : 0.92, isFever ? 1 : fillRatio);
        }
        // 已点亮花苞柔光光晕
        if (hasRad && fillRatio > 0.15) {
          ctx.save();
          for (const fpos of [0.22, 0.45, 0.68, 0.88]) {
            if (!isFever && fillRatio < fpos) continue;
            const bx = drawX + wingW * (side === 'L' ? 0.34 : 0.66);
            const by = topY + wingH * (1 - fpos);
            const g = ctx.createRadialGradient(bx, by, 1, bx, by, wingW * 0.36);
            g.addColorStop(0, isFever ? 'rgba(254, 240, 138, 0.62)' : 'rgba(190, 242, 100, 0.36)');
            g.addColorStop(1, 'rgba(190, 242, 100, 0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(bx, by, wingW * 0.36, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
        if (isFever && !engine.reducedMotion) {
          ctx.save();
          for (let p = 0; p < 5; p++) {
            const fy = topY + wingH - ((now * 0.05 + p * 60) % wingH);
            const fx = drawX + wingW * (0.25 + 0.50 * Math.sin(now * 0.002 + p * 1.9));
            ctx.fillStyle = p % 2 === 0 ? '#fef08a' : '#bef264';
            ctx.globalAlpha = 0.78;
            ctx.beginPath();
            ctx.arc(fx, fy, 1.8 + (p % 2), 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }
    return;
  }

  // 2. 双悬浮六边全息环：与珍珠白平板保持 10..16px 清晰悬空距离
  if (feverStyle === 'hex-twin-rings') {
    const hexSp = getSkinSprite('fever-hex-ring', engine._onSpriteReady);
    const airGap = Math.min(14, Math.max(6, Math.round(sideAvail * 0.16)));
    const size = clamp(sideAvail - airGap - 2, 42, 92);
    const r = size * 0.39;
    const ringY = Math.round(cab.trackTop + trackH * 0.44);
    const drawHex = (cx, cy, ratio, ringColor, glowColor, topTxt, mainTxt) => {
      ctx.save();
      if (hasRad) {
        const hg = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, size * 0.72);
        hg.addColorStop(0, glowColor);
        hg.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(cx, cy, size * 0.72, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const ang = (Math.PI / 3) * k - Math.PI / 2;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(10, 18, 32, 0.92)';
      ctx.fill();

      if (hexSp && hasDrawImg) {
        const spH = size;
        const spW = spH * (hexSp.naturalWidth / Math.max(1, hexSp.naturalHeight));
        ctx.drawImage(hexSp, cx - spW * 0.5, cy - spH * 0.5, spW, spH);
      } else {
        ctx.strokeStyle = ringColor;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      const innerR = r * 0.70;
      ctx.beginPath();
      ctx.arc(cx, cy, innerR, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * clamp(ratio, 0.04, 1));
      ctx.strokeStyle = ringColor;
      ctx.lineWidth = 3.2;
      if ('lineCap' in ctx) ctx.lineCap = 'round';
      ctx.stroke();

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(224, 242, 254, 0.84)';
      ctx.font = `700 ${size < 52 ? 6.5 : 8.5}px ui-monospace, Menlo, monospace`;
      ctx.fillText(topTxt, cx, cy - (size < 52 ? 6 : 8));
      ctx.fillStyle = ringColor;
      ctx.font = `900 ${size < 52 ? 10 : 14}px ui-monospace, Menlo, monospace`;
      ctx.fillText(mainTxt, cx, cy + (size < 52 ? 5 : 6));
      ctx.restore();
    };
    const leftCx = Math.max(size * 0.5 + 1, frameLeft - airGap - size * 0.5);
    const rightCx = Math.min(W - size * 0.5 - 1, frameRight + airGap + size * 0.5);
    drawHex(leftCx, ringY, fillRatio, isFever ? '#fde047' : '#38bdf8', 'rgba(52, 211, 153, 0.28)', 'FEVER', `${Math.round(fillRatio * 100)}%`);
    drawHex(rightCx, ringY, isFever ? 1 : Math.max(0.22, fillRatio * 0.65), isFever ? '#f472b6' : '#e879f9', 'rgba(232, 121, 249, 0.28)', 'MULT', `×${Math.max(1, engine.feverMult)}`);
    return;
  }

  // 3. LED 电平矩阵：独立螺栓金属支架外挂于八角钢灰机框两侧
  if (feverStyle === 'vu-led-matrix') {
    const vuSp = getSkinSprite('fever-vu-housing', engine._onSpriteReady);
    const bracketGap = clamp(Math.round(sideAvail * 0.14), 5, 10);
    const vuW = clamp(sideAvail - bracketGap - 4, 24, 46);
    const vuH = Math.min(trackH - 42, Math.max(140, Math.round(trackH * 0.78)));
    const topY = Math.round(cab.trackTop + (trackH - vuH) * 0.5);
    const segCount = 18;
    const innerPadY = Math.max(12, Math.round(vuH * 0.065));
    const innerH = vuH - innerPadY * 2;
    const segStep = innerH / segCount;

    for (const side of ['L', 'R']) {
      const drawX = side === 'L' ? Math.max(2, frameLeft - bracketGap - vuW) : Math.min(W - vuW - 2, frameRight + bracketGap);
      // 上下斜切螺栓金属安装支架
      ctx.save();
      ctx.fillStyle = '#475569';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1;
      for (const by of [topY + 18, topY + vuH - 36]) {
        const bx = side === 'L' ? drawX + vuW - 2 : frameRight - 2;
        ctx.fillRect(bx, by, bracketGap + 4, 18);
        ctx.strokeRect(bx, by, bracketGap + 4, 18);
        ctx.fillStyle = '#cbd5e1';
        ctx.beginPath();
        ctx.arc(bx + (bracketGap + 4) * 0.5, by + 9, 1.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#475569';
      }
      ctx.restore();

      if (vuSp && hasDrawImg) {
        drawVertical3Slice(ctx, vuSp, drawX, topY, vuW, vuH, 0.14);
      } else {
        ctx.fillStyle = '#1b1f27';
        ctx.fillRect(drawX, topY, vuW, vuH);
      }
      const jitter = engine.reducedMotion ? 0 : (engine.lanePressed.size > 0 ? 0.12 : 0.03) * (0.5 + 0.5 * Math.sin(now * 0.02 + (side === 'L' ? 0 : 1.7)));
      const activeRatio = isFever ? 0.96 : clamp(fillRatio * 0.92 + jitter, 0.08, 1);
      if (activeRatio >= (engine._vuPeakHold || 0) || (now - (engine._vuPeakTime || 0)) > 950) {
        engine._vuPeakHold = activeRatio;
        engine._vuPeakTime = now;
      }
      const litCount = Math.round(segCount * activeRatio);
      const peakIdx = Math.min(segCount - 1, Math.max(0, Math.round(segCount * (engine._vuPeakHold || 0)) - 1));
      const ledW = Math.max(10, vuW * 0.50);
      const ledX = drawX + (vuW - ledW) * 0.5;
      for (let s = 0; s < segCount; s++) {
        const sy = topY + innerPadY + innerH - (s + 1) * segStep + 1.6;
        const sh = Math.max(2.6, segStep - 3.6);
        const lit = s < litCount;
        const isPeak = s === peakIdx && peakIdx > 0;
        const color = s >= 14 ? '#ef4444' : s >= 10 ? '#f59e0b' : s >= 6 ? '#84cc16' : '#38bdf8';
        ctx.fillStyle = (lit || isPeak) ? color : 'rgba(8, 12, 16, 0.72)';
        ctx.fillRect(ledX, sy, ledW, sh);
        if (lit || isPeak) {
          ctx.fillStyle = 'rgba(255,255,255,0.36)';
          ctx.fillRect(ledX, sy, ledW, 1.1);
          if (isPeak) {
            ctx.fillStyle = 'rgba(248, 113, 113, 0.35)';
            ctx.fillRect(ledX - 4, sy - 1, ledW + 8, sh + 2);
          }
        }
      }
    }
    return;
  }

  // 4. 曲面玻璃灯柱：古铜巴洛克壁灯托架外挂，外壳全程完整显示，内部按 S 形曲线充液发光！
  if (feverStyle === 'curved-capsule') {
    const capSp = getSkinSprite('fever-capsule-chamber', engine._onSpriteReady);
    const sconceGap = clamp(Math.round(sideAvail * 0.16), 7, 13);
    const capW = clamp(sideAvail - sconceGap - 4, 28, 66);
    const natRatio = capSp && capSp.naturalWidth > 0 ? capSp.naturalHeight / capSp.naturalWidth : 2.45;
    const capH = Math.min(trackH - 42, Math.max(140, Math.round(capW * natRatio)));
    const topY = Math.round(cab.trackTop + (trackH - capH) * 0.56);

    for (const side of ['L', 'R']) {
      const drawX = side === 'L' ? Math.max(2, frameLeft - sconceGap - capW) : Math.min(W - capW - 2, frameRight + sconceGap);
      const dir = side === 'L' ? -1 : 1;
      const anchorX = side === 'L' ? frameLeft + 1 : frameRight - 1;
      const tubeEdgeX = side === 'L' ? drawX + capW * 0.72 : drawX + capW * 0.28;

      // 古铜雕花壁灯上下托臂
      ctx.save();
      ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
      ctx.lineWidth = 3.2;
      if (hasBezier) {
        for (const armY of [topY + capH * 0.22, topY + capH * 0.80]) {
          ctx.beginPath();
          ctx.moveTo(anchorX, armY);
          ctx.bezierCurveTo(anchorX + dir * sconceGap * 0.6, armY - 8, tubeEdgeX, armY + 6, tubeEdgeX, armY);
          ctx.stroke();
          ctx.fillStyle = '#d4a656';
          ctx.beginPath();
          ctx.arc(anchorX, armY, 3.6, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        ctx.fillStyle = '#d4a656';
        ctx.fillRect(Math.min(anchorX, tubeEdgeX), topY + capH * 0.22 - 2, Math.abs(tubeEdgeX - anchorX), 4);
        ctx.fillRect(Math.min(anchorX, tubeEdgeX), topY + capH * 0.80 - 2, Math.abs(tubeEdgeX - anchorX), 4);
      }
      ctx.restore();

      // 完整显示玻璃管外壳（永不半截透明切掉金属盖）
      if (capSp && hasDrawImg) {
        ctx.save();
        ctx.globalAlpha = 0.94;
        if (side === 'R') {
          ctx.translate(drawX + capW, topY);
          ctx.scale(-1, 1);
          ctx.drawImage(capSp, 0, 0, capW, capH);
        } else {
          ctx.drawImage(capSp, drawX, topY, capW, capH);
        }
        ctx.restore();

        // S 形内腔液柱 + 上升气泡动态遮罩
        if (fillRatio > 0.02 && hasBezier && typeof ctx.clip === 'function') {
          ctx.save();
          const liquidTopY = topY + capH * (0.86 - 0.60 * fillRatio);
          ctx.beginPath();
          ctx.rect(drawX, liquidTopY, capW, topY + capH * 0.88 - liquidTopY);
          ctx.clip();
          ctx.beginPath();
          const cx = drawX + capW * 0.5;
          const rIn = capW * 0.16;
          const yTop = topY + capH * 0.24;
          const yBot = topY + capH * 0.86;
          ctx.moveTo(cx - rIn, yTop);
          ctx.bezierCurveTo(cx - rIn - dir * capW * 0.22, topY + capH * 0.44, cx - rIn + dir * capW * 0.22, topY + capH * 0.66, cx - rIn, yBot);
          ctx.lineTo(cx + rIn, yBot);
          ctx.bezierCurveTo(cx + rIn + dir * capW * 0.22, topY + capH * 0.66, cx + rIn - dir * capW * 0.22, topY + capH * 0.44, cx + rIn, yTop);
          ctx.closePath();
          if (hasGrad) {
            const lg = ctx.createLinearGradient(0, yBot, 0, yTop);
            lg.addColorStop(0, 'rgba(245, 158, 11, 0.58)');
            lg.addColorStop(0.55, 'rgba(253, 224, 71, 0.68)');
            lg.addColorStop(1, 'rgba(255, 251, 235, 0.78)');
            ctx.fillStyle = lg;
          } else {
            ctx.fillStyle = 'rgba(253, 224, 71, 0.55)';
          }
          ctx.fill();
          // 细微气泡
          if (!engine.reducedMotion) {
            ctx.fillStyle = 'rgba(255, 251, 235, 0.78)';
            for (let b = 0; b < 4; b++) {
              const by = yBot - ((now * 0.03 + b * 36) % Math.max(20, yBot - liquidTopY));
              const bx = cx + Math.sin(now * 0.004 + b * 2.1) * rIn * 0.85;
              ctx.beginPath();
              ctx.arc(bx, by, 1.4 + (b % 2) * 0.7, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.restore();
        }

        // 顶端切面水晶球冠发光
        const domeCx = drawX + capW * 0.5;
        const domeCy = topY + capH * 0.09;
        if (hasRad) {
          const dg = ctx.createRadialGradient(domeCx, domeCy, 1, domeCx, domeCy, capW * 0.58);
          dg.addColorStop(0, isFever ? 'rgba(255, 251, 235, 0.96)' : `rgba(253, 224, 71, ${0.32 + fillRatio * 0.52})`);
          dg.addColorStop(1, 'rgba(253, 224, 71, 0)');
          ctx.fillStyle = dg;
          ctx.beginPath();
          ctx.arc(domeCx, domeCy, capW * 0.58, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    return;
  }

  // 5. 弧形彩虹转速表：完全移除旧版左右红色直条！全部表盘渲染收敛至底座中央拱舱
  if (feverStyle === 'tachometer-arc') {
    return;
  }

  // 6. minimal-rail：嵌入钛灰外沿斜角导轨的极简呼吸光丝
  const slotTop = cab.trackTop + 18;
  const slotH = Math.max(80, trackH - 36);
  const fillH = Math.round(slotH * fillRatio);
  for (const side of ['L', 'R']) {
    const rx = side === 'L' ? frameLeft + 1 : frameRight - 4;
    ctx.save();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.fillRect(rx, slotTop, 3, slotH);
    if (fillH > 1) {
      const fy = slotTop + slotH - fillH;
      ctx.fillStyle = isFever ? theme.judgeFever : '#67e8f9';
      ctx.globalAlpha = isFever ? 0.96 : 0.88;
      ctx.fillRect(rx, fy, 3, fillH);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(rx + 1.5, fy, 2.8 + pulse * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

export function drawKeycapLabel(engine, ctx, text, cx, cy, keyW, keyH, style, activeStyle, active, isSide) {
  const label = String(text || '').trim();
  if (!label) return;
  const base = style || {};
  const act = activeStyle || {};
  const s = active ? { ...base, ...act } : base;

  const minDim = Math.max(16, Math.min(keyW || 36, keyH || 36));
  let fontSz = isSide
    ? clamp(Math.round(minDim * 0.34 * (base.fontScale || 1)), 10.5, 12.5)
    : clamp(Math.round(minDim * 0.40 * (base.fontScale || 1)), 13, 17.5);
  if (isSide) {
    if (label.length >= 3) fontSz = Math.max(9.5, fontSz * 0.86);
  } else if (label.length >= 3) {
    fontSz = Math.max(10, fontSz * 0.64);
  } else if (label.length === 2) {
    fontSz = Math.max(11, fontSz * 0.76);
  }

  const ly = cy + (keyH || 36) * (base.yOffRatio || 0);
  const hasPath = typeof ctx.beginPath === 'function' && typeof ctx.fill === 'function';

  // Subtle recessed legend cushion / nameplate for glossy or textured keycap surfaces
  if (base.plateFill && base.plateShape && hasPath) {
    ctx.save();
    const fillAlpha = active ? 0.55 : 1;
    ctx.globalAlpha = fillAlpha;
    const pw = isSide
      ? Math.max(22, Math.min(keyW * 0.92, fontSz * Math.max(2.0, label.length * 0.95) + 6))
      : Math.max(20, Math.min(keyW * 0.68, fontSz * Math.max(1.55, label.length * 0.92) + 8));
    const ph = Math.max(fontSz + 5, isSide ? 16 : 20);
    if (base.plateShape === 'circle' && typeof ctx.arc === 'function') {
      const pr = Math.max(pw, ph) * 0.48;
      ctx.beginPath();
      ctx.arc(cx, ly, pr, 0, Math.PI * 2);
      ctx.fillStyle = base.plateFill;
      ctx.fill();
      if (base.plateStroke && typeof ctx.stroke === 'function') {
        ctx.strokeStyle = base.plateStroke;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    } else if (base.plateShape === 'diamond' && typeof ctx.moveTo === 'function' && typeof ctx.lineTo === 'function') {
      const rx = Math.max(12, Math.min(keyW * 0.34, pw * 0.66));
      const ry = Math.max(12, Math.min(keyH * 0.34, ph * 0.68));
      ctx.beginPath();
      ctx.moveTo(cx, ly - ry);
      ctx.lineTo(cx + rx, ly);
      ctx.lineTo(cx, ly + ry);
      ctx.lineTo(cx - rx, ly);
      ctx.closePath();
      ctx.fillStyle = base.plateFill;
      ctx.fill();
      if (base.plateStroke && typeof ctx.stroke === 'function') {
        ctx.strokeStyle = base.plateStroke;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    } else if (typeof engine._drawRoundedRect === 'function') {
      drawRoundedRect(ctx, cx - pw * 0.5, ly - ph * 0.5, pw, ph, ph * 0.46);
      ctx.fillStyle = base.plateFill;
      ctx.fill();
      if (base.plateStroke && typeof ctx.stroke === 'function') {
        ctx.strokeStyle = base.plateStroke;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${fontSz}px 'Bahnschrift', 'Segoe UI', 'Arial Black', system-ui, sans-serif`;

  // Opposite-luminance crisp halo (never dark stroke on dark text)
  if (s.stroke && typeof ctx.strokeText === 'function') {
    const baseLw = s.strokeWidth || (isSide ? 2.4 : 2.8);
    ctx.lineWidth = Math.max(1.8, baseLw + (active ? 0.25 : 0));
    ctx.strokeStyle = s.stroke;
    if ('lineJoin' in ctx) ctx.lineJoin = 'round';
    if ('miterLimit' in ctx) ctx.miterLimit = 2;
    ctx.strokeText(label, cx, ly);
  }

  // Optional soft drop-shadow or backlit LED glow on fill pass only
  const shadowCol = !engine.reducedMotion ? (active ? (s.glow || s.shadow) : (s.glow || s.shadow)) : null;
  if (shadowCol && 'shadowBlur' in ctx) {
    ctx.shadowColor = shadowCol;
    ctx.shadowBlur = active ? 6 : (s.glow ? 5 : 3);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = s.glow ? 0 : 1;
  }

  ctx.fillStyle = s.fill || '#f8fafc';
  ctx.fillText(label, cx, ly);

  if ('shadowBlur' in ctx) {
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
  }
  ctx.restore();
}

export function drawGearBottomDeck(engine, ctx, geo, theme, deckStyle, feverStyle, sideKeyLabels, curScrollMult, W, H, now) {
  const deck = getDeckStyle(deckStyle);
  const dl = deck.deckLayout || {};
  const cab = geo.cabinet || {
    deckLeft: Math.max(2, geo.outerLeft - 10),
    deckRight: Math.min(W - 2, geo.outerRight + 10),
    deckW: Math.min(W - 4, geo.outerWidth + 20),
    deckTop: geo.judgeY + 2,
    deckH: Math.max(96, H - geo.judgeY - 4),
    deckBot: H - 2,
    upperFrameLeft: geo.outerLeft - 10,
    upperFrameRight: geo.outerRight + 10,
    upperFrameW: geo.outerWidth + 20,
    highwayBot: geo.judgeY,
    neckH: 0,
    keybedH: Math.round(Math.max(96, H - geo.judgeY - 4) * 0.44),
    fasciaTop: geo.judgeY + Math.round(Math.max(96, H - geo.judgeY - 4) * 0.44),
    fasciaH: Math.max(40, Math.round(Math.max(96, H - geo.judgeY - 4) * 0.56)),
    isNarrowPreview: W < 700,
  };
  const ts = deck.textStyle || {
    keyOuter: '#f8fafc', keyInner: '#fef9c3', keySide: '#fde68a', keyStroke: 'rgba(10,14,10,0.8)',
    keyActive: '#0f172a', scoreColor: '#fdf7d8', gradeS: '#f6c95b', speedColor: '#ffffff', badgeColor: '#fef08a',
  };
  const isFever = engine.feverMult > 1;
  const fillRatio = isFever ? 1 : clamp(engine.feverGauge / 100, 0, 1);
  const centerXDeck = geo.left + geo.width * 0.5;
  const hasGrad = typeof ctx.createLinearGradient === 'function';
  const hasRad = typeof ctx.createRadialGradient === 'function';
  const hasDrawImg = typeof ctx.drawImage === 'function';
  const keyLabels = engine.getKeyLabels(engine.chart?.mode || '4B');
  const { score, rate, grade } = engine.computeMetrics();
  const speedNum = Number(engine.speed) || 2.8;
  const isSv = Math.abs(curScrollMult - 1) >= 0.02;
  const svColor = curScrollMult < 1 ? '#7dd3fc' : '#fdba74';

  const targetX = cab.deckLeft;
  const targetW = cab.deckW;
  const targetY = cab.deckTop;
  const targetH = cab.deckH;
  const fasciaTop = cab.fasciaTop;
  const fasciaH = cab.fasciaH;
  const shape = dl.shape || 'stepped-rounded';
  const chassisSp = getSkinSprite(`deck-${deck.id}-chassis`, engine._onSpriteReady);

  // Layer 4a：6 套差异化机台底座外轮廓（阶梯圆角 / 颈部收腰 / 双层外扩梯形碳纤 / 双层胡桃木琴床）
  ctx.save();
  if (cab.neckH > 0) {
    // 机械颈部过渡连接（arcade-bms / cyber-respect / tablet-academy）
    const neckX = cab.upperFrameLeft + (shape === 'tablet-chin' ? 0 : 10);
    const neckW = cab.upperFrameW - (shape === 'tablet-chin' ? 0 : 20);
    ctx.fillStyle = shape === 'tablet-chin' ? '#e8f4fc' : '#141923';
    ctx.fillRect(neckX, cab.highwayBot, neckW, cab.neckH + 2);
    if (shape === 'trapezoid-armor') {
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(neckX, cab.highwayBot, neckW, cab.neckH);
    }
  }

  if (shape === 'cockpit-2tier') {
    // Tier 1: 外扩梯形碳纤维键床
    ctx.beginPath();
    ctx.moveTo(cab.upperFrameLeft, targetY);
    ctx.lineTo(cab.upperFrameRight, targetY);
    ctx.lineTo(cab.deckLeft + targetW, fasciaTop + 4);
    ctx.lineTo(cab.deckLeft, fasciaTop + 4);
    ctx.closePath();
    if (hasGrad) {
      const kg = ctx.createLinearGradient(0, targetY, 0, fasciaTop + 4);
      kg.addColorStop(0, '#2a303c');
      kg.addColorStop(1, '#12151d');
      ctx.fillStyle = kg;
    } else {
      ctx.fillStyle = '#1b1f28';
    }
    ctx.fill();
    ctx.strokeStyle = isFever ? '#facc15' : '#ef4444';
    ctx.lineWidth = 2;
    ctx.stroke();
    // Tier 2: 垂直碳纤维前面板
    if (!drawHorizontal3Slice(ctx, chassisSp, targetX, fasciaTop, targetW, fasciaH, 0.16)) {
      ctx.fillStyle = theme.deckMid;
      ctx.fillRect(targetX, fasciaTop, targetW, fasciaH);
    }
  } else if (shape === 'piano-2tier') {
    // Tier 1: 外扩透视胡桃木琴床 + 古铜斜边
    ctx.beginPath();
    ctx.moveTo(cab.upperFrameLeft, targetY);
    ctx.lineTo(cab.upperFrameRight, targetY);
    ctx.lineTo(cab.deckLeft + targetW, fasciaTop + 4);
    ctx.lineTo(cab.deckLeft, fasciaTop + 4);
    ctx.closePath();
    if (hasGrad) {
      const pg = ctx.createLinearGradient(0, targetY, 0, fasciaTop + 4);
      pg.addColorStop(0, '#4f331d');
      pg.addColorStop(0.55, '#2c1b0e');
      pg.addColorStop(1, '#1c1008');
      ctx.fillStyle = pg;
    } else {
      ctx.fillStyle = '#332012';
    }
    ctx.fill();
    ctx.strokeStyle = isFever ? '#fef08a' : '#d4a656';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    // 凹陷黑色琴键槽
    const bedPad = Math.max(12, Math.round(targetW * 0.08));
    ctx.fillStyle = '#120b06';
    ctx.fillRect(geo.outerLeft - 6, targetY + 4, geo.outerWidth + 12, cab.keybedH - 6);
    // Tier 2: 垂直胡桃木雕花前面板
    if (!drawHorizontal3Slice(ctx, chassisSp, targetX, fasciaTop, targetW, fasciaH, 0.16)) {
      ctx.fillStyle = '#2a1a0f';
      ctx.fillRect(targetX, fasciaTop, targetW, fasciaH);
    }
    // 顶部连接金线
    ctx.fillStyle = isFever ? '#fef08a' : '#d4a656';
    ctx.fillRect(targetX + 6, fasciaTop, targetW - 12, 1.8);
    void bedPad;
  } else if (shape === 'trapezoid-armor') {
    // 上层外扩装甲键床 + 下层宽幅铆钉钢板
    ctx.beginPath();
    ctx.moveTo(cab.upperFrameLeft + 6, targetY);
    ctx.lineTo(cab.upperFrameRight - 6, targetY);
    ctx.lineTo(targetX + targetW, fasciaTop + 6);
    ctx.lineTo(targetX, fasciaTop + 6);
    ctx.closePath();
    ctx.fillStyle = '#2a303b';
    ctx.fill();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.6;
    ctx.stroke();
    if (!drawHorizontal3Slice(ctx, chassisSp, targetX, fasciaTop - 2, targetW, fasciaH + 2, 0.16)) {
      ctx.fillStyle = theme.deckMid;
      ctx.fillRect(targetX, fasciaTop, targetW, fasciaH);
    }
  } else if (shape === 'tablet-chin') {
    // 学院平板底部珍珠白触控下巴（内嵌浅冰青键槽）
    const keyWellX = targetX + Math.round(targetW * 0.045);
    const keyWellW = targetW - Math.round(targetW * 0.09);
    drawRoundedRect(ctx, keyWellX, targetY + 4, keyWellW, cab.keybedH - 4, 10);
    ctx.fillStyle = 'rgba(186, 230, 253, 0.38)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    if (!drawHorizontal3Slice(ctx, chassisSp, targetX + 8, fasciaTop + 2, targetW - 16, fasciaH - 6, 0.16)) {
      ctx.fillStyle = '#e8f4fc';
      ctx.fillRect(targetX + 8, fasciaTop + 2, targetW - 16, fasciaH - 6);
    }
  } else {
    // forest-vinyl (阶梯圆角) & crystal-prism (极简切角)
    if (!drawHorizontal3Slice(ctx, chassisSp, targetX, targetY, targetW, targetH, 0.16)) {
      if (hasGrad) {
        const dg = ctx.createLinearGradient(0, targetY, 0, targetY + targetH);
        dg.addColorStop(0, theme.deckTop);
        dg.addColorStop(0.5, theme.deckMid);
        dg.addColorStop(1, theme.deckBot);
        ctx.fillStyle = dg;
      } else {
        ctx.fillStyle = theme.deckMid;
      }
      traceChamferRect(ctx, targetX, targetY, targetW, targetH, shape === 'chamfer-slim' ? 8 : 6, 10);
      ctx.fill();
      ctx.strokeStyle = isFever ? theme.borderFever : theme.borderNormal;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    // 阶梯投影线强化上下错层感
    ctx.fillStyle = 'rgba(0, 0, 0, 0.32)';
    ctx.fillRect(cab.upperFrameLeft, targetY + 1, cab.upperFrameW, 4);
    ctx.fillStyle = isFever ? theme.judgeFever : theme.judgeMain;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(targetX + 8, targetY, targetW - 16, 2);
  }
  ctx.restore();

  // 独立弧形彩虹 LED 转速表（半弧凹舱自然坐落底座顶沿与赛道底端之间）
  if (feverStyle === 'tachometer-arc') {
    const tSp = getSkinSprite('fever-tacho-bezel', engine._onSpriteReady);
    const tW = Math.min(targetW * 0.40, W < 700 ? 118 : 168);
    const natRatio = tSp && tSp.naturalWidth > 0 ? tSp.naturalHeight / tSp.naturalWidth : 0.545;
    const tH = Math.round(tW * natRatio);
    const tx = centerXDeck - tW * 0.5;
    const ty = targetY - Math.round(tH * 0.76);
    const arcCx = centerXDeck;
    const arcCy = ty + tH * 0.88;
    ctx.save();
    if (tSp && hasDrawImg) {
      ctx.drawImage(tSp, tx, ty, tW, tH);
    } else {
      ctx.fillStyle = '#0e1116';
      ctx.beginPath();
      ctx.arc(arcCx, arcCy, tW * 0.46, Math.PI, 0);
      ctx.fill();
    }
    const segs = 14;
    const rx = tW * 0.34;
    const ry = tH * 0.58;
    for (let s = 0; s < segs; s++) {
      const lit = isFever || fillRatio >= (s + 1) / segs;
      const a = Math.PI * 1.08 + (Math.PI * 0.84 / (segs - 1)) * s;
      const lx = arcCx + Math.cos(a) * rx;
      const ly = arcCy + Math.sin(a) * ry;
      ctx.fillStyle = !lit ? 'rgba(255,255,255,0.12)' : (s >= 11 ? '#ef4444' : s >= 8 ? '#f97316' : s >= 4 ? '#facc15' : '#4ade80');
      ctx.beginPath();
      ctx.arc(lx, ly, W < 700 ? 2.1 : 2.8, 0, Math.PI * 2);
      ctx.fill();
    }
    const needleAng = Math.PI * 1.08 + Math.PI * 0.84 * (isFever ? 0.96 : fillRatio);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = W < 700 ? 1.6 : 2.1;
    ctx.beginPath();
    ctx.moveTo(arcCx, arcCy);
    ctx.lineTo(arcCx + Math.cos(needleAng) * (rx * 0.86), arcCy + Math.sin(needleAng) * (ry * 0.86));
    ctx.stroke();
    ctx.fillStyle = isFever ? '#fde047' : '#e2e8f0';
    ctx.font = `900 ${W < 700 ? 7.5 : 9}px ui-monospace, Menlo, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isFever ? `×${engine.feverMult}` : 'FEVER', arcCx, arcCy - tH * 0.18);
    ctx.restore();
  }

  // Layer 4b：轨道精确对齐的独立主轨键帽（钢琴键保留修长比例，其余按底座键床居中）
  const isPiano = Boolean(deck.isPiano);
  const keyCy = isPiano
    ? targetY + cab.keybedH * 0.50
    : targetY + cab.keybedH * (feverStyle === 'tachometer-arc' ? 0.58 : 0.50);
  const outerKeySp = getSkinSprite(`deck-${deck.id}-keyOuter`, engine._onSpriteReady);
  const innerKeySp = getSkinSprite(`deck-${deck.id}-keyInner`, engine._onSpriteReady);
  const sideKeySp = getSkinSprite(`deck-${deck.id}-keySide`, engine._onSpriteReady);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const keyLabelStyles = deck.keyLabelStyle || {
    outer: { fill: ts.keyOuter, stroke: 'rgba(10, 14, 18, 0.9)', strokeWidth: 3.2 },
    inner: { fill: ts.keyInner, stroke: 'rgba(10, 14, 18, 0.9)', strokeWidth: 3.2 },
    side: { fill: ts.keySide, stroke: 'rgba(10, 14, 18, 0.9)', strokeWidth: 3.0 },
    active: { fill: '#ffffff', stroke: 'rgba(10, 14, 18, 0.95)', strokeWidth: 3.5 },
  };

  for (let i = 0; i < geo.laneCount; i++) {
    const cx = geo.left + (i + 0.5) * geo.laneW;
    const active = engine.lanePressed.has(i) || engine.activeHolds.has(i);
    const isInner = isPiano
      ? (geo.laneCount === 4 ? (i === 1 || i === 2) : (i === 1 || i === 4))
      : (i > 0 && i < geo.laneCount - 1);
    const sp = isInner ? innerKeySp : outerKeySp;
    const pressY = active ? 2.5 : 0;
    const pressScale = active ? 0.94 : 1.0;

    ctx.save();
    let bw = 36;
    let bh = 36;
    if (sp && hasDrawImg) {
      const maxH = isPiano
        ? Math.min(cab.keybedH - 8, 72)
        : Math.min(cab.keybedH - 8, 48);
      const maxW = isPiano
        ? Math.min(geo.laneW - 4, Math.max(30, maxH * (sp.naturalWidth / Math.max(1, sp.naturalHeight)) * 1.15))
        : Math.min(geo.laneW - 5, 52);
      const scale = Math.min(maxW / Math.max(1, sp.naturalWidth), maxH / Math.max(1, sp.naturalHeight)) * pressScale;
      bw = sp.naturalWidth * scale;
      bh = sp.naturalHeight * scale;
      ctx.drawImage(sp, cx - bw * 0.5, keyCy - bh * 0.5 + pressY, bw, bh);
    } else {
      const r = Math.min(18, geo.laneW * 0.32) * pressScale;
      bw = r * 2;
      bh = r * 2;
      ctx.beginPath();
      ctx.arc(cx, keyCy + pressY, r, 0, Math.PI * 2);
      ctx.fillStyle = active ? theme.orbActive : theme.orbBg;
      ctx.fill();
      ctx.strokeStyle = active ? '#ffffff' : theme.orbRing;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    if (active && hasRad) {
      const glowR = Math.min(30, geo.laneW * 0.50);
      const kg = ctx.createRadialGradient(cx, keyCy + pressY, Math.max(2, glowR * 0.28), cx, keyCy + pressY, glowR);
      kg.addColorStop(0, isFever ? 'rgba(253, 224, 71, 0.14)' : 'rgba(255, 255, 255, 0.12)');
      kg.addColorStop(0.62, isFever ? 'rgba(253, 224, 71, 0.36)' : 'rgba(186, 230, 253, 0.28)');
      kg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = kg;
      ctx.beginPath();
      ctx.arc(cx, keyCy + pressY, glowR, 0, Math.PI * 2);
      ctx.fill();
    }
    drawKeycapLabel(engine, 
      ctx,
      keyLabels[i] || '',
      cx,
      keyCy + pressY,
      bw,
      bh,
      isInner ? keyLabelStyles.inner : keyLabelStyles.outer,
      keyLabelStyles.active,
      active,
      false
    );
    ctx.restore();
  }

  // Layer 4c：独立左右侧轨键帽控件
  for (const [side, sx, label] of [
    ['L', geo.sideLeftX, sideKeyLabels[0] || 'L⇧'],
    ['R', geo.sideRightX, sideKeyLabels[1] || 'R⇧'],
  ]) {
    const cx = sx + geo.sideW * 0.5;
    const active = engine.lanePressed.has(side) || engine.activeHolds.get(side)?.type === 'side_hold';
    const pressY = active ? 2 : 0;
    ctx.save();
    let bw = 28;
    let bh = 28;
    if (sideKeySp && hasDrawImg) {
      const maxW = Math.min(geo.sideW + 2, 40);
      const maxH = isPiano ? Math.min(cab.keybedH - 16, 56) : Math.min(cab.keybedH - 14, 38);
      const sc = Math.min(maxW / Math.max(1, sideKeySp.naturalWidth), maxH / Math.max(1, sideKeySp.naturalHeight)) * (active ? 0.93 : 1);
      bw = sideKeySp.naturalWidth * sc;
      bh = sideKeySp.naturalHeight * sc;
      ctx.drawImage(sideKeySp, cx - bw * 0.5, keyCy - bh * 0.5 + pressY, bw, bh);
    } else {
      const sr = Math.max(11, Math.min(15, geo.sideW * 0.34));
      bw = sr * 2;
      bh = sr * 2;
      ctx.beginPath();
      ctx.arc(cx, keyCy + pressY, sr, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#f6b64c' : '#261c10';
      ctx.fill();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    if (active && hasRad) {
      const sg = ctx.createRadialGradient(cx, keyCy + pressY, 4, cx, keyCy + pressY, 20);
      sg.addColorStop(0, 'rgba(253, 224, 71, 0.12)');
      sg.addColorStop(0.62, 'rgba(253, 224, 71, 0.34)');
      sg.addColorStop(1, 'rgba(253, 224, 71, 0)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(cx, keyCy + pressY, 20, 0, Math.PI * 2);
      ctx.fill();
    }
    drawKeycapLabel(engine, 
      ctx,
      label,
      cx,
      keyCy + pressY,
      bw,
      bh,
      keyLabelStyles.side,
      keyLabelStyles.active,
      active,
      true
    );
    ctx.restore();
  }

  // Layer 4d：独立下排三大仪表（严格按原画对齐 speedStyle / scoreMode / badgeStyle）
  const meterCy = fasciaTop + fasciaH * 0.50;
  const slotSideW = Math.max(54, Math.min(84, targetW * 0.21));
  const spdCx = targetX + slotSideW * 0.5 + Math.max(10, targetW * 0.025);
  const modeCx = targetX + targetW - slotSideW * 0.5 - Math.max(10, targetW * 0.025);
  const speedStyle = dl.speedStyle || 'vinyl-clean';
  const scoreMode = dl.scoreMode || 'score-grade';

  const spdSp = getSkinSprite(`deck-${deck.id}-gaugeSpeed`, engine._onSpriteReady);
  ctx.save();
  if (spdSp && hasDrawImg) {
    const maxSw = slotSideW - 6;
    const maxSh = Math.min(fasciaH - 12, 54);
    const sc = Math.min(maxSw / Math.max(1, spdSp.naturalWidth), maxSh / Math.max(1, spdSp.naturalHeight));
    const sw = spdSp.naturalWidth * sc;
    const sh = spdSp.naturalHeight * sc;
    if (deck.isVinyl) {
      ctx.save();
      ctx.translate(spdCx, meterCy);
      if (!engine.reducedMotion) ctx.rotate(now * 0.0009);
      ctx.drawImage(spdSp, -sw * 0.5, -sh * 0.5, sw, sh);
      ctx.restore();
    } else {
      ctx.drawImage(spdSp, spdCx - sw * 0.5, meterCy - sh * 0.5, sw, sh);
    }
    if (deck.hasNeedle) {
      const sNorm = clamp((speedNum - 1.2) / 10.8, 0, 1);
      const nAng = Math.PI * 0.85 + Math.PI * 1.3 * sNorm;
      const nr = Math.min(13, Math.min(sw, sh) * 0.36);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.moveTo(spdCx, meterCy);
      ctx.lineTo(spdCx + Math.cos(nAng) * nr, meterCy + Math.sin(nAng) * nr);
      ctx.stroke();
    } else if (speedStyle === 'pocket-watch') {
      const sNorm = clamp((speedNum - 1.2) / 10.8, 0, 1);
      const nAng = -Math.PI * 0.5 + Math.PI * 1.6 * sNorm;
      const nr = Math.min(11, Math.min(sw, sh) * 0.32);
      ctx.strokeStyle = '#3b1d06';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(spdCx, meterCy + 2);
      ctx.lineTo(spdCx + Math.cos(nAng) * nr, meterCy + 2 + Math.sin(nAng) * nr);
      ctx.stroke();
    }
  } else {
    ctx.fillStyle = '#14171d';
    ctx.fillRect(spdCx - 22, meterCy - 14, 44, 28);
    ctx.strokeStyle = theme.borderNormal;
    ctx.lineWidth = 1.3;
    ctx.strokeRect(spdCx - 22, meterCy - 14, 44, 28);
  }
  if (speedStyle === 'vinyl-clean') {
    ctx.fillStyle = isSv ? svColor : '#2d1c07';
    ctx.font = `900 ${slotSideW < 62 ? 7 : 8.5}px ui-monospace, Menlo, monospace`;
    ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : `${speedNum.toFixed(1)}`, spdCx, meterCy + 0.5);
  } else if (speedStyle === 'spd-pill') {
    ctx.fillStyle = '#ffffff';
    ctx.font = `900 ${slotSideW < 62 ? 8 : 9.5}px ui-monospace, Menlo, monospace`;
    ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : `SPD ${speedNum.toFixed(1)}`, spdCx, meterCy + 0.5);
  } else if (speedStyle === 'speed-header') {
    ctx.fillStyle = 'rgba(203, 213, 225, 0.72)';
    ctx.font = `700 ${slotSideW < 62 ? 6 : 7}px ui-monospace, Menlo, monospace`;
    ctx.fillText('SPEED', spdCx, meterCy - 7);
    ctx.fillStyle = isSv ? svColor : ts.speedColor;
    ctx.font = `900 ${slotSideW < 62 ? 10 : 12.5}px ui-monospace, Menlo, monospace`;
    ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : speedNum.toFixed(1), spdCx, meterCy + 6);
  } else if (speedStyle === 'led-box-x') {
    ctx.fillStyle = isSv ? svColor : '#f87171';
    ctx.font = `900 ${slotSideW < 62 ? 10 : 12.5}px ui-monospace, Menlo, monospace`;
    ctx.fillText(isSv ? `×${curScrollMult.toFixed(1)}` : `${speedNum.toFixed(1)}x`, spdCx, meterCy + 0.5);
  } else {
    ctx.fillStyle = isSv ? svColor : ts.speedColor;
    ctx.font = `900 ${slotSideW < 62 ? 8 : 9}px ui-monospace, Menlo, monospace`;
    ctx.fillText(isSv ? `×${curScrollMult.toFixed(2)}` : speedNum.toFixed(1), spdCx, meterCy + 11);
  }
  ctx.restore();

  const scrSp = getSkinSprite(`deck-${deck.id}-displayScore`, engine._onSpriteReady);
  const scrW = Math.max(120, Math.min(256, targetW - slotSideW * 2 - 42));
  const scrH = Math.min(fasciaH - 16, 46);
  const scrLeft = centerXDeck - scrW * 0.5;
  ctx.save();
  if (!drawHorizontal3Slice(ctx, scrSp, scrLeft, meterCy - scrH * 0.5, scrW, scrH, 0.20)) {
    ctx.fillStyle = 'rgba(10, 14, 14, 0.92)';
    ctx.fillRect(scrLeft, meterCy - scrH * 0.5, scrW, scrH);
    ctx.strokeStyle = isFever ? theme.judgeFever : theme.borderNormal;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(scrLeft, meterCy - scrH * 0.5, scrW, scrH);
  }
  const scrFont = scrW < 155 ? 14 : 18;
  const grdFont = scrW < 155 ? 16 : 21;
  if (scoreMode === 'rate-grade') {
    const rateStr = `${Number(rate ?? 100).toFixed(2)}%`;
    ctx.fillStyle = ts.scoreColor;
    ctx.font = `800 ${scrFont}px ui-monospace, Menlo, monospace`;
    ctx.fillText(rateStr, centerXDeck - scrW * 0.14, meterCy + 0.5, scrW * 0.56);
    ctx.fillStyle = grade === 'S' ? ts.gradeS : grade === 'A' ? '#bef264' : '#e2e8f0';
    ctx.font = `900 ${grdFont}px Georgia, ui-serif, serif`;
    ctx.fillText(grade === 'S' && rate >= 99 ? 'S+' : grade, centerXDeck + scrW * 0.30, meterCy + 0.5);
  } else if (scoreMode === 'score-only-7' || scoreMode === 'score-only-6') {
    const digits = scoreMode === 'score-only-6' ? 6 : 7;
    const padded = String(score).padStart(digits, '0').slice(-digits);
    ctx.font = `900 ${scrFont + 2}px ui-monospace, Menlo, monospace`;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.34)';
    ctx.fillText(padded, centerXDeck, meterCy + 0.5, scrW * 0.84);
    const activeIdx = padded.search(/[1-9]/);
    if (activeIdx >= 0) {
      ctx.fillStyle = ts.scoreColor;
      ctx.fillText(padded.slice(activeIdx).padStart(digits, ' '), centerXDeck, meterCy + 0.5, scrW * 0.84);
    }
  } else {
    ctx.fillStyle = ts.scoreColor;
    ctx.font = `900 ${scrFont}px ui-monospace, Menlo, monospace`;
    ctx.fillText(String(score).padStart(7, '0'), centerXDeck - scrW * 0.11, meterCy + 0.5, scrW * 0.62);
    ctx.fillStyle = grade === 'S' ? ts.gradeS : grade === 'A' ? '#bef264' : '#e2e8f0';
    ctx.font = `900 ${grdFont}px ui-monospace, Menlo, monospace`;
    ctx.fillText(grade, centerXDeck + scrW * 0.34, meterCy + 0.5);
  }
  ctx.restore();

  const badgeSp = getSkinSprite(`deck-${deck.id}-badgeMode`, engine._onSpriteReady);
  ctx.save();
  if (badgeSp && hasDrawImg) {
    const maxBw = slotSideW - 4;
    const maxBh = Math.min(fasciaH - 12, 52);
    const sc = Math.min(maxBw / Math.max(1, badgeSp.naturalWidth), maxBh / Math.max(1, badgeSp.naturalHeight));
    const bw = badgeSp.naturalWidth * sc;
    const bh = badgeSp.naturalHeight * sc;
    ctx.drawImage(badgeSp, modeCx - bw * 0.5, meterCy - bh * 0.5, bw, bh);
  } else {
    ctx.fillStyle = isFever ? '#b45309' : '#1b2116';
    ctx.fillRect(modeCx - 22, meterCy - 13, 44, 26);
  }
  ctx.fillStyle = isFever ? '#fef08a' : ts.badgeColor;
  ctx.font = `900 ${slotSideW < 62 ? 8 : 9.5}px ui-monospace, Menlo, monospace`;
  const badgeLabel = dl.badgeStyle === 'fever-plate'
    ? (isFever ? `×${engine.feverMult}` : 'FEVER')
    : (isFever ? `×${engine.feverMult}` : `Lv.${engine.chart?.level || 1}`);
  ctx.fillText(badgeLabel, modeCx, meterCy + 0.5);
  ctx.restore();
}
