# InvestmentCohortManager Contract

The InvestmentCohortManager is the **investor entry point** of a community. It creates cohorts, lets investors fund the community in one transaction, issues the INVESTMENT SBT that carries their revenue weight, and optionally holds capital in escrow for **staged release by milestones**. Storage lives in [CohortRegistry](CohortRegistry.md); SBT minting goes through ValuableActionRegistry.

## Purpose & Role

- Governance (or the admin in Admin-managed mode) creates and activates cohorts.
- An investor calls `invest`: the investment token (USDC) goes **straight to the community treasury Safe** in the same call that issues the investment SBT. The contract never holds that capital.
- Alternatively, a cohort can be part of a **staged-release plan**: capital is committed into this contract's escrow and released to the Safe tranche by tranche as milestones are validated.
- It enforces the cohort rules (active, not expired, terms accepted) and is pausable.

Investors fund the community and recover a share of future sales (a **recovery target**, never a guarantee). There is **no investor withdrawal**: capital that reached the treasury cannot be taken back, and the only refund in the system is governance-enabled and covers capital that was never released from a staged-release escrow. The whole amount can be lost. "Put money for a while and get it back" products are out of scope.

## Core Architecture

```solidity
CohortRegistry          public immutable cohortRegistry;
ValuableActionRegistry  public immutable valuableActionRegistry;
ValuableActionSBT       public immutable sbt;
uint256                 public immutable communityId;
ICommunityRegistry      public immutable communityRegistry;   // source of the treasury Safe (treasuryVault)
IERC20                  public immutable investmentToken;     // the backing asset (USDC)
```

## Key Functions & Logic

### Cohorts (restricted; ADMIN, or the Timelock in governance mode)

- `createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)` (`whenNotPaused`): delegates to the registry and emits `CohortCreated`. There is no `communityId` argument; the manager is bound to one community.
- `setCohortActive(cohortId, active)`: not paused (a safety valve).

### Direct entry: `invest(cohortId, amount, acceptedTermsHash, metadata)`

Open to any caller, `nonReentrant`, `whenNotPaused`. Reverts when:

- `amount` is zero or above `uint128`;
- the cohort belongs to a staged-release plan (`Staged cohort`, use `commit`);
- `acceptedTermsHash` differs from the cohort `termsHash` (`Terms mismatch`; the investor must accept the plain risk statement the hash points to);
- the cohort is inactive or expired (`endAt`);
- the community has no treasury Safe registered (`treasuryVault == 0`).

It then does `investmentToken.safeTransferFrom(investor, treasuryVault, amount)`, issues one INVESTMENT SBT whose **weight equals the amount invested** (raw units of the investment token), records the investment in the registry, and emits `InvestorEntered(investor, cohortId, tokenId, treasury, amount)` and `InvestmentIssued`. The previous admin-only `issueInvestment` (a mint with no capital behind it) no longer exists: nobody can obtain weight without moving capital.

### Staged release of invested capital (SHI-293)

An optional cohort feature that protects investors **without guaranteeing returns**: capital is released to the treasury only as milestones are validated. It replaces the old, unimplemented "1 spend per week / 10%" treasury claim.

**Plan** (`createPlan(PlanTerms)`, restricted): 2 to 8 tranches, each tied to a pre-created, inactive, empty cohort. `trancheBps` must sum to 10000; tranche 0 is released when commitments close; tranches 1..n-1 each have an acceptance-criteria hash (`milestoneHashes`). Terms: validation `mode` (`INVESTORS`, `ATTESTOR` or `BOTH`), `thresholdBps` above 50%, `voteWindow`, `deadline`, `maxInvestors` (at most `MAX_PLAN_INVESTORS = 20`), optional `attestor`, `minCommit` (required) and optional `maxTotalCommit`. `termsHash = keccak256(abi.encode(terms))`.

Lifecycle:

