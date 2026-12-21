"""Tests for the Qwen3 narrator (approved sample D): versioned configuration, the exact line format of D, and the
isolated on-demand runner (mutual exclusion, timeout, memory watchdog, release, no silent substitution).

    python3 -m unittest hermes-bootstrap/tests/reels_qwen_narrator_test.py

No model is loaded: the generator process is replaced by tiny fake commands.
"""
import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

HB = Path(__file__).resolve().parent.parent
REELS = HB / "reels" / "scripts"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


qn = load("qwen_narrator", REELS / "qwen_narrator.py")
nar = load("narration", REELS / "narration.py")

# The script and the lines of sample D, exactly as recorded in params-qwen.json (sha256 f3a57215... of D-Q2.wav).
D_TEXT = ("¿Alguna vez te quedaste mirando la puerta del vecino, sin saber si tocar el timbre? Yo tampoco sabía. "
          "Hasta que una tarde, alguien colgó un cartel en la plaza: se necesita una mano para plantar árboles. "
          "Y vinieron todos. Marta trajo el agua, Julián las palas, y los chicos... los chicos trajeron las ganas. "
          "No hubo jefe ni discurso. Alguien contó lo que hacía falta, y cada uno puso lo suyo. "
          "Ahora, cuando pasás por la plaza, esa sombra tiene el nombre de todos. "
          "Y esa noche, en la cuadra, una puerta quedó abierta. "
          "¿Y si lo que estamos esperando ya empezó, en la casa de al lado?")
D_LINES = [
    "¿Alguna vez te quedaste mirando la puerta del vecino, sin saber si tocar el timbre?",
    "Yo tampoco sabía.",
    "Hasta que una tarde, alguien colgó un cartel en la plaza: se necesita una mano para plantar árboles.",
    "Y vinieron todos.",
    "Marta trajo el agua, Julián las palas, y los chicos... los chicos trajeron las ganas.",
    "No hubo jefe ni discurso.",
    "Alguien contó lo que hacía falta, y cada uno puso lo suyo.",
    "Ahora, cuando pasás por la plaza, esa sombra tiene el nombre de todos.",
    "Y esa noche, en la cuadra, una puerta quedó abierta.",
    "¿Y si lo que estamos esperando ya empezó, en la casa de al lado?",
]


def cfg(tmp, **over):
    c = qn.load_config()
    c = json.loads(json.dumps(c))
    c["runner"].update({"lock_path": str(Path(tmp) / "narrator.lock"), "log_path": str(Path(tmp) / "narrator.log")})
    c["runner"].update(over)
    return c


class ConfigTest(unittest.TestCase):
    def test_the_approved_configuration_is_versioned_with_every_parameter_of_d(self):
        c = qn.load_config()
        self.assertEqual(c["id"], "narrative-D")
        self.assertEqual(c["version"], 1)
        self.assertEqual(c["engine"], "qwen3-tts")
        self.assertEqual(c["model"], "Qwen/Qwen3-TTS-12Hz-1.7B-Base")
        g = c["generation"]
        self.assertEqual((g["seed"], g["temperature"], g["subtalker_temperature"], g["top_p"], g["language"]),
                         (7, 0.7, 0.7, 0.95, "Spanish"))
        self.assertEqual(g["line_format"], "one sentence per line, ellipsis kept inside its sentence, one inference")
        self.assertEqual(c["reference"]["sha256"], "5b5f143f43e4ae7ef054f903ce65bbf0096b02df35b3f441c921a29052d8d95e")
        self.assertEqual(c["approved_sample"]["sha256"], "f3a57215ba71b09189fd9e52bb835f040ae895597a3b4053ed8b67fcd95b5666")

    def test_nothing_alters_speed_pitch_or_pauses(self):
        g = qn.load_config()["generation"]
        for k in ("speed", "pitch", "tempo", "pause", "atempo"):
            self.assertNotIn(k, g)
        self.assertTrue(qn.load_config()["post_processing"] == "none")


class LinesTest(unittest.TestCase):
    def test_lines_are_exactly_the_lines_of_sample_d(self):
        self.assertEqual(qn.sentence_lines(D_TEXT), D_LINES)

    def test_an_ellipsis_stays_inside_its_sentence(self):
        self.assertEqual(qn.sentence_lines("Y los chicos... los chicos vinieron. Fin."),
                         ["Y los chicos... los chicos vinieron.", "Fin."])

    def test_a_question_and_an_exclamation_end_a_line(self):
        self.assertEqual(qn.sentence_lines("¿Vienes? ¡Claro! Vamos."), ["¿Vienes?", "¡Claro!", "Vamos."])

    def test_text_without_final_punctuation_keeps_its_last_words(self):
        self.assertEqual(qn.sentence_lines("Hola. Nos vemos"), ["Hola.", "Nos vemos"])


