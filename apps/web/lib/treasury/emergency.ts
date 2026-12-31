import { encodeAbiParameters, encodeFunctionData, keccak256, toBytes, type Address, type Hex } from "viem";

import adapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import paramControllerArtifact from "../../abis/ParamController.json" assert { type: "json" };
import { fillTemplate } from "../i18n-economy-treasury";
import { getTreasurySpendI18n } from "../i18n-treasury-spend";
import { TreasuryFormError } from "./errors";
import type { SummaryTemplates } from "./spend-builder";

/** On-chain role reads, `null` while unknown (fail closed: nothing is shown). */
export type EmergencyAuthority = { canPause: boolean | null; isAdmin: boolean | null };
/** `null` = the on-chain read failed (unknown, never defaulted to "running"). */
export type PauseState = { paused: boolean | null; pausedUntil: number | null; repauseAvailableAt: number | null };

export type PauseDisabledReason = "alreadyPaused" | "cooldown" | "notAuthorized" | "unavailable";

export type EmergencyView = {
  visible: boolean;
  pause: { available: boolean; disabledReason: PauseDisabledReason | null };
  unpause: { visible: boolean; available: boolean };
  adminOps: boolean;
  limitsHelper: boolean;
  pauseRemaining: number;
  cooldownRemaining: number;
  /** False while the pause state could not be read. */
  stateKnown: boolean;
};

export function deriveEmergencyView(input: { authority: EmergencyAuthority; pause: PauseState; now: number }): EmergencyView {
  const { authority, pause, now } = input;
  const canPause = authority.canPause === true;
  const isAdmin = authority.isAdmin === true;
  const stateKnown = pause.pausedUntil !== null && pause.repauseAvailableAt !== null;
  const pausedUntil = pause.pausedUntil ?? 0;
  const repauseAvailableAt = pause.repauseAvailableAt ?? 0;
  const paused = stateKnown && now < pausedUntil;
  const pauseRemaining = paused ? pausedUntil - now : 0;
  const cooldownRemaining = stateKnown && repauseAvailableAt > now ? repauseAvailableAt - now : 0;
  const mayPause = canPause || isAdmin;
  let disabledReason: PauseDisabledReason | null = null;
  if (!mayPause) disabledReason = "notAuthorized";
  else if (!stateKnown) disabledReason = "unavailable";
  // TreasuryPolicyGuard.pause(): ADMIN may pause any time and extend an active pause; only a guardian is held by the cooldown.
  else if (!isAdmin && paused) disabledReason = "alreadyPaused";
  else if (!isAdmin && cooldownRemaining > 0) disabledReason = "cooldown";
  return {
    visible: canPause || isAdmin,
    pause: { available: mayPause && disabledReason === null, disabledReason },
    unpause: { visible: isAdmin, available: isAdmin && paused },
    adminOps: isAdmin,
    limitsHelper: isAdmin,
    pauseRemaining,
    cooldownRemaining,
    stateKnown,
  };
}

export type AdminOpStatus = { kind: "none" } | { kind: "waiting"; remaining: number } | { kind: "ready"; expiresIn: number } | { kind: "expired" };

/** `eta` is `guard.adminOpEta(hash)` (0 = not announced); `grace` is `guard.ADMIN_GRACE()`. */
export function deriveAdminOpStatus(eta: number, grace: number, now: number): AdminOpStatus {
  if (eta === 0) return { kind: "none" };
  if (now < eta) return { kind: "waiting", remaining: eta - now };
  if (now <= eta + grace) return { kind: "ready", expiresIn: eta + grace - now };
  return { kind: "expired" };
}

export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
  return `${sec}s`;
}

/** Mirrors `TreasuryPolicyGuard.windowAbsKey(token)`. */
export function windowAbsKey(token: Address): Hex {
  return keccak256(encodeAbiParameters([{ type: "string" }, { type: "address" }], ["TREASURY_WINDOW_ABS", token]));
}

export type LimitsProposalInput =
  | { kind: "windowBps"; communityId: number; paramController: Address; value: bigint }
  | { kind: "windowSeconds"; communityId: number; paramController: Address; value: bigint }
  | { kind: "windowAbs"; communityId: number; paramController: Address; token: Address; value: bigint }
  | { kind: "capBps"; adapter: Address; token: Address; bps: number };

export type LimitsSummaryOption = { summaries?: SummaryTemplates };

export type LimitsProposalAction = {
  target: Address;
  value: bigint;
  data: Hex;
  summary: string;
  composer: { targetId: "paramController" | "treasuryAdapter"; functionName: string; args: unknown[] };
};

const KEYS = {
  windowBps: keccak256(toBytes("TREASURY_WINDOW_BPS")),
  windowSeconds: keccak256(toBytes("TREASURY_WINDOW_SECONDS")),
} as const;

/** A limits helper action. Value 0 (or capBps 0) turns that limit OFF, which is the default. */
export function buildLimitsProposalAction(input: LimitsProposalInput & LimitsSummaryOption): LimitsProposalAction {
  const sm = input.summaries ?? getTreasurySpendI18n("en").summaries;
  if (input.kind === "capBps") {
    if (!Number.isInteger(input.bps) || input.bps < 0 || input.bps > 10_000) throw new TreasuryFormError("capRange");
    const args = [input.token, input.bps];
    return {
      target: input.adapter,
      value: 0n,
      data: encodeFunctionData({ abi: adapterArtifact.abi, functionName: "setCapBps", args } as never),
      summary: input.bps === 0 ? fillTemplate(sm.capOff, { token: input.token }) : fillTemplate(sm.capSet, { token: input.token, bps: input.bps }),
      composer: { targetId: "treasuryAdapter", functionName: "setCapBps", args },
    };
  }
  const key = input.kind === "windowAbs" ? windowAbsKey(input.token) : KEYS[input.kind];
  const args = [BigInt(input.communityId), key, input.value];
  const label =
    input.kind === "windowBps" ? sm.labelWindowBps : input.kind === "windowSeconds" ? sm.labelWindowSeconds : fillTemplate(sm.labelWindowAbs, { token: input.token });
  return {
    target: input.paramController,
    value: 0n,
    data: encodeFunctionData({ abi: paramControllerArtifact.abi, functionName: "setUint256", args } as never),
    summary:
      input.value === 0n
        ? // The guard substitutes DEFAULT_WINDOW_SECONDS for an unset window length: 0 restores it, it never disables anything.
          fillTemplate(input.kind === "windowSeconds" ? sm.limitDefault : sm.limitOff, { label })
        : fillTemplate(sm.limitSet, { label, value: input.value.toString() }),
    composer: { targetId: "paramController", functionName: "setUint256", args },
  };
}
