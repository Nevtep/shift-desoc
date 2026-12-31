# Contrato MembershipTokenERC20Votes

## 🎯 Propósito y Función

**MembershipTokenERC20Votes** es el token de gobernanza de una comunidad Shift. Se emite como recompensa por contribuciones verificadas (y por la asignación inicial de los fundadores durante el bootstrap); el contrato no tiene mecanismo de venta ni de compra. El poder de voto es el poder ERC20Votes del token en el snapshot de una propuesta.

**Principio central**: el poder de voto está pensado para ganarse mediante contribución, y **ningún tenedor debe acumular una participación dominante**: se rechazan las emisiones y transferencias que dejarían al destinatario por encima del tope de tenencia (SHI-285).

El token es un token ERC20Votes estándar y **transferible**, con permit EIP-2612. Nada en el contrato bloquea las transferencias, de modo que los tokens pueden enviarse entre wallets y adquirirse fuera del protocolo. El protocolo no lo vende, no hay mercado secundario del protocolo, y el tope de tenencia y la compuerta de credencial de miembro (SHI-243) son los únicos límites sobre quién acumula poder. La resistencia a Sybil es solo la que aporta esa compuerta de miembros.

## 🏗️ Arquitectura Central

```solidity
contract MembershipTokenERC20Votes is ERC20, ERC20Permit, ERC20Votes, AccessManaged {
    uint64 public constant MINTER_ROLE = Roles.MEMBERSHIP_TOKEN_MINTER_ROLE;          // 11
    uint64 public constant GOVERNANCE_ROLE = Roles.MEMBERSHIP_TOKEN_GOVERNANCE_ROLE;  // 12

    uint256 public constant MAX_SUPPLY = 100_000_000 ether;
    uint256 public immutable communityId;
    IParamController public immutable paramController;   // política del tope de tenencia
    uint256 public holderCount;                           // cuentas con >= MIN_MEMBER_BALANCE
    uint256 public constant MIN_MEMBER_BALANCE = 1 ether;
}
```

El control de acceso usa **AccessManager** de OpenZeppelin (`AccessManaged` y `restricted`), no `AccessControl`. Los ids de rol de arriba son ids de rol de AccessManager; el AccessManager de la comunidad decide qué cuentas los tienen y qué selectores pueden llamar. El constructor exige un AccessManager distinto de cero y un ParamController con código.

### Autoridad

| Función | Rol de AccessManager | Notas |
| --- | --- | --- |
| `mint`, `batchMint` | `MEMBERSHIP_TOKEN_MINTER_ROLE` | Conectado al módulo Engagements; `BootstrapCoordinator` toma el rol prestado de forma temporal para el `batchMint` de los fundadores |
| `emergencyBurn` | `MEMBERSHIP_TOKEN_GOVERNANCE_ROLE` | Solo gobernanza |

No existe rol `PAUSER`: el token no se puede pausar, por lo que las transferencias y la delegación siempre funcionan y la gobernanza no puede quedar bloqueada.

## ⚙️ Funciones y Lógica Clave

### Emisión

```solidity
function mint(address to, uint256 amount, string calldata reason) external restricted
function batchMint(address[] calldata recipients, uint256[] calldata amounts, string calldata reason) external restricted
```

- Revierte con un destinatario cero, un monto cero, o si el total superaría `MAX_SUPPLY` (100M de tokens).
- Emite `MembershipTokenMinted(recipient, amount, minter, reason)`.
- No hay suministro inicial ni vía de compra. Los tokens entran en circulación mediante el rol de minter: Engagements acuña la recompensa de membresía cuando se aprueba el trabajo, y el bootstrap de fundadores del wizard de despliegue acuña la asignación inicial.
- **Unidades**: el token tiene 18 decimales, y un token es un voto. `mint`, `batchMint`, `INITIAL_MEMBERSHIP_TOKENS` y el `membershipGrant` de una posición usan unidades (`10e18` son 10 tokens). El `membershipTokenReward` de una acción usa tokens enteros (`10`), y Engagements lo convierte.
- `batchMint` comprueba el tope de tenencia una sola vez al terminar todo el lote, por lo que el orden de los destinatarios no importa.
- Cuando el tope rechaza la emisión de una recompensa, el módulo Engagements no revierte la aprobación: omite la recompensa en tokens y emite `MembershipRewardSkipped`, de modo que el tope nunca bloquea la resolución del trabajo.

### Tope de tenencia (SHI-285)

El tope limita **tenencias**, y se aplica cuando se adquieren tokens por emisión o por transferencia (`_update`):

```solidity
error HoldingCapExceeded(address holder, uint256 balance, uint256 maxAllowed);
```

