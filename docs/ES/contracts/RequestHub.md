# Contrato RequestHub

## 🎯 Propósito y Función

RequestHub es el **punto de entrada descentralizado de discusión** para la coordinación comunitaria en el ecosistema Shift DeSoc. Funciona como un foro on-chain donde los miembros publican necesidades, colaboran en soluciones y llevan las discusiones hacia propuestas de gobernanza accionables. Este contrato implementa la "Capa de Coordinación Comunitaria" que conecta la discusión informal con los procesos formales de gobernanza.

**Funciones Clave:**

- Foro de discusión comunitaria con comentarios jerárquicos
- Gestión del ciclo de vida de solicitudes (OPEN_DEBATE → FROZEN → ARCHIVED)
- Sistema de moderación con control de acceso basado en roles
- Mecanismos de límite de frecuencia y prevención de spam
- Configuración opcional de recompensas (bounty), con los fondos en el Safe de tesorería de la comunidad
- Integración con ValuableAction: un engagement de una sola vez completa el trabajo y paga la recompensa de forma atómica

## 🏗️ Arquitectura Central

### Estructuras de Datos

```solidity
/// Entidad principal de solicitud con metadatos y contenido de la discusión
struct Request {
    uint256 communityId;      // Comunidad propietaria
    address author;           // Creador de la solicitud
    string title;             // Título legible
    string cid;               // Hash de contenido IPFS
    Status status;            // OPEN_DEBATE | FROZEN | ARCHIVED
    uint64 createdAt;         // Marca de tiempo de creación
    uint64 lastActivity;      // Último comentario (seguimiento de actividad)
    string[] tags;            // Categorización para descubrimiento
    uint256 commentCount;     // Métrica de actividad de la discusión
    address bountyToken;      // ERC20 usado para el pago de la recompensa
    uint256 bountyAmount;     // Monto opcional de recompensa (0 si no hay)
    uint256 linkedValuableAction; // ValuableAction de una sola vez (0 si no hay)
    bool consumed;            // True cuando el engagement se completó
    address winner;           // Destinatario final
}

/// Estructura de comentario que soporta discusiones en hilos
struct Comment {
    uint256 requestId;        // Solicitud padre
    address author;           // Autor del comentario
    string cid;               // Hash de contenido IPFS
    uint256 parentCommentId;  // Jerarquía en hilos (0 para nivel superior)
    uint64 createdAt;         // Marca de tiempo de creación
    bool isModerated;         // Oculto por un moderador
}
```

### Gestión de Estado

**Almacenamiento de Solicitudes:**

```solidity
mapping(uint256 => Request) public requests;              // Todas las solicitudes por ID
uint256[] internal localRequests;                         // IDs de solicitudes de la comunidad vinculada
uint256 public nextRequestId = 1;                         // IDs autoincrementales
uint256 public boundCommunityId;                          // Definido por la primera solicitud
bool public communityBound;
mapping(uint256 => address) public approvedWinner;        // Destinatario preaprobado de la recompensa por solicitud
```

Cada despliegue de RequestHub atiende a una comunidad: el primer `createRequest` vincula el hub a ese id de comunidad y las solicitudes posteriores para otra comunidad revierten con `Community mismatch`.

**Almacenamiento de Comentarios:**

```solidity
mapping(uint256 => Comment) public comments;              // Todos los comentarios por ID
mapping(uint256 => uint256[]) public requestComments;     // Solicitud → IDs de comentarios
uint256 public nextCommentId = 1;                         // IDs autoincrementales
```

**Almacenamiento del Límite de Frecuencia:**

```solidity
mapping(address => uint256) public userRequestCount;  // usuario → solicitudes creadas hoy
mapping(address => uint256) public userLastPostTime;  // usuario → marca de tiempo de la última solicitud o comentario
```

## ⚙️ Funciones y Lógica Clave

### Gestión de Solicitudes

#### `createRequest(communityId, title, cid, tags) → requestId`

Crea una nueva discusión comunitaria con validación y límite de frecuencia:

```solidity
function createRequest(
    uint256 communityId,
    string calldata title,
    string calldata cid,
    string[] calldata tags
) external returns (uint256 requestId) {
    _bindOrRequireCommunity(communityId); // Vincula el hub a la primera comunidad (modo de comunidad única)
    // El contador diario se reinicia cuando la última publicación del usuario es de un día anterior
    _requireNotRateLimited(msg.sender);   // Protección anti-spam

    // Validación de entradas
    if (bytes(title).length == 0) revert Errors.InvalidInput("Title cannot be empty");
    if (bytes(cid).length == 0) revert Errors.InvalidInput("Content CID cannot be empty");

    // Crear la solicitud con estado inicial OPEN_DEBATE
    requestId = nextRequestId++;
    Request storage request = requests[requestId];
    request.communityId = communityId;
    request.author = msg.sender;
    request.title = title;
    request.cid = cid;
    request.status = Status.OPEN_DEBATE;
    request.createdAt = uint64(block.timestamp);
    request.lastActivity = uint64(block.timestamp);
    request.tags = tags;

    // Actualizar el índice de la comunidad y el límite de frecuencia
    localRequests.push(requestId);
    userRequestCount[msg.sender]++;
    userLastPostTime[msg.sender] = block.timestamp;
    emit RequestCreated(requestId, communityId, msg.sender, title, cid, tags);
}
```

### Sistema de Comentarios

#### `postComment(requestId, parentCommentId, cid) → commentId`

Soporta discusiones en hilos con validación:

```solidity
function postComment(
    uint256 requestId,
    uint256 parentCommentId,
    string calldata cid
) external returns (uint256 commentId) {
    Request storage request = requests[requestId];
    if (request.author == address(0)) revert Errors.InvalidInput("Request does not exist");
    if (request.status == Status.FROZEN || request.status == Status.ARCHIVED) {
        revert Errors.InvalidInput("Request is not open for comments");
    }

    _requireNotRateLimited(msg.sender);
    if (bytes(cid).length == 0) revert Errors.InvalidInput("Content CID cannot be empty");

    // Validar la jerarquía del comentario padre
    if (parentCommentId != 0) {
        Comment storage parentComment = comments[parentCommentId];
        if (parentComment.requestId != requestId) {
            revert Errors.InvalidInput("Parent comment not in this request");
        }
    }

    // Crear el comentario y actualizar el seguimiento de actividad
    commentId = nextCommentId++;
    Comment storage comment = comments[commentId];
    comment.requestId = requestId;
    comment.author = msg.sender;
    comment.cid = cid;
    comment.parentCommentId = parentCommentId;
    comment.createdAt = uint64(block.timestamp);

    // Actualizar metadatos e índices de la solicitud
    requestComments[requestId].push(commentId);
    request.lastActivity = uint64(block.timestamp);
    request.commentCount++;
    userLastPostTime[msg.sender] = block.timestamp;  // los comentarios mueven la marca de tiempo pero nunca el contador diario
}
```

### Sistema de Moderación

#### Moderación Basada en Roles

```solidity
function _requireModerator(uint256 communityId, address user) internal view {
    if (!communityRegistry.hasRole(communityId, user, communityRegistry.MODERATOR_ROLE()) &&
        !communityRegistry.communityAdmins(communityId, user)) {
        revert Errors.NotAuthorized(user);
    }
}
```

Un moderador es quien tiene `MODERATOR_ROLE` en la comunidad o un admin de esa comunidad. No existe anulación de admin global.

**Poderes de Moderación:**

- `setRequestStatus(requestId, newStatus)` - Cambiar el estado de la solicitud (FROZEN para detener nuevos comentarios). Se puede fijar cualquier estado desde cualquier otro; el contrato no impone el orden OPEN_DEBATE → FROZEN → ARCHIVED
- `moderateComment(commentId, hide)` - Ocultar/mostrar comentarios individuales
- `setApprovedWinner(requestId, winner)` - Preaprobar al destinatario de un engagement de una sola vez (no se puede borrar)
- Las decisiones de moderación pueden revertirse por la gobernanza actuando mediante la configuración de admins y roles de la comunidad

### Sistema de Límite de Frecuencia

#### Protección Anti-Spam

```solidity
function _requireNotRateLimited(address user) internal view {
    uint256 lastPost = userLastPostTime[user];

    // Omitir el límite en la primera publicación (lastPost == 0)
    if (lastPost == 0) return;

    // Límite diario: máximo 10 solicitudes por día
    uint256 dayStart = (block.timestamp / 1 days) * 1 days;
    if (lastPost >= dayStart && userRequestCount[user] >= 10) {
        revert Errors.InvalidInput("Rate limit exceeded");
    }

    // Tiempo mínimo entre publicaciones: 1 minuto
    if (block.timestamp - lastPost < 60) {
        revert Errors.InvalidInput("Post too soon after previous post");
    }
}
```

