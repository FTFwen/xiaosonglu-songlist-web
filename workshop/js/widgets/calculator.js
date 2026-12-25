/**
 * workshop/js/widgets/calculator.js
 * Suite 5: 轻量速算器
 * - 导出安全递归下降表达式求值器 evaluateExpression(expr)（零动态代码执行）
 * - 内置 Number(val.toPrecision(12)) 消除 IEEE-754 浮点尾差
 * - 紧凑键盘矩阵 + 可点击复制结果的历史算式列表
 */

import { isImeComposing, showToast, announceStatus } from '#core/dialog-utils';

const MAX_EXPR_LENGTH = 200;
const MAX_RECURSION_DEPTH = 64;
const MAX_HISTORY = 12;
const HISTORY_SESSION_KEY = 'xsl_calc_history_v2';

function loadSessionHistory() {
  try {
    if (typeof sessionStorage === 'undefined') return [];
    const raw = sessionStorage.getItem(HISTORY_SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((h) => h && typeof h.expr === 'string' && typeof h.result === 'string' && h.expr.trim())
      .slice(0, MAX_HISTORY)
      .map((h) => ({ expr: h.expr.slice(0, MAX_EXPR_LENGTH), result: h.result.slice(0, 64) }));
  } catch {
    return [];
  }
}

function saveSessionHistory(items) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(HISTORY_SESSION_KEY, JSON.stringify(items.slice(0, MAX_HISTORY)));
  } catch {
    // Ignore storage restriction
  }
}

function normalizeExpr(raw) {
  return String(raw || '')
    .trim()
    .replace(/[×xX＊]/g, '*')
    .replace(/[÷／]/g, '/')
    .replace(/[−－–—]/g, '-')
    .replace(/[＋]/g, '+')
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[％]/g, '%')
    .replace(/[，,]/g, '');
}

function tokenize(input) {
  const tokens = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Number literal (integer / decimal / optional scientific notation)
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < len && input[i + 1] >= '0' && input[i + 1] <= '9')) {
      let start = i;
      let hasDot = false;
      while (i < len) {
        const c = input[i];
        if (c >= '0' && c <= '9') {
          i += 1;
        } else if (c === '.' && !hasDot) {
          hasDot = true;
          i += 1;
        } else {
          break;
        }
      }
      if (i < len && (input[i] === 'e' || input[i] === 'E')) {
        let expIdx = i + 1;
        if (expIdx < len && (input[expIdx] === '+' || input[expIdx] === '-')) expIdx += 1;
        if (expIdx < len && input[expIdx] >= '0' && input[expIdx] <= '9') {
          i = expIdx;
          while (i < len && input[i] >= '0' && input[i] <= '9') i += 1;
        }
      }
      const num = Number(input.slice(start, i));
      if (!Number.isFinite(num)) return null;
      tokens.push({ type: 'num', value: num });
      continue;
    }

    if ('+-*/^%()'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    // Reject any unknown character (identifiers, quotes, etc.)
    return null;
  }

  return tokens;
}

/**
 * Insert implicit multiplication tokens for `5(2+3)`, `(2)(3)`, and `(2+3)4`.
 */
function insertImplicitMultiplication(rawTokens) {
  const out = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const cur = rawTokens[i];
    if (i > 0) {
      const prev = rawTokens[i - 1];
      const prevEndsValue = prev.type === 'num' || (prev.type === 'op' && prev.value === ')');
      const curStartsParen = cur.type === 'op' && cur.value === '(';
      const curIsNumAfterParen = prev.type === 'op' && prev.value === ')' && cur.type === 'num';
      if ((prevEndsValue && curStartsParen) || curIsNumAfterParen) {
        out.push({ type: 'op', value: '*' });
      }
    }
    out.push(cur);
  }
  return out;
}

/**
 * Pure safe recursive-descent arithmetic expression evaluator.
 * Zero dynamic code execution. Cleans floating point artifacts with Number(val.toPrecision(12)).
 * Supports implicit multiplication (`5(2+3)`, `(2)(3)`).
 * @param {string} expr
 * @returns {number | null}
 */
