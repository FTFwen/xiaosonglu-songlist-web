// djxsl/js/core/utils.js
// DJ.xsl 通用纯工具函数与轻量 DOM 提示辅助（核心纯函数零 DOM 依赖，可独立单测）

export const SPECIAL_KEY_LABELS = Object.freeze({
  ShiftLeft: 'L⇧',
  ShiftRight: 'R⇧',
  ControlLeft: 'LC',
  ControlRight: 'RC',
  AltLeft: 'LA',
  AltRight: 'RA',
  Space: 'SPC',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Enter: 'ENT',
  Tab: 'TAB',
  CapsLock: 'CAP',
});

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function detectReducedMotion() {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false;
  } catch {
    return false;
  }
}

export function formatBytesMB(bytes) {
  const n = Number(bytes) || 0;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatLampShort(status) {
  if (status === 'PERFECT PLAY') return { text: 'PP', cls: 'lamp-pp' };
  if (status === 'MAX COMBO') return { text: 'MC', cls: 'lamp-mc' };
  if (status === 'CLEAR') return { text: 'CL', cls: 'lamp-cl' };
  return null;
}

export function getLangBadgeClass(lang) {
  const s = String(lang || '').trim().toLowerCase();
  if (!s) return 'lang-other';
  if (s.includes('粤')) return 'lang-cantonese';
  if (s.includes('中') || s.includes('国') || s.includes('华')) return 'lang-zh';
  if (s.includes('日')) return 'lang-ja';
  if (s.includes('英') || s.includes('en')) return 'lang-en';
  return 'lang-other';
}

export function getDiffCssClass(difficulty) {
  const d = String(difficulty || 'NORMAL').toUpperCase();
  if (d === 'SC' || d === 'SPECIAL') return 'diff-sc';
  if (d === 'MAXIMUM' || d === 'MAX') return 'diff-maximum';
  if (d === 'HARD') return 'diff-hard';
  if (d === 'MIDDLE' || d === 'MID' || d === 'MEDIUM') return 'diff-middle';
  return 'diff-normal';
}

export function formatDiffShort(mode, difficulty, level) {
  const diff = String(difficulty || 'NORMAL').toUpperCase();
  let tag = diff.slice(0, 2);
  if (diff === 'NORMAL') tag = 'NM';
  else if (diff === 'MIDDLE' || diff === 'MID' || diff === 'MEDIUM') tag = 'MD';
  else if (diff === 'HARD') tag = 'HD';
  else if (diff === 'MAXIMUM' || diff === 'MAX') tag = 'MX';
  else if (diff === 'EASY') tag = 'EZ';
  else if (diff === 'SPECIAL' || diff === 'SC') tag = 'SC';
  return `${mode || '4B'} ${tag} Lv.${level || 1}`;
}

export function formatDiffMobileCompact(difficulty, level) {
  const diff = String(difficulty || 'NORMAL').toUpperCase();
  let tag = diff.slice(0, 2);
  if (diff === 'NORMAL') tag = 'NM';
  else if (diff === 'MIDDLE' || diff === 'MID' || diff === 'MEDIUM') tag = 'MD';
  else if (diff === 'HARD') tag = 'HD';
  else if (diff === 'MAXIMUM' || diff === 'MAX') tag = 'MX';
  else if (diff === 'EASY') tag = 'EZ';
  else if (diff === 'SPECIAL' || diff === 'SC') tag = 'SC';
  return `${tag} Lv.${level || 1}`;
}

export const GENERATOR_LABELS = Object.freeze({
  'stft-hpss': 'STFT 谐波分离',
  'lyrics-melody': '歌词旋律引导',
  'pattern-grammar': '手型语法编排',
  'ai-handcrafted-mcp': 'AI 特制手写谱',
  classic: '经典分析引擎',
});

export function formatGeneratorLabel(gen, handcrafted) {
  if (handcrafted) return '✦ AI 特制手写谱';
  const key = String(gen || '').trim();
  return GENERATOR_LABELS[key] || (key ? key : '内置谱面');
}

export function formatRelativeDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatKeyCodeShort(code, fallbackLen = 4) {
  const s = String(code || '').trim();
  if (!s) return '?';
  if (SPECIAL_KEY_LABELS[s]) return SPECIAL_KEY_LABELS[s];
  if (s.startsWith('Key') && s.length === 4) return s.slice(3).toUpperCase();
  if (s.startsWith('Digit') && s.length === 6) return s.slice(5);
  if (s.startsWith('Numpad')) return `N${s.slice(6)}`;
  return s.slice(0, fallbackLen).toUpperCase() || '?';
}

export function formatModSummary(mods = {}) {
  const list = [];
  if (mods.autoplay) list.push('AUTO');
  if (mods.mirror) list.push('MIRROR');
  if (mods.random) list.push('RANDOM');
  if (mods.hidden) list.push('HIDDEN');
  if (mods.sudden) list.push('SUDDEN');
  return list.join(' · ');
}

export function byId(id, doc = typeof document !== 'undefined' ? document : null) {
  return doc ? doc.getElementById(id) : null;
}

export function showToast(toastEl, msg, durationMs = 2600) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toastEl.classList.remove('show'), durationMs);
}

export function setupDialogLightDismissFallback(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return;
  doc.querySelectorAll('dialog[closedby="any"]').forEach((dialog) => {
    if ('closedBy' in dialog) return;
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      if (!inside) dialog.close();
    });
  });
}
