import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);
const appSource = await readFile(new URL('js/app.js', root), 'utf8');
const htmlSource = await readFile(new URL('index.html', root), 'utf8');
const apiSource = await readFile(new URL('functions/api/fav/[name].js', root), 'utf8');

function sourceBetween(source, startText, endText) {
  const start = source.indexOf(startText);
  const end = source.indexOf(endText, start);
  assert.notEqual(start, -1, `missing source marker: ${startText}`);
  assert.notEqual(end, -1, `missing source marker: ${endText}`);
  return source.slice(start, end);
}

test('favorite auto-sync UI and persistence wiring are present', () => {
  for (const id of [
    'headerFavAutoSyncControl',
    'headerFavAutoSyncToggle',
    'favAutoSyncToggle',
    'favAutoSyncStatus',
    'favAutoSyncRetry',
    'favAutoSyncSetupOverlay',
    'favAutoSyncSetupLoad',
    'favAutoSyncSetupCreate',
    'favAutoSyncConflictOverlay',
    'favAutoSyncUseRemote',
    'favAutoSyncKeepLocal',
  ]) {
    assert.match(htmlSource, new RegExp(`id=["']${id}["']`));
    assert.match(appSource, new RegExp(`['"]${id}['"]`));
  }
  const appVerMatch = /js\/app\.js\?v=(\d+)/.exec(htmlSource);
  assert.ok(appVerMatch && Number(appVerMatch[1]) >= 114, 'index.html js/app.js version must be >= 114');
  assert.doesNotMatch(appSource, /['"]虚拟歌手['"]\s*:\s*['"]中V['"]/u);
  assert.match(appSource, /canonicalTypeForCachedSong/);
  assert.match(appSource, /const FAV_AUTO_SYNC_KEY = 'favorites:autoSyncEnabled'/);
  assert.match(appSource, /const FAV_LAST_ACK_KEY = 'favorites:autoSyncLastAck'/);
  assert.match(appSource, /const FAV_REQUEST_TIMEOUT_MS = 15000/);
  assert.match(appSource, /storageSet\(\{ \[FAV_AUTO_SYNC_KEY\]: true \}, \{ throwOnError: true \}\)/);
  assert.match(appSource, /storageSet\(\{ \[FAV_AUTO_SYNC_KEY\]: false \}, \{ throwOnError: true \}\)/);
  assert.match(appSource, /expectedEtag: conflict\.remoteExists \? conflict\.remoteEtag : null/);
  assert.match(appSource, /\[dom\.headerFavAutoSyncToggle, dom\.favAutoSyncToggle\]\.forEach/);
});

test('header and favorites auto-sync switches render the same state', () => {
  const updater = sourceBetween(appSource, 'function updateFavoriteAutoSyncUi', 'function focusFavoriteAutoSyncTrigger');
  const headerToggle = {
    checked: false,
    setAttribute(name, value) { this[name] = value; },
  };
  const favoriteToggle = { checked: false };
  const context = {
    dom: {
      headerFavAutoSyncToggle: headerToggle,
      favAutoSyncToggle: favoriteToggle,
      headerFavAutoSyncControl: { dataset: {}, title: '' },
      favAutoSyncStatus: { textContent: '', dataset: {}, title: '' },
      favAutoSyncRetry: { hidden: true },
    },
    state: {
      favAutoSyncEnabled: true,
      favAutoSyncPhase: 'ready',
      favAutoSyncError: '',
    },
  };
  vm.runInNewContext(`${updater}\nthis.update = updateFavoriteAutoSyncUi;`, context);
  context.update();
  assert.equal(headerToggle.checked, true);
  assert.equal(favoriteToggle.checked, true);
  assert.equal(context.dom.headerFavAutoSyncControl.dataset.state, 'ready');
  assert.match(context.dom.headerFavAutoSyncControl.title, /已同步/);

  context.state.favAutoSyncEnabled = false;
  context.update();
  assert.equal(headerToggle.checked, false);
  assert.equal(favoriteToggle.checked, false);
  assert.equal(context.dom.favAutoSyncStatus.textContent, '已关闭');
});

test('favorite map comparison is stable across object insertion order', () => {
  const normalize = sourceBetween(appSource, 'function normalizeFavoriteMap', 'function hydrateFavoriteList');
  const signature = sourceBetween(appSource, 'function favoriteMapSignature', 'function favoriteMapCount');
  const context = {};
  vm.runInNewContext(`${normalize}\n${signature}\nthis.signature = favoriteMapSignature;`, context);
  const first = {
    'name:B': { song_name: 'B', artist: '二' },
    'name:A': { song_name: 'A', artist: '一' },
  };
  const second = {
    'name:A': { artist: '一', song_name: 'A' },
    'name:B': { artist: '二', song_name: 'B' },
  };
  assert.equal(context.signature(first), context.signature(second));
  second['name:B'].artist = '三';
  assert.notEqual(context.signature(first), context.signature(second));
});

test('all local favorite mutation paths persist through the auto-sync aware saver', () => {
  assert.match(sourceBetween(appSource, 'async function toggleFavoriteBySong', 'function getFavoriteArtistLine'), /await saveFavorites\(\)/);
  assert.match(sourceBetween(appSource, 'async function clearFavorites', 'function validateFavoriteArchiveName'), /await saveFavorites\(\)/);
  assert.match(sourceBetween(appSource, 'async function importFavoritesFromTxt', '// 语言 全选'), /await saveFavorites\(\)/);
  assert.match(appSource, /delete state\.favoritesMap\[key\];\s*await saveFavorites\(\)/);
  const saver = sourceBetween(appSource, 'async function saveFavorites', 'async function toggleFavoriteBySong');
  assert.match(saver, /favAutoSyncRevision \+= 1/);
  assert.match(saver, /void runFavoriteAutoSyncLoop\(\)/);
});

test('favorite archive ETags normalize weak edge headers to strong R2 tokens', () => {
  const helper = sourceBetween(appSource, 'function normalizeFavoriteArchiveEtag', 'async function favoriteArchiveFetch');
  const context = {};
  vm.runInNewContext(`${helper}\nthis.normalize = normalizeFavoriteArchiveEtag;`, context);
  assert.equal(context.normalize('W/"abc123"'), '"abc123"');
  assert.equal(context.normalize('"abc123"'), '"abc123"');
  assert.equal(context.normalize('abc123'), '"abc123"');
  assert.equal(context.normalize(''), '');
});

test('favorite archive timeout covers response body and external cancellation', async () => {
  const helper = sourceBetween(appSource, 'async function favoriteArchiveFetch', 'async function fetchFavoriteArchive');
  const makeContext = timeout => ({
    AbortController,
    Error,
    setTimeout,
    clearTimeout,
    fetch: async (url, options) => ({
      text: () => new Promise((resolve, reject) => {
        const rejectAbort = () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        if (options.signal.aborted) rejectAbort();
        else options.signal.addEventListener('abort', rejectAbort, { once: true });
      }),
    }),
    timeout,
  });

  let context = makeContext(10);
  vm.runInNewContext(`const FAV_REQUEST_TIMEOUT_MS = timeout;\n${helper}\nthis.callFetch = favoriteArchiveFetch;`, context);
  await assert.rejects(context.callFetch('/slow'), error => error.name === 'TimeoutError');

  context = makeContext(1000);
  vm.runInNewContext(`const FAV_REQUEST_TIMEOUT_MS = timeout;\n${helper}\nthis.callFetch = favoriteArchiveFetch;`, context);
  const controller = new AbortController();
  const request = context.callFetch('/cancel', { signal: controller.signal });
  controller.abort();
  await assert.rejects(request, error => error.name === 'AbortError');
});

test('favorite archive API validates and round-trips R2 data', async () => {
  const api = await import(`data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`);
  class Bucket {
    constructor() { this.rows = new Map(); this.revision = 0; }
    async get(key) {
      const row = this.rows.get(key);
      return row === undefined ? null : { body: row.body, etag: row.etag, httpEtag: `"${row.etag}"` };
    }
    async head(key) {
      const row = this.rows.get(key);
      return row === undefined ? null : { etag: row.etag, httpEtag: `"${row.etag}"` };
    }
    async put(key, body, options = {}) {
      const current = this.rows.get(key);
      const condition = options.onlyIf || {};
      if (condition.etagMatches && (!current || condition.etagMatches !== current.etag)) return null;
      if (condition.etagDoesNotMatch === '*' && current) return null;
      const etag = `v${++this.revision}`;
      this.rows.set(key, { body, etag });
      return { etag, httpEtag: `"${etag}"` };
    }
  }
  const bucket = new Bucket();
  const env = { xsl_buttons: bucket };
  const context = (name, init = {}) => ({
    params: { name },
    env,
    request: new Request(`https://test.invalid/api/fav/${encodeURIComponent(name)}`, init),
  });

  let response = await api.onRequestGet(context('missing'));
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('cache-control'), 'no-store');

  response = await api.onRequestGet(context('../bad'));
  assert.equal(response.status, 400);

  // Pages 的路由参数是 URL pathname 片段；字面名称 "%41" 到函数时仍是 "%2541"。
  response = await api.onRequestPut(context('%2541', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: {}, expectedEtag: null }),
  }));
  assert.equal(response.status, 200);
  assert.equal(bucket.rows.has('fav/%41'), true);
  assert.equal(bucket.rows.has('fav/A'), false);

  response = await api.onRequestPut(context('测试存档', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: {}, expectedEtag: null }),
  }));
  assert.equal(response.status, 200);
  const created = await response.json();
  assert.equal(created.exists, false);
  assert.equal(created.etag, '"v2"');
  assert.equal(response.headers.get('etag'), '"v2"');

  response = await api.onRequestGet(context('测试存档'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('etag'), '"v2"');
  assert.deepEqual((await response.json()).songs, {});

  response = await api.onRequestPut(context('测试存档', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      songs: { 'name:偏食': { song_name: '偏食' } },
      expectedEtag: 'W/"v2"',
    }),
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).etag, '"v3"');

  response = await api.onRequestPut(context('测试存档', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: {}, expectedEtag: '"v2"' }),
  }));
  assert.equal(response.status, 409);

  response = await api.onRequestPut(context('测试存档', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: {}, expectedEtag: '' }),
  }));
  assert.equal(response.status, 409);

  response = await api.onRequestPut(context('bad-etag', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: {}, expectedEtag: 'W/""' }),
  }));
  assert.equal(response.status, 400);

  response = await api.onRequestPut(context('bad-data', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: [] }),
  }));
  assert.equal(response.status, 400);

  const encodedChineseName = encodeURIComponent('自动同步中文名');
  response = await api.onRequestPut(context(encodedChineseName, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: {}, expectedEtag: null }),
  }));
  assert.equal(response.status, 200);
  assert.equal(bucket.rows.has('fav/自动同步中文名'), true);

  response = await api.onRequestPut(context('空标签重建', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ songs: {}, expectedEtag: '' }),
  }));
  assert.equal(response.status, 200);

  response = await api.onRequestGet(context('%2F'));
  assert.equal(response.status, 400);
});

