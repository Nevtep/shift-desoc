# Guía de inversión por cohortes

## Resumen

Una **cohorte** es un grupo de inversores que financia a una comunidad y recupera parte de su capital a partir de las ventas futuras de la comunidad, en un orden de prioridad fijo, hasta alcanzar una **meta de recuperación**.

> **Declaración de riesgo (leer primero).** **No hay retorno garantizado.** Los inversores recuperan solo lo que las ventas futuras enruten a su cohorte; el monto puede ser menor que la meta, llegar más lento de lo esperado o ser cero, y todo el capital puede perderse. El capital invertido **no puede ser retirado** por el inversor. El único reembolso del sistema lo habilita la gobernanza y cubre capital que nunca se liberó de un escrow de liberación por etapas (ver más abajo). Nada en esta guía es un pronóstico, un rendimiento ni asesoría financiera.

Los contratos: [InvestmentCohortManager](../contracts/InvestmentCohortManager.md) (entrada y escrow), [CohortRegistry](../contracts/CohortRegistry.md) (datos de la cohorte), [RevenueRouter](../contracts/RevenueRouter.md) (cascada y reclamos).

> **Nota sobre `pnpm manage:cohorts`.** El script `scripts/manage-cohorts.ts` apunta a una API anterior de los contratos (`createCohort` con struct, `addInvestment` de tres argumentos, `routeRevenue(communityId, amount)`) que ya no existe; no lo uses contra el despliegue actual. Las operaciones de esta guía se hacen llamando directamente a los contratos (o desde las superficies de escritura del Manager cuando existan para cada acción).

## Cómo funciona una cohorte

1. **Creación.** La gobernanza (o el admin en modo Admin-managed) crea una cohorte con una meta de recuperación (`targetRoiBps`, por ejemplo 12000 = 120% del capital invertido, mínimo 10000), un `priorityWeight`, un `termsHash` (la declaración de riesgo y los términos en lenguaje claro, condensados en un hash) y un calendario opcional `startAt`/`endAt`. Los términos económicos no pueden cambiar tras la creación.
2. **Entrada.** El inversor acepta el hash de términos y llama a `invest(cohortId, amount, acceptedTermsHash, metadata)`. El USDC va **directo al Safe de tesorería de la comunidad** en la misma transacción (el contrato nunca lo retiene) y el inversor recibe un SBT de INVERSIÓN cuyo `weight` es igual al monto invertido. El SBT lleva peso de ingresos, no poder de gobernanza. Una cohorte se cierra a nuevas inversiones en cuanto recuperó algo, así que nadie entra tarde y reclama ingresos pagados antes de su entrada.
3. **Ingresos.** Cada venta de la vitrina de la comunidad se paga en el token de la comunidad y se enruta al RevenueRouter, que aplica la cascada de abajo.
4. **Reclamos.** Los inversores retiran lo que se les debe con `claimInvestment(tokenId, token, to)`. Nada se empuja.
5. **Finalización.** Cuando el total recuperado de una cohorte alcanza su meta, se desactiva y los ingresos posteriores la omiten.

## Cascada de ingresos

Para cada venta, con la política de la comunidad en ParamController (`minTreasuryBps`, `minPositionsBps`, destino del spillover):

1. El **mínimo de tesorería** (`amount x minTreasuryBps / 10000`) va al acumulado de tesorería.
2. El **mínimo de trabajadores** (`amount x minPositionsBps / 10000`) va al pool de trabajadores, repartido por puntos de posición (así se pagan los salarios; no hay una bóveda de nómina aparte).
3. El **pool de inversores** es lo que sobra. Va a las cohortes activas, cada una limitada a lo que aún le falta recuperar.
4. El **spillover** (pool de inversores sin usar, por ejemplo cuando no hay cohortes activas) sigue la política: a posiciones, a la tesorería o dividido.

Los porcentajes del reparto son decisiones de la comunidad en ParamController. Una comunidad nueva parte de 25% tesorería, 25% posiciones, con spillover a la tesorería. No existe un parámetro `investorsBps`: el pool de inversores es el resto.

### Prioridad entre cohortes

La prioridad entre cohortes la fija `COHORT_PRIORITY_SCHEME` (parámetros de cohorte de ParamController):

- `0` (por defecto): el pool se reparte a prorrata del **monto sin recuperar** de cada cohorte.
- `1`: a prorrata de `sin recuperar x priorityWeight`.

Una oferta puede llevar un **`cohortTag`**: una venta de esa oferta paga primero a la cohorte etiquetada (hasta su monto sin recuperar) y el resto sigue el esquema anterior. Úsalo, por ejemplo, cuando la comunidad publica el producto que financió una cohorte específica. La etiqueta nunca cambia las porciones de tesorería ni de trabajadores, y una etiqueta inválida o ya recuperada se ignora.

