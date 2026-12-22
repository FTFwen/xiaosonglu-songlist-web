/**
 * workshop/js/ui/command-palette.js
 * UI Overlay Controller: 全局命令面板 (Ctrl+K / Cmd+K / /)
 * - 原生 <dialog closedby="any"> + ARIA combobox + listbox + aria-activedescendant
 * - <1.2KB Intl.Collator('zh-CN-u-co-pinyin') 23 边界二分法拼音首字母索引（457 首歌内存缓存 <2ms）
 * - 统一检索：行内 = 速算 (calculator.js)、书签、457 首歌曲、全生态子站、桌面快捷指令
 */

import { store as defaultStore } from '#core/store';
import { audioHub } from '#core/audio-hub';
import { sanitizeHttpUrl } from '#core/url-safety';
import {
  setupDialogEnhancements,
  closeDialogAnimated,
  isImeComposing,
  safeViewTransition,
  showToast,
  announceStatus,
} from '#core/dialog-utils';
import { evaluateExpression, formatCalcResult } from '#widgets/calculator';

const PINYIN_BOUNDARIES = [
  ['a', '吖'], ['b', '八'], ['c', '嚓'], ['d', '哒'], ['e', '妸'],
  ['f', '发'], ['g', '旮'], ['h', '哈'], ['j', '丌'], ['k', '咔'],
  ['l', '垃'], ['m', '妈'], ['n', '拿'], ['o', '喔'], ['p', '妑'],
  ['q', '七'], ['r', '呥'], ['s', '仨'], ['t', '他'], ['w', '屲'],
  ['x', '夕'], ['y', '丫'], ['z', '帀'],
];

let pinyinCollator = null;
const charInitialCache = new Map();

function getCollator() {
  if (pinyinCollator === null) {
    try {
      pinyinCollator = new Intl.Collator('zh-CN-u-co-pinyin');
    } catch {
      pinyinCollator = false;
    }
  }
  return pinyinCollator;
}

function getHanziInitial(ch) {
  if (charInitialCache.has(ch)) return charInitialCache.get(ch);
  const col = getCollator();
  if (!col) return '';
  if (col.compare(ch, PINYIN_BOUNDARIES[0][1]) < 0) {
    charInitialCache.set(ch, '');
    return '';
  }
  let lo = 0;
  let hi = PINYIN_BOUNDARIES.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (col.compare(ch, PINYIN_BOUNDARIES[mid][1]) >= 0) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const letter = PINYIN_BOUNDARIES[ans][0];
  charInitialCache.set(ch, letter);
  return letter;
}

/**
 * Extract ASCII lowercase + Chinese pinyin initials via 23-boundary binary search.
 */
export function getPinyinInitials(str) {
  let out = '';
  for (const ch of String(str || '')) {
    const code = ch.charCodeAt(0);
    if ((code >= 48 && code <= 57) || (code >= 97 && code <= 122)) {
      out += ch;
    } else if (code >= 65 && code <= 90) {
      out += ch.toLowerCase();
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      out += getHanziInitial(ch);
    }
  }
  return out;
}

const SUBSITES = [
  { id: 'sub-main', title: '小松绿完整歌单站', subtitle: 'viridis.love · 全部曲库与在线播歌', url: 'https://viridis.love/', keywords: 'gedan songlist 主站 歌单' },
  { id: 'sub-buttons', title: '小松绿按钮墙', subtitle: 'viridis.love/buttons/ · 语音素材与音效按钮', url: 'https://viridis.love/buttons/', keywords: 'anniu buttons 语音' },
  { id: 'sub-memes', title: '小松绿烂梗库', subtitle: 'viridis.love/memes/ · 直播热梗与名场面', url: 'https://viridis.love/memes/', keywords: 'langeng memes 烂梗 梗库' },
  { id: 'sub-24xsl', title: '24 点小游戏', subtitle: 'viridis.love/24xsl/ · 休闲益智小游戏', url: 'https://viridis.love/24xsl/', keywords: '24dian game 游戏' },
  { id: 'sub-djxsl', title: 'DJ小松绿', subtitle: 'viridis.love/djxsl/ · 小松绿音游打歌站', url: 'https://viridis.love/djxsl/', keywords: 'dj djxsl 音游 打歌 rhythm game 小松绿' },
  { id: 'sub-calc', title: '投喂计算器', subtitle: 'viridis.love/calc/ · B站舰长与礼物换算', url: 'https://viridis.love/calc/', keywords: 'touwei calc 投喂 计算器' },
  { id: 'sub-specimen', title: '小松绿标本馆', subtitle: 'viridis.website · 绿绿档案与周边资料', url: 'https://viridis.website', keywords: 'biaoben specimen 标本馆' },
  { id: 'sub-live', title: '小松绿 B站直播间', subtitle: 'live.bilibili.com/1727071052', url: 'https://live.bilibili.com/1727071052', keywords: 'zhibo live bilibili 直播' },
];

