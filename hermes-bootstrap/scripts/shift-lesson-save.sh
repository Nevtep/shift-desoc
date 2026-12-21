#!/usr/bin/env bash
# Save one post-merge lesson in Engram, once.
#
#   shift-lesson-save.sh [<title-file> <body-file>]
#
# Defaults to /opt/data/shift/lesson-title.txt and lesson-body.txt, written by the agent with write_file so PR
# text never touches a command line. Both files are removed as soon as they are read. Idempotent by exact title:
# a lesson already in Engram is reported and not saved again. The save counts only when Engram returns
# `Memory saved: #<id>` and a search for the title lists that same id. Any failure exits non-zero.
set -uo pipefail
export HOME="${HOME:-/opt/data}"
STATE_DIR="${SHIFT_STATE_DIR:-/opt/data/shift}"
ENGRAM="${SHIFT_ENGRAM_BIN:-engram}"
tf="${1:-$STATE_DIR/lesson-title.txt}"; bf="${2:-$STATE_DIR/lesson-body.txt}"

[[ -r "$tf" && -r "$bf" ]] || { echo "engram save skipped: lesson files missing"; exit 1; }
title="$(cat "$tf")"; body="$(cat "$bf")"
rm -f "$tf" "$bf"
[[ "$title" == "Lesson PR#"* && -n "$body" ]] || { echo "engram save skipped: the title must start with Lesson PR# and the body must not be empty"; exit 1; }
[[ "$body" == -* ]] && body="Lesson:"$'\n'"$body"

titles_for() {  # titles in the search output, one per line
  "$ENGRAM" search "$1" --project shift-desoc --limit 50 2>/dev/null | sed -n 's/^\[[0-9]*\] #[0-9]* ([a-z]*) — //p'
}
if ! found="$("$ENGRAM" search "$title" --project shift-desoc --limit 50 2>&1)"; then
  echo "engram search failed: $found"; exit 1
fi
if sed -n 's/^\[[0-9]*\] #[0-9]* ([a-z]*) — //p' <<<"$found" | grep -qxF -- "$title"; then
  echo "lesson already saved: $title"; exit 0
fi

if ! out="$("$ENGRAM" save "$title" "$body" --type decision --project shift-desoc 2>&1)"; then
  echo "engram save failed: $out"; exit 1
fi
echo "$out"
id="$(sed -n 's/^Memory saved: #\([0-9][0-9]*\).*/\1/p' <<<"$out")"
[[ "$id" =~ ^[0-9]+$ ]] || { echo "engram save failed: no id in: $out"; exit 1; }
if "$ENGRAM" search "$title" --project shift-desoc --limit 50 2>/dev/null | grep -q "#$id "; then
  echo "lesson #$id saved"; exit 0
fi
echo "engram save not confirmed by search for #$id"; exit 1
