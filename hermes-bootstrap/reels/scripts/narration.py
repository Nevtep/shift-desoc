#!/usr/bin/env python3
"""Narration for Shift reels: voice, scene timing, subtitles and music ducking.

Flow: the spec's `narration` text -> ONE continuous synthesis with the reels_narrative profile (identity C, C-Z4)
-> narration.wav + per-sentence timings -> scene durations that follow the real audio -> subtitles (srt) -> the
final mix, with the music ducked under the voice.

If the voice cannot be produced, or it is not the ZONOS3 voice, the reel is marked `needs_human` and nothing is
rendered with another voice.

Usage:
  narration.py narrate <spec.json> <out_dir>      writes narration.wav, timings.json, subtitles.srt, narration.json
  narration.py mix <video.mp4> <narration.wav> <music> <out.mp4> [--music-start S] [--lead S]
"""
import argparse
import json
import math
import re
import subprocess
import sys
import time
import wave
from pathlib import Path

LEAD_S = 0.5            # silence before the first word
TAIL_S = 0.8            # breathing room after the last one
MIN_SCENE_S = 2.2
MAX_TOTAL_S = 80.0      # same ceiling the spec validator enforces
SCENE_PAUSE_S = 0.35    # pause the voice leaves between scenes
EXPECTED_PROVIDER = "zonos3"
PROFILE = "reels_narrative"
BANNED_DASHES = ("\u2014", "\u2013")


class NarrationError(RuntimeError):
    pass


def script_parts(spec):
    n = spec.get("narration")
    if not n:
        return None
    parts = [{"scene": "intro", "text": n["intro"]}]
    parts += [{"scene": f"step{i}", "text": t} for i, t in enumerate(n["steps"])]
    parts.append({"scene": "outro", "text": n["outro"]})
    return parts


def full_text(spec):
    return " ".join(p["text"].strip() for p in script_parts(spec))


def _weight(text):
    return max(len(re.findall(r"\w", text)), 1)


def scene_timings(spec, audio_s):
    """Duration of each scene so that the picture follows the real narration."""
    parts = script_parts(spec)
    total = audio_s + LEAD_S + TAIL_S
    if total > MAX_TOTAL_S:
        raise NarrationError(f"narration of {audio_s:.1f} s makes a {total:.1f} s reel; the limit is {MAX_TOTAL_S:.0f} s")
    weights = [_weight(p["text"]) for p in parts]
    spare = total - MIN_SCENE_S * len(parts)
    if spare < 0:
        raise NarrationError(f"narration of {audio_s:.1f} s is too short for {len(parts)} scenes of at least {MIN_SCENE_S} s")
    durs = [MIN_SCENE_S + spare * w / sum(weights) for w in weights]
    out, cursor = [], 0.0
    for p, d in zip(parts, durs):
        out.append({"scene": p["scene"], "start": round(cursor, 3), "dur": round(max(d, 0.1), 3)})
        cursor += d
    return out


def apply_timings(spec, timings):
    spec["intro"]["durationSec"] = timings[0]["dur"]
    for i, step in enumerate(spec["steps"]):
        step["durationSec"] = timings[1 + i]["dur"]
    spec["outro"]["durationSec"] = timings[-1]["dur"]
    spec["narration_timings"] = timings
    return spec


def _ts(seconds):
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def split_cue(sentence, max_chars=42):
    """Cut a long sentence into readable cues, timed in proportion to their length."""
    words, lines, cur = sentence["text"].split(), [], ""
    for w in words:
        if cur and len(cur) + 1 + len(w) > max_chars:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    if cur:
        lines.append(cur)
    if len(lines) <= 1:
        return [dict(sentence)]
    total, span, cursor, cues = sum(_weight(x) for x in lines), sentence["end"] - sentence["start"], sentence["start"], []
    for i, line in enumerate(lines):
        end = sentence["end"] if i == len(lines) - 1 else cursor + span * _weight(line) / total
        cues.append({"text": line, "start": round(cursor, 3), "end": round(end, 3)})
        cursor = end
    return cues


def to_srt(sentences, offset_s=0.0, max_chars=42):
    cues = [c for s in sentences for c in split_cue(s, max_chars)]
    blocks = []
    for i, c in enumerate(cues, 1):
        text = c["text"]
        for d in BANNED_DASHES:
            text = text.replace(d, ",")
        blocks.append(f"{i}\n{_ts(c['start'] + offset_s)} --> {_ts(c['end'] + offset_s)}\n{text}\n")
    return "\n".join(blocks)


def mix_filter(music_lufs=-26.0, duration_s=30.0, voice_lufs=-16.0):
    """Voice first, music ducked under it by side-chain compression, both normalised."""
    return (f"[1:a]loudnorm=I={voice_lufs}:TP=-2:LRA=7,asplit=2[voice][sc];"
            f"[2:a]atrim=duration={duration_s:.2f},asetpts=PTS-STARTPTS,loudnorm=I={music_lufs}:TP=-2:LRA=7,"
            f"afade=t=in:st=0:d=1.2,afade=t=out:st={max(duration_s - 2.5, 0):.2f}:d=2.5[bed];"
            f"[bed][sc]sidechaincompress=threshold=0.04:ratio=8:attack=20:release=500[ducked];"
            f"[voice][ducked]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]")


def _duration(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True).stdout.strip()
    return float(out)


