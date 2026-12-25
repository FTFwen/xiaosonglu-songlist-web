/**
 * motion.js - 小松绿全站动效交互引擎 · 手账伴侣与微交互
 * 包含：
 * 1. 卡片全向 3D 鼠标跟随浮动与光泽反射 (Interactive 3D Mouse Tilt & Sheen)
 * 2. 指尖星光与松针仙女粉光标拖尾 (Sparkle Cursor Dust Trail)
 * 3. 清晨极光柔光呼吸层 (Ambient Aurora Glow Layer)
 * 4. 非触发式全站自然微生态画布 (Ambient Flora & Melody Breeze Canvas)
 * 5. 正在播放时的旋律音符浮空 (Playing Melody Ambient Notes)
 * 6. 手账盖章星光粒子爆发 (Stamp Sparkles Burst)
 * 7. 浮动播放舱优雅升起与降落动效管理 (Player Bar Motion Deck)
 */

(function () {
  'use strict';

  // 检查减弱动态偏好
  const prefersReducedMotion = () =>
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 检查是否具备精细指针（桌面鼠标）
  const isFinePointer = () =>
    window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  // 长列表页与触屏设备优先保证滚动帧率：窄屏或粗指针不启动常驻逐帧环境动效。
  const useLiteMotion = () => window.innerWidth <= 768 || !isFinePointer();

  // 主站桌面端旗舰光影系统（index.html / buttons / memes）启用时，让渡重复背景/微尘/水波/通用白光斑
  const hasLightingV2 = () => document.documentElement.dataset.lightingV2 === 'on';

  // WCAG 2.2.2：常态光影切至静态模式时，全局静默装饰性动效（节日皮肤让位态不受影响）
  const isLightingV2Static = () =>
    hasLightingV2() &&
    !document.documentElement.dataset.skin &&
    document.documentElement.dataset.lightingMotion === 'static';

  // 桌面长列表滚动时冻结装饰层，停下来后恢复；不改变卡片样式。
  let scrolling = false;
  let scrollIdleTimer = null;
  window.addEventListener('scroll', () => {
    if (useLiteMotion()) return;
    if (!scrolling) {
      scrolling = true;
      document.documentElement.classList.add('motion-scrolling');
    }
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(() => {
      scrolling = false;
      document.documentElement.classList.remove('motion-scrolling');
      document.dispatchEvent(new Event('motion-scroll-idle'));
    }, 160);
  }, { passive: true });

  /* ==========================================================================
     1. 清晨极光柔光呼吸背景注入 (Ambient Aurora Glow Layer)
     ========================================================================== */
  function initAmbientAurora() {
    if (hasLightingV2()) return;
    if (prefersReducedMotion() || useLiteMotion() || document.getElementById('ambientAuroraBg')) return;
    const auroraWrap = document.createElement('div');
    auroraWrap.id = 'ambientAuroraBg';
    auroraWrap.setAttribute('aria-hidden', 'true');
    auroraWrap.innerHTML = `
      <div class="aurora-orb aurora-orb-1"></div>
      <div class="aurora-orb aurora-orb-2"></div>
    `;
    document.body.prepend(auroraWrap);
  }

  /* ==========================================================================
     2. 卡片全向 3D 鼠标跟随倾斜与光斑流动 (Interactive 3D Tilt & Light Sheen)
     ========================================================================== */
  function initCard3DTilt() {
    if (useLiteMotion() || prefersReducedMotion()) return;

    const isTiltStatic = () =>
      hasLightingV2() &&
      !document.documentElement.dataset.skin &&
      document.documentElement.dataset.lightingMotion === 'static';

    let activeCard = null;
    let cardRect = null;
    let rafId = null;
    let mousePos = { x: 0, y: 0 };
    const settlingCards = new Map();

    function cancelPendingFrame() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }

    function cancelCardSettle(card) {
      if (!card) return;
      const entry = settlingCards.get(card);
      if (entry) {
        clearTimeout(entry.timer);
        if (typeof card.removeEventListener === 'function') {
          card.removeEventListener('transitionend', entry.onEnd);
        }
        settlingCards.delete(card);
      }
      card.classList.remove('motion-tilt-settling');
    }

    function flushAllSettling() {
      settlingCards.forEach((entry, card) => {
        clearTimeout(entry.timer);
        if (typeof card.removeEventListener === 'function') {
          card.removeEventListener('transitionend', entry.onEnd);
        }
        card.classList.remove('motion-tilt-settling');
      });
      settlingCards.clear();
    }

    function updateCardTransform() {
      rafId = null;
      if (prefersReducedMotion() || isTiltStatic()) {
        clearActive(true);
        return;
      }
      if (!activeCard || !activeCard.isConnected) {
        activeCard = null;
        cardRect = null;
        return;
      }
      if (!cardRect || cardRect.width <= 0 || cardRect.height <= 0) return;

      const rawPx = (mousePos.x - cardRect.left) / cardRect.width - 0.5; // -0.5 ~ 0.5
      const rawPy = (mousePos.y - cardRect.top) / cardRect.height - 0.5; // -0.5 ~ 0.5
      const px = Math.max(-0.6, Math.min(0.6, rawPx));
      const py = Math.max(-0.6, Math.min(0.6, rawPy));

      // 卡片浮动位移跟随光标方位：
      // 精细微调幅度（原 ±9px 缩减至 ±2.8px），既保持轻盈跟手的磁吸悬浮质感，又杜绝大幅晃动失控
      const tx = (px * 5.6).toFixed(1);
      // 上下微浮动：原 -11px ~ -1px 优化为 -3.8px ~ -1.4px（底数 -2.6px 优雅上浮，上下微动 ±1.2px）
      const ty = (-2.6 + py * 2.4).toFixed(1);

      // 3D 倾斜角度跟随光标方位：从原 8.5 度缩减至克制优雅的 3.5 度
      const maxTilt = 3.5;
      const rx = (-py * maxTilt).toFixed(2);
      const ry = (px * maxTilt).toFixed(2);
      const glareX = ((px + 0.5) * 100).toFixed(1);
      const glareY = ((py + 0.5) * 100).toFixed(1);

      activeCard.style.setProperty('--tx', `${tx}px`);
      activeCard.style.setProperty('--ty', `${ty}px`);
      activeCard.style.setProperty('--tz', '4.5px');
      activeCard.style.setProperty('--rx', `${rx}deg`);
      activeCard.style.setProperty('--ry', `${ry}deg`);
      activeCard.style.setProperty('--sc', '1.012');
      if (hasLightingV2() && !document.documentElement.dataset.skin) {
        activeCard.style.setProperty('--glare-opacity', '0');
      } else {
        activeCard.style.setProperty('--glare-opacity', '0.85');
        activeCard.style.setProperty('--glare-x', `${glareX}%`);
        activeCard.style.setProperty('--glare-y', `${glareY}%`);
      }
    }

    function resetCard(card, immediate = false) {
      if (!card) return;
      cancelCardSettle(card);
      const useSmoothSettle = !immediate && !prefersReducedMotion() && !isTiltStatic() && !scrolling;
      card.classList.remove('motion-tilt-active');
      card.style.setProperty('--card-trans-dur', '0.38s');
      card.style.setProperty('--card-trans-ease', 'var(--ease-spring-soft, cubic-bezier(0.22, 1, 0.36, 1))');
      card.style.transition = (hasLightingV2() && !document.documentElement.dataset.skin)
        ? ''
        : 'transform 0.38s var(--ease-spring-soft, cubic-bezier(0.22, 1, 0.36, 1)), box-shadow 0.35s ease';
      card.style.setProperty('--tx', '0px');
      card.style.setProperty('--ty', '0px');
      card.style.setProperty('--tz', '0px');
      card.style.setProperty('--rx', '0deg');
      card.style.setProperty('--ry', '0deg');
      card.style.setProperty('--sc', '1');
      card.style.setProperty('--glare-opacity', '0');

      if (useSmoothSettle) {
        // 保留同构 perspective 3D 变换 380ms 完成弹性归位，避免立刻退回 transform: none 产生瞬跳
        card.classList.add('motion-tilt-settling');
        const finish = () => cancelCardSettle(card);
        const onEnd = (e) => {
          if (e && e.target !== card) return;
          if (e && e.propertyName && e.propertyName !== 'transform') return;
          finish();
        };
        if (typeof card.addEventListener === 'function') {
          card.addEventListener('transitionend', onEnd);
        }
        const timer = setTimeout(finish, 400);
        settlingCards.set(card, { timer, onEnd });
      }
    }

    function clearActive(immediate = false) {
      if (activeCard) {
        resetCard(activeCard, immediate);
        activeCard = null;
        cardRect = null;
      }
      if (immediate) {
        flushAllSettling();
      }
      cancelPendingFrame();
    }

    function updateActiveRect() {
      if (activeCard && activeCard.isConnected) {
        cardRect = activeCard.getBoundingClientRect();
      }
    }

    // 滚轮经过卡片时不要同步读取布局；先清除倾斜，下一次 mousemove 再重新测量。
    window.addEventListener('scroll', () => clearActive(true), { passive: true });
    window.addEventListener('resize', updateActiveRect, { passive: true });

    document.addEventListener('mousemove', function (e) {
      if (scrolling || useLiteMotion()) return;
      if (prefersReducedMotion() || isTiltStatic()) {
        clearActive(true);
        return;
      }
      const card = e.target && e.target.closest
        ? e.target.closest('.song-item, .sound-btn, .history-item, .favorite-item, .fav-item, .operator-btn, .action-btn, .bookmark-item, .masthead ~ main .card, .masthead ~ section .card')
        : null;

      if (!card) {
        clearActive(false);
        return;
      }

      if (activeCard !== card) {
        if (activeCard) resetCard(activeCard, false);
        cancelCardSettle(card);
        cancelPendingFrame();
        activeCard = card;
        card.classList.add('motion-tilt-active');
        cardRect = card.getBoundingClientRect();
        card.style.setProperty('--card-trans-dur', '0.12s');
        card.style.setProperty('--card-trans-ease', 'cubic-bezier(0.2, 0.8, 0.25, 1)');
        if (hasLightingV2() && !document.documentElement.dataset.skin) {
          card.style.transition = '';
        } else {
          card.style.transition = 'transform 0.12s cubic-bezier(0.2, 0.8, 0.25, 1), box-shadow 0.25s ease-out';
        }
      }

      mousePos.x = e.clientX;
      mousePos.y = e.clientY;

      if (!rafId) {
        rafId = requestAnimationFrame(updateCardTransform);
      }
    }, { passive: true });

    document.addEventListener('mouseleave', () => clearActive(false), { passive: true });
    window.addEventListener('blur', () => clearActive(true), { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) clearActive(true);
    }, { passive: true });
    window.addEventListener('xsl-skin-changed', function () {
      if (hasLightingV2() && !document.documentElement.dataset.skin) clearActive(true);
    });
    window.addEventListener('xsl-lighting-changed', function () {
      if (isTiltStatic()) clearActive(true);
    });
  }

  /* ==========================================================================
     3. 指尖星光光标拖尾特效 (Sparkle Cursor Dust Trail)
     ========================================================================== */
  function initCursorDust() {
    if (hasLightingV2()) return;
    if (useLiteMotion() || prefersReducedMotion()) return;

    let lastTime = 0;
    let lastX = 0;
    let lastY = 0;

    // 自然温润的林间暖阳与松绿微尘色盘（自带柔和半透明）
    const DUST_PALETTE = [
      'rgba(138, 168, 92, 0.65)',   // 松针清绿
      'rgba(235, 198, 120, 0.68)',  // 晨曦暖金
      'rgba(175, 212, 150, 0.60)',  // 嫩叶浅青
      'rgba(245, 226, 175, 0.70)',  // 柔和光斑米金
      'rgba(196, 170, 130, 0.55)',  // 暖木柔杏
      'rgba(152, 195, 128, 0.62)'   // 晨露草绿
    ];
    // 极小比例点缀的极简微星（无大花朵/大图标）
    const MICRO_SPARKLES = ['✦', '⋆', '·'];

    document.addEventListener('mousemove', function (e) {
      if (scrolling || document.documentElement.dataset.skin === 'christmas') return;
      if (prefersReducedMotion() || useLiteMotion()) return;
      const now = performance.now();
      if (now - lastTime < 32) return; // 约 30fps，保持连贯柔和而不产生视觉堆叠

      // 距离阈值检测：仅当光标移动超过 6px 时才释放微尘，静止或原位微颤时不产生
      const dist = Math.hypot(e.clientX - lastX, e.clientY - lastY);
      if (dist < 6 && lastTime !== 0) return;

      lastTime = now;
      lastX = e.clientX;
      lastY = e.clientY;

      // 如果当前鼠标在输入框上，不发射微尘以免干扰打字
      if (e.target.closest('input, textarea')) return;

      const dust = document.createElement('span');
      dust.className = 'cursor-dust';

      // 85% 为极细微的光晕微粒圆点，15% 为精致纤细的微型十字星辰
      const isSparkle = Math.random() < 0.15;
      const color = DUST_PALETTE[Math.floor(Math.random() * DUST_PALETTE.length)];

      // 自然的微量浮力漂移（左右微拂，上下轻缓沉降或微浮）
      const dx = (Math.random() - 0.5) * 10;
      const dy = (Math.random() - 0.35) * 8;
      const opacity = (Math.random() * 0.2 + 0.5).toFixed(2); // 0.50 ~ 0.70 柔和半透明

      dust.style.setProperty('--dx', `${dx.toFixed(1)}px`);
      dust.style.setProperty('--dy', `${dy.toFixed(1)}px`);
      dust.style.setProperty('--dust-op', opacity);

      if (isSparkle) {
        dust.textContent = MICRO_SPARKLES[Math.floor(Math.random() * MICRO_SPARKLES.length)];
        dust.style.fontSize = `${Math.floor(Math.random() * 3) + 8}px`; // 8px ~ 10px 极简微星
        dust.style.color = color;
        dust.style.lineHeight = '1';
        dust.style.textShadow = `0 0 5px ${color}`;
      } else {
        // 2.5px ~ 4px 极细微林间光斑
        const size = (Math.random() * 1.8 + 2.4).toFixed(1);
        dust.style.width = `${size}px`;
        dust.style.height = `${size}px`;
        dust.style.backgroundColor = color;
        dust.style.boxShadow = `0 0 5px 1px ${color}`;
      }

      // 极轻微初始坐标分散
      const offsetX = (Math.random() - 0.5) * 4;
      const offsetY = (Math.random() - 0.5) * 4;

      dust.style.left = `${e.clientX + offsetX}px`;
      dust.style.top = `${e.clientY + offsetY}px`;
      document.body.appendChild(dust);

      setTimeout(() => dust.remove(), 620);
    }, { passive: true });
  }

  /* ==========================================================================
     4. 非触发式全站自然微生态背景画布 (Ambient Flora & Melody Breeze Canvas)
     ========================================================================== */
  function initAmbientBreezeCanvas() {
    let canvas = null;
    let ctx = null;
    let width = 0;
    let height = 0;
    let isPaused = false;
    let animId = null;
    let particles = [];
    let time = 0;
    let mouseX = -1000;
    let mouseY = -1000;
    let mouseBound = false;

    // 丰富的粒子元素：落叶、松针、音乐符号、萤火虫光斑、晨露气泡
    const MOTIFS = [
      { text: '🍃', color: '#8a9a4e', type: 'text', size: 15 },
      { text: '🌿', color: '#747f54', type: 'text', size: 14 },
      { text: '♪',  color: '#8a9a4e', type: 'text', size: 16 },
      { text: '♫',  color: '#b57d1c', type: 'text', size: 16 },
      { text: '♬',  color: '#6f7d3d', type: 'text', size: 14 },
      { text: '✦',  color: '#f4ce62', type: 'text', size: 12 },
      { text: '✨', color: '#e8b890', type: 'text', size: 12 },
      { color: '#b5d58f', type: 'dewdrop', size: 4 },
      { color: '#f4ce62', type: 'firefly', size: 3.5 }
    ];

    class AmbientParticle {
      constructor(isInitial = false) {
        this.reset(isInitial);
      }

      reset(isInitial = false) {
        this.motif = MOTIFS[Math.floor(Math.random() * MOTIFS.length)];
        this.x = Math.random() * width;
        this.y = isInitial ? Math.random() * height : height + 25;
        this.vx = (Math.random() - 0.2) * 0.5;
        this.vy = -(Math.random() * 0.6 + 0.35);
        this.size = this.motif.size * (Math.random() * 0.45 + 0.8);
        this.rot = Math.random() * Math.PI * 2;
        this.rotSpeed = (Math.random() - 0.5) * 0.025;
        this.swaySpeed = Math.random() * 0.02 + 0.012;
        this.swayOffset = Math.random() * Math.PI * 2;
        this.swayWidth = Math.random() * 0.7 + 0.35;
        this.baseOpacity = Math.random() * 0.4 + 0.35;
        this.opacity = 0;
        this.haloPhase = Math.random() * Math.PI * 2;
      }

      update(t) {
        // 微风摇曳
        this.x += this.vx + Math.sin(t * this.swaySpeed + this.swayOffset) * this.swayWidth;
        this.y += this.vy;
        this.rot += this.rotSpeed;
        this.haloPhase += 0.04;

        // 鼠标微风气流推力（靠近光标时光滑避让，生动灵敏）
        const dx = this.x - mouseX;
        const dy = this.y - mouseY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 90 && dist > 0) {
          const force = (90 - dist) / 90 * 1.5;
          this.x += (dx / dist) * force;
          this.y += (dy / dist) * force;
        }

        // 柔和淡入淡出
        if (this.y > height - 60) {
          this.opacity = Math.min(this.baseOpacity, this.opacity + 0.015);
        } else if (this.y < 80) {
          this.opacity = Math.max(0, this.opacity - 0.012);
        } else {
          this.opacity = this.baseOpacity;
        }

        if (this.y < -35 || this.x < -35 || this.x > width + 35) {
          this.reset(false);
        }
      }

      draw() {
        if (this.opacity <= 0 || !ctx) return;
        ctx.save();
        ctx.globalAlpha = this.opacity;
        ctx.translate(this.x, this.y);
        ctx.rotate(this.rot);

        if (this.motif.type === 'text') {
          ctx.font = `${this.size}px serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = this.motif.color;
          ctx.fillText(this.motif.text, 0, 0);
        } else if (this.motif.type === 'firefly') {
          const pulse = Math.sin(this.haloPhase) * 0.35 + 0.95;
          const outerR = Math.max(1, this.size * 2.2 * pulse);
          const grad = ctx.createRadialGradient(0, 0, this.size * 0.3, 0, 0, outerR);
          grad.addColorStop(0, '#ffffff');
          grad.addColorStop(0.3, this.motif.color);
          grad.addColorStop(1, 'rgba(244, 206, 98, 0)');
          ctx.beginPath();
          ctx.arc(0, 0, outerR, 0, Math.PI * 2);
          ctx.fillStyle = grad;
          ctx.fill();
        } else if (this.motif.type === 'dewdrop') {
          ctx.beginPath();
          ctx.arc(0, 0, this.size, 0, Math.PI * 2);
          ctx.fillStyle = this.motif.color;
          ctx.fill();
        }

        ctx.restore();
      }
    }

    function resize() {
      if (!canvas) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      if (ctx && typeof ctx.setTransform === 'function') {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    function ensureCanvasAndParticles() {
      if (!canvas) {
        canvas = document.getElementById('ambientBreezeCanvas');
        if (!canvas) {
          canvas = document.createElement('canvas');
          canvas.id = 'ambientBreezeCanvas';
          canvas.setAttribute('aria-hidden', 'true');
          document.body.prepend(canvas);
        }
        ctx = canvas.getContext('2d');
      }
      resize();
      if (!particles.length) {
        const count = Math.min(30, Math.max(16, Math.floor(window.innerWidth / 50)));
        for (let i = 0; i < count; i++) {
          particles.push(new AmbientParticle(true));
        }
      }
      if (!mouseBound) {
        mouseBound = true;
        window.addEventListener('mousemove', e => {
          mouseX = e.clientX;
          mouseY = e.clientY;
        }, { passive: true });
      }
    }

    function stopBreeze(hideCanvas = false) {
      if (animId) {
        cancelAnimationFrame(animId);
        animId = null;
      }
      if (ctx) {
        ctx.clearRect(0, 0, width, height);
      }
      if (hideCanvas && canvas) {
        canvas.style.display = 'none';
      }
    }

    function render() {
      animId = null;
      if (isPaused || scrolling || document.documentElement.dataset.skin) return;
      if (hasLightingV2()) return;
      if (prefersReducedMotion() || useLiteMotion() || !ctx) return;
      ctx.clearRect(0, 0, width, height);
      time++;

      for (let i = 0; i < particles.length; i++) {
        particles[i].update(time);
        particles[i].draw();
      }

      animId = requestAnimationFrame(render);
    }

    function syncBreezeState() {
      if (prefersReducedMotion() || useLiteMotion() || document.documentElement.dataset.skin) {
        stopBreeze(true);
        return;
      }
      if (hasLightingV2()) {
        stopBreeze(true);
        return;
      }
      ensureCanvasAndParticles();
      if (canvas) {
        canvas.style.display = '';
      }
      if (!isPaused && !document.hidden && !scrolling && !document.documentElement.dataset.skin && animId === null) {
        render();
      }
    }

    window.addEventListener('resize', () => {
      if (prefersReducedMotion() || useLiteMotion()) {
        stopBreeze(true);
      } else {
        syncBreezeState();
      }
    }, { passive: true });

    try {
      const reducedMq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
      if (reducedMq && typeof reducedMq.addEventListener === 'function') {
        reducedMq.addEventListener('change', syncBreezeState);
      }
    } catch (e) {}

    try {
      const mobileMq = window.matchMedia && window.matchMedia('(max-width: 768px), (hover: none) and (pointer: coarse)');
      if (mobileMq && typeof mobileMq.addEventListener === 'function') {
        mobileMq.addEventListener('change', syncBreezeState);
      }
    } catch (e) {}

    document.addEventListener('motion-scroll-idle', () => {
      if (!isPaused && !document.hidden && !document.documentElement.dataset.skin && !prefersReducedMotion() && !useLiteMotion() && animId === null) {
        syncBreezeState();
      }
    });

    window.addEventListener('xsl-skin-changed', () => {
      if (document.documentElement.dataset.skin) {
        stopBreeze(false);
      } else {
        syncBreezeState();
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        isPaused = true;
        if (animId) {
          cancelAnimationFrame(animId);
          animId = null;
        }
      } else {
        isPaused = false;
        syncBreezeState();
      }
    });

    syncBreezeState();
  }

  /* ==========================================================================
     5. 正在播放时的旋律音符浮空喷涌 (Playing Melody Ambient Notes)
     ========================================================================== */
  function initMelodyNotesEmitter() {
    // 播放期间会定时查询并创建 DOM；轻量模式不启动。
    if (prefersReducedMotion() || useLiteMotion()) return;

    const NOTES = ['♪', '♫', '♬', '♩', '🍃', '✨'];
    const COLORS = ['#8a9a4e', '#6f7d3d', '#e8b890', '#b57d1c', '#f4ce62'];
    const XMAS_NOTES = ['❄', '✦', '★', '🎄', '♪'];
    const XMAS_COLORS = ['#d4af37', '#f2dc9b', '#fff5dc', '#9e2a2b', '#c9a227'];
    const MIDAUTUMN_NOTES = ['♪', '♫', '🌕', '✦', '✨'];
    const MIDAUTUMN_COLORS = ['#f5d57a', '#e8b94f', '#fff3c4', '#8aa0d6', '#d8a642'];
    const LIGHTING_NOTE_COLORS = {
      dawn: ['#5f8d9a', '#c9986b', '#7fa7b0'],
      noon: ['#6a8c52', '#a8b870', '#84a064'],
      sunset: ['#b46c54', '#d69d6e', '#9c6b74'],
      night: ['#557190', '#c99442', '#7d98b6']
    };

    setInterval(() => {
      if (document.hidden || scrolling || prefersReducedMotion() || useLiteMotion()) return;
      if (isLightingV2Static()) return;
      const isPlaying = document.querySelector('.song-item.now-playing, .sound-btn.playing, .song-vinyl-wrap.spinning');
      if (!isPlaying) return;

      const playerBar = document.getElementById('playerBar');
      if (!playerBar || playerBar.style.display === 'none' || playerBar.classList.contains('motion-hidden')) return;

      const rect = playerBar.getBoundingClientRect();
      const note = document.createElement('span');
      const skin = document.documentElement.dataset.skin;
      const isChristmas = skin === 'christmas';
      const isMidautumn = skin === 'midautumn';
      const activeNotes = isChristmas ? XMAS_NOTES : (isMidautumn ? MIDAUTUMN_NOTES : NOTES);
      const lightingPalette = (hasLightingV2() && !skin)
        ? LIGHTING_NOTE_COLORS[document.documentElement.dataset.lightingTime]
        : null;
      const activeColors = isChristmas
        ? XMAS_COLORS
        : (isMidautumn ? MIDAUTUMN_COLORS : (lightingPalette || COLORS));
      note.className = 'ambient-melody-note';
      note.textContent = activeNotes[Math.floor(Math.random() * activeNotes.length)];
      note.style.color = activeColors[Math.floor(Math.random() * activeColors.length)];

      const spawnX = rect.left + Math.random() * (rect.width - 50) + 25;
      const spawnY = rect.top + 6;

      note.style.left = `${spawnX}px`;
      note.style.top = `${spawnY}px`;
      document.body.appendChild(note);

      setTimeout(() => note.remove(), 3200);
    }, 1800);
  }

  /* ==========================================================================
     6. 手账印章星光粒子喷涌 (Stamp Sparkles Burst)
     ========================================================================== */
  const PASTEL_COLORS = ['#8a9a4e', '#e8b890', '#f4ce62', '#e06c75', '#747f54', '#b5d58f'];
  const SYMBOLS = ['★', '✦', '♥', '🌸', '✨', '🍃'];
  const XMAS_STAMP_COLORS = ['#d4af37', '#f2dc9b', '#fff5dc', '#9e2a2b', '#c9a227', '#e8d5a3'];
  const XMAS_STAMP_SYMBOLS = ['❄', '✦', '★', '🎄'];
  const MIDAUTUMN_STAMP_COLORS = ['#f5d57a', '#e8b94f', '#fff3c4', '#4e6396', '#8aa0d6', '#d8a642'];
  const MIDAUTUMN_STAMP_SYMBOLS = ['🥮', '🌕', '✦', '✨', '🌼'];
  const LIGHTING_STAMP_PALETTES = {
    dawn: {
      colors: ['#3f7f92', '#df8542', '#709aa6', '#f5b876', '#a8cbd4', '#f8d2a8'],
      symbols: ['✦', '★', '💧', '✨', '🌱'],
      glow: '0 0 6px rgba(112, 154, 166, 0.36)'
    },
    noon: {
      colors: ['#4d8036', '#d49a1e', '#84a064', '#b5d58f', '#f2d67c', '#6a8c52'],
      symbols: ['★', '✦', '♥', '✨', '🍃'],
      glow: '0 1px 4px rgba(77, 128, 54, 0.24)'
    },
    sunset: {
      colors: ['#bd543c', '#e08a2a', '#d69d6e', '#f2a85c', '#e28f84', '#c98142'],
      symbols: ['★', '✦', '♥', '✨', '🍂'],
      glow: '0 0 6px rgba(224, 138, 42, 0.36)'
    },
    night: {
      colors: ['#d49226', '#5a86b8', '#ffe59c', '#c4eeb2', '#8aa8d0', '#f6da9c'],
      symbols: ['★', '✦', '🌙', '✨', '💫'],
      glow: '0 0 6px rgba(212, 146, 38, 0.48)'
    }
  };

  function createStampBurst(x, y, count = 12) {
    if (prefersReducedMotion()) return;
    if (isLightingV2Static()) return;

    const skin = document.documentElement.dataset.skin;
    const isChristmas = skin === 'christmas';
    const isMidautumn = skin === 'midautumn';
    const lightingPhase = (hasLightingV2() && !skin)
      ? LIGHTING_STAMP_PALETTES[document.documentElement.dataset.lightingTime]
      : null;

    const activeColors = isChristmas
      ? XMAS_STAMP_COLORS
      : (isMidautumn ? MIDAUTUMN_STAMP_COLORS : (lightingPhase ? lightingPhase.colors : PASTEL_COLORS));
    const activeSymbols = isChristmas
      ? XMAS_STAMP_SYMBOLS
      : (isMidautumn ? MIDAUTUMN_STAMP_SYMBOLS : (lightingPhase ? lightingPhase.symbols : SYMBOLS));
    const activeGlow = isChristmas
      ? '0 0 6px rgba(212, 175, 55, 0.5)'
      : (isMidautumn ? '0 0 6px rgba(245, 213, 122, 0.52)' : (lightingPhase ? lightingPhase.glow : '0 1px 4px rgba(0,0,0,0.1)'));

    for (let i = 0; i < count; i++) {
      const particle = document.createElement('span');
      particle.className = 'motion-spark-particle';

      const isText = Math.random() > 0.4;
      if (isText) {
        particle.textContent = activeSymbols[Math.floor(Math.random() * activeSymbols.length)];
        particle.style.fontSize = `${Math.floor(Math.random() * 8) + 11}px`;
        particle.style.color = activeColors[Math.floor(Math.random() * activeColors.length)];
      } else {
        const size = Math.floor(Math.random() * 6) + 4;
        particle.style.width = `${size}px`;
        particle.style.height = `${size}px`;
        particle.style.backgroundColor = activeColors[Math.floor(Math.random() * activeColors.length)];
        particle.style.boxShadow = activeGlow;
      }

      particle.style.left = `${x}px`;
      particle.style.top = `${y}px`;
      document.body.appendChild(particle);

      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.5;
      const velocity = Math.random() * 60 + 35;
      const targetX = Math.cos(angle) * velocity;
      const targetY = Math.sin(angle) * velocity - 22;
      const rotation = (Math.random() - 0.5) * 480;
      const duration = Math.random() * 250 + 550;

      particle.animate(
        [
          { transform: 'translate(-50%, -50%) scale(0) rotate(0deg)', opacity: 1 },
          { transform: `translate(calc(-50% + ${targetX * 0.5}px), calc(-50% + ${targetY * 0.5}px)) scale(1.35) rotate(${rotation * 0.5}deg)`, opacity: 0.95, offset: 0.35 },
          { transform: `translate(calc(-50% + ${targetX}px), calc(-50% + ${targetY + 25}px)) scale(0) rotate(${rotation}deg)`, opacity: 0 }
        ],
        {
          duration: duration,
          easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
          fill: 'forwards'
        }
      ).onfinish = () => particle.remove();
    }
  }

  document.addEventListener('click', function (e) {
    const favBtn = e.target.closest('.favorite-star, [data-favorite-key], #playerFavBtn');
    if (favBtn) {
      const rect = favBtn.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      setTimeout(() => createStampBurst(cx, cy, 11), 60);
    }
  }, { passive: true });

  /* ==========================================================================
     7. 安全 View Transitions 封装 (Safe View Transitions)
     ========================================================================== */
  function safeViewTransition(updateCallback) {
    if (prefersReducedMotion() || !document.startViewTransition) {
      updateCallback();
      return;
    }
    try {
      document.startViewTransition(updateCallback);
    } catch (e) {
      updateCallback();
    }
  }

  /* ==========================================================================
     8. 悬浮播放条 (Player Bar) 平滑升起/隐藏助手
     ========================================================================== */
  function setupPlayerBarMotion(playerBarEl) {
    if (!playerBarEl) return;

    const observer = new MutationObserver(mutations => {
      mutations.forEach(mutation => {
        if (mutation.type === 'attributes' && mutation.attributeName === 'style') {
          const isNone = playerBarEl.style.display === 'none';
          if (!isNone) {
            requestAnimationFrame(() => {
              playerBarEl.classList.remove('motion-hidden');
              playerBarEl.classList.add('motion-visible');
            });
          }
        }
      });
    });

    observer.observe(playerBarEl, { attributes: true });

    if (playerBarEl.style.display !== 'none') {
      playerBarEl.classList.add('motion-visible');
    } else {
      playerBarEl.classList.add('motion-hidden');
    }
  }

  // 资源路径自动适配（支持主站与 buttons/、memes/、24xsl/、calc/ 子目录）
  function getAssetPath(filename) {
    const pathname = window.location.pathname || '';
    const isSubdir = pathname.includes('/buttons/') ||
                     pathname.includes('/memes/') ||
                     pathname.endsWith('/memes') ||
                     pathname.includes('/24xsl/') ||
                     pathname.includes('/calc/');
    return isSubdir ? `../assets/${filename}` : `assets/${filename}`;
  }

  /* ==========================================================================
     9. 灵动手账桌宠伴侣系统 (Scrapbook Companion Pet & Chat Bubble)
     ========================================================================== */
  function initScrapbookCompanion() {
    // 减动效模式下保留静态无动画桌宠与「今日好运歌签」功能入口，确保功能可达
    if (document.getElementById('scrapbookCompanion')) return;

    const avatarUrl = getAssetPath('xiaosonglu-bubble.png');

    const companion = document.createElement('div');
    companion.className = 'scrapbook-companion';
    companion.id = 'scrapbookCompanion';

    // 记忆折叠偏好（手机端首次访问默认折叠为贴边萌芽小标，不遮挡按钮与歌单）
    const isMobile = window.innerWidth <= 768;
    const storedFolded = sessionStorage.getItem('xsl_companion_folded');
    const isFolded = storedFolded !== null ? storedFolded === 'true' : isMobile;
    if (isFolded) {
      companion.classList.add('companion-folded');
    }

    companion.innerHTML = `
      <div class="companion-bubble" id="companionBubble" role="region" aria-label="桌宠对话气泡">
        <p class="companion-bubble-text" id="companionBubbleText" aria-live="polite">今天也要像向日葵一样灿烂生长哦！🌻</p>
        <div class="companion-bubble-actions">
          <button type="button" class="companion-action-btn primary" id="companionFortuneBtn">🎯 抽今日好运歌签</button>
          <button type="button" class="companion-action-btn" id="companionCloseBubbleBtn">知道啦</button>
        </div>
      </div>
      <div class="companion-pet-wrap" id="companionPetWrap">
        <button type="button" class="companion-toggle-btn" id="companionToggleBtn" title="${isFolded ? '展开桌宠伴侣' : '收起桌宠伴侣'}" aria-label="${isFolded ? '展开桌宠伴侣' : '收起桌宠伴侣'}" aria-expanded="${String(!isFolded)}">${isFolded ? '▶' : '◀'}</button>
        <div class="companion-pet" id="companionPet" role="button" tabindex="0" title="戳戳我，抽取今日幸运好歌！" aria-label="戳戳小松绿桌宠，抽取今日幸运好歌" aria-expanded="false">
          <img src="${avatarUrl}" alt="" aria-hidden="true">
          <div class="companion-badge" aria-hidden="true">🌱</div>
        </div>
      </div>
    `;

    document.body.appendChild(companion);

    const pet = document.getElementById('companionPet');
    const bubble = document.getElementById('companionBubble');
    const bubbleText = document.getElementById('companionBubbleText');
    const toggleBtn = document.getElementById('companionToggleBtn');
    const fortuneBtn = document.getElementById('companionFortuneBtn');
    const closeBubbleBtn = document.getElementById('companionCloseBubbleBtn');

    const QUOTES = [
      '今天也要像向日葵一样灿烂生长哦！🌻',
      '松针挂满清晨露珠，今天也是元气满满的一天！🌱',
      '听首歌放松一下吧，你今天辛苦啦~ 🍵',
      '悄悄告诉你：主站歌单按【空格键】可以快捷播放/暂停哦！🎵',
      '小松绿今天也在为你加油呢！✨',
      '在森林里深呼吸三次，把烦恼都交给清风吧~ 🍃',
      '不知道听什么？点击下方按钮抽取今日专属歌签吧！🎯',
      '松果落在手心，接住今天的一份小幸运~ 🌰',
      '喜欢这首歌的话，别忘了点亮小红心收藏进手账哦！💖',
      '听着歌写作业或工作，效率会悄悄变高呢！📝',
      '今天的风是抹茶味的，轻轻柔柔~ 🍃',
      '戳我一下，给你变一颗小星星！🌟',
      '你的好心情电量已充满 100%！🔋',
      '在歌声里躲一会儿，世界会变得温柔起来~ 🎶',
      '今天有好好喝水、好好吃饭吗？要照顾好自己呀！🍱',
      '音乐是世界上最好的魔法，能把阴天变成晴空！🌈'
    ];

    // 圣诞冬夜常用字问候语（严格避开生僻字，保护站酷快乐体子集不回退撕裂）
    const XMAS_QUOTES = [
      '雪夜好冷，来松林小屋边听歌边暖暖手吧~ 🎄',
      '窗外飘着小雪，今天也要开开心心听歌哦！❄️',
      '小松树挂满暖暖的星灯，祝你冬夜好心情！✨',
      '冬天的风轻轻吹，听一首温柔的歌放松一下吧~ 🎵',
      '雪花落在松枝上，接住今晚的一份小幸运！🌟',
      '戳我一下，送你一张冬夜好运歌签吧！🎯',
      '主站歌单按【空格键】可以快捷播放或暂停哦！🎶',
      '喜欢这首歌的话，记得点亮小红心收藏起来呀！💖'
    ];

    function syncCompanionSkinBadge(detail) {
      const badgeEl = companion.querySelector('.companion-badge');
      if (!badgeEl) return;
      const skin = document.documentElement.dataset.skin;
      if (skin === 'christmas') {
        badgeEl.textContent = '🎄';
        badgeEl.setAttribute('aria-label', '圣诞树');
        return;
      }
      if (skin === 'midautumn') {
        badgeEl.textContent = '🥮';
        badgeEl.setAttribute('aria-label', '中秋月饼');
        return;
      }
      const weather = detail && detail.weather;
      const time = (detail && detail.time) ||
        (hasLightingV2() ? document.documentElement.dataset.lightingTime : '');
      if (weather === 'rain') {
        badgeEl.textContent = '🌧️';
        badgeEl.setAttribute('aria-label', '雨天');
      } else if (time === 'night') {
        badgeEl.textContent = '🌙';
        badgeEl.setAttribute('aria-label', '林夜');
      } else if (time === 'sunset') {
        badgeEl.textContent = '🌇';
        badgeEl.setAttribute('aria-label', '暮金');
      } else if (time === 'dawn') {
        badgeEl.textContent = '🌅';
        badgeEl.setAttribute('aria-label', '晨露');
      } else {
        badgeEl.textContent = '🌱';
        badgeEl.removeAttribute('aria-label');
      }
    }

    syncCompanionSkinBadge();
    if (document.documentElement.dataset.skin === 'christmas') {
      bubbleText.textContent = XMAS_QUOTES[0];
    }

    let bubbleTimer = null;

    function showBubble(text) {
      if (bubbleTimer) clearTimeout(bubbleTimer);
      const pool = document.documentElement.dataset.skin === 'christmas' ? XMAS_QUOTES : QUOTES;
      bubbleText.textContent = text || pool[Math.floor(Math.random() * pool.length)];
      bubble.classList.add('show');
      pet.setAttribute('aria-expanded', 'true');
      bubbleTimer = setTimeout(() => {
        bubble.classList.remove('show');
        pet.setAttribute('aria-expanded', 'false');
      }, 7000);
    }

    function hideBubble() {
      if (bubbleTimer) {
        clearTimeout(bubbleTimer);
        bubbleTimer = null;
      }
      bubble.classList.remove('show');
      pet.setAttribute('aria-expanded', 'false');
    }

    pet.addEventListener('click', function (e) {
      e.stopPropagation();

      // 若当前处于折叠状态，点击伴侣直接丝滑展开
      if (companion.classList.contains('companion-folded')) {
        companion.classList.remove('companion-folded');
        toggleBtn.textContent = '◀';
        toggleBtn.title = '收起桌宠伴侣';
        toggleBtn.setAttribute('aria-label', '收起桌宠伴侣');
        toggleBtn.setAttribute('aria-expanded', 'true');
        sessionStorage.setItem('xsl_companion_folded', 'false');
      }

      // 果冻弹性跳跃与星光爆发（仅非减动效且非静态光影态播放）
      if (!prefersReducedMotion() && !isLightingV2Static()) {
        pet.classList.remove('pet-bouncing');
        void pet.offsetWidth;
        pet.classList.add('pet-bouncing');

        const rect = pet.getBoundingClientRect();
        createStampBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 7);
      }

      // 显示随机治愈气泡
      showBubble();
    });

    pet.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        pet.click();
      }
    });

    toggleBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      const willFold = !companion.classList.contains('companion-folded');
      companion.classList.toggle('companion-folded', willFold);
      const label = willFold ? '展开桌宠伴侣' : '收起桌宠伴侣';
      toggleBtn.textContent = willFold ? '▶' : '◀';
      toggleBtn.title = label;
      toggleBtn.setAttribute('aria-label', label);
      toggleBtn.setAttribute('aria-expanded', String(!willFold));
      sessionStorage.setItem('xsl_companion_folded', String(willFold));
      if (willFold) {
        hideBubble();
      }
    });

    fortuneBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      hideBubble();
      openFortuneCard();
    });

    closeBubbleBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      hideBubble();
    });

    // ===== 桌宠伴侣可拖动（整个按钮含中间图标都支持拖动，用 pointer capture 保证快速拖动跟手） =====
    const petWrap = document.getElementById('companionPetWrap');
    if (petWrap) {
      petWrap.style.touchAction = 'none';
      let dragC = null;
      let activePointer = null;
      petWrap.addEventListener('pointerdown', function (e) {
        // 放行收起/展开按钮，避免 pointer capture 劫持其原生 click 或误触发 pet.click()
        if (e.target && e.target.closest && e.target.closest('#companionToggleBtn')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        const r = companion.getBoundingClientRect();
        const vw = window.innerWidth, vh = window.innerHeight;
        dragC = { sx: e.clientX, sy: e.clientY, sr: vw - r.right, sb: vh - r.bottom, moved: false };
        activePointer = e.pointerId;
        // 捕获指针：即使快速拖动/移出容器，pointermove 也持续派发到 petWrap，保证图标跟手
        try { petWrap.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      });
      petWrap.addEventListener('pointermove', function (e) {
        if (!dragC || e.pointerId !== activePointer) return;
        const dx = e.clientX - dragC.sx, dy = e.clientY - dragC.sy;
        if (!dragC.moved && Math.abs(dx) + Math.abs(dy) > 6) dragC.moved = true;
        if (!dragC.moved) return;
        const vw = window.innerWidth, vh = window.innerHeight;
        const w = companion.offsetWidth, h = companion.offsetHeight;
        companion.style.right = `${Math.min(Math.max(4, dragC.sr - dx), vw - w - 4)}px`;
        companion.style.bottom = `${Math.min(Math.max(4, dragC.sb - dy), vh - h - 4)}px`;
        companion.style.left = 'auto';
        companion.style.top = 'auto';
      });
      petWrap.addEventListener('pointerup', function (e) {
        if (!dragC) return;
        if (dragC.moved) {
          // 拖动过：吞掉随后的 click
          const once = function (ev) { ev.preventDefault(); ev.stopPropagation(); };
          petWrap.addEventListener('click', once, { capture: true, once: true });
        } else {
          // 未拖动 = 点击：setPointerCapture 会吞掉 pet 的原生 click，这里手动触发桌宠点击功能（抽签/展开）
          if (typeof pet === 'object' && pet && typeof pet.click === 'function') {
            pet.click();
          }
        }
        dragC = null;
        activePointer = null;
      });
      petWrap.addEventListener('pointercancel', function () { dragC = null; activePointer = null; });
    }

    // 闲置 28 秒提醒（仅在未折叠且气泡未显示时触发）
    let lastUserAction = performance.now();
    ['mousemove', 'keydown', 'scroll', 'click'].forEach(evt => {
      window.addEventListener(evt, () => {
        lastUserAction = performance.now();
      }, { passive: true });
    });

    setInterval(() => {
      if (document.hidden) return;
      if (companion.classList.contains('companion-folded')) return;
      if (bubble.classList.contains('show')) return;
      if (performance.now() - lastUserAction > 28000) {
        lastUserAction = performance.now();
        showBubble(
          document.documentElement.dataset.skin === 'christmas'
            ? '雪夜安静下来啦，坐进暖屋听首歌放松一下吧~ 🎄'
            : '在森林树荫下坐一会儿吧，听首歌放松一下~ 🍃'
        );
      }
    }, 15000);

    // ===== 监听节日皮肤与自然光影四态切换联动 =====
    window.addEventListener('xsl-skin-changed', () => syncCompanionSkinBadge());
    window.addEventListener('xsl-lighting-changed', (e) => syncCompanionSkinBadge(e && e.detail));

    // ===== 监听时空光影系统联动 (Weather Ambience Linkage) =====
    window.addEventListener('xsl-ambience-changed', function (e) {
      if (!e.detail) return;
      syncCompanionSkinBadge(e.detail);
      if (document.documentElement.dataset.skin) return;
      const { quote } = e.detail;
      if (quote && !companion.classList.contains('companion-folded')) {
        showBubble(quote);
      }
    });
  }

  /* ==========================================================================
     10. 每日好运歌签 / 听歌盲盒系统 (Daily Lucky Song Fortune Capsule)
     ========================================================================== */
  const FORTUNE_DEFAULT_SONGS = [
    { name: '夏天的风', artist: '温润治愈 · 经典翻唱', quote: '“七月的风懒懒的，连云都变热热的。今日宜放慢脚步，听一曲温柔微风。”', good: '单曲循环 🎧', mood: '治愈放空 🍃' },
    { name: '小城夏天', artist: '元气活力 · 青春民谣', quote: '“橘子汽水碰上青翠松林，今天的小小愿望都会实现。”', good: '散步看云 ⛅', mood: '元气满分 🍊' },
    { name: '起风了', artist: '直抵心扉 · 情感共鸣', quote: '“从前初识这世间，万般流连。愿你在平凡的日子里也能满怀热忱。”', good: '奔赴热爱 🏃', mood: '心潮澎湃 🌟' },
    { name: '晴天', artist: '青春印记 · 校园纯真', quote: '“故事的小黄花，从出生那年就飘着。童年的秋千与微风一直都在。”', good: '翻翻旧手账 📖', mood: '怀念纯真 🌻' },
    { name: '夜空中最亮的星', artist: '温暖坚定 · 破晓之光', quote: '“每当找不到存在的意义，每当迷失在黑夜里，仰望星空，微光常在。”', good: '静心专注 ✍️', mood: '坚定前行 💫' },
    { name: '向云端', artist: '空灵宁静 · 诗意栖居', quote: '“向云端，山那边，海的那边。放过自己，享受微风与当下的每一刻。”', good: '深呼吸 🍵', mood: '松弛自在 ☁️' },
    { name: '光的方向', artist: '热血坚定 · 乘风破浪', quote: '“踏着荆棘，迎向晨曦。你的坚持终将成为照亮前路的光。”', good: '勇敢挑战 💪', mood: '破茧而生 ☀️' },
    { name: '同桌的你', artist: '纯真叙旧 · 经典民谣', quote: '“谁娶了多愁善感的你，谁安慰爱哭的你。时光慢些走，留住记忆的温度。”', good: '联系好友 💌', mood: '温情常伴 🎈' }
  ];

  let fortuneOpenerEl = null;

  function closeFortuneCard(restoreFocus = true) {
    const modal = document.getElementById('fortuneModalBackdrop');
    if (!modal || !modal.classList.contains('active')) return;
    modal.classList.remove('active');
    const opener = fortuneOpenerEl;
    fortuneOpenerEl = null;
    if (restoreFocus && opener && opener.isConnected && typeof opener.focus === 'function') {
      opener.focus({ preventScroll: true });
    }
  }

  function openFortuneCard() {
    fortuneOpenerEl = document.activeElement && document.activeElement !== document.body
      ? document.activeElement
      : document.getElementById('companionPet');

    let modal = document.getElementById('fortuneModalBackdrop');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'fortune-modal-backdrop';
      modal.id = 'fortuneModalBackdrop';
      modal.innerHTML = `
        <div class="fortune-card" id="fortuneCardInner" role="dialog" aria-modal="true" aria-labelledby="fortuneDialogTitle">
          <div class="fortune-tape" aria-hidden="true"></div>
          <div class="fortune-header">
            <span aria-hidden="true">🍀</span>
            <span id="fortuneDialogTitle">今日歌签 · 运势大吉</span>
            <span aria-hidden="true">✨</span>
          </div>
          <div class="fortune-song-name" id="fortuneSongName">--</div>
          <div class="fortune-song-artist" id="fortuneSongArtist">--</div>
          <div class="fortune-quote-box" id="fortuneQuoteBox">--</div>
          <div class="fortune-meta-row">
            <div class="fortune-meta-item">今日宜<strong id="fortuneGood">--</strong></div>
            <div class="fortune-meta-item">幸运指数<strong id="fortuneLuck">99% 🌟</strong></div>
            <div class="fortune-meta-item">契合心情<strong id="fortuneMood">--</strong></div>
          </div>
          <div class="fortune-btn-row">
            <button type="button" class="fortune-btn cancel" id="fortuneCloseBtn">收下手账签</button>
            <button type="button" class="fortune-btn play" id="fortunePlayBtn">▶ 立即播放这首</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);

      modal.addEventListener('click', function (e) {
        if (e.target === modal || e.target.id === 'fortuneCloseBtn') {
          closeFortuneCard(true);
        }
      });

      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && modal.classList.contains('active')) {
          e.preventDefault();
          e.stopPropagation();
          closeFortuneCard(true);
        }
      }, true);
    }

    // 随机拣一项（按页面：按钮墙→按钮；歌单页→歌曲；其它→歌单数据里的歌）
    const soundBtns = Array.from(document.querySelectorAll('.sound-btn'));
    const songCards = Array.from(document.querySelectorAll('.song-item'));
    let chosenSong = null;   // 歌单页卡片
    let chosenBtn = null;    // 按钮墙卡片
    let chosenName = '';
    let chosenArtist = '';
    let dataSong = null;     // 从歌曲数据抽出的真实歌（workbench/24点等无卡片页）

    if (soundBtns.length > 0) {
      // 按钮墙：抽按钮，显示按钮名
      chosenBtn = soundBtns[Math.floor(Math.random() * soundBtns.length)];
      chosenName = chosenBtn.querySelector('.sb-name')?.textContent?.trim() || '经典按钮';
      chosenArtist = '按钮墙 · 按键';
    } else if (songCards.length > 0) {
      // 歌单页：抽歌曲卡
      const card = songCards[Math.floor(Math.random() * songCards.length)];
      chosenSong = card;
      chosenName = card.querySelector('.song-title, .song-name, .song-name-text')?.textContent?.trim() || '经典曲目';
      chosenArtist = card.querySelector('.song-artist, .song-artist-text')?.textContent?.trim() || '小松绿 演唱';
    } else if (window.XSL_DATA && window.XSL_DATA.song_catalog && window.XSL_DATA.song_catalog.songs && window.XSL_DATA.song_catalog.songs.length) {
      // 无卡片页（工作台/24点）：从歌单数据抽真实歌（确保是歌单里有的歌）
      dataSong = window.XSL_DATA.song_catalog.songs[Math.floor(Math.random() * window.XSL_DATA.song_catalog.songs.length)];
      chosenName = (dataSong.display_song_name || dataSong.song_name || '').trim();
      chosenArtist = dataSong.artist || '小松绿 演唱';
    }

    const template = FORTUNE_DEFAULT_SONGS[Math.floor(Math.random() * FORTUNE_DEFAULT_SONGS.length)];
    const songName = chosenName || template.name;
    const songArtist = chosenArtist || template.artist;

    document.getElementById('fortuneSongName').textContent = songName;
    document.getElementById('fortuneSongArtist').textContent = songArtist;
    document.getElementById('fortuneQuoteBox').textContent = template.quote;
    document.getElementById('fortuneGood').textContent = template.good;
    document.getElementById('fortuneMood').textContent = template.mood;
    document.getElementById('fortuneLuck').textContent = `${Math.floor(Math.random() * 6) + 95}% 🌟`;

    const playBtn = document.getElementById('fortunePlayBtn');
    playBtn.onclick = function () {
      closeFortuneCard(false);
      if (!isLightingV2Static()) createStampBurst(window.innerWidth / 2, window.innerHeight / 2, 16);
      const scrollBehavior = isLightingV2Static() ? 'auto' : (prefersReducedMotion() ? 'auto' : 'smooth');
      const clickDelay = (prefersReducedMotion() || isLightingV2Static()) ? 0 : 300;

      // 按钮墙：直接点击抽中的那枚按钮（播放对应按钮）
      if (chosenBtn) {
        chosenBtn.scrollIntoView({ behavior: scrollBehavior, block: 'center' });
        setTimeout(() => chosenBtn.click(), clickDelay);
        return;
      }
      // 歌单页：点击抽中歌曲卡的播放按钮（播放对应歌曲）
      if (chosenSong) {
        chosenSong.scrollIntoView({ behavior: scrollBehavior, block: 'center' });
        const playButton = chosenSong.querySelector('.song-play-btn') || chosenSong.querySelector('.sound-btn');
        setTimeout(() => playButton && playButton.click(), clickDelay);
        return;
      }
      // 数据歌（工作台本地播 / 24点等跳转歌单自动播放）
      if (dataSong) {
        if (typeof window.playWorkshopSong === 'function') {
          window.playWorkshopSong(dataSong.display_song_name || dataSong.song_name);
        } else {
          window.location.href = `../index.html?play=${encodeURIComponent(dataSong.display_song_name || dataSong.song_name || '')}`;
        }
        return;
      }
      // 兜底：跳主歌单搜索
      window.location.href = `../index.html?search=${encodeURIComponent(songName)}`;
    };

    modal.classList.add('active');
    if (!isLightingV2Static()) createStampBurst(window.innerWidth / 2, window.innerHeight / 2, 8);
    if (playBtn && typeof playBtn.focus === 'function') {
      playBtn.focus({ preventScroll: true });
    }
  }

  /* ==========================================================================
     11. 播放器麦浪音频律动频谱 (Fluid Music Spectrum in Player Bar)
     ========================================================================== */
  function initPlayerSpectrum() {
    // 手机端与减动效模式下频谱不运行，避免后台与无障碍场景空转查询。
    if (prefersReducedMotion() || useLiteMotion()) return;
    const playerBar = document.getElementById('playerBar');
    if (!playerBar) return;

    let spectrum = document.getElementById('playerAudioSpectrum');
    if (!spectrum) {
      spectrum = document.createElement('div');
      spectrum.className = 'player-audio-spectrum';
      spectrum.id = 'playerAudioSpectrum';
      spectrum.setAttribute('aria-hidden', 'true');
      spectrum.title = '音乐律动麦浪频谱';
      for (let i = 0; i < 7; i++) {
        const bar = document.createElement('span');
        bar.className = 'spectrum-bar';
        spectrum.appendChild(bar);
      }

      // 插入到 player-info 内或 player-card 的 pc-left
      const playerInfo = playerBar.querySelector('.player-info, .pc-left');
      if (playerInfo) {
        playerInfo.appendChild(spectrum);
      } else {
        playerBar.appendChild(spectrum);
      }
    }

    window.addEventListener('xsl-lighting-changed', () => {
      if (isLightingV2Static()) spectrum.classList.remove('active');
    });

    // 监听播放状态（后台标签、减动效、静态光影或缩窗移动端时跳过 DOM 查询）
    setInterval(() => {
      if (document.hidden) return;
      if (prefersReducedMotion() || useLiteMotion() || isLightingV2Static()) {
        spectrum.classList.remove('active');
        return;
      }
      const isPlaying = !!document.querySelector('.song-item.now-playing, .sound-btn.playing, .song-vinyl-wrap.spinning') ||
                        !!document.querySelector('#playerToggleBtn use[href*="pause"], #pbPlayBtn use[href*="pause"]');
      if (isPlaying) {
        spectrum.classList.add('active');
      } else {
        spectrum.classList.remove('active');
      }
    }, 400);
  }

  /* ==========================================================================
     12. 手账立体和纸胶带装饰 (Washi Tape Accents)
     ========================================================================== */
  function initWashiTapeCorners() {
    const targets = document.querySelectorAll('.header, .tabs, .banner, .player-card');
    targets.forEach(target => {
      if (target.querySelector('.washi-tape')) return;
      // 仅对 static 元素补 position: relative，绝不破坏 .tabs / .player-card 的 position: sticky
      if (getComputedStyle(target).position === 'static') {
        target.style.position = 'relative';
      }

      const tapeTR = document.createElement('span');
      tapeTR.className = 'washi-tape washi-tape-top-right';
      tapeTR.setAttribute('aria-hidden', 'true');
      target.appendChild(tapeTR);

      const tapeTL = document.createElement('span');
      tapeTL.className = 'washi-tape washi-tape-top-left';
      tapeTL.setAttribute('aria-hidden', 'true');
      target.appendChild(tapeTL);
    });
  }

  /* ==========================================================================
     13. 全局触感晨露水波纹 (Zen Water Ripple on Click)
     ========================================================================== */
  function initClickRipple() {
    if (hasLightingV2()) return;
    // 触摸滚动也会先触发 pointerdown，轻量模式禁用全局 fixed 水波 DOM。
    if (prefersReducedMotion() || useLiteMotion()) return;

    let lastRippleTime = 0;
    document.addEventListener('pointerdown', function (e) {
      if (prefersReducedMotion() || useLiteMotion()) return;
      const now = performance.now();
      if (now - lastRippleTime < 70) return;
      lastRippleTime = now;

      // 避免在滑块拖动条上触发
      if (e.target.closest('input[type="range"]')) return;

      const ripple = document.createElement('span');
      ripple.className = 'click-water-ripple';
      ripple.style.left = `${e.clientX}px`;
      ripple.style.top = `${e.clientY}px`;
      document.body.appendChild(ripple);

      setTimeout(() => ripple.remove(), 480);
    }, { passive: true });
  }

  /* ==========================================================================
     14. 语音按钮墙极致互动特效系统 (Soundboard Enhanced FX System)
     ========================================================================== */
  function initButtonShockwaves() {
    document.addEventListener('click', function (e) {
      if (prefersReducedMotion()) return;
      if (isLightingV2Static()) return;

      // 1. 点击分类徽章盖章下压特效
      const catBadge = e.target.closest('.cat-badge');
      if (catBadge) {
        const rect = catBadge.getBoundingClientRect();
        createStampBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 8);
        return;
      }

      // 2. 点击语音按钮墙按钮
      const btn = e.target.closest('.sound-btn');
      if (!btn) return;
      // 轻量模式：跳过点击播放的下压/声浪动效，按钮播放功能不受影响。
      if (useLiteMotion()) return;

      // 机械下压回弹形变
      btn.classList.remove('btn-punched');
      void btn.offsetWidth;
      btn.classList.add('btn-punched');

      // 双层同心声浪光环扩散
      const wave1 = document.createElement('span');
      wave1.className = 'sound-shockwave-ring';
      btn.appendChild(wave1);
      setTimeout(() => wave1.remove(), 520);

      const wave2 = document.createElement('span');
      wave2.className = 'sound-shockwave-ring second';
      btn.appendChild(wave2);
      setTimeout(() => wave2.remove(), 600);
      // （已移除：上浮文字泡泡与散落微粒，保留按钮下压+声浪光环）
    }, { passive: true });

    // 3. 随机播放轮盘温和扫光动效（遵守 WCAG 2.3.1 <=3次/秒 闪烁红线与减动效静默）
    const randomBtn = document.getElementById('pbRandomBtn');
    if (randomBtn) {
      let sweepTimer = null;
      randomBtn.addEventListener('click', function () {
        if (prefersReducedMotion() || useLiteMotion()) return;
        if (isLightingV2Static()) return;
        const allBtns = Array.from(document.querySelectorAll('.sound-btn'));
        if (allBtns.length < 2) return;

        if (sweepTimer) {
          clearInterval(sweepTimer);
          sweepTimer = null;
        }
        allBtns.forEach(b => b.classList.remove('roulette-sweep'));

        let sweeps = 0;
        const maxSweeps = 3;
        let lastTarget = null;
        sweepTimer = setInterval(() => {
          if (prefersReducedMotion() || isLightingV2Static()) {
            clearInterval(sweepTimer);
            sweepTimer = null;
            allBtns.forEach(b => b.classList.remove('roulette-sweep'));
            return;
          }
          allBtns.forEach(b => b.classList.remove('roulette-sweep'));
          const luckyIdx = Math.floor(Math.random() * allBtns.length);
          const targetBtn = allBtns[luckyIdx];
          lastTarget = targetBtn;
          if (targetBtn) targetBtn.classList.add('roulette-sweep');
          sweeps++;

          if (sweeps >= maxSweeps) {
            clearInterval(sweepTimer);
            sweepTimer = null;
            setTimeout(() => {
              if (lastTarget) {
                lastTarget.classList.remove('roulette-sweep');
                if (!prefersReducedMotion() && !isLightingV2Static()) {
                  const rect = lastTarget.getBoundingClientRect();
                  createStampBurst(rect.left + rect.width / 2, rect.top + rect.height / 2, 12);
                }
              }
            }, 260);
          }
        }, 360);
      });
    }
  }

  /* ==========================================================================
     15. 斑驳林间树影滤镜层 (Dappled Sunlight Caustics)
     ========================================================================== */
  function initDappledSunlight() {
    if (hasLightingV2()) return;
    if (prefersReducedMotion() || useLiteMotion()) return;
    if (document.getElementById('dappledSunlight')) return;

    const layer = document.createElement('div');
    layer.id = 'dappledSunlight';
    layer.setAttribute('aria-hidden', 'true');
    document.body.prepend(layer);
  }

  // 页面加载完成后统一初始化
  function initMotionSystem() {
    initAmbientAurora();
    initDappledSunlight();
    initCard3DTilt();
    initCursorDust();
    initAmbientBreezeCanvas();
    initMelodyNotesEmitter();
    initPlayerSpectrum();
    initWashiTapeCorners();
    initClickRipple();
    initButtonShockwaves();
    initScrapbookCompanion();
    setupPlayerBarMotion(document.getElementById('playerBar'));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initMotionSystem);
  } else {
    initMotionSystem();
  }

  // 暴露全局 API
  window.XSL_MOTION = {
    createStampBurst,
    safeViewTransition,
    setupPlayerBarMotion,
    openFortuneCard
  };

})();
