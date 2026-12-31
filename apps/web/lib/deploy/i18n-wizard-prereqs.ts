import { getClientLocale, type AppLocale } from "../i18n";
import type { RoleHistoryProgress } from "./role-history";

/** Wizard strings for commerce wiring (SHI-295) and the zero voting power warning (SHI-327). */
const wizardPrereqs = {
  es: {
    arbitratorLabel: "Árbitro de comercio (opcional)",
    arbitratorHelp:
      "Contrato árbitro ERC-792 para disputas de órdenes. Déjalo vacío si no tienes uno: los compradores no podrán hacer reclamos, y se puede configurar más adelante.",
    arbitratorInvalid: "Ingresa la dirección 0x de un contrato árbitro, o deja el campo vacío.",
    investmentArbitratorLabel: "Árbitro de hitos de inversión (opcional)",
    workOffersArbitratorLabel: "Árbitro de ofertas de trabajo (opcional)",
    investorShareCapLabel: "Tope de participación de inversores (%)",
    investorShareCapHelp:
      "Parte máxima de cada venta que pueden cobrar todas las rondas de inversión juntas. La gobernanza puede cambiarlo después; bajarlo no afecta a las rondas existentes.",
    workShareLabel: "Parte para el trabajo (%)",
    workShareHelp:
      "Después de pagar a los inversores, esta parte del resto va a las posiciones y lo demás a la tesorería. Sin posiciones activas, todo va a la tesorería.",
    percentInvalid: "Ingresa un porcentaje entre 0 y 100, con hasta dos decimales.",
    investmentArbitratorHelp:
      "Contrato árbitro ERC-792 que decide los hitos objetados de las rondas de inversión. Sin árbitro no se pueden crear rondas con hitos; se puede configurar más adelante.",
    workOffersArbitratorHelp:
      "Contrato árbitro ERC-792 que decide los trabajos objetados. Sin árbitro no se pueden publicar ofertas de trabajo; se puede configurar más adelante.",
    zeroPowerWarning:
      "Esta comunidad tendrá poder de voto cero. Nunca podrá pasar a gobernanza hasta que un fundador reciba tokens.",
    zeroPowerAck: "Entiendo que la comunidad queda con poder de voto cero",
    safeWithoutCode: (name: string, address: string) =>
      `El contrato ${name} de Safe (${address}) no tiene código en esta red, así que no se puede crear la tesorería.`,
    roleHistory: ({ percent, minutesLeft, blocksPerQuery, slow }: RoleHistoryProgress) =>
      `Leyendo quién recibió cada rol: ${percent} %, faltan unos ${minutesLeft} min.` +
      (slow ? ` Es lento porque el nodo entrega solo ${blocksPerQuery} bloques por consulta. Para este paso conviene usar un RPC que entregue un rango mayor.` : ""),
    juryVrf: {
      missingWrapper: (chainId: number) =>
        `La red ${chainId} no tiene un wrapper de Chainlink VRF configurado, así que no se podrían sortear jurados.`,
      wrapperWithoutCode: (wrapper: string) =>
        `El wrapper de Chainlink VRF ${wrapper} no tiene código en esta red, así que no se podrían sortear jurados.`
    }
  },
  en: {
    arbitratorLabel: "Commerce arbitrator (optional)",
    arbitratorHelp:
      "ERC-792 arbitrator contract for order disputes. Leave it empty if you have none: buyers will not be able to make claims, and it can be set later.",
    arbitratorInvalid: "Enter the 0x address of an arbitrator contract, or leave the field empty.",
    investmentArbitratorLabel: "Investment milestone arbitrator (optional)",
    workOffersArbitratorLabel: "Work offers arbitrator (optional)",
    investorShareCapLabel: "Investor share cap (%)",
    investorShareCapHelp:
      "Most of each sale that all investment rounds together can collect. Governance can change it later; lowering it does not affect existing rounds.",
    workShareLabel: "Work share (%)",
    workShareHelp:
      "After investors are paid, this part of the rest goes to positions and the remainder to the treasury. With no active positions, all of it goes to the treasury.",
    percentInvalid: "Enter a percentage between 0 and 100, with up to two decimals.",
    investmentArbitratorHelp:
      "ERC-792 arbitrator contract that rules on objected milestones of investment rounds. Without one, rounds with milestones cannot be created; it can be set later.",
    workOffersArbitratorHelp:
      "ERC-792 arbitrator contract that rules on objected work. Without one, work offers cannot be published; it can be set later.",
    zeroPowerWarning:
      "This community will have zero voting power. It can never be handed to governance until a founder receives tokens.",
    zeroPowerAck: "I understand the community will have zero voting power",
    safeWithoutCode: (name: string, address: string) =>
      `Safe's ${name} (${address}) has no code on this network, so the treasury cannot be created.`,
    roleHistory: ({ percent, minutesLeft, blocksPerQuery, slow }: RoleHistoryProgress) =>
      `Reading who was granted each role: ${percent} %, about ${minutesLeft} min left.` +
      (slow ? ` It is slow because the node serves only ${blocksPerQuery} blocks per query. For this step, use an RPC that serves a larger range.` : ""),
    juryVrf: {
      missingWrapper: (chainId: number) =>
        `Network ${chainId} has no Chainlink VRF wrapper in the settings, so juries could not be drawn.`,
      wrapperWithoutCode: (wrapper: string) =>
        `The Chainlink VRF wrapper ${wrapper} has no contract code on this network, so juries could not be drawn.`
    }
  }
} as const;

export function getWizardPrereqsI18n(locale: AppLocale = getClientLocale()) {
  return wizardPrereqs[locale];
}
