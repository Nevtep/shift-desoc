# SHI-279 Engagement reputation (WORK points): cumulative per community, no decay
Linear: SHI-279 (Improvement, `domain:contracts`, `workflow:needs-spec`). Delivery branch: `imp/SHI-279/engagement-reputation` (PRs against `ia/develop`). Runners: Foundry (contracts), vitest (web), indexer unit/integration + `check:events`/`check:compat`.
Risk: item 1 and 3 (persisted token data format; ABI/selector of `mintEngagement` and the `ValuableAction` struct consumed by Engagements, Registry, indexer and Manager). Independent verifier required for T3, T4 and T6.
Status: SPECIFIED and CONFIRMED (owner, 2026-12-13), not implemented. All open questions are resolved.

## Objective
Engagement reputation: every approved engagement that is configured to carry points records them on the holder's WORK SBT (`TokenData.points`). The holder's reputation in a community is the cumulative sum of the points of their active WORK tokens. It is shown in the Manager and fed by the indexer. No decay of any kind.

## Problem
`docs/EN` and `docs/ES` promise a "WorkerPoints" reputation with weekly decay, EMA, lifetime-vs-current points and a governance-adjustable decay rate. None of it exists in the contracts. Meanwhile engagement tokens are minted with zero points, so there is no engagement reputation at all.

## Scope
- Docs EN/ES: remove the decay/EMA/lifetime-vs-current claims and describe engagement reputation as cumulative per community.
- Contracts: a per-action points field flows through `Engagements` into `mintEngagement` and `TokenData.points`.
- Indexer: points per token and cumulative per holder per community.
- Manager: reputation on the member profile and where a provider is shown, EN/ES.
- Runbook Known gap updated when it lands.

## Non-goals
- Decay of any kind (weekly, EMA, time-based, governance-adjustable).
- Changing POSITION/ROLE revenue-weight points (`mintPosition`, `mintRoleFromPosition`, `definePositionType`, `RevenueRouter` position pool).
- Verifier reputation / `updateReputation` (see Finding F8): out of scope.
- An on-chain cumulative counter or on-chain "recent activity" counter.
- Backfilling points on WORK tokens already minted.

## Specs
Owner decisions (2026-12-13, quoted from SHI-279 verbatim):
- S1 "Purpose: engagement reputation builds trust in a service provider. It gives outsourced workers a reputation history per community. It is the reputation of ENGAGEMENTS (WORK SBTs), the counterpart of what ROLE SBTs are for positions."
- S2 "No decay. Reputation earned for finished work does not lose value over time. The weekly decay, governance-adjustable decay rate, lifetime-vs-current points and EMA claims are removed from the docs, not implemented."
- S3 "Recent activity, if an app needs it, is derived from the `issuedAt` of the holder's latest WORK token (already stored in `TokenData`) plus app-level logic; no on-chain decay or activity counter."
- S4 "Both halves ship: fix the documentation (EN and ES) AND implement the points in the code."
- S5 "Non-goals: Decay of any kind. Changing POSITION/ROLE revenue-weight points."

