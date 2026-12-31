import { contractModuleKeyAllowlists } from "./module-key-allowlists";
import { moduleKeys } from "./module-keys";
import type { Window } from "./windows";

/**
 * Events with the same signature in two or more modules. Ponder looks for the events of every module in every registered
 * contract, so these reach the handlers of all of them. test/unit/handler-coverage.test.ts compares the list with the ABIs.
 */
export const sharedEvents = new Set([
  "ArbitratorUpdated",
  "DisputeRequest",
  "Evidence",
  "InvestorApprovalSet",
  "MetaEvidence",
  "Paused",
  "RevenueRouterUpdated",
  "Ruling",
  "Unpaused",
]);

const known = new Set<string>(Object.values(moduleKeys));

/** The registry gave the contract another role. A key that is not of Shift says nothing: old deployments wrote them in another way. */
export const isOtherModule = (window: Pick<Window, "moduleKey">, expected: readonly string[]) =>
  expected.length > 0 && known.has(window.moduleKey) && !expected.includes(window.moduleKey);

/** The event belongs to the handler of another module, which also receives it. */
export const isOfOtherModule = (eventName: string, windows: Window[], contractName: string) =>
  sharedEvents.has(eventName) && windows.length > 0 && windows.every((window) => isOtherModule(window, contractModuleKeyAllowlists[contractName] ?? []));
