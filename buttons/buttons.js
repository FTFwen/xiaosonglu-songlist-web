// buttons.js - 小松绿按钮墙
// 数据：分类/按钮元数据存 localStorage；上传的音频字节存 IndexedDB
// 管理员登录后可编辑分类、上传音频、拖拽按钮改分类
(() => {
  'use strict';

  // ===== 存储 =====
  const LS_KEY = 'xsl:buttons:data';
  const IDB_NAME = 'xsl:buttons:audio';
  const IDB_STORE = 'audio';

  // 默认"其他"分类（删分类时的归入目标）
  const OTHER_CAT_ID = 'other';

  const DEFAULT_DATA = {
    cats: [
      { id: 'mdichang', name: '名场面' },
      { id: 'bdong', name: 'b动静' },
      { id: 'nangyang', name: '娘养' },
      { id: OTHER_CAT_ID, name: '其他' }
    ],
    buttons: []
  };

  function loadData() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    return JSON.parse(JSON.stringify(DEFAULT_DATA));
  }
  function saveData(data) {
    localStorage.setItem(LS_KEY, JSON.stringify(data));
    // 管理员已登录则同步到云端（写操作），否则仅本地缓存
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) return;
    fetch(`${API_BASE}/data`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'authorization': `Bearer ${token}` },
      body: JSON.stringify(data),
    }).then(r => {
      if (!r.ok) console.warn('[按钮墙] 云端保存失败:', r.status);
    }).catch(err => console.warn('[按钮墙] 云端保存失败:', err));
  }
  // 用一份新数据替换当前 data，并立即持久化（编辑"保存/回退"都用这个）
  function applyData(next) {
    data = JSON.parse(JSON.stringify(next));
    saveData(data);
  }

  // ===== 网络 API（R2 后端） =====
  const API_BASE = '/api';
  const TOKEN_KEY = 'xsl:buttons:token';
  function authHeaders(extra) {
    const h = Object.assign({}, extra || {});
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (token) h['authorization'] = `Bearer ${token}`;
    return h;
  }
  // 从云端拉取元数据；失败时抛出
  async function fetchMeta() {
    const res = await fetch(`${API_BASE}/data`);
    if (!res.ok) throw new Error('fetch meta failed: ' + res.status);
    return res.json();
  }
  // 启动时同步：拉云端 meta，成功则替换本地 data + renderWall；失败保底用本地缓存
  async function syncFromServer() {
    try {
      const meta = await fetchMeta();
      if (meta && Array.isArray(meta.cats) && Array.isArray(meta.buttons)) {
        applyData(meta);
      }
    } catch (e) {
      console.warn('[按钮墙] 云端拉取失败，使用本地缓存:', e);
    }
    renderWall();
  }

  // ===== IndexedDB 音频存储 =====
  let dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = e => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  async function idbGet(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result ? req.result.blob : null);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbDel(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ===== 状态 =====
  let data = loadData();
  let isAdmin = sessionStorage.getItem('xsl:buttons:authed') === '1';

  // ===== 分类排序 =====
  // 「其他」默认分类永远排最后，其余保持原序
  function orderedCats() {
    const cats = data.cats.slice();
    const idx = cats.findIndex(c => c.id === OTHER_CAT_ID);
    if (idx >= 0) {
      const [other] = cats.splice(idx, 1);
      cats.push(other);
    }
    return cats;
  }

  // ===== DOM =====
  const el = id => document.getElementById(id);
  const wall = el('wall');
  const adminPanel = el('adminPanel');
  const loginForm = el('loginForm');
  const adminBody = el('adminBody');
  const audioPlayer = el('audioPlayer');

  // ===== 渲染：垂直分组列表 =====
  function renderWall() {
    wall.innerHTML = '';
    orderedCats().forEach((cat, ci) => {
      const list = data.buttons.filter(b => b.cat === cat.id);
      const section = document.createElement('section');
      section.className = 'cat-section';
      section.dataset.cat = cat.id;

      // 编辑模式下：分类区块作为拖拽目标（磁贴拖到这里改分类）
      section.addEventListener('dragover', e => { if (editMode) { e.preventDefault(); section.classList.add('drop-target'); } });
      section.addEventListener('dragleave', () => section.classList.remove('drop-target'));
      section.addEventListener('drop', e => {
        e.preventDefault();
        section.classList.remove('drop-target');
        if (!editMode) return;
        const btnId = e.dataTransfer.getData('text/plain');
        if (!btnId) return;
        const btn = data.buttons.find(b => b.id === btnId);
        if (btn && btn.cat !== cat.id) {
          btn.cat = cat.id;
          saveData(data);
          renderWall();
          toast(`「${btn.name}」已移到「${cat.name}」`);
        }
      });

      const head = document.createElement('div');
      head.className = 'cat-head';
      head.innerHTML = `
        <div class="cat-badge">${ci + 1}</div>
        <div class="cat-title">${esc(cat.name)}</div>
        <div class="cat-count">${list.length} 条</div>
      `;
      section.appendChild(head);

      const listWrap = document.createElement('div');
      listWrap.className = 'btn-list';
      if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'empty-hint';
        empty.textContent = '这个分类还没有按钮～';
        listWrap.appendChild(empty);
      } else {
        list.forEach((btn, bi) => {
          const card = document.createElement('button');
          card.className = 'sound-btn';
          card.dataset.btnId = btn.id;
          card.innerHTML = `
            <div class="sb-main">
              <div class="sb-name">${esc(btn.name)}</div>
              ${btn.desc ? `<div class="sb-desc">${esc(btn.desc)}</div>` : ''}
              <div class="sb-dur">${fmtDur(btn.duration)}</div>
            </div>
            <span class="sb-del" data-del-item="${btn.id}" title="删除" style="display:none;"><svg class="icon" aria-hidden="true"><use href="#icon-close"></use></svg></span>
          `;
          card.addEventListener('click', e => {
            if (e.target.closest('.sb-del')) return; // 点删除交给删除处理
            if (editMode) {
              openEditPopup(btn.id); // 编辑模式下点击 → 弹窗编辑标题/副标题
            } else {
              playSound(btn, card);
            }
          });
          // 删除按钮
          card.querySelector('[data-del-item]').addEventListener('click', () => {
            if (!editMode) return;
            if (!confirm(`删除「${btn.name}」？`)) return;
            data.buttons = data.buttons.filter(b => b.id !== btn.id);
            saveData(data);
            renderWall();
            toast('已删除'); // blob 留到"保存并退出"时统一清理，保证"不保存"能完整回退
          });
          // 编辑模式下磁贴可拖拽（改分类）
          card.draggable = editMode;
          card.addEventListener('dragstart', e => {
            if (!editMode) return;
            e.dataTransfer.setData('text/plain', btn.id);
            card.classList.add('drag-src');
          });
          card.addEventListener('dragend', () => card.classList.remove('drag-src'));
          listWrap.appendChild(card);
        });
      }
      section.appendChild(listWrap);
      wall.appendChild(section);
    });
  }

  // ===== 播放音效 + 顶部播放条 =====
  let currentBtn = null; // 当前播放的按钮（主播放条）
  let playMode = 'once';  // once(播放一次/默认) | sequence(顺序=按分类连播) | single(单曲循环)
  let overlayOn = false;  // 重叠播放开关（开时点击磁帖叠加播放多个音频）
  let playQueue = [];     // 顺序播放队列（class 里按序连播）
  let overlayAudios = []; // 重叠播放时正在叠加播放的 Audio 实例
  let editMode = false;     // 是否编辑模式（管理员）
  let editSnapshot = null;  // 进入编辑模式时的数据快照，用于"不保存并退出"回退
  const playerBar = el('playerBar');
  const pbName = el('pbName');
  const pbPlay = el('pbPlayBtn');
  const pbStop = el('pbStopBtn');
  const pbMode = el('pbModeBtn');
  const pbOverlay = el('pbOverlayBtn');
  const pbRandom = el('pbRandomBtn');
  const pbProgress = el('pbProgress');
  const pbTime = el('pbTime');
  const pbVolume = el('pbVolume');

  function fmtSec(s) {
    if (!Number.isFinite(s) || s < 0) s = 0;
    return s.toFixed(1);
  }

  // 按钮时长显示：如 "1.0s"，无时长则空白
  function fmtDur(d) {
    if (d == null || !Number.isFinite(d) || d <= 0) return '';
    return `${d.toFixed(1)}s`;
  }

  // 生成 Ant Design 线性图标（与主站一致，跟随 currentColor）
  function ico(id) {
    return `<svg class="icon" aria-hidden="true"><use href="#icon-${id}"></use></svg>`;
  }

  let renderedPlaying = null;
  let renderedProgress = '';
  let renderedTime = '';

  function updatePlayerStateUI(force = false) {
    const playing = !audioPlayer.paused && !audioPlayer.ended;
    if (!force && renderedPlaying === playing) return;
    renderedPlaying = playing;
    pbPlay.innerHTML = playing ? ico('pause') : ico('caret-right');
  }

  function updatePlayerProgressUI(force = false) {
    const dur = audioPlayer.duration || 0;
    const cur = audioPlayer.currentTime || 0;
    const ratio = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    const progress = ratio.toFixed(4);
    const time = `${fmtSec(cur)} / ${fmtSec(dur)}s`;
    if (force || renderedProgress !== progress) {
      renderedProgress = progress;
      pbProgress.style.transform = `scaleX(${progress})`;
    }
    if (force || renderedTime !== time) {
      renderedTime = time;
      pbTime.textContent = time;
    }
  }

  function updatePlayerUI(force = false) {
    updatePlayerStateUI(force);
    updatePlayerProgressUI(force);
  }

  // 加载态：时间栏显示“加载中…”，播放卡标题脉动
  function setPlayerLoading(on) {
    playerBar.classList.toggle('audio-loading', !!on);
    if (on) { renderedTime = ''; pbTime.textContent = '加载中…'; }
    else updatePlayerProgressUI(true);
  }

  function showPlayer(btn) {
    currentBtn = btn;
    pbName.textContent = btn.name; // 只显示标题（按键+时长的风格）
    renderModeBtn();
    updatePlayerUI();
    // 控制条目高亮
    document.querySelectorAll('.sound-btn.playing').forEach(c => c.classList.remove('playing'));
    const activeCard = [...document.querySelectorAll('.sound-btn')].find(c => c.querySelector('.sb-name') && c.querySelector('.sb-name').textContent === btn.name);
    if (activeCard) activeCard.classList.add('playing');
  }

  function hidePlayer() {
    currentBtn = null;
    audioPlayer.pause();
    audioPlayer.removeAttribute('src');
    audioPlayer.load();
    setPlayerLoading(false);
    document.querySelectorAll('.sound-btn.playing').forEach(c => c.classList.remove('playing'));
  }

  function renderModeBtn() {
    const meta = playMode === 'single' ? { icon: 'retweet', label: '单曲循环', next: 'sequence' }
      : playMode === 'sequence' ? { icon: 'sync', label: '顺序播放', next: 'single' }
      : { icon: '', label: '播放一次', next: 'sequence' };
    // 播放一次图标用 →；手机端同时显示模式名称，提高控制辨识度。
    const modeIcon = meta.icon ? ico(meta.icon) : '<span class="mode-once">→</span>';
    const shortLabel = playMode === 'once' ? '一次' : playMode === 'sequence' ? '顺序' : '单曲';
    pbMode.innerHTML = `${modeIcon}<span class="pc-mode-label">${shortLabel}</span>`;
    pbMode.classList.toggle('single', playMode === 'single');
    pbMode.title = `播放模式：${meta.label}，点击切换`;
  }
  function renderOverlayBtn() {
    pbOverlay.classList.toggle('single', overlayOn);
    pbOverlay.title = `重叠播放：${overlayOn ? '开' : '关'}（开=点击磁帖可同时播放多个音频）`;
    // 图标用 HTML 里的绿色音符 🎵，这里只切换 class/title
  }
  function claimButtonsAudio() {
    window.dispatchEvent(new CustomEvent('xsl:audio-claim', { detail: { source: 'buttons' } }));
  }

  // 重叠播放时用于叠加播放的 Audio 实例
  function makeOverlayAudio(url, btn) {
    claimButtonsAudio();
    const a = new Audio(url);
    a.volume = 1;
    // 每个叠加音频按自己的时长播放；单曲循环时各自重播
    a.addEventListener('ended', () => {
      if (overlayOn && playMode === 'single') {
        a.currentTime = 0; a.play().catch(() => {});
      } else {
        overlayAudios = overlayAudios.filter(x => x !== a);
      }
    });
    a.play().catch(() => {});
    overlayAudios.push(a);
    return a;
  }
  // 停止所有（主播放器 + 重叠叠加的）
  function stopAllAudio() {
    audioPlayer.pause();
    audioPlayer.currentTime = 0;
    audioPlayer.removeAttribute('src');
    audioPlayer.load();
    overlayAudios.forEach(a => { try { a.pause(); a.currentTime = 0; } catch (e) {} });
    overlayAudios = [];
    playQueue = [];
    document.querySelectorAll('.sound-btn.playing').forEach(c => c.classList.remove('playing'));
    currentBtn = null;
    pbName.textContent = '还没有播放声音';
    renderedProgress = '';
    renderedTime = '';
    pbProgress.style.transform = 'scaleX(0)';
    pbTime.textContent = '0.0 / 0.0s';
    setPlayerLoading(false);
    updatePlayerUI(true);
    window.dispatchEvent(new CustomEvent('xsl:stop-all-audio', { detail: { source: 'buttons' } }));
  }

  // 顺序播放：找当前按钮在它所属分类里的下一个有音频的磁帖
  function getNextInCategory(btn) {
    if (!btn) return null;
    const cat = btn.cat;
    const list = (data.cats || []).find(c => c.id === cat) ? data.buttons.filter(b => b.cat === cat && b.audio && !b.idb) : [];
    if (list.length < 2) return null;
    const idx = list.findIndex(b => b.id === btn.id);
    if (idx < 0) return null;
    return list[(idx + 1) % list.length];
  }

  // 随机播放：从所有有音频的按钮里随机挑一个
  function playRandom() {
    const candidates = data.buttons.filter(b => b.audio && !b.idb);
    if (!candidates.length) {
      toast('没有可随机播放的音频');
      return;
    }
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    playSound(pick, null);
    toast(`随机：${pick.name}`);
  }

  function playSound(btn, card) {
    const src = btn.audio;
    const onFail = err => {
      // AbortError = 新的加载请求打断了旧请求（快速连点/切歌），不是真正的播放失败
      if (err && err.name === 'AbortError') return;
      console.warn('[按钮墙] 播放失败:', err);
      toast('音频播放失败');
      setPlayerLoading(false);
    };
    const resumeMain = () => { if (audioPlayer.readyState >= 1) audioPlayer.currentTime = 0; audioPlayer.play().then(() => showPlayer(btn)).catch(onFail); };
    const srcUrl = btn.idb ? null : src; // idb 需先取 blob
    // 重叠播放开：点击磁帖叠加播放（每个按钮一个独立 Audio，可同时响）
    if (overlayOn) {
      const playOverlay = url => {
        if (!url) { toast(`「${btn.name}」还没有音频`); return; }
        claimButtonsAudio();
        const a = new Audio(url); a.volume = 1;
        a.addEventListener('ended', () => {
          if (overlayOn && playMode === 'single') { a.currentTime = 0; a.play().catch(() => {}); }
          else { overlayAudios = overlayAudios.filter(x => x !== a); }
        });
        a.play().then(() => {
          currentBtn = btn;
          // 高亮当前点击的磁帖（叠加时不互斥）
          const activeCard = [...document.querySelectorAll('.sound-btn')].find(c => c.querySelector('.sb-name') && c.querySelector('.sb-name').textContent === btn.name);
          if (activeCard) activeCard.classList.add('playing');
          showPlayer(btn);
        }).catch(err => { if (err && err.name === 'AbortError') return; onFail(err); });
        overlayAudios.push(a);
      };
      if (btn.idb) {
        idbGet(btn.id).then(blob => { if (blob) playOverlay(URL.createObjectURL(blob)); else toast('音频文件丢失，请重新上传'); }).catch(() => toast('读取音频失败'));
      } else {
        playOverlay(src);
      }
      return;
    }
    // 非重叠：使用主播放器
    const resume = () => {
      claimButtonsAudio();
      if (audioPlayer.readyState >= 1) audioPlayer.currentTime = 0;
      audioPlayer.play().then(() => showPlayer(btn)).catch(onFail);
    };
    if (btn.idb) {
      currentBtn = btn;
      setPlayerLoading(true);
      idbGet(btn.id).then(blob => {
        if (blob) { const url = URL.createObjectURL(blob); audioPlayer.src = url; resume(); }
        else { toast('音频文件丢失，请重新上传'); setPlayerLoading(false); }
      }).catch(() => { toast('读取音频失败'); setPlayerLoading(false); });
      return;
    }
    if (!src) { toast(`「${btn.name}」还没有音频`); return; }
    currentBtn = btn;
    showPlayer(btn);
    // 同一个音频还在加载中：不要重设 src（会重启下载并打断上一次 play），只保持加载态
    const loadingSame = audioPlayer.networkState === HTMLMediaElement.NETWORK_LOADING
      && audioPlayer.currentSrc && audioPlayer.currentSrc.endsWith(src);
    if (loadingSame) { setPlayerLoading(true); return; }
    setPlayerLoading(true);
    audioPlayer.src = src;
    resume();
  }

  // 播放条事件
  pbPlay.addEventListener('click', () => {
    if (audioPlayer.paused) {
      claimButtonsAudio();
      audioPlayer.play().catch(() => {});
    } else audioPlayer.pause();
  });
  pbStop.addEventListener('click', stopAllAudio);
  // 播放模式三态：播放一次 → 顺序 → 单曲循环 → 播放一次
  pbMode.addEventListener('click', () => {
    playMode = playMode === 'once' ? 'sequence' : playMode === 'sequence' ? 'single' : 'once';
    renderModeBtn();
    const label = playMode === 'once' ? '播放一次' : playMode === 'sequence' ? '顺序播放' : '单曲循环';
    toast(`已切换：${label}`);
  });
  // 重叠播放开关
  pbOverlay.addEventListener('click', () => {
    overlayOn = !overlayOn;
    renderOverlayBtn();
    toast(overlayOn ? '已开启：重叠播放（点击按钮可同时播放）' : '已关闭：重叠播放');
  });
  pbRandom.addEventListener('click', playRandom);
  pbVolume.addEventListener('input', () => {
    audioPlayer.volume = Number(pbVolume.value) / 100;
  });
  audioPlayer.addEventListener('timeupdate', () => updatePlayerProgressUI());
  // 加载态随媒体事件自动切换（缓冲中→加载中；可播/正在播→恢复时间显示）
  audioPlayer.addEventListener('waiting', () => { if (audioPlayer.currentSrc) setPlayerLoading(true); });
  audioPlayer.addEventListener('canplay', () => setPlayerLoading(false));
  audioPlayer.addEventListener('playing', () => setPlayerLoading(false));
  audioPlayer.addEventListener('error', () => { if (audioPlayer.error) setPlayerLoading(false); });
  audioPlayer.addEventListener('loadedmetadata', () => {
    updatePlayerProgressUI(true);
    // 记录当前按钮时长，只更新对应磁贴，避免播放途中重建整面按钮墙。
    const dur = audioPlayer.duration;
    if (currentBtn && Number.isFinite(dur) && dur > 0) {
      const rounded = Math.round(dur * 10) / 10;
      if (currentBtn.duration !== rounded) {
        currentBtn.duration = rounded;
        saveData(data);
        const card = [...wall.querySelectorAll('.sound-btn')]
          .find(node => node.dataset.btnId === String(currentBtn.id));
        const durationEl = card && card.querySelector('.sb-dur');
        if (durationEl) durationEl.textContent = fmtDur(rounded);
      }
    }
  });
  audioPlayer.addEventListener('play', () => {
    claimButtonsAudio();
    updatePlayerStateUI();
  });
  audioPlayer.addEventListener('pause', () => updatePlayerStateUI());
  window.addEventListener('xsl:audio-claim', event => {
    if (event && event.detail && event.detail.source === 'buttons') return;
    if (!audioPlayer.paused) audioPlayer.pause();
    if (overlayAudios.length) {
      overlayAudios.forEach(a => { try { a.pause(); a.currentTime = 0; } catch (e) {} });
      overlayAudios = [];
    }
    document.querySelectorAll('.sound-btn.playing').forEach(c => c.classList.remove('playing'));
    updatePlayerStateUI();
  });
  audioPlayer.addEventListener('ended', () => {
    updatePlayerUI(true);
    document.querySelectorAll('.sound-btn.playing').forEach(c => c.classList.remove('playing'));
    // 单曲循环：重播当前；顺序：播当前分类的下一个；播放一次：停止
    if (playMode === 'single' && currentBtn) {
      audioPlayer.currentTime = 0;
      audioPlayer.play().catch(() => {});
    } else if (playMode === 'sequence' && currentBtn) {
      const next = getNextInCategory(currentBtn);
      if (next) playSound(next, null);
    } else {
      // 播放一次：停止（主播放器保持暂停，清除高亮即结束）
    }
  });
  audioPlayer.volume = 1; // 默认音量
  renderModeBtn();  // 初始：播放模式图标（默认播放一次 →）
  renderOverlayBtn(); // 初始：重叠播放关

  // ===== 轻提示 =====
  let toastTimer = null;
  function toast(msg) {
    if (!window.__toastEl) {
      const d = document.createElement('div');
      d.id = '__toast';
      d.style.cssText = 'position:fixed;left:50%;bottom:calc(96px + env(safe-area-inset-bottom));transform:translateX(-50%);background:rgba(61,70,48,.92);color:#fff;padding:9px 16px;border-radius:999px;font-size:13px;z-index:9999;opacity:0;transition:opacity .25s;pointer-events:none;';
      document.body.appendChild(d);
      window.__toastEl = d;
    }
    const d = window.__toastEl;
    d.textContent = msg;
    d.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { d.style.opacity = '0'; }, 1600);
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  }

  // ===== 管理员 =====
  function openAdmin() {
    adminPanel.classList.add('show');
    if (isAdmin) enterAdminMode();
    else showLogin();
  }
  function closeAdmin() { adminPanel.classList.remove('show'); }
  function showLogin() {
    loginForm.style.display = 'flex';
    adminBody.style.display = 'none';
    el('adminCardTitle').textContent = '管理员登录';
    el('loginUser').value = '';
    el('loginPass').value = '';
    el('authErr').textContent = '';
  }
  function enterAdminMode() {
    loginForm.style.display = 'none';
    adminBody.style.display = 'block';
    el('adminCardTitle').textContent = '按钮墙管理后台';
    renderCatAdmin();
    fillCatSelect();
    toggleMigrateBtn();
  }

  async function doLogin() {
    const user = el('loginUser').value.trim();
    const pass = el('loginPass').value;
    // 先尝试云端换取 token（写操作鉴权）；云端不可用时回退本地比对
    try {
      const res = await fetch(`${API_BASE}/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ user, pass }),
      });
      if (!res.ok) throw new Error('login failed: ' + res.status);
      const j = await res.json();
      if (j.ok && j.token) {
        sessionStorage.setItem('xsl:buttons:authed', '1');
        sessionStorage.setItem(TOKEN_KEY, j.token);
        isAdmin = true;
        enterAdminMode();
        updateAdminUI();
        toast('登录成功');
        return;
      }
      throw new Error('bad login response');
    } catch (e) {
      // Never fall back to a client-side password list: it would expose write access
      // to anyone who can read the static bundle. Configure Pages Secrets instead.
      console.warn('[按钮墙] 云端登录不可用:', e);
      el('authErr').textContent = '云端登录暂不可用，请稍后重试';
    }
  }

  function logout() {
    isAdmin = false;
    sessionStorage.removeItem('xsl:buttons:authed');
    sessionStorage.removeItem(TOKEN_KEY);
    showLogin();
    exitEditMode(false); // 退出编辑模式
    updateAdminUI();
    toast('已退出登录');
  }

  // 登录态 UI：显示右下角编辑模式入口
  function updateAdminUI() {
    const float = el('editFloat');
    if (isAdmin) float.style.display = 'flex';
    else float.style.display = 'none';
    renderEditButtons();
  }

  // ===== 编辑模式（管理员主界面） =====
  function renderEditButtons() {
    if (!isAdmin) return;
    el('editModeBtn').style.display = editMode ? 'none' : '';
    el('editSaveBtn').style.display = editMode ? '' : 'none';
    el('editCancelBtn').style.display = editMode ? '' : 'none';
    el('editModeBtn').textContent = editMode ? '' : '✏️ 编辑模式';
  }

  function enterEditMode() {
    if (!isAdmin) return;
    editMode = true;
    // 深拷贝，作为"不保存并退出"的回退基线
    editSnapshot = JSON.parse(JSON.stringify(data));
    document.body.classList.add('editing');
    closeAdmin();
    renderWall();
    renderEditButtons();
    toast('编辑模式：拖动磁贴改分类，点磁贴改标题/副标题，右上角✕删除');
  }

  function exitEditMode(save) {
    if (save) {
      // 保存：先清理被删除磁贴的云端音频，只保留当前 data 里存在的
      const curIds = new Set(data.buttons.map(b => b.id));
      (editSnapshot ? editSnapshot.buttons : []).forEach(b => {
        if (!curIds.has(b.id)) deleteRemoteAudio(b.id);
      });
      applyData(data);
      toast('已保存');
    } else {
      // 不保存：回退到进编辑模式之前的状态，覆盖编辑期间写入的数据
      applyData(editSnapshot || loadData());
      toast('已撤销修改');
    }
    editMode = false;
    editSnapshot = null;
    document.body.classList.remove('editing');
    renderWall();
    renderEditButtons();
  }

  // 删除云端音频 blob（管理员 token）
  function deleteRemoteAudio(id) {
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) return; // 离线模式，无云端可删
    fetch(`${API_BASE}/audio/${id}`, {
      method: 'DELETE',
      headers: { 'authorization': `Bearer ${token}` },
    }).catch(() => {});
  }

  // 是否有"仍存在本机 IndexedDB、尚未上云"的旧音频（供迁移按钮显示）
  function hasLocalAudio() {
    return data.buttons.some(b => b.idb);
  }

  // 把本地 IndexedDB 旧音频逐一上传 R2，并更新 meta（写操作需 token）
  async function migrateLocalAudio() {
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) { toast('请先以管理员登录'); return; }
    const pending = data.buttons.filter(b => b.idb && !b.audio);
    if (!pending.length) { toast('没有需要迁移的本地音频'); return; }
    let done = 0, fail = 0;
    for (const b of pending) {
      try {
        const blob = await idbGet(b.id);
        if (!blob) throw new Error('local blob missing');
        const url = `${API_BASE}/audio/${b.id}`;
        const res = await fetch(url, {
          method: 'PUT',
          headers: authHeaders({ 'content-type': blob.type || 'audio/mpeg' }),
          body: blob,
        });
        if (!res.ok) throw new Error('upload failed: ' + res.status);
        b.audio = url;
        b.idb = false;
        done++;
      } catch (err) {
        console.error('[按钮墙] 迁移失败:', b.name, err);
        fail++;
      }
    }
    if (done) { applyData(data); }
    renderWall();
    renderCatAdmin(); // 可能影响分类内条数
    toggleMigrateBtn();
    toast(done > 0 ? `已迁移 ${done} 个音频上云${fail ? `，失败 ${fail} 个` : ''}` : `迁移失败（${fail} 个）。请检查网络`);
  }

  // 根据当前数据 + 登录态，决定是否显示"迁移上云"按钮
  function toggleMigrateBtn() {
    const btn = el('migrateBtn');
    if (!btn) return;
    btn.style.display = (isAdmin && hasLocalAudio()) ? '' : 'none';
  }

  // 编辑弹窗：同时编辑标题 + 副标题
  let editingBtnId = null;
  function openEditPopup(btnId) {
    const btn = data.buttons.find(b => b.id === btnId);
    if (!btn) return;
    editingBtnId = btnId;
    el('editNameInput').value = btn.name || '';
    el('editDescInput').value = btn.desc || '';
    el('editPopup').style.display = 'flex';
    el('editNameInput').focus();
  }

  function closeEditPopup() {
    el('editPopup').style.display = 'none';
    editingBtnId = null;
  }

  function confirmEditPopup() {
    if (!editingBtnId) return;
    const btn = data.buttons.find(b => b.id === editingBtnId);
    if (btn) {
      const name = el('editNameInput').value.trim();
      if (!name) { toast('主标题不能为空'); return; }
      btn.name = name;
      btn.desc = el('editDescInput').value.trim();
      saveData(data);
      renderWall();
    }
    closeEditPopup();
    toast('已更新');
  }

  // ===== 分类管理 =====
  // 后台分类条目的拖拽排序：「其他」恒在最后且不可拖动
  let catDragSrc = null; // 正在拖动的分类 id

  function renderCatAdmin() {
    const list = el('catAdminList');
    list.innerHTML = '';
    const cats = orderedCats();
    cats.forEach((cat, ci) => {
      const isOther = cat.id === OTHER_CAT_ID;
      const item = document.createElement('div');
      item.className = 'admin-item cat-admin-item';
      item.dataset.cat = cat.id;
      if (isOther) item.classList.add('cat-last');
      // 「其他」不可拖动；其余可拖
      const dragHandle = isOther
        ? '<span class="cat-drag-handle disabled" title="默认分类固定最后"><svg class="icon" aria-hidden="true"><use href="#icon-grip"></use></svg></span>'
        : '<span class="cat-drag-handle" title="拖动调整分类顺序" draggable="true"><svg class="icon" aria-hidden="true"><use href="#icon-grip"></use></svg></span>';
      item.innerHTML = `
        ${dragHandle}
        <span class="nm">${esc(cat.name)}</span>
        <span class="grow"></span>
        ${isOther ? '<span class="ds">默认</span>' : `<button class="btn-x danger" data-del-cat="${cat.id}">删除</button>`}
      `;

      // 删除分类
      const delBtn = item.querySelector('[data-del-cat]');
      if (delBtn) delBtn.addEventListener('click', () => {
        // 删除分类后，其按钮自动归入"其他"
        let moved = 0;
        data.buttons.forEach(b => { if (b.cat === cat.id) { b.cat = OTHER_CAT_ID; moved++; } });
        data.cats = data.cats.filter(c => c.id !== cat.id);
        // 确保"其他"存在
        if (!data.cats.some(c => c.id === OTHER_CAT_ID)) data.cats.push({ id: OTHER_CAT_ID, name: '其他' });
        saveData(data);
        renderWall(); renderCatAdmin(); fillCatSelect();
        toast(moved ? `分类已删除，${moved} 个按钮归入「其他」` : '分类已删除');
      });

      // 拖拽排序（仅非「其他」分类）
      const handle = item.querySelector('.cat-drag-handle');
      if (handle && !isOther) {
        handle.addEventListener('dragstart', e => {
          catDragSrc = cat.id;
          item.classList.add('dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', cat.id);
        });
        handle.addEventListener('dragend', () => {
          item.classList.remove('dragging');
          catDragSrc = null;
        });
      }

      // 作为落点：拖到另一个分类条目上 → 重新排序
      item.addEventListener('dragover', e => { if (catDragSrc && !isOther) { e.preventDefault(); item.classList.add('drop-over'); } });
      item.addEventListener('dragleave', () => item.classList.remove('drop-over'));
      item.addEventListener('drop', e => {
        e.preventDefault();
        item.classList.remove('drop-over');
        if (!catDragSrc || catDragSrc === cat.id || isOther) return;
        reorderCat(catDragSrc, cat.id);
        catDragSrc = null;
        saveData(data);
        renderWall(); renderCatAdmin(); fillCatSelect();
        toast('分类顺序已更新');
      });

      list.appendChild(item);
    });
  }

  // 把 fromId 分类移动到 toId 分类的位置（toId 之前），「其他」始终固定末尾
  function reorderCat(fromId, toId) {
    const other = data.cats.find(c => c.id === OTHER_CAT_ID);
    const rest = data.cats.filter(c => c.id !== OTHER_CAT_ID);
    const from = rest.findIndex(c => c.id === fromId);
    const to = rest.findIndex(c => c.id === toId);
    if (from < 0 || to < 0) return;
    const [moved] = rest.splice(from, 1);
    const toIdx = rest.findIndex(c => c.id === toId);
    rest.splice(toIdx, 0, moved);
    data.cats = other ? rest.concat([other]) : rest;
  }

  // ===== 按钮管理（含上传 + 拖拽改分类）=====
  function fillCatSelect() {
    const sel = el('newBtnCat');
    const cur = sel.value || (data.cats[0] && data.cats[0].id);
    sel.innerHTML = '';
    orderedCats().forEach(cat => {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = cat.name;
      sel.appendChild(opt);
    });
    if (cur && data.cats.some(c => c.id === cur)) sel.value = cur;
  }

  // 按钮管理列表：主/副标题可点击编辑，右侧操作（删除）
  

  // 添加上传音频按钮：点击 → 弹文件选择 → 自动命名主标题 → 加入所选分类
  function uploadBtnAdd() {
    const cat = el('newBtnCat').value;
    if (!cat) { toast('请先选分类'); return; }
    el('newBtnFileInput').click();
  }

  // 音频扩展名判断（含 zip）
  // 可播放的音/视频扩展名（MP4/MOV 等视频导入后当音频播放，只出声）
  const AUDIO_SFX = /\.(mp3|m4a|wav|ogg|oga|flac|aac|opus|mp4|m4v|mov|webm|mkv)$/i;

  // 读取音频/视频 blob 的时长（用 video 元素，兼容 mp3/mp4 等）
  function readDuration(blob) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(blob);
      const v = document.createElement('video');
      v.preload = 'metadata';
      let done = false;
      const finish = dur => { if (!done) { done = true; URL.revokeObjectURL(url); resolve(dur); } };
      v.onloadedmetadata = () => finish(Number.isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration * 10) / 10 : 0);
      v.onerror = () => finish(0);
      v.src = url;
      setTimeout(() => finish(0), 8000); // 兜底
    });
  }

  // 把单个音频 blob 加为按钮（按文件名自动命名）
  async function addAudioBtn(name, blob, cat) {
    const cleanName = name.replace(AUDIO_SFX, '').trim() || '未命名';
    const id = 'btn_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const dur = await readDuration(blob);
    const btn = { id, name: cleanName, desc: '', audio: '', cat, idb: false, duration: dur };
    data.buttons.push(btn);
    // 上传 blob 到 R2（写操作需 token）；失败则从 data 移除，避免残留空 audio 按钮
    const url = `${API_BASE}/audio/${id}`;
    try {
      await uploadAudioBlob(url, blob, btn);
    } catch (err) {
      data.buttons = data.buttons.filter(b => b.id !== id);
      throw err;
    }
    return { id, name: cleanName, duration: dur };
  }

  // 上传单个音频 blob 到云端，成功后把按钮指向该 URL
  async function uploadAudioBlob(url, blob, btn) {
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token) {
      // 没有管理员 token（比如离线模式登录），无法上传到云端
      throw new Error('未获取到管理员凭证，请重新登录后再上传');
    }
    const res = await fetch(url, {
      method: 'PUT',
      headers: authHeaders({ 'content-type': blob.type || 'audio/mpeg' }),
      body: blob,
    });
    if (res.status === 401) throw new Error('登录已过期，请重新登录');
    if (!res.ok) throw new Error('上传失败 HTTP ' + res.status);
    btn.audio = url;
    btn.idb = false;
  }

  // ===== 上传进度条 =====
  function showUploadProgress(total) {
    el('uploadProgress').style.display = 'block';
    el('uploadProgressLabel').textContent = '正在上传…';
    el('uploadProgressCount').textContent = `0 / ${total}`;
    el('uploadProgressFill').classList.remove('done');
    setUploadFill(0);
    el('uploadProgressStatus').textContent = '';
  }
  function setUploadFill(percent) {
    el('uploadProgressFill').style.width = Math.max(0, Math.min(100, percent)) + '%';
  }
  function updateUploadProgress(done, total, statusText) {
    el('uploadProgressCount').textContent = `${done} / ${total}`;
    if (total > 0) setUploadFill((done / total) * 100);
    if (statusText) el('uploadProgressStatus').textContent = statusText;
  }
  function finishUploadProgress(done, total, failed, text) {
    el('uploadProgressLabel').textContent = failed > 0 ? '上传完成（部分失败）' : '上传完成';
    el('uploadProgressCount').textContent = `${done} / ${total}`;
    el('uploadProgressFill').classList.add('done');
    setUploadFill(100);
    if (text) el('uploadProgressStatus').textContent = text;
    // 完成后 3 秒收起
    setTimeout(() => { el('uploadProgress').style.display = 'none'; }, 3000);
  }

  // 处理选中的文件：普通音频直接加；zip 解压后筛出音频加
  async function handleFileToAdd(e) {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    const cat = el('newBtnCat').value;
    if (!cat) { toast('请先选分类'); return; }

    // 预先收集"待上传"的音频项（展开 zip），得到总数用于进度条
    // 先在内存统计：这一步只统计数量、不解压全部内容（避免大文件卡顿）
    const jobs = []; // { kind:'file', file } | { kind:'blob', name, blob }
    const collect = async () => {
      for (const file of files) {
        const isZip = /\.zip$/i.test(file.name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed';
        if (isZip) {
          const zip = await JSZip.loadAsync(file);
          const entries = Object.values(zip.files);
          for (const entry of entries) {
            if (entry.dir) continue;
            const n = entry.name.split('/').pop();
            if (!AUDIO_SFX.test(n)) continue; // 非音频舍去
            const blob = await entry.async('blob');
            jobs.push({ kind: 'blob', name: n, blob });
          }
        } else if (AUDIO_SFX.test(file.name) || /^audio\//.test(file.type)) {
          jobs.push({ kind: 'file', file });
        }
      }
    };

    showUploadProgress(0);
    el('uploadProgressLabel').textContent = '正在准备文件…';
    let total = 0, done = 0, failed = 0;
    const failedNames = [];
    try {
      await collect();
      total = jobs.length;
      updateUploadProgress(0, total, '');
      if (total === 0) { el('uploadProgressLabel').textContent = '没有可导入的音频'; }
    } catch (collectErr) {
      console.error('[按钮墙] 准备文件失败:', collectErr);
      finishUploadProgress(0, 0, 1, '准备文件出错：' + collectErr.message);
      e.target.value = '';
      return;
    }

    const statusLine = (txt) => el('uploadProgressStatus').textContent = txt;

    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      const label = job.kind === 'blob' ? job.name : job.file.name;
      const blob = job.kind === 'blob' ? job.blob : job.file;
      try {
        await addAudioBtn(label, blob, cat);
        done++;
        updateUploadProgress(done, total, `「${label}」已上传`);
      } catch (err) {
        failed++;
        failedNames.push(label);
        console.error('[按钮墙] 上传失败:', label, err);
        statusLine(`「${label}」失败：${err.message}`);
        updateUploadProgress(done, total, `「${label}」失败：${err.message}`);
      }
    }

    if (done) { saveData(data); renderWall(); }
    const failTxt = failed > 0 ? `，${failed} 个失败` : '';
    const summary = done > 0 ? `已上传 ${done}/${total} 个${failTxt}` : `没有可导入的音频（共舍去 0 个）`;
    finishUploadProgress(done, total, failed, summary + (failedNames.length ? '\n失败：' + failedNames.join('、') : ''));
    toast(summary);
    e.target.value = '';
  }

  // ===== 事件绑定 =====
  el('adminLoginBtn').addEventListener('click', openAdmin);
  el('loginBtn').addEventListener('click', doLogin);
  el('cancelLoginBtn').addEventListener('click', closeAdmin);
  el('logoutBtn').addEventListener('click', logout);
  el('closeAdminBtn').addEventListener('click', closeAdmin);
  el('addCatBtn').addEventListener('click', addCat);
  el('uploadBtnBtn').addEventListener('click', uploadBtnAdd);
  el('newBtnFileInput').addEventListener('change', handleFileToAdd);
  adminPanel.addEventListener('click', e => {
    if (e.target === adminPanel) closeAdmin();
  });
  el('loginUser').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });
  el('loginPass').addEventListener('keydown', e => { if (e.key === 'Enter') doLogin(); });

  // 编辑模式：右下角按钮
  el('editModeBtn').addEventListener('click', enterEditMode);
  el('editSaveBtn').addEventListener('click', () => exitEditMode(true));
  el('editCancelBtn').addEventListener('click', () => exitEditMode(false));
  // 编辑弹窗
  el('editOkBtn').addEventListener('click', confirmEditPopup);
  el('editCancelPopupBtn').addEventListener('click', closeEditPopup);
  el('editPopup').addEventListener('click', e => { if (e.target === el('editPopup')) closeEditPopup(); });
  // 本地音频迁移上云
  el('migrateBtn').addEventListener('click', migrateLocalAudio);

  function addCat() {
    const name = el('newCatName').value.trim();
    if (!name) { toast('请输入分类名'); return; }
    const id = 'cat_' + Date.now();
    data.cats.push({ id, name });
    saveData(data);
    el('newCatName').value = '';
    renderWall(); renderCatAdmin(); fillCatSelect();
    toast('分类已添加');
  }

  // ===== 初始化 =====
  // 若已登录（会话保持），显示编辑模式入口 + 迁移按钮
  if (isAdmin) { updateAdminUI(); toggleMigrateBtn(); }
  // 从云端同步元数据（失败回退本地缓存）；同步完成后 renderWall
  syncFromServer();
})();
