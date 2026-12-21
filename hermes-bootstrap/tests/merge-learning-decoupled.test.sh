#!/usr/bin/env bash
# SHI-375: post-merge learning is independent of the development loop.
#   - a paused or disabled loop is "skipped_paused": exit 0, no hermes call, no retry spent
#   - an active loop is triggered and the new direct execution confirmed; anything else fails
#   - a lesson is saved once (idempotent by title) and confirmed by the id and a search
#   - a PR is acknowledged only when Engram holds its lesson
#
#   bash hermes-bootstrap/tests/merge-learning-decoupled.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SC="$ROOT/hermes-bootstrap/scripts"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
need() { [[ -f "$1" ]] || { fail "missing $1"; return 1; }; }

HANDOFF="$SC/shift-dev-loop-handoff.sh"; SAVE="$SC/shift-lesson-save.sh"; CHECK="$SC/shift-lesson-check.sh"; ACK="$SC/shift-merge-ack.sh"
for f in "$HANDOFF" "$SAVE" "$CHECK"; do need "$f" || true; done

mkdir -p "$WORK/state" "$WORK/bin"
echo "DEV_LOOP_JOB_ID=dev" >"$WORK/state/jobs.env"

# Fake hermes: `cron runs` prints the newest row of $WORK/runs; `cron run` follows $WORK/mode.
cat >"$WORK/bin/hermes" <<FAKE
#!/usr/bin/env bash
echo "\$@" >>"$WORK/hermes-calls"
if [[ "\$1 \$2" == "cron runs" ]]; then
  [[ -s "$WORK/runs" ]] && tail -n 1 "$WORK/runs" || echo "No cron execution attempts recorded."
  exit 0
fi
case "\$(cat "$WORK/mode")" in
  ok)     sleep 1; echo "bbbb1111  running    job=dev  source=direct  2026-12-21T03:00:01" >>"$WORK/runs"; sleep 5;;
  silent) echo "Triggered job: dev (dev)";;
esac
FAKE
chmod +x "$WORK/bin/hermes"

# Fake engram: a flat file of observations, ids from 1. SHIFT_FAKE_ENGRAM_DOWN makes every call fail.
cat >"$WORK/bin/engram" <<FAKE
#!/usr/bin/env bash
db="$WORK/engram.db"; touch "\$db"
[[ -e "$WORK/engram-down" ]] && { echo "database is locked" >&2; exit 1; }
case "\$1" in
  save) n=\$(( \$(wc -l <"\$db") + 1 )); printf '%s\t%s\n' "\$n" "\$2" >>"\$db"; echo "Memory saved: #\$n \"\$2\" (decision)";;
  search) c=0; echo "Found matches:"; while IFS=\$'\t' read -r id t; do c=\$((c+1)); echo "[\$c] #\$id (decision) — \$t"; echo "    body"; done <"\$db";;
esac
FAKE
chmod +x "$WORK/bin/engram"

env_run() { env -i PATH="/usr/bin:/bin" HOME="$WORK" SHIFT_STATE_DIR="$WORK/state" SHIFT_HERMES_BIN="$WORK/bin/hermes" \
  SHIFT_ENGRAM_BIN="$WORK/bin/engram" SHIFT_JOBS_FILE="$WORK/jobs.json" SHIFT_HANDOFF_WAIT=20 "$@"; }
jobs_file() { printf '{"jobs":[{"id":"dev","enabled":%s,"state":"%s"}]}\n' "$1" "$2" >"$WORK/jobs.json"; }

# ---- the hand-over -------------------------------------------------------
jobs_file false paused; echo ok >"$WORK/mode"; : >"$WORK/hermes-calls"; : >"$WORK/runs"
set +e; out="$(env_run bash "$HANDOFF" 2>&1)"; rc=$?; set -e
[[ $rc -eq 0 ]] && grep -q "DEV_LOOP=skipped_paused" <<<"$out" && pass "a paused loop is skipped_paused and exits 0" || fail "paused: rc=$rc out=[$out]"
[[ ! -s "$WORK/hermes-calls" ]] && pass "a paused loop never calls hermes (no trigger, no retry spent)" || fail "hermes was called for a paused loop"
grep -q "skipped_paused" "$WORK/state/dev-loop-handoff.log" 2>/dev/null && pass "the skip is recorded in the hand-over log" || fail "no log line for the skip"

