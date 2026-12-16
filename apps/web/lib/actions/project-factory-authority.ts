import { toFunctionSelector, type Hex } from "viem";

import { readCanCall, type CanCallReader } from "../admin/can-call";
import { getAllowlistedSignatures } from "./allowlist";
import type { ActionTargetAvailability } from "./target-resolution";

/**
 * ProjectFactory's writes are not wired by the deploy flow, so they need the AccessManager `ADMIN_ROLE`, which the
 * timelock only holds after governance handoff. A proposal composed before that would pass the vote and revert at
 * execution, so the composers ask `canCall` for the timelock before offering an action and again before submitting.
 */
type Authority = { client?: CanCallReader | null; accessManager?: string; timelock?: string; factory?: string | null };

const canExecute = async ({ client, accessManager, timelock, factory }: Authority, selector: Hex) =>
  (await readCanCall({ client, accessManager, who: timelock, target: factory ?? undefined, selector })) === "verified";

/** The allowlisted ProjectFactory signatures the timelock can execute right now (fail-closed). */
export async function readExecutableProjectFactorySignatures(authority: Authority): Promise<string[]> {
  const signatures = getAllowlistedSignatures("projectFactory");
  const allowed = await Promise.all(signatures.map((signature) => canExecute(authority, toFunctionSelector(signature))));
  return signatures.filter((_, index) => allowed[index]);
}

/** Fresh re-check of the queued actions: false when any ProjectFactory call can no longer be executed. */
export async function canExecuteQueuedProjectActions(
  authority: Authority,
  actions: ReadonlyArray<{ targetId?: string; calldata: string }>
): Promise<boolean> {
  const queued = actions.filter((action) => action.targetId === "projectFactory");
  const allowed = await Promise.all(queued.map((action) => canExecute(authority, action.calldata.slice(0, 10) as Hex)));
  return allowed.every(Boolean);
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
