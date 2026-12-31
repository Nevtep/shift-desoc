# Contrato BootstrapCoordinator

## Propósito y Función

`BootstrapCoordinator` es infraestructura compartida que crea y configura una comunidad con la menor cantidad de firmas posible.

Está pensado para flujos de bootstrap/configuración donde muchas llamadas `setTargetFunctionRole` y `grantRole` requerirían, de otro modo, varias confirmaciones de wallet.
También crea el AccessManager y el Safe de tesorería de la comunidad, instala el guard de la tesorería, conecta los módulos y entrega la autoridad final (SHI-443), y ofrece una vía de bootstrap de runtime de extremo a extremo, un bootstrap de membresía y un bootstrap de estado inicial, para que los despliegues nuevos de comunidades no requieran escrituras de reconciliación posteriores.

## Modelo Central

`BootstrapCoordinator` es deliberadamente mínimo y casi sin estado:

- Sin almacenamiento mutable de políticas de roles.
- Cargas por lote proporcionadas por quien llama.
- Comprobaciones de autorización en tiempo de ejecución contra el AccessManager de destino.

### Estructuras de Datos

```solidity
struct TargetRoleConfig {
    address target;
    bytes4[] selectors;
    uint64 role;
}

struct RoleGrant {
    uint64 role;
    address account;
    uint32 executionDelay;
}

struct RuntimeBootstrapConfig {
  uint256 communityId;
  address valuableActionRegistry;
  address verifierPowerToken;
  address valuableActionSBT;
  address revenueRouter;
  address treasuryAdapter;
  address storeCatalog;
  address treasuryVault;
  address[] supportedTokens;
  uint16 tokenCapBps;
  string verifierMetadataURI;
}

struct MembershipBootstrapConfig {
    address credentialManager;
    address membershipInvites;
    address founder;
    uint64 approverRole;
}

struct InitializationConfig {
    uint256 communityId;
    address membershipToken;
    address[] members;
    uint256[] memberAmounts;
    string memberReason;
    address verifierElection;
    address[] verifiers;
    uint256[] verifierWeights;
    string verifierReason;
    address valuableActionRegistry;
    Types.ValuableAction[] actions;
}
```

```solidity
struct ConnectionsConfig {
    address communityRegistry;
    uint256 communityId;
    address orderToken;
    address treasuryGuard;        // cero con una tesorería EOA
    address investorApproval;
    address juryRandomness;
    address membershipInvites;
    address workOffers;
    address commerceArbitrator;   // un árbitro en cero se omite
    address investmentArbitrator;
    address workOffersArbitrator;
}
```

### SafeHandoffHelper

El constructor del coordinador despliega el `SafeHandoffHelper` de la red, y `handoffHelper()` devuelve su dirección. Es un contrato aparte, sin almacenamiento ni permisos, compartido por todas las comunidades. Los scripts y el wizard leen la dirección del coordinador: ninguna variable la guarda. Un guard fija el helper que existía cuando se creó su comunidad, por lo que un coordinador nuevo no cambia nada en las comunidades existentes.

## Firmas del Wizard de Despliegue

| Firma | Llamada | Admin-managed | Governance-managed |
| --- | --- | --- | --- |
| Crear el AccessManager y el Safe | `prepareCommunity` | 1 | 1 |
| Desplegar los módulos | una llamada por fábrica de capa (cada una está cerca del límite de gas de una transacción) | 6 | 6 |
| Registrar la comunidad | `CommunityRegistry.bootstrapCommunity` | 1 | 1 |
| Crear e instalar el guard | `Safe.execTransaction` -> `installTreasuryGuard` | 1 | 1 |
| Roles, miembros, estado inicial y conexiones | `multicall` | 1 | 1 |
| Entregar la comunidad a su gobernanza | `finishGovernanceManaged` | 0 | 1 |
| **Total** | | **10** | **11** |

La cantidad no depende de los fundadores, los miembros iniciales ni los árbitros. Con una tesorería EOA no hay firma del guard: 9 y 10.

## API

### `multicall(bytes[] data)`

Ejecuta varias de las llamadas de abajo en una sola transacción. Cada una conserva a quien envía la transacción, por lo que comprueba los mismos permisos que por separado. Si una falla, no se escribe nada.

### `prepareCommunity(bytes accessManagerCreationCode, address safeProxyFactory, address safeSingleton, bytes safeSetup, uint256 safeSaltNonce)`

