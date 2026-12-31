# SHI-216 (part 2) Election actions in the Manager
Branch: feat/SHI-216/election-actions, stacked on feat/SHI-216/election-indexer (#144). Runner: vitest (web).

## Specs
- S1: On `/communities/[id]/verification/elections`, create (restricted: direct with AccessManager authority, otherwise a governance `module_call` proposal draft, otherwise disabled with the reason).
- S2: Apply with a platform CID, only while the election is `applying`.
- S3: Vote per candidate while `voting`, with the note that membership votes must be delegated (weight = getPastVotes at the snapshot).
- S4: Finalize (anyone) when `awaiting_finalize`; results with elected candidates once `finalized`.
- S5: Contract reverts are shown in plain language.

## Decisions
- apply/vote/finalize are permissionless, so they skip the authority hook and only need a wallet.
- Wizard follow-up (createElection selector in `factory-step-executor.ts`, `access-inspection`, allowlist, guided template) was blocked by the auto-mode classifier on `lib/deploy` edits; left for the coordinator/user, see PR body.

## Log
- L1: Coordinator: "Manager actions on /communities/[id]/verification/elections: create (restricted, with proposal fallback in governance mode), apply with platform CID, vote (explain that membership votes must be delegated ...), finalize (anyone), results."
Risk: item 3 (new UI actions over existing ABIs; no existing payload changed).