1. `commit(planId, amount, acceptedTermsHash)`: any investor deposits into escrow in this contract. Nothing is minted yet; `minCommit`, `maxInvestors` and `maxTotalCommit` apply.
2. `closeCommitments(planId)` (restricted): ends the window and releases tranche 0 to the Safe.
3. `submitMilestone(planId, k, evidenceHash)` (restricted) opens a vote window for the next unreleased tranche.
4. Validation: committed investors `voteMilestone` (weight = their commitment) and/or the configured attestor calls `attest`. A milestone passes when the mode's condition is met and fails when it can no longer pass; after the window anyone can `finalizeMilestone` a milestone that did not pass.
5. `releaseTranche(planId, k)` (anyone, once approved, in order) moves that tranche to the Safe, activates the tranche cohort and issues each investor an SBT for their share of the tranche. The last tranche releases each investor's exact remaining residue.
6. Refund: `enableRefund(planId)` (restricted) is allowed only after a failed milestone or after the plan `deadline`; then each investor can `claimRefund` the part of their commitment that was **never released**. Released capital is never refundable.

Views: `getPlan`, `getPlanTerms`, `getPlanInvestors`, `getMilestone`, `escrowBalanceOf(planId)`, `cohortPlan(cohortId)`, `committed`, `releasedOf`.

Events: `PlanCreated`, `Committed`, `CommitmentsClosed`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneVoted`, `MilestoneAttested`, `MilestoneValidated`, `MilestoneFailed`, `RefundEnabled`, `RefundClaimed`.

## Pause (SHI-284)

`pause()`/`unpause()` (restricted, ADMIN by default) stop `createCohort`, `invest`, `commit`, `closeCommitments`, `releaseTranche` and `claimRefund`. Cohort deactivation (`setCohortActive`), milestone submission, voting, attestation and `finalizeMilestone` stay available. The escrow is a fund-handling module and is paused by the same rule as the others. Pausing moves no funds and extends no deadline.

## Integration Points

- **CohortRegistry:** cohort storage, investment records, recovery tracking.
- **ValuableActionRegistry / ValuableActionSBT:** issue the INVESTMENT SBT (`weight` = invested amount). The SBT is the claim ticket for `RevenueRouter.claimInvestment`; it carries revenue weight, not governance weight.
- **CommunityRegistry:** `treasuryVault` is the destination of invested capital and of released tranches; the deploy flow checks that it matches the community token treasury.
- **RevenueRouter:** pays active cohorts and calls `markRecovered`; see [RevenueRouter](RevenueRouter.md).
- **Revenue direction:** an offer's `cohortTag` makes the router pay the tagged cohort first (for example the cohort that financed a hen house).

## Cohort Terms

Terms are documented off-chain and hashed into `termsHash`: recovery target, risk disclosures, distribution rules, early termination. The statement must say plainly that there is no guaranteed return and that capital cannot be withdrawn. Cohorts also expose a `startAt`/`endAt` schedule; `endAt` is enforced on entry.

> **Planned ([SHI-289](https://linear.app/phantom-cortex/issue/SHI-289)):** per-cohort investor caps (`maxInvestors`, minimum investment, total raise) for ordinary cohorts; staged-release plans already have `maxInvestors`, `minCommit` and `maxTotalCommit`.

## Investment Flow

```
1. Create cohort            createCohort -> CohortRegistry
2a. Direct entry            invest -> USDC straight to the Safe -> SBT (weight = amount) -> registry record
2b. Staged entry            createPlan -> commit (escrow) -> closeCommitments (tranche 0 to the Safe)
                            -> submitMilestone -> vote/attest -> releaseTranche (next tranche + SBTs)
3. Revenue                  Marketplace sale -> RevenueRouter.routeRevenue(token, amount, cohortTag)
                            -> cohort index -> investor calls claimInvestment
4. Completion               recoveredTotal reaches the target -> cohort deactivates
```
