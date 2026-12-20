# Arquitectura del Sistema Shift DeSoc

Este documento ofrece una visión general de alto nivel de la arquitectura del sistema Shift DeSoc, las interacciones entre componentes y los patrones de flujo de datos, tanto para audiencias técnicas como de negocio.

## 🏗️ Visión General del Sistema

**Shift DeSoc es tecnología de meta-gobernanza**: una infraestructura flexible que permite a las comunidades modelar cualquier estructura organizacional que elijan. En lugar de imponer un modelo de gobernanza específico, Shift provee los bloques de construcción (protocolos de gobernanza, sistemas de verificación de trabajo y mecanismos económicos) que las comunidades pueden configurar para implementar sus procesos de decisión, definiciones de valor y patrones de coordinación propios.

Shift debe entenderse como **infraestructura DAO**, no como una plataforma de la que las comunidades deban depender operativamente. Cualquier comunidad puede desplegar los contratos, alojar su propio frontend e indexador y operar sin depender de herramientas alojadas por Shift después del despliegue.

Shift implementa una **arquitectura modular nativa de blockchain** diseñada para escalabilidad, seguridad y capacidad de actualización. La plataforma consta de contratos inteligentes interconectados que gestionan gobernanza, verificación de trabajo e incentivos económicos.

### Principios Centrales de Diseño

1. **Modularidad**: Contratos independientes que pueden actualizarse por separado
2. **Composabilidad**: Interfaces estándar que habilitan la integración con el ecosistema
3. **Seguridad**: Seguridad multicapa con incentivos económicos y protección de timelock
4. **Escalabilidad**: Despliegue en Layer 2 con patrones eficientes de uso de gas
5. **Transparencia**: Todas las operaciones son verificables on-chain con registros de eventos ricos

### Modelo de Verdad Canónica

- **La blockchain es la fuente de verdad**: el estado de los contratos, los registros de eventos, el cableado de módulos y los límites de autoridad son canónicos on-chain.
- **El indexador es una capa de conveniencia**: el stack Ponder/GraphQL existe para facilitar la construcción y acelerar las consultas del Manager y otras herramientas de administración, no para reemplazar la autoridad de la cadena.
- **El self-hosting es de primera clase**: las comunidades pueden reemplazar por completo las herramientas web o de indexación provistas por Shift siempre que preserven las interfaces de los contratos y el modelo de autoridad on-chain.

## Manager App: Hub de Resumen de la Comunidad

La ruta del Manager `/communities/[communityId]` es el punto de entrada canónico de resumen con alcance de comunidad.

- **Alcance estricto de rutas**: todas las pestañas y CTAs se construyen bajo `/communities/<id>/...`; desde esta pantalla no se usa enrutamiento heredado por query param (`?communityId=`).
- **Modelo de verdad híbrido**:
    - Las vistas previas de actividad (Requests, Drafts, Proposals) están respaldadas por el indexador, acotadas a las últimas `N=3` y filtradas por el `communityId` de la ruta.
    - Las superficies de configuración (punteros de módulos, subconjunto resumen de parámetros) siguen siendo autoritativas on-chain, leídas desde el cableado de `CommunityRegistry`/`ParamController`.
- **Independencia de herramientas**: la UI del Manager es una superficie de administración de referencia sobre el estado canónico on-chain, no un plano de control requerido para comunidades desplegadas.
- **Inventario canónico de módulos (mar 2026)**: para nuevos despliegues, `CommunityRegistry.getCommunityModules(communityId)` almacena el inventario completo de contratos por comunidad (gobernanza, verificación, economía, comercio y acceso), lo que permite recuperación entre dispositivos y resúmenes completos de módulos en el Manager sin depender de estado de ejecución heredado.
- **Señalización honesta de salud**: el Resumen expone los estados del indexador `synced|lagging|error|unknown`. La degradación del indexador nunca oculta las secciones de configuración respaldadas por la cadena; los valores no disponibles se muestran explícitamente como `unavailable`/`missing`.
- **UX segura respecto a la autoridad**: las acciones privilegiadas (como `Edit parameters`) están restringidas y deshabilitadas por defecto cuando las señales de autoridad son inciertas.
- **Señalización de capacidades**: las seis pestañas de sección permanecen visibles; las secciones no disponibles se deshabilitan y se marcan como `Coming soon`.

## Manager App: Administración de Valuable Actions (Feature 012)

- Superficie de ruta canónica: `/community/[id]/valuable-actions` para catálogo, detalle, controles de administración y panel de preparación.
- Modelo de lectura basado en proyecciones: el indexador expone una proyección del ciclo de vida de Valuable Actions por comunidad a partir de los eventos existentes de `ValuableActionRegistry` (`Created`, `Updated`, `Activated`, `Deactivated`), sin cambios de ABI/eventos.
- Honestidad de autoridad: las operaciones de administración fallan de forma cerrada y siempre se resuelven como `direct_write`, `governance_required` o `blocked`.
- Seguridad de fronteras: todos los payloads de ruta y de operación se validan contra el `communityId` activo; los IDs de acciones de otras comunidades se bloquean por completo.
- Transparencia de preparación: la salud de la proyección se muestra como `healthy | lagging | unavailable`, y las mutaciones de administración se bloquean cuando la preparación no está disponible.

## 🎯 Etapa y Hoja de Ruta

- **Etapa actual (staging/pruebas)**: Activo en Base Sepolia; Base mainnet es el objetivo de lanzamiento. ParamController sigue siendo la fuente de política, no se usa staking para verificadores, la tesorería comunitaria es un Safe cuya política mantiene TreasuryAdapter y aplica TreasuryPolicyGuard (las listas permitidas siempre aplican; los límites de gasto son opcionales y están desactivados por defecto), y los despliegues en staging pueden elegir la autoridad posterior al despliegue `Admin-managed` o `Governance-managed`.
- **Postura de control de acceso (jul 2026)**: El despliegue completo cablea roles por función en los módulos de verificación, economía y comercio. En comunidades `Governance-managed`, el Timelock mantiene la administración de AccessManager y las mutaciones privilegiadas se ejecutan mediante gobernanza. En comunidades de staging `Admin-managed`, el deployer puede conservar temporalmente la superficie de administración como autoridad activa para QA y validación de contratos.
- **Contrato de estado de despliegue del Manager (jul 2026)**: Los despliegues en staging ejecutan `PRECHECKS -> PROVISION_TREASURY_SAFE -> DEPLOY_STACK -> CONFIGURE_ACCESS_PERMISSIONS -> FINALIZE_AUTHORITY_MODE -> VERIFY_DEPLOYMENT`; la finalización se bloquea a menos que se confirmen el modo de autoridad elegido y las verificaciones.
    - `DEPLOY_STACK`: solo despliegue de bytecode mediante fábricas por capa.
    - `CONFIGURE_ACCESS_PERMISSIONS`: registro + política + cableado de módulos + otorgamiento de roles en tiempo de ejecución.
    - `FINALIZE_AUTHORITY_MODE`: o bien entrega los derechos de administración al Timelock (`Governance-managed`) o deja al deployer como administrador activo (`Admin-managed`).
- **Hitos logrados**:
    - **T3 2025**: Suite alfa de contratos e investigación completadas; despliegue en staging en Base Sepolia.
    - **T4 2025**: Sitio de marketing en vivo y herramienta básica de administración entregada.
- **Próximos hitos**:
    - **T1 2026 (postergado, aún no alcanzado; no existe despliegue en mainnet)**: MVP en Base mainnet con infraestructura de contratos desplegada, herramienta web de administración y comunidad Shift formada para guiar el desarrollo de la app durante T2–T3 2026.
    - **T4 2026**: Integrar los primeros adoptantes tempranos y ampliar los flujos de trabajo de la app guiados por la comunidad Shift.

**Suite de contratos (se excluyen librerías e interfaces):**
- **Infraestructura Central**: CommunityRegistry, ParamController, BootstrapCoordinator, ShiftAccessManager, SBTPermissions
- **Gobernanza**: ShiftGovernor (conteo multi-opción nativo), TimelockController, MembershipTokenERC20Votes
- **Verificación y Reputación**: VerifierPowerToken1155, VerifierElection, VerifierManager, JuryRandomness, ValuableActionRegistry, Engagements, ValuableActionSBT, CredentialManager, MembershipInvites, PositionManager
- **Capa Económica**: PositionSanctions, CohortRegistry, RevenueRouter, TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper, InvestmentCohortManager
- **Comercio y Módulos de Coordinación**: RequestHub, DraftsManager, StoreCatalog, Marketplace, CommerceDisputes, HousingManager, ProjectFactory, WorkOffers

Para recorridos paso a paso de los ciclos, ver [Flows](./Flows.md).

## 🔗 Arquitectura Completa del Sistema

### **Capa 1: Infraestructura de Coordinación Comunitaria**

