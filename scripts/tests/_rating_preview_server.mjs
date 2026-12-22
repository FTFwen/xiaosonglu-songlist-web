// 本地验证服务器（开发用，不参与部署）：
//   /api/rating/song  → 用内存 R2 直接调用真实 handler，验证前后端真实联通
//   其余路径          → 映射到仓库静态文件（相当于 file:// 但带 API）
//
// 用法：node scripts/tests/_rating_preview_server.mjs  然后打开 http://127.0.0.1:8099/
// 可选：DIAG_SCRIPT=__diag_client.js 会把 scripts/tests 下的同名脚本注入 index.html 末尾。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { onRequestGet, onRequestPut } from '../../functions/api/rating/song.js';
import {
  onRequestGet as onFavGet,
  onRequestPut as onFavPut,
  onRequestOptions as onFavOptions,
} from '../../functions/api/fav/[name].js';
import {
  onRequestGet as onLbGet,
  onRequestPut as onLbPut,
  onRequestOptions as onLbOptions,
} from '../../functions/api/djxsl/leaderboard.js';
import { createTestBucket } from './_test-r2.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.env.PORT || 8099);
const bucket = createTestBucket();
const env = { xsl_buttons: bucket, RATING_IP_SALT: 'local-verify' };

// 仅在本地预览服务器内存中预置排行榜演示对手（绝不写入生产 Function）
async function seedPreviewLeaderboards() {
  const now = new Date().toISOString();
  const demoWorld = {
    schemaVersion: 1,
    updatedAt: now,
    entries: [
      { archiveName: '松风听雨', danRp: 5480, peakDanRp: 5560, danTierId: 'master_2', danTitle: '大师 II', rankedPlays: 128, clearedCharts: 24, avgRate: 97.62, updatedAt: now, visitorHash: 'demo-visitor-hash-master-2' },
      { archiveName: '夜航星尘', danRp: 4290, peakDanRp: 4380, danTierId: 'diamond_3', danTitle: '星钻 III', rankedPlays: 86, clearedCharts: 19, avgRate: 95.84, updatedAt: now, visitorHash: 'demo-visitor-hash-diamond-3' },
      { archiveName: '奶油苏打', danRp: 2810, peakDanRp: 2905, danTierId: 'gold_1', danTitle: '黄金 I', rankedPlays: 54, clearedCharts: 14, avgRate: 93.45, updatedAt: now, visitorHash: 'demo-visitor-hash-gold-1' },
      { archiveName: '抹茶曲奇', danRp: 1210, peakDanRp: 1260, danTierId: 'pine_1', danTitle: '青松 I', rankedPlays: 31, clearedCharts: 9, avgRate: 90.28, updatedAt: now, visitorHash: 'demo-visitor-hash-pine-1' },
      { archiveName: '薄荷茶铺', danRp: 640, peakDanRp: 690, danTierId: 'leaf_1', danTitle: '青叶 I', rankedPlays: 17, clearedCharts: 6, avgRate: 87.91, updatedAt: now, visitorHash: 'demo-visitor-hash-leaf-1' },
      { archiveName: '初音小绿芽', danRp: 145, peakDanRp: 165, danTierId: 'sprout_2', danTitle: '新芽 II', rankedPlays: 5, clearedCharts: 3, avgRate: 84.36, updatedAt: now, visitorHash: 'demo-visitor-hash-sprout-2' },
    ],
  };
  await bucket.put('djxsl/lb/v1/world.json', JSON.stringify(demoWorld));

  let chartIds = [
    'song-437-4b-prototype',
    'song-463-4b-prototype',
    'song-460-4b-prototype',
    'song-358-4b-prototype',
  ];
  try {
    const manifestPath = path.join(ROOT, 'djxsl', 'charts', 'index.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (Array.isArray(manifest?.charts) && manifest.charts.length) {
        chartIds = manifest.charts.slice(0, 4).map(c => String(c.id || '')).filter(Boolean);
      }
    }
  } catch (err) { /* ignore fallback */ }

  for (let i = 0; i < chartIds.length; i += 1) {
    const chartId = chartIds[i];
    const safeId = chartId.replace(/[^A-Za-z0-9._-]/g, '_');
    const demoChart = {
      schemaVersion: 1,
      platform: 'pc',
      chartId,
      updatedAt: now,
      entries: [
        { archiveName: '松风听雨', bestScore: 991240 - i * 1800, bestRate: 99.12 - i * 0.2, bestGrade: 'S', clearStatus: 'PERFECT PLAY', danRp: 5480, danTitle: '大师 II', updatedAt: now, visitorHash: 'demo-visitor-hash-master-2' },
        { archiveName: '夜航星尘', bestScore: 964500 - i * 2200, bestRate: 96.45 - i * 0.3, bestGrade: 'S', clearStatus: 'MAX COMBO', danRp: 4290, danTitle: '星钻 III', updatedAt: now, visitorHash: 'demo-visitor-hash-diamond-3' },
        { archiveName: '奶油苏打', bestScore: 928300 - i * 2500, bestRate: 92.83 - i * 0.4, bestGrade: 'A', clearStatus: 'CLEAR', danRp: 2810, danTitle: '黄金 I', updatedAt: now, visitorHash: 'demo-visitor-hash-gold-1' },
        { archiveName: '抹茶曲奇', bestScore: 882400 - i * 3100, bestRate: 88.24 - i * 0.5, bestGrade: 'B', clearStatus: 'CLEAR', danRp: 1210, danTitle: '青松 I', updatedAt: now, visitorHash: 'demo-visitor-hash-pine-1' },
      ],
    };
    await bucket.put(`djxsl/lb/v1/charts/${safeId}.json`, JSON.stringify(demoChart));
  }

  // 预置 6 位手机触屏（M8）段位演示对手
  const demoMobileWorld = {
    schemaVersion: 1,
    platform: 'mobile',
    updatedAt: now,
    entries: [
      { archiveName: '指尖星河', danRp: 4880, peakDanRp: 4960, danTierId: 'diamond_1', danTitle: '星钻 I', rankedPlays: 102, clearedCharts: 28, avgRate: 96.88, updatedAt: now, visitorHash: 'demo-m-visitor-hash-diamond-1' },
      { archiveName: '琴键流萤', danRp: 3420, peakDanRp: 3500, danTierId: 'platinum_2', danTitle: '铂金 II', rankedPlays: 74, clearedCharts: 21, avgRate: 94.72, updatedAt: now, visitorHash: 'demo-m-visitor-hash-platinum-2' },
      { archiveName: '青提气泡', danRp: 2290, peakDanRp: 2350, danTierId: 'gold_3', danTitle: '黄金 III', rankedPlays: 49, clearedCharts: 15, avgRate: 92.15, updatedAt: now, visitorHash: 'demo-m-visitor-hash-gold-3' },
      { archiveName: '双指巡游', danRp: 1410, peakDanRp: 1480, danTierId: 'silver_3', danTitle: '白银 III', rankedPlays: 33, clearedCharts: 10, avgRate: 89.64, updatedAt: now, visitorHash: 'demo-m-visitor-hash-silver-3' },
      { archiveName: '柚子奶昔', danRp: 520, peakDanRp: 560, danTierId: 'leaf_2', danTitle: '青叶 II', rankedPlays: 14, clearedCharts: 5, avgRate: 86.78, updatedAt: now, visitorHash: 'demo-m-visitor-hash-leaf-2' },
      { archiveName: '掌心新芽', danRp: 120, peakDanRp: 135, danTierId: 'sprout_2', danTitle: '新芽 II', rankedPlays: 4, clearedCharts: 2, avgRate: 84.12, updatedAt: now, visitorHash: 'demo-m-visitor-hash-sprout-2' },
    ],
  };
  await bucket.put('djxsl/lb/v1/world-mobile.json', JSON.stringify(demoMobileWorld));

  const mobileChartIds = new Set([
    'mob-sc-63-shimo-gezhe-m8',
    'mob-sc-1-shoujo-rei-m8',
    'mob-gen-437-m8-normal',
    'mob-gen-437-m8-hard',
  ]);
  try {
    const mobileManifestPath = path.join(ROOT, 'djxsl', 'charts', 'index-mobile.json');
    if (fs.existsSync(mobileManifestPath)) {
      const mobileManifest = JSON.parse(fs.readFileSync(mobileManifestPath, 'utf8'));
      if (Array.isArray(mobileManifest?.charts)) {
        for (const c of mobileManifest.charts.slice(0, 4)) {
          if (c?.id) mobileChartIds.add(String(c.id));
        }
      }
    }
  } catch (err) { /* ignore fallback */ }

  let mIdx = 0;
  for (const chartId of mobileChartIds) {
    const safeId = chartId.replace(/[^A-Za-z0-9._-]/g, '_');
    const demoMobileChart = {
      schemaVersion: 1,
      platform: 'mobile',
      chartId,
      updatedAt: now,
      entries: [
        { archiveName: '指尖星河', bestScore: 988600 - mIdx * 1500, bestRate: 98.86 - mIdx * 0.18, bestGrade: 'S', clearStatus: 'PERFECT PLAY', danRp: 4880, danTitle: '星钻 I', updatedAt: now, visitorHash: 'demo-m-visitor-hash-diamond-1' },
        { archiveName: '琴键流萤', bestScore: 956400 - mIdx * 1900, bestRate: 95.64 - mIdx * 0.25, bestGrade: 'S', clearStatus: 'MAX COMBO', danRp: 3420, danTitle: '铂金 II', updatedAt: now, visitorHash: 'demo-m-visitor-hash-platinum-2' },
        { archiveName: '青提气泡', bestScore: 917200 - mIdx * 2300, bestRate: 91.72 - mIdx * 0.35, bestGrade: 'A', clearStatus: 'CLEAR', danRp: 2290, danTitle: '黄金 III', updatedAt: now, visitorHash: 'demo-m-visitor-hash-gold-3' },
        { archiveName: '双指巡游', bestScore: 874100 - mIdx * 2800, bestRate: 87.41 - mIdx * 0.45, bestGrade: 'B', clearStatus: 'CLEAR', danRp: 1410, danTitle: '白银 III', updatedAt: now, visitorHash: 'demo-m-visitor-hash-silver-3' },
      ],
    };
    await bucket.put(`djxsl/lb/v1/mcharts/${safeId}.json`, JSON.stringify(demoMobileChart));
    mIdx += 1;
  }
}
await seedPreviewLeaderboards();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
};

