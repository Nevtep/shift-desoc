import { isOtherModule } from "./shared-events";
import { isClaim, isOpenAt, windowsOfEmitter } from "./windows";

export type ResolveCommunityInput = {
  db: any;
  emitterAddress: string;
  blockNumber: bigint;
  expectedModuleKeys?: readonly string[];
  /** The community the event names, if it does. It only chooses between communities that registered the contract. */
  claimedCommunityId?: number;
};

export type ResolvedCommunity = {
  communityId: number;
  moduleKey: string;
};

/**
 * The community a contract speaks for. Any community admin can register any contract, also one that already serves
 * another community: the first to register it keeps it.
 */
export const resolveCommunityFromEmitter = async (input: ResolveCommunityInput): Promise<ResolvedCommunity | null> => {
  const open = (await windowsOfEmitter(input.db, input.emitterAddress, input.blockNumber)).filter((window) => isOpenAt(window, input.blockNumber));
  const registered = open.filter((window) => !isClaim(window));
  const windows = registered.length > 0 ? registered : open;

  const expected = input.expectedModuleKeys ?? [];
  const inRole = expected.length > 0 ? windows.filter((window) => expected.includes(window.moduleKey)) : windows;
  // A contract with one window is accepted with a key that is not of Shift: older deployments wrote them in another way
  const candidates = inRole.length > 0 ? inRole : windows.length === 1 && !isOtherModule(windows[0]!, expected) ? windows : [];
  const chosen = candidates.find((window) => Number(window.communityId) === input.claimedCommunityId) ?? candidates[0];
  return chosen ? { communityId: Number(chosen.communityId), moduleKey: String(chosen.moduleKey) } : null;
};
