import { getClientLocale, type AppLocale } from "./i18n";

/** Texts of a read of the community modules that has not answered yet or failed (SHI-358). */
const moduleRead = {
  es: {
    loading: "Leyendo los módulos de la comunidad…",
    failed: "No se pudieron leer los módulos de la comunidad desde la red. Esto no significa que falte un módulo.",
    retrying: "Volviendo a intentar…",
    retry: "Reintentar",
  },
  en: {
    loading: "Reading the community modules…",
    failed: "The community modules could not be read from the network. This does not mean that a module is missing.",
    retrying: "Trying again…",
    retry: "Retry",
  },
} as const;

export function getModuleReadI18n(locale: AppLocale = getClientLocale()) {
  return moduleRead[locale];
}
