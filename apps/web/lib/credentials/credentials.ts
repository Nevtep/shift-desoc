import { hexToString, isAddress, stringToBytes, stringToHex, toHex, type Hex } from "viem";

export type CredentialDto = {
  id: string;
  communityId: number;
  tokenId: string;
  appId: string;
  courseId: string;
  holder: string;
  status: "issued" | "revoked";
  issuedAt: string;
  issuedTxHash: string;
  revokedAt: string | null;
  revokedTxHash: string | null;
  revocationReason: string | null;
};

export type CourseDto = {
  id: string;
  communityId: number;
  courseId: string;
  verifier: string;
  active: boolean;
};

const COURSE_LABEL_MAX = 31;

/** Credential type ids are bytes32 text (e.g. "community-member"), the same encoding the contract uses. */
export const courseIdFromLabel = (label: string): Hex => stringToHex(label.trim(), { size: 32 });

export function courseLabel(courseId: string): string {
  try {
    const text = hexToString(courseId as Hex).replace(/\0+$/g, "");
    return text.length > 0 && /^[\x20-\x7e]+$/.test(text) ? text : courseId;
  } catch {
    return courseId;
  }
}

export function validateCourseLabel(label: string): "required" | "too_long" | "invalid" | null {
  const trimmed = label.trim();
  if (!trimmed) return "required";
  if (!/^[\x20-\x7e]+$/.test(trimmed)) return "invalid";
  return stringToBytes(trimmed).length > COURSE_LABEL_MAX ? "too_long" : null;
}

export type CredentialAdminAction =
  | { kind: "grant"; courseId: string; applicant: string }
  | { kind: "revoke"; tokenId: bigint; courseId: string; reason: string }
  | { kind: "defineCourse"; label: string; verifier: string; active: boolean }
  | { kind: "setActive"; courseId: string; active: boolean };

export type CredentialManagerCall = {
  functionName: "grantCredential" | "revokeCredential" | "defineCourse" | "setCourseActive";
  args: readonly unknown[];
};

const requireAddress = (value: string): string => {
  if (!isAddress(value, { strict: false })) throw new Error("Enter a valid 0x address.");
  return value;
};

/** Canonical CredentialManager call for an admin action; also the payload governance prefills. */
export function buildCredentialCall(action: CredentialAdminAction): CredentialManagerCall {
  switch (action.kind) {
    case "grant":
      return { functionName: "grantCredential", args: [action.courseId, requireAddress(action.applicant)] };
    case "revoke": {
      const reason = action.reason.trim();
      if (!reason) throw new Error("A revocation reason is required.");
      return { functionName: "revokeCredential", args: [action.tokenId, action.courseId, toHex(reason)] };
    }
    case "defineCourse": {
      const problem = validateCourseLabel(action.label);
      if (problem) throw new Error(`Credential type name is ${problem.replace("_", " ")}.`);
      return { functionName: "defineCourse", args: [courseIdFromLabel(action.label), requireAddress(action.verifier), action.active] };
    }
    case "setActive":
      return { functionName: "setCourseActive", args: [action.courseId, action.active] };
  }
}

export function describeCredentialCall(call: CredentialManagerCall): string {
  const short = (v: unknown) => `${String(v).slice(0, 6)}…${String(v).slice(-4)}`;
  switch (call.functionName) {
    case "grantCredential":
      return `Issue credential ${courseLabel(String(call.args[0]))} to ${short(call.args[1])}.`;
    case "revokeCredential":
      return `Revoke credential #${call.args[0]} (${courseLabel(String(call.args[1]))}).`;
    case "defineCourse":
      return `Define credential course ${courseLabel(String(call.args[0]))} verified by ${short(call.args[1])}.`;
    case "setCourseActive":
      return `${call.args[1] ? "Activate" : "Deactivate"} credential course ${courseLabel(String(call.args[0]))}.`;
  }
}

export function explainCredentialRevert(err: unknown): string {
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const message = typeof short === "string" && short ? short : err instanceof Error ? err.message : String(err);
  if (/user rejected|user denied/i.test(message)) return "The transaction was cancelled in the wallet.";
  if (/AccessManagedUnauthorized|restricted|not authorized/i.test(message)) {
    return "The connected wallet is not authorized to call this function on the community's AccessManager.";
  }
  if (/Credential already issued/i.test(message)) return "That wallet already holds this credential.";
  if (/Course inactive/i.test(message)) return "The course is inactive; activate it first.";
  if (/Unknown courseId/i.test(message)) return "That course does not exist in this community.";
  if (/Course already exists/i.test(message)) return "A course with that name already exists.";
  if (/already closed/i.test(message)) return "That credential is already revoked.";
  return message.replace(/execution reverted: ?/i, "");
}
