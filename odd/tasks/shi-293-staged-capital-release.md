# SHI-293 Staged release of invested capital by milestones validated by investors/verifiers (I30)

Objective: an optional cohort feature. Part of the capital that investors put in is released to the community treasury only as milestones are validated by the investors (and optionally a verifier/attestor). It protects investors without guaranteeing any return, and replaces the removed "1 spend/week, 10%" TreasuryAdapter claim.
Branch: `feat/SHI-293/staged-capital-release` from `ia/develop`, cut after SHI-289 (I06) and the Safe path (SHI-244..248). Delivery strategy: ask-on-risk, own commit slices of ~400 lines (the escrow contract alone is a slice). Test runner: `forge test` (`pnpm forge:test`).
Status: SPEC ONLY. Order: **I05 -> I06 -> I07**; I09 (SHI-294) after I06 + Safe; **I30 (this) after I06 and independent of I07/I09**. **Recommendation: ship it in the contingency redeploy R2 and keep it "Planned" in the docs unless the owner decides at the freeze gate that R1 waits for it** (reasons in OQ2).

## Objective

Cover ECO-14 (contract side: replaces the weekly/10% spending claim) and M-02 (milestone-based release). Owner decisions, quoted verbatim:

- S15 / D5: "Remove the \"1 spend/week, 10%\" claim. Add a spec: staged release of invested capital by milestones validated by investors/verifiers (a cohort option that protects investors without guaranteeing returns), coordinated with SeedCapital/Safe (SHI-244..258), own spec (I30)."
- S3: "Investor protection comes from staged release by milestones (S15), not from guaranteed returns."
- Brief: "'put money for a while and get it back' is SeedCapital and OUT of scope"; "if it is not ready at the contract freeze gate it ships in a later redeploy and stays Planned" (Linear SHI-293).

## Problem (verified vs inferred)

- Today every investment would be treasury surplus at once (SHI-289 S1): the community can spend all of it immediately (`withdrawFromTreasury` takes the whole surplus, CommunityToken.sol:266-282). There is no way for investors to condition the release on progress. VERIFIED by reading.
- The only spending guardrail in the contracts is per-token `capBps` on payloads built through the adapter (TreasuryAdapter.sol:86-117); it is advisory and not about milestones (SHI-294 documents that). Window limits live in the Safe design (Safe consolidated spec, decisions 3 and 7). VERIFIED.
- ProjectFactory is a placeholder (`create(cid, token1155)` only; register S18/D9) and nothing models milestones. VERIFIED by the register; the file itself was not re-read for this spec.
- Cohort primitives that this feature must reuse: `InvestmentCohortManager.createCohort/setCohortActive`, `CohortRegistry`, the investor entry of SHI-289 (`investFor`), `CommunityToken.depositToTreasury`. VERIFIED to exist (INFERRED that `setCohortActive` can be role-granted to a new module: `restricted`, InvestmentCohortManager.sol:67).
- Weight vs undeployed capital is the core design trap: if an investor's weight counts capital that is still locked, revenue repays money the community has not received; if weight grows after revenue started, the router and cohort target cannot treat the new money fairly (SHI-281 S7 closes a cohort to new money after its first recovery). INFERRED from SHI-281 T2; this document resolves it with "one cohort per tranche" (S4).

## Scope

A new module `StagedCapitalEscrow` per community (new file, C9) and its wiring. It holds committed USDC, runs milestone validation, releases a tranche by depositing it as treasury surplus and issuing the investment SBTs of that tranche's cohort, and refunds only what was never released.

## Non-goals

- Any change to `RevenueRouter`, `CohortRegistry` math (SHI-281), the entry rules (SHI-289) or the TreasuryAdapter/Safe (SHI-294, SHI-244..248). This feature is additive and consumes their interfaces.
- Guaranteed returns, loans, "put money for a while and get it back", loss-sharing formulas, early exit: SeedCapital (SHI-249..258, separate app/repo).
- Selling or transferring commitments, interest on escrowed funds.
- The Manager screens (I16) and docs wording (I19/I22 label it "Planned").

## Specs

