# Contrato RevenueRouter

## Propósito y función

El RevenueRouter es la **cascada de ingresos y el pool de trabajadores** de la comunidad, basados en reclamos (pull). Cada venta de la vitrina de la comunidad ([Marketplace](Marketplace.md)) se paga en el token de la comunidad y se enruta aquí completa. El router la reparte entre la **tesorería**, los **trabajadores** (por puntos de posición, que es como se pagan los salarios) y las **cohortes de inversores** (una meta de recuperación, nunca un retorno garantizado), y retiene los fondos hasta que cada beneficiario reclama.

No distribuye empujando tokens: acumula derechos y cada reclamante los retira. Reemplaza la idea anterior del CommunityVault (una bóveda de salarios con staking de tokens); no hay staking ni bóveda aparte.

Un router sirve a una comunidad (`communityId` es inmutable) y, en la práctica, a un token de pago: el token de la comunidad. `setSupportedToken` permite hasta `MAX_LISTED_TOKENS = 16` tokens, pero toda la contabilidad es por token y dentro del contrato no hay pools aislados por comunidad.

## Arquitectura central

### Cascada

Para cada llamada a `routeRevenue`, con la política leída de `ParamController.getRevenuePolicy(communityId)` = `(minTreasuryBps, minPositionsBps, spilloverTarget, splitBps)`:

```
amount
 ├─ treasuryShare  = amount * minTreasuryBps  / 10000   -> acumulado de tesorería
 ├─ positionsPool  = amount * minPositionsBps / 10000   -> índice de trabajadores (por puntos)
 └─ remaining      = amount - treasuryShare - positionsPool
      ├─ cohortes de inversores (primero la cohorte etiquetada, luego a prorrata)   -> índices de cohorte
      └─ spilloverPool = remaining - pagado a cohortes (+ posiciones sin puntos activos)
           └─ destino del spillover: 0 = posiciones, 1 = tesorería, 2 = dividido (splitBps a tesorería, resto a posiciones)
```

- `minTreasuryBps + minPositionsBps` no puede superar 10000 (lo impone ParamController). Valores por defecto que escribe ParamController al registrar el Timelock de la comunidad: 25% tesorería, 25% posiciones, spillover a la tesorería (destino 1). El pool de inversores es lo que sobra, por lo que no existe un parámetro `investorsBps`.
- Si ninguna posición tiene puntos, el pool de posiciones no se pierde: pasa al spillover y, si sigue sin asignar, a la tesorería (`SpilloverAllocated`).
- Cualquier resto por redondeo se suma al acumulado de tesorería, de modo que `tesorería + posiciones + cohortes + resto == amount`.

### Estado

```solidity
uint256 public immutable communityId;
IParamController public paramController;
ICohortRegistry  public cohortRegistry;
IValuableActionSBT public valuableActionSBT;

mapping(address => uint256) _treasuryAccrual;            // por token, retirable por la tesorería
mapping(address => uint256) _positionsIndex;             // por token, escalado 1e18, por punto
mapping(uint256 => mapping(address => uint256)) positionIndexPaid;  // tokenId => token
mapping(uint256 => mapping(address => uint256)) positionOwed;       // liquidado, sin reclamar
mapping(uint256 => mapping(address => uint256)) cohortIndex;        // cohortId => token
mapping(uint256 => mapping(address => uint256)) cohortIndexPaid;    // tokenId de inversión => token
```

## Funciones clave y lógica

### Enrutamiento (restricted, `REVENUE_ROUTER_DISTRIBUTOR_ROLE = 6`, `whenNotPaused`)

```solidity
function routeRevenue(address token, uint256 amount) external;                    // equivale a la etiqueta 0
function routeRevenue(address token, uint256 amount, uint256 cohortTag) external; // con etiqueta
```

Ambas toman `amount` de quien llama (el Marketplace) con `transferFrom`, revierten con monto cero o token no soportado, y emiten `TreasuryAllocated`, `PositionsAllocated`, `CohortsAllocated` y `RevenueDistributed`. No hay argumento `communityId`.

**`cohortTag`.** Una oferta lleva un `cohortTag` y el Marketplace lo pasa en cada venta (por ejemplo, una oferta de un gallinero etiquetada con la cohorte que lo financió). La etiqueta nunca cambia las porciones de tesorería y posiciones. Solo dirige el pool de inversores: la cohorte etiquetada cobra primero, hasta lo que aún le falta recuperar, y el resto va a las demás cohortes activas a prorrata. Una etiqueta vieja, desconocida o ya recuperada se trata como `0` y nunca revierte la venta; `TaggedRevenueRouted(communityId, token, cohortTag, toTagged, toOthers, applied)` registra si se aplicó.

### Cohortes de inversores

