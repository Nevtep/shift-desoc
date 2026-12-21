#!/usr/bin/env python3
"""Turn a written reply into text meant to be heard.

The written reply keeps every technical detail; this only changes what is
spoken. Markdown, URLs, code, paths, hashes and issue ids are not read
literally, parentheses become pauses, and numbers, dates, times and
abbreviations are spelled the way an Argentine speaker says them.

Usage: shift-voice-oral.py <input.txt> <output.txt>
"""
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

UNITS = ["cero", "uno", "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez",
         "once", "doce", "trece", "catorce", "quince", "dieciséis", "diecisiete", "dieciocho", "diecinueve",
         "veinte", "veintiuno", "veintidós", "veintitrés", "veinticuatro", "veinticinco", "veintiséis",
         "veintisiete", "veintiocho", "veintinueve"]
TENS = {30: "treinta", 40: "cuarenta", 50: "cincuenta", 60: "sesenta", 70: "setenta", 80: "ochenta", 90: "noventa"}
HUNDREDS = {1: "ciento", 2: "doscientos", 3: "trescientos", 4: "cuatrocientos", 5: "quinientos",
            6: "seiscientos", 7: "setecientos", 8: "ochocientos", 9: "novecientos"}
MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre",
          "octubre", "noviembre", "diciembre"]
ABBREVIATIONS = [
    (r"\bp\.\s?ej\.", "por ejemplo"), (r"\be\.\s?g\.", "por ejemplo"), (r"\bi\.\s?e\.", "es decir"),
    (r"\betc\.", "etcétera"), (r"\bvs\.?(?=\s)", "contra"), (r"\bej\.", "por ejemplo"),
    (r"\baprox\.", "aproximadamente"), (r"\bmín\.", "mínimo"), (r"\bmáx\.", "máximo"),
]
SPEAKABLE = re.compile(r"\w", re.UNICODE)
ROUTE = "una ruta que dejé en el mensaje escrito"


def number_words(n, feminine=False):
    """Spanish words for 0 <= n < 10**12."""
    if n < 30:
        return UNITS[n]
    if n < 100:
        tens, unit = divmod(n, 10)
        return TENS[tens * 10] + (f" y {UNITS[unit]}" if unit else "")
    if n < 1000:
        if n == 100:
            return "cien"
        hundreds, rest = divmod(n, 100)
        word = HUNDREDS[hundreds]
        if feminine:
            word = word.replace("ientos", "ientas")
        return word + (f" {number_words(rest, feminine)}" if rest else "")
    if n < 1_000_000:
        thousands, rest = divmod(n, 1000)
        head = "mil" if thousands == 1 else f"{_apocope(number_words(thousands, feminine))} mil"
        return head + (f" {number_words(rest, feminine)}" if rest else "")
    millions, rest = divmod(n, 1_000_000)
    head = "un millón" if millions == 1 else f"{_apocope(number_words(millions))} millones"
    return head + (f" {number_words(rest, feminine)}" if rest else "")


def _apocope(words):
    """'uno' and 'veintiuno' lose their last vowel before a noun: un mil, veintiún mil."""
    if words.endswith("veintiuno"):
        return words[:-9] + "veintiún"
    if words == "uno" or words.endswith(" uno"):
        return words[:-1]
    return words


def _int(text):
    return number_words(int(text))


def _digits(s):
    return " ".join(UNITS[int(c)] for c in s) if s.startswith("0") else _int(s)


def _speak_code(code):
    if re.fullmatch(r"[0-9a-fA-F]{7,40}", code):
        return "un identificador"
    if re.search(r"[/\\]", code) or (" " not in code.strip() and re.search(r"\.\w{1,5}$", code)):
        return "una ruta o archivo"
    return "un comando" if " " in code.strip() else code


def _strip_markup(text):
    text = re.sub(r"```.*?```", "\nTe dejé un fragmento de código en el mensaje escrito.\n", text, flags=re.S)
    text = re.sub(r"`([^`\n]+)`", lambda m: _speak_code(m.group(1)), text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)
    text = re.sub(r"\[([^\]]+)\]\((?:https?://|mailto:)[^)]*\)", r"\1", text)
    text = re.sub(r"https?://\S+", "un enlace que dejé en el mensaje escrito", text)
    text = re.sub(r"(?m)^\s{0,3}#{1,6}\s*(.*)$", r"\1.", text)
    text = re.sub(r"(?m)^\s*>\s?", "", text)
    text = re.sub(r"(?m)^\s*(?:[-*+•]|\d+[.)])\s+(.*)$", r"\1.", text)
    text = re.sub(r"(\*\*|__|\*|_|~~)(.+?)\1", r"\2", text)
    return text.replace("*", "")


def _dates_times(text):
    def date(m):
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if not (1 <= mo <= 12 and 1 <= d <= 31):
            return m.group(0)
        y = y + 2000 if y < 100 else y
        return f"{number_words(d)} de {MONTHS[mo - 1]} de {number_words(y)}"
    text = re.sub(r"\b(\d{1,2})/(\d{1,2})/(\d{4}|\d{2})\b", date, text)

    def clock(m):
        h, mi = int(m.group(1)), int(m.group(2))
        if h > 23 or mi > 59:
            return m.group(0)
        return number_words(h) + (f" y {number_words(mi)}" if mi else " en punto")
    return re.sub(r"\b(\d{1,2}):(\d{2})\b", clock, text)