- **S1 (staged plan)**: governance/admin (restricted) creates a plan `createPlan(PlanTerms)` with: `cohortIds[]` (one pre-created, inactive, empty cohort per tranche), `trancheBps[]` (sums to 10000, tranche 0 is the initial release), `milestoneHashes[]` (hash of each acceptance criterion document, one per tranche k >= 1), `validationMode` (`INVESTORS`, `ATTESTOR`, `BOTH`), `thresholdBps` (share of committed weight that must approve, > 5000), `voteWindow` (seconds), `deadline` (timestamp after which unreleased funds are refundable), `maxInvestors` (<= 20), and optional `attestor` (an address; for example a verifier-panel contract or the community multisig; no provider hardcoded). Terms are immutable after the first commitment. Event `PlanCreated`.
- **S2 (commit)**: during the commitment window an investor calls `commit(planId, amount, acceptedTermsHash)`; the escrow pulls the backing token (USDC) from the caller and holds it. `acceptedTermsHash` must equal the plan's terms hash and the terms must carry the plain risk statement of SHI-289 S8 plus: "Funds not yet released stay in escrow and can be refunded only if a milestone fails or the deadline passes; released funds are spent by the community, cannot be withdrawn and are recovered only from future sales; no return is guaranteed." Nothing is minted at commit. Caps: `maxInvestors`, optional `minCommit`, `maxTotalCommit`.
- **S3 (tranche 0 release)**: `closeCommitments(planId)` (restricted) ends the commitment window; tranche 0 is released: for each investor `share_0 = commit * trancheBps[0] / 10000`; the escrow deposits the tranche total through `communityToken.depositToTreasury` (surplus; nothing minted; supply unchanged; SHI-289 S5) and issues one investment SBT per investor in `cohortIds[0]` (weight = `share_0`). Gas for 20 investors is measured in a test and recorded; if it exceeds the block budget the lazy-mint fallback in OQ4 applies.
- **S4 (one cohort per tranche; weight equals released capital)**: tranche k >= 1 has its own cohort `cohortIds[k]`, activated (`setCohortActive`) only at its release, so its `recoveredTotal` is 0 when its SBTs are minted (SHI-281 S7 holds) and weight always equals capital the community actually received. The revenue waterfall then pays released tranches by the normal cohort scheme (SHI-281/SHI-292). Public `invest` is closed for these cohorts (`EntryTerms.open = false`, SHI-289 S10, a hard prerequisite: if SHI-289 T4 does not ship, SHI-293 does not ship).
- **S5 (milestone validation)**: the community (restricted role) calls `submitMilestone(planId, k, evidenceHash)` to open a vote window for tranche k (only the next unreleased tranche, in order). Validation by mode: `INVESTORS`: committed investors vote `voteMilestone(planId, k, support)` weighted by their commitment; approved when `forWeight * 10000 >= thresholdBps * totalCommitWeight` before the window ends; `ATTESTOR`: only `attestor.attest(planId, k, ok)`; `BOTH`: both must pass. One vote per investor per milestone; votes use the commitment weight fixed at close, not a transferable token. Events `MilestoneSubmitted`, `MilestoneVoted`, `MilestoneAttested`, `MilestoneValidated`, `MilestoneFailed`.
- **S6 (release of tranche k)**: after validation anybody may call `releaseTranche(planId, k)`: same mechanics as S3 for tranche k (deposit total as surplus, activate cohort k, issue SBTs, deactivate nothing else). A tranche cannot be released twice or out of order; a failed milestone blocks every later tranche.
- **S7 (failure keeps funds locked)**: a milestone is `FAILED` if the window ends without reaching the threshold, or against-weight makes the threshold unreachable. Failed or unsubmitted tranches stay in escrow; nothing moves to the treasury. Acceptance (Linear QA): tranche 1 available, tranche 2 stays locked until the threshold passes; a failed validation keeps funds locked; the surplus rules of SHI-289 still hold (supply unchanged, deposits raise surplus).
- **S8 (refund of undeployed capital only; decision flagged OQ1)**: after `deadline`, or after a milestone is `FAILED`, any investor may `refundUnreleased(planId)` and receive exactly their committed amount that has not been released (`commit - released share`), pro rata by construction. Released capital is never refunded and no SBT is burned. This is not a loan: the investor's released capital is spent and recovered only through the waterfall; the contract exposes no other withdrawal. Test: after tranche 0 only, refund returns `commit * (10000 - trancheBps[0]) / 10000`; a second call pays 0.
- **S9 (no guaranteed return)**: no function pays interest, yield or a promised amount; NatSpec and events say "recovery target". Test: ABI contains no function other than `refundUnreleased` that sends the backing token to an investor.
- **S10 (security)**: `nonReentrant`; `SafeERC20`; checks-effects-interactions on release/refund; only the exact backing token (`communityToken.USDC()`); the escrow's USDC balance always equals `sum(unreleased commitments)` (invariant, fuzz over commits, votes, releases, refunds); rounding remainder of a share goes to the last investor so shares sum exactly to the tranche total; investors list immutable after close.
- **S11 (pause and veto)**: the escrow is pausable by the pause role from I25 (release and commit are blocked while paused; refunds are not blocked after the deadline). Governance veto uses Timelock cancel and the guardian pause of the Safe design (SHI-246) as already specified there: no new veto machinery is built here; an integration note records that a paused/vetoed state delays release but never moves funds.
- **S12 (wiring)**: roles: the escrow needs a role on `InvestmentCohortManager.investFor` and `setCohortActive` (and nothing on the router/registry directly); the plan creator/closer/milestone-submitter roles map to existing admin/governance roles; no new `Roles.sol` constant unless the implementer finds no reusable one (then take the next free id at implementation time, because other sessions add roles in parallel). The escrow address is a new module key (`stagedCapitalEscrow`) in `CommunityRegistry`; the wizard step is an R2 task.

