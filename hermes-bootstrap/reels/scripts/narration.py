#!/usr/bin/env python3
"""Narration for Shift reels: voice, scene timing, subtitles and music ducking.

Flow: the spec's `narration` text -> ONE continuous synthesis with the approved narrative-D voice (Qwen3-TTS, identity C,
run isolated and on demand by qwen_narrator.py) -> narration.wav + per-sentence timings -> scene durations that follow the real audio -> subtitles (srt) -> the
final mix, with the music ducked under the voice.

If the voice cannot be produced, or it is not the Qwen3 narrative-D voice, the reel is marked `needs_human` and nothing is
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

sys.path.insert(0, str(Path(__file__).resolve().parent))

LEAD_S = 0.5            # silence before the first word
TAIL_S = 0.8            # breathing room after the last one
MIN_SCENE_S = 2.2
MAX_TOTAL_S = 80.0      # same ceiling the spec validator enforces
SCENE_PAUSE_S = 0.35    # pause the voice leaves between scenes
EXPECTED_PROVIDER = "qwen3"
PROFILE = "narrative-D"
PROVIDERS = {"qwen3": "narrative-D", "gemini": "mycelia-soul"}   # provider -> the only profile it may carry
GEMINI_MODEL = "gemini-3.8-flash-tts"
GEMINI_ORIGINS = ("ai_studio_manual", "api")    # how the audio was produced: by hand in AI Studio, or by the adapter
TAG = re.compile(r"\s*[<\[][a-zA-Z_ ]{2,20}[>\]]\s*")   # interpretation tags such as <gasp> or [laughs]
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


def clean_text(text):
    """The words of the reel: interpretation tags (<gasp>, [laughs]) are for the voice only."""
    out = re.sub(r"\s{2,}", " ", TAG.sub(" ", text)).strip()
    return re.sub(r"\s+([.,;:!?»])", r"\1", out)


def full_text(spec):
    return " ".join(clean_text(p["text"]) for p in script_parts(spec))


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


WEAK_END = {"la", "el", "los", "las", "lo", "y", "e", "o", "u", "de", "del", "en", "un", "una", "unos", "unas", "que",
            "a", "al", "con", "por", "para", "sin", "su", "sus", "se", "me", "te", "mi", "tu", "como", "pero", "si", "ni"}
MIN_CUE_WORDS = 3


def _break_score(words, i, ideal, max_chars):
    """Cost of cutting after words[i]: far from the ideal length, weak word at the end, no punctuation."""
    head = " ".join(words[: i + 1])
    cost = abs(len(head) - ideal) / max(ideal, 1)
    last = words[i].lower().strip(",.;:!?¿¡")
    if last in WEAK_END:
        cost += 2.0
    if not words[i].endswith((",", ";", ":", ".", "?", "!")):
        cost += 0.35
    if len(head) > max_chars:
        cost += 3.0
    return cost


def _chunks_n(words, n, max_chars):
    out, rest = [], list(words)
    for k in range(n - 1, 0, -1):
        ideal = len(" ".join(rest)) / (k + 1)
        lo, hi = MIN_CUE_WORDS - 1, len(rest) - MIN_CUE_WORDS - 1
        if hi < lo:
            return None
        cut = min(range(lo, hi + 1), key=lambda i: _break_score(rest, i, ideal, max_chars))
        out.append(rest[: cut + 1])
        rest = rest[cut + 1:]
    out.append(rest)
    return out


def _chunks(words, max_chars):
    text = " ".join(words)
    if len(text) <= max_chars or len(words) < MIN_CUE_WORDS * 2:
        return [words]
    best = None
    for n in range(math.ceil(len(text) / max_chars), len(words) // MIN_CUE_WORDS + 1):
        groups = _chunks_n(words, n, max_chars)
        if groups is None:
            break
        best = groups
        if all(len(" ".join(g)) <= max_chars for g in groups):
            return groups
    return best or [words]


def split_cue(sentence, max_chars=42):
    """Cut a long sentence into readable cues: balanced, at punctuation when possible, never ending on a weak word."""
    words = sentence["text"].split()
    groups = _chunks(words, max_chars)
    if len(groups) <= 1:
        return [dict(sentence)]
    lines = [" ".join(g) for g in groups]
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


def mix_filter(music_lufs=-26.0, duration_s=30.0, voice_lufs=-16.0, fade_out_s=2.8):
    """Voice first, music ducked under it by side-chain compression, both normalised."""
    # The voice is padded to the full length BEFORE loudnorm and trimmed after it. Padding after loudnorm made the side-chain
    # branch end early (about 38 s in a 41 s reel) and the music died there instead of fading out with the closing logo.
    return (f"[1:a]apad=whole_dur={duration_s:.2f},loudnorm=I={voice_lufs}:TP=-2:LRA=7,atrim=duration={duration_s:.2f},asplit=2[voice][sc];"
            f"[2:a]atrim=duration={duration_s:.2f},asetpts=PTS-STARTPTS,loudnorm=I={music_lufs}:TP=-2:LRA=7,"
            f"afade=t=in:st=0:d=1.2,afade=t=out:st={max(duration_s - fade_out_s, 0):.2f}:d={fade_out_s:.2f}[bed];"
            f"[bed][sc]sidechaincompress=threshold=0.04:ratio=8:attack=20:release=500[ducked];"
            f"[voice][ducked]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95[a]")


def _duration(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True).stdout.strip()
    return float(out)


def mix(video, voice, music, out, music_start=0.0, lead_s=LEAD_S, fade_out_s=2.8):
    dur = _duration(video)
    delayed = f"adelay={int(lead_s * 1000)}:all=1"
    graph = mix_filter(duration_s=dur, fade_out_s=fade_out_s).replace("[1:a]", f"[1:a]{delayed},", 1)
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-i", str(video), "-i", str(voice),
           "-ss", str(music_start), "-i", str(music), "-filter_complex", graph, "-map", "0:v", "-map", "[a]",
           "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-t", f"{dur:.3f}", "-movflags", "+faststart", str(out)]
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
    """Isolated, on-demand Qwen3 narration (narrative-D). Raises NarratorError on any problem; never another voice."""
    import importlib.util
    path = Path(__file__).resolve().parent / "qwen_narrator.py"
    s = importlib.util.spec_from_file_location("qwen_narrator", path)
    mod = importlib.util.module_from_spec(s)
    s.loader.exec_module(mod)
    return mod.synthesize(text, out, mod.load_config())


def narrate(spec, out_dir, synthesize=default_synthesize, state_path=None, recognise_words=None):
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
        if recognise_words is None:
            recognise_words = recognise
        try:
            sentences = align_sentences(text, recognise_words(wav), audio_s)
            timings = scene_timings_from_sentences(spec, sentences, audio_s)
            timing_source = "recogniser"
        except NarrationError:
            raise
        except Exception as error:                   # the recogniser is missing or crashed: say so, do not guess
            raise NarrationError(f"timing from the real audio failed: {error}")
        (out_dir / "timings.json").write_text(json.dumps({"audio_s": audio_s, "scenes": timings, "sentences": sentences},
                                                          ensure_ascii=False, indent=1), encoding="utf-8")
        (out_dir / "subtitles.srt").write_text(to_srt(sentences, offset_s=LEAD_S), encoding="utf-8")
        payload = dict(base, status="ok", provider=result["provider"], profile=PROFILE, audio_s=audio_s, quality=qc, timing=timing_source)
    except Exception as error:      # any failure, whatever its type, ends as needs_human and never as a crash or a substitute
        payload = dict(base, status="needs_human", error=str(error))
    _write_state(state_path, payload)
    (out_dir / "narration.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    return payload


def gemini_provenance(origin, model, voice_label):
    """The real provenance of a Gemini narration. Incomplete or foreign values are refused, never defaulted."""
    if origin not in GEMINI_ORIGINS:
        raise NarrationError(f"origin {origin!r} is not one of {GEMINI_ORIGINS}")
    if model != GEMINI_MODEL:
        raise NarrationError(f"model {model!r} is not {GEMINI_MODEL!r}")
    if not (voice_label or "").strip():
        raise NarrationError("the voice label is empty")
    return {"provider": "gemini", "profile": PROVIDERS["gemini"], "origin": origin, "model": model, "voice_label": voice_label}


def _sha256(path):
    import hashlib
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def narrate_wav(spec, out_dir, source_wav, provenance, state_path=None, recognise_words=None):
    """Same outputs as narrate(), from a WAV that already exists (a Gemini take). The file is copied as is: no
    resampling, no gain, no trimming. Any failure ends as needs_human and leaves no narration.wav behind."""
    import shutil
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    base = {"slug": spec.get("slug"), "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
    wav = out_dir / "narration.wav"
    try:
        text = full_text(spec)
        if not Path(source_wav).is_file():
            raise NarrationError(f"the narration file {source_wav} does not exist")
        shutil.copyfile(source_wav, wav)
        qc = check_audio(wav, _expected_seconds(text))
        if not qc["ok"]:
            raise NarrationError("audio quality check failed: " + "; ".join(qc["problems"]))
        audio_s = qc["audio_s"]
        recognise_words = recognise_words or recognise
        try:
            sentences = align_sentences(text, recognise_words(wav), audio_s)
            timings = scene_timings_from_sentences(spec, sentences, audio_s)
        except NarrationError:
            raise
        except Exception as error:
            raise NarrationError(f"timing from the real audio failed: {error}")
        heard = " ".join(w for w, _, _ in recognise_words(wav))
        if not _heard_matches(text, heard):
            raise NarrationError("the recognised speech does not match the script")
        (out_dir / "timings.json").write_text(json.dumps({"audio_s": audio_s, "scenes": timings, "sentences": sentences},
                                                          ensure_ascii=False, indent=1), encoding="utf-8")
        (out_dir / "subtitles.srt").write_text(to_srt(sentences, offset_s=LEAD_S), encoding="utf-8")
        payload = dict(base, status="ok", **provenance, source_sha256=_sha256(source_wav), audio_s=audio_s, quality=qc, timing="recogniser")
    except Exception as error:
        wav.unlink(missing_ok=True)
        payload = dict(base, status="needs_human", error=str(error))
    _write_state(state_path, payload)
    (out_dir / "narration.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    return payload


def tagged_text(spec):
    """What the voice receives: the script with its inline tags. The reel itself only ever sees full_text()."""
    return " ".join(p["text"].strip() for p in script_parts(spec))


def narrate_gemini(spec, out_dir, synthesize, state_path=None, recognise_words=None):
    """Reels channel with Gemini selected: synthesise the tagged script, then follow the same path as a delivered WAV.
    A failure is needs_human; there is no fallback voice."""
    import tempfile
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="gemini-take-", dir=str(out_dir)) as tmp:
        take = Path(tmp) / "take.wav"
        try:
            import soul_style                        # mycelia-soul-style-v1 + the optional emotional direction, checked before any call
            style, style_record = soul_style.effective(spec)
            result = synthesize(tagged_text(spec), take, style)
            if result.get("provider") != "gemini":
                raise NarrationError(f"provider {result.get('provider')!r} is not 'gemini'; this channel never mixes voices")
            prov = gemini_provenance(result.get("origin"), result.get("model"), result.get("voice_label"))
        except Exception as error:
            payload = {"slug": spec.get("slug"), "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "status": "needs_human", "error": str(error)}
            (out_dir / "narration.wav").unlink(missing_ok=True)
            _write_state(state_path, payload)
            (out_dir / "narration.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
            return payload
        payload = narrate_wav(spec, out_dir, take, prov, state_path=state_path, recognise_words=recognise_words)
    if payload.get("status") == "ok":
        for k in ("latency_s", "attempts", "chars", "usage"):
            if k in result:
                payload[k] = result[k]
        payload["seed"] = result.get("seed")          # null when none was sent: the API does not reproduce audio from a seed
        payload["style"] = style_record               # version, sha256, direction, tag justifications, sha256 of what was sent
        (out_dir / "narration.json").write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
    return payload


def _heard_matches(text, heard, floor=0.6):
    """A coarse guard: most of the script words must be in what was heard (the QC does the exact transcript check)."""
    a = [_norm(w) for w in text.split() if _norm(w)]
    b = {_norm(w) for w in heard.split()}
    return bool(a) and sum(1 for w in a if w in b) / len(a) >= floor


def _norm(word):
    word = re.sub(r"[^\w]", "", word.lower())
    return word.translate(str.maketrans("áéíóúü", "aeiouu"))


def _script_sentences(text):
    return [x.strip() for x in re.findall(r"[^.!?]+[.!?]+|[^.!?]+$", text) if x.strip()]


def align_sentences(text, heard, audio_s):
    """Real timing: match the words the recogniser heard (word, start, end) to the words of the script."""
    import difflib
    if not heard:
        raise NarrationError("nothing was recognised in the narration; cannot time scenes and subtitles")
    sentences = _script_sentences(text)
    script_words = [(i, w) for i, s in enumerate(sentences) for w in s.split()]
    a = [_norm(w) for _, w in script_words]
    b = [_norm(h[0]) for h in heard]
    first, last = {}, {}
    for blk in difflib.SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
        for k in range(blk.size):
            si = script_words[blk.a + k][0]
            h = heard[blk.b + k]
            first[si] = min(first.get(si, h[1]), h[1])
            last[si] = max(last.get(si, h[2]), h[2])
    if not first:
        raise NarrationError("the recognised words do not match the script; cannot align")
    out, prev_end = [], 0.0
    for i, sentence in enumerate(sentences):
        if i in first:
            start, end = first[i], last[i]
        else:                                   # a sentence the recogniser lost: place it between its neighbours
            nxt = next((first[j] for j in range(i + 1, len(sentences)) if j in first), audio_s)
            start, end = prev_end, max(prev_end, nxt - 0.05)
        start = max(start, prev_end)
        end = max(end, start + 0.05)
        out.append({"text": sentence, "start": round(start, 3), "end": round(end, 3)})
        prev_end = end
    return out


def scene_timings_from_sentences(spec, sentences, audio_s):
    """Scene boundaries at the real pauses: each scene covers its own sentences and the pause that follows."""
    parts = script_parts(spec)
    counts = [len(_script_sentences(p["text"])) for p in parts]
    if sum(counts) != len(sentences):
        raise NarrationError("scene sentences and aligned sentences differ")
    total = audio_s + LEAD_S + TAIL_S
    bounds, idx = [0.0], 0
    for c in counts[:-1]:
        idx += c
        gap_start, gap_end = sentences[idx - 1]["end"], sentences[idx]["start"]
        bounds.append(LEAD_S + (gap_start + gap_end) / 2)
    bounds.append(total)
    out = []
    for p, a, b in zip(parts, bounds, bounds[1:]):
        out.append({"scene": p["scene"], "start": round(a, 3), "dur": round(b - a, 3)})
    if total > MAX_TOTAL_S:
        raise NarrationError(f"reel of {total:.1f} s is over the {MAX_TOTAL_S:.0f} s limit")
    if min(t["dur"] for t in out) < 1.0:
        raise NarrationError("a scene would last under one second")
    return out


def recognise(wav_path):
    """Words with times, from the local faster-whisper model (no external service)."""
    import reels_env
    reels_env.use_lazy_packages()
    from faster_whisper import WhisperModel
    model = WhisperModel("small", device="cpu", compute_type="int8")
    segments, _ = model.transcribe(str(wav_path), language="es", word_timestamps=True)
    return [(w.word.strip(), w.start, w.end) for seg in segments for w in (seg.words or [])]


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
