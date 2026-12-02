import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  discoverNewSongKeys,
  parseNormalSongKeys,
  runNewSongLiveAlignment
} from '../new_song_live_alignment.mjs';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'new-song-alignment-'));
  fs.mkdirSync(path.join(root, 'data', 'lyrics', 'tracks'), { recursive: true });
  return root;
}

function writeTrack(root, key, derivative = false) {
  const file = path.join(root, 'data', 'lyrics', 'tracks', `${key}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ key, derivative, lines: [{ text: 'line' }] }));
}

function ok(stdout = '', stderr = '') {
  return { status: 0, stdout, stderr };
}

function discoveryRunner(root, { tracked = [], untracked = [], absent = [], log = [] } = {}) {
  return (command, args) => {
    log.push([command, ...args]);
    if (command !== 'git') return ok();
    if (args[0] === 'rev-parse') return ok('head\n');
    if (args[0] === 'diff') return ok(`${tracked.join('\0')}${tracked.length ? '\0' : ''}`);
    if (args[0] === 'ls-files') return ok(`${untracked.join('\0')}${untracked.length ? '\0' : ''}`);
    if (args[0] === 'cat-file') {
      const key = /tracks\/(song-\d+)\.json$/.exec(args[2])?.[1];
      if (absent.includes(key)) return { status: 128, stdout: '', stderr: `fatal: path 'data/lyrics/tracks/${key}.json' does not exist in 'HEAD'` };
      return ok();
    }
    throw Error(`Unexpected git invocation: ${args.join(' ')}`);
  };
}

function writeJson(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function writeSnapshot(root, args, keys, overrides = {}) {
  const output = args.find(arg => arg.startsWith('--output=')).slice(9);
  assert.match(output, /^\.tmp\/live-lyrics-alignment\/protection-[a-f0-9-]+\.json$/);
  assert.ok(args.includes(`--keys=${keys.join(',')}`));
  writeJson(root, output, {
    schemaVersion: 1,
    kind: 'lyrics-alignment-protection',
    complete: true,
    tracks: keys.map(key => ({ key, status: 'positively_empty_current', eligible: true, protected: false, record: null })),
    ...overrides
  });
  return output;
}

function batchSummary(key, status = 'candidates_ready') {
  return {
    schemaVersion: 1,
    kind: 'live_section_batch_unpublished',
    model: 'whisper-medium',
    requested: 1,
    humanVerified: false,
    publicationPerformed: false,
    tracks: [{ key, status }]
  };
}

test('discovery includes only normal tracks absent from HEAD', () => {
  const root = fixture();
  try {
    for (const key of ['song-2', 'song-3', 'song-4']) writeTrack(root, key, key === 'song-3');
    const log = [];
    const runner = discoveryRunner(root, {
      tracked: [
        'data/lyrics/tracks/song-1.json',
        'data/lyrics/tracks/song-2.json',
        'data/lyrics/tracks/song-3.json',
        'data/lyrics/tracks/song-9.json;not-a-key',
        'scripts/not-a-track.mjs'
      ],
      untracked: ['data/lyrics/tracks/song-4.json', 'data/lyrics/tracks/song-2.json'],
      absent: ['song-2', 'song-3', 'song-4'],
      log
    });
    assert.deepEqual(discoverNewSongKeys({ root, runner }), ['song-2', 'song-4']);
    assert.equal(log.filter(call => call[0] === 'python').length, 0);
    assert.ok(log.some(call => call.join(' ') === 'git cat-file -e HEAD:data/lyrics/tracks/song-2.json'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scope parser rejects paths, options and shell metacharacters', () => {
  assert.deepEqual(parseNormalSongKeys('song-1,song-2,song-1'), ['song-1', 'song-2']);
  for (const value of ['song-1; calc', '../song-1', 'song-1 --help', 'song-01', '', 'song-1,evil']) {
    assert.throws(() => parseNormalSongKeys(value));
  }
});

test('unexpected git cat-file errors fail closed', () => {
  const root = fixture();
  try {
    writeTrack(root, 'song-2');
    const runner = (command, args) => {
      if (args[0] === 'rev-parse') return ok();
      if (args[0] === 'diff') return ok('data/lyrics/tracks/song-2.json\0');
      if (args[0] === 'ls-files') return ok();
      if (args[0] === 'cat-file') return { status: 128, stdout: '', stderr: 'fatal: repository corrupt' };
      return ok();
    };
    assert.throws(() => discoverNewSongKeys({ root, runner }), /repository corrupt/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('empty HEAD-derived scope performs no Python, ffmpeg, model or apply work', () => {
  const root = fixture();
  try {
    const log = [];
    const runner = discoveryRunner(root, { log });
    const result = runNewSongLiveAlignment({ root, runner });
    assert.equal(result.status, 'no-new-songs');
    assert.equal(result.secondDeploymentRequired, false);
    assert.equal(result.pythonInvokedForAlignment, false);
    assert.deepEqual(log.filter(call => call[0] !== 'git'), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('successful run preflights, batches, applies, refreshes and tests in order', () => {
  const root = fixture();
  try {
    writeTrack(root, 'song-7');
    const log = [];
    let snapshot;
    const discover = discoveryRunner(root, {
      tracked: ['data/lyrics/tracks/song-7.json'], absent: ['song-7'], log
    });
    const runner = (command, args, options) => {
      if (command === 'git') return discover(command, args, options);
      log.push([command, ...args]);
      if (command === 'python' && args[0] === '--version') return ok('Python 3.11.9\n');
      if (command === 'ffmpeg') return ok('ffmpeg version test\n');
      if (command === 'python' && args.includes('--help')) return ok('usage\n');
      if (command === 'python' && args[0] === 'scripts/align_live_lyrics_fuzzy.py') {
        assert.deepEqual(args.slice(1), ['--keys=song-7', '--transcribe-missing', '--output=.tmp/live-lyrics-alignment/fuzzy-summary.json']);
        writeJson(root, '.tmp/live-lyrics-alignment/fuzzy-summary.json', batchSummary('song-7'));
        return ok(JSON.stringify({ key: 'song-7', output: path.join(root, '.tmp/live-lyrics-alignment/song-7/medium-transcript.json') }));
      }
      if (args[0] === 'scripts/export_lyrics_alignment_protection.mjs') {
        snapshot = writeSnapshot(root, args, ['song-7']);
        return ok();
      }
      if (args[0] === 'scripts/apply_live_lyrics_alignment.mjs') {
        assert.deepEqual(args.slice(1), ['--keys=song-7', '--version=3', `--inventory=${snapshot}`]);
        writeJson(root, '.tmp/live-lyrics-alignment/fuzzy-publication-summary.json', {
          results: [{ key: 'song-7', status: 'local_candidate_applied', published: true }]
        });
        writeTrack(root, 'song-7');
        fs.appendFileSync(path.join(root, 'data', 'lyrics', 'tracks', 'song-7.json'), '\n');
        return ok();
      }
      if (args[0] === 'scripts/report_song_lyrics.mjs') {
        fs.writeFileSync(path.join(root, 'data', 'lyrics', 'REPORT.md'), 'refreshed\n');
        return ok();
      }
      if (args[0] === 'scripts/validate_lyrics.mjs' || args[0] === '--test') return ok();
      if (command === 'python' && args[0] === '-m') return { status: 0, stdout: '', stderr: '' };
      throw Error(`Unexpected invocation: ${command} ${args.join(' ')}`);
    };
    const result = runNewSongLiveAlignment({ root, requestedKeys: ['song-7'], runner });
    assert.equal(result.status, 'aligned-awaiting-second-deploy');
    assert.ok(log.some(call => call.join(' ').includes('discover -s scripts/tests -p test*live_lyrics*.py')));
    assert.equal(result.secondDeploymentRequired, true);
    assert.equal(result.whisperModelLoaded, true);
    assert.equal(result.appliedCount, 1);
    assert.equal(result.reportRefreshed, true);
    const names = log.map(call => call.slice(1).join(' '));
    const batch = names.findIndex(value => value.startsWith('scripts/align_live_lyrics_fuzzy.py') && !value.includes('--help'));
    const protection = names.findIndex(value => value.startsWith('scripts/export_lyrics_alignment_protection.mjs'));
    const apply = names.findIndex(value => value.startsWith('scripts/apply_live_lyrics_alignment.mjs'));
    const report = names.findIndex(value => value.startsWith('scripts/report_song_lyrics.mjs'));
    const validate = names.findIndex(value => value.startsWith('scripts/validate_lyrics.mjs'));
    const tests = names.findIndex(value => value.startsWith('--test'));
    assert.ok(batch >= 3 && protection > batch && apply > protection && report > apply && validate > report && tests > validate);
    assert.ok(names.slice(0, batch).includes('scripts/transcribe_live_lyrics.py --help'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('review-required candidates produce no apply or second deployment', () => {
  const root = fixture();
  try {
    writeTrack(root, 'song-8');
    const log = [];
    const discover = discoveryRunner(root, {
      tracked: ['data/lyrics/tracks/song-8.json'], absent: ['song-8'], log
    });
    const runner = (command, args, options) => {
      if (command === 'git') return discover(command, args, options);
      log.push([command, ...args]);
      if (command === 'python' && args[0] === '--version') return ok('Python 3.10.0');
      if (command === 'ffmpeg' || args.includes('--help')) return ok();
      if (command === 'python') {
        writeJson(root, '.tmp/live-lyrics-alignment/fuzzy-summary.json', batchSummary('song-8', 'review_required'));
        return ok();
      }
      throw Error(`No apply/report expected: ${args.join(' ')}`);
    };
    const result = runNewSongLiveAlignment({ root, requestedKeys: ['song-8'], runner });
    assert.equal(result.status, 'no-local-changes');
    assert.equal(result.reviewRequiredCount, 1);
    assert.equal(result.whisperModelLoaded, false);
    assert.equal(log.some(call => call.includes('scripts/export_lyrics_alignment_protection.mjs')), false);
    assert.equal(result.secondDeploymentRequired, false);
    assert.equal(log.some(call => call.includes('scripts/apply_live_lyrics_alignment.mjs')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('protection failure blocks report, tests and second deployment', () => {
  const root = fixture();
  try {
    writeTrack(root, 'song-9');
    const log = [];
    const discover = discoveryRunner(root, {
      tracked: ['data/lyrics/tracks/song-9.json'], absent: ['song-9'], log
    });
    const runner = (command, args, options) => {
      if (command === 'git') return discover(command, args, options);
      log.push([command, ...args]);
      if (command === 'python' && args[0] === '--version') return ok('Python 3.11.0');
      if (command === 'ffmpeg' || args.includes('--help')) return ok();
      if (command === 'python') {
        writeJson(root, '.tmp/live-lyrics-alignment/fuzzy-summary.json', batchSummary('song-9'));
        return ok();
      }
      if (args[0] === 'scripts/export_lyrics_alignment_protection.mjs') {
        writeSnapshot(root, args, ['song-9']);
        return ok();
      }
      if (args[0] === 'scripts/apply_live_lyrics_alignment.mjs') {
        writeJson(root, '.tmp/live-lyrics-alignment/fuzzy-publication-summary.json', {
          results: [{ key: 'song-9', status: 'protected_or_recheck_failed', published: false }]
        });
        return ok(); // The existing apply CLI uses per-key JSON for failures.
      }
      throw Error(`Publish stage must be blocked: ${args.join(' ')}`);
    };
    assert.throws(
      () => runNewSongLiveAlignment({ root, requestedKeys: ['song-9'], runner }),
      /second deployment is blocked/
    );
    assert.equal(log.some(call => call.includes('scripts/report_song_lyrics.mjs')), false);
    assert.equal(log.some(call => call.includes('--test')), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('batch errors and missing dependencies stop before apply', () => {
  for (const mode of ['batch-error', 'missing-whisper', 'old-python']) {
    const root = fixture();
    try {
      writeTrack(root, 'song-10');
      const log = [];
      const discover = discoveryRunner(root, {
        tracked: ['data/lyrics/tracks/song-10.json'], absent: ['song-10'], log
      });
      const runner = (command, args, options) => {
        if (command === 'git') return discover(command, args, options);
        log.push([command, ...args]);
        if (command === 'python' && args[0] === '--version') {
          return ok(mode === 'old-python' ? 'Python 3.7.17' : 'Python 3.11.0');
        }
        if (mode === 'old-python') throw Error('No later preflight expected');
        if (command === 'ffmpeg') return ok();
        if (args.includes('--help')) {
          return mode === 'missing-whisper' ? { status: 1, stdout: '', stderr: 'ModuleNotFoundError: No module named whisper' } : ok();
        }
        if (command === 'python') {
          const summary = batchSummary('song-10', 'error');
          summary.tracks[0].error = 'audio unavailable';
          writeJson(root, '.tmp/live-lyrics-alignment/fuzzy-summary.json', summary);
          return ok();
        }
        return ok();
      };
      assert.throws(() => runNewSongLiveAlignment({ root, requestedKeys: ['song-10'], runner }));
      assert.equal(log.some(call => call.includes('scripts/apply_live_lyrics_alignment.mjs')), false);
      assert.equal(log.some(call => call.includes('scripts/report_song_lyrics.mjs')), false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('requested scope must still exactly match current HEAD discovery', () => {
  const root = fixture();
  try {
    const runner = discoveryRunner(root);
    assert.throws(
      () => runNewSongLiveAlignment({ root, requestedKeys: ['song-99'], runner }),
      /scope changed since discovery/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('discovery accepts untracked HEAD stderr and filters ineligible schemaVersion 1 tracks', () => {
  const root = fixture();
  try {
    const writeFull = (key, extra = {}) => {
      const file = path.join(root, 'data', 'lyrics', 'tracks', `${key}.json`);
      fs.writeFileSync(file, JSON.stringify({
        schemaVersion: 1,
        key,
        derivative: false,
        audio: { sha256: 'a'.repeat(64) },
        match: { status: 'matched' },
        alignment: { humanVerified: false },
        ...extra
      }));
    };
    writeFull('song-20', { match: { status: 'matched' } });
    writeFull('song-21', { match: { status: 'candidate_review_required' } });
    writeFull('song-22', { match: { status: 'not_found' } });
    writeFull('song-23', { match: { status: 'version_review_required' } });
    writeFull('song-24', { audio: { sha256: null } });
    writeFull('song-25', { alignment: { humanVerified: true } });

    const untracked = ['song-20', 'song-21', 'song-22', 'song-23', 'song-24', 'song-25']
      .map(key => `data/lyrics/tracks/${key}.json`);
    const seenEnv = [];
    const runner = (command, args, options) => {
      seenEnv.push(options?.env?.PYTHONPATH || '');
      if (args[0] === 'rev-parse') return ok('head\n');
      if (args[0] === 'diff') return ok('');
      if (args[0] === 'ls-files') return ok(`${untracked.join('\0')}\0`);
      if (args[0] === 'cat-file') {
        const file = args[2].slice(5);
        return { status: 128, stdout: '', stderr: `fatal: path '${file}' exists on disk, but not in 'HEAD'` };
      }
      throw Error(`Unexpected git invocation: ${args.join(' ')}`);
    };
    assert.deepEqual(discoverNewSongKeys({ root, runner }), ['song-20', 'song-21']);
    assert.ok(seenEnv[0].includes(path.join(root, '.tmp', 'lyrics-python-deps')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