Crea el AccessManager de la comunidad, con quien llama y el coordinador como admins, y su Safe de tesorería. `safeSetup` nombra a los dueños del Safe; el coordinador no es ninguno de ellos. Un `safeProxyFactory` en cero omite el Safe. Emite `CommunityPrepared(operator, accessManager, treasurySafe)`.

### `installTreasuryGuard(bytes guardInitCode, address newOwner)`

Solo funciona como `delegatecall` desde un Safe, firmado por sus dueños. Despliega el TreasuryPolicyGuard, lo instala como guard de módulos y de transacciones y, cuando `newOwner` no es cero, deja esa dirección como único dueño. En una comunidad governance-managed, `newOwner` es el Timelock. Rechaza el guard de otro Safe.

### `connectModules(address accessManager, ConnectionsConfig cfg)`

Escribe todas las direcciones que un módulo guarda de otro: guard y Timelock de la tesorería, llamadas permitidas a la tesorería, token de ventas, vivienda, proveedor de stock, receptor de disputas, aprobación de inversores, router de ingresos, gestor de cohortes, aleatoriedad del jurado, árbitros y los módulos de extensión `membershipInvites` y `workOffers`. Lee los demás módulos del CommunityRegistry. Es idempotente. Emite `ModulesConnected(operator, communityId)`.

### `finishAdminManaged(address accessManager, address timelock)`

Deja como admin a quien llama: también aprueba credenciales y administra el Timelock, que recibe sus poderes en un traspaso posterior. El coordinador pierde `ADMIN_ROLE`. Emite `AuthorityFinalized(accessManager, caller)`.

### `finishGovernanceManaged(address accessManager, address timelock, address governor)`

Da al Governor los roles de proponer, ejecutar y cancelar del Timelock, deja al Timelock como único titular de `ADMIN_ROLE` y le quita ese rol a quien llama y al coordinador. **No se puede deshacer.** Emite `AuthorityFinalized(accessManager, timelock)`.

Las dos necesitan un Timelock desplegado con el AccessManager de la comunidad como admin.

### `configureAccessManager(address accessManager, TargetRoleConfig[] selectorConfigs, RoleGrant[] roleGrants)`

Aplica asignaciones de roles por selector y concesiones de roles en una sola llamada.

Flujo:

1. Valida que el AccessManager sea distinto de cero.
2. Lee `ADMIN_ROLE` del AccessManager de destino.
3. Verifica que quien llama tenga `ADMIN_ROLE` en ese momento y sin retraso de ejecución (el coordinador lo saltearía).
4. Verifica que el contrato coordinador tenga `ADMIN_ROLE` en ese momento.
5. Aplica todas las asignaciones de selectores con `setTargetFunctionRole`.
6. Aplica las concesiones solo cuando `hasRole` devuelve false.

Rechaza destinos cero, cuentas de concesión cero y listas de selectores vacías. Emite `AccessManagerBootstrapped(accessManager, operator, selectorConfigCount, roleGrantCount)`.

### `bootstrapAccessAndRuntime(address accessManager, TargetRoleConfig[] selectorConfigs, RoleGrant[] roleGrants, RuntimeBootstrapConfig runtimeConfig)`

Realiza un bootstrap completo en una sola llamada al coordinador:

1. Aplica todas las asignaciones de roles por selector y concesiones de roles.
2. Inicializa los metadatos de la comunidad en el token de poder de verificador (si no están inicializados).
3. Vincula las referencias de runtime de ValuableActionRegistry (`valuableActionSBT`).
4. Define la tesorería de RevenueRouter y los tokens soportados.
5. Define la lista de tokens permitidos de TreasuryAdapter y los bps de tope. El `treasuryVault` es la dirección del Safe de tesorería de la comunidad.
6. Activa la comunidad en StoreCatalog, para que sus ofertas se puedan vender.

Todas las escrituras de runtime son idempotentes: el estado correcto existente se conserva sin escrituras duplicadas. Requiere `communityId != 0`, todas las direcciones de la configuración distintas de cero y `tokenCapBps <= 10000`. Emite `RuntimeBootstrapped(operator, communityId, supportedTokenCount)` además de `AccessManagerBootstrapped`.

### `bootstrapMembership(address accessManager, MembershipBootstrapConfig cfg)`

