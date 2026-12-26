// djxsl/js/engine/note-renderer.js
// DJ.xsl 音符、长条（含漏按/早松暗灰态）与侧键高亮预警渲染模块（可独立热替换）

import { clamp } from '#core/utils';
import { getPlayTheme, getSideAlertStyle } from '#core/play-themes';
import {
  drawRoundedRect,
  drawStarburstPath,
  getSkinSprite,
  safeHexRgb,
  traceChamferRect,
} from '#engine/canvas-primitives';

export function computeSideTrackWarnings(engine, visualSongMs, leadMs = 1600) {
  const res = {
    L: { active: false, dt: Infinity, progress: 0, urgent: false, isHold: false },
    R: { active: false, dt: Infinity, progress: 0, urgent: false, isHold: false },
  };
  if (!engine.notesState || !engine.notesState.length) return res;
  for (const n of engine.notesState) {
    if (n.headJudged || n.missed) continue;
    if (n.lane !== 'L' && n.lane !== 'R') continue;
    const dt = n.timeMs - visualSongMs;
    if (dt < -80 || dt > leadMs) continue;
    const slot = res[n.lane];
    if (!slot.active || dt < slot.dt) {
      slot.active = true;
      slot.dt = dt;
      slot.progress = clamp(1 - dt / leadMs, 0, 1);
      slot.urgent = dt <= 550;
      slot.isHold = n.type === 'side_hold';
    }
  }
  return res;
}

export function getSideWarningBoxY(geo, boxH) {
  // 严格置于顶部 SOFLAN 横幅 / 顶冠下方 与 中央 COMBO (judgeY - 210) 之间的安全阅读带，零遮挡！
  const comboY = geo.judgeY - 210;
  const safeTop = Math.max(68, (geo.top || 0) + 18);
  const safeMaxBottom = Math.max(safeTop + boxH, comboY - 36);
  const maxY = Math.max(safeTop, safeMaxBottom - boxH);
  const preferred = Math.round((geo.top || 0) + (geo.judgeY - (geo.top || 0)) * 0.24);
  return clamp(preferred, safeTop, maxY);
}

