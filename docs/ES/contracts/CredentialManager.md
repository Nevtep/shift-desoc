# Contrato CredentialManager

El contrato CredentialManager gestiona solicitudes de credenciales acotadas por curso, con aprobación por verificador de cada curso y revocación exclusiva de la gobernanza. Una instancia sirve a una comunidad (`communityId` es inmutable y se fija en el despliegue). Administra el ciclo de vida completo, desde la definición del tipo de credencial hasta la emisión, el rechazo, el retiro y la revocación.

## 🎯 Propósito y rol

CredentialManager actúa como el **motor de emisión de credenciales** que:

- Permite a la gobernanza definir tipos de credencial y programas de formación (`defineCourse`, restringido a través del AccessManager)
- Permite a cualquier wallet solicitar una credencial de un tipo de credencial activo
- Permite al verificador designado del tipo de credencial (por ejemplo un instructor, o un contrato que califica una prueba automáticamente) aprobar, rechazar u otorgar credenciales directamente **solo para su propio tipo de credencial**, con el rol de aprobador general como respaldo
- Emite SBT de subtipo CREDENTIAL a través de ValuableActionRegistry
- Admite la revocación exclusiva de la gobernanza por mala conducta

A diferencia de Engagements (que usa paneles de jurados M-de-N), CredentialManager usa un **único verificador designado** por tipo de credencial. Estos verificadores son datos por curso almacenados en el contrato; no forman parte del roster de VerifierManager/VerifierPowerToken1155, que asigna verificadores de engagements y jurados de disputas del marketplace y nunca se usa para aprobaciones de credenciales ni de posiciones.

## 🏗️ Arquitectura principal

### Definición del tipo de credencial

Los tipos de credencial representan programas certificables que pueden emitir credenciales:

```solidity
struct Course {
    address verifier;       // Aprobador designado (instructor/certificador o contrato de calificación automática)
    bool active;            // Si se aceptan nuevas solicitudes
    bool exists;            // El curso ha sido definido
}
```

**Propiedades clave**:
- Cada tipo de credencial tiene exactamente un verificador designado a la vez
- Los tipos de credencial se identifican con `bytes32 courseId` (hash del nombre/identificador del tipo de credencial)
- El alcance de comunidad proviene del `communityId` inmutable del contrato, no del struct
- La gobernanza (a través del AccessManager) puede activar/desactivar tipos de credencial y traspasar un tipo de credencial a un nuevo verificador con `setCourseVerifier`
- El id y la existencia del tipo de credencial no pueden redefinirse; después solo pueden cambiar `active` y `verifier`

### Solicitud de credencial

Las solicitudes registran el flujo de emisión de credenciales:

```solidity
struct CredentialApplication {
    address applicant;      // Persona que solicita la credencial
    bytes32 courseId;       // Qué curso
    uint8 status;           // 1=pending, 2=approved, 3=revoked, 4=rejected, 5=withdrawn
    uint256 tokenId;        // ID del token SBT (tras la aprobación)
}
```

**Valores de estado**:
| Estado | Valor | Significado |
|--------|-------|-------------|
| `STATUS_PENDING` | 1 | Solicitud enviada, a la espera de aprobación |
| `STATUS_APPROVED` | 2 | Credencial emitida, SBT acuñado |
| `STATUS_REVOKED` | 3 | Credencial revocada por la gobernanza tras su emisión (la solicitud se marca como REVOKED; el rastro de auditoría se conserva) |
| `STATUS_REJECTED` | 4 | Solicitud pendiente rechazada por el verificador o el aprobador; el solicitante puede volver a solicitar |
| `STATUS_WITHDRAWN` | 5 | Solicitud pendiente retirada por el solicitante; el solicitante puede volver a solicitar |

## ⚙️ Funciones y lógica clave

Todas las funciones "restricted" están controladas por el AccessManager de la comunidad (modificador `restricted`): solo tienen éxito para el rol asignado al selector de la función (véase `apps/web/lib/deploy/access-matrix.json`). La gobernanza (o el administrador desplegador antes del traspaso) posee `ADMIN`.

### Gestión de tipos de credencial

#### `defineCourse(bytes32 courseId, address verifier, bool active)`

**Propósito**: Crear un nuevo tipo de credencial que pueda emitir credenciales.

**Acceso**: Restringido (AccessManager `ADMIN`, es decir, la gobernanza).

