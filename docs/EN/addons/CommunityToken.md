# Add-on: Community Token

> **This is an add-on, not part of Shift Core.** A community can work without it. The deploy wizard does not create it, and no Core contract knows about it. It uses the connector described in [ValuableActionSBT](../contracts/ValuableActionSBT.md).

## What It Is

`CommunityTokenAddon` is an ERC20 of one community. When a valuable action is approved, the person who did it receives the SBT as always and, in the same transaction, the amount of tokens that the community set for that action.

- **It has no backing and no supply cap.** There is no reserve behind it and nobody has to buy it back. Nothing guarantees that it is worth anything or that anyone accepts it.
- **It is issued only with a WORK SBT.** There is no owner, no minter, no initial supply and no function to issue it in another way. Approving an action issues that SBT. Two roles can also issue one without an approval: see below.
- It can be transferred freely and has 18 decimals. The name and the symbol are chosen when it is created and cannot change.

## What Pays and What Does Not

| SBT | Tokens |
|---|---|
| WORK, with an amount set for its action | That amount, to the holder |
| WORK, with no amount set | None |
| Positions, roles, credentials, investments | None |

Verifying is also a valuable action: a juror who votes with the final result can claim a WORK SBT of the verification action. It pays only if the community sets an amount for that action.

An action of category `CREDENTIAL` issues a credential, so it never pays. The Manager does not let you set an amount for it.

The token pays every WORK SBT and cannot tell how it was issued. Two roles can issue one without an engagement, so whoever has them can also cause tokens to be issued. Grant them with care:

- `VALUABLE_ACTION_REGISTRY_ISSUER_ROLE`, through `ValuableActionRegistry.issueEngagement`.
- `VALUABLE_ACTION_SBT_MANAGER_ROLE`, directly in `ValuableActionSBT`.

The deploy gives both to contracts of the community only, but the authority of the community can give them to another account.

## Amounts

`setAmount(actionTypeId, amount)` sets what each approval of an action pays. Only the authority of the community can call it: the admin, then governance after the handoff. The contract takes the amount in the smallest unit of the token (18 decimals). The Manager asks for it in whole tokens, like the membership reward of the action, and converts it: `10` sets `10e18`. The two are separate: the membership reward gives votes, this token does not.

- A change applies to later approvals only. An SBT already issued keeps the amount that was in force, also if it is paid later.
- Zero stops the payment of that action.
- There is no limit on the amount. A very large one does not make approvals fail.
- It can be set before or after the installation. SBTs issued while the add-on is not installed never pay.

## Install It

In the Manager, open the settings of the community and go to "Community token":

1. Choose the name and the symbol and create the token. Any wallet can do it; it gives no permission. The community has one token for each name and symbol: if it exists, the Manager uses that one.
2. The Manager checks the token on the network. If it cannot check it, or something does not match, it does not let you install it.
3. Add it as an add-on (`ValuableActionSBT.addAddon`).
4. Set the amount of each action.

From the Manager, a community that decides by vote uses two proposals, one for step 3 and one for step 4, because the amounts appear after the installation.

### What Is Checked

The token is created with `CREATE2` through a public contract, `0x4e59b44847b379578588920cA78FbF26c0B4956C`, which has the same address on the networks that include it. So the address of the token depends on its whole creation code, the SBT contract of the community, the name and the symbol. The Manager calculates that address again and accepts only the token that is there.

Comparing only the code of the contract is not enough: somebody could create the same code with another constructor and leave a hidden balance.

The page of a proposal that adds an add-on does the same check and shows the result to the voters. If the network does not have the public contract, the Manager says so and does not create the token.

## If a Payment Failed

A payment that fails never stops an approval. The token first records that the SBT was issued while it was installed, and then tries to pay. If the payment fails, it emits `PaymentFailed` and anyone can later call `pay(tokenId)`. The tokens go to the holder of the SBT, once, with the amount in force when the SBT was issued.

An SBT issued while the token was not installed has no record and never pays.

## Remove It

Removing the add-on stops the issue. The tokens already issued stay with their holders and can still be transferred. A payment that failed before the removal can still be asked for.

There is no need to set the amounts to zero. If the token is added again, the same amounts apply and the SBTs issued in between pay nothing.

## Use It in the Store

The community can accept the token as a currency of its store, like any other ERC20:

1. `RevenueRouter.setSupportedToken(token, true)`.
2. `Marketplace.proposeCurrency(token)`. If investors are still owed, they have the usual time to object, and then `acceptCurrency(token)` completes it.
3. Create an offer with a price in the token. The form takes the price in the smallest unit: with 18 decimals, 10 tokens are typed as `10000000000000000000` (10 and 18 zeros).

A sale in the token is shared between positions and the treasury by the rules of the community. Investors are paid only from sales in the investment currency.

## For Developers

| Function | Who | What it does |
|---|---|---|
| `setAmount(actionTypeId, amount)` | Authority of the community | Sets what later approvals pay |
| `pay(tokenId)` | Anyone | Pays an SBT whose payment failed |
| `amountOf(actionTypeId)` | Anyone | Amount in force |
| `statusOf(tokenId)` | Anyone | `NONE`: issued while the add-on was not installed. `NOTICED`: recorded, not paid. `PAID`: paid |
| `onTokenIssued(tokenId, holder)` | The community's SBT contract only | The notice |

Events: `AmountSet(actionTypeId, amount, fromTokenId)`, `WorkPaid(tokenId, holder, actionTypeId, amount)` and `PaymentFailed(tokenId)`.

A community that wants other rules can write its own add-on. This one changes nothing in the Core.
