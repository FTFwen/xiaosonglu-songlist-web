import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { currentAlignmentFingerprint, LIVE_ALIGNMENT_ALGORITHM_VERSION } from '../live_lyrics_fingerprint.mjs';

const moduleSource = await readFile(new URL('../../js/lyrics-pip.js', import.meta.url), 'utf8');
const baseURI = 'https://example.test/player/';
const audioHash = createHash('sha256').update('local section audio fixture').digest('hex');
const audioURL = `assets/audio/fixture.m4a?v=${audioHash.slice(0, 16)}`;

class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, callback) { const list = this.listeners.get(type) || []; list.push(callback); this.listeners.set(type, list); }
  removeEventListener(type, callback) { this.listeners.set(type, (this.listeners.get(type) || []).filter(fn => fn !== callback)); }
  emit(type, fields = {}) {
    const event = { type, target: this, preventDefault() { this.defaultPrevented = true; }, ...fields };
    for (const callback of [...(this.listeners.get(type) || [])]) callback.call(this, event);
    return event;
  }
}
class Element extends Events {
  constructor(tagName) {
    super(); this.tagName = tagName.toUpperCase(); this.children = []; this.parentNode = null;
    this.attributes = new Map(); this.className = ''; this.hidden = false; this.disabled = false;
    this.scrollTop = 0; this.clientHeight = 200; this.clientTop = 0; this._text = '';
    const classes = () => new Set(this.className.split(/\s+/).filter(Boolean));
    this.classList = {
      contains: name => classes().has(name),
      add: (...names) => { const set = classes(); names.forEach(name => set.add(name)); this.className = [...set].join(' '); },
      remove: (...names) => { const set = classes(); names.forEach(name => set.delete(name)); this.className = [...set].join(' '); },
      toggle: (name, force) => { const enabled = force === undefined ? !classes().has(name) : !!force; this.classList[enabled ? 'add' : 'remove'](name); return enabled; },
    };
  }
  set textContent(value) { this.replaceChildren(); this._text = String(value); }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  appendChild(node) { this.children.push(node); node.parentNode = this; return node; }
  replaceChildren(...nodes) { for (const child of this.children) child.parentNode = null; this.children = []; this._text = ''; nodes.forEach(node => this.appendChild(node)); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  getBoundingClientRect() { return { top: 0, height: this.classList.contains('lp-line') ? 45 : this.clientHeight }; }
  scrollTo(options) { this.scrollTop = options.top; }
  click() { if (!this.disabled) this.emit('click'); }
}
class Document extends Events {
  constructor() {
    super(); this.baseURI = baseURI; this.documentElement = new Element('html');
    this.head = new Element('head'); this.body = new Element('body');
  }
  createElement(tag) { return new Element(tag); }
  createElementNS(_, tag) { return new Element(tag); }
}
class PipWindow extends Events {
  constructor() { super(); this.document = new Document(); this.closed = false; this.frames = new Map(); this.frameId = 0; }
  requestAnimationFrame(callback) { const id = ++this.frameId; this.frames.set(id, callback); return id; }
  cancelAnimationFrame(id) { this.frames.delete(id); }
  matchMedia() { return { matches: true }; }
  close() { if (!this.closed) { this.closed = true; this.emit('pagehide'); } }
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function settle() { for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve)); }
function descendants(node) { return node.children.flatMap(child => [child, ...descendants(child)]); }
function byClass(pip, name) { return descendants(pip.document.body).filter(node => node.classList.contains(name)); }
function control(pip, label) {
  const node = descendants(pip.document.body).find(node => node.tagName === 'BUTTON' && node.getAttribute('aria-label') === label);
  assert.ok(node, `missing control: ${label}`); return node;
}
function text(pip, name) { const nodes = byClass(pip, name); assert.equal(nodes.length, 1); return nodes[0].textContent; }
function lyricTexts(pip) { return byClass(pip, 'lp-line').map(node => node.textContent); }
function activeTexts(pip) { return byClass(pip, 'is-active').map(node => node.textContent); }
function sharedResponse(record) { return { ok: true, json: async () => ({ ok: true, record }) }; }
function sharedRecord(offsetSeconds = 0) {
  return { key: 'song-7', rowKey: 'fixture-row', audioSha256: audioHash, sourceId: 42,
    offsetSeconds, updatedAt: '2026-12-02T00:00:00.000Z' };
}
function fixture() {
  const record = {
    songId: 7, key: 'song-7', rowKey: 'fixture-row', audio: { url: audioURL, sha256: audioHash },
    match: { status: 'matched', sourceId: 42, sourcePath: 'sources/42.json', selected: { id: 42 } },
    alignment: { status: 'asr_local_section_candidate', offsetSeconds: 8, humanVerified: false, audioDurationSeconds: 30 },
  };
  record.alignment.liveSectionAlignment = {
    schemaVersion: 1, method: 'whole-live-asr+known-text-sections', model: 'whisper-medium',
    key: record.key, rowKey: record.rowKey, audioSha256: audioHash, sourceId: 42, humanVerified: false,
    alignmentAlgorithmVersion: LIVE_ALIGNMENT_ALGORITHM_VERSION, alignmentGeneratorSha256: currentAlignmentFingerprint(),
    evidenceSha256: 'e'.repeat(64), sections: [{ sourceIndices: [0, 2] }],
    lines: [
      { sourceIndex: 0, sourceTime: 1, sourceText: 'first line', audioStart: 3, audioEnd: 4, tokenProbabilityMedian: .9 },
      { sourceIndex: 2, sourceTime: 20, sourceText: 'last line', audioStart: 22, audioEnd: 23, tokenProbabilityMedian: .8 },
    ],
  };
  return {
    track: { songId: 7, rowKey: 'fixture-row', name: 'Local fixture', artist: 'Fixture artist', audioUrl: audioURL }, record,
    source: { id: 42, track: { id: 42 }, platform: 'netease', lines: [{ t: 1, text: 'first line' }, { t: 10, text: 'middle line' }, { t: 20, text: 'last line' }] },
  };
}
function harness(t, config = {}) {
  const data = config.data || fixture(), host = new Events(), button = new Element('button'), audio = new Events();
  Object.assign(audio, { currentTime: 0, paused: true, ended: false, seeking: false, volume: .8, muted: false });
  const notifications = [], windows = [], fetches = [];
  let selected = data.track, liked = false;
  Object.assign(host, {
    document: new Document(), isSecureContext: true, console: { warn: message => notifications.push(message) },
    setInterval: () => 1, clearInterval: () => {},
    fetch: async (input, options) => {
      const url = new URL(input, baseURI); fetches.push({ url, options });
      if (config.fetch) { const response = config.fetch(url, options); if (response !== undefined) return response; }
      if (url.pathname === '/api/lyrics/offset') return sharedResponse(null);
      const payload = url.pathname.endsWith('/tracks/song-7.json') ? data.record : url.pathname.endsWith('/sources/42.json') ? data.source : null;
      assert.ok(payload, `unexpected fetch: ${url.href}`);
      return { ok: true, json: async () => structuredClone(payload),
        arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(payload)).buffer };
    },
    documentPictureInPicture: { requestWindow: () => { const pip = new PipWindow(); windows.push(pip); return Promise.resolve(pip); } },
  });
  host.crypto = webcrypto;
  const context = vm.createContext({ window: host, URL, AbortController, Uint8Array, TextDecoder });
  vm.runInContext(moduleSource, context, { filename: 'js/lyrics-pip.js' });
  const api = host.XSLLyricsPip.init({ button, audio, getTrack: () => selected, getFavorite: () => liked,
    showMessage: message => notifications.push(message), setVolume: value => { audio.volume = value; } });
  const h = { data, audio, notifications, fetches, api,
    open: async () => { button.click(); await settle(); assert.deepEqual(notifications, []); return windows.at(-1); },
    seek: time => { audio.currentTime = time; audio.emit('timeupdate'); },
  };
  t.after(() => api.close());
  return h;
}

