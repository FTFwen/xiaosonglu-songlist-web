// djxsl/js/engine/perspective.js
// DJ.xsl 3D 透视矩阵与触控逆投影映射单一真相来源（供主游玩引擎与键型练习器共用）

import { clamp } from '#core/utils';

export function computePerspectiveConfig({
  stageW,
  stageH,
  isMobileLandscape = false,
  perspectiveTilt = 0,
  insetBottom = 0,
} = {}) {
  const safeW = Math.max(1, Number(stageW) || 1);
  const safeH = Math.max(1, Number(stageH) || 1);
  const safeInsetBottom = Math.max(0, Number(insetBottom) || 0);
  // 抬高手机端判定线（~22.5% 屏高），避开曲面屏边缘与底部手势区
  const flatBottom = Math.min(safeH * 0.30, Math.max(78, Math.min(118, safeH * 0.225)) + safeInsetBottom);
  const isActive = Boolean(isMobileLandscape) && safeW > safeH && Number(perspectiveTilt) > 0.5;

  if (!isActive) {
    return {
      active: false,
      stageW: safeW,
      stageH: safeH,
      planeW: safeW,
      planeH: safeH,
      tiltDeg: 0,
      d: 0,
      cos: 1,
      sin: 0,
      horizonScreenY: 0,
      judgeScreenY: safeH - flatBottom,
      bottomMargin: flatBottom,
      cssTransform: 'none',
      matrix: null,
    };
  }

  const tiltDeg = clamp(Number(perspectiveTilt) || 0, 0, 52);
  const theta = (tiltDeg * Math.PI) / 180;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  const d = Math.max(420, safeH * 1.65);
  const targetProjH = safeH * 0.88;
  const denom = d * cos - targetProjH * sin;
  const rawPlaneH = denom > d * 0.24 ? (targetProjH * d) / denom : safeH * 2.6;
  const planeH = Math.round(clamp(rawPlaneH, safeH, Math.min(safeH * 2.8, 1280)));
  const actualProjH = (d * planeH * cos) / (d + planeH * sin);
  const horizonScreenY = Math.max(0, safeH - actualProjH);
  // 按屏幕真实视觉高度反算平面底边距（390px 横屏下约 84px，避开曲面屏底边）
  const targetProjUp = Math.min(safeH * 0.28, Math.max(74, Math.min(114, safeH * 0.215)) + safeInsetBottom);
  const bmDenom = Math.max(d * 0.2, d * cos - targetProjUp * sin);
  const bottomMargin = clamp((d * targetProjUp) / bmDenom, flatBottom, planeH * 0.32);
  const judgeProjUp = (d * bottomMargin * cos) / (d + bottomMargin * sin);
  const judgeScreenY = safeH - judgeProjUp;
  const matrix = [
    1, 0, 0, 0,
    0, cos, sin, -sin / d,
    0, -sin, cos, -cos / d,
    0, 0, 0, 1,
  ];
  const cssTransform = `matrix3d(${matrix.map((v) => Number(v.toFixed(6))).join(',')})`;

  return {
    active: true,
    stageW: safeW,
    stageH: safeH,
    planeW: safeW,
    planeH,
    tiltDeg,
    d,
    cos,
    sin,
    horizonScreenY,
    judgeScreenY,
    bottomMargin,
    cssTransform,
    matrix,
  };
}

export function projectPlanePointToStage(xPlane, yPlane, persp) {
  if (!persp?.active) return { x: xPlane, y: yPlane };
  const X = xPlane - persp.planeW * 0.5;
  const Y = yPlane - persp.planeH;
  const wc = 1 - (Y * persp.sin) / persp.d;
  return {
    x: persp.stageW * 0.5 + X / wc,
    y: persp.stageH + (Y * persp.cos) / wc,
  };
}

export function mapStagePointToPlane(sx, sy, persp) {
  if (!persp?.active) return { x: sx, y: sy };
  const clampedSy = clamp(sy, persp.horizonScreenY + 4, persp.judgeScreenY);
  const Xs = sx - persp.stageW * 0.5;
  const Ys = clampedSy - persp.stageH;
  const invDenom = Math.max(1e-3, persp.d * persp.cos + Ys * persp.sin);
  const yPlane = persp.planeH + (persp.d * Ys) / invDenom;
  const wc = (persp.d * persp.cos) / invDenom;
  const xPlane = persp.planeW * 0.5 + Xs * wc;
  return { x: xPlane, y: yPlane };
}

export function applyPerspectiveCanvasStyle(canvas, persp) {
  if (!canvas?.style) return;
  if (persp?.active) {
    canvas.classList?.add?.('is-perspective-3d');
    canvas.style.height = `${persp.planeH}px`;
    canvas.style.transform = persp.cssTransform;
  } else {
    canvas.classList?.remove?.('is-perspective-3d');
    canvas.style.height = '';
    canvas.style.transform = '';
  }
}
