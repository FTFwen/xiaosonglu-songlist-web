import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { currentTracks } from './validate_lyrics.mjs';

const KEY = /^(song|derivative)-([1-9]\d{0,14})$/;
const HASH = /^[a-f0-9]{64}$/;
const API_MATCHES = new Set(['matched', 'candidate', 'candidate_review_required', 'version_review_required']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const read = file => fs.readFileSync(file, 'utf8');
const validRow = value => typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);

function canonical(record, expected) {
  const match = KEY.exec(expected.key);
  if (!match || !object(record) || record.key !== expected.key || record.songId !== expected.songId ||
      record.songId !== Number(match[2]) * (match[1] === 'derivative' ? -1 : 1) ||
      !validRow(record.rowKey) || record.rowKey !== expected.rowKey ||
      record.audio?.url !== expected.audioUrl || !HASH.test(record.audio?.sha256 || '') ||
      !Number.isSafeInteger(record.match?.sourceId) || record.match.sourceId <= 0 ||
      !API_MATCHES.has(record.match?.status)) throw Error('canonical_identity_invalid_or_unavailable');
  return { key: record.key, rowKey: record.rowKey, audioSha256: record.audio.sha256, sourceId: record.match.sourceId };
}

function sameIdentity(record, expected) {
  return object(record) && ['key', 'rowKey', 'audioSha256', 'sourceId'].every(field => record[field] === expected[field]);
}

// Bind exact source bytes and the authoritative catalog-derived list, not just a count.
export function loadProtectionInventory(root) {
  root = path.resolve(root);
  const files = ['data/xiaosonglu/song_catalog.json', 'data/xiaosonglu/audio_index.json', 'js/app.js', 'data/lyrics/index.json'];
  const bindings = files.map(relative => ({ path: relative, sha256: sha256(read(path.join(root, relative))) }));
  const expected = currentTracks(root).sort((a, b) => a.key.localeCompare(b.key, 'en'));
  if (new Set(expected.map(x => x.key)).size !== expected.length || new Set(expected.map(x => x.rowKey)).size !== expected.length) throw Error('Duplicate current inventory identity');
  const index = JSON.parse(read(path.join(root, 'data/lyrics/index.json')));
  if (!Array.isArray(index.tracks) || index.count !== expected.length || index.processed !== expected.length || index.tracks.length !== expected.length) throw Error('Incomplete current lyrics index');
  const entries = new Map();
  for (const entry of index.tracks) {
    if (!object(entry) || entries.has(entry.key) || !expected.some(x => x.key === entry.key) || entry.path !== `tracks/${entry.key}.json`) throw Error('Invalid current lyrics index identity');
    entries.set(entry.key, entry);
  }
  const actualFiles = fs.readdirSync(path.join(root, 'data/lyrics/tracks')).sort();
  const expectedFiles = expected.map(x => `${x.key}.json`).sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) throw Error('Track directory differs from current inventory');
  const tracks = expected.map(item => {
    const relative = `data/lyrics/tracks/${item.key}.json`;
    let raw, record, identity = null, localError = null;
    try {
      raw = read(path.join(root, relative));
      record = JSON.parse(raw);
      identity = canonical(record, item);
      if (typeof record.alignment?.humanVerified !== 'boolean') throw Error('local_verification_state_missing');
      const entry = entries.get(item.key);
      if (record.songName !== item.songName || entry.songName !== item.songName || entry.songId !== item.songId ||
          entry.audioSha256 !== identity.audioSha256 || entry.sourceId !== identity.sourceId ||
          entry.matchStatus !== record.match.status || entry.alignmentStatus !== record.alignment?.status) throw Error('index_track_identity_mismatch');
    } catch (error) { localError = error.message; }
    return { ...item, path: relative, trackSha256: raw === undefined ? null : sha256(raw), identity,
      humanVerified: record?.alignment?.humanVerified === true, localError };
  });
  const inventory = { files: bindings, tracks };
  return { ...inventory, sha256: sha256(JSON.stringify(inventory)) };
}

function publicOrigin(value) {
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw Error('--origin must be an HTTP(S) origin');
  return url.origin;
}