Prepara la admisión de miembros (SHI-210):

1. Requiere el mismo par de admins que arriba (quien llama y el coordinador tienen `ADMIN_ROLE`) y `credentialManager`, `membershipInvites` y `founder` distintos de cero.
2. Define el curso `community-member` en CredentialManager si no existe, con el contrato `MembershipInvites` (no una persona) como verificador, para que el creador no conserve poder de admisión unilateral tras el traspaso de autoridad.
3. Otorga a `MembershipInvites` el rol de aprobador de credenciales si no lo tiene.
4. Si el fundador aún no es miembro, el coordinador toma prestado el rol de aprobador, otorga la credencial de miembro del fundador y devuelve el rol.

Idempotente: un curso, una concesión o una credencial existentes se dejan como están. Emite `MembershipBootstrapped`.

### `bootstrapInitialization(address accessManager, InitializationConfig cfg)`

Aplica el estado inicial de la comunidad en una sola transacción, antes de que se revoque el `ADMIN_ROLE` del coordinador (SHI-203). Requiere `communityId != 0`. Cada sección es opcional (un arreglo vacío la omite) e idempotente:

1. **Miembros**: acuña tokens de membresía iniciales con un solo `batchMint` a los miembros que aún no tienen tokens (los que ya tienen tokens se omiten). Las emisiones pasan por el token de membresía, por lo que se aplican el tope de tenencia y la auto-delegación en la primera recepción.
2. **Verificadores**: define el roster inicial de verificadores con `VerifierElection.setVerifierSet`, solo si el roster está vacío.
3. **Acciones valiosas**: propone y activa cada acción inicial bajo la referencia determinista `bootstrapActionRef(communityId, index)`, omitiendo las referencias ya usadas.

En cada llamada restringida el coordinador toma prestado de forma temporal el rol que exige el selector y lo libera después. La referencia determinista no es una vía para saltarse la gobernanza: solo un par de admins de AccessManager puede llegar a esta ruta, y solo existe mientras el coordinador tiene `ADMIN_ROLE`. Emite `CommunityInitialized(operator, communityId, membersMinted, verifiersSet, actionsActivated)`.

## Notas de Seguridad

- Quien llama elige el AccessManager, por lo que cada módulo en el que escribe el coordinador debe responder esa misma dirección en `authority()`; de lo contrario la llamada revierte con `InvalidInput("Module of another AccessManager")`. Sin esta comprobación, un extraño con un AccessManager falso podría escribir en los módulos de cualquier comunidad donde el coordinador siga siendo admin (SHI-441).
- El contrato no introduce un nuevo dominio de autoridad: solo se ejecuta cuando quien llama ya es admin del AccessManager.
- El coordinador también debe tener admin del AccessManager para ejecutar escrituras; es una decisión explícita de despliegue/conexión.
- Si se revoca la membresía de admin del coordinador, el procesamiento por lotes queda deshabilitado de forma natural.
- La validación de entradas rechaza direcciones cero y listas de selectores vacías.
- `connectModules` solo acepta la comunidad cuyo AccessManager registrado es el de la llamada (SHI-443).
- El SafeHandoffHelper actúa solo sobre el Safe que le delega la ejecución, con las firmas que ese Safe exige. Una llamada directa revierte con `NotInSafeContext`. Con el guard instalado, el único destino aceptado es el Timelock guardado en el registro (si no, `HandoffInvalid`).

## Puntos de Integración

- Consumidor previsto: el wizard de despliegue, en `PROVISION_TREASURY_SAFE`, `CONFIGURE_ACCESS_PERMISSIONS` y `FINALIZE_AUTHORITY_MODE`.
- El wizard usa el modo estricto del coordinador:
  - La dirección del coordinador debe existir,
  - El coordinador debe tener bytecode,
  - El coordinador debe tener admin del AccessManager.
- Si esas condiciones fallan, el despliegue debe detenerse con errores explícitos (sin alternativa rol por rol directa).

## Guía Operativa

- Otorgar admin al coordinador solo en entornos donde se requiera el bootstrap por lotes.
- Mantener sin cambios la semántica del traspaso al timelock: el timelock sigue siendo el admin de gobernanza duradero tras el bootstrap.
- No usar este contrato para saltarse los flujos de gobernanza controlados por el timelock tras el bootstrap.
