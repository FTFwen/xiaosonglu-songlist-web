/**
 * workshop/js/midautumn-skin.js
 * 小松绿个人工作台统一节日皮肤引擎（圣诞·雪松暖冬 & 中秋·月满桂香）
 * 核心特性：
 * 1. 多节日注册表（SKINS.christmas / SKINS.midautumn / SKINS.default）+ 公历 12.20~12.28 & 农历八月十三至十八自动激活；
 * 2. 手机端（<=768px）硬门禁短路返回 'default'，不启用皮肤也不暴露入口；
 * 3. 圣诞「外夜内暖」安全隔离：严禁设置 data-ambience-time="night" 或暗色 color-scheme，保护暖奶油羊皮浅底卡片与原生表单控件；
 * 4. 单一被动 pointermove + 单一主控 RAF（ChristmasMotionTicker）合帧处理：
 *    - 双频阵风三层景深飘雪（桌面 <=35，OffscreenCanvas 预缓存六角冰晶伪 3D 侧翻，零实时阴影模糊开销）
 *    - 鼠标流体尾流拨雪（110px 半径，70% 顺速度曳力 + 30% 径向柔推，帧率无关指数阻尼）
 *    - 同画布速度感应雪晶星尘尾迹定长对象池（<=26 颗，静置/输入框零发射，零 DOM 增删）
 *    - 顶栏串灯指尖拂过阻尼单摆（ResizeObserver 缓存 headerRect，±14° 衰减摆动 + 1.4x 亮光）
 *    - 左上 pine_canopy.webp 帧率无关指针视差（安全出血防穿模 + <0.05px 静止脏检查零写样式）
 * 5. 双独立动效开关（[❄️ 景深飘雪] + [✨ 鼠标灵动]）持久化 localStorage + 跨标签页 storage 实时同步；
 * 6. 滚动期（html.motion-scrolling）零绘帧挂起、停滚首帧 dt 钳制、prefers-reduced-motion 0 RAF 启动与 View Transitions 平滑换肤。
 */