Design specs (derived from the audit; confirmed by owner 2026-12-13, "confirmo las 6"):
- S6 Per-action points live in the registry as a new field `uint32 engagementPoints` appended at the END of `Types.ValuableAction` (precedent: `positionPoints` already lives there; the value is per action, while ParamController is keyed by `communityId` only and has no per-action key; no shadow config). Set by whoever creates/proposes the action (member proposal or authority), exactly like `membershipTokenReward`. `0` means "no reputation for this action" and is valid.
- S7 Decouple from governance power: `Engagements` stops deriving points from `membershipTokenReward` and the implicit default `10`. Points come only from `engagementPoints`. `membershipTokenReward` keeps its meaning (MembershipToken minted) and its `!= 0` validation.
- S8 New signature `mintEngagement(address to, Types.EngagementSubtype subtype, bytes32 actionTypeId, uint32 points, bytes metadata)`. Only subtype WORK may carry points; the SBT reverts `InvalidInput("Points only for WORK")` when `points > 0` for CREDENTIAL or ROLE. `Registry.issueEngagement` (authority issuance, no verification) keeps its signature and passes `0`: reputation is earned through verified work only.
- S9 Additive event on the SBT, emitted for every `mintEngagement`: `EngagementPointsRecorded(uint256 indexed tokenId, uint256 indexed communityId, address indexed subject, uint32 points)`. `TokenIssued` is NOT changed (indexer ABI compatibility); the indexer joins both by `tokenId`.
- S10 Revocation: a revoked engagement already closes its token (`setEndedAt`, `EngagementRevocationEffects.sbtClosed`). Reputation counts only tokens with `endedAt == 0`; revoked work stops counting. Existing behavior of `revoke` is unchanged.
- S11 Migration: existing WORK tokens keep `points = 0`; no backfill. Actions created before the change have no `engagementPoints` and therefore award 0 until redeployed or re-proposed (the registry struct changes, so staging communities are redeployed; the SBT is not upgradeable). Note in docs and runbook.
- S12 Indexer: `engagement_sbts` gains `points` (default 0) and `endedAt` (nullable). New read model: per (communityId, holder) cumulative points of active WORK tokens, completed-work count and `lastWorkAt` (latest WORK `issuedAt`, for S3). `check:events` and `check:compat` stay green. WORK points must never be mixed into the existing wallet `totalPoints` (it sums position/role points today, see F6): expose a separate `reputationPoints`.
- S13 Manager: member profile shows cumulative engagement reputation per community and a history of completed actions (action title, points, date); the provider view (marketplace seller identity) shows the reputation badge read from the indexer (no on-chain commerce coupling). The valuable-action create/propose form gets an `engagementPoints` field (default 10 prefilled, accepts 0). All copy EN/ES.
- S14 Docs EN/ES: every claim listed in "Docs to fix" is removed or rewritten to cumulative, no-decay engagement reputation; the runbook Known gap (EN and ES line 155) is removed when the feature lands, and a QA step added.
- S15 Deploy artifacts: the SBT, Engagements, Registry (and interface importers) bytecode changes. Regenerate with `pnpm hh:compile` then `node scripts/copy-web-deploy-artifacts.js`; verify with `node scripts/copy-web-deploy-artifacts.js --check`. The role matrix selector changes (`apps/web/lib/deploy/access-matrix.json` is the single source) and role wiring must be re-run on any redeployed community.

