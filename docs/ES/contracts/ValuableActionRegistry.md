# Contrato ValuableActionRegistry

El ValuableActionRegistry sirve como el centro de configuración para definir **Valuable Actions** (acciones valiosas): tipos específicos de trabajo que las comunidades reconocen como valiosos y dignos de verificación dentro del ecosistema Shift DeSoc. Define los parámetros, requisitos y lógica de verificación para las distintas categorías de contribuciones a la comunidad.

## 🎯 Propósito y rol

El ValuableActionRegistry actúa como un **sistema democrático de definición de trabajo** que permite a las comunidades definir:

- Qué tipos específicos de trabajo pueden enviarse para su verificación
- Cuántos verificadores pares se requieren para cada Valuable Action
- Qué estándares de evidencia prueban una finalización legítima
- Los parámetros de recompensa y verificación

**Concepto central**: Las comunidades crean "Valuable Actions" que definen cómo tipos específicos de contribución se traducen en peso de gobernanza (MembershipToken) y en registros on-chain de lectura pública (tokens soulbound). Una instancia del registro sirve a una comunidad: `communityId` es inmutable y se fija en el despliegue, y el administrador de la comunidad (la gobernanza, o el administrador desplegador antes del traspaso) lo controla a través del AccessManager.

## 🏗️ Arquitectura central

### Estructura de ValuableAction

```solidity
struct ValuableAction {
    uint32 membershipTokenReward;   // Monto de MembershipToken acuñado al completar (debe ser > 0)
    uint32 communityTokenReward;    // almacenado pero no consumido (ver nota)
    uint32 investorSBTReward;       // almacenado pero no consumido
    ActionCategory category;        // ENGAGEMENT_ONE_SHOT, POSITION_ASSIGNMENT, INVESTMENT, CREDENTIAL
    bytes32 roleTypeId;             // tipo de rol/posición por defecto (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // puntos por defecto para asignaciones de posición
    VerifierPolicy verifierPolicy;  // NONE, FIXED, ROLE_BASED, JURY, MULTISIG
    bytes32 metadataSchemaId;       // identificador del esquema de metadatos
    uint32 jurorsMin;               // M en M-de-N (debe ser > 0 y <= panelSize)
    uint32 panelSize;               // N en M-de-N (debe ser > 0)
    uint32 verifyWindow;            // límite de tiempo para la verificación, en segundos (debe ser > 0)
    uint32 verifierRewardWeight;    // almacenado pero no consumido
    uint32 slashVerifierBps;        // almacenado pero no consumido (validado <= 10000)
    uint32 cooldownPeriod;          // tiempo mínimo entre compromisos aprobados (debe ser > 0)
    uint32 maxConcurrent;           // máximo de compromisos pendientes por persona
    bool revocable;                 // si la gobernanza puede revocar el compromiso resultante
    uint32 evidenceTypes;           // máscara de bits de los formatos de evidencia requeridos
    uint256 proposalThreshold;      // almacenado, no se aplica aquí (las propuestas de miembros verifican la membresía)
    address proposer;               // quién lo propuso
    string evidenceSpecCID;         // hash IPFS de los requisitos de evidencia (debe ser no vacío)
    string titleTemplate;           // plantilla para los títulos de los compromisos
    bytes32[] automationRules;      // ganchos de integración (almacenados)
    uint64 activationDelay;         // reservado, no se aplica
    uint64 deprecationWarning;      // reservado, no se aplica
}
```

No existen los campos `requiresGovernanceApproval` ni `founderVerified`: toda acción comienza pendiente y se activa únicamente mediante `activateFromGovernance` (la ruta de autoridad o la gobernanza).

