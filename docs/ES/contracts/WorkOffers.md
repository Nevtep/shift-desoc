# Contrato WorkOffers

WorkOffers paga **trabajo puntual desde una custodia**. La tesorería de la comunidad o un miembro publica una tarea con su pago, una persona la toma y entrega un compromiso normal, el jurado habitual lo verifica y el trabajador cobra. [Engagements](Engagements.md) verifica el trabajo; este contrato solo guarda el dinero y decide quién lo recibe.

## Propósito y función

- Quien publica una oferta la paga. El pago queda en este contrato desde ese momento.
- Una persona trabaja en cada oferta, con un plazo. Si no entrega a tiempo, la oferta se puede abrir de nuevo.
- Primero decide el jurado del compromiso. Después, la parte que perdió puede llevar el trabajo a un **árbitro externo**: el financiador tras una aprobación, el trabajador tras un rechazo.
- Si esa parte no hace nada, queda la decisión del jurado.
- El financiador por sí solo nunca puede quedarse con el trabajo y también con el dinero.

Se despliega un WorkOffers por comunidad. Se registra en [CommunityRegistry](CommunityRegistry.md) como módulo de extensión con la clave `keccak256("workOffers")`. Código: `contracts/modules/WorkOffers.sol`.

## Arquitectura principal

```solidity
constructor(address manager, uint256 _communityId, address _permissions, address _communityRegistry)

uint64  public constant ARBITRATION_TIMEOUT = 90 days;   // cuánto tiene el árbitro para fallar, desde la disputa

uint256 public immutable communityId;
ICommunityRegistry public immutable communityRegistry;   // fuente de los módulos y la tesorería actuales
ISBTPermissions public immutable permissions;            // quién gestiona las ofertas de la tesorería

address public arbitrator;                               // para las ofertas que se publiquen desde ahora; 0 = no se puede publicar
bytes   public arbitratorExtraData;

uint256 public lastOfferId;
mapping(address => uint256) public taskOf;               // la oferta que tiene cada trabajador, 0 = ninguna
mapping(uint256 => mapping(address => bool)) public cannotTakeAgain;
```

### Qué guarda una oferta

| Campo | Significado |
| --- | --- |
| `terms.funder`, `terms.fromTreasury` | Quién pagó, y si fue la tesorería de la comunidad |
| `terms.actionTypeId` | La ValuableAction que debe tener el compromiso entregado |
| `terms.currency`, `terms.amount` | El pago |
| `terms.deliveryPeriod` | Segundos para entregar, desde que se toma la tarea (1 a 365 días) |
| `terms.reviewPeriod` | Segundos para ir al árbitro, desde que empieza la revisión |
| `terms.engagements`, `terms.arbitrator`, `terms.arbitratorExtraData` | Los contratos que deciden sobre esta oferta |
| `terms.descriptionURI` | Enlace a la descripción de la tarea |
| `status` | Ver la vida de una oferta más abajo |
| `chosenWorker` | El único que puede tomarla; cero = cualquier miembro |
| `worker`, `deadline`, `engagementsBefore`, `engagementId` | Quién la tiene, hasta cuándo, el último id de compromiso cuando se tomó y el compromiso entregado |
| `approved`, `reviewEnds`, `disputedAt`, `disputeId` | Qué decidió finalmente el jurado, el fin de la revisión y la disputa |

## La vida de una oferta

```mermaid
stateDiagram-v2
    [*] --> OPEN: publish
    OPEN --> TAKEN: take
    OPEN --> REFUNDED: cancel
    TAKEN --> OPEN: giveBack, o reopen tras el plazo
    TAKEN --> REFUNDED: cancel tras el plazo
    TAKEN --> DELIVERED: deliver
    DELIVERED --> REVIEW: startReview, el jurado aprobó
    DELIVERED --> REJECTED: startReview, el jurado rechazó
    REVIEW --> PAID: accept, o settle tras la revisión
    REVIEW --> DISPUTED: object
    REJECTED --> DISPUTED: disputeRejection
    REJECTED --> OPEN: reopen tras la revisión
    REJECTED --> REFUNDED: cancel tras la revisión
    DISPUTED --> RULED_WORKER: rule a favor del trabajador
    DISPUTED --> RULED_FUNDER: rule a favor del financiador
    DISPUTED --> PAID: settle sin fallo, el jurado aprobó
    DISPUTED --> REFUNDED: settle sin fallo, el jurado rechazó
    RULED_WORKER --> PAID: settle
    RULED_FUNDER --> REFUNDED: settle
    PAID --> [*]
    REFUNDED --> [*]
```

