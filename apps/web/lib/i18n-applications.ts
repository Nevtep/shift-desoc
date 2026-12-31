import { getClientLocale, type AppLocale } from "./i18n";

const applications = {
  es: {
    applyTitle: "Postularme",
    option: "Opción",
    evidence: "Evidencia (CID de IPFS o link)",
    apply: "Postularme",
    connect: "Conectá una billetera para postularte.",
    nothingOpen: "No hay nada abierto para postulaciones por ahora.",
    myTitle: "Mis postulaciones",
    myEmpty: "Todavía no te postulaste.",
    status: { pending: "Pendiente", approved: "Aprobada" },
    sending: "Confirmá en tu billetera…",
    confirmed: "Transacción confirmada.",
    viewTx: "Ver en el explorador",
    queueTitle: "Postulaciones de credenciales pendientes",
    queueEmpty: "No hay postulaciones de credenciales pendientes.",
    approve: "Aprobar",
    createProposal: "Crear propuesta de gobernanza",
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
    applyTitle: "Apply",
    option: "Option",
    evidence: "Evidence (IPFS CID or link)",
    apply: "Apply",
    connect: "Connect a wallet to apply.",
    nothingOpen: "Nothing is open for applications right now.",
    myTitle: "My applications",
    myEmpty: "You have not applied yet.",
    status: { pending: "Pending", approved: "Approved" },
    sending: "Confirm in your wallet…",
    confirmed: "Transaction confirmed.",
    viewTx: "View on explorer",
    queueTitle: "Pending credential applications",
    queueEmpty: "No pending credential applications.",
    approve: "Approve",
    createProposal: "Create governance proposal",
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

export function getApplicationsI18n(locale: AppLocale = getClientLocale()) {
  return applications[locale];
}
