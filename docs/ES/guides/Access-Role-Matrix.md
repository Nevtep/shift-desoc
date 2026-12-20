# Matriz función-rol de acceso: el único lugar a editar

Cada función externa restringida (`restricted` de AccessManaged) se asigna a un rol del AccessManager. Esa asignación vive en **un solo archivo**:

`apps/web/lib/deploy/access-matrix.json`

Contiene la tabla de ids de rol (`roles`), las entradas cableadas (`entries`: clave del módulo, contrato Solidity, rol, firmas), el módulo que debe tener cada rol (`moduleRoleHolders`) y la lista explícita `unwired`. Las entradas `ADMIN` usan el `ADMIN_ROLE` del AccessManager; el timelock lo recibe en el traspaso a gobernanza, por lo que la matriz es la misma en modo Admin-managed y Governance-managed (es un archivo de datos, no política: el ciclo de autoridad por etapas no cambia).

## Quién la lee

| Consumidor | Cómo |
| --- | --- |
| Wizard de despliegue (`factory-step-executor.ts`) | arma las asignaciones de selectores de `bootstrapAccessAndRuntime` |
| Despliegue Hardhat (`scripts/hardhat/access-matrix.ts` → `wireCommunityRoles`) | `setTargetFunctionRole`, firmas resueltas contra el ABI compilado |
| Inspección de acceso del Manager (`access-inspection.ts`) | `ACCESS_WIRING_CHECKS` |
| `apps/web/scripts/verify-access-wiring.mjs` | verificación on-chain, vía `access-matrix-checks.mjs` |
| Allowlist del compositor de borradores (`pnpm generate:composer-allowlist`) | firmas ADMIN → `timelock-v1.json`, `specs/010.../contracts/*.json` |

## Agregar una función restringida

1. Agregar la función Solidity con `restricted`.
2. Agregar su firma canónica al grupo correcto de `entries` en `access-matrix.json` (mismo módulo y rol; crear un grupo nuevo para un rol nuevo y sumar el id a `roles` y a `scripts/roles.ts` / `contracts/libs/Roles.sol`). Si deliberadamente no se cablea, agregarla a `unwired` con el motivo.
3. `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` para que el ABI empaquetado la incluya.
4. Si es ADMIN y gobernanza debe poder llamarla, ejecutar `pnpm generate:composer-allowlist` y hacer commit de los archivos regenerados.
5. Los **otorgamientos** de rol (qué cuenta tiene un rol no ADMIN) no forman parte de la matriz: siguen en `factory-step-executor.ts` (`roleGrants`) y `community-deploy-lib.ts` (`grantRole`).
6. Ejecutar `pnpm --filter @shift/web test:unit`. `tests/unit/lib/deploy/access-matrix.test.ts` falla si una función `restricted` no está ni en `entries` ni en `unwired`, si una firma no está en el ABI compilado, si los ids de rol se desvían de `scripts/roles.ts`, si la allowlist quedó vieja o si un consumidor vuelve a copiar la lista.

La lista nunca se copia en un consumidor: se deriva del registro.

## Módulos de comercio y proyectos

Estos módulos se despliegan por comunidad. Quién puede llamar a qué, tomado de `access-matrix.json` (verificado contra los contratos):