async function copyResultText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback
  }
  return false;
}

function flattenBookmarks(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'folder' && Array.isArray(item.children)) {
      const folderName = item.title || item.name || '文件夹';
      for (const child of item.children) {
        const url = sanitizeHttpUrl(child?.url || '');
        if (!url) continue;
        const title = String(child.title || child.name || url).trim();
        out.push({ title, url, folder: folderName });
      }
    } else {
      const url = sanitizeHttpUrl(item.url || '');
      if (!url) continue;
      const title = String(item.title || item.name || url).trim();
      out.push({ title, url, folder: '' });
    }
  }
  return out;
}

// Memory-cached song index built lazily in <2ms on first open
let songIndexCache = null;
let songIndexSourceRef = null;

function ensureSongIndex(songs) {
  if (!Array.isArray(songs) || songs.length === 0) return [];
  if (songIndexCache && songIndexSourceRef === songs) return songIndexCache;

  songIndexSourceRef = songs;
  songIndexCache = songs.map((song) => {
    const name = String(song.display_song_name || song.song_name || '').trim();
    const rawName = String(song.song_name || '').trim();
    const artist = String(song.artist || '').trim();
    const artistSearch = String(song.artist_search || artist).trim();
    const tags = `${song.type || ''} ${song.language || ''}`.trim();
    return {
      song,
      name,
      nameLower: name.toLowerCase(),
      rawLower: rawName.toLowerCase(),
      namePinyin: getPinyinInitials(name),
      artist,
      artistLower: artistSearch.toLowerCase(),
      artistPinyin: getPinyinInitials(artistSearch),
      tagsLower: tags.toLowerCase(),
      playable: typeof audioHub.hasPlayableAudio === 'function' ? audioHub.hasPlayableAudio(song) : true,
    };
  });
  return songIndexCache;
}

