# Economía de Tokens de Shift

Este documento describe la economía de tokens del protocolo Shift DeSoc: tokens de gobernanza, monedas comunitarias, credenciales soulbound y mecanismos de distribución de ingresos.

> **Aviso de riesgo.** Nada en este documento es una promesa de retorno. Invertir en una comunidad es un acto que conlleva riesgo y el capital puede perderse por completo. Un "objetivo de recuperación" de cohorte describe cómo se encauzan los ingresos hacia los inversores hasta alcanzar dicho objetivo; no es una garantía, un rendimiento ni una obligación de reembolso.

---

## Resumen de Tokens

Shift usa un modelo multi-token donde cada token cumple un propósito distinto:

| Token | Tipo | Propósito | Transferible |
|-------|------|-----------|--------------|
| **MembershipTokenERC20Votes** | ERC-20 (ERC20Votes) | Poder de voto de gobernanza | Sí (sujeto al tope de tenencia) |
| **CommunityToken** | ERC-20 | Moneda comunitaria, siempre respaldada 1:1 por una stablecoin (USDC en Base) | Sí |
| **ValuableActionSBT** | ERC-721 | Credenciales de reputación soulbound | No |

---

## 1. MembershipTokenERC20Votes (Token de Gobernanza)

### Principio Central

> **"El poder de gobernanza se gana mediante la contribución, y nadie puede tener una participación de control."**

El protocolo nunca vende MembershipTokens: no existe función de compra, contrato de venta ni recompensa por staking. Son acuñados por contratos de módulo autorizados (principalmente cuando se aprueba trabajo verificado) y por el bootstrap de fundadores. El token en sí es un ERC-20 estándar y **es transferible**, por lo que un mercado secundario fuera del protocolo no puede impedirse técnicamente; el tope de tenencia descrito abajo limita cuánto puede acumular un solo titular.

### Propiedades del Token

| Propiedad | Valor |
|-----------|-------|
| Estándar | ERC-20 + ERC20Votes + ERC20Permit |
| Suministro máximo | 100,000,000 tokens (`MAX_SUPPLY`) |
| Decimales | 18 |
| Transferible | Sí |
| Mint / burn | `mint`, `batchMint`, `emergencyBurn` son `restricted` (roles de AccessManager, no una verificación de `MINTER_ROLE` dentro del token) |
| Titulares contados como miembros | Saldo de al menos 1 token (`MIN_MEMBER_BALANCE`) |

### Mecanismo de Obtención

El camino normal es:
1. Un trabajador envía un Engagement para una ValuableAction.
2. Jurados sorteados del roster de verificadores lo aprueban (M-de-N).
3. El contrato Engagements acuña al trabajador el `membershipTokenReward` de la acción (y el SBT WORK tipado).
4. Si se excediera el tope de tenencia, el mint se omite, el engagement igualmente se resuelve y se emite `MembershipRewardSkipped`.

Un jurado cuyo voto coincide con el resultado final también puede reclamar un crédito de verificación (`claimVerificationCredit`), que otorga el SBT WORK y la recompensa de membresía de la acción de verificación designada de la comunidad. Los tokens de fundadores se acuñan una sola vez en el bootstrap de la comunidad (`BootstrapCoordinator`). El SBT de inversión **no** acuña MembershipTokens.

```solidity
// Restringido por el AccessManager de la comunidad; no hay verificación de rol dentro del token
function mint(address to, uint256 amount, string calldata reason) external restricted;
```

### Tope de Tenencia (33%)

El tope limita las **tenencias**, no los votos delegados:

- Por defecto: ningún titular puede poseer más del 33.33% del suministro total (`MAX_VOTING_SHARE_BPS = 3333`, por comunidad en ParamController).
- Se aplica cuando se acuñan tokens a un titular y cuando se transfieren a un titular (`_update`). Un mint o transferencia que lo viole revierte con `HoldingCapExceeded`. Los mints por lote se verifican después de todo el lote.
- Regla de bootstrap: el tope solo aplica una vez que al menos 4 miembros poseen tokens (`CAP_MIN_MEMBERS = 4`), de modo que un grupo fundador pequeño no quede bloqueado.
- Se tolera el exceso pasivo: las quemas (`emergencyBurn`) o el crecimiento del suministro pueden dejar a un titular por encima de la proporción sin revertir. El tope solo bloquea la adquisición activa.
- La delegación **no** está limitada: el poder delegado cuenta íntegramente al momento de votar. Con un quórum de participación del 51% y el tope de tenencia del 33%, una propuesta no puede aprobarse sin al menos dos votantes, a menos que los miembros deleguen voluntariamente en una sola persona.
- La resistencia a Sybil es únicamente la que provee la compuerta de SBT de miembro (SHI-243); el tope no identifica personas, limita una sola dirección.

