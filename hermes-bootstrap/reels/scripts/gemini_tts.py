"""Gemini TTS adapter for Mycelia (SHI-402). Model gemini-3.8-flash-tts through the Interactions API (v1beta).

Contract: docs/gemini-tts-config.md. The key, model and voice id come from the Gemini env file (parsed, never
sourced). The key is sent in the x-goog-api-key header only and never reaches a log, an error or a result.
Standard library only. Selecting the provider (reels, Telegram) is a separate, explicit setting; nothing here turns
Gemini on by itself.
"""
import base64
import io
import json
import re
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path

import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
import reels_env

# Named here, in the only program that opens them: the owner gate asks before a script that names a secret file runs, and
# reels_env.py, which every reel tool uses, does not need them.
ENV_FILE = reels_env.DATA_DIR / ".env.gemini-tts"     # key, model and voice id
ENV_MAIN = reels_env.DATA_DIR / ".env"                # holds the two provider selectors
DEFAULT_MODEL = "gemini-3.8-flash-tts"
URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
RATE = 24000
TIMEOUT_S = 90
LINE = re.compile(r"^([A-Z][A-Z0-9_]*)=([A-Za-z0-9_.:@/+\-]*)$")     # no quotes, no spaces, no shell syntax


class GeminiTtsError(RuntimeError):
    """A synthesis error of the channel that asked for Gemini. Never carries the key."""


class Transient(GeminiTtsError):
    """Worth retrying: rate limit, 5xx, timeout."""


def _parse(path):
    values = {}
    for n, line in enumerate(Path(path).read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        m = LINE.match(line)
        if not m:
            raise GeminiTtsError(f"{Path(path).name} line {n} is not a plain KEY=value line")
        values[m.group(1)] = m.group(2)
    return values


def load_config(path=ENV_FILE):
    try:
        v = _parse(path)
    except OSError:
        raise GeminiTtsError("Gemini credentials are not loaded (no .env.gemini-tts)")
    if not v.get("GEMINI_API_KEY"):
        raise GeminiTtsError("GEMINI_API_KEY is missing")
    if not v.get("GEMINI_TTS_VOICE_ID"):
        raise GeminiTtsError("GEMINI_TTS_VOICE_ID is missing")
    return {"key": v["GEMINI_API_KEY"], "model": v.get("GEMINI_TTS_MODEL") or DEFAULT_MODEL, "voice": v["GEMINI_TTS_VOICE_ID"]}


def _selector(path, name, current, other):
    """Only the line of the selector counts: the main file also holds lists and quoted values, which are not for this program."""
    try:
        lines = Path(path).read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return current
    values = [line.partition("=")[2].strip() for line in lines if line.startswith(name + "=")]
    return other if values and values[-1] == other else current


def reels_provider(path=ENV_MAIN):
    return _selector(path, "MYCELIA_REELS_TTS_PROVIDER", "qwen3", "gemini")


def telegram_provider(path=ENV_MAIN):
    return _selector(path, "MYCELIA_TELEGRAM_TTS_PROVIDER", "zonos3", "gemini")


def build_request(config, text, style="", seed=None):
    """text is the verbatim transcript (inline tags allowed); style is the optional turn-level direction."""
    block = {"type": "text", "text": text}
    if style.strip():
        block["annotations"] = [{"type": "speech_metadata", "style": style.strip()}]
    body = {
        "model": config["model"],
        "input": [{"type": "user_input", "content": [block]}],
        "response_format": {"type": "audio", "mime_type": "audio/wav", "sample_rate": RATE},
        "generation_config": {"structured_speech_config": [{"voice": config["voice"], "language": "es"}]},
        "store": False,
    }
    if seed is not None:
        body["generation_config"]["seed"] = int(seed)
    return body


def http_transport(url, headers, body, timeout):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=dict(headers, **{"Content-Type": "application/json"}))
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        message = f"Gemini answered HTTP {e.code}"
        raise (Transient if e.code in (408, 429) or e.code >= 500 else GeminiTtsError)(message)
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise Transient("Gemini request failed: " + type(e).__name__)


def _audio(reply):
    if reply.get("status") not in (None, "completed"):
        raise GeminiTtsError(f"Gemini interaction status {reply.get('status')!r}")
    for step in reply.get("steps") or []:
        for c in step.get("content") or []:
            if c.get("type") == "audio" and c.get("data"):
                return base64.b64decode(c["data"]), (c.get("mime_type") or "audio/wav").lower()
    raise GeminiTtsError("Gemini returned no audio")


def _to_wav(data, mime):
    if not data:
        raise GeminiTtsError("Gemini returned empty audio")
    if mime.startswith("audio/l16") or mime.startswith("audio/pcm"):
        m = re.search(r"rate=(\d+)", mime)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(int(m.group(1)) if m else RATE); w.writeframes(data)
        data = buf.getvalue()
    try:
        with wave.open(io.BytesIO(data)) as w:
            frames, rate = w.getnframes(), w.getframerate()
    except (wave.Error, EOFError):
        raise GeminiTtsError("Gemini audio is not a readable WAV")
    if not frames:
        raise GeminiTtsError("Gemini audio has no samples")
    return data, frames / rate


def synthesize(text, output, config, style="", transport=http_transport, retries=2, timeout=TIMEOUT_S, sleep=time.sleep, clock=time.monotonic, seed=None):
    """Write the narration as WAV and return its real provenance and measures (no text, no key). `timeout` is per attempt."""
    body = build_request(config, text, style, seed)
    headers = {"x-goog-api-key": config["key"]}
    started = clock()
    attempt = 0
    while True:
        try:
            reply = transport(URL, headers, body, timeout)
            data, mime = _audio(reply)
            wav, seconds = _to_wav(data, mime)
            break
        except Transient as e:
            if attempt >= retries:
                raise GeminiTtsError(f"Gemini failed after {attempt + 1} attempts: {e}")
            sleep(min(2 ** attempt, 8)); attempt += 1
        except GeminiTtsError:
            raise
        except Exception as e:
            raise GeminiTtsError("Gemini request failed: " + type(e).__name__)
    elapsed = clock() - started
    out = Path(output)
    out.write_bytes(wav)
    return {"provider": "gemini", "origin": "api", "model": config["model"], "voice_label": "Mycelia Soul",
            "audio_s": round(seconds, 2), "latency_s": round(elapsed, 2), "attempts": attempt + 1, "chars": len(text),
            "usage": reply.get("usage"), "seed": seed}