async function getJson(fetchImpl, url, timeoutMs) {
  const response = await fetchImpl(url, { method: 'GET', cache: 'no-store', redirect: 'error',
    headers: { accept: 'application/json', 'cache-control': 'no-store' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok || response.status !== 200) throw Error(`http_${response.status}`);
  if (!(response.headers.get('cache-control') || '').toLowerCase().split(',').some(x => x.trim() === 'no-store') && new URL(url).pathname === '/api/lyrics/offset') throw Error('api_cache_not_no_store');
  return response.json();
}

// Serial, public GET requests only. Fail closed independently for every selected track.
export async function exportLyricsAlignmentProtection({ root = process.cwd(), origin = 'https://viridis.love', fetchImpl = globalThis.fetch, now = () => new Date(), timeoutMs = 15000, keys = null } = {}) {
  origin = publicOrigin(origin);
  if (typeof fetchImpl !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw Error('Invalid fetch/timeout configuration');
  const inventory = loadProtectionInventory(root), startedAt = now().toISOString(), tracks = [];
  let selected = inventory.tracks;
  if (keys !== null) {
    if (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length || keys.some(key => !KEY.test(key))) {
      throw Error('Invalid or duplicate protection keys');
    }
    const byKey = new Map(inventory.tracks.map(track => [track.key, track]));
    selected = keys.map(key => {
      if (!byKey.has(key)) throw Error(`Unknown current track key: ${key}`);
      return byKey.get(key);
    });
  }
  for (const track of selected) {
    const result = { key: track.key, rowKey: track.rowKey, audioSha256: track.identity?.audioSha256 ?? null,
      sourceId: track.identity?.sourceId ?? null, status: 'blocked', protected: true, eligible: false, record: null };
    let payload, error = track.localError;
    // Always query the API for every selected key, including locally unavailable tracks.
    try {
      const url = new URL('/api/lyrics/offset', origin); url.searchParams.set('key', track.key);
      payload = await getJson(fetchImpl, url.href, timeoutMs);
    } catch (cause) { error ||= `offset_${cause.message}`; }
    if (!error) {
      try {
        const deployed = await getJson(fetchImpl, new URL(`/${track.path}`, origin).href, timeoutMs);
        const deployedIdentity = canonical(deployed, track);
        if (!sameIdentity(deployedIdentity, track.identity)) throw Error('deployed_identity_mismatch');
        if (!object(payload) || payload.ok !== true || !Object.hasOwn(payload, 'record')) throw Error('invalid_offset_envelope');
        if (payload.record === null) {
          result.status = track.humanVerified ? 'protected_local' : 'positively_empty_current';
          result.protected = track.humanVerified;
          result.eligible = !track.humanVerified;
        } else {
          const record = payload.record;
          if (!sameIdentity(record, track.identity)) throw Error('shared_identity_mismatch');
          if (typeof record.offsetSeconds !== 'number' || !Number.isFinite(record.offsetSeconds) || Math.abs(record.offsetSeconds) > 600 ||
              (Math.round(record.offsetSeconds * 1000) / 1000 || 0) !== record.offsetSeconds ||
              typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt))) throw Error('invalid_shared_record');
          result.status = 'protected_shared';
          result.record = Object.fromEntries(['key', 'rowKey', 'audioSha256', 'sourceId', 'offsetSeconds', 'updatedAt'].map(field => [field, record[field]]));
        }
      } catch (cause) { error = cause.message; }
    }
    if (error) result.error = error;
    tracks.push(result);
  }
  // A concurrent local sync invalidates the whole snapshot; never authorize stale inventory.
  const unchanged = loadProtectionInventory(root).sha256 === inventory.sha256;
  if (!unchanged) for (const track of tracks) Object.assign(track, { status: 'blocked', protected: true, eligible: false, error: 'inventory_changed_during_export' });
  const counts = { total: tracks.length, protectedShared: 0, protectedLocal: 0, positivelyEmptyCurrent: 0, blocked: 0 };
  for (const track of tracks) counts[({ protected_shared: 'protectedShared', protected_local: 'protectedLocal', positively_empty_current: 'positivelyEmptyCurrent', blocked: 'blocked' })[track.status]]++;
  return { schemaVersion: 1, kind: 'lyrics-alignment-protection', startedAt, generatedAt: now().toISOString(), origin,
    scope: keys === null ? 'all current catalog tracks and built-in derivatives' : 'selected current catalog tracks and built-in derivatives',
    emptyMeaning: 'Explicit API record:null after deployed canonical identity validation; no current valid shared record. The API also hides stale/invalid stored records; this does not prove R2 object absence.',
    consistency: 'Read-only observations, not an atomic server snapshot. Re-export before applying changes; inventory binding alone does not prevent later shared edits.',
    inventory, complete: unchanged && counts.blocked === 0, counts, tracks };
}

export async function inspectTrackProtection({ root = process.cwd(), key, origin = 'https://viridis.love', fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  const inventory = loadProtectionInventory(root);
  const track = inventory.tracks.find(item => item.key === key);
  if (!track) throw Error('Unknown current track key');
  const result = { key: track.key, rowKey: track.rowKey, audioSha256: track.identity?.audioSha256 ?? null,
    sourceId: track.identity?.sourceId ?? null, status: 'blocked', protected: true, eligible: false, record: null };
  let payload, error = track.localError;
  try {
    const url = new URL('/api/lyrics/offset', publicOrigin(origin));
    url.searchParams.set('key', track.key);
    payload = await getJson(fetchImpl, url.href, timeoutMs);
    if (!error) {
      const deployed = await getJson(fetchImpl, new URL(`/${track.path}`, publicOrigin(origin)).href, timeoutMs);
      const deployedIdentity = canonical(deployed, track);
      if (!sameIdentity(deployedIdentity, track.identity)) throw Error('deployed_identity_mismatch');
      if (!object(payload) || payload.ok !== true || !Object.hasOwn(payload, 'record')) throw Error('invalid_offset_envelope');
      if (payload.record === null) {
        result.status = track.humanVerified ? 'protected_local' : 'positively_empty_current';
        result.protected = track.humanVerified;
        result.eligible = !track.humanVerified;
      } else {
        const record = payload.record;
        if (!sameIdentity(record, track.identity)) throw Error('shared_identity_mismatch');
        if (typeof record.offsetSeconds !== 'number' || !Number.isFinite(record.offsetSeconds) || Math.abs(record.offsetSeconds) > 600 ||
            (Math.round(record.offsetSeconds * 1000) / 1000 || 0) !== record.offsetSeconds ||
            typeof record.updatedAt !== 'string' || !Number.isFinite(Date.parse(record.updatedAt))) throw Error('invalid_shared_record');
        result.status = 'protected_shared';
        result.record = Object.fromEntries(['key', 'rowKey', 'audioSha256', 'sourceId', 'offsetSeconds', 'updatedAt'].map(field => [field, record[field]]));
      }
    }
  } catch (cause) { error ||= cause.message; }
  if (error) result.error = error;
  return { result, inventorySha256: inventory.sha256 };
}

// Output must be explicit, new, and below .tmp; reject symlink/junction ancestors.
export function protectionOutputPath(root, output) {
  if (!output) throw Error('--output=.tmp/<snapshot>.json is required');
  root = path.resolve(root);
  const temporary = path.join(root, '.tmp'), target = path.resolve(root, output);
  if (!target.startsWith(temporary + path.sep) || path.extname(target) !== '.json') throw Error('--output must be a JSON file below the repository .tmp directory');
  for (let cursor = target; ; cursor = path.dirname(cursor)) {
    try { if (fs.lstatSync(cursor).isSymbolicLink()) throw Error('Output path must not traverse a link/reparse point'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (path.dirname(cursor) === cursor) break;
  }
  if (fs.existsSync(target)) throw Error('Output already exists; choose a new snapshot filename');
  return target;
}

export async function main(args = process.argv.slice(2)) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const match = /^--(output|origin|root|keys)(?:=(.*))?$/.exec(args[i]);
    if (!match || Object.hasOwn(options, match[1])) throw Error(`Unknown/duplicate argument: ${args[i]}`);
    const value = match[2] ?? args[++i];
    if (!value || value.startsWith('--')) throw Error(`Missing value for --${match[1]}`);
    options[match[1]] = value;
  }
  const root = path.resolve(options.root || process.cwd());
  const output = protectionOutputPath(root, options.output);
  const snapshot = await exportLyricsAlignmentProtection({ root, origin: options.origin, keys: options.keys?.split(',') ?? null });
  protectionOutputPath(root, options.output);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, complete: snapshot.complete, counts: snapshot.counts }));
  if (!snapshot.complete) process.exitCode = 1;
  return snapshot;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
