# Contrato StoreCatalog

StoreCatalog guarda **lo que vende la tienda de la comunidad**: ofertas, precios y stock. No guarda dinero. El [Marketplace](Marketplace.md) guarda los pagos y las órdenes.

## Propósito y Función

- Los titulares de una posición o credencial elegida por la gobernanza gestionan las ofertas, sin una propuesta por oferta.
- El Marketplace toma una unidad del catálogo en cada compra y la devuelve cuando la orden se reembolsa por completo o se cancela antes de la entrega.

Se despliega un StoreCatalog por comunidad (constructor `(manager, _communityId, _permissions)`). Código: `contracts/modules/StoreCatalog.sol`.

## Ofertas

| Campo | Significado |
| --- | --- |
| `stockType` | `COUNTED` (0): un número de unidades que se agota. `UNLIMITED` (1): servicios. `PROVIDER` (2): otro contrato decide la disponibilidad y el precio |
| `provider`, `productId` | Solo para ofertas `PROVIDER`: el contrato aprobado y su producto, por ejemplo [HousingManager](HousingManager.md) y el id de una unidad |
| `basePrice` | Precio en la moneda de la oferta. Nunca es cero |
| `stock` | Unidades que quedan, solo para ofertas `COUNTED` |
| `projectId` | Proyecto de ProjectFactory, 0 si no hay. Sus ventas pagan también a las cohortes de ese proyecto |
| `currency` | Una moneda aceptada, 0 para la moneda de inversión. Las ofertas `PROVIDER` usan siempre 0 |
| `deliveryRole` | El tipo de posición cuyos titulares pueden marcar una orden como entregada |
| `metadataURI` | Título, descripción e imágenes |

## Funciones

| Función | Quién puede llamarla |
| --- | --- |
| `createOffer(p, positionTokenId)` | La posición o credencial elegida en [SBTPermissions](SBTPermissions.md), o la autoridad. La comunidad debe estar activa |
| `updateOffer(offerId, active, basePrice, positionTokenId)` | Igual. Un precio de 0 conserva el actual |
| `addStock(offerId, units, positionTokenId)`, `removeStock(offerId, units, positionTokenId)` | Igual. Solo ofertas `COUNTED` |
| `setCommunityActive(active)`, `setStockProvider(provider, allowed)` | `ADMIN` |
| `pause()`, `unpause()` | `ADMIN`. La pausa detiene solo `createOffer` |
| `takeUnit(offerId)`, `restoreUnit(offerId)` | `STORE_CHECKOUT_CALLER_ROLE` (19), en manos del Marketplace |
| `getOffer`, `offerTerms`, `communityActive`, `stockProviders`, `nextOfferId` | Vistas |

`positionTokenId` es el SBT de quien llama. Se usa 0 para actuar como la autoridad.

## Eventos

`OfferCreated`, `OfferUpdated`, `StockUpdated`, `StockProviderSet`.

## Reglas de Seguridad

- Solo un proveedor de stock aprobado puede respaldar una oferta. Prohibir un proveedor detiene las órdenes nuevas, no las abiertas.
- Una compra falla cuando la comunidad está inactiva, la oferta está inactiva o no quedan unidades.
- Un cambio de precio nunca afecta a una orden ya creada. El comprador además envía el precio más alto que acepta.
- Se puede crear una oferta en una moneda que el Marketplace no acepta, pero no se puede vender.
