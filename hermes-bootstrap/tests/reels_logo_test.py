"""Tests for the official logo ending: vendored assets, closing length, and the check on the rendered video.

    python3 -m unittest hermes-bootstrap/tests/reels_logo_test.py
"""
import hashlib
import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

REELS = Path(__file__).resolve().parent.parent / "reels"
BRAND = REELS / "public" / "brand"


def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, REELS / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


lc = load("logo_check", "scripts/logo_check.py")
mk = load("make_reel", "scripts/make_reel.py")


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *args], check=True)


class VendoredAssetsTest(unittest.TestCase):
    def test_the_three_official_files_are_present_and_match_their_recorded_hash(self):
        source = json.loads((BRAND / "SOURCE.json").read_text())
        for name in ("imagotipo-h.svg", "imagotipo h b.svg", "isotipo b.svg"):
            digest = hashlib.sha256((BRAND / name).read_bytes()).hexdigest()
            self.assertEqual(digest, source["sha256"][name], name)

    def test_the_preferred_logo_is_the_horizontal_imagotype_on_cream(self):
        svg = (BRAND / "imagotipo-h.svg").read_text()
        self.assertIn("#F6F0E1", svg)
        self.assertEqual(lc.LOGO_FILE, "imagotipo-h.svg")

    def test_the_end_card_uses_the_vendored_svg_and_never_a_generated_image(self):
        src = (REELS / "src" / "scenes.tsx").read_text()
        self.assertIn("brand/imagotipo-h.svg", src)
        self.assertNotIn("logo.png", src)
        self.assertNotIn("image_generate", (REELS / "scripts" / "make_reel.py").read_text())

    def test_rendering_needs_no_download(self):
        for f in ("src/scenes.tsx", "src/Reel.tsx"):
            self.assertNotRegex((REELS / f).read_text(), r"https?://")


class ClosingLengthTest(unittest.TestCase):
    BASE = {"slug": "test-reel", "intro": {"headline": "a", "durationSec": 4}, "outro": {"headline": "b", "durationSec": 3},
            "steps": [{"title": "t", "body": "b", "durationSec": 5}]}

    def errors(self, logo_sec):
        s = json.loads(json.dumps(self.BASE))
        if logo_sec is not None:
            s["logoSec"] = logo_sec
        return mk.validate(s, str(REELS))[0]

    def test_default_closing_is_inside_two_and_a_half_to_three_seconds(self):
        self.assertGreaterEqual(lc.DEFAULT_LOGO_S, 2.5)
        self.assertLessEqual(lc.DEFAULT_LOGO_S, 3.0)
        self.assertEqual(self.errors(None), [])

    def test_a_closing_outside_the_range_is_rejected(self):
        for bad in (1.5, 2.4, 3.1, 5):
            self.assertTrue(any("logoSec" in e for e in self.errors(bad)), bad)

    def test_the_range_edges_are_accepted(self):
        for ok in (2.5, 2.8, 3.0):
            self.assertEqual(self.errors(ok), [], ok)

    def test_the_timeline_closing_matches_the_spec_value(self):
        src = (REELS / "src" / "timeline.ts").read_text()
        self.assertIn("spec.logoSec ?? 2.8", src)
        self.assertNotIn("+ 0.5) * FPS", src)


