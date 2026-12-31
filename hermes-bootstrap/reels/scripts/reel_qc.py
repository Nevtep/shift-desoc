#!/usr/bin/env python3
"""Quality gate for a narrated reel. One verdict, every check named.

Checks: text integrity (what the voice said against the script), international Spanish, vocal identity against the
approved reference, subtitle synchronisation, mix (not silent, not clipped, no dead air, a real fade-out at the end),
provenance of the narration (Qwen3 narrative-D, never another voice) and the official logo.

Technical metrics never replace listening: a green report still sets human_review_required, because naturalness,
intention and emotion are judged by a person. Any failed check ends the reel as needs_human.

    reel_qc.py <reel_dir> --spec <spec.json> [--reference ref.wav]       exit 0 all green, 3 needs_human
"""
import argparse
import array
import difflib
import json
import math
import re
import subprocess
import sys
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
MAX_WER = 0.10                  # words missing or wrong, as a share of the script
IDENTITY_FLOOR = 0.85           # ECAPA cosine against the reference; narrative-D measures 0.92 to 0.95
MAX_CUE_CHARS = 42
START_TOLERANCE_S = 0.5
END_TOLERANCE_S = 0.8
DEAD_DB = -65.0                 # a window this quiet is silence
MAX_DEAD_S = 0.5
CLIP_PEAK = 0.99
FADE_DROP_DB = 6.0              # the last half second must sit at least this far under the body of the mix
MIN_BODY_DB = -40.0
NOTE = "Technical metrics do not replace the human evaluation of naturalness, intention and emotion; the owner listens before anything is published."


def _norm(word):
    word = unicodedata.normalize("NFD", word.lower())
    word = "".join(c for c in word if not unicodedata.combining(c))
    return re.sub(r"[^\w]", "", word)


def _words(text):
    return [w for w in (_norm(x) for x in re.findall(r"\w+", text)) if w]


def _ts(seconds):
    ms = int(round(seconds * 1000))
    return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"


def _parse_ts(value):
    h, m, rest = value.strip().split(":")
    s, ms = rest.split(",")
    return int(h) * 3600 + int(m) * 60 + int(s) + int(ms) / 1000


# ---------------------------------------------------------------- text
def check_transcript(text, heard):
    """The words a control transcription heard against the words of the script."""
    script = _words(text)
    got = [w for w in (_norm(h[0]) for h in heard) if w]
    if not got:
        return {"ok": False, "wer": 1.0, "missing": script, "problems": ["nothing was recognised in the narration"]}
    blocks = difflib.SequenceMatcher(None, script, got, autojunk=False).get_matching_blocks()
    matched_script = set()
    for b in blocks:
        matched_script.update(range(b.a, b.a + b.size))
    matched = len(matched_script)
    errors = max(len(script) - matched, len(got) - matched)
    wer = round(errors / max(len(script), 1), 3)
    missing = [script[i] for i in range(len(script)) if i not in matched_script]
    problems = [] if wer <= MAX_WER else [f"the transcription differs from the script in {wer:.0%} of the words"]
    return {"ok": not problems, "wer": wer, "missing": missing, "problems": problems}


def check_language(text):
    """International Spanish with tuteo: the same rule make_reel.py enforces on every narration."""
    sys.path.insert(0, str(HERE))
    import make_reel
    found = [m.group(0) for m in re.finditer(r"(?<!\w)(" + make_reel._REGIONAL + r")(?!\w)", text, re.I)]
    return {"ok": not found, "found": found, "problems": [f"voseo or regionalism: {f!r}" for f in found]}


# ---------------------------------------------------------------- subtitles
def parse_srt(srt):
    cues = []
    for block in re.split(r"\n\s*\n", srt.strip()):
        lines = [x for x in block.splitlines() if x.strip()]
        if len(lines) < 3 or "-->" not in lines[1]:
            continue
        a, b = lines[1].split("-->")
        cues.append({"start": _parse_ts(a), "end": _parse_ts(b), "lines": lines[2:], "text": " ".join(lines[2:])})
    return cues


OUT_OF_ORDER_PENALTY = 50.0     # a cue that goes back to an earlier sentence is possible but never preferred


