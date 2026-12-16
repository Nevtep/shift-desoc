# Contrato Engagements

El contrato Engagements es el corazón del sistema de verificación de trabajo de Shift DeSoc. Gestiona el ciclo de vida completo de los compromisos de tipo puntual (one-shot), desde el envío inicial, pasando por la verificación M-de-N por jurados, hasta la resolución final y las apelaciones. Este contrato orquesta la interacción entre participantes, verificadores y el ecosistema en general.

## 🎯 Propósito y rol

El contrato Engagements funciona como el **motor central de verificación** para el trabajo puntual que:

- Recibe y valida los compromisos enviados por los miembros de la comunidad
- Se coordina con VerifierManager para la selección M-de-N de jurados desde el roster de verificadores (VerifierPowerToken1155)
- Gestiona el proceso de votación (conteos agregados públicos, votos por jurado registrados y emitidos en `EngagementVerified`)
- Gestiona las apelaciones de compromisos rechazados con un panel de jurados nuevo
- Acuña el SBT tipado del compromiso y la recompensa de MembershipToken de la acción al aprobarse, y permite a los jurados reclamar un crédito de verificación por los resultados en los que acertaron

Piénsalo como un **jurado para el trabajo**: los miembros de la comunidad envían evidencia, y los verificadores elegidos del roster de la comunidad la evalúan y votan. Los jurados y las apelaciones de los compromisos tratan únicamente de la verificación de trabajo: las disputas de comercio entre un comprador y la comunidad no son juzgadas por estos jurados (ver la documentación de disputas de comercio).

> **Nota**: Engagements gestiona únicamente la verificación de trabajo puntual. Para credenciales, usa CredentialManager. Para posiciones continuas, usa PositionManager.

## 🏗️ Arquitectura central

### Tipos de compromiso (mediante EngagementSubtype)

El sistema admite tres subtipos de compromiso:

```solidity
enum EngagementSubtype {
    WORK,        // Tarea puntual completada (recompensas, entregables)
    ROLE,        // Rol pasado certificado (se acuña cuando una Position se cierra con SUCCESS)
    CREDENTIAL   // Finalización de curso/formación (gestionado por CredentialManager)
}
```

### Visibilidad de los votos

Cada compromiso mantiene contadores agregados públicos y registros por jurado:

```solidity
uint32 approvalsCount;      // Total de aprobaciones
uint32 rejectionsCount;     // Total de rechazos
mapping(address => bool) hasVoted;  // Si el jurado participó (se lee con hasJurorVoted)
mapping(address => bool) votes;     // Decisiones individuales (true=aprobar, false=rechazar)
```

Los votos individuales **no son secretos**: cada voto se emite en `EngagementVerified(engagementId, verifier, approve)` (y `AppealVoted` en las apelaciones), de modo que los indexadores y el Manager pueden mostrar quién votó qué. El mapping `votes` en sí es interno, y `hasJurorVoted(engagementId, juror)` expone la participación on-chain. Esto es lo que permite medir la precisión de los verificadores frente al resultado final (ver Créditos de verificación y sanciones).

### Estados del ciclo de vida del compromiso

```solidity
enum EngagementStatus {
    Pending,     // Enviado, en espera de verificación
    Approved,    // Verificado y aceptado
    Rejected,    // Verificado y denegado
    Revoked      // Anulación por gobernanza (para tipos revocables)
}
```

El remitente se almacena como `participant`.

## ⚙️ Funciones clave y lógica

### Envío de compromisos

#### `submit(uint256 typeId, string calldata evidenceCID)`

**Propósito**: Los participantes envían evidencia del trabajo completado para su verificación.

**Proceso detallado**:

1. **Fase de validación**:

   ```solidity
   // Asegurar que se proporciona evidencia
   if (bytes(evidenceCID).length == 0) revert InvalidInput("Evidence CID cannot be empty");

   // Comprobar que el tipo de acción existe, está activo y pertenece a esta comunidad
   Types.ValuableAction memory action = actionRegistry.getValuableAction(typeId);
   if (!actionRegistry.isValuableActionActive(typeId)) {
       revert InvalidInput("Action type is not active");
   }
   if (actionRegistry.communityByActionId(typeId) != communityId) {
       revert InvalidInput("Action type community mismatch");
   }

   // Comprobar que el participante no está en enfriamiento (se establece solo tras una aprobación)
   uint64 nextAllowed = participantCooldowns[msg.sender][typeId];
   if (block.timestamp < nextAllowed) revert InvalidInput("Participant is in cooldown period");

   // Comprobar el máximo de compromisos concurrentes para este tipo de acción
   uint256 currentConcurrent = activeEngagementCounts[msg.sender][typeId];
   if (currentConcurrent >= action.maxConcurrent) {
       revert InvalidInput("Too many concurrent engagements for this action type");
   }
   ```

