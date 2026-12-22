// djxsl/js/dan-rating.js
// DJ.xsl 段位分升降算法、排位资格判定、B20 实力评估与冲段推荐（纯函数无副作用）

const RAW_TIERS = [
  // 新芽 III~I (0-299 RP)
  { id: 'sprout_3', group: '新芽', title: '新芽 III', color: '#6ea862', minRp: 0, maxRp: 99, minLevel: 1, recommendedConst: 3.0, baseTargetRate: 83.5 },
  { id: 'sprout_2', group: '新芽', title: '新芽 II', color: '#62a058', minRp: 100, maxRp: 199, minLevel: 1, recommendedConst: 3.8, baseTargetRate: 84.5 },
  { id: 'sprout_1', group: '新芽', title: '新芽 I', color: '#55964d', minRp: 200, maxRp: 299, minLevel: 1, recommendedConst: 4.5, baseTargetRate: 85.5 },
  // 青叶 III~I (300-749 RP)
  { id: 'leaf_3', group: '青叶', title: '青叶 III', color: '#4e9e75', minRp: 300, maxRp: 449, minLevel: 3, recommendedConst: 5.0, baseTargetRate: 86.2 },
  { id: 'leaf_2', group: '青叶', title: '青叶 II', color: '#429269', minRp: 450, maxRp: 599, minLevel: 3, recommendedConst: 5.6, baseTargetRate: 86.8 },
  { id: 'leaf_1', group: '青叶', title: '青叶 I', color: '#37855e', minRp: 600, maxRp: 749, minLevel: 3, recommendedConst: 6.2, baseTargetRate: 87.5 },
  // 青松 III~I (750-1349 RP)
  { id: 'pine_3', group: '青松', title: '青松 III', color: '#6c9142', minRp: 750, maxRp: 949, minLevel: 5, recommendedConst: 6.6, baseTargetRate: 88.2 },
  { id: 'pine_2', group: '青松', title: '青松 II', color: '#5c8338', minRp: 950, maxRp: 1149, minLevel: 5, recommendedConst: 7.2, baseTargetRate: 88.8 },
  { id: 'pine_1', group: '青松', title: '青松 I', color: '#4d742e', minRp: 1150, maxRp: 1349, minLevel: 5, recommendedConst: 7.8, baseTargetRate: 89.5 },
  // 白银 III~I (1350-2099 RP)
  { id: 'silver_3', group: '白银', title: '白银 III', color: '#788da0', minRp: 1350, maxRp: 1599, minLevel: 6, recommendedConst: 8.2, baseTargetRate: 90.0 },
  { id: 'silver_2', group: '白银', title: '白银 II', color: '#687e92', minRp: 1600, maxRp: 1849, minLevel: 6, recommendedConst: 8.8, baseTargetRate: 90.5 },
  { id: 'silver_1', group: '白银', title: '白银 I', color: '#586f84', minRp: 1850, maxRp: 2099, minLevel: 6, recommendedConst: 9.4, baseTargetRate: 91.0 },
  // 黄金 III~I (2100-2999 RP)
  { id: 'gold_3', group: '黄金', title: '黄金 III', color: '#c48d1d', minRp: 2100, maxRp: 2399, minLevel: 8, recommendedConst: 9.8, baseTargetRate: 91.5 },
  { id: 'gold_2', group: '黄金', title: '黄金 II', color: '#b47c13', minRp: 2400, maxRp: 2699, minLevel: 8, recommendedConst: 10.4, baseTargetRate: 92.0 },
  { id: 'gold_1', group: '黄金', title: '黄金 I', color: '#a06a0b', minRp: 2700, maxRp: 2999, minLevel: 8, recommendedConst: 11.0, baseTargetRate: 92.5 },
  // 铂金 III~I (3000-4049 RP)
  { id: 'platinum_3', group: '铂金', title: '铂金 III', color: '#2b9c96', minRp: 3000, maxRp: 3349, minLevel: 9, recommendedConst: 11.2, baseTargetRate: 93.0 },
  { id: 'platinum_2', group: '铂金', title: '铂金 II', color: '#238c87', minRp: 3350, maxRp: 3699, minLevel: 9, recommendedConst: 11.8, baseTargetRate: 93.5 },
  { id: 'platinum_1', group: '铂金', title: '铂金 I', color: '#1b7a76', minRp: 3700, maxRp: 4049, minLevel: 9, recommendedConst: 12.2, baseTargetRate: 94.0 },
  // 星钻 III~I (4050-5249 RP)
  { id: 'diamond_3', group: '星钻', title: '星钻 III', color: '#6476d1', minRp: 4050, maxRp: 4449, minLevel: 11, recommendedConst: 12.6, baseTargetRate: 94.4 },
  { id: 'diamond_2', group: '星钻', title: '星钻 II', color: '#5365c0', minRp: 4450, maxRp: 4849, minLevel: 11, recommendedConst: 13.2, baseTargetRate: 94.8 },
  { id: 'diamond_1', group: '星钻', title: '星钻 I', color: '#4254ad', minRp: 4850, maxRp: 5249, minLevel: 11, recommendedConst: 13.8, baseTargetRate: 95.2 },
  // 大师 II~I (5250-6249 RP)
  { id: 'master_2', group: '大师', title: '大师 II', color: '#9c56cb', minRp: 5250, maxRp: 5749, minLevel: 12, recommendedConst: 14.5, baseTargetRate: 95.6 },
  { id: 'master_1', group: '大师', title: '大师 I', color: '#833db2', minRp: 5750, maxRp: 6249, minLevel: 13, recommendedConst: 15.6, baseTargetRate: 96.2 },
  // 皆传 · 枼绿神域 (6250+ RP)
  { id: 'kaiden', group: '皆传 · 枼绿神域', title: '皆传 · 枼绿神域', color: '#c43e5d', minRp: 6250, maxRp: null, minLevel: 14, recommendedConst: 16.8, baseTargetRate: 96.8 },
];

