# Contrato VerifierElection

## 🎯 Propósito y rol

El contrato VerifierElection gestiona **quién posee poder de verificador** en una comunidad. No aplica staking ni bonding: la gobernanza (a través del AccessManager) define, agrega, elimina, ajusta y bloquea verificadores, y la comunidad también puede realizar elecciones ponderadas por tokens cuyos ganadores se incorporan al padrón. Los verificadores que gestiona son los **verificadores de engagement**: VerifierManager los sortea para jurados de engagement y paneles de apelación. No se utilizan para aprobaciones de credenciales ni de posiciones (CredentialManager tiene verificadores por curso; PositionManager está controlado por la gobernanza).

Una instancia atiende a una comunidad: `communityId` es un valor inmutable definido en el despliegue, y cada función lee y escribe únicamente esa comunidad.

## 🏗️ Arquitectura central

### Estado y conexiones

```solidity
IVPT1155 public immutable vpt;                    // VerifierPowerToken1155 de esta comunidad
uint256 public immutable communityId;
IElectionParams public immutable paramController; // reglas de elección (ELECTION_MAX_SEATS, ...)
address public immutable communityRegistry;       // resuelve el token de membresía usado como peso de voto

struct VerifierSet { uint64 lastUpdated; string lastReasonCID; }
VerifierSet public verifierSet;
// bloqueos: bannedVerifiers(address), bannedTimestamp(address)
```

> **Padrón canónico único (SHI-135).** El padrón en sí **no** se almacena aquí. El padrón activo de `VerifierPowerToken1155` es la única fuente de verdad: `getVerifierSet()`, `getEligibleVerifiers()`, `getCommunityStats()` y la selección de jurados (`VerifierManager`) lo leen, de modo que los totales siempre coinciden con el `totalSupply()` del token. Esto se cumple para toda ruta que modifique un saldo: `setVerifierSet`, `addVerifier`, `removeVerifier`, `adjustVerifierPower`, `banVerifiers`, `finalize` y las llamadas directas al token por los roles autorizados del token. Los bloqueos son estado de la elección y se filtran de la elegibilidad. Los eventos de elección solo los emite este contrato; un mint directo en el token emite únicamente `VerifierGranted`/`VerifierRevoked` del token.

### Modelo de autoridad

Todas las funciones de gestión están `restricted` por el AccessManager de la comunidad, y la matriz en `apps/web/lib/deploy/access-matrix.json` las asigna a `ADMIN` (la gobernanza, o el administrador desplegador antes del traspaso). VerifierElection posee el rol del token (`VPT_ELECTION_POWER_ROLE`) que le permite acuñar y quemar poder de verificador, y es el único titular: ninguna otra ruta acuña poder de verificador. **No existe un padrón por defecto** ni un modo en que "todo miembro es verificador"; un verificador existe solo porque la gobernanza o una elección otorgó poder a esa dirección.

## ⚙️ Funciones y lógica clave

### Gestión del padrón

| Función | Qué hace |
|----------|--------------|
| `setVerifierSet(address[] addrs, uint256[] weights, string reasonCID)` | Reemplaza todo el padrón: acuña o quema para igualar los pesos objetivo y quema a cada miembro del padrón del token que no esté en el nuevo conjunto. Rechaza un conjunto vacío, pesos en cero, direcciones repetidas y direcciones bloqueadas. |
| `addVerifier(address verifier, uint256 power, string reasonCID)` | Agrega UN verificador sin tocar el resto del padrón. Revierte si la dirección ya tiene poder, si el poder es cero o si está bloqueada. Emite `VerifierAdded`. |
| `removeVerifier(address verifier, string reasonCID)` | Elimina UN verificador quemando todo su poder; no lo bloquea. Revierte si la dirección no es un verificador. Emite `VerifierRemoved`. |
| `adjustVerifierPower(address verifier, uint256 newPower, string reasonCID)` | Acuña o quema para alcanzar `newPower` para un verificador (0 lo elimina). No se permite para direcciones bloqueadas. Emite `VerifierPowerAdjusted`. |