2. **Creación del compromiso**:

   ```solidity
   engagementId = ++lastEngagementId;
   engagement.typeId = typeId;
   engagement.participant = msg.sender;
   engagement.evidenceCID = evidenceCID;
   engagement.status = Types.EngagementStatus.Pending;
   engagement.verifyDeadline = uint64(block.timestamp + action.verifyWindow);
   ```

   Cualquiera puede enviar; no existe una compuerta de fundador ni de moderador para el envío.

3. **Bloque semilla comprometido** (SHI-190): `submit` no sortea el jurado. Almacena `jurySeedBlock = block.number + JUROR_SEED_DELAY` (2) y emite `JurySeedCommitted(engagementId, seedBlock)`. El compromiso permanece en `Pending` sin jurados.

4. **Sorteo del jurado** (`selectJurors(engagementId)`, sin permisos): una vez que `block.number > jurySeedBlock`, cualquiera puede llamarla. La semilla es `keccak256(blockhash(jurySeedBlock), engagementId, communityId)` y se pasa a `VerifierManager.selectJurors`, que excluye al participante y aplica la ponderación de la comunidad. La ventana de verificación (`verifyDeadline`) se reinicia en este momento y se emite `JurorsAssigned`.

   - El remitente no puede conocer `blockhash(jurySeedBlock)` al enviar, y quien llama a `selectJurors` no puede cambiarlo, por lo que nadie puede predecir ni reintentar hasta obtener un jurado conveniente.
   - Si el bloque semilla tiene más de 256 bloques de antigüedad, su hash no está disponible; la llamada vuelve a armar el compromiso (nuevo `JurySeedCommitted`) en lugar de sortear.
   - Confianza residual: el secuenciador/proponente L2 que produce el bloque semilla. Un VRF la eliminaría con un costo por solicitud; el esquema de comprometer sobre un bloque futuro cuesta una transacción adicional y ninguna dependencia externa.

### Proceso de verificación

#### `verify(uint256 engagementId, bool approve)`

**Propósito**: Los jurados asignados evalúan la evidencia y emiten sus votos.

**Reglas**: solo un jurado asignado (nunca el participante), una vez cada uno, antes de `verifyDeadline`, y solo mientras el compromiso no esté resuelto. El quórum proviene de la acción: `jurorsMin` aprobaciones lo aprueban; `panelSize - jurorsMin + 1` rechazos lo rechazan.

```solidity
uint32 requiredApprovals = action.jurorsMin;
uint32 requiredRejections = uint32(engagement.jurors.length) - requiredApprovals + 1;
if (engagement.approvalsCount >= requiredApprovals) {
    _resolveEngagement(engagementId, Types.EngagementStatus.Approved);
} else if (engagement.rejectionsCount >= requiredRejections) {
    _resolveEngagement(engagementId, Types.EngagementStatus.Rejected);
}
```

`resolveExpired(engagementId)` (sin permisos) rechaza un compromiso pendiente cuyo plazo ha vencido y registra a los jurados silenciosos (ver Tiempo de verificación y no participación).

### Resolución del compromiso

#### `_resolveEngagement(uint256 engagementId, Types.EngagementStatus status)`

**Propósito**: Finaliza la decisión sobre el compromiso.

**Proceso de resolución**:

1. **Actualización de estado**: marcar el compromiso como resuelto, almacenar `resolvedAt`
2. **Efectos de la aprobación** (`_applyApprovalEffects`, compartido con una apelación exitosa):

   ```solidity
   // Enfriamiento solo tras la aprobación, según la configuración de la ValuableAction
   if (valuableAction.cooldownPeriod > 0) {
       participantCooldowns[participant][typeId] = uint64(block.timestamp + valuableAction.cooldownPeriod);
   }

   // Recompensa de MembershipToken (peso de gobernanza). El rechazo por tope de tenencia nunca bloquea la resolución:
   // en su lugar emite MembershipRewardSkipped.
   try MembershipTokenERC20Votes(membershipToken).mint(participant, membershipTokenReward, reason) {} catch {}

   // SBT tipado a través del registro (el tipo se deriva de la categoría de la acción)
   engagementSbtId[engagementId] = actionRegistry.issueVerifiedEngagement(participant, subtype, bytes32(typeId), metadata);
   ```

3. **Limpieza**: eliminar de la lista de pendientes, liberar el contador de concurrencia del participante, emitir `EngagementResolved`.

