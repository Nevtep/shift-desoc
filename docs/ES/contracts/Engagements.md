# Contrato Engagements (Compromisos)

> **Verificación de compromisos de trabajo únicos con votación de jurados M-de-N**

El contrato Engagements maneja envíos de trabajo para tareas puntuales que requieren verificación antes de recompensar con tokens de gobernanza, pagos y credenciales de reputación.

---

## Resumen

| Propiedad | Valor |
|-----------|-------|
| **Capa** | Verificación (Capa 3) |
| **Tipo** | Contrato Gestor |
| **Hereda** | AccessControlUpgradeable, ReentrancyGuardUpgradeable |
| **Dependencias** | ValuableActionRegistry, VerifierManager, MembershipToken, CommunityToken |

---

## Propósito

Engagements (Compromisos) implementa el flujo central de verificación de trabajo:

1. Trabajador envía evidencia de trabajo completado
2. Sistema selecciona panel de verificadores M-de-N
3. Verificadores votan aprobar/rechazar
4. Si aprobado: acuña SBT, MembershipTokens y CommunityTokens
5. Si rechazado: trabajador puede apelar

---

## Arquitectura

### Diagrama de Componentes

```
┌─────────────────────────────────────────────────────────────────────┐
│                        Engagements                                   │
├─────────────────────────────────────────────────────────────────────┤
│  Estado:                                                            │
│  • engagements: mapping(engagementId → EngagementData)             │
│  • verifierVotes: mapping(engagementId → mapping(verifier → Vote)) │
│  • workerCooldowns: mapping(worker → mapping(typeId → timestamp))  │
├─────────────────────────────────────────────────────────────────────┤
│  Funciones Públicas:                                                │
│  • submit(typeId, evidenceCID) → engagementId                      │
│  • verify(engagementId, approve)                                    │
│  • submitAppeal(engagementId, reason)                               │
│  • finalizeEngagement(engagementId)                                 │
├─────────────────────────────────────────────────────────────────────┤
│  Dependencias:                                                      │
│  • ValuableActionRegistry: definiciones y parámetros de acciones   │
│  • VerifierManager: selección de panel y seguimiento               │
│  • MembershipToken: acuñación al aprobar                           │
│  • CommunityToken: pago al aprobar                                  │
│  • ValuableActionSBT: credencial de reputación                     │
└─────────────────────────────────────────────────────────────────────┘
```

### Estructuras de Datos

```solidity
struct EngagementData {
    uint256 id;
    uint256 communityId;
    uint256 actionTypeId;         // Referencia a ValuableAction
    address worker;
    string evidenceCID;           // IPFS hash de evidencia
    EngagementStatus status;
    uint64 submittedAt;
    uint64 verifyDeadline;
    uint8 approvalsCount;
    uint8 rejectionsCount;
    uint8 panelSize;              // N total de verificadores
    uint8 requiredApprovals;      // M mínimo para aprobar
    bool appealed;
    string appealReason;
}

enum EngagementStatus {
    PENDING,      // Esperando verificación
    APPROVED,     // M aprobaciones alcanzadas
    REJECTED,     // Mayoría rechazó
    EXPIRED,      // Deadline pasó sin quórum
    APPEALED,     // Trabajador apeló
    FINALIZED     // Recompensas distribuidas
}

struct Vote {
    bool hasVoted;
    bool approved;
    uint64 timestamp;
    string reasonCID;    // Opcional
}
```

---

## Flujos de Trabajo

### Flujo 1: Envío de Compromiso

```solidity
function submit(
    uint256 communityId,
    uint256 actionTypeId,
    string calldata evidenceCID
) external nonReentrant returns (uint256 engagementId) {
    // 1. Validar acción existe y está activa
    ValuableAction memory va = registry.getAction(communityId, actionTypeId);
    require(va.active, "Action not active");
    
    // 2. Verificar cooldown del trabajador
    require(
        block.timestamp >= workerCooldowns[msg.sender][actionTypeId] + va.cooldownPeriod,
        "Cooldown active"
    );
    
    // 3. Verificar límite de compromisos concurrentes
    require(
        getActiveEngagements(msg.sender) < va.maxConcurrent,
        "Too many active engagements"
    );
    
    // 4. Crear compromiso
    engagementId = _createEngagement(communityId, actionTypeId, msg.sender, evidenceCID, va);
    
    // 5. Solicitar panel de verificadores
    address[] memory panel = verifierManager.selectPanel(communityId, va.panelSize);
    _assignPanel(engagementId, panel);
    
    // 6. Actualizar cooldown
    workerCooldowns[msg.sender][actionTypeId] = block.timestamp;
    
    emit EngagementSubmitted(engagementId, communityId, actionTypeId, msg.sender, evidenceCID);
}
```

