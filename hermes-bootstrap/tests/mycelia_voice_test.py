"""Tests for the Mycelia voice provider (shift-mycelia-voice.py).

The ZONOS3 server is replaced by a tiny local HTTP stub, so nothing here loads a model.

    python3 -m unittest hermes-bootstrap/tests/mycelia_voice_test.py
"""
import fcntl
import importlib.util
import io
import json
import os
import re
import struct
import subprocess
import tempfile
import threading
import time
import unittest
import wave
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("mv", HERE / "scripts" / "shift-mycelia-voice.py")
mv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mv)
CONFIG = json.loads((HERE / "voice" / "mycelia-voice.json").read_text())


def wav_bytes(seconds=1.0, rate=44100):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack("<h", 800) * int(rate * seconds))
    return buf.getvalue()


class Stub:
    """Fake ZONOS3 server. `mode` picks the behaviour: ok, error, slow."""

    def __init__(self, mode="ok"):
        self.mode, self.requests = mode, []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                self.send_response(200 if stub.mode != "down" else 503)
                self.end_headers()
                self.wfile.write(b"{}")

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                stub.requests.append(body)
                if stub.mode == "error":
                    self.send_response(500)
                    self.end_headers()
                    self.wfile.write(b'{"detail":"boom"}')
                    return
                if stub.mode == "slow":
                    time.sleep(0.8)
                self.send_response(200)
                self.send_header("Content-Type", "audio/wav")
                self.end_headers()
                self.wfile.write(wav_bytes())

        self.httpd = HTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()


class ProfileTest(unittest.TestCase):
    def test_both_profiles_exist_and_are_independent(self):
        p = mv.load_profile(CONFIG, "telegram_conversational")
        r = mv.load_profile(CONFIG, "reels_narrative")
        self.assertEqual(p["sample"], "C-Z3")
        self.assertEqual(r["sample"], "C-Z4-warm")
        self.assertNotEqual(p["controls"], r["controls"])
        self.assertTrue(p["oral_adaptation"])
        self.assertFalse(r["oral_adaptation"])

    def test_unknown_profile_is_an_error(self):
        with self.assertRaises(mv.VoiceError):
            mv.load_profile(CONFIG, "nope")

    def test_language_is_always_explicit_spanish(self):
        body = mv.build_request("Hola.", CONFIG, "telegram_conversational", embedding_b64="AAA=")
        self.assertEqual(body["language"], "es")
        self.assertEqual(body["speaker_mode"], "embedding")
        self.assertEqual(body["seed"], 7)
        self.assertEqual(body["controls"]["mood.arousal"], 0.8)

    def test_alternative_uses_its_own_controls(self):
        body = mv.build_request("Hola.", CONFIG, "reels_narrative", embedding_b64="AAA=", alternative=True)
        self.assertEqual(body["controls"]["mood.valence"], 2.0)

    def test_chosen_samples_keep_their_exact_parameters(self):
        # C-Z3 and C-Z4 as measured in round 3 (r3-zonos.py); changing these changes the voice
        self.assertEqual(CONFIG["profiles"]["telegram_conversational"]["controls"],
                         {"mood.valence": 2.0, "mood.arousal": 0.8, "delivery.conversational": 2.0, "mood.tempo": 0.3})
        self.assertEqual(CONFIG["profiles"]["reels_c_z4_reference"]["controls"],
                         {"mood.valence": 1.0, "mood.arousal": -1.0, "mood.tempo": -0.8, "delivery.conversational": 1.0})
        # the reels narration is the approved C-Z4 made warmer and about 12 percent slower (round 4, measured)
        warm = CONFIG["profiles"]["reels_narrative"]["controls"]
        self.assertEqual(warm["delivery.tempo"], -0.8)
        self.assertEqual(warm["mood.tempo"], -0.8)
        self.assertEqual(warm["delivery.conversational"], 1.6)


class SynthesisTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cfg = json.loads(json.dumps(CONFIG))
        emb = Path(self.tmp.name) / "emb.npy"
        emb.write_bytes(b"\x93NUMPY-stub")
        self.cfg["assets_dir"], self.cfg["embedding"] = self.tmp.name, "emb.npy"

    def test_synthesize_posts_whole_text_once_and_writes_wav(self):
        stub = Stub()
        self.addCleanup(stub.close)
        self.cfg["server"]["port"] = stub.port
        out = Path(self.tmp.name) / "o.wav"
        result = mv.synthesize("Hola, Tom. ¿Querés que te cuente?", out, self.cfg, "telegram_conversational")
        self.assertEqual(len(stub.requests), 1)           # one inference for the whole text
        self.assertEqual(stub.requests[0]["language"], "es")
        self.assertTrue(out.exists())
        self.assertAlmostEqual(result["audio_s"], 1.0, places=1)
        self.assertEqual(result["provider"], "zonos3")

    def test_oral_adaptation_is_applied_for_telegram_not_reels(self):
        stub = Stub()
        self.addCleanup(stub.close)
        self.cfg["server"]["port"] = stub.port
        mv.synthesize("Mirá **esto** en 5 minutos.", Path(self.tmp.name) / "a.wav", self.cfg, "telegram_conversational")
        mv.synthesize("Mirá **esto** en 5 minutos.", Path(self.tmp.name) / "b.wav", self.cfg, "reels_narrative")
        self.assertNotIn("*", stub.requests[0]["text"])
        self.assertIn("cinco", stub.requests[0]["text"])
        self.assertEqual(stub.requests[1]["text"], "Mirá **esto** en 5 minutos.")

    def test_telegram_falls_back_to_piper_and_logs_the_incident(self):
        stub = Stub("error")
        self.addCleanup(stub.close)
        self.cfg["server"]["port"] = stub.port
        log = Path(self.tmp.name) / "incidents.log"
        calls = []
        result = mv.synthesize("Hola.", Path(self.tmp.name) / "o.wav", self.cfg, "telegram_conversational",
                               fallback=lambda text, out: calls.append((text, out)) or out.write_bytes(wav_bytes()),
                               incident_log=log)
        self.assertEqual(result["provider"], "piper")
        self.assertEqual(len(calls), 1)
        self.assertIn("zonos3", log.read_text())
        self.assertIn("boom", log.read_text())

    def test_reels_never_substitute_the_voice(self):
        stub = Stub("error")
        self.addCleanup(stub.close)
        self.cfg["server"]["port"] = stub.port
        with self.assertRaises(mv.VoiceError):
            mv.synthesize("Hola.", Path(self.tmp.name) / "o.wav", self.cfg, "reels_narrative",
                          fallback=lambda text, out: self.fail("must not be used"))

    def test_unreachable_server_is_a_voice_error_not_a_hang(self):
        self.cfg["server"]["port"] = 1          # nothing listens here
        self.cfg["server"]["request_timeout_s"] = 2
        with self.assertRaises(mv.VoiceError):
            mv.synthesize("Hola.", Path(self.tmp.name) / "o.wav", self.cfg, "reels_narrative", autostart=False)


