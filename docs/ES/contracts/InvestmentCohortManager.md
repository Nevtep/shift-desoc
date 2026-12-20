# Contrato InvestmentCohortManager

El InvestmentCohortManager gestiona las **rondas de inversión** de una comunidad: abrir, invertir, cerrar, reembolsar, hitos y liberación de tramos. Una ronda es una cohorte, tenga los hitos que tenga. Los datos de la cohorte viven en [CohortRegistry](CohortRegistry.md); la acuñación del SBT pasa por ValuableActionRegistry. El manager no reparte ventas: eso lo hace el [RevenueRouter](RevenueRouter.md).

## Propósito y función

- La gobernanza (o el admin en modo Admin-managed) abre una ronda con sus términos.
- Los inversores depositan dinero en el **escrow** de la ronda, dentro de este contrato. Ningún dinero llega a la comunidad antes de que la ronda cierre.
- La ronda cierra al alcanzar su meta o al vencer su plazo, lo que ocurra primero. Cualquiera puede cerrarla.
- Con un solo tramo (una inversión directa) todo se libera al cierre. Con varios tramos, el tramo 0 se libera al cierre y cada hito cumplido libera el siguiente.
- Los hitos los juzga un jurado ERC-792 cuando una mayoría de la cohorte objeta.

Los inversores financian a la comunidad y recuperan una participación fija de las ventas futuras hasta alcanzar una **meta de retorno**, nunca una garantía. El dinero liberado a la comunidad no puede recuperarse; los inversores solo retiran dinero que sigue en escrow (una ronda fracasada, un hito resuelto a favor de los inversores o un hito no presentado a su fecha límite). Todo el monto puede perderse.

## Arquitectura central

```solidity
CohortRegistry          public immutable cohortRegistry;
ValuableActionRegistry  public immutable valuableActionRegistry;
ValuableActionSBT       public immutable sbt;
uint256                 public immutable communityId;
ICommunityRegistry      public immutable communityRegistry;   // fuente de la tesorería (treasuryVault)
IERC20                  public immutable investmentToken;     // la moneda de inversión

uint256 public constant MAX_TRANCHES = 8;
uint64  public constant ARBITRATION_REQUEST_PERIOD = 30 days; // para solicitar el jurado, desde la objeción
uint64  public constant ARBITRATION_TIMEOUT = 90 days;        // para que el jurado falle, desde la solicitud
uint256 public constant RULING_FOR_INVESTORS = 2;

address public arbitrator;        // jurado para las rondas que se creen desde ahora
bytes   public arbitratorExtraData;
```

### Términos de la ronda

```solidity
struct RoundTerms {
    uint256 projectId;        // proyecto de ProjectFactory, 0 = todo el emprendimiento
    uint16  shareBps;         // participación en ventas para la meta completa
    uint16  targetRoiBps;     // meta de retorno (>= 10000)
    uint256 targetAmount;
    uint256 minAmount;
    uint64  deadline;         // meta alcanzada o plazo vencido: cualquiera cierra la ronda
    uint64  objectionWindow;  // por hito
    bytes32 documentHash;     // términos de inversión en lenguaje claro
    uint16[] trancheBps;      // suman 10000; el tramo 0 se libera al cierre
    uint64[] dueDates;        // una por hito, crecientes, posteriores al plazo
    bytes32[] milestoneHashes;
}
```

El `termsHash` de la cohorte es `keccak256(abi.encode(terms, arbitrator, arbitratorExtraData))`: los inversores aceptan los términos exactos y el jurado exacto.

## Funciones clave y lógica

