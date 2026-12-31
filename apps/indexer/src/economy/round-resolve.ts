import { investmentRounds } from "../../ponder.schema";
import { communitiesOfModule } from "../discovery/module-communities";
import { moduleKeys } from "../discovery/module-keys";
import { resolveOrAlert } from "../discovery/resolve-or-alert";
import { resolveExpectedModule } from "./treasury-resolve";
import { findRow } from "../store/find-row";
import { buildCohortId } from "./cohorts";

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
  for (const communityId of await communitiesOfModule(context.db, emitter, BigInt(event.block.number), moduleKeys.INVESTMENT_COHORT_MANAGER)) {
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
