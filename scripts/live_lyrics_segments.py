"""Pure text/sequence primitives for reviewable live-section alignment.

Audio energy never establishes lyric identity. These helpers only propose ordered
candidates from recognized words; acoustic alignment and human review are separate.
"""
import difflib
import math
import re
import statistics
import unicodedata


def normalize_text(value):
    return re.sub(r'[^\w\u3040-\u30ff\u3400-\u9fff]', '',
                  unicodedata.normalize('NFKC', str(value)).lower(), flags=re.UNICODE)


def _hit(words, first, last, target):
    phrase = ''.join(normalize_text(word.get('word', '')) for word in words[first:last])
    similarity = difflib.SequenceMatcher(None, target, phrase, autojunk=False).ratio()
    return {'audioStart': words[first]['start'], 'audioEnd': words[last - 1]['end'],
            'similarity': similarity, 'phrase': phrase,
            'meanProbability': sum(word.get('probability', 0) for word in words[first:last]) / (last - first),
            'recognizedText': ''.join(word.get('word', '') for word in words[first:last]),
            'wordStart': first, 'wordEnd': last}


def locate_line_candidates(words, lines, max_gap_seconds=2):
    """Find candidate lyric lines without crossing unrecognized long pauses.

    Every source line is searched independently. Callers must disambiguate repeated
    text using different neighboring lines rather than treating a single chorus as
    an anchor. A short line cannot anchor a section by itself.
    """
    targets = {}
    source_by_index = {}
    ordinal_by_index = {}
    for index, line in enumerate(lines):
        source_index = line.get('sourceIndex', index)
        source_by_index[source_index] = line
        ordinal_by_index[source_index] = index
        text = normalize_text(line['text'])
        if len(text) >= 6:
            targets.setdefault(text, []).append(source_index)
    hits = []
    for target, indices in targets.items():
        candidates = []
        for first in range(len(words)):
            phrase = ''
            previous_end = None
            for last in range(first, min(len(words), first + 60)):
                word = words[last]
                if previous_end is not None and word['start'] - previous_end > max_gap_seconds:
                    break
                phrase += normalize_text(word.get('word', ''))
                previous_end = word['end']
                if not phrase:
                    continue
                if len(phrase) > max(len(target) * 1.8, len(target) + 4):
                    break
                if len(phrase) < max(3, len(target) * .70):
                    continue
                candidate = _hit(words, first, last + 1, target)
                if candidate['similarity'] >= .68:
                    candidates.append(candidate)
            if len(phrase) > max(len(target) * 1.8, len(target) + 4):
                continue
        # Retain only local text/time maxima; overlapping token shifts are not
        # independent anchors. Limit pathological ASR hallucination output.
        candidates.sort(key=lambda item: (item['similarity'], item['meanProbability'], -item['audioStart']), reverse=True)
        selected = []
        for candidate in candidates:
            if any(not (candidate['audioEnd'] <= item['audioStart'] or candidate['audioStart'] >= item['audioEnd'])
                   for item in selected):
                continue
            selected.append(candidate)
            if len(selected) >= 8:
                break
        for source_index in indices:
            for candidate in selected:
                hits.append({**candidate, 'sourceIndex': source_index, 'sourceOrdinal': ordinal_by_index[source_index], 'sourceText': source_by_index[source_index]['text'],
                             'sourceTime': source_by_index[source_index]['t'],
                             'repeatedSourceText': len(indices) > 1})
    return hits


def strictly_ordered_audio_anchors(anchors):
    kept = []
    for hit in sorted(anchors, key=lambda item: (item['audioStart'], item['sourceIndex'])):
        # Compare against the last retained item, not the preceding array entry:
        # [34, 12, 13] must reject both backward occurrences.
        if kept and hit['sourceIndex'] <= kept[-1]['sourceIndex']:
            continue
        kept.append(hit)
    return kept


def observed_source_prefix(line, phrase):
    """Return only the prefix actually supported by the recognized phrase.

    A stopped half-line must not make the forced aligner consume its unseen
    suffix. Homophones are scored against every source prefix, so Japanese
    script differences do not automatically truncate an otherwise full line.
    """
    original = str(line['text'])
    positions = [index for index, char in enumerate(original) if normalize_text(char)]
    if not positions:
        return None
    best = None
    for count in range(1, len(positions) + 1):
        source = original[:positions[count - 1] + 1]
        score = difflib.SequenceMatcher(None, normalize_text(source), phrase, autojunk=False).ratio()
        if best is None or score > best[0]:
            best = (score, count, source)
    if best[0] < .78:
        return None
    text = best[2]
    return {**line, 'text': text, 'sourceTextFull': original,
            'prefixOnly': best[1] < len(positions), 'prefixSimilarity': best[0]}


