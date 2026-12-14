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

## Relacionado

- El token de la comunidad tiene su propio interruptor de pausa (separado de la tesorería; no congela el Safe).
- Retirar USDC a moneda local es una propuesta de gasto común a través del Safe; ver el playbook de off-ramp.
