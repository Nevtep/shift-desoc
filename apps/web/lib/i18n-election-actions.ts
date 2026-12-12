import { getClientLocale, type AppLocale } from "./i18n";

const electionActions = {
  es: {
    createTitle: "Abrir una elección",
    createHint: "Abrir una elección es una acción restringida: requiere permiso en el AccessManager o una propuesta de gobernanza.",
    seats: "Cupos",
    applyHours: "Ventana de postulación (horas)",
    voteHours: "Ventana de votación (horas)",
    termDays: "Mandato (días)",
    rulesCid: "CID de reglas",
    openElection: "Abrir elección",
    createProposal: "Crear propuesta de gobernanza",
    electionsTitle: "Elecciones",
    empty: "Todavía no hay elecciones en esta comunidad.",
    election: "Elección",
    phase: { applying: "Postulaciones abiertas", voting: "Votación abierta", awaiting_finalize: "Lista para finalizar", finalized: "Finalizada" },
    seatsLabel: "cupos",
    voters: "votantes",
    candidates: "Candidatos",
    noCandidates: "Sin candidatos todavía.",
    tally: "votos",
    elected: "Elegido",
    platformCid: "CID de plataforma",
    apply: "Postularme como candidato",
    vote: "Votar",
    finalize: "Finalizar",
    delegateNote:
      "Solo cuentan los votos de membresía delegados antes de abrir la elección (podés delegarte a vos mismo). El peso de tu voto es tu poder de voto en el snapshot de la elección.",
    finalizeNote: "Cualquiera puede finalizar. Los ganadores reemplazan el roster de verificadores.",
    connectWallet: "Conectá una billetera para participar.",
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
    createTitle: "Open an election",
    createHint: "Opening an election is restricted: it needs AccessManager permission or a governance proposal.",
    seats: "Seats",
    applyHours: "Application window (hours)",
    voteHours: "Voting window (hours)",
    termDays: "Term (days)",
    rulesCid: "Rules CID",
    openElection: "Open election",
    createProposal: "Create governance proposal",
    electionsTitle: "Elections",
    empty: "There are no elections in this community yet.",
    election: "Election",
    phase: { applying: "Applications open", voting: "Voting open", awaiting_finalize: "Ready to finalize", finalized: "Finalized" },
    seatsLabel: "seats",
    voters: "voters",
    candidates: "Candidates",
    noCandidates: "No candidates yet.",
    tally: "votes",
    elected: "Elected",
    platformCid: "Platform CID",
    apply: "Apply as candidate",
    vote: "Vote",
    finalize: "Finalize",
    delegateNote:
      "Only membership votes delegated before the election opened count (you can delegate to yourself). Your vote weight is your voting power at the election snapshot.",
    finalizeNote: "Anyone can finalize. Winners replace the verifier roster.",
    connectWallet: "Connect a wallet to take part.",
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

export function getElectionActionsI18n(locale: AppLocale = getClientLocale()) {
  return electionActions[locale];
}
