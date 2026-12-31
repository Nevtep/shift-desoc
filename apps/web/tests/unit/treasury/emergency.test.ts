import { describe, expect, it } from "vitest";
import { decodeFunctionData, encodeAbiParameters, keccak256, toBytes, type Address } from "viem";

import paramController from "../../../abis/ParamController.json" assert { type: "json" };
import {
  buildLimitsProposalAction,
  deriveAdminOpStatus,
  deriveEmergencyView,
  formatCountdown,
  windowAbsKey,
} from "../../../lib/treasury/emergency";

const base = { paused: false, pausedUntil: 0, repauseAvailableAt: 0 };
const NOW = 10_000;

describe("deriveEmergencyView", () => {
  it("shows nothing to a member", () => {
    const v = deriveEmergencyView({ authority: { canPause: false, isAdmin: false }, pause: base, now: NOW });
    expect(v.visible).toBe(false);
  });

  it("shows nothing while the roles are still unknown (fail closed)", () => {
    const v = deriveEmergencyView({ authority: { canPause: null, isAdmin: null }, pause: base, now: NOW });
    expect(v.visible).toBe(false);
  });

  it("lets a guardian pause but not unpause or announce", () => {
    const v = deriveEmergencyView({ authority: { canPause: true, isAdmin: false }, pause: base, now: NOW });
    expect(v).toMatchObject({ visible: true, pause: { available: true, disabledReason: null }, unpause: { visible: false }, adminOps: false, limitsHelper: false });
  });

  it("gives ADMIN unpause (only while paused), admin ops and the limits helper", () => {
    const idle = deriveEmergencyView({ authority: { canPause: false, isAdmin: true }, pause: base, now: NOW });
    expect(idle).toMatchObject({ visible: true, unpause: { visible: true, available: false }, adminOps: true, limitsHelper: true });
    const paused = deriveEmergencyView({ authority: { canPause: false, isAdmin: true }, pause: { paused: true, pausedUntil: NOW + 600, repauseAvailableAt: NOW + 7200 }, now: NOW });
    expect(paused.unpause).toEqual({ visible: true, available: true });
    expect(paused.pauseRemaining).toBe(600);
  });

  it("disables pause with a reason while already paused and during the re-pause cooldown", () => {
    const paused = deriveEmergencyView({ authority: { canPause: true, isAdmin: false }, pause: { paused: true, pausedUntil: NOW + 5, repauseAvailableAt: NOW + 100 }, now: NOW });
    expect(paused.pause).toEqual({ available: false, disabledReason: "alreadyPaused" });
    const cooling = deriveEmergencyView({ authority: { canPause: true, isAdmin: false }, pause: { paused: false, pausedUntil: NOW - 5, repauseAvailableAt: NOW + 100 }, now: NOW });
    expect(cooling.pause).toEqual({ available: false, disabledReason: "cooldown" });
    expect(cooling.cooldownRemaining).toBe(100);
  });
});

describe("deriveAdminOpStatus", () => {
  it("is none when nothing was announced", () => {
    expect(deriveAdminOpStatus(0, 3600, NOW)).toEqual({ kind: "none" });
  });
  it("counts down to the ETA, then to expiry", () => {
    expect(deriveAdminOpStatus(NOW + 90, 3600, NOW)).toEqual({ kind: "waiting", remaining: 90 });
    expect(deriveAdminOpStatus(NOW - 10, 3600, NOW)).toEqual({ kind: "ready", expiresIn: 3590 });
    expect(deriveAdminOpStatus(NOW - 4000, 3600, NOW)).toEqual({ kind: "expired" });
  });
});

describe("formatCountdown", () => {
  it("is locale-neutral", () => {
    expect(formatCountdown(0)).toBe("0s");
    expect(formatCountdown(59)).toBe("59s");
    expect(formatCountdown(250)).toBe("4m 10s");
    expect(formatCountdown(3 * 3600 + 5 * 60)).toBe("3h 05m");
    expect(formatCountdown(26 * 3600)).toBe("1d 2h");
    expect(formatCountdown(-5)).toBe("0s");
  });
});

