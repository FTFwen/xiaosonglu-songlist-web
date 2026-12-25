/**
 * 套系二：多风格时钟与时段问候 (clock)
 * - hero（液态玻璃通透大字）/ minimal / editorial 三视觉风格，强制 tabular-nums 等宽防抖动
 * - 联动 #core/lunar-solar 展示公农历、精准 24 节气与节日标签（柔和胶囊化）
 * - 分时段温柔问候 + 可选单行「今日主焦 MIT」速览与勾选
 * - 单击时钟主体触发 ctx.toggleZen() 进入临时纯享赏图态（仅在 !ctx.isEditMode() 时生效）
 * - 页面隐藏时自动挂起计时器，切回前台瞬间对齐系统时钟
 */

import {
  announceStatus,
  closePopoverAnimated,
  isImeComposing,
  setupPopoverPositioning,
} from '#core/dialog-utils';
import {
  getFestivalForDate,
  getLunarInfo,
  getShanghaiDateKey,
  getSolarTermForDate,
} from '#core/lunar-solar';

const SVG_NS = 'http://www.w3.org/2000/svg';
const VALID_STYLES = new Set(['hero', 'minimal', 'editorial']);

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

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function getGreetingForHour(hour) {
  if (hour >= 5 && hour < 9) return '早安，林间晨露正好 🌿';
  if (hour >= 9 && hour < 12) return '上午好，愿今日事事顺心 ☀️';
  if (hour >= 12 && hour < 14) return '午安，记得喝口水小憩片刻 🍵';
  if (hour >= 14 && hour < 18) return '下午好，保持柔和专注的节奏 🍃';
  if (hour >= 18 && hour < 22) return '晚上好，傍晚微风刚好 🌇';
  return '夜深了，星光静谧，早些歇息 🌙';
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatLunarText(lunarInfo) {
  if (!lunarInfo) return '';
  if (typeof lunarInfo === 'string') return lunarInfo;
  if (lunarInfo.monthName || lunarInfo.dayName) {
    return `农历${lunarInfo.monthName || ''}${lunarInfo.dayName || ''}`;
  }
  return lunarInfo.fullLabel || lunarInfo.label || lunarInfo.displayLabel || '';
}

function formatSolarTermName(term) {
  if (!term) return '';
  return typeof term === 'string' ? term : term.name || '';
}

export function mount(containerEl, ctx) {
  const uid = `clk-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let currentState = ctx.store?.getState?.() || {};
  let currentPrefs = {
    style: 'minimal',
    showSeconds: false,
    showGreeting: true,
    showInlineMit: true,
    hour12: false,
    colonPulse: true,
    ...(ctx.viewPrefs || {}),
  };
  let timerId = null;
  let lastMinuteKey = '';
  let lastDateKey = '';
  let editingMit = false;

  const root = document.createElement('div');
  root.className = 'w-clock widget-clock';
  root.dataset.widgetType = 'clock';
  const initStyle = VALID_STYLES.has(currentPrefs.style) ? currentPrefs.style : 'minimal';
  root.dataset.style = initStyle;
  root.dataset.clockStyle = initStyle;
  root.classList.toggle('clock-style-hero', initStyle === 'hero');
  root.classList.toggle('clock-style-minimal', initStyle === 'minimal');
  root.classList.toggle('clock-style-editorial', initStyle === 'editorial');

  // Top utility corner (style / options popover, isolated from Zen click)
  const prefsPopoverId = `${uid}-prefs`;
  const prefsBtn = document.createElement('button');
  prefsBtn.type = 'button';
  prefsBtn.className = 'clock-prefs-btn';
  prefsBtn.setAttribute('popovertarget', prefsPopoverId);
  prefsBtn.setAttribute('aria-expanded', 'false');
  prefsBtn.setAttribute('aria-label', '时钟显示设置');
  prefsBtn.appendChild(createUseIcon('icon-more'));
  prefsBtn.addEventListener('click', (e) => e.stopPropagation(), { signal });

  const prefsPopover = document.createElement('div');
  prefsPopover.id = prefsPopoverId;
  prefsPopover.className = 'popover-panel clock-prefs-popover';
  prefsPopover.setAttribute('popover', 'auto');
  prefsPopover.addEventListener('click', (e) => e.stopPropagation(), { signal });

  const prefsHeading = document.createElement('p');
  prefsHeading.className = 'popover-heading';
  prefsHeading.textContent = '时钟样式与显示';

  const styleRow = document.createElement('div');
  styleRow.className = 'clock-style-switch';

  const heroBtn = document.createElement('button');
  heroBtn.type = 'button';
  heroBtn.className = 'clock-style-opt btn-nowrap';
  heroBtn.textContent = '通透大字';
  heroBtn.addEventListener(
    'click',
    () => {
      currentPrefs = { ...currentPrefs, style: 'hero' };
      ctx.setViewPrefs?.({ style: 'hero' });
      syncPrefsUI();
      closePopoverAnimated(prefsPopover);
    },
    { signal }
  );

  const minimalBtn = document.createElement('button');
  minimalBtn.type = 'button';
  minimalBtn.className = 'clock-style-opt btn-nowrap';
  minimalBtn.textContent = '极简';
  minimalBtn.addEventListener(
    'click',
    () => {
      currentPrefs = { ...currentPrefs, style: 'minimal' };
      ctx.setViewPrefs?.({ style: 'minimal' });
      syncPrefsUI();
      closePopoverAnimated(prefsPopover);
    },
    { signal }
  );

  const editorialBtn = document.createElement('button');
  editorialBtn.type = 'button';
  editorialBtn.className = 'clock-style-opt btn-nowrap';
  editorialBtn.textContent = '雅致';
  editorialBtn.addEventListener(
    'click',
    () => {
      currentPrefs = { ...currentPrefs, style: 'editorial' };
      ctx.setViewPrefs?.({ style: 'editorial' });
      syncPrefsUI();
      closePopoverAnimated(prefsPopover);
    },
    { signal }
  );
  styleRow.append(heroBtn, minimalBtn, editorialBtn);

  function createToggle(suffix, text, onChange) {
    const lbl = document.createElement('label');
    lbl.className = 'clock-pref-toggle';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = `${uid}-${suffix}`;
    cb.addEventListener('change', () => onChange(cb.checked), { signal });
    const sp = document.createElement('span');
    sp.textContent = text;
    lbl.append(cb, sp);
    return { lbl, cb };
  }

  const hour12Toggle = createToggle('h12', '12 小时制 (AM/PM)', (checked) => {
    currentPrefs = { ...currentPrefs, hour12: checked };
    ctx.setViewPrefs?.({ hour12: checked });
    renderClock(true);
    announceStatus(checked ? '时钟已切换为 12 小时制' : '时钟已切换为 24 小时制');
  });

  const secondsToggle = createToggle('sec', '显示秒数', (checked) => {
    currentPrefs = { ...currentPrefs, showSeconds: checked };
    ctx.setViewPrefs?.({ showSeconds: checked });
    renderClock(true);
    restartTimer();
  });

  const colonPulseToggle = createToggle('pulse', '冒号呼吸闪烁', (checked) => {
    currentPrefs = { ...currentPrefs, colonPulse: checked };
    ctx.setViewPrefs?.({ colonPulse: checked });
    syncPrefsUI();
  });

  const greetingToggle = createToggle('greet', '显示时段问候', (checked) => {
    currentPrefs = { ...currentPrefs, showGreeting: checked };
    ctx.setViewPrefs?.({ showGreeting: checked });
    syncPrefsUI();
  });

  const mitToggle = createToggle('mit', '显示今日主焦 (MIT)', (checked) => {
    currentPrefs = { ...currentPrefs, showInlineMit: checked };
    ctx.setViewPrefs?.({ showInlineMit: checked });
    renderMit();
  });

  prefsPopover.append(
    prefsHeading,
    styleRow,
    hour12Toggle.lbl,
    secondsToggle.lbl,
    colonPulseToggle.lbl,
    greetingToggle.lbl,
    mitToggle.lbl
  );

  // Main clickable clock area -> triggers Zen View when not editing
  const zenTrigger = document.createElement('button');
  zenTrigger.type = 'button';
  zenTrigger.className = 'clock-zen-trigger';
  zenTrigger.setAttribute('aria-label', '单击时钟进入纯享赏图态');
  zenTrigger.title = '单击进入纯享赏图 (Z)';

  const timeRow = document.createElement('div');
  timeRow.className = 'clock-time-row';

  const timeEl = document.createElement('time');
  timeEl.className = 'clock-time';

  const hoursNode = document.createTextNode('');
  const colonEl = document.createElement('span');
  colonEl.className = 'clock-colon';
  colonEl.setAttribute('aria-hidden', 'true');
  colonEl.textContent = ':';
  const minutesNode = document.createTextNode('');
  timeEl.append(hoursNode, colonEl, minutesNode);

  const secondsEl = document.createElement('span');
  secondsEl.className = 'clock-seconds';

  const secColonEl = document.createElement('span');
  secColonEl.className = 'clock-colon';
  secColonEl.setAttribute('aria-hidden', 'true');
  secColonEl.textContent = ':';
  const secondsNode = document.createTextNode('');

  const meridiemEl = document.createElement('span');
  meridiemEl.className = 'clock-meridiem';
  meridiemEl.hidden = true;

  timeRow.append(timeEl, secondsEl, meridiemEl);

  const zenHintEl = document.createElement('span');
  zenHintEl.className = 'clock-zen-hint';
  zenHintEl.setAttribute('aria-hidden', 'true');
  zenHintEl.textContent = '单击纯享赏图 · Z';

  const dateLine = document.createElement('div');
  dateLine.className = 'clock-date-line clock-lunar-pill';

  const solarDateEl = document.createElement('span');
  solarDateEl.className = 'clock-solar-date';

  const lunarEl = document.createElement('span');
  lunarEl.className = 'clock-lunar-date hide-when-narrow';

  const termBadge = document.createElement('span');
  termBadge.className = 'clock-term-badge';
  termBadge.hidden = true;

  dateLine.append(solarDateEl, lunarEl, termBadge);

  const greetingEl = document.createElement('p');
  greetingEl.className = 'clock-greeting';

  zenTrigger.append(timeRow, zenHintEl, dateLine, greetingEl);
  zenTrigger.addEventListener(
    'click',
    () => {
      if (ctx.isEditMode?.()) return;
      if (typeof ctx.toggleZen === 'function') {
        ctx.toggleZen();
      } else {
        window.dispatchEvent(new CustomEvent('xsl-toggle-zen'));
      }
    },
    { signal }
  );

  // Inline MIT quick display/check bar (outside zenTrigger button so interactive controls are valid HTML)
  const mitBar = document.createElement('div');
  mitBar.className = 'clock-mit-bar';
  mitBar.addEventListener('click', (e) => e.stopPropagation(), { signal });

  root.append(prefsBtn, zenTrigger, mitBar, prefsPopover);
  containerEl.replaceChildren(root);

  const cleanPos = setupPopoverPositioning(prefsBtn, prefsPopover, { placement: 'bottom-end' });
  prefsPopover.addEventListener(
    'toggle',
    (e) => {
      prefsBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
    },
    { signal }
  );

  function renderClock(force = false) {
    const now = new Date();
    const h = now.getHours();
    const m = now.getMinutes();
    const s = now.getSeconds();
    const minKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${h}-${m}`;

    const use12h = Boolean(currentPrefs.hour12);
    const displayH = use12h ? h % 12 || 12 : h;
    const hh = pad2(displayH);
    const mm = pad2(m);
    const ss = pad2(s);
    if (hoursNode.nodeValue !== hh) hoursNode.nodeValue = hh;
    if (minutesNode.nodeValue !== mm) minutesNode.nodeValue = mm;
    timeEl.setAttribute('datetime', `${pad2(h)}:${mm}:${ss}`);

    if (use12h) {
      const mer = h >= 12 ? 'PM' : 'AM';
      if (meridiemEl.textContent !== mer) meridiemEl.textContent = mer;
      meridiemEl.hidden = false;
    } else {
      meridiemEl.hidden = true;
    }

    if (currentPrefs.showSeconds) {
      secondsEl.hidden = false;
      if (secondsEl.childNodes.length === 0) {
        secondsEl.append(secColonEl, secondsNode);
      }
      if (secondsNode.nodeValue !== ss) secondsNode.nodeValue = ss;
    } else {
      secondsEl.hidden = true;
      if (secondsEl.childNodes.length > 0) {
        secondsEl.replaceChildren();
      }
    }

    if (force || minKey !== lastMinuteKey) {
      lastMinuteKey = minKey;
      greetingEl.textContent = getGreetingForHour(h);
    }

    const dKey = getShanghaiDateKey(now);
    if (force || dKey !== lastDateKey) {
      lastDateKey = dKey;
      solarDateEl.textContent = `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS[now.getDay()]}`;

      const lunar = getLunarInfo(now);
      const lunarText = formatLunarText(lunar);
      lunarEl.textContent = lunarText;
      lunarEl.hidden = !lunarText;

      const solarTerm = formatSolarTermName(getSolarTermForDate(now));
      const festival = getFestivalForDate?.(now, lunar);
      const festivalText = typeof festival === 'string' ? festival : festival?.name || '';
      const badgeText = [solarTerm, festivalText].filter(Boolean).join(' · ');

      termBadge.textContent = badgeText;
      termBadge.hidden = !badgeText;
    }
  }

  function commitInlineMitText(raw) {
    const text = String(raw || '').trim().slice(0, 80);
    const todayKey = getShanghaiDateKey(new Date());
    ctx.store?.updateSlice?.('userData.todos', (prev) => {
      const base = prev && typeof prev === 'object' ? prev : { mit: { text: '', done: false, date: todayKey }, items: [] };
      return {
        ...base,
        mit: {
          text,
          done: false,
          date: todayKey,
        },
      };
    });
    editingMit = false;
    renderMit();
    announceStatus(text ? `已设置今日主焦：${text}` : '已清除今日主焦');
  }

  function renderMit() {
    if (currentPrefs.showInlineMit === false) {
      mitBar.hidden = true;
      mitBar.replaceChildren();
      return;
    }
    mitBar.hidden = false;
    mitBar.replaceChildren();

    const todayKey = getShanghaiDateKey(new Date());
    const todos = currentState?.userData?.todos || {};
    const mit = todos.mit || { text: '', done: false, date: todayKey };
    const hasMitText = Boolean(mit.text && mit.text.trim());

    if (editingMit) {
      let mitSettled = false;
      const inputId = `${uid}-mit-input`;
      const lbl = document.createElement('label');
      lbl.className = 'visually-hidden';
      lbl.setAttribute('for', inputId);
      lbl.textContent = '输入今日主焦';

      const inp = document.createElement('input');
      inp.id = inputId;
      inp.type = 'text';
      inp.className = 'clock-mit-input';
      inp.maxLength = 80;
      inp.value = mit.text || '';
      inp.placeholder = '今天最想完成的一件事…（回车确认）';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'clock-mit-save btn-nowrap';
      saveBtn.textContent = '确定';
      saveBtn.addEventListener('pointerdown', (e) => e.preventDefault());
      saveBtn.addEventListener('click', () => {
        if (mitSettled) return;
        mitSettled = true;
        commitInlineMitText(inp.value);
      });

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'clock-mit-cancel btn-nowrap';
      cancelBtn.textContent = '取消';
      cancelBtn.setAttribute('aria-label', '取消编辑今日主焦');
      cancelBtn.addEventListener('pointerdown', (e) => e.preventDefault());
      cancelBtn.addEventListener('click', () => {
        if (mitSettled) return;
        mitSettled = true;
        editingMit = false;
        renderMit();
      });

      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          if (mitSettled) return;
          mitSettled = true;
          editingMit = false;
          renderMit();
          return;
        }
        if (e.key === 'Enter') {
          if (isImeComposing(e)) return;
          e.preventDefault();
          if (mitSettled) return;
          mitSettled = true;
          commitInlineMitText(inp.value);
        }
      });

      inp.addEventListener('blur', (e) => {
        if (mitSettled || !editingMit) return;
        if (e.relatedTarget === saveBtn || e.relatedTarget === cancelBtn) return;
        mitSettled = true;
        const nextVal = inp.value.trim();
        const prevVal = (mit.text || '').trim();
        if (nextVal !== prevVal) {
          commitInlineMitText(nextVal);
        } else {
          editingMit = false;
          renderMit();
        }
      });

      mitBar.append(lbl, inp, saveBtn, cancelBtn);
      requestAnimationFrame(() => inp.focus({ preventScroll: true }));
      return;
    }

    if (!hasMitText) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'clock-mit-placeholder btn-nowrap';
      addBtn.setAttribute('aria-label', '设定今日主焦 (MIT)');
      addBtn.textContent = '✦ 设定今日主焦…';
      addBtn.addEventListener('click', () => {
        if (ctx.isEditMode?.()) return;
        editingMit = true;
        renderMit();
      });
      mitBar.appendChild(addBtn);
      return;
    }

    const mitId = `${uid}-mit-cb`;
    const checkWrap = document.createElement('label');
    checkWrap.className = 'clock-mit-check';
    checkWrap.classList.toggle('is-done', Boolean(mit.done));

    const cb = document.createElement('input');
    cb.id = mitId;
    cb.type = 'checkbox';
    cb.checked = Boolean(mit.done);
    cb.addEventListener('change', () => {
      const nextDone = cb.checked;
      const items = Array.isArray(todos.items) ? todos.items : [];
      const prevRemaining = (mit.done ? 0 : 1) + items.filter((i) => !i.done).length;
      const nextRemaining = (nextDone ? 0 : 1) + items.filter((i) => !i.done).length;

      ctx.store?.updateSlice?.('userData.todos', (prev) => {
        const base = prev && typeof prev === 'object' ? prev : { mit: {}, items: [] };
        return {
          ...base,
          mit: {
            text: mit.text,
            done: nextDone,
            date: mit.date || todayKey,
          },
        };
      });

      if (prevRemaining >= 1 && nextRemaining === 0) {
        window.dispatchEvent(new CustomEvent('xsl-todo-celebrate', { detail: { source: 'clock-mit' } }));
      }
      announceStatus(nextDone ? `已完成今日主焦：${mit.text}` : `已取消完成：${mit.text}`);
    });

    const tag = document.createElement('span');
    tag.className = 'clock-mit-tag';
    tag.textContent = '主焦';

    const textEl = document.createElement('span');
    textEl.className = 'clock-mit-text';
    textEl.classList.toggle('is-done', Boolean(mit.done));
    textEl.textContent = mit.text;

    checkWrap.append(cb, tag, textEl);

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'clock-mit-edit';
    editBtn.setAttribute('aria-label', '编辑今日主焦');
    editBtn.title = '编辑今日主焦';
    editBtn.textContent = '✎';
    editBtn.addEventListener('click', () => {
      if (ctx.isEditMode?.()) return;
      editingMit = true;
      renderMit();
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'clock-mit-clear';
    clearBtn.setAttribute('aria-label', '清除今日主焦');
    clearBtn.title = '清除今日主焦';
    clearBtn.textContent = '×';
    clearBtn.addEventListener('click', () => {
      if (ctx.isEditMode?.()) return;
      commitInlineMitText('');
    });

    mitBar.append(checkWrap, editBtn, clearBtn);
  }

  function syncPrefsUI() {
    const style = VALID_STYLES.has(currentPrefs.style) ? currentPrefs.style : 'minimal';
    root.dataset.style = style;
    root.dataset.clockStyle = style;
    root.classList.toggle('clock-style-hero', style === 'hero');
    root.classList.toggle('clock-style-minimal', style === 'minimal');
    root.classList.toggle('clock-style-editorial', style === 'editorial');
    heroBtn.classList.toggle('is-active', style === 'hero');
    heroBtn.setAttribute('aria-pressed', String(style === 'hero'));
    minimalBtn.classList.toggle('is-active', style === 'minimal');
    minimalBtn.setAttribute('aria-pressed', String(style === 'minimal'));
    editorialBtn.classList.toggle('is-active', style === 'editorial');
    editorialBtn.setAttribute('aria-pressed', String(style === 'editorial'));

    const colonPulse = currentPrefs.colonPulse !== false;
    root.classList.toggle('is-colon-static', !colonPulse);
    root.dataset.colonPulse = String(colonPulse);

    hour12Toggle.cb.checked = Boolean(currentPrefs.hour12);
    secondsToggle.cb.checked = Boolean(currentPrefs.showSeconds);
    colonPulseToggle.cb.checked = colonPulse;
    greetingToggle.cb.checked = currentPrefs.showGreeting !== false;
    mitToggle.cb.checked = currentPrefs.showInlineMit !== false;

    greetingEl.hidden = currentPrefs.showGreeting === false;
  }

  function stopTimer() {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  }

  function scheduleNextTick() {
    stopTimer();
    if (document.visibilityState === 'hidden') return;
    const nowMs = Date.now();
    const delay = currentPrefs.showSeconds
      ? 1000 - (nowMs % 1000) + 15
      : 60000 - (nowMs % 60000) + 30;
    timerId = window.setTimeout(() => {
      timerId = null;
      renderClock(false);
      scheduleNextTick();
    }, delay);
  }

  function restartTimer() {
    scheduleNextTick();
  }

  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'hidden') {
        stopTimer();
      } else {
        renderClock(true);
        restartTimer();
      }
    },
    { signal }
  );

  function update(nextState, nextPrefs) {
    if (nextState) currentState = nextState;
    if (nextPrefs) {
      currentPrefs = { ...currentPrefs, ...nextPrefs };
    }
    syncPrefsUI();
    renderClock(false);
    if (!editingMit) renderMit();
  }

  syncPrefsUI();
  renderClock(true);
  renderMit();
  restartTimer();

  return {
    update,
    destroy() {
      stopTimer();
      ac.abort();
      cleanPos?.();
      containerEl.replaceChildren();
    },
  };
}
