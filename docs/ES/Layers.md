# Capas del Sistema Shift

Este documento proporciona una referencia completa de las cinco capas arquitectónicas del protocolo Shift DeSoc. Cada capa se construye sobre la anterior, creando un sistema completo para gobernanza comunitaria, verificación de trabajo y coordinación económica.

## Política de Staging (Base Sepolia)

Shift se opera actualmente en modo staging-first en Base Sepolia.

- No se requiere soporte heredado en Base Sepolia.
- No se requieren rutas de migración incremental en Base Sepolia.
- Cuando cambia la arquitectura central o el comportamiento de los contratos, el proceso esperado es un redespliegue completo del stack y el descarte de los despliegues de staging anteriores.
- Las nuevas implementaciones deben priorizar un diseño limpio y seguro del estado objetivo por encima de la compatibilidad hacia atrás con despliegues de staging previos.

Esta política aplica únicamente al entorno de staging (Base Sepolia). La política de despliegue en producción puede diferir y debe definirse por separado.

### Secuencia de Despliegue en Staging (Wizard del Manager)

En staging de Base Sepolia, el despliegue de una comunidad sigue una única máquina de estados compartida con un resultado de autoridad final específico de cada modo:

1. `PRECHECKS`
2. `PROVISION_TREASURY_SAFE`
3. `DEPLOY_STACK`
4. `CONFIGURE_ACCESS_PERMISSIONS`
5. `FINALIZE_AUTHORITY_MODE`
6. `VERIFY_DEPLOYMENT`

La finalización queda bloqueada a menos que se confirme el modo de autoridad seleccionado y las verificaciones pasen.

Modos de autoridad:
- `Admin-managed`: el deployer conserva la superficie de administración tras el despliegue para que la validación y el QA en staging sean prácticos sin enrutar repetidamente las operaciones privilegiadas por Governor -> Timelock.
- `Governance-managed`: el deployer entrega el control de administración al Timelock, preservando la ruta de ejecución canónica Governor -> Timelock.

Titulares esperados de ADMIN_ROLE tras `FINALIZE_AUTHORITY_MODE` (verificados por `VERIFY_DEPLOYMENT` con comprobaciones positivas y negativas explícitas):

| Titular | `Admin-managed` | `Governance-managed` |
| --- | --- | --- |
| Deployer (admin de staging) | tiene ADMIN (positivo) | NO tiene ADMIN (negativo) |
| Timelock | NO tiene ADMIN (negativo) | tiene ADMIN (positivo) |
| Coordinador de bootstrap | NO tiene ADMIN (negativo; ayudante de tiempo de despliegue, revocado en ambos modos) | NO tiene ADMIN (negativo) |

La semántica de los pasos es estricta en staging:
- `DEPLOY_STACK` despliega solo el bytecode por comunidad (gobernanza, verificación, economía, comercio, coordinación) mediante factories de capa compartidas.
- `PROVISION_TREASURY_SAFE` crea el AccessManager y el Safe de tesorería de la comunidad en una sola transacción, antes de desplegar el stack (una tesorería EOA requiere la bandera explícita de tesorería EOA).
- `CONFIGURE_ACCESS_PERMISSIONS` llama a `CommunityRegistry.bootstrapCommunity` (registra la comunidad, inicializa la política de ParamController y conecta las direcciones de módulos en una sola transacción), luego instala el guard de la tesorería con una firma del Safe y después envía un solo `BootstrapCoordinator.multicall` con los roles de acceso, el runtime, los miembros, el estado inicial y las conexiones entre módulos. En modo `Admin-managed`, esa misma transacción también cierra la autoridad.
- `FINALIZE_AUTHORITY_MODE` realiza el traspaso al Timelock con una transacción (`Governance-managed`) o solo comprueba que el deployer sea el administrador activo (`Admin-managed`).

En total, 10 firmas en modo `Admin-managed` y 11 en modo `Governance-managed`; ver [BootstrapCoordinator](contracts/BootstrapCoordinator.md).

---

## Capa 1: Coordinación Comunitaria

**Propósito**: Fundación para coordinación comunitaria, discusión y toma de decisiones colaborativa antes de la gobernanza formal.

### Componentes

| Contrato | Rol |
|----------|-----|
| **CommunityRegistry** | Fuente única de verdad para metadatos, parámetros y direcciones de módulos |
| **RequestHub** | Foro de discusión on-chain para necesidades e ideas de la comunidad |
| **DraftsManager** | Desarrollo colaborativo de propuestas con versionado y revisión |
| **ParamController** | Gestión dinámica de parámetros con control de gobernanza |
| **SBTPermissions** | Qué posición o credencial permite a un miembro llamar a una función, junto al AccessManager de la comunidad |

### CommunityRegistry

Registro central que gestiona el ciclo de vida, metadatos y conexión de módulos de la comunidad.

**Funciones Clave**:
- `registerCommunity(...)` / `bootstrapCommunity(...)` → communityId
- `updateCommunityMetadataURI(communityId, newMetadataURI)`
- `setModuleAddress(communityId, moduleKey, address)` / `setModuleAddresses(communityId, ModuleAddresses)` — Configurar conexión de módulos (el registro no tiene un `execute` genérico ni `setModules`)
- `hasCommunityRole(communityId, roleId, account)` → si la cuenta tiene el rol en el AccessManager de la comunidad
- `getCommunityModules(communityId)` → el inventario completo de módulos de la comunidad

