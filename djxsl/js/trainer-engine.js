// djxsl/js/trainer-engine.js
// DJ.xsl v0.6 双端键型练习器核心引擎
// - PC (4B / 6B + L/R Side)：完整移植 DJMAX_Pattern_Trainer_Source.zip 27 类键型、PlayabilityGuard、TimingClock、DJMAX 三档判定、3 合 1 训练循环
// - 手机横屏 (M8 8 轨触控)：原创 12 类手游音游键型（PJSK / Phigros / Cytus / Deemo），严守 maxHands <= 2 与 vibro == 0
// - 零素材 Web Audio 律动节拍器 + 复用 hitsound-packs.js

import { HitsoundSynth } from './hitsound-packs.js?v=1';

export const TRAINER_SIDE_L = 100;
export const TRAINER_SIDE_R = 101;
export const TRAINER_HISTORY_KEY = 'djxsl:trainer:history:v1';
export const TRAINER_PREFS_KEY = 'djxsl:trainer:prefs:v1';
export const BEATS_PER_MEASURE = 4;

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const isSideLane = (lane) => lane === TRAINER_SIDE_L || lane === TRAINER_SIDE_R;

// ── 1. PC 27 类键型词典（1:1 对应 DJMAX_Pattern_Trainer PatternEngine.gd）──
export const PC_TRAINER_CATEGORIES = Object.freeze([
  { id: 'basic', name: '基础' },
  { id: 'stream', name: '切类' },
  { id: 'jack', name: '叠/纵' },
  { id: 'ln_side', name: '面/侧' },
]);

export const PC_PATTERN_CATALOG = Object.freeze([
  // 基础 (6)
  { id: 'single_stairs', cat: 'basic', name: '单向楼梯', bpm: 125, baseDiff: 3.5, instruments: ['vocals', 'other'], desc: '顺阶跑动，训练四指均匀独立性与读谱流向。' },
  { id: 'zigzag_stairs', cat: 'basic', name: '折返楼梯', bpm: 125, baseDiff: 4.2, instruments: ['vocals', 'other'], desc: 'V 字往返楼梯，建立手腕与指间回程控制。' },
  { id: 'one_hand_trill', cat: 'basic', name: '单手交互', bpm: 120, baseDiff: 5.8, instruments: ['hihat', 'vocals'], desc: '同手相邻两指高速交替，专治弱指脱节。' },
  { id: 'two_hand_trill', cat: 'basic', name: '双手交互', bpm: 135, baseDiff: 5.0, instruments: ['snare', 'vocals', 'hihat'], desc: '跨手均匀交替，夯实高速底力与节奏感。' },
  { id: 'jump_trill', cat: 'basic', name: '对拍', bpm: 125, baseDiff: 6.4, instruments: ['kick', 'snare'], desc: '左右半区双押对拍（12↔34 或 13↔24）。' },
  { id: 'split_rails', cat: 'basic', name: '散点', bpm: 130, baseDiff: 4.8, instruments: ['other', 'vocals'], desc: '非相邻跨轨跳指散打，破除定式肌肉记忆。' },
  // 切类 / Streams (6)
  { id: 'single_stream', cat: 'stream', name: '单切 1111', bpm: 140, baseDiff: 8.0, instruments: ['vocals', 'other', 'hihat'], desc: '无连续同轨叠键的流畅 16 分单切流。' },
  { id: 'light_js', cat: 'stream', name: '小切 2111', bpm: 135, baseDiff: 10.2, instruments: ['kick', 'vocals'], desc: '轻度 Jumpstream：重拍双押衔接三颗单切。' },
  { id: 'dense_js', cat: 'stream', name: '大切 2121', bpm: 130, baseDiff: 12.0, instruments: ['kick', 'snare', 'vocals'], desc: '密集 Jumpstream：每隔一拍切入双押核心。' },
  { id: 'light_hs', cat: 'stream', name: '轻强切 3111', bpm: 125, baseDiff: 13.4, instruments: ['kick', 'snare', 'other'], desc: '轻度 Handstream：三押落拍后接高速散切。' },
  { id: 'heavy_hs', cat: 'stream', name: '强切 3212', bpm: 115, baseDiff: 15.6, instruments: ['kick', 'snare', 'other'], desc: '高密 Handstream：三押/双押连续转换挑战。' },
  { id: 'anchor_stream', cat: 'stream', name: '锚切', bpm: 130, baseDiff: 10.8, instruments: ['hihat', 'vocals'], desc: '单轨锚点恒定脉动，另一手穿梭补拍。' },
  // 叠/纵连 (6)
  { id: 'minijack', cat: 'jack', name: '小叠 11', bpm: 120, baseDiff: 9.2, instruments: ['kick', 'snare'], desc: '利落 2 连 Minijack 轮切各指爆发力。' },
  { id: 'long_jack', cat: 'jack', name: '纵连', bpm: 105, baseDiff: 13.8, instruments: ['snare', 'kick'], desc: '4~8 连同轨纵连，考验单指弹性与耐力。' },
  { id: 'jump_jack', cat: 'jack', name: '中叠 2222', bpm: 115, baseDiff: 12.4, instruments: ['kick', 'bass'], desc: '共享手指的连续双押 Chordjack。' },
  { id: 'chord_jack', cat: 'jack', name: '大叠 3232', bpm: 105, baseDiff: 15.8, instruments: ['kick', 'snare', 'bass'], desc: '高负荷三/二押交叠大叠，爆发与耐力试金石。' },
  { id: 'double_jack', cat: 'jack', name: '双纵', bpm: 110, baseDiff: 14.5, instruments: ['kick', 'snare'], desc: '同步双指连续纵连（如 [1,3]×4 → [2,4]×4）。' },
  { id: 'anchor_jack', cat: 'jack', name: '锚叠', bpm: 115, baseDiff: 13.6, instruments: ['hihat', 'kick'], desc: '锚轨每步连敲，辅轨伴随双押切入。' },
  // 面/侧/节奏 (9)
  { id: 'ln_single', cat: 'ln_side', name: '单面拆指', bpm: 118, baseDiff: 7.6, instruments: ['bass', 'vocals'], desc: '单指按住长条，其余手指独立穿梭拆指。' },
  { id: 'ln_dual', cat: 'ln_side', name: '双面拆指', bpm: 115, baseDiff: 11.4, instruments: ['bass', 'other'], desc: '双指锁住面条，空余手指精准击点。' },
  { id: 'ln_relay', cat: 'ln_side', name: '接力面条', bpm: 120, baseDiff: 8.4, instruments: ['vocals', 'other'], desc: '错位长条平滑交接，训练手指接力感。' },
  { id: 'ln_shield', cat: 'ln_side', name: '盾面', bpm: 115, baseDiff: 12.2, instruments: ['vocals', 'snare'], desc: '短面条结束后同轨立即回敲的盾面技巧。' },
  { id: 'side_interleave', cat: 'ln_side', name: '侧轨穿插', bpm: 126, baseDiff: 11.2, instruments: ['snare', 'hihat'], desc: '主轨流动中交替穿插左右 Shift 侧轨打击。' },
  { id: 'side_hold_mix', cat: 'ln_side', name: '侧轨长条', bpm: 122, baseDiff: 12.6, instruments: ['bass', 'other'], desc: '小指压住金色侧轨长条的同时处理主轨楼梯。' },
  { id: 'side_sc_ttt', cat: 'ln_side', name: 'SC双侧', bpm: 126, baseDiff: 15.2, instruments: ['kick', 'snare', 'other'], desc: 'DJMAX SC 经典句型：内侧双面 + 双侧轨齐奏转内侧中叠。' },
  { id: 'syncopation', cat: 'ln_side', name: '切分摇摆', bpm: 126, baseDiff: 8.8, instruments: ['vocals', 'hihat'], desc: '附点切分与三连音混排，训练反拍律动稳定度。' },
  { id: 'custom', cat: 'ln_side', name: '自点键型', bpm: 120, baseDiff: 8.0, instruments: ['other'], desc: '打开 16 步可视化网格自定义任意 4B/6B+侧轨组合。' },
]);

// ── 2. 手机 M8 24 类触控与多指魔王键型词典（PJSK APPEND / Phigros AT / Arcaea BYD / Cytus / Deemo）──
export const MOBILE_TRAINER_CATEGORIES = Object.freeze([
  { id: 'm_basic', name: '基础触控' },
  { id: 'm_flow', name: '滑键锁手' },
  { id: 'm_tech', name: '进阶拆指' },
  { id: 'm_chord', name: '多押爆发' },
  { id: 'm_boss', name: '交错魔王' },
  { id: 'm_custom', name: '自定义' },
]);

export const MOBILE_PATTERN_CATALOG = Object.freeze([
  { id: 'm_trill', cat: 'm_basic', name: '基础双指交互', bpm: 128, baseDiff: 4.5, fingers: 2, instruments: ['snare', 'hihat', 'vocals'], desc: '左右半区匀速交替，严守双指舒适跨距。' },
  { id: 'm_grand_stairs', cat: 'm_basic', name: '跨手大楼梯', bpm: 120, baseDiff: 6.2, fingers: 2, instruments: ['other', 'vocals'], desc: '1→8 宽轨顺阶接力，熟悉横屏 M8 全域视野。' },
  { id: 'm_sweep_stairs', cat: 'm_basic', name: '折返扫键楼梯', bpm: 124, baseDiff: 7.4, fingers: 2, instruments: ['vocals', 'other'], desc: '往返 V 型楼梯，锻炼拇指/食指横向移动精准度。' },
  { id: 'm_wide_chord', cat: 'm_basic', name: '宽键双押对拍', bpm: 118, baseDiff: 5.2, fingers: 2, instruments: ['kick', 'snare'], desc: 'Deemo 风格 2x 宽琴键对称双押与节奏交替。' },
  { id: 'm_catch_snake', cat: 'm_flow', name: '绿条蛇形滑链', bpm: 126, baseDiff: 6.0, fingers: 2, instruments: ['vocals', 'other'], desc: 'Phigros/Cytus 风格连续 Catch 弧线，一指顺滑跟划不断连。' },
  { id: 'm_catch_weave', cat: 'm_flow', name: '双轨交错滑键', bpm: 122, baseDiff: 11.4, fingers: 2, instruments: ['other', 'vocals'], desc: '左右两手交替接力蛇形滑链，保持节奏切换不漏判。' },
  { id: 'm_lock_hold', cat: 'm_flow', name: '锁手压键拆指', bpm: 116, baseDiff: 8.8, fingers: 2, instruments: ['bass', 'vocals'], desc: 'PJSK 经典配置：一手按住长条锁定，另一手击打散点。' },
  { id: 'm_hold_catch', cat: 'm_flow', name: '拖打滑键混合', bpm: 120, baseDiff: 12.2, fingers: 2, instruments: ['bass', 'other'], desc: '一手稳定按住 Hold，另一手横扫 Catch 滑键弧。' },
  { id: 'm_hand_switch', cat: 'm_tech', name: '换手引导阶梯', bpm: 124, baseDiff: 10.6, fingers: 2, instruments: ['vocals', 'snare'], desc: '跨中线引导阶梯，练习自然左右换手分摊速度。' },
  { id: 'm_jack_trill', cat: 'm_tech', name: '纵连转交互', bpm: 118, baseDiff: 12.8, fingers: 2, instruments: ['kick', 'snare'], desc: '安全双指短重拍转高速交替（严守 0 单指震颤 Vibro）。' },
  { id: 'm_crit_sync', cat: 'm_tech', name: '黄金重音切分', bpm: 122, baseDiff: 11.8, fingers: 2, instruments: ['kick', 'snare'], desc: '反拍切分融合 Critical 黄金重音，建立爆发节拍感。' },
  // ── 新增：多押爆发（3–4 指）──
  { id: 'm_chord_3k', cat: 'm_chord', name: '三押轮转节拍', bpm: 136, baseDiff: 12.2, fingers: 3, instruments: ['kick', 'snare', 'other'], desc: '3 键同时下落并持续轮换指型（1+4+7 → 2+5+8），强化三指独立落点。' },
  { id: 'm_chord_4k', cat: 'm_chord', name: '四押重拍轰炸', bpm: 132, baseDiff: 14.0, fingers: 4, instruments: ['kick', 'snare'], desc: '4 键齐落（1+3+6+8 ↔ 2+4+5+7）穿插 3 押切分与黄金重音，防吃音防歪手。' },
  { id: 'm_chord_trill', cat: 'm_chord', name: '双押高速交互海', bpm: 144, baseDiff: 14.6, fingers: 4, instruments: ['kick', 'snare', 'hihat'], desc: '左手双押 ↔ 右手双押 16 分高速交替并内外收放，对标 Phigros AT 双押海。' },
  { id: 'm_dual_stairs', cat: 'm_chord', name: '双轨同步双楼梯', bpm: 142, baseDiff: 15.0, fingers: 4, instruments: ['other', 'vocals'], desc: '左右手同时各打一条楼梯（向内对撞/向外展开），锻炼双线读谱与四指轮指。' },
  { id: 'm_micro_jack_chord', cat: 'm_chord', name: '微纵连转多押爆发', bpm: 146, baseDiff: 15.4, fingers: 4, instruments: ['kick', 'snare'], desc: '可控二连/三连微纵连转 3 押/4 押 Critical 爆点，魔王曲常见高能节奏。' },
  { id: 'm_24th_burst', cat: 'm_chord', name: '24分高速阶梯爆发', bpm: 156, baseDiff: 16.0, fingers: 4, instruments: ['other', 'hihat'], desc: '16 分主干突入 24 分跨屏六连/十二连阶梯爆发，对标 What\'s up? Pop! 副歌段。' },
  // ── 新增：交错魔王（3–5 指）──
  { id: 'm_scissor_cross', cat: 'm_boss', name: '剪刀反向交错流', bpm: 140, baseDiff: 15.2, fingers: 4, instruments: ['other', 'vocals'], desc: '双流自左右两端反向交叉穿过中线（1→8 与 8→1），强化视觉剥离与交错抗干扰。' },
  { id: 'm_cross_excursion', cat: 'm_boss', name: '反手出张换手轴', bpm: 138, baseDiff: 14.8, fingers: 3, instruments: ['vocals', 'snare'], desc: '一手定拍/短长条锚定，另一手跨中线大跨度反手出张，对标 Arcaea/Phigros 反手。' },
  { id: 'm_dual_hold_trill', cat: 'm_boss', name: '双长条锁手+双指交互', bpm: 136, baseDiff: 15.6, fingers: 4, instruments: ['bass', 'snare'], desc: '4 指分脑终极题：外侧双 Hold 锁死，中间四轨高速 16 分交互与小楼梯。' },
  { id: 'm_hold_burst', cat: 'm_boss', name: '长条底押+单手拆指', bpm: 140, baseDiff: 15.0, fingers: 3, instruments: ['bass', 'other'], desc: '一手长按不动，另一手食指+中指完成单手楼梯与局部双押，半小节换手。' },
  { id: 'm_tap_catch_hell', cat: 'm_boss', name: '点划地狱复合', bpm: 144, baseDiff: 15.8, fingers: 4, instruments: ['vocals', 'other', 'hihat'], desc: 'Catch 蛇形滑链与高频 Tap/双押同步交错下落，并频繁左右职责互换。' },
  { id: 'm_boss_medley', cat: 'm_boss', name: '全能魔王综合发狂', bpm: 152, baseDiff: 17.0, fingers: 5, instruments: ['kick', 'snare', 'vocals', 'other'], desc: '4 小节魔王串烧：4/5 押重拍 → 剪刀交错 → 双长条夹交互 → 点划地狱 + 24 分尾杀。' },
  { id: 'm_custom', cat: 'm_custom', name: 'M8自点网格', bpm: 120, baseDiff: 7.0, fingers: 6, instruments: ['other'], desc: '可视化 8 轨 × 16 步自定义多指 Tap/Hold/Catch 触控练习（支持 6 指同押）。' },
]);

