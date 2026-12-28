from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
TOOLS_DIR = REPO_ROOT / "tools"
INGEST = TOOLS_DIR / "ingest_song_cut_audio.py"
SYNC = TOOLS_DIR / "sync_song_audio_assets.py"

sys.path.insert(0, str(TOOLS_DIR))
import download_song_cut_audio as download_tool  # noqa: E402
import ingest_song_cut_audio as ingest_tool  # noqa: E402
import sync_latest_performance_audio as sync_latest_tool  # noqa: E402
from types import SimpleNamespace  # noqa: E402
from unittest.mock import patch  # noqa: E402


def m4a(payload: bytes) -> bytes:
    return b"\x00\x00\x00\x18ftypM4A " + payload


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


class SongAudioPipelineTests(unittest.TestCase):
    def make_replacement_root(self) -> tuple[tempfile.TemporaryDirectory[str], Path, bytes, bytes]:
        temporary = tempfile.TemporaryDirectory()
        root = Path(temporary.name)
        old_bytes = m4a(b"old-audio")
        new_bytes = m4a(b"reviewed-new-audio")
        target = root / "assets" / "audio" / "song_1.m4a"
        target.parent.mkdir(parents=True)
        target.write_bytes(old_bytes)
        source = root / "assets" / "audio" / "source" / "live-test" / "01_cut.m4a"
        source.parent.mkdir(parents=True)
        source.write_bytes(new_bytes)
        cut_url = "https://www.bilibili.com/video/BV1replacement/"
        source_identity = "https://bilibili.com/video/bv1replacement"
        write_json(source.parent / "_source_manifest.json", {
            "schemaVersion": 1,
            "items": {
                "1": {
                    "sourceIdentity": source_identity,
                    "songKey": "测试歌",
                    "file": source.name,
                    "bytes": len(new_bytes),
                    "sha256": digest(new_bytes),
                }
            },
        })
        write_json(root / "data" / "xiaosonglu" / "audio_index.json", {
            "count": 1,
            "audios": {"测试歌": f"assets/audio/song_1.m4a?v={digest(old_bytes)[:12]}"},
            "verificationTargets": [],
        })
        write_json(root / "data" / "xiaosonglu" / "audio_asset_baseline.json", {
            "schemaVersion": 1,
            "count": 1,
            "files": {"assets/audio/song_1.m4a": {"bytes": len(old_bytes), "sha256": digest(old_bytes)}},
        })
        write_json(root / "data" / "xiaosonglu" / "song_cut_index.json", {"items": [{
            "clip_date": "2026-09-09", "song_name": "测试歌", "clip_bvid": "BV1replacement",
            "clip_url": cut_url, "clip_kind": "single", "duplicate_key": "2026-09-09::测试歌", "duplicate_status": "primary",
        }]})
        write_json(root / "data" / "xiaosonglu" / "replay_song_segments.json", {
            "segments": [{
                "replay_id": "live:live-test", "replay_date": "2026-09-09", "segment_index": 1,
                "song_name": "测试歌", "cut_link": cut_url,
            }],
        })
        write_json(root / "data" / "xiaosonglu" / "curated.json", {
            "live": {"liveId": "live-test", "date": "2026-09-09"},
            "songs": [{
                "segmentIndex": 1,
                "songName": "测试歌",
                "cut": {"url": cut_url, "bvid": "BV1replacement", "kind": "single"},
                "audioAction": "replace-existing",
                "audioReplacementReason": "reviewed test replacement",
                "audioSha256": digest(new_bytes),
                "audioBytes": len(new_bytes),
                "audioTarget": "assets/audio/song_1.m4a",
            }],
        })
        return temporary, root, old_bytes, new_bytes

    def run_ingest(self, root: Path) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(INGEST), "--root", str(root), "--curated", "data/xiaosonglu/curated.json"],
            text=True,
            capture_output=True,
            check=False,
        )

    def test_reviewed_replacement_is_idempotent_and_recreates_missing_target(self) -> None:
        temporary, root, _, new_bytes = self.make_replacement_root()
        self.addCleanup(temporary.cleanup)
        first = self.run_ingest(root)
        self.assertEqual(first.returncode, 0, first.stderr)
        first_result = json.loads(first.stdout)
        self.assertTrue(first_result["changed"])
        self.assertEqual(first_result["replaced"][0]["status"], "replaced")
        index = json.loads((root / "data/xiaosonglu/audio_index.json").read_text(encoding="utf-8"))
        self.assertEqual(index["audios"]["测试歌"], f"assets/audio/song_1.m4a?v={digest(new_bytes)[:12]}")
        self.assertEqual(index["verificationTargets"], ["测试歌"])

        second = self.run_ingest(root)
        self.assertEqual(second.returncode, 0, second.stderr)
        second_result = json.loads(second.stdout)
        self.assertFalse(second_result["changed"])
        self.assertEqual(second_result["replaced"][0]["status"], "already-current")

        (root / "assets/audio/song_1.m4a").unlink()
        third = self.run_ingest(root)
        self.assertEqual(third.returncode, 0, third.stderr)
        self.assertEqual((root / "assets/audio/song_1.m4a").read_bytes(), new_bytes)
        self.assertEqual(json.loads(third.stdout)["replaced"][0]["status"], "created-target")

    def test_replacement_requires_reason_before_mutating_audio(self) -> None:
        temporary, root, old_bytes, _ = self.make_replacement_root()
        self.addCleanup(temporary.cleanup)
        curated_path = root / "data/xiaosonglu/curated.json"
        curated = json.loads(curated_path.read_text(encoding="utf-8"))
        del curated["songs"][0]["audioReplacementReason"]
        write_json(curated_path, curated)
        result = self.run_ingest(root)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("audioReplacementReason", result.stderr)
        self.assertEqual((root / "assets/audio/song_1.m4a").read_bytes(), old_bytes)

    def test_selective_baseline_adoption_uses_exact_reviewed_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            first = m4a(b"new-first")
            second = m4a(b"stable-second")
            first_path = root / "assets/audio/song_1.m4a"
            second_path = root / "assets/audio/song_2.m4a"
            first_path.parent.mkdir(parents=True)
            first_path.write_bytes(first)
            second_path.write_bytes(second)
            write_json(root / "data/xiaosonglu/audio_index.json", {
                "count": 2,
                "audios": {
                    "一": f"assets/audio/song_1.m4a?v={digest(first)[:12]}",
                    "二": f"assets/audio/song_2.m4a?v={digest(second)[:12]}",
                },
                "verificationTargets": ["一"],
            })
            old_first = m4a(b"old-first")
            write_json(root / "data/xiaosonglu/audio_asset_baseline.json", {
                "schemaVersion": 1,
                "count": 2,
                "files": {
                    "assets/audio/song_1.m4a": {"bytes": len(old_first), "sha256": digest(old_first)},
                    "assets/audio/song_2.m4a": {"bytes": len(second), "sha256": digest(second)},
                },
            })
            command = [
                sys.executable, str(SYNC), "--root", str(root), "--source-base", "https://example.invalid/",
                "--adopt-baseline", "--adopt-spec", f"assets/audio/song_1.m4a|{len(first)}|{digest(first)}", "--quiet",
            ]
            result = subprocess.run(command, text=True, capture_output=True, check=False)
            self.assertEqual(result.returncode, 0, result.stderr)
            baseline = json.loads((root / "data/xiaosonglu/audio_asset_baseline.json").read_text(encoding="utf-8"))
            self.assertEqual(baseline["files"]["assets/audio/song_1.m4a"]["sha256"], digest(first))
            self.assertEqual(baseline["files"]["assets/audio/song_2.m4a"]["sha256"], digest(second))

    def test_explicit_bilibili_page_is_preserved_over_segment_index(self) -> None:
        explicit_url = "https://www.bilibili.com/video/BV1YQ1vzWEz7/?p=13&spm_id_from=test#frag"
        bare_url = "https://www.bilibili.com/video/BV1YQ1vzWEz7/?spm_id_from=test"
        self.assertEqual(
            download_tool.download_page_url(explicit_url, 12, "collection"),
            "https://www.bilibili.com/video/BV1YQ1vzWEz7/?p=13",
        )
        self.assertEqual(
            download_tool.download_page_url(bare_url, 12, "collection"),
            "https://www.bilibili.com/video/BV1YQ1vzWEz7/?p=12",
        )
        self.assertEqual(
            ingest_tool.download_source_identity(explicit_url, 12, "collection"),
            "https://bilibili.com/video/bv1yq1vzwez7?p=13",
        )
        self.assertEqual(
            ingest_tool.download_source_identity(bare_url, 12, "collection"),
            "https://bilibili.com/video/bv1yq1vzwez7?p=12",
        )

    def test_rejects_colliding_audio_sha256_across_songs(self) -> None:
        temporary, root, old_bytes, _ = self.make_replacement_root()
        self.addCleanup(temporary.cleanup)
        source_dir = root / "assets" / "audio" / "source" / "live-collide"
        source_dir.mkdir(parents=True)
        dup_file = source_dir / "01_dup.m4a"
        dup_file.write_bytes(old_bytes)
        cut_url = "https://www.bilibili.com/video/BV1collide/"
        write_json(source_dir / "_source_manifest.json", {
            "schemaVersion": 1,
            "items": {
                "1": {
                    "sourceIdentity": "https://bilibili.com/video/bv1collide",
                    "songKey": "另一首歌",
                    "file": dup_file.name,
                    "bytes": len(old_bytes),
                    "sha256": digest(old_bytes),
                }
            },
        })
        write_json(root / "data" / "xiaosonglu" / "curated_collide.json", {
            "live": {"liveId": "live-collide", "date": "2026-09-10"},
            "songs": [{
                "segmentIndex": 1,
                "songName": "另一首歌",
                "cut": {"url": cut_url, "bvid": "BV1collide", "kind": "single"},
            }],
        })
        result = subprocess.run(
            [
                sys.executable, str(INGEST), "--root", str(root),
                "--curated", "data/xiaosonglu/curated_collide.json",
                "--source-dir", "assets/audio/source/live-collide",
            ],
            text=True, capture_output=True, check=False,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("collides with existing asset", result.stderr)
        self.assertFalse((root / "assets" / "audio" / "song_2.m4a").exists())

    def test_fetch_cut_handles_non_utf8_subprocess_output(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            yt_dlp = root / "fake_yt_dlp.py"
            yt_dlp.write_text(
                "import sys\n"
                "from pathlib import Path\n"
                "sys.stdout.buffer.write(b'prefix \\xb0\\xa1 suffix\\n')\n"
                "sys.stderr.buffer.write(b'warn \\x80\\xff\\n')\n"
                "dest = Path(sys.argv[-2])\n"
                "dest.write_bytes(b'\\x00\\x00\\x00\\x18ftypM4A ok')\n",
                encoding="utf-8",
            )
            dest = root / "out.m4a"
            args = SimpleNamespace(
                root=str(root),
                yt_dlp="fake_yt_dlp.py",
                ffmpeg_dir="tools/ffmpeg",
                cookies_file="",
                timeout_seconds=30,
            )
            real_run = subprocess.run

            def run_via_python(command, *pargs, **kwargs):
                return real_run([sys.executable, *command], *pargs, **kwargs)

            with patch.object(sync_latest_tool.subprocess, "run", side_effect=run_via_python):
                ok = sync_latest_tool.fetch_cut(args, "https://www.bilibili.com/video/BV1test/?p=1", dest)
            self.assertTrue(ok)
            self.assertTrue(dest.is_file())

    def test_replace_group_skips_cut_much_shorter_than_existing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            existing = root / "assets" / "audio" / "song_51.m4a"
            existing.parent.mkdir(parents=True)
            existing.write_bytes(m4a(b"existing-full"))
            args = SimpleNamespace(
                root=str(root),
                yt_dlp="tools/yt-dlp/yt-dlp.exe",
                ffmpeg_dir="tools/ffmpeg",
                cookies_file="",
                timeout_seconds=30,
                duration_tolerance=0.05,
            )
            group = {
                "date": "2026-12-20",
                "liveId": "BV17bUszgEsH",
                "title": "test",
                "songs": [{
                    "key": "我的歌",
                    "song": "我的歌",
                    "segmentIndex": 3,
                    "cutUrl": "https://www.bilibili.com/video/BV17bUszgEsH/?p=3",
                    "cutBvid": "BV17bUszgEsH",
                    "audioTarget": "assets/audio/song_51.m4a",
                    "expectedSeconds": None,
                    "previousDate": "2026-10-01",
                }],
            }

            def fake_fetch(_args, _url, dest):
                dest.write_bytes(m4a(b"short-cut"))
                return True

            def fake_probe(_ffmpeg_dir, path):
                return 94.0 if ".scratch_" in path.name else 234.6

            with patch.object(sync_latest_tool, "fetch_cut", side_effect=fake_fetch), \
                 patch.object(sync_latest_tool, "probe_duration", side_effect=fake_probe):
                prepared, skipped = sync_latest_tool.replace_group(args, group)

            self.assertEqual(prepared, [])
            self.assertEqual(len(skipped), 1)
            self.assertIn("much shorter than existing", skipped[0]["reason"])
            live_dir = root / sync_latest_tool.SOURCE_REL / "BV17bUszgEsH"
            self.assertEqual(list(live_dir.glob(".scratch_*.m4a")), [])


if __name__ == "__main__":
    unittest.main()