**Estado**:
```solidity
struct Community {
    string name;
    string description;
    string metadataURI;
    bool active;
    uint256 createdAt;
    // direcciones de módulos: accessManager, membershipToken, governor, timelock,
    // countingMultiChoice, requestHub, draftsManager, engagementsManager,
    // valuableActionRegistry, módulos de verificadores, valuableActionSBT, positionManager,
    // credentialManager, cohortRegistry, investmentCohortManager, revenueRouter,
    // treasuryVault (Safe), treasuryAdapter, paramController, commerceDisputes,
    // marketplace, storeCatalog, sbtPermissions, positionSanctions, housingManager,
    // projectFactory
    uint256 parentCommunityId;
}
```

### RequestHub

Foro de discusión on-chain donde los miembros de la comunidad publican necesidades/ideas y colaboran en soluciones. Cada hub atiende a la comunidad fijada en su constructor, y solo acepta solicitudes mientras CommunityRegistry lo indica para esa comunidad.

**Funciones Clave**:
- `createRequest(communityId, title, cid, tags)` → requestId
- `postComment(requestId, parentId, cid)` → commentId
- `setRequestStatus(requestId, status)` — Controlado por moderadores

**Flujo de Estado**: `OPEN_DEBATE → FROZEN → ARCHIVED`

### DraftsManager

Desarrollo de propuestas multi-contribuidor con versionado antes de la presentación formal a gobernanza.

**Funciones Clave**:
- `createDraft(requestId, actions, cid)` → draftId
- `addContributor(draftId, contributor)` — Edición colaborativa
- `snapshotVersion(draftId, newVersionCID)` — Versionado inmutable
- `escalateToProposal(draftId, multiChoice, numOptions, description)` → proposalId

**Ciclo de Vida del Borrador**: `DRAFTING → REVIEW → ESCALATED → WON/LOST`

### ParamController

Oráculo de parámetros controlado por gobernanza para toda la configuración del sistema.

**Parámetros Clave**:
- Tiempos de gobernanza (ventana de debate, ventana de votación, retraso de ejecución)
- Configuración de verificación (tamaño del panel, aprobaciones mínimas)
- Política de ingresos (`investorShareCapBps`, lo máximo de una venta comprometido con cohortes de inversores, y `workShareBps`, la parte de las posiciones en el resto); la ventana de objeción de los inversores para una nueva moneda de la tienda
- Plazos de la tienda: plazo de entrega, ventana de reclamo y plazo de respuesta a un reclamo
- Período de revisión de las ofertas de trabajo
- Política del tope de tenencia del token de membresía

**Acceso**: Todas las mutaciones requieren ejecución via timelock.

### SBTPermissions

Uno por comunidad, junto a su AccessManager. La gobernanza decide qué tipo de posición o credencial permite a un miembro llamar a una función, de modo que el trabajo diario (llevar el catálogo, entregar un pedido, responder un reclamo, sancionar una posición) no necesite una propuesta cada vez, mientras la política privilegiada queda con el AccessManager.

**Funciones Clave**:
```solidity
function setRequirements(address target, bytes4[] selectors, RequirementKind kind, bytes32 id)   // restringida: kind POSITION (tipo de posición) o CREDENTIAL (curso)
function passes(address caller, address target, bytes4 selector, uint256 tokenId) → bool         // el SBT propio de quien llama cumple el requisito de la función
function permits(address caller, address target, uint256 tokenId, RequirementKind kind, bytes32 id) → bool
```

**Propiedades**:
- Quien llama pasa el id de su propio SBT; debe pertenecerle, ser de esta comunidad y no estar terminado ni revocado.
- Un módulo que lo usa consulta primero a SBTPermissions y recurre a su AccessManager como respaldo, por lo que el admin del AccessManager nunca queda afuera. Sin requisito, solo aplica el AccessManager.
- Un módulo cerrado en su AccessManager (una emergencia) también queda cerrado para los titulares de SBT.

**Flujo de Trabajo**: `Necesidad Comunitaria → Discusión → Borrador Colaborativo → Revisión → Escalación a Gobernanza`

---

## Capa 2: Gobernanza Democrática

**Propósito**: Gobernanza democrática multi-opción con protección de timelock y toma de decisiones matizada.

### Componentes

| Contrato | Rol |
|----------|-----|
| **ShiftGovernor** | OpenZeppelin Governor con extensiones de votación multi-opción |
| **MembershipTokenERC20Votes** | Tokens de gobernanza puramente basados en mérito |
| **TimelockController** | Retrasos de ejecución y protección de override de emergencia |

### ShiftGovernor

Orquestador de gobernanza que soporta propuestas binarias y multi-opción.

**Funciones Clave**:
```solidity
// Propuesta binaria (OpenZeppelin estándar)
function propose(targets, values, calldatas, description) → proposalId

// Propuesta multi-opción (innovación Shift)
function proposeMultiChoice(targets[][], values[][], calldatas[][], description) → proposalId  // un bundle de acciones por opción (2..10); solo se ejecuta el bundle ganador

// Votación
function castVote(proposalId, support)
function castVoteMultiChoice(proposalId, weights[], reason)

// Flujo de ejecución
function queue(targets, values, calldatas, descriptionHash)
function execute(targets, values, calldatas, descriptionHash)
```

**Configuración**:
| Parámetro | Por Defecto | Propósito |
|-----------|-------------|-----------|
| Retraso de Votación | 1 día | Previene ataques de gobernanza flash |
| Período de Votación | 5 días | Tiempo para participación comunitaria |
| Umbral de propuesta | 0 | Cualquier miembro con poder de voto puede proponer |
| Quórum | 51% | Porcentaje del suministro de votación total en el snapshot que debe participar (A favor + Abstención; En contra no cuenta para el quórum). Las comunidades existentes lo cambian con `updateQuorumNumerator` del propio Governor mediante una propuesta |