- Cada cohorte activa cobra como máximo su **monto sin recuperar** (meta de recuperación menos lo recuperado); lo que exceda queda en el pool y pasa al spillover según la política.
- Entre cohortes el pool se reparte a prorrata por `getCohortWeight`. Con `COHORT_PRIORITY_SCHEME = 1` (`setCohortParams` de ParamController) el peso es `sin recuperar x priorityWeight`; con `0` o sin definir es solo el monto sin recuperar.
- El índice de la cohorte avanza `pagado * 1e18 / investedTotal`, por lo que el reclamo de un inversor es proporcional al monto que invirtió (el peso del SBT de inversión).
- Cuando una cohorte alcanza su meta de recuperación se desactiva y las ventas posteriores la omiten. Si no hay cohortes activas, todo el pool de inversores sigue el destino del spillover.
- Una cohorte se cierra a nuevas inversiones en cuanto recuperó algo (`recoveredTotal != 0`), así un inversor tardío no puede reclamar ingresos enrutados antes de entrar.

> Esto es una **meta de recuperación, no un retorno garantizado**: los inversores recuperan una parte de las ventas futuras hasta alcanzar la meta, pueden recuperar menos y no pueden retirar su capital. Nada aquí promete un rendimiento ni una fecha de recuperación, y el router no tiene vistas de proyección ni de "meses hasta completar".

### Posiciones (trabajadores)

- `registerPosition(tokenId)` / `unregisterPosition(tokenId)` son restricted (`REVENUE_ROUTER_POSITION_MANAGER_ROLE = 7`, en poder de PositionManager) y se llaman cuando una posición se aprueba o se cierra. No se pausan, de modo que las aprobaciones de posiciones siguen funcionando durante una pausa.
- Al registrar se toma una foto de los índices de todos los tokens listados, así una posición gana **solo los ingresos enrutados después de unirse**. Al desregistrar se liquida lo ganado en `positionOwed` y se detiene la acumulación.

### Reclamos (pull, `nonReentrant`, `whenNotPaused`)

| Función | Quién | Paga |
| --- | --- | --- |
| `claimPosition(tokenId, token, to)` | dueño del SBT de POSICIÓN | `positionOwed` más, mientras esté registrada, `puntos x (índice - indexPaid) / 1e18` |
| `claimInvestment(tokenId, token, to)` | dueño del SBT de INVERSIÓN | `montoInvertido x (cohortIndex - indexPaid) / 1e18` |
| `withdrawTreasury(token, amount, to)` | solo la dirección fijada con `setCommunityTreasury` (el Safe de la comunidad) | hasta `treasuryAccrual(token)` |

`withdrawTreasury` está limitado por el acumulado de tesorería, que es independiente de los derechos de trabajadores e inversores, por lo que no puede tomar fondos adeudados a ellos. Haz la llamada a través del Safe: `TreasuryAdapter.buildRouterTreasuryWithdrawTx` fija `to` en el Safe y el guard rechaza cualquier otro receptor (`ROUTER_TO_NOT_SAFE`). Emite solo `TreasuryWithdrawn` (ya no re-emite `TreasuryAllocated`).

Vistas: `getClaimablePosition`, `getClaimableInvestment`, `treasuryAccrual`, `activePositionPoints`, `positionsIndex`, `supportedTokens`, `communityTreasuries`.

### Administración (restricted, ADMIN)

`setCommunityTreasury`, `setSupportedToken`, `setParamController`, `setCohortRegistry`, `pause`, `unpause`.

## Pausa (SHI-284)

`pause()`/`unpause()` detienen los puntos de entrada que mueven fondos: **ambas sobrecargas de `routeRevenue`, `claimPosition`, `claimInvestment` y `withdrawTreasury`**. `registerPosition` y `unregisterPosition` siguen disponibles. Mientras el router está pausado, una compra o liquidación del Marketplace que necesite `routeRevenue` revierte completa. Pausar no mueve fondos ni cambia ningún acumulado. Por defecto `pause()` requiere ADMIN (el deployer en modo Admin-managed, el Timelock en modo Governance-managed).

## Puntos de integración

- **Marketplace:** único que llama a `routeRevenue`; pasa el token de la comunidad y el `cohortTag` de la oferta.
- **ParamController:** `getRevenuePolicy` (mínimos y spillover) y `getCohortParams` (esquema de prioridad). La gobernanza los cambia; el router no tiene un reparto fijo en código.
- **CohortRegistry:** cohortes activas, montos sin recuperar, pesos, `markRecovered`, peso de inversión por token ([CohortRegistry](CohortRegistry.md)).
- **ValuableActionSBT:** puntos y propiedad de las posiciones, propiedad de los tokens de inversión.
- **Safe de tesorería:** `withdrawTreasury` es la única vía del router hacia la tesorería; ver [TreasuryAdapter](TreasuryAdapter.md).

## Ejemplo

Con una política de 25% tesorería, 25% posiciones y spillover a tesorería, una venta de 1000 tokens de la comunidad enruta 250 al acumulado de tesorería, 250 al índice de trabajadores (repartido por puntos entre las posiciones registradas) y los 500 restantes a las cohortes activas (primero la etiquetada, cada una limitada a su monto sin recuperar). Sin cohortes activas, los 500 siguen el destino del spillover (aquí, la tesorería). Los números ilustran la mecánica; no dicen nada sobre retornos esperados.
