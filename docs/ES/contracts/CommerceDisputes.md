# Contrato CommerceDisputes

## 🎯 Propósito y Función

**CommerceDisputes** gestiona el reclamo de un comprador sobre una orden de la tienda de la comunidad (las reservas de vivienda también son órdenes de la tienda). Es independiente de [Engagements](Engagements.md), que verifica el trabajo.

El comprador indica cuánto quiere recuperar. La comunidad responde, y un árbitro externo decide solo si las dos partes no se ponen de acuerdo. Los jurados de la comunidad nunca juzgan un reclamo: la comunidad es la vendedora, por lo que no puede ser también la jueza.

- **El árbitro es opcional.** La autoridad fija uno con `setArbitrator`. Debe implementar `IArbitratorV2` (al estilo ERC-792). Ningún proveedor está incluido en el contrato.
- **Sin árbitro no se puede reclamar ninguna orden.** El comprador no tiene entonces remedio después de la entrega, y la tienda lo avisa antes de la compra. La devolución de una orden que nadie entregó no necesita árbitro; ver [Marketplace](Marketplace.md).
- **El dinero permanece en el Marketplace** hasta que el reclamo se cierra. Este contrato solo guarda moneda nativa para pagar el arbitraje.

Se despliega un CommerceDisputes por comunidad (constructor `(manager, _communityId, _permissions, _paramController)`). Código: `contracts/modules/CommerceDisputes.sol`.

## Cómo Funciona un Reclamo

```mermaid
sequenceDiagram
    participant B as Comprador
    participant CD as CommerceDisputes
    participant M as Marketplace
    participant C as Comunidad
    participant A as Árbitro

    B->>CD: claimOrder(orderId, amount, evidenceURI)
    CD->>M: holdOrder(orderId)
    alt La comunidad acepta
        C->>CD: acceptClaim
    else La comunidad ofrece menos
        C->>CD: offerClaim
        B->>CD: acceptClaimOffer, o rejectClaimOffer con la tarifa
    else La comunidad no está de acuerdo
        C->>CD: sendClaimToJury con la tarifa
    end
    opt Enviado al árbitro
        A->>CD: rule(disputeId, ruling)
    end
    CD->>M: onDisputeResolved(orderId, refundAmount)
```

1. El comprador reclama todo o parte del pago, con evidencia, dentro de la ventana de reclamo. Una orden tiene **un solo reclamo**.
2. La comunidad tiene `STORE_CLAIM_ANSWER_PERIOD` para responder: 3 días por defecto, de 1 a 30 días. Acepta, ofrece un monto menor o envía el reclamo al árbitro.
3. Después de una oferta, el comprador tiene el mismo tiempo para aceptarla o para enviar el reclamo al árbitro.
4. Si una parte no responde, cualquiera cierra el reclamo con `closeExpiredClaim`. Una comunidad que no responde paga el reclamo. Un comprador que no responde toma la oferta.

### Quién paga al árbitro

Quien envía el reclamo al árbitro paga la tarifa completa, en la moneda nativa de la red.

- La comunidad paga con el valor que envía y, si no alcanza, con el saldo de este contrato.
- El comprador paga la tarifa completa en la misma transacción (si no, `FeeUnderpaid`).
- El excedente vuelve a quien envía.

## Fallos

El árbitro elige uno de los dos montos y nunca otro.

| Fallo | Resultado | Devolución al comprador |
| --- | --- | --- |
| `1` | `REFUND_BUYER` | El monto reclamado |
| `2` | `PAY_SELLER` | La oferta de la comunidad, o nada si no hubo |
| Cualquier otro | `REFUSED` | La oferta de la comunidad, o el monto reclamado si no hubo |

`rule` acepta solo al árbitro con el que se creó la disputa (`NotArbitrator`, `DisputeNotFound`), y nunca falla por un fallo desconocido. Las apelaciones, si las hay, ocurren dentro del tribunal externo.

### Si el árbitro no falla

- `finalizeDispute(disputeId, outcome)`: decide la autoridad, solo después de `ARBITRATION_TIMEOUT`, 90 días desde la disputa (`ArbitrationInProgress` antes).
- `cancelDispute(disputeId)`: la autoridad cancela la disputa. El reclamo se abre de nuevo, con un plazo nuevo para la parte que debía responder.

## ⚙️ Funciones Clave