Los límites son por usuario, no por comunidad: un RequestHub atiende a una sola comunidad, por lo que los contadores se indexan solo por usuario. Solo `createRequest` incrementa el contador diario (y lo reinicia en un día nuevo). Los comentarios están sujetos al espaciado de 1 minuto y se bloquean mientras el usuario está en el límite diario de solicitudes, pero no cuentan para el tope de 10 por día.

## 🛡️ Características de Seguridad

### Integración de Control de Acceso

- **Validación de Comunidad:** el primer `createRequest` comprueba que la comunidad exista en `CommunityRegistry` y vincula el hub a ella. No hay una compuerta de credencial de miembro ni de titular de tokens para publicar: cualquier dirección puede crear solicitudes y comentarios, limitada solo por los límites de frecuencia descritos abajo
- **Moderación Basada en Roles:** Los roles de moderador y admin los define la gobernanza de la comunidad
- **Privilegios del Creador**: Los autores de solicitudes tienen permisos especiales para vincular ValuableActions

### Límite de Frecuencia y Prevención de Spam

- **Limitación temporal:** 60 segundos mínimo entre dos publicaciones cualesquiera (solicitudes o comentarios) de un usuario
- **Límites diarios:** Máximo 10 solicitudes por usuario por día (los comentarios no cuentan para el tope)
- **Excepción de primera publicación:** No se penaliza a los usuarios nuevos por falta de historial
- **Por usuario en este hub:** el hub atiende a una comunidad, por lo que los límites se indexan solo por usuario
- **No pausable:** RequestHub no tiene interruptor de pausa; la pausa de módulos que manejan fondos se aplica a los módulos de tesorería y comercio, y una recompensa la custodia el Safe de tesorería, no este contrato

### Validación de Entradas

```solidity
// Validación de contenido
if (bytes(title).length == 0) revert Errors.InvalidInput("Title cannot be empty");
if (bytes(cid).length == 0) revert Errors.InvalidInput("Content CID cannot be empty");

// Validación de jerarquía
if (parentCommentId != 0) {
    Comment storage parentComment = comments[parentCommentId];
    if (parentComment.requestId != requestId) {
        revert Errors.InvalidInput("Parent comment not in this request");
    }
}

// Validación de comunidad (la primera solicitud vincula el hub; las siguientes deben coincidir)
try communityRegistry.getCommunity(communityId) returns (CommunityRegistry.Community memory) {
    // La comunidad existe
} catch {
    revert Errors.InvalidInput("Community does not exist");
}
```

### Salvaguardas de Moderación

- **Protección de Estado:** Las solicitudes congeladas/archivadas impiden nuevos comentarios
- **Supervisión de la gobernanza:** la comunidad puede cambiar quién tiene el rol de moderador y el conjunto de admins mediante gobernanza
- **Rastro de Auditoría:** Todos los cambios de estado y la moderación de comentarios se registran mediante eventos

## 🔗 Puntos de Integración

### Integración con CommunityRegistry

```solidity
// Validación de comunidad y metadatos
CommunityRegistry public immutable communityRegistry;

// Comprobación de roles para moderación
function _requireModerator(uint256 communityId, address user) internal view {
    if (!communityRegistry.hasRole(communityId, user, communityRegistry.MODERATOR_ROLE()) &&
        !communityRegistry.communityAdmins(communityId, user)) {
        revert Errors.NotAuthorized(user);
    }
}
```

### Integración con ValuableAction (Verificación de Trabajo)

```solidity
// Vincular solicitudes con el sistema de verificación de trabajo
function linkValuableAction(uint256 requestId, uint256 valuableActionId) external {
    Request storage request = requests[requestId];
    if (request.author == address(0)) revert Errors.InvalidInput("Request does not exist");

    // Solo el autor de la solicitud o un admin de la comunidad pueden vincular ValuableActions
    if (msg.sender != request.author) {
        _requireCommunityAdmin(request.communityId, msg.sender);
    }

    // La acción debe estar activa y ser de categoría ENGAGEMENT_ONE_SHOT
    if (!valuableActionRegistry.isValuableActionActive(valuableActionId)) revert Errors.InvalidValuableAction(valuableActionId);
    // ... en caso contrario revert Errors.InvalidInput("Not a one-shot action")

    request.linkedValuableAction = valuableActionId;
    emit ValuableActionLinking(requestId, valuableActionId, msg.sender);
}
```

