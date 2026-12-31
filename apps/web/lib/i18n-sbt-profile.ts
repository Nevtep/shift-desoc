import { getClientLocale, type AppLocale } from "./i18n";

const profile = {
  es: {
    title: "Perfil de SBTs",
    kinds: { WORK: "Trabajo", ROLE: "Rol", CREDENTIAL: "Credencial", POSITION: "Posición", INVESTMENT: "Inversión" },
    active: "Activos",
    empty: "Esta billetera no tiene SBTs en esta comunidad.",
    invalid: "Esa no es una dirección de billetera válida.",
    loading: "Cargando…",
    indexerError: "No se pudo leer el indexer; no mostramos datos inventados.",
    issued: "Emitido",
    token: "Token",
    verifierPower: "Poder de verifier",
    linkedTo: "Vinculado a la posición",
    walletTitle: "Mis SBTs",
    walletEmpty: "Todavía no hay SBTs indexados para esta billetera.",
    points: "Puntos",
    openProfile: "Abrir perfil de SBTs",
    community: "Comunidad"
  },
  en: {
    title: "SBT profile",
    kinds: { WORK: "Work", ROLE: "Role", CREDENTIAL: "Credential", POSITION: "Position", INVESTMENT: "Investment" },
    active: "Active",
    empty: "This wallet holds no SBTs in this community.",
    invalid: "That is not a valid wallet address.",
    loading: "Loading…",
    indexerError: "The indexer could not be read; we do not show made-up data.",
    issued: "Issued",
    token: "Token",
    verifierPower: "Verifier power",
    linkedTo: "Linked to position",
    walletTitle: "My SBTs",
    walletEmpty: "No SBTs indexed for this wallet yet.",
    points: "Points",
    openProfile: "Open SBT profile",
    community: "Community"
  }
} as const;

export function getSbtProfileI18n(locale: AppLocale = getClientLocale()) {
  return profile[locale];
}
