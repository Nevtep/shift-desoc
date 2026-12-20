import { getClientLocale, type AppLocale } from "./i18n";

const voting = {
  es: {
    title: "Poder de voto",
    subtitle: "Tu saldo del token de membresía y a quién delegaste. Solo los votos delegados cuentan en la gobernanza.",
    connect: "Conectá tu wallet para ver tu poder de voto.",
    missingToken: "No se encontró el token de membresía de esta comunidad.",
    loading: "Cargando…",
    readError: "No se pudo leer el token.",
    balance: "Saldo",
    votes: "Poder de voto actual",
    delegatee: "Delegado a",
    statusUndelegated: "Sin delegar",
    statusSelf: "Delegado a vos mismo",
    statusOther: "Delegado a otra dirección",
    warning: "Tenés tokens pero no delegaste: tu poder de voto es 0. Delegá en vos mismo para votar.",
    delegateSelf: "Delegar en mí",
    delegateOther: "Delegar en otra dirección",
    otherLabel: "Dirección del delegado",
    invalidAddress: "Dirección inválida.",
    success: "Transacción enviada:",
    failed: "Falló la transacción:",
    opens: "Apertura de la votación",
    closes: "Cierre de la votación",
  },
  en: {
    title: "Voting power",
    subtitle: "Your membership token balance and who you delegated to. Only delegated votes count in governance.",
    connect: "Connect your wallet to see your voting power.",
    missingToken: "This community's membership token was not found.",
    loading: "Loading…",
    readError: "The token could not be read.",
    balance: "Balance",
    votes: "Current voting power",
    delegatee: "Delegated to",
    statusUndelegated: "Not delegated",
    statusSelf: "Delegated to yourself",
    statusOther: "Delegated to another address",
    warning: "You hold tokens but have not delegated: your voting power is 0. Delegate to yourself to vote.",
    delegateSelf: "Delegate to myself",
    delegateOther: "Delegate to another address",
    otherLabel: "Delegatee address",
    invalidAddress: "Invalid address.",
    success: "Transaction sent:",
    failed: "Transaction failed:",
    opens: "Voting opens",
    closes: "Voting closes",
  },
} as const;

export function getVotingI18n(locale: AppLocale = getClientLocale()) {
  return voting[locale];
}