(function () {
  'use strict';

  if (window.XSLWorkshopFestivalSkinInitialized) return;
  window.XSLWorkshopFestivalSkinInitialized = true;

  const STORAGE_KEY = 'xsl_festival_skin_pref';
  const LEGACY_STORAGE_KEY = 'xsl_midautumn_skin_pref';
  const MOTION_STORAGE_KEY = 'xsl_festival_motion_pref';

  function resolveAssetDir(subDir) {
    try {
      const script = document.querySelector('script[src*="midautumn-skin.js"]');
      if (script && script.src) {
        return new URL(`../assets/${subDir}`, script.src).href.replace(/\/$/, '');
      }
    } catch (e) {}
    return `assets/${subDir}`;
  }

  const MIDAUTUMN_ASSET_BASE = resolveAssetDir('midautumn');
  const CHRISTMAS_ASSET_BASE = resolveAssetDir('christmas');

  // ===== 1. 节气与圣诞黄金周判定 =====
  function isChristmasPeriod(now = new Date()) {
    try {
      const month = now.getMonth(); // 11 = December
      const day = now.getDate();
      return month === 11 && day >= 20 && day <= 28;
    } catch (e) {
      return false;
    }
  }

  // 农历八月十三至十八，中秋前后共六天
  function isMidAutumnPeriod(now = new Date()) {
    try {
      const fmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'numeric', day: 'numeric' });
      const parts = fmt.formatToParts(now);
      const mp = parts.find(p => p.type === 'month');
      const dp = parts.find(p => p.type === 'day');
      if (mp && dp) {
        const lm = parseInt(mp.value, 10);
        const ld = parseInt(dp.value, 10);
        if (!isNaN(lm) && !isNaN(ld) && lm === 8 && ld >= 13 && ld <= 18) {
          return true;
        }
      }
    } catch (e) {}

    // 公历对应中秋前后六天区间兜底 (2024-2030)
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

  // 节日皮肤注册表
  const SKINS = {
    default: {
      id: 'default',
      name: '常态 · 绿意花房',
      icon: '🌿',
      badge: '经典',
      desc: '清新松绿原貌，通透轻盈护眼'
    },
    christmas: {
      id: 'christmas',
      name: '圣诞 · 雪松暖冬',
      icon: '🎄',
      badge: '冬日限定',
      desc: '深雪松夜幕 · 暖霜花房玻璃 · 景深飘雪',
      isPeriod: () => isChristmasPeriod()
    },
    midautumn: {
      id: 'midautumn',
      name: '中秋 · 月满桂香',
      icon: '🥮',
      badge: '佳节限定',
      desc: '月满水乡 · 桂雨流光 · 沉浸夜色',
      isPeriod: () => isMidAutumnPeriod()
    }
  };

  // ===== 2. 设备门禁、无障碍与偏好读写 =====
  function isMobileViewport() {
    try {
      return !!(window.matchMedia && window.matchMedia('(max-width: 768px)').matches);
    } catch (e) {
      return false;
    }
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function isFinePointer() {
    try {
      return !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches);
    } catch (e) {
      return false;
    }
  }

  function getPreference() {
    try {
      const pref = localStorage.getItem(STORAGE_KEY);
      if (pref === 'christmas' || pref === 'midautumn' || pref === 'default' || pref === 'auto') {
        return pref;
      }
      const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacy === 'on') return 'midautumn';
      if (legacy === 'off') return 'default';
    } catch (e) {}
    return 'auto';
  }

  function getActiveSkinId() {
    if (isMobileViewport()) return 'default';
    const pref = getPreference();
    if (pref === 'christmas') return 'christmas';
    if (pref === 'midautumn') return 'midautumn';
    if (pref === 'default') return 'default';
    // auto 模式：先判定圣诞黄金周（12.20~12.28），再判定中秋前后六天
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
      const hasCursor = parsed && typeof parsed.cursor === 'boolean';
      const hasLegacyPointer = parsed && typeof parsed.pointer === 'boolean';
      return {
        snow: parsed && typeof parsed.snow === 'boolean' ? parsed.snow : true,
        cursor: hasCursor ? parsed.cursor : (hasLegacyPointer ? parsed.pointer : true)
      };
    } catch (e) {
      return defaults;
    }
  }

  function setMotionPref(partial) {
    const cur = getMotionPref();
    const p = partial || {};
    const nextCursor = typeof p.cursor === 'boolean'
      ? p.cursor
      : (typeof p.pointer === 'boolean' ? p.pointer : cur.cursor);
    const next = {
      snow: typeof p.snow === 'boolean' ? p.snow : cur.snow,
      cursor: nextCursor
    };
    try {
      localStorage.setItem(MOTION_STORAGE_KEY, JSON.stringify(next));
    } catch (e) {}
    christmasTicker.setMotionPref(next);
    syncMotionButtonsUI();
    window.dispatchEvent(new CustomEvent('xsl-festival-motion-changed', {
      detail: { ...next }
    }));
    return next;
  }

  // ===== 3. 离屏预缓存矢量冰晶与柔雪精灵（零每帧模糊阴影开销） =====
  function createOffscreenSurface(size) {
    if (typeof OffscreenCanvas !== 'undefined') {
      try {
        return new OffscreenCanvas(size, size);
      } catch (e) {}
    }
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    return c;
  }

  function buildSnowSprites() {
    // 1. 远/中景柔和雪点精灵
    const puffCanvas = createOffscreenSurface(24);
    const pCtx = puffCanvas.getContext('2d');
    if (pCtx) {
      const g = pCtx.createRadialGradient(12, 12, 0.5, 12, 12, 11);
      g.addColorStop(0, 'rgba(255, 253, 248, 0.96)');
      g.addColorStop(0.45, 'rgba(244, 249, 252, 0.65)');
      g.addColorStop(1, 'rgba(230, 244, 248, 0)');
      pCtx.fillStyle = g;
      pCtx.beginPath();
      pCtx.arc(12, 12, 11, 0, Math.PI * 2);
      pCtx.fill();
    }

    // 2. 近景六角冰晶精灵 A（Bootstrap Icons snow2 风格精细六瓣雪晶）
    const drawCrystal = (variant) => {
      const size = 36;
      const c = createOffscreenSurface(size);
      const ctx = c.getContext('2d');
      if (!ctx) return c;
      const cx = size / 2;
      const cy = size / 2;

      // 极柔微辉底晕（离线烘焙，运行时零实时模糊阴影开销）
      const halo = ctx.createRadialGradient(cx, cy, 1, cx, cy, 16);
      halo.addColorStop(0, 'rgba(255, 250, 236, 0.42)');
      halo.addColorStop(0.55, 'rgba(218, 238, 246, 0.14)');
      halo.addColorStop(1, 'rgba(218, 238, 246, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(cx, cy, 16, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = variant === 0 ? 'rgba(255, 253, 247, 0.96)' : 'rgba(242, 220, 155, 0.92)';
      ctx.lineCap = 'round';
      ctx.lineWidth = variant === 0 ? 1.5 : 1.35;

      const armLen = 12.5;
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 3) * i;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -armLen);
        // 双层斜叉羽枝
        ctx.moveTo(0, -armLen * 0.46);
        ctx.lineTo(-3.2, -armLen * 0.68);
        ctx.moveTo(0, -armLen * 0.46);
        ctx.lineTo(3.2, -armLen * 0.68);
        ctx.moveTo(0, -armLen * 0.74);
        ctx.lineTo(-2.4, -armLen * 0.92);
        ctx.moveTo(0, -armLen * 0.74);
        ctx.lineTo(2.4, -armLen * 0.92);
        ctx.stroke();
        ctx.restore();
      }

      // 中心亮核
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(cx, cy, 1.8, 0, Math.PI * 2);
      ctx.fill();
      return c;
    };

    // 3. 四芒金星微粒精灵（光标快移星尘尾迹用）
    const starCanvas = createOffscreenSurface(24);
    const sCtx = starCanvas.getContext('2d');
    if (sCtx) {
      const cx = 12, cy = 12;
      const g = sCtx.createRadialGradient(cx, cy, 0.5, cx, cy, 10);
      g.addColorStop(0, 'rgba(255, 248, 220, 0.95)');
      g.addColorStop(0.5, 'rgba(212, 175, 55, 0.35)');
      g.addColorStop(1, 'rgba(212, 175, 55, 0)');
      sCtx.fillStyle = g;
      sCtx.beginPath();
      sCtx.arc(cx, cy, 10, 0, Math.PI * 2);
      sCtx.fill();

      sCtx.fillStyle = '#FFF6D8';
      sCtx.beginPath();
      sCtx.moveTo(cx, cy - 8.5);
      sCtx.quadraticCurveTo(cx, cy, cx + 8.5, cy);
      sCtx.quadraticCurveTo(cx, cy, cx, cy + 8.5);
      sCtx.quadraticCurveTo(cx, cy, cx - 8.5, cy);
      sCtx.quadraticCurveTo(cx, cy, cx, cy - 8.5);
      sCtx.closePath();
      sCtx.fill();
    }

    return {
      puff: puffCanvas,
      crystalFrost: drawCrystal(0),
      crystalGold: drawCrystal(1),
      star: starCanvas
    };
  }

  // ===== 4. 圣诞单 RAF 统一物理动效主控引擎 (ChristmasMotionTicker) =====
  class ChristmasMotionTicker {
    constructor() {
      this.active = false;
      this.rafId = null;
      this.lastTs = 0;
      this.canvas = null;
      this.ctx = null;
      this.width = 0;
      this.height = 0;
      this.sprites = null;

      this.motionPref = { snow: true, cursor: true };
      this.snowflakes = [];

      // 定长环形对象池（<=26 颗，零 DOM 增删、零 GC 抖动）
      this.MAX_TRAIL = 26;
      this.trailPool = [];
      this.trailCursor = 0;
      this.trailActiveCount = 0;
      this.lastEmitX = -9999;
      this.lastEmitY = -9999;
      this.lastEmitTs = 0;

      // 单一被动 pointermove 纯内存采样状态
      this.pointer = {
        x: -9999,
        y: -9999,
        vx: 0,
        vy: 0,
        lastX: -9999,
        lastY: -9999,
        ts: 0,
        overInput: false,
        hasEntered: false
      };

      // 顶栏串灯单摆状态 + ResizeObserver 缓存 headerRect
      this.headerEl = null;
      this.headerRect = null;
      this.resizeObserver = null;
      this.bulbs = [];
      this.activeBulbs = 0;
      this.lastBrushedBulb = -1;

      // 工作台左上 pine_canopy.webp 轻柔视差状态（含 <0.05px 脏检查）
      this.backdropEl = null;
      this.canopy = {
        targetX: 0,
        targetY: 0,
        curX: 0,
        curY: 0,
        lastWrittenX: 9999,
        lastWrittenY: 9999,
        lastWrittenRot: 9999
      };

      this.cleanupFns = [];
      this.boundTick = this.tick.bind(this);
    }

    start(backdropEl, headerEl, bulbEls) {
      if (this.active) this.stop();
      if (isMobileViewport()) return;

      this.active = true;
      this.backdropEl = backdropEl || null;
      this.headerEl = headerEl || null;
      this.motionPref = getMotionPref();

      // 无障碍降级：prefers-reduced-motion: reduce 下 0 RAF 启动！
      if (prefersReducedMotion()) {
        return;
      }

      this.sprites = this.sprites || buildSnowSprites();
      this.initCanvas();
      this.initSnowflakes();
      this.initTrailPool();
      this.initBulbs(bulbEls || []);
      this.bindEvents();

      this.lastTs = performance.now();
      this.ensureLoop();
    }

    stop() {
      this.active = false;
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
      if (this.resizeObserver) {
        try { this.resizeObserver.disconnect(); } catch (e) {}
        this.resizeObserver = null;
      }
      this.cleanupFns.forEach(fn => { try { fn(); } catch (e) {} });
      this.cleanupFns = [];

      if (this.canvas && this.canvas.parentNode) {
        this.canvas.parentNode.removeChild(this.canvas);
      }
      this.canvas = null;
      this.ctx = null;
      this.snowflakes = [];
      this.bulbs = [];
      this.activeBulbs = 0;
      this.trailActiveCount = 0;
      this.backdropEl = null;
      this.headerEl = null;
      this.headerRect = null;
      this.pointer.hasEntered = false;
      this.pointer.x = -9999;
      this.pointer.y = -9999;
    }

    setMotionPref(pref) {
      const p = pref || {};
      const nextCursor = typeof p.cursor === 'boolean'
        ? p.cursor
        : (typeof p.pointer === 'boolean' ? p.pointer : true);
      this.motionPref = {
        snow: p.snow !== false,
        cursor: nextCursor
      };
      if (!this.active || prefersReducedMotion()) return;

      if (!this.motionPref.cursor) {
        // 平滑归位松冠视差与串灯角度
        this.canopy.targetX = 0;
        this.canopy.targetY = 0;
        this.canopy.curX = 0;
        this.canopy.curY = 0;
        this.writeCanopyTransform(0, 0, 0, true);
        for (let i = 0; i < this.bulbs.length; i++) {
          const b = this.bulbs[i];
          if (b.active || b.angle !== 0 || b.glow !== 1) {
            b.angle = 0;
            b.omega = 0;
            b.glow = 1;
            b.active = false;
            b.el.style.setProperty('--swing-deg', '0deg');
            b.el.style.setProperty('--glow-boost', '1');
          }
        }
        this.activeBulbs = 0;
        for (let i = 0; i < this.trailPool.length; i++) {
          this.trailPool[i].alive = false;
        }
        this.trailActiveCount = 0;
      }

      if (!this.motionPref.snow && !this.motionPref.cursor && this.ctx) {
        this.ctx.clearRect(0, 0, this.width, this.height);
        if (this.rafId) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        return;
      }

      if (this.motionPref.snow || this.motionPref.cursor) {
        this.lastTs = performance.now();
        this.ensureLoop();
      }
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
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.resizeCanvas();
    }

    resizeCanvas() {
      if (!this.canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.width = window.innerWidth || 1280;
      this.height = window.innerHeight || 720;
      this.canvas.width = Math.round(this.width * dpr);
      this.canvas.height = Math.round(this.height * dpr);
      this.canvas.style.width = `${this.width}px`;
      this.canvas.style.height = `${this.height}px`;
      if (this.ctx && typeof this.ctx.setTransform === 'function') {
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    initSnowflakes() {
      // 桌面同屏严控 <= 35 颗（远 12 + 中 12 + 近冰晶 8 = 32 颗）
      const w = this.width || 1280;
      const h = this.height || 720;
      this.snowflakes = [];
      const specs = [
        { count: 12, layer: 0, rMin: 1.1, rMax: 1.8, vyMin: 14, vyMax: 24, opMin: 0.28, opMax: 0.48 },
        { count: 12, layer: 1, rMin: 2.2, rMax: 3.6, vyMin: 26, vyMax: 42, opMin: 0.48, opMax: 0.76 },
        { count: 8,  layer: 2, rMin: 5.5, rMax: 8.0, vyMin: 36, vyMax: 56, opMin: 0.68, opMax: 0.92 }
      ];
      for (let s = 0; s < specs.length; s++) {
        const sp = specs[s];
        for (let i = 0; i < sp.count; i++) {
          this.snowflakes.push({
            layer: sp.layer,
            x: Math.random() * w,
            y: Math.random() * h,
            r: sp.rMin + Math.random() * (sp.rMax - sp.rMin),
            baseVy: sp.vyMin + Math.random() * (sp.vyMax - sp.vyMin),
            vx: 0,
            wakeVx: 0,
            wakeVy: 0,
            swayPhase: Math.random() * Math.PI * 2,
            swayFreq: 0.7 + Math.random() * 1.1,
            swayAmp: sp.layer === 0 ? 6 : (sp.layer === 1 ? 14 : 22),
            flipPhase: Math.random() * Math.PI * 2,
            flipSpeed: 1.0 + Math.random() * 1.5,
            rot: Math.random() * Math.PI * 2,
            rotSpeed: (Math.random() - 0.5) * 0.9,
            opacity: sp.opMin + Math.random() * (sp.opMax - sp.opMin),
            goldTint: sp.layer === 2 && (i % 3 === 0)
          });
        }
      }
    }

    initTrailPool() {
      this.trailPool = [];
      for (let i = 0; i < this.MAX_TRAIL; i++) {
        this.trailPool.push({
          alive: false,
          x: 0,
          y: 0,
          vx: 0,
          vy: 0,
          size: 3,
          life: 0,
          maxLife: 0.65,
          rot: 0,
          rotSpeed: 0,
          kind: 0, // 0: 柔金霜尘点, 1: 六角雪晶, 2: 四芒金星
          color: '#F2DC9B'
        });
      }
      this.trailCursor = 0;
      this.trailActiveCount = 0;
    }

    initBulbs(bulbEls) {
      this.bulbs = bulbEls.map(el => ({
        el,
        angle: 0,
        omega: 0,
        glow: 1,
        active: false
      }));
      this.activeBulbs = 0;
      this.lastBrushedBulb = -1;
      this.refreshHeaderRect();

      if (this.headerEl && typeof ResizeObserver !== 'undefined') {
        this.resizeObserver = new ResizeObserver(() => {
          this.refreshHeaderRect();
        });
        this.resizeObserver.observe(this.headerEl);
      }
    }

    refreshHeaderRect() {
      if (this.headerEl && this.headerEl.isConnected) {
        const r = this.headerEl.getBoundingClientRect();
        this.headerRect = {
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width || window.innerWidth || 1280
        };
      } else {
        this.headerRect = null;
      }
    }

    bindEvents() {
      const onResize = () => {
        this.resizeCanvas();
        this.refreshHeaderRect();
      };
      window.addEventListener('resize', onResize, { passive: true });
      this.cleanupFns.push(() => window.removeEventListener('resize', onResize));

      // 唯一被动 pointermove 采样器（仅写内存，零 DOM 读/写、零粒子循环）
      if (isFinePointer()) {
        const onPointerMove = (e) => {
          if (e.pointerType && e.pointerType !== 'mouse') return;
          const now = performance.now();
          const px = e.clientX;
          const py = e.clientY;
          const target = e.target;
          const tag = target && target.tagName;
          const overInput = (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(target && target.isContentEditable));

          if (this.pointer.hasEntered) {
            const dt = Math.max((now - this.pointer.ts) / 1000, 0.008);
            const rawVx = (px - this.pointer.lastX) / dt;
            const rawVy = (py - this.pointer.lastY) / dt;
            // 限幅防异常跳点
            this.pointer.vx = Math.max(-1800, Math.min(1800, rawVx));
            this.pointer.vy = Math.max(-1800, Math.min(1800, rawVy));
          } else {
            this.pointer.vx = 0;
            this.pointer.vy = 0;
            this.pointer.hasEntered = true;
          }

          this.pointer.x = px;
          this.pointer.y = py;
          this.pointer.lastX = px;
          this.pointer.lastY = py;
          this.pointer.ts = now;
          this.pointer.overInput = overInput;

          if (this.motionPref.cursor && this.width > 0 && this.height > 0) {
            const nx = ((px / this.width) - 0.5) * 2;
            const ny = ((py / this.height) - 0.5) * 2;
            this.canopy.targetX = Math.max(-45, Math.min(28, -nx * 22));
            this.canopy.targetY = Math.max(-25, Math.min(16, -ny * 12));
          }

          if (this.active && this.motionPref.cursor && !this.rafId && !document.hidden && !document.documentElement.classList.contains('motion-scrolling')) {
            this.lastTs = now;
            this.ensureLoop();
          }
        };
        window.addEventListener('pointermove', onPointerMove, { passive: true });
        this.cleanupFns.push(() => window.removeEventListener('pointermove', onPointerMove));

        const onPointerLeave = () => {
          this.pointer.hasEntered = false;
          this.pointer.vx = 0;
          this.pointer.vy = 0;
          this.lastBrushedBulb = -1;
        };
        document.addEventListener('mouseleave', onPointerLeave, { passive: true });
        this.cleanupFns.push(() => document.removeEventListener('mouseleave', onPointerLeave));
      }

      const onScrollIdle = () => {
        if (!this.active || document.hidden || prefersReducedMotion()) return;
        this.refreshHeaderRect();
        this.lastTs = performance.now();
        this.ensureLoop();
      };
      document.addEventListener('motion-scroll-idle', onScrollIdle);
      this.cleanupFns.push(() => document.removeEventListener('motion-scroll-idle', onScrollIdle));

      const onVisChange = () => {
        if (document.hidden) {
          if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = null;
          }
        } else if (this.active && !prefersReducedMotion() && !document.documentElement.classList.contains('motion-scrolling')) {
          this.lastTs = performance.now();
          this.ensureLoop();
        }
      };
      document.addEventListener('visibilitychange', onVisChange);
      this.cleanupFns.push(() => document.removeEventListener('visibilitychange', onVisChange));
    }

    ensureLoop() {
      if (!this.active || this.rafId || document.hidden || prefersReducedMotion()) return;
      if (document.documentElement.classList.contains('motion-scrolling')) return;
      if (!this.motionPref.snow && !this.motionPref.cursor) return;
      this.rafId = requestAnimationFrame(this.boundTick);
    }

    emitTrailParticle(now, speed) {
      const slot = this.trailPool[this.trailCursor];
      this.trailCursor = (this.trailCursor + 1) % this.MAX_TRAIL;
      if (!slot.alive) this.trailActiveCount++;

      const isFast = speed > 360;
      const roll = Math.random();
      let kind = 0;
      if (isFast) {
        kind = roll < 0.36 ? 1 : (roll < 0.68 ? 2 : 0);
      } else {
        kind = roll < 0.16 ? 2 : 0;
      }

      const jitterX = (Math.random() - 0.5) * 6;
      const jitterY = (Math.random() - 0.5) * 6;
      slot.alive = true;
      slot.x = this.pointer.x + jitterX;
      slot.y = this.pointer.y + jitterY;
      slot.vx = this.pointer.vx * 0.04 + (Math.random() - 0.5) * 18;
      slot.vy = this.pointer.vy * 0.03 + 12 + Math.random() * 18;
      slot.life = 0;
      slot.maxLife = kind === 0 ? (0.48 + Math.random() * 0.22) : (0.62 + Math.random() * 0.28);
      slot.size = kind === 0 ? (2.4 + Math.random() * 1.8) : (kind === 1 ? (6.5 + Math.random() * 3.5) : (5.5 + Math.random() * 3.0));
      slot.rot = Math.random() * Math.PI * 2;
      slot.rotSpeed = (Math.random() - 0.5) * 3.2;
      slot.kind = kind;
      slot.color = roll < 0.52 ? '#F2DC9B' : (roll < 0.82 ? '#FBF9F5' : '#D4AF37');
      this.lastEmitX = this.pointer.x;
      this.lastEmitY = this.pointer.y;
      this.lastEmitTs = now;
    }

    brushStringLights(now) {
      if (!this.motionPref.cursor || !this.bulbs.length || !this.headerRect) return;
      if (!this.pointer.hasEntered || now - this.pointer.ts > 80) return;

      const py = this.pointer.y;
      const px = this.pointer.x;
      const hr = this.headerRect;
      // 仅当指针横向扫过顶栏底沿串灯区时触发阻尼单摆
      if (py < hr.bottom - 38 || py > hr.bottom + 36 || px < hr.left || px > hr.right) {
        this.lastBrushedBulb = -1;
        return;
      }

      const speedX = this.pointer.vx;
      if (Math.abs(speedX) < 35) return;

      const pitch = hr.width / this.bulbs.length;
      if (pitch <= 0) return;
      const idx = Math.max(0, Math.min(this.bulbs.length - 1, Math.floor((px - hr.left) / pitch)));
      if (idx === this.lastBrushedBulb) return;
      this.lastBrushedBulb = idx;

      const impulse = Math.max(-78, Math.min(78, speedX * 0.11));
      const inject = (i, scale) => {
        if (i < 0 || i >= this.bulbs.length) return;
        const b = this.bulbs[i];
        if (!b.active) {
          b.active = true;
          this.activeBulbs++;
        }
        b.omega = Math.max(-110, Math.min(110, b.omega + impulse * scale));
        b.glow = Math.max(b.glow, 1 + 0.4 * scale);
      };
      inject(idx, 1.0);
      inject(idx - 1, 0.52);
      inject(idx + 1, 0.52);
    }

    updateStringLights(dt) {
      if (this.activeBulbs <= 0) return;
      const kSpring = 38.0;
      const cDamp = 4.6;
      const glowDecay = Math.exp(-4.5 * dt);

      for (let i = 0; i < this.bulbs.length; i++) {
        const b = this.bulbs[i];
        if (!b.active) continue;

        const acc = -kSpring * b.angle - cDamp * b.omega;
        b.omega += acc * dt;
        b.angle += b.omega * dt;
        if (b.angle > 14) {
          b.angle = 14;
          if (b.omega > 0) b.omega *= -0.3;
        } else if (b.angle < -14) {
          b.angle = -14;
          if (b.omega < 0) b.omega *= -0.3;
        }

        b.glow = 1 + (b.glow - 1) * glowDecay;

        if (Math.abs(b.angle) < 0.04 && Math.abs(b.omega) < 0.06 && b.glow < 1.01) {
          b.angle = 0;
          b.omega = 0;
          b.glow = 1;
          b.active = false;
          this.activeBulbs--;
          b.el.style.setProperty('--swing-deg', '0deg');
          b.el.style.setProperty('--glow-boost', '1');
        } else {
          b.el.style.setProperty('--swing-deg', `${b.angle.toFixed(2)}deg`);
          b.el.style.setProperty('--glow-boost', b.glow.toFixed(3));
        }
      }
    }

    writeCanopyTransform(x, y, rot, force = false) {
      if (!this.backdropEl) return;
      if (
        !force &&
        Math.abs(x - this.canopy.lastWrittenX) < 0.05 &&
        Math.abs(y - this.canopy.lastWrittenY) < 0.05 &&
        Math.abs(rot - this.canopy.lastWrittenRot) < 0.005
      ) {
        return;
      }
      this.canopy.lastWrittenX = x;
      this.canopy.lastWrittenY = y;
      this.canopy.lastWrittenRot = rot;
      this.backdropEl.style.setProperty('--canopy-px', `${x.toFixed(2)}px`);
      this.backdropEl.style.setProperty('--canopy-py', `${y.toFixed(2)}px`);
      this.backdropEl.style.setProperty('--canopy-rot', `${rot.toFixed(3)}deg`);
    }

    updateCanopyParallax(dt) {
      if (!this.motionPref.cursor || !this.backdropEl) return false;
      const alpha = 1 - Math.exp(-5.0 * dt);
      this.canopy.curX += (this.canopy.targetX - this.canopy.curX) * alpha;
      this.canopy.curY += (this.canopy.targetY - this.canopy.curY) * alpha;

      const dx = Math.abs(this.canopy.targetX - this.canopy.curX);
      const dy = Math.abs(this.canopy.targetY - this.canopy.curY);
      const rot = Math.max(-0.6, Math.min(0.6, (this.canopy.curX / 28) * 0.52));
      this.writeCanopyTransform(this.canopy.curX, this.canopy.curY, rot, false);
      return dx >= 0.05 || dy >= 0.05;
    }

    tick(now) {
      this.rafId = null;
      if (!this.active || document.hidden || prefersReducedMotion()) return;
      if (document.documentElement.classList.contains('motion-scrolling')) return;

      // 首帧及恢复首帧严格钳制 dt <= 33ms，彻底杜绝滚屏/切标签后雪花瞬移
      const dt = Math.min(Math.max((now - this.lastTs) / 1000, 0.001), 0.033);
      this.lastTs = now;

      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const pointerFresh = this.motionPref.cursor && this.pointer.hasEntered && (now - this.pointer.ts < 90);
      const speed = pointerFresh ? Math.hypot(this.pointer.vx, this.pointer.vy) : 0;

      // 速度衰减（帧率无关）
      const pDecay = Math.exp(-9.0 * dt);
      this.pointer.vx *= pDecay;
      this.pointer.vy *= pDecay;

      if (ctx) {
        ctx.clearRect(0, 0, w, h);

        // 1. 双频林间阵风 + 三层景深飘雪 + 鼠标流体尾流拨雪
        if (this.motionPref.snow) {
          const wind = 15.0 * Math.sin(0.0007 * now) + 9.5 * Math.cos(0.0019 * now);
          const wakeDecay = Math.exp(-3.2 * dt);
          const windEase = 1 - Math.exp(-2.0 * dt);
          const mx = this.pointer.x;
          const my = this.pointer.y;

          for (let i = 0; i < this.snowflakes.length; i++) {
            const p = this.snowflakes[i];
            const layerWindScale = p.layer === 0 ? 0.45 : (p.layer === 1 ? 0.85 : 1.15);
            const targetVx = wind * layerWindScale + Math.sin(p.swayPhase) * p.swayAmp;
            p.vx += (targetVx - p.vx) * windEase;
            p.swayPhase += p.swayFreq * dt;

            if (pointerFresh) {
              const dx = p.x - mx;
              const dy = p.y - my;
              const distSq = dx * dx + dy * dy;
              if (distSq < 12100 && distSq > 1) { // 110px 半径
                const dist = Math.sqrt(distSq);
                const falloff = 1 - dist / 110;
                const nx = dx / dist;
                const ny = dy / dist;
                // 70% 顺指针速度方向气流曳力 + 30% 径向柔推力
                const wakeStrength = falloff * 145 * dt;
                p.wakeVx += this.pointer.vx * falloff * 0.7 * 0.14 + nx * wakeStrength * 0.3;
                p.wakeVy += this.pointer.vy * falloff * 0.7 * 0.14 + ny * wakeStrength * 0.3;
              }
            }

            p.wakeVx *= wakeDecay;
            p.wakeVy *= wakeDecay;

            p.x += (p.vx + p.wakeVx) * dt;
            p.y += (p.baseVy + p.wakeVy) * dt;

            if (p.y > h + 18) {
              p.y = -14;
              p.x = Math.random() * w;
              p.wakeVx = 0;
              p.wakeVy = 0;
            }
            if (p.x > w + 24) p.x = -20;
            else if (p.x < -24) p.x = w + 20;

            if (p.layer === 2) {
              p.flipPhase += p.flipSpeed * dt;
              p.rot += p.rotSpeed * dt;
              const flipScale = Math.cos(p.flipPhase);
              const drawSize = p.r * 2.2;
              const sprite = p.goldTint ? this.sprites.crystalGold : this.sprites.crystalFrost;

              ctx.save();
              ctx.translate(p.x, p.y);
              ctx.rotate(p.rot);
              ctx.scale(Math.sign(flipScale || 1) * Math.max(0.22, Math.abs(flipScale)), 1);
              ctx.globalAlpha = p.opacity * (0.72 + 0.28 * Math.abs(flipScale));
              ctx.drawImage(sprite, -drawSize / 2, -drawSize / 2, drawSize, drawSize);
              ctx.restore();
            } else {
              const d = p.r * 2.6;
              ctx.globalAlpha = p.opacity;
              ctx.drawImage(this.sprites.puff, p.x - d / 2, p.y - d / 2, d, d);
            }
          }
          ctx.globalAlpha = 1;
        }

        // 2. 同画布速度感应雪晶星尘尾迹（定长对象池 <=26，静止/输入框零发射）
        if (pointerFresh && !this.pointer.overInput && (now - this.lastEmitTs >= 26)) {
          const stepDist = Math.hypot(this.pointer.x - this.lastEmitX, this.pointer.y - this.lastEmitY);
          if (stepDist >= 6) {
            this.emitTrailParticle(now, speed);
          }
        }

        if (this.trailActiveCount > 0) {
          const drag = Math.exp(-3.5 * dt);
          for (let i = 0; i < this.MAX_TRAIL; i++) {
            const t = this.trailPool[i];
            if (!t.alive) continue;

            t.life += dt;
            if (t.life >= t.maxLife) {
              t.alive = false;
              this.trailActiveCount--;
              continue;
            }

            t.vx *= drag;
            t.vy = t.vy * drag + 14 * dt;
            t.x += t.vx * dt;
            t.y += t.vy * dt;
            t.rot += t.rotSpeed * dt;

            const progress = t.life / t.maxLife;
            const alpha = progress < 0.2 ? (progress / 0.2) * 0.88 : (1 - (progress - 0.2) / 0.8) * 0.88;
            const scale = 0.65 + (1 - progress) * 0.5;

            if (t.kind === 0) {
              ctx.globalAlpha = Math.max(0, alpha);
              ctx.fillStyle = t.color;
              ctx.beginPath();
              ctx.arc(t.x, t.y, t.size * 0.5 * scale, 0, Math.PI * 2);
              ctx.fill();
            } else {
              const sprite = t.kind === 1 ? this.sprites.crystalFrost : this.sprites.star;
              const s = t.size * scale * 1.45;
              ctx.save();
              ctx.translate(t.x, t.y);
              ctx.rotate(t.rot);
              ctx.globalAlpha = Math.max(0, alpha);
              ctx.drawImage(sprite, -s / 2, -s / 2, s, s);
              ctx.restore();
            }
          }
          ctx.globalAlpha = 1;
        }
      }

      // 3. 顶栏串灯指尖拂过阻尼单摆
      this.brushStringLights(now);
      this.updateStringLights(dt);

      // 4. 工作台左上 pine_canopy.webp 轻柔视差（含 <0.05px 脏检查）
      const canopyMoving = this.updateCanopyParallax(dt);

      // 无常驻飘雪且所有指针交互已归位时自动休眠，零空闲功耗
      const needNextFrame =
        this.motionPref.snow ||
        this.trailActiveCount > 0 ||
        this.activeBulbs > 0 ||
        canopyMoving ||
        pointerFresh;

      if (needNextFrame) {
        this.rafId = requestAnimationFrame(this.boundTick);
      }
    }
  }

  // ===== 5. 中秋原有景深视差与金桂粒子引擎（保留中秋皮肤完整体验，增加滚动与移动端保护） =====
  class ParallaxEngine {
    constructor(backdropEl) {
      this.el = backdropEl;
      this.targetX = 0;
      this.targetY = 0;
      this.currentX = 0;
      this.currentY = 0;
      this.rafId = null;
      this.startTime = performance.now();
      this.boundOnMouseMove = this.onMouseMove.bind(this);
      this.animate = this.animate.bind(this);
    }

    start() {
      if (prefersReducedMotion() || isMobileViewport()) return;
      window.addEventListener('mousemove', this.boundOnMouseMove, { passive: true });
      if (!this.rafId) {
        this.rafId = requestAnimationFrame(this.animate);
      }
    }

    stop() {
      window.removeEventListener('mousemove', this.boundOnMouseMove);
      if (this.rafId) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    onMouseMove(e) {
      const w = window.innerWidth || 1920;
      const h = window.innerHeight || 1080;
      this.targetX = ((e.clientX / w) - 0.5) * 2;
      this.targetY = ((e.clientY / h) - 0.5) * 2;
    }

    animate(now) {
      this.rafId = null;
      if (document.hidden || document.documentElement.classList.contains('motion-scrolling')) return;

      this.currentX += (this.targetX - this.currentX) * 0.05;
      this.currentY += (this.targetY - this.currentY) * 0.05;

      const elapsed = (now - this.startTime) * 0.001;
      const idleX = Math.sin(elapsed * 0.6) * 3.0;
      const idleY = Math.cos(elapsed * 0.8) * 2.0;

      const moonX = this.currentX * 12 + idleX * 0.4;
      const moonY = this.currentY * 8 + idleY * 0.4;
      const cloudsX = this.currentX * 22;
      const scenicX = this.currentX * -10 + idleX * 0.25;
      const scenicY = this.currentY * -6 + idleY * 0.25;

      const rawCanopyX = this.currentX * -24 + idleX * 0.8;
      const canopyX = Math.max(-45, Math.min(28, rawCanopyX));
      const rawCanopyY = this.currentY * -12 + idleY * 0.8;
      const canopyY = Math.max(-25, Math.min(16, rawCanopyY));
      const canopyRot = Math.max(-0.6, Math.min(0.6, this.currentX * -0.5));

      if (this.el) {
        this.el.style.setProperty('--moon-px', `${moonX.toFixed(2)}px`);
        this.el.style.setProperty('--moon-py', `${moonY.toFixed(2)}px`);
        this.el.style.setProperty('--clouds-px', `${cloudsX.toFixed(2)}px`);
        this.el.style.setProperty('--scenic-px', `${scenicX.toFixed(2)}px`);
        this.el.style.setProperty('--scenic-py', `${scenicY.toFixed(2)}px`);
        this.el.style.setProperty('--canopy-px', `${canopyX.toFixed(2)}px`);
        this.el.style.setProperty('--canopy-py', `${canopyY.toFixed(2)}px`);
        this.el.style.setProperty('--canopy-rot', `${canopyRot.toFixed(2)}deg`);
      }

      this.rafId = requestAnimationFrame(this.animate);
    }
  }

  class OsmanthusPetalEngine {
    constructor() {
      this.canvas = null;
      this.ctx = null;
      this.petals = [];
      this.sparkles = [];
      this.images = [];
      this.animId = null;
      this.isRunning = false;
      this.mouse = { x: -9999, y: -9999, vx: 0, vy: 0, lastX: -9999, lastY: -9999, lastTime: performance.now() };
      this.cleanupFns = [];
    }

    start() {
      if (this.isRunning || prefersReducedMotion() || isMobileViewport()) return;

      this.initCanvas();
      this.loadPetalImages();
      this.createPetals();
      this.createSparkles();
      this.bindEvents();

      this.isRunning = true;
      this.animate = this.animate.bind(this);
      this.animId = requestAnimationFrame(this.animate);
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
        if (document.body && document.body.prepend) {
          document.body.prepend(canvas);
        } else if (document.body) {
          document.body.appendChild(canvas);
        }
      }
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
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    loadPetalImages() {
      const files = ['petal_1.webp', 'petal_2.webp', 'petal_3.webp', 'petal_4.webp'];
      this.images = files.map(f => {
        const img = new Image();
        img.src = `${MIDAUTUMN_ASSET_BASE}/${f}`;
        return img;
      });
    }

    createPetals() {
      const count = 44;
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.petals = [];

      for (let i = 0; i < count; i++) {
        const z = 0.35 + Math.random() * 0.75;
        this.petals.push({
          x: Math.random() * w,
          y: Math.random() * h,
          z,
          imgIdx: i % 4,
          baseSize: 12 + Math.random() * 14,
          vx: (0.35 + Math.random() * 0.65) * z,
          vy: (0.75 + Math.random() * 1.15) * z,
          rotZ: Math.random() * Math.PI * 2,
          vRotZ: (Math.random() - 0.5) * 0.035,
          rotX: Math.random() * Math.PI * 2,
          vRotX: 0.015 + Math.random() * 0.03,
          rotY: Math.random() * Math.PI * 2,
          vRotY: 0.012 + Math.random() * 0.025,
          swayPhase: Math.random() * Math.PI * 2,
          swaySpeed: 0.012 + Math.random() * 0.018,
          opacity: (0.6 + Math.random() * 0.38) * (0.65 + z * 0.35),
          pushX: 0,
          pushY: 0
        });
      }
    }

    createSparkles() {
      const count = 32;
      const w = window.innerWidth;
      const h = window.innerHeight;
      this.sparkles = [];

      for (let i = 0; i < count; i++) {
        this.sparkles.push({
          x: Math.random() * w,
          y: Math.random() * h,
          radius: 1.0 + Math.random() * 1.8,
          alpha: 0.2 + Math.random() * 0.7,
          pulseSpeed: 0.015 + Math.random() * 0.025,
          vy: 0.3 + Math.random() * 0.5,
          vx: (Math.random() - 0.4) * 0.3,
          color: Math.random() > 0.3 ? '#ffd666' : '#fff'
        });
      }
    }

    bindEvents() {
      const onResize = () => this.resize();
      window.addEventListener('resize', onResize, { passive: true });
      this.cleanupFns.push(() => window.removeEventListener('resize', onResize));

      const onMouseMove = (e) => {
        const now = performance.now();
        const dt = Math.max((now - this.mouse.lastTime) / 1000, 0.016);
        if (this.mouse.lastX > -9000) {
          this.mouse.vx = (e.clientX - this.mouse.lastX) / dt * 0.03;
          this.mouse.vy = (e.clientY - this.mouse.lastY) / dt * 0.03;
        }
        this.mouse.x = e.clientX;
        this.mouse.y = e.clientY;
        this.mouse.lastX = e.clientX;
        this.mouse.lastY = e.clientY;
        this.mouse.lastTime = now;
      };
      window.addEventListener('mousemove', onMouseMove, { passive: true });
      this.cleanupFns.push(() => window.removeEventListener('mousemove', onMouseMove));

      const onScrollIdle = () => {
        if (this.isRunning && !document.hidden && !this.animId) {
          this.animId = requestAnimationFrame(this.animate);
        }
      };
      document.addEventListener('motion-scroll-idle', onScrollIdle);
      this.cleanupFns.push(() => document.removeEventListener('motion-scroll-idle', onScrollIdle));
    }

    animate() {
      this.animId = null;
      if (!this.isRunning || !this.ctx || !this.canvas) return;
      if (document.hidden || document.documentElement.classList.contains('motion-scrolling')) return;

      const w = window.innerWidth;
      const h = window.innerHeight;
      this.ctx.clearRect(0, 0, w, h);

      this.mouse.vx *= 0.88;
      this.mouse.vy *= 0.88;
      const mx = this.mouse.x;
      const my = this.mouse.y;

      for (let sIdx = this.sparkles.length - 1; sIdx >= 0; sIdx--) {
        const s = this.sparkles[sIdx];
        s.alpha += Math.sin(performance.now() * 0.003 + sIdx) * s.pulseSpeed;
        s.y += s.vy;
        s.x += s.vx;
        if (s.y > h + 10) {
          s.y = -10;
          s.x = Math.random() * w;
        }
        const clampedAlpha = Math.max(0, Math.min(1, s.alpha));
        this.ctx.save();
        this.ctx.fillStyle = s.color;
        this.ctx.globalAlpha = clampedAlpha;
        this.ctx.beginPath();
        this.ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
        this.ctx.fill();
        this.ctx.restore();
      }

      for (let i = this.petals.length - 1; i >= 0; i--) {
        const p = this.petals[i];
        p.rotZ += p.vRotZ;
        p.rotX += p.vRotX;
        p.rotY += p.vRotY;
        p.swayPhase += p.swaySpeed;

        if (mx > -9000) {
          const dx = p.x - mx;
          const dy = p.y - my;
          const dist = Math.hypot(dx, dy);
          if (dist < 140 && dist > 1) {
            const force = (1 - dist / 140) * 4.5;
            p.pushX += (dx / dist) * force + this.mouse.vx * 0.25;
            p.pushY += (dy / dist) * force + this.mouse.vy * 0.25;
          }
        }

        p.pushX *= 0.93;
        p.pushY *= 0.93;
        p.x += p.vx + Math.sin(p.swayPhase) * 0.75 + p.pushX;
        p.y += p.vy + p.pushY;

        if (p.y > h + 35) {
          p.y = -30;
          p.x = Math.random() * w;
          p.pushX = 0;
          p.pushY = 0;
        }
        if (p.x > w + 35) p.x = -35;
        else if (p.x < -35) p.x = w + 35;

        const scaleX = Math.cos(p.rotY) * p.z;
        const scaleY = Math.sin(p.rotX) * p.z;
        const size = p.baseSize;

        this.ctx.save();
        this.ctx.translate(p.x, p.y);
        this.ctx.scale(scaleX, scaleY);
        this.ctx.rotate(p.rotZ);
        this.ctx.globalAlpha = Math.max(0, Math.min(1, p.opacity));

        const img = this.images[p.imgIdx];
        if (img && img.complete && img.naturalWidth > 0) {
          this.ctx.drawImage(img, -size / 2, -size / 2, size, size);
        } else {
          this.ctx.fillStyle = '#ffd666';
          this.ctx.beginPath();
          this.ctx.ellipse(0, 0, size * 0.45, size * 0.25, 0, 0, Math.PI * 2);
          this.ctx.fill();
        }
        this.ctx.restore();
      }

      this.animId = requestAnimationFrame(this.animate);
    }
  }

  // ===== 6. 场景 DOM 挂载与清理（圣诞 + 中秋隔离管理） =====
  let midautumnBackdropEl = null;
  let midautumnParallax = null;
  const petalEngine = new OsmanthusPetalEngine();

  let christmasBackdropEl = null;
  const christmasTicker = new ChristmasMotionTicker();

  function ensureMidAutumnBackdrop() {
    if (!midautumnBackdropEl) {
      midautumnBackdropEl = document.getElementById('midautumnBgBackdrop');
    }
    if (!midautumnBackdropEl) {
      midautumnBackdropEl = document.createElement('div');
      midautumnBackdropEl.id = 'midautumnBgBackdrop';
      midautumnBackdropEl.className = 'midautumn-bg-backdrop';
      midautumnBackdropEl.setAttribute('aria-hidden', 'true');
      midautumnBackdropEl.innerHTML = `
        <div class="midautumn-nightsky"></div>
        <div class="midautumn-sky-glow"></div>
        <div class="midautumn-starfield"></div>
        <div class="midautumn-meteors">
          <span class="meteor m1"></span>
          <span class="meteor m2"></span>
          <span class="meteor m3"></span>
        </div>
        <div class="midautumn-scenic-art" id="midautumnScenic"></div>
        <div class="midautumn-clouds" id="midautumnClouds"></div>
        <div class="midautumn-river-mist"></div>
        <div class="midautumn-water-waves"></div>
        <div class="midautumn-water-reflections"></div>
        <div class="midautumn-lanterns">
          <div class="midautumn-lantern lantern-1"><span class="lantern-flame"></span></div>
          <div class="midautumn-lantern lantern-2"><span class="lantern-flame"></span></div>
          <div class="midautumn-lantern lantern-3"><span class="lantern-flame"></span></div>
        </div>
        <div class="midautumn-celestial-moon" id="midautumnMoon">
          <div class="moon-halo-outer"></div>
          <div class="moon-halo"></div>
          <div class="moon-corona"></div>
          <img class="moon-img" src="${MIDAUTUMN_ASSET_BASE}/moon_luminous.webp" alt="">
          <div class="moon-wisp"></div>
          <div class="moon-wisp wisp-2"></div>
        </div>
        <div class="midautumn-canopy-wrap" id="midautumnCanopy">
          <img class="canopy-img" src="${MIDAUTUMN_ASSET_BASE}/bough_canopy.webp" alt="">
        </div>
        <div class="midautumn-fireflies">
          <span class="firefly f1"></span><span class="firefly f2"></span>
          <span class="firefly f3"></span><span class="firefly f4"></span>
          <span class="firefly f5"></span><span class="firefly f6"></span>
          <span class="firefly f7"></span><span class="firefly f8"></span>
          <span class="firefly f9"></span><span class="firefly f10"></span>
        </div>
      `;
      if (document.body && document.body.prepend) {
        document.body.prepend(midautumnBackdropEl);
      } else if (document.body) {
        document.body.appendChild(midautumnBackdropEl);
      }
    }
    if (!midautumnParallax && midautumnBackdropEl) {
      midautumnParallax = new ParallaxEngine(midautumnBackdropEl);
    }
  }

  function removeMidAutumnBackdrop() {
    if (midautumnParallax) {
      midautumnParallax.stop();
      midautumnParallax = null;
    }
    if (midautumnBackdropEl && midautumnBackdropEl.parentNode) {
      midautumnBackdropEl.parentNode.removeChild(midautumnBackdropEl);
    }
    midautumnBackdropEl = null;
  }

  function ensureChristmasBackdrop() {
    if (!christmasBackdropEl) {
      christmasBackdropEl = document.getElementById('christmasBgBackdrop');
    }
    if (!christmasBackdropEl) {
      christmasBackdropEl = document.createElement('div');
      christmasBackdropEl.id = 'christmasBgBackdrop';
      christmasBackdropEl.className = 'christmas-bg-backdrop';
      christmasBackdropEl.setAttribute('aria-hidden', 'true');
      christmasBackdropEl.innerHTML = `
        <div class="christmas-nightsky"></div>
        <div class="christmas-scenic-art"></div>
        <div class="christmas-hearth-glow"></div>
        <div class="christmas-side-bough christmas-side-bough-left"></div>
        <div class="christmas-side-bough christmas-side-bough-right"></div>
        <div class="christmas-canopy-wrap" id="christmasCanopy">
          <img class="christmas-canopy-img" src="${CHRISTMAS_ASSET_BASE}/pine_canopy.webp?v=1" alt="">
        </div>
      `;
      if (document.body && document.body.prepend) {
        document.body.prepend(christmasBackdropEl);
      } else if (document.body) {
        document.body.appendChild(christmasBackdropEl);
      }
    }
    return christmasBackdropEl;
  }

  function ensureChristmasTopbarDecor() {
    const header = document.querySelector('.start-topbar, .desktop-topbar');
    if (!header) return { headerEl: null, bulbEls: [] };

    // 1. 顶栏慢呼吸串灯（@tobyj MIT 改良 + 单摆变量接口）
    let rope = header.querySelector('.christmas-lightrope');
    if (!rope) {
      rope = document.createElement('div');
      rope.className = 'christmas-lightrope';
      rope.setAttribute('aria-hidden', 'true');
      const bulbCount = 24;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < bulbCount; i++) {
        const bulb = document.createElement('span');
        const hueClass = `xmas-bulb-c${i % 4}`;
        const phaseClass = `xmas-bulb-p${i % 3}`;
        bulb.className = `xmas-bulb ${hueClass} ${phaseClass}`;
        frag.appendChild(bulb);
      }
      rope.appendChild(frag);
      header.appendChild(rope);
    }

    // 2. 顶栏壁炉雪人小摆件（<=960px 自动隐藏）
    let ornament = header.querySelector('.christmas-header-ornament');
    if (!ornament) {
      ornament = document.createElement('div');
      ornament.className = 'christmas-header-ornament';
      ornament.setAttribute('aria-hidden', 'true');
      ornament.innerHTML = `<img class="xmas-ornament-hearth" src="${CHRISTMAS_ASSET_BASE}/hearth_ornament.webp?v=1" alt="">`;
      header.appendChild(ornament);
    }

    return {
      headerEl: header,
      bulbEls: Array.from(rope.querySelectorAll('.xmas-bulb'))
    };
  }

  function ensureChristmasCardSparkles() {
    const cards = document.querySelectorAll(
      '.hero-search-card, .bookmarks-card, .player-card, .grid-widget[data-widget-type="smart-search"] .glass-card, .grid-widget[data-widget-type="bookmarks"] .glass-card, .grid-widget[data-widget-type="mini-radio"] .glass-card'
    );
    cards.forEach((card, cardIdx) => {
      if (card.querySelector('.xmas-snow-sparkles')) return;
      const wrap = document.createElement('div');
      wrap.className = 'xmas-snow-sparkles';
      wrap.setAttribute('aria-hidden', 'true');
      const positions = cardIdx === 0
        ? [10, 26, 44, 63, 78, 91]
        : [14, 34, 58, 76, 89];
      positions.forEach((leftPct, idx) => {
        const s = document.createElement('span');
        s.className = `xmas-snow-sparkle sp-${(idx + cardIdx) % 3}`;
        s.style.left = `${leftPct}%`;
        s.textContent = '✦';
        wrap.appendChild(s);
      });
      card.appendChild(wrap);
    });
  }

  function removeChristmasDecor() {
    christmasTicker.stop();
    if (christmasBackdropEl && christmasBackdropEl.parentNode) {
      christmasBackdropEl.parentNode.removeChild(christmasBackdropEl);
    }
    christmasBackdropEl = null;
    document.querySelectorAll('.christmas-lightrope, .christmas-header-ornament, .xmas-snow-sparkles').forEach(el => {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
  }

  // ===== 7. 顶栏皮肤切换按钮与统一「氛围与皮肤中心」联动（含双独立动效开关） =====
  let popoverEl = null;

  function hasUnifiedAtmospherePopover() {
    return !!(document.getElementById('lightingPopover') && document.getElementById('lightingMenuBtn'));
  }

  function ensureSkinButtons() {
    // 手机端移除任何残留的手机皮肤入口，不注入按钮
    const staleMobile = document.getElementById('mobileFestivalSkinBtn');
    if (staleMobile) staleMobile.remove();

    // 当工作台已启用统一「氛围与皮肤中心」(#lightingPopover) 时，不再注入重复的顶栏皮肤按钮与旧弹层
    if (!hasUnifiedAtmospherePopover()) {
      const topbarActions = document.querySelector('.topbar-actions');
      let btn = document.getElementById('festivalSkinBtn');
      if (!btn && topbarActions) {
        btn = document.createElement('button');
        btn.id = 'festivalSkinBtn';
        btn.type = 'button';
        btn.className = 'btn-action skin-switch-btn';
        btn.title = '切换节日皮肤与动效';
        btn.innerHTML = `
          <span class="skin-switch-icon" aria-hidden="true">🌿</span>
          <span class="skin-switch-label">皮肤</span>
          <span class="skin-switch-badge">常态</span>
        `;
        topbarActions.insertBefore(btn, topbarActions.firstChild);
      }

      if (btn && !btn.dataset.bound) {
        btn.dataset.bound = '1';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (isMobileViewport()) return;
          toggleSkinPopover(btn);
        });
      }
    }

    updateSkinButtonsUI();
    syncMotionButtonsUI();
  }

  function updateSkinButtonsUI() {
    const activeSkin = getActiveSkinId();
    const pref = getPreference();
    const btn = document.getElementById('festivalSkinBtn');

    if (btn) {
      const icon = btn.querySelector('.skin-switch-icon');
      const label = btn.querySelector('.skin-switch-label');
      const badge = btn.querySelector('.skin-switch-badge');

      btn.classList.remove('active', 'is-christmas', 'is-midautumn');

      if (activeSkin === 'christmas') {
        if (icon) icon.textContent = '🎄';
        if (label) label.textContent = '圣诞';
        if (badge) badge.textContent = pref === 'auto' ? '节气' : '开启';
        btn.classList.add('active', 'is-christmas');
        btn.setAttribute('aria-label', '当前皮肤：圣诞 · 雪松暖冬');
      } else if (activeSkin === 'midautumn') {
        if (icon) icon.textContent = '🥮';
        if (label) label.textContent = '中秋';
        if (badge) badge.textContent = pref === 'auto' ? '节气' : '开启';
        btn.classList.add('active', 'is-midautumn');
        btn.setAttribute('aria-label', '当前皮肤：中秋 · 月满桂香');
      } else {
        if (icon) icon.textContent = '🌿';
        if (label) label.textContent = '皮肤';
        if (badge) badge.textContent = '常态';
        btn.setAttribute('aria-label', '当前皮肤：常态 · 绿意花房');
      }
    }

    // 同步工作台统一「氛围与皮肤中心」控件（若已渲染）
    const skinGroup = document.getElementById('atmosphereSkinGroup');
    if (skinGroup && typeof skinGroup.querySelectorAll === 'function') {
      skinGroup.querySelectorAll('[data-skin-choice]').forEach((card) => {
        const target = card.getAttribute('data-skin-choice');
        const isSelected = target === 'auto' ? pref === 'auto' : activeSkin === target;
        card.classList.toggle('is-active', isSelected);
        card.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      });
    }

    const xmasMotionRow = document.getElementById('atmosphereXmasMotionRow');
    if (xmasMotionRow) {
      xmasMotionRow.hidden = (activeSkin !== 'christmas');
    }

    // 同步工作台时空光影面板兼容开关
    const midToggle = document.getElementById('midautumnSkinToggle');
    const midTag = document.getElementById('midautumnStatusTag');
    if (midToggle) midToggle.checked = (activeSkin === 'midautumn');
    if (midTag) {
      midTag.textContent = activeSkin === 'midautumn'
        ? '已开启'
        : (isMidAutumnPeriod() ? '佳节开启' : '已停用');
    }

    const xmasToggle = document.getElementById('christmasSkinToggle');
    const xmasTag = document.getElementById('christmasStatusTag');
    if (xmasToggle) xmasToggle.checked = (activeSkin === 'christmas');
    if (xmasTag) {
      xmasTag.textContent = activeSkin === 'christmas'
        ? '已开启'
        : (isChristmasPeriod() ? '圣诞周开启' : '已停用');
    }
  }

  function syncMotionButtonsUI() {
    const motion = getMotionPref();
    const roots = [popoverEl, document.getElementById('lightingPopover')].filter(Boolean);
    roots.forEach((container) => {
      if (typeof container.querySelector !== 'function') return;
      const snowBtn = container.querySelector('[data-motion-key="snow"]');
      const cursorBtn = container.querySelector('[data-motion-key="cursor"]');
      if (snowBtn) {
        snowBtn.setAttribute('aria-pressed', motion.snow ? 'true' : 'false');
        snowBtn.classList.toggle('is-on', motion.snow);
      }
      if (cursorBtn) {
        cursorBtn.setAttribute('aria-pressed', motion.cursor ? 'true' : 'false');
        cursorBtn.classList.toggle('is-on', motion.cursor);
      }
    });
  }

  function ensurePopoverMenu() {
    if (popoverEl) return popoverEl;

    popoverEl = document.createElement('div');
    popoverEl.className = 'skin-popover-menu';
    popoverEl.setAttribute('role', 'dialog');
    popoverEl.setAttribute('aria-label', '节日皮肤与动效选择');
    document.body.appendChild(popoverEl);

    document.addEventListener('click', (e) => {
      if (popoverEl && popoverEl.classList.contains('open')) {
        if (!popoverEl.contains(e.target) && !e.target.closest('.skin-switch-btn')) {
          closeSkinPopover();
        }
      }
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && popoverEl && popoverEl.classList.contains('open')) {
        closeSkinPopover();
      }
    });

    return popoverEl;
  }

  function renderPopoverContent() {
    if (!popoverEl) return;
    const pref = getPreference();
    const activeSkin = getActiveSkinId();
    const motion = getMotionPref();
    const inXmas = isChristmasPeriod();
    const inMid = isMidAutumnPeriod();
    const autoBadge = inXmas ? '圣诞期生效' : (inMid ? '中秋期生效' : '日常保持常态');

    const motionControlsHtml = activeSkin === 'christmas'
      ? `
        <div class="skin-motion-toggles" role="group" aria-label="圣诞动效独立开关">
          <button type="button" class="skin-motion-pill ${motion.snow ? 'is-on' : ''}" data-motion-key="snow" aria-pressed="${motion.snow ? 'true' : 'false'}">❄️ 景深飘雪</button>
          <button type="button" class="skin-motion-pill ${motion.cursor ? 'is-on' : ''}" data-motion-key="cursor" aria-pressed="${motion.cursor ? 'true' : 'false'}">✨ 鼠标灵动</button>
        </div>
      `
      : '';

    popoverEl.innerHTML = `
      <div class="skin-popover-header">
        <span class="skin-popover-title">✨ 节日皮肤与氛围</span>
        <button type="button" class="skin-popover-close" id="skinPopoverCloseBtn" title="关闭" aria-label="关闭">✕</button>
      </div>
      <div class="skin-option-list">
        <div class="skin-option-group ${activeSkin === 'christmas' ? 'is-active-group' : ''}">
          <button type="button" class="skin-option-item ${pref === 'christmas' || (pref === 'auto' && activeSkin === 'christmas') ? 'active' : ''}" data-skin-target="christmas">
            <span class="skin-option-icon">🎄</span>
            <div class="skin-option-info">
              <div class="skin-option-name">
                <span>圣诞 · 雪松暖冬</span>
                <span class="skin-option-badge">冬日限定</span>
              </div>
              <div class="skin-option-desc">深雪松夜幕 · 暖奶油手账 · 景深飘雪</div>
            </div>
          </button>
          ${motionControlsHtml}
        </div>

        <button type="button" class="skin-option-item ${pref === 'midautumn' || (pref === 'auto' && activeSkin === 'midautumn') ? 'active' : ''}" data-skin-target="midautumn">
          <span class="skin-option-icon">🥮</span>
          <div class="skin-option-info">
            <div class="skin-option-name">
              <span>中秋 · 月满桂香</span>
              <span class="skin-option-badge">佳节限定</span>
            </div>
            <div class="skin-option-desc">月满水乡 · 桂雨流光 · 沉浸夜色</div>
          </div>
        </button>

        <button type="button" class="skin-option-item ${pref === 'default' ? 'active' : ''}" data-skin-target="default">
          <span class="skin-option-icon">🌿</span>
          <div class="skin-option-info">
            <div class="skin-option-name">
              <span>常态 · 绿意森林</span>
            </div>
            <div class="skin-option-desc">经典小松绿，通透轻盈护眼</div>
          </div>
        </button>

        <button type="button" class="skin-option-item ${pref === 'auto' ? 'active' : ''}" data-skin-target="auto">
          <span class="skin-option-icon">⚙️</span>
          <div class="skin-option-info">
            <div class="skin-option-name">
              <span>随节气自然启用</span>
              <span class="skin-option-badge">${autoBadge}</span>
            </div>
            <div class="skin-option-desc">圣诞周(12.20-12.28)与中秋六天自动点亮</div>
          </div>
        </button>
      </div>
      <div class="skin-popover-footer">
        独立动效开关支持四站跨标签实时同步
      </div>
    `;

    popoverEl.querySelector('#skinPopoverCloseBtn')?.addEventListener('click', closeSkinPopover);

    popoverEl.querySelectorAll('.skin-option-item').forEach(item => {
      item.addEventListener('click', () => {
        const target = item.getAttribute('data-skin-target');
        setPreference(target, { transition: true });
        renderPopoverContent();
        if (target !== 'christmas') {
          setTimeout(closeSkinPopover, 220);
        }
      });
    });

    popoverEl.querySelectorAll('.skin-motion-pill').forEach(pill => {
      pill.addEventListener('click', (e) => {
        e.stopPropagation();
        const key = pill.getAttribute('data-motion-key');
        const current = getMotionPref();
        if (key === 'snow' || key === 'cursor') {
          setMotionPref({ [key]: !current[key] });
        }
      });
    });
  }

  function toggleSkinPopover(anchorBtn) {
    if (isMobileViewport()) return;
    // 统一由工作台 #lightingPopover 承接皮肤与氛围切换，避免弹出重复浮层
    if (hasUnifiedAtmospherePopover()) {
      const unified = document.getElementById('lightingPopover');
      if (unified && typeof unified.togglePopover === 'function') {
        try {
          unified.togglePopover();
        } catch (e) {}
      }
      return;
    }

    const pop = ensurePopoverMenu();
    if (pop.classList.contains('open')) {
      closeSkinPopover();
      return;
    }

    renderPopoverContent();
    const rect = anchorBtn.getBoundingClientRect();
    const popW = 300;
    let left = rect.right - popW;
    if (left < 10) left = 10;
    if (left + popW > window.innerWidth - 10) left = window.innerWidth - popW - 10;
    pop.style.left = `${left}px`;
    pop.style.top = `${rect.bottom + 8}px`;
    pop.style.transform = '';

    requestAnimationFrame(() => {
      pop.classList.add('open');
    });
  }

  function closeSkinPopover() {
    if (popoverEl) {
      popoverEl.classList.remove('open');
    }
  }

  // ===== 8. 皮肤应用与全局状态切换 =====
  let activeSkinTransition = null;

  function runWithViewTransition(fn, useTransition) {
    const motionPaused = !!(document.documentElement && document.documentElement.dataset && document.documentElement.dataset.motionPaused === 'true');
    if (
      !useTransition ||
      prefersReducedMotion() ||
      motionPaused ||
      document.hidden ||
      typeof document.startViewTransition !== 'function'
    ) {
      fn();
      return;
    }
    if (activeSkinTransition) {
      try {
        if (typeof activeSkinTransition.skipTransition === 'function') {
          activeSkinTransition.skipTransition();
        }
      } catch (e) {}
      activeSkinTransition = null;
    }
    try {
      const vt = document.startViewTransition(() => fn());
      activeSkinTransition = vt;
      if (vt && vt.ready && typeof vt.ready.catch === 'function') {
        vt.ready.catch(() => {});
      }
      if (vt && vt.updateCallbackDone && typeof vt.updateCallbackDone.catch === 'function') {
        vt.updateCallbackDone.catch(() => {});
      }
      if (vt && vt.finished && typeof vt.finished.catch === 'function') {
        vt.finished
          .catch(() => {})
          .finally(() => {
            if (activeSkinTransition === vt) activeSkinTransition = null;
          });
      }
    } catch (e) {
      activeSkinTransition = null;
      fn();
    }
  }

  function applySkin(skinOrBool) {
    let skinId = skinOrBool;
    if (typeof skinOrBool === 'boolean') {
      skinId = skinOrBool ? 'midautumn' : 'default';
    }
    if (isMobileViewport()) {
      skinId = 'default';
    }

    const root = document.documentElement;
    const metaCs = document.querySelector('meta[name="color-scheme"]');

    if (skinId === 'christmas') {
      // 彻底清理中秋层
      petalEngine.stop();
      removeMidAutumnBackdrop();

      root.setAttribute('data-skin', 'christmas');
      root.removeAttribute('data-midautumn-skin');

      // 【头号防坑】外夜内暖严禁触发 data-ambience-time="night" / data-time="night" 或暗色 color-scheme！
      if (root.getAttribute('data-ambience-time') === 'night') {
        root.removeAttribute('data-ambience-time');
      }
      if (root.getAttribute('data-time') === 'night') {
        root.removeAttribute('data-time');
      }
      if (root.style && root.style.colorScheme === 'dark') {
        root.style.colorScheme = 'light';
      }
      if (metaCs) metaCs.content = 'light';
      if (window.WeatherAmbience && typeof window.WeatherAmbience.stopParticles === 'function') {
        window.WeatherAmbience.stopParticles();
      }

      const backdrop = ensureChristmasBackdrop();
      const { headerEl, bulbEls } = ensureChristmasTopbarDecor();
      ensureChristmasCardSparkles();
      christmasTicker.start(backdrop, headerEl, bulbEls);
    } else if (skinId === 'midautumn') {
      // 彻底清理圣诞层
      removeChristmasDecor();

      root.setAttribute('data-skin', 'midautumn');
      root.setAttribute('data-midautumn-skin', 'true');
      root.setAttribute('data-ambience-time', 'night');
      if (metaCs) metaCs.content = 'dark';
      if (window.WeatherAmbience && typeof window.WeatherAmbience.stopParticles === 'function') {
        window.WeatherAmbience.stopParticles();
      }

      ensureMidAutumnBackdrop();
      if (midautumnParallax) midautumnParallax.start();
      petalEngine.start();
    } else {
      removeChristmasDecor();
      petalEngine.stop();
      removeMidAutumnBackdrop();

      root.removeAttribute('data-skin');
      root.removeAttribute('data-midautumn-skin');
      if (root.getAttribute('data-ambience-time') === 'night') {
        root.removeAttribute('data-ambience-time');
      }
      if (metaCs) metaCs.content = 'light';
    }

    updateSkinButtonsUI();

    window.dispatchEvent(new CustomEvent('xsl-skin-changed', {
      detail: { skin: skinId, pref: getPreference() }
    }));
    window.dispatchEvent(new CustomEvent('xsl-midautumn-skin-changed', {
      detail: { enabled: skinId === 'midautumn', skin: skinId }
    }));
  }

  function setPreference(pref, opts = {}) {
    try {
      if (pref === 'auto') {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(LEGACY_STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, pref);
        localStorage.setItem(LEGACY_STORAGE_KEY, pref === 'midautumn' ? 'on' : 'off');
      }
    } catch (e) {}

    const targetSkin = getActiveSkinId();
    runWithViewTransition(() => applySkin(targetSkin), !!opts.transition);
  }

  function setEnabled(enable) {
    setPreference(enable ? 'midautumn' : 'default', { transition: true });
  }

  function setChristmasEnabled(enable) {
    setPreference(enable ? 'christmas' : 'default', { transition: true });
  }

  function toggle() {
    setEnabled(!isEnabled());
  }

  function toggleChristmas() {
    setChristmasEnabled(!isChristmasEnabled());
  }

  // ===== 9. 跨标签页同步、视口与无障碍监听 =====
  window.addEventListener('storage', (e) => {
    if (!e) return;
    if (e.key === STORAGE_KEY || e.key === LEGACY_STORAGE_KEY) {
      applySkin(getActiveSkinId());
      if (popoverEl && popoverEl.classList.contains('open')) {
        renderPopoverContent();
      }
    } else if (e.key === MOTION_STORAGE_KEY) {
      christmasTicker.setMotionPref(getMotionPref());
      syncMotionButtonsUI();
    }
  });

  if (window.matchMedia) {
    const mobileMq = window.matchMedia('(max-width: 768px)');
    const onMqChange = () => {
      if (mobileMq.matches) closeSkinPopover();
      applySkin(getActiveSkinId());
    };
    if (typeof mobileMq.addEventListener === 'function') {
      mobileMq.addEventListener('change', onMqChange);
    }

    const reducedMq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onReducedChange = () => {
      applySkin(getActiveSkinId());
    };
    if (typeof reducedMq.addEventListener === 'function') {
      reducedMq.addEventListener('change', onReducedChange);
    }
  }

  // 中秋模式页面后台/滚动挂起联动
  document.addEventListener('visibilitychange', () => {
    if (getActiveSkinId() !== 'midautumn') return;
    if (document.visibilityState === 'hidden') {
      if (midautumnParallax) midautumnParallax.stop();
      if (petalEngine.isRunning && petalEngine.animId) {
        cancelAnimationFrame(petalEngine.animId);
        petalEngine.animId = null;
      }
    } else if (document.visibilityState === 'visible') {
      if (midautumnParallax) midautumnParallax.start();
      if (petalEngine.isRunning && !petalEngine.animId) {
        petalEngine.animId = requestAnimationFrame(petalEngine.animate);
      }
    }
  });

  document.addEventListener('motion-scroll-idle', () => {
    if (getActiveSkinId() === 'midautumn' && midautumnParallax && !midautumnParallax.rafId && !document.hidden) {
      midautumnParallax.rafId = requestAnimationFrame(midautumnParallax.animate);
    }
  });

  // 响应 WCAG 2.2.2 全局动态暂停控制，立即挂起或恢复节日粒子 RAF
  window.addEventListener('xsl-motion-paused-changed', (e) => {
    const paused = !!(e && e.detail && e.detail.paused);
    const active = getActiveSkinId();
    if (active === 'christmas') {
      if (paused) {
        christmasTicker.stop();
      } else if (!prefersReducedMotion() && !isMobileViewport()) {
        const backdrop = ensureChristmasBackdrop();
        const { headerEl, bulbEls } = ensureChristmasTopbarDecor();
        christmasTicker.start(backdrop, headerEl, bulbEls);
      }
    } else if (active === 'midautumn') {
      if (paused) {
        if (midautumnParallax) midautumnParallax.stop();
        petalEngine.stop();
      } else if (!prefersReducedMotion() && !isMobileViewport()) {
        ensureMidAutumnBackdrop();
        if (midautumnParallax) midautumnParallax.start();
        petalEngine.start();
      }
    }
  });

  // ===== 10. 挂载全局公共 API（100% 兼容 XSLFestivalSkin 与 MidAutumnSkin） =====
  function init() {
    applySkin(getActiveSkinId());
    ensureSkinButtons();
  }

  window.XSLFestivalSkin = {
    SKINS,
    init,
    isEnabled,
    isChristmasEnabled,
    isChristmasPeriod,
    isMidAutumnPeriod,
    isMobileViewport,
    getPreference,
    setPreference,
    getActiveSkinId,
    getMotionPref,
    setMotionPref,
    setEnabled,
    setChristmasEnabled,
    toggle,
    toggleChristmas,
    applySkin,
    toggleSkinPopover
  };
  window.MidAutumnSkin = window.XSLFestivalSkin;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
