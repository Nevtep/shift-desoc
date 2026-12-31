# Flujos Shift DeSoc

Esta guía recorre los procesos principales en Shift DeSoc, explicando cómo interactúan los miembros de la comunidad, trabajadores, inversores y administradores con el sistema. Ya seas un organizador comunitario que busca entender la gobernanza, un desarrollador que planifica una integración, o un negocio que evalúa Shift para su organización, estos flujos describen lo que sucede en cada paso.

**Principios Clave**: El estado de la blockchain es canónico, mientras que el indexador y el Manager son conveniencias operativas construidas encima. En las comunidades `Governance-managed`, las acciones privilegiadas requieren aprobación comunitaria a través de la gobernanza y el Timelock actúa como guardián final. En las comunidades de staging `Admin-managed`, el deployer puede actuar temporalmente en lugar del Timelock para pruebas y QA privilegiadas, usando la misma superficie de administración cableada. Los parámetros económicos (política de ingresos, tope de tenencia, comisiones) se gestionan a través de ParamController, los ajustes de votación (delay, período, umbral, quórum) son configuraciones propias del Governor que se cambian por propuesta, y las disputas comerciales se manejan separadamente de la verificación de trabajo para mantener una responsabilidad clara.

---

## Gobernanza: De la Discusión Comunitaria a Decisiones Ejecutadas

La gobernanza en Shift sigue un camino deliberado desde la discusión abierta hasta la acción vinculante. Esto asegura que las decisiones reflejen un consenso comunitario genuino en lugar de reacciones apresuradas.

**Cómo funciona**: Cuando un miembro de la comunidad identifica una necesidad u oportunidad, comienza abriendo una discusión en el RequestHub. Esto puede ser cualquier cosa desde "Necesitamos mejor documentación" hasta "Cambiemos cómo se reparten los ingresos." Otros miembros pueden comentar, sugerir alternativas y refinar la idea colaborativamente.

Una vez que la discusión madura, los contribuidores pueden formalizarla en una propuesta borrador usando DraftsManager. Un borrador agrupa las acciones on-chain específicas necesarias para implementar la idea—qué contratos llamar, con qué parámetros. Los borradores pueden pasar por múltiples versiones mientras la comunidad refina el enfoque, con cada versión guardada para transparencia.

En la aplicación web, la composición de borradores tiene ahora dos modos explícitos:
- **Modo guiado (por defecto)** para acciones de gobernanza comunes. Los usuarios seleccionan opciones orientadas a la intención (por ejemplo, perfiles de recompensa/verificación) y la interfaz compila esas elecciones en llamadas ABI deterministas.
- **Modo experto (ruta separada)** para la edición de acciones ABI en bruto cuando se requiere calldata personalizado.

Las reglas de seguridad y autoridad del compositor son estrictas:
- **El modo experto es solo por lista de permitidos con firma exacta**. La lista de funciones se carga desde un perfil versionado, generado a partir del registro canónico de la matriz de accesos (`apps/web/lib/deploy/access-matrix.json`, ver `guides/Access-Role-Matrix.md`) y firmas verificadas contra el ABI.
- **El modo guiado es solo SAFE**. Solo expone plantillas seguras para gobernanza y nunca expone acciones excluidas que no son de gobernanza.
- **Los destinos siempre son visibles** en modo experto, pero se deshabilitan con una razón explícita cuando falta el módulo de la comunidad o cuando no hay funciones permitidas.
- **El hash del bundle es determinista** en estricto orden de cola usando `keccak256(encodePacked(address[] targets, uint256[] values, bytes[] calldatas))`.

Las exclusiones explícitas en las plantillas guiadas incluyen:
- Acciones de moderación del estado de solicitudes de RequestHub.
- Operaciones de gestión de contribuidores/versiones de borradores.
- Acciones del flujo de escalamiento de borradores.

Flujo de regeneración de la lista de permitidos:
1. Actualizar el cableado canónico de selectores o la política de firmas seguras del compositor.
2. Ejecutar `pnpm generate:composer-allowlist` desde la raíz del repositorio.
3. Revisar los cambios en `apps/web/lib/actions/allowlists/timelock-v1.json` y `apps/web/lib/actions/allowlists/timelock-v1.meta.json`.
4. Hacer commit de los archivos regenerados junto con las actualizaciones relacionadas del compositor y sus pruebas.

Ambos modos producen el mismo formato de bundle de acciones de DraftsManager (`targets`, `values`, `calldatas`, `actionsHash`), por lo que la semántica de ejecución no cambia una vez que un borrador se escala y pasa por el timelock.

Un borrador pasa por revisión (`submitForReview`, un período mínimo de revisión y luego `finalizeForProposal`) y, cuando está listo para votación, escala a ShiftGovernor como propuesta formal (`escalateToProposal`). Los ajustes de votación son los ajustes propios de OpenZeppelin del Governor (1 día de delay, 5 días de período de votación, umbral de propuesta 0, quórum de 51% del suministro en el snapshot medido por participación: cuentan Favor y Abstención, no Contra). Solo cambian mediante una propuesta que llama a los setters del Governor; no se leen de ParamController. Los miembros votan con su poder de voto de MembershipToken (ganado a través de contribuciones de trabajo verificadas; el poder delegado cuenta completo; ningún titular puede superar el tope de tenencia del 33%). Para decisiones complejas con múltiples opciones, ShiftGovernor soporta nativamente votación ponderada entre alternativas (`proposeMultiChoice` y `castVoteMultiChoice`: un bundle de acciones por opción, poder de voto repartido por pesos que suman 1e18, ejecución solo del ganador).

Si la propuesta pasa, no se ejecuta inmediatamente. Cualquiera puede ponerla en cola (`queue`) en el TimelockController de la comunidad, que impone un período de espera obligatorio. Esto da tiempo a la comunidad para prepararse para los cambios y proporciona una ventana de seguridad para detectar cualquier problema. Solo después del período de espera el Timelock ejecuta las acciones aprobadas, llamando a los contratos objetivo con los parámetros aprobados por la comunidad.

Todo este flujo asegura que ningún individuo—ni siquiera fundadores o administradores—pueda hacer cambios unilaterales a los sistemas críticos de la comunidad.

```mermaid
sequenceDiagram
    participant M as Miembro
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as TimelockController
    participant TG as Módulo Destino

    M->>RH: createRequest(communityId, title, cid, tags)
    Note over M,DM: El modo guiado compila presets a ABI; el modo experto codifica ABI en bruto directamente
    M->>DM: createDraft(requestId, actions, versionCID)
    M->>DM: snapshotVersion(draftId, newVersionCID)
    M->>DM: submitForReview(draftId)
    M->>DM: finalizeForProposal(draftId)
    M->>DM: escalateToProposal(draftId, multiChoice, description)
    DM->>SG: propose(...) o proposeMultiChoice(...)

    loop Período de Votación
        M->>SG: castVote(proposalId, support) o castVoteMultiChoice(proposalId, weights, reason)
    end

    M->>SG: queue(...)
    SG->>TL: schedule (delay obligatorio)
    M->>SG: execute(...)
    TL->>TG: call(calldata)
```

- Referencias: [Arquitectura](./Architecture.md), [ShiftGovernor](./contracts/ShiftGovernor.md), [DraftsManager](./contracts/DraftsManager.md), [ParamController](./contracts/ParamController.md).

---

## Verificación de Trabajo: Cómo las Contribuciones se Convierten en Valor Reconocido

En el corazón de Shift está el principio de que el poder de gobernanza debe fluir de la contribución demostrada, no del capital. El Sistema de Poder de Verificadores (VPS) hace esto realidad al proporcionar un proceso transparente y controlado por la comunidad para validar el trabajo.

**Definir Qué Cuenta como Trabajo Valioso**: Antes de que alguien pueda enviar trabajo para verificación, la comunidad debe definir qué tipos de contribuciones valora. Un miembro de la comunidad que tenga el SBT de miembro puede proponer una ValuableAction (`proposeValuableAction`); queda pendiente hasta que la gobernanza (o el admin en modo Admin-managed) la activa (`activateFromGovernance`), y la propia autoridad puede proponer directamente. Una definición especifica qué evidencia se requiere, cuántos verificadores deben revisarla (tamaño del panel y aprobaciones necesarias), cuánto dura la ventana de revisión y qué recompensas gana la completación exitosa. Las definiciones se almacenan en ValuableActionRegistry y solo pueden modificarse a través de la ruta de autoridad de la comunidad.

En el flujo de administración de Valuable Actions de la aplicación web, los mantenedores ya no necesitan proporcionar manualmente un CID externo para `evidenceSpecCID`. En su lugar, completan una sección estructurada de Evidence Spec (resumen, evidencia requerida, checklist del verificador, enlaces de referencia), y la aplicación sube ese JSON a IPFS automáticamente antes de crear la propuesta de gobernanza. Esto mantiene explícitos los requisitos de evidencia del protocolo y elimina un paso externo propenso a errores.