class GeminiChannelTest(unittest.TestCase):
    """MYCELIA_TELEGRAM_TTS_PROVIDER=gemini: same command, same Piper fallback, nothing else changes."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cfg = json.loads(json.dumps(CONFIG))
        self.out = Path(self.tmp.name) / "o.wav"
        self.log = Path(self.tmp.name) / "incidents.log"

    def say(self, gemini, fallback=None, text="Mirá **esto** en 5 minutos."):
        return mv.synthesize(text, self.out, self.cfg, "telegram_conversational", fallback=fallback,
                             incident_log=self.log, autostart=False, gemini=gemini)

    def test_a_selected_gemini_gets_the_oral_text_and_never_starts_zonos(self):
        seen = {}
        def gemini(text, out):
            seen["text"] = text
            out.write_bytes(wav_bytes(1.0, 24000))
            return {"provider": "gemini", "audio_s": 1.0, "latency_s": 0.4}
        with mock.patch.object(mv, "start_server", side_effect=AssertionError("ZONOS must not start")):
            r = self.say(gemini)
        self.assertEqual(r["provider"], "gemini")
        self.assertNotIn("*", seen["text"]); self.assertIn("cinco", seen["text"])
        self.assertFalse(self.log.exists())

    def test_a_gemini_failure_falls_back_to_piper_and_is_logged_without_the_key(self):
        def gemini(text, out):
            raise mv.VoiceError("Gemini failed after 3 attempts")
        calls = []
        r = self.say(gemini, fallback=lambda t, o: calls.append(t))
        self.assertEqual(r["provider"], "piper")
        self.assertEqual(len(calls), 1)
        self.assertIn("provider=gemini", self.log.read_text())

    def test_without_a_selected_gemini_zonos_still_runs_first(self):
        stub = Stub(); self.addCleanup(stub.close)
        emb = Path(self.tmp.name) / "emb.npy"; emb.write_bytes(b"\x93NUMPY-stub")
        self.cfg["assets_dir"], self.cfg["embedding"] = self.tmp.name, "emb.npy"
        self.cfg["server"]["port"] = stub.port
        r = self.say(None)
        self.assertEqual(r["provider"], "zonos3")

    def test_the_selector_picks_the_provider_from_the_environment_file(self):
        p = Path(self.tmp.name) / "env"
        p.write_text("MYCELIA_TELEGRAM_TTS_PROVIDER=gemini\n")
        self.assertIsNotNone(mv.gemini_synth(p))
        p.write_text("MYCELIA_TELEGRAM_TTS_PROVIDER=zonos3\n")
        self.assertIsNone(mv.gemini_synth(p))
        self.assertIsNone(mv.gemini_synth(Path(self.tmp.name) / "missing"))

    def installed(self):
        """The provider as the setup script installs it: alone in $HERMES_HOME/scripts, with the reels code only in the bootstrap directory."""
        home = Path(self.tmp.name) / "home"
        env = {**os.environ, "HERMES_HOME": str(home), "SHIFT_MYCELIA_VOICE_SKIP_RUNTIME": "1"}
        subprocess.run(["bash", str(HERE / "scripts" / "shift-mycelia-voice-setup.sh")], env=env, check=True, capture_output=True)
        s = importlib.util.spec_from_file_location("mv_installed", home / "scripts" / "shift-mycelia-voice.py")
        module = importlib.util.module_from_spec(s)
        s.loader.exec_module(module)
        return module

    def test_the_installed_copy_finds_the_adapter(self):
        module, p = self.installed(), Path(self.tmp.name) / "env"
        with mock.patch.dict(os.environ, {"SHIFT_BOOTSTRAP_DIR": str(HERE)}):
            p.write_text("MYCELIA_TELEGRAM_TTS_PROVIDER=zonos3\n")
            self.assertIsNone(module.gemini_synth(p))
            p.write_text("MYCELIA_TELEGRAM_TTS_PROVIDER=gemini\n")
            self.assertIsNotNone(module.gemini_synth(p))

    def test_a_missing_or_broken_adapter_leaves_the_current_voice_and_is_logged(self):
        module, broken = self.installed(), Path(self.tmp.name) / "broken"
        (broken / "reels" / "scripts").mkdir(parents=True)
        (broken / "reels" / "scripts" / "gemini_tts.py").write_text("def (")
        for folder in (Path(self.tmp.name) / "nowhere", broken):
            with self.subTest(folder=folder.name), mock.patch.dict(os.environ, {"SHIFT_BOOTSTRAP_DIR": str(folder)}):
                self.log.unlink(missing_ok=True)
                self.assertIsNone(module.gemini_synth(incident_log=self.log))
                self.assertIn("provider=gemini", self.log.read_text())

    def test_the_command_logs_a_broken_adapter_in_the_incident_file(self):
        source = Path(self.tmp.name) / "in.txt"; source.write_text("Hola.")
        with mock.patch.object(mv, "STATE_DIR", Path(self.tmp.name)), mock.patch.object(mv, "_load_gemini", side_effect=OSError), \
                mock.patch.object(mv, "load_config", return_value=self.cfg), \
                mock.patch.object(mv, "synthesize", return_value={"provider": "zonos3", "audio_s": None, "text": ""}) as said:
            self.assertEqual(mv.main(["say", "telegram_conversational", str(source), str(self.out)]), 0)
        self.assertIsNone(said.call_args.kwargs["gemini"])
        self.assertIn("provider=gemini", self.log.read_text())

    def test_every_attempt_fits_in_the_budget_of_the_command(self):
        say = (HERE / "scripts" / "shift-mycelia-voice-say.sh").read_text()
        budget = int(re.search(r"SHIFT_MYCELIA_VOICE_BUDGET_S:-(\d+)", say).group(1))
        p, waits, timeouts = Path(self.tmp.name) / "env", [], []
        p.write_text("MYCELIA_TELEGRAM_TTS_PROVIDER=gemini\n")
        real = mv._load_gemini

        def load():
            module = real()
            def transport(url, headers, body, timeout):
                timeouts.append(timeout)
                raise module.Transient("Gemini request failed: TimeoutError")
            plain = module.synthesize
            module.synthesize = lambda *a, **k: plain(*a, transport=transport, sleep=waits.append, **k)
            module.load_config = lambda: {"key": "k", "model": "m", "voice": "v"}
            return module
        with mock.patch.object(mv, "_load_gemini", load), self.assertRaises(mv.VoiceError):
            mv.gemini_synth(p)("Hola.", self.out)
        self.assertGreaterEqual(len(timeouts), 2)       # one transient failure is still retried
        self.assertLessEqual(sum(timeouts) + sum(waits), budget - 25)       # room for the lock and for Piper

    def test_a_reels_profile_never_uses_the_telegram_selector(self):
        called = []
        stub = Stub(); self.addCleanup(stub.close)
        emb = Path(self.tmp.name) / "emb.npy"; emb.write_bytes(b"\x93NUMPY-stub")
        self.cfg["assets_dir"], self.cfg["embedding"] = self.tmp.name, "emb.npy"
        self.cfg["server"]["port"] = stub.port
        r = mv.synthesize("Hola.", self.out, self.cfg, "reels_narrative", incident_log=self.log, autostart=False,
                          gemini=lambda t, o: called.append(1))
        self.assertEqual(r["provider"], "zonos3"); self.assertEqual(called, [])


class TimingsTest(unittest.TestCase):
    def test_sentence_timings_cover_the_audio_in_order(self):
        t = mv.sentence_timings("Hola, Tom. ¿Querés que te cuente cómo lo haría? Me gusta la idea.", 6.0)
        self.assertEqual(len(t), 3)
        self.assertEqual(t[0]["start"], 0.0)
        self.assertAlmostEqual(t[-1]["end"], 6.0, places=2)
        for a, b in zip(t, t[1:]):
            self.assertAlmostEqual(a["end"], b["start"], places=2)
        self.assertEqual(t[1]["text"], "¿Querés que te cuente cómo lo haría?")

    def test_timings_are_proportional_to_text_length(self):
        t = mv.sentence_timings("Corta. Esta frase es bastante más larga que la anterior.", 10.0)
        self.assertLess(t[0]["end"] - t[0]["start"], t[1]["end"] - t[1]["start"])


class WatchdogTest(unittest.TestCase):
    def test_idle_server_is_reaped_after_the_limit(self):
        self.assertFalse(mv.should_reap(last_used=1000.0, now=1500.0, idle_s=900, rss_mb=1900, max_rss_mb=3000))
        self.assertEqual(mv.should_reap(last_used=1000.0, now=2000.0, idle_s=900, rss_mb=1900, max_rss_mb=3000), "idle")

    def test_server_over_the_memory_cap_is_reaped_even_if_busy(self):
        self.assertEqual(mv.should_reap(last_used=1990.0, now=2000.0, idle_s=900, rss_mb=3500, max_rss_mb=3000), "memory")

    def test_a_synthesis_in_progress_is_never_idle(self):
        """The server was stopped as idle while a long synthesis was running (last use older than the limit)."""
        with tempfile.TemporaryDirectory() as d:
            lock = Path(d) / "synthesis.lock"
            self.assertFalse(mv.synthesis_running(lock))
            with mv.synthesis_lock(lock, timeout=1):
                self.assertTrue(mv.synthesis_running(lock))
                self.assertFalse(mv.should_reap(last_used=0.0, now=99999.0, idle_s=900, rss_mb=1900,
                                                max_rss_mb=3000, busy=mv.synthesis_running(lock)))
            self.assertFalse(mv.synthesis_running(lock))

    def test_the_start_of_a_request_marks_the_server_as_used(self):
        stub = Stub("slow")
        self.addCleanup(stub.close)
        with tempfile.TemporaryDirectory() as d:
            Path(d, "emb.npy").write_bytes(b"x")
            cfg = json.loads(json.dumps(CONFIG))
            cfg["assets_dir"], cfg["embedding"], cfg["server"]["port"] = d, "emb.npy", stub.port
            mv.STATE_DIR = Path(d) / "state"
            mv.STATE_DIR.mkdir()
            marker = mv.STATE_DIR / "last-used"
            marker.touch(); os.utime(marker, (1, 1))
            th = threading.Thread(target=lambda: mv.synthesize("hola", Path(d) / "o.wav", cfg, "telegram_conversational", autostart=False))
            th.start(); time.sleep(0.3)
            self.assertGreater(marker.stat().st_mtime, 1000)       # touched while the request is still running
            th.join()

    def test_synthesis_marks_the_server_as_used(self):
        stub = Stub()
        self.addCleanup(stub.close)
        with tempfile.TemporaryDirectory() as d:
            cfg = json.loads(json.dumps(CONFIG))
            Path(d, "emb.npy").write_bytes(b"x")
            cfg["assets_dir"], cfg["embedding"], cfg["server"]["port"] = d, "emb.npy", stub.port
            mv.STATE_DIR = Path(d) / "state"
            mv.synthesize("Hola.", Path(d) / "o.wav", cfg, "reels_narrative")
            self.assertTrue((mv.STATE_DIR / "last-used").exists())

    def test_reap_stops_a_real_process(self):
        import subprocess, sys, time
        with tempfile.TemporaryDirectory() as d:
            mv.STATE_DIR = Path(d)
            proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], start_new_session=True)
            (Path(d) / "zonos3-server.pid").write_text(str(proc.pid))
            mv.stop_server()
            for _ in range(40):
                if proc.poll() is not None:
                    break
                time.sleep(0.05)
            self.assertIsNotNone(proc.poll())
            self.assertFalse((Path(d) / "zonos3-server.pid").exists())


class ConcurrencyTest(unittest.TestCase):
    def test_lock_serialises_synthesis(self):
        with tempfile.TemporaryDirectory() as d:
            lock = Path(d) / "voice.lock"
            order = []
            def worker(n):
                with mv.synthesis_lock(lock, timeout=5):
                    order.append(("in", n))
                    threading.Event().wait(0.05)
                    order.append(("out", n))
            ts = [threading.Thread(target=worker, args=(i,)) for i in range(3)]
            [t.start() for t in ts]; [t.join() for t in ts]
            # never two "in" in a row: each worker leaves before the next enters
            for i in range(0, len(order), 2):
                self.assertEqual(order[i][0], "in")
                self.assertEqual(order[i + 1], ("out", order[i][1]))


class NarrationExclusionTest(unittest.TestCase):
    """A reel narration holds ~12 GB: while it runs the ZONOS3 server must never be started next to it."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.cfg = json.loads(json.dumps(CONFIG))
        emb = Path(self.tmp.name) / "emb.npy"
        emb.write_bytes(b"\x93NUMPY-stub")
        self.cfg["assets_dir"], self.cfg["embedding"] = self.tmp.name, "emb.npy"
        self.cfg["server"]["port"] = 1               # nothing listens: the server is not healthy
        self.lock = Path(self.tmp.name) / "qwen-narrator.lock"
        patch = mock.patch.object(mv, "NARRATOR_LOCK", self.lock)
        patch.start()
        self.addCleanup(patch.stop)

    def _hold_narrator_lock(self):
        handle = open(self.lock, "w")
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.addCleanup(handle.close)

    def test_the_server_is_not_started_while_a_narration_runs(self):
        self._hold_narrator_lock()
        with mock.patch.object(mv.subprocess, "Popen") as popen:
            with self.assertRaises(mv.VoiceError) as caught:
                mv.start_server(self.cfg)
        popen.assert_not_called()
        self.assertIn("narration", str(caught.exception))

    def test_telegram_answers_with_piper_and_logs_it_during_a_narration(self):
        self._hold_narrator_lock()
        log = Path(self.tmp.name) / "incidents.log"
        calls = []
        with mock.patch.object(mv.subprocess, "Popen") as popen:
            result = mv.synthesize("Hola.", Path(self.tmp.name) / "o.wav", self.cfg, "telegram_conversational",
                                   fallback=lambda text, out: calls.append(text) or out.write_bytes(wav_bytes()),
                                   incident_log=log)
        popen.assert_not_called()
        self.assertEqual(result["provider"], "piper")
        self.assertEqual(len(calls), 1)
        self.assertIn("narration", log.read_text())

    def test_the_server_starts_as_usual_when_no_narration_runs(self):
        with mock.patch.object(mv.subprocess, "Popen", side_effect=RuntimeError("launched")) as popen:
            with self.assertRaises(RuntimeError):
                mv.start_server(self.cfg)
        popen.assert_called()

    def test_an_already_healthy_server_keeps_answering_during_a_narration(self):
        stub = Stub()
        self.addCleanup(stub.close)
        self.cfg["server"]["port"] = stub.port
        self._hold_narrator_lock()
        mv.start_server(self.cfg)                    # returns: nothing new is loaded


if __name__ == "__main__":
    unittest.main()
