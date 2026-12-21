#!/usr/bin/env bash
# Tests for the Telegram voice command (shift-mycelia-voice-say.sh): the voice has a time budget that always leaves
# room for the Piper fallback inside Hermes' command timeout, concurrent calls do not share an error file,
# and every failure leaves an incident line.
#
#   bash hermes-bootstrap/tests/mycelia-voice-say.test.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local n="$1"; shift; if "$@"; then pass "$n"; else fail "$n"; fi; }

# a private copy of the scripts with a fake voice and a fake Piper
S="$WORK/scripts"; mkdir -p "$S"
cp "$HERE/scripts/shift-mycelia-voice-say.sh" "$S/"
printf '#!/usr/bin/env bash\nprintf PIPER >"$2"\n' >"$S/shift-piper-say.sh"
export HERMES_HOME="$WORK/home"; mkdir -p "$HERMES_HOME"; export TMPDIR="$WORK/tmp"; mkdir -p "$TMPDIR"
printf 'Hola' >"$WORK/in.txt"

# 1. a voice that hangs is cut at the budget and Piper answers
printf 'import time\ntime.sleep(60)\n' >"$S/shift-mycelia-voice.py"
start=$(date +%s)
SHIFT_MYCELIA_VOICE_BUDGET_S=2 bash "$S/shift-mycelia-voice-say.sh" "$WORK/in.txt" "$WORK/a.wav"; rc=$?
elapsed=$(( $(date +%s) - start ))
check "a hung voice is cut at the budget" test "$elapsed" -lt 10
check "Piper answers after the cut" grep -q PIPER "$WORK/a.wav"
check "the cut is logged as an incident" grep -q "timed out" "$HERMES_HOME/voices/state/incidents.log"

# 2. a voice that fails also falls back and logs
printf 'import sys\nprint("boom", file=sys.stderr)\nsys.exit(1)\n' >"$S/shift-mycelia-voice.py"
bash "$S/shift-mycelia-voice-say.sh" "$WORK/in.txt" "$WORK/b.wav"
check "a failing voice falls back to Piper" grep -q PIPER "$WORK/b.wav"
check "the failure text is in the incident log" grep -q boom "$HERMES_HOME/voices/state/incidents.log"

# 3. a working voice is used as is
printf 'import sys\nopen(sys.argv[4], "w").write("ZONOS")\n' >"$S/shift-mycelia-voice.py"
bash "$S/shift-mycelia-voice-say.sh" "$WORK/in.txt" "$WORK/c.wav"
check "a working voice is not replaced" grep -q ZONOS "$WORK/c.wav"

# 4. no shared error file, and nothing left behind in TMPDIR
check "no fixed error file name" bash -c "! grep -q 'mycelia-voice.err' '$HERE/scripts/shift-mycelia-voice-say.sh'"
check "no temp file left behind" bash -c "! ls '$TMPDIR'/mycelia-voice.* >/dev/null 2>&1"

# 5. the budget plus Piper fits inside the Hermes timeout
budget=$(grep -oE 'BUDGET_S:-[0-9]+' "$HERE/scripts/shift-mycelia-voice-say.sh" | head -1 | grep -oE '[0-9]+$')
hermes=$(sed -n '/^    mycelia-voice:/,/^    piper-es:/p' "$HERE/managed-keys.yaml" | grep -E '^\s+timeout:' | grep -oE '[0-9]+')
check "the voice budget is set" test -n "$budget"
check "budget plus the Piper limit (90 s) fits inside the Hermes timeout" test "$((budget + 90))" -le "${hermes:-0}"

if [[ "$failures" -gt 0 ]]; then echo "$failures failed" >&2; exit 1; fi
echo "all passed"
