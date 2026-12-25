# Contrato Marketplace

## 🎯 Propósito y Función

El Marketplace guarda las **órdenes y el dinero de la tienda propia de la comunidad**. [StoreCatalog](StoreCatalog.md) guarda lo que se vende y [CommerceDisputes](CommerceDisputes.md) guarda los reclamos.

- **Sin vendedores externos.** La vendedora es la comunidad. No hay comisión de vendedor ni de plataforma.
- **Custodia.** El pago espera en este contrato hasta que la orden se liquida, se reembolsa o se cancela.
- **Cada venta va al RevenueRouter**: primero los inversores, luego trabajadores y tesorería (ver [RevenueRouter](RevenueRouter.md)). Quien entrega una orden no cobra por ella.
- **Monedas aceptadas.** Cada oferta tiene una moneda. La moneda por defecto es la **moneda de inversión** de la comunidad, fijada en el despliegue. Ver [Monedas](#monedas).

Se despliega un Marketplace por comunidad (constructor `(manager, _revenueRouter, _communityId, _usdc, _paramController, _catalog)`). Código: `contracts/modules/Marketplace.sol`.

## 🏗️ Órdenes

```solidity
enum OrderStatus { NONE, ESCROWED, FULFILLED, DISPUTED, SETTLED, REFUNDED, CANCELLED }
```

| Campo | Significado |
| --- | --- |
| `offerId`, `buyer`, `amount`, `currency` | Qué se compró, quién lo compró y el pago en custodia |
| `status`, `createdAt` | Estado y momento de creación |
| `deliverBy` | Último momento para entregar. 0 para ofertas de un proveedor de stock, que tiene sus propias reglas de cancelación |
| `deliveredBy`, `fulfilledAt` | Quién marcó la entrega y cuándo |
| `claimWindow` | Segundos para reclamar, fijados al crear la orden |
| `resourceId`, `startsAt`, `endsAt` | Recurso del proveedor de stock y sus fechas, por ejemplo una reserva de vivienda |
| `heldBy` | El contrato de disputas que retiene una orden reclamada |
| `refundedBps` | Parte devuelta al comprador cuando la orden se cierra |

### Plazos

| Ajuste en ParamController | Por defecto | Rango |
| --- | --- | --- |
| `STORE_DELIVERY_PERIOD` | 14 días | De 1 a 90 días |
| `STORE_CLAIM_WINDOW` | 3 días | De 1 a 30 días |

Un valor nuevo se aplica a las órdenes creadas desde ese momento.

## ⚙️ Funciones Clave

| Función | Quién puede llamarla |
| --- | --- |
| `purchase(offerId, params, maxPrice)` | Cualquiera |
| `markOrderDelivered(orderId, positionTokenId)` | Un titular de la posición de entrega de la oferta, o la autoridad con el id de token 0 |
| `cancelUndeliveredOrder(orderId)` | Cualquiera, después de `deliverBy` |
| `settleOrder(orderId)` | Cualquiera, después de la ventana de reclamo |
| `fulfillFromProduct(resourceId)`, `cancelFromProduct(resourceId, refundBps)` | El proveedor de stock de la orden |
| `holdOrder(orderId)` | `COMMERCE_DISPUTES_HOLDER_ROLE` (13), en manos de CommerceDisputes |
| `onDisputeResolved(orderId, refundAmount)` | `COMMERCE_DISPUTES_RESOLVER_ROLE` (20), solo el contrato que retiene la orden |
| `proposeCurrency(currency)`, `removeCurrency(currency)` | `ADMIN` |
| `acceptCurrency(currency)` | Cualquiera, después de la ventana de objeción |
| `setRevenueRouter(router)` | `ADMIN`. Mientras se adeude algo a una cohorte, cada cohorte adeudada debe aprobar la dirección exacta en [InvestorApproval](InvestorApproval.md) |
| `setInvestorApproval(approval)` | `ADMIN`, una vez, en el despliegue |
| `pause()`, `unpause()` | `ADMIN` |

### Compra

1. El comprador aprueba la moneda de la oferta y llama a `purchase`.
2. El Marketplace toma una unidad de StoreCatalog y comprueba que la moneda esté aceptada (`CurrencyNotAccepted`) y que el RevenueRouter la admita (`RoutingUnavailable`).
3. Toma el precio exacto a custodia. Un precio superior a `maxPrice` se rechaza (`PriceAboveMax`).

Para vivienda, `params` es `abi.encode(uint64 checkIn, uint64 checkOut)`, y [HousingManager](HousingManager.md) da el precio y crea la reserva. Para otras ofertas, `params` va vacío.

### Entrega y liquidación

- `markOrderDelivered` pasa la orden de `ESCROWED` a `FULFILLED`. Se rechaza después de `deliverBy` (`DeliveryPeriodExpired`) y antes del primer día de una estadía (`DeliveryNotStarted`).
- La ventana de reclamo empieza con la entrega. En una estadía, empieza el primer día y termina una ventana de reclamo después del último día.
- `settleOrder` envía todo el pago al RevenueRouter. Nada la llama de forma automática. Una orden de un proveedor de stock se liquida después de su ventana aunque nadie la haya marcado como entregada.

### Cancelación antes de la entrega

- `cancelUndeliveredOrder` devuelve el pago completo al comprador cuando nadie entregó a tiempo. El dinero va al comprador, llame quien llame.
- `cancelFromProduct` es la salida de una reserva: el comprador recupera la parte que fijan las reglas de vivienda y el resto va al RevenueRouter.

### Reclamos

Después de la entrega, o desde el primer día de una estadía, el comprador recupera dinero solo con un reclamo en CommerceDisputes. Necesita un árbitro.

- `holdOrder` pasa la orden a `DISPUTED` mientras el reclamo está abierto.
- `onDisputeResolved` la cierra con el monto a devolver: nada (`SETTLED`), todo (`REFUNDED`) o una parte (`CANCELLED`). El resto va al RevenueRouter.
- Un CommerceDisputes reemplazado conserva el rol para resolver las órdenes que retiene.

### Vistas

`getOrder`, `canClaim`, `canSettle`, `acceptedCurrency`, `pendingCurrency`, `usdc` (la moneda de inversión), `catalog`, `productResourceOrder`.

## Monedas

La comunidad aprueba las monedas que acepta su tienda (por ejemplo una stablecoin, un activo envuelto o su propio token). Cada oferta tiene precio en exactamente una de ellas; la moneda por defecto es la moneda de inversión, que siempre se acepta.

- `proposeCurrency(currency)` (restricted): si no se adeuda nada a ninguna cohorte, la moneda se acepta de inmediato. Mientras se adeude algo a alguna cohorte, abre en [InvestorApproval](InvestorApproval.md) una ventana de objeción de `CURRENCY_OBJECTION_WINDOW` (ParamController, 7 días por defecto, de 1 a 30 días) y emite `CurrencyProposed`.
- `acceptCurrency(currency)` (cualquiera, al terminar la ventana): la acepta salvo que una mayoría de alguna cohorte adeudada haya objetado. El silencio aprueba. Emite `CurrencyAccepted`; una moneda bloqueada se cierra como rechazada (`CurrencyRejected`) y necesita una nueva propuesta y una nueva ventana. Una moneda que ya está pendiente no puede proponerse de nuevo.
- `removeCurrency(currency)` (restricted): deja de aceptar una moneda (nunca la moneda de inversión); las órdenes abiertas se siguen liquidando.
- El RevenueRouter también debe admitir la moneda (`setSupportedToken`) antes de que se vendan ofertas en ella.

Las cohortes de inversores cobran solo de las ventas en la moneda de inversión. Las ventas en otras monedas van a trabajadores y tesorería. Los términos de inversión deben indicar que una comunidad podría mover sus ventas a otra moneda y reducir lo que recuperan los inversores.

## 🛡️ Características de Seguridad

- **La devolución más el monto enrutado siempre es igual al pago**, y una orden se cierra una sola vez.
- **Sin compra si no hay ruta**: nunca se toma dinero que luego no se pueda enviar al RevenueRouter.
- **Guardas de reentrada** en toda función que mueve dinero.
- **Pausa**: bloquea `purchase`, `cancelUndeliveredOrder`, `settleOrder`, `cancelFromProduct` y `onDisputeResolved`. Marcar una entrega, abrir un reclamo y los ajustes siguen disponibles. Una pausa no extiende ningún plazo.

## 🔗 Puntos de Integración

- **StoreCatalog**: el Marketplace tiene `STORE_CHECKOUT_CALLER_ROLE` (19) para tomar y devolver unidades.
- **RevenueRouter**: el Marketplace tiene `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (6) para enrutar cada venta, con el `projectId` de la oferta.
- **HousingManager**: el Marketplace tiene `HOUSING_MARKETPLACE_CALLER_ROLE` (14) para `consume` y `onOrderSettled`.
- **InvestorApproval**: el Marketplace tiene `INVESTOR_APPROVAL_OBJECTION_ROLE` (22) para abrir ventanas de objeción.
- **CommerceDisputes**: su `disputeReceiver` es el Marketplace.

Ver la [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md).

## 📡 Eventos

`OrderCreated`, `OrderFulfilled`, `OrderHeld`, `OrderSettled`, `OrderRefunded`, `OrderCancelled`, `CurrencyProposed`, `CurrencyAccepted`, `CurrencyRejected`, `CurrencyRemoved`, `RevenueRouterUpdated`, `InvestorApprovalSet`.