```
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│                                  COMMUNITY LAYER                                           │
├─────────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────┐  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────────┐ │
│ │CommunityRegistry │◄─┤   RequestHub    ├──┤ DraftsManager   ├──┤   ParamController      │ │
│ │- Metadata        │  │- Discussions    │  │- Proposals      │  │- Dynamic Parameters    │ │
│ │- Parameters      │  │- Moderation     │  │- Collaboration  │  │- Governance Control    │ │
│ │- Module Registry │  │- Tagging        │  │- Version Ctrl   │  │- Emergency Override    │ │
│ │- Cross-Community │  │- Event Stream   │  │- Escalation     │  │- Clean-Slate Staging   │ │
│ └──────────────────┘  └─────────────────┘  └─────────────────┘  └─────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Propósito**: Fundación para la coordinación comunitaria, la discusión y la toma de decisiones colaborativa antes de la gobernanza formal.

**Componentes Centrales**:
- **CommunityRegistry**: Fuente única de verdad para metadatos, parámetros y direcciones de módulos de la comunidad
- **RequestHub**: Foro de discusión on-chain para necesidades e ideas de la comunidad
- **DraftsManager**: Desarrollo colaborativo de propuestas con versionado y revisión
- **ParamController**: Gestión dinámica de parámetros con control de gobernanza

**Superficies de Redacción de Borradores (App Web)**:
- **Compositor guiado (por defecto)**: La UI de creación de borradores inicia en modo guiado y convierte elecciones legibles en calldata ABI determinista para la ejecución del Timelock.
- **Presets de seguridad bloqueados**: Los parámetros de alto riesgo para acciones de gobernanza comunes están preconfigurados en presets curados para que operadores no técnicos puedan componer acciones válidas sin editar bytes32 manualmente.
- **Compositor experto (ruta explícita)**: La edición ABI en bruto sigue disponible en rutas expertas dedicadas para operadores avanzados que necesitan control completo a nivel de función.
- **Alineación de invariantes**: Ambos modos emiten el mismo payload de paquete de acciones consumido por DraftsManager, preservando los límites de autoridad gobernanza/timelock.

📖 **Documentación Detallada**:
- [CommunityRegistry](./contracts/CommunityRegistry.md) - Especificación técnica completa
- [RequestHub](./contracts/RequestHub.md) - Sistema de discusión y moderación
- [DraftsManager](./contracts/DraftsManager.md) - Detalles del flujo colaborativo
- [ParamController](./contracts/ParamController.md) - Gestión de parámetros

**Flujo Clave**: `Necesidad Comunitaria → Discusión → Borrador Colaborativo → Revisión → Escalación a Gobernanza`

### **Capa 2: Motor de Gobernanza Democrática**

```
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│                                 GOVERNANCE LAYER                                            │
├─────────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────┐  ┌───────────────────┐ ┌──────────────────┐  ┌───────────────────────┐ │
│ │  ShiftGovernor   │◄─┤  (no counter)     ├─┤MembershipToken   │◄─┤    TimelockController │ │
│ │- Binary Voting   │  │- Multi-choice     │ │- Base Eligibility│  │- Execution Delays     │ │
│ │- Multi-choice    │  │- Weight Distrib   │ │- Delegation      │  │- Emergency Actions    │ │
│ │- Proposal Queue  │  │- Result Calc      │ │- Holdings Cap    │  │- Upgrade Protection   │ │
│ │- Integration Hub │  │- Events/Logs      │ │- Voting History  │  │- Role Management      │ │
│ └──────────────────┘  └───────────────────┘ └──────────────────┘  └───────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Propósito**: Gobernanza democrática multi-opción con protección de timelock y toma de decisiones matizada.

**Componentes Centrales**:
- **ShiftGovernor**: OpenZeppelin Governor con extensiones de votación multi-opción
- **MembershipTokenERC20Votes**: Tokens de gobernanza puramente basados en mérito
- **TimelockController**: Retrasos de ejecución y protección de override de emergencia

📖 **Documentación Detallada**:
- [ShiftGovernor](./contracts/ShiftGovernor.md) - Especificación del motor de gobernanza

### **Arquitectura Multi-Comunidad (Visión Futura)**

Estas fases describen una posible evolución hacia comunidades federadas. Son conceptuales y aún no están desplegadas; cualquier servicio compartido debe permanecer bajo control de gobernanza y respetar la autoridad de timelock/ParamController.

- **Fase 1: Comunidades aisladas (staging actual)** — Cada comunidad opera su propia suite completa de contratos sin dependencias entre comunidades. Operaciones más simples y radio de impacto más claro.
- **Fase 2: Coordinación federada (concepto futuro)** — Descubrimiento compartido opcional, puentes ligeros de reputación y marketplaces entre comunidades. La ejecución sigue acotada a cada comunidad; los indexadores o hubs compartidos son ayudas de solo lectura, no planos de control.
- **Fase 3: Red de ecosistema (concepto futuro)** — Hubs regionales y servicios compartidos opcionales (por ejemplo, vistas de reputación entre comunidades, intercambio de recursos) sujetos a gobernanza. Sin tesorería ni control de verificadores compartidos en la capa de ejecución sin decisiones explícitas con timelock.

**Lineamientos para una federación futura:**
- Mantener la verificación de trabajo, el control de la tesorería y los cambios de parámetros locales a cada comunidad, salvo que una acción de gobernanza con timelock delegue poderes específicos.
- Preferir planos de datos compartidos (indexadores, vistas de reputación) sobre ejecución compartida. Si surge ejecución compartida, documentar los límites de autoridad y los flujos de timelock.
- Mantener ParamController como la única fuente de política por comunidad; evitar configuraciones paralelas en capas compartidas.

**Proyectos e inversión.** Un proyecto se registra en `ProjectFactory` (un registro con una meta y enlaces). La recaudación pasa por rondas de inversión en `InvestmentCohortManager`: los inversores pagan al escrow de la ronda, reciben un SBT INVESTMENT, y el dinero llega al Safe de la comunidad por tramos a medida que se cumplen los hitos. Una ronda puede declarar un proyecto; su cohorte cobra entonces solo de las ventas de ese proyecto y de las ventas generales. Ver la sección de cohortes a continuación.

## **CohortRegistry: Gestión de Cohortes de Inversión**

El CohortRegistry (uno por comunidad) registra las cohortes de inversión. Una cohorte es una ronda de recaudación con términos inmutables: una **participación en las ventas** y una **meta de retorno**. Es financiamiento basado en ingresos: la meta no es un retorno garantizado, el riesgo de la inversión es total y el capital se recupera solo desde los ingresos a medida que se producen ventas.

```solidity
// contracts/modules/CohortRegistry.sol (resumido)
enum Status { OPEN, COLLECTING, ENDED, FAILED }

struct Cohort {
    uint256 projectId;     // proyecto de ProjectFactory, 0 = todo el emprendimiento
    uint16 shareBps;       // participación en ventas declarada para el monto objetivo completo
    uint16 targetRoiBps;   // meta de retorno sobre el capital invertido (>= 10000), no una garantía
    Status status;
    bool releasesStopped;  // el dinero no liberado volvió a los inversores
    address manager;
    bytes32 termsHash;     // hash de los términos de la ronda (la declaración de riesgo en lenguaje claro)
    uint256 targetAmount;
    uint256 minAmount;
    uint256 raised;
    uint256 released;      // dinero ya entregado a la comunidad
    uint256 recovered;     // pagado a los inversores hasta ahora
}

function createCohort(uint256 projectId, uint16 shareBps, uint16 targetRoiBps, uint256 targetAmount,
                      uint256 minAmount, bytes32 termsHash) external restricted returns (uint256 cohortId);
function markRecovered(uint256 cohortId, uint256 amount) external restricted;   // solo RevenueRouter
function payableNow(uint256 cohortId) external view returns (uint256);
function owedTotal(uint256 cohortId) external view returns (uint256);
function collecting(uint256 projectId) external view returns (uint256[] memory);
```

Las escrituras están protegidas por roles de AccessManager y por dirección exacta: solo el cohort manager configurado registra rondas e inversiones, y solo el RevenueRouter configurado marca la recuperación. Después de la primera vez, reemplazar cualquiera de las dos direcciones requiere `InvestorApproval.isApproved`: la aprobación de cada cohorte a la que todavía se le debe, contada por el dinero que puso cada inversor. La participación de una cohorte se reserva completa mientras su ronda está abierta, es proporcional al dinero recaudado tras el cierre y se cobra solo sobre el dinero liberado. El tope de inversores (`INVESTOR_SHARE_CAP_BPS`) se aplica por venta. Los inversores reclaman su parte en el RevenueRouter (`claimInvestment`).

Detalles: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [InvestorApproval](./contracts/InvestorApproval.md), [guía de gestión de cohortes](./guides/COHORT_MANAGEMENT.md).

### **Entrada de Inversores y el SBT INVESTMENT**

Los inversores entran a través de `InvestmentCohortManager`, nunca acuñando un SBT directamente:

- **`createRound(RoundTerms)`** (la vía de la autoridad: una propuesta de gobernanza, o el admin en modo `Admin-managed`): proyecto, participación, meta de retorno, montos objetivo y mínimo, plazo, ventana de objeción, tramos (el tramo 0 se libera al cierre), fechas límite y hashes de hitos. Una ronda con hitos necesita un árbitro.
- **`invest(cohortId, amount, acceptedTermsHash, metadata)`**: el dinero queda en el escrow de la ronda y se acuña de inmediato un SBT INVESTMENT con `weight` igual al monto. `acceptedTermsHash` debe ser igual al `termsHash` de la ronda.
- **`closeRound`** (cualquiera, alcanzado el monto objetivo o vencido el plazo): por debajo del mínimo la ronda fracasa y los inversores retiran todo con `withdraw`; si no, el tramo 0 va al Safe y la cohorte empieza a cobrar.
- **Hitos** (`submitMilestone`, `objectMilestone`, `requestArbitration`, `rule`, `finalizeMilestone`): sin una objeción mayoritaria en la ventana se libera el siguiente tramo; con una, un objetor lleva el hito a un árbitro ERC-792 y paga. Un fallo a favor de los inversores, o un hito no presentado antes de su fecha límite, detiene las liberaciones y permite a los inversores retirar lo no liberado. El capital liberado nunca es reembolsable. Hasta que Kleros V2 funcione en Base, el árbitro configurado no es un jurado externo.

```solidity
// ValuableActionRegistry (restringida; la llama InvestmentCohortManager)
function issueInvestment(address to, uint256 cohortId, uint128 weight, bytes calldata metadata)
    external returns (uint256 tokenId);   // acuña un SBT TokenKind.INVESTMENT
```