test('getFavoriteKey distinguishes multi-version songs while keeping legacy display_song_name compatibility', async () => {
  const sharedSource = await readFile(new URL('js/shared.js', root), 'utf8');
  const catalogJson = JSON.parse(await readFile(new URL('data/xiaosonglu/song_catalog.json', root), 'utf8'));
  const resolverBlock = sourceBetween(appSource, 'let _catalogIndexRefAll = null;', 'function syncFavoriteViews');
  const context = {
    state: {
      allSongs: catalogJson.songs,
      derivativeSongs: [],
      favoritesMap: {},
    },
  };
  vm.createContext(context);
  vm.runInContext(
    `${sharedSource}\n${resolverBlock}\nthis.api = { getFavoriteKey, getLegacyFavoriteKey, resolveSongForFavoriteEntry, getActiveFavoriteMapKey, isSongFavorited };`,
    context
  );
  const { getFavoriteKey, getLegacyFavoriteKey, resolveSongForFavoriteEntry, isSongFavorited } = context.api;

  // 全曲库 457 首必须生成 457 个唯一收藏键（彻底消除 3 组 7 首多版本撞键）
  const keys = catalogJson.songs.map(song => getFavoriteKey(song));
  assert.equal(new Set(keys).size, catalogJson.songs.length, 'all 457 songs must have distinct favorite keys');

  const daoguOrig = catalogJson.songs.find(s => s.song_id === 396);
  const daoguV1 = catalogJson.songs.find(s => s.song_id === 240);
  const daoguV2 = catalogJson.songs.find(s => s.song_id === 241);
  assert.notEqual(getFavoriteKey(daoguOrig), getFavoriteKey(daoguV1));
  assert.notEqual(getFavoriteKey(daoguV1), getFavoriteKey(daoguV2));

  // 仅收藏原版「双笙 - 我的一个道姑朋友」，不会误亮 第一遍 / 第二遍
  context.state.favoritesMap[getFavoriteKey(daoguOrig)] = {
    key: getFavoriteKey(daoguOrig),
    song_id: daoguOrig.song_id,
    row_key: daoguOrig.row_key,
    song_name: daoguOrig.song_name,
    display_song_name: daoguOrig.display_song_name,
  };
  assert.equal(isSongFavorited(daoguOrig), true);
  assert.equal(isSongFavorited(daoguV1), false);
  assert.equal(isSongFavorited(daoguV2), false);

  // 向下兼容旧存档 `name:<display_song_name>`（如 `name:单相思` -> カタオモイ）
  const kataomoi = catalogJson.songs.find(s => s.row_key === 'カタオモイ');
  assert.equal(getLegacyFavoriteKey(kataomoi), 'name:单相思');
  context.state.favoritesMap['name:单相思'] = { key: 'name:单相思', song_name: '单相思', display_song_name: '单相思' };
  assert.equal(isSongFavorited(kataomoi), true);
  assert.equal(resolveSongForFavoriteEntry('name:单相思', context.state.favoritesMap['name:单相思']).song_id, kataomoi.song_id);

  // 旧存档中以 display_song_name 存的具体版本快照，应精准还原到对应版本而非全部版本
  const legacyV1Snap = {
    key: 'name:我的一个道姑朋友',
    song_id: daoguV1.song_id,
    row_key: daoguV1.row_key,
    song_name: daoguV1.song_name,
    display_song_name: daoguV1.display_song_name,
  };
  assert.equal(resolveSongForFavoriteEntry('name:我的一个道姑朋友', legacyV1Snap).song_id, daoguV1.song_id);

  // 新旧键并存（name:单相思 + name:カタオモイ）场景：toggleFavoriteBySong 一次取消双键清空，writeFavoriteForSong 清理旧键，renderFavorites 去重
  const toggleSource = sourceBetween(appSource, 'async function toggleFavoriteBySong', 'function getFavoriteArtistLine');
  const snapSource = sourceBetween(appSource, 'function favoriteSnapshotFromSong', 'function normalizeFavoriteMap');
  const toggleCtx = {
    state: {
      allSongs: catalogJson.songs,
      derivativeSongs: [],
      favoritesMap: {
        'name:单相思': { key: 'name:单相思', song_name: '单相思', display_song_name: '单相思' },
        'name:カタオモイ': { key: 'name:カタオモイ', row_key: 'カタオモイ', song_name: 'カタオモイ', display_song_name: '单相思' },
      },
    },
    saveFavorites: async () => {},
    syncFavoriteViews: () => {},
  };
  vm.createContext(toggleCtx);
  vm.runInContext(
    `${sharedSource}\n${resolverBlock}\n${snapSource}\n${toggleSource}\nthis.api = { toggleFavoriteBySong, writeFavoriteForSong, getActiveFavoriteMapKeys, isSongFavorited };`,
    toggleCtx
  );
  assert.deepEqual(Array.from(toggleCtx.api.getActiveFavoriteMapKeys(kataomoi)).sort(), ['name:カタオモイ', 'name:单相思']);
  await toggleCtx.api.toggleFavoriteBySong(kataomoi);
  assert.equal(toggleCtx.api.isSongFavorited(kataomoi), false, '新旧键并存时点一次取消必须清掉两处键位');
  assert.equal(Object.keys(toggleCtx.state.favoritesMap).length, 0);

  // 仅有旧键 name:单相思 时，通过 writeFavoriteForSong（如 TXT 导入）写入新键必须同步清掉旧键
  toggleCtx.state.favoritesMap['name:单相思'] = { key: 'name:单相思', song_name: '单相思', display_song_name: '单相思' };
  toggleCtx.api.writeFavoriteForSong(kataomoi);
  assert.deepEqual(Object.keys(toggleCtx.state.favoritesMap), ['name:カタオモイ']);

  // renderFavorites 对新旧键并存按 canonical key 去重
  const renderFavSource = sourceBetween(appSource, 'function renderFavorites', 'async function clearFavorites');
  assert.match(renderFavSource, /seenCanonical\.has\(canonical\)/);
});

