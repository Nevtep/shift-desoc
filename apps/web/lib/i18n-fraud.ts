import { getClientLocale, type AppLocale } from "./i18n";

const fraud = {
  es: {
    juryTitle: "Selección de jurados",
    noSelection: "Todavía no se indexó una selección de jurados para este engagement.",
    selectionBlock: "Bloque",
    selectionSeed: "Número aleatorio",
    weighted: "Ponderada por poder",
    unweighted: "Sin ponderar",
    totalPower: "Poder total",
    jurors: "jurados",
    reportsTitle: "Reportes de fraude",
    noReports: "No hay reportes de fraude para este engagement.",
    noReportsCommunity: "No hay reportes de fraude en esta comunidad.",
    evidence: "Evidencia",
    resolved: "Resuelto",
    open: "Abierto",
    status: { ACTIVE: "Activo", BANNED: "Baneado", NOT_ELIGIBLE: "No elegible", UNKNOWN: "Desconocido" },
    reportTitle: "Reportar fraude",
    offendersLabel: "Jurados infractores",
    evidenceLabel: "CID de evidencia",
    report: "Reportar fraude",
    createProposal: "Crear propuesta de gobernanza",
    banHint: "Un reporte no banea por sí solo: el ban se decide con VerifierElection.banVerifiers.",
    loading: "Cargando jurados y reportes…",
    indexerError: "No se pudo leer el indexer; no mostramos datos inventados.",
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
    },
    communityTitle: "Reportes de fraude de la comunidad",
    colEngagement: "Engagement"
  },
  en: {
    juryTitle: "Juror selection",
    noSelection: "No juror selection has been indexed for this engagement yet.",
    selectionBlock: "Block",
    selectionSeed: "Random number",
    weighted: "Weighted by power",
    unweighted: "Unweighted",
    totalPower: "Total power",
    jurors: "jurors",
    reportsTitle: "Fraud reports",
    noReports: "No fraud reports for this engagement.",
    noReportsCommunity: "No fraud reports in this community.",
    evidence: "Evidence",
    resolved: "Resolved",
    open: "Open",
    status: { ACTIVE: "Active", BANNED: "Banned", NOT_ELIGIBLE: "Not eligible", UNKNOWN: "Unknown" },
    reportTitle: "Report fraud",
    offendersLabel: "Offending jurors",
    evidenceLabel: "Evidence CID",
    report: "Report fraud",
    createProposal: "Create governance proposal",
    banHint: "A report does not ban by itself: bans are decided with VerifierElection.banVerifiers.",
    loading: "Loading jurors and reports…",
    indexerError: "The indexer could not be read; we do not show made-up data.",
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
    },
    communityTitle: "Community fraud reports",
    colEngagement: "Engagement"
  }
} as const;

export function getFraudI18n(locale: AppLocale = getClientLocale()) {
  return fraud[locale];
}
