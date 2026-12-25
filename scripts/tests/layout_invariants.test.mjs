// 布局回归测试：守住两个曾经真实踩过的坑。
//
// 坑一：grid-template-areas 里的命名区域必须是矩形。同一个名字若出现在
//   跨行跨列的位置（例如第 4 列的第 2 行 + 整行第 3 行，拼成 L 形），
//   浏览器会判定**整条声明非法并静默丢弃**，computed 值变成 none。
//   后果是所有 grid-area 定位全部失效，控件掉进隐式列挤成一团。
//   这个失败没有任何报错，只有真的渲染才会发现，所以必须在测试里守住。
//
// 坑二：网格轨道数必须够。用 grid-column: 8 落位时如果只声明了 6 条轨道，
//   浏览器会补出暗含轨道，宽度失控（曾经把播放栏从 370px 撑到 472px）。
//
// 运行：node --test scripts/tests/layout_invariants.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const indexHtml = await readFile(new URL('index.html', root), 'utf8');
const crossPageCss = await readFile(new URL('css/cross-page-player.css', root), 'utf8');
const listenCss = await readFile(new URL('css/listen-together.css', root), 'utf8');

function styleBlocks(html) {
  return [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1]);
}

// 去掉注释，避免注释里提到属性名时被误判
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

// 从 CSS 里取出所有真实的 `<property>: <value>;` 声明
function declarations(css, property) {
  const clean = stripComments(css);
  const found = [];
  const pattern = new RegExp(`(?:^|[;{\\s])${property}\\s*:`, 'g');
  let match;
  while ((match = pattern.exec(clean)) !== null) {
    let i = pattern.lastIndex;
    let depth = 0;
    let value = '';
    while (i < clean.length) {
      const ch = clean[i];
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (depth === 0 && (ch === ';' || ch === '}')) break;
      value += ch;
      i += 1;
    }
    found.push(value.trim());
  }
  return found;
}

function parseAreaRows(value) {
  return [...value.matchAll(/"([^"]*)"/g)]
    .map(match => match[1].trim().split(/\s+/).filter(Boolean));
}

