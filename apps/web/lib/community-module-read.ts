import type { AppLocale } from "./i18n";
import { getModuleReadI18n } from "./i18n-module-read";

/** What a page knows about one module of its community from `useCommunityModules` (SHI-358). */
export type ModuleReadState = "ready" | "missing" | "failed" | "loading";

export type CommunityModulesRead = {
  modules?: object | null;
  isError?: boolean;
  isFetching?: boolean;
  refetch?: () => void;
};

/**
 * `ready`: the module has an address. `missing`: the modules were read and this one is not there (the only
 * case that may say "not deployed"). `failed`: the read failed, nothing is known. `loading`: no answer yet.
 */
export function moduleReadState(read: CommunityModulesRead, address?: string | null): ModuleReadState {
  if (address) return "ready";
  if (read.modules) return "missing";
  if (read.isError) return "failed";
  return "loading";
}

/**
 * The text for an action that found no module address: today's missing text only when the modules were read,
 * otherwise that the read failed or is still running.
 */
export function moduleMissingText(read: CommunityModulesRead, missing: string, locale?: AppLocale): string {
  const state = moduleReadState(read);
  const t = getModuleReadI18n(locale);
  return state === "failed" ? t.failed : state === "loading" ? t.loading : missing;
}
