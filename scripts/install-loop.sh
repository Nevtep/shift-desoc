#!/usr/bin/env bash
# Create or update the two Shift cron jobs deterministically (idempotent):
#
#   Shift autonomous development loop  — daily 06:00, monitor-script preflight
#       (shift-dev-monitor.sh): zero-token STOP on open-PR limit / auth / lock;
#       re-armed by a new day or a new origin/main.
#   Shift merge watcher                — every 5 minutes, monitor-script
#       (shift-merge-watch.sh): wakes the agent only when a PR merged; the
#       agent runs shift-post-merge-learning and then triggers the dev loop.
#
# Job ids are written to /opt/data/shift/jobs.env for the skills.
set -euo pipefail

export HERMES_HOME="${HERMES_HOME:-/opt/data}"
# Everything written here belongs to the agent. The image stays USER root, so a
# root caller re-runs this script as hermes.
if [[ "$(id -u)" -eq 0 ]] && id hermes >/dev/null 2>&1; then
  exec runuser -u hermes -- env HOME="$HERMES_HOME" bash "${BASH_SOURCE[0]}" "$@"
fi
export HOME="${HOME:-$HERMES_HOME}"
REPO="${SHIFT_REPO_FULL_NAME:-Nevtep/shift-desoc}"
REPO_DIR="${SHIFT_REPO_DIR:-/workspace/shift}"
STATE_DIR="$HERMES_HOME/shift"
SCRIPTS_SRC=/opt/shift-hermes/bootstrap/scripts
SCRIPTS_DST="$HERMES_HOME/scripts"
DEV_SCHEDULE="${SHIFT_DEV_LOOP_SCHEDULE:-0 6 * * *}"
WATCH_SCHEDULE="${SHIFT_MERGE_WATCH_SCHEDULE:-*/5 * * * *}"
DELIVER="${SHIFT_CRON_DELIVER:-telegram}"
[[ -n "${TELEGRAM_BOT_TOKEN:-}" ]] || DELIVER=local

cd "$REPO_DIR"

# Validate core capabilities before scheduling.
hermes status >/dev/null
test -n "${LINEAR_API_KEY:-}" || { echo "LINEAR_API_KEY is required" >&2; exit 1; }
gh repo view "$REPO" >/dev/null

mkdir -p "$STATE_DIR" "$SCRIPTS_DST"
install -m 0755 "$SCRIPTS_SRC"/shift-*.sh "$SCRIPTS_DST"/

# Prime the merge watcher so already-merged PRs are not "learned" retroactively.
if [[ ! -s "$STATE_DIR/merged-prs.seen" ]]; then
  gh pr list --repo "$REPO" --state merged --base main --limit 100 --json number --jq '.[].number' \
    | sort -n > "$STATE_DIR/merged-prs.seen"
  echo "Primed merged-prs.seen with $(wc -l < "$STATE_DIR/merged-prs.seen") PRs"
fi
# The cycle lock is deliberately left alone: removing it here would let a
# second cycle start while one is running. shift-dev-monitor.sh already treats
# locks older than 4 hours as stale.

job_id_by_name() {
  /opt/hermes/.venv/bin/python - "$1" <<'PY'
import json, sys, os
path = os.path.join(os.environ.get("HERMES_HOME", "/opt/data"), "cron", "jobs.json")
try:
    data = json.load(open(path))
except FileNotFoundError:
    sys.exit(0)
jobs = data if isinstance(data, list) else data.get("jobs", data)
if isinstance(jobs, dict):
    jobs = list(jobs.values())
for job in jobs:
    if job.get("name") == sys.argv[1]:
        print(job["id"]); break
PY
}

DEV_PROMPT='Run one complete Shift autonomous development cycle now. The MONITOR block above is the preflight: if it says PREFLIGHT=STOP, reply exactly [SILENT] and do nothing else. Otherwise stop after opening one audited PR, waiting because of the open-PR limit, finding no safe issue, or requiring human input.'
WATCH_PROMPT='First, if the MONITOR block has a SKILL_PERSIST= line (a skill edit captured as a PR, or a failed capture), handle it as shift-post-merge-learning step 0 says: create the Linear issue and link it, or report the failure to the human. Second, if the MONITOR block has a REVIEW_REQUESTS: section (a CODEOWNER mention of the bot, or a PR a CODEOWNER closed without merging), handle every key as shift-post-merge-learning step 0b says, even when no PR merged, and acknowledge each key with shift-merge-ack.sh only after its action and lesson are confirmed. PRs merged into main and not yet acknowledged are listed under PENDING_MERGED_PRS in the MONITOR block. If that list is "(none)" or STATUS=ERROR and there is no SKILL_PERSIST= line and no REVIEW_REQUESTS: section, reply exactly [SILENT] and do nothing else; if there is one, stop after steps 0 and 0b when no PR is pending. Otherwise follow shift-post-merge-learning for exactly those PRs: sync the checkout, learn from the reviews and post-audit fixes, persist the lessons, hand over with shift-dev-loop-handoff.sh (DEV_LOOP=skipped_paused means the loop is paused on purpose: it is not an error, do not resume the loop and do not count it as a failure), and acknowledge the PRs with shift-merge-ack.sh as your last step. If the block says RETRY_EXHAUSTED=1, do not retry: report to the human that learning for those PRs or requests keeps failing and why.'