// 取出所有 selector 匹配的规则体（同名选择器可能有多条，例如手机端播放栏的
// backdrop-filter 补丁和网格规则是同名分开写的）
function rulesFor(css, selector) {
  const clean = stripComments(css);
  const bodies = [];
  const pattern = new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`, 'g');
  let match;
  while ((match = pattern.exec(clean)) !== null) {
    bodies.push(clean.slice(match.index, clean.indexOf('}', match.index)));
  }
  return bodies;
}

function mobilePlayerBarGridRule(css) {
  const grid = rulesFor(css, 'html body .player-bar').find(body => /display:\s*grid/.test(body));
  assert.ok(grid, '找不到手机端播放栏的网格规则（html body .player-bar { display: grid }）');
  return grid;
}

test('grid-template-areas 的每个命名区域都必须是矩形', () => {
  const sources = [
    { name: 'index.html 内联样式', css: styleBlocks(indexHtml).join('\n') },
    { name: 'css/cross-page-player.css', css: crossPageCss },
    { name: 'css/listen-together.css', css: listenCss },
  ];

  let checked = 0;
  for (const { name, css } of sources) {
    for (const value of declarations(css, 'grid-template-areas')) {
      const rows = parseAreaRows(value);
      assert.ok(rows.length > 0, `${name}: 无法解析的 grid-template-areas → ${value}`);
      checked += 1;

      const columnCounts = new Set(rows.map(row => row.length));
      assert.equal(columnCounts.size, 1, `${name}: grid-template-areas 每行列数必须一致 → ${value}`);

      const cells = new Map();
      rows.forEach((row, rowIndex) => {
        row.forEach((cellName, columnIndex) => {
          if (cellName === '.') return; // 空位不算区域
          if (!cells.has(cellName)) cells.set(cellName, []);
          cells.get(cellName).push([rowIndex, columnIndex]);
        });
      });

      for (const [cellName, list] of cells) {
        const rowIndexes = list.map(([r]) => r);
        const columnIndexes = list.map(([, c]) => c);
        const minRow = Math.min(...rowIndexes);
        const maxRow = Math.max(...rowIndexes);
        const minColumn = Math.min(...columnIndexes);
        const maxColumn = Math.max(...columnIndexes);
        const expected = (maxRow - minRow + 1) * (maxColumn - minColumn + 1);
        assert.equal(
          list.length,
          expected,
          `${name}: 命名区域「${cellName}」不是矩形（占 ${list.length} 格，矩形应为 ${expected} 格）→ ${value}`,
        );
      }
    }
  }

  assert.ok(checked > 0, '应当至少检查到一条 grid-template-areas 声明（跨页播放器用到了它）');
});

test('手机端播放栏用显式行列定位，且声明的轨道数覆盖所有落位', () => {
  const css = styleBlocks(indexHtml).join('\n');
  const clean = stripComments(css);
  const mobileRule = mobilePlayerBarGridRule(css);

  assert.match(mobileRule, /display:\s*grid\s*!important/, '手机端播放栏必须是网格');
  assert.doesNotMatch(mobileRule, /grid-template-areas/, '手机端播放栏不应使用命名区域（会被 L 形判非法）');

  const columnDecl = declarations(mobileRule, 'grid-template-columns')[0];
  assert.ok(columnDecl, '手机端播放栏必须声明 grid-template-columns');
  const trackCount = columnDecl.split(/\s+(?![^(]*\))/).filter(Boolean).length;

  const placements = [...clean.matchAll(/\.player-bar[^{}]*\{[^}]*grid-column:\s*([^;]+);/g)]
    .map(match => match[1].trim());
  assert.ok(placements.length > 0, '手机端播放栏应当用 grid-column 落位');

  for (const placement of placements) {
    if (placement === '1 / -1') continue; // 整行，不受轨道数限制
    for (const value of placement.split('/').map(part => part.trim())) {
      if (value === 'auto' || value === '-1') continue;
      const column = Number(value);
      assert.ok(Number.isFinite(column), `无法解析的 grid-column 落位: ${placement}`);
      assert.ok(
        column <= trackCount + 1,
        `grid-column 落位到第 ${column} 列，但只声明了 ${trackCount} 条轨道（会补出暗含轨道并撑宽布局）: ${placement}`,
      );
    }
  }
});

test('手机端播放栏宽度锁定为视口宽减 20px，避免被内容撑开', () => {
  const css = styleBlocks(indexHtml).join('\n');
  const mobileRule = mobilePlayerBarGridRule(css);
  assert.match(mobileRule, /width:\s*calc\(100vw\s*-\s*20px\)/, '手机端播放栏宽度必须显式锁定');
});

test('皮肤样式表顺序、viewport-fit、color-scheme 与触屏门控不变量', async () => {
  const head = indexHtml.slice(0, indexHtml.indexOf('</head>'));
  const lastStyleClose = head.lastIndexOf('</style>');
  const midCssPos = head.indexOf('css/midautumn-skin.css?v=');
  const xmasCssPos = head.indexOf('css/christmas-skin.css?v=');

  assert.ok(lastStyleClose > 0, 'index.html <head> 必须包含内联 </style>');
  assert.ok(midCssPos > lastStyleClose, 'css/midautumn-skin.css 必须位于内联 </style> 之后，避免被 :root.theme-xiaosonglu 覆盖');
  assert.ok(xmasCssPos > lastStyleClose, 'css/christmas-skin.css 必须位于内联 </style> 之后');
  assert.match(head, /<meta\s+name="viewport"[^>]*viewport-fit=cover/i, 'viewport 必须包含 viewport-fit=cover 以激活安全区');
  assert.match(head, /<meta\s+name="color-scheme"\s+content="light"/i, '<head> 必须声明 color-scheme 元标签');
  assert.ok(
    head.includes("window.matchMedia('(max-width: 768px), (hover: none) and (pointer: coarse)').matches"),
    '预水合皮肤门控必须同时拦住 <=768px 与粗指针触屏设备',
  );

  for (const rel of ['buttons/index.html', 'memes/index.html']) {
    const subHtml = await readFile(new URL(rel, root), 'utf8');
    const subHead = subHtml.slice(0, subHtml.indexOf('</head>'));
    assert.match(subHead, /<meta\s+name="color-scheme"\s+content="light"/i, `${rel} 必须声明 color-scheme 元标签`);
    assert.ok(
      subHead.includes("window.matchMedia('(max-width: 768px), (hover: none) and (pointer: coarse)').matches"),
      `${rel} 预水合皮肤门控必须与 index.html 对齐包含粗指针触屏设备`,
    );
    assert.ok(
      subHead.includes('const rawPref = localStorage.getItem') && subHead.includes("legacyPref === 'on'"),
      `${rel} 预水合脚本必须规范化 legacyPref 与 index.html 一致`,
    );
  }

  const css = stripComments(styleBlocks(indexHtml).join('\n'));
  assert.match(
    css,
    /@media\s*\(min-width:\s*769px\)\s*and\s*\(hover:\s*none\)\s*and\s*\(pointer:\s*coarse\)[\s\S]*html:not\(\[data-skin="christmas"\]\):not\(\[data-skin="midautumn"\]\)\s+body::before/,
    '粗指针触屏设备的 body::before 人物底图必须排除节日皮肤',
  );
});

test('睡眠定时脱离播放栏、窄桌面与移动端防溢出/防碰撞不变量', () => {
  const css = stripComments(styleBlocks(indexHtml).join('\n'));

  const playerBarStart = indexHtml.indexOf('<div class="player-bar" id="playerBar"');
  const timerPopStart = indexHtml.indexOf('id="playerTimerPopover"');
  const playlistStart = indexHtml.indexOf('id="playlistPanel"');
  assert.ok(playerBarStart > 0 && timerPopStart > playerBarStart && playlistStart > timerPopStart);
  const betweenBarAndPop = indexHtml.slice(playerBarStart, timerPopStart);
  const openDivs = (betweenBarAndPop.match(/<div\b/g) || []).length;
  const closeDivs = (betweenBarAndPop.match(/<\/div>/g) || []).length;
  assert.ok(
    betweenBarAndPop.includes('id="playerVolume"') && openDivs === closeDivs + 1,
    `#playerTimerPopover 必须独立于 #playerBar 之外挂载在 body 下（检测到 <div>=${openDivs}, </div>=${closeDivs}）`,
  );

  assert.match(css, /\.player-bar\s+\.player-info\s*\{[^}]*padding:\s*0\s+38px\s+0\s+10px/, '移动端播放栏歌名右侧必须留出 38px 避让歌词画中画按钮');
  assert.match(css, /\.player-bar\s+input\[type=range\]\.player-range\s*\{[^}]*min-width:\s*0;[^}]*width:\s*100%/, '移动端进度条必须重置 min-width: 0 避免 360px/375px 溢出');
  assert.doesNotMatch(css, /@media\s*\(max-width:\s*720px\)/, '失效的 max-width: 720px 死规则应已清理');
  assert.match(css, /@media\s*\(min-width:\s*769px\)\s*and\s*\(max-width:\s*980px\)[\s\S]*?\.player-info\s*\{[^}]*min-width:\s*110px/, '769px~980px 窄桌面必须保护 .player-info 最小宽度');
  assert.match(css, /@media\s*\(min-width:\s*769px\)\s*and\s*\(max-width:\s*1260px\)[\s\S]*?\.site-tabs:focus-within/, '窄桌面左侧 .site-tabs 必须收回并支持 :focus-within 展开');
  assert.match(css, /@media\s*\(max-width:\s*768px\)\s*\{[^}]*\.back-top\s*\{[^}]*left:\s*max\(12px,\s*env\(safe-area-inset-left\)\)/, '移动端 #backTopBtn 必须移至左侧避开右下 4 枚 #mobileFabs');
  assert.match(css, /\.mobile-fabs\s*\{\s*bottom:\s*calc\(74px\s*\+\s*env\(safe-area-inset-bottom\)\)/, '移动端无播放栏态 .mobile-fabs 必须计入 safe-area-inset-bottom');
});

