# Contrato JuryRandomness

JuryRandomness obtiene el **número aleatorio que sortea cada jurado**. Le pide el número a Chainlink VRF v2.5, lo guarda y asigna el jurado con él. [Engagements](Engagements.md) pide un número por cada trabajo enviado y uno por cada apelación.

## Propósito y función

- Nadie elige ni predice un jurado: ni la persona que envía el trabajo, ni los verificadores, ni la comunidad, ni la red.
- Quien envía un trabajo o una apelación paga el sorteo **en la moneda nativa de la red, en la misma transacción**. Nadie necesita LINK y nadie envía una segunda transacción.
- Lo que se paga por encima del precio vuelve en esa misma transacción.
- Si el jurado no se puede asignar cuando llega el número, el número queda guardado y cualquiera termina la asignación después con ese mismo número.

Se despliega un JuryRandomness por comunidad. Engagements guarda su dirección en `juryRandomness`. Código: `contracts/modules/JuryRandomness.sol`.

## Arquitectura principal

```solidity
constructor(address manager, address wrapper_, uint16 confirmations_)

uint256 public constant MAX_CALLBACK_GAS = 2_400_000;  // máximo de gas que puede usar una respuesta

IVRFV2PlusWrapper public immutable wrapper;            // contrato de Chainlink en esta red
uint16 public immutable confirmations;                 // bloques que el oráculo espera antes de responder

mapping(uint256 => Request) public requests;           // id de solicitud => quién asigna, estado, selectionId, número
```

`selectionId` es el id del compromiso para el jurado de un trabajo enviado, y `2^128 + appealId` para el jurado de una apelación.

| Estado de una solicitud | Significado |
| --- | --- |
| `NONE` (0) | La solicitud no existe |
| `REQUESTED` (1) | Pagada, el número no llegó |
| `ANSWERED` (2) | El número está guardado, el jurado no está asignado |
| `FINISHED` (3) | El jurado está asignado, o el trabajo ya estaba cerrado y el número se ignoró |

## Cómo se sortea un jurado

```mermaid
sequenceDiagram
    participant P as Participante
    participant E as Engagements
    participant VM as VerifierManager
    participant JR as JuryRandomness
    participant V as Chainlink VRF

    P->>E: submit o submitAppeal, con el pago
    E->>VM: freezeJury(selectionId, panelSize, excluded)
    VM-->>E: cantidad de candidatos
    E->>JR: price(callbackGas)
    E->>JR: request(selectionId, callbackGas) con el precio exacto
    JR->>V: requestRandomWordsInNative
    E-->>P: lo que se pagó por encima del precio
    Note over V: espera las confirmaciones configuradas
    V->>JR: rawFulfillRandomWords(requestId, number)
    JR->>JR: guarda el número
    JR->>E: assignJury(selectionId, number)
    alt El jurado se puede asignar
        E->>VM: drawJury(selectionId, number)
        VM-->>E: jurados
        Note over E: el tiempo para votar empieza ahora
    else La asignación falla
        Note over JR: AssignmentFailed, el número queda guardado
        P->>JR: finishAssignment(requestId), abierta a cualquiera
        JR->>E: assignJury(selectionId, number)
    end
```

1. **Se envía el trabajo.** Se llama a `Engagements.submit` o a `Engagements.submitAppeal` con un pago.
2. **Se fijan los candidatos.** [VerifierManager](VerifierManager.md) guarda a quiénes se puede sortear, con qué pesos y quiénes quedan excluidos. Si hay muy pocos verificadores la transacción revierte, así que nadie paga por un sorteo que no puede salir bien.
3. **Se paga el sorteo.** Engagements calcula el gas que necesita la respuesta, pregunta el precio, paga exactamente eso y devuelve el resto a quien llamó.
4. **Llega el número** en otra transacción, que envía Chainlink. La espera es corta: el Manager considera demorado un sorteo después de 5 minutos.
5. **Se asigna el jurado** en esa misma transacción, y empieza el tiempo para votar.

## El pago del sorteo

- El precio está en la moneda nativa de la red. Depende del precio del gas de la transacción, de la cantidad de verificadores y del tamaño del panel.
- `Engagements.juryPrice(typeId, gasPrice)` da el precio antes de enviar. Conviene enviar un margen: el precio del gas puede subir hasta que se incluya la transacción, y el excedente vuelve.
- Si el pago no alcanza, la transacción revierte con `InsufficientPayment(required)`.
- Una wallet de contrato que no puede recibir moneda nativa no puede recibir el excedente, y la transacción revierte con `RefundFailed`. Tiene que enviar **el precio exacto**.
- El Manager muestra el precio antes de firmar, envía el doble de la cotización, y envía el precio exacto cuando la wallet no puede recibir el excedente.

## Funciones clave y lógica

