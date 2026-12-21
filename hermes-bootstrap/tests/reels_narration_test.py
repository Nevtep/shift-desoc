"""Tests for narration in the reels engine: scene durations follow the real audio, subtitles are synced,
the music ducks under the voice, and a failed narration never ends in a silent substitute.

    python3 -m unittest hermes-bootstrap/tests/reels_narration_test.py
"""
import importlib.util
import json
import struct
import subprocess
import tempfile
import unittest
import wave
from pathlib import Path

REELS = Path(__file__).resolve().parent.parent / "reels"
spec = importlib.util.spec_from_file_location("narration", REELS / "scripts" / "narration.py")
nar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nar)


def make_wav(path, seconds, rate=24000, amp=3000):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(struct.pack("<h", amp) * int(rate * seconds))


SPEC = {
    "slug": "t",
    "intro": {"headline": "Imagina un barrio", "sub": "que se organiza", "durationSec": 4.2},
    "steps": [{"title": "Vecinos", "body": "Producen parte de lo que consumen."},
              {"title": "Decisiones", "body": "Deciden juntos en qué invertir."}],
    "outro": {"headline": "Empieza al lado", "durationSec": 2.8},
    "narration": {"intro": "Imagina que un día despiertas y tu barrio ha cambiado.",
                  "steps": ["Tus vecinos producen parte de los alimentos que consumen.",
                            "Deciden juntos en qué invertir los recursos de la comunidad."],
                  "outro": "¿Y si el futuro empieza con las personas que tenemos al lado?"},
}


class ScriptTest(unittest.TestCase):
    def test_script_follows_scene_order(self):
        parts = nar.script_parts(SPEC)
        self.assertEqual([p["scene"] for p in parts], ["intro", "step0", "step1", "outro"])

    def test_single_text_is_the_concatenation_in_order(self):
        text = nar.full_text(SPEC)
        self.assertLess(text.index("Imagina"), text.index("vecinos"))
        self.assertLess(text.index("vecinos"), text.index("Deciden"))
        self.assertLess(text.index("Deciden"), text.index("¿Y si"))

    def test_spec_without_narration_has_none(self):
        s = dict(SPEC); s.pop("narration")
        self.assertIsNone(nar.script_parts(s))


class TimingTest(unittest.TestCase):
    def test_scene_durations_follow_the_audio(self):
        timings = nar.scene_timings(SPEC, audio_s=20.0)
        total = sum(t["dur"] for t in timings)
        self.assertAlmostEqual(total, 20.0 + nar.LEAD_S + nar.TAIL_S, places=1)
        self.assertEqual([t["scene"] for t in timings], ["intro", "step0", "step1", "outro"])

    def test_longer_text_gets_a_longer_scene(self):
        t = {x["scene"]: x["dur"] for x in nar.scene_timings(SPEC, audio_s=20.0)}
        self.assertGreater(t["step1"], t["step0"] - 0.001)

    def test_no_scene_is_shorter_than_the_minimum_when_the_audio_allows_it(self):
        for t in nar.scene_timings(SPEC, audio_s=12.0):
            self.assertGreaterEqual(t["dur"], nar.MIN_SCENE_S)

    def test_a_too_short_narration_is_rejected_instead_of_squeezing_the_scenes(self):
        with self.assertRaises(nar.NarrationError):
            nar.scene_timings(SPEC, audio_s=3.0)

    def test_apply_timings_sets_the_spec_durations_and_keeps_the_logo(self):
        s = json.loads(json.dumps(SPEC))
        out = nar.apply_timings(s, nar.scene_timings(s, audio_s=20.0))
        self.assertEqual(out["intro"]["durationSec"], out["narration_timings"][0]["dur"])
        self.assertEqual(out["steps"][0]["durationSec"], out["narration_timings"][1]["dur"])
        self.assertEqual(out["outro"]["durationSec"], out["narration_timings"][3]["dur"])
        self.assertNotIn("logoSec", out)               # the logo screen keeps its own length

    def test_total_stays_within_the_validator_limit(self):
        with self.assertRaises(nar.NarrationError):
            nar.scene_timings(SPEC, audio_s=95.0)