`MAX_INVESTOR_COHORTS_ACTIVE` limita cuántas cohortes pueden estar activas a la vez (0 = sin límite).

### Ilustración de la mecánica

Política 25% tesorería, 25% posiciones, una cohorte activa, una venta de 1000 tokens de la comunidad: 250 a la tesorería, 250 a los trabajadores por puntos, 500 a la cohorte hasta su monto sin recuperar. Si a la cohorte solo le faltan 200, recibe 200 y los otros 300 pasan al spillover según la política. Al alcanzar la meta, la cohorte deja de recibir ingresos. Los números muestran cómo funciona el reparto; no son una proyección, y los ingresos pueden ser menores o llegar más tarde de lo que suponga cualquier plan.

## Liberación por etapas del capital invertido (opcional)

Una cohorte puede optar por un **plan de liberación por etapas** que protege a los inversores sin garantizar un retorno. El capital no se envía al Safe al entrar. Los inversores hacen `commit` hacia un escrow en el InvestmentCohortManager; el primer tramo se libera al cerrar los compromisos y cada tramo siguiente solo se libera tras validar un hito por los inversores comprometidos (ponderados por su compromiso), por un attestor configurado, o por ambos. Si un hito falla, o vence el plazo del plan, la gobernanza puede habilitar un reembolso del capital que nunca se liberó. El capital ya liberado no es reembolsable. Los planes tienen de 2 a 8 tramos y como máximo 20 inversores. Ver [InvestmentCohortManager](../contracts/InvestmentCohortManager.md) para las reglas exactas.

## Configurar cohortes y política

- **Parámetros de cohorte** on-chain: `targetRoiBps`, `priorityWeight` (mayor que 0), `termsHash`, `startAt`, `endAt`, `active`. Los campos antiguos `maxInvestors`, `minInvestment`, `maxTotalRaise` y `termsURI` no existen para cohortes ordinarias. Mantén el documento de términos fuera de la cadena y ancla su hash en `termsHash`.

> **Planificado ([SHI-289](https://linear.app/phantom-cortex/issue/SHI-289)):** topes de inversores (máximo de inversores, inversión mínima, recaudación máxima) para cohortes ordinarias. Los planes de liberación por etapas ya aplican `maxInvestors`, `minCommit` y `maxTotalCommit`.

- **Política de ingresos** en ParamController: `minTreasuryBps + minPositionsBps` no puede superar 10000; destino del spillover 0 = posiciones, 1 = tesorería, 2 = dividido.
- **Pausa:** la gobernanza puede pausar por separado el router, el cohort manager (incluido el escrow) y el registro. Mientras están pausados se detienen reclamos, entradas y liberaciones; los fondos no se mueven solos.

## Notas para desarrolladores

- Entrada: `InvestmentCohortManager.invest` (o `commit` para planes por etapas); eventos `InvestorEntered`, `InvestmentIssued`, `Committed`, `TrancheReleased`.
- El SBT de inversión se lee con ValuableActionSBT; el registro expone `getInvestmentAmountByToken(tokenId)` y `getInvestmentAmount(cohortId, investor)`.
- Monto reclamable: `RevenueRouter.getClaimableInvestment(tokenId, token)`.
- Vistas de progreso: `CohortRegistry.getUnrecoveredAmount`, `getCohortROIProgress` (bps de la meta) y `hasReachedTargetROI`. No hay vistas de proyección ni de "meses hasta completar" y no deben construirse a partir de estas; el progreso es lo recuperado hasta ahora.
- El router distribuye el token de la comunidad. Los inversores que quieren USDC lo canjean 1:1 (menos la comisión de canje) con `CommunityToken.redeem`.

## Qué hace y qué no hace el sistema

- Hace: llevar el capital de los inversores al Safe de tesorería de la comunidad, registrar un derecho proporcional, enrutar una parte de las ventas futuras a las cohortes en orden de prioridad, dejar de pagar a una cohorte cuando alcanza su meta y, opcionalmente, liberar capital por etapas contra hitos.
- No hace: garantizar ni prometer ningún retorno, permitir que un inversor retire, pagar intereses ni devolver capital en un calendario. Los productos que prometen "poner dinero un tiempo y recuperarlo" son un sistema distinto y está fuera de alcance.
- Convertir USDC de la tesorería en gasto del mundo real es un proceso externo (propuesta, validación del TreasuryAdapter, ejecución del Safe, transferencia a una cuenta de off-ramp); ver la [guía Safe Treasury](Safe-Treasury.md).