### Votación multi-opción (dentro de ShiftGovernor)

Distribución de preferencias ponderada a través de múltiples opciones de propuesta, un bundle de acciones por opción; solo se ejecuta el bundle ganador.

**Distribución de Votos**:
- Los votantes distribuyen peso entre opciones (debe sumar exactamente 100%)
- Ejemplo: 60% Opción A, 40% Opción B
- Soporta expresión de preferencias matizada vs sí/no binario

### MembershipTokenERC20Votes

**Principio Central**: "El poder de gobernanza se GANA, no se compra"

**Propiedades del Token**:
- Solo se acuña cuando los Compromisos son aprobados para completar ValuableActions
- No se puede comprar con ETH/USDC
- Sin recompensas de staking o airdrops
- Capacidades completas de delegación ERC20Votes (el poder delegado cuenta completo al momento de votar)
- Snapshots históricos previenen manipulación de votos
- Tope de tenencia (33% por defecto, `ParamController`): una acuñación o transferencia que deje a un titular por encima del tope revierte (`HoldingCapExceeded`). El tope limita solo las tenencias, no los votos delegados, y solo aplica cuando la comunidad tiene un número mínimo de miembros (por defecto 4). El suministro está limitado a 100M de tokens

**Funciones Clave**:
```solidity
function mint(to, amount, reason) external restricted   // controlado por AccessManager, no por un rol de OpenZeppelin
function delegate(delegatee) public
function getPastVotes(account, blockNumber) → uint256
```

**Flujo de Trabajo**: `Escalación de Borrador → Creación de Propuesta → Período de Votación → Retraso de Timelock → Ejecución`

---

## Capa 3: Verificación y Reputación

**Propósito**: Verificación democrática de trabajo reemplazando bonos económicos con verificadores elegidos por la comunidad.

### Componentes

| Contrato | Rol |
|----------|-----|
| **ValuableActionRegistry** | Capa de políticas y definiciones para todas las acciones valiosas |
| **Engagements** | Presentación de compromisos de trabajo y verificación M-de-N |
| **CredentialManager** | Aplicaciones de certificaciones con alcance de tipo de credencial; también emite la credencial de Miembro de la Comunidad |
| **MembershipInvites** | Vía de invitación a la membresía: un miembro invita a una billetera, el invitado acepta y se emite la credencial de Miembro de la Comunidad |
| **PositionManager** | Ciclo de vida de posiciones con SBT de ROL al éxito |
| **VerifierPowerToken1155** | Poder de verificador no transferible por comunidad |
| **VerifierElection** | Gestión de conjunto de verificadores controlada por gobernanza |
| **VerifierManager** | Candidatos y sorteo de cada jurado M-de-N; emite `FraudReported` para seguimiento de la gobernanza (sin puntaje de reputación on-chain) |
| **JuryRandomness** | Número aleatorio de cada jurado, de Chainlink VRF, pagado por quien envía el trabajo o la apelación |
| **ValuableActionSBT** | Tokens soulbound con 5 tipos (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT) |

### ValuableActionRegistry

Capa de políticas canónica definiendo todas las acciones valiosas y coordinando emisión de SBT.

**Funciones Clave**:
```solidity
// Funciones de emisión (llamadas por contratos gestores)
// (la comunidad es fija por despliegue del registro; todas son `restricted`)
function issueEngagement(to, subtype, actionTypeId, metadata) → tokenId
function issuePosition(to, positionTypeId, points, metadata) → tokenId
function issueInvestment(to, cohortId, weight, metadata) → tokenId
function issueRoleFromPosition(to, roleTypeId, points, issuedAt, endedAt, closeOutcome, metadata) → tokenId

// Ciclo de vida de posición
function closePositionToken(tokenId, outcome)
```

**Configuración de ValuableAction**:
```solidity
// contracts/libs/Types.sol (resumido)
struct ValuableAction {
    uint32 membershipTokenReward;   // Tokens de gobernanza enteros acuñados al completar (debe ser > 0)
    ActionCategory category;        // Categoría de alto nivel
    bytes32 roleTypeId;             // Tipo de posición por defecto (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // Puntos por defecto para asignaciones de posición
    VerifierPolicy verifierPolicy;
    bytes32 metadataSchemaId;       // Identificador del esquema de metadatos
    uint32 jurorsMin;               // M (aprobaciones mínimas)
    uint32 panelSize;               // N (jurados totales)
    uint32 verifyWindow;            // Tiempo para votar, desde que se asigna el jurado (al menos 1 hora)
    uint32 cooldownPeriod;          // Tiempo entre compromisos (debe ser > 0)
    uint32 maxConcurrent;
    address proposer;               // Quién propuso la acción
    string evidenceSpecCID;         // Requisitos de evidencia IPFS (no puede estar vacío)
    string titleTemplate;
}
```

El pago a los trabajadores proviene de los puntos de posición en el RevenueRouter. Ver [ValuableActionRegistry](./contracts/ValuableActionRegistry.md).

Un miembro propone una acción con `proposeValuableAction` (pendiente, con tope por proponente y vencimiento); la gobernanza la activa con `activateFromGovernance`. No existe una vía por acción de "sin votación".

### Engagements (Compromisos)

Verificación de compromisos de trabajo únicos con votación de jurados M-de-N.

**Ciclo de Vida**: `Enviar y pagar el sorteo → Número aleatorio → Jurado asignado → Votación → Resolución → Acuñación de SBT`

