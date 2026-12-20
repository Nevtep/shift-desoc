# TreasuryAdapter

## Propósito

`TreasuryAdapter` es la **fuente de política estática** de la tesorería de una comunidad y el constructor de payloads listos para el Safe. Nunca custodia fondos ni ejecuta transferencias: la tesorería es un **Safe v1.5.0 (SafeL2)** cuyo único dueño es el Timelock de la comunidad, y `TreasuryPolicyGuard` aplica la política al ejecutar leyendo este contrato.

Ver la [guía Safe-Treasury](../guides/Safe-Treasury.md) para el modelo completo (aprovisionamiento, guard, traspaso, controles de emergencia).

> Se requiere auditoría independiente antes de cualquier despliegue en mainnet (guard, cambios del adapter y `SafeHandoffHelper`). Solo Base Sepolia hasta entonces.

## Política que guarda

| Política | Setter (`restricted` de AccessManager; Timelock en modo gobernanza) | Lectura |
| --- | --- | --- |
| Tokens permitidos (máx. 16, enumerable) | `setTokenAllowed(token, allowed)` | `tokenAllowed`, `allowedTokens()` |
| Destinos permitidos (receptores de `transfer` ERC-20) | `setDestinationAllowed(target, allowed)` | `destinationAllowed` |
| Adaptadores de bóveda (spenders válidos de `approve`) | `setVaultAdapterAllowed(adapter, allowed)` | `vaultAdapterAllowed` |
| Llamadas registradas `(target, selector)` | `setCallAllowed(target, selector, allowed)` | `callAllowed` |
| Tope por transacción, bps del saldo del Safe | `setCapBps(token, bps)` | `capBps`, `maxSpendPerTx` |
| Guard de política (una sola vez) | `setGuard(guard)` | `guard()`, evento `GuardSet` |

Cada setter emite `PolicyUpdated(communityId, kind, target, value)`; `setCallAllowed` usa `kind = "CALL"` y `value = (uint32(selector) << 1) | allowed`.

### Los límites son opcionales y vienen APAGADOS

`capBps == 0` significa **sin límite por transacción** en la ruta del Safe (`isSafeTxAllowed`). El límite por ventana vive en el guard (`TREASURY_WINDOW_BPS`, `TREASURY_WINDOW_ABS` por token; apagado por defecto). `validateSpend` sigue la misma regla: `capBps == 0` significa sin tope por transacción y la llamada no se rechaza por ello (`CAP_NOT_SET` queda en el ABI pero nunca se devuelve).

`capBps` es **orientativo**: limita una sola transacción a una fracción del saldo del Safe, viene apagado por defecto y nada obliga a un Safe a usar los constructores del adapter. El contrato **no** implementa una regla de "1 gasto por semana / 10% de la tesorería"; esa afirmación se eliminó. La protección de los inversores viene de las rondas en escrow que se liberan por tramos a medida que se cumplen los hitos, juzgados por un jurado cuando los inversores objetan (ver [InvestmentCohortManager](InvestmentCohortManager.md)), no de un tope de gasto de la tesorería.

### Endurecimiento de `setCallAllowed`

Destinos prohibidos: la dirección cero, el Safe, el guard, el adapter, el AccessManager, el Timelock, el ParamController, el CommunityRegistry, el Governor y el helper de traspaso del guard. Selectores prohibidos en esta vía: `transfer`, `transferFrom`, `approve`, `increaseAllowance` (tienen formas dedicadas). Un token permitido no puede registrarse como destino de llamada con ningún selector: solo se mueve con las formas `transfer` y `approve`. El orden no importa: si un token se permite después de registrar una de sus llamadas, `isSafeTxAllowed` rechaza esa llamada (`CALL_NOT_ALLOWED`) mientras el token siga permitido; `callAllowed` sigue devolviendo `true`, porque solo lee el registro. Todo destino registrado recibe confianza sobre los fondos que pueda retirar del Safe.

## `isSafeTxAllowed(to, value, data, operation) -> (ok, reason)`

Permite exactamente:

1. `ERC20.transfer(recipient, amount)` sobre un token permitido hacia un destino permitido (tope solo si `capBps > 0`);
2. `ERC20.approve(spender, amount)` sobre un token permitido, spender = adaptador de bóveda o destino registrado (tope solo si `capBps > 0`);
3. `RevenueRouter.withdrawTreasury(token, amount, to)` registrado con `setCallAllowed`, solo con `to == Safe`;
4. cualquier otro `(target, selector)` registrado con `setCallAllowed` cuyo destino no sea un token permitido (valor 0, Call).

