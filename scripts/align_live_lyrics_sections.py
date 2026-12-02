"""Bounded known-text attention alignment inside accepted live lyric sections.

Every output is an unverified candidate. This command cannot modify the public
catalog, lyric tracks, or shared R2 offsets. Missing lines remain missing.
"""
import argparse
import dataclasses
import hashlib
import json
import os
import pathlib
import re
import statistics
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ['PATH'] = str(ROOT / 'tools/ffmpeg') + os.pathsep + os.environ.get('PATH', '')
sys.path.insert(0, str(ROOT / '.tmp/lyrics-python-deps'))
import numpy as np
import whisper
from whisper.audio import FRAMES_PER_SECOND, N_SAMPLES, log_mel_spectrogram, pad_or_trim
from whisper.timing import find_alignment, merge_punctuations
from live_lyrics_segments import ordered_section_candidates


def non_sung_line(text):
    text = text.strip()
    credit = re.match(r'^(作[词曲]|编曲|词|曲|制作人?|翻译|翻唱|策划|混音(?:师)?|录音(?:师)?|出品(?:人)?|监制|演唱|歌手|和声|吉他|贝斯|母带|小提琴|钢琴|弦乐|鼓|作詞|作編曲|編曲|Vocal|Lyrics|Music|Composer|Arranger|Producer|Guitar|Piano)\s*[:：]', text, re.I)
    metadata = re.match(r'^(music\s*\.*|间奏|純音樂|纯音乐|此歌曲|本歌曲|歌词来自|未经许可|未经著作权人)', text, re.I)
    return bool(credit or metadata)


def usable_transcript_segments(transcript):
    """Reject obvious repeated-token hallucinations, without discarding real gaps."""
    result = []
    for segment in transcript['result'].get('segments', []):
        text = segment.get('text', '')
        words = segment.get('words', [])
        repeated = re.search(r'(.{1,8})\1{5,}', re.sub(r'\s+', '', text))
        if repeated or not words or segment.get('avg_logprob', -10) < -1.5:
            continue
        result.append(segment)
    return result


def acoustic_boundary(samples, coarse_seconds, edge):
    """Conservative local onset/offset suggestion on the original mixture.

    Spectral flux and log-energy rises can refine a nearby boundary, but can
    never identify a lyric. No isolated-vocal claim is made without a separator.
    """
    rate = whisper.audio.SAMPLE_RATE
    if edge not in ('start', 'end') or coarse_seconds < 0 or coarse_seconds * rate >= len(samples):
        return {'time': coarse_seconds, 'adjusted': False, 'reason': 'outside_audio'}
    radius = 1.2
    first = max(0, int((coarse_seconds - radius) * rate))
    last = min(len(samples), int((coarse_seconds + radius) * rate))
    window = int(.02 * rate)
    if last - first < window * 5:
        return {'time': coarse_seconds, 'adjusted': False, 'reason': 'insufficient_audio'}
    frames = np.array([samples[pos:pos + window] for pos in range(first, last - window + 1, window)])
    if len(frames) < 5:
        return {'time': coarse_seconds, 'adjusted': False, 'reason': 'insufficient_frames'}
    rms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)
    spectrum = np.abs(np.fft.rfft(frames * np.hanning(window), axis=1))
    spectrum /= np.maximum(np.sum(spectrum, axis=1, keepdims=True), 1e-9)
    flux = np.r_[0, np.sum(np.maximum(np.diff(spectrum, axis=0), 0), axis=1)]
    energy_change = np.r_[0, np.diff(np.log(rms))]
    if edge == 'end':
        flux = np.r_[np.sum(np.maximum(-np.diff(spectrum, axis=0), 0), axis=1), 0]
        energy_change = np.r_[-np.diff(np.log(rms)), 0]
    score = flux + np.maximum(energy_change, 0) * .1
    median = float(np.median(score))
    mad = float(np.median(np.abs(score - median)))
    candidate_indices = [i for i in range(1, len(frames) - 1)
                         if abs(first / rate + i * .02 - coarse_seconds) <= .35
                         and score[i] >= median + max(.015, 5 * mad)]
    if not candidate_indices or max(rms) < .002:
        return {'time': coarse_seconds, 'adjusted': False, 'reason': 'no_clear_local_acoustic_boundary',
                'mixtureOnly': True}
    # Nearest qualified transition wins, not the mixture's maximum peak.
    chosen = min(candidate_indices, key=lambda i: (abs(first / rate + i * .02 - coarse_seconds), -score[i]))
    result = first / rate + chosen * .02
    return {'time': round(float(result), 3), 'adjusted': bool(abs(result - coarse_seconds) >= .02),
            'reason': 'nearby_energy_and_spectral_transition', 'mixtureOnly': True,
            'correctionSeconds': round(float(result - coarse_seconds), 3)}


