"""Cache provenance for local live-lyric evidence. No network or publication."""
import hashlib
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]


def code_fingerprint(*names):
    digest = hashlib.sha256()
    for name in names:
        path = ROOT / 'scripts' / name
        digest.update(name.encode('utf-8'))
        digest.update(b'\0')
        digest.update(path.read_bytes())
        digest.update(b'\0')
    return digest.hexdigest()


TRANSCRIPTION_FINGERPRINT = code_fingerprint('transcribe_live_lyrics.py')
ALIGNMENT_FINGERPRINT = code_fingerprint('live_lyrics_segments.py', 'align_live_lyrics_sections.py')
