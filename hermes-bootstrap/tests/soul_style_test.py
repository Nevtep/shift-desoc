"""SHI-413: mycelia-soul-style-v1 is the permanent base style of every reel narration; the emotional direction is optional and cannot change it.

Synthetic fixtures only: no real API call, no key, no Voice ID value.
"""
import hashlib
import importlib.util
import json
import struct
import tempfile
import unittest
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
BOOT = HERE.parent
REELS = BOOT / "reels"
STYLE_FILE = BOOT / "voice" / "mycelia-soul-style-v1.txt"
# The text the owner listened to (samples T_C and F_C), stripped, pinned. Any edit is a new version.
STYLE_V1_SHA256 = "cea8bd16585b3a9e31898602ac8725f8d9f22223538fa4c1b24f13efe9c95755"


def load(name):
    s = importlib.util.spec_from_file_location(name, REELS / "scripts" / (name + ".py"))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


def make_wav(path, seconds, rate=24000, amp=3000):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(struct.pack("<h", amp) * int(rate * seconds))


def words_for(text, start=0.4, step=0.4):
    return [(w, start + i * step, start + i * step + 0.3) for i, w in enumerate(text.split())]


ss = load("soul_style")
nar = load("narration")

BASE_SPEC = {
    "slug": "t",
    "intro": {"durationSec": 4.2}, "steps": [{}, {}], "outro": {"durationSec": 2.8},
    "narration": {"intro": "Tres personas abren un taller. ¿Cómo repartirías lo que ganan?",
                  "steps": ["Lucía dice: «Yo arriesgué mis ahorros».", "Los tres tienen razón."],
                  "outro": "¿Y por qué?"},
}


class BaseStyleTest(unittest.TestCase):
    def test_the_file_holds_exactly_the_text_the_owner_approved(self):
        text = STYLE_FILE.read_text(encoding="utf-8").strip()
        self.assertEqual(hashlib.sha256(text.encode("utf-8")).hexdigest(), STYLE_V1_SHA256)

    def test_the_loader_returns_that_text_its_version_and_its_hash(self):
        base = ss.load_base()
        self.assertEqual(base["version"], "mycelia-soul-style-v1")
        self.assertEqual(base["sha256"], STYLE_V1_SHA256)
        self.assertEqual(hashlib.sha256(base["text"].encode("utf-8")).hexdigest(), STYLE_V1_SHA256)

    def test_the_approved_wording_survives(self):
        t = ss.load_base()["text"]
        for phrase in ("natural, neutral Latin American Spanish", "having coffee with a close friend",
                       "effortless confidence, quiet warmth and curiosity", "Read the script exactly as written"):
            self.assertIn(phrase, t)
        for dropped in ("natural breathing", "meaningful pauses are"):
            self.assertNotIn(dropped, t)

    def test_there_is_one_copy_of_the_text_in_code_and_skills(self):
        marker = "having coffee with a close friend and sharing something you find genuinely interesting"
        hits = [p for p in BOOT.rglob("*") if p.is_file() and p.suffix in (".py", ".md", ".sh", ".json", ".txt", ".yaml")
                and marker in p.read_text(encoding="utf-8", errors="ignore") and p.name != "soul_style_test.py"]
        self.assertEqual([p.relative_to(BOOT).as_posix() for p in hits], ["voice/mycelia-soul-style-v1.txt"])


class ComposeTest(unittest.TestCase):
    def test_without_direction_the_style_is_the_base_byte_for_byte(self):
        self.assertEqual(ss.compose(""), ss.load_base()["text"])
        self.assertEqual(ss.compose(None), ss.load_base()["text"])
        self.assertEqual(ss.compose("   "), ss.load_base()["text"])

    def test_a_direction_follows_the_base_as_its_own_paragraph(self):
        base = ss.load_base()["text"]
        out = ss.compose("A little more thoughtful as the dilemma grows.")
        self.assertTrue(out.startswith(base + "\n\n"))
        self.assertTrue(out.endswith("A little more thoughtful as the dilemma grows."))

    def test_the_base_is_never_altered_by_a_direction(self):
        self.assertEqual(ss.compose("Warm and curious.")[: len(ss.load_base()["text"])], ss.load_base()["text"])


