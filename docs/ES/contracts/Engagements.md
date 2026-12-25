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
    WORK,        // Tarea puntual completada (entregables)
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
}
```

El remitente se almacena como `participant`.

## ⚙️ Funciones clave y lógica

### Envío de compromisos

#### `submit(uint256 typeId, string calldata evidenceCID)` (payable)

**Propósito**: Los participantes envían evidencia del trabajo completado para su verificación, y pagan el sorteo de su jurado.

**Proceso detallado**:

1. **Fase de validación**:

   ```solidity
   // Asegurar que se proporciona evidencia
   if (bytes(evidenceCID).length == 0) revert EmptyEvidence();

   // Comprobar que el tipo de acción existe, está activo y pertenece a esta comunidad
   Types.ValuableAction memory action = actionRegistry.getValuableAction(typeId);
   if (!actionRegistry.isValuableActionActive(typeId)) {
       revert ActionNotActive();
   }
   if (actionRegistry.communityByActionId(typeId) != communityId) {
       revert ActionCommunityMismatch();
   }

   // Comprobar que el participante no está en enfriamiento (se establece solo tras una aprobación)
   uint64 nextAllowed = participantCooldowns[msg.sender][typeId];
   if (block.timestamp < nextAllowed) revert CooldownActive();

   // Comprobar el máximo de compromisos concurrentes para este tipo de acción
   uint256 currentConcurrent = activeEngagementCounts[msg.sender][typeId];
   if (currentConcurrent >= action.maxConcurrent) {
       revert TooManyConcurrent();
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

   `verifyDeadline` limita cuánto espera el trabajo a su jurado. Empieza de nuevo cuando se asigna el jurado.

3. **Se pide y se paga el sorteo**: `submit` es payable. En la misma transacción fija los candidatos en VerifierManager, pide un número aleatorio a [JuryRandomness](JuryRandomness.md) y lo paga en la moneda nativa de la red con lo que envió quien llama. Nadie necesita LINK.

   - Lo que se envió por encima del precio vuelve a quien llama. Una wallet de contrato que no puede recibirlo tiene que enviar el precio exacto (si no, `RefundFailed`).
   - Si el pago no alcanza revierte con `InsufficientPayment(required)`. `juryPrice(typeId, gasPrice)` da el precio antes de enviar.
   - Con muy pocos verificadores, o demasiados para el tamaño del panel, revierte y nadie paga.
   - Emite `EngagementSubmitted` y `JuryRequested(engagementId, 0, requestId, randomness, price)`. El compromiso permanece en `Pending` sin jurados.

4. **Se asigna el jurado** (`assignJury`, solo JuryRandomness): cuando llega el número, VerifierManager sortea el jurado y se emite `JurorsAssigned`. El tiempo para votar empieza en ese momento. Ninguna persona envía esta transacción: la envía el proveedor del número aleatorio.

   Si la asignación falla, el número queda guardado y cualquiera puede llamar a `JuryRandomness.finishAssignment(requestId)`. Si el número nunca llega, `resolveExpired` cierra el trabajo como rechazado después de su tiempo, y el participante puede apelar pagando otro sorteo. Ver [JuryRandomness](JuryRandomness.md#cuando-algo-se-demora-o-falla).

### Proceso de verificación

#### `verify(uint256 engagementId, bool approve)`

**Propósito**: Los jurados asignados evalúan la evidencia y emiten sus votos.

**Reglas**: solo un jurado asignado (nunca el participante), una vez cada uno, antes de `verifyDeadline`, y solo mientras el compromiso no esté resuelto. El quórum es el `jurorsMin` que tenía la acción cuando se envió el trabajo, guardado como `approvalsRequired`. Una actualización posterior de la acción solo se aplica al trabajo enviado después. `approvalsRequired` aprobaciones lo aprueban; `jurors.length - approvalsRequired + 1` rechazos lo rechazan.

```solidity
uint32 requiredApprovals = engagement.approvalsRequired;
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
   // en su lugar emite MembershipRewardSkipped. La acción define tokens enteros; la acuñación usa los 18 decimales del token.
   _mintReward(engagementId, participant, membershipTokenReward, reason);

   // SBT tipado a través del registro (el tipo se deriva de la categoría de la acción)
   engagementSbtId[engagementId] = actionRegistry.issueVerifiedEngagement(participant, subtype, bytes32(typeId), metadata);
   ```

3. **Limpieza**: liberar el contador de concurrencia del participante, emitir `EngagementResolved`.

El rechazo no activa ningún enfriamiento. El interruptor de pausa del registro (`issuancePaused`) también cubre los compromisos verificados, porque la acuñación pasa por `issueVerifiedEngagement`.

## 🔄 Sistema de apelaciones

### Envío de la apelación

#### `submitAppeal(uint256 engagementId, string calldata reason)` (payable)

**Propósito**: Permite al participante impugnar un compromiso rechazado. El participante paga el sorteo del jurado de la apelación en la misma transacción, como en `submit`.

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
    revert VerificationDeadlinePassed();
```

**Propósito**: Evita que se acumulen compromisos obsoletos y asegura una resolución oportuna.

### Control de acceso

- **Verificación por jurados**: Solo los jurados asignados pueden votar en compromisos específicos
- **Autenticación del participante**: Solo el remitente del compromiso puede apelar

## 📊 Arquitectura de datos y almacenamiento

### Arquitectura orientada a eventos

Todos los cambios de estado importantes emiten eventos para:

- Actualizaciones de la interfaz en tiempo real
- Análisis y monitoreo
- Integración con sistemas externos
- Mantenimiento de la pista de auditoría

## 🔍 Puntos de integración

### Integración con VerifierManager

```solidity
// Al enviar: fijar los candidatos del jurado, o del panel de apelación (id 2**128 + appealId)
IVerifierManager(verifierManager).freezeJury(selectionId, panelSize, excluded)
// Cuando llega el número aleatorio: sortear entre esos candidatos
IVerifierManager(verifierManager).drawJury(selectionId, number)
// Reporte de voto incorrecto una vez que el resultado es definitivo
IVerifierManager(verifierManager).reportFraud(selectionId, offenders, evidenceCID)
```

No existe un callback de actualización de desempeño. Que la selección sea ponderada o no lo decide el parámetro de comunidad `USE_VPT_WEIGHTING`, leído cuando se envía el trabajo o la apelación.

### Integración con JuryRandomness

```solidity
// Al enviar: precio y solicitud, con el pago exacto
IJuryRandomness(juryRandomness).price(callbackGas)
IJuryRandomness(juryRandomness).request{value: price}(selectionId, callbackGas)
// JuryRandomness vuelve a llamar con el número (ENGAGEMENTS_JURY_ASSIGNER_ROLE)
assignJury(selectionId, number)
```

`juryCallbackGas(candidates, panelSize)` calcula el gas que necesita la respuesta. Sin un proveedor configurado, `submit` y `submitAppeal` revierten con `JuryRandomnessUnavailable`.

### Integración con ValuableActionRegistry

- Obtiene los parámetros de verificación (`panelSize`, `jurorsMin`, `verifyWindow`, `cooldownPeriod`, `maxConcurrent`); `evidenceSpecCID` no se lee on-chain
- Valida que el tipo de acción esté activo y correctamente configurado
- Recupera los parámetros de recompensa (`membershipTokenReward`)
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
- **[WorkOffers](WorkOffers.md)**: Paga trabajo puntual desde una custodia cuando el compromiso entregado para una oferta se aprueba definitivamente. Lee `getEngagement`, `isFinal` y `lastEngagementId`; Engagements no conoce las ofertas. Cuando se reemplaza Engagements, el contrato anterior debe conservar sus roles hasta que se decida el trabajo ya tomado

## 📈 Modelo económico

### Incentivos para participantes

- **MembershipTokens**: peso de gobernanza proveniente del `membershipTokenReward` de la acción, en tokens enteros: `10` acuña `10e18` unidades, que son 10 votos. El contrato no guarda lo que dio cada compromiso: se lee en los eventos, con montos en unidades con 18 decimales
  - Entregado: `MembershipTokenMinted(recipient, amount, minter, reason)` del MembershipToken, donde `minter` es este contrato. El motivo es `ValuableAction #<acción> completion - Engagement #<compromiso>` para el trabajo aprobado y `Verification credit - Engagement #<compromiso>` para un jurado
  - Rechazado: `MembershipRewardSkipped(engagementId, participant, amount)` de este contrato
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
- `setVerificationAction(actionId)` para designar la ValuableAction que acredita a los verificadores (0 la desactiva)
- `setJuryRandomness(newRandomness)` para cambiar la fuente de números aleatorios (evento `JuryRandomnessSet`). Los números ya pedidos llegan por el contrato que usaron, mientras este conserve su rol

Este contrato no tiene "ajustes de parámetros de emergencia"; los parámetros de verificación viven en cada ValuableAction y en ParamController.

---

El contrato Engagements representa el núcleo operativo del sistema de verificación de trabajo puntual de Shift DeSoc, e implementa votación M-de-N con apelaciones y consecuencias explícitas, decididas por la gobernanza, para la verificación incorrecta.

## Resolución de la apelación (SHI-131)

- **Quién/cuándo**: solo el participante, una vez por compromiso, para un compromiso `Rejected` (incluido uno rechazado por `resolveExpired`), dentro de `APPEAL_WINDOW` (7 días desde `resolvedAt`). Los compromisos Approved/Pending no son apelables.
- **Panel**: `submitAppeal` es payable: pide el número aleatorio de un **panel nuevo** del `panelSize` de la acción, igual que `submit` (`JuryRequested` con el `appealId`). El panel excluye al participante y a todos los jurados originales, y se guarda bajo `2^128 + appealId`, por lo que nunca colisiona con los ids de compromisos. El tamaño del panel, el quórum (`jurorsMin`, guardado como `approvalsRequired`) y el tiempo para votar (`verifyWindow`) son los de la acción cuando se envía la apelación. El tiempo para votar empieza cuando se asigna el panel (`AppealJurorsAssigned`).
- **Votos**: `voteAppeal(appealId, approve)` (solo jurados asignados a la apelación, un voto cada uno, `AppealVoted`). `approvalsRequired` aprobaciones resuelven la apelación como `Approved`; `panel - approvalsRequired + 1` rechazos la resuelven como `Rejected`. `resolveExpiredAppeal` cierra como `Rejected` una apelación que superó su plazo.
- **Sin panel asignado**: si el número nunca llega, cualquiera puede llamar a `resolveExpiredAppeal` una vez que pasó más de `APPEAL_WINDOW` (7 días) desde el `createdAt` de la apelación. La apelación se cierra como `Rejected`, el rechazo original se mantiene y el resultado es definitivo. Antes de eso revierte con `AppealPanelNotDrawn`. El panel todavía puede asignarse después de los 7 días mientras nadie haya cerrado la apelación; una vez asignado, solo se aplica su plazo de votación. Este cierre no es un rechazo por quórum, y no se reporta a ningún jurado de apelación porque no hay ninguno. Si hay muy pocos verificadores para un panel nuevo, `submitAppeal` revierte: la apelación no se crea y se puede enviar de nuevo dentro de los 7 días.
- **Resultado**: una victoria mueve el compromiso de `Rejected -> Approved` con los mismos efectos que una aprobación normal (recompensa de membresía, enfriamiento, SBT tipado; `_applyApprovalEffects` compartido), emite `EngagementResolved(Approved)` y luego `AppealResolved(appealId, Approved)`. Una derrota es definitiva (`AppealResolved(.., Rejected)`). La doble resolución revierte.
- **Jurados originales**: el reporte de voto incorrecto ya no se hace en la primera resolución. Ocurre en `finalizeVerification` una vez que el resultado es definitivo, de modo que los jurados que tenían razón tras un veredicto revertido nunca son reportados (ver más abajo).
- **Roles**: Engagements tiene `VERIFIER_MANAGER_CALLER_ROLE` (15) para fijar y sortear el panel y `JURY_RANDOMNESS_CALLER_ROLE` (23) para pedir el número; JuryRandomness tiene `ENGAGEMENTS_JURY_ASSIGNER_ROLE` (24) para asignarlo. Ver la [Matriz función-rol de acceso](../guides/Access-Role-Matrix.md).
- **Lectura**: `getAppeal(appealId)`, `appealOf(engagementId)`.

## Tiempo de verificación y no participación (SHI-133)

- **No participación** = un jurado asignado que nunca votó antes de `verifyDeadline`. Cuando `resolveExpired` cierra un compromiso, cada jurado silencioso recibe `nonParticipationCount[juror]++` y el compromiso emite `JurorsNonParticipation(engagementId, jurors)` (indexado como decisión `NO_VOTE`). Las resoluciones por quórum no registran a nadie: los jurados que no tuvieron oportunidad de votar no son penalizados. El registro es visibilidad para la revisión de la gobernanza; no hay penalización automática (el voto incorrecto se gestiona mediante `finalizeVerification`).
- **Aprobaciones parciales al vencimiento** se reflejan en el registro (`approvalsCount`/`rejectionsCount` en `EngagementResolved`) pero no en el resultado: sin quórum el compromiso queda `Rejected` y el participante puede apelar (SHI-131).
- **El panel solo lo establece `assignJury`**, que comprueba que tenga al menos las aprobaciones necesarias.

## Los resultados son definitivos

Un compromiso se verifica o se rechaza; una aprobación no se puede revocar. Los cargos se cierran y las credenciales se revocan desde sus propios módulos.

- `engagementSbtId(engagementId)` expone el SBT acuñado en la aprobación.

## Créditos de verificación y sanciones (SHI-297, SHI-298)

- **`isFinal(engagementId)`**: true una vez que el resultado ya no puede cambiar: un compromiso aprobado, o uno rechazado cuya ventana de apelación pasó sin apelación o cuya apelación fue resuelta.
- **`setVerificationAction(actionId)`** (`ADMIN`): la gobernanza designa una ValuableAction existente (activa y que no sea de categoría CREDENTIAL, ya que el crédito es un SBT WORK) como la acción "verificar compromisos"; `0` la desactiva. Evento `VerificationActionSet`.
- **`claimVerificationCredit(engagementId)`**: una vez que el resultado es definitivo, un jurado (del primer panel o del panel de apelación) cuyo voto registrado coincide con el resultado final reclama **exactamente un** crédito por compromiso. El crédito emite un SBT WORK (a través de `issueVerifiedEngagement`) y el `membershipTokenReward` de la acción (omitido con `MembershipRewardSkipped` si el tope de tenencia rechaza la acuñación). Los créditos por jurado por época de 30 días están limitados por el parámetro de comunidad `MAX_PANELS_PER_EPOCH` (10 por defecto si no está definido). Evento `VerificationCreditClaimed`. Los créditos son un reconocimiento: pagar dinero a los verificadores lo hace la gobernanza otorgándoles una POSITION mediante PositionManager, que el RevenueRouter ya paga.
- **`finalizeVerification(engagementId)`** (sin permisos, una vez que el resultado es definitivo): los jurados cuyo voto difiere del resultado final se cuentan en `incorrectVoteCount` y se reportan a `VerifierManager.reportFraud` (evento `FraudReportOutcome`). Un rechazo al que ningún panel llegó por quórum (vencimiento del plazo) no es una infracción y no reporta a nadie. Un reporte fallido se almacena y puede reintentarse con `retryFraudReport(selectionId)`. El reporte es informativo: la **sanción sin staking** la decide la gobernanza, que puede usar `removeVerifier` o `banVerifiers` en VerifierElection.
- **En el Manager**: el detalle del compromiso tiene las dos acciones. Lee del contrato si la wallet conectada puede reclamar y si la verificación se puede cerrar, y dice por qué cuando no se puede: créditos desactivados, resultado no definitivo, no es jurado, no votó, votó en contra del resultado final, llegó al límite del período, emisión de SBT pausada (`issuancePaused`), ya reclamado o ya cerrada. Antes de ofrecer el reclamo lo simula, así que un permiso que falta o una wallet de contrato que no recibe SBT también aparecen como no disponible. Nada de esto impide cerrar. Si no se puede leer el contrato, no ofrece ninguna.
- Los incentivos de los verificadores y la reputación del trabajador de compromisos (SHI-279, planificado) son sistemas independientes.