| Función | Quién puede llamarla |
| --- | --- |
| `claimOrder(orderId, amount, evidenceURI)` | El comprador |
| `acceptClaim(orderId, positionTokenId)`, `offerClaim(orderId, offer, positionTokenId)`, `sendClaimToJury(orderId, evidenceURI, positionTokenId)` | La posición o credencial elegida en [SBTPermissions](SBTPermissions.md), o la autoridad. Nunca el comprador de la orden |
| `acceptClaimOffer(orderId)`, `rejectClaimOffer(orderId, evidenceURI)` | El comprador |
| `closeExpiredClaim(orderId)` | Cualquiera, después del plazo |
| `rule(arbitratorDisputeId, ruling)` | El árbitro de la disputa |
| `submitEvidence(disputeId, evidenceURI)` | El comprador, quien entregó la orden y quien respondió por la comunidad |
| `submitCommunityEvidence(disputeId, evidenceURI)` | `ADMIN` |
| `finalizeDispute(disputeId, outcome)`, `cancelDispute(disputeId)` | `ADMIN` |
| `fundArbitration()` | Cualquiera. Agrega moneda nativa para las tarifas de la comunidad |
| `withdrawNative(to, amount)` | `ADMIN` |
| `setArbitrator(newArbitrator, extraData)`, `setDisputeTemplate(templateId, templateUri)`, `setDisputeReceiver(receiver)` | `ADMIN` |
| `pause()`, `unpause()` | `ADMIN` |
| `getClaim`, `getDispute`, `hasActiveDispute`, `arbitrationCost`, `openClaims` | Vistas |

### Ajustes

- `setArbitrator`: la dirección cero desactiva los reclamos. Las disputas ya abiertas conservan su árbitro. `extraData` es propio del árbitro, por ejemplo la corte y el número de jurados. La duración habitual depende de esa corte, por lo que conviene elegir una con períodos cortos. Con Kleros, algunas cortes resuelven en cerca de una semana, y la general puede tardar varias semanas con apelaciones.
- `setDisputeReceiver`: el Marketplace. No puede cambiar mientras haya reclamos abiertos (`OpenClaims`), porque su dinero está en el actual.
- `setDisputeTemplate`: el texto que el árbitro muestra a sus jurados.

## 🛡️ Características de Seguridad

- Nadie responde su propio reclamo (`OwnClaim`).
- El comprador no puede reclamar más de lo que pagó la orden.
- **Pausa**: bloquea `rule`, `finalizeDispute` y `cancelDispute`. Los reclamos y las respuestas siguen disponibles. Un fallo enviado durante una pausa no se aplica, y que se envíe de nuevo depende del árbitro. La pausa del Marketplace también impide que se cierre un reclamo.

## 🔗 Integración y Despliegue

- **Roles**: este contrato tiene dos roles del Marketplace: `COMMERCE_DISPUTES_HOLDER_ROLE` (13) para `holdOrder` y `COMMERCE_DISPUTES_RESOLVER_ROLE` (20) para `onDisputeResolved`. Cuando se reemplaza, el anterior pierde el rol 13 y conserva el rol 20 hasta que se cierren sus reclamos. Ver la [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md).
- **Scripts de despliegue**: fijan el Marketplace como `disputeReceiver`. Fijan un árbitro cuando `COMMERCE_ARBITRATOR` tiene una dirección, con `extraData` vacío.
- **Wizard de despliegue del Manager**: fija un árbitro solo si el admin indica uno.
- **Después**: la autoridad lo fija o lo cambia con `setArbitrator`.

```typescript
// La autoridad conecta un árbitro y aporta las tarifas que pueda pagar la comunidad
await commerceDisputes.setDisputeTemplate(templateId, "ipfs://<dispute-template>");
await commerceDisputes.setArbitrator(arbitratorAddress, extraData);
await commerceDisputes.fundArbitration({ value: parseEther("0.05") });

// El comprador reclama parte de una orden y luego rechaza la oferta de la comunidad
await commerceDisputes.claimOrder(orderId, amount, "ipfs://<evidence>");
await commerceDisputes.rejectClaimOffer(orderId, "ipfs://<evidence>", {
  value: await commerceDisputes.arbitrationCost(),
});
```

## 📡 Eventos

- Reclamos: `OrderClaimed`, `OrderClaimOffered`, `OrderClaimClosed`, `OrderDisputeCancelled`.
- Disputas: `DisputeOpened`, `DisputeResolved`, `DisputeCancelled`, y los estándar `DisputeRequest`, `Dispute`, `Ruling`, `Evidence` y `MetaEvidence`.
- Ajustes y fondos: `DisputeReceiverUpdated`, `ArbitratorUpdated`, `DisputeTemplateUpdated`, `ArbitrationFunded`, `NativeWithdrawn`.

El indexador no proyecta los eventos de ajustes y fondos, ni `Dispute`. El árbitro actual se lee del contrato.
