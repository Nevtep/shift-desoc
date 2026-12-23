#!/usr/bin/env bash
# Hermes no-agent cron script for "Shift reel publisher" (SHI-373): runs `shift-instagram-publish.py advance` every tick.
# No LLM. Hermes delivers stdout verbatim and treats empty stdout as silent.
# Silent: a tick that exits 0 and only waited (slot not reached, container still processing) or only said that the flag is off.
# Printed, with the publisher's exit code kept: every other line of a clean run (published, lapsed, ...) and EVERYTHING of a
# run that exits non-zero (failed, needs_human, refused with a reel due, error, traceback, a crash with no output at all).
# Uses only bash builtins besides python3, so a thin PATH cannot make a failure silent.
set -uo pipefail
export HOME="${HOME:-/opt/data}"
PUBLISH="${SHIFT_REEL_PUBLISH_SCRIPT:-/opt/shift-hermes/bootstrap/scripts/shift-instagram-publish.py}"
out="$(python3 "$PUBLISH" advance 2>&1)"
rc=$?
if [[ "$rc" -ne 0 ]]; then
  printf '%s\n' "$out"
  [[ -n "$out" ]] || printf 'shift-reel-publisher: advance exited with exit %s and printed nothing\n' "$rc"
  exit "$rc"
fi
while IFS= read -r line; do
  case "$line" in
    '' | *'"state": "wait"'* | *'META_PUBLISH_ENABLED is not true: no new reel is sent'*) ;;
    *) printf '%s\n' "$line" ;;
  esac
done <<<"$out"
exit 0