### Recompensa y flujo de engagement de una sola vez

El escrow de recompensas está implementado. La recompensa se configura en una solicitud y se financia hacia el **Safe de tesorería de la comunidad** (`treasuryVault` en CommunityRegistry); RequestHub no la custodia.

```solidity
// Cualquiera puede financiar o aumentar una recompensa hasta que se apruebe un ganador o la solicitud se consuma.
// Solo transfiere el incremento (delta) desde quien llama hacia el vault de tesorería de la comunidad.
function addBounty(uint256 requestId, address token, uint256 amount) external
```

- Revierte si el token es cero, el monto es cero, el vault de tesorería no está definido, ya se aprobó un ganador o la solicitud ya se consumió.
- El token queda fijado por la primera llamada (`Bounty token mismatch` después) y el monto solo puede aumentar (`Bounty cannot decrease`).
- Quien llama debe haber aprobado a RequestHub para mover `delta` del token; la transferencia va directo al vault de tesorería.

```solidity
// Autor o admin de la comunidad; solo se puede vincular una ValuableAction ENGAGEMENT_ONE_SHOT activa
function linkValuableAction(uint256 requestId, uint256 valuableActionId) external

// Moderador o admin de la comunidad; no se puede cambiar una vez definido
function setApprovedWinner(uint256 requestId, address winner) external

// Lo llama el ganador aprobado
function completeEngagement(uint256 requestId, bytes calldata metadata)
    external nonReentrant returns (uint256 engagementTokenId)
```

`completeEngagement` es un único paso atómico: requiere una ValuableAction vinculada y un ganador aprobado, marca la solicitud como consumida, emite un engagement WORK mediante `ValuableActionRegistry.issueEngagement` y luego paga la recompensa con `transferFrom(treasuryVault, winner, amount)`. Por lo tanto, el Safe debe haber otorgado a RequestHub una asignación (allowance) ERC20 suficiente para el pago; de lo contrario toda la transacción revierte. Emite `OneShotEngagementCompleted`, y `BountyReady` solo cuando se definió un monto de recompensa.

### Sistema de Eventos para Integración Off-chain

```solidity
event RequestCreated(uint256 indexed requestId, uint256 indexed communityId, address indexed author, string title, string cid, string[] tags);
event CommentPosted(uint256 indexed requestId, uint256 indexed commentId, address indexed author, string cid, uint256 parentCommentId);
event RequestStatusChanged(uint256 indexed requestId, Status indexed newStatus, address indexed moderator);
event CommentModerated(uint256 indexed requestId, uint256 indexed commentId, address indexed moderator, bool hidden);
event BountyAdded(uint256 indexed requestId, uint256 indexed communityId, address indexed token, uint256 amount, address funder);
event ValuableActionLinking(uint256 indexed requestId, uint256 indexed valuableActionId, address indexed linker);
event ApprovedWinnerSet(uint256 indexed requestId, address indexed winner, address indexed setter);
event BountyReady(uint256 indexed requestId, uint256 indexed communityId, address indexed winner, address token, uint256 amount);
event OneShotEngagementCompleted(uint256 indexed requestId, address indexed winner, address bountyToken, uint256 bountyAmount, uint256 engagementTokenId);
```

## 📊 Modelo Económico

### Sistema de Recompensas

- **Incentivos Directos:** Los miembros pueden financiar una recompensa en una solicitud; los fondos van al Safe de tesorería de la comunidad.
- **Token ERC20:** un token por solicitud, fijado por la primera llamada de financiación; el monto solo puede aumentar.
- **Pago:** vinculado a una ValuableAction de una sola vez y a un ganador aprobado; se paga de forma atómica junto con el SBT de engagement, desde el Safe mediante una asignación.
- **Financiación acumulativa:** una llamada define el nuevo total, y solo la diferencia se transfiere desde quien llama.

### Economía del Límite de Frecuencia

- **Primeras Publicaciones Gratuitas:** Sin barreras para nuevos miembros de la comunidad
- **Calidad sobre Cantidad:** Los límites diarios de solicitudes fomentan contribuciones reflexivas
- **Un hub por comunidad:** participar en varias comunidades implica usar un hub por comunidad

## 🎛️ Ejemplos de Configuración

