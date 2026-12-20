# Guía de inversión por cohortes

## Resumen

Una **cohorte** es un grupo de inversores que financia a una comunidad mediante una **ronda de inversión** y compra una **participación fija en las ventas** de la comunidad hasta recuperar una **meta de retorno**. Es financiamiento basado en ingresos: una ronda es una cohorte, tenga los hitos que tenga.

> **Declaración de riesgo (leer primero).** **No hay retorno garantizado.** Los inversores recuperan solo lo que las ventas futuras en la moneda de inversión paguen a su cohorte; el monto puede ser menor que la meta, llegar más lento de lo esperado o ser cero, y todo el capital puede perderse. El dinero liberado a la comunidad **no puede ser retirado** por el inversor. Los inversores solo retiran el dinero que sigue en el escrow de la ronda: cuando la ronda fracasa, cuando el jurado resuelve un hito a favor de los inversores o cuando un hito no se presenta a su fecha límite. Nada en esta guía es un pronóstico, un rendimiento ni asesoría financiera.

Los contratos: [InvestmentCohortManager](../contracts/InvestmentCohortManager.md) (rondas, escrow, hitos, jurado), [CohortRegistry](../contracts/CohortRegistry.md) (datos de la cohorte y tope de la comunidad), [RevenueRouter](../contracts/RevenueRouter.md) (reparto de ventas y reclamos), [InvestorApproval](../contracts/InvestorApproval.md) (aprobaciones y objeciones de inversores).

> **Nota sobre `pnpm manage:cohorts`.** El script `scripts/manage-cohorts.ts` apunta a una API anterior de los contratos que ya no existe; no lo uses contra el despliegue actual. Las operaciones de esta guía se hacen llamando directamente a los contratos (o desde las superficies de escritura del Manager cuando existan para cada acción).

## Cómo funciona una ronda

1. **Apertura.** La gobernanza (o el admin en modo Admin-managed) abre una ronda con `createRound`. Los términos se fijan al crearla: la **participación en ventas** para la meta completa (`shareBps`), la **meta de retorno** (`targetRoiBps`, por ejemplo 12000 = 120% del capital invertido, mínimo 10000), el **monto objetivo**, el **mínimo**, el **plazo**, un proyecto opcional de `ProjectFactory`, los tramos y, para cada hito posterior al primer tramo, su **fecha límite** y su descripción. Toda la participación queda reservada contra el tope de la comunidad.
2. **Inversión.** El inversor acepta el hash de términos y llama a `invest(cohortId, amount, acceptedTermsHash, metadata)`. El dinero va al **escrow** de la ronda; nadie puede invertir por encima del monto objetivo. El SBT de INVERSIÓN se acuña de inmediato, con un `weight` igual al monto invertido. El SBT lleva peso de ingresos, no poder de gobernanza.
3. **Cierre.** Una vez alcanzado el monto objetivo o vencido el plazo, **cualquiera** llama a `closeRound`.
   - Por debajo del mínimo la ronda **fracasa**: cada inversor retira todo con `withdraw`, el SBT queda marcado como terminado y la participación reservada se libera.
   - Si no, la ronda cierra. Ningún dinero llega a la comunidad antes de este momento. El tramo 0 se libera a la tesorería y la cohorte empieza a cobrar. Lo que la ronda no recaudó se libera del tope.
4. **Hitos.** Con varios tramos, cada hito cumplido libera el siguiente tramo y aumenta la participación que cobra la cohorte (ver abajo).
5. **Ingresos.** Cada venta de la tienda de la comunidad se enruta al RevenueRouter. En la moneda de inversión, los inversores cobran primero.
6. **Reclamos.** Los inversores retiran lo que se les debe con `claimInvestment(tokenId, token, to)`. Nada se empuja.
7. **Finalización.** Cuando la cohorte recupera su meta sobre todo lo liberado, termina y su participación vuelve a trabajo y tesorería.

Una **inversión directa** es una ronda con un solo tramo, que se libera al cierre. No existe otra vía que pague a la comunidad al momento de invertir, y cerrar una ronda no recorre a los inversores, por lo que las rondas no tienen tope de inversores.

## Hitos y jurado

Cada hito tiene una fecha límite fijada al crear la ronda.

