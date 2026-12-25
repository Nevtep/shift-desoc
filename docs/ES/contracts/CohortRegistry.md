# Contrato CohortRegistry

## Propósito y función

El CohortRegistry guarda las **cohortes de inversión** de una comunidad. Las cohortes de inversores son financiamiento basado en ingresos: cada cohorte compra una **participación fija en las ventas** (`shareBps`) hasta recuperar su **meta de retorno** (`targetRoiBps`, puntos básicos del capital invertido; por ejemplo, 15000 = 150%). La meta **no es una garantía**: los inversores recuperan solo lo que producen las ventas en la moneda de inversión, pueden recuperar menos que la meta, pueden perder todo el monto y no pueden retirar el capital una vez liberado a la comunidad. Ver la [guía de inversión por cohortes](../guides/COHORT_MANAGEMENT.md).

Una ronda de inversión es una cohorte, tenga los hitos que tenga. El registro es solo datos: no guarda fondos ni reparte ventas. El dinero queda en escrow y lo libera el [InvestmentCohortManager](InvestmentCohortManager.md); las ventas se reparten y los reclamos se pagan desde el [RevenueRouter](RevenueRouter.md).

Un registro sirve a una comunidad (`communityId` es inmutable).

## Arquitectura central

### Estructura de datos

```solidity
enum Status { NONE, OPEN, COLLECTING, ENDED, FAILED }

struct Cohort {
    uint256 projectId;     // id de proyecto de ProjectFactory, 0 = todo el emprendimiento
    uint16  shareBps;      // participación en ventas declarada para la meta completa
    uint16  targetRoiBps;  // meta de retorno sobre el capital invertido (>= 10000); no es garantía
    Status  status;
    bool    releasesStopped; // el dinero no liberado volvió a los inversores: deja de contar
    address manager;       // cohort manager que la creó y la termina
    bytes32 termsHash;
    uint256 targetAmount;  // nadie puede invertir por encima
    uint256 minAmount;     // por debajo al vencer el plazo, la ronda fracasa
    uint256 raised;
    uint256 released;      // dinero ya entregado a la comunidad
    uint256 recovered;     // pagado a los inversores hasta ahora
}
```

- `OPEN`: la ronda está recaudando. Toda la `shareBps` queda reservada contra el tope de la comunidad; no se cobra nada.
- `COLLECTING`: la ronda cerró. La cohorte cobra sobre lo liberado.
- `ENDED`: la cohorte alcanzó su meta sobre todo lo que se liberará. Su participación vuelve a trabajo y tesorería.
- `FAILED`: la ronda no alcanzó su mínimo al vencer el plazo.

Estado: `investedBy[cohortId][investor]`, `investmentByToken[tokenId]`, `tokenCohort[tokenId]`, la lista de cohortes activas (OPEN o COLLECTING), `nextCohortId` y las tres direcciones que pueden escribir: `revenueRouter`, `cohortManager` e `investorApproval`.

### Participaciones

- `reservedBps(cohortId)`: la participación reservada contra el tope. Toda la `shareBps` mientras está OPEN; después del cierre, proporcional al dinero que conserva la comunidad (`shareBps x raised / targetAmount`, o `released` en lugar de `raised` cuando se detuvieron las liberaciones). Una cohorte que recaudó la mitad de su meta reserva la mitad de su participación. Se redondea hacia arriba a puntos básicos enteros, así las participaciones exactas que cobran las cohortes nunca suman más que el tope.
- `collectingBps(cohortId)`: la participación que cobra hoy, proporcional a lo liberado (`shareBps x released / targetAmount`). Cada tramo liberado la aumenta. Se redondea a puntos básicos enteros para mostrarla; `collecting(projectId)` devuelve la participación exacta (puntos básicos por `SHARE_SCALE` = 1e18), así una participación chica de una ronda liberada en parte igual cobra.
- `payableNow(cohortId)`: lo máximo que el router puede pagar ahora, la meta de retorno sobre lo liberado menos lo ya pagado.
- `owedTotal(cohortId)`: lo que todavía se adeuda según la meta de retorno, contando el dinero aún no liberado. Es el peso que usa [InvestorApproval](InvestorApproval.md).

### Tope de la comunidad

`INVESTOR_SHARE_CAP_BPS` (ParamController) limita la participación total comprometida con inversores **por venta**: las cohortes generales (`projectId == 0`) más las cohortes del proyecto de la venta. `createCohort` reserva toda la participación de la nueva cohorte y revierte con `InvestorShareCapExceeded` cuando alguna venta superaría el tope (una cohorte general se compara con el proyecto que más tiene reservado). Lo que una ronda no recaudó se libera al cierre; una ronda fracasada o las liberaciones detenidas liberan el resto. Bajar el tope no afecta a las cohortes que ya existen.

