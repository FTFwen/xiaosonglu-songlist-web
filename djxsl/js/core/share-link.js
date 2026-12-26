// djxsl/js/core/share-link.js
// DJ.xsl 结算战绩摘要、QQ 群一键分享链接编解码与跨端同等难度匹配纯业务模块（零 DOM 依赖）

export const DIFF_ORDER_MAP = Object.freeze({
  NORMAL: 0,
  MIDDLE: 1,
  HARD: 2,
  MAXIMUM: 3,
  SC: 4,
});

const STATUS_TO_CODE = Object.freeze({
  'PERFECT PLAY': 'PP',
  'MAX COMBO': 'MC',
  CLEAR: 'CL',
});

const CODE_TO_STATUS = Object.freeze({
  PP: 'PERFECT PLAY',
  MC: 'MAX COMBO',
  CL: 'CLEAR',
});

function toNonNegInt(val, max = 9999999) {
  const n = Math.round(Number(val) || 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(max, n);
}

function diffShortLabel(mode, difficulty, level) {
  const diff = String(difficulty || 'NORMAL').toUpperCase();
  let tag = diff.slice(0, 2);
  if (diff === 'NORMAL') tag = 'NM';
  else if (diff === 'MIDDLE' || diff === 'MID' || diff === 'MEDIUM') tag = 'MD';
  else if (diff === 'HARD') tag = 'HD';
  else if (diff === 'MAXIMUM' || diff === 'MAX') tag = 'MX';
  else if (diff === 'SPECIAL' || diff === 'SC') tag = 'SC';
  return `${String(mode || '4B').toUpperCase()} ${tag} Lv.${toNonNegInt(level, 99) || 1}`;
}

/**
 * 精简判定计数摘要：
 * - 手机 M8：4 项（PERFECT / GREAT / GOOD / BAD）
 * - PC 4B/6B：5 项（MAX / PERFECT / GREAT / GOOD / BAD），仅当 sideMiss > 0 时追加 SIDE MISS
 */
export function compactJudgeSummary(res = {}) {
  const c = res?.counts || {};
  const isMobile = res?.platform === 'mobile' || res?.mode === 'M8';
  if (isMobile) {
    return [
      { label: 'PERFECT', short: 'PERFECT', count: toNonNegInt(c.j100), cls: 'judge-lbl-perfect' },
      { label: 'GREAT', short: 'GREAT', count: toNonNegInt((c.j90 || 0) + (c.j80 || 0)), cls: 'judge-lbl-great' },
      { label: 'GOOD', short: 'GOOD', count: toNonNegInt((c.j70 || 0) + (c.j50 || 0) + (c.j1 || 0)), cls: 'judge-lbl-good' },
      { label: 'BAD', short: 'BAD', count: toNonNegInt(c.brk), cls: 'judge-lbl-bad' },
    ];
  }
  const rows = [
    { label: 'MAX', short: 'MAX', count: toNonNegInt(c.j100), cls: 'judge-lbl-max' },
    { label: 'PERFECT', short: 'PERF', count: toNonNegInt(c.j90), cls: 'judge-lbl-perfect' },
    { label: 'GREAT', short: 'GREAT', count: toNonNegInt((c.j80 || 0) + (c.j70 || 0)), cls: 'judge-lbl-great' },
    { label: 'GOOD', short: 'GOOD', count: toNonNegInt((c.j50 || 0) + (c.j1 || 0)), cls: 'judge-lbl-good' },
    { label: 'BAD', short: 'BAD', count: toNonNegInt(c.brk), cls: 'judge-lbl-bad' },
  ];
  const sideMiss = toNonNegInt(c.sideMiss);
  if (sideMiss > 0) {
    rows.push({ label: 'SIDE MISS', short: 'SIDE', count: sideMiss, cls: 'judge-lbl-side' });
  }
  return rows;
}

/**
 * 构造可发往 QQ 群的跨端战绩挑战链接（包含曲目 ID、难度、模式、官方 chartId 与本局战绩）
 */
export function buildResultShareUrl(
  res = {},
  { baseUrl = 'https://viridis.love/djxsl/', songId = 0, chartId = '', isOfficial = false, archiveName = '' } = {}
) {
  let cleanBase = String(baseUrl || 'https://viridis.love/djxsl/').trim();
  const hashIdx = cleanBase.indexOf('#');
  if (hashIdx >= 0) cleanBase = cleanBase.slice(0, hashIdx);
  const queryIdx = cleanBase.indexOf('?');
  if (queryIdx >= 0) cleanBase = cleanBase.slice(0, queryIdx);

  const params = new URLSearchParams();
  const sid = Number(songId);
  if (Number.isInteger(sid) && sid > 0) {
    params.set('song', String(sid));
  }
  const diff = String(res?.difficulty || 'NORMAL').toUpperCase();
  const mode = String(res?.mode || '4B').toUpperCase();
  params.set('diff', diff);
  params.set('mode', mode);

  const cid = String(chartId || '').trim();
  if (isOfficial && cid && !cid.startsWith('draft')) {
    params.set('chart', cid);
  }
  params.set('play', '1');

  const score = toNonNegInt(res?.score, 9999999);
  const rate = Math.max(0, Math.min(100, Number(res?.rate) || 0));
  const grade = String(res?.grade || 'C').trim().slice(0, 4) || 'C';
  const stCode = STATUS_TO_CODE[String(res?.status || 'CLEAR').toUpperCase()] || 'CL';
  const maxCombo = toNonNegInt(res?.maxCombo, 999999);
  const lv = toNonNegInt(res?.level, 99);

  params.set('s', String(score));
  params.set('r', rate.toFixed(2));
  params.set('g', grade);
  params.set('st', stCode);
  params.set('mc', String(maxCombo));
  if (lv > 0) params.set('lv', String(lv));

  const judgeRows = compactJudgeSummary(res).slice(0, res?.platform === 'mobile' || res?.mode === 'M8' ? 4 : 5);
  params.set('j', judgeRows.map((r) => String(r.count)).join('.'));

  const name = String(archiveName || '').trim().slice(0, 16);
  if (name) params.set('by', name);

  return `${cleanBase}?${params.toString()}`;
}

/**
 * 生成适合直接粘贴到 QQ 群的简洁多行战绩文案
 */
export function buildResultShareText(res = {}, shareUrl = '', { archiveName = '' } = {}) {
  const title = String(res?.songTitle || '未知曲目').trim();
  const diffTag = diffShortLabel(res?.mode, res?.difficulty, res?.level);
  const name = String(archiveName || '').trim().slice(0, 16);
  const playerSuffix = name ? ` · ${name}` : '';
  const grade = String(res?.grade || 'C').trim();
  const status = String(res?.status || 'CLEAR').trim();
  const scoreStr = String(toNonNegInt(res?.score)).padStart(7, '0');
  const rateStr = `${Math.max(0, Math.min(100, Number(res?.rate) || 0)).toFixed(2)}%`;
  const combo = toNonNegInt(res?.maxCombo);
  const judgeLine = compactJudgeSummary(res)
    .map((r) => `${r.short} ${r.count}`)
    .join(' / ');

  return [
    `【DJ.xsl 战绩分享】《${title}》${diffTag}${playerSuffix}`,
    `评级 ${grade}（${status}）｜分数 ${scoreStr}｜RATE ${rateStr}｜最大连击 ${combo}`,
    `判定：${judgeLine}`,
    '点链接直接挑战同难度（手机/PC 自动适配）：',
    shareUrl,
  ].join('\n');
}

/**
 * 解析 URL 查询参数中的深链与战绩挑战信息
 */
export function parseShareLinkParams(searchString = '') {
  const params = new URLSearchParams(String(searchString || ''));
  const song = params.get('song') || '';
  const key = params.get('key') || '';
  const chartId = params.get('chart') || '';
  const rawDiff = (params.get('diff') || '').trim().toUpperCase();
  const difficulty = Object.prototype.hasOwnProperty.call(DIFF_ORDER_MAP, rawDiff) ? rawDiff : '';
  const rawMode = (params.get('mode') || '').trim().toUpperCase();
  const mode = (rawMode === '4B' || rawMode === '6B' || rawMode === 'M8') ? rawMode : '';
  const play = params.get('play') === '1';

  const hasScore = params.has('s');
  const hasGrade = params.has('g');
  let sharedChallenge = null;
  if (hasScore || hasGrade) {
    const score = hasScore ? toNonNegInt(params.get('s'), 9999999) : 0;
    const rateRaw = Number(params.get('r'));
    const rate = Number.isFinite(rateRaw) ? Math.max(0, Math.min(100, rateRaw)) : 0;
    const grade = String(params.get('g') || 'C').trim().slice(0, 4).toUpperCase() || 'C';
    const stRaw = String(params.get('st') || 'CL').trim().toUpperCase();
    const status = CODE_TO_STATUS[stRaw] || 'CLEAR';
    const maxCombo = toNonNegInt(params.get('mc'), 999999);
    const level = toNonNegInt(params.get('lv'), 99);
    const sharerName = String(params.get('by') || '').trim().slice(0, 16);
    const jRaw = String(params.get('j') || '').trim();
    const judgeParts = jRaw
      ? jRaw.split('.').slice(0, 5).map((p) => toNonNegInt(p, 999999))
      : [];

    sharedChallenge = {
      score,
      rate,
      grade,
      status,
      maxCombo,
      level,
      difficulty: difficulty || 'NORMAL',
      mode,
      judgeParts,
      sharerName,
    };
  }

  return {
    song,
    key,
    chartId,
    difficulty,
    mode,
    play,
    sharedChallenge,
  };
}

/**
 * 跨端同等难度谱面匹配：
 * 1. 若 chartId 在当前平台候选谱面中精确命中，直接返回；
 * 2. 否则按同等 difficulty 在 official/builtin 谱面中挑选（PC 优先同 mode → 4B → 首个命中；手机直接取 M8）；
 * 3. 若当前平台该曲无此精确难度，按 DIFF_ORDER_MAP 距离最近挑选（同距时 PC 优先 4B）；
 * 4. 兜底返回 options[0] || null。
 */
export function pickOptionForSharedLink(
  options = [],
  { chartId = '', difficulty = '', mode = '', platform = 'pc' } = {}
) {
  if (!Array.isArray(options) || !options.length) return null;

  const cid = String(chartId || '').trim();
  if (cid) {
    const exact = options.find((o) => String(o?.id || '') === cid);
    if (exact) return exact;
  }

  const builtins = options.filter((o) => o && o.kind === 'builtin');
  const pool = builtins.length ? builtins : options;

  const targetDiff = String(difficulty || '').trim().toUpperCase();
  const targetMode = String(mode || '').trim().toUpperCase();
  const isMobile = platform === 'mobile';

  if (targetDiff && Object.prototype.hasOwnProperty.call(DIFF_ORDER_MAP, targetDiff)) {
    const sameDiff = pool.filter((o) => String(o?.difficulty || '').toUpperCase() === targetDiff);
    if (sameDiff.length) {
      if (isMobile) return sameDiff.find((o) => String(o?.mode || '').toUpperCase() === 'M8') || sameDiff[0];
      if (targetMode && targetMode !== 'M8') {
        const sameMode = sameDiff.find((o) => String(o?.mode || '').toUpperCase() === targetMode);
        if (sameMode) return sameMode;
      }
      return sameDiff.find((o) => String(o?.mode || '').toUpperCase() === '4B') || sameDiff[0];
    }

    const targetRank = DIFF_ORDER_MAP[targetDiff];
    const ranked = pool
      .map((o, idx) => {
        const d = String(o?.difficulty || '').toUpperCase();
        const r = Object.prototype.hasOwnProperty.call(DIFF_ORDER_MAP, d) ? DIFF_ORDER_MAP[d] : 99;
        const m = String(o?.mode || '').toUpperCase();
        const modePenalty = isMobile ? (m === 'M8' ? 0 : 1) : (m === targetMode ? 0 : m === '4B' ? 1 : 2);
        return { o, dist: Math.abs(r - targetRank), modePenalty, idx };
      })
      .sort((a, b) => (a.dist - b.dist) || (a.modePenalty - b.modePenalty) || (a.idx - b.idx));
    if (ranked.length) return ranked[0].o;
  }

  return options[0] || null;
}
