# Deploy Wizard: Founders and Initial Governance Tokens

A community whose MembershipToken has total supply 0 has nobody who can vote, propose or reach quorum. Once authority is handed to Governance it cannot be repaired. The Manager deploy wizard therefore asks for founders and an initial token amount before it deploys.

## The Founders step

The step comes right after the authority mode choice.

| Field | Rule |
| --- | --- |
| Founder wallets | Comma or newline separated `0x` addresses. Duplicates (case-insensitive) collapse into one. At most 13, because all of them are admitted in one transaction. |
| Initial token amount per wallet | Whole tokens, greater than zero. The same amount goes to every founder and to the deployer. |

- The deployer wallet always receives the same amount, even if it is not listed. Listing it is harmless.
- **Governance-managed**: the wizard blocks Next until there is at least one founder wallet and a positive amount.
- **Admin-managed**: the step is optional. Founders without an amount are rejected.
- The optional per-address members list from the initialization form (`0xaddr:amount`) still works. If an address is both a founder and a member, the founder amount wins.

## What the deploy does

1. `CONFIGURE_ACCESS_PERMISSIONS` sends one setup transaction (`BootstrapCoordinator.multicall`) with the permissions, the founders, the initial members and the module connections. Founders and members add no signature. Inside it, `bootstrapInitialization` performs one `MembershipToken.batchMint` for the deployer and all founders while the bootstrap coordinator still holds `ADMIN_ROLE`, using a temporarily borrowed minter role that is restored in the same call.
2. In a Governance-managed community, `FINALIZE_AUTHORITY_MODE` hands authority to the timelock afterwards, in one transaction. An Admin-managed community is already closed by the setup transaction.
3. Holders are auto-delegated to themselves on first receipt (`MembershipTokenERC20Votes._update`), so `getVotes` shows power immediately and no `delegate` transaction is needed.
4. Verification adds the `FOUNDER_VOTING_POWER` check for Governance-managed communities: MembershipToken `totalSupply()` must be greater than zero (it fails closed when unreadable).

Gas: founders, initial members and verifiers share the setup transaction, which has a cap of 16,777,216 gas. The wizard rejects a list that does not fit before the deploy starts: about 59 initial members with one founder. Invite the rest after the deploy.

## QA on Base Sepolia (staging)

1. Open the wizard on `https://manager-staging.shiftdesoc.io`, choose Governance-managed, add two founder wallets and an amount, deploy.
2. On chain: `totalSupply` equals (wallets + 1) x amount, the deployer holds the amount, `getVotes` shows power.
3. Create a proposal from the Manager and vote with the deployer.
4. Try amount 0 or no founders: the wizard blocks it with a message.
