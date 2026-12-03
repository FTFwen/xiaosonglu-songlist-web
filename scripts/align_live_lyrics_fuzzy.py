"""Recover ordered live lyric sections without a second acoustic model pass."""
import argparse
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path
import re
import statistics
import subprocess
import sys
import time
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
KEY = re.compile(r'(?:song|derivative)-[1-9][0-9]{0,14}')
sys.path.insert(0, str(ROOT / '.tmp/lyrics-python-deps'))
try:
    from opencc import OpenCC
    SIMPLIFY = OpenCC('t2s').convert
except ImportError:
    SIMPLIFY = lambda text: text
try:
    from pypinyin import Style, lazy_pinyin

    def _fuzzy_syllable(s):
        for a, b in (('zh', 'z'), ('ch', 'c'), ('sh', 's')):
            if s.startswith(a):
                s = b + s[2:]
                break
        if s.startswith('l'):
            s = 'n' + s[1:]
        for a, b in (('ing', 'in'), ('eng', 'en'), ('ang', 'an')):
            if s.endswith(a):
                s = s[:-3] + b
                break
        return s

    def PHONETIC(text):
        return ''.join(_fuzzy_syllable(p) for p in lazy_pinyin(text, style=Style.NORMAL, errors='keep') if p.isalnum())
except ImportError:
    PHONETIC = None
from live_lyrics_cache import TRANSCRIPTION_FINGERPRINT


def normalize(text, language):
    text = unicodedata.normalize('NFKC', text).casefold()
    if language == 'zh':
        text = SIMPLIFY(text)
    if language == 'ja':
        text = ''.join(chr(ord(c) - 96) if 'ァ' <= c <= 'ヶ' else c for c in text)
    return ''.join(c for c in text if c.isalnum())


def recognized_chars(transcript, duration):
    for segment in transcript['result']['segments']:
        if segment.get('no_speech_prob', 0) > .995:
            continue
        for word in segment.get('words', []):
            start, end = word['start'], word['end']
            text = normalize(word['word'], transcript['language'])
            if not text or not (0 <= start < end <= duration + .05) or end - start > 6:
                continue
            width = (end - start) / len(text)
            for position, char in enumerate(text):
                yield char, start + position * width, start + (position + 1) * width, word.get('probability', 0)


def recognized_phonetics(chars):
    for char, start, end, prob in chars:
        code = PHONETIC(char)
        if not code:
            continue
        width = (end - start) / len(code)
        for position, unit in enumerate(code):
            yield unit, start + position * width, start + (position + 1) * width, prob


def local_hits(target, chars, min_similarity=None, min_prob=.12, scale=1.0):
    """Bit-parallel longest common subsequence allows insertions and substitutions."""
    masks = {}
    for index, char in enumerate(target):
        masks[char] = masks.get(char, 0) | (1 << index)
    count_bits = getattr(int, 'bit_count', lambda value: bin(value).count('1'))
    size = len(target)
    minimum = max(3, math.ceil(size * .50))
    maximum = math.ceil(size * 1.45)
    threshold = min_similarity if min_similarity is not None else (.75 if size <= 4 else .65 if size <= 6 else .55)
    candidates = []
    for first, (initial, start, _, _) in enumerate(chars):
        if initial not in masks:
            continue
        state, probability, previous_end = 0, 0, start
        best = None
        for last in range(first, min(len(chars), first + maximum)):
            char, next_start, end, confidence = chars[last]
            if next_start - previous_end > 2.8 or end - start > 20:
                break
            previous_end = end
            probability += confidence
            mask = masks.get(char, 0)
            combined = state | mask
            state = combined & ~(combined - ((state << 1) | 1))
            length = last - first + 1
            if not mask or length < minimum or probability / length < min_prob:
                continue
            similarity = min(1.0, scale * 2 * count_bits(state) / (size + length))
            if similarity < threshold:
                continue
            rank = similarity + .085 * probability / length - .035 * abs(length - size) / size
            if best is None or rank > best[0]:
                best = (rank, first, last, start, end, similarity, probability / length)
        if best:
            candidates.append(best)
    chosen = []
    for hit in sorted(candidates, reverse=True):
        if any(hit[1] <= old[2] and old[1] <= hit[2] for old in chosen):
            continue
        chosen.append(hit)
        if len(chosen) == 12:
            break
    return chosen


def link(left, right):
    ordinal_gap = right['sourceIndex'] - left['sourceIndex']
    source_gap = right['sourceTime'] - left['sourceTime']
    audio_gap = right['audioStart'] - left['audioStart']
    if not 1 <= ordinal_gap <= 10 or not 0 < source_gap <= 65 or left['audioEnd'] > right['audioStart'] + .06:
        return None
    ratio = audio_gap / source_gap
    if not .48 <= ratio <= 2.05:
        return None
    return .27 * (ordinal_gap - 1) + .95 * abs(math.log(ratio))