const PC_BY_ID = new Map(PC_PATTERN_CATALOG.map((p) => [p.id, p]));
const M8_BY_ID = new Map(MOBILE_PATTERN_CATALOG.map((p) => [p.id, p]));

export function evaluatePatternDifficulty({
  platform = 'pc',
  keyMode = '4B',
  patternId = 'single_stairs',
  bpm = 120,
  subdivision = 4,
  difficulty = 2,
  sideEnabled = true,
  sideDensity = 0.5,
} = {}) {
  const entry = (platform === 'mobile' ? M8_BY_ID.get(patternId) : PC_BY_ID.get(patternId))
    || PC_BY_ID.get(patternId) || M8_BY_ID.get(patternId);
  const base = Number(entry?.baseDiff) || 6.0;
  const safeBpm = clamp(Number(bpm) || 120, 50, 300);
  const sub = clamp(Number(subdivision) || 4, 2, 6);
  const diffMult = difficulty === 1 ? -1.4 : difficulty === 3 ? 1.15 : 0;
  const bpmFactor = (safeBpm / 128.0 - 1.0) * 5.2;
  const subFactor = (sub - 2) * 1.1;
  const modeFactor = platform !== 'mobile' && keyMode === '6B' ? 1.2 : 0;
  const sideFactor = platform !== 'mobile' && sideEnabled ? clamp(sideDensity, 0, 1) * 1.0 : 0;
  const fingerCount = platform === 'mobile' ? Math.max(2, Number(entry?.fingers) || 2) : 2;
  const multiFingerFactor = platform === 'mobile' && fingerCount >= 3 ? (fingerCount - 2) * 0.75 : 0;
  const score = clamp(Math.round((base + bpmFactor + subFactor + modeFactor + sideFactor + multiFingerFactor + diffMult) * 10) / 10, 1.0, 18.0);
  const tier = score < 6 ? '入门' : score < 11 ? '进阶' : score < 14.5 ? '高难' : '魔王';
  const mult = /chord_4k|boss_medley/.test(patternId) ? 2.2
    : /chord_3k|chord_trill|dual_stairs|scissor_cross|tap_catch_hell|micro_jack_chord|24th_burst/.test(patternId) ? 1.75
      : /hs|chord|dual_hold/.test(patternId) ? 1.35
        : /js|double/.test(patternId) ? 1.2 : 1.0;
  const stride = difficulty === 1 ? 2 : 1;
  const npsEst = Math.round((safeBpm / 60) * (sub / stride) * mult * 10) / 10;
  return {
    patternId,
    name: entry?.name || patternId,
    score,
    tier,
    npsEst,
    fingers: fingerCount,
  };
}

// ── 3. 默认自点网格 ──
export function createDefaultPcCustomGrid() {
  return [
    { lane: 1, step: 0, len: 4 },
    { lane: 2, step: 0, len: 4 },
    { lane: TRAINER_SIDE_L, step: 0, len: 1 },
    { lane: TRAINER_SIDE_R, step: 2, len: 1 },
    { lane: 0, step: 6, len: 1 },
    { lane: 3, step: 8, len: 1 },
    { lane: 1, step: 10, len: 1 },
    { lane: 2, step: 10, len: 1 },
    { lane: TRAINER_SIDE_L, step: 12, len: 1 },
    { lane: TRAINER_SIDE_R, step: 14, len: 1 },
  ];
}

export function createDefaultM8CustomGrid() {
  return [
    { lane: 0, step: 0, len: 1, type: 'tap', span: 2 },
    { lane: 6, step: 0, len: 4, type: 'hold', span: 2 },
    { lane: 1, step: 4, len: 1, type: 'catch', span: 2 },
    { lane: 2, step: 5, len: 1, type: 'catch', span: 2 },
    { lane: 3, step: 6, len: 1, type: 'catch', span: 2 },
    { lane: 4, step: 8, len: 1, type: 'critical', span: 2 },
    { lane: 1, step: 10, len: 1, type: 'tap', span: 2 },
    { lane: 5, step: 12, len: 1, type: 'tap', span: 2 },
    { lane: 2, step: 14, len: 1, type: 'tap', span: 2 },
  ];
}

// ── 4. 物理可玩性卫士（移植 PlayabilityGuard.gd + M8 双指/零 Vibro 守卫）──
export class PlayabilityGuard {
  static sanitizeMeasure(notes, { platform = 'pc', keyMode = 4, laneBusyUntil = new Map(), allowSameHandSideChord = true, maxMobileHands = 2, minSameLaneBeats = 0.24 } = {}) {
    const EPS = 0.005;
    const MIN_POST_HOLD_GAP_BEATS = 0.25;
    const sorted = [...notes].sort((a, b) => {
      if (Math.abs(a.beatStart - b.beatStart) > EPS) return a.beatStart - b.beatStart;
      const ah = a.type === 'hold' || a.type === 'side_hold';
      const bh = b.type === 'hold' || b.type === 'side_hold';
      if (ah !== bh) return ah ? -1 : 1;
      return a.lane - b.lane;
    });

    const accepted = [];
    const beatGroups = new Map();
    const laneCount = platform === 'mobile' ? 8 : (keyMode === 6 ? 6 : 4);
    const half = Math.floor(laneCount / 2);
    const laneHand = (l) => (l === TRAINER_SIDE_L ? 0 : l === TRAINER_SIDE_R ? 1 : (l < half ? 0 : 1));

    for (const n of sorted) {
      const side = isSideLane(n.lane);
      if (platform === 'mobile' && side) continue;
      if (!side && (n.lane < 0 || n.lane >= laneCount)) continue;
      const busy = laneBusyUntil.get(n.lane) ?? -999;
      if (n.beatStart < busy - EPS) continue;

      const qKey = Math.round(n.beatStart * 48);
      if (!beatGroups.has(qKey)) beatGroups.set(qKey, []);
      const group = beatGroups.get(qKey);

      if (platform === 'mobile') {
        // M8 按键型放开多指上限（基础 2 指 / 进阶 3 指 / 爆发 4 指 / 魔王综合与自点 5-6 指）
        const mobCap = Math.max(2, Math.min(6, Number(maxMobileHands) || 2));
        let activeFingers = group.length;
        for (const prev of accepted) {
          if ((prev.type === 'hold') && prev.beatStart < n.beatStart - EPS && prev.beatEnd > n.beatStart + EPS) {
            activeFingers += 1;
          }
        }
        if (activeFingers >= mobCap) continue;
        // 严禁同轨同拍重叠
        const span = Math.max(1, Math.min(3, Number(n.span) || 1));
        if (n.lane + span > 8) n.span = 8 - n.lane;
        const collides = group.some((ex) => {
          const exS = ex.lane;
          const exE = ex.lane + Math.max(1, Number(ex.span) || 1) - 1;
          return !(n.lane + (n.span || 1) - 1 < exS || n.lane > exE);
        });
        if (collides) continue;
      } else {
        const hand = laneHand(n.lane);
        let mainSameHand = 0;
        let sideSameHand = false;
        for (const ex of group) {
          if (ex.lane === n.lane) { mainSameHand = 99; break; }
          if (laneHand(ex.lane) === hand) {
            if (isSideLane(ex.lane)) sideSameHand = true;
            else mainSameHand += 1;
          }
        }
        for (const prev of accepted) {
          if ((prev.type === 'hold' || prev.type === 'side_hold') && prev.beatStart < n.beatStart - EPS && prev.beatEnd > n.beatStart + EPS) {
            if (laneHand(prev.lane) === hand) {
              if (isSideLane(prev.lane)) sideSameHand = true;
              else mainSameHand += 1;
            }
          }
        }
        const maxMainPerHand = ((sideSameHand || side) && !allowSameHandSideChord) ? Math.max(1, half - 1) : half;
        if (side) {
          if (sideSameHand) continue;
          if (!allowSameHandSideChord && mainSameHand > maxMainPerHand) continue;
        } else if (mainSameHand >= maxMainPerHand) {
          continue;
        }
      }

      accepted.push(n);
      group.push(n);
      const isHold = n.type === 'hold' || n.type === 'side_hold';
      if (isHold) {
        laneBusyUntil.set(n.lane, n.beatEnd + MIN_POST_HOLD_GAP_BEATS);
      } else {
        laneBusyUntil.set(n.lane, n.beatStart + (platform === 'mobile' ? minSameLaneBeats : 0.12));
      }
    }
    return accepted;
  }
}

// ── 5. 无缝变速节拍时钟（移植 TimingClock.gd）──
export class TrainerTimingClock {
  constructor() {
    this._anchors = [];
    this._running = false;
    this._paused = false;
    this._startPerfMs = 0;
    this._pausePerfMs = 0;
    this._pausedAccumMs = 0;
    this._leadInMs = 0;
    this._audioOffsetMs = 0;
    this._cachedTimeMs = 0;
  }

  start(bpm, leadInBeats = 4, audioOffsetMs = 0) {
    const safeBpm = clamp(Number(bpm) || 120, 40, 320);
    this._anchors = [{ beat: 0, timeMs: 0, bpm: safeBpm }];
    this._leadInMs = leadInBeats * (60000 / safeBpm);
    this._audioOffsetMs = Number(audioOffsetMs) || 0;
    this._pausedAccumMs = 0;
    this._paused = false;
    this._running = true;
    this._startPerfMs = performance.now();
    this._cachedTimeMs = -this._leadInMs - this._audioOffsetMs;
  }

