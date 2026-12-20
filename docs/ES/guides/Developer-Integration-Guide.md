# Guía de integración para desarrolladores

Esta guía explica cómo leer datos de Shift desde el indexador y qué funciones de los contratos llama una integración para cohortes e ingresos. Todo lo que aparece aquí se comprobó contra `apps/indexer/src` y `contracts/modules` en `ia/develop`. Cuando esta página y el código no coincidan, manda el código; las páginas de contratos en [docs/ES/contracts](../contracts/) describen el comportamiento con más detalle.

> **Advertencia de riesgo.** Las cohortes tienen una **meta de retorno**, no un rendimiento garantizado. Los inversores recuperan una participación fija de las ventas futuras en la moneda de inversión hasta alcanzar la meta, y pueden perder el importe completo. No presente los datos de una cohorte en una integración como un rendimiento prometido.

## La arquitectura en un párrafo

Los contratos son la fuente de verdad. El indexador (`apps/indexer`, Ponder sobre Postgres) proyecta sus eventos en modelos de lectura y los sirve por HTTP y GraphQL. El Manager (`apps/web`) lee del indexador y escribe directamente en los contratos mediante la wallet del usuario. El indexador nunca escribe en la cadena, y un valor indexado nunca prevalece sobre el estado on-chain.

## Lectura desde el indexador

- **URL base**: el indexador escucha en el puerto `42069` por defecto (véase `apps/indexer/README.md`). El Manager la lee de `GRAPHQL_URL` o `INDEXER_API_URL`.
- **GraphQL**: `POST /graphql` (servido por Ponder a partir de `ponder.schema.ts`).
- **Estado**: `GET /api/health` devuelve `{ "ok": true }`; `GET /api/discovery/health` informa del descubrimiento de comunidades y de la telemetría de emisores no asociados.
- **Serialización**: las columnas `uint256` y otros bigint se devuelven como cadenas decimales.
- **Paginación en las rutas de economía** (`cohorts`, `investments`, `revenue`): `limit` (50 por defecto, limitado a 1-200) y `offset` (0 por defecto). La respuesta incluye `nextOffset`.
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
| Engagements | `GET /engagements`, `GET /engagements/:id`, `GET /communities/:communityId/engagements/readiness`, `.../engagements/:engagementId/jury`, `.../appeals/:appealId`, `.../jury-requests`, `.../verification-events` |
| Verificadores | `GET /communities/:communityId/verifiers`, `.../verifiers/:address`, `.../verifiers/readiness`, `.../elections`, `.../verifier-set-updates`, `.../fraud-reports`, `GET /verifiers/:address/reputation` |
| Perfil y reputación | `GET /communities/:communityId/members/:address/sbts`, `GET /wallets/:address/sbts`, `GET /wallets/:address/reputation` |
| Cohortes e inversores | `GET /communities/:communityId/cohorts`, `.../cohorts/:cohortId`, `.../investments?investor=`, `.../investor-approvals?kind=&target=` |
| Ingresos y tesorería | `GET /communities/:communityId/revenue`, `.../treasury`, `.../treasury/activity`, `.../treasury/policy`, `.../token`, `.../module-pause` |
| Comercio | `GET /communities/:communityId/marketplace/offers`, `.../marketplace/orders`, `.../marketplace/currencies`, `.../housing`, `.../projects`, `.../disputes`, `.../disputes/:disputeId/evidence` |
| Ofertas de trabajo | `GET /communities/:communityId/work-offers`, `.../work-offers/:moduleAddress/:offerId` |

Notas sobre respuestas concretas:

- Los elementos de `cohorts` incluyen `projectId`, `status` (`OPEN`, `COLLECTING`, `ENDED`, `FAILED`), `shareBps`, `targetRoiBps`, `targetAmount`, `minAmount`, `raised`, `released`, `recovered`, `reservedBps`, `collectingBps`, un valor derivado `owedTotal` y un valor derivado `roiProgressBps` (con tope de 10000). La ruta con `:cohortId` devuelve `{ cohort, round, milestones, investors, investments }`; cada hito incluye sus objeciones.
- `investor-approvals` devuelve, para una dirección de reemplazo (`kind` 1 = router, 2 = cohort manager), el peso que aprueba en cada cohorte adeudada y si el reemplazo está aprobado.
- `revenue` devuelve `{ communityId, treasury, tokens, totals, events, nextOffset }`.
- `treasury` devuelve la vista indexada de la política; su lista `builds` está siempre vacía y se mantiene solo por compatibilidad de la forma de la respuesta.

Ejemplo:

```typescript
const base = process.env.INDEXER_API_URL ?? "http://localhost:42069";

async function getCohorts(communityId: number) {
  const res = await fetch(`${base}/communities/${communityId}/cohorts?limit=50`);
  if (!res.ok) throw new Error(`indexer ${res.status}`);
  const { items } = await res.json();
  // Show progress toward the return target, never a promised return.
  return items.map((c: { cohortId: number; roiProgressBps: number }) => ({
    cohortId: c.cohortId,
    recoveryProgressPct: c.roiProgressBps / 100,
  }));
}
```