export const DAN_TIERS = Object.freeze(
  RAW_TIERS.map((tier, rankIndex) => Object.freeze({ ...tier, rankIndex }))
);

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function roundTo(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function normalizeRp(rp) {
  const num = Number(rp);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num);
}

function chartConstantOf(chart) {
  const rawConst = Number(chart?.constant);
  if (Number.isFinite(rawConst) && rawConst > 0) return rawConst;
  const rawLevel = Number(chart?.level);
  if (Number.isFinite(rawLevel) && rawLevel > 0) return rawLevel;
  return 0;
}

function chartLevelOf(chart) {
  const rawLevel = Number(chart?.level);
  if (Number.isFinite(rawLevel) && rawLevel > 0) return Math.round(rawLevel);
  const rawConst = Number(chart?.constant);
  if (Number.isFinite(rawConst) && rawConst > 0) return Math.floor(rawConst);
  return 0;
}

export function getDanTier(rp) {
  const safeRp = normalizeRp(rp);
  let matchIndex = 0;
  for (let i = 0; i < DAN_TIERS.length; i += 1) {
    const tier = DAN_TIERS[i];
    if (safeRp >= tier.minRp && (tier.maxRp === null || safeRp <= tier.maxRp)) {
      matchIndex = i;
      break;
    }
  }
  const tier = DAN_TIERS[matchIndex];
  const nextTier = matchIndex < DAN_TIERS.length - 1 ? DAN_TIERS[matchIndex + 1] : null;
  const span = nextTier ? Math.max(1, nextTier.minRp - tier.minRp) : 1;
  const progress = nextTier ? clamp((safeRp - tier.minRp) / span, 0, 1) : 1;

  return {
    id: tier.id,
    group: tier.group,
    title: tier.title,
    color: tier.color,
    minRp: tier.minRp,
    maxRp: tier.maxRp,
    minLevel: tier.minLevel,
    recommendedConst: tier.recommendedConst,
    baseTargetRate: tier.baseTargetRate,
    progress: roundTo(progress, 4),
    nextTitle: nextTier ? nextTier.title : null,
    nextMinRp: nextTier ? nextTier.minRp : null,
    rankIndex: tier.rankIndex,
  };
}

