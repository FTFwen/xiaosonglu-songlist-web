/**
 * workshop/js/core/lunar-solar.js
 * 21st-century ShouXing C21 + DELTA accurate 24 Solar Terms & Chinese Lunar Calendar,
 * strictly anchored to `Asia/Shanghai` (UTC+8).
 */

export const SOLAR_TERM_NAMES = Object.freeze([
  '小寒', '大寒', '立春', '雨水', '惊蛰', '春分',
  '清明', '谷雨', '立夏', '小满', '芒种', '夏至',
  '小暑', '大暑', '立秋', '处暑', '白露', '秋分',
  '寒露', '霜降', '立冬', '小雪', '大雪', '冬至',
]);

// 21st-century (2000-2099) ShouXing C21 constants (Beijing Time, UTC+8)
const C21 = [
  5.4055, 20.12, 3.87, 18.73, 5.63, 20.646,
  4.81, 20.1, 5.52, 21.04, 5.678, 21.37,
  7.108, 22.83, 7.5, 23.13, 7.646, 23.042,
  8.318, 23.438, 7.438, 22.36, 7.18, 21.94,
];

// Ephemeris-verified 21st-century exception deltas ("year-termIndex": deltaDays)
const DELTA = Object.freeze({
  '2002-14': 1,
  '2014-4': -1,
  '2019-0': -1,
  '2021-23': -1,
  '2026-3': -1,
  '2045-12': -1,
  '2047-4': -1,
  '2051-5': 1,
  '2084-10': -1,
  '2089-19': 1,
  '2089-20': 1,
  '2097-8': -1,
});

const SOLAR_FESTIVALS = Object.freeze({
  '1-1': '元旦',
  '2-14': '情人节',
  '3-8': '妇女节',
  '3-12': '植树节',
  '4-1': '愚人节',
  '5-1': '劳动节',
  '5-4': '青年节',
  '6-1': '儿童节',
  '7-1': '建党节',
  '8-1': '建军节',
  '9-10': '教师节',
  '10-1': '国庆节',
  '10-24': '程序员节',
  '12-25': '圣诞节',
});

const LUNAR_FESTIVALS = Object.freeze({
  '1-1': '春节',
  '1-15': '元宵节',
  '2-2': '龙头节',
  '5-5': '端午节',
  '7-7': '七夕节',
  '7-15': '中元节',
  '8-15': '中秋节',
  '9-9': '重阳节',
  '12-8': '腊八节',
  '12-23': '小年',
});

const LUNAR_MONTH_NAMES = Object.freeze([
  '', '正月', '二月', '三月', '四月', '五月', '六月',
  '七月', '八月', '九月', '十月', '冬月', '腊月',
]);

const LUNAR_MONTH_MAP = Object.freeze({
  '正': 1, '一': 1, '1': 1,
  '二': 2, '2': 2,
  '三': 3, '3': 3,
  '四': 4, '4': 4,
  '五': 5, '5': 5,
  '六': 6, '6': 6,
  '七': 7, '7': 7,
  '八': 8, '8': 8,
  '九': 9, '9': 9,
  '十': 10, '10': 10,
  '十一': 11, '冬': 11, '11': 11,
  '十二': 12, '腊': 12, '12': 12,
});

const LUNAR_DAY_NAMES = Object.freeze([
  '', '初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十',
]);

const BRANCH_ZODIAC = Object.freeze({
  '子': '鼠', '丑': '牛', '寅': '虎', '卯': '兔', '辰': '龙', '巳': '蛇',
  '午': '马', '未': '羊', '申': '猴', '酉': '鸡', '戌': '狗', '亥': '猪',
});

let shanghaiPartsFmt = null;
let chineseCalFmt = null;

function getShanghaiFormatter() {
  if (!shanghaiPartsFmt) {
    shanghaiPartsFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    });
  }
  return shanghaiPartsFmt;
}

function getChineseFormatter() {
  if (!chineseCalFmt) {
    chineseCalFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }
  return chineseCalFmt;
}

const WEEKDAY_INDEX = Object.freeze({
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
});