def mix(video, voice, music, out, music_start=0.0, lead_s=LEAD_S):
    dur = _duration(video)
    delayed = f"adelay={int(lead_s * 1000)}:all=1"
    graph = mix_filter(duration_s=dur).replace("[1:a]", f"[1:a]{delayed},", 1)
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(video), "-i", str(voice),
           "-ss", str(music_start), "-i", str(music), "-filter_complex", graph, "-map", "0:v", "-map", "[a]",
           "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-shortest", "-movflags", "+faststart", str(out)]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise NarrationError(f"mix failed: {r.stderr[-300:]}")


def check_audio(path, expected_s):
    """Cheap quality gate: not silent, not clipped, long enough for its text, no long dead air."""
    with wave.open(str(path), "rb") as w:
        rate, n = w.getframerate(), w.getnframes()
        raw = w.readframes(n)
    samples = memoryview(raw).cast("h")
    seconds = n / rate
    peak = max((abs(s) for s in samples), default=0) / 32768
    rms = math.sqrt(sum(s * s for s in samples) / max(len(samples), 1)) / 32768
    problems = []
    if peak < 0.02 or rms < 0.005:
        problems.append("audio is silent")
    if peak > 0.999:
        problems.append("audio is clipped")
    if seconds < expected_s * 0.6:
        problems.append(f"audio is {seconds:.1f} s, much shorter than the expected {expected_s:.1f} s")
    return {"ok": not problems, "problems": problems, "audio_s": round(seconds, 2), "peak": round(peak, 3), "rms": round(rms, 4)}


def _expected_seconds(text):
    return len(re.findall(r"\w+", text)) / 2.6     # about 2.6 words a second at the narrative pace


def _write_state(state_path, payload):
    if state_path:
        Path(state_path).write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")


def default_synthesize(text, out, profile):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
    import importlib.util
    path = Path(__file__).resolve().parents[2] / "scripts" / "shift-mycelia-voice.py"
    s = importlib.util.spec_from_file_location("mycelia_voice", path)
    mod = importlib.util.module_from_spec(s)
    s.loader.exec_module(mod)
    config = mod.load_config()
    with mod.synthesis_lock(mod.STATE_DIR / "synthesis.lock", timeout=900):
        return mod.synthesize(text, out, config, profile)


def narrate(spec, out_dir, synthesize=default_synthesize, state_path=None):
    """Produce narration.wav, timings.json and subtitles.srt, or mark the reel needs_human. Never a substitute voice."""
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    base = {"slug": spec.get("slug"), "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    try:
        text = full_text(spec)
        wav = out_dir / "narration.wav"
        result = synthesize(text, wav, PROFILE)
        if result.get("provider") != EXPECTED_PROVIDER:
            wav.unlink(missing_ok=True)
            raise NarrationError(f"provider {result.get('provider')!r} is not {EXPECTED_PROVIDER!r}; reels never use another voice")
        qc = check_audio(wav, _expected_seconds(text))
        if not qc["ok"]:
            wav.unlink(missing_ok=True)
            raise NarrationError("audio quality check failed: " + "; ".join(qc["problems"]))
        audio_s = qc["audio_s"]
        timings = scene_timings(spec, audio_s)
        sentences = _sentence_timings(text, audio_s)
        (out_dir / "timings.json").write_text(json.dumps({"audio_s": audio_s, "scenes": timings, "sentences": sentences},
                                                          ensure_ascii=False, indent=1), encoding="utf-8")
        (out_dir / "subtitles.srt").write_text(to_srt(sentences, offset_s=LEAD_S), encoding="utf-8")
        payload = dict(base, status="ok", provider=result["provider"], audio_s=audio_s, quality=qc)
    except (NarrationError, OSError, ValueError, KeyError) as error:
        payload = dict(base, status="needs_human", error=str(error))
    _write_state(state_path, payload)
    (out_dir / "narration.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    return payload


def _sentence_timings(text, total_s):
    sentences = [s.strip() for s in re.findall(r"[^.!?]+[.!?]+|[^.!?]+$", text) if s.strip()]
    weights = [_weight(s) for s in sentences]
    cursor, out = 0.0, []
    for s, w in zip(sentences, weights):
        end = cursor + total_s * w / sum(weights)
        out.append({"text": s, "start": round(cursor, 3), "end": round(end, 3)})
        cursor = end
    if out:
        out[-1]["end"] = round(total_s, 3)
    return out


def main(argv):
    ap = argparse.ArgumentParser(prog="narration")
    sub = ap.add_subparsers(dest="cmd", required=True)
    n = sub.add_parser("narrate"); n.add_argument("spec"); n.add_argument("out_dir")
    m = sub.add_parser("mix")
    for a in ("video", "voice", "music", "out"):
        m.add_argument(a)
    m.add_argument("--music-start", type=float, default=0.0)
    m.add_argument("--lead", type=float, default=LEAD_S)
    args = ap.parse_args(argv)
    if args.cmd == "narrate":
        result = narrate(json.loads(Path(args.spec).read_text(encoding="utf-8")), args.out_dir,
                         state_path=Path(args.out_dir) / "state.json")
        print(json.dumps(result, ensure_ascii=False))
        return 0 if result["status"] == "ok" else 3
    try:
        mix(args.video, args.voice, args.music, args.out, args.music_start, args.lead)
    except NarrationError as e:
        print(e, file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
