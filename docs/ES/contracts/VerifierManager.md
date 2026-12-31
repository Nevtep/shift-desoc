# Contrato VerifierManager

## 🎯 Propósito y rol

El contrato VerifierManager realiza la **selección de jurados M-de-N y el reporte de fraude** para una comunidad. Lee el padrón de verificadores elegibles de VerifierElection, aplica la preferencia de ponderación de la comunidad, fija los candidatos de cada jurado antes de que se pida su número aleatorio y almacena cada sorteo para que los reportes posteriores puedan contrastarse con quiénes fueron realmente seleccionados. Su llamador es el módulo Engagements (jurados de engagement y paneles de apelación). No aplica staking, slashing ni bloqueos a nadie: los reportes son eventos para la gobernanza, y los bloqueos se ejecutan en VerifierElection.

Los verificadores que sortea son **verificadores de engagement**. No se utilizan para aprobaciones de credenciales ni de posiciones, y las disputas de comercio entre un comprador y la comunidad no las juzgan jurados de la comunidad.

Una instancia atiende a una comunidad: `communityId` es un valor inmutable definido en el despliegue.

## 🏗️ Arquitectura central

### Almacenamiento de la selección de jurados

```solidity
struct JurorSelection {
    address[] selectedJurors;      // verificadores seleccionados
    uint256[] selectedPowers;      // su poder cuando se pidió el jurado
    uint256 seed;                  // entropía con separación de dominio utilizada
    uint64 selectedAt;             // marca de tiempo de la selección
    bool completed;                // estado de finalización de la selección
}

struct FrozenJury {
    address list;                  // contrato cuyo código guarda los verificadores elegibles
    uint32 panelSize;
    bool weighted;
    uint256 maxWeight;             // tope de un peso (0 = sin tope)
    uint256[3] excluded;           // un bit por posición de la lista
}

uint256 public constant MAX_CANDIDATES = 767;         // lista más larga de verificadores elegibles

mapping(uint256 => FrozenJury) public frozenJuries;   // selectionId => candidatos, fijados al pedir
mapping(uint256 => JurorSelection) public selections; // selectionId => detalles del sorteo
```

`selectionId` es el id del engagement para un jurado de engagement, y `2^128 + appealId` para un panel de apelación, de modo que nunca colisionan.

### Marco de integración

```solidity
IVerifierElection public immutable verifierElection;  // padrón elegible y bloqueos
IParamController public immutable paramController;    // configuración de la comunidad
uint256 public immutable communityId;
```

## ⚙️ Funciones y lógica clave

### Selección de jurados

Un jurado necesita dos llamadas de Engagements. Entre las dos, [JuryRandomness](JuryRandomness.md) obtiene el número aleatorio.

```solidity
function freezeJury(uint256 selectionId, uint256 panelSize, address[] calldata excluded)
    external restricted returns (uint256 candidates)

function drawJury(uint256 selectionId, uint256 seed)
    external restricted returns (address[] memory selectedJurors)
```

**`freezeJury`**, cuando se envía el trabajo o la apelación:

1. Revierte si `panelSize` es cero o si el id de selección ya fue utilizado.
2. Lee `getEligibleVerifiers()` de VerifierElection (poder mayor que cero y sin bloqueo). Más de `MAX_CANDIDATES` revierte con `TooManyCandidates(candidates, max)`.
3. Marca las direcciones excluidas: el participante, más cada jurado original en el caso de una apelación. Si el resto es menor que el panel, revierte con `InsufficientVerifiers(available, requested)`.
4. Guarda la lista. Cada lista distinta se guarda una vez y se comparte, así que solo la paga la primera solicitud después de un cambio en los verificadores.
5. Lee `USE_VPT_WEIGHTING` y `MAX_WEIGHT_PER_VERIFIER` de ParamController y los conserva para este jurado.

**`drawJury`**, cuando llega el número aleatorio:

1. Revierte si el id de selección ya se sorteó o nunca se fijó.
2. Deriva la entropía como `keccak256(seed, selectionId, communityId, address(this))`. `seed` es el número aleatorio.
3. Sortea sin reemplazo. Un sorteo ponderado es proporcional al poder, con el tope que se conservó. Un sorteo uniforme le da a cada verificador la misma probabilidad.
4. Almacena la selección y emite `JurorsSelected(selectionId, communityId, jurors, powers, seed, weighted)`.

**El tamaño del panel y el quórum provienen de la ValuableAction** (`panelSize` y `jurorsMin`), entregados por Engagements. Las claves de ParamController `VERIFIER_PANEL_SIZE` y `VERIFIER_MIN` existen, pero ningún contrato las consume; son parámetros inactivos y no deben editarse esperando un efecto.

### Reporte de fraude

```solidity
function reportFraud(
    uint256 engagementId,   // selectionId
    address[] calldata offenders,
    string calldata evidenceCID
) external restricted
```

Valida que exista una selección y que cada infractor haya formado parte de ella, y luego emite `FraudReported(selectionId, communityId, offenders, evidenceCID)`. No modifica ningún saldo. La gobernanza revisa el reporte y, si decide sancionar, actúa a través de VerifierElection (`removeVerifier` o `banVerifiers`); no hay staking ni slashing automático. Engagements lo invoca desde `finalizeVerification`, solo después de que el resultado del engagement es definitivo.

### Vistas

- `hasVerifierPower(address)`: tiene poder y no está bloqueado
- `getVerifierPower(address)`, `getEligibleVerifierCount()`
- `getJurorSelection(id)` y `getSelectedJurors(id)` (jurados y poderes)

Las estadísticas de selección (totales, verificadores únicos seleccionados, cantidad de reportes de fraude, historial por verificador, actividad entre comunidades) **no** son vistas on-chain: el indexer las deriva de los eventos `JurorsSelected` y `FraudReported`, y el Manager las muestra.

## 🛡️ Características de seguridad

### Control de acceso

| Rol | Funciones | Propósito |
|------|-----------|---------|
| Rol de AccessManager `VERIFIER_MANAGER_CALLER_ROLE` | `freezeJury`, `drawJury`, `reportFraud` | Lo posee el contrato Engagements |
| Público | Vistas | Transparencia y analítica |

### Integridad de la selección

- Un id de selección se fija una sola vez y se sortea una sola vez (`Jury already frozen`, `Jurors already selected for engagement`).
- Un cambio en los verificadores, un bloqueo o un parámetro posterior a la solicitud no cambia ese jurado.
- Un conjunto elegible vacío o demasiado pequeño revierte con `InsufficientVerifiers(available, requested)`.
- Los reportes solo pueden nombrar direcciones que fueron realmente seleccionadas para ese id de selección.
- El participante nunca puede integrar su propio panel, y los paneles de apelación excluyen al jurado original.

## 🔗 Puntos de integración

- **VerifierElection**: `getEligibleVerifiers()` y `getVerifierStatus()`.
- **ParamController**: `USE_VPT_WEIGHTING` y `MAX_WEIGHT_PER_VERIFIER` (ambos se leen cuando se pide el jurado, por lo que los cambios se aplican a las solicitudes posteriores).
- **Engagements**: único llamador. Llama a `freezeJury` cuando se envía un trabajo o una apelación y a `drawJury` cuando llega el número aleatorio.
- **[JuryRandomness](JuryRandomness.md)**: origen del número aleatorio. Su página tiene la lista más grande de verificadores para cada tamaño de panel.

## 📊 Economía

La ponderación de la selección es una decisión de gobernanza: la selección uniforme evita la concentración, la ponderada refleja el poder otorgado. Ninguna paga nada. El crédito y el pago por verificar son independientes (véase Engagements: créditos de verificación, y la asignación de POSITION mediante PositionManager).

> **Reputación de precisión del verificador:** la calcula el indexador y la muestra el Manager; no se almacena on-chain.

---

VerifierManager ofrece una selección de jurados configurable y auditable, y un canal de reporte neutral hacia la gobernanza para las verificaciones incorrectas.
