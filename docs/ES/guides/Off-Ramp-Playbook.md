# Playbook de off-ramp

> Descripción de proceso; no es asesoramiento legal, impositivo ni financiero. El comportamiento de los contratos corresponde a las ABIs desplegadas al 2026-12-14. Documento complementario: [Nota de diseño de batching](Batching-Design-Note.md).

## Propósito y alcance

Este playbook guía a un admin de comunidad desde un rescate de tokens de la comunidad hasta moneda local usando solo pasos documentados. La conversión de USDC en gasto del mundo real ocurre **fuera de los contratos de Shift**: los contratos llevan el USDC a una cuenta que controla el operador en un off-ramp, y todo lo posterior es entre el operador y el proveedor.

Dentro del alcance: cómo sale el USDC de la tesorería de la comunidad mediante una transferencia gobernada, validada y ejecutada por el Safe, y qué registrar. Fuera del alcance: elegir, integrar o comparar proveedores de off-ramp (este playbook no nombra ninguno), tipos de cambio, comisiones que cobren los proveedores, plazos y cualquier tratamiento legal, impositivo o contable.

> **Cumplimiento:** La custodia, el KYC/AML y los términos difieren según el proveedor y el país y requieren revisión legal antes de que la comunidad use uno; este playbook no nombra ningún proveedor.

La vía con Safe depende del trabajo de tesorería Safe (SHI-244..248). Mientras la tesorería de una comunidad no sea un Safe, solo en staging puede existir una tesorería EOA controlada por el deployer, que debe rotularse "solo staging, no lanzable"; los pasos de abajo describen la vía con Safe. Ver [Tesorería con Safe](Safe-Treasury.md) y el [Runbook de emergencia de tesorería](Treasury-Emergency-Runbook.md).

## Actores

| Actor | Qué hace aquí |
|---|---|
| Admin de la comunidad o gobernanza | Define la política de tesorería (token permitido, destino permitido) y autoriza el gasto: una propuesta de gasto de gobernanza en modo gobernada, una acción de admin en staging administrado por admin |
| Firmantes del Safe | Revisan el payload construido y lo ejecutan desde el Safe. En modo gobernada el Timelock de la comunidad es el dueño y ejecuta cuando la propuesta pasa |
| Dueño de la cuenta de off-ramp del operador | Tiene la cuenta en el proveedor que recibe el USDC y lo convierte según los términos del proveedor. No es un rol de Shift |
| Miembro | Puede rescatar sus propios tokens de la comunidad por USDC hacia su propia wallet; lo que haga después es asunto suyo |

## Precondiciones

1. El token de la comunidad está respaldado 1:1 por USDC y es solo-reserva: `USDC.balanceOf(token) >= totalSupply()`. No tiene excedente para retirar ([CommunityToken](../../EN/contracts/CommunityToken.md)).
2. La tesorería es un Safe protegido por `TreasuryPolicyGuard`. Los fondos están en el Safe, nunca en un contrato de Shift.
3. USDC es un token permitido y la cuenta de off-ramp del operador es un destino permitido en `TreasuryAdapter` (`setTokenAllowed(usdc, true)`, `setDestinationAllowed(account, true)`, ambas restringidas: gobernanza o admin). Permitir un destino es en sí una decisión gobernada: revisar la dirección con cuidado.
4. Se conoce el tope por transacción: `TreasuryAdapter.maxSpendPerTx(token)` devuelve el tope en unidades del token, o `0` cuando no hay tope por transacción configurado. Los límites de gasto son opcionales y vienen APAGADOS; una comunidad que no definió ninguno no tiene ninguno. Las listas permitidas siempre aplican ([TreasuryAdapter](../../EN/contracts/TreasuryAdapter.md)).
5. El Safe tiene USDC suficiente para el monto (ver el paso 1 para saber cómo llega).

## Procedimiento

Cada paso nombra la superficie y la evidencia a conservar.

1. **Llevar USDC al Safe.** Hay dos orígenes, y son distintos:
   - *Fondos de inversores y de ventas.* El dinero de los inversores queda en el escrow de la ronda y se libera al Safe por tramos (el primero al cierre), en la moneda de inversión, por lo que ya es USDC cuando esa es la moneda de inversión. Las ventas se pagan en tokens de la comunidad y se enrutan por el RevenueRouter; su parte de tesorería se acumula en tokens de la comunidad. El Safe retira esa parte con `RevenueRouter.withdrawTreasury(token, amount, safe)` (payload de `TreasuryAdapter.buildRouterTreasuryWithdrawTx`; el receptor queda fijo en el Safe) y luego rescata los tokens de la comunidad con `CommunityToken.redeem(amount)` (payload de `TreasuryAdapter.buildCommunityTokenRedeemTx`). La comisión de rescate se paga al `treasury` del token, que es el Safe, así que vuelve al Safe. Evidencia: los hashes de transacción del Safe, `TreasuryWithdrawn`, `TokensRedeemed`.
   - *Los tokens propios de un miembro.* Un miembro rescata tokens de la comunidad 1:1 por USDC (menos la comisión de rescate) hacia su propia wallet con `CommunityToken.redeem`. Esto no toca la tesorería de la comunidad, y este playbook no promete que todos los miembros puedan convertir a efectivo: el off-ramp desde la wallet del miembro es asunto del propio miembro. Evidencia: `TokensRedeemed`.
