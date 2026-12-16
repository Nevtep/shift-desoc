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
- `PROVISION_TREASURY_SAFE` crea el Safe de tesorería de la comunidad antes de desplegar el stack (una tesorería EOA requiere la bandera explícita de tesorería EOA).
- `CONFIGURE_ACCESS_PERMISSIONS` llama a `CommunityRegistry.bootstrapCommunity` (registra la comunidad, inicializa la política de ParamController y conecta las direcciones de módulos en una sola transacción) y luego a `BootstrapCoordinator.bootstrapAccessAndRuntime` (roles de acceso e inicialización de runtime en una transacción del coordinador).
- `FINALIZE_AUTHORITY_MODE` realiza el traspaso al Timelock (`Governance-managed`) o deja al deployer como administrador activo (`Admin-managed`).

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

### CommunityRegistry

Registro central que gestiona el ciclo de vida, metadatos y conexión de módulos de la comunidad.

**Funciones Clave**:
- `registerCommunity(...)` / `bootstrapCommunity(...)` → communityId
- `updateCommunityMetadataURI(communityId, newMetadataURI)`
- `setModuleAddress(communityId, moduleKey, address)` / `setModuleAddresses(communityId, ModuleAddresses)` — Configurar conexión de módulos (el registro no tiene un `execute` genérico ni `setModules`)
- `grantCommunityRole(communityId, user, role)` / `revokeCommunityRole(...)` — Asignar roles comunitarios
- `getCommunityModules(communityId)` → el inventario completo de módulos de la comunidad

**Estado**:
```solidity
struct Community {
    string name;
    string description;
    string metadataURI;
    bool active;
    uint256 createdAt;
    // direcciones de módulos: accessManager, membershipToken, governor, timelock, requestHub,
    // draftsManager, engagementsManager, valuableActionRegistry, módulos de verificadores,
    // valuableActionSBT, positionManager, credentialManager, cohortRegistry,
    // investmentCohortManager, revenueRouter, treasuryVault (Safe), treasuryAdapter,
    // communityToken, paramController, commerceDisputes, marketplace, housingManager,
    // projectFactory
    uint256 parentCommunityId;
    uint256[] allyCommunityIds;
}
```

### RequestHub

Foro de discusión on-chain donde los miembros de la comunidad publican necesidades/ideas y colaboran en soluciones.

**Funciones Clave**:
- `createRequest(title, cid, tags)` → requestId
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
- Política de ingresos (`minTreasuryBps`, `minPositionsBps`, destino y reparto del excedente); el pool de inversores es lo que queda después de esos dos
- Configuración de tarifas y límites (por ejemplo, la comisión de redención del token comunitario)
- Política del tope de tenencia del token de membresía