def best_path(candidates, banned=None):
    scores, parents = [], []
    for position, right in enumerate(candidates):
        if banned and right['sourceIndex'] == banned[0] and abs(right['audioStart'] - banned[1]) < 1.3:
            scores.append(0)
            parents.append(None)
            continue
        reward = (right['similarity'] - .50) * 4 + .30 * right['probability'] - .0015 * min(120, abs(right['audioStart'] - right['sourceTime']))
        best, parent = reward, None
        for previous in range(position - 1, -1, -1):
            left = candidates[previous]
            if right['audioStart'] - left['audioStart'] > 58:
                break
            if not scores[previous]:
                continue
            cost = link(left, right)
            if cost is not None and reward + scores[previous] - cost > best:
                best, parent = reward + scores[previous] - cost, previous
        scores.append(best)
        parents.append(parent)
    if not scores:
        return 0, []
    index = max(range(len(scores)), key=scores.__getitem__)
    score = scores[index]
    path = []
    while index is not None and scores[index]:
        path.append(candidates[index])
        index = parents[index]
    return score, path[::-1]


def well_supported(path):
    return (len(path) >= 2 and
            len({line['normalizedText'] for line in path}) >= 2 and
            statistics.median(line['similarity'] for line in path) >= .55)


def bridge(left, right, lines):
    missing = right['sourceIndex'] - left['sourceIndex'] - 1
    source_delta = right['sourceTime'] - left['sourceTime']
    audio_delta = right['audioStart'] - left['audioStart']
    if not (1 <= missing <= 2 and source_delta <= 14 and .80 <= audio_delta / source_delta <= 1.24
            and min(left['similarity'], right['similarity']) >= .62):
        return []
    estimated = []
    for index in range(left['sourceIndex'] + 1, right['sourceIndex']):
        item = lines[index]
        fraction = (item['t'] - left['sourceTime']) / source_delta
        start = left['audioStart'] + fraction * audio_delta
        if not (0 < fraction < 1 and start >= left['audioEnd'] - .1 and start < right['audioStart'] - .25):
            return []
        estimated.append(dict(sourceIndex=index, sourceTime=item['t'], sourceText=item['text'],
                              audioStart=start, audioEnd=start + .05, similarity=None, kind='interpolated'))
    return estimated


def fit_sections(lines, transcript, duration):
    chars = sorted(recognized_chars(transcript, duration), key=lambda char: char[1])
    ph_chars = list(recognized_phonetics(chars)) if transcript['language'] == 'zh' and PHONETIC is not None else None
    normalized = [normalize(line['text'], transcript['language']) for line in lines]
    hit_cache, candidates = {}, []
    for index, (line, target) in enumerate(zip(lines, normalized)):
        if not 3 <= len(target) <= 96 or ':' in unicodedata.normalize('NFKC', line['text']):
            continue
        if target not in hit_cache:
            hits = local_hits(target, chars)
            if ph_chars is not None and len(target) >= 6 and not any('\u3040' <= ch <= '\u30ff' for ch in target):
                ph_target = PHONETIC(target)
                if len(ph_target) >= 6:
                    for ph_hit in local_hits(ph_target, ph_chars, min_similarity=.63, min_prob=.12, scale=.90):
                        if not any(ph_hit[3] <= old[4] and old[3] <= ph_hit[4] for old in hits):
                            hits.append(ph_hit)
            hit_cache[target] = hits
        for _, _, _, start, end, similarity, probability in hit_cache[target]:
            candidates.append(dict(sourceIndex=index, sourceTime=line['t'], sourceText=line['text'],
                                   audioStart=start, audioEnd=min(end, duration), similarity=similarity,
                                   probability=probability, normalizedText=target, kind='observed'))
    candidates.sort(key=lambda line: (line['audioStart'], line['sourceIndex']))
    sections = []
    while candidates:
        score, path = best_path(candidates)
        if not well_supported(path):
            break
        selected = []
        for left, right in zip(path, path[1:]):
            selected.append(left)
            selected.extend(bridge(left, right, lines))
        selected.append(path[-1])
        first, last = path[0], path[-1]
        for line in selected:
            line.pop('normalizedText', None)
        sections.append(dict(score=score, observedCount=len(path), sourceStart=first['sourceIndex'],
                             sourceEnd=last['sourceIndex'], lines=selected))
        candidates = [line for line in candidates if
                      (line['sourceIndex'] < first['sourceIndex'] and line['audioEnd'] <= first['audioStart']) or
                      (line['sourceIndex'] > last['sourceIndex'] and line['audioStart'] >= last['audioEnd'])]
    return sorted(sections, key=lambda section: section['sourceStart'])


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, result):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)


