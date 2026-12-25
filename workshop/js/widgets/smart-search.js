/**
 * 套系一：聚合智搜 (smart-search)
 * - 引擎切换 Popover + Alt+←/→ 快捷键（严禁劫持空框裸 Tab）
 * - 行内 !bangs (!s, !b, !bi, !bd, !g, !gh, !zh, !btn, !meme) 化为可清除范围胶囊
 * - !s 实时曲库模糊联想（当前页黑胶即播 / 跳 https://viridis.love/?q=）
 * - 智能标签页策略 (openMode: 'smart' | 'always-new-tab')：播歌/白噪音/番茄钟时自动 _blank
 * - 12 条搜索历史去重管理、单条删除、一键清空与 showHistory/autoFocus 开关
 */

import { audioHub } from '#core/audio-hub';
import {
  announceStatus,
  closePopoverAnimated,
  isImeComposing,
  setupPopoverPositioning,
  showToast,
} from '#core/dialog-utils';
import { sanitizeHttpUrl } from '#core/url-safety';
import { getPinyinInitials } from '#ui/command-palette';
import { evaluateExpression, formatCalcResult } from '#widgets/calculator';

const SVG_NS = 'http://www.w3.org/2000/svg';
const HISTORY_LIMIT = 12;
const HISTORY_ITEM_MAX_LEN = 80;
const songPinyinCache = new WeakMap();

async function copyTextQuietly(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  return false;
}

export const SEARCH_ENGINES = Object.freeze([
  {
    id: 'bing',
    name: '必应',
    iconSymbol: 'brand-bing',
    placeholder: '搜索网页，或输入 !s 搜歌…',
    buildUrl: (q) => `https://cn.bing.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    id: 'baidu',
    name: '百度',
    iconSymbol: 'brand-baidu',
    placeholder: '百度搜索，或输入 !s 搜歌…',
    buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`,
  },
  {
    id: 'bilibili',
    name: 'B 站',
    iconSymbol: 'brand-bilibili',
    placeholder: '搜索 B 站视频与直播…',
    buildUrl: (q) => `https://search.bilibili.com/all?keyword=${encodeURIComponent(q)}`,
  },
  {
    id: 'google',
    name: 'Google',
    iconSymbol: 'brand-ai',
    placeholder: '在 Google 搜索…',
    buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    id: 'github',
    name: 'GitHub',
    iconSymbol: 'brand-github',
    placeholder: '搜索 GitHub 仓库与代码…',
    buildUrl: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  },
  {
    id: 'zhihu',
    name: '知乎',
    iconSymbol: 'brand-zhihu',
    placeholder: '搜索知乎问答与专栏…',
    buildUrl: (q) => `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(q)}`,
  },
]);

export const SEARCH_BANGS = Object.freeze({
  '!s': {
    code: '!s',
    label: '小松绿歌单',
    shortLabel: '搜歌',
    isSongSearch: true,
    buildUrl: (q) => `https://viridis.love/?q=${encodeURIComponent(q)}`,
  },
  '!b': {
    code: '!b',
    label: '哔哩哔哩',
    shortLabel: 'B站',
    buildUrl: (q) => `https://search.bilibili.com/all?keyword=${encodeURIComponent(q)}`,
  },
  '!bi': {
    code: '!bi',
    label: '必应',
    shortLabel: '必应',
    buildUrl: (q) => `https://cn.bing.com/search?q=${encodeURIComponent(q)}`,
  },
  '!bd': {
    code: '!bd',
    label: '百度',
    shortLabel: '百度',
    buildUrl: (q) => `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`,
  },
  '!g': {
    code: '!g',
    label: 'Google',
    shortLabel: 'Google',
    buildUrl: (q) => `https://www.google.com/search?q=${encodeURIComponent(q)}`,
  },
  '!gh': {
    code: '!gh',
    label: 'GitHub',
    shortLabel: 'GitHub',
    buildUrl: (q) => `https://github.com/search?q=${encodeURIComponent(q)}`,
  },
  '!zh': {
    code: '!zh',
    label: '知乎',
    shortLabel: '知乎',
    buildUrl: (q) => `https://www.zhihu.com/search?type=content&q=${encodeURIComponent(q)}`,
  },
  '!btn': {
    code: '!btn',
    label: '按钮墙',
    shortLabel: '按钮墙',
    buildUrl: (q) =>
      q ? `https://viridis.love/buttons/?q=${encodeURIComponent(q)}` : 'https://viridis.love/buttons/',
  },
  '!meme': {
    code: '!meme',
    label: '烂梗库',
    shortLabel: '烂梗库',
    buildUrl: (q) =>
      q ? `https://viridis.love/memes/?q=${encodeURIComponent(q)}` : 'https://viridis.love/memes/',
  },
});

const ALL_BANG_LIST = Object.freeze(Object.values(SEARCH_BANGS));
const QUICK_BANG_HINTS = ['!s', '!b', '!gh', '!btn', '!meme'];