**Qué campos hacen algo hoy.** Engagements lee `membershipTokenReward`, `jurorsMin`, `panelSize`, `verifyWindow`, `cooldownPeriod`, `maxConcurrent`, `revocable` y `category`. `communityTokenReward` (el token de comunidad siempre está respaldado 1:1, por lo que no puede ser una recompensa), `investorSBTReward`, `verifierRewardWeight` y `slashVerifierBps` se almacenan pero no se consumen: el crédito del verificador proviene de la acción "verificar compromisos" (Engagements), y las sanciones son decisiones de gobernanza sin staking.

> **Planificado ([SHI-306](https://linear.app/phantom-cortex/issue/SHI-306)):** `activationDelay` y `deprecationWarning` se almacenan pero no se aplican; las salvaguardas de gobernanza sobre el momento de activación y la desactivación automática no están implementadas.

### Filosofía de diseño

El ValuableActionRegistry sigue estos principios clave:

1. **Definición democrática**: Las comunidades deciden qué trabajo es valioso mediante la gobernanza
2. **Integración de recompensas**: Cada Valuable Action define la recompensa de MembershipToken y los parámetros de verificación
3. **Ruta de arranque**: La ruta de autoridad (lista blanca de fundadores más BootstrapCoordinator) permite a una comunidad nueva sembrar sus primeras acciones sin esperar una votación de gobernanza
4. **Estándares de evidencia**: Las especificaciones basadas en IPFS aseguran requisitos de trabajo transparentes

## ⚙️ Funciones clave

### Gestión de Valuable Actions

#### `proposeValuableAction(Types.ValuableAction calldata params)`

**Propósito**: Cualquier miembro de la comunidad propone una Valuable Action. La llamada solo crea una acción **pendiente**; luego la gobernanza necesita exactamente una propuesta que llame a `activateFromGovernance` para ella. Una Valuable Action = una propuesta de gobernanza.

**Quién puede llamarla**: cualquier wallet que posea la credencial de miembro de la comunidad (SBT): `CredentialManager.isMember(msg.sender)`, con el CredentialManager leído de las direcciones de módulos de la comunidad (se verifica en el contrato; sin rol de AccessManager). La membresía es solo el SBT: unirse = SBT de miembro (arranque, invitaciones, solicitudes de ingreso), poder de gobernanza = MembershipToken. Un saldo de MembershipToken ni otorga ni es requerido para proponer, por lo que un miembro invitado con cero tokens puede proponer. Quien llama sin la credencial revierte con `NotAuthorized(msg.sender)`. Si la credencial se revoca después, el miembro no puede volver a proponer, pero sus acciones pendientes siguen pudiendo ser canceladas por él (y por cualquiera tras el vencimiento, o por rechazo de la gobernanza). Ya no es `restricted` ni `payable`.

**Límites contra el spam** (leídos de ParamController por comunidad; se aplican valores por defecto cuando la clave no está definida o es 0; sin depósito):

| Clave de ParamController | Por defecto | Significado |
| --- | --- | --- |
| `VALUABLE_ACTION_PENDING_CAP` | 3 | Máximo de acciones pendientes por proponente |
| `VALUABLE_ACTION_PENDING_EXPIRY` | 30 días | Vida útil de una acción pendiente antes de que ya no pueda activarse |

**Proceso**:

1. Verifica que quien llama posee el SBT de miembro y está por debajo del tope de pendientes
2. Valida todos los parámetros
3. Asigna el siguiente ID, deriva la referencia de propuesta como `keccak256(abi.encode(block.chainid, address(this), id))` (almacenada en `pendingValuableActions(id)` y marcada como usada; quien llama no suministra ninguna referencia, por lo que ningún miembro puede adelantarse a otro proponente ni a una referencia de autoridad/arranque), almacena los parámetros (inmutables hasta la activación; `update` sigue restringido) y registra proponente y vencimiento
4. Emite `ValuableActionCreated` (evento sin cambios)

#### `proposeValuableActionByAuthority(Types.ValuableAction calldata params, bytes32 proposalRef)`

Lee la referencia derivada con `pendingValuableActions(id)` y pásala a `activateFromGovernance`.

Ruta **restringida** para la autoridad de la comunidad (admin en modo administrado por admin, timelock en modo administrado por gobernanza) y para `BootstrapCoordinator`. Sin verificación de miembro, sin tope y sin vencimiento; se usa para acciones de arranque y cuando la propia autoridad propone. Es la única ruta donde quien llama elige un `proposalRef` explícito de un solo uso.

#### `cancelPendingValuableAction(uint256 id)` / `rejectPendingValuableAction(uint256 id)`

- El proponente puede cancelar su propia acción pendiente en cualquier momento; cualquiera puede cancelarla una vez vencida (`ValuableActionPendingCancelled`).
- La gobernanza (restringido) puede rechazar una acción pendiente (`ValuableActionPendingRejected`).
- Ambas liberan el espacio de pendientes del proponente. El `proposalRef` sigue usado.
- `activateFromGovernance` revierte con `Pending action expired` una vez pasado el vencimiento.

#### `update(uint256 id, Types.ValuableAction calldata params)`

**Propósito**: Modifica los parámetros de una Valuable Action activa.

**Seguridad**:

- Restringido mediante el AccessManager (`ADMIN`, es decir, gobernanza); el indicador `isModerator` del registro se registra pero no se usa como verificación de autorización
- Valida todos los parámetros antes de aplicar los cambios
- Solo se pueden actualizar acciones activas

### Gestión de estado

#### `deactivate(uint256 id)`

**Propósito**: Deshabilitar Valuable Actions sin eliminarlas, impidiendo nuevos compromisos.

**Casos de uso**:

- Deshabilitar temporalmente categorías de trabajo problemáticas
- Tipos de trabajo estacionales (deshabilitar fuera de temporada)
- Respuesta de emergencia ante problemas o explotación descubiertos

#### `activateFromGovernance(uint256 valuableActionId, bytes32 proposalRef)`

**Propósito**: Activar una Valuable Action pendiente tras la aprobación de la gobernanza.

**Seguridad**: Restringido (`ADMIN`). El `proposalRef` debe coincidir con el almacenado cuando se propuso la acción, se rechaza una referencia cero, y una acción pendiente vencida revierte con `Pending action expired`.

## 🛡️ Características de seguridad

### Validación de entradas

```solidity
function _validateValuableAction(Types.ValuableAction calldata params) internal pure {
    // Asegurar recompensas significativas
    if (params.membershipTokenReward == 0) revert Errors.InvalidInput("MembershipToken reward cannot be zero");

    // Validación M-de-N: M debe ser alcanzable con N
    if (params.jurorsMin > params.panelSize) {
        revert Errors.InvalidInput("Minimum jurors cannot exceed panel size");
    }

    // Las ventanas de tiempo deben ser razonables
    if (params.verifyWindow == 0) revert Errors.InvalidInput("Verify window cannot be zero");
    if (params.slashVerifierBps > 10000) revert Errors.InvalidInput("Slash rate cannot exceed 100%");

    // Panel y enfriamiento
    if (params.jurorsMin == 0) revert Errors.InvalidInput("Minimum jurors cannot be zero");
    if (params.panelSize == 0) revert Errors.InvalidInput("Panel size cannot be zero");
    if (params.cooldownPeriod == 0) revert Errors.InvalidInput("Cooldown period cannot be zero");

    // Requisitos de evidencia
    if (bytes(params.evidenceSpecCID).length == 0) {
        revert Errors.InvalidInput("Evidence spec CID cannot be empty");
    }
}
```

### Control de acceso

- **AccessManager (`ADMIN`, gobernanza)**: `update`, `deactivate`, `activateFromGovernance`, `rejectPendingValuableAction`, `proposeValuableActionByAuthority`, `addFounder`, `setValuableActionSBT`, `setIssuancePaused`, `setIssuanceModule`, interruptores de restricción de la comunidad. `setModerator` es un selector restringido aparte (`VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE`).
- **Rol emisor (`VALUABLE_ACTION_REGISTRY_ISSUER_ROLE`)**: `issueEngagement`, `issueVerifiedEngagement`, `issuePosition`, `issueInvestment`, `closePositionToken`, `issueRoleFromPosition`; en poder de los módulos emisores (Engagements, CredentialManager, PositionManager, módulos de inversión).
- **Miembros**: `proposeValuableAction`; el proponente, o cualquiera tras el vencimiento, para `cancelPendingValuableAction`.
- **Público**: acceso de solo lectura a todas las configuraciones de Valuable Action

### Pausa de emisión

`setIssuancePaused(true)` detiene todas las funciones de emisión del registro, incluida `issueVerifiedEngagement` usada por Engagements (por lo que los compromisos aprobados no pueden acuñar SBT mientras esté en pausa), y el cierre de posiciones.

### Ruta de arranque

- **Lista blanca de fundadores**: `addFounder` registra a los fundadores; BootstrapCoordinator verifica `founderWhitelist(founder)` e `isIssuanceModule(requestHub)` antes del arranque. El registro en sí no condiciona nada a la lista blanca.
- **Alcance por comunidad**: un registro por comunidad; la lista de fundadores es la de esa comunidad.

## 📊 Modelo económico

### Recompensas

Cada compromiso aprobado acuña el `membershipTokenReward` de la acción (peso de gobernanza) y un registro soulbound tipado. Las acciones nunca acuñan el token de comunidad: siempre está respaldado 1:1 por USDC y no puede ser una recompensa. Pagar dinero a las personas por roles continuos se hace mediante POSITIONS en PositionManager y la cascada de RevenueRouter.

### Incentivos para verificadores

`verifierRewardWeight` y `slashVerifierBps` **no son comportamiento implementado**. El reconocimiento de verificadores es una ValuableAction "verificar compromisos" definida por la gobernanza que reclaman los jurados que coincidieron con el resultado final (ver Engagements), y la sanción sin staking es la remoción o el veto en VerifierElection.

> **Reputación de precisión del verificador:** la calcula el indexador y la muestra el Manager; no se almacena on-chain.

## 🔄 Integración del flujo de trabajo

### 1. Creación de Valuable Action

```
Necesidad de la comunidad → Propuesta de gobernanza → Voto → Timelock → ValuableAction activada
Alternativa: ruta de autoridad (admin o BootstrapCoordinator) → proposeValuableActionByAuthority → activateFromGovernance
```

### 2. Flujo de envío de trabajo

```
El participante verifica los requisitos de la ValuableAction → Envía el compromiso → Comienza la verificación
```

### 3. Uso de los parámetros de verificación

```
El contrato Engagements lee la ValuableAction → Configura la verificación M-de-N → Selecciona jurados
```

### 4. Integración económica

```
Compromiso aprobado → Acuña la recompensa de MembershipToken → Acuña el ValuableActionSBT tipado (mediante issueVerifiedEngagement)
```

## 📈 Características avanzadas

### Especificaciones de evidencia (IPFS)

Cada Valuable Action referencia un documento IPFS que describe:

- La prueba requerida de finalización del trabajo
- Estándares de calidad y criterios de aceptación
- Requisitos de formato de envío
- Ejemplos de evidencia para mayor claridad

### Sistema de arranque

La lista blanca de fundadores respalda el lanzamiento de la comunidad:

```solidity
function addFounder(address founder) external restricted;
function founderWhitelist(address founder) external view returns (bool);
function getCommunityFounders() external view returns (address[] memory);
```

### Integración con la gobernanza

**Sistema de pendientes** para la aprobación de Valuable Actions controlada por la comunidad:

```solidity
mapping(uint256 => bytes32) public pendingValuableActions; // valuableActionId => proposalRef
mapping(uint256 => address) public pendingProposer;       // miembro que la propuso (0 para propuestas de autoridad)
mapping(uint256 => uint64) public pendingExpiresAt;       // 0 = nunca vence
mapping(address => uint256) public pendingCountByProposer; // acotado por VALUABLE_ACTION_PENDING_CAP
```

### Funciones de consulta

Getters esenciales para la integración con el frontend:

- `getActiveValuableActions()` - Todas las Valuable Actions actualmente activas
- `getCommunityFounders()` - Lista de fundadores de esta comunidad
- `isValuableActionActive(uint256 id)` - Verificación rápida de estado

## 🎛️ Ejemplos de configuración

### Conjuntos de parámetros de ejemplo (solo ilustrativos, no son recomendaciones)

```solidity
// Contribución de código: panel 3-de-5, ventana de 3 días, enfriamiento diario, revocable
membershipTokenReward: 2000, jurorsMin: 3, panelSize: 5, verifyWindow: 259200,
cooldownPeriod: 86400, maxConcurrent: 2, revocable: true, evidenceSpecCID: "Qm..."

// Moderación: panel 2-de-3, ventana de 24 horas, decisiones finales
membershipTokenReward: 300, jurorsMin: 2, panelSize: 3, verifyWindow: 86400,
cooldownPeriod: 3600, maxConcurrent: 5, revocable: false, evidenceSpecCID: "Qm..."
```

Todos los demás campos se establecen como en la estructura anterior; `communityTokenReward`, `investorSBTReward`, `verifierRewardWeight` y `slashVerifierBps` pueden ser 0 porque nada los consume.

## 🔍 Integración con el frontend

### Getters esenciales

```solidity
// Comprobar si una Valuable Action existe y está activa
function isValuableActionActive(uint256 id) external view returns (bool)

// Obtener la configuración completa para mostrar en la interfaz
function getValuableAction(uint256 id) external view returns (Types.ValuableAction memory)

// Listar todas las Valuable Actions activas para la interfaz de selección
function getActiveValuableActions() external view returns (uint256[] memory)

// Gestión de fundadores de la comunidad
function getCommunityFounders() external view returns (address[] memory)
```

### Seguimiento de eventos

```solidity
event ValuableActionCreated(uint256 indexed id, Types.ValuableAction valuableAction, address indexed creator);
event ValuableActionActivated(uint256 indexed id, uint256 indexed proposalId);
event ValuableActionUpdated(uint256 indexed id, Types.ValuableAction valuableAction, address indexed updater);
event ValuableActionDeactivated(uint256 indexed id, address indexed deactivator);
event ValuableActionPendingCancelled(uint256 indexed id, address indexed caller);
event ValuableActionPendingRejected(uint256 indexed id, address indexed caller);
event ModeratorUpdated(address indexed account, bool isModerator, address indexed updater);
```

## 💡 Ejemplos de uso

### Valuable Action de arranque (ruta de autoridad)

```solidity
// BootstrapCoordinator (o el admin) toma prestado el rol para proposeValuableActionByAuthority y activateFromGovernance
proposeValuableActionByAuthority(params, bootstrapRef); // pendiente, sin vencimiento
activateFromGovernance(id, bootstrapRef);               // activa en la misma transacción
```

### Propuesta de un miembro y la única activación de gobernanza

```solidity
// Cualquier miembro (posee el SBT de miembro) propone con su propia wallet
uint256 id = proposeValuableAction(params); // pendiente, vence en 30 días por defecto
bytes32 proposalRef = pendingValuableActions(id); // derivada on-chain

// La gobernanza (timelock) la activa con UNA propuesta
activateFromGovernance(id, proposalRef);

// O el proponente la retira, o la gobernanza la rechaza
cancelPendingValuableAction(id);
rejectPendingValuableAction(id); // restringido
```

ValuableActionRegistry permite a cada comunidad definir su propio sistema de valor: los miembros proponen, la gobernanza activa, y la emisión está condicionada y puede pausarse.

---

_Esta documentación refleja el contrato implementado (`contracts/modules/ValuableActionRegistry.sol`)._
