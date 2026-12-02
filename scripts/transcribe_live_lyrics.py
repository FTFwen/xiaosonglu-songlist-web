"""Read-only whole-performance ASR evidence for later section lyric alignment.

This command deliberately never edits published lyrics, tracks, shared offsets, or audio.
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
import whisper
from live_lyrics_cache import TRANSCRIPTION_FINGERPRINT


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


def language_for_track(track, source):
    declared = {'日文': 'ja', '中文': 'zh', '英文': 'en'}.get(track.get('language'))
    if declared:
        return declared, 'declared_source_language'
    # Some derivative records lack a language label. The lyric script may select
    # an ASR tokenizer, but is not a claim that the performance was listened to.
    text = '\n'.join(str(line.get('text', '')) for line in source.get('lines', []))
    han = len(re.findall(r'[㐀-䶿一-鿿]', text))
    kana = len(re.findall(r'[぀-ゟ゠-ヿ]', text))
    latin = len(re.findall(r'[A-Za-z]', text))
    if kana >= 2:
        return 'ja', 'source_script_kana'
    if han >= 8:
        return 'zh', 'source_script_han'
    if han == 0 and latin >= 20:
        return 'en', 'source_script_latin'
    raise ValueError('Explicit source language required; script evidence is insufficient')


def transcribe_live(args, model=None):
    track_path = ROOT / 'data/lyrics/tracks' / (args.key + '.json')
    track = json.loads(track_path.read_text(encoding='utf-8'))
    if track['key'] != args.key or track.get('match', {}).get('status') not in ('matched', 'candidate_review_required'):
        raise ValueError('Track has no reviewable lyric source')
    source = ROOT / 'data/lyrics' / track['match']['sourcePath']
    audio = ROOT / track['audio']['url'].split('?')[0]
    if not source.is_file() or not audio.is_file() or hashlib.sha256(audio.read_bytes()).hexdigest() != track['audio']['sha256']:
        raise ValueError('Current source/audio identity is unavailable')
    language, language_basis = language_for_track(track, json.loads(source.read_text(encoding='utf-8')))
    started = time.time()
    model = model if model is not None else whisper.load_model(args.model, device='cpu')
    result = model.transcribe(str(audio), language=language, fp16=False, word_timestamps=True,
                              temperature=0, condition_on_previous_text=False, verbose=False)
    output = ROOT / '.tmp/live-lyrics-alignment' / args.key / (args.model + '-transcript.json')
    save(output, {'schemaVersion': 1, 'kind': 'whole_live_transcript', 'key': args.key,
                  'rowKey': track.get('rowKey'), 'audioSha256': track['audio']['sha256'],
                  'sourceId': track['match']['sourceId'], 'model': 'whisper-' + args.model,
                  'transcriptionGeneratorSha256': TRANSCRIPTION_FINGERPRINT,
                  'language': language, 'languageBasis': language_basis, 'conditionOnPreviousText': False,
                  'elapsedSeconds': round(time.time() - started, 3), 'result': result,
                  'caveat': 'Unverified ASR evidence; no lyric timestamps have been changed.'})
    print(json.dumps({'key': args.key, 'output': str(output), 'elapsedSeconds': round(time.time() - started, 3),
                      'segments': len(result.get('segments', []))}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--key', required=True)
    parser.add_argument('--model', choices=('base', 'medium'), default='medium')
    args = parser.parse_args()
    transcribe_live(args)
