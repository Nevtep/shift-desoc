# Contrato CommunityRegistry

## 🎯 Propósito y Función

El **CommunityRegistry** es el directorio on-chain de comunidades del ecosistema Shift DeSoc. Para cada comunidad guarda metadatos, el inventario completo de direcciones de módulos, el conjunto de admins de la comunidad, roles de moderador/curador acotados y los vínculos entre comunidades (padre y alianzas). Los módulos, el Manager y el indexador resuelven los contratos de una comunidad a través de él.

Guarda **solo metadatos de registro**. No custodia fondos, no ejecuta votaciones ni contiene los valores de política de la comunidad: los parámetros de gobernanza y económicos viven en [ParamController](./ParamController.md), y el registro solo expone vistas de paso hacia ellos.

## 🏗️ Arquitectura Central

### Estructuras de Datos

```solidity
struct Community {
    string name;
    string description;
    string metadataURI;          // URI IPFS con metadatos adicionales
    bool active;
    uint256 createdAt;

    // Direcciones de módulos (26 campos, ver "Inventario de módulos")
    address accessManager;
    address membershipToken;
    address governor;
    address timelock;
    address countingMultiChoice; // queda en cero: el conteo multi-opción es nativo de ShiftGovernor
    address requestHub;
    address draftsManager;
    address engagementsManager;
    address valuableActionRegistry;
    address verifierPowerToken;
    address verifierElection;
    address verifierManager;
    address valuableActionSBT;
    address positionManager;
    address credentialManager;
    address cohortRegistry;
    address investmentCohortManager;
    address revenueRouter;
    address treasuryVault;       // el Safe de tesorería de la comunidad
    address treasuryAdapter;
    address communityToken;
    address paramController;
    address commerceDisputes;
    address marketplace;
    address housingManager;
    address projectFactory;

    // Vínculos entre comunidades
    uint256 parentCommunityId;   // 0 para una comunidad raíz
    uint256[] allyCommunityIds;
}
```

La estructura ya no contiene ventanas de gobernanza, reglas de elegibilidad, reparto de ingresos, `feeOnWithdraw` ni `backingAssets`: son valores de ParamController.

### Inventario de módulos

`getCommunityModules(communityId)` devuelve la estructura `ModuleAddresses`, que replica los 26 campos de módulos de arriba. Los mismos nombres son las claves `keccak256("<nombre>")` que acepta `setModuleAddress`. La clave del token de poder de verificador es `verifierPowerToken`.

Los módulos que no forman parte de la estructura fija (por ejemplo `MembershipInvites`) se registran como **módulos de extensión**: `extensionModules[communityId][key]`, escritos con `setExtensionModule` y anunciados mediante `ModuleAddressUpdated` para que los indexadores los descubran. Las claves que coinciden con los 26 nombres fijos se rechazan por estar reservadas.

### Roles y estado de admins

```solidity
mapping(uint256 => mapping(address => bool)) public communityAdmins;        // conjunto de admins por comunidad
mapping(uint256 => uint256) public communityAdminCount;                     // nunca baja de 1
mapping(uint256 => mapping(address => mapping(bytes32 => bool))) public communityRoles; // MODERATOR_ROLE, CURATOR_ROLE
```

## ⚙️ Funciones y Lógica Clave

### Registro de Comunidad

```solidity
function registerCommunity(string name, string description, string metadataURI, uint256 parentCommunityId)
    external returns (uint256 communityId)

function bootstrapCommunity(
    string name, string description, string metadataURI, uint256 parentCommunityId,
    BootstrapParams bootstrapParams, ModuleAddresses modules
) external returns (uint256 communityId)
```