def word_line_ranges(words, lines):
    """Map non-overlapping known-text token ranges back to source lines.

    Japanese tokenization may produce standalone whitespace/newline WordTiming
    entries. They carry no lyric characters and must not consume the next line.
    """
    if not words:
        return []
    result = []
    current = None
    position = 0
    chars = []
    selected = []
    for line in lines:
        if not ''.join(char for char in line['sourceText'] if not char.isspace()):
            raise ValueError('Known lyric line contains no text')
    for word in words:
        normalized = ''.join(char for char in word.word if not char.isspace())
        if not normalized:
            continue
        if current is None:
            if len(result) >= len(lines):
                raise ValueError('Forced alignment contains text beyond known lyrics')
            current = lines[len(result)]
            chars = [char for char in current['sourceText'] if not char.isspace()]
            position = 0
            selected = []
        expected = ''.join(chars[position:position + len(normalized)])
        if normalized != expected:
            raise ValueError('Known-text token boundaries changed: %r != %r' % (normalized, expected))
        position += len(normalized)
        selected.append(word)
        if position == len(chars):
            result.append({'sourceIndex': current['sourceIndex'], 'sourceText': current['sourceText'],
                           'sourceTime': current['sourceTime'], 'words': selected})
            current = None
    if current is not None:
        raise ValueError('Known text was not fully aligned: ' + current['sourceText'])
    if len(result) != len(lines):
        raise ValueError('Known-text ranges are incomplete')
    return result


