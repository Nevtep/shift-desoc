#!/usr/bin/env python3
"""Isolated, on-demand Qwen3 narrator for reels (approved sample D, configuration narrative-D v1).

The model is never resident. Each narration starts one generator process (generate_d.py) that:
  - runs alone: a file lock allows one narration at a time, and the ZONOS3 server is stopped first;
  - is capped: low priority, pinned to some CPUs, a timeout, and a memory watchdog that kills only that process;
  - is always released: the process group is killed and the lock freed whatever happens;
  - never changes the voice on failure: it raises NarratorError (the reel becomes needs_human), never another voice.

    qwen_narrator.py say <input.txt> <output.wav>     narrate a text with narrative-D
    qwen_narrator.py check                            verify the reference, the approved sample and the environment
"""
import fcntl
import json
import os
import re
import signal
import subprocess
import sys
import time
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
# the configuration travels with the code: <reels>/voice in an installed runtime, hermes-bootstrap/voice in the repo
_CONFIG_NEXT_TO_CODE = HERE.parent / "voice" / "narrator-D.json"
CONFIG_PATH = Path(os.environ.get("SHIFT_NARRATOR_CONFIG", _CONFIG_NEXT_TO_CODE if _CONFIG_NEXT_TO_CODE.is_file()
                                  else HERE.parents[1] / "voice" / "narrator-D.json"))


class NarratorError(RuntimeError):
    pass


def load_config(path=None):
    p = Path(path or CONFIG_PATH)
    c = json.loads(p.read_text(encoding="utf-8"))
    c["_path"] = str(p)
    return c


def sentence_lines(text):
    """One sentence per line, exactly as sample D was generated. An ellipsis stays inside its sentence."""
    text = re.sub(r"\s+", " ", text).strip()
    out, start = [], 0
    for m in re.finditer(r"[.!?]+(?=\s|$)", text):
        if m.group(0) == "..." or (m.group(0).startswith("...") and len(m.group(0)) == 3):
            continue
        out.append(text[start:m.end()].strip())
        start = m.end()
    if text[start:].strip():
        out.append(text[start:].strip())
    return out


def _sha256(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def verify_assets(c):
    """The reference and its text must be the ones the approved sample was made with."""
    for label, path, want in (("reference", c["reference"]["path"], c["reference"]["sha256"]),
                              ("reference text", c["reference"]["ref_text_file"], c["reference"]["ref_text_sha256"])):
        if not Path(path).is_file():
            raise NarratorError(f"{label} not found at {path}")
        if _sha256(path) != want:
            raise NarratorError(f"{label} sha256 does not match narrative-D ({path})")
    py = c["environment"]["python"]
    if not os.access(py, os.X_OK):
        raise NarratorError(f"qwen3 python environment not found at {py}")
    return True


def local_model_path(c):
    """The weights come from the local Hugging Face cache snapshot, so a run never needs the network."""
    org, name = c["model"].split("/")
    base = Path(c["environment"]["hf_home"]) / "hub" / f"models--{org}--{name}"
    ref = base / "refs" / "main"
    snaps = base / "snapshots"
    if ref.is_file() and (snaps / ref.read_text().strip()).is_dir():
        return snaps / ref.read_text().strip()
    found = sorted(snaps.iterdir()) if snaps.is_dir() else []
    if len(found) == 1:
        return found[0]
    raise NarratorError(f"model {c['model']} is not in the local cache at {base}")


def build_command(c, text_path, out):
    r, e = c["runner"], c["environment"]
    return ["nice", "-n", str(r["nice"]), "taskset", "-c", r["cpus"], e["python"], str(HERE / "generate_d.py"),
            "--config", c["_path"], "--model", str(local_model_path(c)), "--text", str(text_path), "--out", str(out),
            "--seed", str(c["generation"]["seed"]), "--threads", str(r["threads"])]


def available_mb():
    for line in Path("/proc/meminfo").read_text().splitlines():
        if line.startswith("MemAvailable:"):
            return int(line.split()[1]) // 1024
    return 0


def _rss_mb(pid):
    try:
        return int(Path(f"/proc/{pid}/statm").read_text().split()[1]) * os.sysconf("SC_PAGE_SIZE") // (1 << 20)
    except Exception:
        return 0


def _log(c, message):
    try:
        p = Path(c["runner"]["log_path"]); p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} narrative-D {message}\n")
    except OSError:
        pass


def _acquire(c):
    r = c["runner"]
    Path(r["lock_path"]).parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(r["lock_path"], os.O_CREAT | os.O_RDWR, 0o644)
    deadline = time.time() + r["lock_wait_s"]
    while True:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
        except OSError:
            if time.time() >= deadline:
                os.close(fd)
                raise NarratorError("another narration is running (narrator busy); try again when it finishes")
            time.sleep(0.2)


def _kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    try:
        proc.wait(timeout=10)
    except Exception:
        pass


def _load_voice():
    """The Telegram voice module, or None when it is not installed (nothing to stop then)."""
    import importlib.util
    path = HERE.parents[1] / "scripts" / "shift-mycelia-voice.py"
    if not path.exists():
        return None
    s_ = importlib.util.spec_from_file_location("mycelia_voice", path)
    m = importlib.util.module_from_spec(s_)
    s_.loader.exec_module(m)
    return m