**Acceso**: Todas las mutaciones requieren ejecución via timelock.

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
| **VerifierManager** | Selección de jurados M-de-N; emite `FraudReported` para seguimiento de la gobernanza (sin puntaje de reputación on-chain) |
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
    uint32 membershipTokenReward;   // Tokens de gobernanza acuñados al completar (debe ser > 0)
    ActionCategory category;        // Categoría de alto nivel
    bytes32 roleTypeId;             // Tipo de posición por defecto (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // Puntos por defecto para asignaciones de posición
    VerifierPolicy verifierPolicy;
    uint32 jurorsMin;               // M (aprobaciones mínimas)
    uint32 panelSize;               // N (jurados totales)
    uint32 verifyWindow;            // Límite de tiempo para verificación
    uint32 cooldownPeriod;          // Tiempo entre compromisos (debe ser > 0)
    uint32 maxConcurrent;
    bool revocable;                 // ¿Puede gobernanza revocar?
    string evidenceSpecCID;         // Requisitos de evidencia IPFS (no puede estar vacío)
    // ... más campos almacenados pero inertes, ver abajo
}
```

Varios campos se almacenan y se emiten pero ningún contrato los lee: `communityTokenReward`, `investorSBTReward`, `verifierRewardWeight`, `slashVerifierBps` (solo se valida que sea <= 10000), `evidenceTypes`, `proposalThreshold`, `automationRules`, `activationDelay`, `deprecationWarning`. Hoy no tienen efecto on-chain. El token comunitario siempre está respaldado 1:1, por lo que nunca puede ser una recompensa acuñada de la nada; el pago a los trabajadores proviene de los puntos de posición en el RevenueRouter. Ver [ValuableActionRegistry](./contracts/ValuableActionRegistry.md).

Un miembro propone una acción con `proposeValuableAction` (pendiente, con tope por proponente y vencimiento); la gobernanza la activa con `activateFromGovernance`. No existe una vía por acción de "sin votación".

### Engagements (Compromisos)

Verificación de compromisos de trabajo únicos con votación de jurados M-de-N.

**Ciclo de Vida**: `Enviar → Selección de Jurados → Votación → Resolución → Acuñación de SBT`

**Funciones Clave**:
- `submit(typeId, evidenceCID)` → engagementId
- `selectJurors(engagementId)` — Sortea el panel
- `verify(engagementId, approve)` — Votación de jurados
- `resolveExpired(engagementId)` — Resolución terminal cuando vence la ventana de verificación
- `submitAppeal(engagementId, reason)` → appealId — Apelación del trabajador
- `voteAppeal(appealId, approve)` / `resolveExpiredAppeal(appealId)` — Jurados de apelación (los jurados de compromisos y las apelaciones son el único jurado comunitario; las disputas comerciales no usan jurados comunitarios, ver Capa 5)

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
- Selecciona paneles M-de-N de verificadores elegibles
- Ponderación configurable (uniforme vs proporcional al poder)
- Reporta fraude a VerifierElection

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

**Propósito**: Distribución de ingresos basada en cohortes y custodia de tesorería en un Safe. Las metas de recuperación de los inversores son metas, no garantías: el riesgo es total y el capital solo se recupera desde los ingresos a medida que se producen ventas.

### Componentes

| Contrato | Rol |
|----------|-----|
| **CommunityToken** | Moneda comunitaria, siempre respaldada 1:1 por una stablecoin (USDC en Base); solo reserva |
| **CohortRegistry** | Contabilidad de cohortes de inversión con una meta de recuperación |
| **RevenueRouter** | Cascada basada en pull: tesorería, posiciones de trabajadores, cohortes de inversores |
| **TreasuryAdapter** | Política de tesorería y constructores de payloads para el Safe (no custodia fondos) |
| **TreasuryPolicyGuard** | Guard de transacciones y de módulos del Safe que aplica la política del adapter en el momento de la ejecución |
| **InvestmentCohortManager** | Entrada de inversores (`invest`) y planes de liberación por etapas con custodia y hitos |

### CommunityToken

Moneda comunitaria SIEMPRE respaldada 1:1 por una stablecoin. `decimals()` es igual a los decimales del token de respaldo. El token mantiene solo la reserva: `USDC.balanceOf(token) >= totalSupply()`.

**Funciones Clave**:
```solidity
function mint(uint256 usdcAmount) → tokensAmount        // depositar USDC, obtener tokens 1:1
function redeem(uint256 tokenAmount) → usdcAmount       // quemar tokens, obtener USDC menos la comisión de redención
function mintTo(address to, uint256 amount)             // restringida; quien llama financia un depósito 1:1 en USDC
function getBackingRatio() → ratio                      // puntos base, 10000 = 100%
```

**Propiedades**:
- La comisión de redención (`FEE_ON_WITHDRAW` en ParamController, con tope de 10%) se paga a `treasury`, que debe ser el Safe de la comunidad.
- Toda acuñación, incluida la restringida `mintTo`, se paga con un depósito 1:1, por lo que el token nunca puede acuñarse de la nada (por ejemplo, como recompensa).
- `pause()` detiene `mint`, `redeem` y `mintTo`. No congela las transferencias: los pagos y las compras en el Marketplace siguen funcionando.
- No hay un fondo de tesorería dentro del token. El Safe obtiene USDC redimiendo los tokens comunitarios que recibe del RevenueRouter.

### CohortRegistry

Registra las cohortes de inversión de una comunidad (la comunidad es fija por despliegue).

**Estructura de Cohorte**:
```solidity
struct Cohort {
    uint256 id;
    uint256 communityId;
    uint16 targetRoiBps;      // meta de recuperación en bps del capital invertido, ej. 15000 = 150% (no es una garantía)
    uint64 createdAt;
    uint64 startAt;           // opcional (se almacena; no se aplica en la entrada)
    uint64 endAt;             // vencimiento opcional (0 = ninguno)
    uint32 priorityWeight;    // > 0
    uint256 investedTotal;
    uint256 recoveredTotal;
    bool active;              // se desactiva automáticamente al alcanzar la meta de recuperación
    bytes32 termsHash;        // hash inmutable de los términos de la cohorte
}
```

**Funciones Clave** (todas `restricted`, conectadas mediante roles de AccessManager):
```solidity
function createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active) → cohortId
function addInvestment(cohortId, investor, amount, tokenId)   // solo el registrador de inversiones
function markRecovered(cohortId, amount)                      // solo RevenueRouter
function setCohortActive(cohortId, active)
function getActiveCohorts() → uint256[]
```

### RevenueRouter

Cascada determinista basada en pull. No empuja pagos: avanza índices de acumulación y los titulares reclaman.

**Orden de Distribución** (`routeRevenue(token, amount)`, opcionalmente con un `cohortTag`):
1. **Base de tesorería**: `minTreasuryBps` del monto se acumula en la tesorería comunitaria.
2. **Posiciones de trabajadores**: `minPositionsBps` del monto se reparte por puntos de posición (estos reclamos son los salarios de los trabajadores).
3. **Cohortes de inversores**: el remanente va a las cohortes activas a prorrata de su monto no recuperado (multiplicado por `priorityWeight` cuando la comunidad usa el esquema ponderado). Una cohorte nunca recibe más que su monto no recuperado. Un `cohortTag` da a esa cohorte el primer derecho sobre la parte de inversores.
4. **Excedente (spillover)**: lo que las cohortes no pueden absorber (y los pagos de posiciones sin posiciones registradas) va a posiciones, a la tesorería o se divide, según el `spilloverTarget` de la política.

La parte de los inversores no es un valor bps configurable; es lo que queda después de los mínimos de tesorería y de posiciones.

**Funciones Clave**:
```solidity
function routeRevenue(address token, uint256 amount)                     // restringida (el Marketplace en una comunidad desplegada)
function routeRevenue(address token, uint256 amount, uint256 cohortTag)  // restringida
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

