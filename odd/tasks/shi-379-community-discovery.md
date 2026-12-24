# SHI-379 Community Discovery: weekly recommendations of affine communities, with Save / Discard on Telegram

Locator: `odd/tasks/shi-379-community-discovery.md` · Engram (project `shift-desoc`) topic `odd/shi-379-community-discovery/tasks`
Linear: SHI-379 (Feature, `automation`, `workflow:needs-spec`, project Automation) · Base: `07439436` (main) · Branch: `feat/SHI-379/community-discovery`
Runner: `python3 -m unittest hermes-bootstrap/tests/community_discovery_test.py`
**Risk: medium.** External data in, no external writes. Reason: it adds a Telegram callback handler and a store the owner's decisions steer, but it holds no Meta credential, imports no network library and never follows, writes or comments anywhere.

## Objective
Every Saturday 10:00 (America/Argentina/Cordoba, the existing cron `d287eea8df00`) the owner receives up to five recommendations of real, active communities and organizations that fit Shift, each with Save and Discard buttons. His decisions reorder the next runs.

## Problem
`shift-social-growth` already defines the weekly research and a registry (`/opt/data/social-state/growth/registry.json`), but no run has written it, the result is one free-text message, there are no buttons and nothing learns from the owner.

## Decisions (owner, 2026-12-24)
1. Independent plugin `community-discovery`, callbacks `cd:`, reusing `registry.json`; `reel-approval` is not modified.
2. Learning by simple, auditable weights from the owner's decisions (topic and account kind), with an optional reason. No model, no embeddings.
3. Out of scope, to the Automation backlog: Business Discovery enrichment, hashtag search, a history panel.
4. Keep the Saturday 10:00 routine. Up to five quality recommendations. Not limited to crypto. Prefer real, active communities with concrete needs of coordination, governance or value distribution.
5. No follows, messages, comments or any autonomous external interaction.

## Capabilities checked (2026-12-24, read-only)
- Our Meta token has `instagram_basic` and `instagram_manage_insights`; Business Discovery also needs `pages_read_engagement` (not granted) and a known username (no search); hashtag search needs App Review for Instagram Public Content Access (not held) and allows 30 hashtags per 7 days. So discovery uses public web sources only.

## Scope
`hermes-bootstrap/scripts/shift-community-discovery.py` (registry store, validation, ranking, decisions, CLI), `hermes-bootstrap/plugins/community-discovery/` (Telegram delivery, `cd:` callbacks, reply-as-reason), `scripts/bootstrap.sh` install step, update of `shift-social-growth/SKILL.md`, tests.

## Non-goals
Business Discovery, hashtag search, history panel, any Meta call, any change to `reel-approval`, the publisher, the Development Loop, secrets or infrastructure. The cron prompt is not edited here (see Open questions).

## Spec
- S1. `propose` takes candidates (name, https profile url, description, why, collaboration, suggestion, source, topic, kind, fit 0..1, optional update_fact). Invalid ones are reported and skipped; valid ones still go through.
- S2. At most five are registered per run, chosen by score = fit + 0.25 x (topic weight + kind weight); the rest are reported `not_selected` and are not written.
- S3. A candidate is identified by its normalized url (https, host without `www`, no query or fragment, no trailing slash). The same account is never recommended twice in a batch or across runs unless it carries a new fact (`update_fact`), in which case it is marked `update`. A saved account with a new fact gets an informational message without buttons and stays saved.
- S4. Each recommendation is queued in the outbox inside `registry.json` with name, direct link, description, affinity, collaboration potential, a personalised interaction suggestion, source and date, and the buttons Guardar and Descartar (`cd:s:<id>`, `cd:d:<id>`, under 64 bytes).
- S5. Only the owner (his Telegram user id and DM chat) can decide. Anyone else changes nothing. A second tap on the same recommendation changes nothing.
- S6. Save sets status `saved` and adds +1 to the weight of its topic and kind; Discard sets `discarded` and adds -1. Weights are clamped to [-4, 4]. Every decision is appended to a decisions log with time and optional reason.
- S7. The reason is optional: the owner replies to the confirmation message; only his first reply per decision counts, up to 500 characters. It is stored and shown, and does not alter weights.
- S8. The registry stays compatible with the skill's shape (`accounts`, `topics`, `ideas`, `first_seen`, `why`, `source`, `status`) and is written atomically under an exclusive lock, because the gateway plugin and the cron script both write it.
- S9. No network: the script imports no socket, http, urllib, requests, httpx or subprocess; the plugin imports Telegram lazily and sends only to the owner.
- S10. A message is marked sent only after Telegram accepted it; a failure keeps it queued and counts the attempt.
- S11. The skill tells the agent to use the script, to never post the cards itself, and to keep the rules (no interaction, cite a source, fewer is correct).

