import { toFunctionSelector, type Hex } from "viem";

import { readCanCall, type CanCallReader } from "../admin/can-call";
import { DRAFTS_MANAGER_ABI, PROJECT_FACTORY_ABI, SHIFT_GOVERNOR_ABI } from "../deploy/compiled-abis";
import { getAllowlistedSignatures } from "./allowlist";
import type { ActionTargetAvailability } from "./target-resolution";

/**
 * ProjectFactory's writes are not wired by the deploy flow, so they need the AccessManager `ADMIN_ROLE`, which the
 * timelock only holds after governance handoff. A proposal composed before that would pass the vote and revert at
 * execution, so the composers ask `canCall` for the timelock before offering an action and again before submitting.
 */
/** Where the executor is read from: the Governor proposals are submitted to, or the one DraftsManager escalates to. */
type Authority = { client?: CanCallReader | null; governor?: string; draftsManager?: string };

const readAddress = async (client: CanCallReader, address: string | undefined, abi: readonly unknown[], functionName: string) =>
  address ? String(await client.readContract({ address: address as `0x${string}`, abi, functionName, args: [] })) : undefined;

/**
 * Whether the timelock can execute each selector on `factory`. Both sides come from the contracts that enforce them
 * (`factory.authority()` and the executing Governor's `timelock()`), not from the registry entries, which can be changed
 * without moving either. Fail-closed: anything unreadable is false.
 */
async function canExecute(
  { client, governor, draftsManager }: Authority,
  factory: string | undefined,
  selectors: Hex[]
): Promise<boolean[]> {
  const denied = selectors.map(() => false);
  if (!client || !factory) return denied;
  try {
    const executing = governor ?? (await readAddress(client, draftsManager, DRAFTS_MANAGER_ABI, "governor"));
    const [accessManager, timelock] = await Promise.all([
      readAddress(client, factory, PROJECT_FACTORY_ABI, "authority"),
      readAddress(client, executing, SHIFT_GOVERNOR_ABI, "timelock"),
    ]);
    return await Promise.all(
      selectors.map(async (selector) => (await readCanCall({ client, accessManager, who: timelock, target: factory, selector })) === "verified")
    );
  } catch {
    return denied;
  }
}

/** The allowlisted ProjectFactory signatures the timelock can execute right now. */
export async function readExecutableProjectFactorySignatures(authority: Authority, factory?: string | null): Promise<string[]> {
  const signatures = getAllowlistedSignatures("projectFactory");
  const allowed = await canExecute(authority, factory ?? undefined, signatures.map((signature) => toFunctionSelector(signature)));
  return signatures.filter((_, index) => allowed[index]);
}

/**
 * Fresh re-check of the queued ProjectFactory actions, each against the address it stores. An action queued for another
 * community's factory (the community was changed afterwards) is refused.
 */
export async function checkQueuedProjectActions(
  authority: Authority,
  factory: string | null | undefined,
  actions: ReadonlyArray<{ targetId?: string; target: string; calldata: string }>
): Promise<"ok" | "otherFactory" | "unavailable"> {
  const queued = actions.filter((action) => action.targetId === "projectFactory");
  if (queued.some((action) => action.target.toLowerCase() !== factory?.toLowerCase())) return "otherFactory";
  const allowed = await Promise.all(
    queued.map(async (action) => (await canExecute(authority, action.target, [action.calldata.slice(0, 10) as Hex]))[0])
  );
  return allowed.every(Boolean) ? "ok" : "unavailable";
}

/** Disables a configured ProjectFactory target, with the reason, while the timelock can call none of its functions. */
export function gateProjectFactoryTarget(
  entries: ActionTargetAvailability[],
  executable: readonly string[] | null,
  reasons: { checking: string; unavailable: string }
): ActionTargetAvailability[] {
  return entries.map((entry) => {
    if (entry.targetId !== "projectFactory" || !entry.enabled || (executable && executable.length > 0)) return entry;
    return { ...entry, enabled: false, disabledReason: executable ? reasons.unavailable : reasons.checking };
  });
}