test('V3 raw source verification and shared zero preserve safe timing fallbacks', async t => {
  const sample = () => {
    const data = fixture();
    data.source.lines = ['first line', 'inferred line', 'third line', 'fourth line', 'fifth line', 'omitted line']
      .map((text,index) => ({ t: index * 4 + 1, text }));
    const lines = data.source.lines.slice(0,5).map(({ t, text },sourceIndex) => ({
      sourceIndex, sourceTime:t, sourceText:text, audioStart:t+2, audioEnd:t+(sourceIndex===1?2.05:3),
      similarity:sourceIndex===1?null:.9, kind:sourceIndex===1?'interpolated':'observed',
    }));
    Object.assign(data.record.alignment.liveSectionAlignment, { lines, sections:[{sourceIndices:[0,1,2,3,4]}],
      alignmentAlgorithmVersion:3, alignmentGeneratorSha256:currentAlignmentFingerprint(undefined,3), durationSeconds:30,
      sourceSha256:createHash('sha256').update(JSON.stringify(data.source)).digest('hex') });
    return data;
  };
  const local = harness(t,{data:sample()});
  const localPip = await local.open();
  for (let attempt=0; lyricTexts(localPip).length!==5 && attempt<5; attempt++) await settle();
  assert.equal(lyricTexts(localPip).length,5);
  local.seek(7);
  assert.deepEqual(activeTexts(localPip),['inferred line']);
  local.api.close();

  const staleData = sample();
  staleData.source.changedMetadata = true;
  const stalePip = await harness(t,{data:staleData}).open();
  for (let attempt=0; lyricTexts(stalePip).length!==6 && attempt<10; attempt++) await new Promise(r => setTimeout(r, 5));
  assert.equal(lyricTexts(stalePip).length,6);

  const sharedPip = await harness(t,{data:sample(), fetch: url =>
    url.pathname==='/api/lyrics/offset'?sharedResponse(sharedRecord(0)):undefined}).open();
  for (let attempt=0; lyricTexts(sharedPip).length!==6 && attempt<10; attempt++) await new Promise(r => setTimeout(r, 5));
  assert.equal(lyricTexts(sharedPip).length,6);
});

