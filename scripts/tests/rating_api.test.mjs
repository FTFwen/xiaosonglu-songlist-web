// 歌曲评分后端自检：用内存 R2 覆盖读-改-写、撤销、条件写入重试、并发计数与失败留痕。
// 运行：node --test scripts/tests/rating_api.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

import { applyRating, bucketOf, hashSongKey, normalizeSongKey, readRatings } from '../../functions/_rating.js';
import { createTestBucket, rateWithClientRetry } from './_test-r2.mjs';
import { onRequestGet, onRequestOptions, onRequestPut } from '../../functions/api/rating/song.js';

test('同出口的不同浏览器不共享个人评分，旧票仍计入均分', async () => {
  const bucket = createTestBucket();
  const key = 'x';
  const ip = '203.0.113.7';
  const first = 'a'.repeat(64);
  const second = 'b'.repeat(64);
  const request = (token, method = 'GET', address = ip) => ({
    env: { xsl_buttons: bucket },
    request: new Request(`https://example.test/api/rating/song?key=${key}`, {
      method,
      headers: { 'CF-Connecting-IP': address, 'x-rating-visitor': token },
      ...(method === 'PUT' ? { body: JSON.stringify({ score: 6 }) } : {}),
    }),
  });
  await applyRating(makeContext(bucket, ip), key, clientIdOf(ip), 10);
  const written = await onRequestPut(request(first, 'PUT'));
  assert.equal(written.status, 200);
  for (const [token, address, own, identified] of [
    [first, '198.51.100.9', 6, true],
    [second, ip, 0, true],
    ['', ip, 0, false],
    ['invalid', ip, 0, false],
  ]) {
    const payload = await (await onRequestGet(request(token, 'GET', address))).json();
    assert.equal(payload.identified, identified);
    assert.equal(payload.items[key].own, own);
    assert.equal(payload.items[key].average.count, 2);
    assert.equal(payload.items[key].average.average, 8);
  }
  assert.equal((await onRequestPut(request('', 'PUT'))).status, 400);
});

const SALT = 'test-salt';
const AGG_PREFIX = 'rating/v1/agg-';
const USER_PREFIX = 'rating/v1/user-';

function makeContext(bucket, ip = '203.0.113.7') {
  return {
    env: { xsl_buttons: bucket, RATING_IP_SALT: SALT },
    request: new Request('https://example.test/api/rating/song?key=x', {
      headers: { 'CF-Connecting-IP': ip },
    }),
  };
}

function clientIdOf(ip) {
  return `ip:${hashSongKey(`${SALT}\u0000${ip}`)}`;
}

function aggKeyOf(songKey) {
  return `${AGG_PREFIX}${bucketOf(songKey)}.json`;
}

function detailKeyOf(songKey) {
  return `${USER_PREFIX}${bucketOf(songKey)}.json`;
}

test('首次评分写入总分为评分、人数为 1', async () => {
  const bucket = createTestBucket();
  const context = makeContext(bucket);
  const result = await applyRating(context, '勾指起誓', clientIdOf('203.0.113.7'), 8);

  assert.equal(result.ok, true);
  assert.equal(result.previous, 0);
  assert.equal(result.aggregate.count, 1);
  assert.equal(result.aggregate.total, 8);
  assert.equal(result.aggregate.average, 8);
  assert.deepEqual(result.aggregate.distribution, { 8: 1 });
});

test('奇数的半星分也能记录（1-10 都是合法分）', async () => {
  const bucket = createTestBucket();
  const context = makeContext(bucket);
  const songKey = '半星测试';
  const client = clientIdOf('203.0.113.7');

  const half = await applyRating(context, songKey, client, 3);
  assert.equal(half.ok, true);
  assert.equal(half.aggregate.count, 1);
  assert.equal(half.aggregate.average, 3);
  assert.deepEqual(half.aggregate.distribution, { 3: 1 });

  const odd = await applyRating(context, songKey, client, 1);
  assert.equal(odd.ok, true);
  assert.equal(odd.aggregate.count, 1);
  assert.equal(odd.aggregate.average, 1);
  assert.deepEqual(odd.aggregate.distribution, { 1: 1 });
});

