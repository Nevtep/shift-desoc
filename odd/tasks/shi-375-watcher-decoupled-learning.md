# SHI-375 Merge watcher: post-merge learning must not depend on the paused development loop

## Objective
Post-merge learning runs, saves its lessons and acknowledges the PRs whatever the state of the development loop job.

## Problem
The watcher hands each merged PR to `shift-post-merge-learning`. Its step 3 triggered the development loop and step 4 acknowledged a PR only after the trigger was confirmed. The loop (87beaf8322ff) is paused on purpose, so `hermes cron run` answered `Job is paused/disabled`, nothing was confirmed, no PR was acknowledged, the retry rounds were spent (`RETRY_EXHAUSTED=1`) and the owner got a CRON_FAILURE on each cycle. Seven PRs were stuck: 240, 254, 258, 259, 264, 265, 266.

## Spec
- S1: `shift-dev-loop-handoff.sh` reads the job from `jobs.json`. Paused or disabled: prints `DEV_LOOP=skipped_paused`, logs it, exits 0, never calls `hermes`. Active: triggers and confirms a new `source=direct` execution (60 s). Missing job, unreadable ledger or unconfirmed trigger: `DEV_LOOP=failed`, exit 1.
- S2: `shift-lesson-save.sh` saves one lesson from the two files, idempotent by exact title, confirmed by the returned id and a search; any failure exits non-zero.
- S3: `shift-lesson-check.sh <pr>`: 0 lesson exists, 1 none, 2 Engram unreadable.
- S4: `shift-merge-ack.sh` refuses a numeric PR with no lesson, or with Engram unreadable. Request keys are unchanged.
- S5: the skill (steps 2 to 4) and the watcher prompt use the scripts; `skipped_paused` is not an error.
- S6: regression tests for both loop states, a duplicate lesson, an Engram failure and the acknowledge gate.

## Tasks
- T1 (S6): `merge-learning-decoupled.test.sh`, 20 checks red first (the scripts did not exist).
- T2 (S1 to S4): the three scripts and the gate in `shift-merge-ack.sh`.
- T3 (S5): skill text and `WATCH_PROMPT`; `post-merge-learning-contract.test.sh` and `dev-loop-trigger.test.sh` now check the script, not the skill snippet.

## Non-goals
The loop is not resumed and its job is not touched. No memory is deleted and no pending entry is discarded. Review-request handling is unchanged.

## Checks
`merge-learning-decoupled`, `post-merge-learning-contract`, `dev-loop-trigger`, `review-requests`, `skill-governance-contract`, `skill-persist`, `memory-snapshot` shell tests.

## Deployment
The watcher runs the copies in `$HERMES_HOME/scripts` and the prompt stored in the job. The change is live only after the scripts are installed (`bootstrap.sh`) and `scripts/install-loop.sh` has refreshed the prompt. Until then the recovery of the stuck PRs is done by hand with the same scripts.

## Log
- Red first: 20 of 20 new checks failed. Green after T2 and T3, with the two older tests adapted: the trigger guarantees moved from the skill text to the script.

Risk: medium. It changes the acknowledgement gate of the watcher; a wrong gate would either stall PRs (visible, retried) or acknowledge without a lesson (now refused).
