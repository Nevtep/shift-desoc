# VerifierPowerToken1155 Contract

## 🎯 Purpose & Role

The VerifierPowerToken1155 contract holds **per-community verifier power** as an ERC-1155 token. Verifier power marks who can be drawn into **engagement juries and appeal panels** and how much weight they carry when the community uses weighted selection. It cannot be bought, self-acquired or traded: it is minted and burned only by the authorized election module, and moved only by a restricted administrative transfer.

One token instance serves one community. `communityId` is an immutable set at deployment and is also the ERC-1155 token id, so there is no per-call `communityId` argument.

## 🏗️ Core Architecture

### Token Design

```solidity
contract VerifierPowerToken1155 is ERC1155, AccessManaged {
    uint256 public immutable communityId;   // also the only token id
    // balance of (account, communityId) = verifier power of that account
}
```

Authority comes from the community AccessManager (`restricted`), not from in-contract roles. The matrix in `apps/web/lib/deploy/access-matrix.json` maps:

| Selector | Role | Holder |
|----------|------|--------|
| `mint`, `burn`, `batchMint`, `batchBurn` | `VPT_ELECTION_POWER_ROLE` (1001) | VerifierElection only |
| `initializeCommunity`, `adminTransfer`, `setURI` | `ADMIN` | Governance (or the deployer admin before handoff) |

Because VerifierElection is the only holder of the mint role, verifier power is created only through VerifierElection (`setVerifierSet`, `addVerifier`, `adjustVerifierPower`, or `finalize` after an election). There is no all-members mode and no default roster.

### Non-Transferable Power Model

`safeTransferFrom` and `safeBatchTransferFrom` always revert (`TransfersDisabled`). Only the restricted `adminTransfer(from, to, amount, reasonCID)` can move power, for example to recover a lost wallet; it emits both `VerifierRevoked` and `VerifierGranted`.

## ⚙️ Key Functions & Logic

- `initializeCommunity(string metadataURI)` (restricted): one-time setup; minting reverts with `CommunityNotInitialized` until it runs. Emits `CommunityInitialized`.
- `mint(address to, uint256 amount, string reasonCID)` / `batchMint(...)` (restricted): grant power; zero amount or zero address reverts. Emits `VerifierGranted`.
- `burn(address from, uint256 amount, string reasonCID)` / `batchBurn(...)` (restricted): revoke power; reverts with `InsufficientBalance` if the holder has less. Emits `VerifierRevoked`.
- `adminTransfer(from, to, amount, reasonCID)` (restricted): the only way to move power.
- `setURI(string)` (restricted): metadata base URI.

`reasonCID` is an IPFS pointer to the rationale for every grant or revocation.

### Views

- `hasVerifierPower(account)`: `balanceOf(account, communityId) > 0`
- `totalSupply()`: total power of this community
- `communityInitialized()`
- `getCommunityVerifiers(startIndex, maxResults)`: paginated slice of the active roster (`verifiers`, `powers`, `hasMore`); order is not stable across removals (swap-and-pop)
- `getCommunityStats()`: `(totalVerifiers, totalPower, averagePower)` over the active roster

## 🔗 Integration Points

### Canonical Verifier Roster (SHI-135)

The token's active roster (`getCommunityVerifiers`, `getCommunityStats`) is the single canonical verifier roster. VerifierElection derives eligibility, `getVerifierSet()` and stats from it, and VerifierManager draws jurors from VerifierElection's eligible list. A direct mint or the destination of `adminTransfer` makes the address eligible for selection immediately; a banned address stays excluded because VerifierElection still filters bans. Direct token calls emit only `VerifierGranted`/`VerifierRevoked`, not VerifierElection events.

### Engagements

Engagements does not read the token directly: it asks VerifierManager for a jury, and VerifierManager reads the eligible roster from VerifierElection. A juror must be on the draw to vote; there is no separate balance check inside `Engagements.verify`.

## 📊 Economic Model

Verifier power is **not an economic asset**. Holding it pays nothing by itself and it cannot be staked, bonded or sold. Rewards and sanctions are separate:

- **Reward**: governance can designate a ValuableAction as "verify engagements"; jurors who matched the final outcome claim a verification credit (see Engagements). Paying verifiers money is done through a POSITION in PositionManager. The community token is never a reward.
- **Sanction without staking**: governance removes the power (`removeVerifier`) or bans the address (`banVerifiers`) in VerifierElection.

> **Verifier accuracy reputation:** computed by the indexer from votes against final outcomes and shown in the Manager; it is not stored on-chain.

## 🎛️ Configuration Examples

```solidity
// Bootstrap (admin, once)
vpt.initializeCommunity("QmVerifierPolicy...");

// Roster changes go through VerifierElection, never through the token directly:
verifierElection.setVerifierSet(founders, powers, "QmFoundingSet...");
verifierElection.addVerifier(newVerifier, 1, "QmAdmission...");
verifierElection.removeVerifier(verifier, "QmRemoval...");
```

---

VerifierPowerToken1155 is the community's verifier register: transparent, non-transferable, and changed only by the election module under governance control.
