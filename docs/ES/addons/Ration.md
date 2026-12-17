# Add-on: Créditos de Ración

> **Esto es un add-on, no forma parte del Core de Shift.** Ningún contrato, parámetro, rol ni hook del Core lo conoce. Es un diseño que una comunidad puede construir como módulo propio sobre la tienda del Core, y muestra cómo es un desarrollo a medida. El wizard no lo despliega y no es parte del protocolo estándar.

## Qué Es

Algunas comunidades quieren darles a sus miembros una asignación periódica de bienes o servicios (comida, comidas, transporte) que no dependa del USDC del miembro. Una **ración** es esa asignación: un crédito no transferible y sin respaldo que el miembro gasta en la tienda de la comunidad en lugar de USDC.

El crédito lo emite el propio módulo, así que no toca el flujo de dinero de la tienda del Core: las ventas en USDC siguen funcionando exactamente como se describe en [Flujos](../Flows.md).

## Por Qué Es un Add-on

La tienda del Core vende en USDC, y cada comunidad decide qué más construir alrededor. Todo lo que la ración necesita ya existe como puntos de extensión del Core:

- **Stock.** `StoreCatalog.takeUnit` y `restoreUnit` son funciones `restricted`. Un módulo propio al que la gobernanza de la comunidad le otorgue ese rol puede tomar una unidad al entregar una ración y devolverla si se deshace. La comunidad responde por lo que otorga.
- **Acceso.** La gobernanza puede usar SBTPermissions para que los titulares de una posición operen el día a día del módulo, igual que en la tienda del Core.
- **Sus propios pedidos y token.** El módulo guarda sus propios pedidos, su propio token de crédito y sus propias reglas. El Marketplace del Core no tiene pedidos de ración, ni callbacks de ración, ni reclamos de ración.

## Cómo Funciona el Diseño

- **Crédito.** No transferible, sin respaldo, no canjeable, 6 decimales. Un crédito equivale a una unidad de USDC del precio de la oferta.
- **Parámetros.** Viven en el módulo y solo cambian por gobernanza.
- **Stock.** No se reserva nada. La parte configurada del stock de una oferta solo dimensiona cuántos créditos emite un período; si los compradores en USDC vacían el stock, no queda nada para raciones.
- **Entrega.** Una entrega de ración toma unidades del catálogo cuando ocurre, y las devuelve si se deshace.
- **Quién recibe créditos.** El peso de un miembro es la suma de los puntos de sus tokens de posición activos más los puntos de las credenciales listadas (por ejemplo, un dependiente). Los miembros inscriben sus tokens una vez y cuentan desde el período siguiente. El módulo lleva su propio total con checkpoints; cualquiera puede quitar un token terminado. Los SBT de los miembros no cambian.
- **Los reclamos son de tipo pull.** Los créditos se calculan al inicio de cada período. Un período pasado se puede reclamar mientras sus créditos seguirían vivos, y los reclamos de un período nunca superan el pool.
- **Gasto.** Los créditos son fungibles, se gastan primero los más viejos y vencen de forma perezosa. Un reembolso los devuelve con su sello de período original.
- **Sin reclamos.** Los pedidos de ración los maneja el módulo y no tienen flujo de reclamos.

## Construir un Módulo a Medida

Una comunidad que quiere esto, o algo distinto (un sistema de puntos, un banco de tiempo, un descuento de membresía), construye un módulo con sus propios contratos y lo instala por gobernanza:

1. Desplegar el módulo con el AccessManager de la comunidad como autoridad.
2. Proponer, por gobernanza, los roles del AccessManager que el módulo necesita (por ejemplo, el rol de `StoreCatalog.takeUnit` y `restoreUnit`).
3. Opcionalmente, configurar un requisito en SBTPermissions para que una posición pueda operarlo.

Como el módulo se instala por una decisión de gobernanza, la comunidad puede leer exactamente qué otorga y revocarlo. Ver la [Matriz de Roles de Acceso](../guides/Access-Role-Matrix.md) y [Arquitectura](../Architecture.md).
