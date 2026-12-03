import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from align_live_lyrics_fuzzy import fit_sections


TEXT = [
    'silver trees beside the mountain', 'morning birds prepare for winter',
    'gentle foxes follow drifting shadows', 'open windows welcome starlight',
    'ocean waves return to shore', 'old boats rest under the willow',
    'golden leaves surround the garden', 'falling rain covers empty streets',
    'a second skyline greets the dawn', 'bright sparrows gather by the river',
]


def source(text=TEXT):
    return [{'text': line, 't': index * 4 + 10} for index, line in enumerate(text)]


def transcript(at):
    return {'language': 'en', 'result': {'segments': [{'words': [
        {'word': word, 'start': start + index * .3, 'end': start + index * .3 + .24, 'probability': .8}
        for start, text in at for index, word in enumerate(text.split())
    ]}]}}


def flatten(sections):
    return [line for section in sections for line in section['lines']]


class FuzzySectionsTest(unittest.TestCase):
    def test_short_restart_uses_longer_take(self):
        performance = [(1, TEXT[0]), (5, TEXT[1])]
        performance += [(18 + index * 4, text) for index, text in enumerate(TEXT[:7])]
        result = flatten(fit_sections(source(), transcript(performance), 50))
        self.assertEqual([line['sourceIndex'] for line in result], list(range(7)))
        self.assertAlmostEqual(result[0]['audioStart'], 18)

    def test_half_take_with_typo_and_one_asr_hole(self):
        performance = [(2 + (index - 2) * 4, TEXT[index]) for index in range(2, 9) if index != 5]
        performance[2] = (performance[2][0], 'ocean wayves return too shore')
        result = flatten(fit_sections(source(), transcript(performance), 29))
        self.assertEqual([line['sourceIndex'] for line in result], list(range(2, 9)))
        self.assertEqual(result[3]['kind'], 'interpolated')
        self.assertAlmostEqual(result[3]['audioStart'], 14)
        self.assertEqual(result[2]['kind'], 'observed')

    def test_gap_caused_by_skipped_lines_is_not_interpolated(self):
        performance = [(4 * index + 1, TEXT[source_index]) for index, source_index in enumerate([0, 1, 2, 3, 6, 7, 8, 9])]
        result = flatten(fit_sections(source(), transcript(performance), 35))
        self.assertTrue(result)
        self.assertFalse(set([4, 5]).intersection(line['sourceIndex'] for line in result))

    def test_repeated_chorus_prefers_temporally_closer_section(self):
        performance = [(4 * index + 10, text) for index, text in enumerate(TEXT[:5])]
        result = flatten(fit_sections(source(TEXT[:5] * 2), transcript(performance), 35))
        self.assertEqual([line['sourceIndex'] for line in result], list(range(5)))

    def test_two_line_low_confidence_section_is_accepted(self):
        performance = [(5, 'silver trees beside a mountain'), (9, 'morning birds prepares for winter')]
        tx = transcript([])
        tx['result']['segments'] = [{'no_speech_prob': 0.92, 'words': [
            {'word': word, 'start': start + index * .3, 'end': start + index * .3 + .24, 'probability': .18}
            for start, text in performance for index, word in enumerate(text.split())
        ]}]
        result = flatten(fit_sections(source(TEXT[:2]), tx, 20))
        self.assertEqual([line['sourceIndex'] for line in result], [0, 1])

    def test_chinese_homophone_section_is_recovered(self):
        zh_src = [{'text': '杀伐阵云密布红缨猎火惹天命谁主', 't': 10}, {'text': '挥军千营共呼交逢擂鼓弯弓折眉目', 't': 16}]
        tx = {'language': 'zh', 'result': {'segments': [{'no_speech_prob': 0.85, 'words': [
            {'word': '沙发正云密布红营烈火热天明水煮', 'start': 10.0, 'end': 14.5, 'probability': .4},
            {'word': '灰军迁隐共福江峰雷鼓挽攻折眉目', 'start': 16.0, 'end': 20.5, 'probability': .4},
        ]}]}}
        result = flatten(fit_sections(zh_src, tx, 25))
        self.assertEqual([line['sourceIndex'] for line in result], [0, 1])

    def test_unrelated_transcript_is_rejected(self):
        performance = [(4 * index + 1, 'apples kiwi pear mango raspberries apricot') for index in range(9)]
        self.assertEqual(fit_sections(source(), transcript(performance), 40), [])


if __name__ == '__main__':
    unittest.main()
