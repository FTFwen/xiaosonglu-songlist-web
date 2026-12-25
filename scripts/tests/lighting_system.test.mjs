import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO_ROOT = path.resolve('.');

function readText(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function fileExists(relPath) {
  return fs.existsSync(path.join(REPO_ROOT, relPath));
}

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractCssRules(css) {
  const rules = [];
  let i = 0;
  const n = css.length;
  function walk(endChar) {
    let buf = '';
    while (i < n) {
      const ch = css[i];
      if (endChar && ch === endChar) {
        i += 1;
        return;
      }
      if (ch === '{') {
        const header = buf.trim();
        buf = '';
        i += 1;
        if (/^@(?:media|supports|layer)\b/i.test(header)) {
          walk('}');
        } else if (/^@(?:-webkit-)?keyframes\b/i.test(header)) {
          let depth = 1;
          while (i < n && depth > 0) {
            if (css[i] === '{') depth += 1;
            else if (css[i] === '}') depth -= 1;
            i += 1;
          }
        } else {
          const start = i;
          let depth = 1;
          while (i < n && depth > 0) {
            if (css[i] === '{') depth += 1;
            else if (css[i] === '}') depth -= 1;
            i += 1;
          }
          rules.push({ selector: header, body: css.slice(start, i - 1) });
        }
      } else {
        buf += ch;
        i += 1;
      }
    }
  }
  walk(null);
  return rules;
}

function splitCssSelectors(selectorText) {
  const out = [];
  let cur = '';
  let depth = 0;
  for (const ch of selectorText) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function selectorTargetsElement(sel, targetToken) {
  const idx = sel.lastIndexOf(targetToken);
  if (idx < 0) return false;
  const before = idx === 0 ? '' : sel[idx - 1];
  if (before && !/[\s>+~,(]/.test(before)) return false;
  const tail = sel.slice(idx + targetToken.length);
  if (tail && /^[A-Za-z0-9_-]/.test(tail)) return false;
  if (tail.includes('::')) return false;
  let depth = 0;
  for (const ch of tail) {
    if (ch === '(' || ch === '[') depth += 1;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[\s>+~]/.test(ch)) return false;
  }
  return true;
}

function extractHeadInlineScripts(html) {
  const head = html.slice(0, html.indexOf('</head>'));
  const scripts = [];
  const regex = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = regex.exec(head)) !== null) {
    scripts.push(m[1]);
  }
  return scripts;
}

function kebabToCamel(str) {
  return str.replace(/-([a-z0-9])/g, (_, ch) => ch.toUpperCase());
}

function camelToKebab(str) {
  return str.replace(/[A-Z]/g, ch => `-${ch.toLowerCase()}`);
}

function createAttrAndDatasetStore() {
  const attrs = new Map();
  const dataset = new Proxy({}, {
    get(_, prop) {
      if (typeof prop !== 'string') return undefined;
      const key = `data-${camelToKebab(prop)}`;
      return attrs.has(key) ? attrs.get(key) : undefined;
    },
    set(_, prop, value) {
      if (typeof prop !== 'string') return false;
      attrs.set(`data-${camelToKebab(prop)}`, String(value));
      return true;
    },
    deleteProperty(_, prop) {
      if (typeof prop !== 'string') return false;
      attrs.delete(`data-${camelToKebab(prop)}`);
      return true;
    },
    has(_, prop) {
      if (typeof prop !== 'string') return false;
      return attrs.has(`data-${camelToKebab(prop)}`);
    },
    ownKeys() {
      const keys = [];
      for (const k of attrs.keys()) {
        if (k.startsWith('data-')) keys.push(kebabToCamel(k.slice(5)));
      }
      return keys;
    },
    getOwnPropertyDescriptor(_, prop) {
      if (typeof prop !== 'string') return undefined;
      const key = `data-${camelToKebab(prop)}`;
      if (!attrs.has(key)) return undefined;
      return { enumerable: true, configurable: true, value: attrs.get(key) };
    },
  });
  return { attrs, dataset };
}

