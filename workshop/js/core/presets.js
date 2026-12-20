/**
 * workshop/js/core/presets.js
 * Canonical single 24x12 default layout ("晴空浮岛 · Clear Sky Floating Islands"),
 * 3 locked Official Wallpapers, 2 scenic 16:9 wallpapers, explicit 18-entry Art Gallery
 * manifest (matching actual disk assets incl. wallpaper-17.png & landscape wallpaper-15.jpg),
 * China-accessible Day-1 seed data, and 60+ offline Chinese cities dictionary.
 */

import { getShanghaiDateKey } from '#core/lunar-solar';

export const DEFAULT_LAYOUT_ID = 'clear-sky';
export const DEFAULT_LAYOUT_VERSION = 4;

export const DEFAULT_APPEARANCE = Object.freeze({
  glassBlur: 18,
  cardOpacity: 0.62,
  cardRadius: 24,
  gridGap: 16,
  lightIntensity: 0.72,
  wallpaperDim: 0.08,
  adaptiveSeedFromWallpaper: false,
  dockPosition: 'bottom',
  dockAutoHide: false,
});

export const DEFAULT_WALLPAPER = Object.freeze({
  source: 'preset',
  id: 'wp-2',
  fitMode: 'ambient-bleed',
  focalAlign: 'right',
  coverPos: 'center 18%',
});

export const DEFAULT_LIGHTING = Object.freeze({
  timeMode: 'auto',
  weatherCoupling: true,
  particlesEnabled: true,
  interactiveFx: true,
  motionPaused: false,
});

/**
 * Locked 3 official homepage wallpapers (preserving current workshop favorites with exact dimensions).
 */
export const OFFICIAL_WALLPAPERS = Object.freeze([
  Object.freeze({
    id: 'wp-1',
    legacyId: 1,
    file: 'assets/wallpapers/wallpaper-01.jpg',
    title: '小松绿 · 园艺晨光',
    width: 960,
    height: 1280,
    ratio: 0.75,
    orientation: 'portrait',
    defaultCoverPos: 'center 18%',
  }),
  Object.freeze({
    id: 'wp-2',
    legacyId: 2,
    file: 'assets/wallpapers/wallpaper-02.jpg',
    title: '小松绿 · 晴空微风',
    width: 1137,
    height: 1200,
    ratio: 0.95,
    orientation: 'square',
    defaultCoverPos: 'center 18%',
  }),
  Object.freeze({
    id: 'wp-3',
    legacyId: 3,
    file: 'assets/wallpapers/wallpaper-16.jpg',
    title: '小松绿 · 树荫与飞鸟',
    width: 1408,
    height: 3104,
    ratio: 0.45,
    orientation: 'tall',
    defaultCoverPos: 'center 22%',
  }),
]);

/**
 * 2 native 16:9 widescreen Botanical Conservatory wallpapers (Nano Banana custom artworks).
 */
export const SCENIC_WALLPAPERS = Object.freeze([
  Object.freeze({
    id: 'wp-19',
    file: 'assets/wallpapers/wallpaper-19.webp',
    title: '林间玻璃花房 · 晨光',
    width: 1920,
    height: 1080,
    ratio: 16 / 9,
    orientation: 'landscape',
    defaultFitMode: 'cover',
    defaultCoverPos: 'center center',
  }),
  Object.freeze({
    id: 'wp-20',
    file: 'assets/wallpapers/wallpaper-20.webp',
    title: '雪松暖炉窗景 · 冬夜',
    width: 1920,
    height: 1080,
    ratio: 16 / 9,
    orientation: 'landscape',
    defaultFitMode: 'cover',
    defaultCoverPos: 'center center',
  }),
]);

/**
 * Explicit 18-entry manifest matching exact files in `workshop/assets/wallpapers/`.
 * Note: wallpaper-17.png is PNG (1080x1620), wallpaper-15.jpg is native 16:9 landscape (2769x1513).
 */