### Modelo de Delegación

MembershipToken implementa la delegación de ERC20Votes:

- **Auto-delegación en la primera recepción**: la primera vez que una dirección recibe tokens se delega automáticamente a sí misma, de modo que el poder de voto queda activo sin una transacción adicional. Un titular puede después delegar en otra persona y re-delegar libremente (la delegación es revocable).
- **Operaciones sin gas**: `permit` de EIP-2612.
- **Instantáneas históricas**: el peso del voto se lee en el bloque de instantánea de la propuesta (`getPastVotes`), por lo que mover tokens después de que una propuesta inicia no cambia su resultado.

### Integración con la Gobernanza

- 1 token = 1 unidad de poder de voto; el poder delegado cuenta íntegramente.
- Los ajustes de ShiftGovernor son los estándar de OpenZeppelin, y solo se cambian mediante los setters del propio Governor a través de una propuesta: retraso de votación de 1 día, período de votación de 5 días, umbral de propuesta 0 (un único valor para toda propuesta, sin niveles). La ejecución espera el retraso propio del Timelock de la comunidad.
- **El quórum es 51%** (`Quorum(51)`) del suministro total en la instantánea, medido por **participación**: `For + Abstain` cuentan para el quórum, `Against` no. Una propuesta se aprueba cuando se alcanza el quórum y `For` es estrictamente mayor que `Against`; sin quórum simplemente falla ("nadie votó" no es "en contra"). Las comunidades desplegadas antes de este valor pueden elevar su quórum mediante una propuesta (`updateQuorumNumerator`).
- Se admiten propuestas binarias y de opción múltiple; el quórum de opción múltiple es la participación de los votantes.

---

## 2. CommunityToken (Moneda Comunitaria)

### Propósito

CommunityToken es la moneda propia de la comunidad. Está **siempre respaldado 1:1** por una stablecoin (USDC en Base) que custodia el contrato del token; no existe un modo sin respaldo. Como cada unidad está respaldada, nunca puede crearse de la nada como recompensa. Es el único token de pago de la tienda comunitaria (ver Marketplace).

### Propiedades del Token

| Propiedad | Valor |
|-----------|-------|
| Estándar | ERC-20 |
| Respaldo | Stablecoin 1:1, depositada al acuñar |
| Decimales | Iguales a los del token de respaldo (mint y redeem son 1:1 en unidades crudas) |
| Transferible | Sí |
| Pausable | Sí: la pausa detiene `mint`, `redeem` y `mintTo`; las transferencias no se congelan |

### Mecanismo de Mint/Redeem

```solidity
// Mint: deposita USDC, recibe CommunityToken 1:1 (sin pausa, se respeta el suministro máximo)
function mint(uint256 usdcAmount) external returns (uint256 tokensAmount);
//  - tokensAmount == USDC efectivamente recibido (seguro frente a tokens con comisión por transferencia); revierte por encima de maxSupply

// Redeem: quema CommunityToken, recibe USDC menos la comisión de redención
function redeem(uint256 tokenAmount) external returns (uint256 usdcAmount);
//  - fee = tokenAmount * feeBps / 10000, feeBps se lee de ParamController (FEE_ON_WITHDRAW), con tope del 10%
//  - la comisión se envía a la tesorería de la comunidad; revierte cuando las reservas son menores que tokenAmount

// Emisión por autoridad: restringida; quien llama deposita el USDC equivalente 1:1
function mintTo(address to, uint256 amount) external;
```

Quienes son externos a la comunidad pueden entrar en una sola transacción a través del Marketplace (`purchaseWithBacking`, ver Flows): el Marketplace toma la stablecoin, acuña tokens comunitarios 1:1 hacia su propio escrow y crea la orden.

