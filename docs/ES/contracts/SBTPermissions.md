# Contrato SBTPermissions

SBTPermissions indica **qué posición o credencial permite a un miembro llamar a una función**. Completa el AccessManager y nunca lo reemplaza.

## Propósito y Función

- La gobernanza elige un tipo de posición o una credencial para una función. Desde ese momento, quien la tenga puede actuar sin una propuesta cada vez.
- La autoridad (el timelock, o el admin en modo Admin-managed) siempre puede llamar a las mismas funciones.

Se despliega un SBTPermissions por comunidad (constructor `(manager, _communityId, _sbt)`). Código: `contracts/modules/SBTPermissions.sol`. El despliegue no fija ningún requisito: hasta que la gobernanza fije uno, solo la autoridad puede actuar.

## Cómo Se Comprueba una Llamada

1. El miembro llama al módulo e indica el id de su SBT.
2. El módulo pregunta a SBTPermissions si ese SBT pasa para la función.
3. Si pasa, la llamada sigue. Si no, el módulo pregunta al AccessManager, como en cualquier función `restricted`.

Un SBT pasa cuando se cumple todo esto:

- pertenece a quien llama;
- es de esta comunidad y no ha terminado;
- es una POSITION del tipo elegido, o una CREDENTIAL del curso elegido;
- el AccessManager no ha cerrado el módulo.

El id de token 0 nunca pasa, por lo que significa "actuar como la autoridad".

## Dónde Se Usa

| Módulo | Funciones |
| --- | --- |
| [StoreCatalog](StoreCatalog.md) | `createOffer`, `updateOffer`, `addStock`, `removeStock` |
| [CommerceDisputes](CommerceDisputes.md) | `acceptClaim`, `offerClaim`, `sendClaimToJury` |
| [PositionSanctions](PositionSanctions.md) | `sanction` |
| [WorkOffers](WorkOffers.md) | `chooseWorker`, `accept`, `object`, `submitEvidence`, `cancel`, para ofertas de la tesorería |
| [Marketplace](Marketplace.md) | `markOrderDelivered`. La posición viene del `deliveryRole` de la oferta, no de un requisito fijado aquí |

## Funciones

| Función | Quién puede llamarla |
| --- | --- |
| `setRequirements(target, selectors, kind, id)` | `ADMIN`. `kind` es `POSITION` (1) o `CREDENTIAL` (2); `NONE` (0) con un id cero lo borra |
| `getRequirement(target, selector)` | Vista |
| `holds`, `permits`, `passes` | Vistas que usan los módulos |

## Eventos

`RequirementSet(target, selector, kind, id)`.

## Reglas de Seguridad

- Fijar un requisito en una función que no consulta SBTPermissions no tiene efecto.
- Una función tiene un requisito. Fijar otro lo reemplaza.
- Una posición que se cierra deja de pasar de inmediato.
