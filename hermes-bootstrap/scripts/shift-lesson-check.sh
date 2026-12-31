#!/usr/bin/env bash
# Does Engram hold a post-merge lesson for a PR?
#
#   shift-lesson-check.sh <pr-number>
#
#   exit 0  a lesson titled "Lesson PR#<n>/..." exists in project shift-desoc
#   exit 1  none
#   exit 2  Engram could not be read (a real error, never "no lesson")
set -uo pipefail
export HOME="${HOME:-/opt/data}"
ENGRAM="${SHIFT_ENGRAM_BIN:-engram}"
pr="${1:-}"
[[ "$pr" =~ ^[0-9]+$ ]] || { echo "usage: $0 <pr-number>" >&2; exit 2; }

if ! out="$("$ENGRAM" search "PR#$pr" --project shift-desoc --limit 50 2>&1)"; then
  echo "engram search failed: $out" >&2; exit 2
fi
if sed -n 's/^\[[0-9]*\] #[0-9]* ([a-z]*) — //p' <<<"$out" | grep -q "^Lesson PR#${pr}/"; then
  exit 0
fi
exit 1
