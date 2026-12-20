import { revertReason } from "./admin/write-surface";
import { getClientLocale, type AppLocale } from "./i18n";
import { explainAddonError } from "./i18n-addons";
import { offerErrorName } from "./work-offers/errors";

const communityToken = {
  es: {
    title: "Token de la comunidad",
    subtitle: "Add-on opcional: cuando se aprueba una acción valiosa, quien la hizo recibe la cantidad de tokens definida para esa acción.",
    warning: "Este token es sin respaldo y sin tope de emisión. Nada garantiza que valga algo ni que alguien lo acepte. No se puede emitir de otra forma que con acciones aprobadas.",
    loading: "Cargando…",
    readError: "No se pudo leer el token de la comunidad en la red. Vuelva a intentarlo.",
    deployTitle: "Crear el token",
    deployHelp: "El nombre y el símbolo no se pueden cambiar después. Crear el token no lo instala: eso se hace en el paso siguiente.",
    name: "Nombre",
    symbol: "Símbolo",
    deploy: "Crear el token",
    deploying: "Creando el token…",
    deployReverted: "La transacción se minó pero falló; no se creó ningún token.",
    installTitle: "Instalar el token",
    address: "Dirección del token",
    checking: "Revisando el código y los datos del token…",
    checkFailed: "No se pudo revisar el token en la red, así que no se puede instalar. Vuelva a intentarlo.",
    checkPassed: "El código y los datos corresponden a esta comunidad",
    problems: {
      code: "El código de esa dirección no es el del token de esta comunidad.",
      authority: "El token no responde a los permisos de esta comunidad.",
      name: "El token no tiene nombre o símbolo.",
    },
    install: "Agregar el token como add-on",
    proposalNote: "Si la comunidad decide por votación, hacen falta dos propuestas: primero instalar el token y, una vez ejecutada, definir las cantidades.",
    supply: "Tokens emitidos",
    balance: "Su saldo",
    connect: "conecte una wallet para verlo",
    amounts: "Cantidad por acción",
    nothing: "no paga",
    noActions: "La comunidad todavía no tiene acciones valiosas.",
    actionsError: "No se pudo leer la lista de acciones. Puede escribir el número de la acción.",
    inactive: "inactiva",
    setAmount: "Definir la cantidad de una acción",
    action: "Acción",
    amount: "Cantidad de tokens (0 para dejar de pagar)",
    amountHelp: "El cambio vale solo para las aprobaciones siguientes.",
    amountInvalid: "Escriba una cantidad válida, con punto y hasta 18 decimales.",
    actionInvalid: "El número de la acción debe ser mayor que cero.",
    removeHelp: "Al quitar el add-on se deja de emitir y los tokens ya emitidos quedan en manos de sus dueños. Antes de quitarlo, ponga todas las cantidades en 0: si se vuelve a agregar con cantidades definidas, se podrían cobrar también los SBT emitidos mientras no estaba instalado.",
    payMissed: "Pagar un SBT pendiente",
    payMissedHelp: "Si el aviso de una aprobación falló, cualquiera puede pedir el pago. Los tokens van al dueño del SBT, una sola vez, con la cantidad vigente cuando se emitió.",
    tokenId: "Número del SBT",
    nothingToPay: "Ese SBT no tiene nada pendiente: ya se pagó, no es de trabajo o su acción no pagaba cuando se emitió.",
    notInstalled: "El token no está instalado como add-on.",
    several: "Hay más de un token instalado. El armador de propuestas no puede elegir entre ellos: use los datos de la llamada en una propuesta manual.",
    manualProposal: "Use estos datos en una propuesta manual:",
  },
  en: {
    title: "Community token",
    subtitle: "Optional add-on: when a valuable action is approved, the person who did it receives the amount of tokens set for that action.",
    warning: "This token has no backing and no supply cap. Nothing guarantees that it is worth anything or that anyone accepts it. It can only be issued through approved actions.",
    loading: "Loading…",
    readError: "The community token could not be read from the network. Try again.",
    deployTitle: "Create the token",
    deployHelp: "The name and the symbol cannot change later. Creating the token does not install it: that is the next step.",
    name: "Name",
    symbol: "Symbol",
    deploy: "Create the token",
    deploying: "Creating the token…",
    deployReverted: "The transaction was mined but failed; no token was created.",
    installTitle: "Install the token",
    address: "Token address",
    checking: "Checking the code and the settings of the token…",
    checkFailed: "The token could not be checked on the network, so it cannot be installed. Try again.",
    checkPassed: "The code and the settings belong to this community",
    problems: {
      code: "The code at that address is not the token of this community.",
      authority: "The token does not answer to the permissions of this community.",
      name: "The token has no name or no symbol.",
    },
    install: "Add the token as an add-on",
    proposalNote: "If the community decides by vote, it takes two proposals: first install the token and, once that is executed, set the amounts.",
    supply: "Tokens issued",
    balance: "Your balance",
    connect: "connect a wallet to see it",
    amounts: "Amount per action",
    nothing: "pays nothing",
    noActions: "The community has no valuable actions yet.",
    actionsError: "The list of actions could not be read. You can type the number of the action.",
    inactive: "inactive",
    setAmount: "Set the amount of an action",
    action: "Action",
    amount: "Amount of tokens (0 to stop paying)",
    amountHelp: "A change applies to later approvals only.",
    amountInvalid: "Type a valid amount, with a point and up to 18 decimals.",
    actionInvalid: "The number of the action must be greater than zero.",
    removeHelp: "Removing the add-on stops the issue, and tokens already issued stay with their holders. Before you remove it, set every amount to 0: if it is added again with amounts set, the SBTs issued while it was not installed could be paid too.",
    payMissed: "Pay a missed SBT",
    payMissedHelp: "If the notice of an approval failed, anyone can ask for the payment. The tokens go to the holder of the SBT, once, with the amount in force when it was issued.",
    tokenId: "SBT number",
    nothingToPay: "That SBT has nothing to pay: it was already paid, it is not for work, or its action paid nothing when it was issued.",
    notInstalled: "The token is not installed as an add-on.",
    several: "More than one token is installed. The proposal builder cannot choose between them: use the data of the call in a manual proposal.",
    manualProposal: "Use this data in a manual proposal:",
  },
} as const;

export function getCommunityTokenI18n(locale: AppLocale = getClientLocale()) {
  return communityToken[locale];
}

/** Why a call to the token, or its installation, was refused; any other failure keeps its message. */
export function explainTokenError(error: unknown, locale: AppLocale = getClientLocale()): string {
  const t = communityToken[locale];
  const name = offerErrorName(error);
  if (name === "NothingToPay") return t.nothingToPay;
  if (name === "NotInstalled") return t.notInstalled;
  return revertReason(error) ? explainAddonError(error, locale) : error instanceof Error ? error.message : String(error);
}
