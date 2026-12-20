# InvestmentCohortManager Contract

The InvestmentCohortManager runs a community's **raise rounds**: open, invest, close, refund, milestones and tranche release. One round is one cohort, however many milestones it has. Cohort data lives in [CohortRegistry](CohortRegistry.md); SBT minting goes through ValuableActionRegistry. The manager does not split sales: the [RevenueRouter](RevenueRouter.md) does.

## Purpose & Role

- Governance (or the admin in Admin-managed mode) opens a round with its terms.
- Investors put money into the round's **escrow** in this contract. No money reaches the community before the round closes.
- The round closes when its target is reached or its deadline passes, whichever comes first. Anyone can close it.
- With one tranche (a direct investment) everything is released at close. With several tranches, tranche 0 is released at close and each met milestone releases the next one.
- Milestones are judged by an ERC-792 jury when a majority of the cohort objects.

Investors fund the community and recover a fixed share of future sales until a **return target** is reached, never a guarantee. Money released to the community cannot be taken back; investors withdraw only money still in escrow (a failed round, a milestone ruled for the investors, or a milestone not submitted by its due date). The whole amount can be lost.

## Core Architecture

```solidity
CohortRegistry          public immutable cohortRegistry;
ValuableActionRegistry  public immutable valuableActionRegistry;
ValuableActionSBT       public immutable sbt;
uint256                 public immutable communityId;
ICommunityRegistry      public immutable communityRegistry;   // source of the treasury (treasuryVault)
IERC20                  public immutable investmentToken;     // the investment currency

uint256 public constant MAX_TRANCHES = 8;
uint64  public constant ARBITRATION_REQUEST_PERIOD = 30 days; // to request the jury, from the objection
uint64  public constant ARBITRATION_TIMEOUT = 90 days;        // for the jury to rule, from the request
uint256 public constant RULING_FOR_INVESTORS = 2;

address public arbitrator;        // jury for rounds created from now on
bytes   public arbitratorExtraData;
```

### Round terms

```solidity
struct RoundTerms {
    uint256 projectId;        // ProjectFactory project, 0 = the whole venture
    uint16  shareBps;         // share of sales for a fully raised target
    uint16  targetRoiBps;     // return target (>= 10000)
    uint256 targetAmount;
    uint256 minAmount;
    uint64  deadline;         // target reached or deadline passed: anyone closes the round
    uint64  objectionWindow;  // per milestone
    bytes32 documentHash;     // plain-language investment terms
    uint16[] trancheBps;      // sums to 10000; tranche 0 is released at close
    uint64[] dueDates;        // one per milestone, increasing, after the deadline
    bytes32[] milestoneHashes;
}
```

The cohort's `termsHash` is `keccak256(abi.encode(terms, arbitrator, arbitratorExtraData))`: investors accept the exact terms and the exact jury.

## Key Functions & Logic

| Function | Who | Purpose |
| --- | --- | --- |
| `setArbitrator(arbitrator, extraData)` | ADMIN (Timelock in governance mode) | Jury for rounds created from now on. Open rounds keep the jury they were created with. |
| `createRound(terms)` | ADMIN; `whenNotPaused` | Validates the terms (1 to 8 tranches, sum 10000, increasing due dates, non-empty milestones, and a minimum large enough that every tranche but the last releases more than zero, or `Minimum too small for tranches`) and creates the cohort, which reserves its whole share against the community cap. **A round with milestones reverts `NoArbitrator` while no arbitrator is configured.** |
| `invest(cohortId, amount, acceptedTermsHash, metadata)` | Anyone; `whenNotPaused` | Moves `amount` into escrow, mints the INVESTMENT SBT now, records the investment. Reverts after the deadline, above the target, or on `Terms mismatch`. |
| `closeRound(cohortId)` | Anyone, once the target is reached or the deadline passed | Below the minimum the round **fails**; otherwise it closes and releases tranche 0 to the treasury. |
| `withdraw(cohortId)` | Each investor, once | Failed round: the whole investment, and the investment SBT is marked ended. Refund open: the investor's part of what was not released; a partial refund keeps the SBT collecting on the released part. |
| `submitMilestone(cohortId, evidenceHash)` | ADMIN | The community submits the next milestone before its due date and opens the objection window. |
| `objectMilestone(cohortId)` | Investors of the cohort, within the window | Weight = what the investor put in. A majority of what the round raised moves the milestone to OBJECTED. |
| `requestArbitration(cohortId)` | Anyone, payable, within `ARBITRATION_REQUEST_PERIOD` of the objection | Opens an ERC-792 dispute with two choices. The caller pays `arbitrationCost`; any excess is returned. |
| `rule(disputeId, ruling)` | The round's arbitrator | Ruling `2` rules for the investors; any other ruling counts for the community. |
| `finalizeMilestone(cohortId)` | Anyone | Settles a milestone whose time ran out (below). |
| `pause()` / `unpause()` | ADMIN | Circuit breaker. |

