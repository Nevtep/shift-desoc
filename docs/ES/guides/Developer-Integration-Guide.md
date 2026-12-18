# Guía de integración para desarrolladores

Esta guía explica cómo leer datos de Shift desde el indexador y qué funciones de los contratos llama una integración para cohortes e ingresos. Todo lo que aparece aquí se comprobó contra `apps/indexer/src` y `contracts/modules` en `ia/develop`. Cuando esta página y el código no coincidan, manda el código; las páginas de contratos en [docs/ES/contracts](../contracts/) describen el comportamiento con más detalle.

> **Advertencia de riesgo.** Las cohortes tienen un **objetivo de recuperación**, no un rendimiento garantizado. Los inversores recuperan una parte de las ventas futuras hasta alcanzar el objetivo, y pueden perder el importe completo. No presente los datos de una cohorte en una integración como un rendimiento prometido.

## La arquitectura en un párrafo

Los contratos son la fuente de verdad. El indexador (`apps/indexer`, Ponder sobre Postgres) proyecta sus eventos en modelos de lectura y los sirve por HTTP y GraphQL. El Manager (`apps/web`) lee del indexador y escribe directamente en los contratos mediante la wallet del usuario. El indexador nunca escribe en la cadena, y un valor indexado nunca prevalece sobre el estado on-chain.

## Lectura desde el indexador

- **URL base**: el indexador escucha en el puerto `42069` por defecto (véase `apps/indexer/README.md`). El Manager la lee de `GRAPHQL_URL` o `INDEXER_API_URL`.
- **GraphQL**: `POST /graphql` (servido por Ponder a partir de `ponder.schema.ts`).
- **Estado**: `GET /api/health` devuelve `{ "ok": true }`; `GET /api/discovery/health` informa del descubrimiento de comunidades y de la telemetría de emisores no asociados.
- **Serialización**: las columnas `uint256` y otros bigint se devuelven como cadenas decimales.
- **Paginación en las rutas de economía** (`cohorts`, `investments`, `investor-entries`, `revenue`, `capital-plans`): `limit` (50 por defecto, limitado a 1-200) y `offset` (0 por defecto). La respuesta incluye `nextOffset`.
- **Errores**: un identificador de comunidad o de entidad no válido devuelve `400 { "error": "invalid ..." }`; una entidad desconocida devuelve `404 { "error": "not found" }`.

### Rutas

Todas las rutas de comunidad se delimitan con `:communityId` (el identificador de comunidad on-chain).

| Área | Rutas |
|---|---|
| Comunidades | `GET /communities`, `GET /communities/:communityId`, `GET /communities/:communityId/admins` |
| Gobernanza | `GET /requests`, `GET /requests/:id`, `GET /drafts`, `GET /drafts/:id`, `GET /proposals`, `GET /proposals/:id`, `GET /communities/:communityId/delegations`, `GET /communities/:communityId/params/history` |
| Membresía y credenciales | `GET /communities/:communityId/members`, `.../members/:account`, `.../invites`, `.../credentials`, `.../credential-applications`, `.../credential-courses`, `.../credentials/readiness` |
| Roles y posiciones | `GET /communities/:communityId/roles`, `.../positions`, `.../position-types`, `.../position-applications`, `.../positions/readiness` |
| Acciones valiosas | `GET /communities/:communityId/valuable-actions`, `.../valuable-actions/:actionId`, `.../valuable-actions/:actionId/authority`, `.../valuable-actions/readiness` |
| Engagements | `GET /engagements`, `GET /engagements/:id`, `GET /communities/:communityId/engagements/readiness`, `.../engagements/:engagementId/jury`, `.../appeals/:appealId`, `.../verification-events` |
| Verificadores | `GET /communities/:communityId/verifiers`, `.../verifiers/:address`, `.../verifiers/readiness`, `.../elections`, `.../verifier-set-updates`, `.../fraud-reports`, `GET /verifiers/:address/reputation` |
| Perfil y reputación | `GET /communities/:communityId/members/:address/sbts`, `GET /wallets/:address/sbts`, `GET /wallets/:address/reputation` |
| Cohortes e inversores | `GET /communities/:communityId/cohorts`, `.../cohorts/:cohortId`, `.../investments?investor=`, `.../investor-entries?investor=`, `.../capital-plans`, `.../capital-plans/:planId` |
| Ingresos y tesorería | `GET /communities/:communityId/revenue`, `.../treasury`, `.../treasury/activity`, `.../treasury/policy`, `.../token`, `.../module-pause` |
| Comercio | `GET /communities/:communityId/marketplace/offers`, `.../marketplace/orders`, `.../housing`, `.../projects`, `.../disputes`, `.../disputes/:disputeId/evidence` |

