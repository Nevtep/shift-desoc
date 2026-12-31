"""Tests for narration in the reels engine: scene durations follow the real audio, subtitles are synced,
the music ducks under the voice, and a failed narration never ends in a silent substitute.

    python3 -m unittest hermes-bootstrap/tests/reels_narration_test.py
"""
import importlib.util
import json
import re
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


class AlignmentTest(unittest.TestCase):
    """Real timing: words heard by the recogniser are matched to the words of the script."""
    SCRIPT = "Imagina que un día despiertas. Tus vecinos producen alimentos. Deciden juntos."
    HEARD = [("imagina", 0.40, 0.90), ("que", 0.90, 1.00), ("un", 1.00, 1.10), ("día", 1.10, 1.50),
             ("despiertas", 1.50, 2.30), ("tus", 3.00, 3.20), ("vecinos", 3.20, 3.80), ("producen", 3.80, 4.40),
             ("alimentos", 4.40, 5.20), ("deciden", 6.00, 6.50), ("juntos", 6.50, 7.10)]

    def test_each_sentence_gets_the_time_of_its_first_and_last_word(self):
        out = nar.align_sentences(self.SCRIPT, self.HEARD, audio_s=7.5)
        self.assertEqual(len(out), 3)
        self.assertAlmostEqual(out[0]["start"], 0.40); self.assertAlmostEqual(out[0]["end"], 2.30)
        self.assertAlmostEqual(out[1]["start"], 3.00); self.assertAlmostEqual(out[2]["end"], 7.10)

    def test_misheard_words_do_not_break_the_alignment(self):
        heard = [h for h in self.HEARD if h[0] != "vecinos"]
        heard[4] = ("despierta", 1.50, 2.30)
        out = nar.align_sentences(self.SCRIPT, heard, audio_s=7.5)
        self.assertAlmostEqual(out[1]["start"], 3.00); self.assertAlmostEqual(out[2]["start"], 6.00)

    def test_sentences_are_ordered_and_never_overlap(self):
        out = nar.align_sentences(self.SCRIPT, self.HEARD, audio_s=7.5)
        for a, b in zip(out, out[1:]):
            self.assertLessEqual(a["end"], b["start"] + 1e-6)

    def test_nothing_recognised_is_an_error_not_a_guess(self):
        with self.assertRaises(nar.NarrationError):
            nar.align_sentences(self.SCRIPT, [], audio_s=7.5)

    def test_scene_boundaries_follow_the_real_pauses(self):
        sentences = nar.align_sentences(self.SCRIPT, self.HEARD, audio_s=7.5)
        spec = {"narration": {"intro": "Imagina que un día despiertas.", "steps": ["Tus vecinos producen alimentos."],
                              "outro": "Deciden juntos."}, "steps": [1]}
        t = nar.scene_timings_from_sentences(spec, sentences, audio_s=7.5)
        self.assertEqual([x["scene"] for x in t], ["intro", "step0", "outro"])
        self.assertAlmostEqual(sum(x["dur"] for x in t), 7.5 + nar.LEAD_S + nar.TAIL_S, places=2)
        self.assertGreater(t[0]["dur"], 2.3)          # the intro scene lasts at least until its last word


