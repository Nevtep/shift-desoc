# Contrato RevenueRouter

## Propósito y función

El RevenueRouter es el **reparto de ingresos y el pool de trabajadores** de la comunidad, basados en reclamos (pull). Cada venta de la vitrina de la comunidad ([Marketplace](Marketplace.md)) se enruta aquí completa, en la moneda en que estaba la oferta. El router paga primero a las **cohortes de inversores** (una meta de retorno, nunca un retorno garantizado), luego reparte el resto entre los **trabajadores** (por puntos de posición, que es como se pagan los salarios) y la **tesorería**, y retiene los fondos hasta que cada beneficiario reclama.

No distribuye empujando tokens: acumula derechos y cada reclamante los retira. Reemplaza la idea anterior del CommunityVault (una bóveda de salarios con staking de tokens); no hay staking ni bóveda aparte. No sabe nada de rondas ni de hitos.

Un router sirve a una comunidad (`communityId` es inmutable). `setSupportedToken` permite hasta `MAX_LISTED_TOKENS = 16` monedas; toda la contabilidad es por token. La **moneda de inversión** (`investmentToken`, inmutable, fijada en el despliegue) es la única moneda de la que cobran las cohortes de inversores. No hay swap.

## Arquitectura central

### Reparto

Para cada llamada a `routeRevenue(token, amount, projectId)`, con la política leída de `ParamController.getRevenuePolicy(communityId)` = `(investorShareCapBps, workShareBps)`:

```
amount
 ├─ cohortes (solo si token == investmentToken)
 │    cada cohorte que cobra, general o del proyecto de la venta, toma
 │    amount * su participación de cobro / 10000, limitada a lo que puede cobrar ahora   -> índices de cohorte
 └─ resto = amount - pagado a cohortes
      ├─ trabajo = resto * workShareBps / 10000   -> índice de trabajadores (por puntos)
      └─ tesorería = resto - trabajo              -> acumulado de tesorería
```

- **Los inversores cobran primero**, solo en la moneda de inversión. La participación de cobro de una cohorte es su participación declarada, proporcional al dinero que recaudó su ronda y a lo ya liberado (ver [CohortRegistry](CohortRegistry.md)). Cada cohorte está limitada a lo que puede cobrar ahora: su meta de retorno sobre lo liberado, menos lo ya cobrado.
- La participación total que todas las cohortes toman de una venta nunca supera `INVESTOR_SHARE_CAP_BPS`: el tope se aplica al crear cada cohorte, por venta (cohortes generales más las cohortes del proyecto de la oferta).
- **Las ventas en otras monedas no pasan por las cohortes** y van completas a trabajo y tesorería.
- **Un solo parámetro reparte el resto:** `WORK_SHARE_BPS` (por defecto 5000 = 50/50) entre posiciones y tesorería. Sin posiciones activas, la parte de trabajo va a la tesorería.
- Las posiciones suspendidas conservan sus puntos (los pares no ganan nada) y su parte va a la tesorería (`SuspendedShareToTreasury`).
- Cualquier resto por redondeo va al acumulado de tesorería, de modo que `cohortes + posiciones + tesorería == amount`.
- Una cohorte que alcanzó su meta sobre todo lo que recibirá deja de cobrar; su participación vuelve a trabajo y tesorería.

### Estado

```solidity
uint256 public immutable communityId;
ICohortRegistry public immutable cohortRegistry;
address public immutable investmentToken;
IParamController public paramController;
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
function routeRevenue(address token, uint256 amount, uint256 projectId) external;
```

Toma `amount` de quien llama (el Marketplace) con `transferFrom`, revierte con monto cero o token no soportado, y emite `CohortsAllocated`, `PositionsAllocated`, `TreasuryAllocated` y `RevenueDistributed` (más `ProjectRevenueRouted` cuando `projectId != 0`).

**`projectId`.** Una oferta lleva el proyecto de `ProjectFactory` al que pertenece (0 = ninguno), y el Marketplace lo pasa en cada venta. La venta de un proyecto paga a las cohortes de ese proyecto y a las generales; una venta sin proyecto paga solo a las generales. El proyecto nunca cambia el reparto entre trabajo y tesorería.

### Cohortes de inversores

- El router pide a `CohortRegistry.collecting(projectId)` las cohortes que paga la venta, con la participación de cobro, el tope y el divisor de reclamo de cada una, y llama a `markRecovered` por cada pago. Solo la dirección exacta del router guardada en el registro puede registrar pagos.
- El índice de la cohorte avanza `pagado * 1e18 / raised`, por lo que el reclamo de un inversor es proporcional al monto que invirtió (el peso del SBT de inversión).

> Esto es una **meta de retorno, no un retorno garantizado**: los inversores recuperan una parte de las ventas futuras en la moneda de inversión hasta alcanzar la meta, pueden recuperar menos y no pueden retirar el capital ya liberado. Nada aquí promete un rendimiento ni una fecha de recuperación.

