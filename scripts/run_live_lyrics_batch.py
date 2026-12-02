"""Resumable live-section ASR candidates. This script never publishes lyrics.

A single Whisper model is reused. Each result is bound to the current catalog
row/audio/source identity; all evidence remains under .tmp for the separate,
protected publication command.
"""
import argparse
import hashlib
import json
import os
import pathlib
import re
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ['PATH'] = str(ROOT / 'tools/ffmpeg') + os.pathsep + os.environ.get('PATH', '')
sys.path.insert(0, str(ROOT / '.tmp/lyrics-python-deps'))
sys.path.insert(0, str(ROOT / 'scripts'))
from transcribe_live_lyrics import transcribe_live, language_for_track
from align_live_lyrics_sections import align_live
from live_lyrics_cache import TRANSCRIPTION_FINGERPRINT, ALIGNMENT_FINGERPRINT

KEY = re.compile(r'^(?:song|derivative)-[1-9][0-9]{0,14}$')


def read(path):
    return json.loads(pathlib.Path(path).read_text(encoding='utf-8'))


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


def identity_of(track):
    if track.get('alignment', {}).get('humanVerified') is not False:
        raise ValueError('Missing explicit non-human verification state')
    return {'key': track['key'], 'rowKey': track['rowKey'],
            'audioSha256': track['audio']['sha256'], 'sourceId': track['match']['sourceId']}


def valid_cached(path, identity, kind):
    try:
        value = read(path)
        fingerprint = (TRANSCRIPTION_FINGERPRINT if kind == 'whole_live_transcript'
                       else ALIGNMENT_FINGERPRINT if kind == 'live_section_alignment_candidates' else None)
        if fingerprint is None:
            return False
        return (value.get('kind') == kind and value.get('model') == 'whisper-medium' and
                all(value.get(key) == expected for key, expected in identity.items()) and
                value.get('transcriptionGeneratorSha256' if kind == 'whole_live_transcript'
                          else 'alignmentGeneratorSha256') == fingerprint and
                (kind != 'live_section_alignment_candidates' or value.get('alignmentAlgorithmVersion') == 2))
    except (OSError, ValueError):
        return False


def migrate_compatible_legacy_transcript(path, identity, language, language_basis):
    """One-time migration for known v1 ASR bytes; never migrate alignment output."""
    try:
        value = read(path)
        basis = value.get('languageBasis')
        basis_matches = basis == language_basis or (basis is None and language_basis == 'declared_source_language')
        if (value.get('kind') != 'whole_live_transcript' or value.get('schemaVersion') != 1 or
                value.get('model') != 'whisper-medium' or value.get('conditionOnPreviousText') is not False or
                value.get('language') != language or not basis_matches or
                not isinstance(value.get('result', {}).get('segments'), list) or
                value.get('transcriptionGeneratorSha256') is not None or
                not all(value.get(key) == expected for key, expected in identity.items())):
            return False
        value['transcriptionGeneratorSha256'] = TRANSCRIPTION_FINGERPRINT
        value['cacheMigration'] = 'known-v1-asr-options-only; alignment cache is never migrated'
        atomic_json(path, value)
        return True
    except (OSError, ValueError):
        return False


def select_keys(args):
    keys = []
    if args.protection:
        protection = read(args.protection)
        if protection.get('kind') != 'lyrics-alignment-protection' or not isinstance(protection.get('tracks'), list):
            raise ValueError('Invalid protection inventory')
        for track in protection['tracks']:
            if track.get('status') == 'positively_empty_current' and track.get('eligible') is True:
                keys.append(track['key'])
    if args.keys:
        keys.extend(args.keys.split(','))
    if args.keys_file:
        keys.extend(line.strip() for line in pathlib.Path(args.keys_file).read_text(encoding='utf-8').splitlines() if line.strip())
    keys = list(dict.fromkeys(keys))
    if not keys or any(not KEY.fullmatch(key) for key in keys):
        raise ValueError('No valid track keys selected')
    return keys[:args.limit] if args.limit else keys