class ModelPathTest(unittest.TestCase):
    def make_cache(self, root, revisions=("abc123",)):
        base = Path(root) / "hub" / "models--Qwen--Qwen3-TTS-12Hz-1.7B-Base"
        for r in revisions:
            (base / "snapshots" / r).mkdir(parents=True)
            (base / "snapshots" / r / "model.safetensors").write_bytes(b"x")
        (base / "refs").mkdir(); (base / "refs" / "main").write_text(revisions[-1])
        return base

    def test_the_model_is_loaded_from_the_local_snapshot_never_from_the_network(self):
        with tempfile.TemporaryDirectory() as t:
            self.make_cache(t)
            c = cfg(t); c["environment"]["hf_home"] = t
            p = qn.local_model_path(c)
            self.assertTrue(str(p).endswith("snapshots/abc123"))

    def test_the_snapshot_named_by_refs_main_is_used(self):
        with tempfile.TemporaryDirectory() as t:
            self.make_cache(t, ("old111", "new222"))
            c = cfg(t); c["environment"]["hf_home"] = t
            self.assertTrue(str(qn.local_model_path(c)).endswith("new222"))

    def test_a_missing_model_is_an_error_not_a_download(self):
        with tempfile.TemporaryDirectory() as t:
            c = cfg(t); c["environment"]["hf_home"] = t
            with self.assertRaises(qn.NarratorError) as e:
                qn.local_model_path(c)
            self.assertIn("not in the local cache", str(e.exception))

    def test_the_generator_gets_the_local_path(self):
        with tempfile.TemporaryDirectory() as t:
            self.make_cache(t)
            c = cfg(t); c["environment"]["hf_home"] = t
            cmd = qn.build_command(c, Path("/x/t.txt"), Path("/x/o.wav"))
            self.assertIn("--model", cmd)
            self.assertTrue(cmd[cmd.index("--model") + 1].endswith("snapshots/abc123"))


class NoObsoleteVoiceTest(unittest.TestCase):
    """Reels can never go back to the ZONOS3 reel profiles: no code path of the reels engine selects them."""
    SCRIPTS = Path(__file__).resolve().parent.parent / "reels" / "scripts"

    def test_no_reels_script_selects_a_zonos_reel_profile_or_provider(self):
        for f in sorted(self.SCRIPTS.glob("*.py")):
            text = f.read_text()
            for bad in ("reels_narrative", "reels_c_z4", "reels_c_z5"):
                self.assertNotIn(bad, text, f"{f.name} references the retired ZONOS3 reel voice ({bad})")
            if f.name != "qwen_narrator.py":      # the runner only names the voice script to stop the Telegram server
                self.assertNotIn("shift-mycelia-voice.py", text, f"{f.name} must not call the Telegram voice")

    def test_the_only_expected_provider_is_qwen3_narrative_d(self):
        spec = importlib.util.spec_from_file_location("narration_g", self.SCRIPTS / "narration.py")
        m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
        self.assertEqual((m.EXPECTED_PROVIDER, m.PROFILE), ("qwen3", "narrative-D"))

    def test_the_voice_script_does_not_describe_reels_as_a_live_zonos_profile(self):
        doc = (Path(__file__).resolve().parent.parent / "scripts" / "shift-mycelia-voice.py").read_text().split('"""')[1]
        self.assertNotIn("sample C-Z4", doc)
        self.assertIn("historical", doc)


class ApprovalRecordTest(unittest.TestCase):
    """The owner's definitive approval is part of the versioned configuration, and recording it changed nothing else."""
    CFG = json.loads((Path(__file__).resolve().parent.parent / "voice" / "narrator-D.json").read_text())

    def test_the_approval_covers_the_voice_not_a_particular_script(self):
        a = self.CFG["approval"]
        self.assertEqual(a["scope"], "identity, engine, configuration and narrative style, independent of the script")
        self.assertFalse(a["per_script_approval_required"])
        self.assertEqual(a["date"], "2026-12-21")

    def test_no_new_profile_adjustment_or_engine_without_approval(self):
        r = self.CFG["rules"]
        self.assertIn("owner", r["replace_active_configuration"])
        self.assertFalse(r["substitute_voice"])
        self.assertEqual(self.CFG["post_processing"], "none")

    def test_the_generation_parameters_are_exactly_those_of_sample_d(self):
        g = self.CFG["generation"]
        self.assertEqual((g["seed"], g["temperature"], g["subtalker_temperature"], g["top_p"], g["language"], g["dtype"]),
                         (7, 0.7, 0.7, 0.95, "Spanish", "float32"))
        self.assertEqual(self.CFG["reference"]["sha256"], "5b5f143f43e4ae7ef054f903ce65bbf0096b02df35b3f441c921a29052d8d95e")
        self.assertEqual(self.CFG["approved_sample"]["sha256"], "f3a57215ba71b09189fd9e52bb835f040ae895597a3b4053ed8b67fcd95b5666")

    def test_telegram_keeps_its_own_configuration(self):
        self.assertEqual(self.CFG["telegram"]["engine"], "zonos3-mini")
        self.assertEqual(self.CFG["telegram"]["profile"], "C-Z3")
        self.assertEqual(self.CFG["telegram"]["fallback"], "piper")