1. **Publicar.** El financiador aprueba la moneda para WorkOffers y llama a `publish`. El contrato debe recibir exactamente el monto.
2. **Tomar.** Cualquier miembro puede tomar una oferta abierta. Si se eligió a un trabajador, solo esa dirección puede tomarla, sea miembro o no. El tiempo para entregar empieza en ese momento.
3. **Entregar.** El trabajador envía un compromiso en `Engagements` y lo vincula con `deliver` antes del plazo. Debe ser suyo, tener el tipo de acción de la oferta y haberse enviado después de tomar la tarea.
4. **Verificar.** Decide el jurado del compromiso. El trabajador puede apelar un rechazo como en cualquier compromiso.
5. **Revisar.** Cuando la decisión es definitiva (`Engagements.isFinal`), cualquiera llama a `startReview`. Empieza el período de revisión. Un rechazo porque el jurado nunca votó cuenta como rechazo.
6. **Cerrar.** El financiador acepta, termina el período de revisión o falla el árbitro. Entonces cualquiera puede llamar a `settle`.

### El árbitro

| Situación | Quién puede ir al árbitro | Si no hace nada |
| --- | --- | --- |
| El jurado aprobó (`REVIEW`) | El financiador, con `object` | Cualquiera liquida y el trabajador cobra |
| El jurado rechazó (`REJECTED`) | El trabajador, con `disputeRejection` | Cualquiera puede reabrir la oferta, y el financiador puede cancelarla |

Ambas requieren evidencia, deben llegar antes de `reviewEnds` y abren la disputa en la misma transacción. Quien llama paga el costo del arbitraje en moneda nativa; el excedente se devuelve.

| Fallo | Resultado |
| --- | --- |
| `1` | El trabajador cobra |
| `2` | El dinero se devuelve |
| Cualquier otro valor | Queda la decisión del jurado |
| Ninguno dentro de `ARBITRATION_TIMEOUT` | Queda la decisión del jurado, aunque después llegue un fallo |

`rule` solo registra el resultado. `settle` mueve el dinero. Un fallo a favor del financiador cierra la oferta; no se abre de nuevo.

`setArbitrator(arbitrator, extraData)` elige el árbitro. El límite es una red de seguridad para un árbitro que nunca responde; la duración normal depende de la corte elegida en `extraData`, por lo que conviene elegir una con períodos cortos. Con Kleros, algunas cortes resuelven en cerca de una semana, y la general puede tardar varias semanas con apelaciones.

## Funciones clave y lógica

| Función | Quién | Propósito |
| --- | --- | --- |
| `publish(actionTypeId, currency, amount, deliveryPeriod, chosenWorker, descriptionURI)` | La tesorería de la comunidad o un miembro; `whenNotPaused` | Publica la tarea y pone el pago en custodia. Devuelve el `offerId`. |
| `chooseWorker(offerId, worker, positionTokenId)` | Quien gestiona la oferta | Elige quién puede tomar una oferta abierta (cero = cualquier miembro). También permite que la tome de nuevo alguien que la devolvió, no cumplió el plazo o fue rechazado. Nadie puede elegirse a sí mismo ni elegir al financiador. |
| `take(offerId)` | Un miembro, o el trabajador elegido; `whenNotPaused` | Toma una oferta abierta. |
| `giveBack(offerId)` | El trabajador | Abre la oferta de nuevo, también después del plazo. |
| `deliver(offerId, engagementId)` | El trabajador, antes del plazo | Vincula el compromiso y deja libre al trabajador para tomar otra tarea. |
| `startReview(offerId)` | Cualquiera, cuando la decisión del jurado es definitiva | Inicia el período de revisión. |
| `accept(offerId, positionTokenId)` | Quien gestiona la oferta | Paga al trabajador en ese momento. Solo para trabajo aprobado. |
| `object(offerId, evidenceURI, positionTokenId)` | Quien gestiona la oferta; payable | Lleva al árbitro un trabajo aprobado. |
| `disputeRejection(offerId, evidenceURI)` | El trabajador; payable | Lleva al árbitro un rechazo definitivo. |
| `submitEvidence(offerId, evidenceURI, positionTokenId)` | El trabajador, o quien gestiona la oferta | Agrega evidencia mientras la disputa está abierta. |
| `rule(disputeId, ruling)` | El árbitro de la oferta | Registra el fallo. |
| `settle(offerId)` | Cualquiera | Envía el dinero tras un fallo, una revisión sin respuesta de un trabajo aprobado o un árbitro que no respondió. |
| `reopen(offerId)` | Cualquiera | Abre la oferta de nuevo tras un plazo incumplido, o tras un rechazo que el trabajador no disputó a tiempo. |
| `cancel(offerId, positionTokenId)` | Quien gestiona la oferta | Devuelve todo el pago mientras la oferta está abierta, y en los mismos dos casos que `reopen`. |
| `setArbitrator(arbitrator, extraData)` | ADMIN (Timelock en modo gobernanza) | Árbitro de las ofertas que se publiquen desde ahora. |
| `pause()` / `unpause()` | ADMIN | Detiene y restablece `publish` y `take`. |

