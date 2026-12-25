/**
 * workshop/js/widgets/quick-translate.js
 * Suite 5: 快捷翻译启动卡
 * - 支持 <= 2000 字符输入，零密钥直达外链（永不遇 CORS/限额失效）
 * - 优先置前中国大陆直达的 必应翻译 (cn.bing.com/translator) 与 有道翻译，其次 DeepL 与 Google 翻译
 */

import { sanitizeHttpUrl } from '#core/url-safety';
import { isImeComposing, showToast, announceStatus } from '#core/dialog-utils';

const MAX_CHARS = 2000;
const JAPANESE_KANA_RE = /[\u3040-\u30ff]/;
const CJK_HAN_RE = /[\u4e00-\u9fff]/;

function detectLangPair(text, mode) {
  const hasKana = JAPANESE_KANA_RE.test(text);
  const hasHan = CJK_HAN_RE.test(text);
  const source = hasKana ? 'ja' : hasHan ? 'zh' : 'auto';
  if (mode === 'zh' || mode === 'en' || mode === 'ja') {
    return { source, target: mode };
  }
  // Auto: Japanese Hiragana/Katakana -> Chinese; Chinese Han -> English; otherwise -> Chinese
  if (hasKana) return { source: 'ja', target: 'zh' };
  if (hasHan) return { source: 'zh', target: 'en' };
  return { source: 'auto', target: 'zh' };
}

const PROVIDERS = [
  {
    id: 'bing',
    name: '必应翻译',
    shortName: '必应',
    primary: true,
    buildUrl(text, target, source = 'auto') {
      const bingFrom = source === 'ja' ? 'ja' : 'auto';
      const bingTo = target === 'zh' ? 'zh-Hans' : target === 'ja' ? 'ja' : 'en';
      if (!text) return `https://cn.bing.com/translator?from=${bingFrom}&to=${bingTo}`;
      return `https://cn.bing.com/translator?from=${bingFrom}&to=${bingTo}&text=${encodeURIComponent(text)}`;
    },
  },
  {
    id: 'youdao',
    name: '有道翻译',
    shortName: '有道',
    primary: true,
    buildUrl(text, target, source = 'auto') {
      if (!text) return 'https://fanyi.youdao.com/';
      if (text.length <= 160 && target !== 'ja' && source !== 'ja') {
        return `https://dict.youdao.com/result?word=${encodeURIComponent(text)}&lang=en`;
      }
      if (text.length <= 80 && (source === 'ja' || target === 'ja')) {
        return `https://dict.youdao.com/result?word=${encodeURIComponent(text)}&lang=ja`;
      }
      return `https://fanyi.youdao.com/#/TextTranslate`;
    },
    needsClipboardHint(text, target, source = 'auto') {
      if (!text) return false;
      if (source === 'ja' || target === 'ja') return text.length > 80;
      return text.length > 160;
    },
  },
  {
    id: 'deepl',
    name: 'DeepL',
    shortName: 'DeepL',
    primary: false,
    buildUrl(text, target, source = 'auto') {
      const dlFrom = source === 'ja' ? 'ja' : 'auto';
      const dlTo = target === 'zh' ? 'zh-hans' : target === 'ja' ? 'ja' : 'en';
      if (!text) return `https://www.deepl.com/translator#${dlFrom}/${dlTo}/`;
      return `https://www.deepl.com/translator#${dlFrom}/${dlTo}/${encodeURIComponent(text)}`;
    },
  },
  {
    id: 'google',
    name: 'Google 翻译',
    shortName: 'Google',
    primary: false,
    buildUrl(text, target, source = 'auto') {
      const gFrom = source === 'ja' ? 'ja' : 'auto';
      const gTo = target === 'zh' ? 'zh-CN' : target === 'ja' ? 'ja' : 'en';
      if (!text) return `https://translate.google.com/?sl=${gFrom}&tl=${gTo}&op=translate`;
      return `https://translate.google.com/?sl=${gFrom}&tl=${gTo}&text=${encodeURIComponent(text)}&op=translate`;
    },
  },
];

const TARGET_MODES = [
  { id: 'auto', label: '自动识别' },
  { id: 'zh', label: '译为中文' },
  { id: 'en', label: '译为英文' },
  { id: 'ja', label: '译为日文' },
];

const VALID_TARGET_MODES = new Set(TARGET_MODES.map((m) => m.id));

function resolveProvider(engineId) {
  return PROVIDERS.find((p) => p.id === engineId) || PROVIDERS[0];
}

function formatDirectionBadge(text, mode) {
  const trimmed = String(text || '').trim();
  const { source, target } = detectLangPair(trimmed, mode);
  const tgtLabel = target === 'zh' ? '中' : target === 'ja' ? '日' : '英';
  if (!trimmed) {
    if (mode === 'auto') return '自动检测';
    return `自动 → ${tgtLabel}`;
  }
  const srcLabel = source === 'ja' ? '日' : source === 'zh' ? '中' : '英';
  return `${srcLabel} → ${tgtLabel}`;
}

