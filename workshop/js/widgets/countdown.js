/**
 * 套系二：倒数日 / 纪念日 (countdown)
 * - 紧凑态聚焦最近 1 个目标天数（tabular-nums）；展开态展示多条倒数与柔和进度条
 * - 完整 CRUD（原生 <dialog closedby="any"> 新增/编辑/删除 userData.countdowns）
 * - 内置动态目标：下一节气 (#core/lunar-solar)、距离周末，以及可选小松绿首播纪念日 (08-07)
 */

import {
  announceStatus,
  isImeComposing,
  setupDialogEnhancements,
  showToast,
} from '#core/dialog-utils';
import { getNextSolarTerm, getShanghaiDateKey, getShanghaiParts } from '#core/lunar-solar';
import { sanitizeColor } from '#core/url-safety';

const DAY_MS = 24 * 60 * 60 * 1000;

const COUNTDOWN_COLOR_SWATCHES = Object.freeze([
  { id: 'sage', value: '#6f8f4e', label: '松绿' },
  { id: 'sky', value: '#4a8ec2', label: '晴空蓝' },
  { id: 'amber', value: '#d48b3b', label: '暖杏金' },
  { id: 'coral', value: '#d96b6b', label: '珊瑚粉' },
  { id: 'lavender', value: '#8c72b8', label: '丁香紫' },
  { id: 'teal', value: '#3f968b', label: '青黛绿' },
]);

