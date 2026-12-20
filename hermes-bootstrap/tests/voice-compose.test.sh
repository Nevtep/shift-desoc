#!/usr/bin/env bash
# Tests for the natural-voice pre-processing used by shift-piper-say.sh:
# an editable pronunciation dictionary (English terms spelled as an Argentine
# speaker says them), clause splitting with a pause per punctuation mark, and
# the composition of the clause audio into one wav.
#
#   bash hermes-bootstrap/tests/voice-compose.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE="$HERE/scripts/shift-voice-compose.py"
DICT="$HERE/scripts/shift-voice-dictionary.tsv"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }

# py <expr>: evaluate a python expression with the module loaded as `v`.
py() {
  SHIFT_VOICE_DICTIONARY="$DICT" python3 - "$COMPOSE" "$1" <<'PY'
import importlib.util, sys
spec = importlib.util.spec_from_file_location("voice", sys.argv[1])
v = importlib.util.module_from_spec(spec); spec.loader.exec_module(v)
sys.exit(0 if eval(sys.argv[2]) else 1)
PY
}

# 1. The module and the dictionary exist.
check "compose script exists"    test -f "$COMPOSE"
check "dictionary file exists"   test -f "$DICT"

# 2. Dictionary: English terms are respelled; matching is whole-word and
#    case-insensitive; unknown words are untouched.
check "pull request respelled"        py 'v.apply_dictionary("el pull request", v.load_dictionary()) == "el pull ricuest"'
check "plural pull requests"          py 'v.apply_dictionary("dos pull requests", v.load_dictionary()) == "dos pull ricuests"'
check "case-insensitive"              py 'v.apply_dictionary("Deploy listo", v.load_dictionary()) == "diplói listo"'
check "merge respelled"               py 'v.apply_dictionary("hacer el merge", v.load_dictionary()) == "hacer el mersh"'
check "post respelled (reads as 'poster' otherwise)" py 'v.apply_dictionary("el post de hoy", v.load_dictionary()) == "el pos de hoy"'
check "posts respelled"               py 'v.apply_dictionary("dos posts", v.load_dictionary()) == "dos pos"'
check "piper respelled so it is read as in English" py 'v.apply_dictionary("el motor Piper", v.load_dictionary()) == "el motor páiper"'
check "git uses raw phonemes so the g stays hard"   py 'v.apply_dictionary("hacer git push", v.load_dictionary()) == "hacer [[ ɡˈit ]] push"'
check "github is read guitjab"        py 'v.apply_dictionary("abrí GitHub hoy", v.load_dictionary()) == "abrí [[ ɡˈitxab ]] hoy"'
check "git alone still works next to github" py 'v.apply_dictionary("git y GitHub", v.load_dictionary()) == "[[ ɡˈit ]] y [[ ɡˈitxab ]]"'
check "hash sign is read as hashtag"  py 'v.apply_dictionary("el # de hoy", v.load_dictionary()) == "el jáshtag de hoy"'
check "hash sign glued to a number"   py 'v.apply_dictionary("el PR #240 sigue", v.load_dictionary()) == "el PR jáshtag 240 sigue"'
check "hash sign glued to a word"     py 'v.apply_dictionary("usa #shift hoy", v.load_dictionary()) == "usa jáshtag shift hoy"'
check "linear respelled"              py 'v.apply_dictionary("en Linear", v.load_dictionary()) == "en línear"'
check "whole word only"               py 'v.apply_dictionary("el postre y el merchandising", v.load_dictionary()) == "el postre y el merchandising"'
check "unknown text untouched"        py 'v.apply_dictionary("hola mundo", v.load_dictionary()) == "hola mundo"'
check "hash tab line is an entry, not a comment" py 'v.load_dictionary_text("#\tjáshtag\n# nota\n") == [("#", "jáshtag")]'
check "comment lines are ignored"     py 'v.load_dictionary_text("# nota\n\nfoo\tbar\n") == [("foo", "bar")]'

# 3. Clauses: one per punctuation mark, pause by mark, opening ¿ dropped.
check "pauses by punctuation" py 'v.split_clauses("Salió bien, y sigue. ¿Listo ya?") == [("Salió bien,", 0.10), ("y sigue.", 0.45), ("Listo ya?", 0.50)]'
check "a lone word before a comma joins the next clause" py 'v.split_clauses("Hola, soy yo. ¿Listo?") == [("Hola, soy yo.", 0.45), ("Listo?", 0.50)]'
check "longer comma clauses stay separate" py 'v.split_clauses("Primero abrí la rama, después corrí todo.") == [("Primero abrí la rama,", 0.10), ("después corrí todo.", 0.45)]'
check "no final mark means a sentence pause" py 'v.split_clauses("sin punto") == [("sin punto", 0.45)]'
check "decimal point does not split" py 'v.split_clauses("version 3.5 lista.") == [("version 3.5 lista.", 0.45)]'
check "newline ends a clause"        py 'v.split_clauses("uno\ndos") == [("uno", 0.45), ("dos", 0.45)]'
check "punctuation-only clauses are skipped" py 'v.split_clauses("hola... ...") == [("hola.", 0.45)]'
check "empty text gives no clauses"  py 'v.split_clauses("  \n ") == []'

