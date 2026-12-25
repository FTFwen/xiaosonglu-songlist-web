/**
 * 套系二：农历 · 24节气 · 月历 (calendar)
 * - @container 响应周视图（紧凑态）/ 完整月历（6x6 展开态）
 * - 集成 #core/lunar-solar 21 世纪精准 24 节气、农历与传统节日
 * - 标记 userData.countdowns 纪念日/倒数日（支持精确日期与每年重复）
 * - 读取 data/weekly/calendar.json；当 events 为空时展示「📅 查看最新置顶周表图」按钮直通周表高清灯箱
 */

import {
  announceStatus,
  isImeComposing,
  setupDialogEnhancements,
  showToast,
} from '#core/dialog-utils';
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
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];

function msUntilNextShanghaiMidnight(now = new Date()) {
  // Asia/Shanghai is permanently UTC+8 (no DST)
  const utc8Ms = now.getTime() + 8 * 3600_000;
  const elapsedMs = ((utc8Ms % DAY_MS) + DAY_MS) % DAY_MS;
  return Math.max(1000, DAY_MS - elapsedMs + 1200);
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

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateKeyFromParts(y, m0, d) {
  return `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
}

function parseDateKeyParts(dateKey) {
  const m = String(dateKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return { year: Number(m[1]), month0: Number(m[2]) - 1, day: Number(m[3]) };
}

function shiftDateKeyByDays(dateKey, deltaDays) {
  const p = parseDateKeyParts(dateKey);
  if (!p) return dateKey;
  const dt = new Date(Date.UTC(p.year, p.month0, p.day + deltaDays));
  return dateKeyFromParts(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
}

function shiftDateKeyByMonths(dateKey, deltaMonths) {
  const p = parseDateKeyParts(dateKey);
  if (!p) return dateKey;
  const totalMonths = p.year * 12 + p.month0 + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth0 = ((totalMonths % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth0 + 1, 0)).getUTCDate();
  const clampedDay = Math.min(p.day, maxDay);
  return dateKeyFromParts(targetYear, targetMonth0, clampedDay);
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

  // Strictly anchor initial view month & selected date to Asia/Shanghai
  const initialShanghai = getShanghaiParts(new Date());
  let viewYear = initialShanghai.year;
  let viewMonth0 = initialShanghai.month - 1;
  let selectedDateKey = initialShanghai.dateKey;
  let lastRenderedTodayKey = initialShanghai.dateKey;
  let pickerYear = viewYear;
  let pickerOpen = false;
  let midnightTimer = null;
  let currentState = ctx.store?.getState?.() || {};
  let weeklyEvents = [];
  let disposed = false;

  const root = document.createElement('div');
  root.className = 'w-calendar';
  root.dataset.widgetType = 'calendar';

  // Header
  const header = document.createElement('div');
  header.className = 'widget-header calendar-header';

  const titleEl = document.createElement('h2');
  titleEl.className = 'widget-title calendar-month-title';

  const monthJumpBtn = document.createElement('button');
  monthJumpBtn.type = 'button';
  monthJumpBtn.className = 'calendar-month-jump-btn btn-nowrap';
  monthJumpBtn.setAttribute('aria-expanded', 'false');
  monthJumpBtn.setAttribute('aria-controls', `${uid}-ym-picker`);
  monthJumpBtn.title = '点击快速跳转年份与月份';
  monthJumpBtn.addEventListener(
    'click',
    () => {
      pickerOpen = !pickerOpen;
      if (pickerOpen) pickerYear = viewYear;
      syncYmPicker();
    },
    { signal }
  );
  titleEl.appendChild(monthJumpBtn);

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
      pickerOpen = false;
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
      pickerOpen = false;
      const sh = getShanghaiParts(new Date());
      viewYear = sh.year;
      viewMonth0 = sh.month - 1;
      selectedDateKey = sh.dateKey;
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
      pickerOpen = false;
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

  // Inline Year/Month quick jump overlay
  const ymPicker = document.createElement('div');
  ymPicker.id = `${uid}-ym-picker`;
  ymPicker.className = 'calendar-ym-picker';
  ymPicker.setAttribute('role', 'region');
  ymPicker.setAttribute('aria-label', '快速切换年月');
  ymPicker.hidden = true;

  const ymHead = document.createElement('div');
  ymHead.className = 'calendar-ym-head';

  const ymPrevYear = document.createElement('button');
  ymPrevYear.type = 'button';
  ymPrevYear.className = 'calendar-ym-step';
  ymPrevYear.textContent = '‹';
  ymPrevYear.setAttribute('aria-label', '上一年');
  ymPrevYear.addEventListener(
    'click',
    () => {
      pickerYear = Math.max(1900, pickerYear - 1);
      syncYmPicker();
    },
    { signal }
  );

  const ymYearLabel = document.createElement('span');
  ymYearLabel.className = 'calendar-ym-year tabular-nums';

  const ymNextYear = document.createElement('button');
  ymNextYear.type = 'button';
  ymNextYear.className = 'calendar-ym-step';
  ymNextYear.textContent = '›';
  ymNextYear.setAttribute('aria-label', '下一年');
  ymNextYear.addEventListener(
    'click',
    () => {
      pickerYear = Math.min(2099, pickerYear + 1);
      syncYmPicker();
    },
    { signal }
  );

  const ymThisMonthBtn = document.createElement('button');
  ymThisMonthBtn.type = 'button';
  ymThisMonthBtn.className = 'calendar-ym-now btn-nowrap';
  ymThisMonthBtn.textContent = '本月';
  ymThisMonthBtn.addEventListener(
    'click',
    () => {
      const sh = getShanghaiParts(new Date());
      viewYear = sh.year;
      viewMonth0 = sh.month - 1;
      selectedDateKey = sh.dateKey;
      pickerOpen = false;
      syncYmPicker();
      render();
      monthJumpBtn.focus();
    },
    { signal }
  );

  ymHead.append(ymPrevYear, ymYearLabel, ymNextYear, ymThisMonthBtn);

  const ymMonthsGrid = document.createElement('div');
  ymMonthsGrid.className = 'calendar-ym-months';
  const ymMonthBtns = [];
  for (let m = 0; m < 12; m += 1) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'calendar-ym-month-btn tabular-nums';
    btn.textContent = `${m + 1}月`;
    btn.addEventListener(
      'click',
      () => {
        viewYear = pickerYear;
        viewMonth0 = m;
        pickerOpen = false;
        syncYmPicker();
        render();
        monthJumpBtn.focus();
        announceStatus(`已切换至 ${viewYear} 年 ${viewMonth0 + 1} 月`);
      },
      { signal }
    );
    ymMonthBtns.push(btn);
    ymMonthsGrid.appendChild(btn);
  }

  ymPicker.append(ymHead, ymMonthsGrid);
  ymPicker.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        pickerOpen = false;
        syncYmPicker();
        monthJumpBtn.focus();
      }
    },
    { signal }
  );

  function syncYmPicker() {
    ymPicker.hidden = !pickerOpen;
    monthJumpBtn.setAttribute('aria-expanded', String(pickerOpen));
    ymYearLabel.textContent = `${pickerYear} 年`;
    const sh = getShanghaiParts(new Date());
    ymMonthBtns.forEach((btn, m) => {
      const isActive = pickerYear === viewYear && m === viewMonth0;
      const isCurrent = pickerYear === sh.year && m === sh.month - 1;
      btn.classList.toggle('is-active', isActive);
      btn.classList.toggle('is-current', isCurrent);
      btn.setAttribute('aria-pressed', String(isActive));
    });
  }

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

  // Days grid (WAI-ARIA grid -> row -> gridcell with roving tabIndex)
  const daysList = document.createElement('div');
  daysList.className = 'calendar-days';
  daysList.setAttribute('role', 'grid');
  daysList.setAttribute('aria-label', '农历与节气日历日期网格');

  daysList.addEventListener(
    'keydown',
    (e) => {
      const targetBtn = e.target?.closest?.('.calendar-day-btn');
      if (!targetBtn) return;
      const curKey = targetBtn.dataset.dateKey || selectedDateKey;
      const parts = parseDateKeyParts(curKey);
      if (!parts) return;

      let nextKey = '';
      if (e.key === 'ArrowLeft') {
        nextKey = shiftDateKeyByDays(curKey, -1);
      } else if (e.key === 'ArrowRight') {
        nextKey = shiftDateKeyByDays(curKey, 1);
      } else if (e.key === 'ArrowUp') {
        nextKey = shiftDateKeyByDays(curKey, -7);
      } else if (e.key === 'ArrowDown') {
        nextKey = shiftDateKeyByDays(curKey, 7);
      } else if (e.key === 'Home') {
        const dt = new Date(Date.UTC(parts.year, parts.month0, parts.day));
        const monOffset = (dt.getUTCDay() + 6) % 7;
        nextKey = shiftDateKeyByDays(curKey, -monOffset);
      } else if (e.key === 'End') {
        const dt = new Date(Date.UTC(parts.year, parts.month0, parts.day));
        const monOffset = (dt.getUTCDay() + 6) % 7;
        nextKey = shiftDateKeyByDays(curKey, 6 - monOffset);
      } else if (e.key === 'PageUp') {
        nextKey = shiftDateKeyByMonths(curKey, e.shiftKey ? -12 : -1);
      } else if (e.key === 'PageDown') {
        nextKey = shiftDateKeyByMonths(curKey, e.shiftKey ? 12 : 1);
      } else {
        return;
      }

      e.preventDefault();
      const nextParts = parseDateKeyParts(nextKey);
      if (!nextParts) return;
      selectedDateKey = nextKey;
      viewYear = nextParts.year;
      viewMonth0 = nextParts.month0;
      pickerOpen = false;
      syncYmPicker();
      render({ focusSelected: true });
    },
    { signal }
  );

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
  addCountdownBtn.addEventListener('click', openQuickAddCountdownDialog, { signal });

  footerActions.append(weeklyBtn, addCountdownBtn);
  footer.append(detailLine, footerActions);

  // Quick custom title confirmation dialog for "＋ 倒数" (with deduplication)
  const addCdDialog = document.createElement('dialog');
  addCdDialog.className = 'workshop-dialog calendar-cd-dialog';
  addCdDialog.setAttribute('closedby', 'any');
  const cdDlgTitleId = `${uid}-cd-title`;
  addCdDialog.setAttribute('aria-labelledby', cdDlgTitleId);

  const cdForm = document.createElement('form');
  cdForm.className = 'countdown-form';
  cdForm.noValidate = true;

  const cdHeading = document.createElement('h3');
  cdHeading.id = cdDlgTitleId;
  cdHeading.className = 'dialog-title';
  cdHeading.textContent = '添加到倒数日';

  const cdDateHint = document.createElement('p');
  cdDateHint.className = 'calendar-cd-date-hint tabular-nums';

  const cdTitleInputId = `${uid}-cd-input`;
  const cdTitleField = document.createElement('div');
  cdTitleField.className = 'form-field';
  const cdTitleLabel = document.createElement('label');
  cdTitleLabel.setAttribute('for', cdTitleInputId);
  cdTitleLabel.textContent = '倒数日名称';
  const cdTitleInput = document.createElement('input');
  cdTitleInput.id = cdTitleInputId;
  cdTitleInput.type = 'text';
  cdTitleInput.maxLength = 40;
  cdTitleInput.required = true;
  cdTitleInput.placeholder = '输入纪念日或待办标题…';
  cdTitleField.append(cdTitleLabel, cdTitleInput);

  const cdRepeatLabel = document.createElement('label');
  cdRepeatLabel.className = 'countdown-check-row';
  const cdRepeatCb = document.createElement('input');
  cdRepeatCb.type = 'checkbox';
  const cdRepeatText = document.createElement('span');
  cdRepeatText.textContent = '每年重复（纪念日 / 生日）';
  cdRepeatLabel.append(cdRepeatCb, cdRepeatText);

  const cdDupNote = document.createElement('p');
  cdDupNote.className = 'calendar-cd-dup-note';
  cdDupNote.hidden = true;

  const cdActions = document.createElement('div');
  cdActions.className = 'dialog-actions';
  const cdCancelBtn = document.createElement('button');
  cdCancelBtn.type = 'button';
  cdCancelBtn.className = 'btn-secondary btn-nowrap';
  cdCancelBtn.textContent = '取消';
  cdCancelBtn.addEventListener('click', () => addCdDialog.close(), { signal });

  const cdConfirmBtn = document.createElement('button');
  cdConfirmBtn.type = 'submit';
  cdConfirmBtn.className = 'btn-primary btn-nowrap';
  cdConfirmBtn.textContent = '确认添加';
  cdActions.append(cdCancelBtn, cdConfirmBtn);

  cdForm.append(cdHeading, cdDateHint, cdTitleField, cdRepeatLabel, cdDupNote, cdActions);
  addCdDialog.appendChild(cdForm);
  const cleanCdDialog = setupDialogEnhancements(addCdDialog);

  cdForm.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && isImeComposing(e)) {
        e.preventDefault();
      }
    },
    { signal }
  );

  cdForm.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      if (!selectedDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDateKey)) return;
      const title = cdTitleInput.value.trim().slice(0, 40);
      if (!title) {
        cdTitleInput.focus();
        return;
      }

      const existingList = Array.isArray(ctx.store?.getState?.()?.userData?.countdowns)
        ? ctx.store.getState().userData.countdowns
        : [];
      const duplicate = existingList.find((c) => {
        if (!c || c.enabled === false) return false;
        const target = c.targetDate || c.date || '';
        return target === selectedDateKey && String(c.title || '').trim() === title;
      });
      if (duplicate) {
        addCdDialog.close();
        showToast(`倒数日「${title}」(${selectedDateKey}) 已存在`);
        announceStatus(`该日期已存在同名倒数日 ${title}`);
        return;
      }

      const newId = `cd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const todayKey = getShanghaiDateKey(new Date());
      const repeatYearly = cdRepeatCb.checked;

      ctx.store?.updateSlice?.('userData.countdowns', (prev) => {
        const arr = Array.isArray(prev) ? structuredClone(prev) : [];
        arr.push({
          id: newId,
          title,
          targetDate: selectedDateKey,
          date: selectedDateKey,
          repeatYearly,
          createdAt: todayKey,
        });
        return arr;
      });

      addCdDialog.close();
      showToast(`已添加倒数日「${title}」(${selectedDateKey})`, {
        actionLabel: '撤销',
        onAction: () => {
          ctx.store?.updateSlice?.('userData.countdowns', (prev) => {
            const arr = Array.isArray(prev) ? prev : [];
            return arr.filter((c) => c.id !== newId);
          });
          showToast('已撤销添加倒数日');
          announceStatus(`已撤销添加倒数日 ${title}`);
        },
      });
      announceStatus(`已将 ${selectedDateKey} 添加到倒数日 ${title}`);
    },
    { signal }
  );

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

  root.append(header, ymPicker, weekRow, daysList, footer, addCdDialog, fallbackDialog);
  containerEl.replaceChildren(root);

  async function openWeeklyScheduleLightbox() {
    try {
      const res = await fetch('data/weekly/manifest.json', { cache: 'no-cache', signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      const fp = manifest.fingerprint ? `?v=${encodeURIComponent(manifest.fingerprint)}` : '';
      const rawImages = Array.isArray(manifest.images) && manifest.images.length > 0
        ? manifest.images
        : [{ file: 'current.jpg' }];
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

      const slides = rawImages.map((img, idx) => ({
        src: `assets/weekly/${img?.file || 'current.jpg'}${fp}`,
        alt: rawImages.length > 1 ? `${title} (${idx + 1}/${rawImages.length})` : title,
        title,
        subtitle: updatedLabel ? `同步：${updatedLabel}` : '',
        linkUrl: normalizedDyn,
        linkLabel: '查看 B 站置顶动态',
      }));

      if (typeof ctx.openLightbox === 'function') {
        ctx.openLightbox({
          ...slides[0],
          slides,
          index: 0,
        });
        return;
      }

      lbTitle.textContent = title;
      lbImg.src = slides[0].src;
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

  function openQuickAddCountdownDialog() {
    if (!selectedDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(selectedDateKey)) return;
    const [sy, sm, sd] = selectedDateKey.split('-').map(Number);
    const selDate = new Date(sy, (sm || 1) - 1, sd || 1, 12, 0, 0);
    const selLunar = getLunarInfo(selDate);
    const selTermRaw = getSolarTermForDate(selDate);
    const selTerm = typeof selTermRaw === 'string' ? selTermRaw : selTermRaw?.name || '';
    const selFestRaw = getFestivalForDate?.(selDate, selLunar);
    const selFest = typeof selFestRaw === 'string' ? selFestRaw : selFestRaw?.name || '';

    const defaultTitle = selFest || selTerm || `${sm}月${sd}日倒数`;
    cdDateHint.textContent = `目标日期：${selectedDateKey}（${getLunarFullLabel(selLunar)}）`;
    cdTitleInput.value = defaultTitle;
    cdRepeatCb.checked = false;

    const existingOnDay = matchCountdownsForDate(
      ctx.store?.getState?.()?.userData?.countdowns || [],
      selectedDateKey
    ).filter((c) => !c.builtin);
    if (existingOnDay.length > 0) {
      cdDupNote.textContent = `该日期已有倒数日：${existingOnDay.map((c) => `「${c.title}」`).join('、')}，修改名称可新增其他事件`;
      cdDupNote.hidden = false;
    } else {
      cdDupNote.hidden = true;
    }

    if (!addCdDialog.open) addCdDialog.showModal();
    cdTitleInput.focus({ preventScroll: true });
    cdTitleInput.select();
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

  function render({ focusSelected = false } = {}) {
    const todayKey = getShanghaiDateKey(new Date());
    lastRenderedTodayKey = todayKey;
    const countdowns = Array.isArray(currentState?.userData?.countdowns)
      ? currentState.userData.countdowns
      : [];

    monthJumpBtn.textContent = `${viewYear} 年 ${viewMonth0 + 1} 月 ▾`;

    const firstDay = new Date(Date.UTC(viewYear, viewMonth0, 1));
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth0 + 1, 0)).getUTCDate();
    // Monday = 0 .. Sunday = 6
    const startOffset = (firstDay.getUTCDay() + 6) % 7;
    const prevMonthDays = new Date(Date.UTC(viewYear, viewMonth0, 0)).getUTCDate();
    const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

    const termMap = buildSolarTermMap(viewYear, viewMonth0);

    // Determine active week row & roving tabindex target
    let focusCellIdx = -1;
    let firstInMonthIdx = -1;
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
        if (firstInMonthIdx === -1) firstInMonthIdx = i;
      }

      const dObj = new Date(cy, cm, cd, 12, 0, 0);
      const key = dateKeyFromParts(cy, cm, cd);
      if (key === selectedDateKey) focusCellIdx = i;
      else if (focusCellIdx === -1 && key === todayKey) focusCellIdx = i;

      cells.push({ cy, cm, cd, dObj, key, isOutside });
    }

    const rovingIdx = focusCellIdx >= 0 ? focusCellIdx : Math.max(0, firstInMonthIdx);
    const activeWeekRow = Math.floor(rovingIdx / 7);

    daysList.replaceChildren();
    let btnToFocus = null;
    const weekCount = totalCells / 7;

    for (let w = 0; w < weekCount; w += 1) {
      const rowEl = document.createElement('div');
      rowEl.className = 'calendar-week-row';
      rowEl.setAttribute('role', 'row');

      for (let d = 0; d < 7; d += 1) {
        const idx = w * 7 + d;
        const cell = cells[idx];
        const isWeekend = d >= 5;
        const isToday = cell.key === todayKey;
        const isSelected = cell.key === selectedDateKey;
        const isRovingTabStop = idx === rovingIdx;

        const cellEl = document.createElement('div');
        cellEl.className = 'calendar-day-cell';
        cellEl.setAttribute('role', 'gridcell');
        cellEl.setAttribute('aria-selected', String(isSelected));
        if (w === activeWeekRow) {
          cellEl.classList.add('is-active-week');
        }
        if (isWeekend) cellEl.classList.add('is-weekend');
        if (isToday) cellEl.classList.add('is-today');

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'calendar-day-btn';
        btn.dataset.dateKey = cell.key;
        btn.tabIndex = isRovingTabStop ? 0 : -1;
        if (cell.isOutside) btn.classList.add('is-outside');
        if (isWeekend) btn.classList.add('is-weekend');
        if (isToday) {
          btn.classList.add('is-today');
          btn.setAttribute('aria-current', 'date');
        }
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
          render({ focusSelected: true });
        });

        if (focusSelected && isRovingTabStop) {
          btnToFocus = btn;
        }

        cellEl.appendChild(btn);
        rowEl.appendChild(cellEl);
      }

      daysList.appendChild(rowEl);
    }

    if (btnToFocus) {
      btnToFocus.focus({ preventScroll: true });
    }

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

  function scheduleMidnightRefresh() {
    if (midnightTimer !== null) {
      window.clearTimeout(midnightTimer);
      midnightTimer = null;
    }
    if (disposed) return;
    midnightTimer = window.setTimeout(() => {
      midnightTimer = null;
      if (disposed) return;
      const sh = getShanghaiParts(new Date());
      if (sh.dateKey !== lastRenderedTodayKey) {
        if (selectedDateKey === lastRenderedTodayKey) {
          selectedDateKey = sh.dateKey;
          viewYear = sh.year;
          viewMonth0 = sh.month - 1;
        }
        render();
      }
      scheduleMidnightRefresh();
    }, msUntilNextShanghaiMidnight(new Date()));
  }

  document.addEventListener(
    'visibilitychange',
    () => {
      if (disposed || document.visibilityState !== 'visible') return;
      const sh = getShanghaiParts(new Date());
      if (sh.dateKey !== lastRenderedTodayKey) {
        if (selectedDateKey === lastRenderedTodayKey) {
          selectedDateKey = sh.dateKey;
          viewYear = sh.year;
          viewMonth0 = sh.month - 1;
        }
        render();
        scheduleMidnightRefresh();
      }
    },
    { signal }
  );

  function update(nextState) {
    if (nextState) currentState = nextState;
    render();
  }

  render();
  scheduleMidnightRefresh();
  loadWeeklyCalendarEvents();

  return {
    update,
    destroy() {
      disposed = true;
      if (midnightTimer !== null) {
        window.clearTimeout(midnightTimer);
        midnightTimer = null;
      }
      ac.abort();
      cleanCdDialog?.();
      cleanDialog?.();
      containerEl.replaceChildren();
    },
  };
}
