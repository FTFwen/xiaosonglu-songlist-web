import json
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from live_lyrics_cache import TRANSCRIPTION_FINGERPRINT, ALIGNMENT_FINGERPRINT
from run_live_lyrics_batch import valid_cached, migrate_compatible_legacy_transcript


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.identity = {'key': 'song-1', 'rowKey': 'fixture', 'audioSha256': 'a' * 64, 'sourceId': 42}

    def write(self, directory, value):
        path = pathlib.Path(directory) / 'cache.json'
        path.write_text(json.dumps(value), encoding='utf-8')
        return path

    def test_candidate_cache_requires_current_code_and_version(self):
        with tempfile.TemporaryDirectory() as directory:
            base = {'kind': 'live_section_alignment_candidates', 'model': 'whisper-medium', **self.identity}
            path = self.write(directory, base)
            self.assertFalse(valid_cached(path, self.identity, 'live_section_alignment_candidates'))
            base.update(alignmentAlgorithmVersion=2, alignmentGeneratorSha256='0' * 64)
            path.write_text(json.dumps(base), encoding='utf-8')
            self.assertFalse(valid_cached(path, self.identity, 'live_section_alignment_candidates'))
            base['alignmentGeneratorSha256'] = ALIGNMENT_FINGERPRINT
            path.write_text(json.dumps(base), encoding='utf-8')
            self.assertTrue(valid_cached(path, self.identity, 'live_section_alignment_candidates'))

    def test_only_known_legacy_transcript_is_migrated(self):
        with tempfile.TemporaryDirectory() as directory:
            value = {'schemaVersion': 1, 'kind': 'whole_live_transcript', 'model': 'whisper-medium',
                     **self.identity, 'language': 'zh', 'languageBasis': 'declared_source_language',
                     'conditionOnPreviousText': False, 'result': {'segments': [{'text': 'actual ASR'}]}}
            path = self.write(directory, value)
            self.assertFalse(valid_cached(path, self.identity, 'whole_live_transcript'))
            self.assertTrue(migrate_compatible_legacy_transcript(path, self.identity, 'zh', 'declared_source_language'))
            self.assertTrue(valid_cached(path, self.identity, 'whole_live_transcript'))
            migrated = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(migrated['transcriptionGeneratorSha256'], TRANSCRIPTION_FINGERPRINT)
            self.assertEqual(migrated['result']['segments'][0]['text'], 'actual ASR')
            self.assertFalse(migrate_compatible_legacy_transcript(path, self.identity, 'zh', 'declared_source_language'))

    def test_legacy_declared_language_without_basis_is_safe_but_script_inference_is_not(self):
        with tempfile.TemporaryDirectory() as directory:
            value = {'schemaVersion': 1, 'kind': 'whole_live_transcript', 'model': 'whisper-medium',
                     **self.identity, 'language': 'zh', 'conditionOnPreviousText': False,
                     'result': {'segments': [{'text': 'actual ASR'}]}}
            path = self.write(directory, value)
            self.assertFalse(migrate_compatible_legacy_transcript(path, self.identity, 'zh', 'source_script_han'))
            self.assertTrue(migrate_compatible_legacy_transcript(path, self.identity, 'zh', 'declared_source_language'))

    def test_legacy_transcript_with_different_language_or_options_fails_closed(self):
        with tempfile.TemporaryDirectory() as directory:
            value = {'schemaVersion': 1, 'kind': 'whole_live_transcript', 'model': 'whisper-medium',
                     **self.identity, 'language': 'ja', 'languageBasis': 'declared_source_language',
                     'conditionOnPreviousText': False, 'result': {'segments': []}}
            path = self.write(directory, value)
            self.assertFalse(migrate_compatible_legacy_transcript(path, self.identity, 'zh', 'declared_source_language'))
            self.assertFalse(valid_cached(path, self.identity, 'whole_live_transcript'))


if __name__ == '__main__':
    unittest.main()
