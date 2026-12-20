# Contrato CommunityToken

## Propósito y función

`CommunityToken` es la moneda de la comunidad. Está **siempre respaldada 1:1** por una stablecoin (USDC en Base) y guarda **solo** esa reserva: `USDC.balanceOf(token) >= totalSupply()`. No existe modo sin respaldo, ni excedente, ni "bote de tesorería" dentro del token. Es el único token de pago de la vitrina de la comunidad ([Marketplace](Marketplace.md)) y el token que distribuye el [RevenueRouter](RevenueRouter.md).

Como cada unidad se paga con un depósito, el token de la comunidad nunca puede acuñarse "de la nada" como recompensa por trabajo o verificación.

## Arquitectura central

```solidity
contract CommunityToken is ERC20, AccessManaged, Pausable, ReentrancyGuard {
    IERC20  public immutable USDC;          // activo de respaldo (nombre conservado por compatibilidad de ABI)
    uint256 public immutable communityId;
    uint256 public maxSupply;
    uint256 public constant MAX_REDEMPTION_FEE = 1000; // tope 10%, en bps
    address public treasury;                // recibe la comisión de canje (el Safe de la comunidad)
    ParamController public paramController; // fuente de la comisión de canje
}
```

- **El control de acceso** es el `AccessManager` de OpenZeppelin (`AccessManaged` + `restricted`), no `AccessControl`. El token no tiene `TREASURY_ROLE` ni `EMERGENCY_ROLE`. El único rol del token es `COMMUNITY_TOKEN_MINTER_ROLE = 8`, usado por `mintTo`.
- **Los decimales** son los del token de respaldo (`decimals()` replica `IERC20Metadata(USDC).decimals()`, leído una vez en el constructor; revierte si el activo no responde). Con USDC el token tiene 6 decimales. Acuñar y canjear son 1:1 en unidades crudas.
- **El constructor** revierte con activo de respaldo cero, tesorería cero, ParamController cero, manager cero, `communityId` cero o `maxSupply` cero.

## Funciones clave y lógica

### Acuñación

| Función | Quién | Comportamiento |
| --- | --- | --- |
| `mint(usdcAmount)` | cualquiera, `whenNotPaused` | Toma `usdcAmount` del activo de respaldo y acuña la misma cantidad cruda. Revierte por encima de `maxSupply`. Si un activo con comisión de transferencia entrega menos, solo se acuña lo realmente recibido. |
| `mintTo(to, amount)` | `restricted` (rol minter), `whenNotPaused` | Acuña a `to`, pero **quien llama debe financiarlo** con un depósito 1:1 del activo de respaldo (`transferFrom(msg.sender)`; revierte `InsufficientUSDCBalance` si el depósito es menor). La reserva nunca se diluye. |

Quien viene de fuera compra ofertas con `Marketplace.purchaseWithBacking`, que acuña y paga en una sola llamada mediante el `mint` público (no necesita rol minter).

### Canje

`redeem(tokenAmount)` (`whenNotPaused`): quema los tokens y paga `tokenAmount - fee` USDC a quien llama; la comisión va a `treasury`.

- `fee = tokenAmount * feeBps / 10000`, donde `feeBps` se lee de ParamController (`FEE_ON_WITHDRAW`, por comunidad) con tope en `MAX_REDEMPTION_FEE` (10%). No hay almacenamiento `redemptionFeeBps` ni `setRedemptionFee` en el token; la comisión cambia desde ParamController.
- `treasury` debe ser el Safe de la comunidad. Un EOA solo se acepta como interino de staging etiquetado. Cuando el Safe canjea los tokens que recibió del router, la comisión vuelve a `treasury` (él mismo), así que para el Safe es neutra.
- El canje es inmediato (sin demora ni mínimo). Solo revierte con `InsufficientUSDCBalance` si la reserva fuera menor, algo que la regla 1:1 impide.

### Vistas

- `getBackingRatio()`: `saldo USDC * 10000 / totalSupply` en bps (10000 si la oferta es 0). Con el modelo de solo reserva se mantiene en 10000.
- `calculateRedemption(tokenAmount)`: `(grossUsdc, fee, netUsdc)`.
- `getEffectiveRedemptionFee()`: la comisión vigente en bps tras el tope del 10%.

