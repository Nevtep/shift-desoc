# Contrato InvestmentCohortManager

El InvestmentCohortManager es el **punto de entrada de inversores** de una comunidad. Crea cohortes, permite que los inversores financien a la comunidad en una sola transacción, emite el SBT de INVERSIÓN que lleva su peso de ingresos y, opcionalmente, retiene capital en escrow para la **liberación por etapas contra hitos**. El almacenamiento vive en [CohortRegistry](CohortRegistry.md); la acuñación del SBT pasa por ValuableActionRegistry.

## Propósito y función

- La gobernanza (o el admin en modo Admin-managed) crea y activa cohortes.
- Un inversor llama a `invest`: el token de inversión (USDC) va **directo al Safe de tesorería de la comunidad** en la misma llamada que emite el SBT de inversión. El contrato nunca retiene ese capital.
- Alternativamente, una cohorte puede formar parte de un **plan de liberación por etapas**: el capital se compromete en el escrow de este contrato y se libera al Safe tramo a tramo conforme se validan los hitos.
- Aplica las reglas de la cohorte (activa, no vencida, términos aceptados) y es pausable.

Los inversores financian a la comunidad y recuperan una parte de las ventas futuras (una **meta de recuperación**, nunca una garantía). **No existe retiro de inversores**: el capital que llegó a la tesorería no puede retirarse, y el único reembolso del sistema lo habilita la gobernanza y cubre capital que nunca se liberó de un escrow por etapas. Todo el monto puede perderse. Los productos de "poner dinero un tiempo y recuperarlo" están fuera de alcance.

## Arquitectura central

```solidity
CohortRegistry          public immutable cohortRegistry;
ValuableActionRegistry  public immutable valuableActionRegistry;
ValuableActionSBT       public immutable sbt;
uint256                 public immutable communityId;
ICommunityRegistry      public immutable communityRegistry;   // fuente del Safe de tesorería (treasuryVault)
IERC20                  public immutable investmentToken;     // el activo de respaldo (USDC)
```

## Funciones clave y lógica

### Cohortes (restricted; ADMIN, o el Timelock en modo gobernanza)

- `createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)` (`whenNotPaused`): delega en el registro y emite `CohortCreated`. No hay argumento `communityId`; el manager está ligado a una comunidad.
- `setCohortActive(cohortId, active)`: no se pausa (válvula de seguridad).

### Entrada directa: `invest(cohortId, amount, acceptedTermsHash, metadata)`

Abierta a cualquiera, `nonReentrant`, `whenNotPaused`. Revierte cuando:

- `amount` es cero o supera `uint128`;
- la cohorte pertenece a un plan de liberación por etapas (`Staged cohort`, usar `commit`);
- `acceptedTermsHash` difiere del `termsHash` de la cohorte (`Terms mismatch`; el inversor debe aceptar la declaración de riesgo en lenguaje claro a la que apunta el hash);
- la cohorte está inactiva o vencida (`endAt`);
- la comunidad no tiene un Safe de tesorería registrado (`treasuryVault == 0`).

Luego ejecuta `investmentToken.safeTransferFrom(investor, treasuryVault, amount)`, emite un SBT de INVERSIÓN cuyo **peso es igual al monto invertido** (unidades crudas del token de inversión), registra la inversión en el registro y emite `InvestorEntered(investor, cohortId, tokenId, treasury, amount)` e `InvestmentIssued`. El antiguo `issueInvestment` solo para admin (una acuñación sin capital detrás) ya no existe: nadie puede obtener peso sin mover capital.

### Liberación por etapas del capital invertido (SHI-293)

Una función opcional de la cohorte que protege a los inversores **sin garantizar retornos**: el capital se libera a la tesorería solo conforme se validan hitos. Reemplaza la antigua afirmación, no implementada, de "1 gasto por semana / 10%" en la tesorería.

**Plan** (`createPlan(PlanTerms)`, restricted): de 2 a 8 tramos, cada uno ligado a una cohorte creada de antemano, inactiva y vacía. `trancheBps` debe sumar 10000; el tramo 0 se libera al cerrar los compromisos; los tramos 1..n-1 tienen cada uno un hash de criterios de aceptación (`milestoneHashes`). Términos: `mode` de validación (`INVESTORS`, `ATTESTOR` o `BOTH`), `thresholdBps` por encima del 50%, `voteWindow`, `deadline`, `maxInvestors` (máximo `MAX_PLAN_INVESTORS = 20`), `attestor` opcional, `minCommit` (obligatorio) y `maxTotalCommit` opcional. `termsHash = keccak256(abi.encode(terms))`.

