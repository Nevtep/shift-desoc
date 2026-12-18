import { and, eq, lte } from "@ponder/core";

import { emitterMappingWindows, investmentRounds } from "../../ponder.schema";
import { moduleKeys } from "../discovery/module-keys";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { resolveExpectedModule } from "./treasury-resolve";
import { findRow } from "../store/find-row";
import { buildCohortId } from "./cohorts";

/**
 * Communities in which this address was ever the InvestmentCohortManager, up to this block, active or replaced.
 * Replacing the manager closes its mapping window, but each round finishes with the manager that created it.
 */
const managerCommunities = async (db: any, emitter: string, blockNumber: bigint): Promise<number[]> => {
  const rows: any[] =
    typeof db.__getEmitterWindows === "function"
      ? (db.__getEmitterWindows(emitter) ?? []).filter((w: any) => BigInt(w.activeFromBlock) <= blockNumber)
      : await db.sql
          .select()
          .from(emitterMappingWindows)
          .where(and(eq(emitterMappingWindows.emitterAddress, emitter), lte(emitterMappingWindows.activeFromBlock, blockNumber)));
  return [...new Set(rows.filter((w) => w.moduleKey === moduleKeys.INVESTMENT_COHORT_MANAGER).map((w) => Number(w.communityId)))];
};

/**
 * Resolve an event about an existing round. The round's recorded manager decides: an event from a replaced manager about
 * a round it created is still projected. With no such round (e.g. created before the start block) the active mapping
 * window decides, as for any module event, with unmapped-emitter telemetry on a miss (`strict` also requires the window's
 * key to be the manager's, as money projections do).
 *
 * `cohortOf` names the round the event is about in a candidate community (most events carry `cohortId`; a ruling only
 * names its dispute).
 */
export const resolveRoundEvent = async (
  context: any,
  event: any,
  cohortOf: (communityId: number) => Promise<number | null> | number | null,
  strict = false
): Promise<{ communityId: number } | null> => {
  const emitter = String(event.log.address).toLowerCase();
  for (const communityId of await managerCommunities(context.db, emitter, BigInt(event.block.number))) {
    const cohortId = await cohortOf(communityId);
    if (cohortId === null) continue;
    const round = await findRow(context.db, investmentRounds, buildCohortId(communityId, cohortId));
    if (round?.manager === emitter) return { communityId };
  }
  return (strict ? resolveExpectedModule : resolveOrAlert)(context, event, "InvestmentCohortManager");
};

/** `resolveRoundEvent` for events that carry the round's `cohortId`. */
export const resolveRoundByCohortId = (context: any, event: any, strict = false) =>
  resolveRoundEvent(context, event, () => Number(event.args.cohortId), strict);
