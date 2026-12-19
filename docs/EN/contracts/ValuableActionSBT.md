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

Every mint emits `TokenIssued(tokenId, kind, communityId, subject)`. Zero address recipients and empty type ids revert.

## 🧩 Add-ons

A community can register its own contracts to be told when an SBT is issued or ended, without changing the protocol. The connector is `SBTAddons`, part of this contract because every SBT of the community is issued here.

| Function | Who | Purpose |
|----------|-----|---------|
| `addAddon(addon)` | AccessManager `ADMIN_ROLE` (the admin while staging, the timelock after the handoff) | Register a contract that declares `IShiftAddon` through ERC-165; at most `MAX_ADDONS` (4) |
| `removeAddon(addon)` | Same | Stop telling it |
| `addons()` | Anyone | List the registered add-ons |

An add-on implements `IShiftAddon`:

- `onTokenIssued(tokenId, subject)`: after an SBT of any kind was issued.
- `onTokenEnded(tokenId, subject)`: an SBT without an end date gets one (credential revoked, position closed, investment fully refunded).

One action can give two notices: closing a position with a successful outcome ends the position and issues a role record that is already ended. An add-on that rewards issuance must check the kind and `endedAt`, or it pays for both. If an end date is ever cleared and set again, the SBT ends twice; no module does this today.

The notice carries only the token id and its holder; the add-on reads the rest from `getTokenData`. It cannot tell from inside the notice which engagement the SBT came from (`Engagements.engagementSbtId` is written right after), nor tell a reviewer credit from ordinary work submitted for the same action. An add-on must check that the caller is the community's ValuableActionSBT.

**A failing add-on does not stop an SBT.** Each notice gets at most `ADDON_GAS` (200,000). If the add-on reverts, runs out of gas or no longer has code, the SBT is issued or ended anyway and `AddonCallFailed(addon, tokenId, notice)` is emitted; the notice is not sent again. The Manager lists the latest 50 failed notices in the community settings, and the indexer pages through all of them (`/communities/:communityId/addon-failures`), so the community can repair it with the add-on's own functions. A transaction sent without the gas the add-ons are entitled to reverts with `NotEnoughGasForAddons`, so a caller cannot make an add-on miss a notice by sending little gas.

The limit is one transaction that ends many SBTs: withdrawing from a failed round ends every investment the investor holds in it. With four add-ons that burn all their gas, 19 investments fit under the 2^24 gas cap of EIP-7825 and 20 do not. Nothing is lost: removing the failing add-ons lets the withdrawal pass.

During a notice only `getTokenData` is reliable: the module that issued or ended the SBT may not have finished updating its own records. An add-on cannot issue or end another SBT from inside a notice, because the gas it gets is not enough; it must do it in a separate transaction.

**An add-on has no permission in the core by being registered.** If it needs to call a core contract, governance grants it a role in the AccessManager like any other caller. Review its code before adding it: it runs inside the community's transactions.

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

---

ValuableActionSBT is a minimal, auditable ledger: typed, soulbound, closable and issued only through the registry.
