"""Tests for how make_reel.py uses the narration: validation, the subtitle component contract, and the final audio.

    python3 -m unittest hermes-bootstrap/tests/reels_make_test.py
"""
import importlib.util
import json
import re
import unittest
from pathlib import Path

REELS = Path(__file__).resolve().parent.parent / "reels"
spec = importlib.util.spec_from_file_location("make_reel", REELS / "scripts" / "make_reel.py")
mk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mk)

BASE = {
    "slug": "t-reel",
    "intro": {"headline": "Imagina un barrio", "durationSec": 4.2},
    "steps": [{"title": "Vecinos", "body": "Producen parte de lo que consumen.", "durationSec": 5},
              {"title": "Decisiones", "body": "Deciden juntos.", "durationSec": 5}],
    "outro": {"headline": "Empieza al lado", "durationSec": 2.8},
}
NARRATION = {"intro": "Imagina que un día despiertas.", "steps": ["Tus vecinos producen alimentos.", "Deciden juntos."],
             "outro": "Empieza con quienes tenemos al lado."}


def with_narration(**over):
    s = json.loads(json.dumps(BASE))
    s["narration"] = json.loads(json.dumps(NARRATION))
    for k, v in over.items():
        s["narration"][k] = v
    return s


class ValidationTest(unittest.TestCase):
    def errors(self, s):
        return mk.validate(s, str(REELS))[0]

    def test_a_reel_without_narration_still_validates(self):
        self.assertEqual(self.errors(json.loads(json.dumps(BASE))), [])

    def test_a_complete_narration_validates(self):
        self.assertEqual(self.errors(with_narration()), [])

    def test_one_narration_line_per_step(self):
        errs = self.errors(with_narration(steps=["Solo una."]))
        self.assertTrue(any("narration.steps" in e for e in errs), errs)

    def test_narration_needs_intro_and_outro(self):
        s = with_narration(); del s["narration"]["intro"]
        self.assertTrue(any("narration" in e for e in self.errors(s)))

    def test_long_dashes_are_banned_in_the_narration_too(self):
        errs = self.errors(with_narration(intro="Imagina \u2014 un barrio."))
        self.assertTrue(any("guion largo" in e for e in errs), errs)

    def test_narration_must_not_use_voseo(self):
        errs = self.errors(with_narration(outro="Contanos qué querés construir."))
        self.assertTrue(any("español internacional" in e for e in errs), errs)


class ComponentContractTest(unittest.TestCase):
    """The Remotion side is checked by reading the source: no browser is started in unit tests."""

    def setUp(self):
        self.reel = (REELS / "src" / "Reel.tsx").read_text()
        self.scenes = (REELS / "src" / "scenes.tsx").read_text()
        self.types = (REELS / "src" / "types.ts").read_text()

    def test_spec_type_carries_the_narration_and_subtitles(self):
        self.assertIn("narration?", self.types)
        self.assertIn("subtitles?", self.types)

    def test_reel_renders_subtitles_from_the_spec(self):
        self.assertIn("Subtitles", self.reel)

    def test_subtitles_are_text_only_no_bars_or_lines(self):
        block = re.search(r"export const Subtitles[\s\S]*?\n};", self.scenes)
        self.assertIsNotNone(block, "Subtitles component missing")
        body = block.group(0)
        for forbidden in ("borderBottom", "borderTop", "linearGradient", "<hr", "height: 2", "height: 3", "<svg"):
            self.assertNotIn(forbidden, body)
        self.assertIn("fontFamily", body)

    def test_subtitles_stay_out_of_the_logo_screen(self):
        self.assertRegex(self.reel, r"Subtitles[\s\S]{0,200}logo|logo[\s\S]{0,200}Subtitles")


class RenderPlanTest(unittest.TestCase):
    def test_make_reel_has_a_narration_flag_and_never_mixes_without_voice(self):
        src = (REELS / "scripts" / "make_reel.py").read_text()
        self.assertIn("--narrate", src)
        self.assertIn("needs_human", src)
        self.assertIn("narration.mix", src)

    def test_reels_choose_gemini_with_the_reels_selector_and_never_the_telegram_one(self):
        src = (REELS / "scripts" / "make_reel.py").read_text()
        self.assertIn("gemini_tts.reels_provider() == 'gemini'", src)
        self.assertNotIn("telegram_provider", src)

    def test_needs_human_blocks_the_render(self):
        src = (REELS / "scripts" / "make_reel.py").read_text()
        self.assertRegex(src, r"needs_human[\s\S]{0,300}(sys\.exit|die)\(")


if __name__ == "__main__":
    unittest.main()


class QualityGateTest(unittest.TestCase):
    """make_reel runs the quality gate on every narrated reel; a reel that fails it is not left as a finished one."""

    def run_gate(self, report):
        import tempfile, os
        with tempfile.TemporaryDirectory() as d:
            final = os.path.join(d, "reel.mp4")
            Path(final).write_bytes(b"x")
            r = mk.quality_gate(d, final, with_narration(), gate=lambda *a, **k: report)
            return r, os.path.exists(final), os.path.exists(final + ".rejected"), os.path.exists(os.path.join(d, "qc.json"))

    def test_a_green_report_keeps_the_reel_and_still_asks_for_a_listen(self):
        r, kept, rejected, wrote = self.run_gate({"ok": True, "status": "ok", "failed": [], "human_review_required": True, "checks": {}})
        self.assertTrue(r["ok"]); self.assertTrue(kept); self.assertFalse(rejected); self.assertTrue(wrote)
        self.assertTrue(r["human_review_required"])

    def test_a_failed_report_rejects_the_reel_and_says_why(self):
        r, kept, rejected, wrote = self.run_gate({"ok": False, "status": "needs_human", "failed": ["mix"], "human_review_required": True,
                                                  "checks": {"mix": {"ok": False, "problems": ["silence"]}}})
        self.assertFalse(r["ok"]); self.assertFalse(kept); self.assertTrue(rejected); self.assertTrue(wrote)

    def test_a_gate_that_crashes_is_a_failure_not_a_pass(self):
        import tempfile, os
        def boom(*a, **k):
            raise RuntimeError("no recogniser")
        with tempfile.TemporaryDirectory() as d:
            final = os.path.join(d, "reel.mp4"); Path(final).write_bytes(b"x")
            r = mk.quality_gate(d, final, with_narration(), gate=boom)
            self.assertFalse(r["ok"]); self.assertTrue(os.path.exists(final + ".rejected"))
