# Add-on: Token de la Comunidad

> **Esto es un add-on, no forma parte del Core de Shift.** Una comunidad puede funcionar sin él. El wizard de despliegue no lo crea y ningún contrato del Core lo conoce. Usa el conector descrito en [ValuableActionSBT](../contracts/ValuableActionSBT.md).

## Qué Es

`CommunityTokenAddon` es un ERC20 de una comunidad. Cuando se aprueba una acción valiosa, quien la hizo recibe el SBT como siempre y, en la misma transacción, la cantidad de tokens que la comunidad definió para esa acción.

- **No tiene respaldo ni tope de emisión.** No hay una reserva detrás y nadie está obligado a recomprarlo. Nada garantiza que valga algo ni que alguien lo acepte.
- **Se emite solo junto con un SBT WORK.** No tiene dueño, ni rol de emisor, ni emisión inicial, ni una función para emitirlo de otra forma. Al aprobar una acción se emite ese SBT. Dos roles también pueden emitir uno sin una aprobación: ver más abajo.
- Se puede transferir libremente y tiene 18 decimales. El nombre y el símbolo se eligen al crearlo y no se pueden cambiar.

## Qué Paga y Qué No

| SBT | Tokens |
|---|---|
| WORK, con una cantidad definida para su acción | Esa cantidad, a su titular |
| WORK, sin cantidad definida | Ninguno |
| Posiciones, roles, credenciales, inversiones | Ninguno |

Verificar también es una acción valiosa: un jurado que votó igual que el resultado final puede reclamar un SBT WORK de la acción de verificación. Solo paga si la comunidad define una cantidad para esa acción.

Una acción de categoría `CREDENTIAL` emite una credencial, así que nunca paga. El Manager no permite definir una cantidad para ella.

El token paga todo SBT WORK y no puede saber cómo se emitió. Dos roles pueden emitir uno sin un engagement, así que quien los tenga también puede causar que se emitan tokens. Se deben otorgar con cuidado:

- `VALUABLE_ACTION_REGISTRY_ISSUER_ROLE`, con `ValuableActionRegistry.issueEngagement`.
- `VALUABLE_ACTION_SBT_MANAGER_ROLE`, directamente en `ValuableActionSBT`.

El despliegue otorga ambos solo a contratos de la comunidad, pero la autoridad de la comunidad puede otorgarlos a otra cuenta.

## Cantidades

`setAmount(actionTypeId, amount)` define cuánto paga cada aprobación de una acción. Solo puede llamarla la autoridad de la comunidad: el administrador y, después del traspaso, la gobernanza. El contrato recibe la cantidad en la unidad mínima del token (18 decimales). El Manager la pide en tokens enteros, igual que la recompensa de membresía de la acción, y la convierte: `10` define `10e18`. Son cosas distintas: la recompensa de membresía da votos, este token no.

- Un cambio vale solo para las aprobaciones siguientes. Un SBT ya emitido conserva la cantidad que estaba vigente, aunque se pague después.
- Cero deja de pagar esa acción.
- La cantidad no tiene límite. Una cantidad muy grande no hace fallar las aprobaciones.
- Se puede definir antes o después de la instalación. Los SBT emitidos sin el add-on instalado no pagan nunca.

## Cómo Instalarlo

En el Manager, en la configuración de la comunidad, sección "Token de la comunidad":

1. Elegir el nombre y el símbolo y crear el token. Puede hacerlo cualquier wallet; no otorga ningún permiso. La comunidad tiene un solo token por nombre y símbolo: si ya existe, el Manager usa ese.
2. El Manager revisa el token en la red. Si no puede revisarlo, o si algo no corresponde, no permite instalarlo.
3. Agregarlo como add-on (`ValuableActionSBT.addAddon`).
4. Definir la cantidad de cada acción.

Desde el Manager, una comunidad que decide por votación usa dos propuestas, una para el paso 3 y otra para el paso 4, porque las cantidades aparecen después de la instalación.

### Qué Se Revisa

El token se crea con `CREATE2` a través de un contrato público, `0x4e59b44847b379578588920cA78FbF26c0B4956C`, que tiene la misma dirección en las redes que lo incluyen. Así, la dirección del token depende de su código de creación completo, del contrato de SBT de la comunidad, del nombre y del símbolo. El Manager vuelve a calcular esa dirección y solo acepta el token que está ahí.

Comparar solo el código del contrato no alcanza: alguien podría crear el mismo código con otro constructor y dejar un saldo oculto.

La página de una propuesta que agrega un add-on hace la misma revisión y muestra el resultado a quienes votan. Si la red no tiene el contrato público, el Manager lo indica y no crea el token.

## Si un Pago No Se Hizo

Un pago que falla nunca impide una aprobación. Primero el token anota que el SBT se emitió mientras estaba instalado y después intenta pagar. Si el pago falla, emite `PaymentFailed` y cualquiera puede llamar después a `pay(tokenId)`. Los tokens van al titular del SBT, una sola vez, con la cantidad vigente cuando se emitió el SBT.

Un SBT emitido mientras el token no estaba instalado no tiene esa anotación y no paga nunca.

## Cómo Quitarlo

Al quitar el add-on se deja de emitir. Los tokens ya emitidos quedan en manos de sus titulares y se pueden seguir transfiriendo. Un pago que falló antes de quitarlo todavía se puede pedir.

No hace falta poner las cantidades en cero. Si el token se vuelve a agregar, rigen las mismas cantidades y los SBT emitidos en el medio no pagan nada.

## Uso en la Tienda

La comunidad puede aceptar el token como moneda de su tienda, igual que cualquier otro ERC20:

1. `RevenueRouter.setSupportedToken(token, true)`.
2. `Marketplace.proposeCurrency(token)`. Si todavía se les debe a inversores, ellos tienen el plazo habitual para objetar, y después `acceptCurrency(token)` lo completa.
3. Crear una oferta con precio en el token. El formulario pide el precio en la unidad mínima: con 18 decimales, 10 tokens se escriben `10000000000000000000` (10 y 18 ceros).

Una venta en el token se reparte entre las posiciones y la tesorería según las reglas de la comunidad. Los inversores cobran solo de las ventas en la moneda de inversión.

## Para Desarrolladores

| Función | Quién | Qué hace |
|---|---|---|
| `setAmount(actionTypeId, amount)` | Autoridad de la comunidad | Define cuánto pagan las aprobaciones siguientes |
| `pay(tokenId)` | Cualquiera | Paga un SBT cuyo pago falló |
| `amountOf(actionTypeId)` | Cualquiera | Cantidad vigente |
| `statusOf(tokenId)` | Cualquiera | `NONE`: emitido sin el add-on instalado. `NOTICED`: anotado y sin pagar. `PAID`: pagado |
| `onTokenIssued(tokenId, holder)` | Solo el contrato de SBT de la comunidad | El aviso |

Eventos: `AmountSet(actionTypeId, amount, fromTokenId)`, `WorkPaid(tokenId, holder, actionTypeId, amount)` y `PaymentFailed(tokenId)`.

Una comunidad que quiera otras reglas puede escribir su propio add-on. Este no cambia nada en el Core.