test('frontend generator lock matches the currently deployed Python algorithm', () => {
  assert.ok(moduleSource.includes(`const LOCAL_ALGORITHM_VERSION = ${LIVE_ALIGNMENT_ALGORITHM_VERSION};`));
  assert.ok(moduleSource.includes(`const LOCAL_GENERATOR_SHA256 = '${currentAlignmentFingerprint()}';`));
  assert.ok(moduleSource.includes(`const FUZZY_GENERATOR_SHA256 = '${currentAlignmentFingerprint(undefined,3)}';`));
});

test('explicit shared null applies only accepted local lines at audioStart plus manual adjustment', async t => {
  const h = harness(t), pip = await h.open();
  assert.deepEqual(lyricTexts(pip), ['first line', 'last line'], 'the unaccepted middle line is not filled in');
  assert.match(text(pip, 'lp-shared-status'), /局部逐行时间.*机器草稿/);
  assert.equal(control(pip, '上传偏移').title, '只上传当前全局偏移，不覆盖局部时间线');
  for (const [time, expected] of [[2.99, []], [3, ['first line']], [18, ['first line']], [22, ['last line']]]) {
    h.seek(time); assert.deepEqual(activeTexts(pip), expected, `time ${time}`);
  }
  control(pip, '+0.5 秒').click(); h.seek(22); assert.deepEqual(activeTexts(pip), ['first line']);
  h.seek(22.5); assert.deepEqual(activeTexts(pip), ['last line']);
  assert.equal(text(pip, 'lp-offset'), '局部微调 0.5 秒', 'legacy offsetSeconds=8 is not added to local lines');
});

test('local timing waits for the shared GET result instead of rendering from the candidate immediately', async t => {
  const pending = deferred();
  const h = harness(t, { fetch: url => url.pathname === '/api/lyrics/offset' ? pending.promise : undefined });
  const pip = await h.open();
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(18); assert.deepEqual(activeTexts(pip), ['middle line'], 'classic offset=8 remains in force while GET is pending');
  pending.resolve(sharedResponse(null)); await settle();
  assert.deepEqual(lyricTexts(pip), ['first line', 'last line']);
  h.seek(18); assert.deepEqual(activeTexts(pip), ['first line']);
});

test('a later shared GET failure deactivates previously accepted local timing', async t => {
  let reads = 0;
  const h = harness(t, { fetch: url => {
    if (url.pathname !== '/api/lyrics/offset') return;
    reads += 1; return reads === 1 ? sharedResponse(null) : { ok: false, status: 503 };
  } });
  const pip = await h.open();
  assert.deepEqual(lyricTexts(pip), ['first line', 'last line']);
  control(pip, '重读共享偏移').click(); await settle();
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(18); assert.deepEqual(activeTexts(pip), ['middle line']);
  assert.match(text(pip, 'lp-shared-status'), /读取失败.*回退完整歌词/);
});

test('a shared record fully overrides local timing even after a local edit', async t => {
  const pending = deferred();
  const h = harness(t, { fetch: url => url.pathname === '/api/lyrics/offset' ? pending.promise : undefined });
  const pip = await h.open(); control(pip, '+0.5 秒').click();
  pending.resolve(sharedResponse(sharedRecord(0))); await settle();
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(10.5); assert.deepEqual(activeTexts(pip), ['middle line']);
  h.seek(20.5); assert.deepEqual(activeTexts(pip), ['last line']);
  assert.equal(text(pip, 'lp-offset'), '偏移 0.5 秒');
  assert.match(text(pip, 'lp-shared-status'), /已应用共享偏移/);
  assert.equal(control(pip, '上传偏移').title, '上传偏移');
});

