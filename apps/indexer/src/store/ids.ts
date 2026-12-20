import * as schema from "../../ponder.schema";
import { InconsistentEvent } from "./event-rows";

/** The last value of an integer column. */
export const INTEGER_MAX = 2 ** 31 - 1;

/**
 * Integer columns that say how much or how something is. Any other integer is part of an identity: a key, a part of one,
 * or a reference to another row. An amount out of range is stored as the closest value; an id would name another item.
 * A new column is an id until it is listed here, and test/unit/ids.test.ts asks to decide.
 */
const QUANTITIES = new Map<unknown, readonly string[]>([
  [schema.engagementVerificationEvents, ["status"]],
  [schema.engagements, ["approvalsCount", "rejectionsCount"]],
  [schema.engagementAppeals, ["approvalsCount", "rejectionsCount"]],
  [schema.verifierReputation, ["votes", "matches", "missed", "accuracyBps"]],
  [schema.sbtAddons, ["failedCalls"]],
  [schema.cohorts, ["shareBps", "targetRoiBps", "reservedBps", "collectingBps", "investors"]],
  [schema.investmentRounds, ["tranches", "releasedTranches"]],
  [schema.roundMilestones, ["objectors"]],
  [schema.investorApprovals, ["approvers"]],
  [schema.investorObjections, ["objectors"]],
  [schema.storeOffers, ["stockType"]],
  [schema.orderClaims, ["closedHow"]],
  [schema.sbtRequirements, ["kind"]],
  [schema.jurorSelections, ["jurorCount"]],
  [schema.verifierElections, ["seats"]],
  [schema.positionTypes, ["points"]],
  [schema.communityRoles, ["delay"]],
]);

export const isQuantity = (table: unknown, column: string) => QUANTITIES.get(table)?.includes(column) ?? false;

/**
 * Whether an integer column can hold this id. Ids of 256 bits fit whole in the bigint columns. NaN is a mistake of a
 * handler and not of the event: it goes on, and the database refuses it.
 */
export const isStorableId = (id: number) => !(Math.abs(id) > INTEGER_MAX);

export const checkId = (column: string, id: number) => {
  if (!isStorableId(id)) throw new InconsistentEvent(`${column} is an id out of range: ${id}`);
  return id;
};
