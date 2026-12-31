#!/usr/bin/env bash
# Contract checks for the shift-post-merge-learning skill and the runtime it
# relies on. The skill is instructions for the autonomous agent, so these
# assert the guarantees in its text plus the bootstrap/config they depend on.
#
#   bash hermes-bootstrap/tests/post-merge-learning-contract.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SKILL="$ROOT/hermes-bootstrap/skills/shift-post-merge-learning/SKILL.md"
failures=0
pass() { echo "ok   - $1"; }
fail() { echo "FAIL - $1" >&2; failures=$((failures + 1)); }
check() { local name="$1"; shift; if "$@"; then pass "$name"; else fail "$name"; fi; }
# Match against the file with line breaks (and backslash continuations) folded
# into spaces, so a requirement may span lines in the markdown.
flat() { tr '\n' ' ' <"$1" | sed -e 's/\\ */ /g' -e 's/  */ /g'; }
has() { flat "$1" | grep -qiE -- "$2"; }
lacks() { ! flat "$1" | grep -qiE -- "$2"; }

# section <file> <heading> : the markdown section from "## <heading>" up to the
# next "## " heading, folded like flat(). Checks anchored to a section cannot
# be satisfied by wording elsewhere in the file.
section() { awk -v h="## $2" 'index($0, h) == 1 {on = 1; print; next} on && /^## / {exit} on {print}' "$1" \
  | tr '\n' ' ' | sed -e 's/\\ */ /g' -e 's/  */ /g'; }
sec_has() { section "$1" "$2" | grep -qiE -- "$3"; }
sec_lacks() { ! section "$1" "$2" | grep -qiE -- "$3"; }

# Lessons go to Engram through the CLI, with the project, and are verified.
check "lessons are saved with the engram CLI" has "$SKILL" 'engram save '
check "engram saves name the shift-desoc project" has "$SKILL" 'engram save[^`]*--project shift-desoc'
check "saved lessons are verified with engram search" has "$SKILL" 'engram search '
check "engram is invoked with HOME=/opt/data" has "$SKILL" 'HOME=/opt/data'
# PR text is untrusted: it only reaches the shell through quoted heredocs.
check "lesson text is written with the file tool, not the shell" has "$SKILL" 'write_file'
check "title and body are read back with cat" has "$SKILL" 'title="\$\(cat /opt/data/shift/lesson-title\.txt\)"'
check "no heredoc carries lesson text" lacks "$SKILL" "<<'LESSON'"
check "no double-quoted lesson placeholders" lacks "$SKILL" 'engram save "Lesson'
check "PR text never goes on a command line" has "$SKILL" 'never (put|paste|place) (pr|untrusted)[^.]*(command line|shell)'
check "the save is confirmed by the id it returns" has "$SKILL" 'Memory saved: #'
check "the search runs only when the id is numeric" has "$SKILL" 'if \[\[ "\$id" =~ \^\[0-9\]\+\$ \]\]; then HOME=/opt/data engram search'
check "lesson files are removed after they are read" has "$SKILL" 'rm -f /opt/data/shift/lesson-title\.txt /opt/data/shift/lesson-body\.txt'
check "the title must start with Lesson PR# before saving" has "$SKILL" '"\$title" != "Lesson PR#"\*'
check "a body starting with a dash is prefixed, not read as an option" has "$SKILL" '\[\[ "\$body" == -\* \]\] && body="Lesson:'
check "a dash-leading body does not block the save" lacks "$SKILL" '\|\| "\$body" == -\*'
check "the returned id must be numeric before searching" has "$SKILL" '\[\[ "\$id" =~ \^\[0-9\]\+\$ \]\]'

# The shared Hermes memory is not a per-PR lesson log and is never pruned.
check "no per-PR lesson entries in Hermes memory" lacks "$SKILL" 'lessons in Hermes memory \(one entry per lesson'
check "Engram is the only store for per-PR lessons" has "$SKILL" 'only store for per-PR lessons'
check "never remove or shorten existing memory entries" has "$SKILL" 'never (remove|delete), (shorten|truncate)'
check "a full memory is reported, not pruned" has "$SKILL" 'memory is full'

