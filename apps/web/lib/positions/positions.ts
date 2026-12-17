import { formatUnits, parseUnits, toHex } from "viem";

import { courseIdFromLabel, courseLabel, validateCourseLabel } from "../credentials/credentials";

export type PositionTypeDto = {
  id: string;
  communityId: number;
  roleTypeId: string;
  points: number;
  /** MembershipToken (wei, decimal string) the holder receives on assignment; absent or "0" means none. */
  membershipGrant?: string;
  active: boolean;
};

export type PositionApplicationDto = {
  id: string;
  communityId: number;
  appId: string;
  applicant: string;
  roleTypeId: string;
  status: "pending" | "approved" | "rejected" | "withdrawn";
  positionTokenId: string | null;
  appliedAt: string;
};

export type PositionDto = {
  id: string;
  communityId: number;
  positionTokenId: string;
  appId: string;
  holder: string;
  roleTypeId: string | null;
  status: "assigned" | "closed";
  outcome: "SUCCESS" | "NEUTRAL" | "NEGATIVE" | null;
  roleTokenId: string | null;
  assignedAt: string;
  closedAt: string | null;
};

/** Role type ids are bytes32 text, the same encoding as credential course ids. */
export const roleTypeIdFromLabel = courseIdFromLabel;
export const roleTypeLabel = courseLabel;

export const POINTS_MAX = 4_294_967_295;

export function validatePoints(raw: string): "invalid" | null {
  if (!/^\d+$/.test(raw.trim())) return "invalid";
  const value = Number(raw.trim());
  return value >= 1 && value <= POINTS_MAX ? null : "invalid";
}

export const CLOSE_OUTCOMES = ["SUCCESS", "NEUTRAL", "NEGATIVE"] as const;
export type CloseOutcome = (typeof CLOSE_OUTCOMES)[number];

export type PositionAdminAction =
  | { kind: "define"; label: string; points: number; active: boolean; grant: string }
  | { kind: "approve"; appId: bigint; metadata: string }
  | { kind: "close"; positionTokenId: bigint; outcome: CloseOutcome; evidence: string };

export type PositionManagerCall = {
  functionName: "definePositionType" | "approveApplication" | "closePosition";
  args: readonly unknown[];
};

const optionalBytes = (text: string) => (text.trim() ? toHex(text.trim()) : "0x");

/** Canonical PositionManager call for an admin action; also the payload governance prefills. */
export function buildPositionCall(action: PositionAdminAction): PositionManagerCall {
  switch (action.kind) {
    case "define": {
      const problem = validateCourseLabel(action.label);
      if (problem) throw new Error(`Position name is ${problem.replace("_", " ")}.`);
      if (!Number.isInteger(action.points) || action.points < 1 || action.points > POINTS_MAX) {
        throw new Error("Points must be an integer between 1 and 4294967295.");
      }
      const grant = action.grant.trim() || "0";
      if (!/^\d+(\.\d{1,18})?$/.test(grant)) throw new Error("The membership grant must be a non-negative number of tokens.");
      return {
        functionName: "definePositionType",
        args: [roleTypeIdFromLabel(action.label), action.points, action.active, parseUnits(grant, 18)]
      };
    }
    case "approve":
      return { functionName: "approveApplication", args: [action.appId, optionalBytes(action.metadata)] };
    case "close":
      return {
        functionName: "closePosition",
        args: [action.positionTokenId, CLOSE_OUTCOMES.indexOf(action.outcome), optionalBytes(action.evidence)]
      };
  }
}

export function describePositionCall(call: PositionManagerCall): string {
  switch (call.functionName) {
    case "definePositionType":
      return `${call.args[2] ? "Define or activate" : "Deactivate"} position type ${roleTypeLabel(String(call.args[0]))} (${call.args[1]} points, ${formatUnits(BigInt(String(call.args[3])), 18)} membership tokens on assignment).`;
    case "approveApplication":
      return `Approve position application #${call.args[0]}.`;
    case "closePosition":
      return `Close position #${call.args[0]} with outcome ${CLOSE_OUTCOMES[Number(call.args[1])]}.`;
  }
}

export function explainPositionRevert(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err);
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  if (/AccessManagedUnauthorized|restricted|not authorized/i.test(message)) {
    return "The connected wallet is not authorized to call this function on the community's AccessManager.";
  }
  if (/RevenueRouter not set/i.test(message)) return "The community has no Revenue Router configured; positions cannot be approved or closed yet.";
  if (/Position already closed/i.test(message)) return "That position is already closed.";
  if (/Application not pending/i.test(message)) return "That application is not pending anymore.";
  if (/Position type inactive/i.test(message)) return "That position type is inactive; activate it first.";
  if (/Unknown roleTypeId/i.test(message)) return "That position type does not exist in this community.";
  return message.replace(/execution reverted: ?/i, "");
}