### Casos de Uso

- **Pagos en la tienda**: toda oferta del Marketplace se paga con el token comunitario.
- **Reservas de vivienda**: se reservan mediante una oferta del Marketplace, pagadas con tokens comunitarios.
- **Redención**: cualquier titular puede redimir 1:1 a USDC (menos la comisión de redención que va a la tesorería).

### Características de Seguridad

- **Invariante de reserva**: `USDC.balanceOf(contract) >= totalSupply()` en todo momento; está cubierto por una prueba de invariante de Foundry (`CommunityTokenInvariant.t.sol`).
- **Pausa**: la gobernanza (o el admin en modo Admin-managed) puede pausar mint/redeem/emisión por autoridad. Los módulos que manejan fondos (RevenueRouter, Marketplace, HousingManager, CohortRegistry, InvestmentCohortManager, CommerceDisputes) tienen su propio interruptor de pausa.
- **Sin acuñación como recompensa**: `mintTo` requiere un depósito equivalente, por lo que la reserva nunca se diluye.

---

## 3. ValuableActionSBT (Credenciales Soulbound)

### Propósito

Tokens no transferibles que representan contribuciones verificadas, credenciales, roles y participación en inversiones.

### Tipos de Token

```solidity
enum TokenKind {
    WORK,        // Tarea completada de una sola vez (bounties, entregables)
    ROLE,        // Rol certificado pasado (del cierre de una Position con SUCCESS)
    CREDENTIAL,  // Finalización de capacitación o certificación
    POSITION,    // Rol activo continuo (genera puntos de ingresos)
    INVESTMENT   // Participación en cohorte de inversión (porta un peso)
}
```

### Propiedades del Token

| Propiedad | Valor |
|-----------|-------|
| Estándar | ERC-721 (transferencias y aprobaciones deshabilitadas) |
| Transferible | No (soulbound) |
| Cierre | Un SBT se cierra estampando `endedAt` (cierre de posición, revocación de engagement); no se quema |
| Datos | `kind`, `communityId`, `points` (WORK/POSITION), `weight` (INVESTMENT), `cohortId`, `issuedAt`, `endedAt`, `closeOutcome`, `verifier` |

### Vías de Emisión

| Tipo de SBT | Emitido por | Disparador |
|-------------|-------------|------------|
| WORK | Engagements | Engagement de una sola vez aprobado (y créditos de verificación) |
| CREDENTIAL | CredentialManager | El verificador del curso o el aprobador general aprueba una solicitud |
| POSITION | PositionManager | Un aprobador autorizado aprueba una solicitud de posición; la posición se registra en el RevenueRouter |
| ROLE | PositionManager | Posición cerrada con resultado SUCCESS |
| INVESTMENT | InvestmentCohortManager | El inversor entra en una cohorte (`invest`) o se libera un tramo de liberación escalonada |

### Puntos y Peso

- Los tokens WORK y POSITION portan `points`. Los puntos de posición son la parte del trabajador en el pool de ingresos (ver sección 4).
- Los tokens INVESTMENT portan un `weight` igual al monto invertido. El peso determina la parte del inversor en la recuperación de la cohorte, no la gobernanza.
- Los puntos no decaen con el tiempo: los contratos no tienen ningún mecanismo de decaimiento.

### Control de Acceso

- **Acuñación**: solo contratos de módulo autorizados a través del ValuableActionRegistry (Engagements, CredentialManager, PositionManager, InvestmentCohortManager).
- **Revocación**: los engagements aprobados de tipos de acción revocables pueden ser revocados por la gobernanza (el SBT se cierra; los tokens de membresía que acuñó se queman, o lo que quede de ellos). Las credenciales pueden ser revocadas por la gobernanza.
- **Actualizaciones de metadatos**: solo contratos gestores.

---

## 4. Distribución de Ingresos

### De dónde provienen los ingresos

Cada venta de la tienda se encauza **100% al RevenueRouter**. La comunidad es la vendedora: no hay vendedores terceros, ni comisión de vendedor ni comisión de plataforma. El operador de la oferta solo cumple la orden y nunca es beneficiario de pago.

