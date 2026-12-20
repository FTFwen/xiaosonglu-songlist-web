/**
 * 套系二：国内稳定实时天气 (weather)
 * - 绑定 #core/weather-hub（零阻塞即刻首渲 + 自动 IP 静默升级 + 62 城离线字典 + Open-Meteo 单请求富气象 30min SWR）
 * - 默认 4x2 晴空通透胶囊：3D Liquid Glass 图标 + 大字气温/天气 + 城市切换与旋转刷新 + 底部今日温差 & 可点击固定展开指示 (▾)
 * - 悬停灵动展开 Top-Layer 详情卡 (.popover-panel.weather-detail-popover, popover="manual")：
 *   - 120ms 悬停意图开启 + 220ms 跨缝安全桥接防闪烁 + 点击 ▾ 固定/收起 + Escape / 外部点击 / 编辑模式自动收起
 *   - 展示城市快切、植物系出行建议、5 项核心指标（体感/湿度/风速风向/紫外线/日出日落）、6 时段逐小时趋势、5 日比例温条预报
 * - 大尺寸展开态 (>= 4 行，高度 >= 200px) 自动内联展示完整指标、出行建议与 5 日预报，免除冗余悬停弹窗
 */

import {
  announceStatus,
  closePopoverAnimated,
  isImeComposing,
  setupPopoverPositioning,
  showToast,
} from '#core/dialog-utils';
import { BUILTIN_CN_CITIES, weatherHub } from '#core/weather-hub';

const SVG_NS = 'http://www.w3.org/2000/svg';

const POPULAR_CITY_NAMES = [
  '苏州', '上海', '北京', '广州',
  '深圳', '杭州', '成都', '南京',
  '武汉', '重庆', '西安', '厦门',
];

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

const WEATHER_ICON_ASSETS = Object.freeze({
  'clear-day': 'assets/ui/weather-clear-day.webp',
  'clear-night': 'assets/ui/weather-clear-night.webp',
  cloudy: 'assets/ui/weather-cloudy.webp',
  rain: 'assets/ui/weather-rain.webp',
  snow: 'assets/ui/weather-snow.webp',
  fog: 'assets/ui/weather-fog.webp',
});

function isFiniteNumber(val) {
  return val != null && val !== '' && Number.isFinite(Number(val));
}

function getWeatherIconKey(code, isDay = true) {
  if (!isFiniteNumber(code)) {
    return isDay ? 'clear-day' : 'clear-night';
  }
  const c = Number(code);
  if (c === 0 || c === 1) return isDay ? 'clear-day' : 'clear-night';
  if (c === 2 || c === 3) return 'cloudy';
  if (c === 45 || c === 48) return 'fog';
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow';
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82) || (c >= 95 && c <= 99)) return 'rain';
  return isDay ? 'clear-day' : 'clear-night';
}

function describeWmo(code, isDay = true) {
  const iconKey = getWeatherIconKey(code, isDay);
  if (!isFiniteNumber(code)) return { icon: '🌤', text: '同步中', iconKey };
  const c = Number(code);
  if (c === 0) return { icon: isDay ? '☀️' : '🌙', text: '晴朗', iconKey };
  if (c === 1) return { icon: isDay ? '🌤' : '🌙', text: '晴间多云', iconKey };
  if (c === 2) return { icon: '⛅', text: '多云', iconKey };
  if (c === 3) return { icon: '☁️', text: '阴天', iconKey };
  if (c === 45 || c === 48) return { icon: '🌫', text: '薄雾', iconKey };
  if (c >= 51 && c <= 57) return { icon: '🌦', text: '毛毛雨', iconKey };
  if (c >= 61 && c <= 67) return { icon: '🌧', text: '小到中雨', iconKey };
  if (c >= 71 && c <= 77) return { icon: '❄️', text: '降雪', iconKey };
  if (c >= 80 && c <= 82) return { icon: '🌧', text: '阵雨', iconKey };
  if (c >= 85 && c <= 86) return { icon: '🌨', text: '阵雪', iconKey };
  if (c >= 95) return { icon: '⛈', text: '雷阵雨', iconKey };
  return { icon: '🌤', text: '晴朗', iconKey };
}

function deriveUvLabel(uv) {
  if (!isFiniteNumber(uv)) return '';
  const n = Number(uv);
  if (n < 3) return '弱';
  if (n < 6) return '中等';
  if (n < 8) return '较强';
  if (n < 11) return '强';
  return '极强';
}

function createUseIcon(symbolId, className = 'icon-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

/**
 * Clean inline SVG fallback for weather icons if WebP asset ever fails to load.
 */
function buildFallbackWeatherSvg(iconKey) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'weather-icon-svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');

  if (iconKey === 'clear-day') {
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#icon-sun');
    svg.appendChild(use);
    return svg;
  }
  if (iconKey === 'clear-night') {
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#icon-moon');
    svg.appendChild(use);
    return svg;
  }

  const p = document.createElementNS(SVG_NS, 'path');
  if (iconKey === 'rain') {
    p.setAttribute(
      'd',
      'M6.5 15a4 4 0 0 1-.4-7.98A5.5 5.5 0 0 1 16.8 6.3a3.7 3.7 0 0 1 .7 7.33H6.5zm1.5 2.5l-1 3m4.5-3l-1 3m4.5-3l-1 3'
    );
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.8');
    p.setAttribute('stroke-linecap', 'round');
  } else if (iconKey === 'snow') {
    p.setAttribute(
      'd',
      'M6.5 14.5a4 4 0 0 1-.4-7.98A5.5 5.5 0 0 1 16.8 5.8a3.7 3.7 0 0 1 .7 7.33H6.5zM8 18h.01M12 19h.01M16 18h.01'
    );
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '2');
    p.setAttribute('stroke-linecap', 'round');
  } else if (iconKey === 'fog') {
    p.setAttribute('d', 'M4 9h16M3 13h18M6 17h12');
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.8');
    p.setAttribute('stroke-linecap', 'round');
  } else {
    p.setAttribute(
      'd',
      'M6.5 17.5a4.2 4.2 0 0 1-.4-8.38A5.7 5.7 0 0 1 17.2 8.2a3.9 3.9 0 0 1 .7 7.73H6.5z'
    );
    p.setAttribute('fill', 'currentColor');
  }
  svg.appendChild(p);
  return svg;
}

