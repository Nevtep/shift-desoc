# Contrato PositionSanctions

PositionSanctions **suspende los ingresos de una posición** hasta que la gobernanza levanta la suspensión. Nunca toca las inversiones ni el dinero ya ganado.

## Propósito y Función

- Un titular de la posición o credencial elegida por la gobernanza puede actuar de inmediato cuando alguien en una posición no hace su trabajo.
- La apelación es una decisión de gobernanza: solo la autoridad puede levantar una suspensión.

Se despliega un PositionSanctions por comunidad (constructor `(manager, _communityId, _permissions, _revenueRouter)`). Código: `contracts/modules/PositionSanctions.sol`.

## Cómo Funciona

1. `sanction(positionTokenId, reason, tokenId)` suspende la posición. Lo que ganó hasta entonces se puede seguir reclamando.
2. Desde ese momento, su parte de cada venta va a la tesorería. Las demás posiciones no ganan más.
3. `lift(positionTokenId)` termina la suspensión. La posición vuelve a ganar desde ese momento y no recupera lo enrutado mientras tanto.

Cerrar o revocar la posición también termina la suspensión.

## Funciones

| Función | Quién puede llamarla |
| --- | --- |
| `sanction(positionTokenId, reason, tokenId)` | La posición o credencial elegida en [SBTPermissions](SBTPermissions.md), o la autoridad. `tokenId` es el SBT de quien llama, 0 para la autoridad |
| `lift(positionTokenId)` | `ADMIN` |
| `isSuspended(positionTokenId)` | Vista |

## Eventos

`PositionSuspended(positionTokenId, by, reason)`, `SanctionLifted(positionTokenId)`. El RevenueRouter además emite `PositionSuspensionSet` y, en cada venta, `SuspendedShareToTreasury`.

## Reglas de Seguridad

- Nadie puede sancionar su propia posición.
- Solo se puede suspender una posición que gana en el [RevenueRouter](RevenueRouter.md), y solo una vez a la vez.
- Una llamada retransmitida mediante `AccessManager.execute` se rechaza, porque ocultaría quién la envía.
- El contrato tiene `REVENUE_ROUTER_SANCTIONS_ROLE` (21), el único rol que puede suspender y reanudar posiciones.