### Flujo 2: Verificación

```solidity
function verify(
    uint256 engagementId,
    bool approve,
    string calldata reasonCID
) external nonReentrant {
    EngagementData storage eng = engagements[engagementId];
    
    // 1. Validar estado y deadline
    require(eng.status == EngagementStatus.PENDING, "Not pending");
    require(block.timestamp <= eng.verifyDeadline, "Verification expired");
    
    // 2. Validar verificador está en panel
    require(verifierManager.isInPanel(engagementId, msg.sender), "Not in panel");
    
    // 3. Validar no ha votado
    require(!verifierVotes[engagementId][msg.sender].hasVoted, "Already voted");
    
    // 4. Registrar voto
    verifierVotes[engagementId][msg.sender] = Vote({
        hasVoted: true,
        approved: approve,
        timestamp: uint64(block.timestamp),
        reasonCID: reasonCID
    });
    
    // 5. Actualizar contadores
    if (approve) {
        eng.approvalsCount++;
    } else {
        eng.rejectionsCount++;
    }
    
    // 6. Verificar si se alcanzó umbral
    if (eng.approvalsCount >= eng.requiredApprovals) {
        eng.status = EngagementStatus.APPROVED;
        emit EngagementApproved(engagementId);
    } else if (eng.rejectionsCount > (eng.panelSize - eng.requiredApprovals)) {
        eng.status = EngagementStatus.REJECTED;
        emit EngagementRejected(engagementId);
    }
    
    emit VerifierVoted(engagementId, msg.sender, approve, reasonCID);
}
```

### Flujo 3: Finalización

```solidity
function finalizeEngagement(uint256 engagementId) external nonReentrant {
    EngagementData storage eng = engagements[engagementId];
    
    require(
        eng.status == EngagementStatus.APPROVED || 
        eng.status == EngagementStatus.REJECTED,
        "Not ready to finalize"
    );
    require(eng.status != EngagementStatus.FINALIZED, "Already finalized");
    
    if (eng.status == EngagementStatus.APPROVED) {
        _distributeRewards(eng);
    }
    
    eng.status = EngagementStatus.FINALIZED;
    emit EngagementFinalized(engagementId, eng.status);
}

function _distributeRewards(EngagementData memory eng) internal {
    ValuableAction memory va = registry.getAction(eng.communityId, eng.actionTypeId);
    
    // 1. Acuñar MembershipToken (poder de gobernanza)
    membershipToken.mint(eng.worker, va.membershipTokenReward, "engagement-approved");
    
    // 2. Transferir CommunityToken (pago)
    if (va.communityTokenReward > 0) {
        communityToken.transfer(eng.worker, va.communityTokenReward);
    }
    
    // 3. Acuñar SBT WORK (reputación)
    registry.issueEngagement(
        eng.communityId,
        eng.worker,
        TokenKind.WORK,
        eng.actionTypeId,
        _buildMetadata(eng)
    );
    
    emit RewardsDistributed(eng.id, eng.worker, va.membershipTokenReward, va.communityTokenReward);
}
```

### Flujo 4: Apelación

```solidity
function submitAppeal(
    uint256 engagementId,
    string calldata appealReasonCID
) external nonReentrant {
    EngagementData storage eng = engagements[engagementId];
    
    // Solo trabajador puede apelar
    require(msg.sender == eng.worker, "Only worker can appeal");
    
    // Solo compromisos rechazados pueden apelarse
    require(eng.status == EngagementStatus.REJECTED, "Can only appeal rejected");
    
    // Solo una apelación permitida
    require(!eng.appealed, "Already appealed");
    
    // Verificar ventana de apelación
    ValuableAction memory va = registry.getAction(eng.communityId, eng.actionTypeId);
    require(
        block.timestamp <= eng.verifyDeadline + va.appealWindow,
        "Appeal window closed"
    );
    
    eng.appealed = true;
    eng.appealReason = appealReasonCID;
    eng.status = EngagementStatus.APPEALED;
    
    // Seleccionar nuevo panel (excluyendo verificadores originales)
    address[] memory appealPanel = verifierManager.selectAppealPanel(
        eng.communityId,
        va.panelSize,
        _getOriginalPanel(engagementId)
    );
    _assignAppealPanel(engagementId, appealPanel);
    
    emit AppealSubmitted(engagementId, appealReasonCID);
}
```

