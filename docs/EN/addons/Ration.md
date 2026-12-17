# Add-on: Ration Credits

> **This is an add-on, not part of Shift Core.** No Core contract, parameter, role or hook knows about it. It is a design a community can build as a custom module on top of the Core store, and it shows what a custom development looks like. It is not deployed by the wizard and is not part of the standard protocol.

## What It Is

Some communities want to give members a periodic allowance of goods or services (food, meals, transport) that does not depend on the member's USDC. A **ration** is that allowance: a non-transferable, unbacked credit that a member spends in the community store instead of USDC.

The credit is issued by the module itself, so it does not touch the money flow of the Core store: USDC sales keep working exactly as described in [Flows](../Flows.md).

## Why It Is an Add-on

The Core store sells in USDC, and each community decides what else to build around it. Everything the ration needs already exists as Core extension points:

- **Stock.** `StoreCatalog.takeUnit` and `restoreUnit` are `restricted` functions. A custom module that the community's governance grants that role can take a unit when it delivers a ration and restore it if it is undone. The community answers for what it grants.
- **Access.** Governance can use SBTPermissions to let the holders of a position run the module's daily operations, as it does for the Core store.
- **Its own orders and token.** The module keeps its own orders, its own credit token and its own rules. The Core Marketplace has no ration orders, no ration callbacks and no ration claims.

## How the Design Works

- **Credit.** Non-transferable, unbacked, not redeemable, 6 decimals. One credit equals one USDC unit of the offer's price.
- **Parameters.** They live in the module and change only through governance.
- **Stock.** Nothing is reserved. The configured share of an offer's stock only sizes how many credits a period issues; if USDC buyers empty the stock, none is left for rations.
- **Delivery.** A ration delivery takes units from the catalog when it happens, and restores them if it is undone.
- **Who gets credits.** A member's weight is the points of their active position tokens plus the points of listed credentials (for example a dependent). Members enroll their tokens once and count from the next period. The module keeps its own checkpointed total; anyone can remove an ended token. The members' SBTs do not change.
- **Claims are pull-based.** Credits are computed at the start of each period. A past period can be claimed while its credits would still be alive, and claims per period never exceed the pool.
- **Spending.** Credits are fungible, spent oldest first, and expire lazily. A refund returns them with their original period stamp.
- **No claims.** Ration orders are handled by the module and have no claim flow.

## Building a Custom Module

A community that wants this, or something different (a points system, a time bank, a membership discount), builds a module with its own contracts and installs it through governance:

1. Deploy the module with the community's AccessManager as its authority.
2. Propose, through governance, the AccessManager roles the module needs (for example the role of `StoreCatalog.takeUnit` and `restoreUnit`).
3. Optionally configure an SBTPermissions requirement so a position can operate it.

Because the module is installed by a governance decision, the community can read exactly what it grants and revoke it. See the [Access Role Matrix](../guides/Access-Role-Matrix.md) and [Architecture](../Architecture.md).