function msUntilNextShanghaiMidnight(now = new Date()) {
  // Asia/Shanghai is permanently UTC+8 (no DST)
  const utc8Ms = now.getTime() + 8 * 3600_000;
  const elapsedMs = ((utc8Ms % DAY_MS) + DAY_MS) % DAY_MS;
  return Math.max(1000, DAY_MS - elapsedMs + 1200);
}

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function resolveAnnualDateForYear(year, mmdd) {
  const m = String(mmdd || '').match(/^(\d{2})-(\d{2})$/);
  if (!m) return `${year}-01-01`;
  const month = Math.max(1, Math.min(12, Number(m[1])));
  const rawDay = Math.max(1, Math.min(31, Number(m[2])));
  const maxDay = month === 2
    ? (isLeapYear(year) ? 29 : 28)
    : new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clampedDay = Math.min(rawDay, maxDay);
  return `${year}-${String(month).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

function parseDateKeyLocal(dateKey) {
  const m = String(dateKey || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function diffDays(fromKey, toKey) {
  const a = parseDateKeyLocal(fromKey);
  const b = parseDateKeyLocal(toKey);
  if (!a || !b) return 0;
  return Math.round((b.getTime() - a.getTime()) / DAY_MS);
}

export function resolveNextOccurrence(targetDate, repeatYearly, todayKey) {
  const today = parseDateKeyLocal(todayKey);
  if (!today) return { dateKey: targetDate, daysLeft: 0 };

  if (!repeatYearly) {
    return { dateKey: targetDate, daysLeft: diffDays(todayKey, targetDate) };
  }

  const raw = String(targetDate || '').trim();
  const mmdd = /^\d{2}-\d{2}$/.test(raw) ? raw : raw.slice(5, 10);
  if (!/^\d{2}-\d{2}$/.test(mmdd)) {
    return { dateKey: targetDate, daysLeft: 0 };
  }
  const thisYear = today.getFullYear();
  let candidate = resolveAnnualDateForYear(thisYear, mmdd);
  let delta = diffDays(todayKey, candidate);
  if (delta < 0) {
    candidate = resolveAnnualDateForYear(thisYear + 1, mmdd);
    delta = diffDays(todayKey, candidate);
  }
  return { dateKey: candidate, daysLeft: delta };
}

function computeProgress(daysLeft, spanDays = 365) {
  if (daysLeft <= 0) return 100;
  const clamped = Math.max(0, Math.min(1, 1 - daysLeft / Math.max(1, spanDays)));
  return Math.round(clamped * 100);
}

function resolveDynamicCountdown(entry, now, todayKey) {
  if (!entry || entry.enabled === false) return null;

  if (entry.kind === 'next-solar-term') {
    const nextTerm = getNextSolarTerm?.(now, { includeToday: true });
    if (!nextTerm) return null;
    return {
      ...entry,
      title: `节气 · ${nextTerm.name}`,
      resolvedDate: nextTerm.dateKey || todayKey,
      daysLeft: nextTerm.daysUntil ?? 0,
      progress: computeProgress(nextTerm.daysUntil ?? 0, 15),
      builtin: true,
      badge: '节气',
    };
  }

  if (entry.kind === 'next-weekend') {
    const dow = getShanghaiParts(now).weekday;
    const daysToSat = dow === 0 || dow === 6 ? 0 : 6 - dow;
    return {
      ...entry,
      title: daysToSat === 0 ? '周末愉快 🌿' : entry.title || '距离周末',
      resolvedDate: todayKey,
      daysLeft: daysToSat,
      progress: computeProgress(daysToSat, 5),
      builtin: true,
      badge: '每周',
    };
  }

  if (entry.kind === 'annual') {
    const mm = entry.month ? String(entry.month).padStart(2, '0') : '';
    const dd = entry.day ? String(entry.day).padStart(2, '0') : '';
    const mmdd = entry.date && /^\d{2}-\d{2}$/.test(entry.date) ? entry.date : mm && dd ? `${mm}-${dd}` : '';
    if (!mmdd) return null;
    const { dateKey, daysLeft } = resolveNextOccurrence(mmdd, true, todayKey);
    // Keep original MM-DD / leap-year anchor intact for editing without corrupting 02-29
    const editableDate = /^\d{4}-\d{2}-\d{2}$/.test(String(entry.targetDate || ''))
      ? entry.targetDate
      : `2024-${mmdd}`;
    return {
      ...entry,
      targetDate: editableDate,
      storedDate: entry.targetDate || entry.date || mmdd,
      resolvedDate: dateKey,
      repeatYearly: true,
      daysLeft,
      progress: computeProgress(daysLeft, 365),
      builtin: Boolean(entry.builtin),
      badge: entry.builtin ? '纪念' : '每年',
    };
  }

  const rawDate = entry.targetDate || entry.date || '';
  if (!entry.title || !rawDate) return null;
  // Use leap year 2024 as editable anchor when stored as bare MM-DD so 02-29 stays valid in <input type="date">
  const normalizedTarget = /^\d{2}-\d{2}$/.test(rawDate) ? `2024-${rawDate}` : rawDate;
  const repeatYearly = Boolean(entry.repeatYearly || /^\d{2}-\d{2}$/.test(rawDate));
  const { dateKey, daysLeft } = resolveNextOccurrence(rawDate, repeatYearly, todayKey);
  const span = repeatYearly
    ? 365
    : Math.max(7, Math.abs(diffDays(entry.createdAt || todayKey, dateKey)) || 30);
  return {
    ...entry,
    targetDate: normalizedTarget,
    storedDate: rawDate,
    resolvedDate: dateKey,
    repeatYearly,
    daysLeft,
    progress: computeProgress(daysLeft, span),
    builtin: Boolean(entry.builtin),
  };
}

function buildBuiltinItems(now, todayKey, userCountdowns, includeDebut) {
  const list = [];
  const hasSolar = userCountdowns.some((c) => c?.kind === 'next-solar-term');
  const hasWeekend = userCountdowns.some((c) => c?.kind === 'next-weekend');
  const hasDebut = userCountdowns.some(
    (c) =>
      c?.id === 'cd-debut' ||
      String(c?.targetDate || c?.date || '').endsWith('08-07') ||
      String(c?.title || '').includes('首播')
  );

  if (!hasSolar) {
    const resolved = resolveDynamicCountdown({ id: 'builtin-solar-term', kind: 'next-solar-term', builtin: true }, now, todayKey);
    if (resolved) list.push(resolved);
  }
  if (!hasWeekend) {
    const resolved = resolveDynamicCountdown({ id: 'builtin-weekend', title: '距离周末', kind: 'next-weekend', builtin: true }, now, todayKey);
    if (resolved) list.push(resolved);
  }
  if (includeDebut && !hasDebut) {
    const resolved = resolveDynamicCountdown({ id: 'builtin-xsl-debut', title: '小松绿首播纪念日', kind: 'annual', date: '08-07', builtin: true }, now, todayKey);
    if (resolved) list.push(resolved);
  }

  return list;
}

export function mount(containerEl, ctx) {
  const uid = `cd-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let currentState = ctx.store?.getState?.() || {};
  let currentPrefs = {
    showBuiltins: true,
    showDebutAnniversary: true,
    featuredId: null,
    ...(ctx.viewPrefs || {}),
  };
  let editingId = null;
  let selectedColor = COUNTDOWN_COLOR_SWATCHES[0].value;
  let midnightTimer = null;
  let lastRenderedDateKey = '';
  let disposed = false;

  const root = document.createElement('div');
  root.className = 'w-countdown';
  root.dataset.widgetType = 'countdown';

  // Header
  const header = document.createElement('div');
  header.className = 'widget-header countdown-header';

  const heading = document.createElement('h2');
  heading.className = 'widget-title';
  heading.textContent = '倒数日';

  const headerActions = document.createElement('div');
  headerActions.className = 'countdown-header-actions';

  const builtinsBtn = document.createElement('button');
  builtinsBtn.type = 'button';
  builtinsBtn.className = 'countdown-builtins-btn btn-nowrap';
  builtinsBtn.textContent = '内置';
  builtinsBtn.title = '显示或隐藏内置倒数日（节气 / 周末 / 首播纪念日）';
  builtinsBtn.setAttribute('aria-pressed', String(currentPrefs.showBuiltins !== false));
  builtinsBtn.addEventListener(
    'click',
    () => {
      const nextShow = currentPrefs.showBuiltins === false;
      currentPrefs = { ...currentPrefs, showBuiltins: nextShow };
      ctx.setViewPrefs?.({ showBuiltins: nextShow });
      render();
      announceStatus(nextShow ? '已显示内置倒数日' : '已隐藏内置倒数日');
    },
    { signal }
  );

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'countdown-add-btn btn-nowrap';
  addBtn.setAttribute('aria-label', '添加倒数日');
  addBtn.textContent = '＋ 添加';
  addBtn.addEventListener('click', () => openDialog(null), { signal });

  headerActions.append(builtinsBtn, addBtn);
  header.append(heading, headerActions);

  // Compact hero block (highlights featured or nearest upcoming target)
  const hero = document.createElement('div');
  hero.className = 'countdown-hero compact-priority';

  const heroMain = document.createElement('div');
  heroMain.className = 'countdown-hero-main';

  const heroDot = document.createElement('span');
  heroDot.className = 'countdown-color-dot';
  heroDot.setAttribute('aria-hidden', 'true');
  heroDot.hidden = true;

  const heroTitle = document.createElement('span');
  heroTitle.className = 'countdown-hero-title';

  heroMain.append(heroDot, heroTitle);

  const heroMeta = document.createElement('div');
  heroMeta.className = 'countdown-hero-meta';

  const heroDaysWrap = document.createElement('span');
  heroDaysWrap.className = 'countdown-hero-days btn-nowrap tabular-nums';

  const heroDate = document.createElement('span');
  heroDate.className = 'countdown-hero-date hide-when-narrow tabular-nums';

  const heroActions = document.createElement('div');
  heroActions.className = 'countdown-hero-actions';
  heroActions.hidden = true;

  heroMeta.append(heroDaysWrap, heroDate, heroActions);
  hero.append(heroMain, heroMeta);

  // Expanded list
  const scrollWrap = document.createElement('div');
  scrollWrap.className = 'grid-widget-scroll countdown-list-wrap';

  const listEl = document.createElement('ul');
  listEl.className = 'countdown-list';
  listEl.setAttribute('role', 'list');
  scrollWrap.appendChild(listEl);

  // CRUD Dialog (<dialog closedby="any">)
  const dialog = document.createElement('dialog');
  dialog.className = 'workshop-dialog countdown-dialog';
  dialog.setAttribute('closedby', 'any');
  const dlgTitleId = `${uid}-title`;
  dialog.setAttribute('aria-labelledby', dlgTitleId);

  const form = document.createElement('form');
  form.className = 'countdown-form';
  form.noValidate = true;

  const dlgHeading = document.createElement('h3');
  dlgHeading.id = dlgTitleId;
  dlgHeading.className = 'dialog-title';
  dlgHeading.textContent = '添加倒数日';

  const nameId = `${uid}-name`;
  const nameField = document.createElement('div');
  nameField.className = 'form-field';
  const nameLabel = document.createElement('label');
  nameLabel.setAttribute('for', nameId);
  nameLabel.textContent = '事件名称';
  const nameInput = document.createElement('input');
  nameInput.id = nameId;
  nameInput.type = 'text';
  nameInput.maxLength = 40;
  nameInput.required = true;
  nameInput.placeholder = '例如：小松绿生日 / 假期旅行';
  nameField.append(nameLabel, nameInput);

  const dateId = `${uid}-date`;
  const dateField = document.createElement('div');
  dateField.className = 'form-field';
  const dateLabel = document.createElement('label');
  dateLabel.setAttribute('for', dateId);
  dateLabel.textContent = '目标日期';
  const dateInput = document.createElement('input');
  dateInput.id = dateId;
  dateInput.type = 'date';
  dateInput.required = true;
  dateField.append(dateLabel, dateInput);

  const colorField = document.createElement('div');
  colorField.className = 'form-field countdown-color-field';
  const colorLabel = document.createElement('span');
  colorLabel.className = 'countdown-color-label';
  colorLabel.textContent = '色标（可选）';
  const colorSwatches = document.createElement('div');
  colorSwatches.className = 'countdown-color-swatches';
  colorSwatches.setAttribute('role', 'radiogroup');
  colorSwatches.setAttribute('aria-label', '选择倒数日色标');

  const swatchBtns = [];
  function syncSwatchSelection() {
    let anyActive = false;
    for (const { btn, value } of swatchBtns) {
      const active = selectedColor === value;
      if (active) anyActive = true;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.tabIndex = active ? 0 : -1;
    }
    if (!anyActive && swatchBtns[0]) {
      swatchBtns[0].btn.tabIndex = 0;
    }
  }

  for (const sw of COUNTDOWN_COLOR_SWATCHES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'countdown-color-swatch';
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-label', sw.label);
    btn.title = sw.label;
    btn.style.setProperty('--swatch-color', sw.value);
    btn.addEventListener(
      'click',
      () => {
        selectedColor = sw.value;
        syncSwatchSelection();
      },
      { signal }
    );
    swatchBtns.push({ btn, value: sw.value });
    colorSwatches.appendChild(btn);
  }

  colorSwatches.addEventListener(
    'keydown',
    (e) => {
      const idx = swatchBtns.findIndex((s) => s.btn === document.activeElement);
      if (idx < 0) return;
      let nextIdx = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        nextIdx = (idx + 1) % swatchBtns.length;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        nextIdx = (idx - 1 + swatchBtns.length) % swatchBtns.length;
      } else if (e.key === 'Home') {
        nextIdx = 0;
      } else if (e.key === 'End') {
        nextIdx = swatchBtns.length - 1;
      }
      if (nextIdx >= 0) {
        e.preventDefault();
        selectedColor = swatchBtns[nextIdx].value;
        syncSwatchSelection();
        swatchBtns[nextIdx].btn.focus();
      }
    },
    { signal }
  );

  syncSwatchSelection();
  colorField.append(colorLabel, colorSwatches);

  const repeatLabel = document.createElement('label');
  repeatLabel.className = 'countdown-check-row';
  const repeatCb = document.createElement('input');
  repeatCb.type = 'checkbox';
  const repeatText = document.createElement('span');
  repeatText.textContent = '每年重复（纪念日 / 生日）';
  repeatLabel.append(repeatCb, repeatText);

  const builtinsLabel = document.createElement('label');
  builtinsLabel.className = 'countdown-check-row';
  const builtinsCb = document.createElement('input');
  builtinsCb.type = 'checkbox';
  builtinsCb.checked = currentPrefs.showBuiltins !== false;
  builtinsCb.addEventListener(
    'change',
    () => {
      currentPrefs = { ...currentPrefs, showBuiltins: builtinsCb.checked };
      ctx.setViewPrefs?.({ showBuiltins: builtinsCb.checked });
      render();
    },
    { signal }
  );
  const builtinsText = document.createElement('span');
  builtinsText.textContent = '显示内置倒数日（下一节气 / 周末）';
  builtinsLabel.append(builtinsCb, builtinsText);

  const debutLabel = document.createElement('label');
  debutLabel.className = 'countdown-check-row';
  const debutCb = document.createElement('input');
  debutCb.type = 'checkbox';
  debutCb.checked = currentPrefs.showDebutAnniversary !== false;
  debutCb.addEventListener(
    'change',
    () => {
      currentPrefs = { ...currentPrefs, showDebutAnniversary: debutCb.checked };
      ctx.setViewPrefs?.({ showDebutAnniversary: debutCb.checked });
      render();
    },
    { signal }
  );
  const debutText = document.createElement('span');
  debutText.textContent = '显示内置「小松绿首播纪念日 (08-07)」';
  debutLabel.append(debutCb, debutText);

  const errEl = document.createElement('p');
  errEl.className = 'form-error';
  errEl.setAttribute('role', 'alert');
  errEl.hidden = true;

  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn-secondary btn-nowrap';
  cancelBtn.textContent = '取消';
  cancelBtn.addEventListener('click', () => dialog.close(), { signal });

  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.className = 'btn-primary btn-nowrap';
  saveBtn.textContent = '保存';
  actions.append(cancelBtn, saveBtn);

  form.append(dlgHeading, nameField, dateField, colorField, repeatLabel, builtinsLabel, debutLabel, errEl, actions);
  dialog.appendChild(form);

  const cleanDialog = setupDialogEnhancements(dialog);
  dialog.addEventListener(
    'close',
    () => {
      dialog.returnValue = '';
      errEl.hidden = true;
    },
    { signal }
  );

  form.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && isImeComposing(e)) {
        e.preventDefault();
      }
    },
    { signal }
  );

  form.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      const title = nameInput.value.trim();
      const targetDate = dateInput.value.trim();
      if (!title) {
        errEl.textContent = '请输入事件名称';
        errEl.hidden = false;
        nameInput.focus();
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
        errEl.textContent = '请选择有效目标日期';
        errEl.hidden = false;
        dateInput.focus();
        return;
      }

      const todayKey = getShanghaiDateKey(new Date());
      const safeColor = sanitizeColor(selectedColor, '');
      const isRepeat = repeatCb.checked;
      ctx.store?.updateSlice?.('userData.countdowns', (prev) => {
        const arr = Array.isArray(prev) ? structuredClone(prev) : [];
        if (editingId) {
          const idx = arr.findIndex((c) => c.id === editingId);
          if (idx !== -1) {
            const prevItem = arr[idx];
            const keepMmdd = prevItem.kind === 'annual' && isRepeat;
            const mmdd = targetDate.slice(5, 10);
            arr[idx] = {
              ...prevItem,
              title,
              targetDate,
              date: keepMmdd ? mmdd : targetDate,
              repeatYearly: isRepeat,
              color: safeColor || undefined,
            };
            return arr;
          }
        }
        arr.push({
          id: `cd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          title,
          targetDate,
          date: targetDate,
          repeatYearly: isRepeat,
          color: safeColor || undefined,
          createdAt: todayKey,
        });
        return arr;
      });

      dialog.close();
      showToast(editingId ? '倒数日已更新' : `已添加倒数日「${title}」`);
      announceStatus(`已保存倒数日 ${title}`);
    },
    { signal }
  );

  root.append(header, hero, scrollWrap, dialog);
  containerEl.replaceChildren(root);

  function openDialog(existing) {
    editingId = existing?.id || null;
    dlgHeading.textContent = editingId ? '编辑倒数日' : '添加倒数日';
    nameInput.value = existing?.title || '';
    const candidateDate = existing?.targetDate || existing?.date || '';
    dateInput.value = /^\d{4}-\d{2}-\d{2}$/.test(candidateDate)
      ? candidateDate
      : /^\d{2}-\d{2}$/.test(candidateDate)
        ? `2024-${candidateDate}`
        : getShanghaiDateKey(new Date());
    repeatCb.checked = Boolean(existing?.repeatYearly);
    builtinsCb.checked = currentPrefs.showBuiltins !== false;
    debutCb.checked = currentPrefs.showDebutAnniversary !== false;
    selectedColor = sanitizeColor(existing?.color, COUNTDOWN_COLOR_SWATCHES[0].value);
    syncSwatchSelection();
    errEl.hidden = true;
    if (!dialog.open) dialog.showModal();
    nameInput.focus({ preventScroll: true });
  }

  function pinFeatured(item) {
    if (!item || !item.id) return;
    currentPrefs = { ...currentPrefs, featuredId: item.id };
    ctx.setViewPrefs?.({ featuredId: item.id });
    render();
    announceStatus(`已将「${item.title}」设为顶部主焦倒数`);
  }

  function removeCountdown(id) {
    const rawList = Array.isArray(ctx.store?.getState?.()?.userData?.countdowns)
      ? ctx.store.getState().userData.countdowns
      : [];
    const removedIdx = rawList.findIndex((c) => c && c.id === id);
    const removedItem = removedIdx >= 0 ? structuredClone(rawList[removedIdx]) : null;
    const wasFeatured = currentPrefs.featuredId === id;

    if (wasFeatured) {
      currentPrefs = { ...currentPrefs, featuredId: null };
      ctx.setViewPrefs?.({ featuredId: null });
    }
    ctx.store?.updateSlice?.('userData.countdowns', (prev) => {
      const arr = Array.isArray(prev) ? prev : [];
      return arr.filter((c) => c.id !== id);
    });

    if (removedItem) {
      showToast(`已删除倒数日「${removedItem.title}」`, {
        actionLabel: '撤销',
        onAction: () => {
          ctx.store?.updateSlice?.('userData.countdowns', (prev) => {
            const arr = Array.isArray(prev) ? structuredClone(prev) : [];
            if (arr.some((c) => c.id === removedItem.id)) return arr;
            const insertAt = Math.min(removedIdx, arr.length);
            arr.splice(insertAt, 0, removedItem);
            return arr;
          });
          if (wasFeatured) {
            currentPrefs = { ...currentPrefs, featuredId: removedItem.id };
            ctx.setViewPrefs?.({ featuredId: removedItem.id });
          }
          announceStatus(`已撤销删除倒数日 ${removedItem.title}`);
        },
      });
    } else {
      showToast('已删除倒数日');
    }
    announceStatus(`已删除倒数日 ${removedItem?.title || ''}`);
  }

  function formatDaysPhrase(daysLeft) {
    if (daysLeft === 0) return '就是今天';
    if (daysLeft > 0) return `${daysLeft} 天`;
    return `已过 ${Math.abs(daysLeft)} 天`;
  }

  function render() {
    const now = new Date();
    const todayKey = getShanghaiDateKey(now);
    lastRenderedDateKey = todayKey;

    const showBuiltins = currentPrefs.showBuiltins !== false;
    builtinsBtn.classList.toggle('is-active', showBuiltins);
    builtinsBtn.setAttribute('aria-pressed', String(showBuiltins));

    const rawUser = Array.isArray(currentState?.userData?.countdowns)
      ? currentState.userData.countdowns
      : [];

    const resolvedUser = rawUser
      .filter((c) => {
        if (!c || c.enabled === false) return false;
        if (c.id === 'cd-debut' && currentPrefs.showDebutAnniversary === false) return false;
        if (c.builtin && !showBuiltins) return false;
        return true;
      })
      .map((c) => resolveDynamicCountdown(c, now, todayKey))
      .filter(Boolean);

    const builtins = !showBuiltins
      ? []
      : buildBuiltinItems(now, todayKey, rawUser, currentPrefs.showDebutAnniversary !== false);

    const allItems = [...resolvedUser, ...builtins].sort((a, b) => {
      // Upcoming (daysLeft >= 0) sorted ascending first, then past events
      const aPast = a.daysLeft < 0 ? 1 : 0;
      const bPast = b.daysLeft < 0 ? 1 : 0;
      if (aPast !== bPast) return aPast - bPast;
      return Math.abs(a.daysLeft) - Math.abs(b.daysLeft);
    });

    const featuredMatch = currentPrefs.featuredId
      ? allItems.find((it) => it.id === currentPrefs.featuredId)
      : null;
    const primary = featuredMatch || allItems[0] || null;

    heroActions.replaceChildren();
    if (primary) {
      const safePrimaryColor = sanitizeColor(primary.color, '');
      if (safePrimaryColor) {
        hero.style.setProperty('--cd-accent', safePrimaryColor);
        heroDot.style.backgroundColor = safePrimaryColor;
        heroDot.hidden = false;
      } else {
        hero.style.removeProperty('--cd-accent');
        heroDot.hidden = true;
      }
      hero.classList.toggle('is-today', primary.daysLeft === 0);
      heroTitle.textContent = primary.title;
      heroDaysWrap.textContent = formatDaysPhrase(primary.daysLeft);
      heroDate.textContent = primary.resolvedDate || primary.targetDate || '';

      // Always keep custom hero countdown editable & deletable (even when allItems.length === 1 and in 4x2)
      if (!primary.builtin) {
        const editHeroBtn = document.createElement('button');
        editHeroBtn.type = 'button';
        editHeroBtn.className = 'countdown-act-btn';
        editHeroBtn.setAttribute('aria-label', `编辑 ${primary.title}`);
        editHeroBtn.textContent = '✎';
        editHeroBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openDialog(primary);
        });

        const delHeroBtn = document.createElement('button');
        delHeroBtn.type = 'button';
        delHeroBtn.className = 'countdown-act-btn';
        delHeroBtn.setAttribute('aria-label', `删除 ${primary.title}`);
        delHeroBtn.textContent = '×';
        delHeroBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          removeCountdown(primary.id);
        });

        heroActions.append(editHeroBtn, delHeroBtn);
        heroActions.hidden = false;
      } else {
        heroActions.hidden = true;
      }
    } else {
      hero.style.removeProperty('--cd-accent');
      hero.classList.remove('is-today');
      heroDot.hidden = true;
      heroActions.hidden = true;
      heroTitle.textContent = '暂无倒数目标';
      heroDaysWrap.textContent = '--';
      heroDate.textContent = '点击 ＋ 添加纪念日';
    }

    // Eliminate duplicate display of the #1 hero countdown in the list below
    const listItems = primary ? allItems.filter((it) => it.id !== primary.id) : [];

    listEl.replaceChildren();
    for (const item of listItems) {
      const li = document.createElement('li');
      li.className = 'countdown-item';
      if (item.daysLeft === 0) li.classList.add('is-today');
      if (item.builtin) li.classList.add('is-builtin');
      if (allItems.length > 1) li.classList.add('is-swappable');

      const safeItemColor = sanitizeColor(item.color, '');
      if (safeItemColor) {
        li.style.setProperty('--cd-accent', safeItemColor);
      }

      const topRow = document.createElement('div');
      topRow.className = 'countdown-item-top';

      const left = allItems.length > 1
        ? document.createElement('button')
        : document.createElement('div');
      if (allItems.length > 1) {
        left.type = 'button';
        left.className = 'countdown-item-info countdown-item-select';
        left.setAttribute('aria-label', `将「${item.title}」设为顶部重点展示`);
        left.title = '点击设为顶部重点展示';
        left.addEventListener('click', () => pinFeatured(item));
      } else {
        left.className = 'countdown-item-info';
      }

      if (safeItemColor) {
        const dot = document.createElement('span');
        dot.className = 'countdown-color-dot';
        dot.style.backgroundColor = safeItemColor;
        dot.setAttribute('aria-hidden', 'true');
        left.appendChild(dot);
      }

      const tEl = document.createElement('span');
      tEl.className = 'countdown-item-title';
      tEl.textContent = item.title;
      left.appendChild(tEl);

      if (item.badge || item.repeatYearly) {
        const badge = document.createElement('span');
        badge.className = 'countdown-item-badge countdown-badge btn-nowrap hide-when-narrow';
        badge.textContent = item.badge || '每年';
        left.appendChild(badge);
      }

      const right = document.createElement('div');
      right.className = 'countdown-item-right';

      const daysEl = document.createElement('span');
      daysEl.className = 'countdown-item-days btn-nowrap tabular-nums';
      daysEl.textContent = formatDaysPhrase(item.daysLeft);
      right.appendChild(daysEl);

      if (!item.builtin) {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'countdown-act-btn';
        editBtn.setAttribute('aria-label', `编辑 ${item.title}`);
        editBtn.textContent = '✎';
        editBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          openDialog(item);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'countdown-act-btn';
        delBtn.setAttribute('aria-label', `删除 ${item.title}`);
        delBtn.textContent = '×';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          removeCountdown(item.id);
        });

        right.append(editBtn, delBtn);
      }

      topRow.append(left, right);

      const barTrack = document.createElement('div');
      barTrack.className = 'countdown-progress-track';
      barTrack.setAttribute('aria-hidden', 'true');
      const barFill = document.createElement('div');
      barFill.className = 'countdown-progress-fill';
      barFill.style.inlineSize = `${item.progress}%`;
      barFill.style.setProperty('--progress', `${item.progress}%`);
      barTrack.appendChild(barFill);

      li.append(topRow, barTrack);
      listEl.appendChild(li);
    }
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
      render();
      scheduleMidnightRefresh();
    }, msUntilNextShanghaiMidnight(new Date()));
  }

  document.addEventListener(
    'visibilitychange',
    () => {
      if (disposed || document.visibilityState !== 'visible') return;
      const nowKey = getShanghaiDateKey(new Date());
      if (nowKey !== lastRenderedDateKey) {
        render();
        scheduleMidnightRefresh();
      }
    },
    { signal }
  );

  function update(nextState, nextPrefs) {
    if (nextState) currentState = nextState;
    if (nextPrefs) {
      currentPrefs = { ...currentPrefs, ...nextPrefs };
    }
    render();
  }

  render();
  scheduleMidnightRefresh();

  return {
    update,
    destroy() {
      disposed = true;
      if (midnightTimer !== null) {
        window.clearTimeout(midnightTimer);
        midnightTimer = null;
      }
      ac.abort();
      cleanDialog?.();
      containerEl.replaceChildren();
    },
  };
}