  stop() {
    this._running = false;
    this._paused = false;
    this._anchors = [];
  }

  setPaused(p) {
    if (!this._running || this._paused === Boolean(p)) return;
    if (p) {
      this._paused = true;
      this._pausePerfMs = performance.now();
    } else {
      this._paused = false;
      this._pausedAccumMs += performance.now() - this._pausePerfMs;
    }
  }

  isRunning() { return this._running; }
  isPaused() { return this._paused; }
  setAudioOffsetMs(ms) { this._audioOffsetMs = Number(ms) || 0; }

  tick(nowPerfMs = performance.now()) {
    if (!this._running) return this._cachedTimeMs;
    if (!this._paused) {
      this._cachedTimeMs = (nowPerfMs - this._startPerfMs - this._pausedAccumMs) - this._leadInMs - this._audioOffsetMs;
    }
    return this._cachedTimeMs;
  }

  getCachedTimeMs() { return this._cachedTimeMs; }

  scheduleBpmChange(atBeat, newBpm) {
    const safeBpm = clamp(Number(newBpm) || 120, 40, 320);
    if (!this._anchors.length) {
      this._anchors = [{ beat: 0, timeMs: 0, bpm: safeBpm }];
      return;
    }
    while (this._anchors.length > 1 && this._anchors[this._anchors.length - 1].beat >= atBeat - 0.0001) {
      this._anchors.pop();
    }
    const last = this._anchors[this._anchors.length - 1];
    if (Math.abs(last.bpm - safeBpm) < 0.01) return;
    const anchorBeat = Math.max(last.beat, atBeat);
    const anchorTime = this.beatToMs(anchorBeat);
    this._anchors.push({ beat: anchorBeat, timeMs: anchorTime, bpm: safeBpm });
  }

  beatToMs(beat) {
    if (!this._anchors.length) return 0;
    if (beat < 0) return beat * (60000 / this._anchors[0].bpm);
    let active = this._anchors[0];
    for (let i = 1; i < this._anchors.length; i++) {
      if (beat >= this._anchors[i].beat) active = this._anchors[i];
      else break;
    }
    return active.timeMs + (beat - active.beat) * (60000 / active.bpm);
  }

  msToBeat(timeMs) {
    if (!this._anchors.length) return 0;
    if (timeMs < 0) return timeMs / (60000 / this._anchors[0].bpm);
    let active = this._anchors[0];
    for (let i = 1; i < this._anchors.length; i++) {
      if (timeMs >= this._anchors[i].timeMs) active = this._anchors[i];
      else break;
    }
    return active.beat + (timeMs - active.timeMs) / (60000 / active.bpm);
  }

  getLatestBpm() { return this._anchors.length ? this._anchors[this._anchors.length - 1].bpm : 120; }
  getCurrentBpm() { return this.getBpmAtBeat(this.msToBeat(this._cachedTimeMs)); }
  getBpmAtBeat(beat) {
    if (!this._anchors.length) return 120;
    let active = this._anchors[0];
    for (let i = 1; i < this._anchors.length; i++) {
      if (beat >= this._anchors[i].beat) active = this._anchors[i];
      else break;
    }
    return active.bpm;
  }

  resolveNoteTimes(notes) {
    for (const n of notes) {
      n.timeStartMs = this.beatToMs(n.beatStart);
      n.timeEndMs = this.beatToMs(n.beatEnd);
    }
  }
}

// ── 6. 双端键型生成器（PC 27 键型 + Mobile M8 12 键型）──
export class TrainerPatternGenerator {
  constructor() {
    this.reset();
  }

  reset() {
    this._laneBusyUntil = new Map();
    this._nextNoteId = 1;
    this._state = {};
  }

  _tap(lane, beat, measure, extra = {}) {
    return {
      id: 0,
      lane,
      type: isSideLane(lane) ? 'side' : (extra.type || 'tap'),
      span: extra.span || 1,
      beatStart: beat,
      beatEnd: beat,
      timeStartMs: 0,
      timeEndMs: 0,
      measureIndex: measure,
      state: 'pending',
      hitOffsetMs: 0,
      judgePct: -1,
      isJudged: false,
    };
  }

  _hold(lane, beatStart, beatEnd, measure, extra = {}) {
    const end = Math.max(beatStart + 0.25, beatEnd);
    return {
      id: 0,
      lane,
      type: isSideLane(lane) ? 'side_hold' : 'hold',
      span: extra.span || 1,
      beatStart,
      beatEnd: end,
      timeStartMs: 0,
      timeEndMs: 0,
      measureIndex: measure,
      state: 'pending',
      hitOffsetMs: 0,
      judgePct: -1,
      isJudged: false,
    };
  }

  _activeLanes(params) {
    if (params.platform === 'mobile') return [0, 1, 2, 3, 4, 5, 6, 7];
    const km = params.keyMode === 6 ? 6 : 4;
    const out = [];
    for (let i = 0; i < km; i++) {
      if (!Array.isArray(params.enabledMainLanes) || params.enabledMainLanes[i] !== false) out.push(i);
    }
    return out.length ? out : Array.from({ length: km }, (_, i) => i);
  }

  generateMeasure(measureIndex, startBeat, params) {
    const platform = params.platform === 'mobile' ? 'mobile' : 'pc';
    let raw = platform === 'mobile'
      ? this._generateMobileMeasure(measureIndex, startBeat, params)
      : this._generatePcMeasure(measureIndex, startBeat, params);

    const isSidePattern = ['side_interleave', 'side_hold_mix', 'side_sc_ttt'].includes(params.patternId);
    if (platform === 'pc' && !isSidePattern && params.patternId !== 'custom' && params.sideEnabled) {
      this._overlayCleanSides(raw, measureIndex, startBeat, params);
    }

    if (params.swingRatio > 0.005) {
      this._applySwing(raw, startBeat, params.swingRatio);
    }
    if (params.mirror) {
      this._applyMirror(raw, platform === 'mobile' ? 8 : (params.keyMode === 6 ? 6 : 4));
    }

    const mobMeta = platform === 'mobile' ? M8_BY_ID.get(params.patternId) : null;
    const maxMobileHands = mobMeta ? Math.max(2, Number(mobMeta.fingers) || 2) : 6;
    const minSameLaneBeats = ['m_micro_jack_chord', 'm_boss_medley', 'm_24th_burst', 'm_chord_4k', 'm_chord_trill', 'm_custom'].includes(params.patternId) ? 0.15 : 0.24;
    const clean = PlayabilityGuard.sanitizeMeasure(raw, {
      platform,
      keyMode: params.keyMode === 6 ? 6 : 4,
      laneBusyUntil: this._laneBusyUntil,
      allowSameHandSideChord: true,
      maxMobileHands,
      minSameLaneBeats,
    });
    for (const n of clean) n.id = this._nextNoteId++;
    return clean;
  }