function matchCompoundSelector(el, compound) {
  if (!el || el.tagName === undefined) return false;
  let rest = compound.trim();
  if (!rest) return false;
  const idMatch = rest.match(/#([A-Za-z0-9_-]+)/);
  if (idMatch) {
    if (el.id !== idMatch[1]) return false;
    rest = rest.replace(idMatch[0], '');
  }
  const attrRegex = /\[([A-Za-z0-9_:\\-]+)(?:(\*?=)["']?([^"'\]]+)["']?)?\]/g;
  let am;
  while ((am = attrRegex.exec(rest)) !== null) {
    const [, rawAttrName, op, attrVal] = am;
    const attrName = rawAttrName.replace(/\\:/g, ':');
    const actual = el.getAttribute(attrName);
    if (attrVal === undefined) {
      if (actual === null) return false;
    } else if (op === '*=') {
      if (actual === null || !String(actual).includes(attrVal)) return false;
    } else if (actual !== attrVal) {
      return false;
    }
  }
  rest = rest.replace(attrRegex, '');
  const clsRegex = /\.([A-Za-z0-9_-]+)/g;
  let cm;
  while ((cm = clsRegex.exec(rest)) !== null) {
    if (!el.classList.contains(cm[1])) return false;
  }
  rest = rest.replace(clsRegex, '').trim();
  if (rest && rest !== '*') {
    if (el.tagName.toLowerCase() !== rest.toLowerCase()) return false;
  }
  return true;
}

function makeSimpleSelectorMatcher(el, selector) {
  const parts = selector.split(',').map(s => s.trim()).filter(Boolean);
  return parts.some((part) => {
    const tokens = part.replace(/\s*~\s*/g, ' ~ ').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return false;
    if (!matchCompoundSelector(el, tokens[tokens.length - 1])) return false;
    let cur = el;
    let i = tokens.length - 2;
    while (i >= 0) {
      if (tokens[i] === '~') {
        const prevSel = tokens[i - 1];
        if (!prevSel || !cur.parentNode) return false;
        const siblings = cur.parentNode.children || [];
        const idx = siblings.indexOf(cur);
        let foundSib = null;
        for (let s = idx - 1; s >= 0; s -= 1) {
          if (matchCompoundSelector(siblings[s], prevSel)) {
            foundSib = siblings[s];
            break;
          }
        }
        if (!foundSib) return false;
        cur = foundSib;
        i -= 2;
      } else {
        const ancSel = tokens[i];
        let anc = cur.parentNode;
        let foundAnc = null;
        while (anc) {
          if (matchCompoundSelector(anc, ancSel)) {
            foundAnc = anc;
            break;
          }
          anc = anc.parentNode;
        }
        if (!foundAnc) return false;
        cur = foundAnc;
        i -= 1;
      }
    }
    return true;
  });
}

function createDomStub({
  desktop = true,
  coarsePointer = false,
  reducedMotion = false,
  hasMetaColorScheme = true,
  initialSkin = null,
  initialLightingV2 = false,
  memesPip = false,
  isoDate = '2026-06-15T12:00:00',
  storageEntries = {},
  storageThrows = false,
  pathname = '/',
} = {}) {
  const store = new Map(Object.entries(storageEntries));
  const winListeners = new Map();
  const docListeners = new Map();
  const mqListeners = new Map();
  let rafSeq = 0;
  const activeRafs = new Map();
  let totalRafCalls = 0;
  let timerSeq = 0;
  const timers = new Map();
  const intervals = new Map();
  let intervalSeq = 0;
  const dispatchedEvents = [];

  const env = {
    desktop,
    coarsePointer,
    reducedMotion,
    hidden: false,
  };

  function makeEventTarget(map) {
    return {
      addEventListener(type, fn) {
        if (typeof fn !== 'function') return;
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        const set = map.get(type);
        if (set) set.delete(fn);
      },
      dispatchEvent(evt) {
        dispatchedEvents.push(evt);
        const set = map.get(evt.type);
        if (set) {
          for (const fn of [...set]) fn(evt);
        }
        return true;
      },
    };
  }

  function makeCanvasCtx() {
    const ctx = {
      globalAlpha: 1,
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      _clearRectCount: 0,
      _drawImageCount: 0,
      _strokeCount: 0,
      _gradientCount: 0,
      _shadowBlurWrites: 0,
      _maxArcRadius: 0,
      _maxStrokeAlpha: 0,
      _maxDrawAlpha: 0,
      _strokeLineWidths: new Set(),
      get shadowBlur() { return 0; },
      set shadowBlur(_) { ctx._shadowBlurWrites += 1; },
      setTransform() {},
      clearRect() { ctx._clearRectCount += 1; },
      fillRect() {},
      beginPath() {},
      arc(_x, _y, r) {
        if (typeof r === 'number' && r > ctx._maxArcRadius) ctx._maxArcRadius = r;
      },
      ellipse() {},
      fill() {},
      stroke() {
        ctx._strokeCount += 1;
        ctx._strokeLineWidths.add(ctx.lineWidth);
        const m = /rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)/.exec(String(ctx.strokeStyle || ''));
        if (m) {
          const a = Number(m[1]) * (typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1);
          if (a > ctx._maxStrokeAlpha) ctx._maxStrokeAlpha = a;
        }
      },
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      setLineDash() {},
      fillText() {},
      closePath() {},
      drawImage() {
        ctx._drawImageCount += 1;
        if (typeof ctx.globalAlpha === 'number' && ctx.globalAlpha > ctx._maxDrawAlpha) {
          ctx._maxDrawAlpha = ctx.globalAlpha;
        }
      },
      createRadialGradient() { ctx._gradientCount += 1; return { addColorStop() {} }; },
      createLinearGradient() { ctx._gradientCount += 1; return { addColorStop() {} }; },
    };
    return ctx;
  }

  function makeStubEl(tag = 'div') {
    const { attrs, dataset } = createAttrAndDatasetStore();
    const classes = new Set();
    const elListeners = new Map();
    let _innerHTML = '';
    let _textContent = '';
    let _ctx = null;

    const elStyle = {
      setProperty(k, v) { this[k] = String(v); },
      removeProperty(k) { delete this[k]; },
    };

    const el = {
      tagName: tag.toUpperCase(),
      get id() { return attrs.get('id') || ''; },
      set id(v) { attrs.set('id', String(v)); },
      get className() { return [...classes].join(' '); },
      set className(v) {
        classes.clear();
        String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
      },
      get content() { return attrs.get('content') || ''; },
      set content(v) { attrs.set('content', String(v)); },
      get textContent() { return _textContent; },
      set textContent(v) { _textContent = String(v ?? ''); },
      get innerHTML() { return _innerHTML; },
      set innerHTML(v) {
        _innerHTML = String(v ?? '');
        el.children = [];
        // Lightweight hydration for key elements injected via innerHTML in tests
        const idSlotMatch = /id="lightingPopoverSlot"/.test(_innerHTML);
        if (idSlotMatch) {
          const slot = makeStubEl('div');
          slot.id = 'lightingPopoverSlot';
          slot.className = 'lighting-popover-slot';
          el.appendChild(slot);
        }
        const closeMatch = /id="skinPopoverCloseBtn"/.test(_innerHTML);
        if (closeMatch) {
          const btn = makeStubEl('button');
          btn.id = 'skinPopoverCloseBtn';
          btn.className = 'skin-popover-close';
          el.appendChild(btn);
        }
        const optRegex = /data-skin-target="([^"]+)"/g;
        let om;
        while ((om = optRegex.exec(_innerHTML)) !== null) {
          const opt = makeStubEl('button');
          opt.className = 'skin-option-item';
          opt.setAttribute('data-skin-target', om[1]);
          el.appendChild(opt);
        }
        if (/class="skin-motion-section"/.test(_innerHTML)) {
          const sec = makeStubEl('div');
          sec.className = 'skin-motion-section';
          sec.hidden = true;
          el.appendChild(sec);
        }
        const choiceRegex = /data-lighting-choice="([^"]+)"/g;
        let chm;
        while ((chm = choiceRegex.exec(_innerHTML)) !== null) {
          const btn = makeStubEl('button');
          btn.className = 'lighting-phase-btn';
          btn.setAttribute('data-lighting-choice', chm[1]);
          el.appendChild(btn);
        }
        if (/class="lighting-motion-toggle"/.test(_innerHTML)) {
          const mBtn = makeStubEl('button');
          mBtn.className = 'lighting-motion-toggle';
          el.appendChild(mBtn);
        }
        if (/class="lighting-yield-banner"/.test(_innerHTML)) {
          const banner = makeStubEl('div');
          banner.className = 'lighting-yield-banner';
          el.appendChild(banner);
        }
      },
      hidden: false,
      disabled: false,
      get title() { return attrs.get('title') || ''; },
      set title(v) { attrs.set('title', String(v)); },
      width: 0,
      height: 0,
      offsetWidth: 316,
      offsetHeight: 460,
      style: elStyle,
      dataset,
      children: [],
      parentNode: null,
      get nextSibling() {
        if (!el.parentNode) return null;
        const idx = el.parentNode.children.indexOf(el);
        return idx >= 0 && idx + 1 < el.parentNode.children.length
          ? el.parentNode.children[idx + 1]
          : null;
      },
      get isConnected() {
        let cur = el;
        while (cur) {
          if (cur === body || cur === head || cur === documentElement) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      classList: {
        add(...cs) { cs.forEach(c => classes.add(c)); },
        remove(...cs) { cs.forEach(c => classes.delete(c)); },
        toggle(c, force) {
          const next = force === undefined ? !classes.has(c) : !!force;
          if (next) classes.add(c); else classes.delete(c);
          return next;
        },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') el.className = String(v);
      },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      hasAttribute(k) { return attrs.has(k); },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        el.children.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        if (!ref) {
          el.children.push(child);
          return child;
        }
        const idx = el.children.indexOf(ref);
        if (idx >= 0) el.children.splice(idx, 0, child);
        else el.children.push(child);
        return child;
      },
      after(...nodes) {
        if (!el.parentNode) return;
        const ref = el.nextSibling;
        for (const node of nodes) {
          if (node && typeof node === 'object') {
            el.parentNode.insertBefore(node, ref);
          }
        }
      },
      insertAdjacentElement(position, child) {
        if (!child) return null;
        if (position === 'afterend' && el.parentNode) {
          el.parentNode.insertBefore(child, el.nextSibling);
          return child;
        }
        if (position === 'beforebegin' && el.parentNode) {
          el.parentNode.insertBefore(child, el);
          return child;
        }
        if (position === 'afterbegin') {
          el.prepend(child);
          return child;
        }
        if (position === 'beforeend') {
          el.appendChild(child);
          return child;
        }
        return null;
      },
      prepend(child) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = el;
        el.children.unshift(child);
        return child;
      },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      addEventListener(type, fn) {
        if (typeof fn !== 'function') return;
        if (!elListeners.has(type)) elListeners.set(type, new Set());
        elListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        const set = elListeners.get(type);
        if (set) set.delete(fn);
      },
      dispatchEvent(evt) {
        const set = elListeners.get(evt.type);
        if (set) {
          for (const fn of [...set]) fn(evt);
        }
        return true;
      },
      click() {
        el.dispatchEvent({
          type: 'click',
          target: el,
          currentTarget: el,
          stopPropagation() {},
          preventDefault() {},
        });
      },
      focus() { doc.activeElement = el; },
      matches(sel) { return makeSimpleSelectorMatcher(el, sel); },
      closest(sel) {
        let cur = el;
        while (cur) {
          if (cur.matches && cur.matches(sel)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      contains(other) {
        let cur = other;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const child of node.children) {
            if (child.matches && child.matches(sel)) out.push(child);
            walk(child);
          }
        };
        walk(el);
        return out;
      },
      getBoundingClientRect() {
        return { left: 1000, top: 24, right: 1120, bottom: 56, width: 120, height: 32 };
      },
      getContext() {
        if (!_ctx) _ctx = makeCanvasCtx();
        return _ctx;
      },
    };
    return el;
  }

  const head = makeStubEl('head');
  const body = makeStubEl('body');
  const documentElement = makeStubEl('html');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  if (initialSkin) {
    documentElement.setAttribute('data-skin', initialSkin);
  }
  if (initialLightingV2) {
    documentElement.setAttribute('data-lighting-v2', 'on');
  }
  if (memesPip) {
    documentElement.classList.add('memes-pip');
  }

  let metaColorScheme = null;
  if (hasMetaColorScheme) {
    metaColorScheme = makeStubEl('meta');
    metaColorScheme.setAttribute('name', 'color-scheme');
    metaColorScheme.setAttribute('content', 'light');
    head.appendChild(metaColorScheme);
  }

  function evalMediaQuery(query) {
    const q = String(query || '');
    if (q.includes('prefers-reduced-motion: reduce')) {
      return env.reducedMotion;
    }
    if (q.includes('min-width: 769px') && q.includes('hover: hover') && q.includes('pointer: fine')) {
      return env.desktop && !env.coarsePointer;
    }
    if (q.includes('max-width: 768px')) {
      return !env.desktop || (env.coarsePointer && q.includes('pointer: coarse'));
    }
    if (q.includes('pointer: fine')) {
      return !env.coarsePointer;
    }
    if (q.includes('pointer: coarse')) {
      return env.coarsePointer;
    }
    return false;
  }

  const winTarget = makeEventTarget(winListeners);
  const docTarget = makeEventTarget(docListeners);

  const doc = {
    readyState: 'complete',
    get hidden() { return env.hidden; },
    get visibilityState() { return env.hidden ? 'hidden' : 'visible'; },
    documentElement,
    head,
    body,
    activeElement: body,
    createElement(tag) { return makeStubEl(tag); },
    getElementById(id) {
      return documentElement.querySelector(`#${id}`);
    },
    querySelector(sel) {
      if (sel === 'meta[name="color-scheme"]') {
        const found = head.children.find(c => c.tagName === 'META' && c.getAttribute('name') === 'color-scheme');
        if (found) metaColorScheme = found;
        return found || null;
      }
      return documentElement.querySelector(sel);
    },
    querySelectorAll(sel) {
      return documentElement.querySelectorAll(sel);
    },
    ...docTarget,
  };

  const RealDate = Date;
  const fixedTime = new RealDate(isoDate).getTime();
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedTime);
      else super(...args);
    }
    static now() { return fixedTime; }
  }

  const win = {
    innerWidth: desktop ? 1440 : 390,
    innerHeight: desktop ? 900 : 844,
    devicePixelRatio: 1,
    scrollX: 0,
    scrollY: 0,
    location: { pathname, href: `http://127.0.0.1:4173${pathname}` },
    matchMedia(query) {
      return {
        media: query,
        get matches() { return evalMediaQuery(query); },
        addEventListener(type, fn) {
          if (type !== 'change') return;
          if (!mqListeners.has(query)) mqListeners.set(query, new Set());
          mqListeners.get(query).add(fn);
        },
        removeEventListener(type, fn) {
          const set = mqListeners.get(query);
          if (set) set.delete(fn);
        },
      };
    },
    requestAnimationFrame(cb) {
      totalRafCalls += 1;
      rafSeq += 1;
      activeRafs.set(rafSeq, cb);
      return rafSeq;
    },
    cancelAnimationFrame(id) {
      activeRafs.delete(id);
    },
    ...winTarget,
  };

  class MockEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = !!init.bubbles;
    }
  }
  class MockCustomEvent extends MockEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.detail = init.detail;
    }
  }

  const mutationObservers = new Set();
  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this._observed = [];
    }
    observe(target, opts = {}) {
      this._observed.push({ target, opts });
      mutationObservers.add(this);
    }
    disconnect() {
      this._observed = [];
      mutationObservers.delete(this);
    }
    takeRecords() { return []; }
  }
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  class MockOffscreenCanvas {
    constructor(w, h) {
      this.width = w;
      this.height = h;
    }
    getContext() {
      return makeCanvasCtx();
    }
  }

  const localStorageStub = {
    getItem(k) {
      if (storageThrows) throw new Error('Storage disabled');
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      if (storageThrows) throw new Error('Storage disabled');
      store.set(k, String(v));
    },
    removeItem(k) {
      if (storageThrows) throw new Error('Storage disabled');
      store.delete(k);
    },
  };

  let nowMs = 1000;
  const sandbox = {
    window: win,
    document: doc,
    localStorage: localStorageStub,
    sessionStorage: localStorageStub,
    performance: { now: () => nowMs },
    Event: MockEvent,
    CustomEvent: MockCustomEvent,
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockResizeObserver,
    OffscreenCanvas: MockOffscreenCanvas,
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout(fn, ms) {
      timerSeq += 1;
      timers.set(timerSeq, { fn, ms });
      return timerSeq;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    setInterval(fn, ms) {
      intervalSeq += 1;
      intervals.set(intervalSeq, { fn, ms });
      return intervalSeq;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    getComputedStyle() { return { position: 'static' }; },
    Date: MockDate,
    Intl,
    Math,
    JSON,
    URL,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    console,
  };
  win.window = win;
  win.document = doc;
  win.localStorage = localStorageStub;
  win.CustomEvent = MockCustomEvent;
  win.Event = MockEvent;
  win.setTimeout = sandbox.setTimeout;
  win.clearTimeout = sandbox.clearTimeout;
  win.setInterval = sandbox.setInterval;
  win.clearInterval = sandbox.clearInterval;
  sandbox.globalThis = sandbox;
  sandbox.self = win;

  function triggerMediaChange(matchPredicate) {
    for (const [q, set] of mqListeners.entries()) {
      if (!matchPredicate || matchPredicate(q)) {
        const matches = evalMediaQuery(q);
        for (const fn of [...set]) fn({ matches, media: q });
      }
    }
  }

  function notifyMutations(target, record = {}) {
    const mutationRecord = {
      type: 'attributes',
      attributeName: 'class',
      ...record,
      target,
    };
    for (const obs of [...mutationObservers]) {
      const matched = obs._observed.some(({ target: watched, opts }) => {
        if (watched === target) return true;
        if (opts && opts.subtree && watched && typeof watched.contains === 'function' && watched.contains(target)) {
          return true;
        }
        return false;
      });
      if (matched && typeof obs._cb === 'function') {
        obs._cb([mutationRecord], obs);
      }
    }
  }

  return {
    sandbox,
    win,
    doc,
    head,
    body,
    root: documentElement,
    store,
    env,
    activeRafs,
    timers,
    intervals,
    dispatchedEvents,
    makeStubEl,
    triggerMediaChange,
    notifyMutations,
    getMutationObserverCount: () => mutationObservers.size,
    advanceTime: (ms) => { nowMs += ms; return nowMs; },
    getTotalRafCalls: () => totalRafCalls,
    getMetaColorScheme: () => {
      const m = doc.querySelector('meta[name="color-scheme"]');
      return m ? m.content : null;
    },
    snapshotRootAttrs: () => ({
      skin: documentElement.getAttribute('data-skin'),
      lightingV2: documentElement.getAttribute('data-lighting-v2'),
      lightingYield: documentElement.getAttribute('data-lighting-yield'),
      lightingTime: documentElement.getAttribute('data-lighting-time'),
      lightingMode: documentElement.getAttribute('data-lighting-mode'),
      lightingMotion: documentElement.getAttribute('data-lighting-motion'),
    }),
  };
}

function runPagePreHydration(relPath, options = {}, { includeFestivalScript = false } = {}) {
  const html = readText(relPath);
  const scripts = extractHeadInlineScripts(html);
  const festivalScripts = scripts.filter(s => s.includes('xsl_festival_skin_pref'));
  const lightingScripts = scripts.filter(s => s.includes('xsl_lighting_pref_v2'));
  assert.equal(festivalScripts.length, 1, `${relPath} 必须保留唯一节日皮肤预水合脚本`);
  assert.equal(lightingScripts.length, 1, `${relPath} 必须包含唯一光影预水合脚本`);
  assert.ok(
    !lightingScripts[0].includes('xsl_festival_skin_pref'),
    `${relPath} 光影预水合脚本严禁包含 xsl_festival_skin_pref 字符串以保障 christmas_skin.test.mjs VM 过滤器纯净`,
  );

  const dom = createDomStub(options);
  const toRun = includeFestivalScript ? [festivalScripts[0], lightingScripts[0]] : [lightingScripts[0]];
  for (const code of toRun) {
    vm.runInNewContext(code, dom.sandbox);
  }
  return dom;
}

test('1. index.html / buttons/index.html / memes/index.html 资源加载顺序、媒体门控、版本递增与独立子页物理零侵入隔离', () => {
  // 1.1 主站 index.html
  const indexHtml = readText('index.html');
  const head = indexHtml.slice(0, indexHtml.indexOf('</head>'));
  const body = indexHtml.slice(indexHtml.indexOf('<body>'));

  const festPos = head.indexOf('xsl_festival_skin_pref');
  const lightScriptPos = head.indexOf('xsl_lighting_pref_v2');
  const motionCssPos = head.indexOf('css/motion.css?v=24');
  assert.ok(festPos > 0 && lightScriptPos > festPos, 'index.html 光影预水合脚本必须紧跟在节日皮肤预水合脚本之后');
  assert.ok(motionCssPos > lightScriptPos, 'index.html 光影预水合脚本必须位于 css/motion.css?v=24 之前');

  const landscapePos = head.indexOf('<style id="mobileLandscapeCss">');
  const lastStyleClose = head.lastIndexOf('</style>');
  const lightCssLinkMatch = /<link\s+rel="stylesheet"\s+href="css\/lighting\.css\?v=5"\s+media="\(min-width:\s*769px\)\s+and\s+\(hover:\s*hover\)\s+and\s+\(pointer:\s*fine\)"\s*>/i.exec(head);
  assert.ok(lightCssLinkMatch, 'index.html 必须以精确桌面细指针 media 属性引入 css/lighting.css?v=5');
  const lightCssPos = lightCssLinkMatch.index;
  const midCssPos = head.indexOf('css/midautumn-skin.css?v=6');
  const xmasCssPos = head.indexOf('css/christmas-skin.css?v=2');
  assert.ok(landscapePos > 0 && lastStyleClose > landscapePos, '存在 #mobileLandscapeCss 内联样式块');
  assert.ok(lightCssPos > lastStyleClose, 'index.html css/lighting.css?v=5 必须位于内联 </style> 之后');
  assert.ok(midCssPos > lightCssPos && xmasCssPos > lightCssPos, 'index.html css/lighting.css?v=5 必须位于节日皮肤样式表之前');

  assert.match(head, /css\/motion\.css\?v=24\b/);
  assert.match(head, /css\/listen-together\.css\?v=6\b/);
  assert.match(body, /<script src="js\/app\.js\?v=124" defer><\/script>/);
  const motionJsPos = body.indexOf('<script src="js/motion.js?v=24" defer></script>');
  const skinJsPos = body.indexOf('<script src="js/midautumn-skin.js?v=8" defer></script>');
  const lightingJsPos = body.indexOf('<script src="js/lighting.js?v=7" defer></script>');
  assert.ok(motionJsPos > 0, 'index.html 必须保持 js/motion.js?v=24');
  assert.ok(skinJsPos > motionJsPos, 'index.html 必须保持 js/midautumn-skin.js?v=8');
  assert.ok(lightingJsPos > skinJsPos, 'index.html 必须在 js/midautumn-skin.js?v=8 之后挂载 js/lighting.js?v=7');

  // 1.2 按钮墙 buttons/index.html
  const buttonsHtml = readText('buttons/index.html');
  const bHead = buttonsHtml.slice(0, buttonsHtml.indexOf('</head>'));
  const bBody = buttonsHtml.slice(buttonsHtml.indexOf('<body>'));

  const bFestPos = bHead.indexOf('xsl_festival_skin_pref');
  const bLightScriptPos = bHead.indexOf('xsl_lighting_pref_v2');
  const bStyleOpenPos = bHead.indexOf('<style>');
  const bLastStyleClose = bHead.lastIndexOf('</style>');
  assert.ok(bFestPos > 0 && bLightScriptPos > bFestPos, 'buttons/index.html 光影预水合脚本必须紧跟节日皮肤预水合脚本之后');
  assert.ok(bStyleOpenPos > bLightScriptPos, 'buttons/index.html 光影预水合脚本必须位于内联 <style> 之前');

  const bMotionCssPos = bHead.indexOf('../css/motion.css?v=24');
  const bCrossCssPos = bHead.indexOf('../css/cross-page-player.css?v=6');
  const bLightCssMatch = /<link\s+rel="stylesheet"\s+href="\.\.\/css\/lighting\.css\?v=5"\s+media="\(min-width:\s*769px\)\s+and\s+\(hover:\s*hover\)\s+and\s+\(pointer:\s*fine\)"\s*>/i.exec(bHead);
  assert.ok(bMotionCssPos > bLastStyleClose, 'buttons/index.html 必须引入 ../css/motion.css?v=24 并在内联 </style> 之后');
  assert.ok(bCrossCssPos > bMotionCssPos, 'buttons/index.html ../css/cross-page-player.css?v=6 必须位于 motion.css 之后');
  assert.ok(bLightCssMatch, 'buttons/index.html 必须以精确桌面细指针 media 属性引入 ../css/lighting.css?v=5');
  const bLightCssPos = bLightCssMatch.index;
  const bMidCssPos = bHead.indexOf('../css/midautumn-skin.css?v=6');
  const bXmasCssPos = bHead.indexOf('../css/christmas-skin.css?v=2');
  assert.ok(bLightCssPos > bCrossCssPos, 'buttons/index.html ../css/lighting.css?v=5 必须位于 cross-page-player.css 之后');
  assert.ok(bMidCssPos > bLightCssPos && bXmasCssPos > bLightCssPos, 'buttons/index.html ../css/lighting.css?v=5 必须位于节日皮肤样式表之前');

  const bSkinBtnMatch = /<button[^>]*id="festivalSkinBtn"[\s\S]*?<\/button>/.exec(bBody);
  assert.ok(
    bSkinBtnMatch && bSkinBtnMatch[0].includes('🌿') && bSkinBtnMatch[0].includes('皮肤') && bSkinBtnMatch[0].includes('常态') && !bSkinBtnMatch[0].includes('中秋'),
    'buttons/index.html #festivalSkinBtn 必须使用中性占位「🌿 皮肤 常态」避免首屏闪出中秋',
  );

  const bMotionJsPos = bBody.indexOf('<script src="../js/motion.js?v=24" defer></script>');
  const bSkinJsPos = bBody.indexOf('<script src="../js/midautumn-skin.js?v=8" defer></script>');
  const bLightingJsPos = bBody.indexOf('<script src="../js/lighting.js?v=7" defer></script>');
  assert.ok(bMotionJsPos > 0, 'buttons/index.html 必须升级 ../js/motion.js?v=24');
  assert.ok(bSkinJsPos > bMotionJsPos, 'buttons/index.html 必须升级 ../js/midautumn-skin.js?v=8');
  assert.ok(bLightingJsPos > bSkinJsPos, 'buttons/index.html 必须在 ../js/midautumn-skin.js?v=8 之后挂载 ../js/lighting.js?v=7');

  // 1.3 烂梗库 memes/index.html
  const memesHtml = readText('memes/index.html');
  const mHead = memesHtml.slice(0, memesHtml.indexOf('</head>'));
  const mBody = memesHtml.slice(memesHtml.indexOf('<body>'));

  const mFestPos = mHead.indexOf('xsl_festival_skin_pref');
  const mLightScriptPos = mHead.indexOf('xsl_lighting_pref_v2');
  const mMotionCssPos = mHead.indexOf('../css/motion.css?v=24');
  const mBankCssPos = mHead.indexOf('meme-bank.css?v=8');
  const mLastStyleClose = mHead.lastIndexOf('</style>');
  const mLightCssMatch = /<link\s+rel="stylesheet"\s+href="\.\.\/css\/lighting\.css\?v=5"\s+media="\(min-width:\s*769px\)\s+and\s+\(hover:\s*hover\)\s+and\s+\(pointer:\s*fine\)"\s*>/i.exec(mHead);
  assert.ok(mFestPos > 0 && mLightScriptPos > mFestPos, 'memes/index.html 光影预水合脚本必须紧跟节日皮肤预水合脚本之后');
  assert.ok(mMotionCssPos > mLightScriptPos, 'memes/index.html ../css/motion.css?v=24 必须位于光影预水合脚本之后');
  assert.ok(mBankCssPos > mMotionCssPos && mLastStyleClose > mBankCssPos, 'memes/index.html 必须按 motion.css -> meme-bank.css -> 窄屏 <style> 顺序加载');
  assert.ok(mLightCssMatch, 'memes/index.html 必须以精确桌面细指针 media 属性引入 ../css/lighting.css?v=5');
  const mLightCssPos = mLightCssMatch.index;
  const mMidCssPos = mHead.indexOf('../css/midautumn-skin.css?v=6');
  const mXmasCssPos = mHead.indexOf('../css/christmas-skin.css?v=2');
  assert.ok(mLightCssPos > mLastStyleClose, 'memes/index.html ../css/lighting.css?v=5 必须位于 meme-bank.css 与窄屏 </style> 之后');
  assert.ok(mMidCssPos > mLightCssPos && mXmasCssPos > mLightCssPos, 'memes/index.html ../css/lighting.css?v=5 必须位于节日皮肤样式表之前');

  const mMotionJsPos = mBody.indexOf('<script src="../js/motion.js?v=24" defer></script>');
  const mSkinJsPos = mBody.indexOf('<script src="../js/midautumn-skin.js?v=8" defer></script>');
  const mLightingJsPos = mBody.indexOf('<script src="../js/lighting.js?v=7" defer></script>');
  assert.ok(mMotionJsPos > 0, 'memes/index.html 必须升级 ../js/motion.js?v=24');
  assert.ok(mSkinJsPos > mMotionJsPos, 'memes/index.html 必须升级 ../js/midautumn-skin.js?v=8');
  assert.ok(mLightingJsPos > mSkinJsPos, 'memes/index.html 必须在 ../js/midautumn-skin.js?v=8 之后挂载 ../js/lighting.js?v=7');

  // 1.4 独立子页零侵入隔离（24xsl / calc / djxsl 完全零耦合；workshop 仅允许脚本 4B 预水合读取 xsl_lighting_pref_v2 跨页同步偏好，严禁引入主站 lighting CSS/JS/属性）
  for (const subPage of ['24xsl/index.html', 'calc/index.html', 'djxsl/index.html']) {
    const subHtml = readText(subPage);
    assert.ok(!/css\/lighting\.css\b/.test(subHtml), `${subPage} 严禁引入主站 css/lighting.css`);
    assert.ok(!/js\/lighting\.js\b/.test(subHtml), `${subPage} 严禁引入主站 js/lighting.js`);
    assert.ok(!subHtml.includes('xsl_lighting_pref_v2'), `${subPage} 严禁包含 xsl_lighting_pref_v2`);
    assert.ok(!subHtml.includes('data-lighting-v2'), `${subPage} 严禁包含 data-lighting-v2`);
  }
  const workshopHtml = readText('workshop/index.html');
  assert.ok(!/css\/lighting\.css\b/.test(workshopHtml), 'workshop/index.html 严禁引入主站 css/lighting.css');
  assert.ok(!/js\/lighting\.js\b/.test(workshopHtml), 'workshop/index.html 严禁引入主站 js/lighting.js');
  assert.ok(!workshopHtml.includes('data-lighting-v2'), 'workshop/index.html 严禁包含主站 data-lighting-v2');
});

test('2. <head> 光影预水合脚本 VM 行为（全三页）：桌面门禁、PiP 隔离、四时段边界、FOUC 防闪、无障碍与节日皮肤完全让渡', () => {
  const rolledOutPages = ['index.html', 'buttons/index.html', 'memes/index.html'];

  const boundaries = [
    ['2026-06-15T05:29:00', 'night', 'light'],
    ['2026-06-15T05:30:00', 'dawn', 'light'],
    ['2026-06-15T08:59:00', 'dawn', 'light'],
    ['2026-06-15T09:00:00', 'noon', 'light'],
    ['2026-06-15T16:29:00', 'noon', 'light'],
    ['2026-06-15T16:30:00', 'sunset', 'light'],
    ['2026-06-15T19:29:00', 'sunset', 'light'],
    ['2026-06-15T19:30:00', 'night', 'light'],
  ];

  for (const page of rolledOutPages) {
    // 2.1 移动端与粗指针设备 0 DOM 写入
    for (const opts of [
      { desktop: false, coarsePointer: false, isoDate: '2026-06-15T23:00:00' },
      { desktop: true, coarsePointer: true, isoDate: '2026-06-15T23:00:00' },
    ]) {
      const dom = runPagePreHydration(page, opts);
      const snap = dom.snapshotRootAttrs();
      assert.equal(snap.lightingV2, null, `${page} 非桌面精细指针设备不得设置 data-lighting-v2`);
      assert.equal(snap.lightingTime, null, `${page} 非桌面精细指针设备不得设置 data-lighting-time`);
      assert.equal(snap.lightingYield, null, `${page} 非桌面精细指针设备不得设置 data-lighting-yield`);
      assert.equal(dom.getMetaColorScheme(), 'light', `${page} 非桌面精细指针设备不得修改 color-scheme`);
    }

    // 2.2 四时段本地时钟精确边界与 color-scheme 映射
    for (const [isoDate, expectedTime, expectedScheme] of boundaries) {
      const dom = runPagePreHydration(page, { desktop: true, isoDate });
      const snap = dom.snapshotRootAttrs();
      assert.equal(snap.lightingV2, 'on');
      assert.equal(snap.lightingYield, 'false');
      assert.equal(snap.lightingMode, 'auto');
      assert.equal(snap.lightingMotion, 'dynamic');
      assert.equal(snap.lightingTime, expectedTime, `${page} ${isoDate} 应解析为 ${expectedTime}`);
      assert.equal(dom.getMetaColorScheme(), expectedScheme, `${page} ${isoDate} (${expectedTime}) color-scheme 应为 ${expectedScheme}`);
    }

    // 2.3 手动时段、静态动效偏好、系统减动效覆盖、非法 JSON 兜底与缺失 meta 补建
    const manualNight = runPagePreHydration(page, {
      desktop: true,
      isoDate: '2026-06-15T12:00:00',
      hasMetaColorScheme: false,
      storageEntries: {
        xsl_lighting_pref_v2: JSON.stringify({ mode: 'manual', time: 'night', motion: 'static' }),
      },
    });
    assert.equal(manualNight.snapshotRootAttrs().lightingMode, 'manual');
    assert.equal(manualNight.snapshotRootAttrs().lightingTime, 'night');
    assert.equal(manualNight.snapshotRootAttrs().lightingMotion, 'static');
    assert.equal(
      manualNight.getMetaColorScheme(),
      'light',
      `${page} 手动林夜（外夜内暖灯暖白内卡）应保持 color-scheme=light（含缺失 meta 自动补建）`,
    );

    const reducedOverride = runPagePreHydration(page, {
      desktop: true,
      reducedMotion: true,
      isoDate: '2026-06-15T12:00:00',
      storageEntries: {
        xsl_lighting_pref_v2: JSON.stringify({ mode: 'manual', time: 'dawn', motion: 'dynamic' }),
      },
    });
    assert.equal(reducedOverride.snapshotRootAttrs().lightingTime, 'dawn');
    assert.equal(reducedOverride.snapshotRootAttrs().lightingMotion, 'static', `${page} prefers-reduced-motion 必须强制 static`);
    assert.equal(reducedOverride.getMetaColorScheme(), 'light');

    const corruptStorage = runPagePreHydration(page, {
      desktop: true,
      isoDate: '2026-06-15T17:00:00',
      storageEntries: { xsl_lighting_pref_v2: '{bad json' },
    });
    assert.equal(corruptStorage.snapshotRootAttrs().lightingMode, 'auto');
    assert.equal(corruptStorage.snapshotRootAttrs().lightingTime, 'sunset');

    const blockedStorage = runPagePreHydration(page, {
      desktop: true,
      isoDate: '2026-06-15T22:00:00',
      storageThrows: true,
    });
    assert.equal(blockedStorage.snapshotRootAttrs().lightingTime, 'night');
    assert.equal(blockedStorage.getMetaColorScheme(), 'light', `${page} 存储受限时林夜仍应 FOUC-free 预写且保持 color-scheme=light`);

    // 2.4 圣诞与中秋皮肤完全让渡（连续执行两个 <head> 预水合脚本）
    const xmasNightYield = runPagePreHydration(
      page,
      {
        desktop: true,
        isoDate: '2026-12-25T23:30:00',
        storageEntries: {
          xsl_festival_skin_pref: 'christmas',
          xsl_lighting_pref_v2: JSON.stringify({ mode: 'manual', time: 'night', motion: 'dynamic' }),
        },
      },
      { includeFestivalScript: true },
    );
    assert.equal(xmasNightYield.snapshotRootAttrs().skin, 'christmas');
    assert.equal(xmasNightYield.snapshotRootAttrs().lightingV2, 'on');
    assert.equal(xmasNightYield.snapshotRootAttrs().lightingYield, 'true');
    assert.equal(xmasNightYield.snapshotRootAttrs().lightingTime, null, `${page} 圣诞皮肤激活时严禁保留 data-lighting-time`);
    assert.equal(xmasNightYield.getMetaColorScheme(), 'light', `${page} 圣诞皮肤激活时深夜也严禁将 color-scheme 改为 dark`);

    const midDayYield = runPagePreHydration(
      page,
      {
        desktop: true,
        isoDate: '2026-09-25T12:00:00',
        storageEntries: {
          xsl_festival_skin_pref: 'midautumn',
          xsl_lighting_pref_v2: JSON.stringify({ mode: 'manual', time: 'noon', motion: 'dynamic' }),
        },
      },
      { includeFestivalScript: true },
    );
    assert.equal(midDayYield.snapshotRootAttrs().skin, 'midautumn');
    assert.equal(midDayYield.snapshotRootAttrs().lightingYield, 'true');
    assert.equal(midDayYield.snapshotRootAttrs().lightingTime, null, `${page} 中秋皮肤激活时严禁保留 data-lighting-time`);
    assert.equal(midDayYield.getMetaColorScheme(), 'dark', `${page} 中秋皮肤激活时不得将其 dark color-scheme 覆写为 light`);
  }

  // 2.5 Document PiP (.memes-pip) 早期返回隔离守卫
  for (const page of ['buttons/index.html', 'memes/index.html']) {
    const pipDom = runPagePreHydration(page, {
      desktop: true,
      memesPip: true,
      isoDate: '2026-06-15T22:00:00',
    });
    const snap = pipDom.snapshotRootAttrs();
    assert.equal(snap.lightingV2, null, `${page} .memes-pip 窗口严禁设置 data-lighting-v2`);
    assert.equal(snap.lightingTime, null, `${page} .memes-pip 窗口严禁设置 data-lighting-time`);
    assert.equal(snap.lightingYield, null, `${page} .memes-pip 窗口严禁设置 data-lighting-yield`);
  }
});

test('3. js/motion.js 精准让渡守卫与 js/midautumn-skin.js 统一光影与皮肤中心弹层桥接', () => {
  const motionJs = readText('js/motion.js');
  assert.match(motionJs, /const hasLightingV2 = \(\) => document\.documentElement\.dataset\.lightingV2 === 'on';/);
  for (const fnName of ['initAmbientAurora', 'initDappledSunlight', 'initCursorDust', 'initClickRipple']) {
    const idx = motionJs.indexOf(`function ${fnName}(`);
    assert.ok(idx > 0, `缺少 ${fnName}`);
    const bodyHead = motionJs.slice(idx, idx + 220);
    assert.ok(bodyHead.includes('if (hasLightingV2()) return;'), `${fnName} 必须在 lightingV2 下短路让渡`);
  }
  assert.ok(
    motionJs.includes('if (hasLightingV2() && !document.documentElement.dataset.skin)'),
    'initCard3DTilt 必须在 lightingV2 常态下抑制通用白光斑与内联 box-shadow 过渡',
  );
  const tiltBlock = motionJs.slice(motionJs.indexOf('function initCard3DTilt()'), motionJs.indexOf('function initCursorDust()'));
  assert.ok(
    tiltBlock.includes("document.documentElement.dataset.lightingMotion === 'static'"),
    'initCard3DTilt 必须仅在 lightingMotion === static 时中止 3D 磁吸浮起（dynamic 模式恢复顺滑浮起）',
  );
  assert.ok(tiltBlock.includes('.fav-item'), 'initCard3DTilt 必须纳入 .fav-item 中意清单卡片');
  assert.ok(
    tiltBlock.includes("addEventListener('xsl-lighting-changed'"),
    'initCard3DTilt 必须监听 xsl-lighting-changed 并在切至 static 时立即调用 clearActive()',
  );
  assert.match(
    motionJs,
    /function syncBreezeState\(\)[\s\S]*?if \(hasLightingV2\(\)\) \{\s*stopBreeze\(true\);\s*return;\s*\}/,
    'initAmbientBreezeCanvas.syncBreezeState 必须在 lightingV2 下停帧让渡',
  );

  // 3.0 VM 行为实测：js/motion.js 动态 3D 卡片浮起（无白光斑 / 无内联 box-shadow 过渡）、static 让渡、圣诞金光斑保留与音符时段色盘同步
  const motionDom = createDomStub({ desktop: true, initialLightingV2: true });
  motionDom.root.setAttribute('data-lighting-motion', 'dynamic');
  motionDom.root.setAttribute('data-lighting-time', 'night');
  // 占位 #scrapbookCompanion 避免 initScrapbookCompanion 在轻量 DOM 桩中查询内部子按钮
  const existingCompanion = motionDom.makeStubEl('div');
  existingCompanion.id = 'scrapbookCompanion';
  motionDom.body.appendChild(existingCompanion);

  const songCard = motionDom.makeStubEl('div');
  songCard.className = 'song-item now-playing';
  songCard.getBoundingClientRect = () => ({ left: 100, top: 200, right: 500, bottom: 260, width: 400, height: 60 });
  motionDom.body.appendChild(songCard);

  const favCard = motionDom.makeStubEl('div');
  favCard.className = 'fav-item';
  favCard.getBoundingClientRect = () => ({ left: 100, top: 280, right: 500, bottom: 340, width: 400, height: 60 });
  motionDom.body.appendChild(favCard);

  const soundBtn = motionDom.makeStubEl('button');
  soundBtn.className = 'sound-btn';
  soundBtn.getBoundingClientRect = () => ({ left: 100, top: 360, right: 260, bottom: 404, width: 160, height: 44 });
  motionDom.body.appendChild(soundBtn);

  const memeLayout = motionDom.makeStubEl('main');
  memeLayout.className = 'layout';
  const masthead = motionDom.makeStubEl('header');
  masthead.className = 'masthead';
  const memeSection = motionDom.makeStubEl('section');
  memeSection.className = 'list-section';
  const memeResults = motionDom.makeStubEl('div');
  memeResults.className = 'results';
  const memeCard = motionDom.makeStubEl('article');
  memeCard.className = 'card';
  memeCard.getBoundingClientRect = () => ({ left: 120, top: 420, right: 720, bottom: 520, width: 600, height: 100 });
  memeResults.appendChild(memeCard);
  memeSection.appendChild(memeResults);
  memeLayout.appendChild(masthead);
  memeLayout.appendChild(memeSection);
  motionDom.body.appendChild(memeLayout);

  const pokerCard = motionDom.makeStubEl('div');
  pokerCard.className = 'card';
  pokerCard.getBoundingClientRect = () => ({ left: 40, top: 40, right: 160, bottom: 200, width: 120, height: 160 });
  motionDom.body.appendChild(pokerCard);

  const playerBar = motionDom.makeStubEl('div');
  playerBar.id = 'playerBar';
  playerBar.getBoundingClientRect = () => ({ left: 200, top: 820, right: 1000, bottom: 880, width: 800, height: 60 });
  motionDom.body.appendChild(playerBar);

  vm.runInNewContext(motionJs, motionDom.sandbox);

  const flushMotionRafs = () => {
    const entries = [...motionDom.activeRafs.entries()];
    motionDom.activeRafs.clear();
    for (const [, cb] of entries) cb(1016);
  };

  // dynamic 模式下悬停 .song-item：启用 .motion-tilt-active、零内联 box-shadow 过渡、关闭白光斑
  motionDom.doc.dispatchEvent({ type: 'mousemove', target: songCard, clientX: 360, clientY: 220 });
  assert.equal(songCard.classList.contains('motion-tilt-active'), true, 'dynamic 模式下悬停 .song-item 必须激活 .motion-tilt-active');
  assert.equal(songCard.style.transition, '', 'lightingV2 常态卡片进入严禁写入内联 box-shadow transition');
  flushMotionRafs();
  assert.equal(songCard.style['--tz'], '4.5px', 'dynamic 模式下应写入 3D 浮起 --tz');
  assert.equal(songCard.style['--sc'], '1.012', 'dynamic 模式下应写入 3D 浮起 --sc');
  assert.equal(songCard.style['--glare-opacity'], '0', 'lightingV2 常态下必须抑制通用白色光斑 (--glare-opacity: 0)');
  assert.equal(songCard.style['--glare-x'], undefined, 'lightingV2 常态下不得写入 --glare-x');

  // dynamic 模式下悬停 .fav-item 中意清单卡片同步浮起，旧卡片进入 .motion-tilt-settling 弹性归位
  motionDom.doc.dispatchEvent({ type: 'mousemove', target: favCard, clientX: 250, clientY: 300 });
  assert.equal(songCard.classList.contains('motion-tilt-active'), false, '切至新卡片时应清理旧卡片倾斜状态');
  assert.equal(songCard.classList.contains('motion-tilt-settling'), true, 'dynamic 模式下离开卡片应进入 .motion-tilt-settling 丝滑回弹（避免瞬跳）');
  assert.equal(favCard.classList.contains('motion-tilt-active'), true, 'dynamic 模式下 .fav-item 必须同步支持浮起');
  assert.equal(favCard.style.transition, '', '.fav-item 在 lightingV2 下同样严禁内联 box-shadow transition');
  flushMotionRafs();
  assert.equal(favCard.style['--glare-opacity'], '0', '.fav-item 在 lightingV2 下同样抑制白色光斑');

  // dynamic 模式下悬停按钮墙 .sound-btn 与烂梗库 .masthead ~ section .card 同步无闪烁 3D 浮起，独立扑克 .card 不受干扰
  motionDom.doc.dispatchEvent({ type: 'mousemove', target: soundBtn, clientX: 180, clientY: 380 });
  assert.equal(soundBtn.classList.contains('motion-tilt-active'), true, 'dynamic 模式下 .sound-btn 必须支持 3D 浮起');
  assert.equal(soundBtn.style.transition, '', '.sound-btn 在 lightingV2 下严禁写入内联 box-shadow transition');
  flushMotionRafs();
  assert.equal(soundBtn.style['--tz'], '4.5px', '.sound-btn 应写入 --tz');
  assert.equal(soundBtn.style['--glare-opacity'], '0', '.sound-btn 在 lightingV2 下必须抑制白色光斑');

  motionDom.doc.dispatchEvent({ type: 'mousemove', target: memeCard, clientX: 400, clientY: 460 });
  assert.equal(memeCard.classList.contains('motion-tilt-active'), true, 'dynamic 模式下烂梗库 .masthead ~ section .card 必须支持 3D 浮起');
  assert.equal(memeCard.style.transition, '', '烂梗库 .card 在 lightingV2 下严禁写入内联 box-shadow transition');
  flushMotionRafs();
  assert.equal(memeCard.style['--tz'], '4.5px', '烂梗库 .card 应写入 --tz');
  assert.equal(memeCard.style['--glare-opacity'], '0', '烂梗库 .card 在 lightingV2 下必须抑制白色光斑');

  motionDom.doc.dispatchEvent({ type: 'mousemove', target: pokerCard, clientX: 100, clientY: 120 });
  assert.equal(pokerCard.classList.contains('motion-tilt-active'), false, '无 .masthead ~ section 祖先的独立 .card（如 24xsl 扑克牌）不得被误激活倾斜');
  motionDom.doc.dispatchEvent({ type: 'mousemove', target: favCard, clientX: 250, clientY: 300 });

  // 切至 static 模式并派发 xsl-lighting-changed：立即 clearActive + 清空 settling 并完全让渡
  motionDom.root.setAttribute('data-lighting-motion', 'static');
  motionDom.win.dispatchEvent(new motionDom.sandbox.CustomEvent('xsl-lighting-changed', { detail: { motion: 'static' } }));
  assert.equal(favCard.classList.contains('motion-tilt-active'), false, '切至 static 后 xsl-lighting-changed 必须立即清除 .motion-tilt-active');
  assert.equal(favCard.classList.contains('motion-tilt-settling'), false, '切至 static 后必须立即清理 .motion-tilt-settling');
  assert.equal(favCard.style['--sc'], '1', 'clearActive 后 --sc 必须归位 1');
  motionDom.doc.dispatchEvent({ type: 'mousemove', target: songCard, clientX: 300, clientY: 230 });
  assert.equal(songCard.classList.contains('motion-tilt-active'), false, 'static 模式下 mousemove 必须完全让渡不激活倾斜');

  // 圣诞皮肤激活时保留圣诞金色光斑 --glare-*
  motionDom.root.setAttribute('data-skin', 'christmas');
  motionDom.doc.dispatchEvent({ type: 'mousemove', target: songCard, clientX: 350, clientY: 220 });
  assert.equal(songCard.classList.contains('motion-tilt-active'), true, '圣诞皮肤下应保留 3D 卡片浮起');
  flushMotionRafs();
  assert.equal(songCard.style['--glare-opacity'], '0.85', '圣诞皮肤下必须保留金色光斑 --glare-opacity');
  assert.ok(songCard.style['--glare-x'] && songCard.style['--glare-y'], '圣诞皮肤下必须保留 --glare-x 与 --glare-y');
  motionDom.root.removeAttribute('data-skin');
  motionDom.win.dispatchEvent(new motionDom.sandbox.CustomEvent('xsl-skin-changed', { detail: { skin: 'default' } }));

  // WCAG 2.2.2 静态守卫回归：isLightingV2Static() 覆盖音符、频谱、星光爆发、歌签与按钮冲击波
  for (const guardedFn of ['initMelodyNotesEmitter', 'initPlayerSpectrum', 'createStampBurst', 'openFortuneCard', 'initButtonShockwaves']) {
    const fnPos = motionJs.indexOf(`function ${guardedFn}(`);
    assert.ok(fnPos > 0, `缺少 ${guardedFn}`);
    const nextFnPos = motionJs.indexOf('\n  function ', fnPos + 1);
    const fnBody = nextFnPos > fnPos ? motionJs.slice(fnPos, nextFnPos) : motionJs.slice(fnPos);
    assert.ok(
      fnBody.includes('isLightingV2Static()'),
      `${guardedFn} 必须接入 isLightingV2Static() 静态守卫`,
    );
  }

  // initMelodyNotesEmitter：static 态必须严格静默，切回 dynamic 后按四时段音符色盘联动发射
  const melodyInterval = [...motionDom.intervals.values()].find(item => item.ms === 1800);
  assert.ok(melodyInterval, 'initMelodyNotesEmitter 应注册 1800ms 音符喷涌定时器');
  motionDom.root.setAttribute('data-lighting-time', 'dawn');
  const beforeStaticNotes = motionDom.body.querySelectorAll('.ambient-melody-note').length;
  melodyInterval.fn();
  assert.equal(
    motionDom.body.querySelectorAll('.ambient-melody-note').length,
    beforeStaticNotes,
    'data-lighting-motion="static" 时 initMelodyNotesEmitter 必须静默不发射旋律音符',
  );

  // 恢复 dynamic 态再校验四时段色盘联动
  motionDom.root.setAttribute('data-lighting-motion', 'dynamic');
  const expectedNotePalettes = {
    dawn: ['#5f8d9a', '#c9986b', '#7fa7b0'],
    noon: ['#6a8c52', '#a8b870', '#84a064'],
    sunset: ['#b46c54', '#d69d6e', '#9c6b74'],
    night: ['#557190', '#c99442', '#7d98b6'],
  };
  for (const [phase, palette] of Object.entries(expectedNotePalettes)) {
    motionDom.root.setAttribute('data-lighting-time', phase);
    const beforeNotes = motionDom.body.querySelectorAll('.ambient-melody-note').length;
    melodyInterval.fn();
    const notes = motionDom.body.querySelectorAll('.ambient-melody-note');
    assert.equal(notes.length, beforeNotes + 1, `${phase} 时段播放中应发射旋律音符`);
    const latestColor = notes[notes.length - 1].style.color;
    assert.ok(palette.includes(latestColor), `${phase} 时段音符颜色 ${latestColor} 应落入和谐色盘 ${palette.join(', ')}`);
  }

  // VM 实测 js/midautumn-skin.js 在 lightingV2 开启 vs 关闭（子页）的桥接行为
  const skinJs = readText('js/midautumn-skin.js');
  assert.ok(skinJs.includes('.lighting-phase-btn') && skinJs.includes('.lighting-motion-toggle'), '弹层键盘导航必须纳入光影时段与动效控件');

  // 3.1 开启 data-lighting-v2="on"（主站桌面）
  const desktopDom = createDomStub({ desktop: true, initialLightingV2: true, storageEntries: { xsl_festival_skin_pref: 'default' } });
  const headerActions = desktopDom.makeStubEl('div');
  headerActions.className = 'header-actions';
  const skinBtn = desktopDom.makeStubEl('button');
  skinBtn.id = 'festivalSkinBtn';
  skinBtn.className = 'skin-switch-btn';
  const iconSpan = desktopDom.makeStubEl('span');
  iconSpan.className = 'skin-switch-icon';
  const labelSpan = desktopDom.makeStubEl('span');
  labelSpan.className = 'skin-switch-label';
  const badgeSpan = desktopDom.makeStubEl('span');
  badgeSpan.className = 'skin-switch-badge';
  skinBtn.appendChild(iconSpan);
  skinBtn.appendChild(labelSpan);
  skinBtn.appendChild(badgeSpan);
  headerActions.appendChild(skinBtn);
  desktopDom.body.appendChild(headerActions);

  let currentPhaseMeta = { icon: '🌿', label: '光影 · 晴午', phaseLabel: '晴午', title: '光影与皮肤中心 · 晴午' };
  desktopDom.win.XSLLighting = {
    getTriggerMeta: () => currentPhaseMeta,
  };

  vm.runInNewContext(skinJs, desktopDom.sandbox);

  assert.equal(typeof desktopDom.win.XSLFestivalSkin.getPopoverSlot, 'function');
  assert.equal(typeof desktopDom.win.XSLFestivalSkin.repositionPopover, 'function');
  assert.equal(iconSpan.textContent, '🌿');
  assert.equal(labelSpan.textContent, '光影 · 晴午');

  // xsl-lighting-changed 实时刷新主触发按钮
  currentPhaseMeta = { icon: '🌙', label: '光影 · 林夜', phaseLabel: '林夜', title: '光影与皮肤中心 · 林夜' };
  desktopDom.win.dispatchEvent(new desktopDom.sandbox.CustomEvent('xsl-lighting-changed', { detail: { time: 'night' } }));
  assert.equal(iconSpan.textContent, '🌙');
  assert.equal(labelSpan.textContent, '光影 · 林夜');

  // 点击打开弹层：注入 #lightingPopoverSlot + 派发 xsl-skin-popover-ready
  skinBtn.click();
  const slot = desktopDom.win.XSLFestivalSkin.getPopoverSlot();
  assert.ok(slot, '主站桌面端打开弹层后必须提供 #lightingPopoverSlot');
  const popover = desktopDom.doc.getElementById('festivalSkinPopover');
  assert.ok(popover.innerHTML.includes('✨ 光影与皮肤中心'), '主站桌面端弹层标题应升级为「✨ 光影与皮肤中心」');
  assert.ok(popover.innerHTML.includes('class="skin-section-label"'), '弹层应包含节日皮肤分组标题');
  const readyEvent = desktopDom.dispatchedEvents.find(e => e.type === 'xsl-skin-popover-ready');
  assert.ok(readyEvent && readyEvent.detail && readyEvent.detail.slot === slot, '构建弹层后必须派发 xsl-skin-popover-ready 并传递 slot');

  // 切到圣诞皮肤时保留圣诞专属触发文案
  desktopDom.win.XSLFestivalSkin.setPreference('christmas');
  assert.equal(labelSpan.textContent, '圣诞');
  assert.equal(badgeSpan.hidden, false);

  // 3.1b 按钮墙与烂梗库在 data-lighting-v2="on" 时同样接入统一「光影与皮肤中心」弹层桥接
  for (const [subPath, hostClass] of [['/buttons/', 'banner-top'], ['/memes/', 'header-actions']]) {
    const rolledDom = createDomStub({
      desktop: true,
      initialLightingV2: true,
      pathname: subPath,
      storageEntries: { xsl_festival_skin_pref: 'default' },
    });
    const host = rolledDom.makeStubEl('div');
    host.className = hostClass;
    const btn = rolledDom.makeStubEl('button');
    btn.id = 'festivalSkinBtn';
    btn.className = 'skin-switch-btn';
    host.appendChild(btn);
    rolledDom.body.appendChild(host);
    rolledDom.win.XSLLighting = {
      getTriggerMeta: () => ({ icon: '🌅', label: '光影 · 晨露', phaseLabel: '晨露', title: '光影与皮肤中心 · 晨露' }),
    };
    vm.runInNewContext(skinJs, rolledDom.sandbox);
    btn.click();
    const rolledSlot = rolledDom.win.XSLFestivalSkin.getPopoverSlot();
    assert.ok(rolledSlot, `${subPath} 启用 lightingV2 后必须注入 #lightingPopoverSlot`);
    const rolledPop = rolledDom.doc.getElementById('festivalSkinPopover');
    assert.ok(rolledPop.innerHTML.includes('✨ 光影与皮肤中心'), `${subPath} 弹层标题必须升级为「✨ 光影与皮肤中心」`);
    const rolledReady = rolledDom.dispatchedEvents.find(e => e.type === 'xsl-skin-popover-ready');
    assert.ok(rolledReady && rolledReady.detail && rolledReady.detail.slot === rolledSlot, `${subPath} 必须派发 xsl-skin-popover-ready`);
  }

  // 3.2 未设置 data-lighting-v2 时（非光影回退）保持原版节日弹层，零注入
  const subpageDom = createDomStub({ desktop: true, initialLightingV2: false, pathname: '/buttons/' });
  const subHeader = subpageDom.makeStubEl('div');
  subHeader.className = 'banner-top';
  const subBtn = subpageDom.makeStubEl('button');
  subBtn.id = 'festivalSkinBtn';
  subBtn.className = 'skin-switch-btn';
  subHeader.appendChild(subBtn);
  subpageDom.body.appendChild(subHeader);
  vm.runInNewContext(skinJs, subpageDom.sandbox);
  subBtn.click();
  assert.equal(subpageDom.win.XSLFestivalSkin.getPopoverSlot(), null, '未开启 lightingV2 时不得注入 #lightingPopoverSlot');
  const subPop = subpageDom.doc.getElementById('festivalSkinPopover');
  assert.ok(subPop.innerHTML.includes('✨ 节日皮肤与氛围'), '未开启 lightingV2 时弹层标题必须保持原样');
  assert.ok(!subpageDom.dispatchedEvents.some(e => e.type === 'xsl-skin-popover-ready'), '未开启 lightingV2 时不得派发 xsl-skin-popover-ready');
});

test('4. css/lighting.css 光学规范、性能红线、零 oklch、零行级 backdrop-filter 与无障碍降级校验', () => {
  assert.ok(fileExists('css/lighting.css'), 'css/lighting.css 必须存在');
  const rawCss = readText('css/lighting.css');
  const css = stripCssComments(rawCss);

  // 4.1 严禁规则
  assert.ok(!/\bin\s+oklch\b/i.test(css), 'css/lighting.css 严禁使用 in oklch（避免 Chromium 灰阶/透明渐变偏色缺陷）');
  assert.ok(css.includes('in oklab') && css.includes('--in-oklab'), 'css/lighting.css 应通过 --in-oklab 渐进启用 oklab 插值');
  assert.ok(!/<feTurbulence\b|feTurbulence/i.test(css), 'css/lighting.css 严禁使用 SVG <feTurbulence>');
  assert.ok(!/\bmix-blend-mode\s*:/i.test(css), 'css/lighting.css 严禁使用全屏/合成 mix-blend-mode');

  // 严禁在 transition 中过渡 box-shadow（强制 opacity 零重绘阴影抬升）
  const transitions = [...css.matchAll(/transition(?:-property)?\s*:([^;{}]+)/gi)].map(m => m[1]);
  for (const val of transitions) {
    assert.ok(!/\bbox-shadow\b/i.test(val), `css/lighting.css 严禁过渡 box-shadow: transition: ${val.trim()}`);
  }

  // backdrop-filter 模糊半径不得超过 14px，且歌曲列表行必须禁用 backdrop-filter
  const blurValues = [...css.matchAll(/backdrop-filter\s*:[^;{}]*blur\(\s*([\d.]+)px\s*\)/gi)].map(m => Number(m[1]));
  for (const px of blurValues) {
    assert.ok(px <= 14, `css/lighting.css backdrop-filter blur(${px}px) 超过 14px 上限`);
  }
  assert.match(
    css,
    /\.song-item[\s\S]{0,240}backdrop-filter\s*:\s*none\s*!important/,
    'css/lighting.css 必须确保 .song-item 列表行保持 backdrop-filter: none !important',
  );

  // 4.2 根作用域隔离、四时段 Token 完备性与悬停零闪烁 / 3D 浮起 / 前景 FX / 光束呼吸回归守卫
  assert.ok(css.includes('data-lighting-v2="on"') && css.includes(':not([data-skin])'), 'css/lighting.css 必须限定在 data-lighting-v2="on" 且排除节日皮肤');
  for (const phase of ['dawn', 'noon', 'sunset', 'night']) {
    assert.ok(css.includes(`data-lighting-time="${phase}"`), `css/lighting.css 必须定义 ${phase} 时段 Token 与样式`);
  }

  // 永久防悬停底色闪烁：四时段 --row-bg / --row-hover-bg / --row-selected-bg 严禁出现任何 gradient(
  for (const varName of ['--row-bg', '--row-hover-bg', '--row-selected-bg']) {
    const matches = [...css.matchAll(new RegExp(`(?<![A-Za-z0-9_-])${varName}\\s*:\\s*([^;{}]+)`, 'g'))];
    assert.ok(matches.length >= 4, `css/lighting.css 四时段均必须声明 ${varName}（当前 ${matches.length} 处）`);
    for (const [, val] of matches) {
      assert.ok(
        !/gradient\(/i.test(val),
        `css/lighting.css ${varName} 严禁使用渐变（防止悬停 background-image 瞬切透底闪烁）: ${val.trim()}`,
      );
    }
  }

  // 显式 background-color + background-image 长属性（替代 shorthand background 防止透明底色过渡）
  const cssRuleBodies = [...css.matchAll(/\{([^{}]+)\}/g)].map(m => m[1]);
  const hasRuleContaining = (...regexes) =>
    cssRuleBodies.some(body => regexes.every(re => re.test(body)));
  assert.ok(
    hasRuleContaining(/background-color\s*:\s*var\(--row-bg\)\s*!important/, /background-image\s*:\s*none\s*!important/),
    'css/lighting.css 列表行常态必须使用显式 background-color: var(--row-bg) + background-image: none 长属性',
  );
  assert.ok(
    hasRuleContaining(/background-color\s*:\s*var\(--row-hover-bg\)\s*!important/, /background-image\s*:\s*none\s*!important/),
    'css/lighting.css 列表行悬停必须使用显式 background-color: var(--row-hover-bg) + background-image: none 长属性',
  );
  assert.ok(
    hasRuleContaining(/background-color\s*:\s*var\(--row-selected-bg\)\s*!important/, /background-image\s*:\s*none\s*!important/),
    'css/lighting.css 列表行选中态必须使用显式 background-color: var(--row-selected-bg) + background-image: none 长属性',
  );
  assert.ok(
    hasRuleContaining(/background-color\s*:\s*var\(--solid-row\)\s*!important/, /background-image\s*:\s*var\(--playing-bg\)\s*!important/),
    'css/lighting.css 正在播放态必须为 --playing-bg 渐变搭配不透明 background-color: var(--solid-row) 兜底',
  );
  assert.ok(
    hasRuleContaining(/background-color\s*:\s*var\(--row-bg\)\s*!important/, /background-image\s*:\s*var\(--djxsl-row-bg\)\s*!important/),
    'css/lighting.css DJ.xsl 卡片常态必须为 --djxsl-row-bg 渐变搭配不透明 background-color 兜底',
  );
  assert.ok(
    hasRuleContaining(/background-color\s*:\s*var\(--row-hover-bg\)\s*!important/, /background-image\s*:\s*var\(--djxsl-row-hover-bg\)\s*!important/),
    'css/lighting.css DJ.xsl 卡片悬停态必须为 --djxsl-row-hover-bg 渐变搭配不透明 background-color 兜底',
  );

  // 动态 3D 卡片磁吸浮起规则（含 :not(:active) 保护点按反馈，并在 static / reduced-motion 下关闭）
  const tiltRuleMatch = css.match(/\[data-lighting-motion="dynamic"\][^{]*\.motion-tilt-active:not\(:active\)\s*\{([^}]*)\}/);
  assert.ok(tiltRuleMatch, 'css/lighting.css 必须包含 [data-lighting-motion="dynamic"] 下的 .motion-tilt-active:not(:active) 3D 浮起规则');
  assert.match(tiltRuleMatch[1], /perspective\(1000px\)/, '动态 3D 浮起规则必须包含 perspective(1000px)');
  assert.match(tiltRuleMatch[1], /translate3d\(var\(--tx/, '动态 3D 浮起规则必须读取 var(--tx/--ty/--tz)');
  assert.match(tiltRuleMatch[1], /rotateX\(var\(--rx/, '动态 3D 浮起规则必须读取 var(--rx)');
  assert.match(tiltRuleMatch[1], /rotateY\(var\(--ry/, '动态 3D 浮起规则必须读取 var(--ry)');
  assert.match(tiltRuleMatch[1], /scale\(var\(--sc/, '动态 3D 浮起规则必须读取 var(--sc)');
  assert.match(
    css,
    /\[data-lighting-motion="static"\][^{]*\.motion-tilt-active[^{]*\{[^}]*transform\s*:\s*none\s*!important/,
    'css/lighting.css static 静态模式必须禁用 .motion-tilt-active 变换',
  );
  const reducedMotionCss = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  assert.match(
    reducedMotionCss,
    /\.motion-tilt-active[^{]*\{[^}]*transform\s*:\s*none\s*!important/,
    'css/lighting.css prefers-reduced-motion: reduce 必须禁用 .motion-tilt-active 变换',
  );

  // 前景微互动画布 #xslLightingFxCanvas 与互质周期光束呼吸 @keyframes xslBeamBreath
  const fxCanvasRules = [...css.matchAll(/(?:#xslLightingFxCanvas|\.xsl-lighting-fx-canvas)[^{]*\{([^}]*)\}/g)].map(m => m[1]);
  assert.ok(
    fxCanvasRules.some(body => /position\s*:\s*fixed/.test(body) && /pointer-events\s*:\s*none/.test(body) && /z-index\s*:\s*95\b/.test(body)),
    'css/lighting.css 必须为 #xslLightingFxCanvas / .xsl-lighting-fx-canvas 配置 position: fixed; pointer-events: none; z-index: 95',
  );
  assert.ok(
    css.includes('@keyframes xslBeamBreath') && /animation\s*:[^;{}]*xslBeamBreath/.test(css),
    'css/lighting.css 必须定义并挂载 @keyframes xslBeamBreath 光束呼吸动画',
  );
  assert.match(
    css,
    /\[data-lighting-motion="static"\][^{]*(?:#xslLightingFxCanvas|\.xsl-lighting-fx-canvas)[^{]*\{[^}]*display\s*:\s*none\s*!important/,
    'css/lighting.css static 静态模式必须隐藏 #xslLightingFxCanvas',
  );
  assert.match(
    reducedMotionCss,
    /(?:#xslLightingFxCanvas|\.xsl-lighting-fx-canvas)[^{]*\{[^}]*display\s*:\s*none\s*!important/,
    'css/lighting.css prefers-reduced-motion: reduce 必须隐藏 #xslLightingFxCanvas',
  );

  const nightRootBlockMatch = css.match(/:root[^{]*\[data-lighting-time="night"\][^{]*\{([^}]*)\}/);
  assert.ok(nightRootBlockMatch, 'css/lighting.css 必须定义 :root 林夜时段令牌块');
  assert.match(
    nightRootBlockMatch[1],
    /\bcolor-scheme\s*:\s*light\b/i,
    'css/lighting.css 林夜（外夜内暖灯：亮色暖白内卡）必须声明 color-scheme: light，保障原生表单控件与滚动条浅色渲染',
  );
  assert.ok(
    !/\bcolor-scheme\s*:\s*dark\b/i.test(nightRootBlockMatch[1]),
    'css/lighting.css 林夜根节点不得声明 color-scheme: dark',
  );
  assert.ok(css.includes('data-lighting-yield="true"'), 'css/lighting.css 必须在皮肤让渡时隐藏光影舞台与画布');

  // 4.3 滚动冻结、WCAG 2.2.2 静态模式与三项系统无障碍媒体查询
  assert.ok(css.includes('motion-scrolling'), 'css/lighting.css 必须在 html.motion-scrolling 时暂停动画');
  assert.ok(css.includes('data-lighting-motion="static"'), 'css/lighting.css 必须支持 WCAG 2.2.2 static 静态模式');
  assert.ok(css.includes('prefers-reduced-motion: reduce'), 'css/lighting.css 必须包含 prefers-reduced-motion: reduce 降级');
  assert.ok(css.includes('prefers-reduced-transparency: reduce'), 'css/lighting.css 必须包含 prefers-reduced-transparency: reduce 降级');
  assert.ok(css.includes('forced-colors: active'), 'css/lighting.css 必须包含 forced-colors: active 高对比降级');

  // 4.4 按钮墙 / 烂梗库 / 跨页续播条跨页推广样式契约
  const parsedRules = extractCssRules(css);

  // 双根选择器令牌矩阵（无 .theme-xiaosonglu 仍完整命中 + :not(.memes-pip) 隔离）
  assert.ok(css.includes(':not(.memes-pip)'), 'css/lighting.css 必须包含 :not(.memes-pip) 画中画隔离');
  for (const phase of ['dawn', 'noon', 'sunset', 'night']) {
    const tokenRule = parsedRules.find((rule) => {
      if (!/--row-bg\s*:/.test(rule.body)) return false;
      const sels = splitCssSelectors(rule.selector);
      const hasNonThemeHtml = sels.some(
        s => !s.includes('.theme-xiaosonglu')
          && s.includes('html')
          && s.includes('[data-lighting-v2="on"]')
          && s.includes(':not([data-skin])')
          && s.includes(':not(.memes-pip)')
          && s.includes(`[data-lighting-time="${phase}"]`),
      );
      return hasNonThemeHtml;
    });
    assert.ok(
      tokenRule,
      `css/lighting.css ${phase} 令牌块必须包含不依赖 .theme-xiaosonglu 且含 :not(.memes-pip) 的 html 根选择器`,
    );
  }

  // .sound-btn 与 .masthead ~ section .card 严禁开启 backdrop-filter blur，且显式 backdrop-filter: none !important
  const soundBtnNoneRule = parsedRules.find(
    r => splitCssSelectors(r.selector).some(s => selectorTargetsElement(s, '.sound-btn'))
      && /backdrop-filter\s*:\s*none\s*!important/i.test(r.body),
  );
  assert.ok(soundBtnNoneRule, 'css/lighting.css 必须为 .sound-btn 显式设置 backdrop-filter: none !important');
  const memeCardNoneRule = parsedRules.find(
    r => splitCssSelectors(r.selector).some(s => s.includes('.masthead ~ section .card') && selectorTargetsElement(s, '.card'))
      && /backdrop-filter\s*:\s*none\s*!important/i.test(r.body),
  );
  assert.ok(memeCardNoneRule, 'css/lighting.css 必须为 .masthead ~ section .card 显式设置 backdrop-filter: none !important');
  for (const rule of parsedRules) {
    if (!/backdrop-filter\s*:[^;]*blur\(/i.test(rule.body)) continue;
    for (const sel of splitCssSelectors(rule.selector)) {
      assert.ok(
        !selectorTargetsElement(sel, '.sound-btn'),
        `css/lighting.css 严禁在 .sound-btn 上启用 backdrop-filter blur: ${sel}`,
      );
      assert.ok(
        !(sel.includes('.masthead ~ section .card') && selectorTargetsElement(sel, '.card')),
        `css/lighting.css 严禁在 .masthead ~ section .card 上启用 backdrop-filter blur: ${sel}`,
      );
    }
  }

  // .sound-btn:not(.playing)::after（零重绘阴影）与 .sound-btn.playing::after（保留 ♫ 徽章 opacity: 1）
  assert.ok(
    parsedRules.some(r => splitCssSelectors(r.selector).some(s => s.includes('.sound-btn:not(.playing)::after'))),
    'css/lighting.css 必须使用 .sound-btn:not(.playing)::after 实现零重绘阴影抬升以避让播放徽章',
  );
  const soundPlayingAfter = parsedRules.find(
    r => splitCssSelectors(r.selector).some(s => s.includes('.sound-btn.playing::after'))
      && /opacity\s*:\s*1\b/.test(r.body),
  );
  assert.ok(soundPlayingAfter, 'css/lighting.css 必须保留 .sound-btn.playing::after 且显式声明 opacity: 1');

  // 严禁覆盖 sticky / top-layer / fixed 容器的 position: relative
  for (const protectedTarget of ['.player-card', '#submission-dialog', '.cross-page-song-player', '.edit-float']) {
    for (const rule of parsedRules) {
      if (!/\bposition\s*:\s*relative\b/i.test(rule.body)) continue;
      for (const sel of splitCssSelectors(rule.selector)) {
        assert.ok(
          !selectorTargetsElement(sel, protectedTarget),
          `css/lighting.css 严禁对 ${protectedTarget} 写入 position: relative（会破坏 sticky/dialog/fixed 定位）: ${sel}`,
        );
      }
    }
  }

  // 烂梗库当前页签 .site-tab[aria-current] 与跨页播放器 .cross-page-song-player（且不触碰 .xsp-mode[data-mode="single"]::after）
  assert.ok(
    css.includes('.site-tab[aria-current]'),
    'css/lighting.css 必须为 .site-tab[aria-current] 同步提供激活书签样式',
  );
  assert.ok(
    css.includes('.cross-page-song-player'),
    'css/lighting.css 必须完整覆盖 .cross-page-song-player 跨页续播条样式',
  );
  assert.ok(
    !css.includes('.xsp-mode[data-mode="single"]::after'),
    'css/lighting.css 严禁覆盖 .xsp-mode[data-mode="single"]::after 保留的 "1" 徽章伪元素',
  );

  // 林夜暗夜背景外景文字高对比度（.cat-title 与 .section-head h2）
  const nightCatTitle = parsedRules.find(
    r => splitCssSelectors(r.selector).some(s => s.includes('[data-lighting-time="night"]') && s.includes('.cat-title'))
      && /\bcolor\s*:/.test(r.body),
  );
  assert.ok(nightCatTitle, 'css/lighting.css 林夜模式必须为 .cat-title 提供浅色高对比度外景文字样式');
  const nightSectionH2 = parsedRules.find(
    r => splitCssSelectors(r.selector).some(s => s.includes('[data-lighting-time="night"]') && /\.section-head\s+h2\b/.test(s))
      && /\bcolor\s*:/.test(r.body),
  );
  assert.ok(nightSectionH2, 'css/lighting.css 林夜模式必须为 .section-head h2 提供浅色高对比度外景文字样式');
});

test('5. js/lighting.js 契约与 VM 行为：桌面门禁、单 RAF 离线精灵、WCAG 2.2.2 静默、滚屏停帧与节日皮肤让渡握手', () => {
  assert.ok(fileExists('js/lighting.js'), 'js/lighting.js 必须存在');
  const lightingJs = readText('js/lighting.js');

  // 语法校验 + 静态契约
  assert.doesNotThrow(() => new vm.Script(lightingJs, { filename: 'js/lighting.js' }), 'js/lighting.js 语法必须合法');
  assert.ok(lightingJs.includes('(min-width: 769px) and (hover: hover) and (pointer: fine)'), 'js/lighting.js 必须使用精确桌面细指针门禁');
  assert.ok(lightingJs.includes('xsl_lighting_pref_v2'), 'js/lighting.js 必须使用 xsl_lighting_pref_v2 存储键');
  assert.ok(lightingJs.includes('xsl-skin-changed'), 'js/lighting.js 必须监听 xsl-skin-changed');
  assert.ok(lightingJs.includes('xsl-lighting-changed'), 'js/lighting.js 必须派发 xsl-lighting-changed');
  assert.ok(lightingJs.includes('xsl-ambience-changed'), 'js/lighting.js 必须派发 xsl-ambience-changed 以联动桌宠徽章');
  assert.ok(lightingJs.includes('xsl-skin-popover-ready'), 'js/lighting.js 必须监听 xsl-skin-popover-ready');
  assert.ok(lightingJs.includes('motion-scrolling') && lightingJs.includes('motion-scroll-idle'), 'js/lighting.js 必须复用 motion-scrolling / motion-scroll-idle 滚动冻结机制');
  assert.ok(!/\.shadowBlur\s*=/.test(lightingJs), 'js/lighting.js 严禁在画布粒子循环中使用高开销 ctx.shadowBlur');
  // 白昼三态（晨露/晴午/暮金）离线程序化矢量精灵与周期清风飞絮事件契约
  for (const baker of ['bakeDewdropSprite', 'bakeDandelionSprite', 'bakeBokehOrbSprite', 'bakeBeamedNoteSprite']) {
    assert.ok(
      new RegExp(`function\\s+${baker}\\s*\\(`).test(lightingJs),
      `js/lighting.js 必须包含白昼离线程序化精灵工厂 ${baker}`,
    );
  }
  for (const flurryId of ['dawn-dew-flurry', 'noon-komorebi-flurry', 'sunset-dandelion-drift']) {
    assert.ok(lightingJs.includes(flurryId), `js/lighting.js 必须声明白昼周期清风飞絮事件 ${flurryId}`);
  }
  assert.ok(
    lightingJs.includes('spawnDaylightFlurry') && lightingJs.includes('renderDaylightFlurry'),
    'js/lighting.js 必须包含白昼周期清风飞絮调度 spawnDaylightFlurry / renderDaylightFlurry',
  );

  // 5.1 移动端 / 粗指针零挂载、0 RAF
  const mobileDom = createDomStub({ desktop: false, isoDate: '2026-06-15T22:00:00' });
  vm.runInNewContext(lightingJs, mobileDom.sandbox);
  assert.equal(mobileDom.doc.getElementById('xslLightingStage'), null, '移动端不得挂载 #xslLightingStage');
  assert.equal(mobileDom.doc.getElementById('xslLightingCanvas'), null, '移动端不得挂载 #xslLightingCanvas');
  assert.equal(mobileDom.doc.getElementById('xslLightingFxCanvas'), null, '移动端不得挂载 #xslLightingFxCanvas');
  assert.equal(mobileDom.getTotalRafCalls(), 0, '移动端必须 0 RAF 启动');
  assert.equal(mobileDom.snapshotRootAttrs().lightingV2, null, '移动端不得设置 data-lighting-v2');

  const coarseDom = createDomStub({ desktop: true, coarsePointer: true, isoDate: '2026-06-15T22:00:00' });
  vm.runInNewContext(lightingJs, coarseDom.sandbox);
  assert.equal(coarseDom.doc.getElementById('xslLightingStage'), null, '粗指针平板不得挂载 #xslLightingStage');
  assert.equal(coarseDom.doc.getElementById('xslLightingCanvas'), null, '粗指针平板不得挂载 #xslLightingCanvas');
  assert.equal(coarseDom.doc.getElementById('xslLightingFxCanvas'), null, '粗指针平板不得挂载 #xslLightingFxCanvas');
  assert.equal(coarseDom.getTotalRafCalls(), 0, '粗指针平板必须 0 RAF 启动');

  // 5.1b Document PiP (.memes-pip) 窗口 0 挂载、0 RAF
  const pipDom = createDomStub({ desktop: true, memesPip: true, pathname: '/memes/', isoDate: '2026-06-15T22:00:00' });
  vm.runInNewContext(lightingJs, pipDom.sandbox);
  assert.equal(pipDom.doc.getElementById('xslLightingStage'), null, '.memes-pip 画中画窗口不得挂载 #xslLightingStage');
  assert.equal(pipDom.doc.getElementById('xslLightingCanvas'), null, '.memes-pip 画中画窗口不得挂载 #xslLightingCanvas');
  assert.equal(pipDom.doc.getElementById('xslLightingFxCanvas'), null, '.memes-pip 画中画窗口不得挂载 #xslLightingFxCanvas');
  assert.equal(pipDom.getTotalRafCalls(), 0, '.memes-pip 画中画窗口必须 0 RAF 启动');
  assert.equal(pipDom.snapshotRootAttrs().lightingV2, null, '.memes-pip 画中画窗口不得设置 data-lighting-v2');

  // 5.2 桌面端正常初始化、双画布挂载 + 单 RAF、手动切林夜、WCAG 2.2.2 静态开关、节日皮肤让渡握手与 destroy 清理
  const desktopDom = createDomStub({ desktop: true, isoDate: '2026-06-15T12:00:00' });
  vm.runInNewContext(lightingJs, desktopDom.sandbox);
  const api = desktopDom.win.XSLLighting;
  assert.ok(api, '桌面端必须暴露 window.XSLLighting API');
  for (const method of ['getState', 'setMode', 'setTime', 'setMotion', 'getTriggerMeta', 'renderControls', 'destroy']) {
    assert.equal(typeof api[method], 'function', `window.XSLLighting.${method} 必须为函数`);
  }
  const bgCanvas = desktopDom.doc.getElementById('xslLightingCanvas');
  const fxCanvas = desktopDom.doc.getElementById('xslLightingFxCanvas');
  assert.ok(desktopDom.doc.getElementById('xslLightingStage'), '桌面端必须挂载 #xslLightingStage');
  assert.ok(bgCanvas, '桌面端必须挂载背景粒子画布 #xslLightingCanvas');
  assert.ok(fxCanvas, '桌面端必须伴随挂载前景微互动画布 #xslLightingFxCanvas');
  assert.equal(fxCanvas.getAttribute('aria-hidden'), 'true', '#xslLightingFxCanvas 必须声明 aria-hidden="true"');
  assert.equal(desktopDom.intervals.size, 0, '昼夜自动切换不得使用轮询 setInterval');
  assert.equal(desktopDom.snapshotRootAttrs().lightingTime, 'noon');
  assert.equal(desktopDom.getMetaColorScheme(), 'light');
  assert.ok(desktopDom.activeRafs.size <= 1, `桌面端双画布应共用单主控 RAF（当前 ${desktopDom.activeRafs.size}）`);

  const noonMeta = api.getTriggerMeta();
  assert.ok(noonMeta && noonMeta.icon && noonMeta.label, 'getTriggerMeta 必须返回 icon 与 label');

  // 手动切换至林夜（外夜内暖灯：亮色暖白内卡，color-scheme 保持 light）
  api.setTime('night');
  assert.equal(desktopDom.snapshotRootAttrs().lightingMode, 'manual');
  assert.equal(desktopDom.snapshotRootAttrs().lightingTime, 'night');
  assert.equal(
    desktopDom.getMetaColorScheme(),
    'light',
    '林夜采用外夜内暖灯暖白内卡，color-scheme 必须保持 light 以防原生控件与滚动条变暗',
  );
  assert.ok(desktopDom.activeRafs.size <= 1, `切至林夜后仍应保持 activeRafs.size <= 1（当前 ${desktopDom.activeRafs.size}）`);
  const persisted = JSON.parse(desktopDom.store.get('xsl_lighting_pref_v2'));
  assert.equal(persisted.mode, 'manual');
  assert.equal(persisted.time, 'night');

  // 辅助函数：触发前景微交互粒子并步进 1 帧（同时验证双画布共用单 RAF，确保 fxDirty 激活后再测清屏）
  const dirtyFxCanvas = (dom) => {
    const t1 = dom.advanceTime(120);
    const moveEvt = { type: 'pointermove', pointerType: 'mouse', clientX: 120, clientY: 220, target: dom.body };
    const downEvt = { type: 'pointerdown', pointerType: 'mouse', button: 0, clientX: 160, clientY: 260, target: dom.body };
    dom.doc.dispatchEvent(moveEvt);
    dom.win.dispatchEvent(moveEvt);
    dom.advanceTime(120);
    dom.doc.dispatchEvent(downEvt);
    dom.win.dispatchEvent(downEvt);
    const entries = [...dom.activeRafs.entries()];
    dom.activeRafs.clear();
    for (const [, cb] of entries) cb(t1 + 136);
    assert.ok(dom.activeRafs.size <= 1, `交互微效触发后仍须维持 activeRafs.size <= 1（当前 ${dom.activeRafs.size}）`);
  };

  // WCAG 2.2.2 静态开关立即停帧并清理双画布
  const bgCtx = bgCanvas.getContext('2d');
  const fxCtx = fxCanvas.getContext('2d');
  dirtyFxCanvas(desktopDom);
  const bgClearsBeforeStatic = bgCtx._clearRectCount;
  const fxClearsBeforeStatic = fxCtx._clearRectCount;
  api.setMotion('static');
  assert.equal(desktopDom.snapshotRootAttrs().lightingMotion, 'static');
  assert.equal(desktopDom.activeRafs.size, 0, '切至 static 静态模式必须立即停止 RAF');
  assert.ok(bgCtx._clearRectCount > bgClearsBeforeStatic, '切至 static 静态模式必须清空 #xslLightingCanvas');
  assert.ok(fxCtx._clearRectCount > fxClearsBeforeStatic, '切至 static 静态模式必须清空 #xslLightingFxCanvas');

  // 恢复动态
  api.setMotion('dynamic');
  assert.equal(desktopDom.snapshotRootAttrs().lightingMotion, 'dynamic');
  assert.ok(desktopDom.activeRafs.size <= 1, `恢复 dynamic 后应保持单 RAF（当前 ${desktopDom.activeRafs.size}）`);

  // 滚动冻结：html.motion-scrolling 停帧，motion-scroll-idle 恢复
  desktopDom.root.classList.add('motion-scrolling');
  desktopDom.win.dispatchEvent(new desktopDom.sandbox.Event('scroll'));
  assert.equal(desktopDom.activeRafs.size, 0, '桌面滚动期间必须暂停光影粒子 RAF');
  desktopDom.root.classList.remove('motion-scrolling');
  desktopDom.doc.dispatchEvent(new desktopDom.sandbox.Event('motion-scroll-idle'));
  assert.equal(desktopDom.activeRafs.size, 1, 'motion-scroll-idle 后必须恢复单 RAF');

  // 节日皮肤让渡握手：切至圣诞时移除 data-lighting-time、0 RAF、清空双画布、严禁篡改 color-scheme
  dirtyFxCanvas(desktopDom);
  const bgClearsBeforeYield = bgCtx._clearRectCount;
  const fxClearsBeforeYield = fxCtx._clearRectCount;
  desktopDom.root.setAttribute('data-skin', 'christmas');
  const metaCs = desktopDom.doc.querySelector('meta[name="color-scheme"]');
  metaCs.content = 'light';
  desktopDom.win.dispatchEvent(new desktopDom.sandbox.CustomEvent('xsl-skin-changed', { detail: { skin: 'christmas' } }));
  assert.equal(desktopDom.snapshotRootAttrs().lightingYield, 'true');
  assert.equal(desktopDom.snapshotRootAttrs().lightingTime, null, '切至圣诞皮肤后必须移除 data-lighting-time');
  assert.equal(desktopDom.activeRafs.size, 0, '切至圣诞皮肤后必须停止光影 RAF');
  assert.ok(bgCtx._clearRectCount > bgClearsBeforeYield, '节日皮肤让渡时必须清空 #xslLightingCanvas');
  assert.ok(fxCtx._clearRectCount > fxClearsBeforeYield, '节日皮肤让渡时必须清空 #xslLightingFxCanvas');
  assert.equal(desktopDom.getMetaColorScheme(), 'light', '圣诞皮肤下光影模块不得篡改 color-scheme');

  // 节日皮肤让渡握手：切至中秋暗色皮肤时同样严禁将其 color-scheme=dark 覆写为 light
  desktopDom.root.setAttribute('data-skin', 'midautumn');
  metaCs.content = 'dark';
  desktopDom.win.dispatchEvent(new desktopDom.sandbox.CustomEvent('xsl-skin-changed', { detail: { skin: 'midautumn' } }));
  assert.equal(desktopDom.snapshotRootAttrs().lightingYield, 'true');
  assert.equal(desktopDom.snapshotRootAttrs().lightingTime, null, '切至中秋皮肤后必须移除 data-lighting-time');
  assert.equal(desktopDom.activeRafs.size, 0, '切至中秋皮肤后必须停止光影 RAF');
  assert.equal(desktopDom.getMetaColorScheme(), 'dark', '中秋皮肤下光影模块不得将 dark color-scheme 覆写为 light');

  // 切回常态皮肤：恢复林夜光影（外夜内暖灯暖白内卡）并将 color-scheme 从中秋 dark 恢复为 light
  desktopDom.root.removeAttribute('data-skin');
  desktopDom.win.dispatchEvent(new desktopDom.sandbox.CustomEvent('xsl-skin-changed', { detail: { skin: 'default' } }));
  assert.equal(desktopDom.snapshotRootAttrs().lightingYield, 'false');
  assert.equal(desktopDom.snapshotRootAttrs().lightingTime, 'night');
  assert.equal(
    desktopDom.getMetaColorScheme(),
    'light',
    '切回常态皮肤后必须恢复林夜 data-lighting-time="night" 并将 color-scheme 恢复为 light（暖白内卡）',
  );
  assert.ok(desktopDom.activeRafs.size <= 1, `切回常态后应保持单 RAF（当前 ${desktopDom.activeRafs.size}）`);

  // destroy() 必须彻底卸载舞台与双画布并停帧
  api.destroy();
  assert.equal(desktopDom.activeRafs.size, 0, 'destroy() 后必须清空所有 RAF');
  assert.equal(desktopDom.doc.getElementById('xslLightingStage'), null, 'destroy() 后必须移除 #xslLightingStage');
  assert.equal(desktopDom.doc.getElementById('xslLightingCanvas'), null, 'destroy() 后必须移除 #xslLightingCanvas');
  assert.equal(desktopDom.doc.getElementById('xslLightingFxCanvas'), null, 'destroy() 后必须移除 #xslLightingFxCanvas');

  // 5.3 prefers-reduced-motion: reduce 强制 static、0 RAF 且双画布零动画；动态切换至减动效时清空双画布
  const reducedDom = createDomStub({ desktop: true, reducedMotion: true, isoDate: '2026-06-15T12:00:00' });
  vm.runInNewContext(lightingJs, reducedDom.sandbox);
  assert.equal(reducedDom.snapshotRootAttrs().lightingMotion, 'static');
  assert.equal(reducedDom.getTotalRafCalls(), 0, 'prefers-reduced-motion: reduce 下必须 0 RAF 启动');

  const dynamicToReducedDom = createDomStub({ desktop: true, reducedMotion: false, isoDate: '2026-06-15T22:00:00' });
  vm.runInNewContext(lightingJs, dynamicToReducedDom.sandbox);
  const dynBgCtx = dynamicToReducedDom.doc.getElementById('xslLightingCanvas').getContext('2d');
  const dynFxCtx = dynamicToReducedDom.doc.getElementById('xslLightingFxCanvas').getContext('2d');
  dirtyFxCanvas(dynamicToReducedDom);
  const dynBgClears = dynBgCtx._clearRectCount;
  const dynFxClears = dynFxCtx._clearRectCount;
  dynamicToReducedDom.env.reducedMotion = true;
  dynamicToReducedDom.triggerMediaChange(q => q.includes('prefers-reduced-motion'));
  assert.equal(dynamicToReducedDom.snapshotRootAttrs().lightingMotion, 'static', '动态开启 prefers-reduced-motion 必须切换为 static');
  assert.equal(dynamicToReducedDom.activeRafs.size, 0, '动态开启 prefers-reduced-motion 必须立即停止 RAF');
  assert.ok(dynBgCtx._clearRectCount > dynBgClears, '动态开启 prefers-reduced-motion 必须清空 #xslLightingCanvas');
  assert.ok(dynFxCtx._clearRectCount > dynFxClears, '动态开启 prefers-reduced-motion 必须清空 #xslLightingFxCanvas');

  // 5.4 全四态（dawn / noon / sunset / night）单 RAF 步进实测：白昼周期清风事件触发、零逐帧渐变与零 shadowBlur
  const phaseDom = createDomStub({ desktop: true, isoDate: '2026-06-15T12:00:00' });
  vm.runInNewContext(lightingJs, phaseDom.sandbox);
  const phaseApi = phaseDom.win.XSLLighting;
  const phaseBgCtx = phaseDom.doc.getElementById('xslLightingCanvas').getContext('2d');
  const phaseFxCtx = phaseDom.doc.getElementById('xslLightingFxCanvas').getContext('2d');

  for (const [phase, expectedBaseline] of [['dawn', 46], ['noon', 48], ['sunset', 48], ['night', 48]]) {
    phaseApi.setTime(phase);
    assert.equal(phaseDom.snapshotRootAttrs().lightingTime, phase);
    assert.ok(phaseDom.activeRafs.size <= 1, `${phase} 切换后必须保持单 RAF（当前 ${phaseDom.activeRafs.size}）`);

    phaseBgCtx._gradientCount = 0;
    phaseBgCtx._shadowBlurWrites = 0;
    phaseFxCtx._gradientCount = 0;
    phaseFxCtx._shadowBlurWrites = 0;

    // 触发一次前景微交互，确认双画布同时绘制时仍严格单 RAF 且零逐帧渐变/shadowBlur
    const fxMove = { type: 'pointermove', pointerType: 'mouse', clientX: 110, clientY: 220, target: phaseDom.body };
    const fxDown = { type: 'pointerdown', pointerType: 'mouse', button: 0, clientX: 130, clientY: 240, target: phaseDom.body };
    phaseDom.doc.dispatchEvent(fxMove);
    phaseDom.win.dispatchEvent(fxMove);
    phaseDom.doc.dispatchEvent(fxDown);
    phaseDom.win.dispatchEvent(fxDown);

    let maxDraws = 0;
    let totalDraws = 0;
    for (let f = 0; f < 240; f += 1) {
      const ts = phaseDom.advanceTime(40);
      const before = phaseBgCtx._drawImageCount;
      const entries = [...phaseDom.activeRafs.entries()];
      phaseDom.activeRafs.clear();
      for (const [, cb] of entries) cb(ts);
      assert.ok(phaseDom.activeRafs.size <= 1, `${phase} 第 ${f} 帧必须保持 activeRafs.size <= 1（当前 ${phaseDom.activeRafs.size}）`);
      const frameDraws = phaseBgCtx._drawImageCount - before;
      totalDraws += frameDraws;
      if (frameDraws > maxDraws) maxDraws = frameDraws;
    }

    assert.ok(totalDraws > 0, `${phase} 步进必须产生离线精灵 drawImage 绘制`);
    assert.equal(phaseBgCtx._gradientCount, 0, `${phase} 逐帧渲染严禁在主画布调用 createRadialGradient/createLinearGradient`);
    assert.equal(phaseFxCtx._gradientCount, 0, `${phase} 逐帧渲染严禁在前景画布调用渐变创建`);
    assert.equal(phaseBgCtx._shadowBlurWrites, 0, `${phase} 逐帧渲染严禁在主画布写入 shadowBlur`);
    assert.equal(phaseFxCtx._shadowBlurWrites, 0, `${phase} 逐帧渲染严禁在前景画布写入 shadowBlur`);
    assert.ok(maxDraws <= 58, `${phase} 单帧绘制数（${maxDraws}）不得超过 58 上限`);
    if (phase !== 'night') {
      assert.ok(
        maxDraws > expectedBaseline,
        `${phase} 白昼周期清风事件应在仿真窗口内触发并叠加绘制（基准 ${expectedBaseline}，峰值 ${maxDraws}）`,
      );
    }
  }
  phaseApi.destroy();

  // 5.5 前景微交互 (#xslLightingFxCanvas) 柔和光学边界、紧凑水纹半径、拖尾节流/阅读列衰减与闲置零清屏仿真
  const fxDom = createDomStub({ desktop: true, isoDate: '2026-06-15T12:00:00' });
  vm.runInNewContext(lightingJs, fxDom.sandbox);
  const fxApi = fxDom.win.XSLLighting;
  const fxCtxRef = fxDom.doc.getElementById('xslLightingFxCanvas').getContext('2d');

  const stepFxFrames = (count, stepMs = 16) => {
    for (let f = 0; f < count; f += 1) {
      const ts = fxDom.advanceTime(stepMs);
      const entries = [...fxDom.activeRafs.entries()];
      fxDom.activeRafs.clear();
      for (const [, cb] of entries) cb(ts);
    }
  };

  const resetFxCounters = () => {
    fxCtxRef._clearRectCount = 0;
    fxCtxRef._drawImageCount = 0;
    fxCtxRef._strokeCount = 0;
    fxCtxRef._gradientCount = 0;
    fxCtxRef._shadowBlurWrites = 0;
    fxCtxRef._maxArcRadius = 0;
    fxCtxRef._maxStrokeAlpha = 0;
    fxCtxRef._maxDrawAlpha = 0;
    fxCtxRef._strokeLineWidths.clear();
  };

  // 先确认 input[type="range"] 跳过点击水纹
  const rangeEl = fxDom.makeStubEl('input');
  rangeEl.setAttribute('type', 'range');
  fxDom.body.appendChild(rangeEl);
  resetFxCounters();
  fxDom.advanceTime(200);
  fxDom.doc.dispatchEvent({ type: 'pointerdown', pointerType: 'mouse', button: 0, clientX: 400, clientY: 300, target: rangeEl });
  stepFxFrames(5, 16);
  assert.equal(fxCtxRef._strokeCount, 0, 'input[type="range"] 拖动不得触发点击水纹');
  assert.equal(fxCtxRef._clearRectCount, 0, '未触发前景微交互时闲置清屏计数必须为 0');

  for (const phase of ['dawn', 'noon', 'sunset', 'night']) {
    fxApi.setTime(phase);
    // 等前态清理干净
    stepFxFrames(2, 16);

    // A) 点击水纹 + 中心柔露晕 + 2–3 微露点全生命周期仿真
    resetFxCounters();
    fxDom.advanceTime(120);
    fxDom.doc.dispatchEvent({ type: 'pointerdown', pointerType: 'mouse', button: 0, clientX: 90, clientY: 260, target: fxDom.body });
    // < 90ms 连点应被节流忽略
    fxDom.advanceTime(50);
    fxDom.doc.dispatchEvent({ type: 'pointerdown', pointerType: 'mouse', button: 0, clientX: 95, clientY: 265, target: fxDom.body });
    stepFxFrames(45, 16); // 720ms > 430ms 生命周期

    assert.ok(fxCtxRef._maxArcRadius > 16 && fxCtxRef._maxArcRadius <= 22, `${phase} 点击水纹最大扩散半径 (${fxCtxRef._maxArcRadius.toFixed(2)}px) 必须收敛在 <= 22px`);
    assert.ok(fxCtxRef._maxStrokeAlpha > 0.20 && fxCtxRef._maxStrokeAlpha <= 0.46, `${phase} 点击水纹峰值不透明度 (${fxCtxRef._maxStrokeAlpha.toFixed(3)}) 必须柔和 <= 0.46`);
    assert.ok(fxCtxRef._maxDrawAlpha > 0.12 && fxCtxRef._maxDrawAlpha <= 0.46, `${phase} 点击露晕与微露峰值不透明度 (${fxCtxRef._maxDrawAlpha.toFixed(3)}) 必须柔和 <= 0.46`);
    assert.ok(fxCtxRef._strokeLineWidths.has(2.4), `${phase} 点击水纹必须包含 2.4px 柔晕描边通道`);
    assert.ok(fxCtxRef._strokeLineWidths.has(0.85), `${phase} 点击水纹主环必须包含 0.85px 纤丝内核通道`);
    assert.ok(fxCtxRef._strokeLineWidths.has(0.6), `${phase} 点击水纹延迟内环必须包含 0.6px 超细轻纹通道`);
    assert.equal(fxCtxRef._gradientCount, 0, `${phase} 点击微交互必须 0 逐帧渐变`);
    assert.equal(fxCtxRef._shadowBlurWrites, 0, `${phase} 点击微交互必须 0 shadowBlur`);

    // 衰减完毕后闲置 30 帧：严禁再清屏或绘制
    const clearsAfterClickDecay = fxCtxRef._clearRectCount;
    const drawsAfterClickDecay = fxCtxRef._drawImageCount;
    const strokesAfterClickDecay = fxCtxRef._strokeCount;
    stepFxFrames(30, 16);
    assert.equal(fxCtxRef._clearRectCount - clearsAfterClickDecay, 0, `${phase} 点击微交互衰减后 idleFxClears 必须 === 0`);
    assert.equal(fxCtxRef._drawImageCount - drawsAfterClickDecay, 0, `${phase} 点击微交互衰减后闲置帧必须 0 drawImage`);
    assert.equal(fxCtxRef._strokeCount - strokesAfterClickDecay, 0, `${phase} 点击微交互衰减后闲置帧必须 0 stroke`);

    // B) 光标拖尾：>=22ms & >=9px 节流、常规 1 枚 / 轻快 (>=22px) 2 枚、池上限 <=24、清晰柔光 <= 0.68（含歌单卡面）
    resetFxCounters();
    fxDom.advanceTime(220);
    fxDom.doc.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 60, clientY: 200, target: fxDom.body });
    // 同 14ms 内（<22ms）或位移 < 9px 不得再生成
    fxDom.advanceTime(14);
    fxDom.doc.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 100, clientY: 200, target: fxDom.body });
    fxDom.advanceTime(26);
    fxDom.doc.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 65, clientY: 203, target: fxDom.body });
    // 步进 1 帧确认严格仅绘制 1 枚
    stepFxFrames(1, 16);
    assert.equal(fxCtxRef._drawImageCount, 1, `${phase} 单步光标移动且节流/位移未达阈时必须严格仅生成 1 枚拖尾微尘`);
    // 走完外翼拖尾全生命周期，记录外翼峰值 alpha
    stepFxFrames(48, 16);
    const flankPeakAlpha = fxCtxRef._maxDrawAlpha;
    assert.ok(flankPeakAlpha >= 0.45 && flankPeakAlpha <= 0.68, `${phase} 外翼光标拖尾峰值不透明度 (${flankPeakAlpha.toFixed(3)}) 必须清晰柔和且 <= 0.68`);

    // 连续 22 次达标移动（含轻快步距 >=22px），验证池上限 <= 24 且中央阅读列 (x=520..760) 同样清晰柔和 <= 0.68
    resetFxCounters();
    for (let k = 0; k < 22; k += 1) {
      fxDom.advanceTime(28);
      fxDom.doc.dispatchEvent({
        type: 'pointermove',
        pointerType: 'mouse',
        clientX: 520 + (k % 6) * 40,
        clientY: 320 + Math.floor(k / 6) * 24,
        target: fxDom.body,
      });
    }
    const drawsBeforeSingleFrame = fxCtxRef._drawImageCount;
    stepFxFrames(1, 16);
    const singleFrameTrailDraws = fxCtxRef._drawImageCount - drawsBeforeSingleFrame;
    assert.ok(singleFrameTrailDraws >= 1 && singleFrameTrailDraws <= 24, `${phase} 光标拖尾活跃池单帧绘制数 (${singleFrameTrailDraws}) 必须 <= 24`);
    stepFxFrames(48, 16);
    assert.ok(fxCtxRef._maxDrawAlpha >= 0.44 && fxCtxRef._maxDrawAlpha <= 0.68, `${phase} 中央 1140px 阅读列拖尾峰值不透明度 (${fxCtxRef._maxDrawAlpha.toFixed(3)}) 须清晰柔和且 <= 0.68`);
    assert.equal(fxCtxRef._gradientCount, 0, `${phase} 光标拖尾必须 0 逐帧渐变`);
    assert.equal(fxCtxRef._shadowBlurWrites, 0, `${phase} 光标拖尾必须 0 shadowBlur`);

    // 拖尾衰减后再次验证 idleFxClears === 0
    const clearsAfterTrailDecay = fxCtxRef._clearRectCount;
    stepFxFrames(30, 16);
    assert.equal(fxCtxRef._clearRectCount - clearsAfterTrailDecay, 0, `${phase} 拖尾衰减后 idleFxClears 必须 === 0`);
  }
  fxApi.destroy();

  // 5.6 跨页 PlayingStateObserver：按钮墙 .player-card（#audioPlayer / #pbPlayBtn / .sound-btn.playing 重叠模式）+ 跨页续播条 .cross-page-song-player 独立联动与动态晚挂载
  const playDom = createDomStub({ desktop: true, pathname: '/buttons/', isoDate: '2026-06-15T12:00:00' });
  const btnPlayerCard = playDom.makeStubEl('div');
  btnPlayerCard.id = 'playerBar';
  btnPlayerCard.className = 'player-card';
  const pbPlayBtn = playDom.makeStubEl('button');
  pbPlayBtn.id = 'pbPlayBtn';
  pbPlayBtn.className = 'pc-play';
  const pbSvg = playDom.makeStubEl('svg');
  const pbUse = playDom.makeStubEl('use');
  pbUse.setAttribute('href', '#icon-caret-right');
  pbSvg.appendChild(pbUse);
  pbPlayBtn.appendChild(pbSvg);
  btnPlayerCard.appendChild(pbPlayBtn);
  playDom.body.appendChild(btnPlayerCard);

  const wallEl = playDom.makeStubEl('main');
  wallEl.id = 'wall';
  wallEl.className = 'wall';
  const overlayBtn = playDom.makeStubEl('button');
  overlayBtn.className = 'sound-btn';
  wallEl.appendChild(overlayBtn);
  playDom.body.appendChild(wallEl);

  const audioEl = playDom.makeStubEl('video');
  audioEl.id = 'audioPlayer';
  audioEl.paused = true;
  audioEl.ended = false;
  playDom.body.appendChild(audioEl);

  vm.runInNewContext(lightingJs, playDom.sandbox);
  assert.equal(btnPlayerCard.classList.contains('is-playing'), false, '初始空闲态 .player-card 不应带 .is-playing');

  // A) #audioPlayer play/pause 事件驱动 .player-card.is-playing
  audioEl.paused = false;
  audioEl.dispatchEvent({ type: 'play', target: audioEl });
  assert.equal(btnPlayerCard.classList.contains('is-playing'), true, '#audioPlayer 播放时 .player-card 必须点亮 .is-playing');
  audioEl.paused = true;
  audioEl.dispatchEvent({ type: 'pause', target: audioEl });
  assert.equal(btnPlayerCard.classList.contains('is-playing'), false, '#audioPlayer 暂停后 .player-card 必须移除 .is-playing');

  // B) #pbPlayBtn use[href*="pause"] 变更驱动 .player-card.is-playing
  pbUse.setAttribute('href', '#icon-pause');
  playDom.notifyMutations(pbPlayBtn);
  assert.equal(btnPlayerCard.classList.contains('is-playing'), true, '#pbPlayBtn 切为暂停图标时 .player-card 必须点亮 .is-playing');
  pbUse.setAttribute('href', '#icon-caret-right');
  playDom.notifyMutations(pbPlayBtn);
  assert.equal(btnPlayerCard.classList.contains('is-playing'), false, '#pbPlayBtn 复原后 .player-card 必须移除 .is-playing');

  // C) 按钮墙重叠播放模式（#audioPlayer 保持 paused，仅 .sound-btn.playing 激活）
  overlayBtn.classList.add('playing');
  playDom.notifyMutations(overlayBtn, { type: 'attributes', attributeName: 'class', oldValue: 'sound-btn' });
  assert.equal(btnPlayerCard.classList.contains('is-playing'), true, '重叠播放态下 .sound-btn.playing 必须点亮 .player-card.is-playing');
  overlayBtn.classList.remove('playing');
  playDom.notifyMutations(overlayBtn, { type: 'attributes', attributeName: 'class', oldValue: 'sound-btn playing' });
  assert.equal(btnPlayerCard.classList.contains('is-playing'), false, '重叠播放全部结束后 .player-card 必须移除 .is-playing');

  // D) 晚挂载的跨页悬浮续播条 .cross-page-song-player（独立控制 .is-playing，支持 title/aria-label="暂停" 与音频仲裁事件）
  const xspBar = playDom.makeStubEl('aside');
  xspBar.className = 'cross-page-song-player';
  const xspToggle = playDom.makeStubEl('button');
  xspToggle.className = 'xsp-toggle';
  xspToggle.setAttribute('title', '暂停');
  xspToggle.setAttribute('aria-label', '暂停');
  xspBar.appendChild(xspToggle);
  playDom.body.appendChild(xspBar);
  playDom.body.classList.add('has-cross-page-song-player');
  playDom.notifyMutations(playDom.body);

  assert.equal(xspBar.classList.contains('is-playing'), true, '晚挂载且正在播放的 .cross-page-song-player 必须自动点亮 .is-playing');
  assert.equal(btnPlayerCard.classList.contains('is-playing'), false, '.cross-page-song-player 播放不应误点亮按钮墙 .player-card');

  xspToggle.setAttribute('title', '继续播放');
  xspToggle.setAttribute('aria-label', '继续播放');
  playDom.notifyMutations(xspToggle);
  assert.equal(xspBar.classList.contains('is-playing'), false, '.xsp-toggle 切为继续播放后 .cross-page-song-player 必须移除 .is-playing');

  xspToggle.setAttribute('title', '暂停');
  xspToggle.setAttribute('aria-label', '暂停');
  playDom.win.dispatchEvent(new playDom.sandbox.CustomEvent('xsl:audio-claim', { detail: { source: 'cross-page-player' } }));
  assert.equal(xspBar.classList.contains('is-playing'), true, 'xsl:audio-claim 后正在播放的 .cross-page-song-player 应同步 .is-playing');

  xspToggle.setAttribute('title', '继续播放');
  xspToggle.setAttribute('aria-label', '继续播放');
  playDom.win.dispatchEvent(new playDom.sandbox.CustomEvent('xsl:stop-all-audio', { detail: { source: 'buttons' } }));
  assert.equal(xspBar.classList.contains('is-playing'), false, 'xsl:stop-all-audio 后 .cross-page-song-player 必须移除 .is-playing');

  playDom.win.XSLLighting.destroy();
  assert.equal(playDom.getMutationObserverCount(), 0, 'destroy() 必须彻底断开所有 MutationObserver');

  // 5.7 PointerRimTracker：子页主玻璃壳体启用 1px 边缘微光，高密度按钮/列表卡片严格排除
  const rimDom = createDomStub({ desktop: true, pathname: '/memes/', isoDate: '2026-06-15T12:00:00' });
  const makeBox = (tag, { id = '', className = '', left = 100, top = 100, width = 320, height = 80 } = {}) => {
    const el = rimDom.makeStubEl(tag);
    if (id) el.id = id;
    if (className) el.className = className;
    el.getBoundingClientRect = () => ({ left, top, right: left + width, bottom: top + height, width, height });
    return el;
  };

  const glassBanner = makeBox('div', { className: 'banner' });
  const glassPlayerCard = makeBox('div', { className: 'player-card' });
  const adminPanel = makeBox('div', { className: 'admin-panel' });
  const glassAdminCard = makeBox('div', { className: 'admin-card' });
  adminPanel.appendChild(glassAdminCard);
  const glassMasthead = makeBox('header', { className: 'masthead' });
  const glassFilters = makeBox('div', { className: 'filters' });
  const glassDialog = makeBox('dialog', { id: 'submission-dialog' });
  const glassXsp = makeBox('aside', { className: 'cross-page-song-player' });

  const denseSoundBtn = makeBox('button', { className: 'sound-btn' });
  const denseSongItem = makeBox('div', { className: 'song-item' });
  const resultsWrap = makeBox('div', { className: 'results' });
  const denseMemeCard = makeBox('article', { className: 'card' });
  resultsWrap.appendChild(denseMemeCard);

  for (const node of [
    glassBanner, glassPlayerCard, adminPanel, glassMasthead, glassFilters,
    glassDialog, glassXsp, denseSoundBtn, denseSongItem, resultsWrap,
  ]) {
    rimDom.body.appendChild(node);
  }

  vm.runInNewContext(lightingJs, rimDom.sandbox);

  const flushAllRafs = () => {
    const ts = rimDom.advanceTime(16);
    const entries = [...rimDom.activeRafs.entries()];
    rimDom.activeRafs.clear();
    for (const [, cb] of entries) cb(ts);
  };

  for (const [label, shell] of [
    ['.banner', glassBanner],
    ['.player-card', glassPlayerCard],
    ['.admin-panel .admin-card', glassAdminCard],
    ['.masthead', glassMasthead],
    ['.filters', glassFilters],
    ['#submission-dialog', glassDialog],
    ['.cross-page-song-player', glassXsp],
  ]) {
    rimDom.doc.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 148, clientY: 132, target: shell });
    assert.ok(rimDom.activeRafs.size <= 1, `悬停玻璃壳体 ${label} 期间仍必须严格维持单 RAF（当前 ${rimDom.activeRafs.size}）`);
    flushAllRafs();
    assert.equal(shell.getAttribute('data-ptr-active'), 'true', `PointerRimTracker 必须在子页玻璃壳体 ${label} 上激活 data-ptr-active`);
    assert.equal(shell.style['--ptr-x'], '48px', `PointerRimTracker 必须在 ${label} 上写入相对 --ptr-x`);
    assert.equal(shell.style['--ptr-y'], '32px', `PointerRimTracker 必须在 ${label} 上写入相对 --ptr-y`);
  }

  for (const [label, denseEl] of [
    ['.sound-btn', denseSoundBtn],
    ['.song-item', denseSongItem],
    ['.results .card', denseMemeCard],
  ]) {
    rimDom.doc.dispatchEvent({ type: 'pointermove', pointerType: 'mouse', clientX: 148, clientY: 132, target: denseEl });
    flushAllRafs();
    assert.equal(denseEl.getAttribute('data-ptr-active'), null, `PointerRimTracker 严禁在高密度卡片 ${label} 上激活边缘微光`);
  }

  assert.match(lightingJs, /const\s+dt\s*=\s*Math\.min\(\s*0\.033\b/, 'js/lighting.js 必须统一将 dt 上限钳位在 0.033s');
  rimDom.win.XSLLighting.destroy();
});
