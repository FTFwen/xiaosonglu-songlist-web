import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportLyricsAlignmentProtection, loadProtectionInventory, protectionOutputPath, main } from '../export_lyrics_alignment_protection.mjs';

const HASH = 'a'.repeat(64);
function put(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}
function fixture(t, count = 2) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrics-protection-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const songs = Array.from({ length: count }, (_, i) => ({ song_id: i + 1, song_name: `Song ${i + 1}`, row_key: `row-${i + 1}` }));
  const tracks = songs.map(s => ({ schemaVersion: 1, key: `song-${s.song_id}`, songId: s.song_id, songName: s.song_name, rowKey: s.row_key,
    audio: { url: `assets/audio/${s.song_id}.m4a`, sha256: HASH }, match: { status: 'matched', sourceId: 40 + s.song_id },
    alignment: { status: 'anchor_not_found', humanVerified: false } }));
  put(root, 'data/xiaosonglu/song_catalog.json', { songs });
  put(root, 'data/xiaosonglu/audio_index.json', { audios: Object.fromEntries(tracks.map(r => [r.rowKey, r.audio.url])) });
  put(root, 'js/app.js', 'const DERIVATIVE_TRACKS = [\n].map(([songName');
  for (const track of tracks) put(root, `data/lyrics/tracks/${track.key}.json`, track);
  put(root, 'data/lyrics/index.json', { count, processed: count, tracks: tracks.map(r => ({ key: r.key, songId: r.songId, songName: r.songName,
    path: `tracks/${r.key}.json`, matchStatus: r.match.status, alignmentStatus: r.alignment.status, sourceId: r.match.sourceId, audioSha256: r.audio.sha256 })) });
  return { root, tracks };
}
const shared = track => ({ key: track.key, rowKey: track.rowKey, audioSha256: track.audio.sha256, sourceId: track.match.sourceId, offsetSeconds: 0, updatedAt: '2026-12-02T03:00:00.000Z' });
const json = (data, status = 200, cache = 'no-store') => new Response(JSON.stringify(data), { status, headers: { 'cache-control': cache, 'content-type': 'application/json' } });
function fetcher(f, api = () => json({ ok: true, record: null }), remote = track => json(track)) {
  const calls = [];
  const fetchImpl = async (value, options) => {
    const url = new URL(value); calls.push({ url, options });
    const key = url.pathname === '/api/lyrics/offset' ? url.searchParams.get('key') : path.basename(url.pathname, '.json');
    const track = f.tracks.find(x => x.key === key);
    assert.ok(track, `Unexpected request: ${value}`);
    return url.pathname === '/api/lyrics/offset' ? api(track) : remote(track);
  };
  return { fetchImpl, calls };
}
async function run(f, fetchImpl) { return exportLyricsAlignmentProtection({ root: f.root, origin: 'https://fixture.invalid', fetchImpl, now: () => new Date('2026-12-02T03:00:00.000Z') }); }

 test('exports exact all-track inventory and distinguishes explicit empty from zero-offset shared protection', async t => {
  const f = fixture(t), before = loadProtectionInventory(f.root);
  const { fetchImpl, calls } = fetcher(f, track => json({ ok: true, record: track.songId === 1 ? shared(track) : null }));
  const snapshot = await run(f, fetchImpl);
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.generatedAt, '2026-12-02T03:00:00.000Z');
  assert.deepEqual(snapshot.inventory, before);
  assert.equal(snapshot.inventory.files.length, 4);
  assert.equal(snapshot.inventory.tracks.length, 2);
  assert.equal(snapshot.tracks[0].status, 'protected_shared');
  assert.equal(snapshot.tracks[0].record.offsetSeconds, 0);
  assert.equal(snapshot.tracks[0].eligible, false);
  assert.equal(snapshot.tracks[1].status, 'positively_empty_current');
  assert.equal(snapshot.tracks[1].eligible, true);
  assert.match(snapshot.emptyMeaning, /does not prove R2 object absence/);
  assert.deepEqual(loadProtectionInventory(f.root), before);
  assert.equal(fs.existsSync(path.join(f.root, '.tmp')), false);
  assert.equal(calls.length, 4);
  assert.equal(calls.filter(x => x.url.pathname === '/api/lyrics/offset').length, 2);
  for (const { options } of calls) {
    assert.equal(options.method, 'GET'); assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error'); assert.equal(options.headers['cache-control'], 'no-store');
    assert.ok(options.signal); assert.equal(options.body, undefined);
  }
});