export function drawSideTrackWarnings(engine, ctx, geo, warn, sideKeyLabels, now) {
  if (geo.isM8) return;
  const theme = getPlayTheme(engine.playTheme).palette;
  const alertStyle = getSideAlertStyle(engine.sideAlertStyle).id;
  const bothActive = Boolean(warn.L?.active && warn.R?.active);

  // 1) 外侧轨纵向预热发光导带（所有风格通用，保证视线能直接关联外侧轨）
  for (const side of ['L', 'R']) {
    const info = warn[side];
    if (!info?.active) continue;
    const isLeft = side === 'L';
    const pulse = engine.reducedMotion ? 0.85 : 0.62 + 0.36 * Math.sin(now * (info.urgent ? 0.026 : 0.013));
    const sx = isLeft ? geo.sideLeftX : geo.sideRightX;
    const preGrad = ctx.createLinearGradient(0, 0, 0, geo.judgeY);
    preGrad.addColorStop(0, `rgba(251, 191, 36, ${0.08 * pulse})`);
    preGrad.addColorStop(0.6, `rgba(251, 191, 36, ${0.22 * pulse})`);
    preGrad.addColorStop(1, `rgba(251, 191, 36, ${(info.urgent ? 0.48 : 0.30) * pulse})`);
    ctx.save();
    ctx.fillStyle = preGrad;
    ctx.fillRect(sx, 0, geo.sideW, geo.judgeY);
    ctx.strokeStyle = `rgba(254, 243, 199, ${0.82 * pulse})`;
    ctx.lineWidth = info.urgent ? 3 : 2;
    ctx.strokeRect(sx + 1, 1, geo.sideW - 2, geo.judgeY - 2);
    ctx.restore();
  }

  // 2) 风格 4：顶部宽幅横幅（banner-flash）
  if (alertStyle === 'banner-flash') {
    if (!warn.L?.active && !warn.R?.active) return;
    const urgent = Boolean((warn.L?.active && warn.L.urgent) || (warn.R?.active && warn.R.urgent));
    const pulse = engine.reducedMotion ? 0.9 : 0.72 + 0.28 * Math.sin(now * (urgent ? 0.026 : 0.014));
    const bx = geo.left + 8;
    const bw = geo.width - 16;
    const bh = 56;
    const by = getSideWarningBoxY(geo, bh);
    const prog = Math.max(warn.L?.active ? warn.L.progress : 0, warn.R?.active ? warn.R.progress : 0);
    const label = bothActive
      ? `⚠ BOTH SIDES  [${sideKeyLabels[0] || 'L⇧'} / ${sideKeyLabels[1] || 'R⇧'}]`
      : warn.L?.active
        ? `◀ LEFT SIDE TRACK  [${sideKeyLabels[0] || 'L⇧'}${warn.L.isHold ? ' HOLD' : ''}]`
        : `RIGHT SIDE TRACK  [${warn.R.isHold ? 'HOLD ' : ''}${sideKeyLabels[1] || 'R⇧'}] ▶`;
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.86 + 0.14 * pulse);
    drawRoundedRect(ctx, bx, by, bw, bh, 10);
    ctx.fillStyle = theme.sideTrackAlertBg;
    ctx.fill();
    ctx.lineWidth = urgent ? 3 : 2.2;
    ctx.strokeStyle = urgent ? '#fde047' : theme.sideTrackAlertEdge;
    ctx.shadowColor = urgent ? '#fde047' : theme.sideTrackAlertEdge;
    ctx.shadowBlur = urgent ? 18 : 10;
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.fillStyle = theme.sideTrackAlertText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${bw >= 260 ? 16 : 13}px ui-monospace, Menlo, monospace`;
    ctx.fillText(label, bx + bw * 0.5, by + bh * 0.42, Math.max(60, bw - 22));

    const pad = 14;
    ctx.fillStyle = 'rgba(0,0,0,0.42)';
    ctx.fillRect(bx + pad, by + bh - 11, bw - pad * 2, 4.5);
    ctx.fillStyle = urgent ? '#fde047' : theme.sideTrackAlertEdge;
    ctx.fillRect(bx + pad, by + bh - 11, (bw - pad * 2) * clamp(prog, 0.06, 1), 4.5);
    ctx.restore();
    return;
  }

  // 3) 左右分侧预警风格：respect / arrow-wave / edge-glow
  for (const side of ['L', 'R']) {
    const info = warn[side];
    if (!info?.active) continue;
    const isLeft = side === 'L';
    const keyLbl = sideKeyLabels[isLeft ? 0 : 1] || (isLeft ? 'L⇧' : 'R⇧');
    const pulse = engine.reducedMotion ? 0.88 : 0.68 + 0.32 * Math.sin(now * (info.urgent ? 0.026 : 0.013));

    if (alertStyle === 'edge-glow') {
      const gw = Math.max(44, Math.round(geo.width * 0.28));
      const gx = isLeft ? geo.left : geo.right - gw;
      const grad = ctx.createLinearGradient(isLeft ? gx : gx + gw, 0, isLeft ? gx + gw : gx, 0);
      grad.addColorStop(0, info.urgent ? `rgba(253, 224, 71, ${0.44 * pulse})` : `rgba(251, 191, 36, ${0.32 * pulse})`);
      grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.save();
      ctx.fillStyle = grad;
      ctx.fillRect(gx, 0, gw, geo.judgeY);
      const badgeW = Math.min(120, Math.max(82, (geo.width - 16) * 0.46));
      const badgeH = 38;
      const bbx = isLeft ? geo.left + 6 : geo.right - badgeW - 6;
      const bby = getSideWarningBoxY(geo, badgeH);
      drawRoundedRect(ctx, bbx, bby, badgeW, badgeH, 8);
      ctx.fillStyle = theme.sideTrackAlertBg;
      ctx.fill();
      ctx.lineWidth = info.urgent ? 2.6 : 2;
      ctx.strokeStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.stroke();
      ctx.fillStyle = theme.sideTrackAlertText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 12.5px ui-monospace, Menlo, monospace';
      ctx.fillText(isLeft ? `◀ ${keyLbl}` : `${keyLbl} ▶`, bbx + badgeW * 0.5, bby + 14, Math.max(36, badgeW - 12));
      ctx.font = '700 9px ui-monospace, Menlo, monospace';
      ctx.fillStyle = theme.sideTrackAlertEdge;
      ctx.fillText(info.isHold ? 'SIDE HOLD' : 'SIDE TRACK', bbx + badgeW * 0.5, bby + 28, Math.max(36, badgeW - 12));
      ctx.restore();
      continue;
    }

    if (alertStyle === 'arrow-wave') {
      const boxW = Math.min(156, Math.max(96, (geo.width - 14) * 0.48));
      const boxH = 64;
      const bx = isLeft ? geo.left + 5 : geo.right - boxW - 5;
      const by = getSideWarningBoxY(geo, boxH);
      const waveShift = engine.reducedMotion ? 0 : Math.sin(now * 0.018) * 5 * (isLeft ? -1 : 1);
      ctx.save();
      ctx.globalAlpha = Math.min(1, 0.86 + 0.14 * pulse);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.shadowColor = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.shadowBlur = info.urgent ? 18 : 10;
      ctx.font = `900 ${boxW >= 122 ? 28 : 22}px ui-monospace, Menlo, monospace`;
      ctx.fillText(isLeft ? '◀◀◀' : '▶▶▶', bx + boxW * 0.5 + waveShift, by + 20);
      ctx.shadowBlur = 0;

      const pillX = bx + 4;
      const pillW = boxW - 8;
      drawRoundedRect(ctx, pillX, by + 38, pillW, 24, 999);
      ctx.fillStyle = theme.sideTrackAlertBg;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
      ctx.stroke();

      ctx.fillStyle = theme.sideTrackAlertText;
      ctx.font = `900 ${pillW >= 118 ? 11.5 : 10}px ui-monospace, Menlo, monospace`;
      const arrowWaveLabel = `${isLeft ? 'L' : 'R'}-SIDE [${keyLbl}]${info.isHold ? ' H' : ''}`;
      ctx.fillText(arrowWaveLabel, bx + boxW * 0.5, by + 50, Math.max(40, pillW - 14));
      ctx.restore();
      continue;
    }

    // 默认：respect 发光 SIDE TRACK 玻璃预警牌（位于安全阅读带，绝不碰撞 COMBO / MAX 100%）
    const halfW = (geo.width - 14) * 0.5;
    const boxW = Math.min(156, Math.max(96, halfW));
    const boxH = 66;
    const bx = isLeft ? geo.left + 5 : geo.right - boxW - 5;
    const by = getSideWarningBoxY(geo, boxH);

    ctx.save();
    ctx.globalAlpha = info.urgent ? Math.min(1, 0.92 + 0.08 * pulse) : 0.84 + 0.16 * pulse;
    drawRoundedRect(ctx, bx, by, boxW, boxH, 9);
    ctx.fillStyle = theme.sideTrackAlertBg;
    ctx.fill();

    ctx.save();
    if (typeof ctx.clip === 'function') ctx.clip();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.lineWidth = 6;
    for (let x = bx - boxH; x < bx + boxW + boxH; x += 20) {
      ctx.beginPath();
      ctx.moveTo(x, by + boxH);
      ctx.lineTo(x + boxH * 0.8, by);
      ctx.stroke();
    }
    ctx.restore();

    drawRoundedRect(ctx, bx, by, boxW, boxH, 9);
    ctx.lineWidth = info.urgent ? 3 : 2.2;
    ctx.strokeStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
    ctx.shadowColor = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
    ctx.shadowBlur = info.urgent ? 16 : 9;
    ctx.stroke();
    ctx.shadowBlur = 0;

    ctx.fillStyle = theme.sideTrackAlertText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${boxW >= 122 ? 17 : 14}px ui-monospace, Menlo, monospace`;
    ctx.fillText('SIDE', bx + boxW * 0.5, by + 18, Math.max(42, boxW - 14));
    ctx.fillText('TRACK', bx + boxW * 0.5, by + 35, Math.max(42, boxW - 14));

    ctx.font = '800 10px ui-monospace, Menlo, monospace';
    ctx.fillStyle = info.urgent ? '#fef08a' : theme.sideTrackAlertEdge;
    ctx.fillText(
      isLeft ? `◀ ${keyLbl}${info.isHold ? ' HOLD' : ''}` : `${info.isHold ? 'HOLD ' : ''}${keyLbl} ▶`,
      bx + boxW * 0.5,
      by + 50,
      Math.max(42, boxW - 14)
    );

    const barPad = 9;
    const barW = boxW - barPad * 2;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.42)';
    ctx.fillRect(bx + barPad, by + boxH - 7, barW, 4);
    ctx.fillStyle = info.urgent ? '#fde047' : theme.sideTrackAlertEdge;
    ctx.fillRect(bx + barPad, by + boxH - 7, barW * clamp(info.progress, 0.06, 1), 4);
    ctx.restore();
  }
}