El rechazo no activa ningún enfriamiento. El interruptor de pausa del registro (`issuancePaused`) también cubre los compromisos verificados, porque la acuñación pasa por `issueVerifiedEngagement`.

## 🔄 Sistema de apelaciones

### Envío de la apelación

#### `submitAppeal(uint256 engagementId, string calldata reason)`

**Propósito**: Permite al participante impugnar un compromiso rechazado.

**Reglas**: solo el participante, el compromiso debe estar `Rejected`, motivo no vacío, una apelación por compromiso, dentro de `APPEAL_WINDOW` (7 días desde `resolvedAt`). Todo rechazo puede apelarse; no existe un interruptor de revocabilidad por acción. Los detalles están en "Resolución de la apelación" más abajo.

### Resolución de la apelación

Las apelaciones usan la misma votación M-de-N con un panel de jurados nuevo que excluye al participante y a todos los jurados originales, y el resultado es definitivo (no hay apelaciones de apelaciones). Ver "Resolución de la apelación (SHI-131)" más abajo.

## 🛡️ Seguridad y características antiabuso

### Sistema de enfriamiento

```solidity
mapping(address => mapping(uint256 => uint64)) public participantCooldowns;
```

**Propósito**: Previene envíos de spam y asegura calidad por encima de cantidad.

**Mecanismo**: Después de que un compromiso es **aprobado** (incluso por una apelación exitosa), el participante debe esperar el `cooldownPeriod` de la acción antes de enviar otro compromiso del mismo tipo. Un rechazo no inicia un enfriamiento, por lo que un participante rechazado puede reenviar o apelar.

### Cumplimiento de plazos

```solidity
if (block.timestamp > engagement.verifyDeadline)
    revert InvalidInput("Verification deadline passed");
```

**Propósito**: Evita que se acumulen compromisos obsoletos y asegura una resolución oportuna.

### Control de acceso

- **Verificación por jurados**: Solo los jurados asignados pueden votar en compromisos específicos
- **Autenticación del participante**: Solo el remitente del compromiso puede apelar
- **Anulación por gobernanza**: `revoke` restringido (`ADMIN` de AccessManager) para compromisos aprobados de tipos de acción revocables

## 📊 Arquitectura de datos y almacenamiento

### Indexación eficiente

```solidity
mapping(uint256 => uint256[]) public engagementsByParticipant; // indexado por uint256(uint160(participant))
mapping(uint256 => uint256[]) public pendingEngagements;       // typeId => ids pendientes
```

### Arquitectura orientada a eventos

Todos los cambios de estado importantes emiten eventos para:

- Actualizaciones de la interfaz en tiempo real
- Análisis y monitoreo
- Integración con sistemas externos
- Mantenimiento de la pista de auditoría

## 🔍 Puntos de integración

### Integración con VerifierManager

```solidity
// Sorteo del jurado (selectJurors sin permisos en Engagements; se excluye al participante)
IVerifierManager(verifierManager).selectJurors(engagementId, panelSize, seed, false, participant)
// Panel de apelación
IVerifierManager(verifierManager).selectJurorsExcluding(2**128 + appealId, panelSize, seed, false, excluded)
// Reporte de voto incorrecto una vez que el resultado es definitivo
IVerifierManager(verifierManager).reportFraud(selectionId, offenders, evidenceCID)
```

No existe un callback de actualización de desempeño. Que la selección sea ponderada o no lo decide el parámetro de comunidad `USE_VPT_WEIGHTING`.

### Integración con ValuableActionRegistry

- Obtiene los parámetros de verificación (`panelSize`, `jurorsMin`, `verifyWindow`, `cooldownPeriod`, `maxConcurrent`, `revocable`); `evidenceSpecCID` no se lee on-chain
- Valida que el tipo de acción esté activo y correctamente configurado
- Recupera los parámetros de recompensa (`membershipTokenReward`; el campo `communityTokenReward` se almacena pero no se consume aquí)
- Emite SBT de Engagement mediante `issueVerifiedEngagement()` (la ruta exclusiva de Engagements)

### Integraciones actuales

- **ValuableActionSBT**: Tokens tipados soulbound acuñados a través del registro en los compromisos aprobados
- **MembershipTokenERC20Votes**: Acuña tokens de gobernanza según las recompensas de ValuableAction
- **VerifierManager**: Selección de jurados desde el roster de verificadores y reportes de voto incorrecto
- **ValuableActionRegistry**: Coordina la emisión de SBT con el subtipo adecuado

### Contratos Manager relacionados

