#!/usr/bin/env bash
# Tests for the spoken brief (SHI-376): a spoken text is short and made to be heard, and a reply that needs more than
# the budget of one voice note gets no audio at all (never a cut one) unless the owner asked for a long reading.
#
#   bash hermes-bootstrap/tests/voice-brief.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local n="$1"; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }
fails() { local n="$1"; shift; if "$@" >/dev/null 2>&1; then fail "$n"; else pass "$n"; fi; }

BRIEF="$HERE/scripts/shift-voice-brief.py"
export HERMES_HOME="$WORK/home"; mkdir -p "$HERMES_HOME"
words() { python3 - "$1" <<'PY'
import sys
print(" ".join(["palabra"] * int(sys.argv[1])))
PY
}

# 1. check: a conversational text passes and reports words and seconds
printf 'Tom, terminé de revisar la memoria. Encontré quince propuestas acumuladas y algunas se contradicen. Ya guardé un respaldo. Te dejé el diagnóstico completo por escrito.' >"$WORK/ok.txt"
out="$(python3 "$BRIEF" check "$WORK/ok.txt" 2>&1)"; rc=$?
check "a conversational brief passes" test "$rc" -eq 0
check "check reports words and seconds" bash -c "grep -qE 'words=[0-9]+ seconds=[0-9]+' <<<'$out'"

# 2. check: refuses what must not be read aloud
printf 'Mirá https://github.com/Nevtep/shift-desoc/pull/267 para el detalle.' >"$WORK/url.txt"
printf 'El archivo está en /opt/data/cache/scratch/mem-full.py y lo corrí.' >"$WORK/path.txt"
printf 'Quedó en el commit 64ece928 de main.' >"$WORK/hash.txt"
printf 'El estado es `listo` y sigue **pendiente**.' >"$WORK/md.txt"
printf '| id | estado |\n| 1 | ok |' >"$WORK/table.txt"
printf '## Resultado\n- primero\n- segundo' >"$WORK/list.txt"
fails "a URL is refused" python3 "$BRIEF" check "$WORK/url.txt"
fails "a file path is refused" python3 "$BRIEF" check "$WORK/path.txt"
fails "a hexadecimal hash is refused" python3 "$BRIEF" check "$WORK/hash.txt"
fails "inline Markdown is refused" python3 "$BRIEF" check "$WORK/md.txt"
fails "a table is refused" python3 "$BRIEF" check "$WORK/table.txt"
fails "a heading or a list is refused" python3 "$BRIEF" check "$WORK/list.txt"
printf 'Quedan 267 y 1550 como números, el 21 de diciembre, y la versión ocho.' >"$WORK/num.txt"
check "plain numbers and dates are not mistaken for a hash" python3 "$BRIEF" check "$WORK/num.txt"
printf 'El id deadbeef no es un commit.' >"$WORK/hexword.txt"
check "a word made only of letters is not a hash" python3 "$BRIEF" check "$WORK/hexword.txt"

# 3. check: the ceiling is 40 s (108 words); over the 65-word target it only warns
words 80 >"$WORK/w80.txt"; words 120 >"$WORK/w120.txt"
check "80 words pass with an over-target note" bash -c "python3 '$BRIEF' check '$WORK/w80.txt' 2>&1 | grep -q over_target"
fails "120 words are over the 40 s ceiling" python3 "$BRIEF" check "$WORK/w120.txt"

# 4. guard: the reply is identified by the output base Hermes gives every chunk (<base>.chunkNNN.<ext>), never by time
sp() { echo "$HERMES_HOME/voices/state"; }
check "a short chunk is allowed" python3 "$BRIEF" guard "$WORK/ok.txt" "$WORK/r0.ogg"
rm -rf "$(sp)"
words 70 >"$WORK/c1.txt"; words 70 >"$WORK/c2.txt"; words 5 >"$WORK/c3.txt"
python3 "$BRIEF" guard "$WORK/c1.txt" "$WORK/r1.chunk000.ogg" >/dev/null 2>&1; r1=$?
python3 "$BRIEF" guard "$WORK/c2.txt" "$WORK/r1.chunk001.ogg" >/dev/null 2>&1; r2=$?
python3 "$BRIEF" guard "$WORK/c3.txt" "$WORK/r1.chunk002.ogg" >/dev/null 2>&1; r3=$?
check "the first chunk of a long reply is allowed" test "$r1" -eq 0
check "the chunk that crosses the budget is refused with 3" test "$r2" -eq 3
check "every later chunk of that reply is refused too" test "$r3" -eq 3
python3 "$BRIEF" guard "$WORK/w120.txt" "$WORK/r2.ogg" >/dev/null 2>&1
check "one chunk over the ceiling is refused with 3" test "$?" -eq 3

# 5. two separate replies are independent, however close together they are
rm -rf "$(sp)"; words 60 >"$WORK/s1.txt"; words 60 >"$WORK/s2.txt"
python3 "$BRIEF" guard "$WORK/s1.txt" "$WORK/a1.ogg" >/dev/null 2>&1; x1=$?
python3 "$BRIEF" guard "$WORK/s2.txt" "$WORK/a2.ogg" >/dev/null 2>&1; x2=$?
check "two short replies in a row are both voiced" test "$x1$x2" = "00"
python3 "$BRIEF" guard "$WORK/w120.txt" "$WORK/a3.ogg" >/dev/null 2>&1
python3 "$BRIEF" guard "$WORK/s1.txt" "$WORK/a4.ogg" >/dev/null 2>&1
check "a retry with a shorter text after a refusal is voiced" test "$?" -eq 0
# a slow synthesis between chunks does not open a fresh budget
rm -rf "$(sp)"
python3 "$BRIEF" guard "$WORK/c1.txt" "$WORK/slow.chunk000.ogg" >/dev/null 2>&1
python3 - "$(sp)/brief.json" <<'PY'
import json, sys, time
p = sys.argv[1]
d = json.load(open(p))
for r in d["replies"].values():
    r["ts"] = time.time() - 600