El token INVESTMENT es uno de los cinco tokens tipados de `ValuableActionSBT` (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT). Ver [Capas](./Layers.md#capa-4-motor-económico) para la capa económica completa.

## **ValuableAction Registry: Motor de Definición de Valor Comunitario**

El ValuableAction Registry es el sistema democrático donde las comunidades definen **qué trabajo es valioso** creando Valuable Actions ("Acciones Valorables") específicas que los contribuyentes pueden completar. Las Valuable Actions son **instrumentos configurados por la comunidad** que definen cómo las contribuciones verificadas se traducen en poder de gobernanza (MembershipTokens) y reputación (SBTs). El pago a los trabajadores no se acuña por acción: proviene de los puntos de POSITION reclamados a través del RevenueRouter (ver [La Tienda, los Pagos y el Pago a Trabajadores](#la-tienda-los-pagos-y-el-pago-a-trabajadores)).

### **Estructura Central de ValuableAction**

```solidity
// contracts/libs/Types.sol (resumido; ver la referencia de ValuableActionRegistry para todos los campos)
struct ValuableAction {
    uint32 membershipTokenReward;   // MembershipTokens enteros acuñados al completar (debe ser > 0)
    ActionCategory category;        // Categoría de alto nivel
    bytes32 roleTypeId;             // Tipo de posición por defecto (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // Puntos por defecto para asignaciones de posición
    VerifierPolicy verifierPolicy;  // NONE | FIXED | ROLE_BASED | JURY | MULTISIG
    bytes32 metadataSchemaId;       // Identificador del esquema de metadatos
    uint32 jurorsMin;               // M (aprobaciones mínimas, debe ser > 0)
    uint32 panelSize;               // N (jurados totales, debe ser >= jurorsMin)
    uint32 verifyWindow;            // Tiempo para votar, desde que se asigna el jurado (al menos 1 hora)
    uint32 cooldownPeriod;          // Tiempo mínimo entre compromisos de este tipo (debe ser > 0)
    uint32 maxConcurrent;           // Máximo de compromisos activos por persona
    address proposer;               // Quién propuso la acción
    string evidenceSpecCID;         // IPFS: requisitos de evidencia (no puede estar vacío)
    string titleTemplate;
}
```

> **Incentivos de verificadores (implementados):** la gobernanza puede designar una acción valiosa "verificar engagements" que reclaman los jurados cuyo voto coincidió con el resultado final (`claimVerificationCredit`); la sanción sin staking es `removeVerifier` o `banVerifiers` por gobernanza, y `finalizeVerification` reporta a los jurados cuyo voto difirió del resultado final (informativo, sin slash automático). El indexador calcula la precisión acumulada del verificador y el Manager la muestra.

### **Propuesta y Activación**

Toda acción pasa por un estado pendiente; no existe una vía por acción de "sin votación" ni los indicadores `requiresGovernanceApproval` o `founderVerified` en el struct.

```solidity
// contracts/modules/ValuableActionRegistry.sol
// Cualquier miembro (SBT de miembro, no MembershipToken) propone; el tope de pendientes por proponente y el vencimiento vienen de ParamController.
function proposeValuableAction(Types.ValuableAction calldata params) external returns (uint256 valuableActionId);

// Vía de autoridad (admin, bootstrap o gobernanza): referencia de propuesta explícita, sin tope, sin vencimiento.
function proposeValuableActionByAuthority(Types.ValuableAction calldata params, bytes32 proposalRef) external restricted returns (uint256);

// La gobernanza activa la acción pendiente con una propuesta.
function activateFromGovernance(uint256 valuableActionId, bytes32 proposalRef) external restricted;
```

La referencia de propuesta de una propuesta de miembro se deriva on-chain como `keccak256(abi.encode(block.chainid, address(this), id))`, de modo que ningún miembro puede adelantarse a otro proponente. La emisión de los SBTs resultantes (`issueEngagement`, `issuePosition`, `issueInvestment`, `issueRoleFromPosition`) es `restricted` y está limitada a módulos de emisión autorizados.

### **Lista Blanca de Fundadores (Bootstrap)**

El mecanismo de fundadores de bootstrap en los contratos es intencionalmente pequeño. No hay un flujo on-chain de solicitud, respaldo, stake o vencimiento de fundadores. `ValuableActionRegistry` (un registro por comunidad) mantiene una lista blanca plana:

```solidity
// contracts/modules/ValuableActionRegistry.sol
function addFounder(address founder) external restricted;      // controlada por autoridad (AccessManager)
function founderWhitelist(address founder) external view returns (bool);
function getCommunityFounders() external view returns (address[] memory);
```

Los fundadores los agrega el titular de la autoridad durante el bootstrap (el BootstrapCoordinator mientras tiene administración temporal, luego la vía de gobernanza de la comunidad). La membresía es un concepto distinto: es la credencial de Miembro de la Comunidad (emitida por `CredentialManager`, con invitaciones mediante `MembershipInvites`), no la lista blanca de fundadores.

### **Beneficios de Integración VPT**

#### **Soberanía Comunitaria**

- **Control Democrático**: Las comunidades eligen a sus propios verificadores según la confianza y la experiencia locales
- **Alineación Cultural**: Los verificadores entienden los valores y el contexto de la comunidad
- **Rendición de Cuentas**: Los verificadores con bajo desempeño pueden ser reemplazados mediante gobernanza
- **Accesibilidad**: Sin barreras financieras para ser verificador (no se requieren bonos)

#### **Aseguramiento de Calidad**

- **Selección Basada en Mérito**: Las comunidades eligen verificadores por sus calificaciones, no por su riqueza
- **Elecciones**: La gobernanza puede abrir una nueva elección en cualquier momento para renovar el padrón
- **Reporte de Fraude**: Los jurados en minoría se reportan mediante eventos `FraudReported` sobre los que la gobernanza puede actuar (no hay un puntaje de precisión on-chain)
- **Prevención de Fraude**: Supervisión comunitaria y mecanismos de reporte

#### **Sostenibilidad Económica**

- **Sin Requisitos de Capital**: Elimina barreras económicas que excluyen a participantes calificados pero con menos recursos
- **Inversión Comunitaria**: Los verificadores son miembros de la comunidad con interés en su éxito
- **Costos Reducidos**: No es necesario gestionar bonos, slashing ni penalidades económicas
- **Legitimidad Democrática**: Decisiones respaldadas por consenso comunitario, no por poder económico

### **Flujo de Datos: Ciclo de Vida Económico Completo**

```
┌───────────────┐     ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│  Community    │────▶│  Identify       │────▶│  Collaborative   │────▶│  Democratic     │
│  Discussion   │     │  Need/Project   │     │  Proposal Dev    │     │  Decision      │
└───────────────┘     └─────────────────┘     └──────────────────┘     └─────────────────┘
        │                        │                        │                        │
        ▼                        ▼                        ▼                        ▼
┌───────────────┐     ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│RequestHub     │     │Problem/Solution │     │DraftsManager     │     │ShiftGovernor    │
│Events & Tags  │     │Definition       │     │Version Control   │     │Multi-Choice Vote│
└───────────────┘     └─────────────────┘     └──────────────────┘     └─────────────────┘
                                                        │                        │
                                                        ▼                        ▼
                ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
                │   Approved      │◄────┤   Governance     │────▶│  Timelock       │
                │   Work Plan     │     │   Approval       │     │  Execution      │
                └─────────────────┘     └──────────────────┘     └─────────────────┘
                        │                                                  │
                        ▼                                                  ▼
                ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
                │Workers Submit   │────▶│  M-of-N Peer     │────▶│SBT Minting &    │
                │Engagements      │     │  Verification    │     │Revenue Sharing  │
                └─────────────────┘     └──────────────────┘     └─────────────────┘
```

## **Patrón de Acceso: AccessManager y el Módulo de Permisos SBT**

Todo módulo de Shift que cambia estado en nombre de una comunidad sigue un mismo patrón: la función es `restricted`, y quién puede llamarla lo decide el **AccessManager** de la comunidad, nunca una dirección guardada en el módulo. No hay dueños ni wallets de administración por módulo.

- **Un AccessManager por comunidad.** Cada función está atada a un rol y cada rol se otorga a cuentas o a otros módulos. El mapa de función restringida a rol vive en un solo archivo, la [Matriz de Roles de Acceso](./guides/Access-Role-Matrix.md), que leen los scripts de despliegue, el Manager y los tests.
- **Las llamadas entre módulos también usan roles.** Cuando un módulo llama a otro (el Marketplace tomando una unidad del StoreCatalog, CommerceDisputes reteniendo un pedido en el Marketplace, PositionSanctions suspendiendo una posición en el RevenueRouter), al módulo que llama se le otorga el rol de esa función. "Solo este contrato puede llamarla" significa una función restringida más un rol otorgado a ese contrato, de modo que la gobernanza lo ve y lo puede cambiar.
- **La autoridad.** En comunidades Governance-managed el Timelock tiene el rol admin del AccessManager y toda llamada privilegiada es una propuesta de gobernanza; en comunidades de staging Admin-managed el deployer actúa como admin. El admin del AccessManager nunca queda fuera de ninguna función.

### SBTPermissions: Quién Puede Actuar en el Día a Día

Algunas acciones son trabajo diario, no gobernanza: gestionar el catálogo, entregar un pedido, responder un reclamo, sancionar una posición. Pasar cada una por una propuesta dejaría a la comunidad sin poder funcionar. **SBTPermissions** (uno por comunidad, junto a su AccessManager) permite que la gobernanza diga que los titulares de un tipo de posición, o de una credencial, pueden llamar a una función.

```solidity
// contracts/modules/SBTPermissions.sol (resumido)
function setRequirements(address target, bytes4[] selectors, RequirementKind kind, bytes32 id) external restricted;
function passes(address caller, address target, bytes4 selector, uint256 tokenId) external view returns (bool);
function permits(address caller, address target, uint256 tokenId, RequirementKind kind, bytes32 id) external view returns (bool);
```

- **Configurado por la gobernanza.** `setRequirements` es restringida: para cada (módulo destino, selector de función) la gobernanza fija un requisito, un tipo de posición (`POSITION`) o una credencial (`CREDENTIAL`, un curso). `NONE` lo borra.
- **El que llama lo demuestra.** Quien llama pasa el id de su propio SBT (`positionTokenId`). La verificación pasa cuando el SBT pertenece a quien llama, a la misma comunidad, y no está terminado ni revocado. Si el módulo está cerrado en su AccessManager (una emergencia), los titulares de SBT también quedan afuera.
- **El AccessManager es el respaldo.** Un módulo construido sobre `SBTPermissioned` primero consulta `passes`; si falla, consulta a su AccessManager como en cualquier función restringida. Sin requisito, solo aplica el AccessManager. Los dos sistemas nunca chocan: SBTPermissions solo puede sumar quienes llaman, nunca quitar a la autoridad.
- **Requisitos que vienen de los datos.** Algunos requisitos vienen de los datos y no de la función: cada oferta del StoreCatalog nombra el tipo de posición que la entrega, y el Marketplace verifica esa posición con `permits` cuando alguien llama a `markOrderDelivered`.

Dónde aplica hoy: StoreCatalog (`createOffer`, `updateOffer`, `addStock`, `removeStock`), Marketplace (`markOrderDelivered`), CommerceDisputes (`acceptClaim`, `offerClaim`, `sendClaimToJury`), PositionSanctions (`sanction`) y WorkOffers, para las ofertas de la tesorería (`chooseWorker`, `accept`, `object`, `submitEvidence`, `cancel`). Las funciones que mueven política (políticas de reembolso, proveedores de stock, abrir y cerrar la tienda, `lift`) quedan con la autoridad del AccessManager.

## **Trabajo Puntual: WorkOffers**

[WorkOffers](./contracts/WorkOffers.md) paga tareas sueltas desde una custodia. La tesorería o un miembro publica una tarea con su pago, un trabajador la toma y entrega un compromiso, y el jurado de `Engagements` lo verifica. La parte que pierde puede llevar el trabajo a un árbitro externo. El contrato es un módulo de extensión del CommunityRegistry (clave `workOffers`) y no cambia `Engagements`.

Es independiente del pago a trabajadores de más abajo: el dinero viene del financiador de cada oferta, no del pool de ingresos.

## **La Tienda, los Pagos y el Pago a Trabajadores**

Shift no tiene un contrato de períodos salariales, ni un `CommunityVault`, ni una moneda comunitaria. La tienda de la comunidad vende en **USDC** (`Marketplace.usdc()`) y el pago a los trabajadores es un pool de tipo pull dentro del `RevenueRouter`.

### **Módulos de la Tienda: Una Responsabilidad Cada Uno**

| Módulo | Responsabilidad | Guarda dinero |
|---|---|---|
| StoreCatalog | Ofertas, precios, stock y proveedores de stock permitidos. `takeUnit` y `restoreUnit` están restringidas al Marketplace. | No |
| Marketplace | Checkout: compra, custodia, entrega, cancelación, liquidación y la ventana de reclamo. Encamina el dinero liquidado al RevenueRouter. | Solo la custodia |
| CommerceDisputes | Reclamos y disputas de pedidos. Retiene un pedido reclamado en el Marketplace (`holdOrder`) y le dice qué reembolsar (`onDisputeResolved`). | No |
| HousingManager | Un proveedor de stock: unidades, disponibilidad y precios de alojamiento detrás del mismo checkout. | No |
| PositionSanctions | Suspende la parte de ingresos de una posición hasta que la gobernanza levante la sanción. | No |

```solidity
// contracts/modules/Marketplace.sol (resumido)
function purchase(uint256 offerId, bytes calldata params, uint256 maxPrice) external returns (uint256 orderId);
function markOrderDelivered(uint256 orderId, uint256 positionTokenId) external;      // posición de entrega (SBTPermissions) o autoridad
function cancelUndeliveredOrder(uint256 orderId) external;                           // cualquiera, tras el plazo de entrega; paga al comprador
function settleOrder(uint256 orderId) external;                                      // cualquiera, tras las ventanas
```

- **Todo pertenece a la comunidad.** Toda oferta es de la comunidad; no hay vendedores externos, ni pagos a vendedores, ni comisión de plataforma. El Marketplace nunca le paga a una persona: los reembolsos van al comprador y todo lo demás se encamina al RevenueRouter.
- **El dinero vive en un solo lugar.** El catálogo no guarda dinero y CommerceDisputes tampoco; el Marketplace guarda la custodia, y un pedido sale de ahí solo por reembolso al comprador o por enrutamiento al RevenueRouter.
- **Proveedores de stock.** Una oferta puede declarar un proveedor de stock (`IModuleProduct`) en lugar de un contador. El catálogo solo acepta proveedores que la autoridad permitió (`setStockProvider`), y el `consume` del proveedor corre dentro de `purchase`.
- **Los plazos vienen de ParamController.** El plazo de entrega (14 días por defecto), la ventana de reclamo y el plazo de respuesta a un reclamo (3 días por defecto, mínimo 1 día) son parámetros de la comunidad, no constantes de la oferta.

### **Pago a Trabajadores: Puntos de Posición en el RevenueRouter**

Los trabajadores cobran mediante SBTs POSITION. Cuando `PositionManager.approveApplication` emite un token POSITION, lo registra en el RevenueRouter (`registerPosition`), que registra sus puntos. Cada llamada a `routeRevenue` acumula la parte de posiciones de los ingresos en un índice por token; el titular la retira con `claimPosition(tokenId, token, to)`. Cerrar una posición (`closePosition`) la desregistra, y un cierre `SUCCESS` acuña un SBT ROLE como historial certificado.

```solidity
// contracts/modules/RevenueRouter.sol (resumido)
function claimPosition(uint256 tokenId, address token, address to) external;   // solo el titular del SBT POSITION
function getClaimablePosition(uint256 tokenId, address token) external view returns (uint256);
function withdrawTreasury(address token, uint256 amount, address to) external; // solo la tesorería comunitaria (Safe)
```

El dinero de tesorería y el de los trabajadores se contabilizan por separado. `withdrawTreasury` está limitado a `treasuryAccrual(token)`, por lo que no puede tocar los derechos de trabajadores ni de inversores, que salen únicamente mediante `claimPosition` y `claimInvestment`. Ver la [referencia de RevenueRouter](./contracts/RevenueRouter.md).

### **Tesorería: Safe y TreasuryAdapter**

La tesorería comunitaria es un Safe, no un contrato de Shift (el reemplazo de la idea anterior de `TreasuryController`). El Safe recibe USDC de la parte de tesorería del router (`withdrawTreasury`) y lo gasta mediante propuestas de gobernanza ejecutadas por el Timelock. `TreasuryAdapter` mantiene la política (listas permitidas de tokens, destinos y llamadas, topes opcionales por transacción) y construye payloads listos para el Safe; `TreasuryPolicyGuard` aplica la política sobre el Safe en el momento de la ejecución. No existe runway, tasa de consumo ni porción dinámica de tesorería on-chain: la tesorería recibe lo que no toman los inversores ni las posiciones, según el valor de política `workShareBps` que lee el router. Ver [Safe Treasury](./guides/Safe-Treasury.md) y [TreasuryAdapter](./contracts/TreasuryAdapter.md).

> **Off-ramp.** Convertir USDC de la tesorería en gasto del mundo real (propuesta, validación del adapter, ejecución del Safe, transferencia a la cuenta de off-ramp de un operador) ocurre fuera de los contratos. La custodia, el KYC y los términos varían según el proveedor y requieren revisión legal; no se integra ni se recomienda ningún proveedor.

### Arquitectura de Flujo de Datos

```
┌───────────┐     ┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│  Worker   │────▶│ Submit      │────▶│ Juror        │────▶│ Engagement  │
│           │     │ Engagement  │     │ Selection    │     │ Resolution  │
└───────────┘     └─────────────┘     └──────────────┘     └─────────────┘
                         │                     │                    │
                         ▼                     ▼                    ▼
                  ┌─────────────┐     ┌──────────────┐     ┌─────────────┐
                  │ValuableAction│     │VPS System    │     │SBT Minting  │
                  │Registry      │     │              │     │& Membership │
                  └─────────────┘     └──────────────┘     └─────────────┘
```

## 🔄 Flujos de Trabajo Centrales

### 1. Flujo de Propuesta de Gobernanza

```mermaid
graph TD
    A[Community Member Creates Proposal] --> B{Binary or Multi-Choice?}
    B -->|Binary| C[Standard Governor Proposal]
    B -->|Multi-Choice| D[ShiftGovernor Multi-Choice Proposal]

    C --> E[Voting Period Opens]
    D --> F[Multi-Option Voting Period]

    E --> G[Standard Vote Counting]
    F --> H[Weighted Preference Counting]

    G --> I{Proposal Passes?}
    H --> J[Winning Option Determined]

    I -->|Yes| K[Queue in Timelock]
    I -->|No| L[Proposal Rejected]
    J --> K

    K --> M[Timelock Delay Period]
    M --> N[Execute Proposal]

    L --> O[End]
    N --> O
```

### 2. Flujo Completo de Coordinación Comunitaria

```mermaid
graph TD
    A[Community Need Identified] --> B[RequestHub Discussion]
    B --> C[Collaborative Solution Development]
    C --> D[DraftsManager Proposal Creation]

    D --> E[Multi-Contributor Collaboration]
    E --> F[Community Review & Feedback]
    F --> G[Draft Finalization]
    G --> H[Escalation to Governance]

    H --> I[ShiftGovernor Multi-Choice Vote]
    I --> J[Democratic Decision]
    J --> K[Timelock Execution]
    K --> L[Work Authorization]

    L --> M[Engagement Submission]
    M --> N[M-of-N Verification]
    N --> O[SBT & Revenue Distribution]
    O --> P[Community Impact Measurement]

    P --> Q{Success Metrics Met?}
    Q -->|Yes| R[Reputation Enhancement]
    Q -->|No| S[Process Improvement]

    R --> T[Cross-Community Profile View]
    S --> U[Parameter Adjustment]
    T --> V[End - Ecosystem Growth]
    U --> V
```

### 3. Flujo de Distribución de Ingresos

```mermaid
graph TD
    A[Buyer pays an offer in an accepted currency] --> B[Marketplace escrow, delivery and claim window]
    B --> C[settleOrder after the window]
    C --> D[RevenueRouter.routeRevenue token, amount, projectId]

    D --> G[Investor cohorts first: investment currency only, each its share, capped by INVESTOR_SHARE_CAP_BPS]
    D --> R[The rest]
    R --> F[Positions: WORK_SHARE_BPS of the rest, by points]
    R --> E[Treasury: the remainder, and the work part when no position is registered]

    F --> I[Workers claimPosition by POSITION SBT points]
    G --> J[Investors claimInvestment by INVESTMENT SBT weight]
    E --> K[Safe withdrawTreasury, spent through governance]

    J --> L[Cohort ends at its return target]
```

### 4. Flujo de Reputación Entre Comunidades

> **Perfil entre comunidades (implementado como modelo de lectura):** el indexador sirve la reputación de una wallet entre comunidades (`GET /wallets/:address/reputation`, `GET /wallets/:address/sbts`) y el Manager la muestra en la página de perfil público (`/profile/[address]`). Los SBT y tokens WORK on-chain se leen desde cualquier comunidad, pero no hay puntaje agregado on-chain, ni portabilidad de reputación, ni transferencia de reputación inicial en los contratos.

```mermaid
graph TD
    A[Worker builds history in Community A] --> B[ValuableActionSBT tokens are publicly readable on-chain]
    B --> C[Worker joins Community B]
    C --> D[Anyone can verify the history in Community A]
    D --> E[Aggregated profile view in the indexer and Manager]
```

### 5. Ciclo de Vida del Verificador Elegido por Gobernanza

```mermaid
graph TD
    A[Community Creates Election] --> B[Candidates Apply for Verifier Role]
    B --> C[Community Members Vote on Candidates]

    C --> D[Elected Verifiers Receive VPT1155 Tokens]
    D --> E[Available for Juror Selection]
    E --> F[Selected for Engagements Panel]

    F --> G[Review Evidence & Vote]
    G --> H[Claim Resolution]
    H --> I[Governance Reviews Fraud Reports]

    I --> J{Verifier Conduct Acceptable?}
    J -->|Yes| K[Continue Service]
    J -->|No| L[Community Can Revoke/Replace]

    K --> E
    L --> M[Election for Replacement]
    M --> B
```

## 📊 Arquitectura de Datos

### Gestión de Estado On-Chain

#### Estado de Gobernanza

```solidity
// Proposal tracking
mapping(uint256 => ProposalCore) proposals;
mapping(uint256 => uint8) numOptions;           // Multi-choice configuration
mapping(uint256 => ProposalVote) proposalVotes; // Vote tallying

// Voting power snapshots
mapping(address => Checkpoint[]) checkpoints;   // Historical voting power
mapping(uint256 => uint256) totalSupplyHistory; // Token supply snapshots
```

#### Estado de Verificación

```solidity
// Engagement lifecycle
mapping(uint256 => Engagement) engagements;     // All submitted engagements
mapping(uint256 => Appeal) appeals;             // Appeal tracking
mapping(address => mapping(uint256 => uint64)) workerCooldowns; // Rate limiting

// Verifier management
mapping(address => Verifier) verifiers;         // Verifier profiles
address[] activeVerifiers;                      // Selection pool
mapping(uint256 => JurorSelection) selections;  // Panel assignments
```

#### Estado Económico

```solidity
// Tokens
//   USDC: el único token de pago de la tienda, retenido en la custodia del Marketplace hasta la liquidación
//   MembershipTokenERC20Votes: poder de gobernanza ERC20Votes (tope de tenencia desde ParamController)
//   ValuableActionSBT: tokens soulbound tipados (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT)

// RevenueRouter: contabilidad basada en pull (un router por comunidad)
mapping(address => uint256) _treasuryAccrual;                          // parte de tesorería por token
mapping(address => uint256) _positionsIndex;                           // acumulado por punto de posición, por token
mapping(uint256 => uint32)  positionPoints;                            // POSITION tokenId => points
mapping(uint256 => mapping(address => uint256)) positionIndexPaid;     // tokenId => token => snapshot del índice
mapping(uint256 => mapping(address => uint256)) positionOwed;          // monto liquidado, sin reclamar
mapping(uint256 => mapping(address => uint256)) cohortIndex;           // cohortId => token => index
mapping(uint256 => mapping(address => uint256)) cohortIndexPaid;       // INVESTMENT tokenId => token => snapshot del índice

// CohortRegistry
mapping(uint256 => Cohort) cohorts;                                    // términos, totales invertidos y recuperados
mapping(uint256 => uint256) investmentByToken;                         // INVESTMENT tokenId => monto (peso de reclamo)
```

La reputación entre comunidades no se almacena on-chain: cada comunidad mantiene su propio registro y tokens, y las vistas entre comunidades son un modelo de lectura del indexador y del Manager (la ruta de reputación por wallet y la página de perfil público).

## 🏗️ Arquitectura Económica Avanzada

### **Motor de Distribución de Ingresos Basado en Cohortes**

El RevenueRouter es contabilidad determinista **basada en pull**. Una venta enruta un monto de token y el `projectId` de la oferta según la política leída de ParamController (`getRevenuePolicy(communityId)` devuelve `investorShareCapBps` y `workShareBps`). Nada se empuja a trabajadores ni a inversores: el router avanza índices de acumulación y cada titular reclama. Los retornos de los inversores son recuperación desde las ventas hasta una meta de retorno, no un rendimiento garantizado.

```solidity
// contracts/modules/RevenueRouter.sol (resumido)
function routeRevenue(address token, uint256 amount, uint256 projectId) external restricted;

// 1. primero los inversores, solo cuando token == investmentToken (inmutable):
//    cada cohorte que cobra (general, o de projectId) toma su participación de la venta,
//    limitada a lo que se le puede pagar ahora; el tope por venta es investorShareCapBps
// 2. el resto: workShareBps a las posiciones por puntos, lo que queda a la tesorería;
//    sin posiciones registradas (o con una suspendida) la parte de trabajo va a la tesorería
```

- Las ventas en una moneda distinta de la moneda de inversión no pagan a ninguna cohorte; no hay swap. Los valores y claves por defecto de la política están en la [referencia de ParamController](./contracts/ParamController.md).
- La comunidad gasta el acumulado de tesorería mediante `withdrawTreasury`, que solo puede llamar la tesorería comunitaria (el Safe). Esa función solo puede usar `treasuryAccrual(token)`, por lo que nunca toca los derechos de trabajadores ni de inversores.
- Cuando una cohorte alcanza su meta de retorno termina, y su participación vuelve a trabajo y tesorería.

Ver la [referencia de RevenueRouter](./contracts/RevenueRouter.md) y la [guía de gestión de cohortes](./guides/COHORT_MANAGEMENT.md).

### **Tesorería: Safe y TreasuryAdapter**

La tesorería es un Safe cuyo propietario es el Timelock de la comunidad una vez que la gobernanza está a cargo. Reemplaza al antiguo controlador de porción dinámica de tesorería: no hay estimación de runway, promedio de tasa de consumo ni cambio programado de la porción de tesorería on-chain. La tesorería recibe lo que no toman los inversores ni las posiciones; el reparto es el valor de política `workShareBps`, que la gobernanza cambia como cualquier otro parámetro.

- **`TreasuryAdapter`** mantiene la política estática (tokens, destinos y llamadas registradas permitidos, `capBps` opcional por token) y construye payloads listos para el Safe. Nunca custodia fondos y sus constructores son `view`.
- **`TreasuryPolicyGuard`** es el guard de transacciones y de módulos del Safe que aplica la política en el momento de la ejecución; `validateSpend` del adapter es solo orientativo.
- Los límites de gasto son opcionales y están desactivados por defecto. No hay un límite semanal de pagos.
- Los **controles de emergencia** son la pausa del guard (guardián o admin) y las operaciones administrativas con anuncio previo; ver [Safe Treasury](./guides/Safe-Treasury.md) y el [Runbook de Emergencia de Tesorería](./guides/Treasury-Emergency-Runbook.md).

### **Arquitectura del Token de Gobernanza Basado en Mérito**

Token de gobernanza puro que se acuña cuando se aprueba un compromiso (`Engagements` llama a `mint`, una función controlada por AccessManager). Si se excediera el tope de tenencia, la recompensa se omite (`MembershipRewardSkipped`) y el compromiso igualmente se resuelve. Un token es un voto; no hay ponderación por SBT.

```solidity
// contracts/tokens/MembershipTokenERC20Votes.sol (resumido)
uint256 public constant MAX_SUPPLY = 100_000_000 ether;

function mint(address to, uint256 amount, string calldata reason) external restricted;
function emergencyBurn(address from, uint256 amount) external restricted;

// Tope de tenencia (claves de ParamController MAX_VOTING_SHARE_BPS, por defecto 3333 = 33%; CAP_MIN_MEMBERS, por defecto 4)
error HoldingCapExceeded(address holder, uint256 balance, uint256 maxAllowed);
```

**Tope de tenencia.** Una acuñación o transferencia que dejaría a un titular por encima del tope (33% del suministro total por defecto) revierte con `HoldingCapExceeded`. El tope limita *solo las tenencias*: la delegación es una elección legítima y revocable, y el poder delegado cuenta completo al momento de votar. Solo aplica una vez que la comunidad tiene el número mínimo de miembros (por defecto 4, con saldos de al menos 1 token), y el exceso pasivo (quemas, cambios de suministro) se tolera. La resistencia a Sybil es únicamente la que provee la compuerta de credencial de miembro.

**Quórum.** `ShiftGovernor` usa un quórum de 51% del suministro de votación total en el snapshot, medido por el poder que participó (A favor + Abstención; En contra no cuenta para el quórum). Las comunidades existentes lo cambian con `updateQuorumNumerator` del propio Governor mediante una propuesta.

### **Arquitectura de Reputación Entre Comunidades**

> **Perfil entre comunidades (implementado como modelo de lectura):** cada comunidad despliega su propio `ValuableActionSBT`, por lo que los tokens se leen desde cualquier comunidad. La vista agregada es un modelo de lectura del indexador y del Manager (`/wallets/:address/reputation`, `/profile/[address]`); no hay puntaje de red on-chain, ni `portReputationToNewCommunity`, ni `CrossCommunityProfile` en los contratos.

### Arquitectura Dirigida por Eventos

#### Eventos de Gobernanza

```solidity
// OpenZeppelin Governor (propuestas binarias)
event ProposalCreated(uint256 proposalId, address proposer, address[] targets, uint256[] values,
                      string[] signatures, bytes[] calldatas, uint256 voteStart, uint256 voteEnd, string description);
event VoteCast(address indexed voter, uint256 proposalId, uint8 support, uint256 weight, string reason);
event VoteCastWithParams(address indexed voter, uint256 proposalId, uint8 support, uint256 weight, string reason, bytes params);
event ProposalExecuted(uint256 proposalId);

// ShiftGovernor (multi-opción), contracts/core/ShiftGovernor.sol
event MultiChoiceProposalCreated(uint256 indexed proposalId, address indexed proposer, uint8 numOptions, string description);
event MultiChoiceOptionsCommitted(uint256 indexed proposalId, bytes32 indexed optionsHash,
                                  address[][] targets, uint256[][] values, bytes[][] calldatas);
event MultiChoiceVoteCast(uint256 indexed proposalId, address indexed voter, uint256[] weights, uint256 totalWeight, string reason);
event MultiChoiceWinnerSelected(uint256 indexed proposalId, uint256 winnerIndex, uint256 winnerWeight);
```

#### Eventos de Verificación

```solidity
// contracts/modules/Engagements.sol
event EngagementSubmitted(uint256 indexed engagementId, uint256 indexed typeId, address indexed participant, string evidenceCID);
event JuryRequested(uint256 indexed engagementId, uint256 indexed appealId, uint256 indexed requestId, address randomness, uint256 price);
event JurorsAssigned(uint256 indexed engagementId, address[] jurors);
event AppealJurorsAssigned(uint256 indexed appealId, uint256 indexed engagementId, address[] jurors);
event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
event EngagementResolved(uint256 indexed engagementId, Types.EngagementStatus status, uint32 finalApprovals, uint32 finalRejections);
event AppealSubmitted(uint256 indexed appealId, uint256 indexed engagementId, address indexed appellant, string reason);
// contracts/modules/JuryRandomness.sol
event NumberReceived(uint256 indexed requestId, uint256 indexed selectionId, uint256 number);
event AssignmentFailed(uint256 indexed requestId, uint256 indexed selectionId);
// contracts/modules/VerifierManager.sol
event JurorsSelected(uint256 indexed engagementId, uint256 indexed communityId, address[] jurors, uint256[] powers, uint256 seed, bool weighted);
event FraudReported(uint256 indexed engagementId, uint256 indexed communityId, address[] offenders, string evidenceCID);
```

No existe un evento `ReputationUpdated`: la reputación del verificador no se rastrea on-chain (ver los elementos planificados en el ValuableAction Registry).

#### Eventos de Elección de Verificadores

```solidity
// contracts/modules/VerifierElection.sol
event ElectionCreated(uint256 indexed communityId, uint256 indexed electionId, uint8 seats, uint64 applyEnd,
                      uint64 voteEnd, uint256 snapshot, string metadataCID);
event CandidateApplied(uint256 indexed communityId, uint256 indexed electionId, address indexed candidate, string platformCID);
event ElectionVoteCast(uint256 indexed communityId, uint256 indexed electionId, address indexed voter, address candidate, uint256 weight);
event ElectionFinalized(uint256 indexed communityId, uint256 indexed electionId, address[] winners);
event VerifierAdded(uint256 indexed communityId, address indexed verifier, uint256 power, string reasonCID);
event VerifierRemoved(uint256 indexed communityId, address indexed verifier, uint256 powerBurned, string reasonCID);
event VerifiersBanned(uint256 indexed communityId, address[] offenders, string reasonCID);
```

## 🔐 Arquitectura de Seguridad

### Modelo de Seguridad Multicapa

#### Capa 1: Seguridad de Contratos Inteligentes

- **Control de Acceso**: Permisos basados en roles con supervisión de gobernanza
- **Validación de Entradas**: Verificación integral de parámetros y de límites
- **Protección contra Reentrancy**: Uso consistente del patrón checks-effects-interactions
- **Seguridad de Enteros**: Protección contra overflow de Solidity 0.8+ y patrones SafeMath

#### Capa 2: Seguridad Democrática

- **Elecciones de Gobernanza**: Selección de verificadores controlada por la comunidad mediante tokens VPT1155
- **Reporte de Fraude**: Los jurados en minoría se reportan mediante eventos `FraudReported` sobre los que la gobernanza puede actuar; no hay un puntaje de precisión on-chain
- **Rendición de Cuentas Comunitaria**: Remoción democrática de verificadores con bajo desempeño o maliciosos
- **Elecciones**: La gobernanza puede abrir una nueva elección en cualquier momento para renovar el padrón

#### Capa 3: Seguridad de Gobernanza

- **Protección Timelock**: Retrasos obligatorios para cambios críticos del sistema
- **Guard del Safe de Tesorería**: La tesorería es un Safe cuyo propietario es el Timelock, protegido por `TreasuryPolicyGuard`
- **Pausa de Emergencia**: Interruptores controlados por gobernanza para la respuesta a crisis
- **Actualización por Reemplazo**: Un módulo se actualiza desplegando uno nuevo y actualizando su dirección en el registro mediante gobernanza

#### Capa 4: Seguridad Operacional

- **Monitoreo y Alertas**: Seguimiento en tiempo real de la salud del sistema y de anomalías
- **Pista de Auditoría**: Historial on-chain completo de todas las operaciones y decisiones
- **Procedimientos de Recuperación**: Procesos definidos para manejar distintos escenarios de falla
- **Programas de Bug Bounty**: Pruebas de seguridad y mejoras impulsadas por la comunidad

##### Control D-1: Monitoreo de Integridad de la Custodia

- **Objetivo**: Detectar cualquier faltante entre el USDC que tiene el Marketplace y los pedidos que debe. Todo pedido abierto (en custodia, entregado o reclamado) debe estar cubierto por la custodia; los pedidos liquidados y reembolsados ya salieron de ella.
- **Señal**: `USDC.balanceOf(Marketplace)` frente a la suma de los montos de los pedidos abiertos.
- **Umbrales**:
    - Saludable: saldo `>=` pedidos abiertos
    - Crítico: saldo `<` pedidos abiertos
- **Runbook**: `docs/EN/guides/security-runbook-d1.md`

##### Control D-2: Monitoreo de Anomalías de Compromisos/Reclamos

- **Objetivo**: Detectar deriva de liveness, fallas del proceso de verificadores o indicadores de manipulación en los resultados de compromisos.
- **Señales**:
    - compromisos pendientes obsoletos (`pending > verifyWindow + grace`)
    - anomalías en la distribución de resultados (sesgo aprobación/rechazo)
    - picos de latencia frente a la línea base reciente
- **Umbrales**:
    - Alerta inmediata ante compromisos pendientes obsoletos
    - advertencia cuando el sesgo de resultados decididos sale de la banda operativa esperada
- **Responsable**: Operaciones de Verificación (principal), Líder de Seguridad (escalamiento)
- **Runbook**: `docs/EN/guides/security-runbook-d2.md`
- **Utilidad**: `scripts/check-claim-status.ts`

##### Refuerzos de Seguridad (Correcciones de Seguridad)

- Las rutas de reserva de vivienda aplican protección explícita contra reentrancy y ventanas de reserva acotadas (los antiguos flujos de stake/unstake ya no existen).
- Las rutas del ciclo de vida de compromisos incluyen resolución terminal determinista ante expiración y fallas de selección.
- La selección de verificadores usa una derivación de entropía más fuerte para reducir oportunidades de manipulación basadas en el tiempo.
- Las rutas de liquidación del Marketplace preservan un comportamiento sin bloqueo de fondos cuando el soporte del token de enrutamiento no está disponible: una compra se rechaza si el router no puede enrutar USDC, de modo que nunca se crea una custodia que no pueda pagarse después.

### Análisis de Vectores de Ataque y Mitigación

#### Ataques de Gobernanza

- **Gobernanza con Flash Loans**: Mitigada por snapshots de poder de voto y retrasos de timelock
- **Spam de Propuestas**: Mitigado por el umbral de propuesta configurable del Governor (0 por defecto) y la etapa de redacción y revisión en DraftsManager
- **Concentración de Votos**: Limitada por el tope de tenencia del token de membresía (33% por defecto); la delegación es voluntaria y revocable y cuenta completa

#### Ataques de Verificación

- **Ataques Sybil**: Prevenidos por elecciones de gobernanza y verificación comunitaria de candidatos
- **Colusión**: Detectada mediante análisis de patrones de votación y supervisión comunitaria
- **Manipulación de Evidencia**: Mitigada por el direccionamiento de contenido IPFS y pruebas criptográficas
- **Captura de Verificadores**: Prevenida por elecciones regulares y mecanismos de rendición de cuentas democrática

#### Ataques Económicos

- **Ataques de Drenaje**: Prevenidos por flujos de fondos controlados y supervisión de gobernanza
- **Manipulación de Oráculos**: Dependencia reducida de feeds de precios externos
- **Extracción de MEV**: Minimizada mediante operaciones por lotes y ordenamiento justo

## 🚀 Escalabilidad & Performance

### Optimización Layer 2

#### Estrategias de Eficiencia de Gas

- **Operaciones Batch**: Agrupar transacciones relacionadas para reducir costos por operación
- **Optimización de Estado**: Patrones eficientes de storage y técnicas de empaquetado de datos
- **Updates Dirigidas por Eventos**: Usar eventos para indexado off-chain en lugar de lecturas caras de storage
- **Computación Lazy**: Diferir cálculos caros hasta que realmente se necesiten

#### Ventajas de Red Base

- **Costos Bajos de Transacción**: $0.01 vs $20-100 en Ethereum mainnet
- **Confirmaciones Rápidas**: Tiempos de bloque 2-segundo vs 15-segundo Ethereum
- **Compatibilidad EVM**: Herramientas completas de Ethereum y experiencia de desarrollador
- **Integración Coinbase**: On-ramps nativos fiat y partnerships empresariales

### Características de Performance

#### Métricas de Throughput

- **Gobernanza**: 1000+ votos por propuesta sin degradación de performance
- **Verificación**: 100+ compromisos concurrentes con selección automatizada de jurados
- **Operaciones de Token**: Características de performance ERC-20/ERC-721 estándar

#### Objetivos de Latencia

- **Casting de Votos**: <5 segundo tiempos de confirmación
- **Envío de Compromisos**: se confirma en una transacción; el jurado se asigna en una posterior, cuando llega su número aleatorio
- **Actualización de Estado**: El estado de elegibilidad y de tokens se actualiza en la misma transacción que resuelve el compromiso (no hay puntaje de reputación on-chain)

## 🔮 Evolución Futura de Arquitectura

### Posibles Direcciones Futuras (conceptos, sin seguimiento)

#### Expansión Cross-Chain

- **Despliegue Multi-Red**: Soporte Ethereum, Polygon, Arbitrum
- **Sincronización de Estado**: Coordinación cross-chain de reputación y gobernanza
- **Integración de Bridge**: Movimiento seamless de assets entre redes

#### Características Avanzadas

- **Privacidad Zero-Knowledge**: Votación privada con verificabilidad pública
- **Verificación Asistida por IA**: Revisión de evidencia augmentada por machine learning
- **Parámetros Dinámicos**: Tuning automatizado del sistema basado en métricas de performance

#### Mejoras de Escalabilidad

- **State Channels**: Computación off-chain con settlement on-chain
- **Integración Rollup**: Despliegue Layer 3 nativo para casos de uso especializados
- **Soporte Sharding**: Escalado horizontal para despliegue masivo de comunidades


## 🔗 Patrones de Integración y Arquitectura de Ecosistema

> **Visión futura.** Lo que sigue describe direcciones posibles, no contratos desplegados. Ninguna integración externa (identidad, arbitraje, protocolos DeFi, tokenización de activos, puentes) forma parte de los contratos actuales, y ningún flujo de rendimiento o retorno está implementado ni garantizado.

- **Coordinación entre comunidades**: ver la sección de arquitectura multi-comunidad más arriba; cada comunidad mantiene su propia suite, y las vistas compartidas serían de solo lectura (implementado como la vista de perfil público).
- **Arbitraje de disputas comerciales**: `CommerceDisputes` implementa la interfaz ERC-792 (`IArbitrableV2`) con el hook de evidencia ERC-1497. La comunidad configura la dirección de un árbitro externo (`setArbitrator(address, extraData)`) de forma neutral respecto del proveedor; no hay un jurado comercial interno. Sin árbitro no se puede reclamar ningún pedido y la tienda lo avisa antes de la compra. Si el árbitro no resuelve en 90 días, la gobernanza puede finalizar la disputa. Ver [CommerceDisputes](./contracts/CommerceDisputes.md).
- **Arbitraje de ofertas de trabajo**: `WorkOffers` usa las mismas interfaces y su propia dirección de árbitro. Sin uno no se puede publicar ninguna oferta. Si el árbitro no falla dentro de su límite, queda la decisión del jurado. Ver [WorkOffers](./contracts/WorkOffers.md).
- **Identidad y resistencia Sybil**: la compuerta actual es la credencial de Miembro de la Comunidad (`CredentialManager` y `MembershipInvites`). Cualquier prueba de humanidad externa sería una integración futura.
- **Tesorería**: la tesorería es un Safe; cualquier interacción con protocolos externos requiere una propuesta de gobernanza y debe cumplir las listas permitidas de `TreasuryAdapter` / `TreasuryPolicyGuard`. Ver [Safe Treasury](./guides/Safe-Treasury.md).

## 🚀 Infraestructura de Despliegue

El despliegue se realiza por etapas mediante scripts y el asistente del Manager (`PRECHECKS -> PROVISION_TREASURY_SAFE -> DEPLOY_STACK -> CONFIGURE_ACCESS_PERMISSIONS -> FINALIZE_AUTHORITY_MODE -> VERIFY_DEPLOYMENT`), con las direcciones guardadas en `deployments/{network}.json`. Ver la sección de la hoja de ruta más abajo y las guías de [Despliegue](./guides/) para los pasos y comandos vigentes.

## 🔧 Detalles de Implementación Técnica

### Especificaciones de Contratos Inteligentes

#### **Contratos Core**

**CommunityRegistry**

```solidity
// contracts/modules/CommunityRegistry.sol (resumido)
struct Community {
    string name;
    string description;
    string metadataURI;
    bool active;
    uint256 createdAt;

    // Direcciones de módulos: accessManager, membershipToken, governor, timelock,
    // countingMultiChoice, requestHub, draftsManager, engagementsManager,
    // valuableActionRegistry, verifierPowerToken, verifierElection, verifierManager,
    // valuableActionSBT, positionManager, credentialManager, cohortRegistry,
    // investmentCohortManager, revenueRouter, treasuryVault (Safe), treasuryAdapter,
    // paramController, commerceDisputes, marketplace, storeCatalog, sbtPermissions,
    // positionSanctions, housingManager, projectFactory

    // Vínculo con la comunidad padre (0 para una comunidad raíz)
    uint256 parentCommunityId;
}

function registerCommunity(...) external returns (uint256 communityId);
function bootstrapCommunity(...) external returns (uint256 communityId);
function setModuleAddress(uint256 communityId, bytes32 moduleKey, address moduleAddress) external;
function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external;
function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory);
```

Los tiempos de gobernanza, la política de ingresos y los ajustes de elegibilidad viven en ParamController, no en el struct del registro.

**Contrato Engagements**

```solidity
// contracts/modules/Engagements.sol (resumido)
function submit(uint256 typeId, string calldata evidenceCID) external payable returns (uint256 engagementId);
function juryPrice(uint256 typeId, uint256 gasPrice) external view returns (uint256);  // lo que cuesta enviar o apelar
function assignJury(uint256 selectionId, uint256 number) external;      // solo JuryRandomness, cuando llega el número
function verify(uint256 engagementId, bool approve) external;          // solo jurados asignados
function resolveExpired(uint256 engagementId) external;
function submitAppeal(uint256 engagementId, string calldata reason) external payable returns (uint256 appealId);
function voteAppeal(uint256 appealId, bool approve) external;
function resolveExpiredAppeal(uint256 appealId) external;             // cualquiera: vencido su plazo, o 7 días después del envío si no se asignó un panel
```

#### **Sistema de Verificación Elegido por Gobernanza**

**Padrón de verificadores y elecciones (`VerifierElection`)**

```solidity
function createElection(...) external;                                  // asientos, ventanas de aplicación/voto
function applyAsCandidate(uint256 electionId, string calldata platformCID) external;
function vote(uint256 electionId, address candidate) external;
function finalize(uint256 electionId) external;                         // acuña poder de verificador a los ganadores
function setVerifierSet(...) / addVerifier(...) / removeVerifier(...) / adjustVerifierPower(...)   // vía de autoridad
function banVerifiers(...) / unbanVerifier(...)                         // vía de autoridad
```

**Sorteo del jurado (`VerifierManager` y `JuryRandomness`)**

Engagements fija los candidatos y paga un número aleatorio cuando se envía el trabajo o la apelación. Chainlink VRF entrega el número, y el jurado se sortea y se asigna. Ver [JuryRandomness](./contracts/JuryRandomness.md).

```solidity
// VerifierManager, llamado por Engagements
function freezeJury(uint256 selectionId, uint256 panelSize, address[] calldata excluded) external returns (uint256 candidates);
function drawJury(uint256 selectionId, uint256 seed) external returns (address[] memory selectedJurors);  // uniforme o ponderado por poder
// JuryRandomness
function request(uint256 selectionId, uint256 callbackGas) external payable returns (uint256 requestId);  // solo Engagements
function finishAssignment(uint256 requestId) external;   // cualquiera, cuando el número llegó y el jurado no se asignó
// VerifierManager
function reportFraud(...) external;            // emite FraudReported; sin penalidad on-chain ni puntaje de reputación
```

### Arquitectura de Despliegue Layer 2

**Optimización Base L2**

- Costos de transacción: <$0.01 por operación
- Un bloque cada 0,2 segundos
- Compatibilidad EVM: Soporte completo de herramientas Ethereum
- Confiabilidad del sequencer: Infraestructura Coinbase

**Patrones de Optimización de Gas**

```solidity
// Operaciones batch para minimizar costos de transacción
function batchVote(uint256[] calldata claimIds, bool[] calldata votes) external;

// Patrones eficientes de storage
struct PackedVote {
    uint64 timestamp;
    uint32 weight;
    bool approved;
    // Total: 12 bytes vs 3 slots de storage
}

// Arquitectura dirigida por eventos para indexado off-chain
event EngagementSubmitted(uint256 indexed engagementId, uint256 indexed typeId, address indexed participant, string evidenceCID);
event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
```

### Implementación de Seguridad

**Modelo de Seguridad Multicapa**

1. **Seguridad de Contratos Inteligentes**
   - Contratos base OpenZeppelin (Governor, Timelock, implementaciones ERC)
   - Cobertura de tests integral (95%+ lograda)
   - Auditorías de seguridad profesionales (planificadas pre-mainnet)
   - Estrategia de despliegue gradual (testnet → limitado → completo)

2. **Seguridad Democrática**

   - Padrón de verificadores gestionado mediante `VerifierElection` y poder no transferible de `VerifierPowerToken1155`; sin staking ni bonos.
   - Los paneles se sortean de forma uniforme o proporcional al poder del verificador (un ajuste de la comunidad). No hay un puntaje de precisión on-chain: un voto equivocado o minoritario solo produce un evento `FraudReported` sobre el que la gobernanza puede actuar (por ejemplo, vetando a un verificador).

3. **Seguridad de Gobernanza**

   - El Timelock de la comunidad impone el retraso de ejecución (`getMinDelay()`); el Governor no mantiene un retraso propio.
   - En comunidades `Governance-managed`, el Timelock mantiene el rol de administrador de AccessManager y es el único propietario del Safe de tesorería.
   - Los controles de emergencia de la tesorería son la pausa del guard (guardián o admin) y las operaciones administrativas con anuncio previo sobre el Safe; ver [Safe Treasury](./guides/Safe-Treasury.md).

## 🚀 Hoja de Ruta de Implementación y Evolución Técnica

### **Fase 1: Fundación MVP (✅ COMPLETADA - Diciembre 2025)**

**Objetivo:** Probar la gobernanza y la verificación centrales con infraestructura lista para producción

**Entregables Técnicos:**

- ✅ ShiftGovernor con votación multi-opción (completado)
- ✅ Engagements + ValuableActionRegistry + Sistema VPS (completado)
- ✅ ValuableActionSBT con seguimiento EMA de WorkerPoints (completado)
- ✅ Tienda en USDC con stock on-chain, posiciones de entrega y reclamos de pedidos (completado)
- ✅ Sistema de despliegue basado en API con gestión de direcciones en JSON (completado)
- ✅ Suite completa de contratos desplegada en Base Sepolia (completado)
- ✅ RevenueRouter con distribución basada en cohortes (completado)
- ✅ Guardado/carga automática de direcciones de despliegue (completado)
- ✅ Optimización para Base mainnet (configuración de gas de 0.05 gwei) (completado)

**Enfoque de Arquitectura:**

- Creación de comunidades basada en API (evitando límites de tamaño de blockchain)
- Gestión automática de direcciones mediante archivos deployments/{network}.json
- Pipeline canónico de despliegue para nuevas comunidades:
    1) `deploy-shared-infra.ts` (si falta)
    2) `deploy-community-stack.ts`
    3) `post-deploy-role-wiring.ts`
    4) `verify-community-deployment.ts` (acepta comunidades Admin-managed y Governance-managed)
    5) traspaso posterior opcional: `handoff-community-governance.ts` (acuña poder de fundador y luego entrega)
