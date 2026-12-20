# Add-on: Community Token

> **This is an add-on, not part of Shift Core.** A community can work without it. The deploy wizard does not create it, and no Core contract knows about it. It uses the connector described in [ValuableActionSBT](../contracts/ValuableActionSBT.md).

## What It Is

`CommunityTokenAddon` is an ERC20 of one community. When a valuable action is approved, the person who did it receives the SBT as always and, in the same transaction, the amount of tokens that the community set for that action.

- **It has no backing and no supply cap.** There is no reserve behind it and nobody has to buy it back. Nothing guarantees that it is worth anything or that anyone accepts it.
- **It can only be issued through approved actions.** There is no owner, no minter and no initial supply. Governance cannot issue it either.
- It can be transferred freely and has 18 decimals. The name and the symbol are chosen when it is created and cannot change.

## What Pays and What Does Not

| SBT | Tokens |
|---|---|
| WORK, with an amount set for its action | That amount, to the holder |
| WORK, with no amount set | None |
| Positions, roles, credentials, investments | None |

Verifying is also a valuable action: a juror who votes with the final result can claim a WORK SBT of the verification action. It pays only if the community sets an amount for that action.

The token pays every WORK SBT, also one issued without an engagement by an account that the community allowed to issue them (`VALUABLE_ACTION_REGISTRY_ISSUER_ROLE`). Grant that role with care.

## Amounts

`setAmount(actionTypeId, amount)` sets what each approval of an action pays. Only the authority of the community can call it: the admin, then governance after the handoff. The amount is in the smallest unit of the token (18 decimals).

- A change applies to later approvals only. An SBT already issued keeps the amount that was in force, also if it is paid later.
- Zero stops the payment of that action.
- There is no limit on the amount. A very large one does not make approvals fail.
- The add-on must be installed to set an amount. Zero is always allowed.

## Install It

In the Manager, open the settings of the community and go to "Community token":

1. Choose the name and the symbol and create the token. Any wallet can do this; it gives no permission.
2. The Manager checks on the network that the code and the settings of the token belong to this community. If it cannot check, it does not let you install it.
3. Add it as an add-on (`ValuableActionSBT.addAddon`).
4. Set the amount of each action.

If the community decides by vote, steps 3 and 4 are two proposals, and the first one must be executed before the second.

## If a Payment Was Missed

A failing add-on never stops an approval: the SBT is issued and the notice is lost (event `AddonCallFailed`). Anyone can then call `payMissed(tokenId)`. The tokens go to the holder of the SBT, once, with the amount in force when the SBT was issued. SBTs issued before the token was installed for the first time pay nothing.

## Remove It

Removing the add-on stops the issue. The tokens already issued stay with their holders and can still be transferred.

**Set every amount to zero before you remove it.** The SBT contract does not tell an add-on that it was removed. If the token is added again with its amounts still set, the SBTs issued in between can be paid with `payMissed`. With the amounts at zero, they pay nothing.

## Use It in the Store

The community can accept the token as a currency of its store, like any other ERC20:

1. `RevenueRouter.setSupportedToken(token, true)`.
2. `Marketplace.proposeCurrency(token)`. If investors are still owed, they have the usual time to object, and then `acceptCurrency(token)` completes it.
3. Create an offer with a price in the token.

A sale in the token is shared between positions and the treasury by the rules of the community. Investors are paid only from sales in the investment currency.

## For Developers

| Function | Who | What it does |
|---|---|---|
| `setAmount(actionTypeId, amount)` | Authority of the community | Sets what later approvals pay |
| `payMissed(tokenId)` | Anyone | Pays an SBT whose notice failed |
| `amountOf(actionTypeId)` | Anyone | Amount in force |
| `paid(tokenId)` | Anyone | Whether an SBT was paid |
| `isInstalled()` | Anyone | Whether the token is an add-on now |
| `onTokenIssued(tokenId, holder)` | The community's SBT contract only | The notice |

Events: `AmountSet(actionTypeId, amount, fromTokenId)` and `WorkPaid(tokenId, holder, actionTypeId, amount)`.

A community that wants other rules can write its own add-on. This one changes nothing in the Core.
