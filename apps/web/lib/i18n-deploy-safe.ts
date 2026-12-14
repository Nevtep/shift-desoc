import { getClientLocale, type AppLocale } from "./i18n";

const deploySafe = {
  es: {
    title: "Tesorería de la comunidad",
    safeField: "Safe del tesoro (creada para ti)",
    guardLabel: "Guard de política del tesoro",
    safeLink: "Ver en Safe{Wallet}",
    status: {
      pending: "La Safe se crea cuando inicias el despliegue; su dirección es determinística y no se edita.",
      running: "Creando y verificando la Safe del tesoro…",
      succeeded: "Safe creada y verificada.",
      failed:
        "El paso se interrumpió. Reanudar comprueba la cadena y solo envía lo que falta: una Safe ya creada se reutiliza, no se duplica.",
    },
    warningLead: "Atención:",
    hygiene:
      "Antes de firmar cualquier operación de la Safe en cualquier interfaz, verifica el calldata decodificado y el tipo de operación (llamada, no delegatecall). Una interfaz comprometida puede mostrar datos distintos a los que firmas.",
    eoaTitle: "Tesorería con una billetera (EOA)",
    eoaLabel: "Billetera del tesoro",
    eoaStaging: "Solo staging, no lanzable",
    eoaBody: "Esta billetera no es una Safe: no hay lanzamiento sin Safe. Úsala solo para pruebas en staging.",
  },
  en: {
    title: "Community treasury",
    safeField: "Treasury Safe (created for you)",
    guardLabel: "Treasury policy guard",
    safeLink: "View in Safe{Wallet}",
    status: {
      pending: "The Safe is created when you start the deployment; its address is deterministic and cannot be edited.",
      running: "Creating and verifying the treasury Safe…",
      succeeded: "Safe created and verified.",
      failed:
        "The step was interrupted. Resume checks the chain and only sends what is missing: a Safe that already exists is reused, never duplicated.",
    },
    warningLead: "Warning:",
    hygiene:
      "Before signing any Safe operation in any interface, verify the decoded calldata and the operation type (call, not delegatecall). A compromised interface can show different data than what you sign.",
    eoaTitle: "Wallet (EOA) treasury",
    eoaLabel: "Treasury wallet",
    eoaStaging: "Staging only, not launchable",
    eoaBody: "This wallet is not a Safe: there is no launch without a Safe. Use it only for staging tests.",
  },
} as const;

export function getDeploySafeI18n(locale: AppLocale = getClientLocale()) {
  return deploySafe[locale];
}
