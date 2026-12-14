# Nota de diseño de batching

> Descripción de proceso; no es asesoramiento legal, impositivo ni financiero. El comportamiento de los contratos corresponde a las ABIs desplegadas al 2026-12-14. Documento complementario: [Playbook de off-ramp](Off-Ramp-Playbook.md).

## Decisión

No hay un `execute` genérico en `CommunityRegistry`. Se usan funciones atómicas hechas a medida, batching de wallet con EIP-5792, propuestas multi-llamada del Governor, MultiSend de Safe y `Multicall` de OpenZeppelin dentro de un contrato donde haga falta.

Esto deja registrada la decisión (owner, 2026-12) para que deje de proponerse de nuevo. No agrega contratos ni código. Ver [CommunityRegistry](../../EN/contracts/CommunityRegistry.md).

## Por qué no hay un `execute` genérico en el registry

Una función del registry que reenvíe una llamada arbitraria convierte al registry en quien llama. El contrato destino ve entonces `msg.sender == CommunityRegistry`, no al usuario:

- Las compuertas basadas en `msg.sender` dejan de funcionar como se espera. `CredentialManager.isMember(account)`, `canCall` del AccessManager y los chequeos de roles, y el modificador restricted de las funciones de los módulos evalúan al registry. O fallarían para usuarios legítimos o, peor, pasarían para todos porque el registry tiene roles en el AccessManager de la comunidad.
- El registry se volvería un confused deputy: cualquiera autorizado a usar `execute` podría orientar llamadas que solo debería hacer la propia autoridad del registry, incluidas funciones restringidas.
- Cada módulo tendría que razonar sobre "llamado a través del registry" como caso especial.

Es un argumento de diseño, no una prueba de código: se desprende de cómo Solidity y el AccessManager tratan a `msg.sender`. Los mecanismos de abajo mantienen intacta la identidad de quien llama o ponen el lote bajo una autoridad explícita.

## Los mecanismos

| Mecanismo | Usarlo cuando | Ejemplo en Shift |
|---|---|---|
| Función atómica hecha a medida | Un flujo que debe ser todo o nada es lo bastante común como para merecer su propia función | Acuñar tokens de la comunidad y pagar una oferta en una transacción (`Marketplace.purchaseWithBacking`, SHI-291); depósito del inversor más SBT de inversión en una llamada (`InvestmentCohortManager.invest`, SHI-289) |
| EIP-5792 `wallet_sendCalls` | Un usuario firma varias llamadas a distintos contratos y la wallet puede agruparlas | `approve` más una compra desde el Manager. Detectar con `wallet_getCapabilities`; si la wallet o la cadena no lo soporta, volver a dos transacciones. El Manager todavía no lo usa (ver SHI-319) |
| Propuesta multi-llamada del Governor | La gobernanza quiere que varias acciones pasen o fallen juntas | `ShiftGovernor.propose(targets, values, calldatas, description)` recibe arreglos, así que una propuesta puede definir varios parámetros o llamar a varios módulos; el Timelock los ejecuta en orden |
| MultiSend de Safe | El Safe (tesorería) ejecuta varias operaciones como un lote | El MultiSend de Safe se ejecuta por `delegatecall`. El guard de la tesorería de la comunidad rechaza toda operación que no sea un `Call` simple (`TreasuryAdapter.isSafeTxAllowed` exige `Call`; el único delegatecall que el guard permite es el helper de traspaso de una sola vez), así que MultiSend **no está disponible para la tesorería de la comunidad hoy**. Los lotes de tesorería son varias transacciones separadas del Safe, o una propuesta de gobernanza con varias acciones ([Tesorería con Safe](Safe-Treasury.md)). Sirve para un Safe que no sea la tesorería de la comunidad |
| `Multicall` de OpenZeppelin dentro de un contrato | Las funciones propias de un contrato las agrupa el mismo llamador | Un módulo que expone varias de sus propias funciones para llamarlas juntas. Hoy ningún contrato de Shift hereda `Multicall`; agregarlo es una decisión por contrato |

Notas sobre `Multicall`: ejecuta cada llamada como un `delegatecall` al propio contrato, por lo que `msg.sender` se conserva en cada llamada interna (verificado contra OpenZeppelin Contracts 5.4.0, `utils/Multicall.sol`, que además agrega el sufijo de contexto ERC-2771 cuando se usa un forwarder de confianza). Por eso es seguro para las compuertas del propio contrato, y también por eso el contrato debe estar escrito para esto: cualquier función alcanzable por `multicall` puede llamarse en lote, y una función que asume una llamada por transacción (por ejemplo un chequeo hecho una vez por llamada, o la contabilidad de `msg.value`) requiere cuidado, porque `msg.value` es compartido por todas las llamadas internas.

## Tabla de decisión

| Quiero ... | Usar ... |
|---|---|
| Que un miembro compre una oferta desde USDC en un paso | La función atómica `purchaseWithBacking` |
| Que un inversor entre a una cohorte con una transacción | La función atómica `invest` |
| Aprobar un token y llamar a un contrato desde el Manager con un solo aviso de la wallet | EIP-5792 `wallet_sendCalls`, con respaldo a dos transacciones |
| Cambiar varios parámetros o llamar a varios módulos, con aprobación de la comunidad | Una propuesta multi-llamada del Governor |
| Correr varias operaciones de tesorería desde el Safe de la comunidad | Transacciones separadas del Safe, o una propuesta de gobernanza con varias acciones (el guard rechaza MultiSend) |
| Agrupar varias funciones de un contrato para el mismo llamador | `Multicall` de OpenZeppelin en ese contrato |
| Llamar a cualquier función de cualquier módulo desde el registry | No soportado: usar el punto de entrada del propio módulo o uno de los mecanismos de arriba |

## No recomendaciones explícitas

- Ningún forwarder genérico ni función de llamada arbitraria en `CommunityRegistry` ni en ningún otro contrato compartido.
- Ninguna meta-transacción ni relayer: fuera de alcance por ahora. Un forwarder de confianza cambiaría quién es `msg.sender` para cada módulo y necesita su propio diseño.
- Ningún contrato de batching nuevo. Si un flujo concreto sigue necesitando un lote, darle una función atómica hecha a medida.
