# PositionSanctions Contract

PositionSanctions **suspends the revenue of a position** until governance lifts the suspension. It never touches investments or money already earned.

## Purpose & Role

- A holder of the position or credential chosen by governance can act at once when someone in a position does not do their work.
- The appeal is a governance decision: only the authority can lift a suspension.

One PositionSanctions is deployed per community (constructor `(manager, _communityId, _permissions, _revenueRouter)`). Code: `contracts/modules/PositionSanctions.sol`.

## How It Works

1. `sanction(positionTokenId, reason, tokenId)` suspends the position. What it earned until then stays claimable.
2. From then on, its share of each sale goes to the treasury. The other positions do not earn more.
3. `lift(positionTokenId)` ends the suspension. The position earns again from that moment and does not recover what was routed meanwhile.

Closing or revoking the position also ends the suspension.

## Functions

| Function | Who can call it |
| --- | --- |
| `sanction(positionTokenId, reason, tokenId)` | Position or credential chosen in [SBTPermissions](SBTPermissions.md), or the authority. `tokenId` is the caller's SBT, 0 for the authority |
| `lift(positionTokenId)` | `ADMIN` |
| `isSuspended(positionTokenId)` | View |

## Events

`PositionSuspended(positionTokenId, by, reason)`, `SanctionLifted(positionTokenId)`. The RevenueRouter also emits `PositionSuspensionSet` and, at each sale, `SuspendedShareToTreasury`.

## Safety Rules

- Nobody can sanction their own position.
- Only a position that earns in the [RevenueRouter](RevenueRouter.md) can be suspended, and only once at a time.
- A call relayed through `AccessManager.execute` is refused, because it would hide who sends it.
- The contract holds `REVENUE_ROUTER_SANCTIONS_ROLE` (21), the only role that can suspend and resume positions.
