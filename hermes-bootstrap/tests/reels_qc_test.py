"""Tests for the reel quality gate (reel_qc.py): text integrity, control transcription, vocal identity, subtitle sync,
mix, no dead air at the end, official logo. Technical metrics never replace the owner's listening.

    python3 -m unittest hermes-bootstrap/tests/reels_qc_test.py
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
spec = importlib.util.spec_from_file_location("reel_qc", REELS / "scripts" / "reel_qc.py")
qc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(qc)

TEXT = "¿Alguna vez te quedaste mirando la puerta del vecino? Yo tampoco sabía. Hasta que una tarde, alguien tocó."


class TextIntegrityTest(unittest.TestCase):
    def test_the_heard_words_match_the_script(self):
        heard = [(w, 0.0, 0.0) for w in "alguna vez te quedaste mirando la puerta del vecino yo tampoco sabía hasta que una tarde alguien tocó".split()]
        r = qc.check_transcript(TEXT, heard)
        self.assertTrue(r["ok"], r)
        self.assertEqual(r["wer"], 0.0)

    def test_a_missing_sentence_fails(self):
        heard = [(w, 0.0, 0.0) for w in "alguna vez te quedaste mirando la puerta del vecino yo tampoco sabía".split()]
        r = qc.check_transcript(TEXT, heard)
        self.assertFalse(r["ok"])
        self.assertTrue(any("hasta" in m or "tocó" in m for m in r["missing"]), r)

    def test_accents_and_case_do_not_count_as_errors(self):
        heard = [(w, 0, 0) for w in "ALGUNA VEZ TE QUEDASTE MIRANDO LA PUERTA DEL VECINO YO TAMPOCO SABIA HASTA QUE UNA TARDE ALGUIEN TOCO".split()]
        self.assertTrue(qc.check_transcript(TEXT, heard)["ok"])

    def test_nothing_heard_fails(self):
        self.assertFalse(qc.check_transcript(TEXT, [])["ok"])

    def test_the_script_itself_must_be_international_spanish(self):
        self.assertTrue(qc.check_language("Cuando pasas por la calle, necesitamos ayuda.")["ok"])
        bad = qc.check_language("Cuando pasás por la cuadra, se necesita una mano.")
        self.assertFalse(bad["ok"])
        self.assertTrue(bad["found"])


class SubtitleSyncTest(unittest.TestCase):
    SENT = [{"text": "Uno.", "start": 0.0, "end": 2.0}, {"text": "Dos.", "start": 2.5, "end": 4.0}]

    def srt(self, cues):
        return "\n".join(f"{i}\n{qc._ts(a)} --> {qc._ts(b)}\n{t}\n" for i, (a, b, t) in enumerate(cues, 1))

    def test_cues_that_follow_the_sentences_pass(self):
        r = qc.check_subtitles(self.srt([(0.5, 2.4, "Uno."), (3.0, 4.5, "Dos.")]), self.SENT, lead_s=0.5, audio_s=4.0)
        self.assertTrue(r["ok"], r)

    def test_a_cue_far_from_its_sentence_fails(self):
        r = qc.check_subtitles(self.srt([(0.5, 2.4, "Uno."), (9.0, 10.5, "Dos.")]), self.SENT, lead_s=0.5, audio_s=4.0)
        self.assertFalse(r["ok"])

    def test_overlapping_cues_fail(self):
        r = qc.check_subtitles(self.srt([(0.5, 3.4, "Uno."), (3.0, 4.5, "Dos.")]), self.SENT, lead_s=0.5, audio_s=4.0)
        self.assertFalse(r["ok"])

    def test_long_lines_fail(self):
        r = qc.check_subtitles(self.srt([(0.5, 2.4, "x" * 60), (3.0, 4.5, "Dos.")]), self.SENT, lead_s=0.5, audio_s=4.0)
        self.assertFalse(r["ok"])


def tone(path, seconds, rate=48000, amp=6000):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(amp * ((i % 40) - 20) / 20)) for i in range(int(rate * seconds))))


class SubtitleMatchingTest(unittest.TestCase):
    """The cue is matched to its sentence by text, order and time together (a short cue used to tie on words with an earlier
    sentence and the first one won). The tolerances are untouched: a real desync is still reported."""
    LEAD = 0.5

    def srt(self, cues):
        return "\n".join(f"{i}\n{qc._ts(a)} --> {qc._ts(b)}\n{t}\n" for i, (a, b, t) in enumerate(cues, 1))

    def sents(self, rows):
        return [{"text": t, "start": a, "end": b} for a, b, t in rows]

    def run_qc(self, rows, cues, audio_s=None):
        sent = self.sents(rows)
        return qc.check_subtitles(self.srt(cues), sent, lead_s=self.LEAD, audio_s=audio_s or sent[-1]["end"])

    TALLER = [(27.72, 28.62, "Los tres tienen razón..."), (28.62, 31.8, "y por eso, lo que parecía fácil, empieza a doler."),
              (44.98, 46.5, "Y tú, ¿qué regla elegirías..."), (46.5, 47.36, "y por qué?")]
    TALLER_CUES = [(28.22, 29.12, "Los tres tienen razón..."), (29.12, 31.183, "y por eso, lo que parecía fácil,"),
                   (31.183, 32.3, "empieza a doler."), (45.48, 47.0, "Y tú, ¿qué regla elegirías..."), (47.0, 47.86, "y por qué?")]

    def test_the_taller_de_tres_case_short_last_sentence_tying_with_an_earlier_one(self):
        r = self.run_qc(self.TALLER, self.TALLER_CUES)
        self.assertTrue(r["ok"], r)

    def test_the_old_per_cue_pick_would_have_chosen_the_earlier_sentence(self):
        cue_words = set(qc._words("y por qué?"))
        shared = [len(cue_words & set(qc._words(s["text"]))) for s in self.sents(self.TALLER)]
        self.assertEqual(shared[1], shared[3], "the two sentences really tie on shared words")

    def test_the_same_short_phrase_said_twice_is_matched_in_order(self):
        rows = [(0.0, 1.0, "Sí, claro."), (1.4, 3.0, "Otra cosa distinta aquí."), (3.4, 4.4, "Sí, claro.")]
        cues = [(0.5, 1.5, "Sí, claro."), (1.9, 3.5, "Otra cosa distinta aquí."), (3.9, 4.9, "Sí, claro.")]
        self.assertTrue(self.run_qc(rows, cues)["ok"])

    def test_a_repeated_phrase_still_reports_a_desynced_second_copy(self):
        rows = [(0.0, 1.0, "Sí, claro."), (1.4, 3.0, "Otra cosa distinta aquí."), (3.4, 4.4, "Sí, claro.")]
        cues = [(0.5, 1.5, "Sí, claro."), (1.9, 3.5, "Otra cosa distinta aquí."), (6.9, 7.9, "Sí, claro.")]
        r = self.run_qc(rows, cues, audio_s=9.0)
        self.assertFalse(r["ok"])
        self.assertTrue(any("cue 3 is out of sync" in p for p in r["problems"]), r["problems"])

    def test_an_ambiguous_cue_goes_with_the_sentence_that_keeps_the_order(self):
        rows = [(0.0, 1.5, "Y por eso, lo que importa."), (1.9, 3.0, "Pero y por qué."), (3.4, 4.4, "Fin de todo.")]
        cues = [(0.5, 2.0, "Y por eso, lo que importa."), (2.4, 3.5, "y por qué."), (3.9, 4.9, "Fin de todo.")]
        self.assertTrue(self.run_qc(rows, cues)["ok"])

    def test_a_late_cue_is_not_hidden_by_matching_it_to_a_closer_sentence(self):
        """'y por qué?' shown at 29 s sits inside the window of the earlier sentence 'y por eso...': it must still fail."""
        cues = self.TALLER_CUES[:-1] + [(29.2, 30.0, "y por qué?")]
        r = self.run_qc(self.TALLER, cues)
        self.assertFalse(r["ok"], r)

    def test_a_cue_moved_before_the_previous_one_is_reported(self):
        rows = [(0.0, 1.0, "Primera frase corta."), (1.4, 2.4, "Segunda frase corta.")]
        cues = [(0.5, 1.5, "Primera frase corta."), (0.6, 1.4, "Segunda frase corta.")]
        r = self.run_qc(rows, cues)
        self.assertFalse(r["ok"])

    def test_a_sentence_with_no_cue_and_a_cue_with_no_sentence_are_still_reported(self):
        rows = [(0.0, 1.0, "Primera frase."), (1.4, 2.4, "Segunda frase.")]
        r = self.run_qc(rows, [(0.5, 1.5, "Primera frase."), (1.9, 2.9, "texto ajeno totalmente")])
        self.assertFalse(r["ok"])
        self.assertTrue(any("does not belong" in p for p in r["problems"]))
        self.assertTrue(any("sentence 2 has no subtitle" in p for p in r["problems"]))

    def test_tolerances_are_unchanged(self):
        self.assertEqual((qc.START_TOLERANCE_S, qc.END_TOLERANCE_S), (0.5, 0.8))


class MixAndEndingTest(unittest.TestCase):
    def video(self, d, audio_filter, dur=12):
        v, a = Path(d) / "v.mp4", Path(d) / "a.wav"
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"anoisesrc=d={dur}:c=pink:a=0.3:r=48000",
                        "-af", audio_filter, str(a)], check=True)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"color=c=white:s=270x480:d={dur}:r=30", "-i", str(a),
                        "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(v)], check=True)
        return v

    def test_a_music_bed_that_fades_out_to_the_end_passes(self):
        with tempfile.TemporaryDirectory() as d:
            v = self.video(d, "afade=t=out:st=9:d=3")
            r = qc.check_mix(v)
            self.assertTrue(r["ok"], r)

    def test_a_music_bed_cut_dead_before_the_end_fails(self):
        with tempfile.TemporaryDirectory() as d:
            v = self.video(d, "atrim=duration=8.5,apad=whole_dur=12")
            r = qc.check_mix(v)
            self.assertFalse(r["ok"])
            self.assertTrue(any("silence" in p for p in r["problems"]), r)

    def test_a_clipped_mix_fails(self):
        with tempfile.TemporaryDirectory() as d:
            v = self.video(d, "volume=40")
            self.assertFalse(qc.check_mix(v)["ok"])

    def test_no_audio_fails(self):
        with tempfile.TemporaryDirectory() as d:
            v = Path(d) / "v.mp4"
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=white:s=270x480:d=3:r=30",
                            "-pix_fmt", "yuv420p", "-an", str(v)], check=True)
            self.assertFalse(qc.check_mix(v)["ok"])


class IdentityTest(unittest.TestCase):
    def test_similarity_above_the_floor_passes(self):
        r = qc.check_identity(lambda a, b: 0.93, "ref.wav", "n.wav")
        self.assertTrue(r["ok"]); self.assertEqual(r["similarity"], 0.93)

    def test_similarity_below_the_floor_fails(self):
        self.assertFalse(qc.check_identity(lambda a, b: 0.70, "ref.wav", "n.wav")["ok"])

    def test_an_unavailable_measure_is_reported_not_passed(self):
        def boom(a, b):
            raise RuntimeError("no speechbrain")
        r = qc.check_identity(boom, "ref.wav", "n.wav")
        self.assertFalse(r["ok"]); self.assertIn("unavailable", r["problems"][0])


class IdentityEnvironmentTest(unittest.TestCase):
    def test_the_measure_runs_in_its_own_environment_without_inherited_python_paths(self):
        import os
        seen = {}

        def fake_run(cmd, **kw):
            seen["env"] = kw.get("env")
            class R:
                stdout = "PAIR a.wav vs b.wav: 0.931"; stderr = ""
            return R()
        real = qc.subprocess.run
        qc.subprocess.run = fake_run
        os.environ["PYTHONPATH"] = "/opt/data/lazy-packages"
        try:
            self.assertEqual(qc.ecapa_similarity("a.wav", "b.wav"), 0.931)
        finally:
            qc.subprocess.run = real
            os.environ.pop("PYTHONPATH", None)
        self.assertIsNotNone(seen["env"])
        self.assertNotIn("PYTHONPATH", seen["env"])
        self.assertNotIn("PYTHONHOME", seen["env"])


class NarrationIdentityOfRecordTest(unittest.TestCase):
    def test_the_narration_must_come_from_narrative_d_and_no_other_voice(self):
        good = {"status": "ok", "provider": "qwen3", "profile": "narrative-D", "audio_s": 30.0}
        ok = qc.check_provenance(good, expected_provider="qwen3", expected_profile="narrative-D")
        self.assertTrue(ok["ok"], ok)
        for bad in ({"status": "needs_human"}, {"status": "ok", "provider": "piper", "profile": "narrative-D"},
                    {"status": "ok", "provider": "zonos3", "profile": "narrative-D"}, {},
                    {"status": "ok", "provider": "qwen3"},                                        # no profile recorded
                    {"status": "ok", "provider": "qwen3", "profile": None},
                    {"status": "ok", "provider": "qwen3", "profile": "narrative-E"},             # another profile
                    {"status": "ok", "provider": "qwen3", "profile": "reels_narrative"}):
            self.assertFalse(qc.check_provenance(bad, expected_provider="qwen3", expected_profile="narrative-D")["ok"], bad)

    def test_one_failed_check_fails_the_reel_and_it_asks_for_a_human(self):
        rep = qc.summarise({"logo": {"ok": True}, "mix": {"ok": False, "problems": ["x"]}})
        self.assertFalse(rep["ok"]); self.assertEqual(rep["status"], "needs_human"); self.assertIn("mix", rep["failed"])

    def test_all_green_still_says_a_human_must_listen(self):
        rep = qc.summarise({"logo": {"ok": True}, "mix": {"ok": True}})
        self.assertTrue(rep["ok"])
        self.assertTrue(rep["human_review_required"])
        self.assertIn("naturalness", rep["note"])


if __name__ == "__main__":
    unittest.main()