test('同一访客改分只更新总分与分布，人数不变', async () => {
  const bucket = createTestBucket();
  const context = makeContext(bucket);
  const client = clientIdOf('203.0.113.7');

  await applyRating(context, '夜航星', client, 4);
  const second = await applyRating(context, '夜航星', client, 10);

  assert.equal(second.ok, true);
  assert.equal(second.previous, 4);
  assert.equal(second.aggregate.count, 1);
  assert.equal(second.aggregate.total, 10);
  assert.deepEqual(second.aggregate.distribution, { 10: 1 });
});

test('重复提交同一分数不改变计数', async () => {
  const bucket = createTestBucket();
  const context = makeContext(bucket);
  const client = clientIdOf('203.0.113.7');

  await applyRating(context, '海阔天空', client, 6);
  const again = await applyRating(context, '海阔天空', client, 6);

  assert.equal(again.ok, true);
  assert.equal(again.aggregate.count, 1);
  assert.equal(again.aggregate.total, 6);
});

test('撤销评分后不计入平均分，其他访客不受影响', async () => {
  const bucket = createTestBucket();
  const songKey = '起风了';
  const ctxOne = makeContext(bucket, '203.0.113.7');
  const ctxTwo = makeContext(bucket, '198.51.100.9');

  await applyRating(ctxOne, songKey, clientIdOf('203.0.113.7'), 6);
  await applyRating(ctxTwo, songKey, clientIdOf('198.51.100.9'), 10);
  const removed = await applyRating(ctxOne, songKey, clientIdOf('203.0.113.7'), 0);

  assert.equal(removed.ok, true);
  assert.equal(removed.aggregate.count, 1);
  assert.equal(removed.aggregate.total, 10);
  assert.equal(removed.aggregate.average, 10);

  const mine = await readRatings(ctxOne, [songKey], clientIdOf('203.0.113.7'));
  assert.equal(mine[songKey].own, 0);
  assert.equal(mine[songKey].average.count, 1);
});

test('读取只回本人的评分，别人的评分不下发', async () => {
  const bucket = createTestBucket();
  const songKey = '恋爱循环';
  const ctxOne = makeContext(bucket, '203.0.113.7');
  const ctxTwo = makeContext(bucket, '198.51.100.9');

  await applyRating(ctxOne, songKey, clientIdOf('203.0.113.7'), 2);
  await applyRating(ctxTwo, songKey, clientIdOf('198.51.100.9'), 10);

  const mine = await readRatings(ctxOne, [songKey], clientIdOf('203.0.113.7'));
  const anonymous = await readRatings(ctxOne, [songKey], '');

  assert.equal(mine[songKey].own, 2);
  assert.equal(mine[songKey].average.count, 2);
  assert.equal(mine[songKey].average.average, 6);
  assert.deepEqual(mine[songKey].average.distribution, { 2: 1, 10: 1 });
  assert.equal(anonymous[songKey].own, 0);
});

test('批量读取同一分片的多首歌只读一对文件', async () => {
  const bucket = createTestBucket();
  const songKey = '批量测试';
  const ctx = makeContext(bucket);
  await applyRating(ctx, songKey, clientIdOf('203.0.113.7'), 4);

  // 找出落在同一分片里的另一首歌，确认批量读仍然只回各自的评分。
  let sibling = '';
  for (let i = 0; i < 5000 && !sibling; i++) {
    const candidate = `候选曲目${i}`;
    if (bucketOf(candidate) === bucketOf(songKey) && candidate !== songKey) sibling = candidate;
  }
  assert.ok(sibling, '应该能找到同分片的另一首歌');

  const before = bucket.counters.reads;
  const result = await readRatings(ctx, [songKey, sibling], clientIdOf('203.0.113.7'));
  const reads = bucket.counters.reads - before;

  assert.equal(result[songKey].own, 4);
  assert.equal(result[sibling].own, 0);
  assert.equal(result[sibling].average.count, 0);
  assert.equal(reads, 2, `一次批量读应该只读聚合与明细各一次，实际 ${reads}`);
});