for (const [name, response] of [
  ['HTTP failure', { ok: false, status: 503 }],
  ['missing record', sharedResponse(undefined)],
  ['wrong shared identity', sharedResponse({ ...sharedRecord(0), sourceId: 99 })],
]) test(`${name} is not treated as shared null and retains full classic lyrics`, async t => {
  const h = harness(t, { fetch: url => url.pathname === '/api/lyrics/offset' ? response : undefined });
  const pip = await h.open();
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(18); assert.deepEqual(activeTexts(pip), ['middle line']);
  assert.match(text(pip, 'lp-shared-status'), /读取失败/);
  assert.equal(control(pip, '上传偏移').title, '上传偏移');
});

for (const [name, mutate] of [
  ['source text', live => { live.lines[0].sourceText = 'tampered'; }],
  ['source time', live => { live.lines[0].sourceTime = 1.01; }],
  ['source index', live => { live.lines[0].sourceIndex = 1; }],
  ['unaccepted section line', live => { live.sections = [{ sourceIndices: [0, 1, 2] }]; }],
  ['confidence', live => { live.lines[0].tokenProbabilityMedian = .01; }],
  ['audio duration', live => { live.lines[1].audioEnd = 31; }],
  ['human verification claim', live => { live.humanVerified = true; }],
  ['algorithm version', live => { live.alignmentAlgorithmVersion = 1; }],
  ['generator fingerprint', live => { live.alignmentGeneratorSha256 = 'f'.repeat(64); }],
]) test(`invalid local ${name} is discarded without hiding the song lyrics`, async t => {
  const data = fixture(); mutate(data.record.alignment.liveSectionAlignment);
  const h = harness(t, { data }), pip = await h.open();
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(18); assert.deepEqual(activeTexts(pip), ['middle line'], 'fallback uses legacy offset=8');
  assert.doesNotMatch(text(pip, 'lp-shared-status'), /局部逐行时间/);
});

for (const field of ['key', 'rowKey', 'audioSha256', 'sourceId']) test(`local identity cache miss (${field}) cannot apply stale timings`, async t => {
  const data = fixture();
  data.record.alignment.liveSectionAlignment[field] = field === 'sourceId' ? 99 : field === 'audioSha256' ? '0'.repeat(64) : 'stale';
  const h = harness(t, { data }), pip = await h.open();
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(18); assert.deepEqual(activeTexts(pip), ['middle line']);
  assert.doesNotMatch(text(pip, 'lp-shared-status'), /局部逐行时间/);
});

test('invalid local data falls back to a valid affine timeline after shared null', async t => {
  const data = fixture();
  data.record.alignment.liveSectionAlignment.lines[0].sourceText = 'tampered';
  data.record.alignment.timeline = { scale: 1, interceptSeconds: 2 };
  const h = harness(t, { data }), pip = await h.open();
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(12); assert.deepEqual(activeTexts(pip), ['middle line']);
  assert.match(text(pip, 'lp-shared-status'), /时间轴校正/);
});

test('local upload sends only the global offset, preserves no line times, then honors the shared record', async t => {
  const pending = deferred(); let submitted;
  const h = harness(t, { fetch: (url, options) => {
    if (url.pathname !== '/api/lyrics/offset') return;
    if (options.method === 'GET') return sharedResponse(null);
    submitted = JSON.parse(options.body); return pending.promise;
  } });
  const pip = await h.open(); control(pip, '+0.5 秒').click(); control(pip, '上传偏移').click();
  assert.deepEqual(submitted, { key: 'song-7', rowKey: 'fixture-row', audioSha256: audioHash, sourceId: 42, offsetSeconds: .5 });
  assert.equal(Object.hasOwn(submitted, 'lines'), false); assert.equal(Object.hasOwn(submitted, 'liveSectionAlignment'), false);
  pending.resolve(sharedResponse(sharedRecord(.5))); await settle();
  assert.match(text(pip, 'lp-shared-status'), /只上传当前全局偏移，不覆盖局部时间线/);
  assert.deepEqual(lyricTexts(pip), ['first line', 'middle line', 'last line']);
  h.seek(20.5); assert.deepEqual(activeTexts(pip), ['last line']);
});