export function isHoldDimmed(note) {
  return Boolean(note && (note.missed || note.releasedEarly || note.headBroken));
}

export function drawStyledTapNote(engine, ctx, lx, y, lw, nh, isOuter, theme, noteSkin, laneIndex = 0, laneCount = 4) {
  const base = isOuter ? theme.noteOuter : theme.noteInner;
  const core = isOuter ? theme.noteOuterCore : theme.noteInnerCore;
  const rim = theme.noteDarkRim || 'rgba(10, 15, 22, 0.85)';
  const [gr, gg, gb] = safeHexRgb(base, theme.noteGlowRgb || [182, 209, 100]);
  const h = Math.max(nh, 15);
  const top = y - h * 0.5;
  const cx = lx + lw * 0.5;
  const hasRadial = typeof ctx.createRadialGradient === 'function';
  const hasLinear = typeof ctx.createLinearGradient === 'function';
  const hasQuad = typeof ctx.quadraticCurveTo === 'function';

  ctx.save();

  // 优先使用 Nano Banana 双色分离透明 WebP 音符精灵（outer 银白 / inner 彩核，高速读谱一眼秒分）
  const roleSuffix = isOuter ? 'outer' : 'inner';
  const noteSprite = getSkinSprite(`note-${noteSkin}-${roleSuffix}`, engine._onSpriteReady);
  if (noteSprite && typeof ctx.drawImage === 'function') {
    const natRatio = noteSprite.naturalWidth / Math.max(1, noteSprite.naturalHeight);
    let sw;
    let sh;
    if (noteSkin === 'classic' || noteSkin === 'pill') {
      sw = lw * 0.99;
      sh = Math.max(14, Math.min(26, sw / natRatio));
    } else if (noteSkin === 'leaf') {
      sw = lw * 1.0;
      sh = Math.max(16, Math.min(28, sw / natRatio));
    } else if (noteSkin === 'diamond') {
      sw = lw * 0.94;
      sh = Math.max(18, Math.min(32, sw / natRatio));
    } else {
      sh = Math.min(lw * 0.78, noteSkin === 'circle' ? 36 : 32);
      sw = sh * natRatio;
    }
    // 底层克制光晕，增强暗色轨道立体感
    if (hasRadial) {
      const tint = isOuter ? '248, 250, 252' : `${gr}, ${gg}, ${gb}`;
      const g = ctx.createRadialGradient(cx, y, 2, cx, y, Math.max(sw, sh) * 0.56);
      g.addColorStop(0, `rgba(${tint}, ${isOuter ? 0.24 : 0.30})`);
      g.addColorStop(1, `rgba(${tint}, 0)`);
      ctx.fillStyle = g;
      ctx.fillRect(cx - sw * 0.64, y - sh * 0.64, sw * 1.28, sh * 1.28);
    }
    if (noteSkin === 'arrow') {
      // 原图箭头朝下 (+PI/2)，按 4B/6B 轨道方向精确旋转
      const angles4 = [Math.PI, Math.PI * 0.5, -Math.PI * 0.5, 0];
      const angles6 = [Math.PI, Math.PI * 0.75, Math.PI * 0.5, -Math.PI * 0.5, -Math.PI * 0.25, 0];
      const ang = laneCount >= 6
        ? (angles6[laneIndex % angles6.length] ?? 0)
        : (angles4[laneIndex % angles4.length] ?? 0);
      ctx.translate(cx, y);
      ctx.rotate(ang - Math.PI * 0.5);
      ctx.drawImage(noteSprite, -sw * 0.5, -sh * 0.5, sw, sh);
    } else {
      ctx.drawImage(noteSprite, cx - sw * 0.5, y - sh * 0.5, sw, sh);
    }
    ctx.restore();
    return;
  }

  if (noteSkin === 'circle') {
    // 对标《蔚蓝档案》光环 Note + osu!mania tekkito2：精密光环轮盘（无塑料球感，高速极锐利）
    const r = Math.min(lw * 0.42, 19.5);
    const outerAccent = isOuter ? '#f1f5f9' : base;
    const coreTint = isOuter ? '#ffffff' : core;

    // L1 极贴边微柔光（克制不溢散，避免高密纵连糊边）
    if (hasRadial) {
      const glow = ctx.createRadialGradient(cx, y, r * 0.88, cx, y, r * 1.18);
      glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.24)`);
      glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, y, r * 1.18, 0, Math.PI * 2);
      ctx.fill();
    }

    // L2 外圈深色隔离底盘（拉高与黑底轨道的边缘对比）
    ctx.beginPath();
    ctx.arc(cx, y, r, 0, Math.PI * 2);
    ctx.fillStyle = '#0d131a';
    ctx.fill();

    // L2b 外圈第一层锐利银白描边
    ctx.lineWidth = 2.0;
    ctx.strokeStyle = '#f8fafc';
    ctx.stroke();

    // L2c 第二层间隔银白细光环
    ctx.beginPath();
    ctx.arc(cx, y, r * 0.84, 0, Math.PI * 2);
    ctx.strokeStyle = outerAccent;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // L3 深色内环轮盘底色
    ctx.beginPath();
    ctx.arc(cx, y, r * 0.72, 0, Math.PI * 2);
    ctx.fillStyle = isOuter ? 'rgba(30, 41, 59, 0.92)' : `rgba(${Math.max(8, Math.round(gr * 0.22))}, ${Math.max(12, Math.round(gg * 0.22))}, ${Math.max(20, Math.round(gb * 0.26))}, 0.92)`;
    ctx.fill();

    // L4 内环 8 等分精密辐射刻度纹路（光环表盘质感）
    ctx.strokeStyle = isOuter ? 'rgba(241, 245, 249, 0.56)' : `rgba(${gr}, ${gg}, ${gb}, 0.72)`;
    ctx.lineWidth = 1.25;
    for (let k = 0; k < 8; k++) {
      const ang = (Math.PI / 4) * k;
      const innerTick = r * (k % 2 === 0 ? 0.48 : 0.56);
      const outerTick = r * 0.71;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * innerTick, y + Math.sin(ang) * innerTick);
      ctx.lineTo(cx + Math.cos(ang) * outerTick, y + Math.sin(ang) * outerTick);
      ctx.stroke();
    }

    // L5 高对比平实明亮内芯（外轨冰白/暖白、内轨清透天蓝/青绿）
    ctx.beginPath();
    ctx.arc(cx, y, r * 0.42, 0, Math.PI * 2);
    if (hasRadial) {
      const cg = ctx.createRadialGradient(cx, y, 0, cx, y, r * 0.42);
      cg.addColorStop(0, '#ffffff');
      cg.addColorStop(0.55, coreTint);
      cg.addColorStop(1, outerAccent);
      ctx.fillStyle = cg;
    } else {
      ctx.fillStyle = coreTint;
    }
    ctx.fill();

    // 内芯锐利白描边 + 中心小基准点
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, y, Math.max(1.8, r * 0.12), 0, Math.PI * 2);
    ctx.fillStyle = isOuter ? 'rgba(51, 65, 85, 0.65)' : '#ffffff';
    ctx.fill();

    ctx.restore();
    return;
  }

  if (noteSkin === 'arrow') {
    // 对标 osu!mania almond skin 4：圆角钝头粗箭头 + 纯白实线外描边，高速辨识度极高
    const angles4 = [Math.PI, Math.PI * 0.5, -Math.PI * 0.5, 0];
    const angles6 = [Math.PI, Math.PI * 0.75, Math.PI * 0.5, -Math.PI * 0.5, -Math.PI * 0.25, 0];
    const ang = laneCount >= 6
      ? (angles6[laneIndex % angles6.length] ?? 0)
      : (angles4[laneIndex % angles4.length] ?? 0);
    const sz = Math.min(lw * 0.41, 18.5);
    ctx.translate(cx, y);
    ctx.rotate(ang);

    const traceChunkyArrow = (s) => {
      ctx.beginPath();
      // 钝头宽翼粗箭头
      ctx.moveTo(s * 0.94, 0);
      ctx.lineTo(s * 0.04, -s * 0.88);
      ctx.lineTo(-s * 0.22, -s * 0.68);
      ctx.lineTo(s * 0.04, -s * 0.42);
      ctx.lineTo(-s * 0.88, -s * 0.42);
      ctx.lineTo(-s * 0.88, s * 0.42);
      ctx.lineTo(s * 0.04, s * 0.42);
      ctx.lineTo(-s * 0.22, s * 0.68);
      ctx.lineTo(s * 0.04, s * 0.88);
      ctx.closePath();
    };

    // L1 极贴合微暗影底托
    traceChunkyArrow(sz);
    ctx.lineWidth = 4.6;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.52)';
    if ('lineJoin' in ctx) ctx.lineJoin = 'round';
    ctx.stroke();

    // L2 主体饱满渐变填充
    if (hasLinear) {
      const ag = ctx.createLinearGradient(-sz * 0.88, 0, sz * 0.94, 0);
      ag.addColorStop(0, base);
      ag.addColorStop(0.68, core);
      ag.addColorStop(1, '#ffffff');
      ctx.fillStyle = ag;
    } else {
      ctx.fillStyle = base;
    }
    ctx.fill();

    // L3 清晰均匀的纯白实线外描边（almond 风格标志特征）
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    // L4 内部简约高光 V 标（增强方向瞬时锁定）
    ctx.beginPath();
    ctx.moveTo(sz * 0.52, 0);
    ctx.lineTo(sz * 0.02, -sz * 0.34);
    ctx.lineTo(sz * 0.14, 0);
    ctx.lineTo(sz * 0.02, sz * 0.34);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
    ctx.fill();

    ctx.restore();
    return;
  }

  if (noteSkin === 'diamond') {
    // 晶棱宝石：六角折光晶块 + 紧致外发光 + 上下双面受光切面 + 内核十字棱线 + 镜面反光
    const ch = Math.min(11, lw * 0.22);
    const traceHex = (ox, oy, w, hh, c) => {
      ctx.beginPath();
      ctx.moveTo(ox + c, oy);
      ctx.lineTo(ox + w - c, oy);
      ctx.lineTo(ox + w, oy + hh * 0.5);
      ctx.lineTo(ox + w - c, oy + hh);
      ctx.lineTo(ox + c, oy + hh);
      ctx.lineTo(ox, oy + hh * 0.5);
      ctx.closePath();
    };

    // L1 紧致外发光
    if (hasRadial) {
      const glow = ctx.createRadialGradient(cx, y, h * 0.3, cx, y, lw * 0.58);
      glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.28)`);
      glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(lx - 8, top - 8, lw + 16, h + 16);
    }

    // L2 深色外框 + L3 主体折光渐变
    traceHex(lx, top, lw, h, ch);
    ctx.strokeStyle = rim;
    ctx.lineWidth = 3.2;
    ctx.stroke();
    if (hasLinear) {
      const dg = ctx.createLinearGradient(0, top, 0, top + h);
      dg.addColorStop(0, '#ffffff');
      dg.addColorStop(0.26, core);
      dg.addColorStop(0.55, base);
      dg.addColorStop(1, `rgba(${Math.max(0, gr - 55)}, ${Math.max(0, gg - 55)}, ${Math.max(0, gb - 55)}, 0.96)`);
      ctx.fillStyle = dg;
    } else {
      ctx.fillStyle = base;
    }
    ctx.fill();

    // L4 上受光斜切面 + 下暗面棱线
    ctx.beginPath();
    ctx.moveTo(lx + ch, top + 1);
    ctx.lineTo(lx + lw - ch, top + 1);
    ctx.lineTo(lx + lw - 4, y);
    ctx.lineTo(lx + 4, y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)';
    ctx.fill();

    // 外圈高光描边
    traceHex(lx, top, lw, h, ch);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // L5 内部晶核与切面棱线
    traceHex(lx + 6, top + 3.5, Math.max(8, lw - 12), Math.max(6, h - 7), Math.max(4, ch - 3));
    ctx.fillStyle = core;
    ctx.globalAlpha = 0.88;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 中心棱脊闪线
    ctx.beginPath();
    ctx.moveTo(lx + 4, y);
    ctx.lineTo(lx + lw - 4, y);
    ctx.moveTo(cx, top + 2);
    ctx.lineTo(cx, top + h - 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.56)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // L6 左上角镜面折光点
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    drawStarburstPath(ctx, lx + ch + 5, top + 4.5, 4.5, 3.2, 1.0);
    ctx.fill();

    ctx.restore();
    return;
  }

  if (noteSkin === 'pill') {
    // 霓虹丸粒：磨砂灯管胶囊 + 紧致外发光 + 双层描边 + 居中亮芯 + 双端高光帽 + 顶部玻璃弧光
    const rad = h * 0.5;
    if (hasRadial) {
      const glow = ctx.createRadialGradient(cx, y, h * 0.25, cx, y, lw * 0.56);
      glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.34)`);
      glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(lx - 8, top - 8, lw + 16, h + 16);
    }

    // L2 深色描边 + L3 上下渐变主体
    drawRoundedRect(ctx, lx, top, lw, h, rad);
    ctx.strokeStyle = rim;
    ctx.lineWidth = 3.2;
    ctx.stroke();
    if (hasLinear) {
      const pg = ctx.createLinearGradient(0, top, 0, top + h);
      pg.addColorStop(0, '#ffffff');
      pg.addColorStop(0.24, core);
      pg.addColorStop(0.76, base);
      pg.addColorStop(1, `rgba(${Math.max(0, gr - 50)}, ${Math.max(0, gg - 50)}, ${Math.max(0, gb - 50)}, 0.96)`);
      ctx.fillStyle = pg;
    } else {
      ctx.fillStyle = base;
    }
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // L5 居中霓虹灯管芯
    const innerH = Math.max(4, h * 0.36);
    const innerPad = 7;
    drawRoundedRect(ctx, lx + innerPad, y - innerH * 0.5, Math.max(6, lw - innerPad * 2), innerH, innerH * 0.5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fill();

    // 双端胶囊微高光点
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(lx + rad, y, Math.max(1.8, h * 0.14), 0, Math.PI * 2);
    ctx.arc(lx + lw - rad, y, Math.max(1.8, h * 0.14), 0, Math.PI * 2);
    ctx.fill();

    // L6 顶部玻璃镜面反光带
    const sheenW = Math.max(8, lw - rad * 2 - 4);
    drawRoundedRect(ctx, lx + rad + 2, top + 1.8, sheenW, Math.max(2, h * 0.18), 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.62)';
    ctx.fill();

    ctx.restore();
    return;
  }

  if (noteSkin === 'flat') {
    // 保留极简平条兼容分支
    ctx.fillStyle = base;
    ctx.fillRect(lx, y - h * 0.38, lw, h * 0.76);
    ctx.fillStyle = 'rgba(255,255,255,0.88)';
    ctx.fillRect(lx, y - h * 0.38, lw, Math.max(2, h * 0.18));
    ctx.strokeStyle = rim;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(lx, y - h * 0.38, lw, h * 0.76);
    ctx.restore();
    return;
  }

  if (noteSkin === 'leaf') {
    // 小松嫩叶：晨露琉璃叶形 + 柔金微晕 + 渐变叶肉 + 主叶脉与对称侧叶脉 + 露珠高光
    const lh = Math.max(h + 2, 17);
    const lTop = y - lh * 0.5;
    if (hasRadial) {
      const glow = ctx.createRadialGradient(cx, y, lh * 0.25, cx, y, lw * 0.56);
      glow.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0.28)`);
      glow.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(lx - 8, lTop - 8, lw + 16, lh + 16);
    }

    if (!hasQuad) {
      ctx.fillStyle = base;
      ctx.fillRect(lx, lTop, lw, lh);
      ctx.fillStyle = core;
      ctx.fillRect(lx + 6, y - 1.5, Math.max(6, lw - 12), 3);
      ctx.restore();
      return;
    }

    const r = Math.min(lh * 0.72, 12);
    const traceLeaf = () => {
      ctx.beginPath();
      ctx.moveTo(lx, lTop + r);
      ctx.quadraticCurveTo(lx, lTop, lx + r, lTop);
      ctx.lineTo(lx + lw - 2, lTop);
      ctx.quadraticCurveTo(lx + lw, lTop, lx + lw, lTop + lh * 0.36);
      ctx.lineTo(lx + lw, lTop + lh - r);
      ctx.quadraticCurveTo(lx + lw, lTop + lh, lx + lw - r, lTop + lh);
      ctx.lineTo(lx + 2, lTop + lh);
      ctx.quadraticCurveTo(lx, lTop + lh, lx, lTop + lh * 0.64);
      ctx.closePath();
    };

    // L2 深色对比边
    traceLeaf();
    ctx.strokeStyle = rim;
    ctx.lineWidth = 3.0;
    ctx.stroke();

    // L3 晨露渐变填充
    if (hasLinear) {
      const lg = ctx.createLinearGradient(lx, lTop, lx + lw, lTop + lh);
      lg.addColorStop(0, '#ffffff');
      lg.addColorStop(0.28, base);
      lg.addColorStop(0.75, core);
      lg.addColorStop(1, `rgba(${Math.max(0, gr - 38)}, ${Math.max(0, gg - 30)}, ${Math.max(0, gb - 40)}, 0.96)`);
      ctx.fillStyle = lg;
    } else {
      ctx.fillStyle = base;
    }
    ctx.fill();

    // L2b 奶油亮边
    ctx.strokeStyle = 'rgba(254, 249, 195, 0.88)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // L5 弧形主叶脉 + 左右细侧叶脉
    ctx.beginPath();
    ctx.moveTo(lx + 5, lTop + lh - 4);
    ctx.quadraticCurveTo(cx, y - 1, lx + lw - 5, lTop + 4);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.lineWidth = 1.6;
    if ('lineCap' in ctx) ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.moveTo(cx - lw * 0.14, y + 1);
    ctx.lineTo(cx - lw * 0.24, y - lh * 0.24);
    ctx.moveTo(cx, y - 0.5);
    ctx.lineTo(cx + lw * 0.12, y + lh * 0.28);
    ctx.moveTo(cx + lw * 0.16, y - 2);
    ctx.lineTo(cx + lw * 0.08, y - lh * 0.3);
    ctx.stroke();

    // L6 顶部晨露镜面高光点
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.beginPath();
    ctx.arc(lx + lw * 0.22, lTop + lh * 0.28, 2.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
    return;
  }

  // classic（经典光条 · 对标 DJMAX RESPECT V 默认：略扁圆角 + 柔和渐变 + 顶部白高光 + 上下微羽化）
  const chClassic = Math.max(12.5, Math.round(h * 0.86));
  const cTop = y - chClassic * 0.5;
  if (hasLinear) {
    // 上下微羽化柔光垫层（收敛克制）
    const feather = ctx.createLinearGradient(0, cTop - 3, 0, cTop + chClassic + 3);
    feather.addColorStop(0, `rgba(${gr}, ${gg}, ${gb}, 0)`);
    feather.addColorStop(0.24, `rgba(${gr}, ${gg}, ${gb}, 0.22)`);
    feather.addColorStop(0.76, `rgba(${gr}, ${gg}, ${gb}, 0.22)`);
    feather.addColorStop(1, `rgba(${gr}, ${gg}, ${gb}, 0)`);
    ctx.fillStyle = feather;
    ctx.fillRect(lx, cTop - 3, lw, chClassic + 6);
  }

  // 主体略扁圆角渐变光条
  drawRoundedRect(ctx, lx, cTop, lw, chClassic, 4);
  ctx.strokeStyle = rim;
  ctx.lineWidth = 2.0;
  ctx.stroke();
  if (hasLinear) {
    const cg = ctx.createLinearGradient(0, cTop, 0, cTop + chClassic);
    cg.addColorStop(0, '#ffffff');
    cg.addColorStop(0.26, core);
    cg.addColorStop(0.68, base);
    cg.addColorStop(1, `rgba(${Math.max(0, gr - 52)}, ${Math.max(0, gg - 52)}, ${Math.max(0, gb - 52)}, 0.96)`);
    ctx.fillStyle = cg;
  } else {
    ctx.fillStyle = base;
  }
  ctx.fill();

  // 柔和白细边
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
  ctx.lineWidth = 1.0;
  ctx.stroke();

  // 顶部轻柔白高光带 + 居中柔和亮芯
  drawRoundedRect(ctx, lx + 3, cTop + 1.4, Math.max(6, lw - 6), Math.max(2, chClassic * 0.22), 1.5);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.fill();
  drawRoundedRect(ctx, lx + 6, y - 1.2, Math.max(4, lw - 12), 2.8, 1.4);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
  ctx.fill();

  ctx.restore();
}