test('canonicalTypeForCachedSong uses O(N) lazy Map and only normalizes cached data, not fresh JSON', () => {
  const block = sourceBetween(appSource, 'function normalizeSongIdentity', '// 拼音检索：');
  const sharedContext = {
    window: {
      XSL_DATA: {
        song_catalog: {
          songs: [
            { song_name: '测试曲', type: '日V' },
          ],
        },
      },
    },
    normalizeTypeTags: value => String(value || '').trim(),
  };
  vm.createContext(sharedContext);
  vm.runInContext(`${block}\nthis.canonicalType = canonicalTypeForCachedSong;`, sharedContext);
  assert.equal(sharedContext.canonicalType({ song_name: '测试曲', type: '虚拟歌手' }), '日V');
  assert.equal(sharedContext.canonicalType({ song_name: '新歌', type: '古风' }), '古风');

  const loadSongSource = sourceBetween(appSource, 'async function loadSongData', 'function updateSongMetaText');
  assert.match(loadSongSource, /fromCache \? canonicalTypeForCachedSong\(song\) : normalizeTypeTags\(song\.type \|\| ''\)/);
  assert.match(loadSongSource, /keepSungSongs\(cached\.songs, \{ fromCache: true \}\)/);
  assert.match(loadSongSource, /keepSungSongs\(songs \|\| \[\], \{ fromCache: false \}\)/);
});

test('favorite views stay synced across all mutation exits and conflict resolution re-checks generation after await', () => {
  assert.match(sourceBetween(appSource, 'async function toggleFavoriteBySong', 'function getFavoriteArtistLine'), /syncFavoriteViews/);
  assert.match(sourceBetween(appSource, 'async function clearFavorites', 'function validateFavoriteArchiveName'), /syncFavoriteViews\(\)/);
  assert.match(sourceBetween(appSource, 'async function importFavoritesFromTxt', '// 语言 全选'), /syncFavoriteViews\(\)/);
  assert.match(appSource, /delete state\.favoritesMap\[key\];\s*await saveFavorites\(\);\s*syncFavoriteViews\(\);/);

  const conflictSource = sourceBetween(appSource, 'async function resolveFavoriteAutoSyncConflict', 'async function retryFavoriteAutoSync');
  const genChecks = conflictSource.match(/!state\.favAutoSyncEnabled \|\| conflict\.generation !== state\.favAutoSyncGeneration/g) || [];
  assert.ok(genChecks.length >= 5, `expected >= 5 generation guards in resolveFavoriteAutoSyncConflict, got ${genChecks.length}`);
});
