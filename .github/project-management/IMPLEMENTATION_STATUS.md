# Shift Monorepo Implementation Status

## 1) Purpose And Scope

This document is an evidence-based implementation snapshot of Shift across three layers:
- Contracts (`contracts/**`)
- Ponder indexer (`apps/indexer/**`)
- Next.js Manager (`apps/web/**`)

Companion document:
- This file is the tactical implementation matrix and gap tracker.
- `.github/project-management/STATUS_REVIEW.md` is the strategic architecture/risk/workflow baseline and historical changelog.

Coordination rule with `STATUS_REVIEW.md`:
- If feature statuses, drift risks, or backlog priorities change here, add a dated changelog note in `STATUS_REVIEW.md`.
- If architecture/governance/tooling expectations change in `STATUS_REVIEW.md`, re-validate and update this matrix in the same change set.

Evaluation baseline:
- Feature taxonomy from `contracts/FEATURES.md` (sections `3.1` to `3.18`)
- Constitution requirements in `.specify/memory/constitution.md`, especially:
  - Contract-first authority
  - Event-driven deterministic projection
  - Vertical-slice delivery across contracts + indexer + app

Status semantics used in this file:
- `Implemented`: usable end-to-end surface exists for this layer and feature area.
- `Partial`: meaningful implementation exists, but key sub-capabilities are missing or incomplete.
- `Missing`: no meaningful implementation found in this layer.

Latest tactical delta (2026-08-03, SHI-27):
- Valuable Action admin authority truth in `apps/web` now resolves against the community AccessManager: `useValuableActionDirectWriteAuthority` verifies `canCall(wallet, ValuableActionRegistry, selector)` per operation (create/edit/activate/deactivate) and fails closed to governance routing on any unreadable or unauthorized result, replacing the previous hardcoded optimistic `hasDirectWrite` assumptions.
- Edit follows an honest path: verified wallets execute `ValuableActionRegistry.update(uint256,...)` directly (simulate-first), and unverified wallets get a per-action governance prefill draft plus an `operation=edit` template in the direct proposal builder; the previous silent stubbed edit mutation is gone.
- Activation controls execute real on-chain `deactivate(uint256)` / `activateFromGovernance(uint256,bytes32)` writes when direct authority is verified; otherwise they remain disabled with the governance proposal link as the fail-closed path.
- Admin mutation helpers no longer claim `submitted` without an on-chain transaction: direct-write and governance routes report `pending` payload-validation results until the wallet write or proposal builder actually runs.
- Remaining gap for 3.3 Manager: the indexer per-action authority endpoint (`/communities/:communityId/valuable-actions/:actionId/authority`) still returns fail-closed `authority_not_resolved` and is not consumed by Manager; engagement lifecycle truth shipped in `SHI-19` (see 3.3 row); remaining engagement gap is the contract-level appeal resolution below.

Latest tactical delta (2026-08-01, SHI-53):
- Marketplace and housing unavailable/coming-soon states now derive from explicit Manager capability metadata in `apps/web/lib/community-overview/availability.ts` and route keys in `apps/web/lib/community-overview/routes.ts`, instead of static placeholder copy.
- This is a truthfulness/signaling cleanup only: marketplace, housing, and dispute flows remain non-operable until their indexer projections, data reads, and contract-backed Manager actions are implemented.

Latest tactical delta (2026-07-20):
- `SHI-52` completed the `VerifierPowerToken1155` enumeration and counting helper cleanup.
- Removed the stale VPT helper gap from the contract cleanup backlog and cross-layer drift notes.

Latest tactical delta (2026-07-20, SHI-14):
- Tightened marketplace and housing capability signaling in `apps/web` so non-operable routes render explicit coming-soon / unavailable states instead of navigable-looking operator surfaces.
- Refreshed tactical evidence to distinguish truthful unavailable routing from genuinely operable Manager slices.

Latest tactical delta (2026-04-09):
- Draft composer authority surface now uses generated permission artifacts (`specs/010-wizard-permission-parity/contracts/permission-matrix.json`, `timelock-surface.json`) and deterministic allowlist regeneration.
- Expert target resolution now reflects module presence + allowlist parity for additional targets (engagements, commerce disputes, housing manager, membership token, valuable action SBT, drafts manager visibility).
- Guided crucial-flow catalog now tracks enabled/disabled status with deterministic reasons for non-representable or non-timelock-executable flows.

Latest tactical delta (2026-04-10):
- Implemented feature `012-valuable-action-admin-ux` as a strict no-ABI vertical slice across `apps/indexer` + `apps/web`.
- Added deterministic ValuableAction lifecycle projection from existing registry events (create/update/activate/deactivate), community-scoped catalog/detail/readiness endpoints, and fail-closed authority-mode UX routing (`direct_write|governance_required|blocked`).
- Added cross-community boundary guards, activation safety controls, readiness truth signaling (`healthy|lagging|unavailable`), and targeted regression/replay test coverage.

