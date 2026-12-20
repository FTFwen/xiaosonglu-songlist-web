/* 歌曲评分（js/rating.js）
 *
 * 卡片右下角两行只负责“显示”：第一行是全站平均分（附人数），第二行是自己的评分。
 * 打分不在卡片上直接点——那里太小了——而是点「打分 / 改分」弹出一个小面板，在面板里点星星，
 * 点完立即提交到服务器并刷新卡片；随时可以再点开修改，或清除自己的评分。
 *
 * 访客身份由服务端按 CF-Connecting-IP 哈希区分（/api/rating/song），
 * 前端只负责展示与提交，不自己决定分片键。
 * 该文件同时服务 index.html 在线访问与 file:// 离线预览，因此不依赖任何构建步骤。
 */
(function () {
  'use strict';

  const API_BASE = '/api/rating/song';
  const STAR_COUNT = 5;
  const SCORE_PER_STAR = 2;
  const MAX_KEYS_PER_REQUEST = 64;
  const MAX_CACHE_ENTRIES = 2000;
  const MAX_SUBMIT_RETRIES = 3;
  const REQUEST_TIMEOUT_MS = 15000;
  const OBSERVER_ROOT_MARGIN = '320px';
  const POPOVER_GAP = 6;
  const POPOVER_MARGIN = 10;
  const HINT_IDLE = '我来打分';
  const HINT_UNIDENTIFIED = '这次认不出你，暂时不能打分';
  const HINT_OFFLINE = '离线预览不评分';
  const HINT_SAVING = '保存中…';

  const entryCache = new Map();        // songKey -> { average, count, own, identified, loaded, pending, error, submitError }
  const inflight = new Map();          // requestKey -> Promise
  const submitQueue = new Map();       // songKey -> Promise
  const submitPendingCount = new Map(); // songKey -> number
  let tracked = new WeakSet();         // 已交给 IntersectionObserver 的卡片

  let observer = null;
  let offline = false;
  let flushScheduled = false;
  let popover = null;                  // { id, submitToken, el, anchor, songKey, preview, busy, error, lastFocus }
  let popoverSeq = 0;

  const VISITOR_STORAGE_KEY = 'xsl.rating.visitor.v1';

  function ratingVisitorToken() {
    try {
      let token = localStorage.getItem(VISITOR_STORAGE_KEY) || '';
      if (!/^[0-9a-f]{64}$/.test(token)) {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        token = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
        localStorage.setItem(VISITOR_STORAGE_KEY, token);
      }
      return token;
    } catch (error) {
      return '';
    }
  }

  /* ---------- 哈希：与后端一致，仅用于校验分片 ---------- */

  function hashSongKey(value) {
    const text = String(value == null ? '' : value);
    let hash = 5381;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
    }
    return hash >>> 0;
  }

  function ratingBucketOf(songKey) {
    return hashSongKey(songKey) % 16;
  }

  /* ---------- 星级图标 ---------- */

  // 自己画的五角星（24×24 视口，外接半径 10.2 / 内径 4.9 —— 圆润饱满，接近常见星级图标的观感）。
  // 半颗星是真正的「半边星」：左右两个半边各自成闭合路径，左半边正好是整颗的 50.0000% 面积。
  // 路径直接内联，不依赖 index.html 的图标 sprite，也不依赖 clip-path / 蒙版 / 叠加裁切。
  const STAR_FULL_PATH = 'M12 2.2L14.88 8.44L21.7 9.25L16.66 13.91L18 20.65L12 17.3L6 20.65L7.34 13.91L2.3 9.25L9.12 8.44Z';
  const STAR_LEFT_PATH = 'M12 2.2L9.12 8.44L2.3 9.25L7.34 13.91L6 20.65L12 17.3L12 12.4Z';
  const STAR_RIGHT_PATH = 'M12 2.2L14.88 8.44L21.7 9.25L16.66 13.91L18 20.65L12 17.3L12 12.4Z';

  function starSvg(body, className) {
    return '<svg class="rating-star-shape' + (className ? ' ' + className : '') + '" viewBox="0 0 24 24" aria-hidden="true">'
      + body + '</svg>';
  }

  function starState(score, starIndex) {
    const got = (Number(score) || 0) - starIndex * SCORE_PER_STAR;
    if (got <= 0) return 'empty';
    if (got >= SCORE_PER_STAR) return 'full';
    return 'half';
  }

  // 每颗星按得分取三种状态：0 分空星、满 2 分满星、1 分半星（共用同一套路径，所以一定对得齐）。
  function starIconMarkup(score, starIndex) {
    const state = starState(score, starIndex);
    if (state === 'empty') return starSvg('<path d="' + STAR_FULL_PATH + '"></path>', 'is-empty');
    if (state === 'full') return starSvg('<path d="' + STAR_FULL_PATH + '"></path>', 'is-full');
    return starSvg('<path d="' + STAR_LEFT_PATH + '"></path><path d="' + STAR_RIGHT_PATH + '"></path>', 'is-half');
  }

  // 往容器里画满 5 颗星；pickable 时每颗星拆成左（半颗=1 分）右（整颗=2 分）两个判分热区，只用在弹窗里。
  // label 为空就不画标签（弹窗里不需要）；卡片和播放栏都传「均分 / 我的」。
  function paintStars(container, score, pickable, label) {
    if (!container) return;
    if (pickable && !label) {
      const existing = container.querySelectorAll('.rating-star.is-pick');
      if (existing.length === STAR_COUNT) {
        for (let i = 0; i < STAR_COUNT; i++) {
          const btn = existing[i];
          const on = (Number(score) || 0) > i * SCORE_PER_STAR;
          const state = starState(score, i);
          btn.classList.toggle('is-on', on);
          if (btn.dataset.starState !== state) {
            btn.dataset.starState = state;
            const oldSvg = btn.querySelector('.rating-star-shape');
            if (oldSvg) {
              const holder = document.createElement('span');
              holder.innerHTML = starIconMarkup(score, i);
              const nextSvg = holder.firstChild;
              if (nextSvg) oldSvg.replaceWith(nextSvg);
            }
          }
        }
        return;
      }
    }
    let html = label ? '<span class="rating-label">' + label + '</span>' : '';
    for (let i = 0; i < STAR_COUNT; i++) {
      const on = (Number(score) || 0) > i * SCORE_PER_STAR ? ' is-on' : '';
      if (!pickable) {
        html += '<span class="rating-star' + on + '">' + starIconMarkup(score, i) + '</span>';
        continue;
      }
      const halfScore = i * SCORE_PER_STAR + 1;
      const fullScore = (i + 1) * SCORE_PER_STAR;
      const state = starState(score, i);
      html += '<button type="button" class="rating-star is-pick' + on + '"'
        + ' data-rating-half="' + halfScore + '" data-rating-full="' + fullScore + '"'
        + ' data-star-state="' + state + '"'
        + ' aria-label="' + halfScore + ' 或 ' + fullScore + ' 分">'
        + '<span class="rating-star-hit half" data-rating-half="' + halfScore + '" aria-hidden="true"></span>'
        + '<span class="rating-star-hit full" data-rating-full="' + fullScore + '" aria-hidden="true"></span>'
        + starIconMarkup(score, i)
        + '</button>';
    }
    container.innerHTML = html;
  }

  /* ---------- 缓存 ---------- */

  function normalizeSongKey(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function cacheEntry(songKey, patch) {
    const next = Object.assign({
      average: 0,
      count: 0,
      own: 0,
      identified: true,
      loaded: false,
      pending: false,
      error: '',
      submitError: '',
    }, entryCache.get(songKey) || {}, patch || {});
    entryCache.set(songKey, next);
    if (entryCache.size > MAX_CACHE_ENTRIES) {
      const oldest = entryCache.keys().next().value;
      if (oldest !== undefined && oldest !== songKey) entryCache.delete(oldest);
    }
    return next;
  }

  /* ---------- 卡片（只显示 + 一个打开面板的按钮） ---------- */

  function songKeyOfCard(el) {
    return String(el.getAttribute('data-rating-key') || '').replace(/\s+/g, ' ').trim();
  }

  function songNameOfCard(el) {
    return String(el.getAttribute('data-rating-name') || '') || songKeyOfCard(el);
  }

  function cardMarkup() {
    return '<div class="song-rating" data-rating-root>'
      + '<div class="rating-line rating-average" data-rating-average>'
      + '<span class="rating-stars"></span>'
      + '<span class="rating-avg-text">读取中…</span>'
      + '</div>'
      + '<div class="rating-line rating-own">'
      + '<button type="button" class="rating-open" data-rating-open>'
      + '<span class="rating-stars"></span>'
      + '<span class="rating-own-text"></span>'
      + '</button>'
      + '</div>'
      + '</div>';
  }

  // 播放栏空状态：两行空星骨架，不写任何提示文案（「均分 / 我的」标签仍由 renderCard 决定）
  function playerIdleMarkup() {
    return cardMarkup().replace('class="song-rating"', 'class="song-rating is-idle"')
      .replace('<span class="rating-avg-text">读取中…</span>', '<span class="rating-avg-text"></span>');
  }

  // 评分控件的挂载点：卡片内部有 [data-rating-host] 子元素；播放栏 #playerRatingHost 自身就是 [data-rating-host]。
  function ratingRootOf(el) {
    if (!el) return null;
    const host = el.hasAttribute && el.hasAttribute('data-rating-host')
      ? el
      : el.querySelector('[data-rating-host]');
    if (host) {
      let root = host.querySelector('[data-rating-root]');
      if (!root) {
        host.innerHTML = cardMarkup();
        root = host.querySelector('[data-rating-root]');
      }
      return root;
    }
    if (el.hasAttribute && el.hasAttribute('data-rating-root')) return el;
    return null;
  }

  function ensureCard(el) {
    if (!ratingRootOf(el)) return false;
    renderCard(el);
    return true;
  }

  function renderCard(el) {
    if (!el.isConnected) return;
    const songKey = songKeyOfCard(el);
    const entry = entryCache.get(songKey) || cacheEntry(songKey, offline ? { loaded: true, error: HINT_OFFLINE } : {});
    const root = el.hasAttribute && el.hasAttribute('data-rating-root') ? el : el.querySelector('[data-rating-root]');
    if (root) root.classList.remove('is-idle');
    const averageLine = el.querySelector('[data-rating-average]');
    const ownBtn = el.querySelector('[data-rating-open]');
    if (!averageLine || !ownBtn) return;

    // 播放栏比卡片窄得多：只精简文案（没分数/没评分时不写字），标签和星星跟卡片一致
    const compact = el.hasAttribute('data-rating-compact');
    const count = Number(entry.count) || 0;
    const averageScore = count > 0 ? Number(entry.average) || 0 : 0;
    paintStars(averageLine.querySelector('.rating-stars'), averageScore, false, '均分');
    const avgText = averageLine.querySelector('.rating-avg-text');
    if (entry.error) {
      avgText.textContent = compact ? '—' : entry.error;
      avgText.removeAttribute('title');
    } else if (!entry.loaded) {
      avgText.textContent = offline ? '离线预览' : compact ? '' : '读取中…';
      avgText.removeAttribute('title');
    } else if (count <= 0) {
      // 播放栏没分数就只留「均分」和空星，不占文案
      avgText.textContent = compact ? '' : '还没有人打分';
      avgText.removeAttribute('title');
    } else {
      avgText.textContent = compact
        ? averageScore.toFixed(1)
        : averageScore.toFixed(1) + ' 分 · ' + count + ' 人';
      avgText.title = '平均 ' + averageScore.toFixed(2) + ' 分（' + count + ' 人评分）';
    }

    const own = Number(entry.own) || 0;
    const pickable = canRate(entry);
    const ownText = ownBtn.querySelector('.rating-own-text');
    paintStars(ownBtn.querySelector('.rating-stars'), own, false, '我的');
    ownBtn.classList.toggle('is-scored', own > 0);
    ownBtn.classList.toggle('is-busy', !!entry.pending);
    ownBtn.classList.toggle('is-locked', !pickable);
    ownBtn.disabled = !pickable;
    ownBtn.title = pickable
      ? (entry.submitError || (own > 0 ? '点击修改我的评分' : '点击给小松绿打分'))
      : (offline ? HINT_OFFLINE : entry.error ? entry.error : HINT_UNIDENTIFIED);
    // 打分中显示省略号（两处都一样，播放栏更短）
    if (entry.pending) ownText.textContent = '…';
    else if (own > 0) ownText.textContent = own + ' 分';
    else ownText.textContent = compact ? '' : (pickable ? HINT_IDLE : offline ? HINT_OFFLINE : '不能打分');

    if (popover && popover.songKey === songKey) {
      syncPopover();
      positionPopover();
    }
  }

  function canRate(entry) {
    return !offline && !!entry && entry.identified !== false;
  }

  function renderAllForKey(songKey) {
    cardContainersForKey(songKey).forEach(function (el) {
      renderCard(el);
    });
    const playerHost = playerRatingEl();
    if (playerHost && songKeyOfCard(playerHost) === songKey) renderCard(playerHost);
    // 播放器栏上的评分也跟着刷新（它可能正显示这首歌）
    if (popover && popover.songKey === songKey) {
      syncPopover();
      positionPopover();
    }
  }

  // 同一首歌会有多个评分容器：列表里的卡片 + 底部播放栏。
  function cardContainersForKey(songKey) {
    return document.querySelectorAll('.song-item[data-rating-key="' + cssEscape(songKey) + '"]');
  }

  function playerRatingEl() {
    return document.getElementById('playerRatingHost');
  }

  // 弹窗要贴着触发它的那个容器显示（卡片可能已经滚出视口，就用播放栏兜底）。
  function popoverAnchorOf(songKey) {
    const cards = cardContainersForKey(songKey);
    if (cards.length) return cards[0];
    const playerHost = playerRatingEl();
    return playerHost && songKeyOfCard(playerHost) === songKey ? playerHost : null;
  }

  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.escape === 'function') return CSS.escape(value);
    return String(value).replace(/["\\]/g, '\\$&');
  }

  /* ---------- 数据获取 ---------- */

  function fetchWithTimeout(url, options, timeoutMs) {
    const ms = timeoutMs || REQUEST_TIMEOUT_MS;
    if (typeof AbortController === 'undefined') return fetch(url, options);
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, ms);
    const opts = Object.assign({}, options || {}, { signal: controller.signal });
    return fetch(url, opts).finally(function () { clearTimeout(timer); });
  }

  function applyPayload(payload) {
    const items = payload && payload.items && typeof payload.items === 'object' ? payload.items : null;
    const identified = payload ? payload.identified !== false : true;
    if (!items) return;
    Object.keys(items).forEach(function (songKey) {
      const item = items[songKey] || {};
      const average = item.average || {};
      cacheEntry(songKey, {
        average: Number(average.average) || 0,
        count: Number(average.count) || 0,
        own: Number(item.own) || 0,
        identified: identified,
        loaded: true,
        pending: (submitPendingCount.get(songKey) || 0) > 0,
        error: '',
      });
      renderAllForKey(songKey);
    });
  }

  // 同一分片的歌曲合并成一次 GET，避免卡片多了以后请求爆炸。
  function fetchKeys(keys) {
    if (!keys.length) return Promise.resolve(null);
    const requestKey = keys.slice().sort().join('\u0000');
    if (inflight.has(requestKey)) return inflight.get(requestKey);
    const url = new URL(API_BASE, location.href);
    keys.forEach(function (key) { url.searchParams.append('key', key); });
    const promise = (async function () {
      const token = ratingVisitorToken();
      const response = await fetchWithTimeout(url.toString(), {
        cache: 'no-store',
        headers: token ? { 'x-rating-visitor': token } : {},
      });
      if (!response.ok) throw new Error('http ' + response.status);
      const payload = await response.json();
      applyPayload(payload);
      const identified = payload ? payload.identified !== false : true;
      keys.forEach(function (songKey) {
        const cur = entryCache.get(songKey);
        if (!cur || !cur.loaded) {
          cacheEntry(songKey, { identified: identified, loaded: true, error: '' });
          renderAllForKey(songKey);
        }
      });
      return payload;
    })();
    inflight.set(requestKey, promise);
    promise.catch(function () {}).then(function () { inflight.delete(requestKey); });
    return promise;
  }

  /* ---------- 全量读取（「按评分排序」用） ----------
     卡片是懒加载的，entries 里只有可见歌曲的评分；按评分排序需要先把整份歌单的
     评分批量取回来。按分片分组、每个分片一次 GET（上限 64 个 key），
     分片之间限制并发，避免一瞬间打出十几个请求。 */
  const ALL_BUCKET_CONCURRENCY = 3;
  let allLoadPromise = null;
  let allLoadInflightKeys = new Set();

  function allRatingKeys() {
    const keys = [];
    const seen = new Set();
    document.querySelectorAll('.song-item[data-rating-key]').forEach(function (el) {
      const songKey = songKeyOfCard(el);
      if (songKey && !seen.has(songKey)) {
        seen.add(songKey);
        keys.push(songKey);
      }
    });
    return keys;
  }

  // 支持 loadAll(keys, force) / loadAll(force) 两种调用方式：
  // 优先接收 app.js 传入的全量歌单 keys，未传时回退扫描 DOM；
  // 仅按未加载差集补拉（已加载的直接复用缓存），部分/全部失败时允许后续重试。
  function loadAll(explicitKeysOrForce, forceFlag) {
    if (offline) return Promise.resolve(0);

    let explicitKeys = null;
    let force = false;
    if (Array.isArray(explicitKeysOrForce)) {
      explicitKeys = explicitKeysOrForce;
      force = forceFlag === true;
    } else if (explicitKeysOrForce && typeof explicitKeysOrForce === 'object' && Array.isArray(explicitKeysOrForce.keys)) {
      explicitKeys = explicitKeysOrForce.keys;
      force = explicitKeysOrForce.force === true || forceFlag === true;
    } else {
      force = explicitKeysOrForce === true;
    }

    const rawKeys = explicitKeys ? explicitKeys : allRatingKeys();
    const keys = [];
    const seen = new Set();
    rawKeys.forEach(function (raw) {
      const songKey = normalizeSongKey(raw);
      if (songKey && !seen.has(songKey)) {
        seen.add(songKey);
        keys.push(songKey);
      }
    });

    const missing = force
      ? keys
      : keys.filter(function (songKey) {
        const entry = entryCache.get(songKey);
        return !entry || !entry.loaded || !!entry.error;
      });

    if (!missing.length) {
      return allLoadPromise ? allLoadPromise.then(function () { return 0; }, function () { return 0; }) : Promise.resolve(0);
    }

    if (!force && allLoadPromise && missing.every(function (k) { return allLoadInflightKeys.has(k); })) {
      return allLoadPromise;
    }

    const toFetch = force
      ? missing
      : missing.filter(function (k) { return !allLoadInflightKeys.has(k); });
    const prevPromise = allLoadPromise;

    if (!toFetch.length) return prevPromise || Promise.resolve(0);

    const byBucket = new Map();
    toFetch.forEach(function (songKey) {
      const bucket = ratingBucketOf(songKey);
      if (!byBucket.has(bucket)) byBucket.set(bucket, []);
      byBucket.get(bucket).push(songKey);
    });

    const tasks = [];
    byBucket.forEach(function (bucketKeys) {
      for (let i = 0; i < bucketKeys.length; i += MAX_KEYS_PER_REQUEST) {
        tasks.push(bucketKeys.slice(i, i + MAX_KEYS_PER_REQUEST));
      }
    });

    toFetch.forEach(function (k) { allLoadInflightKeys.add(k); });

    const promise = (async function () {
      let index = 0;
      let loaded = 0;
      let failed = false;
      async function worker() {
        while (index < tasks.length) {
          const chunk = tasks[index];
          index += 1;
          try {
            await fetchKeys(chunk);
            loaded += chunk.length;
          } catch (error) {
            failed = true;
            // 单块失败不阻断整体，但保留 loaded: false 以便后续重试或重连恢复
            chunk.forEach(function (songKey) {
              cacheEntry(songKey, { loaded: false, error: '评分暂时读不到' });
              renderAllForKey(songKey);
            });
          }
        }
      }
      const workers = [];
      for (let i = 0; i < Math.min(ALL_BUCKET_CONCURRENCY, tasks.length); i += 1) workers.push(worker());
      await Promise.all(workers);
      if (prevPromise) {
        try { await prevPromise; } catch (error) { /* ignore */ }
      }
      if (failed && allLoadPromise === promise) allLoadPromise = null;
      return loaded;
    })();

    allLoadPromise = promise;
    const cleanup = function () {
      toFetch.forEach(function (k) { allLoadInflightKeys.delete(k); });
      if (allLoadPromise === promise) allLoadPromise = null;
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  // 同步读取某首歌的均分（必须先 await loadAll()，否则可能拿到 0）
  function averageOf(songKey) {
    const entry = entryCache.get(normalizeSongKey(songKey));
    if (!entry || !entry.loaded || !Number(entry.count)) return 0;
    return Number(entry.average) || 0;
  }

  function countOf(songKey) {
    const entry = entryCache.get(normalizeSongKey(songKey));
    return entry && entry.loaded ? Number(entry.count) || 0 : 0;
  }

  function flush() {
    const pending = [];
    document.querySelectorAll('.song-item[data-rating-key][data-rating-visible]').forEach(function (el) {
      const songKey = songKeyOfCard(el);
      if (!songKey || el.dataset.ratingLoaded) return;
      el.dataset.ratingLoaded = '1';
      const entry = entryCache.get(songKey);
      if (entry && entry.loaded) { renderCard(el); return; }
      pending.push(songKey);
    });
    if (!pending.length) return;

    const byBucket = new Map();
    pending.forEach(function (songKey) {
      const bucket = ratingBucketOf(songKey);
      if (!byBucket.has(bucket)) byBucket.set(bucket, []);
      byBucket.get(bucket).push(songKey);
    });
    byBucket.forEach(function (keys) {
      for (let i = 0; i < keys.length; i += MAX_KEYS_PER_REQUEST) {
        const chunk = keys.slice(i, i + MAX_KEYS_PER_REQUEST);
        fetchKeys(chunk).catch(function () {
          chunk.forEach(function (songKey) {
            cacheEntry(songKey, { loaded: false, error: '平均分暂时读不到' });
            renderAllForKey(songKey);
          });
        });
      }
    });
  }

  function scheduleFlush() {
    if (flushScheduled) return;
    flushScheduled = true;
    const run = function () { flushScheduled = false; flush(); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  /* ---------- 提交评分 ---------- */

  function submitErrorText(status, payload) {
    const code = payload && payload.error ? String(payload.error) : '';
    if (status === 429) return '点得有点快，等一下再打分呀';
    if (code === 'cannot identify client ip' || code === 'invalid or missing rating visitor') {
      return '这次认不出你，换个网络再试试';
    }
    if (status === 507 || status === 413 || code === 'store is full') {
      return '评分存储空间已满，请稍后再试';
    }
    if ((status === 400 || status === 404) && (code === 'invalid key' || code === 'unknown song' || code === 'song not found' || status === 404)) {
      return '这首歌暂时不能评分';
    }
    return '打分没保存上，请再试一次';
  }

  // 仅对瞬态 CAS 冲突（409 busy/conflict）与临时 5xx（500/502/503/504）重试；
  // 4xx（含 400/403/404/413/429）与 507 立即返回不重试。
  function isRetryable(status, payload) {
    if (status === 409) {
      const code = payload && payload.error ? String(payload.error) : '';
      return code.indexOf('busy') >= 0 || code.indexOf('conflict') >= 0;
    }
    return status === 500 || status === 502 || status === 503 || status === 504;
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function putScoreOnce(songKey, score, confirmRemove) {
    const token = ratingVisitorToken();
    if (!token) return { ok: false, retryable: false, message: HINT_UNIDENTIFIED };
    let response;
    try {
      response = await fetchWithTimeout(API_BASE, {
        method: 'PUT',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', 'x-rating-visitor': token },
        body: JSON.stringify({ key: songKey, score: score, confirmRemove: confirmRemove === true }),
      });
    } catch (error) {
      const isTimeout = error && error.name === 'AbortError';
      return {
        ok: false,
        retryable: true,
        message: isTimeout ? '请求超时，打分没保存上' : '网络不太好，打分没保存上',
      };
    }
    let payload = null;
    try { payload = await response.json(); } catch (error) { payload = null; }
    if (!response.ok) {
      return { ok: false, retryable: isRetryable(response.status, payload), message: submitErrorText(response.status, payload) };
    }
    const average = payload && payload.average ? payload.average : {};
    return {
      ok: true,
      average: Number(average.average) || 0,
      count: Number(average.count) || 0,
      own: Number(payload && payload.own) || 0,
    };
  }

  async function putScore(songKey, score, confirmRemove) {
    let result = await putScoreOnce(songKey, score, confirmRemove);
    for (let attempt = 1; attempt <= MAX_SUBMIT_RETRIES && !result.ok && result.retryable; attempt++) {
      await delay(300 * attempt);
      result = await putScoreOnce(songKey, score, confirmRemove);
    }
    return result;
  }

  // 同一首歌的提交串行化：连着点星星时按顺序落库，不会互相覆盖。
  function applyScore(songKey, score, confirmRemove) {
    submitPendingCount.set(songKey, (submitPendingCount.get(songKey) || 0) + 1);
    cacheEntry(songKey, { pending: true, submitError: '' });
    renderAllForKey(songKey);
    const previous = submitQueue.get(songKey) || Promise.resolve();
    const run = function () { return putScore(songKey, score, confirmRemove); };
    const task = previous.then(run, run);
    submitQueue.set(songKey, task.catch(function () {}));
    return task.then(function (result) {
      const remaining = Math.max(0, (submitPendingCount.get(songKey) || 1) - 1);
      if (remaining === 0) submitPendingCount.delete(songKey);
      else submitPendingCount.set(songKey, remaining);
      if (result.ok) {
        cacheEntry(songKey, {
          average: result.average, count: result.count, own: result.own,
          loaded: true, pending: remaining > 0, error: '', submitError: '',
        });
      } else {
        // 提交错误单独记录在 submitError，不覆盖卡片全站均分与拉取错误字段
        cacheEntry(songKey, { pending: remaining > 0, submitError: result.message });
      }
      renderAllForKey(songKey);
      return result;
    });
  }

  function showToast(message) {
    if (!message) return;
    let box = document.getElementById('rating-toast');
    if (!box) {
      box = document.createElement('div');
      box.id = 'rating-toast';
      box.className = 'rating-toast';
      box.setAttribute('role', 'status');
      document.body.appendChild(box);
    }
    box.textContent = message;
    box.classList.add('is-show');
    clearTimeout(box._timer);
    box._timer = setTimeout(function () { box.classList.remove('is-show'); }, 2600);
  }

  /* ---------- 打分面板（弹窗） ---------- */

  function popoverMarkup() {
    return '<div class="rating-pop" role="dialog" aria-label="给这首歌打分">'
      + '<div class="rating-pop-head">'
      + '<span class="rating-pop-name" data-rating-title></span>'
      + '<button type="button" class="rating-pop-close" data-rating-close aria-label="关闭">×</button>'
      + '</div>'
      + '<div class="rating-pop-stars" data-rating-pop-stars></div>'
      + '<div class="rating-pop-row">'
      + '<span class="rating-pop-value" data-rating-pop-value></span>'
      + '<span class="rating-pop-avg" data-rating-pop-avg></span>'
      + '</div>'
      + '<div class="rating-pop-foot">'
      + '<span class="rating-pop-hint" data-rating-pop-hint>点星星打分，随时可改</span>'
      + '<button type="button" class="rating-pop-clear" data-rating-pop-clear>清除评分</button>'
      + '</div>'
      + '</div>';
  }

  function openPopover(anchor) {
    if (!anchor || !anchor.isConnected || offline) return;
    const songKey = songKeyOfCard(anchor);
    if (!songKey) return;
    let entry = entryCache.get(songKey);
    const needsFetch = !entry || !entry.loaded || !!entry.error;
    if (!entry) entry = cacheEntry(songKey, {});
    if (!canRate(entry)) return;
    if (needsFetch) {
      fetchKeys([songKey]).catch(function () {
        cacheEntry(songKey, { loaded: false, error: '平均分暂时读不到' });
        renderAllForKey(songKey);
      });
    }

    closePopover(true);
    const el = document.createElement('div');
    el.className = 'rating-pop-layer';
    el.innerHTML = popoverMarkup();
    document.body.appendChild(el);

    popover = {
      id: ++popoverSeq,
      submitToken: 0,
      el: el,
      anchor: anchor,
      songKey: songKey,
      preview: 0,
      busy: false,
      error: '',
      lastFocus: document.activeElement,
    };
    syncPopover();
    positionPopover();

    const current = Number(entry.own) || 0;
    const stars = el.querySelectorAll('.rating-pop-stars .rating-star.is-pick');
    const target = stars[current > 0 ? Math.floor((current - 1) / SCORE_PER_STAR) : 0];
    if (target && typeof target.focus === 'function') {
      try { target.focus({ preventScroll: true }); } catch (error) { target.focus(); }
    }
  }

  function syncPopover() {
    if (!popover) return;
    const el = popover.el;
    const entry = entryCache.get(popover.songKey) || cacheEntry(popover.songKey, {});
    const own = Number(entry.own) || 0;
    const shown = popover.preview || own;

    const title = el.querySelector('[data-rating-title]');
    if (title) title.textContent = songNameOfCard(popover.anchor) || popover.songKey;

    const starsWrap = el.querySelector('[data-rating-pop-stars]');
    if (starsWrap) {
      starsWrap.classList.toggle('is-busy', popover.busy);
      if (!popover.busy) paintStars(starsWrap, shown, true);
    }
    el.classList.toggle('is-busy', popover.busy);

    const value = el.querySelector('[data-rating-pop-value]');
    if (popover.error) value.textContent = popover.error;
    else if (popover.busy) value.textContent = HINT_SAVING;
    else if (shown > 0) value.textContent = shown + ' 分' + (own > 0 && shown === own ? '（当前）' : '');
    else value.textContent = '还没打分';

    const avg = el.querySelector('[data-rating-pop-avg]');
    const count = Number(entry.count) || 0;
    avg.textContent = count > 0
      ? '全站平均 ' + (Number(entry.average) || 0).toFixed(1) + ' 分 · ' + count + ' 人'
      : '还没有人打分';

    const clearBtn = el.querySelector('[data-rating-pop-clear]');
    if (clearBtn) clearBtn.hidden = own <= 0 || popover.busy;
    const hint = el.querySelector('[data-rating-pop-hint]');
    if (hint) hint.textContent = popover.error ? '再点一次试试' : '点星星打分，随时可改';
  }

  function positionPopover() {
    if (!popover) return;
    const anchor = popover.anchor && popover.anchor.isConnected
      ? popover.anchor
      : popoverAnchorOf(popover.songKey);
    if (!anchor) return;
    popover.anchor = anchor;
    const layer = popover.el;
    const rect = anchor.getBoundingClientRect();
    const box = layer.getBoundingClientRect();
    const width = box.width || 250;
    const height = box.height || 150;

    let left = rect.right - width;
    left = Math.max(POPOVER_MARGIN, Math.min(left, window.innerWidth - width - POPOVER_MARGIN));
    let top = rect.bottom + POPOVER_GAP;
    if (top + height > window.innerHeight - POPOVER_MARGIN && rect.top - height - POPOVER_GAP > POPOVER_MARGIN) {
      top = rect.top - height - POPOVER_GAP;
    }
    top = Math.max(POPOVER_MARGIN, Math.min(top, Math.max(POPOVER_MARGIN, window.innerHeight - height - POPOVER_MARGIN)));

    layer.style.width = width + 'px';
    layer.style.left = Math.round(left) + 'px';
    layer.style.top = Math.round(top) + 'px';
  }

  function closePopover(keepFocus) {
    if (!popover) return;
    const el = popover.el;
    const lastFocus = popover.lastFocus;
    popover = null;
    el.classList.remove('is-open');
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 160);
    if (keepFocus && lastFocus && typeof lastFocus.focus === 'function' && lastFocus.isConnected) {
      try { lastFocus.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    }
  }

  function popoverStarScore(node, event) {
    const rect = node.getBoundingClientRect();
    const onLeftHalf = event && typeof event.clientX === 'number'
      ? (event.clientX - rect.left) < rect.width / 2
      : true;
    return Number(onLeftHalf ? node.getAttribute('data-rating-half') : node.getAttribute('data-rating-full')) || 0;
  }

  function previewPopover(score) {
    if (!popover || popover.busy) return;
    if (popover.preview === score) return;
    popover.preview = score;
    syncPopover();
  }

  function keyboardStarScore(star) {
    const half = Number(star.getAttribute('data-rating-half')) || 0;
    const full = Number(star.getAttribute('data-rating-full')) || 0;
    if (popover && (popover.preview === half || popover.preview === full)) return popover.preview;
    return (popover && popover.preview > 0) ? popover.preview : full;
  }

  function submitFromPopover(score, confirmRemove) {
    if (!popover || popover.busy) return;
    const activePopover = popover;
    const token = ++activePopover.submitToken;
    const songKey = activePopover.songKey;
    activePopover.busy = true;
    activePopover.error = '';
    activePopover.preview = 0;
    syncPopover();
    applyScore(songKey, score, confirmRemove).then(function (result) {
      if (popover !== activePopover || activePopover.submitToken !== token) {
        if (result.ok) showToast(score > 0 ? '已记录 ' + score + ' 分' : '已清除评分');
        else if (result.message) showToast(result.message);
        return;
      }
      activePopover.busy = false;
      if (result.ok) {
        closePopover(true);
        showToast(score > 0 ? '已记录 ' + score + ' 分' : '已清除评分');
      } else {
        activePopover.error = result.message;
        syncPopover();
      }
    });
  }

  /* ---------- 交互 ---------- */

  // 找到「打分」按钮所属的评分容器：列表卡片或底部播放栏。
  function ratingContainerOf(node) {
    const root = node.closest('[data-rating-root]');
    if (!root) return null;
    return root.closest('[data-rating-key]');
  }

  function onClick(event) {
    const target = event.target;
    if (!target || !target.closest) return;

    // 1. 面板内部
    if (popover && popover.el.contains(target)) {
      const closeBtn = target.closest('[data-rating-close]');
      if (closeBtn) {
        event.preventDefault();
        event.stopPropagation();
        closePopover(true);
        return;
      }
      const clearBtn = target.closest('[data-rating-pop-clear]');
      if (clearBtn) {
        event.preventDefault();
        event.stopPropagation();
        submitFromPopover(0, true);
        return;
      }
      const star = target.closest('.rating-star.is-pick');
      if (star) {
        event.preventDefault();
        event.stopPropagation();
        const score = event.detail === 0 ? keyboardStarScore(star) : popoverStarScore(star, event);
        if (score) submitFromPopover(score, false);
        return;
      }
      if (target.closest('[data-rating-pop-stars]')) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }

    // 2. 点面板外面 = 关掉
    if (popover && !target.closest('[data-rating-open]')) {
      closePopover(true);
      return;
    }

    // 3. 「打分 / 改分」按钮：卡片上或者播放栏上
    const openBtn = target.closest('[data-rating-open]');
    if (!openBtn) return;
    const container = ratingContainerOf(openBtn);
    if (!container) return;
    event.preventDefault();
    event.stopPropagation();
    // 同一首歌在卡片和播放栏各有一个按钮，点哪个都切换同一个面板
    if (popover && popover.songKey === songKeyOfCard(container)) {
      closePopover(true);
      return;
    }
    openPopover(container);
  }

  // 悬停预览只在面板里用 rAF 合并，鼠标划过一排星星不会连续重排 DOM。
  let hoverFrame = 0;
  let hoverEvent = null;
  function onMouseMove(event) {
    if (!popover || popover.busy) return;
    const target = event.target;
    if (!target || !target.closest) return;
    const star = target.closest('.rating-pop-stars .rating-star.is-pick');
    if (!star) return;
    hoverEvent = { star: star, clientX: event.clientX };
    if (hoverFrame) return;
    hoverFrame = requestAnimationFrame(function () {
      hoverFrame = 0;
      const pending = hoverEvent;
      hoverEvent = null;
      if (!pending || !popover) return;
      previewPopover(popoverStarScore(pending.star, { clientX: pending.clientX }));
    });
  }

  function onMouseOut(event) {
    if (!popover) return;
    const from = event.target && event.target.closest ? event.target.closest('.rating-pop-stars') : null;
    if (!from) return;
    const to = event.relatedTarget && event.relatedTarget.closest
      ? event.relatedTarget.closest('.rating-pop-stars')
      : null;
    if (from === to) return;
    if (popover.preview) {
      popover.preview = 0;
      syncPopover();
    }
  }

  function onKeyDown(event) {
    if (!popover) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closePopover(true);
      return;
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const entry = entryCache.get(popover.songKey) || {};
      const current = popover.preview || Number(entry.own) || 0;
      const next = Math.max(1, Math.min(10, current + (event.key === 'ArrowRight' ? 1 : -1)));
      event.preventDefault();
      previewPopover(next);
      const stars = popover.el.querySelectorAll('.rating-pop-stars .rating-star.is-pick');
      const targetStar = stars[Math.floor((next - 1) / SCORE_PER_STAR)];
      if (targetStar && document.activeElement !== targetStar && typeof targetStar.focus === 'function') {
        try { targetStar.focus({ preventScroll: true }); } catch (error) { targetStar.focus(); }
      }
      return;
    }
    if ((event.key === 'Enter' || event.key === ' ') && !popover.busy) {
      const activeEl = document.activeElement;
      const star = activeEl && activeEl.closest ? activeEl.closest('.rating-pop-stars .rating-star.is-pick') : null;
      if (star && popover.el.contains(star)) {
        event.preventDefault();
        event.stopPropagation();
        const score = keyboardStarScore(star);
        if (score) submitFromPopover(score, false);
      }
    }
  }

  /* ---------- 扫描与初始化 ---------- */

  function observe(el) {
    if (tracked.has(el)) return;
    tracked.add(el);
    if (!('IntersectionObserver' in window)) {
      el.dataset.ratingVisible = '1';
      scheduleFlush();
      return;
    }
    if (!observer) {
      observer = new IntersectionObserver(function (entries) {
        let any = false;
        entries.forEach(function (item) {
          if (!item.isIntersecting) return;
          observer.unobserve(item.target);
          item.target.dataset.ratingVisible = '1';
          any = true;
        });
        if (any) scheduleFlush();
      }, { rootMargin: OBSERVER_ROOT_MARGIN });
    }
    observer.observe(el);
  }

  function scan() {
    document.querySelectorAll('.song-item[data-rating-key]').forEach(function (el) {
      ensureCard(el);
      observe(el);
    });
    syncPlayerRating();
    if (popover) {
      const anchor = popover.anchor && popover.anchor.isConnected
        ? popover.anchor
        : popoverAnchorOf(popover.songKey);
      if (!anchor) closePopover(false);
    }
    if (!offline) scheduleFlush();
  }

  // 播放栏里也放一份评分：数据键跟着当前播放的歌走，容器结构跟卡片完全一样。
  function syncPlayerRating() {
    const host = playerRatingEl();
    if (!host) return;
    const nameEl = document.getElementById('playerSongName');
    const name = nameEl ? String(nameEl.textContent || '').replace(/\s+/g, ' ').trim() : '';
    const key = name && name !== '未选择歌曲' ? name : '';

    if (songKeyOfCard(host) === key) {
      if (key) ensureCard(host);
      return;
    }

    // 换歌了：收起这一首的面板，避免把评分留到下一首头上
    if (popover && (!key || popover.songKey !== key)) closePopover(false);

    if (key) {
      host.setAttribute('data-rating-key', key);
      host.setAttribute('data-rating-name', name);
      // 播放栏用紧凑排版：不画「均分 / 我的」标签，也不写长提示
      host.setAttribute('data-rating-compact', '');
      // 播放栏只显示当前这一首，不需要等滚动，直接标成已加载
      host.dataset.ratingLoaded = '1';
      // 必须在 renderCard(host) 之前判断缓存，避免占位项写入后让拉取变成死代码
      const existing = entryCache.get(key);
      const needsFetch = !offline && (!existing || !existing.loaded || !!existing.error);
      const root = ratingRootOf(host);
      if (root) root.classList.remove('is-idle');
      renderCard(host);
      if (needsFetch) {
        fetchKeys([key]).catch(function () {
          cacheEntry(key, { loaded: false, error: '平均分暂时读不到' });
          renderAllForKey(key);
        });
      }
    } else {
      host.removeAttribute('data-rating-key');
      host.removeAttribute('data-rating-name');
      host.removeAttribute('data-rating-compact');
      host.innerHTML = playerIdleMarkup();
    }
  }

  function markOffline() {
    document.querySelectorAll('.song-item[data-rating-key]').forEach(function (el) {
      cacheEntry(songKeyOfCard(el), { loaded: true, pending: false, error: HINT_OFFLINE });
      ensureCard(el);
    });
  }

  function init() {
    document.addEventListener('click', onClick, true);
    document.addEventListener('mousemove', onMouseMove, true);
    document.addEventListener('mouseout', onMouseOut, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', positionPopover);
    window.addEventListener('scroll', positionPopover, true);

    if (offline) {
      markOffline();
      return;
    }

    window.addEventListener('online', function () {
      entryCache.forEach(function (entry, songKey) {
        if (entry && (entry.error || !entry.loaded)) {
          entryCache.set(songKey, Object.assign({}, entry, { loaded: false, error: '' }));
        }
      });
      allLoadPromise = null;
      allLoadInflightKeys.clear();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      tracked = new WeakSet();
      document.querySelectorAll('.song-item[data-rating-key]').forEach(function (el) {
        const songKey = songKeyOfCard(el);
        const entry = songKey ? entryCache.get(songKey) : null;
        if (!entry || !entry.loaded) {
          delete el.dataset.ratingLoaded;
          delete el.dataset.ratingVisible;
        }
      });
      const playerHost = playerRatingEl();
      if (playerHost) {
        const playerKey = songKeyOfCard(playerHost);
        const playerEntry = playerKey ? entryCache.get(playerKey) : null;
        if (playerKey && (!playerEntry || !playerEntry.loaded)) {
          renderCard(playerHost);
          fetchKeys([playerKey]).catch(function () {
            cacheEntry(playerKey, { loaded: false, error: '平均分暂时读不到' });
            renderAllForKey(playerKey);
          });
        }
      }
      scan();
    });

    const wrap = document.getElementById('songListWrap');
    if (wrap && 'MutationObserver' in window) {
      const mutation = new MutationObserver(function () { scan(); });
      mutation.observe(wrap, { childList: true });
    }

    // 播放栏：换歌时 app.js 只改 #playerSongName 的文字，这里跟着同步评分。
    const playerName = document.getElementById('playerSongName');
    if (playerName && 'MutationObserver' in window) {
      const playerObserver = new MutationObserver(function () { syncPlayerRating(); });
      playerObserver.observe(playerName, { childList: true, characterData: true, subtree: true });
    }
    const playerBar = document.getElementById('playerBar');
    if (playerBar && 'MutationObserver' in window) {
      const barObserver = new MutationObserver(function () { syncPlayerRating(); });
      barObserver.observe(playerBar, { attributes: true, attributeFilter: ['style'] });
    }

    scan();

    window.__XSL_RATING = {
      refresh: scan,
      entries: entryCache,
      applyPayload: applyPayload,
      paintStars: paintStars,
      starIconMarkup: starIconMarkup,
      ratingBucketOf: ratingBucketOf,
      syncPlayerRating: syncPlayerRating,
      loadAll: loadAll,
      averageOf: averageOf,
      countOf: countOf,
    };
    window.XSLRating = window.__XSL_RATING;
  }

  // file:// 离线预览时接口不可用，直接退回只读展示，避免一直转圈。
  offline = location.protocol === 'file:';
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
