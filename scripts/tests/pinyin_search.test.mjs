// 拼音检索回归测试：守住「冷启动时把空拼音写进缓存」这个曾经的严重 bug。
//
// 背景：pinyin-pro 是懒加载的（首页省 315KB），而搜索输入事件是「启动加载 + 立刻筛选」。
// 早期实现里 getSongPinyin() 会把结果无条件写缓存 —— 库还没到时会写入 {full:'',initials:''}，
// 于是 168 首歌的拼音索引被永久固定成空串，此后即使库加载完成，拼音检索也永远搜不出东西。
// 这个 bug 静默、无报错，只有真的在浏览器里冷启动搜一次才会发现。
//
// 这里同时守住配套的两点：
//   1. 库不可用时不得写缓存，也不得以空结果为准（要等库就绪后重算）
//   2. 匹配前要去掉非字母数字（日文假名会原样留在拼音串里，把后面的匹配全截断）
//
// 运行：node --test scripts/tests/pinyin_search.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);
const appSource = await readFile(new URL('js/app.js', root), 'utf8');

function sourceBetween(source, startText, endText) {
  const start = source.indexOf(startText);
  assert.notEqual(start, -1, `找不到起点: ${startText}`);
  const end = source.indexOf(endText, start + startText.length);
  assert.notEqual(end, -1, `找不到终点: ${endText}`);
  return source.slice(start, end);
}

// 把拼音相关的四个函数装进一个干净的上下文里跑
function buildContext(source, { withLibrary }) {
  const segment = sourceBetween(source, 'const pinyinCache = new Map();', 'function applySongFilters()');
  const normalizeSource = sourceBetween(source, 'function normalizePinyinForMatch', 'function applySongFilters');
  const context = {
    window: withLibrary
      ? {
        pinyinPro: {
          pinyin: (text) => {
            // 只把汉字转成拼音，其余字符原样保留（与 pinyin-pro 的 nonZh:'consecutive' 行为一致）
            const map = { 少: 'shao', 女: 'nv', 勾: 'gou', 指: 'zhi', 起: 'qi', 誓: 'shi', 蝴: 'hu', 蝶: 'die' };
            return [...String(text)].map(ch => map[ch] || ch);
          },
        },
      }
      : {},
    document: { createElement: () => ({}), head: { appendChild: () => {} } },
  };
  vm.createContext(context);
  vm.runInContext(`${segment}\n${normalizeSource}\nthis.api = { getSongPinyin, pinyinCache, normalizePinyinForMatch, canUsePinyinFallback, loadPinyinPro };`, context);
  return context.api;
}

const SONG = { row_key: '少女レイ', display_song_name: '少女レイ', artist: 'みきとP' };

test('库不可用时不得写入缓存，也不得返回空结果当真', () => {
  const api = buildContext(appSource, { withLibrary: false });
  const result = api.getSongPinyin(SONG);
  // 注意：对象来自 vm 里的另一个 realm，deepEqual 会比较原型而失败，这里逐字段比
  assert.equal(result.full, '', '库不可用时 full 暂时为空');
  assert.equal(result.initials, '', '库不可用时 initials 暂时为空');
  assert.equal(api.pinyinCache.size, 0, '库不可用时绝不能写缓存（否则拼音索引会被永久固定成空串）');
});

test('库就绪后同一首歌能算出拼音并被缓存', () => {
  const api = buildContext(appSource, { withLibrary: true });
  const result = api.getSongPinyin(SONG);
  assert.ok(result.full.includes('shaonv'), `应包含 shaonv，实际: ${result.full}`);
  assert.ok(result.initials.includes('sn'), `首字母应包含 sn，实际: ${result.initials}`);
  assert.equal(api.pinyinCache.size, 1, '库就绪后应正常缓存');
});

test('日文假名不会截断后续匹配（去噪后才能命中）', () => {
  const api = buildContext(appSource, { withLibrary: true });
  const pi = api.getSongPinyin(SONG);
  // 假名原样留在 full 里，这正是需要去噪的原因
  assert.ok(/[^\x00-\x7F]/.test(pi.full), '前提：full 里确实混入了非 ASCII 字符');
  const normalized = api.normalizePinyinForMatch(pi.full);
  assert.ok(/^[a-z0-9]*$/.test(normalized), `去噪后应只剩字母数字，实际: ${normalized}`);
  assert.ok(normalized.includes('shaonv'), '去噪后仍能匹配到汉字部分');
});

