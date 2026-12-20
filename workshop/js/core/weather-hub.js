/**
 * workshop/js/core/weather-hub.js
 * China-resilient real-time weather service:
 *  - Zero-stall boot: renders immediately from 30min SWR cache (`xsl_weather_cache_v2`) or instant
 *    default fallback city (`苏州` / cached IP city / stored manual city) — NEVER blocks on IP geo!
 *  - Auto IP Geolocation (`mode === 'auto'`):
 *      - Uses cached IP city (`xsl_ip_geo_cache_v2`, 24h TTL) when fresh
 *      - Silent CORS-friendly `https://get.geojs.io/v1/ip/geo.json` (2500ms timeout) with silent fallback
 *        to `苏州` (zero broken CORS/network endpoints on boot)
 *      - On cold start, kicks off Open-Meteo for default city immediately while upgrading to IP city in background
 *  - Open-Meteo `/v1/forecast` & `/v1/search` with calibrated `6500ms` timeout, 30min SWR
 *  - `navigator.locks` cross-tab dedup + visibility pause + 2-failure 15min silent circuit breaker
 *  - Dispatches `xsl-weather-updated` for physical LightingEngine coupling
 */

import { BUILTIN_CN_CITIES as PRESET_CN_CITIES, findBuiltinCity } from '#core/presets';
import { store, safeGetStorage, safeSetStorage } from '#core/store';

export const BUILTIN_CN_CITIES = PRESET_CN_CITIES;

const IP_GEO_CACHE_KEY = 'xsl_ip_geo_cache_v2';
const WEATHER_CACHE_KEY = 'xsl_weather_cache_v2';
const POLL_LOCK_KEY = 'xsl_weather_inflight_v2';

const IP_GEO_TTL_MS = 24 * 60 * 60 * 1000;
const WEATHER_SWR_TTL_MS = 30 * 60 * 1000;
const CIRCUIT_OPEN_MS = 15 * 60 * 1000;
const GEOJS_TIMEOUT_MS = 2500;
const OPEN_METEO_TIMEOUT_MS = 6500;

const DEFAULT_FALLBACK_CITY = Object.freeze({
  name: '苏州',
  admin1: '江苏',
  lat: 31.2989,
  lon: 120.5853,
  isDefaultFallback: true,
  source: 'fallback',
});

/**
 * Map WMO weather code to LightingEngine's 5 physical optical states:
 * `0-1 -> clear`, `2-3 -> cloudy`, `45-48 -> mist`, `51-67/80-82/95-99 -> rain`, `71-77/85-86 -> snow`.
 */
export function mapWmoToOptical(code) {
  const n = Number(code);
  if (!Number.isFinite(n)) return 'clear';
  if (n === 0 || n === 1) return 'clear';
  if (n === 2 || n === 3) return 'cloudy';
  if (n === 45 || n === 48) return 'mist';
  if ((n >= 71 && n <= 77) || n === 85 || n === 86) return 'snow';
  if ((n >= 51 && n <= 67) || (n >= 80 && n <= 82) || (n >= 95 && n <= 99)) return 'rain';
  return 'clear';
}

export function describeWmoCode(code, isDay = 1) {
  const n = Number(code);
  const optical = mapWmoToOptical(n);
  if (n === 0) return { icon: isDay ? '☀️' : '🌙', text: '晴朗', optical, tip: '阳光明媚，向阳生长，保持好心情 🌻' };
  if (n === 1) return { icon: isDay ? '🌤️' : '🌙', text: '晴间多云', optical, tip: '微风不燥，适合专心做事或听首歌 🍃' };
  if (n === 2) return { icon: '⛅', text: '多云', optical, tip: '云淡风轻，光影温柔正好 ⛅' };
  if (n === 3) return { icon: '☁️', text: '阴天', optical, tip: '云层遮阳，清凉惬意适合静心 ☁️' };
  if (n === 45 || n === 48) return { icon: '🌫️', text: '薄雾', optical, tip: '林间雾气朦胧，外出注意慢行 🌫️' };
  if (n >= 51 && n <= 57) return { icon: '🌦️', text: '毛毛雨', optical, tip: '细雨润草木，出门备把晴雨伞 🌂' };
  if (n >= 61 && n <= 65) return { icon: '🌧️', text: '降雨', optical, tip: '窗外雨声淅沥，泡杯热茶听首歌吧 🌧️' };
  if (n === 66 || n === 67) return { icon: '🌧️', text: '冻雨', optical, tip: '路面湿滑，外出一定注意防滑保暖 🧣' };
  if ((n >= 71 && n <= 77) || n === 85 || n === 86) return { icon: '❄️', text: '降雪', optical, tip: '雪花漫天，添衣保暖欣赏冬景 ❄️' };
  if (n >= 80 && n <= 82) return { icon: '🌦️', text: '阵雨', optical, tip: '阵雨说来就来，记得随手带伞哦 ☂️' };
  if (n >= 95 && n <= 99) return { icon: '⛈️', text: '雷阵雨', optical, tip: '雷雨天气，尽量留在室内注意安全 ⚡' };
  return { icon: '🌤️', text: '晴好', optical, tip: '草木有情，今天也是美好的一天 🌿' };
}