class DirectionLimitsTest(unittest.TestCase):
    def refused(self, text):
        with self.assertRaises(ss.StyleError):
            ss.validate_direction(text)

    def test_speed_rhythm_pauses_whisper_accent_pitch_breathing_and_identity_are_refused(self):
        for bad in ("speak slowly and carefully", "a faster pace at the end", "slow rhythm", "a calm cadence",
                    "long pauses between sentences", "almost whispering", "with an Argentine accent",
                    "a lower pitch", "audible breathing", "change the voice identity", "let the silence grow",
                    "more tempo", "unhurried", "take your time", "a low voice", "in a hushed tone",
                    "deliberate and measured", "stop for a beat", "drawn out", "lingering on the last word"):
            with self.subTest(bad=bad):
                self.refused(bad)

    def test_tone_words_the_base_style_itself_uses_are_not_refused(self):
        for ok in ("quiet confidence", "softly curious", "Warm, with quiet worry in the conversation."):
            with self.subTest(ok=ok):
                self.assertEqual(ss.validate_direction(ok), ok)

    def test_a_direction_over_240_characters_is_refused(self):
        self.refused("curious " * 40)

    def test_a_short_emotional_direction_is_accepted(self):
        for ok in ("Curious and complicit; a little concern in the conversation; the last question sincere.",
                   "Hopeful, as if the story were about a friend.", ""):
            with self.subTest(ok=ok):
                self.assertEqual(ss.validate_direction(ok), ok.strip())


class TagJustificationTest(unittest.TestCase):
    def spec(self, notes=None, intro="Tres personas abren un taller. <short pause> ¿Cómo repartirías lo que ganan?"):
        s = json.loads(json.dumps(BASE_SPEC))
        s["narration"]["intro"] = intro
        if notes is not None:
            s["tag_notes"] = notes
        return s

    def test_an_unjustified_tag_is_refused(self):
        with self.assertRaises(ss.StyleError):
            ss.validate_tags(self.spec())

    def test_a_tag_with_an_empty_reason_is_refused(self):
        with self.assertRaises(ss.StyleError):
            ss.validate_tags(self.spec([{"tag": "<short pause>", "why": "  "}]))

    def test_a_justified_tag_passes_and_is_returned(self):
        notes = [{"tag": "<short pause>", "why": "the question lands after the situation is set"}]
        self.assertEqual(ss.validate_tags(self.spec(notes)), notes)

    def test_a_script_without_tags_needs_no_notes(self):
        self.assertEqual(ss.validate_tags(self.spec(intro="Tres personas abren un taller.")), [])


