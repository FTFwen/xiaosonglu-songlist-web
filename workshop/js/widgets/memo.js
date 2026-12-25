/**
 * workshop/js/widgets/memo.js
 * Suite 3: Markdown 灵感便签 — 纸感通透版 + 轻盈微工具栏
 * - 纯文本编辑 / 零 XSS 确定性安全 Markdown DOM 渲染预览（绝不透传原生 HTML 标签）
 * - 支持 #~### 标题、无序/有序列表、可点击回写源码的 - [ ] / - [x] 任务项、
 *   行内/围栏代码块、**粗体**、*斜体*、~~删除线~~、> 引用、[链接](url) + sanitizeHttpUrl
 * - 微工具栏（+ 待办、B 加粗、复制、预览/编辑、轻声已保存状态）
 * - Tab 插入 2 空格（Shift+Tab 反缩进）、Esc 平滑失焦、Enter 列表智能续行/空项退出、预览区双击直返编辑
 * - <= 32KB 限制、300ms 防抖保存、多标签聚焦/输入法防覆盖非破坏性提示条
 */

import { store as defaultStore } from '#core/store';
import { getShanghaiDateKey } from '#core/lunar-solar';
import { sanitizeHttpUrl } from '#core/url-safety';
import { isImeComposing, showToast, announceStatus } from '#core/dialog-utils';

const MAX_MEMO_BYTES = 32 * 1024;
const SAVE_DEBOUNCE_MS = 300;
const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function utf8ByteLength(str) {
  if (!str) return 0;
  if (textEncoder) return textEncoder.encode(str).length;
  return unescape(encodeURIComponent(str)).length;
}

function clampToMaxBytes(str, maxBytes = MAX_MEMO_BYTES) {
  if (utf8ByteLength(str) <= maxBytes) return { text: str, truncated: false };
  // Binary search safe code-point boundary
  const chars = Array.from(str);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = chars.slice(0, mid).join('');
    if (utf8ByteLength(candidate) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return { text: chars.slice(0, lo).join(''), truncated: true };
}

function legacyCopyText(text) {
  const prevFocus = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (prevFocus && typeof prevFocus.focus === 'function') {
      try {
        prevFocus.focus({ preventScroll: true });
      } catch {
        // Ignore
      }
    }
  }
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  return legacyCopyText(text);
}

/**
 * Render inline Markdown tokens strictly via createTextNode / createElement (0 innerHTML, 0 raw HTML passthrough)
 */
