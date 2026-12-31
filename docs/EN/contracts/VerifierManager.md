# VerifierManager Contract

## 🎯 Purpose & Role

The VerifierManager contract performs **M-of-N juror selection and fraud reporting** for one community. It reads the eligible verifier roster from VerifierElection, applies the community's weighting preference, fixes the candidates of each jury before its random number is requested, and stores each draw so later reports can be checked against who was actually selected. Its caller is the Engagements module (engagement juries and appeal panels). It does not stake, slash or ban anyone: reports are events for governance, and bans are executed in VerifierElection.

The verifiers it draws are **engagement verifiers**. They are not used for credential or position approvals, and commerce disputes between a buyer and the community are not judged by community jurors.

One instance serves one community: `communityId` is an immutable set at deployment.

## 🏗️ Core Architecture

### Juror Selection Storage

```solidity
struct JurorSelection {
    address[] selectedJurors;      // selected verifiers
    uint256[] selectedPowers;      // their power when the jury was requested
    uint256 seed;                  // domain-separated entropy used
    uint64 selectedAt;             // selection timestamp
    bool completed;                // selection completion status
}

struct FrozenJury {
    address list;                  // contract whose code holds the eligible verifiers
    uint32 panelSize;
    bool weighted;
    uint256 maxWeight;             // cap of a single weight (0 = no cap)
    uint256[3] excluded;           // one bit per position of the list
}

uint256 public constant MAX_CANDIDATES = 767;         // longest list of eligible verifiers

mapping(uint256 => FrozenJury) public frozenJuries;   // selectionId => candidates, fixed when requesting
mapping(uint256 => JurorSelection) public selections; // selectionId => details of the draw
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

A jury takes two calls from Engagements. [JuryRandomness](JuryRandomness.md) gets the random number between them.

```solidity
function freezeJury(uint256 selectionId, uint256 panelSize, address[] calldata excluded)
    external restricted returns (uint256 candidates)

function drawJury(uint256 selectionId, uint256 seed)
    external restricted returns (address[] memory selectedJurors)
```

**`freezeJury`**, when the work or the appeal is submitted:

1. Reverts if `panelSize` is zero or the selection id was already used.
2. Reads `getEligibleVerifiers()` from VerifierElection (power above zero and not banned). More than `MAX_CANDIDATES` reverts with `TooManyCandidates(candidates, max)`.
3. Marks the excluded addresses: the participant, plus every original juror for an appeal. If the rest is smaller than the panel it reverts with `InsufficientVerifiers(available, requested)`.
4. Stores the list. Each distinct list is stored once and shared, so only the first request after a change in the verifiers pays for it.
5. Reads `USE_VPT_WEIGHTING` and `MAX_WEIGHT_PER_VERIFIER` from ParamController and keeps them for this jury.

**`drawJury`**, when the random number arrives:

1. Reverts if the selection id was already drawn or was never fixed.
2. Derives entropy as `keccak256(seed, selectionId, communityId, address(this))`. `seed` is the random number.
3. Draws without replacement. A weighted draw is proportional to power, with the cap that was kept. A uniform draw gives every verifier the same probability.
4. Stores the selection and emits `JurorsSelected(selectionId, communityId, jurors, powers, seed, weighted)`.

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
| AccessManager role `VERIFIER_MANAGER_CALLER_ROLE` | `freezeJury`, `drawJury`, `reportFraud` | Held by the Engagements contract |
| Public | Views | Transparency and analytics |

### Selection Integrity

- A selection id can be fixed once and drawn once (`Jury already frozen`, `Jurors already selected for engagement`).
- A change in the verifiers, a ban or a parameter after the request does not change that jury.
- An empty or too-small eligible pool reverts with `InsufficientVerifiers(available, requested)`.
- Reports can only name addresses that were actually selected for that selection id.
- The participant can never sit on their own panel, and appeal panels exclude the original jury.

## 🔗 Integration Points

- **VerifierElection**: `getEligibleVerifiers()` and `getVerifierStatus()`.
- **ParamController**: `USE_VPT_WEIGHTING` and `MAX_WEIGHT_PER_VERIFIER` (both read when the jury is requested, so changes apply to later requests).
- **Engagements**: sole caller. It calls `freezeJury` when work or an appeal is submitted and `drawJury` when the random number arrives.
- **[JuryRandomness](JuryRandomness.md)**: source of the random number. Its page has the largest list of verifiers for each panel size.

## 📊 Economics

Selection weighting is a governance choice: uniform selection avoids concentration, weighted selection reflects granted power. Neither pays anything. Verification credit and pay are separate (see Engagements: verification credits, and POSITION assignment through PositionManager).

> **Verifier accuracy reputation:** computed by the indexer against the final outcome and shown in the Manager; it is not stored on-chain.

---

The VerifierManager provides configurable, auditable juror selection and a neutral reporting channel to governance for incorrect verification.