def stop_zonos(load=_load_voice, wait_s=120, poll_s=1.0):
    """Stop the ZONOS3 server so the two models are never resident together, but never while a Telegram reply is
    being synthesised: wait for the synthesis lock, and refuse to start if it does not end."""
    voice = load()
    if voice is None:
        return
    lock = voice.STATE_DIR / "synthesis.lock"
    deadline = time.time() + wait_s
    while voice.synthesis_running(lock):
        if time.time() >= deadline:
            raise NarratorError(f"the Telegram voice is still synthesising after {wait_s} s; not stopping it, try again later")
        time.sleep(poll_s)
    voice.stop_server()


_stop_zonos = stop_zonos


def _wav_seconds(path):
    with wave.open(str(path)) as w:
        return w.getnframes() / w.getframerate()


def synthesize(text, output, c, command=None, available_mb=available_mb, verify=True, stop_zonos=stop_zonos):
    """Write `output` (wav) with the approved narrative-D voice. Raises NarratorError on any problem; never substitutes."""
    output = Path(output)
    r = c["runner"]
    lines = sentence_lines(text)
    if not lines:
        raise NarratorError("the text to narrate is empty")
    if verify:
        verify_assets(c)
        local_model_path(c)
    fd = _acquire(c)
    proc = None
    started = time.time()
    try:
        try:
            stop_zonos()
        except NarratorError:
            raise
        except Exception as e:                       # a server that will not stop is caught by the memory check below
            _log(c, f"zonos stop failed: {e}")
        free = available_mb()
        if free < r["min_available_mb"]:
            raise NarratorError(f"not enough free memory to start ({free} MB available, {r['min_available_mb']} MB needed)")
        output.parent.mkdir(parents=True, exist_ok=True)
        tmp_text = output.with_suffix(".lines.txt")
        tmp_text.write_text("\n".join(lines), encoding="utf-8")
        tmp_out = output.with_suffix(".part.wav")
        tmp_out.unlink(missing_ok=True)
        cmd = (command or build_command)(c, tmp_text, tmp_out)
        env = dict(os.environ, HF_HOME=c["environment"]["hf_home"], HF_HUB_OFFLINE="1", TOKENIZERS_PARALLELISM="false")
        log = open(r["log_path"], "ab") if Path(r["log_path"]).parent.exists() else subprocess.DEVNULL
        try:
            proc = subprocess.Popen(cmd, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        finally:
            if log is not subprocess.DEVNULL:
                log.close()
        deadline = started + r["timeout_s"]
        while True:
            try:
                code = proc.wait(timeout=max(0.05, min(r["poll_s"], deadline - time.time())))
                break
            except subprocess.TimeoutExpired:
                pass
            if time.time() >= deadline:
                _kill_group(proc); _log(c, "timeout")
                raise NarratorError(f"timeout after {r['timeout_s']} s; the narration process was stopped")
            rss, free = _rss_mb(proc.pid), available_mb()
            if rss > r["max_rss_mb"] or free < r["min_free_during_mb"]:
                _kill_group(proc); _log(c, f"memory kill rss={rss} available={free}")
                raise NarratorError(f"memory limit reached (process {rss} MB, {free} MB free); the narration process was stopped")
        if code != 0:
            _log(c, f"exit {code}")
            raise NarratorError(f"the narration process failed (exit {code}); see {r['log_path']}")
        if not tmp_out.exists() or tmp_out.stat().st_size < 1000:
            raise NarratorError("the narration process wrote no audio")
        os.replace(tmp_out, output)
        tmp_text.unlink(missing_ok=True)
        secs = _wav_seconds(output)
        _log(c, f"ok audio_s={secs:.1f} gen_s={time.time() - started:.1f}")
        return {"provider": "qwen3", "profile": c["id"], "version": c["version"], "audio_s": secs,
                "gen_s": round(time.time() - started, 1), "lines": lines, "text": "\n".join(lines)}
    finally:
        if proc is not None and proc.poll() is None:
            _kill_group(proc)
        output.with_suffix(".lines.txt").unlink(missing_ok=True)
        if not output.exists():
            output.with_suffix(".part.wav").unlink(missing_ok=True)
        fcntl.flock(fd, fcntl.LOCK_UN); os.close(fd)


def main(argv):
    if argv and argv[0] == "check":
        c = load_config()
        verify_assets(c)
        ok = _sha256(c["approved_sample"]["path"]) == c["approved_sample"]["sha256"]
        print(json.dumps({"id": c["id"], "version": c["version"], "assets": "ok", "approved_sample": "ok" if ok else "DIFFERS"}))
        return 0 if ok else 1
    if len(argv) == 3 and argv[0] == "say":
        c = load_config()
        try:
            r = synthesize(Path(argv[1]).read_text(encoding="utf-8"), argv[2], c)
        except NarratorError as e:
            print(f"needs_human: {e}", file=sys.stderr)
            return 2
        print(json.dumps({k: r[k] for k in ("provider", "profile", "audio_s", "gen_s")}))
        return 0
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