**Funciones Clave**:
- `submit(typeId, evidenceCID)` (payable) → engagementId. Pide y paga el número aleatorio del jurado
- `assignJury(selectionId, number)`: JuryRandomness asigna el jurado cuando llega el número
- `verify(engagementId, approve)` — Votación de jurados
- `resolveExpired(engagementId)` — Resolución terminal cuando vence la ventana de verificación
- `submitAppeal(engagementId, reason)` (payable) → appealId — Apelación del trabajador
- `resolveExpiredAppeal(appealId)`: cualquiera cierra una apelación que superó su plazo de votación, o una cuyo panel no se asignó dentro de los 7 días posteriores a su envío; el rechazo se mantiene
- `voteAppeal(appealId, approve)` — Jurados de apelación (los jurados de compromisos y las apelaciones son el único jurado comunitario; las disputas comerciales no usan jurados comunitarios, ver Capa 5)

**Modelo de Privacidad**: Doble capa (agregados públicos + votos individuales internos)

### CredentialManager (Certificaciones)

Aplicaciones de certificaciones por tipo de credencial (un curso). La comunidad es fija por despliegue, por lo que ninguna función recibe `communityId`.

**Funciones Clave**:
```solidity
function defineCourse(bytes32 courseId, address verifier, bool active)       // restringida (AccessManager)
function setCourseVerifier(bytes32 courseId, address newVerifier)           // restringida
function applyForCredential(bytes32 courseId, bytes evidence) → appId
function approveApplication(uint256 appId) → tokenId  // el verificador del curso para su propio curso; si no, el rol aprobador
function rejectApplication(uint256 appId, bytes reason)
function revokeCredential(uint256 tokenId, bytes32 courseId, bytes reason)  // restringida
```

**Ciclo de Vida**: `Definir Tipo de Credencial → Aplicar → Verificador del Curso (o rol aprobador) Aprueba → SBT CREDENTIAL Acuñado`. El `verifier` por curso (un docente o un contrato de autocalificación) puede aprobar aplicaciones solo de su propio curso; el rol aprobador general es el respaldo. La aprobación de posiciones es independiente y requiere la vía restringida a ADMIN.

### PositionManager

Gestiona roles continuos con SBTs de Posición y participación en ingresos.

**Funciones Clave**:
```solidity
function definePositionType(bytes32 roleTypeId, uint32 points, bool active)   // restringida
function applyForPosition(bytes32 roleTypeId, bytes evidence) → appId
function approveApplication(uint256 appId, bytes metadata) → positionTokenId  // restringida (ADMIN); registra con RevenueRouter
function closePosition(uint256 positionTokenId, CloseOutcome outcome, bytes evidenceOrMetadata) → roleTokenId  // restringida; SUCCESS acuña SBT ROLE
```

**Resultados de Cierre**:
| Resultado | Efecto |
|-----------|--------|
| `SUCCESS` | SBT de Compromiso ROLE acuñado (historial certificado) |
| `NEUTRAL` | Sin SBT (no existe una vía de acuñación manual de ROLE fuera de `closePosition`) |
| `NEGATIVE` | Sin SBT (mala conducta/remoción) |

### Sistema de Poder de Verificador (VPS)

Reemplaza el staking económico con elecciones de verificadores controladas por gobernanza.

**VerifierPowerToken1155**:
- ERC-1155 donde token ID = community ID
- No transferible (transferencias deshabilitadas)
- Acuñar/quemar poder está restringido a la vía de autoridad (AccessManager; el Timelock en comunidades `Governance-managed`)

**VerifierElection**:
- Gestiona listas de verificadores por comunidad
- Prohibiciones/habilitaciones con CIDs de razón
- Sincroniza con balances de VPT

**VerifierManager**:
- Fija los candidatos de cada panel cuando se envía el trabajo o la apelación (`freezeJury`), y sortea entre ellos cuando llega el número aleatorio (`drawJury`)
- Ponderación configurable (uniforme vs proporcional al poder)
- Reporta con `FraudReported` a los jurados que votaron contra el resultado final; la gobernanza decide cualquier sanción en VerifierElection

**[JuryRandomness](./contracts/JuryRandomness.md)**:
- Pide un número aleatorio por cada trabajo y por cada apelación, en la moneda nativa de la red
- Guarda el número antes que nada. Si el jurado no se puede asignar, cualquiera lo termina después con `finishAssignment`

### ValuableActionSBT

Tokens soulbound representando todas las contribuciones verificadas.

**Tipos de Token**:
```solidity
enum TokenKind {
    WORK,        // Compromiso de trabajo único completado
    ROLE,        // Rol pasado certificado (de cierre de Posición)
    CREDENTIAL,  // Certificación o formación completada
    POSITION,    // Rol activo en curso
    INVESTMENT   // Membresía de cohorte de inversión
}
```

**Propiedades**:
- No transferible (transferencias ERC721 revierten)
- WorkerPoints con decaimiento basado en tiempo
- Gobernanza puede revocar por mala conducta

**Flujo de Trabajo**: `Definición de Trabajo → Envío de Compromiso → Selección de Verificadores → Votación M-de-N → Acuñación de SBT → Recompensas`

---

## Capa 4: Motor Económico

**Propósito**: Distribución de ingresos basada en cohortes y custodia de tesorería en un Safe. La inversión es financiamiento basado en ingresos: una meta de retorno es una meta, no una garantía; el riesgo es total y el capital solo se recupera desde los ingresos a medida que se producen ventas.

### Componentes