- **CredentialManager**: Gestiona los compromisos del subtipo CREDENTIAL (finalización de cursos)
- **PositionManager**: Gestiona el subtipo ROLE (se acuña cuando las posiciones se cierran con éxito)
- **InvestmentCohortManager**: Gestiona la emisión de SBT de inversión (separada de la verificación de trabajo)

## 📈 Modelo económico

### Incentivos para participantes

- **MembershipTokens**: peso de gobernanza proveniente del `membershipTokenReward` de la acción
- **SBT tipado**: registro soulbound del compromiso (tipo `CREDENTIAL` para una acción de categoría CREDENTIAL y `WORK` para cualquier otra categoría; Engagements nunca acuña tokens `ROLE`)
- **Gestión del enfriamiento**: equilibra calidad frente a cantidad por tipo de acción

> **Planificado ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279)):** la reputación acumulada del trabajador de compromisos (puntos WORK por comunidad) está especificada pero no implementada. Es un sistema independiente de los incentivos de los verificadores.

### Incentivos para verificadores

Ver "Créditos de verificación y sanciones": un jurado cuyo voto coincide con el resultado final puede reclamar un crédito de verificación, y los jurados que votaron contra el resultado final se reportan a la gobernanza sin ningún recorte automático.

> **Reputación de precisión del verificador:** la precisión acumulada (votos emitidos frente a coincidencias con el resultado final) no se almacena on-chain; el indexador la calcula y el Manager la muestra. Es independiente de la reputación del trabajador de engagements ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279)).

## 🎛️ Configuración y gobernanza

### Controles de gobernanza

Todas las funciones restringidas están protegidas por el AccessManager (`ADMIN`, es decir, gobernanza):

- `updateContracts(verifierManager, valuableActionSBT)` (la dirección cero mantiene el valor actual; `actionRegistry` y `communityId` son inmutables)
- `revoke(engagementId)` para compromisos aprobados de tipos de acción revocables
- `setVerificationAction(actionId)` para designar la ValuableAction que acredita a los verificadores (0 la desactiva)

Este contrato no tiene "ajustes de parámetros de emergencia"; los parámetros de verificación viven en cada ValuableAction y en ParamController.

---

El contrato Engagements representa el núcleo operativo del sistema de verificación de trabajo puntual de Shift DeSoc, e implementa votación M-de-N con apelaciones y consecuencias explícitas, decididas por la gobernanza, para la verificación incorrecta.

## Resolución de la apelación (SHI-131)

- **Quién/cuándo**: solo el participante, una vez por compromiso, para un compromiso `Rejected` (incluido uno rechazado por `resolveExpired`), dentro de `APPEAL_WINDOW` (7 días desde `resolvedAt`). Los compromisos Revoked/Approved/Pending no son apelables.
- **Panel**: `submitAppeal` compromete un bloque semilla como el jurado original (SHI-190); la función sin permisos `selectAppealJurors(appealId)` sortea un **panel nuevo** del `panelSize` de la acción mediante `VerifierManager.selectJurorsExcluding`, excluyendo al participante y a todos los jurados originales (almacenado bajo `2^128 + appealId` para que nunca colisione con los ids de compromisos). El quórum es el `jurorsMin` de la acción; la ventana de votación es el `verifyWindow` de la acción, que comienza en el sorteo. Emite `AppealJurorsAssigned`.
- **Votos**: `voteAppeal(appealId, approve)` (solo jurados asignados a la apelación, un voto cada uno, `AppealVoted`). `jurorsMin` aprobaciones resuelven la apelación como `Approved`; `panel - jurorsMin + 1` rechazos la resuelven como `Rejected`. `resolveExpiredAppeal` cierra como `Rejected` una apelación que superó su plazo.
- **Resultado**: una victoria mueve el compromiso de `Rejected -> Approved` con los mismos efectos que una aprobación normal (recompensa de membresía, enfriamiento, SBT tipado; `_applyApprovalEffects` compartido), emite `EngagementResolved(Approved)` y luego `AppealResolved(appealId, Approved)`. Una derrota es definitiva (`AppealResolved(.., Rejected)`). La doble resolución revierte.
- **Jurados originales**: el reporte de voto incorrecto ya no se hace en la primera resolución. Ocurre en `finalizeVerification` una vez que el resultado es definitivo, de modo que los jurados que tenían razón tras un veredicto revertido nunca son reportados (ver más abajo).
- **Cableado**: `selectJurorsExcluding(uint256,uint256,uint256,bool,address[])` debe concederse a `VERIFIER_MANAGER_CALLER_ROLE`; figura en `apps/web/lib/deploy/access-matrix.json`, que consumen los scripts de despliegue y el asistente.
- **Lectura**: `getAppeal(appealId)`, `appealOf(engagementId)`.