### Sorteos de jurado

El indexador guarda un registro por cada jurado pedido. Lo devuelven como `juryRequest` las rutas `GET /engagements`, `GET /engagements/:id` (también en cada una de sus `appeals`), `GET /communities/:communityId/engagements/:engagementId/jury` y `GET /communities/:communityId/appeals/:appealId`. Es `null` para un jurado sin solicitud.

`GET /communities/:communityId/jury-requests?status=&limit=&offset=` los lista, primero los más nuevos, como `{ communityId, items, nextOffset }`. Un `status` desconocido devuelve `400`.

| Campo | Significado |
|---|---|
| `engagementId`, `appealId` | Para qué es el jurado. `appealId` es `null` en el primer jurado |
| `communityId`, `engagementsAddress` | La comunidad, y el contrato Engagements que lo pidió |
| `status` | `WAITING_NUMBER`, `NUMBER_RECEIVED`, `ASSIGNED` o `CLOSED_WITHOUT_JURY` |
| `randomness`, `requestId` | El contrato JuryRandomness que se usó, y el id de la solicitud en él |
| `price` | Lo que se pagó, en wei |
| `requestedAt`, `requestedAtBlock`, `requestTxHash` | Cuándo y dónde se pidió |
| `numberReceivedAt` | Cuándo llegó el número |
| `assignedAt`, `assignedTxHash` | Cuándo y dónde se asignó el jurado |
| `resolvedAt` | Cuándo se cerró el trabajo o la apelación |

`NUMBER_RECEIVED` significa que cualquiera puede llamar a `finishAssignment(requestId)` en `randomness`. `CLOSED_WITHOUT_JURY` significa que el trabajo o la apelación se cerró antes de tener jurado.

## Contratos

Cada llamada de las siguientes se hace a la instancia desplegada propia de la comunidad. Obtenga las direcciones de los módulos en `CommunityRegistry` (véase [CommunityRegistry](../contracts/CommunityRegistry.md)); no las escriba de forma fija en el código. Las funciones marcadas `ADMIN` están protegidas por el rol `ADMIN_ROLE` del AccessManager de la comunidad (véase la [matriz de roles de acceso](Access-Role-Matrix.md)); en una comunidad gestionada por gobernanza se ejecutan mediante una propuesta de gobernanza, y en una comunidad gestionada por administración las llama directamente el administrador. Las funciones marcadas con un rol específico son llamadas entre módulos: ese rol se concede a un contrato en el despliegue (por ejemplo, `REVENUE_ROUTER_DISTRIBUTOR_ROLE` al Marketplace), no a personas, y no son una superficie de integración ni de propuesta.

### Engagements

| Función | Acceso | Propósito |
|---|---|---|
| `juryPrice(typeId, gasPrice)` | vista | Precio del sorteo del jurado, en la moneda nativa, a un precio del gas. Conviene usar el precio del gas que se va a enviar y sumar un margen. |
| `submit(typeId, evidenceCID)` (payable) | cualquier wallet | Envía un trabajo y paga el sorteo. El excedente vuelve en la misma transacción. |
| `submitAppeal(engagementId, reason)` (payable) | participante | Apela un rechazo dentro de 7 días y paga el sorteo de un jurado nuevo. |
| `verify(engagementId, approve)`, `voteAppeal(appealId, approve)` | jurados asignados | Votan. |
| `resolveExpired(engagementId)`, `resolveExpiredAppeal(appealId)` | cualquier wallet | Cierran lo que se quedó sin tiempo. |

`InsufficientPayment(required)` da el precio exacto. `RefundFailed` significa que quien llama no puede recibir el excedente: hay que enviar el precio exacto. `JuryRandomness.finishAssignment(requestId)` está abierta a cualquier wallet. Ver [Engagements](../contracts/Engagements.md) y [JuryRandomness](../contracts/JuryRandomness.md).

### InvestmentCohortManager

| Función | Acceso | Propósito |
|---|---|---|
| `createRound(terms)` | ADMIN | Abre una ronda (una cohorte) con su participación, meta de retorno, monto objetivo, mínimo, plazo, proyecto opcional e hitos. Una ronda con hitos revierte con `NoArbitrator` mientras no haya árbitro configurado. |
| `invest(cohortId, amount, acceptedTermsHash, metadata)` | cualquier wallet | Mueve `amount` al escrow de la ronda y acuña el SBT INVESTMENT. `acceptedTermsHash` debe ser igual al `termsHash` de la cohorte. Devuelve el `tokenId` del SBT. |
| `closeRound(cohortId)` | cualquier wallet | Una vez alcanzado el monto objetivo o vencido el plazo: por debajo del mínimo la ronda fracasa; si no, el tramo 0 se libera a la tesorería. |
| `withdraw(cohortId)` | inversor | Todo lo invertido en una ronda fracasada, o la parte no liberada cuando los reembolsos están abiertos. |
| `submitMilestone(cohortId, evidenceHash)` | ADMIN | La comunidad presenta el siguiente hito antes de su fecha límite. |
| `objectMilestone(cohortId)`, `requestArbitration(cohortId)` (con pago), `finalizeMilestone(cohortId)` | inversor / cualquier wallet / cualquier wallet | Objeción, solicitud de jurado (quien llama paga `arbitrationCost`) y resolución cuando se agotó el tiempo. |
| `rule(disputeId, ruling)` | el árbitro de la ronda | Fallo ERC-792: 2 a favor de los inversores, cualquier otro a favor de la comunidad. |
| `setArbitrator(arbitrator, extraData)` | ADMIN | Jurado para las rondas que se creen desde ahora. |
| `getRound`, `getMilestone`, `tokensOf`, `escrowOf`, `arbitrationCost` | view | Lecturas de estado. |

