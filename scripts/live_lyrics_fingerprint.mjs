import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const LIVE_ALIGNMENT_ALGORITHM_VERSION = 2;
export const FUZZY_ALIGNMENT_ALGORITHM_VERSION = 3;
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ALIGNMENT_GENERATOR_FILES = Object.freeze(['live_lyrics_segments.py', 'align_live_lyrics_sections.py']);

export function currentAlignmentFingerprint(root = ROOT, version = LIVE_ALIGNMENT_ALGORITHM_VERSION) {
  const digest = crypto.createHash('sha256');
  if (version === FUZZY_ALIGNMENT_ALGORITHM_VERSION) {
    return digest.update(fs.readFileSync(path.join(root, 'scripts', 'align_live_lyrics_fuzzy.py'))).digest('hex');
  }
  if (version !== LIVE_ALIGNMENT_ALGORITHM_VERSION) throw Error(`Unknown live alignment algorithm version: ${version}`);
  for (const name of ALIGNMENT_GENERATOR_FILES) {
    digest.update(name, 'utf8'); digest.update(Buffer.from([0]));
    digest.update(fs.readFileSync(path.join(root, 'scripts', name))); digest.update(Buffer.from([0]));
  }
  return digest.digest('hex');
}