class SubtitleTest(unittest.TestCase):
    def test_srt_has_one_cue_per_sentence_in_order_with_no_overlap(self):
        sentences = [{"text": "Primera frase.", "start": 0.0, "end": 2.0},
                     {"text": "Segunda frase.", "start": 2.0, "end": 5.5}]
        srt = nar.to_srt(sentences, offset_s=0.5)
        self.assertIn("1\n00:00:00,500 --> 00:00:02,500\nPrimera frase.", srt)
        self.assertIn("2\n00:00:02,500 --> 00:00:06,000\nSegunda frase.", srt)

    def test_subtitle_text_has_no_long_dashes(self):
        srt = nar.to_srt([{"text": "Uno — dos.", "start": 0, "end": 1}], 0)
        self.assertNotIn("—", srt)
        self.assertNotIn("–", srt)

    def test_long_sentence_is_split_into_readable_cues(self):
        long = "Tus vecinos producen parte de los alimentos que consumen, comparten herramientas y deciden juntos en qué invertir los recursos de la comunidad."
        cues = nar.split_cue({"text": long, "start": 0.0, "end": 8.0}, max_chars=42)
        self.assertGreater(len(cues), 2)
        self.assertTrue(all(len(c["text"]) <= 42 for c in cues))
        self.assertAlmostEqual(cues[0]["start"], 0.0)
        self.assertAlmostEqual(cues[-1]["end"], 8.0)
        for a, b in zip(cues, cues[1:]):
            self.assertAlmostEqual(a["end"], b["start"], places=3)


class MixTest(unittest.TestCase):
    def test_ducking_filter_lowers_music_under_voice_and_keeps_voice_first(self):
        graph = nar.mix_filter(music_lufs=-26.0, duration_s=20.0)
        self.assertIn("sidechaincompress", graph)
        self.assertIn("loudnorm", graph)
        self.assertIn("[voice]", graph)
        self.assertIn("amix", graph)

    def test_mix_produces_an_audio_stream_with_the_video_untouched(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            video, voice, music, out = d / "v.mp4", d / "voice.wav", d / "music.wav", d / "o.mp4"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=270x480:d=6:r=30",
                            "-pix_fmt", "yuv420p", "-an", str(video)], check=True)
            make_wav(voice, 4.0)
            make_wav(music, 8.0, amp=9000)
            nar.mix(video, voice, music, out, music_start=0.0, lead_s=0.5)
            probe = json.loads(subprocess.run(
                ["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", str(out)],
                capture_output=True, text=True).stdout)
            kinds = sorted(s["codec_type"] for s in probe["streams"])
            self.assertEqual(kinds, ["audio", "video"])


class QualityControlTest(unittest.TestCase):
    def test_clean_narration_passes(self):
        with tempfile.TemporaryDirectory() as d:
            w = Path(d) / "n.wav"; make_wav(w, 5.0)
            report = nar.check_audio(w, expected_s=5.0)
            self.assertTrue(report["ok"], report)

    def test_silent_audio_fails(self):
        with tempfile.TemporaryDirectory() as d:
            w = Path(d) / "n.wav"; make_wav(w, 5.0, amp=0)
            self.assertFalse(nar.check_audio(w, expected_s=5.0)["ok"])

    def test_audio_much_shorter_than_the_text_fails(self):
        with tempfile.TemporaryDirectory() as d:
            w = Path(d) / "n.wav"; make_wav(w, 1.0)
            self.assertFalse(nar.check_audio(w, expected_s=8.0)["ok"])


class FailureTest(unittest.TestCase):
    def test_failed_narration_marks_needs_human_and_no_substitute(self):
        with tempfile.TemporaryDirectory() as d:
            state = Path(d) / "state.json"
            def boom(*a, **k):
                raise nar.NarrationError("voice down")
            result = nar.narrate(SPEC, Path(d), synthesize=boom, state_path=state)
            self.assertEqual(result["status"], "needs_human")
            self.assertIn("voice down", result["error"])
            self.assertFalse((Path(d) / "narration.wav").exists())
            self.assertEqual(json.loads(state.read_text())["status"], "needs_human")

    def test_successful_narration_writes_wav_timings_and_srt(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            def fake(text, out, profile):
                make_wav(out, 12.0)
                return {"provider": "zonos3", "audio_s": 12.0}
            result = nar.narrate(SPEC, d, synthesize=fake, state_path=d / "state.json")
            self.assertEqual(result["status"], "ok")
            self.assertEqual(result["provider"], "zonos3")
            for f in ("narration.wav", "timings.json", "subtitles.srt"):
                self.assertTrue((d / f).exists(), f)

    def test_never_falls_back_to_a_different_provider(self):
        with tempfile.TemporaryDirectory() as d:
            def fake(text, out, profile):
                make_wav(out, 5.0)
                return {"provider": "piper", "audio_s": 5.0}
            result = nar.narrate(SPEC, Path(d), synthesize=fake, state_path=Path(d) / "s.json")
            self.assertEqual(result["status"], "needs_human")
            self.assertIn("provider", result["error"])


if __name__ == "__main__":
    unittest.main()
