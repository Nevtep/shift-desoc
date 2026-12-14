# Contrato VerifierPowerToken1155

## 🎯 Propósito y rol

El contrato VerifierPowerToken1155 mantiene el **poder de verificador por comunidad** como un token ERC-1155. El poder de verificador indica quién puede ser sorteado para **jurados de engagement y paneles de apelación** y cuánto peso tiene cuando la comunidad usa selección ponderada. No puede comprarse, adquirirse por cuenta propia ni comercializarse: solo lo acuña y quema el módulo de elección autorizado, y solo se mueve mediante una transferencia administrativa restringida.

Una instancia del token atiende a una comunidad. `communityId` es inmutable, se define en el despliegue y es también el id del token ERC-1155, por lo que no existe un argumento `communityId` por llamada.

## 🏗️ Arquitectura central

### Diseño del token

```solidity
contract VerifierPowerToken1155 is ERC1155, AccessManaged {
    uint256 public immutable communityId;   // también es el único id de token
    // balance de (account, communityId) = poder de verificador de esa cuenta
}
```

La autoridad proviene del AccessManager de la comunidad (`restricted`), no de roles dentro del contrato. La matriz en `apps/web/lib/deploy/access-matrix.json` asigna:

| Selector | Rol | Titular |
|----------|------|--------|
| `mint`, `burn`, `batchMint`, `batchBurn` | `VPT_ELECTION_POWER_ROLE` (1001) | Solo VerifierElection |
| `initializeCommunity`, `adminTransfer`, `setURI` | `ADMIN` | Gobernanza (o el administrador desplegador antes del traspaso) |

Como VerifierElection es el único titular del rol de mint, el poder de verificador se crea únicamente a través de VerifierElection (`setVerifierSet`, `addVerifier`, `adjustVerifierPower` o `finalize` tras una elección). No existe un modo de todos los miembros ni un padrón por defecto.

### Modelo de poder no transferible

`safeTransferFrom` y `safeBatchTransferFrom` siempre revierten (`TransfersDisabled`). Solo el `adminTransfer(from, to, amount, reasonCID)` restringido puede mover poder, por ejemplo para recuperar una billetera perdida; emite tanto `VerifierRevoked` como `VerifierGranted`.

## ⚙️ Funciones y lógica clave

- `initializeCommunity(string metadataURI)` (restricted): configuración única; el mint revierte con `CommunityNotInitialized` hasta que se ejecute. Emite `CommunityInitialized`.
- `mint(address to, uint256 amount, string reasonCID)` / `batchMint(...)` (restricted): otorgan poder; un monto cero o una dirección cero revierte. Emite `VerifierGranted`.
- `burn(address from, uint256 amount, string reasonCID)` / `batchBurn(...)` (restricted): revocan poder; revierte con `InsufficientBalance` si el titular tiene menos. Emite `VerifierRevoked`.
- `adminTransfer(from, to, amount, reasonCID)` (restricted): la única forma de mover poder.
- `setURI(string)` (restricted): URI base de metadatos.

`reasonCID` es un puntero IPFS a la justificación de cada otorgamiento o revocación.

### Vistas

- `hasVerifierPower(account)`: `balanceOf(account, communityId) > 0`
- `totalSupply()`: poder total de esta comunidad
- `communityInitialized()`
- `getCommunityVerifiers(startIndex, maxResults)`: porción paginada del padrón activo (`verifiers`, `powers`, `hasMore`); el orden no es estable tras las eliminaciones (swap-and-pop)
- `getCommunityStats()`: `(totalVerifiers, totalPower, averagePower)` sobre el padrón activo

## 🔗 Puntos de integración

### Padrón canónico de verificadores (SHI-135)

El padrón activo del token (`getCommunityVerifiers`, `getCommunityStats`) es el único padrón canónico de verificadores. VerifierElection deriva de él la elegibilidad, `getVerifierSet()` y las estadísticas, y VerifierManager sortea los jurados a partir de la lista de elegibles de VerifierElection. Un mint directo o el destino de un `adminTransfer` hace que la dirección sea elegible para la selección de inmediato; una dirección bloqueada permanece excluida porque VerifierElection sigue filtrando los bloqueos. Las llamadas directas al token emiten solo `VerifierGranted`/`VerifierRevoked`, no eventos de VerifierElection.

### Engagements

Engagements no lee el token directamente: solicita un jurado a VerifierManager, y VerifierManager lee el padrón elegible de VerifierElection. Un jurado debe estar en el sorteo para votar; no hay una verificación de saldo separada dentro de `Engagements.verify`.

## 📊 Modelo económico

El poder de verificador **no es un activo económico**. Poseerlo no paga nada por sí mismo y no puede stakearse, bondearse ni venderse. Las recompensas y las sanciones son independientes:

- **Recompensa**: la gobernanza puede designar una ValuableAction como "verificar engagements"; los jurados que coincidieron con el resultado final reclaman un crédito de verificación (véase Engagements). El pago en dinero a los verificadores se hace mediante una POSITION en PositionManager. El token de la comunidad nunca es una recompensa.
- **Sanción sin staking**: la gobernanza retira el poder (`removeVerifier`) o bloquea la dirección (`banVerifiers`) en VerifierElection.

> **Planificado (SHI-302):** reputación acumulada de precisión del verificador, calculada por el indexer a partir de los votos frente a los resultados finales.

## 🎛️ Ejemplos de configuración

```solidity
// Bootstrap (admin, una vez)
vpt.initializeCommunity("QmVerifierPolicy...");

// Los cambios al padrón pasan por VerifierElection, nunca directamente por el token:
verifierElection.setVerifierSet(founders, powers, "QmFoundingSet...");
verifierElection.addVerifier(newVerifier, 1, "QmAdmission...");
verifierElection.removeVerifier(verifier, "QmRemoval...");
```

---

VerifierPowerToken1155 es el registro de verificadores de la comunidad: transparente, no transferible, y modificado únicamente por el módulo de elección bajo control de la gobernanza.