1. La comunidad presenta el hito (`submitMilestone`) antes de su fecha límite. Esto abre la ventana de objeción declarada en los términos.
2. Si al cerrar la ventana no hay objeción mayoritaria, el hito se **cumple**: cualquiera llama a `finalizeMilestone` y se libera el siguiente tramo.
3. Los inversores objetan con `objectMilestone`, ponderados por lo que invirtieron. Cuando objeta una **mayoría de la cohorte**, la carga de la prueba pasa a quienes objetan: deben llevarlo al **jurado** con `requestArbitration` y pagar el costo del arbitraje. Si nadie lo hace dentro de los 30 días desde la objeción, el hito se cumple.
4. El jurado responde una pregunta con dos opciones: liberar los fondos a la comunidad (fallo 1) o fallar a favor de los inversores (fallo 2). El **fallo 2** abre los reembolsos; cualquier otro fallo, o la falta de fallo dentro de los 90 días desde la solicitud, cuenta a favor de la comunidad y libera el tramo.
5. Un hito **no presentado a su fecha límite** permite a cada inversor retirar lo no liberado, sin permiso de nadie.

Un hito presentado a tiempo sigue este camino aunque su fecha límite venza mientras está objetado o en el jurado. Los inversores no pueden salir solo objetando, y la comunidad no puede quedarse con dinero de un hito juzgado como no cumplido. Cuando se abren los reembolsos, cada inversor retira su parte de lo no liberado; la cohorte sigue cobrando sobre lo liberado, con su participación y su meta reducidas a ese monto.

El jurado sigue el estándar de árbitro ERC-792 que usan las disputas comerciales, con una dirección de árbitro configurable. **No se puede crear una ronda con hitos mientras no haya un árbitro configurado.**

> **Estado del árbitro.** Kleros Court V2 es el jurado previsto, pero todavía no tiene un gateway publicado en Base ni en Base Sepolia. Hasta entonces la dirección del árbitro contiene el contrato que configure la comunidad, y ese contrato **no es un jurado externo**. Los términos de inversión deben informarlo a los inversores.

## Cómo pagan las ventas a las cohortes

Para cada venta, con la política de la comunidad en ParamController (`INVESTOR_SHARE_CAP_BPS`, `WORK_SHARE_BPS`):

1. **Primero los inversores, solo en la moneda de inversión.** Cada cohorte que cobra y es general o pertenece al proyecto de la venta toma su participación de la venta, limitada a lo que puede cobrar ahora (su meta sobre lo liberado, menos lo ya cobrado).
2. **El resto** se reparte según `WORK_SHARE_BPS` entre el pool de trabajadores (repartido por puntos de posición; así se pagan los salarios) y la tesorería. Sin posiciones activas, la parte de trabajo va a la tesorería.

La participación de una cohorte es **proporcional al dinero recaudado**: una ronda que recaudó la mitad de su monto objetivo cobra la mitad de su participación. Se cobra solo sobre lo **ya liberado**: una ronda con tres tramos iguales cobra un tercio de su participación tras el cierre, dos tercios tras el primer hito y toda tras el segundo.

**Tope de la comunidad.** `INVESTOR_SHARE_CAP_BPS` limita la participación total comprometida con inversores **por venta**: cohortes generales más las cohortes del proyecto de esa oferta. No se puede crear una ronda que lo supere. Bajar el tope no afecta a las cohortes existentes.

**Proyectos.** Una ronda declara un proyecto de `ProjectFactory`, o ninguno cuando cubre todo el emprendimiento. Las ofertas de la tienda también llevan un proyecto: la venta de una oferta de un proyecto paga a las cohortes de ese proyecto y a las generales. Un proyecto puede tener varias cohortes, y cerrar o cancelar un proyecto no cambia lo que se adeuda a sus inversores.

**Monedas.** La comunidad aprueba las monedas que acepta su tienda; cada oferta tiene precio en una de ellas, por defecto la moneda de inversión. Las cohortes cobran solo de las ventas en la moneda de inversión; no hay swap, y las ventas en otras monedas van a trabajo y tesorería. Mientras se adeude algo a alguna cohorte, una nueva moneda abre una ventana de objeción (`CURRENCY_OBJECTION_WINDOW`, 7 días por defecto, de 1 a 30 días); queda bloqueada cuando objeta una mayoría de cualquier cohorte, y el silencio aprueba.

`MAX_INVESTOR_COHORTS_ACTIVE` limita cuántas cohortes pueden estar recaudando o cobrando a la vez (0 = sin límite).

### Ilustración de la mecánica

Parte de trabajo 50%, una cohorte general que recaudó todo su monto objetivo para una participación del 10%, todos los tramos liberados, una venta de 1000 en la moneda de inversión: 100 a la cohorte, luego 450 a los trabajadores por puntos y 450 a la tesorería. Si la cohorte solo puede cobrar 40 más, toma 40 y los otros 960 se reparten 480/480. La misma venta en otra moneda no paga nada a la cohorte. Los números muestran cómo funciona el reparto; no son una proyección, y los ingresos pueden ser menores o llegar más tarde de lo que suponga cualquier plan.

## Reemplazar los contratos que pagan a los inversores