function rankSongMatches(index, queryLower, queryCompact, limit = 12) {
  const buckets = [[], [], [], []]; // 0: exact prefix, 1: pinyin prefix, 2: title substring, 3: artist/tags

  for (const entry of index) {
    if (entry.nameLower.startsWith(queryLower) || entry.rawLower.startsWith(queryLower)) {
      buckets[0].push(entry);
    } else if (queryCompact && entry.namePinyin.startsWith(queryCompact)) {
      buckets[1].push(entry);
    } else if (entry.nameLower.includes(queryLower) || entry.rawLower.includes(queryLower)) {
      buckets[2].push(entry);
    } else if (
      entry.artistLower.includes(queryLower) ||
      (queryCompact && entry.artistPinyin.startsWith(queryCompact)) ||
      entry.tagsLower.includes(queryLower)
    ) {
      buckets[3].push(entry);
    }
  }

  const results = [];
  for (const bucket of buckets) {
    for (const item of bucket) {
      results.push(item);
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export function createCommandPalette(opts = {}) {
  const store = opts.store || defaultStore;
  let callbacks = { ...opts };
  let dialogEl = null;
  let inputEl = null;
  let listboxEl = null;
  let emptyEl = null;
  let hintEl = null;
  let results = [];
  let activeIndex = -1;
  let cleanupDialog = null;
  let catalogRequested = false;

  function buildDesktopCommands() {
    const isEdit = typeof callbacks.isEditMode === 'function' ? callbacks.isEditMode() : false;
    const cmds = [
      {
        id: 'cmd-edit',
        category: '桌面指令',
        icon: '⊞',
        title: isEdit ? '退出编辑桌面' : '编辑桌面布局',
        subtitle: '快捷键 E · 拖拽、缩放、叠放与管理组件',
        keywords: 'bianji edit layout 布局 拖拽',
        run: () => callbacks.onToggleEditMode?.(),
      },
      {
        id: 'cmd-drawer',
        category: '桌面指令',
        icon: '✦',
        title: '打开组件抽屉与外观设置',
        subtitle: '添加 5 大套系组件、调整玻璃与备份恢复',
        keywords: 'zujian drawer settings 外观 滑块 备份',
        run: () => callbacks.onOpenDrawer?.('catalog'),
      },
      {
        id: 'cmd-wallpaper',
        category: '桌面指令',
        icon: '🖼',
        title: '切换壁纸与画幅模式',
        subtitle: '3 张官方精选绿图 / 柔焦剧场 / 本地上传',
        keywords: 'bizhi wallpaper 画幅 上传',
        run: () => callbacks.onOpenWallpaperPicker?.(),
      },
      {
        id: 'cmd-zen',
        category: '桌面指令',
        icon: '🍃',
        title: '进入纯享赏图态 (Zen View)',
        subtitle: '快捷键 Z · 隐藏组件静静欣赏壁纸与光影',
        keywords: 'chunxiang zen 赏图 纯享',
        run: () => callbacks.onToggleZen?.(),
      },
      {
        id: 'cmd-reset-default-layout',
        category: '桌面指令',
        icon: '🌤',
        title: '恢复默认布局（晴空浮岛）',
        subtitle: '重置为 5 枚轻量浮岛默认布局（保留全部个人数据，支持 Ctrl+Z 撤销）',
        keywords: 'huifu moren buju reset default layout clear sky qingkong 晴空 浮岛 恢复 默认 布局',
        run: () => {
          if (typeof callbacks.onResetLayout === 'function') {
            callbacks.onResetLayout();
          } else if (typeof callbacks.onApplyPreset === 'function') {
            callbacks.onApplyPreset('clear-sky');
          } else {
            safeViewTransition(() => store.resetToDefaultLayout({ recordUndo: true }));
            showToast('已恢复默认布局「晴空浮岛」✨', {
              actionLabel: '撤销',
              onAction: () => store.undo(),
            });
            announceStatus('已恢复默认桌面布局 晴空浮岛');
          }
        },
      },
      {
        id: 'cmd-specimen-gallery',
        category: '小松绿生态',
        icon: '🖼️',
        title: '打开标本馆 · 二创画廊 (viridis.website)',
        subtitle: '浏览 B 站「小松绿的标本馆」精选同人画作与周边档案',
        keywords: 'biaoben specimen fanart gallery 标本馆 二创 画廊 同人',
        run: () => window.open('https://viridis.website', '_blank', 'noopener,noreferrer'),
      },
      {
        id: 'cmd-auto-arrange',
        category: '桌面指令',
        icon: '✨',
        title: '一键整理当前桌面组件布局',
        subtitle: '自动按阅读顺序紧凑排布并消除空隙（支持 Ctrl+Z 撤销）',
        keywords: 'zhengli tidy arrange layout 整理 排版 对齐',
        run: () => callbacks.onAutoArrange?.(),
      },
      {
        id: 'cmd-pomo',
        category: '效率与声音',
        icon: '🍅',
        title: '开始 / 暂停番茄专注计时',
        subtitle: '25 分钟零漂移倒计时',
        keywords: 'fanqie pomodoro 专注 计时',
        run: async () => {
          const mod = await import('#widgets/pomodoro');
          const st = mod.togglePomodoro();
          showToast(st.running ? '番茄专注已开始 🍅' : '番茄专注已暂停');
        },
      },
      {
        id: 'cmd-fortune',
        category: '小松绿彩蛋',
        icon: '🎋',
        title: '抽一支今日好运歌签并播放',
        subtitle: '从 456 首可播切片中随机抽取缘分一曲',
        keywords: 'haoyun fortune gequ 歌签 抽签 随机',
        run: async () => {
          const mod = await import('#widgets/companion');
          const fortune = await mod.drawFortuneSong(false);
          if (!fortune?.song) {
            showToast('曲库仍在加载，请稍后再试');
            return;
          }
          audioHub.playSong(fortune.song);
          const name = fortune.song.display_song_name || fortune.song.song_name;
          showToast(`${fortune.tier.rank} · 正在播放《${name}》🎶`);
        },
      },
      {
        id: 'cmd-radio-toggle',
        category: '效率与声音',
        icon: '💿',
        title: '播放 / 暂停黑胶电台',
        subtitle: '控制页面背景音乐播放',
        keywords: 'diantai radio play pause 播歌 暂停 音乐',
        run: () => audioHub.togglePlay(),
      },
      {
        id: 'cmd-mute-all',
        category: '效率与声音',
        icon: '🔇',
        title: '静音所有音频（电台 + 白噪音）',
        subtitle: '立即暂停电台并挂起白噪音 AudioContext',
        keywords: 'jingyin mute stop 静音 停止',
        run: async () => {
          if (typeof audioHub.stopAll === 'function') audioHub.stopAll();
          else audioHub.pause(200);
          try {
            const mod = await import('#widgets/ambient-mixer');
            mod.ambientMixer.mute(200);
          } catch {
            // Ignore
          }
          showToast('已静音所有页面音频');
        },
      },
      {
        id: 'cmd-skin-default',
        category: '节日皮肤',
        icon: '🌿',
        title: '切换皮肤：常态 · 绿意花房',
        subtitle: '森系玻璃花房液态光影',
        keywords: 'pifu skin default 常态 晨露 花房 皮肤',
        run: async () => {
          const mod = await import('#lighting/skin-bridge');
          mod.skinBridge.setSkin('default');
          showToast('已切换至「常态 · 绿意花房」皮肤 🌿');
        },
      },
      {
        id: 'cmd-skin-midautumn',
        category: '节日皮肤',
        icon: '🥮',
        title: '切换皮肤：中秋 · 月满桂香',
        subtitle: '月白琉璃高光与金桂清辉',
        keywords: 'pifu skin midautumn zhongqiu 中秋 桂月 月满 皮肤',
        run: async () => {
          const mod = await import('#lighting/skin-bridge');
          mod.skinBridge.setSkin('midautumn');
          showToast('已切换至「中秋 · 月满桂香」皮肤 🥮');
        },
      },
      {
        id: 'cmd-skin-christmas',
        category: '节日皮肤',
        icon: '🎄',
        title: '切换皮肤：圣诞 · 雪松暖冬',
        subtitle: '雪松暖霜花房玻璃与暖炉浅色保护',
        keywords: 'pifu skin christmas shengdan 圣诞 雪松 皮肤',
        run: async () => {
          const mod = await import('#lighting/skin-bridge');
          mod.skinBridge.setSkin('christmas');
          showToast('已切换至「圣诞 · 雪松暖冬」皮肤 🎄');
        },
      },
      {
        id: 'cmd-skin-auto',
        category: '节日皮肤',
        icon: '✨',
        title: '切换皮肤：跟随节气节日自动',
        subtitle: '中秋/圣诞窗口自动点亮，其余时段林间晨露',
        keywords: 'pifu skin auto 自动 皮肤',
        run: async () => {
          const mod = await import('#lighting/skin-bridge');
          mod.skinBridge.setSkin('auto');
          showToast('皮肤已恢复为自动跟随节日窗口 ✨');
        },
      },
    ];

    if (store.canUndo && store.canUndo()) {
      cmds.push({
        id: 'cmd-undo',
        category: '桌面指令',
        icon: '↩',
        title: '撤销上一步布局修改',
        subtitle: '快捷键 Ctrl+Z',
        keywords: 'chexiao undo 撤销',
        run: () => {
          store.undo();
          showToast('已撤销上一步布局修改');
        },
      });
    }

    return cmds;
  }

  function buildResults(rawQuery) {
    const q = String(rawQuery || '').trim();
    const items = [];

    // 1. Inline calculator mode: starts with '='
    if (q.startsWith('=')) {
      const expr = q.slice(1).trim();
      const val = expr ? evaluateExpression(expr) : null;
      if (val !== null) {
        const formatted = formatCalcResult(val);
        items.push({
          id: 'calc-result',
          category: '行内速算',
          icon: '🧮',
          title: `= ${formatted}`,
          subtitle: `${expr} · 回车复制计算结果`,
          badge: '复制',
          run: async () => {
            const ok = await copyResultText(formatted);
            showToast(ok ? `已复制结果：${formatted}` : `结果：${formatted}`);
          },
        });
      } else {
        items.push({
          id: 'calc-hint',
          category: '行内速算',
          icon: '🧮',
          title: expr ? '等待完整算式…' : '输入算式例如 = (12 + 34) * 5',
          subtitle: '支持 + - × ÷ ^ % 与括号（零 eval 本地安全计算）',
          run: () => {},
          keepOpen: true,
        });
      }
      return items;
    }

    const qLower = q.toLowerCase();
    const qCompact = qLower.replace(/\s+/g, '');

    // Empty query -> show top commands + quick subsites
    if (!q) {
      const cmds = buildDesktopCommands().slice(0, 8);
      for (const c of cmds) items.push(c);
      for (const sub of SUBSITES.slice(0, 4)) {
        items.push({
          id: sub.id,
          category: '小松绿子站',
          icon: '🌿',
          title: sub.title,
          subtitle: sub.subtitle,
          badge: '直达',
          run: () => window.open(sub.url, '_blank', 'noopener,noreferrer'),
        });
      }
      return items;
    }

    // 2. Bookmarks match
    const bookmarks = flattenBookmarks(store.getState()?.userData?.bookmarks);
    const bmMatches = [];
    for (const bm of bookmarks) {
      const titleLower = bm.title.toLowerCase();
      const py = getPinyinInitials(bm.title);
      if (
        titleLower.includes(qLower) ||
        (qCompact && py.startsWith(qCompact)) ||
        bm.url.toLowerCase().includes(qLower)
      ) {
        bmMatches.push(bm);
        if (bmMatches.length >= 6) break;
      }
    }
    for (let i = 0; i < bmMatches.length; i += 1) {
      const bm = bmMatches[i];
      items.push({
        id: `bm-${i}`,
        category: '我的书签',
        icon: '🔖',
        title: bm.title,
        subtitle: bm.folder ? `${bm.folder} · ${bm.url}` : bm.url,
        badge: '打开',
        run: () => window.open(bm.url, '_blank', 'noopener,noreferrer'),
      });
    }

    // 3. Songs match (457 songs, pinyin initials + exact prefix + artist)
    const catalog = audioHub.getCatalog ? audioHub.getCatalog() : [];
    if (catalog && catalog.length > 0) {
      const songIndex = ensureSongIndex(catalog);
      const matchedSongs = rankSongMatches(songIndex, qLower, qCompact, 12);
      for (const entry of matchedSongs) {
        const s = entry.song;
        const jumpUrl = sanitizeHttpUrl(
          `https://viridis.love/?play=${encodeURIComponent(entry.name)}`
        );
        const cutUrl = sanitizeHttpUrl(s.cut_link || '');
        items.push({
          id: `song-${s.song_id || entry.name}`,
          category: '曲库搜歌',
          icon: entry.playable ? '🎵' : '🎬',
          title: entry.name,
          subtitle: `${entry.artist || '小松绿翻唱'}${s.type ? ` · ${s.type}` : ''}`,
          badge: entry.playable ? '即播 / Shift+回车跳主站' : '打开歌切',
          run: (ev) => {
            if (ev?.shiftKey && jumpUrl) {
              window.open(jumpUrl, '_blank', 'noopener,noreferrer');
              return;
            }
            if (entry.playable) {
              audioHub.playSong(s);
              showToast(`正在播放《${entry.name}》🎶`);
            } else if (cutUrl) {
              window.open(cutUrl, '_blank', 'noopener,noreferrer');
            } else if (jumpUrl) {
              window.open(jumpUrl, '_blank', 'noopener,noreferrer');
            }
          },
        });
      }
    }

    // 4. Subsites match
    for (const sub of SUBSITES) {
      const hay = `${sub.title} ${sub.subtitle} ${sub.keywords} ${getPinyinInitials(sub.title)}`.toLowerCase();
      if (hay.includes(qLower) || (qCompact && hay.includes(qCompact))) {
        items.push({
          id: sub.id,
          category: '小松绿子站',
          icon: '🌿',
          title: sub.title,
          subtitle: sub.subtitle,
          badge: '子站',
          run: () => window.open(sub.url, '_blank', 'noopener,noreferrer'),
        });
      }
    }

    // 5. Desktop commands match
    for (const cmd of buildDesktopCommands()) {
      const hay = `${cmd.title} ${cmd.subtitle} ${cmd.keywords || ''} ${getPinyinInitials(cmd.title)}`.toLowerCase();
      if (hay.includes(qLower) || (qCompact && hay.includes(qCompact))) {
        items.push(cmd);
      }
    }

    return items.slice(0, 24);
  }

  function ensureDialogDom() {
    if (dialogEl && dialogEl.isConnected) return dialogEl;

    dialogEl = document.getElementById('commandPaletteDialog');
    if (!dialogEl) {
      dialogEl = document.createElement('dialog');
      dialogEl.id = 'commandPaletteDialog';
      document.body.append(dialogEl);
    }

    dialogEl.setAttribute('closedby', 'any');
    dialogEl.classList.add('workshop-dialog', 'command-palette-dialog');
    dialogEl.setAttribute('aria-labelledby', 'cmdPaletteHeading');
    dialogEl.replaceChildren();

    const shell = document.createElement('div');
    shell.className = 'cmd-palette-shell';

    const topBar = document.createElement('div');
    topBar.className = 'cmd-palette-header cmd-input-row';

    const heading = document.createElement('h1');
    heading.id = 'cmdPaletteHeading';
    heading.className = 'visually-hidden';
    heading.textContent = '全局命令面板与曲库搜索';

    const searchIcon = document.createElement('span');
    searchIcon.className = 'cmd-palette-icon';
    searchIcon.setAttribute('aria-hidden', 'true');
    searchIcon.textContent = '⌘';

    const inputLabel = document.createElement('label');
    inputLabel.htmlFor = 'cmdPaletteInput';
    inputLabel.className = 'visually-hidden';
    inputLabel.textContent = '搜索书签、歌曲（支持拼音首字母）、子站、指令或输入 = 速算';

    inputEl = document.createElement('input');
    inputEl.id = 'cmdPaletteInput';
    inputEl.type = 'text';
    inputEl.className = 'cmd-palette-input cmd-input';
    inputEl.placeholder = '搜歌曲（支持拼音首字母如 smgz）、书签、指令，或输入 = 速算…';
    inputEl.autocomplete = 'off';
    inputEl.spellcheck = false;
    inputEl.setAttribute('autofocus', '');
    inputEl.setAttribute('role', 'combobox');
    inputEl.setAttribute('aria-autocomplete', 'list');
    inputEl.setAttribute('aria-expanded', 'true');
    inputEl.setAttribute('aria-controls', 'cmdPaletteListbox');

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'dialog-close-btn';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭全局命令面板');
    closeBtn.addEventListener('click', () => close());

    topBar.append(heading, searchIcon, inputLabel, inputEl, closeBtn);

    listboxEl = document.createElement('ul');
    listboxEl.id = 'cmdPaletteListbox';
    listboxEl.className = 'cmd-palette-listbox cmd-results grid-widget-scroll';
    listboxEl.setAttribute('role', 'listbox');
    listboxEl.setAttribute('aria-label', '匹配结果');

    emptyEl = document.createElement('p');
    emptyEl.className = 'cmd-palette-empty';
    emptyEl.textContent = '未找到匹配项，试试输入歌曲拼音首字母（如 jmy）或 = 1+2';
    emptyEl.hidden = true;

    hintEl = document.createElement('footer');
    hintEl.className = 'cmd-palette-footer';
    hintEl.textContent = '↑↓ 选择 · Enter 执行 / 播歌 · Shift+Enter 跳主站 · 输入 = 速算 · Esc 关闭';

    shell.append(topBar, listboxEl, emptyEl, hintEl);
    dialogEl.append(shell);

    cleanupDialog = setupDialogEnhancements(dialogEl);

    inputEl.addEventListener('input', () => {
      renderResults(inputEl.value);
    });

    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (results.length > 0) {
          setActiveIndex((activeIndex + 1) % results.length);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (results.length > 0) {
          setActiveIndex((activeIndex - 1 + results.length) % results.length);
        }
      } else if (e.key === 'Home') {
        if (results.length > 0) {
          e.preventDefault();
          setActiveIndex(0);
        }
      } else if (e.key === 'End') {
        if (results.length > 0) {
          e.preventDefault();
          setActiveIndex(results.length - 1);
        }
      } else if (e.key === 'Enter') {
        if (isImeComposing(e)) return;
        e.preventDefault();
        executeAt(activeIndex >= 0 ? activeIndex : 0, e);
      } else if (e.key === 'Escape') {
        if (isImeComposing(e)) return;
        e.preventDefault();
        close();
      }
    });

    return dialogEl;
  }

  function setActiveIndex(nextIdx) {
    activeIndex = nextIdx;
    const optionEls = listboxEl.querySelectorAll('[role="option"]');
    let activeId = '';
    optionEls.forEach((el, idx) => {
      const selected = idx === activeIndex;
      el.setAttribute('aria-selected', selected ? 'true' : 'false');
      el.classList.toggle('is-active', selected);
      if (selected) {
        activeId = el.id;
        el.scrollIntoView({ block: 'nearest' });
      }
    });
    if (activeId) {
      inputEl.setAttribute('aria-activedescendant', activeId);
    } else {
      inputEl.removeAttribute('aria-activedescendant');
    }
  }

  function executeAt(idx, event) {
    const item = results[idx];
    if (!item) return;
    if (!item.keepOpen) {
      close();
    }
    try {
      item.run(event);
    } catch (err) {
      console.warn('[CommandPalette] command error:', err);
    }
  }

  function renderResults(query) {
    results = buildResults(query);
    activeIndex = results.length > 0 ? 0 : -1;

    const frag = document.createDocumentFragment();
    let lastCat = '';

    results.forEach((item, idx) => {
      if (item.category && item.category !== lastCat) {
        lastCat = item.category;
        const catLi = document.createElement('li');
        catLi.className = 'cmd-palette-group-label cmd-group-label';
        catLi.setAttribute('role', 'presentation');
        catLi.textContent = item.category;
        frag.append(catLi);
      }

      const li = document.createElement('li');
      li.id = `cmd-opt-${idx}`;
      li.className = `cmd-palette-option cmd-item${idx === activeIndex ? ' is-active' : ''}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', idx === activeIndex ? 'true' : 'false');

      const iconSpan = document.createElement('span');
      iconSpan.className = 'cmd-option-icon';
      iconSpan.setAttribute('aria-hidden', 'true');
      iconSpan.textContent = item.icon || '•';

      const body = document.createElement('div');
      body.className = 'cmd-option-body';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'cmd-option-title';
      titleSpan.textContent = item.title;

      const subSpan = document.createElement('span');
      subSpan.className = 'cmd-option-sub';
      subSpan.textContent = item.subtitle || '';

      body.append(titleSpan, subSpan);
      li.append(iconSpan, body);

      if (item.badge) {
        const badge = document.createElement('span');
        badge.className = 'cmd-option-badge';
        badge.textContent = item.badge;
        li.append(badge);
      }

      li.addEventListener('pointermove', () => {
        if (activeIndex !== idx) setActiveIndex(idx);
      });
      li.addEventListener('click', (ev) => {
        executeAt(idx, ev);
      });

      frag.append(li);
    });

    listboxEl.replaceChildren(frag);
    emptyEl.hidden = results.length > 0;
    inputEl.setAttribute('aria-expanded', results.length > 0 ? 'true' : 'false');
    if (activeIndex >= 0) {
      inputEl.setAttribute('aria-activedescendant', `cmd-opt-${activeIndex}`);
    } else {
      inputEl.removeAttribute('aria-activedescendant');
    }
  }

  function open(initialQuery = '') {
    const dlg = ensureDialogDom();
    if (!catalogRequested && audioHub && typeof audioHub.loadCatalog === 'function') {
      catalogRequested = true;
      audioHub
        .loadCatalog()
        .then(() => {
          if (dlg.open && inputEl) {
            renderResults(inputEl.value);
          }
        })
        .catch(() => {
          catalogRequested = false;
        });
    }

    inputEl.value = typeof initialQuery === 'string' ? initialQuery : '';
    renderResults(inputEl.value);

    if (!dlg.open) {
      dlg.showModal();
    }
    requestAnimationFrame(() => {
      inputEl?.focus();
      inputEl?.select();
    });
    announceStatus('已打开全局命令面板');
  }

  function close() {
    if (dialogEl && dialogEl.open) {
      closeDialogAnimated(dialogEl);
    }
  }

  function toggle(initialQuery = '') {
    if (dialogEl && dialogEl.open) close();
    else open(initialQuery);
  }

  function isOpen() {
    return Boolean(dialogEl && dialogEl.open);
  }

  function setCallbacks(nextCallbacks = {}) {
    callbacks = { ...callbacks, ...nextCallbacks };
  }

  function destroy() {
    close();
    if (cleanupDialog) {
      cleanupDialog();
      cleanupDialog = null;
    }
  }

  return { open, close, toggle, isOpen, setCallbacks, destroy };
}

export const commandPalette = createCommandPalette();

export function initCommandPalette(opts = {}) {
  commandPalette.setCallbacks(opts);
  return commandPalette;
}