### Configuración de Despliegue

```solidity
// Desplegar con integración de CommunityRegistry y ValuableActionRegistry
RequestHub requestHub = new RequestHub(address(communityRegistry), address(valuableActionRegistry));
```

### Parámetros del Límite de Frecuencia

```solidity
// Fijos en _requireNotRateLimited (no configurables mediante ParamController)
// 10 solicitudes por usuario por día UTC (el contador se reinicia en la primera solicitud del usuario de un día nuevo)
// 60 segundos mínimo entre dos publicaciones cualesquiera de un usuario
```

### Flujo de Moderación

```solidity
// 1. Otorgar el rol de moderador mediante CommunityRegistry
communityRegistry.grantCommunityRole(communityId, moderatorAddress, MODERATOR_ROLE);

// 2. El moderador puede gestionar el contenido
requestHub.setRequestStatus(spamRequestId, Status.FROZEN);     // Detener nuevos comentarios
requestHub.moderateComment(inappropriateCommentId, true);     // Ocultar comentario

// 3. La gobernanza puede cambiar quién tiene el rol de moderador (otorgar/revocar mediante el conjunto de admins de la comunidad)
```

## 🚀 Características Avanzadas

### Descubrimiento por Etiquetas

```solidity
// Filtrado eficiente por etiquetas para descubrir contenido
function getRequestsByTag(uint256 communityId, string calldata tag) external view returns (uint256[] memory)
function getRequestsByTag(string calldata tag) external view returns (uint256[] memory)  // comunidad vinculada
// Filtra on-chain (consume mucho gas; se recomienda indexar off-chain). Devuelve los IDs de solicitudes que coinciden.
```

### Seguimiento de Actividad

```solidity
// Métricas de actividad de la solicitud para analizar la salud de la comunidad
struct Request {
    uint64 createdAt;         // Hora de creación
    uint64 lastActivity;      // Hora del último comentario
    uint256 commentCount;     // Nivel de participación en la discusión
    // ... otros campos
}
```

### Hilos Jerárquicos de Comentarios

```solidity
// Soporte para discusiones anidadas de comentarios
struct Comment {
    uint256 parentCommentId;  // 0 para nivel superior, commentId para respuestas
    // Permite construir árboles de comentarios off-chain
}
```

### No implementado

Estas ideas no están construidas y todavía no tienen un issue asociado: escalado automático de una solicitud a borrador/propuesta, sondeos de señalización de consenso, moderación ponderada por reputación, distribución de recompensas a varios destinatarios o con bloqueo temporal, stake-to-post y compartir solicitudes entre comunidades. No debe confiarse en ellas.

## 📈 Patrones de Uso

### Ciclo de Vida de la Discusión Comunitaria

1. **Creación de Solicitud:** Un miembro identifica una necesidad/oportunidad
2. **Fase de Discusión:** Debate abierto y desarrollo de soluciones
3. **Escalado:** Los miembros llevan a mano las solicitudes con buen respaldo a DraftsManager y ShiftGovernor (no hay escalado automático)
4. **Asignación de Trabajo**: Solicitudes vinculadas a ValuableActions de una sola vez con un ganador aprobado
5. **Resolución:** El ganador llama a `completeEngagement` (SBT de engagement más pago de la recompensa); un moderador archiva la solicitud

### Flujos de Moderación

1. **Moderación Proactiva:** Los moderadores congelan solicitudes problemáticas
2. **Moderación Reactiva:** Gestión de contenido a nivel de comentario
3. **Revisión de la gobernanza:** la comunidad puede cambiar moderadores y admins mediante gobernanza
4. **Evolución de Políticas:** Actualizaciones de las guías de moderación impulsadas por la comunidad

### Flujos de Integración

1. **Solicitud → Engagements**: Vincular solicitudes con la verificación de trabajo mediante ValuableActions
2. **Discusión → Propuestas:** la discusión ocurre aquí; los borradores y propuestas se crean en DraftsManager y ShiftGovernor (sin escalado automático)
3. **Recompensas → Pago:** se financian en el Safe de tesorería; las paga `completeEngagement` mediante una asignación ERC20 del Safe

Esta implementación de RequestHub proporciona la capa de discusión fundamental para la coordinación comunitaria descentralizada, permitiendo la identificación estructurada de necesidades comunitarias y el desarrollo colaborativo de soluciones, con un camino manual hacia los procesos formales de gobernanza.