**Envío de Trabajo para Revisión**: Cuando un trabajador completa una tarea, llama a `submit(typeId, evidenceCID)` en el contrato Engagements con un enlace a su evidencia (típicamente IPFS) y paga el sorteo del jurado en la misma transacción. El contrato verifica que la acción esté activa, que haya pasado el cooldown fijado por una aprobación previa y que el trabajador esté por debajo del límite de engagements concurrentes de la acción. El envío está abierto a cualquier dirección; el requisito del SBT de miembro aplica a proponer nuevas ValuableActions, no a enviar trabajo.

**El Panel de Verificación**: El jurado se sortea con un número aleatorio de Chainlink VRF, así que nadie puede elegirlo ni predecirlo. Cuando se envía el trabajo, VerifierManager fija los candidatos (verificadores que poseen VerifierPowerTokens, VPT) y el contrato pide el número. Cuando llega el número, el jurado se sortea y se asigna sin otra transacción del trabajador. El sorteo puede ser uniforme o ponderado por el poder de verificador, según decida la comunidad, y el trabajador nunca puede integrar su propio panel.

**El Pago del Sorteo**: Quien envía un trabajo o una apelación paga el sorteo en la moneda nativa de la red, en la misma transacción. Nadie necesita LINK. El Manager muestra el precio antes de firmar y envía un margen; el excedente vuelve. Una wallet de contrato que no puede recibir el excedente tiene que enviar el precio exacto.

**Cuando el Número se Demora**: El trabajo espera. Si el número llegó pero el jurado no se asignó, cualquiera puede terminarlo con `finishAssignment`, y el Manager muestra un botón para hacerlo. Si el número nunca llega, el trabajo termina rechazado cuando pasa su tiempo, y el trabajador tiene que apelar y pagar de nuevo. Ver [JuryRandomness](./contracts/JuryRandomness.md).

**Revisión y Resolución**: Cada jurado asignado tiene una ventana de tiempo, de al menos 1 hora desde que se asigna el jurado, para emitir un voto (`verify(engagementId, approve)`); cada voto queda registrado en un evento `EngagementVerified`. El engagement se resuelve apenas las aprobaciones alcanzan el umbral M de la acción (aprobado) o suficientes rechazos hacen imposible la aprobación (rechazado). Si la ventana vence sin resultado, cualquiera puede llamar a `resolveExpired` y el engagement se rechaza, registrando a los jurados que permanecieron en silencio.

**Resultados**: Si se aprueba, el trabajador recibe automáticamente las recompensas de la acción: un ValuableActionSBT WORK que documenta la contribución y los MembershipTokens configurados que aumentan su poder de voto (sujeto al tope de tenencia; un mint omitido emite `MembershipRewardSkipped`), y comienza el cooldown de la acción. El pago a los trabajadores proviene de los Position SBT a través del RevenueRouter. Si se rechaza, el resultado queda registrado y no se fija cooldown, por lo que el trabajador puede reenviar (limitado por el tope de engagements concurrentes). Cualquier engagement rechazado puede apelarse una vez dentro de 7 días (`submitAppeal`); el trabajador paga el sorteo de un panel nuevo, que excluye al trabajador y a los jurados originales y decide con `voteAppeal`, o `resolveExpiredAppeal` la cierra tras su plazo. Si no se asignó un panel, cualquiera puede cerrar la apelación con `resolveExpiredAppeal` una vez pasados 7 días desde su envío, y el rechazo se mantiene.

**Responsabilidad de los Verificadores**: El poder de verificador proviene de la gobernanza y las elecciones, nunca del staking. Una vez que un resultado es final (terminó la ventana de apelación o se resolvió la apelación), cualquiera puede llamar a `finalizeVerification` para reportar a los jurados cuyo voto difirió del resultado final; el reporte es informativo y la gobernanza decide cualquier sanción (puede remover a un verificador o vetarlo). Un jurado cuyo voto coincide con el resultado final puede reclamar un crédito de verificación (`claimVerificationCredit`): un SBT WORK más la recompensa de membresía de la acción de verificación designada de la comunidad. Las dos acciones están en el detalle del engagement, en el Manager. Los créditos son reconocimiento; pagar a los verificadores se hace mediante una posición.

> **Reputación de precisión del verificador:** el indexador calcula una precisión acumulada por verificador y comunidad (votos emitidos, coincidencias con el resultado final, votos omitidos), contando paneles de engagement y de apelación, y el Manager la muestra en el roster de verificadores. Es un modelo de lectura off-chain, no un puntaje on-chain, y es independiente de la reputación del trabajador de engagements ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279), aún planificada).

```mermaid
sequenceDiagram
    participant G as Autoridad (gobernanza/admin)
    participant VAR as ValuableActionRegistry
    participant W as Trabajador
    participant E as Engagements
    participant VM as VerifierManager
    participant JR as JuryRandomness
    participant J as Jurados
    participant SBT as ValuableActionSBT
    participant MT as MembershipToken

    G->>VAR: activateFromGovernance(valuableActionId, proposalRef)
    W->>E: submit(typeId, evidenceCID) con el pago del sorteo
    E->>VM: freezeJury(engagementId, panelSize, participante)
    E->>JR: request(selectionId, callbackGas) con el precio
    E-->>W: excedente del pago
    Note over JR: Chainlink VRF entrega el número
    JR->>E: assignJury(selectionId, number)
    E->>VM: drawJury(selectionId, number)
    VM-->>E: jurados

    loop Ventana de Verificación
        J->>E: verify(engagementId, approve)
    end

    alt Aprobado (M aprobaciones)
        E->>MT: mint(worker, membershipTokenReward * 1e18, reason)
        E->>VAR: issueVerifiedEngagement(worker, subtype, typeId, metadata)
        VAR->>SBT: mint WORK SBT
    else Rechazado o expirado (resolveExpired)
        opt Apelación dentro de 7 días
            W->>E: submitAppeal(engagementId, reason) con el pago del sorteo
            Note over E,JR: se sortea un panel nuevo de la misma forma
            J->>E: voteAppeal(appealId, approve)
        end
    end
    Note over E: Cuando es final, cualquiera llama a finalizeVerification(engagementId)
```

