/**
 * js/midautumn-skin.js
 * 小松绿统一节日皮肤系统 (Universal Festival Skin System)
 * 支持皮肤：
 * - 圣诞 · 雪松暖冬 (christmas)：公历 12月20日 ~ 12月28日 自动点亮，外夜内暖雪松壁炉风 + 单 RAF 物理动效引擎
 * - 中秋 · 月满桂香 (midautumn)：农历八月十三至十八自动点亮，月满水乡桂雨夜色
 * - 常态 · 绿意森林 (default)：经典小松绿
 * 适配：主站歌单 (index.html)、按钮墙 (/buttons)、烂梗库 (/memes)
 * 全面兼容 window.XSLFestivalSkin 与 window.MidAutumnSkin，严守手机端 (<=768px) 屏蔽门禁。
 */

(function () {
  'use strict';

  if (window.XSLFestivalSkin) return;

  const STORAGE_KEY = 'xsl_festival_skin_pref';
  const LEGACY_STORAGE_KEY = 'xsl_midautumn_skin_pref';
  const MOTION_STORAGE_KEY = 'xsl_festival_motion_pref';

  // 免署名开源内联矢量（Lucide ISC/MIT tree-pine & Phosphor/Fluent MIT duotone stocking）
  const LUCIDE_TREE_PINE_SVG =
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m17 14 3 3.3a1 1 0 0 1-.7 1.7H4.7a1 1 0 0 1-.7-1.7L7 14h-.3a1 1 0 0 1-.7-1.7L9 9h-.2A1 1 0 0 1 8 7.3L12 3l4 4.3a1 1 0 0 1-.8 1.7H15l3 3.3a1 1 0 0 1-.7 1.7H17Z"/><path d="M12 22v-3"/></svg>';

  const STOCKING_BADGE_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">' +
    '<path d="M9 5.5h7v7.4c0 1.7-.7 3.3-2 4.4l-2.6 2.1c-1.5 1.2-3.7 1-4.9-.5s-1-3.7.5-4.9l2-1.6V5.5Z" fill="#9E2A2B" stroke="#7A1D1E" stroke-width="1.2" stroke-linejoin="round"/>' +
    '<rect x="8" y="3.2" width="9" height="3.2" rx="1.4" fill="#FBF9F5" stroke="#D4AF37" stroke-width="1.2"/>' +
    '<path d="M10.5 14.3a2.2 2.2 0 0 1 2.9.6" stroke="#F2DC9B" stroke-width="1.1" stroke-linecap="round"/>' +
    '<circle cx="15.2" cy="4.8" r="0.9" fill="#9E2A2B"/>' +
    '</svg>';

  const BURST_SNOW_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M8 16a.5.5 0 0 1-.5-.5v-1.293l-.646.647a.5.5 0 0 1-.707-.708L7.5 12.793v-1.086l-.646.647a.5.5 0 0 1-.707-.708L7.5 10.293V8.866l-1.236.713-.495 1.85a.5.5 0 1 1-.966-.26l.237-.882-.94.542-.496 1.85a.5.5 0 1 1-.966-.26l.237-.882-1.12.646a.5.5 0 0 1-.5-.866l1.12-.646-.884-.237a.5.5 0 1 1 .26-.966l1.848.495.94-.542-.882-.237a.5.5 0 1 1 .258-.966l1.85.495L7 8l-1.236-.713-1.849.495a.5.5 0 1 1-.258-.966l.883-.237-.94-.542-1.85.495a.5.5 0 0 1-.258-.966l.883-.237-1.12-.646a.5.5 0 1 1 .5-.866l1.12.646-.237-.883a.5.5 0 0 1 .966-.258l.495 1.849.94.542-.236-.883a.5.5 0 0 1 .966-.258l.495 1.849 1.236.713V5.707L6.147 4.354a.5.5 0 1 1 .707-.708l.646.647V3.207L6.147 1.854a.5.5 0 1 1 .707-.708l.646.647V.5a.5.5 0 0 1 1 0v1.293l.647-.647a.5.5 0 1 1 .707.708L8.5 3.207v1.086l.647-.647a.5.5 0 1 1 .707.708L8.5 5.707v1.427l1.236-.713.495-1.85a.5.5 0 1 1 .966.26l-.236.882.94-.542.495-1.85a.5.5 0 1 1 .966.26l-.236.882 1.12-.646a.5.5 0 0 1 .5.866l-1.12.646.883.237a.5.5 0 1 1-.26.966l-1.848-.495-.94.542.883.237a.5.5 0 1 1-.26.966l-1.848-.495L9 8l1.236.713 1.849-.495a.5.5 0 0 1 .259.966l-.883.237.94.542 1.849-.495a.5.5 0 0 1 .259.966l-.883.237 1.12.646a.5.5 0 0 1-.5.866l-1.12-.646.236.883a.5.5 0 1 1-.966.258l-.495-1.849-.94-.542.236.883a.5.5 0 0 1-.966.258L9.736 9.58 8.5 8.866v1.427l1.354 1.353a.5.5 0 0 1-.707.708l-.647-.647v1.086l1.354 1.353a.5.5 0 0 1-.707.708l-.647-.647V15.5a.5.5 0 0 1-.5.5"/></svg>';

  const BURST_SPARKLE_SVG =
    '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M12 2.5 14.3 9.7 21.5 12l-7.2 2.3L12 21.5l-2.3-7.2L2.5 12l7.2-2.3L12 2.5Z"/></svg>';

  // 资源根路径智能解析（支持按皮肤解析 assets/midautumn 与 assets/christmas，补齐 /memes 路径）
  function resolveAssetBase(skinFolder = 'midautumn') {
    try {
      const script = document.querySelector('script[src*="midautumn-skin.js"]');
      if (script && script.src) {
        return new URL(`../assets/${skinFolder}`, script.src).href;
      }
    } catch (e) {}
    const pathname = window.location.pathname || '';
    const isSubDir = (
      pathname.includes('/buttons') ||
      pathname.includes('/memes') ||
      pathname.includes('/workshop') ||
      pathname.includes('/24xsl')
    );
    return isSubDir ? `../assets/${skinFolder}` : `assets/${skinFolder}`;
  }
  const ASSET_BASE = resolveAssetBase('midautumn');
  const CHRISTMAS_ASSET_BASE = resolveAssetBase('christmas');

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function hasFineHoverPointer() {
    try {
      return !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
    } catch (e) {
      return false;
    }
  }

  function isMemesPipDoc() {
    return !!(document.documentElement && document.documentElement.classList.contains('memes-pip'));
  }

  function hasLightingV2() {
    return !!(document.documentElement && document.documentElement.dataset && document.documentElement.dataset.lightingV2 === 'on');
  }

  // ===== 1. 节日皮肤注册表 =====
  const SKINS = {
    default: {
      id: 'default',
      name: '常态·绿意森林',
      icon: '🌿',
      badge: '经典',
      desc: '清新初秋橄榄绿，通透轻盈'
    },
    christmas: {
      id: 'christmas',
      name: '圣诞·雪松暖冬',
      icon: '🎄',
      badge: '冬日限定',
      desc: '雪松夜幕 · 暖炉飘雪 · 拂灯生辉',
      isPeriod: () => isChristmasPeriod()
    },
    midautumn: {
      id: 'midautumn',
      name: '中秋·月满桂香',
      icon: '🥮',
      badge: '佳节限定',
      desc: '月满水乡 · 桂雨玉兔 · 沉浸夜色',
      isPeriod: () => isMidAutumnPeriod()
    }
  };

  // ===== 2. 节气与圣诞黄金周智能判定算法 =====
  function isChristmasPeriod(now = new Date()) {
    try {
      return now.getMonth() === 11 && now.getDate() >= 20 && now.getDate() <= 28;
    } catch (e) {
      return false;
    }
  }

  function isMidAutumnPeriod(now = new Date()) {
    try {
      // 现代原生 Intl 农历转换引擎，使用 formatToParts 稳妥解析
      const fmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'numeric', day: 'numeric' });
      const parts = fmt.formatToParts(now);
      const mp = parts.find(p => p.type === 'month');
      const dp = parts.find(p => p.type === 'day');
      if (mp && dp) {
        const lunarMonth = parseInt(mp.value, 10);
        const lunarDay = parseInt(dp.value, 10);
        // 农历八月（十三至十八，中秋前后共六天：迎月、中秋正日、追月与观潮黄金期）
        if (!isNaN(lunarMonth) && !isNaN(lunarDay) && lunarMonth === 8 && lunarDay >= 13 && lunarDay <= 18) {
          return true;
        }
      }
    } catch (e) {}

    // 算法兜底：公历对应中秋节气前后共六天区间 (2024-2030)
    try {
      const y = now.getFullYear();
      const intervals = {
        2024: [[9, 15], [9, 20]],
        2025: [[10, 4], [10, 9]],
        2026: [[9, 23], [9, 28]],
        2027: [[9, 13], [9, 18]],
        2028: [[10, 1], [10, 6]],
        2029: [[9, 20], [9, 25]],
        2030: [[9, 10], [9, 15]]
      };
      if (intervals[y]) {
        const [[m1, d1], [m2, d2]] = intervals[y];
        const start = new Date(y, m1 - 1, d1, 0, 0, 0);
        const end = new Date(y, m2 - 1, d2, 23, 59, 59);
        if (now >= start && now <= end) return true;
      }
    } catch (e) {}

    return false;
  }

  // ===== 3. 用户偏好与双独立动效开关读取 =====
  // 手机端与粗指针触屏平板整站不启用节日皮肤：不自动开启、不注入入口、也不响应手动切换。
  const MOBILE_DISABLE_QUERY = '(max-width: 768px), (hover: none) and (pointer: coarse)';
  const VALID_SKIN_PREFS = new Set(['christmas', 'midautumn', 'default', 'auto']);

  function isMobileViewport() {
    try {
      return !!(window.matchMedia && window.matchMedia(MOBILE_DISABLE_QUERY).matches);
    } catch (e) {
      return false;
    }
  }

  function getPreference() {
    try {
      const pref = localStorage.getItem(STORAGE_KEY);
      if (pref) {
        if (pref === 'on') return 'midautumn';
        if (pref === 'off') return 'default';
        if (VALID_SKIN_PREFS.has(pref)) return pref;
        // 与 <head> 防闪烁脚本保持一致：非法/未知偏好值安全回退为 default
        return 'default';
      }
      const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacy === 'on') return 'midautumn';
      if (legacy === 'off') return 'default';
    } catch (e) {}
    return 'auto';
  }

  function getActiveSkinId() {
    if (isMobileViewport()) return 'default';
    if (isMemesPipDoc()) return 'default';
    const pref = getPreference();
    if (pref === 'christmas') return 'christmas';
    if (pref === 'midautumn') return 'midautumn';
    if (pref === 'default') return 'default';
    // auto 模式
    if (isChristmasPeriod()) return 'christmas';
    if (isMidAutumnPeriod()) return 'midautumn';
    return 'default';
  }

  function isEnabled() {
    return getActiveSkinId() === 'midautumn';
  }

  function isChristmasEnabled() {
    return getActiveSkinId() === 'christmas';
  }

  function getMotionPref() {
    const defaults = { snow: true, cursor: true };
    try {
      const raw = localStorage.getItem(MOTION_STORAGE_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw);
      return {
        snow: parsed && typeof parsed.snow === 'boolean' ? parsed.snow : true,
        cursor: parsed && typeof parsed.cursor === 'boolean' ? parsed.cursor : true
      };
    } catch (e) {
      return defaults;
    }
  }

  function setMotionPref(patch) {
    const cur = getMotionPref();
    const next = {
      snow: typeof patch.snow === 'boolean' ? patch.snow : cur.snow,
      cursor: typeof patch.cursor === 'boolean' ? patch.cursor : cur.cursor
    };
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, JSON.stringify(next));
    } catch (e) {}
    christmasEngine.syncMotionPref(next);
    renderPopoverContent();
    window.dispatchEvent(new CustomEvent('xsl-festival-motion-changed', { detail: next }));
    return next;
  }

  // ===== 4. 全屏金桂雨粒子引擎 (中秋专属，完整保留) =====
  class OsmanthusPetalEngine {
    constructor() {
      this.canvas = null;
      this.ctx = null;
      this.petals = [];
      this.sparkles = [];
      this.animId = null;
      this.isRunning = false;
      this.images = [];
      this.mouse = { x: -9999, y: -9999, vx: 0, vy: 0, lastX: 0, lastY: 0 };
      this.cleanupFns = [];
    }

    start() {
      if (this.isRunning) return;
      if (prefersReducedMotion()) {
        return; // 无障碍降级，避免眩晕
      }

      this.initCanvas();
      this.loadPetalImages();
      this.createPetals();
      this.bindEvents();

      this.isRunning = true;
      this.animate();
    }

    stop() {
      this.isRunning = false;
      if (this.animId) {
        cancelAnimationFrame(this.animId);
        this.animId = null;
      }
      this.cleanupFns.forEach(fn => { try { fn(); } catch (e) {} });
      this.cleanupFns = [];

      if (this.canvas && this.canvas.parentNode) {
        this.canvas.parentNode.removeChild(this.canvas);
      }
      this.canvas = null;
      this.ctx = null;
      this.petals = [];
      this.sparkles = [];
    }

    initCanvas() {
      let canvas = document.getElementById('festivalSkinCanvas');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = 'festivalSkinCanvas';
        canvas.setAttribute('aria-hidden', 'true');
        if (document.body && document.body.prepend) {
          document.body.prepend(canvas);
        } else if (document.body) {
          document.body.appendChild(canvas);
        }
      }
      if (!canvas || typeof canvas.getContext !== 'function') return;
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.resize();
    }

    resize() {
      if (!this.canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.canvas.width = w * dpr;
      this.canvas.height = h * dpr;
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
      if (this.ctx) {
        if (typeof this.ctx.setTransform === 'function') {
          this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        } else if (typeof this.ctx.scale === 'function') {
          this.ctx.scale(dpr, dpr);
        }
      }
    }

    loadPetalImages() {
      const petalFiles = ['petal_1.webp', 'petal_2.webp', 'petal_3.webp', 'petal_4.webp'];
      this.images = petalFiles.map(file => {
        const img = new Image();
        img.src = `${ASSET_BASE}/${file}`;
        return img;
      });
    }

    createPetals() {
      const isMobile = window.innerWidth <= 768;
      const count = isMobile ? 24 : 44;
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.petals = [];
      this.sparkles = [];

      for (let i = 0; i < count; i++) {
        this.petals.push({
          x: Math.random() * w,
          y: Math.random() * h,
          imgIdx: i % 4,
          size: 11 + Math.random() * 18,
          vx: 0.35 + Math.random() * 0.75,
          vy: 0.65 + Math.random() * 1.15,
          rot: Math.random() * Math.PI * 2,
          rotSpeed: (Math.random() - 0.5) * 0.035,
          swayPhase: Math.random() * Math.PI * 2,
          swaySpeed: 0.015 + Math.random() * 0.02,
          opacity: 0.55 + Math.random() * 0.4,
          pushX: 0,
          pushY: 0
        });
      }

      // 细密璀璨星尘微光粒子
      const sparkCount = isMobile ? 20 : 38;
      for (let j = 0; j < sparkCount; j++) {
        this.sparkles.push({
          x: Math.random() * w,
          y: Math.random() * h,
          size: 1.5 + Math.random() * 2.5,
          phase: Math.random() * Math.PI * 2,
          speed: 0.02 + Math.random() * 0.03,
          vy: -0.2 - Math.random() * 0.45,
          vx: (Math.random() - 0.5) * 0.35
        });
      }
    }

    bindEvents() {
      const onResize = () => this.resize();
      window.addEventListener('resize', onResize, { passive: true });
      this.cleanupFns.push(() => window.removeEventListener('resize', onResize));

      const onMouseMove = (e) => {
        const mx = e.clientX;
        const my = e.clientY;
        const dx = mx - this.mouse.lastX;
        const dy = my - this.mouse.lastY;
        this.mouse.lastX = mx;
        this.mouse.lastY = my;
        this.mouse.x = mx;
        this.mouse.y = my;
        this.mouse.vx = dx;
        this.mouse.vy = dy;

        for (let i = 0; i < this.petals.length; i++) {
          const p = this.petals[i];
          const dist = Math.hypot(p.x - mx, p.y - my);
          if (dist < 120) {
            const force = (1 - dist / 120) * 2.2;
            const angle = Math.atan2(p.y - my, p.x - mx);
            p.pushX += Math.cos(angle) * force;
            p.pushY += Math.sin(angle) * force - 0.5;
          }
        }
      };
      window.addEventListener('mousemove', onMouseMove, { passive: true });
      this.cleanupFns.push(() => window.removeEventListener('mousemove', onMouseMove));

      const onVisChange = () => {
        if (document.hidden) {
          this.isRunning = false;
          if (this.animId) {
            cancelAnimationFrame(this.animId);
            this.animId = null;
          }
        } else {
          if (!this.isRunning && getActiveSkinId() === 'midautumn' && !prefersReducedMotion() && !document.documentElement.classList.contains('motion-scrolling')) {
            this.isRunning = true;
            this.animate();
          }
        }
      };
      document.addEventListener('visibilitychange', onVisChange);
      this.cleanupFns.push(() => document.removeEventListener('visibilitychange', onVisChange));

      const onScrollIdle = () => {
        if (this.isRunning && !this.animId && !document.hidden && !prefersReducedMotion() && getActiveSkinId() === 'midautumn') {
          this.animate();
        }
      };
      document.addEventListener('motion-scroll-idle', onScrollIdle);
      this.cleanupFns.push(() => document.removeEventListener('motion-scroll-idle', onScrollIdle));
    }

    animate() {
      if (!this.isRunning || !this.ctx) return;
      if (prefersReducedMotion()) {
        this.stop();
        return;
      }
      if (document.documentElement.classList.contains('motion-scrolling')) {
        this.animId = null;
        return;
      }
      this.animId = requestAnimationFrame(() => this.animate());

      const w = window.innerWidth;
      const h = window.innerHeight;
      this.ctx.clearRect(0, 0, w, h);

      if (this.sparkles && this.sparkles.length > 0) {
        for (let j = 0; j < this.sparkles.length; j++) {
          const s = this.sparkles[j];
          s.phase += s.speed;
          s.y += s.vy;
          s.x += s.vx;
          if (s.y < -10) s.y = h + 10;
          if (s.x < -10) s.x = w + 10;
          if (s.x > w + 10) s.x = -10;

          const sparkAlpha = 0.25 + 0.5 * Math.sin(s.phase);
          if (sparkAlpha > 0.05) {
            this.ctx.save();
            this.ctx.fillStyle = '#ffd666';
            this.ctx.globalAlpha = Math.min(1, Math.max(0, sparkAlpha));
            this.ctx.shadowColor = '#ffeaa7';
            this.ctx.shadowBlur = 4;
            this.ctx.beginPath();
            this.ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2);
            this.ctx.fill();
            this.ctx.restore();
          }
        }
      }

      for (let i = 0; i < this.petals.length; i++) {
        const p = this.petals[i];
        p.swayPhase += p.swaySpeed;
        p.pushX *= 0.93;
        p.pushY *= 0.93;

        const currentVx = p.vx + Math.sin(p.swayPhase) * 0.8 + p.pushX;
        const currentVy = p.vy + Math.cos(p.swayPhase * 0.7) * 0.3 + p.pushY;

        p.x += currentVx;
        p.y += currentVy;
        p.rot += p.rotSpeed;

        if (p.y > h + 30) {
          p.y = -30;
          p.x = Math.random() * w;
          p.pushX = 0;
          p.pushY = 0;
        }
        if (p.x > w + 30) {
          p.x = -30;
        } else if (p.x < -30) {
          p.x = w + 30;
        }

        this.ctx.save();
        this.ctx.translate(p.x, p.y);
        this.ctx.rotate(p.rot);
        this.ctx.globalAlpha = p.opacity;

        const img = this.images[p.imgIdx];
        if (img && img.complete && img.naturalWidth > 0) {
          this.ctx.drawImage(img, -p.size / 2, -p.size / 2, p.size, p.size);
        } else {
          this.ctx.fillStyle = '#ffd666';
          this.ctx.beginPath();
          this.ctx.ellipse(0, 0, p.size * 0.45, p.size * 0.25, 0, 0, Math.PI * 2);
          this.ctx.fill();
        }
        this.ctx.restore();
      }
    }
  }

  // ===== 4.2 圣诞单 RAF 物理动效合帧引擎 (ChristmasMotionTicker) =====
  // 唯一被动 pointermove 采样器 + 唯一主控 RAF：
  // 1) 双频林间阵风 + 三层景深飘雪（桌面 <=35 颗，OffscreenCanvas 六角冰晶伪 3D 侧翻，零 shadowBlur）+ 110px 流体尾流拨雪
  // 2) 同画布速度感应雪晶星尘尾迹（定长 <=26 环形对象池，0 DOM，静置/<6px/输入框零发射）
  // 3) 顶栏串灯指尖拂过阻尼单摆（ResizeObserver 缓存 headerRect，±14° 限幅 + 1.4x 亮光，静止停写）
  // 4) 严格接入 html.motion-scrolling 滚动冻结与 motion-scroll-idle 恢复钳制 dt <= 0.033
  class ChristmasMotionTicker {
    constructor() {
      this.active = false;
      this.animId = null;
      this.canvas = null;
      this.ctx = null;
      this.trailCanvas = null;
      this.trailCtx = null;
      this.trailHasPixels = false;
      this.width = 0;
      this.height = 0;
      this.lastTs = 0;
      this.motionPref = { snow: true, cursor: true };
      this.sprites = null;

      // 三层景深飘雪（桌面固定 34 <= 35 颗）
      this.flakes = [];

      // 定长 <= 26 环形对象池（雪晶星尘尾迹，0 GC / 0 DOM）
      this.POOL_SIZE = 26;
      this.trailPool = [];
      this.trailCursor = 0;
      this.activeTrailCount = 0;
      for (let i = 0; i < this.POOL_SIZE; i++) {
        this.trailPool.push({
          active: false,
          x: 0,
          y: 0,
          vx: 0,
          vy: 0,
          life: 0,
          maxLife: 0.6,
          size: 3,
          rot: 0,
          rotVel: 0,
          kind: 0 // 0=goldDust, 1=frostDust, 2=crystal, 3=sparkle
        });
      }

      // 唯一被动指针采样内存态（零 DOM 读写）
      this.pointer = {
        x: -9999,
        y: -9999,
        vx: 0,
        vy: 0,
        speed: 0,
        lastX: -9999,
        lastY: -9999,
        lastEmitX: -9999,
        lastEmitY: -9999,
        lastEmitTs: 0,
        lastSampleTs: 0,
        overInput: false,
        dirty: false
      };

      // 顶栏串灯缓存几何与单摆状态
      this.headerEl = null;
      this.headerRect = null; // { left, topDoc, width, height, bulbPitch }
      this.headerObserver = null;
      this.bulbs = [];
      this.activeBulbCount = 0;

      this.cleanupFns = [];
      this._boundTick = this.tick.bind(this);
    }

    canUseCursorMagic() {
      return !!(this.motionPref.cursor && hasFineHoverPointer() && !prefersReducedMotion());
    }

    start() {
      if (this.active) return;
      if (prefersReducedMotion() || isMobileViewport() || isMemesPipDoc()) return;

      this.motionPref = getMotionPref();
      this.active = true;
      this.ensureSprites();
      this.initCanvas();
      this.initFlakes();
      this.attachHeaderLightrope();
      this.bindEvents();

      if (this.needsLoop() && !document.hidden) {
        this.lastTs = performance.now();
        this.schedule();
      }
    }

    stop() {
      this.active = false;
      if (this.animId) {
        cancelAnimationFrame(this.animId);
        this.animId = null;
      }
      this.cleanupFns.forEach(fn => { try { fn(); } catch (e) {} });
      this.cleanupFns = [];

      if (this.headerObserver) {
        try { this.headerObserver.disconnect(); } catch (e) {}
        this.headerObserver = null;
      }
      this.headerEl = null;
      this.headerRect = null;
      this.bulbs = [];
      this.activeBulbCount = 0;

      for (let i = 0; i < this.POOL_SIZE; i++) {
        this.trailPool[i].active = false;
      }
      this.activeTrailCount = 0;
      this.flakes = [];

      if (this.canvas && this.canvas.parentNode) {
        this.canvas.parentNode.removeChild(this.canvas);
      }
      this.canvas = null;
      this.ctx = null;

      if (this.trailCanvas && this.trailCanvas.parentNode) {
        this.trailCanvas.parentNode.removeChild(this.trailCanvas);
      }
      this.trailCanvas = null;
      this.trailCtx = null;
      this.trailHasPixels = false;
    }

    syncMotionPref(pref) {
      this.motionPref = { snow: !!pref.snow, cursor: !!pref.cursor };
      if (!this.active) return;

      if (!this.motionPref.cursor) {
        for (let i = 0; i < this.POOL_SIZE; i++) {
          this.trailPool[i].active = false;
        }
        this.activeTrailCount = 0;
        if (this.trailCtx) {
          this.trailCtx.clearRect(0, 0, this.width, this.height);
        }
        this.trailHasPixels = false;
        for (let i = 0; i < this.bulbs.length; i++) {
          const b = this.bulbs[i];
          if (b.dirty) {
            b.angle = 0;
            b.vel = 0;
            b.glow = 1;
            b.dirty = false;
            b.el.style.setProperty('--swing-deg', '0deg');
            b.el.style.setProperty('--glow-boost', '1');
          }
        }
        this.activeBulbCount = 0;
      }

      if (!this.motionPref.snow && this.ctx) {
        this.ctx.clearRect(0, 0, this.width, this.height);
      }

      if (!this.needsLoop()) {
        if (this.animId) {
          cancelAnimationFrame(this.animId);
          this.animId = null;
        }
        if (this.ctx && !this.motionPref.snow) this.ctx.clearRect(0, 0, this.width, this.height);
        if (this.trailCtx && this.activeTrailCount === 0) {
          this.trailCtx.clearRect(0, 0, this.width, this.height);
          this.trailHasPixels = false;
        }
        return;
      }

      if (this.motionPref.snow && this.flakes.length === 0) {
        this.initFlakes();
      }
      if (this.needsLoop() && !this.animId && !document.hidden && !document.documentElement.classList.contains('motion-scrolling')) {
        this.lastTs = performance.now();
        this.schedule();
      }
    }

    needsLoop() {
      if (!this.active || prefersReducedMotion()) return false;
      if (this.motionPref.snow) return true;
      return this.canUseCursorMagic() && (this.activeTrailCount > 0 || this.activeBulbCount > 0 || this.pointer.dirty);
    }

    createOffscreen(size) {
      if (typeof OffscreenCanvas === 'function') {
        try {
          return new OffscreenCanvas(size, size);
        } catch (e) {}
      }
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      return c;
    }

    ensureSprites() {
      if (this.sprites) return;

      // 1. 远/中景柔雪光斑（替代耗性能 ctx.shadowBlur）
      const softSnow = this.createOffscreen(24);
      const sCtx = typeof softSnow.getContext === 'function' ? softSnow.getContext('2d') : null;
      if (sCtx) {
        const g = sCtx.createRadialGradient(12, 12, 1, 12, 12, 11);
        g.addColorStop(0, 'rgba(255, 253, 248, 0.96)');
        g.addColorStop(0.55, 'rgba(246, 249, 252, 0.58)');
        g.addColorStop(1, 'rgba(246, 249, 252, 0)');
        sCtx.fillStyle = g;
        sCtx.fillRect(0, 0, 24, 24);
      }

      // 2. 暖香槟金星尘微粒（在深雪松夜幕与暖羊皮卡片上均清晰柔和可见）
      const goldDust = this.createOffscreen(20);
      const gCtx = typeof goldDust.getContext === 'function' ? goldDust.getContext('2d') : null;
      if (gCtx) {
        const g = gCtx.createRadialGradient(10, 10, 1, 10, 10, 9.5);
        g.addColorStop(0, 'rgba(255, 250, 232, 0.98)');
        g.addColorStop(0.42, 'rgba(222, 182, 68, 0.88)');
        g.addColorStop(0.78, 'rgba(184, 138, 28, 0.34)');
        g.addColorStop(1, 'rgba(184, 138, 28, 0)');
        gCtx.fillStyle = g;
        gCtx.fillRect(0, 0, 20, 20);
      }

      // 2b. 冰霜银金微尘（在浅羊皮纸底色上保持精致轻透反差）
      const frostDust = this.createOffscreen(20);
      const fCtx = typeof frostDust.getContext === 'function' ? frostDust.getContext('2d') : null;
      if (fCtx) {
        const g = fCtx.createRadialGradient(10, 10, 1, 10, 10, 9.5);
        g.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
        g.addColorStop(0.45, 'rgba(176, 204, 222, 0.82)');
        g.addColorStop(0.8, 'rgba(130, 165, 190, 0.28)');
        g.addColorStop(1, 'rgba(130, 165, 190, 0)');
        fCtx.fillStyle = g;
        fCtx.fillRect(0, 0, 20, 20);
      }

      // 3. 近景六角矢量冰晶（Bootstrap snow2 几何风格预缓存，32x32 高清）
      const crystalA = this.createOffscreen(32);
      const cCtx = typeof crystalA.getContext === 'function' ? crystalA.getContext('2d') : null;
      if (cCtx) {
        cCtx.translate(16, 16);
        cCtx.strokeStyle = 'rgba(255, 253, 246, 0.95)';
        cCtx.lineCap = 'round';
        cCtx.lineWidth = 1.5;
        for (let i = 0; i < 6; i++) {
          cCtx.save();
          cCtx.rotate((Math.PI / 3) * i);
          cCtx.beginPath();
          cCtx.moveTo(0, 0);
          cCtx.lineTo(0, -13);
          // 两侧分叉羽晶
          cCtx.moveTo(0, -6.5);
          cCtx.lineTo(-3.2, -9.2);
          cCtx.moveTo(0, -6.5);
          cCtx.lineTo(3.2, -9.2);
          cCtx.moveTo(0, -10.2);
          cCtx.lineTo(-2.1, -12.1);
          cCtx.moveTo(0, -10.2);
          cCtx.lineTo(2.1, -12.1);
          cCtx.stroke();
          cCtx.restore();
        }
        cCtx.fillStyle = '#f2dc9b';
        cCtx.beginPath();
        cCtx.arc(0, 0, 1.8, 0, Math.PI * 2);
        cCtx.fill();
      }

      // 3b. 前景尾迹香槟金六角霜晶（在浅卡片与深雪松背景上均清晰细腻）
      const trailCrystal = this.createOffscreen(32);
      const tcCtx = typeof trailCrystal.getContext === 'function' ? trailCrystal.getContext('2d') : null;
      if (tcCtx) {
        tcCtx.translate(16, 16);
        tcCtx.strokeStyle = 'rgba(198, 151, 37, 0.92)';
        tcCtx.lineCap = 'round';
        tcCtx.lineWidth = 1.6;
        for (let i = 0; i < 6; i++) {
          tcCtx.save();
          tcCtx.rotate((Math.PI / 3) * i);
          tcCtx.beginPath();
          tcCtx.moveTo(0, 0);
          tcCtx.lineTo(0, -12.5);
          tcCtx.moveTo(0, -6.2);
          tcCtx.lineTo(-3, -8.8);
          tcCtx.moveTo(0, -6.2);
          tcCtx.lineTo(3, -8.8);
          tcCtx.stroke();
          tcCtx.restore();
        }
        tcCtx.fillStyle = '#fffdf6';
        tcCtx.beginPath();
        tcCtx.arc(0, 0, 2.1, 0, Math.PI * 2);
        tcCtx.fill();
      }

      // 4. 四芒香槟金星（✦）
      const sparkle = this.createOffscreen(24);
      const spCtx = typeof sparkle.getContext === 'function' ? sparkle.getContext('2d') : null;
      if (spCtx) {
        spCtx.translate(12, 12);
        spCtx.fillStyle = '#f2d06b';
        spCtx.strokeStyle = 'rgba(176, 132, 24, 0.65)';
        spCtx.lineWidth = 0.85;
        spCtx.beginPath();
        spCtx.moveTo(0, -10);
        spCtx.quadraticCurveTo(1.6, -1.6, 10, 0);
        spCtx.quadraticCurveTo(1.6, 1.6, 0, 10);
        spCtx.quadraticCurveTo(-1.6, 1.6, -10, 0);
        spCtx.quadraticCurveTo(-1.6, -1.6, 0, -10);
        spCtx.closePath();
        spCtx.fill();
        spCtx.stroke();
        spCtx.fillStyle = '#ffffff';
        spCtx.beginPath();
        spCtx.arc(0, 0, 2, 0, Math.PI * 2);
        spCtx.fill();
      }

      this.sprites = { softSnow, goldDust, frostDust, crystalA, trailCrystal, sparkle };
    }

    initCanvas() {
      let canvas = document.getElementById('festivalSkinCanvas');
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.id = 'festivalSkinCanvas';
        canvas.setAttribute('aria-hidden', 'true');
        if (document.body && document.body.prepend) {
          document.body.prepend(canvas);
        } else if (document.body) {
          document.body.appendChild(canvas);
        }
      }
      if (canvas && typeof canvas.getContext === 'function') {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
      }

      let trailCanvas = document.getElementById('festivalCursorCanvas');
      if (!trailCanvas) {
        trailCanvas = document.createElement('canvas');
        trailCanvas.id = 'festivalCursorCanvas';
        trailCanvas.setAttribute('aria-hidden', 'true');
        if (document.body) {
          document.body.appendChild(trailCanvas);
        }
      }
      if (trailCanvas && typeof trailCanvas.getContext === 'function') {
        this.trailCanvas = trailCanvas;
        this.trailCtx = trailCanvas.getContext('2d');
      }

      this.resize();
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.width = w;
      this.height = h;
      if (this.canvas) {
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
        if (this.ctx && typeof this.ctx.setTransform === 'function') {
          this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      }
      if (this.trailCanvas) {
        this.trailCanvas.width = Math.round(w * dpr);
        this.trailCanvas.height = Math.round(h * dpr);
        this.trailCanvas.style.width = `${w}px`;
        this.trailCanvas.style.height = `${h}px`;
        if (this.trailCtx && typeof this.trailCtx.setTransform === 'function') {
          this.trailCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      }
      this.measureHeaderRect();
    }

    initFlakes() {
      const w = this.width || window.innerWidth;
      const h = this.height || window.innerHeight;
      this.flakes = [];

      // 桌面严格 <= 35 颗：远景雾雪 14 + 中景柔雪 12 + 近景矢量六角冰晶 8 = 34
      const specs = [
        { layer: 0, count: 14, sizeMin: 2.4, sizeMax: 4.2, vyMin: 18, vyMax: 32, windScale: 0.45, alphaMin: 0.28, alphaMax: 0.48 },
        { layer: 1, count: 12, sizeMin: 5.0, sizeMax: 8.4, vyMin: 34, vyMax: 52, windScale: 0.78, alphaMin: 0.48, alphaMax: 0.72 },
        { layer: 2, count: 8,  sizeMin: 11,  sizeMax: 16,  vyMin: 48, vyMax: 72, windScale: 1.05, alphaMin: 0.72, alphaMax: 0.92 }
      ];

      for (let s = 0; s < specs.length; s++) {
        const sp = specs[s];
        for (let i = 0; i < sp.count; i++) {
          this.flakes.push({
            layer: sp.layer,
            x: Math.random() * w,
            y: Math.random() * h,
            size: sp.sizeMin + Math.random() * (sp.sizeMax - sp.sizeMin),
            vy: sp.vyMin + Math.random() * (sp.vyMax - sp.vyMin),
            vx: (Math.random() - 0.5) * 10,
            windScale: sp.windScale,
            wakeVx: 0,
            wakeVy: 0,
            swayPhase: Math.random() * Math.PI * 2,
            swayFreq: 0.9 + Math.random() * 0.9,
            swayAmp: 6 + Math.random() * 10,
            rot: Math.random() * Math.PI * 2,
            rotVel: (Math.random() - 0.5) * 0.85,
            tumblePhi: Math.random() * Math.PI * 2,
            tumbleVel: 0.9 + Math.random() * 1.1,
            alpha: sp.alphaMin + Math.random() * (sp.alphaMax - sp.alphaMin)
          });
        }
      }
    }

    attachHeaderLightrope() {
      if (this.headerObserver) {
        try { this.headerObserver.disconnect(); } catch (e) {}
        this.headerObserver = null;
      }

      const header = document.querySelector('.header, .banner, .masthead');
      this.headerEl = header;
      this.bulbs = [];
      this.activeBulbCount = 0;
      if (!header) return;

      const rebuildBulbStates = () => {
        const els = header.querySelectorAll('.christmas-lightrope .christmas-bulb');
        this.bulbs = Array.from(els, (el) => {
          // 重建状态前先复位旧 DOM 行内摆角与亮度变量，避免顶栏高度变更后遗留歪斜定格
          el.style.setProperty('--swing-deg', '0deg');
          el.style.setProperty('--glow-boost', '1');
          return {
            el,
            angle: 0,
            vel: 0,
            glow: 1,
            dirty: false
          };
        });
        this.activeBulbCount = 0;
        this.measureHeaderRect();
      };

      rebuildBulbStates();

      if (typeof ResizeObserver === 'function') {
        this.headerObserver = new ResizeObserver(() => {
          updateHeaderLightropeCount(header);
          rebuildBulbStates();
        });
        this.headerObserver.observe(header);
      }
    }

    measureHeaderRect() {
      if (!this.headerEl || !this.headerEl.isConnected) {
        this.headerRect = null;
        return;
      }
      const rect = this.headerEl.getBoundingClientRect();
      const count = this.bulbs.length || 1;
      const innerWidth = Math.max(40, rect.width - 48);
      this.headerRect = {
        left: rect.left + window.scrollX,
        topDoc: rect.top + window.scrollY,
        width: rect.width,
        height: rect.height,
        innerLeft: rect.left + window.scrollX + 24,
        bulbPitch: innerWidth / count
      };
    }

    bindEvents() {
      const onResize = () => this.resize();
      window.addEventListener('resize', onResize, { passive: true });
      this.cleanupFns.push(() => window.removeEventListener('resize', onResize));

      // 唯一被动 pointermove 采样器（仅写内存，零 DOM 读写）
      const onPointerMove = (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        if (!this.canUseCursorMagic()) return;
        if (document.documentElement.classList.contains('motion-scrolling')) return;

        const now = performance.now();
        const x = e.clientX;
        const y = e.clientY;
        const p = this.pointer;
        const dt = p.lastSampleTs ? Math.max(0.004, Math.min((now - p.lastSampleTs) / 1000, 0.1)) : 0.016;
        const dx = p.lastX > -9000 ? x - p.lastX : 0;
        const dy = p.lastY > -9000 ? y - p.lastY : 0;

        p.vx = Math.max(-1800, Math.min(1800, dx / dt));
        p.vy = Math.max(-1800, Math.min(1800, dy / dt));
        p.speed = Math.hypot(p.vx, p.vy);
        p.lastX = x;
        p.lastY = y;
        p.x = x;
        p.y = y;
        p.lastSampleTs = now;
        p.overInput = !!(e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"]'));
        p.dirty = true;

        if (!this.animId && !document.hidden) {
          this.lastTs = now;
          this.schedule();
        }
      };
      window.addEventListener('pointermove', onPointerMove, { passive: true });
      this.cleanupFns.push(() => window.removeEventListener('pointermove', onPointerMove));

      const resetPointer = () => {
        this.pointer.x = -9999;
        this.pointer.y = -9999;
        this.pointer.vx = 0;
        this.pointer.vy = 0;
        this.pointer.speed = 0;
        this.pointer.dirty = false;
      };
      window.addEventListener('blur', resetPointer, { passive: true });
      document.addEventListener('pointerleave', resetPointer, { passive: true });
      this.cleanupFns.push(() => {
        window.removeEventListener('blur', resetPointer);
        document.removeEventListener('pointerleave', resetPointer);
      });

      // 滚动冻结恢复（钳制 dt 防止雪花瞬移）
      const onScrollIdle = () => {
        if (!this.active || document.hidden) return;
        this.lastTs = performance.now();
        if (this.needsLoop() && !this.animId) {
          this.schedule();
        }
      };
      document.addEventListener('motion-scroll-idle', onScrollIdle);
      this.cleanupFns.push(() => document.removeEventListener('motion-scroll-idle', onScrollIdle));

      // 切后台立即停帧
      const onVisChange = () => {
        if (document.hidden) {
          if (this.animId) {
            cancelAnimationFrame(this.animId);
            this.animId = null;
          }
        } else if (this.active && !document.documentElement.classList.contains('motion-scrolling') && this.needsLoop()) {
          this.lastTs = performance.now();
          this.schedule();
        }
      };
      document.addEventListener('visibilitychange', onVisChange);
      this.cleanupFns.push(() => document.removeEventListener('visibilitychange', onVisChange));
    }

    schedule() {
      if (this.animId || !this.active) return;
      this.animId = requestAnimationFrame(this._boundTick);
    }

    spawnTrailParticle(x, y, vx, vy, speed) {
      const slot = this.trailPool[this.trailCursor];
      this.trailCursor = (this.trailCursor + 1) % this.POOL_SIZE;
      if (!slot.active) this.activeTrailCount++;

      const fast = speed >= 460;
      const r = Math.random();
      let kind = 0;
      if (fast) {
        if (r < 0.34) kind = 2; // ❄ 六角雪晶
        else if (r < 0.68) kind = 3; // ✦ 四芒金星
        else kind = r < 0.85 ? 0 : 1;
      } else {
        kind = r < 0.58 ? 0 : (r < 0.88 ? 1 : 3);
      }

      slot.active = true;
      slot.kind = kind;
      slot.x = x + (Math.random() - 0.5) * 6;
      slot.y = y + (Math.random() - 0.5) * 6;
      slot.vx = vx * 0.045 + (Math.random() - 0.5) * 20;
      slot.vy = vy * 0.035 + 14 + Math.random() * 18;
      slot.life = 0;
      slot.maxLife = kind >= 2 ? (0.62 + Math.random() * 0.2) : (0.48 + Math.random() * 0.22);
      slot.size = kind === 2 ? (9 + Math.random() * 4) : (kind === 3 ? (7 + Math.random() * 3.5) : (2.6 + Math.random() * 1.6));
      slot.rot = Math.random() * Math.PI * 2;
      slot.rotVel = (Math.random() - 0.5) * (kind === 2 ? 2.6 : 1.6);
    }

    brushLightrope(p) {
      if (!this.headerRect || !this.bulbs.length) return;
      const hr = this.headerRect;
      const ropeViewportY = (hr.topDoc + hr.height) - window.scrollY;
      if (Math.abs(p.y - ropeViewportY) > 46) return;

      const ptrDocX = p.x + window.scrollX;
      if (ptrDocX < hr.left - 12 || ptrDocX > hr.left + hr.width + 12) return;

      const idx = Math.floor((ptrDocX - hr.innerLeft) / hr.bulbPitch);
      if (idx < -1 || idx > this.bulbs.length) return;

      const clampedVx = Math.max(-750, Math.min(750, p.vx));
      const baseImpulse = clampedVx * 0.085;
      if (Math.abs(baseImpulse) < 1.2) return;

      const weights = [
        [0, 1.0, 1.4],
        [-1, 0.55, 1.24],
        [1, 0.55, 1.24],
        [-2, 0.24, 1.12],
        [2, 0.24, 1.12]
      ];
      for (let i = 0; i < weights.length; i++) {
        const bi = idx + weights[i][0];
        if (bi < 0 || bi >= this.bulbs.length) continue;
        const b = this.bulbs[bi];
        if (!b.dirty) {
          b.dirty = true;
          this.activeBulbCount++;
        }
        b.vel = Math.max(-135, Math.min(135, b.vel + baseImpulse * weights[i][1]));
        if (weights[i][2] > b.glow) b.glow = weights[i][2];
      }
    }

    tick(now) {
      this.animId = null;
      if (!this.active || document.hidden) return;
      if (document.documentElement.classList.contains('motion-scrolling')) return;

      // 首帧与滚动恢复强制钳制 dt <= 0.033，彻底杜绝雪花瞬移
      const dt = this.lastTs ? Math.min(Math.max((now - this.lastTs) / 1000, 0.001), 0.033) : 0.016;
      this.lastTs = now;

      const p = this.pointer;
      const cursorEnabled = this.canUseCursorMagic();

      // 1. 消费指针采样：尾迹发射 + 串灯拂动 + 流体拨雪准备
      let wakeActive = false;
      if (cursorEnabled && p.dirty) {
        this.brushLightrope(p);
        if (!p.overInput) {
          const stepDist = p.lastEmitX > -9000 ? Math.hypot(p.x - p.lastEmitX, p.y - p.lastEmitY) : 999;
          if (stepDist >= 6 && now - p.lastEmitTs >= 24) {
            this.spawnTrailParticle(p.x, p.y, p.vx, p.vy, p.speed);
            p.lastEmitX = p.x;
            p.lastEmitY = p.y;
            p.lastEmitTs = now;
          }
        }
        wakeActive = p.speed > 20;
        p.dirty = false;
      }

      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;

      // 2. 双频林间阵风 + 三层景深飘雪 + 110px 流体尾流拨雪（绘于背景层 #festivalSkinCanvas）
      if (ctx && this.motionPref.snow && this.flakes.length > 0) {
        ctx.clearRect(0, 0, w, h);
        const gustWind = 24 * Math.sin(0.0007 * now) + 15 * Math.cos(0.0019 * now);
        const windBlend = 1 - Math.exp(-3.7 * dt);
        const wakeDecay = Math.exp(-3.2 * dt);
        const softSprite = this.sprites.softSnow;
        const crystalSprite = this.sprites.crystalA;

        for (let i = 0; i < this.flakes.length; i++) {
          const f = this.flakes[i];
          const targetVx = gustWind * f.windScale + Math.sin(now * 0.001 * f.swayFreq + f.swayPhase) * f.swayAmp;
          f.vx += (targetVx - f.vx) * windBlend;

          if (wakeActive) {
            const dx = f.x - p.x;
            const dy = f.y - p.y;
            const distSq = dx * dx + dy * dy;
            if (distSq < 12100 && distSq > 1) { // 110px 半径
              const dist = Math.sqrt(distSq);
              const falloff = 1 - dist / 110;
              const radialForce = 140 * falloff;
              // 70% 顺指针速度曳力 + 30% 径向柔和推力
              f.wakeVx += (p.vx * 0.24 * 0.7 + (dx / dist) * radialForce * 0.3) * falloff * dt * 16;
              f.wakeVy += (p.vy * 0.24 * 0.7 + ((dy / dist) * radialForce - 24) * 0.3) * falloff * dt * 16;
              f.wakeVx = Math.max(-240, Math.min(240, f.wakeVx));
              f.wakeVy = Math.max(-180, Math.min(180, f.wakeVy));
            }
          }

          f.wakeVx *= wakeDecay;
          f.wakeVy *= wakeDecay;

          f.x += (f.vx + f.wakeVx) * dt;
          f.y += (f.vy + f.wakeVy) * dt;

          if (f.y > h + 20) {
            f.y = -18;
            f.x = Math.random() * w;
            f.wakeVx = 0;
            f.wakeVy = 0;
          }
          if (f.x > w + 22) f.x = -20;
          else if (f.x < -22) f.x = w + 20;

          if (f.layer === 2) {
            f.rot += f.rotVel * dt;
            f.tumblePhi += f.tumbleVel * dt;
            const cosPhi = Math.cos(f.tumblePhi);
            const scaleX = (cosPhi >= 0 ? 1 : -1) * Math.max(0.24, Math.abs(cosPhi));
            ctx.save();
            ctx.translate(f.x, f.y);
            ctx.rotate(f.rot);
            ctx.scale(scaleX, 1);
            ctx.globalAlpha = f.alpha * (0.76 + 0.24 * Math.abs(cosPhi));
            ctx.drawImage(crystalSprite, -f.size / 2, -f.size / 2, f.size, f.size);
            ctx.restore();
          } else {
            ctx.globalAlpha = f.alpha;
            ctx.drawImage(softSprite, f.x - f.size, f.y - f.size, f.size * 2, f.size * 2);
          }
        }
        ctx.globalAlpha = 1;
      }

      // 3. 前景轻量非交互画布（#festivalCursorCanvas）雪晶星尘尾迹渲染（定长对象池，不遮字、不被卡片遮挡）
      const tCtx = this.trailCtx || ctx;
      if (tCtx && (this.activeTrailCount > 0 || this.trailHasPixels)) {
        if (tCtx === this.trailCtx) {
          tCtx.clearRect(0, 0, w, h);
        }
        let drawnAny = false;
        if (this.activeTrailCount > 0) {
          const drag = Math.exp(-2.8 * dt);
          for (let i = 0; i < this.POOL_SIZE; i++) {
            const tp = this.trailPool[i];
            if (!tp.active) continue;

            tp.life += dt;
            if (tp.life >= tp.maxLife) {
              tp.active = false;
              this.activeTrailCount = Math.max(0, this.activeTrailCount - 1);
              continue;
            }

            tp.vx *= drag;
            tp.x += tp.vx * dt;
            tp.y += tp.vy * dt;
            tp.rot += tp.rotVel * dt;

            const progress = tp.life / tp.maxLife;
            const alpha = progress < 0.2 ? (progress / 0.2) : (1 - (progress - 0.2) / 0.8);
            const scale = 0.7 + 0.45 * Math.sin(progress * Math.PI);

            tCtx.save();
            tCtx.globalAlpha = Math.max(0, Math.min(0.84, alpha * 0.84));
            tCtx.translate(tp.x, tp.y);
            if (tp.kind === 2) {
              tCtx.rotate(tp.rot);
              const s = tp.size * scale;
              tCtx.drawImage(this.sprites.trailCrystal || this.sprites.crystalA, -s / 2, -s / 2, s, s);
            } else if (tp.kind === 3) {
              tCtx.rotate(tp.rot * 0.5);
              const s = tp.size * scale;
              tCtx.drawImage(this.sprites.sparkle, -s / 2, -s / 2, s, s);
            } else {
              const spr = tp.kind === 0 ? this.sprites.goldDust : (this.sprites.frostDust || this.sprites.softSnow);
              const r = tp.size * scale;
              tCtx.drawImage(spr, -r, -r, r * 2, r * 2);
            }
            tCtx.restore();
            drawnAny = true;
          }
        }
        this.trailHasPixels = drawnAny;
      }

      // 4. 顶栏串灯阻尼单摆更新（收敛即停写）
      if (this.activeBulbCount > 0) {
        const velDamp = Math.exp(-3.4 * dt);
        const glowDecay = Math.exp(-5.5 * dt);
        for (let i = 0; i < this.bulbs.length; i++) {
          const b = this.bulbs[i];
          if (!b.dirty) continue;

          const acc = -28 * b.angle;
          b.vel = (b.vel + acc * dt) * velDamp;
          b.angle += b.vel * dt;
          if (b.angle > 14) {
            b.angle = 14;
            if (b.vel > 0) b.vel *= -0.35;
          } else if (b.angle < -14) {
            b.angle = -14;
            if (b.vel < 0) b.vel *= -0.35;
          }
          b.glow = 1 + (b.glow - 1) * glowDecay;

          if (Math.abs(b.angle) < 0.04 && Math.abs(b.vel) < 0.04 && Math.abs(b.glow - 1) < 0.008) {
            b.angle = 0;
            b.vel = 0;
            b.glow = 1;
            b.dirty = false;
            this.activeBulbCount = Math.max(0, this.activeBulbCount - 1);
            b.el.style.setProperty('--swing-deg', '0deg');
            b.el.style.setProperty('--glow-boost', '1');
          } else {
            b.el.style.setProperty('--swing-deg', `${b.angle.toFixed(2)}deg`);
            b.el.style.setProperty('--glow-boost', b.glow.toFixed(3));
          }
        }
      }

      if (this.needsLoop() && !document.hidden) {
        this.schedule();
      }
    }
  }

  const petalEngine = new OsmanthusPetalEngine();
  const christmasEngine = new ChristmasMotionTicker();

  // ===== 4.5 中秋全站沉浸夜景背景管理 (完整保留) =====
  function ensureBackdrop() {
    let backdrop = document.getElementById('midautumnBgBackdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'midautumnBgBackdrop';
      backdrop.className = 'midautumn-bg-backdrop';
      backdrop.setAttribute('aria-hidden', 'true');
      backdrop.innerHTML = `
        <div class="midautumn-sky-glow"></div>
        <div class="midautumn-scenic-art"></div>
        <div class="midautumn-celestial-moon">
          <div class="moon-disk"></div>
          <div class="moon-halo"></div>
          <div class="moon-wisp"></div>
        </div>
        <div class="midautumn-side-branch-left"></div>
        <div class="midautumn-side-branch-right"></div>
        <div class="midautumn-starfield"></div>
        <div class="midautumn-clouds"></div>
        <div class="midautumn-water-waves"></div>
        <div class="midautumn-fireflies">
          <span class="firefly f1"></span>
          <span class="firefly f2"></span>
          <span class="firefly f3"></span>
          <span class="firefly f4"></span>
          <span class="firefly f5"></span>
          <span class="firefly f6"></span>
        </div>
      `;
      if (document.body && document.body.prepend) {
        document.body.prepend(backdrop);
      } else if (document.body) {
        document.body.appendChild(backdrop);
      }
    }
  }

  function removeBackdrop() {
    const backdrop = document.getElementById('midautumnBgBackdrop');
    if (backdrop && backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
  }

  // ===== 4.6 圣诞外层雪松壁炉夜幕 + 顶栏串灯/摆件 + 大卡片积雪星芒管理 =====
  let snowGlintObserver = null;

  function ensureChristmasBackdrop() {
    if (isMemesPipDoc()) return;
    let backdrop = document.getElementById('christmasBgBackdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'christmasBgBackdrop';
      backdrop.className = 'christmas-bg-backdrop';
      backdrop.setAttribute('aria-hidden', 'true');
      backdrop.innerHTML = `
        <div class="christmas-scenic-art"></div>
        <div class="christmas-hearth-glow">
          <div class="hearth-wave-slow"></div>
          <div class="hearth-wave-mid"></div>
        </div>
        <div class="christmas-starfield"></div>
        <div class="christmas-side-bough-left"></div>
        <div class="christmas-side-bough-right"></div>
      `;
      if (document.body && document.body.prepend) {
        document.body.prepend(backdrop);
      } else if (document.body) {
        document.body.appendChild(backdrop);
      }
    }
  }

  function removeChristmasBackdrop() {
    const backdrop = document.getElementById('christmasBgBackdrop');
    if (backdrop && backdrop.parentNode) {
      backdrop.parentNode.removeChild(backdrop);
    }
  }

  function updateHeaderLightropeCount(header) {
    const rope = header && header.querySelector('.christmas-lightrope');
    if (!rope) return;
    const width = header.clientWidth || 960;
    const targetCount = Math.max(12, Math.min(26, Math.floor((width - 44) / 48)));
    if (rope.children.length === targetCount) return;

    const frag = document.createDocumentFragment();
    for (let i = 0; i < targetCount; i++) {
      const li = document.createElement('li');
      li.className = 'christmas-bulb';
      li.dataset.bulbIdx = String(i);
      li.innerHTML = '<span class="bulb-cap"></span><span class="bulb-halo"></span><span class="bulb-body"></span>';
      frag.appendChild(li);
    }
    rope.replaceChildren(frag);
  }

  function ensureChristmasHeaderOrnament() {
    if (isMemesPipDoc()) return;
    const header = document.querySelector('.header, .banner, .masthead');
    if (!header) return;

    let ornament = header.querySelector('.christmas-header-ornament');
    if (!ornament) {
      ornament = document.createElement('div');
      ornament.className = 'christmas-header-ornament';
      ornament.setAttribute('aria-hidden', 'true');
      ornament.innerHTML = `
        <img src="${CHRISTMAS_ASSET_BASE}/pine_bough.webp?v=1" alt="" class="ornament-pine-bough" decoding="async">
        <img src="${CHRISTMAS_ASSET_BASE}/hearth_ornament.webp?v=1" alt="" class="ornament-hearth" decoding="async">
      `;
      header.appendChild(ornament);
    }

    let rope = header.querySelector('.christmas-lightrope');
    if (!rope) {
      rope = document.createElement('ul');
      rope.className = 'christmas-lightrope';
      rope.setAttribute('aria-hidden', 'true');
      header.appendChild(rope);
    }
    updateHeaderLightropeCount(header);
  }

  function removeChristmasHeaderOrnament() {
    document.querySelectorAll('.christmas-header-ornament, .christmas-lightrope').forEach(el => {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }

  function attachSnowGlintsToTargets() {
    if (isMemesPipDoc()) return;
    const targets = document.querySelectorAll('.controls-card, .player-card, .feature .card');
    targets.forEach(card => {
      if (card.querySelector('.christmas-snow-glints')) return;
      const glints = document.createElement('div');
      glints.className = 'christmas-snow-glints';
      glints.setAttribute('aria-hidden', 'true');
      glints.innerHTML =
        '<span class="snow-glint g1">✦</span>' +
        '<span class="snow-glint g2">✦</span>' +
        '<span class="snow-glint g3">✦</span>' +
        '<span class="snow-glint g4">✦</span>' +
        '<span class="snow-glint g5">✦</span>' +
        '<span class="snow-glint g6">✦</span>';
      card.appendChild(glints);
    });
  }

  function ensureChristmasSnowGlints() {
    attachSnowGlintsToTargets();
    const randomCardHost = document.getElementById('random-card');
    if (randomCardHost && !snowGlintObserver && typeof MutationObserver === 'function') {
      snowGlintObserver = new MutationObserver(() => {
        if (getActiveSkinId() === 'christmas') attachSnowGlintsToTargets();
      });
      snowGlintObserver.observe(randomCardHost, { childList: true });
    }
  }

  function removeChristmasSnowGlints() {
    if (snowGlintObserver) {
      try { snowGlintObserver.disconnect(); } catch (e) {}
      snowGlintObserver = null;
    }
    document.querySelectorAll('.christmas-snow-glints').forEach(el => {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }

  // ===== 5. 中秋顶栏/横幅玉兔金桂微饰件管理 =====
  function ensureHeaderOrnament() {
    const header = document.querySelector('.header') || document.querySelector('.banner');
    if (!header) return;

    let ornament = header.querySelector('.midautumn-header-ornament');
    if (!ornament) {
      ornament = document.createElement('div');
      ornament.className = 'midautumn-header-ornament';
      ornament.setAttribute('aria-hidden', 'true');
      ornament.innerHTML = `
        <img src="${ASSET_BASE}/rabbit.webp" alt="" aria-hidden="true" class="ornament-rabbit" decoding="async">
        <img src="${ASSET_BASE}/branch.webp" alt="" aria-hidden="true" class="ornament-branch" decoding="async">
      `;
      header.appendChild(ornament);
    }
  }

  function removeHeaderOrnament() {
    const ornaments = document.querySelectorAll('.midautumn-header-ornament');
    ornaments.forEach(el => el.parentNode?.removeChild(el));
  }

  // ===== 5.5 唯一互动彩蛋：点歌与烂梗复制「圣诞袜信笺」+ Top Layer 星尘粒子 =====
  const lastPointerDown = { x: 0, y: 0, ts: 0 };
  let festivalToastEl = null;
  let festivalToastTimer = null;
  let festivalToastHideTimer = null;
  let burstLayerEl = null;
  let activeBurstParticles = 0;

  document.addEventListener('pointerdown', (e) => {
    lastPointerDown.x = e.clientX;
    lastPointerDown.y = e.clientY;
    lastPointerDown.ts = performance.now();
  }, { passive: true, capture: true });

  function getOrCreateBurstLayer() {
    if (burstLayerEl && burstLayerEl.isConnected) return burstLayerEl;
    let el = document.getElementById('xslChristmasBurstLayer');
    if (!el) {
      el = document.createElement('div');
      el.id = 'xslChristmasBurstLayer';
      el.setAttribute('aria-hidden', 'true');
      el.setAttribute('popover', 'manual');
      document.body.appendChild(el);
    }
    burstLayerEl = el;
    return el;
  }

  function spawnChristmasCopyBurst(x, y) {
    if (prefersReducedMotion()) return;
    if (!document.body) return;

    const layer = getOrCreateBurstLayer();
    if (typeof layer.showPopover === 'function') {
      try {
        if (!layer.matches(':popover-open')) layer.showPopover();
      } catch (e) {}
    }

    const count = 10 + Math.floor(Math.random() * 5); // 10~14 颗
    const colors = ['#d4af37', '#f2dc9b', '#fffdf5', '#e5c158', '#9e2a2b'];

    for (let i = 0; i < count; i++) {
      const node = document.createElement('span');
      node.className = 'xmas-copy-particle';
      const isSnow = i % 2 === 0;
      node.innerHTML = isSnow ? BURST_SNOW_SVG : BURST_SPARKLE_SVG;
      node.style.color = colors[i % colors.length];
      layer.appendChild(node);
      activeBurstParticles++;

      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.48;
      const dist = 34 + Math.random() * 44;
      const dx = Math.cos(angle) * dist;
      const dy = Math.sin(angle) * dist - 18;
      const rot = (Math.random() - 0.5) * 260;
      const duration = 550 + Math.random() * 200; // 550~750ms
      const scaleMid = 0.85 + Math.random() * 0.45;

      const cleanup = () => {
        if (node.parentNode) node.parentNode.removeChild(node);
        activeBurstParticles = Math.max(0, activeBurstParticles - 1);
        if (activeBurstParticles === 0 && layer && typeof layer.hidePopover === 'function') {
          try {
            if (layer.matches(':popover-open')) layer.hidePopover();
          } catch (e) {}
        }
      };

      if (typeof node.animate === 'function') {
        const anim = node.animate(
          [
            { transform: `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%) scale(0.25) rotate(0deg)`, opacity: 0.95 },
            { transform: `translate3d(${x + dx * 0.55}px, ${y + dy * 0.55}px, 0) translate(-50%, -50%) scale(${scaleMid.toFixed(2)}) rotate(${(rot * 0.55).toFixed(1)}deg)`, opacity: 1, offset: 0.36 },
            { transform: `translate3d(${x + dx}px, ${y + dy + 16}px, 0) translate(-50%, -50%) scale(0.15) rotate(${rot.toFixed(1)}deg)`, opacity: 0 }
          ],
          {
            duration,
            easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
            fill: 'forwards'
          }
        );
        anim.onfinish = cleanup;
        anim.oncancel = cleanup;
      } else {
        setTimeout(cleanup, duration);
      }
    }
  }

  function fillChristmasLetterContent(el, message) {
    el.classList.add('is-christmas-letter');
    el.textContent = '';

    const badge = document.createElement('span');
    badge.className = 'xmas-letter-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.innerHTML = STOCKING_BADGE_SVG;

    const text = document.createElement('span');
    text.className = 'xmas-letter-text';
    text.textContent = String(message || '已复制');

    el.appendChild(badge);
    el.appendChild(text);
  }

  function showStandaloneFestivalToast(message, duration = 2200) {
    if (!document.body) return;
    if (!festivalToastEl || !festivalToastEl.isConnected) {
      let el = document.getElementById('xslFestivalToast');
      if (!el) {
        el = document.createElement('div');
        el.id = 'xslFestivalToast';
        el.className = 'xsl-festival-toast';
        el.setAttribute('popover', 'manual');
        if (document.getElementById('feedback')) {
          // 烂梗库已有 #feedback role="status" 播报，视觉信笺不重复打扰读屏器
          el.setAttribute('aria-hidden', 'true');
        } else {
          el.setAttribute('role', 'status');
          el.setAttribute('aria-live', 'polite');
        }
        document.body.appendChild(el);
      }
      festivalToastEl = el;
    }

    fillChristmasLetterContent(festivalToastEl, message);

    clearTimeout(festivalToastTimer);
    clearTimeout(festivalToastHideTimer);

    if (typeof festivalToastEl.showPopover === 'function') {
      try {
        if (!festivalToastEl.matches(':popover-open')) festivalToastEl.showPopover();
      } catch (e) {}
    }
    festivalToastEl.classList.add('show');

    festivalToastTimer = setTimeout(() => {
      if (!festivalToastEl) return;
      festivalToastEl.classList.remove('show');
      if (typeof festivalToastEl.hidePopover === 'function') {
        festivalToastHideTimer = setTimeout(() => {
          if (festivalToastEl && !festivalToastEl.classList.contains('show')) {
            try {
              if (festivalToastEl.matches(':popover-open')) festivalToastEl.hidePopover();
            } catch (e) {}
          }
        }, 260);
      }
    }, duration);
  }

  function resolveCopyOrigin(anchor) {
    const now = performance.now();
    if (lastPointerDown.ts > 0 && now - lastPointerDown.ts < 850) {
      return { x: lastPointerDown.x, y: lastPointerDown.y };
    }
    const target = (anchor && typeof anchor.getBoundingClientRect === 'function')
      ? anchor
      : (document.activeElement && document.activeElement !== document.body ? document.activeElement : null);
    if (target && typeof target.getBoundingClientRect === 'function') {
      const r = target.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
    }
    return { x: window.innerWidth / 2, y: Math.max(80, window.innerHeight - 120) };
  }

  function celebrateCopy(options = {}) {
    const { message = '已复制', toastEl = null, anchor = null, doc = document } = options || {};
    if (getActiveSkinId() !== 'christmas') return false;
    if (doc && doc !== document) return false;
    if (isMemesPipDoc()) return false;

    if (toastEl) {
      fillChristmasLetterContent(toastEl, message);
    } else {
      showStandaloneFestivalToast(message);
    }

    const origin = resolveCopyOrigin(anchor);
    spawnChristmasCopyBurst(origin.x, origin.y);
    return true;
  }

  // ===== 6. 节日皮肤开关小按钮与 Popover 选择面板 =====
  let popoverEl = null;
  let popoverAnchorBtn = null;
  let popoverBuilt = false;
  let popoverCloseTimer = null;

  function clearPopoverCloseTimer() {
    if (popoverCloseTimer) {
      clearTimeout(popoverCloseTimer);
      popoverCloseTimer = null;
    }
  }

  function syncTriggerAriaExpanded(isOpen) {
    const val = isOpen ? 'true' : 'false';
    const btns = [popoverAnchorBtn, document.getElementById('festivalSkinBtn')].filter(Boolean);
    btns.forEach((btn) => {
      btn.setAttribute('aria-haspopup', 'menu');
      btn.setAttribute('aria-expanded', val);
      btn.setAttribute('aria-controls', 'festivalSkinPopover');
    });
  }

  function ensureSkinButtons() {
    if (isMemesPipDoc()) return;
    // 1. 桌面端入口定位：主站/烂梗库 .header-actions 或 按钮墙 .banner-top
    const desktopActions = document.querySelector('.header-actions') || document.querySelector('.banner-top');
    let dBtn = document.getElementById('festivalSkinBtn');
    if (!dBtn && desktopActions) {
      dBtn = document.createElement('button');
      dBtn.id = 'festivalSkinBtn';
      dBtn.className = 'skin-switch-btn';
      dBtn.type = 'button';
      dBtn.title = '节日皮肤切换';
      dBtn.innerHTML = `
        <span class="skin-switch-icon" aria-hidden="true">🌿</span>
        <span class="skin-switch-label">皮肤</span>
        <span class="skin-switch-badge">常态</span>
      `;
      desktopActions.appendChild(dBtn);
    }
    if (dBtn) {
      dBtn.setAttribute('aria-haspopup', 'menu');
      dBtn.setAttribute('aria-controls', 'festivalSkinPopover');
      if (!dBtn.hasAttribute('aria-expanded')) {
        dBtn.setAttribute('aria-expanded', 'false');
      }
    }
    if (dBtn && !dBtn.dataset.bound) {
      dBtn.dataset.bound = '1';
      dBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleSkinPopover(dBtn);
      });
    }

    // 2. 手机端整站不启用皮肤，移除任何残留手机端入口按钮
    const staleMobileBtn = document.getElementById('mobileFestivalSkinBtn');
    if (staleMobileBtn) staleMobileBtn.remove();

    updateSkinButtonsUI();
  }

  function updateSkinButtonsUI() {
    const activeSkin = getActiveSkinId();
    const pref = getPreference();
    const isMid = (activeSkin === 'midautumn');
    const isXmas = (activeSkin === 'christmas');

    const btns = [
      document.getElementById('festivalSkinBtn')
    ].filter(Boolean);

    btns.forEach(btn => {
      const icon = btn.querySelector('.skin-switch-icon');
      const label = btn.querySelector('.skin-switch-label');
      const badge = btn.querySelector('.skin-switch-badge');

      if (isXmas) {
        if (icon) icon.innerHTML = LUCIDE_TREE_PINE_SVG;
        if (label) label.textContent = '圣诞';
        if (badge) {
          badge.textContent = pref === 'auto' ? '节气' : '开启';
          badge.hidden = false;
        }
        btn.classList.add('active');
        btn.title = '节日皮肤切换';
        btn.setAttribute('aria-label', '当前皮肤：圣诞·雪松暖冬');
      } else if (isMid) {
        if (icon) icon.textContent = '🥮';
        if (label) label.textContent = '中秋';
        if (badge) {
          badge.textContent = pref === 'auto' ? '节气' : '开启';
          badge.hidden = false;
        }
        btn.classList.add('active');
        btn.title = '节日皮肤切换';
        btn.setAttribute('aria-label', '当前皮肤：中秋·月满桂香');
      } else {
        const lightingMeta = hasLightingV2() &&
          window.XSLLighting &&
          typeof window.XSLLighting.getTriggerMeta === 'function'
          ? window.XSLLighting.getTriggerMeta()
          : null;
        if (lightingMeta) {
          const rawLabel = lightingMeta.label || '光影';
          const badgeText = lightingMeta.badge !== undefined
            ? lightingMeta.badge
            : (lightingMeta.phaseLabel && !rawLabel.includes(lightingMeta.phaseLabel)
              ? lightingMeta.phaseLabel
              : '');
          if (icon) icon.textContent = lightingMeta.icon || '🌿';
          if (label) label.textContent = rawLabel;
          if (badge) {
            badge.textContent = badgeText;
            badge.hidden = !badgeText;
          }
          btn.classList.remove('active');
          btn.title = lightingMeta.title || '光影与皮肤中心';
          btn.setAttribute('aria-label', lightingMeta.ariaLabel || lightingMeta.title || `当前光影：${rawLabel}`);
        } else {
          if (icon) icon.textContent = '🌿';
          if (label) label.textContent = '皮肤';
          if (badge) {
            badge.textContent = '常态';
            badge.hidden = false;
          }
          btn.classList.remove('active');
          btn.title = '节日皮肤切换';
          btn.setAttribute('aria-label', '当前皮肤：常态·绿意森林');
        }
      }
    });

    // 联动 workshop weather-ambience 面板开关（如果存在）
    const wsToggle = document.getElementById('midautumnSkinToggle');
    const wsTag = document.getElementById('midautumnStatusTag');
    if (wsToggle) wsToggle.checked = isMid;
    if (wsTag) {
      wsTag.textContent = isMid ? '已开启' : (isMidAutumnPeriod() ? '佳节开启' : '已停用');
    }
  }

  function ensurePopoverMenu() {
    if (popoverEl) return popoverEl;

    popoverEl = document.createElement('div');
    popoverEl.id = 'festivalSkinPopover';
    popoverEl.className = 'skin-popover-menu';
    popoverEl.setAttribute('role', 'dialog');
    popoverEl.setAttribute('aria-label', hasLightingV2() ? '光影与皮肤中心' : '节日皮肤与主题选择');

    document.body.appendChild(popoverEl);
    buildPopoverDom();
    renderPopoverContent();

    popoverEl.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    popoverEl.addEventListener('keydown', (e) => {
      if (!popoverEl.classList.contains('open')) return;
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      const items = Array.from(
        popoverEl.querySelectorAll('.lighting-phase-btn, .lighting-motion-toggle, .skin-option-item, .skin-motion-toggle')
      ).filter((el) => {
        if (el.hidden || el.disabled) return false;
        const sec = el.closest && el.closest('.skin-motion-section, .lighting-popover-slot');
        return !(sec && sec.hidden);
      });
      if (!items.length) return;
      const idx = items.indexOf(document.activeElement);
      let nextIdx = 0;
      if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = items.length - 1;
      else if (e.key === 'ArrowDown') nextIdx = idx < 0 ? 0 : (idx + 1) % items.length;
      else if (e.key === 'ArrowUp') nextIdx = idx <= 0 ? items.length - 1 : idx - 1;
      e.preventDefault();
      if (items[nextIdx] && typeof items[nextIdx].focus === 'function') {
        items[nextIdx].focus({ preventScroll: true });
      }
    });

    document.addEventListener('click', (e) => {
      if (popoverEl && popoverEl.classList.contains('open')) {
        if (!popoverEl.contains(e.target) && !(e.target && e.target.closest && e.target.closest('.skin-switch-btn'))) {
          closeSkinPopover(false);
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popoverEl && popoverEl.classList.contains('open')) {
        e.preventDefault();
        e.stopPropagation();
        closeSkinPopover(true);
      }
    }, true);

    return popoverEl;
  }

  function buildPopoverDom() {
    if (!popoverEl || popoverBuilt) return;
    popoverBuilt = true;

    const lightingEnabled = hasLightingV2();
    const popoverTitle = lightingEnabled ? '✨ 光影与皮肤中心' : '✨ 节日皮肤与氛围';
    const lightingSlotMarkup = lightingEnabled
      ? '<div class="lighting-popover-slot" id="lightingPopoverSlot"></div><div class="skin-section-label">节日与主题皮肤</div>'
      : '';

    popoverEl.innerHTML = `
      <div class="skin-popover-header">
        <span class="skin-popover-title">${popoverTitle}</span>
        <button type="button" class="skin-popover-close" id="skinPopoverCloseBtn" title="关闭" aria-label="关闭">✕</button>
      </div>
      ${lightingSlotMarkup}
      <div class="skin-option-list" role="menu" aria-label="皮肤切换列表">
        <button type="button" class="skin-option-item" role="menuitemradio" aria-checked="false" data-skin-target="christmas">
          <span class="skin-option-icon" aria-hidden="true">🎄</span>
          <div class="skin-option-info">
            <div class="skin-option-name">
              <span>圣诞 · 雪松暖冬</span>
              <span class="skin-option-badge">冬日限定</span>
            </div>
            <div class="skin-option-desc">雪松夜幕 · 暖炉飘雪 · 拂灯生辉</div>
          </div>
        </button>

        <button type="button" class="skin-option-item" role="menuitemradio" aria-checked="false" data-skin-target="midautumn">
          <span class="skin-option-icon" aria-hidden="true">🥮</span>
          <div class="skin-option-info">
            <div class="skin-option-name">
              <span>中秋 · 月满桂香</span>
              <span class="skin-option-badge">佳节限定</span>
            </div>
            <div class="skin-option-desc">月满水乡 · 桂雨玉兔 · 沉浸夜色</div>
          </div>
        </button>

        <button type="button" class="skin-option-item" role="menuitemradio" aria-checked="false" data-skin-target="default">
          <span class="skin-option-icon" aria-hidden="true">🌿</span>
          <div class="skin-option-info">
            <div class="skin-option-name">
              <span>常态 · 绿意森林</span>
            </div>
            <div class="skin-option-desc">经典小松绿，通透轻盈护眼</div>
          </div>
        </button>

        <button type="button" class="skin-option-item" role="menuitemradio" aria-checked="false" data-skin-target="auto">
          <span class="skin-option-icon" aria-hidden="true">⚙️</span>
          <div class="skin-option-info">
            <div class="skin-option-name">
              <span>随节气自然启用</span>
              <span class="skin-option-badge" data-auto-badge>日常保持常态</span>
            </div>
            <div class="skin-option-desc">圣诞 12.20~12.28 / 中秋前后六天自动启用</div>
          </div>
        </button>
      </div>
      <div class="skin-motion-section" role="group" aria-label="圣诞动效独立开关" hidden>
        <div class="skin-motion-label">氛围动效开关</div>
        <div class="skin-motion-toggles">
          <button type="button" class="skin-motion-toggle" data-motion-key="snow" aria-pressed="true">
            <span class="skin-motion-toggle-icon" aria-hidden="true">❄️</span>
            <span>景深飘雪</span>
          </button>
          <button type="button" class="skin-motion-toggle" data-motion-key="cursor" aria-pressed="true">
            <span class="skin-motion-toggle-icon" aria-hidden="true">✨</span>
            <span>鼠标灵动</span>
          </button>
        </div>
      </div>
      <div class="skin-popover-footer">
        支持跨标签同步 · 动效可独立随时开关
      </div>
    `;

    const closeBtn = popoverEl.querySelector('#skinPopoverCloseBtn');
    if (closeBtn) {
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeSkinPopover(true);
      });
    }

    popoverEl.querySelectorAll('.skin-option-item').forEach(item => {
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        clearPopoverCloseTimer();
        const target = item.getAttribute('data-skin-target');
        setPreference(target, { useTransition: true });
        renderPopoverContent();
        if (target !== 'christmas') {
          popoverCloseTimer = setTimeout(() => {
            popoverCloseTimer = null;
            closeSkinPopover(true);
          }, 220);
        }
      });
    });

    popoverEl.querySelectorAll('.skin-motion-toggle').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        clearPopoverCloseTimer();
        const key = btn.getAttribute('data-motion-key');
        const current = getMotionPref();
        if (key === 'snow') {
          setMotionPref({ snow: !current.snow });
        } else if (key === 'cursor') {
          setMotionPref({ cursor: !current.cursor });
        }
      });
    });

    if (lightingEnabled) {
      const slot = popoverEl.querySelector('#lightingPopoverSlot');
      if (slot) {
        window.dispatchEvent(new CustomEvent('xsl-skin-popover-ready', {
          detail: { popover: popoverEl, slot }
        }));
      }
    }
  }

  function positionSkinPopover(anchorBtn) {
    if (!popoverEl || !anchorBtn || typeof anchorBtn.getBoundingClientRect !== 'function') return;
    const rect = anchorBtn.getBoundingClientRect();
    const isMobile = isMobileViewport();
    const hasLightingSlot = !!(popoverEl.querySelector && popoverEl.querySelector('#lightingPopoverSlot'));
    const measuredW = popoverEl.offsetWidth || 0;
    const popW = measuredW > 0 ? measuredW : (hasLightingSlot ? 316 : 290);
    const measuredH = popoverEl.offsetHeight || 0;
    const estH = measuredH > 0
      ? measuredH
      : (hasLightingSlot ? 470 : (getActiveSkinId() === 'christmas' ? 416 : 340));

    if (isMobile) {
      const left = Math.max(10, (window.innerWidth - popW) / 2);
      popoverEl.style.left = `${left}px`;
      popoverEl.style.top = `${Math.max(10, Math.min(rect.bottom + 8, window.innerHeight - estH - 10))}px`;
    } else {
      let left = rect.right - popW;
      if (left < 10) left = 10;
      if (left + popW > window.innerWidth - 10) left = window.innerWidth - popW - 10;
      const top = Math.max(10, Math.min(rect.bottom + 8, window.innerHeight - estH - 12));
      popoverEl.style.left = `${left}px`;
      popoverEl.style.top = `${top}px`;
    }
    popoverEl.style.transform = '';
  }

  function renderPopoverContent() {
    if (!popoverEl) return;
    if (!popoverBuilt) buildPopoverDom();

    const pref = getPreference();
    const activeSkin = getActiveSkinId();
    const inXmas = isChristmasPeriod();
    const inMid = isMidAutumnPeriod();
    const autoBadge = inXmas ? '圣诞期生效' : (inMid ? '中秋期生效' : '日常保持常态');
    const motionPref = getMotionPref();

    // 原地更新属性与类名，绝不销毁重写 DOM 节点（避免卸掉 e.target 或丢失键盘焦点）
    popoverEl.querySelectorAll('.skin-option-item').forEach(item => {
      const target = item.getAttribute('data-skin-target');
      const isSelected = pref === target;
      item.classList.toggle('active', isSelected);
      item.setAttribute('aria-checked', isSelected ? 'true' : 'false');
    });

    const autoBadgeEl = popoverEl.querySelector('[data-auto-badge]');
    if (autoBadgeEl) {
      autoBadgeEl.textContent = autoBadge;
    }

    const motionSection = popoverEl.querySelector('.skin-motion-section');
    if (motionSection) {
      motionSection.hidden = (activeSkin !== 'christmas');
    }

    popoverEl.querySelectorAll('.skin-motion-toggle').forEach(btn => {
      const key = btn.getAttribute('data-motion-key');
      if (key === 'snow') {
        btn.setAttribute('aria-pressed', motionPref.snow ? 'true' : 'false');
      } else if (key === 'cursor') {
        btn.setAttribute('aria-pressed', motionPref.cursor ? 'true' : 'false');
      }
    });

    if (popoverEl.classList.contains('open')) {
      positionSkinPopover(popoverAnchorBtn || document.getElementById('festivalSkinBtn'));
    }
  }

  function toggleSkinPopover(anchorBtn) {
    if (isMobileViewport()) return;
    clearPopoverCloseTimer();
    const pop = ensurePopoverMenu();
    if (pop.classList.contains('open')) {
      closeSkinPopover(true);
      return;
    }

    popoverAnchorBtn = anchorBtn || document.getElementById('festivalSkinBtn');
    renderPopoverContent();
    positionSkinPopover(popoverAnchorBtn);

    pop.classList.add('open');
    syncTriggerAriaExpanded(true);

    const firstTarget = pop.querySelector('.skin-option-item.active') || pop.querySelector('.skin-option-item');
    if (firstTarget && typeof firstTarget.focus === 'function') {
      firstTarget.focus({ preventScroll: true });
    }
  }

  function closeSkinPopover(restoreFocus = false) {
    clearPopoverCloseTimer();
    if (popoverEl) {
      const wasOpen = popoverEl.classList.contains('open');
      popoverEl.classList.remove('open');
      syncTriggerAriaExpanded(false);
      if (restoreFocus && wasOpen) {
        const trigger = popoverAnchorBtn || document.getElementById('festivalSkinBtn');
        if (trigger && typeof trigger.focus === 'function') {
          trigger.focus({ preventScroll: true });
        }
      }
    }
  }

  // ===== 7. 皮肤应用与渐进增强 View Transitions 分发 =====
  let lastAppliedSkin = null;

  function setPreference(pref, options = {}) {
    if (pref === 'auto') {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, pref);
      localStorage.setItem(LEGACY_STORAGE_KEY, pref === 'midautumn' ? 'on' : 'off');
    }

    const nextSkin = getActiveSkinId();
    const shouldTransition = !!(
      options &&
      options.useTransition &&
      nextSkin !== lastAppliedSkin &&
      !prefersReducedMotion() &&
      typeof document.startViewTransition === 'function'
    );

    if (shouldTransition) {
      try {
        document.startViewTransition(() => {
          applySkin(nextSkin);
        });
        return;
      } catch (e) {}
    }
    applySkin(nextSkin);
  }

  function applySkin(skinId) {
    const resolvedSkin = isMobileViewport() || isMemesPipDoc() ? 'default' : skinId;
    const enableMid = (resolvedSkin === 'midautumn');
    const enableXmas = (resolvedSkin === 'christmas');
    lastAppliedSkin = resolvedSkin;

    if (enableXmas) {
      // 清理中秋态，严禁强设 data-ambience-time="night" 或 color-scheme: dark
      petalEngine.stop();
      removeBackdrop();
      removeHeaderOrnament();

      document.documentElement.setAttribute('data-skin', 'christmas');
      document.documentElement.removeAttribute('data-midautumn-skin');
      if (document.documentElement.getAttribute('data-ambience-time') === 'night') {
        document.documentElement.removeAttribute('data-ambience-time');
      }

      const metaCs = document.querySelector('meta[name="color-scheme"]');
      if (metaCs) metaCs.content = 'light';

      ensureChristmasBackdrop();
      ensureChristmasHeaderOrnament();
      ensureChristmasSnowGlints();
      christmasEngine.start();
    } else if (enableMid) {
      // 清理圣诞态，启用中秋
      christmasEngine.stop();
      removeChristmasBackdrop();
      removeChristmasHeaderOrnament();
      removeChristmasSnowGlints();

      document.documentElement.setAttribute('data-skin', 'midautumn');
      document.documentElement.setAttribute('data-midautumn-skin', 'true');
      document.documentElement.setAttribute('data-ambience-time', 'night');

      const metaCs = document.querySelector('meta[name="color-scheme"]');
      if (metaCs) metaCs.content = 'dark';

      ensureBackdrop();
      petalEngine.start();
      ensureHeaderOrnament();
    } else {
      christmasEngine.stop();
      removeChristmasBackdrop();
      removeChristmasHeaderOrnament();
      removeChristmasSnowGlints();

      petalEngine.stop();
      removeBackdrop();
      removeHeaderOrnament();

      document.documentElement.removeAttribute('data-skin');
      document.documentElement.removeAttribute('data-midautumn-skin');
      if (document.documentElement.getAttribute('data-ambience-time') === 'night') {
        document.documentElement.removeAttribute('data-ambience-time');
      }

      const metaCs = document.querySelector('meta[name="color-scheme"]');
      if (metaCs) metaCs.content = 'light';
    }

    updateSkinButtonsUI();
    if (popoverEl) {
      renderPopoverContent();
    }

    window.dispatchEvent(new CustomEvent('xsl-skin-changed', {
      detail: { skin: resolvedSkin, pref: getPreference() }
    }));
    window.dispatchEvent(new CustomEvent('xsl-midautumn-skin-changed', {
      detail: { enabled: enableMid }
    }));
  }

  function toggle() {
    const active = isEnabled();
    setPreference(active ? 'default' : 'midautumn', { useTransition: true });
  }

  function setEnabled(val) {
    setPreference(val ? 'midautumn' : 'default');
  }

  // ===== 8. 生命周期、跨标签同步与视口响应 =====
  let eventsBound = false;

  function bindGlobalSync() {
    if (eventsBound) return;
    eventsBound = true;

    window.addEventListener('storage', (e) => {
      if (!e) return;
      if (e.key === STORAGE_KEY || e.key === LEGACY_STORAGE_KEY || e.key === null) {
        applySkin(getActiveSkinId());
        renderPopoverContent();
      }
      if (e.key === MOTION_STORAGE_KEY || e.key === null) {
        const nextMotion = getMotionPref();
        christmasEngine.syncMotionPref(nextMotion);
        renderPopoverContent();
      }
    });

    window.addEventListener('xsl-lighting-changed', () => {
      updateSkinButtonsUI();
    });

    try {
      const mobileMq = window.matchMedia && window.matchMedia(MOBILE_DISABLE_QUERY);
      if (mobileMq && typeof mobileMq.addEventListener === 'function') {
        mobileMq.addEventListener('change', () => {
          if (isMobileViewport()) {
            closeSkinPopover(false);
          }
          applySkin(getActiveSkinId());
          renderPopoverContent();
        });
      }
    } catch (e) {}

    try {
      const reducedMq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
      if (reducedMq && typeof reducedMq.addEventListener === 'function') {
        reducedMq.addEventListener('change', () => {
          const activeSkin = getActiveSkinId();
          if (prefersReducedMotion()) {
            petalEngine.stop();
            christmasEngine.stop();
          } else {
            if (activeSkin === 'midautumn') {
              petalEngine.start();
            } else if (activeSkin === 'christmas') {
              christmasEngine.start();
            }
          }
        });
      }
    } catch (e) {}
  }

  function init() {
    applySkin(getActiveSkinId());
    ensureSkinButtons();
    bindGlobalSync();
  }

  // 暴露公共 API
  window.XSLFestivalSkin = {
    SKINS,
    init,
    isEnabled,
    isChristmasEnabled,
    isMidAutumnPeriod,
    isChristmasPeriod,
    getPreference,
    setPreference,
    getMotionPref,
    setMotionPref,
    getActiveSkinId,
    setEnabled,
    toggle,
    applySkin,
    celebrateCopy,
    getPopoverSlot: () => (popoverEl && popoverEl.querySelector ? popoverEl.querySelector('#lightingPopoverSlot') : null),
    repositionPopover: () => positionSkinPopover(popoverAnchorBtn || document.getElementById('festivalSkinBtn')),
    startPetalParticles: () => petalEngine.start(),
    stopPetalParticles: () => petalEngine.stop(),
    startChristmasMotion: () => christmasEngine.start(),
    stopChristmasMotion: () => christmasEngine.stop(),
    loadThreeLibrary: () => Promise.resolve(window.THREE),
    applyMouseWindDisturbance: (x, y) => petalEngine.mouse && (petalEngine.mouse.x = x),
    destroy: () => {
      petalEngine.stop();
      christmasEngine.stop();
    }
  };

  // 兼容别名
  window.MidAutumnSkin = window.XSLFestivalSkin;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