- El nombre no puede estar vacío. No se exige que los nombres sean únicos.
- El id de comunidad es secuencial. Quien llama pasa a ser el primer admin de la comunidad, `communityAdminCount` empieza en 1 y se emiten `CommunityAdminGranted` y `CommunityRegistered`.
- Si se indica un padre, debe existir y estar activo.
- `bootstrapCommunity` registra la comunidad, configura ParamController mediante su punto de entrada de bootstrap exclusivo del registro (timelock aún sin definir, el llamante es admin de la comunidad, restricciones de verificadores e ingresos revalidadas) y escribe las direcciones de módulos en una sola transacción.
- `initializeDefaultParameters(communityId)` (admin de la comunidad) pide a ParamController que escriba sus valores por defecto para la comunidad.

### Actualizaciones posteriores de metadatos y padre

```solidity
function updateCommunityMetadataURI(uint256 communityId, string newMetadataURI) external
function updateParentCommunity(uint256 communityId, uint256 newParentCommunityId) external
```

Restringidas al timelock de la comunidad (el timelock debe estar definido y ser quien llama). El padre no puede ser la propia comunidad, debe existir y estar activo, o puede borrarse con `0`. El registro no comprueba ciclos de padres más allá del caso de ser su propio padre. Eventos: `CommunityMetadataURIUpdated`, `CommunityParentUpdated`.

### Gestión de direcciones de módulos

```solidity
function setModuleAddress(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external
function setExtensionModule(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
```

- Quien llama debe ser admin **de esa comunidad**. No existe anulación a nivel de protocolo ni de admin global.
- La dirección de un módulo debe ser distinta de cero y tener código desplegado. `treasuryVault` solo está exento de la comprobación de código en el sentido de que puede ser un Safe u otra dirección elegida por la comunidad.
- En el lote `setModuleAddresses`, un campo en cero significa "dejar sin cambios"; cada campo distinto de cero se valida y emite `ModuleAddressUpdated`.
- `setModuleAddress` rechaza claves desconocidas. `setExtensionModule` rechaza la clave cero y toda clave fija.
- **Actualizar un módulo** significa desplegar un módulo nuevo y reapuntar su clave en el registro. El registro no migra estado: el módulo nuevo y el anterior deben ser conectados y autorizados por la comunidad. Los módulos que manejan fondos también se pueden pausar (ver "Pausa" en la sección de seguridad).

### Admins de la comunidad (SHI-286)

```solidity
function grantCommunityAdmin(uint256 communityId, address account) external
function revokeCommunityAdmin(uint256 communityId, address account) external
function transferCommunityAdmin(uint256 communityId, address newAdmin) external
```

- Solo un admin actual de la misma comunidad puede otorgar o revocar admins de esa comunidad.
- El último admin nunca se puede revocar (`communityAdminCount` se mantiene en al menos 1). Otorgar a un admin existente revierte.
- `transferCommunityAdmin` otorga a `newAdmin` y revoca a quien llama en una sola transacción. El flujo de despliegue lo usa para el traspaso de autoridad por etapas: el creador se agrega como primer admin durante el bootstrap Admin-managed y el timelock de la comunidad pasa a ser admin en la fase Governance-managed, por lo que el creador no es admin permanente. Un timelock como admin debe tener código desplegado.
- Eventos: `CommunityAdminGranted`, `CommunityAdminRevoked`.

### Roles

```solidity
function grantCommunityRole(uint256 communityId, address user, bytes32 role) external   // admin de la comunidad
function revokeCommunityRole(uint256 communityId, address user, bytes32 role) external  // admin de la comunidad
function hasRole(uint256 communityId, address user, bytes32 role) external view returns (bool)
```

Aquí solo se pueden otorgar `MODERATOR_ROLE` y `CURATOR_ROLE` (moderación en [RequestHub](./RequestHub.md) y curaduría); cualquier otro rol revierte. El admin de la comunidad se registra por separado en `communityAdmins`.

### Estado y alianzas

```solidity
function setCommunityStatus(uint256 communityId, bool active) external      // admin de la comunidad
function formAlliance(uint256 communityId1, uint256 communityId2) external  // admin de communityId1
```

`formAlliance` agrega cada comunidad a la lista `allyCommunityIds` de la otra y emite `CommunityAllianceFormed`. Las alianzas se guardan solo como metadatos: nada en el protocolo otorga a los aliados comisiones reducidas, pools de verificación compartidos u otros beneficios.

