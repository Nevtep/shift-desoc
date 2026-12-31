# Contrato ShiftGovernor

ShiftGovernor es el contrato de gobernanza listo para producción de Shift DeSoc que extiende el Governor de OpenZeppelin con capacidades de votación multi-opción. Proporciona tanto votación binaria tradicional como votación innovadora de múltiples opciones de preferencia para la toma de decisiones comunitarias matizadas.

## 🎯 Propósito y Función

ShiftGovernor sirve como el **motor de toma de decisiones democrático** de las comunidades Shift DeSoc al:

- Gestionar la creación de propuestas, votación y ejecución segura a través de timelock
- Soportar tanto votación binaria (sí/no) como multi-opción (distribución de preferencias)
- Contar votos multi-opción de forma nativa, sin contrato contador externo
- Coordinarse con MembershipTokenERC20Votes para poder de voto basado en méritos
- Proporcionar interfaces limpias para aplicaciones frontend de gobernanza

**Enfoque de Producción**: Entrega funcionalidad de gobernanza esencial con fundamentos de seguridad probados de OpenZeppelin en lugar de características experimentales.

## 🏗️ Arquitectura Central

### Sistema de Votación Dual

ShiftGovernor soporta dos modos de votación dentro de la misma infraestructura de gobernanza:

**Votación Binaria** (Tradicional):

```solidity
// Votación estándar del Governor de OpenZeppelin
function castVote(uint256 proposalId, uint8 support) external
// support: 0=En contra, 1=A favor, 2=Abstención
```

**Votación Multi-Opción** (Innovación):

```solidity
// Distribuir el poder de voto entre varias opciones
function castVoteMultiChoice(
    uint256 proposalId,
    uint256[] calldata weights,
    string calldata reason
) external
```

### Implementación Multi-Opción

La votación multi-opción es nativa de `ShiftGovernor`: no hay contrato contador externo ni bandera en el wizard. Cada propuesta elige su tipo al crearse.

#### Creación de Propuestas

```solidity
function proposeMultiChoice(
    address[][] calldata targets,   // un paquete de acciones por opción (2..10 opciones)
    uint256[][] calldata values,
    bytes[][] calldata calldatas,
    string calldata description
) external returns (uint256 proposalId);
```

**Características Clave**:

- La propuesta de OpenZeppelin es una única acción envoltorio no ejecutable `multiChoiceEnvelope(bytes32 optionsHash)` dirigida al Governor, de modo que el ciclo de vida estándar, el timelock y la indexación siguen funcionando.
- Los paquetes de opciones se guardan on-chain y se comprometen mediante `optionsHash`; se rechazan los paquetes que apuntan al propio Governor.
- El ganador se congela cuando la propuesta entra en la cola; solo el paquete ganador se programa y se ejecuta a través del timelock.

## ⚙️ Flujo de Trabajo de Gobernanza

### 1. Ciclo de Vida de Propuestas

```solidity
// Propuesta binaria (heredada de OpenZeppelin)
uint256 proposalId = propose(targets, values, calldatas, "Decisión simple");

// Propuesta multi-opción (innovación de Shift)
// Cada opción es un paquete de acciones completo: targets[i], values[i], calldatas[i] (2..10 opciones)
uint256 multiId = proposeMultiChoice(
    targets, values, calldatas,
    "Decisión compleja con opciones"
);
```

### 2. Proceso de Votación

**Votación Binaria**:

```solidity
// Votación estándar de OpenZeppelin
castVote(proposalId, 1); // A favor
castVote(proposalId, 0); // En contra
castVote(proposalId, 2); // Abstención
```

**Votación Multi-Opción**:

```solidity
// Distribuir 100% del poder de voto entre las opciones
uint256[] memory weights = new uint256[](4);
weights[0] = 0.5e18;  // 50% a la Opción A
weights[1] = 0.3e18;  // 30% a la Opción B
weights[2] = 0.2e18;  // 20% a la Opción C
weights[3] = 0;       // 0% a la Opción D

castVoteMultiChoice(proposalId, weights, "Mi razonamiento");
```

### 3. Ejecución y Seguridad

**Integración con Timelock**:

```solidity
// Todas las propuestas se ejecutan a través del timelock por seguridad
function _executor() internal view override returns (address) {
    return address(timelock);
}
```

**Flujo de Ejecución**: `La votación pasa → Cola en el timelock → Periodo de espera → Ejecución`

