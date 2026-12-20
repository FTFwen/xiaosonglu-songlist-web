import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeRoomCode,
  normalizePlaybackState,
  normalizeRoomCode,
  normalizeTrack,
  publicSnapshot,
} from '../src/protocol.js';

test('room codes are eight readable uppercase characters', () => {
  const code = makeRoomCode(bytes => bytes.fill(0));
  assert.equal(code, '22222222');
  assert.equal(normalizeRoomCode(' abcd-2345 '), 'ABCD2345');
  assert.equal(normalizeRoomCode('O0IL1234'), '');
  assert.equal(normalizeRoomCode('SHORT'), '');
});

test('track state accepts stable identity but never a source URL', () => {
  const track = normalizeTrack({
    songId: 12,
    rowKey: '测试歌曲',
    name: '测试歌曲',
    artist: '测试歌手',
    assetVersion: 'abcdef123456',
    src: 'https://evil.example/audio.m4a',
  });
  assert.deepEqual(track, {
    songId: 12,
    rowKey: '测试歌曲',
    name: '测试歌曲',
    artist: '测试歌手',
    assetVersion: 'abcdef123456',
  });
  assert.equal(normalizeTrack({ songId: 12, rowKey: 'x', name: 'x', assetVersion: 'v4' }), null);
  assert.equal(normalizeTrack({ songId: -1, rowKey: 'x', name: 'x', assetVersion: 'abcdef123456' }), null);
});

test('playback validation bounds position and mode', () => {
  const valid = normalizePlaybackState({
    track: { songId: 3, rowKey: '歌', name: '歌', assetVersion: '0123456789ab' },
    playing: true,
    positionSeconds: 42.5,
    playMode: 'single',
  });
  assert.equal(valid.playing, true);
  assert.equal(valid.positionSeconds, 42.5);
  assert.equal(valid.playMode, 'single');
  assert.equal(normalizePlaybackState({ ...valid, positionSeconds: -1 }), null);
});

test('public snapshots expose no host capability', () => {
  const room = {
    roomCode: 'ABCDEFGH',
    hostTokenHash: 'secret-hash',
    revision: 4,
    playback: {
      track: { songId: 1, rowKey: '歌', name: '歌', artist: '', assetVersion: '0123456789ab' },
      playing: false,
      positionSeconds: 8,
      playMode: 'list',
      changedAtServerMs: 100,
    },
  };
  const snapshot = publicSnapshot(room, 200);
  assert.equal(snapshot.revision, 4);
  assert.equal(snapshot.serverNowMs, 200);
  assert.equal('hostTokenHash' in snapshot, false);
});

/* ===== ListenRoom Durable Object runtime tests (P1-20, P1-21, P1-23) ===== */

function createMockSocket() {
  let attachment = null;
  const sent = [];
  const socket = {
    closed: false,
    closeCode: null,
    closeReason: null,
    sent,
    serializeAttachment(value) { attachment = structuredClone(value); },
    deserializeAttachment() { return attachment ? structuredClone(attachment) : null; },
    send(raw) { sent.push(JSON.parse(raw)); },
    close(code, reason) {
      socket.closed = true;
      socket.closeCode = code;
      socket.closeReason = reason;
    },
  };
  return socket;
}