| Función | Quién | Propósito |
| --- | --- | --- |
| `setArbitrator(arbitrator, extraData)` | ADMIN (Timelock en modo gobernanza) | Jurado para las rondas que se creen desde ahora. Las rondas abiertas conservan el jurado con el que se crearon. |
| `createRound(terms)` | ADMIN; `whenNotPaused` | Valida los términos (1 a 8 tramos, suma 10000, fechas límite crecientes, hitos no vacíos y un mínimo suficiente para que cada tramo salvo el último libere más que cero; si no, `Minimum too small for tranches`) y crea la cohorte, que reserva toda su participación contra el tope de la comunidad. **Una ronda con hitos revierte con `NoArbitrator` mientras no haya árbitro configurado.** |
| `invest(cohortId, amount, acceptedTermsHash, metadata)` | Cualquiera; `whenNotPaused` | Mueve `amount` al escrow, acuña ya el SBT de INVERSIÓN y registra la inversión. Revierte después del plazo, por encima de la meta o con `Terms mismatch`. |
| `closeRound(cohortId)` | Cualquiera, con la meta alcanzada o el plazo vencido | Por debajo del mínimo la ronda **fracasa**; si no, cierra y libera el tramo 0 a la tesorería. |
| `withdraw(cohortId)` | Cada inversor, una vez | Ronda fracasada: toda la inversión, y el SBT de inversión queda marcado como terminado. Reembolso abierto: su parte de lo no liberado; un reembolso parcial mantiene el SBT cobrando sobre la parte liberada. |
| `submitMilestone(cohortId, evidenceHash)` | ADMIN | La comunidad presenta el siguiente hito antes de su fecha límite y abre la ventana de objeción. |
| `objectMilestone(cohortId)` | Inversores de la cohorte, dentro de la ventana | Peso = lo que invirtió. Una mayoría de lo recaudado por la ronda pasa el hito a OBJECTED. |
| `requestArbitration(cohortId)` | Cualquiera, con pago, dentro de `ARBITRATION_REQUEST_PERIOD` desde la objeción | Abre una disputa ERC-792 con dos opciones. Quien llama paga `arbitrationCost`; el excedente se devuelve. |
| `rule(disputeId, ruling)` | El árbitro de la ronda | El fallo `2` favorece a los inversores; cualquier otro fallo cuenta a favor de la comunidad. |
| `finalizeMilestone(cohortId)` | Cualquiera | Resuelve un hito cuyo tiempo se agotó (abajo). |
| `pause()` / `unpause()` | ADMIN | Interruptor de emergencia. |

Vistas: `getRound`, `getMilestone(cohortId, k)`, `tokensOf(cohortId, investor)`, `escrowOf(cohortId)`, `arbitrationCost(cohortId)`.