function toValidDate(date) {
  if (date instanceof Date) return Number.isNaN(date.getTime()) ? new Date() : date;
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    // Interpret YYYY-MM-DD as Shanghai noon so it never shifts across UTC midnight
    return new Date(`${date}T12:00:00+08:00`);
  }
  if (date != null) {
    const parsed = new Date(date);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Extract `{ year, month (1..12), day (1..31), weekday (0=Sun..6=Sat), dateKey }`
 * anchored to `Asia/Shanghai`.
 */
export function getShanghaiParts(date = new Date()) {
  const d = toValidDate(date);
  try {
    const parts = getShanghaiFormatter().formatToParts(d);
    let year = 0;
    let month = 0;
    let day = 0;
    let weekday = 0;
    for (const p of parts) {
      if (p.type === 'year') year = parseInt(p.value, 10);
      else if (p.type === 'month') month = parseInt(p.value, 10);
      else if (p.type === 'day') day = parseInt(p.value, 10);
      else if (p.type === 'weekday') weekday = WEEKDAY_INDEX[p.value] ?? d.getDay();
    }
    return { year, month, day, weekday, dateKey: `${year}-${pad2(month)}-${pad2(day)}` };
  } catch (_) {
    // Fallback using explicit UTC+8 arithmetic
    const shifted = new Date(d.getTime() + 8 * 3600_000);
    const year = shifted.getUTCFullYear();
    const month = shifted.getUTCMonth() + 1;
    const day = shifted.getUTCDate();
    return { year, month, day, weekday: shifted.getUTCDay(), dateKey: `${year}-${pad2(month)}-${pad2(day)}` };
  }
}

/**
 * Return `YYYY-MM-DD` anchored to `Asia/Shanghai`.
 */
export function getShanghaiDateKey(date = new Date()) {
  return getShanghaiParts(date).dateKey;
}

/**
 * Compute exact Beijing Time day-of-month for term index `idx` (0=小寒 .. 23=冬至) in `year`.
 */
function calcSolarTermDay(year, idx) {
  if (year >= 2000 && year <= 2099) {
    const y = year % 100;
    const leap = idx < 4 ? Math.floor((y - 1) / 4) : Math.floor(y / 4);
    let day = Math.floor(y * 0.2422 + C21[idx]) - leap;
    const delta = DELTA[`${year}-${idx}`];
    if (delta) day += delta;
    return day;
  }
  // Fallback for out-of-century years using tropical year mean offset from 2000
  const y = year - 2000;
  const leap = idx < 4 ? Math.floor((y - 1) / 4) : Math.floor(y / 4);
  return Math.floor(y * 0.2422 + C21[idx]) - leap;
}

/**
 * Return `{ [dayNumber]: termName }` for a given Gregorian `year` and 0-indexed `month0` (0..11).
 */
export function getMonthSolarTerms(year, month0) {
  const m = Number(month0);
  if (!Number.isInteger(m) || m < 0 || m > 11) return {};
  const idx1 = m * 2;
  const idx2 = m * 2 + 1;
  const d1 = calcSolarTermDay(year, idx1);
  const d2 = calcSolarTermDay(year, idx2);
  return {
    [d1]: SOLAR_TERM_NAMES[idx1],
    [d2]: SOLAR_TERM_NAMES[idx2],
  };
}

/**
 * Return the solar term name if `date` (in Asia/Shanghai) falls on a solar term, else `''`.
 */
export function getSolarTermForDate(date = new Date()) {
  const { year, month, day } = getShanghaiParts(date);
  const terms = getMonthSolarTerms(year, month - 1);
  return terms[day] || '';
}

function utcDayNumber(year, month, day) {
  return Math.floor(Date.UTC(year, month - 1, day) / 86400_000);
}

/**
 * Return the upcoming solar term `{ name, dateKey, year, month, day, daysUntil }`.
 * By default returns the strictly next solar term (`daysUntil >= 1`); pass `{ includeToday: true }`
 * to include today if today is a solar term (`daysUntil === 0`).
 */
export function getNextSolarTerm(date = new Date(), { includeToday = false } = {}) {
  const { year, month, day } = getShanghaiParts(date);
  const todayNum = utcDayNumber(year, month, day);

  for (let yr = year; yr <= year + 1; yr++) {
    const startIdx = yr === year ? Math.max(0, (month - 1) * 2) : 0;
    for (let idx = startIdx; idx < 24; idx++) {
      const m = Math.floor(idx / 2) + 1;
      const d = calcSolarTermDay(yr, idx);
      const termNum = utcDayNumber(yr, m, d);
      const diff = termNum - todayNum;
      if (includeToday ? diff >= 0 : diff > 0) {
        return {
          name: SOLAR_TERM_NAMES[idx],
          dateKey: `${yr}-${pad2(m)}-${pad2(d)}`,
          year: yr,
          month: m,
          day: d,
          daysUntil: diff,
        };
      }
    }
  }
  return null;
}

function parseChineseParts(dateObj) {
  const parts = getChineseFormatter().formatToParts(dateObj);
  let rawMonth = '';
  let lunarDay = 0;
  let ganzhiYear = '';
  for (const p of parts) {
    if (p.type === 'month') rawMonth = String(p.value || '').trim();
    else if (p.type === 'day') lunarDay = parseInt(p.value, 10) || 0;
    else if (p.type === 'yearName') ganzhiYear = String(p.value || '').trim();
  }
  let isLeapMonth = false;
  let cleanMonth = rawMonth;
  if (cleanMonth.startsWith('闰')) {
    isLeapMonth = true;
    cleanMonth = cleanMonth.slice(1);
  }
  if (/bis$/i.test(cleanMonth)) {
    isLeapMonth = true;
    cleanMonth = cleanMonth.replace(/bis$/i, '');
  }
  cleanMonth = cleanMonth.replace(/月$/, '');
  const lunarMonth = LUNAR_MONTH_MAP[cleanMonth] || parseInt(cleanMonth, 10) || 0;
  return { lunarMonth, lunarDay, isLeapMonth, ganzhiYear };
}

/**
 * Return Chinese lunar calendar details anchored to `Asia/Shanghai`.
 */
export function getLunarInfo(date = new Date()) {
  const { year, month, day } = getShanghaiParts(date);
  // Anchor to Shanghai noon to eliminate any timezone boundary drift
  const shanghaiNoon = new Date(`${year}-${pad2(month)}-${pad2(day)}T12:00:00+08:00`);
  try {
    const parsed = parseChineseParts(shanghaiNoon);
    const { lunarMonth, lunarDay, isLeapMonth, ganzhiYear } = parsed;
    const baseMonthName = LUNAR_MONTH_NAMES[lunarMonth] || (lunarMonth ? `${lunarMonth}月` : '');
    const monthName = isLeapMonth && baseMonthName ? `闰${baseMonthName}` : baseMonthName;
    const dayName = LUNAR_DAY_NAMES[lunarDay] || (lunarDay ? `${lunarDay}` : '');
    const displayLabel = lunarDay === 1 ? monthName : dayName;

    let festival = '';
    if (!isLeapMonth && lunarMonth && lunarDay) {
      festival = LUNAR_FESTIVALS[`${lunarMonth}-${lunarDay}`] || '';
      if (lunarMonth === 12 && lunarDay >= 29) {
        const nextNoon = new Date(shanghaiNoon.getTime() + 86400_000);
        const nextParsed = parseChineseParts(nextNoon);
        if (nextParsed.lunarMonth === 1 && nextParsed.lunarDay === 1) {
          festival = '除夕';
        }
      }
    }

    const branch = ganzhiYear ? ganzhiYear.slice(-1) : '';
    const zodiac = BRANCH_ZODIAC[branch] || '';
    const fullLabel = [ganzhiYear ? `${ganzhiYear}年` : '', `${monthName}${dayName}`].filter(Boolean).join(' ');

    return {
      lunarMonth,
      lunarDay,
      isLeapMonth,
      monthName,
      dayName,
      displayLabel,
      ganzhiYear,
      zodiac,
      festival,
      fullLabel,
    };
  } catch (_) {
    return {
      lunarMonth: 0,
      lunarDay: 0,
      isLeapMonth: false,
      monthName: '',
      dayName: '',
      displayLabel: '',
      ganzhiYear: '',
      zodiac: '',
      festival: '',
      fullLabel: '',
    };
  }
}

/**
 * Return the primary festival name (solar or lunar) for `date` in `Asia/Shanghai`, else `''`.
 */
export function getFestivalForDate(date = new Date(), lunarInfo = null) {
  const { month, day } = getShanghaiParts(date);
  const solarFest = SOLAR_FESTIVALS[`${month}-${day}`] || '';
  const lunar = lunarInfo || getLunarInfo(date);
  if (lunar && lunar.festival) return lunar.festival;
  return solarFest;
}