  _generatePcMeasure(mIdx, sb, params) {
    let lanes = this._activeLanes(params).slice();
    if (params.shuffleEvery4Measures && mIdx > 0 && lanes.length >= 2) {
      const seed = Math.floor(mIdx / 4);
      const km = params.keyMode === 6 ? 6 : 4;
      const half = km / 2;
      const left = lanes.filter((l) => l < half);
      const right = lanes.filter((l) => l >= half);
      if (seed % 2 === 1) { left.reverse(); right.reverse(); }
      lanes = [...left, ...right];
    }

    const sub = Math.max(2, Number(params.subdivision) || 4);
    const stride = params.difficulty === 1 ? 2 : 1;
    const stepLen = 1 / sub;
    const total = 4 * sub;
    const pid = params.patternId;
    const out = [];
    const half = (params.keyMode === 6 ? 6 : 4) / 2;
    const useL = Boolean(params.sideEnabled && params.sideLEnabled !== false);
    const useR = Boolean(params.sideEnabled && params.sideREnabled !== false);

    if (pid === 'single_stairs') {
      const asc = mIdx % 2 === 0;
      let k = 0;
      for (let s = 0; s < total; s += stride) {
        const idx = asc ? (k % lanes.length) : (lanes.length - 1 - (k % lanes.length));
        out.push(this._tap(lanes[idx], sb + s * stepLen, mIdx));
        k++;
      }
      return out;
    }
    if (pid === 'zigzag_stairs') {
      if (lanes.length === 1) {
        for (let s = 0; s < total; s += stride) out.push(this._tap(lanes[0], sb + s * stepLen, mIdx));
        return out;
      }
      let pos = clamp(this._state.zigPos ?? 0, 0, lanes.length - 1);
      let dir = this._state.zigDir ?? 1;
      for (let s = 0; s < total; s += stride) {
        out.push(this._tap(lanes[pos], sb + s * stepLen, mIdx));
        pos += dir;
        if (pos >= lanes.length - 1) { pos = lanes.length - 1; dir = -1; }
        else if (pos <= 0) { pos = 0; dir = 1; }
      }
      this._state.zigPos = pos;
      this._state.zigDir = dir;
      return out;
    }
    if (pid === 'one_hand_trill') {
      const left = lanes.filter((l) => l < half);
      const right = lanes.filter((l) => l >= half);
      const pairs = [];
      for (let i = 0; i < left.length - 1; i++) pairs.push([left[i], left[i + 1]]);
      for (let i = 0; i < right.length - 1; i++) pairs.push([right[i], right[i + 1]]);
      if (!pairs.length) pairs.push([lanes[0], lanes[Math.min(1, lanes.length - 1)]]);
      const pr = pairs[mIdx % pairs.length];
      let t = 0;
      for (let s = 0; s < total; s += stride) out.push(this._tap(pr[(t++) % 2], sb + s * stepLen, mIdx));
      return out;
    }
    if (pid === 'two_hand_trill') {
      const left = lanes.filter((l) => l < half);
      const right = lanes.filter((l) => l >= half);
      const a = left.length ? left[mIdx % left.length] : lanes[0];
      const b = right.length ? right[Math.floor(mIdx / Math.max(1, left.length)) % right.length] : lanes[lanes.length - 1];
      let t = 0;
      for (let s = 0; s < total; s += stride) out.push(this._tap((t++) % 2 === 0 ? a : b, sb + s * stepLen, mIdx));
      return out;
    }
    if (pid === 'jump_trill') {
      const st = params.difficulty <= 2 ? 2 : 1;
      let grpA = mIdx % 2 === 0 ? lanes.filter((l) => l < half).slice(0, 2) : [];
      let grpB = mIdx % 2 === 0 ? lanes.filter((l) => l >= half).slice(0, 2) : [];
      if (!grpA.length || !grpB.length) {
        grpA = lanes.filter((_, i) => i % 2 === 0);
        grpB = lanes.filter((_, i) => i % 2 === 1);
        if (!grpB.length) grpB = grpA.slice();
      }
      let t = 0;
      for (let s = 0; s < total; s += st) {
        const g = (t++) % 2 === 0 ? grpA : grpB;
        for (const l of g) out.push(this._tap(l, sb + s * stepLen, mIdx));
      }
      return out;
    }
    if (pid === 'split_rails') {
      const h = Math.max(1, Math.floor(lanes.length / 2));
      const order = [];
      for (let i = 0; i < h; i++) {
        order.push(lanes[i]);
        if (i + h < lanes.length) order.push(lanes[i + h]);
      }
      if (lanes.length % 2 === 1 && !order.includes(lanes[lanes.length - 1])) order.push(lanes[lanes.length - 1]);
      const rev = mIdx % 2 === 1;
      let k = 0;
      for (let s = 0; s < total; s += stride) {
        const idx = rev ? (order.length - 1 - (k % order.length)) : (k % order.length);
        out.push(this._tap(order[idx], sb + s * stepLen, mIdx));
        k++;
      }
      return out;
    }
    // 切类 / Streams
    const streamCycles = {
      single_stream: [1, 1, 1, 1],
      light_js: [2, 1, 1, 1],
      dense_js: [2, 1, 2, 1],
      light_hs: [3, 1, 1, 1],
      heavy_hs: [3, 2, 1, 2],
    };
    if (streamCycles[pid]) {
      const cyc = streamCycles[pid];
      let prev = this._state.streamPrev || [];
      let cursor = this._state.streamCursor || 0;
      let stepI = 0;
      for (let s = 0; s < total; s += stride) {
        const want = Math.min(cyc[stepI % cyc.length], lanes.length);
        const fresh = lanes.filter((l) => !prev.includes(l));
        const chosen = [];
        if (fresh.length >= want) {
          const shift = (cursor + mIdx) % fresh.length;
          for (let i = 0; i < want; i++) {
            const pick = fresh[(shift + i * Math.max(1, Math.floor(fresh.length / Math.max(1, want)))) % fresh.length];
            if (!chosen.includes(pick)) chosen.push(pick);
          }
        } else {
          for (const l of fresh) chosen.push(l);
          for (const l of lanes) {
            if (chosen.length >= want) break;
            if (!chosen.includes(l)) chosen.push(l);
          }
        }
        for (const l of chosen) out.push(this._tap(l, sb + s * stepLen, mIdx));
        prev = chosen;
        cursor++;
        stepI++;
      }
      this._state.streamPrev = prev;
      this._state.streamCursor = cursor;
      return out;
    }
    if (pid === 'anchor_stream' || pid === 'anchor_jack') {
      const fastJack = pid === 'anchor_jack';
      const anchor = lanes[Math.floor(mIdx / 2) % lanes.length];
      const others = lanes.filter((l) => l !== anchor);
      let t = 0;
      for (let s = 0; s < total; s += stride) {
        const bt = sb + s * stepLen;
        if (fastJack) {
          out.push(this._tap(anchor, bt, mIdx));
          if (others.length && (t % 2 === 0 || params.difficulty === 3)) out.push(this._tap(others[Math.floor(t / 2) % others.length], bt, mIdx));
        } else if (t % 2 === 0 || !others.length) {
          out.push(this._tap(anchor, bt, mIdx));
        } else {
          out.push(this._tap(others[Math.floor(t / 2) % others.length], bt, mIdx));
        }
        t++;
      }
      return out;
    }
    // 叠与纵连
    if (pid === 'minijack') {
      let cur = this._state.mjCur || 0;
      for (let s = 0; s < total; s += 2 * stride) {
        const l = lanes[(cur++) % lanes.length];
        for (let k = 0; k < 2; k++) {
          if (s + k * stride < total) out.push(this._tap(l, sb + (s + k * stride) * stepLen, mIdx));
        }
      }
      this._state.mjCur = cur;
      return out;
    }
    if (pid === 'long_jack') {
      const jLen = params.difficulty <= 2 ? 4 : 8;
      let cur = this._state.ljCur || 0;
      for (let s = 0; s < total; s += jLen * stride) {
        const l = lanes[(cur++) % lanes.length];
        for (let k = 0; k < jLen; k++) {
          if (s + k * stride < total) out.push(this._tap(l, sb + (s + k * stride) * stepLen, mIdx));
        }
      }
      this._state.ljCur = cur;
      return out;
    }
    if (pid === 'jump_jack' || pid === 'chord_jack') {
      const counts = pid === 'chord_jack' ? [3, 2, 3, 2] : [2, 2, 2, 2];
      const st = params.difficulty <= 2 ? 2 : 1;
      let t = 0;
      const baseIdx = mIdx % lanes.length;
      for (let s = 0; s < total; s += st) {
        const want = Math.min(counts[t % counts.length], lanes.length);
        const off = (baseIdx + Math.floor(t / 2)) % lanes.length;
        for (let i = 0; i < want; i++) out.push(this._tap(lanes[(off + i) % lanes.length], sb + s * stepLen, mIdx));
        t++;
      }
      return out;
    }
    if (pid === 'double_jack') {
      const h = Math.max(1, Math.floor(lanes.length / 2));
      const pairs = Array.from({ length: h }, (_, i) => [lanes[i], lanes[(i + h) % lanes.length]]);
      let pIdx = mIdx % pairs.length;
      for (let s = 0; s < total; s += 4 * stride) {
        const pr = pairs[(pIdx++) % pairs.length];
        for (let k = 0; k < 4; k++) {
          if (s + k * stride >= total) break;
          const bt = sb + (s + k * stride) * stepLen;
          out.push(this._tap(pr[0], bt, mIdx));
          if (pr[1] !== pr[0]) out.push(this._tap(pr[1], bt, mIdx));
        }
      }
      return out;
    }
    // 面条 / 侧轨 / 切分 / 自点
    if (pid === 'ln_single') {
      for (let hm = 0; hm < 2; hm++) {
        const b0 = sb + hm * 2;
        const anchor = lanes[(mIdx * 2 + hm) % lanes.length];
        out.push(this._hold(anchor, b0, b0 + 1.5, mIdx));
        const free = lanes.filter((l) => l !== anchor);
        if (!free.length) continue;
        let t = 0;
        for (let s = 0; s < 2 * sub; s += stride) out.push(this._tap(free[(t++) % free.length], b0 + s * stepLen, mIdx));
      }
      return out;
    }
    if (pid === 'ln_dual') {
      if (lanes.length < 3) return this._generatePcMeasure(mIdx, sb, { ...params, patternId: 'ln_single' });
      const mid = Math.floor(lanes.length / 2);
      const pair = mIdx % 2 === 0 ? [lanes[mid - 1], lanes[mid]] : [lanes[0], lanes[lanes.length - 1]];
      const free = lanes.filter((l) => !pair.includes(l));
      for (const hl of pair) {
        out.push(this._hold(hl, sb, sb + 1.5, mIdx));
        out.push(this._hold(hl, sb + 2.0, sb + 3.5, mIdx));
      }
      let t = 0;
      for (let s = 0; s < total; s += stride) out.push(this._tap(free[(t++) % free.length], sb + s * stepLen, mIdx));
      return out;
    }
    if (pid === 'ln_relay') {
      const iv = params.difficulty >= 2 ? 0.5 : 1.0;
      const hLen = params.difficulty >= 2 ? 0.75 : 1.0;
      const cnt = Math.floor(4 / iv);
      for (let i = 0; i < cnt; i++) {
        const b = sb + i * iv;
        const l = lanes[(mIdx * cnt + i) % lanes.length];
        out.push(this._hold(l, b, Math.min(sb + 3.75, b + hLen), mIdx));
      }
      return out;
    }
    if (pid === 'ln_shield') {
      for (let bi = 0; bi < 4; bi++) {
        const b = sb + bi;
        const lh = lanes[(mIdx * 4 + bi) % lanes.length];
        const ln = lanes[(mIdx * 4 + bi + 1) % lanes.length];
        out.push(this._hold(lh, b, b + 0.5, mIdx));
        out.push(this._tap(ln, b + 0.5, mIdx));
        out.push(this._tap(lh, b + 0.75, mIdx));
        if (params.difficulty === 3 && sub >= 4) out.push(this._tap(ln, b + 0.25, mIdx));
      }
      return out;
    }
    if (pid === 'side_interleave') {
      let t = 0;
      for (let s = 0; s < total; s += stride) out.push(this._tap(lanes[(t++) % lanes.length], sb + s * stepLen, mIdx));
      const iv = params.difficulty >= 2 ? 0.5 : 1.0;
      for (let i = 0; i < Math.floor(4 / iv); i++) {
        const bt = sb + i * iv;
        if (useL && useR) out.push(this._tap(i % 2 === 0 ? TRAINER_SIDE_L : TRAINER_SIDE_R, bt, mIdx));
        else if (useL) out.push(this._tap(TRAINER_SIDE_L, bt, mIdx));
        else if (useR) out.push(this._tap(TRAINER_SIDE_R, bt, mIdx));
      }
      return out;
    }
    if (pid === 'side_hold_mix') {
      if (useL) out.push(this._hold(TRAINER_SIDE_L, sb, sb + 1.5, mIdx));
      if (useR) out.push(this._hold(TRAINER_SIDE_R, sb + 2.0, sb + 3.5, mIdx));
      let t = 0;
      for (let s = 0; s < total; s += stride) {
        const idx = s < 2 * sub ? (t % lanes.length) : (lanes.length - 1 - (t % lanes.length));
        out.push(this._tap(lanes[idx], sb + s * stepLen, mIdx));
        t++;
      }
      return out;
    }
    if (pid === 'side_sc_ttt') {
      const km = params.keyMode === 6 ? 6 : 4;
      const inA = km === 4 ? 1 : 2;
      const inB = km === 4 ? 2 : 3;
      out.push(this._hold(inA, sb, sb + 1.0, mIdx));
      out.push(this._hold(inB, sb, sb + 1.0, mIdx));
      if (useL) out.push(this._tap(TRAINER_SIDE_L, sb, mIdx));
      if (useR) out.push(this._tap(TRAINER_SIDE_R, sb, mIdx));
      if (useL) out.push(this._tap(TRAINER_SIDE_L, sb + 0.5, mIdx));
      if (useR) out.push(this._tap(TRAINER_SIDE_R, sb + 1.0, mIdx));
      out.push(this._tap(0, sb + 1.25, mIdx));
      out.push(this._tap(km - 1, sb + 1.5, mIdx));
      out.push(this._tap(inA, sb + 1.75, mIdx));
      for (const off of [2.0, 2.5, 3.0, 3.5]) {
        out.push(this._tap(inA, sb + off, mIdx));
        out.push(this._tap(inB, sb + off, mIdx));
      }
      if (useL) out.push(this._tap(TRAINER_SIDE_L, sb + 2.25, mIdx));
      if (useR) out.push(this._tap(TRAINER_SIDE_R, sb + 2.75, mIdx));
      if (useL) out.push(this._tap(TRAINER_SIDE_L, sb + 3.25, mIdx));
      if (useR) out.push(this._tap(TRAINER_SIDE_R, sb + 3.75, mIdx));
      return out;
    }
    if (pid === 'syncopation') {
      const skels = [
        [0, 0.75, 1.5, 2, 2.75, 3.5],
        [0, 0.75, 1, 1.75, 2, 2.5, 3.25, 3.5],
        [0, 0.333, 0.667, 1, 1.5, 2, 2.333, 2.667, 3, 3.5],
      ];
      const sk = skels[mIdx % skels.length];
      const asc = mIdx % 2 === 0;
      sk.forEach((off, i) => {
        const idx = asc ? (i % lanes.length) : (lanes.length - 1 - (i % lanes.length));
        out.push(this._tap(lanes[idx], sb + off, mIdx));
        if (params.difficulty === 3 && (i === 1 || i === 4) && lanes.length >= 2) {
          out.push(this._tap(lanes[(idx + Math.floor(lanes.length / 2)) % lanes.length], sb + off, mIdx));
        }
      });
      return out;
    }
    if (pid === 'custom') {
      const grid = Array.isArray(params.customGridNotes) ? params.customGridNotes : createDefaultPcCustomGrid();
      const km = params.keyMode === 6 ? 6 : 4;
      for (const item of grid) {
        const lane = Number(item.lane);
        const step = clamp(Math.round(Number(item.step) || 0), 0, 15);
        const len = clamp(Math.round(Number(item.len) || 1), 1, 16);
        if (!isSideLane(lane) && (lane < 0 || lane >= km)) continue;
        if (lane === TRAINER_SIDE_L && !useL) continue;
        if (lane === TRAINER_SIDE_R && !useR) continue;
        const bs = sb + step * 0.25;
        if (len > 1) out.push(this._hold(lane, bs, Math.min(sb + 3.75, bs + len * 0.25), mIdx));
        else out.push(this._tap(lane, bs, mIdx));
      }
      return out;
    }
    return this._generatePcMeasure(mIdx, sb, { ...params, patternId: 'single_stairs' });
  }

