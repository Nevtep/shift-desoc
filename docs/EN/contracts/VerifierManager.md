# VerifierManager Contract

## 🎯 Purpose & Role

The VerifierManager contract performs **M-of-N juror selection and fraud reporting** for one community. It reads the eligible verifier roster from VerifierElection, applies the community's weighting preference, and stores each draw so later reports can be checked against who was actually selected. Its caller is the Engagements module (engagement juries and appeal panels). It does not stake, slash or ban anyone: reports are events for governance, and bans are executed in VerifierElection.

The verifiers it draws are **engagement verifiers**. They are not used for credential or position approvals, and commerce disputes between a buyer and the community are not judged by community jurors.

One instance serves one community: `communityId` is an immutable set at deployment.

## 🏗️ Core Architecture

### Juror Selection Storage

```solidity
struct JurorSelection {
    address[] selectedJurors;      // selected verifiers
    uint256[] selectedPowers;      // their power at draw time
    uint256 seed;                  // domain-separated entropy used
    uint64 selectedAt;             // selection timestamp
    bool completed;                // selection completion status
}

mapping(uint256 => JurorSelection) public selections; // selectionId => details
```

`selectionId` is the engagement id for an engagement jury, and `2^128 + appealId` for an appeal panel, so the two never collide.

### Integration Framework

```solidity
IVerifierElection public immutable verifierElection;  // eligible roster and bans
IParamController public immutable paramController;    // community configuration
uint256 public immutable communityId;
```

## ⚙️ Key Functions & Logic

### Juror Selection

```solidity
function selectJurors(
    uint256 engagementId,
    uint256 panelSize,
    uint256 seed,
    bool useWeighting,
    address excluded
) external restricted returns (address[] memory selectedJurors)

function selectJurorsExcluding(
    uint256 selectionId,
    uint256 panelSize,
    uint256 seed,
    bool useWeighting,
    address[] calldata excluded
) external restricted returns (address[] memory selectedJurors)
```

**Algorithm**:

1. Reverts if `panelSize` is zero or the selection id was already used.
2. Reads `getEligibleVerifiers()` from VerifierElection (power above zero and not banned).
3. Removes the excluded addresses (the participant, plus every original juror for an appeal) **before** the size checks, so `InsufficientVerifiers` reflects the real pool.
4. Reads `USE_VPT_WEIGHTING` from ParamController; when readable it overrides the `useWeighting` argument. Weighted selection draws proportionally to power, capped per verifier by `MAX_WEIGHT_PER_VERIFIER` (when set); uniform selection gives every verifier equal probability. Both draw without replacement.
5. Derives entropy as `keccak256(seed, selectionId, communityId, address(this))`. The seed itself comes from Engagements as the hash of a future block committed at submission, so neither the participant nor the caller of the draw can steer it.
6. Stores the selection and emits `JurorsSelected(selectionId, communityId, jurors, powers, seed, weighted)`.

**Panel size and quorum come from the ValuableAction** (`panelSize` and `jurorsMin`), passed in by Engagements. The ParamController keys `VERIFIER_PANEL_SIZE` and `VERIFIER_MIN` exist but no contract consumes them; they are dead knobs and should not be edited expecting an effect.

### Fraud Reporting

```solidity
function reportFraud(
    uint256 engagementId,   // selectionId
    address[] calldata offenders,
    string calldata evidenceCID
) external restricted
```

Validates that a selection exists and that every offender was in it, then emits `FraudReported(selectionId, communityId, offenders, evidenceCID)`. It changes no balances. Governance reviews the report and, if it decides to sanction, acts through VerifierElection (`removeVerifier` or `banVerifiers`); there is no staking or automatic slashing. Engagements calls it from `finalizeVerification`, only after the engagement outcome is final.

### Views

- `hasVerifierPower(address)`: has power and is not banned
- `getVerifierPower(address)`, `getEligibleVerifierCount()`
- `getJurorSelection(id)` and `getSelectedJurors(id)` (jurors and powers)

Selection statistics (totals, unique verifiers selected, fraud report counts, per-verifier history, cross-community activity) are **not** on-chain views: the indexer derives them from `JurorsSelected` and `FraudReported` events and the Manager displays them.

## 🛡️ Security Features

### Access Control

| Role | Functions | Purpose |
|------|-----------|---------|
| AccessManager role `VERIFIER_MANAGER_CALLER_ROLE` | `selectJurors`, `selectJurorsExcluding`, `reportFraud` | Held by the Engagements contract |
| Public | Views | Transparency and analytics |

### Selection Integrity

- A selection id can be drawn once (`Jurors already selected for engagement`).
- An empty or too-small eligible pool reverts with `InsufficientVerifiers(available, requested)`.
- Reports can only name addresses that were actually selected for that selection id.
- The participant can never sit on their own panel, and appeal panels exclude the original jury.

## 🔗 Integration Points

- **VerifierElection**: `getEligibleVerifiers()` and `getVerifierStatus()`.
- **ParamController**: `USE_VPT_WEIGHTING` and `MAX_WEIGHT_PER_VERIFIER` (both read at draw time, so changes apply to subsequent draws).
- **Engagements**: sole caller. Jury draws are permissionless on the Engagements side (`selectJurors(engagementId)`), then Engagements calls VerifierManager with the committed-block seed.

## 📊 Economics

Selection weighting is a governance choice: uniform selection avoids concentration, weighted selection reflects granted power. Neither pays anything. Verification credit and pay are separate (see Engagements: verification credits, and POSITION assignment through PositionManager).

> **Verifier accuracy reputation:** computed by the indexer against the final outcome and shown in the Manager; it is not stored on-chain.

---

The VerifierManager provides configurable, auditable juror selection and a neutral reporting channel to governance for incorrect verification.