test('分片稳定：同一歌名始终落到同一 bucket，不同歌名分散', async () => {
  const songKey = '勾指起誓';
  const bucket = bucketOf(songKey);
  assert.equal(bucketOf(songKey), bucket);
  assert.ok(bucket >= 0 && bucket < 16);
  const spread = new Set(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].map(key => bucketOf(key)));
  assert.ok(spread.size > 1, '不同歌名应该分散到多个分片');
});

test('多人同时给同一首歌打分：计数与总分都不丢', async () => {
  const bucket = createTestBucket({ writeDelay: 1 });
  const songKey = '孤勇者';
  const guests = Array.from({ length: 8 }, (_, index) => `203.0.113.${index + 1}`);
  const scores = [4, 10, 6, 2, 8, 10, 4, 6];

  const results = await Promise.all(guests.map((ip, index) => rateWithClientRetry(
    applyRating, makeContext(bucket, ip), songKey, clientIdOf(ip), scores[index]
  )));
  assert.equal(results.filter(result => result.ok).length, guests.length, '并发评分都应最终成功');

  const ratings = await readRatings(makeContext(bucket), [songKey], '');
  assert.equal(ratings[songKey].average.count, guests.length);
  assert.equal(ratings[songKey].average.total, scores.reduce((sum, value) => sum + value, 0));
  assert.equal(bucket.raw(detailKeyOf(songKey)).details
    ? Object.keys(bucket.raw(detailKeyOf(songKey)).details).length : guests.length, guests.length);
  assert.equal(Object.keys(bucket.raw(aggKeyOf(songKey)).songs).length, 1, '聚合里不应留下多余条目');
});

test('冲突始终无法解决时明确失败，不留半截计数', async () => {
  // conditionalPutLimit: 0 等价于「所有条件写入都失败」，用来验证重试耗尽后的行为。
  const bucket = createTestBucket({ writeDelay: 1, conditionalPutLimit: 0 });
  const result = await applyRating(makeContext(bucket), '测试歌曲', clientIdOf('203.0.113.7'), 8);

  assert.equal(result.ok, false);
  assert.match(result.error, /conflict|busy/);

  const ratings = await readRatings(makeContext(bucket), ['测试歌曲'], '');
  assert.equal(ratings['测试歌曲'].average.count, 0, '失败的评分不应计入平均分');
});

/* ===== 前端「按评分排序」的接线检查 =====
   均分在服务端、卡片又是懒加载，所以这个排序必须先把全量评分批量取回来才准。
   接线一旦断了（漏了选项、忘了暴露 loadAll、比较函数不看 rating）排序会静默失效，故在此守住。 */

test('筛选面板提供「评分」排序选项，且走的是 rating 字段', async () => {
  const { readFile } = await import('node:fs/promises');
  const root = new URL('../../', import.meta.url);
  const html = await readFile(new URL('index.html', root), 'utf8');
  const app = await readFile(new URL('js/app.js', root), 'utf8');
  const rating = await readFile(new URL('js/rating.js', root), 'utf8');

  assert.match(html, /<option value="rating">评分<\/option>/, '排序下拉里应有「评分」选项');
  assert.match(app, /field === 'rating'/, 'compareSongs 应处理 rating 字段');
  assert.match(app, /sortField === 'rating'/, 'applySongFilters 应触发全量评分加载');
  assert.match(rating, /loadAll: loadAll/, 'rating.js 应对外暴露 loadAll');
  assert.match(rating, /averageOf: averageOf/, 'rating.js 应对外暴露 averageOf');
  assert.match(rating, /countOf: countOf/, 'rating.js 应对外暴露 countOf');
});

