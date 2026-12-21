import { BaseError, ContractFunctionRevertedError } from "viem";

/**
 * Pure decision behind every Manager write (SHI-301): direct call, governance proposal, or disabled with a
 * reason. It is derived from on-chain reads only; there is no mode switch and no app-side authority.
 */

/** Result of an AccessManager `canCall` read, fail-closed (only an immediate grant is `verified`). */
export type CanCallStatus = "unknown" | "verified" | "delayed" | "unauthorized" | "unavailable";

/** `timelock-required`: CommunityRegistry has a timelock for the community (R-02), so only it may write. */
export type RegistryTimelockGate = "none" | "timelock-required" | "unknown" | "unavailable";

export type WriteSurfaceInput = {
  walletConnected: boolean;
  moduleResolved: boolean;
  /** AccessManager `canCall(wallet, target, selector)`. */
  walletCanCall: CanCallStatus;
  /** AccessManager `canCall(timelock, target, selector)`: can an executed proposal reach the target? */
  executorCanCall: CanCallStatus;
  governorPresent: boolean;
  /** The caller named its own SBT: `sbtPermitted` functions admit holders that AccessManager does not know. */
  positionNamed?: boolean;
  registryTimelockGate: RegistryTimelockGate;
  /** AccessManager role guarding the selector (`getTargetFunctionRole`), when readable. */
  roleId?: number;
  /**
   * The read of the community modules (SHI-358). While it runs or after it failed, the timelock, governor and
   * AccessManager are unknown, so nothing is decided from their absence. Absent: read.
   */
  modulesRead?: "ready" | "loading" | "failed" | "unavailable";
};

export type WriteSurfaceReason =
  | "wallet_disconnected"
  | "module_unresolved"
  | "modules_unreadable"
  | "modules_unavailable"
  | "timelock_without_governor"
  | "delayed_grant"
  | "needs_role"
  | "needs_function_role"
  | "checking"
  | "unverifiable";

export type WriteSurface =
  | { kind: "direct"; asPositionHolder?: boolean }
  | { kind: "proposal" }
  | { kind: "disabled"; reason: WriteSurfaceReason; roleId?: number };

const disabled = (reason: WriteSurfaceReason, roleId?: number): WriteSurface =>
  roleId === undefined ? { kind: "disabled", reason } : { kind: "disabled", reason, roleId };

/** Anything not yet answered is "checking"; anything unreadable fails closed as "unverifiable". */
function pendingReason(status: CanCallStatus | RegistryTimelockGate): WriteSurfaceReason | null {
  if (status === "unknown") return "checking";
  if (status === "unavailable") return "unverifiable";
  return null;
}

export function decideWriteSurface(input: WriteSurfaceInput): WriteSurface {
  if (!input.walletConnected) return disabled("wallet_disconnected");
  // A failed read never enables a write, and is never reported as a missing module.
  if (input.modulesRead === "failed") return disabled("modules_unreadable");
  if (input.modulesRead === "unavailable") return disabled("modules_unavailable");
  if (input.modulesRead === "loading") return disabled("checking");
  if (!input.moduleResolved) return disabled("module_unresolved");

  const gatePending = pendingReason(input.registryTimelockGate);
  if (gatePending) return disabled(gatePending);
  if (input.registryTimelockGate === "timelock-required") {
    return input.governorPresent ? { kind: "proposal" } : disabled("timelock_without_governor");
  }

  if (input.walletCanCall === "verified") return { kind: "direct" };
  // Only the contract can answer for a holder (the simulation that precedes every send does).
  if (input.positionNamed) return { kind: "direct", asPositionHolder: true };

  const walletPending = pendingReason(input.walletCanCall);
  if (walletPending) return disabled(walletPending);
  if (input.walletCanCall === "delayed") return disabled("delayed_grant");

  if (input.governorPresent) {
    const executorPending = pendingReason(input.executorCanCall);
    if (executorPending) return disabled(executorPending);
    if (input.executorCanCall === "verified") return { kind: "proposal" };
  }

  return input.roleId === undefined ? disabled("needs_function_role") : disabled("needs_role", input.roleId);
}

/**
 * Fail-closed mapping from an AccessManager `canCall` result to a status. Only an immediate grant is
 * `verified`; a grant with a non-zero delay is `delayed`; unreadable results are `unavailable`.
 */
export function mapCanCallToDirectAuthority(result: unknown): CanCallStatus {
  if (!Array.isArray(result) || result.length < 2) return "unavailable";
  const [immediate, delay] = result as [unknown, unknown];
  const isZeroDelay = delay === 0 || delay === 0n;
  if (immediate === true && isZeroDelay) return "verified";
  if (immediate !== true && immediate !== false) return "unavailable";
  if (!isZeroDelay && (typeof delay === "number" || typeof delay === "bigint")) return "delayed";
  return "unauthorized";
}

/** The human-readable reason a failed write carries: viem `shortMessage` first. */
export function writeFailureReason(error: unknown): string {
  const short = (error as { shortMessage?: unknown } | null)?.shortMessage;
  if (typeof short === "string" && short.trim()) return short;
  return error instanceof Error ? error.message : String(error);
}

/** The `Errors.InvalidInput(reason)` text: viem keeps it in the decoded args, not in `shortMessage`. */
export function revertReason(error: unknown): string | undefined {
  const source = error instanceof WriteFailedError ? error.cause : error;
  if (!(source instanceof BaseError)) return undefined;
  const revert = source.walk((e) => e instanceof ContractFunctionRevertedError);
  const reason = revert instanceof ContractFunctionRevertedError ? revert.data?.args?.[0] : undefined;
  return typeof reason === "string" && reason ? reason : undefined;
}

/** True when the wallet user declined the request (EIP-1193 4001 / viem `UserRejectedRequestError`), looking through `cause`. */
export function isUserRejection(error: unknown, depth = 0): boolean {
  if (depth > 4 || error === null || typeof error !== "object") return false;
  const e = error as { name?: unknown; code?: unknown; shortMessage?: unknown; message?: unknown; cause?: unknown };
  // `useWriteSurface.execute` already classified by phase: a WriteFailedError was raised outside the signing step.
  if (e.name === "WriteFailedError") return false;
  if (e.name === "UserRejectedRequestError" || e.name === "WriteRejectedError" || e.code === 4001 || e.code === "ACTION_REJECTED") return true;
  const text = [e.shortMessage, e.message].filter((x): x is string => typeof x === "string").join(" ");
  if (/User rejected|User denied|rejected the request/i.test(text)) return true;
  return isUserRejection(e.cause, depth + 1);
}

/** Thrown by `useWriteSurface.execute` when the user rejected the wallet signature: nothing was sent, and it is not a failure. */
export class WriteRejectedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WriteRejectedError";
  }
}

/** Thrown by `useWriteSurface.execute` for a failure outside the signing step (simulation or confirmation): never a rejection, whatever its text says. */
export class WriteFailedError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WriteFailedError";
  }
}