for (const [name, handler] of [
  ['http failure', () => json({ ok: false, error: 'storage_unavailable' }, 503)],
  ['network failure', () => { throw Error('offline'); }],
  ['invalid JSON', () => new Response('{', { headers: { 'cache-control': 'no-store' } })],
  ['missing record', () => json({ ok: true })],
  ['false ok', () => json({ ok: false, record: null })],
  ['non-object response', () => json(null)],
  ['missing no-store', () => json({ ok: true, record: null }, 200, 'public, max-age=30')],
  ['undefined record represented as omitted', () => json({ ok: true, record: undefined })],
]) test(`fails closed per track on ${name} and still queries every key`, async t => {
  const f = fixture(t), { fetchImpl, calls } = fetcher(f, track => track.songId === 1 ? handler() : json({ ok: true, record: null }));
  const snapshot = await run(f, fetchImpl);
  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.tracks[0].status, 'blocked'); assert.equal(snapshot.tracks[0].protected, true); assert.equal(snapshot.tracks[0].eligible, false);
  assert.equal(snapshot.tracks[1].eligible, true);
  assert.deepEqual(calls.filter(x => x.url.pathname === '/api/lyrics/offset').map(x => x.url.searchParams.get('key')), ['song-1', 'song-2']);
});

for (const [name, change] of [
  ['key', r => { r.key = 'song-9'; }], ['rowKey', r => { r.rowKey = 'other'; }],
  ['hash', r => { r.audioSha256 = 'b'.repeat(64); }], ['source', r => { r.sourceId = 99; }],
  ['offset range', r => { r.offsetSeconds = 601; }], ['offset precision', r => { r.offsetSeconds = 1.2345; }],
  ['offset type', r => { r.offsetSeconds = '0'; }], ['date', r => { r.updatedAt = 'invalid'; }],
]) test(`protects mismatched/malformed shared ${name}`, async t => {
  const f = fixture(t, 1), { fetchImpl } = fetcher(f, track => { const record = shared(track); change(record); return json({ ok: true, record }); });
  const snapshot = await run(f, fetchImpl);
  assert.equal(snapshot.tracks[0].status, 'blocked'); assert.equal(snapshot.tracks[0].eligible, false);
});

for (const [name, change] of [
  ['key', r => { r.key = 'song-9'; }], ['songId', r => { r.songId = -1; }],
  ['rowKey', r => { r.rowKey = 'other'; }], ['hash', r => { r.audio.sha256 = 'b'.repeat(64); }],
  ['source', r => { r.match.sourceId = 99; }], ['audio URL', r => { r.audio.url = 'other.m4a'; }],
]) test(`explicit empty is blocked when deployed canonical ${name} differs`, async t => {
  const f = fixture(t, 1), { fetchImpl } = fetcher(f, undefined, track => { const remote = structuredClone(track); change(remote); return json(remote); });
  const snapshot = await run(f, fetchImpl);
  assert.equal(snapshot.tracks[0].status, 'blocked'); assert.equal(snapshot.tracks[0].protected, true);
});

test('local unavailable track fails closed but receives a public GET', async t => {
  const f = fixture(t), bad = structuredClone(f.tracks[0]); bad.audio.sha256 = null;
  put(f.root, 'data/lyrics/tracks/song-1.json', bad);
  const { fetchImpl, calls } = fetcher(f);
  const snapshot = await run(f, fetchImpl);
  assert.equal(snapshot.tracks[0].status, 'blocked');
  assert.equal(snapshot.tracks[1].eligible, true);
  assert.equal(calls.filter(x => x.url.pathname === '/api/lyrics/offset').length, 2);
});

test('local human-verified calibration stays protected even with explicit shared empty', async t => {
  const f = fixture(t, 1); f.tracks[0].alignment.humanVerified = true;
  put(f.root, 'data/lyrics/tracks/song-1.json', f.tracks[0]);
  const snapshot = await run(f, fetcher(f).fetchImpl);
  assert.equal(snapshot.tracks[0].status, 'protected_local'); assert.equal(snapshot.tracks[0].eligible, false);
});

test('concurrent local changes invalidate all observations', async t => {
  const f = fixture(t), { fetchImpl } = fetcher(f, track => {
    if (track.songId === 2) put(f.root, 'data/lyrics/tracks/song-1.json', { ...f.tracks[0], changed: true });
    return json({ ok: true, record: null });
  });
  const snapshot = await run(f, fetchImpl);
  assert.equal(snapshot.complete, false);
  assert.ok(snapshot.tracks.every(x => x.protected && !x.eligible && x.error === 'inventory_changed_during_export'));
});

