# Runbook de emergencia de la tesorería

Para comunidades cuya tesorería es un Safe protegido por `TreasuryPolicyGuard` (ver [Tesorería con Safe](Safe-Treasury.md)).

> Se requiere auditoría independiente antes de cualquier despliegue en mainnet del guard, los cambios del adapter y `SafeHandoffHelper`. Solo Base Sepolia hasta entonces.

## Poderes de un vistazo

| Quién | Puede | No puede |
| --- | --- | --- |
| Guardián (`TREASURY_GUARDIAN_ROLE = 18`) | `pause()` de salidas por `TREASURY_PAUSE_SECONDS` (7 días por defecto); volver a pausar solo tras `TREASURY_REPAUSE_COOLDOWN` (3 días) | reanudar, gastar, cambiar política, anunciar o cancelar operaciones administrativas, escribir en ParamController |
| Gobernanza (ADMIN, el Timelock) | pausar cuando quiera (ignora el enfriamiento), `unpause()`, cambios de política, operaciones administrativas anunciadas | cambiar guard o módulos sin anunciarlo antes |
| Cualquiera | leer `isPaused()`, `repauseAvailableAt()`, `adminOpEta(hash)` | |

La pausa bloquea solo salidas. Las entradas, las operaciones administrativas anunciadas y las propuestas siguen funcionando, de modo que una tesorería pausada siempre puede recuperarse. La pausa expira sola: la gobernanza siempre tiene una ventana para actuar.

Parámetros (ParamController, por comunidad): `TREASURY_PAUSE_SECONDS`, `TREASURY_REPAUSE_COOLDOWN`, `TREASURY_ADMIN_DELAY` (2 días por defecto; gracia de 14 días).

## Escenarios

**a) Un destino permitido está comprometido**
1. Un guardián llama `TreasuryPolicyGuard.pause()`. Evento `TreasuryPaused(communityId, by, until)`.
2. La gobernanza propone `TreasuryAdapter.setDestinationAllowed(dest, false)`. Evento `PolicyUpdated(communityId, "DEST", dest, 0)`.
3. Ejecutada la propuesta, la gobernanza llama `unpause()` (evento `TreasuryUnpaused`) o deja expirar la pausa.

**b) Una propuesta de gasto maliciosa está en cola en el Timelock**
Cancelarla con `cancel(id)` del Timelock (rol CANCELLER, en manos del Governor): eventos `Cancelled` en el Timelock y `ProposalCanceled` en el Governor. Pausar antes es opcional; el gasto no puede ejecutarse una vez cancelado.

**c) El guard está trabado o tiene un bug**
1. La gobernanza propone `announceAdminOp(hash)` con `hash = adminOpHash(safe, 0, calldata de setGuard(nuevoGuard), Call)`. Evento `AdminOpAnnounced(communityId, opHash, eta)`.
2. Esperar `TREASURY_ADMIN_DELAY`. Ejecutar antes revierte `AdminOpTooEarly`.
3. Dentro de 14 días el Timelock ejecuta `Safe.execTransaction(setGuard(nuevoGuard))` a través del guard viejo. Eventos `AdminOpExecuted` y `ChangedGuard` del Safe. Pasada la gracia el anuncio expira (`AdminOpExpired`) y hay que repetirlo.
4. Esta vía no lee ningún contrato externo, así que funciona aunque el adapter o ParamController estén rotos.

**d) Un módulo habilitado está comprometido**
Anunciar `disableModule(prevModule, module)` (mismo procedimiento que c), ejecutarlo y luego quitar el módulo de la lista con `setAllowedModule(module, false)`. Mientras un módulo no listado siga habilitado, todo gasto falla por diseño.

**e) Se compromete la clave de un guardián**
Revocar por gobernanza: `revokeRole(18, guardian)` del AccessManager. Un guardián comprometido solo puede pausar; la pausa expira y no puede extenderse durante el enfriamiento.

**f) Activar (o desactivar) los límites opcionales**
Los límites son opcionales y vienen apagados. La gobernanza define `TREASURY_WINDOW_BPS` (y `TREASURY_WINDOW_SECONDS`) o `TREASURY_WINDOW_ABS` por token en ParamController, y `TreasuryAdapter.setCapBps(token, bps)` para un tope por transacción. Volver a poner 0 apaga el límite; los tokens sin límite activo nunca los lee el guard.

**g) Reemplazar guardianes**
`grantRole(18, nuevoGuardian, 0)` y `revokeRole(18, viejoGuardian)` mediante una propuesta normal. No hay lista de miembros on-chain: el Manager la deriva de los eventos `RoleGranted` y `RoleRevoked`.

**h) Detener un módulo que maneja fondos (no el Safe)**
Cada módulo tiene su propio `pause()`/`unpause()`, `restricted` (ADMIN por defecto: el Timelock en modo gobernanza, el deployer en modo administrado); la velocidad de emergencia en modo gobernanza es por tanto una propuesta más la demora del Timelock, salvo que el AccessManager asigne el selector a un rol más rápido. Pausar no mueve fondos ni extiende ningún plazo. Qué detiene cada uno:

| Módulo | Puntos de entrada pausados | Siguen disponibles |
| --- | --- | --- |
| `StoreCatalog` | `createOffer` | cambios de precio y stock, tomar y devolver unidades |
| `RevenueRouter` | `routeRevenue`, `claimPosition`, `claimInvestment`, `withdrawTreasury` | `registerPosition`, `unregisterPosition`, `suspendPosition`, `resumePosition` |
| `Marketplace` | `purchase`, `cancelUndeliveredOrder`, `settleOrder`, `cancelFromProduct`, `onDisputeResolved` | marcar una entrega, abrir un reclamo (`holdOrder`) |
| `HousingManager` | `consume` (creación de reservas), `cancelReservation`, `onOrderSettled` | |
| `CommerceDisputes` | `finalizeDispute`, `cancelDispute`, el callback `rule` del árbitro | `claimOrder` y las respuestas a un reclamo, siempre que no lo cierren mientras el Marketplace está pausado |
| `InvestmentCohortManager` | `createRound`, `invest`, `closeRound`, `withdraw`, `submitMilestone`, `finalizeMilestone` | `objectMilestone`, `requestArbitration`, el callback `rule` del árbitro |
| `CohortRegistry` | `createCohort`, `addInvestment`, `markRecovered` | el registro de cierres, liberaciones y reembolsos de rondas |
| `WorkOffers` | `publish`, `take` | todo lo demás: entregas, revisiones, disputas, el callback `rule` del árbitro, liquidaciones y devoluciones |
| `TreasuryAdapter` | `validateSpend` devuelve `PAUSED` y los constructores de payload revierten | `isSafeTxAllowed`; **no** detiene una transacción del Safe construida antes |

Una compra que necesita un router pausado revierte completa. Una pausa larga puede dejar órdenes sin liquidar o ventanas de reclamo vencidas; no se extiende ninguna ventana. Para detener el Safe en sí, usa la pausa del guard (escenarios a y e). Para reemplazar un módulo, despliega uno nuevo y repunta su dirección en el registro de la comunidad; el estado no migra y los roles deben otorgarse de nuevo.

## Relacionado

- Retirar USDC a moneda local es una propuesta de gasto común a través del Safe; ver el playbook de off-ramp.
