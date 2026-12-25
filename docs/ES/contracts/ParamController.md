# Contrato ParamController

## 🎯 Propósito y Función

`ParamController` es el **almacén de parámetros por comunidad** compartido por todas las comunidades de Shift. Guarda parámetros tipados indexados por `communityId` (más un calendario de comisiones) para que otros módulos lean valores de política sin redesplegar. Es infraestructura de política compartida entre varias comunidades: los módulos deben leer su política desde aquí en lugar de mantener una configuración paralela propia.

**No** ejecuta la gobernanza. No tiene flujo de propuesta/ejecución, ni cola de actualizaciones pendientes, ni reinicio de emergencia: el acceso de escritura es el timelock de la comunidad (o, solo durante el bootstrap, la autoridad de despliegue) y nada más.

## 🏗️ Arquitectura Central

### Almacenamiento

```solidity
mapping(uint256 => mapping(bytes32 => uint256)) public uintParams;           // communityId => clave => valor
mapping(uint256 => mapping(bytes32 => bool))    public boolParams;
mapping(uint256 => mapping(bytes32 => address[])) public addressArrayParams;
mapping(uint256 => FeePeriod[]) internal _periods;                           // periodos de comisión programados

struct FeePeriod { uint64 start; uint64 end; uint32 bps; }

ICommunityRegistry public communityRegistry;   // se conecta una sola vez tras el despliegue
address public immutable systemAdmin;          // autoridad de bootstrap de esta unidad de despliegue
bool public registrySet;
```

Las claves de parámetros son constantes `keccak256("NOMBRE_CLAVE")` declaradas en el contrato. Las lecturas devuelven `0` / `false` / un arreglo vacío cuando una clave no está definida.

### Claves conocidas

| Grupo | Claves |
| --- | --- |
| Ventanas de gobernanza (solo almacenadas) | `DEBATE_WINDOW`, `VOTE_WINDOW`, `EXECUTION_DELAY` |
| Tope de tenencia (SHI-285) | `MAX_VOTING_SHARE_BPS`, `CAP_MIN_MEMBERS` |
| Política de ingresos | `INVESTOR_SHARE_CAP_BPS` (máximo de cada venta comprometido con cohortes de inversores), `WORK_SHARE_BPS` (parte de posiciones en lo que no toman los inversores; la tesorería toma el resto), `CURRENCY_OBJECTION_WINDOW` (ventana de objeción de inversores para una nueva moneda del Marketplace) |
| Económicos | `FEE_ON_WITHDRAW`, `BACKING_ASSETS` (arreglo de direcciones). Ambas están almacenadas, **sin consumir**: solo las devuelve `CommunityRegistry.getEconomicParameters` |
| Cohortes | `MAX_INVESTOR_COHORTS_ACTIVE` |
| Verificadores | `VERIFIER_PANEL_SIZE` (almacenada, **sin consumir**: el tamaño del panel viene del `panelSize` de cada acción), `VERIFIER_MIN` (almacenada, **sin consumir**: el quórum viene del `jurorsMin` de la acción), `MAX_PANELS_PER_EPOCH` (tope de créditos por época, leído por `Engagements`), `USE_VPT_WEIGHTING` y `MAX_WEIGHT_PER_VERIFIER` (leídas por `VerifierManager`), `COOLDOWN_AFTER_FRAUD` (almacenada, **sin consumir**) |
| Acciones valiosas | `VALUABLE_ACTION_PENDING_CAP`, `VALUABLE_ACTION_PENDING_EXPIRY` (0 o sin definir usa los valores por defecto del registro) |
| Ofertas de trabajo | `WORK_OFFER_REVIEW_PERIOD` (segundos para ir al árbitro tras la decisión definitiva del jurado; 0 o sin definir significa 7 días) |

Otros módulos también leen sus propias claves mediante los getters genéricos `getUint256` / `getBool` (por ejemplo la ventana de cancelación de vivienda, los límites de elección de verificadores y los ajustes del guard de tesorería); esas claves las define el módulo que las consume.

### Las ventanas de gobernanza no son ajustes del Governor

`DEBATE_WINDOW`, `VOTE_WINDOW` y `EXECUTION_DELAY` se almacenan y se devuelven con `getGovernanceParams`, pero **nada las aplica**. `ShiftGovernor` no lee ParamController: su retraso de votación, periodo de votación, umbral de propuesta y quórum son valores de OpenZeppelin `GovernorSettings`/`Quorum` que se cambian con los setters del propio Governor mediante una propuesta aprobada (ver [ShiftGovernor](./ShiftGovernor.md)), y el único retraso de ejecución es el `getMinDelay()` del timelock de la comunidad. Los tres están en segundos. En el despliegue, `DEBATE_WINDOW` y `VOTE_WINDOW` se copian del Governor (86400 y 432000), para que el resumen de la comunidad muestre los valores reales; un cambio posterior en el Governor no los actualiza.

