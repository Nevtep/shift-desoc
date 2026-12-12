import type { Abi } from "viem";

import engagementsArtifact from "../../abis/Engagements.json" assert { type: "json" };
import type { ModuleAdminConfig } from "../../hooks/useModuleAdmin";
import { normalizeEngagementStatus } from "./engagement-status";

export const REVOKE_ADMIN_CONFIG: ModuleAdminConfig<"revoke"> = {
  moduleKey: "engagementsManager",
  targetId: "engagements",
  abi: engagementsArtifact.abi as Abi,
  functions: ["revoke"],
  invalidate: ["engagement", "engagements"]
};

export type RevokeCall = { functionName: "revoke"; args: readonly [bigint] };

export function buildRevokeCall(engagementId: number): RevokeCall {
  if (!Number.isInteger(engagementId) || engagementId <= 0) throw new Error("A valid engagement id is required.");
  return { functionName: "revoke", args: [BigInt(engagementId)] };
}

export const canOfferRevoke = (status: string | null | undefined): boolean => normalizeEngagementStatus(status) === "APPROVED";

export const describeRevokeCall = (call: RevokeCall): string => `Revoke engagement #${call.args[0]}.`;

export function explainRevokeRevert(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err);
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  if (/AccessManagedUnauthorized|restricted|not authorized/i.test(message)) {
    return "The connected wallet is not authorized to call this function on the community's AccessManager.";
  }
  if (/not revocable/i.test(message)) return "This action type is not revocable, so its engagements cannot be revoked.";
  if (/Only approved/i.test(message)) return "Only approved engagements can be revoked.";
  if (/Invalid engagement/i.test(message)) return "That engagement does not exist on chain.";
  return message.replace(/execution reverted: ?/i, "");
}
