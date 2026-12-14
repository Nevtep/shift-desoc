# SHI-303 Wizard: require a Safe as the treasury and remove the arbitrary-EOA option (STUB)

- Objective: the deploy wizard must not accept an arbitrary wallet (EOA) as the community treasury once the Safe provisioning exists.
- Linear: SHI-303 (I32; decisions S17 / D8). Branch (when unblocked): `imp/SHI-303/wizard-safe-treasury` from `ia/develop`.
- Delivery strategy: `ask-on-risk`. Test runner: `pnpm --filter @shift/web test:unit` (wizard/config tests under apps/web/tests/unit and lib/deploy tests).
- Status: STUB. Detailed Specs and tasks are intentionally NOT written: the Safe issues SHI-244..248 (Safe-custodied community treasury) are still being defined by the owner. This document records the dependency and the decision only; expand it into a full ODD document once the Safe definition lands.

## Decision (owner, S17 / D8)

"Dependency, not decision: there is no launch without the Safe; the treasury must always be a Safe. The wizard still lets the admin set any wallet (the owner uses the deployer wallet). Order: build the Safe path first (SHI-244..248), then remove the arbitrary-EOA treasury option (I32). Interim: staging only, a deployer EOA treasury is accepted and labeled \"staging, not launchable\"."

Issue text (SHI-303): "There is no launch without the Safe: the treasury must always be a Safe. ... After the Safe path from SHI-244..248 lands, remove the option of an arbitrary EOA as treasury. Until then the staging setup may use the deployer EOA, labeled \"staging only, not launchable\"; this issue only removes the option, it does not rebuild the Safe flow (not duplicated)."

## Current state (verified)

- `createDefaultDeploymentConfig` pre-fills `treasuryVault` with the connected wallet (apps/web/lib/deploy/config.ts:47) and `validateDeploymentConfig` only checks it is non-empty and a valid address (config.ts:89,97-101): any EOA is accepted. The staging runbook relies on that (runbook 0.1: wallet A is deployer and admin).
- `treasuryVault` feeds the deploy plan (apps/web/lib/deploy/factory-step-executor.ts) and `RevenueRouter.setCommunityTreasury` / `CommunityTokenHandlers` projections show the address (apps/indexer/src/economy/revenue-handlers.ts:~48).

## Dependency

- Blocked by SHI-244..SHI-248 (Safe path; definition pending). Blocks the single runbook run (SHI-327): SHI-327 must not run before this lands, or the runbook records that the staging treasury is a labeled EOA.
- Related: SHI-294 (TreasuryAdapter cleanup; the Safe is the withdrawal destination).

## Scope, when expanded

Wizard validation rejects an EOA treasury (contract-code check on the destination: a Safe is a contract; optionally verify Safe `VERSION()`/`getOwners()` through the Safe interface defined by SHI-244..248); the transitional "staging only, not launchable" label until then; the treasury page shows the Safe.

## Non-goals

Rebuilding the Safe flow (SHI-244..248 own it); changing existing communities' treasury.

## Interim guidance for the implementer of other issues

Do not depend on this issue: while it is a stub, SHI-327 (runbook) keeps the deployer EOA as the staging treasury and the runbook records it as "staging only, not launchable" (SHI-327 S7). The wizard label itself belongs to this issue when it is expanded.

Risk (when expanded): item 2/5 (treasury configuration, deploy flow) = high: independent verifier.

## Open questions

- When SHI-244..248 are defined: how to detect "is a Safe" in the browser (code size > 0 + Safe `getOwners()` call vs an allowlist of Safe singleton addresses). Not decidable before that definition; no default is needed because nothing is implemented from this stub.

## Log

- L1 (2026-12-14, owner request via triage): "SHI-303 (I32, wizard requires a Safe as treasury) depends on the Safe issues SHI-244..248, whose definition the owner is still finishing: write only a short stub doc for it that records the dependency and the decision (treasury always a Safe, an arbitrary EOA must stop being accepted once the Safe provisioning exists), without detailed tasks."
- L2 (2026-12-14, web session) NOT implemented, reported to the parent. Verified current state: `lib/deploy/config.ts` already rejects an EOA treasury unless the explicit `allowEoaTreasury` opt-in is set (`validateDeploymentConfig`), so the validation half of the Scope exists. What is missing is the transitional "staging only, not launchable" label and the Safe-aware treasury field in `components/home/deploy-config-form.tsx`, which is outside the allowed edit surfaces of this pass; the contract-code/`getOwners()` detection question stays open as recorded above.
- L3 (2026-12-14, web) The transitional label is implemented in `DeploySafeTreasuryPanel`: when the config has `allowEoaTreasury` and a `treasuryVault`, the panel shows that address with the text "Staging only, not launchable" (ES: "Solo staging, no lanzable") instead of the Safe field. `lib/deploy/config.ts` unchanged (it already rejects an EOA unless the flag is set). Contract-code/`getOwners()` detection remains open (see Open questions). The editable `treasuryVault` field in `deploy-config-form.tsx` is still outside the edited files.