### Vistas

`getCommunity`, `getTimelock`, `getCommunityModules`, `getCommunityRelationships`, `getActiveCommunities`, `hasRole`, más dos vistas de paso de valores de ParamController:

- `getGovernanceParameters(communityId)` devuelve `(debateWindow, voteWindow, executionDelay)`. Son valores almacenados; el Governor no los lee (ver [ParamController](./ParamController.md)).
- `getEconomicParameters(communityId)` devuelve `(minTreasuryBps, minPositionsBps, spilloverTarget, spilloverSplitBpsToTreasury, feeOnWithdraw, backingAssets)`.

## 🛡️ Características de Seguridad

### Modelo de autoridad

- Cada función restringida del registro comprueba `communityAdmins[communityId][msg.sender]` para **esa** comunidad. Dos comunidades no comparten autoridad de admin y no existe anulación de admin global.
- Los cambios de metadatos y de padre requieren el timelock de la comunidad, no un atajo de admin.
- Como el timelock de la comunidad puede ser admin (mediante `transferCommunityAdmin`), las comunidades gestionadas por gobernanza pueden cambiar direcciones de módulos mediante una propuesta aprobada, y el creador puede salir del conjunto de admins.

### Validación de entradas

- La comunidad debe existir (`communityId` entre 1 y el último id asignado).
- Direcciones de módulos: distintas de cero y con código (rutas individual y por lote).
- Padre: existe, activo, no es la propia comunidad.
- Cambios de admin: sin dirección cero, sin admin duplicado, nunca el último admin.

### Pausa

El registro en sí no es pausable. Los módulos que manejan fondos se pausan individualmente con un `pause()`/`unpause()` restringido (RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, InvestmentCohortManager, CohortRegistry, CommunityToken). Pausar no mueve fondos por sí mismo.

## 🔗 Puntos de Integración

```solidity
// Resolver un módulo de una comunidad
ICommunityRegistry.ModuleAddresses memory m = registry.getCommunityModules(communityId);

// Comprobaciones de rol y admin que usan módulos como RequestHub
registry.hasRole(communityId, user, registry.MODERATOR_ROLE());
registry.communityAdmins(communityId, user);

// La autorización de ParamController usa la consulta de timelock del registro
registry.getTimelock(communityId);
```

## 🎛️ Ejemplos de Configuración

### Registrar una comunidad

```solidity
uint256 communityId = registry.registerCommunity(
    "DeveloperDAO",
    "Comunidad para desarrolladores Web3",
    "ipfs://QmCommunityMetadata...",
    0 // sin comunidad padre
);
// Aquí no se definen los valores por defecto de gobernanza y economía: llamar a initializeDefaultParameters(communityId)
// o usar bootstrapCommunity, que configura ParamController en la misma transacción.
```

### Metadatos de federación

```solidity
uint256 childId = registry.registerCommunity("Developer Chapter", "Subcomunidad", "ipfs://QmChild...", parentId);
registry.formAlliance(childId, anotherCommunityId);  // se guarda como metadato
```

### Traspaso a la gobernanza

```solidity
// Lo llama el creador (admin actual): el timelock pasa a ser admin y el creador se revoca de forma atómica
registry.transferCommunityAdmin(communityId, timelock);
```

## 🚀 Planificado

> **Planificado ([SHI-308](https://linear.app/phantom-cortex/issue/SHI-308)):** los beneficios de federación y alianza (políticas heredadas, restricciones vinculantes del padre, comisiones reducidas entre aliados, pools de verificación o tesorerías compartidos) no están implementados. Hoy el vínculo con el padre y la lista de aliados son solo metadatos. Las plantillas y transiciones de comunidad están planificadas bajo el mismo issue.

---

El CommunityRegistry da a cada comunidad un mapa verificable de módulos y un conjunto de admins por comunidad que la gobernanza puede asumir, manteniendo los valores de política en ParamController.
