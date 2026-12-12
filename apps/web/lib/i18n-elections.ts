import { getClientLocale, type AppLocale } from "./i18n";

const elections = {
  es: {
    title: "Elecciones de verifiers",
    notice: "Las elecciones de verificadores se abren, votan y finalizan on-chain; al finalizar, los ganadores reemplazan el roster. El historial muestra cada actualización del conjunto, también las hechas con setVerifierSet.",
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
    notice: "Verifier elections are opened, voted and finalized on chain; when finalized, the winners replace the roster. The history lists every set update, including those made with setVerifierSet.",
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