| Contrato | Rol |
|----------|-----|
| **CohortRegistry** | Contabilidad de cohortes de inversión: participación en ventas, meta de retorno, recaudado, liberado y recuperado |
| **RevenueRouter** | Contabilidad basada en pull: primero las cohortes de inversores, luego las posiciones de trabajadores y la tesorería |
| **TreasuryAdapter** | Política de tesorería y constructores de payloads para el Safe (no custodia fondos) |
| **TreasuryPolicyGuard** | Guard de transacciones y de módulos del Safe que aplica la política del adapter en el momento de la ejecución |
| **InvestmentCohortManager** | Rondas de inversión: escrow, tramos liberados por hitos, objeciones de inversores y el jurado |
| **PositionSanctions** | Suspende la parte de ingresos de una posición hasta que la gobernanza levante la sanción |
| **InvestorApproval** | Consentimiento de los inversores, contado por cohorte, para reemplazar los contratos que les pagan, y objeciones a una nueva moneda de la tienda |

### PositionSanctions

Uno por comunidad. Cuando un titular actúa contra la comunidad, el titular de la posición de coordinación (según lo configurado en SBTPermissions) o la autoridad del AccessManager sanciona el token de la posición y queda suspendida de inmediato: sin aviso, período de gracia ni duración. Nadie sanciona su propia posición.

**Funciones Clave**:
```solidity
function sanction(uint256 positionTokenId, bytes reason, uint256 tokenId)   // posición de coordinación (SBTPermissions) o autoridad
function lift(uint256 positionTokenId)                                      // solo autoridad: la apelación es una propuesta de gobernanza
function isSuspended(uint256 positionTokenId) → bool
```

**Propiedades**:
- Solo se detiene la parte de ingresos de la posición. Mientras está suspendida, va a la tesorería de la comunidad, nunca a otras posiciones.
- Los inversores, las inversiones y lo ya ganado no se tocan: el RevenueRouter lo mantiene reclamable.
- La sanción termina cuando la gobernanza la levanta o la posición se revoca. La compensación, si la hay, es una propuesta ordinaria de gasto de tesorería.

### CohortRegistry

Registra las cohortes de inversión de una comunidad (la comunidad es fija por despliegue). Una cohorte es una ronda de recaudación.

**Estructura de la Cohorte**:
```solidity
enum Status { OPEN, COLLECTING, ENDED, FAILED }

struct Cohort {
    uint256 projectId;     // proyecto de ProjectFactory, 0 = todo el emprendimiento
    uint16 shareBps;       // participación en ventas declarada para el monto objetivo completo
    uint16 targetRoiBps;   // meta de retorno sobre el capital invertido (>= 10000), no una garantía
    Status status;
    bool releasesStopped;  // el dinero no liberado volvió a los inversores
    address manager;       // cohort manager que la creó
    bytes32 termsHash;
    uint256 targetAmount;  // nadie invierte por encima
    uint256 minAmount;     // por debajo al vencer el plazo, la ronda fracasa
    uint256 raised;
    uint256 released;      // dinero ya entregado a la comunidad
    uint256 recovered;     // pagado a los inversores hasta ahora
}
```

**Participaciones**: mientras una ronda está abierta se reserva todo su `shareBps`; tras el cierre la participación es proporcional a lo recaudado (`shareBps * raised / targetAmount`), y la cohorte cobra solo sobre lo liberado (`shareBps * released / targetAmount`). El tope de inversores (`INVESTOR_SHARE_CAP_BPS`) se aplica por venta: las cohortes generales más las cohortes del proyecto de esa venta.

**Funciones Clave** (`restricted`; los escritores además se verifican por dirección exacta: el cohort manager y el RevenueRouter):
```solidity
function createCohort(projectId, shareBps, targetRoiBps, targetAmount, minAmount, termsHash) → cohortId   // cohort manager
function addInvestment / closeRound / failRound / release / stopReleases                                 // cohort manager
function markRecovered(cohortId, amount)                                                                 // RevenueRouter
function payableNow(cohortId) / owedTotal(cohortId) / owedTo(cohortId, investor) / collecting(projectId)
function setRevenueRouter(addr) / setCohortManager(addr)   // después de la primera vez, solo con InvestorApproval.isApproved
```

No hay interruptor manual de activación: una cohorte termina cuando recupera su meta, y una cohorte financiada a la que todavía se le debe no puede desactivarse.

### RevenueRouter

Contabilidad determinista basada en pull. No empuja pagos: avanza índices de acumulación y los titulares reclaman.

**Orden de Distribución** (`routeRevenue(token, amount, projectId)`):
1. **Cohortes de inversores**: solo cuando el token es la moneda de inversión inmutable. Cada cohorte que cobra, general o del `projectId` de la venta, toma su participación de la venta, limitada a lo que se le puede pagar ahora.
2. **Trabajo y tesorería**: el resto se reparte según `workShareBps`: esa parte va a las posiciones por puntos (estos reclamos son los salarios de los trabajadores) y el resto a la tesorería. Sin posiciones registradas, o para una posición suspendida, la parte de trabajo va a la tesorería.

**Funciones Clave**:
```solidity
function routeRevenue(address token, uint256 amount, uint256 projectId)  // restringida (el Marketplace en una comunidad desplegada)
function registerPosition(uint256 tokenId) / unregisterPosition(uint256 tokenId)   // restringida (PositionManager)
function claimPosition(uint256 tokenId, address token, address to)       // titular del SBT POSITION
function claimInvestment(uint256 tokenId, address token, address to)     // titular del SBT INVESTMENT
function withdrawTreasury(address token, uint256 amount, address to)     // solo la tesorería comunitaria (Safe)
```

`withdrawTreasury` solo puede usar el acumulado de tesorería (`treasuryAccrual(token)`), por lo que no puede tocar los derechos de trabajadores ni de inversores, que se contabilizan por separado y salen únicamente mediante `claimPosition` y `claimInvestment`. Ver [RevenueRouter](./contracts/RevenueRouter.md).

### TreasuryAdapter y el Safe