2. **Autorizar el gasto.** Una propuesta de gasto de gobernanza, ejecutada por el Timelock y el Safe (SHI-248 es el flujo del Manager), autoriza enviar un monto indicado de USDC a la cuenta de off-ramp del operador. En staging administrado por admin es en cambio una acción de admin. Evidencia: id de la propuesta y su transacción de ejecución, o la transacción del admin.
3. **Validar el payload.** `TreasuryAdapter.validateSpend(usdc, account, amount)` debe devolver `ok` (token permitido, destino permitido, monto dentro del tope cuando hay uno). `buildERC20TransferTx(usdc, account, amount)` devuelve el payload listo para Safe y revierte con `TxValidationFailed(reason)` si el gasto no es válido. `validateSpend` es orientativo: nada obliga a un Safe a usar el constructor, y la aplicación efectiva ocurre en el guard cuando el Safe ejecuta. Evidencia: el resultado `ok` y el payload.
4. **El Safe ejecuta.** Los firmantes del Safe revisan el payload y lo ejecutan desde el Safe (`execTransaction`). El adapter nunca ejecuta nada. El guard vuelve a verificar la transacción (`TreasuryAdapter.isSafeTxAllowed`) y los límites opcionales al momento de la ejecución. Evidencia: el hash de la transacción del Safe y el evento `Transfer` del ERC-20.
5. **El USDC llega a la cuenta del operador.** El operador confirma el depósito en el proveedor (misma red y mismo token que se envió). Evidencia: la confirmación del operador y la referencia del proveedor, guardadas off-chain.
6. **El operador convierte a moneda local** según los términos propios del proveedor. Este paso es totalmente ajeno a Shift. Evidencia: el estado de cuenta del proveedor, guardado off-chain.
7. **Registrar la conversión** en los registros de la comunidad (ver "Evidencia a registrar").

## Qué puede salir mal

| Situación | Dónde se ve | Qué hacer |
|---|---|---|
| El destino no está permitido | `validateSpend` devuelve `DEST_NOT_ALLOWED`; `buildERC20TransferTx` revierte con `TxValidationFailed`; en la ejecución el guard rechaza (`PolicyRejected`) | La gobernanza o el admin llama primero a `setDestinationAllowed`, tras revisar la dirección |
| El token no está permitido | `TOKEN_NOT_ALLOWED` | Permitir USDC con `setTokenAllowed` |
| El monto supera un tope por transacción configurado | `AMOUNT_EXCEEDS_CAP` (el tope es `capBps` del saldo del Safe; es validación orientativa más un chequeo del guard cuando está definido) | Dividir el gasto o pedir a la gobernanza que cambie el tope; un tope de 0 significa sin tope por transacción |
| Un límite de ventana opcional está activo y agotado | El guard revierte con `WindowCapExceeded` o `CapExceeded` | Esperar la ventana o pedir a la gobernanza que cambie el límite |
| La tesorería está pausada | `validateSpend` devuelve `PAUSED`; el guard revierte con `Paused` | Ver el [Runbook de emergencia de tesorería](Treasury-Emergency-Runbook.md); la gobernanza puede reanudar |
| No se alcanza el umbral del Safe | La transacción del Safe no se ejecuta (faltan firmas) | Reunir las firmas faltantes; en modo gobernada el Timelock es el dueño con umbral 1 |
| La propuesta de gasto no se ejecuta | La propuesta todavía no fue encolada o ejecutada | Seguir la propuesta hasta que se ejecute; puede cancelarse en el Timelock |
| El proveedor rechaza o retiene el depósito | Fuera de Shift: el mensaje del propio proveedor | Contactar al proveedor; la transferencia on-chain es definitiva. No asumir que un proveedor acepta todo depósito |
| Red o token equivocado | El proveedor no muestra el depósito | Verificar red, token y dirección antes de enviar; una transferencia a una dirección equivocada no puede ser revertida por los contratos |

## Evidencia a registrar por conversión

- Hashes de transacción: el rescate (si hubo), la propuesta o acción de admin, la transacción del Safe y la transferencia.
- El hash de la transacción del Safe, el monto (unidades del token y monto decimal) y la fecha.
- La entrada de destino permitido vigente (evento `PolicyUpdated` con `DEST`) y quién la autorizó.
- La referencia del proveedor y el resultado en moneda local, guardados off-chain con los registros de la comunidad. No publicar datos personales ni de cuentas on-chain ni en repositorios públicos.

## Notas de honestidad

- Este playbook no da información de rendimientos, tipos de cambio ni plazos, y no afirma que ningún proveedor sea seguro, cumpla la normativa o esté disponible en tu país.
- `TreasuryAdapter` es un validador de políticas y un constructor de payloads listos para Safe. No es una wallet y no ejecuta gastos.
- Los límites de gasto de la tesorería son una política opcional definida por la comunidad, no una regla semanal o porcentual incorporada.
