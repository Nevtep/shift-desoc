# Contrato CohortRegistry

## Propósito y función

El CohortRegistry guarda las **cohortes de inversión** de una comunidad: grupos de inversores que financian a la comunidad y recuperan una parte de sus ventas futuras, en un orden de prioridad fijo, hasta alcanzar una **meta de recuperación**. La meta se expresa en `targetRoiBps` (puntos básicos del capital invertido; por ejemplo, 15000 = 150%) y **no es una garantía**: los inversores recuperan solo lo que producen las ventas enrutadas a la cohorte, pueden recuperar menos que la meta, pueden perder todo el monto y no pueden retirar su capital. Ver la [guía de inversión por cohortes](../guides/COHORT_MANAGEMENT.md).

El registro es solo contabilidad. No guarda fondos. El capital va directo al Safe de la comunidad (o a un escrow de liberación por etapas) a través del [InvestmentCohortManager](InvestmentCohortManager.md), y los ingresos se pagan desde el [RevenueRouter](RevenueRouter.md).

Un registro sirve a una comunidad (`communityId` es inmutable).

## Arquitectura central

### Estructura de datos

```solidity
struct Cohort {
    uint256 id;
    uint256 communityId;
    uint16  targetRoiBps;     // meta de recuperación en bps del capital invertido (>= 10000); no es garantía
    uint64  createdAt;
    uint64  startAt;          // inicio opcional (0 = inmediato)
    uint64  endAt;            // fin/vencimiento opcional (0 = ninguno)
    uint32  priorityWeight;   // > 0; se usa solo si el esquema de prioridad ponderado está activo
    uint256 investedTotal;    // suma de inversiones (la base del peso de reclamo)
    uint256 recoveredTotal;   // ingresos ya pagados a la cohorte
    bool    active;           // true hasta alcanzar la meta o hasta que la gobernanza la desactive
    bytes32 termsHash;        // hash de los términos / declaración de riesgo en lenguaje claro; no puede ser cero
}
```

Estado: `cohorts`, `nextCohortId`, `investedBy[cohortId][investor]`, `cohortInvestors[cohortId]`, `investmentByToken[tokenId]` (monto registrado para cada SBT de inversión), `tokenCohort[tokenId]` y la lista de cohortes activas. No hay campos `termsURI` ni topes de inversores on-chain: los términos se referencian con `termsHash`, y los topes de inversores (`maxInvestors`, `minCommit`, `maxTotalCommit`) existen solo en los planes de liberación por etapas del cohort manager.

## Funciones clave y lógica

Todas las funciones que cambian estado son `restricted` (AccessManager); no son `onlyTimelock`.

| Función | Rol (matriz de acceso) | Propósito |
| --- | --- | --- |
| `createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)` | ADMIN (Timelock en modo gobernanza); `whenNotPaused` | Crea una cohorte. Revierte si `targetRoiBps < 10000`, `priorityWeight == 0`, `termsHash` vacío o `endAt <= startAt` (cuando está definido). Una cohorte activa necesita un cupo libre. |
| `addInvestment(cohortId, investor, amount, tokenId)` | `COHORT_INVESTMENT_RECORDER_ROLE` (el cohort manager); `whenNotPaused` | Registra una inversión. La cohorte debe estar activa y **se cierra a dinero nuevo en cuanto recuperó algo** (`recoveredTotal != 0`), de modo que un inversor tardío nunca reclama ingresos pagados antes de entrar. Fija `investmentByToken[tokenId] = amount`. |
| `markRecovered(cohortId, amount)` | `COHORT_REVENUE_ROUTER_ROLE` (el router); `whenNotPaused` | Suma a `recoveredTotal`; desactiva la cohorte y emite `CohortCompleted` cuando `recoveredTotal >= investedTotal * targetRoiBps / 10000`. |
| `setCohortActive(cohortId, active)` | ADMIN | Activación manual. No se pausa: desactivar una cohorte debe funcionar durante una pausa. |
| `activatePlanCohort(cohortId)` | `COHORT_INVESTMENT_RECORDER_ROLE` | Activa una cohorte de tramo de liberación por etapas sin el tope de cohortes activas, para que una liberación nunca se bloquee. |
| `setParamController(address)` | ADMIN | ParamController opcional usado para el límite de cohortes activas. |
| `pause()` / `unpause()` | ADMIN | Interruptor de emergencia (abajo). |

Vistas: `getCohort`, `isCohortActive`, `getCohortCommunity`, `getActiveCohorts`, `getCohortInvestors`, `getInvestmentAmount(cohortId, investor)`, `getInvestmentAmountByToken(tokenId)`, `getUnrecoveredAmount`, `getCohortWeight(cohortId[, useWeights])`, `hasReachedTargetROI`, `getCohortROIProgress` (bps de la meta, 10000 = meta alcanzada).

Eventos: `CohortCreated`, `InvestmentAdded`, `CohortPaid`, `CohortCompleted`, `ParamControllerUpdated`, más `Paused`/`Unpaused`.

### Pesos

- `getUnrecoveredAmount = investedTotal * targetRoiBps / 10000 - recoveredTotal` (0 si está inactiva).
- `getCohortWeight(cohortId, useWeights)` = `sin recuperar x priorityWeight` cuando `useWeights` es true; en otro caso `sin recuperar`. El router pasa `true` solo cuando `COHORT_PRIORITY_SCHEME == 1` en ParamController.
- El router avanza el índice de cada cohorte en `pagado / investedTotal` y el reclamo de un inversor es `investmentByToken[tokenId] x delta de índice`, por lo que el reparto dentro de la cohorte es a prorrata del monto invertido.

### Límite de cohortes activas

`MAX_INVESTOR_COHORTS_ACTIVE` (`setCohortParams` de ParamController) se lee en `createCohort(active=true)` y `setCohortActive(true)`: revierte con `Too many active cohorts` cuando se alcanza el límite. `0` significa sin límite. Las cohortes de tramo de liberación por etapas están exentas (`activatePlanCohort`).

## Pausa (SHI-284)

`pause()` detiene `createCohort`, `addInvestment` y `markRecovered`. `setCohortActive` sigue disponible. Mientras el registro está pausado, un `routeRevenue` del router que deba marcar una cohorte activa como recuperada revierte completo.

## Puntos de integración

- **InvestmentCohortManager:** crea cohortes, registra inversiones, activa cohortes de tramo.
- **RevenueRouter:** lee cohortes activas, montos sin recuperar y pesos; llama a `markRecovered`.
- **ValuableActionSBT / ValuableActionRegistry:** el SBT de inversión lleva el id de cohorte y el `weight`; el registro guarda el monto detrás de cada token.
- **ParamController:** límites de cohortes y esquema de prioridad.

## Estado de implementación

Implementado: creación de cohortes con términos económicos inmutables, registro de inversiones, seguimiento de recuperación, autocompletado, pesos, límite de cohortes activas, pausa.

> **Planificado ([SHI-289](https://linear.app/phantom-cortex/issue/SHI-289)):** los topes de inversores on-chain para cohortes ordinarias (no por etapas) y un campo `termsURI` no están implementados; el hash de términos es la única referencia on-chain.