---

## Modelo de Privacidad

### Doble Capa

El sistema implementa privacidad de doble capa para votos de verificadores:

```solidity
// PÚBLICO: Solo agregados
function getEngagementStatus(uint256 engagementId) external view returns (
    EngagementStatus status,
    uint8 approvalsCount,
    uint8 rejectionsCount,
    uint8 panelSize
);

// INTERNO: Votos individuales (solo para verificadores del panel)
function getVerifierVote(uint256 engagementId, address verifier) 
    external view 
    onlyPanelMember(engagementId)
    returns (Vote memory);
```

**Propósito**:
- Previene presión social sobre verificadores
- Mantiene transparencia de resultados
- Permite auditoría por partes relevantes

---

## Integración con VPS

### Selección de Panel

**Semilla comprometida (SHI-190).** `submit` no sortea el jurado: guarda `jurySeedBlock = block.number + JUROR_SEED_DELAY` (2) y emite `JurySeedCommitted`. Cuando `block.number > jurySeedBlock`, cualquiera llama a `selectJurors(engagementId)`: la semilla es `keccak256(blockhash(jurySeedBlock), engagementId, communityId)`, el participante queda excluido y la ventana de verificación (`verifyDeadline`) arranca en ese momento. Ni el participante ni quien ejecuta el sorteo pueden predecir ni reintentar un jurado conveniente. Si el hash del bloque ya no está disponible (más de 256 bloques), la llamada re-arma el compromiso. Confianza residual: el secuenciador de la L2.

```solidity
// Engagements solicita panel de VerifierManager
address[] memory panel = verifierManager.selectPanel(
    communityId,
    panelSize
);

// VerifierManager usa pesos de VerifierPowerToken1155
// No hay staking o bonding - solo poder otorgado por gobernanza
```

### Reporte de Fraude

```solidity
// Si se detecta comportamiento fraudulento
function reportFraud(
    uint256 engagementId,
    address verifier,
    string calldata evidenceCID
) external onlyRole(MODERATOR_ROLE) {
    verifierManager.reportFraud(verifier, engagementId, evidenceCID);
    // VerifierManager notifica a VerifierElection para acción de gobernanza
}
```

---

## Eventos

```solidity
event EngagementSubmitted(
    uint256 indexed engagementId,
    uint256 indexed communityId,
    uint256 indexed actionTypeId,
    address worker,
    string evidenceCID
);

event VerifierVoted(
    uint256 indexed engagementId,
    address indexed verifier,
    bool approved,
    string reasonCID
);

event EngagementApproved(uint256 indexed engagementId);

event EngagementRejected(uint256 indexed engagementId);

event EngagementFinalized(
    uint256 indexed engagementId,
    EngagementStatus status
);

event RewardsDistributed(
    uint256 indexed engagementId,
    address indexed worker,
    uint256 membershipTokenAmount,
    uint256 communityTokenAmount
);

event AppealSubmitted(
    uint256 indexed engagementId,
    string appealReasonCID
);
```

---

## Parámetros de Configuración

Leídos desde `ValuableActionRegistry`:

| Parámetro | Descripción | Ejemplo |
|-----------|-------------|---------|
| `panelSize` | Tamaño total del panel (N) | 5 |
| `jurorsMin` | Aprobaciones mínimas (M) | 3 |
| `verifyWindow` | Tiempo para verificar | 72 horas |
| `cooldownPeriod` | Tiempo entre compromisos | 24 horas |
| `maxConcurrent` | Compromisos activos máximos | 3 |
| `appealWindow` | Tiempo para apelar | 48 horas |
| `membershipTokenReward` | Tokens de gobernanza | 100 |
| `communityTokenReward` | Pago en CommunityToken | 50 |

---

## Control de Acceso

| Rol | Permisos |
|-----|----------|
| `WORKER` | Enviar compromisos, apelar rechazos |
| `VERIFIER` | Votar en compromisos asignados |
| `MODERATOR` | Reportar fraude, forzar expiración |
| `GOVERNANCE` | Actualizar parámetros via timelock |

---

## Seguridad

### Protecciones Implementadas

| Vector | Mitigación |
|--------|------------|
| Spam de envíos | Cooldowns + límites concurrentes |
| Colusión de verificadores | Selección aleatoria ponderada |
| Manipulación de votos | Snapshots + no cambio post-voto |
| Reentrancia | ReentrancyGuard en todas las funciones |
| Votos duplicados | Mapping hasVoted por verificador |