- La autoridad tras el cableado depende de `INITIAL_MEMBERSHIP_TOKENS`: sin definir/0 mantiene la comunidad Admin-managed (el deployer conserva la administración de AccessManager, sin traspaso); un monto positivo acuña primero al fundador y luego entrega a gobernanza. `HANDOFF_TO_GOVERNANCE=true` sin poder de fundador falla de forma temprana.
- Cableado de roles de AccessManager a nivel de selector para llamadas restringidas entre contratos con otorgamientos de mínimo privilegio
- Inicialización obligatoria de la comunidad en VerifierPowerToken antes de cualquier operación de poder de verificador
- Validación del flujo central: request → draft → proposal → execution → engagements → verification
- Infraestructura de despliegue lista para producción en Base mainnet

### **Fase 2: Tokenomics Avanzadas y Coordinación (entregado y en curso)**

**Objetivo:** Mecánicas de ingresos, inversores y tesorería sobre el núcleo, más la capa de coordinación

**Entregado (contratos fusionados):**

- ✅ ParamController para la gestión de parámetros de gobernanza
- ✅ Capa de coordinación comunitaria RequestHub + DraftsManager
- ✅ CommunityRegistry con el inventario de módulos por comunidad
- ✅ Contabilidad basada en pull del RevenueRouter (primero las cohortes de inversores, luego las posiciones de trabajadores y la tesorería)
- ✅ CohortRegistry, InvestmentCohortManager (rondas con escrow, hitos, jurado) e InvestorApproval
- ✅ Vía de tesorería Safe: TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper
- ✅ Tienda comunitaria: StoreCatalog, Marketplace, CommerceDisputes (reclamos, árbitro opcional), HousingManager, SBTPermissions, PositionSanctions, registro ProjectFactory
- ✅ WorkOffers: trabajo puntual pagado desde una custodia, verificado por el jurado de los compromisos
- ✅ Tope de tenencia del MembershipToken (33% por defecto) y quórum de 51%