La tesorería comunitaria es un Safe (`treasuryVault` en el CommunityRegistry). `TreasuryAdapter` mantiene la política estática y construye payloads listos para el Safe; nunca custodia fondos y no ejecuta nada (sus constructores son `view`).

**Política que mantiene**:
| Regla | Comportamiento |
|-------|----------------|
| Tokens | Lista permitida de tokens gastables |
| Destinos | Lista permitida de direcciones de destino |
| Llamadas registradas | Lista permitida de pares `(target, selector)` que el Safe puede llamar |
| Tope por transacción | `capBps` opcional por token sobre el saldo del Safe; desactivado por defecto |

No hay límite semanal de pagos ni un 10% por defecto. El gasto se aplica en la ejecución mediante `TreasuryPolicyGuard` (un guard de transacciones y de módulos del Safe); `validateSpend` en el adapter es solo orientativo. La gobernanza gasta mediante una propuesta: el Timelock (propietario del Safe) ejecuta un payload construido con `buildSafeExecTx`. Convertir USDC de la tesorería en gasto fuera de la cadena es un proceso externo a los contratos. Ver [Safe Treasury](./guides/Safe-Treasury.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md) y el [runbook de emergencia](./guides/Treasury-Emergency-Runbook.md).

### InvestmentCohortManager

Rondas de inversión. Una ronda es una cohorte con uno o más hitos.

**Funciones Clave**:
```solidity
function createRound(RoundTerms t) → cohortId        // restringida: participación, meta de retorno, monto objetivo, mínimo, plazo, ventana de objeción, tramos, fechas límite, hashes de hitos
function invest(cohortId, amount, acceptedTermsHash, metadata) → tokenId   // el dinero queda en escrow; SBT INVESTMENT acuñado ahora con weight = amount
function closeRound(cohortId)                        // cualquiera, alcanzado el monto objetivo o vencido el plazo
function withdraw(cohortId)                          // el inversor retira el dinero que sigue en escrow
function submitMilestone(cohortId, evidenceHash)     // restringida
function objectMilestone(cohortId)                   // inversor; una mayoría del dinero recaudado abre una disputa
function requestArbitration(cohortId)                // payable: cualquiera (normalmente un objetor) paga el costo del arbitraje, dentro de los 30 días desde la objeción (ARBITRATION_REQUEST_PERIOD)
function rule(disputeId, ruling)                     // solo el árbitro (ERC-792)
function finalizeMilestone(cohortId)                 // cualquiera, al terminar la ventana de objeción
function setArbitrator(arbitrator, extraData)        // restringida
```

- **Escrow**: el dinero invertido queda en el manager hasta que la ronda cierra. Por debajo del mínimo al vencer el plazo, la ronda fracasa y los inversores retiran todo. Al cierre, el tramo 0 va al Safe y la cohorte empieza a cobrar.
- **Hitos**: la comunidad presenta cada hito con su evidencia. Sin una objeción mayoritaria en la ventana, cualquiera lo finaliza y se libera el siguiente tramo. Con una objeción mayoritaria, un objetor lo lleva al árbitro y paga; la falta de fallo dentro de los 90 días desde la solicitud (`ARBITRATION_TIMEOUT`) cuenta a favor de la comunidad; un fallo a favor de los inversores, o un hito no presentado antes de su fecha límite, detiene las liberaciones y los inversores retiran lo no liberado. El capital ya liberado nunca es reembolsable.
- **Jurado**: una ronda con hitos necesita un árbitro. Kleros V2 todavía no funciona en Base, así que el árbitro que una comunidad configure hoy no es un jurado externo y así debe describirse en los términos de inversión.

**Flujo de Trabajo**: `Ronda → Escrow → Cierre (tramo 0) → Hitos (tramos) → Ventas → Primero los inversores → Reclamos → La cohorte termina en su meta`

---

## Capa 5: Comercio y Vivienda

**Propósito**: La tienda propia de la comunidad, las reservas de vivienda y el trabajo puntual pagado. No hay vendedores externos ni comisión de vendedor: toda venta de la tienda se paga en una moneda aceptada (la moneda de inversión o una agregada con `proposeCurrency`) y se enruta íntegramente por el RevenueRouter.

### Componentes

| Contrato | Rol |
|----------|-----|
| **StoreCatalog** | Lo que vende la comunidad: ofertas, precios, stock y proveedores de stock permitidos (no guarda dinero) |
| **Marketplace** | Checkout con custodia: compra, entrega, cancelación, liquidación y la ventana de reclamo |
| **CommerceDisputes** | Reclamos y disputas de pedidos, con un árbitro externo opcional (compatible con ERC-792 / `IArbitrableV2`) |
| **HousingManager** | Unidades de vivienda de propiedad comunitaria y reservas, un proveedor de stock detrás del mismo checkout |
| **ProjectFactory** | Registro de proyectos comunitarios, con una meta y enlaces; las cohortes y las ofertas de la tienda apuntan a un proyecto |
| **WorkOffers** | Trabajo puntual pagado desde una custodia: un trabajador por oferta, verificado por el jurado de los compromisos |

Cada módulo tiene una sola responsabilidad: el catálogo no guarda dinero, CommerceDisputes tampoco, el Marketplace guarda la custodia de la tienda, y WorkOffers guarda la custodia de las ofertas de trabajo. Las llamadas entre módulos (`takeUnit`, `restoreUnit`, `holdOrder`, `onDisputeResolved`) son funciones `restricted` cuyo rol se otorga en el AccessManager al módulo que llama.

### StoreCatalog

