#!/usr/bin/env python3
"""Natural-sounding Spanish speech from the local Piper voice.

Piper reads a whole text in one go and ignores most punctuation, so replies
sound flat and run together. This script keeps the same voice and adds three
things around it:

  1. an editable pronunciation dictionary (shift-voice-dictionary.tsv) that
     respells English terms the way an Argentine speaker says them;
  2. clause splitting: the text is cut at every comma, period, question mark
     and so on, and each clause is synthesised on its own;
  3. a pause after every clause, longer for a period than for a comma.

Usage: shift-voice-compose.py <input.txt> <output.wav>

Environment (all optional):
  SHIFT_PIPER_PYTHON         interpreter that has piper installed
  SHIFT_PIPER_MODEL          path of the .onnx voice
  SHIFT_VOICE_DICTIONARY     path of the dictionary file
  SHIFT_PIPER_LENGTH_SCALE   speaking pace, default 1.15 (higher is slower)
  SHIFT_PIPER_NOISE_SCALE    default 0.55
  SHIFT_PIPER_NOISE_W_SCALE  default 0.9
"""
import os
import re
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAUSES = {",": 0.10, ";": 0.30, ":": 0.30, ".": 0.45, "!": 0.45, "?": 0.50}
SENTENCE_PAUSE = PAUSES["."]
SAMPLE_WIDTH = 2
# A clause must contain a letter or digit, otherwise piper has nothing to say.
SPEAKABLE = re.compile(r"\w", re.UNICODE)
# Split after , ; : ! ? and after a period that is not between two digits,
# and at line breaks. The captured mark decides the pause.
SPLIT = re.compile(r"(?<=[,;:!?])\s+|(?<=\.)(?!\d)\s*|\n+")


def load_dictionary_text(text):
    entries = []
    for line in text.splitlines():
        # "# text" is a comment; "#<TAB>spoken" is the entry for the # symbol
        if not line.strip() or (line.lstrip().startswith("#") and not line.startswith("#\t")):
            continue
        term, _, spoken = line.partition("\t")
        if term.strip() and spoken.strip():
            entries.append((term.strip(), spoken.strip()))
    return entries


def load_dictionary(path=None):
    path = Path(path or os.environ.get("SHIFT_VOICE_DICTIONARY") or HERE / "shift-voice-dictionary.tsv")
    try:
        return load_dictionary_text(path.read_text(encoding="utf-8"))
    except OSError:
        return []


def apply_dictionary(text, entries):
    """Respell terms. A term that starts or ends with a letter must match a whole
    word; a symbol such as "#" matches wherever it appears, and is followed by a
    space when it is glued to the next word ("#240" -> "jáshtag 240")."""
    for term, spoken in sorted(entries, key=lambda e: -len(e[0])):
        before = r"(?<!\w)" if re.match(r"\w", term[0]) else ""
        after = r"(?!\w)" if re.match(r"\w", term[-1]) else ""
        pattern = before + re.escape(term) + after
        glued = not after

        def replace(match, spoken=spoken, glued=glued):
            nxt = match.string[match.end():match.end() + 1]
            return spoken + (" " if glued and nxt.isalnum() else "")

        text = re.sub(pattern, replace, text, flags=re.IGNORECASE)
    return text


def split_clauses(text):
    clauses = []
    for piece in SPLIT.split(text):
        piece = (piece or "").strip().lstrip("¿¡").strip()
        # collapse runs such as "..." or "?!" to the last mark
        piece = re.sub(r"[.,;:!?]{2,}$", lambda m: m.group(0)[-1], piece)
        if not piece or not SPEAKABLE.search(piece):
            continue
        mark = piece[-1] if piece[-1] in PAUSES else "."
        clauses.append((piece, PAUSES[mark]))
    return join_lone_words(clauses)


def join_lone_words(clauses):
    """A single word before a comma ("Hola,") sounds clipped when synthesised
    alone, so it is read together with the clause that follows."""
    joined = []
    carry = ""
    for text, pause in clauses:
        text = f"{carry} {text}".strip()
        carry = ""
        if len(text.split()) == 1 and text[-1] in ",;:":
            carry = text
            continue
        joined.append((text, pause))
    if carry:
        joined.append((carry, PAUSES[carry[-1]]))
    return joined


def write_silence(wav, seconds, rate):
    wav.writeframes(b"\x00\x00" * int(rate * seconds))


def synthesise(clauses, out_dir, model, interpreter):
    """One piper process for every clause: the model loads once, not per clause.

    piper reads one utterance per stdin line and writes one wav per line into
    out_dir, named by timestamp, so sorting the names gives the clause order.
    """
    cmd = [
        interpreter, "-m", "piper", "-m", model, "-d", str(out_dir),
        "--length-scale", os.environ.get("SHIFT_PIPER_LENGTH_SCALE", "1.15"),
        "--noise-scale", os.environ.get("SHIFT_PIPER_NOISE_SCALE", "0.55"),
        "--noise-w-scale", os.environ.get("SHIFT_PIPER_NOISE_W_SCALE", "0.9"),
    ]
    lines = "".join(clause.replace("\n", " ") + "\n" for clause, _ in clauses)
    subprocess.run(cmd, input=lines.encode("utf-8"), check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    parts = sorted(Path(out_dir).glob("*.wav"))
    if len(parts) != len(clauses):
        raise RuntimeError(f"piper wrote {len(parts)} clips for {len(clauses)} clauses")
    return parts


def compose(text, output, model, interpreter, entries):
    clauses = split_clauses(apply_dictionary(text, entries))
    rate, channels = 22050, 1
    with tempfile.TemporaryDirectory() as tmp:
        parts = synthesise(clauses, tmp, model, interpreter) if clauses else []
        with wave.open(str(output), "wb") as out:
            for index, (part, (_, pause)) in enumerate(zip(parts, clauses)):
                with wave.open(str(part), "rb") as src:
                    if index == 0:
                        rate, channels = src.getframerate(), src.getnchannels()
                        out.setnchannels(channels)
                        out.setsampwidth(src.getsampwidth())
                        out.setframerate(rate)
                    out.writeframes(src.readframes(src.getnframes()))
                write_silence(out, pause, rate)
            if not parts:
                out.setnchannels(channels)
                out.setsampwidth(SAMPLE_WIDTH)
                out.setframerate(rate)
                write_silence(out, 0.2, rate)


def main(argv):
    if len(argv) != 3:
        sys.exit("usage: shift-voice-compose.py <input.txt> <output.wav>")
    home = Path(os.environ.get("HERMES_HOME", "/opt/data"))
    piper_dir = Path(os.environ.get("SHIFT_PIPER_DIR", home / "piper"))
    voice = os.environ.get("SHIFT_PIPER_VOICE", "es_AR-daniela-high")
    interpreter = os.environ.get("SHIFT_PIPER_PYTHON", str(piper_dir / ".venv" / "bin" / "python"))
    model = os.environ.get("SHIFT_PIPER_MODEL", str(piper_dir / "voices" / f"{voice}.onnx"))
    text = Path(argv[1]).read_text(encoding="utf-8")
    compose(text, argv[2], model, interpreter, load_dictionary())


if __name__ == "__main__":
    main(sys.argv)
