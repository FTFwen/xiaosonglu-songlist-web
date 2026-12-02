import dataclasses
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from align_live_lyrics_sections import (non_sung_line, usable_transcript_segments, word_line_ranges,
                                        acoustic_boundary, prepare_alignment_groups)
from live_lyrics_segments import normalize_text
from transcribe_live_lyrics import language_for_track


def timing(word, start=1, end=2, probability=.8):
    from whisper.timing import WordTiming
    return WordTiming(word=word, tokens=[], start=start, end=end, probability=probability)


class ForcedAlignmentTests(unittest.TestCase):
    def test_source_script_only_supplies_missing_language_hint(self):
        self.assertEqual(language_for_track({}, {'lines': [{'text': '君の願いよ未来よ'}]})[0], 'ja')
        self.assertEqual(language_for_track({}, {'lines': [{'text': '这是一句完整的中文歌词'}]}), ('zh', 'source_script_han'))
        self.assertEqual(language_for_track({'language': '英文'}, {'lines': [{'text': '中文'}]})[0], 'en')
        with self.assertRaisesRegex(ValueError, 'script evidence'):
            language_for_track({}, {'lines': [{'text': '12345'}]})

    def test_every_group_line_uses_only_observed_prefix(self):
        lines = []
        for index, (full, observed) in enumerate([
                ('开头完整的一句歌词', '开头完整'), ('中间完整的一句歌词', '中间完整'),
                ('结尾完整的一句歌词', '结尾完整的一句歌词')]):
            lines.append({'sourceIndex': index + 5, 'sourceOrdinal': index,
                          'sourceText': full, 'observedText': observed,
                          'audioStart': index * 5, 'audioEnd': index * 5 + 2})
        groups = prepare_alignment_groups({'lines': lines})
        self.assertEqual(len(groups), 1)
        self.assertEqual([line['sourceText'] for line in groups[0]],
                         ['开头完整', '中间完整', '结尾完整的一句歌词'])
        self.assertEqual([line['sourceTextFull'] for line in groups[0]],
                         [line['sourceText'] for line in lines])

    def test_group_duration_is_relative_to_current_group(self):
        lines = [{'sourceIndex': index, 'sourceOrdinal': index,
                  'sourceText': '完整歌词' + str(index), 'observedText': '完整歌词' + str(index),
                  'audioStart': start, 'audioEnd': start + 1}
                 for index, start in enumerate([0, 6, 12, 21, 26, 30])]
        groups = prepare_alignment_groups({'lines': lines})
        self.assertEqual([len(group) for group in groups], [4, 2])

    def test_music_and_credits_are_not_fabricated_singing(self):
        self.assertTrue(non_sung_line('music...'))
        self.assertTrue(non_sung_line('作词 : R Sound Design'))
        self.assertTrue(non_sung_line('作曲：测试'))
        self.assertFalse(non_sung_line('词不达意'))

    def test_hallucinated_repetition_is_excluded(self):
        transcript = {'result': {'segments': [
            {'text': '正常演唱内容', 'words': [{'word': '正常'}], 'avg_logprob': -.2},
            {'text': '歌词' * 80, 'words': [{'word': '歌词'}], 'avg_logprob': -.2},
            {'text': '低可信', 'words': [{'word': '低'}], 'avg_logprob': -2},
        ]}}
        self.assertEqual(len(usable_transcript_segments(transcript)), 1)

    def test_forced_words_map_to_known_text_not_recognized_text(self):
        original = [{'sourceIndex': 3, 'sourceText': '僕の願いよ 未来よ', 'sourceTime': 12}]
        recognized = 'ぼくのねがいよみらいよ'
        words = [timing(char) for char in original[0]['sourceText'].replace(' ', '')]
        mapped = word_line_ranges(words, original)
        self.assertEqual(len(mapped), 1)
        self.assertEqual(len(mapped[0]['words']), len(words))
        self.assertEqual(mapped[0]['sourceText'], original[0]['sourceText'])
        self.assertNotEqual(recognized, original[0]['sourceText'])

    def test_acoustic_boundary_uses_nearby_transition_not_peak(self):
        import numpy as np
        rate = 16000
        samples = np.zeros(rate * 3, dtype=np.float32)
        t = np.arange(int(.8 * rate)) / rate
        samples[int(1.2 * rate):int(2 * rate)] = .08 * np.sin(2 * np.pi * 220 * t)
        start = acoustic_boundary(samples, 1.0, 'start')
        end = acoustic_boundary(samples, 2.15, 'end')
        self.assertAlmostEqual(start['time'], 1.2, delta=.04)
        self.assertAlmostEqual(end['time'], 2.0, delta=.04)
        self.assertTrue(start['mixtureOnly'])
        self.assertFalse(acoustic_boundary(np.zeros(rate * 3, dtype=np.float32), 1, 'start')['adjusted'])

    def test_changed_token_boundaries_fail_closed(self):
        original = [{'sourceIndex': 3, 'sourceText': '真正的原歌词', 'sourceTime': 12}]
        with self.assertRaisesRegex(ValueError, 'token boundaries'):
            word_line_ranges([timing('识别'), timing('错误')], original)

    def test_incomplete_forced_alignment_fails_closed(self):
        original = [{'sourceIndex': 3, 'sourceText': '完整的一句歌词', 'sourceTime': 12}]
        with self.assertRaisesRegex(ValueError, 'not fully aligned'):
            word_line_ranges([timing('完整的')], original)


if __name__ == '__main__':
    unittest.main()
