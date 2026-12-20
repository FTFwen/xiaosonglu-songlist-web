import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const REPO_ROOT = path.resolve('.');

function readText(relPath) {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function versionAtLeast(html, asset, minimum) {
  const escaped = asset.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\?v=(\\d+)`).exec(html);
  return match ? Number(match[1]) >= minimum : false;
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

function runAntiFlickerScripts(relPath, { mobile = false, coarsePointer = false, pref = null, legacyPref = null, isoDate = '2026-06-15T23:45:00+08:00' } = {}) {
  const html = readText(relPath);
  const scripts = extractHeadInlineScripts(html).filter(s => s.includes('xsl_festival_skin_pref'));
  assert.ok(scripts.length >= 1, `${relPath} 必须包含读取 xsl_festival_skin_pref 的防闪烁脚本`);

  const attrs = new Map();
  const styleObj = {};
  const metaColorScheme = { content: 'light' };
  const store = new Map();
  if (pref !== null) store.set('xsl_festival_skin_pref', pref);
  if (legacyPref !== null) store.set('xsl_midautumn_skin_pref', legacyPref);

  const RealDate = Date;
  const fixedTime = new RealDate(isoDate).getTime();
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedTime);
      else super(...args);
    }
    static now() {
      return fixedTime;
    }
  }

  const documentElement = {
    style: styleObj,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    hasAttribute(k) { return attrs.has(k); },
  };

  const sandbox = {
    Date: MockDate,
    Intl,
    Math,
    JSON,
    parseInt,
    isNaN,
    localStorage: {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
    },
    document: {
      documentElement,
      querySelector(sel) {
        if (sel === 'meta[name="color-scheme"]') return metaColorScheme;
        return null;
      },
    },
    window: {
      matchMedia(query) {
        return {
          matches: (mobile && query.includes('max-width: 768px')) || (coarsePointer && query.includes('pointer: coarse')),
          addEventListener() {},
        };
      },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  for (const code of scripts) {
    vm.runInNewContext(code, sandbox);
  }

  return {
    skin: attrs.get('data-skin') ?? null,
    midautumnFlag: attrs.get('data-midautumn-skin') ?? null,
    ambienceTime: attrs.get('data-ambience-time') ?? null,
    metaColorScheme: metaColorScheme.content,
    styleColorScheme: styleObj.colorScheme ?? null,
  };
}

function runSkinScriptInVm(relPath, {
  mobile = false,
  coarsePointer = false,
  reducedMotion = false,
  finePointer = true,
  pref = 'christmas',
  pathname = '/',
  memesPip = false,
} = {}) {
  const code = readText(relPath);
  const store = new Map();
  if (pref !== null) store.set('xsl_festival_skin_pref', pref);

  const attrs = new Map();
  const classes = new Set(memesPip ? ['memes-pip'] : []);
  const metaColorScheme = { content: 'light' };
  let rafCalls = 0;

  function makeStubEl(tag = 'div') {
    const elAttrs = new Map();
    const elClasses = new Set();
    const elStyle = {
      setProperty(k, v) { this[k] = String(v); },
      removeProperty(k) { delete this[k]; },
    };
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      innerHTML: '',
      textContent: '',
      style: elStyle,
      dataset: {},
      children: [],
      parentNode: null,
      isConnected: true,
      classList: {
        add(...cs) { cs.forEach(c => elClasses.add(c)); },
        remove(...cs) { cs.forEach(c => elClasses.delete(c)); },
        toggle(c, force) {
          if (force === undefined) {
            if (elClasses.has(c)) { elClasses.delete(c); return false; }
            elClasses.add(c); return true;
          }
          if (force) { elClasses.add(c); return true; }
          elClasses.delete(c); return false;
        },
        contains(c) { return elClasses.has(c); },
      },
      setAttribute(k, v) {
        elAttrs.set(k, String(v));
        if (k === 'id') el.id = String(v);
      },
      getAttribute(k) { return elAttrs.has(k) ? elAttrs.get(k) : null; },
      hasAttribute(k) { return elAttrs.has(k); },
      removeAttribute(k) { elAttrs.delete(k); },
      appendChild(child) { child.parentNode = el; el.children.push(child); return child; },
      prepend(child) { child.parentNode = el; el.children.unshift(child); return child; },
      removeChild(child) {
        const idx = el.children.indexOf(child);
        if (idx >= 0) el.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      remove() {
        if (el.parentNode) el.parentNode.removeChild(el);
      },
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      contains() { return false; },
      getBoundingClientRect() { return { left: 0, top: 0, right: 1200, bottom: 90, width: 1200, height: 90 }; },
      getContext() {
        return {
          setTransform() {},
          clearRect() {},
          fillRect() {},
          beginPath() {},
          arc() {},
          fill() {},
          stroke() {},
          save() {},
          restore() {},
          translate() {},
          rotate() {},
          scale() {},
          moveTo() {},
          lineTo() {},
          quadraticCurveTo() {},
          closePath() {},
          drawImage() {},
          createRadialGradient() { return { addColorStop() {} }; },
        };
      },
    };
    return el;
  }

  const body = makeStubEl('body');
  const documentElement = {
    dataset: {},
    style: {},
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      contains(c) { return classes.has(c); },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'data-skin') this.dataset.skin = String(v);
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'data-skin') delete this.dataset.skin;
    },
  };

  const doc = {
    readyState: 'complete',
    hidden: false,
    visibilityState: 'visible',
    documentElement,
    body,
    createElement(tag) { return makeStubEl(tag); },
    getElementById() { return null; },
    querySelector(sel) {
      if (sel === 'meta[name="color-scheme"]') return metaColorScheme;
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    innerWidth: mobile ? 390 : 1440,
    innerHeight: mobile ? 844 : 900,
    devicePixelRatio: 1,
    scrollX: 0,
    scrollY: 0,
    location: { pathname, href: `http://127.0.0.1:4173${pathname}` },
    matchMedia(query) {
      let matches = false;
      if (query.includes('max-width: 768px')) {
        matches = mobile || (coarsePointer && query.includes('pointer: coarse'));
      } else if (query.includes('prefers-reduced-motion: reduce')) {
        matches = reducedMotion;
      } else if (query.includes('pointer: fine')) {
        matches = finePointer;
      }
      return { matches, addEventListener() {}, removeEventListener() {} };
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    requestAnimationFrame() {
      rafCalls += 1;
      return rafCalls;
    },
    cancelAnimationFrame() {},
  };

  const sandbox = {
    window: win,
    document: doc,
    localStorage: {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); },
    },
    performance: { now: () => 1000 },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    setTimeout,
    clearTimeout,
    URL,
    Intl,
    Date,
    Math,
    JSON,
    console,
    parseInt,
    isNaN,
  };
  win.window = win;
  sandbox.globalThis = sandbox;
  sandbox.self = win;

  vm.runInNewContext(code, sandbox);

  return {
    api: win.XSLFestivalSkin,
    alias: win.MidAutumnSkin,
    rafCalls,
    attrs,
    metaColorScheme: metaColorScheme.content,
    store,
    body,
  };
}