def _match_cues(cues, sentences, lead_s):
    """Which sentence each cue belongs to: the best monotone assignment, never a per-cue guess.

    Text decides first (the share of the cue's words found in the sentence, then how much of the sentence the cue covers),
    order second (cues follow the script, so a cue cannot sit on an earlier sentence than the cue before it), and time only
    breaks a remaining tie (distance of the cue to the sentence window). A cue that is simply late or early is still matched
    to its text, so the tolerances in check_subtitles still catch it. Returns a list with a sentence index or None per cue."""
    sent_words = [set(_words(s["text"])) for s in sentences]
    cue_words = [set(_words(c["text"])) for c in cues]

    def score(i, j):
        shared = len(cue_words[i] & sent_words[j])
        if not shared:
            return None
        c, sw = cues[i], sentences[j]
        lo, hi = sw["start"] + lead_s, sw["end"] + lead_s
        gap = max(lo - c["end"], c["start"] - hi, 0.0)
        return 1000.0 * shared / len(cue_words[i]) + 10.0 * shared / len(sent_words[j]) - min(gap, 100.0) * 0.01

    usable = [i for i in range(len(cues)) if any(score(i, j) is not None for j in range(len(sentences)))]
    out = [None] * len(cues)
    if not usable:
        return out
    m = len(sentences)
    best, back = [], []
    for n, i in enumerate(usable):
        row, brow = [None] * m, [None] * m
        for j in range(m):
            sc = score(i, j)
            if sc is None:
                continue
            if n == 0:
                row[j] = sc
                continue
            prev, arg = None, None
            for k in range(m):
                if best[-1][k] is None:
                    continue
                v = best[-1][k] - (OUT_OF_ORDER_PENALTY if k > j else 0.0)
                if prev is None or v > prev:     # first wins on equality: ties go to the earlier sentence, as before
                    prev, arg = v, k
            if prev is not None:
                row[j], brow[j] = prev + sc, arg
        best.append(row)
        back.append(brow)
    j = max((k for k in range(m) if best[-1][k] is not None), key=lambda k: best[-1][k], default=None)
    for n in range(len(usable) - 1, -1, -1):
        out[usable[n]] = j
        j = back[n][j] if n else None
    return out


def check_subtitles(srt, sentences, lead_s, audio_s):
    """Every cue sits on the sentence it belongs to, none overlaps another, none is too long, every sentence has a cue."""
    cues = parse_srt(srt)
    problems = []
    if not cues:
        return {"ok": False, "problems": ["no subtitle cues"], "cues": 0}
    covered = set()
    prev_end = -1.0
    match = _match_cues(cues, sentences, lead_s)
    for n, c in enumerate(cues, 1):
        if c["start"] < prev_end - 0.01:
            problems.append(f"cue {n} overlaps the previous one")
        prev_end = c["end"]
        if any(len(line) > MAX_CUE_CHARS for line in c["lines"]):
            problems.append(f"cue {n} has a line over {MAX_CUE_CHARS} characters")
        best = match[n - 1]
        if best is None:
            problems.append(f"cue {n} does not belong to any sentence of the script")
            continue
        covered.add(best)
        s = sentences[best]
        if c["start"] < s["start"] + lead_s - START_TOLERANCE_S or c["end"] > s["end"] + lead_s + END_TOLERANCE_S:
            problems.append(f"cue {n} is out of sync with its sentence ({c['start']:.2f}-{c['end']:.2f} against {s['start'] + lead_s:.2f}-{s['end'] + lead_s:.2f})")
    for i in range(len(sentences)):
        if i not in covered:
            problems.append(f"sentence {i + 1} has no subtitle")
    if cues[-1]["end"] > audio_s + lead_s + 1.0:
        problems.append("the last cue runs past the narration")
    return {"ok": not problems, "problems": problems, "cues": len(cues)}


