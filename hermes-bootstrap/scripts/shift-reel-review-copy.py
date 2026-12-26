#!/usr/bin/env python3
"""The review copy of a reel that is too heavy for Telegram (SHI-433, SHI-408). Used by the `reel-approval` plugin; no network.

`ensure(video, video_sha)` returns a compressed copy, `<name>.review.mp4`, next to the original. The original is only read: it
stays the file that is published and its SHA-256 stays what the owner approves. The copy is made from exactly that file (its
hash is compared before and after encoding), checked against it (size of the picture, frames, duration, audio and image
similarity) and described in `<name>.review.json`, so a later call reuses it only while both files are the same ones.
The approval store refuses any path with `.review.` in its name, so a copy can be neither requested nor published.
"""
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path

COPY_LIMIT = 45 * 1000 * 1000        # under the 50 MB of a Telegram bot, with margin
TARGET_BYTES = 38 * 1000 * 1000
MAX_VIDEO_BITRATE, MIN_VIDEO_BITRATE, AUDIO_BITRATE = 4_000_000, 200_000, 96_000
MIN_SIMILARITY = 0.95                # SSIM of the whole reel at 270x480, where compression hardly shows and another video does
TIMEOUT_S = 900


class ReviewError(Exception):
    """Why there is no review copy, in Spanish: the owner reads it in Telegram."""


def _sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def _run(cmd, what):
    # Low priority and two threads: this runs next to the gateway.
    try:
        return subprocess.run(["nice", "-n", "10", *cmd], capture_output=True, text=True, errors="replace", timeout=TIMEOUT_S, check=True, stdin=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as e:
        raise ReviewError(f"{what} ({type(e).__name__})") from e


def facts(path):
    out = _run(["ffprobe", "-v", "error", "-count_packets", "-print_format", "json", "-show_streams", "-show_format", str(path)],
               "no se pudo leer el video").stdout
    try:
        info = json.loads(out)
        video = next(s for s in info["streams"] if s.get("codec_type") == "video")
        return {"width": video["width"], "height": video["height"], "frames": int(video["nb_read_packets"]),
                "duration": float(info["format"]["duration"]), "audio": any(s.get("codec_type") == "audio" for s in info["streams"])}
    except (KeyError, StopIteration, TypeError, ValueError) as e:
        raise ReviewError("no se pudo leer el video") from e


def _similarity(original, copy):
    # Frames are paired by number, not by time stamp, so a different time base does not shift the comparison.
    same = "scale=270:480,setpts=N/30/TB"
    err = _run(["ffmpeg", "-v", "info", "-threads", "2", "-i", str(original), "-i", str(copy), "-lavfi",
                f"[0:v]{same}[a];[1:v]{same}[b];[a][b]ssim", "-an", "-f", "null", "-"], "no se pudo comparar la copia con el original").stderr
    found = re.search(r"SSIM .*All:([0-9.]+)", err)
    if not found:
        raise ReviewError("no se pudo comparar la copia con el original")
    return float(found.group(1))


def verify(original, copy):
    """The image similarity of a copy that corresponds to the original, or ReviewError."""
    a, b = facts(original), facts(copy)
    for name, text in (("width", "el ancho"), ("height", "el alto"), ("frames", "la cantidad de cuadros"), ("audio", "el audio")):
        if a[name] != b[name]:
            raise ReviewError(f"la copia no coincide con el original en {text}")
    if abs(a["duration"] - b["duration"]) > 0.1:
        raise ReviewError("la copia no coincide con el original en la duración")
    similarity = _similarity(original, copy)
    if similarity < MIN_SIMILARITY:
        raise ReviewError(f"la imagen de la copia no coincide con la del original (similitud {similarity:.3f})")
    return similarity


def _encode(video, target):
    seconds = max(facts(video)["duration"], 1.0)
    rate = min(MAX_VIDEO_BITRATE, int(TARGET_BYTES * 8 / seconds) - AUDIO_BITRATE)
    if rate < MIN_VIDEO_BITRATE:
        raise ReviewError("el video es demasiado largo para una copia legible")
    _run(["ffmpeg", "-v", "error", "-y", "-i", str(video), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "libx264", "-preset", "veryfast",
          "-threads", "2", "-b:v", str(rate), "-maxrate", str(rate * 3 // 2), "-bufsize", str(rate * 2), "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-b:a", str(AUDIO_BITRATE), "-map_metadata", "-1", "-movflags", "+faststart", "-f", "mp4", str(target)], "el codificador falló")


def _reusable(copy, note, video_sha):
    try:
        known = json.loads(note.read_text())
        if known["source_sha"] == video_sha and copy.stat().st_size <= COPY_LIMIT and _sha(copy) == known["review_sha"]:
            return known
    except (OSError, ValueError, KeyError, TypeError):
        pass
    return None


def ensure(video, video_sha):
    """{path, bytes, source_bytes, similarity, reused} of the copy of the video whose SHA-256 is `video_sha`."""
    video = Path(video)
    copy, note = video.with_name(f"{video.stem}.review.mp4"), video.with_name(f"{video.stem}.review.json")
    partial = video.with_name(f"{video.stem}.review.partial.mp4")
    try:
        if _sha(video) != video_sha:
            raise ReviewError("el video del servidor ya no es el de la solicitud")
        known = _reusable(copy, note, video_sha)
        reused = known is not None
        if not reused:
            try:
                _encode(video, partial)
                if partial.stat().st_size > COPY_LIMIT:
                    raise ReviewError("la copia sigue siendo demasiado pesada")
                similarity = verify(video, partial)
                if _sha(video) != video_sha:
                    raise ReviewError("el video cambió mientras se preparaba la copia")
                known = {"source_sha": video_sha, "review_sha": _sha(partial), "similarity": similarity}
                note.unlink(missing_ok=True)         # never a note that describes another copy
                os.replace(partial, copy)
                note.write_text(json.dumps(known))
            finally:
                partial.unlink(missing_ok=True)
        return {"path": str(copy), "bytes": copy.stat().st_size, "source_bytes": video.stat().st_size,
                "similarity": known.get("similarity"), "reused": reused}
    except OSError as e:
        raise ReviewError(f"no se pudo escribir o leer la copia ({type(e).__name__})") from e