export function checkRankedEligibility({ currentRp = 0, chart = null } = {}) {
  const safeRp = normalizeRp(currentRp);
  const tier = getDanTier(safeRp);
  const chartLevel = chartLevelOf(chart);
  const chartConst = chartConstantOf(chart);
  const challengeDiff = roundTo(chartConst - tier.recommendedConst, 2);

  if (chartLevel < tier.minLevel) {
    return {
      eligible: false,
      reason: 'too_easy',
      minRequiredLevel: tier.minLevel,
      effectiveTargetRate: null,
      challengeDiff,
      label: `当前 ${tier.title} 需 Lv.${tier.minLevel}+ 谱面计入排位`,
    };
  }

  // 难度高于推荐定数时略微放宽目标准度，低于推荐定数时收紧目标准度
  const adjustment = challengeDiff >= 0
    ? -Math.min(4.8, challengeDiff * 1.15)
    : Math.min(3.5, Math.abs(challengeDiff) * 0.95);
  const effectiveTargetRate = roundTo(clamp(tier.baseTargetRate + adjustment, 82.0, 98.2), 2);

  let label = `适中段位曲 · 目标 ${effectiveTargetRate.toFixed(1)}%`;
  if (challengeDiff >= 1.2) {
    label = `越级挑战 +${challengeDiff.toFixed(1)} · 目标 ${effectiveTargetRate.toFixed(1)}%`;
  } else if (challengeDiff <= -1.2) {
    label = `稳健冲分 · 目标 ${effectiveTargetRate.toFixed(1)}%`;
  }

  return {
    eligible: true,
    reason: 'ok',
    minRequiredLevel: tier.minLevel,
    effectiveTargetRate,
    challengeDiff,
    label,
  };
}

export function computeRankedDelta({
  currentRp = 0,
  chart = null,
  rate = 0,
  clearStatus = '',
  rankedEnabled = true,
  isOfficialChart = true,
  isFullPlay = true,
} = {}) {
  const prevRp = normalizeRp(currentRp);
  const prevTier = getDanTier(prevRp);

  const buildNoOp = (reason, extra = {}) => ({
    applied: false,
    reason,
    prevRp,
    nextRp: prevRp,
    deltaRp: 0,
    prevTier,
    nextTier: prevTier,
    promoted: false,
    demoted: false,
    effectiveTargetRate: null,
    challengeDiff: null,
    label: '',
    ...extra,
  });

  if (!rankedEnabled) {
    return buildNoOp('disabled_by_player', { label: '已关闭排位计分（自由练习）' });
  }
  if (!isFullPlay) {
    return buildNoOp('partial_play', { label: '非完整游玩，不计入排位' });
  }
  if (!isOfficialChart) {
    return buildNoOp('unofficial_chart', { label: '自制/草稿谱面不计入排位' });
  }

  const eligibility = checkRankedEligibility({ currentRp: prevRp, chart });
  if (!eligibility.eligible) {
    return buildNoOp('too_easy', {
      minRequiredLevel: eligibility.minRequiredLevel,
      challengeDiff: eligibility.challengeDiff,
      label: eligibility.label,
    });
  }

  const safeRate = clamp(Number.isFinite(Number(rate)) ? Number(rate) : 0, 0, 100);
  const excess = safeRate - eligibility.effectiveTargetRate;
  const challengeDiff = eligibility.challengeDiff;
  const statusUpper = String(clearStatus || '').trim().toUpperCase();

  let rawDelta = 0;
  if (safeRate >= eligibility.effectiveTargetRate) {
    let gain = 10 + excess * 7.2;
    if (challengeDiff > 0) {
      gain += Math.min(28, challengeDiff * 11.5);
    } else if (challengeDiff < 0) {
      gain += Math.max(-6, challengeDiff * 2.0);
    }
    if (statusUpper === 'PERFECT PLAY') gain += 18;
    else if (statusUpper === 'MAX COMBO') gain += 10;
    rawDelta = Math.round(clamp(gain, 4, 95));
  } else {
    const deficit = eligibility.effectiveTargetRate - safeRate;
    let loss = 5 + deficit * 3.8;
    if (challengeDiff > 0) {
      loss *= Math.max(0.65, 1 - challengeDiff * 0.08);
    }
    if (prevTier.group === '新芽') {
      loss *= 0.5;
    }
    rawDelta = -Math.round(clamp(loss, 5, 55));
  }

  const nextRp = Math.max(0, prevRp + rawDelta);
  const deltaRp = nextRp - prevRp;
  const nextTier = getDanTier(nextRp);
  const promoted = nextTier.rankIndex > prevTier.rankIndex;
  const demoted = nextTier.rankIndex < prevTier.rankIndex;

  let label = deltaRp >= 0
    ? `达成目标 ${eligibility.effectiveTargetRate.toFixed(1)}% · +${deltaRp} RP`
    : `未达目标 ${eligibility.effectiveTargetRate.toFixed(1)}% · ${deltaRp} RP`;
  if (promoted) label = `晋升 ${nextTier.title}！+${deltaRp} RP`;
  else if (demoted) label = `降阶至 ${nextTier.title} (${deltaRp} RP)`;

  return {
    applied: true,
    reason: 'ranked',
    prevRp,
    nextRp,
    deltaRp,
    prevTier,
    nextTier,
    promoted,
    demoted,
    minRequiredLevel: eligibility.minRequiredLevel,
    effectiveTargetRate: eligibility.effectiveTargetRate,
    challengeDiff,
    label,
  };
}