export function evaluateExpression(expr) {
  const normalized = normalizeExpr(expr);
  if (!normalized || normalized.length > MAX_EXPR_LENGTH) return null;

  const rawTokens = tokenize(normalized);
  if (!rawTokens || rawTokens.length === 0) return null;
  const tokens = insertImplicitMultiplication(rawTokens);

  let pos = 0;
  let depth = 0;

  function peek() {
    return pos < tokens.length ? tokens[pos] : null;
  }

  function consume() {
    const t = tokens[pos];
    pos += 1;
    return t;
  }

  function parseExpression() {
    let left = parseTerm();
    if (left === null) return null;

    while (true) {
      const t = peek();
      if (!t || t.type !== 'op' || (t.value !== '+' && t.value !== '-')) break;
      consume();
      const right = parseTerm();
      if (right === null) return null;
      left = t.value === '+' ? left + right : left - right;
      if (!Number.isFinite(left)) return null;
    }
    return left;
  }

  function parseTerm() {
    let left = parseUnary();
    if (left === null) return null;

    while (true) {
      const t = peek();
      if (!t || t.type !== 'op') break;
      if (t.value === '*' || t.value === '/') {
        consume();
        const right = parseUnary();
        if (right === null) return null;
        if (t.value === '/') {
          if (right === 0) return null;
          left /= right;
        } else {
          left *= right;
        }
        if (!Number.isFinite(left)) return null;
      } else if (t.value === '%') {
        // Binary modulo only if followed by a value start; postfix percentage was handled in parsePostfix
        const next = tokens[pos + 1];
        const nextIsValue =
          next && (next.type === 'num' || (next.type === 'op' && (next.value === '(' || next.value === '+' || next.value === '-')));
        if (!nextIsValue) break;
        consume();
        const right = parseUnary();
        if (right === null || right === 0) return null;
        left %= right;
        if (!Number.isFinite(left)) return null;
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary() {
    const t = peek();
    if (t && t.type === 'op' && (t.value === '+' || t.value === '-')) {
      consume();
      depth += 1;
      if (depth > MAX_RECURSION_DEPTH) return null;
      const val = parseUnary();
      depth -= 1;
      if (val === null) return null;
      return t.value === '-' ? -val : val;
    }
    return parsePower();
  }

  function parsePower() {
    let base = parsePostfix();
    if (base === null) return null;

    const t = peek();
    if (t && t.type === 'op' && t.value === '^') {
      consume();
      depth += 1;
      if (depth > MAX_RECURSION_DEPTH) return null;
      const exp = parseUnary();
      depth -= 1;
      if (exp === null) return null;
      const out = Math.pow(base, exp);
      if (!Number.isFinite(out)) return null;
      base = out;
    }
    return base;
  }

  function parsePostfix() {
    let val = parsePrimary();
    if (val === null) return null;

    while (true) {
      const t = peek();
      if (!t || t.type !== 'op' || t.value !== '%') break;
      const next = tokens[pos + 1];
      // Treat % as postfix percentage (/ 100) when at end or followed by operator / ')' / another '%'
      const nextIsValue =
        next && (next.type === 'num' || (next.type === 'op' && next.value === '('));
      if (nextIsValue) break;
      consume();
      val /= 100;
      if (!Number.isFinite(val)) return null;
    }
    return val;
  }

  function parsePrimary() {
    const t = peek();
    if (!t) return null;

    if (t.type === 'num') {
      consume();
      return t.value;
    }

    if (t.type === 'op' && t.value === '(') {
      consume();
      depth += 1;
      if (depth > MAX_RECURSION_DEPTH) return null;
      const val = parseExpression();
      depth -= 1;
      if (val === null) return null;
      const closing = peek();
      if (!closing || closing.type !== 'op' || closing.value !== ')') return null;
      consume();
      return val;
    }

    return null;
  }

  const raw = parseExpression();
  if (raw === null || pos !== tokens.length || !Number.isFinite(raw)) {
    return null;
  }

  const cleaned = Number(raw.toPrecision(12));
  return Object.is(cleaned, -0) ? 0 : cleaned;
}

export function formatCalcResult(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '';
  if (Math.abs(val) >= 1e12 || (val !== 0 && Math.abs(val) < 1e-7)) {
    return val.toExponential(6).replace(/\.?0+e/, 'e');
  }
  return String(val);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createCopyIcon(className = 'icon-svg calc-copy-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M8 3a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-2v-2h2V3h-9v2H8V3zM5 7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2H5zm0 2h9v10H5V9z'
  );
  svg.appendChild(path);
  return svg;
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  const previousFocus = typeof document !== 'undefined' ? document.activeElement : null;
  try {
    const tmp = document.createElement('textarea');
    tmp.value = text;
    tmp.setAttribute('readonly', '');
    tmp.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(tmp);
    tmp.select();
    const ok = document.execCommand('copy');
    tmp.remove();
    previousFocus?.focus?.({ preventScroll: true });
    return ok;
  } catch {
    previousFocus?.focus?.({ preventScroll: true });
    return false;
  }
}

function smartNextParen(expr) {
  let openCount = 0;
  let closeCount = 0;
  for (const ch of expr) {
    if (ch === '(' || ch === '（') openCount += 1;
    else if (ch === ')' || ch === '）') closeCount += 1;
  }
  const trimmed = expr.trim();
  const last = trimmed.slice(-1);
  if (openCount > closeCount && /[0-9)%）]/.test(last)) {
    return ')';
  }
  return '(';
}

// 5x4 keypad grid with semantic classes (.is-clear, .is-op, .is-fn, .is-eq)
const KEYPAD_ROWS = [
  [
    { label: 'C', action: 'clear', kind: 'clear', aria: '清空' },
    { label: '⌫', action: 'back', kind: 'fn', aria: '退格' },
    { label: '()', action: 'paren', kind: 'fn', aria: '智能括号' },
    { label: '÷', value: '÷', kind: 'op', aria: '除以' },
  ],
  [
    { label: '7', value: '7' },
    { label: '8', value: '8' },
    { label: '9', value: '9' },
    { label: '×', value: '×', kind: 'op', aria: '乘以' },
  ],
  [
    { label: '4', value: '4' },
    { label: '5', value: '5' },
    { label: '6', value: '6' },
    { label: '−', value: '-', kind: 'op', aria: '减去' },
  ],
  [
    { label: '1', value: '1' },
    { label: '2', value: '2' },
    { label: '3', value: '3' },
    { label: '+', value: '+', kind: 'op', aria: '加上' },
  ],
  [
    { label: '%', value: '%', kind: 'fn', aria: '百分号' },
    { label: '0', value: '0' },
    { label: '.', value: '.', aria: '小数点' },
    { label: '=', action: 'eval', kind: 'eq', aria: '计算结果' },
  ],
];

export function mount(containerEl, ctx = {}) {
  const widgetUid = ctx.widgetId || 'calc-w';
  let history = loadSessionHistory();
  let currentLiveResult = '';
  let justEvaluated = false;
  let lastSelStart = 0;
  let lastSelEnd = 0;
  let hasSavedSelection = false;
  let destroyed = false;

  const root = document.createElement('section');
  root.className = 'widget-calculator';
  root.tabIndex = -1;
  root.setAttribute('aria-label', '轻量速算器');

  // Display area
  const displayWrap = document.createElement('div');
  displayWrap.className = 'calc-display';

  const inputId = `${widgetUid}-expr`;
  const inputLabel = document.createElement('label');
  inputLabel.htmlFor = inputId;
  inputLabel.className = 'visually-hidden';
  inputLabel.textContent = '输入数学算式';

  const exprInput = document.createElement('input');
  exprInput.type = 'text';
  exprInput.id = inputId;
  exprInput.className = 'calc-expr-input tabular-nums';
  exprInput.placeholder = '0';
  exprInput.maxLength = MAX_EXPR_LENGTH;
  exprInput.autocomplete = 'off';
  exprInput.inputMode = 'decimal';

  const recordSelection = () => {
    lastSelStart = exprInput.selectionStart ?? exprInput.value.length;
    lastSelEnd = exprInput.selectionEnd ?? lastSelStart;
    hasSavedSelection = true;
  };

  exprInput.addEventListener('select', recordSelection);
  exprInput.addEventListener('keyup', recordSelection);
  exprInput.addEventListener('mouseup', recordSelection);
  exprInput.addEventListener('pointerdown', () => {
    justEvaluated = false;
  });

  const previewRow = document.createElement('div');
  previewRow.className = 'calc-preview-row';

  const previewCopyBtn = document.createElement('button');
  previewCopyBtn.type = 'button';
  previewCopyBtn.className = 'calc-preview-btn tabular-nums';
  previewCopyBtn.setAttribute('aria-label', '点击复制实时计算结果');
  previewCopyBtn.title = '点击复制结果';

  const previewOut = document.createElement('output');
  previewOut.className = 'calc-preview-output tabular-nums';
  previewOut.htmlFor = inputId;
  previewOut.textContent = '';

  const previewCopyHint = document.createElement('span');
  previewCopyHint.className = 'calc-copy-hint';
  previewCopyHint.setAttribute('aria-hidden', 'true');
  previewCopyHint.append(createCopyIcon('icon-svg calc-copy-svg'), document.createTextNode('复制'));

  previewCopyBtn.append(previewOut, previewCopyHint);
  previewCopyBtn.addEventListener('click', async () => {
    if (!currentLiveResult) return;
    const ok = await copyText(currentLiveResult);
    showToast(ok ? `已复制结果：${currentLiveResult}` : `结果：${currentLiveResult}`);
    announceStatus(`已复制计算结果 ${currentLiveResult}`);
  });

  previewRow.append(previewCopyBtn);
  displayWrap.append(inputLabel, exprInput, previewRow);

  function getSelectionBounds() {
    const len = exprInput.value.length;
    if (document.activeElement === exprInput && typeof exprInput.selectionStart === 'number') {
      return {
        start: Math.max(0, Math.min(exprInput.selectionStart, len)),
        end: Math.max(0, Math.min(exprInput.selectionEnd ?? exprInput.selectionStart, len)),
      };
    }
    if (hasSavedSelection) {
      return {
        start: Math.max(0, Math.min(lastSelStart, len)),
        end: Math.max(0, Math.min(lastSelEnd, len)),
      };
    }
    return { start: len, end: len };
  }

  function setInputValueAndCaret(nextVal, caretPos) {
    const clamped = nextVal.slice(0, MAX_EXPR_LENGTH);
    exprInput.value = clamped;
    const pos = Math.max(0, Math.min(caretPos, clamped.length));
    lastSelStart = pos;
    lastSelEnd = pos;
    hasSavedSelection = true;
    if (document.activeElement === exprInput) {
      try {
        exprInput.setSelectionRange(pos, pos);
      } catch {
        // Ignore
      }
    }
    updateLivePreview();
  }

  function clearExpression({ focus = false } = {}) {
    justEvaluated = false;
    setInputValueAndCaret('', 0);
    if (focus) exprInput.focus();
  }

  function insertAtCursor(token, { isDigitLike = false, isOperator = false } = {}) {
    if (justEvaluated) {
      if (isDigitLike) {
        justEvaluated = false;
        const fresh = token === '.' ? '0.' : token;
        setInputValueAndCaret(fresh, fresh.length);
        return;
      }
      if (isOperator) {
        justEvaluated = false;
        const cur = exprInput.value;
        const next = `${cur}${token}`;
        setInputValueAndCaret(next, next.length);
        return;
      }
      justEvaluated = false;
    }

    const val = exprInput.value;
    const { start, end } = getSelectionBounds();
    if (val.length - (end - start) + token.length > MAX_EXPR_LENGTH) return;
    const nextVal = val.slice(0, start) + token + val.slice(end);
    setInputValueAndCaret(nextVal, start + token.length);
  }

  function backspaceAtCursor() {
    justEvaluated = false;
    const val = exprInput.value;
    const { start, end } = getSelectionBounds();
    if (start !== end) {
      const nextVal = val.slice(0, start) + val.slice(end);
      setInputValueAndCaret(nextVal, start);
    } else if (start > 0) {
      const nextVal = val.slice(0, start - 1) + val.slice(end);
      setInputValueAndCaret(nextVal, start - 1);
    }
  }

  function insertSmartParenAtCursor() {
    if (justEvaluated) {
      justEvaluated = false;
      setInputValueAndCaret('(', 1);
      return;
    }
    const val = exprInput.value;
    const { start } = getSelectionBounds();
    const paren = smartNextParen(val.slice(0, start));
    insertAtCursor(paren);
  }

  // Keypad grid
  const keypad = document.createElement('div');
  keypad.className = 'calc-keypad compact-priority';

  for (const row of KEYPAD_ROWS) {
    for (const key of row) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `calc-key btn-nowrap${key.kind ? ` is-${key.kind}` : ''}`;
      btn.textContent = key.label;
      if (key.aria) btn.setAttribute('aria-label', key.aria);
      btn.addEventListener('click', () => {
        if (key.action === 'clear') {
          clearExpression({ focus: true });
        } else if (key.action === 'back') {
          backspaceAtCursor();
        } else if (key.action === 'paren') {
          insertSmartParenAtCursor();
        } else if (key.action === 'eval') {
          evaluateAndCommit();
        } else if (key.value) {
          const isOp = key.kind === 'op' || key.value === '%';
          const isDigitLike = !isOp && /^[0-9.]$/.test(key.value);
          insertAtCursor(key.value, { isDigitLike, isOperator: isOp });
        }
      });
      keypad.append(btn);
    }
  }

  // History section (click row to refill expression, hover copy button to copy result, plus Clear button)
  const historySection = document.createElement('div');
  historySection.className = 'calc-history-section hide-when-compact';
  historySection.hidden = true;

  const historyHead = document.createElement('div');
  historyHead.className = 'calc-history-head';

  const historyLabel = document.createElement('span');
  historyLabel.className = 'calc-history-label';
  historyLabel.textContent = '历史记录';

  const historyClearBtn = document.createElement('button');
  historyClearBtn.type = 'button';
  historyClearBtn.className = 'calc-history-clear btn-nowrap';
  historyClearBtn.textContent = '清空';
  historyClearBtn.setAttribute('aria-label', '清空计算历史');
  historyClearBtn.addEventListener('click', () => {
    history = [];
    saveSessionHistory(history);
    renderHistory();
    announceStatus('已清空计算历史');
  });

  historyHead.append(historyLabel, historyClearBtn);

  const historyList = document.createElement('ul');
  historyList.className = 'calc-history grid-widget-scroll';
  historyList.setAttribute('role', 'list');
  historyList.setAttribute('aria-label', '计算历史，点击回填算式');

  historySection.append(historyHead, historyList);

  root.append(displayWrap, keypad, historySection);
  containerEl.replaceChildren(root);

  function updateLivePreview() {
    const raw = exprInput.value.trim();
    if (!raw) {
      currentLiveResult = '';
      previewOut.textContent = '';
      previewOut.classList.remove('is-error');
      previewCopyBtn.classList.remove('is-has-result');
      return null;
    }
    const val = evaluateExpression(raw);
    if (val === null) {
      currentLiveResult = '';
      previewOut.textContent = '';
      previewCopyBtn.classList.remove('is-has-result');
      return null;
    }
    const formatted = formatCalcResult(val);
    currentLiveResult = formatted;
    previewOut.textContent = `= ${formatted}`;
    previewOut.classList.remove('is-error');
    previewCopyBtn.classList.add('is-has-result');
    return formatted;
  }

  function renderHistory() {
    historySection.hidden = history.length === 0;
    const frag = document.createDocumentFragment();
    for (const entry of history) {
      const li = document.createElement('li');
      li.className = 'calc-history-item';

      const refillBtn = document.createElement('button');
      refillBtn.type = 'button';
      refillBtn.className = 'calc-history-btn tabular-nums';
      refillBtn.setAttribute('aria-label', `回填算式 ${entry.expr}，结果 ${entry.result}`);
      refillBtn.title = '点击回填算式';

      const exprSpan = document.createElement('span');
      exprSpan.className = 'calc-history-expr';
      exprSpan.textContent = entry.expr;

      const resSpan = document.createElement('span');
      resSpan.className = 'calc-history-res';
      resSpan.textContent = `= ${entry.result}`;

      refillBtn.append(exprSpan, resSpan);
      refillBtn.addEventListener('click', () => {
        justEvaluated = false;
        setInputValueAndCaret(entry.expr, entry.expr.length);
        exprInput.focus();
        announceStatus(`已回填算式 ${entry.expr}`);
      });

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'calc-history-copy-btn';
      copyBtn.setAttribute('aria-label', `复制结果 ${entry.result}`);
      copyBtn.title = `复制结果 ${entry.result}`;
      copyBtn.appendChild(createCopyIcon('icon-svg calc-copy-svg'));
      copyBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const ok = await copyText(entry.result);
        showToast(ok ? `已复制结果：${entry.result}` : `结果：${entry.result}`);
        announceStatus(`已复制计算结果 ${entry.result}`);
      });

      li.append(refillBtn, copyBtn);
      frag.append(li);
    }
    historyList.replaceChildren(frag);
  }

  function evaluateAndCommit() {
    const raw = exprInput.value.trim();
    if (!raw) return;
    const val = evaluateExpression(raw);
    if (val === null) {
      currentLiveResult = '';
      justEvaluated = false;
      previewOut.textContent = '算式无效';
      previewOut.classList.add('is-error');
      previewCopyBtn.classList.remove('is-has-result');
      return;
    }
    const resultStr = formatCalcResult(val);
    history = [{ expr: raw, result: resultStr }, ...history.filter((h) => h.expr !== raw)].slice(0, MAX_HISTORY);
    saveSessionHistory(history);
    exprInput.value = resultStr;
    lastSelStart = resultStr.length;
    lastSelEnd = resultStr.length;
    hasSavedSelection = true;
    justEvaluated = true;
    currentLiveResult = resultStr;
    previewOut.textContent = `= ${resultStr}`;
    previewOut.classList.remove('is-error');
    previewCopyBtn.classList.add('is-has-result');
    renderHistory();
    announceStatus(`计算结果 ${resultStr}`);
  }

  exprInput.addEventListener('input', () => {
    justEvaluated = false;
    recordSelection();
    updateLivePreview();
  });

  exprInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (isImeComposing(e)) return;
      e.preventDefault();
      evaluateAndCommit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      clearExpression();
      return;
    }
    if (e.key === '=' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (isImeComposing(e)) return;
      e.preventDefault();
      evaluateAndCommit();
      return;
    }
    if (justEvaluated && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (/^[0-9.(]$/.test(e.key)) {
        justEvaluated = false;
        exprInput.value = '';
        lastSelStart = 0;
        lastSelEnd = 0;
      } else if (/^[+\-*/%^]$/.test(e.key)) {
        justEvaluated = false;
        const endPos = exprInput.value.length;
        try {
          exprInput.setSelectionRange(endPos, endPos);
        } catch {
          // Ignore
        }
      } else if (e.key === 'Backspace' || e.key === 'Delete' || e.key.startsWith('Arrow')) {
        justEvaluated = false;
      }
    }
  });

  // Capture digit/operator keys whenever focused anywhere inside the calculator widget
  root.addEventListener('keydown', (e) => {
    if (document.activeElement === exprInput) return;
    if (e.ctrlKey || e.metaKey || e.altKey || isImeComposing(e)) return;

    if (/^[0-9.]$/.test(e.key)) {
      e.preventDefault();
      insertAtCursor(e.key, { isDigitLike: true });
      return;
    }
    if (e.key === '(') {
      e.preventDefault();
      insertAtCursor('(', { isDigitLike: true });
      return;
    }
    if (e.key === ')') {
      e.preventDefault();
      insertAtCursor(')', { isOperator: true });
      return;
    }
    if (/^[+\-*/%^]$/.test(e.key)) {
      e.preventDefault();
      const displayOp = e.key === '*' ? '×' : e.key === '/' ? '÷' : e.key;
      insertAtCursor(displayOp, { isOperator: true });
      return;
    }
    if (e.key === '=') {
      e.preventDefault();
      evaluateAndCommit();
      return;
    }
    if (e.key === 'Backspace') {
      e.preventDefault();
      backspaceAtCursor();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      clearExpression();
    }
  });

  renderHistory();

  return {
    update() {
      // Pure local calculator widget
    },
    destroy() {
      destroyed = true;
      containerEl.replaceChildren();
    },
  };
}