| Módulo | `ADMIN` (admin en modo Admin-managed, Timelock en modo Governance-managed) | Rol dedicado | Abierto a cualquier wallet o parte |
| --- | --- | --- | --- |
| `StoreCatalog` | `setCommunityActive`, `setStockProvider`, `pause`, `unpause` | `STORE_CHECKOUT_CALLER_ROLE` (19) para `takeUnit` y `restoreUnit`, en manos del Marketplace | `createOffer`, `updateOffer`, `addStock`, `removeStock`: la posición o credencial fijada en SBTPermissions, o la autoridad |
| `Marketplace` | `setRevenueRouter`, `setInvestorApproval`, `proposeCurrency`, `removeCurrency`, `pause`, `unpause` | `COMMERCE_DISPUTES_HOLDER_ROLE` (13) para `holdOrder` y `COMMERCE_DISPUTES_RESOLVER_ROLE` (20) para `onDisputeResolved`, en manos de CommerceDisputes | `purchase`, `settleOrder` (tras la ventana de reclamo), `cancelUndeliveredOrder` (tras el plazo de entrega), `acceptCurrency`, `markOrderDelivered` (titular de la posición de entrega de la oferta, o la autoridad), `fulfillFromProduct` y `cancelFromProduct` (el proveedor de stock de la orden) |
| `CommerceDisputes` | `setDisputeReceiver`, `setArbitrator`, `setDisputeTemplate`, `finalizeDispute`, `cancelDispute`, `submitCommunityEvidence`, `withdrawNative`, `pause`, `unpause` | ninguno | `claimOrder`, `acceptClaimOffer`, `rejectClaimOffer` (el comprador), `acceptClaim`, `offerClaim`, `sendClaimToJury` (la posición o credencial fijada en SBTPermissions, o la autoridad), `closeExpiredClaim` (tras el plazo), `submitEvidence` (las partes), `fundArbitration`, `rule` (solo el árbitro de la disputa) |
| `HousingManager` | `createUnit`, `updateUnit`, `setCommunityTreasury`, `setParamController`, `pause`, `unpause` | `HOUSING_MARKETPLACE_CALLER_ROLE` (14) para `consume` y `onOrderSettled`, en poder del Marketplace | `checkIn`, `checkOut`, `cancelReservation` (solo el huésped) |
| `SBTPermissions` | `setRequirements` | ninguno | solo vistas |
| `PositionSanctions` | `lift` | ninguno | `sanction`: la posición o credencial fijada en SBTPermissions, o la autoridad |
| `ProjectFactory` | `create`, `updateProject`, `setProjectStatus` (no figuran en `entries`: están en `unwired`, así que usan el valor por defecto de AccessManager, `ADMIN_ROLE`) | ninguno | solo vistas |
| `CommunityTokenAddon` (add-on opcional, fuera del Core) | `setAmount` (está en `unwired`: valor por defecto de AccessManager, `ADMIN_ROLE`) | `onTokenIssued` solo desde el contrato de SBT de la comunidad | `payMissed` |

Pausar un módulo que maneja fondos es `ADMIN` en ambos modos. `StoreCatalog`, `Marketplace`, `CommerceDisputes` y `HousingManager` se pueden pausar; los demás no (no manejan fondos).

