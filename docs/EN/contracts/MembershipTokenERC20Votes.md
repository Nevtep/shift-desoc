# MembershipTokenERC20Votes Contract

## 🎯 Purpose & Role

**MembershipTokenERC20Votes** is the governance token of a Shift community. It is minted as a reward for verified contributions (and for the founders' initial allocation during bootstrap); there is no sale or purchase mechanism in the contract. Voting power is the ERC20Votes power of the token at a proposal snapshot.

**Core principle**: voting power is meant to be earned through contribution, and **no holder may accumulate a dominant share**: mints and transfers that would leave the recipient above the holdings cap are rejected (SHI-285).

The token is a standard, **transferable** ERC20Votes token with EIP-2612 permit. Nothing in the contract blocks transfers, so tokens can be sent between wallets and can be acquired outside the protocol. The protocol does not sell it, there is no protocol secondary market, and the holdings cap and the member-credential gate (SHI-243) are the only limits on who accumulates power. Sybil resistance is only what that member gate provides.

## 🏗️ Core Architecture

```solidity
contract MembershipTokenERC20Votes is ERC20, ERC20Permit, ERC20Votes, AccessManaged {
    uint64 public constant MINTER_ROLE = Roles.MEMBERSHIP_TOKEN_MINTER_ROLE;          // 11
    uint64 public constant GOVERNANCE_ROLE = Roles.MEMBERSHIP_TOKEN_GOVERNANCE_ROLE;  // 12

    uint256 public constant MAX_SUPPLY = 100_000_000 ether;
    uint256 public immutable communityId;
    IParamController public immutable paramController;   // holdings cap policy
    uint256 public holderCount;                           // accounts holding >= MIN_MEMBER_BALANCE
    uint256 public constant MIN_MEMBER_BALANCE = 1 ether;
}
```

Access control uses OpenZeppelin **AccessManager** (`AccessManaged` and `restricted`), not `AccessControl`. The role ids above are AccessManager role ids; the community's AccessManager decides which accounts hold them and which selectors they can call. The constructor requires a non-zero AccessManager and a ParamController that has code.

### Authority

| Function | AccessManager role | Notes |
| --- | --- | --- |
| `mint`, `batchMint` | `MEMBERSHIP_TOKEN_MINTER_ROLE` | Wired to the Engagements module; `BootstrapCoordinator` borrows the role temporarily for the founders' `batchMint` |
| `emergencyBurn` | `MEMBERSHIP_TOKEN_GOVERNANCE_ROLE` | Governance only |

There is no `PAUSER` role: the token cannot be paused, so transfers and delegation always work and governance cannot be locked out.

## ⚙️ Key Functions & Logic

### Minting

```solidity
function mint(address to, uint256 amount, string calldata reason) external restricted
function batchMint(address[] calldata recipients, uint256[] calldata amounts, string calldata reason) external restricted
```

- Reverts on a zero recipient, a zero amount, or if the total would exceed `MAX_SUPPLY` (100M tokens).
- Emits `MembershipTokenMinted(recipient, amount, minter, reason)`.
- There is no initial supply and no purchase path. Tokens enter circulation through the minter role: Engagements mints the membership reward when work is approved, and the deploy wizard's founder bootstrap mints the initial allocation.
- **Units**: the token has 18 decimals, and one token is one vote. `mint`, `batchMint`, `INITIAL_MEMBERSHIP_TOKENS` and the `membershipGrant` of a position take units (`10e18` is 10 tokens). The `membershipTokenReward` of an action takes whole tokens (`10`), and Engagements converts it.
- `batchMint` checks the holdings cap once after the whole batch, so the order of recipients does not matter.
- When the cap rejects a reward mint, the Engagements module does not revert the approval: it skips the token reward and emits `MembershipRewardSkipped`, so work resolution is never blocked by the cap.

### Holdings cap (SHI-285)

The cap limits **holdings**, enforced when tokens are acquired by mint or by transfer (`_update`):

```solidity
error HoldingCapExceeded(address holder, uint256 balance, uint256 maxAllowed);
```

- The recipient's balance must not exceed `maxShareBps` of `totalSupply()` after the operation. Default **3333 bps (33.33%)**, readable from ParamController (`MAX_VOTING_SHARE_BPS`, accepted range 2500 to 4999 bps).
- **Bootstrap rule**: the cap applies only once at least `CAP_MIN_MEMBERS` accounts hold at least 1 token (default **4**). Below that, the cap is not enforced. For a transfer that reduces the holder count, the larger of the before/after counts is used so consolidating members cannot slip under the threshold.
- Both values are read from ParamController on every mint and transfer (`0` or unset falls back to 3333 / 4) and are changed by the community timelock; see [ParamController](./ParamController.md). The controller address is immutable in the token.
- It limits **acquisition only**. A holder pushed over the cap passively (burns, `emergencyBurn` of others, supply growth) is tolerated; the cap blocks active acquisition.
- It does **not** limit delegated votes. Delegation is a voluntary, revocable choice, and delegated power counts in full at vote time (there is no clamp at vote counting). With the 51% quorum of [ShiftGovernor](./ShiftGovernor.md), and without delegation, at least two holders are needed to pass a proposal.

### Delegation

```solidity
function delegate(address delegatee) public            // inherited ERC20Votes
function delegateBySig(...) public                     // gasless delegation
```

- A holder who never delegated is **self-delegated automatically on the first non-zero receipt** (SHI-203), so a newly minted member can vote and propose immediately and counts in the next proposal snapshot.
- A zero-value transfer is inert, and a deliberate `delegate(address(0))` (undelegating) is respected: the holder is not re-delegated later (SHI-285).
- Historical snapshots (`getPastVotes`, `getPastTotalSupply`) are the standard ERC20Votes checkpoints used by the Governor.
- Checkpoints are recorded by second, not by block (SHI-347): `clock()` returns `block.timestamp` and `CLOCK_MODE()` returns `mode=timestamp`. The power of a second can be read only after that second has ended (`ERC5805FutureLookup` before), and it never changes afterwards.

### Emergency burn

```solidity
function emergencyBurn(address from, uint256 amount) external restricted   // GOVERNANCE_ROLE
```

Burns tokens from an account (for example a compromised wallet). It requires a non-zero address and amount and a sufficient balance, and it is reachable only by the governance role.

### Views

- `remainingSupply()`: `MAX_SUPPLY - totalSupply()`.
- `holderCount()`: number of accounts holding at least 1 token (used by the cap).
- `getMinters()`: always returns an empty array. Minters are AccessManager role members and are not enumerable on the token.

### Founder bootstrap in the deploy wizard (SHI-231)

The Manager deploy wizard has a **Founders and initial tokens** step. It collects founder wallets and one initial amount (whole tokens). The deployer wallet always receives the same amount. `BootstrapCoordinator.bootstrapInitialization` mints them in a single `batchMint` while the coordinator still holds `ADMIN_ROLE` (it borrows the minter role for the call and gives it back), so the mint always happens before the authority handoff. Members that already hold tokens are skipped. Each first-time holder is auto-delegated to itself in `_update`, so no separate `delegate` transaction is needed. See the [deploy wizard founders guide](../guides/Deploy-Wizard-Founders.md) and [BootstrapCoordinator](./BootstrapCoordinator.md).

## 🛡️ Security Features

- **AccessManager-gated mint and burn**: only the roles configured in the community's AccessManager can call `mint`, `batchMint` and `emergencyBurn`.
- **Hard supply cap**: 100M tokens.
- **Holdings cap**: blocks active accumulation above the configured share once the bootstrap threshold is reached.
- **No pause**: transfers and delegation are never frozen by the contract.
- **Not a Sybil defence**: the cap counts balances per address. Per-person limits depend on the member-credential gate (SHI-243), not on this token.

## 🔗 Integration Points

- **ShiftGovernor** reads `getPastVotes` and `getPastTotalSupply` at the proposal snapshot; the 51% quorum is relative to the past total supply. Proposal threshold is a single Governor setting (0 at deployment), not a token-based tier.
- **Engagements** mints the membership reward for approved work (guarded with try/catch for the cap, see above).
- **BootstrapCoordinator** mints the founders' allocation once at community creation.
- **ParamController** holds the cap policy per community.

## 🎛️ Configuration Examples

### Tighten the cap

```solidity
// Executed by the community timelock after a governance proposal
paramController.setHoldingCapParams(communityId, 3000, 5);   // 30% cap once 5+ members hold tokens
```

The ParamController rejects a cap that no holder distribution could satisfy (`minMembers * maxShareBps < 10000`).

### Delegate to a trusted member

```solidity
membershipToken.delegate(trustedMember);   // revocable at any time; counts in full at vote time
```

---

The token carries governance power that is earned through verified work, can be delegated freely, and cannot be accumulated beyond the community's holdings cap.
