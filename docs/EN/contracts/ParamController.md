# ParamController Contract

## 🎯 Purpose & Role

`ParamController` is the **per-community parameter store** shared by every Shift community. It keeps typed parameters keyed by `communityId` (plus a fee schedule) so other modules can read policy values without redeploying. It is shared multi-community policy infrastructure: modules must read their policy from here rather than keeping shadow configuration of their own.

It does **not** run governance. It has no propose/execute flow, no pending-update queue and no emergency reset: write access is the community timelock (or, only during bootstrap, the deployment authority) and nothing else.

## 🏗️ Core Architecture

### Storage

```solidity
mapping(uint256 => mapping(bytes32 => uint256)) public uintParams;           // communityId => key => value
mapping(uint256 => mapping(bytes32 => bool))    public boolParams;
mapping(uint256 => mapping(bytes32 => address[])) public addressArrayParams;
mapping(uint256 => FeePeriod[]) internal _periods;                           // scheduled fee periods

struct FeePeriod { uint64 start; uint64 end; uint32 bps; }

ICommunityRegistry public communityRegistry;   // wired once after deployment
address public immutable systemAdmin;          // bootstrap authority for this deployment unit
bool public registrySet;
```

Parameter keys are `keccak256("KEY_NAME")` constants declared on the contract. Reads return `0` / `false` / an empty array when a key is not set.

### Known keys

