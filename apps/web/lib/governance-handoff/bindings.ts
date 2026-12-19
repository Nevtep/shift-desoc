import type { Address, PublicClient } from "viem";

import type { CommunityModules } from "../../hooks/useCommunityModules";
import { evaluateAccessInspection } from "../community-overview/access-inspection";
import { readAccessResults } from "../community-overview/access-reads";
import type { VerificationCheckResult } from "../deploy/types";

/**
 * Selector bindings (AccessManager `getTargetFunctionRole`) are not covered by the holder checks of the shared snapshot: an
 * ADMIN selector bound to the PUBLIC role would stay publicly callable. This reuses the community-overview inspection
 * (the canonical access matrix rows) as is and turns it into one fail-closed check.
 *
 * `timelockMustHoldAdmin`: the final proof also requires the timelock to hold ADMIN (as the overview does); before the handoff
 * that requirement cannot hold yet, so only the bindings themselves are enforced.
 */
export async function readSelectorBindingCheck(
  publicClient: PublicClient,
  modules: CommunityModules,
  options: { timelockMustHoldAdmin: boolean },
): Promise<VerificationCheckResult> {
  const key = "ACCESS_SELECTOR_BINDINGS" as const;
  const label = "AccessManager selector bindings match the access matrix";
  let reads: Awaited<ReturnType<typeof readAccessResults>>;
  try {
    reads = await readAccessResults(publicClient as never, modules);
  } catch {
    reads = null;
  }
  if (!reads) return { key, label, passed: false, failureReason: `${label}: the bindings could not be read` };
  const inspection = evaluateAccessInspection(modules, reads);
  const problems: string[] = [];
  for (const row of inspection.rows) {
    // A module this community does not have has nothing to bind.
    if (!row.target) continue;
    const name = `${row.targetKey}.${row.signature}`;
    if (row.status === "unavailable") problems.push(`${name}: binding unreadable`);
    else if (row.status === "fail") {
      if (row.expectedRole !== row.actualRole) problems.push(`${name}: bound to role ${row.actualRole}, expected ${row.expectedRole}`);
      else if (options.timelockMustHoldAdmin) problems.push(`${name}: the timelock does not hold ADMIN`);
    }
  }
  if (problems.length === 0) return { key, label, passed: true };
  const shown = problems.slice(0, 5).join("; ");
  return { key, label, passed: false, failureReason: `${label}: ${shown}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ""}` };
}

export type { Address };