Mientras se adeude dinero a los inversores, reemplazar el RevenueRouter o el InvestmentCohortManager requiere la **aprobación expresa de cada cohorte adeudada**, cada una por mayoría de su propio peso (lo que todavía se le adeuda según la meta de retorno). El silencio no aprueba, las rondas abiertas cuentan y la fase de administración también queda bloqueada. Los inversores no proponen; aprueban una dirección exacta con `InvestorApproval.approve`. El cambio es una propuesta de gobernanza normal: sin aprobación su ejecución falla y queda ejecutable más tarde sin una nueva votación. Sin inversores adeudados, la gobernanza decide sola. El Marketplace guarda su propia dirección de router y consulta al contrato de aprobación antes de cambiarla.

## Límites que deben constar en los términos de inversión

El documento de términos cuyo hash queda en la ronda debe decir con claridad:

- No hay retorno garantizado y todo el capital puede perderse.
- La comunidad elige qué ofertas llevan etiqueta de proyecto y puede vender fuera del protocolo.
- Una comunidad podría mover sus ventas a otra moneda y reducir lo que recuperan los inversores.
- La gobernanza puede reemplazar otros módulos mediante propuestas.
- Una cohorte que nunca recupera conserva su participación.
- Quien tenga la mayoría de una cohorte decide sus aprobaciones, y durante una ronda abierta la comunidad puede invertir junto a los demás inversores.
- Si el árbitro configurado es un jurado externo (hasta que Kleros V2 esté disponible en Base, no lo es).

## Configurar rondas y política

- **Términos de la ronda** on-chain: `projectId`, `shareBps`, `targetRoiBps`, `targetAmount`, `minAmount`, `deadline`, `objectionWindow`, `documentHash`, `trancheBps` (de 1 a 8 tramos, que suman 10000), `dueDates` y `milestoneHashes`. Mantén el documento de términos fuera de la cadena y ancla su hash en `documentHash`; los inversores aceptan el hash de todos los términos más el árbitro.
- **Política de ingresos** en ParamController: `setRevenuePolicy(communityId, investorShareCapBps, workShareBps)`; valores por defecto 5000 y 5000, configurables en el wizard de despliegue o con las variables de entorno `INVESTOR_SHARE_CAP_BPS` y `WORK_SHARE_BPS`, y modificables por la gobernanza.
- **Árbitro:** `InvestmentCohortManager.setArbitrator(address, extraData)`; en el despliegue, la variable de entorno opcional `INVESTMENT_ARBITRATOR`. Las rondas abiertas conservan el árbitro con el que se crearon.
- **Pausa:** la gobernanza puede pausar por separado el router, el cohort manager y el registro. Mientras están pausados se detienen inversiones, cierres, retiros, liberaciones y reclamos; las objeciones, las solicitudes de jurado y los fallos siguen disponibles; los fondos no se mueven solos y los plazos no se extienden.

## Notas para desarrolladores

- Rondas: `createRound`, `invest`, `closeRound`, `withdraw`, `submitMilestone`, `objectMilestone`, `requestArbitration`, `finalizeMilestone`; eventos `RoundCreated`, `Invested`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneObjected`, `MilestoneDisputed`, `MilestoneResolved`, `RefundOpened`, `Withdrawn`.
- Vistas: `InvestmentCohortManager.getRound`, `getMilestone`, `escrowOf`, `arbitrationCost`; `CohortRegistry.getCohort`, `collectingBps`, `payableNow`, `owedTotal`, `owedTo`, `reservedFor(projectId)`.
- Monto reclamable: `RevenueRouter.getClaimableInvestment(tokenId, token)`. No hay vistas de proyección ni de "meses hasta completar" y no deben construirse a partir de estas; el progreso es lo recuperado hasta ahora.

## Qué hace y qué no hace el sistema

- Hace: retener el dinero de los inversores en escrow hasta que cierra la ronda, liberarlo por tramos a medida que se cumplen los hitos, dejar que un jurado resuelva los hitos objetados, dar a cada cohorte una participación fija de las ventas en la moneda de inversión hasta alcanzar su meta y proteger a los inversores frente al reemplazo de los contratos que les pagan.
- No hace: garantizar ni prometer ningún retorno, pagar intereses, devolver capital ya liberado ni convertir otras monedas a la moneda de inversión. Los productos que prometen "poner dinero un tiempo y recuperarlo" son un sistema distinto y están fuera de alcance.
- Convertir fondos de la tesorería en gasto del mundo real es un proceso externo (propuesta, validación del TreasuryAdapter, ejecución del Safe, transferencia a una cuenta de off-ramp); ver la [guía Safe Treasury](Safe-Treasury.md).