  _generateMobileMeasure(mIdx, sb, params) {
    const pid = params.patternId;
    const step = params.difficulty === 1 ? 0.5 : 0.25;
    const out = [];
    if (pid === 'm_trill') {
      const pairs = [[1, 5], [2, 6], [0, 4], [2, 5]];
      const [a, b] = pairs[mIdx % pairs.length];
      let t = 0;
      for (let off = 0; off < 4; off += step) {
        out.push(this._tap((t++) % 2 === 0 ? a : b, sb + off, mIdx, { span: 2 }));
      }
      return out;
    }
    if (pid === 'm_grand_stairs') {
      const asc = mIdx % 2 === 0;
      let t = 0;
      for (let off = 0; off < 4; off += step) {
        const l = asc ? (t % 8) : (7 - (t % 8));
        out.push(this._tap(l, sb + off, mIdx, { span: 1 }));
        t++;
      }
      return out;
    }
    if (pid === 'm_sweep_stairs') {
      const seq = [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1];
      let t = 0;
      for (let off = 0; off < 4; off += step) {
        out.push(this._tap(seq[(t + mIdx * 2) % seq.length], sb + off, mIdx, { span: 1 }));
        t++;
      }
      return out;
    }
    if (pid === 'm_wide_chord') {
      const offs = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5];
      offs.forEach((off, i) => {
        if (i % 2 === 0) {
          out.push(this._tap(0, sb + off, mIdx, { span: 2 }));
          out.push(this._tap(6, sb + off, mIdx, { span: 2 }));
        } else {
          out.push(this._tap(2, sb + off, mIdx, { span: 2 }));
          out.push(this._tap(4, sb + off, mIdx, { span: 2 }));
        }
      });
      return out;
    }
    if (pid === 'm_catch_snake') {
      const dir = mIdx % 2 === 0 ? 1 : -1;
      let l = dir > 0 ? 1 : 6;
      for (let i = 0; i < 8; i++) {
        out.push(this._tap(clamp(l, 0, 6), sb + i * 0.5, mIdx, { type: i === 0 ? 'tap' : 'catch', span: 2 }));
        l += dir;
        if (l >= 6) { l = 6; }
        else if (l <= 0) { l = 0; }
      }
      return out;
    }
    if (pid === 'm_catch_weave') {
      for (let i = 0; i < 4; i++) {
        out.push(this._tap(i, sb + i * 0.35, mIdx, { type: i === 0 ? 'tap' : 'catch', span: 1 }));
        out.push(this._tap(7 - i, sb + 1.8 + i * 0.35, mIdx, { type: i === 0 ? 'tap' : 'catch', span: 1 }));
      }
      return out;
    }
    if (pid === 'm_lock_hold') {
      const holdLeft = mIdx % 2 === 0;
      out.push(this._hold(holdLeft ? 1 : 5, sb, sb + 1.75, mIdx, { span: 2 }));
      out.push(this._hold(holdLeft ? 5 : 1, sb + 2.0, sb + 3.75, mIdx, { span: 2 }));
      for (let i = 0; i < 4; i++) {
        out.push(this._tap(holdLeft ? (4 + (i % 3)) : (i % 3), sb + i * 0.5, mIdx, { span: 1 }));
        out.push(this._tap(holdLeft ? (i % 3) : (4 + (i % 3)), sb + 2.0 + i * 0.5, mIdx, { span: 1 }));
      }
      return out;
    }
    if (pid === 'm_hold_catch') {
      out.push(this._hold(0, sb, sb + 1.75, mIdx, { span: 2 }));
      for (let i = 0; i < 4; i++) out.push(this._tap(3 + i, sb + i * 0.45, mIdx, { type: 'catch', span: 1 }));
      out.push(this._hold(6, sb + 2.0, sb + 3.75, mIdx, { span: 2 }));
      for (let i = 0; i < 4; i++) out.push(this._tap(4 - i, sb + 2.0 + i * 0.45, mIdx, { type: 'catch', span: 1 }));
      return out;
    }
    if (pid === 'm_hand_switch') {
      const seq = [1, 3, 5, 6, 4, 2, 0, 2, 4, 6, 5, 3];
      for (let i = 0; i < seq.length; i++) {
        const off = i * (4 / seq.length);
        out.push(this._tap(seq[i], sb + off, mIdx, { span: 1 }));
      }
      return out;
    }
    if (pid === 'm_jack_trill') {
      // 安全双指交替模拟重拍爆发转交互（严守 vibro == 0）
      out.push(this._tap(1, sb + 0.0, mIdx, { span: 2 }));
      out.push(this._tap(5, sb + 0.0, mIdx, { span: 2 }));
      out.push(this._tap(1, sb + 0.5, mIdx, { span: 2 }));
      out.push(this._tap(5, sb + 0.5, mIdx, { span: 2 }));
      [2, 5, 3, 6, 2, 4, 1, 5].forEach((ln, i) => {
        out.push(this._tap(ln, sb + 1.0 + i * 0.25, mIdx, { span: 1 }));
      });
      out.push(this._tap(0, sb + 3.0, mIdx, { type: 'critical', span: 2 }));
      out.push(this._tap(6, sb + 3.0, mIdx, { type: 'critical', span: 2 }));
      out.push(this._tap(3, sb + 3.5, mIdx, { span: 2 }));
      return out;
    }
    if (pid === 'm_crit_sync') {
      const offs = [0, 0.75, 1.5, 2.0, 2.75, 3.5];
      const lns = [0, 5, 2, 6, 1, 4];
      offs.forEach((off, i) => {
        out.push(this._tap(lns[i], sb + off, mIdx, { type: i === 0 || i === 3 ? 'critical' : 'tap', span: 2 }));
      });
      return out;
    }
    // ── 多押爆发（3–4 指）──
    if (pid === 'm_chord_3k') {
      const shapes = [
        [0, 3, 6], [1, 4, 7], [0, 2, 5], [2, 5, 7],
        [1, 3, 6], [0, 4, 7], [2, 4, 6], [1, 5, 7],
      ];
      const chordStep = params.difficulty === 1 ? 1.0 : 0.5;
      let k = 0;
      for (let off = 0; off < 4; off += chordStep) {
        const shape = shapes[(k + mIdx * 2) % shapes.length];
        const isCrit = off === 0 || off === 2;
        shape.forEach((ln) => out.push(this._tap(ln, sb + off, mIdx, { type: isCrit ? 'critical' : 'tap', span: 1 })));
        if (params.difficulty === 3 && off + 0.25 < 4) {
          out.push(this._tap((k % 2 === 0 ? 3 : 4), sb + off + 0.25, mIdx, { span: 1 }));
        }
        k++;
      }
      return out;
    }
    if (pid === 'm_chord_4k') {
      const quads = [
        [0, 2, 5, 7], [1, 3, 4, 6], [0, 3, 4, 7], [1, 2, 5, 6],
      ];
      const tri = [[0, 3, 6], [1, 4, 7]];
      const chordStep = params.difficulty === 1 ? 1.0 : 0.5;
      let k = 0;
      for (let off = 0; off < 4; off += chordStep) {
        const useTri = k % 4 === 3;
        const set = useTri ? tri[(k + mIdx) % tri.length] : quads[(k + mIdx) % quads.length];
        const t = off === 0 || off === 2 ? 'critical' : 'tap';
        set.forEach((ln) => out.push(this._tap(ln, sb + off, mIdx, { type: t, span: 1 })));
        k++;
      }
      return out;
    }
    if (pid === 'm_chord_trill') {
      const leftPairs = [[0, 2], [1, 3], [0, 3], [1, 2]];
      const rightPairs = [[5, 7], [4, 6], [4, 7], [5, 6]];
      const pairStep = params.difficulty === 1 ? 0.5 : 0.25;
      let k = 0;
      for (let off = 0; off < 4; off += pairStep) {
        const pair = k % 2 === 0
          ? leftPairs[(Math.floor(k / 4) + mIdx) % leftPairs.length]
          : rightPairs[(Math.floor(k / 4) + mIdx) % rightPairs.length];
        const tp = off % 1 === 0 ? 'critical' : 'tap';
        pair.forEach((ln) => out.push(this._tap(ln, sb + off, mIdx, { type: tp, span: 1 })));
        k++;
      }
      return out;
    }
    if (pid === 'm_dual_stairs') {
      const even = mIdx % 2 === 0;
      const lSeq = even ? [0, 1, 2, 3, 2, 1, 0, 1] : [0, 1, 2, 3, 0, 1, 2, 3];
      const rSeq = even ? [7, 6, 5, 4, 5, 6, 7, 6] : [4, 5, 6, 7, 4, 5, 6, 7];
      const st = params.difficulty === 1 ? 0.5 : 0.25;
      let k = 0;
      for (let off = 0; off < 4; off += st) {
        const l = lSeq[k % lSeq.length];
        const r = rSeq[k % rSeq.length];
        const tp = k % 4 === 0 ? 'critical' : 'tap';
        out.push(this._tap(l, sb + off, mIdx, { type: tp, span: 1 }));
        out.push(this._tap(r, sb + off, mIdx, { type: tp, span: 1 }));
        k++;
      }
      return out;
    }
    if (pid === 'm_micro_jack_chord') {
      // 可控 16 分二连/三连微纵连接 3/4 押 Critical 爆点
      const jackL = mIdx % 2 === 0 ? 1 : 2;
      const jackR = mIdx % 2 === 0 ? 6 : 5;
      [0, 0.25, 0.5].forEach((off) => out.push(this._tap(jackL, sb + off, mIdx, { span: 1 })));
      [0, 3, 5, 7].forEach((ln) => out.push(this._tap(ln, sb + 1.0, mIdx, { type: 'critical', span: 1 })));
      [1.5, 1.75].forEach((off) => out.push(this._tap(jackR, sb + off, mIdx, { span: 1 })));
      [0, 2, 5, 7].forEach((ln) => out.push(this._tap(ln, sb + 2.0, mIdx, { type: 'critical', span: 1 })));
      [2.5, 2.75, 3.0].forEach((off) => out.push(this._tap(jackL, sb + off, mIdx, { span: 1 })));
      [1, 3, 4, 6].forEach((ln) => out.push(this._tap(ln, sb + 3.5, mIdx, { type: 'critical', span: 1 })));
      return out;
    }
    if (pid === 'm_24th_burst') {
      // 前 2 拍 16 分蓄力 -> 后 2 拍 24 分跨屏爆发接 4 押
      const intro = [0, 4, 2, 6, 1, 5, 3, 7];
      intro.forEach((ln, i) => out.push(this._tap(ln, sb + i * 0.25, mIdx, { span: 1 })));
      const burst = mIdx % 2 === 0
        ? [0, 1, 2, 3, 4, 5, 6, 7, 6, 5, 4, 3]
        : [7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4];
      burst.forEach((ln, i) => out.push(this._tap(ln, sb + 2.0 + i * (1 / 6), mIdx, { type: i === 0 || i === 6 ? 'critical' : 'tap', span: 1 })));
      [0, 2, 5, 7].forEach((ln) => out.push(this._tap(ln, sb + 3.75, mIdx, { type: 'critical', span: 1 })));
      return out;
    }
    // ── 交错魔王（3–5 指）──
    if (pid === 'm_scissor_cross') {
      const a = [0, 1, 2, 3, 4, 5, 6, 7];
      const b = [7, 6, 5, 4, 3, 2, 1, 0];
      const st = params.difficulty === 1 ? 0.5 : 0.25;
      let k = 0;
      for (let off = 0; off < 4; off += st) {
        const la = a[(k + mIdx) % a.length];
        const lb = b[(k + mIdx) % b.length];
        out.push(this._tap(la, sb + off, mIdx, { type: la === lb ? 'critical' : 'tap', span: 1 }));
        if (lb !== la) out.push(this._tap(lb, sb + off, mIdx, { type: 'tap', span: 1 }));
        k++;
      }
      return out;
    }
    if (pid === 'm_cross_excursion') {
      // 一手定拍/短 Hold 锚定，另一手跨中线反手出张打击
      const anchorLeft = mIdx % 2 === 0;
      out.push(this._hold(anchorLeft ? 1 : 6, sb, sb + 1.5, mIdx, { span: 1 }));
      const excA = anchorLeft ? [6, 4, 2, 5, 7, 3, 0, 5] : [1, 3, 5, 2, 0, 4, 7, 2];
      excA.forEach((ln, i) => out.push(this._tap(ln, sb + i * 0.25, mIdx, { type: i === 2 || i === 6 ? 'critical' : 'tap', span: 1 })));
      out.push(this._hold(anchorLeft ? 6 : 1, sb + 2.0, sb + 3.5, mIdx, { span: 1 }));
      const excB = anchorLeft ? [1, 3, 5, 2, 0, 4, 7, 3] : [6, 4, 2, 5, 7, 3, 0, 4];
      excB.forEach((ln, i) => out.push(this._tap(ln, sb + 2.0 + i * 0.25, mIdx, { type: i === 2 || i === 6 ? 'critical' : 'tap', span: 1 })));
      return out;
    }
    if (pid === 'm_dual_hold_trill') {
      // 外侧双 Hold 锁死，中间 2/3/4/5 轨 16 分高速交互与小楼梯
      const outL = mIdx % 2 === 0 ? 0 : 1;
      const outR = mIdx % 2 === 0 ? 7 : 6;
      out.push(this._hold(outL, sb, sb + 3.6, mIdx, { span: 1 }));
      out.push(this._hold(outR, sb, sb + 3.6, mIdx, { span: 1 }));
      const mid = mIdx % 2 === 0 ? [2, 5, 3, 4, 2, 4, 3, 5] : [2, 3, 4, 5, 5, 4, 3, 2];
      for (let i = 0; i < 16; i++) {
        out.push(this._tap(mid[i % mid.length], sb + i * 0.25, mIdx, { type: i % 4 === 0 ? 'critical' : 'tap', span: 1 }));
      }
      return out;
    }
    if (pid === 'm_hold_burst') {
      // 半小节换手：一手长按，另一手单手楼梯 + 局部双押
      out.push(this._hold(0, sb, sb + 1.6, mIdx, { span: 1 }));
      [3, 4, 5, 6].forEach((ln, i) => out.push(this._tap(ln, sb + i * 0.25, mIdx, { span: 1 })));
      [4, 6].forEach((ln) => out.push(this._tap(ln, sb + 1.0, mIdx, { type: 'critical', span: 1 })));
      [3, 5].forEach((ln) => out.push(this._tap(ln, sb + 1.5, mIdx, { span: 1 })));
      out.push(this._hold(7, sb + 2.0, sb + 3.6, mIdx, { span: 1 }));
      [4, 3, 2, 1].forEach((ln, i) => out.push(this._tap(ln, sb + 2.0 + i * 0.25, mIdx, { span: 1 })));
      [1, 3].forEach((ln) => out.push(this._tap(ln, sb + 3.0, mIdx, { type: 'critical', span: 1 })));
      [2, 4].forEach((ln) => out.push(this._tap(ln, sb + 3.5, mIdx, { span: 1 })));
      return out;
    }
    if (pid === 'm_tap_catch_hell') {
      // 点划地狱：Catch 滑链与双指 Tap/双押同步交错下落
      for (let i = 0; i < 4; i++) {
        out.push(this._tap(i, sb + i * 0.25, mIdx, { type: i === 0 ? 'tap' : 'catch', span: 1 }));
      }
      [5, 7].forEach((ln) => out.push(this._tap(ln, sb + 0.0, mIdx, { type: 'critical', span: 1 })));
      out.push(this._tap(6, sb + 0.5, mIdx, { span: 1 }));
      [4, 6].forEach((ln) => out.push(this._tap(ln, sb + 1.0, mIdx, { span: 1 })));
      out.push(this._tap(7, sb + 1.5, mIdx, { span: 1 }));
      for (let i = 0; i < 4; i++) {
        out.push(this._tap(7 - i, sb + 2.0 + i * 0.25, mIdx, { type: i === 0 ? 'tap' : 'catch', span: 1 }));
      }
      [0, 2].forEach((ln) => out.push(this._tap(ln, sb + 2.0, mIdx, { type: 'critical', span: 1 })));
      out.push(this._tap(1, sb + 2.5, mIdx, { span: 1 }));
      [1, 3].forEach((ln) => out.push(this._tap(ln, sb + 3.0, mIdx, { span: 1 })));
      out.push(this._tap(0, sb + 3.5, mIdx, { span: 1 }));
      return out;
    }
    if (pid === 'm_boss_medley') {
      const phase = mIdx % 4;
      if (phase === 0) {
        // 4/5 押重拍轰炸
        [0, 2, 4, 6, 7].forEach((ln) => out.push(this._tap(ln, sb + 0.0, mIdx, { type: 'critical', span: 1 })));
        [1, 3, 5].forEach((ln) => out.push(this._tap(ln, sb + 0.5, mIdx, { span: 1 })));
        [0, 3, 5, 7].forEach((ln) => out.push(this._tap(ln, sb + 1.0, mIdx, { type: 'critical', span: 1 })));
        [1, 2, 4, 6].forEach((ln) => out.push(this._tap(ln, sb + 1.5, mIdx, { span: 1 })));
        [0, 2, 5, 7].forEach((ln) => out.push(this._tap(ln, sb + 2.0, mIdx, { type: 'critical', span: 1 })));
        [0, 1, 3, 5, 6].forEach((ln) => out.push(this._tap(ln, sb + 3.0, mIdx, { type: 'critical', span: 1 })));
        [2, 4, 7].forEach((ln) => out.push(this._tap(ln, sb + 3.5, mIdx, { span: 1 })));
        return out;
      }
      if (phase === 1) return this._generateMobileMeasure(mIdx, sb, { ...params, patternId: 'm_scissor_cross' });
      if (phase === 2) return this._generateMobileMeasure(mIdx, sb, { ...params, patternId: 'm_dual_hold_trill' });
      // 点划地狱 + 24 分尾杀
      const burst = [0, 1, 2, 3, 4, 5, 6, 7, 5, 3, 1, 0];
      for (let i = 0; i < 4; i++) out.push(this._tap(i, sb + i * 0.25, mIdx, { type: i === 0 ? 'tap' : 'catch', span: 1 }));
      [5, 7].forEach((ln) => out.push(this._tap(ln, sb + 0.0, mIdx, { type: 'critical', span: 1 })));
      [4, 6].forEach((ln) => out.push(this._tap(ln, sb + 0.5, mIdx, { span: 1 })));
      burst.forEach((ln, i) => out.push(this._tap(ln, sb + 1.5 + i * (1 / 6), mIdx, { type: i === 0 ? 'critical' : 'tap', span: 1 })));
      [0, 2, 4, 6, 7].forEach((ln) => out.push(this._tap(ln, sb + 3.75, mIdx, { type: 'critical', span: 1 })));
      return out;
    }
    if (pid === 'm_custom') {
      const grid = Array.isArray(params.m8CustomGridNotes) ? params.m8CustomGridNotes : createDefaultM8CustomGrid();
      for (const item of grid) {
        const lane = clamp(Math.round(Number(item.lane) || 0), 0, 7);
        const stepIdx = clamp(Math.round(Number(item.step) || 0), 0, 15);
        const len = clamp(Math.round(Number(item.len) || 1), 1, 16);
        const span = clamp(Math.round(Number(item.span) || 1), 1, Math.min(3, 8 - lane));
        const bs = sb + stepIdx * 0.25;
        if (len > 1 || item.type === 'hold') {
          out.push(this._hold(lane, bs, Math.min(sb + 3.75, bs + Math.max(2, len) * 0.25), mIdx, { span }));
        } else {
          out.push(this._tap(lane, bs, mIdx, { type: item.type || 'tap', span }));
        }
      }
      return out;
    }
    return this._generateMobileMeasure(mIdx, sb, { ...params, patternId: 'm_trill' });
  }

  _overlayCleanSides(notes, mIdx, sb, params) {
    const density = clamp(Number(params.sideDensity) || 0.5, 0, 1);
    if (density <= 0.01) return;
    const useL = params.sideLEnabled !== false;
    const useR = params.sideREnabled !== false;
    if (!useL && !useR) return;
    const holdRatio = clamp(Number(params.sideHoldRatio) || 0.35, 0, 1);
    const interval = density > 0.72 ? 1.0 : density > 0.38 ? 2.0 : 4.0;
    const count = Math.floor(4 / interval);
    for (let i = 0; i < count; i++) {
      if (density < 0.25 && mIdx % 2 === 1) continue;
      const bt = sb + i * interval;
      const lane = (useL && useR) ? ((mIdx + i) % 2 === 0 ? TRAINER_SIDE_L : TRAINER_SIDE_R) : (useL ? TRAINER_SIDE_L : TRAINER_SIDE_R);
      if (holdRatio > 0.2 && ((mIdx + i) % 3 === 0) && bt + 1.0 <= sb + 3.75) {
        notes.push(this._hold(lane, bt, bt + 1.0, mIdx));
      } else {
        notes.push(this._tap(lane, bt, mIdx));
      }
    }
  }

  _applySwing(notes, sb, ratio) {
    const shift = clamp(ratio, 0, 0.5) * 0.16;
    for (const n of notes) {
      const rel = n.beatStart - sb;
      const frac = rel - Math.floor(rel);
      if (Math.abs(frac - 0.5) < 0.06) {
        n.beatStart += shift;
        if (n.type === 'hold' || n.type === 'side_hold') n.beatEnd += shift;
        else n.beatEnd = n.beatStart;
      }
    }
  }

  _applyMirror(notes, laneCount) {
    for (const n of notes) {
      if (n.lane === TRAINER_SIDE_L) n.lane = TRAINER_SIDE_R;
      else if (n.lane === TRAINER_SIDE_R) n.lane = TRAINER_SIDE_L;
      else {
        const sp = Math.max(1, Number(n.span) || 1);
        n.lane = Math.max(0, laneCount - n.lane - sp);
      }
    }
  }
}

