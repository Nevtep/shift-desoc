# Docs gap-fix pass (FIX-DOC rows, runbook, off-ramp playbook)

- Objective: docs/EN and docs/ES match the merged contracts (PRs #183-#188) and the owner decisions S1..S20 of `odd/audits/2026-12-gap-audit-triage.md`.
- Branch family: `docs/gap-fix-*` from `ia/develop` fe381a3 (four disjoint PRs). Docs only: no code, ABI or deploy file changed.
- Test runner: none (passive documentation). Checks: heading parity EN/ES, relative-link resolution, forbidden-content and removed-concept greps.
- Status: IMPLEMENTED (docs). The runbook is rewritten but NOT executed (owner decision S9: run once after the final redeploy).

## Specs

- S1. FIX-DOC rows of the triage (G, V, CR, ECO, D, S, N, F, R families) are rewritten to the code; KEEP-AS-PLANNED rows carry a `Planned (SHI-xxx)` label; SUPERSEDED rows follow the decision; REMOVE-FROM-DOC rows are removed.
- S2. SHI-327 S4/S5: `BaseSepolia-Admin-Validation-Runbook.md` (EN, ES) rewritten for the new model with `[Gov-only]` and `[Planned]` marks.
- S3. SHI-324: `Off-Ramp-Playbook.md` and `Batching-Design-Note.md` (EN, ES), provider-neutral.
- S4. `Safe-Treasury.md` and `Treasury-Emergency-Runbook.md` match the guard code.

## Tasks

- [x] T1 Governance and verification contract pages (PR 1).
- [x] T2 Economy, commerce, housing, projects contract pages (PR 2).
- [x] T3 Guides, runbook, off-ramp, batching, IMPLEMENTATION_STATUS contracts column (PR 3).
- [x] T4 Whitepaper, Tokenomics, Flows, README, Architecture, Layers (PR 4).

## Log

- L1 (2026-12-14, parent session request): "apply the FIX-DOC findings ... to docs/EN and docs/ES so docs match the implemented contracts and owner decisions ... plus shi-327 and shi-324 deliverables as docs only. Verify every claim against the merged code. Do NOT edit code."
- L2 Method: seven bounded writers in parallel with disjoint surfaces; each verified claims against the merged contracts; ES translated from the corrected EN. Honest limits: no link checker or build was run beyond relative-path checks; ES Architecture.md was replaced by a full translation of the corrected EN (heading parity partial, 89 vs 119).
- L3 Code/doc contradictions found (documented as the code behaves; NOT fixed, code is out of scope):
  - `scripts/manage-cohorts.ts` targets the pre-rewrite API (`routeRevenue(communityId, amount)` :310, `addInvestment` 3 args :129, `createCohort` struct :87).
  - Manager `marketplace-panel.tsx:117` and `housing-admin.ts:13` send the old `createOffer`; `projects-panel.tsx:33` calls the removed 2-arg `create`; no `purchaseWithBacking`/`claimPolicyRefund`/`invest`/pause/`selectJurors` callers.
  - Wizard and `BootstrapCoordinator` never call `CommerceDisputes.setDisputeReceiver` (only `community-deploy-lib.ts:1270`); no wizard arbitrator step.
  - `access-matrix.json` still lists `setJuryConfig` under `unwired`; `apps/web/lib/deploy/access-matrix.json:137` lists only the 2-arg `routeRevenue`.
  - Indexer `housing-handlers.ts` still handles `UnitStaked/Unstaked`; `disputes-handlers.ts` still handles jury events.
  - `community-deploy-lib.ts:1329-1345` still revokes role 16 after its temporary grant; wizard has no zero-voting-power warning (SHI-327 code part).
  - `CommunityToken.sol:65` `RedemptionFeeUpdated` never emitted; `TreasuryAdapter` `REASON_CAP_NOT_SET` never returned; `maxSpendPerTx` returns 0 when `capBps == 0` while `validateSpend` treats 0 as no cap.
  - Cohort `startAt` stored, never enforced (SHI-289 T4 deferred); `RevenueRouterUpdated` declared in CohortRegistry, never emitted.
  - `ValuableAction` fields stored but unread: `communityTokenReward`, `investorSBTReward`, `verifierRewardWeight`, `slashVerifierBps`, `evidenceTypes`, `proposalThreshold`, `automationRules`, `activationDelay`, `deprecationWarning`.
  - Triage S3 still names `depositToTreasury`/`withdrawFromTreasury`; code and SHI-280/289 dropped that model (docs follow the code). Triage S13 says VerifierManager seats marketplace juries; code does not (docs follow the code and S12).
  - Docs said Marketplace/Housing docstrings "settlement stays seller-only"; `settleOrder` is permissionless (stale NatSpec in `Marketplace.cancelFromProduct`, `HousingManager.cancelReservation`).
  - Safe MultiSend is not usable by a community treasury: `TreasuryAdapter.isSafeTxAllowed` requires `Call` (batching note says so).
  - `ShiftGovernor` never reads ParamController: the Manager Params "governance" group (G-02) still edits stored-only keys.
- L4 Not touched (outside the FIX-DOC scope or unverifiable): Whitepaper pitch/market/roadmap/coverage figures; `docs/EN/Architecture.md` partnership/DeFi snippets and duplicated deployment sections; README "Current Status"; ES `security-runbook-*`; `Developer-Integration-Guide.md` (no row). `COMMUNITY_ADMIN_CLI.md:212-216` still documents `admin:set-params eligibility` and `Architecture.md` eligibility keys may remain: check in a follow-up.
- Risk: none (passive documentation).
