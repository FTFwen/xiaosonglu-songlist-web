(() => {
  'use strict';

  const DEFAULT_ENDPOINT = 'https://sync.viridis.love';
  const ROOM_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
  const HOST_STORAGE_PREFIX = 'xsl:listen:host:';
  const SESSION_KEY = 'xsl:listen:session:v1';
  const HEARTBEAT_MS = 5000;
  const PING_MS = 17000;
  const PING_INITIAL_DELAY_MS = 2500;
  const READY_PING_DELAY_MS = 300;
  const INITIAL_CONNECT_MAX_RETRIES = 2;
  const RECONNECT_MAX_MS = 15000;

  const state = {
    adapter: null,
    endpoint: DEFAULT_ENDPOINT,
    showMessage: () => {},
    socket: null,
    roomCode: '',
    role: '',
    hostToken: '',
    connected: false,
    connecting: false,
    everReady: false,
    applyingRemote: false,
    leaving: false,
    autoplayBlocked: false,
    revision: -1,
    memberCount: 0,
    hostConnected: false,
    clockOffsetMs: 0,
    clockCalibrated: false,
    reconnectAttempt: 0,
    reconnectTimer: null,
    heartbeatTimer: null,
    pingTimer: null,
    pingDelayTimer: null,
    initialPingTimer: null,
    publishTimer: null,
    hostPublishTimer: null,
    resyncTimer: null,
    resyncAttempts: 0,
    sessionGen: 0,
    snapshotRunning: false,
    pendingSnapshot: null,
    activeSnapshotTrack: '',
    snapshotAbortController: null,
    statusOverride: null,
    transientStatusTimer: null,
    lastFocus: null,
    lastPublishedSignature: '',
    initialized: false,
    ui: {},
  };

  function endpointUrl(path = '') {
    return `${String(state.endpoint || DEFAULT_ENDPOINT).replace(/\/$/, '')}${path}`;
  }

  function socketUrl(path) {
    const url = new URL(endpointUrl(path), window.location.href);
    url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
    return url;
  }

  function normalizeCode(value) {
    const code = String(value || '').trim().toUpperCase().replace(/[\s-]+/g, '');
    return ROOM_RE.test(code) ? code : '';
  }

  function roleLabel() {
    if (state.role === 'host') return '房主';
    if (state.role === 'member') return '成员';
    return '未加入';
  }

  function setStatus(text, kind = '') {
    if (!state.ui.status) return;
    state.ui.status.textContent = text;
    state.ui.status.dataset.state = kind;
  }

  function setStickyStatus(text, kind = 'error') {
    clearTimeout(state.transientStatusTimer);
    state.transientStatusTimer = null;
    state.statusOverride = { text, kind, transient: false };
    setStatus(text, kind);
  }

  function setTransientStatus(text, kind = 'error', durationMs = 3500) {
    clearTimeout(state.transientStatusTimer);
    state.statusOverride = { text, kind, transient: true };
    setStatus(text, kind);
    state.transientStatusTimer = setTimeout(() => {
      state.transientStatusTimer = null;
      if (state.statusOverride && state.statusOverride.transient) {
        state.statusOverride = null;
        render();
      }
    }, durationMs);
  }

  function clearStickyStatus() {
    clearTimeout(state.transientStatusTimer);
    state.transientStatusTimer = null;
    state.statusOverride = null;
  }

  function render() {
    const active = !!state.roomCode;
    if (state.ui.launch) {
      state.ui.launch.classList.toggle('active', active);
      state.ui.launch.title = active ? `一起听歌 · ${state.roomCode}` : '一起听歌';
      state.ui.launch.setAttribute('aria-label', state.ui.launch.title);
    }
    if (state.ui.fab) {
      state.ui.fab.classList.toggle('active', active);
      state.ui.fab.title = active ? `一起听歌 · ${state.roomCode}` : '一起听歌';
      state.ui.fab.setAttribute('aria-label', state.ui.fab.title);
    }
    if (state.ui.fabDesktop) {
      state.ui.fabDesktop.classList.toggle('active', active);
      state.ui.fabDesktop.title = active ? `一起听歌 · ${state.roomCode}` : '一起听歌';
      state.ui.fabDesktop.setAttribute('aria-label', state.ui.fabDesktop.title);
    }
    if (!state.ui.roomView) return;
    state.ui.lobbyView.hidden = active;
    state.ui.roomView.hidden = !active;
    state.ui.roomCode.textContent = state.roomCode || '--------';
    state.ui.role.textContent = roleLabel();
    state.ui.members.textContent = `${state.memberCount} 位成员`;
    state.ui.copy.hidden = !active;
    state.ui.leave.textContent = state.role === 'host' ? '关闭房间' : '离开房间';
    state.ui.unlock.hidden = !state.autoplayBlocked || state.role !== 'member';
    if (state.statusOverride) {
      setStatus(state.statusOverride.text, state.statusOverride.kind);
    } else if (!active) {
      setStatus('创建一个房间，或者输入房间号加入。');
    } else if (state.connecting) {
      setStatus('正在连接房间…', 'connecting');
    } else if (!state.connected) {
      setStatus('连接已断开，正在尝试重连…', 'offline');
    } else if (state.autoplayBlocked) {
      setStatus('已经跟上房主，点一下才能开始发声。', 'blocked');
    } else if (state.role === 'host') {
      setStatus('已连接，你的播放操作会同步给大家。', 'synced');
    } else {
      setStatus(state.hostConnected ? '已同步房主的播放状态。' : '房主暂时离线，等待重连。', state.hostConnected ? 'synced' : 'offline');
    }
  }

  function injectUi() {
    if (document.getElementById('listenTogetherOverlay')) return;
    const launch = document.createElement('button');
    launch.type = 'button';
    launch.id = 'listenTogetherLaunch';
    launch.className = 'player-btn listen-together-launch';
    launch.title = '一起听歌';
    launch.setAttribute('aria-label', '一起听歌');
    launch.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-phone"></use></svg>';
    const playerBar = document.getElementById('playerBar');
    const timerWrap = document.getElementById('playerTimerWrap');
    if (playerBar) playerBar.insertBefore(launch, timerWrap || null);
    else document.body.appendChild(launch);

    // 手机端：播放栏是固定 6 列网格，塞不进新按钮；入口改为右下角悬浮按钮列。
    const fab = document.createElement('button');
    fab.type = 'button';
    fab.id = 'listenTogetherFab';
    fab.className = 'mobile-fab listen-fab';
    fab.title = '一起听歌';
    fab.setAttribute('aria-label', '一起听歌');
    fab.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-phone"></use></svg>';
    const fabs = document.getElementById('mobileFabs');
    if (fabs) fabs.appendChild(fab);
    else document.body.appendChild(fab);

    // 桌面端还没播放时播放栏是隐藏的，补一个右下角悬浮入口；
    // 播放开始（body.has-player）后自动隐藏，让位给播放栏里的图标按钮。
    const fabDesktop = document.createElement('button');
    fabDesktop.type = 'button';
    fabDesktop.id = 'listenTogetherFabDesktop';
    fabDesktop.className = 'listen-fab-desktop';
    fabDesktop.title = '一起听歌';
    fabDesktop.setAttribute('aria-label', '一起听歌');
    fabDesktop.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-phone"></use></svg>';
    document.body.appendChild(fabDesktop);

    const overlay = document.createElement('div');
    overlay.id = 'listenTogetherOverlay';
    overlay.className = 'listen-together-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
      <section class="listen-together-dialog" role="dialog" aria-modal="true" aria-labelledby="listenTogetherTitle">
        <header class="listen-together-head">
          <div><h3 id="listenTogetherTitle">一起听歌</h3><p>房主控制播放，大家在自己的设备上听同一首歌。</p></div>
          <button type="button" class="listen-together-close" aria-label="关闭">×</button>
        </header>
        <p class="listen-together-status" aria-live="polite"></p>
        <div class="listen-together-lobby">
          <button type="button" class="tool-btn primary listen-create">创建房间</button>
          <div class="listen-together-divider"><span>或</span></div>
          <label class="listen-together-label" for="listenTogetherCode">输入 8 位房间号</label>
          <div class="listen-together-join-row">
            <input id="listenTogetherCode" class="dialog-input" maxlength="9" autocomplete="off" spellcheck="false" placeholder="例如 ABCD2345">
            <button type="button" class="tool-btn listen-join">加入</button>
          </div>
        </div>
        <div class="listen-together-room" hidden>
          <div class="listen-together-code-row">
            <div><span>房间号</span><strong class="listen-room-code">--------</strong></div>
            <button type="button" class="tool-btn listen-copy">复制</button>
          </div>
          <div class="listen-together-meta"><span class="listen-role">未加入</span><span class="listen-members">0 位成员</span></div>
          <button type="button" class="tool-btn primary listen-unlock" hidden>点一下，开始同步播放</button>
          <div class="listen-together-actions">
            <button type="button" class="tool-btn danger listen-leave">离开房间</button>
          </div>
        </div>
      </section>`;
    document.body.appendChild(overlay);
    state.ui = {
      launch,
      fab,
      fabDesktop,
      overlay,
      close: overlay.querySelector('.listen-together-close'),
      lobbyView: overlay.querySelector('.listen-together-lobby'),
      roomView: overlay.querySelector('.listen-together-room'),
      create: overlay.querySelector('.listen-create'),
      input: overlay.querySelector('#listenTogetherCode'),
      join: overlay.querySelector('.listen-join'),
      roomCode: overlay.querySelector('.listen-room-code'),
      role: overlay.querySelector('.listen-role'),
      members: overlay.querySelector('.listen-members'),
      status: overlay.querySelector('.listen-together-status'),
      copy: overlay.querySelector('.listen-copy'),
      unlock: overlay.querySelector('.listen-unlock'),
      leave: overlay.querySelector('.listen-leave'),
    };
    launch.addEventListener('click', openPanel);
    fab.addEventListener('click', openPanel);
    fabDesktop.addEventListener('click', openPanel);
    state.ui.close.addEventListener('click', closePanel);
    overlay.addEventListener('pointerdown', event => { if (event.target === overlay) closePanel(); });
    document.addEventListener('keydown', onPanelKeyDown, true);
    state.ui.create.addEventListener('click', createRoom);
    state.ui.join.addEventListener('click', () => joinRoom(state.ui.input.value));
    state.ui.input.addEventListener('input', () => {
      state.ui.input.value = state.ui.input.value.toUpperCase().replace(/[^23456789A-HJ-NP-Z]/g, '').slice(0, 8);
      if (state.statusOverride && !state.roomCode) {
        clearStickyStatus();
        render();
      }
    });
    state.ui.input.addEventListener('keydown', event => { if (event.key === 'Enter') joinRoom(state.ui.input.value); });
    state.ui.copy.addEventListener('click', copyInvite);
    state.ui.unlock.addEventListener('click', unlockPlayback);
    state.ui.leave.addEventListener('click', () => leaveRoom({ close: state.role === 'host' }));
    render();
  }

  function onPanelKeyDown(event) {
    if (event.key === 'Escape' && state.ui.overlay && !state.ui.overlay.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closePanel();
    }
  }

  function openPanel() {
    if (state.ui.overlay.hidden) state.lastFocus = document.activeElement;
    state.ui.overlay.hidden = false;
    document.body.classList.add('listen-together-open');
    render();
    setTimeout(() => {
      const target = !state.roomCode ? state.ui.input : state.ui.close;
      if (target && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
      }
    }, 0);
  }

  function closePanel() {
    if (!state.ui.overlay || state.ui.overlay.hidden) return;
    state.ui.overlay.hidden = true;
    document.body.classList.remove('listen-together-open');
    const lastFocus = state.lastFocus;
    state.lastFocus = null;
    if (lastFocus && typeof lastFocus.focus === 'function' && lastFocus.isConnected) {
      try { lastFocus.focus({ preventScroll: true }); } catch (_) { lastFocus.focus(); }
    }
  }

  function persistSession() {
    try {
      if (!state.roomCode) sessionStorage.removeItem(SESSION_KEY);
      else sessionStorage.setItem(SESSION_KEY, JSON.stringify({ roomCode: state.roomCode, role: state.role }));
      if (state.role === 'host' && state.hostToken) localStorage.setItem(`${HOST_STORAGE_PREFIX}${state.roomCode}`, state.hostToken);
    } catch (_) { /* private mode may reject storage */ }
  }

  function readHostToken(roomCode) {
    try { return localStorage.getItem(`${HOST_STORAGE_PREFIX}${roomCode}`) || ''; } catch (_) { return ''; }
  }

  function clearSocketTimers() {
    clearInterval(state.heartbeatTimer);
    clearInterval(state.pingTimer);
    clearTimeout(state.pingDelayTimer);
    clearTimeout(state.initialPingTimer);
    clearTimeout(state.hostPublishTimer);
    state.heartbeatTimer = state.pingTimer = state.pingDelayTimer = state.initialPingTimer = state.hostPublishTimer = null;
  }

  function clearTimers() {
    clearTimeout(state.reconnectTimer);
    clearSocketTimers();
    clearTimeout(state.publishTimer);
    clearTimeout(state.resyncTimer);
    state.reconnectTimer = state.publishTimer = state.resyncTimer = null;
  }

  // 成员同步失败后主动向服务器请求最新播放状态，指数退避（2s → 30s 封顶）
  function scheduleResync() {
    if (state.role !== 'member' || state.resyncTimer) return;
    state.resyncAttempts = Math.min((state.resyncAttempts || 0) + 1, 6);
    const delay = Math.min(30000, 2000 * (2 ** (state.resyncAttempts - 1)));
    state.resyncTimer = setTimeout(() => {
      state.resyncTimer = null;
      if (state.role !== 'member' || !state.connected || state.applyingRemote) return;
      // 发送失败说明连接已断，交给重连路径（重连成功时服务器会主动下发快照）
      send({ type: 'resync' });
    }, delay);
  }

  function clearResync() {
    clearTimeout(state.resyncTimer);
    state.resyncTimer = null;
    state.resyncAttempts = 0;
  }

  async function createRoom() {
    if (state.connecting) return;
    state.connecting = true;
    clearStickyStatus();
    setStatus('正在创建房间…', 'connecting');
    try {
      const response = await fetch(endpointUrl('/rooms'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.roomCode || !result.hostToken) throw new Error(result.error || `创建失败 (${response.status})`);
      await connect({ roomCode: result.roomCode, role: 'host', hostToken: result.hostToken, fresh: true });
      state.showMessage(`房间 ${result.roomCode} 已创建`);
    } catch (error) {
      state.connecting = false;
      setStickyStatus(`创建失败：${friendlyError(error)}`, 'error');
      render();
    }
  }

  async function joinRoom(value) {
    const roomCode = normalizeCode(value);
    if (!roomCode) {
      setStickyStatus('房间号应为 8 位大写字母或数字。', 'error');
      return;
    }
    clearStickyStatus();
    try {
      await connect({ roomCode, role: 'member', hostToken: '', fresh: true });
    } catch (error) {
      state.connecting = false;
      setStickyStatus(`加入失败：${friendlyError(error)}`, 'error');
      render();
    }
  }

  function cancelPendingSnapshots() {
    state.sessionGen += 1;
    state.pendingSnapshot = null;
    state.activeSnapshotTrack = '';
    if (state.snapshotAbortController) {
      try { state.snapshotAbortController.abort(); } catch (_) { /* ignore */ }
      state.snapshotAbortController = null;
    }
    state.applyingRemote = false;
    state.snapshotRunning = false;
  }

  async function connect({ roomCode, role, hostToken, fresh = false }) {
    const normalized = normalizeCode(roomCode);
    if (!normalized) throw new Error('invalid_room_code');
    cancelPendingSnapshots();
    disconnectSocket(false);
    state.roomCode = normalized;
    state.role = role === 'host' ? 'host' : 'member';
    state.hostToken = state.role === 'host' ? (hostToken || readHostToken(normalized)) : '';
    if (state.role === 'host' && !state.hostToken) {
      state.role = 'member';
      throw new Error('host_token_missing');
    }
    state.leaving = false;
    state.connecting = true;
    state.connected = false;
    state.autoplayBlocked = false;
    if (fresh) {
      state.revision = -1;
      state.everReady = false;
      state.reconnectAttempt = 0;
      state.clockOffsetMs = 0;
      state.clockCalibrated = false;
      clearStickyStatus();
    }
    persistSession();
    render();
    const url = socketUrl(`/rooms/${normalized}`);
    url.searchParams.set('role', state.role);
    const socket = new WebSocket(url.href);
    state.socket = socket;
    socket.addEventListener('open', () => {
      if (state.socket !== socket) return;
      state.connecting = false;
      state.connected = true;
      // 注意：不在 open 里清零 reconnectAttempt，避免 4003 鉴权失败后退避归零形成高频风暴；
      // 且统一等服务端下发 ready 后再启动定时器与 ping。
      render();
    });
    socket.addEventListener('message', event => { if (state.socket === socket) handleMessage(event.data); });
    socket.addEventListener('close', event => {
      if (state.socket !== socket) return;
      state.connected = false;
      state.connecting = false;
      clearSocketTimers();
      if (state.leaving || !state.roomCode) {
        render();
        return;
      }
      if (event.code === 4001) {
        if (!state.statusOverride) setStickyStatus('房主已在另一处重新连接。', 'error');
        resetRoom({ preserveHostToken: true, preserveStatus: true });
        return;
      }
      if (event.code === 4003) {
        if (!state.statusOverride) setStickyStatus('房主凭证已经失效，请重新创建房间。', 'error');
        resetRoom({ preserveHostToken: false, preserveStatus: true });
        return;
      }
      if (event.code === 4000 || event.code === 4004) {
        if (!state.statusOverride) {
          setStickyStatus(event.code === 4004 ? '没有找到这个房间，可能已经关闭了。' : '房间已经关闭。', 'error');
        }
        resetRoom({ preserveHostToken: false, preserveStatus: true });
        return;
      }
      // 首次建连尚未收到 ready 就断链（如 404 不存在 / 429 满员导致的 1006）：限制最多重试 2 次并给出友好提示
      if (!state.everReady && state.reconnectAttempt >= INITIAL_CONNECT_MAX_RETRIES) {
        const mapped = event.reason ? friendlyError(event.reason) : '';
        const text = mapped && mapped !== event.reason
          ? mapped
          : '无法加入房间：房间可能不存在、已关闭或已满员，请检查房间号后重试。';
        setStickyStatus(text, 'error');
        resetRoom({ preserveHostToken: state.role === 'host', preserveStatus: true });
        return;
      }
      render();
      scheduleReconnect();
    });
    socket.addEventListener('error', () => {
      if (state.socket === socket && !state.statusOverride) setStatus('实时连接暂时不可用。', 'error');
    });
  }

  function disconnectSocket(markLeaving = true) {
    if (markLeaving) state.leaving = true;
    clearTimers();
    const socket = state.socket;
    state.socket = null;
    if (socket) {
      try { socket.close(1000, 'client disconnect'); } catch (_) { /* ignore */ }
    }
    state.connected = false;
    state.connecting = false;
  }

  function scheduleReconnect() {
    clearTimeout(state.reconnectTimer);
    const delay = Math.min(RECONNECT_MAX_MS, 800 * (2 ** state.reconnectAttempt)) + Math.floor(Math.random() * 300);
    state.reconnectAttempt += 1;
    state.reconnectTimer = setTimeout(() => {
      if (state.leaving || !state.roomCode) return;
      connect({ roomCode: state.roomCode, role: state.role, hostToken: state.hostToken }).catch(() => {
        if (!state.leaving && state.roomCode) scheduleReconnect();
      });
    }, delay);
  }

  function startTimers() {
    clearSocketTimers();
    if (state.role === 'host') {
      state.heartbeatTimer = setInterval(() => publishNow('heartbeat', true), HEARTBEAT_MS);
    }
    // 错开 ping 初始相位与周期（2.5s 后启动 + 17s 周期，与 5s 心跳永不同相碰撞服务端 100ms 限流）
    state.pingDelayTimer = setTimeout(() => {
      state.pingDelayTimer = null;
      if (!state.connected) return;
      sendPing();
      state.pingTimer = setInterval(sendPing, PING_MS);
    }, PING_INITIAL_DELAY_MS);
  }

  function send(message) {
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) return false;
    try { state.socket.send(JSON.stringify(message)); return true; } catch (_) { return false; }
  }

  function sendPing() {
    send({ type: 'ping', clientSentAtMs: Date.now() });
  }

  async function handleMessage(raw) {
    let message;
    try { message = JSON.parse(raw); } catch (_) { return; }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'auth_required' && state.role === 'host') {
      send({ type: 'hello', hostToken: state.hostToken });
      return;
    }
    if (message.type === 'ready') {
      state.role = message.role === 'host' ? 'host' : 'member';
      state.hostConnected = state.role === 'host';
      state.everReady = true;
      state.reconnectAttempt = 0;
      clearStickyStatus();
      startTimers();
      // 收到 ready 后延迟 300ms 再发首次 ping，避免与 hello / 首帧状态广播撞 100ms 限流
      state.initialPingTimer = setTimeout(() => {
        state.initialPingTimer = null;
        if (state.connected) sendPing();
      }, READY_PING_DELAY_MS);
      if (message.role === 'host') {
        state.hostPublishTimer = setTimeout(() => {
          state.hostPublishTimer = null;
          if (state.connected && state.role === 'host') publishNow('connected', true);
        }, 150);
      }
      render();
      return;
    }
    if (message.type === 'pong') {
      const receivedAt = Date.now();
      const sentAt = Number(message.clientSentAtMs);
      const serverAt = Number(message.serverNowMs);
      if (Number.isFinite(sentAt) && Number.isFinite(serverAt) && receivedAt >= sentAt) {
        const estimate = serverAt - ((sentAt + receivedAt) / 2);
        state.clockOffsetMs = state.clockCalibrated ? state.clockOffsetMs * 0.7 + estimate * 0.3 : estimate;
        state.clockCalibrated = true;
      }
      return;
    }
    if (message.type === 'presence') {
      state.memberCount = Math.max(0, Number(message.memberCount) || 0);
      state.hostConnected = !!message.hostConnected;
      render();
      return;
    }
    if (message.type === 'snapshot' && message.state) {
      enqueueSnapshot(message.state, !!message.force);
      return;
    }
    if (message.type === 'room_closed') {
      const closedText = message.reason === 'host_left' ? '房主已离开，房间关闭啦' : '房间已经关闭';
      state.showMessage(closedText);
      setStickyStatus(closedText, 'error');
      resetRoom({ preserveStatus: true });
      return;
    }
    if (message.type === 'error') {
      const text = message.message || friendlyError(message.code) || '房间服务暂时出错';
      if (message.code === 'host_replaced') {
        setStickyStatus(text, 'error');
        resetRoom({ preserveHostToken: true, preserveStatus: true });
      } else if (message.code === 'invalid_host_token' || message.code === 'host_token_required') {
        setStickyStatus(text, 'error');
        resetRoom({ preserveHostToken: false, preserveStatus: true });
      } else {
        // 房内瞬态错误（如 rate_limited / invalid_state）短暂提示并自动恢复，不锁死房主红字状态
        setTransientStatus(text, 'error');
      }
    }
  }

  function snapshotTrackKey(track) {
    if (!track || typeof track !== 'object') return '';
    return `${track.songId}:${track.rowKey || ''}:${track.assetVersion || ''}`;
  }

  function computeTargetPosition(snapshot, receivedAt = Date.now()) {
    const changedAt = Number(snapshot.changedAtServerMs);
    const basePosition = Math.max(0, Number(snapshot.positionSeconds) || 0);
    if (!snapshot.playing || !Number.isFinite(changedAt)) return basePosition;
    const snapshotServerNow = Number(snapshot.serverNowMs);
    let serverNow;
    if (state.clockCalibrated) {
      serverNow = Date.now() + state.clockOffsetMs;
    } else if (Number.isFinite(snapshotServerNow)) {
      // 尚未收到首次 pong 校准前，使用服务端随快照下发的 serverNowMs 消除客户端本地时钟偏差
      serverNow = snapshotServerNow + Math.max(0, Date.now() - receivedAt);
    } else {
      serverNow = Date.now();
    }
    return basePosition + Math.max(0, serverNow - changedAt) / 1000;
  }

  function enqueueSnapshot(snapshot, force = false) {
    const revision = Number(snapshot && snapshot.revision);
    // force 快照来自成员的 resync 请求：revision 可能已被消费过，仍需重新应用
    if (!Number.isSafeInteger(revision) || (!force && revision <= state.revision)) return;
    if (state.pendingSnapshot && !force && revision < Number(state.pendingSnapshot.snapshot.revision)) return;
    state.revision = Math.max(state.revision, revision);
    if (state.role === 'host') {
      if (state.statusOverride && state.statusOverride.transient) {
        clearStickyStatus();
        render();
      }
      return;
    }
    state.pendingSnapshot = {
      snapshot,
      force: !!force,
      receivedAt: Date.now(),
      sessionGen: state.sessionGen,
    };
    // 若在途切歌加载被新曲目快照取代，立即中止旧加载以加速消费最新快照
    const nextTrackKey = snapshotTrackKey(snapshot.track);
    if (state.snapshotRunning && state.snapshotAbortController && nextTrackKey !== state.activeSnapshotTrack) {
      try { state.snapshotAbortController.abort(); } catch (_) { /* ignore */ }
    }
    if (!state.snapshotRunning) void drainSnapshots();
  }

  async function drainSnapshots() {
    if (state.snapshotRunning) return;
    state.snapshotRunning = true;
    const runGen = state.sessionGen;
    try {
      while (state.pendingSnapshot && state.sessionGen === runGen && state.role === 'member' && state.roomCode) {
        const job = state.pendingSnapshot;
        state.pendingSnapshot = null;
        if (job.sessionGen !== state.sessionGen) break;

        const { snapshot, receivedAt } = job;
        const targetPositionSeconds = computeTargetPosition(snapshot, receivedAt);
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        state.snapshotAbortController = controller;
        state.activeSnapshotTrack = snapshotTrackKey(snapshot.track);
        state.applyingRemote = true;
        try {
          const payload = controller
            ? { ...snapshot, targetPositionSeconds, signal: controller.signal }
            : { ...snapshot, targetPositionSeconds };
          const result = await state.adapter.applyRemoteSnapshot(
            payload,
            controller ? { signal: controller.signal } : undefined
          );
          if (state.sessionGen !== runGen) break;
          if (result && (result.superseded || result.aborted)) continue;
          state.autoplayBlocked = !!(result && result.autoplayBlocked);
          if (state.statusOverride && state.statusOverride.kind === 'error') clearStickyStatus();
          clearResync();
        } catch (error) {
          if (state.sessionGen !== runGen) break;
          if (error && error.name === 'AbortError') continue;
          state.autoplayBlocked = false;
          setStickyStatus(`暂时没同步上，正在自动恢复…（${friendlyError(error)}）`, 'error');
          scheduleResync();
        } finally {
          if (state.sessionGen === runGen && state.snapshotAbortController === controller) {
            state.snapshotAbortController = null;
            state.activeSnapshotTrack = '';
          }
        }
        if (state.sessionGen === runGen) render();
      }
    } finally {
      if (state.sessionGen === runGen) {
        state.applyingRemote = false;
        state.snapshotRunning = false;
        render();
        if (state.pendingSnapshot && state.role === 'member' && state.roomCode) {
          void drainSnapshots();
        }
      }
    }
  }

  function publish(reason = 'control') {
    if (state.role !== 'host' || state.applyingRemote) return;
    clearTimeout(state.publishTimer);
    state.publishTimer = setTimeout(() => publishNow(reason, false), 40);
  }

  function publishNow(reason = 'control', force = false) {
    if (state.role !== 'host' || !state.connected || state.applyingRemote) return false;
    const snapshot = state.adapter.getSnapshot();
    if (!snapshot || !snapshot.track) return false;
    const signature = JSON.stringify(snapshot);
    if (!force && signature === state.lastPublishedSignature) return false;
    state.lastPublishedSignature = signature;
    const sent = send({ type: reason === 'heartbeat' ? 'heartbeat' : 'state', state: snapshot });
    if (sent && state.statusOverride && state.statusOverride.transient) {
      clearStickyStatus();
      render();
    }
    return sent;
  }

  async function unlockPlayback() {
    clearStickyStatus();
    try {
      const result = await state.adapter.unlockPlayback();
      state.autoplayBlocked = !!(result && result.autoplayBlocked);
      render();
    } catch (error) {
      setStickyStatus(`播放没有启动：${friendlyError(error)}`, 'error');
    }
  }

  async function copyInvite() {
    const url = new URL(window.location.href);
    url.searchParams.set('listen', state.roomCode);
    const text = `${state.roomCode}\n${url.href}`;
    try {
      await navigator.clipboard.writeText(text);
      state.showMessage('房间号和邀请链接已复制');
    } catch (_) {
      state.showMessage(`房间号：${state.roomCode}`);
    }
  }

  function leaveRoom({ close = false } = {}) {
    if (close && state.role === 'host') send({ type: 'close' });
    else send({ type: 'leave' });
    resetRoom();
  }

  function resetRoom({ preserveHostToken = false, preserveStatus = false } = {}) {
    const oldCode = state.roomCode;
    const oldRole = state.role;
    cancelPendingSnapshots();
    disconnectSocket(true);
    if (!preserveHostToken && oldRole === 'host' && oldCode) {
      try { localStorage.removeItem(`${HOST_STORAGE_PREFIX}${oldCode}`); } catch (_) { /* ignore */ }
    }
    state.roomCode = '';
    state.role = '';
    state.hostToken = '';
    state.revision = -1;
    state.memberCount = 0;
    state.hostConnected = false;
    state.autoplayBlocked = false;
    state.everReady = false;
    state.reconnectAttempt = 0;
    state.clockOffsetMs = 0;
    state.clockCalibrated = false;
    state.lastPublishedSignature = '';
    state.resyncAttempts = 0;
    if (!preserveStatus) clearStickyStatus();
    persistSession();
    render();
  }

  function friendlyError(error) {
    const code = String(error && (error.message || error) || '未知错误');
    const map = {
      room_not_found: '没有找到这个房间，可能已经关闭了',
      room_full: '房间已经满了',
      invalid_host_token: '房主凭证已经失效',
      host_token_missing: '本机没有这个房间的房主凭证',
      invalid_room_code: '房间号格式不正确',
      'Failed to fetch': '连接不到房间服务，请稍后重试',
    };
    return map[code] || code;
  }

  function restoreSession() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (_) { saved = null; }
    const queryCode = normalizeCode(new URLSearchParams(window.location.search).get('listen'));
    if (queryCode) {
      openPanel();
      state.ui.input.value = queryCode;
      joinRoom(queryCode);
      return;
    }
    const roomCode = normalizeCode(saved && saved.roomCode);
    if (!roomCode) return;
    const role = saved.role === 'host' && readHostToken(roomCode) ? 'host' : 'member';
    connect({ roomCode, role, hostToken: role === 'host' ? readHostToken(roomCode) : '' }).catch(() => render());
  }

  function init(options = {}) {
    if (state.initialized) return window.XSLListenTogether;
    if (!options.adapter || typeof options.adapter.getSnapshot !== 'function' || typeof options.adapter.applyRemoteSnapshot !== 'function') {
      throw new Error('XSLListenTogether requires a player adapter');
    }
    state.adapter = options.adapter;
    state.endpoint = options.endpoint || window.XSL_LISTEN_ENDPOINT || DEFAULT_ENDPOINT;
    state.showMessage = typeof options.showMessage === 'function' ? options.showMessage : state.showMessage;
    injectUi();
    state.initialized = true;
    restoreSession();
    return window.XSLListenTogether;
  }

  window.XSLListenTogether = {
    init,
    publish,
    publishNow,
    open: openPanel,
    leave: leaveRoom,
    isMember: () => state.role === 'member' && !!state.roomCode,
    isHost: () => state.role === 'host' && !!state.roomCode,
    isApplyingRemote: () => state.applyingRemote,
    getState: () => ({ roomCode: state.roomCode, role: state.role, connected: state.connected, revision: state.revision, autoplayBlocked: state.autoplayBlocked }),
  };
})();