---

## 2) Feature Matrix By Layer

| Feature | Contracts | Ponder Indexer | Manager (Next.js) | Evidence (code) |
|---|---|---|---|---|
| `3.1 Governance System` | Implemented | Partial | Partial | `contracts/core/ShiftGovernor.sol`, `contracts/core/CountingMultiChoice.sol`, `test/CountingMultiChoice.t.sol`; indexer proposal/vote handlers in `apps/indexer/src/index.ts`; proposal UI in `apps/web/app/governance/proposals/page.tsx`, `apps/web/components/governance/proposal-detail.tsx` |
| `3.2 Community Management` | Implemented | Partial | Partial | `contracts/modules/CommunityRegistry.sol`, `contracts/modules/ParamController.sol`, `test/CommunityRegistry.t.sol`, `test/ParamControllerVPT.t.sol`; only community registration projection in `apps/indexer/src/index.ts`; community list + placeholder detail in `apps/web/components/communities/community-list.tsx`, `apps/web/app/communities/[communityId]/page.tsx` |
| `3.3 Valuable Action & Engagement` | Partial | Partial | Partial | `contracts/modules/ValuableActionRegistry.sol`, `contracts/modules/Engagements.sol`, `contracts/modules/ValuableActionSBT.sol`, `test/ValuableActionRegistry.t.sol`, `test/Engagements.t.sol`, `test/ValuableActionSBT.t.sol`; engagement handlers in `apps/indexer/src/index.ts`; canonical engagements UI/routes in `apps/web/app/engagements/**` with legacy compatibility wrappers in `apps/web/app/claims/**` and shared components in `apps/web/components/claims/*`; Valuable Action admin slice in `apps/web/app/community/[id]/valuable-actions/page.tsx`, `apps/web/components/valuable-actions/**`, AccessManager-verified authority modes in `apps/web/hooks/useValuableActionAuthorityMode.ts`, and governance prefill templates (create/edit/activate/deactivate) in `apps/web/components/governance/direct-proposal-create.container.tsx`; engagement lifecycle truth (SHI-19): Manager list/detail queries validated against `apps/indexer/generated/schema.graphql`, composite `<communityId>:<engagementId>` ids, indexer-vocabulary status (`PENDING|APPROVED|REJECTED|REVOKED`), per-community `GET /communities/:communityId/engagements/readiness` (sync checkpoint vs RPC head) with banner, `Engagements.getEngagement` chain fallback with provenance labels (`Indexed` / `Chain (not yet indexed)` / `Chain-confirmed, indexer pending`), post-submit pending-indexer state, permissionless `Expired, resolve` action (`Engagements.resolveExpired`, simulated before sending, shown on list and detail only for PENDING engagements past the chain `verifyDeadline`, then pending-indexer state and Rejected outcome) in `apps/web/components/engagements/engagement-resolve-expired.tsx`, projected tallies/last-event tx evidence/revoker, `engagement_appeals` and `engagement_sbts` (ValuableActionSBT `TokenIssued`, correlated by the resolution tx) in `apps/indexer/src/engagements/**`; remaining gaps: indexer per-action authority endpoint is fail-closed and unconsumed, and the contract declares `AppealResolved` but never emits it and has no appeal-resolution function, so appeals only show submitted/pending (needs a `domain:contracts` follow-up) |
| `3.4 Verifier / Jury (VPT)` | Partial | Partial | Missing | `contracts/tokens/VerifierPowerToken1155.sol`, `contracts/modules/VerifierElection.sol`, `contracts/modules/VerifierManager.sol`, `test/VerifierPowerToken1155.t.sol`, `test/VerifierElection.t.sol`, `test/VerifierManager.t.sol`; juror selection projection only in `apps/indexer/src/index.ts`; no verifier management pages/components in `apps/web/app` |
| `3.5 Credential Management` | Implemented | Missing | Missing | `contracts/modules/CredentialManager.sol`, `test/CredentialManager.t.sol`; no credential tables/handlers in `apps/indexer/ponder.schema.ts`, `apps/indexer/src/index.ts`; no credential UI routes/components in `apps/web/app` |
| `3.6 Position & Role Management` | Implemented | Missing | Missing | `contracts/modules/PositionManager.sol`, `test/PositionManager.t.sol`; no position projection in `apps/indexer/ponder.config.ts` or `apps/indexer/src/index.ts`; no position UI in `apps/web/app` |
| `3.7 Investment Cohort System` | Implemented (SHI-333: one escrowed round per cohort with target, minimum and deadline; tranches released by milestones with due dates, a cohort-majority objection and an ERC-792 jury; refunds of the unreleased part; fixed share of sales proportional to money raised, capped per sale by `INVESTOR_SHARE_CAP_BPS`; `InvestorApproval` gates replacing the router or cohort manager; pausable) | Implemented (cohorts, rounds, milestones, objections, disputes, investor approvals; cohort detail and investor-approval endpoints) | Implemented (rounds list and create form, round page with invest/close/withdraw/milestone actions, investor votes) | `contracts/modules/CohortRegistry.sol`, `contracts/modules/InvestmentCohortManager.sol`, `contracts/modules/InvestorApproval.sol`, `test/CohortRegistry.t.sol`, `test/InvestmentCohortManager.t.sol`, `test/InvestorApproval.t.sol`, `test/MilestoneCurrencyRegressions.t.sol`; `apps/indexer/src/economy/cohort-handlers.ts`, `round-handlers.ts`, `investor-approval-handlers.ts`; `apps/web/components/economy/cohorts-panel.tsx`, `round-detail.tsx`, `investor-votes-panel.tsx` |
| `3.8 Revenue Distribution` | Implemented (SHI-333: `routeRevenue(token, amount, projectId)`; collecting cohorts paid first, only in the investment currency, capped at what they may be paid; the rest split by `WORK_SHARE_BPS` between positions and treasury; pull-based claims; pausable) | Implemented (revenue events incl. project kind) | Implemented (revenue panel) | `contracts/modules/RevenueRouter.sol`, `test/RevenueRouterCohort.t.sol`, `test/RevenueRouterPositions.t.sol`, `test/RevenueRouterInvariants.t.sol`; `apps/indexer/src/economy/revenue-handlers.ts`; `apps/web/components/economy/revenue-panel.tsx` |
| `3.9 Marketplace & Commerce` | Implemented (community storefront: restricted offers, each priced in one accepted currency with the investment currency as default and new currencies open to investor objection (SHI-331), order lifecycle, per-order refund policy snapshot, mint-and-pay, pausable) | Missing | Missing | `contracts/modules/Marketplace.sol`, `test/MarketplaceHousing.t.sol`, `test/MarketplaceDisputes.t.sol`; no marketplace projection handlers in `apps/indexer/src/index.ts`; marketplace routes now derive explicit unavailable/coming-soon states from capability metadata in `apps/web/lib/community-overview/availability.ts`, `apps/web/lib/community-overview/routes.ts`, `apps/web/app/marketplace/page.tsx`, `apps/web/app/marketplace/offers/page.tsx` |
| `3.10 Commerce Disputes` | Implemented (optional ERC-792/ERC-1497 arbitrator hook; without an arbitrator only the offer refund policy applies; no community-juror path by decision S12) | Missing | Missing | `contracts/modules/CommerceDisputes.sol`, `test/MarketplaceDisputes.t.sol`, `test/CommerceDisputesArbitration.t.sol`; no dispute tables/handlers in `apps/indexer/ponder.schema.ts`, `apps/indexer/src/index.ts`; no active dispute UI in `apps/web/app/marketplace/offers/[offerId]/page.tsx` |
| `3.11 Co-Housing Manager` | Implemented (units owned by the community treasury; reservations paid through the Marketplace; no direct stablecoin or staking) | Missing | Missing | `contracts/modules/HousingManager.sol`, `test/MarketplaceHousing.t.sol`; no housing projection in `apps/indexer/src/index.ts`; housing routes now derive explicit unavailable/coming-soon states from capability metadata in `apps/web/lib/community-overview/availability.ts`, `apps/web/lib/community-overview/routes.ts`, `apps/web/app/housing/page.tsx`, `apps/web/app/housing/reservations/page.tsx` |
| `3.12 Request Hub` | Implemented | Partial | Implemented | `contracts/modules/RequestHub.sol`, `test/RequestHub.t.sol`; request/comment/status/moderation handlers in `apps/indexer/src/index.ts`; request create/detail/comment/moderation UI in `apps/web/components/requests/*`, `apps/web/app/requests/page.tsx` |
| `3.13 Drafts Manager` | Implemented | Implemented | Implemented | `contracts/modules/DraftsManager.sol`, `test/DraftsManager.t.sol`; draft/version/review/escalation handlers in `apps/indexer/src/index.ts`; drafts create/list/detail/escalation UI in `apps/web/components/drafts/*`, `apps/web/app/drafts/page.tsx` |
| `3.14 Treasury Adapter` | Implemented (policy validation and Safe-ready payload builder with the Safe guard; not a wallet or executor; pausable) | Missing | Missing | `contracts/modules/TreasuryAdapter.sol`, `test/TreasuryAdapter.t.sol`; no treasury adapter projection in `apps/indexer/src/index.ts`; no treasury adapter UI in `apps/web/app` |
| `3.15 Parameter Controller` | Implemented | Missing | Missing | `contracts/modules/ParamController.sol`, `test/ParamControllerVPT.t.sol`, `test/ParameterIntegration.t.sol`; no param projection in `apps/indexer/src/index.ts`; no param management UI in `apps/web/app` |
| `3.16 Token System` | Implemented | Missing | Missing | `contracts/tokens/CommunityToken.sol`, `contracts/tokens/MembershipTokenERC20Votes.sol`, `contracts/tokens/VerifierPowerToken1155.sol`, `test/CommunityToken.t.sol`, `test/MembershipToken.t.sol`, `test/VerifierPowerToken1155.t.sol`; no token projection in `apps/indexer/src/index.ts`; no token management UI in `apps/web/app` |
| `3.17 SBT System` | Implemented | Partial | Partial | `contracts/modules/ValuableActionSBT.sol`, `contracts/modules/SBTAddons.sol`, `test/ValuableActionSBT.t.sol`, `test/SBTAddons.t.sol`; add-ons (SHI-329) in `apps/indexer/src/engagements/sbt-addon-handlers.ts` and `apps/web/components/settings/addons-panel.tsx`; optional community token (SHI-330, not core, not deployed yet) in `contracts/addons/CommunityTokenAddon.sol`, `test/CommunityTokenAddon.t.sol` and `apps/web/components/settings/community-token-panel.tsx`; no SBT projection in `apps/indexer/src/index.ts`; no SBT explorer/management UI in `apps/web/app` |
| `3.18 Project Factory` | Implemented | Missing | Missing | `contracts/modules/ProjectFactory.sol`; no project factory projection in `apps/indexer/src/index.ts`; no project factory UI in `apps/web/app` |

