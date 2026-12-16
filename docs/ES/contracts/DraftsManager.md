# Contrato DraftsManager

## 🎯 Propósito y rol

DraftsManager habilita el **desarrollo colaborativo de propuestas** dentro del ecosistema Shift DeSoc, y ofrece un flujo estructurado para que las comunidades desarrollen propuestas de gobernanza mediante colaboración entre múltiples contribuyentes, control de versiones y construcción de consenso antes de escalarlas formalmente a la votación on-chain.

El contrato sirve como puente entre las discusiones de RequestHub y las propuestas formales de gobernanza, y asegura que las ideas de la comunidad se desarrollen, revisen y refinen a fondo mediante procesos colaborativos antes de llegar a la etapa de votación.

## 🏗️ Arquitectura central

### Estructuras de datos

```solidity
struct Draft {
    uint256 communityId;           // Comunidad de origen
    uint256 requestId;             // Solicitud de origen opcional
    address author;                // Creador original
    address[] contributors;        // Todos los contribuyentes
    ActionBundle actions;          // Acciones de gobernanza a ejecutar
    string[] versionCIDs;         // Historial de versiones (IPFS)
    DraftStatus status;           // Etapa actual del flujo de trabajo
    uint64 createdAt;             // Marca de tiempo de creación
    uint64 reviewStartedAt;       // Inicio de la fase de revisión
    uint64 finalizedAt;           // Marca de tiempo de finalización
    uint256 proposalId;           // Propuesta de gobernanza vinculada
    ReviewState reviews;          // Retroalimentación de la comunidad
    mapping(address => bool) isContributor;
    ActionBundle[] options;        // borradores de opción múltiple: un paquete por opción
    bytes32 optionsHash;           // compromiso con todas las opciones, 0 si es binario
}

// Almacenamiento: arreglo dinámico de borradores
Draft[] internal _drafts;

struct ActionBundle {
    address[] targets;      // Direcciones de contratos a llamar
    uint256[] values;       // Valores de ETH para cada llamada
    bytes[] calldatas;      // Datos de la llamada a la función
    bytes32 actionsHash;    // Hash para verificación
}

struct ReviewState {
    uint256 supportCount;        // Revisiones positivas
    uint256 opposeCount;         // Revisiones negativas
    uint256 neutralCount;        // Retroalimentación neutral
    uint256 requestChangesCount; // Solicitudes de cambios
    uint256 totalReviews;        // Total de revisiones
    mapping(address => Review) reviews;
}
```

### Flujo de estados

```
DRAFTING → REVIEW → FINALIZED → ESCALATED → [WON/LOST]
    ↓         ↓         ↓           ↓
Desarrollo  Feedback   Listo para  En votación
colaborativo comunitario Propuesta  de gobernanza
```

## ⚙️ Funciones clave y lógica

### Creación y gestión de borradores

```solidity
function createDraft(
    uint256 requestId,      // Opcional: 0 si es independiente
    ActionBundle calldata actions,
    string calldata versionCID
) external returns (uint256 draftId)
```

**Crea un nuevo borrador colaborativo** con una versión inicial y acciones de gobernanza.

- **Integración con la comunidad**: Usa el `communityId` inmutable fijado en el despliegue
- **Vinculación de solicitud**: Conexión opcional con las discusiones de RequestHub
- **Sin compuerta de membresía**: cualquier dirección puede crear un borrador; el control pasa al autor y a los contribuyentes
- **Definición de acciones**: Especifica las acciones de gobernanza exactas a ejecutar
- **Seguimiento de versiones**: Versionado inmutable del contenido en IPFS

**Validación**:
- Obtiene las direcciones de los módulos mediante `CommunityRegistry.getCommunityModules(communityId)`, y revierte si la comunidad configurada no existe o RequestHub no está definido.
- Si `requestId > 0`, exige que RequestHub reconozca la solicitud (propagando `Request does not exist`).
- Si `requestId > 0`, la solicitud debe pertenecer a la misma comunidad (`Community mismatch` en caso contrario).
- Rechaza longitudes distintas de `targets`/`values`/`calldatas` y recalcula `actionsHash` para protegerse contra manipulaciones. El paquete de acciones queda fijo en la creación; las versiones posteriores solo añaden CID de contenido.

