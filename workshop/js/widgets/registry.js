/**
 * 小松绿个人日常主页 · 五大套系 21 组件完整元数据注册表与按需加载器
 * 严格对齐设计方案 §5.1 与原生 importmap 裸路径规范。
 */

/**
 * 构造同时支持元组解构 [w, h] 与对象属性 { w, h } 的不可变栅格尺寸对象。
 * @param {number} w
 * @param {number} h
 */
function makeSpan(w, h) {
  const tuple = [w, h];
  Object.defineProperties(tuple, {
    w: { value: w, enumerable: false },
    h: { value: h, enumerable: false },
    key: { value: `${w}x${h}`, enumerable: false },
  });
  return Object.freeze(tuple);
}

/**
 * 五大用户可见组件套系定义（供组件抽屉分组展示）。
 */
export const WIDGET_SUITES = Object.freeze([
  Object.freeze({
    id: 'efficiency',
    name: '效率核心',
    label: '效率核心',
    icon: '⌘',
    description: '极速搜索、全局命令与常用书签工作台',
  }),
  Object.freeze({
    id: 'time-life',
    name: '时间与生活',
    label: '时间与生活',
    icon: '☀',
    description: '多风格时钟、实时天气、农历节气与纪念日',
  }),
  Object.freeze({
    id: 'focus-journal',
    name: '专注与手账',
    label: '专注与手账',
    icon: '✎',
    description: '今日主焦待办、灵感便签、番茄钟与自然白噪音',
  }),
  Object.freeze({
    id: 'ecosystem',
    name: '小松绿生态',
    label: '小松绿生态',
    icon: '🌿',
    description: '黑胶电台、直播状态、自动周表、边缘 Dock 与艺术画框',
  }),
  Object.freeze({
    id: 'utility-fun',
    name: '进阶实用与趣味',
    label: '进阶实用与趣味',
    icon: '✦',
    description: '静谧桌宠与好运签、安全速算、快捷翻译与订阅流',
  }),
]);

/**
 * 全量 21 个组件元数据（精确匹配方案 §5.1 注册表与 supportedSpans）。
 */