async function createRoomHarness() {
  const { ListenRoom } = await import('../src/index.js');
  const storageMap = new Map();
  const sockets = [];
  let alarmAt = null;
  const ctx = {
    storage: {
      async get(key) { return storageMap.has(key) ? structuredClone(storageMap.get(key)) : undefined; },
      async put(key, value) { storageMap.set(key, structuredClone(value)); },
      async setAlarm(at) { alarmAt = at; },
      async deleteAll() { storageMap.clear(); alarmAt = null; },
    },
    async blockConcurrencyWhile(fn) { return fn(); },
    acceptWebSocket(server) { sockets.push(server); },
    getWebSockets() { return sockets.filter(s => !s.closed); },
  };
  const room = new ListenRoom(ctx, {});
  const roomCode = 'ABCD2345';
  const hostToken = 'a'.repeat(64);
  const createRes = await room.fetch(new Request(`https://room.internal/create/${roomCode}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ hostToken }),
  }));
  assert.equal(createRes.status, 201);

  const OriginalResponse = globalThis.Response;
  const OriginalWebSocketPair = globalThis.WebSocketPair;
  let lastServerSocket = null;

  async function connectSocket(role, extraHeaders = {}) {
    globalThis.WebSocketPair = class {
      constructor() {
        const client = createMockSocket();
        const server = createMockSocket();
        lastServerSocket = server;
        this[0] = client;
        this[1] = server;
      }
    };
    globalThis.Response = class extends OriginalResponse {
      constructor(body, init) {
        if (init && init.status === 101) {
          super(null, { status: 200 });
          this._wsStatus = 101;
          this.webSocket = init.webSocket;
          return;
        }
        super(body, init);
      }
      get status() { return this._wsStatus || super.status; }
    };
    try {
      const res = await room.fetch(new Request(`https://room.internal/connect/${roomCode}?role=${role}`, {
        method: 'GET',
        headers: extraHeaders,
      }));
      return { res, server: res.status === 101 ? lastServerSocket : null };
    } finally {
      globalThis.Response = OriginalResponse;
      globalThis.WebSocketPair = OriginalWebSocketPair;
    }
  }

  return {
    room,
    roomCode,
    hostToken,
    sockets,
    storageMap,
    getAlarmAt: () => alarmAt,
    connectSocket,
  };
}

const SAMPLE_STATE = {
  track: { songId: 7, rowKey: '歌', name: '歌', artist: '小松绿', assetVersion: '0123456789ab' },
  playing: true,
  positionSeconds: 12,
  playMode: 'list',
};

test('P1-20: ping, leave, close and playback control use independent rate limits without colliding after hello', async () => {
  const h = await createRoomHarness();
  const { server: host } = await h.connectSocket('host');
  assert.ok(host);

  // hello -> immediate ping -> immediate state -> immediate heartbeat collision check -> immediate close
  await h.room.webSocketMessage(host, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));
  assert.ok(host.sent.some(m => m.type === 'ready' && m.role === 'host'));

  // Right after hello (< 100ms), both ping and state must succeed (not rate_limited)
  await h.room.webSocketMessage(host, JSON.stringify({ type: 'ping', clientSentAtMs: 123 }));
  await h.room.webSocketMessage(host, JSON.stringify({ type: 'state', state: SAMPLE_STATE }));
  assert.equal(host.sent.filter(m => m.type === 'pong').length, 1);
  assert.equal(host.sent.filter(m => m.type === 'error' && m.code === 'rate_limited').length, 0);

  // Rapid duplicate ping IS rate-limited, rapid duplicate state IS rate-limited
  await h.room.webSocketMessage(host, JSON.stringify({ type: 'ping', clientSentAtMs: 124 }));
  await h.room.webSocketMessage(host, JSON.stringify({ type: 'heartbeat', state: SAMPLE_STATE }));
  assert.equal(host.sent.filter(m => m.type === 'error' && m.code === 'rate_limited').length, 2);

  // Member leave immediately after ping is never rate-limited
  const { server: member } = await h.connectSocket('member');
  await h.room.webSocketMessage(member, JSON.stringify({ type: 'ping', clientSentAtMs: 125 }));
  await h.room.webSocketMessage(member, JSON.stringify({ type: 'leave' }));
  assert.equal(member.closed, true);
  assert.equal(member.closeCode, 1000);

  // Host close immediately after rate-limited state/ping is never rate-limited
  await h.room.webSocketMessage(host, JSON.stringify({ type: 'close' }));
  assert.equal(host.sent.some(m => m.type === 'room_closed' && m.reason === 'host_closed'), true);
});

test('P1-21: replacing old host marks old socket replaced-host and does not broadcast hostConnected:false or schedule 30s close alarm', async () => {
  const h = await createRoomHarness();
  const { server: member } = await h.connectSocket('member');
  const { server: oldHost } = await h.connectSocket('host');
  await h.room.webSocketMessage(oldHost, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));

  member.sent.length = 0;

  const { server: newHost } = await h.connectSocket('host');
  await h.room.webSocketMessage(newHost, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));

  assert.equal(oldHost.closed, true);
  assert.equal(oldHost.closeCode, 4001);
  assert.equal(oldHost.deserializeAttachment().role, 'replaced-host');
  assert.equal(newHost.deserializeAttachment().role, 'host');

  // Simulate runtime invoking webSocketClose for the kicked old host
  await h.room.webSocketClose(oldHost, 4001, 'host replaced');

  const storedRoom = h.storageMap.get('room');
  assert.equal(storedRoom.hostDisconnectedAt, null);
  assert.equal(h.storageMap.get('alarmKind'), 'expiry');
  assert.equal(
    member.sent.some(m => m.type === 'presence' && m.hostConnected === false),
    false,
    'must not broadcast hostConnected:false when a new host replaced the old host'
  );
});