## Audit findings (verified against the repo at `d4b1702`)
- F1 `ValuableActionSBT.mintEngagement(to, subtype, actionTypeId, metadata)` mints with `points: 0, weight: 0` (`contracts/modules/ValuableActionSBT.sol:78-100`). `_mapSubtypeToKind` maps ROLE->ROLE, CREDENTIAL->CREDENTIAL, else WORK (`:237-241`). The only event is `TokenIssued(tokenId, kind, communityId, subject)` (`:24`): no points. `setEndedAt` emits no event (`:204`).
- F2 `Engagements._applyApprovalEffects` (`contracts/modules/Engagements.sol:511-570`) computes `participantPoints = membershipTokenReward > 0 ? membershipTokenReward : 10` and writes it only into the metadata JSON (`:539-550`), then calls `mintEngagement(participant, _mapCategoryToSubtype(category), bytes32(typeId), metadata)` (`:555`). `_mapCategoryToSubtype` yields CREDENTIAL or WORK only (`:807-810`): Engagements never mints ROLE.
- F3 `Types.ValuableAction` (`contracts/libs/Types.sol:30-67`) has no WORK points field; `positionPoints` (default points for position assignments) and `verifierRewardWeight` exist. The registry validates `membershipTokenReward != 0` (`ValuableActionRegistry.sol:500`). Constructors of the struct: `Types.ValuableAction(` in `test/Engagements.t.sol` (6), `test/RequestHub.t.sol`, `test/Wiring.t.sol`, `test/ValuableActionRegistry.t.sol` (1 each); web builders in `apps/web/hooks/useValuableActionAdminMutations.ts:64,83,139` and `apps/web/lib/deploy/initialization.ts:21`.
- F4 Callers of `mintEngagement`: `Engagements.sol:555` and `ValuableActionRegistry.issueEngagement` (`:317`, authority path). The selector is listed in `apps/web/lib/deploy/access-matrix.json:249` (role `VALUABLE_ACTION_SBT_MANAGER_ROLE`), `specs/010-wizard-permission-parity/contracts/permission-matrix.json` (legacy) and `scripts/legacy/deploy-complete.ts:922` (legacy).
- F5 Real, working points: POSITION (`mintPosition`, `mintRoleFromPosition`), consumed by `RevenueRouter` (`registerPosition` requires `kind == POSITION` and `points > 0`, `RevenueRouter.sol:106-116`; claim math `:258-268`; INVESTMENT weight `:278`). `RevenueRouter` never reads WORK points: adding WORK points does not touch revenue.
- F6 Indexer: `engagement_sbts` has no points/endedAt (`apps/indexer/ponder.schema.ts` ~line 141-150). `projectTokenIssued` (`apps/indexer/src/engagements/sbt-projection.ts`) and the handler `ValuableActionSBT:TokenIssued` (`apps/indexer/src/index.ts:1534`) store kind/subject/issuedAt only. `apps/indexer/src/profile/sbts.ts` sets `points` only for position types (null for WORK) and `totalPoints` sums active items' points (`:99`), so naively filling WORK points there would mix reputation into position points. `closePositionToken`/`setEndedAt` are not events; WORK closure must come from `EngagementRevocationEffects(engagementId, participant, tokenId, sbtClosed, reward)`. (T6 must verify whether a handler for it already exists.)
- F7 Manager: `apps/web/lib/profile/sbts.ts`, `components/profile/member-sbt-profile.container.tsx:49` (shows points only when non-null), `components/profile/wallet-sbt-summary.tsx:33` (`totalPoints`), `lib/i18n-sbt-profile.ts` (EN/ES `points`). Provider identity surface: `components/commerce/marketplace-panel.tsx` (orders carry `seller`, `Marketplace.sol:65`). No reputation display exists.
- F8 `updateReputation(jurors, accurate)` does not exist in any contract or code. It appears only in the sequence diagrams `docs/EN/Flows.md:168` and `docs/ES/Flows.md:142`; the contract reports verification results to `VerifierManager` (`Engagements.sol:489`, "replaces old reputation system"). It is verifier accountability, separate from engagement reputation: no overlap, out of scope (diagram fix tracked in T1/T2 only if the owner agrees, see Open questions).
- F9 No decay, EMA, lifetime-points or `WorkerPoints` logic exists anywhere in `contracts/`.
- F10 Docs also describe a fictional `workerSBT.getWorkerPoints(...)`/`getTotalActivePoints` consumer API (Marketplace, Housing, RevenueRouter, ProjectFactory ES pages). Not implemented; see Open questions.