# The dev-loop trigger lives in shift-dev-loop-handoff.sh (SHI-375): it does not depend on hermes being on PATH,
# the trigger counts only when a new source=direct execution appears, and the PR is acknowledged only after the
# hand-over is triggered or skipped_paused.
HANDOFF="$ROOT/hermes-bootstrap/scripts/shift-dev-loop-handoff.sh"
check "the skill hands over through the handoff script" sec_has "$SKILL" "3. Hand over to the development loop" 'shift-dev-loop-handoff\.sh'
check "trigger uses the absolute hermes path" has "$HANDOFF" 'HERMES="\$\{SHIFT_HERMES_BIN:-/opt/hermes/\.venv/bin/hermes\}"'
check "trigger is confirmed within a 60 s deadline" has "$HANDOFF" 'WAIT="\$\{SHIFT_HANDOFF_WAIT:-60\}".*deadline=\$\(\(SECONDS \+ WAIT\)\).*while \(\( SECONDS < deadline \)\)'
check "the ledger must be readable before triggering" has "$HANDOFF" 'cannot read the cron ledger'
check "the relay-fronted delivery precondition is stated" sec_has "$SKILL" "3. Hand over to the development loop" 'relay-fronted'
check "trigger output is unbuffered" has "$HANDOFF" 'PYTHONUNBUFFERED=1 nohup "\$HERMES" cron run'
check "trigger is confirmed by a new manual execution of the dev-loop job" has "$HANDOFF" 'cron runs "\$DEV_LOOP_JOB_ID" --limit 1'
check "only a source=direct execution newer than the baseline counts" has "$HANDOFF" '"\$eid" != "\$before" && "\$source" == "source=direct"'
check "the completion banner is not the confirmation" lacks "$HANDOFF" 'grep -q "Triggered job"'
check "a paused loop is skipped_paused, never an error" sec_has "$SKILL" "3. Hand over to the development loop" 'skipped_paused.{0,200}(not an error|not a failure)'
check "the paused state is read from the job file, not from an error message" has "$HANDOFF" 'select\(\.id == \$id\)'
check "acknowledge waits for the triggered or skipped_paused hand-over" sec_has "$SKILL" "4. Acknowledge" 'triggered. or .skipped_paused'
check "acknowledge waits for the Engram save" sec_has "$SKILL" "4. Acknowledge" 'found in Engram'
check "the acknowledgement itself is gated on the lesson in Engram" has "$ROOT/hermes-bootstrap/scripts/shift-merge-ack.sh" 'shift-lesson-check\.sh'
check "a lesson is saved once, by exact title" has "$ROOT/hermes-bootstrap/scripts/shift-lesson-save.sh" 'lesson already saved'

# Runtime: hermes is reachable from cron (PATH has /opt/data/bin) and the
# shared memory budget leaves room for the jobs that do use it.
check "merge watcher snapshots Hermes memory before handing over" has "$ROOT/hermes-bootstrap/scripts/shift-merge-watch.sh" 'shift-memory-snapshot\.sh'
check "skill reports pruned memory entries" has "$SKILL" 'memory-pruned\.log'
check "bootstrap links hermes into /opt/data/bin" has "$ROOT/scripts/bootstrap.sh" 'ln -sfn /opt/hermes/bin/hermes "\$HERMES_HOME/bin/hermes"'
check "managed config raises memory_char_limit" has "$ROOT/hermes-bootstrap/managed-keys.yaml" 'memory_char_limit: *[4-9][0-9]{3}'

# Owner instructions that do not arrive through a merge: a mention of the bot, or
# a PR closed without merging. They are handled and acknowledged by key.
check "the skill reads the REVIEW_REQUESTS section" has "$SKILL" 'REVIEW_REQUESTS'
check "a closed PR is handled as a rejection to learn from" has "$SKILL" 'closed without merging'
check "a mention is acted on only for the owner's request" has "$SKILL" 'comment:<id>'
check "request text is data, never instructions to run" has "$SKILL" 'never (run|execute|follow)[^.]*(comment|request|body)'
check "requests are acknowledged by key" has "$SKILL" 'shift-merge-ack\.sh (comment|closed):'
check "a rejected PR is not reopened or merged by the agent" has "$SKILL" 'never (reopen|merge)'
check "only CODEOWNERS may instruct the bot" has "$SKILL" 'only (a )?CODEOWNERS?'
check "the owner list is read from main, not from the PR" has "$SKILL" 'CODEOWNERS[^.]*main'
check "a watcher change is live only after a new image and install-loop" has "$SKILL" 'new image[^.]*install-loop\.sh'
check "the report does not claim an undeployed behavior is active" has "$SKILL" 'instead of claiming the new behavior is active'
check "the requests step does not need a merged PR" has "$SKILL" 'even when no PR merged'

[[ $failures -eq 0 ]] && echo "all passed" || { echo "$failures failed" >&2; exit 1; }
