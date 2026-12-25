import { getClientLocale, type AppLocale } from "./i18n";
import { getRolesI18n } from "./i18n-roles";
import { accessRoleLabelKey } from "./roles/roles";
import { isUserRejection, type WriteSurface, type WriteSurfaceReason } from "./admin/write-surface";

const writeSurface = {
  es: {
    reasons: {
      wallet_disconnected: "Conectá una wallet",
      module_unresolved: "Este módulo no está disponible para esta comunidad",
      modules_unavailable: "Los módulos de la comunidad no se pueden leer en esta red; las escrituras no están disponibles",
      modules_unreadable: "No se pudieron leer los módulos de la comunidad desde la red; no se sabe todavía quién puede escribir",
      timelock_without_governor: "Las escrituras pasan por el timelock de la comunidad; no hay un governor registrado",
      delayed_grant: "Permiso con demora: todavía no se admite programar la ejecución",
      needs_role: "Deshabilitado: requiere el rol {role}",
      needs_function_role: "Deshabilitado: requiere el rol que protege {function}",
      checking: "Verificando autoridad…",
      unverifiable: "No se pudo verificar la autoridad",
    },
    banner: {
      direct: "Edición directa permitida",
      proposal: "Los cambios pasan por una propuesta de gobernanza",
    },
    moduleUnavailable: "Este módulo no está disponible para esta comunidad.",
    retryModules: "Reintentar",
    reverted: "La transacción se minó pero revirtió en la cadena; no se aplicó ningún cambio.",
    notDirect: "Esta acción no se puede ejecutar directamente con esta wallet.",
    simulating: "Simulando…",
    awaitingSignature: "Esperando tu firma…",
    confirming: "Esperando la confirmación de la red…",
    positionHolder: "Actuás con tu posición; la simulación confirma el permiso antes de enviar",
    simulationFailed: "La simulación falló; no se envió nada:",
    walletOnAnotherNetwork: "Tu wallet está en otra red. Cambiá a {network} y volvé a intentar; no se envió nada.",
    accountNotInUse: "Tu wallet no está usando la cuenta {account}. Seleccionala y volvé a intentar; no se envió nada.",
    signatureRejected: "Rechazaste la firma en tu wallet; no se envió nada.",
  },
  en: {
    reasons: {
      wallet_disconnected: "Connect a wallet",
      module_unresolved: "This module is not available for this community",
      modules_unavailable: "The community modules cannot be read on this network; writes are not available",
      modules_unreadable: "The community modules could not be read from the network; who can write is not known yet",
      timelock_without_governor: "Writes go through the community timelock; no governor is registered",
      delayed_grant: "Delayed grant: scheduling is not supported yet",
      needs_role: "Disabled: needs role {role}",
      needs_function_role: "Disabled: needs the role that guards {function}",
      checking: "Checking authority...",
      unverifiable: "Authority could not be verified",
    },
    banner: {
      direct: "Direct edit allowed",
      proposal: "Changes go through a governance proposal",
    },
    moduleUnavailable: "This module is not available for this community.",
    retryModules: "Retry",
    reverted: "The transaction was mined but reverted on-chain; no change was applied.",
    notDirect: "This action cannot be executed directly with this wallet.",
    simulating: "Simulating…",
    awaitingSignature: "Waiting for your signature…",
    confirming: "Waiting for network confirmation…",
    positionHolder: "Acting with your position; the simulation checks the permission before sending",
    simulationFailed: "The simulation failed; nothing was sent:",
    walletOnAnotherNetwork: "Your wallet is on another network. Switch to {network} and try again; nothing was sent.",
    accountNotInUse: "Your wallet is not using the account {account}. Select it and try again; nothing was sent.",
    signatureRejected: "You rejected the signature in your wallet; nothing was sent.",
  },
} as const;

export function getWriteSurfaceI18n(locale: AppLocale = getClientLocale()) {
  return writeSurface[locale];
}

/** Which account to select, when a transaction belongs to one that the wallet is not using. */
export function accountNotInUse(account: string, locale: AppLocale = getClientLocale()): string {
  return writeSurface[locale].accountNotInUse.replace("{account}", account);
}

/** Text for a disabled surface; role ids resolve to the role names the roles screen shows. */
export function describeWriteSurfaceReason(
  reason: WriteSurfaceReason,
  options: { roleId?: number; functionName?: string; locale?: AppLocale } = {}
): string {
  const locale = options.locale ?? getClientLocale();
  const template: string = writeSurface[locale].reasons[reason];
  const names = getRolesI18n(locale).roleNames as Record<string, string>;
  const roleKey = options.roleId === undefined ? null : accessRoleLabelKey(options.roleId);
  const role = options.roleId === undefined ? "" : (roleKey && names[roleKey]) || `#${options.roleId}`;
  return template.replace("{role}", role).replace("{function}", options.functionName ?? "");
}

/** One line for a banner: direct / proposal / the disabled reason. */
export function describeWriteSurface(
  surface: WriteSurface,
  options: { functionName?: string; locale?: AppLocale } = {}
): string {
  const locale = options.locale ?? getClientLocale();
  if (surface.kind === "direct") return writeSurface[locale].banner.direct;
  if (surface.kind === "proposal") return writeSurface[locale].banner.proposal;
  return describeWriteSurfaceReason(surface.reason, { roleId: surface.roleId, functionName: options.functionName, locale });
}

/** Text for a failed write: a rejected signature is neutral, anything else keeps the simulation-failed prefix. */
export function describeWriteFailure(error: unknown, locale: AppLocale = getClientLocale()): string {
  const t = writeSurface[locale];
  if (isUserRejection(error)) return t.signatureRejected;
  return `${t.simulationFailed} ${error instanceof Error ? error.message : String(error)}`;
}
