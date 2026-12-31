# Contrato PositionManager

El contrato PositionManager gestiona las definiciones, solicitudes, asignaciones y cierres de posiciones para roles continuos de la comunidad. Se coordina con RevenueRouter para la participación en ingresos y acuña SBT de ROLE cuando las posiciones se cierran con éxito.

## 🎯 Propósito y rol

PositionManager actúa como el **coordinador del ciclo de vida de las posiciones** que:

- Permite a la gobernanza (a través del AccessManager) definir tipos de posición con valores de puntos
- Permite a cualquier wallet solicitar una posición y a los solicitantes retirarse mientras esté pendiente; la gobernanza aprueba o rechaza
- Coordina las asignaciones de posiciones con el registro de participación en ingresos
- Gestiona el cierre de posiciones con tres resultados posibles (SUCCESS, NEUTRAL, NEGATIVE)
- Acuña SBT de Engagement ROLE para las posiciones completadas con éxito

A diferencia de los Engagements de una sola vez, las posiciones representan **roles operativos continuos** con responsabilidades permanentes y participación en ingresos.

## 🏗️ Arquitectura principal

### Definición del tipo de posición

Los tipos de posición definen los roles disponibles dentro de una comunidad:

```solidity
struct PositionType {
    bytes32 roleTypeId;     // Identificador único de este tipo de rol
    uint32 points;          // Puntos de contribución (afectan la participación en ingresos)
    bool active;            // Si se aceptan nuevas solicitudes
}
```

**Propiedades clave**:
- Los puntos determinan el peso relativo en la distribución de ingresos
- Los ID de tipo de rol son identificadores únicos (hash del nombre del rol)
- El alcance de comunidad es el `communityId` inmutable del contrato
- La gobernanza controla el estado de activación llamando de nuevo a `definePositionType` con el mismo id (lo sobrescribe)

### Solicitud de posición

Las solicitudes registran el flujo de asignación:

```solidity
struct PositionApplication {
    address applicant;          // Persona que solicita la posición
    bytes32 roleTypeId;         // Qué tipo de posición
    bytes evidence;             // Documentación de respaldo
    uint8 status;               // 1=pending, 2=approved, 3=rejected, 4=withdrawn
    uint256 positionTokenId;    // SBT POSITION (tras la aprobación)
}
```

La aprobación de posiciones es independiente de la aprobación de credenciales: un verificador de curso de credenciales no tiene poder sobre las posiciones, y las posiciones no tienen deduplicación de solicitudes pendientes (una wallet puede tener varias solicitudes pendientes).

### Resultados de cierre

Cuando una posición termina, debe cerrarse con un resultado explícito:

```solidity
enum CloseOutcome {
    SUCCESS,    // Finalización exitosa → se acuña SBT ROLE
    NEUTRAL,    // Acuerdo mutuo → sin SBT automático
    NEGATIVE    // Mala conducta/remoción → sin SBT
}
```

| Resultado | Ejemplos | Efecto |
|-----------|----------|--------|
| `SUCCESS` | Fin de contrato, salida voluntaria, vencimiento del rol | Se acuña SBT de Engagement ROLE |
| `NEUTRAL` | Reorganización, cambio de alcance, acuerdo mutuo | Sin SBT automático |
| `NEGATIVE` | Mala conducta, remoción de emergencia, slashing | Sin SBT (solo revocación) |

## ⚙️ Funciones y lógica clave

### Gestión de tipos de posición

#### `definePositionType(bytes32 roleTypeId, uint32 points, bool active, uint256 membershipGrant)`

**Propósito**: Crear (o sobrescribir) un tipo de posición para la comunidad.

**Acceso**: Restringido (AccessManager `ADMIN`, es decir, la gobernanza).

**Validaciones**: `roleTypeId` no está vacío; `points` no es cero. Emite `PositionTypeDefined(roleTypeId, communityId, points, active)`.

**Grant de membresía**: `membershipGrant` es cuántos MembershipTokens recibe quien ocupa una posición de este tipo cuando se la asignan (`0` = ninguno), en unidades con 18 decimales: `10e18` son 10 tokens, lo mismo que una acción con recompensa `10`. Los puntos definen la parte de los ingresos; el grant, el peso de voto. Son independientes. Redefinir un tipo reemplaza el grant.