test('全站 z-index 刻度、无障碍语义与首屏防 CLS 不变量', () => {
  const css = stripComments(styleBlocks(indexHtml).join('\n'));
  const siteTabsRule = rulesFor(css, '.site-tabs')[0] || '';
  assert.match(siteTabsRule, /z-index:\s*40\b/, '默认 .site-tabs 层级必须降至 40');

  const ratingPopRule = rulesFor(css, '.rating-pop-layer')[0] || '';
  assert.match(ratingPopRule, /z-index:\s*12000\b/, '.rating-pop-layer 层级必须提至 12000');

  const timerPopRule = rulesFor(css, '.timer-popover')[0] || '';
  assert.match(timerPopRule, /z-index:\s*10050\b/, '.timer-popover 层级必须设为 10050（低于一起听 13000）');

  const ratingCloseRule = rulesFor(css, '.rating-pop-close')[0] || '';
  assert.match(ratingCloseRule, /width:\s*26px;[\s\S]*height:\s*26px/, '.rating-pop-close 点击热区不得小于 24×24px');
  const favRemoveRule = rulesFor(css, '.fav-item-remove')[0] || '';
  assert.match(favRemoveRule, /width:\s*26px;[\s\S]*height:\s*26px/, '.fav-item-remove 点击热区不得小于 24×24px');

  assert.match(indexHtml, /<nav class="site-tabs" aria-label="[^"]+">/, '.site-tabs 必须使用语义 <nav>');
  assert.match(indexHtml, /<nav class="header-nav" aria-label="[^"]+">/, '.header-nav 必须使用语义 <nav>');
  assert.match(indexHtml, /<div class="tabs" role="tablist"/, '.tabs 必须声明 role="tablist"');
  assert.match(indexHtml, /role="tab"[^>]*aria-selected="true"/, '.tab-btn 必须声明 role="tab" 与 aria-selected');

  for (const id of [
    'detailCloseBtn', 'refreshBtn', 'clearSearchBtn', 'closeFilterDrawerBtn',
    'playerPrevBtn', 'playerToggleBtn', 'playerNextBtn', 'playerShuffleBtn',
    'playerFavBtn', 'playerTimerBtn', 'playlistCloseBtn', 'songlistCloseBtn',
    'songlistFab', 'playlistFab', 'mobileTimerFab',
    'searchInput', 'sortFieldSelect', 'sortDirSelect',
    'historyYearSelect', 'historyMonthSelect', 'historyDaySelect',
    'playerSeek', 'playerVolume',
  ]) {
    const tagMatch = new RegExp(`<[^>]+id="${id}"[^>]*>`).exec(indexHtml);
    assert.ok(tagMatch, `缺少元素 #${id}`);
    assert.match(tagMatch[0], /\baria-label="[^"]+"/, `#${id} 必须提供语义化 aria-label`);
  }

  for (const dialogId of [
    'detailModal', 'playerTimerPopover', 'filterCard',
  ]) {
    const tagMatch = new RegExp(`<[^>]+id="${dialogId}"[^>]*>`).exec(indexHtml);
    assert.ok(tagMatch, `缺少弹窗 #${dialogId}`);
    assert.match(tagMatch[0], /\brole="dialog"/, `#${dialogId} 必须声明 role="dialog"`);
    assert.match(tagMatch[0], /\baria-labelledby="[^"]+"/, `#${dialogId} 必须声明 aria-labelledby`);
  }
  for (const overlayId of [
    'songlistDialogOverlay', 'favUploadOverlay', 'favLoadOverlay',
    'favAutoSyncSetupOverlay', 'favAutoSyncConflictOverlay', 'thanksOverlay', 'songlistPickerOverlay',
  ]) {
    const pos = indexHtml.indexOf(`id="${overlayId}"`);
    assert.ok(pos > 0, `缺少弹窗遮罩 #${overlayId}`);
    const slice = indexHtml.slice(pos, pos + 240);
    assert.match(slice, /role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="[^"]+"/, `#${overlayId} 内部弹窗必须声明完整 dialog ARIA 属性`);
  }

  assert.match(indexHtml, /class="title-logo"\s+width="162"\s+height="162"/, 'title-logo 必须声明显式宽高防止 CLS');
  assert.match(indexHtml, /assets\/24xsl-title\.webp"\s+alt="24点"\s+width="198"\s+height="88"/, '24xsl-title.webp 必须声明显式宽高防止 CLS');
  const skinBtnMatch = /<button[^>]*id="festivalSkinBtn"[\s\S]*?<\/button>/.exec(indexHtml);
  assert.ok(skinBtnMatch && !skinBtnMatch[0].includes('中秋'), '#festivalSkinBtn 初始占位不应硬编码「中秋」防止首屏闪烁');
});

test('手机横屏布局与防裁切不变量', async () => {
  const landscapeQuery = '(orientation: landscape) and (max-height: 540px) and (max-width: 1024px)';
  const styleStart = indexHtml.indexOf('<style id="mobileLandscapeCss">');
  const styleEnd = indexHtml.indexOf('</style>', styleStart);
  const midCssPos = indexHtml.indexOf('css/midautumn-skin.css?v=');
  assert.ok(styleStart > 0 && styleEnd > styleStart, 'index.html 必须包含独立 <style id="mobileLandscapeCss">');
  assert.ok(styleEnd < midCssPos, 'mobileLandscapeCss 必须位于 css/midautumn-skin.css 之前');

  const landscapeCss = stripComments(indexHtml.slice(styleStart, styleEnd));
  assert.ok(landscapeCss.includes(`@media ${landscapeQuery}`), 'mobileLandscapeCss 必须声明统一手机横屏媒体查询');
  assert.match(landscapeCss, /\.site-tabs\s*\{[^}]*display:\s*none\s*!important/, '横屏下必须隐藏左侧 .site-tabs');
  assert.match(landscapeCss, /\.header-nav\s*\{[^}]*display:\s*flex\s*!important;[\s\S]*?flex-direction:\s*row/, '横屏下必须启用横向 .header-nav');
  assert.match(landscapeCss, /\.tabs\s*\{[^}]*position:\s*static/, '横屏下 .tabs 必须取消吸顶');
  assert.match(landscapeCss, /\.sticky-toolbar\s*\{[^}]*position:\s*static/, '横屏下 .sticky-toolbar 必须取消吸顶');
  assert.match(landscapeCss, /\.list-wrap,[\s\S]*?\.fav-list\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/, '横屏宽>=600px 必须采用双列歌单网格');
  assert.match(landscapeCss, /html body \.player-bar\s*\{[^}]*display:\s*flex\s*!important/, '横屏下 .player-bar 必须切为单行 flex 胶囊栏');
  assert.match(landscapeCss, /\.playlist-panel\.show,[\s\S]*?\.playlist-panel\.mobile-open\s*\{[^}]*top:\s*max\(8px, env\(safe-area-inset-top/, '横屏下播放列表面板必须约束顶部安全区');
  assert.match(landscapeCss, /\.timer-popover\s*\{[^}]*top:\s*50%\s*!important;[^}]*left:\s*50%\s*!important/, '横屏下睡眠定时弹层必须视口居中');
  assert.match(landscapeCss, /html:not\(\[data-skin="christmas"\]\):not\(\[data-skin="midautumn"\]\)\s+body::before/, '横屏人像底图必须排除节日皮肤');

  const motionCss = stripComments(await readFile(new URL('css/motion.css', root), 'utf8'));
  const appJs = await readFile(new URL('js/app.js', root), 'utf8');
  assert.ok(motionCss.includes(`@media ${landscapeQuery}`), 'css/motion.css 必须同步手机横屏媒体查询');
  assert.ok(stripComments(listenCss).includes(`@media ${landscapeQuery}`), 'css/listen-together.css 必须同步手机横屏媒体查询');
  assert.ok(appJs.includes(`const MOBILE_LANDSCAPE_QUERY = '${landscapeQuery}';`), 'js/app.js 必须同步 MOBILE_LANDSCAPE_QUERY');

  assert.match(indexHtml, /css\/motion\.css\?v=24\b/, 'index.html 必须递增 motion.css 版本号');
  assert.match(indexHtml, /css\/listen-together\.css\?v=6\b/, 'index.html 必须递增 listen-together.css 版本号');
  assert.match(indexHtml, /js\/app\.js\?v=124\b/, 'index.html 必须递增 app.js 版本号');
});
