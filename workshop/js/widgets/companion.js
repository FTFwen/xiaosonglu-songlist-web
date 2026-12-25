/**
 * workshop/js/widgets/companion.js
 * Suite 5: 静谧园艺少女桌宠与每日好运歌签
 * - 纯事件驱动（彻底废除 11s 自动蹦跳），静息温润停留
 * - 响应 xsl-todo-celebrate / xsl-live-online / xsl-skin-changed
 * - 点击翻牌「今日好运歌签」严格从 audioHub.getPlayableSongs() (456 首可播池) 抽取并支持一键播放
 */

import { audioHub } from '#core/audio-hub';
import { getShanghaiDateKey } from '#core/lunar-solar';
import { sanitizeHttpUrl } from '#core/url-safety';
import { showToast, announceStatus } from '#core/dialog-utils';

const SVG_NS = 'http://www.w3.org/2000/svg';
const LIVE_ROOM_URL = 'https://live.bilibili.com/1727071052';
const MAIN_SITE_ORIGIN = 'https://viridis.love/';

function createUseIcon(symbolId, className = 'icon-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${symbolId}`);
  svg.appendChild(use);
  return svg;
}

const FORTUNE_TIERS = [
  { rank: '大吉', title: '晨露初绽', note: '今日灵感顺滑，宜循环一首元气好歌 🌿' },
  { rank: '中吉', title: '林风微拂', note: '步履从容不迫，把小事一件件轻轻完成 🍃' },
  { rank: '上吉', title: '晴云闲步', note: '抬头看看窗外的光影，会有意想不到的小确幸 ☀️' },
  { rank: '小吉', title: '绿意绵长', note: '放慢半拍听首温柔旋律，给自己留一点留白 🎶' },
  { rank: '吉', title: '花房午后', note: '泡杯热茶，和绿绿一起安静待一会儿吧 🌼' },
];

const SKIN_WHISPERS = {
  midautumn: '桂香满院，今晚的月亮格外温柔 🌕',
  christmas: '松枝暖灯亮起啦，愿你冬日安暖 🎄',
  default: '回到林间晨露啦，抽一支今日好运歌签吧 🍃',
};

function getTimeOfDayGreeting(now = new Date()) {
  const hour = now.getHours();
  if (hour >= 5 && hour < 9) return '早安，今天想听什么歌？ ☀️';
  if (hour >= 9 && hour < 12) return '上午好，抽一支好运歌签提提神吧 🌿';
  if (hour >= 12 && hour < 14) return '午安，小憩片刻听首温柔旋律 🍃';
  if (hour >= 14 && hour < 18) return '午后微风，抽一首好运歌签吧 🌤';
  if (hour >= 18 && hour < 22) return '傍晚好，来首喜欢的歌放松一下 ✨';
  return '夜深了，来首治愈切片陪你 🌙';
}

