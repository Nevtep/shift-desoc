#!/usr/bin/env python3
"""Spoken brief for Telegram voice notes (SHI-376).

The written reply may be a full technical report; what is spoken is a short text written to be heard.

  check FILE      a spoken text must be readable aloud: no URL, path, hash, Markdown, table or list, and at most
                  MAX_WORDS words (the 40 s ceiling). Over the 65-word target it only warns (over_target).
  guard FILE      called by the TTS wrappers for every chunk Hermes synthesizes. Chunks of one reply arrive close
                  together and share one budget of MAX_WORDS words; a reply that needs more gets no audio (exit 3),
                  never a cut one. A long reading asked for by the owner lifts it (long-read on / off).
  long-read on|off|status

Exit codes: 0 ok, 1 not a valid spoken brief, 3 refused by the budget.
"""
import fcntl
import json
import os
import re
import sys
import time
from pathlib import Path

TARGET_WORDS = 65
MAX_WORDS = int(os.environ.get("SHIFT_VOICE_MAX_WORDS", "108"))  # 40 s at about 2.7 words per second
WORDS_PER_SECOND = 2.7
REPLY_GAP_S = int(os.environ.get("SHIFT_VOICE_REPLY_GAP_S", "90"))  # chunks of one reply arrive well inside this
TOKEN_TTL_S = int(os.environ.get("SHIFT_VOICE_LONG_READ_TTL_S", "900"))

HOME = Path(os.environ.get("HERMES_HOME", "/opt/data"))
STATE = HOME / "voices" / "state"
BRIEF_STATE = STATE / "brief.json"
TOKEN = STATE / "long-read.token"

URL = re.compile(r"https?://|www\.", re.I)
PATH = re.compile(r"(?:^|\s)(?:~|\.{0,2})/[\w.-]+(?:/[\w.-]+)+|\b[\w-]+\.(?:sh|py|md|json|ya?ml|tsx?|sol|txt|log|env)\b")
HASH = re.compile(r"\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b", re.I)
MARKDOWN = re.compile(r"`|\*\*|__|^\s{0,3}#{1,6}\s|^\s*[-*+]\s+\S|^\s*\d+[.)]\s+\S|\[[^\]]+\]\([^)]*\)", re.M)
TABLE = re.compile(r"^\s*\|.*\|\s*$", re.M)


def word_count(text):
    return len(re.findall(r"\S+", text))


def problems(text):
    found = []
    if URL.search(text):
        found.append("url")
    if PATH.search(text):
        found.append("path")
    if HASH.search(text):
        found.append("hash")
    if TABLE.search(text):
        found.append("table")
    if MARKDOWN.search(text):
        found.append("markdown")
    return found


def read(path):
    return Path(path).read_text(encoding="utf-8", errors="replace")


def check(path):
    text = read(path)
    words = word_count(text)
    seconds = round(words / WORDS_PER_SECOND)
    bad = problems(text)
    if words > MAX_WORDS:
        bad.append(f"over_ceiling({words}>{MAX_WORDS})")
    print(f"words={words} seconds={seconds}" + (" advice=over_target" if TARGET_WORDS < words <= MAX_WORDS else ""))
    if bad:
        print("refused: " + ",".join(bad), file=sys.stderr)
        return 1
    return 0


def long_read_active():
    try:
        return time.time() - TOKEN.stat().st_mtime < TOKEN_TTL_S
    except OSError:
        return False


def guard(path):
    words = word_count(read(path))
    if long_read_active():
        return 0
    STATE.mkdir(parents=True, exist_ok=True)
    with open(STATE / "brief.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        now = time.time()
        try:
            state = json.loads(BRIEF_STATE.read_text())
        except (OSError, ValueError):
            state = {}
        if now - float(state.get("last", 0)) > REPLY_GAP_S:
            state = {"window_start": now, "words": 0}
        total = int(state.get("words", 0)) + words
        if total > MAX_WORDS:
            # a refused reply keeps the window so its remaining chunks are refused too
            state.update(last=now, refused=True)
            BRIEF_STATE.write_text(json.dumps(state))
            print(f"no audio: this reply needs {total} words, the voice note holds {MAX_WORDS} "
                  f"(about 40 s); the written reply was sent", file=sys.stderr)
            return 3
        if state.get("refused"):
            state.update(last=now)
            BRIEF_STATE.write_text(json.dumps(state))
            print("no audio: an earlier chunk of this reply was refused", file=sys.stderr)
            return 3
        state.update(words=total, last=now, window_start=state.get("window_start", now))
        BRIEF_STATE.write_text(json.dumps(state))
    return 0


def long_read(mode):
    if mode == "on":
        STATE.mkdir(parents=True, exist_ok=True)
        TOKEN.write_text(str(int(time.time())))
        print(f"long reading on for {TOKEN_TTL_S // 60} min")
    elif mode == "off":
        TOKEN.unlink(missing_ok=True)
        print("long reading off")
    elif mode == "status":
        print("on" if long_read_active() else "off")
    else:
        return 1
    return 0


def main(argv):
    if len(argv) >= 3 and argv[1] == "check":
        return check(argv[2])
    if len(argv) >= 3 and argv[1] == "guard":
        return guard(argv[2])
    if len(argv) >= 3 and argv[1] == "long-read":
        return long_read(argv[2])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