function renderInlineTokens(text, parentEl) {
  const tokenRegex =
    /(`[^`\n]+`)|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(~~([^~\n]+)~~)|(\*([^*\n]+)\*)/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parentEl.append(document.createTextNode(text.slice(lastIndex, match.index)));
    }

    if (match[1]) {
      // Inline code
      const code = document.createElement('code');
      code.className = 'md-inline-code';
      code.textContent = match[1].slice(1, -1);
      parentEl.append(code);
    } else if (match[2]) {
      // Link [label](url)
      const label = match[3];
      const rawUrl = match[4];
      const safeUrl = sanitizeHttpUrl(rawUrl);
      if (safeUrl) {
        const a = document.createElement('a');
        a.className = 'md-link';
        a.href = safeUrl;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = label;
        parentEl.append(a);
      } else {
        parentEl.append(document.createTextNode(label));
      }
    } else if (match[5]) {
      // Bold
      const strong = document.createElement('strong');
      renderInlineTokens(match[6], strong);
      parentEl.append(strong);
    } else if (match[7]) {
      // Strikethrough
      const del = document.createElement('del');
      renderInlineTokens(match[8], del);
      parentEl.append(del);
    } else if (match[9]) {
      // Italic
      const em = document.createElement('em');
      renderInlineTokens(match[10], em);
      parentEl.append(em);
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    parentEl.append(document.createTextNode(text.slice(lastIndex)));
  }
}

/**
 * Deterministic zero-XSS DOM Markdown renderer.
 * Supports: fenced code blocks, #~### headings, blockquotes, hr,
 * clickable - [ ] / - [x] task items, unordered/ordered lists, inline code/links/bold/italic/strike.
 */
export function renderSafeMarkdown(markdownText, { onToggleTask } = {}) {
  const frag = document.createDocumentFragment();
  const source = String(markdownText || '').replace(/\r\n?/g, '\n');
  if (!source.trim()) {
    const empty = document.createElement('p');
    empty.className = 'memo-preview-empty';
    empty.textContent = '暂无内容，双击此处或点击「编辑」记录灵感 ✍️';
    frag.append(empty);
    return frag;
  }

  const lines = source.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. Fenced code block ```
    if (/^\s*```/.test(line)) {
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      const pre = document.createElement('pre');
      pre.className = 'md-code-block';
      const code = document.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.append(code);
      frag.append(pre);
      continue;
    }

    // Skip blank lines
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // 2. Horizontal rule
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      const hr = document.createElement('hr');
      hr.className = 'md-hr';
      frag.append(hr);
      i += 1;
      continue;
    }

    // 3. Headings # ~ ####
    const headingMatch = line.match(/^\s*(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const tag = level === 1 ? 'h3' : level === 2 ? 'h4' : level === 3 ? 'h5' : 'h6';
      const h = document.createElement(tag);
      h.className = `md-heading md-h${level}`;
      renderInlineTokens(headingMatch[2].trim(), h);
      frag.append(h);
      i += 1;
      continue;
    }

    // 4. Blockquote >
    if (/^\s*>\s?/.test(line)) {
      const bq = document.createElement('blockquote');
      bq.className = 'md-blockquote';
      const quoteParts = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteParts.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      quoteParts.forEach((ql, idx) => {
        if (idx > 0) bq.append(document.createElement('br'));
        renderInlineTokens(ql, bq);
      });
      frag.append(bq);
      continue;
    }

    // 5. Task list - [ ] / - [x]
    if (/^\s*[-*+]\s+\[([ xX])\]\s+/.test(line)) {
      const ul = document.createElement('ul');
      ul.className = 'md-list md-task-list';
      ul.setAttribute('role', 'list');
      while (i < lines.length) {
        const tm = lines[i].match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
        if (!tm) break;
        const lineIdx = i;
        const checked = tm[1].toLowerCase() === 'x';
        const li = document.createElement('li');
        li.className = `md-task-item${checked ? ' is-checked' : ''}`;

        const label = document.createElement('label');
        label.className = 'md-task-label';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'md-task-checkbox';
        cb.checked = checked;
        cb.addEventListener('change', () => {
          if (typeof onToggleTask === 'function') {
            onToggleTask(lineIdx, cb.checked);
          }
        });
        const span = document.createElement('span');
        span.className = 'md-task-text';
        renderInlineTokens(tm[2], span);
        label.append(cb, span);
        li.append(label);
        ul.append(li);
        i += 1;
      }
      frag.append(ul);
      continue;
    }

    // 6. Unordered list - / * / +
    if (/^\s*[-*+]\s+/.test(line)) {
      const ul = document.createElement('ul');
      ul.className = 'md-list md-ul';
      ul.setAttribute('role', 'list');
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]) && !/^\s*[-*+]\s+\[[ xX]\]\s+/.test(lines[i])) {
        const li = document.createElement('li');
        renderInlineTokens(lines[i].replace(/^\s*[-*+]\s+/, ''), li);
        ul.append(li);
        i += 1;
      }
      frag.append(ul);
      continue;
    }

    // 7. Ordered list 1.
    if (/^\s*\d+\.\s+/.test(line)) {
      const ol = document.createElement('ol');
      ol.className = 'md-list md-ol';
      ol.setAttribute('role', 'list');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const li = document.createElement('li');
        renderInlineTokens(lines[i].replace(/^\s*\d+\.\s+/, ''), li);
        ol.append(li);
        i += 1;
      }
      frag.append(ol);
      continue;
    }

    // 8. Paragraph
    const p = document.createElement('p');
    p.className = 'md-paragraph';
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^\s*(```|#{1,4}\s+|>\s?|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)\s*$)/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    paraLines.forEach((pl, idx) => {
      if (idx > 0) p.append(document.createElement('br'));
      renderInlineTokens(pl, p);
    });
    frag.append(p);
  }

  return frag;
}

