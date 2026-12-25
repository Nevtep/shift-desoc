"""SHI-402: reel narration from a Gemini (Mycelia Soul) WAV.

The delivered file is used byte for byte. Provenance is recorded as it really is (Gemini, how it was produced, the model,
the voice label, the sha256 of the file) and never passed off as the Qwen3 narrative-D profile. Interpretive text (tags)
never reaches the subtitles or the quality check. Everything runs on synthetic audio.

    python3 -m unittest hermes-bootstrap/tests/reels_soul_test.py
"""
import hashlib
import importlib.util
import json
import struct
import contextlib
import tempfile
import unittest
import wave
from pathlib import Path
from unittest import mock

REELS = Path(__file__).resolve().parent.parent / "reels"


def load(name):
    s = importlib.util.spec_from_file_location(name, REELS / "scripts" / (name + ".py"))
    m = importlib.util.module_from_spec(s)
    s.loader.exec_module(m)
    return m


nar = load("narration")
qc = load("reel_qc")

SPEC = {
    "slug": "t",
    "intro": {"durationSec": 4.2}, "steps": [{}, {}], "outro": {"durationSec": 2.8},
    "narration": {"intro": "Tres personas abren un taller. ¿Cómo repartirías lo que ganan?",
                  "steps": ["Lucía dice: «Yo arriesgué mis ahorros».", "Los tres tienen razón."],
                  "outro": "¿Y por qué?"},
}


def make_wav(path, seconds, rate=24000, amp=3000):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(struct.pack("<h", amp) * int(rate * seconds))


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def words_for(text, start=0.4, step=0.4):
    return [(w, start + i * step, start + i * step + 0.3) for i, w in enumerate(text.split())]


PROV = dict(origin="ai_studio_manual", model="gemini-3.8-flash-tts", voice_label="Mycelia Soul")


class NarrateFromWavTest(unittest.TestCase):
    def setUp(self):
        self.d = Path(tempfile.mkdtemp(prefix="soul-"))
        self.addCleanup(__import__("shutil").rmtree, self.d, True)
        self.src = self.d / "delivered.wav"
        make_wav(self.src, 12.0)
        self.out = self.d / "out"
        self.words = words_for(nar.full_text(SPEC))

    def run_it(self, **over):
        prov = nar.gemini_provenance(**dict(PROV, **over))
        return nar.narrate_wav(SPEC, self.out, self.src, prov, state_path=self.out / "state.json",
                               recognise_words=lambda p: self.words)

    def test_the_delivered_file_is_used_byte_for_byte(self):
        r = self.run_it()
        self.assertEqual(r["status"], "ok", r)
        self.assertEqual(sha(self.out / "narration.wav"), sha(self.src))
        self.assertEqual(r["source_sha256"], sha(self.src))

    def test_provenance_is_gemini_and_never_narrative_d(self):
        r = self.run_it()
        self.assertEqual((r["provider"], r["profile"]), ("gemini", "mycelia-soul"))
        self.assertEqual((r["origin"], r["model"], r["voice_label"]), ("ai_studio_manual", "gemini-3.8-flash-tts", "Mycelia Soul"))
        saved = json.loads((self.out / "narration.json").read_text())
        self.assertEqual(saved["provider"], "gemini")
        self.assertNotEqual(saved["profile"], "narrative-D")

    def test_timings_and_subtitles_follow_the_real_audio(self):
        r = self.run_it()
        self.assertEqual(r["timing"], "recogniser")
        self.assertAlmostEqual(r["audio_s"], 12.0, places=1)
        t = json.loads((self.out / "timings.json").read_text())
        self.assertEqual(len(t["scenes"]), 4)
        self.assertTrue((self.out / "subtitles.srt").read_text().strip())

    def test_nothing_is_written_when_the_provenance_is_incomplete(self):
        for bad in (dict(origin="somewhere"), dict(model="qwen3-tts"), dict(model=""), dict(voice_label="")):
            with self.assertRaises(nar.NarrationError, msg=str(bad)):
                nar.gemini_provenance(**dict(PROV, **bad))

    def test_a_missing_or_silent_file_is_needs_human_and_leaves_no_wav(self):
        self.src.unlink()
        r = self.run_it()
        self.assertEqual(r["status"], "needs_human")
        self.assertFalse((self.out / "narration.wav").exists())
        make_wav(self.src, 3.0, amp=0)
        r = self.run_it()
        self.assertEqual(r["status"], "needs_human")
        self.assertFalse((self.out / "narration.wav").exists())

    def test_a_recognised_text_that_does_not_match_the_script_is_needs_human(self):
        self.words = words_for("otra cosa que no tiene nada que ver con el guion")
        r = self.run_it()
        self.assertEqual(r["status"], "needs_human")

    def test_the_source_file_is_never_modified(self):
        before = sha(self.src)
        self.run_it()
        self.assertEqual(sha(self.src), before)

    def test_qwen_flow_still_requires_qwen3(self):
        def fake(text, out, profile):
            make_wav(out, 5.0)
            return {"provider": "gemini", "audio_s": 5.0}
        r = nar.narrate({"slug": "x", "narration": {"intro": "Hola.", "steps": ["Uno."], "outro": "Fin."}}, self.d / "q",
                        synthesize=fake, state_path=self.d / "q.json", recognise_words=lambda p: [])
        self.assertEqual(r["status"], "needs_human")
        self.assertIn("provider", r["error"])


