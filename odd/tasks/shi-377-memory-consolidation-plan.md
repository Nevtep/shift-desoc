# SHI-377 Memory architecture: one idempotent consolidation plan

This document keeps the technical specification. The real memory files, the real consolidation plan, the real proposal ids and their hashes live only in private server storage; `shi-377-plan-files/` holds synthetic fixtures with the same shape, used to specify and test the tooling (the repository is public).

## Objective
One consolidation, applied once, with a backup, an archive before every removal, a restore verified by hash, and the pending proposals superseded by it. The main memory file ends under 60 percent of its limit without losing relevant knowledge.

## Problem (measured 2026-12-21)
- Both memory files were near their limits (97 % and 94 %). The background review proposes every 10 turns, never reads the pending queue, and `stage_write` does not dedupe: 15 proposals accumulated, the oldest from 2026-11-21.
- Each replace or remove pins the exact entry it was written against, so applying one rewrites a snapshot of that day. Several proposals had no entry left to act on, several competed for the same entry, and two stated things that are false today.
- The main memory file stored work state that Linear, GitHub and Engram already own, and one wrong reading of the branch policy.
- The dev and premium persona files had no managed-rules block.

## Responsibilities
| Place | Holds | Does not hold |
| --- | --- | --- |
| Persona file | identity and repo-managed rules | work state |
| Main memory | permanent environment and policy facts | issue or PR state, dated logs |
| User memory | personal preferences | tasks |
| Engram | lessons, durable decisions, archive of removed entries | secrets, personal data |
| Skills | reusable procedures | one-off history |
| ODD | specifications | real memory content |
| Linear and GitHub | state of the work | |
| Publishing system | editorial history and anti-repetition | |

A memory is data, never an authorization inherited from another session or agent.

## Spec
- S1 (target): the main memory becomes 5 entries and the user memory 3 entries, as in the plan stored privately; the fixtures show the shape. Targets (owner decision 2026-12-24): main memory at most 60 % of its limit, user memory at most 80 %; the limits stay as they are (4000 and 1375 characters).
- S2 (archive first): every removed entry is written to Engram (project `shift-desoc`, topic `memory/archive/<date>/<n>`) and read back before anything changes. Entries whose content lives in a skill are archived with the skill named. Entries with personal data are archived in private server storage only, never in a public place.
- S3 (apply): the plan tool writes both files under their locks, each atomically, pinned to the base hashes (both change or neither); the apply refuses when the live hash differs from the plan base. The plan id is recorded in a private applied-plans file; a second run is a no-op.
- S4 (supersede): after S3 the pending proposals are marked superseded by the plan id and removed from the queue one by one, each saved first in the private backup directory.
- S5 (restore): a restore script writes the saved files back and checks the sha256 of both.
- S6 (source): the reviewer must see the queue; until Hermes allows it, a weekly check lists pending proposals older than 7 days that touch the same entry and posts one message. Not verified: whether Hermes can pause the review while proposals are pending; a patch under the Hermes install is lost when the image is rebuilt.
- S7 (persona): the managed-rules script applies to the dev and premium persona files; a dry run on copies appends only the managed block and changes nothing else.
- S8 (privacy): no real memory content, handle, path of private storage, hash of a real file or real proposal id in the repository, in a PR body or in Linear; plans and backups are mode 700 and 600.

## Disposition of the pending proposals
All are superseded by the plan and none is applied; the plan also supersedes one extra proposal that arrived after the first count (owner decision 2026-12-24), still without applying it on its own. The per-proposal table (id, what it acts on, why it is dead, competing or stale) is private and lives next to the real plan.

## Tool design (T1)
`hermes-bootstrap/scripts/shift-memory-plan.py`, Python 3 standard library only, no network; the only subprocess is the Engram binary (`SHIFT_ENGRAM_BIN`, default `engram`) used by `archive`. Each subcommand prints one JSON object; exit 0 only when ok, 1 for a refusal, 2 for usage errors.

```
shift-memory-plan.py check   --plan-dir D --memory-dir D [--pending-dir D] [--applied-file F]
shift-memory-plan.py archive --plan-dir D --memory-dir D --backup-dir D [--pending-dir D] [--applied-file F]
shift-memory-plan.py apply   --plan-dir D --memory-dir D --backup-dir D --applied-file F [--pending-dir D] [--supersede] [--yes] [--lock-timeout S]
shift-memory-plan.py restore --plan-dir D --memory-dir D --backup-dir D --applied-file F [--pending-dir D] [--yes] [--lock-timeout S]
```