async function handleRating(request, response, url) {
  // 本地验证时给每个请求一个稳定但可切换的访客 IP（?ip= 覆盖）。
  const ip = url.searchParams.get('ip') || '203.0.113.7';
  const headers = new Headers(request.headers);
  headers.set('CF-Connecting-IP', ip);
  const rawBody = ['GET', 'HEAD'].includes(request.method) ? '' : String(await readBody(request));
  const proxied = new Request(url.toString(), {
    method: request.method,
    headers,
    body: rawBody ? Buffer.from(rawBody) : undefined,
    duplex: 'half',
  });
  const context = { request: proxied, env, params: {} };
  const result = request.method === 'PUT' ? await onRequestPut(context) : await onRequestGet(context);
  const text = await result.text();
  if (process.env.LOG_REQUESTS && request.method === 'PUT') {
    console.log(`[put] status=${result.status} body=${rawBody.slice(0, 200)} => ${text.slice(0, 160)}`);
  }
  response.writeHead(result.status, Object.fromEntries(result.headers.entries()));
  response.end(text);
}

async function handleFav(request, response, url) {
  // 保持 pathname 原始编码交给 archiveNameOf，避免双重解码
  const rawName = url.pathname.slice('/api/fav/'.length);
  const ip = url.searchParams.get('ip') || '203.0.113.7';
  const headers = new Headers(request.headers);
  headers.set('CF-Connecting-IP', ip);
  const method = request.method;
  const rawBody = ['GET', 'HEAD', 'OPTIONS'].includes(method) ? '' : await readBody(request);
  const proxied = new Request(url.toString(), {
    method,
    headers,
    body: rawBody && rawBody.length ? rawBody : undefined,
    duplex: 'half',
  });
  const context = { request: proxied, env, params: { name: rawName } };
  const result = method === 'OPTIONS'
    ? await onFavOptions(context)
    : method === 'PUT'
      ? await onFavPut(context)
      : await onFavGet(context);
  const text = result.body ? await result.text() : '';
  if (process.env.LOG_REQUESTS) {
    console.log(`[fav] ${method} ${rawName} => ${result.status}`);
  }
  const respHeaders = Object.fromEntries(result.headers.entries());
  response.writeHead(result.status, respHeaders);
  response.end(text);
}

