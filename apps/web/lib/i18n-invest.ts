import { getClientLocale, type AppLocale } from "./i18n";

/**
 * Investor-facing copy (SHI-319 S5). Plain risk wording: the words "guaranteed", "guarantee", "ROI" and
 * "return" (and their Spanish equivalents) must not appear here; a unit test enforces it.
 */
const invest = {
  es: {
    title: "Invertir en esta ronda",
    intro: "Indica el monto en USDC y confirma. Tu dinero queda en depósito hasta que la ronda cierra.",
    statementTitle: "Lee esto antes de invertir",
    statement: [
      "Tu dinero queda en depósito en el contrato de la ronda hasta que cierra; después llega a la tesorería de la comunidad por partes, a medida que se cumplen los hitos.",
      "Solo puedes retirar si la ronda falla (no llega al mínimo en la fecha límite) o si un hito vence sin presentarse o el jurado lo rechaza; en ese caso recuperas lo que todavía no se entregó.",
      "El repago proviene únicamente de las ventas futuras de la comunidad en la moneda de inversión, a través de la cascada de ingresos, hasta el objetivo de recuperación de esta ronda.",
      "La comunidad puede perder todo el dinero que ya recibió.",
    ],
    acknowledge: "Leí y entiendo este aviso.",
    recoveryTarget: "Objetivo de recuperación",
    remaining: "Falta para el objetivo",
    amount: "Monto en USDC",
    tooManyDecimals: (n: number) => `El USDC admite hasta ${n} decimales.`,
    balance: "Tu saldo",
    allowance: "Aprobado para la inversión",
    approve: "Aprobar USDC",
    invest: "Invertir",
    stepsApprove: "Primero apruebas el USDC y después inviertes (2 transacciones).",
    stepsDirect: "Ya tienes el USDC aprobado: se invierte en 1 transacción.",
    submitted: "Transacción enviada",
    confirmed: "Inversión confirmada.",
    failed: "La transacción falló",
    rejected: "Rechazaste la firma en tu wallet; no se envió nada.",
    loading: "Cargando…",
    moduleMissing: "Las inversiones no están desplegadas en esta comunidad.",
    unavailable: "No se pudo leer la información on-chain de la ronda.",
    blocked: {
      "wallet-disconnected": "Conecta tu wallet para invertir.",
      loading: "Leyendo saldo y aprobación…",
      amount: "Ingresa un monto mayor a cero.",
      paused: "Las inversiones están en pausa.",
      "round-closed": "Esta ronda ya no recibe inversiones.",
      "above-target": "El monto supera lo que falta para el objetivo.",
      "insufficient-usdc": "No tienes suficiente USDC.",
      acknowledge: "Marca que leíste el aviso para continuar.",
    },
  },
  en: {
    title: "Invest in this round",
    intro: "Enter the amount in USDC and confirm. Your money stays in escrow until the round closes.",
    statementTitle: "Read this before you invest",
    statement: [
      "Your money stays in escrow in the round's contract until the round closes; then it reaches the community treasury in parts, as milestones are met.",
      "You can withdraw only if the round fails (below its minimum at the deadline) or a milestone passes its due date without submission or the jury rejects it; then you get back what was not yet delivered.",
      "Repayment comes only from the community's future sales in the investment currency, through the revenue waterfall, up to this round's recovery target.",
      "The community can lose all of the money it already received.",
    ],
    acknowledge: "I have read and understand this notice.",
    recoveryTarget: "Recovery target",
    remaining: "Left to reach the target",
    amount: "Amount in USDC",
    tooManyDecimals: (n: number) => `USDC supports up to ${n} decimals.`,
    balance: "Your balance",
    allowance: "Approved for investing",
    approve: "Approve USDC",
    invest: "Invest",
    stepsApprove: "You approve the USDC first and then invest (2 transactions).",
    stepsDirect: "Your USDC is already approved: investing takes 1 transaction.",
    submitted: "Transaction submitted",
    confirmed: "Investment confirmed.",
    failed: "Transaction failed",
    rejected: "You rejected the signature in your wallet; nothing was sent.",
    loading: "Loading…",
    moduleMissing: "Investments are not deployed in this community.",
    unavailable: "The round's on-chain data could not be read.",
    blocked: {
      "wallet-disconnected": "Connect your wallet to invest.",
      loading: "Reading balance and approval…",
      amount: "Enter an amount above zero.",
      paused: "Investments are paused.",
      "round-closed": "This round no longer takes investments.",
      "above-target": "The amount is above what is left to reach the target.",
      "insufficient-usdc": "You do not have enough USDC.",
      acknowledge: "Tick that you have read the notice to continue.",
    },
  },
} as const;

export function getInvestI18n(locale: AppLocale = getClientLocale()) {
  return invest[locale];
}