// ── 7. DJMAX 三档判定与逐轨弱点诊断（移植 JudgeEngine.gd）──
const JUDGE_WINDOWS = {
  normal: { p100: 41.67, p90: 62.5, p70: 83.33, p50: 104.17, miss: 145 },
  hard: { p100: 20.83, p90: 41.67, p70: 62.5, p50: 83.33, miss: 120 },
  max: { p100: 10.42, p90: 20.83, p70: 41.67, p50: 62.5, miss: 95 },
};

export class TrainerJudgeEngine {
  constructor() {
    this.tier = 'normal';
    this.strictSideBreak = true;
    this.strictLnRelease = false;
    this.reset('pc', 4);
  }

  reset(platform = 'pc', keyMode = 4) {
    this.platform = platform;
    this.keyMode = keyMode;
    this.totalJudged = 0;
    this.pctSum = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.breaks = 0;
    this.max100 = 0;
    this.errorBar = []; // { ms, pct, lane }
    this.laneStats = new Map();
    const lanes = platform === 'mobile'
      ? [0, 1, 2, 3, 4, 5, 6, 7]
      : [...Array.from({ length: keyMode }, (_, i) => i), TRAINER_SIDE_L, TRAINER_SIDE_R];
    for (const l of lanes) {
      this.laneStats.set(l, { lane: l, total: 0, pctSum: 0, breaks: 0, fast: 0, slow: 0, max100: 0, offsets: [] });
    }
  }

  getWindows() { return JUDGE_WINDOWS[this.tier] || JUDGE_WINDOWS.normal; }

  evaluateOffset(diffMs) {
    const abs = Math.abs(diffMs);
    const w = this.getWindows();
    if (abs <= w.p100) return 100;
    if (abs <= w.p90) return 90;
    if (abs <= w.p70) return 70;
    if (abs <= w.p50) return 50;
    if (abs <= w.miss) return 10;
    return -1; // ignore
  }

  recordHit(lane, pct, offsetMs) {
    this.totalJudged++;
    this.pctSum += pct;
    if (pct === 100) this.max100++;
    if (pct <= 0) {
      this.breaks++;
      this.combo = 0;
    } else {
      this.combo++;
      if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    }
    this.errorBar.push({ ms: offsetMs, pct, lane });
    if (this.errorBar.length > 80) this.errorBar.shift();

    const st = this.laneStats.get(lane);
    if (st) {
      st.total++;
      st.pctSum += pct;
      if (pct === 100) st.max100++;
      if (pct <= 0) st.breaks++;
      else {
        st.offsets.push(offsetMs);
        if (st.offsets.length > 200) st.offsets.shift();
        if (offsetMs < -5) st.fast++;
        else if (offsetMs > 5) st.slow++;
      }
    }
    return { pct, offsetMs, lane };
  }

  recordBreak(lane) {
    return this.recordHit(lane, 0, 0);
  }

  getAccuracy() {
    return this.totalJudged ? (this.pctSum / this.totalJudged) : 100;
  }

  getMeanOffsetMs() {
    const all = [];
    for (const st of this.laneStats.values()) all.push(...st.offsets);
    if (!all.length) return 0;
    return all.reduce((a, b) => a + b, 0) / all.length;
  }

  getWeakestLanes(limit = 3) {
    return [...this.laneStats.values()]
      .filter((s) => s.total >= 2)
      .map((s) => {
        const acc = s.pctSum / s.total;
        const mean = s.offsets.length ? s.offsets.reduce((a, b) => a + b, 0) / s.offsets.length : 0;
        const variance = s.offsets.length >= 2
          ? s.offsets.reduce((a, b) => a + (b - mean) ** 2, 0) / s.offsets.length
          : 0;
        return { lane: s.lane, acc, breaks: s.breaks, fast: s.fast, slow: s.slow, meanMs: mean, urMs: Math.sqrt(variance), total: s.total };
      })
      .sort((a, b) => a.acc - b.acc || b.breaks - a.breaks)
      .slice(0, limit);
  }
}