Notas sobre respuestas concretas:

- Los elementos de `cohorts` incluyen `investedTotal`, `recoveredTotal`, `targetRoiBps` y un valor derivado `roiProgressBps` (con tope de 10000). La ruta con `:cohortId` devuelve `{ cohort, investors, investments }`.
- `revenue` devuelve `{ communityId, treasury, tokens, totals, events, nextOffset }`.
- `capital-plans/:planId` devuelve `{ plan, milestones, commitments }` para un plan de liberación por etapas.
- `treasury` devuelve la vista indexada de la política; su lista `builds` está siempre vacía y se mantiene solo por compatibilidad de la forma de la respuesta.

Ejemplo:

```typescript
const base = process.env.INDEXER_API_URL ?? "http://localhost:42069";

async function getCohorts(communityId: number) {
  const res = await fetch(`${base}/communities/${communityId}/cohorts?limit=50`);
  if (!res.ok) throw new Error(`indexer ${res.status}`);
  const { items } = await res.json();
  // Show progress toward the recovery target, never a promised return.
  return items.map((c: { cohortId: number; roiProgressBps: number }) => ({
    cohortId: c.cohortId,
    recoveryProgressPct: c.roiProgressBps / 100,
  }));
}
```

## Contratos

Cada llamada de las siguientes se hace a la instancia desplegada propia de la comunidad. Obtenga las direcciones de los módulos en `CommunityRegistry` (véase [CommunityRegistry](../contracts/CommunityRegistry.md)); no las escriba de forma fija en el código. Las funciones marcadas `ADMIN` están protegidas por el rol `ADMIN_ROLE` del AccessManager de la comunidad (véase la [matriz de roles de acceso](Access-Role-Matrix.md)); en una comunidad gestionada por gobernanza se ejecutan mediante una propuesta de gobernanza, y en una comunidad gestionada por administración las llama directamente el administrador. Las funciones marcadas con un rol específico son llamadas entre módulos: ese rol se concede a un contrato en el despliegue (por ejemplo, `REVENUE_ROUTER_DISTRIBUTOR_ROLE` al Marketplace), no a personas, y no son una superficie de integración ni de propuesta.

### InvestmentCohortManager

| Función | Acceso | Propósito |
|---|---|---|
| `createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)` | ADMIN | Crea una cohorte con condiciones inmutables; el documento de condiciones vive fuera de la cadena y queda anclado por `termsHash`. |
| `invest(cohortId, amount, acceptedTermsHash, metadata)` | cualquier wallet | Entrada del inversor. `acceptedTermsHash` debe ser igual al `termsHash` de la cohorte; revierte para una cohorte que pertenece a un plan de liberación por etapas. Devuelve el `tokenId` del SBT INVESTMENT. |
| `setCohortActive(cohortId, active)` | ADMIN | Abre o cierra una cohorte. |
| `createPlan(terms)`, `commit(planId, amount, acceptedTermsHash)`, `closeCommitments(planId)` | `createPlan` y `closeCommitments` ADMIN; `commit` cualquier wallet | Planes de liberación por etapas: el capital se compromete en depósito. |
| `submitMilestone` (ADMIN), `voteMilestone` (inversores comprometidos), `attest` (el atestador del plan), `finalizeMilestone`, `releaseTranche` | mixto | Validación de hitos y liberación de tramos a la Safe de tesorería. |
| `enableRefund(planId)`, `claimRefund(planId)` | ADMIN / inversor | Reembolso del capital que nunca se liberó del depósito. |
| `isCohortActive`, `getInvestmentWeight(cohortId, investor)`, `getInvestmentWeightByToken(tokenId)`, `getPlanTerms`, `getPlanInvestors`, `getMilestone`, `escrowBalanceOf` | view | Lecturas de estado. |