- El saldo del destinatario no debe superar `maxShareBps` de `totalSupply()` después de la operación. Por defecto **3333 bps (33,33%)**, que se lee de ParamController (`MAX_VOTING_SHARE_BPS`, rango aceptado de 2500 a 4999 bps).
- **Regla de bootstrap**: el tope se aplica solo cuando al menos `CAP_MIN_MEMBERS` cuentas tienen al menos 1 token (por defecto **4**). Por debajo de eso el tope no se aplica. En una transferencia que reduce el número de tenedores se usa el mayor de los conteos antes/después, para que consolidar miembros no permita eludir el umbral.
- Ambos valores se leen de ParamController en cada emisión y transferencia (`0` o sin definir usa 3333 / 4) y los cambia el timelock de la comunidad; ver [ParamController](./ParamController.md). La dirección del controlador es inmutable en el token.
- Limita **solo la adquisición**. Un tenedor que supera el tope de forma pasiva (quemas, `emergencyBurn` de otros, crecimiento del suministro) se tolera; el tope bloquea la adquisición activa.
- **No** limita los votos delegados. La delegación es una decisión voluntaria y revocable, y el poder delegado cuenta completo al votar (no hay recorte en el conteo de votos). Con el quórum de 51% de [ShiftGovernor](./ShiftGovernor.md), y sin delegación, hacen falta al menos dos tenedores para aprobar una propuesta.

### Delegación

```solidity
function delegate(address delegatee) public            // heredada de ERC20Votes
function delegateBySig(...) public                     // delegación sin gas
```

- Un tenedor que nunca delegó se **auto-delega automáticamente en la primera recepción distinta de cero** (SHI-203), de modo que un miembro recién acuñado puede votar y proponer de inmediato y cuenta en el siguiente snapshot de propuesta.
- Una transferencia de valor cero es inerte, y un `delegate(address(0))` deliberado (quitar la delegación) se respeta: el tenedor no se vuelve a delegar después (SHI-285).
- Los snapshots históricos (`getPastVotes`, `getPastTotalSupply`) son los checkpoints estándar de ERC20Votes que usa el Governor.
- Los checkpoints se registran por segundo, no por bloque (SHI-347): `clock()` devuelve `block.timestamp` y `CLOCK_MODE()` devuelve `mode=timestamp`. El poder de un segundo solo se puede leer cuando ese segundo terminó (antes revierte con `ERC5805FutureLookup`), y después ya no cambia.

### Quema de emergencia

```solidity
function emergencyBurn(address from, uint256 amount) external restricted   // GOVERNANCE_ROLE
```

Quema tokens de una cuenta (por ejemplo una wallet comprometida). Exige una dirección y un monto distintos de cero y saldo suficiente, y solo la alcanza el rol de gobernanza.

### Vistas

- `remainingSupply()`: `MAX_SUPPLY - totalSupply()`.
- `holderCount()`: número de cuentas con al menos 1 token (lo usa el tope).
- `getMinters()`: siempre devuelve un arreglo vacío. Los minters son miembros de un rol de AccessManager y no son enumerables en el token.

### Bootstrap de fundadores en el wizard de despliegue (SHI-231)

El wizard de despliegue del Manager tiene un paso **Fundadores y tokens iniciales**. Recoge las wallets fundadoras y una cantidad inicial (tokens enteros). La wallet de despliegue siempre recibe la misma cantidad. `BootstrapCoordinator.bootstrapInitialization` las acuña en un solo `batchMint` mientras el coordinador aún tiene `ADMIN_ROLE` (toma prestado el rol de minter durante la llamada y lo devuelve), por lo que la acuñación ocurre siempre antes del traspaso de autoridad. Los miembros que ya tienen tokens se omiten. Quien recibe tokens por primera vez se auto-delega en `_update`, así que no hace falta una transacción `delegate` aparte. Ver la [guía de fundadores del wizard](../../EN/guides/Deploy-Wizard-Founders.md) (en inglés) y [BootstrapCoordinator](./BootstrapCoordinator.md).

## 🛡️ Características de Seguridad

- **Emisión y quema controladas por AccessManager**: solo los roles configurados en el AccessManager de la comunidad pueden llamar `mint`, `batchMint` y `emergencyBurn`.
- **Tope de suministro fijo**: 100M de tokens.
- **Tope de tenencia**: bloquea la acumulación activa por encima de la participación configurada una vez alcanzado el umbral de bootstrap.
- **Sin pausa**: el contrato nunca congela transferencias ni delegación.
- **No es una defensa contra Sybil**: el tope cuenta saldos por dirección. Los límites por persona dependen de la compuerta de credencial de miembro (SHI-243), no de este token.

## 🔗 Puntos de Integración

- **ShiftGovernor** lee `getPastVotes` y `getPastTotalSupply` en el snapshot de la propuesta; el quórum de 51% es relativo al suministro total pasado. El umbral de propuesta es un único ajuste del Governor (0 en el despliegue), no un escalón basado en tokens.
- **Engagements** acuña la recompensa de membresía por trabajo aprobado (protegida con try/catch frente al tope, ver arriba).
- **BootstrapCoordinator** acuña una sola vez la asignación de los fundadores al crear la comunidad.
- **ParamController** guarda la política del tope por comunidad.

## 🎛️ Ejemplos de Configuración

### Endurecer el tope

```solidity
// Lo ejecuta el timelock de la comunidad tras una propuesta de gobernanza
paramController.setHoldingCapParams(communityId, 3000, 5);   // tope de 30% una vez que 5+ miembros tienen tokens
```

ParamController rechaza un tope que ninguna distribución de tenedores podría cumplir (`minMembers * maxShareBps < 10000`).

### Delegar en un miembro de confianza

```solidity
membershipToken.delegate(trustedMember);   // revocable en cualquier momento; cuenta completo al votar
```

---

El token porta un poder de gobernanza que se gana mediante trabajo verificado, se puede delegar libremente y no se puede acumular más allá del tope de tenencia de la comunidad.