### Cascada del Revenue Router

El RevenueRouter aplica una cascada determinista con mínimos garantizados y un remanente:

```
Ingreso de entrada (token comunitario)
     │
     ▼
┌─────────────────────────────┐
│ 1. Mínimo de tesorería      │ ← minTreasuryBps del monto
└─────────────────────────────┘
     │
     ▼
┌─────────────────────────────┐
│ 2. Mínimo de posiciones     │ ← minPositionsBps, dividido por puntos de posición
└─────────────────────────────┘     (el pool de trabajadores: salarios por pull)
     │
     ▼
┌─────────────────────────────┐
│ 3. Pool de inversores       │ ← el remanente, hacia las cohortes activas
└─────────────────────────────┘     (limitado a lo que cada cohorte aún necesita)
     │
     ▼
┌─────────────────────────────┐
│ 4. Desborde (spillover)     │ ← montos sin asignar, según spilloverTarget
└─────────────────────────────┘
```

### Parámetros de Distribución

Se leen de ParamController (`getRevenuePolicy`), por comunidad:

| Parámetro | Significado |
|-----------|-------------|
| `minTreasuryBps` | Participación mínima encauzada a la tesorería (por defecto 2500 = 25%) |
| `minPositionsBps` | Participación mínima encauzada al pool de trabajadores (por defecto 2500 = 25%) |
| `spilloverTarget` | Destino de los montos sin asignar: 0 = posiciones, 1 = tesorería (por defecto), 2 = dividido |
| `spilloverSplitBpsToTreasury` | Participación de la tesorería cuando el destino es dividido (0 significa 50/50) |

`minTreasuryBps + minPositionsBps` no puede exceder 10000. El pool de inversores es lo que queda después de los dos mínimos, no un porcentaje configurado. El polvo de redondeo va a la tesorería.

### Reglas de Desborde (Spillover)

Lo que el pool de inversores no puede absorber (sin cohortes activas, o todas las cohortes ya en su objetivo), más la parte de posiciones cuando no hay ninguna posición registrada, es el **pool de desborde**:

| `spilloverTarget` | Comportamiento |
|-------------------|----------------|
| 0 | Se acumula a los titulares de posiciones activas según sus puntos |
| 1 | Se acumula a la tesorería |
| 2 | Se divide entre tesorería y posiciones (`spilloverSplitBpsToTreasury`) |

Si el destino envía fondos a posiciones pero no hay ninguna posición registrada, esos fondos vuelven a la tesorería. Una venta nunca revierte por la vía de desborde.

### Etiqueta de cohorte

Una oferta puede llevar un `cohortTag`. Cuando la etiqueta apunta a una cohorte activa que aún necesita ingresos, esa cohorte tiene el primer derecho sobre la parte del pool de inversores (hasta lo que necesita); el resto del pool se divide entre las demás cohortes. Una etiqueta obsoleta o inválida se trata como 0 y nunca revierte la venta.

### Reclamos por pull

El router no empuja pagos. Los fondos se acumulan como índices y sus dueños los reclaman:

| Reclamo | Quién | Función |
|---------|-------|---------|
| Pago de trabajador | Dueño de un SBT POSITION | `claimPosition(tokenId, token, to)` |
| Recuperación del inversor | Dueño de un SBT INVESTMENT | `claimInvestment(tokenId, token, to)` |
| Tesorería | Solo la tesorería registrada de la comunidad (Safe) | `withdrawTreasury(token, amount, to)`, limitado al devengo de la tesorería |

`withdrawTreasury` solo puede gastar `_treasuryAccrual`; los derechos de trabajadores e inversores viven en índices separados y no pueden alcanzarse a través de ella.

---

## 5. Cohortes de Inversión

### Estructura de la Cohorte

Las cohortes de inversión agrupan inversores con términos compartidos:

```solidity
struct Cohort {
    uint256 id;
    uint256 communityId;
    uint16 targetRoiBps;      // objetivo de recuperación en bps del capital invertido (>= 10000), no es una garantía
    uint64 createdAt;
    uint64 startAt;           // almacenado; no se aplica
    uint64 endAt;             // 0 = ninguno; invertir después de esta fecha revierte
    uint32 priorityWeight;    // > 0
    uint256 investedTotal;    // capital invertido en esta cohorte
    uint256 recoveredTotal;   // ingresos encauzados a esta cohorte hasta ahora
    bool active;
    bytes32 termsHash;        // hash de los términos en lenguaje claro y la declaración de riesgo
}
```