**Enfoque de Arquitectura:**

- Política de ingresos estática definida por gobernanza mediante ParamController (sin divisiones arbitrarias codificadas)
- Infraestructura de coordinación comunitaria (discusión → borradores colaborativos → gobernanza)
- Gobernanza de un token un voto con tope de tenencia (sin votación ponderada por SBT)

### **Fase 3: Efectos de Red (Mes 8-15, planificada)**

**Objetivo:** Reputación entre comunidades y gobernanza federada

**Entregables Técnicos (no construidos):**

- ✅ Vista de perfil de reputación entre comunidades en el indexador y el Manager (modelo de lectura)
- 🆕 Gobernanza de federación para decisiones multi-comunidad
- 🆕 Marketplace inter-comunidad para intercambio de recursos
- 🆕 Recompensas a verificadores, reputación de precisión y sanciones sin staking (SHI-297, SHI-302, SHI-298)

**Enfoque de Arquitectura:**

- Despliegue de infraestructura compartida (reducir costos por comunidad)
- Efectos de reputación de red (los buenos contribuyentes atraen mejores comunidades)
- Soberanía económica (las comunidades controlan sus propios parámetros)

### **Fase 4: Madurez del Ecosistema (Mes 15+)**

**Objetivo:** Red comunitaria global con hubs especializados