| Group | Keys |
| --- | --- |
| Governance windows (stored only) | `DEBATE_WINDOW`, `VOTE_WINDOW`, `EXECUTION_DELAY` |
| Holdings cap (SHI-285) | `MAX_VOTING_SHARE_BPS`, `CAP_MIN_MEMBERS` |
| Revenue policy | `INVESTOR_SHARE_CAP_BPS` (most of each sale committed to investor cohorts), `WORK_SHARE_BPS` (positions' part of what investors do not take; the treasury takes the rest), `CURRENCY_OBJECTION_WINDOW` (investor objection window for a new Marketplace currency) |
| Economic | `FEE_ON_WITHDRAW`, `BACKING_ASSETS` (address array). Both are stored, **unconsumed**: only `CommunityRegistry.getEconomicParameters` returns them |
| Cohorts | `MAX_INVESTOR_COHORTS_ACTIVE` |
| Verifiers | `VERIFIER_PANEL_SIZE` (stored, **unconsumed**: panel size comes from each action's `panelSize`), `VERIFIER_MIN` (stored, **unconsumed**: quorum comes from the action's `jurorsMin`), `MAX_PANELS_PER_EPOCH` (per-epoch credit cap, read by `Engagements`), `USE_VPT_WEIGHTING` and `MAX_WEIGHT_PER_VERIFIER` (read by `VerifierManager`), `COOLDOWN_AFTER_FRAUD` (stored, **unconsumed**) |
| Valuable actions | `VALUABLE_ACTION_PENDING_CAP`, `VALUABLE_ACTION_PENDING_EXPIRY` (0 or unset falls back to the registry defaults) |
| Work offers | `WORK_OFFER_REVIEW_PERIOD` (seconds to go to the arbitrator after the jury's final decision; 0 or unset means 7 days) |

Other modules also read their own keys through the generic `getUint256` / `getBool` getters (for example the housing cancellation window, verifier-election limits and treasury-guard settings); those keys are defined by the consuming module.

### Governance windows are not Governor settings

`DEBATE_WINDOW`, `VOTE_WINDOW` and `EXECUTION_DELAY` are stored and returned by `getGovernanceParams`, but **nothing enforces them**. `ShiftGovernor` does not read ParamController: its voting delay, voting period, proposal threshold and quorum are OpenZeppelin `GovernorSettings`/`Quorum` values changed through the Governor's own setters by a passed proposal (see [ShiftGovernor](./ShiftGovernor.md)), and the only execution delay is the community timelock's `getMinDelay()`. All three are in seconds. At deployment, `DEBATE_WINDOW` and `VOTE_WINDOW` are copied from the Governor (86400 and 432000), so the community overview shows the real values; a later change in the Governor does not update them.

### Removed fields

The former `minSeniority` and `minSBTs` eligibility parameters were stored and never enforced by any module; the removal is tracked as SHI-283 (Params truthfulness). The contract does not declare an eligibility struct or `checkEligibility`, and ParamController does not hold a proposal threshold or a quorum.

## ⚙️ Key Functions & Logic

### Write access

```solidity
modifier onlyAuthorized(uint256 communityId) {
    // registry must be wired
    // timelock set  -> msg.sender must be the community timelock
    // timelock unset (bootstrap) -> msg.sender must be systemAdmin AND a community admin
}
```

- Once `CommunityRegistry` has a timelock for the community, only that timelock can write. A change therefore needs a passed governance proposal executed through the timelock: there is no second propose/execute layer inside ParamController.
- Before the timelock exists, only `systemAdmin` (the bootstrap authority), and only while it is also a community admin, can write. This is the Admin-managed phase of the staged authority lifecycle.
- `setCommunityRegistry` can be called once, by `systemAdmin`.

### Generic setters and getters

```solidity
function setUint256(uint256 communityId, bytes32 key, uint256 value) external onlyAuthorized(communityId)
function setBool(uint256 communityId, bytes32 key, bool value) external onlyAuthorized(communityId)
function setAddressArray(uint256 communityId, bytes32 key, address[] calldata value) external onlyAuthorized(communityId)

function getUint256(uint256 communityId, bytes32 key) external view returns (uint256)
function getBool(uint256 communityId, bytes32 key) external view returns (bool)
function getAddressArray(uint256 communityId, bytes32 key) external view returns (address[] memory)
```

Events: `UintParamSet`, `BoolParamSet`, `AddressArrayParamSet`, `FeeScheduled`, `CommunityRegistrySet`.

### Typed setters and getters

| Setter | Getter | Validation |
| --- | --- | --- |
| `setVerifierParams(communityId, panelSize, min, maxPanelsPerEpoch, useVPTWeighting, maxWeightPerVerifier, cooldownAfterFraud)` | `getVerifierParams` | panel size non-zero; `min <= panelSize` |
| `setGovernanceParams(communityId, debateWindow, voteWindow, executionDelay)` | `getGovernanceParams` | none (stored only, see above) |
| `setHoldingCapParams(communityId, maxShareBps, minMembers)` | `getHoldingCapParams` | share in 2500..4999 bps; `minMembers >= 1`; `minMembers * maxShareBps >= 10000` (a cap that no holder distribution could satisfy is rejected) |
| `setRevenuePolicy(communityId, investorShareCapBps, workShareBps)` | `getRevenuePolicy` | each <= 10000. Lowering the cap never touches cohorts that already exist |
| `setCurrencyObjectionWindow(communityId, window)` | `getUint256(CURRENCY_OBJECTION_WINDOW)` | 1 to 30 days |
| `setCohortParams(communityId, maxActiveCohorts)` | `getCohortParams` | max cohorts > 0 |
| `scheduleFeeChange(communityId, FeePeriod)` | `currentFeeBps(communityId)` | `start < end`; `bps <= 10000`; the schedule is stored only: no contract reads `currentFeeBps` (withdraw fees use `FEE_ON_WITHDRAW`) |

`setUint256` applies the same holdings-cap bounds to `MAX_VOTING_SHARE_BPS` and `CAP_MIN_MEMBERS` (value `0` resets to the token's fail-safe default). It also keeps `WORK_OFFER_REVIEW_PERIOD` between 1 and 30 days (value `0` resets to the WorkOffers default). Only parameters that a module actually consumes are range-validated; the governance windows are not.

### Holdings cap policy (SHI-285)

`MembershipTokenERC20Votes` reads `MAX_VOTING_SHARE_BPS` and `CAP_MIN_MEMBERS` on every mint and transfer. Defaults written at bootstrap and used as fail-safe values when a key is unset: **3333 bps (33.33%)** once at least **4** members hold tokens. The cap limits holdings only; delegated votes are not capped. See [MembershipTokenERC20Votes](./MembershipTokenERC20Votes.md).

### Bootstrap helpers (registry-only)

```solidity
function initializeDefaultParameters(uint256 communityId, address deployerAdmin) external onlyCommunityRegistry
function bootstrapConfigureFromRegistry(uint256 communityId, address deployerAdmin, BootstrapConfig calldata config) external onlyCommunityRegistry
```

Both require the community timelock to be unset and `deployerAdmin` to be a community admin.

- `initializeDefaultParameters` writes: governance windows 7 days / 3 days / 2 days (stored only), revenue policy (investor cap 50%, work share 50%), a 7-day currency objection window, the holdings cap defaults (3333 bps, 4 members) and an empty `BACKING_ASSETS` list.
- `bootstrapConfigureFromRegistry` is the deterministic one-call path used by `CommunityRegistry.bootstrapCommunity`. It re-applies the verifier and revenue validations, writes the full bundle (verifier, governance windows, investor cap and work share from the deploy configuration), the 7-day currency objection window and the holdings cap defaults, and emits the same `UintParamSet`/`BoolParamSet` events as discrete writes.

## 🛡️ Security Features

- **No global override**: there is no emergency role and no `emergencyParameterReset`. A permanent reset authority would be a standing super-admin next to the timelock, which contradicts the staged authority lifecycle.
- **Timelock-gated writes** once governance is wired; bootstrap authority is temporary and ends when the timelock is registered.
- **Scoped by community**: every value is keyed by `communityId`; one community cannot write another's parameters.
- **Validation** on the typed setters listed above, including the "unsatisfiable cap" guard that prevents bricking mints and transfers.

## 🔗 Integration Points

Consumers read through `getUint256`/`getBool` or the typed getters:

- `MembershipTokenERC20Votes`: holdings cap keys.
- `RevenueRouter`: `getRevenuePolicy` (work share).
- `CohortRegistry`: `getRevenuePolicy` (investor cap) and `getCohortParams` (active cohort limit).
- `Marketplace`: `CURRENCY_OBJECTION_WINDOW`.
- `CommunityRegistry`: pass-through `getGovernanceParameters` and `getEconomicParameters` views.
- `VerifierManager`: `USE_VPT_WEIGHTING` and `MAX_WEIGHT_PER_VERIFIER`; `Engagements`: `MAX_PANELS_PER_EPOCH`; `VerifierElection`: the `ELECTION_*` keys. `VERIFIER_PANEL_SIZE`, `VERIFIER_MIN` and `COOLDOWN_AFTER_FRAUD` are stored but no contract reads them.
- `ValuableActionRegistry`: pending cap and expiry.
- `WorkOffers`: `WORK_OFFER_REVIEW_PERIOD`, read when an offer is published. See [WorkOffers](./WorkOffers.md).
- `HousingManager`, `TreasuryPolicyGuard`, `MembershipInvites`: their module-specific keys.

## 🎛️ Configuration Examples

### Revenue policy

```solidity
// Investor cohorts may take at most 30% of a sale; the rest is split 60% positions / 40% treasury
paramController.setRevenuePolicy(communityId, 3000, 6000);
```

Investors are paid first, in the investment currency only, up to the share each cohort holds; the cap limits the total per sale (general cohorts plus that offer's project cohorts). `WORK_SHARE_BPS` splits the rest between positions and treasury, and with no active positions the work part goes to the treasury. See [RevenueRouter](./RevenueRouter.md).

### Holdings cap

```solidity
// One wallet may hold at most 30% of supply once 4+ members hold tokens
paramController.setHoldingCapParams(communityId, 3000, 4);
```

These calls are executed by the community timelock after a governance proposal (or by the bootstrap authority before the timelock exists).

## 🚀 Planned

> **Planned ([SHI-308](https://linear.app/phantom-cortex/issue/SHI-308)):** parameter templates and transitions (for example named presets a community can copy, or gradual scheduled changes of a parameter over time) and cross-community parameter comparison are not implemented. Only the fee schedule (`scheduleFeeChange`) is time-based today.

---

ParamController keeps community policy values in one place, keyed by community, and changes them only through the community timelock once governance is wired.
