import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { retireStaleLocalAlignments } from './reconcile_live_lyrics_alignment.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NORMAL_TRACK = /^data\/lyrics\/tracks\/(song-[1-9]\d{0,14})\.json$/;
const KEY = /^song-[1-9]\d{0,14}$/;
const OUTPUT_DIR = '.tmp/live-lyrics-alignment';
const FUZZY_GENERATOR = 'scripts/align_live_lyrics_fuzzy.py';
const RELATED_TESTS = [
  'scripts/tests/lyrics_alignment_protection.test.mjs',
  'scripts/tests/live_lyrics_fuzzy_publication.test.mjs',
  'scripts/tests/live_lyrics_retirement.test.mjs',
  'scripts/tests/lyrics_deploy.test.mjs',
  'scripts/tests/lyrics_sync.test.mjs',
  'scripts/tests/new_song_live_alignment.test.mjs'
];

function text(value) {
  return Buffer.isBuffer(value) ? value.toString('utf8') : String(value || '');
}

function defaultRunner(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024
  });
}

function shortDiagnostic(result) {
  // Keep stdout and stderr separate; merging them changes native-command error
  // behavior in Windows PowerShell 5.1 and makes JSON parsing unreliable.
  const stderr = text(result.stderr).trim();
  const stdout = text(result.stdout).trim();
  return (stderr || stdout).slice(-4000);
}

function runChecked(runner, command, args, { root, label, allowed = [0] } = {}) {
  const pythonDeps = path.join(root, '.tmp', 'lyrics-python-deps');
  const pythonPath = [pythonDeps, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  const result = runner(command, args, {
    cwd: root,
    env: { ...process.env, PYTHONPATH: pythonPath, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
  });
  if (result?.error) throw Error(`${label || command} could not start: ${result.error.message}`);
  const code = Number.isInteger(result?.status) ? result.status : 1;
  if (!allowed.includes(code)) {
    const diagnostic = shortDiagnostic(result || {});
    throw Error(`${label || command} failed with exit code ${code}${diagnostic ? `: ${diagnostic}` : ''}`);
  }
  return { ...result, status: code, stdout: text(result?.stdout), stderr: text(result?.stderr) };
}

function nullSeparated(output) {
  return text(output).split('\0').filter(Boolean);
}

export function parseNormalSongKeys(value) {
  const keys = Array.isArray(value) ? value : String(value || '').split(',');
  const normalized = [...new Set(keys.map(key => String(key).trim()).filter(Boolean))];
  if (!normalized.length || normalized.some(key => !KEY.test(key))) {
    throw Error('Live lyric alignment scope must contain only comma-separated normal song-N keys.');
  }
  return normalized;
}

export function discoverNewSongKeys({ root = ROOT, runner = defaultRunner } = {}) {
  runChecked(runner, 'git', ['rev-parse', '--verify', 'HEAD'], { root, label: 'HEAD verification' });
  // `git diff HEAD` covers staged and unstaged tracked additions/modifications.
  // Untracked files are listed separately; HEAD existence is checked per path below.
  const tracked = runChecked(runner, 'git', [
    'diff', '--name-only', '-z', '--diff-filter=ACMR', 'HEAD', '--', 'data/lyrics/tracks'
  ], { root, label: 'HEAD track diff' });
  const untracked = runChecked(runner, 'git', [
    'ls-files', '--others', '--exclude-standard', '-z', '--', 'data/lyrics/tracks'
  ], { root, label: 'untracked track discovery' });
  const candidates = [...new Set([...nullSeparated(tracked.stdout), ...nullSeparated(untracked.stdout)])].sort();
  const keys = [];
  for (const relative of candidates) {
    const match = NORMAL_TRACK.exec(relative);
    // Existing tracks, derivative tracks and every unrelated path are ignored.
    if (!match) continue;
    const key = match[1];
    const headPath = `HEAD:data/lyrics/tracks/${key}.json`;
    const head = runChecked(runner, 'git', ['cat-file', '-e', headPath], {
      root, label: `HEAD existence check for ${key}`, allowed: [0, 1, 128]
    });
    if (head.status === 0) continue;
    if (head.status === 128 && !/(?:does not exist|exists on disk, but not) in ['"]?HEAD/i.test(head.stderr)) {
      throw Error(`HEAD existence check for ${key} failed: ${shortDiagnostic(head)}`);
    }
    const absolute = path.join(root, 'data', 'lyrics', 'tracks', `${key}.json`);
    const stat = fs.lstatSync(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error(`New track must be a regular non-symlink file: ${relative}`);
    const track = JSON.parse(fs.readFileSync(absolute, 'utf8'));
    if (track.key !== key) throw Error(`New track key does not match its path: ${relative}`);
    if (track.derivative === true) continue;
    if (track.derivative !== false) throw Error(`New normal track must explicitly set derivative=false: ${relative}`);
    if (track.schemaVersion === 1 && (
      track.alignment?.humanVerified !== false ||
      !['matched', 'candidate_review_required'].includes(track.match?.status) ||
      !track.audio?.sha256
    )) continue;
    keys.push(key);
  }
  return keys;
}

function hashLyricsTree(root) {
  const base = path.join(root, 'data', 'lyrics');
  const hashes = new Map();
  if (!fs.existsSync(base)) return hashes;
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw Error(`Lyrics snapshot contains a symbolic link: ${absolute}`);
      if (entry.isDirectory()) walk(absolute);
      else if (entry.isFile()) {
        const relative = path.relative(root, absolute).replaceAll('\\', '/');
        hashes.set(relative, crypto.createHash('sha256').update(fs.readFileSync(absolute)).digest('hex'));
      }
    }
  }
  walk(base);
  return hashes;
}

function changedPaths(before, after) {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].filter(name => before.get(name) !== after.get(name)).sort();
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw Error(`${label} is missing or invalid: ${error.message}`);
  }
}