## Tiempo de verificación y no participación (SHI-133)

- **No participación** = un jurado asignado que nunca votó antes de `verifyDeadline`. Cuando `resolveExpired` cierra un compromiso, cada jurado silencioso recibe `nonParticipationCount[juror]++` y el compromiso emite `JurorsNonParticipation(engagementId, jurors)` (indexado como decisión `NO_VOTE`). Las resoluciones por quórum no registran a nadie: los jurados que no tuvieron oportunidad de votar no son penalizados. El registro es visibilidad para la revisión de la gobernanza; no hay penalización automática (el voto incorrecto se gestiona mediante `finalizeVerification`).
- **Aprobaciones parciales al vencimiento** se reflejan en el registro (`approvalsCount`/`rejectionsCount` en `EngagementResolved`) pero no en el resultado: sin quórum el compromiso queda `Rejected` y el participante puede apelar (SHI-131).
- **`assignJurors` eliminada**: no tenía llamadores y un panel reemplazado menor que `jurorsMin` provocaría un underflow en `verify`. El panel solo lo establece `selectJurors`, que hace cumplir `jurorsMin`.

## Efectos secundarios de la revocación (SHI-54)

`revoke(engagementId)` (restringido a `ADMIN` de AccessManager, es decir, gobernanza) tiene un comportamiento explícito:

- Solo puede revocarse un compromiso `Approved` y resuelto de un tipo de acción `revocable` (de lo contrario revierte; ya no falla en silencio sin hacer nada). La revocación es terminal.
- El estado pasa a `Revoked`; el SBT tipado del compromiso sigue siendo soulbound pero queda **cerrado** (`setEndedAt`) para que los consumidores puedan saber que ya no cuenta. Si el cierre falla, la revocación igualmente tiene éxito y `EngagementRevocationEffects.sbtClosed` es false.
- El enfriamiento establecido en la aprobación se **mantiene** (un compromiso revocado no puede explotarse de nuevo de inmediato); los contadores de compromisos activos se liberaron en la aprobación y no se tocan.
- Los tokens de membresía ya acuñados **no** se recuperan automáticamente (pueden haber sido delegados o gastados). `EngagementRevocationEffects(engagementId, participant, sbtTokenId, sbtClosed, membershipRewardIssued)` informa el monto para que la gobernanza pueda decidir un `MembershipToken.emergencyBurn` por separado.
- `engagementSbtId(engagementId)` expone el SBT acuñado en la aprobación.

## Créditos de verificación y sanciones (SHI-297, SHI-298)

- **`isFinal(engagementId)`**: true una vez que el resultado ya no puede cambiar: un compromiso aprobado, o uno rechazado cuya ventana de apelación pasó sin apelación o cuya apelación fue resuelta.
- **`setVerificationAction(actionId)`** (`ADMIN`): la gobernanza designa una ValuableAction existente (activa y que no sea de categoría CREDENTIAL, ya que el crédito es un SBT WORK) como la acción "verificar compromisos"; `0` la desactiva. Evento `VerificationActionSet`.
- **`claimVerificationCredit(engagementId)`**: una vez que el resultado es definitivo, un jurado (del primer panel o del panel de apelación) cuyo voto registrado coincide con el resultado final reclama **exactamente un** crédito por compromiso. El crédito emite un SBT WORK (a través de `issueVerifiedEngagement`) y el `membershipTokenReward` de la acción (omitido con `MembershipRewardSkipped` si el tope de tenencia rechaza la acuñación). Los créditos por jurado por época de 30 días están limitados por el parámetro de comunidad `MAX_PANELS_PER_EPOCH` (10 por defecto si no está definido). Evento `VerificationCreditClaimed`. Los créditos son un reconocimiento: pagar dinero a los verificadores lo hace la gobernanza otorgándoles una POSITION mediante PositionManager, que el RevenueRouter ya paga. El token de comunidad nunca es una recompensa.
- **`finalizeVerification(engagementId)`** (sin permisos, una vez que el resultado es definitivo): los jurados cuyo voto difiere del resultado final se cuentan en `incorrectVoteCount` y se reportan a `VerifierManager.reportFraud` (evento `FraudReportOutcome`). Un rechazo al que ningún panel llegó por quórum (vencimiento del plazo) no es una infracción y no reporta a nadie. Un reporte fallido se almacena y puede reintentarse con `retryFraudReport(selectionId)`. El reporte es informativo: la **sanción sin staking** la decide la gobernanza, que puede usar `removeVerifier` o `banVerifiers` en VerifierElection.
- Los incentivos de los verificadores y la reputación del trabajador de compromisos (SHI-279, planificado) son sistemas independientes.
