#!/usr/bin/env bash
# Hand a merged PR over to the development loop, without making post-merge learning depend on it.
#
#   DEV_LOOP=skipped_paused   the loop job is paused or disabled on purpose: nothing is triggered, hermes is
#                             never called, the line is logged and the exit code is 0. This is not an error
#                             and it does not hold the acknowledgement back.
#   DEV_LOOP=triggered        the job was active; a new source=direct execution was confirmed within the wait.
#   DEV_LOOP=failed           the job is missing, the ledger is unreadable or the trigger was not confirmed:
#                             a real failure, exit 1.
#
# The job id comes from $SHIFT_STATE_DIR/jobs.env (DEV_LOOP_JOB_ID); the paused state is read from the job file,
# never inferred from an error message of `hermes cron run`.
set -uo pipefail
HERMES_HOME="${HERMES_HOME:-/opt/data}"
STATE_DIR="${SHIFT_STATE_DIR:-$HERMES_HOME/shift}"
JOBS_FILE="${SHIFT_JOBS_FILE:-$HERMES_HOME/cron/jobs.json}"
HERMES="${SHIFT_HERMES_BIN:-/opt/hermes/.venv/bin/hermes}"
WAIT="${SHIFT_HANDOFF_WAIT:-60}"
LOG="$STATE_DIR/dev-loop-handoff.log"
mkdir -p "$STATE_DIR"

note() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >>"$LOG"; }
fail() { echo "DEV_LOOP=failed"; echo "$1"; note "failed: $1"; exit 1; }

# shellcheck disable=SC1091
[[ -r "$STATE_DIR/jobs.env" ]] && source "$STATE_DIR/jobs.env"
[[ -n "${DEV_LOOP_JOB_ID:-}" ]] || fail "DEV_LOOP_JOB_ID is not set in $STATE_DIR/jobs.env"
[[ -r "$JOBS_FILE" ]] || fail "cannot read the job file $JOBS_FILE"

job="$(jq -c --arg id "$DEV_LOOP_JOB_ID" '(.jobs // .)[] | select(.id == $id)' "$JOBS_FILE" 2>/dev/null)" \
  || fail "cannot parse the job file $JOBS_FILE"
[[ -n "$job" ]] || fail "the development loop job $DEV_LOOP_JOB_ID does not exist"

if [[ "$(jq -r '.enabled' <<<"$job")" != "true" || "$(jq -r '.state // ""' <<<"$job")" == "paused" ]]; then
  echo "DEV_LOOP=skipped_paused"
  echo "the development loop $DEV_LOOP_JOB_ID is paused or disabled on purpose; the hand-over is skipped, not failed"
  note "skipped_paused job=$DEV_LOOP_JOB_ID"
  exit 0
fi

newest() { "$HERMES" cron runs "$DEV_LOOP_JOB_ID" --limit 1 2>/dev/null | head -n 1; }
if ! out="$("$HERMES" cron runs "$DEV_LOOP_JOB_ID" --limit 1 2>/dev/null)"; then
  fail "cannot read the cron ledger"
fi
before_line="$(head -n 1 <<<"$out")"
if [[ "$before_line" != "No cron execution attempts recorded." && ! "$before_line" =~ ^[0-9a-f]+[[:space:]] ]]; then
  fail "cannot read the cron ledger: $before_line"
fi
before="${before_line%% *}"

cli_log="$STATE_DIR/dev-loop-trigger.log"
PYTHONUNBUFFERED=1 nohup "$HERMES" cron run --accept-hooks "$DEV_LOOP_JOB_ID" >"$cli_log" 2>&1 &
pid=$!
triggered=""
deadline=$((SECONDS + WAIT))
while (( SECONDS < deadline )); do
  alive=1; kill -0 "$pid" 2>/dev/null || alive=0
  read -r eid status _ source _ <<<"$(newest)"
  if [[ -n "$eid" && "$eid" != "$before" && "$source" == "source=direct" ]]; then
    [[ "$status" =~ ^(claimed|running|completed)$ ]] && triggered="$eid"
    break
  fi
  (( alive )) || break
  sleep 1
done
if [[ -n "$triggered" ]]; then
  echo "DEV_LOOP=triggered"
  echo "dev loop triggered: execution $triggered"
  note "triggered job=$DEV_LOOP_JOB_ID execution=$triggered"
  exit 0
fi
cat "$cli_log" 2>/dev/null | head -n 20
fail "the trigger was not confirmed by a new direct execution"