**Entregables Técnicos:**

- 🔧 Optimización Layer 2 y despliegue multi-chain
- 🔧 Mecanismos anti-gaming avanzados y verificación formal
- 🔧 APIs de integración empresarial y herramientas de cumplimiento
- 🔧 Experiencia mobile-first y aplicación web progresiva
- 🔧 Gestión comunitaria y soporte a la decisión asistidos por IA

**Enfoque de Arquitectura:**

- Escalabilidad global (soportar 1000+ comunidades)
- Cumplimiento regulatorio (cumplir distintos requisitos jurisdiccionales)
- Adopción masiva (incorporación de comunidades no cripto)

---

## 📋 Resumen: Implementación de la Visión Completa

**La Arquitectura de Shift DeSoc** provee la infraestructura para la **liberación humana mediante la abundancia colaborativa**:

### **Democracia Económica**

- **Política de ingresos transparente**: contabilidad basada en pull (primero las cohortes de inversores dentro de un tope, luego las posiciones de trabajadores por puntos y la tesorería) con parámetros definidos por la gobernanza en lugar de divisiones arbitrarias
- **Recuperación de inversores desde los ingresos**: las cohortes toman una participación fija de las ventas hasta su meta de retorno y luego terminan; no es un retorno garantizado y el riesgo es total
- **Soberanía comunitaria** mediante parámetros económicos controlados por gobernanza y una tesorería Safe