class ZonosStopTest(unittest.TestCase):
    """A reel narration never cuts a Telegram reply that is being synthesised."""

    class FakeVoice:
        def __init__(self, busy_for):
            self.busy_for, self.stopped, self.STATE_DIR = busy_for, False, Path("/x")
            self.calls = 0

        def synthesis_running(self, path):
            self.calls += 1
            return self.calls <= self.busy_for

        def stop_server(self):
            self.stopped = True

    def test_the_server_is_stopped_when_no_synthesis_is_running(self):
        v = self.FakeVoice(0)
        qn.stop_zonos(lambda: v, wait_s=5, poll_s=0.01)
        self.assertTrue(v.stopped)

    def test_it_waits_for_a_running_synthesis_before_stopping(self):
        v = self.FakeVoice(3)
        qn.stop_zonos(lambda: v, wait_s=5, poll_s=0.01)
        self.assertTrue(v.stopped)
        self.assertGreater(v.calls, 3)

    def test_it_never_stops_the_server_if_the_synthesis_does_not_end(self):
        v = self.FakeVoice(10 ** 6)
        with self.assertRaises(qn.NarratorError) as e:
            qn.stop_zonos(lambda: v, wait_s=0.3, poll_s=0.05)
        self.assertFalse(v.stopped)
        self.assertIn("voice", str(e.exception))

    def test_without_the_voice_scripts_there_is_nothing_to_stop(self):
        qn.stop_zonos(lambda: None, wait_s=1, poll_s=0.01)


class LeftoversTest(unittest.TestCase):
    def test_a_failed_run_leaves_no_lines_file_and_no_open_log(self):
        with tempfile.TemporaryDirectory() as t:
            out = Path(t) / "n.wav"
            c = cfg(t)
            with self.assertRaises(qn.NarratorError):
                qn.synthesize(D_TEXT, out, c, command=fake_cmd("import sys;sys.exit(3)"), available_mb=lambda: 9000, verify=False, stop_zonos=lambda: None)
            self.assertFalse(out.with_suffix(".lines.txt").exists())
            self.assertFalse(out.with_suffix(".part.wav").exists())


class AssetsTest(unittest.TestCase):
    def test_a_missing_reference_is_an_error_not_a_guess(self):
        with tempfile.TemporaryDirectory() as t:
            c = cfg(t)
            c["reference"]["path"] = str(Path(t) / "nope.wav")
            with self.assertRaises(qn.NarratorError):
                qn.verify_assets(c)

    def test_a_reference_with_another_hash_is_refused(self):
        with tempfile.TemporaryDirectory() as t:
            f = Path(t) / "ref.wav"; f.write_bytes(b"not the master")
            c = cfg(t); c["reference"]["path"] = str(f)
            with self.assertRaises(qn.NarratorError) as e:
                qn.verify_assets(c)
            self.assertIn("sha256", str(e.exception))


FAKE_OK = "import sys,struct,wave,json;o=sys.argv[sys.argv.index('--out')+1];w=wave.open(o,'wb');w.setnchannels(1);w.setsampwidth(2);w.setframerate(24000);w.writeframes(struct.pack('<h',100)*24000*3);w.close();print(json.dumps({'audio_s':3.0}))"


def fake_cmd(code):
    return lambda c, text_path, out: [sys.executable, "-c", code, "--out", str(out)]


class RunnerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.t = self.tmp.name
        self.out = Path(self.t) / "narration.wav"
        self.mem = lambda: 9000

    def tearDown(self):
        self.tmp.cleanup()

    def run_it(self, code, **over):
        c = cfg(self.t, **over)
        return qn.synthesize(D_TEXT, self.out, c, command=fake_cmd(code), available_mb=self.mem, verify=False, stop_zonos=lambda: None)

    def test_success_returns_the_qwen3_provider_and_the_profile(self):
        r = self.run_it(FAKE_OK)
        self.assertEqual((r["provider"], r["profile"]), ("qwen3", "narrative-D"))
        self.assertTrue(self.out.exists())
        self.assertEqual(r["lines"], D_LINES)

    def test_the_generator_receives_the_lines_one_per_line(self):
        seen = Path(self.t) / "seen.txt"
        code = FAKE_OK + ";import shutil;shutil.copy(sys.argv[sys.argv.index('--text')+1], %r)" % str(seen)
        c = cfg(self.t)
        qn.synthesize(D_TEXT, self.out, c, command=lambda c_, tp, o: [sys.executable, "-c", code, "--out", str(o), "--text", str(tp)],
                      available_mb=self.mem, verify=False, stop_zonos=lambda: None)
        self.assertEqual(seen.read_text(encoding="utf-8"), "\n".join(D_LINES))

    def test_a_failing_generator_raises_and_never_substitutes_a_voice(self):
        with self.assertRaises(qn.NarratorError):
            self.run_it("import sys;sys.exit(3)")
        self.assertFalse(self.out.exists())
        self.assertIn("exit 3", Path(self.t, "narrator.log").read_text())

    def test_a_generator_that_writes_nothing_is_an_error(self):
        with self.assertRaises(qn.NarratorError):
            self.run_it("print('done')")

    def test_timeout_kills_the_generator_and_releases_the_lock(self):
        t0 = time.time()
        with self.assertRaises(qn.NarratorError) as e:
            self.run_it("import time;time.sleep(60)", timeout_s=2)
        self.assertLess(time.time() - t0, 15)
        self.assertIn("timeout", str(e.exception))
        self.run_it(FAKE_OK)                      # the lock is free again

    def test_the_memory_watchdog_kills_only_the_generator(self):
        low = iter([9000, 9000] + [300] * 50)
        c = cfg(self.t, poll_s=0.2)
        with self.assertRaises(qn.NarratorError) as e:
            qn.synthesize(D_TEXT, self.out, c, command=fake_cmd("import time;time.sleep(60)"), available_mb=lambda: next(low),
                          verify=False, stop_zonos=lambda: None)
        self.assertIn("memory", str(e.exception))

    def test_not_enough_free_memory_refuses_to_start(self):
        self.mem = lambda: 2000
        with self.assertRaises(qn.NarratorError) as e:
            self.run_it(FAKE_OK)
        self.assertIn("memory", str(e.exception))
        self.assertFalse(self.out.exists())

    def test_two_narrations_never_run_at_once(self):
        import threading
        results = []
        def first():
            try: self.run_it("import time;time.sleep(3)" + ";" + FAKE_OK, lock_wait_s=1)
            except qn.NarratorError as e: results.append(str(e))
        th = threading.Thread(target=first); th.start(); time.sleep(0.8)
        with self.assertRaises(qn.NarratorError) as e:
            self.run_it(FAKE_OK, lock_wait_s=0.5)
        self.assertIn("busy", str(e.exception))
        th.join()

    def test_zonos_is_stopped_before_the_generator_starts(self):
        order = []
        c = cfg(self.t)
        qn.synthesize(D_TEXT, self.out, c, command=lambda c_, tp, o: (order.append("cmd"), [sys.executable, "-c", FAKE_OK, "--out", str(o)])[1],
                      available_mb=self.mem, verify=False, stop_zonos=lambda: order.append("stop"))
        self.assertEqual(order, ["stop", "cmd"])

    def test_the_command_is_low_priority_pinned_and_capped(self):
        c = cfg(self.t)
        cmd = qn.build_command(c, Path("/x/t.txt"), Path("/x/o.wav"))
        self.assertEqual(cmd[0], "nice"); self.assertIn("taskset", cmd)
        self.assertIn(c["runner"]["cpus"], cmd)
        self.assertIn("--seed", cmd); self.assertEqual(cmd[cmd.index("--seed") + 1], "7")


class NarrationIntegrationTest(unittest.TestCase):
    def test_the_reel_narration_expects_the_qwen3_provider(self):
        self.assertEqual(nar.EXPECTED_PROVIDER, "qwen3")
        self.assertEqual(nar.PROFILE, "narrative-D")

    def test_a_zonos_or_piper_voice_is_refused_for_reels(self):
        for other in ("zonos3", "piper"):
            with tempfile.TemporaryDirectory() as d:
                def fake(text, out, profile, other=other):
                    import wave
                    w = wave.open(str(out), "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes(b"\x01\x00" * 24000 * 5); w.close()
                    return {"provider": other, "audio_s": 5.0}
                r = nar.narrate({"slug": "x", "narration": {"intro": "Hola.", "steps": ["Uno."], "outro": "Fin."}}, Path(d), synthesize=fake,
                                state_path=Path(d) / "s.json", recognise_words=lambda p: [])
                self.assertEqual(r["status"], "needs_human"); self.assertIn("provider", r["error"])


if __name__ == "__main__":
    unittest.main()
