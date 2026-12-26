"""Tests for the Telegram review copy of a reel over 50 MB (SHI-433, SHI-408).

    python3 -m unittest hermes-bootstrap/tests/reel_review_copy_test.py

The encoding tests need ffmpeg and are skipped without it; they run in the Hermes image.
"""
import importlib.util
import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


rc = load("rc", "shift-reel-review-copy.py")
ra = load("ra_for_review", "shift-reel-approval.py")
ip = load("ip_for_review", "shift-instagram-publish.py")
HAS_FFMPEG = bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))
MB = 1000 * 1000


def make(path, seconds=8, video="60M", audio=True, source="testsrc2"):
    """A synthetic vertical reel. A high constant bitrate makes it heavy without a long render."""
    cmd = ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"{source}=size=1080x1920:rate=30:duration={seconds}"]
    if audio:
        cmd += ["-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:duration={seconds}", "-c:a", "aac"]
    subprocess.run(cmd + ["-c:v", "libx264", "-preset", "ultrafast", "-b:v", video, "-minrate", video, "-maxrate", video, "-bufsize", video,
                          "-x264-params", "nal-hrd=cbr", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(path)], check=True)


@unittest.skipUnless(HAS_FFMPEG, "ffmpeg is not installed")
class Encoding(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.tmp.cleanup)
        cls.video = Path(cls.tmp.name) / "reel.mp4"
        make(cls.video)
        cls.sha = ra.sha256_file(cls.video)
        cls.first = rc.ensure(cls.video, cls.sha)
        cls.copy = Path(cls.first["path"])

    def test_the_original_is_over_the_limit_and_stays_byte_identical(self):
        self.assertGreater(self.video.stat().st_size, 50 * 1024 * 1024)
        self.assertEqual(ra.sha256_file(self.video), self.sha)

    def test_the_copy_is_small_and_matches_the_original(self):
        self.assertEqual(self.copy.name, "reel.review.mp4")
        self.assertLessEqual(self.copy.stat().st_size, 45 * MB)
        a, b = rc.facts(self.video), rc.facts(self.copy)
        self.assertEqual((a["width"], a["height"], a["frames"], a["audio"]), (b["width"], b["height"], b["frames"], b["audio"]))
        self.assertAlmostEqual(a["duration"], b["duration"], delta=0.1)
        self.assertGreaterEqual(self.first["similarity"], rc.MIN_SIMILARITY)

    def test_a_second_call_reuses_the_copy(self):
        before = self.copy.stat().st_mtime_ns
        again = rc.ensure(self.video, self.sha)
        self.assertTrue(again["reused"])
        self.assertEqual(self.copy.stat().st_mtime_ns, before)

    def test_a_damaged_copy_is_made_again(self):
        self.copy.write_bytes(b"not the copy")
        again = rc.ensure(self.video, self.sha)
        self.assertFalse(again["reused"])
        self.assertGreater(self.copy.stat().st_size, 1000)

    def test_nothing_partial_is_left_behind(self):
        self.assertEqual(sorted(p.name for p in Path(self.tmp.name).iterdir()), ["reel.mp4", "reel.review.json", "reel.review.mp4"])


@unittest.skipUnless(HAS_FFMPEG, "ffmpeg is not installed")
class Correspondence(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.video = self.dir / "reel.mp4"

    def test_a_changed_original_gets_a_new_copy(self):
        make(self.video, 1, "4M")
        rc.ensure(self.video, ra.sha256_file(self.video))
        old = (self.dir / "reel.review.mp4").read_bytes()
        make(self.video, 1, "4M", source="smptebars")
        self.assertFalse(rc.ensure(self.video, ra.sha256_file(self.video))["reused"])
        self.assertNotEqual((self.dir / "reel.review.mp4").read_bytes(), old)

    def test_metadata_that_is_not_utf8_does_not_stop_the_copy(self):
        make(self.video, 1, "4M")
        named = self.dir / "named.mp4"
        subprocess.run([b"ffmpeg", b"-v", b"error", b"-y", b"-i", str(self.video).encode(), b"-c", b"copy", b"-metadata", b"title=caf\xe9",
                        str(named).encode()], check=True)
        self.assertFalse(rc.ensure(named, ra.sha256_file(named))["reused"])

    def test_a_silent_reel_stays_silent(self):
        make(self.video, 1, "4M", audio=False)
        self.assertFalse(rc.facts(rc.ensure(self.video, ra.sha256_file(self.video))["path"])["audio"])

    def test_another_video_of_the_same_shape_is_not_accepted_as_the_copy(self):
        make(self.video, 1, "4M")
        make(self.dir / "other.mp4", 1, "4M", source="smptebars")
        with self.assertRaisesRegex(rc.ReviewError, "imagen"):
            rc.verify(self.video, self.dir / "other.mp4")

    def test_a_shorter_copy_is_not_accepted(self):
        make(self.video, 2, "4M")
        make(self.dir / "short.mp4", 1, "4M")
        with self.assertRaises(rc.ReviewError):
            rc.verify(self.video, self.dir / "short.mp4")

    def test_a_copy_over_the_limit_is_refused_and_removed(self):
        make(self.video, 1, "4M")
        old, rc.COPY_LIMIT = rc.COPY_LIMIT, 1000
        self.addCleanup(setattr, rc, "COPY_LIMIT", old)
        with self.assertRaises(rc.ReviewError):
            rc.ensure(self.video, ra.sha256_file(self.video))
        self.assertEqual([p.name for p in self.dir.iterdir()], ["reel.mp4"])


class Guards(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.video = self.dir / "reel.mp4"
        self.video.write_bytes(b"V" * 1000)

    def test_a_video_that_is_not_the_one_of_the_request_gets_no_copy(self):
        with self.assertRaisesRegex(rc.ReviewError, "solicitud"):
            rc.ensure(self.video, "0" * 64)
        self.assertEqual([p.name for p in self.dir.iterdir()], ["reel.mp4"])

    def test_an_encoder_that_fails_or_is_missing_is_one_clear_error_and_leaves_nothing(self):
        with self.assertRaises(rc.ReviewError):
            rc.ensure(self.video, ra.sha256_file(self.video))      # 1000 bytes that are not a video, or no ffmpeg at all
        self.assertEqual([p.name for p in self.dir.iterdir()], ["reel.mp4"])

    def store(self):
        return ra.Store(self.dir / "a.db", self.dir / "k", approver_id=1, clock=lambda: 1_800_000_000.0)

    def test_a_review_copy_can_never_be_requested_nor_published(self):
        store = self.store()
        link = self.dir / "final.mp4"
        copy = self.dir / "reel.review.mp4"
        copy.write_bytes(b"C" * 100)
        link.symlink_to(copy)
        for path in (copy, link):
            with self.assertRaisesRegex(ra.ApprovalError, "review copy"):
                store.create_request(key="k", video_path=path, caption="c", title="t", series="s", duration_s=5.0,
                                     slot=1_800_010_000.0, qc_ok=True)
            pub = ip.Publisher(token="t" * 40, app_id="1", app_secret="s", transport=None, store=store, ledger_path=self.dir / "l.jsonl",
                               analytics_path=self.dir / "an.json", enabled=True)
            out = pub.advance({"key": "k", "video_path": str(path), "caption": "c", "id": 1})
            self.assertEqual(out["state"], "refused")
            self.assertIn("review copy", out["detail"])


if __name__ == "__main__":
    unittest.main()