# Sets UPSERT_ID. Deliberately NOT called through command substitution: Bash
# disables errexit inside $(...), so a failing `hermes cron create/edit` would
# be swallowed and an empty id written to jobs.env. Progress goes to stderr.
UPSERT_ID=""
upsert() {
  local name="$1" schedule="$2" monitor="$3" prompt="$4"; shift 4
  local id
  id="$(job_id_by_name "$name")" || { echo "ERROR: could not read cron jobs" >&2; exit 1; }
  if [[ -n "$id" ]]; then
    hermes cron edit "$id" --schedule "$schedule" --prompt "$prompt" \
      --monitor-script "$monitor" --workdir "$REPO_DIR" --deliver "$DELIVER" "$@" >/dev/null \
      || { echo "ERROR: hermes cron edit failed for $name ($id)" >&2; exit 1; }
    echo "updated $name ($id)" >&2
  else
    hermes cron create "$schedule" "$prompt" --name "$name" --monitor-script "$monitor" \
      --workdir "$REPO_DIR" --deliver "$DELIVER" "$@" >/dev/null \
      || { echo "ERROR: hermes cron create failed for $name" >&2; exit 1; }
    id="$(job_id_by_name "$name")" || { echo "ERROR: could not read cron jobs" >&2; exit 1; }
    [[ -n "$id" ]] || { echo "ERROR: $name was not created (no job id found)" >&2; exit 1; }
    echo "created $name ($id)" >&2
  fi
  UPSERT_ID="$id"
}

loaded_skills="$(COLUMNS=250 hermes skills list --source local --enabled-only 2>/dev/null || true)"
skill_args() { # emit --skill <name> for each loaded skill; warn for the rest
  local out=()
  for s in "$@"; do
    if grep -qw -- "$s" <<<"$loaded_skills"; then out+=(--skill "$s")
    else echo "WARNING: skill $s not loaded yet (not in main?); attach it by re-running install-loop.sh after it merges." >&2; fi
  done
  printf '%s\n' "${out[@]}"
}

# The supervisor only orchestrates (selection, delegation, reports, PR
# publication); the heavy reasoning runs in Claude Code sessions on the
# subscription. Sonnet 5.5 costs half of Opus 5.5 per token. Override with
# SHIFT_DEV_LOOP_MODEL / SHIFT_DEV_LOOP_PROVIDER, or set it empty to follow the
# profile's default model.
SHIFT_DEV_LOOP_MODEL="${SHIFT_DEV_LOOP_MODEL-claude-sonnet-5-5}"
model_args=()
[[ -n "$SHIFT_DEV_LOOP_MODEL" ]] && model_args=(--model "$SHIFT_DEV_LOOP_MODEL" --provider "${SHIFT_DEV_LOOP_PROVIDER:-anthropic}")

mapfile -t dev_skills < <(skill_args shift-autonomous-development shift-runtime-tools shift-learning-governance)
mapfile -t watch_skills < <(skill_args shift-post-merge-learning shift-learning-governance shift-runtime-tools)
upsert "Shift autonomous development loop" "$DEV_SCHEDULE" shift-dev-monitor.sh "$DEV_PROMPT" \
  "${dev_skills[@]}" "${model_args[@]}"
dev_id="$UPSERT_ID"
upsert "Shift merge watcher" "$WATCH_SCHEDULE" shift-merge-watch.sh "$WATCH_PROMPT" \
  "${watch_skills[@]}"
watch_id="$UPSERT_ID"

# Replaced by rename: an earlier root run may have left a file hermes cannot
# open for writing.
cat > "$STATE_DIR/jobs.env.next" <<EOF
DEV_LOOP_JOB_ID=$dev_id
MERGE_WATCH_JOB_ID=$watch_id
EOF
mv -f "$STATE_DIR/jobs.env.next" "$STATE_DIR/jobs.env"
echo "jobs.env: DEV_LOOP_JOB_ID=$dev_id MERGE_WATCH_JOB_ID=$watch_id"

hermes cron list
