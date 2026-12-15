import { getClientLocale, type AppLocale } from "./i18n";

const q = {
  es: {
    rule: (pct: string) => `Quórum: ${pct}% del poder de voto total en la instantánea de la propuesta tiene que participar (A favor + Abstención; En contra no cuenta para el quórum).`,
    differs: "Las comunidades nuevas usan 51%; esta puede cambiarlo con una propuesta que llame a updateQuorumNumerator.",
    loading: "Leyendo el quórum…",
    unavailable: "No se pudo leer el quórum de esta comunidad. Las comunidades nuevas usan 51% de participación.",
  },
  en: {
    rule: (pct: string) => `Quorum: ${pct}% of the total voting power at the proposal snapshot must take part (For + Abstain; Against does not count toward quorum).`,
    differs: "New communities use 51%; this one can change it with a proposal that calls updateQuorumNumerator.",
    loading: "Reading the quorum…",
    unavailable: "This community's quorum could not be read. New communities use a 51% participation quorum.",
  },
} as const;

export function getQuorumI18n(locale: AppLocale = getClientLocale()) {
  return q[locale];
}