## Tasks
- T1 (S1-S3) tests, then `propose`, validation, normalization, selection.
- T2 (S4, S8) outbox, message text, atomic locked registry.
- T3 (S5-S7) decisions, weights, reasons.
- T4 (S9, S10) plugin and delivery, no-network contract.
- T5 (S11) skill update and contract tests; bootstrap install step and wiring test.

## Checks
`python3 -m unittest hermes-bootstrap/tests/community_discovery_test.py`, `reel_plugin_test.py`, `skill_script_references_test.py`, `reels_skills_contract_test.py`, `bash hermes-bootstrap/tests/community-discovery-wiring.test.sh`, `bash hermes-bootstrap/tests/content-skills-contract.test.sh`, `bash -n scripts/bootstrap.sh`.

## Open questions
- Resolved 2026-12-24 (owner): the Community Manager id is one variable, `SHIFT_COMMUNITY_MANAGER_ID`, shared by the reel approval and Community Discovery (see S12). The live cron prompt is replaced by Claudio at the next rebuild from `hermes-bootstrap/cron/shift-community-discovery.cron.md`; this change does not edit the live job.

## Log
- 2026-12-24 Design closed by the owner (decisions 1-5). Capability check recorded in a Linear comment.
- 2026-12-24 T1-T5 done test-first. `community_discovery_test.py` 39 tests (propose, selection, normalisation, updates, concurrency, decisions, reasons, ranking, no-network contract, plugin, CLI, skill contract) plus `community-discovery-wiring.test.sh`. Regression: reel_plugin 8, skill_script_references 4, reels_skills_contract 7, content-skills-contract, skill-governance-contract, owner-gate all pass; `bash -n scripts/bootstrap.sh` ok.
- 2026-12-24 Hardening found by a probe: callback data and URLs are matched with `fullmatch`; `$` accepted a trailing newline and `\d` accepted non-ASCII digits. Fixed and pinned by tests.
- 2026-12-24 Backlog (Automation): SHI-395 Business Discovery enrichment, SHI-396 hashtag search, SHI-397 history panel. No duplicates found.
- Real-run limits not yet verified: the first Saturday run (2026-12-26 10:00) is the first time the agent calls `propose` and the plugin delivers; the cron prompt still asks for the old output (see Open questions).
- 2026-12-24 Independent audit on cdbcc730: not mergeable, 0 Blocking, 3 Medium. M1 legacy accounts (no id or status, non-object values) crashed the callback and `propose`; M2 legacy registry keys were not normalised, so a discarded account could come back; M3 an over-long url or source produced a card over Telegram's 4096 limit that could never be delivered. Fixed test-first (5 tests that failed on cdbcc730): `canon_key` maps old keys onto the normalised ones, accounts without `id` get one on update, non-object entries are skipped, `url` and `source` capped at 300 characters, non-object `accounts` refused. Added tests for the surviving mutants: bool `fit`, corrupt registry left untouched, plugin refuses a non-owner tap, reason only from a reply to the notice, poisoned outbox item stops after 8 attempts.
- Low, to backlog: L2 path case and look-alike hosts count as different accounts (S3 says normalised, not case-folded); L3 control characters in name or description; L4 at-least-once delivery if `mark_sent` fails after Telegram accepted; L5 a `.old.$$` staging directory can remain if `rm` fails.
- 2026-12-24 Owner added S12 before merging #286: `SHIFT_COMMUNITY_MANAGER_ID` replaces `SHIFT_REEL_APPROVER_ID` as the single Community Manager id for `reel-approval` and `community-discovery`; the old name is a fallback; both set and different, an invalid new one, or neither set refuse and authorise nobody; callbacks (`rv:`, `cd:`) and responsibilities stay independent; existing reel requests (Taller de tres) keep working because the approval database is untouched. Resolver `scripts/shift-community-manager.py`; tests `tests/community_manager_id_test.py`; prompt of cron `d287eea8df00` versioned in `cron/shift-community-discovery.cron.md`. Infrastructure files (bootstrap.sh, compose, SSM, .env.hermes.example, put-secrets.sh) and the SHI-387 administrative authorisations are not touched.
