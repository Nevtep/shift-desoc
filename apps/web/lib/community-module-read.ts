import type { AppLocale } from "./i18n";
import { getModuleReadI18n } from "./i18n-module-read";

/** What a page knows about one module of its community from `useCommunityModules` (SHI-358). */
export type ModuleReadState = "ready" | "missing" | "failed" | "unavailable" | "loading";

export type CommunityModulesRead = {
  modules?: object | null;
  isError?: boolean;
  isFetching?: boolean;
  isUnavailable?: boolean;
  refetch?: () => void;
};

/**
 * `ready`: the module has an address. `missing`: the modules were read and this one is not there (the only
 * case that may say "not deployed"). `failed`: the read failed, nothing is known. `unavailable`: the read cannot
 * run here (no registry on this chain, no client, no valid community). `loading`: no answer yet.
 */
export function moduleReadState(read: CommunityModulesRead, address?: string | null): ModuleReadState {
  if (address) return "ready";
  if (read.modules) return "missing";
  if (read.isError) return "failed";
  if (read.isUnavailable) return "unavailable";
  return "loading";
}

/**
 * The text for an action that found no module address: today's missing text only when the modules were read,
 * otherwise that the read failed or is still running.
 */
export function moduleMissingText(read: CommunityModulesRead, missing: string, locale?: AppLocale): string {
  const state = moduleReadState(read);
  const t = getModuleReadI18n(locale);
  if (state === "failed") return t.failed;
  if (state === "unavailable") return t.unavailable;
  return state === "loading" ? t.loading : missing;
}

/** The state of the modules read as the write surface needs it: a read that is not an answer never enables a write. */
export function modulesReadForWrites(read: CommunityModulesRead & { isLoading?: boolean }): "ready" | "loading" | "failed" | "unavailable" {
  if (read.modules) return "ready";
  if (read.isError) return "failed";
  if (read.isUnavailable) return "unavailable";
  return read.isLoading ? "loading" : "ready";
}