export const WIDGET_REGISTRY = Object.freeze({
  // ── 套系一：效率核心 ──────────────────────────────────────────
  'smart-search': Object.freeze({
    id: 'smart-search',
    type: 'smart-search',
    suite: 'efficiency',
    name: '聚合智搜',
    title: '聚合智搜',
    icon: '🔍',
    description: '多引擎切换、!bangs 站内直达、智能标签页策略与搜索历史',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: true,
    addable: true,
    stackable: false,
    singleton: true,
    defaultSpan: makeSpan(10, 2),
    supportedSpans: Object.freeze([
      makeSpan(6, 2),
      makeSpan(8, 2),
      makeSpan(10, 2),
      makeSpan(11, 2),
      makeSpan(12, 2),
    ]),
    defaultViewPrefs: Object.freeze({
      autoFocus: false,
      showHistory: true,
      openMode: 'smart',
    }),
  }),

  'command-palette': Object.freeze({
    id: 'command-palette',
    type: 'command-palette',
    suite: 'efficiency',
    name: '全局命令面板',
    title: '全局命令面板',
    icon: '⌘',
    description: 'Ctrl+K / / 秒搜书签、457 首曲库拼音首字母、子站与桌面指令',
    kind: 'overlay',
    surface: 'chrome',
    defaultOnScreen: false,
    addable: false,
    stackable: false,
    singleton: true,
    hotkey: 'Ctrl+K',
    defaultSpan: null,
    supportedSpans: Object.freeze([]),
    defaultViewPrefs: Object.freeze({}),
  }),

  bookmarks: Object.freeze({
    id: 'bookmarks',
    type: 'bookmarks',
    suite: 'efficiency',
    name: '书签墙与文件夹',
    title: '书签墙与文件夹',
    icon: '🔖',
    description: '15 枚内置矢量品牌图标、单层书签夹与 bookmarks.html 导入',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: true,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(8, 4),
    supportedSpans: Object.freeze([
      makeSpan(6, 3),
      makeSpan(6, 4),
      makeSpan(7, 4),
      makeSpan(8, 3),
      makeSpan(8, 4),
      makeSpan(9, 4),
      makeSpan(10, 5),
      makeSpan(11, 5),
      makeSpan(12, 4),
    ]),
    defaultViewPrefs: Object.freeze({
      iconSize: 'md',
      tryOriginFavicon: false,
    }),
  }),

  // ── 套系二：时间与生活 ────────────────────────────────────────
  clock: Object.freeze({
    id: 'clock',
    type: 'clock',
    suite: 'time-life',
    name: '多风格时钟',
    title: '多风格时钟',
    icon: '🕒',
    description: '等宽数字时钟、公农历与精准 24 节气、时段问候及单击纯享赏图',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: true,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(8, 3),
    supportedSpans: Object.freeze([
      makeSpan(4, 2),
      makeSpan(6, 2),
      makeSpan(6, 3),
      makeSpan(7, 3),
      makeSpan(8, 3),
      makeSpan(10, 3),
    ]),
    defaultViewPrefs: Object.freeze({
      style: 'minimal',
      showSeconds: false,
      showGreeting: true,
      showInlineMit: true,
    }),
  }),

  weather: Object.freeze({
    id: 'weather',
    type: 'weather',
    suite: 'time-life',
    name: '实时天气',
    title: '实时天气',
    icon: '🌤',
    description: '自动 IP 城市定位 + 60 城离线字典 + Open-Meteo 实时天气并联动光影',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: true,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(4, 4),
    supportedSpans: Object.freeze([
      makeSpan(4, 2),
      makeSpan(4, 4),
      makeSpan(5, 3),
      makeSpan(6, 2),
      makeSpan(6, 3),
      makeSpan(6, 4),
      makeSpan(7, 2),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  calendar: Object.freeze({
    id: 'calendar',
    type: 'calendar',
    suite: 'time-life',
    name: '农历与节气月历',
    title: '农历与节气月历',
    icon: '📅',
    description: '周/月视图切换、24 节气与传统节日、标记倒数日及联动置顶周表',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(6, 6),
    supportedSpans: Object.freeze([
      makeSpan(5, 5),
      makeSpan(6, 5),
      makeSpan(6, 6),
      makeSpan(7, 6),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  countdown: Object.freeze({
    id: 'countdown',
    type: 'countdown',
    suite: 'time-life',
    name: '倒数日与纪念日',
    title: '倒数日与纪念日',
    icon: '⏳',
    description: '自定义倒数日管理，内置下一节气、周末与小松绿首播纪念日',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: true,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(4, 4),
    supportedSpans: Object.freeze([
      makeSpan(4, 2),
      makeSpan(4, 4),
      makeSpan(5, 3),
      makeSpan(6, 2),
      makeSpan(6, 4),
    ]),
    defaultViewPrefs: Object.freeze({
      showBuiltins: true,
    }),
  }),

  // ── 套系三：专注与手账 ────────────────────────────────────────
  todo: Object.freeze({
    id: 'todo',
    type: 'todo',
    suite: 'focus-journal',
    name: '极简待办与主焦',
    title: '极简待办与主焦',
    icon: '☑',
    description: '今日主焦 (MIT) 跨天智能流转与清爽待办清单',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: true,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(6, 5),
    supportedSpans: Object.freeze([
      makeSpan(4, 4),
      makeSpan(5, 4),
      makeSpan(6, 4),
      makeSpan(6, 5),
      makeSpan(6, 6),
      makeSpan(8, 5),
    ]),
    defaultViewPrefs: Object.freeze({
      compactMitOnly: false,
    }),
  }),

  memo: Object.freeze({
    id: 'memo',
    type: 'memo',
    suite: 'focus-journal',
    name: 'Markdown 便签',
    title: 'Markdown 便签',
    icon: '📝',
    description: '纯文本编辑与零 XSS 安全 Markdown 预览，支持任务项回写',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(6, 4),
    supportedSpans: Object.freeze([
      makeSpan(5, 4),
      makeSpan(6, 4),
      makeSpan(8, 4),
      makeSpan(10, 4),
      makeSpan(11, 5),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  pomodoro: Object.freeze({
    id: 'pomodoro',
    type: 'pomodoro',
    suite: 'focus-journal',
    name: '番茄专注计时',
    title: '番茄专注计时',
    icon: '🍅',
    description: '后台零漂移时间戳番茄钟，绑定今日主焦并联动自然白噪音',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: true,
    defaultSpan: makeSpan(6, 3),
    supportedSpans: Object.freeze([
      makeSpan(4, 2),
      makeSpan(4, 3),
      makeSpan(5, 3),
      makeSpan(6, 3),
      makeSpan(6, 4),
    ]),
    defaultViewPrefs: Object.freeze({
      focusMinutes: 25,
      breakMinutes: 5,
      linkAmbient: false,
    }),
  }),

  'ambient-mixer': Object.freeze({
    id: 'ambient-mixer',
    type: 'ambient-mixer',
    suite: 'focus-journal',
    name: '自然白噪音混音',
    title: '自然白噪音混音',
    icon: '🌧',
    description: '纯 Web Audio 程序化 4 轨自然声景，默认静音并支持播歌自动闪避',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: true,
    defaultSpan: makeSpan(4, 3),
    supportedSpans: Object.freeze([
      makeSpan(4, 3),
      makeSpan(5, 3),
      makeSpan(5, 5),
      makeSpan(6, 3),
    ]),
    defaultViewPrefs: Object.freeze({
      autoDuck: true,
    }),
  }),

  // ── 套系四：小松绿生态 ────────────────────────────────────────
  'mini-radio': Object.freeze({
    id: 'mini-radio',
    type: 'mini-radio',
    suite: 'ecosystem',
    name: '轻量黑胶电台',
    title: '轻量黑胶电台',
    icon: '💿',
    description: '456 首直播切片音频直连、4 大情绪频道、今日一曲与收藏歌单导入',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: true,
    addable: true,
    stackable: true,
    singleton: true,
    defaultSpan: makeSpan(8, 4),
    supportedSpans: Object.freeze([
      makeSpan(5, 2),
      makeSpan(5, 3),
      makeSpan(6, 3),
      makeSpan(6, 5),
      makeSpan(7, 3),
      makeSpan(7, 4),
      makeSpan(8, 4),
      makeSpan(12, 3),
    ]),
    defaultViewPrefs: Object.freeze({
      showQueue: false,
    }),
  }),

  'live-status': Object.freeze({
    id: 'live-status',
    type: 'live-status',
    suite: 'ecosystem',
    name: '直播状态指示',
    title: '直播状态指示',
    icon: '📡',
    description: '多标签锁去重轮询小松绿 B 站开播状态，开播即亮暖色呼吸点',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(5, 3),
    supportedSpans: Object.freeze([
      makeSpan(4, 2),
      makeSpan(5, 2),
      makeSpan(5, 3),
      makeSpan(5, 5),
      makeSpan(6, 4),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  'weekly-schedule': Object.freeze({
    id: 'weekly-schedule',
    type: 'weekly-schedule',
    suite: 'ecosystem',
    name: '自动本周周表',
    title: '自动本周周表',
    icon: '🗓',
    description: '自动同步置顶周表图（指纹穿透缓存），点击开启高清 1080p 灯箱',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(6, 6),
    supportedSpans: Object.freeze([
      makeSpan(5, 3),
      makeSpan(5, 5),
      makeSpan(6, 4),
      makeSpan(6, 6),
      makeSpan(7, 6),
      makeSpan(8, 5),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  'site-dock': Object.freeze({
    id: 'site-dock',
    type: 'site-dock',
    suite: 'ecosystem',
    name: '完整子站边缘 Dock',
    title: '完整子站边缘 Dock',
    icon: '🧭',
    description: '独立视口底/左侧停靠栏，直达歌单、按钮墙、烂梗库、24点、标本馆与投喂计算器',
    kind: 'dock',
    surface: 'chrome',
    defaultOnScreen: true,
    addable: false,
    stackable: false,
    singleton: true,
    defaultSpan: null,
    supportedSpans: Object.freeze([]),
    defaultViewPrefs: Object.freeze({}),
  }),

  'art-frame': Object.freeze({
    id: 'art-frame',
    type: 'art-frame',
    suite: 'ecosystem',
    name: '标本馆 · 二创轮播画框',
    title: '标本馆 · 二创轮播画框',
    icon: '🖼',
    description: '同步 B 站「小松绿的标本馆」精选二创与 18 张官方绿图，支持热度排序、自动轮播与高清灯箱',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: true,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(7, 5),
    supportedSpans: Object.freeze([
      makeSpan(4, 6),
      makeSpan(5, 7),
      makeSpan(6, 4),
      makeSpan(6, 6),
      makeSpan(6, 8),
      makeSpan(7, 5),
      makeSpan(7, 6),
      makeSpan(7, 12),
      makeSpan(8, 12),
    ]),
    defaultViewPrefs: Object.freeze({
      source: 'specimen',
      sort: 'featured',
      autoPlay: true,
      intervalSec: 8,
      fitMode: 'smart',
    }),
  }),

  // ── 套系五：进阶实用与趣味 ────────────────────────────────────
  companion: Object.freeze({
    id: 'companion',
    type: 'companion',
    suite: 'utility-fun',
    name: '静谧桌宠与好运签',
    title: '静谧桌宠与好运签',
    icon: '🌱',
    description: '纯事件驱动园艺少女陪伴，单击抽取今日好运歌签并直连电台播放',
    kind: 'grid',
    surface: 'chrome',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(4, 3),
    supportedSpans: Object.freeze([
      makeSpan(3, 3),
      makeSpan(4, 3),
      makeSpan(4, 4),
      makeSpan(5, 3),
      makeSpan(5, 5),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  calculator: Object.freeze({
    id: 'calculator',
    type: 'calculator',
    suite: 'utility-fun',
    name: '轻量速算器',
    title: '轻量速算器',
    icon: '🧮',
    description: '零 eval 本地安全表达式求值器与历史结果一键复制',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(4, 4),
    supportedSpans: Object.freeze([
      makeSpan(4, 4),
      makeSpan(4, 5),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  'quick-translate': Object.freeze({
    id: 'quick-translate',
    type: 'quick-translate',
    suite: 'utility-fun',
    name: '快捷翻译启动卡',
    title: '快捷翻译启动卡',
    icon: '🌐',
    description: '零密钥国内直达必应、有道、DeepL 与 Google 翻译',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(6, 3),
    supportedSpans: Object.freeze([
      makeSpan(5, 2),
      makeSpan(6, 3),
    ]),
    defaultViewPrefs: Object.freeze({
      engine: 'bing',
    }),
  }),

  'feed-reader': Object.freeze({
    id: 'feed-reader',
    type: 'feed-reader',
    suite: 'utility-fun',
    name: '订阅动态卡',
    title: '订阅动态卡',
    icon: '📰',
    description: '轻量 CORS 友好 RSS / Atom / JSON 订阅流阅读器',
    kind: 'grid',
    surface: 'content',
    defaultOnScreen: false,
    addable: true,
    stackable: true,
    singleton: false,
    defaultSpan: makeSpan(6, 4),
    supportedSpans: Object.freeze([
      makeSpan(6, 4),
      makeSpan(8, 5),
    ]),
    defaultViewPrefs: Object.freeze({}),
  }),

  // ── 元容器 ───────────────────────────────────────────────────
  'smart-stack': Object.freeze({
    id: 'smart-stack',
    type: 'smart-stack',
    suite: 'meta',
    name: '智能叠放容器',
    title: '智能叠放容器',
    icon: '⧉',
    description: '将 2–4 张兼容尺寸组件原地叠放轮换，拆至单张自动解包',
    kind: 'container',
    surface: 'chrome',
    defaultOnScreen: true,
    addable: false,
    stackable: false,
    singleton: false,
    defaultSpan: makeSpan(4, 4),
    supportedSpans: Object.freeze([]),
    defaultViewPrefs: Object.freeze({
      activeIndex: 0,
    }),
  }),
});

export const ALL_WIDGET_TYPES = Object.freeze(Object.keys(WIDGET_REGISTRY));

/**
 * 根据组件类型查询元数据。
 * @param {string} type
 */
export function getWidgetMeta(type) {
  if (typeof type !== 'string') return null;
  return Object.prototype.hasOwnProperty.call(WIDGET_REGISTRY, type)
    ? WIDGET_REGISTRY[type]
    : null;
}

/**
 * 返回指定套系下的所有组件元数据列表。
 * @param {string} suiteId
 */
export function getWidgetsBySuite(suiteId) {
  return ALL_WIDGET_TYPES
    .map((t) => WIDGET_REGISTRY[t])
    .filter((m) => m.suite === suiteId);
}

const moduleCache = new Map();

/**
 * 经原生 importmap 按需动态加载组件模块。
 * @param {string} type
 * @returns {Promise<object>}
 */
export function loadWidgetModule(type) {
  const meta = getWidgetMeta(type);
  if (!meta) {
    return Promise.reject(new Error(`Unknown widget type: ${String(type)}`));
  }
  if (moduleCache.has(type)) {
    return moduleCache.get(type);
  }

  let specifier;
  if (type === 'command-palette') {
    specifier = '#ui/command-palette';
  } else if (type === 'smart-stack') {
    specifier = '#grid/smart-stack';
  } else {
    specifier = '#widgets/' + type;
  }

  const pending = import(specifier).catch((err) => {
    moduleCache.delete(type);
    throw err;
  });
  moduleCache.set(type, pending);
  return pending;
}
