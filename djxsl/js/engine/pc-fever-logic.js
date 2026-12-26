// djxsl/js/engine/pc-fever-logic.js
// 零 DOM 依赖的 DJ.xsl PC 端 Fever 自适应蓄力与阶梯倍率计算模块（手机端 M8 独立不受影响）

export const PC_FEVER_DURATION_MS = 16000;
export const PC_FEVER_TARGET_RATIO = 0.265;
export const PC_FEVER_MIN_NOTES = 65;
export const PC_FEVER_MAX_NOTES = 600;
export const PC_FEVER_CRITICAL_MULT = 2.2;

/**
 * 按曲目总物量计算单次 PC Fever 蓄满所需的基准精准音符数。
 * 叠加 16 秒持续窗口后，各难度完整演奏均落在约 2～3 次触发区间。
 * @param {number} totalUnits
 * @returns {number}
 */
export function computePcFeverNotesPerTrigger(totalUnits) {
  const safeTotal = Math.max(1, Number(totalUnits) || 0);
  const raw = safeTotal * PC_FEVER_TARGET_RATIO;
  return Math.round(Math.min(PC_FEVER_MAX_NOTES, Math.max(PC_FEVER_MIN_NOTES, raw)));
}

/**
 * 计算单次 PC 判定增加的 Fever 蓄力值（0..100）。
 * 保持重音（CRITICAL）相对普通 MAX 100% 的 2.2× 充能倍率。
 * @param {{ totalUnits: number, tierValue: number, isCritical?: boolean }} params
 * @returns {number}
 */
export function computePcFeverChargeDelta({ totalUnits, tierValue, isCritical = false }) {
  const notesNeeded = computePcFeverNotesPerTrigger(totalUnits);
  const base = 100 / notesNeeded;
  const val = Number(tierValue) || 0;
  const accScale = val >= 0.99 ? 1.0 : val >= 0.85 ? 0.92 : val >= 0.65 ? 0.78 : 0.45;
  const critMul = isCritical ? PC_FEVER_CRITICAL_MULT : 1.0;
  return base * accScale * critMul;
}

/**
 * 不断连情况下计算下一次激活的 Fever 阶梯与倍率（×2 → ×3 → ×4 → ×5）。
 * @param {number} currentStreakTier
 * @returns {{ streakTier: number, mult: number }}
 */
export function computeNextPcFeverMult(currentStreakTier) {
  const nextTier = Math.min(4, Math.max(0, Number(currentStreakTier) || 0) + 1);
  return {
    streakTier: nextTier,
    mult: Math.min(5, 1 + nextTier),
  };
}

/**
 * 纯函数模拟整首 Full Combo 演奏的 PC Fever 触发次数与时机，用于单测校准。
 * @param {{ totalUnits: number, durationMs?: number, avgAccRatio?: number, criticalRatio?: number }} params
 * @returns {{ activations: number, notesPerTrigger: number, triggerNoteIndices: number[] }}
 */
export function simulatePcFeverActivations({
  totalUnits,
  durationMs = 210000,
  avgAccRatio = 0.96,
  criticalRatio = 0.04,
}) {
  const total = Math.max(1, Math.round(Number(totalUnits) || 0));
  const dur = Math.max(1000, Number(durationMs) || 210000);
  const notesPerTrigger = computePcFeverNotesPerTrigger(total);
  const stepMs = dur / total;
  const tierVal = avgAccRatio >= 0.99 ? 1.0 : avgAccRatio >= 0.85 ? 0.9 : 0.75;
  let gauge = 0;
  let activeMsLeft = 0;
  let activations = 0;
  const triggerNoteIndices = [];

  for (let i = 0; i < total; i += 1) {
    if (activeMsLeft > 0) {
      activeMsLeft = Math.max(0, activeMsLeft - stepMs);
      if (activeMsLeft <= 0) gauge = 0;
      continue;
    }
    const isCritical = criticalRatio > 0 && (i % Math.max(1, Math.round(1 / criticalRatio)) === 0);
    gauge = Math.min(100, gauge + computePcFeverChargeDelta({ totalUnits: total, tierValue: tierVal, isCritical }));
    if (gauge >= 100 - 1e-6) {
      activations += 1;
      triggerNoteIndices.push(i);
      activeMsLeft = PC_FEVER_DURATION_MS;
      gauge = 100;
    }
  }
  return { activations, notesPerTrigger, triggerNoteIndices };
}