Guarda las ofertas de una comunidad. La gestión diaria les corresponde a los titulares de la posición de gestor de la tienda (SBTPermissions); la autoridad del AccessManager siempre puede hacer lo mismo, y es la única que fija la política.

**Campos de la oferta**: tipo de stock (`COUNTED`, `UNLIMITED` o `PROVIDER`), proveedor e id de producto (ofertas de proveedor), precio base (siempre mayor que cero), stock, `projectId` opcional, `currency` (0 = la moneda de inversión), el tipo de posición que entrega la oferta y una URI de metadatos.

**Funciones Clave**:
```solidity
function createOffer(OfferParams p, uint256 positionTokenId) → offerId          // posición de gestor de la tienda o autoridad
function updateOffer(offerId, active, basePrice, positionTokenId)               // posición de gestor de la tienda o autoridad
function addStock(offerId, units, positionTokenId) / removeStock(...)           // posición de gestor de la tienda o autoridad, ofertas contadas
function setStockProvider(provider, allowed)                                    // restringida
function setCommunityActive(bool) / pause() / unpause()                         // restringida
function takeUnit(offerId) / restoreUnit(offerId)                               // restringida: otorgada al Marketplace
```

### Marketplace

Checkout de todas las ofertas de la tienda. Un solo token de pago: USDC (`usdc()`).

**Ciclo de Vida del Pedido**:
1. El comprador compra con `purchase(offerId, params, maxPrice)`; el Marketplace toma una unidad del catálogo y retiene el USDC en custodia. Una compra se rechaza si el RevenueRouter no puede enrutar USDC.
2. En las ofertas de proveedor (alojamiento), el `consume` del proveedor crea la reserva.
3. Un titular de la posición de entrega de la oferta marca el pedido como entregado (`markOrderDelivered`), lo que registra quién entregó e inicia la ventana de reclamo (3 días por defecto).
4. Si nadie entrega dentro del plazo de entrega (14 días por defecto), cualquiera puede cancelar el pedido y el comprador recupera todo (`cancelUndeliveredOrder`).
5. Durante la ventana el comprador puede reclamar (CommerceDisputes), si la comunidad tiene árbitro configurado.
6. Pasadas las ventanas cualquiera puede liquidar (`settleOrder`); el monto se enruta por el RevenueRouter.

**Funciones Clave**:
```solidity
function purchase(offerId, params, maxPrice) → orderId
function markOrderDelivered(orderId, positionTokenId)       // posición de entrega (SBTPermissions) o autoridad
function cancelUndeliveredOrder(orderId)                    // cualquiera, tras el plazo de entrega; paga al comprador
function settleOrder(orderId)                               // sin permisos, tras las ventanas
function holdOrder(orderId) / onDisputeResolved(orderId, refundAmount)   // restringidas: otorgadas a CommerceDisputes
```

**Stock**: un reembolso total o una cancelación antes de la entrega devuelve la unidad al stock; un reembolso parcial la deja vendida.

### CommerceDisputes

Reclamos y disputas de pedidos, separados de la verificación de trabajo. Las disputas comerciales no las juzgan jurados de la comunidad (la comunidad es la vendedora). La gobernanza puede conectar un árbitro externo que implemente la interfaz estilo ERC-792 (`IArbitratorV2`/`IArbitrableV2`, con evidencia ERC-1497); no se incluye ni se recomienda ningún proveedor, y en Base hace falta un gateway o proxy que implemente la interfaz. Sin árbitro no se puede reclamar ningún pedido y la tienda lo avisa antes de la compra.

**Flujo del reclamo**: el comprador reclama un monto con evidencia. La comunidad, a través de un titular de la posición que la gobernanza eligió en SBTPermissions (o la autoridad), acepta, ofrece un monto menor o manda el reclamo al jurado. El comprador acepta la oferta o la manda al jurado. Una comunidad que calla paga el reclamo y un comprador que calla acepta la oferta. Quien rechaza el acuerdo paga el arbitraje: el comprador que rechaza una oferta, la comunidad que manda el reclamo. Los plazos de respuesta son de 3 días por defecto y son ajustes de gobernanza (entre 1 y 30 días).

**Fallos**: el jurado elige uno de los dos montos: `1` el reclamo del comprador, `2` la oferta de la comunidad (cero si no hubo). Si se niega a fallar, queda lo que habría dado el silencio.

**Funciones Clave**:
```solidity
function claimOrder(orderId, amount, evidenceURI)                                 // comprador; requiere un árbitro
function acceptClaim(orderId, positionTokenId)                                    // comunidad: posición (SBTPermissions) o autoridad
function offerClaim(orderId, offer, positionTokenId)                              // comunidad
function sendClaimToJury(orderId, evidenceURI, positionTokenId) payable           // la comunidad paga el arbitraje
function acceptClaimOffer(orderId) / rejectClaimOffer(orderId, evidenceURI) payable   // comprador
function closeExpiredClaim(orderId)                                               // cualquiera, tras el plazo
function setArbitrator(address arbitrator, bytes extraData)                       // restringida
function rule(arbitratorDisputeId, ruling)                                        // llamada por el árbitro
function finalizeDispute(disputeId, outcome) / cancelDispute(disputeId)           // respaldo de gobernanza, tras el timeout de arbitraje de 90 días
```

**Integración**: un reclamo retiene el pedido en el Marketplace (`holdOrder`); la resolución llama a `onDisputeResolved` sobre él, que ejecuta el reembolso y enruta el resto.

### HousingManager

Inventario de vivienda de propiedad comunitaria y reservas que implementa la interfaz ModuleProduct. Las unidades las crea la gobernanza o el administrador y pertenecen a la comunidad (el único token de unidad se acuña al Safe de tesorería comunitaria). Las reservas se pagan en USDC a través del Marketplace, por lo que HousingManager no mueve stablecoins directamente. Es un proveedor de stock: la autoridad lo permite en el catálogo (`setStockProvider`) y cada oferta de alojamiento apunta a una unidad.

