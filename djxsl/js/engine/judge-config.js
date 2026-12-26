// djxsl/js/engine/judge-config.js
// DJ.xsl 判定窗、经典四/五档色票、默认键位映射与判定弹窗构建器（纯配置/纯函数，零 DOM 依赖）

export const LEAD_IN_MS = 2200;
export const BASE_PIXELS_PER_MS = 0.24;
export const PC_REF_JUDGE_Y = 670;
export const PC_JUDGE_WINDOW_MAX_MS = 195;
export const M8_JUDGE_WINDOW_MAX_MS = 205;
export const PC_CRITICAL_WINDOW_MS = 58;
export const M8_CRITICAL_WINDOW_MS = 70;
export const M8_CATCH_PRESS_WINDOW_MS = 150;
export const M8_CATCH_SWEEP_EARLY_MS = 65;
export const M8_CATCH_SWEEP_LATE_MS = 95;
export const M8_CATCH_MISS_MS = 120;
export const HOLD_TAIL_FORGIVENESS_MS = 140;

// 主流经典判定视觉色票（PC 5 档：MAX/PERFECT/GREAT/GOOD/BAD；手机 M8 4 档：PERFECT/GREAT/GOOD/BAD；重音保留 CRITICAL!）
export const JUDGE_VISUAL_SPECS = Object.freeze({
  critical: Object.freeze({
    label: 'CRITICAL!',
    color: '#fbbf24',
    gradTop: '#fffbeb',
    gradMid: '#fde047',
    gradBot: '#f97316',
    glow: 'rgba(251, 146, 60, 0.82)',
    primary: '#fbbf24',
    secondary: '#fef3c7',
    accent: '#fb923c',
  }),
  max: Object.freeze({
    label: 'MAX 100%',
    color: '#ffe57f',
    gradTop: '#ffffff',
    gradMid: '#fde68a',
    gradBot: '#f59e0b',
    glow: 'rgba(253, 224, 71, 0.84)',
    primary: '#fde047',
    secondary: '#ffffff',
    accent: '#f59e0b',
  }),
  perfect: Object.freeze({
    label: 'PERFECT',
    color: '#ffd24c',
    gradTop: '#fff8d6',
    gradMid: '#ffd24c',
    gradBot: '#f59e0b',
    glow: 'rgba(255, 210, 76, 0.78)',
    primary: '#ffd24c',
    secondary: '#fffbeb',
    accent: '#f59e0b',
  }),
  great: Object.freeze({
    label: 'GREAT',
    color: '#ff69b4',
    gradTop: '#ffe4f2',
    gradMid: '#ff69b4',
    gradBot: '#db2777',
    glow: 'rgba(255, 105, 180, 0.64)',
    primary: '#ff69b4',
    secondary: '#ffe4f2',
    accent: '#db2777',
  }),
  good: Object.freeze({
    label: 'GOOD',
    color: '#38bdf8',
    gradTop: '#e0f7ff',
    gradMid: '#38bdf8',
    gradBot: '#0284c7',
    glow: 'rgba(56, 189, 248, 0.50)',
    primary: '#38bdf8',
    secondary: '#e0f7ff',
    accent: '#0284c7',
  }),
  bad: Object.freeze({
    label: 'BAD',
    color: '#ef4444',
    gradTop: '#fecdd3',
    gradMid: '#ef4444',
    gradBot: '#991b1b',
    glow: 'rgba(239, 68, 68, 0.60)',
    primary: '#ef4444',
    secondary: '#fecdd3',
    accent: '#991b1b',
  }),
  sideMiss: Object.freeze({
    label: 'SIDE MISS',
    color: '#f4a261',
    gradTop: '#ffedd5',
    gradMid: '#f4a261',
    gradBot: '#c2410c',
    glow: 'rgba(244, 162, 97, 0.52)',
    primary: '#f4a261',
    secondary: '#ffedd5',
    accent: '#c2410c',
  }),
});