## Docs to fix (T1 EN, T2 ES)
EN:
- `docs/EN/Tokenomics.md:147` (Token Properties row "Decay | WorkerPoints decay over time"); `:159-178` ("WorkerPoints System", "Decay Mechanism": weekly decay, governance-adjustable rate, lifetime vs current points) -> rewrite as cumulative engagement points per community.
- `docs/EN/Layers.md:326` ("WorkerPoints with time-based decay").
- `docs/EN/Flows.md:166` (`E->>SBT: mint(worker, type, points)`: keep, now true) and `:112` (`mint(worker, actionType)`, align); `:168` `updateReputation` diagram line (verifier side, see Open questions).
- `docs/EN/Architecture.md:2209` ("ValuableActionSBT with WorkerPoints EMA tracking (completed)").
- `docs/EN/contracts/ValuableActionSBT.md` (336 lines): whole WorkerPoints/decay model is fiction: lines 5, 33-49 (state + `DECAY_PERIOD`, `DEFAULT_DECAY_RATE`, `workerPointsDecayRate`), 70-110 (award + decay), 120-131 (achievements keyed on lifetime points), 165-167 (governance adjusts decay), 194-198, 209, 222-252 (view API, `WorkerPointsDecayUpdated`, `MAX/MIN_DECAY_RATE`), 263-272, 287-298, 313-336 ("Point Decay Model", closing claims). Rewrite to the real `TokenData` model plus S6-S9.
- `docs/EN/contracts/Engagements.md:306,322` ("WorkerPoints on approved engagements").
- `docs/EN/contracts/ValuableActionRegistry.md`: document `engagementPoints`.
- `docs/EN/Whitepaper.md:1433` ("Reputation Decay: Poor performers naturally lose influence over time"): verifier context; see Open questions.
ES:
- `docs/ES/Tokenomics.md:154-170` ("WorkerPoints y Decaimiento", EMA, `getActivePoints`, "Propósito del Decaimiento") and `:522` ("Decaimiento de Reputación").
- `docs/ES/Layers.md:286` ("WorkerPoints con decaimiento basado en tiempo").
- `docs/ES/Flows.md:140` (`mint(worker, tipo, puntos)`), `:88`, `:142` (`updateReputation`).
- `docs/ES/Architecture.md:1215` (diagram "WorkerPoints"), `:1265` ("WorkerPoints actualizados"), `:1764` ("Reputation Decay").
- `docs/ES/Whitepaper.md:161,197,497,521,529,633,899` (WorkerPoints as revenue/reputation basis; `:633` "seguimiento EMA de WorkerPoints"). Note: revenue split is by POSITION points, not WORK points; rewrite accordingly.
- `docs/ES/contracts/ValuableActionSBT.md:8-70,131` (`WorkerData`, `effectivePoints` "después de la decadencia", `addWorkerPoints`); `docs/ES/contracts/Engagements.md`, `ValuableActionRegistry.md`.
- Fictional consumer snippets (see F10): `docs/ES/contracts/Marketplace.md:254-280,322`, `HousingManager.md:231-245`, `RevenueRouter.md:287-310`, `ProjectFactory.md:166-169`; EN counterparts `docs/EN/contracts/Marketplace.md:121,171-175,274,301`, `ParamController.md:22,157`, `DraftsManager.md:254`, `MembershipTokenERC20Votes.md:495`.
Runbook (T8): `docs/EN/guides/BaseSepolia-Admin-Validation-Runbook.md:155` and `docs/ES/guides/BaseSepolia-Admin-Validation-Runbook.md:155` ("WORK points are not shown: `ValuableActionSBT.mintEngagement` mints with zero points and the registry has no WORK points field.") -> remove; add to the engagement step (EN/ES row 2.3.4) "the WORK token carries the action's points and the member profile shows the cumulative reputation".

## Tasks
Each task is one reviewable work unit (about 400 changed lines or less) and one commit. Strict TDD: failing test first.
- [ ] T1 (S2,S3,S14) Docs EN: remove decay/EMA/lifetime claims; rewrite `contracts/ValuableActionSBT.md` to the real model; Tokenomics/Layers/Flows/Architecture/Engagements/Registry pages; EN fictional-consumer snippets. Check: `grep -rniE "decay|EMA|lifetime|WorkerPoints" docs/EN` returns only unrelated hits (investor ROI decay, burn-rate EMA, `VALUABLE_ACTION_PENDING_EXPIRY` lifetime). Risk: none.
- [ ] T2 (S2,S14) Docs ES, same scope as T1 plus the ES Whitepaper/Architecture lines. Risk: none.
- [ ] T3 (S6,S7,S15) Contracts A: append `engagementPoints` to `Types.ValuableAction`; registry stores/emits it (`ValuableActionCreated` carries the struct); tests first: create/propose/proposeByAuthority round-trip the field, `0` accepted, `membershipTokenReward == 0` still rejected, existing validations unchanged; update the struct literals in the four test files; regenerate ABIs. Risk: item 3 (struct is part of the public ABI, event payload decoded by the indexer). HIGH.
- [ ] T4 (S7,S8,S9,S10,S11,S15) Contracts B: `mintEngagement` new signature + `EngagementPointsRecorded`; `Engagements` passes `engagementPoints` (WORK only; CREDENTIAL passes 0), metadata JSON uses the same value; `issueEngagement` passes 0; interface; `access-matrix.json` selector; legacy `scripts/legacy/deploy-complete.ts` selector; tests first: points stored on approval, zero-points action, CREDENTIAL with points reverts, appeal-win path mints points (`_applyApprovalEffects` is shared), revoke closes the token and points stay on the token, POSITION/ROLE/`RevenueRouter` flows unchanged (differential check against the base commit), `issueEngagement` mints 0; `pnpm hh:compile` + `node scripts/copy-web-deploy-artifacts.js` + `--check`; `pnpm forge:test`. Risk: item 1 and 3 (persisted `TokenData.points` format, selector change needs role re-wiring). HIGH, own commit, independent verifier.
- [ ] T5 (S13) Manager form: `engagementPoints` in `useValuableActionAdminMutations.ts`, `deploy/initialization.ts`, valuable-action create/propose form and guided templates, i18n EN/ES, vitest. Risk: none (UI over T3 ABI).
- [ ] T6 (S9,S10,S12) Indexer: schema (`points`, `endedAt` on `engagement_sbts`), handler for `EngagementPointsRecorded`, closure from `EngagementRevocationEffects`, reputation read model + endpoint (per community/holder: cumulative active points, completed count, `lastWorkAt`, history list), copy ABIs, integration tests (cumulative sums, revoked work stops counting, zero-points work counted as completed with 0, other kinds untouched), `check:events`, `check:compat`. Risk: item 3 (event/ABI compatibility). HIGH.
- [ ] T7 (S13) Manager display: member profile reputation + history, provider badge in `marketplace-panel.tsx`, `wallet-sbt-summary` keeps `totalPoints` for position/role and adds separate reputation, EN/ES, vitest. Risk: none.
- [ ] T8 (S14) Runbook EN/ES: remove Known gap line 155, extend step 2.3.4 with the QA from the issue; final seam check (forge, indexer unit/integration/compat, web unit). Risk: none.