`reasonCID` es un puntero IPFS a la justificación y se almacena como el último motivo (en todas las funciones del roster salvo `adjustVerifierPower`) y en los eventos del token.

### Disciplina (sanción sin staking)

- `banVerifiers(address[] offenders, string reasonCID)`: marca como bloqueado a cada infractor, registra la marca de tiempo y quema todo su poder. Emite `VerifiersBanned`.
- `unbanVerifier(address verifier, string reasonCID)`: levanta el bloqueo (a la dirección se le debe otorgar poder nuevamente para ejercer). Emite `VerifierUnbanned`.

Las sanciones las decide la gobernanza con base en evidencia. `Engagements.finalizeVerification` reporta a los jurados cuyo voto difirió del resultado final (véase Engagements), y la gobernanza elige entre no hacer nada, `removeVerifier` (pierde el token) o `banVerifiers`. No hay staking, bonding ni slashing automático.

### Ciclo de vida de la elección (SHI-225)

`createElection(seats, applyWindow, voteWindow, metadataCID)` (restricted) abre una elección y toma una instantánea del reloj del token de membresía (una marca de tiempo Unix en segundos). Las reglas residen en ParamController (`ELECTION_MAX_SEATS`, `ELECTION_MIN_WINDOW`, `ELECTION_MIN_CANDIDATE_VOTES`; `0` desactiva cada regla).

- `applyAsCandidate(electionId, platformCID)`: dentro de la ventana de postulación, una vez por dirección, sin bloqueo, y con al menos `ELECTION_MIN_CANDIDATE_VOTES` votos de membresía en la instantánea cuando esa regla está definida. Con esa regla, postularse en el mismo segundo en que se creó la elección revierte, porque el poder de ese segundo todavía no es definitivo; funciona desde el segundo siguiente.
- `vote(electionId, candidate)`: después de que cierran las postulaciones y antes de `voteEnd`; un voto por votante. El peso son los **votos del token de membresía** del votante en la instantánea, por lo que la elección está ponderada por tokens, no es un miembro un voto, y los miembros deben delegar para contar.
- `finalize(electionId)`: cualquiera, después de `voteEnd`. Los primeros `seats` candidatos según el conteo (se omiten los bloqueados y los de cero votos) reciben poder `1` cada uno mediante el mismo efecto que `setVerifierSet`, **que reemplaza todo el padrón**. Sin ganadores elegibles, el padrón no cambia. Emite `ElectionFinalized`.

Los puestos no vencen: reemplazar o eliminar verificadores es una acción de gobernanza o una nueva elección.

Eventos: `ElectionCreated`, `CandidateApplied`, `ElectionVoteCast`, `ElectionFinalized`. Vistas: `getElection`, `getCandidates`, `tally`, `hasVoted`, `electionCount`. El constructor recibe `(manager, vpt, communityId, paramController, communityRegistry)`; el token de membresía se lee del registro.

### Vistas

- `getVerifierSet()`: padrón, poderes, poder total, marca de tiempo de la última actualización y CID del motivo
- `getVerifierStatus(address)`: `(isVerifier, power, isBanned)`
- `getEligibleVerifiers()`: miembros del padrón con poder y sin bloqueo (de donde sortea VerifierManager)
- `getBanInfo(address)`, `bannedVerifiers(address)`, `bannedTimestamp(address)`
- `getCommunityStats()`: total de verificadores, verificadores activos (iguales), poder total, poder promedio

## 🛡️ Características de seguridad

- Toda función que modifica estado, excepto `applyAsCandidate`, `vote` y `finalize`, está restringida mediante el AccessManager; esas tres son abiertas, pero están acotadas por las ventanas de la elección, un voto por votante, los pesos de la instantánea y la regla de votos mínimos.
- Una dirección bloqueada no puede recibir poder mediante `setVerifierSet`, `addVerifier`, `adjustVerifierPower` ni por ganar una elección.
- Los titulares no pueden transferir el poder de verificador; solo el `adminTransfer` restringido del token puede moverlo (véase VerifierPowerToken1155).
- Los poderes de la gobernanza se limitan al padrón de verificadores; no afectan directamente los resultados de los engagements.