test('exact inventory binding changes on source byte or track byte changes', t => {
  const f = fixture(t, 1), first = loadProtectionInventory(f.root);
  put(f.root, 'data/lyrics/tracks/song-1.json', { ...f.tracks[0], extra: true });
  const second = loadProtectionInventory(f.root); assert.notEqual(first.sha256, second.sha256);
  put(f.root, 'js/app.js', 'const DERIVATIVE_TRACKS = [\n].map(([songName\n// comment');
  assert.notEqual(second.sha256, loadProtectionInventory(f.root).sha256);
});

test('rejects incomplete/foreign inventory before network', async t => {
  const f = fixture(t, 1);
  put(f.root, 'data/lyrics/tracks/song-99.json', {});
  await assert.rejects(run(f, () => { throw Error('must not fetch'); }), /Track directory differs/);
});

test('requests remain serial even when responses resolve asynchronously', async t => {
  const f = fixture(t, 3), base = fetcher(f).fetchImpl;
  let active = 0, maximum = 0;
  const fetchImpl = async (...args) => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setImmediate(resolve));
    try { return await base(...args); } finally { active--; }
  };
  const snapshot = await run(f, fetchImpl);
  assert.equal(maximum, 1); assert.equal(snapshot.tracks.length, 3);
});

test('built-in derivative rows are included with negative song identity', async t => {
  const f = fixture(t, 1);
  put(f.root, 'js/app.js', "const DERIVATIVE_TRACKS = [\n['Fixture', 'Artist', 'fixture.mp3', 'abcdef']\n].map(([songName");
  const track = { ...structuredClone(f.tracks[0]), key: 'derivative-1101', songId: -1101, songName: '小松绿-Fixture', rowKey: '小松绿-Fixture' };
  track.audio.url = 'assets/derivative/fixture.mp3?v=abcdef';
  f.tracks.push(track);
  put(f.root, 'data/lyrics/tracks/derivative-1101.json', track);
  const file = path.join(f.root, 'data/lyrics/index.json'), index = JSON.parse(fs.readFileSync(file, 'utf8'));
  index.count = index.processed = 2;
  index.tracks.push({ key: track.key, songId: track.songId, songName: track.songName, path: `tracks/${track.key}.json`, matchStatus: track.match.status,
    alignmentStatus: track.alignment.status, sourceId: track.match.sourceId, audioSha256: track.audio.sha256 });
  put(f.root, 'data/lyrics/index.json', index);
  const snapshot = await run(f, fetcher(f).fetchImpl);
  assert.equal(snapshot.counts.total, 2); assert.equal(snapshot.complete, true);
  assert.equal(snapshot.inventory.tracks.find(x => x.key === track.key).songId, -1101);
  assert.equal(snapshot.tracks.find(x => x.key === track.key).eligible, true);
});

test('missing local manual verification flag cannot become eligible', async t => {
  const f = fixture(t, 1); delete f.tracks[0].alignment.humanVerified;
  put(f.root, 'data/lyrics/tracks/song-1.json', f.tracks[0]);
  const snapshot = await run(f, fetcher(f).fetchImpl);
  assert.equal(snapshot.tracks[0].error, 'local_verification_state_missing');
  assert.equal(snapshot.tracks[0].protected, true);
});

test('CLI output is mandatory, new, confined to .tmp and cannot traverse links', async t => {
  const f = fixture(t, 1);
  for (const value of [undefined, 'data/lyrics/tracks/song-1.json', '.tmp/../index.json', '.tmp/file.txt']) assert.throws(() => protectionOutputPath(f.root, value), /--output/);
  assert.equal(protectionOutputPath(f.root, '.tmp/protection.json'), path.join(f.root, '.tmp/protection.json'));
  put(f.root, '.tmp/existing.json', {});
  assert.throws(() => protectionOutputPath(f.root, '.tmp/existing.json'), /already exists/);
  await assert.rejects(main(['--root', f.root]), /--output/);
  await assert.rejects(main(['--unknown=1']), /Unknown/);
  await assert.rejects(main(['--output=a', '--output=b']), /duplicate/);
  fs.symlinkSync(path.join(f.root, 'data'), path.join(f.root, '.tmp/link'), 'junction');
  assert.throws(() => protectionOutputPath(f.root, '.tmp/link/new.json'), /link\/reparse/);
});
