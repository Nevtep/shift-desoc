# StoreCatalog Contract

StoreCatalog holds **what the community store sells**: offers, prices and stock. It holds no money. The [Marketplace](Marketplace.md) holds the payments and the orders.

## Purpose & Role

- Holders of a position or credential chosen by governance manage the offers, without one proposal per offer.
- The Marketplace takes one unit from the catalog at each purchase and gives it back when the order is refunded in full or cancelled before delivery.

One StoreCatalog is deployed per community (constructor `(manager, _communityId, _permissions)`). Code: `contracts/modules/StoreCatalog.sol`.

## Offers

| Field | Meaning |
| --- | --- |
| `stockType` | `COUNTED` (0): a number of units that runs out. `UNLIMITED` (1): services. `PROVIDER` (2): another contract decides availability and price |
| `provider`, `productId` | Only for `PROVIDER` offers: the approved contract and its product, for example [HousingManager](HousingManager.md) and a unit id |
| `basePrice` | Price in the offer's currency. Never zero |
| `stock` | Units left, only for `COUNTED` offers |
| `projectId` | ProjectFactory project, 0 for none. Its sales also pay that project's cohorts |
| `currency` | An accepted currency, 0 for the investment currency. `PROVIDER` offers always use 0 |
| `deliveryRole` | The position type whose holders may mark an order delivered |
| `metadataURI` | Title, description and images |

## Functions

| Function | Who can call it |
| --- | --- |
| `createOffer(p, positionTokenId)` | Position or credential chosen in [SBTPermissions](SBTPermissions.md), or the authority. The community must be active |
| `updateOffer(offerId, active, basePrice, positionTokenId)` | Same. A price of 0 keeps the current one |
| `addStock(offerId, units, positionTokenId)`, `removeStock(offerId, units, positionTokenId)` | Same. Only `COUNTED` offers |
| `setCommunityActive(active)`, `setStockProvider(provider, allowed)` | `ADMIN` |
| `pause()`, `unpause()` | `ADMIN`. The pause stops `createOffer` only |
| `takeUnit(offerId)`, `restoreUnit(offerId)` | `STORE_CHECKOUT_CALLER_ROLE` (19), held by the Marketplace |
| `getOffer`, `offerTerms`, `communityActive`, `stockProviders`, `nextOfferId` | Views |

`positionTokenId` is the caller's SBT. Use 0 to act as the authority.

## Events

`OfferCreated`, `OfferUpdated`, `StockUpdated`, `StockProviderSet`.

## Safety Rules

- Only an approved stock provider can back an offer. Forbidding a provider stops new orders, not the open ones.
- A purchase fails when the community is inactive, the offer is inactive or no unit is left.
- A change of price never affects an order already created. The buyer also sends the highest price they accept.
- An offer in a currency the Marketplace does not accept can be created, but cannot sell.