def ordered_section_candidates(words, lines):
    """Greedily chain the strongest distinct-text candidates in lyric/audio order.

    This is a candidate generator, not a claim that omitted lyrics were performed.
    Sections are built from neighboring accepted hits; gaps are explicitly retained.
    """
    source_by_index = {line.get('sourceIndex', index): line for index, line in enumerate(lines)}
    hits = locate_line_candidates(words, lines)
    usable = [hit for hit in hits if hit['similarity'] >= .78 and hit['meanProbability'] >= .40]
    # Unique lyrics provide context. A repeated lyric may join only if its position
    # lies between two different, unique neighboring lines.
    unique = [hit for hit in usable if not hit['repeatedSourceText']]
    unique.sort(key=lambda hit: (hit['audioStart'], hit['sourceIndex']))
    # Dynamic programming avoids choosing a late, high-scoring line and thereby
    # discarding the preceding verse. Only source order + audio order can advance.
    best = []
    for index, hit in enumerate(unique):
        best.append((1 + hit['similarity'], [hit]))
        for previous in range(index):
            tail = best[previous][1][-1]
            if tail['sourceIndex'] < hit['sourceIndex'] and tail['audioEnd'] <= hit['audioStart']:
                score = best[previous][0] + 1 + hit['similarity']
                if score > best[index][0]:
                    best[index] = (score, best[previous][1] + [hit])
    chain = max((item[1] for item in best), key=lambda path: (len(path), sum(x['similarity'] for x in path)), default=[])
    anchors = list(chain)
    repeat_proposals = []
    for left, right in zip(chain, chain[1:]):
        by_source = {}
        for hit in usable:
            if (hit['repeatedSourceText'] and left['sourceIndex'] < hit['sourceIndex'] < right['sourceIndex']
                    and left['audioEnd'] <= hit['audioStart'] and hit['audioEnd'] <= right['audioStart']):
                by_source.setdefault(hit['sourceIndex'], []).append(hit)
        for candidates in by_source.values():
            # Neighboring distinct lines only disambiguate the occurrence. They
            # do not supply the eventual timing of the repeated lyric itself.
            ratio = ((candidates[0]['sourceTime'] - left['sourceTime']) /
                     max(.001, right['sourceTime'] - left['sourceTime']))
            expected = left['audioStart'] + ratio * (right['audioStart'] - left['audioStart'])
            candidates.sort(key=lambda hit: abs(hit['audioStart'] - expected))
            if len(candidates) > 1 and abs(candidates[0]['audioStart'] - candidates[1]['audioStart']) < 1:
                continue
            repeat_proposals.append(candidates[0])
    # A physical ASR occurrence may satisfy only one source occurrence. When
    # adjacent duplicate lyric lines both claim it, discard every such claim.
    by_occurrence = {}
    for hit in repeat_proposals:
        by_occurrence.setdefault((hit['wordStart'], hit['wordEnd']), []).append(hit)
    for occurrences in by_occurrence.values():
        if len(occurrences) == 1:
            anchors.append(occurrences[0])
    raw_anchors = strictly_ordered_audio_anchors(anchors)
    anchors = []
    for hit in raw_anchors:
        observed = observed_source_prefix(source_by_index[hit['sourceIndex']], hit['phrase'])
        if observed is not None:
            anchors.append({**hit, 'observedText': observed['text'],
                            'prefixOnly': observed['prefixOnly'],
                            'prefixSimilarity': observed['prefixSimilarity']})
    sections = []
    for anchor in anchors:
        if not sections or anchor['sourceOrdinal'] - sections[-1]['lines'][-1]['sourceOrdinal'] > 2 or anchor['audioStart'] - sections[-1]['lines'][-1]['audioEnd'] > 8:
            sections.append({'lines': [anchor]})
        else:
            sections[-1]['lines'].append(anchor)
    for section in sections:
        section['audioStart'] = section['lines'][0]['audioStart']
        section['audioEnd'] = section['lines'][-1]['audioEnd']
        section['distinctTextCount'] = len({normalize_text(line['sourceText']) for line in section['lines']})
        section['status'] = 'candidate' if section['distinctTextCount'] >= 2 else 'ambiguous_or_insufficient'
    return sections


def fit_bounded_timeline(anchors, duration, min_scale=.97, max_scale=1.03):
    """Fit only a fallback between independently verified section anchors.

    It does not represent local tempo changes and cannot fill unobserved sections.
    """
    groups = {normalize_text(anchor['sourceText']) for anchor in anchors}
    if len(anchors) < 3 or len(groups) < 3:
        raise ValueError('Need at least three distinct lyric-text anchors')
    ordered = sorted(anchors, key=lambda anchor: anchor['sourceTime'])
    if ordered[-1]['sourceTime'] - ordered[0]['sourceTime'] < 8:
        raise ValueError('Anchors cover too little source time')
    n = len(ordered)
    mean_x = sum(anchor['sourceTime'] for anchor in ordered) / n
    mean_y = sum(anchor['audioStart'] for anchor in ordered) / n
    denominator = sum((anchor['sourceTime'] - mean_x) ** 2 for anchor in ordered)
    slope = sum((anchor['sourceTime'] - mean_x) * (anchor['audioStart'] - mean_y) for anchor in ordered) / denominator
    slope = min(max_scale, max(min_scale, slope))
    intercept = mean_y - slope * mean_x
    residuals = [anchor['audioStart'] - (anchor['sourceTime'] * slope + intercept) for anchor in ordered]
    center = statistics.median(residuals)
    mad = statistics.median(abs(value - center) for value in residuals)
    keep = [index for index, value in enumerate(residuals) if abs(value - center) <= max(1.0, 3 * mad)]
    if len(keep) < 3:
        raise ValueError('Too few consistent anchors')
    if any(abs(residuals[index]) > 2.5 for index in keep):
        raise ValueError('Section anchors disagree; local alignment is required')
    if any(not (0 <= ordered[index]['audioStart'] < duration) for index in keep):
        raise ValueError('Anchor lies outside audio')
    return {'scale': round(slope, 8), 'interceptSeconds': round(intercept, 6),
            'anchorsUsed': keep, 'anchorsRejected': [index for index in range(n) if index not in keep],
            'maxResidualSeconds': round(max(abs(residuals[index]) for index in keep), 6),
            'caveat': 'Interpolation between accepted local sections only; not per-line verification.'}
