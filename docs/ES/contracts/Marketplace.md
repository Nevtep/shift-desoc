# Contrato Marketplace

## 🎯 Propósito y Función

El Marketplace es la **tienda propia de la comunidad**, no un mercado abierto de terceros. Se despliega un Marketplace por comunidad (constructor `(manager, commerceDisputes, revenueRouter, communityId)`, `communityId` es inmutable).

- **Las ofertas las crea la comunidad**: `createOffer` es `restricted`, así que es una propuesta de gobernanza en modo Governance-managed o una llamada directa del admin en modo Admin-managed. No hay vendedores externos ni comisión de vendedor.
- **Monedas aceptadas**: cada oferta tiene precio en una moneda que acepta la comunidad. La moneda por defecto es la **moneda de inversión** de la comunidad (el único token en que invierten las cohortes, fijado en el despliegue). El mismo producto puede ofrecerse en varias monedas. Las cohortes de inversores cobran solo de las ventas en la moneda de inversión; no hay swap. Las ofertas de vivienda usan siempre la moneda de inversión, porque el módulo de vivienda cotiza sus precios en ella. Ver [Monedas](#monedas).
- **Cada venta va completa al RevenueRouter** (primero los inversionistas, luego trabajadores y tesorería; ver [RevenueRouter](RevenueRouter.md)). El campo `seller` de la oferta es un **operador**: la dirección que marca una orden como cumplida. El operador nunca cobra.
- **El escrow vive en el Marketplace**: el pago se retiene hasta que la orden se liquida, se reembolsa o se cancela.

Estado: implementado (código: `contracts/modules/Marketplace.sol`).

## 🏗️ Estructuras de Datos

```solidity
enum OfferKind { GENERIC, HOUSING }

enum OrderStatus { NONE, ESCROWED, FULFILLED, DISPUTED, SETTLED, REFUNDED, CANCELLED }

enum FeePayer { BUYER, COMMUNITY, SPLIT }   // quién financia la tarifa nativa de arbitraje

struct Offer {
    uint256 offerId;
    uint256 communityId;
    address seller;            // OPERADOR: cumple órdenes, nunca cobra
    OfferKind kind;
    address productContract;   // adaptador ModuleProduct (0 para GENERIC), p. ej. HousingManager
    uint256 productId;         // id propio del módulo (unitId para HOUSING)
    uint256 basePrice;         // unidades de la moneda de la oferta
    bool active;
    uint256 projectId;         // proyecto de ProjectFactory (0 = ninguno): sus ventas pagan también a las cohortes de ese proyecto
    address currency;          // moneda aceptada (0 = la moneda de inversión)
    string metadataURI;
}

struct Order {
    uint256 orderId;
    uint256 offerId;
    address buyer;
    address currency;          // tomada de la oferta al crear la orden
    uint256 amount;            // monto en escrow
    OrderStatus status;
    uint64 createdAt;
    uint64 fulfilledAt;        // 0 hasta que se cumple
    uint256 resourceId;        // recurso del módulo (reservationId para HOUSING)
    uint256 disputeId;         // id en CommerceDisputes, 0 si no hay
}
```

`DISPUTE_WINDOW` es de 3 días.

## ⚙️ Funciones Clave

### Ofertas (restringidas: gobernanza, o el admin en modo Admin-managed)

| Función | Notas |
| --- | --- |
| `createOffer(kind, productContract, productId, basePrice, projectId, currency, operator, metadataURI)` | Requiere que la comunidad esté activa (`CommunityNotActive`), un `operator` distinto de cero, `productContract != 0` para `HOUSING` y `== 0` para `GENERIC`. No se puede llamar en pausa. |
| `updateOffer(offerId, active, basePrice)` | Retira una oferta (`active = false`) o cambia su precio (`basePrice = 0` conserva el precio actual). El operador no puede llamarla. No hay categorías. |
| `setCommunityActive`, `setCommerceDisputes` | Cableado del módulo. |
| `setRevenueRouter(router)` | El Marketplace guarda su propia dirección de router. Una vez fijada, cambiarla consulta a [InvestorApproval](InvestorApproval.md): mientras se adeude algo a alguna cohorte, cada cohorte adeudada debe aprobar esa dirección exacta (si no, `InvestorApprovalRequired`). |
| `setInvestorApproval(address)` | Se fija una vez, en el despliegue. |
| `proposeCurrency`, `removeCurrency` | Monedas aceptadas, ver [Monedas](#monedas). |
| `pause()` / `unpause()` | Interruptor de emergencia, ver abajo. |

Para ofertas `HOUSING` el precio viene de `HousingManager.quote` (precio por noche de la unidad por noches); `basePrice` se ignora. Un precio cero se rechaza.

### Compra (abierta a cualquier wallet)

- `purchase(offerId, params, maxPrice)`: toma el precio exacto, en la moneda de la oferta, hacia el escrow y crea la orden (`ESCROWED`). `maxPrice` es una protección de deslizamiento (`PriceAboveMax`). Para `HOUSING`, `params` es `abi.encode(uint64 checkIn, uint64 checkOut)` y el Marketplace llama a `HousingManager.consume`.
- Revierte cuando la comunidad está inactiva, la oferta no está activa, la moneda de la oferta no está aceptada (`CurrencyNotAccepted`) o el RevenueRouter no la admite (`RoutingUnavailable`): nunca se crea un escrow que luego no pueda enrutarse. Los reembolsos se pagan en la moneda de la orden.

### Cumplimiento y liquidación

- `markOrderFulfilled(orderId)`: solo el operador de la oferta, `ESCROWED -> FULFILLED`, inicia la ventana de disputa.
- `fulfillFromProduct(resourceId)`: solo el módulo de producto de la propia oferta, para su propio recurso (HousingManager lo llama en el check-out del huésped). Misma transición.
- `settleOrder(orderId)`: **sin permisos** una vez pasado `fulfilledAt + 3 days` (`DisputeWindowActive` antes). El monto completo se enruta al RevenueRouter (`OrderSettled`) y se notifica al módulo de producto (`OUTCOME_PAID`). No hay un keeper automático: alguien debe llamarla. Puede hacerlo una interfaz, un script o cualquier wallet.
- No hay una vía de vencimiento para una orden que nunca se cumple: si el operador o el huésped no completa el paso, el escrow permanece hasta que ocurra una llamada de cumplimiento.

### Cancelación

- `cancelFromProduct(resourceId, refundBps)`: solo el módulo de producto de la propia oferta (HousingManager al cancelar el huésped). Pasa una orden `ESCROWED` a `CANCELLED`, devuelve `refundBps` del escrow al comprador y enruta el resto al RevenueRouter; emite `OrderCancelled(orderId, refundAmount, sellerAmount, paymentToken)` (el tercer campo se llama `sellerAmount` en el ABI; es la parte enrutada al RevenueRouter, no un pago al operador). Una orden genérica no tiene cancelación iniciada por el comprador antes del cumplimiento.

### Disputas

Una disputa necesita un **árbitro externo opcional** conectado a [CommerceDisputes](CommerceDisputes.md). Las disputas de comercio nunca las juzgan jurados de la comunidad, porque la comunidad es la vendedora.

- `openOrderDispute(orderId, evidenceURI)` (payable): solo el comprador, orden `FULFILLED` dentro de la ventana, una disputa por orden. Revierte `NoArbitrator` si no hay árbitro. La tarifa nativa de arbitraje se financia según la política de la orden (`BUYER` paga todo, `COMMUNITY` paga desde el saldo de CommerceDisputes, `SPLIT` cobra la parte del comprador); `FeeUnderpaid` si el comprador envía de menos, y el exceso se devuelve.
- `onDisputeResolved(disputeId, outcome)` (solo CommerceDisputes) aplica el resultado:

| Resultado | Significado | Efecto |
| --- | --- | --- |
| `1` | REFUND_BUYER | El escrow completo vuelve al comprador, orden `REFUNDED` (`OrderRefunded`). |
| `2` | PAY_SELLER (la comunidad) | El monto completo se enruta al RevenueRouter, orden `SETTLED` (`OrderSettled`). |

- `onDisputeCancelled(disputeId)` (solo CommerceDisputes): cuando la gobernanza cancela una disputa, la orden vuelve a `FULFILLED` con una ventana de disputa nueva, de modo que pueda liquidarse o disputarse una vez más.

Sin árbitro, una orden entregada no se puede reembolsar.

### Vistas

`getOffer`, `getOrder`, `canOpenDispute`, `canSettle`, `communityActive`, `acceptedCurrency`, `pendingCurrency`.

## Monedas

La comunidad aprueba las monedas que acepta su tienda (por ejemplo una stablecoin, un activo envuelto o su propio token). Cada oferta tiene precio en exactamente una de ellas; la moneda por defecto es la moneda de inversión, que siempre se acepta.

- `proposeCurrency(currency)` (restricted): si no se adeuda nada a ninguna cohorte, la moneda se acepta de inmediato. Mientras se adeude algo a alguna cohorte, abre en [InvestorApproval](InvestorApproval.md) una ventana de objeción de `CURRENCY_OBJECTION_WINDOW` (ParamController, 7 días por defecto, de 1 a 30 días) y emite `CurrencyProposed`.
- `acceptCurrency(currency)` (cualquiera, al terminar la ventana): la acepta salvo que una mayoría de alguna cohorte adeudada haya objetado. El silencio aprueba. Emite `CurrencyAccepted`; una moneda bloqueada se cierra como rechazada (`CurrencyRejected`) y necesita una nueva propuesta y una nueva ventana. Una moneda que ya está pendiente no puede proponerse de nuevo.
- `removeCurrency(currency)` (restricted): deja de aceptar una moneda (nunca la moneda de inversión); las órdenes abiertas se siguen liquidando.
- El RevenueRouter también debe admitir la moneda (`setSupportedToken`) antes de que se vendan ofertas en ella.

Las cohortes de inversores cobran solo de las ventas en la moneda de inversión. Las ventas en otras monedas van a trabajadores y tesorería. Los términos de inversión deben indicar que una comunidad podría mover sus ventas a otra moneda y reducir lo que recuperan los inversores.

## 🛡️ Características de Seguridad

- **Enrutamiento con cierre seguro**: las compras revierten salvo que la moneda de la oferta esté aceptada (`CurrencyNotAccepted`) y el RevenueRouter la admita (`RoutingUnavailable`).
- **Sin vendedor que cobre**: ninguna ruta de código transfiere lo recaudado al operador; la liquidación, las cancelaciones pasan por `RevenueRouter.routeRevenue(currency, amount, projectId)`.
- **Guardas de reentrada** en compra, liquidación, reembolsos y callbacks de disputa; los callbacks solo vienen de la dirección configurada de CommerceDisputes; los callbacks de producto solo del módulo de producto de la oferta.
- **Pausa (SHI-284)**: `pause()` bloquea `createOffer`, `purchase`, `settleOrder`, `cancelFromProduct` y `onDisputeResolved`. `markOrderFulfilled`, `fulfillFromProduct`, `openOrderDispute`, `onDisputeCancelled` y los setters de administración siguen disponibles. `pause` y `unpause` son `restricted` (ADMIN: gobernanza, o el admin en modo Admin-managed).

## 🔗 Puntos de Integración

- **RevenueRouter**: recibe cada venta en la moneda de la orden; el `projectId` de la oferta se transmite para que la venta pague también a las cohortes de ese proyecto (0 = solo cohortes generales).
- **InvestorApproval**: aprueba los reemplazos del router y cuenta las objeciones a nuevas monedas.
- **CommerceDisputes**: creación de disputas y callbacks de resolución.
- **HousingManager**: implementa `IModuleProduct` (`quote`, `consume`, `onOrderSettled`). Ver [HousingManager](HousingManager.md).
- **Roles de AccessManager**: el Marketplace tiene `COMMERCE_DISPUTES_CALLER_ROLE` (para abrir disputas) y `HOUSING_MARKETPLACE_CALLER_ROLE` (para llamar los callbacks de housing). Los setters restringidos y las funciones de ofertas son ADMIN (ver [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md)).
- **Despliegue**: `BootstrapCoordinator` activa el Marketplace. El despliegue fija una vez la dirección de InvestorApproval y otorga al Marketplace `INVESTOR_APPROVAL_OBJECTION_ROLE` (22). `scripts/hardhat/community-deploy-lib.ts` además cablea `CommerceDisputes.setDisputeReceiver(marketplace)`.

> **Wizard de despliegue:** el wizard de despliegue del Manager llama a `setDisputeReceiver(marketplace)` en `CommerceDisputes` cuando el receptor aún no es el Marketplace, y fija un árbitro solo si el admin lo indica (`apps/web/lib/deploy/factory-step-executor.ts`).

> **Manager:** los paneles de comercio usan el modelo de storefront: campo operador y pago en la moneda de la oferta.

## 📡 Eventos

`OfferCreated`, `OfferUpdated`, `OrderCreated`, `CurrencyProposed`, `CurrencyAccepted`, `CurrencyRemoved`, `RevenueRouterUpdated`, `InvestorApprovalSet`, `OrderFulfilled`, `OrderDisputeOpened`, `OrderDisputeCancelled`, `OrderDisputeResolved`, `OrderSettled`, `OrderRefunded`, `OrderCancelled`.