test('1. 四页防闪烁脚本、移动端门禁、12.20~12.28 自动激活、浅色保护与样式表顺序', () => {
  const pages = [
    {
      path: 'index.html',
      xmasCss: 'css/christmas-skin.css',
      versions: [
        ['css/christmas-skin.css', 1],
        ['css/midautumn-skin.css', 5],
        ['css/motion.css', 20],
        ['js/midautumn-skin.js', 6],
        ['js/motion.js', 20],
        ['js/app.js', 117],
      ],
    },
    {
      path: 'buttons/index.html',
      xmasCss: '../css/christmas-skin.css',
      versions: [
        ['../css/christmas-skin.css', 1],
        ['../css/midautumn-skin.css', 5],
        ['../css/motion.css', 20],
        ['../js/midautumn-skin.js', 6],
        ['../js/motion.js', 20],
      ],
    },
    {
      path: 'memes/index.html',
      xmasCss: '../css/christmas-skin.css',
      versions: [
        ['../css/christmas-skin.css', 1],
        ['../css/midautumn-skin.css', 5],
        ['../css/motion.css', 20],
        ['../js/midautumn-skin.js', 6],
        ['../js/motion.js', 20],
        ['meme-bank.js', 11],
      ],
    },
    {
      path: 'workshop/index.html',
      xmasCss: 'css/christmas-skin.css',
      versions: [
        ['css/christmas-skin.css', 2],
        ['css/midautumn-skin.css', 8],
        ['css/02-lighting.css', 1],
        ['css/04-components.css', 1],
        ['js/midautumn-skin.js', 8],
        ['js/main.js', 1],
      ],
    },
  ];

  for (const page of pages) {
    const html = readText(page.path);
    const head = html.slice(0, html.indexOf('</head>'));

    assert.ok(html.includes('id="festivalSkinBtn"'), `${page.path} 必须预置桌面端 #festivalSkinBtn`);
    assert.match(
      head,
      /matchMedia\('\(max-width: 768px\)(?:,\s*\(hover: none\) and \(pointer: coarse\))?'\)\.matches\)\s*return;/,
      `${page.path} 防闪烁脚本必须具备 (max-width: 768px) 手机端门禁`,
    );

    const lastInlineStyleClose = head.lastIndexOf('</style>');
    const xmasCssPos = head.indexOf(`${page.xmasCss}?v=`);
    assert.ok(lastInlineStyleClose >= 0, `${page.path} 应存在内联 </style>`);
    assert.ok(xmasCssPos > lastInlineStyleClose, `${page.path} 的 ${page.xmasCss}?v= 必须位于内联 </style> 之后`);

    assert.ok(
      !/rel="preload"[^>]*assets\/christmas\//i.test(head),
      `${page.path} 严禁在 <head> 对圣诞装饰图添加 preload`,
    );

    for (const [asset, minVer] of page.versions) {
      assert.ok(versionAtLeast(html, asset, minVer), `${page.path} 的 ${asset} 版本必须 >= v=${minVer}`);
    }

    // 行为实测：手机端屏蔽（含强制偏好与圣诞节当天）
    const mobileAuto = runAntiFlickerScripts(page.path, { mobile: true, pref: null, isoDate: '2026-12-25T12:00:00+08:00' });
    assert.equal(mobileAuto.skin, null, `${page.path} 手机端圣诞节当天不得激活皮肤`);
    const mobileForced = runAntiFlickerScripts(page.path, { mobile: true, pref: 'christmas', isoDate: '2026-12-25T12:00:00+08:00' });
    assert.equal(mobileForced.skin, null, `${page.path} 手机端手动 christmas 偏好也不得激活皮肤`);

    // 行为实测：公历 12.20 ~ 12.28 边界判定
    assert.equal(
      runAntiFlickerScripts(page.path, { isoDate: '2026-12-19T23:59:59+08:00' }).skin,
      null,
      `${page.path} 12月19日不得提前激活圣诞皮肤`,
    );
    assert.equal(
      runAntiFlickerScripts(page.path, { isoDate: '2026-12-20T00:00:01+08:00' }).skin,
      'christmas',
      `${page.path} 12月20日应自动激活圣诞皮肤`,
    );
    assert.equal(
      runAntiFlickerScripts(page.path, { isoDate: '2026-12-25T20:00:00+08:00' }).skin,
      'christmas',
      `${page.path} 12月25日应自动激活圣诞皮肤`,
    );
    assert.equal(
      runAntiFlickerScripts(page.path, { isoDate: '2026-12-28T23:59:59+08:00' }).skin,
      'christmas',
      `${page.path} 12月28日应自动激活圣诞皮肤`,
    );
    assert.equal(
      runAntiFlickerScripts(page.path, { isoDate: '2026-12-29T00:00:01+08:00' }).skin,
      null,
      `${page.path} 12月29日应自动退出圣诞皮肤`,
    );

    // 行为实测：圣诞态在深夜访问也严禁强设 data-ambience-time="night" 或暗色 colorScheme
    const xmasNight = runAntiFlickerScripts(page.path, { pref: 'christmas', isoDate: '2026-06-15T23:45:00+08:00' });
    assert.equal(xmasNight.skin, 'christmas', `${page.path} 手动 christmas 偏好应生效`);
    assert.notEqual(xmasNight.ambienceTime, 'night', `${page.path} 圣诞态严禁强加 data-ambience-time="night"`);
    assert.notEqual(xmasNight.metaColorScheme, 'dark', `${page.path} 圣诞态严禁将 meta color-scheme 设为 dark`);
    assert.notEqual(xmasNight.styleColorScheme, 'dark', `${page.path} 圣诞态严禁将 documentElement.style.colorScheme 设为 dark`);

    // 用户手动 default 优先级高于节气自动激活
    const manualDefault = runAntiFlickerScripts(page.path, { pref: 'default', isoDate: '2026-12-25T12:00:00+08:00' });
    assert.equal(manualDefault.skin, null, `${page.path} 手动 default 时圣诞节当天也保持常态`);
  }

  // 按钮墙 christmas-skin.css 还必须在 cross-page-player.css 之后以无损覆写跨页续播条
  const buttonsHead = readText('buttons/index.html');
  assert.ok(
    buttonsHead.indexOf('../css/christmas-skin.css?v=') > buttonsHead.indexOf('../css/cross-page-player.css?v='),
    'buttons/index.html 的 christmas-skin.css 必须加载在 cross-page-player.css 之后',
  );
});

