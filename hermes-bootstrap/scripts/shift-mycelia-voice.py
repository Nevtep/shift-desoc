#!/usr/bin/env python3
"""Mycelia voice provider: one vocal identity (C) for every channel, on a resident ZONOS3-Mini server.

Profiles are independent (config: hermes-bootstrap/voice/mycelia-voice.json):
  telegram_conversational  sample C-Z3, oral adaptation of the text, Piper fallback with an incident log
  reels_narrative          historical: the ZONOS3 reel experiments (C-Z4, C-Z5). Reels are narrated by Qwen3 narrative-D
                           (reels/scripts/qwen_narrator.py); no reels code selects this profile. NO fallback: a reel never
                           gets a different voice, the caller marks it needs_human

The whole text is one inference. The identity comes from the stored ZONOS3 speaker embedding, with
language=es always explicit. The server starts when needed and stops itself when idle.

CLI:
  shift-mycelia-voice.py say <profile> <input.txt> <output.wav|ogg>     (Hermes command provider)
  shift-mycelia-voice.py synth <profile> <input.txt> <output.wav> [--alternative] [--timings out.json]
  shift-mycelia-voice.py health | stop | watchdog
"""
import argparse
import base64
import contextlib
import fcntl
import importlib.util
import json
import os
import re
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
HERMES_HOME = Path(os.environ.get("HERMES_HOME", "/opt/data"))
CONFIG_PATH = Path(os.environ.get("SHIFT_MYCELIA_VOICE_CONFIG", HERMES_HOME / "voices" / "mycelia-voice.json"))
STATE_DIR = Path(os.environ.get("SHIFT_MYCELIA_VOICE_STATE", HERMES_HOME / "voices" / "state"))


class VoiceError(RuntimeError):
    pass


def load_config(path=None):
    path = Path(path or CONFIG_PATH)
    if not path.exists():
        path = HERE.parent / "voice" / "mycelia-voice.json"
    return json.loads(path.read_text(encoding="utf-8"))


def load_profile(config, name):
    try:
        return config["profiles"][name]
    except KeyError:
        raise VoiceError(f"unknown voice profile: {name}") from None


def build_request(text, config, profile_name, embedding_b64, alternative=False):
    profile = load_profile(config, profile_name)
    controls = profile.get("alternative_controls") if alternative else profile.get("controls")
    body = {"text": text, "language": config["language"], "seed": config["seed"], "format": "wav", "stream": False,
            "speaker_embedding_base64": embedding_b64, "speaker_mode": config["speaker_mode"]}
    if controls:
        body["controls"] = controls
    return body


def _base(config):
    s = config["server"]
    return f"http://{s['host']}:{s['port']}"


def server_healthy(config, timeout=2):
    try:
        with urllib.request.urlopen(_base(config) + "/v2/capabilities", timeout=timeout) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError):
        return False


def _server_command(config):
    root = Path(os.environ.get("SHIFT_ZONOS3_DIR", HERMES_HOME / "voices" / "zonos3")) / "servers" / "ggml"
    s = config["server"]
    return root, [str(root / "build" / "zonos3-server"), str(root / "gguf" / "backbone-ptq.gguf"),
                  "--cpu", "--port", str(s["port"])]


# A reel narration (Qwen3, about 12 GB of RAM) holds this lock for its whole run. ZONOS3 (about 2 GB more) is never
# loaded next to it: the memory of this host does not cover both, so Telegram answers with Piper meanwhile.
NARRATOR_LOCK = Path(os.environ.get("HERMES_HOME", "/opt/data")) / "voices" / "state" / "qwen-narrator.lock"


def narration_running(path=None):
    """True while a reel narration holds its lock."""
    return synthesis_running(path or NARRATOR_LOCK)


