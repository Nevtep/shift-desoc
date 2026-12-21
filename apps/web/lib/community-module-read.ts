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
