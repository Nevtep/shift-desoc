import { getClientLocale, type AppLocale } from "../i18n";

/** Wizard strings for commerce wiring (SHI-295). */
const wizardPrereqs = {
  es: {
    arbitratorLabel: "Árbitro de comercio (opcional)",
    arbitratorHelp:
      "Contrato árbitro ERC-792 para disputas de órdenes. Déjalo vacío si no tienes uno: solo aplica la política de reembolso de cada oferta, y se puede configurar más adelante.",
    arbitratorInvalid: "Ingresa la dirección 0x de un contrato árbitro, o deja el campo vacío.",
    plannedLabels: {
      supportCommunityTokenRevenue: "Aceptar el token de la comunidad en ingresos",
      setDisputeReceiver: "Conectar disputas con el Marketplace",
      setArbitrator: "Configurar el árbitro de comercio"
    },
    plannedPurpose: {
      supportCommunityTokenRevenue: "Permite que las compras pagadas en el token de la comunidad se repartan por el RevenueRouter.",
      setDisputeReceiver: "Las resoluciones y cancelaciones de disputas llegan al Marketplace.",
      setArbitrator: "Permite abrir disputas de órdenes con el árbitro que indicaste."
    }
  },
  en: {
    arbitratorLabel: "Commerce arbitrator (optional)",
    arbitratorHelp:
      "ERC-792 arbitrator contract for order disputes. Leave it empty if you have none: only each offer's refund policy applies, and it can be set later.",
    arbitratorInvalid: "Enter the 0x address of an arbitrator contract, or leave the field empty.",
    plannedLabels: {
      supportCommunityTokenRevenue: "Accept the community token as revenue",
      setDisputeReceiver: "Connect disputes to the Marketplace",
      setArbitrator: "Set the commerce arbitrator"
    },
    plannedPurpose: {
      supportCommunityTokenRevenue: "Lets purchases paid in the community token be routed through the RevenueRouter.",
      setDisputeReceiver: "Dispute rulings and cancellations reach the Marketplace.",
      setArbitrator: "Lets order disputes be opened with the arbitrator you gave."
    }
  }
} as const;

export function getWizardPrereqsI18n(locale: AppLocale = getClientLocale()) {
  return wizardPrereqs[locale];
}