def run_key(key):
    if not KEY.fullmatch(key):
        raise ValueError('Invalid track key')
    track = read(ROOT / 'data/lyrics/tracks' / (key + '.json'))
    alignment, match = track['alignment'], track['match']
    if alignment.get('humanVerified') is not False or match.get('status') not in ('matched', 'candidate_review_required'):
        raise ValueError('No eligible lyric source')
    identity = dict(key=key, rowKey=track['rowKey'], audioSha256=track['audio']['sha256'], sourceId=match['sourceId'])
    directory = ROOT / '.tmp/live-lyrics-alignment' / key
    transcript_path = directory / 'medium-transcript.json'
    if not transcript_path.is_file():
        return {'key': key, 'status': 'transcript_missing'}
    transcript = read(transcript_path)
    if (transcript.get('kind') != 'whole_live_transcript' or transcript.get('model') != 'whisper-medium' or
            transcript.get('transcriptionGeneratorSha256') != TRANSCRIPTION_FINGERPRINT or
            any(transcript.get(field) != value for field, value in identity.items())):
        return {'key': key, 'status': 'transcript_stale'}
    raw_source = (ROOT / 'data/lyrics' / match['sourcePath']).read_bytes()
    source = json.loads(raw_source)
    audio = ROOT / track['audio']['url'].split('?')[0]
    if not audio.is_file() or hashlib.sha256(audio.read_bytes()).hexdigest() != identity['audioSha256']:
        raise ValueError('Audio missing or changed')
    ffprobe = ROOT / 'tools/ffmpeg' / ('ffprobe.exe' if os.name == 'nt' else 'ffprobe')
    duration = float(subprocess.check_output([str(ffprobe), '-v', 'error', '-show_entries', 'format=duration',
                                              '-of', 'csv=p=0', str(audio)], timeout=15).strip())
    if not 0 < duration <= 6 * 60 * 60:
        raise ValueError('Invalid probed audio duration')
    sections = fit_sections(source['lines'], transcript, duration)
    output = directory / 'medium-fuzzy-candidates.json'
    candidate = dict(identity, kind='live_fuzzy_alignment_candidates', schemaVersion=1, alignmentAlgorithmVersion=3,
                     alignmentGeneratorSha256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                     sourceSha256=hashlib.sha256(raw_source).hexdigest(), model='whisper-medium',
                     humanVerified=False, publicationEligible=False, durationSeconds=duration, sections=sections)
    write_json(output, candidate)
    observed = sum(section['observedCount'] for section in sections)
    total = sum(len(section['lines']) for section in sections)
    return {'key': key, 'status': 'candidates_ready' if sections else 'review_required', 'observed': observed,
            'interpolated': total - observed, 'sourceLineCount': len(source['lines']),
            'candidatePath': output.relative_to(ROOT).as_posix()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--keys')
    parser.add_argument('--protection')
    parser.add_argument('--output', default=str(ROOT / '.tmp/live-lyrics-alignment/fuzzy-summary.json'))
    parser.add_argument('--transcribe-missing', action='store_true')
    parser.add_argument('--threads', type=int, default=16)
    args = parser.parse_args()
    if args.keys:
        keys = args.keys.split(',')
    elif args.protection:
        keys = [item['key'] for item in read(Path(args.protection))['tracks']
                if item.get('eligible') is True and item.get('status') == 'positively_empty_current']
    else:
        keys = [path.parent.name for path in (ROOT / '.tmp/live-lyrics-alignment').glob('*/medium-transcript.json')]
    started, results = time.perf_counter(), []
    model = None
    for key in dict.fromkeys(keys):
        item_started = time.perf_counter()
        try:
            result = run_key(key)
            if args.transcribe_missing and result['status'] in ('transcript_missing', 'transcript_stale'):
                if model is None:
                    import torch
                    import whisper
                    torch.set_num_threads(max(1, min(args.threads, os.cpu_count() or 1)))
                    model = whisper.load_model('medium', device='cpu')
                from transcribe_live_lyrics import transcribe_live
                transcribe_live(argparse.Namespace(key=key, model='medium'), model=model)
                result = run_key(key)
        except Exception as error:
            result = {'key': key, 'status': 'error', 'error': str(error)}
        result['elapsedSeconds'] = round(time.perf_counter() - item_started, 3)
        results.append(result)
    summary = {'schemaVersion': 1, 'kind': 'live_section_batch_unpublished', 'model': 'whisper-medium',
               'counts': dict(Counter(item['status'] for item in results)), 'requested': len(results),
               'elapsedSeconds': round(time.perf_counter() - started, 3), 'humanVerified': False,
               'publicationPerformed': False, 'tracks': results}
    write_json(Path(args.output), summary)
    print(json.dumps({key: value for key, value in summary.items() if key != 'tracks'}))


if __name__ == '__main__':
    main()
