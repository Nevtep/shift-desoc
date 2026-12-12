import { getClientLocale, type AppLocale } from "./i18n";

const elections = {
  es: {
    title: "Elecciones de verifiers",
    notice: "VerifierElection no implementa abrir, postular, votar ni finalizar: el conjunto electo llega on-chain con setVerifierSet, normalmente por una propuesta de gobernanza. Esta vista muestra esos resultados.",
    history: "Conjuntos de verifiers aplicados",
    empty: "El conjunto de verifiers todavía no se actualizó.",
    current: "Conjunto vigente",
    block: "Bloque",
    reason: "Razón",
    manage: "Gestionar verifiers",
    loading: "Cargando…",
    indexerError: "No se pudo leer el indexer; no mostramos datos inventados."
  },
  en: {
    title: "Verifier elections",
    notice: "VerifierElection does not implement open, apply, vote or finalize: the elected set lands on chain through setVerifierSet, normally by a governance proposal. This view shows those results.",
    history: "Applied verifier sets",
    empty: "The verifier set has not been updated yet.",
    current: "Current set",
    block: "Block",
    reason: "Reason",
    manage: "Manage verifiers",
    loading: "Loading…",
    indexerError: "The indexer could not be read; we do not show made-up data."
  }
} as const;

export function getElectionsI18n(locale: AppLocale = getClientLocale()) {
  return elections[locale];
}