// ── 8. 小松绿踩音采样器（完整头尾原声 + 默认「酱~」+ 每小节一次背景声）──
export const TRAINER_VOICE_PACKS = Object.freeze([
  { id: 'jiang', name: '小松绿·酱~（默认）', file: 'assets/trainer-voices/xsl-jiang.mp3?v=2' },
  { id: 'la', name: '小松绿·嗯~~~', file: 'assets/trainer-voices/xsl-la.mp3?v=2' },
  { id: 'nya', name: '小松绿·nya', file: 'assets/trainer-voices/xsl-nya.mp3?v=2' },
  { id: 'da', name: '小松绿·哒哒哒', file: 'assets/trainer-voices/xsl-da.mp3?v=2' },
  { id: 'wa', name: '小松绿·哇~~', file: 'assets/trainer-voices/xsl-wa.mp3?v=2' },
  { id: 'mix', name: '小松绿·鬼畜混搭', file: null },
  { id: 'off', name: '关闭（普通打击音）', file: null },
]);

const VOICE_SIDE_FILES = Object.freeze({
  sideL: 'assets/trainer-voices/xsl-side-l.mp3?v=2',
  sideR: 'assets/trainer-voices/xsl-side-r.mp3?v=2',
});

// 温和自然区间（-3..+5 半音，0.84x..1.33x）避免尖刺或拉慢失真
const VOICE_SCALE_4B = Object.freeze([
  [-2, 0, 2, 4],
  [-3, -1, 2, 5],
  [-3, 0, 2, 4],
  [-2, 0, 3, 5],
]);
const VOICE_SCALE_6B = Object.freeze([
  [-3, -2, 0, 2, 4, 5],
  [-3, -1, 0, 2, 3, 5],
  [-3, -1, 0, 2, 4, 5],
  [-2, 0, 1, 3, 4, 5],
]);
const VOICE_SCALE_M8 = Object.freeze([-3, -2, -1, 0, 1, 2, 3, 5]);
// 每小节背景声根音偏移（极温和，保持完整原声辨识度）
const VOICE_BG_BAR_OFFSETS = Object.freeze([0, 2, -1, 0]);
const MIX_POOL = Object.freeze(['jiang', 'nya', 'da', 'wa']);

export class TrainerAudio {
  constructor() {
    this.ctx = null;
    this.metronomeEnabled = true;
    this.hitsoundEnabled = true;
    this.metronomeVolume = 0.55;
    this.hitsoundVolume = 0.7;
    this.hitsoundPack = 'forest-crisp';
    this.drumGroove = true;
    this.voicePack = 'jiang';
    this.voiceBgEnabled = true;
    this._synth = new HitsoundSynth(() => this.ctx);
    this._voiceBuffers = new Map();
    this._voiceLoading = new Map();
    this._activeVoices = [];
  }

  ensureContext() {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  async _loadVoiceFile(key, url) {
    if (this._voiceBuffers.has(key)) return this._voiceBuffers.get(key);
    if (this._voiceLoading.has(key)) return this._voiceLoading.get(key);
    if (typeof fetch !== 'function') return null;
    const ctx = this.ensureContext();
    if (!ctx || typeof ctx.decodeAudioData !== 'function') return null;
    const p = (async () => {
      try {
        const res = await fetch(url, { cache: 'default' });
        if (!res.ok) return null;
        const arr = await res.arrayBuffer();
        const buf = await ctx.decodeAudioData(arr.slice(0));
        this._voiceBuffers.set(key, buf);
        return buf;
      } catch {
        return null;
      } finally {
        this._voiceLoading.delete(key);
      }
    })();
    this._voiceLoading.set(key, p);
    return p;
  }

  preloadVoices(packId = this.voicePack) {
    if (!packId || packId === 'off') return Promise.resolve();
    const tasks = [
      this._loadVoiceFile('sideL', VOICE_SIDE_FILES.sideL),
      this._loadVoiceFile('sideR', VOICE_SIDE_FILES.sideR),
    ];
    if (packId === 'mix') {
      for (const id of MIX_POOL) {
        const meta = TRAINER_VOICE_PACKS.find((x) => x.id === id);
        if (meta?.file) tasks.push(this._loadVoiceFile(id, meta.file));
      }
    } else {
      const meta = TRAINER_VOICE_PACKS.find((x) => x.id === packId);
      if (meta?.file) tasks.push(this._loadVoiceFile(packId, meta.file));
    }
    return Promise.all(tasks);
  }

  _playVoiceBuffer(buf, { rate = 1.0, volume = 0.72, lowpassHz = 0, attackSec = 0.004 } = {}) {
    const ctx = this.ensureContext();
    if (!ctx || !buf) return false;
    const now = ctx.currentTime;
    try {
      // 声部限流（上限 8），仅超额时 25ms 平滑淡出偷声，平时完整播完头尾
      while (this._activeVoices.length >= 8) {
        const oldest = this._activeVoices.shift();
        try {
          oldest.g.gain.cancelScheduledValues(now);
          oldest.g.gain.setValueAtTime(Math.max(0.001, oldest.g.gain.value || 0.01), now);
          oldest.g.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
          oldest.src.stop(now + 0.03);
        } catch {}
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.setValueAtTime(clamp(rate, 0.75, 1.45), now);

      const g = ctx.createGain();
      const peakGain = clamp(volume, 0.01, 0.95);
      const fullDur = buf.duration / Math.max(0.5, clamp(rate, 0.75, 1.45));
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(peakGain, now + attackSec);
      const fadeStart = Math.max(attackSec + 0.02, fullDur - 0.018);
      g.gain.setValueAtTime(peakGain, now + fadeStart);
      g.gain.linearRampToValueAtTime(0.001, now + fullDur);

      if (lowpassHz > 0) {
        const flt = ctx.createBiquadFilter();
        flt.type = 'lowpass';
        flt.frequency.setValueAtTime(lowpassHz, now);
        src.connect(flt);
        flt.connect(g);
      } else {
        src.connect(g);
      }
      g.connect(ctx.destination);
      const entry = { src, g };
      this._activeVoices.push(entry);
      src.onended = () => {
        const i = this._activeVoices.indexOf(entry);
        if (i >= 0) this._activeVoices.splice(i, 1);
      };
      src.start(now);
      src.stop(now + fullDur + 0.02);
      return true;
    } catch {
      return false;
    }
  }

  _semitoneForLane(lane, keyMode = 4, measureIdx = 0) {
    const bar = ((Number(measureIdx) || 0) % 4 + 4) % 4;
    if (keyMode >= 8) {
      const idx = clamp(Number(lane) || 0, 0, 7);
      return VOICE_SCALE_M8[idx];
    }
    if (keyMode === 6) {
      const row = VOICE_SCALE_6B[bar];
      return row[clamp(Number(lane) || 0, 0, 5)];
    }
    const row = VOICE_SCALE_4B[bar];
    return row[clamp(Number(lane) || 0, 0, 3)];
  }

  playVoicePreview(packId = this.voicePack) {
    if (!packId || packId === 'off') return;
    this.preloadVoices(packId).then(() => {
      const key = packId === 'mix' ? 'jiang' : packId;
      const buf = this._voiceBuffers.get(key) || this._voiceBuffers.get('jiang');
      if (buf) this._playVoiceBuffer(buf, { rate: 1.0, volume: Math.min(0.75, this.hitsoundVolume * 0.9) });
    });
  }

  playBeat(beatInMeasure, isSubBeat = false, measureIdx = 0) {
    if (!this.metronomeEnabled || this.metronomeVolume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const vol = this.metronomeVolume;
    // 背景小松绿原声：每个小节仅在第 1 拍完整播放一次，绝不每拍刷屏
    if (!isSubBeat && this.voiceBgEnabled && this.voicePack !== 'off' && beatInMeasure === 0) {
      const bgKey = this.voicePack === 'mix'
        ? MIX_POOL[((Number(measureIdx) || 0) % MIX_POOL.length + MIX_POOL.length) % MIX_POOL.length]
        : this.voicePack;
      const bgBuf = this._voiceBuffers.get(bgKey) || this._voiceBuffers.get('jiang');
      if (bgBuf) {
        const bar = ((Number(measureIdx) || 0) % 4 + 4) % 4;
        const barOff = VOICE_BG_BAR_OFFSETS[bar];
        this._playVoiceBuffer(bgBuf, {
          rate: Math.pow(2, barOff / 12),
          volume: 0.42 * vol,
          lowpassHz: 6000,
          attackSec: 0.006,
        });
      }
    }
    try {
      if (isSubBeat) {
        if (!this.drumGroove) return;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(1480, now);
        g.gain.setValueAtTime(0.05 * vol, now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.025);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(now); osc.stop(now + 0.03);
        return;
      }
      const isDown = beatInMeasure === 0;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isDown ? 185 : 980, now);
      osc.frequency.exponentialRampToValueAtTime(isDown ? 52 : 520, now + (isDown ? 0.09 : 0.03));
      g.gain.setValueAtTime((isDown ? 0.22 : 0.08) * vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + (isDown ? 0.11 : 0.04));
      osc.connect(g); g.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.12);
    } catch {}
  }

  playHit(isSide = false, isCatch = false, isCritical = false, lane = 0, keyMode = 4, measureIdx = 0) {
    if (!this.hitsoundEnabled || this.hitsoundVolume <= 0.001) return;
    const ctx = this.ensureContext();
    if (!ctx) return;

    if (this.voicePack && this.voicePack !== 'off') {
      let played = false;
      if (isSide) {
        const sideKey = lane === TRAINER_SIDE_R ? 'sideR' : 'sideL';
        const sBuf = this._voiceBuffers.get(sideKey);
        if (sBuf) {
          played = this._playVoiceBuffer(sBuf, {
            rate: 1.0,
            volume: Math.min(0.85, this.hitsoundVolume * 0.92),
          });
        }
      } else {
        const chosenId = this.voicePack === 'mix'
          ? MIX_POOL[Math.abs((Number(lane) || 0) + (Number(measureIdx) || 0)) % MIX_POOL.length]
          : this.voicePack;
        const buf = this._voiceBuffers.get(chosenId) || this._voiceBuffers.get('jiang');
        if (buf) {
          const st = this._semitoneForLane(lane, keyMode, measureIdx);
          const rate = Math.pow(2, st / 12);
          played = this._playVoiceBuffer(buf, {
            rate,
            volume: Math.min(0.85, this.hitsoundVolume * (isCritical ? 0.94 : 0.80)),
          });
        }
      }
      if (played) {
        // 叠加极轻瞬态打击底音，保持高 BPM 踩音颗粒感
        const clickVol = this.hitsoundVolume * 0.22;
        if (isCritical) this._synth.playCritical(this.hitsoundPack, isSide, clickVol);
        else if (isCatch) this._synth.playCatch(this.hitsoundPack, clickVol);
        else this._synth.playTap(this.hitsoundPack, isSide, clickVol);
        return;
      }
    }

    if (isCritical) this._synth.playCritical(this.hitsoundPack, isSide, this.hitsoundVolume);
    else if (isCatch) this._synth.playCatch(this.hitsoundPack, this.hitsoundVolume);
    else this._synth.playTap(this.hitsoundPack, isSide, this.hitsoundVolume);
  }

  playRampUp() {
    const ctx = this.ensureContext();
    if (!ctx || this.metronomeVolume <= 0.001) return;
    const now = ctx.currentTime;
    [659.25, 987.77].forEach((f, idx) => {
      try {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'triangle';
        const t0 = now + idx * 0.09;
        osc.frequency.setValueAtTime(f, t0);
        g.gain.setValueAtTime(0.14 * Math.max(0.4, this.metronomeVolume), t0);
        g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.16);
        osc.connect(g); g.connect(ctx.destination);
        osc.start(t0); osc.stop(t0 + 0.17);
      } catch {}
    });
  }
}

