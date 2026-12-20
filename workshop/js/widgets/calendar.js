/**
 * 套系二：农历 · 24节气 · 月历 (calendar)
 * - @container 响应周视图（紧凑态）/ 完整月历（6x6 展开态）
 * - 集成 #core/lunar-solar 21 世纪精准 24 节气、农历与传统节日
 * - 标记 userData.countdowns 纪念日/倒数日（支持精确日期与每年重复）
 * - 读取 data/weekly/calendar.json；当 events 为空时展示「📅 查看最新置顶周表图」按钮直通周表高清灯箱
 */

import { announceStatus, setupDialogEnhancements, showToast } from '#core/dialog-utils';
import {
  getFestivalForDate,
  getLunarInfo,
  getMonthSolarTerms,
  getShanghaiDateKey,
  getShanghaiParts,
  getSolarTermForDate,
} from '#core/lunar-solar';
import { normalizeProtocolRelativeUrl, sanitizeHttpUrl } from '#core/url-safety';

const SVG_NS = 'http://www.w3.org/2000/svg';
const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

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

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateKeyFromParts(y, m0, d) {
  return `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
}

function buildSolarTermMap(year, month0) {
  const map = new Map();
  try {
    const raw = getMonthSolarTerms?.(year, month0);
    if (raw instanceof Map) {
      for (const [k, v] of raw.entries()) {
        map.set(Number(k), typeof v === 'string' ? v : v?.name || '');
      }
      return map;
    }
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!item) continue;
        const day = Number(item.day ?? item.date?.getDate?.() ?? String(item.dateKey || '').slice(8, 10));
        const name = item.name || item.term || '';
        if (day && name) map.set(day, name);
      }
      return map;
    }
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        const day = Number(k);
        const name = typeof v === 'string' ? v : v?.name || '';
        if (day && name) map.set(day, name);
      }
    }
  } catch {
    // fallback per-day lookup below
  }
  return map;
}

function getLunarShortLabel(lunar) {
  if (!lunar) return '';
  if (typeof lunar === 'string') return lunar.slice(-2);
  if (lunar.displayLabel) return lunar.displayLabel;
  if (lunar.dayName === '初一' && lunar.monthName) return lunar.monthName;
  return lunar.dayName || '';
}

function getLunarFullLabel(lunar) {
  if (!lunar) return '';
  if (typeof lunar === 'string') return lunar;
  if (lunar.fullLabel) return lunar.fullLabel;
  if (lunar.label) return lunar.label;
  return `农历${lunar.monthName || ''}${lunar.dayName || ''}`;
}

function matchCountdownsForDate(countdowns, dateKey) {
  if (!Array.isArray(countdowns) || !dateKey) return [];
  const mmdd = dateKey.slice(5);
  return countdowns.filter((cd) => {
    if (!cd || cd.enabled === false) return false;
    if (cd.kind === 'annual') {
      const m = cd.month ? String(cd.month).padStart(2, '0') : '';
      const d = cd.day ? String(cd.day).padStart(2, '0') : '';
      const annualMmdd = cd.date && /^\d{2}-\d{2}$/.test(cd.date) ? cd.date : m && d ? `${m}-${d}` : '';
      return annualMmdd === mmdd;
    }
    const target = cd.targetDate || cd.date || '';
    if (!target) return false;
    if (target === dateKey) return true;
    if (cd.repeatYearly && String(target).slice(-5) === mmdd) return true;
    return false;
  });
}

export function mount(containerEl, ctx) {
  const uid = `cal-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  const now = new Date();
  let viewYear = now.getFullYear();
  let viewMonth0 = now.getMonth();
  let selectedDateKey = getShanghaiDateKey(now);
  let currentState = ctx.store?.getState?.() || {};
  let weeklyEvents = [];
  let weeklyEventsLoaded = false;
  let disposed = false;

  const root = document.createElement('div');
  root.className = 'w-calendar';
  root.dataset.widgetType = 'calendar';

  // Header
  const header = document.createElement('div');
  header.className = 'widget-header calendar-header';

  const titleEl = document.createElement('h2');
  titleEl.className = 'widget-title calendar-month-title';

  const navGroup = document.createElement('div');
  navGroup.className = 'calendar-nav';

  const prevBtn = document.createElement('button');
  prevBtn.type = 'button';
  prevBtn.className = 'calendar-nav-btn';
  prevBtn.setAttribute('aria-label', '上个月');
  prevBtn.appendChild(createUseIcon('icon-prev'));
  prevBtn.addEventListener(
    'click',
    () => {
      viewMonth0 -= 1;
      if (viewMonth0 < 0) {
        viewMonth0 = 11;
        viewYear -= 1;
      }
      render();
    },
    { signal }
  );

  const todayBtn = document.createElement('button');
  todayBtn.type = 'button';
  todayBtn.className = 'calendar-nav-btn calendar-today-btn btn-nowrap';
  todayBtn.textContent = '今';
  todayBtn.setAttribute('aria-label', '回到今天');
  todayBtn.addEventListener(
    'click',
    () => {
      const today = new Date();
      viewYear = today.getFullYear();
      viewMonth0 = today.getMonth();
      selectedDateKey = getShanghaiDateKey(today);
      render();
    },
    { signal }
  );

  const nextBtn = document.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'calendar-nav-btn';
  nextBtn.setAttribute('aria-label', '下个月');
  nextBtn.appendChild(createUseIcon('icon-next'));
  nextBtn.addEventListener(
    'click',
    () => {
      viewMonth0 += 1;
      if (viewMonth0 > 11) {
        viewMonth0 = 0;
        viewYear += 1;
      }
      render();
    },
    { signal }
  );

  navGroup.append(prevBtn, todayBtn, nextBtn);
  header.append(titleEl, navGroup);

  // Weekday headers
  const weekRow = document.createElement('ul');
  weekRow.className = 'calendar-weekdays';
  weekRow.setAttribute('role', 'list');
  WEEKDAY_LABELS.forEach((w, idx) => {
    const li = document.createElement('li');
    li.textContent = w;
    if (idx >= 5) li.classList.add('is-weekend');
    weekRow.appendChild(li);
  });

  // Days grid
  const daysList = document.createElement('ol');
  daysList.className = 'calendar-days';
  daysList.setAttribute('role', 'list');

  // Sleek selected-day detail footer with compact 周表 + ＋ 倒数 pills
  const footer = document.createElement('div');
  footer.className = 'calendar-footer calendar-day-footer';

  const detailLine = document.createElement('p');
  detailLine.className = 'calendar-detail-line';

  const footerActions = document.createElement('div');
  footerActions.className = 'calendar-footer-actions';

  const weeklyBtn = document.createElement('button');
  weeklyBtn.type = 'button';
  weeklyBtn.className = 'calendar-weekly-btn btn-nowrap';
  weeklyBtn.setAttribute('aria-label', '查看最新置顶周表图');
  weeklyBtn.append(createUseIcon('icon-gallery'), document.createTextNode('周表'));
  weeklyBtn.addEventListener('click', openWeeklyScheduleLightbox, { signal });

  const addCountdownBtn = document.createElement('button');
  addCountdownBtn.type = 'button';
  addCountdownBtn.className = 'calendar-add-cd-btn btn-nowrap';
  addCountdownBtn.setAttribute('aria-label', '将选中日期添加到倒数日');
  addCountdownBtn.textContent = '＋ 倒数';
  addCountdownBtn.addEventListener('click', addSelectedDateToCountdown, { signal });

  footerActions.append(weeklyBtn, addCountdownBtn);
  footer.append(detailLine, footerActions);

  // Fallback lightbox dialog for weekly schedule when ctx.openLightbox isn't provided
  const fallbackDialog = document.createElement('dialog');
  fallbackDialog.className = 'workshop-dialog lightbox-dialog';
  fallbackDialog.setAttribute('closedby', 'any');
  const lbTitleId = `${uid}-lb-title`;
  fallbackDialog.setAttribute('aria-labelledby', lbTitleId);

  const lbHeader = document.createElement('div');
  lbHeader.className = 'lightbox-header';
  const lbTitle = document.createElement('h3');
  lbTitle.id = lbTitleId;
  lbTitle.className = 'dialog-title';
  const lbClose = document.createElement('button');
  lbClose.type = 'button';
  lbClose.className = 'dialog-close-btn';
  lbClose.setAttribute('aria-label', '关闭周表大图');
  lbClose.textContent = '×';
  lbClose.addEventListener('click', () => fallbackDialog.close(), { signal });
  lbHeader.append(lbTitle, lbClose);

  const lbImg = document.createElement('img');
  lbImg.className = 'lightbox-img';
  lbImg.decoding = 'async';

  const lbMeta = document.createElement('div');
  lbMeta.className = 'lightbox-meta';
  const lbLink = document.createElement('a');
  lbLink.className = 'lightbox-ext-link';
  lbLink.target = '_blank';
  lbLink.rel = 'noopener noreferrer';
  lbLink.textContent = '查看 B 站置顶动态原文 →';
  lbMeta.appendChild(lbLink);

  fallbackDialog.append(lbHeader, lbImg, lbMeta);
  const cleanDialog = setupDialogEnhancements(fallbackDialog);
  fallbackDialog.addEventListener(
    'close',
    () => {
      fallbackDialog.returnValue = '';
    },
    { signal }
  );

  root.append(header, weekRow, daysList, footer, fallbackDialog);
  containerEl.replaceChildren(root);

  async function openWeeklyScheduleLightbox() {
    try {
      const res = await fetch('data/weekly/manifest.json', { cache: 'no-cache', signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      const firstImg = Array.isArray(manifest.images) ? manifest.images[0] : null;
      const file = firstImg?.file || 'current.jpg';
      const fp = manifest.fingerprint ? `?v=${encodeURIComponent(manifest.fingerprint)}` : '';
      const src = `assets/weekly/${file}${fp}`;
      const title = manifest.title ? `小松绿周表 · ${manifest.title}` : '小松绿最新置顶周表';
      const normalizedDyn = manifest.dynamicUrl
        ? sanitizeHttpUrl(normalizeProtocolRelativeUrl(manifest.dynamicUrl))
        : '';

      const updatedLabel = (() => {
        if (manifest.updatedAt) {
          const parsed = new Date(manifest.updatedAt);
          if (!Number.isNaN(parsed.getTime())) {
            const p = getShanghaiParts(parsed);
            return `${p.month}月${p.day}日更新`;
          }
        }
        return manifest.title || manifest.pubTime || '';
      })();

      if (typeof ctx.openLightbox === 'function') {
        ctx.openLightbox({
          src,
          alt: title,
          title,
          subtitle: updatedLabel ? `同步：${updatedLabel}` : '',
          linkUrl: normalizedDyn,
          linkLabel: '查看 B 站置顶动态',
        });
        return;
      }

      lbTitle.textContent = title;
      lbImg.src = src;
      lbImg.alt = title;
      if (normalizedDyn) {
        lbLink.href = normalizedDyn;
        lbLink.hidden = false;
      } else {
        lbLink.hidden = true;
      }
      if (!fallbackDialog.open) fallbackDialog.showModal();
    } catch {
      showToast('周表数据暂不可用，请稍后重试');
    }
  }

  function addSelectedDateToCountdown() {
    if (!selectedDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDateKey)) return;
    const [sy, sm, sd] = selectedDateKey.split('-').map(Number);
    const selDate = new Date(sy, (sm || 1) - 1, sd || 1, 12, 0, 0);
    const selLunar = getLunarInfo(selDate);
    const selTermRaw = getSolarTermForDate(selDate);
    const selTerm = typeof selTermRaw === 'string' ? selTermRaw : selTermRaw?.name || '';
    const selFestRaw = getFestivalForDate?.(selDate, selLunar);
    const selFest = typeof selFestRaw === 'string' ? selFestRaw : selFestRaw?.name || '';

    const defaultTitle = selFest || selTerm || `${sm}月${sd}日倒数`;
    const newId = `cd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const todayKey = getShanghaiDateKey(new Date());

    ctx.store?.updateSlice?.('userData.countdowns', (prev) => {
      const arr = Array.isArray(prev) ? structuredClone(prev) : [];
      arr.push({
        id: newId,
        title: defaultTitle,
        targetDate: selectedDateKey,
        date: selectedDateKey,
        repeatYearly: false,
        createdAt: todayKey,
      });
      return arr;
    });

    showToast(`已添加倒数日「${defaultTitle}」(${selectedDateKey})`, {
      actionLabel: '撤销',
      onAction: () => {
        ctx.store?.updateSlice?.('userData.countdowns', (prev) => {
          const arr = Array.isArray(prev) ? prev : [];
          return arr.filter((c) => c.id !== newId);
        });
        showToast('已撤销添加倒数日');
        announceStatus(`已撤销添加倒数日 ${defaultTitle}`);
      },
    });
    announceStatus(`已将 ${selectedDateKey} 添加到倒数日 ${defaultTitle}`);
  }

  async function loadWeeklyCalendarEvents() {
    try {
      const res = await fetch('data/weekly/calendar.json', { cache: 'no-cache', signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      weeklyEvents = Array.isArray(data?.events) ? data.events : [];
    } catch {
      weeklyEvents = [];
    } finally {
      weeklyEventsLoaded = true;
      if (!disposed) render();
    }
  }

  function getEventsForDate(dateKey) {
    return weeklyEvents.filter((ev) => {
      if (!ev) return false;
      const evDate = ev.date || ev.startDate || (typeof ev.start === 'string' ? ev.start.slice(0, 10) : '');
      return evDate === dateKey;
    });
  }

  function render() {
    const todayKey = getShanghaiDateKey(new Date());
    const countdowns = Array.isArray(currentState?.userData?.countdowns)
      ? currentState.userData.countdowns
      : [];

    titleEl.textContent = `${viewYear} 年 ${viewMonth0 + 1} 月`;

    const firstDay = new Date(viewYear, viewMonth0, 1);
    const daysInMonth = new Date(viewYear, viewMonth0 + 1, 0).getDate();
    // Monday = 0 .. Sunday = 6
    const startOffset = (firstDay.getDay() + 6) % 7;
    const prevMonthDays = new Date(viewYear, viewMonth0, 0).getDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

    const termMap = buildSolarTermMap(viewYear, viewMonth0);

    // Determine which week row contains selectedDateKey (or today) for compact week-view CSS class
    let focusCellIdx = -1;
    const cells = [];

    for (let i = 0; i < totalCells; i += 1) {
      let cy = viewYear;
      let cm = viewMonth0;
      let cd;
      let isOutside = false;

      if (i < startOffset) {
        cd = prevMonthDays - startOffset + i + 1;
        cm = viewMonth0 - 1;
        if (cm < 0) {
          cm = 11;
          cy -= 1;
        }
        isOutside = true;
      } else if (i >= startOffset + daysInMonth) {
        cd = i - startOffset - daysInMonth + 1;
        cm = viewMonth0 + 1;
        if (cm > 11) {
          cm = 0;
          cy += 1;
        }
        isOutside = true;
      } else {
        cd = i - startOffset + 1;
      }

      const dObj = new Date(cy, cm, cd, 12, 0, 0);
      const key = dateKeyFromParts(cy, cm, cd);
      if (key === selectedDateKey) focusCellIdx = i;
      else if (focusCellIdx === -1 && key === todayKey) focusCellIdx = i;

      cells.push({ cy, cm, cd, dObj, key, isOutside });
    }

    const activeWeekRow = focusCellIdx >= 0 ? Math.floor(focusCellIdx / 7) : 0;

    daysList.replaceChildren();
    cells.forEach((cell, idx) => {
      const isWeekend = idx % 7 >= 5;
      const isToday = cell.key === todayKey;
      const isSelected = cell.key === selectedDateKey;

      const li = document.createElement('li');
      li.className = 'calendar-day-cell';
      if (Math.floor(idx / 7) === activeWeekRow) {
        li.classList.add('is-active-week');
      }
      if (isWeekend) li.classList.add('is-weekend');
      if (isToday) li.classList.add('is-today');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'calendar-day-btn';
      if (cell.isOutside) btn.classList.add('is-outside');
      if (isWeekend) btn.classList.add('is-weekend');
      if (isToday) btn.classList.add('is-today');
      if (isSelected) btn.classList.add('is-selected');
      btn.setAttribute('aria-pressed', String(isSelected));

      const lunar = getLunarInfo(cell.dObj);
      const solarTerm = (!cell.isOutside && termMap.get(cell.cd)) ||
        (() => {
          const t = getSolarTermForDate(cell.dObj);
          return typeof t === 'string' ? t : t?.name || '';
        })();
      const fest = getFestivalForDate?.(cell.dObj, lunar);
      const festName = typeof fest === 'string' ? fest : fest?.name || '';
      const dayCountdowns = matchCountdownsForDate(countdowns, cell.key);
      const dayEvents = getEventsForDate(cell.key);

      const numSpan = document.createElement('span');
      numSpan.className = 'cal-day-num';
      numSpan.textContent = String(cell.cd);

      const subSpan = document.createElement('span');
      subSpan.className = 'cal-day-sub';
      if (festName) {
        subSpan.textContent = festName.slice(0, 3);
        subSpan.classList.add('is-festival');
      } else if (solarTerm) {
        subSpan.textContent = solarTerm;
        subSpan.classList.add('is-term');
      } else {
        subSpan.textContent = getLunarShortLabel(lunar);
      }

      btn.append(numSpan, subSpan);

      if (dayCountdowns.length > 0 || dayEvents.length > 0) {
        const dot = document.createElement('span');
        dot.className = 'cal-day-dot';
        dot.setAttribute('aria-hidden', 'true');
        btn.appendChild(dot);
      }

      const ariaDesc = [
        `${cell.cy}年${cell.cm + 1}月${cell.cd}日`,
        getLunarFullLabel(lunar),
        solarTerm,
        festName,
        ...dayCountdowns.map((c) => c.title),
        ...dayEvents.map((ev) => ev.title || '直播排期'),
      ]
        .filter(Boolean)
        .join('，');
      btn.setAttribute('aria-label', ariaDesc);

      btn.addEventListener('click', () => {
        selectedDateKey = cell.key;
        if (cell.isOutside) {
          viewYear = cell.cy;
          viewMonth0 = cell.cm;
        }
        render();
      });

      li.appendChild(btn);
      daysList.appendChild(li);
    });

    // Selected day detail strip
    const [sy, sm, sd] = selectedDateKey.split('-').map(Number);
    const selDate = new Date(sy, (sm || 1) - 1, sd || 1, 12, 0, 0);
    const selLunar = getLunarInfo(selDate);
    const selTermRaw = getSolarTermForDate(selDate);
    const selTerm = typeof selTermRaw === 'string' ? selTermRaw : selTermRaw?.name || '';
    const selFestRaw = getFestivalForDate?.(selDate, selLunar);
    const selFest = typeof selFestRaw === 'string' ? selFestRaw : selFestRaw?.name || '';
    const selCountdowns = matchCountdownsForDate(countdowns, selectedDateKey);
    const selEvents = getEventsForDate(selectedDateKey);

    const detailParts = [
      `${sm}月${sd}日`,
      getLunarFullLabel(selLunar),
      selTerm,
      selFest,
      ...selCountdowns.map((c) => `⏳ ${c.title}`),
      ...selEvents.map((ev) => `📺 ${ev.title || '直播安排'}`),
    ].filter(Boolean);
    detailLine.textContent = detailParts.join(' · ');
    detailLine.title = detailLine.textContent;
    addCountdownBtn.setAttribute('aria-label', `将 ${selectedDateKey} 添加到倒数日`);
  }

  function update(nextState) {
    if (nextState) currentState = nextState;
    render();
  }

  render();
  loadWeeklyCalendarEvents();

  return {
    update,
    destroy() {
      disposed = true;
      ac.abort();
      cleanDialog?.();
      containerEl.replaceChildren();
    },
  };
}