| Función | Quién llama | Efecto |
| --- | --- | --- |
| `request(selectionId, callbackGas)` (payable) | `JURY_RANDOMNESS_CALLER_ROLE` (23), de Engagements | Pide un número y lo paga. Devuelve el id de la solicitud |
| `rawFulfillRandomWords(requestId, randomWords)` | Solo el Wrapper | Guarda el número e intenta asignar el jurado. Una respuesta repetida o desconocida no cambia nada |
| `finishAssignment(requestId)` | Cualquiera | Asigna un jurado cuyo número está guardado. Revierte con `NothingToFinish` en cualquier otro estado |
| `price(callbackGas)` | Vista | Precio dentro de una transacción: usa el precio del gas de esa transacción |
| `quote(callbackGas, gasPrice)` | Vista | Precio a un precio del gas dado, para cotizar fuera de una transacción |
| `requests(requestId)` | Vista | Quién pidió, el estado, el id de selección y el número |

`Engagements.assignJury(selectionId, number)` está restringida a `ENGAGEMENTS_JURY_ASSIGNER_ROLE` (24), de JuryRandomness. Los roles están en la [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md).

### Eventos

| Evento | Lo emite | Cuándo |
| --- | --- | --- |
| `JuryRequested(engagementId, appealId, requestId, randomness, price)` | Engagements | Se pidió y se pagó el número. `appealId` es 0 para el primer jurado |
| `NumberReceived(requestId, selectionId, number)` | JuryRandomness | El número llegó y está guardado |
| `AssignmentFailed(requestId, selectionId)` | JuryRandomness | El número está guardado pero el jurado no se asignó |
| `JurorsSelected(selectionId, communityId, jurors, powers, seed, weighted)` | VerifierManager | Se sorteó el jurado. `seed` es el número aleatorio |
| `JurorsAssigned(engagementId, jurors)` | Engagements | Se asignó el jurado de un trabajo enviado |
| `AppealJurorsAssigned(appealId, engagementId, jurors)` | Engagements | Se asignó el jurado de una apelación |
| `JuryRandomnessSet(oldRandomness, newRandomness)` | Engagements | La comunidad cambió su JuryRandomness |

## Ajustes

Los dos ajustes quedan fijos en el constructor. Cambiar uno significa desplegar otro JuryRandomness y apuntar Engagements a él con `setJuryRandomness`.

- **Wrapper:** el `VRFV2PlusWrapper` de Chainlink en la red.
- **Confirmaciones:** bloques que el oráculo espera antes de responder. Las cuatro redes de abajo aceptan 0.

| Red | Wrapper |
| --- | --- |
| Base | `0xb0407dbe851f8318bd31404A49e658143C982F23` |
| Base Sepolia | `0x7a1BaC17Ccc5b313516C5E16fb24f7659aA5ebed` |
| Arbitrum One | `0x14632CD5c12eC5875D41350B55e825c54406BaaB` |
| Arbitrum Sepolia | `0x29576aB8152A09b9DC634804e4aDE73dA1f3a3CC` |

Comprobado el 2026-12-20 con la lista de redes admitidas de Chainlink y con una llamada a cada contrato (`VRFV2PlusWrapper 1.0.0`). Hay que comprobar la dirección de nuevo antes de desplegar. Cualquier otra red necesita su propio Wrapper.

Como referencia, a los precios del gas de ese día una respuesta de 1.000.000 de gas costaba 0,000011 ETH en Base y 0,000036 ETH en Arbitrum One.

## Qué queda fijo al pedir el número

| Fijo cuando se envía el trabajo o la apelación | Se lee cuando llega el número |
| --- | --- |
| Los verificadores elegibles y su poder | El VerifierManager que usa Engagements |
| Quiénes quedan excluidos: el participante y, en una apelación, también cada jurado original | Si el trabajo o la apelación sigue abierto |
| El tamaño del panel y las aprobaciones necesarias | |
| Si el sorteo es ponderado, y el tope de un peso | |
| El tiempo para votar | |
| El JuryRandomness que se usó | |

Un cambio en los verificadores, un veto, un parámetro o una actualización del tipo de acción no cambia un jurado que ya se pidió. Un verificador vetado después de la solicitud todavía puede salir sorteado.

El tiempo para votar es de al menos **1 hora** y empieza cuando se asigna el jurado.

## Cuando algo se demora o falla

| Situación | Qué ocurre |
| --- | --- |
| El número se demora | El trabajo espera. No se puede pedir otro |
| Pasa el tiempo para votar y no se asignó el jurado de un trabajo | Cualquiera puede llamar a `Engagements.resolveExpired`. El trabajo termina **rechazado**, y la persona tiene que apelar y pagar otro sorteo |
| Pasan 7 días y no se asignó el jurado de una apelación | Cualquiera puede llamar a `Engagements.resolveExpiredAppeal`. El rechazo queda definitivo |
| El número llega cuando el trabajo o la apelación ya se cerró | Se ignora |
| El número llega con el trabajo abierto pero pasado su tiempo | El jurado se asigna y tiene su tiempo completo para votar |
| La asignación falla | El número queda guardado. Cualquiera llama a `finishAssignment(requestId)`, tantas veces como haga falta, hasta que funcione |