json.dump(d, open(p, "w"))
PY
python3 "$BRIEF" guard "$WORK/c2.txt" "$WORK/slow.chunk001.ogg" >/dev/null 2>&1
check "a slow chunk does not reset the budget of its reply" test "$?" -eq 3
# the audio extension of a chunk does not matter
rm -rf "$(sp)"
python3 "$BRIEF" guard "$WORK/c1.txt" "$WORK/ext.chunk000.wav" >/dev/null 2>&1
python3 "$BRIEF" guard "$WORK/c2.txt" "$WORK/ext.chunk001.ogg" >/dev/null 2>&1
check "chunks of one reply count together whatever the extension" test "$?" -eq 3

# 6. long reading: only when asked, and it expires
rm -rf "$(sp)"
python3 "$BRIEF" long-read on >/dev/null 2>&1
python3 "$BRIEF" guard "$WORK/w120.txt" >/dev/null 2>&1
check "an explicit long reading lifts the budget" test "$?" -eq 0
python3 "$BRIEF" long-read off >/dev/null 2>&1
python3 "$BRIEF" guard "$WORK/w120.txt" >/dev/null 2>&1
check "turning it off restores the budget" test "$?" -eq 3
python3 "$BRIEF" long-read on >/dev/null 2>&1
touch -d '30 minutes ago' "$(sp)/long-read.token"
python3 "$BRIEF" guard "$WORK/w120.txt" >/dev/null 2>&1
check "an old long-reading token has expired" test "$?" -eq 3

# 7. the Telegram wrappers: a refused reply makes no audio, no Piper fallback, and leaves an incident
S="$WORK/scripts"; mkdir -p "$S"
cp "$HERE/scripts/shift-mycelia-voice-say.sh" "$HERE/scripts/shift-piper-say.sh" "$BRIEF" "$S/" 2>/dev/null
cp "$HERE/scripts/shift-piper-say.sh" "$S/shift-piper-real.sh" 2>/dev/null
printf '#!/usr/bin/env bash\nprintf PIPER >"$2"\n' >"$S/shift-piper-say.sh"
printf 'import sys\nopen(sys.argv[4], "w").write("ZONOS")\n' >"$S/shift-mycelia-voice.py"
export TMPDIR="$WORK/tmp"; mkdir -p "$TMPDIR"; rm -rf "$(sp)"
bash "$S/shift-mycelia-voice-say.sh" "$WORK/ok.txt" "$WORK/a.wav"
check "a short reply is voiced" grep -q ZONOS "$WORK/a.wav"
rm -rf "$(sp)"
bash "$S/shift-mycelia-voice-say.sh" "$WORK/w120.txt" "$WORK/b.wav"; rc=$?
check "a long reply exits 3" test "$rc" -eq 3
check "a long reply leaves no audio" test ! -s "$WORK/b.wav"
check "the refusal is logged as an incident" grep -q "provider=brief" "$HERMES_HOME/voices/state/incidents.log"
# the Piper wrapper guards itself when Hermes calls it directly (provider piper-es), but not behind the voice wrapper
grep -q "shift-voice-brief.py" "$HERE/scripts/shift-piper-say.sh"
check "the Piper wrapper has its own guard" test "$?" -eq 0
grep -q "SHIFT_VOICE_GUARDED" "$HERE/scripts/shift-piper-say.sh" && grep -q "SHIFT_VOICE_GUARDED" "$HERE/scripts/shift-mycelia-voice-say.sh"
check "the fallback does not count the same text twice" test "$?" -eq 0
# a broken guard (script missing) never silences the voice
rm "$S/shift-voice-brief.py"; rm -rf "$(sp)"
bash "$S/shift-mycelia-voice-say.sh" "$WORK/ok.txt" "$WORK/d.wav"
check "a missing guard does not silence the voice" grep -q ZONOS "$WORK/d.wav"

# 7b. the installer puts the guard next to the wrappers
grep -q "shift-voice-brief.py" "$HERE/scripts/shift-mycelia-voice-setup.sh"
check "the voice setup installs the brief guard" test "$?" -eq 0

# 8. the rules are written where the agent reads them
grep -q "shift-voice-brief" "$HERE/skills/mycelia-concierge/SKILL.md"
check "the concierge skill carries the spoken-brief rule" test "$?" -eq 0
grep -qi "spoken" "$HERE/SOUL.md"
check "the SOUL managed rules carry the spoken-brief rule" test "$?" -eq 0
for k in voseo "hexadecimal" "dates" "results"; do
  grep -qi "$k" "$HERE/SOUL.md"
  check "the SOUL block mentions: $k" test "$?" -eq 0
done
check "the wrappers pass the output path to the guard" bash -c "grep -q 'guard \"\$input\" \"\$output\"' '$HERE/scripts/shift-mycelia-voice-say.sh' && grep -q 'guard \"\$input\" \"\$output\"' '$HERE/scripts/shift-piper-say.sh'"

if [[ "$failures" -gt 0 ]]; then echo "$failures failed" >&2; exit 1; fi
echo "all passed"