## 🔗 Puntos de integración

- **VerifierPowerToken1155**: autoridad de mint/burn y padrón canónico.
- **VerifierManager**: lee `getEligibleVerifiers()` y `getVerifierStatus()` para los sorteos de jurados. Lee la lista cuando se envía un trabajo o una apelación: un verificador que se agrega, se elimina o se bloquea después no cambia un jurado que ya se pidió. La cantidad de verificadores limita el tamaño de los paneles, ver [JuryRandomness](JuryRandomness.md#límites-aceptados).
- **ParamController**: `ELECTION_MAX_SEATS`, `ELECTION_MIN_WINDOW`, `ELECTION_MIN_CANDIDATE_VOTES` (se leen con `getUint256`; `0` desactiva una regla). Estas tres son las únicas claves que lee este contrato. Las claves de tamaño de panel y mínimo, `VERIFIER_PANEL_SIZE` y `VERIFIER_MIN`, no las consume ningún contrato: el tamaño del panel y el quórum provienen de cada ValuableAction (`panelSize`, `jurorsMin`).
- **CommunityRegistry**: resuelve el token de membresía cuyos votos ponderan las elecciones.

## 📊 Modelo económico

El poder de verificador no es un activo económico: no puede comprarse, venderse ni stakearse, y poseerlo no paga nada por sí mismo. Los incentivos por verificar son independientes:

- **Crédito y pago**: la gobernanza puede designar una ValuableAction como "verificar engagements" para que los jurados que coinciden con el resultado final reclamen un crédito de verificación; el pago en dinero a los verificadores se hace otorgándoles una POSITION en PositionManager (RevenueRouter paga las posiciones). El token de la comunidad nunca es una recompensa para verificadores.
- **Sanción**: eliminar o bloquear, decidido por la gobernanza.

> **Reputación de precisión del verificador:** la calcula el indexador y la muestra el roster del Manager. Es independiente de la reputación del trabajador de engagements ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279), aún planificada).

> **Perfil entre comunidades:** el perfil público del Manager agrega lo que una wallet obtuvo en cada comunidad. Reputación "portable" significa que lo que una wallet obtuvo en una comunidad es público y verificable desde cualquier otra (los tokens soulbound se leen on-chain); no es un cambio de protocolo ni un puntaje compartido on-chain.

## 🎛️ Ejemplos de configuración

```solidity
// Bootstrap: la gobernanza siembra a los verificadores fundadores en una sola llamada
verifierElection.setVerifierSet(founders, powers, "QmFoundingSet...");

// Hacer crecer el padrón de a un verificador (sin reenviar todo el conjunto)
verifierElection.addVerifier(newVerifier, 1, "QmAdmission...");

// Respuesta de calidad
verifierElection.adjustVerifierPower(verifier, 1, "QmAdjustment...");
verifierElection.removeVerifier(verifier, "QmRemoval...");
verifierElection.banVerifiers(offenders, "QmDisciplinaryAction...");
```

## QA: cómo probar (Base Sepolia)

1. Como admin/timelock, llamar a `addVerifier(newWallet, 1, "qm...")` (o `adjustVerifierPower(newWallet, 100, "qm...")`).
2. `getVerifierSet()`, `getEligibleVerifiers()`, `getCommunityStats()` aquí y `getCommunityVerifiers(0,50)` en el VPT listan todos a `newWallet`; los totales igualan `vpt.totalSupply()`.
3. Enviar engagements hasta que la billetera sea seleccionada como jurado (o hasta que el tamaño del panel iguale la cantidad de elegibles). Cada envío paga su sorteo en la moneda nativa.
4. `removeVerifier(newWallet, "qm...")` la elimina de todas las vistas; bloquear, luego desbloquear y volver a otorgar poder la restablece solo después de volver a otorgarlo.

---

VerifierElection mantiene el poder de verificador bajo control de la comunidad sin bonding: la gobernanza y las elecciones deciden quién verifica, y la gobernanza decide qué ocurre con quienes verifican de forma incorrecta.