export function drawStyledHoldBody(engine, ctx, lx, topY, lw, bodyH, yHead, capH, holding, isDimmed, isSideHold, theme, holdStyle, now, noteSkin = engine.noteSkin, showHeadCap = true) {
  const baseFill = isSideHold
    ? (holding ? theme.sideHoldActive : theme.sideHoldBody)
    : (holding ? theme.holdBodyActive : theme.holdBody);
  const edgeColor = isSideHold ? theme.sideNoteEdge : theme.holdEdge;
  const capColor = isSideHold ? (holding ? '#ffffff' : theme.sideNoteEdge) : (holding ? '#ffffff' : theme.holdCap);
  const [er, eg, eb] = safeHexRgb(edgeColor, [212, 255, 246]);
  const hasLinear = typeof ctx.createLinearGradient === 'function';
  const hasRadial = typeof ctx.createRadialGradient === 'function';

  ctx.save();
  const baseAlpha = Number.isFinite(ctx.globalAlpha) ? ctx.globalAlpha : 1;
  if (isDimmed) {
    // 失活/漏按/提前松手/起按 BREAK 长条：静止低饱和暗灰继续随谱下落，不放流光/脉冲/光晕，天然兼容 prefers-reduced-motion
    ctx.globalAlpha = baseAlpha * 0.56;
    if (hasLinear) {
      const dimGrad = ctx.createLinearGradient(lx, topY, lx + lw, topY);
      dimGrad.addColorStop(0, 'rgba(76, 82, 92, 0.34)');
      dimGrad.addColorStop(0.5, 'rgba(112, 118, 128, 0.48)');
      dimGrad.addColorStop(1, 'rgba(76, 82, 92, 0.34)');
      ctx.fillStyle = dimGrad;
    } else {
      ctx.fillStyle = 'rgba(90, 96, 106, 0.44)';
    }
    ctx.fillRect(lx, topY, lw, bodyH);

    // 居中极淡细线
    ctx.fillStyle = 'rgba(176, 184, 196, 0.22)';
    ctx.fillRect(lx + lw * 0.5 - 1, topY, 2, bodyH);

    // 双侧暗灰边轨
    ctx.fillStyle = 'rgba(148, 156, 168, 0.50)';
    ctx.fillRect(lx, topY, 2, bodyH);
    ctx.fillRect(lx + lw - 2, topY, 2, bodyH);

    // 低调暗灰尾帽（无白高光，保留明确收尾边界辅助读谱）
    if (bodyH > 12 && topY < yHead - 8) {
      const tailCapH = Math.max(3, capH * 0.36);
      ctx.fillStyle = 'rgba(148, 156, 168, 0.52)';
      ctx.fillRect(lx - 1, topY - tailCapH * 0.5, lw + 2, tailCapH);
    }

    // 柔和暗灰残断端边（仅在底边裁剪范围内绘制）
    if (showHeadCap) {
      const brokenCapH = Math.max(3.5, capH * 0.42);
      ctx.fillStyle = 'rgba(148, 156, 168, 0.52)';
      ctx.fillRect(lx - 1.5, yHead - brokenCapH * 0.5, lw + 3, brokenCapH);
    }

    ctx.restore();
    return;
  }

  ctx.globalAlpha = baseAlpha * (holding ? 0.92 : 0.78); // 未按中低透明度防遮挡

  if (holdStyle === 'pulse') {
    // 霓虹脉冲：半透明主体 + 居中激光芯 + 向上流动光节 + 双侧霓虹边
    if (hasLinear) {
      const bg = ctx.createLinearGradient(lx, 0, lx + lw, 0);
      bg.addColorStop(0, `rgba(${er}, ${eg}, ${eb}, 0.22)`);
      bg.addColorStop(0.5, baseFill);
      bg.addColorStop(1, `rgba(${er}, ${eg}, ${eb}, 0.22)`);
      ctx.fillStyle = bg;
    } else {
      ctx.fillStyle = baseFill;
    }
    ctx.fillRect(lx, topY, lw, bodyH);
    // 中心能量激光芯
    const coreW = Math.max(4, lw * (holding ? 0.30 : 0.22));
    ctx.fillStyle = holding ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.62)';
    ctx.fillRect(lx + (lw - coreW) * 0.5, topY, coreW, bodyH);
    // 动态向上疾行脉冲横纹
    const shift = engine.reducedMotion ? 0 : (now * (holding ? 0.22 : 0.14)) % 24;
    ctx.fillStyle = holding ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.22)';
    for (let yy = topY + bodyH - shift; yy > topY; yy -= 24) {
      ctx.fillRect(lx + 2, yy - 2, Math.max(4, lw - 4), 3.5);
    }
    ctx.fillStyle = holding ? '#ffffff' : edgeColor;
    ctx.fillRect(lx, topY, 2.2, bodyH);
    ctx.fillRect(lx + lw - 2.2, topY, 2.2, bodyH);
  } else if (holdStyle === 'crystal') {
    // 晶格导轨：双侧亮金属导轨 + 流动斜向折光晶格 + 居中微光丝
    ctx.fillStyle = baseFill;
    ctx.fillRect(lx, topY, lw, bodyH);
    ctx.save();
    ctx.beginPath();
    ctx.rect?.(lx, topY, lw, bodyH);
    if (typeof ctx.clip === 'function') ctx.clip();
    const drift = engine.reducedMotion ? 0 : (now * 0.08) % 18;
    ctx.strokeStyle = holding ? 'rgba(255,255,255,0.42)' : 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 2;
    for (let yy = topY - lw + drift; yy < topY + bodyH + lw; yy += 18) {
      ctx.beginPath();
      ctx.moveTo(lx, yy);
      ctx.lineTo(lx + lw, yy + lw * 0.65);
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.fillRect(lx + lw * 0.5 - 1, topY, 2, bodyH);
    ctx.fillStyle = holding ? '#ffffff' : edgeColor;
    ctx.fillRect(lx, topY, 3, bodyH);
    ctx.fillRect(lx + lw - 3, topY, 3, bodyH);
  } else if (holdStyle === 'block') {
    // 极简实心：高可读色柱 + 锐利亮边 + 中心细光丝
    ctx.fillStyle = baseFill;
    ctx.fillRect(lx + 1, topY, Math.max(6, lw - 2), bodyH);
    ctx.fillStyle = holding ? 'rgba(255,255,255,0.34)' : 'rgba(255,255,255,0.16)';
    ctx.fillRect(lx + lw * 0.5 - 2, topY, 4, bodyH);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = holding ? 2 : 1.3;
    ctx.strokeRect(lx + 1, topY, Math.max(6, lw - 2), bodyH);
  } else {
    // ribbon（默认流光丝带）：半透明丝带 + 流动光波扫光 + 两侧柔和亮边
    if (hasLinear) {
      const bodyGrad = ctx.createLinearGradient(lx, topY, lx + lw, topY);
      bodyGrad.addColorStop(0, `rgba(${er}, ${eg}, ${eb}, ${holding ? 0.45 : 0.25})`);
      bodyGrad.addColorStop(0.5, holding ? 'rgba(240, 255, 252, 0.88)' : baseFill);
      bodyGrad.addColorStop(1, `rgba(${er}, ${eg}, ${eb}, ${holding ? 0.45 : 0.25})`);
      ctx.fillStyle = bodyGrad;
    } else {
      ctx.fillStyle = baseFill;
    }
    ctx.fillRect(lx, topY, lw, bodyH);

    // 流动光效波带（按住时更快更亮）
    if (!engine.reducedMotion && bodyH > 20 && hasLinear) {
      const period = 84;
      const pos = ((now * (holding ? 0.16 : 0.08)) % period) / period;
      const waveY = topY + bodyH - pos * (bodyH + 40);
      const wg = ctx.createLinearGradient(0, waveY - 26, 0, waveY + 26);
      wg.addColorStop(0, 'rgba(255, 255, 255, 0)');
      wg.addColorStop(0.5, holding ? 'rgba(255, 255, 255, 0.42)' : 'rgba(255, 255, 255, 0.20)');
      wg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = wg;
      ctx.fillRect(lx + 2, Math.max(topY, waveY - 26), Math.max(4, lw - 4), Math.min(bodyH, 52));
    }

    // 居中纤细能量光丝
    ctx.fillStyle = holding ? 'rgba(255, 255, 255, 0.72)' : 'rgba(255, 255, 255, 0.34)';
    ctx.fillRect(lx + lw * 0.5 - 1.5, topY, 3, bodyH);

    // 两侧亮边导轨
    ctx.fillStyle = holding ? '#ffffff' : edgeColor;
    ctx.fillRect(lx, topY, 2, bodyH);
    ctx.fillRect(lx + lw - 2, topY, 2, bodyH);
  }

  if (!isDimmed) {
    const headCx = lx + lw * 0.5;
    const isCircleSkin = noteSkin === 'circle' && !isSideHold;

    // 尾端帽：circle 皮肤采用半圆形圆顶收口，与精密光环呼应；其他保持平直清晰端帽
    if (bodyH > 14 && topY < yHead - 10) {
      if (isCircleSkin) {
        const domeR = Math.min(lw * 0.44, 18);
        ctx.beginPath();
        ctx.arc(headCx, topY, domeR, Math.PI, 0);
        ctx.closePath();
        ctx.fillStyle = baseFill;
        ctx.fill();
        ctx.strokeStyle = edgeColor;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(headCx, topY, domeR * 0.52, Math.PI, 0);
        ctx.strokeStyle = 'rgba(255,255,255,0.78)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      } else {
        const tailCapH = Math.max(4, capH * 0.45);
        ctx.fillStyle = edgeColor;
        ctx.fillRect(lx - 1.5, topY - tailCapH * 0.5, lw + 3, tailCapH);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(lx + 2, topY - 1, Math.max(4, lw - 4), 2);
      }
    }

    // 头端克制柔光 + 端帽
    if (hasRadial) {
      const haloR = (holding ? 0.92 : 0.58) * Math.max(lw * 0.5, 16);
      const halo = ctx.createRadialGradient(headCx, yHead, 2, headCx, yHead, haloR);
      halo.addColorStop(0, `rgba(255, 255, 255, ${holding ? 0.48 : 0.24})`);
      halo.addColorStop(0.55, `rgba(${er}, ${eg}, ${eb}, ${holding ? 0.24 : 0.12})`);
      halo.addColorStop(1, `rgba(${er}, ${eg}, ${eb}, 0)`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(headCx, yHead, haloR, 0, Math.PI * 2);
      ctx.fill();
    }

    if (isCircleSkin) {
      // 圆环呼应头帽
      const hr = Math.min(lw * 0.34, 14);
      ctx.beginPath();
      ctx.arc(headCx, yHead, hr, 0, Math.PI * 2);
      ctx.fillStyle = '#0d131a';
      ctx.fill();
      ctx.lineWidth = 2.0;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(headCx, yHead, hr * 0.52, 0, Math.PI * 2);
      ctx.fillStyle = holding ? '#ffffff' : edgeColor;
      ctx.fill();
    } else {
      ctx.fillStyle = capColor;
      if (holdStyle === 'ribbon') {
        drawRoundedRect(ctx, lx - 2.5, yHead - capH * 0.66, lw + 5, capH, 4.5);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.88)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
      } else {
        ctx.fillRect(lx - 2.5, yHead - capH * 0.66, lw + 5, capH);
      }
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillRect(lx + 3, yHead - capH * 0.25, Math.max(4, lw - 6), 2.2);
    }
  }
  ctx.restore();
}