**Proceso**:
1. Validar que el id del tipo de credencial no esté vacío
2. Validar que la dirección del verificador no sea cero
3. Asegurar que el tipo de credencial no exista ya
4. Almacenar la configuración del tipo de credencial y emitir `CourseDefined(courseId, communityId, verifier, active)`

#### `setCourseActive(bytes32 courseId, bool active)`

**Propósito**: Habilitar o deshabilitar nuevas solicitudes para un tipo de credencial. Emite `CourseActivationUpdated`.

**Acceso**: Restringido (`ADMIN`).

#### `setCourseVerifier(bytes32 courseId, address newVerifier)`

**Propósito**: Traspasar un tipo de credencial a un nuevo verificador (un docente o un contrato de calificación automática). Revierte si el curso es desconocido o la dirección es cero. Emite `CourseVerifierUpdated(courseId, oldVerifier, newVerifier)`. Un verificador no puede cambiar su propia dirección; lo hace la gobernanza.

**Acceso**: Restringido (`ADMIN`).

### Flujo de solicitud

#### `applyForCredential(bytes32 courseId, bytes calldata evidence)`

**Propósito**: Enviar una solicitud de una credencial de un tipo de credencial activo. La evidencia se verifica fuera de la cadena; se permite un payload vacío y el argumento no se almacena.

**Retorna**: `appId` - Identificador de la solicitud

**Acceso**: Abierto a cualquier wallet (esta función no comprueba membresía).

**Validaciones**:
- El tipo de credencial debe existir y estar activo
- El solicitante no debe tener ya esta credencial
- El solicitante no debe tener una solicitud pendiente para el mismo tipo de credencial

Emite `CredentialApplied(appId, applicant, courseId, communityId)`.

#### `approveApplication(uint256 appId)`

**Propósito**: Aprobar una solicitud pendiente y acuñar el SBT CREDENTIAL.

**Retorna**: `tokenId` - ID del token SBT acuñado

**Acceso**: El verificador del curso del propio tipo de credencial de la solicitud, **o** un llamante que el AccessManager permita para este selector (`CREDENTIAL_MANAGER_APPROVER_ROLE`, rol 16) como respaldo. En la configuración por defecto este selector está asignado al rol 16, por lo que `ADMIN` por sí solo no basta: un admin debe obtener antes el rol 16. Un verificador de otro tipo de credencial no está autorizado. Si el objetivo del AccessManager está cerrado (cierre de emergencia), el verificador del curso también queda detenido.

El `_approve` interno sigue checks-effects-interactions: el estado, `hasCredential` y el puntero de pendiente se escriben antes de la llamada a `valuableActionRegistry.issueEngagement(...)`, de modo que un contrato verificador no puede reentrar para provocar una segunda emisión. La aprobación de posiciones es independiente y no está disponible para un verificador de curso (véase PositionManager).

#### `rejectApplication(uint256 appId, bytes calldata reason)`

**Propósito**: Rechazar una solicitud pendiente. Establece el estado `REJECTED`, limpia el puntero de pendiente para que el solicitante pueda volver a solicitar, y emite `CredentialRejected(appId, courseId, applicant, reason)`.

**Acceso**: El verificador del curso de ese tipo de credencial, o un llamante que el AccessManager permita para este selector. Por defecto solo `ADMIN`: el rol 16 no está asignado a `rejectApplication`.

#### `withdrawApplication(uint256 appId)`

**Propósito**: El solicitante retira su propia solicitud pendiente. Establece el estado `WITHDRAWN`, limpia el puntero de pendiente y emite `CredentialWithdrawn(appId, courseId, applicant)`.

**Acceso**: Solo el solicitante, y solo mientras esté pendiente.

#### `grantCredential(bytes32 courseId, address applicant)`

**Propósito**: Emitir una credencial sin solicitud previa (invitaciones, admisión de arranque). Si el solicitante ya tiene una solicitud pendiente para el tipo de credencial, esta se resuelve en lugar de dejar una petición colgada.

**Acceso**: La misma regla que `approveApplication`, evaluada contra el `courseId` dado.

### Revocación

#### `revokeCredential(uint256 tokenId, bytes32 courseId, bytes calldata reason)`

**Propósito**: La gobernanza revoca una credencial por mala conducta.

**Acceso**: Restringido (`ADMIN`). Un verificador de curso no puede revocar.