## Funciones clave y lógica

| Función | Quién puede llamarla | Propósito |
| --- | --- | --- |
| `createCohort(projectId, shareBps, targetRoiBps, targetAmount, minAmount, termsHash)` | `COHORT_INVESTMENT_RECORDER_ROLE` **y** el `cohortManager` guardado; `whenNotPaused` | Abre una cohorte (OPEN) y reserva su participación contra el tope. Revierte con participación cero, `targetRoiBps < 10000`, `minAmount > targetAmount`, `termsHash` vacío, el tope o `MAX_INVESTOR_COHORTS_ACTIVE`. |
| `addInvestment(cohortId, investor, amount, tokenId)` | Rol 2 y el manager de la cohorte; `whenNotPaused` | Registra una inversión en escrow. Revierte por encima de `targetAmount`. |
| `closeRound(cohortId)` / `failRound(cohortId)` | Rol 2 y el manager de la cohorte | De OPEN a COLLECTING (recaudado >= mínimo) o de OPEN a FAILED. |
| `release(cohortId, amount)` | Rol 2 y el manager de la cohorte | Un tramo llegó a la comunidad; la cohorte cobra sobre él desde ahora. |
| `stopReleases(cohortId)` | Rol 2 y el manager de la cohorte | Un hito no se cumplió o no se presentó: lo no liberado vuelve a los inversores y deja de contar. |
| `markRecovered(cohortId, amount)` | `COHORT_REVENUE_ROUTER_ROLE` **y** el `revenueRouter` guardado; `whenNotPaused` | Registra un pago, nunca por encima de `payableNow`. Termina la cohorte cuando alcanzó su meta sobre todo lo que se liberará. |
| `setInvestorApproval(address)` | ADMIN | Se fija una sola vez. |
| `setRevenueRouter(address)` / `setCohortManager(address)` | ADMIN, más aprobación de inversores | La primera vez es libre. Los reemplazos posteriores pasan solo cuando `InvestorApproval.isApproved` indica que cada cohorte adeudada aprobó esa dirección exacta. |
| `setParamController(address)` | ADMIN | Fuente de política para el tope y el límite de cohortes activas. |
| `pause()` / `unpause()` | ADMIN | Interruptor de emergencia (abajo). |

Un rol no alcanza: solo las direcciones exactas del router y del cohort manager guardadas aquí pueden registrar pagos e inversiones, y cada cohorte termina con el manager que la creó, por lo que reemplazar el manager afecta solo a las rondas nuevas. No hay desactivación manual: una cohorte financiada que todavía se adeuda no se puede apagar.

Vistas: `getCohort`, `getActiveCohorts`, `reservedFor(projectId)`, `reservedBps`, `collectingBps`, `payableNow`, `owedTotal`, `owedTo(cohortId, investor)`, `collecting(projectId)` (las cohortes que paga una venta de ese proyecto, con su participación, tope y divisor de reclamo), `getInvestmentAmountByToken`.

Eventos: `CohortCreated`, `InvestmentAdded`, `RoundClosed`, `RoundFailed`, `ShareReleased`, `ReleasesStopped`, `CohortPaid`, `CohortCompleted`, `RevenueRouterUpdated`, `CohortManagerUpdated`, `InvestorApprovalSet`, `ParamControllerUpdated`, más `Paused`/`Unpaused`.

### Límite de cohortes activas

`MAX_INVESTOR_COHORTS_ACTIVE` (`setCohortParams` de ParamController) limita cuántas cohortes pueden estar recaudando o cobrando al mismo tiempo. `0` significa sin límite.

## Pausa (SHI-284)

`pause()` detiene `createCohort`, `addInvestment` y `markRecovered`. Mientras el registro está pausado, un `routeRevenue` del router que deba pagar a una cohorte que cobra revierte completo.

## Puntos de integración

- **InvestmentCohortManager:** crea cohortes, registra inversiones, cierra, hace fracasar, libera y detiene rondas.
- **RevenueRouter:** lee `collecting(projectId)` y llama a `markRecovered`.
- **InvestorApproval:** lee `owedTotal`, `investedBy` y `raised` para contar aprobaciones y objeciones por cohorte.
- **ValuableActionSBT / ValuableActionRegistry:** el SBT de inversión lleva el id de cohorte; el registro guarda el monto detrás de cada token.
- **ParamController:** `INVESTOR_SHARE_CAP_BPS` y el límite de cohortes activas.

## Estado de implementación

Implementado: rondas como cohortes con participación fija, reserva proporcional contra el tope por venta, cobro según lo liberado, seguimiento de recuperación, escritores por dirección exacta, reemplazo del router y del cohort manager con aprobación de inversores, pausa.
