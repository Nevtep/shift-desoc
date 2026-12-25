#!/usr/bin/env python3
"""mycelia-soul-style-v1: the permanent base narrative style of every reel narration (SHI-413).

Three layers, kept apart (docs/mycelia-soul-direction.md):
  1. identity: the configured Voice ID, never read or recorded here;
  2. base style: voice/mycelia-soul-style-v1.txt, one file, identical for every reel, never rewritten by the agent;
  3. emotional direction: an optional short line per episode (spec `voice_style`) plus inline expression tags that
     the spec justifies (`tag_notes`). It is appended after the base and cannot change speed, cadence, pauses,
     accent, pitch, breathing or identity.

Standard library only. Nothing here calls the API.
"""
import hashlib
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
VERSION = "mycelia-soul-style-v1"
# In a checkout the voice folder sits next to reels/; in the installed runtime reels_env copies it to <runtime>/voice.
_CANDIDATES = (HERE.parent / "voice" / (VERSION + ".txt"), HERE.parents[1] / "voice" / (VERSION + ".txt"))
MAX_DIRECTION_CHARS = 240
TAG = re.compile(r"[<\[][a-zA-Z_ ]{2,20}[>\]]")

# Words that would change what the base style fixes. The direction carries emotion only.
_FORBIDDEN = re.compile(
    r"\b(slow\w*|fast\w*|quick\w*|speed\w*|pace|pacing|tempo|rhythm\w*|cadence|rush\w*|hurr\w*|"
    r"pause\w*|silence\w*|beat|linger\w*|drawn out|take your time|unhurried|measured|deliberate\w*|hold back|"
    r"whisper\w*|hush\w*|low voice|speak lower|lower tone|"
    r"accent\w*|dialect\w*|rioplatense|argentin\w*|"
    r"pitch\w*|lower voice|higher voice|deeper|"
    r"breath\w*|sigh\w*|"
    r"identity|timbre|another voice|different voice|voice of)\b",
    re.IGNORECASE)


class StyleError(ValueError):
    pass


def _file():
    for p in _CANDIDATES:
        if p.is_file():
            return p
    raise StyleError(f"{VERSION}.txt not found next to the reels code")


def load_base():
    """The approved base style: its text, version and sha256 (of the stripped text)."""
    text = _file().read_text(encoding="utf-8").strip()
    return {"version": VERSION, "text": text, "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest()}


def validate_direction(direction):
    """A per-episode emotional direction: short, and about emotion only. Returns the stripped text."""
    d = (direction or "").strip()
    if len(d) > MAX_DIRECTION_CHARS:
        raise StyleError(f"the emotional direction has {len(d)} characters; the limit is {MAX_DIRECTION_CHARS}")
    m = _FORBIDDEN.search(d)
    if m:
        raise StyleError(f"the emotional direction cannot change the base style: {m.group(0)!r} concerns speed, pauses, accent, "
                         "pitch, breathing or identity, which mycelia-soul-style-v1 fixes")
    return d


def compose(direction=None):
    """The style sent to the voice: the base, and the direction after it as its own paragraph when there is one."""
    base = load_base()["text"]
    d = validate_direction(direction)
    return base + ("\n\n" + d if d else "")


def validate_tags(spec):
    """Every inline expression tag in the narration needs a written reason in spec['tag_notes'] ([{tag, why}])."""
    n = spec.get("narration") or {}
    parts = [n.get("intro", "")] + list(n.get("steps") or []) + [n.get("outro", "")]
    used = []
    for p in parts:
        for t in TAG.findall(p or ""):
            if t not in used:
                used.append(t)
    notes = spec.get("tag_notes") or []
    why = {x.get("tag"): (x.get("why") or "").strip() for x in notes if isinstance(x, dict)}
    missing = [t for t in used if not why.get(t)]
    if missing:
        raise StyleError("expression tags without a written justification (tag_notes): " + ", ".join(missing))
    return [x for x in notes if isinstance(x, dict) and x.get("tag") in used]


def effective(spec):
    """Everything narrate_gemini needs before the API call: the style to send and the record to keep."""
    base = load_base()
    direction = validate_direction(spec.get("voice_style"))
    notes = validate_tags(spec)
    style = compose(direction)
    return style, {"version": base["version"], "sha256": base["sha256"], "direction": direction, "tag_notes": notes,
                   "effective_sha256": hashlib.sha256(style.encode("utf-8")).hexdigest()}


if __name__ == "__main__":
    b = load_base()
    print(json.dumps({k: b[k] for k in ("version", "sha256")}))
