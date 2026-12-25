/**
 * workshop/js/widgets/todo.js
 * Suite 3: 极简待办与今日主焦 (MIT) — 晴空浮岛 3 层液态玻璃版
 * - 层级 1：统一顶栏（标题 + X/Y 完成徽章 + 嵌入式 全部/待办/已完 筛选胶囊 + 清理已完成）+ 顶部超细完成进度线
 * - 层级 2：单行 MIT 主焦条（勾选 + 主焦文本双击编辑 + 编辑/清空微操作；跨天未完主焦柔和紧凑流转条）
 * - 层级 3：单行快添 + 交互列表（双击或点编辑按钮进入行内编辑、任意未完待办一键互换今日主焦、悬停浮现行操作）
 * - 仅当用户操作使未完项由 >=1 变为 0 时派发 xsl-todo-celebrate 事件
 */

import { store as defaultStore } from '#core/store';
import { getShanghaiDateKey } from '#core/lunar-solar';
import { isImeComposing, showToast, announceStatus } from '#core/dialog-utils';

const MAX_TODO_ITEMS = 100;
const MAX_ITEM_LENGTH = 160;
const MAX_MIT_LENGTH = 120;
const SVG_NS = 'http://www.w3.org/2000/svg';

let idCounter = 0;

function makeId(prefix = 'td') {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function createMiniSvg(pathD, cls = 'icon-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathD);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.9');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

const EDIT_ICON_PATH = 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z';

function truncateLabel(text, max = 18) {
  const s = String(text || '').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function normalizeTodos(raw) {
  const today = getShanghaiDateKey(new Date());
  const src = raw && typeof raw === 'object' ? raw : {};
  const rawMit = src.mit && typeof src.mit === 'object' ? src.mit : {};
  const mit = {
    text: typeof rawMit.text === 'string' ? rawMit.text.slice(0, MAX_MIT_LENGTH) : '',
    done: Boolean(rawMit.done),
    date: typeof rawMit.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawMit.date) ? rawMit.date : today,
  };
  const rawItems = Array.isArray(src.items) ? src.items : [];
  const items = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, MAX_ITEM_LENGTH) : '';
    if (!text) continue;
    items.push({
      id: typeof item.id === 'string' && item.id ? item.id : makeId('td'),
      text,
      done: Boolean(item.done),
    });
    if (items.length >= MAX_TODO_ITEMS) break;
  }
  return { mit, items };
}

function countRemaining(todos) {
  let remaining = 0;
  if (todos.mit && todos.mit.text.trim() && !todos.mit.done) {
    remaining += 1;
  }
  for (const item of todos.items) {
    if (!item.done) remaining += 1;
  }
  return remaining;
}

function countCompleted(todos) {
  let done = 0;
  if (todos.mit && todos.mit.text.trim() && todos.mit.done) {
    done += 1;
  }
  for (const item of todos.items) {
    if (item.done) done += 1;
  }
  return done;
}

function countTotal(todos) {
  return (todos.mit && todos.mit.text.trim() ? 1 : 0) + todos.items.length;
}