class CueQualityTest(unittest.TestCase):
    def cues(self, text, end=8.0):
        return nar.split_cue({"text": text, "start": 0.0, "end": end}, max_chars=42)

    def test_no_cue_is_a_single_orphan_word_unless_the_sentence_is(self):
        for c in self.cues("Ganaron los árboles, y alcanzó para dos bancos en la plaza."):
            self.assertGreaterEqual(len(c["text"].split()), 3, c)

    def test_a_cue_does_not_end_on_a_weak_word(self):
        weak = {"la", "el", "los", "las", "y", "de", "en", "un", "una", "que", "a", "con", "por", "para", "o"}
        for c in self.cues("Tus vecinos producen parte de los alimentos que consumen, comparten herramientas y deciden juntos en qué invertir los recursos de la comunidad."):
            self.assertNotIn(c["text"].split()[-1].lower().strip(",."), weak, c)

    def test_cues_prefer_to_break_at_punctuation(self):
        cues = self.cues("Marta pidió bancos, Julián árboles, y la otra cuadra un lugar para los chicos.")
        self.assertTrue(any(c["text"].endswith(",") for c in cues[:-1]), cues)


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


    def _durations(self, voice_s, video_s, music_s=40.0):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            video, voice, music, out = d / "v.mp4", d / "voice.wav", d / "music.wav", d / "o.mp4"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"color=c=black:s=270x480:d={video_s}:r=30",
                            "-pix_fmt", "yuv420p", "-an", str(video)], check=True)
            make_wav(voice, voice_s); make_wav(music, music_s, amp=9000)
            nar.mix(video, voice, music, out, music_start=0.0, lead_s=0.5)
            probe = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration",
                                               "-of", "json", str(out)], capture_output=True, text=True).stdout)
            return {x["codec_type"]: float(x["duration"]) for x in probe["streams"]}

    def _level(self, path, start, length=0.4):
        r = subprocess.run(["ffmpeg", "-v", "info", "-ss", str(start), "-t", str(length), "-i", str(path), "-af", "volumedetect",
                            "-f", "null", "-"], capture_output=True, text=True)
        m = re.search(r"mean_volume: (-?[\d.]+) dB", r.stderr)
        return float(m.group(1)) if m else -91.0

    def test_music_fades_out_smoothly_to_the_end_with_a_long_voice(self):
        """A reel-sized case (voice 36 s of speech-like bursts, video 41 s): the music must still be there until
        the final fade, never cut dead before the end of the closing logo."""
        import random
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            video, voice, music, out = d / "v.mp4", d / "voice.wav", d / "music.wav", d / "o.mp4"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=270x480:d=41.2:r=30",
                            "-pix_fmt", "yuv420p", "-an", str(video)], check=True)
            rnd = random.Random(7)
            with wave.open(str(voice), "wb") as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000)
                for _ in range(36):
                    amp = rnd.choice([2500, 6000, 9000])
                    w.writeframes(b"".join(struct.pack("<h", int(amp * ((i % 40) - 20) / 20)) for i in range(24000)))
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=f=220:d=60:r=48000", "-ac", "1",
                            "-af", "volume=0.3", str(music)], check=True)
            nar.mix(video, voice, music, out, music_start=0.0, lead_s=0.5)
            dur = float(json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(out)],
                                                  capture_output=True, text=True).stdout)["format"]["duration"])
            body = self._level(out, dur - 4.0)
            mid_fade = self._level(out, dur - 1.6)
            tail = self._level(out, dur - 0.5)
            self.assertGreater(mid_fade, -60.0, f"the music is already gone 1.6 s before the end (body {body}, mid {mid_fade}, tail {tail})")
            self.assertGreater(mid_fade, tail - 0.5, "the fade-out must go down, not up")
            self.assertLess(mid_fade, body, "the music must be fading by then")

    def test_the_final_screen_is_never_cut_when_the_voice_is_shorter_than_the_video(self):
        got = self._durations(voice_s=6.0, video_s=10.0)
        self.assertAlmostEqual(got["video"], 10.0, delta=0.15)
        self.assertAlmostEqual(got["audio"], 10.0, delta=0.15)

    def test_music_keeps_playing_to_the_end_after_the_voice_stops(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            video, voice, music, out = d / "v.mp4", d / "voice.wav", d / "music.wav", d / "o.mp4"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=270x480:d=10:r=30",
                            "-pix_fmt", "yuv420p", "-an", str(video)], check=True)
            make_wav(voice, 4.0); make_wav(music, 30.0, amp=9000)
            nar.mix(video, voice, music, out, music_start=0.0, lead_s=0.5)
            tail = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-ss", "7", "-t", "2", "-i", str(out), "-af",
                                   "volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
            mean = float(re.search(r"mean_volume: (-?[\d.]+) dB", tail).group(1))
            self.assertGreater(mean, -45.0)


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
                return {"provider": "qwen3", "audio_s": 12.0}
            words = [(w, 0.5 + i * 0.25, 0.5 + i * 0.25 + 0.22) for i, w in enumerate(nar.full_text(SPEC).split())]
            result = nar.narrate(SPEC, d, synthesize=fake, state_path=d / "state.json", recognise_words=lambda p: words)
            self.assertEqual(result["status"], "ok")
            self.assertEqual(result["timing"], "recogniser")
            self.assertEqual(result["provider"], "qwen3")
            for f in ("narration.wav", "timings.json", "subtitles.srt"):
                self.assertTrue((d / f).exists(), f)

    def test_never_falls_back_to_a_different_provider(self):
        with tempfile.TemporaryDirectory() as d:
            def fake(text, out, profile):
                make_wav(out, 5.0)
                return {"provider": "piper", "audio_s": 5.0}
            result = nar.narrate(SPEC, Path(d), synthesize=fake, state_path=Path(d) / "s.json", recognise_words=lambda p: [])
            self.assertEqual(result["status"], "needs_human")
            self.assertIn("provider", result["error"])

    def test_a_voice_error_of_any_kind_is_needs_human_not_a_crash(self):
        class VoiceError(RuntimeError):
            pass
        def boom(*a, **k):
            raise VoiceError("ZONOS3 is not reachable")
        with tempfile.TemporaryDirectory() as d:
            result = nar.narrate(SPEC, Path(d), synthesize=boom, state_path=Path(d) / "s.json", recognise_words=lambda p: [])
            self.assertEqual(result["status"], "needs_human")
            self.assertIn("not reachable", result["error"])
            self.assertEqual(json.loads((Path(d) / "s.json").read_text())["status"], "needs_human")

    def test_no_recognised_words_means_needs_human_not_a_guess(self):
        with tempfile.TemporaryDirectory() as d:
            def fake(text, out, profile):
                make_wav(out, 12.0)
                return {"provider": "qwen3", "audio_s": 12.0}
            result = nar.narrate(SPEC, Path(d), synthesize=fake, state_path=Path(d) / "s.json", recognise_words=lambda p: [])
            self.assertEqual(result["status"], "needs_human")
            self.assertIn("recognised", result["error"])


if __name__ == "__main__":
    unittest.main()


class NarrationRecordsProfileTest(unittest.TestCase):
    def test_the_narration_state_records_the_approved_profile(self):
        src = (Path(__file__).resolve().parent.parent / "reels" / "scripts" / "narration.py").read_text()
        self.assertIn('provider=result["provider"], profile=PROFILE', src)
