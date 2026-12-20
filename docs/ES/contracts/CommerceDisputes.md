# Contrato CommerceDisputes

## 🎯 Propósito y Función

**CommerceDisputes** gestiona las disputas entre un comprador y la comunidad sobre una orden del Marketplace (las reservas de housing también son órdenes del Marketplace). Se despliega una vez por comunidad (constructor `(manager, communityId)`, `communityId` es inmutable) y es independiente de [Engagements](Engagements.md), que verifica el trabajo.

Las disputas de comercio **no las juzgan jurados de la comunidad**: la comunidad es la vendedora, por lo que no puede ser también la jueza. El contrato ofrece en cambio dos capas:

1. **Cancelación antes de la entrega**: es la única devolución que el comprador toma por su cuenta. Después de la entrega solo existe el reclamo, y requiere un árbitro configurado. Ver [Marketplace](Marketplace.md).
2. **Árbitro externo opcional**: la gobernanza (o el admin en modo Admin-managed) conecta con `setArbitrator` un árbitro que implemente la interfaz `IArbitratorV2` al estilo ERC-792. Los fallos regresan mediante el callback `IArbitrableV2.rule` y la evidencia usa eventos ERC-1497. **Ningún proveedor está fijado**, integrado ni recomendado en el contrato. Las rondas de apelación, si las hay, viven dentro del tribunal externo; Shift no construye ninguna.

Sin árbitro no se puede abrir ninguna disputa y el comprador no tiene remedio después de la entrega; la tienda lo avisa antes de la compra.

Estado: implementado (código: `contracts/modules/CommerceDisputes.sol`). El jurado interno (`setJuryConfig`, `requestJury`, `drawJury`, `castVote`) fue eliminado.

## 🏗️ Estructuras de Datos

```solidity
enum DisputeType { MARKETPLACE_ORDER, HOUSING_RESERVATION }

enum DisputeOutcome { NONE, REFUND_BUYER, PAY_SELLER, REFUSED }

enum DisputeStatus { OPEN, RESOLVED, CANCELLED }

struct DisputeRecord {
    uint256 disputeId;
    DisputeType disputeType;
    uint256 relatedId;          // orderId para MARKETPLACE_ORDER
    address buyer;
    address seller;             // el operador de la oferta
    uint256 amount;             // monto en escrow en disputa
    string evidenceURI;
    DisputeOutcome outcome;
    DisputeStatus status;
    uint64 createdAt;
    uint64 resolvedAt;
    address arbitrator;         // árbitro usado PARA ESTA disputa
    uint256 arbitratorDisputeId;
}
```

Otro estado: `disputeReceiver` (el Marketplace), `arbitrator` y `arbitratorExtraData`, `disputeTemplateId` / `disputeTemplateUri`, `activeDisputeFor[type][relatedId]` (una disputa abierta por recurso), `ARBITRATION_TIMEOUT = 90 days`.

Hoy solo el Marketplace abre disputas (tiene el rol de llamador); `HousingManager` no es receptor de disputas. Una reserva de housing se disputa mediante su orden del Marketplace.

## ⚙️ Funciones Clave

### Abrir una disputa

```solidity
function openDispute(
    DisputeType disputeType,
    uint256 relatedId,
    address buyer,
    address seller,
    uint256 amount,
    string calldata evidenceURI
) external payable restricted nonReentrant returns (uint256 disputeId)
```

**No hay argumento `communityId`**: el contrato está acotado a su propia comunidad. Solo la cuenta con `COMMERCE_DISPUTES_CALLER_ROLE` (el Marketplace) puede llamarla; los compradores usan `Marketplace.openOrderDispute`. La función revierte `NoArbitrator` sin árbitro y `DisputeAlreadyExists` para un recurso que ya tiene una disputa abierta. Crea la disputa en el árbitro (`createDispute(2, extraData)`, dos opciones), emite `DisputeOpened`, `DisputeRequest`, `Dispute` y la primera `Evidence`, paga la tarifa de arbitraje primero con `msg.value` y luego con el saldo nativo del contrato, y devuelve al comprador cualquier exceso.

### Fallos

El árbitro llama a `rule(arbitratorDisputeId, ruling)` (el callback de `IArbitrableV2`; solo el árbitro con el que se creó la disputa, de lo contrario `NotArbitrator` / `DisputeNotFound`). Nunca revierte por un fallo fuera de rango:

| Fallo | Resultado | Efecto en el Marketplace |
| --- | --- | --- |
| `1` | `REFUND_BUYER` (código al receptor `1`) | Escrow completo de vuelta al comprador. |
| `2` | `PAY_SELLER` (código al receptor `2`) | Monto completo enrutado al RevenueRouter: cobra la comunidad, no un vendedor individual. |
| `0` u otro | `REFUSED` (el jurado no quiso fallar) | El comprador recibe la oferta de la comunidad si la hubo; si no, el monto reclamado. |

Cada resolución deja la disputa en `RESOLVED`, emite `DisputeResolved` y llama a `IDisputeReceiver.onDisputeResolved(disputeId, code)`. Los receptores deben implementar ambos callbacks de `IDisputeReceiver`: `onDisputeResolved` y `onDisputeCancelled`. Una disputa no puede resolverse mientras no haya receptor (`NoReceiver`).