### Funciones colaborativas

```solidity
function addContributor(uint256 draftId, address contributor) external
function removeContributor(uint256 draftId, address contributor) external
function snapshotVersion(uint256 draftId, string calldata newVersionCID) external
```

**Colaboración entre múltiples contribuyentes** que habilita:

- **Gestión de permisos**: El autor y los contribuyentes tienen los mismos derechos; los contribuyentes y las instantáneas solo pueden cambiar mientras el borrador está en `DRAFTING`
- **Control de versiones**: Instantáneas de contenido IPFS que solo se agregan (`versionCIDs`); el paquete de acciones on-chain no cambia
- **Edición colaborativa**: Se puede añadir a varios miembros de la comunidad como contribuyentes
- **Seguimiento de cambios**: Pista de auditoría completa de las modificaciones

### Sistema de revisión y consenso

```solidity
function submitReview(
    uint256 draftId,
    ReviewType reviewType,    // SUPPORT, OPPOSE, NEUTRAL, REQUEST_CHANGES
    string calldata reasonCID // Retroalimentación detallada (IPFS)
) external

function retractReview(uint256 draftId) external        // el revisor retira una revisión activa

function submitForReview(uint256 draftId) external      // autor o contribuyente: DRAFTING -> REVIEW
function finalizeForProposal(uint256 draftId) external  // autor o contribuyente: REVIEW -> FINALIZED
```

**Construcción de consenso comunitario** mediante:

- **Tipos de revisión**: Apoyar, oponerse, neutral o solicitar cambios
- **Sistema de retroalimentación**: Razonamiento detallado mediante contenido en IPFS
- **Umbrales de consenso**: Requisitos de apoyo configurables (60% por defecto), calculados como `supportCount / totalReviews`, por lo que las revisiones de oposición, neutrales y de solicitud de cambios también cuentan en el denominador
- **Una revisión por dirección**: una revisión retirada no puede reenviarse desde la misma dirección (`AlreadyReviewed`)
- **Requisitos de tiempo**: Períodos mínimos de revisión (3 días por defecto)
- **Compuertas de calidad**: Requisitos de cantidad mínima de revisiones (3 por defecto)

### Escalamiento a la gobernanza

```solidity
function escalateToProposal(
    uint256 draftId,
    bool multiChoice,   // debe coincidir con el tipo de borrador
    string calldata description
) external returns (uint256 proposalId)

// Los borradores de opción múltiple llevan un paquete de acciones completo por opción (2..10)
function createMultiChoiceDraft(
    uint256 requestId,
    ActionBundle[] calldata options,
    string calldata versionCID
) external returns (uint256 draftId)
```

**Integración fluida con la gobernanza**:

- **Propuestas binarias**: Votaciones de gobernanza estándar de sí/no
- **Votación de opción múltiple**: Decisiones complejas con múltiples opciones
- **Integración con Governor**: Envío directo a ShiftGovernor
- **Seguimiento de propuestas**: Vinculación bidireccional con el sistema de gobernanza

`escalateToProposal` puede llamarlo el autor o un contribuyente y requiere el estado `FINALIZED`. El proponente en el Governor es el propio contrato DraftsManager, que no tiene poder de voto, por lo que, con un umbral de propuesta mayor que 0, el escalamiento solo funciona si la dirección del DraftsManager tiene suficiente poder de voto delegado (`MembershipTokenERC20Votes` permite delegar a cualquier dirección). Con el umbral por defecto del despliegue (0) no hace falta delegar.

## 🛡️ Características de seguridad

### Control de acceso

