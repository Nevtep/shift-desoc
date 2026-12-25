import { getClientLocale, type AppLocale } from "./i18n";

const reputation = {
  es: {
    verifier: {
      title: "Reputación del verificador",
      votes: "Votos emitidos",
      matches: "Coincidencias con el resultado final",
      missed: "Omitidos",
      missedHint: "Asignado a un panel pero sin votar; no cuenta para la precisión.",
      accuracy: "Precisión",
      matchedOf: (matches: number, votes: number) =>
        `${matches} de ${votes} ${votes === 1 ? "voto coincidió" : "votos coincidieron"} con el resultado final`,
      noVotes: "Todavía no hay votos resueltos",
      unavailable: "La reputación no está disponible desde el indexador todavía.",
      note: "La reputación es la precisión del voto frente al resultado final, no una recompensa.",
      columnAccuracy: "Precisión"
    },
    profile: {
      metaTitle: "Perfil público",
      metaDescription: "Reputación pública y verificable de una billetera en las comunidades de Shift.",
      title: "Perfil público",
      address: "Dirección de la billetera",
      copy: "Copiar dirección",
      copied: "Dirección copiada",
      explorer: "Ver en el explorador de bloques",
      loading: "Cargando perfil…",
      unavailable: "No disponible: no se pudo leer el indexador, así que no se muestra reputación.",
      invalid: "Esa no es una dirección de billetera válida.",
      retry: "Reintentar",
      empty: "Todavía no hay actividad indexada para esta billetera.",
      communities: "Comunidades",
      community: (id: number) => `Comunidad #${id}`,
      sbts: "SBTs",
      kinds: { WORK: "Trabajo", ROLE: "Rol", CREDENTIAL: "Credencial", POSITION: "Posición", INVESTMENT: "Inversión" },
      noSbts: "Sin SBTs",
      workReputation: "Reputación de trabajo (WORK)",
      points: (n: number | string) => `${n} puntos`,
      workPending: "Todavía no disponible",
      verifierAccuracy: "Precisión como verificador",
      noResolvedVotes: "Todavía no hay votos resueltos",
      notVerifier: "Sin actividad de verificador en esta comunidad",
      firstSeen: (date: string) => `Visto por primera vez el ${date}`,
      sbtList: "SBTs y transacciones de emisión",
      sbtStatus: { active: "Activo", revoked: "Revocado", closed: "Cerrado" },
      mintTx: "Transacción de emisión",
      noMintTx: "Sin transacción de emisión indexada",
      sbtListUnavailable: "No se pudo leer la lista de SBTs desde el indexador.",
      footer: "Todo lo que se muestra en esta página son datos públicos on-chain agregados por el indexador de Shift.",
      ownProfileLink: "Ver mi perfil público",
      memberProfileLink: (who: string) => `Perfil público de ${who}`
    }
  },

  en: {
    verifier: {
      title: "Verifier reputation",
      votes: "Votes cast",
      matches: "Matches with the final outcome",
      missed: "Missed",
      missedHint: "Assigned to a panel but did not vote; excluded from accuracy.",
      accuracy: "Accuracy",
      matchedOf: (matches: number, votes: number) =>
        `${matches} of ${votes} ${votes === 1 ? "vote" : "votes"} matched the final outcome`,
      noVotes: "No resolved votes yet",
      unavailable: "Reputation is not available from the indexer yet.",
      note: "Reputation is vote accuracy against the final outcome, not a reward.",
      columnAccuracy: "Accuracy"
    },
    profile: {
      metaTitle: "Public profile",
      metaDescription: "Public, verifiable reputation of a wallet across Shift communities.",
      title: "Public profile",
      address: "Wallet address",
      copy: "Copy address",
      copied: "Address copied",
      explorer: "View on block explorer",
      loading: "Loading profile…",
      unavailable: "Unavailable: the indexer could not be read, so no reputation is shown.",
      invalid: "That is not a valid wallet address.",
      retry: "Retry",
      empty: "No activity indexed for this wallet yet.",
      communities: "Communities",
      community: (id: number) => `Community #${id}`,
      sbts: "SBTs",
      kinds: { WORK: "Work", ROLE: "Role", CREDENTIAL: "Credential", POSITION: "Position", INVESTMENT: "Investment" },
      noSbts: "No SBTs",
      workReputation: "WORK reputation",
      points: (n: number | string) => `${n} points`,
      workPending: "Not available yet",
      verifierAccuracy: "Verifier accuracy",
      noResolvedVotes: "No resolved votes yet",
      notVerifier: "No verifier activity in this community",
      firstSeen: (date: string) => `First seen ${date}`,
      sbtList: "SBTs and mint transactions",
      sbtStatus: { active: "Active", revoked: "Revoked", closed: "Closed" },
      mintTx: "Mint transaction",
      noMintTx: "No mint transaction indexed",
      sbtListUnavailable: "The SBT list could not be read from the indexer.",
      footer: "Everything on this page is public on-chain data aggregated by the Shift indexer.",
      ownProfileLink: "View my public profile",
      memberProfileLink: (who: string) => `Public profile of ${who}`
    }
  }
} as const;

export function getReputationI18n(locale: AppLocale = getClientLocale()) {
  return reputation[locale];
}