test('按评分排序：没评分的歌始终排在最后，全部未评分时退化为热度序', async () => {
  const { readFile } = await import('node:fs/promises');
  const vm = await import('node:vm');
  const root = new URL('../../', import.meta.url);
  const app = await readFile(new URL('js/app.js', root), 'utf8');

  const start = app.indexOf('function compareSongs');
  const end = app.indexOf('function getSongCardHtml', start);
  assert.ok(start !== -1 && end > start, '找不到 compareSongs');

  const songs = [
    { display_song_name: '高分歌', sing_count: 5 },
    { display_song_name: '低分歌', sing_count: 50 },
    { display_song_name: '没评分的歌', sing_count: 99 },
    { display_song_name: '中间分歌', sing_count: 10 },
  ];
  const ratings = {
    高分歌: { average: 9.5, count: 4 },
    低分歌: { average: 3, count: 2 },
    中间分歌: { average: 6.5, count: 7 },
  };
  const context = {
    window: {
      __XSL_RATING: {
        averageOf: key => (ratings[key] ? ratings[key].average : 0),
        countOf: key => (ratings[key] ? ratings[key].count : 0),
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(`${app.slice(start, end)}\nthis.compare = compareSongs;`, context);

  const order = dir => songs.slice()
    .sort((a, b) => context.compare(a, b, 'rating', dir))
    .map(song => song.display_song_name);

  assert.deepEqual(order('desc'), ['高分歌', '中间分歌', '低分歌', '没评分的歌']);
  assert.deepEqual(order('asc'), ['低分歌', '中间分歌', '高分歌', '没评分的歌'], '升序时未评分也要垫底');

  // 接口不可用时不能抛错，退回按热度
  context.window.__XSL_RATING = null;
  assert.deepEqual(order('desc'), ['没评分的歌', '低分歌', '中间分歌', '高分歌']);
});

/* ===== P0-1 & P0-2 修复回归测试 ===== */

test('P0-1: 聚合写入失败后重试能从 user 分片权威重算，后续撤销不误扣他人总分', async () => {
  const bucket = createTestBucket();
  const songKey = '聚合重试测试曲';
  const aggKey = aggKeyOf(songKey);
  const ctxA = makeContext(bucket, '203.0.113.11');
  const ctxB = makeContext(bucket, '203.0.113.12');
  const userA = clientIdOf('203.0.113.11');
  const userB = clientIdOf('203.0.113.12');

  // B 先正常评 8 分
  assert.equal((await applyRating(ctxB, songKey, userB, 8)).ok, true);

  // 注入故障：拦截 A 的第一次写入期间所有对 aggKey 的 put（模拟 agg 8 次 CAS 冲突），userKey 正常写入
  const rawPut = bucket.put.bind(bucket);
  let blockAgg = true;
  bucket.put = async (key, body, options) => {
    if (blockAgg && key === aggKey) return null;
    return rawPut(key, body, options);
  };

  const firstAttempt = await applyRating(ctxA, songKey, userA, 10);
  assert.equal(firstAttempt.ok, false);
  assert.equal(firstAttempt.status, 409);

  // 恢复写入后客户端重试提交同一分数 10：权威重算应包含 A(10) + B(8) = 18 / 2
  blockAgg = false;
  const retry = await applyRating(ctxA, songKey, userA, 10);
  assert.equal(retry.ok, true);
  assert.equal(retry.aggregate.count, 2);
  assert.equal(retry.aggregate.total, 18);
  assert.equal(retry.aggregate.average, 9);
  assert.deepEqual(retry.aggregate.distribution, { 8: 1, 10: 1 });

  // A 随后撤销评分：只移除 A，B 的 8 分完整保留
  const removed = await applyRating(ctxA, songKey, userA, 0);
  assert.equal(removed.ok, true);
  assert.equal(removed.aggregate.count, 1);
  assert.equal(removed.aggregate.total, 8);
  assert.deepEqual(removed.aggregate.distribution, { 8: 1 });
});

test('P0-1: readShard 遇到损坏 JSON 或流读取异常返回 503 且绝不覆写清库', async () => {
  const bucket = createTestBucket();
  const songKey = '损坏分片保护测试';
  const detailKey = detailKeyOf(songKey);
  const corruptBody = '{broken json';
  await bucket.put(detailKey, corruptBody);
  const writesBefore = bucket.counters.writes;

  const res = await applyRating(makeContext(bucket), songKey, clientIdOf('203.0.113.21'), 8);
  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(bucket.counters.writes, writesBefore, '损坏分片绝不能被条件写入覆盖');
  assert.equal(bucket.body(detailKey), corruptBody);

  // HTTP 接口同样返回 JSON 503
  const httpRes = await onRequestPut({
    env: { xsl_buttons: bucket },
    request: new Request(`https://example.test/api/rating/song?key=${encodeURIComponent(songKey)}`, {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': '198.51.100.31', 'x-rating-visitor': 'c'.repeat(64) },
      body: JSON.stringify({ score: 8 }),
    }),
  });
  assert.equal(httpRes.status, 503);
  assert.equal(bucket.body(detailKey), corruptBody);

  // 模拟 object.text() 瞬态流异常
  const streamBucket = createTestBucket();
  await streamBucket.put(detailKey, JSON.stringify({ v: 'v1', details: {} }));
  const origGet = streamBucket.get.bind(streamBucket);
  streamBucket.get = async key => {
    const obj = await origGet(key);
    if (!obj) return null;
    return { ...obj, async text() { throw new Error('stream interrupted'); } };
  };
  const streamRes = await applyRating(makeContext(streamBucket), songKey, clientIdOf('203.0.113.22'), 6);
  assert.equal(streamRes.ok, false);
  assert.equal(streamRes.status, 503);
  assert.equal(streamBucket.counters.writes, 1, '流读取失败后不应尝试覆写');
});

test('P0-1: 分片超过 2MB 上限立即返回 507，不空转 8 次重试', async () => {
  const bucket = createTestBucket();
  const songKey = '满片测试曲';
  const detailKey = detailKeyOf(songKey);
  const hugePadding = 'x'.repeat(2 * 1024 * 1024 - 16);
  await bucket.put(detailKey, JSON.stringify({ v: 'v1', details: { pad: { [hugePadding]: { score: 10 } } } }));
  const readsBefore = bucket.counters.reads;
  const writesBefore = bucket.counters.writes;

  const res = await applyRating(makeContext(bucket), songKey, clientIdOf('203.0.113.33'), 8);
  assert.equal(res.ok, false);
  assert.equal(res.status, 507);
  assert.match(res.error, /full/);
  assert.equal(bucket.counters.reads - readsBefore, 1, '超限应首轮即止，不应 8 次空转读');
  assert.equal(bucket.counters.writes, writesBefore, '超限不应调用 R2 put');
});

test('P0-1: readRatings 支持跨分片批量查询且拒绝原型污染键', async () => {
  const bucket = createTestBucket();
  const ctx = makeContext(bucket);
  const user = clientIdOf('203.0.113.44');
  const songA = '跨分片歌A';
  let songB = '';
  for (let i = 0; i < 100; i++) {
    const candidate = `跨分片歌B_${i}`;
    if (bucketOf(candidate) !== bucketOf(songA)) {
      songB = candidate;
      break;
    }
  }
  assert.ok(songB, '应找到不同分片的歌曲');

  await applyRating(ctx, songA, user, 10);
  await applyRating(ctx, songB, user, 4);

  const items = await readRatings(ctx, [songA, songB], user);
  assert.equal(Object.getPrototypeOf(items), null, '返回字典应使用 Object.create(null)');
  assert.equal(items[songA].bucket, bucketOf(songA));
  assert.equal(items[songA].average.average, 10);
  assert.equal(items[songA].own, 10);
  assert.equal(items[songB].bucket, bucketOf(songB));
  assert.equal(items[songB].average.average, 4);
  assert.equal(items[songB].own, 4);

  for (const unsafe of ['__proto__', 'prototype', 'constructor']) {
    assert.equal(normalizeSongKey(unsafe), '');
    const badGet = await onRequestGet({
      env: { xsl_buttons: bucket },
      request: new Request(`https://example.test/api/rating/song?key=${unsafe}`),
    });
    assert.equal(badGet.status, 400);
  }
});

test('P0-2: env.ASSETS 曲库白名单放行正式曲目与 15 首二创、拒绝伪造 songKey，且补齐 OPTIONS 与 IP 限流', async () => {
  const bucket = createTestBucket();
  const assets = {
    async fetch(request) {
      assert.equal(new URL(request.url).pathname, '/data/xiaosonglu/song_catalog.json');
      return Response.json({
        songs: [
          { song_id: 1, song_name: 'カタオモイ', display_song_name: '单相思', row_key: 'カタオモイ' },
        ],
      });
    },
  };
  const env = { xsl_buttons: bucket, ASSETS: assets };

  // OPTIONS 预检
  const optRes = onRequestOptions();
  assert.equal(optRes.status, 204);
  assert.match(optRes.headers.get('access-control-allow-methods') || '', /PUT/);
  assert.match(optRes.headers.get('access-control-allow-headers') || '', /x-rating-visitor/);

  // 正式曲目（display_song_name）与二创曲目允许写入
  const validRes = await onRequestPut({
    env,
    request: new Request('https://example.test/api/rating/song', {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': '198.51.100.77', 'x-rating-visitor': '1'.repeat(64) },
      body: JSON.stringify({ key: '单相思', score: 10 }),
    }),
  });
  assert.equal(validRes.status, 200);

  const derivRes = await onRequestPut({
    env,
    request: new Request('https://example.test/api/rating/song', {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': '198.51.100.78', 'x-rating-visitor': '2'.repeat(64) },
      body: JSON.stringify({ key: '小松绿-云烟成雨', score: 8 }),
    }),
  });
  assert.equal(derivRes.status, 200);

  // 伪造歌名返回 404，不写入 R2
  const writesBeforeFake = bucket.counters.writes;
  const fakeRes = await onRequestPut({
    env,
    request: new Request('https://example.test/api/rating/song', {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': '198.51.100.79', 'x-rating-visitor': '3'.repeat(64) },
      body: JSON.stringify({ key: '伪造刷片垃圾歌名_' + 'z'.repeat(80), score: 10 }),
    }),
  });
  assert.equal(fakeRes.status, 404);
  assert.equal(bucket.counters.writes, writesBeforeFake);

  // 同 IP 更换不同随机 x-rating-visitor 连续刷分触发 429 限流
  const spamIp = '198.51.100.200';
  for (let i = 0; i < 20; i++) {
    const token = i.toString(16).padStart(64, 'e');
    const r = await onRequestPut({
      env,
      request: new Request('https://example.test/api/rating/song', {
        method: 'PUT',
        headers: { 'CF-Connecting-IP': spamIp, 'x-rating-visitor': token },
        body: JSON.stringify({ key: '单相思', score: 8 }),
      }),
    });
    assert.equal(r.status, 200, `第 ${i + 1} 次在 NAT 限额内应放行`);
  }
  const blocked = await onRequestPut({
    env,
    request: new Request('https://example.test/api/rating/song', {
      method: 'PUT',
      headers: { 'CF-Connecting-IP': spamIp, 'x-rating-visitor': 'f'.repeat(64) },
      body: JSON.stringify({ key: '单相思', score: 8 }),
    }),
  });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);

  // 流式限长：超 4KB chunked 请求拒绝 413
  const bigStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(2500));
      controller.enqueue(new Uint8Array(2500));
      controller.close();
    },
  });
  const overRes = await onRequestPut({
    env,
    request: new Request('https://example.test/api/rating/song', {
      method: 'PUT',
      headers: { 'x-rating-visitor': 'd'.repeat(64) },
      body: bigStream,
      duplex: 'half',
    }),
  });
  assert.equal(overRes.status, 413);
});