def start_server(config):
    """Start the resident server if it is not up; bounded by start_timeout_s. Memory-capped through ulimit."""
    if server_healthy(config):
        return
    if narration_running():
        raise VoiceError("a reel narration is running and holds the memory: the ZONOS3 server is not started now")
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    root, cmd = _server_command(config)
    if not Path(cmd[0]).exists():
        raise VoiceError(f"ZONOS3 server is not installed at {cmd[0]}")
    s = config["server"]
    env = dict(os.environ, OMP_NUM_THREADS=str(s["threads"]))
    log = open(STATE_DIR / "zonos3-server.log", "ab")
    limit_kb = int(s["max_rss_mb"]) * 1024 * 3          # virtual-memory ceiling, loose on purpose (mmap'd weights)
    proc = subprocess.Popen(["bash", "-c", f"ulimit -v {limit_kb}; exec \"$@\"", "_"] + cmd, cwd=root, env=env,
                            stdout=log, stderr=log, start_new_session=True)
    (STATE_DIR / "zonos3-server.pid").write_text(str(proc.pid))
    _mark_used()
    subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "watchdog"], start_new_session=True,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.time() + s["start_timeout_s"]
    while time.time() < deadline:
        if proc.poll() is not None:
            raise VoiceError(f"ZONOS3 server exited with code {proc.returncode} (see {STATE_DIR}/zonos3-server.log)")
        if server_healthy(config):
            return
        time.sleep(0.5)
    stop_server()
    raise VoiceError(f"ZONOS3 server did not become healthy in {s['start_timeout_s']} s")


def should_reap(last_used, now, idle_s, rss_mb, max_rss_mb, busy=False):
    """Why the resident server should stop now: "memory" over the cap, "idle" unused too long, else False."""
    if rss_mb is not None and rss_mb > max_rss_mb:
        return "memory"
    if not busy and now - last_used > idle_s:
        return "idle"
    return False


def _server_rss_mb():
    try:
        pid = int((STATE_DIR / "zonos3-server.pid").read_text())
        for line in Path(f"/proc/{pid}/status").read_text().splitlines():
            if line.startswith("VmRSS"):
                return int(line.split()[1]) // 1024
    except (OSError, ValueError):
        pass
    return None


def watchdog(config, poll_s=20):
    """Detached loop started with the server: frees its memory when idle or over the cap, then exits."""
    s = config["server"]
    while (STATE_DIR / "zonos3-server.pid").exists():
        try:
            last = (STATE_DIR / "last-used").stat().st_mtime
        except OSError:
            last = time.time()
        reason = should_reap(last, time.time(), s["idle_shutdown_s"], _server_rss_mb(), s["max_rss_mb"],
                             busy=synthesis_running(STATE_DIR / "synthesis.lock"))
        if reason:
            with open(STATE_DIR / "incidents.log", "a", encoding="utf-8") as f:
                f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} watchdog stopped zonos3 reason={reason}\n")
            stop_server()
            return
        time.sleep(poll_s)


def _mark_used():
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    (STATE_DIR / "last-used").touch()


def stop_server():
    pid_file = STATE_DIR / "zonos3-server.pid"
    try:
        pid = int(pid_file.read_text())
        os.killpg(os.getpgid(pid), signal.SIGTERM)
    except (OSError, ValueError):
        pass
    with contextlib.suppress(OSError):
        pid_file.unlink()


def synthesis_running(path):
    """True while some process holds the synthesis lock: a long narration must never be cut as idle."""
    path = Path(path)
    if not path.exists():
        return False
    with open(path, "w") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return True
        fcntl.flock(handle, fcntl.LOCK_UN)
    return False