jobs_file false disabled
set +e; out="$(env_run bash "$HANDOFF" 2>&1)"; rc=$?; set -e
[[ $rc -eq 0 ]] && grep -q "skipped_paused" <<<"$out" && pass "a disabled loop is also skipped_paused" || fail "disabled: rc=$rc out=[$out]"

jobs_file true scheduled; : >"$WORK/hermes-calls"; echo "aaaa0000  completed  job=dev  source=direct  2026-12-20T03:00:00" >"$WORK/runs"
set +e; out="$(env_run bash "$HANDOFF" 2>&1)"; rc=$?; set -e
[[ $rc -eq 0 ]] && grep -q "dev loop triggered: execution bbbb1111" <<<"$out" && pass "an active loop is triggered and the new direct execution confirmed" || fail "active: rc=$rc out=[$out]"

echo silent >"$WORK/mode"; echo "aaaa0000  completed  job=dev  source=direct  2026-12-20T03:00:00" >"$WORK/runs"
set +e; out="$(env_run bash "$HANDOFF" 2>&1)"; rc=$?; set -e
[[ $rc -ne 0 ]] && grep -q "DEV_LOOP=failed" <<<"$out" && pass "an active loop whose trigger is not confirmed is a real failure" || fail "unconfirmed: rc=$rc out=[$out]"

printf '{"jobs":[]}\n' >"$WORK/jobs.json"
set +e; out="$(env_run bash "$HANDOFF" 2>&1)"; rc=$?; set -e
[[ $rc -ne 0 ]] && pass "a missing loop job is a real failure, not a skip" || fail "missing job treated as ok: [$out]"

# ---- the lesson ----------------------------------------------------------
: >"$WORK/engram.db"; rm -f "$WORK/engram-down"
title="Lesson PR#240/SHI-123: pacing"
printf '%s' "$title" >"$WORK/t.txt"; printf 'what happened' >"$WORK/b.txt"
set +e; out="$(env_run bash "$SAVE" "$WORK/t.txt" "$WORK/b.txt" 2>&1)"; rc=$?; set -e
[[ $rc -eq 0 ]] && grep -q "lesson #1 saved" <<<"$out" && pass "a lesson is saved and confirmed by id and search" || fail "save: rc=$rc out=[$out]"
printf '%s' "$title" >"$WORK/t.txt"; printf 'what happened' >"$WORK/b.txt"
set +e; out="$(env_run bash "$SAVE" "$WORK/t.txt" "$WORK/b.txt" 2>&1)"; rc=$?; set -e
[[ $rc -eq 0 ]] && grep -q "already saved" <<<"$out" && [[ "$(wc -l <"$WORK/engram.db")" -eq 1 ]] && pass "saving the same lesson again does not duplicate it" || fail "duplicate: rc=$rc out=[$out] rows=$(wc -l <"$WORK/engram.db")"
[[ ! -e "$WORK/t.txt" && ! -e "$WORK/b.txt" ]] && pass "the lesson files are removed after they are read" || fail "lesson files left behind"

printf '%s' "not a lesson title" >"$WORK/t.txt"; printf 'x' >"$WORK/b.txt"
set +e; out="$(env_run bash "$SAVE" "$WORK/t.txt" "$WORK/b.txt" 2>&1)"; rc=$?; set -e
[[ $rc -ne 0 ]] && pass "a title that does not start with Lesson PR# is refused" || fail "bad title accepted"