**Roles e identidad de quien llama**: el `TimelockController` de la comunidad es el ejecutor del Governor, por lo que es el `msg.sender` efectivo en cada destino. En el wizard, `BootstrapCoordinator.finishGovernanceManaged` (no la factory) otorga al Governor `PROPOSER_ROLE`, `EXECUTOR_ROLE` y `CANCELLER_ROLE` en el timelock, otorga al timelock el `ADMIN_ROLE` del AccessManager y se lo quita al desplegador y al coordinador, en una sola transacción. `getMinDelay()` es el único retraso de ejecución.

**Beneficios de Seguridad**: El retraso del timelock permite a la comunidad revisar y potencialmente cancelar propuestas maliciosas incluso después de que superen la votación.

## 🗳️ Sistema de Votación

### Implementación de Votación Multi-Opción

`castVoteMultiChoice()` distribuye el poder del votante en el snapshot entre las opciones:

```solidity
function castVoteMultiChoice(
    uint256 proposalId,
    uint256[] calldata weights,   // un peso por opción, debe sumar exactamente 1e18
    string calldata reason
) external;
```

- Los pesos se escalan al poder del votante en el snapshot de la propuesta; el resto del redondeo va al peso mayor (al índice menor en caso de empate), de modo que el peso acreditado es igual al poder de voto.
- Un votante puede votar una sola vez; su participación cuenta una sola vez para el quórum.
- Un `castVote` binario sobre una propuesta multi-opción (y a la inversa) revierte con `WrongVotingMode`.
- Ganador: mayor peso total, índice menor en caso de empate; revierte con `NoMultiChoiceWinner` si no hubo participación.

### Origen del Poder de Voto

**Votación Basada en Méritos**: El poder de voto proviene de MembershipTokenERC20Votes, que se emite mediante contribuciones de trabajo verificadas y no lo vende el protocolo. El token es un ERC20Votes estándar y transferible (ver [MembershipTokenERC20Votes](./MembershipTokenERC20Votes.md)), por lo que puede moverse entre wallets; el tope de tenencia descrito abajo limita cuánto puede adquirir una wallet.

**Soporte de Delegación**: El soporte completo de delegación de OpenZeppelin permite democracia líquida donde los tenedores pueden delegar en miembros de confianza. Un tenedor se auto-delega automáticamente en la primera recepción de tokens, de modo que un miembro recién acuñado puede votar y proponer sin una transacción `delegate` aparte. El poder delegado cuenta completo al votar: el tope de tenencia se aplica a saldos, no a votos delegados.

**Tope de tenencia (SHI-285)**: el token de membresía rechaza toda emisión o transferencia que deje a un destinatario por encima del tope (por defecto 33,33% del suministro total una vez que al menos 4 miembros tienen tokens). Limita solo la adquisición; no recorta votos, y se tolera el exceso pasivo (quemas, cambios de suministro). La resistencia a Sybil es solo la que aporta la compuerta de credencial de miembro.

### Integración del Conteo de Votos

ShiftGovernor cuenta por sí mismo tanto los votos binarios como los multi-opción, manteniendo una única fuente de verdad para el estado de la propuesta, el quórum y el resultado. Las propuestas binarias usan el `GovernorCountingSimple` estándar de OpenZeppelin: el peso del voto es igual al poder de voto, y la propuesta prospera cuando los votos A favor superan a los En contra. No hay módulo de conteo personalizado ni regla de mínimo de votantes distintos.

### Quórum (51%, SHI-285)

El quórum es `quorumNumerator` por ciento de `getPastTotalSupply(snapshot)`, medido por el poder de voto que participó, no por el número de votantes:

- Propuestas binarias: `forVotes + abstainVotes >= quorum(snapshot)` (OpenZeppelin 5.x). Los votos En contra no cuentan para el quórum.
- Propuestas multi-opción: el poder total participante (cada boleta cuenta una vez) debe alcanzar `quorum(snapshot)`.
- Una propuesta que no alcanza el quórum simplemente falla; "nadie votó" no es "en contra".

Con el quórum de 51% y el tope de tenencia, y sin delegación, hacen falta al menos dos tenedores para aprobar una propuesta.

## 🔧 Configuración y Parámetros

### Parámetros del Constructor

```solidity
constructor(address token, TimelockController communityTimelock)
    Governor("ShiftGovernor")
    // votingDelay (1 día), votingPeriod (5 días), ambos en segundos; proposalThreshold
    GovernorSettings(GovernanceTiming.VOTING_DELAY, GovernanceTiming.VOTING_PERIOD, 0)
    GovernorVotes(IVotes(token))          // MembershipTokenERC20Votes
    Quorum(51)                            // 51% del suministro total, por participación
    GovernorTimelockControl(communityTimelock)
{}
```