function createSvgIcon(symbolId, className = 'icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

function getEngineById(id) {
  return SEARCH_ENGINES.find((e) => e.id === id) || SEARCH_ENGINES[0];
}

function isMediaOrFocusActive() {
  try {
    const audioState = audioHub.getState?.();
    if (audioState && (audioState.isPlaying || audioState.playing)) return true;
  } catch {
    // ignore
  }
  if (window.__xslAmbientPlaying === true) return true;
  if (window.__xslPomodoroRunning === true) return true;
  return false;
}

function openDestinationUrl(rawUrl, { openMode = 'smart', forceNewTab = false } = {}) {
  const safeUrl = sanitizeHttpUrl(rawUrl);
  if (!safeUrl) {
    showToast('链接地址无效，已取消跳转');
    return;
  }
  const shouldOpenNewTab =
    forceNewTab || openMode === 'always-new-tab' || isMediaOrFocusActive();
  if (shouldOpenNewTab) {
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  } else {
    window.location.assign(safeUrl);
  }
}

function getSongPinyinEntry(song) {
  let cached = songPinyinCache.get(song);
  if (!cached) {
    cached = {
      name: getPinyinInitials(song.display_song_name || song.song_name || ''),
      artist: getPinyinInitials(song.artist_search || song.artist || ''),
    };
    songPinyinCache.set(song, cached);
  }
  return cached;
}

function scoreSongMatch(song, qLower, qCompact = '') {
  const display = (song.display_song_name || song.song_name || '').toLowerCase();
  const rawName = (song.song_name || '').toLowerCase();
  const searchName = (song.search_name || '').toLowerCase();
  const artist = (song.artist_search || song.artist || '').toLowerCase();
  const type = (song.type || '').toLowerCase();
  const lang = (song.language || '').toLowerCase();

  if (!qLower) return 1;
  if (display === qLower || rawName === qLower) return 100;
  if (display.startsWith(qLower) || rawName.startsWith(qLower)) return 85;

  const py = qCompact ? getSongPinyinEntry(song) : null;
  if (py && py.name.startsWith(qCompact)) return 80;
  if (display.includes(qLower) || rawName.includes(qLower) || searchName.includes(qLower)) return 70;
  if (py && py.name.includes(qCompact)) return 60;
  if (artist.includes(qLower) || (py && py.artist.startsWith(qCompact))) return 50;
  if (type.includes(qLower) || lang.includes(qLower)) return 30;
  return 0;
}

export function mount(containerEl, ctx) {
  const uid = `ss-${(ctx.widgetId || 'main').replace(/[^a-zA-Z0-9_-]/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  const ac = new AbortController();
  const { signal } = ac;

  let currentState = ctx.store?.getState?.() || {};
  let currentPrefs = {
    autoFocus: false,
    showHistory: true,
    openMode: 'smart',
    ...(ctx.viewPrefs || {}),
  };
  let activeBang = null;
  let songCatalogLoading = false;
  let dropdownItems = [];
  let activeIndex = -1;
  let isDropdownOpen = false;
  let disposed = false;

  const root = document.createElement('div');
  root.className = 'w-smart-search widget-smart-search';
  root.dataset.widgetType = 'smart-search';

  const form = document.createElement('form');
  form.className = 'smart-search-form';
  form.setAttribute('role', 'search');
  form.setAttribute('aria-label', '聚合智搜');
  form.noValidate = true;

  const bar = document.createElement('div');
  bar.className = 'smart-search-bar';

  // Engine trigger + Popover
  const enginePopoverId = `${uid}-engines`;
  const engineBtn = document.createElement('button');
  engineBtn.type = 'button';
  engineBtn.className = 'smart-search-engine-btn btn-nowrap';
  engineBtn.setAttribute('popovertarget', enginePopoverId);
  engineBtn.setAttribute('aria-expanded', 'false');
  engineBtn.setAttribute('aria-label', '切换搜索引擎（快捷键 Alt+左/右方向键）');
  engineBtn.title = '切换搜索引擎（Alt + ← / →）';

  const engineIconSlot = document.createElement('span');
  engineIconSlot.className = 'smart-search-engine-icon';
  const engineNameEl = document.createElement('span');
  engineNameEl.className = 'smart-search-engine-name';
  const engineCaret = document.createElement('span');
  engineCaret.className = 'smart-search-engine-caret';
  engineCaret.setAttribute('aria-hidden', 'true');
  engineCaret.textContent = '▾';
  engineBtn.append(engineIconSlot, engineNameEl, engineCaret);

  const enginePopover = document.createElement('div');
  enginePopover.id = enginePopoverId;
  enginePopover.className = 'popover-panel smart-search-engine-popover';
  enginePopover.setAttribute('popover', 'auto');

  const engineTitle = document.createElement('p');
  engineTitle.className = 'popover-heading';
  engineTitle.textContent = '搜索引擎（Alt + ← / →）';
  enginePopover.appendChild(engineTitle);

  const engineGrid = document.createElement('div');
  engineGrid.className = 'smart-search-engine-list';
  for (const eng of SEARCH_ENGINES) {
    const optBtn = document.createElement('button');
    optBtn.type = 'button';
    optBtn.className = 'smart-search-engine-opt';
    optBtn.dataset.engineId = eng.id;
    optBtn.append(createSvgIcon(eng.iconSymbol, 'icon smart-search-opt-icon'));
    const span = document.createElement('span');
    span.textContent = eng.name;
    optBtn.appendChild(span);
    optBtn.addEventListener(
      'click',
      () => {
        setSearchEngine(eng.id);
        closePopoverAnimated(enginePopover);
        input.focus({ preventScroll: true });
      },
      { signal }
    );
    engineGrid.appendChild(optBtn);
  }
  enginePopover.appendChild(engineGrid);

  // Bang scope chip
  const bangChip = document.createElement('span');
  bangChip.className = 'smart-search-bang-chip';
  bangChip.hidden = true;
  const bangChipText = document.createElement('span');
  bangChipText.className = 'smart-search-bang-label';
  const bangChipClear = document.createElement('button');
  bangChipClear.type = 'button';
  bangChipClear.className = 'smart-search-bang-clear';
  bangChipClear.setAttribute('aria-label', '清除当前搜索范围');
  bangChipClear.textContent = '×';
  bangChipClear.addEventListener(
    'click',
    () => {
      clearBang();
      input.focus({ preventScroll: true });
    },
    { signal }
  );
  bangChip.append(bangChipText, bangChipClear);

  // Accessible label + search input
  const inputId = `${uid}-input`;
  const listboxId = `${uid}-suggestions`;
  const label = document.createElement('label');
  label.className = 'visually-hidden';
  label.setAttribute('for', inputId);
  label.textContent = '搜索网页或输入 !s 检索小松绿曲库';

  const input = document.createElement('input');
  input.id = inputId;
  input.type = 'search';
  input.className = 'smart-search-input';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-controls', listboxId);
  input.setAttribute('aria-expanded', 'false');
  input.setAttribute('aria-autocomplete', 'list');

  // Action buttons on right
  const actionsWrap = document.createElement('div');
  actionsWrap.className = 'smart-search-actions';

  const submitBtn = document.createElement('button');
  submitBtn.type = 'submit';
  submitBtn.className = 'smart-search-submit-btn btn-nowrap';
  submitBtn.setAttribute('aria-label', '开始搜索');
  submitBtn.textContent = '搜索';

  // Settings popover
  const prefsPopoverId = `${uid}-prefs`;
  const prefsBtn = document.createElement('button');
  prefsBtn.type = 'button';
  prefsBtn.className = 'smart-search-prefs-btn';
  prefsBtn.setAttribute('popovertarget', prefsPopoverId);
  prefsBtn.setAttribute('aria-expanded', 'false');
  prefsBtn.setAttribute('aria-label', '搜索偏好设置');
  prefsBtn.appendChild(createSvgIcon('icon-more', 'icon-svg'));

  const prefsPopover = document.createElement('div');
  prefsPopover.id = prefsPopoverId;
  prefsPopover.className = 'popover-panel smart-search-prefs-popover';
  prefsPopover.setAttribute('popover', 'auto');

  const prefsHeading = document.createElement('p');
  prefsHeading.className = 'popover-heading';
  prefsHeading.textContent = '搜索偏好';
  prefsPopover.appendChild(prefsHeading);

  function createToggleRow(idSuffix, labelText, onChange) {
    const row = document.createElement('label');
    row.className = 'smart-search-pref-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.id = `${uid}-${idSuffix}`;
    cb.addEventListener('change', () => onChange(cb.checked), { signal });
    const txt = document.createElement('span');
    txt.textContent = labelText;
    row.append(cb, txt);
    return { row, cb };
  }

  const openModeToggle = createToggleRow('pref-newtab', '始终在新标签页打开', (checked) => {
    const nextMode = checked ? 'always-new-tab' : 'smart';
    currentPrefs = { ...currentPrefs, openMode: nextMode };
    ctx.setViewPrefs?.({ openMode: nextMode });
    showToast(checked ? '已设为始终新标签打开' : '已切换为智能打开（播歌/番茄钟时自动新标签）');
  });

  const historyToggle = createToggleRow('pref-history', '记录搜索历史（最多 12 条）', (checked) => {
    currentPrefs = { ...currentPrefs, showHistory: checked };
    ctx.setViewPrefs?.({ showHistory: checked });
    if (!checked) closeDropdown();
  });

  const autoFocusToggle = createToggleRow('pref-autofocus', '打开主页时自动聚焦搜索框', (checked) => {
    currentPrefs = { ...currentPrefs, autoFocus: checked };
    ctx.setViewPrefs?.({ autoFocus: checked });
  });

  const openModeHint = document.createElement('p');
  openModeHint.className = 'smart-search-pref-hint';
  openModeHint.textContent = '默认智能模式：日常静息同页直达，播歌或番茄钟运行中自动新标签打开。';

  const cmdBtn = document.createElement('button');
  cmdBtn.type = 'button';
  cmdBtn.className = 'smart-search-cmd-btn btn-nowrap';
  cmdBtn.append(createSvgIcon('icon-search', 'icon-svg'), document.createTextNode(' 打开全局命令面板 (Ctrl+K)'));
  cmdBtn.addEventListener(
    'click',
    () => {
      closePopoverAnimated(prefsPopover);
      ctx.openCommandPalette?.();
    },
    { signal }
  );

  prefsPopover.append(
    openModeToggle.row,
    openModeHint,
    historyToggle.row,
    autoFocusToggle.row,
    cmdBtn
  );

  actionsWrap.append(submitBtn, prefsBtn);
  bar.append(engineBtn, bangChip, label, input, actionsWrap);
  form.appendChild(bar);

  // Bang quick-hints strip (quietly hidden at rest, revealed on :focus-within / :hover via CSS)
  const hintsRow = document.createElement('div');
  hintsRow.className = 'smart-search-bang-hints';
  hintsRow.setAttribute('aria-label', '快捷搜索范围');
  for (const code of QUICK_BANG_HINTS) {
    const b = SEARCH_BANGS[code];
    const hintBtn = document.createElement('button');
    hintBtn.type = 'button';
    hintBtn.className = 'smart-search-hint-chip btn-nowrap';
    const codeSpan = document.createElement('code');
    codeSpan.textContent = b.code;
    const lblSpan = document.createElement('span');
    lblSpan.textContent = b.shortLabel;
    hintBtn.append(codeSpan, lblSpan);
    hintBtn.addEventListener(
      'click',
      () => {
        activateBang(b);
        input.focus({ preventScroll: true });
      },
      { signal }
    );
    hintsRow.appendChild(hintBtn);
  }
  form.appendChild(hintsRow);

  // Dropdown container hosting a WAI-ARIA role="listbox" for !bangs, =calc, !s songs, or history
  const dropdown = document.createElement('div');
  dropdown.className = 'smart-search-dropdown';
  dropdown.hidden = true;

  function createListboxEl(extraClass, ariaLabel) {
    const ul = document.createElement('ul');
    ul.id = listboxId;
    ul.className = `smart-search-listbox${extraClass ? ` ${extraClass}` : ''}`;
    ul.setAttribute('role', 'listbox');
    ul.setAttribute('aria-label', ariaLabel);
    return ul;
  }

  dropdown.appendChild(createListboxEl('', '搜索建议'));

  root.append(form, dropdown, enginePopover, prefsPopover);
  containerEl.replaceChildren(root);

  // Setup popover positioning and aria-expanded sync
  const cleanEnginePos = setupPopoverPositioning(engineBtn, enginePopover, {
    placement: 'bottom-start',
  });
  const cleanPrefsPos = setupPopoverPositioning(prefsBtn, prefsPopover, {
    placement: 'bottom-end',
  });

  enginePopover.addEventListener(
    'toggle',
    (e) => {
      engineBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
    },
    { signal }
  );
  prefsPopover.addEventListener(
    'toggle',
    (e) => {
      prefsBtn.setAttribute('aria-expanded', String(e.newState === 'open'));
    },
    { signal }
  );

  function getActiveEngine() {
    const id = currentState?.userData?.searchEngine || 'bing';
    return getEngineById(id);
  }

  function setSearchEngine(engineId) {
    const eng = getEngineById(engineId);
    ctx.store?.updateSlice?.('userData.searchEngine', () => eng.id);
    renderEngineUI(eng);
    announceStatus(`搜索引擎已切换为 ${eng.name}`);
  }

  function cycleSearchEngine(delta) {
    const current = getActiveEngine();
    const idx = SEARCH_ENGINES.findIndex((e) => e.id === current.id);
    const next = SEARCH_ENGINES[(idx + delta + SEARCH_ENGINES.length) % SEARCH_ENGINES.length];
    setSearchEngine(next.id);
  }

  function renderEngineUI(eng) {
    engineIconSlot.replaceChildren(createSvgIcon(eng.iconSymbol, 'icon'));
    engineNameEl.textContent = eng.name;
    if (!activeBang) {
      input.placeholder = eng.placeholder;
    }
    for (const btn of engineGrid.querySelectorAll('.smart-search-engine-opt')) {
      const selected = btn.dataset.engineId === eng.id;
      btn.classList.toggle('is-active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    }
  }

  function activateBang(bang) {
    activeBang = bang;
    root.classList.add('has-active-bang');
    bangChipText.textContent = `${bang.code} ${bang.label}`;
    bangChip.hidden = false;
    input.placeholder = bang.isSongSearch
      ? '输入歌名、歌手或拼音首字母（如 smgz），回车播歌…'
      : `在 ${bang.label} 中搜索…`;
    if (bang.isSongSearch) {
      ensureSongCatalogLoaded();
      renderSongDropdown();
    } else {
      closeDropdown();
    }
    announceStatus(`已切换搜索范围：${bang.label}`);
  }

  function clearBang() {
    if (!activeBang) return;
    activeBang = null;
    root.classList.remove('has-active-bang');
    bangChip.hidden = true;
    renderEngineUI(getActiveEngine());
    closeDropdown();
  }

  async function ensureSongCatalogLoaded() {
    if (audioHub.getCatalog?.()?.length > 0 || songCatalogLoading) return;
    songCatalogLoading = true;
    try {
      await audioHub.loadCatalog?.();
      if (!disposed && activeBang?.isSongSearch) {
        renderSongDropdown();
      }
    } catch {
      // handled gracefully in render
    } finally {
      songCatalogLoading = false;
    }
  }

  function getHistory() {
    const list = currentState?.userData?.searchHistory;
    return Array.isArray(list) ? list : [];
  }

  function recordHistory(term) {
    if (currentPrefs.showHistory === false) return;
    const cleaned = String(term || '').trim().slice(0, HISTORY_ITEM_MAX_LEN);
    if (!cleaned) return;
    ctx.store?.updateSlice?.('userData.searchHistory', (prev) => {
      const arr = Array.isArray(prev) ? prev : [];
      const next = [cleaned, ...arr.filter((item) => item !== cleaned)].slice(0, HISTORY_LIMIT);
      return next;
    });
  }

  function deleteHistoryItem(term) {
    ctx.store?.updateSlice?.('userData.searchHistory', (prev) => {
      const arr = Array.isArray(prev) ? prev : [];
      return arr.filter((item) => item !== term);
    });
  }

  function clearAllHistory() {
    ctx.store?.updateSlice?.('userData.searchHistory', () => []);
    closeDropdown();
    showToast('已清空搜索历史');
  }

  function updateDropdownDirection() {
    const rect = bar.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement?.clientHeight || 900;
    const spaceBelow = vh - rect.bottom;
    const spaceAbove = rect.top;
    const shouldFlipUp = spaceBelow < 320 && spaceAbove > spaceBelow;
    root.classList.toggle('is-dropdown-above', shouldFlipUp);
  }

  function openDropdownPanel() {
    updateDropdownDirection();
    dropdown.hidden = false;
    isDropdownOpen = true;
    root.classList.add('is-dropdown-open');
    input.setAttribute('aria-expanded', 'true');
  }

  function closeDropdown() {
    isDropdownOpen = false;
    activeIndex = -1;
    dropdownItems = [];
    dropdown.hidden = true;
    dropdown.replaceChildren(createListboxEl('', '搜索建议'));
    root.classList.remove('is-dropdown-open', 'is-dropdown-above');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function setActiveDropdownIndex(nextIdx) {
    if (!dropdownItems.length) {
      activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      return;
    }
    activeIndex = ((nextIdx % dropdownItems.length) + dropdownItems.length) % dropdownItems.length;
    dropdownItems.forEach((item, idx) => {
      const active = idx === activeIndex;
      item.el.classList.toggle('is-highlighted', active);
      item.el.setAttribute('aria-selected', String(active));
      if (active) {
        input.setAttribute('aria-activedescendant', item.el.id);
        item.el.scrollIntoView?.({ block: 'nearest' });
      }
    });
  }

  function renderBangPickerDropdown(rawVal) {
    const qLower = String(rawVal || '').trim().toLowerCase();
    const stem = qLower.slice(1);
    const matches = ALL_BANG_LIST.filter(
      (b) =>
        !stem ||
        b.code.startsWith(qLower) ||
        b.label.toLowerCase().includes(stem) ||
        b.shortLabel.toLowerCase().includes(stem)
    );

    if (matches.length === 0) {
      closeDropdown();
      return;
    }

    dropdown.replaceChildren();
    dropdownItems = [];
    activeIndex = -1;

    const header = document.createElement('div');
    header.className = 'smart-search-dropdown-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = '快捷搜索范围 (!bangs · 回车 / 空格切换)';
    header.append(titleSpan);
    dropdown.appendChild(header);

    const ul = createListboxEl('smart-search-bang-list', '快捷搜索范围');

    matches.forEach((b, idx) => {
      const li = document.createElement('li');
      li.id = `${uid}-bang-${idx}`;
      li.className = 'smart-search-bang-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'smart-search-bang-btn';

      const codeEl = document.createElement('code');
      codeEl.className = 'smart-search-bang-code';
      codeEl.textContent = b.code;

      const labelEl = document.createElement('span');
      labelEl.className = 'smart-search-bang-label';
      labelEl.textContent = b.label;

      btn.append(codeEl, labelEl);
      btn.addEventListener(
        'click',
        () => {
          input.value = '';
          activateBang(b);
          input.focus({ preventScroll: true });
        },
        { signal }
      );

      li.appendChild(btn);
      ul.appendChild(li);

      dropdownItems.push({
        el: li,
        isBangOption: true,
        activate: () => {
          input.value = '';
          activateBang(b);
          input.focus({ preventScroll: true });
        },
      });
    });

    dropdown.appendChild(ul);
    openDropdownPanel();
    setActiveDropdownIndex(0);
  }

  function renderCalcDropdown(rawVal) {
    const expr = String(rawVal || '').slice(1).trim();
    const val = expr ? evaluateExpression(expr) : null;

    dropdown.replaceChildren();
    dropdownItems = [];
    activeIndex = -1;

    const header = document.createElement('div');
    header.className = 'smart-search-dropdown-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = '行内速算（安全本地求值）';
    header.append(titleSpan);
    dropdown.appendChild(header);

    const ul = createListboxEl('smart-search-calc-list', '行内速算结果');
    const li = document.createElement('li');
    li.id = `${uid}-calc-0`;
    li.className = 'smart-search-calc-item';
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');

    if (val !== null) {
      const formatted = formatCalcResult(val);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'smart-search-calc-btn';

      const valEl = document.createElement('span');
      valEl.className = 'smart-search-calc-val tabular-nums';
      valEl.textContent = `= ${formatted}`;

      const exprEl = document.createElement('span');
      exprEl.className = 'smart-search-calc-expr';
      exprEl.textContent = `${expr} · 回车或点击复制`;

      const copyResult = async () => {
        const ok = await copyTextQuietly(formatted);
        showToast(ok ? `已复制计算结果：${formatted}` : `计算结果：${formatted}`);
        announceStatus(`计算结果 ${formatted}`);
      };

      btn.append(valEl, exprEl);
      btn.addEventListener('click', copyResult, { signal });
      li.appendChild(btn);
      ul.appendChild(li);

      dropdownItems.push({
        el: li,
        activate: () => {
          copyResult();
        },
      });
      dropdown.appendChild(ul);
      openDropdownPanel();
      setActiveDropdownIndex(0);
    } else {
      li.classList.add('is-hint');
      const hintSpan = document.createElement('span');
      hintSpan.className = 'smart-search-calc-hint';
      hintSpan.textContent = expr
        ? '等待完整算式…（支持 + - × ÷ ^ % 与括号）'
        : '输入算式实时计算，例如 = (12 + 34) * 5';
      li.appendChild(hintSpan);
      ul.appendChild(li);
      dropdown.appendChild(ul);
      openDropdownPanel();
    }
  }

  function renderSongDropdown() {
    if (!activeBang?.isSongSearch) return;
    const rawQuery = input.value.trim();
    const qLower = rawQuery.toLowerCase();
    const qCompact = qLower.replace(/\s+/g, '');
    const catalog = audioHub.getCatalog?.() || [];

    dropdown.replaceChildren();
    dropdownItems = [];
    activeIndex = -1;

    const header = document.createElement('div');
    header.className = 'smart-search-dropdown-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = rawQuery
      ? `曲库匹配（共 ${catalog.length || 457} 首 · 支持拼音）`
      : '小松绿直播曲库 · 输入歌名或拼音首字母秒搜';
    const fullSiteLink = document.createElement('a');
    fullSiteLink.className = 'smart-search-dropdown-link';
    fullSiteLink.href = sanitizeHttpUrl(
      rawQuery ? `https://viridis.love/?q=${encodeURIComponent(rawQuery)}` : 'https://viridis.love/'
    );
    fullSiteLink.target = '_blank';
    fullSiteLink.rel = 'noopener noreferrer';
    fullSiteLink.textContent = '前往主站歌单 →';
    header.append(titleSpan, fullSiteLink);
    dropdown.appendChild(header);

    if (songCatalogLoading && catalog.length === 0) {
      const loadingEl = document.createElement('p');
      loadingEl.className = 'smart-search-empty';
      loadingEl.textContent = '正在加载小松绿曲库…';
      dropdown.append(loadingEl, createListboxEl('smart-search-song-list', '曲库匹配结果'));
      openDropdownPanel();
      return;
    }

    const scored = [];
    for (const song of catalog) {
      const score = scoreSongMatch(song, qLower, qCompact);
      if (score > 0) {
        scored.push({ song, score });
      }
    }
    scored.sort((a, b) => b.score - a.score || (b.song.sing_count || 0) - (a.song.sing_count || 0));
    const matches = scored.slice(0, 8).map((x) => x.song);

    if (matches.length === 0) {
      const emptyEl = document.createElement('p');
      emptyEl.className = 'smart-search-empty';
      emptyEl.textContent = '没有找到匹配歌曲，按回车前往主站搜索。';
      dropdown.append(emptyEl, createListboxEl('smart-search-song-list', '曲库匹配结果'));
      openDropdownPanel();
      return;
    }

    const ul = createListboxEl('smart-search-song-list', '曲库匹配结果');

    matches.forEach((song, idx) => {
      const li = document.createElement('li');
      li.id = `${uid}-song-${idx}`;
      li.className = 'smart-search-song-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');

      const songTitle = song.display_song_name || song.song_name || '未命名曲目';
      const playable = Boolean(audioHub.hasPlayableAudio?.(song));

      const mainBtn = document.createElement('button');
      mainBtn.type = 'button';
      mainBtn.className = 'smart-search-song-main';

      const nameEl = document.createElement('span');
      nameEl.className = 'smart-search-song-name';
      nameEl.textContent = songTitle;

      const subRow = document.createElement('span');
      subRow.className = 'smart-search-song-sub';

      const metaEl = document.createElement('span');
      metaEl.className = 'smart-search-song-meta';
      const metaParts = [song.artist, song.language, song.type].filter(Boolean);
      metaEl.textContent = metaParts.join(' · ');
      subRow.appendChild(metaEl);

      const singCount = Number(song.sing_count) || 0;
      if (singCount > 0) {
        const countChip = document.createElement('span');
        countChip.className = 'smart-search-song-count tabular-nums';
        countChip.textContent = `唱过 ${singCount} 次`;
        subRow.appendChild(countChip);
      }

      mainBtn.append(nameEl, subRow);
      mainBtn.addEventListener(
        'click',
        () => {
          if (playable) {
            audioHub.playSong?.(song);
            showToast(`正在电台播放《${songTitle}》`);
          } else {
            openDestinationUrl(
              `https://viridis.love/?q=${encodeURIComponent(song.song_name || songTitle)}`,
              { openMode: currentPrefs.openMode }
            );
          }
          closeDropdown();
        },
        { signal }
      );

      const actWrap = document.createElement('div');
      actWrap.className = 'smart-search-song-actions';

      if (playable) {
        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'smart-search-song-play btn-nowrap';
        playBtn.setAttribute('aria-label', `在当前页播放 ${songTitle}`);
        const playLabel = document.createElement('span');
        playLabel.textContent = '播放';
        playBtn.append(createSvgIcon('icon-play', 'icon-svg'), playLabel);
        playBtn.addEventListener(
          'click',
          (e) => {
            e.stopPropagation();
            audioHub.playSong?.(song);
            showToast(`正在电台播放《${songTitle}》`);
            closeDropdown();
          },
          { signal }
        );
        actWrap.appendChild(playBtn);
      }

      const jumpLink = document.createElement('a');
      jumpLink.className = 'smart-search-song-jump';
      jumpLink.href = sanitizeHttpUrl(
        `https://viridis.love/?q=${encodeURIComponent(song.song_name || songTitle)}`
      );
      jumpLink.target = '_blank';
      jumpLink.rel = 'noopener noreferrer';
      jumpLink.setAttribute('aria-label', `在歌单站查看 ${songTitle}`);
      jumpLink.textContent = '歌单';
      actWrap.appendChild(jumpLink);

      li.append(mainBtn, actWrap);
      ul.appendChild(li);

      dropdownItems.push({
        el: li,
        activate: (forceNewTab) => {
          if (playable && !forceNewTab) {
            audioHub.playSong?.(song);
            showToast(`正在电台播放《${songTitle}》`);
          } else {
            openDestinationUrl(
              `https://viridis.love/?q=${encodeURIComponent(song.song_name || songTitle)}`,
              { openMode: currentPrefs.openMode, forceNewTab }
            );
          }
          closeDropdown();
        },
      });
    });

    dropdown.appendChild(ul);
    openDropdownPanel();
  }

  function activateHistoryTerm(term, { forceNewTab = false } = {}) {
    const cleaned = String(term || '').trim();
    const bangMatch = cleaned.match(/^(![a-z]+)(?:\s+(.*))?$/i);
    if (bangMatch && SEARCH_BANGS[bangMatch[1].toLowerCase()]) {
      const targetBang = SEARCH_BANGS[bangMatch[1].toLowerCase()];
      const rest = (bangMatch[2] || '').trim();
      clearBang();
      input.value = rest ? `${targetBang.code} ${rest}` : targetBang.code;
      executeSearch({ forceNewTab });
      return;
    }
    input.value = cleaned;
    executeSearch({ forceNewTab });
  }

  function renderHistoryDropdown() {
    if (activeBang?.isSongSearch) {
      renderSongDropdown();
      return;
    }
    if (currentPrefs.showHistory === false) {
      closeDropdown();
      return;
    }
    const history = getHistory();
    const filter = input.value.trim().toLowerCase();
    const visible = filter
      ? history.filter((h) => h.toLowerCase().includes(filter))
      : history;

    if (visible.length === 0) {
      closeDropdown();
      return;
    }

    dropdown.replaceChildren();
    dropdownItems = [];
    activeIndex = -1;

    const header = document.createElement('div');
    header.className = 'smart-search-dropdown-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = '最近搜索';
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'smart-search-history-clear';
    clearBtn.textContent = '清空历史';
    clearBtn.addEventListener('click', clearAllHistory, { signal });
    header.append(titleSpan, clearBtn);
    dropdown.appendChild(header);

    const ul = createListboxEl('smart-search-history-list', '最近搜索历史');

    visible.forEach((term, idx) => {
      const li = document.createElement('li');
      li.id = `${uid}-hist-${idx}`;
      li.className = 'smart-search-history-item';
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');

      const pickBtn = document.createElement('button');
      pickBtn.type = 'button';
      pickBtn.className = 'smart-search-history-term';
      pickBtn.textContent = term;
      pickBtn.addEventListener(
        'click',
        () => {
          activateHistoryTerm(term, { forceNewTab: false });
        },
        { signal }
      );

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'smart-search-history-del';
      delBtn.setAttribute('aria-label', `删除搜索历史 ${term}`);
      delBtn.textContent = '×';
      delBtn.addEventListener(
        'click',
        (e) => {
          e.stopPropagation();
          deleteHistoryItem(term);
        },
        { signal }
      );

      li.append(pickBtn, delBtn);
      ul.appendChild(li);

      dropdownItems.push({
        el: li,
        activate: (forceNewTab) => {
          activateHistoryTerm(term, { forceNewTab });
        },
      });
    });

    dropdown.appendChild(ul);
    openDropdownPanel();
  }

  function refreshDropdown() {
    if (activeBang?.isSongSearch) {
      ensureSongCatalogLoaded();
      renderSongDropdown();
      return;
    }
    const trimmed = input.value.trim();
    if (!activeBang && trimmed.startsWith('=')) {
      renderCalcDropdown(trimmed);
      return;
    }
    if (!activeBang && /^![a-z]*$/i.test(trimmed)) {
      renderBangPickerDropdown(trimmed);
      return;
    }
    renderHistoryDropdown();
  }

  function tryConsumeBangPrefix(rawText) {
    if (activeBang) return false;
    const trimmed = rawText.trim().toLowerCase();
    const match = SEARCH_BANGS[trimmed];
    if (!match) return false;
    input.value = '';
    activateBang(match);
    return true;
  }

  function executeSearch({ forceNewTab = false } = {}) {
    const query = input.value.trim();

    // Inline safe calculator submission (`= 2+3`)
    if (!activeBang && query.startsWith('=')) {
      const expr = query.slice(1).trim();
      const val = expr ? evaluateExpression(expr) : null;
      if (val !== null) {
        const formatted = formatCalcResult(val);
        copyTextQuietly(formatted).then((ok) => {
          showToast(ok ? `已复制计算结果：${formatted}` : `计算结果：${formatted}`);
        });
        announceStatus(`计算结果 ${formatted}`);
      } else {
        showToast('请输入完整算式，如 = (12 + 34) * 5');
      }
      return;
    }

    // Check inline "!code query" submitted directly without space conversion
    if (!activeBang && query.startsWith('!')) {
      const spaceIdx = query.indexOf(' ');
      const maybeCode = (spaceIdx === -1 ? query : query.slice(0, spaceIdx)).toLowerCase();
      if (SEARCH_BANGS[maybeCode]) {
        const matchedBang = SEARCH_BANGS[maybeCode];
        const rest = spaceIdx === -1 ? '' : query.slice(spaceIdx + 1).trim();
        if (rest) {
          recordHistory(`${matchedBang.code} ${rest}`);
        }
        const url = matchedBang.buildUrl(rest);
        closeDropdown();
        openDestinationUrl(url, { openMode: currentPrefs.openMode, forceNewTab });
        return;
      }
    }

    if (activeBang) {
      if (query) {
        recordHistory(`${activeBang.code} ${query}`);
      }
      const url = activeBang.buildUrl(query);
      closeDropdown();
      openDestinationUrl(url, { openMode: currentPrefs.openMode, forceNewTab });
      return;
    }

    if (!query) return;

    // Direct URL entry check (explicit http:// or https://)
    if (/^https?:\/\//i.test(query)) {
      const safe = sanitizeHttpUrl(query);
      if (safe) {
        recordHistory(query);
        closeDropdown();
        openDestinationUrl(safe, { openMode: currentPrefs.openMode, forceNewTab });
        return;
      }
    }

    recordHistory(query);
    const engine = getActiveEngine();
    const url = engine.buildUrl(query);
    closeDropdown();
    openDestinationUrl(url, { openMode: currentPrefs.openMode, forceNewTab });
  }

  // Input interactions
  input.addEventListener(
    'input',
    () => {
      if (!activeBang) {
        const val = input.value;
        const m = val.match(/^(![a-z]+)\s+(.*)$/i);
        if (m && SEARCH_BANGS[m[1].toLowerCase()]) {
          const bang = SEARCH_BANGS[m[1].toLowerCase()];
          input.value = m[2];
          activateBang(bang);
          return;
        }
      }
      refreshDropdown();
    },
    { signal }
  );

  input.addEventListener(
    'focus',
    () => {
      refreshDropdown();
    },
    { signal }
  );

  input.addEventListener(
    'keydown',
    (e) => {
      // Alt + ArrowLeft / ArrowRight cycles engines cleanly
      if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        cycleSearchEngine(e.key === 'ArrowRight' ? 1 : -1);
        return;
      }

      // Space or Tab converts an exact !bang token or highlighted bang option (NEVER hijacks bare Tab!)
      if ((e.key === ' ' || e.key === 'Tab') && !activeBang && input.value.trim().startsWith('!')) {
        if (tryConsumeBangPrefix(input.value)) {
          e.preventDefault();
          return;
        }
        if (
          e.key === 'Tab' &&
          isDropdownOpen &&
          activeIndex >= 0 &&
          dropdownItems[activeIndex]?.isBangOption
        ) {
          e.preventDefault();
          dropdownItems[activeIndex].activate(false);
          return;
        }
      }

      // Backspace at caret 0 clears active bang chip
      if (
        e.key === 'Backspace' &&
        activeBang &&
        input.selectionStart === 0 &&
        input.selectionEnd === 0
      ) {
        e.preventDefault();
        clearBang();
        return;
      }

      // Dropdown keyboard navigation
      if (isDropdownOpen && dropdownItems.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setActiveDropdownIndex(activeIndex + 1);
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setActiveDropdownIndex(activeIndex <= 0 ? dropdownItems.length - 1 : activeIndex - 1);
          return;
        }
      }

      if (e.key === 'Escape' && isDropdownOpen) {
        e.preventDefault();
        closeDropdown();
        return;
      }

      // IME-safe Enter handler
      if (e.key === 'Enter') {
        if (isImeComposing(e)) return;
        e.preventDefault();
        const forceNewTab = e.ctrlKey || e.metaKey || e.shiftKey;
        if (isDropdownOpen && activeIndex >= 0 && dropdownItems[activeIndex]) {
          dropdownItems[activeIndex].activate(forceNewTab);
        } else {
          executeSearch({ forceNewTab });
        }
      }
    },
    { signal }
  );

  form.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      executeSearch({ forceNewTab: false });
    },
    { signal }
  );

  // Close dropdown when clicking outside this widget
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (isDropdownOpen && !root.contains(e.target)) {
        closeDropdown();
      }
    },
    { signal }
  );

  // Recalculate upward/downward flip when viewport resizes while dropdown is open
  window.addEventListener(
    'resize',
    () => {
      if (isDropdownOpen) updateDropdownDirection();
    },
    { passive: true, signal }
  );

  function syncPrefsUI() {
    openModeToggle.cb.checked = currentPrefs.openMode === 'always-new-tab';
    historyToggle.cb.checked = currentPrefs.showHistory !== false;
    autoFocusToggle.cb.checked = Boolean(currentPrefs.autoFocus);
  }

  function update(nextState, nextPrefs) {
    if (nextState) currentState = nextState;
    if (nextPrefs) {
      currentPrefs = { ...currentPrefs, ...nextPrefs };
    }
    renderEngineUI(getActiveEngine());
    syncPrefsUI();
    if (isDropdownOpen) {
      refreshDropdown();
    }
  }

  update(currentState, currentPrefs);

  if (currentPrefs.autoFocus && !ctx.isEditMode?.() && !document.querySelector('dialog[open]')) {
    requestAnimationFrame(() => {
      if (!disposed) input.focus({ preventScroll: true });
    });
  }

  return {
    update,
    destroy() {
      disposed = true;
      ac.abort();
      cleanEnginePos?.();
      cleanPrefsPos?.();
      containerEl.replaceChildren();
    },
  };
}