- Referencias: [ValuableActionRegistry](./contracts/ValuableActionRegistry.md), [Engagements](./contracts/Engagements.md), [VerifierManager](./contracts/VerifierManager.md), [JuryRandomness](./contracts/JuryRandomness.md), [VerifierPowerToken1155](./contracts/VerifierPowerToken1155.md), [VerifierElection](./contracts/VerifierElection.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [MembershipTokenERC20Votes](./contracts/MembershipTokenERC20Votes.md).

---

## Ofertas de Trabajo: Pagar Tareas Puntuales

La comunidad, o un miembro, puede ofrecer una tarea con su pago. El contrato [WorkOffers](./contracts/WorkOffers.md) guarda el dinero desde que se publica la oferta, y el jurado habitual de los compromisos verifica el trabajo.

**Publicación**: La tesorería de la comunidad o un miembro aprueba la moneda y llama a `publish` con el tipo de acción, el monto, el tiempo para entregar (1 a 365 días), una descripción y, si quiere, el trabajador que puede tomarla. La moneda debe ser una que permita el TreasuryAdapter, y debe haber un árbitro configurado.

**Toma y entrega**: Cualquier miembro puede tomar una oferta abierta, o solo el trabajador elegido si lo hay. Una persona tiene una sola tarea tomada a la vez. El trabajador envía un compromiso normal y lo vincula con `deliver` antes del plazo. También puede devolver la tarea (`giveBack`). Si no cumple el plazo, cualquiera puede abrir la oferta de nuevo (`reopen`) y el financiador puede cancelarla.

**Revisión**: Cuando la decisión del jurado es definitiva, cualquiera llama a `startReview`. La parte que perdió tiene un período de revisión (7 días por defecto, `WORK_OFFER_REVIEW_PERIOD` en ParamController) para llevar el trabajo al árbitro externo con evidencia y pagando el costo: el financiador tras una aprobación (`object`), el trabajador tras un rechazo (`disputeRejection`). Si no hace nada, el trabajo aprobado se paga y el rechazado se puede reabrir o cancelar. El financiador también puede aceptar antes un trabajo aprobado (`accept`).

**El árbitro**: Paga al trabajador o devuelve el dinero. Si se niega a fallar, o no falla dentro de `ARBITRATION_TIMEOUT`, queda la decisión del jurado. Después cualquiera llama a `settle` para enviar el dinero.

**Ofertas de la tesorería**: Elegir al trabajador, aceptar, objetar y cancelar corresponden a la posición que la gobernanza eligió en SBTPermissions, o a la autoridad. Las devoluciones van a la tesorería actual.

```mermaid
sequenceDiagram
    participant F as Financiador (tesorería o miembro)
    participant WO as WorkOffers
    participant W as Trabajador
    participant E as Engagements
    participant ARB as Árbitro externo

    F->>WO: publish(actionTypeId, currency, amount, ...)
    Note over WO: pago retenido en custodia
    W->>WO: take(offerId)
    W->>E: submit(typeId, evidenceCID)
    W->>WO: deliver(offerId, engagementId)
    Note over E: decide el jurado, con su apelación
    W->>WO: startReview(offerId) (cualquiera puede llamar)

    alt Aprobado y aceptado, o termina la revisión
        F->>WO: accept(offerId, positionTokenId)
        WO->>W: pago
    else Aprobado y el financiador objeta
        F->>WO: object(offerId, evidenceURI, positionTokenId)
        WO->>ARB: createDispute
        ARB->>WO: rule(disputeId, ruling)
        Note over WO: settle paga al trabajador o devuelve el dinero
    else Rechazado y el trabajador lo disputa
        W->>WO: disputeRejection(offerId, evidenceURI)
        WO->>ARB: createDispute
        ARB->>WO: rule(disputeId, ruling)
        Note over WO: settle paga al trabajador o devuelve el dinero
    else Rechazado y termina la revisión
        F->>WO: cancel(offerId, positionTokenId)
        WO->>F: devolución
    end
```

- Referencias: [WorkOffers](./contracts/WorkOffers.md), [Engagements](./contracts/Engagements.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md), [ParamController](./contracts/ParamController.md).

---

## Elecciones de Verificadores: Construyendo un Panel de Revisión de Confianza

Los verificadores son los guardianes de calidad de una comunidad. A diferencia de los sistemas donde cualquiera puede hacer staking de tokens para convertirse en validador, Shift requiere que los verificadores sean electos por la comunidad. Esto asegura que el poder de verificación refleje la confianza de la comunidad, no solo recursos financieros.

**Configurar una Elección**: El proceso comienza con una propuesta de gobernanza para crear o actualizar una elección. La propuesta llama a `createElection(seats, applyWindow, voteWindow, metadataCID)`: cuántos puestos, cuánto tiempo pueden postularse los candidatos, cuánto tiempo pueden votar los miembros y un enlace a las reglas de la elección. Los límites de política (máximo de puestos, ventanas mínimas) provienen de ParamController. Una vez aprobada y ejecutada a través del Timelock, el contrato VerifierElection se abre a postulaciones.

**Postulación de Candidatos**: Durante el período de postulación, los miembros de la comunidad que quieren servir como verificadores presentan su candidatura. Típicamente incluyen sus calificaciones, contribuciones pasadas y plataforma—explicando cómo abordarían el rol de verificación. Esta información ayuda a los votantes a tomar decisiones informadas.

**Votación Comunitaria**: Una vez que cierran las postulaciones, comienza el período de votación. Un miembro vota por un candidato y el voto pesa tanto como el poder de voto de MembershipToken del miembro en el snapshot de la elección (poder delegado incluido); una dirección sin poder de voto en el snapshot no puede votar. La votación es por lo tanto ponderada por tokens, no un miembro un voto, y los tokens de gobernanza se ganan mediante trabajo verificado en lugar de comprarse, con un tope de tenencia que limita a cualquier titular.

**Finalización de Resultados y Otorgamiento de Poder**: Cuando concluye la votación, la elección se finaliza y se identifican los candidatos ganadores. Cualquiera puede entonces llamar a `finalize`, que acuña VerifierPowerTokens (VPT) a los ganadores con el mismo efecto que `setVerifierSet`. Estos tokens no son transferibles—representan un otorgamiento comunitario de confianza, no un activo negociable.

**Responsabilidad Continua**: Los verificadores son llamados a servir en paneles de verificación según su saldo de VPT. Un puesto dura hasta que la gobernanza lo cambia: la gobernanza renueva el roster ejecutando una nueva elección o editándolo (`addVerifier`, `removeVerifier`, `adjustVerifierPower`, `setVerifierSet`). Si un verificador viola los estándares de la comunidad, la gobernanza puede removerlo o vetarlo (`banVerifiers`), lo que quema su poder y bloquea nuevas asignaciones. No hay staking ni slashing automático.

```mermaid
sequenceDiagram
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant VE as VerifierElection
    participant VPT as VPT1155
    participant C as Candidatos
    participant V as Votantes
    participant VM as VerifierManager

    SG->>TL: queue(propuesta createElection)
    TL->>VE: createElection(seats, applyWindow, voteWindow, metadataCID)
    
    loop Período de Postulación
        C->>VE: applyAsCandidate(electionId, platformCID)
    end
    
    loop Período de Votación
        V->>VE: vote(electionId, candidate)
    end
    
    Note over VE: cualquiera llama a finalize(electionId) tras la ventana de votación
    VE->>VPT: mint VPT a los ganadores (mismo efecto que setVerifierSet)
    
    Note over VM,VPT: La selección de jurados usa saldos de VPT
    
    opt Remoción o veto (gobernanza)
        TL->>VE: removeVerifier(verifier, reasonCID) / banVerifiers(...)
        VE->>VPT: burn power
    end
```

- Referencias: [VerifierElection](./contracts/VerifierElection.md), [VerifierPowerToken1155](./contracts/VerifierPowerToken1155.md), [VerifierManager](./contracts/VerifierManager.md).

---

## Posiciones y Credenciales: Formalizando Roles y Habilidades

Más allá de verificar contribuciones de trabajo individuales, las comunidades necesitan formas de reconocer roles continuos (como "Moderador de la Comunidad" o "Líder Técnico") y habilidades certificadas (como "Capacitación de Seguridad Completada" o "Instructor Certificado"). Los sistemas de Posiciones y Credenciales atienden estas necesidades.

**Posiciones: Asignando Roles Comunitarios**: La autoridad de la comunidad (gobernanza, o el admin en modo Admin-managed) define un tipo de posición con `definePositionType(roleTypeId, points, active, membershipGrant)`. Los `points` son la participación de la posición en el pool de trabajadores del RevenueRouter. `membershipGrant` son los MembershipTokens que recibe quien ocupa la posición al asignarla, de modo que quienes ocupan una posición pueden gobernar sin tener que hacer engagements antes; por defecto es ninguno. Los miembros postulan con `applyForPosition(roleTypeId, evidence)` y pueden retirar su propia postulación pendiente.

La aprobación y el rechazo están restringidos al rol `ADMIN` del AccessManager, es decir, la autoridad de la comunidad (un verificador de curso no tiene poder aquí). `approveApplication` acuña un token soulbound POSITION que lleva los puntos y lo registra en el RevenueRouter en la misma transacción, de modo que el titular empieza a ganar desde la siguiente venta y reclama con `claimPosition`. `rejectApplication` cierra una postulación con una razón. Cuando el rol termina, `closePosition(tokenId, outcome, evidence)` cierra el token, lo desregistra (lo ganado sigue siendo reclamable) y, para un resultado SUCCESS, emite un token ROLE como historial certificado.

**Credenciales: Certificando Habilidades y Logros**: Para habilidades o certificaciones que no representan roles continuos, el sistema de Credenciales proporciona un camino desde el aprendizaje hasta el reconocimiento. Una comunidad define un curso (`defineCourse(courseId, verifier, active)`) cuyo `verifier` se almacena por curso: un profesor, o un contrato inteligente que califica automáticamente un examen. Los postulantes llaman a `applyForCredential(courseId, evidence)`.

El verificador del curso aprueba o rechaza las postulaciones de su propio curso (`approveApplication`, `rejectApplication`) y puede emitir una credencial directamente (`grantCredential`); el rol aprobador general actúa como respaldo para todos los cursos, y un cierre de emergencia del contrato detiene también al verificador del curso. Una postulación rechazada o retirada permite al postulante volver a postular. La aprobación acuña un token soulbound de tipo CREDENTIAL.

**Revocación**: La gobernanza puede revocar una credencial (`revokeCredential`): el token sigue siendo soulbound pero queda cerrado (`endedAt` marcado) y el titular puede volver a postular. Esto mantiene la integridad del sistema de credenciales cuando se descubre un fraude.

```mermaid
sequenceDiagram
    participant G as Autoridad (gobernanza/admin)
    participant PM as PositionManager
    participant CM as CredentialManager
    participant A as Postulante
    participant CV as Verificador del curso
    participant RR as RevenueRouter
    participant SBT as ValuableActionSBT

    rect rgb(230, 245, 255)
        Note over G,SBT: Flujo de Posiciones
        G->>PM: definePositionType(roleTypeId, points, active, membershipGrant)
        A->>PM: applyForPosition(roleTypeId, evidence)
        G->>PM: approveApplication(appId, metadata)
        PM->>SBT: mint POSITION token (points)
        PM->>RR: registerPosition(tokenId)
        G->>PM: closePosition(tokenId, outcome, evidence)
        PM->>RR: unregisterPosition(tokenId)
        PM->>SBT: mint ROLE token (solo SUCCESS)
    end

    rect rgb(255, 245, 230)
        Note over G,SBT: Flujo de Credenciales
        G->>CM: defineCourse(courseId, verifier, active)
        A->>CM: applyForCredential(courseId, evidence)
        CV->>CM: approveApplication(appId) / rejectApplication(appId, reason)
        CM->>SBT: mint CREDENTIAL token
        opt Revocación
            G->>CM: revokeCredential(tokenId, courseId, reason)
            CM->>SBT: setEndedAt(tokenId)
        end
    end
```

- Referencias: [PositionManager](./contracts/PositionManager.md), [CredentialManager](./contracts/CredentialManager.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md).

---

## Inversión e Ingresos: Economía Comunitaria Sostenible

Shift proporciona una infraestructura económica para comunidades que quieren aceptar inversión y distribuir ingresos entre trabajadores, la tesorería de la comunidad e inversores.

> **Aviso de riesgo.** Invertir en una comunidad conlleva un riesgo total: el capital puede perderse por completo. Es financiamiento basado en ingresos: una cohorte toma una participación fija de las ventas futuras de la comunidad hasta alcanzar su *meta de retorno*. No es un retorno garantizado, no es un rendimiento y no es un préstamo. Un inversor solo puede retirar el dinero que sigue en el escrow de la ronda.

**Apertura de una Ronda de Inversión**: La inversión en una comunidad Shift se organiza en cohortes. Una cohorte es una ronda de recaudación: un conjunto de términos, uno o más hitos. A través de la autoridad de la comunidad (la gobernanza en comunidades Governance-managed), `InvestmentCohortManager.createRound` define el proyecto que financia (o ninguno, para todo el emprendimiento), la participación en ventas para el monto objetivo completo, la meta de retorno (`targetRoiBps`, al menos 100% del capital), los montos objetivo y mínimo, el plazo, la ventana de objeción, los tramos con sus fechas límite y hashes de hitos, y un hash de los términos en lenguaje claro y la declaración de riesgo. Una ronda con hitos necesita un árbitro. Cada cohorte se registra en CohortRegistry.

**El Proceso de Inversión**: Invertir es una sola transacción: `invest(cohortId, amount, acceptedTermsHash, metadata)`. El inversor pasa el hash de términos para confirmar que aceptó los términos declarados; su dinero queda en el **escrow** de la ronda y recibe un token de Inversión soulbound cuyo `weight` es igual al monto. Nadie puede invertir por encima del monto objetivo. Cualquiera cierra la ronda una vez alcanzado el monto objetivo o vencido el plazo: por debajo del mínimo la ronda fracasa y los inversores retiran todo; si no, el primer tramo va a la tesorería (el Safe) y la cohorte empieza a cobrar.

**Hitos y el jurado**: Cada tramo posterior se libera con un hito. La comunidad presenta el hito con su evidencia; durante la ventana de objeción los inversores pueden objetar. Sin una objeción mayoritaria (por dinero recaudado), cualquiera finaliza el hito y el tramo va al Safe. Con una objeción mayoritaria, un objetor lo lleva al árbitro y paga el costo. Un fallo a favor de los inversores, o un hito no presentado antes de su fecha límite, detiene las liberaciones y permite a los inversores retirar lo no liberado; el capital ya liberado nunca es reembolsable. Kleros V2 todavía no funciona en Base, así que el árbitro que una comunidad configure hoy no es un jurado externo.

**Distribución de Ingresos**: A medida que la comunidad vende a través de su tienda, el 100% de cada venta fluye al RevenueRouter con el proyecto de la oferta. Primero se paga a los inversores, solo con ventas en la moneda de inversión: cada cohorte que cobra, general o de ese proyecto, toma su participación, hasta lo que se le puede pagar ahora. El total que los inversores toman de una venta está limitado por `INVESTOR_SHARE_CAP_BPS` de la comunidad. El resto se reparte según `WORK_SHARE_BPS`: esa parte al pool de trabajadores (repartido entre los tokens de Posición por sus puntos) y lo que queda a la tesorería; sin posiciones, la parte de trabajo va a la tesorería. Nada se empuja: los trabajadores reclaman con `claimPosition`, los inversores con `claimInvestment`, y el Safe retira la parte de tesorería con `withdrawTreasury`.

La participación de una cohorte es proporcional al dinero recaudado y se cobra solo sobre el dinero liberado. Termina cuando la cohorte alcanza su meta de retorno, y desde entonces su participación vuelve a trabajo y tesorería. Si las ventas no alcanzan, la meta nunca se logra.

**Gasto de la Tesorería**: La tesorería es un Safe. TreasuryAdapter guarda la política estática de gasto de la comunidad (tokens permitidos, destinos y llamadas registradas) y construye payloads listos para el Safe; el TreasuryPolicyGuard instalado en el Safe aplica esa política en cada transacción. Los límites por transacción y por ventana móvil son opcionales y están desactivados por defecto. Las comunidades Governance-managed gastan mediante una propuesta que el Timelock ejecuta sobre el Safe. Ver la [guía de Tesorería Safe](./guides/Safe-Treasury.md).

```mermaid
sequenceDiagram
    participant TL as Autoridad (gobernanza/admin)
    participant ICM as InvestmentCohortManager
    participant CR as CohortRegistry
    participant I as Inversor
    participant SBT as ValuableActionSBT
    participant SAFE as Tesorería (Safe)
    participant MK as Marketplace
    participant RR as RevenueRouter
    participant W as Trabajador (titular de posición)

    TL->>ICM: createRound(RoundTerms)
    ICM->>CR: createCohort(projectId, shareBps, targetRoiBps, targetAmount, minAmount, termsHash)
    I->>ICM: invest(cohortId, amount, acceptedTermsHash, metadata)
    Note over ICM: dinero retenido en escrow
    ICM->>SBT: acuñar token INVESTMENT (weight = amount)
    ICM->>CR: addInvestment(cohortId, investor, amount, tokenId)
    I->>ICM: closeRound(cohortId) (cualquiera)
    ICM->>SAFE: tramo 0
    ICM->>CR: closeRound + release

    loop Cada hito
        TL->>ICM: submitMilestone(cohortId, evidenceHash)
        alt Sin objeción mayoritaria
            I->>ICM: finalizeMilestone(cohortId) (cualquiera)
            ICM->>SAFE: siguiente tramo
        else Objeción mayoritaria
            I->>ICM: requestArbitration(cohortId) (paga el costo)
            Note over ICM: el árbitro falla; a favor de los inversores,<br/>se detienen las liberaciones y retiran el resto
        end
    end

    loop Cada venta
        MK->>RR: routeRevenue(token, amount, projectId)
        Note over RR: primero los inversores (moneda de inversión),<br/>luego WORK_SHARE_BPS a posiciones, el resto a tesorería
        RR->>CR: markRecovered(cohortId, paid)
    end

    W->>RR: claimPosition(tokenId, token, to)
    I->>RR: claimInvestment(tokenId, token, to)
    SAFE->>RR: withdrawTreasury(token, amount, to)

    alt La cohorte alcanza su meta de retorno
        CR->>CR: la cohorte termina (emite CohortCompleted)
    end
```

- Referencias: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [InvestorApproval](./contracts/InvestorApproval.md), [RevenueRouter](./contracts/RevenueRouter.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md), [guía de Tesorería Safe](./guides/Safe-Treasury.md), [ParamController](./contracts/ParamController.md), [Tokenomics](./Tokenomics.md).

---

## La Tienda de la Comunidad: Compra, Entrega y Reclamos

La tienda es propia de la comunidad: la comunidad decide qué ofrece, no hay vendedores externos, ni comisión de vendedor, ni comisión de plataforma. Toda oferta se paga en su moneda aceptada (la moneda de inversión, USDC por defecto, u otra moneda que la comunidad agregó) y todo pago queda retenido en custodia por el Marketplace hasta que el pedido se entrega y pasa su ventana de reclamo. El StoreCatalog guarda lo que se vende (ofertas, precios, stock); el Marketplace guarda el dinero y los pedidos; CommerceDisputes guarda los reclamos. Las reglas están on-chain y se aplican automáticamente.

**Compra**: El comprador aprueba la moneda de la oferta para el Marketplace y llama a `purchase(offerId, params, maxPrice)`. El Marketplace toma una unidad del catálogo, trae el precio a custodia y crea el pedido; `maxPrice` protege al comprador de un cambio de precio entre la lectura y el envío. Las ofertas con stock contado se agotan; los servicios tienen stock ilimitado; las ofertas respaldadas por un proveedor de stock (alojamiento) le piden disponibilidad y precio al proveedor.

**Entrega por el tendero**: Cada oferta nombra el tipo de posición que la entrega. Cualquier titular actual de esa posición (el tendero) llama a `markOrderDelivered(orderId, positionTokenId)`; no hay una wallet operadora por oferta. El Marketplace registra quién entregó, lo que inicia la ventana de reclamo (3 días por defecto). La autoridad del AccessManager siempre puede entregar como respaldo. Una reserva (vivienda) no puede marcarse como entregada antes de su fecha de inicio, así el comprador conserva la cancelación hasta entonces.

**Si nadie entrega**: La comunidad tiene un plazo de entrega (14 días por defecto, configurable en ParamController). Cuando termina con el pedido sin entregar, cualquiera puede llamar a `cancelUndeliveredOrder`: el pago completo vuelve al comprador, nunca a quien llama, y la unidad vuelve al stock. El comprador lo hace desde Mis pedidos y la comunidad desde el administrador de la tienda. El alojamiento mantiene sus propias reglas de cancelación.

**Liquidación**: Cuando la ventana de reclamo pasa sin reclamo, cualquiera puede llamar a `settleOrder`; no hay keeper, por lo que alguien debe enviar la llamada. La liquidación encamina el 100% del pedido al RevenueRouter: trabajadores (por puntos de posición), tesorería e inversores (por cohorte). A nadie se le paga directamente.

**Devoluciones**: el comprador no puede recuperar dinero por su cuenta una vez entregado el pedido. Antes de la entrega puede cancelar (si pasó el plazo de entrega, o según las reglas de la reserva); después solo queda un reclamo, que la comunidad responde y puede llegar al jurado. Sin árbitro configurado no hay reclamos, y la tienda lo avisa antes de la compra.

**Reclamos**: El comprador reclama un monto con evidencia (`claimOrder(orderId, amount, evidenceURI)`) dentro de la ventana de reclamo. Esto requiere un árbitro externo conectado por la gobernanza (`setArbitrator`); sin uno no se puede reclamar ningún pedido y la tienda lo avisa antes de la compra. Mientras está reclamado, el Marketplace retiene el pedido y paga lo que CommerceDisputes decida. La comunidad responde a través de un titular de la posición que la gobernanza eligió en SBTPermissions (o la autoridad): acepta el reclamo (`acceptClaim`), ofrece un monto menor (`offerClaim`) o manda el reclamo al jurado con evidencia (`sendClaimToJury`, y la comunidad paga el arbitraje). El comprador entonces acepta la oferta (`acceptClaimOffer`) o la manda al jurado (`rejectClaimOffer`, y el comprador paga el arbitraje). Una comunidad que calla pasado su plazo paga el reclamo; un comprador que calla acepta la oferta; cualquiera cierra el reclamo vencido con `closeExpiredClaim`. Los plazos son de 3 días por defecto y son ajustes de gobernanza en ParamController. El jurado solo elige uno de los dos montos (el reclamo, o la oferta de la comunidad, cero si no hubo) y nunca otro; si se niega a fallar, el resultado es el que habría dado el silencio. Los jurados de la comunidad nunca juzgan un reclamo comercial, porque la comunidad es la vendedora. Una salida de emergencia de gobernanza puede finalizar una disputa luego de que el árbitro tuvo 90 días para fallar, o cancelarla y reabrir el reclamo.

```mermaid
sequenceDiagram
    participant B as Comprador
    participant M as Marketplace
    participant SC as StoreCatalog
    participant S as Tendero (titular de posición)
    participant CD as CommerceDisputes
    participant ARB as Árbitro externo
    participant RR as RevenueRouter

    B->>M: purchase(offerId, params, maxPrice)
    M->>SC: takeUnit(offerId)
    Note over M: pago retenido en custodia

    alt Entregado
        S->>M: markOrderDelivered(orderId, positionTokenId)
        Note over M: Ventana de reclamo (3 días por defecto)
    else No entregado en el plazo de entrega
        Note over B,M: cualquiera puede llamar, cobra el comprador
        B->>M: cancelUndeliveredOrder(orderId)
        M->>B: reembolso total
        M->>SC: restoreUnit(offerId)
    end

    alt Sin reclamo, la ventana pasa
        B->>M: settleOrder(orderId) (cualquiera puede llamar)
        M->>RR: routeRevenue(token, amount, projectId)
    else Reclamo
        B->>CD: claimOrder(orderId, amount, evidenceURI)
        CD->>M: holdOrder(orderId)
        alt La comunidad acepta o calla
            S->>CD: acceptClaim(orderId, positionTokenId)
        else La comunidad ofrece menos
            S->>CD: offerClaim(orderId, offer, positionTokenId)
            B->>CD: acceptClaimOffer(orderId)
        else Jurado
            S->>CD: sendClaimToJury(orderId, evidenceURI, positionTokenId)
            CD->>ARB: createDispute
            ARB->>CD: rule(disputeId, ruling)
        end
        CD->>M: onDisputeResolved(orderId, refundAmount)
        M->>RR: routeRevenue(resto)
    end
```

- Referencias: [Marketplace](./contracts/Marketplace.md), [CommerceDisputes](./contracts/CommerceDisputes.md), [RevenueRouter](./contracts/RevenueRouter.md), [ParamController](./contracts/ParamController.md).

---

## Reservas de Alojamiento: Estancias de Corta Duración a Través de la Tienda

Para las comunidades que operan viviendas compartidas o espacios de co-living, HousingManager provee las unidades y las reglas de reserva, y la tienda provee el pago. HousingManager es un proveedor de stock del StoreCatalog; una reserva es un pedido del Marketplace y Housing no mueve dinero por sí mismo.

**Listado y Disponibilidad**: Las unidades las crea la autoridad de la comunidad (`createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)`); el dueño de la unidad es la comunidad (el token único de la unidad se acuña a la tesorería de la comunidad). Luego el gestor de la tienda publica una oferta de tipo proveedor que apunta al módulo de alojamiento y a la unidad. No hay anfitriones individuales que listen unidades. El módulo calcula el precio a partir de las fechas, la duración y las reglas de la comunidad.

**El Proceso de Reserva**: El huésped compra la oferta con `purchase(offerId, abi.encode(checkIn, checkOut), maxPrice)`. El Marketplace retiene el pago en custodia y le pide al HousingManager que cree la reserva y bloquee las fechas; el pago llega a la comunidad solo después de la estancia.

**Cancelación**: Antes del check-in el huésped puede cancelar (`cancelReservation`); el reembolso sigue la política de la comunidad en ParamController (reembolso total antes del límite, un porcentaje configurado después), con la política propia de la unidad como respaldo, y el resto se encamina al RevenueRouter. Las fechas se liberan.

**Check-in y Estancia**: El huésped hace check-in al inicio de la reserva y check-out al final; el check-out cumple el pedido. La ventana de reclamo de un pedido de alojamiento corre desde la fecha de inicio de la reserva hasta 3 días después de su fin, se haya marcado o no el check-in o el check-out. Una estancia que nadie marcó cuenta como realizada en la fecha reservada, con los mismos derechos.

**Liquidación y Reclamos**: Pasada la ventana, cualquiera puede llamar a `settleOrder` y el pago se encamina al RevenueRouter como cualquier otra venta. Si algo salió mal, el huésped puede presentar un reclamo, que requiere un árbitro conectado; una reserva no tiene reembolso automático. HousingManager no es receptor de disputas; el Marketplace sí.

> **No soportado:** la propiedad fraccionada o el tiempo compartido de las unidades no está soportado (`createUnit` acuña exactamente un token de unidad). Invertir en una casa pasa por el mismo flujo de cohortes que cualquier proyecto.

```mermaid
sequenceDiagram
    participant G as Autoridad (gobernanza/admin)
    participant SM as Gestor de la tienda
    participant GU as Huésped
    participant M as Marketplace
    participant HM as HousingManager
    participant RR as RevenueRouter

    G->>HM: createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)
    SM->>M: createOffer(oferta de proveedor para la unidad)
    GU->>M: purchase(offerId, abi.encode(checkIn, checkOut), maxPrice)
    M->>HM: consume(unitId, guest, params, amountPaid, orderId)
    HM-->>M: reservationId

    alt El huésped cancela antes del check-in
        GU->>HM: cancelReservation(reservationId)
        HM->>M: cancelFromProduct(reservationId, refundBps)
        M->>GU: reembolso
        M->>RR: routeRevenue(resto)
    else Estancia
        GU->>HM: checkIn(reservationId)
        GU->>HM: checkOut(reservationId)
        HM->>M: fulfillFromProduct(reservationId)
        Note over M: Ventana de reclamo
        GU->>M: settleOrder(orderId) (cualquiera puede llamar)
        M->>RR: routeRevenue(token, amount, projectId)
    end
```

- Referencias: [HousingManager](./contracts/HousingManager.md), [Marketplace](./contracts/Marketplace.md), [CommerceDisputes](./contracts/CommerceDisputes.md).

---

## Creación de Comunidad: Del Despliegue a la Autogobernanza

Crear una nueva comunidad Shift implica desplegar un conjunto completo de contratos y cablearlos correctamente. Esta sección explica qué sucede durante la creación de una comunidad y cómo las comunidades hacen la transición hacia la autogobernanza completa.

**Despliegue Inicial**: Un administrador o un sistema backend automatizado ejecuta los scripts de despliegue, que despliegan todos los contratos necesarios para una comunidad completa: contratos de gobernanza, módulos de verificación, infraestructura económica y sistemas de comercio. El proceso de despliegue escribe todas las direcciones de contratos en un archivo JSON estructurado, creando una única fuente de verdad para la presencia on-chain de la comunidad.

**Configuración y Cableado**: Tras el despliegue de las factories, el wizard registra la comunidad en CommunityRegistry con metadatos, inicializa los valores por defecto de ParamController (política de ingresos, tope de tenencia, comisiones), cablea las direcciones de los módulos y aplica las asignaciones de roles de AccessManager. Estos ajustes iniciales arrancan la comunidad pero pueden cambiarse luego mediante la gobernanza.

**Contrato de Estados del Wizard de Despliegue (staging)**: El flujo de despliegue del Manager sigue una secuencia estricta de seis estados, sin rama de arranque basada en propuestas:
1. `PRECHECKS`
2. `PROVISION_TREASURY_SAFE`
3. `DEPLOY_STACK`
4. `CONFIGURE_ACCESS_PERMISSIONS`
5. `FINALIZE_AUTHORITY_MODE`
6. `VERIFY_DEPLOYMENT`

La ejecución se considera exitosa solo después de que se confirma el modo de autoridad seleccionado y pasan las verificaciones.

Semántica de cada paso:
1. `PRECHECKS`: validar signer/red/infraestructura compartida/fondos.
2. `PROVISION_TREASURY_SAFE`: crear el AccessManager y el Safe de tesorería de la comunidad en una transacción. No hay lanzamiento sin el Safe: la tesorería siempre es un Safe, y el wizard lo exige.
3. `DEPLOY_STACK`: seis transacciones que despliegan el bytecode de los contratos a través de las factories de las capas Governance/Verification/Economic/Commerce/Coordination.
4. `CONFIGURE_ACCESS_PERMISSIONS`: tres transacciones: registrar la comunidad con sus valores de ParamController; instalar la guarda de tesorería en el Safe; y configurar roles, fundadores, miembros iniciales y conexiones entre módulos.
5. `FINALIZE_AUTHORITY_MODE`: transferir los derechos de admin a la gobernanza Timelock en una transacción (`Governance-managed`; el Safe ya es del Timelock desde que se instaló su guard) o confirmar que la configuración dejó al deployer como admin activo para staging (`Admin-managed`, sin transacción).
6. `VERIFY_DEPLOYMENT`: verificaciones de paridad contra el estado de despliegue por etapas esperado para el modo de autoridad seleccionado; una verificación que no puede leerse falla de forma cerrada.

**Distribución de Tokens a Fundadores**: Para habilitar la toma inicial de decisiones, el proceso de despliegue acuña MembershipTokens a los miembros fundadores en un solo `batchMint` (ver la [guía de fundadores del Deploy Wizard](./guides/Deploy-Wizard-Founders.md)); los fundadores se autodelegan en su primera recepción. Esto les da el poder de voto para iniciar las operaciones de gobernanza, elegir a los verificadores iniciales y definir las primeras ValuableActions de la comunidad. Con el tiempo, a medida que más miembros contribuyen con trabajo verificado, el poder de gobernanza se distribuye naturalmente de forma más amplia.

**Autoridad Después del Despliegue**: En las comunidades `Governance-managed`, los cambios privilegiados posteriores pasan por ShiftGovernor y Timelock. En las comunidades de staging `Admin-managed`, el deployer conserva la superficie de admin activa para que las pruebas, el QA y la validación de contratos puedan avanzar sin repetidas rondas de gobernanza. El estado de los contratos y el cableado de roles permanecen on-chain y auditables en ambos modos.

**Puntos de Integración**: Los sistemas externos—frontends, indexadores, apps móviles—deben resolver el estado de la comunidad desde lecturas de la cadena y eventos emitidos primero, usando el JSON de despliegue como artefacto de arranque de conveniencia. Las comunidades pueden autoalojar estas integraciones y no están obligadas a depender de herramientas de administración o indexación provistas por Shift.

```mermaid
sequenceDiagram
    participant A as Admin/Backend
    participant DS as Scripts de Despliegue
    participant CR as CommunityRegistry
    participant PC as ParamController
    participant MT as MembershipToken
    participant SG as ShiftGovernor
    participant TL as TimelockController
    participant FE as Frontend/Indexador

    A->>DS: ejecutar el pipeline de despliegue por etapas (wizard del Manager o scripts)
    DS->>DS: aprovisionar el Safe de tesorería, desplegar todos los contratos
    DS->>CR: registerCommunity(...) / bootstrapCommunity(...)
    DS->>CR: setModuleAddresses(communityId, modules)
    DS->>PC: initializeDefaultParameters(communityId)
    DS->>MT: batchMint(founders[], amounts[], reason)
    DS->>DS: escribir deployments/{network}.json

    FE->>DS: leer direcciones del JSON

    rect rgb(255, 240, 240)
        Note over A,TL: Cambios Posteriores al Despliegue (Governance-managed)
        A->>SG: propose(setUint256(communityId, key, value))
        SG->>TL: queue(proposal)
        TL->>PC: setUint256(communityId, key, value)
    end
```

- Referencias: [Arquitectura](./Architecture.md), [CommunityRegistry](./contracts/CommunityRegistry.md), [ParamController](./contracts/ParamController.md), [Guía de Despliegues](../../deployments/README.md), [Scripts de Despliegue](../../scripts/hardhat/deploy-shared-infra.ts).

---

## Definición de Tipos de ValuableAction: Estableciendo Qué Trabajo Valora la Comunidad

Antes de que los trabajadores puedan enviar contribuciones para verificación, la comunidad debe definir qué tipos de trabajo reconoce y recompensa. Esto se hace mediante definiciones de tipos de ValuableAction—plantillas aprobadas por la gobernanza que especifican todo sobre una categoría de contribución.

**Por Qué la Gobernanza Controla Esto**: Los tipos de ValuableAction determinan directamente cómo se acuñan los tokens de gobernanza. Dado que el poder de gobernanza fluye del trabajo verificado, controlar qué cuenta como trabajo valioso es uno de los poderes más importantes de una comunidad. Ningún individuo—ni siquiera los administradores—puede crear nuevos tipos de acción sin aprobación de la comunidad.

**Elaboración de la Propuesta**: Un miembro de la comunidad identifica un tipo de contribución que debería reconocerse—quizás "Revisión de Código," "Organización de Eventos Comunitarios" o "Servicios de Traducción." Un miembro que tenga el SBT de miembro puede enviar la definición on-chain (`proposeValuableAction`), donde espera como pendiente hasta que la autoridad la activa, o la autoridad de la comunidad puede proponerla directamente. La definición especifica qué evidencia deben presentar los trabajadores, cuántos verificadores revisan los envíos (tamaño del panel y aprobaciones M-de-N), cuánto dura la ventana de revisión, qué MembershipTokens gana la completación exitosa, y el cooldown entre envíos aprobados y el límite de engagements concurrentes.

**El Proceso de Aprobación**: En las comunidades Governance-managed la activación sigue el flujo estándar de gobernanza: discusión en RequestHub, formalización en DraftsManager, votación a través de ShiftGovernor y ejecución a través del Timelock (`activateFromGovernance`). Esto asegura que toda la comunidad tenga voz sobre qué trabajo se reconoce. En las comunidades de staging Admin-managed el admin la activa directamente.

**Activación y Uso**: Una vez ejecutada la propuesta, el nuevo tipo de ValuableAction queda activo en ValuableActionRegistry y está disponible para que los trabajadores lo reclamen. Desde ese momento, cualquiera puede enviar evidencia de haber completado este tipo de trabajo y recibir verificación y recompensas si se aprueba.

**Modificación o Desactivación de Acciones**: Las comunidades evolucionan, y también sus necesidades. Los tipos de ValuableAction existentes pueden modificarse (`update`) o desactivarse (`deactivate`) a través de la misma ruta de autoridad. Esto puede implicar ajustar montos de recompensa, cambiar requisitos de verificación o retirar tipos de acción que ya no son relevantes.

```mermaid
sequenceDiagram
    participant M as Miembro
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant VAR as ValuableActionRegistry
    participant W as Trabajadores

    M->>RH: createRequest(communityId, "Agregar tipo de acción Revisión de Código", cid, tags)
    Note over M,RH: La comunidad discute los parámetros
    M->>DM: createDraft(requestId, acción activateFromGovernance, versionCID)
    Note over DM: La valuable action se envió primero con proposeValuableAction(params)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Período de Votación
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) luego execute(...)
    SG->>TL: execute
    TL->>VAR: activateFromGovernance(valuableActionId, proposalRef)

    Note over VAR,W: Tipo de acción ahora disponible
    W->>VAR: getValuableAction(actionId)
    W->>W: Enviar trabajo vía Engagements.submit(typeId, evidenceCID)
```

- Referencias: [ValuableActionRegistry](./contracts/ValuableActionRegistry.md), [ShiftGovernor](./contracts/ShiftGovernor.md), [Engagements](./contracts/Engagements.md).

---

## Creación de Cohortes de Inversión: Estructurando Rondas de Financiamiento Comunitario

Cuando una comunidad quiere aceptar inversión, abre una ronda: una cohorte con términos claros y uno o más hitos. Cada ronda define las condiciones bajo las cuales participan los inversores, la participación en ventas que reciben y la meta de retorno tras la cual la cohorte deja de recibir ingresos. Invertir es riesgoso y una cohorte nunca garantiza un retorno.

**Planificación de la Cohorte**: Antes de proponer una cohorte, los miembros de la comunidad suelen discutir la necesidad de financiamiento: ¿Cuánto capital se requiere, y cuál es el mínimo que todavía tiene sentido? ¿Qué proyecto financia, o es para todo el emprendimiento? ¿Qué participación en ventas y qué meta de retorno son realistas dado el riesgo? ¿Qué hitos liberan cada tramo? ¿Qué dice la declaración de riesgo en lenguaje claro? Estas discusiones ocurren en RequestHub antes de la formalización.

**La Propuesta de Gobernanza**: Un miembro crea una propuesta para abrir la ronda mediante `InvestmentCohortManager.createRound(RoundTerms)`: el proyecto (`projectId`, 0 para todo el emprendimiento), la participación en ventas para el monto objetivo completo (`shareBps`), la meta de retorno en puntos base del capital invertido (al menos 10000, es decir 100%), los montos objetivo y mínimo, el plazo, la ventana de objeción, los tramos (el tramo 0 se libera al cierre) con una fecha límite y un hash de hito por cada tramo posterior, y el hash de los términos y la declaración de riesgo que cada inversor debe aceptar. La participación se verifica contra el tope de inversores por venta (`INVESTOR_SHARE_CAP_BPS`), y la cantidad de cohortes activas está limitada por una política de ParamController. Una ronda con hitos necesita que el árbitro de la comunidad esté configurado. Esto pasa por el proceso completo de gobernanza en comunidades Governance-managed; el admin lo llama directamente en comunidades Admin-managed.

**Ejecución del Timelock**: Una vez aprobada y ejecutada, la cohorte existe en CohortRegistry (el manager la crea allí) y la ronda queda abierta a la inversión.

**Incorporación de Inversores**: Los inversores entran con `invest(cohortId, amount, acceptedTermsHash, metadata)`: su dinero queda en el escrow de la ronda y reciben un SBT de Inversión con un peso igual al monto, de modo que participan en los ingresos de la cohorte en proporción a él. Nadie puede invertir por encima del monto objetivo. Cualquiera cierra la ronda una vez alcanzado el monto objetivo o vencido el plazo; por debajo del mínimo fracasa y los inversores retiran todo.

**Ciclo de Vida de la Cohorte**: Tras el cierre, el tramo 0 llega al Safe y la cohorte cobra su participación sobre el dinero liberado. Cada hito libera el siguiente tramo, salvo que una mayoría de inversores objete y el jurado falle a su favor. Cuando la cohorte alcanza su meta de retorno se marca como completada y deja de recibir ingresos. No hay interruptor manual de activación, y reemplazar los contratos que pagan a una cohorte requiere la aprobación de sus inversores ([InvestorApproval](./contracts/InvestorApproval.md)).

```mermaid
sequenceDiagram
    participant M as Miembro
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant ICM as InvestmentCohortManager
    participant CR as CohortRegistry
    participant I as Inversores

    M->>RH: createRequest(communityId, "Crear cohorte Serie A", cid, tags)
    Note over M,RH: Discutir: participación, meta de retorno, hitos, declaración de riesgo
    M->>DM: createDraft(requestId, acción createRound, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Período de Votación
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) luego execute(...)
    SG->>TL: execute
    TL->>ICM: createRound(RoundTerms)
    ICM->>CR: createCohort(...)

    Note over CR,I: Ronda ahora abierta a inversión (escrow)

    loop Ventana de Inversión
        I->>ICM: invest(cohortId, amount, acceptedTermsHash, metadata)
        ICM->>CR: addInvestment(cohortId, investor, amount, tokenId)
    end

    I->>ICM: closeRound(cohortId) (cualquiera)
    Note over CR: Tramo 0 liberado; el reparto de ingresos corre a medida que se encaminan las ventas
```

- Referencias: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [RevenueRouter](./contracts/RevenueRouter.md), [Tokenomics](./Tokenomics.md).

---

## Publicación de Cursos y Credenciales: Construyendo un Ecosistema de Aprendizaje

Las comunidades pueden crear rutas de aprendizaje estructuradas donde los miembros obtienen credenciales al completar cursos y pasar la verificación. Esta sección cubre cómo los instructores y administradores publican programas de credenciales.

**Diseño del Programa de Credenciales**: Un instructor o diseñador curricular identifica conocimientos o habilidades que deberían ser certificables dentro de la comunidad. Define qué representa la credencial, qué evidencia demuestra competencia y quién está calificado para verificar los envíos. Podría ser una certificación de seguridad, una insignia de habilidad técnica o la completación de un programa de capacitación. El material descriptivo (nombre, descripción, requisitos de evidencia) vive off-chain y es referenciado por el curso; on-chain un curso es un `courseId`, su verificador y una bandera de activo.

**El Proceso de Publicación**: `defineCourse(courseId, verifier, active)` está restringido a la autoridad de la comunidad: una propuesta de gobernanza en comunidades Governance-managed, o el admin en comunidades Admin-managed. `setCourseVerifier` entrega un curso a un nuevo verificador y `setCourseActive` lo cierra o lo reabre.

**Asignación de Verificadores**: A diferencia de la verificación general de trabajo que usa jurados sorteados entre verificadores electos, cada curso nombra a su propio verificador al crearse: el instructor del curso, un evaluador certificado o un contrato inteligente que califica una prueba de opción múltiple. El verificador aprueba las postulaciones de su propio curso sin necesitar el rol aprobador general, que sigue siendo un respaldo.

**Hacer Disponible la Credencial**: Una vez que el curso está definido y activo, los postulantes pueden solicitarlo. Un miembro con una postulación pendiente no puede postular dos veces al mismo curso, y un miembro que ya posee la credencial no puede volver a postular.

**El Flujo de Certificación**: Los postulantes completan el aprendizaje requerido o demuestran las habilidades requeridas, luego llaman a `applyForCredential` con su referencia de evidencia. El verificador del curso aprueba o rechaza. Los postulantes aprobados reciben un SBT de tipo CREDENTIAL que documenta su logro; un postulante rechazado puede volver a postular, y un postulante puede retirar una postulación pendiente.

```mermaid
sequenceDiagram
    participant G as Autoridad (gobernanza/admin)
    participant CM as CredentialManager
    participant V as Verificador del curso
    participant A as Postulante
    participant SBT as ValuableActionSBT

    G->>CM: defineCourse(courseId, verifier, active)
    Note over CM: Curso ahora publicado

    A->>CM: applyForCredential(courseId, evidence)

    alt Aprobado
        V->>CM: approveApplication(appId)
        CM->>SBT: mint CREDENTIAL token
        Note over A,SBT: Postulante ahora certificado
    else Rechazado
        V->>CM: rejectApplication(appId, reason)
        Note over A: Puede volver a postular
    else Retirado
        A->>CM: withdrawApplication(appId)
    end
```

- Referencias: [CredentialManager](./contracts/CredentialManager.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [PositionManager](./contracts/PositionManager.md).

---

## Creación de Tipos de Posición: Definiendo Roles Organizacionales

Antes de que alguien pueda postular a una posición como "Moderador de la Comunidad" o "Líder Técnico," la comunidad debe primero definir qué implica esa posición. Este proceso controlado por la autoridad asegura que las definiciones de roles reflejen el consenso comunitario.

**Por Qué las Posiciones Necesitan Gobernanza**: Una posición es más que un título: sus puntos fijan una parte de los ingresos que la comunidad encamina a su pool de trabajadores. Crear un tipo de posición es, por lo tanto, una decisión significativa. En las comunidades Governance-managed pasa por una propuesta; en las comunidades de staging Admin-managed el admin la llama directamente.

**Diseño de la Posición**: Un miembro de la comunidad identifica una necesidad organizacional y redacta el rol: su identificador (`roleTypeId`), sus puntos y las responsabilidades y calificaciones, que se documentan off-chain en la solicitud y el borrador.

**La Propuesta de Gobernanza**: La definición de la posición se envía como una propuesta de gobernanza a través del flujo estándar: discusión en RequestHub, formalización en DraftsManager, votación en ShiftGovernor y ejecución por el Timelock de `definePositionType`.

**Registro y Disponibilidad**: Una vez aprobado, el tipo de posición se almacena en PositionManager y los miembros pueden postular a él (`applyForPosition`). Pueden existir múltiples titulares del mismo tipo de posición (por ejemplo, varios moderadores). La comunidad puede limitarlos con `setPositionTypeCap`; un tipo lleno no admite nuevas solicitudes ni asignaciones.

**Instancias de Posición vs Tipos**: Crear un tipo de posición no llena el rol. Una instancia de posición es el token POSITION acuñado cuando se aprueba una postulación, y se registra en el RevenueRouter en el mismo momento.

```mermaid
sequenceDiagram
    participant M as Miembro
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant PM as PositionManager
    participant A as Postulantes

    M->>RH: createRequest(communityId, "Crear tipo de posición Moderador", cid, tags)
    Note over M,RH: Discutir: responsabilidades, calificaciones, puntos
    M->>DM: createDraft(requestId, acción definePositionType, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Período de Votación
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) luego execute(...)
    SG->>TL: execute
    TL->>PM: definePositionType(roleTypeId, points, active, membershipGrant)

    Note over PM: Tipo de posición ahora definido

    A->>PM: applyForPosition(roleTypeId, evidence)
```

- Referencias: [PositionManager](./contracts/PositionManager.md), [ValuableActionSBT](./contracts/ValuableActionSBT.md), [ShiftGovernor](./contracts/ShiftGovernor.md).

---

## Configuración de la Comunidad: Ajustando Parámetros a Través de la Gobernanza

Después de que se crea una comunidad, todos los cambios de configuración deben fluir a través de la gobernanza. Esta sección explica cómo las comunidades modifican sus parámetros operativos—duraciones de votación, reparto económico, reglas de elegibilidad y más.

**Qué Puede Configurarse**: ParamController almacena parámetros por comunidad que otros módulos leen: la política de ingresos (tope de inversores y parte de trabajo), la ventana de objeción de monedas, límites de cohortes, la comisión de redención, el tope de tenencia, límites de paneles de verificadores y de elecciones, la política de cancelación de alojamiento y ajustes similares de módulos. Cada parámetro afecta cómo opera la comunidad. Los ajustes de votación (delay, período, umbral, quórum) no son valores de ParamController: pertenecen a ShiftGovernor y cambian mediante una propuesta que llama a los setters propios del Governor.

**Propuesta de Cambios**: Un miembro de la comunidad identifica un parámetro que debería ajustarse—quizás los períodos de votación son demasiado cortos para una deliberación meditada, o la asignación de tesorería debería aumentar para financiar nuevas iniciativas. Crea una propuesta de gobernanza que especifica la clave del parámetro, el nuevo valor (por ejemplo `ParamController.setUint256(communityId, key, value)` o un setter dedicado como `setRevenuePolicy`) y la justificación del cambio.

**Evaluación de Impacto**: Durante el período de discusión y votación, la comunidad considera las implicaciones. Cambiar la duración de votación afecta todas las propuestas futuras. Ajustar el reparto de ingresos afecta la compensación de los trabajadores y los retornos de los inversores. Estas discusiones aseguran que los cambios se hagan con reflexión.

**Ejecución y Efecto**: Una vez aprobado y ejecutado a través del Timelock, ParamController actualiza el parámetro. El cambio toma efecto inmediatamente para la mayoría de los parámetros, aunque algunos cambios (como el timing de gobernanza) pueden aplicar solo a las propuestas creadas después del cambio.

**Una Sola Regla para Cada Cambio**: Toda propuesta pasa por los mismos ajustes del Governor y el delay del Timelock; no hay vía rápida separada ni clase de supermayoría, y las escrituras de parámetros son inmediatas una vez que el Timelock las ejecuta. Las comunidades que necesitan un quórum o período de votación distinto cambian los ajustes del Governor mediante una propuesta.

**Registro de Auditoría**: Cada cambio de parámetro emite un evento on-chain y lo ejecuta el Timelock, por lo que puede rastrearse hasta la propuesta que lo autorizó. Esto crea un historial completo de cómo han evolucionado las reglas de la comunidad, permitiendo rendición de cuentas y aprendizaje de decisiones pasadas.

```mermaid
sequenceDiagram
    participant M as Miembro
    participant RH as RequestHub
    participant DM as DraftsManager
    participant SG as ShiftGovernor
    participant TL as Timelock
    participant PC as ParamController
    participant Modules as Módulos Afectados

    M->>RH: createRequest(communityId, "Cambiar la parte de trabajo", cid, tags)
    Note over M,RH: Discutir implicaciones
    M->>DM: createDraft(requestId, acción setRevenuePolicy, versionCID)
    M->>DM: escalateToProposal(draftId, false, description)
    DM->>SG: propose(...)

    loop Período de Votación
        M->>SG: castVote(proposalId, support)
    end

    M->>SG: queue(...) luego execute(...)
    Note over TL: Aplica el delay vigente del timelock
    TL->>PC: setRevenuePolicy(communityId, investorShareCapBps, workShareBps)

    Note over PC,Modules: Parámetro actualizado
    Modules->>PC: getRevenuePolicy(communityId)
    PC-->>Modules: nueva política

    Note over Modules: Las ventas posteriores usan la nueva política
```

- Referencias: [ParamController](./contracts/ParamController.md), [ShiftGovernor](./contracts/ShiftGovernor.md), [Arquitectura](./Architecture.md).

---

## Operar la Tienda: Flujos del Gestor de la Tienda y del Tendero

La tienda la operan miembros, no una empresa. Dos tipos de posición hacen el trabajo diario y la gobernanza decide qué posiciones son: la posición de **gestor de la tienda**, cuyos titulares mantienen el catálogo, y la posición de **tendero** (entrega) que nombra cada oferta. La autoridad del AccessManager (una propuesta de gobernanza en comunidades Governance-managed, el admin en comunidades de staging Admin-managed) siempre puede hacer lo mismo, de modo que nadie queda afuera. Un miembro que quiere que se ofrezca algo abre una solicitud en RequestHub y la comunidad decide.

**Gestor de la tienda: el catálogo**: Un gestor de la tienda tiene un token de posición y pasa su id en cada llamada (`positionTokenId`; 0 cuando actúa como autoridad). Puede:

- Crear una oferta (`createOffer`): tipo de stock (contado, ilimitado o un proveedor de stock como alojamiento), precio base (nunca cero) en una moneda aceptada (`currency`, 0 = la moneda de inversión), stock inicial, un `projectId` opcional, el tipo de posición que la entrega y un enlace de metadatos que describe el bien o servicio.
- Cambiar su precio o darla de baja (`updateOffer(offerId, active, basePrice, positionTokenId)`).
- Agregar o quitar unidades (`addStock`, `removeStock`) en ofertas contadas.

Solo la autoridad fija la lista de proveedores de stock permitidos (`setStockProvider`) y la apertura y el cierre de toda la tienda (`setCommunityActive`, o `pause`).

**Tendero: las entregas**: El tendero sigue los pedidos de las ofertas que su posición entrega y llama a `markOrderDelivered(orderId, positionTokenId)` cuando el bien o servicio fue entregado. Debe hacerlo antes de que termine el plazo de entrega; después, cualquiera puede ejecutar el reembolso, que siempre va al comprador. El pedido registra quién lo entregó.

**Mesa de reclamos**: La gobernanza elige, en SBTPermissions, la posición cuyos titulares responden los reclamos, y sus titulares los responden: aceptar, ofrecer un monto menor o mandar el reclamo al jurado (ver el flujo de la tienda arriba). Las sanciones, cuando hacen falta, son aparte (ver Sanciones de Posición más abajo).

**Ingresos**: Cuando una venta se liquida, el 100% del monto del pedido se encamina al RevenueRouter y se reparte según la política de ingresos de la comunidad entre trabajadores, tesorería e inversores. No hay comisión de plataforma ni comisión de vendedor. Primero se paga a los inversores, solo con ventas en la moneda de inversión; si la oferta lleva un `projectId`, las cohortes de ese proyecto cobran junto con las generales.

```mermaid
sequenceDiagram
    participant G as Autoridad (gobernanza/admin)
    participant SM as Gestor de la tienda (titular de posición)
    participant SC as StoreCatalog
    participant B as Compradores
    participant S as Tendero (titular de posición)
    participant M as Marketplace

    G->>SC: setStockProvider(provider, true) (solo para ofertas de proveedor)
    SM->>SC: createOffer(params, positionTokenId)
    Note over SC: La oferta ya está publicada

    opt Actualizar, reponer o dar de baja
        SM->>SC: updateOffer(offerId, active, basePrice, positionTokenId)
        SM->>SC: addStock(offerId, units, positionTokenId)
    end

    B->>M: purchase(offerId, params, maxPrice)
    S->>M: markOrderDelivered(orderId, positionTokenId)
```

- Referencias: [Marketplace](./contracts/Marketplace.md), [CommerceDisputes](./contracts/CommerceDisputes.md), [RevenueRouter](./contracts/RevenueRouter.md), [Matriz de roles de acceso](./guides/Access-Role-Matrix.md).

---

## Sanciones de Posición: Suspender los Ingresos de una Posición

Una posición le paga a su titular una parte de los ingresos de la comunidad. Cuando un titular actúa contra la comunidad, el miembro que tiene la posición de coordinación (según lo configurado en SBTPermissions), o la autoridad, puede sancionar el token de la posición (`sanction(positionTokenId, reason, tokenId)`; nadie sanciona su propia posición). La sanción se aplica de inmediato: no hay aviso, período de gracia ni duración.

**Qué toca**: Solo la parte de ingresos de esa posición. Mientras la posición está suspendida, su parte va a la tesorería de la comunidad, nunca a otras posiciones. Los inversores, las inversiones y lo que el titular ya ganó no se tocan, y el RevenueRouter lo mantiene reclamable.

**Cómo termina**: La sanción dura hasta que la gobernanza la levanta (`lift`, restringido a la autoridad, que en comunidades Governance-managed es una propuesta de gobernanza) o la posición se revoca. La única apelación es esa propuesta; cualquier compensación es una propuesta ordinaria de gasto de tesorería. Revocar una posición es siempre una decisión de gobernanza aparte.

```mermaid
sequenceDiagram
    participant C as Titular de la posición de coordinación (o autoridad)
    participant PS as PositionSanctions
    participant RR as RevenueRouter
    participant GV as Gobernanza

    C->>PS: sanction(positionTokenId, reason, tokenId)
    PS->>RR: suspende la parte de la posición
    Note over RR: Su parte va a la tesorería
    GV->>PS: lift(positionTokenId) (apelación)
    PS->>RR: reanuda la parte de la posición
```

- Referencias: [RevenueRouter](./contracts/RevenueRouter.md), [PositionManager](./contracts/PositionManager.md), [Arquitectura](./Architecture.md).
