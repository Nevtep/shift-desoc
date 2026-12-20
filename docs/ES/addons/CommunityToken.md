# Add-on: Token de la Comunidad

> **Esto es un add-on, no forma parte del Core de Shift.** Una comunidad puede funcionar sin él. El wizard de despliegue no lo crea y ningún contrato del Core lo conoce. Usa el conector descrito en [ValuableActionSBT](../contracts/ValuableActionSBT.md).

## Qué Es

`CommunityTokenAddon` es un ERC20 de una comunidad. Cuando se aprueba una acción valiosa, quien la hizo recibe el SBT como siempre y, en la misma transacción, la cantidad de tokens que la comunidad definió para esa acción.

- **No tiene respaldo ni tope de emisión.** No hay una reserva detrás y nadie está obligado a recomprarlo. Nada garantiza que valga algo ni que alguien lo acepte.
- **Solo se puede emitir con acciones aprobadas.** No tiene dueño, ni rol de emisor, ni emisión inicial. La gobernanza tampoco puede emitirlo.
- Se puede transferir libremente y tiene 18 decimales. El nombre y el símbolo se eligen al crearlo y no se pueden cambiar.

## Qué Paga y Qué No

| SBT | Tokens |
|---|---|
| WORK, con una cantidad definida para su acción | Esa cantidad, a su titular |
| WORK, sin cantidad definida | Ninguno |
| Posiciones, roles, credenciales, inversiones | Ninguno |

Verificar también es una acción valiosa: un jurado que votó igual que el resultado final puede reclamar un SBT WORK de la acción de verificación. Solo paga si la comunidad define una cantidad para esa acción.

El token paga todo SBT WORK, también uno emitido sin un engagement por una cuenta a la que la comunidad le permitió emitirlos (`VALUABLE_ACTION_REGISTRY_ISSUER_ROLE`). Ese rol se debe otorgar con cuidado.

## Cantidades

`setAmount(actionTypeId, amount)` define cuánto paga cada aprobación de una acción. Solo puede llamarla la autoridad de la comunidad: el administrador y, después del traspaso, la gobernanza. La cantidad se expresa en la unidad mínima del token (18 decimales).

- Un cambio vale solo para las aprobaciones siguientes. Un SBT ya emitido conserva la cantidad que estaba vigente, aunque se pague después.
- Cero deja de pagar esa acción.
- La cantidad no tiene límite. Una cantidad muy grande no hace fallar las aprobaciones.
- El add-on debe estar instalado para definir una cantidad. Cero se puede definir siempre.

## Cómo Instalarlo

En el Manager, en la configuración de la comunidad, sección "Token de la comunidad":

1. Elegir el nombre y el símbolo y crear el token. Puede hacerlo cualquier wallet; no otorga ningún permiso.
2. El Manager revisa en la red que el código y los datos del token correspondan a esta comunidad. Si no puede revisarlo, no permite instalarlo.
3. Agregarlo como add-on (`ValuableActionSBT.addAddon`).
4. Definir la cantidad de cada acción.

Si la comunidad decide por votación, los pasos 3 y 4 son dos propuestas, y la primera se debe ejecutar antes que la segunda.

## Si un Pago No Se Hizo

Un add-on que falla nunca impide una aprobación: el SBT se emite y el aviso se pierde (evento `AddonCallFailed`). Después cualquiera puede llamar a `payMissed(tokenId)`. Los tokens van al titular del SBT, una sola vez, con la cantidad vigente cuando se emitió el SBT. Los SBT emitidos antes de instalar el token por primera vez no pagan nada.

## Cómo Quitarlo

Al quitar el add-on se deja de emitir. Los tokens ya emitidos quedan en manos de sus titulares y se pueden seguir transfiriendo.

**Antes de quitarlo, ponga todas las cantidades en cero.** El contrato de SBT no le avisa a un add-on que fue quitado. Si el token se vuelve a agregar con sus cantidades definidas, los SBT emitidos en el medio se pueden cobrar con `payMissed`. Con las cantidades en cero, no pagan nada.

## Uso en la Tienda

La comunidad puede aceptar el token como moneda de su tienda, igual que cualquier otro ERC20:

1. `RevenueRouter.setSupportedToken(token, true)`.
2. `Marketplace.proposeCurrency(token)`. Si todavía se les debe a inversores, ellos tienen el plazo habitual para objetar, y después `acceptCurrency(token)` lo completa.
3. Crear una oferta con precio en el token.

Una venta en el token se reparte entre las posiciones y la tesorería según las reglas de la comunidad. Los inversores cobran solo de las ventas en la moneda de inversión.

## Para Desarrolladores

| Función | Quién | Qué hace |
|---|---|---|
| `setAmount(actionTypeId, amount)` | Autoridad de la comunidad | Define cuánto pagan las aprobaciones siguientes |
| `payMissed(tokenId)` | Cualquiera | Paga un SBT cuyo aviso falló |
| `amountOf(actionTypeId)` | Cualquiera | Cantidad vigente |
| `paid(tokenId)` | Cualquiera | Si un SBT ya se pagó |
| `isInstalled()` | Cualquiera | Si el token es un add-on en este momento |
| `onTokenIssued(tokenId, holder)` | Solo el contrato de SBT de la comunidad | El aviso |

Eventos: `AmountSet(actionTypeId, amount, fromTokenId)` y `WorkPaid(tokenId, holder, actionTypeId, amount)`.

Una comunidad que quiera otras reglas puede escribir su propio add-on. Este no cambia nada en el Core.
