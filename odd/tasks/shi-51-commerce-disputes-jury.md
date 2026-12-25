# SHI-51 CommerceDisputes juror integration

> Superseded (2026-12-14): commerce disputes have no community jurors; a buyer claims an order and an unsettled claim can go to an optional external ERC-792 arbitrator, see odd/tasks/shi-295-commerce-arbitration-hook.md

Branch imp/SHI-51/commerce-disputes-jury (stacked on SHI-54/131: needs VerifierManager.selectJurorsExcluding). Runner: forge test.

## Specs
- S1 Jury path separate from Engagements: requestJury -> drawJury (future block hash, excludes buyer/seller) -> castVote; strict majority finalizes through the same internal path as the admin finalizer.
- S2 Outcomes stay deterministic (REFUND_BUYER | PAY_SELLER); odd panel size; configurable via `setJuryConfig` (governance); address(0) disables.
- S3 Admin `finalizeDispute` remains the fallback: only without a drawn jury or after its deadline; reverts `JuryInProgress` while voting.
- S4 Docs EN/ES; deploy lib grants VERIFIER_MANAGER_CALLER_ROLE to CommerceDisputes. Wizard (coordinator): same grant + selector `selectJurorsExcluding`, then governance calls `setJuryConfig`.

## Tasks
- T1-T3 contract, 11 tests, docs. Done.

## Log
- L1 2026-12-12 Source: Linear SHI-51. Risk: item 3/4 (commerce dispute finalization path, new role grant).