### Layer Summary

- Contracts: Broadly implemented across all feature areas, with remaining partials concentrated in unresolved cleanup seams (parts of `Engagements`) plus still-missing projection/UI layers elsewhere.
- Ponder indexer: Deep support for coordination/governance/engagement slices (`communities`, `requests/comments`, `drafts/reviews/versions`, `proposals/votes`, `engagements/jurors`), but missing most economic/commerce/token surfaces.
- Manager app: Functional for requests, drafts, governance proposals, and claims/engagement interactions; marketplace and housing now fail closed from explicit capability metadata with unavailable states, while disputes, token, economic, treasury, and other admin modules still lack operable UX.

---

## 3) Cross-Layer Drift Risks

1. Terminology transition still in compatibility window.
- Canonical work-verification route/copy and contract wiring now use `Engagements` (`apps/web/app/engagements/**`, `apps/web/lib/contracts.ts`, `apps/web/lib/graphql/queries.ts`).
- Legacy `/claims` wrappers and temporary query/contract aliases remain for migration safety and must be sunset explicitly after dependent links/tests are migrated.

2. Indexer under-projects deployed protocol surface.
- `apps/indexer/ponder.config.ts` includes only a subset of contracts.
- `apps/indexer/src/index.ts` handlers cover governance/coordination/engagement core, but no handlers for marketplace/housing/disputes/revenue/cohorts/tokens/treasury/credentials/positions/project factory.
- UI links to routes that assume these surfaces are available.