### Posiciones (trabajadores)

- `registerPosition(tokenId)` / `unregisterPosition(tokenId)` son restricted (`REVENUE_ROUTER_POSITION_MANAGER_ROLE = 7`, en poder de PositionManager) y se llaman cuando una posición se aprueba o se cierra. No se pausan, de modo que las aprobaciones de posiciones siguen funcionando durante una pausa.
- Al registrar se toma una foto de los índices de todos los tokens listados, así una posición gana **solo los ingresos enrutados después de unirse**. Al desregistrar se liquida lo ganado en `positionOwed` y se detiene la acumulación.
- `suspendPosition` / `resumePosition` (`REVENUE_ROUTER_SANCTIONS_ROLE = 21`, PositionSanctions) envían a la tesorería la parte de una posición sancionada.

### Reclamos (pull, `nonReentrant`, `whenNotPaused`)

| Función | Quién | Paga |
| --- | --- | --- |
| `claimPosition(tokenId, token, to)` | dueño del SBT de POSICIÓN | `positionOwed` más, mientras esté registrada, `puntos x (índice - indexPaid) / 1e18` |
| `claimInvestment(tokenId, token, to)` | dueño del SBT de INVERSIÓN | `montoInvertido x (cohortIndex - indexPaid) / 1e18` |
| `withdrawTreasury(token, amount, to)` | solo la dirección fijada con `setCommunityTreasury` (el Safe de la comunidad) | hasta `treasuryAccrual(token)` |

`withdrawTreasury` está limitado por el acumulado de tesorería, que es independiente de los derechos de trabajadores e inversores, por lo que no puede tomar fondos adeudados a ellos. Haz la llamada a través del Safe: `TreasuryAdapter.buildRouterTreasuryWithdrawTx` fija `to` en el Safe, el despliegue registra la llamada en el adapter y el guard rechaza cualquier otro receptor (`ROUTER_TO_NOT_SAFE`). Emite solo `TreasuryWithdrawn`.

Vistas: `getClaimablePosition`, `getClaimableInvestment`, `treasuryAccrual`, `activePositionPoints`, `positionsIndex`, `supportedTokens`, `communityTreasuries`.

### Administración (restricted, ADMIN)

`setCommunityTreasury`, `setSupportedToken`, `setParamController`, `pause`, `unpause`. El registro de cohortes y la moneda de inversión son inmutables.

### Reemplazar el router

El registro y el Marketplace guardan cada uno la dirección del router. Mientras se adeude dinero a alguna cohorte, reemplazarlo requiere la aprobación expresa de cada cohorte adeudada por mayoría de su peso, a través de [InvestorApproval](InvestorApproval.md); el silencio no aprueba, y la fase de administración también queda bloqueada. Sin inversores con saldo adeudado, la gobernanza decide sola.

## Pausa (SHI-284)

`pause()`/`unpause()` detienen los puntos de entrada que mueven fondos: **`routeRevenue`, `claimPosition`, `claimInvestment` y `withdrawTreasury`**. `registerPosition` y `unregisterPosition` siguen disponibles. Mientras el router está pausado, una liquidación del Marketplace que necesite `routeRevenue` revierte completa. Pausar no mueve fondos ni cambia ningún acumulado. Por defecto `pause()` requiere ADMIN (el deployer en modo Admin-managed, el Timelock en modo Governance-managed).

## Puntos de integración

- **Marketplace:** único que llama a `routeRevenue`; pasa la moneda de la orden y el `projectId` de la oferta.
- **ParamController:** `getRevenuePolicy` (tope de inversores y parte de trabajo). La gobernanza los cambia; el router no tiene un reparto fijo en código.
- **CohortRegistry:** `collecting(projectId)`, `markRecovered`, peso de inversión por token ([CohortRegistry](CohortRegistry.md)).
- **ValuableActionSBT:** puntos y propiedad de las posiciones, propiedad de los tokens de inversión.
- **Safe de tesorería:** `withdrawTreasury` es la única vía del router hacia la tesorería; ver [TreasuryAdapter](TreasuryAdapter.md).

## Ejemplo

Con una parte de trabajo del 50% y una cohorte general que cobra el 10% de las ventas, una venta de 1000 en la moneda de inversión paga 100 a la cohorte (si todavía puede cobrar ese monto) y luego reparte los 900 restantes: 450 al índice de trabajadores (repartido por puntos entre las posiciones registradas) y 450 al acumulado de tesorería. La misma venta en otra moneda aceptada no paga nada a la cohorte: 500 a trabajadores y 500 a tesorería. Sin posiciones registradas, la parte de trabajo también va a la tesorería. Los números ilustran la mecánica; no dicen nada sobre retornos esperados.