### Configuración Actual

- **Retraso de Votación**: 1 día (previene ataques de gobernanza relámpago)
- **Periodo de Votación**: 5 días (tiempo suficiente para participar)
- **Reloj**: segundos. `CLOCK_MODE()` devuelve `mode=timestamp` y `clock()` es `block.timestamp`; ambos vienen del token de membresía
- **Umbral de Propuesta**: 0 (participación inclusiva)
- **Quórum**: 51% del suministro total en el snapshot de la propuesta (despliegues nuevos; ver "Quórum" arriba)
- **Integración con Timelock**: Todas las propuestas se ejecutan a través del timelock; el `getMinDelay()` del timelock es el único retraso de ejecución

No hay umbral de propuesta escalonado: el umbral es un único valor (0 en el despliegue). El Governor no lee estos ajustes de ParamController, y las ventanas de gobernanza de ParamController no las consume el Governor.

### El Tiempo se Cuenta en Segundos

El Governor usa el modo de marca de tiempo de OpenZeppelin, así que una votación abre 1 día después de crear la propuesta y cierra 5 días más tarde en cualquier red, sin importar su tiempo de bloque. `proposalSnapshot` y `proposalDeadline` devuelven marcas de tiempo Unix, y el Manager las muestra como fechas en la página de la propuesta. Los dos valores iniciales están en `contracts/libs/GovernanceTiming.sol`; los scripts y el asistente de despliegue los leen del Governor desplegado.

El poder de voto se lee al final del segundo del snapshot. Los tokens prestados y devueltos dentro de ese segundo no suman votos.

Las comunidades desplegadas antes de SHI-347 cuentan bloques (`mode=blocknumber&from=default`) y no pueden cambiarlo: un token en uso mezclaría números de bloque y marcas de tiempo en su historial. Su gobernanza solo puede ajustar las duraciones, en bloques, con los setters de abajo. El Manager no muestra fechas de votación para ellas.

### Cambiar los Ajustes del Governor

Los ajustes se cambian con los setters propios de OpenZeppelin del Governor, que son `onlyGovernance`: solo los puede llamar el timelock tras una propuesta aprobada.

```solidity
setVotingDelay(uint48 newVotingDelay)      // segundos
setVotingPeriod(uint32 newVotingPeriod)    // segundos
setProposalThreshold(uint256 newProposalThreshold)
updateQuorumNumerator(uint256 newQuorumNumerator)   // las comunidades desplegadas con el quórum anterior de 4% pasan a 51% de este modo
```

### Estado Multi-Opción

```solidity
uint256 public constant MAX_OPTIONS = 10;
mapping(uint256 => MultiChoice) private _multi;  // paquetes, hash, totales, ganador congelado
```

Vistas: `isMultiChoice`, `numOptionsOf`, `optionsHashOf`, `multiChoiceOption`, `getMultiChoiceTotals`, `getVoterMultiChoiceWeights`, `getWinningOption`.
Eventos: `MultiChoiceProposalCreated`, `MultiChoiceOptionsCommitted`, `MultiChoiceVoteCast`, `MultiChoiceWinnerSelected`.

## 🛡️ Características de Seguridad

### Control de Acceso

La votación multi-opción no tiene setter privilegiado: no hay dirección de contador que cambiar. Los ajustes del Governor (`setVotingDelay`, `setVotingPeriod`, `setProposalThreshold`, `updateQuorumNumerator`) son solo de gobernanza mediante el timelock.

### Validación de Entradas

- `proposeMultiChoice` requiere de 2 a 10 opciones con paquetes alineados y no vacíos, sin destinos cero y sin llamadas dirigidas al propio Governor.
- `castVoteMultiChoice` requiere una propuesta activa, poder de voto distinto de cero en el snapshot y pesos que sumen exactamente 1e18.

### Seguridad Heredada

- **Votación basada en snapshots**: Previene la manipulación de votos después de crear la propuesta
- **Ejecución con timelock**: Los retrasos aportan seguridad frente a propuestas maliciosas
- **Patrones probados de OpenZeppelin**: Construido sobre infraestructura de gobernanza muy probada
- **Manejo de errores personalizados**: Mensajes de error claros para depuración y experiencia de usuario (por ejemplo `WrongVotingMode`, `NoMultiChoiceWinner`, `InvalidWeightsSum`, `MultiChoiceAlreadyVoted`)

## 📊 Integración Frontend

### Getters Esenciales