Eventos: `RoundCreated`, `Invested`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneObjected`, `MilestoneDisputed`, `MilestoneResolved`, `RefundOpened`, `Withdrawn`, `ArbitratorUpdated`, más `DisputeRequest` y `Ruling` de ERC-792. Véase [InvestmentCohortManager](../contracts/InvestmentCohortManager.md).

### CohortRegistry

Vistas: `getCohort`, `getActiveCohorts`, `investedBy(cohortId, investor)`, `getInvestmentAmountByToken`, `reservedBps`, `collectingBps`, `payableNow`, `owedTotal`, `owedTo`, `reservedFor(projectId)`, `collecting(projectId)`. Solo las direcciones exactas del cohort manager y del router guardadas en el registro pueden escribir; `markRecovered(cohortId, amount)` es una llamada entre módulos desde el RevenueRouter, no para integradores. Véase [CohortRegistry](../contracts/CohortRegistry.md).

### InvestorApproval

`approve(cohortId, kind, target)` (inversor), `object(cohortId, key)` (inversor de una cohorte adeudada, dentro de una ventana de objeción de moneda), vistas `isApproved`, `blocked`, `hasOwedCohort`. Eventos `Approved`, `ObjectionOpened`, `Objected`. Véase [InvestorApproval](../contracts/InvestorApproval.md).

### RevenueRouter

| Función | Acceso | Propósito |
|---|---|---|
| `routeRevenue(token, amount, projectId)` | `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (lo tiene el Marketplace) | Reparte una venta: en la moneda de inversión cobran primero las cohortes que cobran (generales o de `projectId`); `WORK_SHARE_BPS` reparte el resto entre posiciones y tesorería. Los integradores no la llaman: quien llama es el Marketplace. |
| `claimPosition(tokenId, token, to)` | dueño de la posición | Reclamo (pull) de una posición de trabajo. |
| `claimInvestment(tokenId, token, to)` | dueño de la inversión | Reclamo (pull) de un inversor. |
| `withdrawTreasury(token, amount, to)` | solo la tesorería de la comunidad (Safe) | La tesorería retira lo acumulado; cualquier otro llamante revierte con `NotAuthorized`. |
| `getClaimablePosition(tokenId, token)`, `getClaimableInvestment(tokenId, token)`, `treasuryAccrual(token)`, `activePositionPoints()`, `investmentToken()` | view | Lecturas de estado. |

El router es **pull-based**: acumula los derechos y cada beneficiario los reclama; no se envía nada automáticamente. Entre los eventos están `RevenueDistributed`, `CohortsAllocated`, `PositionsAllocated`, `TreasuryAllocated`, `ProjectRevenueRouted`, `SuspendedShareToTreasury` y `TreasuryWithdrawn`. Véase [RevenueRouter](../contracts/RevenueRouter.md).

## Reglas de integración

- **Lea la política en ParamController**, por `communityId`; no copie repartos de ingresos ni límites en su propia configuración.
- **No sustituya la autoridad de los contratos** con lógica paralela en el indexador o en la aplicación: una fila indexada es una vista de un evento, no un permiso.
- **Contemple el retraso del indexador**: después de escribir, consulte la ruta correspondiente hasta que muestre el nuevo estado (el Manager lo hace así) en lugar de suponer que la proyección es inmediata.
- **Respete la pausa**: la gobernanza o el administrador pueden pausar los módulos que manejan fondos (`/communities/:communityId/module-pause`); los reclamos, las inversiones, los cierres, los retiros y las liberaciones revierten mientras estén en pausa.
- **Nunca muestre un rendimiento garantizado.** Una cohorte tiene una meta de retorno; los datos anteriores permiten hablar de «progreso de recuperación» y de nada más fuerte.

## Pruebas y despliegue

- Contratos: `pnpm forge:test` (pruebas de Foundry en `test/`).
- Indexador: `pnpm --filter @shift/indexer run test:unit`, `test:integration` y las comprobaciones de compatibilidad `check:events` y `check:compat`.
- Manager: `pnpm --filter @shift/web test:unit`.
- Despliegues y redespliegues: [checklist de redespliegue en Base Sepolia](Base-Sepolia-Redeploy-Checklist.md) y [runbook de validación de administración en Base Sepolia](BaseSepolia-Admin-Validation-Runbook.md).
