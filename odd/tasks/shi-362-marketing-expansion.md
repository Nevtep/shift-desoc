# SHI-362 Marketing expansion: reels, growth, community and analytics

## Objective
Three independent reel series (Mon/Wed/Fri 19:00), daily IG and X carousels (09:00 Cordoba, six series), organic growth research, community review and an analytics engine, all run by crons with idempotency and `needs_human` fallbacks.

## Scope
Skills `shift-reels-series`, `shift-social-growth`, `shift-community-management`, `shift-social-analytics`, adaptations of `shift-content-series`, `shift-reels-publishing`, `shift-social-content`; `shift-social-analytics.py`; six crons.

## Non-goals
Meta Graph API integration (SHI-364), the narration engine (SHI-365), the voice (SHI-363), publishing or deleting the historical queue, public automatic replies.

## Spec
- S1 A reel is never rendered or scheduled twice for a date (lock younger than 3 h, one state file per day).
- S2 Metrics are never invented: a missing value is `no disponible`, zero is zero; first 30 days are flagged as baseline.
- S3 Growth never follows, likes, comments, sends DMs or spams; proposed community replies go to the owner first.
- S4 Special dates 2026-12-25 and 2027-01-01 fix the topic of the day.
- S5 A reel is not scheduled unless a confirmed `share_to_feed=false` field exists; otherwise `needs_human`.
- S6 Narration uses only the Mycelia voice (ZONOS3); any failure is `needs_human`; never another voice.
- S7 Skills ship from `hermes-bootstrap/content-skills`, are loaded by bootstrap, and a skill present in two roots stops the bootstrap.
- S8 A daily measurement cron owns the 24 h, 72 h and 7 d windows; the Sunday report only reads them.
- S9 The analytics store rejects a bad count or timestamp and serialises writers with a lock.

## Tasks
T1 skills and script (done). T2 crons (done). T3 audit findings: store guards and lock, CLI tests, narration and grid sections, special dates, measurement cron, duplicate-root guard, content-skills contract test, this document (done in this revision).

## Checks
`bash hermes-bootstrap/tests/social-analytics.test.sh`, `content-skills-contract.test.sh`, `skill-governance-contract.test.sh`, `skill-persist.test.sh`.

## Recovery and rollback
- Disable the crons: `ab1a1a261575` (daily 09:00), `b1f00013a6fb` (reels prepare), `8d12ca37528c` (reels verify), `d287eea8df00` (growth), `30badc67a90e` (weekly report), `69ec6d55d39f` (daily measurements). Previous job file: `/opt/data/backups/marketing-2026-12-20/`.
- Skills: after a rebuild the image copy is the source; the hand-placed copies under `/opt/data/skills/shift-social-content/` must be deleted once the PR is merged and the image rebuilt, so only one root provides each skill.
- Metrics: `/opt/data/social-analytics/store.json` (plus `.lock`); delete only with the owner's approval.
- Reel state: `/opt/data/social-state/reels/<date>.json`; growth registry: `/opt/data/social-state/growth/registry.json`.

## Required step after the merge and the image rebuild
The duplicate guard in `scripts/bootstrap.sh` compares only `hermes-bootstrap/skills` with `content-skills`. The hand-placed copies under `/opt/data/skills/shift-social-content/` are a third root it does not see, so they must be removed by hand once the image provides the same skills:
1. Rebuild the image and confirm the six skills load from `/opt/shift-hermes/bootstrap/content-skills`.
2. `cmp` each installed copy against the repo, then delete `/opt/data/skills/shift-social-content/` (backups of the previous copies are in `/opt/data/backups/mycelia-voice/*.SKILL.md.pre-intl`).
3. Run `hermes skills list` and confirm no skill name appears twice.
Until then the installed copies are kept byte-identical to the repo (checked with `cmp`).

## Log
- Independent audit of HEAD d71dbadc: 2 High, 4 Medium, 3 Low findings; all addressed in this revision except finding 1's post-merge cleanup, which needs the image rebuild.

- 2026-12-21 second audit: installed skill copies resynced to the repo (cmp identical), cron prompt typo fixed, post-merge cleanup recorded above. International Spanish rule added to four skills with a contract test.

Risk: Medium. Changes what six crons do and how skills are installed; no contract, treasury or authority surface.