### Invariantes

1. Un compromiso solo puede ser finalizado una vez
2. Un verificador solo puede votar una vez por compromiso
3. Apelaciones solo permiten un intento
4. Recompensas solo se distribuyen al aprobar
5. Panel debe completarse antes de expiración

---

## Relación con Otros Contratos

```
Engagements
    ├── ValuableActionRegistry (definiciones de acciones)
    ├── VerifierManager (selección de panel)
    │   └── VerifierPowerToken1155 (pesos de poder)
    ├── MembershipToken (acuñación al aprobar)
    ├── CommunityToken (pago al aprobar)
    └── ValuableActionSBT (credencial de reputación)
```

---

## Diferencias con Posiciones

| Aspecto | Engagements (Compromisos) | Positions (Posiciones) |
|---------|---------------------------|------------------------|
| Duración | Tarea única | Rol continuo |
| Verificación | Panel M-de-N | Verificador designado |
| Salario | Pago único al aprobar | Participación en ingresos |
| SBT | WORK (inmediato) | POSITION → ROLE (al cerrar) |
| Apelación | Sí (panel nuevo) | Via gobernanza |

## Resolución de apelaciones (SHI-131)

- **Quién/cuándo**: solo el participante, una vez por compromiso, sobre un compromiso `Rejected` (incluido el rechazado por `resolveExpired`), dentro de `APPEAL_WINDOW` (7 días desde `resolvedAt`).
- **Panel**: `submitAppeal` compromete un bloque semilla (como en SHI-190); `selectAppealJurors(appealId)` (sin permisos) sortea un **panel nuevo** del `panelSize` de la acción vía `VerifierManager.selectJurorsExcluding`, excluyendo al participante y a todos los jurados originales. Quórum = `jurorsMin`; ventana de votación = `verifyWindow`, desde el sorteo. Emite `AppealJurorsAssigned`.
- **Votos**: `voteAppeal(appealId, approve)` (solo jurados de la apelación, un voto cada uno, `AppealVoted`). `jurorsMin` aprobaciones resuelven como `Approved`; `panel - jurorsMin + 1` rechazos como `Rejected`. `resolveExpiredAppeal` cierra como `Rejected` una apelación vencida.
- **Resultado**: si gana, el compromiso pasa de `Rejected` a `Approved` con los mismos efectos que una aprobación normal (recompensa de membresía, cooldown, SBT) y se emiten `EngagementResolved(Approved)` y `AppealResolved`. Si pierde, es final. No hay doble resolución.
- **Jurados originales**: no hay reporte de fraude automático al revertirse el veredicto; los votos y `AppealResolved` son la evidencia para revisión de gobernanza.
- **Cableado**: el selector `selectJurorsExcluding(uint256,uint256,uint256,bool,address[])` debe tener `VERIFIER_MANAGER_CALLER_ROLE`.

## Timeout de verificación y no participación (SHI-133)

- **No participación** = jurado asignado que no votó antes de `verifyDeadline`. Cuando `resolveExpired` cierra un compromiso, cada jurado silencioso suma a `nonParticipationCount[juror]` y se emite `JurorsNonParticipation` (el indexer lo proyecta como decisión `NO_VOTE`). Las resoluciones por quórum no registran a nadie. Es visibilidad para la revisión de gobernanza; no hay penalización automática.
- **Aprobaciones parciales al vencer** quedan en el registro pero no cambian el resultado: sin quórum el compromiso queda `Rejected` y el participante puede apelar (SHI-131).
- **`assignJurors` eliminado**: no tenía llamadores y un panel menor que `jurorsMin` rompía `verify`. El panel solo se fija con `selectJurors`.

## Efectos de la revocación (SHI-54)

`revoke(engagementId)` (solo gobernanza) ahora tiene comportamiento explícito:

- Solo se puede revocar un compromiso `Approved` y resuelto de una acción `revocable` (si no, revierte). La revocación es terminal.
- El estado pasa a `Revoked`; el SBT del compromiso sigue siendo soulbound pero se **cierra** (`setEndedAt`). Si el cierre falla, la revocación igual se aplica y `sbtClosed` es false.
- El cooldown fijado al aprobar se **mantiene**; los contadores de compromisos activos no se tocan.
- Los tokens de membresía ya emitidos **no** se recuperan automáticamente; `EngagementRevocationEffects` informa el monto para que gobernanza decida un `emergencyBurn` aparte.