```solidity
modifier onlyAuthorOrContributor(uint256 draftId) {
    Draft storage draft = _drafts[draftId];
    if (msg.sender != draft.author && !draft.isContributor[msg.sender]) {
        revert NotAuthorized(msg.sender);
    }
    _;
}
```

**Permisos colaborativos**:

- **Autor y contribuyentes**: ambos pueden añadir o quitar contribuyentes, crear instantáneas de versión, enviar a revisión, finalizar y escalar; solo el autor es fijo (no se puede quitar al autor)
- **Restricciones de revisión**: Los contribuyentes no pueden revisar sus propios borradores
- **Compuertas de estado**: Las operaciones están restringidas por la etapa actual del flujo de trabajo

**Control de gobernanza por timelock**:

- **Actualizaciones de resultado**: `updateProposalOutcome()` permite al autor, a los contribuyentes o al timelock de la comunidad obtenido de `CommunityRegistry`; revierte si el timelock no está definido o quien llama no está autorizado.
- **Mutadores de administración**: `updateGovernor()` y `updateConfiguration()` son `restricted` mediante el AccessManager de la comunidad (no existe una dirección `timelock` a nivel de contrato). El flujo de despliegue no asigna los selectores de DraftsManager a un rol dedicado (`unwired` en `access-matrix.json`), por lo que recurren al `ADMIN_ROLE` del AccessManager: el deployer durante el bootstrap administrado por admin y el timelock de la comunidad una vez que la gobernanza es la administradora.

### Validación de consenso

```solidity
// Cumplimiento del período mínimo de revisión
if (timeElapsed < reviewPeriod) {
    revert ReviewPeriodNotMet(reviewPeriod - timeElapsed);
}

// Validación del umbral de apoyo
uint256 supportBps = (reviewState.supportCount * 10000) / reviewState.totalReviews;
if (supportBps < supportThresholdBps) {
    revert InsufficientSupport(supportBps, supportThresholdBps);
}
```

**Aseguramiento de calidad**:

- **Compuertas de tiempo**: Previene propuestas apresuradas
- **Requisitos de consenso**: Asegura el apoyo de la comunidad
- **Mínimos de revisión**: Garantiza retroalimentación adecuada
- **Validación de estado**: Hace cumplir la progresión correcta del flujo de trabajo

### Validación de entradas

- **Contenido no vacío**: Se validan los CID de versión (el `reasonCID` de las revisiones no se valida)
- **Verificaciones de dirección cero**: Previene direcciones de contribuyentes inválidas
- **Transiciones de estado**: Hace cumplir una progresión válida del flujo de trabajo
- **Límites de parámetros**: Umbrales de apoyo ≤ 100%

## 🔗 Puntos de integración

### Integración con RequestHub

```solidity
// Vínculo directo desde las discusiones de la comunidad
uint256 draftId = draftsManager.createDraft(
    requestId,    // Vincula a una discusión específica de RequestHub
    actions,
    versionCID
);
```

**Flujo fluido de discusión → propuesta**:

- **Vinculación de solicitud**: Conexión opcional con las discusiones de la comunidad
- **Preservación del contexto**: Guarda solo el vínculo `requestId`; la discusión permanece en RequestHub
- **Misma comunidad**: la solicitud debe pertenecer a la comunidad del borrador
- **Sin acoplamiento con recompensas**: las recompensas viven en RequestHub y DraftsManager no las lee

### Integración con ShiftGovernor

```solidity
// Creación directa de la propuesta: las opciones se reenvían como arreglos anidados
if (multiChoice) {
    proposalId = IGovernorLike(governor).proposeMultiChoice(targets, values, calldatas, description);
}
```

**Flujo de gobernanza**:

- **Ejecución de acciones**: Traducción directa a llamadas de gobernanza
- **Soporte de opción múltiple**: Escenarios de votación complejos
- **Seguimiento de propuestas**: Vinculación bidireccional de IDs
- **Actualizaciones de resultado**: Seguimiento del estado de éxito/fracaso