export function singleChartSkillRating(constant, rate) {
  const c = Math.max(0, Number(constant) || 0);
  const r = clamp(Number(rate) || 0, 0, 100);
  if (c <= 0 || r <= 0) return 0;
  let factor = 0;
  if (r >= 99) {
    factor = 1.12 + (r - 99) * 0.04;
  } else if (r >= 95) {
    factor = 1.0 + (r - 95) * 0.03;
  } else if (r >= 90) {
    factor = 0.85 + (r - 90) * 0.03;
  } else if (r >= 80) {
    factor = 0.60 + (r - 80) * 0.025;
  } else {
    factor = (r / 80) * 0.60;
  }
  return roundTo(c * factor, 2);
}

function buildManifestLookup(manifestCharts) {
  const byId = new Map();
  const byComposite = new Map();
  if (!Array.isArray(manifestCharts)) return { byId, byComposite };
  for (const chart of manifestCharts) {
    if (!chart || typeof chart !== 'object') continue;
    if (chart.id) byId.set(String(chart.id), chart);
    const mode = String(chart.mode || '4B').toUpperCase();
    const diff = String(chart.difficulty || 'NORMAL').toUpperCase();
    const key = String(chart.rowKey || chart.row_key || chart.songName || chart.song_name || chart.songId || '').trim();
    if (key) byComposite.set(`${key}:${mode}:${diff}`, chart);
  }
  return { byId, byComposite };
}

export function computeB20SkillSummary(allScores = [], manifestCharts = []) {
  const scores = Array.isArray(allScores) ? allScores : [];
  const { byId, byComposite } = buildManifestLookup(manifestCharts);
  const entries = [];
  let rateSum = 0;
  let rateCount = 0;
  let clearedCharts = 0;
  let maxComboCharts = 0;
  let perfectCharts = 0;

  for (const rec of scores) {
    if (!rec || typeof rec !== 'object') continue;
    const status = String(rec.clearStatus || '').toUpperCase();
    if (status === 'CLEAR' || status === 'MAX COMBO' || status === 'PERFECT PLAY') clearedCharts += 1;
    if (status === 'MAX COMBO' || status === 'PERFECT PLAY') maxComboCharts += 1;
    if (status === 'PERFECT PLAY') perfectCharts += 1;

    const rate = clamp(Number(rec.bestRate) || 0, 0, 100);
    if (rate > 0 || (Number(rec.bestScore) || 0) > 0) {
      rateSum += rate;
      rateCount += 1;
    }

    const mode = String(rec.mode || '4B').toUpperCase();
    const diff = String(rec.difficulty || 'NORMAL').toUpperCase();
    const chartMeta = (rec.chartId && byId.get(String(rec.chartId)))
      || byComposite.get(`${String(rec.songKey || rec.songName || '').trim()}:${mode}:${diff}`)
      || null;
    const constant = chartConstantOf(chartMeta) || Number(rec.level) || 0;
    const skillRating = singleChartSkillRating(constant, rate);

    if (skillRating > 0) {
      entries.push({
        key: rec.key || '',
        chartId: rec.chartId || chartMeta?.id || '',
        songId: rec.songId ?? chartMeta?.songId ?? null,
        songKey: rec.songKey || chartMeta?.rowKey || '',
        songName: rec.songName || chartMeta?.displaySongName || chartMeta?.songName || '',
        mode,
        difficulty: diff,
        level: chartLevelOf(chartMeta) || Number(rec.level) || 0,
        constant: roundTo(constant, 1),
        bestScore: Number(rec.bestScore) || 0,
        bestRate: roundTo(rate, 2),
        bestGrade: rec.bestGrade || '',
        clearStatus: status,
        skillRating,
      });
    }
  }

  entries.sort((a, b) => {
    if (b.skillRating !== a.skillRating) return b.skillRating - a.skillRating;
    if (b.bestRate !== a.bestRate) return b.bestRate - a.bestRate;
    return b.bestScore - a.bestScore;
  });

  const bestEntries = entries.slice(0, 20);
  const b20Sum = roundTo(bestEntries.reduce((acc, item) => acc + item.skillRating, 0), 2);
  const b20Avg = bestEntries.length ? roundTo(b20Sum / bestEntries.length, 2) : 0;
  const avgRate = rateCount ? roundTo(rateSum / rateCount, 2) : 0;

  return {
    b20Sum,
    b20Avg,
    avgRate,
    bestEntries,
    totalPlayedCharts: scores.length,
    clearedCharts,
    maxComboCharts,
    perfectCharts,
  };
}