def run_batch(args, model=None, transcribe=transcribe_live, align=align_live):
    keys = select_keys(args)
    if model is None:
        import torch
        import whisper
        threads = max(1, min(getattr(args, 'threads', 16), os.cpu_count() or 1))
        torch.set_num_threads(threads)
        model = whisper.load_model(args.model, device='cpu')
    results = []
    started = time.time()
    for position, key in enumerate(keys, 1):
        item_started = time.time()
        try:
            track_path = ROOT / 'data/lyrics/tracks' / (key + '.json')
            track = read(track_path)
            identity = identity_of(track)
            if identity['key'] != key or track.get('match', {}).get('status') not in ('matched', 'candidate_review_required'):
                raise ValueError('No matched current lyric source')
            source = ROOT / 'data/lyrics' / track['match']['sourcePath']
            if not source.is_file():
                raise ValueError('Current lyric source is unavailable')
            language, language_basis = language_for_track(track, read(source))
            if language not in ('ja', 'zh', 'en'):
                raise ValueError('Unsupported source language')
            audio = ROOT / track['audio']['url'].split('?')[0]
            if not audio.is_file() or hashlib.sha256(audio.read_bytes()).hexdigest() != identity['audioSha256']:
                raise ValueError('Audio identity unavailable or changed')
            transcript = ROOT / '.tmp/live-lyrics-alignment' / key / (args.model + '-transcript.json')
            candidates = ROOT / '.tmp/live-lyrics-alignment' / key / (args.model + '-section-candidates.json')
            if (not args.force and (valid_cached(transcript, identity, 'whole_live_transcript') or
                                    migrate_compatible_legacy_transcript(transcript, identity, language, language_basis))):
                transcript_status = 'reused'
            else:
                transcribe_live_args = argparse.Namespace(key=key, model=args.model)
                transcribe(transcribe_live_args, model=model)
                transcript_status = 'generated'
            if not args.force and not args.force_alignment and valid_cached(candidates, identity, 'live_section_alignment_candidates'):
                alignment_status = 'reused'
            else:
                align(argparse.Namespace(key=key, model=args.model), loaded_model=model)
                alignment_status = 'generated'
            result = read(candidates)
            accepted = sum(line['status'] == 'review_candidate'
                           for section in result.get('sections', []) for group in section.get('groups', [])
                           for line in group.get('lines', []))
            rejected = sum(line['status'] == 'rejected'
                           for section in result.get('sections', []) for group in section.get('groups', [])
                           for line in group.get('lines', []))
            results.append({'key': key, **identity, 'status': 'candidates_ready' if accepted else 'review_required',
                            'transcript': transcript_status, 'alignment': alignment_status,
                            'acceptedLines': accepted, 'rejectedLines': rejected,
                            'candidatePath': str(candidates.relative_to(ROOT)).replace('\\', '/'),
                            'candidateSha256': hashlib.sha256(candidates.read_bytes()).hexdigest(),
                            'elapsedSeconds': round(time.time() - item_started, 3)})
        except Exception as error:
            results.append({'key': key, 'status': 'error', 'error': str(error),
                            'elapsedSeconds': round(time.time() - item_started, 3)})
        print(json.dumps({'progress': [position, len(keys)], **results[-1]}, ensure_ascii=False), flush=True)
    summary = {'schemaVersion': 1, 'kind': 'live_section_batch_unpublished', 'model': 'whisper-' + args.model,
               'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
               'elapsedSeconds': round(time.time() - started, 3), 'requested': len(keys),
               'counts': {status: sum(item['status'] == status for item in results)
                          for status in ['candidates_ready', 'review_required', 'error']},
               'publicationPerformed': False, 'humanVerified': False, 'tracks': results}
    if args.output:
        atomic_json(pathlib.Path(args.output), summary)
    print(json.dumps({'batchComplete': True, 'counts': summary['counts'],
                      'elapsedSeconds': summary['elapsedSeconds'], 'published': False}, ensure_ascii=False), flush=True)
    return summary


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--keys', help='Comma-separated current track keys')
    parser.add_argument('--keys-file')
    parser.add_argument('--protection', help='Read positively-empty eligible keys from this snapshot')
    parser.add_argument('--limit', type=int)
    parser.add_argument('--force', action='store_true')
    parser.add_argument('--force-alignment', action='store_true', help='Reuse exact-identity ASR but regenerate local candidates')
    parser.add_argument('--output', default=str(ROOT / '.tmp/live-lyrics-alignment/batch-summary.json'))
    parser.add_argument('--model', choices=('medium',), default='medium')
    parser.add_argument('--threads', type=int, default=16, help='CPU threads for the single shared Whisper model (default: 16)')
    run_batch(parser.parse_args())
