import { getClientLocale, type AppLocale } from "./i18n";

const revoke = {
  es: {
    title: "Revocar engagement",
    hint: "Revocar marca el engagement como revocado y cierra su SBT. No deshace pagos ya emitidos.",
    revoke: "Revocar engagement",
    confirm: "Confirmar revocación",
    cancel: "Cancelar",
    createProposal: "Crear propuesta de gobernanza",
    sending: "Confirmá en tu billetera…",
    confirmed: "Transacción confirmada.",
    viewTx: "Ver en el explorador",
    proposalReady: "Preparamos la llamada exacta como borrador de propuesta.",
    openProposalBuilder: "Abrir el constructor de propuestas",
    proposalFailed: "No se pudo preparar la propuesta (sin almacenamiento del navegador o sin gobernador).",
    authority: {
      unknown: "Verificando tus permisos en el AccessManager…",
      unavailable: "No pudimos verificar tus permisos; la ejecución directa está deshabilitada.",
      unauthorized: "La billetera conectada no está autorizada para esta acción en el AccessManager.",
      delayed: "La billetera conectada solo está autorizada tras un retraso de ejecución; la ejecución directa está deshabilitada."
    }
  },
  en: {
    title: "Revoke engagement",
    hint: "Revoking marks the engagement as revoked and closes its SBT. It does not undo payouts already issued.",
    revoke: "Revoke engagement",
    confirm: "Confirm revoke",
    cancel: "Cancel",
    createProposal: "Create governance proposal",
    sending: "Confirm in your wallet…",
    confirmed: "Transaction confirmed.",
    viewTx: "View on explorer",
    proposalReady: "The exact call was prepared as a proposal draft.",
    openProposalBuilder: "Open the proposal builder",
    proposalFailed: "The proposal could not be prepared (browser storage unavailable, or no governor).",
    authority: {
      unknown: "Checking your AccessManager permissions…",
      unavailable: "We could not verify your permissions; direct execution is disabled.",
      unauthorized: "The connected wallet is not authorized for this action on the AccessManager.",
      delayed: "The connected wallet is authorized only after an execution delay; direct execution is disabled."
    }
  }
} as const;

export function getRevokeI18n(locale: AppLocale = getClientLocale()) {
  return revoke[locale];
}