Views: `getRound`, `getMilestone(cohortId, k)`, `tokensOf(cohortId, investor)`, `escrowOf(cohortId)`, `arbitrationCost(cohortId)`.

Events: `ArbitratorUpdated`, `RoundCreated`, `Invested`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneObjected`, `MilestoneDisputed`, `MilestoneResolved`, `RefundOpened`, `Withdrawn`, plus the ERC-792 `DisputeRequest` and `Ruling`.

### Milestone outcomes

| Situation | Outcome |
| --- | --- |
| Submitted, no majority objection when the window ends | **Met**: the next tranche is released. |
| Objected, nobody requests the jury within 30 days of the objection (`ARBITRATION_REQUEST_PERIOD`) | **Met**: the burden of proof is on the objectors. |
| At the jury, ruling 1 or any ruling other than 2 | **Met**. |
| At the jury, no ruling within 90 days of the request (`ARBITRATION_TIMEOUT`) | **Met**. A ruling that arrives later cannot change it, even if nobody called `finalizeMilestone` yet. |
| At the jury, ruling 2 | **Not met**: refunds open; every investor withdraws their part of what was not released. |
| Not submitted by its due date | **Late**: refunds open, with no one's permission. |

A milestone submitted on time follows the normal path even if its due date passes while it is under objection or at the jury. The next milestone cannot be submitted while one is in review, so when a milestone is met, every later due date moves out by the time it spent in review, from submission to resolution (`dueDateShift`, `dueDate(cohortId, k)`, event `DueDatesShifted`). Investors cannot leave by objecting alone, and the community cannot keep money for a milestone ruled not met. When refunds open, the cohort stops counting what was not released: its reserved share, its return target and what it collects are based on what was released.

### The jury

Investment disputes use the same ERC-792 interface (`IArbitratorV2`) and the same kind of configurable arbitrator address as CommerceDisputes. The jury is asked one question with two answers: release the funds to the community (1) or rule for the investors (2). Arbitration fees and appeals are paid by whoever requests them.

`setArbitrator(arbitrator, extraData)` chooses the jury. The limit to rule is a safety net for an arbitrator that never answers; the normal duration depends on the court chosen in `extraData`, so choose one with short periods. With Kleros, some courts resolve in about a week, and the general one can take several weeks with appeals.

> **Arbitrator status:** Kleros Court V2 is the target jury, but it has no published gateway on Base or Base Sepolia yet. Until it is live, the arbitrator address holds whatever contract the community configures (`INVESTMENT_ARBITRATOR` at deploy, `setArbitrator` later), and that contract must be described to investors as **not being an external jury**.

## Pause (SHI-284)

`pause()`/`unpause()` (restricted, ADMIN by default) stop `createRound`, `invest`, `closeRound`, `withdraw`, `submitMilestone` and `finalizeMilestone`. Objections, jury requests and rulings stay available. Pausing moves no funds and extends no deadline or window.

## Integration Points

- **CohortRegistry:** creates, closes, fails, releases and stops the cohort; this manager is the only address the registry accepts for these writes, and each cohort finishes with the manager that created it.
- **ValuableActionRegistry / ValuableActionSBT:** issue the INVESTMENT SBT at investment (`weight` = invested amount). The SBT is the claim ticket for `RevenueRouter.claimInvestment`; it carries revenue weight, not governance weight.
- **CommunityRegistry:** `treasuryVault` receives released tranches.
- **Arbitrator (ERC-792):** judges objected milestones.
- **RevenueRouter:** pays collecting cohorts in the investment currency; see [RevenueRouter](RevenueRouter.md).
- **InvestorApproval:** replacing this manager while investors are owed needs their approval; see [InvestorApproval](InvestorApproval.md).

## Investment Flow

```
1. Open round          createRound(terms) -> CohortRegistry.createCohort (share reserved against the cap)
2. Invest              invest -> escrow -> INVESTMENT SBT minted -> registry record
3. Close               closeRound (anyone, at target or deadline)
                       below minimum: round fails -> withdraw everything (SBT ended)
                       otherwise: tranche 0 to the treasury -> cohort collects on it
4. Milestones          submitMilestone -> objection window -> met (next tranche released, share collected rises)
                       or majority objection -> requestArbitration -> rule
                       or not met / late -> refund open -> withdraw what was not released
5. Revenue             Marketplace sale in the investment currency -> RevenueRouter.routeRevenue(token, amount, projectId)
                       -> cohort index -> investor calls claimInvestment
6. Completion          the cohort recovers its target on everything released -> ENDED
```
