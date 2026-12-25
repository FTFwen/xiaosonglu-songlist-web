/**
 * js/lighting.js
 * 小松绿主站桌面端自然光影系统 (Flagship Desktop-Only Circadian Lighting System)
 *
 * 架构职责：
 * 1. 严格桌面精细指针门禁：(min-width: 769px) and (hover: hover) and (pointer: fine)
 *    手机端 / 触屏粗指针零 DOM 挂载、零 RAF、零冗余监听；视口动态切换支持无痕拆建。
 * 2. 昼夜四态自动节律时钟（晨露 / 晴午 / 暮金 / 林夜）与单定时器边界精准切换 + 跨标签同步。
 * 3. 与节日皮肤（圣诞 / 中秋）零冲突让位协议：让位时移除 data-lighting-time、不触碰 color-scheme、
 *    立即终止 RAF 并清空画布，退回常态时无缝衔接。
 * 4. 双画布单主控 RAF 离屏精灵粒子与微交互系统（#xslLightingCanvas 底层氛围 + #xslLightingFxCanvas
 *    顶层光标星尘与点击水纹，闲置零绘制；零逐帧 shadowBlur / createRadialGradient，四态外翼动态贴合，
 *    含晨露水珠/蒲公英绒絮/木漏日光斑/松针/3D 翻飞落叶/单双矢量音符/流星/周期清风飞絮/双色萤火虫，
 *    脉动 <= 0.256Hz 严格符合 WCAG 2.3.1，滚动/后台/减动效/静态/让位立即硬停）。
 * 5. 克制指针高光边缘（仅主玻璃壳体，单 rAF 节流）与播放条（主站 / 按钮墙 / 跨页续播条）.is-playing 暖漫反射同步。
 * 6. 统一「光影与皮肤中心」弹出槽控件（#lightingPopoverSlot）与 window.XSLLighting 公共接口。
 */

