# Contrato Marketplace

## 🎯 Propósito y Función

El Marketplace es la **tienda propia de la comunidad**, no un mercado abierto de terceros. Se despliega un Marketplace por comunidad (constructor `(manager, commerceDisputes, revenueRouter, communityId)`, `communityId` es inmutable).

- **Las ofertas las crea la comunidad**: `createOffer` es `restricted`, así que es una propuesta de gobernanza en modo Governance-managed o una llamada directa del admin en modo Admin-managed. No hay vendedores externos ni comisión de vendedor.
- **Un solo token de pago**: el token comunitario, que siempre está respaldado 1:1 por una stablecoin (ver [CommunityToken](CommunityToken.md)). No hay vía de listado en stablecoin ni descuento de precio.
- **Cada venta va completa a la cascada del RevenueRouter** (trabajadores, tesorería, inversionistas; ver [RevenueRouter](RevenueRouter.md)). El campo `seller` de la oferta es un **operador**: la dirección que marca una orden como cumplida. El operador nunca cobra.
- **El escrow vive en el Marketplace**: el pago se retiene hasta que la orden se liquida, se reembolsa o se cancela.

Estado: implementado (código: `contracts/modules/Marketplace.sol`).

## 🏗️ Estructuras de Datos

```solidity
enum OfferKind { GENERIC, HOUSING }

enum OrderStatus { NONE, ESCROWED, FULFILLED, DISPUTED, SETTLED, REFUNDED, CANCELLED }

enum FeePayer { BUYER, COMMUNITY, SPLIT }   // quién financia la tarifa nativa de arbitraje

struct RefundPolicy {
    uint16 refundBps;          // 0 = sin remedio de política
    FeePayer feePayer;
    uint16 buyerFeeShareBps;   // parte de la tarifa a cargo del comprador cuando feePayer == SPLIT
}

struct Offer {
    uint256 offerId;
    uint256 communityId;
    address seller;            // OPERADOR: cumple órdenes, nunca cobra
    OfferKind kind;
    address productContract;   // adaptador ModuleProduct (0 para GENERIC), p. ej. HousingManager
    uint256 productId;         // id propio del módulo (unitId para HOUSING)
    uint256 basePrice;         // unidades de token comunitario (1:1 con las unidades de la stablecoin de respaldo)
    bool active;
    uint256 cohortTag;         // 0 = todas las cohortes, si no la cohorte con primer derecho sobre el pool de inversionistas
    string metadataURI;
}

struct Order {
    uint256 orderId;
    uint256 offerId;
    address buyer;
    address paymentToken;      // siempre el token comunitario
    uint256 amount;            // monto en escrow
    OrderStatus status;
    uint64 createdAt;
    uint64 fulfilledAt;        // 0 hasta que se cumple
    uint256 resourceId;        // recurso del módulo (reservationId para HOUSING)
    uint256 disputeId;         // id en CommerceDisputes, 0 si no hay
}
```

`DISPUTE_WINDOW` es de 3 días. La política de reembolso de una oferta se copia a `orderPolicies[orderId]` al crear la orden, por lo que los cambios posteriores de política nunca alteran órdenes ya pagadas.

## ⚙️ Funciones Clave

### Ofertas (restringidas: gobernanza, o el admin en modo Admin-managed)

| Función | Notas |
| --- | --- |
| `createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI)` | Requiere que la comunidad esté activa (`CommunityNotActive`), un `operator` distinto de cero, `productContract != 0` para `HOUSING` y `== 0` para `GENERIC`. No se puede llamar en pausa. |
| `updateOffer(offerId, active, basePrice)` | Retira una oferta (`active = false`) o cambia su precio (`basePrice = 0` conserva el precio actual). El operador no puede llamarla. No hay categorías. |
| `setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)` | Remedio por oferta; ambos valores en bps deben ser como máximo 10000. |
| `setCommunityActive`, `setCommunityToken`, `setCommerceDisputes`, `setRevenueRouter` | Cableado del módulo. |
| `pause()` / `unpause()` | Interruptor de emergencia, ver abajo. |