class CleanTextTest(unittest.TestCase):
    def test_interpretation_tags_never_reach_the_text_of_the_reel(self):
        self.assertEqual(nar.clean_text("Hola <gasp> mundo [laughs] ahora"), "Hola mundo ahora")
        self.assertEqual(nar.clean_text("Sin etiquetas."), "Sin etiquetas.")

    def test_full_text_is_clean(self):
        spec = {"narration": {"intro": "Hola <gasp> mundo.", "steps": ["Uno [laughs]."], "outro": "Fin."}}
        self.assertEqual(nar.full_text(spec), "Hola mundo. Uno. Fin.")


class DurationTest(unittest.TestCase):
    """The video is the narration, its lead and tail, and the closing with the logo (src/timeline.ts)."""

    def test_a_reel_with_its_logo_closing_passes(self):
        # Real renders: (video, narration, seconds of logo).
        for video, audio, logo in ((56.4, 52.25, 2.8), (51.567, 47.52, 2.8), (45.6, 41.533, 2.8), (56.6, 52.25, 3.0), (56.1, 52.25, 2.5)):
            with self.subTest(video=video, logo=logo):
                self.assertTrue(qc.check_duration(video, audio, logo)["ok"])

    def test_the_default_logo_is_the_one_of_the_render(self):
        self.assertTrue(qc.check_duration(56.4, 52.25)["ok"])

    def test_a_reel_is_between_40_and_60_seconds(self):
        for total in (30.0, 61.0):
            r = qc.check_duration(total, total - 4.1)
            self.assertEqual(len(r["problems"]), 1, r)
            self.assertIn("outside", r["problems"][0])

    def test_the_video_must_follow_the_audio(self):
        for video, audio in ((58.0, 45.0), (48.0, 52.25), (53.55, 52.25), (58.0, 52.25)):      # 53.55: the logo closing is missing
            with self.subTest(video=video):
                self.assertFalse(qc.check_duration(video, audio)["ok"])

    def test_the_quality_gate_uses_the_logo_seconds_of_the_spec(self):
        d = Path(tempfile.mkdtemp(prefix="soul-")); self.addCleanup(__import__("shutil").rmtree, d, True)
        (d / "narration.json").write_text(json.dumps({"provider": "gemini"}))
        (d / "timings.json").write_text(json.dumps({"audio_s": 52.25, "sentences": []}))
        (d / "subtitles.srt").write_text(""); (d / "narration.wav").write_bytes(b"x")
        good = {"ok": True, "problems": []}
        names = ("check_provenance_for", "check_identity_gemini", "check_language", "check_transcript", "check_subtitles", "check_mix", "check_logo")
        with contextlib.ExitStack() as stack:
            for n in names:
                stack.enter_context(mock.patch.object(qc, n, return_value=good))
            seconds = stack.enter_context(mock.patch.object(qc, "video_seconds"))
            for logo, video, ok in ((None, 56.35, True), (3.0, 56.55, True), (3.0, 55.9, False), (2.5, 55.7, True), (None, 55.7, False)):
                with self.subTest(logo=logo, video=video):
                    seconds.return_value = video
                    spec = {"narration": {"intro": "Hola.", "steps": ["Uno."], "outro": "Fin."}, **({"logoSec": logo} if logo else {})}
                    self.assertIs(qc.run(d, spec, recognise_words=lambda p: [])["checks"]["duration"]["ok"], ok)