**Autorización del resultado**: `updateProposalOutcome` (solo desde `ESCALATED`, con resultado `WON` o `LOST`) puede llamarlo el autor del borrador, un contribuyente o el timelock de la comunidad. El contrato no lee el estado de la propuesta en el Governor, por lo que el resultado registrado es un valor de registro manual, no un resultado verificado.

### Integración con CommunityRegistry

**Contexto de la comunidad**:

- **Búsqueda de módulos**: resuelve RequestHub y el timelock de la comunidad mediante `getCommunityModules`
- **Configuración**: `reviewPeriod`, `minReviewsForEscalation` y `supportThresholdBps` se almacenan en DraftsManager (no en ParamController) y se cambian mediante `updateConfiguration`, restringido por AccessManager
- **Una comunidad por despliegue**: `communityId` es inmutable; no existe un flujo entre comunidades ni de alianzas

**Validación**: La existencia de la comunidad y la configuración de RequestHub se hacen cumplir mediante `CommunityRegistry.getCommunityModules(communityId)`, y la vinculación opcional de la solicitud se valida mediante `RequestHub.getRequest`.

## 📊 Modelo económico

### Alineación de incentivos

El DraftsManager crea incentivos económicos para el **desarrollo de propuestas de calidad**:

- **Reconocimiento de contribuyentes**: Atribución pública a todos los contribuyentes (listas de autor y contribuyentes, eventos indexados)
- **Seguimiento de resultados**: Los estados `WON`/`LOST` se registran de forma manual (ver Integración con ShiftGovernor)
- **Sin recompensas on-chain**: el contrato no paga ni emite nada; no hay integración de reputación ni de puntos

### Gestión de recursos

**Optimización de gas**:

- **Almacenamiento eficiente**: Mappings para búsquedas O(1)
- **Orientado a eventos**: Indexación off-chain para consultas complejas
- **Mínimo on-chain**: IPFS para el almacenamiento de contenido grande
- **Operaciones por lotes**: Acciones combinadas para mayor eficiencia

## 🎛️ Ejemplos de configuración

### Parámetros de gobernanza de la comunidad

```solidity
// Comunidad conservadora (altos requisitos de consenso)
reviewPeriod = 7 days;
minReviewsForEscalation = 5;
supportThresholdBps = 7500; // se requiere 75% de apoyo

// Comunidad ágil (iteración más rápida)
reviewPeriod = 1 days;
minReviewsForEscalation = 3;
supportThresholdBps = 6000; // se requiere 60% de apoyo
```

### Escenarios de integración

**RequestHub → DraftsManager → Gobernanza**:

```solidity
// 1. La comunidad discute la necesidad en RequestHub
uint256 requestId = requestHub.createRequest(communityId, "Treasury Upgrade", cid, tags);

// 2. Un desarrollador crea el borrador de la propuesta
uint256 draftId = draftsManager.createDraft(requestId, actions, "v1.0");

// 3. Desarrollo colaborativo
draftsManager.addContributor(draftId, contributor1);
draftsManager.snapshotVersion(draftId, "v2.0");

// 4. Revisión de la comunidad
draftsManager.submitForReview(draftId);
// Varios miembros de la comunidad revisan...

// 5. Escalamiento a la gobernanza
draftsManager.finalizeForProposal(draftId);
uint256 proposalId = draftsManager.escalateToProposal(draftId, false, description);

// 6. Seguimiento del resultado
draftsManager.updateProposalOutcome(draftId, DraftStatus.WON);
```

## Estado actual de la implementación

### Funcionalidades completadas ✅

- **Creación y gestión de borradores** con validación de comunidad/solicitud mediante `CommunityRegistry` y `RequestHub`
- **Control de versiones** mediante instantáneas respaldadas en IPFS
- **Sistema de revisión** con umbrales de apoyo configurables y mínimo de revisiones
- **Escalamiento a la gobernanza** hacia ShiftGovernor (binario y de opción múltiple)
- **Autorización del resultado** restringida al autor/contribuyentes o al timelock de la comunidad
- **Controles de administración** restringidos mediante el AccessManager, con eventos `GovernorUpdated` y `ConfigurationUpdated`