@contextlib.contextmanager
def synthesis_lock(path, timeout=300):
    """One synthesis at a time: the CPU is shared with Hermes and a second request would only slow both."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as handle:
        deadline = time.time() + timeout
        while True:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError:
                if time.time() > deadline:
                    raise VoiceError("another synthesis is still running")
                time.sleep(0.05)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def _oral():
    spec = importlib.util.spec_from_file_location("shift_voice_oral", HERE / "shift-voice-oral.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# The say script gives the whole command 85 s. Two attempts of 25 s and the pause between them leave room for the lock and Piper.
GEMINI_TIMEOUT_S, GEMINI_RETRIES = 25, 1


def _load_gemini():
    """The adapter lives with the reels code. Repo layout (tests) has it next to this folder; the installed copy of this script is alone
    in $HERMES_HOME/scripts, so the bootstrap directory comes from SHIFT_BOOTSTRAP_DIR (default /opt/shift-hermes/bootstrap)."""
    near = HERE.parent / "reels" / "scripts" / "gemini_tts.py"
    path = near if near.exists() else Path(os.environ.get("SHIFT_BOOTSTRAP_DIR", "/opt/shift-hermes/bootstrap")) / "reels" / "scripts" / "gemini_tts.py"
    spec = importlib.util.spec_from_file_location("gemini_tts", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def gemini_synth(env_path=None, incident_log=None):
    """The Gemini synthesiser for the Telegram channel, only when MYCELIA_TELEGRAM_TTS_PROVIDER=gemini; otherwise None.
    The selector, the key and the voice id all come from the files named in docs/gemini-tts-config.md. An adapter that cannot be
    loaded is logged and the current voice answers: a missing file must never silence it."""
    try:
        module = _load_gemini()
    except Exception as error:
        _log_incident(incident_log, "telegram_conversational", f"the adapter could not be loaded ({type(error).__name__})", provider="gemini")
        return None
    if (module.telegram_provider(env_path) if env_path else module.telegram_provider()) != "gemini":
        return None

    def synth(text, output):
        try:
            return module.synthesize(text, output, module.load_config(), retries=GEMINI_RETRIES, timeout=GEMINI_TIMEOUT_S)
        except module.GeminiTtsError as error:
            raise VoiceError(str(error)) from None
    return synth


def _log_incident(path, profile, error, provider="zonos3"):
    if not path:
        return
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} provider={provider} profile={profile} error={str(error)[:300]!r}\n")


def _wav_seconds(path):
    with wave.open(str(path), "rb") as w:
        return w.getnframes() / w.getframerate()


def _post(config, body):
    req = urllib.request.Request(_base(config) + "/v2/generate", data=json.dumps(body).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=config["server"]["request_timeout_s"]) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        raise VoiceError(f"ZONOS3 returned {e.code}: {e.read().decode('utf-8', 'replace')[:200]}") from None
    except (urllib.error.URLError, OSError) as e:
        raise VoiceError(f"ZONOS3 is not reachable: {e}") from None


def synthesize(text, output, config, profile_name, alternative=False, fallback=None, incident_log=None,
               autostart=True, dictionary=None, gemini=None):
    """Write `output` (wav) and return {provider, audio_s, gen_s, text}. Raises VoiceError when no voice is available."""
    profile = load_profile(config, profile_name)
    spoken = text
    if profile.get("oral_adaptation"):
        oral = _oral()
        entries = dictionary if dictionary is not None else oral.load_dictionary(
            os.environ.get("SHIFT_MYCELIA_VOICE_DICTIONARY") or HERE / "shift-mycelia-voice-dictionary.tsv")
        spoken = oral.adapt(text, entries)
    if not spoken.strip():
        raise VoiceError("nothing to say after oral adaptation")
    output = Path(output)
    started = time.time()
    if gemini is not None and profile_name == "telegram_conversational":
        try:
            r = gemini(spoken, output)
            return {"provider": "gemini", "audio_s": r.get("audio_s"), "gen_s": time.time() - started, "text": spoken}
        except (VoiceError, OSError, wave.Error) as error:
            _log_incident(incident_log, profile_name, error, provider="gemini")
            if fallback is None:
                raise VoiceError(str(error)) from error
            fallback(spoken, output)
            return {"provider": "piper", "audio_s": None, "gen_s": time.time() - started, "text": spoken}
    try:
        embedding = Path(config["assets_dir"]) / config["embedding"]
        emb_b64 = base64.b64encode(embedding.read_bytes()).decode()
        if autostart:
            start_server(config)
        body = build_request(spoken, config, profile_name, emb_b64, alternative)
        _mark_used()
        output.write_bytes(_post(config, body))
        _mark_used()
        return {"provider": "zonos3", "audio_s": _wav_seconds(output), "gen_s": time.time() - started, "text": spoken}
    except (VoiceError, OSError, wave.Error) as error:
        _log_incident(incident_log, profile_name, error)
        if profile.get("fallback") == "piper" and fallback is not None:
            fallback(spoken, output)
            return {"provider": "piper", "audio_s": None, "gen_s": time.time() - started, "text": spoken}
        raise VoiceError(str(error)) from error


def sentence_timings(text, total_seconds):
    """Per-sentence start/end proportional to text length; the render engine refines them against the real audio."""
    sentences = [s.strip() for s in re.findall(r"[^.!?¡¿]*[¿¡]?[^.!?]*[.!?]+|[^.!?]+$", text) if s.strip()]
    sentences = [re.sub(r"^\s+", "", s) for s in sentences]
    weights = [max(len(re.findall(r"\w", s)), 1) for s in sentences]
    total_w, cursor, out = sum(weights), 0.0, []
    for s, w in zip(sentences, weights):
        end = cursor + total_seconds * w / total_w
        out.append({"text": s, "start": round(cursor, 3), "end": round(end, 3)})
        cursor = end
    if out:
        out[-1]["end"] = round(total_seconds, 3)
    return out


def _piper_fallback(text, output):
    tmp = Path(str(output) + ".piper.txt")
    tmp.write_text(text, encoding="utf-8")
    try:
        subprocess.run(["bash", str(HERMES_HOME / "scripts" / "shift-piper-say.sh"), str(tmp), str(output)],
                       check=True, timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        tmp.unlink(missing_ok=True)


def _encode(wav, output):
    output = Path(output)
    if output.suffix in (".ogg", ".opus"):
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), "-af", "loudnorm=I=-18:TP=-2",
                        "-ar", "24000", "-ac", "1", "-c:a", "libopus", "-b:a", "56k", str(output)], check=True)
    elif output.suffix != ".wav":
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(wav), str(output)], check=True)


def main(argv):
    ap = argparse.ArgumentParser(prog="shift-mycelia-voice")
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("say", "synth"):
        p = sub.add_parser(name)
        p.add_argument("profile")
        p.add_argument("input")
        p.add_argument("output")
        p.add_argument("--alternative", action="store_true")
        p.add_argument("--timings")
    sub.add_parser("health")
    sub.add_parser("stop")
    sub.add_parser("watchdog")
    args = ap.parse_args(argv)
    config = load_config()
    if args.cmd == "health":
        ok = server_healthy(config)
        print("up" if ok else "down")
        return 0 if ok else 1
    if args.cmd == "stop":
        stop_server()
        return 0
    if args.cmd == "watchdog":
        watchdog(config)
        return 0
    text = Path(args.input).read_text(encoding="utf-8")
    out = Path(args.output)
    wav = out if out.suffix == ".wav" else out.with_suffix(".tmp.wav")
    try:
        with synthesis_lock(STATE_DIR / "synthesis.lock"):
            result = synthesize(text, wav, config, args.profile, args.alternative,
                                fallback=_piper_fallback if args.cmd == "say" else None,
                                incident_log=STATE_DIR / "incidents.log",
                                gemini=gemini_synth(incident_log=STATE_DIR / "incidents.log") if args.cmd == "say" else None)
        if wav != out:
            _encode(wav, out)
    except VoiceError as e:
        print(f"voice error: {e}", file=sys.stderr)
        return 3
    finally:
        if wav != out:
            wav.unlink(missing_ok=True)
    if args.timings and result["audio_s"]:
        Path(args.timings).write_text(json.dumps(sentence_timings(result["text"], result["audio_s"]), ensure_ascii=False, indent=1))
    print(json.dumps({k: v for k, v in result.items() if k != "text"}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