### Campos eliminados

Los antiguos parámetros de elegibilidad `minSeniority` y `minSBTs` se almacenaban y ningún módulo los aplicaba; su eliminación se registra como SHI-283 (veracidad de parámetros). El contrato no declara una estructura de elegibilidad ni `checkEligibility`, y ParamController no guarda umbral de propuesta ni quórum.

## ⚙️ Funciones y Lógica Clave

### Acceso de escritura

```solidity
modifier onlyAuthorized(uint256 communityId) {
    // el registro debe estar conectado
    // timelock definido  -> msg.sender debe ser el timelock de la comunidad
    // timelock sin definir (bootstrap) -> msg.sender debe ser systemAdmin Y admin de la comunidad
}
```

- Una vez que `CommunityRegistry` tiene un timelock para la comunidad, solo ese timelock puede escribir. Un cambio requiere entonces una propuesta de gobernanza aprobada y ejecutada por el timelock: no hay una segunda capa de propuesta/ejecución dentro de ParamController.
- Antes de que exista el timelock, solo `systemAdmin` (la autoridad de bootstrap), y solo mientras también sea admin de la comunidad, puede escribir. Es la fase Admin-managed del ciclo de vida de autoridad por etapas.
- `setCommunityRegistry` se puede llamar una sola vez, por `systemAdmin`.

### Setters y getters genéricos

```solidity
function setUint256(uint256 communityId, bytes32 key, uint256 value) external onlyAuthorized(communityId)
function setBool(uint256 communityId, bytes32 key, bool value) external onlyAuthorized(communityId)
function setAddressArray(uint256 communityId, bytes32 key, address[] calldata value) external onlyAuthorized(communityId)

function getUint256(uint256 communityId, bytes32 key) external view returns (uint256)
function getBool(uint256 communityId, bytes32 key) external view returns (bool)
function getAddressArray(uint256 communityId, bytes32 key) external view returns (address[] memory)
```

Eventos: `UintParamSet`, `BoolParamSet`, `AddressArrayParamSet`, `FeeScheduled`, `CommunityRegistrySet`.

### Setters y getters tipados

| Setter | Getter | Validación |
| --- | --- | --- |
| `setVerifierParams(communityId, panelSize, min, maxPanelsPerEpoch, useVPTWeighting, maxWeightPerVerifier, cooldownAfterFraud)` | `getVerifierParams` | tamaño de panel distinto de cero; `min <= panelSize` |
| `setGovernanceParams(communityId, debateWindow, voteWindow, executionDelay)` | `getGovernanceParams` | ninguna (solo almacenado, ver arriba) |
| `setHoldingCapParams(communityId, maxShareBps, minMembers)` | `getHoldingCapParams` | porcentaje entre 2500 y 4999 bps; `minMembers >= 1`; `minMembers * maxShareBps >= 10000` (se rechaza un tope que ninguna distribución de tenedores podría cumplir) |
| `setRevenuePolicy(communityId, investorShareCapBps, workShareBps)` | `getRevenuePolicy` | cada uno <= 10000. Bajar el tope nunca afecta a las cohortes existentes |
| `setCurrencyObjectionWindow(communityId, window)` | `getUint256(CURRENCY_OBJECTION_WINDOW)` | de 1 a 30 días |
| `setCohortParams(communityId, maxActiveCohorts)` | `getCohortParams` | máximo de cohortes > 0 |
| `scheduleFeeChange(communityId, FeePeriod)` | `currentFeeBps(communityId)` | `start < end`; `bps <= 10000`; el calendario solo se almacena: ningún contrato lee `currentFeeBps` (las comisiones de retiro usan `FEE_ON_WITHDRAW`) |

`setUint256` aplica los mismos límites del tope de tenencia a `MAX_VOTING_SHARE_BPS` y `CAP_MIN_MEMBERS` (el valor `0` restablece el valor por defecto de seguridad del token). También mantiene `WORK_OFFER_REVIEW_PERIOD` entre 1 y 30 días (el valor `0` restablece el valor por defecto de WorkOffers). Solo se validan en rango los parámetros que algún módulo consume realmente; las ventanas de gobernanza no.

### Política de tope de tenencia (SHI-285)

`MembershipTokenERC20Votes` lee `MAX_VOTING_SHARE_BPS` y `CAP_MIN_MEMBERS` en cada emisión y transferencia. Valores por defecto escritos en el bootstrap y usados como valores de seguridad cuando una clave no está definida: **3333 bps (33,33%)** una vez que al menos **4** miembros tienen tokens. El tope limita tenencias únicamente; los votos delegados no tienen tope. Ver [MembershipTokenERC20Votes](./MembershipTokenERC20Votes.md).

### Ayudantes de bootstrap (solo registro)