**Proceso**:
1. Validar que el token pertenece a esta comunidad y es de tipo CREDENTIAL
2. Validar que el token coincide con el tipo de credencial especificado
3. Validar que el token no haya sido cerrado ya
4. Marcar el token como finalizado a través del contrato SBT (`setEndedAt`)
5. Actualizar el estado de la solicitud a REVOKED (el registro de la solicitud se conserva)
6. Limpiar la credencial activa del titular para ese tipo, de modo que `isMember` pasa a ser falso cuando es la credencial de miembro y la wallet puede volver a solicitar
7. Almacenar los metadatos de revocación y emitir `CredentialRevoked`

> **Planificado ([SHI-307](https://linear.app/phantom-cortex/issue/SHI-307)):** las ventanas de validez/vencimiento de credenciales y los plazos o cupos de posiciones no existen hoy. Una credencial permanece activa hasta que la gobernanza la revoque.

## 👥 Membresía de la comunidad

La membresía en una comunidad consiste en tener una **credencial activa de Miembro de la Comunidad** (id de tipo de credencial `community-member`, `CredentialManager.MEMBER_COURSE`). No otorga poder de voto: el poder de gobernanza se sigue ganando mediante trabajo verificado.

- `isMember(address)` / `memberTokenId(address)`: verificación de membresía en la cadena para las apps. Revocar la credencial hace que `isMember` sea falso y permite a la wallet volver a solicitar.
- `grantCredential(courseId, applicant)` (el verificador de ese tipo de credencial, o el rol de aprobador): emite una credencial sin solicitud previa, resolviendo cualquier solicitud pendiente. Se usa en invitaciones y en la admisión de arranque.
- **Ingreso por solicitud**: la wallet llama a `applyForCredential("community-member")` y el verificador del tipo de credencial `community-member` (o un aprobador) llama a `approveApplication`. Quien verifica ese tipo de credencial controla la membresía, por lo que la gobernanza elige a ese verificador deliberadamente con `defineCourse`/`setCourseVerifier`.
- **Ingreso por invitación**: `MembershipInvites.invite(wallet)` por parte de un miembro, y luego `accept()` por parte del invitado. Las invitaciones vencen (`MEMBER_INVITE_TTL`, por defecto 7 días), cada miembro tiene un límite de invitaciones pendientes (`MEMBER_MAX_PENDING_INVITES`, por defecto 5), ambos leídos de ParamController, y una invitación muere si quien invita pierde la membresía.

### Arranque de miembros en el despliegue (SHI-236)

Una comunidad recién desplegada ya debe tener sus primeros miembros. Mientras el desplegador aún posee el `ADMIN_ROLE` del AccessManager (antes de cualquier traspaso a la gobernanza, en ambos modos de autoridad) el flujo de despliegue:

1. define el tipo de credencial `community-member` (`defineCourse`, verificador = fundador),
2. toma prestado `CREDENTIAL_MANAGER_APPROVER_ROLE`, llama a `grantCredential` para el desplegador y para cada wallet fundadora, y devuelve el rol.

Los scripts lo hacen en `ensureCommunityMembers` (`scripts/hardhat/community-deploy-lib.ts`); el wizard lo hace a través de `BootstrapCoordinator.bootstrapMembership` (una llamada por wallet, idempotente). La verificación comprueba que el tipo existe y que el desplegador es miembro.

**Corrección de una comunidad desplegada antes de SHI-236**: ejecute `scripts/hardhat/backfill-community-members.ts` (`MEMBERS=0xA,0xB`). Si el firmante aún posee ADMIN, envía las transacciones; si la comunidad está gestionada por la gobernanza, solo imprime el payload de una propuesta del Governor (definir el tipo, otorgar el rol de aprobador al timelock, `grantCredential` por wallet, revocar el rol).

> Nomenclatura: la UI y la documentación dicen **tipo de credencial**. Los identificadores en la cadena conservan el nombre original `course` (`defineCourse`, `courseId`, `MEMBER_COURSE`, `setCourseActive`).

## 🛡️ Características de seguridad

### Control de acceso

| Función | Acceso |
|----------|--------|
| `defineCourse` | AccessManager `ADMIN` (gobernanza) |
| `setCourseActive` | AccessManager `ADMIN` |
| `setCourseVerifier` | AccessManager `ADMIN` |
| `applyForCredential` | Cualquier wallet |
| `approveApplication` | Verificador del curso de ese tipo de credencial, o `CREDENTIAL_MANAGER_APPROVER_ROLE` (rol 16) como respaldo; el selector está asignado al rol 16, por lo que `ADMIN` por sí solo no pasa |
| `grantCredential` | Verificador del curso de ese tipo de credencial, o el rol 16 como respaldo; `ADMIN` por sí solo no pasa |
| `rejectApplication` | Verificador del curso de ese tipo de credencial; el respaldo es `ADMIN`, porque la configuración por defecto (`apps/web/lib/deploy/access-matrix.json`) asigna el rol 16 solo a `approveApplication` y `grantCredential` |
| `withdrawApplication` | El solicitante, mientras esté pendiente |
| `revokeCredential` | AccessManager `ADMIN` (gobernanza) |

En este contrato no hay lista de moderadores ni `updateGovernance`; la autoridad proviene del AccessManager.

**Rol de aprobador 16.** `CREDENTIAL_MANAGER_APPROVER_ROLE` es el rol 16 del AccessManager (`contracts/libs/Roles.sol`). Es el aprobador general de respaldo para credenciales y no es un subrol de un curso. En comunidades Admin-managed el flujo de despliegue lo deja en la wallet del admin; el traspaso a gobernanza lo revoca. Un admin que necesite aprobar u otorgar credenciales debe tener antes el rol 16 (en comunidades Admin-managed el flujo de despliegue ya lo deja en la wallet del admin). Nunca aprueba posiciones: `PositionManager.approveApplication` requiere `ADMIN`.

### Prevención de duplicados

- No se puede solicitar si ya se posee la credencial
- No se puede solicitar si ya hay una solicitud pendiente (rechazar o retirar la limpia)
- No se puede definir un tipo de credencial si el id del tipo de credencial ya existe

### Inmutabilidad

- El id de un tipo de credencial no puede redefinirse; `active` y `verifier` pueden ser modificados por la gobernanza
- Las credenciales emitidas permanecen hasta que la gobernanza las revoque; la revocación marca el token como finalizado y la solicitud como REVOKED, no elimina nada
- El historial de solicitudes se conserva como rastro de auditoría

## 🔗 Puntos de integración

### ValuableActionRegistry

- Emite SBT CREDENTIAL mediante `issueEngagement(recipient, subtype, actionTypeId, metadata)`; la comunidad proviene de la instancia del registro

### ValuableActionSBT

- Consulta los datos del token para la validación de la revocación
- Establece la marca de tiempo `endedAt` en la revocación

### MembershipInvites

- Posee el rol de aprobador y llama a `grantCredential` cuando un invitado acepta

## 📊 Eventos

```solidity
event CourseDefined(bytes32 indexed courseId, uint256 indexed communityId, address indexed verifier, bool active);
event CourseActivationUpdated(bytes32 indexed courseId, bool active);
event CourseVerifierUpdated(bytes32 indexed courseId, address indexed oldVerifier, address indexed newVerifier);
event CredentialApplied(uint256 indexed appId, address indexed applicant, bytes32 indexed courseId, uint256 communityId);
event CredentialIssued(uint256 indexed appId, uint256 indexed tokenId, address indexed applicant, bytes32 courseId, uint256 communityId);
event CredentialRejected(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant, bytes reason);
event CredentialWithdrawn(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant);
event CredentialRevoked(uint256 indexed tokenId, bytes32 indexed courseId, address indexed applicant, bytes metadata);
```

## 🎛️ Configuración y gobernanza

### Consultas

- `getCourse(bytes32 courseId)` — Obtener la configuración del tipo de credencial
- `getApplication(uint256 appId)` — Obtener los detalles de la solicitud
- `hasCredential[courseId][user]` / `credentialTokenId[courseId][user]` — Comprobar si el usuario tiene una credencial activa
- `pendingApplicationId[courseId][user]` — Comprobar si hay una solicitud pendiente
- `isMember(account)` / `memberTokenId(account)` — Verificación de la credencial de Miembro de la Comunidad

---

CredentialManager ofrece un camino desde la finalización de un tipo de credencial hasta credenciales verificables en la cadena: cada tipo de credencial es aprobado por su propio verificador designado, con el rol de aprobador como respaldo y revocación exclusiva de la gobernanza, y con un rastro de auditoría completo.