def _technical(text):
    text = re.sub(r"(?<![\w/])(?:~|\.{0,2})/(?:[\w.\-@]+/)+[\w.\-@]*", ROUTE, text)
    text = re.sub(r"(?<![\w/])[A-Za-z][\w\-]*(?:/[\w.\-]+){2,}", ROUTE, text)
    text = re.sub(r"\b0x[0-9a-fA-F]{6,}\b", "una dirección", text)
    text = re.sub(r"\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b", "un identificador de commit", text)
    text = re.sub(r"\b([A-Z]{2,5})-(\d{1,5})\b", lambda m: f"{m.group(1)} {_int(m.group(2))}", text)
    text = re.sub(r"#(\d{1,6})\b", lambda m: _int(m.group(1)), text)
    return re.sub(r"\b(\d{1,3}(?:\.\d{3})+)\b", lambda m: _int(m.group(1).replace(".", "")), text)


UNIT_WORDS = {"s": "segundos", "ms": "milisegundos", "min": "minutos", "h": "horas", "kb": "kilobytes",
              "mb": "megabytes", "gb": "gigabytes", "tb": "terabytes", "khz": "kilohercios", "hz": "hercios"}


def _numbers(text):
    text = re.sub(r"\b(\d+),(\d+)\s?%", lambda m: f"{_int(m.group(1))} coma {_digits(m.group(2))} por ciento", text)
    text = re.sub(r"\b(\d+)\s?%", lambda m: f"{_int(m.group(1))} por ciento", text)
    # units are resolved before the digits become words, while "s" is still next to its number
    text = re.sub(r"\b(\d+(?:[,.]\d+)?)\s?(ms|khz|hz|kb|mb|gb|tb|min|s|h)\b",
                  lambda m: f"{m.group(1)} {UNIT_WORDS[m.group(2).lower()]}", text, flags=re.IGNORECASE)
    text = re.sub(r"\b(\d+)[,.](\d+)\b", lambda m: f"{_int(m.group(1))} coma {_digits(m.group(2))}", text)
    return re.sub(r"\b\d{1,11}\b", lambda m: _int(m.group(0)), text)


def _punctuation(text):
    text = re.sub(r"\s*[(\[{]\s*", ", ", text)
    text = re.sub(r"\s*[)\]}]\s*", ", ", text)
    text = text.replace("&", " y ").replace("→", ", ").replace("->", ", ").replace("=>", ", ")
    text = re.sub(r"(?<=\w)\s*/\s*(?=\w)", " o ", text)
    text = re.sub(r"[|<>=~^\\]+", " ", text)
    text = re.sub(r"\n{2,}", ".\n", text)
    text = re.sub(r"(?<![.!?:;,])\n", ".\n", text)
    text = re.sub(r"\s*\n\s*", " ", text)
    text = re.sub(r"\s+([.,;:!?])", r"\1", text)
    text = re.sub(r"([,;:])\s*(?=[.!?])", "", text)
    text = re.sub(r",\s*,+", ",", text)
    text = re.sub(r"([.!?])\s*\.", r"\1", text)
    text = re.sub(r"[.]{2,}", ".", text)
    text = re.sub(r":\s*\.", ".", text)
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip(" ,;")


def load_dictionary(path=None):
    path = Path(path or os.environ.get("SHIFT_VOICE_DICTIONARY") or HERE / "shift-voice-dictionary.tsv")
    entries = []
    try:
        for line in path.read_text(encoding="utf-8").splitlines():
            if not line.strip() or (line.lstrip().startswith("#") and not line.startswith("#\t")):
                continue
            term, _, spoken = line.partition("\t")
            if term.strip() and spoken.strip():
                entries.append((term.strip(), spoken.strip()))
    except OSError:
        pass
    return entries


def apply_dictionary(text, entries):
    for term, spoken in sorted(entries, key=lambda e: -len(e[0])):
        before = r"(?<!\w)" if re.match(r"\w", term[0]) else ""
        after = r"(?!\w)" if re.match(r"\w", term[-1]) else ""
        text = re.sub(before + re.escape(term) + after, lambda _m, s=spoken: s, text, flags=re.IGNORECASE)
    return text


def adapt(text, entries=None):
    """Spoken version of `text`. `entries` is the pronunciation dictionary, applied last."""
    text = text.strip()
    if not text:
        return ""
    for pattern, spoken in ABBREVIATIONS:
        text = re.sub(pattern, spoken, text, flags=re.IGNORECASE)
    text = _strip_markup(text)
    text = _dates_times(text)
    text = _technical(text)
    text = _numbers(text)
    text = _punctuation(text)
    if entries:
        text = apply_dictionary(text, entries)
    return text if SPEAKABLE.search(text) else ""


def main(argv):
    if len(argv) != 3:
        sys.exit("usage: shift-voice-oral.py <input.txt> <output.txt>")
    spoken = adapt(Path(argv[1]).read_text(encoding="utf-8"), load_dictionary())
    Path(argv[2]).write_text(spoken, encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv)