class LogoPresenceTest(unittest.TestCase):
    W, H = 1080, 1920

    def make_video(self, path, with_logo, shift_x=0, dur=3.0):
        """A video whose last frames show the official logo (or an empty cream screen) like the render does."""
        ref = Path(path).with_suffix(".ref.png")
        lc.render_reference(BRAND / lc.LOGO_FILE, lc.LOGO_WIDTH_PX, ref)
        cream = f"color=c=0xF6F0E1:s={self.W}x{self.H}:d={dur}:r=30"
        if with_logo:
            ff("-f", "lavfi", "-i", cream, "-i", str(ref), "-filter_complex",
               f"[0:v][1:v]overlay=(W-w)/2+{shift_x}:(H-h)/2", "-pix_fmt", "yuv420p", str(path))
        else:
            ff("-f", "lavfi", "-i", cream, "-pix_fmt", "yuv420p", str(path))

    def test_a_video_ending_with_the_official_logo_passes(self):
        with tempfile.TemporaryDirectory() as d:
            v = Path(d) / "ok.mp4"
            self.make_video(v, True)
            report = lc.check_video(v, BRAND / lc.LOGO_FILE)
            self.assertTrue(report["ok"], report)
            self.assertGreater(report["score"], lc.MIN_SCORE)

    def test_a_video_ending_without_the_logo_fails(self):
        with tempfile.TemporaryDirectory() as d:
            v = Path(d) / "no.mp4"
            self.make_video(v, False)
            report = lc.check_video(v, BRAND / lc.LOGO_FILE)
            self.assertFalse(report["ok"], report)

    def test_the_old_png_card_is_not_accepted_as_the_official_logo(self):
        with tempfile.TemporaryDirectory() as d:
            v = Path(d) / "old.mp4"
            old = REELS / "public" / "logo.png"
            if not old.exists():
                self.skipTest("old logo.png is gone")
            ff("-f", "lavfi", "-i", f"color=c=0xF6F0E1:s={self.W}x{self.H}:d=3:r=30", "-i", str(old), "-filter_complex",
               "[1:v]scale=700:-1[l];[0:v][l]overlay=(W-w)/2:(H-h)/2", "-pix_fmt", "yuv420p", str(v))
            self.assertFalse(lc.check_video(v, BRAND / lc.LOGO_FILE)["ok"])

    def test_a_logo_far_from_the_center_fails(self):
        with tempfile.TemporaryDirectory() as d:
            v = Path(d) / "off.mp4"
            self.make_video(v, True, shift_x=260)
            self.assertFalse(lc.check_video(v, BRAND / lc.LOGO_FILE)["ok"])

    def test_the_logo_must_stay_until_the_end_not_only_flash(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            a, b, v = d / "a.mp4", d / "b.mp4", d / "ab.mp4"
            self.make_video(a, True, dur=1.0)
            self.make_video(b, False, dur=2.0)
            (d / "l.txt").write_text(f"file '{a}'\nfile '{b}'\n")
            ff("-f", "concat", "-safe", "0", "-i", str(d / "l.txt"), "-c", "copy", str(v))
            self.assertFalse(lc.check_video(v, BRAND / lc.LOGO_FILE)["ok"])

    def test_a_missing_video_is_not_ok_and_never_raises(self):
        report = lc.check_video("/nonexistent.mp4", BRAND / lc.LOGO_FILE)
        self.assertFalse(report["ok"])
        self.assertIn("error", report)


class RejectionTest(unittest.TestCase):
    def test_a_non_numeric_closing_is_a_validation_error_not_a_crash(self):
        spec = json.loads(json.dumps(ClosingLengthTest.BASE))
        for bad in ("2.8", None, [2.8], True):
            spec["logoSec"] = bad
            errs = mk.validate(spec, str(REELS))[0]
            self.assertTrue(any("logoSec" in e for e in errs), bad)

    def test_a_reel_without_the_logo_leaves_no_final_video_behind(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            final = out / "reel.mp4"
            LogoPresenceTest.make_video(LogoPresenceTest(), final, False)
            report = mk.reject_without_logo(str(final), str(out), BRAND / lc.LOGO_FILE)
            self.assertFalse(report["ok"])
            self.assertFalse(final.exists(), "reel.mp4 must not stay next to a rejected render")
            self.assertTrue((out / "reel.mp4.rejected").exists())
            self.assertTrue((out / "logo_check.json").exists())

    def test_a_reel_with_the_logo_keeps_its_final_video(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            final = out / "reel.mp4"
            LogoPresenceTest.make_video(LogoPresenceTest(), final, True)
            self.assertTrue(mk.reject_without_logo(str(final), str(out), BRAND / lc.LOGO_FILE)["ok"])
            self.assertTrue(final.exists())


class PipelineTest(unittest.TestCase):
    def test_make_reel_checks_the_logo_and_stops_with_needs_human(self):
        src = (REELS / "scripts" / "make_reel.py").read_text()
        self.assertIn("logo_check", src)
        self.assertRegex(src, r"reject_without_logo[\s\S]{0,400}needs_human")

    def test_the_manifest_records_the_logo_check(self):
        self.assertIn("logo_check", (REELS / "scripts" / "make_reel.py").read_text().split("manifest = ")[1])

    def test_the_music_fades_out_over_the_closing(self):
        nar = load("narration", "scripts/narration.py")
        graph = nar.mix_filter(duration_s=30.0, fade_out_s=2.8)
        self.assertIn("afade=t=out:st=27.20:d=2.80", graph)


if __name__ == "__main__":
    unittest.main()