class RecordTest(unittest.TestCase):
    """What narrate_gemini sends to the voice and what it writes down, with a fake synthesiser."""

    def setUp(self):
        self.d = Path(tempfile.mkdtemp(prefix="style-")); self.addCleanup(__import__("shutil").rmtree, self.d, True)
        self.spec = json.loads(json.dumps(BASE_SPEC))
        self.words = words_for(nar.full_text(self.spec))

    def run_it(self, synth, spec=None):
        spec = spec or self.spec
        return nar.narrate_gemini(spec, self.d / "out", synth, state_path=self.d / "s.json",
                                  recognise_words=lambda p: words_for(nar.full_text(spec)))

    def fake(self, seen, **extra):
        def synth(text, out, style):
            seen.update(text=text, style=style)
            make_wav(out, 12.0)
            r = {"provider": "gemini", "origin": "api", "model": "gemini-3.8-flash-tts", "voice_label": "Mycelia Soul",
                 "audio_s": 12.0, "latency_s": 5.0, "attempts": 1, "chars": len(text), "usage": {"total_tokens": 10}, "seed": None}
            r.update(extra)
            return r
        return synth

    def test_without_direction_gemini_receives_the_base_style_only(self):
        seen = {}
        self.assertEqual(self.run_it(self.fake(seen))["status"], "ok")
        self.assertEqual(seen["style"], ss.load_base()["text"])

    def test_a_per_episode_direction_is_appended_not_substituted(self):
        seen = {}
        self.spec["voice_style"] = "Curious and complicit; the last question sincere."
        self.assertEqual(self.run_it(self.fake(seen))["status"], "ok")
        self.assertEqual(seen["style"], ss.load_base()["text"] + "\n\nCurious and complicit; the last question sincere.")

    def test_the_effective_configuration_is_recorded(self):
        seen = {}
        self.spec["voice_style"] = "Curious and complicit."
        self.spec["narration"]["intro"] = "Tres personas abren un taller. <short pause> ¿Cómo repartirías lo que ganan?"
        self.spec["tag_notes"] = [{"tag": "<short pause>", "why": "the question lands after the situation"}]
        self.words = words_for(nar.full_text(self.spec))
        r = self.run_it(self.fake(seen, seed=7))
        self.assertEqual(r["status"], "ok", r)
        st = r["style"]
        self.assertEqual((st["version"], st["sha256"]), ("mycelia-soul-style-v1", STYLE_V1_SHA256))
        self.assertEqual(st["direction"], "Curious and complicit.")
        self.assertEqual(st["tag_notes"], self.spec["tag_notes"])
        self.assertEqual(st["effective_sha256"], hashlib.sha256(seen["style"].encode("utf-8")).hexdigest())
        self.assertEqual((r["model"], r["seed"]), ("gemini-3.8-flash-tts", 7))
        self.assertEqual((r["usage"], r["attempts"], r["latency_s"]), ({"total_tokens": 10}, 1, 5.0))
        on_disk = json.loads((self.d / "out" / "narration.json").read_text())
        self.assertEqual(on_disk["style"], st)

    def test_no_seed_is_recorded_as_null_and_the_voice_id_never_appears(self):
        seen = {}
        r = self.run_it(self.fake(seen))
        self.assertIsNone(r["seed"])
        blob = (self.d / "out" / "narration.json").read_text()
        for forbidden in ("GEMINI_TTS_VOICE_ID", "voice_id", "api_key", "x-goog"):
            self.assertNotIn(forbidden, blob)

    def test_a_refused_direction_never_reaches_the_api(self):
        calls = []
        self.spec["voice_style"] = "speak slowly"
        r = self.run_it(lambda *a: calls.append(a))
        self.assertEqual(r["status"], "needs_human")
        self.assertEqual(calls, [])
        self.assertIn("direction", r["error"])

    def test_an_unjustified_tag_never_reaches_the_api(self):
        calls = []
        self.spec["narration"]["intro"] = "Tres personas abren un taller. <short pause> ¿Cómo repartirías lo que ganan?"
        r = self.run_it(lambda *a: calls.append(a))
        self.assertEqual(r["status"], "needs_human")
        self.assertEqual(calls, [])


class TelegramStaysIndependentTest(unittest.TestCase):
    def test_the_telegram_voice_does_not_use_the_reels_style(self):
        text = (BOOT / "scripts" / "shift-mycelia-voice.py").read_text(encoding="utf-8")
        for name in ("soul_style", "mycelia-soul-style", "load_base"):
            self.assertNotIn(name, text)

    def test_the_reels_adapter_call_for_telegram_sends_no_reels_style(self):
        text = (BOOT / "reels" / "scripts" / "gemini_tts.py").read_text(encoding="utf-8")
        self.assertNotIn("soul_style", text)


class DocsAndSkillsTest(unittest.TestCase):
    def test_the_direction_document_describes_the_three_layers_and_the_file(self):
        t = (BOOT.parent / "docs" / "mycelia-soul-direction.md").read_text(encoding="utf-8")
        for needle in ("mycelia-soul-style-v1", "voice/mycelia-soul-style-v1.txt", "tag_notes"):
            self.assertIn(needle, t)

    def test_the_reels_skill_points_to_the_file_and_does_not_copy_it(self):
        t = (BOOT / "content-skills" / "shift-reels-series" / "SKILL.md").read_text(encoding="utf-8")
        self.assertIn("mycelia-soul-style-v1", t)
        self.assertIn("tag_notes", t)
        self.assertNotIn("having coffee with a close friend", t)


if __name__ == "__main__":
    unittest.main()