test('P1-23: full room rejects extra members but allows valid host reconnection/replacement', async () => {
  const h = await createRoomHarness();
  // Fill room to MAX_CONNECTIONS = 20 with 1 host + 19 members
  const { server: oldHost } = await h.connectSocket('host');
  await h.room.webSocketMessage(oldHost, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));
  for (let i = 0; i < 19; i++) {
    const { res } = await h.connectSocket('member');
    assert.equal(res.status, 101);
  }

  // 21st member is rejected with 429 room_full
  const extraMember = await h.connectSocket('member');
  assert.equal(extraMember.res.status, 429);

  // Invalid x-host-token on full room is rejected with 403
  const badHost = await h.connectSocket('host', { 'x-host-token': 'b'.repeat(64) });
  assert.equal(badHost.res.status, 403);

  // Valid x-host-token bypasses room_full and replaces old host
  const goodHost = await h.connectSocket('host', { 'x-host-token': h.hostToken });
  assert.equal(goodHost.res.status, 101);
  await h.room.webSocketMessage(goodHost.server, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));
  assert.equal(oldHost.closed, true);
  assert.equal(goodHost.server.deserializeAttachment().role, 'host');

  // Browser standard ?role=host (token in hello frame) also succeeds on full room (19 members + 1 host = 20)
  const browserHost = await h.connectSocket('host');
  assert.equal(browserHost.res.status, 101);
  await h.room.webSocketMessage(browserHost.server, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));
  assert.equal(goodHost.server.closed, true);
  assert.equal(browserHost.server.deserializeAttachment().role, 'host');
});

test('host-grace 30s alarm is preserved when members or unauthenticated hosts connect during grace window', async () => {
  const h = await createRoomHarness();
  const { server: host } = await h.connectSocket('host');
  await h.room.webSocketMessage(host, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));

  // Host disconnects -> schedules 30s host-grace alarm
  host.close(1001, 'going away');
  await h.room.webSocketClose(host, 1001, 'going away');
  const graceAlarmAt = h.getAlarmAt();
  assert.equal(h.storageMap.get('alarmKind'), 'host-grace');
  assert.ok(graceAlarmAt);
  const disconnectedAt = h.storageMap.get('room').hostDisconnectedAt;
  assert.equal(graceAlarmAt, disconnectedAt + 30_000);

  // Member joins during grace period -> must NOT overwrite host-grace alarm to +1h expiry
  const { res: memberRes } = await h.connectSocket('member');
  assert.equal(memberRes.status, 101);
  assert.equal(h.storageMap.get('alarmKind'), 'host-grace');
  assert.equal(h.getAlarmAt(), graceAlarmAt);

  // Unauthenticated pending-host connects without hello -> must NOT mutate room or overwrite alarm
  const lastActivityBefore = h.storageMap.get('room').lastActivityAt;
  const { res: pendingRes, server: pendingHost } = await h.connectSocket('host');
  assert.equal(pendingRes.status, 101);
  assert.equal(h.storageMap.get('alarmKind'), 'host-grace');
  assert.equal(h.getAlarmAt(), graceAlarmAt);
  assert.equal(h.storageMap.get('room').lastActivityAt, lastActivityBefore);

  // Once host authenticates via hello, hostDisconnectedAt clears and alarm restores to expiry
  await h.room.webSocketMessage(pendingHost, JSON.stringify({ type: 'hello', hostToken: h.hostToken }));
  assert.equal(h.storageMap.get('room').hostDisconnectedAt, null);
  assert.equal(h.storageMap.get('alarmKind'), 'expiry');
  assert.ok(h.getAlarmAt() > graceAlarmAt);
});