export const ALL_ART_WALLPAPERS = Object.freeze([
  Object.freeze({ id: 'art-01', file: 'assets/wallpapers/wallpaper-01.jpg', title: '园艺晨光', width: 960, height: 1280, orientation: 'portrait' }),
  Object.freeze({ id: 'art-02', file: 'assets/wallpapers/wallpaper-02.jpg', title: '晴空微风', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-03', file: 'assets/wallpapers/wallpaper-03.jpg', title: '林间小憩', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-04', file: 'assets/wallpapers/wallpaper-04.jpg', title: '花房午后', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-05', file: 'assets/wallpapers/wallpaper-05.jpg', title: '微雨初霁', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-06', file: 'assets/wallpapers/wallpaper-06.jpg', title: '暖阳草坪', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-07', file: 'assets/wallpapers/wallpaper-07.jpg', title: '清风拂袖', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-08', file: 'assets/wallpapers/wallpaper-08.jpg', title: '向阳而生', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-09', file: 'assets/wallpapers/wallpaper-09.jpg', title: '苔藓茶歇', width: 1280, height: 1352, orientation: 'square' }),
  Object.freeze({ id: 'art-10', file: 'assets/wallpapers/wallpaper-10.jpg', title: '林隙光斑', width: 1137, height: 1200, orientation: 'square' }),
  Object.freeze({ id: 'art-11', file: 'assets/wallpapers/wallpaper-11.jpg', title: '青翠长廊', width: 1024, height: 1536, orientation: 'portrait' }),
  Object.freeze({ id: 'art-12', file: 'assets/wallpapers/wallpaper-12.jpg', title: '春日手记', width: 1248, height: 1556, orientation: 'portrait' }),
  Object.freeze({ id: 'art-13', file: 'assets/wallpapers/wallpaper-13.jpg', title: '森野采风', width: 1181, height: 1623, orientation: 'portrait' }),
  Object.freeze({ id: 'art-14', file: 'assets/wallpapers/wallpaper-14.jpg', title: '松风回响', width: 1599, height: 1917, orientation: 'portrait' }),
  Object.freeze({ id: 'art-15', file: 'assets/wallpapers/wallpaper-15.jpg', title: '远山画卷', width: 2769, height: 1513, orientation: 'landscape' }),
  Object.freeze({ id: 'art-16', file: 'assets/wallpapers/wallpaper-16.jpg', title: '树荫与飞鸟', width: 1408, height: 3104, orientation: 'portrait' }),
  Object.freeze({ id: 'art-17', file: 'assets/wallpapers/wallpaper-17.png', title: '静谧绿影', width: 1080, height: 1620, orientation: 'portrait' }),
  Object.freeze({ id: 'art-18', file: 'assets/wallpapers/wallpaper-18.jpg', title: '暮色花园', width: 1024, height: 1536, orientation: 'portrait' }),
]);

export const ALL_PRESET_WALLPAPERS = Object.freeze([
  ...OFFICIAL_WALLPAPERS,
  ...SCENIC_WALLPAPERS,
  ...ALL_ART_WALLPAPERS,
]);

const PRESET_WP_MAP = new Map(ALL_PRESET_WALLPAPERS.map((wp) => [wp.id, wp]));

/**
 * Look up any built-in wallpaper across Official (3), Scenic 16:9 (2), and Art Gallery (18).
 */
export function findPresetWallpaperById(id) {
  if (typeof id !== 'string') return null;
  return PRESET_WP_MAP.get(id) || null;
}

/**
 * Single canonical 24x12 default layout ("晴空浮岛 · Clear Sky Floating Islands"):
 * 5 lightweight islands occupying 79/288 cells (72.6% open breathing wallpaper;
 * cols 13..24, row 1, row 7 horizontal sky river, and rows 11..12 are 100% pristine).
 */
export const PRESETS = Object.freeze({
  [DEFAULT_LAYOUT_ID]: Object.freeze({
    id: DEFAULT_LAYOUT_ID,
    name: '晴空浮岛',
    enName: 'Clear Sky',
    description: '轻盈呼吸的左岸浮岛构图：无框时钟、清透天气胶囊、悬浮智搜、无框书签群与 5x3 黑胶电台，右侧与天际完整留白赏景',
    widgets: [
      {
        id: 'w-clock',
        type: 'clock',
        x: 2, y: 2, w: 6, h: 3,
        viewPrefs: { style: 'hero', showSeconds: false, showGreeting: true, showInlineMit: true },
      },
      {
        id: 'w-weather',
        type: 'weather',
        x: 8, y: 3, w: 4, h: 2,
        viewPrefs: {},
      },
      {
        id: 'w-search',
        type: 'smart-search',
        x: 2, y: 5, w: 10, h: 2,
        viewPrefs: { autoFocus: false, showHistory: true, openMode: 'smart' },
      },
      {
        id: 'w-bm',
        type: 'bookmarks',
        x: 2, y: 8, w: 6, h: 3,
        viewPrefs: { iconSize: 'md', tryOriginFavicon: false, frameless: true },
      },
      {
        id: 'w-radio',
        type: 'mini-radio',
        x: 8, y: 8, w: 5, h: 3,
        viewPrefs: { showQueue: false },
      },
    ],
  }),
});

/**
 * 8 Day-1 China-accessible curated bookmarks with built-in inline SVG brand icons.
 */
export const DEFAULT_SEED_BOOKMARKS = Object.freeze([
  Object.freeze({ id: 'bm-xsl', title: '小松绿歌单', url: 'https://viridis.love/', iconKey: 'viridis', color: '#8a9a4e' }),
  Object.freeze({ id: 'bm-bili', title: '哔哩哔哩', url: 'https://www.bilibili.com/', iconKey: 'bilibili', color: '#00aeec' }),
  Object.freeze({ id: 'bm-bing', title: '必应搜索', url: 'https://cn.bing.com/', iconKey: 'bing', color: '#008373' }),
  Object.freeze({ id: 'bm-music', title: '网易云音乐', url: 'https://music.163.com/', iconKey: 'music', color: '#d43c33' }),
  Object.freeze({ id: 'bm-zhihu', title: '知乎', url: 'https://www.zhihu.com/', iconKey: 'zhihu', color: '#0066ff' }),
  Object.freeze({ id: 'bm-github', title: 'GitHub', url: 'https://github.com/', iconKey: 'github', color: '#24292e' }),
  Object.freeze({ id: 'bm-weibo', title: '微博', url: 'https://weibo.com/', iconKey: 'weibo', color: '#e6162d' }),
  Object.freeze({ id: 'bm-specimen', title: '标本馆', url: 'https://viridis.website/', iconKey: 'viridis', color: '#687933' }),
]);

/**
 * Day-1 countdowns (dynamic solar term & weekend + optional Xiaosonglu debut anniversary 08-07).
 */
export const DEFAULT_SEED_COUNTDOWNS = Object.freeze([
  Object.freeze({ id: 'cd-solar-term', title: '下一节气', kind: 'next-solar-term', builtin: true, enabled: true }),
  Object.freeze({ id: 'cd-weekend', title: '周末休息', kind: 'next-weekend', builtin: true, enabled: true }),
  Object.freeze({ id: 'cd-debut', title: '小松绿首播纪念日', kind: 'annual', month: 8, day: 7, date: '08-07', builtin: true, enabled: true }),
]);

/**
 * Day-1 lightweight onboarding todos (easily dismissible).
 */
export const DEFAULT_SEED_TODOS = Object.freeze({
  mit: Object.freeze({ text: '', done: false, date: '' }),
  items: Object.freeze([
    Object.freeze({ id: 'todo-seed-1', text: '单击时钟进入纯享赏图 🍃', done: false }),
    Object.freeze({ id: 'todo-seed-2', text: '按 Ctrl+K 试试秒搜 457 首歌 ✨', done: false }),
  ]),
});

/**
 * 62 major Chinese cities offline dictionary (0-RTT coordinate resolution for Auto IP & manual switcher).
 */
export const BUILTIN_CN_CITIES = Object.freeze([
  // 直辖市 & 港澳台 & 省会/首府 (34)
  { name: '北京', admin1: '北京', lat: 39.9042, lon: 116.4074, aliases: ['beijing', 'peking'] },
  { name: '上海', admin1: '上海', lat: 31.2304, lon: 121.4737, aliases: ['shanghai', 'pootung', 'pudong'] },
  { name: '天津', admin1: '天津', lat: 39.0842, lon: 117.2009, aliases: ['tianjin'] },
  { name: '重庆', admin1: '重庆', lat: 29.5630, lon: 106.5516, aliases: ['chongqing'] },
  { name: '广州', admin1: '广东', lat: 23.1291, lon: 113.2644, aliases: ['guangzhou', 'canton'] },
  { name: '深圳', admin1: '广东', lat: 22.5431, lon: 114.0579, aliases: ['shenzhen'] },
  { name: '杭州', admin1: '浙江', lat: 30.2741, lon: 120.1551, aliases: ['hangzhou'] },
  { name: '南京', admin1: '江苏', lat: 32.0603, lon: 118.7969, aliases: ['nanjing'] },
  { name: '成都', admin1: '四川', lat: 30.5728, lon: 104.0668, aliases: ['chengdu'] },
  { name: '武汉', admin1: '湖北', lat: 30.5928, lon: 114.3055, aliases: ['wuhan'] },
  { name: '西安', admin1: '陕西', lat: 34.3416, lon: 108.9398, aliases: ['xian', "xi'an"] },
  { name: '长沙', admin1: '湖南', lat: 28.2282, lon: 112.9388, aliases: ['changsha'] },
  { name: '郑州', admin1: '河南', lat: 34.7466, lon: 113.6253, aliases: ['zhengzhou'] },
  { name: '济南', admin1: '山东', lat: 36.6512, lon: 117.1201, aliases: ['jinan'] },
  { name: '合肥', admin1: '安徽', lat: 31.8206, lon: 117.2272, aliases: ['hefei'] },
  { name: '福州', admin1: '福建', lat: 26.0745, lon: 119.2965, aliases: ['fuzhou'] },
  { name: '南昌', admin1: '江西', lat: 28.6829, lon: 115.8582, aliases: ['nanchang'] },
  { name: '昆明', admin1: '云南', lat: 25.0389, lon: 102.7183, aliases: ['kunming'] },
  { name: '贵阳', admin1: '贵州', lat: 26.6470, lon: 106.6302, aliases: ['guiyang'] },
  { name: '南宁', admin1: '广西', lat: 22.8170, lon: 108.3665, aliases: ['nanning'] },
  { name: '海口', admin1: '海南', lat: 20.0440, lon: 110.1999, aliases: ['haikou'] },
  { name: '沈阳', admin1: '辽宁', lat: 41.8057, lon: 123.4315, aliases: ['shenyang'] },
  { name: '长春', admin1: '吉林', lat: 43.8171, lon: 125.3235, aliases: ['changchun'] },
  { name: '哈尔滨', admin1: '黑龙江', lat: 45.8038, lon: 126.5350, aliases: ['harbin'] },
  { name: '石家庄', admin1: '河北', lat: 38.0428, lon: 114.5149, aliases: ['shijiazhuang'] },
  { name: '太原', admin1: '山西', lat: 37.8706, lon: 112.5489, aliases: ['taiyuan'] },
  { name: '呼和浩特', admin1: '内蒙古', lat: 40.8426, lon: 111.7492, aliases: ['hohhot'] },
  { name: '兰州', admin1: '甘肃', lat: 36.0611, lon: 103.8343, aliases: ['lanzhou'] },
  { name: '西宁', admin1: '青海', lat: 36.6171, lon: 101.7782, aliases: ['xining'] },
  { name: '银川', admin1: '宁夏', lat: 38.4872, lon: 106.2309, aliases: ['yinchuan'] },
  { name: '乌鲁木齐', admin1: '新疆', lat: 43.8256, lon: 87.6168, aliases: ['urumqi'] },
  { name: '拉萨', admin1: '西藏', lat: 29.6500, lon: 91.1000, aliases: ['lhasa'] },
  { name: '香港', admin1: '香港', lat: 22.3193, lon: 114.1694, aliases: ['hong kong', 'hongkong'] },
  { name: '澳门', admin1: '澳门', lat: 22.1987, lon: 113.5439, aliases: ['macau', 'macao'] },
  { name: '台北', admin1: '台湾', lat: 25.0330, lon: 121.5654, aliases: ['taipei'] },

  // 高频热门地级市 / 经济与旅游城市 (27)
  { name: '苏州', admin1: '江苏', lat: 31.2989, lon: 120.5853, aliases: ['suzhou'] },
  { name: '无锡', admin1: '江苏', lat: 31.4912, lon: 120.3119, aliases: ['wuxi'] },
  { name: '常州', admin1: '江苏', lat: 31.8107, lon: 119.9741, aliases: ['changzhou'] },
  { name: '南通', admin1: '江苏', lat: 31.9802, lon: 120.8943, aliases: ['nantong'] },
  { name: '徐州', admin1: '江苏', lat: 34.2058, lon: 117.2841, aliases: ['xuzhou'] },
  { name: '扬州', admin1: '江苏', lat: 32.3942, lon: 119.4129, aliases: ['yangzhou'] },
  { name: '宁波', admin1: '浙江', lat: 29.8683, lon: 121.5440, aliases: ['ningbo'] },
  { name: '温州', admin1: '浙江', lat: 27.9938, lon: 120.6994, aliases: ['wenzhou'] },
  { name: '嘉兴', admin1: '浙江', lat: 30.7468, lon: 120.7555, aliases: ['jiaxing'] },
  { name: '绍兴', admin1: '浙江', lat: 30.0303, lon: 120.5802, aliases: ['shaoxing'] },
  { name: '金华', admin1: '浙江', lat: 29.0791, lon: 119.6474, aliases: ['jinhua'] },
  { name: '台州', admin1: '浙江', lat: 28.6564, lon: 121.4208, aliases: ['taizhou'] },
  { name: '青岛', admin1: '山东', lat: 36.0671, lon: 120.3826, aliases: ['qingdao'] },
  { name: '烟台', admin1: '山东', lat: 37.4638, lon: 121.4479, aliases: ['yantai'] },
  { name: '威海', admin1: '山东', lat: 37.5131, lon: 122.1204, aliases: ['weihai'] },
  { name: '大连', admin1: '辽宁', lat: 38.9140, lon: 121.6147, aliases: ['dalian'] },
  { name: '厦门', admin1: '福建', lat: 24.4798, lon: 118.0894, aliases: ['xiamen', 'amoy'] },
  { name: '泉州', admin1: '福建', lat: 24.8741, lon: 118.6757, aliases: ['quanzhou'] },
  { name: '佛山', admin1: '广东', lat: 23.0215, lon: 113.1214, aliases: ['foshan'] },
  { name: '东莞', admin1: '广东', lat: 23.0207, lon: 113.7518, aliases: ['dongguan'] },
  { name: '珠海', admin1: '广东', lat: 22.2710, lon: 113.5767, aliases: ['zhuhai'] },
  { name: '惠州', admin1: '广东', lat: 23.1118, lon: 114.4162, aliases: ['huizhou'] },
  { name: '中山', admin1: '广东', lat: 22.5176, lon: 113.3928, aliases: ['zhongshan'] },
  { name: '洛阳', admin1: '河南', lat: 34.6197, lon: 112.4540, aliases: ['luoyang'] },
  { name: '三亚', admin1: '海南', lat: 18.2528, lon: 109.5119, aliases: ['sanya'] },
  { name: '桂林', admin1: '广西', lat: 25.2736, lon: 110.2900, aliases: ['guilin'] },
  { name: '高雄', admin1: '台湾', lat: 22.6273, lon: 120.3014, aliases: ['kaohsiung'] },
]);

/**
 * Strip administrative suffixes and look up a city in BUILTIN_CN_CITIES (0 RTT).
 */
export function findBuiltinCity(rawName) {
  if (typeof rawName !== 'string') return null;
  const cleaned = rawName
    .trim()
    .replace(/(特别行政区|自治区|自治州|地区|盟|市|省)$/u, '')
    .trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();

  for (const city of BUILTIN_CN_CITIES) {
    if (city.name === cleaned) {
      return { name: city.name, admin1: city.admin1, lat: city.lat, lon: city.lon };
    }
    if (city.aliases && city.aliases.includes(lower)) {
      return { name: city.name, admin1: city.admin1, lat: city.lat, lon: city.lon };
    }
  }
  return null;
}

function deepClone(obj) {
  if (typeof structuredClone === 'function') return structuredClone(obj);
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Create a clean Schema v2 initial state with separated `layout` and `userData`.
 */
export function createDefaultState(presetId = DEFAULT_LAYOUT_ID, tabId = '') {
  const preset = PRESETS[presetId] || PRESETS[DEFAULT_LAYOUT_ID];
  const today = getShanghaiDateKey();
  return {
    schemaVersion: 2,
    rev: 1,
    updatedAt: Date.now(),
    writerTabId: tabId,
    appearance: { ...DEFAULT_APPEARANCE },
    wallpaper: { ...DEFAULT_WALLPAPER },
    lighting: { ...DEFAULT_LIGHTING },
    layout: {
      activePreset: preset.id,
      layoutVersion: DEFAULT_LAYOUT_VERSION,
      widgets: deepClone(preset.widgets),
    },
    userData: {
      searchEngine: 'bing',
      searchHistory: [],
      bookmarks: deepClone(DEFAULT_SEED_BOOKMARKS),
      todos: {
        mit: { text: '', done: false, date: today },
        items: deepClone(DEFAULT_SEED_TODOS.items),
      },
      memo: { content: '', previewMode: false },
      countdowns: deepClone(DEFAULT_SEED_COUNTDOWNS),
      weatherCity: { mode: 'auto', name: '', lat: null, lon: null },
      radio: { mood: 'healing', volume: 0.75, favArchiveName: '', playMode: 'shuffle', likedIds: [] },
      artFrame: { mode: 'daily', pinnedId: null },
      feeds: [],
    },
  };
}