Eventos: `CohortCreated`, `CohortActivationUpdated`, `InvestmentIssued`, `InvestorEntered`, `PlanCreated`, `Committed`, `CommitmentsClosed`, `MilestoneSubmitted`, `MilestoneVoted`, `MilestoneAttested`, `MilestoneValidated`, `MilestoneFailed`, `TrancheReleased`, `RefundEnabled`, `RefundClaimed`. Véase [InvestmentCohortManager](../contracts/InvestmentCohortManager.md).

### CohortRegistry

Vistas: `getCohort`, `getActiveCohorts`, `getCohortInvestors`, `getInvestmentAmount(cohortId, investor)`, `getInvestmentAmountByToken`, `getUnrecoveredAmount`, `getCohortWeight`, `hasReachedTargetROI`, `getCohortROIProgress`. `markRecovered(cohortId, amount)` requiere `COHORT_REVENUE_ROUTER_ROLE`, que se concede al RevenueRouter (una llamada entre módulos, no para integradores). Véase [CohortRegistry](../contracts/CohortRegistry.md).

### RevenueRouter

| Función | Acceso | Propósito |
|---|---|---|
| `routeRevenue(token, amount)` y `routeRevenue(token, amount, cohortTag)` | `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (lo tiene el Marketplace) | Reparte una venta según la cascada del ParamController; `cohortTag` da a esa cohorte prioridad sobre la parte del fondo de inversores (0 = todas las cohortes). Los integradores no la llaman: quien llama es el Marketplace. |
| `claimPosition(tokenId, token, to)` | dueño de la posición | Reclamo (pull) de una posición de trabajo. |
| `claimInvestment(tokenId, token, to)` | dueño de la inversión | Reclamo (pull) de un inversor. |
| `withdrawTreasury(token, amount, to)` | solo la tesorería de la comunidad (Safe) | La tesorería retira lo acumulado; cualquier otro llamante revierte con `NotAuthorized`. |
| `getClaimablePosition(tokenId, token)`, `getClaimableInvestment(tokenId, token)`, `treasuryAccrual(token)`, `activePositionPoints()` | view | Lecturas de estado. |

El router es **pull-based**: acumula los derechos y cada beneficiario los reclama; no se envía nada automáticamente. Entre los eventos están `RevenueDistributed`, `TreasuryAllocated`, `PositionsAllocated`, `CohortsAllocated`, `TaggedRevenueRouted`, `SpilloverAllocated` y `TreasuryWithdrawn`. Véase [RevenueRouter](../contracts/RevenueRouter.md).

## Reglas de integración

- **Lea la política en ParamController**, por `communityId`; no copie repartos de ingresos ni límites en su propia configuración.
- **No sustituya la autoridad de los contratos** con lógica paralela en el indexador o en la aplicación: una fila indexada es una vista de un evento, no un permiso.
- **Contemple el retraso del indexador**: después de escribir, consulte la ruta correspondiente hasta que muestre el nuevo estado (el Manager lo hace así) en lugar de suponer que la proyección es inmediata.
- **Respete la pausa**: la gobernanza o el administrador pueden pausar los módulos que manejan fondos (`/communities/:communityId/module-pause`); los reclamos, las entradas y las liberaciones revierten mientras estén en pausa.
- **Nunca muestre un rendimiento garantizado.** Una cohorte tiene un objetivo de recuperación; los datos anteriores permiten hablar de «progreso de recuperación» y de nada más fuerte.

## Pruebas y despliegue

- Contratos: `pnpm forge:test` (pruebas de Foundry en `test/`).
- Indexador: `pnpm --filter @shift/indexer run test:unit`, `test:integration` y las comprobaciones de compatibilidad `check:events` y `check:compat`.
- Manager: `pnpm --filter @shift/web test:unit`.
- Despliegues y redespliegues: [checklist de redespliegue en Base Sepolia](Base-Sepolia-Redeploy-Checklist.md) y [runbook de validación de administración en Base Sepolia](BaseSepolia-Admin-Validation-Runbook.md).