touch "$WORK/engram-down"
printf '%s' "Lesson PR#254/SHI-362: x" >"$WORK/t.txt"; printf 'x' >"$WORK/b.txt"
set +e; out="$(env_run bash "$SAVE" "$WORK/t.txt" "$WORK/b.txt" 2>&1)"; rc=$?; set -e
[[ $rc -ne 0 ]] && pass "an Engram failure while saving is a real error" || fail "engram down but save returned ok"
rm -f "$WORK/engram-down"

# ---- the check -----------------------------------------------------------
set +e; env_run bash "$CHECK" 240 >/dev/null 2>&1; rc=$?; set -e
[[ $rc -eq 0 ]] && pass "check: a PR with a lesson exits 0" || fail "check present: rc=$rc"
set +e; env_run bash "$CHECK" 24 >/dev/null 2>&1; rc=$?; set -e
[[ $rc -eq 1 ]] && pass "check: PR#24 does not match PR#240 (exits 1)" || fail "check prefix clash: rc=$rc"
touch "$WORK/engram-down"
set +e; env_run bash "$CHECK" 240 >/dev/null 2>&1; rc=$?; set -e
[[ $rc -eq 2 ]] && pass "check: an unreadable Engram exits 2, not 1" || fail "check down: rc=$rc"
rm -f "$WORK/engram-down"

# ---- the acknowledge gate --------------------------------------------------
printf '240\t1\n254\t1\n' >"$WORK/state/merged-prs.pending"; : >"$WORK/state/merged-prs.seen"
set +e; env_run bash "$ACK" 254 >/dev/null 2>&1; rc=$?; set -e
[[ $rc -ne 0 ]] && ! grep -qx 254 "$WORK/state/merged-prs.seen" && grep -q '^254' "$WORK/state/merged-prs.pending" && pass "a PR without a lesson is not acknowledged and stays pending" || fail "ack without lesson: rc=$rc"
set +e; env_run bash "$ACK" 240 >/dev/null 2>&1; rc=$?; set -e
[[ $rc -eq 0 ]] && grep -qx 240 "$WORK/state/merged-prs.seen" && ! grep -q '^240' "$WORK/state/merged-prs.pending" && pass "a PR with a lesson is acknowledged" || fail "ack with lesson: rc=$rc"
touch "$WORK/engram-down"
set +e; env_run bash "$ACK" 254 >/dev/null 2>&1; rc=$?; set -e
[[ $rc -ne 0 ]] && ! grep -qx 254 "$WORK/state/merged-prs.seen" && pass "an unreadable Engram blocks the acknowledgement" || fail "ack with engram down: rc=$rc"
rm -f "$WORK/engram-down"
set +e; env_run bash "$ACK" comment:701 >/dev/null 2>&1; rc=$?; set -e
[[ $rc -eq 0 ]] && grep -qx "comment:701" "$WORK/state/merged-prs.seen" && pass "request keys are still acknowledged without a lesson" || fail "request key ack: rc=$rc"

# ---- the instructions the agent follows -----------------------------------
SKILL="$ROOT/hermes-bootstrap/skills/shift-post-merge-learning/SKILL.md"
INST="$ROOT/scripts/install-loop.sh"
flat() { tr '\n' ' ' <"$1" | sed -e 's/\\ */ /g' -e 's/  */ /g'; }
flat "$SKILL" | grep -qE 'shift-dev-loop-handoff\.sh' && pass "the skill hands over through the handoff script" || fail "skill does not call the handoff script"
flat "$SKILL" | grep -qE 'skipped_paused[^.]*(not an error|is not a failure)' && pass "the skill says skipped_paused is not an error" || fail "skill silent about skipped_paused"
flat "$SKILL" | grep -qE 'shift-lesson-save\.sh' && pass "the skill saves lessons through the idempotent script" || fail "skill does not use shift-lesson-save.sh"
flat "$INST" | grep -qE 'skipped_paused' && pass "the watcher prompt names skipped_paused" || fail "watcher prompt silent about skipped_paused"

[[ $failures -eq 0 ]] && echo "all passed" || { echo "$failures failed" >&2; exit 1; }