Entrada de inversores y liberación por etapas.

**Funciones Clave**:
```solidity
function createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active) → cohortId   // restringida
function setCohortActive(cohortId, active)                                                          // restringida
function invest(cohortId, amount, acceptedTermsHash, metadata) → tokenId   // el inversor paga directo al Safe; SBT INVESTMENT con weight = amount
function createPlan(PlanTerms) / commit(planId, amount, acceptedTermsHash) / closeCommitments(planId)
function submitMilestone / voteMilestone / attest / finalizeMilestone / releaseTranche
function enableRefund(planId) / claimRefund(planId)
```

- **Entrada directa (`invest`)**: el inversor paga USDC directamente al Safe de la comunidad y recibe un SBT INVESTMENT cuyo peso es igual al monto. No hay retiro: el capital se recupera solo desde la cascada de ingresos. `acceptedTermsHash` debe ser igual al hash de términos de la cohorte (la declaración de riesgo en lenguaje claro).
- **Liberación por etapas (planes)**: el capital comprometido se mantiene en custodia en el manager; el tramo 0 se libera cuando se cierran los compromisos y cada tramo posterior se libera después de que su hito sea validado por los inversores, un atestador, o ambos. Tras un hito fallido o una vez vencido el plazo del plan, la gobernanza puede habilitar reembolsos del saldo no liberado; el capital ya liberado nunca es reembolsable.

**Flujo de Trabajo**: `Venta → Base de Tesorería + Posiciones de Trabajadores + Cohortes de Inversores → Reclamos → Seguimiento de Recuperación → Desactivación Automática de la Cohorte`

---

## Capa 5: Comercio y Vivienda

**Propósito**: La tienda propia de la comunidad y las reservas de vivienda. No hay vendedores externos ni comisión de vendedor: toda venta se paga con el token comunitario y se enruta íntegramente por la cascada del RevenueRouter.

### Componentes

| Contrato | Rol |
|----------|-----|
| **Marketplace** | Tienda comunitaria con custodia; las ofertas las crea la gobernanza o el administrador en modo `Admin-managed` |
| **CommerceDisputes** | Hook opcional de árbitro externo para disputas de compradores (compatible con ERC-792 / `IArbitrableV2`) |
| **HousingManager** | Unidades de vivienda de propiedad comunitaria y reservas, pagadas a través del Marketplace |
| **ProjectFactory** | Registro de proyectos comunitarios, vinculados a una cohorte, una meta y enlaces |

### Marketplace

Superficie de comercio canónica que soporta bienes, servicios y productos impulsados por módulos. Un token de pago por marketplace: el token comunitario.

**Tipos de Oferta**: `GENERIC`, `HOUSING`

**Creación de ofertas**: `createOffer` es `restricted`: una propuesta de gobernanza, o el administrador en modo `Admin-managed`. El `operator` de una oferta solo cumple y liquida órdenes; nunca es beneficiario del pago.

**Ciclo de Vida de la Orden**:
1. El comprador compra (`purchase`, o `purchaseWithBacking`, que acuña tokens comunitarios desde USDC y paga en una sola llamada)
2. El Marketplace mantiene el pago en custodia
3. Para HOUSING: el módulo de producto de la oferta (`HousingManager.consume`) crea la reserva
4. El operador marca la orden como cumplida (`markOrderFulfilled`), lo que inicia la ventana de disputa de 3 días
5. Durante la ventana el comprador puede tomar la política de reembolso de la oferta (`claimPolicyRefund`) o abrir una disputa (`openOrderDispute`)
6. Pasada la ventana cualquiera puede liquidar (`settleOrder`); el monto se enruta por el RevenueRouter

