import { BaseError, ContractFunctionRevertedError, stringToHex, type Abi, type Hex } from "viem";

import { CREDENTIAL_MANAGER_ABI } from "../../hooks/useMembers";
import { POSITION_MANAGER_ABI } from "../../hooks/usePositions";
import type { ModuleAdminConfig } from "../../hooks/useModuleAdmin";

export type ApplicationKind = "credential" | "position";

/** `apply*` calls are unrestricted (any wallet); they only need the module address, not AccessManager authority. */
export const APPLY_CONFIGS: Record<ApplicationKind, ModuleAdminConfig<string> & { abi: Abi }> = {
  credential: {
    moduleKey: "credentialManager",
    targetId: "credentialManager",
    abi: CREDENTIAL_MANAGER_ABI,
    functions: ["applyForCredential"],
    invalidate: ["credential-applications", "credentials"]
  },
  position: {
    moduleKey: "positionManager",
    targetId: "positionManager",
    abi: POSITION_MANAGER_ABI,
    functions: ["applyForPosition"],
    invalidate: ["position-applications", "positions"]
  }
};

export const CREDENTIAL_APPROVER_CONFIG: ModuleAdminConfig<"approveApplication"> = {
  moduleKey: "credentialManager",
  targetId: "credentialManager",
  abi: CREDENTIAL_MANAGER_ABI,
  functions: ["approveApplication"],
  invalidate: ["credential-applications", "credentials"]
};

export type ApplyCall = { functionName: "applyForCredential" | "applyForPosition"; args: readonly [Hex, Hex] };

/** Evidence is the applicant's text (typically an IPFS CID) sent as UTF-8 bytes; the contracts accept empty evidence. */
export function buildApplyCall(kind: ApplicationKind, input: { optionId: string; evidence: string }): ApplyCall {
  if (!/^0x[0-9a-fA-F]{64}$/.test(input.optionId)) throw new Error("Choose what you are applying for.");
  const evidence = input.evidence.trim();
  return {
    functionName: kind === "credential" ? "applyForCredential" : "applyForPosition",
    args: [input.optionId as Hex, evidence ? stringToHex(evidence) : "0x"]
  };
}

export function buildApproveCredentialCall(appId: string): { functionName: "approveApplication"; args: readonly [bigint] } {
  if (!/^\d+$/.test(appId)) throw new Error("A valid application id is required.");
  return { functionName: "approveApplication", args: [BigInt(appId)] };
}

export type ApplicationRow = { appId: string; applicant: string; optionId: string; status: "pending" | "approved" };

export function myApplications<T extends { appId: string; applicant: string }>(rows: T[], wallet: string | undefined): T[] {
  if (!wallet) return [];
  const me = wallet.toLowerCase();
  return rows.filter((r) => r.applicant.toLowerCase() === me).sort((a, b) => (BigInt(a.appId) < BigInt(b.appId) ? 1 : -1));
}

/** The `Errors.InvalidInput(reason)` text: viem keeps it in the decoded args, not in `shortMessage`. */
function revertReason(err: unknown): string | undefined {
  if (!(err instanceof BaseError)) return undefined;
  const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
  const reason = revert instanceof ContractFunctionRevertedError ? revert.data?.args?.[0] : undefined;
  return typeof reason === "string" && reason ? reason : undefined;
}

export function explainApplyRevert(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = revertReason(err) ?? (typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err));
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  if (/AccessManagedUnauthorized|restricted|not authorized/i.test(message)) {
    return "The connected wallet is not authorized to call this function on the community's AccessManager.";
  }
  if (/Application already pending/i.test(message)) return "Your application for this course is already pending.";
  if (/Credential already issued/i.test(message)) return "You already hold this credential.";
  if (/Position type full/i.test(message)) return "This position is full and is not taking applications.";
  if (/Course inactive|Position type inactive/i.test(message)) return "Applications are not open for this option right now.";
  if (/Unknown courseId|Unknown roleTypeId/i.test(message)) return "That option does not exist in this community.";
  return message.replace(/execution reverted: ?/i, "");
}