```solidity
function initializeDefaultParameters(uint256 communityId, address deployerAdmin) external onlyCommunityRegistry
function bootstrapConfigureFromRegistry(uint256 communityId, address deployerAdmin, BootstrapConfig calldata config) external onlyCommunityRegistry
```

Ambos requieren que el timelock de la comunidad no esté definido y que `deployerAdmin` sea admin de la comunidad.

- `initializeDefaultParameters` escribe: ventanas de gobernanza de 7 días / 3 días / 2 días (solo almacenadas), política de ingresos (tope de inversores 50%, parte de trabajo 50%), una ventana de objeción de monedas de 7 días, los valores por defecto del tope de tenencia (3333 bps, 4 miembros) y una lista `BACKING_ASSETS` vacía.
- `bootstrapConfigureFromRegistry` es la vía determinista de una sola llamada que usa `CommunityRegistry.bootstrapCommunity`. Reaplica las validaciones de verificadores e ingresos, escribe el paquete completo (verificadores, ventanas de gobernanza, tope de inversores y parte de trabajo de la configuración del despliegue), la ventana de objeción de monedas de 7 días y los valores por defecto del tope de tenencia, y emite los mismos eventos `UintParamSet`/`BoolParamSet` que las escrituras individuales.

## 🛡️ Características de Seguridad

- **Sin anulación global**: no hay rol de emergencia ni `emergencyParameterReset`. Una autoridad de reinicio permanente sería un superadministrador fijo junto al timelock, lo que contradice el ciclo de vida de autoridad por etapas.
- **Escrituras controladas por el timelock** una vez conectada la gobernanza; la autoridad de bootstrap es temporal y termina cuando se registra el timelock.
- **Delimitado por comunidad**: cada valor está indexado por `communityId`; una comunidad no puede escribir los parámetros de otra.
- **Validación** en los setters tipados indicados arriba, incluida la protección contra "tope insatisfacible" que evita bloquear emisiones y transferencias.

## 🔗 Puntos de Integración

Los consumidores leen mediante `getUint256`/`getBool` o los getters tipados:

- `MembershipTokenERC20Votes`: claves del tope de tenencia.
- `RevenueRouter`: `getRevenuePolicy` (parte de trabajo).
- `CohortRegistry`: `getRevenuePolicy` (tope de inversores) y `getCohortParams` (límite de cohortes activas).
- `Marketplace`: `CURRENCY_OBJECTION_WINDOW`.
- `CommunityRegistry`: vistas de paso `getGovernanceParameters` y `getEconomicParameters`.
- `VerifierManager`: `USE_VPT_WEIGHTING` y `MAX_WEIGHT_PER_VERIFIER`; `Engagements`: `MAX_PANELS_PER_EPOCH`; `VerifierElection`: las claves `ELECTION_*`. `VERIFIER_PANEL_SIZE`, `VERIFIER_MIN` y `COOLDOWN_AFTER_FRAUD` se almacenan pero ningún contrato las lee.
- `ValuableActionRegistry`: tope y expiración de pendientes.
- `WorkOffers`: `WORK_OFFER_REVIEW_PERIOD`, leída al publicar una oferta. Ver [WorkOffers](./WorkOffers.md).
- `HousingManager`, `TreasuryPolicyGuard`, `MembershipInvites`: sus claves específicas.

## 🎛️ Ejemplos de Configuración

### Política de ingresos

```solidity
// Las cohortes de inversores pueden tomar como máximo el 30% de una venta; el resto se reparte 60% posiciones / 40% tesorería
paramController.setRevenuePolicy(communityId, 3000, 6000);
```

Los inversores cobran primero, solo en la moneda de inversión, hasta la participación de cada cohorte; el tope limita el total por venta (cohortes generales más las cohortes del proyecto de la oferta). `WORK_SHARE_BPS` reparte el resto entre posiciones y tesorería, y sin posiciones activas la parte de trabajo va a la tesorería. Ver [RevenueRouter](./RevenueRouter.md).

### Tope de tenencia

```solidity
// Una wallet puede tener como máximo 30% del suministro una vez que 4+ miembros tienen tokens
paramController.setHoldingCapParams(communityId, 3000, 4);
```

Estas llamadas las ejecuta el timelock de la comunidad tras una propuesta de gobernanza (o la autoridad de bootstrap antes de que exista el timelock).

## 🚀 Planificado

> **Planificado ([SHI-308](https://linear.app/phantom-cortex/issue/SHI-308)):** las plantillas y transiciones de parámetros (por ejemplo preajustes con nombre que una comunidad puede copiar, o cambios graduales programados de un parámetro en el tiempo) y la comparación de parámetros entre comunidades no están implementadas. Hoy solo el calendario de comisiones (`scheduleFeeChange`) depende del tiempo.

---

ParamController guarda los valores de política de la comunidad en un solo lugar, indexados por comunidad, y solo los cambia mediante el timelock de la comunidad una vez conectada la gobernanza.