## Checks
- `pnpm forge:test` (focus `--match-path test/Engagements.t.sol`, `test/ValuableActionSBT.t.sol`, `test/ValuableActionRegistry.t.sol`, then full), `pnpm forge:cov`, `pnpm cov:gate`
- `pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `node scripts/copy-web-deploy-artifacts.js --check`
- `pnpm --filter @shift/indexer run test:unit`, `test:integration`, `check:events`, `check:compat`
- `pnpm --filter @shift/web test:unit`
- Differential check (T4): run existing `RevenueRouter`/position/credential tests against base and change; no output difference.
- QA (Base Sepolia): complete an engagement for an action with `engagementPoints > 0`; the contributor's profile shows the cumulative reputation and the completed action; the provider view shows the badge; docs EN/ES no longer mention decay; runbook Known gap removed.

## Open questions (all RESOLVED, confirmed by owner 2026-12-13)
1. RESOLVED: S6: confirm the points live as `engagementPoints` on the registry `ValuableAction` (recommended) rather than ParamController.
2. RESOLVED: S7: confirm full decoupling and `0` = no reputation (no implicit default 10), with the Manager form prefilling 10.
3. RESOLVED: S9: confirm an additive `EngagementPointsRecorded` event rather than changing `TokenIssued` or having the indexer read `getTokenData`.
4. RESOLVED: S11: confirm no backfill and that staging communities are redeployed (registry struct and SBT selector change).
5. RESOLVED: Docs scope: also fix the verifier-side "Reputation Decay" claims (Whitepaper EN 1433, Architecture ES 1764), the `updateReputation` diagram lines and the fictional `workerSBT.getWorkerPoints` consumer snippets (F10)? Decision: yes, as reword/removal only, since they are the same unimplemented-decay family.
6. RESOLVED: S13: provider view = marketplace seller badge via the indexer only. Confirm, or name another provider surface.

## Log
- L1 2026-12-13 Request (SHI-279, owner): "Engagement reputation (WORK points): cumulative per community, no decay; fix docs EN/ES and implement in contracts, indexer and Manager". Owner decisions are quoted verbatim in S1-S5.
- L2 2026-12-13 Audit completed on `d4b1702` (ia/develop): findings F1-F10 above. Engram recovery: no prior memory on WORK points in project `shift-desoc`.
- L3 2026-12-13 Key risk found: `TokenIssued` carries no points and `setEndedAt` emits no event, hence S9 (additive event) and closure via `EngagementRevocationEffects`; wallet `totalPoints` would mix reputation with revenue points, hence the separate `reputationPoints` (S12).
- L4 2026-12-13 Owner confirmation of the six open questions, verbatim: "confirmo las 6". S6-S15 are firm decisions; the Docs scope question (5) is resolved as yes (reword/removal only); the provider view (6) is the marketplace seller badge via the indexer.