async function handleLeaderboard(request, response, url) {
  const ip = url.searchParams.get('ip') || '203.0.113.7';
  const headers = new Headers(request.headers);
  headers.set('CF-Connecting-IP', ip);
  const method = request.method;
  const rawBody = ['GET', 'HEAD', 'OPTIONS'].includes(method) ? '' : await readBody(request);
  const proxied = new Request(url.toString(), {
    method,
    headers,
    body: rawBody && rawBody.length ? rawBody : undefined,
    duplex: 'half',
  });
  const context = { request: proxied, env, params: {} };
  const result = method === 'OPTIONS'
    ? await onLbOptions(context)
    : method === 'PUT'
      ? await onLbPut(context)
      : await onLbGet(context);
  const text = result.body ? await result.text() : '';
  if (process.env.LOG_REQUESTS) {
    console.log(`[lb] ${method} ${url.search} => ${result.status}`);
  }
  const respHeaders = Object.fromEntries(result.headers.entries());
  response.writeHead(result.status, respHeaders);
  response.end(text);
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks)));
    request.on('error', reject);
  });
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://127.0.0.1:${PORT}`);
    if (process.env.LOG_REQUESTS) console.log(`[req] ${request.method} ${url.pathname}`);
    if (url.pathname === '/api/rating/song') return await handleRating(request, response, url);
    if (url.pathname.startsWith('/api/fav/')) return await handleFav(request, response, url);
    if (url.pathname === '/api/djxsl/leaderboard') return await handleLeaderboard(request, response, url);
    if (url.pathname === '/__rating-store') {
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({
        keys: bucket.keys(),
        shards: bucket.keys().map(key => ({ key, body: bucket.body(key) })),
        counters: bucket.counters,
      }, null, 2));
    }
    if (url.pathname === '/__diag-log') {
      const text = request.method === 'POST' ? String(await readBody(request)) : '{}';
      console.log('==== 页面诊断结果 ====');
      console.log(text);
      response.writeHead(204);
      return response.end();
    }

    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    if (process.env.LOG_REQUESTS) console.log(`[rel] ${JSON.stringify(relative)}`);
    const diagName = /^_+(diag_[a-z0-9_]+\.js)$/.exec(relative);
    if (diagName) {
      const diag = path.resolve(ROOT, 'scripts', 'tests', `_${diagName[1]}`);
      const source = fs.readFileSync(diag, 'utf8').replace(/^\uFEFF/, '');
      const buffer = Buffer.from(source, 'utf8');
      response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'content-length': buffer.length, 'cache-control': 'no-store' });
      return response.end(buffer);
    }
    let target = path.resolve(ROOT, relative);
    if (!target.startsWith(ROOT) || !fs.existsSync(target)) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      return response.end('not found');
    }
    if (fs.statSync(target).isDirectory()) {
      if (!url.pathname.endsWith('/')) {
        response.writeHead(302, { location: `${url.pathname}/${url.search}`, 'cache-control': 'no-store' });
        return response.end();
      }
      target = path.join(target, 'index.html');
      if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        return response.end('not found');
      }
    }
    const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
    if (relative === 'index.html' || path.basename(target).toLowerCase() === 'index.html') {
      // 可选：在 scripts/tests/ 下放同名 diag 脚本即可自动注入，用于页内自检（日常不需要）。
      const diagFile = relative === 'index.html' ? (process.env.DIAG_SCRIPT || '') : '';
      let html = fs.readFileSync(target, 'utf8');
      if (diagFile) {
        html = html.replace('</body>', `<script src="/${diagFile}?t=${Date.now()}"></script></body>`);
      }
      // 开发模式：把 ?v=N 全部重写成时间戳，避免验证时反复命中浏览器缓存。
      if (process.env.FRESH_ASSETS) {
        const stamp = Date.now();
        html = html.replace(/\?v=[0-9]+/g, `?v=${stamp}`);
      }
      const buffer = Buffer.from(html, 'utf8');
      response.writeHead(200, {
        'content-type': type,
        'content-length': buffer.length,
        'cache-control': 'no-store, no-cache, must-revalidate',
        pragma: 'no-cache',
        expires: '0',
      });
      return response.end(buffer);
    }
    const stat = fs.statSync(target);
    const rangeHeader = request.headers.range;
    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
      const [rawStart, rawEnd] = rangeHeader.trim().replace(/^bytes=/i, '').split('-');
      const total = stat.size;
      let start = rawStart === '' ? 0 : Number(rawStart);
      let end = rawEnd === '' ? total - 1 : Number(rawEnd);
      if (rawStart === '' && rawEnd !== '') {
        const suffix = Number(rawEnd);
        start = Math.max(0, total - suffix);
        end = total - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
        response.writeHead(416, { 'content-range': `bytes */${total}`, 'accept-ranges': 'bytes' });
        return response.end();
      }
      end = Math.min(end, total - 1);
      const headers = {
        'content-type': type,
        'content-length': end - start + 1,
        'content-range': `bytes ${start}-${end}/${total}`,
        'accept-ranges': 'bytes',
        'cache-control': 'no-store',
      };
      if (request.method === 'HEAD') { response.writeHead(206, headers); return response.end(); }
      response.writeHead(206, headers);
      fs.createReadStream(target, { start, end }).pipe(response);
      return;
    }
    const headers = {
      'content-type': type,
      'content-length': stat.size,
      'accept-ranges': 'bytes',
      'cache-control': 'no-store',
    };
    if (request.method === 'HEAD') { response.writeHead(200, headers); return response.end(); }
    response.writeHead(200, headers);
    fs.createReadStream(target).pipe(response);
  } catch (error) {
    response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(String(error && error.stack || error));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`rating verify server: http://127.0.0.1:${PORT}/ (root=${ROOT})`);
});