export function mount(containerEl, ctx = {}) {
  const widgetUid = ctx.widgetId || 'trans-w';
  const ac = new AbortController();
  const { signal } = ac;

  let targetMode = VALID_TARGET_MODES.has(ctx.viewPrefs?.targetMode)
    ? ctx.viewPrefs.targetMode
    : 'auto';
  let preferredEngine = resolveProvider(ctx.viewPrefs?.engine).id;

  const root = document.createElement('section');
  root.className = 'widget-translate';
  root.setAttribute('aria-label', '快捷翻译启动卡');

  // Header
  const header = document.createElement('header');
  header.className = 'widget-header translate-header';

  const titleEl = document.createElement('h2');
  titleEl.className = 'widget-title';
  titleEl.textContent = '快捷翻译';

  const headerRight = document.createElement('div');
  headerRight.className = 'translate-header-controls';

  const dirBadge = document.createElement('span');
  dirBadge.className = 'translate-dir-badge btn-nowrap';
  dirBadge.setAttribute('aria-live', 'polite');

  const langSelectId = `${widgetUid}-lang`;
  const langLabel = document.createElement('label');
  langLabel.htmlFor = langSelectId;
  langLabel.className = 'visually-hidden';
  langLabel.textContent = '目标语言';

  const langSelect = document.createElement('select');
  langSelect.id = langSelectId;
  langSelect.className = 'translate-lang-select';
  for (const m of TARGET_MODES) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    langSelect.append(opt);
  }
  langSelect.value = targetMode;
  langSelect.addEventListener(
    'change',
    () => {
      if (!VALID_TARGET_MODES.has(langSelect.value)) return;
      targetMode = langSelect.value;
      ctx.setViewPrefs?.({ targetMode });
      syncDirectionBadge();
    },
    { signal }
  );

  const charCount = document.createElement('span');
  charCount.className = 'translate-char-count tabular-nums hide-when-narrow';
  charCount.textContent = `0/${MAX_CHARS}`;

  headerRight.append(dirBadge, langLabel, langSelect, charCount);
  header.append(titleEl, headerRight);

  // Main semantic wrapper (stacks vertically in 6x3, flows into sleek single-row bar in 5x2)
  const mainRow = document.createElement('div');
  mainRow.className = 'qt-main-row compact-priority';

  // Input box
  const inputWrap = document.createElement('div');
  inputWrap.className = 'translate-input-wrap';

  const inputId = `${widgetUid}-text`;
  const inputLabel = document.createElement('label');
  inputLabel.htmlFor = inputId;
  inputLabel.className = 'visually-hidden';
  inputLabel.textContent = '输入待翻译文本（最多 2000 字）';

  const textarea = document.createElement('textarea');
  textarea.id = inputId;
  textarea.className = 'translate-textarea grid-widget-scroll';
  textarea.maxLength = MAX_CHARS;
  textarea.rows = 2;
  textarea.spellcheck = false;

  const inputActions = document.createElement('div');
  inputActions.className = 'qt-input-actions';

  const pasteBtn = document.createElement('button');
  pasteBtn.type = 'button';
  pasteBtn.className = 'qt-paste-btn btn-nowrap';
  pasteBtn.textContent = '粘贴';
  pasteBtn.setAttribute('aria-label', '粘贴剪贴板文本');
  pasteBtn.title = '粘贴剪贴板文本';
  pasteBtn.addEventListener(
    'click',
    async () => {
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
          throw new Error('Clipboard read unavailable');
        }
        const clip = await navigator.clipboard.readText();
        const trimmed = String(clip || '').trim();
        if (!trimmed) {
          showToast('剪贴板为空');
          return;
        }
        textarea.value = trimmed.slice(0, MAX_CHARS);
        syncCounter();
        textarea.focus();
        showToast('已粘贴剪贴板文本');
        announceStatus('已粘贴剪贴板文本');
      } catch {
        textarea.focus();
        showToast('剪贴板权限受限，请按 Ctrl+V 手动粘贴');
      }
    },
    { signal }
  );

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'translate-clear-btn';
  clearBtn.textContent = '×';
  clearBtn.setAttribute('aria-label', '清空翻译输入');
  clearBtn.hidden = true;

  inputActions.append(pasteBtn, clearBtn);
  inputWrap.append(inputLabel, textarea, inputActions);

  // Provider launch bar (Bing & Youdao first; compact cycler ensures all 4 are reachable in 5x2)
  const actionsRow = document.createElement('div');
  actionsRow.className = 'translate-providers';
  actionsRow.setAttribute('role', 'group');
  actionsRow.setAttribute('aria-label', '选择翻译平台直达');

  const providerBtns = new Map();

  const cyclerBtn = document.createElement('button');
  cyclerBtn.type = 'button';
  cyclerBtn.className = 'qt-provider-cycler btn-nowrap';
  cyclerBtn.textContent = '⇄';
  cyclerBtn.title = '切换翻译平台（必应 / 有道 / DeepL / Google）';
  cyclerBtn.setAttribute('aria-label', '切换翻译平台');
  cyclerBtn.addEventListener(
    'click',
    () => {
      const curIdx = PROVIDERS.findIndex((p) => p.id === preferredEngine);
      const nextProvider = PROVIDERS[(curIdx + 1) % PROVIDERS.length];
      selectEngine(nextProvider.id);
      announceStatus(`已切换首选翻译平台为${nextProvider.name}`);
    },
    { signal }
  );

  function syncPreferredEngineUi() {
    const activeProvider = resolveProvider(preferredEngine);
    textarea.placeholder = `输入或粘贴文本，回车用${activeProvider.name}直达…`;
    cyclerBtn.title = `当前：${activeProvider.name}，点击切换平台（必应 / 有道 / DeepL / Google）`;
    for (const [id, btn] of providerBtns) {
      const isActive = id === activeProvider.id;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }
  }

  function syncDirectionBadge() {
    const text = textarea.value;
    const badgeText = formatDirectionBadge(text, targetMode);
    dirBadge.textContent = badgeText;
    dirBadge.classList.toggle('is-detected', Boolean(text.trim()));
  }

  function selectEngine(engineId) {
    const resolved = resolveProvider(engineId);
    if (preferredEngine !== resolved.id) {
      preferredEngine = resolved.id;
      ctx.setViewPrefs?.({ engine: resolved.id });
    }
    syncPreferredEngineUi();
    return resolved;
  }

  function launchProvider(provider) {
    const rawText = textarea.value.trim().slice(0, MAX_CHARS);
    const { source, target } = detectLangPair(rawText, targetMode);
    const url = sanitizeHttpUrl(provider.buildUrl(rawText, target, source));
    if (!url) {
      showToast('翻译链接无效');
      return;
    }

    // Call window.open() synchronously FIRST inside user activation so popup blockers never block it
    window.open(url, '_blank', 'noopener,noreferrer');
    announceStatus(`已在新标签页打开${provider.name}`);

    if (provider.needsClipboardHint && provider.needsClipboardHint(rawText, target, source)) {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard
          .writeText(rawText)
          .then(() => {
            showToast('长文本已复制到剪贴板，打开有道翻译后直接粘贴即可 ✨');
          })
          .catch(() => {
            // Ignore clipboard denial
          });
      }
    }
  }

  for (const provider of PROVIDERS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `translate-provider-btn btn-nowrap${provider.primary ? ' is-primary-cn' : ''}`;
    btn.dataset.provider = provider.id;
    btn.textContent = provider.shortName;
    btn.setAttribute('aria-label', `使用${provider.name}翻译并设为首选`);
    btn.addEventListener(
      'click',
      () => {
        const chosen = selectEngine(provider.id);
        launchProvider(chosen);
      },
      { signal }
    );
    providerBtns.set(provider.id, btn);
    actionsRow.append(btn);
  }
  actionsRow.append(cyclerBtn);

  mainRow.append(inputWrap, actionsRow);
  root.append(header, mainRow);
  containerEl.replaceChildren(root);

  syncPreferredEngineUi();
  syncDirectionBadge();

  function syncCounter() {
    if (textarea.value.length > MAX_CHARS) {
      textarea.value = textarea.value.slice(0, MAX_CHARS);
    }
    const len = textarea.value.length;
    charCount.textContent = `${len}/${MAX_CHARS}`;
    clearBtn.hidden = len === 0;
    syncDirectionBadge();
  }

  textarea.addEventListener('input', syncCounter, { signal });

  textarea.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        if (isImeComposing(e)) return;
        e.preventDefault();
        launchProvider(resolveProvider(preferredEngine));
      }
    },
    { signal }
  );

  clearBtn.addEventListener(
    'click',
    () => {
      textarea.value = '';
      syncCounter();
      textarea.focus();
    },
    { signal }
  );

  return {
    update(_state, nextPrefs) {
      if (nextPrefs && typeof nextPrefs === 'object') {
        if (nextPrefs.engine) {
          const resolved = resolveProvider(nextPrefs.engine);
          if (resolved.id !== preferredEngine) {
            preferredEngine = resolved.id;
            syncPreferredEngineUi();
          }
        }
        if (VALID_TARGET_MODES.has(nextPrefs.targetMode) && nextPrefs.targetMode !== targetMode) {
          targetMode = nextPrefs.targetMode;
          langSelect.value = targetMode;
          syncDirectionBadge();
        }
      }
    },
    destroy() {
      ac.abort();
      containerEl.replaceChildren();
    },
  };
}