Vistas: `getOffer(offerId)`, `arbitrationCost(offerId)`, `taskOf(worker)`, `cannotTakeAgain(offerId, worker)`, `lastOfferId()`, `arbitrator()`, `arbitratorExtraData()`.

### Quién gestiona una oferta

- **Oferta de un miembro:** solo ese miembro. `positionTokenId` se ignora.
- **Oferta de la tesorería:** el titular de la posición o credencial que la gobernanza eligió en SBTPermissions para esa función, que pasa el id de su token, o la autoridad de la comunidad con `0`. Nadie puede gestionar una oferta en la que está trabajando.

La gobernanza fija la posición con `SBTPermissions.setRequirements(target, selectors, kind, id)`, donde el destino es WorkOffers y los selectores son los de `chooseWorker`, `accept`, `object`, `submitEvidence` y `cancel`. Sin una posición solo puede actuar la autoridad. En una comunidad gobernada una votación puede durar más que el período de revisión, así que sin una posición puede que nadie objete a tiempo.

### Eventos

| Evento | Cuándo |
| --- | --- |
| `ArbitratorUpdated` | Cambia el árbitro de las ofertas nuevas |
| `OfferPublished` | Se publica una oferta, con todos sus términos |
| `WorkerChosen` | Cambia el trabajador elegido de una oferta abierta |
| `OfferTaken`, `OfferGivenBack`, `OfferDelivered` | El trabajador toma, devuelve o entrega la tarea |
| `OfferReopened` | Una tarea fallida se abre de nuevo |
| `ReviewStarted` | Empieza la revisión, con la decisión del jurado y su fin |
| `OfferDisputed`, `OfferRuled` | Se abre la disputa, y falla el árbitro |
| `OfferClosed` | El dinero sale. `how` es `ACCEPTED`, `SILENCE`, `RULING`, `ARBITRATOR_SILENT` o `CANCELLED` |

El contrato también emite `DisputeRequest`, `Ruling` y `Evidence` para el árbitro, y `Paused` / `Unpaused`.

## Parámetro

`WORK_OFFER_REVIEW_PERIOD` en [ParamController](ParamController.md): segundos que tiene la parte que perdió para ir al árbitro. De 1 a 30 días; `0` o sin definir significa 7 días. Un cambio se aplica solo a las ofertas que se publiquen después.

## Qué queda fijo y qué se lee en vivo

| Queda fijo en la oferta al publicarla | Se lee en vivo |
| --- | --- |
| Financiador, tipo de acción, moneda, monto, plazo de entrega y descripción | Si quien publica es miembro o la tesorería, y si un trabajador es miembro (solo para publicar o tomar) |
| Período de revisión | Monedas permitidas y tipos de acción activos (solo para publicar) |
| El contrato Engagements | El contrato Engagements actual, solo para tomar: una oferta abierta vinculada a uno reemplazado no se puede tomar (`EngagementsReplaced`) |
| El árbitro y su `extraData` | La tesorería actual, que recibe toda devolución de una oferta de la tesorería |

Nada de lo que cierra una oferta depende de la membresía, las monedas permitidas ni el parámetro de revisión.

## Reglas de seguridad