### Salidas de emergencia de gobernanza (restringidas)

- `finalizeDispute(disputeId, outcome)`: solo después de `ARBITRATION_TIMEOUT` (90 días desde la creación) para no adelantarse al árbitro (`ArbitrationInProgress` antes). `outcome` no puede ser `NONE`.
- `cancelDispute(disputeId)`: cancela una disputa abierta y llama a `onDisputeCancelled`; el Marketplace devuelve la orden a `FULFILLED` con una ventana de disputa nueva.

### Evidencia (ERC-1497)

- `submitEvidence(disputeId, evidenceURI)`: el comprador o el operador, mientras la disputa está abierta.
- `submitCommunityEvidence(disputeId, evidenceURI)` (restringida): gobernanza/admin en nombre de la comunidad.
- `setDisputeTemplate(templateId, templateUri)` (restringida): plantilla usada en `DisputeRequest` y `MetaEvidence`.

### Configuración y fondeo (restringidas)

- `setDisputeReceiver(receiver)`: debe ser el Marketplace.
- `setArbitrator(arbitrator, extraData)`: `address(0)` desactiva el gancho. Las disputas ya abiertas conservan el árbitro con el que se crearon. `extraData` es propio del árbitro. El límite es una red de seguridad para un árbitro que nunca responde; la duración normal depende de la corte elegida en `extraData`, por lo que conviene elegir una con períodos cortos. Con Kleros, algunas cortes resuelven en cerca de una semana, y la general puede tardar varias semanas con apelaciones.
- `arbitrationCost()`: vista, costo nativo en el árbitro actual (revierte `NoArbitrator` si no hay).
- `fundArbitration()` y la función `receive` recargan el saldo nativo que paga la tarifa de arbitraje cuando la política de la oferta dice `COMMUNITY` o `SPLIT`. `withdrawNative(to, amount)` (restringida) retira saldo que no se necesita.

## 🛡️ Características de Seguridad

- `openDispute` está protegida por rol; `rule` solo se acepta del árbitro propio de la disputa.
- **Pausa (SHI-284)**: `pause()` bloquea `rule`, `finalizeDispute` y `cancelDispute`, así que no se aplica ningún resultado en pausa (una llamada `rule` hecha durante una pausa revierte, por lo que si el fallo se entrega de nuevo tras `unpause()` y cómo, depende del árbitro). Abrir disputas y enviar evidencia no se pausan. `pause` y `unpause` son `restricted` (ADMIN). La pausa del Marketplace también bloquea `onDisputeResolved`.
- Los fondos nunca quedan aquí: el escrow permanece en el Marketplace hasta que se aplica un resultado.
- La contabilidad de tarifas solo toca moneda nativa; el contrato nunca retiene los fondos de la orden del comprador.

## 🔗 Integración y Despliegue

- **Marketplace**: único que abre disputas y receptor de disputas.
- **Roles**: el Marketplace tiene `COMMERCE_DISPUTES_CALLER_ROLE`; todas las demás funciones indicadas son ADMIN (ver [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md)).
- **Despliegue**: `scripts/hardhat/community-deploy-lib.ts` llama a `setDisputeReceiver(marketplace)`. Ninguna vía de despliegue fija un árbitro: la gobernanza elige uno con `setArbitrator`.

> **Wizard de despliegue:** el wizard de despliegue del Manager llama a `setDisputeReceiver(marketplace)` cuando hace falta y a `setArbitrator` solo si el admin indica un árbitro; sin árbitro no hay reclamos.

> **Indexador:** el indexador proyecta `DisputeOpened`, `DisputeRequest`, `Ruling`, `Evidence`, `MetaEvidence`, `DisputeResolved` y `DisputeCancelled`; los eventos de jurado eliminados no se proyectan. `ArbitratorUpdated` no se proyecta (el árbitro actual se lee on-chain).

## 🎛️ Ejemplo de Configuración

```typescript
// La gobernanza o el admin cablea el módulo (funciones restringidas)
await commerceDisputes.setDisputeReceiver(marketplaceAddress);

// Opcional: conectar un árbitro al estilo ERC-792
await commerceDisputes.setDisputeTemplate(templateId, "ipfs://<dispute-template>");
await commerceDisputes.setArbitrator(arbitratorAddress, extraData);

// Opcional: fondear la tarifa de arbitraje para ofertas cuya política dice COMMUNITY o SPLIT
await commerceDisputes.fundArbitration({ value: parseEther("0.05") });

// Lado del comprador (mediante el Marketplace, payable con la parte de tarifa del comprador)
await marketplace.openOrderDispute(orderId, "ipfs://<evidence>", { value: fee });
```

## 🔍 Valor de Negocio

- **Los compradores** obtienen un fallo independiente cuando hay un tribunal configurado; sin él solo pueden cancelar antes de la entrega, y se les avisa antes de comprar.
- **La comunidad** queda protegida de juzgar su propio caso y mantiene un respaldo de gobernanza acotado (finalización por vencimiento, cancelación).
- **Neutralidad**: el gancho sigue el estándar de mercado en lugar de una interfaz propia, de modo que una comunidad puede cambiar de árbitro sin modificar el contrato.