class GeminiQcTest(unittest.TestCase):
    GOOD = {"status": "ok", "provider": "gemini", "profile": "mycelia-soul", "origin": "ai_studio_manual",
            "model": "gemini-3.8-flash-tts", "voice_label": "Mycelia Soul", "source_sha256": "a" * 64}

    def test_expected_pair_comes_from_the_state_only_for_known_providers(self):
        self.assertEqual(nar.PROVIDERS, {"qwen3": "narrative-D", "gemini": "mycelia-soul"})
        self.assertEqual((nar.EXPECTED_PROVIDER, nar.PROFILE), ("qwen3", "narrative-D"))

    def test_gemini_provenance_is_accepted_when_complete(self):
        r = qc.check_provenance_for(dict(self.GOOD), wav_sha256="a" * 64)
        self.assertTrue(r["ok"], r)

    def test_gemini_provenance_is_refused_when_anything_is_off(self):
        cases = [dict(profile="narrative-D"), dict(origin="unknown"), dict(model="qwen3"), dict(source_sha256="b" * 64),
                 dict(voice_label=""), dict(provider="piper"), dict(status="needs_human")]
        for over in cases:
            r = qc.check_provenance_for(dict(self.GOOD, **over), wav_sha256="a" * 64)
            self.assertFalse(r["ok"], over)

    def test_a_qwen3_state_keeps_the_original_rules(self):
        good = {"status": "ok", "provider": "qwen3", "profile": "narrative-D"}
        self.assertTrue(qc.check_provenance_for(good, wav_sha256="x")["ok"])
        self.assertFalse(qc.check_provenance_for(dict(good, profile="mycelia-soul"), wav_sha256="x")["ok"])

    def test_identity_of_the_delivered_file_against_its_own_reference_is_reported_as_the_same_file(self):
        d = Path(tempfile.mkdtemp(prefix="soul-")); self.addCleanup(__import__("shutil").rmtree, d, True)
        a, b = d / "a.wav", d / "b.wav"
        make_wav(a, 1.0); b.write_bytes(a.read_bytes())
        r = qc.check_identity_gemini(lambda ref, wav: 0.0, a, b)
        self.assertTrue(r["ok"]); self.assertEqual(r["method"], "same_file")

    def test_identity_of_a_different_file_uses_the_measure_and_the_floor(self):
        d = Path(tempfile.mkdtemp(prefix="soul-")); self.addCleanup(__import__("shutil").rmtree, d, True)
        a, b = d / "a.wav", d / "b.wav"
        make_wav(a, 1.0); make_wav(b, 1.0, amp=900)
        self.assertTrue(qc.check_identity_gemini(lambda ref, wav: 0.9, a, b)["ok"])
        self.assertFalse(qc.check_identity_gemini(lambda ref, wav: 0.5, a, b)["ok"])