### Inversión

- **Entrada directa**: `InvestmentCohortManager.invest(cohortId, amount, acceptedTermsHash, metadata)` transfiere el USDC directamente a la tesorería de la comunidad (el Safe registrado como `treasuryVault`) y acuña un SBT de inversión cuyo `weight` es igual al monto. El inversor debe pasar el `termsHash` de la cohorte, es decir, aceptar los términos indicados. El manager nunca custodia el capital.
- **Liberación escalonada**: en un plan, los inversores hacen `commit` hacia un escrow custodiado por el manager y todavía no se acuña nada. Cuando se cierran los compromisos, el tramo 0 se libera a la tesorería; cada tramo posterior se libera solo después de que se aprueba su hito (por voto de inversores ponderado por compromiso, por un attestor designado, o ambos, según el modo del plan). En cada liberación se activa la cohorte del tramo y se emiten los SBT de inversor. Si un hito falla o vence el plazo del plan, la gobernanza puede habilitar reembolsos de la parte **no liberada**; el capital liberado nunca es reembolsable. Los planes admiten de 2 a 8 tramos y hasta 20 inversores.
- Una cohorte se cierra a nuevas inversiones una vez que ha recibido sus primeros ingresos.
- La `invest` ordinaria no tiene topes por inversor; los topes existen solo como parámetros del plan (`minCommit`, `maxTotalCommit`, `maxInvestors`).

### Mecánica del Objetivo de Recuperación

- **Recuperación, no un retorno garantizado**: la cohorte recibe una parte de las ventas futuras hasta que `recoveredTotal >= investedTotal * targetRoiBps / 10000`, y entonces se desactiva. Si las ventas son insuficientes, el objetivo no se alcanza y el capital se pierde total o parcialmente.
- **Sin retiro**: un inversor no puede retirar el capital invertido. La única vía de recuperación es la cascada de ingresos, y la única excepción es el escrow no liberado de un plan escalonado.
- **Términos**: el hash de términos se fija cuando se crea la cohorte.
- **Encauzamiento**: los pagos a una cohorte nunca exceden lo que aún necesita; el exceso permanece en el pool y se desborda.

### Cálculo del Peso

La parte del pool de inversores se divide entre las cohortes activas según el esquema configurado (`COHORT_PRIORITY_SCHEME` en ParamController):

```solidity
function getCohortWeight(uint256 cohortId, bool useWeights) returns (uint256) {
    uint256 unrecovered = targetTotal - recoveredTotal;   // 0 cuando está inactiva
    if (unrecovered == 0) return 0;
    return useWeights ? unrecovered * priorityWeight : unrecovered;
}
```

El esquema 0 divide por monto no recuperado; el esquema 1 multiplica por `priorityWeight`. Dentro de una cohorte, el derecho de cada inversor es proporcional al `weight` del SBT sobre `investedTotal`.

---

## 6. Participación de Ingresos de las Posiciones

### Posiciones Activas (el pool de trabajadores)

Los titulares de SBT POSITION reciben una parte del pool de posiciones, proporcional a sus puntos:

1. **Registro**: cuando se aprueba una solicitud de posición, `PositionManager` registra el token en el router (`registerPosition`). Una posición gana solo los ingresos encauzados **después** de que se unió: su índice se captura al registrarse.
2. **Devengo**: cada venta suma al índice de posiciones; el monto reclamable de una posición es `points * (index - snapshot) / 1e18`.
3. **Reclamo**: el dueño del SBT llama a `claimPosition` en cualquier momento.
4. **Baja del registro**: cuando se cierra una posición, `unregisterPosition` liquida lo ganado y no se devenga nada después.

Este pool por pull reemplaza la antigua idea de "salary vault": no hay una bóveda separada, ni presupuesto salarial fijo por período, y el token comunitario nunca se acuña como salario.