export function mount(containerEl, ctx = {}) {
  const store = ctx.store || defaultStore;
  const widgetUid = ctx.widgetId || 'memo-w';

  const initialMemo = store.getState()?.userData?.memo || {};
  let localDraft = typeof initialMemo.content === 'string' ? initialMemo.content : '';
  let lastSavedContent = localDraft;
  let previewMode = Boolean(initialMemo.previewMode);
  let hasUnsavedLocal = false;
  let isComposing = false;
  let pendingRemoteContent = null;
  let saveTimer = null;
  let copyResetTimer = null;
  let destroyed = false;

  const root = document.createElement('section');
  root.className = 'widget-memo w-memo';
  root.setAttribute('aria-label', 'Markdown 灵感便签');

  // Clean Header
  const header = document.createElement('header');
  header.className = 'widget-header memo-header';

  const titleGroup = document.createElement('div');
  titleGroup.className = 'widget-title-group';

  const titleEl = document.createElement('h2');
  titleEl.className = 'widget-title';
  titleEl.textContent = '灵感便签';

  const sizeInfo = document.createElement('span');
  sizeInfo.className = 'memo-size-info hide-when-narrow tabular-nums';

  titleGroup.append(titleEl, sizeInfo);

  const headerControls = document.createElement('div');
  headerControls.className = 'memo-header-controls';

  const savedIndicator = document.createElement('span');
  savedIndicator.className = 'memo-saved-indicator is-saved btn-nowrap';
  savedIndicator.setAttribute('role', 'status');
  savedIndicator.setAttribute('aria-live', 'off');
  savedIndicator.textContent = '已保存';

  headerControls.append(savedIndicator);
  header.append(titleGroup, headerControls);

  // Subtle Micro-Toolbar
  const textareaId = `${widgetUid}-textarea`;
  const toolbar = document.createElement('div');
  toolbar.className = 'memo-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '便签快捷工具');
  toolbar.setAttribute('aria-controls', textareaId);
  toolbar.setAttribute('focusgroup', 'toolbar wrap');

  const toolGroup = document.createElement('div');
  toolGroup.className = 'memo-toolbar-group';
  toolGroup.setAttribute('role', 'group');
  toolGroup.setAttribute('aria-label', '格式与复制');

  const taskToolBtn = document.createElement('button');
  taskToolBtn.type = 'button';
  taskToolBtn.className = 'memo-tool-btn memo-tool-task btn-nowrap';
  taskToolBtn.textContent = '+ 待办';
  taskToolBtn.title = '插入任务项 (- [ ] )';
  taskToolBtn.setAttribute('aria-label', '插入待办项');

  const boldToolBtn = document.createElement('button');
  boldToolBtn.type = 'button';
  boldToolBtn.className = 'memo-tool-btn memo-tool-bold btn-nowrap';
  boldToolBtn.textContent = 'B';
  boldToolBtn.title = '加粗 (**文字**, Ctrl+B)';
  boldToolBtn.setAttribute('aria-label', '加粗');

  const italicToolBtn = document.createElement('button');
  italicToolBtn.type = 'button';
  italicToolBtn.className = 'memo-tool-btn memo-tool-italic btn-nowrap';
  italicToolBtn.textContent = 'I';
  italicToolBtn.title = '斜体 (*文字*, Ctrl+I)';
  italicToolBtn.setAttribute('aria-label', '斜体');

  const copyToolBtn = document.createElement('button');
  copyToolBtn.type = 'button';
  copyToolBtn.className = 'memo-tool-btn memo-tool-copy btn-nowrap';
  copyToolBtn.textContent = '复制';
  copyToolBtn.title = '复制 Markdown 全文';
  copyToolBtn.setAttribute('aria-label', '复制 Markdown 全文');

  const exportToolBtn = document.createElement('button');
  exportToolBtn.type = 'button';
  exportToolBtn.className = 'memo-tool-btn memo-tool-export btn-nowrap';
  exportToolBtn.textContent = '导出';
  exportToolBtn.title = '导出为 .md 文件';
  exportToolBtn.setAttribute('aria-label', '导出 Markdown 文件');

  toolGroup.append(taskToolBtn, boldToolBtn, italicToolBtn, copyToolBtn, exportToolBtn);

  const toolbarMeta = document.createElement('div');
  toolbarMeta.className = 'memo-toolbar-right';

  const modeBtn = document.createElement('button');
  modeBtn.type = 'button';
  modeBtn.className = 'memo-mode-btn btn-nowrap';
  modeBtn.title = '切换预览与编辑 (Ctrl/⌘ + Enter)';

  toolbarMeta.append(modeBtn);
  toolbar.append(toolGroup, toolbarMeta);

  // Non-destructive cross-tab conflict banner
  const conflictBanner = document.createElement('div');
  conflictBanner.className = 'memo-conflict-banner';
  conflictBanner.hidden = true;

  const conflictMsg = document.createElement('span');
  conflictMsg.className = 'memo-conflict-msg';
  conflictMsg.textContent = '其他标签页已更新便签';

  const conflictActions = document.createElement('div');
  conflictActions.className = 'memo-conflict-actions';

  const btnLoadLatest = document.createElement('button');
  btnLoadLatest.type = 'button';
  btnLoadLatest.className = 'memo-conflict-btn is-primary btn-nowrap';
  btnLoadLatest.textContent = '载入最新';

  const btnKeepCurrent = document.createElement('button');
  btnKeepCurrent.type = 'button';
  btnKeepCurrent.className = 'memo-conflict-btn btn-nowrap';
  btnKeepCurrent.textContent = '保留当前';

  conflictActions.append(btnLoadLatest, btnKeepCurrent);
  conflictBanner.append(conflictMsg, conflictActions);

  // Paper-light Editor
  const editorWrap = document.createElement('div');
  editorWrap.className = 'memo-editor-wrap';

  const textareaLabel = document.createElement('label');
  textareaLabel.htmlFor = textareaId;
  textareaLabel.className = 'visually-hidden';
  textareaLabel.textContent = 'Markdown 灵感便签正文（Tab 缩进，Esc 退出编辑）';

  const textarea = document.createElement('textarea');
  textarea.id = textareaId;
  textarea.className = 'memo-textarea grid-widget-scroll';
  textarea.placeholder = '写下灵感、待办 (- [ ] 项目) 或 Markdown 笔记…（Ctrl+B/I · Tab 缩进 · Esc 退出）';
  textarea.spellcheck = false;
  textarea.value = localDraft;

  editorWrap.append(textareaLabel, textarea);

  // Preview pane (double-click switches straight to edit mode)
  const previewEl = document.createElement('div');
  previewEl.className = 'memo-preview grid-widget-scroll';
  previewEl.title = '双击切回编辑';
  previewEl.hidden = true;

  root.append(header, toolbar, conflictBanner, editorWrap, previewEl);
  containerEl.replaceChildren(root);

  // Toolbar roving-tabindex fallback when native focusgroup is unsupported
  const toolbarButtons = [taskToolBtn, boldToolBtn, italicToolBtn, copyToolBtn, exportToolBtn, modeBtn];
  if (typeof HTMLElement !== 'undefined' && !('focusGroup' in HTMLElement.prototype)) {
    toolbarButtons.forEach((b, idx) => {
      b.tabIndex = idx === 0 ? 0 : -1;
    });
    toolbar.addEventListener('focusin', (e) => {
      const target = e.target;
      if (toolbarButtons.includes(target)) {
        toolbarButtons.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    });
    toolbar.addEventListener('keydown', (e) => {
      const idx = toolbarButtons.indexOf(document.activeElement);
      if (idx < 0) return;
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % toolbarButtons.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + toolbarButtons.length) % toolbarButtons.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = toolbarButtons.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        toolbarButtons[nextIdx].focus();
      }
    });
  }

  function setSavedState(state) {
    const isSaving = state === 'saving';
    savedIndicator.textContent = isSaving ? '保存中…' : '已保存';
    savedIndicator.classList.toggle('is-saving', isSaving);
    savedIndicator.classList.toggle('is-saved', !isSaving);
  }

  function updateSizeIndicator() {
    const bytes = utf8ByteLength(localDraft);
    const kb = (bytes / 1024).toFixed(1);
    sizeInfo.textContent = bytes > 1024 ? `${kb} / 32 KB` : `${localDraft.length} 字`;
    sizeInfo.classList.toggle('is-near-limit', bytes >= MAX_MEMO_BYTES * 0.85);
  }

  function flushSave() {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!hasUnsavedLocal && localDraft === lastSavedContent) {
      setSavedState('saved');
      return;
    }
    const clamped = clampToMaxBytes(localDraft);
    localDraft = clamped.text;
    lastSavedContent = localDraft;
    hasUnsavedLocal = false;
    store.updateSlice('userData.memo', (prev) => ({
      ...(prev && typeof prev === 'object' ? prev : {}),
      content: localDraft,
      previewMode,
    }));
    setSavedState('saved');
  }

  function scheduleSave() {
    hasUnsavedLocal = true;
    setSavedState('saving');
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      if (!destroyed && !isComposing) {
        flushSave();
      }
    }, SAVE_DEBOUNCE_MS);
  }

  function persistPreviewMode(nextPreview, { focusEditor = false } = {}) {
    if (hasUnsavedLocal) flushSave();
    previewMode = Boolean(nextPreview);
    syncViewMode();
    store.updateSlice('userData.memo', (prev) => ({
      ...(prev && typeof prev === 'object' ? prev : {}),
      content: localDraft,
      previewMode,
    }));
    if (focusEditor && !previewMode) {
      textarea.focus();
    }
  }

  function ensureEditModeForTool() {
    if (previewMode) {
      persistPreviewMode(false, { focusEditor: true });
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    }
  }

  function applyTextareaMutation(nextVal, nextSelStart, nextSelEnd = nextSelStart) {
    const { text, truncated } = clampToMaxBytes(nextVal, MAX_MEMO_BYTES);
    textarea.value = text;
    if (truncated) {
      showToast('便签正文已达 32 KB 上限');
    }
    const maxPos = text.length;
    const s = Math.max(0, Math.min(nextSelStart, maxPos));
    const e = Math.max(s, Math.min(nextSelEnd, maxPos));
    textarea.focus();
    textarea.setSelectionRange(s, e);
    localDraft = text;
    updateSizeIndicator();
    scheduleSave();
  }

  function handleTaskToggle(lineIdx, checked) {
    const normalized = localDraft.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    if (lineIdx < 0 || lineIdx >= lines.length) return;
    lines[lineIdx] = lines[lineIdx].replace(
      /^(\s*[-*+]\s+\[)[ xX](\]\s+)/,
      `$1${checked ? 'x' : ' '}$2`
    );
    localDraft = lines.join('\n');
    textarea.value = localDraft;
    hasUnsavedLocal = true;
    flushSave();
    renderPreview();
    updateSizeIndicator();
    announceStatus(checked ? '已勾选便签任务项' : '已取消勾选便签任务项');
  }

  function renderPreview() {
    previewEl.replaceChildren(
      renderSafeMarkdown(localDraft, { onToggleTask: handleTaskToggle })
    );
  }

  function syncViewMode() {
    root.dataset.mode = previewMode ? 'preview' : 'edit';
    modeBtn.textContent = previewMode ? '编辑' : '预览';
    modeBtn.setAttribute('aria-pressed', previewMode ? 'true' : 'false');
    editorWrap.hidden = previewMode;
    previewEl.hidden = !previewMode;
    if (previewMode) {
      renderPreview();
    }
    updateSizeIndicator();
  }

  // Toolbar: + 待办 (insert `- [ ] `)
  taskToolBtn.addEventListener('click', () => {
    ensureEditModeForTool();
    const val = textarea.value;
    const start = textarea.selectionStart ?? val.length;
    const end = textarea.selectionEnd ?? start;
    const lineStart = val.lastIndexOf('\n', start - 1) + 1;
    const lineEndIdx = val.indexOf('\n', end);
    const lineEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
    const currentLine = val.slice(lineStart, lineEnd);

    let nextVal;
    let caret;
    if (!currentLine.trim()) {
      // Insert right at start of empty current line
      const prefix = '- [ ] ';
      nextVal = val.slice(0, lineStart) + prefix + val.slice(lineEnd);
      caret = lineStart + prefix.length;
    } else if (/^\s*[-*+]\s+\[[ xX]\]\s/.test(currentLine)) {
      // Already on a task line -> append a fresh task on the next line
      const insert = '\n- [ ] ';
      nextVal = val.slice(0, lineEnd) + insert + val.slice(lineEnd);
      caret = lineEnd + insert.length;
    } else {
      // Prefix current line with `- [ ] `
      const indentMatch = currentLine.match(/^([ \t]*)/);
      const indent = indentMatch ? indentMatch[1] : '';
      const rest = currentLine.slice(indent.length);
      const prefix = `${indent}- [ ] `;
      nextVal = val.slice(0, lineStart) + prefix + rest + val.slice(lineEnd);
      caret = lineStart + prefix.length + rest.length;
    }
    applyTextareaMutation(nextVal, caret);
  });

  function wrapSelection(marker, placeholder) {
    ensureEditModeForTool();
    const val = textarea.value;
    const start = textarea.selectionStart ?? val.length;
    const end = textarea.selectionEnd ?? start;
    const selected = val.slice(start, end);
    const mLen = marker.length;

    const isExactMarkerAround = (s, e) => {
      if (s < mLen || e + mLen > val.length) return false;
      if (val.slice(s - mLen, s) !== marker || val.slice(e, e + mLen) !== marker) return false;
      if (marker === '*') {
        const beforeTwo = s >= 2 && val.slice(s - 2, s) === '**';
        const afterTwo = e + 2 <= val.length && val.slice(e, e + 2) === '**';
        const beforeThree = s >= 3 && val.slice(s - 3, s) === '***';
        const afterThree = e + 3 <= val.length && val.slice(e, e + 3) === '***';
        if (beforeTwo && afterTwo && !(beforeThree && afterThree)) return false;
      }
      return true;
    };

    if (selected) {
      const innerWrapped =
        selected.length > mLen * 2 &&
        selected.startsWith(marker) &&
        selected.endsWith(marker) &&
        (marker !== '*' || !(selected.startsWith('**') && selected.endsWith('**') && !selected.startsWith('***')));
      if (innerWrapped) {
        const inner = selected.slice(mLen, -mLen);
        const nextVal = val.slice(0, start) + inner + val.slice(end);
        applyTextareaMutation(nextVal, start, start + inner.length);
      } else if (isExactMarkerAround(start, end)) {
        const nextVal = val.slice(0, start - mLen) + selected + val.slice(end + mLen);
        applyTextareaMutation(nextVal, start - mLen, end - mLen);
      } else {
        const wrapped = `${marker}${selected}${marker}`;
        const nextVal = val.slice(0, start) + wrapped + val.slice(end);
        applyTextareaMutation(nextVal, start + mLen, end + mLen);
      }
    } else {
      const nextVal = val.slice(0, start) + `${marker}${placeholder}${marker}` + val.slice(end);
      applyTextareaMutation(nextVal, start + mLen, start + mLen + placeholder.length);
    }
  }

  // Toolbar: B (wrap or unwrap **bold**)
  boldToolBtn.addEventListener('click', () => {
    wrapSelection('**', '粗体');
  });

  // Toolbar: I (wrap or unwrap *italic*)
  italicToolBtn.addEventListener('click', () => {
    wrapSelection('*', '斜体');
  });

  // Toolbar: 复制 (copy markdown to clipboard with toast)
  copyToolBtn.addEventListener('click', async () => {
    const content = localDraft;
    if (!content.trim()) {
      showToast('便签暂无内容可复制');
      announceStatus('便签为空，暂无内容可复制');
      return;
    }
    const ok = await copyTextToClipboard(content);
    if (copyResetTimer !== null) {
      window.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    if (ok) {
      copyToolBtn.setAttribute('data-copied', 'true');
      copyToolBtn.textContent = '已复制';
      showToast('已复制便签 Markdown 内容 📋');
      announceStatus('已复制便签内容到剪贴板');
      copyResetTimer = window.setTimeout(() => {
        copyResetTimer = null;
        if (!destroyed) {
          copyToolBtn.removeAttribute('data-copied');
          copyToolBtn.textContent = '复制';
        }
      }, 1800);
    } else {
      showToast('复制失败，请手动选中复制');
      announceStatus('复制失败');
    }
  });

  // Toolbar: 导出 .md (download markdown file)
  exportToolBtn.addEventListener('click', () => {
    const content = localDraft;
    if (!content.trim()) {
      showToast('便签暂无内容可导出');
      announceStatus('便签为空，暂无内容可导出');
      return;
    }
    try {
      const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = getShanghaiDateKey(new Date());
      a.href = url;
      a.download = `xiaosonglu-memo-${stamp}.md`;
      a.style.display = 'none';
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`已导出 ${a.download} 📄`);
      announceStatus('已导出 Markdown 便签文件');
    } catch {
      showToast('导出失败，请重试');
      announceStatus('导出失败');
    }
  });

  modeBtn.addEventListener('click', () => {
    persistPreviewMode(!previewMode, { focusEditor: true });
  });

  // Double-click preview pane (excluding checkboxes & links) -> back to edit mode
  previewEl.addEventListener('dblclick', (e) => {
    const target = e.target;
    if (
      target &&
      typeof target.closest === 'function' &&
      target.closest('input, label.md-task-label, a, button')
    ) {
      return;
    }
    persistPreviewMode(false, { focusEditor: true });
  });

  textarea.addEventListener('compositionstart', () => {
    isComposing = true;
  });

  textarea.addEventListener('compositionend', () => {
    isComposing = false;
    handleInput();
  });

  function handleInput() {
    const raw = textarea.value;
    const { text, truncated } = clampToMaxBytes(raw, MAX_MEMO_BYTES);
    if (truncated) {
      textarea.value = text;
      showToast('便签正文已达 32 KB 上限');
    }
    localDraft = text;
    updateSizeIndicator();
    if (!isComposing) {
      scheduleSave();
    } else {
      hasUnsavedLocal = true;
      setSavedState('saving');
    }
  }

  textarea.addEventListener('input', handleInput);

  textarea.addEventListener('blur', () => {
    if (!isComposing && hasUnsavedLocal) {
      flushSave();
    }
  });

  textarea.addEventListener('keydown', (e) => {
    // Ctrl/Cmd + B (Bold) & Ctrl/Cmd + I (Italic) markdown wrapping shortcuts
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      const lowerKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';
      if (lowerKey === 'b') {
        if (isImeComposing(e) || isComposing) return;
        e.preventDefault();
        wrapSelection('**', '粗体');
        return;
      }
      if (lowerKey === 'i') {
        if (isImeComposing(e) || isComposing) return;
        e.preventDefault();
        wrapSelection('*', '斜体');
        return;
      }
    }

    // Ctrl/Cmd + Enter toggles preview
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      if (isImeComposing(e) || isComposing) return;
      e.preventDefault();
      persistPreviewMode(!previewMode, { focusEditor: true });
      return;
    }

    // Escape blurs cleanly (WCAG keyboard escape hatch for Tab capture)
    if (e.key === 'Escape') {
      if (isImeComposing(e) || isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      textarea.blur();
      return;
    }

    // Tab inserts 2 spaces (Shift+Tab outdents) without losing focus
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (isImeComposing(e) || isComposing) return;
      e.preventDefault();
      const val = textarea.value;
      const start = textarea.selectionStart ?? 0;
      const end = textarea.selectionEnd ?? start;

      if (!e.shiftKey) {
        if (start === end || !val.slice(start, end).includes('\n')) {
          const nextVal = val.slice(0, start) + '  ' + val.slice(end);
          applyTextareaMutation(nextVal, start + 2);
        } else {
          // Multi-line indent
          const blockStart = val.lastIndexOf('\n', start - 1) + 1;
          const block = val.slice(blockStart, end);
          const indented = block.replace(/^/gm, '  ');
          const addedLines = block.split('\n').length;
          const nextVal = val.slice(0, blockStart) + indented + val.slice(end);
          applyTextareaMutation(nextVal, start + 2, end + addedLines * 2);
        }
      } else {
        // Shift+Tab outdent up to 2 spaces on selected line(s)
        const blockStart = val.lastIndexOf('\n', start - 1) + 1;
        const block = val.slice(blockStart, end);
        const lines = block.split('\n');
        let removedFirst = 0;
        let removedTotal = 0;
        const outdented = lines
          .map((ln, idx) => {
            const m = ln.match(/^(  | |\t)/);
            if (!m) return ln;
            const len = m[1].length;
            if (idx === 0) removedFirst = len;
            removedTotal += len;
            return ln.slice(len);
          })
          .join('\n');
        if (removedTotal > 0) {
          const nextVal = val.slice(0, blockStart) + outdented + val.slice(end);
          const nextStart = Math.max(blockStart, start - removedFirst);
          const nextEnd = Math.max(nextStart, end - removedTotal);
          applyTextareaMutation(nextVal, nextStart, nextEnd);
        }
      }
      return;
    }

    // Enter smart list continuation (- [ ] / - [x] / - / 1.) + exit on empty bullet
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (isImeComposing(e) || isComposing) return;
      const val = textarea.value;
      const start = textarea.selectionStart ?? 0;
      const end = textarea.selectionEnd ?? start;
      if (start !== end) return;

      const lineStart = val.lastIndexOf('\n', start - 1) + 1;
      const beforeCursor = val.slice(lineStart, start);
      const lineEndIdx = val.indexOf('\n', start);
      const afterCursor = val.slice(start, lineEndIdx === -1 ? val.length : lineEndIdx);

      // 1) Task list: - [ ] foo / - [x] foo
      const taskMatch = beforeCursor.match(/^([ \t]*)([-*+])\s+\[[ xX]\]\s(.*)$/);
      if (taskMatch) {
        e.preventDefault();
        const [, indent, bullet, body] = taskMatch;
        if (!body.trim() && !afterCursor.trim()) {
          // Empty task item -> exit list by clearing bullet prefix
          const nextVal = val.slice(0, lineStart) + val.slice(start);
          applyTextareaMutation(nextVal, lineStart);
        } else {
          const continuation = `\n${indent}${bullet} [ ] `;
          const nextVal = val.slice(0, start) + continuation + val.slice(end);
          applyTextareaMutation(nextVal, start + continuation.length);
        }
        return;
      }

      // 2) Unordered list: - foo / * foo / + foo
      const ulMatch = beforeCursor.match(/^([ \t]*)([-*+])\s(.*)$/);
      if (ulMatch) {
        e.preventDefault();
        const [, indent, bullet, body] = ulMatch;
        if (!body.trim() && !afterCursor.trim()) {
          const nextVal = val.slice(0, lineStart) + val.slice(start);
          applyTextareaMutation(nextVal, lineStart);
        } else {
          const continuation = `\n${indent}${bullet} `;
          const nextVal = val.slice(0, start) + continuation + val.slice(end);
          applyTextareaMutation(nextVal, start + continuation.length);
        }
        return;
      }

      // 3) Ordered list: 1. foo
      const olMatch = beforeCursor.match(/^([ \t]*)(\d+)\.\s(.*)$/);
      if (olMatch) {
        e.preventDefault();
        const [, indent, numStr, body] = olMatch;
        if (!body.trim() && !afterCursor.trim()) {
          const nextVal = val.slice(0, lineStart) + val.slice(start);
          applyTextareaMutation(nextVal, lineStart);
        } else {
          const nextNum = Number(numStr) + 1;
          const continuation = `\n${indent}${nextNum}. `;
          const nextVal = val.slice(0, start) + continuation + val.slice(end);
          applyTextareaMutation(nextVal, start + continuation.length);
        }
      }
    }
  });

  btnLoadLatest.addEventListener('click', () => {
    if (pendingRemoteContent !== null) {
      localDraft = pendingRemoteContent;
      lastSavedContent = pendingRemoteContent;
      textarea.value = localDraft;
      pendingRemoteContent = null;
      hasUnsavedLocal = false;
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer);
        saveTimer = null;
      }
      conflictBanner.hidden = true;
      setSavedState('saved');
      if (previewMode) renderPreview();
      updateSizeIndicator();
      announceStatus('已载入其他标签页的最新便签内容');
    }
  });

  btnKeepCurrent.addEventListener('click', () => {
    pendingRemoteContent = null;
    conflictBanner.hidden = true;
    hasUnsavedLocal = true;
    flushSave();
    announceStatus('已保留当前便签内容');
  });

  syncViewMode();
  setSavedState('saved');

  return {
    update(state) {
      if (destroyed) return;
      const remoteMemo = state?.userData?.memo || {};
      const remoteContent = typeof remoteMemo.content === 'string' ? remoteMemo.content : '';
      const remotePreview = Boolean(remoteMemo.previewMode);

      if (remoteContent !== lastSavedContent) {
        const isEditingFocused =
          document.activeElement === textarea || isComposing || hasUnsavedLocal;
        if (isEditingFocused && remoteContent !== localDraft) {
          // Non-destructive protection: never overwrite active cursor or IME composition
          pendingRemoteContent = remoteContent;
          conflictBanner.hidden = false;
        } else {
          localDraft = remoteContent;
          lastSavedContent = remoteContent;
          pendingRemoteContent = null;
          conflictBanner.hidden = true;
          if (textarea.value !== remoteContent) {
            textarea.value = remoteContent;
          }
          if (previewMode !== remotePreview && document.activeElement !== textarea) {
            previewMode = remotePreview;
          }
          setSavedState('saved');
          syncViewMode();
        }
      } else if (previewMode !== remotePreview && document.activeElement !== textarea) {
        previewMode = remotePreview;
        syncViewMode();
      }
    },
    destroy() {
      destroyed = true;
      if (hasUnsavedLocal) {
        flushSave();
      }
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer);
        saveTimer = null;
      }
      if (copyResetTimer !== null) {
        window.clearTimeout(copyResetTimer);
        copyResetTimer = null;
      }
      containerEl.replaceChildren();
    },
  };
}
