import { getClientLocale, type AppLocale } from "./i18n";

const addons = {
  es: {
    title: "Add-ons",
    subtitle: "Contratos de la comunidad que reciben un aviso cuando se emite o termina un SBT. Corren dentro de la misma transacción: revise el código de cada uno antes de agregarlo.",
    loading: "Cargando…",
    readError: "No se pudo leer la lista de add-ons.",
    historyError: "No se pudo leer el historial de avisos fallidos.",
    empty: "La comunidad no tiene add-ons.",
    failedCalls: "Avisos fallidos",
    lastFailure: "Último fallo: SBT",
    add: "Agregar add-on",
    remove: "Quitar add-on",
    address: "Dirección del contrato",
  },
  en: {
    title: "Add-ons",
    subtitle: "Community contracts that are told when an SBT is issued or ended. They run inside the same transaction: review the code of each one before adding it.",
    loading: "Loading…",
    readError: "The add-on list could not be read.",
    historyError: "The history of failed notices could not be read.",
    empty: "The community has no add-ons.",
    failedCalls: "Failed notices",
    lastFailure: "Last failure: SBT",
    add: "Add an add-on",
    remove: "Remove an add-on",
    address: "Contract address",
  },
} as const;

export function getAddonsI18n(locale: AppLocale = getClientLocale()) {
  return addons[locale];
}