// PC（4B/6B）：保留百分数细分 + 主流 5 档词（MAX / PERFECT / GREAT / GOOD / BAD），对齐 DJMAX RESPECT V 60fps 帧刻度
export const PC_JUDGE_TIERS = Object.freeze([
  Object.freeze({ maxAbs: 42, label: 'MAX 100%', tierKind: 'max', key: 'j100', value: 1.0, color: '#ffe57f', breaksCombo: false }),
  Object.freeze({ maxAbs: 67, label: 'PERFECT 90%', tierKind: 'perfect', key: 'j90', value: 0.9, color: '#ffd24c', breaksCombo: false }),
  Object.freeze({ maxAbs: 92, label: 'GREAT 80%', tierKind: 'great', key: 'j80', value: 0.8, color: '#ff69b4', breaksCombo: false }),
  Object.freeze({ maxAbs: 117, label: 'GREAT 70%', tierKind: 'great', key: 'j70', value: 0.7, color: '#f472b6', breaksCombo: false }),
  Object.freeze({ maxAbs: 145, label: 'GOOD 50%', tierKind: 'good', key: 'j50', value: 0.5, color: '#38bdf8', breaksCombo: false }),
  Object.freeze({ maxAbs: 175, label: 'GOOD 1%', tierKind: 'good', key: 'j1', value: 0.01, color: '#7dd3fc', breaksCombo: false }),
]);

// 手机触控（M8）：经典 4 档（PERFECT / GREAT / GOOD / BAD），对齐主流触控音游（PJSK / Arcaea / Cytus II / Phigros）舒适手感
export const M8_JUDGE_TIERS = Object.freeze([
  Object.freeze({ maxAbs: 55, label: 'PERFECT', tierKind: 'perfect', key: 'j100', value: 1.0, color: '#ffd24c', breaksCombo: false }),
  Object.freeze({ maxAbs: 110, label: 'GREAT', tierKind: 'great', key: 'j90', value: 0.8, color: '#ff69b4', breaksCombo: false }),
  Object.freeze({ maxAbs: 160, label: 'GOOD', tierKind: 'good', key: 'j70', value: 0.5, color: '#38bdf8', breaksCombo: false }),
]);

export const DEFAULT_KEY_CODES_4B = Object.freeze(['KeyD', 'KeyF', 'KeyJ', 'KeyK']);
export const DEFAULT_KEY_CODES_6B = Object.freeze(['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL']);
export const DEFAULT_KEY_CODES_SIDE = Object.freeze(['ShiftLeft', 'ShiftRight']);

export const BAD_TIER = Object.freeze({
  maxAbs: Infinity,
  label: 'BAD',
  tierKind: 'bad',
  key: 'brk',
  value: 0,
  color: '#ef4444',
  breaksCombo: true,
});

export function getJudgeWindowMaxMs(isM8 = false) {
  return isM8 ? M8_JUDGE_WINDOW_MAX_MS : PC_JUDGE_WINDOW_MAX_MS;
}

export function matchJudgeTier(absMs, isCritical = false, isM8 = false) {
  if (isCritical) {
    const win = isM8 ? M8_CRITICAL_WINDOW_MS : PC_CRITICAL_WINDOW_MS;
    if (absMs <= win) {
      return { maxAbs: win, label: 'CRITICAL!', tierKind: 'critical', key: 'j100', value: 1.0, color: '#fbbf24', breaksCombo: false };
    }
  }
  const tiers = isM8 ? M8_JUDGE_TIERS : PC_JUDGE_TIERS;
  for (const tier of tiers) {
    if (absMs <= tier.maxAbs) return tier;
  }
  return BAD_TIER;
}

export function resolveVfxIntensity(tier, isCritical = false) {
  if (isCritical || tier?.tierKind === 'critical') return 'critical';
  if (tier?.breaksCombo) return 'bad';
  if (tier?.tierKind === 'max') return 'max';
  if (tier?.tierKind === 'perfect') return 'perfect';
  if (tier?.tierKind === 'great') return 'great';
  if (tier?.tierKind === 'good') return 'good';
  const v = Number(tier?.value) || 0;
  if (v >= 0.99) return 'max';
  if (v >= 0.89) return 'perfect';
  if (v >= 0.69) return 'great';
  return 'good';
}

export function buildJudgePop(tierKind, label, diffText = '', diffColor = '#eef3e6', born = performance.now()) {
  const spec = JUDGE_VISUAL_SPECS[tierKind] || JUDGE_VISUAL_SPECS.perfect;
  return {
    text: label || spec.label,
    tierKind: JUDGE_VISUAL_SPECS[tierKind] ? tierKind : 'perfect',
    color: spec.color,
    gradTop: spec.gradTop,
    gradMid: spec.gradMid,
    gradBot: spec.gradBot,
    glowColor: spec.glow,
    diffText,
    diffColor,
    born,
  };
}