## Tasks

Strict TDD, RED first. Route: delegated direct is NOT triggered (one new contract, sequential); inline writer following this logbook. Risk: item 1 (money/treasury paths) for every task, plus item 2 (new roles) for T5. Independent verifier required (`Risk` line names item 1).

- **T1 (S1, S2, S10)** RED `test/StagedCapitalEscrow.t.sol`: plan validation (bps sum, one cohort per tranche, immutable terms), commit pulls USDC, caps, risk-terms hash. Then the escrow skeleton, storage and `commit`. Files: new `contracts/modules/StagedCapitalEscrow.sol` (+ interface). Slice 1.
- **T2 (S3, S4, S6)** RED: close and tranche-0 release with the real `CommunityToken` (supply unchanged, surplus delta), real `InvestmentCohortManager`, real cohorts; SBT per investor; rounding sum exact; gas measurement for 20 investors; cohort k activated only at its release; public `invest` rejected for staged cohorts (needs SHI-289 T4). Then implement releases. Slice 2.
- **T3 (S5, S7)** RED: voting weights, thresholds, window expiry, attestor modes, out-of-order, double submit, failed milestone blocks later tranches. Then implement. Slice 3.
- **T4 (S8, S9, S10 invariant)** RED: refund exactness after tranche 0 only, after failure, after deadline, double refund, no other investor payout path (ABI assertion), invariant "escrow balance == unreleased commitments", fuzz. Then implement refund. Slice 4.
- **T5 (S11, S12)** pause integration, module key and role wiring notes, access-matrix fixtures if the repo requires them, ABI regeneration and indexer events (additive; `check:events`/`check:compat`). Slice 5.
- **T6** end-to-end scenario for the Linear QA: invest through the escrow, tranche 0 usable via `withdrawFromTreasury` (only up to surplus), tranche 1 locked until validated, failure refund, plus a tagged sale (SHI-292) repaying cohort 0 first.

Work-unit commits: each T is its own slice (all high risk, own commit); record the commit per task in the Log when implemented.

## Interface seams assumed