// ── 9. 本地历史记录存储 ──
export function loadTrainerHistory() {
  try {
    const raw = localStorage.getItem(TRAINER_HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function appendTrainerHistory(entry) {
  try {
    const list = loadTrainerHistory();
    list.push({ ...entry, ts: Date.now() });
    const trimmed = list.slice(-60);
    localStorage.setItem(TRAINER_HISTORY_KEY, JSON.stringify(trimmed));
    return trimmed;
  } catch {
    return [];
  }
}

// ── 10. 三合一训练循环控制器（移植 DrillController.gd）──
export class PatternTrainerSession {
  constructor({ onEvent = null } = {}) {
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};
    this.clock = new TrainerTimingClock();
    this.generator = new TrainerPatternGenerator();
    this.judge = new TrainerJudgeEngine();
    this.audio = new TrainerAudio();

    this.drillMode = 'endless'; // 'endless' | 'auto_ramp' | 'measure_drill'
    this.rampStartBpm = 110;
    this.rampMaxBpm = 185;
    this.rampStepBpm = 5;
    this.rampWindowMeasures = 4;
    this.rampTargetAcc = 97;
    this.rampMaxBreaks = 0;
    this.drillTargetMeasures = 16;

    this.params = {
      platform: 'pc',
      keyMode: 4,
      patternId: 'single_stairs',
      bpm: 125,
      subdivision: 4,
      difficulty: 2,
      sideEnabled: true,
      sideLEnabled: true,
      sideREnabled: true,
      sideDensity: 0.5,
      sideHoldRatio: 0.35,
      mirror: false,
      shuffleEvery4Measures: false,
      swingRatio: 0,
      enabledMainLanes: [true, true, true, true],
      customGridNotes: createDefaultPcCustomGrid(),
      m8CustomGridNotes: createDefaultM8CustomGrid(),
      audioOffsetMs: 0,
    };

    this.activeNotes = [];
    this.pressedLanes = new Set();
    this.currentBpm = 125;
    this.peakBpm = 125;
    this._generatedMeasures = 0;
    this._lastMetroHalfBeat = -9999;
    this._lastEvalMeasure = -1;
    this._lastRampMeasure = -100;
    this._windowJudgedStart = 0;
    this._windowPctStart = 0;
    this._windowBreaksStart = 0;
    this._finished = false;
  }

  start() {
    this.activeNotes = [];
    this.pressedLanes.clear();
    this.generator.reset();
    this.judge.reset(this.params.platform, this.params.keyMode);
    this.audio.ensureContext();
    this.audio.preloadVoices();
    this._generatedMeasures = 0;
    this._lastEvalMeasure = -1;
    this._lastRampMeasure = -1;
    this._windowJudgedStart = 0;
    this._windowPctStart = 0;
    this._windowBreaksStart = 0;
    this._finished = false;
    this.currentBpm = this.drillMode === 'auto_ramp' ? this.rampStartBpm : this.params.bpm;
    this.peakBpm = this.currentBpm;
    this.clock.start(this.currentBpm, 4, this.params.audioOffsetMs || 0);
    this._lastMetroHalfBeat = -9;
    this._ensureBuffered();
    this.onEvent('state', { running: true, paused: false, bpm: this.currentBpm });
  }

  stop(saveMeaningful = true) {
    if (this.clock.isRunning() && saveMeaningful && this.judge.totalJudged >= 16 && !this._finished) {
      this._recordSummary(Math.max(1, this._lastEvalMeasure + 1));
    }
    this.clock.stop();
    this.activeNotes = [];
    this.pressedLanes.clear();
    this.onEvent('state', { running: false, paused: false, bpm: this.currentBpm });
  }

  togglePause() {
    if (!this.clock.isRunning()) { this.start(); return; }
    this.clock.setPaused(!this.clock.isPaused());
    this.onEvent('state', { running: true, paused: this.clock.isPaused(), bpm: this.currentBpm });
  }

  adjustLiveBpm(delta) {
    const next = clamp(this.currentBpm + delta, 50, 280);
    if (Math.abs(next - this.currentBpm) < 0.01) return;
    const old = this.currentBpm;
    this.currentBpm = next;
    this.peakBpm = Math.max(this.peakBpm, next);
    this.params.bpm = next;
    if (this.clock.isRunning()) {
      this.clock.scheduleBpmChange(this._generatedMeasures * BEATS_PER_MEASURE, next);
    }
    this.onEvent('bpm', { oldBpm: old, newBpm: next });
  }

  _ensureBuffered() {
    const nowBeat = this.clock.msToBeat(this.clock.getCachedTimeMs());
    const needUntil = Math.floor(nowBeat / BEATS_PER_MEASURE) + 4;
    while (this._generatedMeasures <= needUntil) {
      if (this.drillMode === 'measure_drill' && this._generatedMeasures >= this.drillTargetMeasures) break;
      const mIdx = this._generatedMeasures;
      const notes = this.generator.generateMeasure(mIdx, mIdx * BEATS_PER_MEASURE, this.params);
      this.clock.resolveNoteTimes(notes);
      this.activeNotes.push(...notes);
      this._generatedMeasures++;
    }
  }

  tick(nowPerfMs = performance.now()) {
    if (!this.clock.isRunning()) return;
    const tMs = this.clock.tick(nowPerfMs);
    if (this.clock.isPaused()) return;

    const nowBeat = this.clock.msToBeat(tMs);
    // 律动节拍器
    const halfBeat = Math.floor(nowBeat * 2);
    if (halfBeat > this._lastMetroHalfBeat) {
      this._lastMetroHalfBeat = halfBeat;
      const isSub = (halfBeat % 2 + 2) % 2 === 1;
      const beatNum = Math.floor(halfBeat / 2);
      const beatInM = (beatNum % BEATS_PER_MEASURE + BEATS_PER_MEASURE) % BEATS_PER_MEASURE;
      const mIdx = Math.max(0, Math.floor(beatNum / BEATS_PER_MEASURE));
      this.audio.playBeat(beatInM, isSub, mIdx);
    }

    // 漏判 & 长条完成判定（DJMAX 宽松尾判：按住至尾端即满分）
    const missMs = this.judge.getWindows().miss;
    for (const n of this.activeNotes) {
      if (n.isJudged) continue;
      if (n.state === 'pending' && tMs - n.timeStartMs > missMs) {
        n.state = 'missed';
        n.releaseMs = n.timeStartMs;
        n.isJudged = true;
        n.judgePct = 0;
        if (!isSideLane(n.lane) || this.judge.strictSideBreak) {
          const ev = this.judge.recordBreak(n.lane);
          this.onEvent('judge', ev);
        } else {
          this.judge.recordHit(n.lane, 1, 0);
          this.onEvent('judge', { pct: 1, offsetMs: 0, lane: n.lane });
        }
      } else if (n.state === 'holding') {
        if (tMs >= n.timeEndMs) {
          n.state = 'hit';
          n.isJudged = true;
        }
      }
    }

    // 清理过时音符
    if (this.activeNotes.length > 260) {
      this.activeNotes = this.activeNotes.filter((n) => !n.isJudged || tMs - n.timeEndMs < 2400);
    }

    // 小节推进检测
    const completedMeasure = Math.floor(nowBeat / BEATS_PER_MEASURE) - 1;
    if (completedMeasure > this._lastEvalMeasure) {
      this._lastEvalMeasure = completedMeasure;
      this.onEvent('measure', {
        current: Math.max(0, completedMeasure + 1),
        target: this.drillMode === 'measure_drill' ? this.drillTargetMeasures : 0,
      });

      if (this.drillMode === 'auto_ramp' && completedMeasure >= 0 && (completedMeasure + 1) % this.rampWindowMeasures === 0 && completedMeasure !== this._lastRampMeasure) {
        this._lastRampMeasure = completedMeasure;
        const winJudged = this.judge.totalJudged - this._windowJudgedStart;
        const winAcc = winJudged > 0 ? (this.judge.pctSum - this._windowPctStart) / winJudged : 100;
        const winBrk = this.judge.breaks - this._windowBreaksStart;
        this._windowJudgedStart = this.judge.totalJudged;
        this._windowPctStart = this.judge.pctSum;
        this._windowBreaksStart = this.judge.breaks;
        if (winJudged >= 4 && winAcc >= this.rampTargetAcc && winBrk <= this.rampMaxBreaks && this.currentBpm < this.rampMaxBpm) {
          const old = this.currentBpm;
          this.currentBpm = Math.min(this.rampMaxBpm, this.currentBpm + this.rampStepBpm);
          this.peakBpm = Math.max(this.peakBpm, this.currentBpm);
          this.clock.scheduleBpmChange(this._generatedMeasures * BEATS_PER_MEASURE, this.currentBpm);
          this.audio.playRampUp();
          this.onEvent('ramp', { oldBpm: old, newBpm: this.currentBpm, winAcc });
        }
      }

      if (this.drillMode === 'measure_drill' && completedMeasure + 1 >= this.drillTargetMeasures && !this._finished) {
        this._finished = true;
        const summary = this._recordSummary(this.drillTargetMeasures);
        this.clock.stop();
        this.onEvent('finish', summary);
        return;
      }
    }

    this._ensureBuffered();
  }

  handleLanePress(lane) {
    this.pressedLanes.add(lane);
    if (!this.clock.isRunning() || this.clock.isPaused()) return;
    const tMs = this.clock.getCachedTimeMs();
    const missMs = this.judge.getWindows().miss;
    let best = null;
    let bestAbs = Infinity;
    for (const n of this.activeNotes) {
      if (n.isJudged || n.state !== 'pending') continue;
      if (n.lane !== lane && !(this.params.platform === 'mobile' && lane >= n.lane && lane < n.lane + (n.span || 1))) continue;
      const abs = Math.abs(tMs - n.timeStartMs);
      if (abs <= missMs && abs < bestAbs) {
        bestAbs = abs;
        best = n;
      }
    }
    if (!best) return;
    const diffMs = tMs - best.timeStartMs;
    const pct = this.judge.evaluateOffset(diffMs);
    if (pct < 0) return;

    best.hitOffsetMs = diffMs;
    best.judgePct = pct;
    const isHold = best.type === 'hold' || best.type === 'side_hold';
    if (isHold) {
      best.state = 'holding';
    } else {
      best.state = 'hit';
      best.isJudged = true;
    }
    this.audio.playHit(
      isSideLane(best.lane),
      best.type === 'catch',
      best.type === 'critical',
      best.lane,
      this.params.platform === 'mobile' ? 8 : this.params.keyMode,
      best.measureIndex || 0
    );
    const ev = this.judge.recordHit(best.lane, pct, diffMs);
    this.onEvent('judge', ev);
  }

  handleLaneSlide(lane) {
    if (!this.clock.isRunning() || this.clock.isPaused() || this.params.platform !== 'mobile') return;
    const tMs = this.clock.getCachedTimeMs();
    for (const n of this.activeNotes) {
      if (n.isJudged || n.state !== 'pending' || n.type !== 'catch') continue;
      if (lane < n.lane || lane >= n.lane + (n.span || 1)) continue;
      if (Math.abs(tMs - n.timeStartMs) <= 85) {
        n.state = 'hit';
        n.isJudged = true;
        n.judgePct = 100;
        this.audio.playHit(false, true, false, n.lane, 8, n.measureIndex || 0);
        const ev = this.judge.recordHit(n.lane, 100, 0);
        this.onEvent('judge', ev);
      }
    }
  }

  handleLaneRelease(lane) {
    this.pressedLanes.delete(lane);
    if (!this.clock.isRunning() || this.clock.isPaused()) return;
    const tMs = this.clock.getCachedTimeMs();
    for (const n of this.activeNotes) {
      if (n.isJudged || n.state !== 'holding') continue;
      if (n.lane !== lane && !(this.params.platform === 'mobile' && lane >= n.lane && lane < n.lane + (n.span || 1))) continue;
      // 提前松手判定（与主游戏一致：尾判宽容至尾端前 140ms）
      if (n.timeEndMs - tMs > 140) {
        n.state = 'released_early';
        n.releaseMs = Math.max(n.timeStartMs, Math.min(n.timeEndMs, tMs));
        n.isJudged = true;
        n.judgePct = 0;
        const ev = this.judge.recordBreak(n.lane);
        this.onEvent('judge', ev);
      } else {
        n.state = 'hit';
        n.isJudged = true;
      }
    }
  }

  _recordSummary(measures) {
    const acc = Math.round(this.judge.getAccuracy() * 100) / 100;
    const grade = acc >= 99 ? 'S+' : acc >= 96 ? 'S' : acc >= 92 ? 'A' : acc >= 86 ? 'B' : 'C';
    const summary = {
      platform: this.params.platform,
      keyMode: this.params.platform === 'mobile' ? 'M8' : `${this.params.keyMode}B`,
      patternId: this.params.patternId,
      drillMode: this.drillMode,
      measures,
      bpm: Math.round(this.peakBpm * 10) / 10,
      accuracy: acc,
      grade,
      totalJudged: this.judge.totalJudged,
      max100: this.judge.max100,
      breaks: this.judge.breaks,
      maxCombo: this.judge.maxCombo,
      meanOffsetMs: Math.round(this.judge.getMeanOffsetMs() * 10) / 10,
      weakestLanes: this.judge.getWeakestLanes(3),
    };
    appendTrainerHistory({
      patternId: summary.patternId,
      keyMode: summary.keyMode,
      bpm: summary.bpm,
      accuracy: summary.accuracy,
      grade: summary.grade,
    });
    return summary;
  }
}
