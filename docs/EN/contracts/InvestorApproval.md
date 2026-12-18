# InvestorApproval Contract

## Purpose & Role

InvestorApproval **counts investor votes per cohort and executes nothing**. It gives investors who are still owed money two protections over the contracts and the currencies that pay them:

1. **Approval to replace a contract that pays investors** (the RevenueRouter, or the InvestmentCohortManager). Every cohort that is still owed must approve one exact address by a majority of its own weight. **Silence does not pass.**
2. **Objection to a new Marketplace currency.** A new currency is blocked when a majority of any one owed cohort objects within the window. **Silence passes.**

One contract per community, deployed by the EconomicLayerFactory with the [CohortRegistry](CohortRegistry.md) it reads.

## Weight and counting

- A cohort is **owed** while `CohortRegistry.owedTotal(cohortId) > 0`: what is still owed at its return target, counting money not yet released. Open rounds count too, without waiting for them to close.
- Inside a cohort, what each investor is owed is proportional to what they invested, so a majority of the money invested is a majority of the weight. The contract compares `investedBy` against the cohort's `raised`.
- **Counting is per cohort, never pooled.** A cohort the community funds itself can never outvote the others.
- Calling again after investing more adds only the difference.

## Key Functions & Logic

| Function | Who | Purpose |
| --- | --- | --- |
| `approve(cohortId, kind, target)` | Any investor of the cohort | Approves replacing the contract of `kind` (`1` router, `2` cohort manager) with exactly `target`. Investors cannot propose; they approve one exact address. |
| `isApproved(kind, target)` | View | True when every owed cohort approved `target` by a majority, or when nobody is owed. |
| `hasOwedCohort()` | View | True while some cohort is still owed. |
| `openObjection(key, duration)` | `INVESTOR_APPROVAL_OBJECTION_ROLE` (22), held by the Marketplace | Opens an objection window for a proposed currency. |
| `object(cohortId, key)` | Any investor of an owed cohort, within the window | Adds the investor's weight to the objection. |
| `blocked(key)` | View | True when a majority of any one owed cohort objected. |
| `approvalKey(kind, target)` | Pure | Key of an approval. |

Events: `Approved`, `ObjectionOpened`, `Objected`.

## How replacement works

- `CohortRegistry.setRevenueRouter`, `CohortRegistry.setCohortManager` and `Marketplace.setRevenueRouter` ask `isApproved` before changing the address. The first setting at deploy is free; after that, the check applies in **both** the admin phase and governance mode.
- The change is a normal governance proposal. Approval can arrive at any time before execution. Without it, execution fails, the operation stays in the timelock and can be executed later without a new vote. If the community changes its mind, governance cancels it.
- With no investors owed, `isApproved` is true and governance decides alone.
- Each cohort finishes with the cohort manager that created it, so a new manager only affects new rounds.

## How the currency objection works

When the community proposes a currency on the Marketplace while some cohort is owed, the Marketplace opens a window of `CURRENCY_OBJECTION_WINDOW` (default 7 days, 1 to 30 days, ParamController). After the window anyone calls `Marketplace.acceptCurrency`: it is accepted unless `blocked`, in which case it is closed as rejected. With nobody owed, the currency is accepted at once.

## Integration Points

- **CohortRegistry:** `getActiveCohorts`, `owedTotal`, `investedBy`, `getCohort().raised`; stores this contract's address (set once).
- **Marketplace:** stores this contract's address (set once), asks it before changing its router, opens the currency objection window.
- **Governance:** the proposals whose execution depends on `isApproved`.
