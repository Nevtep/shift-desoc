#!/usr/bin/env bash
# Hermes cron MONITOR script for the "Shift merge watcher" job.
#
# Hermes hashes this script's stdout on every tick and only wakes the agent
# when the output changes, so the output must be stable between ticks.
#
# A merged PR is handed to the agent as PENDING and stays pending until the
# learning skill acknowledges it with shift-merge-ack.sh at the very end of
# its work (after the dev loop was triggered). If the agent run fails or is
# interrupted, the PR is NOT lost: the output gains a RETRY_ROUND that
# advances once per hour while the oldest pending PR is unacknowledged, which
# wakes the agent again. After MAX_ROUNDS the output switches (once) to
# RETRY_EXHAUSTED=1 so the agent reports it to a human instead of looping.
#
# State (STATE_DIR, default /opt/data/shift):
#   merged-prs.seen     acknowledged PR numbers, one per line
#   merged-prs.pending  "<number>\t<first-seen-epoch>" for unacknowledged PRs
set -euo pipefail
export HOME="${HOME:-/opt/data}"
REPO="${SHIFT_REPO_FULL_NAME:-Nevtep/shift-desoc}"
STATE_DIR="${SHIFT_STATE_DIR:-/opt/data/shift}"
SEEN="$STATE_DIR/merged-prs.seen"
PENDING="$STATE_DIR/merged-prs.pending"
MAX_ROUNDS="${SHIFT_MERGE_RETRY_ROUNDS:-6}"
mkdir -p "$STATE_DIR"
touch "$SEEN" "$PENDING"

# Turn uncommitted skill edits in the live checkout into a PR (best effort, never
# fails the hand-over). It prints SKILL_PERSIST=... lines only when something
# happened, so the output stays stable while idle.
persist_out="$(SHIFT_STATE_DIR="$STATE_DIR" bash "$(dirname "${BASH_SOURCE[0]}")/shift-skill-persist.sh" 2>/dev/null || true)"

# Only PRs merged into main, most recently updated first. A merge always
# bumps updatedAt, so a long-open PR that merges now is at the top of this
# window no matter how old its creation date is; 100 covers any downtime.
if ! merged="$(gh pr list --repo "$REPO" --state merged --base main --limit 100 \
      --search 'sort:updated-desc' \
      --json number,title,headRefName,mergeCommit \
      --jq '.[] | "\(.number)\t\(.mergeCommit.oid[0:7])\t\(.headRefName)\t\(.title)"' 2>/dev/null)"; then
  echo "STATUS=ERROR"
  echo "REASON=gh pr list failed (auth or network); nothing handed over"
  # A captured skill edit was already turned into a PR and the checkout restored:
  # the next tick has nothing left to print, so report it now or it is lost.
  [[ -n "$persist_out" ]] && echo "$persist_out"
  exit 0
fi

now="$(date +%s)"
new_lines=()
while IFS=$'\t' read -r number sha branch title; do
  [[ -n "$number" ]] || continue
  grep -qx "$number" "$SEEN" && continue
  if ! grep -q "^${number}"$'\t' "$PENDING"; then
    printf '%s\t%s\n' "$number" "$now" >> "$PENDING"
  fi
  new_lines+=("$number"$'\t'"$sha"$'\t'"$branch"$'\t'"$title")
done <<<"$merged"

# Owner instructions that do not come with a merge: a comment that mentions the
# bot, or a PR closed without merging that has human feedback. Empty (and so
# silent) when there are none or when gh fails; acknowledged by key.
requests_out="$(SHIFT_STATE_DIR="$STATE_DIR" bash "$(dirname "${BASH_SOURCE[0]}")/shift-review-requests.sh" 2>/dev/null || true)"

# Request keys get a first-seen time in the same pending file, so an interrupted
# step 0b is retried every hour (stdout alone would not change) and gives up
# after MAX_ROUNDS. Keys that are no longer listed, because they were answered
# elsewhere or aged out, are dropped; an acknowledgement removes its own key.
request_keys="$(grep -oE '^- (comment|closed):[0-9]+' <<<"$requests_out" | sed 's/^- //' || true)"
tmp_pending="$(mktemp)"
grep -vE '^(comment|closed):' "$PENDING" > "$tmp_pending" || true
while IFS= read -r key; do
  [[ -n "$key" ]] || continue
  first="$(grep -m1 "^${key}"$'\t' "$PENDING" | cut -f2 || true)"
  printf '%s\t%s\n' "$key" "${first:-$now}" >> "$tmp_pending"
done <<<"$request_keys"
mv "$tmp_pending" "$PENDING"

echo "STATUS=OK"
[[ -n "$persist_out" ]] && echo "$persist_out"
echo "PENDING_MERGED_PRS:"
if [[ ${#new_lines[@]} -eq 0 ]]; then
  echo "- (none)"
else
  printf '%s\n' "${new_lines[@]}" | sort -n | while IFS=$'\t' read -r number sha branch title; do
    echo "- #$number $sha $branch — $title"
  done
fi
[[ -n "$requests_out" ]] && echo "$requests_out"

# Nothing pending (merged or requested): stay idle, with no retry marker.
[[ ${#new_lines[@]} -gt 0 || -n "$request_keys" ]] || exit 0

oldest="$(sort -n -k2 "$PENDING" | head -1 | cut -f2)"
round=$(( (now - oldest) / 3600 ))
if (( round >= MAX_ROUNDS )); then
  echo "RETRY_EXHAUSTED=1"
else
  echo "RETRY_ROUND=$round"
fi

# Keep timestamped copies of the shared Hermes memory from before each agent
# session and log entries that disappeared since the previous copy, so a prune
# by a learning run can be noticed and restored (never fails the hand-over).
bash "$(dirname "${BASH_SOURCE[0]}")/shift-memory-snapshot.sh" \
  "${HERMES_HOME:-/opt/data}/memories/MEMORY.md" "$STATE_DIR" >/dev/null 2>&1 || true

# Sync the main checkout before the agent session starts: Hermes loads the
# development skills from it, so a merged skills PR is live for this run.
repo_dir="${SHIFT_REPO_DIR:-/workspace/shift}"
if [[ -d "$repo_dir/.git" ]] && [[ -z "$(git -C "$repo_dir" status --porcelain 2>/dev/null)" ]]; then
  git -C "$repo_dir" fetch -q origin --prune 2>/dev/null \
    && git -C "$repo_dir" switch -q main 2>/dev/null \
    && git -C "$repo_dir" reset -q --hard origin/main 2>/dev/null || true
fi
