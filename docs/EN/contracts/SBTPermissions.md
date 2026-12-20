# SBTPermissions Contract

SBTPermissions says **which position or credential lets a member call a function**. It completes the AccessManager and never replaces it.

## Purpose & Role

- Governance chooses a position type or a credential for a function. From then on, whoever holds it can act without a proposal each time.
- The authority (the timelock, or the admin in Admin-managed mode) can always call the same functions.

One SBTPermissions is deployed per community (constructor `(manager, _communityId, _sbt)`). Code: `contracts/modules/SBTPermissions.sol`. The deploy sets no requirement: until governance sets one, only the authority can act.

## How a Call Is Checked

1. The member calls the module and gives the id of their SBT.
2. The module asks SBTPermissions whether that SBT passes for the function.
3. If it does, the call goes on. If not, the module asks the AccessManager, as for any `restricted` function.

An SBT passes when all of these hold:

- the caller owns it;
- it belongs to this community and has not ended;
- it is a POSITION of the chosen type, or a CREDENTIAL of the chosen course;
- the AccessManager has not closed the module.

Token id 0 never passes, so it means "act as the authority".

## Where It Is Used

| Module | Functions |
| --- | --- |
| [StoreCatalog](StoreCatalog.md) | `createOffer`, `updateOffer`, `addStock`, `removeStock` |
| [CommerceDisputes](CommerceDisputes.md) | `acceptClaim`, `offerClaim`, `sendClaimToJury` |
| [PositionSanctions](PositionSanctions.md) | `sanction` |
| [WorkOffers](WorkOffers.md) | `chooseWorker`, `accept`, `object`, `submitEvidence`, `cancel`, for offers of the treasury |
| [Marketplace](Marketplace.md) | `markOrderDelivered`. The position comes from the offer's `deliveryRole`, not from a requirement set here |

## Functions

| Function | Who can call it |
| --- | --- |
| `setRequirements(target, selectors, kind, id)` | `ADMIN`. `kind` is `POSITION` (1) or `CREDENTIAL` (2); `NONE` (0) with a zero id clears it |
| `getRequirement(target, selector)` | View |
| `holds`, `permits`, `passes` | Views used by the modules |

## Events

`RequirementSet(target, selector, kind, id)`.

## Safety Rules

- Setting a requirement on a function that does not ask SBTPermissions has no effect.
- A function has one requirement. Setting another replaces it.
- A position that is closed stops passing at once.
