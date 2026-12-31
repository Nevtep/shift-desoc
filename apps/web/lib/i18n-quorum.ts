import { getClientLocale, type AppLocale } from "./i18n";

const q = {
  es: {
    rule: (pct: string) => `Quórum: ${pct}% del poder de voto total en la instantánea de la propuesta tiene que participar.`,
    binary: "Cuentan A favor + Abstención; En contra no cuenta para el quórum.",
    multiChoice: "En las propuestas de opción múltiple cada boleta cuenta todo su poder de voto, sin importar cómo se reparta.",
    both: "En propuestas binarias cuentan A favor + Abstención (En contra no); en las de opción múltiple cada boleta cuenta todo su poder de voto.",
    differs: "Las comunidades nuevas usan 51%; esta puede cambiarlo con una propuesta que llame a updateQuorumNumerator.",
    loading: "Leyendo el quórum…",
    unavailable: "No se pudo leer el quórum de esta comunidad. Las comunidades nuevas usan 51% de participación.",
    proposalUnavailable: "No se pudo leer el quórum de esta propuesta.",
  },
  en: {
    rule: (pct: string) => `Quorum: ${pct}% of the total voting power at the proposal snapshot must take part.`,
    binary: "For + Abstain count; Against does not count toward quorum.",
    multiChoice: "In multi-choice proposals every ballot counts its full voting power, however it is split across options.",
    both: "In binary proposals For + Abstain count (Against does not); in multi-choice proposals every ballot counts its full voting power.",
    differs: "New communities use 51%; this one can change it with a proposal that calls updateQuorumNumerator.",
    loading: "Reading the quorum…",
    unavailable: "This community's quorum could not be read. New communities use a 51% participation quorum.",
    proposalUnavailable: "This proposal's quorum could not be read.",
  },
} as const;

export function getQuorumI18n(locale: AppLocale = getClientLocale()) {
  return q[locale];
}
