import { getClientLocale, type AppLocale } from "./i18n";

const history = {
  es: {
    paramsTitle: "Historial de cambios",
    paramsHint: "Eventos de ParamController indexados. Puede tener retraso respecto de la cadena.",
    loading: "Cargando…",
    unavailable: "El indexer no está disponible: no se puede mostrar el historial. Los valores vigentes se leen de la cadena.",
    empty: "Sin cambios indexados todavía.",
    colKey: "Clave",
    colValue: "Valor",
    colBlock: "Bloque",
    colTx: "Transacción",
    delegationsTitle: "Delegaciones indexadas",
    delegationsHint: "Mayores delegados por poder de voto según el indexer.",
    delegatesEmpty: "Sin delegados indexados todavía.",
    colDelegate: "Delegado",
    colVotes: "Votos",
    lagging: "El indexer va con retraso: su registro de tu delegación difiere de la cadena. Mostramos la cadena como valor correcto.",
    notIndexed: "El indexer todavía no registró tu delegación; la cadena es la fuente de verdad.",
  },
  en: {
    paramsTitle: "Change history",
    paramsHint: "Indexed ParamController events. It may lag behind the chain.",
    loading: "Loading…",
    unavailable: "The indexer is unavailable: history cannot be shown. Current values are read from the chain.",
    empty: "No indexed changes yet.",
    colKey: "Key",
    colValue: "Value",
    colBlock: "Block",
    colTx: "Transaction",
    delegationsTitle: "Indexed delegations",
    delegationsHint: "Top delegates by voting power according to the indexer.",
    delegatesEmpty: "No indexed delegates yet.",
    colDelegate: "Delegate",
    colVotes: "Votes",
    lagging: "The indexer is lagging: its record of your delegation differs from the chain. The chain value shown above is correct.",
    notIndexed: "The indexer has not recorded your delegation yet; the chain is the source of truth.",
  },
} as const;

export function getHistoryI18n(locale: AppLocale = getClientLocale()) {
  return history[locale];
}
