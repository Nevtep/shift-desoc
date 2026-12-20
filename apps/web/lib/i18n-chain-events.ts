import { getChain, getChainName } from "./chains/registry";
import { ChainEventsError, LOG_CHUNK_BLOCKS } from "./deploy/recent-logs";
import { getClientLocale, type AppLocale } from "./i18n";

/** Why a search of events failed, with the variable that fixes it when the cause is the node. */
export function describeChainEventsFailure(error: unknown, chainId: number, locale: AppLocale = getClientLocale()): string {
  if (!(error instanceof ChainEventsError)) return (error as { shortMessage?: string }).shortMessage ?? (error instanceof Error ? error.message : String(error));
  const network = getChainName(chainId);
  const variable = getChain(chainId)?.rpcVariable;
  const blocks = LOG_CHUNK_BLOCKS.toLocaleString(locale === "es" ? "es-AR" : "en-US");
  return locale === "es"
    ? `El nodo de ${network} no entregó los eventos de esta búsqueda. Configurá ${variable} con un nodo que acepte eth_getLogs de ${blocks} bloques. Respuesta del nodo: ${error.message}`
    : `The node of ${network} did not serve the events of this search. Set ${variable} to a node that accepts eth_getLogs over ${blocks} blocks. Answer of the node: ${error.message}`;
}