class RunWithGeminiNarrationTest(unittest.TestCase):
    """reel_qc.run on a Gemini narration: provenance by provider, identity against the delivered take, duration."""

    def setUp(self):
        self.d = Path(tempfile.mkdtemp(prefix="soul-")); self.addCleanup(__import__("shutil").rmtree, self.d, True)
        self.src = self.d / "delivered.wav"; make_wav(self.src, 12.0)
        self.out = self.d / "out"
        prov = nar.gemini_provenance(**PROV)
        self.words = words_for(nar.full_text(SPEC))
        r = nar.narrate_wav(SPEC, self.out, self.src, prov, state_path=self.out / "s.json", recognise_words=lambda p: self.words)
        assert r["status"] == "ok", r

    def calls(self):
        seen = {}
        orig = {k: getattr(qc, k) for k in ("check_mix", "check_logo", "narrator_config")}
        qc.check_mix = lambda v: seen.setdefault("mix", {"ok": True, "problems": []})
        qc.check_logo = lambda v, logo_dir=None: {"ok": True, "problems": []}
        qc.narrator_config = lambda: (_ for _ in ()).throw(AssertionError("the Qwen3 narrator config must not be read for Gemini"))
        self.addCleanup(lambda: [setattr(qc, k, v) for k, v in orig.items()])
        return seen

    def video(self, seconds):
        (self.out / "reel.mp4").write_bytes(b"x")
        qc.video_seconds = lambda p: seconds

    def test_a_gemini_reel_passes_with_its_own_provenance_and_the_delivered_reference(self):
        self.calls(); self.video(13.3)
        report = qc.run(self.out, SPEC, reference=self.src, measure=lambda a, b: 0.0, recognise_words=lambda p: self.words)
        self.assertTrue(report["checks"]["provenance"]["ok"], report["checks"]["provenance"])
        self.assertEqual(report["checks"]["provenance"]["provider"], "gemini")
        self.assertEqual(report["checks"]["identity"]["method"], "same_file")
        self.assertIn("duration", report["checks"])

    def test_a_swapped_audio_file_fails_the_provenance(self):
        self.calls(); self.video(13.3)
        make_wav(self.out / "narration.wav", 12.0, amp=1200)
        report = qc.run(self.out, SPEC, reference=self.src, measure=lambda a, b: 0.9, recognise_words=lambda p: self.words)
        self.assertFalse(report["checks"]["provenance"]["ok"])
        self.assertFalse(report["ok"])

    def test_a_video_outside_40_to_60_seconds_fails(self):
        self.calls(); self.video(13.3)
        report = qc.run(self.out, SPEC, reference=self.src, measure=lambda a, b: 0.9, recognise_words=lambda p: self.words)
        self.assertFalse(report["checks"]["duration"]["ok"])


class NarrateWithGeminiApiTest(unittest.TestCase):
    """The reels channel with MYCELIA_REELS_TTS_PROVIDER=gemini: the voice gets the tagged script, the reel gets the clean one."""

    def setUp(self):
        self.d = Path(tempfile.mkdtemp(prefix="soul-")); self.addCleanup(__import__("shutil").rmtree, self.d, True)
        self.spec = json.loads(json.dumps(SPEC))
        self.spec["narration"]["intro"] = "Tres personas abren un taller. <short pause> ¿Cómo repartirías lo que ganan?"
        self.spec["voice_style"] = "Curious and complicit; the last question sincere."
        self.spec["tag_notes"] = [{"tag": "<short pause>", "why": "the question lands after the situation is set"}]
        self.words = words_for(nar.full_text(self.spec))

    def run_it(self, synth):
        return nar.narrate_gemini(self.spec, self.d / "out", synth, state_path=self.d / "s.json", recognise_words=lambda p: self.words)

    def fake(self, seen):
        def synth(text, out, style):
            seen.update(text=text, style=style)
            make_wav(out, 12.0)
            return {"provider": "gemini", "origin": "api", "model": "gemini-3.8-flash-tts", "voice_label": "Mycelia Soul", "audio_s": 12.0}
        return synth

    def test_the_voice_gets_tags_and_style_and_the_reel_does_not(self):
        seen = {}
        r = self.run_it(self.fake(seen))
        self.assertEqual(r["status"], "ok", r)
        self.assertIn("<short pause>", seen["text"])
        self.assertTrue(seen["style"].startswith("Tell the story in natural, neutral Latin American Spanish"))
        self.assertTrue(seen["style"].endswith("Curious and complicit; the last question sincere."))
        self.assertNotIn("<", (self.d / "out" / "subtitles.srt").read_text())
        self.assertEqual((r["provider"], r["origin"]), ("gemini", "api"))

    def test_a_synthesis_error_is_needs_human_and_never_another_voice(self):
        def broken(text, out, style):
            raise RuntimeError("quota")
        r = self.run_it(broken)
        self.assertEqual(r["status"], "needs_human")
        self.assertFalse((self.d / "out" / "narration.wav").exists())

    def test_a_synthesiser_that_claims_another_provider_is_refused(self):
        def other(text, out, style):
            make_wav(out, 12.0)
            return {"provider": "qwen3", "origin": "api", "model": "gemini-3.8-flash-tts", "voice_label": "x"}
        self.assertEqual(self.run_it(other)["status"], "needs_human")


if __name__ == "__main__":
    unittest.main()