export function mount(containerEl, ctx = {}) {
  const store = ctx.store || defaultStore;
  const widgetUid = ctx.widgetId || makeId('todo-w');

  let currentViewPrefs = { ...(ctx.viewPrefs || {}) };
  let currentFilter = 'all'; // 'all' | 'active' | 'done'
  let editingMit = false;
  let mitComposing = false;
  let mitCancelOnBlur = false;
  let editingItemId = null;
  let lastState = store.getState();
  let lastAutoArchiveDate = '';
  let destroyed = false;

  // Root structure
  const root = document.createElement('section');
  root.className = 'widget-todo w-todo';
  root.setAttribute('aria-label', '今日主焦与待办清单');

  // ── Layer 1: Unified Header + Ultra-thin Progress Hairline ────────────
  const headerWrap = document.createElement('div');
  headerWrap.className = 'todo-header-wrap';

  const header = document.createElement('header');
  header.className = 'widget-header todo-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'widget-title-group todo-title-group';

  const titleEl = document.createElement('h2');
  titleEl.className = 'widget-title';
  titleEl.textContent = '今日待办';

  const countBadge = document.createElement('span');
  countBadge.className = 'todo-count-badge tabular-nums';
  countBadge.setAttribute('aria-live', 'off');

  titleWrap.append(titleEl, countBadge);

  const headerActions = document.createElement('div');
  headerActions.className = 'todo-header-actions';

  // Segmented filter pills directly in unified header
  const filterBar = document.createElement('div');
  filterBar.className = 'todo-filter-bar hide-when-compact';
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', '待办筛选');

  const filterMeta = [
    { id: 'all', label: '全部' },
    { id: 'active', label: '待办' },
    { id: 'done', label: '已完' },
  ];
  const filterButtons = new Map();
  for (const f of filterMeta) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'todo-filter-btn btn-nowrap';
    btn.dataset.filter = f.id;
    btn.textContent = f.label;
    btn.setAttribute('aria-pressed', f.id === currentFilter ? 'true' : 'false');
    btn.addEventListener('click', () => {
      if (currentFilter === f.id) return;
      currentFilter = f.id;
      editingItemId = null;
      for (const [fid, fbtn] of filterButtons) {
        const active = fid === currentFilter;
        fbtn.classList.toggle('is-active', active);
        fbtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      renderListOnly(normalizeTodos(lastState?.userData?.todos));
    });
    filterButtons.set(f.id, btn);
    filterBar.append(btn);
  }
  filterButtons.get('all').classList.add('is-active');

  const clearDoneBtn = document.createElement('button');
  clearDoneBtn.type = 'button';
  clearDoneBtn.className = 'widget-icon-btn todo-clear-done-btn btn-nowrap hide-when-narrow';
  clearDoneBtn.textContent = '清理';
  clearDoneBtn.title = '清理已完成待办';
  clearDoneBtn.setAttribute('aria-label', '清理已完成待办');
  clearDoneBtn.hidden = true;

  const mitOnlyBtn = document.createElement('button');
  mitOnlyBtn.type = 'button';
  mitOnlyBtn.className = 'widget-icon-btn todo-mit-only-btn btn-nowrap';
  mitOnlyBtn.textContent = '仅主焦';
  mitOnlyBtn.title = '切换仅显示今日主焦模式';
  mitOnlyBtn.setAttribute('aria-pressed', currentViewPrefs.compactMitOnly ? 'true' : 'false');
  mitOnlyBtn.addEventListener('click', () => {
    const nextCompact = !Boolean(currentViewPrefs.compactMitOnly);
    currentViewPrefs = { ...currentViewPrefs, compactMitOnly: nextCompact };
    ctx.setViewPrefs?.({ compactMitOnly: nextCompact });
    editingItemId = null;
    renderAll(lastState);
    announceStatus(nextCompact ? '已切换为仅显示今日主焦' : '已展开完整待办清单');
  });

  headerActions.append(filterBar, clearDoneBtn, mitOnlyBtn);
  header.append(titleWrap, headerActions);

  // Ultra-thin completion progress hairline
  const progressTrack = document.createElement('div');
  progressTrack.className = 'todo-progress-track';
  progressTrack.setAttribute('role', 'progressbar');
  progressTrack.setAttribute('aria-label', '今日待办完成进度');
  progressTrack.setAttribute('aria-valuemin', '0');
  progressTrack.setAttribute('aria-valuemax', '100');
  progressTrack.setAttribute('aria-valuenow', '0');

  const progressFill = document.createElement('div');
  progressFill.className = 'todo-progress-fill';
  progressFill.style.setProperty('--progress', '0%');
  progressFill.style.setProperty('--progress-ratio', '0');
  progressTrack.append(progressFill);

  headerWrap.append(header, progressTrack);

  // ── Layer 2: Single-Line MIT Focus Strip (+ Compact Cross-Day Rollover) ──
  const mitStrip = document.createElement('div');
  mitStrip.className = 'todo-mit-strip';

  const mitBadge = document.createElement('span');
  mitBadge.className = 'todo-mit-badge btn-nowrap';
  mitBadge.textContent = '主焦';
  mitBadge.setAttribute('aria-hidden', 'true');

  // Display state (single line)
  const mitDisplayRow = document.createElement('div');
  mitDisplayRow.className = 'todo-mit-display';

  const mitCheckId = `${widgetUid}-mit-check`;
  const mitTextId = `${widgetUid}-mit-text`;
  const mitCheckbox = document.createElement('input');
  mitCheckbox.type = 'checkbox';
  mitCheckbox.id = mitCheckId;
  mitCheckbox.className = 'todo-checkbox todo-mit-checkbox';
  mitCheckbox.setAttribute('aria-labelledby', mitTextId);

  const mitTextEl = document.createElement('span');
  mitTextEl.id = mitTextId;
  mitTextEl.className = 'todo-mit-text';
  mitTextEl.title = '双击编辑今日主焦';

  const mitActions = document.createElement('div');
  mitActions.className = 'todo-mit-actions';

  const mitEditBtn = document.createElement('button');
  mitEditBtn.type = 'button';
  mitEditBtn.className = 'todo-mit-action-btn todo-mit-edit-btn';
  mitEditBtn.title = '编辑今日主焦';
  mitEditBtn.setAttribute('aria-label', '编辑今日主焦');
  mitEditBtn.append(createMiniSvg(EDIT_ICON_PATH, 'icon-svg todo-mini-svg'));

  const mitClearBtn = document.createElement('button');
  mitClearBtn.type = 'button';
  mitClearBtn.className = 'todo-mit-action-btn todo-mit-clear-btn';
  mitClearBtn.textContent = '×';
  mitClearBtn.title = '清空今日主焦';
  mitClearBtn.setAttribute('aria-label', '清空今日主焦');

  mitActions.append(mitEditBtn, mitClearBtn);
  mitDisplayRow.append(mitCheckbox, mitTextEl, mitActions);

  // Input state (single line, subtle when empty or editing)
  const mitInputRow = document.createElement('div');
  mitInputRow.className = 'todo-mit-input-row';

  const mitInputId = `${widgetUid}-mit-input`;
  const mitInputLabel = document.createElement('label');
  mitInputLabel.htmlFor = mitInputId;
  mitInputLabel.className = 'visually-hidden';
  mitInputLabel.textContent = '设定今日最重要的一件事';

  const mitInput = document.createElement('input');
  mitInput.type = 'text';
  mitInput.id = mitInputId;
  mitInput.className = 'todo-mit-input';
  mitInput.maxLength = MAX_MIT_LENGTH;
  mitInput.placeholder = '设定今日最重要的一件事…';
  mitInput.autocomplete = 'off';

  const mitSaveBtn = document.createElement('button');
  mitSaveBtn.type = 'button';
  mitSaveBtn.className = 'todo-mit-save-btn btn-nowrap';
  mitSaveBtn.textContent = '确定';
  mitSaveBtn.setAttribute('aria-label', '保存今日主焦');

  mitInputRow.append(mitInputLabel, mitInput, mitSaveBtn);

  // Sleek compact cross-day MIT carryover prompt
  const rolloverBanner = document.createElement('div');
  rolloverBanner.className = 'todo-rollover-banner';
  rolloverBanner.hidden = true;

  const rolloverTitle = document.createElement('span');
  rolloverTitle.className = 'todo-rollover-text';

  const rolloverActions = document.createElement('div');
  rolloverActions.className = 'todo-rollover-actions';

  const btnKeepToday = document.createElement('button');
  btnKeepToday.type = 'button';
  btnKeepToday.className = 'todo-rollover-btn is-primary btn-nowrap';
  btnKeepToday.textContent = '沿用';
  btnKeepToday.title = '继续设为今日主焦';
  btnKeepToday.setAttribute('aria-label', '继续设为今日主焦');

  const btnDemote = document.createElement('button');
  btnDemote.type = 'button';
  btnDemote.className = 'todo-rollover-btn btn-nowrap';
  btnDemote.textContent = '转待办';
  btnDemote.title = '转入普通待办';
  btnDemote.setAttribute('aria-label', '转入普通待办');

  const btnClearMit = document.createElement('button');
  btnClearMit.type = 'button';
  btnClearMit.className = 'todo-rollover-btn is-ghost btn-nowrap';
  btnClearMit.textContent = '清空';
  btnClearMit.title = '清空昨日主焦';
  btnClearMit.setAttribute('aria-label', '清空昨日主焦');

  rolloverActions.append(btnKeepToday, btnDemote, btnClearMit);
  rolloverBanner.append(rolloverTitle, rolloverActions);

  mitStrip.append(mitBadge, mitDisplayRow, mitInputRow, rolloverBanner);

  // Compact summary footer (for 4x4 compact MIT mode)
  const compactSummary = document.createElement('div');
  compactSummary.className = 'todo-compact-summary';
  const compactSummaryText = document.createElement('span');
  compactSummaryText.className = 'todo-compact-summary-text';
  compactSummary.append(compactSummaryText);

  // ── Layer 3: Quick Add + Interactive List ─────────────────────────────
  const listSection = document.createElement('div');
  listSection.className = 'todo-full-section';

  const addForm = document.createElement('form');
  addForm.className = 'todo-add-form';

  const addInputId = `${widgetUid}-add-input`;
  const addLabel = document.createElement('label');
  addLabel.htmlFor = addInputId;
  addLabel.className = 'visually-hidden';
  addLabel.textContent = '新增待办事项';

  const addInput = document.createElement('input');
  addInput.type = 'text';
  addInput.id = addInputId;
  addInput.className = 'todo-add-input';
  addInput.maxLength = MAX_ITEM_LENGTH;
  addInput.placeholder = '添加待办，回车保存…';
  addInput.autocomplete = 'off';

  const addBtn = document.createElement('button');
  addBtn.type = 'submit';
  addBtn.className = 'todo-add-btn btn-nowrap';
  addBtn.textContent = '添加';
  addBtn.setAttribute('aria-label', '添加待办');

  addForm.append(addLabel, addInput, addBtn);

  // Scrollable list (role="list" required for Safari VoiceOver on styled ul)
  const listEl = document.createElement('ul');
  listEl.className = 'todo-list grid-widget-scroll';
  listEl.setAttribute('role', 'list');

  const emptyEl = document.createElement('p');
  emptyEl.className = 'todo-empty';
  emptyEl.textContent = '今天还没有普通待办，轻装上阵 🌿';
  emptyEl.hidden = true;

  listSection.append(addForm, listEl, emptyEl);

  root.append(headerWrap, mitStrip, compactSummary, listSection);
  containerEl.replaceChildren(root);

  // Mutate todos via store and optionally fire celebration ONLY when user moves remaining from >=1 to 0
  function mutateTodos(mutator, { checkCelebrate = false, announce = '' } = {}) {
    const current = normalizeTodos(store.getState()?.userData?.todos);
    const beforeRemaining = countRemaining(current);
    let nextResult = current;

    store.updateSlice('userData.todos', (prev) => {
      const normalized = normalizeTodos(prev);
      nextResult = mutator(normalized);
      return nextResult;
    });

    if (checkCelebrate) {
      const afterRemaining = countRemaining(nextResult);
      if (beforeRemaining >= 1 && afterRemaining === 0) {
        const totalCompleted = countCompleted(nextResult);
        window.dispatchEvent(
          new CustomEvent('xsl-todo-celebrate', {
            detail: { totalCompleted, source: 'todo', timestamp: Date.now() },
          })
        );
        showToast('今日待办全部清空啦！辛苦了 🌿');
        announceStatus('今日待办已全部完成');
        return;
      }
    }

    if (announce) {
      announceStatus(announce);
    }
  }

  function checkCrossDayRollover(todos) {
    const today = getShanghaiDateKey(new Date());
    if (!todos.mit || todos.mit.date === today) {
      return false;
    }

    // Yesterday's MIT was already done, or empty -> auto-archive cleanly to today
    if (todos.mit.done || !todos.mit.text.trim()) {
      if (lastAutoArchiveDate !== today) {
        lastAutoArchiveDate = today;
        store.updateSlice('userData.todos', (prev) => {
          const cur = normalizeTodos(prev);
          if (cur.mit.date !== today && (cur.mit.done || !cur.mit.text.trim())) {
            return {
              ...cur,
              mit: { text: '', done: false, date: today },
            };
          }
          return cur;
        });
      }
      return false;
    }

    // Yesterday's MIT was NOT done and has text -> show gentle rollover prompt
    return true;
  }

  function enterMitEdit() {
    const cur = normalizeTodos(lastState?.userData?.todos);
    editingMit = true;
    mitCancelOnBlur = false;
    mitInput.value = cur.mit.text;
    renderAll(lastState);
    mitInput.focus();
    mitInput.select();
  }

  function saveMitFromInput({ fromBlur = false } = {}) {
    const text = mitInput.value.trim().slice(0, MAX_MIT_LENGTH);
    const cur = normalizeTodos(store.getState()?.userData?.todos);
    const prevText = cur.mit.text.trim();
    const wasEditing = editingMit;
    editingMit = false;

    // On blur from an empty resting MIT input with no text, do nothing
    if (fromBlur && !wasEditing && !text && !prevText) {
      renderAll(lastState);
      return;
    }
    // No change while editing
    if (text === prevText && cur.mit.date === getShanghaiDateKey(new Date())) {
      renderAll(lastState);
      return;
    }

    const today = getShanghaiDateKey(new Date());
    mutateTodos(
      (stateTodos) => ({
        ...stateTodos,
        mit: {
          text,
          done: text ? (stateTodos.mit.text === text ? stateTodos.mit.done : false) : false,
          date: today,
        },
      }),
      { checkCelebrate: false, announce: text ? `已设定今日主焦：${text}` : '已清空今日主焦' }
    );
  }

  // MIT interactions
  mitCheckbox.addEventListener('change', () => {
    const checked = mitCheckbox.checked;
    const today = getShanghaiDateKey(new Date());
    mutateTodos(
      (cur) => ({
        ...cur,
        mit: {
          ...cur.mit,
          done: checked,
          date: cur.mit.date || today,
        },
      }),
      {
        checkCelebrate: checked,
        announce: checked ? '今日主焦已完成' : '今日主焦已恢复为未完成',
      }
    );
  });

  mitTextEl.addEventListener('dblclick', (e) => {
    e.preventDefault();
    enterMitEdit();
  });

  mitEditBtn.addEventListener('click', enterMitEdit);

  mitClearBtn.addEventListener('click', () => {
    const today = getShanghaiDateKey(new Date());
    editingMit = false;
    mutateTodos(
      (cur) => ({
        ...cur,
        mit: { text: '', done: false, date: today },
      }),
      { checkCelebrate: false, announce: '已清空今日主焦' }
    );
  });

  // Prevent blur from double-firing before click on save button
  mitSaveBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
  });
  mitSaveBtn.addEventListener('click', () => saveMitFromInput({ fromBlur: false }));

  mitInput.addEventListener('compositionstart', () => {
    mitComposing = true;
  });
  mitInput.addEventListener('compositionend', () => {
    mitComposing = false;
  });

  mitInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (isImeComposing(e) || mitComposing) return;
      e.preventDefault();
      mitCancelOnBlur = true;
      saveMitFromInput({ fromBlur: false });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      mitCancelOnBlur = true;
      editingMit = false;
      const cur = normalizeTodos(lastState?.userData?.todos);
      mitInput.value = cur.mit.text;
      mitInput.blur();
      renderAll(lastState);
    }
  });

  mitInput.addEventListener('blur', () => {
    if (mitCancelOnBlur) {
      mitCancelOnBlur = false;
      return;
    }
    if (!mitComposing) {
      saveMitFromInput({ fromBlur: true });
    }
  });

  // Rollover banner actions
  btnKeepToday.addEventListener('click', () => {
    const today = getShanghaiDateKey(new Date());
    mutateTodos(
      (cur) => ({
        ...cur,
        mit: { text: cur.mit.text, done: false, date: today },
      }),
      { announce: '已沿用昨日主焦为今日主焦' }
    );
    showToast('已继续设为今日主焦 ✨');
  });

  btnDemote.addEventListener('click', () => {
    const today = getShanghaiDateKey(new Date());
    const current = normalizeTodos(store.getState()?.userData?.todos);
    if (current.items.length >= MAX_TODO_ITEMS) {
      showToast(`普通待办已达 ${MAX_TODO_ITEMS} 条上限，请先清理已完成项`);
      return;
    }
    mutateTodos(
      (cur) => {
        const text = cur.mit.text.trim();
        const nextItems = text
          ? [{ id: makeId('td'), text, done: false }, ...cur.items].slice(0, MAX_TODO_ITEMS)
          : cur.items;
        return {
          mit: { text: '', done: false, date: today },
          items: nextItems,
        };
      },
      { announce: '昨日主焦已转入普通待办' }
    );
    showToast('已转入普通待办列表');
  });

  btnClearMit.addEventListener('click', () => {
    const today = getShanghaiDateKey(new Date());
    mutateTodos(
      (cur) => ({
        ...cur,
        mit: { text: '', done: false, date: today },
      }),
      { announce: '已清空昨日主焦' }
    );
  });

  // Regular todo add
  function submitNewItem() {
    const text = addInput.value.trim().slice(0, MAX_ITEM_LENGTH);
    if (!text) return;
    const current = normalizeTodos(store.getState()?.userData?.todos);
    if (current.items.length >= MAX_TODO_ITEMS) {
      showToast(`待办列表已达上限（${MAX_TODO_ITEMS} 条），请先清理部分事项`);
      return;
    }
    addInput.value = '';
    mutateTodos(
      (cur) => ({
        ...cur,
        items: [{ id: makeId('td'), text, done: false }, ...cur.items].slice(0, MAX_TODO_ITEMS),
      }),
      { checkCelebrate: false, announce: `已添加待办：${text}` }
    );
  }

  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    submitNewItem();
  });

  addInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (isImeComposing(e)) return;
      e.preventDefault();
      submitNewItem();
    } else if (e.key === 'Escape') {
      addInput.blur();
    }
  });

  clearDoneBtn.addEventListener('click', () => {
    const snapshot = normalizeTodos(store.getState()?.userData?.todos);
    const removedCompleted = snapshot.items
      .map((item, idx) => ({ item: { ...item }, idx }))
      .filter((entry) => entry.item.done);
    if (removedCompleted.length === 0) return;

    editingItemId = null;
    mutateTodos(
      (cur) => ({
        ...cur,
        items: cur.items.filter((i) => !i.done),
      }),
      { checkCelebrate: false, announce: `已清理 ${removedCompleted.length} 条已完成待办` }
    );
    showToast(`已清理 ${removedCompleted.length} 条已完成待办`, {
      actionLabel: '撤销',
      onAction: () => {
        mutateTodos(
          (cur) => {
            const existingIds = new Set(cur.items.map((x) => x.id));
            const next = [...cur.items];
            for (const entry of removedCompleted) {
              if (existingIds.has(entry.item.id)) continue;
              const insertAt = Math.min(entry.idx, next.length);
              next.splice(insertAt, 0, entry.item);
            }
            return { ...cur, items: next.slice(0, MAX_TODO_ITEMS) };
          },
          { checkCelebrate: false, announce: `已恢复 ${removedCompleted.length} 条已完成待办` }
        );
      },
    });
  });

  function startInlineEdit(itemId) {
    editingItemId = itemId;
    renderListOnly(normalizeTodos(lastState?.userData?.todos));
    const input = listEl.querySelector('.todo-inline-edit');
    if (input) {
      input.focus();
      input.select();
    }
  }

  function promoteItemToMit(item) {
    const today = getShanghaiDateKey(new Date());
    let swappedOldMit = false;
    editingItemId = null;
    mutateTodos(
      (cur) => {
        const oldMitText = cur.mit.text.trim();
        const oldMitDone = Boolean(cur.mit.done);
        swappedOldMit = Boolean(oldMitText);
        const remainingItems = cur.items.filter((x) => x.id !== item.id);
        const nextItems = oldMitText
          ? [{ id: makeId('td'), text: oldMitText, done: oldMitDone }, ...remainingItems].slice(0, MAX_TODO_ITEMS)
          : remainingItems;
        return {
          mit: { text: item.text.slice(0, MAX_MIT_LENGTH), done: false, date: today },
          items: nextItems,
        };
      },
      { announce: `已将「${item.text}」设为今日主焦` }
    );
    const label = truncateLabel(item.text, 16);
    showToast(
      swappedOldMit
        ? `已将「${label}」设为今日主焦，原主焦已转入待办 ✨`
        : `已将「${label}」设为今日主焦 ✨`
    );
  }

  function renderListOnly(todos) {
    const filtered = todos.items.filter((item) => {
      if (currentFilter === 'active') return !item.done;
      if (currentFilter === 'done') return item.done;
      return true;
    });

    // Clear stale editingItemId if item is no longer present in filtered view
    if (editingItemId && !filtered.some((i) => i.id === editingItemId)) {
      editingItemId = null;
    }

    const frag = document.createDocumentFragment();
    for (const item of filtered) {
      const isEditing = editingItemId === item.id;
      const li = document.createElement('li');
      li.className = `todo-item${item.done ? ' is-done' : ''}${isEditing ? ' is-editing' : ''}`;
      li.dataset.todoId = item.id;

      const cbId = `${widgetUid}-item-${item.id}`;
      const textId = `${widgetUid}-text-${item.id}`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.id = cbId;
      cb.className = 'todo-checkbox';
      cb.checked = item.done;
      if (isEditing) {
        cb.setAttribute('aria-label', `完成待办：${item.text}`);
      } else {
        cb.setAttribute('aria-labelledby', textId);
      }
      cb.addEventListener('change', () => {
        const nextDone = cb.checked;
        mutateTodos(
          (cur) => ({
            ...cur,
            items: cur.items.map((x) => (x.id === item.id ? { ...x, done: nextDone } : x)),
          }),
          {
            checkCelebrate: nextDone,
            announce: nextDone ? `已完成：${item.text}` : `已恢复未完成：${item.text}`,
          }
        );
      });

      if (isEditing) {
        const editInput = document.createElement('input');
        editInput.type = 'text';
        editInput.className = 'todo-inline-edit';
        editInput.value = item.text;
        editInput.maxLength = MAX_ITEM_LENGTH;
        editInput.autocomplete = 'off';
        editInput.setAttribute('aria-label', '编辑待办事项');

        let composing = false;
        let finished = false;

        const commitEdit = () => {
          if (finished) return;
          finished = true;
          const nextText = editInput.value.trim().slice(0, MAX_ITEM_LENGTH);
          editingItemId = null;
          if (!nextText || nextText === item.text) {
            renderListOnly(normalizeTodos(lastState?.userData?.todos));
            return;
          }
          mutateTodos(
            (cur) => ({
              ...cur,
              items: cur.items.map((x) => (x.id === item.id ? { ...x, text: nextText } : x)),
            }),
            { checkCelebrate: false, announce: `已更新待办：${nextText}` }
          );
        };

        const cancelEdit = () => {
          if (finished) return;
          finished = true;
          editingItemId = null;
          renderListOnly(normalizeTodos(lastState?.userData?.todos));
        };

        editInput.addEventListener('compositionstart', () => {
          composing = true;
        });
        editInput.addEventListener('compositionend', () => {
          composing = false;
        });
        editInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            if (isImeComposing(e) || composing) return;
            e.preventDefault();
            commitEdit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancelEdit();
          }
        });
        editInput.addEventListener('blur', () => {
          if (!composing) {
            commitEdit();
          }
        });

        li.append(cb, editInput);
      } else {
        const textSpan = document.createElement('span');
        textSpan.id = textId;
        textSpan.className = 'todo-item-text';
        textSpan.textContent = item.text;
        textSpan.title = '双击行内编辑';
        textSpan.addEventListener('dblclick', (e) => {
          e.preventDefault();
          startInlineEdit(item.id);
        });

        const actionsWrap = document.createElement('div');
        actionsWrap.className = 'todo-item-actions';

        // Swap / Promote to MIT anytime for every uncompleted todo
        if (!item.done) {
          const promoteBtn = document.createElement('button');
          promoteBtn.type = 'button';
          promoteBtn.className = 'todo-item-btn todo-promote-btn btn-nowrap';
          promoteBtn.textContent = '主焦';
          promoteBtn.title = todos.mit.text.trim() ? '与当前今日主焦互换' : '设为今日主焦';
          promoteBtn.setAttribute('aria-label', `将「${item.text}」设为今日主焦`);
          promoteBtn.addEventListener('click', () => promoteItemToMit(item));
          actionsWrap.append(promoteBtn);
        }

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'todo-item-btn todo-edit-btn';
        editBtn.title = '编辑待办';
        editBtn.setAttribute('aria-label', `编辑待办：${item.text}`);
        editBtn.append(createMiniSvg(EDIT_ICON_PATH, 'icon-svg todo-mini-svg'));
        editBtn.addEventListener('click', () => startInlineEdit(item.id));

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'todo-item-btn todo-delete-btn';
        delBtn.textContent = '×';
        delBtn.title = '删除待办';
        delBtn.setAttribute('aria-label', `删除待办：${item.text}`);
        delBtn.addEventListener('click', () => {
          const snapshotTodos = normalizeTodos(store.getState()?.userData?.todos);
          const removedIndex = snapshotTodos.items.findIndex((x) => x.id === item.id);
          const removedItem = { ...item };
          // Deleting the last active item MUST NOT fire celebration
          mutateTodos(
            (cur) => ({
              ...cur,
              items: cur.items.filter((x) => x.id !== item.id),
            }),
            {
              checkCelebrate: false,
              announce: `已删除待办：${item.text}`,
            }
          );
          showToast(`已删除「${truncateLabel(removedItem.text, 16)}」`, {
            actionLabel: '撤销',
            onAction: () => {
              mutateTodos(
                (cur) => {
                  if (cur.items.some((x) => x.id === removedItem.id)) return cur;
                  const next = [...cur.items];
                  const insertAt = removedIndex >= 0 ? Math.min(removedIndex, next.length) : 0;
                  next.splice(insertAt, 0, removedItem);
                  return { ...cur, items: next.slice(0, MAX_TODO_ITEMS) };
                },
                { checkCelebrate: false, announce: `已撤销删除：${removedItem.text}` }
              );
            },
          });
        });

        actionsWrap.append(editBtn, delBtn);
        li.append(cb, textSpan, actionsWrap);
      }

      frag.append(li);
    }

    listEl.replaceChildren(frag);
    emptyEl.hidden = filtered.length > 0;
    if (filtered.length === 0) {
      if (currentFilter === 'done') {
        emptyEl.textContent = '还没有已完成的待办';
      } else if (currentFilter === 'active') {
        emptyEl.textContent = '普通待办已全部搞定 ✨';
      } else {
        emptyEl.textContent = '今天还没有普通待办，轻装上阵 🌿';
      }
    }
  }

  function renderAll(state, { preserveActiveInlineEdit = false } = {}) {
    if (destroyed) return;
    lastState = state || store.getState();
    const todos = normalizeTodos(lastState?.userData?.todos);
    const needsRollover = checkCrossDayRollover(todos);
    const compactOnly = Boolean(currentViewPrefs.compactMitOnly);

    root.dataset.compactMit = compactOnly ? 'true' : 'false';

    const completed = countCompleted(todos);
    const total = countTotal(todos);
    const doneRegularCount = todos.items.filter((i) => i.done).length;
    const activeRegularCount = todos.items.length - doneRegularCount;
    const progressRatio = total > 0 ? completed / total : 0;
    const progressPct = Math.round(progressRatio * 100);
    const allDone = total > 0 && completed === total;

    countBadge.textContent = `${completed}/${total}`;
    countBadge.setAttribute('aria-label', `已完成 ${completed} 项，共 ${total} 项`);
    countBadge.classList.toggle('is-all-done', allDone);

    progressTrack.setAttribute('aria-valuenow', String(progressPct));
    progressTrack.style.setProperty('--progress', `${progressPct}%`);
    progressFill.style.setProperty('--progress', `${progressPct}%`);
    progressFill.style.setProperty('--progress-ratio', progressRatio.toFixed(4));
    progressFill.classList.toggle('is-complete', allDone);

    filterBar.hidden = compactOnly;
    clearDoneBtn.hidden = compactOnly || doneRegularCount === 0;
    mitOnlyBtn.classList.toggle('is-active', compactOnly);
    mitOnlyBtn.setAttribute('aria-pressed', compactOnly ? 'true' : 'false');
    mitOnlyBtn.title = compactOnly ? '展开完整待办清单' : '切换仅显示今日主焦模式';

    // MIT & rollover single-strip state
    const hasMit = Boolean(todos.mit.text.trim());
    const showInput = !needsRollover && (editingMit || !hasMit);

    mitStrip.classList.toggle('is-done', hasMit && todos.mit.done && !needsRollover);
    mitStrip.classList.toggle('is-empty', !hasMit && !needsRollover);
    mitStrip.classList.toggle('is-editing', editingMit);
    mitStrip.classList.toggle('is-rollover', needsRollover);

    rolloverBanner.hidden = !needsRollover;
    if (needsRollover) {
      rolloverTitle.textContent = `昨日未完：「${todos.mit.text}」`;
      rolloverTitle.title = `昨日主焦（${todos.mit.date}）：${todos.mit.text}`;
    }

    mitDisplayRow.hidden = needsRollover || showInput || !hasMit;
    mitInputRow.hidden = !showInput;

    if (hasMit && !showInput && !needsRollover) {
      mitCheckbox.checked = todos.mit.done;
      mitTextEl.textContent = todos.mit.text;
    } else if (showInput && document.activeElement !== mitInput && !editingMit) {
      mitInput.value = '';
    }

    // Compact summary & full list visibility
    compactSummary.hidden = !compactOnly;
    listSection.hidden = compactOnly;
    if (compactOnly) {
      compactSummaryText.textContent =
        activeRegularCount > 0
          ? `另含 ${activeRegularCount} 条普通待办 · 点击「仅主焦」可展开清单`
          : todos.items.length > 0
            ? '普通待办已全部完成 ✨'
            : '今日轻装，聚焦一件事 🍃';
    } else {
      const activeInline =
        preserveActiveInlineEdit &&
        editingItemId &&
        document.activeElement &&
        document.activeElement.classList &&
        document.activeElement.classList.contains('todo-inline-edit') &&
        listEl.contains(document.activeElement);
      if (!activeInline) {
        renderListOnly(todos);
      }
    }
  }

  // Periodic midnight rollover check (60s) & visibility wake check
  function onVisibilityChange() {
    if (document.visibilityState === 'visible') {
      renderAll(store.getState(), { preserveActiveInlineEdit: true });
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  const midnightTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      renderAll(store.getState(), { preserveActiveInlineEdit: true });
    }
  }, 60_000);

  renderAll(lastState);

  return {
    update(state, viewPrefs) {
      if (viewPrefs && typeof viewPrefs === 'object') {
        currentViewPrefs = { ...currentViewPrefs, ...viewPrefs };
      }
      renderAll(state, { preserveActiveInlineEdit: true });
    },
    destroy() {
      destroyed = true;
      window.clearInterval(midnightTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      containerEl.replaceChildren();
    },
  };
}
