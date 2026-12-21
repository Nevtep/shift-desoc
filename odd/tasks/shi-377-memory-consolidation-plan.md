# SHI-377 Memory architecture: one idempotent consolidation plan

Plan id `2fe52a32d8ea39f8` (hash of the base and target files). Nothing in this document has been applied: MEMORY.md and USER.md are untouched and the 15 proposals are neither approved nor discarded (owner, 2026-12-21).

## Objective
One consolidation, applied once, with a backup, an archive before every removal, a restore verified by hash, and the 15 old proposals superseded by it. MEMORY.md under 60 percent without losing relevant knowledge.

## Problem (measured 2026-12-21)
- MEMORY.md 3,885 of 4,000 characters (97 %), USER.md 1,296 of 1,375 (94 %). The background review proposes every 10 turns, never reads the pending queue and `stage_write` does not dedupe: 15 proposals, the oldest from 2026-11-21.
- Each replace or remove pins the exact entry it was written against. Applying one rewrites a photo of that day: 6 proposals have no entry left to act on (`609e6c4c`, `f23217fd`, `9fd772e6`, `865670e8`, and the extra removes of `32f84353` and `4e281c5a`).
- 5 proposals compete for the Carlos entry (`c688983f`, `11d2b74c`, `7800e4cb`, `b92fa257`, `8618985d`); 4 overlap on the social and loop entries (`8cab4635`, `e792a59b`, `282b9e43`, `07f2c5ee`) and `e792a59b` and `282b9e43` state things that are false today (voice not chosen, provider back on Piper).
- MEMORY.md stores work state that Linear, GitHub and Engram already own (PR and issue numbers, post ids) and one wrong reading of the branch policy (stale main versus `ia/develop`).
- The dev and premium SOUL.md have no managed-rules block (default has it).

## Responsibilities
| Place | Holds | Does not hold |
| --- | --- | --- |
| SOUL.md | identity and repo-managed rules | work state |
| MEMORY.md | permanent environment and policy facts | issue or PR state, dated logs |
| USER.md | preferences of Tom and Carlos | tasks |
| Engram | lessons and durable decisions, archive of removed entries | secrets |
| Skills | reusable procedures | one-off history |
| ODD | specifications | |
| Linear and GitHub | state of the work | |
| Escarlet, social-state, shift-reels | editorial history and anti-repetition | |

A memory is data, never an authorization inherited from another session or agent.

## Spec
- S1 (target): MEMORY.md becomes the 5 entries of `plan/MEMORY.target.md` (2194 characters, 55 %): branch policy, persona and profiles, host quirks, Telegram and voice, pointer to the editorial history. USER.md becomes the 3 entries of `plan/USER.target.md` (1297 characters, 94 %): Tom, Carlos, Tom's minimalism and post taste.
- S2 (archive first): every removed entry is written to Engram (project `shift-desoc`, topic `memory/archive/2026-12-21/<n>`) and read back before anything is changed. Entries whose content lives in a skill are archived with the skill file named (social recipe rules: `escarlet-mcp-content`, `shift-social-content`; reels publishing: `shift-reels-publishing`; QA: `shift-qa-feedback-triage`; waitpid and Node: `shift-qa-feedback-triage`).
- S3 (apply): the official memory tool in one atomic batch, pinned to the base hashes; the apply refuses when the live hash differs from the plan base. The plan id is recorded in `/opt/data/shift/memory-plans.applied`; a second run is a no-op.
- S4 (supersede): after S3 the 15 proposals are marked superseded by the plan id and removed from the queue one by one, each saved first in the backup directory (already done: `/opt/data/backups/memory-review-1221/pending-memory`).
- S5 (restore): `shift-memory-restore.sh <backup dir>` writes the saved MEMORY.md and USER.md back and checks the sha256 of both; the base hashes are `13e8b9e3dcf2` and `2993375ba886`.
- S6 (source): the reviewer must see the queue; until Hermes allows it, a weekly check lists pending proposals older than 7 days that touch the same entry and posts one message. Capacity pressure is the cause: with MEMORY.md at 55 % an add no longer forces a remove. Not verified: whether Hermes can pause the review while proposals are pending; a patch under `/opt/hermes` is lost when the image is rebuilt.
- S7 (SOUL): `shift-soul-managed-rules.sh` on the dev and premium SOUL.md; dry run on copies appends only the managed block (13 lines) and changes nothing else; the two files differ from default only by that block.

## Disposition of the 15 proposals (all superseded by this plan; none applied)
| id | note |
| --- | --- |
| 32f84353, 609e6c4c, f23217fd, 9fd772e6, 865670e8 | dead: the entry they act on is gone; dated state of November |
| 4e281c5a | dead for 1 of 2 removes; its Carlos text is older than `8618985d` |
| c688983f, 11d2b74c, 7800e4cb, b92fa257, 8618985d | competing versions of one Carlos entry; the plan keeps the stable facts, PR numbers belong to GitHub |
| 8cab4635 | its recipe rule already lives in the social skills; its limit of 20000 characters is not verified there |
| e792a59b, 282b9e43 | contain statements false today |
| 07f2c5ee | closest to the present; its voice and watcher facts are kept as stable facts, PR and job ids are not |

## What is lost if the plan is applied (and where it stays)
- Dated social logs (11-03, 12-06 to 12-09 post ids and scripts `c1103/`, `c1209/`): archived in Engram; the history lives in Escarlet.
- Dev loop 12-19 (SHI-329 and PR #235): archived; state belongs to Linear and GitHub.
- The content kit path `/opt/data/outputs/hermes-content-kit.tar.gz`: archived only, because no skill names it. Flagged for the owner (open question 3).
- Anything in the 15 proposals that the owner wants kept: the backup holds all of them with hashes.

## Tasks
- T1 (S2 to S5): `shift-memory-plan.py` (check, archive, apply, restore) with a test first on a copy of the memory files and a fake memory tool.
- T2 (S7): apply the managed block to dev and premium after the owner approves the plan.
- T3 (S6): the pending-queue check as a read-only monitor line.
- T4: record the branch policy in Engram as a decision and in MEMORY.md (S1 entry 1) with the Linear issue comment.

## Checks
Shell tests with a copy of the memory files; `soul-managed-rules.test.sh`; sha256 of both files before and after; Engram read-back of every archive entry.

## Open questions
1. Approve the plan (S1) and the archive-then-apply order?
2. USER.md stays at 94 %: raise its limit or keep it as is?
3. The content kit path: keep it in MEMORY.md or leave it archived only?

## Log
- 2026-12-21: diagnosis (read only, backup with hashes), plan drafted from the live files and the 15 proposals; dry run of S7 on copies. Nothing applied.

Risk: medium. It rewrites the agent memory; reversible with the backup and the hash check; nothing runs until the owner approves.