**Funciones Clave**:
```solidity
function createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI) → offerId  // restringida
function setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)       // restringida
function purchase(offerId, params) → orderId
function purchaseWithBacking(offerId, params, maxBackingAmount) → orderId
function markOrderFulfilled(orderId)                                           // operador de la oferta
function settleOrder(orderId)                                                  // sin permisos tras la ventana de disputa
function claimPolicyRefund(orderId)                                            // comprador
function openOrderDispute(orderId, evidenceURI) payable                        // comprador; requiere un árbitro
```

**Política de reembolso**: cada oferta tiene una política de reembolso (`refundBps`, quién paga la tarifa de arbitraje). Sin un árbitro configurado, la política de reembolso es el único remedio.

### CommerceDisputes

Hook de disputas para el comercio, separado de la verificación de trabajo. Las disputas comerciales no las juzgan jurados comunitarios (conflicto de interés). La gobernanza puede conectar un árbitro externo que implemente la interfaz estilo ERC-792 (`IArbitratorV2`/`IArbitrableV2`, con evidencia ERC-1497); no se integra ni se recomienda ningún proveedor, y en Base se necesita un gateway o proxy que implemente la interfaz.

**Resultados**:
- `REFUND_BUYER`: se devuelve la custodia completa al comprador
- `PAY_SELLER`: el monto completo se enruta por el RevenueRouter (el beneficiario es la comunidad, no el operador)
- `POLICY`: el árbitro se negó a fallar; se aplica la política de reembolso de la oferta

**Funciones Clave**:
```solidity
function setDisputeReceiver(address receiver) / setArbitrator(address arbitrator, bytes extraData)   // restringidas
function openDispute(disputeType, relatedId, buyer, seller, amount, evidenceURI) payable             // restringida (Marketplace); crea la disputa en el árbitro
function rule(arbitratorDisputeId, ruling)                                                           // la llama el árbitro
function finalizeDispute(disputeId, outcome)                                                         // respaldo de gobernanza, solo tras el timeout de arbitraje de 30 días
```

**Integración**: la resolución llama a `IDisputeReceiver.onDisputeResolved()` en el Marketplace, que ejecuta el reembolso o la liquidación.

### HousingManager

Inventario de vivienda de propiedad comunitaria y reservas que implementa la interfaz ModuleProduct. Las unidades las crea la gobernanza o el administrador y pertenecen a la comunidad (el único token de unidad se acuña al Safe de tesorería comunitaria). Las reservas se pagan con tokens comunitarios a través del Marketplace, por lo que HousingManager no mueve stablecoins directamente.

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

**Ciclo de Vida de la Reserva**: `PENDING → CHECKED_IN → CHECKED_OUT`, o `PENDING → CANCELLED` (cancelación del huésped antes del check-in) y `REFUNDED`.

**Política de Cancelación**: los reembolsos por cancelación del huésped siguen el `cancellationPolicyBps` de la unidad cuando está definido; si no, los tramos por defecto de la comunidad (corte y porcentaje de reembolso tardío, leídos de ParamController mediante `HOUSING_CANCEL_CUTOFF` y `HOUSING_CANCEL_LATE_REFUND_BPS`).

La propiedad fraccionada o el tiempo compartido no están soportados: cada unidad acuña exactamente un token.

### ProjectFactory

Registro que da visibilidad a los proyectos comunitarios y a las oportunidades de inversión.

**Funciones Clave** (todas `restricted`: gobernanza o administrador):
```solidity
function create(cid, token1155, cohortId, goal, links, initialStatus) → projectId
function updateProject(id, cid, token1155, cohortId, goal, links)
function setProjectStatus(id, next)   // Draft -> Active | Cancelled, Active -> Completed | Cancelled
```

Un proyecto almacena un CID de metadatos, una colección ERC-1155 opcional, un `cohortId` vinculado opcional, una `goal` y hasta 8 enlaces. Es un registro: no custodia fondos, no ejecuta un flujo de recaudación ni valida hitos. Invertir en un proyecto pasa por el flujo de cohortes de la Capa 4.

---

## Resumen de Integración Entre Capas

```
┌─────────────────────────────────────────────────────────────────────┐
│  Capa 5: Comercio         │ Marketplace, HousingManager, Disputes  │
├───────────────────────────┼─────────────────────────────────────────┤
│  Capa 4: Económica        │ CommunityToken, RevenueRouter, Cohortes│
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
- Económica → Todas: RevenueRouter acumula para la tesorería, las posiciones de trabajadores y las cohortes de inversores, que reclaman
- Comercio → Económica: Liquidaciones se enrutan a través de RevenueRouter