test('主站实现带上了这两个修复（workshop 已迁移至零依赖 Intl.Collator 拼音索引）', () => {
  assert.match(appSource, /if \(!window\.pinyinPro\) return \{ full: '', initials: '' \};/, 'js/app.js 缺少「库不可用不落缓存」的保护');
  assert.match(appSource, /function normalizePinyinForMatch/, 'js/app.js 缺少匹配去噪函数');
  assert.match(appSource, /applySongFilters\(\);/, 'js/app.js 的 loadPinyinPro 应在库就绪后补一次重算');
});

test('中英/数字混输绝不剥离汉字走拼音回退，避免「a完全不存在的歌名」误命中全库', () => {
  const api = buildContext(appSource, { withLibrary: true });
  assert.equal(api.canUsePinyinFallback('a完全不存在的歌名'), false);
  assert.equal(api.canUsePinyinFallback('1完全不存在的歌名'), false);
  assert.equal(api.canUsePinyinFallback('Soda纯白'), false);
  assert.equal(api.canUsePinyinFallback('少女レイ'), false);
  assert.equal(api.canUsePinyinFallback('shaonv'), true);
  assert.equal(api.canUsePinyinFallback('smgz'), true);
  assert.equal(api.canUsePinyinFallback("xi'an"), true);
  assert.equal(api.canUsePinyinFallback('!!!'), false);
});

test('拼音索引按 song / artist / mixed 严格隔离，且英文首字母不因前导空格丢失', () => {
  const segment = sourceBetween(appSource, 'const pinyinCache = new Map();', 'function applySongFilters()');
  const context = {
    window: {
      pinyinPro: {
        pinyin: (text) => {
          const map = { 白: 'bai', 鸟: 'niao', 过: 'guo', 河: 'he', 滩: 'tan', 世: 'shi', 末: 'mo', 歌: 'ge', 者: 'zhe', 纯: 'chun', 白2: 'bai' };
          // 模拟 pinyin-pro nonZh:'consecutive'：连续非汉字合并为单项（可能带前导空格）
          const out = [];
          let buf = '';
          for (const ch of String(text)) {
            if (map[ch]) {
              if (buf) { out.push(buf); buf = ''; }
              out.push(map[ch]);
            } else {
              buf += ch;
            }
          }
          if (buf) out.push(buf);
          return out;
        },
      },
    },
    document: { createElement: () => ({}), head: { appendChild: () => {} } },
  };
  vm.createContext(context);
  vm.runInContext(`${segment}\nthis.api = { getSongPinyin, normalizePinyinForMatch };`, context);

  const track = { row_key: '白鸟过河滩', display_song_name: '白鸟过河滩', artist: 'ilem' };
  const songOnly = context.api.getSongPinyin(track, 'song');
  const artistOnly = context.api.getSongPinyin(track, 'artist');
  const mixed = context.api.getSongPinyin(track, 'mixed');

  assert.equal(songOnly.full.includes('bainiaoguohetan'), true);
  assert.equal(songOnly.full.includes('ilem'), false, '歌名模式不得混入歌手拼音');
  assert.equal(artistOnly.full.includes('ilem'), true);
  assert.equal(artistOnly.full.includes('bainiao'), false, '歌手模式不得混入歌名拼音');
  assert.equal(mixed.initials.includes('bnghti'), true, '英文歌手首字母 i 不得丢失');
});

test('loadPinyinPro 加载失败后清空 Promise 允许断网恢复重试，且脚本路径带版本号', async () => {
  const segment = sourceBetween(appSource, 'const pinyinCache = new Map();', 'function applySongFilters()');
  const scripts = [];
  const context = {
    window: {},
    dom: { searchInput: { value: '' } },
    applySongFilters: () => {},
    document: {
      createElement: () => {
        const el = { src: '', removed: false, remove() { this.removed = true; } };
        scripts.push(el);
        return el;
      },
      head: { appendChild: () => {} },
    },
  };
  vm.createContext(context);
  vm.runInContext(`${segment}\nthis.load = loadPinyinPro;`, context);

  const first = context.load();
  assert.equal(scripts.length, 1);
  assert.match(scripts[0].src, /js\/pinyin-pro\.js\?v=\d+/, 'pinyin-pro 路径必须带 ?v= 版本号');
  scripts[0].onerror();
  await first;
  assert.equal(scripts[0].removed, true);

  // 失败后再次调用必须重新发起加载，而不是永远复用失败的 Promise
  const second = context.load();
  assert.equal(scripts.length, 2, 'onerror 后应清空 pinyinLoadPromise 允许重试');
  scripts[1].onload();
  await second;
});
