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
    },
    plannedLabels: {
      supportPaymentTokenRevenue: "Aceptar USDC en ingresos",
      allowTreasuryCollection: "Permitir que la tesorería cobre las ventas",
      setHousingStockProvider: "Conectar la vivienda a la tienda",
      setDisputeReceiver: "Conectar disputas con el Marketplace",
      setArbitrator: "Configurar el árbitro de comercio",
      keepCredentialApprover: "Conservar el rol de aprobador de credenciales",
      setCohortInvestorApproval: "Conectar las cohortes con la aprobación de inversores",
      setCohortRevenueRouter: "Conectar las cohortes con el RevenueRouter",
      setCohortManager: "Conectar las cohortes con el gestor de rondas",
      setMarketplaceInvestorApproval: "Conectar el Marketplace con la aprobación de inversores",
      setInvestmentArbitrator: "Configurar el árbitro de hitos de inversión",
      setJuryRandomness: "Conectar los engagements con el sorteo de jurados",
      registerWorkOffers: "Registrar las ofertas de trabajo",
      allowTreasuryWorkOffers: "Permitir ofertas de trabajo de la tesorería",
      setWorkOffersArbitrator: "Configurar el árbitro de ofertas de trabajo"
    },
    plannedPurpose: {
      supportPaymentTokenRevenue: "Permite que las compras pagadas en USDC se repartan por el RevenueRouter.",
      allowTreasuryCollection: "El Safe puede retirar del router la parte de las ventas que le toca a la tesorería.",
      setHousingStockProvider: "La vivienda descuenta y devuelve stock a través de la tienda de la comunidad.",
      setDisputeReceiver: "Las resoluciones y cancelaciones de disputas llegan al Marketplace.",
      setArbitrator: "Permite abrir disputas de órdenes con el árbitro que indicaste.",
      keepCredentialApprover: "Deja el rol 16 en tu billetera admin para aprobar credenciales mientras la comunidad sea administrada por admin.",
      setCohortInvestorApproval: "Con inversores activos, cambiar el router o el gestor de rondas requiere su aprobación.",
      setCohortRevenueRouter: "Solo el RevenueRouter de la comunidad paga a los inversores de cada cohorte.",
      setCohortManager: "Solo el gestor de rondas abre, cierra y libera las rondas de inversión.",
      setMarketplaceInvestorApproval: "Agregar una moneda o cambiar el router pasa por la objeción de los inversores.",
      setInvestmentArbitrator: "Permite llevar a arbitraje la objeción de un hito de inversión.",
      setJuryRandomness: "Los jurados se sortean con un número de Chainlink VRF. Sin esta conexión nadie puede enviar trabajo.",
      registerWorkOffers: "La comunidad y el indexador encuentran el contrato de ofertas de trabajo en el registro.",
      allowTreasuryWorkOffers: "La tesorería puede publicar ofertas de trabajo y dejar el pago en garantía.",
      setWorkOffersArbitrator: "Permite publicar ofertas de trabajo y llevar a arbitraje un trabajo objetado."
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
    },
    plannedLabels: {
      supportPaymentTokenRevenue: "Accept USDC as revenue",
      allowTreasuryCollection: "Let the treasury collect its sales",
      setHousingStockProvider: "Connect housing to the store",
      setDisputeReceiver: "Connect disputes to the Marketplace",
      setArbitrator: "Set the commerce arbitrator",
      keepCredentialApprover: "Keep the credential approver role",
      setCohortInvestorApproval: "Connect cohorts to investor approval",
      setCohortRevenueRouter: "Connect cohorts to the RevenueRouter",
      setCohortManager: "Connect cohorts to the round manager",
      setMarketplaceInvestorApproval: "Connect the Marketplace to investor approval",
      setInvestmentArbitrator: "Set the investment milestone arbitrator",
      setJuryRandomness: "Connect engagements to the jury draw",
      registerWorkOffers: "Register work offers",
      allowTreasuryWorkOffers: "Allow treasury work offers",
      setWorkOffersArbitrator: "Set the work offers arbitrator"
    },
    plannedPurpose: {
      supportPaymentTokenRevenue: "Lets purchases paid in USDC be routed through the RevenueRouter.",
      allowTreasuryCollection: "The Safe can withdraw the treasury's part of the sales from the router.",
      setHousingStockProvider: "Housing takes and returns stock through the community store.",
      setDisputeReceiver: "Dispute rulings and cancellations reach the Marketplace.",
      setArbitrator: "Lets order disputes be opened with the arbitrator you gave.",
      keepCredentialApprover: "Keeps role 16 on your admin wallet so you can approve credentials while the community is admin-managed.",
      setCohortInvestorApproval: "Once investors are in, changing the router or the round manager needs their approval.",
      setCohortRevenueRouter: "Only the community RevenueRouter pays each cohort's investors.",
      setCohortManager: "Only the round manager opens, closes and releases investment rounds.",
      setMarketplaceInvestorApproval: "Adding a currency or changing the router goes through the investors' objection window.",
      setInvestmentArbitrator: "Lets an objection to an investment milestone go to arbitration.",
      setJuryRandomness: "Juries are drawn with a Chainlink VRF number. Without this connection nobody can submit work.",
      registerWorkOffers: "The community and the indexer find the work offers contract in the registry.",
      allowTreasuryWorkOffers: "The treasury can publish work offers and leave the payment in escrow.",
      setWorkOffersArbitrator: "Lets work offers be published and objected work go to arbitration."
    }
  }
} as const;

export function getWizardPrereqsI18n(locale: AppLocale = getClientLocale()) {
  return wizardPrereqs[locale];
}