### No implementado (ideas, sin issue de seguimiento)

Nada de lo siguiente existe en el contrato, el indexador ni el Manager, y hoy ningún issue de Linear lo sigue. Se lista para que nadie asuma que está disponible:

- **Analítica e indicadores** de calidad de revisión e impacto de los contribuidores
- **Hooks de automatización** (simulaciones, puntaje off-chain) para apoyar decisiones de finalización
- **Flujos de coordinación entre comunidades**

## 🚀 Características avanzadas

### Sistema de control de versiones

**Versionado lineal** para propuestas (sin ramas ni fusiones):

- **Historial inmutable**: Todos los CID de versión se almacenan de forma permanente y en orden
- **Direccionamiento por contenido**: IPFS asegura la integridad del contenido
- **Espacio compartido**: Varios contribuyentes agregan instantáneas al mismo historial
- **Compuerta de revisión**: solo se revisa el borrador tal como está al iniciar la revisión; las instantáneas se bloquean tras `submitForReview`

### No implementado

Los borradores entre comunidades, la ejecución condicional o paramétrica de propuestas y la analítica on-chain (seguimiento de éxito, métricas de contribuyentes, calidad de las revisiones) son ideas, no funcionalidades de este contrato. Las propuestas de opción múltiple están implementadas (ver Escalamiento a la gobernanza); la analítica se deriva off-chain por el indexador.

### Funciones administrativas (protegidas por gobernanza)

**Actualizaciones controladas por AccessManager (gobernanza):**

```solidity
function updateGovernor(address newGovernor) external restricted {
    if (newGovernor == address(0)) revert Errors.ZeroAddress();
    address oldGovernor = governor;
    governor = newGovernor;
    emit GovernorUpdated(oldGovernor, newGovernor);
}

function updateConfiguration(
    uint256 newReviewPeriod,
    uint256 newMinReviews,
    uint256 newSupportThreshold
) external restricted {
    if (newSupportThreshold > 10000) revert Errors.InvalidInput("Support threshold cannot exceed 100%");
    reviewPeriod = newReviewPeriod;
    minReviewsForEscalation = newMinReviews;
    supportThresholdBps = newSupportThreshold;
    emit ConfigurationUpdated(newReviewPeriod, newMinReviews, newSupportThreshold);
}
```

**Propiedades de seguridad**:

- El AccessManager es la única autoridad para las mutaciones administrativas (la gobernanza, una vez que el timelock tiene `ADMIN_ROLE`)
- Emite eventos para la trazabilidad de los cambios de gobernanza/control
- La validación de entradas previene estados de configuración inválidos

### Otras ideas (no implementadas, sin issue de seguimiento)

La redacción asistida por IA, la simulación de propuestas antes de votar, la coordinación de gobernanza entre redes, la ponderación de revisiones por historial de contribución y las recompensas en tokens por contribuciones de calidad no forman parte del contrato actual y no tienen seguimiento en Linear. La reputación de verificadores y de trabajadores de engagements son sistemas separados y no alimentan las revisiones de DraftsManager.

### Flujos de integración

**DraftsManager sirve como el eslabón crítico** en el pipeline completo de gobernanza de Shift DeSoc:

RequestHub (Discusión) → DraftsManager (Desarrollo) → ShiftGovernor (Votación) → TimelockController (Ejecución)

Esto crea un **sistema de gobernanza integral** donde:

1. Las **necesidades de la comunidad** se identifican y discuten
2. Las **soluciones colaborativas** se desarrollan y refinan
3. La **construcción de consenso** ocurre antes de la votación formal
4. Las **propuestas de calidad** llegan a la etapa de gobernanza
5. Se logra la **ejecución exitosa** de las decisiones de la comunidad

El resultado es una **gobernanza de mayor calidad** con mejor participación de la comunidad y procesos de toma de decisiones más reflexivos.
