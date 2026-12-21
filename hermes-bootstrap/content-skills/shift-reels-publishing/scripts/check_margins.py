#!/usr/bin/env python3
"""Measure how close the rendered text of a 4:5 slide is to the image edges.

Usage: check_margins.py slide0.jpg [slide1.jpg ...]

Looks at the charcoal text pixels (dark, low saturation) in the top 45 percent of
the slide, where Shift puts the headline and body, and prints the distance to the
top, left and right edges as a percentage of the image size. Exit code 1 when a
slide is under the minimums (top 11, sides 9 percent), so a script can regenerate.
Needs ffmpeg only (no PIL).
"""
import subprocess
import sys

W, H = 270, 338          # analysis size, same 4:5 ratio as 1080x1350
MIN_TOP, MIN_SIDE = 11.0, 9.0


def gray(path):
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-vf", f"scale={W}:{H},format=gray", "-f", "rawvideo", "-"],
        check=True, capture_output=True,
    ).stdout
    return out


def measure(path):
    px = gray(path)
    zone = int(H * 0.45)
    dark = lambda x, y: px[y * W + x] < 90
    rows = [y for y in range(zone) if sum(1 for x in range(W) if dark(x, y)) >= 3]
    if not rows:
        return None
    top = rows[0]
    cols = [x for x in range(W) if any(dark(x, y) for y in rows)]
    left, right = cols[0], cols[-1]
    return top / H * 100, left / W * 100, (W - 1 - right) / W * 100


def main():
    bad = False
    for p in sys.argv[1:]:
        m = measure(p)
        if m is None:
            print(f"{p}: no dark text found in the top 45 percent")
            continue
        top, left, right = m
        ok = top >= MIN_TOP and left >= MIN_SIDE and right >= MIN_SIDE
        bad |= not ok
        print(f"{p}: top {top:.1f}%  left {left:.1f}%  right {right:.1f}%  {'ok' if ok else 'TOO CLOSE TO THE EDGE'}")
    sys.exit(1 if bad else 0)


main()