### Setters de gobernanza (todos `restricted`)

`setTreasury(address)`, `setParamController(address)`, `setMaxSupply(uint256)` (no puede bajar de la oferta actual), `pause()` y `unpause()`.

Eventos: `TokensMinted`, `TokensRedeemed`, `TreasuryUpdated`, `MaxSupplyUpdated` y los `Paused`/`Unpaused` de OpenZeppelin (`RedemptionFeeUpdated` está declarado pero ninguna función lo emite).

## Semántica de la pausa

`pause()` detiene **solo `mint`, `redeem` y `mintTo`**. Las transferencias (`transfer`, `transferFrom`) siguen habilitadas a propósito: congelarlas también congelaría los pagos del RevenueRouter que trabajadores e inversores reclaman en este token. Versiones anteriores de este documento decían que la pausa detiene todas las operaciones y transferencias; no es lo que hace el contrato.

Pausar el token no pausa los demás módulos que manejan fondos; cada uno tiene su propio interruptor (RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, InvestmentCohortManager, CohortRegistry, WorkOffers). `pause()`/`unpause()` son `restricted`: sin un rol explícito caen en el `ADMIN_ROLE` por defecto del AccessManager (el deployer en modo Admin-managed, el Timelock de la comunidad en modo Governance-managed).

## Puntos de integración

- **Marketplace:** único token de pago; `purchase` paga en tokens de la comunidad y `purchaseWithBacking` acuña desde USDC y paga de forma atómica.
- **RevenueRouter:** cada venta se enruta en este token (`routeRevenue(token, amount, projectId)`). Trabajadores e inversores reclaman en tokens de la comunidad y pueden canjearlos 1:1 (menos la comisión) a USDC.
- **Safe de tesorería:** el Safe convierte tokens de la comunidad en USDC con `redeem`. `TreasuryAdapter.buildCommunityTokenRedeemTx` construye esa llamada; el token es un token permitido y `redeem` es la única llamada que el adapter deja hacer al Safe sobre él. Ver [TreasuryAdapter](TreasuryAdapter.md) y la [guía Safe Treasury](../guides/Safe-Treasury.md).
- **Off-ramp:** convertir USDC en gasto del mundo real es externo a los contratos (propuesta, validación del TreasuryAdapter, ejecución del Safe, transferencia a una cuenta de off-ramp). La custodia, el KYC y los términos dependen del proveedor y requieren revisión legal; no se recomienda ningún proveedor y no hay código de contrato para ello.

## Modelo económico

- **Respaldo 1:1, sin rendimiento.** La reserva no se invierte y no genera nada; no hay canastas multiactivo, oráculos ni estabilización algorítmica.
- **Comisiones:** acuñar y transferir no tienen comisión de protocolo (solo gas); el canje paga la comisión de ParamController (0-10%) a la tesorería.
- **Tope de oferta:** `maxSupply` limita la emisión. La factory lo fija en `1_000_000 * 10**decimals` del token de respaldo al desplegar.
- **Invariante de reserva:** `USDC.balanceOf(token) >= totalSupply()` en todo momento, verificado por un test invariante de Foundry (`test/CommunityTokenInvariant.t.sol`). Las transferencias directas de USDC al token solo aumentan el saldo y no se contabilizan en ningún lado (no hay función para retirarlas).

## Estado de implementación

Implementado: acuñar/canjear siempre respaldado, paridad de decimales, comisión a la tesorería, tope de oferta, pausa sobre mint/redeem/mintTo, `mintTo` financiado, test invariante de reserva.

Eliminado (ya no está en el ABI): el modo sin respaldo y `backingMode()`, `depositToTreasury`, `withdrawFromTreasury`, el retiro de emergencia en dos pasos, `getAvailableTreasuryBalance`, `isEmergencyWithdrawalReady` y los `TREASURY_ROLE`/`EMERGENCY_ROLE` del token.

No forma parte del token: generación de rendimiento, respaldo multiactivo, puentes entre cadenas, voto por tenencia (`ERC20Votes`). El poder de voto de la gobernanza viene del token de membresía, no del token de la comunidad.