Para encontrar una solicitud, hay que leer su evento `JuryRequested` o preguntarle al indexador: `GET /communities/:communityId/jury-requests?status=NUMBER_RECEIVED` lista los jurados que esperan `finishAssignment`. Ver la [Guía de integración para desarrolladores](../guides/Developer-Integration-Guide.md#sorteos-de-jurado).

## Reglas de seguridad

- Cada trabajo y cada apelación tiene una sola solicitud. Nadie puede pedir un segundo número, ni siquiera cuando el primero nunca llega.
- Todo lo que decide el resultado queda fijo antes de que exista el número.
- El número se guarda antes que nada. Una asignación fallida nunca lo pierde, y siempre se termina con ese mismo número.
- Solo el Wrapper puede entregar un número. Solo JuryRandomness puede asignar un jurado, y solo Engagements puede pedir un número.
- Las respuestas se reconocen por el id de la solicitud, en cualquier orden. Un id de solicitud ya usado se rechaza (`RequestIdUsed`).
- Una respuesta que necesita más gas que `MAX_CALLBACK_GAS` se rechaza antes de pagar (`CallbackGasTooHigh`).
- El contrato no guarda dinero: le pasa el pago al Wrapper.

## Puntos de integración

- **Engagements:** pide el número (`submit`, `submitAppeal`) y asigna el jurado (`assignJury`).
- **VerifierManager:** fija los candidatos (`freezeJury`) y sortea entre ellos (`drawJury`).
- **Chainlink:** cualquier contrato que implemente `IVRFV2PlusWrapper`. Otro proveedor es otro contrato que implementa `IJuryRandomness`, sin cambios en Engagements.
- **Despliegue:** ver la [lista de verificación del redespliegue](../guides/Base-Sepolia-Redeploy-Checklist.md). Para probar un sorteo, ver el [runbook de validación](../guides/BaseSepolia-Admin-Validation-Runbook.md#27-probar-el-sorteo-de-un-jurado).
- **Indexador:** guarda cada solicitud y su estado, con las rutas de la [Guía de integración para desarrolladores](../guides/Developer-Integration-Guide.md#sorteos-de-jurado).

## Notas de operación

- **Reemplazar JuryRandomness.** Hay que llamar a `Engagements.setJuryRandomness(newRandomness)`, darle al contrato nuevo el rol 24 y asignar su función `request` al rol 23, que Engagements ya tiene. Las solicitudes ya hechas terminan en el contrato que usaron, así que este debe conservar el rol 24 hasta que no quede ninguna en espera. Hasta que se revoque ese rol, VERIFY, el asistente de despliegue y la página de traspaso fallan: solo aceptan que lo tenga el proveedor actual, porque el rol permite elegir un jurado. El mensaje indica el comando que lo revoca. Conviene terminar el reemplazo antes de un traspaso.
- **Reemplazar VerifierManager.** Los candidatos de un jurado en espera están guardados en el VerifierManager que los fijó. Después de un cambio, los jurados en espera no se pueden asignar hasta que se vuelva a configurar el VerifierManager anterior. Entonces cualquiera llama a `finishAssignment`. Conviene reemplazarlo cuando no haya ningún jurado en espera.
- **Reemplazar Engagements.** Hay que desplegar también un VerifierManager nuevo: los ids de los compromisos empiezan otra vez en 1 y el VerifierManager anterior ya los usó.

## Límites aceptados

- **Verificadores para cada tamaño de panel.** Una respuesta puede usar una cantidad limitada de gas, así que un panel grande solo se puede sortear entre menos verificadores:

  | Tamaño del panel | Lista más grande de verificadores elegibles |
  | --- | --- |
  | Hasta 7 | 767 |
  | 9 | 664 |
  | 15 | 319 |
  | 20 | 164 |
  | 25 | 63 |
  | 27 | 31 |
  | 28 o más | Ninguna |

  Por encima del límite, enviar un trabajo y apelar revierten con `TooManyCandidates` o `CallbackGasTooHigh`. Nadie paga. La comunidad tiene que bajar el tamaño del panel de la acción o la cantidad de verificadores.
- **Gas del primer envío después de que cambia la lista de verificadores.** Esa transacción guarda la lista nueva, y las siguientes la reutilizan. Cuesta unos 0,61 millones de gas con 10 verificadores, 2,15 millones con 100 y 13,7 millones con 767.
- **Un número que nunca llega.** El trabajo termina rechazado. La persona tiene que apelar y pagar de nuevo. Lo que se pagó por el primer sorteo no vuelve.
- **Un número demorado se puede ver antes de que se use.** El participante podría cerrar el trabajo con `resolveExpired` para evitar ese jurado, pero solo después de que pasó el tiempo para votar sin respuesta, que es de al menos 1 hora, y tiene que pagar una apelación.
- **La autoridad puede detener un jurado que ya conoce**, si reemplaza VerifierManager o quita un rol. Una comunidad confía en su gobernanza para esto.
- **Un cambio en los costos de gas de la red** puede hacer que las respuestas se queden sin gas. El número queda guardado y el jurado se asigna con `finishAssignment`.