describe("buildLimitsProposalAction", () => {
  const PC = "0x00000000000000000000000000000000000000e1" as Address;
  const ADAPTER = "0x00000000000000000000000000000000000000a2" as Address;
  const USDC = "0x00000000000000000000000000000000000000c1" as Address;

  it("window bps -> ParamController.setUint256(communityId, TREASURY_WINDOW_BPS, value)", () => {
    const a = buildLimitsProposalAction({ kind: "windowBps", communityId: 7, paramController: PC, value: 2500n });
    expect(a.target).toBe(PC);
    const decoded = decodeFunctionData({ abi: paramController.abi as never, data: a.data }) as unknown as { functionName: string; args: unknown[] };
    expect(decoded.functionName).toBe("setUint256");
    expect(decoded.args).toEqual([7n, keccak256(toBytes("TREASURY_WINDOW_BPS")), 2500n]);
  });

  it("window abs uses the per-token key abi.encode('TREASURY_WINDOW_ABS', token)", () => {
    expect(windowAbsKey(USDC)).toBe(keccak256(encodeAbiParameters([{ type: "string" }, { type: "address" }], ["TREASURY_WINDOW_ABS", USDC])));
    const a = buildLimitsProposalAction({ kind: "windowAbs", communityId: 7, paramController: PC, token: USDC, value: 10n });
    const decoded = decodeFunctionData({ abi: paramController.abi as never, data: a.data }) as unknown as { args: unknown[] };
    expect(decoded.args[1]).toBe(windowAbsKey(USDC));
  });

  it("value 0 turns a limit off (the default)", () => {
    const a = buildLimitsProposalAction({ kind: "windowBps", communityId: 7, paramController: PC, value: 0n });
    expect(a.summary).toMatch(/off|0/i);
  });

  it("per-tx cap -> TreasuryAdapter.setCapBps(token, bps) and rejects bps above 10000", () => {
    const a = buildLimitsProposalAction({ kind: "capBps", adapter: ADAPTER, token: USDC, bps: 2500 });
    expect(a.target).toBe(ADAPTER);
    expect(() => buildLimitsProposalAction({ kind: "capBps", adapter: ADAPTER, token: USDC, bps: 10_001 })).toThrow();
  });
});

describe("deriveEmergencyView: ADMIN is not subject to the guardian cooldown or the already-paused block", () => {
  it("lets ADMIN pause during the cooldown and extend an active pause (TreasuryPolicyGuard.pause)", () => {
    const cooling = deriveEmergencyView({ authority: { canPause: false, isAdmin: true }, pause: { paused: false, pausedUntil: NOW - 5, repauseAvailableAt: NOW + 100 }, now: NOW });
    expect(cooling.pause).toEqual({ available: true, disabledReason: null });
    const paused = deriveEmergencyView({ authority: { canPause: false, isAdmin: true }, pause: { paused: true, pausedUntil: NOW + 5, repauseAvailableAt: NOW + 100 }, now: NOW });
    expect(paused.pause).toEqual({ available: true, disabledReason: null });
  });

  it("keeps the cooldown for a guardian that is also not ADMIN", () => {
    const cooling = deriveEmergencyView({ authority: { canPause: true, isAdmin: false }, pause: { paused: false, pausedUntil: NOW - 5, repauseAvailableAt: NOW + 100 }, now: NOW });
    expect(cooling.pause.disabledReason).toBe("cooldown");
  });

  it("treats unknown pause facts as unavailable, never as running", () => {
    const v = deriveEmergencyView({ authority: { canPause: true, isAdmin: false }, pause: { paused: false, pausedUntil: null, repauseAvailableAt: null }, now: NOW });
    expect(v.pause).toEqual({ available: false, disabledReason: "unavailable" });
    expect(v.stateKnown).toBe(false);
  });
});