3. Community projection assumptions are not fully deterministic.
- Indexer uses deployment-derived `defaultCommunityId` in proposal and engagement writes (`apps/indexer/src/index.ts`) instead of deriving all joins from event context/module-community mapping.
- This is a multi-community risk for projection correctness.

4. UX navigation still has uneven truthfulness across some surfaces.
- Governance links to `/governance/activity`, but this route is not present (`apps/web/app/governance/page.tsx`; only proposal routes exist under `apps/web/app/governance/**`).
- Marketplace and housing now fail closed from explicit capability metadata, but community detail and other placeholder surfaces still need the same rigor (`apps/web/app/communities/[communityId]/page.tsx` and remaining placeholder modules).

5. Contract-level TODOs can propagate false completeness assumptions.
- `contracts/modules/CommerceDisputes.sol` no longer carries the admin-only juror TODO: commerce disputes use the optional arbitrator hook (decision S12); the juror path is intentionally not built.

---

## 4) Prioritized Implementation Backlog

### P0 (correctness and constitution compliance)

1. Normalize `Claims` to `Engagements` in app wiring.
- Replace `claims` contract config with `engagements` in `apps/web/lib/contracts.ts`.
- Update imports to `Engagements.json` and route/component naming plan.
- Ensure deployment key alignment with `deployments/*.json`.