export function drawM8TapNote(ctx, lx, y, lw, nh, span, lane, noteStyleObj, isStyledM8, mPal) {
  const shape = noteStyleObj?.shape || 'slim';
  const isWide = span >= 2;
  const isInnerLane = lane >= 2 && lane <= 5;
  const topY = y - nh * 0.5;
  const makeGrad = (y0, y1, stops) => {
    if (typeof ctx.createLinearGradient !== 'function') return stops[1]?.[1] || stops[0][1];
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    for (const [off, col] of stops) g.addColorStop(off, col);
    return g;
  };

  // 色票（兼容极简默认样式与 3 套原画 1:1 主题）
  const cTop = isStyledM8
    ? (isWide ? mPal.tapWideTop : isInnerLane ? mPal.tapInnerTop : mPal.tapOuterTop)
    : (isWide ? '#fffef0' : '#f7fbf2');
  const cMid = isStyledM8
    ? (isWide ? mPal.tapWideMid : isInnerLane ? mPal.tapInnerMid : mPal.tapOuterMid)
    : (isWide ? '#f2df9c' : '#cde6da');
  const cBot = isStyledM8
    ? (isWide ? mPal.tapWideBot : isInnerLane ? mPal.tapInnerBot : mPal.tapOuterBot)
    : (isWide ? '#99a84d' : '#10b981');
  const cEdge = isStyledM8
    ? (isWide ? mPal.tapWideEdge : isInnerLane ? mPal.tapInnerEdge : mPal.tapOuterEdge)
    : (isWide ? '#5e6b29' : '#065f46');
  const cCore = isWide ? '#8a9a4e' : '#34d399';

  if (shape === 'plump') {
    const r = Math.min(6, nh * 0.28);
    const lipH = Math.max(3, nh * 0.22);
    // 底部实体立体厚边
    drawRoundedRect(ctx, lx, topY + lipH * 0.55, lw, nh, r);
    ctx.fillStyle = cEdge;
    ctx.fill();
    // 键身主体
    drawRoundedRect(ctx, lx, topY, lw, nh - lipH * 0.3, r);
    ctx.fillStyle = makeGrad(topY, topY + nh, [[0, cTop], [0.48, cMid], [1, cBot]]);
    ctx.fill();
    ctx.strokeStyle = cEdge;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    // 顶部高光条
    const hlH = Math.max(2.6, nh * 0.24);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
    drawRoundedRect(ctx, lx + 4, topY + 2, Math.max(4, lw - 8), hlH, Math.min(3, hlH * 0.5));
    ctx.fill();
    // 居中色芯
    const innerH = Math.max(4.5, nh * 0.28);
    ctx.fillStyle = isStyledM8 ? cTop : cCore;
    ctx.globalAlpha = isStyledM8 ? 0.55 : 0.92;
    drawRoundedRect(ctx, lx + 5, y - innerH * 0.55, Math.max(4, lw - 10), innerH, innerH * 0.4);
    ctx.fill();
    ctx.globalAlpha = 1;
    return;
  }

  if (shape === 'pill') {
    const r = Math.min(nh * 0.46, lw * 0.34);
    drawRoundedRect(ctx, lx, topY, lw, nh, r);
    ctx.fillStyle = makeGrad(topY, topY + nh, [[0, cTop], [0.42, cMid], [1, cBot]]);
    ctx.fill();
    ctx.strokeStyle = cEdge;
    ctx.lineWidth = 1.9;
    ctx.stroke();
    // 双层柔和光芯
    const cH = Math.max(5, nh * 0.36);
    const cPad = Math.max(5, Math.min(10, lw * 0.14));
    drawRoundedRect(ctx, lx + cPad, y - cH * 0.5, Math.max(4, lw - cPad * 2), cH, cH * 0.5);
    ctx.fillStyle = isStyledM8 ? 'rgba(255, 255, 255, 0.56)' : cCore;
    ctx.fill();
    // 弧顶晶透光泽
    const glossH = Math.max(2.6, nh * 0.20);
    drawRoundedRect(ctx, lx + cPad + 2, topY + Math.max(2, nh * 0.12), Math.max(4, lw - (cPad + 2) * 2), glossH, glossH * 0.5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.86)';
    ctx.fill();
    return;
  }

  if (shape === 'prism') {
    const ch = Math.min(7, nh * 0.28, lw * 0.2);
    // 外层深色描边切角厚砖（高密度防粘连）
    traceChamferRect(ctx, lx, topY, lw, nh, ch);
    ctx.fillStyle = makeGrad(topY, topY + nh, [[0, cTop], [0.46, cMid], [0.54, cBot], [1, cEdge]]);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.globalAlpha = 0.72;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.globalAlpha = 1;
    // 内圈高光切角框
    if (lw > 10 && nh > 10) {
      traceChamferRect(ctx, lx + 2.2, topY + 2.2, lw - 4.4, nh - 4.4, Math.max(2, ch - 1.5));
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.82)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    // 中央横贯亮白能量腰线
    const bandH = Math.max(3.2, nh * 0.18);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fillRect(lx + 4, y - bandH * 0.5, Math.max(4, lw - 8), bandH);
    ctx.fillStyle = isStyledM8 ? cTop : cCore;
    ctx.globalAlpha = 0.6;
    ctx.fillRect(lx + 6, y + bandH * 0.55, Math.max(4, lw - 12), Math.max(2.2, nh * 0.16));
    ctx.globalAlpha = 1;
    return;
  }

  // 默认 classic-slim：保持原版纤细外观 100% 向下兼容
  if (isStyledM8) {
    const radius = mPal?.noteStyle === 'halo-glass' ? 3 : 4;
    drawRoundedRect(ctx, lx, topY, lw, nh, radius);
    ctx.fillStyle = makeGrad(topY, topY + nh, [[0, cTop], [0.45, cMid], [1, cBot]]);
    ctx.fill();
    ctx.strokeStyle = cEdge;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(lx + 4, topY + 2, Math.max(4, lw - 8), Math.max(2, nh * 0.24));
  } else {
    ctx.fillStyle = isWide ? '#fdf7d8' : '#eef3e6';
    ctx.fillRect(lx, topY, lw, nh);
    ctx.fillStyle = isWide ? '#8a9a4e' : '#34d399';
    const innerH = Math.max(4, nh * 0.375);
    ctx.fillRect(lx + 4, y - innerH * 0.5, Math.max(4, lw - 8), innerH);
  }
}