def align_group(model, tokenizer, samples, group, padding=2.0):
    start = max(0.0, group[0]['audioStart'] - padding)
    end = min(len(samples) / whisper.audio.SAMPLE_RATE, group[-1]['audioEnd'] + padding)
    # Whisper attention uses a 30-second receptive field. Split sections rather
    # than silently pretending that DTW covered audio outside this window.
    if end - start > 30:
        raise ValueError('Aligned group exceeds bounded 30-second window')
    sample_start = int(start * whisper.audio.SAMPLE_RATE)
    sample_end = int(end * whisper.audio.SAMPLE_RATE)
    audio = pad_or_trim(samples[sample_start:sample_end], N_SAMPLES)
    mel = log_mel_spectrogram(audio, model.dims.n_mels, padding=0).to(model.device)
    num_frames = max(1, min(mel.shape[-1], int(round((end - start) * FRAMES_PER_SECOND))))
    text = '\n'.join(line['sourceText'] for line in group)
    tokens = tokenizer.encode(text)
    if len(tokens) >= model.dims.n_text_ctx // 2:
        raise ValueError('Known text exceeds model context')
    timings = find_alignment(model, tokenizer, tokens, mel, num_frames)
    merge_punctuations(timings, '"“‘([{', '"”’)]}。，、！？：；')
    ranges = word_line_ranges(timings, group)
    lines = []
    for item in ranges:
        probabilities = [float(word.probability) for word in item['words']]
        words = [dataclasses.asdict(word) for word in item['words']]
        for word in words:
            word['start'] += start
            word['end'] += start
        audio_start = words[0]['start']
        audio_end = words[-1]['end']
        source = next(line for line in group if line['sourceIndex'] == item['sourceIndex'])
        boundary_fallback = []
        # A DTW token pinned to the receptive-field edge is not an onset. Retain
        # the coarse recognized boundary and explicitly label this limitation.
        if audio_start - start < .08:
            audio_start = source['audioStart']
            boundary_fallback.append('start_asr_dtw_at_window_edge')
        if end - audio_end < .08:
            audio_end = source['audioEnd']
            boundary_fallback.append('end_asr_dtw_at_window_edge')
        start_evidence = acoustic_boundary(samples, audio_start, 'start')
        end_evidence = acoustic_boundary(samples, audio_end, 'end')
        refined_start = start_evidence['time']
        refined_end = end_evidence['time']
        if refined_end > refined_start:
            audio_start, audio_end = refined_start, refined_end
        coarse_error = max(abs(audio_start - source['audioStart']), abs(audio_end - source['audioEnd']))
        reasons = []
        if coarse_error > 3:
            reasons.append('forced_alignment_disagrees_with_asr_section')
        if statistics.median(probabilities) < .10:
            reasons.append('low_known_text_token_probability')
        if audio_end - audio_start < .16 or audio_end - audio_start > 20:
            reasons.append('implausible_line_duration')
        if any(words[index]['start'] - words[index - 1]['end'] > 3 for index in range(1, len(words))):
            reasons.append('line_spans_long_unrecognized_gap')
        lines.append({'sourceIndex': item['sourceIndex'], 'sourceText': item['sourceText'],
                      'sourceTextFull': source.get('sourceTextFull', source['sourceText']),
                      'sourceTime': item['sourceTime'], 'audioStart': audio_start, 'audioEnd': audio_end,
                      'coarseAsrStart': source['audioStart'], 'coarseAsrEnd': source['audioEnd'],
                      'coarseBoundaryErrorSeconds': coarse_error, 'asrSimilarity': source['similarity'],
                      'tokenProbabilityMedian': statistics.median(probabilities),
                      'tokenProbabilityMin': min(probabilities), 'words': words,
                      'boundaryFallback': boundary_fallback, 'prefixOnly': source.get('prefixOnly', False),
                      'acousticBoundaries': {'start': start_evidence, 'end': end_evidence},
                      'status': 'review_candidate' if not reasons else 'rejected', 'reasons': reasons})
    return {'audioWindowStart': start, 'audioWindowEnd': end, 'knownText': text,
            'textTokens': len(tokens), 'lines': lines}


from live_lyrics_cache import ALIGNMENT_FINGERPRINT


def prepare_alignment_groups(section):
    observed = [{**line, 'sourceText': line['observedText'],
                 'sourceTextFull': line['sourceText']} for line in section['lines']]
    groups = []
    for line in observed:
        if (not groups or line['sourceOrdinal'] - groups[-1][-1]['sourceOrdinal'] > 1
                or line['audioStart'] - groups[-1][-1]['audioEnd'] > 8
                or line['audioEnd'] - groups[-1][0]['audioStart'] > 24):
            groups.append([line])
        else:
            groups[-1].append(line)
    return groups