Para ofertas `HOUSING` el precio viene de `HousingManager.quote` (precio por noche de la unidad por noches); `basePrice` se ignora. Un precio cero se rechaza.

### Compra (abierta a cualquier wallet)

- `purchase(offerId, params)`: toma el precio exacto en tokens comunitarios hacia el escrow y crea la orden (`ESCROWED`). Para `HOUSING`, `params` es `abi.encode(uint64 checkIn, uint64 checkOut)` y el Marketplace llama a `HousingManager.consume`.
- `purchaseWithBacking(offerId, params, maxBackingAmount)`: acuñar y pagar en una sola llamada. El comprador aprueba una vez la stablecoin de respaldo (USDC) al Marketplace; el Marketplace toma el precio exacto, acuña tokens comunitarios 1:1 hacia su propio escrow mediante el `CommunityToken.mint` público y crea la orden. `maxBackingAmount` es una protección de deslizamiento (`PriceAboveMax`). Emite `OrderBackingMinted`. Los reembolsos se pagan en tokens comunitarios.
- Ambas revierten cuando la comunidad está inactiva, la oferta no está activa, no hay token comunitario configurado (`CommunityTokenNotSet`) o el RevenueRouter no admite el token comunitario (`RoutingUnavailable`): nunca se crea un escrow que luego no pueda enrutarse.

### Cumplimiento y liquidación

- `markOrderFulfilled(orderId)`: solo el operador de la oferta, `ESCROWED -> FULFILLED`, inicia la ventana de disputa.
- `fulfillFromProduct(resourceId)`: solo el módulo de producto de la propia oferta, para su propio recurso (HousingManager lo llama en el check-out del huésped). Misma transición.
- `settleOrder(orderId)`: **sin permisos** una vez pasado `fulfilledAt + 3 days` (`DisputeWindowActive` antes). El monto completo se enruta al RevenueRouter (`OrderSettled`) y se notifica al módulo de producto (`OUTCOME_PAID`). No hay un keeper automático: alguien debe llamarla. Puede hacerlo una interfaz, un script o cualquier wallet.
- No hay una vía de vencimiento para una orden que nunca se cumple: si el operador o el huésped no completa el paso, el escrow permanece hasta que ocurra una llamada de cumplimiento.

### Política de reembolso y cancelación

- `claimPolicyRefund(orderId)`: el comprador, sobre una orden `FULFILLED` dentro de la ventana de disputa y sin disputa abierta, toma el remedio de la política de la oferta sin disputa. `amount * refundBps / 10000` vuelve al comprador y el resto se enruta al RevenueRouter. Un reembolso total termina en `REFUNDED`, uno parcial en `CANCELLED` (`OrderCancelled`). Revierte `NoRefundPolicy` cuando `refundBps` es 0.
- `cancelFromProduct(resourceId, refundBps)`: solo el módulo de producto de la propia oferta (HousingManager al cancelar el huésped). Pasa una orden `ESCROWED` a `CANCELLED`, devuelve `refundBps` del escrow al comprador y enruta el resto al RevenueRouter; emite `OrderCancelled(orderId, refundAmount, retainedAmount, paymentToken) (el cuarto campo se llama `sellerAmount` en el ABI; es la parte enrutada al RevenueRouter, no un pago al operador)`. Una orden genérica no tiene cancelación iniciada por el comprador antes del cumplimiento.

### Disputas

Una disputa necesita un **árbitro externo opcional** conectado a [CommerceDisputes](CommerceDisputes.md). Las disputas de comercio nunca las juzgan jurados de la comunidad, porque la comunidad es la vendedora.

- `openOrderDispute(orderId, evidenceURI)` (payable): solo el comprador, orden `FULFILLED` dentro de la ventana, una disputa por orden. Revierte `NoArbitrator` si no hay árbitro. La tarifa nativa de arbitraje se financia según la política de la orden (`BUYER` paga todo, `COMMUNITY` paga desde el saldo de CommerceDisputes, `SPLIT` cobra la parte del comprador); `FeeUnderpaid` si el comprador envía de menos, y el exceso se devuelve.
- `onDisputeResolved(disputeId, outcome)` (solo CommerceDisputes) aplica el resultado:

