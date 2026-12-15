# ValuableActionSBT Contract

## 🎯 Purpose & Role

The **ValuableActionSBT** is the community's single typed, soulbound ERC-721 record of contributions. One instance serves one community (`communityId` is an immutable set at deployment). It stores five kinds of tokens in one contract: `WORK`, `ROLE`, `CREDENTIAL`, `POSITION` and `INVESTMENT`. It is a record, not a points ledger: there is no WorkerPoints balance, no time-based decay and no achievement system in this contract.

Tokens are never minted directly by users. ValuableActionRegistry is the issuing gateway: Engagements, CredentialManager, PositionManager and the investment modules call the registry, and the registry calls the SBT.

## 🏗️ Core Architecture

### Token Data

```solidity
enum TokenKind { WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT }

struct TokenData {
    TokenKind kind;
    uint256 communityId;
    bytes32 actionTypeId;   // WORK/CREDENTIAL: the action or credential type; ROLE: 0
    bytes32 roleTypeId;     // ROLE/POSITION: the role or position type
    uint256 cohortId;       // INVESTMENT: the cohort
    uint32 points;          // POSITION/ROLE: points used for revenue routing and history
    uint128 weight;         // INVESTMENT: weight used for the cohort revenue share
    uint64 issuedAt;
    uint64 endedAt;         // 0 while active; set on close/revocation
    uint64 expiry;          // reserved, always 0 today
    uint8 closeOutcome;     // positions/roles: 0 success, 1 neutral, 2 negative
    address verifier;       // set only on ROLE tokens minted from a closed position (the minting caller)
}
```

`getTokenData(tokenId)` returns the struct; the raw metadata bytes passed at mint time are stored separately, and `tokenURI` can be updated with `updateTokenURI`.

> **Planned ([SHI-307](https://linear.app/phantom-cortex/issue/SHI-307)):** `expiry` is a reserved field that is always 0. Credential validity windows and expiry are not implemented.

### Soulbound Enforcement

```solidity
function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
    address from = _ownerOf(tokenId);
    if (from != address(0) && to != address(0)) revert Soulbound(); // only mint and burn paths are allowed
    return super._update(to, tokenId, auth);
}
// approve() and setApprovalForAll() always revert with Soulbound()
```

## ⚙️ Key Functions & Logic

All state-changing functions are `restricted` through the community AccessManager. The role `VALUABLE_ACTION_SBT_MANAGER_ROLE` (see `apps/web/lib/deploy/access-matrix.json`) is granted to ValuableActionRegistry (minting and position closing), Engagements and CredentialManager (`setEndedAt` on revocation), PositionManager and InvestmentCohortManager.

| Function | Purpose |
|----------|---------|
| `mintEngagement(to, subtype, actionTypeId, metadata)` | Mint a WORK, ROLE or CREDENTIAL token (kind mapped from the engagement subtype) |
| `mintPosition(to, positionTypeId, points, metadata)` | Mint a POSITION token |
| `mintRoleFromPosition(to, roleTypeId, points, issuedAt, endedAt, closeOutcome, metadata)` | Mint the ROLE record derived from a closed position |
| `mintInvestment(to, cohortId, weight, metadata)` | Mint an INVESTMENT token (uses a plain mint so a reverting contract investor cannot block a staged-release tranche) |
| `setEndedAt(tokenId, endedAt)` | Stamp the end time (revocation of credentials and engagements) |
| `closePositionToken(tokenId, outcome)` | Close a POSITION token with an outcome |
| `updateTokenURI(tokenId, newURI)` | Update the metadata URI |

Every mint emits `TokenIssued(tokenId, kind, communityId, subject)`. Zero address recipients and empty type ids revert.

## 🛡️ Security Features

- **Soulbound**: no transfers or approvals, ever.
- **Single issuance gateway**: only the registry (through the AccessManager role) can mint tokens, and the registry's `issuancePaused` switch stops registry-gated issuance, including verified engagements.
- **Revocation is closure**: revoking a credential or engagement sets `endedAt`; the token is kept as history and consumers read `endedAt` to know it no longer counts. Governance does not delete tokens.
- **No power in the SBT**: membership of the community is the Community Member credential (CredentialManager), which carries no voting power by itself. Governance weight comes from MembershipToken, not from SBTs. An INVESTMENT SBT does not mint membership tokens by default.

## 🔗 Integration Points

- **ValuableActionRegistry**: sole issuer; see its doc for the issue functions.
- **Engagements**: approved engagements and verification credits become WORK tokens (CREDENTIAL for a CREDENTIAL-category action) via the registry.
- **CredentialManager**: CREDENTIAL tokens; revocation calls `setEndedAt`.
- **PositionManager**: POSITION tokens and the ROLE record on successful closure.
- **RevenueRouter**: reads POSITION token points and the community of the token for revenue accounting.
- **Investment cohorts**: INVESTMENT tokens carry `cohortId` and `weight`.

## 📈 Reputation Reading

Cross-community reputation is readable today because every community's SBT is public on-chain: a wallet's tokens in each community can be read from the events and `getTokenData`.

> **Cross-community profile:** the indexer and the Manager aggregate a wallet's SBT, WORK and verifier reputation across communities (`GET /wallets/:address/reputation`, `/profile/[address]`). It is a read model, not a protocol change.

> **Planned ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279)):** cumulative engagement-worker reputation per community (WORK points) is specified but not implemented; today WORK tokens carry `points = 0`.

---

ValuableActionSBT is a minimal, auditable ledger: typed, soulbound, closable and issued only through the registry.