def align_live(args, loaded_model=None):
    track_path = ROOT / 'data/lyrics/tracks' / (args.key + '.json')
    track = json.loads(track_path.read_text(encoding='utf-8'))
    transcript_path = ROOT / '.tmp/live-lyrics-alignment' / args.key / (args.model + '-transcript.json')
    transcript = json.loads(transcript_path.read_text(encoding='utf-8'))
    source_path = ROOT / 'data/lyrics' / track['match']['sourcePath']
    source = json.loads(source_path.read_text(encoding='utf-8'))
    audio_path = ROOT / track['audio']['url'].split('?')[0]
    identity = (track['key'], track.get('rowKey'), track['audio']['sha256'], track['match']['sourceId'])
    if transcript.get('identity') and tuple(transcript['identity']) != identity:
        raise ValueError('Transcript identity differs from current lyric track')
    expected = {'key': track['key'], 'rowKey': track.get('rowKey'), 'audioSha256': track['audio']['sha256'],
                'sourceId': track['match']['sourceId']}
    if any(transcript.get(key) != value for key, value in expected.items()):
        raise ValueError('Transcript is not bound to this exact audio/source identity')
    if not audio_path.is_file() or hashlib.sha256(audio_path.read_bytes()).hexdigest() != track['audio']['sha256']:
        raise ValueError('Current audio file is unavailable or changed')
    if source.get('id') != track['match']['sourceId']:
        raise ValueError('Lyric source identity changed')
    segments = usable_transcript_segments(transcript)
    words = [word for segment in segments for word in segment.get('words', [])]
    lines = [{**line, 'sourceIndex': source_index} for source_index, line in enumerate(source['lines'])
             if not non_sung_line(line['text']) and line['text'].strip() != track.get('songName', '').strip()]
    sections = ordered_section_candidates(words, lines)
    accepted = [section for section in sections if section['status'] == 'candidate']
    output = {'schemaVersion': 1, 'kind': 'live_section_alignment_candidates', **expected,
              'alignmentAlgorithmVersion': 2, 'alignmentGeneratorSha256': ALIGNMENT_FINGERPRINT,
              'method': 'whole-live-asr+ordered-distinct-text-sections+bounded-known-text-whisper-dtw',
              'model': 'whisper-' + args.model, 'humanVerified': False, 'publicationEligible': False,
              'sectionsDiscovered': len(sections), 'sectionsAligned': len(accepted), 'sections': [],
              'caveat': 'No unobserved line is filled. Acoustic boundaries and confidence require independent validation; never auto-publish.'}
    if not accepted:
        output['status'] = 'insufficient_continuous_lyric_context'
    else:
        started = time.time()
        model = loaded_model if loaded_model is not None else whisper.load_model(args.model, device='cpu')
        language = transcript.get('language') or {'日文': 'ja', '中文': 'zh', '英文': 'en'}.get(track.get('language'))
        if language not in ('ja', 'zh', 'en'):
            raise ValueError('Transcript has no supported source language')
        tokenizer = whisper.tokenizer.get_tokenizer(model.is_multilingual, language=language, task='transcribe')
        samples = whisper.load_audio(str(audio_path))
        for section in accepted:
            # Do not feed an unobserved skipped lyric into forced alignment.
            # Split at a source omission or an actual long ASR discontinuity.
            groups = prepare_alignment_groups(section)
            result = {'discovered': section, 'groups': []}
            for group in groups:
                try:
                    result['groups'].append(align_group(model, tokenizer, samples, group))
                except (ValueError, IndexError) as error:
                    result['groups'].append({'status': 'rejected', 'reasons': ['alignment_error'], 'error': str(error),
                                             'sourceIndices': [line['sourceIndex'] for line in group]})
            output['sections'].append(result)
        output['elapsedAlignmentSeconds'] = round(time.time() - started, 3)
        output['status'] = 'unverified_candidates'
    path = ROOT / '.tmp/live-lyrics-alignment' / args.key / (args.model + '-section-candidates.json')
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(output, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(temporary, path)
    counts = {'accepted': 0, 'rejected': 0}
    for section in output['sections']:
        for group in section['groups']:
            for line in group.get('lines', []):
                counts['accepted' if line['status'] == 'review_candidate' else 'rejected'] += 1
    print(json.dumps({'key': args.key, 'status': output['status'], 'sections': len(accepted),
                      'lineCandidates': counts, 'output': str(path)}, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--key', required=True)
    parser.add_argument('--model', choices=('base', 'medium'), default='medium')
    align_live(parser.parse_args())