| Resultado | Significado | Efecto |
| --- | --- | --- |
| `1` | REFUND_BUYER | El escrow completo vuelve al comprador, orden `REFUNDED` (`OrderRefunded`). |
| `2` | PAY_SELLER (la comunidad) | El monto completo se enruta al RevenueRouter, orden `SETTLED` (`OrderSettled`). |
| `3` | POLICY (el árbitro se negó a fallar) | Se aplica la política de la orden: `refundBps` al comprador, el resto enrutado; con 0 bps cobra la comunidad. |

- `onDisputeCancelled(disputeId)` (solo CommerceDisputes): cuando la gobernanza cancela una disputa, la orden vuelve a `FULFILLED` con una ventana de disputa nueva, de modo que pueda liquidarse o disputarse una vez más.

Sin árbitro, la política de reembolso es el único remedio.

### Vistas

`getOffer`, `getOrder`, `canOpenDispute`, `canSettle`, `communityTokens`, `communityActive`.

## 🛡️ Características de Seguridad

- **Enrutamiento con cierre seguro**: las compras revierten salvo que el RevenueRouter admita el token comunitario.
- **Sin vendedor que cobre**: ninguna ruta de código transfiere lo recaudado al operador; la liquidación, los remanentes de política y las cancelaciones pasan por `RevenueRouter.routeRevenue(token, amount, cohortTag)`.
- **Guardas de reentrada** en compra, liquidación, reembolsos y callbacks de disputa; los callbacks solo vienen de la dirección configurada de CommerceDisputes; los callbacks de producto solo del módulo de producto de la oferta.
- **Pausa (SHI-284)**: `pause()` bloquea `createOffer`, `purchase`, `purchaseWithBacking`, `settleOrder`, `claimPolicyRefund`, `cancelFromProduct` y `onDisputeResolved`. `markOrderFulfilled`, `fulfillFromProduct`, `openOrderDispute`, `onDisputeCancelled` y los setters de administración siguen disponibles. `pause` y `unpause` son `restricted` (ADMIN: gobernanza, o el admin en modo Admin-managed).

## 🔗 Puntos de Integración

- **CommunityToken**: token de pago y respaldo para acuñar y pagar.
- **RevenueRouter**: recibe cada venta; el `cohortTag` de la oferta se transmite para que esa cohorte tenga el primer derecho sobre la parte del pool de inversionistas (0 = todas las cohortes).
- **CommerceDisputes**: creación de disputas y callbacks de resolución.
- **HousingManager**: implementa `IModuleProduct` (`quote`, `consume`, `onOrderSettled`). Ver [HousingManager](HousingManager.md).
- **Roles de AccessManager**: el Marketplace tiene `COMMERCE_DISPUTES_CALLER_ROLE` (para abrir disputas) y `HOUSING_MARKETPLACE_CALLER_ROLE` (para llamar los callbacks de housing). Los setters restringidos y las funciones de ofertas son ADMIN (ver [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md)).
- **Despliegue**: `BootstrapCoordinator` activa el Marketplace y fija el token comunitario. `scripts/hardhat/community-deploy-lib.ts` además cablea `CommerceDisputes.setDisputeReceiver(marketplace)`.

> **Wizard de despliegue:** el wizard de despliegue del Manager llama a `setDisputeReceiver(marketplace)` en `CommerceDisputes` cuando el receptor aún no es el Marketplace, y fija un árbitro solo si el admin lo indica (`apps/web/lib/deploy/factory-step-executor.ts`).

> **Manager:** los paneles de comercio usan el modelo de storefront: campo operador, pago en token de la comunidad, política de reembolso y checkout de acuñar y pagar en una sola transacción (`purchaseWithBacking`, una aprobación de USDC si hace falta).

## 📡 Eventos

`OfferCreated`, `OfferUpdated`, `RefundPolicyUpdated`, `OrderCreated`, `OrderBackingMinted`, `OrderFulfilled`, `OrderDisputeOpened`, `OrderDisputeCancelled`, `OrderDisputeResolved`, `OrderSettled`, `OrderRefunded`, `OrderCancelled`.
