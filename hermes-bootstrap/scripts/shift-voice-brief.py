#!/usr/bin/env python3
"""Spoken brief for Telegram voice notes (SHI-376).

The written reply may be a full technical report; what is spoken is a short text written to be heard.

  check FILE      a spoken text must be readable aloud: no URL, path, hash, Markdown, table or list, and at most
                  MAX_WORDS words (the 40 s ceiling). Over the 65-word target it only warns (over_target).
  guard FILE OUT  called by the TTS wrappers for every chunk Hermes synthesizes. The chunks of one reply share the
                  output base OUT (<base>.chunkNNN.<ext>) and one budget of MAX_WORDS words, however long each takes;
                  a reply that needs more gets no audio at all (exit 3), never a cut one. A long reading asked for by
                  the owner lifts it (long-read on / off).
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


CHUNK_SUFFIX = re.compile(r"\.chunk\d+(?=\.[^./]+$)")
REPLY_TTL_S = 3600  # only to forget old replies; time never decides what a reply is


def reply_id(output):
    """Hermes writes the chunks of one reply to <base>.chunkNNN.<ext> (or <base>.<ext> for a single chunk) and gives
    every reply a new base, so the base without the chunk number and the extension names the reply."""
    if not output:
        return None
    return re.sub(r"\.[^./]+$", "", CHUNK_SUFFIX.sub("", output))


def guard(path, output=None):
    words = word_count(read(path))
    if long_read_active():
        return 0
    rid = reply_id(output)
    if rid is None:  # no way to tell the chunks apart: this text alone must fit
        if words > MAX_WORDS:
            print(f"no audio: {words} words, the voice note holds {MAX_WORDS} (about 40 s); "
                  f"the written reply was sent", file=sys.stderr)
            return 3
        return 0
    STATE.mkdir(parents=True, exist_ok=True)
    with open(STATE / "brief.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        now = time.time()
        try:
            replies = json.loads(BRIEF_STATE.read_text()).get("replies", {})
        except (OSError, ValueError, AttributeError):
            replies = {}
        replies = {k: v for k, v in replies.items() if now - float(v.get("ts", 0)) < REPLY_TTL_S}
        entry = replies.get(rid, {"words": 0, "refused": False})
        entry["words"] = int(entry["words"]) + words
        entry["ts"] = now
        verdict = 0
        if entry["refused"]:
            print("no audio: an earlier chunk of this reply was refused", file=sys.stderr)
            verdict = 3
        elif entry["words"] > MAX_WORDS:
            entry["refused"] = True
            print(f"no audio: this reply needs {entry['words']} words, the voice note holds {MAX_WORDS} "
                  f"(about 40 s); the whole reply goes without audio and the written reply was sent", file=sys.stderr)
            verdict = 3
        replies[rid] = entry
        BRIEF_STATE.write_text(json.dumps({"replies": replies}))
    return verdict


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
        return guard(argv[2], argv[3] if len(argv) > 3 else None)
    if len(argv) >= 3 and argv[1] == "long-read":
        return long_read(argv[2])
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
