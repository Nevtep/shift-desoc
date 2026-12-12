import { getClientLocale, type AppLocale } from "./i18n";

const p = {
  es: {
    title: "Proyectos",
    subtitle: "Proyectos creados a través de ProjectFactory para esta comunidad.",
    none: "No hay proyectos.",
    creator: "Creador",
    token: "Token ERC-1155",
    cid: "CID de metadatos",
    createTitle: "Crear proyecto",
    create: "Crear",
    errors: { "missing-cid": "Ingresá un CID.", "invalid-token": "Ingresá una dirección de token válida." },
    walletDisconnected: "Conectá tu wallet para crear un proyecto.",
    notDeployed: "ProjectFactory no está desplegado en esta comunidad.",
    submitted: "Transacción enviada",
    failed: "La transacción falló",
    total: "Total",
  },
  en: {
    title: "Projects",
    subtitle: "Projects created through ProjectFactory for this community.",
    none: "No projects.",
    creator: "Creator",
    token: "ERC-1155 token",
    cid: "Metadata CID",
    createTitle: "Create project",
    create: "Create",
    errors: { "missing-cid": "Enter a CID.", "invalid-token": "Enter a valid token address." },
    walletDisconnected: "Connect your wallet to create a project.",
    notDeployed: "ProjectFactory is not deployed for this community.",
    submitted: "Transaction submitted",
    failed: "Transaction failed",
    total: "Total",
  },
} as const;

export function getProjectsI18n(locale: AppLocale = getClientLocale()) {
  return p[locale];
}
