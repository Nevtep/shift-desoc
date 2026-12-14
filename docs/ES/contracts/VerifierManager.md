# Contrato VerifierManager

## 🎯 Propósito y rol

El contrato VerifierManager realiza la **selección de jurados M-de-N y el reporte de fraude** para una comunidad. Lee el padrón de verificadores elegibles de VerifierElection, aplica la preferencia de ponderación de la comunidad y almacena cada sorteo para que los reportes posteriores puedan contrastarse con quiénes fueron realmente seleccionados. Su llamador es el módulo Engagements (jurados de engagement y paneles de apelación). No aplica staking, slashing ni bloqueos a nadie: los reportes son eventos para la gobernanza, y los bloqueos se ejecutan en VerifierElection.

Los verificadores que sortea son **verificadores de engagement**. No se utilizan para aprobaciones de credenciales ni de posiciones, y las disputas de comercio entre un comprador y la comunidad no las juzgan jurados de la comunidad.

Una instancia atiende a una comunidad: `communityId` es un valor inmutable definido en el despliegue.

## 🏗️ Arquitectura central

### Almacenamiento de la selección de jurados

```solidity
struct JurorSelection {
    address[] selectedJurors;      // verificadores seleccionados
    uint256[] selectedPowers;      // su poder al momento del sorteo
    uint256 seed;                  // entropía con separación de dominio utilizada
    uint64 selectedAt;             // marca de tiempo de la selección
    bool completed;                // estado de finalización de la selección
}

mapping(uint256 => JurorSelection) public selections; // selectionId => detalles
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

```solidity
function selectJurors(
    uint256 engagementId,
    uint256 panelSize,
    uint256 seed,
    bool useWeighting,
    address excluded
) external restricted returns (address[] memory selectedJurors)

function selectJurorsExcluding(
    uint256 selectionId,
    uint256 panelSize,
    uint256 seed,
    bool useWeighting,
    address[] calldata excluded
) external restricted returns (address[] memory selectedJurors)
```

**Algoritmo**:

1. Revierte si `panelSize` es cero o si el id de selección ya fue utilizado.
2. Lee `getEligibleVerifiers()` de VerifierElection (poder mayor que cero y sin bloqueo).
3. Elimina las direcciones excluidas (el participante, más cada jurado original en el caso de una apelación) **antes** de las verificaciones de tamaño, de modo que `InsufficientVerifiers` refleje el conjunto real.
4. Lee `USE_VPT_WEIGHTING` de ParamController; cuando es legible, prevalece sobre el argumento `useWeighting`. La selección ponderada sortea de forma proporcional al poder, con un tope por verificador dado por `MAX_WEIGHT_PER_VERIFIER` (cuando está definido); la selección uniforme otorga a cada verificador la misma probabilidad. Ambas sortean sin reemplazo.
5. Deriva la entropía como `keccak256(seed, selectionId, communityId, address(this))`. La semilla proviene de Engagements como el hash de un bloque futuro comprometido en el envío, de modo que ni el participante ni quien invoca el sorteo pueden dirigirla.
6. Almacena la selección y emite `JurorsSelected(selectionId, communityId, jurors, powers, seed, weighted)`.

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
| Rol de AccessManager `VERIFIER_MANAGER_CALLER_ROLE` | `selectJurors`, `selectJurorsExcluding`, `reportFraud` | Lo posee el contrato Engagements |
| Público | Vistas | Transparencia y analítica |

### Integridad de la selección

- Un id de selección solo puede sortearse una vez (`Jurors already selected for engagement`).
- Un conjunto elegible vacío o demasiado pequeño revierte con `InsufficientVerifiers(available, requested)`.
- Los reportes solo pueden nombrar direcciones que fueron realmente seleccionadas para ese id de selección.
- El participante nunca puede integrar su propio panel, y los paneles de apelación excluyen al jurado original.

## 🔗 Puntos de integración

- **VerifierElection**: `getEligibleVerifiers()` y `getVerifierStatus()`.
- **ParamController**: `USE_VPT_WEIGHTING` y `MAX_WEIGHT_PER_VERIFIER` (ambos se leen al momento del sorteo, por lo que los cambios se aplican a los sorteos posteriores).
- **Engagements**: único llamador. Los sorteos de jurado son sin permisos en el lado de Engagements (`selectJurors(engagementId)`), y luego Engagements invoca a VerifierManager con la semilla del bloque comprometido.

## 📊 Economía

La ponderación de la selección es una decisión de gobernanza: la selección uniforme evita la concentración, la ponderada refleja el poder otorgado. Ninguna paga nada. El crédito y el pago por verificar son independientes (véase Engagements: créditos de verificación, y la asignación de POSITION mediante PositionManager).

> **Planificado (SHI-302):** reputación acumulada de precisión del verificador frente al resultado final, calculada por el indexer.

---

VerifierManager ofrece una selección de jurados configurable y auditable, y un canal de reporte neutral hacia la gobernanza para las verificaciones incorrectas.