function environmentPreflight({ root, runner, pythonCommand }) {
  const versionResult = runChecked(runner, pythonCommand, ['--version'], { root, label: 'Python version check' });
  const versionText = `${versionResult.stdout}\n${versionResult.stderr}`;
  const match = /Python\s+(\d+)\.(\d+)\.(\d+)/i.exec(versionText);
  if (!match) throw Error(`Python version check returned an unrecognized version: ${versionText.trim()}`);
  const version = match.slice(1).map(Number);
  if (version[0] < 3 || (version[0] === 3 && version[1] < 8)) {
    throw Error(`Live lyric alignment requires Python 3.8 or newer; found ${version.join('.')}.`);
  }
  const bundledFfmpeg = path.join(root, 'tools', 'ffmpeg', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  const ffmpegCommand = fs.existsSync(bundledFfmpeg) ? bundledFfmpeg : 'ffmpeg';
  runChecked(runner, ffmpegCommand, ['-version'], { root, label: 'ffmpeg availability check' });
  // The fuzzy generator imports Whisper/Torch lazily. Check the transcriber
  // separately so missing dependencies fail before retirement or generation.
  runChecked(runner, pythonCommand, ['scripts/transcribe_live_lyrics.py', '--help'], {
    root, label: 'Whisper/Torch import preflight (transcriber --help; no model load)'
  });
  return {
    pythonVersion: version.join('.'),
    whisperImportChecked: true,
    torchImportCheckedByWhisper: true,
    mediumModelLoaded: false,
    ffmpegCommand
  };
}

function transcribedAnyTrack(stdout, root, keys) {
  // transcribe_live emits one JSON receipt per newly written transcript.
  return stdout.split('\n').some(line => {
    let receipt;
    try { receipt = JSON.parse(line); } catch { return false; }
    return keys.includes(receipt?.key) && typeof receipt.output === 'string' &&
      path.resolve(root, receipt.output) === path.resolve(root, OUTPUT_DIR, receipt.key, 'medium-transcript.json');
  });
}

function validateBatchSummary(summary, keys) {
  if (summary?.kind !== 'live_section_batch_unpublished' || summary.schemaVersion !== 1 ||
      summary.model !== 'whisper-medium' || summary.humanVerified !== false || summary.publicationPerformed !== false ||
      summary.requested !== keys.length || !Array.isArray(summary.tracks)) {
    throw Error('Live lyric batch returned an invalid or stale summary.');
  }
  const actual = summary.tracks.map(track => track?.key);
  if (actual.length !== keys.length || new Set(actual).size !== keys.length ||
      keys.some(key => !actual.includes(key))) {
    throw Error('Live lyric batch summary does not exactly match the HEAD-derived scope.');
  }
  const failed = summary.tracks.filter(track => track.status === 'error');
  if (failed.length) {
    throw Error(`Live lyric candidate generation failed; apply and second deployment are blocked: ${failed.map(track => `${track.key}: ${track.error || 'error'}`).join('; ')}`);
  }
  const unexpected = summary.tracks.filter(track => !['candidates_ready', 'review_required'].includes(track.status));
  if (unexpected.length) throw Error('Live lyric batch returned an unknown per-track status.');
  return {
    readyKeys: keys.filter(key => summary.tracks.some(track => track.key === key && track.status === 'candidates_ready')),
    reviewRequiredCount: summary.tracks.filter(track => track.status === 'review_required').length
  };
}

function validateReadyProtection(snapshot, readyKeys) {
  if (snapshot?.schemaVersion !== 1 || snapshot.kind !== 'lyrics-alignment-protection' ||
      snapshot.complete !== true || !Array.isArray(snapshot.tracks) || snapshot.tracks.length !== readyKeys.length ||
      snapshot.tracks.some((track, index) => track?.key !== readyKeys[index] ||
        track.status !== 'positively_empty_current' || track.eligible !== true ||
        track.protected !== false || track.record !== null)) {
    throw Error('V3 protection snapshot did not affirm every candidate-ready track; apply and second deployment are blocked.');
  }
}

function validatePublicationSummary(summary, readyKeys) {
  if (!Array.isArray(summary?.results) || summary.results.length !== readyKeys.length) {
    throw Error('Live lyric apply returned an invalid or stale publication summary.');
  }
  const actual = summary.results.map(result => result?.key);
  if (new Set(actual).size !== readyKeys.length || readyKeys.some(key => !actual.includes(key))) {
    throw Error('Live lyric apply summary does not exactly match the candidate-ready scope.');
  }
  const blocked = summary.results.filter(result => result.status !== 'local_candidate_applied' || result.published !== true);
  if (blocked.length) {
    throw Error(`Live lyric protection rejected publication; second deployment is blocked: ${blocked.map(result => `${result.key}: ${result.status}${result.error ? ` (${result.error})` : ''}`).join('; ')}`);
  }
  return summary.results;
}

export function runNewSongLiveAlignment({
  root = ROOT,
  requestedKeys = null,
  runner = defaultRunner,
  pythonCommand = 'python',
  nodeCommand = process.execPath
} = {}) {
  const discoveredKeys = discoverNewSongKeys({ root, runner });
  if (requestedKeys === null && discoveredKeys.length === 0) {
    return {
      ok: true, status: 'no-new-songs', keys: [], newSongCount: 0,
      candidatesReadyCount: 0, reviewRequiredCount: 0, appliedCount: 0,
      localChanges: false, changedFiles: [], secondDeploymentRequired: false,
      pythonInvokedForAlignment: false, whisperModelLoaded: false
    };
  }
  const keys = requestedKeys === null ? discoveredKeys : parseNormalSongKeys(requestedKeys);
  if (keys.length !== discoveredKeys.length || keys.some((key, index) => key !== discoveredKeys[index])) {
    throw Error('Live lyric alignment scope changed since discovery; refusing ASR/apply.');
  }
  const environment = environmentPreflight({ root, runner, pythonCommand });
  const before = hashLyricsTree(root);
  const retirement = retireStaleLocalAlignments({ root, keys });
  if (retirement.some(result => result.status === 'protected_human_review')) throw Error('Human-reviewed local calibration cannot be retired automatically.');
  const retired = retirement.filter(result => result.changed);
  if (retired.length) runChecked(runner, nodeCommand, ['scripts/report_song_lyrics.mjs'], { root, label: 'stale local lyric retirement report refresh' });
  const batchRelative = `${OUTPUT_DIR}/fuzzy-summary.json`;
  const batchPath = path.join(root, batchRelative);
  fs.rmSync(batchPath, { force: true });
  const generation = runChecked(runner, pythonCommand, [
    FUZZY_GENERATOR, `--keys=${keys.join(',')}`, '--transcribe-missing', `--output=${batchRelative}`
  ], { root, label: 'V3 fuzzy live lyric candidate generation' });
  const batch = validateBatchSummary(readJson(batchPath, 'V3 fuzzy batch summary'), keys);
  let applied = [];
  if (batch.readyKeys.length) {
    const readyArg = `--keys=${batch.readyKeys.join(',')}`;
    const snapshotRelative = `${OUTPUT_DIR}/protection-${crypto.randomUUID()}.json`;
    runChecked(runner, nodeCommand, [
      'scripts/export_lyrics_alignment_protection.mjs', readyArg, `--output=${snapshotRelative}`
    ], { root, label: 'V3 ready-scope protection snapshot' });
    const snapshot = readJson(path.join(root, snapshotRelative), 'V3 protection snapshot');
    validateReadyProtection(snapshot, batch.readyKeys);
    const publicationPath = path.join(root, OUTPUT_DIR, 'fuzzy-publication-summary.json');
    fs.rmSync(publicationPath, { force: true });
    runChecked(runner, nodeCommand, [
      'scripts/apply_live_lyrics_alignment.mjs', readyArg, '--version=3', `--inventory=${snapshotRelative}`
    ], { root, label: 'V3 protected live lyric batch apply' });
    applied = validatePublicationSummary(readJson(publicationPath, 'V3 live lyric publication summary'), batch.readyKeys);
  }
  let changedFiles = changedPaths(before, hashLyricsTree(root));
  const localChanges = changedFiles.length > 0;
  if (localChanges) {
    runChecked(runner, nodeCommand, ['scripts/report_song_lyrics.mjs'], { root, label: 'post-alignment lyric report refresh' });
    runChecked(runner, nodeCommand, ['scripts/validate_lyrics.mjs'], { root, label: 'post-alignment lyric validation' });
    runChecked(runner, pythonCommand, ['-m', 'unittest', 'discover', '-s', 'scripts/tests', '-p', 'test*live_lyrics*.py', '-v'], {
      root, label: 'post-alignment live lyric Python tests'
    });
    runChecked(runner, nodeCommand, ['--test', '--test-isolation=none', ...RELATED_TESTS], {
      root, label: 'post-alignment focused tests'
    });
    changedFiles = changedPaths(before, hashLyricsTree(root));
  }
  return {
    ok: true,
    status: localChanges ? 'aligned-awaiting-second-deploy' : 'no-local-changes',
    keys,
    newSongCount: keys.length,
    candidatesReadyCount: batch.readyKeys.length,
    reviewRequiredCount: batch.reviewRequiredCount,
    appliedCount: applied.length,
    retiredStaleCount: retired.length,
    localChanges,
    changedFiles,
    secondDeploymentRequired: localChanges,
    reportRefreshed: localChanges,
    validationPassed: localChanges,
    focusedTestsPassed: localChanges,
    pythonInvokedForAlignment: true,
    whisperModelLoaded: transcribedAnyTrack(generation.stdout, root, keys),
    pythonVersion: environment.pythonVersion,
    ffmpegCommand: environment.ffmpegCommand
  };
}

function main() {
  const [action, ...args] = process.argv.slice(2);
  if (action === 'discover' && args.length === 0) {
    const keys = discoverNewSongKeys();
    console.log(JSON.stringify({ ok: true, status: keys.length ? 'ready' : 'no-new-songs', keys, newSongCount: keys.length }));
    return;
  }
  if (action === 'run' && args.length === 1 && args[0].startsWith('--keys=')) {
    const keys = parseNormalSongKeys(args[0].slice(7));
    console.log(JSON.stringify(runNewSongLiveAlignment({ requestedKeys: keys })));
    return;
  }
  throw Error('Usage: node scripts/new_song_live_alignment.mjs discover | node scripts/new_song_live_alignment.mjs run --keys=song-1[,song-2]\nEnvironment preflight uses Python >=3.8, ffmpeg -version, and transcribe_live_lyrics.py --help (imports Whisper/Torch without loading the model).');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
}