# 4. Composition: a fake piper writes a 0.1 s wav per clause; the result is one
#    wav as long as the clauses plus their pauses.
FAKE="$WORK/fakepy"
cat >"$FAKE" <<'STUB'
#!/usr/bin/env bash
# fake `python -m piper -m MODEL -d DIR --length-scale X ...`: logs the call once,
# reads one clause per stdin line and writes one 0.1 s wav per clause into DIR.
echo "$@" >>"$FAKE_LOG"
dir=""; while [[ $# -gt 0 ]]; do [[ "$1" == "-d" ]] && dir="$2"; shift; done
input="$(cat)"
FAKE_INPUT="$input" python3 - "$dir" "${FAKE_DROP:-0}" <<'PY'
import os, sys, wave
d, drop = sys.argv[1], int(sys.argv[2])
lines = [l for l in os.environ["FAKE_INPUT"].split("\n") if l.strip()]
open(os.environ["FAKE_STDIN"], "a").write("\n".join(lines) + "\n")
for i, _ in enumerate(lines[: len(lines) - drop]):
    with wave.open(f"{d}/{i:04d}.wav", "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(22050); w.writeframes(b"\x01\x00" * 2205)
PY
STUB
chmod +x "$FAKE"
export FAKE_LOG="$WORK/piper.log" FAKE_STDIN="$WORK/stdin.log"; : >"$FAKE_LOG"; : >"$FAKE_STDIN"
printf 'Primero abrí la rama, mirá el pull request.' >"$WORK/in.txt"
SHIFT_VOICE_DICTIONARY="$DICT" SHIFT_PIPER_PYTHON="$FAKE" SHIFT_PIPER_MODEL="$WORK/m.onnx" \
  python3 "$COMPOSE" "$WORK/in.txt" "$WORK/out.wav"
dur() { python3 -c 'import sys,wave; w=wave.open(sys.argv[1]); print(round(w.getnframes()/w.getframerate(),2))' "$1"; }
# clauses: "Primero abrí la rama," (0.1 + 0.10), "mirá el pull ricuest." (0.1 + 0.45) => 0.75 s
check "output is one wav with clauses and pauses" test "$(dur "$WORK/out.wav")" = "0.75"
check "piper is called once for all clauses" test "$(wc -l <"$FAKE_LOG")" -eq 1
check "clauses go one per line"        test "$(wc -l <"$FAKE_STDIN")" -eq 2
check "dictionary applied before piper" grep -q "mirá el pull ricuest." "$FAKE_STDIN"
check "tuned length scale is passed"    grep -q -- "--length-scale 1.15" "$FAKE_LOG"
check "tuned noise scale is passed"     grep -q -- "--noise-scale 0.55" "$FAKE_LOG"
check "tuned noise width is passed"     grep -q -- "--noise-w-scale 0.9" "$FAKE_LOG"
check "model is passed"                 grep -q -- "-m $WORK/m.onnx" "$FAKE_LOG"

# 5. The tuning can be overridden from the environment.
: >"$FAKE_LOG"
SHIFT_VOICE_DICTIONARY="$DICT" SHIFT_PIPER_PYTHON="$FAKE" SHIFT_PIPER_MODEL="$WORK/m.onnx" \
  SHIFT_PIPER_LENGTH_SCALE=1.3 python3 "$COMPOSE" "$WORK/in.txt" "$WORK/out2.wav"
check "length scale override"           grep -q -- "--length-scale 1.3" "$FAKE_LOG"

# 6. Failure modes: a failing piper fails the script; empty text writes a silent
#    (not broken) wav so the reply never crashes the gateway.
printf '#!/usr/bin/env bash\ncat >/dev/null\nexit 1\n' >"$WORK/badpy"; chmod +x "$WORK/badpy"
set +e
SHIFT_VOICE_DICTIONARY="$DICT" SHIFT_PIPER_PYTHON="$WORK/badpy" SHIFT_PIPER_MODEL="$WORK/m.onnx" \
  python3 "$COMPOSE" "$WORK/in.txt" "$WORK/bad.wav" 2>/dev/null; rc=$?
set -e
check "piper failure fails the script" test "$rc" -ne 0
set +e
FAKE_DROP=1 SHIFT_VOICE_DICTIONARY="$DICT" SHIFT_PIPER_PYTHON="$FAKE" SHIFT_PIPER_MODEL="$WORK/m.onnx" \
  python3 "$COMPOSE" "$WORK/in.txt" "$WORK/short.wav" 2>/dev/null; rc=$?
set -e
check "missing clause audio fails the script" test "$rc" -ne 0
printf '   \n' >"$WORK/empty.txt"
: >"$FAKE_LOG"
SHIFT_VOICE_DICTIONARY="$DICT" SHIFT_PIPER_PYTHON="$FAKE" SHIFT_PIPER_MODEL="$WORK/m.onnx" \
  python3 "$COMPOSE" "$WORK/empty.txt" "$WORK/empty.wav"
check "empty text writes a valid wav" test "$(dur "$WORK/empty.wav")" != ""
check "empty text never calls piper"  test "$(wc -l <"$FAKE_LOG")" -eq 0

echo
if [[ "$failures" -ne 0 ]]; then echo "$failures failure(s)" >&2; exit 1; fi
echo "all voice-compose checks passed"