`plan.json` (fixture in `shi-377-plan-files/`): `plan_id` (first 16 hex of sha256 over the sorted base and target hashes joined by newlines; `check` refuses a stored id that differs), `base_sha256` and `target_sha256` per memory file, `targets` (file to target filename inside the plan dir), `limits` (characters), `max_percent`, `supersedes_pending` (8-hex proposal ids), `archive_engram_files` (files whose removed entries go to Engram; the others stay in the private backup only because they hold personal data), `engram_project`, `date`.

- `check`: plan id consistent; targets hash to `target_sha256`; each target is well formed (entries split on a line holding only the separator, none empty, no duplicates) and within limit and within `max_percent` of the limit, counting characters; live files hash to the base (otherwise `drifted` and ok false); with `--pending-dir`, every listed id exists and any queue id not in the plan is reported in `unlisted_pending` and makes ok false (a new proposal is added to the plan consciously); reports whether the plan id is already in the applied file.
- `archive`: runs `check`; copies the live files and every pending proposal into the backup dir (mode 700, files 600), writes and re-verifies `SHA256SUMS`; for each removed entry of the files in `archive_engram_files` it saves to Engram (`--type learning --scope project --topic memory/archive/<date>/<n>`) and reads back with `engram search`, comparing the text; any failure or mismatch writes no `archive-receipt.json`. Re-running does not duplicate entries (it searches the topic first).
- `apply`: dry run unless `--yes`. Refuses without a valid receipt whose hashes still match the live files, and on a stale base. When the plan id is already recorded in the applied file it is a no-op (`already_applied`, exit 0). Otherwise, holding `MEMORY.md.lock` and `USER.md.lock` (flock, bounded wait, refuses when busy), it writes both targets (temp file in the same directory, fsync, rename, mode kept), re-reads and verifies the hashes, and records plan id, time, before and after hashes. If the second write fails, the first is restored from the backup. With `--supersede`, each listed proposal is copied to `backup/superseded/`, verified, then removed from the queue; without the flag the queue is untouched.
- `restore`: dry run unless `--yes`. Verifies `SHA256SUMS`, writes the saved files back, checks both against the plan base, puts the superseded proposals back and removes the plan id from the applied file so it can be applied again. Refuses on any hash mismatch.

## Tasks
- T1 (S2 to S5): a plan tool (check, archive, apply, restore) with a test first on a copy of synthetic memory files and a fake memory tool.
- T2 (S7): apply the managed block to dev and premium after the owner approves the plan.
- T3 (S6): the pending-queue check as a read-only monitor line.
- T4: record the branch policy in Engram as a decision and in the main memory, with the Linear comment.
- T5 (S8): a test that fails when the plan fixtures or the ODD contain a handle, an absolute private path, a 64-hex hash of a real file or a real proposal id.

## Checks
Shell tests with copies of synthetic memory files; the managed-rules test; sha256 of both files before and after; Engram read-back of every archive entry.

## Open questions
1. Approve the plan (S1) and the archive-then-apply order? (The owner reads the private plan.)
2. User memory stays near its limit: raise the limit or keep it?
3. One path to a content kit is only archived: keep it in the main memory or not?

## Log
- 2026-12-21: diagnosis (read only, backup with hashes), plan drafted from the live files; dry run of S7 on copies. Nothing applied.
- 2026-12-21: the first commit of this branch (3c1277a8) published the real target files in a public repository. Replaced by synthetic fixtures in a follow-up commit; the real plan stays private. The history of the branch still contains the real text: removing it needs a rewrite of the remote branch, which is not done without the owner's approval of the procedure (see the PR comment).

- 2026-12-24: owner decisions recorded: targets 60 % (main) and 80 % (user), limits unchanged, one extra proposal superseded by the plan, nothing applied on its own. The permanent branch policy is a memory content decision and is not written here.
- 2026-12-24: T1 and T5 implemented test first (`hermes-bootstrap/tests/memory_plan_test.py`, synthetic entries in temp dirs, a fake Engram executable; no real memory, proposal or Engram store touched). Evidence: `python3 -m unittest hermes-bootstrap/tests/memory_plan_test.py` and `bash hermes-bootstrap/tests/memory-snapshot.test.sh`, results in the PR.

## Not verified
- That the pending queue directory is exactly Hermes' own reject mechanism (moving files out of it is assumed to be equivalent to rejecting them).
- That Hermes picks up memory files written from outside on the next session (no running Hermes was involved).
- The real `engram search` output format and exit codes: the read-back matches the exact entry text as a whole block of lines, tested only against a fake executable and the CLI usage text.
- Behavior on the real files, real queue and real Engram store: nothing was run there.

Risk: medium. It rewrites the agent memory; reversible with the private backup and the hash check; nothing runs until the owner approves.