function extractSongTags(song) {
  if (!song || typeof song !== 'object') return [];
  const tags = [];
  const pushClean = (val) => {
    const s = String(val || '').trim();
    if (s && !tags.includes(s)) tags.push(s);
  };
  pushClean(song.language);
  if (song.type) {
    const parts = String(song.type)
      .split(/[、,/／\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const part of parts.slice(0, 2)) pushClean(part);
  }
  return tags.slice(0, 3);
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Draw a fortune song strictly from audioHub's playable pool (456 songs).
 * @param {boolean} [dailyDeterministic=true]
 */
export async function drawFortuneSong(dailyDeterministic = true) {
  let pool = audioHub.getPlayableSongs ? audioHub.getPlayableSongs() : [];
  if (!pool || pool.length === 0) {
    await audioHub.loadCatalog();
    pool = audioHub.getPlayableSongs ? audioHub.getPlayableSongs() : [];
  }
  if (!pool || pool.length === 0) return null;

  const today = getShanghaiDateKey(new Date());
  const seed = dailyDeterministic ? hashString(`xsl-fortune-${today}`) : Math.floor(Math.random() * 0xffffffff);
  const song = pool[seed % pool.length];
  const tier = FORTUNE_TIERS[(seed >>> 3) % FORTUNE_TIERS.length];
  return { song, tier, date: today };
}

function createHeartSvg(className = 'icon-svg companion-heart-svg') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute(
    'd',
    'M12 20.4l-1.35-1.23C5.8 14.78 2.6 11.88 2.6 8.32 2.6 5.42 4.88 3.2 7.75 3.2c1.64 0 3.22.77 4.25 1.98A5.64 5.64 0 0 1 16.25 3.2c2.87 0 5.15 2.22 5.15 5.12 0 3.56-3.2 6.46-8.05 10.86L12 20.4z'
  );
  svg.appendChild(path);
  return svg;
}

function dispatchCompanionBurst(el, kind = 'sparkle') {
  if (!el || typeof el.getBoundingClientRect !== 'function' || typeof window === 'undefined' || typeof CustomEvent !== 'function') {
    return;
  }
  const rect = el.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;
  window.dispatchEvent(
    new CustomEvent('xsl-fx-burst', {
      detail: {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        kind,
      },
    })
  );
}

export function mount(containerEl) {
  let destroyed = false;
  let moodTimer = null;
  let greetingTimer = null;
  let focusRetryTimer = null;
  let isFlipped = false;
  let isDrawing = false;
  let currentFortune = null;
  let todayFortune = null;
  let currentReaction = '';

  const root = document.createElement('section');
  root.className = 'widget-companion';
  root.setAttribute('aria-label', '静谧桌宠与今日好运歌签');

  // Smooth flip/crossfade stage wrapping both faces (no hard [hidden] snap!)
  const flipStage = document.createElement('div');
  flipStage.className = 'companion-flip-stage';

  // Front face: Calm garden girl resting card
  const frontFace = document.createElement('div');
  frontFace.className = 'companion-face companion-front';
  frontFace.setAttribute('aria-hidden', 'false');

  // Positioning wrapper outside overflow:hidden circular avatar so badge sits cleanly unclipped
  const avatarStage = document.createElement('div');
  avatarStage.className = 'companion-avatar-stage';

  const avatarBtn = document.createElement('button');
  avatarBtn.type = 'button';
  avatarBtn.className = 'companion-avatar-btn';
  avatarBtn.setAttribute('aria-label', '翻开今日好运歌签');

  const avatarImg = document.createElement('img');
  avatarImg.className = 'companion-avatar-img';
  avatarImg.src = 'assets/xiaosonglu-logo.png';
  avatarImg.alt = '小松绿园艺少女';
  avatarImg.width = 72;
  avatarImg.height = 72;
  avatarImg.loading = 'lazy';
  avatarImg.decoding = 'async';

  avatarBtn.append(avatarImg);

  const badgeEl = document.createElement('span');
  badgeEl.className = 'companion-status-badge';
  badgeEl.hidden = true;

  avatarStage.append(avatarBtn, badgeEl);

  const bubbleEl = document.createElement('p');
  bubbleEl.className = 'companion-bubble';
  bubbleEl.textContent = getTimeOfDayGreeting();

  const liveLink = document.createElement('a');
  liveLink.className = 'companion-live-link btn-nowrap';
  liveLink.href = sanitizeHttpUrl(LIVE_ROOM_URL) || LIVE_ROOM_URL;
  liveLink.target = '_blank';
  liveLink.rel = 'noopener noreferrer';
  liveLink.append(document.createTextNode('前往直播间'), createUseIcon('icon-external'));
  liveLink.hidden = true;

  const frontCta = document.createElement('button');
  frontCta.type = 'button';
  frontCta.className = 'companion-draw-btn btn-nowrap';
  const frontCtaLabel = document.createElement('span');
  frontCtaLabel.textContent = '今日歌签';
  frontCta.append(createUseIcon('icon-sparkle'), frontCtaLabel);

  frontFace.append(avatarStage, bubbleEl, liveLink, frontCta);

  // Back face: Fortune song slip (managed via .is-flipped + aria-hidden/inert)
  const backFace = document.createElement('div');
  backFace.className = 'companion-face companion-back';
  backFace.setAttribute('aria-hidden', 'true');
  backFace.inert = true;

  const fortuneHeader = document.createElement('div');
  fortuneHeader.className = 'companion-fortune-header';

  const fortuneRank = document.createElement('span');
  fortuneRank.className = 'companion-fortune-rank';

  const headerActions = document.createElement('div');
  headerActions.className = 'companion-fortune-header-actions';

  const likeBtn = document.createElement('button');
  likeBtn.type = 'button';
  likeBtn.className = 'companion-like-btn';
  likeBtn.setAttribute('aria-pressed', 'false');
  likeBtn.setAttribute('aria-label', '红心收藏此签歌曲');
  likeBtn.title = '红心收藏';
  likeBtn.appendChild(createHeartSvg());

  const backCloseBtn = document.createElement('button');
  backCloseBtn.type = 'button';
  backCloseBtn.className = 'companion-back-btn btn-nowrap';
  backCloseBtn.textContent = '返回';
  backCloseBtn.setAttribute('aria-label', '合上今日好运歌签');

  headerActions.append(likeBtn, backCloseBtn);
  fortuneHeader.append(fortuneRank, headerActions);

  const songTitleEl = document.createElement('p');
  songTitleEl.className = 'companion-fortune-song';

  const songArtistEl = document.createElement('p');
  songArtistEl.className = 'companion-fortune-artist';

  const fortuneTagsEl = document.createElement('div');
  fortuneTagsEl.className = 'companion-fortune-tags';
  fortuneTagsEl.hidden = true;

  const fortuneNoteEl = document.createElement('p');
  fortuneNoteEl.className = 'companion-fortune-note hide-when-compact';

  const fortuneActions = document.createElement('div');
  fortuneActions.className = 'companion-fortune-actions';

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'companion-play-btn is-primary btn-nowrap';
  playBtn.append(createUseIcon('icon-play'), document.createTextNode('播放'));

  const redrawBtn = document.createElement('button');
  redrawBtn.type = 'button';
  redrawBtn.className = 'companion-redraw-btn btn-nowrap';
  redrawBtn.textContent = '重新抽签';

  const songLink = document.createElement('a');
  songLink.className = 'companion-song-link btn-nowrap';
  songLink.target = '_blank';
  songLink.rel = 'noopener noreferrer';
  songLink.textContent = '详情';

  fortuneActions.append(playBtn, redrawBtn, songLink);
  backFace.append(fortuneHeader, songTitleEl, songArtistEl, fortuneTagsEl, fortuneNoteEl, fortuneActions);

  flipStage.append(frontFace, backFace);
  root.append(flipStage);
  containerEl.replaceChildren(root);

  function clearFocusRetry() {
    if (focusRetryTimer !== null) {
      window.clearTimeout(focusRetryTimer);
      focusRetryTimer = null;
    }
  }

  function focusElementReliably(targetEl, shouldStillFocus) {
    clearFocusRetry();
    const attempt = () => {
      if (destroyed || !shouldStillFocus()) return true;
      targetEl.focus({ preventScroll: true });
      return document.activeElement === targetEl;
    };
    if (attempt()) return;
    requestAnimationFrame(() => {
      if (attempt()) return;
      requestAnimationFrame(() => {
        if (attempt()) return;
        focusRetryTimer = window.setTimeout(() => {
          focusRetryTimer = null;
          attempt();
        }, 60);
      });
    });
  }

  function syncFrontCtaLabel() {
    const today = getShanghaiDateKey(new Date());
    const hasToday = Boolean(todayFortune && todayFortune.date === today);
    frontCtaLabel.textContent = hasToday ? '查看今日签' : '今日歌签';
    avatarBtn.setAttribute('aria-label', hasToday ? '查看今日好运歌签' : '翻开今日好运歌签');
  }

  function syncLikeButtonState() {
    const song = currentFortune?.song || null;
    const liked = Boolean(song && typeof audioHub.isLiked === 'function' && audioHub.isLiked(song));
    likeBtn.classList.toggle('is-liked', liked);
    likeBtn.setAttribute('aria-pressed', String(liked));
    likeBtn.setAttribute('aria-label', liked ? '取消红心收藏' : '红心收藏此签歌曲');
    likeBtn.title = liked ? '已红心收藏（点击取消）' : '加入红心收藏';
  }

  function syncFaceAccessibility(flipped) {
    root.classList.toggle('is-flipped', flipped);
    flipStage.classList.toggle('is-flipped', flipped);
    frontFace.setAttribute('aria-hidden', String(flipped));
    backFace.setAttribute('aria-hidden', String(!flipped));
    frontFace.inert = flipped;
    backFace.inert = !flipped;
  }

  function setCalmState(message, reaction = '', durationMs = 0) {
    if (moodTimer !== null) {
      window.clearTimeout(moodTimer);
      moodTimer = null;
    }
    currentReaction = reaction;
    root.dataset.reaction = reaction || 'calm';
    bubbleEl.textContent = message;

    if (durationMs > 0) {
      moodTimer = window.setTimeout(() => {
        moodTimer = null;
        if (destroyed) return;
        currentReaction = '';
        root.dataset.reaction = 'calm';
        liveLink.hidden = true;
        badgeEl.hidden = true;
        bubbleEl.textContent = getTimeOfDayGreeting();
      }, durationMs);
    }
  }

  function refreshCalmGreeting() {
    if (destroyed || isFlipped || currentReaction) return;
    bubbleEl.textContent = getTimeOfDayGreeting();
    syncFrontCtaLabel();
  }

  function showFortuneFace(fortune, { focusPlay = true } = {}) {
    if (!fortune || !fortune.song) return;
    currentFortune = fortune;
    isFlipped = true;
    syncFaceAccessibility(true);

    const songName = fortune.song.display_song_name || fortune.song.song_name || '未知曲目';
    const artist = fortune.song.artist || '';
    fortuneRank.textContent = `${fortune.tier.rank} · ${fortune.tier.title}`;
    songTitleEl.textContent = `《${songName}》`;
    songArtistEl.textContent = artist || '小松绿现场翻唱';
    fortuneNoteEl.textContent = fortune.tier.note;

    const tags = extractSongTags(fortune.song);
    fortuneTagsEl.replaceChildren();
    if (tags.length > 0) {
      for (const tag of tags) {
        const chip = document.createElement('span');
        chip.className = 'companion-song-tag btn-nowrap';
        chip.textContent = tag;
        fortuneTagsEl.appendChild(chip);
      }
      fortuneTagsEl.hidden = false;
    } else {
      fortuneTagsEl.hidden = true;
    }

    const deepLink = sanitizeHttpUrl(`${MAIN_SITE_ORIGIN}?play=${encodeURIComponent(songName)}`);
    if (deepLink) {
      songLink.href = deepLink;
      songLink.hidden = false;
    } else {
      songLink.hidden = true;
    }

    syncLikeButtonState();
    syncFrontCtaLabel();

    if (focusPlay) {
      focusElementReliably(playBtn, () => isFlipped);
    }
  }

  function showFrontFace({ focusAvatar = false } = {}) {
    isFlipped = false;
    syncFaceAccessibility(false);
    syncFrontCtaLabel();
    if (focusAvatar) {
      focusElementReliably(avatarBtn, () => !isFlipped);
    }
  }

  async function handleDraw(dailyDeterministic, burstOriginEl = root) {
    if (isDrawing || destroyed) return;
    isDrawing = true;
    frontCta.setAttribute('aria-busy', 'true');
    redrawBtn.setAttribute('aria-busy', 'true');
    try {
      const fortune = await drawFortuneSong(dailyDeterministic);
      if (destroyed) return;
      if (!fortune) {
        showToast('曲库正在加载中，稍后再试一次吧 🌿');
        return;
      }
      if (dailyDeterministic || !todayFortune || todayFortune.date !== fortune.date) {
        todayFortune = fortune;
      }
      dispatchCompanionBurst(burstOriginEl || root, 'sparkle');
      showFortuneFace(fortune, { focusPlay: true });
      const name = fortune.song.display_song_name || fortune.song.song_name;
      announceStatus(`今日好运歌签：${fortune.tier.rank}，推荐曲目《${name}》`);
    } catch {
      if (!destroyed) showToast('抽签失败，请稍后重试');
    } finally {
      isDrawing = false;
      frontCta.removeAttribute('aria-busy');
      redrawBtn.removeAttribute('aria-busy');
    }
  }

  function handleOpenTodayFortune(originEl) {
    const today = getShanghaiDateKey(new Date());
    if (todayFortune && todayFortune.date === today) {
      showFortuneFace(todayFortune, { focusPlay: true });
      return;
    }
    handleDraw(true, originEl);
  }

  avatarBtn.addEventListener('click', () => handleOpenTodayFortune(avatarBtn));
  frontCta.addEventListener('click', () => handleOpenTodayFortune(frontCta));
  redrawBtn.addEventListener('click', () => handleDraw(false, redrawBtn));
  backCloseBtn.addEventListener('click', () => {
    showFrontFace({ focusAvatar: true });
  });

  likeBtn.addEventListener('click', () => {
    if (!currentFortune?.song) return;
    if (typeof audioHub.toggleLike === 'function') {
      const nowLiked = audioHub.toggleLike(currentFortune.song);
      if (nowLiked) {
        dispatchCompanionBurst(likeBtn, 'heart');
      }
      syncLikeButtonState();
      const name = currentFortune.song.display_song_name || currentFortune.song.song_name || '曲目';
      announceStatus(nowLiked ? `已加入红心收藏：${name}` : `已取消红心收藏：${name}`);
    }
  });

  playBtn.addEventListener('click', () => {
    if (!currentFortune?.song) return;
    audioHub.playSong(currentFortune.song);
    const name = currentFortune.song.display_song_name || currentFortune.song.song_name;
    showToast(`正在为你播放《${name}》🎶`);
  });

  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isFlipped) {
      e.preventDefault();
      e.stopPropagation();
      showFrontFace({ focusAvatar: true });
    }
  });

  function onDocumentKeydown(e) {
    if (destroyed || !isFlipped || e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.documentElement?.getAttribute('data-zen') === 'true') return;
    try {
      if (document.querySelector('dialog[open], :popover-open')) return;
    } catch {
      if (document.querySelector('dialog[open]')) return;
    }
    const active = document.activeElement;
    if (
      active &&
      !root.contains(active) &&
      (active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        active.isContentEditable)
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    showFrontFace({ focusAvatar: true });
  }

  // Event-driven listeners (NO periodic auto-bounce!)
  function onTodoCelebrate() {
    if (destroyed) return;
    if (isFlipped) showFrontFace();
    liveLink.hidden = true;
    badgeEl.textContent = '✨';
    badgeEl.hidden = false;
    setCalmState('今日待办全部清空啦！送你一朵小绿花 🌿', 'celebrate', 6000);
  }

  function onLiveOnline(e) {
    if (destroyed) return;
    if (isFlipped) showFrontFace();
    const title = e?.detail?.title ? `「${e.detail.title}」` : '';
    badgeEl.textContent = 'LIVE';
    badgeEl.hidden = false;
    liveLink.hidden = false;
    setCalmState(`绿绿正在直播中${title}！快去看看吧 🟢`, 'live', 0);
  }

  function onLiveOffline() {
    if (destroyed) return;
    if (currentReaction === 'live') {
      currentReaction = '';
      root.dataset.reaction = 'calm';
      badgeEl.hidden = true;
      liveLink.hidden = true;
      bubbleEl.textContent = getTimeOfDayGreeting();
    }
  }

  function onSkinChanged(e) {
    if (destroyed) return;
    const skin = e?.detail?.skin || document.documentElement.getAttribute('data-skin') || 'default';
    const msg = SKIN_WHISPERS[skin] || SKIN_WHISPERS.default;
    if (!isFlipped && currentReaction !== 'live') {
      badgeEl.hidden = true;
      liveLink.hidden = true;
      setCalmState(msg, 'skin', 5000);
    }
  }

  function stopGreetingTimer() {
    if (greetingTimer !== null) {
      window.clearInterval(greetingTimer);
      greetingTimer = null;
    }
  }

  function startGreetingTimer() {
    stopGreetingTimer();
    if (document.visibilityState === 'hidden') return;
    greetingTimer = window.setInterval(refreshCalmGreeting, 60 * 1000);
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      stopGreetingTimer();
    } else {
      refreshCalmGreeting();
      startGreetingTimer();
    }
  }

  const unsubAudio = audioHub.subscribe?.(() => {
    if (!destroyed && currentFortune?.song) {
      syncLikeButtonState();
    }
  });

  window.addEventListener('xsl-todo-celebrate', onTodoCelebrate);
  window.addEventListener('xsl-live-online', onLiveOnline);
  window.addEventListener('xsl-live-offline', onLiveOffline);
  window.addEventListener('xsl-skin-changed', onSkinChanged);
  document.addEventListener('keydown', onDocumentKeydown);
  document.addEventListener('visibilitychange', onVisibilityChange);
  startGreetingTimer();

  return {
    update() {
      syncLikeButtonState();
      syncFrontCtaLabel();
    },
    destroy() {
      destroyed = true;
      if (moodTimer !== null) {
        window.clearTimeout(moodTimer);
        moodTimer = null;
      }
      clearFocusRetry();
      stopGreetingTimer();
      unsubAudio?.();
      window.removeEventListener('xsl-todo-celebrate', onTodoCelebrate);
      window.removeEventListener('xsl-live-online', onLiveOnline);
      window.removeEventListener('xsl-live-offline', onLiveOffline);
      window.removeEventListener('xsl-skin-changed', onSkinChanged);
      document.removeEventListener('keydown', onDocumentKeydown);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      containerEl.replaceChildren();
    },
  };
}