```solidity
// Comprobar si la propuesta soporta multi-opción
function isMultiChoice(uint256 proposalId) external view returns (bool)
function numOptionsOf(uint256 proposalId) external view returns (uint8)

// Obtener resultados de votación
function getMultiChoiceTotals(uint256 proposalId) external view returns (uint256[] memory)
function getVoterMultiChoiceWeights(uint256 proposalId, address voter) external view returns (uint256[] memory)
```

### Seguimiento de Eventos

```solidity
event MultiChoiceProposalCreated(uint256 indexed proposalId, address indexed proposer, uint8 numOptions, string description);
event MultiChoiceOptionsCommitted(uint256 indexed proposalId, bytes32 indexed optionsHash, address[][] targets, uint256[][] values, bytes[][] calldatas);
event MultiChoiceVoteCast(uint256 indexed proposalId, address indexed voter, uint256[] weights, uint256 totalWeight, string reason);
event MultiChoiceWinnerSelected(uint256 indexed proposalId, uint256 winnerIndex, uint256 winnerWeight);
```

### Patrones de Acceso a Datos

- **Descubrimiento de propuestas**: Usar `isMultiChoice()` para decidir cómo renderizar la interfaz
- **Recuento de votos**: `getMultiChoiceTotals()` ofrece resultados en tiempo real por opción
- **Historial del usuario**: `getVoterMultiChoiceWeights()` muestra cómo votó cada usuario
- **Registros de eventos**: Eventos estándar del Governor más eventos específicos multi-opción para una auditoría completa

## 🔗 Arquitectura de Integración

### Conteo Multi-Opción

El conteo es interno a `ShiftGovernor` (`_countVote`, `_quorumReached` y `_voteSucceeded` se sobrescriben para las propuestas multi-opción). No se despliega un contador aparte y `CommunityRegistry.countingMultiChoice` queda en cero.

### Integración con MembershipToken

```solidity
// El poder de voto es el poder ERC20Votes delegado en el snapshot de la propuesta
// (GovernorVotes._getVotes -> token.getPastVotes(account, timepoint))
function getVotes(address account, uint256 timepoint) public view returns (uint256);
```

### Integración con Timelock

```solidity
// Toda ejecución de gobernanza pasa por el timelock
function _executor() internal view override returns (address) {
    return super._executor(); // Devuelve la dirección del timelock
}
```

**Separación Limpia**: Cada contrato tiene responsabilidades acotadas:

- **ShiftGovernor**: Ciclo de vida de propuestas y compatibilidad con OpenZeppelin
- **MembershipToken**: Distribución del poder de voto basada en méritos
- **TimelockController**: Ejecución segura con retrasos

## 📝 Ejemplos de Uso

### Propuesta Binaria (Tradicional)

```solidity
// La comunidad crea una propuesta simple de sí/no; el timelock ejecuta la llamada si se aprueba
uint256 proposalId = propose(
    [targetContract],            // destino al que llamará el timelock
    [0],                         // valor en ETH
    [encodedCall],               // calldata
    "Ajustar una configuración de la comunidad" // descripción
);

// Los miembros votan normalmente
castVote(proposalId, 1); // A favor
```

### Propuesta Multi-Opción (Innovación)

```solidity
// Un paquete de acciones completo por opción (aquí: 2 opciones)
address[][] memory targets = new address[][](2);
uint256[][] memory values = new uint256[][](2);
bytes[][] memory calldatas = new bytes[][](2);
// ... completar el paquete 0 (p. ej. pagar la funcionalidad completa) y el paquete 1 (p. ej. pagar el MVP) ...

uint256 multiId = proposeMultiChoice(
    targets, values, calldatas,
    "Asignar presupuesto de desarrollo: Opción A=Funcionalidad completa, Opción B=MVP"
);

// Los miembros distribuyen su poder de voto
uint256[] memory weights = new uint256[](2);
weights[0] = 0.7e18;  // 70% prefiere la funcionalidad completa
weights[1] = 0.3e18;  // 30% prefiere el MVP

castVoteMultiChoice(multiId, weights, "Prefiero el enfoque ambicioso con una alternativa");
```

**Listo para Producción**: ShiftGovernor ofrece funcionalidad de gobernanza multi-opción esencial con patrones de seguridad probados de OpenZeppelin, permitiendo a las comunidades tomar decisiones matizadas manteniendo la legitimidad democrática y la seguridad de ejecución.

---

_Esta documentación refleja la implementación real y no capacidades teóricas, para que los desarrolladores puedan construir aplicaciones de gobernanza fiables sobre la infraestructura Shift DeSoc lista para producción._