Todo lo demás se rechaza con un motivo: `TREASURY_NOT_SET`, `VALUE_NOT_ZERO`, `OP_NOT_CALL`, `BAD_CALLDATA`, `TOKEN_NOT_ALLOWED`, `DEST_NOT_ALLOWED`, `ADAPTER_NOT_ALLOWED`, `AMOUNT_EXCEEDS_CAP`, `CALL_NOT_ALLOWED`, `ROUTER_TO_NOT_SAFE`. El Manager usa esta vista para simular la decisión exacta del guard.

`isSafeTxAllowed` es solo la política estática; la pausa del adapter no cambia su respuesta (el guard tiene su propia pausa).

### Cobrar los ingresos por ventas

El despliegue registra `RevenueRouter.withdrawTreasury` como llamada permitida, así que el Safe puede cobrar su parte de las ventas desde el primer día, sin ninguna configuración adicional. El router **no** es un destino permitido, y no debe serlo: los tokens enviados directamente al router se pierden, y `withdrawTreasury` no lo necesita. El cobro funciona con cualquier moneda que el router le deba a la tesorería, también con una que todavía no es un token permitido; el Safe no puede gastar esa moneda hasta que se la permita.

### Financiar una oferta de trabajo

El despliegue registra `WorkOffers.publish` como llamada permitida. El Safe financia una oferta con dos transacciones: `approve(workOffers, amount)` sobre un token permitido, y después `publish`. Con un límite por ventana activo, el guard cuenta la aprobación y la transferencia, así que la oferta usa **el doble de su monto** del límite. El tope por transacción comprueba cada transacción por separado. Las devoluciones vuelven al Safe y no restituyen nada del límite. Ver [WorkOffers](WorkOffers.md).

## Constructores de payload (todos `view`)

- `buildSafeExecTx(to, value, data)`: `(safe, 0, calldata de execTransaction)` con la firma pre-validada del Timelock (`bytes32(owner) | 0 | 0x01`, parámetros de gas en cero). Sin ronda de firmas: el Timelock es el único dueño, umbral 1.
- `buildSafeExecTxFor(owner, to, value, data)`: igual para un dueño explícito (fase administrada).
- `buildRouterTreasuryWithdrawTx(router, token, amount)`: calldata de `RevenueRouter.withdrawTreasury(token, amount, safe)`; el receptor queda fijo en el Safe. Da la misma respuesta que `isSafeTxAllowed`: la llamada debe estar registrada con `setCallAllowed`, y el router no tiene que ser un destino permitido.
- Constructores que validan contra `validateSpend`: `buildERC20TransferTx`, `buildVaultDepositTx` y `buildVaultWithdrawTx`.

Los constructores revierten con `TxValidationFailed(reason)`; un destino permitido en la misma propuesta aún no lo está cuando el Manager arma el payload, por eso las propuestas "permitir destino + pagar" codifican la llamada al Safe directamente (el guard lee la lista al ejecutar).

## Pausa (SHI-284)

`pause()`/`unpause()` son `restricted` (ADMIN por defecto). Mientras está pausado, `validateSpend` devuelve `(false, "PAUSED")` y `buildERC20TransferTx`, `buildVaultDepositTx` y `buildVaultWithdrawTx` revierten. El adapter no guarda ni mueve fondos, así que **pausarlo solo detiene la generación de payloads con esos constructores; no impide que un Safe ejecute una transacción construida antes.** El freno del Safe en sí es la pausa de guardián del guard (ver el [Runbook de emergencia de tesorería](../guides/Treasury-Emergency-Runbook.md)).

## Off-ramp

Convertir USDC de la tesorería en gasto del mundo real es externo a los contratos: una propuesta, validación del adapter y del guard, ejecución del Safe y una transferencia de USDC a la cuenta de off-ramp del operador. La custodia, el KYC y los términos varían según el proveedor y requieren revisión legal; no se recomienda ningún proveedor y no hay código on-chain para ello.

## Eventos

`PolicyUpdated(communityId, kind, target, value)` y `GuardSet(communityId, guard)`, más los `Paused`/`Unpaused` de OpenZeppelin. El antiguo evento `TxBuilt` se eliminó (nunca se emitía).