const WEEKDAY_LABELS = Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);

export function describeUvIndex(uv) {
  if (uv == null || uv === '' || !Number.isFinite(Number(uv))) return '';
  const n = Number(uv);
  if (n <= 2) return '弱';
  if (n <= 5) return '中等';
  if (n <= 7) return '较强';
  if (n <= 10) return '强';
  return '极强';
}

function formatDailyLabel(dateStr, index) {
  if (index === 0) return '今天';
  if (index === 1) return '明天';
  if (index === 2) return '后天';
  const d = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(d.getTime())) return String(dateStr || '');
  return WEEKDAY_LABELS[d.getDay()];
}

function toFiniteOrNull(val) {
  if (val == null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function windDegToCn(deg) {
  const dirs = ['北风', '东北风', '东风', '东南风', '南风', '西南风', '西风', '西北风'];
  const n = Number(deg);
  if (!Number.isFinite(n)) return '微风';
  return dirs[Math.round(((n % 360) + 360) % 360 / 45) % 8];
}

function createTimeoutFetch(url, timeoutMs, opts = {}) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return fetch(url, { ...opts, signal: AbortSignal.timeout(timeoutMs) });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...opts, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function withCrossTabLock(lockName, taskFn) {
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    return navigator.locks.request(lockName, { ifAvailable: true }, async (lock) => {
      if (!lock) return { skipped: true };
      return taskFn();
    });
  }
  // Fallback 8s localStorage lease
  const leaseKey = `${POLL_LOCK_KEY}_${lockName}`;
  const now = Date.now();
  try {
    const raw = safeGetStorage(leaseKey);
    if (raw && Number(raw) > now) return { skipped: true };
    safeSetStorage(leaseKey, String(now + 8000));
  } catch (_) {}
  try {
    return await taskFn();
  } finally {
    try {
      safeSetStorage(leaseKey, '0');
    } catch (_) {}
  }
}

function coordKey(lat, lon) {
  return `${Number(lat).toFixed(2)},${Number(lon).toFixed(2)}`;
}

function readJsonCache(key) {
  const raw = safeGetStorage(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return null;
  }
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestBuiltinCity(lat, lon, maxKm = 55) {
  let best = null;
  let bestDist = maxKm;
  for (const city of BUILTIN_CN_CITIES) {
    const d = haversineKm(lat, lon, city.lat, city.lon);
    if (d < bestDist) {
      bestDist = d;
      best = city;
    }
  }
  return best ? { name: best.name, admin1: best.admin1, lat: best.lat, lon: best.lon } : null;
}

async function geocodeSingleCity(name) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&language=zh&count=1`;
  const res = await createTimeoutFetch(url, OPEN_METEO_TIMEOUT_MS, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`Geocode HTTP ${res.status}`);
  const data = await res.json();
  const hit = Array.isArray(data?.results) ? data.results[0] : null;
  if (!hit || !Number.isFinite(hit.latitude) || !Number.isFinite(hit.longitude)) return null;
  return {
    name: hit.name || name,
    admin1: hit.admin1 || hit.country || '',
    lat: Number(hit.latitude),
    lon: Number(hit.longitude),
  };
}

/**
 * Fast, CORS-clean Auto IP Geolocation with strict 2500ms timeout and silent fallback.
 * Never blocks initial weather render and never hits broken CORS endpoints.
 */
async function resolveAutoIpCity({ force = false } = {}) {
  const cached = readJsonCache(IP_GEO_CACHE_KEY);
  if (!force && cached && Number.isFinite(cached.lat) && Number.isFinite(cached.lon) && (Date.now() - (cached.ts || 0)) < IP_GEO_TTL_MS) {
    return cached;
  }

  // CORS-friendly fast IP geolocation (2500ms timeout)
  try {
    const res = await createTimeoutFetch('https://get.geojs.io/v1/ip/geo.json', GEOJS_TIMEOUT_MS, {
      headers: { accept: 'application/json' },
    });
    if (res.ok) {
      const json = await res.json();
      const lat = Number(json?.latitude);
      const lon = Number(json?.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const rawCity = String(json.city || json.region || '').trim();
        const builtin = findBuiltinCity(rawCity) || findNearestBuiltinCity(lat, lon, 50);
        const entry = {
          name: builtin ? builtin.name : (rawCity || DEFAULT_FALLBACK_CITY.name),
          admin1: builtin ? builtin.admin1 : String(json.region || json.country || ''),
          lat,
          lon,
          source: 'geojs',
          isAutoIp: true,
          isDefaultFallback: false,
          ts: Date.now(),
        };
        safeSetStorage(IP_GEO_CACHE_KEY, JSON.stringify(entry));
        return entry;
      }
    }
  } catch (_) {}

  // Reuse slightly stale cached IP city if available, else instant default fallback (苏州)
  if (cached && Number.isFinite(cached.lat) && Number.isFinite(cached.lon)) {
    return { ...cached, isAutoIp: true };
  }
  return { ...DEFAULT_FALLBACK_CITY, isAutoIp: true, ts: Date.now() };
}

function getInstantInitialCity() {
  const pref = store.getState()?.userData?.weatherCity || { mode: 'auto', name: '', lat: null, lon: null };
  if (pref.mode === 'manual' && pref.name) {
    if (Number.isFinite(Number(pref.lat)) && Number.isFinite(Number(pref.lon))) {
      return {
        name: pref.name,
        admin1: pref.admin1 || '',
        lat: Number(pref.lat),
        lon: Number(pref.lon),
        isAutoIp: false,
        isDefaultFallback: false,
      };
    }
    const builtin = findBuiltinCity(pref.name);
    if (builtin) return { ...builtin, isAutoIp: false, isDefaultFallback: false };
  }

  const cachedIp = readJsonCache(IP_GEO_CACHE_KEY);
  if (cachedIp && Number.isFinite(cachedIp.lat) && Number.isFinite(cachedIp.lon)) {
    return { ...cachedIp, isAutoIp: true };
  }

  if (pref?.cachedCityHint) {
    const hintCity = findBuiltinCity(pref.cachedCityHint);
    if (hintCity) return { ...hintCity, isAutoIp: true, isDefaultFallback: false };
  }

  return { ...DEFAULT_FALLBACK_CITY, isAutoIp: true };
}

// ===== WeatherHub Singleton State =====
let initialized = false;
let pollTimer = null;
let consecutiveFails = 0;
let circuitOpenUntil = 0;
let bgGeoInflight = false;

let state = {
  loading: false,
  offline: false,
  stale: false,
  cityMode: 'auto', // 'auto' | 'manual'
  city: { ...DEFAULT_FALLBACK_CITY, isAutoIp: true },
  opticalState: 'clear',
  weather: null,
  updatedAt: 0,
  error: '',
};

const subscribers = new Set();

function emitWeatherUpdate(dispatchGlobalEvent = true) {
  const snapshot = { ...state, city: { ...state.city } };
  for (const fn of subscribers) {
    try {
      fn(snapshot);
    } catch (err) {
      console.warn('[WeatherHub] subscriber error:', err);
    }
  }
  if (dispatchGlobalEvent && typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent('xsl-weather-updated', {
        detail: {
          opticalState: snapshot.opticalState,
          weather: snapshot.weather,
          city: snapshot.city,
          offline: snapshot.offline,
        },
      })
    );
  }
}

function hydrateFromCache(targetCity) {
  const cached = readJsonCache(WEATHER_CACHE_KEY);
  if (!cached || !cached.weather) return null;
  if (targetCity && Number.isFinite(targetCity.lat) && Number.isFinite(targetCity.lon)) {
    if (cached.coordKey && cached.coordKey !== coordKey(targetCity.lat, targetCity.lon)) {
      return null;
    }
  }
  return cached;
}

async function fetchOpenMeteoForecast(city) {
  const lat = Number(city.lat);
  const lon = Number(city.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('Invalid coordinates');
  }

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m,is_day,uv_index,cloud_cover,surface_pressure,precipitation` +
    `&hourly=temperature_2m,weather_code,precipitation_probability&forecast_hours=12` +
    `&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max,precipitation_probability_max` +
    `&timezone=auto&forecast_days=5`;

  const res = await createTimeoutFetch(url, OPEN_METEO_TIMEOUT_MS, {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = await res.json();
  const cur = data?.current;
  const dailyData = data?.daily;
  const hourlyData = data?.hourly;
  if (!cur) throw new Error('Missing current weather payload');

  const code = Number(cur.weather_code ?? 0);
  const isDay = cur.is_day !== 0 ? 1 : 0;
  const desc = describeWmoCode(code, isDay);
  const tempC = Math.round(Number(cur.temperature_2m ?? 20));
  const feelsC = Math.round(Number(cur.apparent_temperature ?? tempC));
  const humidity = Math.round(Number(cur.relative_humidity_2m ?? 50));
  const windKmh = Math.round(Number(cur.wind_speed_10m ?? 0));
  const windDir = windDegToCn(cur.wind_direction_10m);

  const rawUv = toFiniteOrNull(cur.uv_index);
  const uvIndex = rawUv != null ? Math.round(rawUv) : null;
  const uvLabel = describeUvIndex(uvIndex);
  const rawCloud = toFiniteOrNull(cur.cloud_cover);
  const cloudCover = rawCloud != null ? Math.round(rawCloud) : null;
  const rawPressure = toFiniteOrNull(cur.surface_pressure);
  const pressure = rawPressure != null ? Math.round(rawPressure) : null;
  const rawPrecip = toFiniteOrNull(cur.precipitation);
  const precipitation = rawPrecip != null ? Number(rawPrecip.toFixed(1)) : null;

  const hourly = [];
  if (hourlyData && Array.isArray(hourlyData.time) && hourlyData.time.length > 0) {
    const step = hourlyData.time.length > 6 ? 2 : 1;
    for (let i = 0; i < hourlyData.time.length && hourly.length < 6; i += step) {
      const timeStr = String(hourlyData.time[i] || '');
      const timeLabel = timeStr.length >= 16 ? timeStr.slice(11, 16) : timeStr;
      const hourNum = Number(timeLabel.slice(0, 2));
      const slotIsDay = Number.isFinite(hourNum) ? (hourNum >= 6 && hourNum < 19 ? 1 : 0) : isDay;
      const hCode = Number(hourlyData.weather_code?.[i] ?? code);
      const hDesc = describeWmoCode(hCode, slotIsDay);
      const hTemp = Math.round(Number(hourlyData.temperature_2m?.[i] ?? tempC));
      const rawProb = toFiniteOrNull(hourlyData.precipitation_probability?.[i]);
      const precipProb = rawProb != null ? Math.round(rawProb) : 0;
      hourly.push({
        time: timeStr,
        timeLabel,
        temp: hTemp,
        code: hCode,
        icon: hDesc.icon,
        desc: hDesc.text,
        precipProb,
        isDay: Boolean(slotIsDay),
      });
    }
  }

  const daily = [];
  if (dailyData && Array.isArray(dailyData.time)) {
    for (let i = 0; i < Math.min(5, dailyData.time.length); i++) {
      const dateStr = dailyData.time[i];
      const fCode = Number(dailyData.weather_code?.[i] ?? code);
      const fDesc = describeWmoCode(fCode, 1);
      const minVal = Math.round(Number(dailyData.temperature_2m_min?.[i] ?? tempC));
      const maxVal = Math.round(Number(dailyData.temperature_2m_max?.[i] ?? tempC));
      const rawProbMax = toFiniteOrNull(dailyData.precipitation_probability_max?.[i]);
      const precipProbMax = rawProbMax != null ? Math.round(rawProbMax) : 0;
      const rawUvMax = toFiniteOrNull(dailyData.uv_index_max?.[i]);
      const uvMax = rawUvMax != null ? Math.round(rawUvMax) : null;
      daily.push({
        date: dateStr,
        label: formatDailyLabel(dateStr, i),
        min: minVal,
        max: maxVal,
        minTemp: minVal,
        maxTemp: maxVal,
        code: fCode,
        icon: fDesc.icon,
        desc: fDesc.text,
        text: fDesc.text,
        sunrise: typeof dailyData.sunrise?.[i] === 'string' ? dailyData.sunrise[i].slice(11, 16) : '--:--',
        sunset: typeof dailyData.sunset?.[i] === 'string' ? dailyData.sunset[i].slice(11, 16) : '--:--',
        precipProbMax,
        uvMax,
      });
    }
  }

  const now = Date.now();
  return {
    cityName: city.name,
    city: city.name,
    tempC,
    temp: tempC,
    feelsC,
    apparent: feelsC,
    humidity,
    windKmh,
    windSpeed: windKmh,
    windDir,
    windText: `${windDir} ${windKmh}km/h`,
    wmoCode: code,
    code,
    isDay: Boolean(isDay),
    opticalState: desc.optical,
    icon: desc.icon,
    descText: desc.text,
    desc: desc.text,
    tip: desc.tip,
    minTemp: daily[0]?.minTemp ?? tempC,
    maxTemp: daily[0]?.maxTemp ?? tempC,
    sunrise: daily[0]?.sunrise ?? '--:--',
    sunset: daily[0]?.sunset ?? '--:--',
    uvIndex,
    uvLabel,
    cloudCover,
    pressure,
    precipitation,
    hourly,
    daily,
    forecast: daily,
    updatedAt: now,
  };
}

async function resolveTargetCity({ forceGeo = false } = {}) {
  const pref = store.getState()?.userData?.weatherCity || { mode: 'auto', name: '', lat: null, lon: null };
  state.cityMode = pref.mode === 'manual' ? 'manual' : 'auto';

  if (state.cityMode === 'manual' && pref.name) {
    if (Number.isFinite(Number(pref.lat)) && Number.isFinite(Number(pref.lon))) {
      return {
        name: pref.name,
        admin1: pref.admin1 || '',
        lat: Number(pref.lat),
        lon: Number(pref.lon),
        isAutoIp: false,
      };
    }
    const builtin = findBuiltinCity(pref.name);
    if (builtin) {
      store.updateSlice('userData.weatherCity', { mode: 'manual', ...builtin }, { silent: true });
      return { ...builtin, isAutoIp: false };
    }
    try {
      const geo = await geocodeSingleCity(pref.name);
      if (geo) {
        store.updateSlice('userData.weatherCity', { mode: 'manual', ...geo }, { silent: true });
        return { ...geo, isAutoIp: false };
      }
    } catch (_) {}
    return { ...DEFAULT_FALLBACK_CITY, name: pref.name, isAutoIp: false };
  }

  return resolveAutoIpCity({ force: forceGeo });
}

function scheduleBackgroundAutoIpUpgrade(fallbackCity) {
  if (bgGeoInflight || state.cityMode !== 'auto') return;
  const cachedIp = readJsonCache(IP_GEO_CACHE_KEY);
  if (cachedIp && Number.isFinite(cachedIp.lat) && (Date.now() - (cachedIp.ts || 0)) < IP_GEO_TTL_MS) {
    return;
  }
  bgGeoInflight = true;
  resolveAutoIpCity({ force: false })
    .then((detected) => {
      if (state.cityMode !== 'auto' || !detected || detected.isDefaultFallback) return;
      const sameCoord =
        coordKey(detected.lat, detected.lon) === coordKey(fallbackCity.lat, fallbackCity.lon);
      if (!sameCoord || detected.name !== fallbackCity.name) {
        state.city = detected;
        emitWeatherUpdate(false);
        weatherHub.refresh({ force: true, skipGeo: true });
      }
    })
    .catch(() => {})
    .finally(() => {
      bgGeoInflight = false;
    });
}

function schedulePolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  pollTimer = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    weatherHub.refresh({ force: false });
  }, WEATHER_SWR_TTL_MS);
}

