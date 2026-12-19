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
| `mintInvestment(to, cohortId, weight, metadata)` | Mint an INVESTMENT token (minted when the investment is made; uses a plain mint so a reverting contract investor cannot block it). A full refund of a failed round marks it ended (`setEndedAt`) |
| `setEndedAt(tokenId, endedAt)` | Stamp the end time (credential revocation) |
| `closePositionToken(tokenId, outcome)` | Close a POSITION token with an outcome |
| `updateTokenURI(tokenId, newURI)` | Update the metadata URI |
| `addAddOn(addOn)` / `removeAddOn(addOn)` | Register or remove an add-on (governance only, see Add-ons) |

Every mint emits `TokenIssued(tokenId, kind, communityId, subject)` and then notifies the registered add-ons. Zero address recipients and empty type ids revert.

## 🔌 Add-ons

A community can register its own **add-on** contracts on its SBT. An add-on is told when an SBT is issued and when one ends; the SBT carries no product rule. The connector is written once, in the SBT, and serves every token kind (work, role, credential, position, investment).

```solidity
interface IValuableActionAddOn is IERC165 {
    function onSbtIssued(uint256 tokenId, TokenData calldata data, address subject, bytes calldata metadata) external;
    function onSbtEnded(uint256 tokenId, TokenData calldata data, address subject) external;
}
```

| Item | Behavior |
|------|----------|
| Registration | `addAddOn(address)` / `removeAddOn(address)`, governance only (`ADMIN` in the access matrix: the community timelock once governance-managed, the deployer while admin-managed). No SBT manager role can register an add-on |
| Validation | Zero address, duplicates, a non-contract or a contract that does not report `IValuableActionAddOn` through ERC-165 revert; removing an unknown add-on reverts. Removal never calls the add-on |
| Bounds | At most `MAX_ADD_ONS` = 8 add-ons; each notice gets `ADD_ON_GAS` = 150,000 gas and no return data is copied |
| Issued notice | After the token state is written and `TokenIssued` is emitted, for every mint (`mintEngagement`, `mintPosition`, `mintRoleFromPosition`, `mintInvestment`), once per add-on in registration order. `metadata` is the raw metadata passed at mint, so an add-on can tell, for example, a reviewer credit from an authored engagement |
| Ended notice | When `endedAt` moves from 0 to a timestamp through `setEndedAt` or `closePositionToken`. Reopening (`setEndedAt(id, 0)`), changing the end time of an already ended token, and a ROLE record minted already ended are not endings |
| Failures | An add-on that reverts, runs out of gas or returns oversized data never blocks or reverts the mint or the ending, and never affects other add-ons: the SBT emits `AddOnFailed(addOn, tokenId, ended)`. If the caller supplied too little gas for a full notice, the notice is skipped with the same event |
| Authority | Add-ons hold no SBT role, so an add-on that tries to call a restricted SBT function reverts and is reported as `AddOnFailed` |
| Views | `getAddOns()`, `addOnCount()`, `isAddOn(address)` |

Events: `AddOnAdded(addOn)`, `AddOnRemoved(addOn)`, `AddOnFailed(addOn, tokenId, ended)`. Rejected engagements mint nothing, so they notify nothing. Notices are best effort: whoever sends the transaction controls its gas, so a notice can be skipped (it is then reported with `AddOnFailed`), and an add-on whose address no longer holds code is reported the same way. An add-on must not be the only source of truth for what it tracks; it can always be reconciled from `TokenIssued` and `getTokenData`. An add-on filters what it cares about from `data` (kind, `actionTypeId`, `roleTypeId`, ...); there is no per-action configuration.

The indexer projects the three events into `sbt_add_ons` and `sbt_add_on_failures` (`GET /communities/:communityId/sbt-add-ons`, `/sbt-add-on-failures`), and the Manager lists them in community settings, where an admin registers or removes an add-on (a governance proposal draft when only the timelock can).

## 🛡️ Security Features

- **Soulbound**: no transfers or approvals, ever.
- **Single issuance gateway**: only the registry (through the AccessManager role) can mint tokens, and the registry's `issuancePaused` switch stops registry-gated issuance, including verified engagements.
- **Revocation is closure**: revoking a credential sets `endedAt`; the token is kept as history and consumers read `endedAt` to know it no longer counts. Governance does not delete tokens.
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

## QA: how to test (Base Sepolia)

1. As the community ADMIN, open community settings > SBT add-ons and register a test add-on that counts notices. It appears as Active.
2. Approve an engagement: the add-on sees an `issued` notice for the WORK token, and the reviewer credit claim also arrives as `issued`.
3. Revoke a credential (or withdraw from a FAILED investment round): the add-on sees an `ended` notice.
4. Register an add-on that always reverts: steps 2 and 3 still succeed and the failure appears under "Notices that failed" in the Manager.
5. As a non-admin account, try to register an add-on: it is refused with a readable message.
6. Register add-ons until there are 8, then try a 9th: it is refused with a readable message.

---

ValuableActionSBT is a minimal, auditable ledger: typed, soulbound, closable and issued only through the registry.
