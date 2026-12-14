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

`capBps == 0` significa **sin límite por transacción** en la ruta del Safe (`isSafeTxAllowed`). El límite por ventana vive en el guard (`TREASURY_WINDOW_BPS`, `TREASURY_WINDOW_ABS` por token; apagado por defecto). El `validateSpend` heredado sigue devolviendo `CAP_NOT_SET` cuando `capBps == 0` (la limpieza SHI-294 lo revisa).

### Endurecimiento de `setCallAllowed`

Destinos prohibidos: el Safe, el guard, el adapter, el AccessManager, el Timelock y el ParamController. Selectores prohibidos en esta vía: `transfer`, `transferFrom`, `approve`, `increaseAllowance` (tienen formas dedicadas). Todo destino registrado recibe confianza sobre los fondos que pueda retirar del Safe.

## `isSafeTxAllowed(to, value, data, operation) -> (ok, reason)`

Permite exactamente:

1. `ERC20.transfer(recipient, amount)` sobre un token permitido hacia un destino permitido (tope solo si `capBps > 0`);
2. `ERC20.approve(spender, amount)` sobre un token permitido, spender = adaptador de bóveda o destino registrado (tope solo si `capBps > 0`);
3. `RevenueRouter.withdrawTreasury(token, amount, to)` registrado con `setCallAllowed`, solo con `to == Safe`;
4. cualquier otro `(target, selector)` registrado con `setCallAllowed` (valor 0, Call).

Todo lo demás se rechaza con un motivo: `TREASURY_NOT_SET`, `VALUE_NOT_ZERO`, `OP_NOT_CALL`, `BAD_CALLDATA`, `TOKEN_NOT_ALLOWED`, `DEST_NOT_ALLOWED`, `ADAPTER_NOT_ALLOWED`, `AMOUNT_EXCEEDS_CAP`, `CALL_NOT_ALLOWED`, `ROUTER_TO_NOT_SAFE`. El Manager usa esta vista para simular la decisión exacta del guard.

El token de la comunidad es un token permitido y `CommunityToken.redeem(uint256)` es una llamada registrada, de modo que el Safe puede canjear tokens de la comunidad por USDC.

## Constructores de payload (todos `view`)

- `buildSafeExecTx(to, value, data)`: `(safe, 0, calldata de execTransaction)` con la firma pre-validada del Timelock (`bytes32(owner) | 0 | 0x01`, parámetros de gas en cero). Sin ronda de firmas: el Timelock es el único dueño, umbral 1.
- `buildSafeExecTxFor(owner, to, value, data)`: igual para un dueño explícito (fase administrada).
- Constructores heredados: `buildERC20TransferTx`, `buildSetRequestBountyTx`, `buildVaultDepositTx`, `buildVaultWithdrawTx`.

Los constructores revierten con `TxValidationFailed(reason)`; un destino permitido en la misma propuesta aún no lo está cuando el Manager arma el payload, por eso las propuestas "permitir destino + pagar" codifican la llamada al Safe directamente (el guard lee la lista al ejecutar).
