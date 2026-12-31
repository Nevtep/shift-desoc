import { revertReason } from "./admin/write-surface";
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
    failures: "Últimos avisos fallidos",
    failuresHelp: "El SBT se emitió o terminó igual. El aviso no se repite: corrija cada caso con las funciones del propio add-on.",
    issued: "emisión",
    ended: "fin",
    add: "Agregar add-on",
    remove: "Quitar add-on",
    address: "Dirección del contrato",
    errors: {
      duplicate: "Ese add-on ya está agregado.",
      tooMany: "La comunidad ya tiene el máximo de add-ons. Quite uno antes de agregar otro.",
      notAddon: "Esa dirección no es un add-on: debe ser un contrato que declare la interfaz IShiftAddon.",
      unknown: "Ese add-on no está agregado.",
    },
  },
  en: {
    title: "Add-ons",
    subtitle: "Community contracts that are told when an SBT is issued or ended. They run inside the same transaction: review the code of each one before adding it.",
    loading: "Loading…",
    readError: "The add-on list could not be read.",
    historyError: "The history of failed notices could not be read.",
    empty: "The community has no add-ons.",
    failedCalls: "Failed notices",
    failures: "Latest failed notices",
    failuresHelp: "The SBT was issued or ended anyway. The notice is not sent again: fix each case with the add-on's own functions.",
    issued: "issued",
    ended: "ended",
    add: "Add an add-on",
    remove: "Remove an add-on",
    address: "Contract address",
    errors: {
      duplicate: "That add-on is already added.",
      tooMany: "The community already has the maximum number of add-ons. Remove one before adding another.",
      notAddon: "That address is not an add-on: it must be a contract that declares the IShiftAddon interface.",
      unknown: "That add-on is not added.",
    },
  },
} as const;

export function getAddonsI18n(locale: AppLocale = getClientLocale()) {
  return addons[locale];
}

const REASONS = { "Already added": "duplicate", "Too many add-ons": "tooMany", "Not an add-on": "notAddon", "Unknown add-on": "unknown" } as const;

/** Why `addAddon` or `removeAddon` was refused; any other failure keeps its message. */
export function explainAddonError(error: unknown, locale: AppLocale = getClientLocale()): string {
  const key = REASONS[revertReason(error) as keyof typeof REASONS];
  if (key) return addons[locale].errors[key];
  return error instanceof Error ? error.message : String(error);
}
