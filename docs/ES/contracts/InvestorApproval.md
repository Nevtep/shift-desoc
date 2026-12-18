# Contrato InvestorApproval

## Propósito y función

InvestorApproval **cuenta los votos de los inversores por cohorte y no ejecuta nada**. Da a los inversores a quienes todavía se les adeuda dinero dos protecciones sobre los contratos y las monedas que les pagan:

1. **Aprobación para reemplazar un contrato que paga a los inversores** (el RevenueRouter o el InvestmentCohortManager). Cada cohorte adeudada debe aprobar una dirección exacta por mayoría de su propio peso. **El silencio no aprueba.**
2. **Objeción a una nueva moneda del Marketplace.** Una nueva moneda queda bloqueada cuando una mayoría de cualquier cohorte adeudada objeta dentro de la ventana. **El silencio aprueba.**

Un contrato por comunidad, desplegado por el EconomicLayerFactory junto con el [CohortRegistry](CohortRegistry.md) que lee.

## Peso y conteo

- Una cohorte está **adeudada** mientras `CohortRegistry.owedTotal(cohortId) > 0`: lo que todavía se le debe según su meta de retorno, contando el dinero aún no liberado. Las rondas abiertas también cuentan, sin esperar a que cierren.
- Dentro de una cohorte, lo que se adeuda a cada inversor es proporcional a lo que invirtió, por lo que una mayoría del dinero invertido es una mayoría del peso. El contrato compara `investedBy` con lo recaudado (`raised`) por la cohorte.
- **El conteo es por cohorte, nunca agregado.** Una cohorte que la propia comunidad financia nunca puede superar en votos a las demás.
- Volver a llamar después de invertir más suma solo la diferencia.

## Funciones clave y lógica

| Función | Quién | Propósito |
| --- | --- | --- |
| `approve(cohortId, kind, target)` | Cualquier inversor de la cohorte | Aprueba reemplazar el contrato de tipo `kind` (`1` router, `2` cohort manager) exactamente por `target`. Los inversores no proponen; aprueban una dirección exacta. |
| `isApproved(kind, target)` | Vista | Verdadero cuando cada cohorte adeudada aprobó `target` por mayoría, o cuando no se adeuda a nadie. |
| `hasOwedCohort()` | Vista | Verdadero mientras se adeude algo a alguna cohorte. |
| `openObjection(key, duration)` | `INVESTOR_APPROVAL_OBJECTION_ROLE` (22), en poder del Marketplace | Abre una ventana de objeción para una moneda propuesta. |
| `object(cohortId, key)` | Cualquier inversor de una cohorte adeudada, dentro de la ventana | Suma el peso del inversor a la objeción. |
| `blocked(key)` | Vista | Verdadero cuando una mayoría de cualquier cohorte adeudada objetó. |
| `approvalKey(kind, target)` | Pura | Clave de una aprobación. |

Eventos: `Approved`, `ObjectionOpened`, `Objected`.

## Cómo funciona un reemplazo

- `CohortRegistry.setRevenueRouter`, `CohortRegistry.setCohortManager` y `Marketplace.setRevenueRouter` consultan `isApproved` antes de cambiar la dirección. La primera asignación en el despliegue es libre; después, la verificación se aplica **tanto** en la fase de administración como en modo gobernanza.
- El cambio es una propuesta de gobernanza normal. La aprobación puede llegar en cualquier momento antes de la ejecución. Sin ella, la ejecución falla, la operación queda en el timelock y puede ejecutarse más tarde sin una nueva votación. Si la comunidad cambia de opinión, la gobernanza la cancela.
- Sin inversores adeudados, `isApproved` es verdadero y la gobernanza decide sola.
- Cada cohorte termina con el cohort manager que la creó, por lo que un manager nuevo solo afecta a las rondas nuevas.

## Cómo funciona la objeción a una moneda

Cuando la comunidad propone una moneda en el Marketplace mientras se adeuda algo a alguna cohorte, el Marketplace abre una ventana de `CURRENCY_OBJECTION_WINDOW` (7 días por defecto, de 1 a 30 días, en ParamController). Al terminar la ventana, cualquiera llama a `Marketplace.acceptCurrency`: la moneda se acepta salvo que esté `blocked`; en ese caso se cierra como rechazada. Si no se adeuda nada a nadie, la moneda se acepta de inmediato.

## Puntos de integración

- **CohortRegistry:** `getActiveCohorts`, `owedTotal`, `investedBy`, `getCohort().raised`; guarda la dirección de este contrato (se fija una vez).
- **Marketplace:** guarda la dirección de este contrato (se fija una vez), lo consulta antes de cambiar su router y abre la ventana de objeción de monedas.
- **Gobernanza:** las propuestas cuya ejecución depende de `isApproved`.
