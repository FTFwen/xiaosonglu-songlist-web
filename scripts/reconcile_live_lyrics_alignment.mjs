import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentAlignmentFingerprint, FUZZY_ALIGNMENT_ALGORITHM_VERSION, LIVE_ALIGNMENT_ALGORITHM_VERSION, ROOT } from './live_lyrics_fingerprint.mjs';
import { saveIfChanged } from './match_song_lyrics.mjs';
import { runScript } from './sync_song_lyrics.mjs';

const KEY = /^(song|derivative)-[1-9]\d{0,14}$/;
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

export function retireStaleLocalAlignments({ root = ROOT, keys = null, dryRun = false } = {}) {
  const fingerprints = new Map();
  const selected = keys === null ? null : new Set(keys);
  if (selected && [...selected].some(key => !KEY.test(key))) throw Error('Invalid track key');
  const files = fs.readdirSync(path.join(root, 'data/lyrics/tracks')).filter(name => name.endsWith('.json')).sort();
  const results = [];
  for (const name of files) {
    const key = name.slice(0, -5);
    if (selected && !selected.has(key)) continue;
    const file = path.join(root, 'data/lyrics/tracks', name), track = read(file), live = track.alignment?.liveSectionAlignment;
    if (!live) continue;
    const version = live.alignmentAlgorithmVersion;
    if (version === LIVE_ALIGNMENT_ALGORITHM_VERSION || version === FUZZY_ALIGNMENT_ALGORITHM_VERSION) {
      if (!fingerprints.has(version)) fingerprints.set(version, currentAlignmentFingerprint(root, version));
      if (live.alignmentGeneratorSha256 === fingerprints.get(version)) {
        results.push({ key, status: 'current', changed: false }); continue;
      }
    }
    // This path retires only this pipeline's explicit machine drafts. It never
    // writes shared R2 state and never claims a human/manual record is stale.
    if (track.alignment?.humanVerified !== false || live.humanVerified !== false) {
      results.push({ key, status: 'protected_human_review', changed: false }); continue;
    }
    const { liveSectionAlignment, audioDurationSeconds, ...previous } = track.alignment;
    const next = { ...track, alignment: { ...previous, status: 'spotcheck_review_required' } };
    if (!dryRun) saveIfChanged(file, next);
    results.push({ key, status: dryRun ? 'stale_dry_run' : 'stale_retired', changed: true,
      previousAlgorithmVersion: live.alignmentAlgorithmVersion ?? null,
      previousGeneratorSha256: live.alignmentGeneratorSha256 ?? null,
      previousEvidenceSha256: live.evidenceSha256 ?? null });
  }
  return results;
}

function main() {
  const args = process.argv.slice(2), all = args.includes('--all'), dryRun = args.includes('--dry-run');
  const keysArg = args.find(arg => arg.startsWith('--keys='));
  if ((!all && !keysArg) || (all && keysArg) || args.some(arg => arg !== '--all' && arg !== '--dry-run' && arg !== keysArg)) {
    throw Error('Usage: node scripts/reconcile_live_lyrics_alignment.mjs (--all|--keys=song-1[,song-2]) [--dry-run]');
  }
  const keys = keysArg ? keysArg.slice(7).split(',') : null;
  const results = retireStaleLocalAlignments({ keys, dryRun });
  const protectedRecords = results.filter(result => result.status === 'protected_human_review');
  const changed = results.filter(result => result.changed);
  if (!dryRun && changed.length) runScript('report_song_lyrics.mjs', ROOT);
  const output = { generatedAt: new Date().toISOString(), dryRun, changed: changed.length,
    retired: changed.filter(result => result.status === 'stale_retired').length,
    protectedHumanReview: protectedRecords.length, results };
  const file = path.join(ROOT, '.tmp/live-lyrics-alignment/stale-retirement-summary.json');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(output, null, 2) + '\n');
  console.log(JSON.stringify(output));
  if (protectedRecords.length) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
