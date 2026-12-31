# Contrato CommunityRegistry

## 🎯 Propósito y Función

El **CommunityRegistry** es el directorio on-chain de comunidades del ecosistema Shift DeSoc. Para cada comunidad guarda metadatos, el inventario completo de direcciones de módulos, el AccessManager propio de la comunidad y el vínculo con una comunidad padre. Los módulos, el Manager y el indexador resuelven los contratos de una comunidad a través de él.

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

    // Direcciones de módulos (28 campos, ver "Inventario de módulos")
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
    address paramController;
    address commerceDisputes;
    address marketplace;
    address storeCatalog;
    address sbtPermissions;
    address positionSanctions;
    address housingManager;
    address projectFactory;

    // Vínculos entre comunidades
    uint256 parentCommunityId;   // 0 para una comunidad raíz
}
```

La estructura ya no contiene ventanas de gobernanza, reglas de elegibilidad, reparto de ingresos, `feeOnWithdraw` ni `backingAssets`: son valores de ParamController.

### Inventario de módulos

`getCommunityModules(communityId)` devuelve la estructura `ModuleAddresses`, que replica los 28 campos de módulos de arriba. Los mismos nombres son las claves `keccak256("<nombre>")` que acepta `setModuleAddress`. La clave del token de poder de verificador es `verifierPowerToken`.

Los módulos que no forman parte de la estructura fija (`MembershipInvites` y `WorkOffers`) se registran como **módulos de extensión**: `extensionModules[communityId][key]`, escritos con `setExtensionModule` y anunciados mediante `ModuleAddressUpdated` para que los indexadores los descubran. Las claves que coinciden con los 28 nombres fijos se rechazan por estar reservadas.

### Autoridad

El registro no guarda admins ni roles, y no comprueba el timelock. Cada comunidad tiene **su propio AccessManager** (`accessManager` en el inventario), y ahí viven todos sus roles: `ADMIN_ROLE` (0), `COMMUNITY_MODERATOR_ROLE` (25) y los roles de los módulos. No existe un AccessManager de la infraestructura.

## ⚙️ Funciones y Lógica Clave

### Registro de Comunidad

```solidity
function registerCommunity(string name, string description, string metadataURI, uint256 parentCommunityId, address accessManager)
    external returns (uint256 communityId)

