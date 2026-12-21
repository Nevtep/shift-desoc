#!/usr/bin/env python3
"""Checks that a rendered reel really ends with the official Shift logo.

The reference is the vendored official SVG (public/brand/imagotipo-h.svg), rasterised with ffmpeg at the size the
closing card uses and compared with the last frames of the video. The logo is never redrawn or generated.

    logo_check.py <video.mp4> [--logo path/to/imagotipo-h.svg]      exit 0 ok, 3 logo missing (needs_human)
"""
import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

LOGO_FILE = "imagotipo-h.svg"
CREAM = (0xF6, 0xF0, 0xE1)
DEFAULT_LOGO_S = 2.8            # the closing lasts between 2.5 and 3 s
MIN_LOGO_S, MAX_LOGO_S = 2.5, 3.0
LOGO_WIDTH_PX = 860             # width of the logo on a 1080 px wide reel
FRAME_W, FRAME_H = 1080, 1920
MIN_SCORE = 0.80                # normalised correlation of the logo area against the official raster
SAMPLES_BEFORE_END = (0.15, 0.5, 0.9)   # seconds before the last frame: the logo must stay, not flash
DEFAULT_BRAND = Path(__file__).resolve().parents[1] / "public" / "brand"


def _run(cmd):
    return subprocess.run(cmd, capture_output=True, check=True)


def render_reference(svg, width, out_png):
    """Official SVG to PNG with ffmpeg's librsvg, nothing else touches the artwork."""
    _run(["ffmpeg", "-y", "-loglevel", "error", "-i", str(svg), "-vf", f"scale={int(width)}:-1", str(out_png)])


def _gray(path, w=None, h=None, ss=None, src_is_video=False):
    """Raw 8 bit gray pixels of an image or one video frame, plus its size."""
    cmd = ["ffmpeg", "-loglevel", "error"]
    if ss is not None:
        cmd += ["-ss", f"{ss:.3f}"]
    cmd += ["-i", str(path)]
    if src_is_video:
        cmd += ["-frames:v", "1"]
    vf = "format=gray" if w is None else f"scale={w}:{h}:flags=area,format=gray"
    cmd += ["-vf", vf, "-f", "rawvideo", "-"]
    return _run(cmd).stdout


def _size(path):
    out = _run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                "-of", "csv=p=0", str(path)]).stdout.decode().strip().split(",")
    return int(out[0]), int(out[1])


def _duration(path):
    return float(_run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0",
                       str(path)]).stdout.decode().strip())


def _correlation(a, b):
    n = len(a)
    ma, mb = sum(a) / n, sum(b) / n
    num = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    da = sum((x - ma) ** 2 for x in a) ** 0.5
    db = sum((y - mb) ** 2 for y in b) ** 0.5
    return 0.0 if da == 0 or db == 0 else num / (da * db)


def check_video(video, logo_svg=None):
    """Return {ok, score, ...}. Never raises: any failure is a not-ok report with an `error`."""
    logo_svg = Path(logo_svg or DEFAULT_BRAND / LOGO_FILE)
    try:
        duration = _duration(video)
        width, height = _size(video)
        scale = width / FRAME_W
        logo_w = int(round(LOGO_WIDTH_PX * scale))
        with tempfile.TemporaryDirectory() as d:
            ref_png = Path(d) / "ref.png"
            render_reference(logo_svg, logo_w, ref_png)
            rw, rh = _size(ref_png)
            ref = _gray(ref_png)
            x0, y0 = (width - rw) // 2, (height - rh) // 2          # the card is centred
            scores = []
            for before in SAMPLES_BEFORE_END:
                t = max(duration - before, 0)
                frame = _gray(video, ss=t, src_is_video=True)
                # a centred crop of the frame the size of the logo: the position is part of the check
                crop = bytearray()
                for row in range(y0, y0 + rh):
                    start = row * width + x0
                    crop += frame[start:start + rw]
                scores.append(_correlation(list(ref), list(crop)))
        score = min(scores)
        return {"ok": score >= MIN_SCORE, "score": round(score, 3), "scores": [round(s, 3) for s in scores],
                "threshold": MIN_SCORE, "logo": logo_svg.name, "duration_s": round(duration, 2)}
    except Exception as error:     # a broken or missing video is "logo not confirmed", never a crash
        return {"ok": False, "score": 0.0, "error": f"{type(error).__name__}: {error}"}


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--logo", default=None)
    args = ap.parse_args(argv)
    report = check_video(args.video, args.logo)
    print(json.dumps(report))
    return 0 if report["ok"] else 3


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
