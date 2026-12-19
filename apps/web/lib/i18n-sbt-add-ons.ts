import { getClientLocale, type AppLocale } from "./i18n";

const s = {
  es: {
    title: "Complementos del SBT",
    body: "Un complemento es un contrato de la comunidad que recibe un aviso cuando se emite un SBT y cuando uno termina. No puede modificar el SBT y, si falla, la emisión o el cierre siguen adelante. Solo la autoridad de la comunidad puede registrarlos (máximo 8).",
    moduleMissing: "El SBT de valor no está desplegado en esta comunidad.",
    loading: "Cargando…",
    readError: "No se pudo leer el indexer.",
    registered: "Complementos registrados",
    noAddOns: "Todavía no hay complementos registrados.",
    active: "Activo",
    removed: "Quitado",
    addTitle: "Registrar un complemento",
    removeTitle: "Quitar un complemento",
    addOnLabel: "Dirección del complemento",
    addOnHelp: "El contrato debe declarar que implementa la interfaz de complementos (ERC-165).",
    summaryAdd: "Registrar complemento",
    summaryRemove: "Quitar complemento",
    failures: "Avisos que fallaron",
    noFailures: "Ningún complemento ha fallado.",
    failuresBody: "Un aviso falla si el complemento revierte, se queda sin gas o la transacción llegó con poco gas. La emisión o el cierre no se bloquean.",
    issued: "emisión",
    ended: "cierre",
    token: "SBT",
    errors: {
      duplicate: "Ese complemento ya está registrado.",
      tooMany: "Ya hay 8 complementos registrados, el máximo permitido. Quitá uno antes de agregar otro.",
      notAddOn: "Esa dirección no es un complemento válido: debe ser un contrato que implemente la interfaz de complementos.",
      unknown: "Ese complemento no está registrado.",
      zeroAddress: "La dirección no puede estar vacía.",
      unauthorized: "Tu cuenta no tiene autoridad para registrar complementos; solo la autoridad de la comunidad puede hacerlo.",
    },
  },
  en: {
    title: "SBT add-ons",
    body: "An add-on is a community contract that gets a notice when an SBT is issued and when one ends. It cannot change the SBT, and if it fails the issuance or ending still goes through. Only the community authority can register them (maximum 8).",
    moduleMissing: "The valuable action SBT is not deployed in this community.",
    loading: "Loading…",
    readError: "Could not read the indexer.",
    registered: "Registered add-ons",
    noAddOns: "No add-ons are registered yet.",
    active: "Active",
    removed: "Removed",
    addTitle: "Register an add-on",
    removeTitle: "Remove an add-on",
    addOnLabel: "Add-on address",
    addOnHelp: "The contract must declare that it implements the add-on interface (ERC-165).",
    summaryAdd: "Register add-on",
    summaryRemove: "Remove add-on",
    failures: "Notices that failed",
    noFailures: "No add-on has failed.",
    failuresBody: "A notice fails when the add-on reverts, runs out of gas, or the transaction arrived with too little gas. The issuance or ending is never blocked.",
    issued: "issuance",
    ended: "ending",
    token: "SBT",
    errors: {
      duplicate: "That add-on is already registered.",
      tooMany: "8 add-ons are already registered, the maximum. Remove one before adding another.",
      notAddOn: "That address is not a valid add-on: it must be a contract that implements the add-on interface.",
      unknown: "That add-on is not registered.",
      zeroAddress: "The address cannot be empty.",
      unauthorized: "Your account has no authority to register add-ons; only the community authority can.",
    },
  },
} as const;

export function getSbtAddOnsI18n(locale: AppLocale = getClientLocale()) {
  return s[locale];
}

/** Readable text for the reverts of `addAddOn` / `removeAddOn`; anything else is returned untouched. */
export function describeAddOnError(message: string, locale: AppLocale = getClientLocale()): string {
  const e = s[locale].errors;
  if (message.includes("Add-on already registered")) return e.duplicate;
  if (message.includes("Too many add-ons")) return e.tooMany;
  if (message.includes("Not an add-on")) return e.notAddOn;
  if (message.includes("Unknown add-on")) return e.unknown;
  if (message.includes("ZeroAddress")) return e.zeroAddress;
  if (message.includes("AccessManagedUnauthorized")) return e.unauthorized;
  return message;
}