2. Fix broken/phantom governance activity navigation.
- Either implement `/governance/activity` route and data source, or remove link in `apps/web/app/governance/page.tsx`.

3. Document and enforce single source of feature truth.
- Add a CI check that prevents manager routes from advertising unsupported indexed features unless explicitly flagged as placeholder.

### P1 (vertical slice completion for active UX promises)

1. Marketplace + Housing + Disputes indexer slice.
- Add contracts to `apps/indexer/ponder.config.ts`.
- Add schema tables and handlers for offers/orders/reservations/disputes.
- Replace placeholder pages in `apps/web/app/marketplace/**` and `apps/web/app/housing/**` with real data and actions.

2. Engagements/ValuableAction projection expansion.
- Add ValuableActionRegistry event handlers and richer engagement state (appeals/revocations/links).
- Ensure Manager detail pages use projected values instead of ad-hoc assumptions.

3. Multi-community projection hardening.
- Remove reliance on deployment `defaultCommunityId` where event-derived mapping is possible.
- Add replay tests for multiple community ids in one chain dataset.

### P2 (economic and admin operations)

1. Cohorts, revenue router, positions, credentials projections and manager pages.
- Index `CohortRegistry`, `InvestmentCohortManager`, `RevenueRouter`, `PositionManager`, `CredentialManager`.
- Ship manager slices for claims/withdrawals/admin actions with role-aware gating.

2. Treasury and parameter governance UX.
- Index `TreasuryAdapter` and `ParamController` changes.
- Add manager workflows for governance-managed parameter updates and treasury transaction previews.

3. Token and SBT explorer/admin tools.
- Add indexer and UI surfaces for CommunityToken, MembershipToken, VPT, SBT issuance/revocation views.

### P3 (tech debt and risk cleanup)

1. Resolve contract TODOs with tests.

2. Extend capability metadata beyond marketplace and housing placeholder surfaces.
- Reuse explicit capability metadata for remaining placeholder modules so unsupported routes render honest "not available on this deployment" states from config, not static copy.

---

## 5) Definition Of Done Checklist For Future Features

A feature is only complete when all checks below are `true`.

### Contracts
- [ ] Contract logic implemented with explicit access control and invariant preservation.
- [ ] Foundry tests added/updated for happy path, revert paths, and role boundaries.
- [ ] Emitted events are sufficient for deterministic off-chain projection.
- [ ] ABI sync executed for downstream consumers (`scripts/copy-ponder-abis.js`, `scripts/copy-web-abis.js`).

### Ponder Indexer
- [ ] New/changed contracts registered in `apps/indexer/ponder.config.ts`.
- [ ] Projection schema updated in `apps/indexer/ponder.schema.ts`.
- [ ] Event handlers implemented in `apps/indexer/src/index.ts`.
- [ ] Replay/backfill tested for deterministic outputs.

### Manager App
- [ ] Read paths query only indexed or direct on-chain data that exists in deployed contracts.
- [ ] Write paths map to real contract functions and deployment keys.
- [ ] Permission and role gating enforced in UI.
- [ ] Error handling translates common revert reasons into user-readable messages.
- [ ] No route labeled as live unless data + tx flow are actually operational.

### Cross-Layer Governance
- [ ] Terminology matches constitution and protocol canon (e.g., `Engagements`, not `Claims`).
- [ ] `contracts/FEATURES.md` and user-facing docs reflect shipped behavior, not aspirational behavior.
- [ ] Status review entry updated in `.github/project-management/STATUS_REVIEW.md` for meaningful deltas.

---

## How To Keep This File Updated

Run this update process whenever contracts, indexer handlers, or manager flows change:

1. Re-scan feature map.
- Use `contracts/FEATURES.md` as the canonical list (`3.1`-`3.18`).

2. Verify contract evidence.
- Confirm contract file exists and tests cover core flow (`contracts/**`, `test/**`).

3. Verify indexer evidence.
- Confirm contract registration (`apps/indexer/ponder.config.ts`), schema tables (`apps/indexer/ponder.schema.ts`), and handlers (`apps/indexer/src/index.ts`).

4. Verify manager evidence.
- Confirm route exists (`apps/web/app/**`), data query exists (`apps/web/lib/graphql/queries.ts`), and write/read integration exists (`apps/web/components/**`, `apps/web/lib/contracts.ts`).

5. Reclassify statuses.
- Apply `Implemented` / `Partial` / `Missing` strictly from code evidence.

6. Refresh drift risks and backlog priorities.
- Remove resolved risks, add new risks, and reorder backlog by correctness and constitution impact.