**Gestión de Unidades**:
```solidity
function createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps) → unitId   // restringida
function updateUnit(unitId, active, basePrice)                                           // restringida
```

**Interfaz ModuleProduct**:
```solidity
function quote(productId, params, basePrice) → finalPrice
function consume(productId, buyer, params, amountPaid, orderId) → reservationId
function onOrderSettled(productId, resourceId, outcome)
```

**Ventana de reclamo**: en los pedidos de alojamiento la ventana corre desde la fecha de inicio de la reserva hasta 3 días después de su fin, se haya marcado o no el check-in o el check-out; una estancia que nadie marcó cuenta como realizada en la fecha reservada.

**Ciclo de Vida de la Reserva**: `PENDING → CHECKED_IN → CHECKED_OUT`, o `PENDING → CANCELLED` (cancelación del huésped antes del check-in) y `REFUNDED`.

**Política de Cancelación**: una cancelación del huésped antes del check-in se reembolsa según la primera regla que aplique:
1. La política de la comunidad en ParamController, cuando `HOUSING_CANCEL_CUTOFF` no es cero: reembolso total hasta esa cantidad de segundos antes del check-in, y `HOUSING_CANCEL_LATE_REFUND_BPS` después.
2. El `cancellationPolicyBps` propio de la unidad, cuando es mayor que cero.
3. Los tramos por defecto: 100% con 7 días o más hasta el check-in, 50% con 3 días o más, y nada con menos.

La propiedad fraccionada o el tiempo compartido no están soportados: cada unidad acuña exactamente un token.

### ProjectFactory

Registro que da visibilidad a los proyectos comunitarios y a las oportunidades de inversión.

**Funciones Clave** (todas `restricted`: gobernanza o administrador):
```solidity
function create(cid, token1155, goal, links, initialStatus) → projectId
function updateProject(id, cid, token1155, goal, links)
function setProjectStatus(id, next)   // Draft -> Active | Cancelled, Active -> Completed | Cancelled
```

Un proyecto almacena un CID de metadatos, una colección ERC-1155 opcional, una `goal` y hasta 8 enlaces. Las cohortes y las ofertas de la tienda apuntan a un proyecto, no al revés. Es un registro: no custodia fondos, no ejecuta un flujo de recaudación ni valida hitos. Invertir en un proyecto pasa por una ronda de inversión de la Capa 4 que declara el proyecto.

### WorkOffers

Trabajo puntual pagado desde una custodia. La tesorería o un miembro publica una tarea con su pago; un trabajador la toma y entrega un compromiso; el jurado de `Engagements` lo verifica. Se registra como módulo de extensión, no como módulo fijo. Ver [WorkOffers](./contracts/WorkOffers.md).

**Ciclo de vida de la oferta**: `OPEN → TAKEN → DELIVERED → REVIEW o REJECTED → PAID o REFUNDED`, con una disputa antes del cierre cuando la parte que perdió va al árbitro externo.

**Funciones Clave**:
```solidity
function publish(actionTypeId, currency, amount, deliveryPeriod, chosenWorker, descriptionURI) → offerId   // tesorería o miembro
function chooseWorker(offerId, worker, positionTokenId)                 // financiador; ofertas de la tesorería: posición (SBTPermissions) o autoridad
function take(offerId) / giveBack(offerId) / deliver(offerId, engagementId)   // trabajador
function startReview(offerId) / reopen(offerId) / settle(offerId)       // cualquiera, cuando corresponde
function accept(offerId, positionTokenId) / cancel(offerId, positionTokenId)   // financiador, como en chooseWorker
function object(offerId, evidenceURI, positionTokenId) payable          // financiador, tras una aprobación
function disputeRejection(offerId, evidenceURI) payable                 // trabajador, tras un rechazo definitivo
function rule(disputeId, ruling)                                        // el árbitro de la oferta
function setArbitrator(arbitrator, extraData) / pause() / unpause()     // restringidas
```

---

## Resumen de Integración Entre Capas

```
┌─────────────────────────────────────────────────────────────────────┐
│  Capa 5: Comercio         │ Tienda, Housing, Disputas, Ofertas     │
├───────────────────────────┼─────────────────────────────────────────┤
│  Capa 4: Económica        │ RevenueRouter, Cohortes, Sanciones     │
├───────────────────────────┼─────────────────────────────────────────┤
│  Capa 3: Verificación     │ Engagements, VPS, SBTs, Gestores       │
├───────────────────────────┼─────────────────────────────────────────┤
│  Capa 2: Gobernanza       │ Governor, Counting, MembershipToken    │
├───────────────────────────┼─────────────────────────────────────────┤
│  Capa 1: Coordinación     │ Registry, RequestHub, Drafts, Params   │
└─────────────────────────────────────────────────────────────────────┘
```

**Flujos de Datos**:
- Coordinación → Gobernanza: Borradores escalan a propuestas
- Gobernanza → Todas las Capas: Timelock ejecuta cambios de parámetros
- Verificación → Gobernanza: Compromisos aprobados acuñan MembershipTokens
- Verificación → Económica: Posiciones se registran con RevenueRouter
- Verificación → Comercio: La decisión definitiva del jurado resuelve las ofertas de trabajo
- Económica → Todas: RevenueRouter acumula para la tesorería, las posiciones de trabajadores y las cohortes de inversores, que reclaman
- Comercio → Económica: Liquidaciones se enrutan a través de RevenueRouter