```solidity
// Monto liquidado más, mientras esté registrada, el devengo vivo con los puntos registrados
claimable = positionOwed + points * (positionsIndex - positionIndexPaid) / 1e18;
```

---

## 7. Invariantes Económicos

### Colateralización

- El respaldo en stablecoin de CommunityToken >= 100% del suministro en todo momento.
- Las redenciones no pueden exceder el respaldo.

### Integridad de los Ingresos

- Cada unidad encauzada se asigna a la tesorería, al pool de posiciones, a una cohorte o al destino de desborde; el polvo de redondeo va a la tesorería.
- Las pruebas cubren solvencia y polvo acotado (`RevenueRouterInvariants.t.sol`).

### Protección de la Inversión

- El hash de términos de la cohorte se fija en la creación.
- Las cohortes nunca reciben más que su objetivo de recuperación.
- Los planes escalonados liberan capital solo después de hitos aprobados; el capital no liberado puede reembolsarse.
- Nada de esto garantiza retorno alguno.

### Control de Gobernanza

- Los parámetros económicos se cambian mediante la autoridad de la comunidad: la gobernanza en comunidades Governance-managed, el admin en comunidades de staging Admin-managed.
- La separación de roles limita el radio de impacto.

---

## 8. Resumen del Flujo de Tokens

```
┌──────────────────────────────────────────────────────────────────┐
│                       FLUJOS DE TOKENS                           │
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│  Verificación de Trabajo                                         │
│  ───────────────────────                                         │
│  Trabajador → Engagement → Aprobado → MembershipToken + SBT WORK │
│                                                                  │
│  Emisión de Credenciales                                         │
│  ───────────────────────                                         │
│  Solicitante → Curso → Verificador del curso aprueba → SBT       │
│  CREDENTIAL                                                      │
│                                                                  │
│  Ciclo de Vida de Posiciones                                     │
│  ───────────────────────────                                     │
│  Solicitante → Aprobado → SBT POSITION (puntos de ingresos)      │
│  Posición → Cerrada SUCCESS → SBT ROLE (historial certificado)   │
│                                                                  │
│  Inversión                                                       │
│  ─────────                                                       │
│  Inversor → USDC al Safe → SBT INVESTMENT (peso)                 │
│  → parte de las ventas hasta el objetivo de recuperación         │
│    (sin garantía)                                                │
│                                                                  │
│  Distribución de Ingresos                                        │
│  ────────────────────────                                        │
│  Venta en la tienda (token comunitario) → RevenueRouter →        │
│    → Mínimo de tesorería (el Safe retira)                        │
│    → Pool de posiciones (los trabajadores reclaman por puntos)   │
│    → Pool de inversores (los inversores reclaman por peso)       │
│    → Desborde según la política                                  │
│                                                                  │
│  Pagos                                                           │
│  ─────                                                           │
│  USDC → mint() / purchaseWithBacking() → CommunityToken          │
│  → oferta del Marketplace; CommunityToken → redeem() → USDC      │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

---

## 9. Diseño Anti-Plutocracia

Shift limita la captura de la gobernanza por parte del capital:

| DAO tradicional | Shift DeSoc |
|-----------------|-------------|
| Comprar tokens, votar | Los tokens de gobernanza se acuñan por trabajo verificado; el protocolo nunca los vende |
| Una ballena puede tener la mayoría | Un tope de tenencia (33% por defecto) impide que un solo titular adquiera una participación de control |
| Los inversores obtienen votos | Los SBT de inversión portan peso de ingresos, no votos |
| Se incentiva la especulación | Se incentiva la contribución |

**Mecanismos Clave**:
- Los MembershipTokens se acuñan por engagements aprobados y por el bootstrap de fundadores.
- Tope de tenencia en mint y transferencia, con un umbral de bootstrap para comunidades pequeñas.
- Quórum de participación del 51%.
- El poder de los verificadores proviene de la gobernanza y las elecciones, no del staking.
- SBT de inversión para el capital (separado de la gobernanza); SBT de posición para roles continuos (ingresos, no votos).

**Límites**: el token es transferible y la delegación es irrestricta, por lo que el poder de voto aún puede concentrarse mediante delegación voluntaria. La resistencia a Sybil depende de la compuerta de SBT de miembro, no del tope.