test('2. 物理隔离红线：24xsl/index.html、css/cross-page-player.css、js/data.js 与数据产物零越界改动', () => {
  const page24 = readText('24xsl/index.html');
  assert.ok(!page24.includes('christmas-skin'), '24xsl/index.html 严禁接入 christmas-skin');
  assert.ok(!page24.includes('midautumn-skin'), '24xsl/index.html 严禁接入 midautumn-skin');

  const crossCss = readText('css/cross-page-player.css');
  assert.ok(!/christmas/i.test(crossCss), 'css/cross-page-player.css 严禁写入圣诞皮肤耦合规则');

  // 24xsl/index.html 与 css/cross-page-player.css 通过上方内容级断言守住零圣诞耦合；
  // 数据产物（js/data.js、data/xiaosonglu/）通过 git diff 严守绝不手改红线。
  const forbiddenPrefixes = [
    'js/data.js',
    'data/xiaosonglu/',
  ];

  let diffOutput = '';
  try {
    diffOutput = execFileSync('git', ['diff', '--name-only', 'origin/main'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
  } catch {
    // 若无 origin/main 引用则跳过远端 diff，改以 HEAD diff 兜底
    diffOutput = execFileSync('git', ['diff', '--name-only', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
  }

  const changedFiles = diffOutput
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  for (const file of changedFiles) {
    for (const forbidden of forbiddenPrefixes) {
      assert.ok(
        file !== forbidden && !file.startsWith(forbidden),
        `触发物理隔离红线：严禁改动 ${file}`,
      );
    }
  }
});

test('3. 5 张圣诞 WebP 资产存在性、RIFF...WEBP 魔数、体积上限与根目录洁净度', () => {
  const sharedLimitsKB = {
    'bg.webp': 75,
    'pine_bough.webp': 65,
    'hearth_ornament.webp': 35,
    'avatar_hat.webp': 18,
  };
  const workshopLimitsKB = {
    ...sharedLimitsKB,
    'pine_canopy.webp': 135,
  };

  const verifyDir = (relDir, limitsMap, exactCount) => {
    const absDir = path.join(REPO_ROOT, relDir);
    assert.ok(fs.existsSync(absDir), `目录 ${relDir} 必须存在`);
    const entries = fs.readdirSync(absDir).filter(name => !name.startsWith('.'));
    assert.equal(entries.length, exactCount, `${relDir} 应恰好包含 ${exactCount} 张 WebP 资产，实际: ${entries.join(', ')}`);

    for (const [fileName, limitKB] of Object.entries(limitsMap)) {
      const fullPath = path.join(absDir, fileName);
      assert.ok(fs.existsSync(fullPath), `${relDir}/${fileName} 必须存在`);
      const buf = fs.readFileSync(fullPath);
      assert.ok(buf.length > 1000, `${relDir}/${fileName} 必须为非空有效图片 (${buf.length}B)`);
      assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF', `${relDir}/${fileName} 魔数前 4 字节必须为 RIFF`);
      assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP', `${relDir}/${fileName} 魔数 8..11 字节必须为 WEBP`);
      const maxBytes = limitKB * 1024;
      assert.ok(
        buf.length <= maxBytes,
        `${relDir}/${fileName} 体积超标：${(buf.length / 1024).toFixed(2)} KB > ${limitKB} KB`,
      );
    }
  };

  verifyDir('assets/christmas', sharedLimitsKB, 4);
  verifyDir('workshop/assets/christmas', workshopLimitsKB, 5);
  assert.ok(!fs.existsSync(path.join(REPO_ROOT, 'assets/christmas/pine_canopy.webp')), '主站 assets/christmas/ 不应冗余存放工作台专属 pine_canopy.webp');

  const rootAssets = fs.readdirSync(path.join(REPO_ROOT, 'assets'), { withFileTypes: true });
  const strayDrafts = rootAssets
    .filter(ent => !ent.isDirectory())
    .map(ent => ent.name)
    .filter(name => /christmas|xmas|pine|hearth|santa|snow|avatar_hat/i.test(name));
  assert.equal(strayDrafts.length, 0, `根目录 assets/ 严禁遗留圣诞草稿碎片: ${strayDrafts.join(', ')}`);
});

test('4. 主站与工作台皮肤脚本 API 契约、单 RAF + dt<=0.033、减动效静默与手机门禁', () => {
  const mainJs = readText('js/midautumn-skin.js');
  const wsJs = readText('workshop/js/midautumn-skin.js');

  for (const [label, src] of [['js/midautumn-skin.js', mainJs], ['workshop/js/midautumn-skin.js', wsJs]]) {
    assert.match(src, /class ChristmasMotionTicker/, `${label} 必须包含单主控 RAF 引擎 ChristmasMotionTicker`);
    assert.ok(src.includes('0.033'), `${label} 必须包含 dt <= 0.033 首帧/停滚恢复钳制`);
    assert.ok(src.includes('prefers-reduced-motion: reduce'), `${label} 必须检测 prefers-reduced-motion: reduce`);
    assert.ok(src.includes('max-width: 768px'), `${label} 必须包含手机端 <=768px 门禁`);
    assert.ok(src.includes('xsl_festival_motion_pref'), `${label} 必须持久化双独立动效开关 xsl_festival_motion_pref`);
    assert.ok(src.includes('motion-scrolling'), `${label} 必须接入 html.motion-scrolling 滚动冻结`);
    assert.ok(src.includes('motion-scroll-idle'), `${label} 必须监听 motion-scroll-idle 停滚恢复`);
    assert.ok(src.includes('startViewTransition'), `${label} 应渐进增强支持 document.startViewTransition`);
    assert.ok(src.includes("addEventListener('storage'"), `${label} 应支持跨标签 storage 同步`);
  }

  // 主站补齐 /memes 路径解析与 celebrateCopy 信笺彩蛋
  assert.ok(mainJs.includes("pathname.includes('/memes')"), 'js/midautumn-skin.js resolveAssetBase 必须包含 /memes');
  assert.match(mainJs, /function celebrateCopy\(/, 'js/midautumn-skin.js 必须实现 celebrateCopy');
  assert.ok(mainJs.includes('is-christmas-letter'), 'js/midautumn-skin.js 必须支持 .is-christmas-letter 信笺 Toast');

  // VM 实测主站与工作台核心 API、日期窗口、双动效开关、减动效 0 RAF 与手机门禁
  for (const [label, relPath, expectCelebrate] of [
    ['主站皮肤脚本', 'js/midautumn-skin.js', true],
    ['工作台皮肤脚本', 'workshop/js/midautumn-skin.js', false],
  ]) {
    const desktop = runSkinScriptInVm(relPath, { mobile: false, reducedMotion: false, pref: 'christmas' });
    assert.ok(desktop.api, `${label} 必须暴露 window.XSLFestivalSkin`);
    assert.equal(desktop.alias, desktop.api, `${label} 必须保留 window.MidAutumnSkin 兼容别名`);
    assert.ok(desktop.api.SKINS && desktop.api.SKINS.christmas, `${label} 必须暴露 SKINS.christmas`);
    assert.equal(typeof desktop.api.getMotionPref, 'function', `${label} 必须暴露 getMotionPref`);
    assert.equal(typeof desktop.api.setMotionPref, 'function', `${label} 必须暴露 setMotionPref`);
    if (expectCelebrate) {
      assert.equal(typeof desktop.api.celebrateCopy, 'function', `${label} 必须暴露 celebrateCopy`);
    }
    assert.equal(desktop.api.getActiveSkinId(), 'christmas', `${label} 桌面端 christmas 偏好应激活`);
    assert.equal(desktop.attrs.get('data-skin'), 'christmas', `${label} 应设置 data-skin="christmas"`);
    assert.notEqual(desktop.attrs.get('data-ambience-time'), 'night', `${label} 圣诞态不得设 data-ambience-time="night"`);
    assert.equal(desktop.metaColorScheme, 'light', `${label} 圣诞态保持 meta color-scheme=light`);
    assert.equal(desktop.rafCalls, 1, `${label} 桌面圣诞态初始化仅启动单一主控 RAF（实际 ${desktop.rafCalls}）`);

    // 圣诞窗口边界
    assert.equal(desktop.api.isChristmasPeriod(new Date('2026-12-19T23:59:59+08:00')), false);
    assert.equal(desktop.api.isChristmasPeriod(new Date('2026-12-20T00:00:00+08:00')), true);
    assert.equal(desktop.api.isChristmasPeriod(new Date('2026-12-25T12:00:00+08:00')), true);
    assert.equal(desktop.api.isChristmasPeriod(new Date('2026-12-28T23:59:59+08:00')), true);
    assert.equal(desktop.api.isChristmasPeriod(new Date('2026-12-29T00:00:00+08:00')), false);

    // 双独立动效开关切换与持久化（四站统一使用 { snow, cursor } 键名）
    const initialMotion = desktop.api.getMotionPref();
    assert.equal(initialMotion.snow, true, `${label} 默认应开启景深飘雪`);
    assert.equal(initialMotion.cursor, true, `${label} 默认应开启鼠标灵动 (cursor: true)`);
    const updatedSnow = desktop.api.setMotionPref({ snow: false });
    assert.equal(updatedSnow.snow, false, `${label} setMotionPref({ snow: false }) 应生效`);
    assert.equal(desktop.api.getMotionPref().snow, false, `${label} getMotionPref 应读回 snow: false`);
    const updatedCursor = desktop.api.setMotionPref({ cursor: false });
    assert.equal(updatedCursor.cursor, false, `${label} setMotionPref({ cursor: false }) 应生效`);
    assert.equal(desktop.api.getMotionPref().cursor, false, `${label} getMotionPref 应读回 cursor: false`);
    const persistedMotion = JSON.parse(desktop.store.get('xsl_festival_motion_pref'));
    assert.deepEqual(
      { snow: persistedMotion.snow, cursor: persistedMotion.cursor },
      { snow: false, cursor: false },
      `${label} xsl_festival_motion_pref 持久化应统一使用 snow/cursor 键名以保证四站同步`,
    );

    // prefers-reduced-motion: reduce 必须 0 RAF 启动
    const reduced = runSkinScriptInVm(relPath, { mobile: false, reducedMotion: true, pref: 'christmas' });
    assert.equal(reduced.attrs.get('data-skin'), 'christmas', `${label} 减动效模式仍保留静态圣诞视觉`);
    assert.equal(reduced.rafCalls, 0, `${label} 在 prefers-reduced-motion: reduce 下必须 0 RAF 启动`);

    // 手机端 <= 768px 严禁激活皮肤且 0 RAF
    const mobile = runSkinScriptInVm(relPath, { mobile: true, reducedMotion: false, pref: 'christmas' });
    assert.equal(mobile.api.getActiveSkinId(), 'default', `${label} 手机端必须返回 default`);
    assert.equal(mobile.attrs.get('data-skin') ?? null, null, `${label} 手机端不得设置 data-skin`);
    assert.equal(mobile.rafCalls, 0, `${label} 手机端必须 0 RAF 启动`);
  }

  // 烂梗库画中画隔离（.memes-pip）
  const pipRun = runSkinScriptInVm('js/midautumn-skin.js', { mobile: false, pref: 'christmas', pathname: '/memes/', memesPip: true });
  assert.equal(pipRun.api.getActiveSkinId(), 'default', '主站皮肤脚本在 .memes-pip 画中画窗口必须返回 default');
  assert.equal(pipRun.rafCalls, 0, '.memes-pip 画中画窗口不得启动圣诞 RAF');
});

test('5. motion/lighting 圣诞短路与画布互斥、减动效修复，以及 christmas-skin.css 性能与隔离红线', () => {
  // 5.1 js/motion.js & workshop/js/lighting/engine.js
  for (const relPath of ['js/motion.js', 'workshop/js/lighting/engine.js']) {
    const js = readText(relPath);
    assert.match(
      js,
      /dataset\.skin === 'christmas'\)\s*return;/,
      `${relPath} 的 initCursorDust 必须在圣诞皮肤下短路关闭原站绿尘`,
    );
    assert.match(
      js,
      /if\s*\(isPaused\s*\|\|\s*scrolling\s*\|\|\s*document\.documentElement\.dataset\.skin\)\s*(?:return;|\{[\s\S]*?return;)/,
      `${relPath} 的 #ambientBreezeCanvas 渲染循环必须在节日皮肤激活时停帧互斥`,
    );
    assert.ok(
      js.includes("addEventListener('xsl-skin-changed'"),
      `${relPath} 必须监听 xsl-skin-changed 实现 #ambientBreezeCanvas 停帧/恢复与桌宠徽章同步`,
    );
  }

  const mainMotionJs = readText('js/motion.js');
  assert.ok(mainMotionJs.includes("pathname.includes('/memes/')"), 'js/motion.js getAssetPath 必须兼容 /memes/');
  assert.ok(mainMotionJs.includes('.masthead ~ section .card'), 'js/motion.js initCard3DTilt 必须纳入烂梗库 .card');

  // 5.2 css/motion.css & workshop/css/04-components.css 减动效缺陷修复
  for (const relPath of ['css/motion.css', 'workshop/css/04-components.css']) {
    const css = readText(relPath);
    const reducedStart = css.indexOf('@media (prefers-reduced-motion: reduce)');
    assert.ok(reducedStart >= 0, `${relPath} 必须包含 prefers-reduced-motion: reduce 媒体查询`);
    const reducedSection = css.slice(reducedStart);

    // 解析出含 display: none 的选择器块，确保不包含业务元素 .now-playing / .banner-main h1
    const displayNoneBlocks = [...reducedSection.matchAll(/([^{}@]+)\{[^}]*display\s*:\s*none[^}]*\}/g)];
    for (const [, selectorText] of displayNoneBlocks) {
      assert.ok(
        !/\.now-playing\b/.test(selectorText),
        `${relPath} 的 prefers-reduced-motion 严禁将 .now-playing 设为 display: none`,
      );
      assert.ok(
        !/\.banner-main\s+h1\b/.test(selectorText),
        `${relPath} 的 prefers-reduced-motion 严禁将 .banner-main h1 设为 display: none`,
      );
      assert.ok(
        !/\.sound-btn\.playing\b/.test(selectorText),
        `${relPath} 的 prefers-reduced-motion 严禁将 .sound-btn.playing 设为 display: none`,
      );
    }
  }

  // 5.3 css/christmas-skin.css 红线校验
  const xmasCss = readText('css/christmas-skin.css');
  assert.ok(xmasCss.includes('color-scheme: light'), 'css/christmas-skin.css 必须声明 color-scheme: light 保护原生表单与 select');
  assert.ok(xmasCss.includes('html[data-skin="christmas"]:not(.memes-pip)'), 'css/christmas-skin.css 必须使用 :not(.memes-pip) 隔离画中画窗口');
  assert.ok(xmasCss.includes('.sound-btn:not(.playing)::after'), 'css/christmas-skin.css 追光必须使用 .sound-btn:not(.playing)::after 避让播放角标');
  assert.match(
    xmasCss,
    /\.sound-btn\.playing::after\s*\{[^}]*opacity:\s*1/,
    'css/christmas-skin.css 的 .sound-btn.playing::after 必须显式置 opacity: 1 防止被追光伪元素透明覆盖',
  );
  assert.ok(xmasCss.includes('.cross-page-song-player'), 'css/christmas-skin.css 必须原位覆写跨页续播条样式');

  // 守护 #40 P0/P1 修复：左侧 .site-tab 裸文本不被 ::before 遮挡 + .sticky-toolbar 透明无直角外框
  assert.match(
    xmasCss,
    /html\[data-skin="christmas"\]:not\(\.memes-pip\)\s+\.site-tab\s*\{[^}]*isolation:\s*isolate/,
    'css/christmas-skin.css 的 .site-tab 必须设 isolation: isolate',
  );
  assert.match(
    xmasCss,
    /html\[data-skin="christmas"\]:not\(\.memes-pip\)\s+\.site-tab::before\s*\{[^}]*z-index:\s*-1/,
    'css/christmas-skin.css 的 .site-tab::before 必须设 z-index: -1 防止遮挡书签裸文本',
  );
  assert.match(
    xmasCss,
    /html\[data-skin="christmas"\]:not\(\.memes-pip\)\s+\.sticky-toolbar\s*\{[^}]*background:\s*transparent/,
    'css/christmas-skin.css 的 .sticky-toolbar 必须保持透明，避免圆角搜索卡外形成深绿直角框',
  );

  // 严守桌面 4000+ .song-item 零 backdrop-filter
  const songItemRule = /html\[data-skin="christmas"\]:not\(\.memes-pip\)\s+\.song-item[^{]*\{([^}]*)\}/.exec(xmasCss);
  assert.ok(songItemRule, 'css/christmas-skin.css 必须包含 .song-item 规则');
  assert.match(songItemRule[1], /backdrop-filter:\s*none/, 'css/christmas-skin.css 的 .song-item 必须显式禁用 backdrop-filter');
  assert.ok(!/backdrop-filter:\s*blur/i.test(songItemRule[1]), 'css/christmas-skin.css 的 .song-item 严禁开启 backdrop-filter blur');

  // 手机端屏蔽与减动效保留串灯 0.85 温暖常亮
  assert.match(xmasCss, /@media \(max-width: 768px\)(?:,\s*\(hover: none\) and \(pointer: coarse\))?[\s\S]*#festivalSkinBtn/, 'css/christmas-skin.css 手机端必须隐藏 #festivalSkinBtn');
  assert.match(xmasCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*opacity:\s*0\.85/, 'css/christmas-skin.css 减动效下串灯必须保持 opacity: 0.85 温暖常亮');

  // 5.4 workshop/css/christmas-skin.css 红线校验
  const wsXmasCss = readText('workshop/css/christmas-skin.css');
  assert.ok(wsXmasCss.includes('color-scheme: light'), 'workshop/css/christmas-skin.css 必须声明 color-scheme: light');
  assert.match(wsXmasCss, /\.glass-card\s*\{[^}]*backdrop-filter:\s*none/, 'workshop/css/christmas-skin.css .glass-card 必须禁用高开销 backdrop-filter');
  assert.match(wsXmasCss, /@media \(max-width: 768px\)[\s\S]*#festivalSkinBtn/, 'workshop/css/christmas-skin.css 手机端必须隐藏 #festivalSkinBtn');
  assert.match(wsXmasCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*opacity:\s*0\.85/, 'workshop/css/christmas-skin.css 减动效下串灯必须保持 opacity: 0.85');

  // 5.5 复制信笺挂载点
  const appJs = readText('js/app.js');
  assert.ok(appJs.includes('is-christmas-letter') && appJs.includes('celebrateCopy'), 'js/app.js showToast 必须挂载圣诞信笺 celebrateCopy 并在常态清理');
  const memeJs = readText('memes/meme-bank.js');
  assert.ok(memeJs.includes('XSLFestivalSkin?.celebrateCopy?.'), 'memes/meme-bank.js 必须以沙箱安全可选链调用 celebrateCopy');
});

test('6. P1/P2 皮肤与动效专项回归：弹层防误关、前景星尘、右枝锚定、吸顶保护、桌宠无障碍、字体子集与减动效', () => {
  const xmasCss = readText('css/christmas-skin.css');
  const motionCss = readText('css/motion.css');
  const skinJs = readText('js/midautumn-skin.js');
  const motionJs = readText('js/motion.js');

  // P1-1: 皮肤菜单点击圣诞选项阻止冒泡 + 原地更新 DOM + ARIA 状态同步
  assert.match(
    skinJs,
    /querySelectorAll\('\.skin-option-item'\)[\s\S]*?addEventListener\('click',\s*\(e\)\s*=>\s*\{\s*e\.stopPropagation\(\);/,
    'js/midautumn-skin.js .skin-option-item 点击回调必须调用 e.stopPropagation() 防止点击圣诞选项后误关弹层',
  );
  assert.ok(skinJs.includes("aria-haspopup', 'menu'") || skinJs.includes('aria-haspopup="menu"'), '必须为 #festivalSkinBtn 维护 aria-haspopup="menu"');
  assert.ok(skinJs.includes('aria-expanded'), '必须为 #festivalSkinBtn 同步维护 aria-expanded');
  assert.ok(skinJs.includes('buildPopoverDom') && skinJs.includes('motionSection.hidden = (activeSkin !== \'christmas\')'), '皮肤菜单应原地更新属性/类名避免重建 innerHTML 丢失焦点');

  // P1-2: 彻底移除 motion.css 中对 Xiaosonglu KuaiLe 字体子集的错误引用
  assert.ok(
    !/Xiaosonglu KuaiLe/.test(motionCss),
    'css/motion.css 严禁对 .scrapbook-companion / .fortune-card / .floating-sound-bubble 套用 Xiaosonglu KuaiLe 子集字体',
  );

  // P1-3: initWashiTapeCorners 不覆盖 sticky；christmas-skin.css 不破坏按钮墙 .player-card 吸顶并避让串灯
  assert.match(
    motionJs,
    /getComputedStyle\(target\)\.position\s*===\s*'static'/,
    'js/motion.js initWashiTapeCorners 必须仅在 position === static 时设置 relative，保护 .tabs 与 .player-card 吸顶',
  );
  const playerCardRules = [...xmasCss.matchAll(/html\[data-skin="christmas"\]:not\(\.memes-pip\)[^{]*\.player-card\s*\{([^}]*)\}/g)];
  assert.ok(playerCardRules.length >= 1, 'css/christmas-skin.css 应包含 .player-card 规则');
  for (const [, body] of playerCardRules) {
    assert.ok(!/position:\s*relative/.test(body), 'css/christmas-skin.css 不得给 .player-card 写入 position: relative 破坏吸顶');
  }
  assert.match(xmasCss, /html\[data-skin="christmas"\]:not\(\.memes-pip\)\s+\.tabs\s*\{[^}]*margin-top:\s*24px/, '圣诞皮肤 .tabs 应留出上间距避让顶栏串灯');

  // P1-4 & P1-15: 桌宠收起按钮放行 + 键盘无障碍 + 歌签 Escape/回焦 + z-index 降级 + 触控热区 >= 24px
  assert.match(
    motionJs,
    /closest\('#companionToggleBtn'\)\)\s*return;/,
    'js/motion.js petWrap pointerdown 必须放行 #companionToggleBtn，避免 setPointerCapture 劫持点击',
  );
  assert.ok(motionJs.includes('id="companionPet" role="button" tabindex="0"'), '#companionPet 必须具备 role="button" 与 tabindex="0"');
  assert.match(motionJs, /e\.key === 'Enter' \|\| e\.key === ' '/, '#companionPet 必须支持 Enter/Space 键盘触发');
  assert.match(motionJs, /e\.key === 'Escape' && modal\.classList\.contains\('active'\)/, '#fortuneModalBackdrop 必须支持 Escape 关闭与回焦');
  assert.match(motionCss, /\.scrapbook-companion\s*\{[^}]*z-index:\s*45;/, '.scrapbook-companion z-index 必须降至 45（低于遮罩与抽屉）');
  assert.match(motionCss, /\.companion-toggle-btn\s*\{[^}]*width:\s*24px;[^}]*height:\s*24px;/, '移动端与桌面端 .companion-toggle-btn 热区必须 >= 24px');

  // P1-5: 圣诞右松枝对称锚定右缘
  const rightBough = /(?<!,\s*)\.christmas-side-bough-right\s*\{([^}]*)\}/.exec(xmasCss);
  assert.ok(rightBough, '必须存在独立的 .christmas-side-bough-right 规则');
  assert.match(rightBough[1], /transform:\s*translateX\(92%\)\s*scaleX\(-1\)/, '圣诞右松枝必须使用 translateX(92%) scaleX(-1) 精确对称锚定右缘');
  assert.match(xmasCss, /@keyframes xmasBoughRightSway[\s\S]*?translateX\(92%\)\s*scaleX\(-1\)\s*rotate/, 'xmasBoughRightSway 关键帧必须保持 translateX(92%) scaleX(-1) 锚定右缘');

  // P1-6: 圣诞鼠标星尘尾迹绘于前景非交互层 #festivalCursorCanvas（背景雪维持 z-index: 1）
  assert.match(xmasCss, /#festivalSkinCanvas\s*\{[^}]*z-index:\s*1;/, '背景飘雪 #festivalSkinCanvas 保持 z-index: 1 不遮字');
  assert.match(xmasCss, /#festivalCursorCanvas\s*\{[^}]*pointer-events:\s*none;[^}]*z-index:\s*42;/, '前景星尘尾迹 #festivalCursorCanvas 必须为 pointer-events: none 且浮于 .app 之上');
  const desktopXmas = runSkinScriptInVm('js/midautumn-skin.js', { mobile: false, reducedMotion: false, pref: 'christmas' });
  const canvasIds = desktopXmas.body.children.map(el => el.id);
  assert.ok(canvasIds.includes('festivalSkinCanvas') && canvasIds.includes('festivalCursorCanvas'), '桌面圣诞态应挂载背景雪与前景尾迹双画布（单主控 RAF）');
  assert.equal(desktopXmas.rafCalls, 1, '双画布仍须复用单一主控 RAF');

  // P1-7: 粗指针平板/横屏手机门禁与 body::before 防穿透
  const coarseTablet = runSkinScriptInVm('js/midautumn-skin.js', { mobile: false, coarsePointer: true, finePointer: false, pref: 'christmas' });
  assert.equal(coarseTablet.api.getActiveSkinId(), 'default', '粗指针平板必须屏蔽节日皮肤返回 default');
  assert.equal(coarseTablet.rafCalls, 0, '粗指针平板必须 0 RAF 启动');
  assert.ok(xmasCss.includes('html[data-skin="christmas"]:not(.memes-pip) body::before'), '圣诞皮肤必须隐藏 body::before 防人物底图穿透');

  // P1-15: 减动效专项（保留桌宠与歌签入口、禁 0.01ms 反模式、scrollIntoView 降级、禁 16.6Hz 频闪、动态监听）
  const companionFn = motionJs.slice(motionJs.indexOf('function initScrapbookCompanion()'), motionJs.indexOf('function openFortuneCard()'));
  assert.ok(!/^\s*if\s*\(prefersReducedMotion\(\)\)\s*return;/m.test(companionFn), 'initScrapbookCompanion 减动效下不得直接 return 删除桌宠与歌签入口');
  const motionCssCode = motionCss.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!motionCssCode.includes('0.01ms'), 'css/motion.css 必须移除 animation-duration/transition-duration: 0.01ms 反模式');
  const reducedMotionBlock = motionCssCode.slice(motionCssCode.indexOf('@media (prefers-reduced-motion: reduce)'));
  for (const sel of [
    '.title-icon',
    '.song-play-btn.playing',
    '.mobile-fab.timer-running',
    '.empty-icon-cute',
    '.vinyl-wrapper.playing::before',
    '.song-next-btn.anim-pop',
    '.favorite-star.anim-pop',
    '#playerFavBtn.active',
  ]) {
    assert.ok(reducedMotionBlock.includes(sel), `css/motion.css 减动效必须覆盖 ${sel}`);
  }
  assert.ok(motionJs.includes("prefersReducedMotion() ? 'auto' : 'smooth'"), 'openFortuneCard scrollIntoView 必须在减动效下退化为 auto');
  assert.match(motionJs, /if\s*\(prefersReducedMotion\(\)\s*\|\|\s*useLiteMotion\(\)\s*\|\|\s*document\.documentElement\.dataset\.skin\)\s*\{\s*stopBreeze\(true\);/, 'syncBreezeState 在节日皮肤激活时必须提前停帧，不分配无用微风画布显存');
  assert.match(skinJs, /clearPopoverCloseTimer\(\)/, '皮肤弹层必须追踪并清理 220ms 延时关闭句柄防止误关');
  const shockwavesFn = motionJs.slice(
    motionJs.indexOf('function initButtonShockwaves()'),
    motionJs.indexOf('function initDappledSunlight()'),
  );
  assert.ok(!/,\s*60\)/.test(shockwavesFn), 'initButtonShockwaves 必须移除 60ms (16.6Hz) 频闪轮盘');
  assert.match(shockwavesFn, /if\s*\(prefersReducedMotion\(\)\s*\|\|\s*useLiteMotion\(\)\)\s*return;/, 'initButtonShockwaves 轮盘必须在减动效与轻量模式下静默');
  assert.match(motionJs, /reducedMq\.addEventListener\('change',\s*syncBreezeState\)/, 'ambientBreezeCanvas 必须动态响应 prefers-reduced-motion 变更');

  // P2-13 & P2-14: 灯泡复位、关雪清屏、移动端停动画类名修复、音符 fixed 定位、中意页对比度与悬停阴影
  assert.match(skinJs, /el\.style\.setProperty\('--swing-deg',\s*'0deg'\)/, 'rebuildBulbStates 重建前必须清零旧灯泡 --swing-deg');
  assert.match(skinJs, /if\s*\(!this\.motionPref\.snow\s*&&\s*this\.ctx\)\s*\{\s*this\.ctx\.clearRect/, 'syncMotionPref 关雪时必须立即清背景雪画布防残影');
  assert.match(skinJs, /if\s*\(isMobileViewport\(\)\)\s*\{\s*closeSkinPopover\(false\);/, 'mobileMq 变更切到移动端时必须关闭皮肤弹层');
  assert.match(xmasCss, /\.fav-list-hd\s+\.subtle-title\s*\{[^}]*color:\s*#f4ebd8/, '圣诞中意页 .fav-list-hd .subtle-title 必须为高对比浅象牙色');
  assert.match(xmasCss, /\.fav-empty\s*\{[^}]*color:\s*#3d4f43/, '圣诞中意页 .fav-empty 必须具备高对比度');
  assert.match(motionCss, /\.ambient-melody-note\s*\{[^}]*position:\s*fixed;/, '.ambient-melody-note 必须使用 position: fixed 修复滚屏消失');
  assert.ok(!/\.companion-idle-float\b/.test(motionCss) && !/\.badge-sprout-sway\b/.test(motionCss), 'motion.css 移动端禁动画不得使用错写的 @keyframes 类名');

  // 异常 pref 统一回退 default（与 index.html <head> 一致）
  const corruptPref = runSkinScriptInVm('js/midautumn-skin.js', { mobile: false, pref: 'corrupt_value' });
  assert.equal(corruptPref.api.getPreference(), 'default', '未知非法 pref 必须统一回退 default');
  assert.equal(corruptPref.api.getActiveSkinId(), 'default', '未知非法 pref 不得误激活节日皮肤');
});