En el RevenueRouter, el Marketplace tiene `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (6) para `routeRevenue`, y PositionSanctions tiene `REVENUE_ROUTER_SANCTIONS_ROLE` (21) para `suspendPosition` y `resumePosition`. Un CommerceDisputes reemplazado pierde el rol 13 y conserva el rol 20 hasta que se cierren sus reclamos.

## Verificación de trabajo y jurados

Se despliegan por comunidad con la capa de verificación. Tomado de los contratos:

| Módulo | `ADMIN` | Rol dedicado | Abierto a cualquier wallet o parte |
| --- | --- | --- | --- |
| `Engagements` | `updateContracts`, `setVerificationAction`, `setJuryRandomness` | `ENGAGEMENTS_JURY_ASSIGNER_ROLE` (24) para `assignJury`, en manos de JuryRandomness | `submit`, `submitAppeal` (el participante), `verify` y `voteAppeal` (jurados asignados), `resolveExpired`, `resolveExpiredAppeal`, `finalizeVerification`, `retryFraudReport`, `claimVerificationCredit` (un jurado que votó como el resultado final) |
| `VerifierManager` | ninguno | `VERIFIER_MANAGER_CALLER_ROLE` (15) para `freezeJury`, `drawJury` y `reportFraud`, en manos de Engagements | solo vistas |
| `JuryRandomness` | ninguno | `JURY_RANDOMNESS_CALLER_ROLE` (23) para `request`, en manos de Engagements | `rawFulfillRandomWords` (solo el Wrapper), `finishAssignment` (cualquiera) |

Un JuryRandomness reemplazado conserva el rol 24 hasta que ninguna de sus solicitudes esté en espera, y VERIFY falla durante ese tiempo. Ver [JuryRandomness](../contracts/JuryRandomness.md).

## Ofertas de trabajo

Se despliega por comunidad con la capa de coordinación. La columna `ADMIN` se toma de `access-matrix.json`; el resto, del contrato:

| Módulo | `ADMIN` | Posición o credencial en SBTPermissions, o la autoridad | Abierto a cualquier wallet o parte |
| --- | --- | --- | --- |
| `WorkOffers` | `setArbitrator`, `pause`, `unpause` | `chooseWorker`, `accept`, `object`, `submitEvidence`, `cancel`, solo para ofertas de la tesorería; en la oferta de un miembro, solo ese miembro | `publish` (tesorería o miembro), `take` (miembro o trabajador elegido), `giveBack`, `deliver`, `disputeRejection` y `submitEvidence` (el trabajador), `startReview`, `settle`, `reopen` (cualquiera), `rule` (solo el árbitro de la oferta) |

`WorkOffers` se puede pausar, y su pausa solo detiene `publish` y `take`. No tiene ningún rol en otros módulos. Ver [WorkOffers](../contracts/WorkOffers.md).

## Módulos de inversores

Se despliegan por comunidad con la capa económica. Tomado de `access-matrix.json`:

| Módulo | `ADMIN` | Rol dedicado | Abierto a cualquier wallet o parte |
| --- | --- | --- | --- |
| `InvestmentCohortManager` | `createRound`, `submitMilestone`, `setArbitrator`, `pause`, `unpause` | ninguno | `invest`, `closeRound` (alcanzado el monto objetivo o vencido el plazo), `withdraw`, `objectMilestone` (inversores), `requestArbitration` (cualquiera que pague el costo, dentro de `ARBITRATION_REQUEST_PERIOD`, 30 días, desde la objeción), `finalizeMilestone`, `rule` (solo el árbitro) |
| `CohortRegistry` | `setInvestorApproval` (una vez), `setRevenueRouter` y `setCohortManager` (después de la primera vez, solo con `InvestorApproval.isApproved`), `setParamController`, `pause`, `unpause` | `COHORT_INVESTMENT_RECORDER_ROLE` (2) para `createCohort`, `addInvestment`, `closeRound`, `failRound`, `release`, `stopReleases`, en manos del InvestmentCohortManager; `COHORT_REVENUE_ROUTER_ROLE` (1) para `markRecovered`, en manos del RevenueRouter. Ambos verifican además la dirección exacta configurada | solo vistas |
| `InvestorApproval` | ninguno | `INVESTOR_APPROVAL_OBJECTION_ROLE` (22) para `openObjection`, en manos del Marketplace | `approve` y `object` (inversores de una cohorte a la que se le debe) |
| `Marketplace` (monedas) | `setInvestorApproval` (una vez), `setRevenueRouter` (después de la primera vez, solo con `InvestorApproval.isApproved`), `proposeCurrency`, `removeCurrency` | ninguno | `acceptCurrency` (tras la ventana de objeción, salvo que los inversores la hayan bloqueado) |

## Rol de guardián de tesorería

`TREASURY_GUARDIAN_ROLE = 18` (`contracts/libs/Roles.sol`, `scripts/roles.ts`, `roles` en `access-matrix.json`). Solo permite a sus titulares llamar a `TreasuryPolicyGuard.pause()`; el guard verifica `hasRole` directamente, por lo que no se asigna ningún selector. Las operaciones de administración de `TreasuryPolicyGuard` son `ADMIN` y se agregan a `entries` en el freeze gate (ver SHI-244, "Integration wiring needed at freeze"). Ver [Tesorería Safe](Safe-Treasury.md).