function createMiniWeatherIcon(iconKey, emojiFallback, wrapClass = 'wf-icon-wrap', imgClass = 'wf-icon-img', size = 18) {
  const wrap = document.createElement('span');
  wrap.className = wrapClass;
  wrap.setAttribute('aria-hidden', 'true');

  const img = document.createElement('img');
  img.className = imgClass;
  img.width = size;
  img.height = size;
  img.alt = '';
  img.decoding = 'async';
  img.loading = 'lazy';
  img.src = WEATHER_ICON_ASSETS[iconKey] || WEATHER_ICON_ASSETS['clear-day'];

  const fallback = document.createElement('span');
  fallback.className = 'wf-icon';
  fallback.textContent = emojiFallback || '🌤';
  fallback.hidden = true;

  img.addEventListener('error', () => {
    img.hidden = true;
    fallback.hidden = false;
  });

  wrap.append(img, fallback);
  return wrap;
}

function formatTimeHHMM(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatDayLabel(dateStr, index) {
  if (index === 0) return '今天';
  if (index === 1) return '明天';
  if (index === 2) return '后天';
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return dateStr || '';
  return WEEKDAYS[d.getDay()];
}

function splitWindText(windText, windSpeed, windDirHint = '') {
  const raw = String(windText || '').trim();
  const match = raw.match(/^([^\d\s]+)\s*(\d+\s*km\/h)$/i);
  if (match) {
    return { dir: match[1], speed: match[2].replace(/\s+/g, '') };
  }
  if (isFiniteNumber(windSpeed)) {
    return { dir: windDirHint || '微风', speed: `${Math.round(Number(windSpeed))}km/h` };
  }
  return { dir: windDirHint || '', speed: '--' };
}

function isPopoverOpen(el) {
  if (!el) return false;
  try {
    return el.matches(':popover-open') || el.classList.contains(':popover-open');
  } catch {
    return el.classList.contains(':popover-open');
  }
}

function normalizeWeatherData(rawState) {
  const s = rawState || {};
  const data = s.weather || s.data || s.current || null;
  const city = s.city || s.location || null;

  const tempVal = data?.tempC ?? data?.temp ?? data?.temperature ?? null;
  const feelsVal = data?.feelsC ?? data?.apparent ?? data?.apparentTemperature ?? data?.feelsLike ?? tempVal;
  const humidityVal = data?.humidity ?? data?.relativeHumidity ?? null;
  const windVal = data?.windKmh ?? data?.windSpeed ?? data?.wind ?? null;
  const windDirVal = data?.windDir || '';
  const windTextVal = data?.windText || (windDirVal && isFiniteNumber(windVal) ? `${windDirVal} ${Math.round(Number(windVal))}km/h` : '');
  const codeVal = data?.wmoCode ?? data?.code ?? data?.weatherCode ?? null;
  const hourNow = new Date().getHours();
  const isDay = data?.isDay != null ? Boolean(data.isDay) : hourNow >= 6 && hourNow < 19;

  const rawDaily =
    Array.isArray(data?.daily) && data.daily.length > 0
      ? data.daily
      : Array.isArray(data?.forecast)
        ? data.forecast
        : [];

  const daily = rawDaily.slice(0, 5).map((d, idx) => {
    const min = d.min ?? d.minTemp ?? d.tempMin ?? null;
    const max = d.max ?? d.maxTemp ?? d.tempMax ?? null;
    const dCode = d.code ?? d.weatherCode ?? d.wmoCode ?? codeVal;
    const dWmo = describeWmo(dCode, true);
    return {
      date: d.date || d.time || '',
      label: d.label || formatDayLabel(d.date || d.time || '', idx),
      min,
      max,
      code: dCode,
      icon: d.icon || dWmo.icon,
      iconKey: dWmo.iconKey,
      desc: d.desc || d.text || dWmo.text,
      sunrise: d.sunrise || '--:--',
      sunset: d.sunset || '--:--',
      precipProbMax: isFiniteNumber(d.precipProbMax ?? d.precipProb)
        ? Math.round(Number(d.precipProbMax ?? d.precipProb))
        : 0,
      uvMax: isFiniteNumber(d.uvMax) ? Math.round(Number(d.uvMax)) : null,
    };
  });

  const rawHourly = Array.isArray(data?.hourly) ? data.hourly : [];
  const hourly = rawHourly.slice(0, 6).map((h) => {
    const hCode = h.code ?? h.weatherCode ?? h.wmoCode ?? codeVal;
    const hIsDay = h.isDay != null ? Boolean(h.isDay) : isDay;
    const hWmo = describeWmo(hCode, hIsDay);
    return {
      timeLabel: h.timeLabel || (typeof h.time === 'string' && h.time.length >= 16 ? h.time.slice(11, 16) : '--:--'),
      temp: h.temp ?? h.tempC ?? null,
      code: hCode,
      icon: h.icon || hWmo.icon,
      iconKey: hWmo.iconKey,
      desc: h.desc || h.text || hWmo.text,
      precipProb: isFiniteNumber(h.precipProb) ? Math.round(Number(h.precipProb)) : 0,
    };
  });

  const uvIndex = isFiniteNumber(data?.uvIndex) ? Math.round(Number(data.uvIndex)) : null;
  const uvLabel = data?.uvLabel || deriveUvLabel(uvIndex);
  const minTemp = data?.minTemp ?? daily[0]?.min ?? null;
  const maxTemp = data?.maxTemp ?? daily[0]?.max ?? null;

  return {
    loading: Boolean(s.loading),
    offline: Boolean(s.offline || s.stale || s.circuitOpen || s.isOffline),
    error: s.error || '',
    updatedAt: s.updatedAt || data?.updatedAt || s.fetchedAt || null,
    cityName: city?.name || data?.cityName || data?.city || '苏州',
    cityMode: s.cityMode || city?.mode || (city?.isAutoIp ? 'auto' : 'manual'),
    isDefaultFallback: Boolean(city?.isDefaultFallback),
    isDay,
    temp: tempVal,
    feelsLike: feelsVal,
    humidity: humidityVal,
    windSpeed: windVal,
    windDir: windDirVal,
    windText: windTextVal,
    weatherCode: codeVal,
    icon: data?.icon || '',
    desc: data?.descText || data?.desc || data?.description || data?.text || '',
    tip: data?.tip || '',
    minTemp,
    maxTemp,
    sunrise: data?.sunrise || daily[0]?.sunrise || '--:--',
    sunset: data?.sunset || daily[0]?.sunset || '--:--',
    uvIndex,
    uvLabel,
    cloudCover: isFiniteNumber(data?.cloudCover) ? Math.round(Number(data.cloudCover)) : null,
    pressure: isFiniteNumber(data?.pressure) ? Math.round(Number(data.pressure)) : null,
    hourly,
    daily,
  };
}

export function mount(containerEl, ctx = {}) {
  const uid = `wth-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let disposed = false;
  let searchTimer = null;
  let searchRequestSeq = 0;
  let lastIconKey = '';

  // Hover-intent & pinned detail popover state
  let hoverOpenTimer = null;
  let hoverCloseTimer = null;
  let detailPinned = false;
  let latestNormalized = null;

  const root = document.createElement('div');
  root.className = 'w-weather widget-weather';
  root.dataset.widgetType = 'weather';

  // =========================================================================
  // Top primary row (always visible in compact AND expanded sizes)
  // =========================================================================
  const mainRow = document.createElement('div');
  mainRow.className = 'weather-main-row compact-priority';

  const primaryLeft = document.createElement('div');
  primaryLeft.className = 'weather-primary';

  // 3D Liquid Glass Weather Icon + SVG graceful fallback
  const iconWrap = document.createElement('span');
  iconWrap.className = 'weather-icon weather-icon-wrap';
  iconWrap.setAttribute('aria-hidden', 'true');

  const iconImg = document.createElement('img');
  iconImg.className = 'weather-icon-img';
  iconImg.width = 48;
  iconImg.height = 48;
  iconImg.alt = '';
  iconImg.decoding = 'async';

  let fallbackSvg = buildFallbackWeatherSvg('clear-day');

  iconImg.addEventListener(
    'load',
    () => {
      if (iconImg.naturalWidth > 0) {
        iconWrap.classList.remove('is-fallback');
        iconImg.hidden = false;
      }
    },
    { signal }
  );
  iconImg.addEventListener(
    'error',
    () => {
      iconWrap.classList.add('is-fallback');
      iconImg.hidden = true;
    },
    { signal }
  );

  iconWrap.append(iconImg, fallbackSvg);

  const tempWrap = document.createElement('div');
  tempWrap.className = 'weather-temp-wrap';

  const tempEl = document.createElement('span');
  tempEl.className = 'weather-temp tabular-nums';
  tempEl.textContent = '--°';

  const condEl = document.createElement('span');
  condEl.className = 'weather-cond';
  condEl.textContent = '同步中…';

  tempWrap.append(tempEl, condEl);
  primaryLeft.append(iconWrap, tempWrap);

  const primaryRight = document.createElement('div');
  primaryRight.className = 'weather-city-actions';

  const cityPopoverId = `${uid}-city-pop`;
  const cityBtn = document.createElement('button');
  cityBtn.type = 'button';
  cityBtn.className = 'weather-city-btn btn-nowrap';
  cityBtn.setAttribute('popovertarget', cityPopoverId);
  cityBtn.setAttribute('aria-expanded', 'false');
  cityBtn.setAttribute('aria-label', '切换天气城市');

  const cityNameEl = document.createElement('span');
  cityNameEl.className = 'weather-city-name';
  cityNameEl.textContent = '苏州';

  const cityTagEl = document.createElement('span');
  cityTagEl.className = 'weather-city-tag hide-when-narrow';
  cityTagEl.hidden = true;

  cityBtn.append(cityNameEl, cityTagEl);

  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'weather-refresh-btn';
  refreshBtn.setAttribute('aria-label', '刷新实时天气');
  refreshBtn.title = '刷新实时天气';
  refreshBtn.appendChild(createUseIcon('icon-refresh'));
  refreshBtn.addEventListener(
    'click',
    () => {
      refreshBtn.classList.add('is-spinning');
      Promise.resolve(weatherHub.refresh?.({ force: true })).finally(() => {
        if (!disposed) refreshBtn.classList.remove('is-spinning');
      });
    },
    { signal }
  );

  primaryRight.append(cityBtn, refreshBtn);
  mainRow.append(primaryLeft, primaryRight);

  // =========================================================================
  // Resting 4x2 Pill Bottom Micro-Line (.weather-pill-meta):
  //   Today's temp range (今日 1° ~ 6°) + clickable expand chevron (▾ .weather-expand-cue)
  // =========================================================================
  const detailPopoverId = `${uid}-detail-pop`;

  const pillMeta = document.createElement('div');
  pillMeta.className = 'weather-pill-meta tabular-nums';

  const pillRangeEl = document.createElement('span');
  pillRangeEl.className = 'weather-pill-range';
  pillRangeEl.textContent = '正在同步实时气象…';

  const expandCueBtn = document.createElement('button');
  expandCueBtn.type = 'button';
  expandCueBtn.className = 'weather-expand-cue';
  expandCueBtn.setAttribute('aria-expanded', 'false');
  expandCueBtn.setAttribute('aria-controls', detailPopoverId);
  expandCueBtn.setAttribute('aria-label', '展开或固定天气详情');
  expandCueBtn.title = '悬停预览 · 点击固定天气详情';
  const expandCueGlyph = document.createElement('span');
  expandCueGlyph.className = 'weather-expand-cue-icon';
  expandCueGlyph.setAttribute('aria-hidden', 'true');
  expandCueGlyph.textContent = '▾';
  expandCueBtn.appendChild(expandCueGlyph);

  pillMeta.append(pillRangeEl, expandCueBtn);

  // =========================================================================
  // Expanded Card Inline Mode (>= 4 rows, e.g. 4x4 / 6x4)
  // =========================================================================
  const statusBadge = document.createElement('p');
  statusBadge.className = 'weather-status-badge hide-when-compact';
  statusBadge.hidden = true;

  const metricsRow = document.createElement('dl');
  metricsRow.className = 'weather-metrics';

  function makeMetric(metricKey, labelText) {
    const wrap = document.createElement('div');
    wrap.className = 'weather-metric-item';
    wrap.dataset.metric = metricKey;
    const dt = document.createElement('dt');
    dt.className = 'weather-metric-label';
    dt.textContent = labelText;
    const dd = document.createElement('dd');
    dd.className = 'weather-metric-val tabular-nums';
    dd.textContent = '--';
    wrap.append(dt, dd);
    return { wrap, dd };
  }

  const feelsMetric = makeMetric('feels', '体感');
  const humidityMetric = makeMetric('humidity', '湿度');
  const windMetric = makeMetric('wind', '风速');

  const windDirSpan = document.createElement('span');
  windDirSpan.className = 'weather-wind-dir';
  const windSpeedSpan = document.createElement('span');
  windSpeedSpan.className = 'weather-wind-speed';
  windSpeedSpan.textContent = '--';
  windMetric.dd.replaceChildren(windDirSpan, windSpeedSpan);

  metricsRow.append(feelsMetric.wrap, humidityMetric.wrap, windMetric.wrap);

  const inlineTipEl = document.createElement('p');
  inlineTipEl.className = 'weather-tip-line hide-when-compact';
  inlineTipEl.hidden = true;

  const forecastList = document.createElement('ul');
  forecastList.className = 'weather-forecast';
  forecastList.setAttribute('role', 'list');

  // =========================================================================
  // Hover-Expanding Top-Layer Detail Popover (.popover-panel.weather-detail-popover)
  // =========================================================================
  const detailPopover = document.createElement('div');
  detailPopover.id = detailPopoverId;
  detailPopover.className = 'popover-panel weather-detail-popover';
  detailPopover.setAttribute('popover', 'manual');
  detailPopover.setAttribute('role', 'region');
  detailPopover.setAttribute('aria-label', '实时气象与未来预报详情');

  const detailHead = document.createElement('div');
  detailHead.className = 'weather-detail-head';

  const detailHeadLeft = document.createElement('div');
  detailHeadLeft.className = 'weather-detail-head-left';

  const detailCityEl = document.createElement('h3');
  detailCityEl.className = 'weather-detail-city';
  detailCityEl.textContent = '苏州';

  const detailCondBadge = document.createElement('span');
  detailCondBadge.className = 'weather-detail-cond-badge tabular-nums';
  detailCondBadge.textContent = '同步中…';

  detailHeadLeft.append(detailCityEl, detailCondBadge);

  const detailHeadActions = document.createElement('div');
  detailHeadActions.className = 'weather-detail-actions';

  const detailSwitchCityBtn = document.createElement('button');
  detailSwitchCityBtn.type = 'button';
  detailSwitchCityBtn.className = 'weather-detail-switch-btn btn-nowrap';
  detailSwitchCityBtn.textContent = '切换城市';
  detailSwitchCityBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      closeDetailPopover({ immediate: true });
      try {
        cityPopover.showPopover?.();
      } catch {
        cityBtn.click();
      }
    },
    { signal }
  );

  const detailCloseBtn = document.createElement('button');
  detailCloseBtn.type = 'button';
  detailCloseBtn.className = 'weather-detail-close-btn';
  detailCloseBtn.setAttribute('aria-label', '关闭天气详情');
  detailCloseBtn.title = '关闭 (Esc)';
  detailCloseBtn.textContent = '×';
  detailCloseBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      closeDetailPopover();
    },
    { signal }
  );

  detailHeadActions.append(detailSwitchCityBtn, detailCloseBtn);
  detailHead.append(detailHeadLeft, detailHeadActions);

  const detailTipEl = document.createElement('p');
  detailTipEl.className = 'weather-detail-tip';
  detailTipEl.hidden = true;

  // 5-Metric Compact Grid
  const detailMetricsGrid = document.createElement('dl');
  detailMetricsGrid.className = 'weather-detail-metrics';

  function makeDetailMetric(key, label) {
    const item = document.createElement('div');
    item.className = 'weather-detail-metric';
    item.dataset.metric = key;
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.className = 'tabular-nums';
    dd.textContent = '--';
    item.append(dt, dd);
    return { item, dd };
  }

  const dmFeels = makeDetailMetric('feels', '体感');
  const dmHumidity = makeDetailMetric('humidity', '湿度');
  const dmWind = makeDetailMetric('wind', '风速');
  const dmUv = makeDetailMetric('uv', '紫外线');
  const dmSun = makeDetailMetric('sun', '日出 / 日落');
  detailMetricsGrid.append(dmFeels.item, dmHumidity.item, dmWind.item, dmUv.item, dmSun.item);

  // 6-Slot Hourly Micro-Trend Strip
  const hourlySection = document.createElement('div');
  hourlySection.className = 'weather-detail-section weather-hourly-section';
  hourlySection.hidden = true;

  const hourlyTitle = document.createElement('p');
  hourlyTitle.className = 'weather-detail-section-title';
  hourlyTitle.textContent = '逐小时趋势';

  const hourlyStrip = document.createElement('div');
  hourlyStrip.className = 'weather-hourly-strip';
  hourlyStrip.setAttribute('role', 'list');

  hourlySection.append(hourlyTitle, hourlyStrip);

  // 5-Day Forecast List with proportional temperature range bar
  const dailySection = document.createElement('div');
  dailySection.className = 'weather-detail-section weather-daily-section';

  const dailyTitle = document.createElement('p');
  dailyTitle.className = 'weather-detail-section-title';
  dailyTitle.textContent = '未来 5 日预报';

  const dailyList = document.createElement('ul');
  dailyList.className = 'weather-daily-list';
  dailyList.setAttribute('role', 'list');

  dailySection.append(dailyTitle, dailyList);

  detailPopover.append(
    detailHead,
    detailTipEl,
    detailMetricsGrid,
    hourlySection,
    dailySection
  );

  // =========================================================================
  // City Switcher [popover="auto"] (Existing 62-City Picker + Auto IP + Geo)
  // =========================================================================
  const cityPopover = document.createElement('div');
  cityPopover.id = cityPopoverId;
  cityPopover.className = 'popover-panel weather-city-popover';
  cityPopover.setAttribute('popover', 'auto');
  cityPopover.dataset.align = 'end';

  const popHeading = document.createElement('p');
  popHeading.className = 'popover-heading';
  popHeading.textContent = '切换天气城市';

  const locActions = document.createElement('div');
  locActions.className = 'weather-loc-actions';

  const autoIpBtn = document.createElement('button');
  autoIpBtn.type = 'button';
  autoIpBtn.className = 'weather-loc-btn btn-nowrap';
  autoIpBtn.textContent = '自动 IP 定位';
  autoIpBtn.addEventListener(
    'click',
    async () => {
      closePopoverAnimated(cityPopover);
      showToast('正在通过自动 IP 定位城市…');
      try {
        await weatherHub.setAutoIpMode?.();
        announceStatus('已恢复自动 IP 定位天气');
      } catch {
        showToast('自动定位暂不可用，请手动选择城市');
      }
    },
    { signal }
  );

  const geoBtn = document.createElement('button');
  geoBtn.type = 'button';
  geoBtn.className = 'weather-loc-btn btn-nowrap';
  geoBtn.textContent = '浏览器精准定位';
  geoBtn.addEventListener(
    'click',
    async () => {
      geoBtn.disabled = true;
      geoBtn.textContent = '定位中…';
      try {
        await weatherHub.requestBrowserGeolocation?.();
        closePopoverAnimated(cityPopover);
        showToast('已更新为当前位置天气');
      } catch {
        showToast('精准定位未授权或超时，可从下方选择城市');
      } finally {
        if (!disposed) {
          geoBtn.disabled = false;
          geoBtn.textContent = '浏览器精准定位';
        }
      }
    },
    { signal }
  );
  locActions.append(autoIpBtn, geoBtn);

  const searchId = `${uid}-city-search`;
  const searchWrap = document.createElement('div');
  searchWrap.className = 'weather-search-wrap';
  const searchLabel = document.createElement('label');
  searchLabel.className = 'visually-hidden';
  searchLabel.setAttribute('for', searchId);
  searchLabel.textContent = '搜索中文或拼音城市名';
  const searchInput = document.createElement('input');
  searchInput.id = searchId;
  searchInput.type = 'search';
  searchInput.className = 'weather-search-input';
  searchInput.placeholder = '输入城市名搜索（如：苏州、成都、东京）…';
  searchInput.autocomplete = 'off';
  searchWrap.append(searchLabel, searchInput);

  const searchResults = document.createElement('ul');
  searchResults.className = 'weather-search-results';
  searchResults.setAttribute('role', 'list');
  searchResults.hidden = true;

  const chipsHeading = document.createElement('p');
  chipsHeading.className = 'weather-sub-heading';
  chipsHeading.textContent = '国内热门城市（离线秒切）';

  const chipsWrap = document.createElement('div');
  chipsWrap.className = 'weather-city-chips';

  const popularCities = POPULAR_CITY_NAMES.map((name) =>
    (BUILTIN_CN_CITIES || []).find((c) => c.name === name)
  ).filter(Boolean);

  function selectCity(cityObj) {
    if (!cityObj) return;
    closePopoverAnimated(cityPopover);
    searchInput.value = '';
    searchResults.hidden = true;
    weatherHub.setManualCity?.({
      name: cityObj.name,
      lat: cityObj.lat,
      lon: cityObj.lon,
      admin1: cityObj.admin1 || '',
    });
    showToast(`天气城市已切换为 ${cityObj.name}`);
    announceStatus(`天气城市已切换为 ${cityObj.name}`);
  }

  for (const city of popularCities) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'weather-city-chip btn-nowrap';
    chip.textContent = city.name;
    chip.addEventListener('click', () => selectCity(city), { signal });
    chipsWrap.appendChild(chip);
  }

  cityPopover.append(
    popHeading,
    locActions,
    searchWrap,
    searchResults,
    chipsHeading,
    chipsWrap
  );

  async function runCitySearch(rawQuery) {
    const q = String(rawQuery || '').trim();
    if (!q) {
      searchResults.hidden = true;
      searchResults.replaceChildren();
      return;
    }

    const seq = ++searchRequestSeq;
    const localHits = (BUILTIN_CN_CITIES || []).filter(
      (c) => c.name.includes(q) || (c.admin1 && c.admin1.includes(q))
    );
    renderCityResults(localHits.slice(0, 6));

    if (typeof weatherHub.searchCities === 'function') {
      try {
        const remote = await weatherHub.searchCities(q);
        if (disposed || seq !== searchRequestSeq) return;
        if (Array.isArray(remote) && remote.length > 0) {
          renderCityResults(remote.slice(0, 6));
        } else if (localHits.length === 0) {
          renderCityEmpty();
        }
      } catch {
        if (!disposed && seq === searchRequestSeq && localHits.length === 0) {
          renderCityEmpty();
        }
      }
    } else if (localHits.length === 0) {
      renderCityEmpty();
    }
  }

  function renderCityEmpty() {
    searchResults.replaceChildren();
    const li = document.createElement('li');
    li.className = 'weather-search-empty';
    li.textContent = '未找到匹配城市，可尝试简短地级市名';
    searchResults.appendChild(li);
    searchResults.hidden = false;
  }

  function renderCityResults(list) {
    searchResults.replaceChildren();
    if (!list.length) {
      searchResults.hidden = true;
      return;
    }
    for (const c of list) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'weather-search-opt';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = c.name;
      const regionSpan = document.createElement('span');
      regionSpan.className = 'weather-search-region';
      regionSpan.textContent = [c.admin1, c.country].filter(Boolean).join(' · ');
      btn.append(nameSpan, regionSpan);
      btn.addEventListener('click', () => selectCity(c));
      li.appendChild(btn);
      searchResults.appendChild(li);
    }
    searchResults.hidden = false;
  }

  searchInput.addEventListener(
    'input',
    () => {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => runCitySearch(searchInput.value), 260);
    },
    { signal }
  );

  searchInput.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter') {
        if (isImeComposing(e)) return;
        e.preventDefault();
        window.clearTimeout(searchTimer);
        runCitySearch(searchInput.value);
      }
    },
    { signal }
  );

  root.append(
    mainRow,
    pillMeta,
    statusBadge,
    metricsRow,
    inlineTipEl,
    forecastList,
    detailPopover,
    cityPopover
  );
  containerEl.replaceChildren(root);

  // =========================================================================
  // Anchor & Hover-Intent Lifecycle for Organic Hover-Expanding Detail Card
  // =========================================================================
  const surfaceEl = containerEl.closest?.('.widget-surface') || root;
  const widgetEl = containerEl.closest?.('.grid-widget') || surfaceEl;

  // Bind explicit CSS Anchor Positioning name for programmatic popover="manual"
  const supportsAnchorName = Boolean(
    typeof window !== 'undefined' &&
      window.CSS &&
      typeof window.CSS.supports === 'function' &&
      window.CSS.supports('anchor-name', '--a') &&
      window.CSS.supports('position-area', 'block-end')
  );
  const anchorIdent = `--${uid}-anchor`;
  if (supportsAnchorName) {
    surfaceEl.style.setProperty('anchor-name', anchorIdent);
    detailPopover.style.setProperty('position-anchor', anchorIdent);
  }

  const cleanCityPos = setupPopoverPositioning(cityBtn, cityPopover, { placement: 'bottom-end' });
  const cleanDetailPos = setupPopoverPositioning(surfaceEl, detailPopover, { placement: 'bottom-start' });

  function clearHoverTimers() {
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  }

  function isEditModeActive() {
    return (
      document.documentElement?.dataset?.editMode === 'true' ||
      Boolean(ctx.isEditMode?.())
    );
  }

  function isInlineExpanded() {
    const rect = (widgetEl || root).getBoundingClientRect();
    return rect.height >= 200;
  }

  function syncDetailOpenState(open) {
    root.classList.toggle('is-detail-open', open);
    widgetEl?.classList?.toggle('is-detail-open', open);
    expandCueBtn.setAttribute('aria-expanded', String(open));
    expandCueBtn.classList.toggle('is-pinned', open && detailPinned);
  }

  function openDetailPopover({ pinned = false } = {}) {
    if (disposed || isEditModeActive() || isPopoverOpen(cityPopover) || isInlineExpanded()) {
      return;
    }
    clearHoverTimers();
    if (pinned) detailPinned = true;
    if (latestNormalized) {
      renderDetailPopoverContent(latestNormalized);
    }
    if (!isPopoverOpen(detailPopover)) {
      detailPopover.removeAttribute('data-closing');
      try {
        detailPopover.showPopover?.({ source: surfaceEl });
      } catch {
        try {
          detailPopover.showPopover?.();
        } catch {
          // ignore if disconnected or unsupported
        }
      }
    }
    syncDetailOpenState(true);
  }

  function closeDetailPopover({ immediate = false } = {}) {
    clearHoverTimers();
    detailPinned = false;
    syncDetailOpenState(false);
    if (!isPopoverOpen(detailPopover)) return;
    if (immediate) {
      detailPopover.removeAttribute('data-closing');
      try {
        detailPopover.hidePopover?.();
      } catch {
        // ignore
      }
    } else {
      closePopoverAnimated(detailPopover);
    }
  }

  function scheduleHoverClose() {
    if (detailPinned) return;
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
    }
    hoverCloseTimer = window.setTimeout(() => {
      hoverCloseTimer = null;
      if (!disposed && !detailPinned) {
        closeDetailPopover();
      }
    }, 220);
  }

  function isHoverCapablePointer(e) {
    if (e.pointerType === 'mouse' || e.pointerType === 'pen') return true;
    if (!e.pointerType && window.matchMedia?.('(hover: hover)').matches) return true;
    return false;
  }

  surfaceEl.addEventListener(
    'pointerenter',
    (e) => {
      if (!isHoverCapablePointer(e)) return;
      if (isEditModeActive() || isPopoverOpen(cityPopover) || isInlineExpanded()) return;
      if (hoverCloseTimer !== null) {
        window.clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
      if (isPopoverOpen(detailPopover)) return;
      if (hoverOpenTimer !== null) window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = window.setTimeout(() => {
        hoverOpenTimer = null;
        if (!disposed) openDetailPopover({ pinned: false });
      }, 120);
    },
    { signal }
  );

  surfaceEl.addEventListener(
    'pointerleave',
    () => {
      scheduleHoverClose();
    },
    { signal }
  );

  detailPopover.addEventListener(
    'pointerenter',
    () => {
      if (hoverCloseTimer !== null) {
        window.clearTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      }
    },
    { signal }
  );

  detailPopover.addEventListener(
    'pointerleave',
    () => {
      scheduleHoverClose();
    },
    { signal }
  );

  expandCueBtn.addEventListener(
    'click',
    (e) => {
      e.stopPropagation();
      if (isEditModeActive() || isInlineExpanded()) return;
      clearHoverTimers();
      if (isPopoverOpen(detailPopover) && detailPinned) {
        closeDetailPopover();
      } else {
        openDetailPopover({ pinned: true });
      }
    },
    { signal }
  );

  detailPopover.addEventListener(
    'toggle',
    (e) => {
      const opened = e.newState === 'open';
      if (!opened) {
        detailPinned = false;
      }
      syncDetailOpenState(opened);
    },
    { signal }
  );

  cityPopover.addEventListener(
    'beforetoggle',
    (e) => {
      if (e.newState === 'open') {
        closeDetailPopover({ immediate: true });
      }
    },
    { signal }
  );

  cityPopover.addEventListener(
    'toggle',
    (e) => {
      cityBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
      if (e.newState === 'open') {
        closeDetailPopover({ immediate: true });
        requestAnimationFrame(() => searchInput.focus({ preventScroll: true }));
      }
    },
    { signal }
  );

  // Escape key & outside click dismissal for manual popover
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape' && isPopoverOpen(detailPopover)) {
        const focusInside = detailPopover.contains(document.activeElement);
        closeDetailPopover();
        if (focusInside) expandCueBtn.focus({ preventScroll: true });
      }
    },
    { signal }
  );

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!isPopoverOpen(detailPopover)) return;
      const target = e.target;
      if (surfaceEl.contains(target) || detailPopover.contains(target)) return;
      closeDetailPopover();
    },
    { signal }
  );

  // Immediately dismiss detail popover when entering Edit Mode
  let editModeObserver = null;
  if (typeof MutationObserver === 'function' && document.documentElement) {
    editModeObserver = new MutationObserver(() => {
      if (isEditModeActive() && isPopoverOpen(detailPopover)) {
        closeDetailPopover({ immediate: true });
      }
    });
    editModeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-edit-mode'],
    });
  }

  function updateWeatherIcon(iconKey) {
    if (iconKey === lastIconKey) return;
    lastIconKey = iconKey;

    const nextSvg = buildFallbackWeatherSvg(iconKey);
    fallbackSvg.replaceWith(nextSvg);
    fallbackSvg = nextSvg;

    const assetPath = WEATHER_ICON_ASSETS[iconKey] || WEATHER_ICON_ASSETS['clear-day'];
    iconWrap.dataset.weatherIcon = iconKey;
    iconImg.hidden = false;
    iconWrap.classList.remove('is-fallback');
    iconImg.src = assetPath;
  }

  function renderDetailPopoverContent(w) {
    const wmo = describeWmo(w.weatherCode, w.isDay);
    const hasTemp = isFiniteNumber(w.temp);
    const condText = w.loading && !hasTemp ? '同步中…' : w.desc || wmo.text;

    detailCityEl.textContent = w.cityName;
    detailCondBadge.textContent = hasTemp
      ? `${condText} · ${Math.round(Number(w.temp))}°`
      : condText;

    const cacheNote = w.offline && hasTemp && w.updatedAt ? `（离线缓存 ${formatTimeHHMM(w.updatedAt)}）` : '';
    const tipText = w.tip ? `${w.tip}${cacheNote}` : cacheNote;
    detailTipEl.textContent = tipText;
    detailTipEl.hidden = !tipText;

    // 5-Metric Compact Grid
    dmFeels.dd.textContent = isFiniteNumber(w.feelsLike) ? `${Math.round(Number(w.feelsLike))}°` : '--';
    dmHumidity.dd.textContent = isFiniteNumber(w.humidity) ? `${Math.round(Number(w.humidity))}%` : '--';

    const windParts = splitWindText(w.windText, w.windSpeed, w.windDir);
    const windDisplay = [windParts.dir, windParts.speed].filter(Boolean).join(' ') || '--';
    dmWind.dd.textContent = windDisplay;
    dmWind.dd.title = w.windText || windDisplay;

    if (w.uvIndex != null) {
      dmUv.dd.textContent = w.uvLabel ? `${w.uvIndex} · ${w.uvLabel}` : String(w.uvIndex);
    } else if (w.uvLabel) {
      dmUv.dd.textContent = w.uvLabel;
    } else {
      dmUv.dd.textContent = '--';
    }

    dmSun.dd.textContent =
      w.sunrise && w.sunset && (w.sunrise !== '--:--' || w.sunset !== '--:--')
        ? `${w.sunrise} / ${w.sunset}`
        : '-- / --';

    // 6-Slot Hourly Micro-Trend Strip
    hourlyStrip.replaceChildren();
    if (w.hourly.length > 0) {
      const hFrag = document.createDocumentFragment();
      for (const slot of w.hourly) {
        const col = document.createElement('div');
        col.className = 'weather-hourly-col';
        col.setAttribute('role', 'listitem');
        col.title = `${slot.timeLabel} ${slot.desc}${slot.precipProb > 0 ? ` · 降水概率 ${slot.precipProb}%` : ''}`;

        const timeEl = document.createElement('span');
        timeEl.className = 'weather-hourly-time tabular-nums';
        timeEl.textContent = slot.timeLabel;

        const iconEl = createMiniWeatherIcon(
          slot.iconKey,
          slot.icon,
          'weather-hourly-icon-wrap',
          'weather-hourly-icon-img',
          20
        );

        const tEl = document.createElement('span');
        tEl.className = 'weather-hourly-temp tabular-nums';
        tEl.textContent = isFiniteNumber(slot.temp) ? `${Math.round(Number(slot.temp))}°` : '--°';

        const rainEl = document.createElement('span');
        rainEl.className = 'weather-hourly-rain tabular-nums';
        if (slot.precipProb > 0) {
          rainEl.textContent = `💧${slot.precipProb}%`;
        } else {
          rainEl.classList.add('is-empty');
          rainEl.textContent = ' ';
        }

        col.append(timeEl, iconEl, tEl, rainEl);
        hFrag.appendChild(col);
      }
      hourlyStrip.appendChild(hFrag);
      hourlySection.hidden = false;
    } else {
      hourlySection.hidden = true;
    }

    // 5-Day Forecast List with Proportional Temperature Range Bar
    dailyList.replaceChildren();
    if (w.daily.length > 0) {
      const validMins = w.daily.map((d) => Number(d.min)).filter((n) => Number.isFinite(n));
      const validMaxs = w.daily.map((d) => Number(d.max)).filter((n) => Number.isFinite(n));
      const weekMin = validMins.length ? Math.min(...validMins) : 0;
      const weekMax = validMaxs.length ? Math.max(...validMaxs) : 30;
      const totalSpan = Math.max(1, weekMax - weekMin);

      const dFrag = document.createDocumentFragment();
      w.daily.forEach((day, idx) => {
        const li = document.createElement('li');
        li.className = 'weather-daily-row';
        li.dataset.dayIndex = String(idx);

        const dayLabel = document.createElement('span');
        dayLabel.className = 'weather-daily-day';
        dayLabel.textContent = day.label;

        const dayIcon = createMiniWeatherIcon(
          day.iconKey,
          day.icon,
          'weather-daily-icon-wrap',
          'weather-daily-icon-img',
          18
        );

        const rainSpan = document.createElement('span');
        rainSpan.className = 'weather-daily-rain tabular-nums';
        rainSpan.textContent = day.precipProbMax > 0 ? `💧${day.precipProbMax}%` : '';

        const loVal = isFiniteNumber(day.min) ? Number(day.min) : null;
        const hiVal = isFiniteNumber(day.max) ? Number(day.max) : null;

        const minSpan = document.createElement('span');
        minSpan.className = 'weather-daily-min tabular-nums';
        minSpan.textContent = loVal != null ? `${Math.round(loVal)}°` : '--';

        let startPct = loVal != null ? ((loVal - weekMin) / totalSpan) * 100 : 15;
        let endPct = hiVal != null ? ((hiVal - weekMin) / totalSpan) * 100 : 85;
        startPct = Math.max(0, Math.min(90, startPct));
        endPct = Math.max(startPct, Math.min(100, endPct));
        const widthPct = Math.max(10, endPct - startPct);
        if (startPct + widthPct > 100) startPct = Math.max(0, 100 - widthPct);

        const barTrack = document.createElement('span');
        barTrack.className = 'weather-temp-bar weather-temp-bar-track';
        barTrack.setAttribute('aria-hidden', 'true');
        barTrack.style.setProperty('--bar-start', `${startPct.toFixed(1)}%`);
        barTrack.style.setProperty('--bar-end', `${(startPct + widthPct).toFixed(1)}%`);
        barTrack.style.setProperty('--bar-width', `${widthPct.toFixed(1)}%`);

        const barFill = document.createElement('span');
        barFill.className = 'weather-temp-bar-fill';
        barTrack.appendChild(barFill);

        const maxSpan = document.createElement('span');
        maxSpan.className = 'weather-daily-max tabular-nums';
        maxSpan.textContent = hiVal != null ? `${Math.round(hiVal)}°` : '--';

        li.append(dayLabel, dayIcon, rainSpan, minSpan, barTrack, maxSpan);
        dFrag.appendChild(li);
      });
      dailyList.appendChild(dFrag);
      dailySection.hidden = false;
    } else {
      dailySection.hidden = true;
    }
  }

  function renderWeather(rawState) {
    const w = normalizeWeatherData(rawState);
    latestNormalized = w;

    const wmo = describeWmo(w.weatherCode, w.isDay);
    const hasTemp = isFiniteNumber(w.temp);

    updateWeatherIcon(wmo.iconKey);
    tempEl.textContent = hasTemp ? `${Math.round(Number(w.temp))}°` : '--°';
    const condText = w.loading && !hasTemp ? '同步中…' : w.desc || wmo.text;
    condEl.textContent = condText;
    condEl.title = condText;

    cityNameEl.textContent = w.cityName;
    if (w.isDefaultFallback) {
      cityTagEl.textContent = '默认';
      cityTagEl.hidden = false;
    } else if (w.cityMode === 'auto') {
      cityTagEl.textContent = '自动';
      cityTagEl.hidden = false;
    } else {
      cityTagEl.hidden = true;
    }

    if (w.offline && hasTemp) {
      const hhmm = formatTimeHHMM(w.updatedAt);
      statusBadge.textContent = hhmm ? `离线缓存 · ${hhmm}` : '离线缓存模式';
      statusBadge.hidden = false;
    } else if (w.error && !hasTemp) {
      statusBadge.textContent = '天气暂不可达，点击刷新重试';
      statusBadge.hidden = false;
    } else {
      statusBadge.hidden = true;
    }

    const feelsText = isFiniteNumber(w.feelsLike)
      ? `${Math.round(Number(w.feelsLike))}°`
      : '--';
    const humText = isFiniteNumber(w.humidity)
      ? `${Math.round(Number(w.humidity))}%`
      : '--';

    feelsMetric.dd.textContent = feelsText;
    humidityMetric.dd.textContent = humText;

    const windParts = splitWindText(w.windText, w.windSpeed, w.windDir);
    windDirSpan.textContent = windParts.dir;
    windDirSpan.hidden = !windParts.dir;
    windSpeedSpan.textContent = windParts.speed;
    windMetric.dd.title = w.windText || windParts.speed;

    // Inline botanical tip for expanded (>= 4 row) card mode
    inlineTipEl.textContent = w.tip || '';
    inlineTipEl.hidden = !w.tip;

    // Resting 4x2 pill clean bottom micro-line: today's temperature range (今日 1° ~ 6°) + expand cue
    if (w.error && !hasTemp) {
      pillRangeEl.textContent = '天气暂不可达 · 点击刷新';
      pillMeta.title = '天气暂不可达，点击右上角刷新重试';
    } else if (w.loading && !hasTemp) {
      pillRangeEl.textContent = '正在同步实时气象…';
      pillMeta.title = '正在同步实时气象';
    } else if (isFiniteNumber(w.minTemp) && isFiniteNumber(w.maxTemp)) {
      const lo = Math.round(Number(w.minTemp));
      const hi = Math.round(Number(w.maxTemp));
      pillRangeEl.textContent = `今日 ${lo}° ~ ${hi}°`;
      const extraBits = [`体感 ${feelsText}`, `湿度 ${humText}`];
      if (w.offline && hasTemp && w.updatedAt) extraBits.push(`缓存 ${formatTimeHHMM(w.updatedAt)}`);
      pillMeta.title = `今日 ${lo}° ~ ${hi}° · ${extraBits.join(' · ')}（悬停查看详情）`;
    } else {
      pillRangeEl.textContent = `体感 ${feelsText} · 湿度 ${humText}`;
      pillMeta.title = `体感 ${feelsText} · 湿度 ${humText}（悬停查看详情）`;
    }

    // Expanded card inline 5-day forecast list
    forecastList.replaceChildren();
    w.daily.forEach((day, idx) => {
      const li = document.createElement('li');
      li.className = idx >= 2 ? 'weather-forecast-item hide-when-compact' : 'weather-forecast-item';
      li.dataset.dayIndex = String(idx);

      const dLabel = document.createElement('span');
      dLabel.className = 'wf-day';
      dLabel.textContent = day.label;

      const dIconWrap = createMiniWeatherIcon(day.iconKey, day.icon, 'wf-icon-wrap', 'wf-icon-img', 18);

      const dRange = document.createElement('span');
      dRange.className = 'wf-range tabular-nums';
      const lo = isFiniteNumber(day.min) ? `${Math.round(Number(day.min))}°` : '--';
      const hi = isFiniteNumber(day.max) ? `${Math.round(Number(day.max))}°` : '--';
      dRange.textContent = `${lo} / ${hi}`;

      li.append(dLabel, dIconWrap, dRange);
      forecastList.appendChild(li);
    });

    if (isPopoverOpen(detailPopover)) {
      renderDetailPopoverContent(w);
    }
  }

  const unsubWeather = weatherHub.subscribe?.((nextW) => {
    if (!disposed) renderWeather(nextW);
  });

  // Boot weatherHub immediately on widget mount (idempotent) so weather never waits 2s for idle callback
  weatherHub.init?.();
  renderWeather(weatherHub.getState?.());

  return {
    update() {
      renderWeather(weatherHub.getState?.());
    },
    destroy() {
      disposed = true;
      clearHoverTimers();
      window.clearTimeout(searchTimer);
      editModeObserver?.disconnect();
      unsubWeather?.();
      ac.abort();
      cleanCityPos?.();
      cleanDetailPos?.();
      if (supportsAnchorName) {
        surfaceEl.style.removeProperty('anchor-name');
      }
      widgetEl?.classList?.remove('is-detail-open');
      containerEl.replaceChildren();
    },
  };
}
