# Tesorería con Safe

La tesorería de la comunidad es un **Safe v1.5.0 (SafeL2)**. El Timelock de la comunidad es su único dueño (umbral 1) cuando manda la gobernanza. Los fondos nunca quedan en un contrato de Shift: `TreasuryAdapter` guarda la política, `TreasuryPolicyGuard` la aplica al ejecutar y `SafeHandoffHelper` hace el traspaso de propiedad.

> **Se requiere auditoría independiente antes de cualquier despliegue en mainnet** (TreasuryPolicyGuard, cambios de TreasuryAdapter, SafeHandoffHelper). Solo Base Sepolia hasta entonces; el flujo de despliegue rechaza la cadena 8453.

> **Los límites de gasto son opcionales y vienen APAGADOS.** Una comunidad que no define límites no tiene ninguno; las listas permitidas (tokens, destinos, llamadas registradas) siempre aplican.

## Piezas

| Pieza | Rol |
| --- | --- |
| Safe v1.5.0 SafeL2 (canónico, constantes públicas en `config/safe-deployments.json`, verificadas por codehash) | Custodia los fondos |
| `TreasuryAdapter` | Política estática y constructores de payload para el Safe ([referencia](../contracts/TreasuryAdapter.md)) |
| `TreasuryPolicyGuard` | Guard de transacciones **y** de módulos del Safe; bloquea todo lo que el adapter no permita |
| `SafeHandoffHelper` | Destino de delegatecall sin estado: agrega el Timelock, quita a los demás dueños y deja umbral 1 |

## Qué aplica el guard

- **Política.** Cada transacción del Safe se verifica con `TreasuryAdapter.isSafeTxAllowed`; si revierte, se rechaza.
- **Límites opcionales.** `capBps` por transacción (adapter) y tope por ventana (`TREASURY_WINDOW_BPS`, `TREASURY_WINDOW_ABS` por token; claves de ParamController, 0 = apagado). Se contabiliza por diferencia de saldo; los tokens sin límite activo nunca se leen.
- **Reentrancia.** `execTransaction` no tiene bloqueo en Safe v1.5.0, por eso el guard lleva su propia bandera.
- **Invariantes tras cada transacción.** Dueños, fallback handler, guard, module guard y módulos habilitados deben quedar iguales salvo que una operación administrativa anunciada lo permita. Todo módulo habilitado debe estar en la lista permitida del guard.
- **Operaciones administrativas anunciar-y-ejecutar.** Demora de 2 días, gracia de 14; el hash es `keccak256(abi.encode(to, value, data, operation))`. ADMIN puede cancelarlas.
- **Pausa.** El guardián (`TREASURY_GUARDIAN_ROLE = 18`) puede pausar hasta 7 días con 3 días de enfriamiento; ADMIN pausa cuando quiera; solo ADMIN reanuda.
- **Traspaso.** El único delegatecall permitido es al helper, con calldata exactamente `completeHandoff(<timelock vinculado>)`, solo en estado administrado.

## Ciclo de vida

1. **Administrado (staging).** Safe creado con el deployer como único dueño; guard instalado **primero el module guard y después el de transacciones** (la primera instalación no está protegida porque el slot está vacío); `setGuard` en el adapter; tokens, destinos y llamadas registradas configurados.
2. **Gobernanza.** El traspaso con el helper deja dueños `[Timelock]`, umbral 1. El gasto pasa por una propuesta: el Timelock llama `execTransaction` con firma pre-validada (`TreasuryAdapter.buildSafeExecTx`).
3. **Canje.** El token de la comunidad es un token permitido y `CommunityToken.redeem(uint256)` es una llamada registrada, así que el Safe puede canjear tokens por USDC. El token es solo reserva.

## Fuera de alcance

Cambiar guard, módulos o dueños solo es posible mediante una operación administrativa anunciada. Esta guía no cubre una vía de emergencia del token; ver el [runbook de emergencia](Treasury-Emergency-Runbook.md) para los controles de tesorería.

## Notas de endurecimiento (revisión independiente del PR #186)

- **Sin EIP-1271.** El Safe de tesorería usa el fallback handler que solo atiende callbacks de tokens, nunca el handler de compatibilidad. Las aprobaciones por firma (ERC-2612 permit, Permit2, cualquier consumidor de `isValidSignature`) no pueden crear allowances por fuera del guard porque no pasan por `execTransaction`. `approveHash` solo preaprueba hashes de transacciones del Safe, que igual se ejecutan a través del guard. Riesgo residual: un token o protocolo que acepta una firma EOA simple del dueño no queda cubierto mientras el dueño sea el EOA del deployer; el Timelock es un contrato y no tiene esa firma.
- **Helper fijado.** El guard guarda el code hash de `SafeHandoffHelper` y lo vuelve a verificar antes del único delegatecall permitido; el deploy rechaza un helper distinto del artefacto compilado.
- **Los parámetros de tiempo están acotados** (mínimo 1 hora; demora administrativa hasta 30 días, pausa hasta 14 días, enfriamiento hasta 30 días). Una pausa nunca acorta una pausa activa.
- **Los anuncios se consumen solo si la llamada al Safe tiene éxito.** Una llamada interna fallida (con `safeTxGas`) deja el anuncio utilizable hasta que termine su gracia.
- **Las llamadas permitidas** no pueden apuntar al registry, Governor, Timelock, ParamController, adapter, guard, helper ni al Safe, y un token de la comunidad solo se puede llamar mediante `redeem`.
- **Casos límite de la contabilidad.** Un allowance otorgado con los límites apagados sigue siendo utilizable cuando se encienden, y un `approve` se cobra completo al momento de aprobarlo (no cuando se gasta).
- **Un solo firmante.** Los scripts de traspaso asumen que el deployer es el único dueño con umbral 1; un Safe administrado con varios dueños necesita su propio flujo de firmas.
- **Congelamiento por guardián.** Un guardián puede congelar las salidas hasta 7 de cada 10 días (7 días de pausa, 3 de enfriamiento). ADMIN puede reanudar en cualquier momento y revocar el rol del guardián en la misma propuesta; usar varios guardianes independientes para tener disponibilidad.