export const weatherHub = {
  mapWmoToOptical,

  init() {
    if (initialized) return this.getState();
    initialized = true;

    // Warm-start immediately from 30min SWR cache or instant fallback/stored city (0-wait UI!)
    const cached = readJsonCache(WEATHER_CACHE_KEY);
    if (cached && cached.weather) {
      state.city = cached.city || getInstantInitialCity();
      state.cityMode = store.getState()?.userData?.weatherCity?.mode === 'manual' ? 'manual' : 'auto';
      state.weather = cached.weather;
      state.opticalState = cached.weather.opticalState || 'clear';
      state.updatedAt = cached.updatedAt || 0;
      state.stale = (Date.now() - state.updatedAt) >= WEATHER_SWR_TTL_MS;
      emitWeatherUpdate(true);
    } else {
      const pref = store.getState()?.userData?.weatherCity;
      state.cityMode = pref?.mode === 'manual' ? 'manual' : 'auto';
      state.city = getInstantInitialCity();
      emitWeatherUpdate(false);
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          if (pollTimer) {
            clearInterval(pollTimer);
            pollTimer = null;
          }
        } else {
          schedulePolling();
          const age = Date.now() - (state.updatedAt || 0);
          if (age >= WEATHER_SWR_TTL_MS) {
            this.refresh({ force: false });
          }
        }
      });
    }

    schedulePolling();
    // Kick off non-blocking SWR refresh
    this.refresh({ force: false });
    return this.getState();
  },

  getState() {
    return { ...state, city: { ...state.city } };
  },

  async refresh({ force = false, skipGeo = false } = {}) {
    // Respect 15min silent circuit breaker unless user manually forced refresh
    if (!force && circuitOpenUntil > Date.now()) {
      state.offline = true;
      emitWeatherUpdate(false);
      return this.getState();
    }

    const pref = store.getState()?.userData?.weatherCity || { mode: 'auto' };
    state.cityMode = pref.mode === 'manual' ? 'manual' : 'auto';

    let city;
    if (skipGeo) {
      city = state.city && Number.isFinite(Number(state.city.lat)) ? state.city : getInstantInitialCity();
    } else if (!force && state.cityMode === 'auto' && !state.weather) {
      // Cold-start fast path: fetch Open-Meteo immediately for instant city (cached IP / 苏州),
      // while upgrading to live IP geolocation in parallel so widget NEVER stalls on `--°`!
      city = getInstantInitialCity();
      scheduleBackgroundAutoIpUpgrade(city);
    } else {
      city = await resolveTargetCity({ forceGeo: force && state.cityMode === 'auto' });
    }
    state.city = city;

    const cached = hydrateFromCache(city);
    if (cached) {
      const age = Date.now() - (cached.updatedAt || 0);
      const hasEnrichedFields =
        Array.isArray(cached.weather?.hourly) && Array.isArray(cached.weather?.daily);
      state.weather = cached.weather;
      state.opticalState = cached.weather.opticalState || 'clear';
      state.updatedAt = cached.updatedAt || 0;
      state.stale = age >= WEATHER_SWR_TTL_MS || !hasEnrichedFields;
      if (!force && hasEnrichedFields && age < WEATHER_SWR_TTL_MS) {
        state.loading = false;
        state.offline = false;
        emitWeatherUpdate(true);
        return this.getState();
      }
    }

    state.loading = true;
    emitWeatherUpdate(false);

    const runFetch = async () => {
      try {
        const weather = await fetchOpenMeteoForecast(city);
        consecutiveFails = 0;
        circuitOpenUntil = 0;
        const now = Date.now();
        state.weather = weather;
        state.opticalState = weather.opticalState;
        state.updatedAt = now;
        state.loading = false;
        state.offline = false;
        state.stale = false;
        state.error = '';

        safeSetStorage(
          WEATHER_CACHE_KEY,
          JSON.stringify({
            coordKey: coordKey(city.lat, city.lon),
            city,
            weather,
            updatedAt: now,
          })
        );
        emitWeatherUpdate(true);
      } catch (err) {
        consecutiveFails += 1;
        if (consecutiveFails >= 2) {
          circuitOpenUntil = Date.now() + CIRCUIT_OPEN_MS;
        }
        state.loading = false;
        state.offline = true;
        state.stale = true;
        state.error = err?.message || '天气服务暂不可用';
        emitWeatherUpdate(false);
      }
    };

    if (force) {
      await runFetch();
    } else {
      const lockRes = await withCrossTabLock('xsl-poll-weather', runFetch);
      if (lockRes && lockRes.skipped) {
        state.loading = false;
        const freshCached = hydrateFromCache(city);
        if (freshCached) {
          state.weather = freshCached.weather;
          state.opticalState = freshCached.weather.opticalState || 'clear';
          state.updatedAt = freshCached.updatedAt || 0;
          state.stale = false;
        }
        emitWeatherUpdate(false);
      }
    }
    return this.getState();
  },

  async setManualCity(cityObj) {
    if (!cityObj || !cityObj.name) return this.getState();
    const name = String(cityObj.name).trim().slice(0, 40);
    let lat = cityObj.lat != null ? Number(cityObj.lat) : null;
    let lon = cityObj.lon != null ? Number(cityObj.lon) : null;
    let admin1 = String(cityObj.admin1 || '').trim();

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      const hit = findBuiltinCity(name);
      if (hit) {
        lat = hit.lat;
        lon = hit.lon;
        admin1 = hit.admin1;
      } else {
        try {
          const geo = await geocodeSingleCity(name);
          if (geo) {
            lat = geo.lat;
            lon = geo.lon;
            admin1 = geo.admin1;
          }
        } catch (_) {}
      }
    }

    store.updateSlice('userData.weatherCity', {
      mode: 'manual',
      name,
      admin1,
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
    });
    consecutiveFails = 0;
    circuitOpenUntil = 0;
    return this.refresh({ force: true });
  },

  async setAutoIpMode() {
    store.updateSlice('userData.weatherCity', {
      mode: 'auto',
      name: '',
      lat: null,
      lon: null,
    });
    consecutiveFails = 0;
    circuitOpenUntil = 0;
    return this.refresh({ force: true });
  },

  /**
   * User-click-ONLY browser geolocation with strict 4s hard timeout.
   */
  requestBrowserGeolocation() {
    return new Promise((resolve, reject) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        reject(new Error('当前浏览器不支持地理定位'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          const lat = Number(pos.coords.latitude.toFixed(4));
          const lon = Number(pos.coords.longitude.toFixed(4));
          const nearest = findNearestBuiltinCity(lat, lon, 45);
          const city = nearest
            ? { name: nearest.name, admin1: nearest.admin1, lat, lon }
            : { name: '当前位置', admin1: '', lat, lon };
          const updated = await this.setManualCity(city);
          resolve(updated);
        },
        (err) => {
          reject(new Error(err?.code === 1 ? '已取消定位权限' : '浏览器定位超时或不可用'));
        },
        { enableHighAccuracy: false, timeout: 4000, maximumAge: 300_000 }
      );
    });
  },

  /**
   * Search cities: instant 0-RTT match in `BUILTIN_CN_CITIES` + Open-Meteo Geocoding augmentation.
   */
  async searchCities(query) {
    const q = String(query || '').trim();
    if (!q) return BUILTIN_CN_CITIES.slice(0, 12).map(({ name, admin1, lat, lon }) => ({ name, admin1, lat, lon }));

    const lower = q.toLowerCase();
    const cleaned = q.replace(/(市|省)$/u, '');
    const results = [];
    const seen = new Set();

    const pushUnique = (item) => {
      const key = `${item.name}|${item.admin1 || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      results.push({
        name: item.name,
        admin1: item.admin1 || '',
        lat: Number(item.lat),
        lon: Number(item.lon),
      });
    };

    for (const c of BUILTIN_CN_CITIES) {
      const matchCn = c.name.includes(cleaned) || c.admin1.includes(cleaned);
      const matchAlias = c.aliases && c.aliases.some((a) => a.includes(lower));
      if (matchCn || matchAlias) pushUnique(c);
    }

    if (q.length >= 2 && results.length < 5) {
      try {
        const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&language=zh&count=6`;
        const res = await createTimeoutFetch(url, OPEN_METEO_TIMEOUT_MS, { headers: { accept: 'application/json' } });
        if (res.ok) {
          const data = await res.json();
          if (Array.isArray(data?.results)) {
            for (const hit of data.results) {
              if (!Number.isFinite(hit.latitude) || !Number.isFinite(hit.longitude)) continue;
              pushUnique({
                name: hit.name,
                admin1: hit.admin1 || hit.country || '',
                lat: hit.latitude,
                lon: hit.longitude,
              });
            }
          }
        }
      } catch (_) {}
    }

    return results.slice(0, 10);
  },

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  },
};