- El contrato tiene al menos la suma de las ofertas sin liquidar de cada moneda. Cada oferta paga una sola vez.
- Solo se aceptan monedas permitidas por el [TreasuryAdapter](TreasuryAdapter.md). Se rechaza un token que cobra comisión por transferencia (`UnexpectedTransfer`).
- Una persona tiene una sola tarea tomada a la vez. El lugar se libera cuando la tarea se entrega, se devuelve, se reabre o se cancela.
- Un compromiso sirve para una sola oferta.
- El financiador no puede tomar su propia oferta.
- Quien devolvió la tarea, no cumplió el plazo o fue rechazado no puede tomar la misma oferta de nuevo, salvo que se lo elija otra vez.
- Una pausa nunca detiene entregas, revisiones, disputas, fallos, liquidaciones ni devoluciones.
- Las devoluciones de ofertas de la tesorería van a la tesorería actual. Las de ofertas de miembros van al miembro.
- El estado cambia antes de mover el dinero, y toda función que mueve dinero es `nonReentrant`.

## Puntos de integración

- **CommunityRegistry:** da la tesorería, el TreasuryAdapter, el CredentialManager, el Engagements y el ParamController actuales.
- **Engagements:** verifica el trabajo (`getEngagement`, `isFinal`, `lastEngagementId`). No conoce las ofertas.
- **TreasuryAdapter:** el despliegue registra `WorkOffers.publish` como llamada permitida de la tesorería, así que el Safe puede aprobar la moneda y publicar. Con un límite de gasto por ventana activo, financiar una oferta usa **el doble de su monto** del límite, porque se cuentan tanto la aprobación como la transferencia.
- **SBTPermissions:** posiciones que gestionan las ofertas de la tesorería.
- **Árbitro:** cualquier contrato que implemente `IArbitratorV2` (estilo ERC-792). No se incluye ningún proveedor.
- **Despliegue:** `CoordinationLayerFactory` crea el contrato en el asistente. `WORK_OFFERS_ARBITRATOR` fija el árbitro en los scripts; ver la [lista de verificación del redespliegue](../guides/Base-Sepolia-Redeploy-Checklist.md). Los roles están en la [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md).
- **Indexador:** `GET /communities/:communityId/work-offers` lista las ofertas y `GET /communities/:communityId/work-offers/:moduleAddress/:offerId` devuelve una con su historial.

## Notas de operación

- **Reemplazar Engagements.** Se deben conservar los roles del contrato anterior hasta que se decida todo el trabajo ya tomado. Sin ellos no se puede sortear un jurado, el trabajo termina rechazado y al trabajador solo le queda el árbitro. Las ofertas abiertas vinculadas al contrato anterior se cancelan y se publican de nuevo.
- **Dos gestores que se renuevan el plazo entre sí.** Dos personas que gestionan ofertas de la tesorería pueden elegirse una a la otra una y otra vez, de modo que la tesorería nunca tenga un momento para cancelar. Para detenerlo hay que terminar sus posiciones. Tras el siguiente plazo incumplido la autoridad puede cancelar la oferta.
- **Cambiar el árbitro.** Las ofertas publicadas conservan el suyo. `setArbitrator` debe apuntar a un contrato que responda `arbitrationCost`: el contrato no lo comprueba, y sin respuesta nadie puede abrir una disputa en las ofertas publicadas con él.
- **Enviar las transacciones.** Nada le avisa al contrato que un jurado decidió. Alguien tiene que enviar `startReview`, `settle` y `reopen`. Cualquiera puede hacerlo.

## Límites aceptados

- Un financiador que también es verificador puede salir sorteado en el jurado. Con pocos verificadores puede no haber panel de apelación. El trabajador igual puede ir al árbitro.
- El costo del arbitraje lo paga la persona que llama, también en las ofertas de la tesorería. El guard de la tesorería no permite que el Safe envíe moneda nativa.
- Un trabajador que cobra por un fallo después de un rechazo recibe solo el dinero. El compromiso sigue rechazado, sin SBT ni recompensa de membresía.
- Una wallet de contrato que no puede recibir tokens ERC-721 nunca puede ser aprobada, porque la aprobación acuña el SBT.
- Si un token rechaza al destinatario, esa oferta espera y se puede reintentar. Las demás ofertas no se ven afectadas.
- Si el tipo de acción se desactiva después de que alguien tomó la tarea, ya no puede enviar un compromiso, y la oferta se abre de nuevo sin pago.
- Los tiempos de espera y los límites de compromisos abiertos se siguen aplicando al trabajador, y pueden impedirle enviar a tiempo.