function bootstrapCommunity(
    string name, string description, string metadataURI, uint256 parentCommunityId,
    BootstrapParams bootstrapParams, ModuleAddresses modules
) external returns (uint256 communityId)
```

- El nombre no puede estar vacío. No se exige que los nombres sean únicos.
- El id de comunidad es secuencial. `registerCommunity` recibe el AccessManager de la comunidad nueva (`bootstrapCommunity` lo toma de `modules.accessManager`). Quien llama debe tener `ADMIN_ROLE` en él. Se emiten `CommunityRegistered` y `ModuleAddressUpdated` (`accessManager`).
- Si se indica un padre, debe existir y estar activo.
- `bootstrapCommunity` registra la comunidad, configura ParamController mediante su punto de entrada de bootstrap exclusivo del registro (restricciones de verificadores e ingresos revalidadas) y escribe las direcciones de módulos en una sola transacción.
- `initializeDefaultParameters(communityId)` (admin de la comunidad) pide a ParamController que escriba sus valores por defecto para la comunidad.

### Actualizaciones posteriores de metadatos y padre

```solidity
function updateCommunityMetadataURI(uint256 communityId, string newMetadataURI) external
function updateParentCommunity(uint256 communityId, uint256 newParentCommunityId) external
```

Restringidas al admin de la comunidad. El padre no puede ser la propia comunidad, debe existir y estar activo, o puede borrarse con `0`. El registro no comprueba ciclos de padres más allá del caso de ser su propio padre. Eventos: `CommunityMetadataURIUpdated`, `CommunityParentUpdated`.

### Gestión de direcciones de módulos

```solidity
function setModuleAddress(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external
function setExtensionModule(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
```

- Quien llama debe ser admin **de esa comunidad**. No existe anulación a nivel de protocolo ni de admin global. Reemplazar `accessManager` exige además `ADMIN_ROLE` en el nuevo, por lo que un reemplazo no puede dejar a la comunidad sin admin. El propio AccessManager sí permite que el último admin renuncie a su rol: después nadie puede administrar la comunidad.
- Un AccessManager pertenece a **una sola** comunidad: registrar o asignar uno que ya usa otra comunidad revierte. Cuando una comunidad reemplaza su AccessManager, el anterior queda libre. Los demás módulos no tienen esa regla: referenciar un módulo de otra comunidad no da autoridad sobre él, porque cada módulo obedece a su propio AccessManager.
- La dirección de un módulo debe ser distinta de cero y tener código desplegado. `treasuryVault` solo está exento de la comprobación de código en el sentido de que puede ser un Safe u otra dirección elegida por la comunidad.
- En el lote `setModuleAddresses`, un campo en cero significa "dejar sin cambios"; cada campo distinto de cero se valida y emite `ModuleAddressUpdated`.
- `setModuleAddress` rechaza claves desconocidas. `setExtensionModule` rechaza la clave cero y toda clave fija.
- **Actualizar un módulo** significa desplegar un módulo nuevo y reapuntar su clave en el registro. El registro no migra estado: el módulo nuevo y el anterior deben ser conectados y autorizados por la comunidad. Los módulos que manejan fondos también se pueden pausar (ver "Pausa" en la sección de seguridad).

### Comprobación de roles

```solidity
function hasCommunityRole(uint256 communityId, uint64 roleId, address account) external view returns (bool)
```

Consulta en el AccessManager de esa comunidad si `account` tiene `roleId` **sin retraso de ejecución**. Una cuenta con retraso no cuenta aquí, porque el registro no puede hacerlo cumplir, y programar la llamada no sirve (llegaría con el AccessManager como remitente). Quien administra la comunidad necesita `ADMIN_ROLE` sin retraso. ParamController y RequestHub autorizan mediante esta vista. Los roles se otorgan y revocan en el AccessManager (`grantRole`, `revokeRole`), nunca en el registro.

### Estado y aprobación del padre

```solidity
function setCommunityStatus(uint256 communityId, bool active) external      // admin de la comunidad
function setParentApproval(uint256 communityId, bool approved) external     // admin de la comunidad padre
```

Las comunidades solo se agrupan mediante `parentCommunityId`. `setParentApproval` registra si el padre acepta a la comunidad hija (`parentApproved`) y emite `CommunityParentApprovalSet`; cambiar de padre borra la aprobación. El vínculo y su aprobación son metadatos del registro: ningún otro contrato los lee.

### Vistas

`getCommunity`, `getTimelock`, `getCommunityModules`, `getCommunityRelationships`, `getActiveCommunities`, `hasCommunityRole`, más dos vistas de paso de valores de ParamController:

- `getGovernanceParameters(communityId)` devuelve `(debateWindow, voteWindow, executionDelay)`. Son valores almacenados; el Governor no los lee (ver [ParamController](./ParamController.md)).
- `getEconomicParameters(communityId)` devuelve `(investorShareCapBps, workShareBps, feeOnWithdraw, backingAssets)`.

## 🛡️ Características de Seguridad

### Modelo de autoridad

- Cada función restringida del registro exige `ADMIN_ROLE` en el AccessManager de la comunidad que modifica. Dos comunidades no comparten autoridad de admin y no existe anulación de admin global.
- Al contrato no le importa quién tiene el rol: una wallet mientras la comunidad es Admin-managed, el timelock de la comunidad cuando pasa a Governance-managed. Un timelock registrado no tiene autoridad por sí mismo.
- El traspaso a la gobernanza solo mueve `ADMIN_ROLE` en el AccessManager. En el registro no cambia nada.

### Validación de entradas

- La comunidad debe existir (`communityId` entre 1 y el último id asignado).
- Direcciones de módulos: distintas de cero y con código (rutas individual y por lote).
- Padre: existe, activo, no es la propia comunidad.
- AccessManager: tiene código y reconoce a quien llama como admin.

### Pausa

El registro en sí no es pausable. Los módulos que manejan fondos se pausan individualmente con un `pause()`/`unpause()` restringido (RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, InvestmentCohortManager, CohortRegistry, WorkOffers). StoreCatalog no guarda fondos y tiene su propia pausa, que detiene las ofertas nuevas. Pausar no mueve fondos por sí mismo.

## 🔗 Puntos de Integración

```solidity
// Resolver un módulo de una comunidad
ICommunityRegistry.ModuleAddresses memory m = registry.getCommunityModules(communityId);

// Comprobaciones de rol que usan ParamController y RequestHub
registry.hasCommunityRole(communityId, Roles.ADMIN_ROLE, user);
registry.hasCommunityRole(communityId, Roles.COMMUNITY_MODERATOR_ROLE, user);
```

## 🎛️ Ejemplos de Configuración

### Registrar una comunidad

```solidity
uint256 communityId = registry.registerCommunity(
    "DeveloperDAO",
    "Comunidad para desarrolladores Web3",
    "ipfs://QmCommunityMetadata...",
    0, // sin comunidad padre
    accessManager // el de esta comunidad; quien llama es admin en él
);
// Aquí no se definen los valores por defecto de gobernanza y economía: llamar a initializeDefaultParameters(communityId)
// o usar bootstrapCommunity, que configura ParamController en la misma transacción.
```

### Agrupación bajo una comunidad padre

```solidity
uint256 childId = registry.registerCommunity("Developer Chapter", "Subcomunidad", "ipfs://QmChild...", parentId, childAccessManager);
// Lo llama un admin de la comunidad padre
registry.setParentApproval(childId, true);
```

### Traspaso a la gobernanza

```solidity
// En el AccessManager de la comunidad, por su admin actual
accessManager.grantRole(Roles.ADMIN_ROLE, timelock, 0);
accessManager.revokeRole(Roles.ADMIN_ROLE, creator);
```

## 🚀 Planificado

> **Planificado:** las plantillas y transiciones de comunidad no están implementadas.

---

El CommunityRegistry da a cada comunidad un mapa verificable de módulos bajo la autoridad de su propio AccessManager, manteniendo los valores de política en ParamController.