export function recommendChallengeCharts(currentRp = 0, manifestCharts = [], allScores = [], limit = 4) {
  const safeRp = normalizeRp(currentRp);
  const tier = getDanTier(safeRp);
  const charts = Array.isArray(manifestCharts) ? manifestCharts : [];
  const scores = Array.isArray(allScores) ? allScores : [];
  const maxItems = Math.max(1, Math.min(20, Math.round(Number(limit) || 4)));

  const scoreByChartId = new Map();
  const scoreByComposite = new Map();
  for (const rec of scores) {
    if (!rec || typeof rec !== 'object') continue;
    if (rec.chartId) scoreByChartId.set(String(rec.chartId), rec);
    const mode = String(rec.mode || '4B').toUpperCase();
    const diff = String(rec.difficulty || 'NORMAL').toUpperCase();
    const k = String(rec.songKey || rec.songName || '').trim();
    if (k) scoreByComposite.set(`${k}:${mode}:${diff}`, rec);
  }

  const candidates = [];
  for (const chart of charts) {
    if (!chart || typeof chart !== 'object') continue;
    const eligibility = checkRankedEligibility({ currentRp: safeRp, chart });
    if (!eligibility.eligible) continue;

    const mode = String(chart.mode || '4B').toUpperCase();
    const diff = String(chart.difficulty || 'NORMAL').toUpperCase();
    const key = String(chart.rowKey || chart.row_key || chart.songName || chart.song_name || '').trim();
    const scoreRec = (chart.id && scoreByChartId.get(String(chart.id)))
      || scoreByComposite.get(`${key}:${mode}:${diff}`)
      || null;

    const c = chartConstantOf(chart);
    const idealConst = tier.recommendedConst + 0.35;
    const dist = Math.abs(c - idealConst);
    let fitScore = 100 - dist * 16;

    let reasonTag = '冲段推荐';
    if (!scoreRec) {
      fitScore += 18;
      reasonTag = '未游玩 · 新曲冲分';
    } else if ((Number(scoreRec.bestRate) || 0) < eligibility.effectiveTargetRate) {
      fitScore += 14;
      reasonTag = '待突破目标线';
    } else if (scoreRec.clearStatus !== 'PERFECT PLAY') {
      fitScore += 6;
      reasonTag = '可冲击更高评价';
    } else {
      fitScore -= 8;
      reasonTag = '已达成满评';
    }
    if (chart.handcrafted && tier.minLevel >= 11) {
      fitScore += 8;
      reasonTag = '手写 SC · 进阶挑战';
    }

    candidates.push({
      ...chart,
      eligibility,
      bestScore: scoreRec ? Number(scoreRec.bestScore) || 0 : 0,
      bestRate: scoreRec ? roundTo(Number(scoreRec.bestRate) || 0, 2) : 0,
      bestGrade: scoreRec ? (scoreRec.bestGrade || '') : '',
      clearStatus: scoreRec ? (scoreRec.clearStatus || '') : '',
      fitScore: roundTo(fitScore, 2),
      reasonTag,
    });
  }

  candidates.sort((a, b) => {
    if (b.fitScore !== a.fitScore) return b.fitScore - a.fitScore;
    return chartConstantOf(b) - chartConstantOf(a);
  });

  return candidates.slice(0, maxItems);
}