Ciclo de vida:

1. `commit(planId, amount, acceptedTermsHash)`: cualquier inversor deposita en el escrow de este contrato. Todavía no se acuña nada; aplican `minCommit`, `maxInvestors` y `maxTotalCommit`.
2. `closeCommitments(planId)` (restricted): cierra la ventana y libera el tramo 0 al Safe.
3. `submitMilestone(planId, k, evidenceHash)` (restricted) abre una ventana de votación para el siguiente tramo sin liberar.
4. Validación: los inversores comprometidos hacen `voteMilestone` (peso = su compromiso) y/o el attestor configurado llama a `attest`. Un hito se aprueba cuando se cumple la condición del modo y falla cuando ya no puede aprobarse; terminada la ventana, cualquiera puede ejecutar `finalizeMilestone` sobre un hito que no aprobó.
5. `releaseTranche(planId, k)` (cualquiera, una vez aprobado, en orden) mueve ese tramo al Safe, activa la cohorte del tramo y emite a cada inversor un SBT por su parte del tramo. El último tramo libera el residuo exacto restante de cada inversor.
6. Reembolso: `enableRefund(planId)` (restricted) solo se permite tras un hito fallido o pasado el `deadline` del plan; entonces cada inversor puede hacer `claimRefund` de la parte de su compromiso que **nunca se liberó**. El capital ya liberado nunca es reembolsable.

Vistas: `getPlan`, `getPlanTerms`, `getPlanInvestors`, `getMilestone`, `escrowBalanceOf(planId)`, `cohortPlan(cohortId)`, `committed`, `releasedOf`.

Eventos: `PlanCreated`, `Committed`, `CommitmentsClosed`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneVoted`, `MilestoneAttested`, `MilestoneValidated`, `MilestoneFailed`, `RefundEnabled`, `RefundClaimed`.

## Pausa (SHI-284)

`pause()`/`unpause()` (restricted, ADMIN por defecto) detienen `createCohort`, `invest`, `commit`, `closeCommitments`, `releaseTranche` y `claimRefund`. La desactivación de cohortes (`setCohortActive`), el envío de hitos, la votación, la attestation y `finalizeMilestone` siguen disponibles. El escrow es un módulo que maneja fondos y se pausa con la misma regla que los demás. Pausar no mueve fondos ni extiende ningún plazo.

## Puntos de integración

- **CohortRegistry:** almacenamiento de cohortes, registros de inversión, seguimiento de recuperación.
- **ValuableActionRegistry / ValuableActionSBT:** emiten el SBT de INVERSIÓN (`weight` = monto invertido). El SBT es el ticket de reclamo para `RevenueRouter.claimInvestment`; lleva peso de ingresos, no peso de gobernanza.
- **CommunityRegistry:** `treasuryVault` es el destino del capital invertido y de los tramos liberados; el flujo de despliegue verifica que coincida con la tesorería del token de la comunidad.
- **RevenueRouter:** paga a las cohortes activas y llama a `markRecovered`; ver [RevenueRouter](RevenueRouter.md).
- **Dirección de ingresos:** el `cohortTag` de una oferta hace que el router pague primero a la cohorte etiquetada (por ejemplo, la que financió un gallinero).

## Términos de la cohorte

Los términos se documentan fuera de la cadena y se condensan en `termsHash`: meta de recuperación, divulgación de riesgos, reglas de distribución, terminación anticipada. La declaración debe decir con claridad que no hay retorno garantizado y que el capital no puede retirarse. Las cohortes también exponen un calendario `startAt`/`endAt`; `endAt` se aplica al entrar.

> **Planificado ([SHI-289](https://linear.app/phantom-cortex/issue/SHI-289)):** topes de inversores por cohorte (`maxInvestors`, inversión mínima, recaudación total) para cohortes ordinarias; los planes de liberación por etapas ya tienen `maxInvestors`, `minCommit` y `maxTotalCommit`.

## Flujo de inversión

```
1. Crear cohorte            createCohort -> CohortRegistry
2a. Entrada directa         invest -> USDC directo al Safe -> SBT (peso = monto) -> registro en el registry
2b. Entrada por etapas      createPlan -> commit (escrow) -> closeCommitments (tramo 0 al Safe)
                            -> submitMilestone -> votar/attest -> releaseTranche (siguiente tramo + SBTs)
3. Ingresos                 venta en Marketplace -> RevenueRouter.routeRevenue(token, amount, cohortTag)
                            -> índice de cohorte -> el inversor llama a claimInvestment
4. Finalización             recoveredTotal alcanza la meta -> la cohorte se desactiva
```