- From SHI-289 (I06): `InvestmentCohortManager.investFor(investor, cohortId, amount, acceptedTermsHash, metadata)` pulling the capital from `msg.sender` (the escrow), `setCohortActive`, and `CohortRegistry.EntryTerms.open`. If SHI-289 drops `investFor`, this spec stops being additive and returns to the owner.
- From SHI-281/SHI-292: no changes. Each tranche is an ordinary cohort, so the router, the tag semantics and the priority scheme apply untouched.
- From A1/I01 (community token): `depositToTreasury(uint256)` public and non-minting; `USDC()` getter; `getCommunityModules().communityToken`.
- From the Safe (SHI-244..248, not duplicated): released surplus leaves the token only to the configured treasury (SHI-294 S5); spending out of the Safe is under the Safe guard; pause/veto per SHI-246.
- From SeedCapital (SHI-249..258): boundary only. A SeedCapital community may use the escrow as a consumer; SeedCapital loss/benefit/early-exit logic is not here.
- Edit surfaces (C9): new files only, plus module-key/registry wiring in deploy scripts at implementation time. Disjoint from C1, C2, C4, C5, C7; reads `RevenueRouter`/`CohortRegistry` through existing interfaces.

## Where it sits in the plan

Register 4.2 batch C9: after I06, S0 and this spec. Decision for the owner at the freeze gate: R1 only if the spec is approved and tests are green; otherwise R2 and "Planned" (I22 already links M-02 to I30). This document recommends R2 (OQ2).

## Checks

- `forge test --match-path "test/StagedCapitalEscrow*"`, then `pnpm forge:test`, `pnpm forge:cov`, `pnpm cov:gate`.
- `pnpm hh:compile`, `node scripts/copy-ponder-abis.js`, `node scripts/copy-web-abis.js`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`.
- `pnpm --filter @shift/web test:unit` if access-matrix fixtures change.
- Invariant and fuzz runs in T4 are part of the verifier's probe commands.

## Open questions (genuine blockers marked; defaults let the implementer proceed)

- OQ1 (OWNER, affects S8): "Investors cannot withdraw" (S3) vs refunding never-released escrow. Default: refund unreleased capital only after failure/deadline, because capital that was never released is not treasury surplus and keeping it locked forever protects nobody. If the owner prefers locked forever or redirected to the community, only S8/T4 change. Not a blocker for the rest.
- OQ2: R1 or R2. Default: R2 (it is a new module with an open owner question, depends on the final I06 ABI and the Safe path, and must not delay the single redeploy). Only the I06 prerequisites (`investFor`, `EntryTerms.open`) must be in R1, and they are already in SHI-289.
- OQ3: validators. Default: investors by commitment weight, plus an optional `attestor` address (mode `BOTH`/`ATTESTOR`); a verifier-panel adapter on top of `VerifierManager` is a later add-on, not built here.
- OQ4: release gas with many investors. Default: `maxInvestors <= 20` and a bounded loop; fallback is lazy SBT minting per investor, which needs a registry binding API and is therefore a separate spec change.

## Log

- L1 (2026-12-14) Request, verbatim from the parent session: "SHI-293 (I30 staged release of invested capital by milestones) ... staged release of invested capital by milestones validated by the investors/verifiers is an optional cohort feature that protects investors without guaranteeing returns (own spec, coordinate with SeedCapital/Safe SHI-244..258, decide whether it enters the single redeploy or the contingency R2); 'put money for a while and get it back' is SeedCapital and OUT of scope".
- L2 Source: Linear SHI-293 (Feature, High, `domain:contracts`, `domain:treasury`), triage I30, S15, M-02, ECO-14. Safe/SeedCapital facts taken from the shared notes (`safe-treasury-consolidated-spec.md`, `safe-seedcapital-findings.md`); the SeedCapital repo itself was not read.
- L3 Design decision: one cohort per tranche instead of growing weights, because the router closes a cohort to new money after its first recovery (SHI-281 S7) and weights must equal released capital. Alternative considered and rejected: SBT weight on the full commitment from day one (would repay investors on capital the community never received) and per-token weight checkpoints (needs router/registry changes and breaks the "additive" property).
- L4 Implementation order: I05 -> I06 -> I07; I09 after I06 + Safe; I30 after I06, recommended in R2.