# ---------------------------------------------------------------- mix
def _decode(video, rate=16000):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(video), "-vn", "-ac", "1", "-ar", str(rate), "-f", "s16le", "-"],
                       capture_output=True)
    if r.returncode != 0 or not r.stdout:
        return None
    a = array.array("h")
    a.frombytes(r.stdout[: len(r.stdout) // 2 * 2])
    return a


def _window_db(samples, rate=16000, win_s=0.1):
    n = int(rate * win_s)
    out = []
    for i in range(0, len(samples) - n + 1, n):
        chunk = samples[i:i + n]
        ms = sum(x * x for x in chunk) / n
        out.append(-120.0 if ms <= 0 else max(-120.0, 10 * math.log10(ms / (32768.0 ** 2))))
    return out


def check_mix(video):
    """The audio of the finished video: present, not clipped, no dead air, and a real fade-out at the end."""
    samples = _decode(video)
    if not samples:
        return {"ok": False, "problems": ["the video has no audio"]}
    problems = []
    peak = max(max(samples), -min(samples)) / 32768.0
    if peak >= CLIP_PEAK:
        problems.append(f"the mix is clipped (peak {peak:.3f})")
    db = _window_db(samples)
    run = longest = 0
    longest_at = 0.0
    for i, v in enumerate(db):
        run = run + 1 if v < DEAD_DB else 0
        if run > longest:
            longest, longest_at = run, (i - run + 1) * 0.1
    if longest * 0.1 >= MAX_DEAD_S:
        problems.append(f"silence of {longest * 0.1:.1f} s starting at {longest_at:.1f} s (the sound is cut)")
    body = sorted(db)[len(db) // 2]
    tail = sum(db[-5:]) / min(len(db), 5)
    if body < MIN_BODY_DB:
        problems.append(f"the mix is too quiet (median {body:.1f} dB)")
    if not problems and tail > body - FADE_DROP_DB:
        problems.append(f"the audio ends abruptly: the last 0.5 s is {tail:.1f} dB against {body:.1f} dB in the body, no fade-out")
    return {"ok": not problems, "problems": problems, "peak": round(peak, 3), "median_db": round(body, 1), "tail_db": round(tail, 1),
            "longest_silence_s": round(longest * 0.1, 1)}


# ---------------------------------------------------------------- identity and provenance
def ecapa_similarity(reference, wav, spk_dir=None):
    """Cosine of ECAPA embeddings, with the speaker-verification environment kept in the voice lab."""
    import os
    sys.path.insert(0, str(HERE))
    import reels_env
    spk_dir = spk_dir or str(reels_env.paths().spk_dir)
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV")}   # its own environment
    r = subprocess.run([f"{spk_dir}/.venv-spk/bin/python", f"{spk_dir}/spk.py", "pair", str(reference), str(wav)],
                       capture_output=True, text=True, timeout=300, env=env)
    m = re.search(r"PAIR .*: (-?[\d.]+)", r.stdout)
    if not m:
        raise RuntimeError((r.stderr or r.stdout)[-200:])
    return float(m.group(1))


def check_identity(measure, reference, wav, floor=IDENTITY_FLOOR):
    try:
        sim = float(measure(reference, wav))
    except Exception as e:      # an unavailable measure is reported, never passed
        return {"ok": False, "similarity": None, "problems": [f"identity measure unavailable: {e}"]}
    ok = sim >= floor
    return {"ok": ok, "similarity": round(sim, 3), "floor": floor,
            "problems": [] if ok else [f"vocal identity {sim:.3f} is under {floor}"]}


def check_provenance(state, expected_provider, expected_profile):
    """The narration must come from the approved engine AND the approved configuration, nothing else."""
    if state.get("status") != "ok":
        return {"ok": False, "problems": [f"narration status is {state.get('status')!r}, not 'ok'"]}
    if state.get("provider") != expected_provider:
        return {"ok": False, "problems": [f"provider {state.get('provider')!r} is not {expected_provider!r}; reels never use another voice"]}
    if state.get("profile") != expected_profile:
        return {"ok": False, "problems": [f"profile {state.get('profile')!r} is not {expected_profile!r}; reels use only the approved configuration"]}
    return {"ok": True, "problems": [], "provider": state["provider"], "profile": state["profile"]}


def check_provenance_for(state, wav_sha256):
    """Provenance by provider: Qwen3 keeps its original rules; Gemini must be complete, honest and tied to the exact file."""
    sys.path.insert(0, str(HERE))
    import narration
    provider = state.get("provider")
    if provider == "gemini":
        if state.get("status") != "ok":
            return {"ok": False, "problems": [f"narration status is {state.get('status')!r}, not 'ok'"]}
        problems = []
        if state.get("profile") != narration.PROVIDERS["gemini"]:
            problems.append(f"profile {state.get('profile')!r} is not {narration.PROVIDERS['gemini']!r}")
        if state.get("origin") not in narration.GEMINI_ORIGINS:
            problems.append(f"origin {state.get('origin')!r} is not one of {narration.GEMINI_ORIGINS}")
        if state.get("model") != narration.GEMINI_MODEL:
            problems.append(f"model {state.get('model')!r} is not {narration.GEMINI_MODEL!r}")
        if not (state.get("voice_label") or "").strip():
            problems.append("the voice label is empty")
        if state.get("source_sha256") != wav_sha256:
            problems.append("the narration file is not the one the provenance was recorded for")
        if problems:
            return {"ok": False, "problems": problems}
        return {"ok": True, "problems": [], "provider": "gemini", "profile": state["profile"], "origin": state["origin"],
                "model": state["model"], "voice_label": state["voice_label"]}
    return check_provenance(state, narration.EXPECTED_PROVIDER, narration.PROFILE)


def check_identity_gemini(measure, reference, wav, floor=IDENTITY_FLOOR):
    """Identity of a Gemini narration. The reference of Mycelia Soul is the delivered take itself: when the narration IS
    that file the check says so; any other file is measured against it with the same floor."""
    try:
        same = Path(reference).read_bytes() == Path(wav).read_bytes()
    except OSError as e:
        return {"ok": False, "similarity": None, "problems": [f"reference unreadable: {e}"]}
    if same:
        return {"ok": True, "similarity": 1.0, "floor": floor, "method": "same_file", "problems": []}
    r = check_identity(measure, reference, wav, floor)
    r["method"] = "ecapa"
    return r


def check_duration(video_s, audio_s, logo_s=None, low=40.0, high=60.0, tolerance=0.4):
    """A reel lasts 40 to 60 s and its video is the narration, its lead and tail, and the closing with the logo."""
    sys.path.insert(0, str(HERE))
    import logo_check
    import narration
    expected = audio_s + narration.LEAD_S + narration.TAIL_S + (logo_check.DEFAULT_LOGO_S if logo_s is None else logo_s)
    problems = []
    if not low <= video_s <= high:
        problems.append(f"the reel lasts {video_s:.1f} s, outside {low:.0f} to {high:.0f} s")
    if abs(video_s - expected) > tolerance:
        problems.append(f"the video ({video_s:.1f} s) does not follow the narration ({audio_s:.1f} s): {expected:.1f} s were expected")
    return {"ok": not problems, "problems": problems, "video_s": round(video_s, 2), "audio_s": round(audio_s, 2)}


def check_logo(video, logo_dir=None):
    sys.path.insert(0, str(HERE))
    import logo_check
    report = logo_check.check_video(str(video), str(Path(logo_dir or HERE.parent / "public" / "brand") / logo_check.LOGO_FILE))
    return {"ok": bool(report.get("ok")), "problems": [] if report.get("ok") else ["the official Shift logo is not at the end"],
            "score": report.get("score")}


# ---------------------------------------------------------------- verdict
def summarise(checks):
    failed = [k for k, v in checks.items() if not v.get("ok")]
    ok = not failed
    return {"ok": ok, "status": "ok" if ok else "needs_human", "failed": failed, "checks": checks,
            "human_review_required": True, "note": NOTE}


def narrator_config():
    """The narrator configuration, resolved by qwen_narrator.load_config(): next to the code in an installed runtime
    (<data>/shift-reels/voice), in hermes-bootstrap/voice in a checkout, or SHIFT_NARRATOR_CONFIG. No path is built here."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("qwen_narrator", HERE / "qwen_narrator.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.load_config()


def video_seconds(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True).stdout.strip()
    return float(out)


def run(reel_dir, spec, reference=None, measure=ecapa_similarity, recognise_words=None):
    sys.path.insert(0, str(HERE))
    import narration
    reel_dir = Path(reel_dir)
    text = narration.full_text(spec)
    state = json.loads((reel_dir / "narration.json").read_text(encoding="utf-8"))
    timings = json.loads((reel_dir / "timings.json").read_text(encoding="utf-8"))
    wav = reel_dir / "narration.wav"
    video = reel_dir / "reel.mp4"
    heard = (recognise_words or narration.recognise)(wav)
    gemini = state.get("provider") == "gemini"
    if gemini:
        # Mycelia Soul: its reference is the delivered take, never the Qwen3 narrator configuration.
        ref = reference or wav
        provenance = check_provenance_for(state, _sha256(wav))
        identity = check_identity_gemini(measure, ref, wav)
    else:
        ref = reference or narrator_config()["reference"]["path"]
        provenance = check_provenance_for(state, "")
        identity = check_identity(measure, ref, wav)
    checks = {
        "provenance": provenance,
        "language": check_language(text),
        "transcript": check_transcript(text, heard),
        "identity": identity,
        "subtitles": check_subtitles((reel_dir / "subtitles.srt").read_text(encoding="utf-8"), timings["sentences"], narration.LEAD_S, timings["audio_s"]),
        "mix": check_mix(video),
        "logo": check_logo(video),
    }
    if gemini:
        checks["duration"] = check_duration(video_seconds(video), timings["audio_s"], spec.get("logoSec"))
    return summarise(checks)


def _sha256(path):
    import hashlib
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main(argv):
    ap = argparse.ArgumentParser(prog="reel_qc")
    ap.add_argument("reel_dir")
    ap.add_argument("--spec", required=True)
    ap.add_argument("--reference")
    a = ap.parse_args(argv)
    spec = json.loads(Path(a.spec).read_text(encoding="utf-8"))
    report = run(a.reel_dir, spec, reference=a.reference)
    (Path(a.reel_dir) / "qc.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("ok", "status", "failed", "human_review_required")}, ensure_ascii=False))
    for name, c in report["checks"].items():
        print(f"  {'ok  ' if c['ok'] else 'FAIL'} {name} {c.get('problems') or ''}")
    return 0 if report["ok"] else 3


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