(function () {
  'use strict';

  if (window.XSLLighting) return;

  const DESKTOP_MEDIA_QUERY = '(min-width: 769px) and (hover: hover) and (pointer: fine)';
  const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
  const STORAGE_KEY = 'xsl_lighting_pref_v2';

  const VALID_MODES = new Set(['auto', 'manual']);
  const VALID_PHASES = new Set(['dawn', 'noon', 'sunset', 'night']);
  const VALID_MOTIONS = new Set(['dynamic', 'static']);

  const DEFAULT_PREF = Object.freeze({
    mode: 'auto',
    time: 'noon',
    motion: 'dynamic'
  });

  // 昼夜四态本地时钟边界（分钟）：05:30 / 09:00 / 16:30 / 19:30
  const PHASE_BOUNDARIES = [
    { h: 5, m: 30 },
    { h: 9, m: 0 },
    { h: 16, m: 30 },
    { h: 19, m: 30 }
  ];

  const PHASE_META = {
    dawn: {
      id: 'dawn',
      label: '晨露',
      icon: '🌅',
      triggerLabel: '光影 · 晨露',
      desc: '05:30–08:59'
    },
    noon: {
      id: 'noon',
      label: '晴午',
      icon: '🌿',
      triggerLabel: '光影 · 晴午',
      desc: '09:00–16:29'
    },
    sunset: {
      id: 'sunset',
      label: '暮金',
      icon: '🌇',
      triggerLabel: '光影 · 暮金',
      desc: '16:30–19:29'
    },
    night: {
      id: 'night',
      label: '林夜',
      icon: '🌙',
      triggerLabel: '光影 · 林夜',
      desc: '19:30–05:29'
    }
  };

  const PHASE_CHOICES = [
    { id: 'auto', label: '自动', icon: '🕒', title: '按本地时间自动切换晨露、晴午、暮金与林夜' },
    { id: 'dawn', label: '晨露', icon: '🌅', title: '切换为晨露光影（05:30–08:59）' },
    { id: 'noon', label: '晴午', icon: '🌿', title: '切换为晴午光影（09:00–16:29）' },
    { id: 'sunset', label: '暮金', icon: '🌇', title: '切换为暮金光影（16:30–19:29）' },
    { id: 'night', label: '林夜', icon: '🌙', title: '切换为林夜光影（19:30–05:29）' }
  ];

  // 仅对主玻璃壳体启用 1px 方向高光边缘指针微光（严禁触及 .song-item / .sound-btn / .results .card 等密集列表卡片）
  const GLASS_SHELL_SELECTOR = [
    '.header',
    '.tabs',
    '.sticky-toolbar .controls-card',
    '.history-toolbar',
    '.favorites-toolbar',
    '.filter-card',
    '.player-bar',
    '.songlist-panel',
    '.playlist-panel',
    '.modal',
    '.dialog',
    '.picker-panel',
    '.timer-popover',
    '.action-panel',
    '.rating-pop',
    '.listen-together-dialog',
    '.skin-popover-menu',
    '.fortune-card',
    '.banner',
    '.player-card',
    '.admin-panel .admin-card',
    '.edit-float',
    '.masthead',
    '.filters',
    '#submission-dialog',
    '.cross-page-song-player'
  ].join(', ');

  // 顶层微互动画布 (#xslLightingFxCanvas) 四态清晰柔光光学样式（亲近自然、零硬线外圈、和纸卡面与暗翼双端通透可见）
  const FX_PHASE_STYLE = Object.freeze({
    dawn: {
      primaryHex: '#3f7f92',                // 秘色青
      secondaryHex: '#df8542',              // 暖杏桃
      starUseSecondary: true,
      rippleOuter: 'rgba(63, 127, 146, ',   // #3f7f92 秘色青
      rippleInner: 'rgba(223, 133, 66, ',   // #df8542 暖杏桃
      outerAlpha: 0.42,
      innerAlpha: 0.32,
      bloomAlpha: 0.21,
      sparkleDotAlpha: [0.52, 0.62],
      sparkleCrossAlpha: [0.54, 0.64],
      clickMoteAlpha: [0.34, 0.42]
    },
    noon: {
      primaryHex: '#4d8036',                // 柳染抹茶
      secondaryHex: '#d49a1e',              // 晴蜜金
      starUseSecondary: true,
      rippleOuter: 'rgba(77, 128, 54, ',    // #4d8036 柳染抹茶
      rippleInner: 'rgba(212, 154, 30, ',   // #d49a1e 晴蜜金
      outerAlpha: 0.42,
      innerAlpha: 0.32,
      bloomAlpha: 0.21,
      sparkleDotAlpha: [0.52, 0.62],
      sparkleCrossAlpha: [0.54, 0.64],
      clickMoteAlpha: [0.34, 0.42]
    },
    sunset: {
      primaryHex: '#bd543c',                // 窑变陶红
      secondaryHex: '#e08a2a',              // 琥珀金
      starUseSecondary: true,
      rippleOuter: 'rgba(189, 84, 60, ',    // #bd543c 窑变陶红
      rippleInner: 'rgba(224, 138, 42, ',   // #e08a2a 琥珀金
      outerAlpha: 0.44,
      innerAlpha: 0.33,
      bloomAlpha: 0.22,
      sparkleDotAlpha: [0.54, 0.64],
      sparkleCrossAlpha: [0.55, 0.64],
      clickMoteAlpha: [0.35, 0.42]
    },
    night: {
      primaryHex: '#d49226',                // 暖灯金（燕麦和纸卡面清晰、深蓝夜翼温暖发光）
      secondaryHex: '#5a86b8',              // 月华靛银
      starUseSecondary: false,
      rippleOuter: 'rgba(90, 134, 184, ',   // #5a86b8 月华靛银
      rippleInner: 'rgba(212, 146, 38, ',   // #d49226 暖灯金
      outerAlpha: 0.42,
      innerAlpha: 0.32,
      bloomAlpha: 0.21,
      sparkleDotAlpha: [0.54, 0.64],
      sparkleCrossAlpha: [0.55, 0.64],
      clickMoteAlpha: [0.34, 0.42]
    }
  });

  // 四态丰富自然生态与微交互光学参数（单主控 RAF 驱动，全时段 <= 58 精灵/帧，脉动 <= 0.256Hz 严格符合 WCAG 2.3.1）
  const PARTICLE_SPECS = {
    dawn: {
      // 晨露 46 常驻 + 周期「晨风露芒」飞絮：14 晶莹晨露水珠 + 14 双景深秘色松针与嫩叶 + 10 晨露四角日芒 + 8 单双矢量音符
      dirX: 0.85,
      dirY: 0.53,
      dewdrops: {
        count: 14,
        minSize: 10,
        maxSize: 17,
        minSpeed: 5.5,
        maxSpeed: 11.5,
        swayAmp: 4.2,
        minAlpha: 0.36,
        maxAlpha: 0.74,
        // 4.8s–8.2s => <= 0.208Hz
        minPeriod: 4.8,
        maxPeriod: 8.2
      },
      foliage: {
        count: 14,
        needleCount: 5,
        farCount: 6,
        farMinSize: 12,
        farMaxSize: 17,
        nearMinSize: 17,
        nearMaxSize: 24,
        minSpeed: 10.0,
        maxSpeed: 19.0,
        swayAmp: 8.2,
        minAlpha: 0.42,
        maxAlpha: 0.76
      },
      glints: {
        count: 10,
        minSize: 12,
        maxSize: 21,
        minSpeed: 0.5,
        maxSpeed: 1.4,
        minAlpha: 0.30,
        maxAlpha: 0.78,
        // 4.6s–8.4s => <= 0.217Hz（严格 <= 0.22Hz）
        minPeriod: 4.6,
        maxPeriod: 8.4
      },
      notes: {
        count: 8,
        minSize: 13,
        maxSize: 19,
        beamedMinSize: 16,
        beamedMaxSize: 22,
        minSpeed: 7.0,
        maxSpeed: 12.5,
        swayAmp: 10.5,
        minAlpha: 0.34,
        maxAlpha: 0.64
      },
      flurry: {
        id: 'dawn-dew-flurry',
        minCooldown: 5.5,
        maxCooldown: 9.5,
        initMinCooldown: 2.4,
        initMaxCooldown: 4.2,
        minCount: 4,
        maxCount: 5,
        minDur: 2.4,
        maxDur: 3.2
      },
      fx: FX_PHASE_STYLE.dawn
    },
    noon: {
      // 晴午 48 常驻 + 周期「晴风松叶」飞絮：18 双景深柳染抹茶落叶与松针 + 12 木漏日虚焦光斑 + 10 晴光花粉与四角日芒 + 8 单双矢量音符
      dirX: 0.37,
      dirY: 0.93,
      foliage: {
        count: 18,
        needleCount: 7,
        farCount: 7,
        farMinSize: 12,
        farMaxSize: 17,
        nearMinSize: 17,
        nearMaxSize: 24,
        minSpeed: 11.0,
        maxSpeed: 21.5,
        swayAmp: 9.5,
        minAlpha: 0.44,
        maxAlpha: 0.78
      },
      bokeh: {
        count: 12,
        minSize: 26,
        maxSize: 46,
        minSpeed: 2.2,
        maxSpeed: 5.2,
        swayAmp: 4.5,
        minAlpha: 0.18,
        maxAlpha: 0.44,
        // 6.2s–10.5s => <= 0.161Hz
        minPeriod: 6.2,
        maxPeriod: 10.5
      },
      motes: {
        count: 6,
        minR: 2.0,
        maxR: 4.0,
        minSpeed: 6.5,
        maxSpeed: 12.5,
        swayAmp: 4.8,
        minAlpha: 0.34,
        maxAlpha: 0.66,
        minPeriod: 4.8,
        maxPeriod: 8.0,
        spriteScale: 4.8
      },
      glints: {
        count: 4,
        minSize: 12,
        maxSize: 19,
        minSpeed: 0.6,
        maxSpeed: 1.5,
        minAlpha: 0.32,
        maxAlpha: 0.66,
        // 4.6s–8.0s => <= 0.217Hz
        minPeriod: 4.6,
        maxPeriod: 8.0
      },
      notes: {
        count: 8,
        minSize: 13,
        maxSize: 19,
        beamedMinSize: 16,
        beamedMaxSize: 22,
        minSpeed: 7.5,
        maxSpeed: 13.0,
        swayAmp: 11.0,
        minAlpha: 0.34,
        maxAlpha: 0.64
      },
      flurry: {
        id: 'noon-komorebi-flurry',
        minCooldown: 6.5,
        maxCooldown: 11.0,
        initMinCooldown: 2.8,
        initMaxCooldown: 4.8,
        minCount: 5,
        maxCount: 6,
        minDur: 2.6,
        maxDur: 3.6
      },
      fx: FX_PHASE_STYLE.noon
    },
    sunset: {
      // 暮金 48 常驻 + 周期「暮风金絮」飞絮：16 逆光蒲公英绒絮 + 14 双景深秋枫杏叶与松针 + 12 暮金光斑与暖霞星火 + 6 单双矢量音符
      dirX: -0.79,
      dirY: 0.62,
      dandelions: {
        count: 16,
        farCount: 6,
        farMinSize: 18,
        farMaxSize: 23,
        nearMinSize: 23,
        nearMaxSize: 31,
        minSpeed: 9.0,
        maxSpeed: 16.5,
        swayAmp: 7.8,
        minAlpha: 0.42,
        maxAlpha: 0.80
      },
      foliage: {
        count: 14,
        needleCount: 5,
        farCount: 6,
        farMinSize: 12,
        farMaxSize: 17,
        nearMinSize: 17,
        nearMaxSize: 24,
        minSpeed: 10.5,
        maxSpeed: 20.0,
        swayAmp: 8.8,
        minAlpha: 0.44,
        maxAlpha: 0.78
      },
      bokeh: {
        count: 6,
        minSize: 26,
        maxSize: 46,
        minSpeed: 2.4,
        maxSpeed: 5.5,
        swayAmp: 4.5,
        minAlpha: 0.24,
        maxAlpha: 0.46,
        // 6.0s–10.0s => <= 0.167Hz
        minPeriod: 6.0,
        maxPeriod: 10.0
      },
      motes: {
        count: 4,
        minR: 2.0,
        maxR: 3.8,
        minSpeed: 6.0,
        maxSpeed: 12.5,
        swayAmp: 4.2,
        minAlpha: 0.30,
        maxAlpha: 0.56,
        minPeriod: 4.6,
        maxPeriod: 7.8,
        spriteScale: 4.8
      },
      glints: {
        count: 2,
        minSize: 12,
        maxSize: 19,
        minSpeed: 0.6,
        maxSpeed: 1.4,
        minAlpha: 0.30,
        maxAlpha: 0.56,
        minPeriod: 4.6,
        maxPeriod: 7.8
      },
      notes: {
        count: 6,
        minSize: 13,
        maxSize: 19,
        beamedMinSize: 16,
        beamedMaxSize: 22,
        minSpeed: 7.5,
        maxSpeed: 13.0,
        swayAmp: 10.5,
        minAlpha: 0.34,
        maxAlpha: 0.66
      },
      flurry: {
        id: 'sunset-dandelion-drift',
        minCooldown: 6.0,
        maxCooldown: 10.0,
        initMinCooldown: 2.6,
        initMaxCooldown: 4.5,
        minCount: 4,
        maxCount: 5,
        minDur: 2.8,
        maxDur: 3.8
      },
      fx: FX_PHASE_STYLE.sunset
    },
    night: {
      // 林夜 48 常驻 + 1 周期流星（零雾尘）：28 三色锐利星光 + 16 双色双景深外翼萤火虫 + 4 银蓝松针 + 1 柔和流星
      dirX: -0.53,
      dirY: 0.85,
      stars: {
        count: 28,
        minR: 1.1,
        maxR: 2.35,
        crossMinR: 1.75,
        minSpeed: 0.5,
        maxSpeed: 1.5,
        minAlpha: 0.18,
        maxAlpha: 0.78,
        // 4.6s–9.0s => <= 0.217Hz（严格 <= 0.22Hz）
        minPeriod: 4.6,
        maxPeriod: 9.0,
        dotScale: 4.6,
        crossScale: 7.2
      },
      fireflies: {
        count: 16,
        // 10 枚暖蜜灯金 (#ffe59c) / 6 枚青瓷松玉 (#c4eeb2)，远 (6) / 近 (10) 双景深，8 左 + 8 右外翼
        goldCount: 10,
        farCount: 6,
        far: {
          minR: 2.0,
          maxR: 3.1,
          minSpeed: 5.0,
          maxSpeed: 7.5,
          minAlpha: 0.12,
          maxAlpha: 0.64,
          minPeriod: 4.6,
          maxPeriod: 7.4,
          spriteScale: 6.4
        },
        near: {
          minR: 3.2,
          maxR: 5.0,
          minSpeed: 7.0,
          maxSpeed: 10.8,
          minAlpha: 0.14,
          maxAlpha: 0.80,
          // 4.0s–6.8s => <= 0.25Hz（严格 <= 0.256Hz / WCAG 2.3.1 红线）
          minPeriod: 4.0,
          maxPeriod: 6.8,
          spriteScale: 7.0
        }
      },
      needles: {
        count: 4,
        minSize: 14,
        maxSize: 20,
        minSpeed: 7.0,
        maxSpeed: 12.0,
        swayAmp: 4.5,
        minAlpha: 0.18,
        maxAlpha: 0.30
      },
      meteor: {
        minCooldown: 6.5,
        maxCooldown: 11.5,
        minDur: 0.65,
        maxDur: 0.90,
        minLen: 76,
        maxLen: 112,
        minDeg: 28,
        maxDeg: 38
      },
      fx: FX_PHASE_STYLE.night
    }
  };

  // ===== 1. 基础环境探测与存储工具 =====
  function getRoot() {
    return document.documentElement;
  }

  function isMemesPipDoc() {
    const root = getRoot();
    return !!(root && root.classList && root.classList.contains('memes-pip'));
  }

  function matchesDesktopGate() {
    if (isMemesPipDoc()) return false;
    try {
      return !!(window.matchMedia && window.matchMedia(DESKTOP_MEDIA_QUERY).matches);
    } catch (e) {
      return false;
    }
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia(REDUCED_MOTION_QUERY).matches);
    } catch (e) {
      return false;
    }
  }

  function getActiveFestivalSkin() {
    const root = getRoot();
    if (!root || typeof root.getAttribute !== 'function') return '';
    const skin = root.getAttribute('data-skin');
    return (skin === 'christmas' || skin === 'midautumn') ? skin : '';
  }

  function isYielded() {
    return !!getActiveFestivalSkin();
  }

  function resolvePhaseForDate(date) {
    let d;
    if (date instanceof Date) {
      d = date;
    } else if (date !== undefined && date !== null) {
      d = new Date(date);
    } else {
      d = new Date();
    }
    if (Number.isNaN(d.getTime())) {
      d = new Date();
    }
    const mins = d.getHours() * 60 + d.getMinutes();
    if (mins >= 330 && mins < 540) return 'dawn';
    if (mins >= 540 && mins < 990) return 'noon';
    if (mins >= 990 && mins < 1170) return 'sunset';
    return 'night';
  }

  function msUntilNextPhaseBoundary(now) {
    const cur = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
    const nowMs = cur.getTime();
    const year = cur.getFullYear();
    const month = cur.getMonth();
    const day = cur.getDate();

    for (let i = 0; i < PHASE_BOUNDARIES.length; i++) {
      const b = PHASE_BOUNDARIES[i];
      const ts = new Date(year, month, day, b.h, b.m, 0, 0).getTime();
      if (ts > nowMs) {
        return Math.max(1000, (ts - nowMs) + 1000);
      }
    }
    const tomorrowDawn = new Date(year, month, day + 1, 5, 30, 0, 0).getTime();
    return Math.max(1000, (tomorrowDawn - nowMs) + 1000);
  }

  function normalizePref(raw) {
    if (!raw || typeof raw !== 'object') {
      return { ...DEFAULT_PREF };
    }
    return {
      mode: VALID_MODES.has(raw.mode) ? raw.mode : DEFAULT_PREF.mode,
      time: VALID_PHASES.has(raw.time) ? raw.time : DEFAULT_PREF.time,
      motion: VALID_MOTIONS.has(raw.motion) ? raw.motion : DEFAULT_PREF.motion
    };
  }

  function readStoredPref() {
    try {
      const raw = window.localStorage && window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { ...DEFAULT_PREF };
      return normalizePref(JSON.parse(raw));
    } catch (e) {
      return { ...DEFAULT_PREF };
    }
  }

  function writeStoredPref(nextPref) {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextPref));
      }
    } catch (e) {}
  }

  function setRootDataAttr(attrName, datasetKey, value) {
    const root = getRoot();
    if (!root) return;
    root.setAttribute(attrName, value);
    if (root.dataset && root.dataset[datasetKey] !== value) {
      root.dataset[datasetKey] = value;
    }
  }

  function removeRootDataAttr(attrName, datasetKey) {
    const root = getRoot();
    if (!root) return;
    root.removeAttribute(attrName);
    if (root.dataset && Object.prototype.hasOwnProperty.call(root.dataset, datasetKey)) {
      delete root.dataset[datasetKey];
    }
  }

  function setMetaColorScheme(scheme) {
    try {
      let meta = document.querySelector('meta[name="color-scheme"]');
      if (!meta && document.head && typeof document.createElement === 'function') {
        meta = document.createElement('meta');
        meta.setAttribute('name', 'color-scheme');
        document.head.appendChild(meta);
      }
      if (meta) {
        meta.content = scheme;
      }
    } catch (e) {}
  }

  function dispatchWindowEvent(name, detail) {
    try {
      if (typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent(name, { detail }));
      } else if (typeof Event === 'function') {
        const evt = new Event(name);
        evt.detail = detail;
        window.dispatchEvent(evt);
      }
    } catch (e) {}
  }

  function addMediaQueryListener(mq, handler) {
    if (!mq || !handler) return () => {};
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handler);
      return () => {
        try { mq.removeEventListener('change', handler); } catch (e) {}
      };
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(handler);
      return () => {
        try { mq.removeListener(handler); } catch (e) {}
      };
    }
    return () => {};
  }

  // ===== 2. 运行态与核心状态解析 =====
  let pref = readStoredPref();
  let isDesktopActive = false;
  let isDestroyed = false;
  let isViewTransitioning = false;
  let phaseBoundaryTimer = null;
  let desktopMq = null;
  let removeDesktopMqListener = null;
  let desktopCleanups = [];
  let stageEl = null;

  function computeEffectiveMotion() {
    return (prefersReducedMotion() || pref.motion === 'static') ? 'static' : 'dynamic';
  }

  function computeResolvedTime(now) {
    return pref.mode === 'manual' ? pref.time : resolvePhaseForDate(now);
  }

  function getState() {
    const activeSkin = getActiveFestivalSkin();
    const yielded = !!activeSkin;
    const reduced = prefersReducedMotion();
    const effectiveMotion = (reduced || pref.motion === 'static') ? 'static' : 'dynamic';
    const resolvedTime = computeResolvedTime();
    return {
      active: isDesktopActive,
      mode: pref.mode,
      time: resolvedTime,
      savedTime: pref.time,
      motion: effectiveMotion,
      savedMotion: pref.motion,
      reducedMotion: reduced,
      yielded,
      activeSkin: activeSkin || 'default'
    };
  }

  function getTriggerMeta() {
    const st = getState();
    const meta = PHASE_META[st.time] || PHASE_META.noon;
    const modeLabel = st.mode === 'auto' ? '自动' : '手动';
    return {
      icon: meta.icon,
      label: meta.triggerLabel,
      title: `${meta.triggerLabel}（${modeLabel}）· 光影与皮肤中心`,
      phaseLabel: meta.label
    };
  }

  // ===== 3. 舞台 DOM (#xslLightingStage) 管理 =====
  function ensureStageDom() {
    if (!document.body) return null;
    if (stageEl && stageEl.isConnected) return stageEl;

    let el = document.getElementById('xslLightingStage');
    if (!el) {
      el = document.createElement('div');
      el.id = 'xslLightingStage';
      el.className = 'xsl-lighting-stage';
      el.setAttribute('aria-hidden', 'true');
      el.innerHTML =
        '<div class="lighting-air-veil"></div>' +
        '<div class="lighting-sunbeams"></div>' +
        '<div class="lighting-canopy-far"></div>' +
        '<div class="lighting-canopy-near"></div>';
      if (typeof document.body.prepend === 'function') {
        document.body.prepend(el);
      } else if (typeof document.body.insertBefore === 'function') {
        document.body.insertBefore(el, document.body.firstChild || null);
      } else if (typeof document.body.appendChild === 'function') {
        document.body.appendChild(el);
      }
    }
    stageEl = el;
    return stageEl;
  }

  function removeStageDom() {
    const el = stageEl || document.getElementById('xslLightingStage');
    if (el && el.parentNode) {
      el.parentNode.removeChild(el);
    }
    stageEl = null;
  }

  function syncStageVisibility(yielded) {
    if (!stageEl) return;
    stageEl.style.display = yielded ? 'none' : '';
  }

  // ===== 4. 双画布单主控 RAF 离屏精灵粒子与微交互系统 (#xslLightingCanvas + #xslLightingFxCanvas) =====
  function createOffscreenCanvas(width, height) {
    const h = height || width;
    if (typeof OffscreenCanvas === 'function') {
      try {
        return new OffscreenCanvas(width, h);
      } catch (e) {}
    }
    const c = document.createElement('canvas');
    c.width = width;
    c.height = h;
    return c;
  }

  function bakeRadialSprite(size, stops) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.createRadialGradient !== 'function') return c;
    const half = size / 2;
    const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
    for (let i = 0; i < stops.length; i++) {
      grad.addColorStop(stops[i][0], stops[i][1]);
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    return c;
  }

  // 四角星芒离屏精灵（用于林夜星光、晨露光晕与光标星尘；零逐帧渐变/滤镜开销）
  function bakeStarCrossSprite(size, stops, spikeColor, coreColor) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.createRadialGradient !== 'function') return c;
    const half = size / 2;

    // 1. 柔和星晕基底
    const halo = ctx.createRadialGradient(half, half, 0, half, half, half * 0.74);
    for (let i = 0; i < stops.length; i++) {
      halo.addColorStop(stops[i][0], stops[i][1]);
    }
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, size, size);

    // 2. 纤细渐隐四角星芒（菱形渐尖 + 线性透明渐变）
    if (typeof ctx.createLinearGradient === 'function' && typeof ctx.beginPath === 'function') {
      const tipInset = 1.5;
      const halfThick = Math.max(0.95, size * 0.032);

      const hGrad = ctx.createLinearGradient(tipInset, half, size - tipInset, half);
      hGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      hGrad.addColorStop(0.28, spikeColor);
      hGrad.addColorStop(0.5, coreColor);
      hGrad.addColorStop(0.72, spikeColor);
      hGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = hGrad;
      ctx.beginPath();
      ctx.moveTo(tipInset, half);
      ctx.lineTo(half, half - halfThick);
      ctx.lineTo(size - tipInset, half);
      ctx.lineTo(half, half + halfThick);
      ctx.closePath();
      ctx.fill();

      const vGrad = ctx.createLinearGradient(half, tipInset, half, size - tipInset);
      vGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
      vGrad.addColorStop(0.28, spikeColor);
      vGrad.addColorStop(0.5, coreColor);
      vGrad.addColorStop(0.72, spikeColor);
      vGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = vGrad;
      ctx.beginPath();
      ctx.moveTo(half, tipInset);
      ctx.lineTo(half + halfThick, half);
      ctx.lineTo(half, size - tipInset);
      ctx.lineTo(half - halfThick, half);
      ctx.closePath();
      ctx.fill();
    }

    // 3. 中心针尖亮核
    const core = ctx.createRadialGradient(half, half, 0, half, half, half * 0.22);
    core.addColorStop(0, 'rgba(255, 255, 255, 1)');
    core.addColorStop(0.55, coreColor);
    core.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = core;
    ctx.fillRect(0, 0, size, size);

    return c;
  }

  function parseHexRgb(color) {
    if (typeof color !== 'string') return [255, 255, 255];
    const hex = color.trim().replace(/^#/, '');
    if (hex.length !== 6) return [255, 255, 255];
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) return [255, 255, 255];
    return [r, g, b];
  }

  function mixRgb(rgbA, rgbB, t) {
    return [
      Math.round(rgbA[0] + (rgbB[0] - rgbA[0]) * t),
      Math.round(rgbA[1] + (rgbB[1] - rgbA[1]) * t),
      Math.round(rgbA[2] + (rgbB[2] - rgbA[2]) * t)
    ];
  }

  function rgbaOf(rgb, alpha) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
  }

  // 顶层光标微尘与点击露晕预烘焙精灵组（24×24 饱满柔光核 + 无缝羽化边缘 + 精致柔角四芒星）
  function bakeFxSprites(phase) {
    const style = FX_PHASE_STYLE[phase] || FX_PHASE_STYLE.noon;
    const primaryRgb = parseHexRgb(style.primaryHex);
    const secondaryRgb = parseHexRgb(style.secondaryHex);
    const warmPearl = [255, 253, 244];

    const primaryCore = mixRgb(primaryRgb, warmPearl, 0.16);
    const primaryMid = mixRgb(primaryRgb, warmPearl, 0.05);
    const secondaryCore = mixRgb(secondaryRgb, warmPearl, 0.16);
    const secondaryMid = mixRgb(secondaryRgb, warmPearl, 0.05);

    const dotA = bakeRadialSprite(24, [
      [0, rgbaOf(primaryCore, 0.99)],
      [0.30, rgbaOf(primaryMid, 0.94)],
      [0.56, rgbaOf(primaryRgb, 0.64)],
      [0.78, rgbaOf(primaryRgb, 0.24)],
      [0.92, rgbaOf(primaryRgb, 0.06)],
      [1, rgbaOf(primaryRgb, 0)]
    ]);

    const dotB = bakeRadialSprite(24, [
      [0, rgbaOf(secondaryCore, 0.99)],
      [0.30, rgbaOf(secondaryMid, 0.94)],
      [0.56, rgbaOf(secondaryRgb, 0.64)],
      [0.78, rgbaOf(secondaryRgb, 0.24)],
      [0.92, rgbaOf(secondaryRgb, 0.06)],
      [1, rgbaOf(secondaryRgb, 0)]
    ]);

    // 柔和四角星芒精灵：饱满珠光中心 + 凹弧渐隐四星臂（零硬边锯齿）
    const starRgb = style.starUseSecondary ? secondaryRgb : primaryRgb;
    const haloRgb = style.starUseSecondary ? primaryRgb : secondaryRgb;
    const starCore = mixRgb(starRgb, warmPearl, 0.26);
    const starMid = mixRgb(starRgb, warmPearl, 0.08);

    const cross = createOffscreenCanvas(24, 24);
    const ctx = typeof cross.getContext === 'function' ? cross.getContext('2d') : null;
    if (ctx && typeof ctx.createRadialGradient === 'function') {
      const size = 24;
      const half = size * 0.5;

      // 1. 柔和双色氛围星晕
      const haloGrad = ctx.createRadialGradient(half, half, 0, half, half, half * 0.88);
      haloGrad.addColorStop(0, rgbaOf(starCore, 0.92));
      haloGrad.addColorStop(0.32, rgbaOf(starRgb, 0.60));
      haloGrad.addColorStop(0.64, rgbaOf(haloRgb, 0.24));
      haloGrad.addColorStop(1, rgbaOf(haloRgb, 0));
      ctx.fillStyle = haloGrad;
      ctx.fillRect(0, 0, size, size);

      // 2. 柔滑四芒星主体（凹弧星臂 + 径向渐隐到零，无硬折角）
      if (typeof ctx.beginPath === 'function' && typeof ctx.quadraticCurveTo === 'function') {
        const tip = 1.0;
        const waist = 1.85;
        const starGrad = ctx.createRadialGradient(half, half, 0, half, half, half - tip);
        starGrad.addColorStop(0, rgbaOf(mixRgb(starRgb, warmPearl, 0.42), 1));
        starGrad.addColorStop(0.30, rgbaOf(starCore, 0.96));
        starGrad.addColorStop(0.60, rgbaOf(starMid, 0.82));
        starGrad.addColorStop(0.86, rgbaOf(starRgb, 0.34));
        starGrad.addColorStop(1, rgbaOf(starRgb, 0));
        ctx.fillStyle = starGrad;
        ctx.beginPath();
        ctx.moveTo(half, tip);
        ctx.quadraticCurveTo(half + waist, half - waist, size - tip, half);
        ctx.quadraticCurveTo(half + waist, half + waist, half, size - tip);
        ctx.quadraticCurveTo(half - waist, half + waist, tip, half);
        ctx.quadraticCurveTo(half - waist, half - waist, half, tip);
        ctx.closePath();
        ctx.fill();
      }
    }

    return [dotA, dotB, cross];
  }

  function hexToRgba(color, alpha) {
    if (typeof color !== 'string') return `rgba(255, 255, 255, ${alpha})`;
    const trimmed = color.trim();
    if (trimmed.charAt(0) !== '#') return trimmed;
    const hex = trimmed.slice(1);
    if (hex.length !== 6) return trimmed;
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) return trimmed;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  // 双针松叶离屏精灵（纤细双生针叶 + 基部叶鞘，纯矢量无 emoji）
  function bakePineNeedleSprite(size, color, highlightColor) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.beginPath !== 'function') return c;
    const s = size / 28;
    const hasQuad = typeof ctx.quadraticCurveTo === 'function';

    ctx.fillStyle = color;
    // 上方弧弯松针（微加厚针身轮廓以提升浅色天际辨识度）
    ctx.beginPath();
    ctx.moveTo(5.4 * s, 21.2 * s);
    if (hasQuad) {
      ctx.quadraticCurveTo(13.0 * s, 10.8 * s, 24.6 * s, 4.6 * s);
      ctx.quadraticCurveTo(15.2 * s, 13.6 * s, 7.4 * s, 22.1 * s);
    } else {
      ctx.lineTo(24.6 * s, 4.6 * s);
      ctx.lineTo(7.4 * s, 22.1 * s);
    }
    ctx.closePath();
    ctx.fill();

    // 下方成对松针
    ctx.beginPath();
    ctx.moveTo(6.0 * s, 21.7 * s);
    if (hasQuad) {
      ctx.quadraticCurveTo(15.4 * s, 15.2 * s, 25.6 * s, 12.4 * s);
      ctx.quadraticCurveTo(16.2 * s, 17.8 * s, 7.6 * s, 23.0 * s);
    } else {
      ctx.lineTo(25.6 * s, 12.4 * s);
      ctx.lineTo(7.6 * s, 23.0 * s);
    }
    ctx.closePath();
    ctx.fill();

    // 基部纤细叶鞘
    ctx.beginPath();
    ctx.moveTo(4.0 * s, 23.2 * s);
    ctx.lineTo(6.8 * s, 20.2 * s);
    ctx.lineTo(8.5 * s, 22.1 * s);
    ctx.lineTo(5.5 * s, 24.5 * s);
    ctx.closePath();
    ctx.fill();

    if (highlightColor && typeof ctx.stroke === 'function') {
      ctx.strokeStyle = highlightColor;
      ctx.lineWidth = Math.max(0.65, 0.78 * s);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(7.6 * s, 19.6 * s);
      if (hasQuad) {
        ctx.quadraticCurveTo(14.2 * s, 12.5 * s, 22.0 * s, 6.6 * s);
      } else {
        ctx.lineTo(22.0 * s, 6.6 * s);
      }
      ctx.stroke();
    }

    return c;
  }

  // 不对称植物落叶离屏精灵（配合运行时 scale(1, cos(tumble)) 呈现自然风中 3D 翻飞；增强浅色天际轮廓与叶脉层次）
  function bakeLeafSprite(size, color, veinColor, tipColor) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.beginPath !== 'function') return c;
    const s = size / 28;
    const hasQuad = typeof ctx.quadraticCurveTo === 'function';

    if (typeof ctx.createLinearGradient === 'function') {
      const grad = ctx.createLinearGradient(4 * s, 14 * s, 25 * s, 12 * s);
      grad.addColorStop(0, color);
      grad.addColorStop(0.62, tipColor || color);
      grad.addColorStop(1, tipColor || veinColor || color);
      ctx.fillStyle = grad;
    } else {
      ctx.fillStyle = color;
    }

    // 不对称叶片轮廓（上缘修长、下缘柔和圆润）
    ctx.beginPath();
    ctx.moveTo(4.4 * s, 15.2 * s);
    if (hasQuad) {
      ctx.quadraticCurveTo(13.2 * s, 5.8 * s, 25.0 * s, 12.6 * s);
      ctx.quadraticCurveTo(15.2 * s, 22.4 * s, 4.4 * s, 15.2 * s);
    } else {
      ctx.lineTo(14.5 * s, 7.8 * s);
      ctx.lineTo(25.0 * s, 12.6 * s);
      ctx.lineTo(14.5 * s, 20.0 * s);
    }
    ctx.closePath();
    ctx.fill();

    // 清晰边缘描边 + 叶柄、主叶脉与三条侧脉
    if (typeof ctx.stroke === 'function') {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.6, 0.72 * s);
      ctx.stroke();

      ctx.strokeStyle = veinColor || color;
      ctx.lineWidth = Math.max(0.75, 0.95 * s);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(2.2 * s, 16.5 * s);
      if (hasQuad) {
        ctx.quadraticCurveTo(12.8 * s, 13.8 * s, 22.8 * s, 12.9 * s);
      } else {
        ctx.lineTo(22.8 * s, 12.9 * s);
      }
      ctx.stroke();

      ctx.lineWidth = Math.max(0.55, 0.65 * s);
      ctx.beginPath();
      ctx.moveTo(9.8 * s, 14.4 * s);
      ctx.lineTo(13.6 * s, 10.9 * s);
      ctx.moveTo(14.4 * s, 13.7 * s);
      ctx.lineTo(18.0 * s, 16.4 * s);
      ctx.moveTo(16.6 * s, 13.3 * s);
      ctx.lineTo(19.8 * s, 11.1 * s);
      ctx.stroke();
    }

    return c;
  }

  // 矢量八分音符 (♪) 离屏精灵（倾斜椭圆符头 + 纤细符干 + 弧形符尾，零系统字体差异）
  function bakeNoteSprite(size, color) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.beginPath !== 'function') return c;
    const s = size / 24;
    const hasQuad = typeof ctx.quadraticCurveTo === 'function';

    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';

    // 1. 倾斜椭圆符头
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(9.0 * s, 17.4 * s, 4.0 * s, 2.8 * s, -0.34, 0, Math.PI * 2);
    } else if (typeof ctx.arc === 'function') {
      ctx.arc(9.0 * s, 17.4 * s, 3.2 * s, 0, Math.PI * 2);
    }
    ctx.fill();

    // 2. 纤细符干
    if (typeof ctx.stroke === 'function') {
      ctx.lineWidth = Math.max(1.3, 1.75 * s);
      ctx.beginPath();
      ctx.moveTo(12.4 * s, 16.4 * s);
      ctx.lineTo(12.4 * s, 4.6 * s);
      ctx.stroke();
    }

    // 3. 弧形渐尖符尾
    ctx.beginPath();
    ctx.moveTo(12.2 * s, 4.4 * s);
    if (hasQuad) {
      ctx.quadraticCurveTo(19.6 * s, 7.6 * s, 17.6 * s, 13.6 * s);
      ctx.quadraticCurveTo(17.4 * s, 9.4 * s, 12.2 * s, 7.2 * s);
    } else {
      ctx.lineTo(18.6 * s, 8.8 * s);
      ctx.lineTo(17.2 * s, 13.0 * s);
      ctx.lineTo(12.2 * s, 7.2 * s);
    }
    ctx.closePath();
    ctx.fill();

    return c;
  }

  // 矢量双连音符 (♫) 离屏精灵（双倾斜椭圆符头 + 双符干 + 斜向主副符梁，纯矢量无 emoji）
  function bakeBeamedNoteSprite(size, color) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.beginPath !== 'function') return c;
    const s = size / 28;

    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';

    // 1. 左、右双倾斜椭圆符头
    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(7.4 * s, 21.2 * s, 3.6 * s, 2.5 * s, -0.34, 0, Math.PI * 2);
    } else if (typeof ctx.arc === 'function') {
      ctx.arc(7.4 * s, 21.2 * s, 3.0 * s, 0, Math.PI * 2);
    }
    ctx.fill();

    ctx.beginPath();
    if (typeof ctx.ellipse === 'function') {
      ctx.ellipse(19.4 * s, 18.6 * s, 3.6 * s, 2.5 * s, -0.34, 0, Math.PI * 2);
    } else if (typeof ctx.arc === 'function') {
      ctx.arc(19.4 * s, 18.6 * s, 3.0 * s, 0, Math.PI * 2);
    }
    ctx.fill();

    // 2. 双符干
    if (typeof ctx.stroke === 'function') {
      ctx.lineWidth = Math.max(1.35, 1.8 * s);
      ctx.beginPath();
      ctx.moveTo(10.4 * s, 20.4 * s);
      ctx.lineTo(10.4 * s, 7.6 * s);
      ctx.moveTo(22.4 * s, 17.8 * s);
      ctx.lineTo(22.4 * s, 5.0 * s);
      ctx.stroke();
    }

    // 3. 斜向主符梁 + 纤细十六分音符副梁
    ctx.beginPath();
    ctx.moveTo(9.6 * s, 7.4 * s);
    ctx.lineTo(23.2 * s, 4.6 * s);
    ctx.lineTo(23.2 * s, 7.5 * s);
    ctx.lineTo(9.6 * s, 10.3 * s);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(10.0 * s, 11.4 * s);
    ctx.lineTo(22.8 * s, 8.8 * s);
    ctx.lineTo(22.8 * s, 10.5 * s);
    ctx.lineTo(10.0 * s, 13.1 * s);
    ctx.closePath();
    ctx.fill();

    return c;
  }

  // 晶莹晨露水珠离屏精灵 (28×28：通透秘色/淡杏弯月环 + 珠光折射内核 + 左上锐利高光点)
  function bakeDewdropSprite(size, rimColor, fillColor) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.beginPath !== 'function') return c;
    const half = size * 0.5;
    const r = size * 0.36;

    // 1. 柔和外围晨光晕
    if (typeof ctx.createRadialGradient === 'function') {
      const aura = ctx.createRadialGradient(half, half, r * 0.45, half, half, size * 0.49);
      aura.addColorStop(0, hexToRgba(fillColor, 0.32));
      aura.addColorStop(0.62, hexToRgba(rimColor, 0.14));
      aura.addColorStop(1, hexToRgba(rimColor, 0));
      ctx.fillStyle = aura;
      ctx.fillRect(0, 0, size, size);

      // 2. 通透珠光水珠本体（偏左上光源径向折射）
      const bodyGrad = ctx.createRadialGradient(
        half - r * 0.28,
        half - r * 0.28,
        r * 0.08,
        half,
        half,
        r
      );
      bodyGrad.addColorStop(0, 'rgba(255, 255, 255, 0.90)');
      bodyGrad.addColorStop(0.36, hexToRgba(fillColor, 0.44));
      bodyGrad.addColorStop(0.76, hexToRgba(rimColor, 0.34));
      bodyGrad.addColorStop(1, hexToRgba(rimColor, 0.64));
      ctx.fillStyle = bodyGrad;
    } else {
      ctx.fillStyle = hexToRgba(fillColor, 0.55);
    }

    if (typeof ctx.arc === 'function') {
      ctx.beginPath();
      ctx.arc(half, half, r, 0, Math.PI * 2);
      ctx.fill();

      // 3. 精致晶莹水膜外环（浅色天际清晰可读的关键轮廓）
      if (typeof ctx.stroke === 'function') {
        ctx.strokeStyle = hexToRgba(rimColor, 0.90);
        ctx.lineWidth = Math.max(1.1, size * 0.052);
        ctx.beginPath();
        ctx.arc(half, half, r, 0, Math.PI * 2);
        ctx.stroke();

        // 4. 右下角内折射焦散弯月反光
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = Math.max(0.85, size * 0.044);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(half, half, r * 0.74, 0.22, 1.38);
        ctx.stroke();
      }

      // 5. 左上角锐利纯白高光主点与微光副点
      ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
      ctx.beginPath();
      if (typeof ctx.ellipse === 'function') {
        ctx.ellipse(half - r * 0.34, half - r * 0.34, r * 0.24, r * 0.17, -0.55, 0, Math.PI * 2);
      } else {
        ctx.arc(half - r * 0.34, half - r * 0.34, r * 0.20, 0, Math.PI * 2);
      }
      ctx.fill();

      ctx.beginPath();
      ctx.arc(half - r * 0.04, half - r * 0.52, r * 0.09, 0, Math.PI * 2);
      ctx.fill();
    }

    return c;
  }

  // 逆光蒲公英绒絮离屏精灵 (32×32：7 根轻盈伞状逆光冠毛 + 纤细花喙 + 暖陶锥形瘦果)
  function bakeDandelionSprite(size, fluffColor, stemColor) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.beginPath !== 'function') return c;
    const s = size / 32;
    const hasQuad = typeof ctx.quadraticCurveTo === 'function';
    const hubX = 16.0 * s;
    const hubY = 12.6 * s;

    // 1. 逆光暮金绒冠柔光晕
    if (typeof ctx.createRadialGradient === 'function') {
      const glow = ctx.createRadialGradient(hubX, 9.6 * s, 0.8 * s, hubX, 10.4 * s, 11.8 * s);
      glow.addColorStop(0, 'rgba(255, 248, 224, 0.78)');
      glow.addColorStop(0.45, hexToRgba(fluffColor, 0.48));
      glow.addColorStop(0.82, hexToRgba(fluffColor, 0.14));
      glow.addColorStop(1, hexToRgba(fluffColor, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, size, size * 0.78);
    }

    // 2. 7 根纤细伞状逆光绒丝（暖陶暗底衬托 + 暮金奶白高光丝，浅色霞空下轮廓清晰通透）
    const rayAngles = [-2.68, -2.30, -1.94, -1.57, -1.20, -0.84, -0.46];
    const rayLens = [9.2, 10.4, 11.0, 11.2, 11.0, 10.4, 9.2];

    if (typeof ctx.stroke === 'function') {
      ctx.lineCap = 'round';
      // 底层微暗轮廓衬丝，避免在浅杏霞空发白消失
      ctx.strokeStyle = hexToRgba(stemColor, 0.42);
      ctx.lineWidth = Math.max(0.95, 1.15 * s);
      for (let i = 0; i < rayAngles.length; i++) {
        const ang = rayAngles[i];
        const len = rayLens[i] * s;
        const tipX = hubX + Math.cos(ang) * len;
        const tipY = hubY + Math.sin(ang) * len;
        const ctrlX = hubX + Math.cos(ang) * (len * 0.56);
        const ctrlY = hubY + Math.sin(ang) * (len * 0.44) - 1.1 * s;
        ctx.beginPath();
        ctx.moveTo(hubX, hubY);
        if (hasQuad) {
          ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
        } else {
          ctx.lineTo(tipX, tipY);
        }
        ctx.stroke();
      }

      // 表层逆光奶金绒丝
      ctx.strokeStyle = hexToRgba(fluffColor, 0.96);
      ctx.lineWidth = Math.max(0.7, 0.82 * s);
      for (let i = 0; i < rayAngles.length; i++) {
        const ang = rayAngles[i];
        const len = rayLens[i] * s;
        const tipX = hubX + Math.cos(ang) * len;
        const tipY = hubY + Math.sin(ang) * len;
        const ctrlX = hubX + Math.cos(ang) * (len * 0.56);
        const ctrlY = hubY + Math.sin(ang) * (len * 0.44) - 1.1 * s;
        ctx.beginPath();
        ctx.moveTo(hubX, hubY);
        if (hasQuad) {
          ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
        } else {
          ctx.lineTo(tipX, tipY);
        }
        ctx.stroke();

        // 绒丝末端微光羽尖
        if (typeof ctx.arc === 'function') {
          ctx.fillStyle = 'rgba(255, 250, 232, 0.90)';
          ctx.beginPath();
          ctx.arc(tipX, tipY, 0.85 * s, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 3. 纤细微弧冠毛柄（花喙）
      ctx.strokeStyle = hexToRgba(stemColor, 0.94);
      ctx.lineWidth = Math.max(0.9, 1.05 * s);
      ctx.beginPath();
      ctx.moveTo(hubX, hubY);
      if (hasQuad) {
        ctx.quadraticCurveTo(15.3 * s, 17.2 * s, 16.0 * s, 21.8 * s);
      } else {
        ctx.lineTo(16.0 * s, 21.8 * s);
      }
      ctx.stroke();
    }

    // 冠毛汇合小绒结
    if (typeof ctx.arc === 'function') {
      ctx.fillStyle = hexToRgba(fluffColor, 0.95);
      ctx.beginPath();
      ctx.arc(hubX, hubY, 1.25 * s, 0, Math.PI * 2);
      ctx.fill();
    }

    // 4. 暖陶锥形瘦果（种子本体）+ 迎光金边
    ctx.fillStyle = hexToRgba(stemColor, 0.96);
    ctx.beginPath();
    ctx.moveTo(16.0 * s, 21.0 * s);
    if (hasQuad) {
      ctx.quadraticCurveTo(17.9 * s, 24.4 * s, 16.0 * s, 28.8 * s);
      ctx.quadraticCurveTo(14.1 * s, 24.4 * s, 16.0 * s, 21.0 * s);
    } else {
      ctx.lineTo(17.4 * s, 24.6 * s);
      ctx.lineTo(16.0 * s, 28.8 * s);
      ctx.lineTo(14.6 * s, 24.6 * s);
    }
    ctx.closePath();
    ctx.fill();

    if (typeof ctx.stroke === 'function') {
      ctx.strokeStyle = hexToRgba(fluffColor, 0.82);
      ctx.lineWidth = Math.max(0.6, 0.65 * s);
      ctx.beginPath();
      ctx.moveTo(16.5 * s, 22.0 * s);
      ctx.lineTo(16.4 * s, 26.8 * s);
      ctx.stroke();
    }

    return c;
  }

  // 木漏日 / 暮金大虚焦光斑离屏精灵 (48×48：柔滑摄影虚焦光球 + 球差亮边薄环)
  function bakeBokehOrbSprite(size, coreColor, rimColor) {
    const c = createOffscreenCanvas(size, size);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.createRadialGradient !== 'function') return c;
    const half = size * 0.5;
    const r = half * 0.92;

    const grad = ctx.createRadialGradient(half, half, 0, half, half, r);
    grad.addColorStop(0, hexToRgba(coreColor, 0.42));
    grad.addColorStop(0.56, hexToRgba(coreColor, 0.30));
    grad.addColorStop(0.79, hexToRgba(rimColor, 0.54));
    grad.addColorStop(0.89, hexToRgba(rimColor, 0.22));
    grad.addColorStop(1, hexToRgba(rimColor, 0));
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    if (typeof ctx.arc === 'function' && typeof ctx.stroke === 'function') {
      ctx.strokeStyle = hexToRgba(rimColor, 0.34);
      ctx.lineWidth = Math.max(1.0, size * 0.026);
      ctx.beginPath();
      ctx.arc(half, half, r * 0.79, 0, Math.PI * 2);
      ctx.stroke();
    }

    return c;
  }

  // 水平针尖流星离屏精灵（96×12 一次性预烘焙，运行时仅单次 translate + rotate + drawImage，零逐帧渐变）
  function bakeMeteorSprite(width, height, headColor, tailColor) {
    const c = createOffscreenCanvas(width, height);
    const ctx = typeof c.getContext === 'function' ? c.getContext('2d') : null;
    if (!ctx || typeof ctx.createLinearGradient !== 'function') return c;
    const cy = height * 0.5;
    const headX = width - height * 0.55;

    // 1. 针尖渐隐尾迹
    const tailGrad = ctx.createLinearGradient(2, cy, headX + 2, cy);
    tailGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
    tailGrad.addColorStop(0.42, tailColor);
    tailGrad.addColorStop(0.88, headColor);
    tailGrad.addColorStop(1, 'rgba(255, 255, 255, 1)');
    ctx.fillStyle = tailGrad;
    ctx.beginPath();
    ctx.moveTo(2, cy);
    ctx.lineTo(headX, cy - Math.max(1.2, height * 0.14));
    ctx.lineTo(headX + 2.2, cy);
    ctx.lineTo(headX, cy + Math.max(1.2, height * 0.14));
    ctx.closePath();
    ctx.fill();

    // 2. 流星头部亮核星晕
    if (typeof ctx.createRadialGradient === 'function') {
      const r = height * 0.48;
      const headGrad = ctx.createRadialGradient(headX, cy, 0, headX, cy, r);
      headGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
      headGrad.addColorStop(0.38, headColor);
      headGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = headGrad;
      ctx.fillRect(headX - r, cy - r, r * 2, r * 2);
    }

    return c;
  }

  // 各时段离屏精灵图集索引常量（全四态预烘焙总显存 ~152 KB <= 160 KB）
  const DAY_SPRITE = Object.freeze({
    MOTE_A: 0,
    MOTE_B: 1,
    NEEDLE: 2,
    LEAF_A: 3,
    LEAF_B: 4,
    NOTE_A: 5,
    NOTE_B: 6,
    BEAMED_NOTE_A: 7,
    BEAMED_NOTE_B: 8,
    GLINT_A: 9,
    GLINT_B: 10,
    DEW_A: 11,
    DEW_B: 12,
    BOKEH_A: 13,
    BOKEH_B: 14,
    DANDELION: 15,
    FX_DOT_A: 16,
    FX_DOT_B: 17,
    FX_CROSS: 18
  });

  const NIGHT_SPRITE = Object.freeze({
    STAR_SILVER_DOT: 0,
    STAR_CHAMPAGNE_DOT: 1,
    STAR_PERIWINKLE_DOT: 2,
    STAR_SILVER_CROSS: 3,
    STAR_CHAMPAGNE_CROSS: 4,
    STAR_PERIWINKLE_CROSS: 5,
    FIREFLY_GOLD_NEAR: 6,
    FIREFLY_GOLD_FAR: 7,
    FIREFLY_JADE_NEAR: 8,
    FIREFLY_JADE_FAR: 9,
    NEEDLE: 10,
    METEOR: 11,
    FX_DOT_A: 12,
    FX_DOT_B: 13,
    FX_CROSS: 14
  });

  // 每时段一次性预烘焙微型离屏精灵图集，运行时零 shadowBlur / 零 createRadialGradient
  const spriteCache = new Map();

  function getSpritesForPhase(phase) {
    const key = VALID_PHASES.has(phase) ? phase : 'noon';
    if (spriteCache.has(key)) return spriteCache.get(key);

    let sprites;
    if (key === 'dawn') {
      // 晨露：曙色薄霞 × 秘色朝露（晶莹水珠 + 高辨识秘色松叶 + 双色日芒 + 单双音符 + 清晰和纸面星尘）
      sprites = [
        // 0–1: MOTE_A/B（晨露由晶莹水珠与日芒替代，零显存占用）
        null,
        null,
        // 2: NEEDLE — 秘色深松针 (#4b7e8a)
        bakePineNeedleSprite(24, 'rgba(75, 126, 138, 0.96)', 'rgba(176, 214, 222, 0.88)'),
        // 3: LEAF_A — 晨露柳青叶 (#4b7e8a -> #79a89a)
        bakeLeafSprite(24, 'rgba(75, 126, 138, 0.95)', 'rgba(218, 238, 236, 0.92)', 'rgba(121, 168, 154, 0.94)'),
        // 4: LEAF_B — 晨曦暖杏叶 (#d69f74)
        bakeLeafSprite(24, 'rgba(196, 134, 88, 0.94)', 'rgba(252, 232, 212, 0.90)', 'rgba(214, 159, 116, 0.94)'),
        // 5: NOTE_A — 秘色八分音符 ♪ (#477382)
        bakeNoteSprite(20, 'rgba(71, 115, 130, 0.96)'),
        // 6: NOTE_B — 暖杏八分音符 ♪ (#c58252)
        bakeNoteSprite(20, 'rgba(197, 130, 82, 0.95)'),
        // 7: BEAMED_NOTE_A — 秘色双连音符 ♫ (#477382)
        bakeBeamedNoteSprite(28, 'rgba(71, 115, 130, 0.96)'),
        // 8: BEAMED_NOTE_B — 暖杏双连音符 ♫ (#c58252)
        bakeBeamedNoteSprite(28, 'rgba(197, 130, 82, 0.95)'),
        // 9: GLINT_A — 珠光暖金四角晨芒 (#f5b876)
        bakeStarCrossSprite(
          24,
          [
            [0, 'rgba(255, 252, 240, 1)'],
            [0.24, 'rgba(245, 184, 118, 0.84)'],
            [0.58, 'rgba(232, 160, 88, 0.28)'],
            [1, 'rgba(232, 160, 88, 0)']
          ],
          'rgba(228, 156, 82, 0.76)',
          'rgba(255, 244, 222, 0.98)'
        ),
        // 10: GLINT_B — 天青冰露四角晨芒 (#6ea6ba)
        bakeStarCrossSprite(
          24,
          [
            [0, 'rgba(248, 254, 255, 1)'],
            [0.24, 'rgba(110, 166, 186, 0.82)'],
            [0.58, 'rgba(84, 146, 168, 0.26)'],
            [1, 'rgba(84, 146, 168, 0)']
          ],
          'rgba(82, 142, 164, 0.76)',
          'rgba(240, 252, 255, 0.98)'
        ),
        // 11: DEW_A — 秘色晶莹朝露水珠 (#5d93a3)
        bakeDewdropSprite(28, '#5d93a3', '#d6eef2'),
        // 12: DEW_B — 珠光桃杏朝露水珠 (#e6a97a)
        bakeDewdropSprite(28, '#e6a97a', '#fae5d2'),
        // 13–15: BOKEH / DANDELION 占位（晨露零占用）
        null,
        null,
        null,
        // 16–18: 晨露前景柔和清晰光标微尘与点击露晕 (#3f7f92 秘色青 + #df8542 暖杏桃)
        ...bakeFxSprites('dawn')
      ];
    } else if (key === 'noon') {
      // 晴午：木漏日和纸 × 柳染抹茶（双景深抹茶松叶 + 吉卜力虚焦光斑 + 晴金花粉日芒 + 单双音符）
      sprites = [
        // 0: MOTE_A — 暖金橄榄花粉 (#d8b648 / #fff4c4)
        bakeRadialSprite(18, [
          [0, 'rgba(255, 244, 196, 0.98)'],
          [0.28, 'rgba(216, 182, 72, 0.88)'],
          [0.66, 'rgba(188, 158, 56, 0.28)'],
          [1, 'rgba(188, 158, 56, 0)']
        ]),
        // 1: MOTE_B — 晴日柳芽花粉
        bakeRadialSprite(18, [
          [0, 'rgba(248, 252, 224, 0.96)'],
          [0.30, 'rgba(162, 190, 82, 0.84)'],
          [0.68, 'rgba(132, 164, 66, 0.24)'],
          [1, 'rgba(132, 164, 66, 0)']
        ]),
        // 2: NEEDLE — 柳染深松针 (#4e7839)
        bakePineNeedleSprite(24, 'rgba(78, 120, 57, 0.96)', 'rgba(176, 208, 134, 0.88)'),
        // 3: LEAF_A — 柳染抹茶叶 (#4e7839 -> #739c52)
        bakeLeafSprite(24, 'rgba(78, 120, 57, 0.95)', 'rgba(212, 232, 174, 0.92)', 'rgba(115, 156, 82, 0.95)'),
        // 4: LEAF_B — 晴日嫩黄绿叶 (#739c52 -> #a8be52)
        bakeLeafSprite(24, 'rgba(115, 156, 82, 0.95)', 'rgba(238, 246, 196, 0.92)', 'rgba(168, 190, 82, 0.95)'),
        // 5: NOTE_A — 柳绿八分音符 ♪ (#4d7038)
        bakeNoteSprite(20, 'rgba(77, 112, 56, 0.96)'),
        // 6: NOTE_B — 晴蜜金八分音符 ♪ (#b69834)
        bakeNoteSprite(20, 'rgba(182, 152, 52, 0.95)'),
        // 7: BEAMED_NOTE_A — 柳绿双连音符 ♫ (#4d7038)
        bakeBeamedNoteSprite(28, 'rgba(77, 112, 56, 0.96)'),
        // 8: BEAMED_NOTE_B — 晴蜜金双连音符 ♫ (#b69834)
        bakeBeamedNoteSprite(28, 'rgba(182, 152, 52, 0.95)'),
        // 9: GLINT_A — 晴日木漏金芒 (#d8b648 / #fff4c4)
        bakeStarCrossSprite(
          24,
          [
            [0, 'rgba(255, 248, 212, 1)'],
            [0.24, 'rgba(216, 182, 72, 0.84)'],
            [0.58, 'rgba(196, 158, 48, 0.26)'],
            [1, 'rgba(196, 158, 48, 0)']
          ],
          'rgba(194, 156, 46, 0.76)',
          'rgba(255, 244, 196, 0.98)'
        ),
        // 10–12: GLINT_B / DEW 占位（晴午零占用）
        null,
        null,
        null,
        // 13: BOKEH_A — 香槟暖金木漏光斑 (#f2d67c)
        bakeBokehOrbSprite(48, '#f2d67c', '#e6bd50'),
        // 14: BOKEH_B — 晴日嫩柳木漏光斑 (#cbe08e)
        bakeBokehOrbSprite(48, '#cbe08e', '#9ec458'),
        // 15: DANDELION 占位（晴午零占用）
        null,
        // 16–18: 晴午前景柔和清晰光标微尘与点击露晕 (#4d8036 柳染抹茶 + #d49a1e 晴蜜金)
        ...bakeFxSprites('noon')
      ];
    } else if (key === 'sunset') {
      // 暮金：薄柿霞空 × 淡香和纸（逆光蒲公英绒絮 + 窑变陶红秋叶松针 + 暮金光斑星火 + 单双音符）
      sprites = [
        // 0: MOTE_A — 暖桃金星火 (#f2a85c)
        bakeRadialSprite(18, [
          [0, 'rgba(255, 246, 224, 0.98)'],
          [0.28, 'rgba(242, 168, 92, 0.88)'],
          [0.66, 'rgba(218, 128, 62, 0.28)'],
          [1, 'rgba(218, 128, 62, 0)']
        ]),
        // 1: MOTE_B — 薄柿霞粉星火 (#e28f84)
        bakeRadialSprite(18, [
          [0, 'rgba(255, 240, 234, 0.96)'],
          [0.30, 'rgba(226, 143, 132, 0.86)'],
          [0.68, 'rgba(196, 108, 100, 0.26)'],
          [1, 'rgba(196, 108, 100, 0)']
        ]),
        // 2: NEEDLE — 窑变陶红松针 (#b85e46)
        bakePineNeedleSprite(24, 'rgba(184, 94, 70, 0.96)', 'rgba(242, 194, 152, 0.88)'),
        // 3: LEAF_A — 蜜琥珀秋杏叶 (#b85e46 -> #d68c3e)
        bakeLeafSprite(24, 'rgba(184, 94, 70, 0.95)', 'rgba(252, 224, 184, 0.92)', 'rgba(214, 140, 62, 0.95)'),
        // 4: LEAF_B — 玫瑰金暮枫叶 (#bd706b)
        bakeLeafSprite(24, 'rgba(170, 88, 84, 0.94)', 'rgba(248, 212, 206, 0.90)', 'rgba(189, 112, 107, 0.94)'),
        // 5: NOTE_A — 陶红八分音符 ♪ (#9c543e)
        bakeNoteSprite(20, 'rgba(156, 84, 62, 0.96)'),
        // 6: NOTE_B — 琥珀金八分音符 ♪ (#c98142)
        bakeNoteSprite(20, 'rgba(201, 129, 66, 0.95)'),
        // 7: BEAMED_NOTE_A — 陶红双连音符 ♫ (#9c543e)
        bakeBeamedNoteSprite(28, 'rgba(156, 84, 62, 0.96)'),
        // 8: BEAMED_NOTE_B — 琥珀金双连音符 ♫ (#c98142)
        bakeBeamedNoteSprite(28, 'rgba(201, 129, 66, 0.95)'),
        // 9: GLINT_A — 暮金琥珀日芒 (#f2a85c)
        bakeStarCrossSprite(
          24,
          [
            [0, 'rgba(255, 248, 228, 1)'],
            [0.24, 'rgba(242, 168, 92, 0.86)'],
            [0.58, 'rgba(218, 132, 58, 0.28)'],
            [1, 'rgba(218, 132, 58, 0)']
          ],
          'rgba(216, 130, 56, 0.78)',
          'rgba(255, 242, 214, 0.98)'
        ),
        // 10–12: GLINT_B / DEW 占位（暮金零占用）
        null,
        null,
        null,
        // 13: BOKEH_A — 暖桃金暮光虚焦光斑 (#f2a85c)
        bakeBokehOrbSprite(48, '#f2a85c', '#e08942'),
        // 14: BOKEH_B — 薄柿玫瑰暮光虚焦光斑 (#e28f84)
        bakeBokehOrbSprite(48, '#e28f84', '#c96c64'),
        // 15: DANDELION — 逆光奶油金蒲公英绒絮 (#f7c982 + #a85842)
        bakeDandelionSprite(32, '#f7c982', '#a85842'),
        // 16–18: 暮金前景柔和清晰光标微尘与点击露晕 (#bd543c 窑变陶红 + #e08a2a 琥珀金)
        ...bakeFxSprites('sunset')
      ];
    } else {
      // night: 藍鼠星穹 × 和纸暖灯（15 张微型离屏精灵，含三色星光、双色双景深萤火虫、月光松针、流星与微交互星尘，零雾尘）
      sprites = [
        // 0: STAR_SILVER_DOT — 冰银星点 (#eef5ff)
        bakeRadialSprite(20, [
          [0, 'rgba(255, 255, 255, 1)'],
          [0.18, 'rgba(238, 245, 255, 0.96)'],
          [0.36, 'rgba(186, 218, 250, 0.24)'],
          [0.64, 'rgba(160, 202, 244, 0.05)'],
          [1, 'rgba(160, 202, 244, 0)']
        ]),
        // 1: STAR_CHAMPAGNE_DOT — 浅香槟星点 (#fff1d4)
        bakeRadialSprite(20, [
          [0, 'rgba(255, 253, 244, 1)'],
          [0.18, 'rgba(255, 241, 212, 0.96)'],
          [0.38, 'rgba(252, 222, 160, 0.22)'],
          [0.66, 'rgba(246, 208, 140, 0.05)'],
          [1, 'rgba(246, 208, 140, 0)']
        ]),
        // 2: STAR_PERIWINKLE_DOT — 浅蓝紫星点 (#d6e6ff)
        bakeRadialSprite(20, [
          [0, 'rgba(248, 252, 255, 1)'],
          [0.18, 'rgba(214, 230, 255, 0.95)'],
          [0.38, 'rgba(168, 198, 248, 0.24)'],
          [0.66, 'rgba(146, 182, 238, 0.05)'],
          [1, 'rgba(146, 182, 238, 0)']
        ]),
        // 3: STAR_SILVER_CROSS — 冰银四角星芒
        bakeStarCrossSprite(
          28,
          [
            [0, 'rgba(255, 255, 255, 1)'],
            [0.18, 'rgba(238, 245, 255, 0.90)'],
            [0.40, 'rgba(186, 218, 250, 0.22)'],
            [0.70, 'rgba(160, 202, 244, 0.05)'],
            [1, 'rgba(160, 202, 244, 0)']
          ],
          'rgba(186, 218, 250, 0.30)',
          'rgba(238, 245, 255, 0.95)'
        ),
        // 4: STAR_CHAMPAGNE_CROSS — 浅香槟四角星芒
        bakeStarCrossSprite(
          28,
          [
            [0, 'rgba(255, 253, 246, 1)'],
            [0.18, 'rgba(255, 241, 212, 0.90)'],
            [0.40, 'rgba(252, 222, 160, 0.20)'],
            [0.70, 'rgba(246, 208, 140, 0.05)'],
            [1, 'rgba(246, 208, 140, 0)']
          ],
          'rgba(252, 222, 160, 0.28)',
          'rgba(255, 241, 212, 0.95)'
        ),
        // 5: STAR_PERIWINKLE_CROSS — 浅蓝紫四角星芒
        bakeStarCrossSprite(
          28,
          [
            [0, 'rgba(248, 252, 255, 1)'],
            [0.18, 'rgba(214, 230, 255, 0.90)'],
            [0.40, 'rgba(168, 198, 248, 0.22)'],
            [0.70, 'rgba(146, 182, 238, 0.05)'],
            [1, 'rgba(146, 182, 238, 0)']
          ],
          'rgba(168, 198, 248, 0.30)',
          'rgba(214, 230, 255, 0.95)'
        ),
        // 6: FIREFLY_GOLD_NEAR — 近景暖蜜灯金萤火虫 (#ffe59c)
        bakeRadialSprite(28, [
          [0, 'rgba(255, 252, 234, 1)'],
          [0.15, 'rgba(255, 229, 156, 0.96)'],
          [0.36, 'rgba(248, 200, 102, 0.40)'],
          [0.66, 'rgba(232, 176, 78, 0.12)'],
          [1, 'rgba(232, 176, 78, 0)']
        ]),
        // 7: FIREFLY_GOLD_FAR — 远景柔和暖蜜萤火虫
        bakeRadialSprite(20, [
          [0, 'rgba(255, 246, 206, 0.96)'],
          [0.20, 'rgba(255, 229, 156, 0.84)'],
          [0.46, 'rgba(248, 200, 102, 0.34)'],
          [0.74, 'rgba(232, 176, 78, 0.08)'],
          [1, 'rgba(232, 176, 78, 0)']
        ]),
        // 8: FIREFLY_JADE_NEAR — 近景青瓷松玉萤火虫 (#c4eeb2)
        bakeRadialSprite(28, [
          [0, 'rgba(242, 255, 234, 1)'],
          [0.16, 'rgba(196, 238, 178, 0.95)'],
          [0.38, 'rgba(144, 216, 146, 0.34)'],
          [0.66, 'rgba(112, 194, 128, 0.10)'],
          [1, 'rgba(112, 194, 128, 0)']
        ]),
        // 9: FIREFLY_JADE_FAR — 远景柔和青瓷萤火虫
        bakeRadialSprite(20, [
          [0, 'rgba(232, 254, 220, 0.95)'],
          [0.22, 'rgba(196, 238, 178, 0.82)'],
          [0.48, 'rgba(144, 216, 146, 0.28)'],
          [0.76, 'rgba(112, 194, 128, 0.07)'],
          [1, 'rgba(112, 194, 128, 0)']
        ]),
        // 10: NEEDLE — 月下银蓝松针
        bakePineNeedleSprite(24, 'rgba(146, 174, 202, 0.84)', 'rgba(216, 232, 248, 0.78)'),
        // 11: METEOR — 96×12 预烘焙针尖流星（运行时零 createLinearGradient）
        bakeMeteorSprite(96, 12, 'rgba(238, 245, 255, 0.94)', 'rgba(176, 210, 246, 0.38)'),
        // 12–14: 林夜前景柔和清晰光标微尘与点击露晕 (#d49226 暖灯金 + #5a86b8 月华靛银)
        ...bakeFxSprites('night')
      ];
    }

    spriteCache.set(key, sprites);
    return sprites;
  }

  function randRange(min, max) {
    return min + Math.random() * (max - min);
  }

  function smoothstep01(u) {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    return u * u * (3 - 2 * u);
  }

  function nowMs() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  class LightingParticleEngine {
    constructor() {
      this.canvas = null;
      this.ctx = null;
      this.fxCanvas = null;
      this.fxCtx = null;
      this.width = 0;
      this.height = 0;
      this.contentWidth = 1140;
      this.phase = null;
      this.sprites = null;
      this.particles = [];
      this.meteor = null;
      this.nextMeteorIn = randRange(3.2, 6.2);
      this.flurry = null;
      this.nextFlurryIn = 0;
      this.lastFlurrySide = 'right';

      // 顶层微交互池（#xslLightingFxCanvas，单主控 RAF 消费，闲置零重绘）
      this.fxSparkles = [];
      this.fxRipples = [];
      this.fxDirty = false;
      this.lastSparkleTs = -1000;
      this.lastSparkleX = -9999;
      this.lastSparkleY = -9999;
      this.lastRippleTs = -1000;
      this.prevPointerX = -9999;
      this.prevPointerY = -9999;
      this.prevPointerTs = 0;

      // 外翼轻风拂叶 / 萤火虫避让共享光标坐标
      this.pointerX = -9999;
      this.pointerY = -9999;
      this.pointerActive = false;
      this.pointerMoveTs = 0;

      this.animId = null;
      this.lastTs = 0;
      this.elapsed = 0;
      this.eventsBound = false;
      this._boundTick = this.tick.bind(this);
      this._boundResize = this.resize.bind(this);
      this._boundPointerMove = this.onPointerMove.bind(this);
      this._boundPointerDown = this.onPointerDown.bind(this);
      this._boundPointerLeave = this.onPointerLeave.bind(this);
    }

    mount() {
      if (!document.body) return;
      if (!this.canvas || !this.canvas.isConnected) {
        let el = document.getElementById('xslLightingCanvas');
        if (!el) {
          el = document.createElement('canvas');
          el.id = 'xslLightingCanvas';
          el.className = 'xsl-lighting-canvas';
          el.setAttribute('aria-hidden', 'true');
          const stage = document.getElementById('xslLightingStage');
          if (stage && stage.parentNode === document.body && typeof document.body.insertBefore === 'function') {
            document.body.insertBefore(el, stage.nextSibling || null);
          } else if (typeof document.body.prepend === 'function') {
            document.body.prepend(el);
          } else if (typeof document.body.appendChild === 'function') {
            document.body.appendChild(el);
          }
        }
        this.canvas = el;
        this.ctx = typeof el.getContext === 'function' ? el.getContext('2d') : null;
      }

      if (!this.fxCanvas || !this.fxCanvas.isConnected) {
        let fxEl = document.getElementById('xslLightingFxCanvas');
        if (!fxEl) {
          fxEl = document.createElement('canvas');
          fxEl.id = 'xslLightingFxCanvas';
          fxEl.className = 'xsl-lighting-fx-canvas';
          fxEl.setAttribute('aria-hidden', 'true');
          if (this.canvas && this.canvas.parentNode === document.body && typeof document.body.insertBefore === 'function') {
            document.body.insertBefore(fxEl, this.canvas.nextSibling || null);
          } else if (typeof document.body.appendChild === 'function') {
            document.body.appendChild(fxEl);
          }
        }
        this.fxCanvas = fxEl;
        this.fxCtx = typeof fxEl.getContext === 'function' ? fxEl.getContext('2d') : null;
      }

      if (!this.eventsBound) {
        this.eventsBound = true;
        window.addEventListener('resize', this._boundResize, { passive: true });
        document.addEventListener('pointermove', this._boundPointerMove, { passive: true });
        document.addEventListener('pointerdown', this._boundPointerDown, { passive: true });
        document.addEventListener('pointerleave', this._boundPointerLeave, { passive: true });
        window.addEventListener('blur', this._boundPointerLeave, { passive: true });
      }
      this.resize();
    }

    measureContentWidth() {
      const fallback = 1140;
      try {
        if (typeof document.querySelector !== 'function') return fallback;
        const container = document.querySelector('.app, main.layout');
        if (!container || container.hidden) return fallback;
        if (container.style && container.style.display === 'none') return fallback;
        if (typeof container.getBoundingClientRect === 'function') {
          const rect = container.getBoundingClientRect();
          if (!rect || !Number.isFinite(rect.width) || rect.width <= 0) return fallback;
          if (typeof rect.height === 'number' && rect.height <= 0) return fallback;
          return Math.round(rect.width);
        }
        if (typeof container.offsetWidth === 'number' && container.offsetWidth > 0) {
          return Math.round(container.offsetWidth);
        }
      } catch (e) {}
      return fallback;
    }

    computeFlank(w, colWidth) {
      const width = Math.max(1, w || this.width || window.innerWidth || 1280);
      const columnWidth = (typeof colWidth === 'number' && colWidth > 0)
        ? colWidth
        : (this.contentWidth > 0 ? this.contentWidth : 1140);
      // 依据缓存的主内容列宽（.app / main.layout，缺省 1140px），全四态动态计算两侧裸露天际外翼宽度（0 逐帧布局读取）
      return Math.min(width * 0.42, Math.max(width * 0.11, (width - columnWidth) * 0.5 + 16));
    }

    configureCanvasSize(el, ctx, w, h, dpr) {
      if (!el) return;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
      if (ctx) {
        if (typeof ctx.setTransform === 'function') {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        } else if (typeof ctx.scale === 'function') {
          ctx.scale(dpr, dpr);
        }
      }
    }

    resize() {
      if (!this.canvas && !this.fxCanvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const prevW = this.width;
      const prevH = this.height;
      const prevColW = this.contentWidth;
      const w = Math.max(1, window.innerWidth || 1280);
      const h = Math.max(1, window.innerHeight || 800);
      this.width = w;
      this.height = h;
      this.contentWidth = this.measureContentWidth();
      this.configureCanvasSize(this.canvas, this.ctx, w, h, dpr);
      this.configureCanvasSize(this.fxCanvas, this.fxCtx, w, h, dpr);

      if (prevW > 0 && prevH > 0 && (prevW !== w || prevH !== h || prevColW !== this.contentWidth) && this.particles.length) {
        const sx = w / prevW;
        const sy = h / prevH;
        const prevFlank = this.computeFlank(prevW, prevColW);
        const nextFlank = this.computeFlank(w, this.contentWidth);

        for (let i = 0; i < this.particles.length; i++) {
          const p = this.particles[i];
          if (p.flankSide === 'left') {
            const rel = Math.max(0.04, Math.min(0.95, p.x / prevFlank));
            p.x = rel * nextFlank;
            if (typeof p.baseX === 'number') {
              p.baseX = Math.max(0.04, Math.min(0.95, p.baseX / prevFlank)) * nextFlank;
            }
          } else if (p.flankSide === 'right') {
            const rel = Math.max(0.04, Math.min(0.95, (prevW - p.x) / prevFlank));
            p.x = w - rel * nextFlank;
            if (typeof p.baseX === 'number') {
              p.baseX = w - Math.max(0.04, Math.min(0.95, (prevW - p.baseX) / prevFlank)) * nextFlank;
            }
          } else {
            p.x *= sx;
            if (typeof p.baseX === 'number') p.baseX *= sx;
          }
          p.y *= sy;
          if (typeof p.baseY === 'number') p.baseY *= sy;
          if (typeof p.minY === 'number') p.minY *= sy;
          if (typeof p.maxY === 'number') p.maxY *= sy;
        }
        if (this.flurry && this.flurry.length) {
          for (let i = 0; i < this.flurry.length; i++) {
            this.flurry[i].x *= sx;
            this.flurry[i].y *= sy;
          }
        }
      }
    }

    onPointerLeave() {
      this.pointerActive = false;
      this.prevPointerTs = 0;
      this.lastSparkleX = -9999;
      this.lastSparkleY = -9999;
    }

    getFxSpriteIndices() {
      if (this.phase === 'night') {
        return {
          dotA: NIGHT_SPRITE.FX_DOT_A,
          dotB: NIGHT_SPRITE.FX_DOT_B,
          cross: NIGHT_SPRITE.FX_CROSS
        };
      }
      return {
        dotA: DAY_SPRITE.FX_DOT_A,
        dotB: DAY_SPRITE.FX_DOT_B,
        cross: DAY_SPRITE.FX_CROSS
      };
    }

    spawnCursorSparkle(x, y, cursorVx, cursorVy) {
      if (this.fxSparkles.length >= 24) {
        this.fxSparkles.shift();
      }
      const fxTheme = FX_PHASE_STYLE[this.phase] || FX_PHASE_STYLE.noon;
      const isCross = Math.random() < 0.24;
      const fxKind = isCross ? 'cross' : (Math.random() < 0.56 ? 'dotA' : 'dotB');
      // 76% 柔和羽化光点（绘制半径 3.4–5.6px => 柔光直径 6.8–11.2px）+ 24% 精致四角柔星芒（6.5–8.8px）
      const drawSize = isCross ? randRange(6.5, 8.8) : randRange(3.4, 5.6) * 2;
      const alphaRange = isCross ? fxTheme.sparkleCrossAlpha : fxTheme.sparkleDotAlpha;
      const clampedVx = Math.max(-460, Math.min(460, cursorVx || 0));
      const clampedVy = Math.max(-460, Math.min(460, cursorVy || 0));
      const speed = Math.hypot(clampedVx, clampedVy);
      let perpVx = 0;
      let perpVy = 0;
      if (speed > 8) {
        const sign = Math.random() < 0.5 ? -1 : 1;
        const perpMag = randRange(3.5, 8.5) * sign;
        perpVx = (-clampedVy / speed) * perpMag;
        perpVy = (clampedVx / speed) * perpMag;
      } else {
        perpVx = randRange(-4.0, 4.0);
        perpVy = randRange(-3.0, 3.0);
      }
      this.fxSparkles.push({
        x,
        y,
        vx: clampedVx * 0.10 + perpVx,
        vy: clampedVy * 0.10 + perpVy,
        driftX: randRange(-2.5, 2.5),
        driftY: -randRange(4.0, 8.0),
        damp: 2.2,
        fxKind,
        drawSize,
        age: 0,
        life: randRange(480, 640) / 1000,
        maxAlpha: randRange(alphaRange[0], alphaRange[1]),
        isTrail: true
      });
      this.fxDirty = true;
    }

    spawnClickRipple(x, y) {
      if (this.fxRipples.length >= 5) {
        this.fxRipples.shift();
      }
      const fxTheme = FX_PHASE_STYLE[this.phase] || FX_PHASE_STYLE.noon;
      this.fxRipples.push({
        x,
        y,
        age: 0,
        life: 0.43,
        innerDelay: 0.065,
        bloomLife: 0.26,
        outerColor: fxTheme.rippleOuter,
        innerColor: fxTheme.rippleInner,
        outerAlpha: fxTheme.outerAlpha,
        innerAlpha: fxTheme.innerAlpha,
        bloomAlpha: fxTheme.bloomAlpha
      });

      // 点击瞬间轻散 2–3 枚近距微露光（半径 1.3–2.2px，柔和外漂 8–13px，零尖锐火星）
      const burstCount = Math.random() < 0.55 ? 2 : 3;
      const baseAngle = Math.random() * Math.PI * 2;
      const moteAlphaRange = fxTheme.clickMoteAlpha || [0.34, 0.42];
      const damp = 3.4;
      for (let i = 0; i < burstCount; i++) {
        if (this.fxSparkles.length >= 24) {
          this.fxSparkles.shift();
        }
        const ang = baseAngle + (Math.PI * 2 * i) / burstCount + randRange(-0.32, 0.32);
        const life = randRange(340, 420) / 1000;
        const travel = randRange(8, 13);
        const dampIntegral = (1 - Math.exp(-damp * life)) / damp;
        const spd = travel / dampIntegral;
        this.fxSparkles.push({
          x: x + Math.cos(ang) * 1.5,
          y: y + Math.sin(ang) * 1.5,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          driftX: 0,
          driftY: -1.8,
          damp,
          fxKind: i % 2 === 0 ? 'dotA' : 'dotB',
          drawSize: randRange(1.3, 2.2) * 2,
          age: 0,
          life,
          maxAlpha: randRange(moteAlphaRange[0], moteAlphaRange[1]),
          isTrail: false
        });
      }
      this.fxDirty = true;
    }

    onPointerMove(e) {
      if (!e || e.pointerType === 'touch') return;
      if (!this.canRun()) return;

      const x = e.clientX;
      const y = e.clientY;
      if (typeof x !== 'number' || typeof y !== 'number') return;

      const now = nowMs();
      let cursorVx = 0;
      let cursorVy = 0;
      if (this.prevPointerTs > 0) {
        const moveDt = (now - this.prevPointerTs) / 1000;
        if (moveDt >= 0.004 && moveDt <= 0.18) {
          cursorVx = (x - this.prevPointerX) / moveDt;
          cursorVy = (y - this.prevPointerY) / moveDt;
        }
      }
      this.prevPointerX = x;
      this.prevPointerY = y;
      this.prevPointerTs = now;

      this.pointerX = x;
      this.pointerY = y;
      this.pointerActive = true;
      this.pointerMoveTs = now;

      // 在输入类控件内跳过光标微尘，保护文本输入专注度
      const target = e.target;
      if (target && typeof target.closest === 'function') {
        if (target.closest('input, textarea, select, [contenteditable="true"]')) {
          return;
        }
      }

      if (now - this.lastSparkleTs < 22) return;
      const dx = x - this.lastSparkleX;
      const dy = y - this.lastSparkleY;
      const distSq = dx * dx + dy * dy;
      if (distSq < 81) return;

      const prevX = this.lastSparkleX;
      const prevTs = this.lastSparkleTs;
      this.lastSparkleTs = now;
      this.lastSparkleX = x;
      this.lastSparkleY = y;

      // 轻快划过（位移 >= 22px）自动在中途补 1 枚过渡光尘，形成丝滑连续拖尾
      const isBrisk = prevX > -9000 && (now - prevTs) < 180 && distSq >= 484;
      if (isBrisk) {
        const dist = Math.sqrt(distSq);
        const backRatio = Math.min(0.48, 22 / dist);
        const mx = x - dx * backRatio + randRange(-2.4, 2.4);
        const my = y - dy * backRatio + randRange(-2.4, 2.4);
        this.spawnCursorSparkle(mx, my, cursorVx, cursorVy);
      }

      const jx = x + randRange(-2.4, 2.4);
      const jy = y + randRange(-2.4, 2.4);
      this.spawnCursorSparkle(jx, jy, cursorVx, cursorVy);
    }

    onPointerDown(e) {
      if (!e || e.pointerType === 'touch') return;
      if (typeof e.button === 'number' && e.button !== 0) return;
      if (!this.canRun()) return;

      const target = e.target;
      if (target && typeof target.closest === 'function') {
        if (target.closest('input[type="range"]')) return;
      }

      const x = e.clientX;
      const y = e.clientY;
      if (typeof x !== 'number' || typeof y !== 'number') return;

      const now = nowMs();
      if (now - this.lastRippleTs < 90) return;
      this.lastRippleTs = now;

      this.spawnClickRipple(x, y);
    }

    buildDayPhaseParticles(phase) {
      const spec = PARTICLE_SPECS[phase] || PARTICLE_SPECS.noon;
      const w = this.width || window.innerWidth || 1280;
      const h = this.height || window.innerHeight || 800;
      const flank = this.computeFlank(w);
      const leftMinX = 8;
      const leftMaxX = Math.max(leftMinX + 14, flank - 6);
      const rightMaxX = w - 8;
      const rightMinX = Math.min(rightMaxX - 14, w - flank + 6);
      const list = [];

      // 1. 最底层：柔焦木漏日 / 暮金摄影光斑（晴午 12 枚 / 暮金 6 枚：分布于外翼中上层，营造吉卜力林间景深）
      if (spec.bokeh) {
        const bs = spec.bokeh;
        for (let i = 0; i < bs.count; i++) {
          const flankSide = i % 2 === 0 ? 'left' : 'right';
          const x = flankSide === 'left'
            ? randRange(leftMinX, leftMaxX)
            : randRange(rightMinX, rightMaxX);
          const y = randRange(h * 0.04, h * 0.78);
          const period = randRange(bs.minPeriod, bs.maxPeriod);
          list.push({
            layer: 'bokeh',
            flankSide,
            x,
            y,
            drawSize: randRange(bs.minSize, bs.maxSize),
            spriteIdx: i % 2 === 0 ? DAY_SPRITE.BOKEH_A : DAY_SPRITE.BOKEH_B,
            speed: randRange(bs.minSpeed, bs.maxSpeed),
            swayAmp: bs.swayAmp,
            swayFreq: randRange(0.16, 0.34),
            swayPhase: Math.random() * Math.PI * 2,
            minAlpha: bs.minAlpha,
            maxAlpha: randRange(bs.minAlpha + 0.10, bs.maxAlpha),
            omega: (Math.PI * 2) / period,
            phaseOffset: Math.random() * Math.PI * 2
          });
        }
      }

      // 2. 晴午花粉 / 暮金暖霞星火（晴午 6 枚 / 暮金 4 枚）
      if (spec.motes) {
        const ms = spec.motes;
        for (let i = 0; i < ms.count; i++) {
          const flankSide = i % 2 === 0 ? 'left' : 'right';
          const x = flankSide === 'left'
            ? randRange(leftMinX, leftMaxX)
            : randRange(rightMinX, rightMaxX);
          const y = randRange(h * 0.04, h * 0.90);
          const radius = randRange(ms.minR, ms.maxR);
          const period = randRange(ms.minPeriod, ms.maxPeriod);
          list.push({
            layer: 'mote',
            flankSide,
            x,
            y,
            drawSize: radius * ms.spriteScale,
            spriteIdx: i % 2 === 0 ? DAY_SPRITE.MOTE_A : DAY_SPRITE.MOTE_B,
            speed: randRange(ms.minSpeed, ms.maxSpeed),
            swayAmp: ms.swayAmp,
            swayFreq: randRange(0.26, 0.54),
            swayPhase: Math.random() * Math.PI * 2,
            minAlpha: ms.minAlpha,
            maxAlpha: randRange(ms.minAlpha + 0.14, ms.maxAlpha),
            omega: (Math.PI * 2) / period,
            phaseOffset: Math.random() * Math.PI * 2
          });
        }
      }

      // 3. 晨露晶莹水珠（晨露 14 枚：7 左 + 7 右，沿 122° 轻盈漂浮 + 微风拂动）
      if (spec.dewdrops) {
        const ds = spec.dewdrops;
        for (let i = 0; i < ds.count; i++) {
          const flankSide = i % 2 === 0 ? 'left' : 'right';
          const x = flankSide === 'left'
            ? randRange(leftMinX, leftMaxX)
            : randRange(rightMinX, rightMaxX);
          const y = randRange(h * 0.04, h * 0.92);
          const period = randRange(ds.minPeriod, ds.maxPeriod);
          list.push({
            layer: 'dew',
            flankSide,
            x,
            y,
            drawSize: randRange(ds.minSize, ds.maxSize),
            spriteIdx: i % 2 === 0 ? DAY_SPRITE.DEW_A : DAY_SPRITE.DEW_B,
            speed: randRange(ds.minSpeed, ds.maxSpeed),
            swayAmp: ds.swayAmp,
            swayFreq: randRange(0.28, 0.56),
            swayPhase: Math.random() * Math.PI * 2,
            buoyFreq: randRange(0.42, 0.78),
            buoyPhase: Math.random() * Math.PI * 2,
            minAlpha: ds.minAlpha,
            maxAlpha: randRange(ds.minAlpha + 0.18, ds.maxAlpha),
            omega: (Math.PI * 2) / period,
            phaseOffset: Math.random() * Math.PI * 2
          });
        }
      }

      // 4. 四角日芒微光（晨露 10 枚双色上外翼与人物周围 / 晴午 4 枚 / 暮金 2 枚，<= 0.22Hz）
      if (spec.glints) {
        const gs = spec.glints;
        const hasGlintB = phase === 'dawn';
        for (let i = 0; i < gs.count; i++) {
          const flankSide = i % 2 === 0 ? 'left' : 'right';
          const x = flankSide === 'left'
            ? randRange(leftMinX + 6, Math.max(leftMinX + 16, leftMaxX - 6))
            : randRange(Math.min(rightMaxX - 16, rightMinX + 6), rightMaxX - 6);
          const minY = h * 0.04;
          const maxY = flankSide === 'right' ? h * 0.64 : h * 0.54;
          const y = randRange(minY, maxY);
          const period = randRange(gs.minPeriod, gs.maxPeriod);
          list.push({
            layer: 'glint',
            flankSide,
            x,
            y,
            baseX: x,
            baseY: y,
            minY,
            maxY,
            drawSize: randRange(gs.minSize, gs.maxSize),
            spriteIdx: (hasGlintB && i % 2 === 1) ? DAY_SPRITE.GLINT_B : DAY_SPRITE.GLINT_A,
            speed: randRange(gs.minSpeed, gs.maxSpeed),
            minAlpha: gs.minAlpha,
            maxAlpha: randRange(Math.min(gs.maxAlpha, gs.minAlpha + 0.22), gs.maxAlpha),
            omega: (Math.PI * 2) / period,
            phaseOffset: Math.random() * Math.PI * 2,
            swayFreq: randRange(0.16, 0.30),
            swayPhase: Math.random() * Math.PI * 2,
            swayAmp: randRange(2.2, 4.4)
          });
        }
      }

      // 5. 暮金逆光蒲公英绒絮（暮金 16 枚：8 左 + 8 右，沿 232° 由右向左轻盈起伏滑翔 + 光标微风拂动）
      if (spec.dandelions) {
        const dls = spec.dandelions;
        const farCount = dls.farCount || 0;
        for (let i = 0; i < dls.count; i++) {
          const flankSide = i % 2 === 0 ? 'left' : 'right';
          const isFar = i < farCount;
          const size = isFar
            ? randRange(dls.farMinSize, dls.farMaxSize)
            : randRange(dls.nearMinSize, dls.nearMaxSize);
          const x = flankSide === 'left'
            ? randRange(leftMinX, leftMaxX)
            : randRange(rightMinX, rightMaxX);
          const y = randRange(h * 0.04, h * 0.90);
          const speedBase = randRange(dls.minSpeed, dls.maxSpeed);
          list.push({
            layer: 'dandelion',
            flankSide,
            x,
            y,
            drawSize: size,
            spriteIdx: DAY_SPRITE.DANDELION,
            speed: isFar ? speedBase * 0.78 : speedBase,
            swayAmp: dls.swayAmp * (isFar ? 0.76 : 1),
            swayFreq: randRange(0.36, 0.68),
            swayPhase: Math.random() * Math.PI * 2,
            bobAmp: randRange(4.0, 8.5) * (isFar ? 0.75 : 1),
            bobFreq: randRange(0.55, 0.95),
            bobPhase: Math.random() * Math.PI * 2,
            baseTilt: randRange(-0.42, -0.14),
            rockAmp: randRange(0.14, 0.28),
            rockFreq: randRange(0.70, 1.15),
            rockPhase: Math.random() * Math.PI * 2,
            alpha: isFar
              ? randRange(dls.minAlpha, dls.minAlpha + 0.16)
              : randRange(dls.minAlpha + 0.14, dls.maxAlpha)
          });
        }
      }

      // 6. 双景深松针与 3D 翻飞落叶（晨露 14 / 晴午 18 / 暮金 14：远近双景深 + 光标拂风偏转）
      const fs = spec.foliage;
      const farCount = fs.farCount || 0;
      for (let i = 0; i < fs.count; i++) {
        const flankSide = i % 2 === 0 ? 'left' : 'right';
        const isNeedle = i < fs.needleCount;
        const isFar = i < farCount;
        let size;
        if (farCount > 0) {
          size = isFar
            ? randRange(fs.farMinSize, fs.farMaxSize)
            : randRange(fs.nearMinSize, fs.nearMaxSize);
        } else {
          size = randRange(fs.minSize, fs.maxSize);
        }
        const x = flankSide === 'left'
          ? randRange(leftMinX, leftMaxX)
          : randRange(rightMinX, rightMaxX);
        const y = randRange(h * 0.02, h * 0.92);
        const spriteIdx = isNeedle
          ? DAY_SPRITE.NEEDLE
          : (i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B);
        const speedBase = randRange(fs.minSpeed, fs.maxSpeed);

        list.push({
          layer: isNeedle ? 'needle' : 'leaf',
          flankSide,
          x,
          y,
          drawSize: size,
          spriteIdx,
          speed: isFar ? speedBase * 0.78 : speedBase,
          swayAmp: fs.swayAmp * (isFar ? 0.75 : 1),
          swayFreq: randRange(0.32, 0.62),
          swayPhase: Math.random() * Math.PI * 2,
          angle: Math.random() * Math.PI * 2,
          spin: randRange(-0.85, 0.85),
          tumble: Math.random() * Math.PI * 2,
          tumbleSpeed: randRange(0.85, 1.55),
          alpha: isFar
            ? randRange(fs.minAlpha, fs.minAlpha + 0.16)
            : randRange(fs.minAlpha + 0.14, fs.maxAlpha)
        });
      }

      // 7. 外翼轻盈上浮单双矢量音符 ♪ & ♫（晨露 8 / 晴午 8 / 暮金 6：左右外翼均衡分布）
      const ns = spec.notes;
      for (let i = 0; i < ns.count; i++) {
        const flankSide = i % 2 === 0 ? 'left' : 'right';
        const isBeamed = (i % 4) >= 2;
        const useAltColor = i % 2 === 1;
        const spriteIdx = isBeamed
          ? (useAltColor ? DAY_SPRITE.BEAMED_NOTE_B : DAY_SPRITE.BEAMED_NOTE_A)
          : (useAltColor ? DAY_SPRITE.NOTE_B : DAY_SPRITE.NOTE_A);
        const x = flankSide === 'left'
          ? randRange(leftMinX + 8, Math.max(leftMinX + 14, leftMaxX - 8))
          : randRange(Math.min(rightMaxX - 14, rightMinX + 8), rightMaxX - 8);
        const y = randRange(h * 0.12, h * 0.88);
        list.push({
          layer: 'note',
          flankSide,
          x,
          y,
          baseX: x,
          drawSize: isBeamed
            ? randRange(ns.beamedMinSize || ns.minSize + 3, ns.beamedMaxSize || ns.maxSize + 3)
            : randRange(ns.minSize, ns.maxSize),
          spriteIdx,
          speed: randRange(ns.minSpeed, ns.maxSpeed),
          swayAmp: randRange(ns.swayAmp * 0.65, ns.swayAmp),
          swayFreq: randRange(0.45, 0.85),
          swayPhase: Math.random() * Math.PI * 2,
          rockPhase: Math.random() * Math.PI * 2,
          alpha: randRange(ns.minAlpha, ns.maxAlpha)
        });
      }

      this.particles = list;
      this.meteor = null;
      this.flurry = null;
      this.nextFlurryIn = spec.flurry
        ? randRange(spec.flurry.initMinCooldown, spec.flurry.initMaxCooldown)
        : 0;
    }

    // 昼间三态周期清风飞絮事件：晨露「晨风露芒」/ 晴午「晴风松叶」/ 暮金「暮风金絮」
    spawnDaylightFlurry(phase, w, h) {
      const spec = PARTICLE_SPECS[phase];
      if (!spec || !spec.flurry) return;
      const fSpec = spec.flurry;
      const flank = this.computeFlank(w);
      const count = fSpec.minCount + Math.floor(Math.random() * (fSpec.maxCount - fSpec.minCount + 1));

      // 左右外翼交替掠过（暮金略偏右侧贴合人物逆光光线）
      let flankSide;
      if (phase === 'sunset') {
        flankSide = this.lastFlurrySide === 'right'
          ? (Math.random() < 0.65 ? 'left' : 'right')
          : 'right';
      } else {
        flankSide = this.lastFlurrySide === 'left' ? 'right' : 'left';
      }
      this.lastFlurrySide = flankSide;

      const dirX = spec.dirX;
      const dirY = phase === 'sunset' ? spec.dirY * 0.74 : spec.dirY;
      const norm = Math.hypot(dirX, dirY) || 1;
      const ux = dirX / norm;
      const uy = dirY / norm;
      const perpX = -uy;
      const perpY = ux;

      // 依据风向从对应外翼迎风边缘出发，沿对角线优雅拂过裸露天际
      let anchorX;
      let anchorY;
      if (flankSide === 'left') {
        anchorX = ux >= 0
          ? randRange(-8, Math.max(12, flank * 0.24))
          : randRange(Math.max(24, flank * 0.72), flank + 12);
      } else {
        anchorX = ux >= 0
          ? randRange(w - flank - 10, Math.min(w - 24, w - flank * 0.70))
          : randRange(Math.min(w - 12, w - flank * 0.22), w + 8);
      }
      anchorY = randRange(h * 0.07, h * 0.36);

      const baseDur = randRange(fSpec.minDur, fSpec.maxDur);
      const travelDist = Math.max(160, Math.min(flank * 1.45, randRange(210, 320)));
      const baseSpeed = travelDist / baseDur;
      const ribbonPhase = Math.random() * Math.PI * 2;
      const mid = (count - 1) * 0.5;
      const items = [];

      for (let i = 0; i < count; i++) {
        const lateral = (i - mid) * randRange(13, 22) + randRange(-5, 5);
        const dur = baseDur * randRange(0.90, 1.12);
        const spd = baseSpeed * randRange(0.88, 1.14);
        let kind = 'leaf';
        let spriteIdx = DAY_SPRITE.LEAF_A;
        let drawSize = randRange(16, 22);
        let maxAlpha = randRange(0.68, 0.86);

        if (phase === 'dawn') {
          if (i % 3 === 0) {
            kind = 'glint';
            spriteIdx = i === 0 ? DAY_SPRITE.GLINT_A : DAY_SPRITE.GLINT_B;
            drawSize = randRange(14, 21);
            maxAlpha = randRange(0.72, 0.90);
          } else if (i % 3 === 1) {
            kind = 'dew';
            spriteIdx = i % 2 === 0 ? DAY_SPRITE.DEW_A : DAY_SPRITE.DEW_B;
            drawSize = randRange(13, 18);
            maxAlpha = randRange(0.66, 0.84);
          } else {
            kind = 'leaf';
            spriteIdx = i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B;
            drawSize = randRange(17, 23);
            maxAlpha = randRange(0.64, 0.82);
          }
        } else if (phase === 'noon') {
          if (i === count - 1 || i === 1) {
            kind = 'glint';
            spriteIdx = DAY_SPRITE.GLINT_A;
            drawSize = randRange(14, 20);
            maxAlpha = randRange(0.68, 0.86);
          } else if (i % 3 === 0) {
            kind = 'needle';
            spriteIdx = DAY_SPRITE.NEEDLE;
            drawSize = randRange(17, 23);
            maxAlpha = randRange(0.66, 0.82);
          } else {
            kind = 'leaf';
            spriteIdx = i % 2 === 0 ? DAY_SPRITE.LEAF_A : DAY_SPRITE.LEAF_B;
            drawSize = randRange(17, 24);
            maxAlpha = randRange(0.66, 0.84);
          }
        } else {
          // sunset: 暮风金絮（逆光蒲公英绒絮 + 琥珀日芒星火）
          if (i % 2 === 0) {
            kind = 'dandelion';
            spriteIdx = DAY_SPRITE.DANDELION;
            drawSize = randRange(23, 31);
            maxAlpha = randRange(0.72, 0.88);
          } else {
            kind = i === 1 ? 'glint' : 'spark';
            spriteIdx = i === 1 ? DAY_SPRITE.GLINT_A : DAY_SPRITE.MOTE_A;
            drawSize = i === 1 ? randRange(15, 22) : randRange(12, 18);
            maxAlpha = randRange(0.68, 0.86);
          }
        }

        items.push({
          kind,
          flankSide,
          spriteIdx,
          drawSize,
          x: anchorX + perpX * lateral - ux * (i * 10),
          y: anchorY + perpY * lateral - uy * (i * 10),
          vx: ux * spd,
          vy: uy * spd,
          perpX,
          perpY,
          waveAmp: randRange(12, 22),
          waveFreq: randRange(1.4, 2.2),
          wavePhase: ribbonPhase + i * 0.45,
          delay: i * randRange(0.11, 0.19),
          age: 0,
          dur,
          angle: kind === 'dandelion' ? randRange(-0.42, -0.16) : randRange(0, Math.PI * 2),
          spin: kind === 'dandelion' ? randRange(-0.22, 0.22) : randRange(-1.4, 1.4),
          tumble: Math.random() * Math.PI * 2,
          tumbleSpeed: randRange(1.4, 2.4),
          maxAlpha
        });
      }

      this.flurry = items;
    }

    renderDaylightFlurry(ctx, dt, w, h, spec, sprites) {
      if (!spec || !spec.flurry) return;

      if (!this.flurry) {
        this.nextFlurryIn -= dt;
        if (this.nextFlurryIn <= 0) {
          this.spawnDaylightFlurry(this.phase, w, h);
        }
        return;
      }

      let activeCount = 0;
      for (let i = 0; i < this.flurry.length; i++) {
        const f = this.flurry[i];
        if (f.delay > 0) {
          f.delay -= dt;
          activeCount += 1;
          continue;
        }
        f.age += dt;
        const prog = f.age / f.dur;
        if (prog >= 1) continue;
        activeCount += 1;

        const ribbonSway = Math.cos(f.age * f.waveFreq + f.wavePhase) * f.waveAmp;
        f.x += (f.vx + f.perpX * ribbonSway) * dt;
        f.y += (f.vy + f.perpY * ribbonSway) * dt;
        if (f.kind === 'leaf' || f.kind === 'needle') {
          f.angle += f.spin * dt;
          if (f.kind === 'leaf') f.tumble += f.tumbleSpeed * dt;
        } else if (f.kind === 'dandelion') {
          f.angle += Math.sin(f.age * 1.5 + f.wavePhase) * 0.18 * dt;
        }

        const fadeIn = prog < 0.18 ? (prog / 0.18) : 1;
        const fadeOut = prog > 0.68 ? Math.pow(1 - (prog - 0.68) / 0.32, 1.5) : 1;
        const colFactor = this.computeColumnAlphaFactor(f.x, f.y, w, h, this.phase, 0.22);
        const alpha = f.maxAlpha * fadeIn * fadeOut * colFactor;
        const sprite = sprites[f.spriteIdx];
        if (!sprite || alpha <= 0.01) continue;

        const size = f.drawSize;
        if (f.kind === 'leaf' || f.kind === 'needle' || f.kind === 'dandelion') {
          ctx.save();
          ctx.translate(f.x, f.y);
          ctx.rotate(f.angle);
          if (f.kind === 'leaf') {
            const rawFlip = Math.cos(f.tumble);
            const flipY = Math.abs(rawFlip) < 0.16 ? (rawFlip >= 0 ? 0.16 : -0.16) : rawFlip;
            ctx.scale(1, flipY);
          }
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
          ctx.restore();
        } else {
          ctx.globalAlpha = alpha;
          ctx.drawImage(sprite, f.x - size * 0.5, f.y - size * 0.5, size, size);
        }
      }

      if (activeCount === 0) {
        this.flurry = null;
        this.nextFlurryIn = randRange(spec.flurry.minCooldown, spec.flurry.maxCooldown);
      }
    }

    buildNightParticles() {
      const spec = PARTICLE_SPECS.night;
      const w = this.width || window.innerWidth || 1280;
      const h = this.height || window.innerHeight || 800;
      const flank = this.computeFlank(w);
      const topStripMaxY = Math.min(24, Math.max(10, h * 0.028));
      const leftMinX = 10;
      const leftMaxX = Math.max(leftMinX + 12, flank - 8);
      const rightMaxX = w - 10;
      const rightMinX = Math.min(rightMaxX - 12, w - flank + 8);
      const list = [];

      // Layer 1 — 三色清澈星光（28 枚：左外翼 12 + 右外翼 12 + 页头上方星带 4，40% 四角星芒，中央 1140px 严格 0 枚）
      const starSpec = spec.stars;
      for (let i = 0; i < starSpec.count; i++) {
        let starBand;
        let flankSide;
        let x;
        let y;
        if (i < 12) {
          starBand = 'left';
          flankSide = 'left';
          const xFrac = ((i * 0.37) % 1) * 0.84 + randRange(0.04, 0.14);
          x = leftMinX + xFrac * (leftMaxX - leftMinX);
          y = i < 7
            ? randRange(h * 0.02, h * 0.38)
            : randRange(h * 0.40, h * 0.76);
        } else if (i < 24) {
          starBand = 'right';
          flankSide = 'right';
          const j = i - 12;
          const xFrac = ((j * 0.41) % 1) * 0.84 + randRange(0.04, 0.14);
          x = rightMinX + xFrac * (rightMaxX - rightMinX);
          y = j < 7
            ? randRange(h * 0.02, h * 0.36)
            : randRange(h * 0.38, h * 0.66);
        } else {
          starBand = 'top';
          flankSide = 'top';
          const j = i - 24;
          const slice = (j + randRange(0.15, 0.85)) / 4;
          x = w * (0.04 + slice * 0.92);
          y = randRange(5, topStripMaxY);
        }

        // 三色星辉分布：冰银 ~45% / 浅香槟 ~30% / 浅蓝紫 ~25%
        const tintMod = i % 10;
        const tint = tintMod < 4 ? 0 : (tintMod < 7 ? 1 : 2);
        // 40% 较大星光采用离屏四角星芒精灵
        const isLarge = (i % 5) === 0 || (i % 5) === 3;
        const radius = isLarge
          ? randRange(starSpec.crossMinR, starSpec.maxR)
          : randRange(starSpec.minR, starSpec.crossMinR - 0.05);
        const spriteIdx = isLarge
          ? (NIGHT_SPRITE.STAR_SILVER_CROSS + tint)
          : (NIGHT_SPRITE.STAR_SILVER_DOT + tint);
        const drawSize = radius * (isLarge ? starSpec.crossScale : starSpec.dotScale);
        const period = randRange(starSpec.minPeriod, starSpec.maxPeriod);

        list.push({
          layer: 'star',
          starBand,
          flankSide,
          x,
          y,
          baseX: x,
          baseY: y,
          radius,
          drawSize,
          spriteIdx,
          speed: randRange(starSpec.minSpeed, starSpec.maxSpeed),
          minAlpha: starSpec.minAlpha,
          maxAlpha: isLarge ? randRange(0.62, starSpec.maxAlpha) : randRange(0.48, 0.70),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          swayFreq: randRange(0.14, 0.28),
          swayPhase: Math.random() * Math.PI * 2,
          swayAmp: starBand === 'top' ? randRange(1.0, 2.0) : randRange(1.6, 3.2)
        });
      }

      // Layer 2 — 4 枚月下银蓝松针（左外翼 2 + 右外翼 2，静谧飘落）
      const ns = spec.needles;
      for (let i = 0; i < ns.count; i++) {
        const flankSide = i % 2 === 0 ? 'left' : 'right';
        const x = flankSide === 'left'
          ? randRange(leftMinX, leftMaxX)
          : randRange(rightMinX, rightMaxX);
        const y = randRange(h * 0.06, h * 0.88);
        list.push({
          layer: 'needle',
          flankSide,
          x,
          y,
          drawSize: randRange(ns.minSize, ns.maxSize),
          spriteIdx: NIGHT_SPRITE.NEEDLE,
          speed: randRange(ns.minSpeed, ns.maxSpeed),
          swayAmp: ns.swayAmp,
          swayFreq: randRange(0.24, 0.46),
          swayPhase: Math.random() * Math.PI * 2,
          angle: Math.random() * Math.PI * 2,
          spin: randRange(-0.45, 0.45),
          alpha: randRange(ns.minAlpha, ns.maxAlpha)
        });
      }

      // Layer 3 — 16 枚双色双景深外翼萤火虫（8 左 + 8 右环绕 bg-person.webp；10 暖蜜金 #ffe59c / 6 青瓷玉 #c4eeb2）
      const ffSpec = spec.fireflies;
      const jadeIndices = new Set([1, 4, 7, 10, 12, 15]);

      for (let i = 0; i < ffSpec.count; i++) {
        const isNear = i >= ffSpec.farCount;
        const depthSpec = isNear ? ffSpec.near : ffSpec.far;
        const isJade = jadeIndices.has(i);
        const flankSide = i % 2 === 0 ? 'left' : 'right';

        const x = flankSide === 'left'
          ? randRange(leftMinX + 4, Math.max(leftMinX + 10, leftMaxX - 4))
          : randRange(Math.min(rightMaxX - 10, rightMinX + 4), rightMaxX - 4);
        const y = flankSide === 'left'
          ? randRange(h * 0.08, h * 0.88)
          : randRange(h * 0.08, h * 0.86);
        const heading = randRange(-Math.PI, Math.PI);

        const radius = randRange(depthSpec.minR, depthSpec.maxR);
        const period = randRange(depthSpec.minPeriod, depthSpec.maxPeriod);
        let spriteIdx;
        if (isJade) {
          spriteIdx = isNear ? NIGHT_SPRITE.FIREFLY_JADE_NEAR : NIGHT_SPRITE.FIREFLY_JADE_FAR;
        } else {
          spriteIdx = isNear ? NIGHT_SPRITE.FIREFLY_GOLD_NEAR : NIGHT_SPRITE.FIREFLY_GOLD_FAR;
        }

        list.push({
          layer: 'firefly',
          flankSide,
          x,
          y,
          radius,
          drawSize: radius * depthSpec.spriteScale,
          spriteIdx,
          speed: randRange(depthSpec.minSpeed, depthSpec.maxSpeed),
          minAlpha: depthSpec.minAlpha,
          maxAlpha: isNear
            ? randRange(0.66, depthSpec.maxAlpha)
            : randRange(0.48, depthSpec.maxAlpha),
          omega: (Math.PI * 2) / period,
          phaseOffset: Math.random() * Math.PI * 2,
          heading,
          turnFreqA: randRange(0.16, 0.30),
          turnFreqB: randRange(0.07, 0.15),
          turnPhaseA: Math.random() * Math.PI * 2,
          turnPhaseB: Math.random() * Math.PI * 2
        });
      }

      this.particles = list;
      this.meteor = null;
      this.flurry = null;
      this.nextMeteorIn = randRange(3.2, 6.2);
    }

    spawnNightMeteor(w, h) {
      const mSpec = PARTICLE_SPECS.night.meteor;
      const flank = this.computeFlank(w);
      const isRight = Math.random() < 0.56;
      const deg = randRange(mSpec.minDeg, mSpec.maxDeg);
      const rad = (deg * Math.PI) / 180;
      const dur = randRange(mSpec.minDur, mSpec.maxDur);
      const length = randRange(mSpec.minLen, mSpec.maxLen);
      const dist = Math.min(flank * 1.15, randRange(130, 210));
      let startX;
      let angle;
      if (isRight) {
        // 右侧裸露星夜外翼：自右上向左下轻划，绝不越过中央 .header
        startX = randRange(Math.max(w - flank + 26, w - flank * 0.42), w - 16);
        angle = Math.PI - rad;
      } else {
        // 左侧裸露星夜外翼：自左上向右下或斜下轻划，保持在左翼天际
        startX = randRange(16, Math.max(24, flank * 0.48));
        angle = rad;
      }
      const startY = randRange(h * 0.03, h * 0.22);
      const speed = dist / dur;

      this.meteor = {
        x: startX,
        y: startY,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        angle,
        length,
        thickness: randRange(9, 12),
        age: 0,
        dur,
        isRight
      };
    }

    respawnFlankDrifter(p, w, h, flank, dirX, pad) {
      // 顺着风向从外侧屏幕边缘或 .app 侧翼背后无痕补入，确保粒子全程跃动于裸露外翼
      if (p.flankSide === 'left') {
        if (dirX >= 0) {
          if (Math.random() < 0.58) {
            p.x = randRange(-pad * 0.3, flank * 0.85);
            p.y = -pad * 0.5;
          } else {
            p.x = -pad * 0.5;
            p.y = randRange(0, h * 0.72);
          }
        } else {
          if (Math.random() < 0.58) {
            p.x = randRange(flank * 0.15, flank + pad * 0.4);
            p.y = -pad * 0.5;
          } else {
            p.x = flank + pad * 0.45;
            p.y = randRange(0, h * 0.72);
          }
        }
      } else {
        if (dirX >= 0) {
          if (Math.random() < 0.58) {
            p.x = randRange(w - flank - pad * 0.4, w - flank * 0.15);
            p.y = -pad * 0.5;
          } else {
            p.x = w - flank - pad * 0.45;
            p.y = randRange(0, h * 0.72);
          }
        } else {
          if (Math.random() < 0.58) {
            p.x = randRange(w - flank * 0.85, w + pad * 0.3);
            p.y = -pad * 0.5;
          } else {
            p.x = w + pad * 0.5;
            p.y = randRange(0, h * 0.72);
          }
        }
      }
    }

    respawnNightFirefly(p, w, h, pad) {
      if (p.flankSide === 'left') {
        p.x = -pad * 0.45;
        p.y = randRange(h * 0.08, h * 0.88);
        p.heading = randRange(-0.52, 0.52);
      } else {
        p.x = w + pad * 0.45;
        p.y = randRange(h * 0.08, h * 0.86);
        p.heading = Math.PI + randRange(-0.52, 0.52);
      }
    }

    buildParticlesForPhase(phase) {
      if (phase === 'night') {
        this.buildNightParticles();
        return;
      }
      this.buildDayPhaseParticles(phase);
    }

    setPhase(phase) {
      const next = VALID_PHASES.has(phase) ? phase : 'noon';
      if (this.phase === next && this.sprites && this.particles.length) return;
      this.phase = next;
      this.sprites = getSpritesForPhase(next);
      this.buildParticlesForPhase(next);
    }

    canRun() {
      if (!isDesktopActive || isDestroyed) return false;
      if (document.hidden) return false;
      if (prefersReducedMotion()) return false;
      if (pref.motion === 'static') return false;
      if (isYielded()) return false;
      const root = getRoot();
      if (root && root.classList && root.classList.contains('motion-scrolling')) return false;
      if (!matchesDesktopGate()) return false;
      return !!(this.canvas && this.ctx);
    }

    clearFxCanvas() {
      this.fxSparkles.length = 0;
      this.fxRipples.length = 0;
      this.fxDirty = false;
      this.lastSparkleX = -9999;
      this.lastSparkleY = -9999;
      if (this.fxCtx) {
        this.fxCtx.clearRect(0, 0, this.width || window.innerWidth || 0, this.height || window.innerHeight || 0);
      }
    }

    clearCanvas() {
      if (this.ctx) {
        this.ctx.clearRect(0, 0, this.width || window.innerWidth || 0, this.height || window.innerHeight || 0);
      }
      this.clearFxCanvas();
    }

    pause() {
      if (this.animId !== null) {
        cancelAnimationFrame(this.animId);
        this.animId = null;
      }
      this.lastTs = 0;
      this.clearFxCanvas();
    }

    stopAndClear(hide) {
      this.pause();
      this.meteor = null;
      this.flurry = null;
      this.clearCanvas();
      const disp = hide ? 'none' : '';
      if (this.canvas) this.canvas.style.display = disp;
      if (this.fxCanvas) this.fxCanvas.style.display = disp;
    }

    sync(phase) {
      if (phase) {
        this.setPhase(phase);
      }
      const hiddenOrOff = isYielded() || computeEffectiveMotion() === 'static' || !isDesktopActive;
      if (hiddenOrOff) {
        this.stopAndClear(true);
        return;
      }
      if (this.canvas) this.canvas.style.display = '';
      if (this.fxCanvas) this.fxCanvas.style.display = '';
      if (!this.canRun()) {
        this.pause();
        return;
      }
      if (this.animId === null && typeof requestAnimationFrame === 'function') {
        this.lastTs = 0;
        this.animId = requestAnimationFrame(this._boundTick);
      }
    }

    computeColumnAlphaFactor(x, y, w, h, phase, centerCapOverride) {
      const isNight = (phase || this.phase) === 'night';
      const flank = this.computeFlank(w);
      const leftEdge = flank;
      const rightEdge = w - flank;
      const topEdge = isNight ? Math.min(28, h * 0.035) : Math.min(36, h * 0.045);
      if (x < leftEdge || x > rightEdge || y < topEdge) {
        return 1;
      }
      // 中心歌单阅读列平滑衰减：林夜 0.04×，日间/暮金 0.35×（配合 z-index: 0 严格位于 .app 背后）
      const centerCap = typeof centerCapOverride === 'number'
        ? centerCapOverride
        : (isNight ? 0.04 : 0.35);
      const band = 32;
      const dLeft = Math.min(1, (x - leftEdge) / band);
      const dRight = Math.min(1, (rightEdge - x) / band);
      const dTop = Math.min(1, (y - topEdge) / band);
      const depth = Math.min(dLeft, dRight, dTop);
      return 1 - depth * (1 - centerCap);
    }

    computeStarAlphaFactor(x, y, w, h) {
      const flank = this.computeFlank(w);
      if (x < flank) {
        if (y <= h * 0.76) return 1;
        if (y >= h * 0.88) return 0;
        return 1 - (y - h * 0.76) / (h * 0.12);
      }
      if (x > w - flank) {
        if (y <= h * 0.66) return 1;
        if (y >= h * 0.78) return 0;
        return 1 - (y - h * 0.66) / (h * 0.12);
      }
      const topStrip = Math.min(28, h * 0.035);
      if (y <= topStrip) return 0.85;
      if (y < topStrip + 12) return 0.85 * (1 - (y - topStrip) / 12);
      return 0;
    }

    renderFxFrame(dt, w, h) {
      const fxCtx = this.fxCtx;
      const sprites = this.sprites;
      if (!fxCtx) return;

      const fxIdx = this.getFxSpriteIndices();
      fxCtx.globalAlpha = 1;

      // 1. 柔和露滴水纹（主环 3.5→21px + 延迟 65ms 内回波 2→13px，双层羽化光学描边 + 中心柔雾露晕，430ms 钟形衰减）
      let rippleWrite = 0;
      for (let i = 0; i < this.fxRipples.length; i++) {
        const r = this.fxRipples[i];
        r.age += dt;
        const t = r.age / r.life;
        if (t >= 1) continue;
        this.fxRipples[rippleWrite++] = r;

        // 1a. 中心柔和露晕微光（复用预烘焙柔雾径向精灵，前 260ms 8px→15px 柔散，0 逐帧渐变）
        if (sprites && sprites.length && r.age < r.bloomLife) {
          const tb = r.age / r.bloomLife;
          const bloomEase = 1 - Math.pow(1 - tb, 2.4);
          const bloomSize = 8 + (15 - 8) * bloomEase;
          const bloomEnv = Math.min(1, (smoothstep01(tb / 0.20) * Math.pow(1 - tb, 2.2)) / 0.628);
          const bloomAlpha = (typeof r.bloomAlpha === 'number' ? r.bloomAlpha : 0.20) * bloomEnv;
          const bloomSprite = sprites[fxIdx.dotB] || sprites[fxIdx.dotA];
          if (bloomSprite && bloomAlpha > 0.005) {
            fxCtx.globalAlpha = bloomAlpha;
            fxCtx.drawImage(bloomSprite, r.x - bloomSize * 0.5, r.y - bloomSize * 0.5, bloomSize, bloomSize);
            fxCtx.globalAlpha = 1;
          }
        }

        // 1b. 主环：3.5→21px 柔化双通透描边（2.4px 0.18× 柔晕外缘 + 0.85px 纤丝内核）
        const ease = 1 - Math.pow(1 - t, 3);
        const outerRad = 3.5 + (21 - 3.5) * ease;
        const baseOuterA = typeof r.outerAlpha === 'number' ? r.outerAlpha : 0.40;
        const outerEnv = Math.min(1, (smoothstep01(t / 0.12) * Math.pow(1 - t, 3)) / 0.692);
        const outerAlpha = baseOuterA * outerEnv;
        if (outerAlpha > 0.006 && typeof fxCtx.arc === 'function') {
          fxCtx.beginPath();
          fxCtx.arc(r.x, r.y, outerRad, 0, Math.PI * 2);
          const haloAlpha = outerAlpha * 0.18;
          if (haloAlpha > 0.004) {
            fxCtx.strokeStyle = `${r.outerColor}${haloAlpha.toFixed(3)})`;
            fxCtx.lineWidth = 2.4;
            fxCtx.stroke();
          }
          fxCtx.strokeStyle = `${r.outerColor}${outerAlpha.toFixed(3)})`;
          fxCtx.lineWidth = 0.85;
          fxCtx.stroke();
        }

        // 1c. 次级内回波：延迟 65ms，2→13px 极细羽化轻纹（2.4px 柔晕 + 0.6px 纤丝）
        if (r.age > r.innerDelay && typeof fxCtx.arc === 'function') {
          const ti = (r.age - r.innerDelay) / (r.life - r.innerDelay);
          const easeI = 1 - Math.pow(1 - ti, 3);
          const innerRad = 2 + (13 - 2) * easeI;
          const baseInnerA = typeof r.innerAlpha === 'number' ? r.innerAlpha : 0.30;
          const innerEnv = Math.min(1, (smoothstep01(ti / 0.12) * Math.pow(1 - ti, 3)) / 0.692);
          const innerAlpha = baseInnerA * innerEnv;
          if (innerAlpha > 0.006) {
            fxCtx.beginPath();
            fxCtx.arc(r.x, r.y, innerRad, 0, Math.PI * 2);
            const innerHaloAlpha = innerAlpha * 0.18;
            if (innerHaloAlpha > 0.004) {
              fxCtx.strokeStyle = `${r.innerColor}${innerHaloAlpha.toFixed(3)})`;
              fxCtx.lineWidth = 2.4;
              fxCtx.stroke();
            }
            fxCtx.strokeStyle = `${r.innerColor}${innerAlpha.toFixed(3)})`;
            fxCtx.lineWidth = 0.6;
            fxCtx.stroke();
          }
        }
      }
      this.fxRipples.length = rippleWrite;

      // 2. 光标轻尘与点击微露（预烘焙羽化精灵 + 丝滑渐入缓释，零逐帧渐变、零数组分配压缩）
      if (sprites && sprites.length) {
        let sparkleWrite = 0;
        for (let i = 0; i < this.fxSparkles.length; i++) {
          const s = this.fxSparkles[i];
          s.age += dt;
          const t = s.age / s.life;
          if (t >= 1) continue;
          const dampFactor = Math.exp(-s.damp * dt);
          s.vx *= dampFactor;
          s.vy *= dampFactor;
          s.x += (s.vx + s.driftX) * dt;
          s.y += (s.vy + s.driftY) * dt;
          if (s.x < -20 || s.x > w + 20 || s.y < -20 || s.y > h + 20) continue;
          this.fxSparkles[sparkleWrite++] = s;
          const env = s.isTrail
            ? Math.min(1, (smoothstep01(t / 0.10) * Math.pow(1 - t, 1.6)) / 0.847)
            : Math.min(1, (smoothstep01(t / 0.18) * Math.pow(1 - t, 1.9)) / 0.697);
          const alpha = s.maxAlpha * env;
          if (alpha > 0.006) {
            const sprite = sprites[fxIdx[s.fxKind]] || sprites[fxIdx.dotA];
            if (sprite) {
              const size = s.drawSize * (0.85 + 0.15 * Math.sin(t * Math.PI));
              fxCtx.globalAlpha = alpha;
              fxCtx.drawImage(sprite, s.x - size * 0.5, s.y - size * 0.5, size, size);
            }
          }
        }
        this.fxSparkles.length = sparkleWrite;
        fxCtx.globalAlpha = 1;
      }
    }

    tick(ts) {
      this.animId = null;
      if (!this.canRun()) {
        if (isYielded() || computeEffectiveMotion() === 'static') {
          this.stopAndClear(true);
        } else {
          this.clearFxCanvas();
        }
        return;
      }

      const rawDt = this.lastTs > 0 ? (ts - this.lastTs) / 1000 : 0.016;
      this.lastTs = ts;
      const dt = Math.min(0.033, Math.max(0, rawDt));
      this.elapsed += dt;

      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const spec = PARTICLE_SPECS[this.phase] || PARTICLE_SPECS.noon;
      const sprites = this.sprites;
      const flank = this.computeFlank(w);
      const pad = 34;

      const pointerFresh = this.pointerActive && (nowMs() - this.pointerMoveTs < 2000);
      const px = this.pointerX;
      const py = this.pointerY;

      ctx.clearRect(0, 0, w, h);

      if (sprites && sprites.length) {
        if (this.phase === 'night') {
          const leftBound = Math.max(20, flank - 6);
          const rightBound = Math.min(w - 20, w - flank + 6);
          const topStripMaxY = Math.min(26, Math.max(10, h * 0.03));
          const perpX = -spec.dirY;
          const perpY = spec.dirX;

          // 周期性柔和流星（每 6.5–11.5s 在裸露上左或上右外翼轻划，单次预烘焙 drawImage）
          if (this.meteor) {
            const m = this.meteor;
            m.age += dt;
            const prog = m.age / m.dur;
            if (prog >= 1) {
              this.meteor = null;
              this.nextMeteorIn = randRange(spec.meteor.minCooldown, spec.meteor.maxCooldown);
            } else {
              m.x += m.vx * dt;
              m.y += m.vy * dt;
              const fadeIn = prog < 0.16 ? (prog / 0.16) : 1;
              const fadeOut = Math.pow(1 - prog, 1.8);
              const mAlpha = 0.86 * fadeIn * fadeOut;
              const meteorSprite = sprites[NIGHT_SPRITE.METEOR];
              if (meteorSprite && mAlpha > 0.01) {
                ctx.save();
                ctx.translate(m.x, m.y);
                ctx.rotate(m.angle);
                ctx.globalAlpha = mAlpha;
                ctx.drawImage(meteorSprite, -m.length + 6, -m.thickness * 0.5, m.length, m.thickness);
                ctx.restore();
              }
            }
          } else {
            this.nextMeteorIn -= dt;
            if (this.nextMeteorIn <= 0) {
              this.spawnNightMeteor(w, h);
            }
          }

          for (let i = 0; i < this.particles.length; i++) {
            const p = this.particles[i];
            const sprite = sprites[p.spriteIdx];
            if (!sprite) continue;

            if (p.layer === 'star') {
              if (p.starBand === 'top') {
                p.x -= p.speed * dt;
                if (p.x < -pad) p.x = w + pad * 0.4;
                p.y = Math.max(4, Math.min(topStripMaxY, p.baseY + Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp));
              } else {
                p.y -= p.speed * dt;
                if (p.y < -pad) {
                  p.y = p.starBand === 'left' ? h * 0.88 : h * 0.78;
                }
                const swayX = p.baseX + Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
                p.x = p.starBand === 'left'
                  ? Math.max(6, Math.min(leftBound, swayX))
                  : Math.max(rightBound, Math.min(w - 6, swayX));
              }
              const wave = 0.5 + 0.5 * Math.sin(this.elapsed * p.omega + p.phaseOffset);
              const shaped = 0.35 * wave + 0.65 * wave * wave;
              const baseAlpha = p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped;
              const alpha = baseAlpha * this.computeStarAlphaFactor(p.x, p.y, w, h);
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, p.x - size * 0.5, p.y - size * 0.5, size, size);
              }
            } else if (p.layer === 'needle') {
              const sway = Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              p.x += (spec.dirX * p.speed + perpX * sway) * dt;
              p.y += (spec.dirY * p.speed + perpY * sway) * dt;
              p.angle += p.spin * dt;
              const outLeft = p.flankSide === 'left' && (p.x < -pad || p.x > flank + pad || p.y > h + pad);
              const outRight = p.flankSide === 'right' && (p.x < w - flank - pad || p.x > w + pad || p.y > h + pad);
              if (outLeft || outRight) {
                this.respawnFlankDrifter(p, w, h, flank, spec.dirX, pad);
              }
              const alpha = p.alpha * this.computeColumnAlphaFactor(p.x, p.y, w, h, 'night');
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.angle);
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
                ctx.restore();
              }
            } else {
              // 萤火虫：双正弦漫游 + 外翼回引 + 外翼光标柔和避让
              const turn =
                Math.sin(this.elapsed * p.turnFreqA + p.turnPhaseA) * 0.44 +
                Math.cos(this.elapsed * p.turnFreqB + p.turnPhaseB) * 0.30;
              p.heading += turn * dt;

              let speedBoost = 1;
              if (pointerFresh) {
                const dx = p.x - px;
                const dy = p.y - py;
                const d2 = dx * dx + dy * dy;
                if (d2 > 16 && d2 < 13225) {
                  const d = Math.sqrt(d2);
                  const prox = 1 - d / 115;
                  const awayAngle = Math.atan2(dy, dx);
                  const diff = Math.atan2(Math.sin(awayAngle - p.heading), Math.cos(awayAngle - p.heading));
                  p.heading += diff * Math.min(1, dt * 2.8 * prox);
                  speedBoost = 1 + 0.55 * prox;
                }
              }

              let steerTarget = null;
              if (p.flankSide === 'left' && p.x > Math.max(16, flank - 14)) {
                steerTarget = Math.PI;
              } else if (p.flankSide === 'right' && p.x < Math.min(w - 16, w - flank + 14)) {
                steerTarget = 0;
              } else if (p.y < h * 0.05) {
                steerTarget = Math.PI * 0.5;
              } else if (p.y > h * 0.90) {
                steerTarget = -Math.PI * 0.5;
              }
              if (steerTarget !== null) {
                const diff = Math.atan2(Math.sin(steerTarget - p.heading), Math.cos(steerTarget - p.heading));
                p.heading += diff * Math.min(1, dt * 1.8);
              }

              p.x += Math.cos(p.heading) * p.speed * speedBoost * dt;
              p.y += Math.sin(p.heading) * p.speed * speedBoost * dt;
              if (p.x < -pad || p.x > w + pad || p.y < -pad || p.y > h + pad) {
                this.respawnNightFirefly(p, w, h, pad);
              }
              const wave = 0.5 + 0.5 * Math.sin(this.elapsed * p.omega + p.phaseOffset);
              const shaped = wave * wave;
              const baseAlpha = p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped;
              const alpha = baseAlpha * this.computeColumnAlphaFactor(p.x, p.y, w, h, 'night');
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, p.x - size * 0.5, p.y - size * 0.5, size, size);
              }
            }
          }
        } else {
          // 晨露 / 晴午 / 暮金：虚焦光斑 + 晶莹露珠 + 逆光蒲公英绒絮 + 3D 翻飞落叶与松针 + 四角日芒 + 单双音符 + 周期清风飞絮
          const perpX = -spec.dirY;
          const perpY = spec.dirX;
          const leftBound = Math.max(20, flank - 6);
          const rightBound = Math.min(w - 20, w - flank + 6);

          for (let i = 0; i < this.particles.length; i++) {
            const p = this.particles[i];
            const sprite = sprites[p.spriteIdx];
            if (!sprite) continue;

            if (p.layer === 'bokeh') {
              const itemPad = Math.max(pad, p.drawSize * 0.65);
              const sway = Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              p.x += (spec.dirX * p.speed + perpX * sway) * dt;
              p.y += (spec.dirY * p.speed + perpY * sway) * dt;
              const outLeft = p.flankSide === 'left' && (p.x < -itemPad || p.x > flank + itemPad || p.y > h + itemPad || p.y < -itemPad);
              const outRight = p.flankSide === 'right' && (p.x < w - flank - itemPad || p.x > w + itemPad || p.y > h + itemPad || p.y < -itemPad);
              if (outLeft || outRight) {
                this.respawnFlankDrifter(p, w, h, flank, spec.dirX, itemPad);
              }
              const wave = 0.5 + 0.5 * Math.sin(this.elapsed * p.omega + p.phaseOffset);
              const baseAlpha = p.minAlpha + (p.maxAlpha - p.minAlpha) * wave;
              const alpha = baseAlpha * this.computeColumnAlphaFactor(p.x, p.y, w, h, this.phase, 0.16);
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, p.x - size * 0.5, p.y - size * 0.5, size, size);
              }
            } else if (p.layer === 'dew') {
              const sway = Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              const buoy = Math.sin(this.elapsed * p.buoyFreq + p.buoyPhase) * 2.4;
              p.x += (spec.dirX * p.speed + perpX * sway) * dt;
              p.y += (spec.dirY * p.speed + perpY * sway - buoy) * dt;

              // 外翼光标轻拂水珠漂移
              if (pointerFresh) {
                const dx = p.x - px;
                const dy = p.y - py;
                const d2 = dx * dx + dy * dy;
                if (d2 > 16 && d2 < 14400) {
                  const d = Math.sqrt(d2);
                  const push = (1 - d / 120) * 26 * dt;
                  p.x += (dx / d) * push;
                  p.y += (dy / d) * push * 0.72;
                }
              }

              const outLeft = p.flankSide === 'left' && (p.x < -pad || p.x > flank + pad || p.y > h + pad || p.y < -pad);
              const outRight = p.flankSide === 'right' && (p.x < w - flank - pad || p.x > w + pad || p.y > h + pad || p.y < -pad);
              if (outLeft || outRight) {
                this.respawnFlankDrifter(p, w, h, flank, spec.dirX, pad);
              }
              const wave = 0.5 + 0.5 * Math.sin(this.elapsed * p.omega + p.phaseOffset);
              const shaped = 0.45 * wave + 0.55 * wave * wave;
              const baseAlpha = p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped;
              const alpha = baseAlpha * this.computeColumnAlphaFactor(p.x, p.y, w, h);
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, p.x - size * 0.5, p.y - size * 0.5, size, size);
              }
            } else if (p.layer === 'dandelion') {
              const sway = Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              const bob = Math.sin(this.elapsed * p.bobFreq + p.bobPhase) * p.bobAmp;
              p.x += (spec.dirX * p.speed + perpX * sway) * dt;
              p.y += (spec.dirY * 0.68 * p.speed + perpY * sway - bob) * dt;

              // 外翼光标微风轻拂蒲公英绒絮
              let gustTilt = 0;
              if (pointerFresh) {
                const dx = p.x - px;
                const dy = p.y - py;
                const d2 = dx * dx + dy * dy;
                if (d2 > 16 && d2 < 16900) {
                  const d = Math.sqrt(d2);
                  const prox = 1 - d / 130;
                  const push = prox * 32 * dt;
                  p.x += (dx / d) * push;
                  p.y += (dy / d) * push * 0.72 - prox * 8 * dt;
                  gustTilt = (dx >= 0 ? 1 : -1) * prox * 0.28;
                }
              }

              const outLeft = p.flankSide === 'left' && (p.x < -pad || p.x > flank + pad || p.y > h + pad || p.y < -pad);
              const outRight = p.flankSide === 'right' && (p.x < w - flank - pad || p.x > w + pad || p.y > h + pad || p.y < -pad);
              if (outLeft || outRight) {
                this.respawnFlankDrifter(p, w, h, flank, spec.dirX, pad);
              }
              const alpha = p.alpha * this.computeColumnAlphaFactor(p.x, p.y, w, h);
              if (alpha > 0.01) {
                const size = p.drawSize;
                const tilt = p.baseTilt + Math.sin(this.elapsed * p.rockFreq + p.rockPhase) * p.rockAmp + gustTilt;
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(tilt);
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
                ctx.restore();
              }
            } else if (p.layer === 'glint') {
              p.y -= p.speed * dt;
              const minY = typeof p.minY === 'number' ? p.minY : h * 0.04;
              const maxY = typeof p.maxY === 'number' ? p.maxY : h * 0.54;
              if (p.y < minY) p.y = maxY;
              const rawX = p.baseX + Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              p.x = p.flankSide === 'left'
                ? Math.max(8, Math.min(leftBound, rawX))
                : Math.max(rightBound, Math.min(w - 8, rawX));
              const wave = 0.5 + 0.5 * Math.sin(this.elapsed * p.omega + p.phaseOffset);
              const shaped = 0.35 * wave + 0.65 * wave * wave;
              const fadeBand = 24;
              let glintEdgeFade = 1;
              if (p.y - minY < fadeBand) glintEdgeFade = Math.max(0, (p.y - minY) / fadeBand);
              else if (maxY - p.y < fadeBand) glintEdgeFade = Math.max(0, (maxY - p.y) / fadeBand);
              const alpha = (p.minAlpha + (p.maxAlpha - p.minAlpha) * shaped) * glintEdgeFade;
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, p.x - size * 0.5, p.y - size * 0.5, size, size);
              }
            } else if (p.layer === 'note') {
              p.y -= p.speed * dt;
              if (p.y < h * 0.03) {
                p.y = h * 0.89;
                p.baseX = p.flankSide === 'left'
                  ? randRange(14, Math.max(24, leftBound - 8))
                  : randRange(Math.min(w - 24, rightBound + 8), w - 14);
              }
              const rawX = p.baseX + Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              p.x = p.flankSide === 'left'
                ? Math.max(8, Math.min(leftBound, rawX))
                : Math.max(rightBound, Math.min(w - 8, rawX));
              // 上下端平滑渐现渐隐，杜绝突兀回绕
              let edgeFade = 1;
              if (p.y > h * 0.76) edgeFade = Math.max(0, 1 - (p.y - h * 0.76) / (h * 0.13));
              else if (p.y < h * 0.14) edgeFade = Math.max(0, (p.y - h * 0.03) / (h * 0.11));
              const alpha = p.alpha * edgeFade;
              if (alpha > 0.01) {
                const size = p.drawSize;
                const rock = Math.sin(this.elapsed * 1.15 + p.rockPhase) * 0.18;
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(rock);
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
                ctx.restore();
              }
            } else if (p.layer === 'leaf' || p.layer === 'needle') {
              const sway = Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              p.x += (spec.dirX * p.speed + perpX * sway) * dt;
              p.y += (spec.dirY * p.speed + perpY * sway) * dt;
              p.angle += p.spin * dt;
              if (p.layer === 'leaf') p.tumble += p.tumbleSpeed * dt;

              // 外翼光标微风拂叶偏转
              if (pointerFresh) {
                const dx = p.x - px;
                const dy = p.y - py;
                const d2 = dx * dx + dy * dy;
                if (d2 > 16 && d2 < 16900) {
                  const d = Math.sqrt(d2);
                  const push = (1 - d / 130) * 38 * dt;
                  p.x += (dx / d) * push;
                  p.y += (dy / d) * push * 0.65;
                  p.angle += (dx >= 0 ? 1 : -1) * push * 0.04;
                  if (p.layer === 'leaf') p.tumble += push * 0.09;
                }
              }

              const outLeft = p.flankSide === 'left' && (p.x < -pad || p.x > flank + pad || p.y > h + pad || p.y < -pad);
              const outRight = p.flankSide === 'right' && (p.x < w - flank - pad || p.x > w + pad || p.y > h + pad || p.y < -pad);
              if (outLeft || outRight) {
                this.respawnFlankDrifter(p, w, h, flank, spec.dirX, pad);
              }
              const alpha = p.alpha * this.computeColumnAlphaFactor(p.x, p.y, w, h);
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.save();
                ctx.translate(p.x, p.y);
                ctx.rotate(p.angle);
                if (p.layer === 'leaf') {
                  const rawFlip = Math.cos(p.tumble);
                  const flipY = Math.abs(rawFlip) < 0.16 ? (rawFlip >= 0 ? 0.16 : -0.16) : rawFlip;
                  ctx.scale(1, flipY);
                }
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, -size * 0.5, -size * 0.5, size, size);
                ctx.restore();
              }
            } else {
              // 晴午花粉 / 暮金暖霞星火
              const sway = Math.sin(this.elapsed * p.swayFreq + p.swayPhase) * p.swayAmp;
              p.x += (spec.dirX * p.speed + perpX * sway) * dt;
              p.y += (spec.dirY * p.speed + perpY * sway) * dt;
              const outLeft = p.flankSide === 'left' && (p.x < -pad || p.x > flank + pad || p.y > h + pad || p.y < -pad);
              const outRight = p.flankSide === 'right' && (p.x < w - flank - pad || p.x > w + pad || p.y > h + pad || p.y < -pad);
              if (outLeft || outRight) {
                this.respawnFlankDrifter(p, w, h, flank, spec.dirX, pad);
              }
              const wave = 0.5 + 0.5 * Math.sin(this.elapsed * p.omega + p.phaseOffset);
              const baseAlpha = p.minAlpha + (p.maxAlpha - p.minAlpha) * wave;
              const alpha = baseAlpha * this.computeColumnAlphaFactor(p.x, p.y, w, h);
              if (alpha > 0.01) {
                const size = p.drawSize;
                ctx.globalAlpha = alpha;
                ctx.drawImage(sprite, p.x - size * 0.5, p.y - size * 0.5, size, size);
              }
            }
          }

          // 周期性昼间清风飞絮事件（晨风露芒 / 晴风松叶 / 暮风金絮）
          this.renderDaylightFlurry(ctx, dt, w, h, spec, sprites);
        }
        ctx.globalAlpha = 1;
      }

      // 顶层微交互画布 (#xslLightingFxCanvas) 闲置零开销绘制
      if (this.fxCtx && this.fxDirty) {
        this.fxCtx.clearRect(0, 0, w, h);
        if (this.fxSparkles.length > 0 || this.fxRipples.length > 0) {
          this.renderFxFrame(dt, w, h);
        }
        if (this.fxSparkles.length === 0 && this.fxRipples.length === 0) {
          this.fxDirty = false;
        }
      }

      // 复用粒子主控单 RAF 刷新玻璃壳体 1px 棱线指针坐标（悬停玻璃壳体期间仍严格维持单 RAF）
      if (typeof pointerTracker !== 'undefined' && pointerTracker) {
        pointerTracker.flushPending();
      }

      if (this.canRun() && typeof requestAnimationFrame === 'function') {
        this.animId = requestAnimationFrame(this._boundTick);
      }
    }

    destroy() {
      this.pause();
      if (this.eventsBound) {
        this.eventsBound = false;
        window.removeEventListener('resize', this._boundResize);
        document.removeEventListener('pointermove', this._boundPointerMove);
        document.removeEventListener('pointerdown', this._boundPointerDown);
        document.removeEventListener('pointerleave', this._boundPointerLeave);
        window.removeEventListener('blur', this._boundPointerLeave);
      }
      this.meteor = null;
      this.flurry = null;
      this.pointerActive = false;
      this.clearCanvas();
      if (this.canvas && this.canvas.parentNode) {
        this.canvas.parentNode.removeChild(this.canvas);
      }
      if (this.fxCanvas && this.fxCanvas.parentNode) {
        this.fxCanvas.parentNode.removeChild(this.fxCanvas);
      }
      this.canvas = null;
      this.ctx = null;
      this.fxCanvas = null;
      this.fxCtx = null;
      this.contentWidth = 1140;
      this.particles = [];
      this.phase = null;
    }
  }

  const particleEngine = new LightingParticleEngine();

  // ===== 5. 克制指针高光边缘跟踪（仅主玻璃壳体，默认复用粒子主循环单 RAF + 250ms 矩形 TTL 校准） =====
  const POINTER_RECT_TTL_MS = 250;

  class PointerRimTracker {
    constructor() {
      this.bound = false;
      this.activeShell = null;
      this.cachedRect = null;
      this.cachedRectTs = 0;
      this.pendingShell = null;
      this.pendingX = 0;
      this.pendingY = 0;
      this.dirty = false;
      this.rafId = null;

      this._onPointerMove = this.onPointerMove.bind(this);
      this._onPointerLeave = () => this.clearActive(false);
      this._onBlur = () => this.clearActive(false);
      this._onResize = this.invalidateRect.bind(this);
      this._onFlush = this.flush.bind(this);
    }

    canTrack() {
      if (!isDesktopActive || isDestroyed) return false;
      if (document.hidden) return false;
      if (isYielded()) return false;
      if (computeEffectiveMotion() !== 'dynamic') return false;
      const root = getRoot();
      if (root && root.classList && root.classList.contains('motion-scrolling')) return false;
      return true;
    }

    start() {
      if (this.bound) return;
      this.bound = true;
      document.addEventListener('pointermove', this._onPointerMove, { passive: true });
      document.addEventListener('pointerleave', this._onPointerLeave, { passive: true });
      window.addEventListener('blur', this._onBlur, { passive: true });
      window.addEventListener('resize', this._onResize, { passive: true });
    }

    invalidateRect() {
      this.cachedRect = null;
      this.cachedRectTs = 0;
    }

    clearShellAttrs(el, removeCoords) {
      if (!el) return;
      try {
        el.removeAttribute('data-ptr-active');
        if (removeCoords && el.style && typeof el.style.removeProperty === 'function') {
          el.style.removeProperty('--ptr-x');
          el.style.removeProperty('--ptr-y');
        }
      } catch (e) {}
    }

    clearActive(removeCoords) {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.activeShell) {
        this.clearShellAttrs(this.activeShell, !!removeCoords);
      }
      this.activeShell = null;
      this.pendingShell = null;
      this.cachedRect = null;
      this.cachedRectTs = 0;
      this.dirty = false;
    }

    onPointerMove(e) {
      if (!e || e.pointerType === 'touch') return;
      if (!this.canTrack()) {
        if (this.activeShell || this.rafId !== null || this.dirty) this.clearActive(false);
        return;
      }

      const target = e.target;
      const shell = target && typeof target.closest === 'function'
        ? target.closest(GLASS_SHELL_SELECTOR)
        : null;

      if (!shell && !this.activeShell) return;

      this.pendingShell = shell;
      this.pendingX = e.clientX;
      this.pendingY = e.clientY;
      this.dirty = true;

      // 主粒子引擎 RAF 正在运行时合并到同一帧，仅在主循环休眠时退化为一次性 RAF
      if (particleEngine && particleEngine.animId !== null) {
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        return;
      }

      if (this.rafId === null && typeof requestAnimationFrame === 'function') {
        this.rafId = requestAnimationFrame(this._onFlush);
      }
    }

    flushPending() {
      if (!this.dirty) return;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      this.flush();
    }

    flush() {
      this.rafId = null;
      this.dirty = false;
      if (!this.canTrack()) {
        this.clearActive(false);
        return;
      }

      const nextShell = this.pendingShell;
      if (this.activeShell && this.activeShell !== nextShell) {
        this.clearShellAttrs(this.activeShell, false);
        this.activeShell = null;
        this.cachedRect = null;
        this.cachedRectTs = 0;
      }

      if (!nextShell || !nextShell.isConnected) {
        this.activeShell = null;
        this.cachedRect = null;
        this.cachedRectTs = 0;
        return;
      }

      const now = nowMs();
      const rectExpired = !this.cachedRect || (now - this.cachedRectTs >= POINTER_RECT_TTL_MS) || this.cachedRect.width <= 0;
      if (this.activeShell !== nextShell || rectExpired) {
        this.activeShell = nextShell;
        this.cachedRect = typeof nextShell.getBoundingClientRect === 'function'
          ? nextShell.getBoundingClientRect()
          : null;
        this.cachedRectTs = now;
      }

      if (!this.cachedRect || this.cachedRect.width <= 0 || this.cachedRect.height <= 0) {
        return;
      }

      const relX = Math.round((this.pendingX - this.cachedRect.left) * 10) / 10;
      const relY = Math.round((this.pendingY - this.cachedRect.top) * 10) / 10;

      nextShell.style.setProperty('--ptr-x', `${relX}px`);
      nextShell.style.setProperty('--ptr-y', `${relY}px`);
      nextShell.setAttribute('data-ptr-active', 'true');
    }

    destroy() {
      this.clearActive(true);
      if (!this.bound) return;
      this.bound = false;
      document.removeEventListener('pointermove', this._onPointerMove);
      document.removeEventListener('pointerleave', this._onPointerLeave);
      window.removeEventListener('blur', this._onBlur);
      window.removeEventListener('resize', this._onResize);
    }
  }

  const pointerTracker = new PointerRimTracker();

  // ===== 6. 播放状态观测（同步主站 .player-bar、按钮墙 .player-card 与 .cross-page-song-player 的 .is-playing 暖漫反射） =====
  function hasPauseUseIcon(btn) {
    if (!btn) return false;
    if (typeof btn.querySelector === 'function') {
      try {
        if (btn.querySelector('use[href*="pause"], use[xlink\\:href*="pause"]')) {
          return true;
        }
      } catch (e) {}
    }
    if (typeof btn.querySelectorAll === 'function') {
      try {
        const uses = btn.querySelectorAll('use');
        for (let i = 0; i < uses.length; i++) {
          const u = uses[i];
          const href = (u && typeof u.getAttribute === 'function' && (u.getAttribute('href') || u.getAttribute('xlink:href'))) || '';
          if (href.indexOf('pause') !== -1) return true;
        }
      } catch (e) {}
    }
    if ((!btn.children || btn.children.length === 0) && typeof btn.innerHTML === 'string' && btn.innerHTML) {
      if (/use[^>]+(?:xlink:)?href=["'][^"']*pause/i.test(btn.innerHTML)) {
        return true;
      }
    }
    return false;
  }

  function hasPauseTitleOrLabel(btn) {
    if (!btn) return false;
    if (btn.title === '暂停') return true;
    if (typeof btn.getAttribute === 'function') {
      if (btn.getAttribute('title') === '暂停' || btn.getAttribute('aria-label') === '暂停') {
        return true;
      }
    }
    return false;
  }

  class PlayingStateObserver {
    constructor() {
      this.observer = null;
      this.wallObserver = null;
      this.xspObserver = null;
      this.bodyClassObserver = null;
      this.audioEl = null;
      this.xspToggleEl = null;
      this.windowEventsBound = false;
      this._boundSync = this.sync.bind(this);
      this._boundSyncPrimary = this.syncPrimary.bind(this);
      this._boundSyncCrossPage = this.syncCrossPage.bind(this);
      this._boundOnWallMutation = this.onWallMutation.bind(this);
      this._boundOnBodyClassChange = this.onBodyClassChange.bind(this);
      this._boundOnAudioClaim = this.onAudioClaim.bind(this);
      this._boundOnStopAllAudio = this.onStopAllAudio.bind(this);
    }

    getPrimaryPlayerEl() {
      return document.getElementById('playerBar') ||
        (typeof document.querySelector === 'function'
          ? document.querySelector('.player-bar, .player-card')
          : null);
    }

    getCrossPagePlayerEl() {
      return typeof document.querySelector === 'function'
        ? document.querySelector('.cross-page-song-player')
        : null;
    }

    isAudioPlaying() {
      const audio = document.getElementById('audioPlayer');
      if (audio && typeof audio.paused === 'boolean') {
        if (!audio.paused && !audio.ended) return true;
      }

      const playBtn = document.getElementById('playerPlayBtn');
      if (playBtn) {
        if (
          (playBtn.classList && playBtn.classList.contains('playing')) ||
          playBtn.getAttribute('aria-pressed') === 'true'
        ) {
          return true;
        }
      }

      // 兼容主站实际播放/暂停按钮 #playerToggleBtn（app.js 切换 #icon-pause 与 title="暂停"）
      const toggleBtn = document.getElementById('playerToggleBtn');
      if (toggleBtn) {
        if (toggleBtn.classList && toggleBtn.classList.contains('playing')) return true;
        if (hasPauseTitleOrLabel(toggleBtn) || hasPauseUseIcon(toggleBtn)) {
          return true;
        }
      }

      // 兼容按钮墙顶部播放条 #pbPlayBtn（buttons.js 切换 #icon-pause）
      const pbPlayBtn = document.getElementById('pbPlayBtn');
      if (pbPlayBtn) {
        if (
          (pbPlayBtn.classList && pbPlayBtn.classList.contains('playing')) ||
          pbPlayBtn.getAttribute('aria-pressed') === 'true' ||
          hasPauseTitleOrLabel(pbPlayBtn) ||
          hasPauseUseIcon(pbPlayBtn)
        ) {
          return true;
        }
      }

      // 兼容按钮墙重叠模式多音频（#audioPlayer 保持暂停，仅激活的 .sound-btn 带有 .playing）
      if (typeof document.querySelector === 'function' && document.querySelector('.sound-btn.playing')) {
        return true;
      }

      return false;
    }

    isCrossPagePlaying(xspPlayer) {
      const player = xspPlayer || this.getCrossPagePlayerEl();
      if (!player) return false;
      const toggle = typeof player.querySelector === 'function'
        ? player.querySelector('.xsp-toggle')
        : null;
      if (!toggle) return false;
      if (toggle.classList && toggle.classList.contains('playing')) return true;
      if (typeof toggle.getAttribute === 'function' && toggle.getAttribute('aria-pressed') === 'true') {
        return true;
      }
      return hasPauseTitleOrLabel(toggle);
    }

    syncPrimary() {
      const playerBar = this.getPrimaryPlayerEl();
      if (!playerBar || !playerBar.classList) return;
      const shouldGlow = isDesktopActive && !isYielded() && this.isAudioPlaying();
      playerBar.classList.toggle('is-playing', shouldGlow);
    }

    syncCrossPage() {
      const xspPlayer = this.getCrossPagePlayerEl();
      if (!xspPlayer || !xspPlayer.classList) return;
      const shouldGlow = isDesktopActive && !isYielded() && this.isCrossPagePlaying(xspPlayer);
      xspPlayer.classList.toggle('is-playing', shouldGlow);
    }

    sync() {
      this.ensureCrossPageObserver();
      this.syncPrimary();
      this.syncCrossPage();
    }

    ensureCrossPageObserver() {
      const xspPlayer = this.getCrossPagePlayerEl();
      const xspToggle = xspPlayer && typeof xspPlayer.querySelector === 'function'
        ? xspPlayer.querySelector('.xsp-toggle')
        : null;

      if (this.xspToggleEl === xspToggle && (this.xspObserver || !xspToggle)) {
        return;
      }

      if (this.xspObserver) {
        try { this.xspObserver.disconnect(); } catch (e) {}
        this.xspObserver = null;
      }
      this.xspToggleEl = null;

      if (!xspToggle || typeof MutationObserver !== 'function') return;

      this.xspToggleEl = xspToggle;
      this.xspObserver = new MutationObserver(this._boundSyncCrossPage);
      this.xspObserver.observe(xspToggle, {
        attributes: true,
        attributeFilter: ['title', 'aria-label', 'class', 'aria-pressed']
      });
    }

    onWallMutation(mutations) {
      if (!Array.isArray(mutations) || mutations.length === 0) {
        this.syncPrimary();
        return;
      }
      let shouldSync = false;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (!m || m.type === 'childList') {
          shouldSync = true;
          break;
        }
        if (m.type === 'attributes') {
          const target = m.target;
          if (!target || !target.classList) {
            shouldSync = true;
            break;
          }
          if (!target.classList.contains('sound-btn')) continue;
          if (typeof m.oldValue !== 'string') {
            shouldSync = true;
            break;
          }
          const hadPlaying = /(?:^|\s)playing(?:\s|$)/.test(m.oldValue);
          const hasPlaying = target.classList.contains('playing');
          if (hadPlaying !== hasPlaying) {
            shouldSync = true;
            break;
          }
        }
      }
      if (shouldSync) {
        this.syncPrimary();
      }
    }

    onBodyClassChange() {
      const hasClass = !!(document.body && document.body.classList && document.body.classList.contains('has-cross-page-song-player'));
      if (!hasClass && !this.xspObserver) return;
      this.ensureCrossPageObserver();
      this.syncCrossPage();
    }

    onAudioClaim(e) {
      this.ensureCrossPageObserver();
      const source = e && e.detail ? e.detail.source : '';
      if (source && source !== 'cross-page-player') {
        const xsp = this.getCrossPagePlayerEl();
        if (xsp && xsp.classList) xsp.classList.remove('is-playing');
        this.syncPrimary();
        return;
      }
      this.sync();
    }

    onStopAllAudio(e) {
      this.ensureCrossPageObserver();
      const source = e && e.detail ? e.detail.source : '';
      if (source !== 'cross-page-player') {
        const xsp = this.getCrossPagePlayerEl();
        if (xsp && xsp.classList) xsp.classList.remove('is-playing');
      }
      this.syncPrimary();
    }

    start() {
      this.stop();

      const audio = document.getElementById('audioPlayer');
      if (audio && typeof audio.addEventListener === 'function') {
        this.audioEl = audio;
        audio.addEventListener('play', this._boundSyncPrimary);
        audio.addEventListener('pause', this._boundSyncPrimary);
        audio.addEventListener('ended', this._boundSyncPrimary);
      }

      if (typeof window.addEventListener === 'function') {
        this.windowEventsBound = true;
        window.addEventListener('xsl:audio-claim', this._boundOnAudioClaim);
        window.addEventListener('xsl:stop-all-audio', this._boundOnStopAllAudio);
      }

      if (typeof MutationObserver === 'function') {
        const playBtn = document.getElementById('playerPlayBtn');
        const toggleBtn = document.getElementById('playerToggleBtn');
        const pbPlayBtn = document.getElementById('pbPlayBtn');
        if (playBtn || toggleBtn || pbPlayBtn) {
          this.observer = new MutationObserver(this._boundSyncPrimary);
          if (playBtn) {
            this.observer.observe(playBtn, {
              attributes: true,
              attributeFilter: ['class', 'title', 'aria-pressed', 'aria-label']
            });
          }
          if (toggleBtn) {
            this.observer.observe(toggleBtn, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['class', 'title', 'aria-pressed', 'aria-label', 'href']
            });
          }
          if (pbPlayBtn) {
            this.observer.observe(pbPlayBtn, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ['class', 'title', 'aria-pressed', 'aria-label', 'href']
            });
          }
        }

        // 按钮墙叠加播放监测：仅订阅 #wall 内部 .sound-btn 的 playing 类变更，悬停倾斜不触发同步
        const wall = document.getElementById('wall') ||
          (typeof document.querySelector === 'function' ? document.querySelector('.wall') : null);
        if (wall) {
          this.wallObserver = new MutationObserver(this._boundOnWallMutation);
          this.wallObserver.observe(wall, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['class'],
            attributeOldValue: true
          });
        } else if (typeof document.querySelectorAll === 'function') {
          const looseBtns = document.querySelectorAll('.sound-btn');
          if (looseBtns && looseBtns.length > 0) {
            this.wallObserver = new MutationObserver(this._boundOnWallMutation);
            const limit = Math.min(looseBtns.length, 32);
            for (let i = 0; i < limit; i++) {
              this.wallObserver.observe(looseBtns[i], {
                attributes: true,
                attributeFilter: ['class'],
                attributeOldValue: true
              });
            }
          }
        }

        // 监听 body.class（has-cross-page-song-player），支持 cross-page-player.js 晚于 lighting.js 挂载
        if (document.body) {
          this.bodyClassObserver = new MutationObserver(this._boundOnBodyClassChange);
          this.bodyClassObserver.observe(document.body, {
            attributes: true,
            attributeFilter: ['class']
          });
        }
      }

      this.ensureCrossPageObserver();
      this.sync();
    }

    stop() {
      if (this.observer) {
        try { this.observer.disconnect(); } catch (e) {}
        this.observer = null;
      }
      if (this.wallObserver) {
        try { this.wallObserver.disconnect(); } catch (e) {}
        this.wallObserver = null;
      }
      if (this.xspObserver) {
        try { this.xspObserver.disconnect(); } catch (e) {}
        this.xspObserver = null;
      }
      if (this.bodyClassObserver) {
        try { this.bodyClassObserver.disconnect(); } catch (e) {}
        this.bodyClassObserver = null;
      }
      this.xspToggleEl = null;
      if (this.windowEventsBound) {
        this.windowEventsBound = false;
        try {
          window.removeEventListener('xsl:audio-claim', this._boundOnAudioClaim);
          window.removeEventListener('xsl:stop-all-audio', this._boundOnStopAllAudio);
        } catch (e) {}
      }
      if (this.audioEl) {
        try {
          this.audioEl.removeEventListener('play', this._boundSyncPrimary);
          this.audioEl.removeEventListener('pause', this._boundSyncPrimary);
          this.audioEl.removeEventListener('ended', this._boundSyncPrimary);
        } catch (e) {}
        this.audioEl = null;
      }
      const playerBar = this.getPrimaryPlayerEl();
      if (playerBar && playerBar.classList) {
        playerBar.classList.remove('is-playing');
      }
      const xspPlayer = this.getCrossPagePlayerEl();
      if (xspPlayer && xspPlayer.classList) {
        xspPlayer.classList.remove('is-playing');
      }
    }
  }

  const playingObserver = new PlayingStateObserver();

  // ===== 7. 边界定时器管理（零轮询，单 setTimeout 精准跨段） =====
  function clearPhaseTimer() {
    if (phaseBoundaryTimer !== null) {
      clearTimeout(phaseBoundaryTimer);
      phaseBoundaryTimer = null;
    }
  }

  function schedulePhaseTimer() {
    clearPhaseTimer();
    if (!isDesktopActive || isDestroyed) return;
    if (pref.mode !== 'auto') return;

    const delay = msUntilNextPhaseBoundary(new Date());
    phaseBoundaryTimer = setTimeout(() => {
      phaseBoundaryTimer = null;
      if (!isDesktopActive || isDestroyed || pref.mode !== 'auto') return;
      applyLightingState({ useTransition: false });
      schedulePhaseTimer();
    }, delay);
  }

  // ===== 8. 状态应用、View Transitions 与事件分发 =====
  function runWithViewTransition(updateFn, useTransition) {
    const effectiveStatic = computeEffectiveMotion() === 'static';
    if (
      !useTransition ||
      effectiveStatic ||
      isViewTransitioning ||
      document.hidden ||
      typeof document.startViewTransition !== 'function'
    ) {
      updateFn();
      return;
    }

    isViewTransitioning = true;
    try {
      const vt = document.startViewTransition(() => {
        updateFn();
      });
      if (vt && vt.finished && typeof vt.finished.then === 'function') {
        const done = () => { isViewTransitioning = false; };
        vt.finished.then(done, done);
      } else {
        isViewTransitioning = false;
      }
      if (vt && vt.ready && typeof vt.ready.catch === 'function') {
        vt.ready.catch(() => {});
      }
      if (vt && vt.updateCallbackDone && typeof vt.updateCallbackDone.catch === 'function') {
        vt.updateCallbackDone.catch(() => {});
      }
    } catch (e) {
      isViewTransitioning = false;
      updateFn();
    }
  }

  function applyLightingState(options) {
    if (!isDesktopActive || isDestroyed) return getState();
    const opts = options || {};

    const commit = () => {
      const yielded = isYielded();
      const resolvedTime = computeResolvedTime();
      const effectiveMotion = computeEffectiveMotion();

      setRootDataAttr('data-lighting-v2', 'lightingV2', 'on');
      setRootDataAttr('data-lighting-mode', 'lightingMode', pref.mode);
      setRootDataAttr('data-lighting-motion', 'lightingMotion', effectiveMotion);
      setRootDataAttr('data-lighting-yield', 'lightingYield', yielded ? 'true' : 'false');

      if (yielded) {
        // 节日皮肤接管：移除 data-lighting-time，绝不修改 meta[name="color-scheme"]
        removeRootDataAttr('data-lighting-time', 'lightingTime');
        syncStageVisibility(true);
        particleEngine.stopAndClear(true);
        pointerTracker.clearActive();
        playingObserver.sync();
        renderControls();
        if (opts.dispatchWhenYielded) {
          dispatchWindowEvent('xsl-lighting-changed', {
            time: resolvedTime,
            mode: pref.mode,
            motion: effectiveMotion,
            yielded: true
          });
        }
        return;
      }

      setRootDataAttr('data-lighting-time', 'lightingTime', resolvedTime);
      // 外夜内暖灯：四时段主阅读卡片与表单控件均为亮色/暖白纸面，统一维持 color-scheme=light；节日皮肤让位时早退绝不触碰
      setMetaColorScheme('light');

      syncStageVisibility(false);
      if (effectiveMotion !== 'dynamic') {
        pointerTracker.clearActive();
      }
      particleEngine.sync(resolvedTime);
      playingObserver.sync();
      renderControls();

      const eventDetail = {
        time: resolvedTime,
        mode: pref.mode,
        motion: effectiveMotion,
        yielded: false
      };
      dispatchWindowEvent('xsl-lighting-changed', eventDetail);
      dispatchWindowEvent('xsl-ambience-changed', eventDetail);
    };

    runWithViewTransition(commit, !!opts.useTransition);
    return getState();
  }

  // ===== 9. 统一「光影与皮肤中心」弹出槽控件 (#lightingPopoverSlot) =====
  function resolvePopoverSlot(slot) {
    if (slot) return slot;
    try {
      if (window.XSLFestivalSkin && typeof window.XSLFestivalSkin.getPopoverSlot === 'function') {
        const fromSkin = window.XSLFestivalSkin.getPopoverSlot();
        if (fromSkin) return fromSkin;
      }
    } catch (e) {}
    return document.getElementById('lightingPopoverSlot');
  }

  function repositionHostPopoverIfOpen(slot) {
    try {
      const pop = (slot && typeof slot.closest === 'function' && slot.closest('.skin-popover-menu')) ||
        document.getElementById('festivalSkinPopover');
      if (
        pop &&
        pop.classList &&
        pop.classList.contains('open') &&
        window.XSLFestivalSkin &&
        typeof window.XSLFestivalSkin.repositionPopover === 'function'
      ) {
        window.XSLFestivalSkin.repositionPopover();
      }
    } catch (e) {}
  }

  function handlePhaseChoiceClick(choice) {
    const currentlyYielded = isYielded();

    if (currentlyYielded) {
      // 先持久化目标光影偏好（暂不强写 data-lighting-time），再请求节日皮肤切回常态；
      // 如此在 midautumn-skin.js 的单次 ViewTransition 回调内 xsl-skin-changed 会原子性切换至目标光影。
      if (choice === 'auto') {
        pref = { ...pref, mode: 'auto' };
      } else if (VALID_PHASES.has(choice)) {
        pref = { ...pref, mode: 'manual', time: choice };
      } else {
        return;
      }
      writeStoredPref(pref);
      schedulePhaseTimer();

      if (window.XSLFestivalSkin && typeof window.XSLFestivalSkin.setPreference === 'function') {
        window.XSLFestivalSkin.setPreference('default', { useTransition: true });
      }
      // 兜底：若宿主同步移除 data-skin 但未触发事件，立即同步；若仍等待异步 ViewTransition，则保持让位直至 xsl-skin-changed 到达
      if (!isYielded()) {
        applyLightingState({ useTransition: false });
      } else {
        renderControls();
      }
      return;
    }

    if (choice === 'auto') {
      setMode('auto', { useTransition: true });
    } else if (VALID_PHASES.has(choice)) {
      setTime(choice, { useTransition: true });
    }
  }

  function buildPopoverSlotDom(slot) {
    if (!slot || (slot.dataset && slot.dataset.lightingBuilt === '1')) return;
    if (slot.dataset) slot.dataset.lightingBuilt = '1';

    const phaseBtnsHtml = PHASE_CHOICES.map((c) => (
      `<button type="button" class="lighting-phase-btn" data-lighting-choice="${c.id}" aria-pressed="false" title="${c.title}">` +
      `<span class="lighting-phase-icon" aria-hidden="true">${c.icon}</span>` +
      `<span class="lighting-phase-label">${c.label}</span>` +
      `</button>`
    )).join('');

    slot.innerHTML =
      `<div class="lighting-section-head">` +
        `<span class="lighting-section-title">自然光影时段</span>` +
        `<span class="lighting-phase-status"></span>` +
      `</div>` +
      `<div class="lighting-yield-banner" role="note" hidden>当前由节日皮肤接管 · 点选时段切回常态光影</div>` +
      `<div class="lighting-phase-grid" role="group" aria-label="自然光影时段选择">${phaseBtnsHtml}</div>` +
      `<div class="lighting-motion-row">` +
        `<div class="lighting-motion-label">` +
          `<span id="lightingMotionSwitchLabel">自然光影微动效</span>` +
          `<span class="lighting-motion-hint"></span>` +
        `</div>` +
        `<button type="button" class="lighting-motion-toggle" role="switch" aria-labelledby="lightingMotionSwitchLabel" aria-checked="true">` +
          `<span class="lighting-motion-icon" aria-hidden="true">✨</span>` +
          `<span class="lighting-motion-state">动态</span>` +
        `</button>` +
      `</div>` +
      `<div class="lighting-slot-divider" aria-hidden="true"></div>`;

    const phaseBtns = slot.querySelectorAll('.lighting-phase-btn');
    phaseBtns.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const choice = btn.getAttribute('data-lighting-choice');
        handlePhaseChoiceClick(choice);
      });
    });

    const motionBtn = slot.querySelector('.lighting-motion-toggle');
    if (motionBtn) {
      motionBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (prefersReducedMotion()) {
          // 系统减弱动态偏好强制静默，不覆盖用户存储偏好
          renderControls(slot);
          return;
        }
        const nextMotion = pref.motion === 'static' ? 'dynamic' : 'static';
        setMotion(nextMotion);
      });
    }
  }

  function renderControls(explicitSlot) {
    const slot = resolvePopoverSlot(explicitSlot);
    if (!slot || !isDesktopActive) return null;

    slot.hidden = false;
    buildPopoverSlotDom(slot);

    const st = getState();
    const meta = PHASE_META[st.time] || PHASE_META.noon;

    // 1. 头部当前时段状态文案
    const statusEl = slot.querySelector('.lighting-phase-status');
    if (statusEl) {
      statusEl.textContent = st.yielded
        ? '节日皮肤接管中'
        : `${st.mode === 'auto' ? '自动' : '手动'} · ${meta.label}`;
    }

    // 2. 节日皮肤让位提示横幅
    const yieldBanner = slot.querySelector('.lighting-yield-banner');
    if (yieldBanner) {
      yieldBanner.hidden = !st.yielded;
    }

    // 3. 5 枚时段按钮原地更新状态（绝不重建 DOM，保留键盘焦点与 e.target）
    const activeChoice = st.yielded ? '' : (st.mode === 'auto' ? 'auto' : st.time);
    const phaseBtns = slot.querySelectorAll('.lighting-phase-btn');
    phaseBtns.forEach((btn) => {
      const choice = btn.getAttribute('data-lighting-choice');
      const isSelected = !st.yielded && choice === activeChoice;
      btn.classList.toggle('is-active', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      if (!st.yielded && st.mode === 'auto' && choice === st.time) {
        btn.setAttribute('data-auto-active', 'true');
      } else {
        btn.removeAttribute('data-auto-active');
      }
    });

    // 4. WCAG 2.2.2 动态 / 静态护眼开关
    const motionBtn = slot.querySelector('.lighting-motion-toggle');
    const motionIconEl = slot.querySelector('.lighting-motion-icon');
    const motionStateEl = slot.querySelector('.lighting-motion-state');
    const motionHintEl = slot.querySelector('.lighting-motion-hint');
    const isDynamic = st.motion === 'dynamic';

    if (motionBtn) {
      motionBtn.disabled = st.reducedMotion;
      motionBtn.setAttribute('aria-checked', isDynamic ? 'true' : 'false');
      motionBtn.setAttribute('aria-disabled', st.reducedMotion ? 'true' : 'false');
      motionBtn.classList.toggle('is-on', isDynamic);
      motionBtn.classList.toggle('is-static', !isDynamic);
      motionBtn.classList.toggle('is-system-reduced', st.reducedMotion);
      motionBtn.title = st.reducedMotion
        ? '系统已开启「减弱动态效果」，当前保持静态护眼光影'
        : (isDynamic ? '点击暂停树影与浮尘动效（静态模式）' : '点击开启树影与浮尘动态呼吸');
    }
    if (motionIconEl) {
      motionIconEl.textContent = st.reducedMotion ? '🔇' : (isDynamic ? '✨' : '⏸');
    }
    if (motionStateEl) {
      motionStateEl.textContent = st.reducedMotion ? '系统静默' : (isDynamic ? '动态' : '静态');
    }
    if (motionHintEl) {
      motionHintEl.textContent = st.reducedMotion
        ? '已跟随系统减弱动态偏好'
        : (isDynamic ? '树影呼吸 · 低频浮尘与边缘微光' : '已暂停动效 · 保留静态光影配色');
    }

    repositionHostPopoverIfOpen(slot);
    return slot;
  }

  // ===== 10. 公共状态变更 API =====
  function setMode(mode, options) {
    if (!VALID_MODES.has(mode)) return getState();
    pref = { ...pref, mode };
    writeStoredPref(pref);
    if (isDesktopActive) {
      schedulePhaseTimer();
      applyLightingState({
        useTransition: !!(options && options.useTransition),
        dispatchWhenYielded: true
      });
    }
    return getState();
  }

  function setTime(time, options) {
    if (!VALID_PHASES.has(time)) return getState();
    const keepMode = !!(options && options.keepMode);
    pref = {
      ...pref,
      mode: keepMode ? pref.mode : 'manual',
      time
    };
    writeStoredPref(pref);
    if (isDesktopActive) {
      schedulePhaseTimer();
      applyLightingState({
        useTransition: !!(options && options.useTransition),
        dispatchWhenYielded: true
      });
    }
    return getState();
  }

  function setMotion(motion) {
    if (!VALID_MOTIONS.has(motion)) return getState();
    pref = { ...pref, motion };
    writeStoredPref(pref);
    if (isDesktopActive) {
      applyLightingState({
        useTransition: false,
        dispatchWhenYielded: true
      });
    }
    return getState();
  }

  // ===== 11. 桌面端激活与移动端无痕拆解生命周期 =====
  function stripLightingAttributes() {
    removeRootDataAttr('data-lighting-v2', 'lightingV2');
    removeRootDataAttr('data-lighting-mode', 'lightingMode');
    removeRootDataAttr('data-lighting-motion', 'lightingMotion');
    removeRootDataAttr('data-lighting-yield', 'lightingYield');
    removeRootDataAttr('data-lighting-time', 'lightingTime');
  }

  function bindDesktopEvents() {
    const addCleanup = (fn) => desktopCleanups.push(fn);

    // 1. 节日皮肤切换让位握手
    const onSkinChanged = () => {
      if (!isDesktopActive) return;
      applyLightingState({ useTransition: false });
    };
    window.addEventListener('xsl-skin-changed', onSkinChanged);
    addCleanup(() => window.removeEventListener('xsl-skin-changed', onSkinChanged));

    // 2. 统一弹窗就绪挂载
    const onPopoverReady = (e) => {
      if (!isDesktopActive) return;
      const slot = e && e.detail ? e.detail.slot : null;
      renderControls(slot);
    };
    window.addEventListener('xsl-skin-popover-ready', onPopoverReady);
    addCleanup(() => window.removeEventListener('xsl-skin-popover-ready', onPopoverReady));

    // 3. 跨标签 localStorage 同步
    const onStorage = (e) => {
      if (!isDesktopActive) return;
      if (e && e.key !== STORAGE_KEY && e.key !== null) return;
      pref = readStoredPref();
      schedulePhaseTimer();
      applyLightingState({ useTransition: false, dispatchWhenYielded: true });
    };
    window.addEventListener('storage', onStorage);
    addCleanup(() => window.removeEventListener('storage', onStorage));

    // 4. 标签页休眠/唤醒：硬停 RAF，切回前台立刻校准昼夜时钟并重排边界定时器
    const onVisibilityChange = () => {
      if (!isDesktopActive) return;
      if (document.hidden) {
        particleEngine.pause();
        pointerTracker.clearActive();
      } else {
        if (pref.mode === 'auto') {
          const currentAttr = getRoot().getAttribute('data-lighting-time');
          const resolved = computeResolvedTime(new Date());
          if (!isYielded() && currentAttr !== resolved) {
            applyLightingState({ useTransition: false });
          } else {
            particleEngine.sync(resolved);
          }
          schedulePhaseTimer();
        } else {
          particleEngine.sync(computeResolvedTime());
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    addCleanup(() => document.removeEventListener('visibilitychange', onVisibilityChange));

    // 5. 桌面长列表滚动硬停与停稳恢复（复用 motion.js 的 motion-scrolling / motion-scroll-idle）
    const onScroll = () => {
      if (!isDesktopActive) return;
      pointerTracker.invalidateRect();
      const root = getRoot();
      if (root && root.classList && root.classList.contains('motion-scrolling')) {
        particleEngine.pause();
        pointerTracker.clearActive();
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    addCleanup(() => window.removeEventListener('scroll', onScroll));

    const onScrollIdle = () => {
      if (!isDesktopActive) return;
      particleEngine.sync(computeResolvedTime());
    };
    document.addEventListener('motion-scroll-idle', onScrollIdle);
    addCleanup(() => document.removeEventListener('motion-scroll-idle', onScrollIdle));

    // 6. 系统减弱动态偏好实时联动（绝不覆盖用户保存的 pref.motion）
    try {
      const reducedMq = window.matchMedia && window.matchMedia(REDUCED_MOTION_QUERY);
      if (reducedMq) {
        const onReducedChange = () => {
          if (!isDesktopActive) return;
          applyLightingState({ useTransition: false, dispatchWhenYielded: true });
        };
        addCleanup(addMediaQueryListener(reducedMq, onReducedChange));
      }
    } catch (e) {}
  }

  function activateDesktop() {
    if (isDesktopActive || isDestroyed) return;
    if (!matchesDesktopGate()) return;

    isDesktopActive = true;
    pref = readStoredPref();

    ensureStageDom();
    particleEngine.mount();
    pointerTracker.start();
    playingObserver.start();
    bindDesktopEvents();
    schedulePhaseTimer();

    applyLightingState({ useTransition: false, dispatchWhenYielded: true });

    // 若弹窗已在 lighting.js 初始化前构建，立即渲染槽内控件
    const existingSlot = resolvePopoverSlot(null);
    if (existingSlot) {
      renderControls(existingSlot);
    }
  }

  function teardownDesktop() {
    if (!isDesktopActive) {
      // 兜底清理预水合残留（仅当存在 data-lighting-v2 时执行，真手机首屏零 DOM 写入）
      const root = getRoot();
      if (root && typeof root.hasAttribute === 'function' && root.hasAttribute('data-lighting-v2')) {
        stripLightingAttributes();
        if (!isYielded()) {
          setMetaColorScheme('light');
        }
      }
      return;
    }

    isDesktopActive = false;
    clearPhaseTimer();

    desktopCleanups.forEach((fn) => {
      try { fn(); } catch (e) {}
    });
    desktopCleanups = [];

    particleEngine.destroy();
    pointerTracker.destroy();
    playingObserver.stop();
    removeStageDom();

    const slot = resolvePopoverSlot(null);
    if (slot) {
      slot.textContent = '';
      if (slot.dataset) delete slot.dataset.lightingBuilt;
      slot.hidden = true;
      repositionHostPopoverIfOpen(slot);
    }

    stripLightingAttributes();

    // 若当前未由节日皮肤接管，切回移动端时恢复默认 light color-scheme
    if (!isYielded()) {
      setMetaColorScheme('light');
    }
  }

  function onDesktopMediaChange() {
    if (isDestroyed) return;
    if (matchesDesktopGate()) {
      activateDesktop();
    } else {
      teardownDesktop();
    }
  }

  function bootstrap() {
    if (isDestroyed) return;

    try {
      desktopMq = window.matchMedia && window.matchMedia(DESKTOP_MEDIA_QUERY);
      if (desktopMq) {
        removeDesktopMqListener = addMediaQueryListener(desktopMq, onDesktopMediaChange);
      }
    } catch (e) {}

    // 手机端 / 粗指针首屏：严格零 DOM 挂载、零 RAF、零除媒体查询外的监听
    if (!matchesDesktopGate()) {
      const root = getRoot();
      if (root && typeof root.hasAttribute === 'function' && root.hasAttribute('data-lighting-v2')) {
        stripLightingAttributes();
        if (!isYielded()) {
          setMetaColorScheme('light');
        }
      }
      return;
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => {
        if (!isDestroyed && matchesDesktopGate()) {
          activateDesktop();
        }
      }, { once: true });
    } else {
      activateDesktop();
    }
  }

  function destroy() {
    isDestroyed = true;
    teardownDesktop();
    if (removeDesktopMqListener) {
      removeDesktopMqListener();
      removeDesktopMqListener = null;
    }
    desktopMq = null;
  }

  window.XSLLighting = {
    getState,
    resolvePhaseForDate,
    setMode,
    setTime,
    setMotion,
    getTriggerMeta,
    renderControls,
    destroy
  };

  bootstrap();
})();
