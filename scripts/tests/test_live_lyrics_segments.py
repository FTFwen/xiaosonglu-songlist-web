import math
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from live_lyrics_segments import (locate_line_candidates, ordered_section_candidates,
                                  fit_bounded_timeline, strictly_ordered_audio_anchors)


def words(text, start=10, probability=.9, gap=.3):
    result = []
    for index, char in enumerate(text):
        result.append({'word': char, 'start': start + index * gap, 'end': start + index * gap + .2, 'probability': probability})
    return result


class SectionTests(unittest.TestCase):
    def test_normalizes_full_width_and_punctuation(self):
        lines = [{'text': 'ＡＢＣＤＥＦ，你好', 't': 0}]
        found = locate_line_candidates(words('abcdef你好'), lines)
        self.assertTrue(found)
        self.assertGreater(found[0]['similarity'], .99)

    def test_never_crosses_unrecognized_long_pause(self):
        sequence = words('完整的一句歌词', start=10)
        for word in sequence[-3:]:
            word['start'] += 3
            word['end'] += 3
        self.assertFalse(locate_line_candidates(sequence, [{'text': '完整的一句歌词', 't': 0}]))

    def test_short_line_cannot_be_an_anchor(self):
        self.assertFalse(locate_line_candidates(words('呀呀呀'), [{'text': '呀呀呀', 't': 0}]))

    def test_repeat_is_contextual_not_a_standalone_anchor(self):
        sequence = words('独特的第一句歌词') + words('重复副歌歌词', start=20) + words('独特的第二句歌词', start=28) + words('重复副歌歌词', start=36)
        lines = [{'text': '独特的第一句歌词', 't': 0}, {'text': '重复副歌歌词', 't': 10}, {'text': '独特的第二句歌词', 't': 20}, {'text': '重复副歌歌词', 't': 30}]
        sections = ordered_section_candidates(sequence, lines)
        self.assertEqual(sections[0]['distinctTextCount'], 3)
        self.assertTrue(any(line['repeatedSourceText'] for line in sections[0]['lines']))
        single = ordered_section_candidates(words('重复副歌歌词'), lines)
        self.assertEqual(single, [])

    def test_omission_leaves_gap_not_fake_text(self):
        sequence = words('开头的完整句子') + words('结尾的完整句子', start=20)
        lines = [{'text': '开头的完整句子', 't': 0}, {'text': '中间漏唱的句子', 't': 5}, {'text': '结尾的完整句子', 't': 10}]
        sections = ordered_section_candidates(sequence, lines)
        self.assertEqual([line['sourceIndex'] for line in sections[0]['lines']], [0, 2])
        self.assertNotIn('中间漏唱的句子', [line['sourceText'] for line in sections[0]['lines']])

    def test_partial_line_keeps_only_the_observed_prefix(self):
        sequence = words('开头的完整句子') + words('这句歌唱到一半', start=15) + words('结尾的完整句子', start=25)
        lines = [{'text': '开头的完整句子', 't': 0}, {'text': '这句歌唱到一半就停了', 't': 10}, {'text': '结尾的完整句子', 't': 20}]
        sections = ordered_section_candidates(sequence, lines)
        partial = next(line for line in sections[0]['lines'] if line['sourceIndex'] == 1)
        self.assertEqual(partial['observedText'], '这句歌唱到一半')
        self.assertTrue(partial['prefixOnly'])
        self.assertNotIn('就停了', partial['observedText'])

    def test_two_choruses_are_disambiguated_by_later_context(self):
        sequence = (words('开头的独特句子', start=0) + words('重复副歌歌词', start=8) +
                    words('中间的独特句子', start=16) + words('重复副歌歌词', start=24) +
                    words('结尾的独特句子', start=32))
        lines = [{'text': '开头的独特句子', 't': 0}, {'text': '重复副歌歌词', 't': 10},
                 {'text': '中间的独特句子', 't': 20}, {'text': '重复副歌歌词', 't': 30},
                 {'text': '结尾的独特句子', 't': 40}]
        sections = ordered_section_candidates(sequence, lines)
        repeats = [line for line in sections[0]['lines'] if line['repeatedSourceText']]
        self.assertEqual([(line['sourceIndex'], line['audioStart']) for line in repeats], [(1, 8), (3, 24)])

    def test_out_of_order_text_cannot_form_a_section(self):
        sequence = words('后面的不同句子') + words('前面的不同句子', start=20)
        lines = [{'text': '前面的不同句子', 't': 0}, {'text': '后面的不同句子', 't': 20}]
        self.assertFalse(any(section['status'] == 'candidate' for section in ordered_section_candidates(sequence, lines)))

    def test_filtered_source_lines_keep_original_indices(self):
        sequence = words('前面的完整句子', start=0) + words('后面的完整句子', start=10)
        lines = [{'text': '前面的完整句子', 't': 1, 'sourceIndex': 5},
                 {'text': '后面的完整句子', 't': 10, 'sourceIndex': 9}]
        found = ordered_section_candidates(sequence, lines)[0]['lines']
        self.assertEqual([line['sourceIndex'] for line in found], [5, 9])
        self.assertEqual([line['sourceTime'] for line in found], [1, 10])

    def test_one_sung_chorus_cannot_fill_adjacent_duplicate_source_lines(self):
        sequence = words('开头的独特句子', start=0) + words('重复副歌歌词', start=8) + words('结尾的独特句子', start=16)
        lines = [{'text': '开头的独特句子', 't': 0}, {'text': '重复副歌歌词', 't': 10},
                 {'text': '重复副歌歌词', 't': 20}, {'text': '结尾的独特句子', 't': 30}]
        found = [line for section in ordered_section_candidates(sequence, lines) for line in section['lines']]
        self.assertFalse(any(line['sourceIndex'] in (1, 2) for line in found))

    def test_backward_occurrences_compare_with_last_retained_anchor(self):
        anchors = [{'sourceIndex': index, 'audioStart': position}
                   for position, index in enumerate([34, 12, 13, 35])]
        kept = strictly_ordered_audio_anchors(anchors)
        self.assertEqual([line['sourceIndex'] for line in kept], [34, 35])

    def test_timeline_needs_three_distinct_anchors(self):
        anchors = [{'sourceTime': index * 10, 'audioStart': index * 10 + 3, 'sourceText': '相同副歌'} for index in range(3)]
        with self.assertRaises(ValueError):
            fit_bounded_timeline(anchors, 100)

    def test_timeline_slope_is_bounded(self):
        anchors = [{'sourceTime': index * 20, 'audioStart': index * 20.4 + 3, 'sourceText': '不同歌词' + str(index)} for index in range(5)]
        result = fit_bounded_timeline(anchors, 300)
        self.assertAlmostEqual(result['scale'], 1.02)

    def test_local_tempo_change_is_not_declared_global_fit(self):
        anchors = [{'sourceTime': 0, 'audioStart': 10, 'sourceText': '第一独特句'}, {'sourceTime': 30, 'audioStart': 40, 'sourceText': '第二独特句'}, {'sourceTime': 60, 'audioStart': 80, 'sourceText': '第三独特句'}, {'sourceTime': 90, 'audioStart': 120, 'sourceText': '第四独特句'}]
        with self.assertRaisesRegex(ValueError, 'local alignment'):
            fit_bounded_timeline(anchors, 150)


if __name__ == '__main__':
    unittest.main()