### **Coordinación Basada en Mérito**

- **Arquitectura de tokens**: MembershipToken de un token un voto (elegibilidad y poder de gobernanza), ValuableActionSBTs tipados (mérito, roles, credenciales, posiciones, inversiones) y USDC como único token de pago de la tienda
- **La reputación entre comunidades** es una vista de perfil agregada (modelo de lectura del indexador más página del Manager); los SBTs ya son legibles desde cualquier comunidad
- **Verificación** mediante elecciones democráticas y rendición de cuentas comunitaria
- **Mecanismos anti-plutocracia**: un tope de tenencia sobre el token de gobernanza (33% por defecto)

### **Redes Comunitarias Post-Escasez**

- **Economía basada en recursos** donde las comunidades satisfacen las necesidades de sus miembros mediante coordinación y no competencia
- **Especialización e intercambio** entre comunidades es un objetivo a futuro
- **Las credenciales** se emiten por comunidad y son verificables públicamente
- **Infraestructura democrática** que escala desde cooperativas locales hasta redes de federación globales

**El Resultado**: Comunidades que demuestran cómo **la tecnología permite la abundancia mediante la cooperación**, probando que un mundo mejor no solo es posible sino inevitable una vez que tenemos las herramientas para construirlo.

_Esto no es solo una plataforma de gobernanza: es infraestructura para la transición del empleo basado en la escasez a la contribución basada en la abundancia._
