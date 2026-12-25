"""SHI-402: Gemini TTS adapter (gemini-3.8-flash-tts, Interactions API). Synthetic transport only: no network, no key.

    python3 -m unittest hermes-bootstrap/tests/gemini_tts_test.py
"""
import base64
import importlib.util
import json
import struct
import tempfile
import unittest
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent / "reels" / "scripts" / "gemini_tts.py"
s = importlib.util.spec_from_file_location("gemini_tts", HERE)
g = importlib.util.module_from_spec(s)
s.loader.exec_module(g)

KEY = "AIza-synthetic-key-0000"


def pcm(seconds=1.0, rate=24000):
    return struct.pack("<h", 2000) * int(rate * seconds)


def wav_bytes(seconds=1.0, rate=24000):
    d = Path(tempfile.mkdtemp(prefix="gtts-")); p = d / "x.wav"
    with wave.open(str(p), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(pcm(seconds, rate))
    b = p.read_bytes(); p.unlink(); d.rmdir()
    return b


def reply(data, mime="audio/wav", status="completed"):
    return {"status": status, "steps": [{"type": "model_output", "content": [
        {"type": "audio", "data": base64.b64encode(data).decode(), "mime_type": mime}]}], "usage": {"total_tokens": 1}}


def env_file(tmp, **kw):
    p = Path(tmp) / ".env.gemini-tts"
    vals = {"GEMINI_API_KEY": KEY, "GEMINI_TTS_MODEL": "gemini-3.8-flash-tts", "GEMINI_TTS_VOICE_ID": "voice_abc123"}
    vals.update(kw)
    p.write_text("\n".join(f"{k}={v}" for k, v in vals.items() if v is not None) + "\n")
    return p


class Case(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="gtts-")
        self.addCleanup(__import__("shutil").rmtree, self.d, True)
        self.out = Path(self.d) / "o.wav"


class ConfigTest(Case):
    def test_reads_the_three_values_without_sourcing(self):
        c = g.load_config(env_file(self.d))
        self.assertEqual((c["model"], c["voice"]), ("gemini-3.8-flash-tts", "voice_abc123"))

    def test_model_defaults_to_the_contract_model(self):
        self.assertEqual(g.load_config(env_file(self.d, GEMINI_TTS_MODEL=None))["model"], "gemini-3.8-flash-tts")

    def test_missing_file_key_or_voice_is_a_synthesis_error_that_names_no_value(self):
        for p in (Path(self.d) / "absent", env_file(self.d, GEMINI_API_KEY=None), env_file(self.d, GEMINI_TTS_VOICE_ID=None)):
            with self.assertRaises(g.GeminiTtsError) as c:
                g.load_config(p)
            self.assertNotIn(KEY, str(c.exception))

    def test_a_quoted_or_shell_style_line_is_not_executed_or_trusted(self):
        p = env_file(self.d, GEMINI_TTS_VOICE_ID='"$(touch /x)"')
        with self.assertRaises(g.GeminiTtsError):
            g.load_config(p)


class RequestTest(Case):
    def test_request_follows_the_documented_shape_and_keeps_tags_in_the_transcript_only(self):
        body = g.build_request({"model": "gemini-3.8-flash-tts", "voice": "voice_abc123"}, "Hola <short pause> mundo.", "warm and curious")
        self.assertEqual(body["model"], "gemini-3.8-flash-tts")
        t = body["input"][0]["content"][0]
        self.assertEqual(t["text"], "Hola <short pause> mundo.")
        self.assertEqual(t["annotations"], [{"type": "speech_metadata", "style": "warm and curious"}])
        self.assertEqual(body["response_format"], {"type": "audio", "mime_type": "audio/wav", "sample_rate": 24000})
        self.assertFalse(body["store"], "no interaction is kept on Google's side")
        self.assertIn("voice_abc123", json.dumps(body))

    def test_no_style_means_no_annotation(self):
        body = g.build_request({"model": "m", "voice": "v"}, "Hola.", "")
        self.assertNotIn("annotations", body["input"][0]["content"][0])

    def test_the_key_goes_in_the_header_never_in_the_url_or_body(self):
        seen = {}
        def transport(url, headers, body, timeout):
            seen.update(url=url, headers=headers, body=json.dumps(body))
            return reply(wav_bytes())
        g.synthesize("Hola.", self.out, g.load_config(env_file(self.d)), transport=transport)
        self.assertEqual(seen["headers"]["x-goog-api-key"], KEY)
        self.assertNotIn(KEY, seen["url"]); self.assertNotIn(KEY, seen["body"])
        self.assertTrue(seen["url"].endswith("/v1beta/interactions"))


class SynthesizeTest(Case):
    def cfg(self):
        return g.load_config(env_file(self.d))

    def test_a_wav_reply_is_written_as_is_with_real_provenance(self):
        b = wav_bytes(1.5)
        r = g.synthesize("Hola.", self.out, self.cfg(), transport=lambda *a: reply(b))
        self.assertEqual(self.out.read_bytes(), b)
        self.assertEqual((r["provider"], r["origin"], r["model"]), ("gemini", "api", "gemini-3.8-flash-tts"))
        self.assertAlmostEqual(r["audio_s"], 1.5, places=1)
        self.assertNotIn(KEY, json.dumps(r))

    def test_raw_pcm_is_wrapped_in_a_wav_container(self):
        r = g.synthesize("Hola.", self.out, self.cfg(), transport=lambda *a: reply(pcm(2.0), mime="audio/l16;rate=24000"))
        with wave.open(str(self.out)) as w:
            self.assertEqual((w.getframerate(), w.getnchannels(), w.getsampwidth()), (24000, 1, 2))
        self.assertAlmostEqual(r["audio_s"], 2.0, places=1)

    def test_every_failure_is_a_gemini_error_and_leaves_no_file(self):
        bad = [
            lambda *a: {"status": "failed", "errors": [{"message": "quota"}]},
            lambda *a: {"status": "completed", "steps": []},
            lambda *a: reply(b""),
            lambda *a: reply(b"not audio", mime="audio/wav"),
            lambda *a: (_ for _ in ()).throw(OSError("network down")),
        ]
        for t in bad:
            with self.assertRaises(g.GeminiTtsError):
                g.synthesize("Hola.", self.out, self.cfg(), transport=t, retries=0)
            self.assertFalse(self.out.exists())

    def test_errors_never_contain_the_key(self):
        def boom(*a):
            raise OSError("401 for key " + KEY)
        with self.assertRaises(g.GeminiTtsError) as c:
            g.synthesize("Hola.", self.out, self.cfg(), transport=boom, retries=0)
        self.assertNotIn(KEY, str(c.exception))

    def test_transient_errors_are_retried_a_limited_number_of_times_then_fail(self):
        calls = []
        def flaky(*a):
            calls.append(1)
            if len(calls) < 3:
                raise g.Transient("503")
            return reply(wav_bytes())
        g.synthesize("Hola.", self.out, self.cfg(), transport=flaky, retries=2, sleep=lambda s: None)
        self.assertEqual(len(calls), 3)
        calls.clear()
        def always(*a):
            calls.append(1); raise g.Transient("429")
        with self.assertRaises(g.GeminiTtsError):
            g.synthesize("Hola.", self.out, self.cfg(), transport=always, retries=2, sleep=lambda s: None)
        self.assertEqual(len(calls), 3)

    def test_the_selectors_do_not_depend_on_the_other_lines_of_the_file(self):
        p = Path(self.d) / "main.env"
        for other in (b"TELEGRAM_ALLOWED_USERS=1,2", b'NAME="a b"', b"X=a=b", b"NAME=\xff"):
            for read, name, current in ((g.telegram_provider, "MYCELIA_TELEGRAM_TTS_PROVIDER", "zonos3"), (g.reels_provider, "MYCELIA_REELS_TTS_PROVIDER", "qwen3")):
                with self.subTest(other=other, name=name):
                    p.write_bytes(other + f"\n{name}=gemini\n".encode() + other + b"\n")
                    self.assertEqual(read(p), "gemini")
                    p.write_bytes(other + f"\n#{name}=gemini\n{name}=x\n".encode())
                    self.assertEqual(read(p), current)

    def test_a_permanent_error_is_not_retried(self):
        calls = []
        def deny(*a):
            calls.append(1); raise g.GeminiTtsError("400 invalid_request")
        with self.assertRaises(g.GeminiTtsError):
            g.synthesize("Hola.", self.out, self.cfg(), transport=deny, retries=2, sleep=lambda s: None)
        self.assertEqual(len(calls), 1)

    def test_the_measure_records_latency_and_usage_without_the_text(self):
        r = g.synthesize("Hola mundo.", self.out, self.cfg(), transport=lambda *a: reply(wav_bytes()), clock=iter([10.0, 12.5]).__next__)
        self.assertEqual(r["latency_s"], 2.5)
        self.assertEqual(r["chars"], 11)
        self.assertEqual(r["usage"], {"total_tokens": 1})
        self.assertNotIn("Hola", json.dumps(r))


class RetryPolicyTest(Case):
    """S6: which HTTP answers are retried, and the real back-off (1 s then 2 s)."""

    def http_error(self, code):
        import urllib.error
        def opener(req, timeout=None):
            raise urllib.error.HTTPError(g.URL, code, "x", {}, None)
        return opener

    def classify(self, code):
        from unittest import mock
        with mock.patch.object(g.urllib.request, "urlopen", self.http_error(code)):
            try:
                g.http_transport(g.URL, {"x-goog-api-key": KEY}, {}, 1)
            except g.Transient:
                return "transient"
            except g.GeminiTtsError as e:
                self.assertNotIn(KEY, str(e))
                return "permanent"

    def test_rate_limit_timeout_and_server_errors_are_transient(self):
        for code in (408, 429, 500, 502, 503, 504):
            self.assertEqual(self.classify(code), "transient", code)

    def test_other_client_errors_are_permanent(self):
        for code in (400, 401, 403, 404):
            self.assertEqual(self.classify(code), "permanent", code)

    def test_the_back_off_is_one_then_two_seconds(self):
        waits = []
        def always(*a):
            raise g.Transient("503")
        with self.assertRaises(g.GeminiTtsError):
            g.synthesize("Hola.", self.out, g.load_config(env_file(self.d)), transport=always, retries=2, sleep=waits.append)
        self.assertEqual(waits, [1, 2])


class SelectorTest(Case):
    def test_reels_selector(self):
        for val, want in (("gemini", "gemini"), ("qwen3", "qwen3"), ("", "qwen3"), ("x", "qwen3"), (None, "qwen3")):
            p = Path(self.d) / "env"; p.write_text("" if val is None else f"MYCELIA_REELS_TTS_PROVIDER={val}\n")
            self.assertEqual(g.reels_provider(p), want, val)
        self.assertEqual(g.reels_provider(Path(self.d) / "missing"), "qwen3")

    def test_telegram_selector(self):
        for val, want in (("gemini", "gemini"), ("zonos3", "zonos3"), ("", "zonos3"), ("x", "zonos3")):
            p = Path(self.d) / "env"; p.write_text(f"MYCELIA_TELEGRAM_TTS_PROVIDER={val}\n")
            self.assertEqual(g.telegram_provider(p), want, val)


class SeedTest(unittest.TestCase):
    def test_a_seed_goes_to_the_request_only_when_given(self):
        cfg = {"model": "m", "voice": "v"}
        self.assertNotIn("seed", g.build_request(cfg, "hola")["generation_config"])
        self.assertEqual(g.build_request(cfg, "hola", "", 7)["generation_config"]["seed"], 7)


if __name__ == "__main__":
    unittest.main()