Eventos: `ArbitratorUpdated`, `RoundCreated`, `Invested`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneObjected`, `MilestoneDisputed`, `MilestoneResolved`, `RefundOpened`, `Withdrawn`, más `DisputeRequest` y `Ruling` de ERC-792.

### Resultados de un hito

| Situación | Resultado |
| --- | --- |
| Presentado, sin objeción mayoritaria al cerrar la ventana | **Cumplido**: se libera el siguiente tramo. |
| Objetado, nadie solicita el jurado dentro de los 30 días desde la objeción (`ARBITRATION_REQUEST_PERIOD`) | **Cumplido**: la carga de la prueba es de quienes objetan. |
| En el jurado, fallo 1 o cualquier fallo distinto de 2 | **Cumplido**. |
| En el jurado, sin fallo dentro de los 90 días desde la solicitud (`ARBITRATION_TIMEOUT`) | **Cumplido**. Un fallo que llega después no lo cambia, aunque nadie haya llamado todavía a `finalizeMilestone`. |
| En el jurado, fallo 2 | **No cumplido**: se abren los reembolsos; cada inversor retira su parte de lo no liberado. |
| No presentado a su fecha límite | **Atrasado**: se abren los reembolsos, sin permiso de nadie. |

Un hito presentado a tiempo sigue el camino normal aunque su fecha límite venza mientras está objetado o en el jurado. El siguiente hito no puede presentarse mientras otro está en revisión, así que, cuando un hito se cumple, todas las fechas límite posteriores se corren lo que ese hito estuvo en revisión, desde la presentación hasta la resolución (`dueDateShift`, `dueDate(cohortId, k)`, evento `DueDatesShifted`). Los inversores no pueden salir solo objetando, y la comunidad no puede quedarse con dinero de un hito resuelto como no cumplido. Cuando se abren los reembolsos, la cohorte deja de contar lo no liberado: su participación reservada, su meta de retorno y lo que cobra se calculan sobre lo liberado.

### El jurado

Las disputas de inversión usan la misma interfaz ERC-792 (`IArbitratorV2`) y el mismo tipo de dirección de árbitro configurable que CommerceDisputes. Al jurado se le hace una pregunta con dos respuestas: liberar los fondos a la comunidad (1) o fallar a favor de los inversores (2). Los costos de arbitraje y de apelación los paga quien los solicita.

`setArbitrator(arbitrator, extraData)` elige el jurado. El límite para fallar es una red de seguridad para un árbitro que nunca responde; la duración normal depende de la corte elegida en `extraData`, por lo que conviene elegir una con períodos cortos. Con Kleros, algunas cortes resuelven en cerca de una semana, y la general puede tardar varias semanas con apelaciones.

> **Estado del árbitro:** Kleros Court V2 es el jurado previsto, pero todavía no tiene un gateway publicado en Base ni en Base Sepolia. Hasta que esté disponible, la dirección del árbitro contiene el contrato que configure la comunidad (`INVESTMENT_ARBITRATOR` en el despliegue, `setArbitrator` después), y ese contrato debe presentarse a los inversores como **un árbitro que no es un jurado externo**.

## Pausa (SHI-284)

`pause()`/`unpause()` (restringidas, ADMIN por defecto) detienen `createRound`, `invest`, `closeRound`, `withdraw`, `submitMilestone` y `finalizeMilestone`. Las objeciones, las solicitudes de jurado y los fallos siguen disponibles. Pausar no mueve fondos ni extiende plazos ni ventanas.

## Puntos de integración

- **CohortRegistry:** crea, cierra, hace fracasar, libera y detiene la cohorte; este manager es la única dirección que el registro acepta para esas escrituras, y cada cohorte termina con el manager que la creó.
- **ValuableActionRegistry / ValuableActionSBT:** emiten el SBT de INVERSIÓN al invertir (`weight` = monto invertido). El SBT es el comprobante de reclamo para `RevenueRouter.claimInvestment`; lleva peso de ingresos, no peso de gobernanza.
- **CommunityRegistry:** `treasuryVault` recibe los tramos liberados.
- **Árbitro (ERC-792):** juzga los hitos objetados.
- **RevenueRouter:** paga a las cohortes que cobran en la moneda de inversión; ver [RevenueRouter](RevenueRouter.md).
- **InvestorApproval:** reemplazar este manager mientras se adeuda dinero a inversores requiere su aprobación; ver [InvestorApproval](InvestorApproval.md).

## Flujo de inversión

```
1. Abrir ronda       createRound(terms) -> CohortRegistry.createCohort (participación reservada contra el tope)
2. Invertir          invest -> escrow -> SBT de INVERSIÓN acuñado -> registro
3. Cerrar            closeRound (cualquiera, con la meta o el plazo)
                     por debajo del mínimo: la ronda fracasa -> withdraw de todo (SBT terminado)
                     si no: tramo 0 a la tesorería -> la cohorte cobra sobre él
4. Hitos             submitMilestone -> ventana de objeción -> cumplido (siguiente tramo, sube la participación cobrada)
                     u objeción mayoritaria -> requestArbitration -> rule
                     o no cumplido / atrasado -> reembolso abierto -> withdraw de lo no liberado
5. Ingresos          venta del Marketplace en la moneda de inversión -> RevenueRouter.routeRevenue(token, amount, projectId)
                     -> índice de la cohorte -> el inversor llama a claimInvestment
6. Finalización      la cohorte recupera su meta sobre todo lo liberado -> ENDED
```