**Al asignar**: `approveApplication` y `appoint` acuñan el grant al titular a través del MembershipToken. Si el token rechaza el mint (tope de tenencia o de suministro), la asignación no se bloquea: la posición se emite igual y el evento `PositionMembershipSkipped` lo registra. Un mint exitoso emite `PositionMembershipGranted`. Cerrar una posición no quita nada. El PositionManager tiene `MEMBERSHIP_TOKEN_MINTER_ROLE` para esto.

### Tope de titulares

`setPositionTypeCap(roleTypeId, cap)` (restringido, AccessManager `ADMIN`) limita cuántas posiciones abiertas de un tipo pueden existir; `0` significa sin límite y bajarlo no cierra ninguna. Mientras un tipo está lleno, `applyForPosition`, `approveApplication` y `appoint` revierten con `Position type full`. Las solicitudes enviadas antes de llenarse quedan pendientes: pueden aprobarse cuando se cierre una posición, rechazarse o retirarse.

### Flujo de solicitud

#### `applyForPosition(bytes32 roleTypeId, bytes calldata evidence)`

**Propósito**: Enviar una solicitud para una posición.

**Retorna**: `appId` - Identificador de la solicitud

**Acceso**: Abierto a cualquier wallet. El tipo de posición debe existir, estar activo y no estar lleno (ver `setPositionTypeCap`). Emite `PositionApplied(appId, applicant, roleTypeId, communityId)`.

#### `approveApplication(uint256 appId, bytes calldata metadata)`

**Propósito**: Aprobar la solicitud, acuñar el SBT POSITION y registrarlo en el RevenueRouter.

**Retorna**: `positionTokenId` - ID del token SBT POSITION acuñado

**Acceso**: Restringido (AccessManager `ADMIN`, es decir, la gobernanza). No está disponible para verificadores de curso de credenciales.

**Proceso**: la solicitud debe estar pendiente y su tipo de posición debe existir, estar activo y no estar lleno; `valuableActionRegistry.issuePosition(applicant, roleTypeId, points, metadata)` acuña el token; se llama a `revenueRouter.registerPosition(positionTokenId)` (el RevenueRouter debe estar configurado o la llamada revierte); el estado pasa a aprobado; emite `PositionAssigned`.

#### `rejectApplication(uint256 appId, bytes calldata reason)`

**Propósito**: Rechazar una solicitud pendiente (estado 3). Emite `PositionRejected(appId, applicant, roleTypeId, reason)`.

**Acceso**: Restringido, la misma compuerta que `approveApplication` (`ADMIN`).

#### `withdrawApplication(uint256 appId)`

**Propósito**: El solicitante retira su propia solicitud pendiente (estado 4). Emite `PositionWithdrawn(appId, applicant, roleTypeId)`.

**Acceso**: Solo el solicitante, y solo mientras esté pendiente.

### Cierre de posiciones

#### `closePosition(uint256 positionTokenId, CloseOutcome outcome, bytes calldata evidenceOrMetadata)`

**Propósito**: Terminar una posición y, opcionalmente, acuñar un SBT ROLE por finalización exitosa.

**Retorna**: `roleTokenId` - ID del token SBT ROLE acuñado (solo para el resultado SUCCESS)

**Acceso**: Restringido (AccessManager `ADMIN`, es decir, la gobernanza).

**Proceso**: el token debe ser un token POSITION que aún no esté cerrado; el registro lo cierra (`closePositionToken`); `revenueRouter.unregisterPosition(positionTokenId)` finaliza la participación en ingresos (el RevenueRouter debe estar configurado); solo con `SUCCESS` el registro emite un SBT ROLE (`issueRoleFromPosition`). Emite `PositionClosed`.

## 🛡️ Características de seguridad

### Control de acceso

| Función | Acceso |
|----------|--------|
| `definePositionType` | AccessManager `ADMIN` (gobernanza) |
| `applyForPosition` | Cualquier wallet |
| `approveApplication` | AccessManager `ADMIN` |
| `rejectApplication` | AccessManager `ADMIN` |
| `withdrawApplication` | El solicitante, mientras esté pendiente |
| `closePosition` | AccessManager `ADMIN` |
| `setRevenueRouter` | AccessManager `ADMIN` |