7. Record the delta.
- Add a short note in `.github/project-management/STATUS_REVIEW.md` referencing this file update.

8. Keep companion documents in lockstep.
- Confirm `.github/project-management/STATUS_REVIEW.md` still matches this file's current top risks and priorities.
- If they diverge, update both in the same PR before merge.

---

## 2026-10-16 Tactical Update (SHI-16 Overview Role & Access Inspection)

- Added a read-only "Role & access verification" section to the community overview (`apps/web/components/communities/overview/access-summary.tsx`), fed by chain-only AccessManager reads (`apps/web/lib/community-overview/access-reads.ts`) and a fail-closed evaluator (`access-inspection.ts`) that mirrors the selector-role checks in `apps/web/scripts/verify-access-wiring.mjs` (parity enforced by unit test), including the timelock ADMIN-role signal.
- Signals are `verified|mismatch|unavailable`; any failed read, missing module address, or missing AccessManager/timelock yields `unavailable`, never `verified`. The section does not depend on the indexer, so it stays authoritative when indexer health degrades.
- Role-holder visibility (informational, never affects the overall signal): the section lists the AccessManager and Timelock addresses with the timelock ADMIN-holder signal, and reports `hasRole(ADMIN, wallet)` for the connected wallet as the browser-available stand-in for the staging admin/deployer. The BootstrapCoordinator holder is shown as an explicit `not checked` because no browser-available address source exists (the script reads it from the deployment file); a disconnected wallet is also `not checked`, and failed or stale wallet reads are `unavailable`.
- Review hardening (Copilot on #27): a target only counts when the same module snapshot also shows positive contract-bytecode evidence for it (an EOA registered as a module would otherwise inherit the AccessManager's default ADMIN role and verify); and module reads / access reads are bound to the (chain, community) they were taken for, so switching community shows `checking` instead of the previous community's `verified` result.
- No contract, mutation, or indexer changes. The deployer/bootstrap checks from `scripts/verify-handoff-admin-role.ts` remain limited by the missing deployment-file inputs in the browser, as described above.

---

## 2026-03-25 Tactical Update (Community Overview Dashboard)

- Implemented Manager overview hub at `apps/web/app/communities/[communityId]/page.tsx` with strict `/communities/<id>` route scoping and no legacy `?communityId=` link leakage.
- Added hybrid truth composition for overview: on-chain authoritative module/parameter summaries plus indexer-backed latest-3 activity previews (Requests, Drafts, Proposals).
- Added honest indexer health behavior (`synced|lagging|error|unknown`) and capability signaling (`Coming soon`) for unavailable sections/actions.
- Added targeted regression coverage for route contracts, module/parameter rendering, CTA allowlist, activity preview constraints, section availability, and `useIndexerHealth` hook behavior.
- Validation evidence:
  - PASS: `pnpm exec vitest run ./lib/graphql/queries.test.ts --reporter=verbose`
  - PASS: `pnpm exec vitest run ./tests/unit/community-overview/indexer-health.test.tsx --reporter=verbose`
  - Full `apps/web` unit suite currently hits Node heap OOM in this environment (`pnpm -C apps/web test:unit`).

---

## 2026-03-06 Tactical Update (Manager Home Deploy Wizard)

- Added Manager Home deploy wizard scaffolding and foundational deploy domain modules in `apps/web/lib/deploy/*`, `apps/web/hooks/useDeployWizard.ts`, and `apps/web/hooks/useDeployResume.ts`.
- Added deterministic script-parity verification evaluator and on-chain snapshot reader (`CommunityRegistry` and role/module checks) for post-registration authority.
- Updated home route composition to render deploy wizard above communities index (`apps/web/app/page.tsx`).
- Expanded web unit coverage for wizard machine, preflight, verification parity, created-state gating, resume authorization, multi-community resume targeting, and home-route composition.
- Updated communities list navigation and optional-name fallback handling.
- Validation evidence: targeted feature test set passes via `pnpm exec vitest run ...` in `apps/web`.

## 2026-03-07 Tactical Update (Wizard Execution Path)

- Replaced fallback throw-only deploy behavior with a default user-signed step executor in `apps/web/lib/deploy/default-step-executor.ts` and wired it in `apps/web/hooks/useDeployWizard.ts`.
- Default wizard execution now performs concrete on-chain write attempts for `DEPLOY_STACK` and `WIRE_ROLES` using `writeContractAsync` + receipt confirmation, with deterministic step tx hash tracking.
- Added execution-flow tests in `apps/web/tests/unit/hooks/use-deploy-wizard-execution.test.tsx` covering successful end-to-end step sequencing and mid-flow failure persistence.

## 2026-03-09 Tactical Update (Staging Deployment Policy)

## 2026-10-21 Tactical Update (SHI-101 Authority Mode Contract)

- Single contract of record for the Manager deploy wizard: `PRECHECKS -> DEPLOY_STACK -> CONFIGURE_ACCESS_PERMISSIONS -> FINALIZE_AUTHORITY_MODE -> VERIFY_DEPLOYMENT`, replacing `HANDOFF_ADMIN_TO_TIMELOCK`.
- Admin-managed: deployer keeps ADMIN, timelock does not hold ADMIN, bootstrap coordinator ADMIN revoked.
- Governance-managed: timelock holds ADMIN, deployer and bootstrap coordinator do not.
- `VERIFY_DEPLOYMENT` asserts the selected mode with positive and negative ADMIN-holder checks; the community overview derives the mode from the same on-chain probes. Table of expected holders: `docs/EN/Layers.md`. No contract or indexer change.

## 2026-03-16 Tactical Update (Blocking Defect Logged: Wizard Static Address Reuse)

- Recorded branch-blocking defect `BUG-2026-03-16-DEPLOY-WIZARD-STATIC-ADDR` across feature artifacts (`spec.md`, `plan.md`, `research.md`, `quickstart.md`, `tasks.md`).
- Defect summary: Manager deploy wizard mutable steps currently route through static deployment JSON-backed addresses (`apps/web/lib/contracts.ts`) instead of run-scoped deployment outputs.
- Added explicit closure tasks `T060-T064` in `specs/004-single-community-architecture/tasks.md` and added new closure criteria (`FR-012`, `SC-008`) requiring run-scoped deploy targets only.
- Branch is no longer considered closable until `T060-T064` are complete with regression evidence.

## 2026-03-17 Tactical Update (Blocking Defect Closed: Wizard Static Address Reuse)

- Closed `BUG-2026-03-16-DEPLOY-WIZARD-STATIC-ADDR` by moving mutable deploy-step addressing to run-scoped state.
- `DEPLOY_STACK` now emits run-scoped addresses (`deploymentAddresses`) in `apps/web/lib/deploy/default-step-executor.ts`, and wizard session persistence now stores these addresses in `apps/web/lib/deploy/types.ts` + `apps/web/hooks/useDeployWizard.ts`.
- Mutable steps `CONFIGURE_ACCESS_PERMISSIONS` and `HANDOFF_ADMIN_TO_TIMELOCK` now consume `session.deploymentAddresses` and no longer resolve mutable targets through static deployment JSON lookup.
- Added regression tests in `apps/web/tests/unit/lib/deploy/default-step-executor.test.ts` proving static lookup is not used by mutable steps; focused suite validation passed (`2 files, 8 tests`).
- Closure tasks `T060-T064` are complete and branch closure blocker is removed.

- Adopted explicit Base Sepolia staging policy for current development cycle:
  - no legacy support requirements,
  - no incremental migration path requirements,
  - clean-slate full redeploy is expected when core architecture/behavior changes.
- Implementation and refactor decisions from this point should optimize for secure target-state architecture rather than backward compatibility with prior staged deployments.

## 2026-03-16 Tactical Update (Wizard State Contract + Staging Hardening)

- Completed deploy wizard state-machine contract alignment to the required five-step flow:
  `PRECHECKS -> DEPLOY_STACK -> CONFIGURE_ACCESS_PERMISSIONS -> HANDOFF_ADMIN_TO_TIMELOCK -> VERIFY_DEPLOYMENT`.
  (Historical: superseded by `FINALIZE_AUTHORITY_MODE` in the 2026-10-21 update below.)
- Split runtime execution responsibilities in `apps/web/lib/deploy/default-step-executor.ts` across access-configuration and explicit admin handoff phases.
- Hardened clean-slate staging behavior in `apps/web/hooks/useDeployWizard.ts` by rejecting incompatible resume sessions and forcing fresh starts from `PRECHECKS`.
- Added staging-policy test coverage:
  - web: legacy/incompatible resume-session rejection in `apps/web/tests/unit/hooks/use-deploy-wizard-execution.test.tsx`
  - contracts: post-handoff bootstrap admin cannot be reclaimed in `test/DeploymentRoleWiring.t.sol`
- Validation evidence synced in `specs/004-single-community-architecture/quickstart.md`:
  `pnpm forge:test` PASS (485), `pnpm hh:compile` PASS, ABI copy PASS, indexer build/startup PASS, focused wizard web tests PASS (15).

## 2026-11-23 Tactical Update (SHI-146 Verification Rejects Unwired Registry Modules)

- `readVerificationSnapshot` (`apps/web/lib/deploy/onchain.ts`) now rejects when the registry returns a zero `verifierPowerToken`, `requestHub` or `valuableActionRegistry`, with `Community N has no module registered for <module>: the registry wiring step did not complete`, and makes no call to the zero address. The wizard marks `VERIFY_DEPLOYMENT` failed with that reason and Resume stays available.
- Modules with a run-scoped fallback (marketplace, positionManager, engagements, credentialManager, investmentCohortManager, revenueRouter) keep their previous behavior; `countingMultiChoice` is not required (SHI-172 Option B).
- Tests: `apps/web/tests/unit/lib/deploy/onchain-verification-snapshot.test.ts`, `apps/web/tests/unit/hooks/use-deploy-wizard-execution.test.tsx`.
- QA (Base Sepolia): deploy a community with MetaMask and Rabby after SHI-168/SHI-169; "Verificar" must finish. On a community with no registered modules it must show the incomplete-wiring message, not a call to `0x0…0`.

## 2026-12-03 Tactical Update (SHI-21 Governance Handoff Verification)

- Added a "Governance handoff verification" section to the community overview (`apps/web/components/communities/overview/handoff-verification.tsx`, `apps/web/lib/community-overview/handoff-verification.ts`), derived from the SHI-16 chain-only access reads plus an optional `hasRole(ADMIN, bootstrapCoordinator)` read when `NEXT_PUBLIC_BOOTSTRAP_COORDINATOR` is configured.
- Positive checks (timelock holds ADMIN; ADMIN-gated selectors verified) and negative checks (the real former staging admin, i.e. the community creator read from the chain-only `CommunityRegistered` event via `apps/web/lib/community-overview/community-creator.ts`, and the BootstrapCoordinator) mirror `scripts/verify-handoff-admin-role.ts`. Lingering ADMIN on a former holder is a failure state; Admin-managed communities report "Handoff not performed"; any unreadable or unconfigured probe is `unknown`, so `Handoff complete` requires every probe to be readable. The connected wallet is never used as a stand-in: if the creator cannot be read, the former-admin check is `unknown`.

## 2026-12-03 Tactical Update (SHI-147 Deploy Wizard Shows The Real Planned Transactions For Steps 3 And 4)

(Historical: SHI-443 changed the transactions of these steps on 2026-12-30; see the changelog in `STATUS_REVIEW.md`.)

- The legacy multi-transaction registration path was already removed by SHI-182. On current main, step 3 (`CONFIGURE_ACCESS_PERMISSIONS`) sends `CommunityRegistry.bootstrapCommunity` then `BootstrapCoordinator.bootstrapAccessAndRuntime`; step 4 (`FINALIZE_AUTHORITY_MODE`) sends `AccessManager.grantRole` (timelock), `revokeRole` (coordinator) and `revokeRole` (deployer) in governance-managed mode, and only `revokeRole` (coordinator) in admin-managed mode.
- The remaining defect was in the UI/metadata: step 4 declared 2 (governance) / 0 (admin) transactions, the list grew with `confirmed + 1` while running, and a stale generic "post-wiring" row and "Additional setup transactions may run" subtitle remained.
- `getPlannedTransactions` (`apps/web/lib/deploy/wizard-machine.ts`) is now the single source for the planned list (contract, function) and for `expectedTxCount` of steps 3 and 4. `DeployStepList` renders the fixed list with contract, function and a one-line purpose (`deploySteps.plannedPurpose` in `apps/web/lib/i18n.ts`) and never grows past it. No contract, indexer or deploy-order change.
- Tests: `apps/web/tests/unit/lib/deploy/wizard-machine.test.ts`, `apps/web/tests/unit/components/deploy-step-list.test.tsx`, `apps/web/tests/unit/lib/deploy/factory-step-executor.test.ts` (transactions sent equal the plan).
- QA (Base Sepolia): run the wizard to steps 3 and 4; before signing, check the total (2 for step 3; 3 or 1 for step 4) and the contract.function and purpose of each row; sign them all and confirm the count never grows.

## 2026-12-14 contracts-column refresh (docs pass)

After PRs #183-#188 merged into `ia/develop`, the contracts column and the stale contract claims above were corrected against the merged code (token always 1:1 backed, storefront Marketplace, arbitrator hook, Safe path, pause switch on fund modules, quorum 51% + 33% holdings cap, per-community registry admin). The `Indexer` and `Manager` columns of the matrix are owned by the indexer and Manager passes and are NOT re-verified here; re-read them against `apps/indexer` and `apps/web` before relying on them. Appeal events (`AppealSubmitted`, `AppealResolved`, `AppealJurorsAssigned`, `AppealVoted`) are emitted by `Engagements.sol`.