Aquí no hay lista de moderadores ni `updateGovernance`; la autoridad proviene del AccessManager. Una posición existe solo después de que la gobernanza llama a `approveApplication`.

### Integridad del ciclo de vida de la posición

- Las posiciones solo pueden cerrarse una vez (comprobación `endedAt != 0`)
- La participación en ingresos comienza automáticamente con la aprobación
- La participación en ingresos termina automáticamente con el cierre
- El SBT ROLE solo se acuña para el resultado SUCCESS (reputación ganada, no automática)

### Integración con el Revenue Router

- `registerPosition()` se llama en la aprobación — inicia la participación en ingresos
- `unregisterPosition()` se llama en el cierre — termina la participación en ingresos
- El RevenueRouter debe estar configurado antes de poder aprobar posiciones

## 🔗 Puntos de integración

### ValuableActionRegistry

- Emite SBT POSITION mediante `issuePosition()`
- Cierra los tokens de posición mediante `closePositionToken()`
- Emite SBT ROLE mediante `issueRoleFromPosition()` (solo SUCCESS)

### ValuableActionSBT

- Consulta los datos del token para la validación de posiciones
- Proporciona la búsqueda del propietario para posiciones cerradas

### RevenueRouter

- Registra las posiciones para la participación en ingresos
- Da de baja las posiciones en el cierre
- Contabiliza los ingresos de las posiciones activas de forma proporcional a sus puntos (reclamos basados en pull; véase RevenueRouter)

## 📊 Eventos

```solidity
event PositionTypeDefined(
    bytes32 indexed roleTypeId, 
    uint256 indexed communityId,
    uint32 points, 
    bool active,
    uint256 membershipGrant
);

event PositionApplied(
    uint256 indexed appId, 
    address indexed applicant, 
    bytes32 indexed roleTypeId, 
    uint256 communityId
);

event PositionAssigned(
    uint256 indexed appId, 
    address indexed applicant, 
    uint256 indexed positionTokenId
);

event PositionClosed(
    uint256 indexed positionTokenId,
    address indexed holder,
    CloseOutcome outcome,
    uint64 endedAt,
    uint256 roleTokenId  // 0 si no es SUCCESS
);

event RevenueRouterUpdated(address indexed router);
event PositionRejected(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId, bytes reason);
event PositionWithdrawn(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId);
```

## 📈 Modelo económico

### Participación en ingresos

Mientras una posición está activa:
1. Los puntos de la posición se registran en el RevenueRouter
2. Los ingresos asignados a posiciones se reparten de forma proporcional, `position.points / totalActivePositionPoints`
3. Los titulares reclaman su monto contabilizado desde el RevenueRouter (contabilidad basada en pull, no distribución push automática)

Los montos dependen de los ingresos de la comunidad; nada aquí garantiza ningún pago.

### Sistema de puntos

- Los puntos se asignan cuando se define el tipo de posición
- Más puntos = mayor participación en ingresos
- Los puntos también se registran en el SBT ROLE como reputación histórica

### Valor de la posición

```
Posición activa:
  - SBT POSITION (credencial no transferible)
  - Participación en ingresos (proporcional a los puntos, reclamada desde el RevenueRouter)
  - Responsabilidades con la comunidad

Tras el cierre SUCCESS:
  - SBT ROLE (registro permanente de reputación)
  - Sin más participación en ingresos
  - Contribución histórica documentada
```

## 🎛️ Configuración y gobernanza

### Funciones de administración

- `setRevenueRouter(address router)` — Configurar la integración de ingresos (restringido, revierte con dirección cero)

### Consultas

- `positionTypes[roleTypeId]` — Obtener la configuración del tipo de posición
- `applications[appId]` — Obtener los detalles de la solicitud

---

PositionManager ofrece una gestión completa del ciclo de vida de los roles continuos de la comunidad, asegurando que las contribuciones activas se recompensen mediante la participación en ingresos, mientras que las finalizaciones exitosas quedan registradas de forma permanente como credenciales verificables a través de SBT ROLE.
